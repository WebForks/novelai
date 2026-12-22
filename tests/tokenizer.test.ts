import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/ai/tokenize/route";
import { demoModel } from "@/lib/ai/provider";
import { hasExactTokenIds, proseMeter, tokenizerForModel } from "@/lib/ai/tokenizer";

const request=(body:unknown)=>new NextRequest("http://localhost/api/ai/tokenize",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});

describe("tokenizer details",()=>{
 it("preserves the count response and round-trips exact Demo IDs",async()=>{
  const normal=await (await POST(request({text:"hello",model:{connectionId:null,modelId:"demo"}}))).json();
  expect(normal).toEqual({count:1,accuracy:"exact",tokenizerId:"cl100k_base"});
  const details=await (await POST(request({text:"hello 😀",model:{connectionId:null,modelId:"demo"},details:true}))).json();
  expect(details).toMatchObject({text:"hello 😀",characters:8,accuracy:"exact",tokenizerId:"cl100k_base"});expect(details.tokens).toBeInstanceOf(Array);
  const decoded=await (await POST(request({tokens:details.tokens,model:{connectionId:null,modelId:"demo"}}))).json();
  expect(decoded).toMatchObject({text:"hello 😀",tokens:details.tokens,count:details.tokens.length});
  const empty=await (await POST(request({text:"",model:{connectionId:null,modelId:"demo"},details:true}))).json();expect(empty).toMatchObject({text:"",tokens:[],count:0,characters:0});
 });

 it("does not treat a fallback encoding as exact remote model evidence",async()=>{
  const fallback={...demoModel,id:"remote",backendKind:"vllm" as const,connectionId:"connection",estimatedTokenCounts:false,profile:{}};
  expect(hasExactTokenIds(fallback)).toBe(false);
  const estimated={...fallback,estimatedTokenCounts:true},count=await tokenizerForModel(estimated).countText("ordinary text");
  expect(count.accuracy).toBe("estimated");
  expect(hasExactTokenIds({...fallback,profile:{tokenizerId:"cl100k_base"}})).toBe(true);
 });

 it("cuts story text at its token budget without splitting a word",()=>{
  const meter=proseMeter(demoModel);
  expect(meter.count(" One two three")).toBe(3);
  expect(meter.cutoff(" One two",3)).toBeNull();
  // " Zephyrinthos" is five tokens; a budget of three ends inside it, so the cut waits for the word to finish, then lands after it.
  expect(meter.cutoff(" One Zephyr",3)).toBeNull();
  expect(meter.cutoff(" One Zephyrinthos tale",3)).toBe(" One Zephyrinthos".length);
  expect(meter.cutoff(" Alpha beta. Gamma",3)).toBe(" Alpha beta.".length);
  expect(meter.count("<|endoftext|>")).toBeGreaterThan(1);
  const unknown=proseMeter({...demoModel,tokenizerId:"llama3"} as unknown as typeof demoModel);
  expect(unknown.count("abcdefgh")).toBe(2);expect(unknown.cutoff("abcd efgh ijk",2)).toBe(9);
 });

 it("rejects malformed token IDs",async()=>{const response=await POST(request({tokens:[1,-2],model:{connectionId:null,modelId:"demo"}}));expect(response.status).toBe(400)});
});

