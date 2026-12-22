import { NextResponse } from "next/server";
import { providerCatalogs } from "@/lib/ai/provider";
export const dynamic="force-dynamic";
export function GET(){return NextResponse.json({providers:providerCatalogs()});}
