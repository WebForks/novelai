"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { CircleHelp, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LorebookData } from "@/domain/models";
import {
  calculateAdditionalStoryStatistics,
  calculateStoryStatistics,
  storyStatisticsTitles,
  type AdditionalStoryStatistics,
  type StoryStatistics,
  type StoryStatisticsSnapshot,
} from "@/lib/editor/story-statistics";
import { CHECKPOINT_INTERVAL } from "@/lib/editor/history";
import { ConfirmDialog } from "./ActionDialog";

export type StoryStatisticsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storyId: string;
  onBeforeLoad: () => Promise<void>;
  onMaintainHistory: (action: "trim" | "flatten" | "reset-to-prompt" | "compact") => Promise<{ compacted?: { before: number; after: number } } | void>;
};
type MaintenanceAction = Parameters<StoryStatisticsDialogProps["onMaintainHistory"]>[0];
const maintenanceActions: Record<MaintenanceAction, { label: string; description: string; lossless?: boolean }> = {
  compact: {
    label: "Compact History",
    description: `Re-save every version so it stores only what changed, with a full copy of the story every ${CHECKPOINT_INTERVAL} versions. Stories written before this saved a full copy on every edit and reply. Every version, branch, and retry stays exactly as it is; only the stored size shrinks. A long story can take a minute, during which the app waits.`,
    lossless: true,
  },
  trim: {
    label: "Trim Story",
    description: "Permanently delete every history version outside the path from the root to your current version, including retries and any later continuations. Your current text and its ancestor versions are kept. Download a backup first; this cannot be undone.",
  },
  flatten: {
    label: "Flatten Story",
    description: "Keep the current story text as a new prompt and permanently delete all history versions and branches. All text will be marked as prompt text, so its previous AI and edit attribution is lost. Download a backup first; this cannot be undone.",
  },
  "reset-to-prompt": {
    label: "Reset to Prompt",
    description: "Restore the version immediately before the first generation on the current branch, then permanently replace all history with that text as a new prompt. If this branch has no generation, its current text is kept and its history is still cleared. An imported story without its original prompt cannot be reset. Download a backup first; this cannot be undone.",
  },
};

function Statistic({ label, value, title, origin }: { label: string; value: number | "?"; title: string; origin?: "user" | "ai" | "edited" }) {
  return <div className={origin ? `story-stats-origin story-stats-origin-${origin}` : undefined} title={title}>
    <dt>{origin && <span className="story-stats-dot" aria-hidden="true" />}{label}</dt>
    <dd>{typeof value === "number" ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : value}</dd>
  </div>;
}

