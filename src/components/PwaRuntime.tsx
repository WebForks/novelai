"use client";

import { useEffect } from "react";

// Chrome reports Android's back gesture to a CloseWatcher (Chrome 126+); TypeScript's DOM library may not describe it yet.
type CloseWatcherLike = { onclose: (() => void) | null; destroy: () => void };
type CloseWatcherConstructor = new () => CloseWatcherLike;

// Open overlays: Radix dialogs mark themselves; the story page counts its own menus, popovers and phone-width side panels in
// html[data-overlays], since those aren't dialogs.
const DIALOGS = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';
function openOverlays() { return document.querySelectorAll(DIALOGS).length + (Number(document.documentElement.dataset.overlays) || 0); }

// Every overlay here already closes on Escape, topmost first.
function pressEscape() {
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
}

// App-wide behaviour for running as an installed app on a phone.
export function PwaRuntime() {
  // The service worker shows a "can't reach Text Studio" page when the server can't be reached at all, instead of the browser's
  // error page. Service workers need HTTPS (or localhost), so the plain-http LAN address goes without.
  useEffect(() => {
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => undefined);
  }, []);
  // Android's back gesture closes the open dialog, panel or menu, as Escape does on a keyboard, instead of leaving the page (or the
  // app). One watcher is kept per open overlay; each back press uses one up and presses Escape. Touch screens only, so a desktop's
  // Escape key isn't handled twice; Firefox has no CloseWatcher, so there Back still navigates.
  useEffect(() => {
    const CloseWatcher = (window as unknown as { CloseWatcher?: CloseWatcherConstructor }).CloseWatcher;
    if (!CloseWatcher || !matchMedia("(pointer: coarse)").matches) return;
    const watchers: CloseWatcherLike[] = [];
    const sync = () => {
      const wanted = openOverlays();
      while (watchers.length > wanted) watchers.pop()!.destroy();
      while (watchers.length < wanted) {
        const watcher = new CloseWatcher();
        watcher.onclose = () => { const index = watchers.indexOf(watcher); if (index >= 0) watchers.splice(index, 1); pressEscape(); setTimeout(sync, 0); };
        watchers.push(watcher);
      }
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-overlays"] });
    sync();
    return () => { observer.disconnect(); for (const watcher of watchers.splice(0)) watcher.destroy(); };
  }, []);
  return null;
}
