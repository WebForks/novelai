import { rewriterSettingsSchema, type RewriteAction, type RewriteLevel } from "@/domain/models";
import { readSseEvents } from "@/lib/ai/sse";

export const WORDS_PLACEHOLDER="{{words}}";
export const PARAGRAPHS_PLACEHOLDER="{{paragraphs}}";

const REPLY_RULE="Reply with the rewritten passage only: no preface, notes, headings, or quotation marks around it.";
// Asked only to keep the tense, a model retelling dialogue as narration slips into past tense: 6 of 8 condensed parts of a present-tense scene did.
// Naming the case kept all of them in the passage's tense.
const KEEP_VOICE="Keep the author's voice and point of view, and write in the passage's tense: a passage told in present tense (\"she walks\", \"he says\") stays in present tense, including where you retell dialogue as narration.";

// Shown and edited in the story sidebar; a story keeps its own copy once any prompt there is changed.
export const DEFAULT_REWRITE_ACTIONS:RewriteAction[]=[{id:"condense",label:"Condense",levels:[
 {id:"condense-little",label:"A little",prompt:`You edit story prose. Shorten the passage a little, to about 75% of its ${WORDS_PLACEHOLDER} words. Keep most of the dialogue and nearly everything else, but paraphrase each spoken line into a shorter version of itself and trim narration, description, and filler the same way. Keep every event, detail, name, and fact. ${KEEP_VOICE}\n\n${REPLY_RULE}`},
 {id:"condense-quite",label:"Quite a bit",prompt:`You edit story prose. Rewrite this ${WORDS_PLACEHOLDER}-word passage in about {{words:50%}} words: half its original length. Do not exceed {{words:55%}} words. The length budget is a requirement, not just a suggestion. Preserve every plot event and decision, the characters' names, and the important facts and details that later events may depend on. Remove most of the dialogue: retell what characters say in brief narration, and keep a quoted line only when its exact words matter. Cut repetition, minor details, description, and internal monologue as needed to meet the word budget. Do not keep extra detail at the expense of the length target. Write continuous story prose, not a summary or list. ${KEEP_VOICE}\n\n${REPLY_RULE}`},
 {id:"condense-lot",label:"A lot",prompt:`You edit story prose. Condense the passage to about a quarter of its ${WORDS_PLACEHOLDER} words or less. Keep only the important content: who is involved, what happens, decisions made, facts revealed, and anything later events may depend on. Leave out almost all detail, description, atmosphere, and dialogue. Write it as story prose, not a summary or list. ${KEEP_VOICE}\n\n${REPLY_RULE}`},
]}];

export function rewriteActions(contextSettings:unknown):RewriteAction[]{
 const stored=contextSettings&&typeof contextSettings==="object"?(contextSettings as {rewriter?:unknown}).rewriter:undefined;
 const parsed=rewriterSettingsSchema.safeParse(stored);
 return parsed.success?parsed.data.actions:DEFAULT_REWRITE_ACTIONS;
}

export const wordCount=(text:string)=>text.trim()?text.trim().split(/\s+/).length:0;
export const paragraphCount=(text:string)=>text.split("\n").filter((line)=>line.trim()).length;

// Each line of a passage is one paragraph, and the editor puts each line of the reply back as one. Paragraphs are numbered for the model so its reply can be rebuilt with the same count, whatever the level's prompt says; models keep numbered parts far more reliably than they count lines.
const MARKER=/(?:^|\n)[ \t]*\[(\d+)\][ \t]*/g;
const paragraphsOf=(text:string)=>text.split("\n").map((line)=>line.trim()).filter(Boolean);

function paragraphRule(count:number){
 return count===1
  ?"The passage is one paragraph. Reply with exactly one paragraph, with no line breaks."
  :`The passage has ${count} paragraphs, each starting with its number in brackets, like [1]. Rewrite each paragraph on its own into one paragraph, and reply with exactly ${count} paragraphs in the same order, each starting with the same number in brackets: [1] for the first, [2] for the second, up to [${count}]. Never merge, split, add, or drop a paragraph.`;
}

