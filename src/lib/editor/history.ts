import { ReplaceStep, Step, Transform } from "@tiptap/pm/transform";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { textStudioSchema } from "./schema";

export type StoredNode = { id:string; storyId?:string; parentId:string|null; selectedChildId?:string|null; kind?:string; stepsJson:string; checkpointJson:string|null; sealed:number|boolean; requestId?:string|null; generationMetadataJson?:string|null; contextSnapshotJson?:string|null; createdAt:number };
export const emptyDocument={type:"doc",content:[{type:"paragraph"}]};
// Only the links between nodes are needed to walk a branch, so callers can pass rows without their stored steps.
export type HistoryLink = { id:string; parentId:string|null; storyId?:string };
function nodeIndex<T extends HistoryLink>(nodes:T[]){const byId=new Map<string,T>();for(const node of nodes){if(byId.has(node.id))throw new Error("History contains duplicate nodes");byId.set(node.id,node);}return byId;}
export function branchPath<T extends HistoryLink>(nodes:T[],nodeId:string){const byId=nodeIndex(nodes),path:T[]=[],seen=new Set<string>();let current=byId.get(nodeId);if(!current)throw new Error("History node not found");while(current){if(seen.has(current.id))throw new Error("History contains a cycle");seen.add(current.id);path.push(current);if(!current.parentId)break;const parent=byId.get(current.parentId);if(!parent)throw new Error("History parent is missing");if(current.storyId&&parent.storyId&&current.storyId!==parent.storyId)throw new Error("History crosses story ownership");current=parent;}return path.reverse();}
export function resolveDocument(nodes:StoredNode[],targetId:string){const chain=branchPath(nodes,targetId),checkpointIndex=chain.findLastIndex((node)=>Boolean(node.checkpointJson));if(checkpointIndex<0)throw new Error("History checkpoint missing");return replayDocument(chain[checkpointIndex].checkpointJson!,chain.slice(checkpointIndex+1).map((node)=>node.stepsJson));}
export function applySteps(document:ProseMirrorNode,steps:unknown){if(!Array.isArray(steps))throw new Error("History steps are invalid");const transform:Transform=new Transform(document);for(const raw of steps){try{transform.step(Step.fromJSON(textStudioSchema,raw));}catch{throw new Error("History replay failed");}}try{transform.doc.check();}catch{throw new Error("History replay failed");}return transform.doc;}
export function checkpointDocument(checkpoint:unknown){try{const node=textStudioSchema.nodeFromJSON(checkpoint);if(node.type.name!=="doc")throw new Error();node.check();return node;}catch{throw new Error("History checkpoint is invalid");}}
export function replayDocument(checkpointJson:string,stepsJson:string[]){let checkpoint:unknown;try{checkpoint=JSON.parse(checkpointJson);}catch{throw new Error("History checkpoint is invalid");}let document=checkpointDocument(checkpoint);for(const json of stepsJson){let steps:unknown;try{steps=JSON.parse(json);}catch{throw new Error("History steps are invalid");}document=applySteps(document,steps);}return document.toJSON();}
// Checks that every node replays and returns the target's document. Each node is replayed once, from its parent's document
// (or its own checkpoint), where resolving every node separately would redo up to a checkpoint interval of steps per node.
export type ReplayNode = { id:string; parentId:string|null; steps:unknown; checkpoint:unknown };
export function replayHistory(nodes:ReplayNode[],targetId:string):Record<string,unknown>{
 const children=new Map<string|null,ReplayNode[]>();
 for(const node of nodes){const siblings=children.get(node.parentId);if(siblings)siblings.push(node);else children.set(node.parentId,[node]);}
 const pending:Array<{node:ReplayNode;parent:ProseMirrorNode|null}>=(children.get(null)??[]).map((node)=>({node,parent:null}));
 let visited=0,target:Record<string,unknown>|null=null;
 while(pending.length){
  const {node,parent}=pending.pop()!;visited++;
  let document:ProseMirrorNode;
  if(node.checkpoint)document=checkpointDocument(node.checkpoint);
  else if(parent)document=applySteps(parent,node.steps);
  else throw new Error("History checkpoint missing");
  if(node.id===targetId)target=document.toJSON();
  for(const child of children.get(node.id)??[])pending.push({node:child,parent:document});
 }
 // Every parent exists, so a node no root leads to sits in a cycle.
 if(visited!==nodes.length)throw new Error("History contains a cycle");
 if(!target)throw new Error("History node not found");
 return target;
}
// Whether any of the text reply `nodeId` wrote is still in `document`. Text typed into or after a reply carries the reply's id too,
// but as the reader's own (kind "user" or "edited"), so only text still marked as the AI's counts.
export function hasReplyText(document:ProseMirrorNode,nodeId:string){let found=false;document.descendants((node)=>{if(found)return false;if(node.isText&&node.marks.some((mark)=>mark.type.name==="origin"&&mark.attrs.kind==="ai"&&mark.attrs.sourceNodeId===nodeId))found=true;return!found});return found;}
export function documentText(document:unknown,options?:{forContext?:boolean}){const node=textStudioSchema.nodeFromJSON(document),blocks:string[]=[];node.forEach((child)=>{let text=child.textBetween(0,child.content.size,"\n","\n");if(options?.forContext&&child.type.name==="adventureAction")text=`> ${text}`;if(options?.forContext)text=text.split("\n").filter((line)=>!line.startsWith("##")).join("\n");blocks.push(text)});return blocks.join("\n");}
// A node stores a full copy of the story every this many nodes down a branch, so a replay never applies more steps than that.
// Steps are only what changed, so replaying a hundred of them costs a few milliseconds next to parsing the copy itself.
export const CHECKPOINT_INTERVAL=100;
export function shouldCheckpoint(nodes:HistoryLink[],parentId:string|null){return parentId?branchPath(nodes,parentId).length%CHECKPOINT_INTERVAL===0:true;}
// An edit is stored as the one span that changed, not a copy of the whole story, so a long story's history grows by what was typed.
export function editSteps(prior:ProseMirrorNode,next:ProseMirrorNode):unknown[]{
 const start=prior.content.findDiffStart(next.content);if(start===null)return[];
 let {a:endA,b:endB}=prior.content.findDiffEnd(next.content)!;
 const overlap=start-Math.min(endA,endB);if(overlap>0){endA+=overlap;endB+=overlap;}
 const step=new ReplaceStep(start,endA,next.slice(start,endB)),applied=step.apply(prior).doc;
 if(applied?.eq(next))return[step.toJSON()];
 return[{stepType:"replace",from:0,to:prior.content.size,slice:{content:next.content.toJSON()??[]}}];
}
