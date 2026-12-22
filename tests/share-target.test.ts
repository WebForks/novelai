import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

declare global { var textStudioDb: Database.Database | undefined }

describe("stories started from shared text", () => {
  let directory = "";
  afterEach(() => {
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    delete process.env.DATABASE_URL;
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("starts the story with the text, one paragraph per line, as if the reader had typed it", async () => {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-share-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "share.sqlite")}`;
    const route = await import("@/app/api/stories/route");
    const stories = await import("@/db/repositories/stories");
    const response = await route.POST(new NextRequest("http://localhost/api/stories", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Shared", mode: "storyteller", text: "The tide came in.\nGulls cried." }) }));
    expect(response.status).toBe(201);
    const story = await response.json() as { id: string; title: string; revision: number };
    expect(story).toMatchObject({ title: "Shared", revision: 1 });
    expect(stories.storySnapshot(story.id).document).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "The tide came in." }] }, { type: "paragraph", content: [{ type: "text", text: "Gulls cried." }] }] });
    // Without text a story starts empty, as before.
    const empty = await (await route.POST(new NextRequest("http://localhost/api/stories", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "storyteller" }) }))).json() as { revision: number };
    expect(empty.revision).toBe(0);
  });
});
