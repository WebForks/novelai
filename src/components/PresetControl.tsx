"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import type { GenerationSettings } from "@/lib/ai/provider";
import type { ModelRef } from "@/domain/ai";
import { ConfirmDialog, TextPromptDialog } from "./ActionDialog";

type Preset = {
  id: string;
  name: string;
  model: ModelRef;
  settings: GenerationSettings;
  revision: number;
  builtIn: boolean;
};

type ImportedPreset = { name: string; model: ModelRef | null; settings: GenerationSettings };

function isPreset(value: unknown): value is Preset {
  if (!value || typeof value !== "object") return false;
  const preset = value as Partial<Preset>;
  return typeof preset.id === "string"
    && typeof preset.name === "string"
    && Boolean(preset.model)
    && typeof preset.model?.modelId === "string"
    && (preset.model.connectionId === null || typeof preset.model.connectionId === "string")
    && Boolean(preset.settings)
    && typeof preset.settings === "object"
    && typeof preset.revision === "number"
    && typeof preset.builtIn === "boolean";
}

export function PresetControl({
  presetId,
  model,
  settings,
  onPatch,
  variant = "manager",
  onActions,
}: {
  presetId: string | null;
  model: ModelRef;
  settings: GenerationSettings;
  onPatch: (patch: Record<string, unknown>) => Promise<void>;
  variant?: "compact" | "manager";
  onActions?: (actions: { openImport: () => void; exportSelected: () => void }) => void;
}) {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [prompt, setPrompt] = useState<"create" | "rename" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pendingImport, setPendingImport] = useState<ImportedPreset | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const matched = presetId ? presets.find((preset) => preset.id === presetId) : undefined;
  const selected = matched ?? presets.find((preset) => preset.id === "balanced");
  const modified = selected
    ? JSON.stringify(selected.settings) !== JSON.stringify(settings)
      || selected.model.connectionId !== model.connectionId
      || selected.model.modelId !== model.modelId
    : false;
  const compactValue = matched ? (modified ? "__modified__" : matched.id) : "";

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/ai/presets");
      const value = await response.json() as { presets?: unknown; error?: string };
      if (!response.ok) throw new Error(value.error || `Could not load presets (${response.status})`);
      if (!Array.isArray(value.presets) || !value.presets.every(isPreset)) throw new Error("Preset response was malformed");
      setPresets(value.presets);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load presets");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => { void load(); };
    window.addEventListener("text-studio-presets", refresh);
    return () => window.removeEventListener("text-studio-presets", refresh);
  }, [load]);

  const notifyPresets = () => window.dispatchEvent(new Event("text-studio-presets"));

  const post = async (body: unknown): Promise<Preset> => {
    const response = await fetch("/api/ai/presets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const value = await response.json() as Preset & { error?: string };
    if (!response.ok) throw new Error(value.error || "Preset update failed");
    await load();
    notifyPresets();
    return value;
  };

  const choose = async (id: string) => {
    const preset = presets.find((item) => item.id === id);
    if (preset) await onPatch({
      presetId: preset.id,
      connectionId: preset.model.connectionId,
      modelId: preset.model.modelId,
      generationSettings: preset.settings,
    });
  };

  const update = async (preset: Preset, body: Record<string, unknown>) => {
    const response = await fetch(`/api/ai/presets/${preset.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: preset.revision, ...body }),
    });
    const value = await response.json() as { error?: string };
    if (!response.ok) throw new Error(value.error || "Preset update failed");
    await load();
    notifyPresets();
  };

  const remove = async () => {
    if (!selected) return;
    const response = await fetch(`/api/ai/presets/${selected.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: selected.revision }),
    });
    if (!response.ok) {
      const value = await response.json() as { error?: string };
      throw new Error(value.error || "Preset deletion failed");
    }
    await onPatch({ presetId: null });
    await load();
    notifyPresets();
  };

  const exportPreset = useCallback(() => {
    if (!selected) return;
    const blob = new Blob([JSON.stringify({
      format: "text-studio-preset",
      version: 1,
      name: selected.name,
      model: selected.model,
      settings: selected.settings,
    }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${selected.name}.preset.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [selected]);

  useEffect(() => {
    onActions?.({ openImport: () => file.current?.click(), exportSelected: exportPreset });
  }, [onActions, exportPreset]);

  const installImport = async (imported: ImportedPreset, mappedModel: ModelRef) => {
    await post({ name: imported.name, model: mappedModel, settings: imported.settings });
    setPendingImport(null);
  };

  const importPreset = async (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0];
    if (!selectedFile) return;
    try {
      const value = JSON.parse(await selectedFile.text()) as Partial<ImportedPreset>;
      if (!value.name || !value.settings || typeof value.settings !== "object") throw new Error("Invalid preset file");
      const imported: ImportedPreset = { name: value.name, model: value.model ?? null, settings: value.settings };
      if (imported.model?.connectionId === model.connectionId && imported.model.modelId === model.modelId) {
        await installImport(imported, imported.model);
      } else {
        setPendingImport(imported);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid preset file");
    } finally {
      event.target.value = "";
    }
  };

  const act = (work: () => Promise<unknown>) => {
    setError("");
    void work().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Preset update failed"));
  };

  return (
    <div className={`preset-control ${variant}`}>
      {loading ? <span className="nai-hint">Loading presets…</span> : error && presets.length === 0 ? (
        <div className="preset-load-error" role="alert"><span>{error}</span><button type="button" onClick={() => void load()}>Retry</button></div>
      ) : (
        <select aria-label="Config preset" value={variant === "compact" ? compactValue : (selected?.id ?? "")} onChange={(event) => { if (event.target.value && event.target.value !== "__modified__") act(() => choose(event.target.value)); }}>
          {variant === "compact" && !matched && <option value="" disabled>{presetId ? "Unavailable preset" : "Custom"}</option>}
          {variant === "compact" && matched && modified && <option value="__modified__" disabled>{matched.name} — Modified</option>}
          {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}{variant !== "compact" && preset.id === selected?.id && modified ? " — Modified" : ""}</option>)}
        </select>
      )}
      {variant === "manager" && <div className="preset-actions">
        <button type="button" onClick={() => setPrompt("create")}>Save to New Preset</button>
        <button type="button" disabled={!selected} onClick={() => selected && act(() => post({ duplicateId: selected.id }).then(() => undefined))}>Duplicate</button>
        <button type="button" disabled={!selected || selected.builtIn || !modified} onClick={() => selected && act(() => update(selected, { model, settings }))}>Update Preset</button>
        <button type="button" disabled={!selected || !modified} onClick={() => selected && act(() => choose(selected.id))}>Reset</button>
        <button type="button" disabled={!selected || selected.builtIn} onClick={() => setPrompt("rename")}>Rename</button>
        <button type="button" disabled={!selected} onClick={exportPreset}>Export</button>
        <button type="button" onClick={() => file.current?.click()}>Import</button>
        <button type="button" disabled={!selected || selected.builtIn} onClick={() => setDeleteOpen(true)}>Delete</button>
      </div>}
        <input ref={file} hidden type="file" accept=".json" onChange={(event) => void importPreset(event)} />
      {error && presets.length > 0 && <p role="alert">{error}</p>}
      <TextPromptDialog
        open={prompt !== null}
        onOpenChange={(open) => { if (!open) setPrompt(null); }}
        title={prompt === "rename" ? "Rename preset" : "New preset"}
        description={prompt === "rename" ? "Change this preset's display name." : "Save the current model and generation settings as a preset."}
        confirmLabel={prompt === "rename" ? "Rename" : "Create"}
        label="Preset name"
        initialValue={prompt === "rename" ? selected?.name ?? "" : "New Preset"}
        onSubmit={async (name) => {
          const trimmed = name.trim();
          if (!trimmed) throw new Error("Preset name is required");
          if (prompt === "rename") {
            if (!selected) throw new Error("Preset not found");
            await update(selected, { name: trimmed });
          } else {
            const preset = await post({ name: trimmed, model, settings });
            await onPatch({ presetId: preset.id });
          }
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete preset"
        description={selected ? `Delete ${selected.name}? Stories using it keep their copied settings.` : undefined}
        confirmLabel="Delete"
        destructive
        onSubmit={remove}
      />
      <ConfirmDialog
        open={pendingImport !== null}
        onOpenChange={(open) => { if (!open) setPendingImport(null); }}
        title="Map imported preset"
        description="The imported model is unavailable here. Map this preset to the current story model?"
        confirmLabel="Map and import"
        onSubmit={async () => {
          if (!pendingImport) return;
          await installImport(pendingImport, model);
        }}
      />
    </div>
  );
}
