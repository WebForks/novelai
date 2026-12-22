import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { modelRefSchema } from "@/domain/ai";
import { resolveModel } from "@/lib/ai/provider";
import { hasExactTokenIds, tokenizerForModel } from "@/lib/ai/tokenizer";

const inputSchema=z.union([z.object({text:z.string().max(2_000_000),model:modelRefSchema,details:z.boolean().optional()}).strict(),z.object({tokens:z.array(z.number().int().nonnegative()).max(2_000_000),model:modelRefSchema}).strict()]);
export async function POST(request:NextRequest){try{const input=inputSchema.parse(await request.json()),{model}=resolveModel(input.model),tokenizer=tokenizerForModel(model),exact=hasExactTokenIds(model);if("tokens" in input){if(!exact)throw new Error("TOKENIZER_IDS_UNAVAILABLE");const text=await tokenizer.decode(input.tokens,request.signal);return NextResponse.json({text,tokens:input.tokens,count:input.tokens.length,characters:text.length,accuracy:"exact",tokenizerId:model.tokenizerId})}const count=await tokenizer.countText(input.text,request.signal);if(!input.details)return NextResponse.json(count);if(!exact)return NextResponse.json({...count,text:input.text,characters:input.text.length});const tokens=await tokenizer.encode(input.text,request.signal),text=await tokenizer.decode(tokens,request.signal);return NextResponse.json({text,tokens,count:tokens.length,characters:text.length,accuracy:"exact",tokenizerId:model.tokenizerId})}catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Tokenization failed"},{status:400})}}
