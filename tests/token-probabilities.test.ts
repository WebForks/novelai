import { describe, expect, it } from "vitest";
import { parseOpenAiTokenProbabilities, type TokenProbability } from "@/lib/ai/provider";
import { alignTokenProbabilities, canonicalProbabilityText, mapProbabilitiesToDocument } from "@/lib/editor/token-probabilities";
import { textStudioSchema } from "@/lib/editor/schema";

const probability=(text:string,bytes:number[]|undefined,logprob=-.5):TokenProbability=>({text,...(bytes?{bytes}:{}),logprob});

describe("token probability contracts",()=>{
 it("normalizes OpenAI records and rejects malformed metadata without text coupling",()=>{
  expect(parseOpenAiTokenProbabilities({logprobs:{content:[{token:" a",bytes:[32,97],logprob:-.1,top_logprobs:[{token:" b",bytes:[32,98],logprob:-1.2}]}]}})).toEqual({records:[{text:" a",bytes:[32,97],logprob:-.1,alternatives:[{text:" b",bytes:[32,98],logprob:-1.2}]}]});
  expect(parseOpenAiTokenProbabilities({logprobs:{content:[{token:"x",bytes:[256],logprob:-.1}]}})).toEqual({error:"PROBABILITY_DATA_INVALID"});
  expect(parseOpenAiTokenProbabilities({logprobs:{content:[{token:"x",logprob:.01}]}})).toEqual({error:"PROBABILITY_DATA_INVALID"});
  expect(parseOpenAiTokenProbabilities({})).toEqual({});
 });

 it("reconstructs split UTF-8 while exposing only scalar-aligned token spans",()=>{
  const records=[probability("A",[65]),probability("partial",[240,159]),probability("partial",[152,128]),probability("B",undefined)];
  expect(canonicalProbabilityText(records)).toBe("A😀B");
  const aligned=alignTokenProbabilities(records,"A😀B");
  expect(aligned.aligned).toBe(true);
  expect(aligned.spans.map(({from,to})=>[from,to])).toEqual([[0,1],[1,null],[null,3],[3,4]]);
 });

 it("maps paragraph boundaries to exact document positions",()=>{
  const sourceNodeId="generation-node",mark={type:"origin",attrs:{kind:"ai",sourceNodeId}},document=textStudioSchema.nodeFromJSON({type:"doc",content:[{type:"paragraph",content:[{type:"text",marks:[mark],text:"Hi"}]},{type:"paragraph",content:[{type:"text",marks:[mark],text:"there"}]}]});
  const records=[probability("Hi",undefined),probability("\n",undefined),probability("there",undefined)],mapped=mapProbabilitiesToDocument(records,"Hi\nthere",document,sourceNodeId);
  expect(mapped.aligned).toBe(true);
  expect(mapped.spans.map(({from,to})=>[from,to])).toEqual([[1,3],[3,5],[5,10]]);
 });
});
