// Rules for keeping an open story in step with the server when the same story may be open on a phone and a desktop, and the phone
// may lose its connection, sleep, or close the app at any moment. Kept free of React and the editor so they can be tested on their own.

// A story saves half a second after typing stops, and no later than five seconds after the first unsaved edit, so someone typing
// without pauses still saves.
export const SAVE_DEBOUNCE_MS = 500;
export const SAVE_MAX_WAIT_MS = 5000;
export function saveDelay(now: number, dirtySince: number) {
  return Math.max(0, Math.min(SAVE_DEBOUNCE_MS, dirtySince + SAVE_MAX_WAIT_MS - now));
}

// Waits between attempts at a save that couldn't reach the server: quick at first, then every 30 seconds, with jitter so two
// devices coming back online don't retry in step.
const RETRY_STEPS = [1000, 2000, 4000, 8000, 16000, 30000];
export function retryDelay(attempt: number, random = Math.random()) {
  const base = RETRY_STEPS[Math.max(0, Math.min(attempt, RETRY_STEPS.length - 1))];
  return Math.round(base * (0.8 + 0.4 * random));
}

// offline: the server couldn't be reached, or a proxy in front of it failed; worth retrying.
// busy: a reply is being written to this story, possibly on another device; retry once it ends.
// conflict: the story moved on since this device last saw it.
// missing: the story is gone.
// refused: the server rejected the save itself.
export type SaveFailure = "offline" | "busy" | "conflict" | "missing" | "refused";
export function classifyFailure(error: unknown): SaveFailure {
  const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : -1;
  if (status === 0 || status === 502 || status === 503 || status === 504) return "offline";
  if (status === 423) return "busy";
  if (status === 409) return "conflict";
  if (status === 404) return "missing";
  return "refused";
}

export type SyncPoint = { revision: number; currentNodeId: string };
export type Reconcile = "unchanged" | "adopt" | "apply" | "conflict";
// What an open story does when the server's copy may have moved on. Every text edit, undo or reply moves the story to another
// version (node), so an unchanged current node means unchanged text:
// - same version: only settings, lore, notes or favourites changed elsewhere. Take the new revision and keep what's on screen,
//   unsaved edits included; they save on top as before.
// - another version, but the screen already shows its text (as after a save whose answer was lost): take it as it is.
// - another version and nothing unsaved here: show the server's text.
// - another version and unsaved edits here: neither copy may silently replace the other, so the reader chooses.
export function reconcile(base: SyncPoint, server: SyncPoint, local: { dirty: boolean; sameText: boolean }): Reconcile {
  if (server.revision === base.revision && server.currentNodeId === base.currentNodeId) return "unchanged";
  if (server.currentNodeId === base.currentNodeId || local.sameText) return "adopt";
  return local.dirty ? "conflict" : "apply";
}

// A draft is text this device couldn't save before the app was closed or the story left. On opening the story:
// - nothing kept, or the server already has exactly that text: nothing to offer (a matching draft is thrown away);
// - kept on the version the server still shows: offer to restore it;
// - kept on an older version: offer it too, saying that restoring makes it the newest version (the other stays in Versions).
export type DraftOffer = "none" | "discard" | "offer" | "offer-older";
export function draftOffer(draft: { baseNodeId: string; document: unknown } | null | undefined, server: { currentNodeId: string; document: unknown }): DraftOffer {
  if (!draft) return "none";
  if (sameDocument(draft.document, server.document)) return "discard";
  return draft.baseNodeId === server.currentNodeId ? "offer" : "offer-older";
}

export function sameDocument(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}
