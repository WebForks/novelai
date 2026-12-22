"use client";

import { v4 as uuidv4 } from "uuid";
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftRight, BookOpen, ChevronDown, CircleHelp, Copy,
  Download, Expand, ExternalLink, FileText, Play, Plus, RefreshCw, Search, Settings2, SlidersVertical, Trash2, X,
} from "lucide-react";
import type { ContextSettings, EphemeralEntry } from "@/domain/models";
import { DEFAULT_STICKY_SENDS, DEFAULT_TOOL_ROOM, promptCacheSettingsSchema, type PromptCacheSettings } from "@/domain/models";
import { ConfirmDialog } from "./ActionDialog";
import { useTokenCount } from "./useTokenCount";
import { downloadStory } from "@/lib/import-export/download-story";
import { PresetControl } from "./PresetControl";
import type { LorebookSession } from "./lorebook/useLorebookSession";
import type { ContextViewerData } from "./ContextViewer";
import { StoryStatisticsDialog } from "./StoryStatisticsDialog";
import { UserScriptsDialog } from "./UserScriptsDialog";
import type { UserScriptResult } from "@/lib/editor/user-scripts";
import type { BranchNote } from "@/lib/tools/calls";
import { PrivateNoteList, type AddNote, type ChangeNote } from "./PrivateNotes";
import { useDismiss } from "./useDismiss";
import { defaultSystemPrompt } from "@/lib/ai/system-prompt";
import { StorySummarySection } from "./StorySummarySection";
import { RewriterSection } from "./RewriterSection";
import { rewriteActions } from "@/lib/rewrite/actions";

type Settings = { outputLimit?: number; temperature?: number; topK?: number; minP?: number; repetitionPenalty?: number };
type Capability={state:"supported"|"unsupported"|"unknown";evidence:string;min?:number;max?:number;step?:number;default?:number};
type Thinking={kind:"effort";options:string[];canDisable:boolean;defaultEffort?:string}|{kind:"toggle"};
type CatalogModel={id:string;connectionId:string|null;label:string;maxOutputTokens?:number;capabilities?:Record<string,Capability>;thinking?:Thinking|null;thinkingChoice?:string|null};
type Catalog = { providers: { id: string; label: string; configured: boolean; models: CatalogModel[] }[] };
type Tab = "story" | "advanced" | "ai";
type ModelRef={connectionId:string|null;modelId:string};
type AppSettingsSnapshot={revision:number;settings:{defaultModel:ModelRef|null;[key:string]:unknown}};

type InspectorStory = {
  id: string; title: string; revision:number; currentNodeId:string; mode?: string; modelId?: string;
  connectionId?: string | null; presetId?: string | null; memory?: string; authors_note?: string;
  genre?: string; tags?: string[]; system_prompt?: string;
  contextSettings?: ContextSettings; generationSettings?: Settings;
};

function Section({ title, right, hint, children }: { title: ReactNode; right?: ReactNode; hint?: string; children: ReactNode }) {
  return <section className="nai-section">{title && <div className="nai-section-head"><strong>{title}</strong>{right}</div>}{hint && <p className="nai-hint">{hint}</p>}{children}</section>;
}

