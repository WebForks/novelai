import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { db } from "../client";

export const webSearchProviderSchema=z.enum(["brave","tavily","exa"]);
export type WebSearchConfig={provider:z.infer<typeof webSearchProviderSchema>;apiKey:string};
export const BRAVE_ENV_KEY="TEXTSTUDIO_BRAVE_API_KEY";
const startupBraveEnv=process.env[BRAVE_ENV_KEY]?.trim()||null;
const envFile=()=>process.env.TEXTSTUDIO_ENV_FILE||path.join(process.cwd(),".env");
const ENV_COMMENT="# Brave Search (saved from Settings → Integrations)";
const envKeyPrefix=`${BRAVE_ENV_KEY}=`;
export function readBraveEnvFile(){
 const file=envFile();
 if(!existsSync(/*turbopackIgnore: true*/file))return null;
 const lines=readFileSync(/*turbopackIgnore: true*/file,"utf8").split(/\r?\n/);
 let found:string|null=null;
 for(const line of lines){
  if(line.startsWith(envKeyPrefix)){
   const value=line.slice(envKeyPrefix.length).trim();
   if(value)found=value;
  }
 }
 return found;
}
function removeBraveEnvLines(current:string){
 const endsWithNewline=current.endsWith("\n"),eol=current.includes("\r\n")?"\r\n":"\n";
 const lines=current.split(/\r?\n/);
 if(endsWithNewline)lines.pop();
 const kept:string[]=[];
 for(let index=0;index<lines.length;index+=1){
  if(lines[index].startsWith(envKeyPrefix)){
   if(kept.at(-1)===ENV_COMMENT){
    kept.pop();
    if(kept.at(-1)===""&&(index===lines.length-1||kept.length>1))kept.pop();
   }
   continue;
  }
  kept.push(lines[index]);
 }
 if(!kept.length)return "";
 return `${kept.join(eol)}${endsWithNewline?eol:""}`;
}
function upsertBraveEnvLines(current:string,clean:string){
 const endsWithNewline=current.endsWith("\n"),eol=current.includes("\r\n")?"\r\n":"\n";
 const lines=current.split(/\r?\n/);
 if(endsWithNewline)lines.pop();
 let replaced=false;
 const kept:string[]=[];
 for(const line of lines){
  if(line.startsWith(envKeyPrefix)){
   if(!replaced){kept.push(`${envKeyPrefix}${clean}`);replaced=true}
   continue;
  }
  kept.push(line);
 }
 if(replaced)return `${kept.join(eol)}${endsWithNewline?eol:""}`;
 return `${current}${current&&!current.endsWith("\n")?"\n":""}\n${ENV_COMMENT}\n${envKeyPrefix}${clean}\n`;
}
// The Brave key is mirrored into .env so it survives a fresh database; other lines in the file are left untouched.
function writeBraveEnv(apiKey:string|null){
 const file=envFile(),current=existsSync(/*turbopackIgnore: true*/file)?readFileSync(/*turbopackIgnore: true*/file,"utf8"):"";
 const clean=apiKey===null?null:apiKey.replace(/[\r\n]/g,"").trim();
 const next=clean===null||clean===""?removeBraveEnvLines(current):upsertBraveEnvLines(current,clean);
 if(next!==current){
  writeFileSync(file,next,{mode:0o600});
  try{chmodSync(file,0o600)}catch{/* bind mount owned by another user */}
 }
 if(!clean)delete process.env[BRAVE_ENV_KEY];else process.env[BRAVE_ENV_KEY]=clean;
}
// Kept apart from app settings so the key is never sent back to the browser. A Brave key edited in .env wins over the stored copy,
// while a stale container startup env_file value cannot override a rotated key already saved to both SQLite and .env.
export function webSearchConfig():WebSearchConfig|null{
 const row=db.prepare("SELECT value FROM app_secrets WHERE name='web_search'").get() as {value:string}|undefined,braveKey=process.env[BRAVE_ENV_KEY]?.trim()||null,fileKey=readBraveEnvFile();
 if(!row)return (fileKey||braveKey)?{provider:"brave",apiKey:(fileKey||braveKey)!}:null;
 try{
  const parsed=JSON.parse(row.value) as unknown;
  if(parsed&&typeof parsed==="object"&&(parsed as {disabled?:unknown}).disabled===true){
   return fileKey?{provider:"brave",apiKey:fileKey}:null;
  }
  const value=z.object({provider:webSearchProviderSchema,apiKey:z.string().min(1)}).parse(parsed);
  if(value.provider!=="brave")return value;
  if(fileKey&&fileKey!==value.apiKey)return{...value,apiKey:fileKey};
  const staleStartupEnv=Boolean(fileKey&&fileKey===value.apiKey&&braveKey&&braveKey===startupBraveEnv&&braveKey!==fileKey);
  if(braveKey&&!staleStartupEnv)return{...value,apiKey:braveKey};
  return value;
 }catch{return null}
}
export function saveWebSearchConfig(config:WebSearchConfig|null){
 db.transaction(()=>{
  if(!config){
   db.prepare("INSERT INTO app_secrets (name,value,updated_at) VALUES ('web_search',?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(JSON.stringify({disabled:true}),Date.now());
   writeBraveEnv(null);
   return;
  }
  const trimmed=config.apiKey.replace(/[\r\n]/g,"").trim();
  if(!trimmed)throw new Error("Enter an API key for this provider");
  const normalized={...config,apiKey:trimmed};
  db.prepare("INSERT INTO app_secrets (name,value,updated_at) VALUES ('web_search',?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(JSON.stringify(normalized),Date.now());
  writeBraveEnv(normalized.provider==="brave"?normalized.apiKey:null);
 })();
}
