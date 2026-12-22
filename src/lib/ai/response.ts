import type { TokenProbability } from "./provider";
import { canonicalProbabilityText } from "@/lib/editor/token-probabilities";
import { insideQuote } from "@/lib/quotes";

const TERMINATED=/[.!?…]["'”’)}\]]*$/u;
export function sentenceBoundaryAfter(text:string,minimum:number){
 const segments=new Intl.Segmenter("en",{granularity:"sentence"}).segment(text);
 for(const segment of segments){const end=segment.index+segment.segment.length;if(end>=minimum&&TERMINATED.test(segment.segment.trimEnd()))return end}
 return null;
}

export function probabilityPrefix(records:TokenProbability[],text:string){
 let best=0;
 for(let count=1;count<=records.length;count++){const decoded=canonicalProbabilityText(records.slice(0,count));if(decoded!==null&&text.startsWith(decoded)&&decoded.length<=text.length)best=count}
 return records.slice(0,best);
}

const JOINS_WITHOUT_SPACE=/[.,;:!?”’)\]}…]/u,isSpace=(char:string)=>char===" "||char==="\t";
/** Streams prose into the paragraph being continued: line breaks become spaces, doubled spaces collapse, and the first word is spaced off the paragraph's
 *  last character. `attach` says the reply already goes on from that character, as after a dropped restatement, so no space is put before it. */
export function paragraphJoiner(previous:string){
 let last=previous.at(-1)??"",started=false;
 const join=(chunk:string)=>{let joined="";for(const raw of chunk){const char=raw==="\n"||raw==="\r"?" ":raw;if(isSpace(char)&&(!last||isSpace(last)))continue;if(!started&&last&&!isSpace(last)&&!isSpace(char)&&!JOINS_WITHOUT_SPACE.test(char))joined+=" ";joined+=char;last=char;started=true}return joined};
 return Object.assign(join,{attach(){started=true}});
}
/** Applies the same joining to token records so their decoded text keeps matching the joined prose. */
export function tokenParagraphJoiner(previous:string){
 const join=paragraphJoiner(previous);
 let started=false;
 const pendingBytes:number[]=[],pendingRecords:TokenProbability[]=[];
 const pendingDecoder=new TextDecoder("utf-8",{fatal:true});
 const flushPending=(output:TokenProbability[],addSpace:boolean)=>{
  if(!pendingRecords.length)return;
  if(addSpace){
   const first=pendingRecords[0];
   pendingRecords[0]={...first,bytes:[0x20,...(first.bytes??[])]};
  }
  output.push(...pendingRecords);
  pendingRecords.length=0;
  pendingBytes.length=0;
 };
 const joinRecords=(records:TokenProbability[])=>{
  const output:TokenProbability[]=[];
  for(const record of records){
   if(!record.bytes){
    if(pendingRecords.length){flushPending(output,false);started=true}
    const text=join(record.text);
    if(text)started=true;
    output.push({...record,text});
    continue;
   }
   if(!pendingRecords.length&&canonicalProbabilityText([record])===record.text){
    const text=join(record.text);
    if(text)started=true;
    output.push({...record,text,bytes:[...new TextEncoder().encode(text)]});
    continue;
   }
   if(!started){
    const bytes=[...record.bytes];
    const isAsciiSpace=(b:number)=>b===0x20||b===0x09||b===0x0a||b===0x0d;
    if(!pendingRecords.length&&bytes.length&&bytes.every(isAsciiSpace)){
     const text=join(String.fromCharCode(...bytes));
     output.push({...record,bytes:[...text].map((char)=>char.charCodeAt(0))});
     continue;
    }
    pendingBytes.push(...bytes);
    pendingRecords.push({...record,bytes});
    let decoded:string|null=null;
    try{decoded=pendingDecoder.decode(Uint8Array.from(pendingBytes))}catch{}
    if(decoded!==null){
     const [firstChar=""]=[...decoded],firstJoined=join(firstChar);
     const addedSpace=firstJoined.length>firstChar.length&&firstJoined.startsWith(" ")&&firstJoined.slice(1)===firstChar;
     const firstCharBytes=encoder.encode(firstChar).length;
     if(pendingBytes.length>firstCharBytes){
      const tailText=decoded.slice(firstChar.length),joinedTail=join(tailText);
      const lastRecord=pendingRecords[pendingRecords.length-1];
      const prefixBytesInLast=(lastRecord.bytes?.length??0)-(pendingBytes.length-firstCharBytes);
      const keptLead=lastRecord.bytes!.slice(0,Math.max(0,prefixBytesInLast));
      const newBytes=[...keptLead,...encoder.encode(joinedTail)];
      pendingRecords[pendingRecords.length-1]={...lastRecord,bytes:newBytes};
     }
     started=true;
     flushPending(output,addedSpace);
    }else if(pendingBytes.length>=4){
     // Invalid UTF-8 sequence cannot decode even with more bytes; release as-is.
     started=true;
     flushPending(output,false);
    }
    continue;
   }
   // A partial UTF-8 token after the leading character: whitespace is ASCII and never part of a multibyte sequence, so join byte by byte.
   output.push({...record,bytes:[...join(String.fromCharCode(...record.bytes))].map((char)=>char.charCodeAt(0))});
  }
  return output;
 };
 return Object.assign(joinRecords,{attach(){started=true;join.attach()}});
}

