"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { downloadStory } from "@/lib/import-export/download-story";
import { applyScenarioVariables, scenarioVariables } from "@/lib/import-export/scenario";
import { useLibraryPreferences } from "./useLibraryPreferences";

export type LibraryStory = { id: string; title: string; preview: string; favorite: boolean; shelfId: string | null; updated_at: number; revision: number; mode?: string };
export type LibraryShelf = { id: string; name: string; position?: number };
type ShelfPrompt = { mode: "create" } | { mode: "rename"; shelf: LibraryShelf } | null;
type DeleteTarget = { type: "story"; item: LibraryStory } | { type: "shelf"; item: LibraryShelf } | null;
type CreateTarget = { shelfId: string | null } | null;

async function responseError(response: Response, fallback: string) {
  try {
    const body = await response.json() as { error?: string };
    return body.error || fallback;
  } catch {
    return fallback;
  }
}

export function useStoryLibrary({ currentStoryId, onBeforeStoryAction }: {
  currentStoryId: string | null;
  onBeforeStoryAction: (storyId: string) => Promise<void>;
}) {
  const [stories, setStories] = useState<LibraryStory[]>([]);
  const [shelves, setShelves] = useState<LibraryShelf[]>([]);
  const preferences = useLibraryPreferences();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [shelfPrompt, setShelfPrompt] = useState<ShelfPrompt>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);
  const [createTarget, setCreateTarget] = useState<CreateTarget>(null);
  const [createPending, setCreatePending] = useState(false);
  const [duplicatePending, setDuplicatePending] = useState<string | null>(null);
  const [downloadPending, setDownloadPending] = useState<string | null>(null);
  const [importPending, setImportPending] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  const reload = async () => {
    setLoading(true);
    setError("");
    try {
      const [storyResponse, shelfResponse] = await Promise.all([fetch("/api/stories"), fetch("/api/shelves")]);
      if (!storyResponse.ok) throw new Error(await responseError(storyResponse, "Could not load stories"));
      if (!shelfResponse.ok) throw new Error(await responseError(shelfResponse, "Could not load shelves"));
      const [nextStories, nextShelves] = await Promise.all([
        storyResponse.json() as Promise<LibraryStory[]>,
        shelfResponse.json() as Promise<LibraryShelf[]>,
      ]);
      setStories(nextStories);
      setShelves(nextShelves);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load library");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void reload(); }, []);

  const visibleStories = useMemo(() => stories
    .filter((story) => `${story.title} ${story.preview}`.toLowerCase().includes(preferences.query.toLowerCase()))
    .sort((left, right) => (preferences.favoritesFirst ? Number(right.favorite) - Number(left.favorite) : 0)
      || (preferences.sort === "title" ? left.title.localeCompare(right.title) : right.updated_at - left.updated_at) * (preferences.ascending ? -1 : 1)),
  [preferences.ascending, preferences.favoritesFirst, preferences.query, preferences.sort, stories]);

  const create = async (mode: "storyteller" | "text-adventure") => {
    if (!createTarget || createPending) return;
    setCreatePending(true); setError(""); setStatus("");
    try {
      // The new story opens with a full page load, which would drop the open story's last unsaved keystrokes.
      if (currentStoryId) await onBeforeStoryAction(currentStoryId);
      const response = await fetch("/api/stories", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shelfId: createTarget.shelfId, mode }),
      });
      const story = await response.json() as LibraryStory & { error?: string };
      if (!response.ok) throw new Error(story.error || "Could not create story");
      setCreateTarget(null);
      location.assign(`/stories/${story.id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create story");
      setCreatePending(false);
    }
  };

  const patch = async (id: string, changes: Record<string, unknown>) => {
    const story = stories.find((item) => item.id === id);
    if (!story) return;
    setError("");
    try {
      await onBeforeStoryAction(id);
      const response = await fetch(`/api/stories/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...changes, expectedRevision: story.revision }),
      });
      if (!response.ok) throw new Error(await responseError(response, "Could not update story"));
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update story");
    }
  };

  const saveShelf = async (name: string) => {
    const normalized = name.trim();
    if (!normalized) throw new Error("Shelf name is required");
    const editing = shelfPrompt?.mode === "rename" ? shelfPrompt.shelf : null;
    const response = await fetch(editing ? `/api/shelves/${editing.id}` : "/api/shelves", {
      method: editing ? "PATCH" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: normalized }),
    });
    if (!response.ok) throw new Error(await responseError(response, editing ? "Could not rename shelf" : "Could not create shelf"));
    await reload();
  };

  const remove = async () => {
    if (!deleteTarget) return;
    if (deleteTarget.type === "story") await onBeforeStoryAction(deleteTarget.item.id);
    const response = await fetch(deleteTarget.type === "story" ? `/api/stories/${deleteTarget.item.id}` : `/api/shelves/${deleteTarget.item.id}`, { method: "DELETE", headers: { "content-type": "application/json" } });
    if (!response.ok) throw new Error(await responseError(response, "Could not delete"));
    if (deleteTarget.type === "story" && deleteTarget.item.id === currentStoryId) {
      location.assign("/stories");
      return;
    }
    await reload();
  };

  const duplicate = async (story: LibraryStory) => {
    if (duplicatePending) return;
    setDuplicatePending(story.id); setError(""); setStatus("");
    try {
      await onBeforeStoryAction(story.id);
      const response = await fetch(`/api/stories/${story.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "duplicate" }) });
      if (!response.ok) throw new Error(await responseError(response, "Could not duplicate story"));
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not duplicate story");
    } finally { setDuplicatePending(null); }
  };

  const download = async (story: LibraryStory) => {
    if (downloadPending) return;
    setDownloadPending(story.id); setError(""); setStatus("");
    try { await onBeforeStoryAction(story.id); await downloadStory(story.id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not download story"); }
    finally { setDownloadPending(null); }
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || importPending) { event.target.value = ""; return; }
    setImportPending(true); setError(""); setStatus("");
    try {
      let upload = file;
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith(".scenario") || lowerName.endsWith(".scenario.json")) {
        const raw = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
        const values: Record<string, string> = {};
        for (const variable of scenarioVariables(raw)) {
          const answer = window.prompt(variable.label, variable.defaultValue);
          if (answer === null) return;
          values[variable.code] = answer;
        }
        upload = new File([JSON.stringify(applyScenarioVariables(raw, values, true))], file.name, { type: "application/json" });
      }
      const form = new FormData(); form.append("file", upload);
      const response = await fetch("/api/stories/import", { method: "POST", body: form });
      if (!response.ok) throw new Error(await responseError(response, "Could not import story"));
      const story = await response.json() as LibraryStory;
      await reload();
      setStatus(`Imported ${story.title}. Choose the desired AI model in Story settings.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not import story"); }
    finally { event.target.value = ""; setImportPending(false); }
  };

  return {
    stories, shelves, visibleStories, loading, error, status, preferences,
    shelfPrompt, setShelfPrompt, deleteTarget, setDeleteTarget, createTarget, setCreateTarget,
    createPending, duplicatePending, downloadPending, importPending, importInputRef,
    reload, requestCreate: (shelfId: string | null = null) => setCreateTarget({ shelfId }),
    requestImport: () => importInputRef.current?.click(), create, patch, saveShelf, remove, duplicate, download, importFile,
  };
}

export type LibrarySession = ReturnType<typeof useStoryLibrary>;