function Collapsible({ title, help, right, hint, open, onToggle, children }: { title: string; help?: string; right?: ReactNode; hint?: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return <section className={`nai-section collapsible${open ? " open" : ""}`}>
    <div className="nai-section-head">
      <button type="button" className="nai-section-toggle" aria-expanded={open} onClick={onToggle}><strong>{title}</strong>{help && <span className="nai-help" title={help}><CircleHelp aria-label={help}/></span>}<span className={`nai-section-caret${open ? " expanded" : ""}`} aria-hidden="true"/></button>
      {right}
    </div>
    {open && hint && <p className="nai-hint">{hint}</p>}
    {open && children}
  </section>;
}

// The thumb follows the pointer locally; the story is saved once, when the drag ends or pauses, instead of on every step.
function useSliderDraft<T>(value:T,commit:(value:T)=>void){
  const [draft,setDraft]=useState<{value:T;base:T}|null>(null),timer=useRef<ReturnType<typeof setTimeout>|null>(null),pending=useRef<{value:T}|null>(null),commitRef=useRef(commit);
  useEffect(()=>{commitRef.current=commit});
  useEffect(()=>{setDraft((current)=>current&&!Object.is(value,current.base)?null:current)},[value]);
  const flush=()=>{if(timer.current){clearTimeout(timer.current);timer.current=null}const next=pending.current;pending.current=null;if(next){setDraft(null);commitRef.current(next.value)}};
  useEffect(()=>()=>{if(timer.current){clearTimeout(timer.current);timer.current=null}const next=pending.current;pending.current=null;if(next)commitRef.current(next.value)},[]);
  const change=(next:T)=>{setDraft((current)=>({value:next,base:current&&Object.is(current.base,value)?current.base:value}));pending.current={value:next};if(timer.current)clearTimeout(timer.current);timer.current=setTimeout(flush,500)};
  // Show the draft until flushed or the saved value moves off the one the drag started from.
  return{shown:draft&&Object.is(value,draft.base)?draft.value:value,change,flush};
}

function Slider({ label, value, min, max, step, fallback, hint, onChange, disabled, reason }: {
  label: string; value: number; min: number; max: number; step: number; fallback: number; hint?: string;
  onChange: (value: number) => void; disabled?:boolean; reason?:string;
}) {
  const {shown,change,flush}=useSliderDraft(value,onChange);
  return <div className="nai-slider"><div className="nai-slider-head"><span>{label}: <b>{shown}</b></span><span className="nai-slider-default">Default: {fallback}</span></div>{hint && <p className="nai-hint">{hint}</p>}<input aria-label={label} title={disabled?reason:undefined} disabled={disabled} className="thick-slide" type="range" min={min} max={max} step={step} value={shown} onChange={event => change(Number(event.target.value))} onPointerUp={flush} onPointerCancel={flush} onKeyUp={flush} onBlur={flush} />{disabled&&reason&&<p className="nai-hint">{reason}</p>}</div>;
}

function SamplerSlider({label,hint,value,capability,onChange,unsetLabel="Model default",resetLabel="Use model default",unsetHint}:{label:string;hint:string;value:number|undefined;capability:Capability;onChange:(value:number|undefined)=>void;unsetLabel?:string;resetLabel?:string;unsetHint?:string}){
  const {shown,change,flush}=useSliderDraft(value,onChange),min=capability.min??0,max=capability.max??1,step=capability.step??.01,position=shown??capability.default??min;
  return <div className="nai-slider"><div className="nai-slider-head"><span>{label}: <b>{shown?.toLocaleString()??unsetLabel}</b></span>{shown!==undefined?<button type="button" className="nai-link" onClick={()=>{change(undefined);flush()}}>{resetLabel}</button>:<span className="nai-slider-default">{unsetHint??(capability.default!==undefined?`Default: ${capability.default}`:"Not sent")}</span>}</div><p className="nai-hint">{hint}</p><input aria-label={label} className="thick-slide" type="range" min={min} max={max} step={step} value={position} onChange={event=>change(Number(event.target.value))} onPointerUp={flush} onPointerCancel={flush} onKeyUp={flush} onBlur={flush}/></div>;
}

const effortLabel=(effort:string)=>effort==="xhigh"?"Extra high":effort.charAt(0).toUpperCase()+effort.slice(1);

function ChipEditor({label,values,onChange,placeholder,max=30}:{label:string;values:string[];onChange:(values:string[])=>void;placeholder:string;max?:number}){
  const [draft,setDraft]=useState("");
  const add=()=>{const value=draft.trim();if(!value||values.includes(value)||values.length>=max)return;onChange([...values,value]);setDraft("")};
  return <div className="chip-editor"><span className="nai-field-label">{label}</span><div className="chip-list">{values.map((value)=><button key={value} type="button" title={`Remove ${value}`} onClick={()=>onChange(values.filter((item)=>item!==value))}>{value}<X /></button>)}<input aria-label={`Add ${label.toLowerCase()}`} value={draft} placeholder={placeholder} onChange={(event)=>setDraft(event.target.value)} onBlur={add} onKeyDown={(event)=>{if(event.key===","||event.key==="Enter"){event.preventDefault();add()}}}/></div></div>;
}

function ExpandableField({label,hint,value,patchKey,model,onPatch,storyId}:{label:string;hint:string;value:string;patchKey:"memory"|"authorsNote";model:ModelRef;onPatch:(patch:Record<string,unknown>)=>Promise<void>;storyId:string}){
  const [draft,setDraft]=useState(value),[expanded,setExpanded]=useState(false),[baseline,setBaseline]=useState(value),[error,setError]=useState("");
  const prevRef=useRef({storyId,value}),expandedRef=useRef(false),expandButtonRef=useRef<HTMLButtonElement>(null);
  expandedRef.current=expanded;
  const tokens=useTokenCount(draft,model);
  useEffect(()=>{
    const prev=prevRef.current;
    prevRef.current={storyId,value};
    if(prev.storyId!==storyId){setDraft(value);setBaseline(value);setExpanded(false);setError("");return}
    if(prev.value!==value){
      if(expandedRef.current){setBaseline((current)=>current===prev.value?value:current);return}
      setDraft((current)=>current===prev.value?value:current);
      setBaseline(value);
    }
  },[storyId,value]);
  const commit=async()=>{setError("");try{if(draft!==value)await onPatch({[patchKey]:draft});setExpanded(false)}catch(cause){setError(cause instanceof Error?cause.message:"Could not save")}};
  const cancel=()=>{setDraft(baseline);setExpanded(false);setError("")};
  return <Section title={label} hint={hint} right={<button ref={expandButtonRef} className="nai-icon" aria-label={`Expand ${label}`} onClick={()=>{setBaseline(draft);setExpanded(true)}}><Expand /></button>}>
    <div className="nai-field"><textarea aria-label={label} value={draft} onChange={(event)=>setDraft(event.target.value)} onBlur={(event)=>{if(!expanded&&event.relatedTarget!==expandButtonRef.current&&draft!==value)void onPatch({[patchKey]:draft}).catch(()=>undefined)}}/><output>{tokens.count} {tokens.accuracy==="estimated"?"estimated ":""}tokens</output></div>
    <Dialog.Root open={expanded} onOpenChange={(open)=>{if(!open)cancel()}}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="expanded-text-dialog"><Dialog.Title>{label}</Dialog.Title><Dialog.Description>{hint}</Dialog.Description><textarea aria-label={`Expanded ${label}`} value={draft} onChange={(event)=>setDraft(event.target.value)} autoFocus/><output>{tokens.count} {tokens.accuracy==="estimated"?"estimated ":""}tokens</output>{error&&<p className="action-dialog-error" role="alert">{error}</p>}<div className="action-dialog-actions"><button className="action-dialog-cancel" onClick={cancel}>Cancel</button><button className="action-dialog-confirm" onClick={()=>void commit()}>Done</button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
  </Section>;
}

function LoreQuickAccess({session,onOpenEntry}:{session:LorebookSession;onOpenEntry:(entryId?:string)=>void}){
  const {data,loading,error,load}=session;
  const [query,setQuery]=useState("");
  useEffect(()=>{if(!data&&!loading)void load().catch(()=>undefined)},[data,load,loading]);
  const matches=useMemo(()=>{const term=query.trim().toLowerCase();if(!term||!data)return[];return data.entries.filter((entry)=>`${entry.name} ${entry.keys.join(" ")}`.toLowerCase().includes(term)).slice(0,8)},[data,query]);
  return <Section title="Lorebook Quick Access" right={<button className="nai-icon" aria-label="Open Lorebook" onClick={()=>onOpenEntry()}><BookOpen/></button>}>
    <label className="lore-quick-search"><Search/><input aria-label="Search lorebook quick access" value={query} onChange={(event)=>setQuery(event.target.value)} placeholder="Search for an entry"/></label>
    {loading&&<p className="nai-hint">Loading lorebook…</p>}{error&&<p className="nai-hint danger" role="alert">{error}</p>}
    {matches.length>0&&<div className="lore-quick-results">{matches.map((entry)=><button key={entry.id} onClick={()=>onOpenEntry(entry.id)}><span>{entry.name}</span>{entry.hidden&&<small>Hidden</small>}</button>)}</div>}
  </Section>;
}

function EphemeralEntryEditor({entry,onChange,onRemove}:{entry:EphemeralEntry;onChange:(entry:EphemeralEntry)=>void;onRemove:()=>void}){
  const [text,setText]=useState(entry.text);
  useEffect(()=>setText(entry.text),[entry.text]);
  const number=(value:string,fallback:number)=>{const parsed=Number.parseInt(value,10);return Number.isFinite(parsed)?parsed:fallback};
  return <section>
    <div><strong className="nai-group-label">Starts at step {entry.createdAtStep+entry.delay}</strong><button type="button" className="nai-icon" aria-label="Remove ephemeral entry" onClick={onRemove}><Trash2/></button></div>
    <textarea aria-label="Ephemeral text" value={text} placeholder="Text to insert into context" onChange={(event)=>setText(event.target.value)} onBlur={()=>{if(text!==entry.text)onChange({...entry,text})}}/>
    <div className="nai-split">
      <label>Delay<input type="number" min={0} value={entry.delay} onChange={(event)=>onChange({...entry,delay:Math.max(0,number(event.target.value,0))})}/></label>
      <label>Duration<input type="number" min={1} value={entry.duration} onChange={(event)=>onChange({...entry,duration:Math.max(1,number(event.target.value,1))})}/></label>
      <label>Position<input type="number" value={entry.insertionPosition} onChange={(event)=>onChange({...entry,insertionPosition:number(event.target.value,-1)})}/></label>
      <label><input type="checkbox" checked={entry.repeat} onChange={(event)=>onChange({...entry,repeat:event.target.checked})}/>Repeat</label>
    </div>
  </section>;
}

const CONTEXT_PART_LABELS: Record<string, string> = { system: "Message Scaffolding & System Prompt", prefill: "Prefill", story: "Story", memory: "Memory", authorsNote: "Author's Note", ephemeral: "Ephemeral", notes: "Private Notes", cue: "Continuation Cue" };

export function StoryInspector({story,onPatch,open,onOpenChange,onOpenLorebook,onBeforeStoryAction,onMaintainHistory,onApplyScript,onOpenContext,onLoadContext,context,contextLoading,lorebookSession,deleteRequest,currentStep,privateNotes,onChangeNote,onAddNote}: {
  story:InspectorStory; onPatch:(patch:Record<string,unknown>)=>Promise<void>; open:boolean; onOpenChange:(open:boolean)=>void;
  onOpenLorebook:(entryId?:string)=>void; onBeforeStoryAction:()=>Promise<void>; onOpenContext:(mode:"current"|"last")=>void;
  onMaintainHistory:(action:"trim"|"flatten"|"reset-to-prompt"|"compact")=>Promise<{compacted?:{before:number;after:number}}|void>;
  onApplyScript:(result:UserScriptResult,expectedRevision:number)=>Promise<void>;
  onLoadContext:(mode:"current"|"last")=>void; context:ContextViewerData|null; contextLoading:boolean;
  lorebookSession:LorebookSession; deleteRequest:number; currentStep:number; privateNotes:BranchNote[]; onChangeNote:ChangeNote; onAddNote:AddNote;
}) {
  const [tab,setTab]=useState<Tab>("story"),[editingPrompt,setEditingPrompt]=useState(false),[generationOpen,setGenerationOpen]=useState(true),[showSampling,setShowSampling]=useState(false),[contextSectionOpen,setContextSectionOpen]=useState(true),[copied,setCopied]=useState(false),[catalog,setCatalog]=useState<Catalog|null>(null),[deleteConfirm,setDeleteConfirm]=useState(false),[exportPending,setExportPending]=useState(false),[exportMenuOpen,setExportMenuOpen]=useState(false),[statsOpen,setStatsOpen]=useState(false),[exportError,setExportError]=useState(""),[presetManagerOpen,setPresetManagerOpen]=useState(false),[presetActions,setPresetActions]=useState<{openImport:()=>void;exportSelected:()=>void}|null>(null),[defaultModelOpen,setDefaultModelOpen]=useState(false),[defaultModelSnapshot,setDefaultModelSnapshot]=useState<AppSettingsSnapshot|null>(null),[defaultModelDraft,setDefaultModelDraft]=useState("");
  const [toolsOpen,setToolsOpen]=useState(true),[loreActivationOpen,setLoreActivationOpen]=useState(true),[promptCacheOpen,setPromptCacheOpen]=useState(true),[webSearchReady,setWebSearchReady]=useState<boolean|null>(null);
  const [scriptsOpen,setScriptsOpen]=useState(false),[scriptsSectionOpen,setScriptsSectionOpen]=useState(true),[scenarioPending,setScenarioPending]=useState(false),[scenarioError,setScenarioError]=useState("");
  const [promptDraft,setPromptDraft]=useState(""),[promptSaving,setPromptSaving]=useState(false),[promptError,setPromptError]=useState(""),[defaultModelError,setDefaultModelError]=useState(""),[ephemeralOpen,setEphemeralOpen]=useState(true),[rewriterOpen,setRewriterOpen]=useState(false);
  const exportRef=useRef<HTMLDivElement>(null);
  // Context and generation setting edits show at once and stack while their saves are in flight, so rapid slider drags or blur+click build on each other; the saved story takes over once every save settles.
  const [contextDraft,setContextDraft]=useState<{storyId:string;value:ContextSettings}|null>(null),contextSaves=useRef<{storyId:string;value:ContextSettings;pending:number}|null>(null);
  const [settingsDraft,setSettingsDraft]=useState<{storyId:string;value:Settings}|null>(null),settingsSaves=useRef<{storyId:string;value:Settings;pending:number}|null>(null);
  useDismiss(exportRef,exportMenuOpen,()=>setExportMenuOpen(false));
  const modelRef={connectionId:story.connectionId??null,modelId:story.modelId??"demo"},selectedModel=catalog?.providers.flatMap((provider)=>provider.models).find((model)=>model.connectionId===modelRef.connectionId&&model.id===modelRef.modelId),settings=settingsDraft?.storyId===story.id?settingsDraft.value:story.generationSettings??{},contextSettings=contextDraft?.storyId===story.id?contextDraft.value:story.contextSettings??{},defaultPrompt=defaultSystemPrompt(selectedModel??{id:modelRef.modelId,label:""});
  useEffect(()=>{if(deleteRequest>0)setDeleteConfirm(true)},[deleteRequest]);
  const toolsOn=(["questions","notes","webSearch","systemInfo"] as const).some((key)=>contextSettings.tools?.[key]&&(key!=="webSearch"||webSearchReady!==false));
  const supports=(name:string)=>selectedModel?.capabilities?.[name]?.state!=="unsupported";
  const updateSettings=(key:string,value:unknown)=>{
    const saves=settingsSaves.current?.storyId===story.id?settingsSaves.current:{storyId:story.id,value:story.generationSettings??{},pending:0};
    const next={...saves.value,[key]:value} as Settings;
    if(value===undefined)delete (next as Record<string,unknown>)[key];
    saves.value=next;saves.pending++;settingsSaves.current=saves;setSettingsDraft({storyId:saves.storyId,value:saves.value});
    const settle=()=>{if(--saves.pending===0&&settingsSaves.current===saves){settingsSaves.current=null;setSettingsDraft(null)}};
    void onPatch({generationSettings:saves.value}).then(settle,settle);
  };
  const updateContext=(patch:Partial<ContextSettings>)=>{
    const saves=contextSaves.current?.storyId===story.id?contextSaves.current:{storyId:story.id,value:story.contextSettings??{},pending:0};
    saves.value={...saves.value,...patch};saves.pending++;contextSaves.current=saves;setContextDraft({storyId:saves.storyId,value:saves.value});
    const settle=()=>{if(--saves.pending===0&&contextSaves.current===saves){contextSaves.current=null;setContextDraft(null)}};
    void onPatch({contextSettings:saves.value}).then(settle,settle);
  };
  const promptCache=promptCacheSettingsSchema.parse(contextSettings.promptCache??{}),cacheDefaults=promptCacheSettingsSchema.parse({}),cacheStatus=context?.promptCache?.status;
  const updatePromptCache=(patch:Partial<PromptCacheSettings>)=>updateContext({promptCache:{...contextSettings.promptCache,...patch}});
  const loadCatalog=()=>fetch("/api/ai/models").then(response=>response.json()).then((value:Catalog)=>setCatalog(value));
  useEffect(()=>{const refresh=()=>void loadCatalog().catch(()=>undefined);refresh();window.addEventListener("text-studio-models",refresh);return()=>window.removeEventListener("text-studio-models",refresh)},[]);
  const [thinkingError,setThinkingError]=useState("");
  const updateThinking=async(thinking:string)=>{if(!selectedModel?.connectionId)return;setThinkingError("");try{const response=await fetch(`/api/ai/connections/${selectedModel.connectionId}/models`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({modelId:selectedModel.id,thinking:thinking||null})});if(!response.ok)throw new Error((await response.json()).error||"Could not save thinking setting");await loadCatalog()}catch(cause){setThinkingError(cause instanceof Error?cause.message:"Could not save thinking setting")}};
  const thinking=selectedModel?.thinking,samplers=([["topK","Top-K","Sample only from the K most likely tokens. 0 turns it off."],["minP","Min P","Drop tokens less likely than this fraction of the top token."],["repetitionPenalty","Repetition Penalty","Discourage tokens that already appeared. 1 turns it off."]] as const).filter(([name])=>selectedModel?.capabilities?.[name]?.state==="supported");
  useEffect(()=>{if(tab==="advanced"&&!context&&!contextLoading)onLoadContext("last")},[tab,context,contextLoading,onLoadContext]);
  useEffect(()=>{
    const loadIntegrations=()=>void fetch("/api/settings/integrations").then((response)=>response.json()).then((value:{webSearch?:{configured?:boolean}})=>setWebSearchReady(Boolean(value.webSearch?.configured))).catch(()=>setWebSearchReady(false));
    if(tab==="advanced")loadIntegrations();
    window.addEventListener("text-studio-integrations",loadIntegrations);
    return()=>window.removeEventListener("text-studio-integrations",loadIntegrations);
  },[tab]);
  const openDefaultModel=async()=>{
    setDefaultModelError("");
    try{
      const response=await fetch("/api/settings");
      if(!response.ok)throw new Error("Could not load settings");
      const snapshot=await response.json() as AppSettingsSnapshot;
      setDefaultModelSnapshot(snapshot);
      setDefaultModelDraft(snapshot.settings.defaultModel?`${snapshot.settings.defaultModel.connectionId??"demo"}:${snapshot.settings.defaultModel.modelId}`:"");
      setDefaultModelOpen(true);
    }catch(cause){
      setDefaultModelError(cause instanceof Error?cause.message:"Could not load settings");
      setDefaultModelOpen(true);
    }
  };
  const exportToFile=async()=>{if(exportPending)return;setExportPending(true);setExportError("");try{await onBeforeStoryAction();await downloadStory(story.id)}catch(cause){setExportError(cause instanceof Error?cause.message:"Could not download story")}finally{setExportPending(false)}};
  const exportPlaintext=async()=>{setExportError("");try{await onBeforeStoryAction();await downloadStory(story.id,"text")}catch(cause){setExportError(cause instanceof Error?cause.message:"Could not download story")}};
  const copyToClipboard=async()=>{setExportError("");try{await onBeforeStoryAction();const response=await fetch(`/api/stories/${story.id}/export?format=native`);if(!response.ok)throw new Error("Could not export story");await navigator.clipboard.writeText(await response.text());setCopied(true);setTimeout(()=>setCopied(false),1500)}catch(cause){setExportError(cause instanceof Error?cause.message:"Could not copy story")}};
  const remove=async()=>{await onBeforeStoryAction();const response=await fetch(`/api/stories/${story.id}`,{method:"DELETE",headers:{"content-type":"application/json"}});if(!response.ok)throw new Error((await response.json()).error||"Could not delete story");location.assign("/stories")};
  const startScenario=async()=>{
    if(scenarioPending)return;
    setScenarioPending(true);setScenarioError("");
    try{await onBeforeStoryAction();const response=await fetch(`/api/stories/${story.id}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"start-scenario"})}),value=await response.json() as{id?:string;error?:string};if(!response.ok||!value.id)throw new Error(value.error??"Could not start scenario");location.assign(`/stories/${value.id}`)}
    catch(cause){setScenarioError(cause instanceof Error?cause.message:"Could not start scenario");setScenarioPending(false)}
  };
  const savePrompt=async()=>{
    setPromptSaving(true);setPromptError("");
    try{await onPatch({systemPrompt:promptDraft===defaultPrompt?"":promptDraft});setEditingPrompt(false)}
    catch(cause){setPromptError(cause instanceof Error?cause.message:"Could not save system prompt")}
    finally{setPromptSaving(false)}
  };
  const saveDefaultModel=async()=>{
    if(!defaultModelSnapshot)return;
    const [connectionId,...parts]=defaultModelDraft.split(":"),modelId=parts.join(":");
    const response=await fetch("/api/settings",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:defaultModelSnapshot.revision,settings:{...defaultModelSnapshot.settings,defaultModel:modelId?{connectionId:connectionId==="demo"?null:connectionId,modelId}:null}})});
    if(!response.ok){setDefaultModelError((await response.json()).error||"Could not save default model");return}
    window.dispatchEvent(new Event("text-studio-settings"));
    setDefaultModelOpen(false);
  };
  const ephemeralEntries=contextSettings.ephemeralEntries??[];
  const updateEphemeral=(entries:EphemeralEntry[])=>updateContext({ephemeralEntries:entries});
  const addEphemeral=()=>updateEphemeral([...ephemeralEntries,{id:uuidv4(),text:"",createdAtStep:currentStep,delay:0,duration:1,repeat:false,insertionPosition:-1}]);

  const loreNames=useMemo(()=>new Map((lorebookSession.data?.entries??[]).map((entry)=>[entry.id,entry.name])),[lorebookSession.data]);
  const contextParts=useMemo(()=>{
    const parts: Array<{label:string;tokens:number;kind:string}>=[];
    for(const span of context?.viewer?.spans??[]){
      const label=span.kind==="lore"?loreNames.get(span.id)??"Lore":CONTEXT_PART_LABELS[span.kind]??span.kind;
      const found=parts.find((part)=>part.label===label);
      if(found)found.tokens+=span.tokens;else parts.push({label,tokens:span.tokens,kind:span.kind});
    }
    return parts;
  },[context,loreNames]);
  const contextTotal=contextParts.reduce((sum,part)=>sum+part.tokens,0);
  const contextCapacity=contextTotal+(context?.remainingTokens??0)+(context?.outputReservation??0);

  const mode=story.mode==="text-adventure"?"Text Adventure":"Storyteller";
  return <>
    {!open?<button className="inspector-toggle" aria-label="Open inspector" onClick={()=>onOpenChange(true)}><Settings2 size={16}/><Play size={12} fill="currentColor"/></button>:<aside className="inspector">
      <nav className="inspector-tabs" aria-label="Story controls"><button className="tab-collapse" aria-label="Close inspector" onClick={()=>onOpenChange(false)}><Play fill="currentColor"/></button><button className={tab==="story"?"selected":""} onClick={()=>setTab("story")}>Story</button><button className={tab==="advanced"?"selected":""} onClick={()=>setTab("advanced")}>Advanced</button><button className={tab==="ai"?"selected":""} aria-label="Generation settings" onClick={()=>setTab("ai")}><SlidersVertical/></button></nav>
      {tab==="story"&&<div className="inspector-content">
        <Section title=""><div className={`nai-mode ${story.mode==="text-adventure"?"text-adventure":"storyteller"}`}><span className="nai-mode-icon"><BookOpen/></span><span className="nai-mode-text"><em>Story Mode</em><strong>{mode}</strong></span><button aria-label="Swap story mode" className="nai-mode-swap" onClick={()=>void onPatch({mode:story.mode==="text-adventure"?"storyteller":"text-adventure"}).catch(()=>undefined)}><ArrowLeftRight/></button></div></Section>
        <Section title="AI Model" right={<button className="nai-link" onClick={()=>void openDefaultModel()}>Change Default <ExternalLink/></button>}>
          <select aria-label="AI model" value={`${story.connectionId??"demo"}:${story.modelId||"demo"}`} onChange={event=>{const[connectionId,...parts]=event.target.value.split(":");void onPatch({connectionId:connectionId==="demo"?null:connectionId,modelId:parts.join(":")}).catch(()=>undefined)}}>{(catalog?.providers??[{id:"current",label:"Current",configured:true,models:[{id:story.modelId||"demo",connectionId:story.connectionId??null,label:story.modelId||"demo"}]}]).filter(provider=>provider.models.length).map(provider=><optgroup key={provider.id} label={provider.configured?provider.label:`${provider.label} — not configured`}>{provider.models.map(model=><option key={`${model.connectionId}:${model.id}`} value={`${model.connectionId??"demo"}:${model.id}`}>{model.label}</option>)}</optgroup>)}{catalog&&!selectedModel&&<option value={`${story.connectionId??"demo"}:${story.modelId||"demo"}`} disabled>{story.modelId} (unavailable)</option>}</select>
        </Section>
        <Section title="Genre & Tags" hint="Give the AI some direction with genres and tags."><ChipEditor label="Genre" values={story.genre?[story.genre]:[]} max={1} placeholder="Add genre" onChange={(values)=>void onPatch({genre:values[0]??""}).catch(()=>undefined)}/><ChipEditor label="Tags" values={story.tags??[]} placeholder="Add tag" onChange={(tags)=>void onPatch({tags}).catch(()=>undefined)}/></Section>
        <Section title="Config Preset" right={<button className="nai-link" onClick={()=>setPresetManagerOpen(true)}>Edit Preset <ExternalLink/></button>} hint="Changes the settings of the AI model."><PresetControl variant="compact" presetId={story.presetId??null} model={modelRef} settings={settings} onPatch={onPatch}/></Section>
        <ExpandableField storyId={story.id} label="Memory" hint="The AI will better remember info placed here." value={story.memory??""} patchKey="memory" model={modelRef} onPatch={onPatch}/>
        <ExpandableField storyId={story.id} label="Author's Note" hint="Info placed here will strongly influence AI output." value={story.authors_note??""} patchKey="authorsNote" model={modelRef} onPatch={onPatch}/>
        <StorySummarySection storyId={story.id} storyRevision={story.revision} value={contextSettings.summary} models={(catalog?.providers??[]).filter((provider)=>provider.configured).flatMap((provider)=>provider.models.map((model)=>({value:`${model.connectionId??"demo"}:${model.id}`,label:`${model.label} (${provider.label})`})))} onChange={(summary)=>updateContext({summary})} onOpenLorebook={onOpenLorebook}/>
        <LoreQuickAccess session={lorebookSession} onOpenEntry={onOpenLorebook}/>
        <Section title="Story Options"><button className="nai-btn-outline" onClick={()=>setStatsOpen(true)}>View Story Stats</button></Section>
        <Section title="Export Story">
          <div className="nai-export-row" ref={exportRef}>
            <button className="nai-btn-primary" disabled={exportPending} onClick={()=>void exportToFile()}><Download/> To File</button>
            <button className="nai-btn-primary nai-export-caret" aria-expanded={exportMenuOpen} aria-label="More export options" onClick={()=>setExportMenuOpen(value=>!value)}><ChevronDown/></button>
            {exportMenuOpen&&<div className="nai-export-menu" role="menu">
              <button role="menuitem" onClick={()=>{setExportMenuOpen(false);void exportPlaintext()}}><FileText/> Plaintext</button>
              <button role="menuitem" onClick={()=>{setExportMenuOpen(false);void copyToClipboard()}}><Copy/> {copied?"Copied":"To Clipboard"}</button>
            </div>}
          </div>
          {exportError&&<p className="nai-hint danger" role="alert">{exportError}</p>}
        </Section>
        <div className="nai-delete-block"><span>(cannot be undone)</span><button className="nai-btn-danger" onClick={()=>setDeleteConfirm(true)}>Delete</button></div>
      </div>}
      {tab==="advanced"&&<div className="inspector-content inspector-advanced">
        <Collapsible title="Context" open={contextSectionOpen} onToggle={()=>setContextSectionOpen(value=>!value)} hint="Get a full view of what's sent to the AI.">
          <div className="nai-context-row">
            <div className="nai-context-bar" tabIndex={0} aria-label={contextTotal?`Context allocation, ${contextTotal.toLocaleString()} source tokens`:"Context allocation not measured"}>
              {contextParts.map((part)=><i key={part.label} className={`context-source-${part.kind}`} style={{width:`${contextCapacity?part.tokens/contextCapacity*100:0}%`}}/>)}
              <div className="nai-context-pop" role="tooltip">{contextTotal?<ul>{contextParts.map((part)=><li key={part.label}><span>{part.label}: {part.tokens.toLocaleString()} tokens</span></li>)}<li>Remaining: {(context?.remainingTokens??0).toLocaleString()} tokens</li><li>Output reservation: {(context?.outputReservation??0).toLocaleString()} tokens</li></ul>:<span>{contextLoading?"Loading context…":context?.error??"Refresh to measure the current context."}</span>}</div>
            </div>
            <button className="nai-icon" aria-label="Refresh context" disabled={contextLoading} onClick={()=>onLoadContext("current")}><RefreshCw className={contextLoading?"spinning":undefined}/></button>
          </div>
          <div className="nai-split"><button className="nai-btn-chip" onClick={()=>onOpenContext("last")}>Last Context</button><button className="nai-btn-chip" onClick={()=>onOpenContext("current")}>Current Context</button></div>
          <button className="nai-btn-chip" onClick={()=>{setPromptDraft(story.system_prompt||defaultPrompt);setPromptError("");setEditingPrompt(true)}}>Edit System Prompt</button>
        </Collapsible>
        <Collapsible title="Rewriter" help={"Highlight story text and choose Rewrite to use these. Each level's prompt is sent as the instruction, with the highlighted passage as the message. {{words}} becomes the passage's word count and {{paragraphs}} its paragraph count. Use {{words:50%}} for half the word count, rounded to a whole word; change the percentage to set another word budget. These are instructions to the model, not an enforced cutoff. A fixed rule is always added so the rewrite keeps the passage's paragraph count."} open={rewriterOpen} onToggle={()=>setRewriterOpen(value=>!value)} hint="Actions and prompts for rewriting highlighted text.">
          <RewriterSection actions={rewriteActions(contextSettings)} customized={Boolean(contextSettings.rewriter)} onChange={(actions)=>updateContext({rewriter:actions?{actions}:undefined})}/>
        </Collapsible>
        <Collapsible title="Lorebook Activation" help="Keeping the same lore active from send to send lets the server reuse its cached prompt, so it only processes the new text instead of everything after the first lore change." open={loreActivationOpen} onToggle={()=>setLoreActivationOpen(value=>!value)} hint="How long lorebook entries stay in the context.">
          <SamplerSlider label="Key Search Range" hint="Characters at the end of the story searched for activation keys. Larger ranges keep entries active longer. Per entry uses each entry's own range, usually 1,000." value={contextSettings.loreActivation?.searchRange} capability={{state:"supported",evidence:"user",min:1000,max:20000,step:500}} unsetLabel="Per entry" resetLabel="Use per-entry ranges" unsetHint="Default: per entry" onChange={(searchRange)=>updateContext({loreActivation:{...contextSettings.loreActivation,searchRange}})}/>
          <Slider label="Sticky Sends" hint="After its key leaves the search range, an entry stays active for this many more sends. 0 turns it off." value={contextSettings.loreActivation?.stickySends??DEFAULT_STICKY_SENDS} min={0} max={10} step={1} fallback={DEFAULT_STICKY_SENDS} onChange={(stickySends)=>updateContext({loreActivation:{...contextSettings.loreActivation,stickySends}})}/>
        </Collapsible>
        <Collapsible title="Prompt Cache" help="The server reuses its cached work up to the first change in the prompt, so keeping the prompt start the same means each send only processes the new text. Lore placed before the story stays in a fixed pool that changes only at a rebuild. Lore a key newly activates is put into the story just before the sentence that was last when it activated, and stays there until then. Always-on entries such as the Story Summary keep the text they had at the last rebuild. When the story outgrows the context, a quarter of it is cut from the start at once. A rebuild or cut makes the server process the whole prompt again, so that send takes longer." open={promptCacheOpen} onToggle={()=>setPromptCacheOpen(value=>!value)} hint="Keep the start of the prompt the same so each send only processes new text.">
          <label className="nai-check"><input type="checkbox" checked={promptCache.enabled} onChange={(event)=>updatePromptCache({enabled:event.target.checked})}/><span>Keep the prompt stable<small className="nai-hint">Off places lore by activation on every send, which can change the start of the prompt each time.</small></span></label>
          {promptCache.enabled&&<>
            <Slider label="Rebuild Every" hint="Sends between rebuilds. A rebuild applies always-on edits and lore order changes, moves new lore into the pool, and drops unused lore." value={promptCache.rebuildEvery} min={1} max={50} step={1} fallback={cacheDefaults.rebuildEvery} onChange={(rebuildEvery)=>updatePromptCache({rebuildEvery})}/>
            <Slider label="Drop Unused Lore After" hint="A pooled entry that no key has activated for this many sends leaves the pool at the next rebuild." value={promptCache.evictAfter} min={1} max={100} step={1} fallback={cacheDefaults.evictAfter} onChange={(evictAfter)=>updatePromptCache({evictAfter})}/>
            <Slider label="New Lore Limit" hint="Tokens of newly activated lore that can sit in the story before the next send rebuilds early." value={promptCache.tailTokens} min={0} max={8000} step={250} fallback={cacheDefaults.tailTokens} onChange={(tailTokens)=>updatePromptCache({tailTokens})}/>
            {cacheStatus&&<p className="nai-hint">{cacheStatus.rebuilt?`This send rebuilds: ${cacheStatus.reasons.join(", ")}.`:`Rebuild in ${cacheStatus.sendsUntilRebuild.toLocaleString()} send${cacheStatus.sendsUntilRebuild===1?"":"s"}.`} {cacheStatus.poolEntries.toLocaleString()} pooled {cacheStatus.poolEntries===1?"entry":"entries"}, {cacheStatus.inStoryEntries.toLocaleString()} new in the story ({cacheStatus.inStoryTokens.toLocaleString()} tokens).{cacheStatus.pendingEdits.length?` Waiting for the next rebuild: ${cacheStatus.pendingEdits.join(", ")}.`:""}{cacheStatus.storyCutLines?` The oldest ${cacheStatus.storyCutLines.toLocaleString()} story lines are cut.`:""}</p>}
            <button className="nai-btn-chip" onClick={()=>updatePromptCache({rebuildRequest:promptCache.rebuildRequest+1})}>Rebuild on Next Send</button>
          </>}
        </Collapsible>
        <Collapsible title="Tools" help="Tools the AI can use while writing this story. It calls them with fenced blocks that are removed from the story text." open={toolsOpen} onToggle={()=>setToolsOpen(value=>!value)} hint="Let the AI use these tools in this story.">
          {([["questions","Questions","The AI can end a reply with a question and options to click."],["notes","Private notes","The AI keeps notes between replies that stay out of the story."],["webSearch","Web search","The AI can search the web for facts."],["systemInfo","Date, time & moon","The AI can ask for the current date, time, and moon phase."]] as const).map(([key,label,hint])=>{const disabled=key==="webSearch"&&webSearchReady===false;return <label key={key} className="nai-check" title={hint}><input type="checkbox" disabled={disabled} checked={Boolean(contextSettings.tools?.[key])&&!disabled} onChange={(event)=>updateContext({tools:{questions:false,notes:false,webSearch:false,systemInfo:false,...contextSettings.tools,[key]:event.target.checked}})}/><span>{label}<small className="nai-hint">{disabled?"Add a web search key (Brave, Tavily, or Exa) in Settings → Integrations first.":hint}</small></span></label>})}
          {toolsOn&&<Slider label="Tool Room" hint="Extra tokens the AI can spend on tool blocks, such as a closing question. It never makes the story longer: Output Length still sets how much story text each reply adds." value={contextSettings.tools?.room??DEFAULT_TOOL_ROOM} min={0} max={500} step={10} fallback={DEFAULT_TOOL_ROOM} onChange={(room)=>updateContext({tools:{questions:false,notes:false,webSearch:false,systemInfo:false,...contextSettings.tools,room}})}/>}
          {contextSettings.tools?.notes&&<details className="tool-notes"><summary>Private notes on this branch ({privateNotes.length})</summary><PrivateNoteList notes={privateNotes} onChange={onChangeNote} onAdd={onAddNote}/></details>}
        </Collapsible>
        <Collapsible title="User Scripts" open={scriptsSectionOpen} onToggle={()=>setScriptsSectionOpen(value=>!value)} hint="Extend Text Studio with custom scripts.">
          <button className="nai-btn-chip" onClick={()=>setScriptsOpen(true)}>Edit User Scripts</button>
        </Collapsible>
        <Collapsible title="Ephemeral Context" help="Inserted into context for a limited number of steps, starting after the delay. Step counts generations and inputs on this branch." open={ephemeralOpen} onToggle={()=>setEphemeralOpen(value=>!value)} hint={`Temporary context that expires. Current step: ${currentStep}.`}>
          {ephemeralEntries.length>0&&<div className="ephemeral-editor">{ephemeralEntries.map((entry)=><EphemeralEntryEditor key={entry.id} entry={entry} onChange={(next)=>updateEphemeral(ephemeralEntries.map((item)=>item.id===next.id?next:item))} onRemove={()=>updateEphemeral(ephemeralEntries.filter((item)=>item.id!==entry.id))}/>)}</div>}
          <button className="nai-btn-chip" onClick={addEphemeral}><Plus/> Add Ephemeral Entry</button>
        </Collapsible>
        <Section title="Duplicate and Start as Scenario" hint="Imports current story as scenario with placeholders">
          <button className="nai-btn-chip" disabled={scenarioPending} onClick={()=>void startScenario()}>{scenarioPending?"Creating Scenario…":"Duplicate and Start as Scenario"}</button>
          {scenarioError&&<p className="nai-hint danger" role="alert">{scenarioError}</p>}
        </Section>
      </div>}
      {tab==="ai"&&<div className="inspector-content">
        <Section title="Config Preset" right={<span className="nai-link-row"><button className="nai-link" onClick={()=>presetActions?.openImport()}>Import</button><button className="nai-link" onClick={()=>presetActions?.exportSelected()}>Export</button></span>} hint="Choose from a selection of generation settings."><PresetControl variant="compact" presetId={story.presetId??null} model={modelRef} settings={settings} onPatch={onPatch} onActions={setPresetActions}/></Section>
        <Collapsible title="Generation Options" open={generationOpen} onToggle={()=>setGenerationOpen(value=>!value)}>
          <Slider label="Randomness" hint="The higher the value, the more random the output" value={settings.temperature??1} min={selectedModel?.capabilities?.temperature?.min??0} max={selectedModel?.capabilities?.temperature?.max??2} step={selectedModel?.capabilities?.temperature?.step??.05} fallback={1} disabled={!supports("temperature")} reason={selectedModel?.capabilities?.temperature?.evidence} onChange={(value)=>updateSettings("temperature",value)}/>
          <Slider label="Output Length" hint={toolsOn?"Story text only. Tool blocks have their own Tool Room under Advanced → Tools.":undefined} value={settings.outputLimit??selectedModel?.maxOutputTokens??256} min={1} max={selectedModel?.maxOutputTokens??1024} step={1} fallback={selectedModel?.maxOutputTokens??256} onChange={(value)=>updateSettings("outputLimit",value)}/>
          {thinking&&<label className="nai-field"><span className="nai-field-label">Thinking</span><select aria-label="Thinking" value={selectedModel?.thinkingChoice??""} onChange={(event)=>void updateThinking(event.target.value)}><option value="">Model default{thinking.kind==="effort"&&thinking.defaultEffort?` (${effortLabel(thinking.defaultEffort)})`:""}</option>{thinking.kind==="toggle"?<><option value="on">On</option><option value="off">Off</option></>:<>{thinking.options.map((effort)=><option key={effort} value={effort}>{effortLabel(effort)}</option>)}{thinking.canDisable&&<option value="off">Off</option>}</>}</select><p className="nai-hint">{thinking.kind==="toggle"?"Sets the chat template's enable_thinking switch. Models without one ignore it. ":""}Saved for this model in every story.</p>{thinkingError&&<p className="nai-hint danger" role="alert">{thinkingError}</p>}</label>}
        </Collapsible>
        {samplers.length>0&&<Collapsible title="Sampling" open={showSampling} onToggle={()=>setShowSampling(value=>!value)} hint="Only the samplers this model's provider accepts are shown.">
          {samplers.map(([name,label,hint])=><SamplerSlider key={name} label={label} hint={hint} value={settings[name]} capability={selectedModel!.capabilities![name]} onChange={(value)=>updateSettings(name,value)}/>)}
        </Collapsible>}
      </div>}
    </aside>}
    <StoryStatisticsDialog open={statsOpen} onOpenChange={setStatsOpen} storyId={story.id} onBeforeLoad={onBeforeStoryAction} onMaintainHistory={onMaintainHistory}/>
    <UserScriptsDialog open={scriptsOpen} onOpenChange={setScriptsOpen} storyId={story.id} scripts={contextSettings.userScripts??[]} onSave={(userScripts)=>onPatch({contextSettings:{...contextSettings,userScripts}})} onBeforeRun={onBeforeStoryAction} onApply={onApplyScript}/>
    <Dialog.Root open={editingPrompt} onOpenChange={(next)=>{if(!promptSaving)setEditingPrompt(next)}}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="expanded-text-dialog system-prompt-dialog"><Dialog.Title>Edit System Prompt</Dialog.Title><Dialog.Description>Instructions sent to the AI before your story. Clear it to go back to the default prompt.</Dialog.Description><textarea aria-label="System prompt" value={promptDraft} maxLength={30000} onChange={(event)=>setPromptDraft(event.target.value)} disabled={promptSaving}/>{promptError&&<p className="nai-hint danger" role="alert">{promptError}</p>}<div className="action-dialog-actions"><Dialog.Close className="action-dialog-cancel" disabled={promptSaving}>Cancel</Dialog.Close><button className="action-dialog-confirm" disabled={promptSaving} onClick={()=>void savePrompt()}>{promptSaving?"Saving…":"Save"}</button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={presetManagerOpen} onOpenChange={setPresetManagerOpen}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="action-dialog preset-manager-dialog"><Dialog.Title>Edit Preset</Dialog.Title><Dialog.Description>Manage presets explicitly. Built-in presets cannot be overwritten.</Dialog.Description><PresetControl variant="manager" presetId={story.presetId??null} model={modelRef} settings={settings} onPatch={onPatch}/><div className="action-dialog-actions"><button className="action-dialog-confirm" onClick={()=>setPresetManagerOpen(false)}>Done</button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={defaultModelOpen} onOpenChange={setDefaultModelOpen}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="action-dialog"><Dialog.Title>Change Default Model</Dialog.Title><Dialog.Description>New stories start with this model.</Dialog.Description><select aria-label="Default model" value={defaultModelDraft} onChange={(event)=>setDefaultModelDraft(event.target.value)}><option value="">Use the .env provider default</option>{(catalog?.providers??[]).filter(provider=>provider.models.length).map(provider=><optgroup key={provider.id} label={provider.configured?provider.label:`${provider.label} — not configured`}>{provider.models.map(model=><option key={`${model.connectionId}:${model.id}`} value={`${model.connectionId??"demo"}:${model.id}`}>{model.label}</option>)}</optgroup>)}</select>{defaultModelError&&<p className="action-dialog-error" role="alert">{defaultModelError}</p>}<div className="action-dialog-actions"><button className="action-dialog-cancel" onClick={()=>setDefaultModelOpen(false)}>Cancel</button><button className="action-dialog-confirm" onClick={()=>void saveDefaultModel().catch((cause)=>setDefaultModelError(cause instanceof Error?cause.message:"Could not save default model"))}>Save</button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <ConfirmDialog open={deleteConfirm} onOpenChange={setDeleteConfirm} title="Delete story" description={`Delete ${story.title}? This cannot be undone.`} confirmLabel="Delete" destructive onSubmit={remove}/>
  </>;
}
