import {NextRequest,NextResponse} from "next/server";
import {z} from "zod";
import {modelRefSchema} from "@/domain/ai";
import {generationSettingsSchema} from "@/lib/ai/provider";
import {createPreset,duplicatePreset,listPresets} from "@/db/repositories/presets";
const input=z.union([z.object({name:z.string().trim().min(1).max(160),model:modelRefSchema,settings:generationSettingsSchema}).strict(),z.object({duplicateId:z.string().min(1),name:z.string().trim().min(1).max(160).optional()}).strict()]);
function failure(cause:unknown){const error=cause instanceof Error?cause.message:"Preset request failed";return NextResponse.json({error},{status:error==="Preset not found"?404:400})}
export async function GET(){return NextResponse.json({presets:listPresets()})}
export async function POST(request:NextRequest){try{const body=input.parse(await request.json());return NextResponse.json("duplicateId" in body?duplicatePreset(body.duplicateId,body.name):createPreset(body),{status:201})}catch(cause){return failure(cause)}}
