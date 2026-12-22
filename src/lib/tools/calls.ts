import type { ToolSettings } from "@/domain/models";
import { replacedReplyId } from "@/lib/editor/alternatives";

// Tools follow otaku's convention: the model writes a fenced block whose info string is
// `ts-` plus the tool name, and the app parses it out of the streamed text. The API's
// `tools` field is never sent, so tools work on any chat model, including local
// finetunes whose templates have no tool support.
export type ToolName="question"|"note"|"web-search"|"system-info";
export type ToolCall={name:string;body:string};
export type ToolEvent={type:"note";text:string}|{type:"question";question:string;options:string[]}|{type:"tool";name:"web-search"|"system-info";input:string;result:string};

// Tools the app answers itself; their call ends the reply, the app replies, and the model continues.
export const SYSTEM_TOOLS=new Set(["web-search","system-info"]);
export const MAX_TOOL_ROUNDS=3;
const OPEN=/^\s*```ts-([a-z]+(?:-[a-z]+)*)\s*$/,CLOSE=/^\s*```\s*$/,FENCE_START="```ts-";

export function enabledTools(settings:ToolSettings,webSearchConfigured:boolean){
 const tools=new Set<ToolName>();
 if(settings.questions)tools.add("question");if(settings.notes)tools.add("note");if(settings.webSearch&&webSearchConfigured)tools.add("web-search");if(settings.systemInfo)tools.add("system-info");
 return tools;
}
export const endsReply=(name:string,tools:Set<string>)=>tools.has(name)&&(name==="question"||SYSTEM_TOOLS.has(name));

// Line-based, as otaku's parser is: a fence counts only at the start of a line, so a
// partial line is held back only while it could still turn into an opening fence.
export class ToolStreamParser{
 raw="";calls:ToolCall[]=[];ended=false;
 private line="";private lineIsProse=false;private open:{name:string;lines:string[]}|null=null;
 constructor(private tools:Set<string>){}
 push(delta:string){
  if(this.ended)return"";
  let prose="";
  for(const character of delta){
   if(this.ended)break;
   this.raw+=character;
   if(character==="\n"){prose+=this.endLine(true);continue}
   this.line+=character;
   if(this.lineIsProse){prose+=character;continue}
   if(!this.open&&!couldOpen(this.line)){this.lineIsProse=true;prose+=this.line}
  }
  return prose;
 }
 finish(){
  if(this.ended||!this.line)return this.closeOpen()??"";
  const prose=this.endLine(false);this.closeOpen();return prose;
 }
 private endLine(newline:boolean){
  const line=this.line,wasProse=this.lineIsProse;this.line="";this.lineIsProse=false;
  if(wasProse)return newline?"\n":"";
  const opened=OPEN.exec(line);
  if(this.open){
   if(CLOSE.test(line)){this.closeOpen();return""}
   if(opened){this.closeOpen();if(!this.ended)this.open={name:opened[1],lines:[]};return""}
   this.open.lines.push(line);return"";
  }
  if(opened){this.open={name:opened[1],lines:[]};return""}
  return line+(newline?"\n":"");
 }
 private closeOpen(){
  if(!this.open)return null;
  const call={name:this.open.name,body:this.open.lines.join("\n").trim()};this.open=null;this.calls.push(call);
  if(endsReply(call.name,this.tools))this.ended=true;
  return"";
 }
}
function couldOpen(line:string){const start=line.trimStart();return start.length<=FENCE_START.length?FENCE_START.startsWith(start):start.startsWith(FENCE_START)}

export function parseQuestion(body:string):{question:string;options:string[]}|null{
 const question:string[]=[],options:string[]=[];
 for(const line of body.split("\n").map((item)=>item.trim()).filter(Boolean)){const option=/^(?:\d+[.)]|[-*])\s+(.+)$/.exec(line);if(option)options.push(option[1].trim());else if(!options.length)question.push(line)}
 return options.length>=2?{question:question.join(" ")||"What happens next?",options:options.slice(0,5)}:null;
}

