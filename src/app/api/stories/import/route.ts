import { NextRequest, NextResponse } from "next/server";
import { importStory } from "@/db/repositories/stories";
import { importNativeStory } from "@/db/repositories/native-import";
import { parseStoryFile } from "@/lib/import-export/story-file";

export const runtime = "nodejs";

const clientErrors = new Set([
  "Unsupported file type. Use .txt, .json, .story, or .scenario.",
  "Invalid JSON story file.",
  "Invalid story document.",
  "Unsupported story file format.",
  "Unsupported or invalid NovelAI story document.",
]);

export async function POST(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Choose a story file." }, { status: 400 });
  }
  const files = form.getAll("file");
  if (files.length !== 1 || !(files[0] instanceof File)) {
    return NextResponse.json({ error: "Choose a story file." }, { status: 400 });
  }

  let parsed;
  try {
    parsed = parseStoryFile(files[0].name, await files[0].text());
  } catch (cause) {
    const message = cause instanceof Error && clientErrors.has(cause.message)
      ? cause.message
      : "Unsupported story file format.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  try {
    return NextResponse.json(parsed.native?importNativeStory(parsed.native):importStory(parsed), { status: 201 });
  } catch {
    return NextResponse.json({ error: "Could not import story." }, { status: 500 });
  }
}
