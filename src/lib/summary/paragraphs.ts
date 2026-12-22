import { createHash } from "node:crypto";

export type SummaryParagraph={text:string;hash:string};
export type SummaryState={entryId:string;renderedText:string;hashes:string[];mode:"sync"|"append"};

// Scene breaks and headings carry no story content worth summarizing.
const SKIPPED=/^(\*\*\*|----)\s*$/;
// Paragraphs this short go into the summary as written; summarizing them costs a call and saves nothing.
export const VERBATIM_WORDS=12;

export const wordCount=(text:string)=>text.split(/\s+/).filter(Boolean).length;
export const paragraphHash=(text:string)=>createHash("sha256").update(text).digest("hex").slice(0,32);
const lines=(text:string)=>text.split("\n").map((line)=>line.trim()).filter(Boolean);

// Every paragraph except the last one, which the writer may still be typing.
export function completedParagraphs(storyText:string):SummaryParagraph[]{
 const all=storyText.split("\n");all.pop();
 return all.map((line)=>line.trim()).filter((line)=>line&&!line.startsWith("##")&&!SKIPPED.test(line)).map((text)=>({text,hash:paragraphHash(text)}));
}
export function summaryWordTarget(text:string,percent:number){return Math.max(4,Math.round(wordCount(text)*percent/100))}
export function cleanSummary(raw:string){return raw.replace(/^\s*summary\s*:\s*/i,"").replace(/\s+/g," ").trim()}

// A writer's edits to the summary entry are kept. While the entry still has one line per
// summarized paragraph, a changed line replaces that paragraph's summary; once lines are
// added or removed, the entry's text is left as written and new summaries are appended.
export function reconcileEdits(entryText:string,state:SummaryState):{overrides:Array<{hash:string;summary:string}>;mode:SummaryState["mode"]}{
 if(entryText===state.renderedText)return{overrides:[],mode:state.mode};
 const current=lines(entryText),previous=lines(state.renderedText);
 if(state.mode==="sync"&&current.length===state.hashes.length)return{overrides:current.flatMap((line,index)=>line!==previous[index]?[{hash:state.hashes[index],summary:line}]:[]),mode:"sync"};
 return{overrides:[],mode:"append"};
}
export function renderSummary(paragraphs:SummaryParagraph[],summaries:Map<string,string>,state:SummaryState,entryText:string):{text:string;hashes:string[]}{
 if(state.mode==="sync"){const ready=paragraphs.filter((paragraph)=>summaries.has(paragraph.hash));return{text:ready.map((paragraph)=>summaries.get(paragraph.hash)).join("\n"),hashes:ready.map((paragraph)=>paragraph.hash)}}
 const known=new Set(state.hashes),added=paragraphs.filter((paragraph)=>!known.has(paragraph.hash)&&summaries.has(paragraph.hash));
 return{text:[entryText.trimEnd(),...added.map((paragraph)=>summaries.get(paragraph.hash))].filter(Boolean).join("\n"),hashes:[...state.hashes,...added.map((paragraph)=>paragraph.hash)]};
}
