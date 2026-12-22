import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { deleteConnection, updateConnection } from "@/db/repositories/ai-settings";

function failure(error: unknown) { const message=error instanceof Error?error.message:"Request failed"; return NextResponse.json({error:message},{status:message==="REVISION_CONFLICT"||message==="CONNECTION_REFERENCED"?409:message==="Connection not found"?404:400}); }
export async function PATCH(request:NextRequest,{params}:{params:Promise<{connectionId:string}>}){try{return NextResponse.json(updateConnection((await params).connectionId,await request.json()))}catch(error){return failure(error)}}
export async function DELETE(request:NextRequest,{params}:{params:Promise<{connectionId:string}>}){try{const input=z.object({expectedRevision:z.number().int().nonnegative()}).parse(await request.json());return NextResponse.json({deleted:deleteConnection((await params).connectionId,input.expectedRevision)})}catch(error){return failure(error)}}
