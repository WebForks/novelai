import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { commitDocument } from "@/db/repositories/stories";
import { scheduleSummaries } from "@/lib/summary/job";
import { hasActiveGeneration } from "@/lib/ai/generation-session";
const inputSchema=z.object({expectedRevision:z.number().int().nonnegative(),document:z.record(z.unknown()),kind:z.enum(["user-edit","user-input"]).optional()});
// While a reply is being written (maybe on another device) a save waits, with 423, instead of moving the story under the reply, which
// would then be thrown away when it finishes. The editor retries and, once the reply is in, reconciles the two.
export async function PUT(request:NextRequest,{params}:{params:Promise<{storyId:string}>}) { try { const body=inputSchema.parse(await request.json()), id=(await params).storyId; if(hasActiveGeneration(id))return NextResponse.json({error:"GENERATION_IN_PROGRESS"},{status:423}); const saved=commitDocument(id,body.expectedRevision,body.document,body.kind); scheduleSummaries(id); return NextResponse.json(saved); } catch(error) { const message=error instanceof Error?error.message:"Save failed"; return NextResponse.json({error:message},{status:message==="Story not found"?404:message==="REVISION_CONFLICT"?409:400}); } }