// A model asked to condense thousands of words in one reply loses the length target and copies most of the passage back. On a real 7,822-word scene,
// "Quite a bit" came back at 92% with long runs copied word for word, while the same scene in parts of about 1,000 words came back at 50-56% each.
// So a long passage is rewritten in parts of about this many words, each with its own word budget, and put back together.
export const PART_WORDS=1000;
export type RewritePart={text:string;paragraphs:number[]};
const SENTENCE_END=/(?<=[.!?…]["”’')\]]*)\s+/;

// A paragraph longer than a part is cut at the sentence ends nearest to equal shares; a single sentence longer than a part is cut between words.
function paragraphPieces(paragraph:string){
 const words=wordCount(paragraph);if(words<=PART_WORDS)return[paragraph];
 const units=paragraph.split(SENTENCE_END).flatMap((sentence)=>{const list=sentence.split(/\s+/);return list.length<=PART_WORDS?[sentence]:Array.from({length:Math.ceil(list.length/PART_WORDS)},(_,index)=>list.slice(index*PART_WORDS,(index+1)*PART_WORDS).join(" "))});
 const target=words/Math.ceil(words/PART_WORDS),pieces:string[]=[];let piece:string[]=[],count=0;
 for(const unit of units){const size=wordCount(unit);if(piece.length&&count+size/2>target){pieces.push(piece.join(" "));piece=[];count=0}piece.push(unit);count+=size}
 if(piece.length)pieces.push(piece.join(" "));
 return pieces;
}

// Each part is a few whole paragraphs, or a piece of a long one, one per line, so it is rewritten like any passage; `paragraphs` says which paragraph of the
// passage each line came from. A passage of up to PART_WORDS words is one part.
export function rewriteParts(text:string):RewritePart[]{
 const parts:RewritePart[]=[];let lines:string[]=[],paragraphs:number[]=[],count=0;
 paragraphsOf(text).forEach((paragraph,index)=>{for(const piece of paragraphPieces(paragraph)){
  const size=wordCount(piece);
  if(lines.length&&count+size>PART_WORDS){parts.push({text:lines.join("\n"),paragraphs});lines=[];paragraphs=[];count=0}
  lines.push(piece);paragraphs.push(index);count+=size;
 }});
 if(lines.length)parts.push({text:lines.join("\n"),paragraphs});
 return parts;
}

// Each rewritten line goes back to the paragraph it came from, so the pieces of a split paragraph become one paragraph again. A part whose reply has a
// different line count keeps its lines as they are; the dialog then says the paragraph count changed.
export function joinRewriteParts(parts:RewritePart[],outputs:string[]){
 const paragraphs:string[]=[];let last=-1;
 parts.forEach((part,index)=>{
  const lines=paragraphsOf(outputs[index]??""),matched=lines.length===part.paragraphs.length;
  lines.forEach((line,lineIndex)=>{const source=matched?part.paragraphs[lineIndex]:-1;if(source>=0&&source===last)paragraphs[paragraphs.length-1]+=` ${line}`;else paragraphs.push(line);last=source});
 });
 return paragraphs.join("\n");
}

// The passage comes first and the instruction after it, in one message. A model reading a long passage after its instruction tends to copy the passage back,
// because by the time it writes, the length target is thousands of words behind it. Read last, the instruction is the freshest thing it has.
// Passage lines are joined with single line breaks and numbered when there are several, so the dividing line can't be mistaken for part of it.
export function rewriteMessages(level:RewriteLevel,text:string){
 const paragraphs=paragraphsOf(text),words=wordCount(text);
 // Calculate word budgets here so the model gets an actual target instead of having to work out a percentage.
 const prompt=level.prompt.replaceAll(WORDS_PLACEHOLDER,String(words)).replaceAll(PARAGRAPHS_PLACEHOLDER,String(paragraphs.length)).replace(/\{\{words:(\d+(?:\.\d+)?)%\}\}/g,(placeholder,percent:string)=>{
  const target=Math.round(words*Number(percent)/100);
  return Number.isFinite(target)?String(Math.max(1,target)):placeholder;
 });
 const passage=paragraphs.length===1?paragraphs[0]:paragraphs.map((paragraph,index)=>`[${index+1}] ${paragraph}`).join("\n");
 return[{role:"user" as const,content:`${passage}\n\n---\n\n${prompt}\n\n${paragraphRule(paragraphs.length)}`}];
}

// Models sometimes wrap the whole reply in a code fence or quotes despite the instruction. Quotes stay when the passage itself was quoted, as a line of dialogue is.
// The reply comes back with the passage's paragraph count whenever the model numbered every paragraph once, in order; line breaks it added inside one are joined. A reply that is not numbered that way keeps its own lines.
export function cleanRewrite(output:string,original:string){
 let text=output.trim();
 const fenced=/^```[^\n]*\n([\s\S]*?)\n```$/.exec(text);if(fenced)text=fenced[1].trim();
 const count=paragraphCount(original);
 if(count===1){
  if(!/^\s*["“]/.test(original)&&text.length>1&&/^["“]/.test(text)&&/["”]$/.test(text)&&!/["“”]/.test(text.slice(1,-1)))text=text.slice(1,-1).trim();
  return paragraphsOf(text).join(" ");
 }
 const markers=[...text.matchAll(MARKER)];
 if(markers.length===count&&markers.every((marker,index)=>Number(marker[1])===index+1)&&!text.slice(0,markers[0].index).trim()){
  return markers.map((marker,index)=>paragraphsOf(text.slice(marker.index+marker[0].length,markers[index+1]?.index)).join(" ")).join("\n");
 }
 return paragraphsOf(text.replace(MARKER,"\n")).join("\n");
}

export type RewriteResult={text?:string;finishReason?:string;error?:string};
export type RewriteProgress={done:number;total:number};
// The rewrite route answers a request it refuses with plain JSON, and one it takes with an event stream: keep-alive comments while the model writes, a
// "progress" event as each part of a long passage is done, then one event with the result or the error. A stream that ends without that event lost its connection.
export async function readRewriteResponse(response:Response,onProgress?:(progress:RewriteProgress)=>void):Promise<RewriteResult>{
 if(!response.body||!response.headers.get("content-type")?.includes("text/event-stream")){
  try{return await response.json() as RewriteResult}
  catch{return{error:`Rewrite request failed (${response.status}).`}}
 }
 let result:RewriteResult|null=null;
 try{
  for await(const record of readSseEvents(response.body,undefined,{strict:true})){
   if(record.event==="progress")onProgress?.(JSON.parse(record.data) as RewriteProgress);
   else result=JSON.parse(record.data) as RewriteResult;
  }
 }catch{
  return{error:"The connection closed before the rewrite finished. Try again."};
 }
 return result??{error:"The connection closed before the rewrite finished. Try again."};
}
