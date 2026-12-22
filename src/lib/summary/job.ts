import { getStory, resolvedDocument } from "@/db/repositories/stories";
import { createSummaryEntry, paragraphSummaries, saveParagraphSummary, saveSummaryState, summaryEntryText, summaryState, writeSummaryEntryText } from "@/db/repositories/summaries";
import { contextSettingsSchema, summarySettingsSchema, type SummarySettings } from "@/domain/models";
import { resolveModel } from "@/lib/ai/provider";
import { documentText } from "@/lib/editor/history";
import { cleanSummary, completedParagraphs, reconcileEdits, renderSummary, summaryWordTarget, VERBATIM_WORDS, wordCount, type SummaryParagraph } from "./paragraphs";

export type SummaryStatus={enabled:boolean;running:boolean;pending:number;total:number;error:string|null;entryId:string|null};
type Run={running:boolean;dirty:boolean;pending:number;total:number;error:string|null;epoch:number;controller:AbortController|null};
const globalRuns=globalThis as typeof globalThis&{textStudioSummaryRuns?:Map<string,Run>};
const runs=globalRuns.textStudioSummaryRuns??new Map<string,Run>();globalRuns.textStudioSummaryRuns=runs;
const CONTEXT_LINES=6,TIMEOUT_MS=120_000;

export function summarySettings(contextSettings:unknown):SummarySettings{const parsed=contextSettingsSchema.safeParse(contextSettings&&typeof contextSettings==="object"?contextSettings:{});return parsed.success&&parsed.data.summary?parsed.data.summary:summarySettingsSchema.parse({})}
export function summaryStatus(storyId:string):SummaryStatus{const story=getStory(storyId),run=runs.get(storyId);return{enabled:Boolean(story&&summarySettings(story.contextSettings).enabled),running:Boolean(run?.running),pending:run?.pending??0,total:run?.total??0,error:run?.error??null,entryId:summaryState(storyId)?.entryId??null}}

function runOf(storyId:string){
 let run=runs.get(storyId);
 if(!run){run={running:false,dirty:false,pending:0,total:0,error:null,epoch:0,controller:null};runs.set(storyId,run)}
 return run;
}
// Cancels any in-flight paragraph summarization and restarts from a clean epoch (used by Resummarize and story deletion).
export function resetSummaries(storyId:string,reschedule=true){
 const run=runs.get(storyId);
 if(run){run.epoch+=1;run.controller?.abort();run.controller=null;run.pending=0;run.error=null}
 if(reschedule)scheduleSummaries(storyId);
 else if(!getStory(storyId))runs.delete(storyId);
}
// One run per story at a time; a change while it runs makes it go around once more.
export function scheduleSummaries(storyId:string){
 const run=runOf(storyId);
 if(run.running){run.dirty=true;return}
 run.running=true;
 void (async()=>{try{do{run.dirty=false;const myEpoch=run.epoch;try{await summarizePending(storyId,run,myEpoch);if(run.epoch===myEpoch)run.error=null}catch(cause){if(run.epoch===myEpoch){run.pending=0;run.error=cause instanceof Error?cause.message:"Summary failed"}}}while(run.dirty)}finally{run.controller=null;run.running=false;if(!getStory(storyId))runs.delete(storyId)}})();
}

function syncEntry(storyId:string,paragraphs:SummaryParagraph[],summaries:Map<string,string>,sizePercent:number){
 let state=summaryState(storyId),entryText=state?summaryEntryText(storyId,state.entryId):null;
 if(!state||entryText===null){state={entryId:createSummaryEntry(storyId),renderedText:"",hashes:[],mode:"sync"};entryText=""}
 const {overrides,mode}=reconcileEdits(entryText,state);
 for(const override of overrides){saveParagraphSummary(storyId,override.hash,override.summary,sizePercent,true);summaries.set(override.hash,override.summary)}
 const rendered=renderSummary(paragraphs,summaries,{...state,mode},entryText);
 if(rendered.text!==entryText)writeSummaryEntryText(storyId,state.entryId,rendered.text);
 saveSummaryState(storyId,{entryId:state.entryId,renderedText:rendered.text,hashes:rendered.hashes,mode});
}

async function summarizePending(storyId:string,run:Run,myEpoch:number){
 for(;;){
  if(run.epoch!==myEpoch)return;
  const story=getStory(storyId);if(!story){run.pending=0;return}
  const settings=summarySettings(story.contextSettings);if(!settings.enabled){run.pending=0;return}
  const paragraphs=completedParagraphs(documentText(resolvedDocument(storyId),{forContext:true})),summaries=paragraphSummaries(storyId);
  syncEntry(storyId,paragraphs,summaries,settings.sizePercent);
  const missing=[...new Map(paragraphs.filter((paragraph)=>!summaries.has(paragraph.hash)).map((paragraph)=>[paragraph.hash,paragraph])).values()];
  run.total=new Set(paragraphs.map((paragraph)=>paragraph.hash)).size;run.pending=missing.length;
  if(!missing.length)return;
  const next=missing[0],index=paragraphs.indexOf(next),earlier=paragraphs.slice(0,index).flatMap((paragraph)=>summaries.get(paragraph.hash)??[]).slice(-CONTEXT_LINES);
  const controller=new AbortController();run.controller=controller;
  const summary=wordCount(next.text)<=VERBATIM_WORDS?next.text:await summarizeParagraph(story,settings,next.text,earlier,controller.signal);
  if(run.controller===controller)run.controller=null;
  if(run.epoch!==myEpoch||!getStory(storyId)){run.pending=0;return}
  saveParagraphSummary(storyId,next.hash,summary,settings.sizePercent,false);
 }
}

async function summarizeParagraph(story:NonNullable<ReturnType<typeof getStory>>,settings:SummarySettings,text:string,earlier:string[],signal:AbortSignal){
 const {provider,model}=resolveModel(settings.model??{connectionId:story.connectionId??null,modelId:story.modelId}),target=summaryWordTarget(text,settings.sizePercent);
 const messages=[
  {role:"system" as const,content:`You condense story passages into lines of a running story summary. Rewrite the passage in at most ${target} words. Keep names, actions, decisions, and facts that later events may depend on; drop style, description, and exact dialogue. Use the passage's tense and point of view. Reply with the summary only, as a single line.`},
  {role:"user" as const,content:`${earlier.length?`Summary of what came just before (context only, do not repeat it):\n${earlier.join("\n")}\n\n`:""}Passage to summarize:\n${text}`},
 ];
 let output="",finishReason="";
 for await(const chunk of provider.stream({kind:"summary",model,messages,settings:{temperature:.3,outputLimit:Math.min(model.maxOutputTokens,Math.max(512,target*6))}},AbortSignal.any([signal,AbortSignal.timeout(TIMEOUT_MS)]))){if(chunk.type==="delta")output+=chunk.text;else finishReason=chunk.finishReason}
 const summary=cleanSummary(output);
 if(!summary)throw new Error(finishReason==="length"?"The summary model used its whole output budget before writing. Set its Thinking to Off or Low, or pick another summary model.":"The summary model returned no text.");
 return summary;
}
