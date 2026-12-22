import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/client-api";
import { classifyFailure, draftOffer, reconcile, retryDelay, sameDocument, saveDelay } from "@/lib/editor/story-sync";

declare global {
  var textStudioDb: Database.Database | undefined;
}

describe("story sync rules", () => {
  it("saves half a second after typing stops, but within five seconds of the first unsaved edit", () => {
    expect(saveDelay(1000, 1000)).toBe(500);
    expect(saveDelay(5000, 1000)).toBe(500);
    expect(saveDelay(5800, 1000)).toBe(200);
    expect(saveDelay(9000, 1000)).toBe(0);
  });

  it("backs off between retries up to 30 seconds, with jitter", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((attempt) => retryDelay(attempt, 0.5))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(retryDelay(0, 0)).toBe(800);
    expect(retryDelay(0, 1)).toBe(1200);
  });

  it("tells a lost connection from a refusal", () => {
    expect(classifyFailure(new ApiError("Can't reach the server", 0))).toBe("offline");
    expect(classifyFailure(new ApiError("Bad gateway", 502))).toBe("offline");
    expect(classifyFailure(new ApiError("GENERATION_IN_PROGRESS", 423))).toBe("busy");
    expect(classifyFailure(new ApiError("REVISION_CONFLICT", 409))).toBe("conflict");
    expect(classifyFailure(new ApiError("Story not found", 404))).toBe("missing");
    expect(classifyFailure(new ApiError("Invalid", 400))).toBe("refused");
    expect(classifyFailure(new Error("Story editor is not ready"))).toBe("refused");
  });

  it("never lets one device's text silently replace another's", () => {
    const base = { revision: 4, currentNodeId: "a" };
    expect(reconcile(base, { revision: 4, currentNodeId: "a" }, { dirty: true, sameText: false })).toBe("unchanged");
    // Lore, settings or notes changed elsewhere: the text underneath is the same, so unsaved edits stay and save on top.
    expect(reconcile(base, { revision: 6, currentNodeId: "a" }, { dirty: true, sameText: false })).toBe("adopt");
    // The text changed elsewhere.
    expect(reconcile(base, { revision: 5, currentNodeId: "b" }, { dirty: false, sameText: false })).toBe("apply");
    expect(reconcile(base, { revision: 5, currentNodeId: "b" }, { dirty: true, sameText: false })).toBe("conflict");
    // This device's own save landed but its answer was lost: the screen already shows the server's text.
    expect(reconcile(base, { revision: 5, currentNodeId: "b" }, { dirty: true, sameText: true })).toBe("adopt");
  });

  it("offers a kept draft only when it differs from the server's text, saying when it was written on an older version", () => {
    const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const server = { currentNodeId: "b", document: doc("Server") };
    expect(draftOffer(null, server)).toBe("none");
    expect(draftOffer({ baseNodeId: "a", document: doc("Server") }, server)).toBe("discard");
    expect(draftOffer({ baseNodeId: "b", document: doc("Mine") }, server)).toBe("offer");
    expect(draftOffer({ baseNodeId: "a", document: doc("Mine") }, server)).toBe("offer-older");
    expect(sameDocument(doc("x"), doc("x"))).toBe(true);
  });
});

describe("story routes an open editor syncs with", () => {
  let directory = "";
  afterEach(() => {
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    delete process.env.DATABASE_URL;
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  async function setup() {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-sync-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "sync.sqlite")}`;
    const stories = await import("@/db/repositories/stories");
    const route = await import("@/app/api/stories/[storyId]/route");
    const document = await import("@/app/api/stories/[storyId]/document/route");
    return { stories, route, document };
  }
  const params = (storyId: string) => ({ params: Promise.resolve({ storyId }) });
  const json = (url: string, method: string, body: unknown) => new NextRequest(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("answers a check against the current revision briefly, and anything older with the whole story", async () => {
    const { stories, route } = await setup();
    const story = stories.createStory({ title: "Synced" });
    const fresh = await route.GET(new NextRequest(`http://localhost/api/stories/${story.id}?known=${story.revision}`), params(story.id));
    expect(await fresh.json()).toEqual({ unchanged: true, story: { id: story.id, revision: story.revision, currentNodeId: story.currentNodeId }, generation: null });
    const stale = await route.GET(new NextRequest(`http://localhost/api/stories/${story.id}?known=${story.revision - 1}`), params(story.id));
    expect(await stale.json()).toMatchObject({ story: { id: story.id, revision: story.revision }, document: expect.any(Object), nodes: expect.any(Array) });
    const missing = await route.GET(new NextRequest("http://localhost/api/stories/00000000-0000-4000-8000-000000000000?known=0"), params("00000000-0000-4000-8000-000000000000"));
    expect(missing.status).toBe(404);
  });

  it("lets the library favourite and shelve a story without moving its revision, so an open editor keeps saving", async () => {
    const { stories, route, document } = await setup();
    const story = stories.createStory({ title: "Favourite" });
    // The library's copy of the revision may be stale; a favourite doesn't need it.
    const favourite = await route.PATCH(json(`http://localhost/api/stories/${story.id}`, "PATCH", { favorite: true, expectedRevision: story.revision + 7 }), params(story.id));
    expect(favourite.status).toBe(200);
    expect(await favourite.json()).toMatchObject({ favorite: true, revision: story.revision });
    const saved = await document.PUT(json(`http://localhost/api/stories/${story.id}/document`, "PUT", { expectedRevision: story.revision, document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Still saving." }] }] } }), params(story.id));
    expect(saved.status).toBe(200);
    // Anything that changes the story itself still needs the current revision.
    const title = await route.PATCH(json(`http://localhost/api/stories/${story.id}`, "PATCH", { title: "Renamed", favorite: false, expectedRevision: story.revision }), params(story.id));
    expect(title.status).toBe(409);
  });
});