const encoder=new TextEncoder(),WORD_END=/[\p{L}\p{N}\p{M}]$/u,WORD_RUN=/^[\p{L}\p{N}\p{M}]*/u;
// Quote styles a model may swap when it repeats text.
const QUOTE_FORMS:Record<string,string>={"“":"\"","”":"\"","„":"\"","‘":"'","’":"'","‚":"'"};
const comparable=(char:string)=>/\s/u.test(char)?" ":QUOTE_FORMS[char]??char;
// How far before the end of the paragraph a restatement may start.
const RESTATEMENT_WINDOW=2_000;
/** Where a reply that repeats the end of the paragraph may start, as comparable characters: any sentence near the end; a later word of the last sentence
 *  that leaves at least two words, since a reply may well start its own next word with the paragraph's last one ("to" + "touch"); and an opening quote
 *  or the word right after it, as a reply that repeats the start of a line of dialogue. */
function restatementCandidates(previous:string){
 const tail=previous.replace(/\s+$/u,""),from=Math.max(0,tail.length-RESTATEMENT_WINDOW),text=tail.slice(from),starts=new Set<number>();let last=-1;
 for(const segment of new Intl.Segmenter("en",{granularity:"sentence"}).segment(text)){
  const start=segment.index+/^\s*/u.exec(segment.segment)![0].length;if(start>=segment.index+segment.segment.length)continue;
  // A window that opens inside a sentence has no sentence start at its first character.
  if(segment.index>0||from===0)starts.add(start);last=start;
 }
 if(last<0)return[];
 const sentence=text.slice(last),words=[...sentence.matchAll(/(?<=^|\s)\S/gu)].map((match)=>last+match.index!);
 words.forEach((at,index)=>{if(words.length-index>=2||/["“]/u.test(text[at]))starts.add(at)});
 for(const match of sentence.matchAll(/(?<=(?:^|\s)["“])\S/gu))starts.add(last+match.index!);
 const unique=new Map<string,string[]>();
 for(const start of starts){const chars=[...text.slice(start).replace(/\s+/gu," ")].map(comparable),joined=chars.join("");if((chars.length>=2&&/[\p{L}\p{N}]/u.test(joined))||joined==="\"")unique.set(joined,chars)}
 return[...unique.values()];
}
const strictDecoder=new TextDecoder("utf-8",{fatal:true});
// Replaces bytes `from` to `to` of the records' text with `insert`. A record the change reaches into keeps the rest of its bytes but not its alternatives,
// which were whole tokens; a record left with no bytes is dropped.
function spliceBytes(records:TokenProbability[],from:number,to:number,insert:number[]=[]){
 const kept:TokenProbability[]=[];let offset=0,inserted=false;
 for(const record of records){
  const bytes=record.bytes??[...encoder.encode(record.text)],start=offset;offset+=bytes.length;
  if(offset<=from||start>=to){kept.push(record);continue}
  const rest=[...bytes.slice(0,Math.max(0,from-start)),...(inserted?[]:insert),...bytes.slice(Math.max(0,to-start))];inserted=true;
  if(!rest.length)continue;
  let text="\uFFFD";try{text=strictDecoder.decode(Uint8Array.from(rest))}catch{}
  kept.push({text,bytes:rest,logprob:record.logprob});
 }
 return kept;
}
export type ReleasedProse={text:string;records?:TokenProbability[];attached:boolean};
/**
 * Chat models often open a reply by repeating the end of the paragraph it continues ("Mara steps in" → "Mara steps into the hallway"). The reply's start
 * is held back while it still matches the end of the paragraph, then the repeated part is dropped so the reply goes on from the paragraph's last character.
 * A word the paragraph leaves unfinished is completed in place ("in" + "to the hallway"). A word the reader ended with a space stays as written, and the
 * rest of the longer word the reply turned it into goes with the repeat ("in " + "the hallway"). The repeat is dropped only once the reply goes on past
 * it: a reply that is nothing but a repeat, or that ends partway through one, is left as written.
 */
export function restatementTrimmer(previous:string){
 const candidates=restatementCandidates(previous).map((chars)=>({chars,state:"pending" as "pending"|"matched"|"failed",end:0})),endedWord=/\s$/u.test(previous),seen:string[]=[];
 let decided=!candidates.length,raw="",scanned=0,records:TokenProbability[]|undefined,dropWord=false;
 // Compares the new text, without leading space and with each run of whitespace as one space, to every candidate still in play.
 const scan=()=>{
  for(const char of raw.slice(scanned)){
   scanned+=char.length;
   if(/\s/u.test(char)&&(!seen.length||seen.at(-1)===" "))continue;
   const index=seen.length,actual=comparable(char);seen.push(actual);
   for(const candidate of candidates){
    if(candidate.state!=="pending")continue;
    const expected=candidate.chars[index];
    // The repeat may capitalize the word it starts with.
    if(expected!==actual&&!(index===0&&expected.toLowerCase()===actual.toLowerCase()))candidate.state="failed";
    else if(index===candidate.chars.length-1){candidate.state="matched";candidate.end=scanned}
   }
  }
 };
 // Where the reply's new text starts: after the longest repeat once something follows it, at the start when nothing was repeated, or null while either
 // is still open. At the end of the text, a repeat with nothing after it does not count.
 const settle=(final:boolean):{cut:number;dropsWord:boolean}|null=>{
  if(!final&&candidates.some((candidate)=>candidate.state==="pending"))return null;
  const best=candidates.reduce<(typeof candidates)[number]|null>((found,candidate)=>candidate.state==="matched"&&(!found||candidate.chars.length>found.chars.length)?candidate:found,null);
  if(!best)return{cut:0,dropsWord:false};
  const dropsWord=endedWord&&WORD_END.test(best.chars.join("")),rest=raw.slice(best.end),word=dropsWord?WORD_RUN.exec(rest)![0].length:0;
  if(/\S/u.test(rest.slice(word)))return{cut:best.end,dropsWord};
  return final?{cut:0,dropsWord:false}:null;
 };
 const handOn=(text:string,from:number,chunkRecords:TokenProbability[]|undefined,attached:boolean):ReleasedProse=>{
  let start=from;if(dropWord){start+=WORD_RUN.exec(text.slice(from))![0].length;if(start<text.length)dropWord=false}
  const skipped=encoder.encode(text.slice(0,start)).length;
  return{text:text.slice(start),...(chunkRecords?{records:skipped?spliceBytes(chunkRecords,0,skipped):chunkRecords}:{}),attached};
 };
 const release=(final:boolean)=>{
  const settled=settle(final);if(!settled)return null;
  decided=true;dropWord=settled.dropsWord;
  return handOn(raw,settled.cut,records,settled.cut>0&&!endedWord);
 };
 return{
  /** The text to add for this chunk, or null while it is held back. */
  push(text:string,chunkRecords?:TokenProbability[]):ReleasedProse|null{
   if(decided)return handOn(text,0,chunkRecords,false);
   raw+=text;if(chunkRecords)records=[...(records??[]),...chunkRecords];
   scan();return release(false);
  },
  /** Ends a stretch of story text, such as a round before a tool call: what is held goes out, and later text passes through unchanged. Before any story
   *  text it keeps waiting, since the reply's story may only start after the tool result. */
  finish():ReleasedProse|null{
   if(!decided&&!seen.length)return null;
   const released=decided?null:release(true);dropWord=false;return released;
  },
 };
}

// How a reply's start changes: a span to drop and a letter to lowercase, a closing quote to join to the speech, or nothing.
type QuoteChange={drop:[number,number];lower:number|null}|"close"|"keep";
/**
 * A reply to a story that stops inside a line of dialogue often opens a quotation of its own, as if the speech started over: `just,` then `"Keep the map
 * hidden..."`. The speech is still open, so that quote mark is dropped, with any ellipsis right after it, and when the story stops mid-sentence the
 * first word loses the capital it took after the quote ("just, keep the map"). The capital stays on "I", on a word `story` never writes in lowercase, and on
 * one `story` writes with a capital after a lowercase word or a comma, as it does names. A straight quote followed by a space or punctuation closes the
 * speech instead: it is kept and joined to the speech without a space. Takes what the restatement trimmer releases.
 */
export function reopenedQuoteTrimmer(previous:string,story:()=>string=()=>previous){
 const midSentence=/[\p{L}\p{N}\p{M},;:'’\-–—]\s*$/u.test(previous);
 let passing=!insideQuote(previous,previous.length),started=false,held="",records:TokenProbability[]|undefined,attached=false;
 const keepsCapital=(word:string)=>{
  if(!/^\p{Lu}[\p{Ll}\p{M}'’]*$/u.test(word)||/^I(?:['’]|$)/u.test(word))return true;
  const text=story(),alone=(form:string)=>`(?<![\\p{L}\\p{N}\\p{M}'’])${form}(?![\\p{L}\\p{N}\\p{M}])`;
  return!new RegExp(alone(word.toLowerCase()),"u").test(text)||new RegExp(`[\\p{Ll},;]\\s+${alone(word)}`,"u").test(text);
 };
 // Null while the change depends on text still to come: the character after a quote mark, the rest of an ellipsis, or the end of the first word. At the end
 // of the text it is decided on what there is.
 const decide=(final:boolean):QuoteChange|null=>{
  const at=held.search(/\S/u);if(at<0)return final?"keep":null;
  const mark=held[at],rest=held.slice(at+1);
  if(mark!=="\""&&mark!=="“")return"keep";
  if(!final&&/^\.{0,2}$/u.test(rest))return null;
  const ellipsis=/^(?:\.{3}|…)/u.exec(rest)?.[0]??"";
  if(mark==="\""&&!ellipsis&&!/^[\p{L}\p{N}]/u.test(rest))return"close";
  const end=at+1+ellipsis.length;if(!midSentence)return{drop:[at,end],lower:null};
  const after=held.slice(end),space=/^\s*/u.exec(after)![0].length,word=/^[\p{L}\p{N}\p{M}'’]*/u.exec(after.slice(space))![0];
  if(!final&&space+word.length===after.length)return null;
  return{drop:[at,end],lower:word&&!keepsCapital(word)?end+space:null};
 };
 const release=(change:QuoteChange):ReleasedProse=>{
  let text=held,edited=records,joined=attached;
  if(change==="close")joined||=held.startsWith("\"");
  else if(change!=="keep"){
   const [from,to]=change.drop,bytesBefore=(index:number)=>encoder.encode(held.slice(0,index)).length;
   if(change.lower!==null){
    // Only a letter whose lowercase is the same size, so the offsets around it still hold.
    const letter=String.fromCodePoint(held.codePointAt(change.lower)!),small=letter.toLowerCase(),size=encoder.encode(letter).length,at=bytesBefore(change.lower);
    if(small.length===letter.length&&encoder.encode(small).length===size){text=text.slice(0,change.lower)+small+text.slice(change.lower+letter.length);if(edited)edited=spliceBytes(edited,at,at+size,[...encoder.encode(small)])}
   }
   if(edited)edited=spliceBytes(edited,bytesBefore(from),bytesBefore(to));
   text=text.slice(0,from)+text.slice(to);
   // A first word that opened its own quotation is spaced off the speech like any new word.
   if(from===0)joined=false;
  }
  passing=true;held="";records=undefined;
  return{text,...(edited?{records:edited}:{}),attached:joined};
 };
 return{
  /** The text to add for what the restatement trimmer released, or null while the reply's start is held back. */
  push(released:ReleasedProse|null):ReleasedProse|null{
   if(!released||passing)return released;
   if(!started){started=true;attached=released.attached}
   held+=released.text;if(released.records)records=[...(records??[]),...released.records];
   const change=decide(false);return change?release(change):null;
  },
  /** Ends a stretch of story text, as the restatement trimmer's finish does: what is held goes out, and before any story text it keeps waiting. */
  finish():ReleasedProse|null{return passing||!/\S/u.test(held)?null:release(decide(true)!)},
 };
}
