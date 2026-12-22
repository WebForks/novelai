import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStory } from "@/db/repositories/stories";
import { clearParagraphSummaries } from "@/db/repositories/summaries";
import { resetSummaries, scheduleSummaries, summaryStatus } from "@/lib/summary/job";

export const dynamic="force-dynamic";
export async function GET(_request:NextRequest,{params}:{params:Promise<{storyId:string}>}){const id=(await params).storyId;return getStory(id)?NextResponse.json(summaryStatus(id)):NextResponse.json({error:"Story not found"},{status:404})}
export async function POST(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){const id=(await params).storyId;if(!getStory(id))return NextResponse.json({error:"Story not found"},{status:404});const body=z.object({action:z.enum(["run","resummarize"])}).safeParse(await request.json().catch(()=>null));if(!body.success)return NextResponse.json({error:"Invalid summary request"},{status:400});if(body.data.action==="resummarize"){clearParagraphSummaries(id);resetSummaries(id,true)}else scheduleSummaries(id);return NextResponse.json(summaryStatus(id))}
