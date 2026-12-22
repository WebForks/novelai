import type { MetadataRoute } from "next";
import { APP_BACKGROUND, APP_THEME_COLOR } from "@/lib/app-colors";

// Lets a browser install Text Studio as an app: on Android, Chrome's ⋮ → Install app makes a real app from it (a WebAPK) that opens
// without the address bar. Next serves this at /manifest.webmanifest and links it from every page.
// Chrome tells installed apps apart by `id`, so changing it would make an installed copy a different app.
const shortcutIcon = { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" };

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Text Studio",
    short_name: "Text Studio",
    description: "Local writing workspace",
    start_url: "/stories",
    scope: "/",
    display: "standalone",
    background_color: APP_BACKGROUND,
    theme_color: APP_THEME_COLOR,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Long-pressing the app icon offers these.
    shortcuts: [
      { name: "New story", url: "/stories?new=1", icons: [shortcutIcon] },
      { name: "Continue last story", short_name: "Last story", url: "/stories/last", icons: [shortcutIcon] },
      { name: "Library", url: "/stories", icons: [shortcutIcon] },
    ],
    // Text shared from another app (Android's share sheet) opens a page that starts a new story with it.
    share_target: { action: "/share", method: "GET", params: { title: "title", text: "text", url: "url" } },
  };
}
