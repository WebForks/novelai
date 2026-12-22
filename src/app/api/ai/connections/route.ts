import { NextRequest, NextResponse } from "next/server";
import { aiConnectionWriteSchema } from "@/domain/ai";
import { createConnection, listConnections } from "@/db/repositories/ai-settings";

export const dynamic = "force-dynamic";
export function GET() { return NextResponse.json({ connections: listConnections() }); }
export async function POST(request: NextRequest) {
  try { return NextResponse.json(createConnection(aiConnectionWriteSchema.parse(await request.json())), { status: 201 }); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid connection" }, { status: 400 }); }
}
