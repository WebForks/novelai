// Text Studio's service worker. Its one job is the page shown when the server can't be reached at all (no network, or Tailscale
// off): page loads go to the network and fall back to /offline.html. Nothing else is cached or intercepted, so the app is always
// the server's current version and every save and reply goes straight to the server.
// To remove it from every device, deploy a version whose install handler calls self.registration.unregister().
const CACHE = "text-studio-offline-v1";
const OFFLINE_PAGE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(new Request(OFFLINE_PAGE, { cache: "reload" }))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    // Lets the browser start a page load while this worker wakes up, so pages don't wait on it.
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith((async () => {
    try {
      return (await event.preloadResponse) || (await fetch(event.request));
    } catch {
      return (await caches.match(OFFLINE_PAGE)) || Response.error();
    }
  })());
});
