import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { BRAVE_ENV_KEY, readBraveEnvFile, saveWebSearchConfig, webSearchConfig, webSearchProviderSchema } from "@/db/repositories/integrations";

export const dynamic="force-dynamic";
const status=()=>{const config=webSearchConfig();return{webSearch:{provider:config?.provider??null,configured:Boolean(config)}}};
export function GET(){return NextResponse.json(status())}
export async function PUT(request:NextRequest){try{const input=z.object({webSearch:z.object({provider:webSearchProviderSchema,apiKey:z.string().trim().min(1).max(500).regex(/^\S+$/,"API keys cannot contain spaces or line breaks").optional()}).nullable()}).parse(await request.json());if(!input.webSearch)saveWebSearchConfig(null);else{const saved=webSearchConfig(),envFallback=input.webSearch.provider==="brave"?(readBraveEnvFile()||process.env[BRAVE_ENV_KEY]?.trim()||undefined):undefined,apiKey=input.webSearch.apiKey??(saved?.provider===input.webSearch.provider?saved.apiKey:undefined)??envFallback;if(!apiKey)throw new Error("Enter an API key for this provider");saveWebSearchConfig({provider:input.webSearch.provider,apiKey})}return NextResponse.json(status())}catch(error){const fsError=error&&typeof error==="object"&&"code" in error&&typeof (error as {code?:unknown}).code==="string"&&/^(EACCES|EROFS|ENOENT|EPERM|ENOSPC)$/.test((error as {code:string}).code);return NextResponse.json({error:error instanceof Error?error.message:"Invalid integration settings"},{status:fsError?500:400})}}
