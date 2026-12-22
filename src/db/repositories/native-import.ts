import {randomUUID} from "node:crypto";
import {db} from "../client";
import {getStory,resolvedDocument} from "./stories";
import {importLorebook,setEntryImage} from "./lorebook";
import {saveParagraphSummary,saveSummaryState} from "./summaries";
import type {NativeStory} from "@/lib/import-export/native-story";
import {novelAILorebookV6Schema} from "@/lib/lorebook/export";
import {documentText} from "@/lib/editor/history";

function remapValue(value:unknown,nodeIds:Map<string,string>):unknown{if(Array.isArray(value))return value.map((item)=>remapValue(item,nodeIds));if(!value||typeof value!=="object")return value;const out:Record<string,unknown>={};for(const[key,item]of Object.entries(value as Record<string,unknown>))out[key]=(key==="sourceNodeId"||key==="replacesNodeId")&&typeof item==="string"?(nodeIds.get(item)??""):remapValue(item,nodeIds);return out}
function remapLore(archive:NativeStory){const categoryIds=new Map(archive.lorebook.categories.map((category)=>[category.id,randomUUID()])),entryIds=new Map(archive.lorebook.entries.map((entry)=>[entry.id,randomUUID()]));const conditions=(value:unknown):unknown=>{if(Array.isArray(value))return value.map(conditions);if(!value||typeof value!=="object")return value;const out={...(value as Record<string,unknown>)};if(out.type==="lore"&&typeof out.entryId==="string")out.entryId=entryIds.get(out.entryId)??out.entryId;for(const[key,item]of Object.entries(out))if(key!=="entryId")out[key]=conditions(item);return out};return{entryIds,lorebook:novelAILorebookV6Schema.parse({...archive.lorebook,categories:archive.lorebook.categories.map((category)=>({...category,id:categoryIds.get(category.id)!,order:category.order.map((id)=>entryIds.get(id)??id)})),entries:archive.lorebook.entries.map((entry)=>({...entry,id:entryIds.get(entry.id)!,category:categoryIds.get(entry.category)??"",advancedConditions:conditions(entry.advancedConditions)})),order:archive.lorebook.order.map((id)=>entryIds.get(id)??categoryIds.get(id)??id)})}}
function modelConnection(model:NativeStory["story"]["model"]){if(model.backendKind==="demo")return null;const kind=model.backendKind==="openai"?"llamacpp":model.backendKind,found=db.prepare("SELECT m.connection_id FROM ai_models m JOIN ai_connections c ON c.id=m.connection_id WHERE c.kind=? AND m.model_id=? ORDER BY c.enabled DESC LIMIT 1").get(kind,model.modelId) as {connection_id:string}|undefined;if(found)return found.connection_id;const id=randomUUID(),now=Date.now(),baseUrl=kind==="openrouter"?"https://openrouter.ai/api/v1":kind==="nanogpt"?"https://api.nano-gpt.com/api/v1":kind==="refuseless"?"https://api.refuseless.com/v1":"http://127.0.0.1:8080/v1";db.prepare("INSERT INTO ai_connections (id,name,kind,base_url,api_key,enabled,revision,created_at,updated_at) VALUES (?,?,?,?,NULL,0,0,?,?)").run(id,`Unavailable ${kind}`,kind,baseUrl,now,now);db.prepare("INSERT INTO ai_models (connection_id,model_id,label,context_tokens,max_output_tokens,enabled,profile_json,discovered_json,updated_at) VALUES (?,?,?,?,?,0,'{}','{}',?)").run(id,model.modelId,model.label,32768,4096,now);return id}
function topologicalNodes(nodes:NativeStory["nodes"]){
 const children=new Map<string|null,NativeStory["nodes"]>();
 for(const node of nodes){const list=children.get(node.parentId)??[];list.push(node);children.set(node.parentId,list)}
 const ordered:NativeStory["nodes"]=[],queue=[...(children.get(null)??[])];
 while(queue.length){const current=queue.shift()!;ordered.push(current);for(const child of children.get(current.id)??[])queue.push(child)}
 return ordered.length===nodes.length?ordered:nodes;
}
function normalizeImportedContextSettings(archive:NativeStory){
 const settings={...archive.story.contextSettings} as Record<string,unknown>;
 const summary=settings.summary&&typeof settings.summary==="object"?{...(settings.summary as Record<string,unknown>)}:null;
 if(summary){
  if(archive.summary?.model){
   summary.model={connectionId:modelConnection(archive.summary.model),modelId:archive.summary.model.modelId};
  }else if(summary.model&&typeof summary.model==="object"){
   const ref=summary.model as {connectionId?:string|null;modelId?:string};
   if(ref.connectionId&&!db.prepare("SELECT 1 FROM ai_connections WHERE id=?").get(ref.connectionId)){
    summary.model=null;
   }
  }
  settings.summary=summary;
 }
 return settings;
}
export function importNativeStory(archive:NativeStory){return db.transaction(()=>{const storyId=randomUUID(),nodeIds=new Map(archive.nodes.map((node)=>[node.id,randomUUID()])),connectionId=modelConnection(archive.story.model),presetConnectionId=archive.preset?modelConnection(archive.preset.model):null,presetId=archive.preset?randomUUID():null,now=Date.now(),contextSettings=normalizeImportedContextSettings(archive);db.prepare("INSERT INTO stories (id,shelf_id,title,preview,favorite,mode,has_generated,current_node_id,initial_node_id,revision,genre,tags_json,memory,authors_note,ephemeral_context,system_prompt,prefill,connection_id,model_id,preset_id,generation_settings_json,context_settings_json,created_at,updated_at) VALUES (?,NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(storyId,archive.story.title,"",Number(archive.story.favorite),archive.story.mode,Number(archive.story.hasGenerated),nodeIds.get(archive.story.currentNodeId),nodeIds.get(archive.story.initialNodeId),0,archive.story.genre,JSON.stringify(archive.story.tags),archive.story.memory,archive.story.authorsNote,archive.story.ephemeralContext??"",archive.story.systemPrompt,archive.story.prefill,connectionId,archive.story.model.modelId,presetId,JSON.stringify(archive.story.generationSettings),JSON.stringify(contextSettings),archive.story.createdAt,archive.story.updatedAt);
 for(const node of topologicalNodes(archive.nodes))db.prepare("INSERT INTO history_nodes (id,story_id,parent_id,selected_child_id,kind,steps_json,checkpoint_json,sealed,request_id,generation_metadata_json,context_snapshot_json,created_at) VALUES (?,?,?,?,?,?,?,1,NULL,?,?,?)").run(nodeIds.get(node.id),storyId,node.parentId?nodeIds.get(node.parentId):null,node.selectedChildId?nodeIds.get(node.selectedChildId):null,node.kind,JSON.stringify(remapValue(node.steps,nodeIds)),node.checkpoint?JSON.stringify(remapValue(node.checkpoint,nodeIds)):null,node.generationMetadata?JSON.stringify(remapValue(node.generationMetadata,nodeIds)):null,node.contextSnapshot?JSON.stringify(node.contextSnapshot):null,node.createdAt);
 const document=resolvedDocument(storyId),text=documentText(document);db.prepare("UPDATE stories SET preview=? WHERE id=?").run(text.slice(0,240),storyId);if(archive.preset)db.prepare("INSERT INTO presets (id,name,connection_id,model_id,settings_json,revision,built_in,created_at,updated_at) VALUES (?,?,?,?,?,0,0,?,?)").run(presetId,archive.preset.name,presetConnectionId,archive.preset.model.modelId,JSON.stringify(archive.preset.settings),now,now);const imported=getStory(storyId)!,remapped=remapLore(archive);importLorebook(storyId,imported.revision,remapped.lorebook);
 if(archive.summary){
  const mappedEntryId=remapped.entryIds.get(archive.summary.entryId);
  for(const row of archive.summary.paragraphs)saveParagraphSummary(storyId,row.hash,row.summary,row.sizePercent,row.edited);
  if(mappedEntryId)saveSummaryState(storyId,{entryId:mappedEntryId,renderedText:archive.summary.renderedText,hashes:archive.summary.hashes,mode:archive.summary.mode});
 }else if((contextSettings.summary as {enabled?:boolean}|undefined)?.enabled){
  const existingSummaryEntry=remapped.lorebook.entries.find((entry)=>entry.displayName==="Story Summary"&&entry.forceActivation);
  if(existingSummaryEntry)saveSummaryState(storyId,{entryId:existingSummaryEntry.id,renderedText:existingSummaryEntry.text,hashes:[],mode:existingSummaryEntry.text?"append":"sync"});
 }
 for(const image of archive.lorebookImages??[]){const entryId=remapped.entryIds.get(image.entryId);if(entryId)try{setEntryImage(storyId,entryId,image.mime,Buffer.from(image.data,"base64"))}catch{}}return getStory(storyId)!})()}
