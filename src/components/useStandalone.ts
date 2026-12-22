"use client";

import { useSyncExternalStore } from "react";

// True when Text Studio runs as an installed app, with no browser address bar (and so no reload button) around it.
const QUERY = "(display-mode: standalone), (display-mode: fullscreen)";
function subscribe(onChange: () => void) {
  const media = matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
export function isStandalone() { return typeof matchMedia === "function" && matchMedia(QUERY).matches; }
export function useStandalone() { return useSyncExternalStore(subscribe, isStandalone, () => false); }
