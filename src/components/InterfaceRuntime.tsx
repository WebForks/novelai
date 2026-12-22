"use client";

import { useEffect } from "react";
import type { AppSettings } from "@/domain/ai";
import { APP_THEME_COLOR, APP_THEME_TOKEN } from "@/lib/app-colors";

export const themeTokens: Record<string, string> = {
  deep: "--nai-deep",
  page: "--nai-page",
  panel: "--nai-panel",
  raised: "--nai-raised",
  hover: "--nai-hover",
  border: "--nai-border",
  accent: "--nai-accent",
  text: "--nai-text",
  user: "--nai-user",
  edited: "--nai-edited",
  bodyFont: "--nai-font-body",
  displayFont: "--nai-font-display",
};

export type InterfaceSettings = Pick<AppSettings, "interface" | "theme">;

export function applyInterfaceSettings(settings: InterfaceSettings) {
  const root = document.documentElement;
  const preferences = settings.interface;
  root.style.setProperty("--ui-font-size", `${preferences.uiFontSize}px`);
  root.style.setProperty("--editor-font-size", `${preferences.editorFontSize}px`);
  root.style.setProperty("--editor-line-height", String(preferences.lineHeight));
  root.style.setProperty("--paragraph-spacing", `${preferences.paragraphSpacing}em`);
  root.style.setProperty("--paragraph-indent", `${preferences.paragraphIndent}em`);
  root.style.setProperty("--max-line-width", `${preferences.maxLineWidth}px`);
  root.style.setProperty("--button-scale", String(preferences.buttonScale));
  for (const property of Object.values(themeTokens)) root.style.removeProperty(property);
  for (const [key, value] of Object.entries(settings.theme)) {
    const property = themeTokens[key];
    if (property) root.style.setProperty(property, value);
  }
  for (const [key, value] of Object.entries(preferences)) {
    if (typeof value === "boolean") root.dataset[key] = String(value);
  }
  root.dataset.speechHighlight = preferences.speechHighlight;
  // The phone's status bar follows the theme's colour for the top of the screen.
  const themeColor = getComputedStyle(root).getPropertyValue(APP_THEME_TOKEN).trim() || APP_THEME_COLOR;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = themeColor;
}

export function InterfaceRuntime({ initialSettings }: { initialSettings: InterfaceSettings }) {
  useEffect(() => {
    applyInterfaceSettings(initialSettings);
    const load = () => void fetch("/api/settings")
      .then((response) => response.json())
      .then((value: { settings: AppSettings }) => applyInterfaceSettings(value.settings))
      .catch(() => undefined);
    addEventListener("text-studio-settings", load);
    // /stories is rendered at build time, so its initial settings are the defaults; the saved ones are loaded here on every page.
    load();
    return () => {
      removeEventListener("text-studio-settings", load);
    };
  }, [initialSettings]);
  return null;
}
