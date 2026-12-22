import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAppSettings, updateAppSettings } from "@/db/repositories/ai-settings";

export const dynamic="force-dynamic";
export function GET(){return NextResponse.json(getAppSettings())}
export async function PATCH(request:NextRequest){try{const input=z.object({expectedRevision:z.number().int().nonnegative(),settings:z.unknown()}).parse(await request.json());return NextResponse.json(updateAppSettings(input.expectedRevision,input.settings))}catch(error){const message=error instanceof Error?error.message:"Invalid settings";return NextResponse.json({error:message},{status:message==="REVISION_CONFLICT"?409:400})}}
