import { cachedEncoding, countTokens } from "@/lib/ai/encodings";
import { PROMPT_CACHE_STORY_CUT, type LoreCategory, type LoreEntry, type LorePlacement } from "@/domain/models";
import { activateLore } from "@/lib/lorebook/activation";
import { insideQuote, opensQuote, QUOTE_MARKS } from "@/lib/quotes";

export type Placement=LorePlacement;
export type ContextViewerSpan={messageIndex:number;from:number;to:number;kind:"system"|"prefill"|"story"|"memory"|"authorsNote"|"lore"|"ephemeral"|"notes"|"cue";id:string;entryIds?:string[];hidden:boolean;tokens:number};
export type ContextViewerStage={name:"Fixed"|"Narrative"|"Request";messageIndexes:number[];usedTokens:number;remainingTokens:number};
export type ContextLoreImage={entryId:string;name:string;updatedAt:number;hidden:boolean;sent:boolean;reason:string;tokens?:number};
// Where an included entry's image sits in the narrative message; a null offset means the image did not fit in the context left.
export type LoreImagePlacement={entryId:string;tokens:number;offset:number|null};
export type BuiltContext={messages:Array<{role:"system"|"user"|"assistant";content:string}>;loreImages?:ContextLoreImage[];loreImagePlacements?:LoreImagePlacement[];usedTokens:number;remainingTokens:number;availableTokens:number;outputReservation:number;tokenizerId:string;tokenAccuracy:"exact"|"estimated";trace:Trace[];promptCache?:{state?:PromptCacheState;status:PromptCacheStatus};loreTrace:Array<Record<string,unknown>&{entryId:string;active:boolean;included:boolean;inclusionReason:string;tokens:number}>;activeLoreIds:string[];keyLoreIds:string[];segments:Trace[];stages:Array<{name:string;tokens:number}>;requestTokens?:number;viewer?:{spans:ContextViewerSpan[];stages:ContextViewerStage[]}};
export const defaultPlacements={
 memory:{prefix:"[Memory]\n",suffix:"\n",tokenBudget:{unit:"fraction" as const,value:.15},reservedTokens:{unit:"tokens" as const,value:128},insertionOrder:800,insertionPosition:0,trimDirection:"end" as const,maximumTrimType:"sentence" as const,insertionType:"newline" as const},
 lore:{prefix:"",suffix:"\n",tokenBudget:{unit:"tokens" as const,value:512},reservedTokens:{unit:"tokens" as const,value:64},insertionOrder:500,insertionPosition:-1,trimDirection:"end" as const,maximumTrimType:"sentence" as const,insertionType:"newline" as const},
 story:{prefix:"",suffix:"",tokenBudget:{unit:"fraction" as const,value:1},reservedTokens:{unit:"tokens" as const,value:0},insertionOrder:0,insertionPosition:-1,trimDirection:"start" as const,maximumTrimType:"newline" as const,insertionType:"newline" as const},
 notes:{prefix:"[Private notes]\n",suffix:"\n",tokenBudget:{unit:"fraction" as const,value:.08},reservedTokens:{unit:"tokens" as const,value:64},insertionOrder:-500,insertionPosition:-2,trimDirection:"start" as const,maximumTrimType:"newline" as const,insertionType:"newline" as const},
 authorsNote:{prefix:"[Author's Note]\n",suffix:"\n",tokenBudget:{unit:"fraction" as const,value:.08},reservedTokens:{unit:"tokens" as const,value:64},insertionOrder:-400,insertionPosition:-2,trimDirection:"start" as const,maximumTrimType:"sentence" as const,insertionType:"newline" as const},
};
type ContextKey=keyof typeof defaultPlacements;
type Input={model:{contextTokens:number;tokenizer:"cl100k_base"|"o200k_base";estimatedTokenCounts?:boolean};outputLimit:number;systemPrompt:string;prefill:string;storyText:string;memory:string;authorsNote:string;genre?:string;tags?:string[];mode:string;modelId:string;lorebook?:{entries:LoreEntry[];categories:LoreCategory[]};placements?:Partial<Record<ContextKey,Placement>>;maxContextTokens?:number;currentStep:number;activationSeed:number;loreSearchRange?:number;stickyLoreIds?:ReadonlySet<string>;ephemeralEntries?:Array<{id:string;text:string;createdAtStep:number;delay:number;duration:number;repeat:boolean;insertionPosition:number}>;notes?:string;loreImageTokens?:(entryId:string)=>Promise<number|null>;promptCache?:PromptCacheInput;cue?:string};
type Candidate={id:string;name:string;text:string;placement:Placement;position:number;kind:"story"|"memory"|"authorsNote"|"lore"|"ephemeral"|"notes";hidden:boolean;entryIds?:string[];keyRelative?:boolean;anchorText?:string;contextOrder?:number|null;phase?:number;rank?:number;atStory?:number;tail?:boolean};
type Trace={stage:string;id:string;name:string;order:number;included:boolean;reason:string;reserved:number;tokens:number;trimType:string;trimmed:boolean};
function amount(value:{unit:"tokens"|"fraction";value:number},capacity:number){return Math.max(0,Math.floor(value.unit==="fraction"?capacity*value.value:value.value));}
function boundaries(text:string,type:Exclude<Placement["maximumTrimType"],"token">){if(!text)return[0];if(type==="newline"){const result=[0];for(const match of text.matchAll(/\n/g))result.push(match.index!+1);result.push(text.length);return[...new Set(result)];}const result=[0];for(const segment of new Intl.Segmenter("en",{granularity:"sentence"}).segment(text))result.push(segment.index+segment.segment.length);return[...new Set(result)];}
function tokenSlice(text:string,limit:number,direction:"start"|"end",count:(value:string)=>number,encode:(value:string)=>number[],decode:(tokens:number[])=>string,prefix="",suffix="",maxTokens=limit){
 if(limit<=0)return"";
 const tokens=encode(text);
 let size=Math.min(limit,tokens.length);
 while(size>0){
  const slice=direction==="start"?tokens.slice(tokens.length-size):tokens.slice(0,size);
  const decoded=decode(slice);
  if((direction==="start"?decoded.startsWith("\uFFFD"):decoded.endsWith("\uFFFD"))||count(prefix+decoded+suffix)>maxTokens){size--;continue}
  return decoded;
 }
 return"";
}
function tokenOffset(base:string,position:number,encode:(value:string)=>number[],decode:(tokens:number[])=>string){
 const tokens=encode(base),index=position<0?Math.max(0,tokens.length+1+position):Math.min(tokens.length,position);
 if(index<=0)return 0;
 if(index>=tokens.length)return base.length;
 let cut=index;
 while(cut>0){
  const decoded=decode(tokens.slice(0,cut));
  if(!decoded.endsWith("\uFFFD"))return Math.min(base.length,decoded.length);
  cut--;
 }
 return 0;
}
// Every lorebook entry opens with this line and closes with a blank line, both kept outside the trimmable text so trimming never removes them.
const ENTRY_MARKER="----\n";
// Closes the reference material: the story starts on the line after it.
const STORY_DIVIDER="***\n";
// Entries without a context order sort after every numbered tier.
const tier=(candidate:Candidate)=>candidate.contextOrder??Number.POSITIVE_INFINITY;
function fit(text:string,placement:Placement,maxTokens:number,count:(value:string)=>number,encode:(value:string)=>number[],decode:(tokens:number[])=>string,name:string,marker=""){if(marker)text=text.replace(/\s+$/,"");const prefix=marker+placement.prefix.replaceAll("{name}",name),baseSuffix=placement.suffix.replaceAll("{name}",name),suffix=marker?baseSuffix+"\n".repeat(Math.max(0,2-/\n*$/.exec(baseSuffix)![0].length)):baseSuffix,wrapper=Math.max(count(prefix+suffix),count(prefix)+count(suffix)),innerLimit=maxTokens-wrapper;if(innerLimit<0)return{text:"",trimmed:true};if(count(prefix+text+suffix)<=maxTokens)return{text:prefix+text+suffix,trimmed:false};if(placement.trimDirection==="none")return{text:"",trimmed:true};if(placement.maximumTrimType==="token"){const best=tokenSlice(text,innerLimit,placement.trimDirection,count,encode,decode,prefix,suffix,maxTokens);return{text:best?prefix+best+suffix:"",trimmed:true}}const points=boundaries(text,placement.maximumTrimType);let low=0,high=points.length-1,best="";while(low<=high){const middle=(low+high)>>1,candidate=placement.trimDirection==="start"?text.slice(points[points.length-1-middle]):text.slice(0,points[middle]);if(count(prefix+candidate+suffix)<=maxTokens){best=candidate;low=middle+1}else high=middle-1;}return{text:best?prefix+best+suffix:"",trimmed:true};}
// Newlines to add so `left` and `right` meet with at least `count` line breaks between them.
function padding(left:string,right:string,count:number){if(!left||!right)return"";const existing=/\n*$/.exec(left)![0].length+/^\n*/.exec(right)![0].length;return"\n".repeat(Math.max(0,count-existing))}
// Whether text put before the sentence at `at` would cut into it. Inside a quotation it would separate a line of dialogue from its speaker and opening
// quote, and a reply would no longer see that it continues someone's speech. A lowercase start goes on from the sentence before, as "he yells" does after
// "Stop!". The start of a line is never inside either.
const cutsSentence=(text:string,at:number,quoted:boolean)=>at>0&&text[at-1]!=="\n"&&(quoted||/^\p{Ll}/u.test(text[at]??""));
/** The sentence starts between `from` and `to` that text can be put before without cutting into a sentence, each with whether its sentence is blank. */
function sentenceStarts(text:string,from=0,to=text.length){
 const starts:Array<{at:number;blank:boolean}>=[];let scanned=from,quoted=insideQuote(text,from);
 for(const segment of new Intl.Segmenter("en",{granularity:"sentence"}).segment(text.slice(from,to))){
  const at=from+segment.index;
  for(;scanned<at;scanned++){const char=text[scanned];if(char==="\n")quoted=false;else if(QUOTE_MARKS.has(char))quoted=opensQuote(text,scanned)}
  if(!cutsSentence(text,at,quoted))starts.push({at,blank:!segment.segment.trim()});
 }
 return starts;
}
// How far back a sentence start is looked for before the start of the line is taken instead.
const SENTENCE_REACH=4_000;
/** The last sentence start before `end` that text can be put before, or the start of the line when none is within reach. */
function sentenceStartBefore(text:string,end:number){
 const lineStart=end>0?text.lastIndexOf("\n",end-1)+1:0,from=Math.max(lineStart,end-SENTENCE_REACH);
 // A window that opens inside a sentence has no sentence start at its first character.
 return sentenceStarts(text,from,end).findLast(({at,blank})=>!blank&&(at>from||from===lineStart))?.at??lineStart;
}
// The least of the story's end, in characters, kept after material the prompt cache puts near it. Right under the notes or a lore entry, a lone unfinished
// sentence can pass for one more line of them, and the reply goes on with the scene instead of finishing it; a few sentences read as the story going on.
// About a hundred tokens, so a send still changes the prompt only within the last stretch the server can reuse its cache up to: llama.cpp checkpoints
// a sliding-window model 4 + ubatch tokens before the end of each prompt, 260 with the story models' ubatch of 256, and the next send has to match the
// prompt up to there. A continuation cue after the story counts toward the stretch, so the tail gives up as many characters as the cue has.
const TAIL_KEEP=400;
/** Where material put near the end of `text` goes: the last line or sentence start (see sentenceStarts) that keeps at least `keep` characters after it,
 *  or the start of `text` when it is shorter than that. */
