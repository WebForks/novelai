"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LorebookData } from "@/domain/models";
import { ApiError } from "@/lib/client-api";

type Enqueue = <T>(mutation: () => Promise<T>) => Promise<T>;

type UseLorebookSessionOptions = {
  storyId: string;
  getRevision: () => number;
  onRevision: (revision: number) => void;
  beforeMutation: () => Promise<void>;
  enqueue: Enqueue;
  // Called when a change is refused because the story moved on elsewhere; the editor catches up before the lorebook reloads.
  onConflict?: () => Promise<void>;
};

export function useLorebookSession({ storyId, getRevision, onRevision, beforeMutation, enqueue, onConflict }: UseLorebookSessionOptions) {
  const [data, setData] = useState<LorebookData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyCount = useRef(0);
  const dataRef = useRef<LorebookData | null>(null);
  const storyIdRef = useRef(storyId);
  const optionsRef = useRef({ getRevision, onRevision, beforeMutation, enqueue, onConflict });
  optionsRef.current = { getRevision, onRevision, beforeMutation, enqueue, onConflict };

  useEffect(() => {
    if (storyIdRef.current === storyId) return;
    storyIdRef.current = storyId;
    dataRef.current = null;
    setData(null);
    setError("");
  }, [storyId]);

  const load = useCallback(async (): Promise<LorebookData> => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/stories/${storyId}/lorebook`);
      const value = await response.json() as LorebookData & { error?: string };
      if (!response.ok) throw new Error(value.error || "Could not load lorebook");
      // The story's revision isn't taken from here: a device that missed a text change elsewhere would then pass the revision check
      // and its next save would silently replace that text. Only a change this lorebook made itself moves the editor's revision.
      if (storyIdRef.current !== storyId) return value;
      dataRef.current = value;
      setData(value);
      return value;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not load lorebook";
      setError(message);
      throw cause;
    } finally {
      setLoading(false);
    }
  }, [storyId]);

  const mutate = useCallback(async (
    method: "POST" | "PATCH" | "DELETE",
    body: Record<string, unknown> | ((current: LorebookData) => Record<string, unknown>),
  ): Promise<LorebookData> => {
    busyCount.current += 1;
    setBusy(true);
    setError("");
    try {
      await optionsRef.current.beforeMutation();
      return await optionsRef.current.enqueue(async () => {
        const current = dataRef.current;
        if (!current) throw new Error("Lorebook is not loaded");
        const requestBody = typeof body === "function" ? body(current) : body;
        const response = await fetch(`/api/stories/${storyId}/lorebook`, {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedRevision: optionsRef.current.getRevision(), ...requestBody }),
        });
        const value = await response.json() as LorebookData & { error?: string; code?: string };
        if (!response.ok) throw new ApiError(value.error || "Lorebook update failed", response.status, value.code);
        if (storyIdRef.current === storyId) {
          dataRef.current = value;
          setData(value);
          optionsRef.current.onRevision(value.storyRevision);
        }
        return value;
      });
    } catch (cause) {
      const conflict = (cause instanceof ApiError && (cause.status === 409 || cause.code === "REVISION_CONFLICT")) || (cause instanceof Error && cause.message === "REVISION_CONFLICT");
      if (conflict) {
        // The story changed on another device since this one last saw it: bring the editor up to date and show the lorebook as it is now.
        try { await optionsRef.current.onConflict?.(); await load(); } catch { /* the message below still applies */ }
        setError("The story changed on another device. Make the change again.");
        throw cause;
      }
      setError(cause instanceof Error ? cause.message : "Lorebook update failed");
      throw cause;
    } finally {
      busyCount.current = Math.max(0, busyCount.current - 1);
      setBusy(busyCount.current > 0);
    }
  }, [storyId, load]);

  return { data, loading, error, busy, load, mutate };
}

export type LorebookSession = ReturnType<typeof useLorebookSession>;
