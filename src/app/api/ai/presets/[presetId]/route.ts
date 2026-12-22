import {NextRequest,NextResponse} from "next/server";
import {z} from "zod";
import {modelRefSchema} from "@/domain/ai";
import {generationSettingsSchema} from "@/lib/ai/provider";
import {deletePreset,getPreset,updatePreset} from "@/db/repositories/presets";
const patch=z.object({expectedRevision:z.number().int().nonnegative(),name:z.string().trim().min(1).max(160).optional(),model:modelRefSchema.optional(),settings:generationSettingsSchema.optional()}).strict(),remove=z.object({expectedRevision:z.number().int().nonnegative()}).strict();
function failure(cause:unknown){const error=cause instanceof Error?cause.message:"Preset request failed",status=error==="Preset not found"?404:error==="REVISION_CONFLICT"?409:400;return NextResponse.json({error},{status})}
export async function GET(_request:NextRequest,{params}:{params:Promise<{presetId:string}>}){const preset=getPreset((await params).presetId);return preset?NextResponse.json(preset):NextResponse.json({error:"Preset not found"},{status:404})}
export async function PATCH(request:NextRequest,{params}:{params:Promise<{presetId:string}>}){try{const body=patch.parse(await request.json()),{expectedRevision,...input}=body;return NextResponse.json(updatePreset((await params).presetId,expectedRevision,input))}catch(cause){return failure(cause)}}
export async function DELETE(request:NextRequest,{params}:{params:Promise<{presetId:string}>}){try{const body=remove.parse(await request.json());deletePreset((await params).presetId,body.expectedRevision);return new NextResponse(null,{status:204})}catch(cause){return failure(cause)}}
