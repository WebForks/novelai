import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { commitDocument, getStory, storySnapshot, updateStory } from "@/db/repositories/stories";
import { userScriptResultSchema } from "@/domain/models";
import { hasActiveGeneration } from "@/lib/ai/generation-session";
import { documentText } from "@/lib/editor/history";
import { scheduleSummaries } from "@/lib/summary/job";

const inputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  result: userScriptResultSchema,
}).strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ storyId: string }> }) {
  try {
    const { expectedRevision, result } = inputSchema.parse(await request.json());
    const { storyId } = await params;
    if (hasActiveGeneration(storyId)) throw new Error("GENERATION_IN_PROGRESS");
    let textChanged = false;
    const snapshot = db.transaction(() => {
      let story = getStory(storyId);
      if (!story) throw new Error("Story not found");
      if (story.revision !== expectedRevision) throw new Error("REVISION_CONFLICT");
      const current = storySnapshot(storyId);
      const patch: Record<string, string> = {};
      if (result.memory !== undefined && result.memory !== story.memory) patch.memory = result.memory;
      if (result.authorsNote !== undefined && result.authorsNote !== story.authors_note) patch.authorsNote = result.authorsNote;
      if (Object.keys(patch).length) story = updateStory(storyId, story.revision, patch);
      if (result.text !== undefined && result.text !== documentText(current.document)) {
        const document = {
          type: "doc",
          content: result.text.split(/\r\n?|\n/).map((text) => ({
            type: "paragraph",
            ...(text ? { content: [{ type: "text", text, marks: [{ type: "origin", attrs: { kind: "edited", sourceNodeId: story.currentNodeId } }] }] } : {}),
          })),
        };
        const committed = commitDocument(storyId, story.revision, document);
        textChanged = true;
        return { story: committed.story, document: committed.document, nodes: committed.nodes };
      }
      return { ...current, story };
    })();
    if (textChanged) scheduleSummaries(storyId);
    return NextResponse.json(snapshot);
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : "Could not apply script changes";
    const status = error === "REVISION_CONFLICT" ? 409 : error === "GENERATION_IN_PROGRESS" ? 423 : error === "Story not found" ? 404 : 400;
    return NextResponse.json({ error }, { status });
  }
}
