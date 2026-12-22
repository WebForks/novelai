import { describe, expect, it } from "vitest";
import { compileRequest, samplerCapabilities, thinkingCapability, type Model } from "@/lib/ai/provider";

const model=(overrides:Partial<Model>):Model=>({id:"m",connectionId:"c",backendKind:"llamacpp",label:"M",contextTokens:8192,maxOutputTokens:512,tokenizer:"cl100k_base",tokenizerId:"cl100k_base",estimatedTokenCounts:true,capabilities:{},profile:{},...overrides});
const body=(value:Model)=>compileRequest({kind:"generation",model:value,messages:[{role:"system",content:"System"},{role:"user",content:"Story"}],settings:{}}).body;

describe("sampler capabilities",()=>{
 it("shows every sampler on llama.cpp and vLLM",()=>{expect(samplerCapabilities("llamacpp",{}).minP).toMatchObject({state:"supported",default:.05});expect(samplerCapabilities("vllm",{}).topK.state).toBe("supported")});
 it("follows OpenRouter's supported_parameters",()=>{const caps=samplerCapabilities("openrouter",{supportedParameters:["top_k"],defaultParameters:{top_k:20}});expect(caps.topK).toMatchObject({state:"supported",default:20});expect(caps.minP.state).toBe("unsupported")});
 it("hides samplers on NanoGPT",()=>{expect(Object.values(samplerCapabilities("nanogpt",{supportedParameters:["top_k","min_p"]})).every((cap)=>cap.state==="unsupported")).toBe(true)});
});

describe("thinking control",()=>{
 it("reads OpenRouter reasoning metadata",()=>{expect(thinkingCapability("openrouter",{reasoning:{mandatory:false,supported_efforts:["xhigh","high","none"],default_effort:"high"}})).toEqual({kind:"effort",options:["xhigh","high"],canDisable:true,noneEffort:true,defaultEffort:"high"});expect(thinkingCapability("openrouter",{reasoning:{mandatory:true,supported_efforts:["high","low"]}})).toMatchObject({canDisable:false})});
 it("reads NanoGPT reasoning efforts",()=>{expect(thinkingCapability("nanogpt",{capabilities:{reasoning:true},reasoningEfforts:["none","low","high"]})).toEqual({kind:"effort",options:["low","high"],canDisable:true,noneEffort:true});expect(thinkingCapability("nanogpt",{capabilities:{reasoning:false}})).toBeNull()});
 it("sends the chosen setting in each backend's own field",()=>{
  expect(body(model({backendKind:"openrouter",thinking:{kind:"effort",options:["high"],canDisable:true,noneEffort:true},thinkingChoice:"off"})).reasoning).toEqual({effort:"none"});
  expect(body(model({backendKind:"openrouter",thinking:{kind:"effort",options:["high"],canDisable:true,noneEffort:false},thinkingChoice:"off"})).reasoning).toEqual({enabled:false});
  expect(body(model({backendKind:"nanogpt",thinking:{kind:"effort",options:["low"],canDisable:false,noneEffort:true},thinkingChoice:"low"})).reasoning_effort).toBe("low");
  expect(body(model({backendKind:"llamacpp",thinking:{kind:"toggle"},thinkingChoice:"off"})).chat_template_kwargs).toEqual({enable_thinking:false});
 });
 it("ignores a choice the model does not offer",()=>{expect(body(model({backendKind:"openrouter",thinking:{kind:"effort",options:["high"],canDisable:false,noneEffort:false},thinkingChoice:"off"})).reasoning).toBeUndefined()});
});

describe("OpenRouter prompt caching",()=>{
 it("marks the system prompt for Anthropic and Gemini models",()=>{const messages=body(model({backendKind:"openrouter",id:"anthropic/claude-sonnet-5.5"})).messages as Array<{content:unknown}>;expect(messages[0].content).toEqual([{type:"text",text:"System",cache_control:{type:"ephemeral"}}]);expect(messages[1].content).toBe("Story")});
 it("leaves other models to cache automatically",()=>{const messages=body(model({backendKind:"openrouter",id:"z-ai/glm-5.2"})).messages as Array<{content:unknown}>;expect(messages[0].content).toBe("System")});
});
