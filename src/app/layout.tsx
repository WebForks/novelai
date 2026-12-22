import "./fonts.css";
import "./globals.css";
import "./workspace.css";
import type { CSSProperties } from "react";
import type { Metadata, Viewport } from "next";
import { InterfaceRuntime } from "@/components/InterfaceRuntime";
import { PwaRuntime } from "@/components/PwaRuntime";
import { getAppSettings } from "@/db/repositories/ai-settings";
import { APP_THEME_COLOR } from "@/lib/app-colors";

export const metadata: Metadata = { title: "Text Studio", description: "Local writing workspace" };
// Colours the phone's status bar (and the browser bar in a tab); InterfaceRuntime moves it to a custom theme's colour.
export const viewport: Viewport = { themeColor: APP_THEME_COLOR };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const settings = getAppSettings().settings;
  const preferences = settings.interface;
  const themeProperties: Record<string, string> = {};
  const assignTheme = (key: string, property: string) => {
    const value = settings.theme[key];
    if (value !== undefined) themeProperties[property] = value;
  };
  assignTheme("deep", "--nai-deep");
  assignTheme("page", "--nai-page");
  assignTheme("panel", "--nai-panel");
  assignTheme("raised", "--nai-raised");
  assignTheme("hover", "--nai-hover");
  assignTheme("border", "--nai-border");
  assignTheme("accent", "--nai-accent");
  assignTheme("text", "--nai-text");
  assignTheme("user", "--nai-user");
  assignTheme("edited", "--nai-edited");
  assignTheme("bodyFont", "--nai-font-body");
  assignTheme("displayFont", "--nai-font-display");
  const style = {
    "--ui-font-size": `${preferences.uiFontSize}px`,
    "--editor-font-size": `${preferences.editorFontSize}px`,
    "--editor-line-height": preferences.lineHeight,
    "--paragraph-spacing": `${preferences.paragraphSpacing}em`,
    "--paragraph-indent": `${preferences.paragraphIndent}em`,
    "--max-line-width": `${preferences.maxLineWidth}px`,
    "--button-scale": preferences.buttonScale,
    ...themeProperties,
  } as CSSProperties;
  const initialSettings = { interface: preferences, theme: settings.theme };
  return (
    <html
      lang="en"
      style={style}
      data-spellcheck={String(preferences.spellcheck)}
      data-origin-highlighting={String(preferences.originHighlighting)}
      data-speech-highlight={preferences.speechHighlight}
      data-show-title={String(preferences.showTitle)}
      data-show-tips={String(preferences.showTips)}
      data-show-toolbox={String(preferences.showToolbox)}
      data-context-colors={String(preferences.contextColors)}
      data-swap-context-menu={String(preferences.swapContextMenu)}
      data-minibar={String(preferences.minibar)}
      data-gesture-controls={String(preferences.gestureControls)}
    >
      <body><InterfaceRuntime initialSettings={initialSettings} /><PwaRuntime />{children}</body>
    </html>
  );
}
