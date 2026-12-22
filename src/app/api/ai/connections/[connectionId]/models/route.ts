import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { replaceModels, updateModelPreferences } from "@/db/repositories/ai-settings";

const inputSchema=z.object({expectedRevision:z.number().int().nonnegative(),models:z.array(z.unknown())});
export async function PUT(request:NextRequest,{params}:{params:Promise<{connectionId:string}>}){try{const input=inputSchema.parse(await request.json());return NextResponse.json(replaceModels((await params).connectionId,input.expectedRevision,input.models))}catch(error){const message=error instanceof Error?error.message:"Invalid models";return NextResponse.json({error:message},{status:message==="Connection not found"?404:message==="REVISION_CONFLICT"?409:400})}}
const preferenceSchema=z.object({modelId:z.string().trim().min(1).max(240),thinking:z.string().trim().min(1).max(40).nullable()});
export async function PATCH(request:NextRequest,{params}:{params:Promise<{connectionId:string}>}){try{const input=preferenceSchema.parse(await request.json());return NextResponse.json({preferences:updateModelPreferences((await params).connectionId,input.modelId,{thinking:input.thinking})})}catch(error){const message=error instanceof Error?error.message:"Invalid model preferences";return NextResponse.json({error:message},{status:message==="Model not found"?404:400})}}
