import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { addedText, addNote, changeNote, compactHistory, getStory, maintainHistory, selectNode, storySnapshot } from "@/db/repositories/stories";
import { hasActiveGeneration } from "@/lib/ai/generation-session";
import { scheduleSummaries } from "@/lib/summary/job";
// A private note, named by the reply that wrote it, its place among that reply's tool events, and its current text.
const note=z.object({nodeId:z.string().uuid(),eventIndex:z.number().int().nonnegative(),text:z.string()});
const input=z.union([
 z.object({expectedRevision:z.number().int(),nodeId:z.string().uuid()}),
 z.object({expectedRevision:z.number().int(),action:z.enum(["trim","flatten","reset-to-prompt","compact"])}),
 z.object({expectedRevision:z.number().int(),deleteNote:note}),
 z.object({expectedRevision:z.number().int(),editNote:note,replacement:z.string().trim().min(1).max(10_000)}),
 z.object({expectedRevision:z.number().int(),addNote:z.object({text:z.string().trim().min(1).max(10_000)})}),
]);
// ?previews=a,b returns the text each listed node added (at most 20), which the versions menu shows for each alternative reply.
export async function GET(request:NextRequest,{params}:{params:Promise<{storyId:string}>}) { const id=(await params).storyId; if(!getStory(id))return NextResponse.json({error:"Story not found"},{status:404}); const previews=request.nextUrl.searchParams.get("previews"); try { if(previews===null)return NextResponse.json(storySnapshot(id)); return NextResponse.json({previews:addedText(id,previews.split(",").filter(Boolean).slice(0,20))}); } catch(error) { return NextResponse.json({error:error instanceof Error?error.message:"History read failed"},{status:400}); } }
export async function POST(request:NextRequest,{params}:{params:Promise<{storyId:string}>}) { try { const body=input.parse(await request.json()),storyId=(await params).storyId;if("deleteNote" in body)return NextResponse.json(changeNote(storyId,body.expectedRevision,body.deleteNote,null));if("editNote" in body)return NextResponse.json(changeNote(storyId,body.expectedRevision,body.editNote,body.replacement));if("addNote" in body)return NextResponse.json(addNote(storyId,body.expectedRevision,body.addNote.text));if("action" in body){if(hasActiveGeneration(storyId))throw new Error("GENERATION_IN_PROGRESS");const maintained=body.action==="compact"?compactHistory(storyId,body.expectedRevision):maintainHistory(storyId,body.expectedRevision,body.action);scheduleSummaries(storyId);return NextResponse.json(maintained);}if(hasActiveGeneration(storyId))throw new Error("GENERATION_IN_PROGRESS");const selected=selectNode(storyId,body.expectedRevision,body.nodeId);scheduleSummaries(storyId);return NextResponse.json(selected); } catch(error) { const message=error instanceof Error?error.message:"History update failed"; return NextResponse.json({error:message},{status:message==="Story not found"||message==="NOTE_NOT_FOUND"?404:message==="REVISION_CONFLICT"?409:message==="GENERATION_IN_PROGRESS"?423:400}); } }
