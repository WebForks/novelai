import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { commitDocument, createStory, listStories } from "@/db/repositories/stories";
import { parseStoryFile } from "@/lib/import-export/story-file";
import { storyInputSchema } from "@/domain/models";
export const dynamic = "force-dynamic";
export function GET() { return NextResponse.json(listStories()); }
// Text shared from another app starts the story as if the reader had typed it, read the same way as an imported .txt file.
export async function POST(request: NextRequest) {
  try {
    const { text, ...input } = storyInputSchema.parse(await request.json());
    const document = text?.trim() ? parseStoryFile("shared.txt", text).document : null;
    const created = db.transaction(() => {
      const story = createStory(input);
      if (!document) return story;
      return commitDocument(story.id, story.revision, document, "user-edit").story;
    })();
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid story request" }, { status: 400 });
  }
}