export function StoryStatisticsDialog({ open, onOpenChange, storyId, onBeforeLoad, onMaintainHistory }: StoryStatisticsDialogProps) {
  const [statistics, setStatistics] = useState<StoryStatistics | null>(null);
  const [additional, setAdditional] = useState<AdditionalStoryStatistics | null>(null);
  const [loading, setLoading] = useState(true);
  const [computing, setComputing] = useState(false);
  const [maintaining, setMaintaining] = useState(false);
  const [error, setError] = useState("");
  const [maintenanceResult, setMaintenanceResult] = useState("");
  const [action, setAction] = useState<MaintenanceAction | null>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const requestId = useRef(0);
  const request = useRef<AbortController | null>(null);
  const callbacks = useRef({ onBeforeLoad, onMaintainHistory });
  useEffect(() => { callbacks.current = { onBeforeLoad, onMaintainHistory }; }, [onBeforeLoad, onMaintainHistory]);

  const load = useCallback(async () => {
    const current = ++requestId.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      await callbacks.current.onBeforeLoad();
      if (controller.signal.aborted) return;
      const [snapshot, lorebook] = await Promise.all([
        fetch(`/api/stories/${storyId}`, { signal: controller.signal, cache: "no-store" }).then(async (response) => {
          const value = await response.json() as StoryStatisticsSnapshot & { error?: string };
          if (!response.ok) throw new Error(value.error ?? "Could not load story statistics");
          return value;
        }),
        fetch(`/api/stories/${storyId}/lorebook`, { signal: controller.signal, cache: "no-store" }).then(async (response) => {
          const value = await response.json() as LorebookData & { error?: string };
          if (!response.ok) throw new Error(value.error ?? "Could not load lorebook statistics");
          return value;
        }),
      ]);
      if (current !== requestId.current || controller.signal.aborted) return;
      const next = calculateStoryStatistics(snapshot, lorebook.entries.length);
      setStatistics(next);
      setAdditional(next.text.trim() ? null : { words: 0, sentences: 0, mostUsedWords: [] });
    } catch (cause) {
      if (current === requestId.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load story statistics");
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [storyId]);

  useEffect(() => {
    if (!open) return;
    setStatistics(null);
    setAdditional(null);
    setMaintenanceResult("");
    setComputing(false);
    setAction(null);
    void load();
    return () => { requestId.current++; request.current?.abort(); };
  }, [open, load]);

  const generateAdditional = async () => {
    if (!statistics || loading || computing || maintaining) return;
    const current = requestId.current;
    setComputing(true);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (current !== requestId.current) return;
      setAdditional(calculateAdditionalStoryStatistics(statistics.text));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not generate additional statistics");
    } finally {
      if (current === requestId.current) setComputing(false);
    }
  };
  const maintain = async () => {
    if (!action || maintaining) return;
    setMaintaining(true);
    setMaintenanceResult("");
    try {
      const result = await callbacks.current.onMaintainHistory(action);
      const megabytes = (characters: number) => `${(characters / 1_048_576).toFixed(1)} MB`;
      if (result?.compacted) setMaintenanceResult(`Stored history went from ${megabytes(result.compacted.before)} to ${megabytes(result.compacted.after)}.`);
      await load();
    } finally {
      setMaintaining(false);
    }
  };
  const disabled = loading || computing || maintaining || !statistics || Boolean(error);

  return <Dialog.Root open={open} onOpenChange={(next) => { if (!maintaining) onOpenChange(next); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="story-stats-overlay" />
      <Dialog.Content className="story-stats-dialog"
        onOpenAutoFocus={() => { restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus.current?.focus(); }}
        onInteractOutside={(event) => { if (maintaining || action) event.preventDefault(); }}
        onEscapeKeyDown={(event) => { if (maintaining) event.preventDefault(); }}>
        <header className="story-stats-header">
          <div><Dialog.Title>Story Statistics</Dialog.Title><Dialog.Description>Get a perspective on your writing.</Dialog.Description></div>
          <Dialog.Close className="story-stats-close" aria-label="Close story statistics" disabled={maintaining}><X size={18} /></Dialog.Close>
        </header>
        <div className="story-stats-body" aria-busy={loading || computing || maintaining}>
          {loading && <p className="story-stats-status" role="status">Loading story statistics…</p>}
          {error && <div className="story-stats-error" role="alert"><p>{error}{statistics ? " Displayed statistics are from the last successful load." : ""}</p><button type="button" disabled={loading || maintaining} onClick={() => void load()}>Reload Statistics</button></div>}
          {statistics && <>
            <div className="story-stats-columns">
              <div className="story-stats-column">
                <section><h3>Data</h3><dl>
                  <Statistic label="Sections" value={statistics.sections} title={storyStatisticsTitles.sections} />
                  <Statistic label="Lorebook Entries" value={statistics.lorebookEntries} title={storyStatisticsTitles.lorebookEntries} />
                  <Statistic label="Ephemeral Entries" value={statistics.ephemeralEntries} title={storyStatisticsTitles.ephemeralEntries} />
                </dl></section>
                <section><h3>Writing</h3><dl>
                  <Statistic label="Characters" value={statistics.characters} title={storyStatisticsTitles.characters} />
                  <Statistic label="User" value={statistics.userCharacters} title={storyStatisticsTitles.userCharacters} origin="user" />
                  <Statistic label="AI" value={statistics.aiCharacters} title={storyStatisticsTitles.aiCharacters} origin="ai" />
                  <Statistic label="Edits" value={statistics.editedCharacters} title={storyStatisticsTitles.editedCharacters} origin="edited" />
                  <Statistic label="Paragraphs" value={statistics.paragraphs} title={storyStatisticsTitles.paragraphs} />
                  <Statistic label="Words" value={additional?.words ?? "?"} title={storyStatisticsTitles.words} />
                  <Statistic label="Sentences" value={additional?.sentences ?? "?"} title={storyStatisticsTitles.sentences} />
                </dl></section>
            <button type="button" className="story-stats-generate" disabled={disabled || additional !== null} onClick={() => void generateAdditional()}>{computing ? "Calculating…" : "Generate Additional Stats"}</button>
              </div>
              <div className="story-stats-column">
                <section><h3>Structure</h3><dl>
                  <Statistic label="Current Step" value={statistics.currentStep} title={storyStatisticsTitles.currentStep} />
                  <Statistic label="Furthest Step" value={statistics.furthestStep} title={storyStatisticsTitles.furthestStep} />
                  <Statistic label="Dead Ends" value={statistics.deadEnds} title={storyStatisticsTitles.deadEnds} />
                  <Statistic label="No Retry Streak" value={statistics.noRetryStreak} title={storyStatisticsTitles.noRetryStreak} />
                  <Statistic label="Longest Abandoned Branch" value={statistics.longestAbandonedBranch} title={storyStatisticsTitles.longestAbandonedBranch} />
                  <Statistic label="Most Retries" value={statistics.mostRetries} title={storyStatisticsTitles.mostRetries} />
                  <Statistic label="Average Retries" value={statistics.averageRetries} title={storyStatisticsTitles.averageRetries} />
                </dl></section>
                <section className="story-stats-words" title={storyStatisticsTitles.mostUsedWords}><h3>Most Used Words <CircleHelp size={12} aria-hidden="true"/></h3>
                  {!additional ? <ol className="story-stats-unknown" aria-label="Most used words not calculated">{[1,2,3].map((rank)=><li key={rank}>?</li>)}</ol> : additional.mostUsedWords.length ? <ol>{additional.mostUsedWords.map(({ word, count }) => <li key={word} title={`${count.toLocaleString()} occurrences`}><span>{word}</span><span>{count.toLocaleString()}</span></li>)}</ol> : <p className="story-stats-empty">No words</p>}
                </section>
              </div>
            </div>
          </>}
          <section className="story-stats-experimental">
            <h3>Experimental</h3>
            <p>WARNING: These actions permanently change your story history and cannot be undone. Creating a backup first is strongly advised.</p>
            <div className="story-stats-actions">{(Object.keys(maintenanceActions) as MaintenanceAction[]).map((key) => <button key={key} type="button" disabled={disabled} onClick={() => setAction(key)}>{maintenanceActions[key].label}</button>)}</div>
            {maintenanceResult && <p className="story-stats-maintenance-result" role="status">{maintenanceResult}</p>}
          </section>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
    <ConfirmDialog open={action !== null} onOpenChange={(next) => { if (!next && !maintaining) setAction(null); }}
      title={action ? maintenanceActions[action].label : "Change Story History"}
      description={action ? maintenanceActions[action].description : undefined}
      confirmLabel={action ? maintenanceActions[action].label : "Continue"} destructive={!(action && maintenanceActions[action].lossless)} onSubmit={maintain} />
  </Dialog.Root>;
}