type NodeLike={id:string;parentId:string|null;metadata:unknown};
const toolEventsOf=(metadata:unknown)=>metadata&&typeof metadata==="object"&&"toolEvents" in metadata&&Array.isArray(metadata.toolEvents)?metadata.toolEvents as ToolEvent[]:[];
// A note is found again by the generation that wrote it and its place among that generation's tool events.
export type BranchNote={nodeId:string;eventIndex:number;text:string};
// The notes one generation wrote, given its id and metadata.
export const notesOf=(nodeId:string,metadata:unknown):BranchNote[]=>toolEventsOf(metadata).flatMap((event,eventIndex)=>event?.type==="note"&&typeof event.text==="string"?[{nodeId,eventIndex,text:event.text}]:[]);
// Notes from the versions on the path to `nodeId`, oldest first, so undo and branches see what that branch's model wrote. A reply the reader
// deleted and sent again is left out like a retried one: a later reply on the path names it as the one it replaces. `replacing` names
// a reply the next one is about to replace.
export function branchNoteEntries(nodes:NodeLike[],nodeId:string,limit=20,replacing?:string){
 const byId=new Map(nodes.map((node)=>[node.id,node])),notes:BranchNote[]=[],seen=new Set<string>(),replaced=new Set(replacing?[replacing]:[]);
 for(let current=byId.get(nodeId);current&&!seen.has(current.id);current=current.parentId?byId.get(current.parentId):undefined){
  seen.add(current.id);
  if(!replaced.has(current.id))notes.unshift(...notesOf(current.id,current.metadata));
  const replacedId=replacedReplyId(current.metadata);if(replacedId)replaced.add(replacedId);
 }
 return notes.slice(-limit);
}
export const branchNotes=(nodes:NodeLike[],nodeId:string,limit=20,replacing?:string)=>branchNoteEntries(nodes,nodeId,limit,replacing).map((note)=>note.text);
export function questionOf(metadata:unknown){
 const question=toolEventsOf(metadata).find((event)=>event?.type==="question");
 return question&&question.type==="question"?question:null;
}

// Telling the model how much story fits lets it finish its passage before the cut, leaving the end of the reply free for a question.
export const wordsFor=(tokens:number)=>Math.max(5,Math.round(tokens*.7/5)*5);
export function toolInstructions(tools:Set<ToolName>,proseTokens?:number){
 if(!tools.size)return"";
 const fence="```";
 const sections=[
  `## Tools\n\nIn this story you can use the tools below. Call one by writing a fenced block on lines of its own: an opening line ${fence}ts-<tool name>, the content, then a closing line ${fence}. The reader never sees these blocks.${proseTokens?` Each reply has room for about ${wordsFor(proseTokens)} words of story, and tool blocks do not count toward it. Finish the passage within that, then write any tool block that ends the reply.`:""}`,
  tools.has("question")?`### question\n\nTo let the reader decide what happens next at a real turning point, end your reply with:\n\n${fence}ts-question\nA short question\n1. First option\n2. Second option\n${fence}\n\nGive 2 to 5 options. The question is always the last thing in your reply. Do not ask one every reply.`:"",
  tools.has("note")?`### note\n\nTo remember something the reader should not see yet, such as a character's hidden intention, a secret, or a plan, write anywhere in your reply:\n\n${fence}ts-note\nYour note\n${fence}\n\nYour earlier notes are given to you as [Private notes].`:"",
  tools.has("web-search")?`### web-search\n\nTo look up a real-world fact, write the search query on one line inside a ${fence}ts-web-search block, then stop. You will receive the results and then continue the story.`:"",
  tools.has("system-info")?`### system-info\n\nTo learn the current date, time, and moon phase, write an empty ${fence}ts-system-info block, then stop. You will receive the answer and then continue the story.`:"",
 ];
 return sections.filter(Boolean).join("\n\n");
}
