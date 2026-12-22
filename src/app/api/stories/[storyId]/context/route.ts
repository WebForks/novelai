import { NextRequest, NextResponse } from "next/server";
import { contextSnapshots, getStory, historyEntries } from "@/db/repositories/stories";
import { lorebook } from "@/db/repositories/lorebook";
import { branchPath } from "@/lib/editor/history";
import { generationActionSchema, prepareGeneration } from "@/lib/ai/prepare-generation";
import type { BuiltContext, ContextViewerSpan } from "@/lib/context/build-context";

const HIDDEN_LABEL="[Hidden Lorebook Entry]";
type HiddenRange={from:number;to:number};
function mergedRanges(ranges:HiddenRange[]){const merged:HiddenRange[]=[];for(const range of ranges.sort((a,b)=>a.from-b.from)){const previous=merged.at(-1);if(previous&&range.from<=previous.to)previous.to=Math.max(previous.to,range.to);else merged.push({...range})}return merged}
function remapOffset(offset:number,ranges:HiddenRange[],edge:"start"|"end"){let delta=0;for(const range of ranges){if(offset<=range.from)return offset+delta;if(offset<range.to)return range.from+delta+(edge==="end"?HIDDEN_LABEL.length:0);delta+=HIDDEN_LABEL.length-(range.to-range.from)}return offset+delta}
function concealHidden(storyId:string,value:BuiltContext){
 const book=lorebook(storyId),entries=book.entries.filter((entry)=>entry.hidden),hiddenIds=new Set(entries.map((entry)=>entry.id)),hiddenCategoryIds=new Set(entries.map((entry)=>entry.categoryId).filter((id):id is string=>Boolean(id))),hiddenNames=new Set(entries.map((entry)=>entry.name));
 const isHiddenSpan=(span:ContextViewerSpan)=>span.hidden||hiddenIds.has(span.id)||Boolean(span.entryIds?.some((id)=>hiddenIds.has(id)))||(span.id.startsWith("category:")&&hiddenCategoryIds.has(span.id.slice("category:".length).split(":")[0]));
 const isHiddenRow=(row:Record<string,unknown>)=>{const id=String(row.id??row.entryId??"");return row.hidden===true||hiddenIds.has(id)||(id.startsWith("category:")&&hiddenCategoryIds.has(id.slice("category:".length).split(":")[0]))};
 const redactTrace=(rows:Array<Record<string,unknown>>|undefined)=>rows?.map((row)=>isHiddenRow(row)?{...row,name:HIDDEN_LABEL,matchedText:HIDDEN_LABEL,matchedKey:HIDDEN_LABEL,key:HIDDEN_LABEL}:row);
 const loreImages=value.loreImages?.map((image)=>image.hidden||hiddenIds.has(image.entryId)?{...image,name:HIDDEN_LABEL,hidden:true}:image);
 const promptCache=value.promptCache?{status:{...value.promptCache.status,pendingEdits:value.promptCache.status.pendingEdits.map((name)=>hiddenNames.has(name)?HIDDEN_LABEL:name)}}:undefined;
 // The prompt cache state holds always-on entry text, hidden entries' included; the viewer only needs its status.
 const redactedTrace=redactTrace(value.trace),visible={...value,loreImages,trace:redactedTrace,segments:redactTrace(value.segments)??redactedTrace,loreTrace:redactTrace(value.loreTrace),...(promptCache?{promptCache}:{})};
 if(!value.viewer){
  const secrets=entries.map((entry)=>entry.text).filter(Boolean);
  return{...visible,messages:value.messages?.map((message)=>({...message,content:secrets.reduce((text,secret)=>text.replaceAll(secret,HIDDEN_LABEL),message.content)}))};
 }
 const hiddenByMessage=new Map<number,HiddenRange[]>();
 for(const span of value.viewer.spans)if(isHiddenSpan(span)){
  const ranges=hiddenByMessage.get(span.messageIndex)??[];ranges.push({from:span.from,to:span.to});hiddenByMessage.set(span.messageIndex,ranges);
 }
 const rangesByMessage=new Map([...hiddenByMessage].map(([index,ranges])=>[index,mergedRanges(ranges)]));
 const messages=value.messages.map((message,index)=>{
  const ranges=rangesByMessage.get(index)??[];let content=message.content;
  for(const range of ranges.toReversed())content=content.slice(0,range.from)+HIDDEN_LABEL+content.slice(range.to);
  return{...message,content};
 });
 const spans:ContextViewerSpan[]=value.viewer.spans.map((span)=>{
  const ranges=rangesByMessage.get(span.messageIndex)??[],hidden=isHiddenSpan(span);
  return{...span,from:remapOffset(span.from,ranges,"start"),to:remapOffset(span.to,ranges,"end"),hidden};
 });
 return{...visible,messages,viewer:{...value.viewer,spans}};
}
function failure(error:unknown){const message=error instanceof Error?error.message:"Context preparation failed";return NextResponse.json({error:message},{status:message==="Story not found"?404:message==="REVISION_CONFLICT"?409:400});}
export async function GET(_request:NextRequest,{params}:{params:Promise<{storyId:string}>}){try{const storyId=(await params).storyId,story=getStory(storyId);if(!story)return NextResponse.json({error:"Story not found"},{status:404});const node=branchPath(historyEntries(storyId),story.currentNodeId).findLast((item)=>item.hasContextSnapshot),snapshot=node?contextSnapshots(storyId,[node.id]).get(node.id):undefined;return snapshot?NextResponse.json(concealHidden(storyId,JSON.parse(snapshot))):NextResponse.json({error:"No completed generation on this branch"},{status:404});}catch(error){return failure(error)}}
export async function POST(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){try{const storyId=(await params).storyId,action=generationActionSchema.parse(await request.json()),prepared=await prepareGeneration(storyId,action,request.signal);return NextResponse.json({requestId:prepared.requestId,preparedHash:prepared.preparedHash,context:concealHidden(storyId,prepared.context)});}catch(error){return failure(error)}}
