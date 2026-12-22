import {z} from "zod";
import {getNodes,getStory,resolvedDocument} from "@/db/repositories/stories";
import {lorebook} from "@/db/repositories/lorebook";
import {getPreset} from "@/db/repositories/presets";
import {paragraphSummaryRows,summaryState} from "@/db/repositories/summaries";
import {db} from "@/db/client";
import {contextSettingsSchema} from "@/domain/models";
import {generationSettingsSchema} from "@/lib/ai/provider";
import {replayHistory} from "@/lib/editor/history";
import {textStudioSchema} from "@/lib/editor/schema";
import {novelAILorebookV6Schema,buildLorebookV6} from "@/lib/lorebook/export";

function safeTitleSlice(title:string,max=240){let cut=Math.min(title.length,max);if(cut>0&&cut<title.length){const code=title.charCodeAt(cut-1);if(code>=0xd800&&code<=0xdbff)cut-=1}return title.slice(0,cut)}
const documentSchema=z.record(z.unknown()).superRefine((value,context)=>{try{const node=textStudioSchema.nodeFromJSON(value);if(node.type.name!=="doc")throw new Error("not doc");node.check()}catch{context.addIssue({code:z.ZodIssueCode.custom,message:"Invalid document"})}});
const modelSchema=z.object({backendKind:z.enum(["demo","openai","openrouter","nanogpt","refuseless","llamacpp","vllm"]),modelId:z.string().min(1),label:z.string().min(1)}).strict();
const nodeSchema=z.object({id:z.string().min(1),parentId:z.string().min(1).nullable(),selectedChildId:z.string().min(1).nullable(),kind:z.enum(["root","user-edit","user-input","generation"]),steps:z.array(z.unknown()),checkpoint:documentSchema.nullable(),generationMetadata:z.record(z.unknown()).nullable(),contextSnapshot:z.record(z.unknown()).nullable(),createdAt:z.number().int().nonnegative()}).strict();
const storySchema=z.object({title:z.string().transform((value)=>safeTitleSlice(value,240)),favorite:z.boolean(),mode:z.enum(["storyteller","text-adventure"]),genre:z.string(),tags:z.array(z.string()),memory:z.string(),authorsNote:z.string(),ephemeralContext:z.string().optional(),systemPrompt:z.string(),prefill:z.string(),contextSettings:contextSettingsSchema,generationSettings:generationSettingsSchema,model:modelSchema,currentNodeId:z.string().min(1),initialNodeId:z.string().min(1),hasGenerated:z.boolean(),createdAt:z.number().int().nonnegative(),updatedAt:z.number().int().nonnegative()}).strict();
const presetSchema=z.object({name:z.string().min(1),model:modelSchema,settings:generationSettingsSchema}).strict();
const lorebookImageSchema=z.object({entryId:z.string().min(1),mime:z.string().min(1),data:z.string().min(1),updatedAt:z.number().int().nonnegative()}).strict();
const summaryArchiveSchema=z.object({entryId:z.string().min(1),renderedText:z.string(),hashes:z.array(z.string()),mode:z.enum(["sync","append"]),paragraphs:z.array(z.object({hash:z.string().min(1),summary:z.string(),sizePercent:z.number().int().min(5).max(60),edited:z.boolean()}).strict()),model:modelSchema.nullable().optional()}).strict();
export const nativeStorySchema=z.object({format:z.literal("text-studio"),version:z.literal(2),story:storySchema,document:documentSchema,nodes:z.array(nodeSchema).min(1),lorebook:novelAILorebookV6Schema,lorebookImages:z.array(lorebookImageSchema).optional(),summary:summaryArchiveSchema.optional(),preset:presetSchema.nullable()}).strict();
const legacyInlineGenerationNodeSchema=nodeSchema.extend({kind:z.literal("inline-generation")}).transform((node)=>({...node,kind:"generation" as const}));
const nativeStoryImportSchema=nativeStorySchema.extend({nodes:z.array(z.union([nodeSchema,legacyInlineGenerationNodeSchema])).min(1)});
export type NativeStory=z.infer<typeof nativeStorySchema>;

function cleanGenerationSettings(raw:unknown){
 const entries=raw&&typeof raw==="object"&&!Array.isArray(raw)?Object.entries(raw as Record<string,unknown>).filter(([,value])=>value!==null&&value!==undefined):[];
 const shape=generationSettingsSchema.shape;
 return generationSettingsSchema.parse(Object.fromEntries(entries.filter(([key])=>Object.hasOwn(shape,key))));
}
function modelDescriptor(connectionId:string|null|undefined,modelId:string){
 const safeId=modelId?.trim()||"demo";
 const connection=connectionId?db.prepare("SELECT kind FROM ai_connections WHERE id=?").get(connectionId) as {kind:string}|undefined:undefined;
 const modelRow=connectionId?db.prepare("SELECT label FROM ai_models WHERE connection_id=? AND model_id=?").get(connectionId,safeId) as {label:string}|undefined:undefined;
 return{backendKind:(safeId==="demo"?"demo":connection?.kind??"llamacpp") as NativeStory["story"]["model"]["backendKind"],modelId:safeId,label:modelRow?.label?.trim()||safeId};
}