function tailStart(text:string,keep:number){const end=text.trimEnd().length;return end<=keep?0:sentenceStartBefore(text,end-keep+1)}
// Sentence insertion points skip the starts that would cut into a sentence; trimming still uses every sentence end.
function insertionBoundaries(text:string,type:Exclude<Placement["insertionType"],"token">){return type==="sentence"?[...new Set([0,...sentenceStarts(text).map(({at})=>at),text.length])]:boundaries(text,type);}
function insert(base:string,value:string,placement:Placement,encode:(value:string)=>number[],decode:(tokens:number[])=>string,newlines=1){if(!base)return{text:value,from:0,to:value.length,valueFrom:0};let offset:number;if(placement.insertionType==="token")offset=tokenOffset(base,placement.insertionPosition,encode,decode);else{const points=insertionBoundaries(base,placement.insertionType),position=placement.insertionPosition,index=position<0?Math.max(0,points.length+position):Math.min(points.length-1,position);offset=points[index]}const before=base.slice(0,offset),after=base.slice(offset),left=value?padding(before,value,newlines):"",right=value?padding(value,after,newlines):"",inserted=left+value+right;return{text:before+inserted+after,from:offset,to:offset+inserted.length,valueFrom:offset+left.length};}
function insertAt(base:string,value:string,offset:number,newlines=1){const before=base.slice(0,offset),rest=base.slice(offset),left=padding(before,value,newlines),right=padding(value,rest,newlines),inserted=left+value+right;return{text:before+inserted+rest,from:offset,to:offset+inserted.length,valueFrom:offset+left.length}}
function insertAtAnchor(base:string,value:string,anchor:string,after:boolean,newlines=1){const found=base.lastIndexOf(anchor);if(found<0)return null;const offset=found+(after?anchor.length:0),before=base.slice(0,offset),rest=base.slice(offset),left=padding(before,value,newlines),right=padding(value,rest,newlines),inserted=left+value+right;return{text:before+inserted+rest,from:offset,to:offset+inserted.length,valueFrom:offset+left.length}}
function shiftSpans(spans:ContextViewerSpan[],from:number,length:number){const shifted:ContextViewerSpan[]=[];for(const span of spans){if(span.to<=from)shifted.push(span);else if(span.from>=from)shifted.push({...span,from:span.from+length,to:span.to+length});else{if(span.from<from)shifted.push({...span,to:from});if(span.to>from)shifted.push({...span,from:from+length,to:span.to+length})}}return shifted}
function activeEphemeral(entry:NonNullable<Input["ephemeralEntries"]>[number],step:number){if(entry.repeat){if(entry.delay<=0||step<entry.createdAtStep+entry.delay)return false;const elapsed=step-entry.createdAtStep-entry.delay;return entry.duration>=entry.delay||elapsed%entry.delay<entry.duration;}return step>=entry.createdAtStep+entry.delay&&step<entry.createdAtStep+entry.delay+entry.duration;}
// Prompt cache: the server reuses its cached work only while the new prompt matches the previous one up to the last ~260 tokens it processed (llama.cpp
// keeps sliding-window checkpoints only there), so between rebuilds the prompt may only grow at its end. Lore placed before the story comes from a pool
// that changes only at a rebuild. Lore a key newly activates is put into the story just before its tail (see tailStart) as it was when the lore activated,
// and stays there, so later sends only change the prompt after it; the next rebuild moves it into the pool. The Author's Note, private notes, and ephemeral
// entries go before the tail of every send. Always-on entries such as the Story Summary keep the text they had at the last rebuild, and the story is cut
// from the start in large steps rather than trimmed a little on every send.
export type InStoryLore={id:string;offset:number;anchor:string};
export type PromptCacheState={version:1;pool:string[];frozen:Record<string,string>;inStory:InStoryLore[];builtAt:number;lastUsed:Record<string,number>;storyCutLines:number;rebuildRequest:number};
export type PromptCacheStatus={rebuilt:boolean;reasons:string[];poolEntries:number;inStoryEntries:number;inStoryTokens:number;sendsUntilRebuild:number;pendingEdits:string[];storyCutLines:number};
// send counts the generations before this one on the branch; previous is the state the last of them was built with.
export type PromptCacheInput={settings:{rebuildEvery:number;evictAfter:number;tailTokens:number;rebuildRequest:number};previous:unknown;send:number};
export function promptCacheState(value:unknown):PromptCacheState|null{
 if(!value||typeof value!=="object")return null;const raw=value as Record<string,unknown>;if(raw.version!==1||!Array.isArray(raw.pool)||typeof raw.builtAt!=="number")return null;
 const record=<T extends string|number>(source:unknown,type:"string"|"number")=>Object.fromEntries(Object.entries(source&&typeof source==="object"?source:{}).filter(([,item])=>typeof item===type)) as Record<string,T>;
 const inStory=(Array.isArray(raw.inStory)?raw.inStory:[]).filter((item):item is InStoryLore=>Boolean(item)&&typeof item.id==="string"&&typeof item.offset==="number"&&typeof item.anchor==="string");
 return{version:1,pool:raw.pool.filter((id):id is string=>typeof id==="string"),frozen:record<string>(raw.frozen,"string"),inStory,builtAt:raw.builtAt,lastUsed:record<number>(raw.lastUsed,"number"),storyCutLines:typeof raw.storyCutLines==="number"&&raw.storyCutLines>0?Math.floor(raw.storyCutLines):0,rebuildRequest:typeof raw.rebuildRequest==="number"?raw.rebuildRequest:0};
}
const byOrder=(left:Candidate,right:Candidate)=>right.placement.insertionOrder-left.placement.insertionOrder||(tier(left)===tier(right)?0:tier(left)<tier(right)?-1:1)||left.position-right.position||left.id.localeCompare(right.id);
export async function buildContext(input:Input):Promise<BuiltContext>{
 const encoding=cachedEncoding(input.model.tokenizer),encode=(value:string)=>[...encoding.encode(value,[],[])],decode=(tokens:number[])=>encoding.decode(tokens),count=(value:string)=>countTokens(encoding,value),contextLimit=Math.min(input.model.contextTokens,input.maxContextTokens??input.model.contextTokens),fixedTokens=count(input.systemPrompt)+count(input.prefill)+32,cue=input.cue??"",cueTokens=cue?count(`\n\n${cue}`):0,available=Math.max(0,contextLimit-Math.min(input.outputLimit,input.model.contextTokens)-fixedTokens-cueTokens),placements={...defaultPlacements,...input.placements},book=input.lorebook??{entries:[],categories:[]},storyText=input.storyText.split("\n").filter((line)=>!line.startsWith("##")).join("\n"),activation=activateLore(book.entries,book.categories,{storyText,memoryText:input.memory,authorsNoteText:input.authorsNote,modelId:input.modelId,mode:input.mode,currentStep:input.currentStep,activationSeed:input.activationSeed,searchRange:input.loreSearchRange,stickyIds:input.stickyLoreIds}),categoryById=new Map(book.categories.map((category)=>[category.id,category]));
 const genre=input.genre?`[ Genre: ${input.genre}; Tags: ${(input.tags??[]).join(", ")} ]\n`:"",cache=input.promptCache;
 // With the prompt cache, the end of the story that material put near it leaves after it.
 const tailAt=cache?tailStart(storyText,Math.max(0,TAIL_KEEP-cue.length)):0,storyTail=storyText.slice(tailAt);
 const rendered=(candidate:Candidate)=>count((candidate.kind==="lore"?ENTRY_MARKER:"")+candidate.placement.prefix.replaceAll("{name}",candidate.name)+candidate.text+candidate.placement.suffix.replaceAll("{name}",candidate.name));
 const entryPlacement=(entry:LoreEntry)=>{const category=entry.categoryId?categoryById.get(entry.categoryId):undefined;return entry.placement??(category?.useCategoryDefaults?category.defaultPlacement:null)??placements.lore};
 // Story, memory, notes and the like. With the prompt cache, ephemeral entries go before the story's tail, since they come and go by step.
 const fixedCandidates=()=>{
  const result:Candidate[]=[];
  if(storyText||genre)result.push({id:"story",name:"Story",text:genre+storyText,placement:placements.story,position:0,kind:"story",hidden:false});
  if(input.memory)result.push({id:"memory",name:"Memory",text:input.memory,placement:placements.memory,position:0,kind:"memory",hidden:false});
  // Placed before the last line, a long paragraph that each reply extends would be processed again on every send; before the story's tail it is not.
  const nearEnd=(key:"authorsNote"|"notes")=>cache&&!input.placements?.[key]?{tail:true}:{};
  if(input.authorsNote)result.push({id:"authorsNote",name:"Author's Note",text:input.authorsNote,placement:placements.authorsNote,position:0,kind:"authorsNote",hidden:false,...nearEnd("authorsNote")});
  if(input.notes)result.push({id:"notes",name:"Private notes",text:input.notes,placement:placements.notes,position:0,kind:"notes",hidden:false,...nearEnd("notes")});
  for(const entry of input.ephemeralEntries??[])if(activeEphemeral(entry,input.currentStep))result.push({id:`ephemeral:${entry.id}`,name:"Ephemeral",text:entry.text,placement:cache?placements.lore:{...placements.lore,insertionPosition:entry.insertionPosition},position:0,kind:"ephemeral",hidden:false,...(cache?{phase:2.5,tail:true}:{})});
  return result;
 };
 // Lore candidates for a set of entries: a category with a subcontext becomes one candidate, every other entry its own.
 const loreCandidates=(entries:LoreEntry[],textOf:(entry:LoreEntry)=>string=(entry)=>entry.text)=>{
  const result:Candidate[]=[],grouped=new Set<string>();
  for(const category of book.categories.filter((item)=>item.createSubcontext)){
   const children=entries.filter((entry)=>entry.categoryId===category.id).sort((left,right)=>(left.contextOrder??Number.POSITIVE_INFINITY)-(right.contextOrder??Number.POSITIVE_INFINITY));if(!children.length)continue;for(const child of children)grouped.add(child.id);const text=children.map((entry)=>`${category.entryHeader?`${category.entryHeader}\n`:""}${textOf(entry)}`).join(`\n\n${ENTRY_MARKER}`);result.push({id:`category:${category.id}`,name:category.name,text,placement:category.subcontextPlacement??placements.lore,position:category.position,kind:"lore",hidden:children.some((entry)=>entry.hidden),entryIds:children.map((entry)=>entry.id),contextOrder:children[0].contextOrder});
  }
  for(const entry of entries){if(grouped.has(entry.id))continue;const category=entry.categoryId?categoryById.get(entry.categoryId):undefined,header=category?.entryHeader?`${category.entryHeader}\n`:"",activationTrace=activation.traces.find((item)=>item.entryId===entry.id);result.push({id:entry.id,name:entry.name,text:header+textOf(entry),placement:entryPlacement(entry),position:entry.position,kind:"lore",hidden:entry.hidden,entryIds:[entry.id],keyRelative:entry.keyRelative,anchorText:activationTrace?.matchedText,contextOrder:entry.contextOrder});}
  return result;
 };
 // Fits the story from its current cut. When it no longer fits, at least PROMPT_CACHE_STORY_CUT of it goes from the start on line boundaries, then more in
 // small steps until the rest fits, so the story start moves rarely. A cut past the end of a story that has since shrunk starts over.
 const cutStory=(placement:Placement,budget:number,start:number)=>{
  const lines=storyText.split("\n"),last=Math.max(0,lines.length-1),from=(index:number)=>genre+lines.slice(index).join("\n"),fitFrom=(index:number)=>fit(from(index),placement,budget,count,encode,decode,"Story");
  let index=start>last?0:start,result=fitFrom(index);
  if(result.trimmed){
   const lineTokens=lines.map((line)=>count(line)+1),total=lineTokens.slice(index).reduce((sum,value)=>sum+value,0);let removed=0;
   const advance=(goal:number)=>{while(index<last&&removed<goal){removed+=lineTokens[index];index++}};
   advance(Math.ceil(total*PROMPT_CACHE_STORY_CUT));result=fitFrom(index);
   while(result.trimmed&&index<last){advance(removed+Math.max(1,Math.ceil(total*.05)));result=fitFrom(index)}
  }
  return{result:{...result,trimmed:result.trimmed||index>0},start:index,text:from(index),cutChars:lines.slice(0,index).reduce((sum,line)=>sum+line.length+1,0)};
 };
 const place=async(candidates:Candidate[],storyCut:number|null)=>{
  const reservations=new Map<string,number>();let reservable=available;for(const candidate of candidates){const requested=Math.min(rendered(candidate),amount(candidate.placement.reservedTokens,available),amount(candidate.placement.tokenBudget,available)),allocated=Math.min(requested,reservable);reservations.set(candidate.id,allocated);reservable-=allocated;}
  let remaining=available,reservedRemaining=[...reservations.values()].reduce((sum,value)=>sum+value,0),narrative="",cutStart=storyCut??0,storyAt:{narrative:number;minNarrative:number;story:number;length:number}|null=null;const trace:Trace[]=[],loreResults=new Map<string,{included:boolean;reason:string;tokens:number}>();let narrativeSpans:ContextViewerSpan[]=[],imagePlacements:LoreImagePlacement[]=[];
  for(const candidate of candidates){
   const reserved=reservations.get(candidate.id)??0,maxForCandidate=Math.max(0,remaining-(reservedRemaining-reserved)),budget=Math.min(maxForCandidate,amount(candidate.placement.tokenBudget,available)),lore=candidate.kind==="lore",placement=candidate.kind==="story"&&narrative.trim()?{...candidate.placement,prefix:STORY_DIVIDER+candidate.placement.prefix}:candidate.placement;
   let result:{text:string;trimmed:boolean},storySource=candidate.text,cutChars=0;
   if(candidate.kind==="story"&&storyCut!==null){const story=cutStory(placement,budget,storyCut);result=story.result;cutStart=story.start;storySource=story.text;cutChars=story.cutChars}
   else result=fit(candidate.text,placement,budget,count,encode,decode,candidate.name,lore?ENTRY_MARKER:"");
   let tokens=count(result.text),included=Boolean(result.text),reason=included?(result.trimmed?"trimmed":"included"):(candidate.placement.trimDirection==="none"?"does not fit":"budget exhausted"),insertion:{text:string;from:number;to:number;valueFrom:number}|null=null;
   if(candidate.atStory!==undefined){const at=storyAt?storyAt.narrative+candidate.atStory-storyAt.story:-1;if(included&&storyAt&&at>=storyAt.minNarrative&&at<=storyAt.narrative+storyAt.length)insertion=insertAt(narrative,result.text,at,2);else if(included){included=false;reason="story text before it was cut"}}
   else if(included&&candidate.keyRelative){if(candidate.placement.insertionOrder>=placements.story.insertionOrder||!candidate.anchorText){included=false;reason="story anchor unavailable"}else{insertion=insertAtAnchor(narrative,result.text,candidate.anchorText,candidate.placement.insertionPosition>=0,lore?2:1);if(insertion===null){included=false;reason="key anchor trimmed"}}}
   // Material for the story's tail goes right before it, after what is already there, and blank lines set it off so the story plainly goes on below it.
   else if(included&&candidate.tail&&narrative.endsWith(storyTail))insertion=insertAt(narrative,result.text,narrative.length-storyTail.length,2);
   else if(included)insertion=insert(narrative,result.text,placement,encode,decode,lore?2:1);
   if(included&&insertion){const from=insertion.from,length=insertion.to-from;narrativeSpans=shiftSpans(narrativeSpans,from,length);imagePlacements=imagePlacements.map((image)=>image.offset!==null&&image.offset>from?{...image,offset:image.offset+length}:image);narrativeSpans.push({messageIndex:1,from:insertion.from,to:insertion.to,kind:candidate.kind,id:candidate.id,...(candidate.entryIds?.length?{entryIds:candidate.entryIds}:{}),hidden:candidate.hidden,tokens:count(insertion.text.slice(insertion.from,insertion.to))});narrative=insertion.text;
    // Where the story's own text sits in the narrative, so lore can later be put at a story offset: the kept text is the end of the story when it is trimmed from the start.
    if(candidate.kind==="story"){const prefix=placement.prefix.replaceAll("{name}",candidate.name),suffix=placement.suffix.replaceAll("{name}",candidate.name),length=result.text.length-prefix.length-suffix.length,skipped=placement.trimDirection==="start"?storySource.length-length:0,genreKept=Math.max(0,genre.length-skipped);storyAt={narrative:insertion.valueFrom+prefix.length,minNarrative:insertion.valueFrom+prefix.length+genreKept,story:cutChars+skipped-genre.length,length}}
    // An entry's image sits right after its text and is charged to the context like that text, so the story is trimmed to make room; an image that no longer fits stays out.
    if(lore&&input.loreImageTokens){const anchor=insertion.valueFrom+result.text.replace(/\s+$/,"").length;let room=maxForCandidate-tokens;for(const entryId of candidate.entryIds??[]){const imageTokens=await input.loreImageTokens(entryId);if(imageTokens===null)continue;const fits=imageTokens<=room;if(fits){room-=imageTokens;tokens+=imageTokens}imagePlacements.push({entryId,tokens:imageTokens,offset:fits?anchor:null})}}
   }
   if(!included)tokens=0;remaining-=tokens;reservedRemaining-=reserved;trace.push({stage:"placement",id:candidate.id,name:candidate.hidden?"[Hidden Lorebook Entry]":candidate.name,order:candidate.placement.insertionOrder,included,reason,reserved,tokens,trimType:candidate.placement.maximumTrimType,trimmed:result.trimmed});for(const entryId of candidate.entryIds??[])loreResults.set(entryId,{included,reason,tokens});
  }
  return{narrative,remaining,trace,loreResults,narrativeSpans,imagePlacements,cutStart};
 };
 let placed:Awaited<ReturnType<typeof place>>,promptCache:BuiltContext["promptCache"];
 if(!cache)placed=await place([...fixedCandidates(),...loreCandidates(activation.activeEntries)].sort(byOrder),null);
 else{
  const storyOrder=placements.story.insertionOrder,eligible=new Map(book.entries.filter((entry)=>entry.enabled&&!(entry.categoryId&&categoryById.get(entry.categoryId)?.enabled===false)).map((entry)=>[entry.id,entry]));
  // Only lore placed before the story is pooled; lore placed after it or beside its key is already where a change is cheap.
  const pooled=(entry:LoreEntry)=>{if(entry.keyRelative)return false;const category=entry.categoryId?categoryById.get(entry.categoryId):undefined;return(category?.createSubcontext?category.subcontextPlacement??placements.lore:entryPlacement(entry)).insertionOrder>storyOrder};
  const entryOrder=(left:LoreEntry,right:LoreEntry)=>entryPlacement(right).insertionOrder-entryPlacement(left).insertionOrder||(left.contextOrder??Number.POSITIVE_INFINITY)-(right.contextOrder??Number.POSITIVE_INFINITY)||left.position-right.position||left.id.localeCompare(right.id);
  const phase=(candidate:Candidate)=>candidate.phase??(candidate.kind==="story"?1:candidate.placement.insertionOrder>storyOrder?0:3);
  const cacheOrder=(left:Candidate,right:Candidate)=>phase(left)-phase(right)||(left.rank!==undefined&&right.rank!==undefined?left.rank-right.rank:left.rank!==undefined?1:right.rank!==undefined?-1:byOrder(left,right));
  const {settings,send}=cache,previous=promptCacheState(cache.previous),active=activation.activeEntries,activeIds=new Set(active.map((entry)=>entry.id)),lastUsed:Record<string,number>={...previous?.lastUsed};
  for(const id of activeIds)lastUsed[id]=send;
  const reasons:string[]=[],gone=(id:string)=>{const entry=eligible.get(id);return!entry||!pooled(entry)};
  if(!previous)reasons.push("first send");
  else{
   if(settings.rebuildRequest!==previous.rebuildRequest)reasons.push("rebuild requested");
   if(send-previous.builtAt>=settings.rebuildEvery)reasons.push(`${settings.rebuildEvery} sends since the last rebuild`);
   if(previous.pool.some(gone)||previous.inStory.some((item)=>gone(item.id)))reasons.push("a placed entry was removed or moved after the story");
  }
  // A rebuild keeps placed entries used within evictAfter sends, adds every active one, orders them as the lorebook does, and takes always-on text as it is now.
  const rebuild=()=>{const kept=new Set([...previous?.pool??[],...(previous?.inStory??[]).map((item)=>item.id)]),pool=[...eligible.values()].filter((entry)=>pooled(entry)&&(activeIds.has(entry.id)||(kept.has(entry.id)&&send-(lastUsed[entry.id]??Number.NEGATIVE_INFINITY)<settings.evictAfter))).sort(entryOrder).map((entry)=>entry.id);return{pool,frozen:Object.fromEntries(pool.flatMap((id)=>{const entry=eligible.get(id)!;return entry.alwaysOn?[[id,entry.text]]:[]})),inStory:[] as InStoryLore[]}};
  // Lore already in the story keeps its place; after an edit before it, its sentence is found again nearby, and if that sentence is gone it goes before the
  // tail. Lore that sits inside the tail, as after a retry, or inside a sentence, as placement before quotation marks were checked could leave it, moves
  // back to the tail or to where that sentence starts.
  const resolve=(item:InStoryLore)=>{
   const kept=item.offset<=storyText.length&&storyText.startsWith(item.anchor,item.offset);let offset=item.offset;
   if(!kept){const found=item.anchor?storyText.indexOf(item.anchor,Math.max(0,item.offset-2_000)):-1;offset=found>=0&&found<=item.offset+2_000?found:tailAt}
   if(offset>tailAt)offset=tailAt;
   if(cutsSentence(storyText,offset,insideQuote(storyText,offset)))offset=sentenceStartBefore(storyText,offset);
   return kept&&offset===item.offset?item:{...item,offset,anchor:storyText.slice(offset,offset+40)};
  };
  const layout=async(pool:string[],frozen:Record<string,string>,inStoryBefore:InStoryLore[],storyCut:number)=>{
   const placedIds=new Set([...pool,...inStoryBefore.map((item)=>item.id)]),rank=new Map(pool.map((id,index)=>[id,index])),textOf=(entry:LoreEntry)=>entry.alwaysOn&&Object.hasOwn(frozen,entry.id)?frozen[entry.id]:entry.text;
   const prefix=loreCandidates(pool.map((id)=>eligible.get(id)).filter((entry):entry is LoreEntry=>Boolean(entry)),textOf).map((candidate)=>({...candidate,phase:0,rank:rank.get(candidate.entryIds![0])??0,placement:{...candidate.placement,insertionPosition:-1}}));
   const prefixIds=new Set(prefix.map((candidate)=>candidate.id));
   const inStory=[...inStoryBefore.map(resolve),...active.filter((entry)=>pooled(entry)&&!placedIds.has(entry.id)).sort(entryOrder).map((entry)=>({id:entry.id,offset:tailAt,anchor:storyText.slice(tailAt,tailAt+40)}))];
   // Inserted from the end of the story backwards so each offset still points into unchanged story text; entries sharing an offset keep their order. They reserve
   // their room so the story cannot crowd them out.
   const inserted=inStory.flatMap((item,index)=>loreCandidates([eligible.get(item.id)!]).map((candidate)=>({...candidate,id:candidate.id.startsWith("category:")?`${candidate.id}:${item.id}`:candidate.id,phase:2,rank:-(item.offset*1_000+index),atStory:item.offset,placement:{...candidate.placement,reservedTokens:{unit:"tokens" as const,value:Number.MAX_SAFE_INTEGER}}})));
   const unpooled=loreCandidates(active.filter((entry)=>!pooled(entry))).map((candidate)=>prefixIds.has(candidate.id)?{...candidate,id:`${candidate.id}:unpooled`}:candidate);
   const result=await place([...fixedCandidates(),...prefix,...inserted,...unpooled].sort(cacheOrder),storyCut);
   return{...result,inStory,inStoryTokens:inserted.reduce((sum,candidate)=>sum+rendered(candidate),0)};
  };
  let next=reasons.length?rebuild():{pool:previous!.pool,frozen:previous!.frozen,inStory:previous!.inStory},result=await layout(next.pool,next.frozen,next.inStory,reasons.length?0:previous!.storyCutLines);
  if(!reasons.length){
   if(result.cutStart!==previous!.storyCutLines)reasons.push(result.cutStart>previous!.storyCutLines?"the story reached the context limit":"the story became shorter than its cut");
   if(result.inStoryTokens>settings.tailTokens)reasons.push(`new lore in the story passed ${settings.tailTokens.toLocaleString()} tokens`);
   if(reasons.length){next=rebuild();result=await layout(next.pool,next.frozen,next.inStory,0)}
  }
  const rebuilt=reasons.length>0,builtAt=rebuilt?send:previous!.builtAt,kept=new Set([...next.pool,...result.inStory.map((item)=>item.id),...activeIds]);
  const state:PromptCacheState={version:1,pool:next.pool,frozen:next.frozen,inStory:result.inStory,builtAt,lastUsed:Object.fromEntries(Object.entries(lastUsed).filter(([id])=>kept.has(id))),storyCutLines:result.cutStart,rebuildRequest:rebuilt?settings.rebuildRequest:previous!.rebuildRequest};
  const pendingEdits=next.pool.flatMap((id)=>{const entry=eligible.get(id);return entry?.alwaysOn&&Object.hasOwn(next.frozen,id)&&next.frozen[id]!==entry.text?[entry.hidden?"[Hidden Lorebook Entry]":entry.name]:[]});
  promptCache={state,status:{rebuilt,reasons,poolEntries:next.pool.length,inStoryEntries:result.inStory.length,inStoryTokens:result.inStoryTokens,sendsUntilRebuild:Math.max(0,builtAt+settings.rebuildEvery-send),pendingEdits,storyCutLines:result.cutStart}};
  placed=result;
 }
 const {remaining,trace,loreResults,narrativeSpans,imagePlacements}=placed;
 // A note on how the story's last sentence stops (see continuation-cue) goes after everything, right under its last words. Its room was set aside before the
 // story was fitted, so it never pushes the request past the context.
 const gap=padding(placed.narrative,cue,2),narrative=placed.narrative+gap+cue,cueSpans:ContextViewerSpan[]=cue?[{messageIndex:1,from:placed.narrative.length+gap.length,to:narrative.length,kind:"cue",id:"cue",hidden:false,tokens:count(cue)}]:[];
 const loreTrace=activation.traces.map((entry)=>{const result=loreResults.get(entry.entryId);return{...entry,included:result?.included??false,inclusionReason:entry.active?(result?.reason??"budget exhausted"):result?.included?"kept in the prompt cache pool":"inactive",tokens:result?.tokens??0};});
 const messages=[{role:"system" as const,content:input.systemPrompt},{role:"user" as const,content:narrative},...(input.prefill?[{role:"assistant" as const,content:input.prefill}]:[])];
 const fixedMessageIndexes=input.prefill?[0,2]:[0],narrativeTokens=available-remaining+cueTokens,spans:ContextViewerSpan[]=[{messageIndex:0,from:0,to:input.systemPrompt.length,kind:"system",id:"system",hidden:false,tokens:count(input.systemPrompt)},...narrativeSpans,...cueSpans,...(input.prefill?[{messageIndex:2,from:0,to:input.prefill.length,kind:"prefill" as const,id:"prefill",hidden:false,tokens:count(input.prefill)}]:[])],viewer={spans,stages:[{name:"Fixed" as const,messageIndexes:fixedMessageIndexes,usedTokens:fixedTokens,remainingTokens:available+cueTokens},{name:"Narrative" as const,messageIndexes:[1],usedTokens:narrativeTokens,remainingTokens:Math.max(0,remaining)},{name:"Request" as const,messageIndexes:messages.map((_,index)=>index),usedTokens:fixedTokens+narrativeTokens,remainingTokens:Math.max(0,remaining)}]};
 return{messages,...(imagePlacements.length?{loreImagePlacements:imagePlacements}:{}),usedTokens:narrativeTokens,remainingTokens:Math.max(0,remaining),availableTokens:available+cueTokens,outputReservation:Math.min(input.outputLimit,input.model.contextTokens),tokenizerId:input.model.tokenizer,tokenAccuracy:input.model.estimatedTokenCounts?"estimated" as const:"exact" as const,trace,...(promptCache?{promptCache}:{}),loreTrace,activeLoreIds:activation.activeEntries.map((entry)=>entry.id),keyLoreIds:activation.keyActivatedIds,segments:trace,stages:[{name:"fixed",tokens:fixedTokens},{name:"narrative",tokens:narrativeTokens}],viewer};
}
