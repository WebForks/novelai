import { describe, expect, it, vi } from "vitest";
import { branchNoteEntries, branchNotes, enabledTools, notesOf, parseQuestion, ToolStreamParser, toolInstructions } from "@/lib/tools/calls";
import { moonPhase, systemInfo, webSearch } from "@/lib/tools/run";

const all=new Set(["question","note","web-search","system-info"]);
// Feed one character at a time, the worst case for a streaming parser.
function stream(text:string,tools=all){const parser=new ToolStreamParser(tools);let prose="";for(const character of text)prose+=parser.push(character);prose+=parser.finish();return{prose,parser}}

describe("tool call parsing",()=>{
 it("passes plain prose through as it arrives",()=>{const parser=new ToolStreamParser(all);expect(parser.push("The door creaks")).toBe("The door creaks");expect(parser.push(" open.\nShe")).toBe(" open.\nShe")});
 it("holds back only a line that could still open a call",()=>{const parser=new ToolStreamParser(all);expect(parser.push("``")).toBe("");expect(parser.push("`py")).toBe("```py");expect(parser.push("thon\n")).toBe("thon\n")});
 it("removes a note and keeps the prose around it",()=>{const {prose,parser}=stream("She smiled.\n```ts-note\nShe knows about the key.\n```\nThen she left.");expect(prose).toBe("She smiled.\nThen she left.");expect(parser.calls).toEqual([{name:"note",body:"She knows about the key."}]);expect(parser.ended).toBe(false)});
 it("ends the reply at a question and drops what follows",()=>{const {prose,parser}=stream("The hall is dark.\n```ts-question\nGo in?\n1. Yes\n2. No, wait\n```\nMore text the model should not have written.");expect(prose).toBe("The hall is dark.\n");expect(parser.ended).toBe(true);expect(parseQuestion(parser.calls[0].body)).toEqual({question:"Go in?",options:["Yes","No, wait"]})});
 it("strips calls of tools that are off without ending the reply",()=>{const {prose,parser}=stream("A.\n```ts-question\nGo?\n1. Yes\n2. No\n```\nB.",new Set(["note"]));expect(prose).toBe("A.\nB.");expect(parser.ended).toBe(false)});
 it("keeps plain code fences as prose",()=>{expect(stream("```\nnot a call\n```\n").prose).toBe("```\nnot a call\n```\n")});
 it("closes a call the model left open at the end",()=>{const {parser}=stream("Text\n```ts-note\nunfinished");expect(parser.calls).toEqual([{name:"note",body:"unfinished"}])});
 it("needs at least two options for a question",()=>{expect(parseQuestion("Go in?\n1. Yes")).toBeNull()});
 it("only offers web search when a key is configured",()=>{const settings={questions:false,notes:false,webSearch:true,systemInfo:true};expect([...enabledTools(settings,false)]).toEqual(["system-info"]);expect(toolInstructions(enabledTools(settings,true))).toContain("ts-web-search")});
 it("collects notes along the current branch only",()=>{const nodes=[{id:"root",parentId:null,metadata:null},{id:"a",parentId:"root",metadata:{toolEvents:[{type:"note",text:"first"}]}},{id:"b",parentId:"a",metadata:{toolEvents:[{type:"note",text:"second"}]}},{id:"other",parentId:"a",metadata:{toolEvents:[{type:"note",text:"sibling"}]}}];expect(branchNotes(nodes,"b")).toEqual(["first","second"])});
 it("leaves out the notes of a reply a later one on the branch replaced",()=>{const nodes=[{id:"root",parentId:null,metadata:null},{id:"a",parentId:"root",metadata:{toolEvents:[{type:"note",text:"deleted"}]}},{id:"edit",parentId:"a",metadata:{toolEvents:[{type:"note",text:"mine"}]}},{id:"b",parentId:"edit",metadata:{replacesNodeId:"a",toolEvents:[{type:"note",text:"kept"}]}}];expect(branchNotes(nodes,"b")).toEqual(["mine","kept"]);expect(branchNotes(nodes,"edit")).toEqual(["deleted","mine"]);expect(branchNotes(nodes,"edit",20,"a")).toEqual(["mine"])});
 it("says which reply and event each note came from",()=>{const nodes=[{id:"root",parentId:null,metadata:null},{id:"a",parentId:"root",metadata:{toolEvents:[{type:"tool",name:"system-info",input:"",result:""},{type:"note",text:"first"}]}}];expect(branchNoteEntries(nodes,"a")).toEqual([{nodeId:"a",eventIndex:1,text:"first"}])});
 it("lists the notes one reply wrote, so the page can show each new one",()=>{expect(notesOf("a",{toolEvents:[{type:"note",text:"first"},{type:"question",question:"Go?",options:["Yes","No"]},{type:"note",text:"second"}]})).toEqual([{nodeId:"a",eventIndex:0,text:"first"},{nodeId:"a",eventIndex:2,text:"second"}]);expect(notesOf("a",{finishReason:"stop"})).toEqual([]);expect(notesOf("a",null)).toEqual([])});
 it("sends no tool instructions when every tool is off",()=>{const tools=enabledTools({questions:false,notes:false,webSearch:false,systemInfo:false},true);expect(tools.size).toBe(0);expect(toolInstructions(tools,200)).toBe("")});
});

describe("system info",()=>{
 it("knows the moon phase",()=>{expect(moonPhase(new Date(Date.UTC(2024,3,8,18))).name).toBe("new moon");expect(moonPhase(new Date(Date.UTC(2024,3,23,23))).name).toBe("full moon")});
 it("reports the date without location details",()=>{const info=systemInfo("Test Model",new Date(2026,9,18,15,30));expect(info).toContain("Sunday, October 18, 2026");expect(info).toContain("You are running as: Test Model");expect(info).not.toMatch(/GMT|UTC|America|Europe/)});
 it("searches Brave with SafeSearch off and strips snippet markup",async()=>{
  const fetchMock=vi.fn(async()=>Response.json({web:{results:[{title:"Moon &amp; tides",url:"https://example.com/moon",description:"The <strong>moon</strong> pulls &quot;tides&quot;."}]}}));vi.stubGlobal("fetch",fetchMock);
  try{
   expect(await webSearch({provider:"brave",apiKey:"key"},"moon tides",new AbortController().signal)).toBe('1. Moon & tides (https://example.com/moon)\nThe moon pulls "tides".');
   const [url,init]=fetchMock.mock.calls[0] as unknown as [URL,RequestInit];
   expect(url.searchParams.get("q")).toBe("moon tides");expect(url.searchParams.get("safesearch")).toBe("off");expect((init.headers as Record<string,string>)["X-Subscription-Token"]).toBe("key");
  }finally{vi.unstubAllGlobals()}
 });
});