export function validateNativeStory(value:unknown):NativeStory{
 const archive:NativeStory=nativeStoryImportSchema.parse(value),byId=new Map(archive.nodes.map((node)=>[node.id,node]));if(byId.size!==archive.nodes.length)throw new Error("Archive contains duplicate history nodes");if(!byId.has(archive.story.currentNodeId)||!byId.has(archive.story.initialNodeId))throw new Error("Archive history head is missing");
 if(new Set(archive.lorebook.categories.map((category)=>category.id)).size!==archive.lorebook.categories.length)throw new Error("Archive contains duplicate lorebook categories");
 if(new Set(archive.lorebook.entries.map((entry)=>entry.id)).size!==archive.lorebook.entries.length)throw new Error("Archive contains duplicate lorebook entries");
 for(const node of archive.nodes){if(node.parentId&&!byId.has(node.parentId))throw new Error("Archive history parent is missing");if(node.selectedChildId){const child=byId.get(node.selectedChildId);if(!child||child.parentId!==node.id)throw new Error("Archive selected child is invalid")}}
 // Replays every node, so an archive that passes always imports.
 const replayed=textStudioSchema.nodeFromJSON(replayHistory(archive.nodes,archive.story.currentNodeId)),expected=textStudioSchema.nodeFromJSON(archive.document);
 if(!replayed.eq(expected))throw new Error("Archive selected document does not match history");
 return archive;
}
function parsed(raw:string|null|undefined){return raw?JSON.parse(raw):null}
// The story's settings, current document, lorebook and preset: an export without its history.
const nativeStoryPartsSchema=nativeStorySchema.pick({story:true,document:true,lorebook:true,preset:true});
export type NativeStoryParts=z.infer<typeof nativeStoryPartsSchema>;
export function nativeStoryParts(storyId:string,options?:{includeHidden?:boolean}):NativeStoryParts{
 const story=getStory(storyId);if(!story)throw new Error("Story not found");
 const model=modelDescriptor(story.connectionId,story.modelId),preset=story.presetId?getPreset(story.presetId):undefined,book=lorebook(storyId);
 return nativeStoryPartsSchema.parse({story:{title:safeTitleSlice(String(story.title??""),240),favorite:story.favorite,mode:story.mode,genre:story.genre,tags:story.tags,memory:story.memory,authorsNote:story.authors_note,...(story.ephemeral_context?{ephemeralContext:story.ephemeral_context}:{}),systemPrompt:story.system_prompt,prefill:story.prefill,contextSettings:story.contextSettings,generationSettings:cleanGenerationSettings(story.generationSettings),model,currentNodeId:story.currentNodeId,initialNodeId:story.initialNodeId,hasGenerated:story.hasGenerated,createdAt:story.created_at,updatedAt:story.updated_at},document:resolvedDocument(storyId),lorebook:buildLorebookV6(book.categories,book.entries,options),preset:preset?{name:preset.name,model:modelDescriptor(preset.model.connectionId,preset.model.modelId),settings:cleanGenerationSettings(preset.settings)}:null});
}
export function buildNativeStory(storyId:string,parts=nativeStoryParts(storyId,{includeHidden:true})):NativeStory{
 const imageRows=db.prepare("SELECT entry_id,mime,data,updated_at FROM lorebook_entry_images WHERE story_id=? ORDER BY entry_id").all(storyId) as Array<{entry_id:string;mime:string;data:Buffer;updated_at:number}>;
 const lorebookImages=imageRows.map((row)=>({entryId:row.entry_id,mime:row.mime,data:row.data.toString("base64"),updatedAt:row.updated_at}));
 const state=summaryState(storyId);
 const summaryModel=(parts.story.contextSettings as {summary?:{model?:{connectionId:string|null;modelId:string}|null}}).summary?.model;
 const summary=state?{entryId:state.entryId,renderedText:state.renderedText,hashes:state.hashes,mode:state.mode,paragraphs:paragraphSummaryRows(storyId),...(summaryModel?{model:modelDescriptor(summaryModel.connectionId,summaryModel.modelId)}:{})}:undefined;
 return validateNativeStory({format:"text-studio",version:2,...parts,...(lorebookImages.length?{lorebookImages}:{}),...(summary?{summary}:{}),nodes:getNodes(storyId).map((node)=>({id:node.id,parentId:node.parentId,selectedChildId:node.selectedChildId??null,kind:node.kind as NativeStory["nodes"][number]["kind"],steps:parsed(node.stepsJson)??[],checkpoint:parsed(node.checkpointJson),generationMetadata:parsed(node.generationMetadataJson),contextSnapshot:parsed(node.contextSnapshotJson),createdAt:node.createdAt}))});
}
