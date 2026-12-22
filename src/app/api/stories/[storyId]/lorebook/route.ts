import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createLoreCategory, createLoreEntry, deleteLorebookItems, importLorebook, lorebook, reorderLorebook, updateLoreCategory, updateLoreEntry } from "@/db/repositories/lorebook";
import { loreCategorySchema, loreEntrySchema } from "@/domain/models";
import { novelAILorebookV6Schema } from "@/lib/lorebook/export";

const base = z.object({ expectedRevision: z.number().int().nonnegative() });
const importSchema = novelAILorebookV6Schema;
const postSchema = z.union([
  base.extend({ entry: loreEntrySchema }).strict(),
  base.extend({ category: loreCategorySchema }).strict(),
  base.extend({ import: importSchema }).strict(),
]);
const patchSchema = z.union([
  base.extend({ entryId: z.string().min(1), entry: loreEntrySchema }).strict(),
  base.extend({ categoryId: z.string().min(1), category: loreCategorySchema }).strict(),
  base.extend({ order: z.array(z.string().min(1)) }).strict(),
]);
const deleteSchema = base.extend({ ids: z.array(z.string().min(1)).min(1), deleteContainingEntries: z.boolean() }).strict();
function failure(cause: unknown) {
  const error = cause instanceof Error ? cause.message : "Lorebook request failed";
  const status = error === "Story not found" ? 404 : error === "REVISION_CONFLICT" ? 409 : 400;
  return NextResponse.json({ error: error === "REVISION_CONFLICT" ? "Story changed in another tab" : error, ...(error === "REVISION_CONFLICT" ? { code: "REVISION_CONFLICT" } : {}) }, { status });
}
export async function GET(_request: NextRequest, { params }: { params: Promise<{ storyId: string }> }) {
  try { return NextResponse.json(lorebook((await params).storyId)); } catch (cause) { return failure(cause); }
}
export async function POST(request: NextRequest, { params }: { params: Promise<{ storyId: string }> }) {
  const storyId = (await params).storyId;
  try {
    const body = postSchema.parse(await request.json());
    if ("import" in body) return NextResponse.json(importLorebook(storyId, body.expectedRevision, body.import));
    if ("category" in body) return NextResponse.json(createLoreCategory(storyId, body.expectedRevision, body.category));
    return NextResponse.json(createLoreEntry(storyId, body.expectedRevision, body.entry));
  } catch (cause) { return failure(cause); }
}
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ storyId: string }> }) {
  const storyId = (await params).storyId;
  try {
    const body = patchSchema.parse(await request.json());
    if ("order" in body) return NextResponse.json(reorderLorebook(storyId, body.expectedRevision, body.order));
    if ("category" in body) return NextResponse.json(updateLoreCategory(storyId, body.expectedRevision, body.categoryId, body.category));
    return NextResponse.json(updateLoreEntry(storyId, body.expectedRevision, body.entryId, body.entry));
  } catch (cause) { return failure(cause); }
}
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ storyId: string }> }) {
  const storyId = (await params).storyId;
  try {
    const body = deleteSchema.parse(await request.json());
    return NextResponse.json(deleteLorebookItems(storyId, body.expectedRevision, body.ids, body.deleteContainingEntries));
  } catch (cause) { return failure(cause); }
}
