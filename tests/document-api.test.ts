import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

declare global {
  var textStudioDb: Database.Database | undefined;
}
describe("document API", () => {
  let directory = "";

  afterEach(() => {
    const database = globalThis.textStudioDb;
    database?.close();
    delete globalThis.textStudioDb;
    delete process.env.DATABASE_URL;
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("persists Tiptap link marks and hardBreak nodes", async () => {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-document-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "document.sqlite")}`;
    // The database URL must be set before these modules initialize.
    const { createStory } = await import("@/db/repositories/stories");
    const { PUT } = await import("@/app/api/stories/[storyId]/document/route");
    const story = createStory({ title: "Tiptap document" });
    const request = new NextRequest(`http://localhost/api/stories/${story.id}/document`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedRevision: story.revision,
        document: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Text Studio", marks: [{ type: "link", attrs: { href: "https://example.test" } }] }, { type: "hardBreak" }, { type: "text", text: "continues" }] }],
        },
      }),
    });

    const response = await PUT(request, { params: Promise.resolve({ storyId: story.id }) });

    expect(response.status).toBe(200);
    expect((await response.json()).story.revision).toBe(1);
  });
});
