import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";

describe("web app manifest", () => {
  it("has what Chrome checks before it installs the app", () => {
    const value = manifest();
    expect(value).toMatchObject({ id: "/", name: "Text Studio", short_name: "Text Studio", start_url: "/stories", scope: "/", display: "standalone" });
    // Chrome needs 192 and 512 pixel icons for any use; launchers crop the maskable ones to their own shape.
    expect((value.icons ?? []).map((icon) => `${icon.purpose}:${icon.sizes}`)).toEqual(expect.arrayContaining(["any:192x192", "any:512x512", "maskable:192x192", "maskable:512x512"]));
  });

  it("offers icon shortcuts and a share target that open pages the app has", () => {
    const value = manifest();
    expect((value.shortcuts ?? []).map((shortcut) => shortcut.url)).toEqual(["/stories?new=1", "/stories/last", "/stories"]);
    expect(value.share_target).toEqual({ action: "/share", method: "GET", params: { title: "title", text: "text", url: "url" } });
  });

  it("points at icon files of the size and type it declares", async () => {
    for (const icon of [...(manifest().icons ?? []), ...(manifest().shortcuts ?? []).flatMap((shortcut) => shortcut.icons ?? [])]) {
      const file = path.join(process.cwd(), "public", icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      const { width, height, format } = await sharp(file).metadata();
      expect(`${width}x${height}`, icon.src).toBe(icon.sizes);
      expect(`image/${format}`, icon.src).toBe(icon.type);
    }
  });
});
