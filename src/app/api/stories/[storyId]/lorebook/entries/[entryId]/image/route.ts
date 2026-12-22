import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { deleteEntryImage, entryImage, setEntryImage } from "@/db/repositories/lorebook";

type Params={params:Promise<{storyId:string;entryId:string}>};
const DATA_URL=/^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)$/;
export async function GET(request:NextRequest,{params}:Params){const {storyId,entryId}=await params,image=entryImage(storyId,entryId);if(!image)return NextResponse.json({error:"No image"},{status:404});const versioned=Boolean(request.nextUrl.searchParams.get("v"));return new Response(new Uint8Array(image.data),{headers:{"content-type":image.mime,"x-content-type-options":"nosniff","content-security-policy":"default-src 'none'","cache-control":versioned?"private, max-age=31536000, immutable":"private, no-cache"}})}
export async function PUT(request:NextRequest,{params}:Params){try{const {storyId,entryId}=await params,{dataUrl}=z.object({dataUrl:z.string().max(3_000_000)}).parse(await request.json()),match=DATA_URL.exec(dataUrl);if(!match)throw new Error("Image must be a base64 data URL");return NextResponse.json({imageUpdatedAt:setEntryImage(storyId,entryId,match[1],Buffer.from(match[2],"base64"))})}catch(error){const message=error instanceof Error?error.message:"Could not save image";return NextResponse.json({error:message},{status:message==="Lorebook entry not found"?404:400})}}
export async function DELETE(_request:NextRequest,{params}:Params){const {storyId,entryId}=await params;return NextResponse.json({deleted:deleteEntryImage(storyId,entryId)})}
