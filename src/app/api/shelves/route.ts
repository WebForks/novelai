import { NextRequest, NextResponse } from "next/server";
import { createShelf, listShelves } from "@/db/repositories/stories";
import { shelfInputSchema } from "@/domain/models";
export const dynamic = "force-dynamic";
export function GET() { return NextResponse.json(listShelves()); }
export async function POST(request: NextRequest) { try { const input = shelfInputSchema.parse(await request.json()); return NextResponse.json(createShelf(input.name), { status: 201 }); } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid shelf request" }, { status: 400 }); } }
