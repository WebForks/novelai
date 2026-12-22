import { NextRequest, NextResponse } from "next/server";
import { deleteShelf, updateShelf } from "@/db/repositories/stories";
import { shelfInputSchema } from "@/domain/models";
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ shelfId: string }> }) { try { const input=shelfInputSchema.parse(await request.json()); const updated=updateShelf((await params).shelfId,input.name); if(!updated)return NextResponse.json({error:"Shelf not found"},{status:404}); return NextResponse.json(updated); } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid shelf request" }, { status: 400 }); } }
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ shelfId: string }> }) { return NextResponse.json({ deleted: deleteShelf((await params).shelfId) }); }
