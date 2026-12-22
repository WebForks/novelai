import { NextRequest, NextResponse } from "next/server";
import { resetSummaries, scheduleSummaries } from "@/lib/summary/job";
import { deleteStory, duplicateStory, getStory, startAsScenario, storySnapshot, updateStory } from "@/db/repositories/stories";
import { storyPatchSchema } from "@/domain/models";
import { activeGeneration, stopGeneration } from "@/lib/ai/generation-session";
function response(fn: () => unknown) { try { return NextResponse.json(fn()); } catch (error) { const message=error instanceof Error ? error.message : "Request failed"; return NextResponse.json({ error: message }, { status: message === "Story not found" ? 404 : message === "REVISION_CONFLICT" ? 409 : 400 }); } }
// ?known=<revision> is an open editor checking whether it is up to date: when nothing changed it gets a short answer instead of
// the whole story and its version list. Either way it learns of a reply being written, so it can attach and show it.
export async function GET(request: NextRequest, { params }: { params: Promise<{ storyId: string }> }) { const id=(await params).storyId,story=getStory(id); if(!story)return NextResponse.json({error:"Story not found"},{status:404}); const known=request.nextUrl.searchParams.get("known")?.trim()??"",generation=activeGeneration(id); if(known!==""&&/^\d+$/.test(known)&&Number(known)===story.revision)return NextResponse.json({unchanged:true,story:{id:story.id,revision:story.revision,currentNodeId:story.currentNodeId},generation}); return NextResponse.json({...storySnapshot(id),generation}); }
export async function PATCH(request: NextRequest,{params}:{params:Promise<{storyId:string}>}) { const id=(await params).storyId; let input:ReturnType<typeof storyPatchSchema.parse>; try{input=storyPatchSchema.parse(await request.json())}catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Invalid story update"},{status:400})} return response(()=>{const updated=updateStory(id,input.expectedRevision,input);if(input.contextSettings)scheduleSummaries(id);return updated}); }
export async function DELETE(_request:NextRequest,{params}:{params:Promise<{storyId:string}>}) {
  const id=(await params).storyId;
  const activeGen=activeGeneration(id),activeChat=activeGeneration(`chat:${id}`);
  if(activeGen)void stopGeneration(id,activeGen.requestId).catch(()=>undefined);
  if(activeChat)void stopGeneration(`chat:${id}`,activeChat.requestId).catch(()=>undefined);
  const res=response(()=>({deleted:deleteStory(id)}));
  resetSummaries(id,false);
  return res;
}
export async function POST(request:NextRequest,{params}:{params:Promise<{storyId:string}>}) { const id=(await params).storyId; let body:Record<string,unknown>; try{const raw:unknown=await request.json();if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("Invalid request");body=raw as Record<string,unknown>}catch{return NextResponse.json({error:"Invalid request"},{status:400})} if(body.action==="duplicate")return response(()=>duplicateStory(id));if(body.action==="start-scenario")return response(()=>startAsScenario(id));return NextResponse.json({error:"Unknown action"},{status:400}); }
