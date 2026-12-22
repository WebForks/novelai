"use client";

import { v4 as uuidv4 } from "uuid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { History, MessageCircle, MessagesSquare, Square, X } from "lucide-react";
import { continuationPoint, editorExtensions } from "@/lib/editor/schema";
import { StoryInspector } from "./StoryInspector";
import { WorkspaceLibrary } from "./WorkspaceLibrary";
import { LorebookModal, type LorebookInitialDraft } from "./lorebook/LorebookModal";
import { useStorySession } from "./useStorySession";
import { useLorebookSession } from "./lorebook/useLorebookSession";
import { ContextViewer, type ContextViewerData } from "./ContextViewer";
import { BookIcon, RedoIcon, RetryIcon, SendIcon, TitleDieIcon, UndoIcon } from "./WorkspaceIcons";
import { useStoryLibrary } from "./useStoryLibrary";
import { followGeneration, type GenerationEvent } from "@/lib/ai/generation-client";
import { formatAdventureInput, type AdventureMode } from "@/lib/editor/adventure";
import { canonicalProbabilityText, mapProbabilitiesToDocument, type ProbabilitySpan } from "@/lib/editor/token-probabilities";
import { TokenProbabilities, type GenerationProbabilityMetadata } from "./TokenProbabilities";
import type { TokenProbability } from "@/lib/ai/provider";
import { createResponsePresenter, type ResponsePresenter } from "@/lib/editor/response-presentation";
import type { AppSettings } from "@/domain/ai";
import { TokenizerDialog } from "./TokenizerDialog";
import type { UserScriptResult } from "@/lib/editor/user-scripts";
import { useDismiss } from "./useDismiss";
import { branchNoteEntries, notesOf, questionOf, type BranchNote } from "@/lib/tools/calls";
import { NoteToasts, type AddNote, type ChangeNote } from "./PrivateNotes";
import { replyVersions, versionLandings } from "@/lib/editor/alternatives";
import { RewriteDialog } from "./RewriteDialog";
import { SideChat, type ChatDraft } from "./SideChat";
import { rewriteActions } from "@/lib/rewrite/actions";
import { rewriteReplacement } from "@/lib/rewrite/apply";
import { api, ApiError } from "@/lib/client-api";
import { classifyFailure, draftOffer, reconcile, retryDelay, sameDocument, saveDelay, type Reconcile, type SaveFailure } from "@/lib/editor/story-sync";
import { clearDraft, readDraft, writeDraft, type StoryDraft } from "@/lib/editor/draft-store";

const NODE_KIND_LABELS:Record<string,string>={root:"Start","user-edit":"Edit","user-input":"Input",generation:"Generation",retry:"Retry",prompt:"Prompt"};
// The versions menu lists this many of the latest revisions on the current branch; Undo reaches the rest.
const RECENT_REVISIONS=30;
const revisionTime=(timestamp:number)=>{const date=new Date(timestamp);return date.toDateString()===new Date().toDateString()?date.toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"}):date.toLocaleString([],{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})};

type Node = { id: string; parentId: string | null; selectedChildId?: string | null; kind?: string; createdAt: number; generationMetadata?:GenerationProbabilityMetadata|null };
type StoryData = {
  id: string; revision: number; title: string; currentNodeId: string; hasGenerated: boolean;
  mode?: string; connectionId?:string|null; modelId?: string; presetId?: string; memory?: string; authors_note?: string; genre?: string; tags?: string[];
  system_prompt?: string; prefill?: string; ephemeral_context?: string; contextSettings?: Record<string, unknown>; generationSettings?: Record<string, unknown>;
};
type Payload = { story: StoryData; document: Record<string, unknown>; nodes: Node[] };
// Saving as the reader sees it: quietly in the title row while all is well, and in a banner above the controls when it isn't.
type SyncStatus = { kind: "saved" } | { kind: "saving" } | { kind: "updated" } | { kind: "retrying"; offline: boolean } | { kind: "waiting" } | { kind: "error"; message: string };
// Something only the reader can settle: two devices changed the story, it was deleted elsewhere, or this device kept unsaved text.
type SyncIssue = { kind: "conflict" } | { kind: "deleted" } | { kind: "draft"; draft: StoryDraft; older: boolean };
const SYNC_LABELS: Record<SyncStatus["kind"], string> = { saved: "Saved", saving: "Saving…", updated: "Updated", retrying: "Not saved", waiting: "Waiting", error: "Not saved" };
// The time of a save, an edit or a lifecycle event. Only event handlers and timers read it, never a render.
const clock = () => Date.now();
// A random percentage, for the companion's chance of commenting after a reply; also read only from event handlers.
const percentRoll = () => Math.random() * 100;
const syncMessage = (status: SyncStatus) => status.kind === "retrying" ? (status.offline ? "Offline — will save when connected" : "Not saved — retrying") : status.kind === "waiting" ? "Waiting for the reply to finish before saving" : status.kind === "error" ? `Not saved: ${status.message}` : status.kind === "updated" ? "Updated from another device" : SYNC_LABELS[status.kind];

const RAILS_KEY = "ts:sidebars";
// At phone and tablet widths the side panels open over the story; below the wider width the side chat and the inspector take
// turns on the right, so the story keeps room.
const narrowScreen = () => window.matchMedia("(max-width: 1250px)").matches;
const crowdedScreen = () => window.matchMedia("(max-width: 1600px)").matches;

export function StoryEditor({ initial }: { initial: Payload }) {
  const [data, setData] = useState(initial);
  const [notice, setNotice] = useState("Saved");
  const [newNotes, setNewNotes] = useState<BranchNote[]>([]);
  const dismissNewNote = useCallback((note: BranchNote) => setNewNotes((notes) => notes.filter((item) => item !== note)), []);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatDraft, setChatDraft] = useState<ChatDraft | null>(null);
  const [railsLoaded, setRailsLoaded] = useState(false);
  // The reply being shown: one this device asked for, or one written elsewhere it is watching. While the connection is lost it is "reconnecting".
  const [generation,setGeneration]=useState<{requestId:string;partial:string;phase:"streaming"|"reconnecting";watching:boolean}|null>(null);
  const [generationError,setGenerationError]=useState("");
  const [dismissedQuestion,setDismissedQuestion]=useState<string|null>(null);
  const [adventureInput,setAdventureInput]=useState("");
  const [adventureMode,setAdventureMode]=useState<AdventureMode>("DO");
  const [submittingAdventure,setSubmittingAdventure]=useState(false);
  const [lorebookOpen, setLorebookOpen] = useState(false);
  const [lorebookSelectedEntryId, setLorebookSelectedEntryId] = useState<string | null>(null);
  const [lorebookInitialDraft, setLorebookInitialDraft] = useState<LorebookInitialDraft | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [context, setContext] = useState<ContextViewerData | null>(null);
  const [contextMode, setContextMode] = useState<"current" | "last">("current");
  const [contextLoading, setContextLoading] = useState(false);
  const [spellcheck,setSpellcheck]=useState(true);
  const [selectionToolbox,setSelectionToolbox]=useState<{left:number;top:number}|null>(null);
  const [editorProbabilities,setEditorProbabilities]=useState(false);
  const [speechHighlight,setSpeechHighlight]=useState<"off"|"speech"|"narration">("off");
  const [contextMenu,setContextMenu]=useState<{x:number;y:number}|null>(null);
  const [rewrite,setRewrite]=useState<{id:string;from:number;to:number;text:string}|null>(null);
  const [dirty,setDirty]=useState(false);
  const [titleDraft, setTitleDraft] = useState(initial.story.title);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [titleHistory, setTitleHistory] = useState<string[]>([]);
  const [assistError, setAssistError] = useState("");
  const [assistBusy, setAssistBusy] = useState(false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [appSettings,setAppSettings]=useState<AppSettings|null>(null);
  const [comment,setComment]=useState("");
  const [commentOpen,setCommentOpen]=useState(false);
  const [commentBusy,setCommentBusy]=useState(false);
  const [commentError,setCommentError]=useState("");
  const [tokenizerOpen,setTokenizerOpen]=useState(false);
  const [tokenizerText,setTokenizerText]=useState("");
  const [deleteRequest,setDeleteRequest]=useState(0);
  const [probabilitiesOpen,setProbabilitiesOpen]=useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(initial);
  const applyingOrigin = useRef(false);
  // True while a reply streams into the editor; the finished reply is saved by the server, so the client must not save the partial text as a user edit.
  const streaming = useRef(false);
  // While a reply streams the view follows its end, until the reader scrolls away; scrolling back to the bottom resumes it.
  const follow=useRef({active:false,frame:0,scrollTop:-1});
  const {enqueue,flushPendingEdits}=useStorySession();
  const contextAbort = useRef<AbortController | null>(null);
  const contextRequest = useRef(0);
  const presentation=useRef<ResponsePresenter|null>(null);
  const assistAbort=useRef<AbortController|null>(null);
  const settingsSnapshot=useRef<{revision:number;settings:AppSettings}|null>(null);
  const shortcutHandler=useRef<(event:KeyboardEvent)=>void>(()=>{});
  const commentTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const [syncStatus,setSyncStatusState]=useState<SyncStatus>({kind:"saved"});
  const [syncIssue,setSyncIssueState]=useState<SyncIssue|null>(null);
  // Event handlers and timers read these rather than state, which they would see as it was when they were set up.
  const statusRef=useRef<SyncStatus>({kind:"saved"}),issueRef=useRef<SyncIssue|null>(null);
  // When the oldest unsaved edit was made, so a long run of typing still saves within SAVE_MAX_WAIT_MS.
  const dirtySince=useRef<number|null>(null);
  const retryState=useRef<{attempt:number;timer:ReturnType<typeof setTimeout>|null}>({attempt:0,timer:null});
  const draftTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const lastCatchUp=useRef(0);
  // Names this editor's drafts, so its late clears can't delete a newer draft another tab wrote.
  const [tabId]=useState(()=>uuidv4());
  const lifecycle=useRef<(event:Event)=>void>(()=>{});
  const unmountFlush=useRef<()=>void>(()=>{});
  // The reply being followed, for Stop and for the stream loop; refs because a reply outlives the render that started it.
  const reply=useRef<{requestId:string;partial:string}|null>(null);
  const replyAbort=useRef<AbortController|null>(null);
  const generationLock=useRef(false);
  const adventureBusy=useRef(false);
  // Stop pressed before the server had started the reply; it is sent again once the reply starts.
  const stopWanted=useRef<string|null>(null);
  // Woken when it is worth reconnecting at once: the app back on screen, or the network back.
  const wakeListeners=useRef(new Set<()=>void>());
  const screenLock=useRef<WakeLockSentinel|null>(null);

  useEffect(() => { latest.current = data; }, [data]);
  useEffect(() => { if (document.activeElement !== titleInputRef.current) setTitleDraft(data.story.title); }, [data.story.title]);
  useEffect(() => () => { clearTimeout(timer.current??undefined);clearTimeout(commentTimer.current??undefined);presentation.current?.cancel();assistAbort.current?.abort();replyAbort.current?.abort();void screenLock.current?.release().catch(()=>{});unmountFlush.current(); }, []);
  useEffect(() => {
    setTitleDraft(data.story.title);
    setTitleHistory([]);
    setAssistError("");
    setComment("");
    setCommentOpen(false);
    setCommentError("");
    setAssistBusy(false);
    setCommentBusy(false);
    assistAbort.current?.abort();
    if(commentTimer.current){clearTimeout(commentTimer.current);commentTimer.current=null}
    presentation.current?.cancel();
  }, [data.story.id]);
  // Wide screens reopen the rails the reader last left open; narrow screens always start with both closed, since there they overlay the story.
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1250px)");
    const sync = () => {
      if (media.matches) {
        setLibraryOpen(false);
        setInspectorOpen(false);
        setChatOpen(false);
      } else {
        let saved: { library?: unknown; inspector?: unknown } = {};
        try { saved = JSON.parse(localStorage.getItem(RAILS_KEY) ?? "{}") ?? {}; } catch {}
        setLibraryOpen(saved.library !== false);
        setInspectorOpen(saved.inspector !== false);
      }
      setRailsLoaded(true);
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (!railsLoaded || window.matchMedia("(max-width: 1250px)").matches) return;
    try { localStorage.setItem(RAILS_KEY, JSON.stringify({ library: libraryOpen, inspector: inspectorOpen })); } catch {}
  }, [railsLoaded, libraryOpen, inspectorOpen]);
  useEffect(()=>{const load=()=>void fetch("/api/settings").then((response)=>response.json()).then((value)=>{const snapshot=value as {revision:number;settings:AppSettings};settingsSnapshot.current=snapshot;setAppSettings(snapshot.settings);setSpellcheck(snapshot.settings.interface.spellcheck);setSpeechHighlight(snapshot.settings.interface.speechHighlight);setEditorProbabilities(snapshot.settings.ai.editorTokenProbabilities)}).catch(()=>{});load();addEventListener("text-studio-settings",load);return()=>removeEventListener("text-studio-settings",load)},[]);
  // At phone and tablet widths the side panels open over the story, so they count as overlays the back gesture and Escape close.
  const railsOverlay = () => window.matchMedia("(max-width: 1250px)").matches;
  useEffect(()=>{
    const count=Number(Boolean(contextMenu))+Number(mobileToolsOpen)+Number(versionsOpen)+(railsOverlay()?Number(libraryOpen)+Number(inspectorOpen)+Number(chatOpen):0);
    document.documentElement.dataset.overlays=String(count);
    return()=>{delete document.documentElement.dataset.overlays};
  },[contextMenu,mobileToolsOpen,versionsOpen,libraryOpen,inspectorOpen,chatOpen]);
  const setLeftRail = (open: boolean) => {
    setLibraryOpen(open);
    if (open && narrowScreen()) { setInspectorOpen(false); setChatOpen(false); }
  };
  const setRightRail = (open: boolean) => {
    setInspectorOpen(open);
    if (open && narrowScreen()) setLibraryOpen(false);
    if (open && crowdedScreen()) setChatOpen(false);
  };
  const setChat = (open: boolean) => {
    setChatOpen(open);
    if (open && narrowScreen()) setLibraryOpen(false);
    if (open && crowdedScreen()) setInspectorOpen(false);
  };
  useEffect(()=>{
    let start:{x:number;y:number;editor:boolean}|null=null;
    const onStart=(event:TouchEvent)=>{const touch=event.touches[0];if(touch)start={x:touch.clientX,y:touch.clientY,editor:event.target instanceof Element&&Boolean(event.target.closest(".prose-editor"))}};
    const onEnd=(event:TouchEvent)=>{if(!start||start.editor||document.documentElement.dataset.gestureControls!=="true")return;const touch=event.changedTouches[0];if(!touch)return;const dx=touch.clientX-start.x,dy=touch.clientY-start.y;if(Math.abs(dx)>100&&Math.abs(dx)>Math.abs(dy)*1.5)(dx>0?setLeftRail:setRightRail)(true);start=null};
    document.addEventListener("touchstart",onStart,{passive:true});
    document.addEventListener("touchend",onEnd,{passive:true});
    return()=>{document.removeEventListener("touchstart",onStart);document.removeEventListener("touchend",onEnd)};
  },[]);
  useEffect(() => {
    const viewport = window.visualViewport;
    const syncHeight = () => document.documentElement.style.setProperty("--visual-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
    syncHeight();
    viewport?.addEventListener("resize", syncHeight);
    window.addEventListener("resize", syncHeight);
    return () => {
      viewport?.removeEventListener("resize", syncHeight);
      window.removeEventListener("resize", syncHeight);
      document.documentElement.style.removeProperty("--visual-viewport-height");
    };
  }, []);

  const setStatus=(status:SyncStatus)=>{statusRef.current=status;setSyncStatusState(status);if(status.kind!=="saved"&&status.kind!=="saving")setNotice(syncMessage(status));};
  const setIssue=(issue:SyncIssue|null)=>{issueRef.current=issue;setSyncIssueState(issue);};
  const cancelRetry=()=>{const state=retryState.current;if(state.timer)clearTimeout(state.timer);state.timer=null;state.attempt=0;};
  // A save that couldn't reach the server tries again on a backoff (not at all while the phone reports no network), and at once when
  // the connection or the app comes back.
  const scheduleRetry=(delay?:number)=>{const state=retryState.current;if(state.timer)clearTimeout(state.timer);state.timer=null;if(delay===undefined&&navigator.onLine===false)return;state.timer=setTimeout(()=>{state.timer=null;void save().catch(()=>{});},delay??retryDelay(state.attempt++));};
  const retryNow=()=>{const kind=statusRef.current.kind;if(kind!=="retrying"&&kind!=="waiting"&&kind!=="error")return;const state=retryState.current;if(state.timer)clearTimeout(state.timer);state.timer=null;void save().catch(()=>{});};
  const noteSaveFailure=(failure:SaveFailure,cause:unknown)=>{
    if(failure==="offline"){setStatus({kind:"retrying",offline:navigator.onLine===false});scheduleRetry();}
    else if(failure==="busy"){setStatus({kind:"waiting"});scheduleRetry(5000);}
    else if(failure==="missing")setIssue({kind:"deleted"});
    else if(failure==="refused")setStatus({kind:"error",message:cause instanceof Error?cause.message:"Save failed"});
  };
  const save = async (kind:"user-edit"|"user-input"="user-edit") => {
    const activeEditor=editorRef.current;if(!activeEditor)throw new Error("Story editor is not ready");
    if(streaming.current)return latest.current;
    const issue=issueRef.current;
    if(issue&&issue.kind!=="draft")throw new ApiError(issue.kind==="deleted"?"This story was deleted on another device.":"The story changed on another device. Choose Load latest or Keep mine first.",409,"CONFLICT_PENDING");
    if(sameDocument(activeEditor.getJSON(),latest.current.document)){setDirty(false);await flushPendingEdits();const shown=statusRef.current.kind;if(shown==="retrying"||shown==="waiting"||shown==="error"){cancelRetry();setStatus({kind:"saved"});}return latest.current;}
    return enqueue(()=>saveNow(kind));
  };
  // Runs in the save queue and reads the text only when its turn comes, so saves queued behind a slow one merge and a retry sends the newest text.
  const saveNow=async(kind:"user-edit"|"user-input",attempt=0):Promise<Payload>=>{
    const activeEditor=editorRef.current;if(!activeEditor||streaming.current)return latest.current;
    const issue=issueRef.current;if(issue&&issue.kind!=="draft")return latest.current;
    const document=activeEditor.getJSON(),current=latest.current;
    if(sameDocument(document,current.document)){setDirty(false);if(statusRef.current.kind!=="saved"&&statusRef.current.kind!=="updated"){cancelRetry();setStatus({kind:"saved"});}return current;}
    dirtySince.current=null;const readAt=clock();
    setStatus({kind:"saving"});setNotice("Saving…");
    try{
      const {nodeId:_nodeId,...snapshot}=await api(`/api/stories/${current.story.id}/document`,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:current.story.revision,document,kind}),timeoutMs:60_000}) as Payload&{nodeId?:string};
      latest.current=snapshot;setData(snapshot);cancelRetry();
      // Text typed while the request was out is still unsaved; its own timer saves it.
      if(sameDocument(editorRef.current?.getJSON()??document,snapshot.document)){setDirty(false);setStatus({kind:"saved"});setNotice("Saved");void clearDraft(snapshot.story.id,{tabId,upTo:readAt,document:snapshot.document});}
      return snapshot;
    }catch(cause){
      const failure=classifyFailure(cause);
      if(failure==="conflict"&&attempt<2){
        // Only settings, lore or notes may have changed elsewhere; then the text is saved on top as usual. Otherwise the reader chooses.
        const outcome=await reconcileNow();
        if(outcome==="adopt"||outcome==="unchanged")return saveNow(kind,attempt+1);
        if(outcome==="offline")noteSaveFailure("offline",cause);
        throw cause;
      }
      noteSaveFailure(failure,cause);throw cause;
    }
  };

  const handleEditorContextMenu = (_view: unknown, event: Event) => {
    // A long-press on a phone keeps Android's own text selection and copy/paste menu; the selection toolbar's Menu button opens this one.
    if ("pointerType" in event && (event as PointerEvent).pointerType === "touch") return false;
    const mouse = event as MouseEvent;
    const swap = document.documentElement.dataset.swapContextMenu === "true";
    const openCustom = swap ? mouse.ctrlKey : !mouse.ctrlKey;
    if (!openCustom) return false;
    event.preventDefault();
    setContextMenu({
      x: Math.max(5, Math.min(mouse.clientX, window.innerWidth - 220)),
      y: Math.max(5, Math.min(mouse.clientY, window.innerHeight - 260)),
    });
    return true;
  };
  const editor = useEditor({
    extensions: editorExtensions,
    content: initial.document,
    immediatelyRender: false,
    editorProps: { attributes: { class: "prose-editor", "aria-label": "Story editor",spellcheck:String(spellcheck) },handleDOMEvents:{contextmenu:handleEditorContextMenu} },
    onTransaction:({editor:nextEditor,transaction})=>{
      if(applyingOrigin.current||transaction.getMeta("originApplied")||!transaction.docChanged)return;
      const state=latest.current,markKind=state.story.hasGenerated?"user":"prompt",tr=nextEditor.state.tr;
      transaction.mapping.maps.forEach((map,index)=>map.forEach((oldStart,oldEnd,newStart,newEnd)=>{if(newEnd>newStart){const tail=transaction.mapping.slice(index+1),from=tail.map(newStart,1),to=tail.map(newEnd,-1);tr.addMark(from,to,nextEditor.state.schema.marks.origin.create({kind:oldEnd>oldStart&&state.story.hasGenerated?"edited":markKind,sourceNodeId:state.story.currentNodeId}))}}));
      if(tr.docChanged){tr.setMeta("originApplied",true);nextEditor.view.dispatch(tr);}
    },
    onUpdate:({editor:nextEditor})=>{
      if(applyingOrigin.current){applyingOrigin.current=false;return;}
      // While a reply streams the editor is read-only and the finished reply replaces its content, so there is nothing to save.
      if(!nextEditor.isEditable||streaming.current)return;
      const isDirty=!sameDocument(nextEditor.getJSON(),latest.current.document);
      setDirty(isDirty);
      if(!isDirty){
        clearTimeout(timer.current??undefined);timer.current=null;dirtySince.current=null;
        const shown=statusRef.current.kind;if(shown==="retrying"||shown==="waiting"||shown==="error"){cancelRetry();setStatus({kind:"saved"});}
        void clearDraft(latest.current.story.id,{tabId,upTo:clock(),document:latest.current.document});
        return;
      }
      const now=clock();dirtySince.current??=now;
      clearTimeout(timer.current??undefined);
      timer.current=setTimeout(()=>{timer.current=null;void save().catch(()=>{});},saveDelay(now,dirtySince.current));
      scheduleDraft();
    },
    onBlur:()=>{setSelectionToolbox(null);},
    onSelectionUpdate:({editor:nextEditor})=>{
      const selection=nextEditor.state.selection;
      if(selection.empty){setSelectionToolbox(null);return;}
      const start=nextEditor.view.coordsAtPos(selection.from),end=nextEditor.view.coordsAtPos(selection.to);
      setSelectionToolbox({left:Math.max(8,Math.min((start.left+end.right)/2,window.innerWidth-8)),top:Math.max(8,Math.min(start.top,end.top)-48)});
    },
  },[]);
  const editorRef = useRef(editor);
  editorRef.current = editor;
  // Open at the end of the story, where writing continues; scroll again once web fonts settle the layout.
  useEffect(()=>{
    if(!editor)return;let cancelled=false,frame=0;
    const toBottom=()=>{const scroller=editor.view.dom.closest(".editor-scroll");if(!cancelled&&scroller)scroller.scrollTop=scroller.scrollHeight};
    // TipTap mounts the view first and emits "create" a tick later; commands are unusable before then.
    const open=()=>{if(cancelled||editor.isDestroyed)return;editor.commands.setTextSelection(editor.state.doc.content.size);frame=requestAnimationFrame(toBottom);void document.fonts.ready.then(toBottom)};
    if(editor.isInitialized)open();else editor.on("create",open);
    return()=>{cancelled=true;cancelAnimationFrame(frame);editor.off("create",open)};
  },[editor]);
  const editorEmpty = useEditorState({ editor, selector: ({ editor: value }) => value?.isEmpty ?? false });
  const editorDoc = useEditorState({ editor, selector: ({ editor: value }) => value?.state.doc ?? null });
  const controlsRef = useRef<HTMLDivElement>(null);
  useDismiss(controlsRef, versionsOpen || mobileToolsOpen, () => { setVersionsOpen(false); setMobileToolsOpen(false); });

  const generating=generation!==null;
  const scroller=()=>editorRef.current?.view.dom.closest<HTMLElement>(".editor-scroll")??null;
  const followReply=()=>{
    const state=follow.current;if(!state.active||state.frame)return;
    state.frame=requestAnimationFrame(()=>{state.frame=0;const element=scroller();if(!state.active||!element)return;element.scrollTop=element.scrollHeight;state.scrollTop=element.scrollTop});
  };
  useEffect(()=>{
    const element=generating?scroller():null;if(!element)return;
    const state=follow.current;
    const onScroll=()=>{
      const atBottom=element.scrollHeight-element.scrollTop-element.clientHeight<48;
      if(atBottom)state.active=true;else if(Math.abs(element.scrollTop-state.scrollTop)>2)state.active=false;
    };
    element.addEventListener("scroll",onScroll,{passive:true});
    return()=>element.removeEventListener("scroll",onScroll);
  },[generating,editor]);
  useEffect(()=>{
    if(!selectionToolbox)return;
    const element=scroller();if(!element)return;
    const hide=()=>setSelectionToolbox(null);
    element.addEventListener("scroll",hide,{passive:true});
    return()=>element.removeEventListener("scroll",hide);
  },[selectionToolbox]);
  useEffect(()=>{
    // No update event: TipTap's default one would schedule an autosave of the half-streamed reply as a user edit.
    editor?.setEditable(!generating,false);
    editor?.setOptions({editorProps:{attributes:{class:"prose-editor","aria-label":"Story editor",spellcheck:String(spellcheck)},handleDOMEvents:{contextmenu:handleEditorContextMenu}}});
  },[editor,generating,spellcheck]);
  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".editor-context-menu")) setContextMenu(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setContextMenu(null); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [contextMenu]);
  // A long story has over a thousand versions, so walking the branch looks parents up by id instead of scanning the list.
  const nodesById = useMemo(() => new Map(data.nodes.map((node) => [node.id, node])), [data.nodes]);
  // The current branch from the story start, and the versions of its latest reply the versions menu offers: its retries, and the replies
  // sent again after one was deleted.
  const branch = useMemo(() => {
    const path: Node[] = [], seen = new Set<string>();
    for (let node = nodesById.get(data.story.currentNodeId); node && !seen.has(node.id); node = node.parentId ? nodesById.get(node.parentId) : undefined) { seen.add(node.id); path.push(node); }
    return path.reverse();
  }, [nodesById, data.story.currentNodeId]);
  const branchIds = useMemo(() => new Set(branch.map((node) => node.id)), [branch]);
  const alternatives = useMemo(() => replyVersions(data.nodes, branch), [data.nodes, branch]);
  // The version showing now is the latest one on this branch; the others it replaced sit before it on the branch too.
  const activeVersion = branch.findLast((node) => alternatives.includes(node));
  const alternativeIds = alternatives.map((node) => node.id).join(",");
  const [previews, setPreviews] = useState<Record<string, string>>({});
  useEffect(() => {
    const missing = alternativeIds.split(",").filter((nodeId) => nodeId && !(nodeId in previews));
    if (!versionsOpen || !missing.length) return;
    const batch = missing.slice(0, 20);
    const controller = new AbortController();
    void fetch(`/api/stories/${data.story.id}/history?previews=${batch.join(",")}`, { signal: controller.signal }).then((response) => response.json()).then((value: { previews?: Record<string, string> }) => { const found = value.previews; if (found) setPreviews((known) => ({ ...known, ...Object.fromEntries(batch.map((nodeId) => [nodeId, found[nodeId] ?? ""])) })); }).catch(() => {});
    return () => controller.abort();
  }, [versionsOpen, alternativeIds, data.story.id, previews]);
  const landings = useMemo(() => versionsOpen ? versionLandings(alternatives, nodesById) : null, [versionsOpen, alternatives, nodesById]);
  const current = nodesById.get(data.story.currentNodeId);
  // A question ends the model's reply; picking an option is the reader's next move, as typing it would be.
  const question = current && !generation && dismissedQuestion !== current.id ? questionOf(current.generationMetadata) : null;
  const answerQuestion = (answer: string) => { if (!question || !current) return; setDismissedQuestion(current.id); if (data.story.mode === "text-adventure") void submitAdventure(answer); else void generate("generation", { question: question.question, answer }); };
  const privateNotes = branchNoteEntries(data.nodes.map((node) => ({ id: node.id, parentId: node.parentId, metadata: node.generationMetadata })), data.story.currentNodeId);
  useEffect(()=>{
    if (!editor) return;
    editor.view.dispatch(editor.state.tr.setMeta("speechHighlight", speechHighlight));
  },[editor,speechHighlight]);
  const probabilityMetadata=current?.generationMetadata??null;
  const probabilityAlignment=useMemo(()=>{
    if((!editorProbabilities&&!probabilitiesOpen)||!editorDoc)return null;
    const node=data.nodes.find((item)=>item.id===data.story.currentNodeId);
    const records=node?.generationMetadata?.tokenProbabilities;
    if(!node||!records?.length)return null;
    const expected=canonicalProbabilityText(records);
    return expected===null?null:mapProbabilitiesToDocument(records,expected,editorDoc,node.id);
  },[editorProbabilities,probabilitiesOpen,editorDoc,data.nodes,data.story.currentNodeId]);
  const probabilitySpans=probabilityAlignment?.spans??[];
  const probabilityEditable=Boolean(current&&current.id===data.story.currentNodeId&&current.kind==="generation"&&probabilityMetadata?.probabilitiesComplete&&probabilityAlignment?.aligned);
  useEffect(()=>{if(!editor)return;const spans=editorProbabilities&&probabilityMetadata?.probabilitiesComplete&&probabilityAlignment?.aligned?probabilityAlignment.spans.flatMap((span)=>span.from!==null&&span.to!==null?[{from:span.from,to:span.to,logprob:span.record.logprob}]:[]):[];editor.view.dispatch(editor.state.tr.setMeta("tokenProbabilities",spans))},[editor,editorProbabilities,probabilityMetadata,probabilityAlignment]);
  const replaceProbability=async(span:ProbabilitySpan,alternative:NonNullable<TokenProbability["alternatives"]>[number])=>{
    if(streaming.current||generationLock.current||generation)return;
    const activeEditor=editorRef.current,currentNode=latest.current.nodes.find((node)=>node.id===latest.current.story.currentNodeId),records=currentNode?.generationMetadata?.tokenProbabilities??[],expected=records.length?canonicalProbabilityText(records):null,replacement=canonicalProbabilityText([{...alternative}]);
    if(!activeEditor||!currentNode||expected===null||replacement===null||!currentNode.generationMetadata?.probabilitiesComplete)return;
    const aligned=mapProbabilitiesToDocument(records,expected,activeEditor.state.doc,currentNode.id),currentSpan=aligned.spans[span.index];
    if(!aligned.aligned||currentSpan?.from===null||currentSpan?.to===null)return;
    activeEditor.chain().focus().command(({tr})=>{tr.insertText(replacement,currentSpan.from!,currentSpan.to!);return true}).run();
    clearTimeout(timer.current??undefined);timer.current=null;
    try{await save("user-edit");setProbabilitiesOpen(false);}
    catch(cause){showActionError(cause,"Could not save replacement");}
  };
  const currentStep=(()=>{let steps=0,cursor=current;const seen=new Set<string>();while(cursor&&!seen.has(cursor.id)){seen.add(cursor.id);if(cursor.kind==="user-input"||cursor.kind==="generation")steps++;const parentId=cursor.parentId;cursor=parentId?nodesById.get(parentId):undefined}return steps})();
  const applySnapshot = (snapshot: Payload) => {
    latest.current = snapshot;
    setData(snapshot);
    applyingOrigin.current = true;
    try { editorRef.current?.commands.setContent(snapshot.document, { emitUpdate: false }); }
    finally { applyingOrigin.current = false; }
    contextAbort.current?.abort();
    contextRequest.current++;
    setContext(null);
    setContextLoading(false);
    setNotice("Saved");
    setVersionsOpen(false);
    setDirty(false);
    cancelRetry();setStatus({kind:"saved"});
  };
  // Shows another device's newer text without moving the reader: the scroll position and the cursor stay where they were.
  const applyServerCopy=(snapshot:Payload)=>{
    const activeEditor=editorRef.current,element=scroller(),top=element?.scrollTop??0,selection=activeEditor?.state.selection;
    applySnapshot(snapshot);
    if(activeEditor&&selection){const size=activeEditor.state.doc.content.size;try{activeEditor.commands.setTextSelection({from:Math.min(selection.from,size),to:Math.min(selection.to,size)});}catch{/* the new text has no such position */}}
    if(element)requestAnimationFrame(()=>{element.scrollTop=top;});
  };
  // Asks whether the story moved on elsewhere and follows the rules in story-sync. Runs in the save queue (catchUp queues it), so
  // it never overlaps a save; a save that was refused calls it directly from inside its own turn.
  const reconcileNow=async():Promise<Reconcile|"deleted"|"offline"|"skipped">=>{
    const activeEditor=editorRef.current;if(!activeEditor||streaming.current)return "skipped";
    const issue=issueRef.current;if(issue&&issue.kind!=="draft")return "skipped";
    const base=latest.current;
    let value:(Payload|{unchanged:true})&{generation?:{requestId:string}|null};
    try{value=await api(`/api/stories/${base.story.id}?known=${base.story.revision}`,{timeoutMs:20_000});}
    catch(cause){const failure=classifyFailure(cause);if(failure==="missing"){setIssue({kind:"deleted"});return "deleted";}return failure==="offline"?"offline":"skipped";}
    // A reply finishing or a version picked while this was out already brought newer data; this answer is older than that.
    if(latest.current!==base||streaming.current)return "skipped";
    // A reply being written for this story (from another device, or by this one before the app was reloaded) is shown as it comes.
    const running=value.generation?.requestId;if(running)setTimeout(()=>void watchReply(running),0);
    if("unchanged" in value)return "unchanged";
    const document=activeEditor.getJSON(),dirty=!sameDocument(document,base.document),sameText=sameDocument(document,value.document);
    const outcome=reconcile(base.story,value.story,{dirty,sameText});
    if(outcome==="adopt"){latest.current=value;setData(value);if(sameText){setDirty(false);cancelRetry();setStatus({kind:"saved"});void clearDraft(value.story.id,{tabId,upTo:clock()});}}
    else if(outcome==="apply"){
      // Replacing the text mid-composition would cut a word the keyboard is still building; the next check applies it.
      if(activeEditor.view.composing)return "skipped";
      applyServerCopy(value);setStatus({kind:"updated"});setTimeout(()=>{if(statusRef.current.kind==="updated")setStatus({kind:"saved"});},3000);
    }else if(outcome==="conflict"){setIssue({kind:"conflict"});setNotice("The story changed on another device");}
    return outcome;
  };
  const wake=(listener:()=>void)=>{wakeListeners.current.add(listener);return()=>{wakeListeners.current.delete(listener)}};
  const wakeAll=()=>{for(const listener of [...wakeListeners.current])listener()};
  // The screen stays on while a reply is written, so it isn't cut off by the phone going to sleep. The browser drops the lock when
  // the app is hidden; it is taken again on coming back while the reply runs. Refused (battery saver, plain http): nothing happens.
  const holdScreen=async()=>{if(screenLock.current||document.visibilityState!=="visible"||!navigator.wakeLock)return;try{const lock=await navigator.wakeLock.request("screen");if(!reply.current){void lock.release().catch(()=>{});return}screenLock.current=lock;lock.addEventListener("release",()=>{if(screenLock.current===lock)screenLock.current=null})}catch{/* refused */}};
  const releaseScreen=()=>{const lock=screenLock.current;screenLock.current=null;void lock?.release().catch(()=>{})};
  const catchUp=(reason:string)=>{
    const now=clock();if(reason==="focus"&&now-lastCatchUp.current<5000)return Promise.resolve("skipped" as const);lastCatchUp.current=now;
    return enqueue(()=>reconcileNow()).catch(()=>"skipped" as const);
  };
  // The reader's answers when both devices changed the story. Either way nothing is lost: the version not shown stays in Versions.
  const settleConflict=(keep:"mine"|"latest")=>void enqueue(async()=>{
    const base=latest.current,server=await api(`/api/stories/${base.story.id}`,{timeoutMs:20_000}) as Payload;
    setIssue(null);
    // Keep mine saves this device's text on top of the other device's version, which then sits one Undo back.
    if(keep==="mine"){latest.current=server;setData(server);await saveNow("user-edit");}
    else{applyServerCopy(server);void clearDraft(server.story.id);}
  }).catch((cause)=>{if(classifyFailure(cause)==="missing")setIssue({kind:"deleted"});else showActionError(cause,"Could not reach the server");});
  const copyStoryText=()=>{const text=editorRef.current?.getText({blockSeparator:"\n\n"})??"";void navigator.clipboard?.writeText(text).then(()=>setNotice("Story text copied"),()=>setGenerationError("Couldn't copy the text. Select it and copy it instead."));};
  // A visible explanation when the server refused an action or couldn't be reached.
  const showActionError=(cause:unknown,fallback:string)=>{
    const failure=classifyFailure(cause),pending=cause instanceof ApiError&&cause.code==="CONFLICT_PENDING";
    if(failure==="conflict"&&!pending)void catchUp("action");
    setGenerationError(pending&&cause instanceof Error?cause.message:failure==="conflict"?"The story changed on another device. Try again.":failure==="busy"?"Wait for the reply to finish, then try again.":failure==="offline"?"Can't reach the server. Try again once you're connected.":cause instanceof Error?cause.message:fallback);
  };

  // Unsaved text is kept on this device at most once a second, and at once when the app is hidden or the story closed, so it
  // survives the app being killed while the server can't be reached. A pending restore offer keeps its draft until the reader decides.
  const draftOf=(document:Record<string,unknown>):StoryDraft=>({storyId:latest.current.story.id,baseRevision:latest.current.story.revision,baseNodeId:latest.current.story.currentNodeId,document,updatedAt:clock(),tabId});
  const writeDraftNow=()=>{
    if(draftTimer.current){clearTimeout(draftTimer.current);draftTimer.current=null;}
    const activeEditor=editorRef.current;if(!activeEditor||streaming.current||issueRef.current?.kind==="draft")return;
    let document:Record<string,unknown>;try{document=activeEditor.getJSON();}catch{return;}
    if(!sameDocument(document,latest.current.document))void writeDraft(draftOf(document));
  };
  const scheduleDraft=()=>{if(!draftTimer.current)draftTimer.current=setTimeout(()=>{draftTimer.current=null;writeDraftNow();},1000);};
  const offerDraft=async()=>{
    const current=latest.current,draft=await readDraft(current.story.id),offer=draftOffer(draft,{currentNodeId:current.story.currentNodeId,document:current.document});
    if(offer==="discard")void clearDraft(current.story.id);
    else if(draft&&offer!=="none"&&!issueRef.current&&latest.current.story.id===draft.storyId)setIssue({kind:"draft",draft,older:offer==="offer-older"});
  };
  const restoreDraft=()=>{
    const issue=issueRef.current,activeEditor=editorRef.current;if(issue?.kind!=="draft"||!activeEditor)return;
    setIssue(null);applyingOrigin.current=true;
    try{activeEditor.commands.setContent(issue.draft.document,{emitUpdate:false});}finally{applyingOrigin.current=false;}
    // Saved as an edit on top of the version showing now, which stays in Versions if the draft was written on an older one.
    dirtySince.current=clock();void save().catch(()=>{});
  };
  const discardDraft=()=>{const issue=issueRef.current;setIssue(null);if(issue?.kind==="draft")void clearDraft(issue.draft.storyId);};
  // Leaving the story (a library link, the back gesture) clears the save timer, so the text is kept and saved here instead.
  unmountFlush.current=()=>{
    const state=retryState.current;if(state.timer)clearTimeout(state.timer);state.timer=null;
    if(draftTimer.current){clearTimeout(draftTimer.current);draftTimer.current=null;}
    const activeEditor=editorRef.current;if(!activeEditor||streaming.current)return;
    let document:Record<string,unknown>;try{document=activeEditor.getJSON();}catch{return;}
    if(sameDocument(document,latest.current.document))return;
    const issue=issueRef.current,readAt=clock();
    if(issue?.kind!=="draft")void writeDraft(draftOf(document));
    if(issue&&issue.kind!=="draft")return;
    void enqueue(async()=>{const base=latest.current;await api(`/api/stories/${base.story.id}/document`,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:base.story.revision,document,kind:"user-edit"}),timeoutMs:60_000});void clearDraft(base.story.id,{tabId,upTo:readAt,document});}).catch(()=>{});
  };

  const select = async (targetId: string) => {
    if (generation || generationLock.current || streaming.current) return;
    presentation.current?.cancel();
    try {
      if(timer.current){clearTimeout(timer.current);timer.current=null;}
      await save();
      await enqueue(async () => {
        const currentState=latest.current;
        const result=await api(`/api/stories/${currentState.story.id}/history`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:currentState.story.revision,nodeId:targetId})});
        const {nodeId:_nodeId,...snapshot}=result;
        applySnapshot(snapshot);
      });
    } catch (cause) { showActionError(cause,"Could not open that version"); }
  };

  // A reply being written saves onto the current version, so moving away from it then would make the reply fail.
  const undo = () => {
    if (generation || generationLock.current || streaming.current) return;
    const activeEditor = editorRef.current;
    if (activeEditor && !sameDocument(activeEditor.getJSON(), latest.current.document)) {
      void select(latest.current.story.currentNodeId);
      return;
    }
    if (current?.parentId) void select(current.parentId);
  };
  const redo = () => !generation && !generationLock.current && !streaming.current && current?.selectedChildId && void select(current.selectedChildId);

  const patch = async (changes: Record<string, unknown>) => {
    if(timer.current){clearTimeout(timer.current);timer.current=null;}
    await save();
    return enqueue(async()=>{
      for(let attempt=0;;attempt++){
        try{const current=latest.current,story=await api(`/api/stories/${current.story.id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({...changes,expectedRevision:current.story.revision})}),next={...current,story};latest.current=next;setData(next);setNotice("Saved");return;}
        catch(cause){
          // A settings change doesn't depend on the text, so after catching up with a change made elsewhere it is sent once more.
          if(attempt===0&&classifyFailure(cause)==="conflict"){const outcome=await reconcileNow();if(outcome==="adopt"||outcome==="apply"||outcome==="unchanged")continue;}
          setNotice(cause instanceof Error&&cause.message==="REVISION_CONFLICT"?"The story changed on another device":"Save failed");throw cause;
        }
      }
    });
  };

  const runAssist=async(kind:"title"|"comment")=>{
    if(assistBusy||commentBusy)return;
    const controller=new AbortController();assistAbort.current?.abort();assistAbort.current=controller;
    if(kind==="title"){setAssistBusy(true);setAssistError("")}else{setCommentBusy(true);setCommentError("");setCommentOpen(true)}
    try{
      clearTimeout(timer.current??undefined);timer.current=null;await save();await flushPendingEdits();
      const current=latest.current,storyId=current.story.id,response=await fetch(`/api/stories/${storyId}/assist`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:current.story.revision,kind}),signal:controller.signal}),value=await response.json() as {text?:string;error?:string};
      if(!response.ok||!value.text)throw new Error(value.error??`${kind==="title"?"Title":"Companion"} suggestion failed`);
      if(controller.signal.aborted||latest.current.story.id!==storyId)return;
      if(kind==="title"){setTitleHistory((items)=>[value.text!,...items.filter((item)=>item!==value.text)].slice(0,50));setTitleDraft(value.text);await patch({title:value.text})}else{setComment(value.text)}
    }catch(cause){if(controller.signal.aborted)return;if(kind==="title")setAssistError(cause instanceof Error?cause.message:"Title suggestion failed");else setCommentError(cause instanceof Error?cause.message:"Companion suggestion failed")}
    finally{if(!controller.signal.aborted){if(kind==="title")setAssistBusy(false);else setCommentBusy(false)}}
  };

  // Shows one reply as the server writes it, and keeps following it through a lost connection: the reply goes on and is saved on
  // the server, and this attaches to it again. Also shows a reply started elsewhere (start is null then).
  const streamReply=async({requestId,kind,start,watching=false}:{requestId:string;kind:"generation"|"retry";start:((signal:AbortSignal)=>Promise<Response>)|null;watching?:boolean}):Promise<{result:"done"|"failed"}|{result:"busy";requestId:string}>=>{
    const activeEditor=editorRef.current;if(!activeEditor)throw new Error("Story editor is not ready");
    if(reply.current||streaming.current)return{result:"failed"};
    const following=new AbortController();replyAbort.current=following;reply.current={requestId,partial:""};
    let insertion=continuationPoint(activeEditor.state.doc),partial="",appliedLength=0,successful=false,keepPartial=false,presenter:ResponsePresenter|null=null,streamResponses=appSettings?.ai.streamResponses??true,streamDelayMs=appSettings?.ai.streamDelayMs??0;
    setGeneration({requestId,partial:"",phase:"streaming",watching});setNotice(watching?"Showing a reply being written for this story…":kind==="retry"?"Retrying…":"Generating…");streaming.current=true;activeEditor.setEditable(false,false);
    // A retry that ends before writing anything puts the reply it was replacing back, so a later save cannot drop it.
    let showingBase=false;const restoreUnlessWritten=()=>{if(!showingBase||partial)return;showingBase=false;applyingOrigin.current=true;try{activeEditor.commands.setContent(latest.current.document,{emitUpdate:false})}finally{applyingOrigin.current=false}};
    follow.current.active=true;follow.current.scrollTop=-1;followReply();void holdScreen();
    const applyText=(text:string)=>{
      if(!text)return;
      applyingOrigin.current=true;
      try{
        let tr=activeEditor.state.tr;
        insertion=Math.min(insertion,tr.doc.content.size);
        if(!tr.doc.resolve(insertion).parent.inlineContent){tr=tr.insert(insertion,activeEditor.state.schema.nodes.paragraph.create());insertion+=1;}
        const lines=text.split(/\r\n?|\n/);
        for(let index=0;index<lines.length;index++){
          if(index>0){tr=tr.split(insertion);insertion+=2;}
          if(lines[index]){tr=tr.insertText(lines[index],insertion);insertion+=lines[index].length;}
        }
        activeEditor.view.dispatch(tr);
        appliedLength+=text.length;
      }finally{applyingOrigin.current=false;}
      followReply();
    };
    const retainPartial=()=>{if(partial.length>appliedLength)applyText(partial.slice(appliedLength));keepPartial=Boolean(partial);};
    const setPartial=(value:string)=>{partial=value;if(reply.current?.requestId===requestId)reply.current.partial=value;setGeneration((shown)=>shown&&{...shown,partial:value})};
    // A hidden page gets no animation frames, so text still queued for display would wait for the app to come back on screen.
    const settlePresenter=async()=>{
      const queued=presenter;
      if(!queued)return;
      if(document.visibilityState==="hidden"){
        queued.cancel();
        if(presenter===queued)presenter=null;
        if(presentation.current===queued)presentation.current=null;
        return;
      }
      const onHide=()=>{if(document.visibilityState==="hidden")queued.cancel()};
      document.addEventListener("visibilitychange",onHide);
      try{await queued.finish()}
      finally{
        document.removeEventListener("visibilitychange",onHide);
        if(presenter===queued)presenter=null;
        if(presentation.current===queued)presentation.current=null;
      }
    };
    const onEvent=async(event:GenerationEvent)=>{
      if(event.type==="meta"){
        // After a lost connection the server sends the text the reply streams onto and then all of the reply so far, so the editor
        // starts again from that text rather than adding to what it was showing.
        if(event.attached){presenter?.cancel();presenter=null;presentation.current=null;appliedLength=0;setPartial("")}
        // A retry replaces the last reply: show the text before it, so the new reply streams in where the old one was.
        const base=event.baseDocument&&typeof event.baseDocument==="object"?event.baseDocument as Record<string,unknown>:null;
        if(base){applyingOrigin.current=true;try{activeEditor.commands.setContent(base,{emitUpdate:false})}finally{applyingOrigin.current=false}showingBase=true;insertion=continuationPoint(activeEditor.state.doc);followReply()}
        const responseSettings=event.responseSettings&&typeof event.responseSettings==="object"?event.responseSettings as Record<string,unknown>:null;
        streamResponses=typeof responseSettings?.streamResponses==="boolean"?responseSettings.streamResponses:streamResponses;
        streamDelayMs=typeof responseSettings?.streamDelayMs==="number"?responseSettings.streamDelayMs:streamDelayMs;
        if(streamResponses&&!presenter){presenter=createResponsePresenter({delayMs:streamDelayMs,onText:applyText});presentation.current=presenter}
        setGeneration((shown)=>shown&&{...shown,phase:"streaming"});
        // Stop was pressed before the server had started the reply.
        if(stopWanted.current===requestId){stopWanted.current=null;void stop()}
      }else if(event.type==="delta"&&typeof event.text==="string"){
        setPartial(partial+event.text);
        // Text written while this device wasn't watching is shown at once; what follows streams in as usual.
        if(streamResponses){if(event.replay)applyText(event.text);else{if(!presenter){presenter=createResponsePresenter({delayMs:streamDelayMs,onText:applyText});presentation.current=presenter}presenter.push(event.text)}}
      }else if(event.type==="tool"){
        setNotice(event.name==="web-search"?`Searching the web for “${String(event.input??"")}”…`:"Checking the date and time…");
      }else if(event.type==="done"&&event.snapshot&&typeof event.snapshot==="object"){
        await settlePresenter();
        const snapshot=event.snapshot as Payload;latest.current=snapshot;setData(snapshot);applyingOrigin.current=true;activeEditor.commands.setContent(snapshot.document,{emitUpdate:false});applyingOrigin.current=false;followReply();setDirty(false);setNotice("Saved");successful=true;cancelRetry();setStatus({kind:"saved"});
        const added=typeof event.nodeId==="string"&&"metadata" in event?notesOf(event.nodeId,event.metadata):[];if(added.length)setNewNotes((notes)=>[...notes,...added]);
      }else if(event.type==="error"){
        await settlePresenter();
        restoreUnlessWritten();retainPartial();
        const raw=typeof event.message==="string"?event.message:"Generation failed";if(raw==="REVISION_CONFLICT")void catchUp("generate");
        const message=raw==="REVISION_CONFLICT"?"The story changed on another device":raw,visibleMessage=partial?`${message} — partial draft retained`:message;setNotice(visibleMessage);if(event.code!=="STOPPED_EMPTY")setGenerationError(visibleMessage);
      }
    };
    let busy:string|null=null;
    try{
      const outcome=await followGeneration({storyId:latest.current.story.id,requestId,start,onEvent,wake,signal:following.signal,
        onReconnecting:()=>{presenter?.cancel();presenter=null;presentation.current=null;setGeneration((shown)=>shown&&{...shown,phase:"reconnecting"});setNotice("Reconnecting to the reply…")}});
      if(outcome.outcome==="refused"){
        restoreUnlessWritten();
        const code=typeof outcome.event.code==="string"?outcome.event.code:"",other=typeof outcome.event.requestId==="string"?outcome.event.requestId:null;
        if(code==="GENERATION_IN_PROGRESS"&&other&&other!==requestId)busy=other;
        else{if(code==="REVISION_CONFLICT")void catchUp("generate");const message=code==="REVISION_CONFLICT"?"The story changed on another device. Try again.":typeof outcome.event.message==="string"?outcome.event.message:"Generation failed";setNotice(message);setGenerationError(message)}
      }else if(outcome.outcome==="lost"){
        restoreUnlessWritten();retainPartial();
        const message=partial?"The connection was lost and the rest of the reply couldn't be recovered — partial draft retained":"The connection was lost before the reply arrived";setNotice(message);setGenerationError(message);
      }else if(outcome.outcome==="cancelled")restoreUnlessWritten();
    }catch(cause){presentation.current?.cancel();presentation.current=null;restoreUnlessWritten();retainPartial();const message=cause instanceof Error?cause.message:"Generation failed";setNotice(message);setGenerationError(message)}
    finally{releaseScreen();presentation.current=null;streaming.current=false;if(editorRef.current&&!editorRef.current.isDestroyed)editorRef.current.setEditable(true,false);setGeneration(null);if(replyAbort.current===following)replyAbort.current=null;if(reply.current?.requestId===requestId)reply.current=null}
    // Text kept from a reply that couldn't finish is the reader's now: it saves, and stays on the device until it does.
    if(keepPartial){dirtySince.current=clock();void save().catch(()=>{})}
    return busy?{result:"busy",requestId:busy}:{result:successful?"done":"failed"};
  };
  const generate=async(kind:"generation"|"retry"="generation",choice?:{question:string;answer:string})=>{
    if(generationLock.current||generation||reply.current||streaming.current)return;
    generationLock.current=true;setGenerationError("");
    let busyRequestId:string|null=null;
    try{
      try{
        presentation.current?.cancel();presentation.current=null;
        if(commentTimer.current){clearTimeout(commentTimer.current);commentTimer.current=null}
        if(appSettings?.ai.commentMode==="automatic"){setComment("");setCommentError("");setCommentOpen(false)}
        if(!editorRef.current)throw new Error("Story editor is not ready");
        clearTimeout(timer.current??undefined);timer.current=null;
        await save();await flushPendingEdits();
      }catch(cause){const conflict=cause instanceof Error&&cause.message==="REVISION_CONFLICT";if(conflict)void catchUp("generate");const message=conflict?"The story changed on another device. Try again.":cause instanceof Error?cause.message:"Generation failed";setNotice(message);setGenerationError(message);return}
      const state=latest.current,requestId=uuidv4();
      const outcome=await streamReply({requestId,kind,start:(signal)=>fetch(`/api/stories/${state.story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({requestId,expectedRevision:state.story.revision,baseNodeId:state.story.currentNodeId,kind,choice}),signal})});
      // Another reply was already being written for this story, as from another device: show that one instead.
      if(outcome.result==="busy"){busyRequestId=outcome.requestId;return}
      const preference=appSettings?.ai;if(outcome.result==="done"&&preference&&preference.commentMode!=="off"&&preference.commentChance>0&&percentRoll()<preference.commentChance)commentTimer.current=setTimeout(()=>{commentTimer.current=null;void runAssist("comment")},preference.commentDelayMs);
    }finally{generationLock.current=false;}
    if(busyRequestId)void watchReply(busyRequestId);
  };
  // A reply started elsewhere (another device, or this one before the app was reloaded) is shown as it is written. Unsaved text
  // here would be replaced by it, so then the reply is left to finish and the usual conflict check follows.
  const watchReply=async(requestId:string)=>{
    const activeEditor=editorRef.current;if(!activeEditor||generationLock.current||reply.current||streaming.current||!sameDocument(activeEditor.getJSON(),latest.current.document))return;
    generationLock.current=true;
    try{await streamReply({requestId,kind:"generation",start:null,watching:true});}catch{}finally{generationLock.current=false;}
  };
  const stop=async()=>{
    const active=reply.current;if(!active)return;const state=latest.current;presentation.current?.cancel();presentation.current=null;
    try{
      const result=await api(`/api/stories/${state.story.id}/generate`,{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({requestId:active.requestId})}) as {status:string;value?:Payload};
      if(result.value?.story){latest.current=result.value;setData(result.value);applyingOrigin.current=true;editorRef.current?.commands.setContent(result.value.document,{emitUpdate:false});applyingOrigin.current=false;setDirty(false)}
      // The reply has ended on the server, so a stream still reconnecting to it has nothing left to wait for.
      replyAbort.current?.abort();
      setNotice(active.partial?"Stopped — partial output saved":"Stopped");
    }catch(cause){
      // Pressed before the server had started the reply: it is stopped as soon as it starts.
      if(classifyFailure(cause)==="missing"){stopWanted.current=active.requestId;setNotice("Stopping…");return}
      setNotice(cause instanceof Error?cause.message:"Stop failed");
    }
  };
  const submitAdventure=async(source=adventureInput)=>{
    if(generation||generationLock.current||reply.current||streaming.current||adventureBusy.current)return;
    const formatted=formatAdventureInput(source,adventureMode),activeEditor=editorRef.current;
    if(!formatted||!activeEditor)return;
    adventureBusy.current=true;setSubmittingAdventure(true);
    const beforeDoc=activeEditor.getJSON();
    let saved=false;
    try{
      activeEditor.commands.insertContentAt(activeEditor.state.doc.content.size,{type:"adventureAction",attrs:{mode:formatted.mode,open:formatted.open},content:formatted.text?[{type:"text",text:formatted.text}]:[]});
      clearTimeout(timer.current??undefined);timer.current=null;
      await save("user-input");
      if(source===adventureInput)setAdventureInput("");
      saved=true;
    }catch(cause){
      if(!streaming.current){
        applyingOrigin.current=true;
        try{activeEditor.commands.setContent(beforeDoc,{emitUpdate:false});}finally{applyingOrigin.current=false;}
        const stillDirty=!sameDocument(beforeDoc,latest.current.document);
        setDirty(stillDirty);
        if(!stillDirty){cancelRetry();const shown=statusRef.current.kind;if(shown==="retrying"||shown==="waiting"||shown==="error")setStatus({kind:"saved"});}
      }
      showActionError(cause,"Could not send action");
    }finally{
      adventureBusy.current=false;setSubmittingAdventure(false);
    }
    if(saved)await generate();
  };

  const beforeStoryAction = async (storyId: string) => {
    if (storyId !== latest.current.story.id) return;
    const activeEditor = editorRef.current;
    if (!activeEditor) throw new Error("Story editor is not ready");
    if(timer.current){clearTimeout(timer.current);timer.current=null;}
    await save();
    await flushPendingEdits();
  };

  const maintainHistory = async (action: "trim" | "flatten" | "reset-to-prompt" | "compact") => {
    if (generation || generationLock.current || streaming.current) throw new Error("Stop generation before changing story history.");
    await beforeStoryAction(latest.current.story.id);
    return enqueue(async () => {
      const current = latest.current;
      const { compacted, ...snapshot } = await api(`/api/stories/${current.story.id}/history`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision: current.story.revision, action }),
      }) as Payload & { compacted?: { before: number; after: number } };
      presentation.current?.cancel();
      applySnapshot(snapshot);
      return { compacted };
    });
  };

  // Only the history changes, so the editor keeps its text, including a reply still streaming in.
  const changeNotes = async (change: Record<string, unknown>) => {
    if(timer.current){clearTimeout(timer.current);timer.current=null;}
    await save();
    return enqueue(async () => {
      const current = latest.current;
      const snapshot = await api(`/api/stories/${current.story.id}/history`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision: current.story.revision, ...change }),
      }) as Payload;
      const next = { ...latest.current, story: snapshot.story, nodes: snapshot.nodes };
      latest.current = next; setData(next); setNotice("Saved");
    });
  };
  const changeNote: ChangeNote = (note, replacement) => changeNotes(replacement === null ? { deleteNote: note } : { editNote: note, replacement });
  const addNote: AddNote = (text) => changeNotes({ addNote: { text } });

  const applyUserScript = async (result: UserScriptResult, expectedRevision: number) => {
    if (generation || generationLock.current || streaming.current) throw new Error("Stop generation before applying script changes.");
    await beforeStoryAction(latest.current.story.id);
    await enqueue(async () => {
      if (latest.current.story.revision !== expectedRevision) throw new Error("Story changed since this preview. Run the script again.");
      const snapshot = await api(`/api/stories/${latest.current.story.id}/scripts`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision, result }),
      });
      applySnapshot(snapshot);
    });
  };

  const openContext = async (mode: "current" | "last", viewer = true) => {
    const request = ++contextRequest.current;
    contextAbort.current?.abort();
    const controller = new AbortController();
    contextAbort.current = controller;
    setContextMode(mode);
    setContextOpen(viewer);
    setContextLoading(true);
    setContext(null);
    try {
      if (mode === "current") await beforeStoryAction(latest.current.story.id);
      const current = latest.current;
      const response = await fetch(
        `/api/stories/${current.story.id}/context`,
        mode === "current"
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ expectedRevision: current.story.revision, baseNodeId: current.story.currentNodeId, kind: "generation" }),
              signal: controller.signal,
            }
          : { signal: controller.signal },
      );
      const value = await response.json() as ContextViewerData & { context?: ContextViewerData };
      if (request === contextRequest.current) setContext(value.context ?? value);
    } catch (cause) {
      if (controller.signal.aborted || request !== contextRequest.current) return;
      setContext({ error: cause instanceof Error ? cause.message : "Could not load context" });
    } finally {
      if (request === contextRequest.current) setContextLoading(false);
    }
  };

  useEffect(() => () => contextAbort.current?.abort(), [data.story.id]);

  const updateLorebookRevision = ({ revision }: { revision: number }) => {
    const current = latest.current;
    const next = { ...current, story: { ...current.story, revision } };
    latest.current = next;
    setData(next);
  };
  const lorebookSession = useLorebookSession({
    storyId: data.story.id,
    getRevision: () => latest.current.story.revision,
    onRevision: (revision) => updateLorebookRevision({ revision }),
    beforeMutation: () => beforeStoryAction(data.story.id),
    enqueue,
    onConflict: async () => { await catchUp("lorebook"); },
  });
  const librarySession = useStoryLibrary({
    currentStoryId: data.story.id,
    onBeforeStoryAction: beforeStoryAction,
  });
  // A phone hides, freezes and resumes the app, and drops and regains its connection. Hiding keeps unsaved text on the device and
  // saves it; coming back retries a failed save and checks for changes made elsewhere. Wired once; each event runs the current handler.
  lifecycle.current=(event)=>{
    const type=event.type;
    if(type==="visibilitychange"){if(document.visibilityState==="hidden"){writeDraftNow();void save().catch(()=>{});}else{wakeAll();if(reply.current)void holdScreen();retryNow();void catchUp("visible");}}
    else if(type==="pagehide"||type==="freeze"){writeDraftNow();void save().catch(()=>{});}
    else if(type==="pageshow"){wakeAll();if((event as PageTransitionEvent).persisted)void catchUp("pageshow");}
    else if(type==="resume"||type==="online"){wakeAll();retryNow();void catchUp(type);}
    else if(type==="offline"){if(statusRef.current.kind==="retrying")setStatus({kind:"retrying",offline:true});}
    else if(type==="focus"||type==="poll")void catchUp(type);
  };
  useEffect(()=>{
    const handle=(event:Event)=>lifecycle.current(event);
    // Closing with unsaved text keeps it on the device and asks first. A reply streaming in isn't unsaved text: the server saves it.
    const beforeUnload=(event:BeforeUnloadEvent)=>{const active=editorRef.current;if(!active||streaming.current)return;if(!sameDocument(active.getJSON(),latest.current.document)){lifecycle.current(new Event("pagehide"));event.preventDefault();event.returnValue="";}};
    const documentEvents=["visibilitychange","freeze","resume"],windowEvents=["pagehide","pageshow","online","offline","focus"];
    for(const type of documentEvents)document.addEventListener(type,handle);
    for(const type of windowEvents)window.addEventListener(type,handle);
    window.addEventListener("beforeunload",beforeUnload);
    // A tab left open on one device notices the other device's changes within a minute, while it is on screen.
    const poll=setInterval(()=>{if(document.visibilityState==="visible")lifecycle.current(new Event("poll"));},60_000);
    return()=>{for(const type of documentEvents)document.removeEventListener(type,handle);for(const type of windowEvents)window.removeEventListener(type,handle);window.removeEventListener("beforeunload",beforeUnload);clearInterval(poll);};
  },[]);
  // On opening, and on coming back to a story through Back (whose page can be an old copy), check for newer text, then offer any
  // text this device kept but couldn't save.
  useEffect(()=>{if(!editor)return;void enqueue(async()=>{await reconcileNow();await offerDraft();}).catch(()=>{});},[editor]);
  useEffect(()=>{const shortcuts=(event:KeyboardEvent)=>shortcutHandler.current(event);document.addEventListener("keydown",shortcuts);return()=>document.removeEventListener("keydown",shortcuts)},[]);

  const suggestTitle=()=>void runAssist("title");

  const openSelectionLore = (kind: LorebookInitialDraft["kind"]) => {
    const active=editorRef.current,selection=active?.state.selection;
    if(!active||!selection||selection.empty){setNotice("Select story text first");return}
    const text=active.state.doc.textBetween(selection.from,selection.to,"\n");
    setLorebookSelectedEntryId(null);
    setLorebookInitialDraft({requestId:uuidv4(),text,kind});
    setLorebookOpen(true);
    setContextMenu(null);
  };

  // The selected passage is quoted in the side chat, ready for a question about it.
  const askAboutSelection=()=>{
    const active=editorRef.current,selection=active?.state.selection;
    setContextMenu(null);
    if(!active||!selection||selection.empty){setNotice("Select story text first");return}
    setChatDraft({id:uuidv4(),text:active.state.doc.textBetween(selection.from,selection.to,"\n")});
    setChat(true);
  };

  const openRewrite=()=>{
    if(streaming.current||generationLock.current||generation)return;
    const active=editorRef.current,selection=active?.state.selection;
    setContextMenu(null);
    if(!active||!selection||selection.empty){setNotice("Select story text first");return}
    setRewrite({id:uuidv4(),from:selection.from,to:selection.to,text:active.state.doc.textBetween(selection.from,selection.to,"\n")});
  };
  // Returns an error for the dialog to show, or null once the passage is replaced as an ordinary, undoable edit.
  const applyRewrite=(text:string)=>{
    if(streaming.current||generationLock.current||generation)return "Wait for the reply to finish before replacing text.";
    const active=editorRef.current;if(!active||!rewrite)return "The editor is not ready.";
    const {from,to}=rewrite,doc=active.state.doc;
    if(to>doc.content.size||doc.textBetween(from,to,"\n")!==rewrite.text)return "The story changed under the selection. Close this and highlight the passage again.";
    const replacement=rewriteReplacement(doc,from,to,text);if(!replacement)return "The rewrite has no text to insert.";
    active.chain().focus().command(({tr})=>{tr.replace(replacement.from,replacement.to,replacement.slice);tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(replacement.to)),-1));return true}).run();
    setRewrite(null);return null;
  };

  const openTokenizer=()=>{const active=editorRef.current,selection=active?.state.selection;setTokenizerText(active?(selection&&!selection.empty?active.state.doc.textBetween(selection.from,selection.to,"\n"):active.getText({blockSeparator:"\n"})):"");setTokenizerOpen(true)};
  const toggleInterfacePreference=async(key:"editorTokenProbabilities"|"originHighlighting"|"spellcheck")=>{
    const current=settingsSnapshot.current;if(!current)return;
    const section=key==="editorTokenProbabilities"?"ai":"interface",settings={...current.settings,[section]:{...current.settings[section],[key]:!current.settings[section][key as never]}} as AppSettings;
    try{const response=await fetch("/api/settings",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:current.revision,settings})}),value=await response.json();if(!response.ok)throw new Error(value.error??"Settings update failed");settingsSnapshot.current=value;setAppSettings(value.settings);setEditorProbabilities(value.settings.ai.editorTokenProbabilities);setSpellcheck(value.settings.interface.spellcheck);window.dispatchEvent(new CustomEvent("text-studio-settings"))}catch(cause){setNotice(cause instanceof Error?cause.message:"Settings update failed")}
  };
  shortcutHandler.current=(event)=>{
    if(event.isComposing||event.defaultPrevented)return;const target=event.target instanceof Element?event.target:null,inEditor=Boolean(target?.closest(".ProseMirror")),inForm=Boolean(target?.closest("input,textarea,select,button")),inDialog=Boolean(target?.closest('[role="dialog"]')),editable=Boolean(target?.closest('[contenteditable="true"]'));
    if(event.key==="Escape"){if(contextMenu){event.preventDefault();setContextMenu(null)}else if(mobileToolsOpen){event.preventDefault();setMobileToolsOpen(false)}else if(versionsOpen){event.preventDefault();setVersionsOpen(false)}else if(document.querySelector('[role="alertdialog"]')||document.querySelectorAll('[role="dialog"]').length>1)return;else if(tokenizerOpen){event.preventDefault();setTokenizerOpen(false)}else if(probabilitiesOpen){event.preventDefault();setProbabilitiesOpen(false)}else if(lorebookOpen){return}else if(contextOpen){event.preventDefault();setContextOpen(false)}else if(document.querySelector('[role="dialog"]'))return;else if(chatOpen&&(railsOverlay()||target?.closest(".side-chat"))){event.preventDefault();setChatOpen(false)}else if(railsOverlay()&&inspectorOpen){event.preventDefault();setInspectorOpen(false)}else if(railsOverlay()&&libraryOpen){event.preventDefault();setLibraryOpen(false)}else if(generation){event.preventDefault();void stop()}return}
    if(inDialog||inForm||(editable&&!inEditor))return;
    const key=event.key.toLowerCase(),modifier=event.ctrlKey||event.metaKey,run=(action:()=>void)=>{event.preventDefault();action()};
    if(event.repeat&&((modifier&&event.key==="Enter")||(event.altKey&&["s","r"].includes(key))))return;
    if(modifier&&event.altKey&&key==="t")run(()=>setProbabilitiesOpen(true));
    else if(event.altKey&&event.shiftKey&&key==="delete")run(()=>setDeleteRequest((value)=>value+1));
    else if(event.altKey&&event.shiftKey&&key==="y")run(()=>setVersionsOpen(true));
    else if(event.altKey&&event.shiftKey&&key==="e")run(()=>void toggleInterfacePreference("editorTokenProbabilities"));
    else if(modifier&&event.key==="Enter")run(()=>generation?void stop():void generate());
    else if(modifier&&key==="z")run(()=>event.shiftKey?redo():undo());
    else if(modifier&&inEditor&&key==="b")run(()=>{if(!streaming.current&&!generationLock.current&&!generation)editorRef.current?.chain().focus().toggleBold().run()});
    else if(modifier&&inEditor&&key==="i")run(()=>{if(!streaming.current&&!generationLock.current&&!generation)editorRef.current?.chain().focus().toggleItalic().run()});
    else if(modifier&&inEditor&&key==="u")run(()=>{if(!streaming.current&&!generationLock.current&&!generation)editorRef.current?.chain().focus().toggleUnderline().run()});
    else if(modifier&&inEditor&&key==="s")run(()=>{if(!streaming.current&&!generationLock.current&&!generation)editorRef.current?.chain().focus().toggleStrike().run()});
    else if(event.altKey&&key==="q")run(()=>setLeftRail(!libraryOpen));
    else if(event.altKey&&key==="e")run(()=>setRightRail(!inspectorOpen));
    else if(event.altKey&&key==="w")run(()=>{const next=!(libraryOpen&&inspectorOpen);setLibraryOpen(next);setInspectorOpen(next)});
    else if(event.altKey&&key==="f")run(()=>{editorRef.current?.commands.focus()});
    else if(event.altKey&&key==="s")run(()=>generation?void stop():void generate());
    else if(event.altKey&&key==="z")run(undo);
    else if(event.altKey&&key==="y")run(redo);
    else if(event.altKey&&key==="r")run(()=>generation?undefined:void generate("retry"));
    else if(event.altKey&&key==="l")run(()=>{setLorebookInitialDraft(null);setLorebookSelectedEntryId(null);setLorebookOpen(true)});
    else if(event.altKey&&key==="a")run(()=>setChat(!chatOpen));
    else if(event.altKey&&key==="k")run(()=>void openContext("current"));
    else if(event.altKey&&key==="t")run(openTokenizer);
    else if(event.altKey&&key==="h")run(()=>void toggleInterfacePreference("originHighlighting"));
    else if(event.altKey&&key==="c")run(()=>void toggleInterfacePreference("spellcheck"));
    else if(event.altKey&&key==="n")run(()=>librarySession.requestCreate());
    else if(event.altKey&&key==="g"&&data.story.mode==="text-adventure")run(()=>{(document.querySelector('[aria-label="Adventure command"]') as HTMLInputElement|null)?.focus()});
  };
  return (
    <main className="workspace">
      <WorkspaceLibrary currentStoryId={data.story.id} session={librarySession} open={libraryOpen} onOpenChange={setLeftRail} onOpenTokenizer={openTokenizer} onBeforeReload={() => beforeStoryAction(data.story.id)} />
      <section className="editor-pane">
        <div className="editor-column">
          <header className={`story-header${libraryOpen ? "" : " library-collapsed"}${inspectorOpen ? "" : " inspector-collapsed"}`}>
            <div className="story-title-control">
              <input ref={titleInputRef} aria-label="Story title" value={titleDraft} onChange={(event)=>setTitleDraft(event.target.value)} onBlur={() => {
                if (titleDraft === data.story.title) return;
                void patch({ title: titleDraft }).catch((cause) => showActionError(cause, "Could not rename story"));
              }} />
              <button className="title-die" aria-label="Suggest title" title="Suggest title" disabled={assistBusy} onClick={()=>void suggestTitle()}><TitleDieIcon /></button>
              <button className="title-die" aria-label="Writing companion" title="Writing companion" disabled={commentBusy} onClick={()=>void runAssist("comment")}><MessageCircle /></button>
              <button className="title-die" aria-label="Ask about the story" title="Ask about the story (Alt+A)" aria-pressed={chatOpen} onClick={()=>setChat(!chatOpen)}><MessagesSquare /></button>
              {titleHistory.length>0&&<select aria-label="Previous title suggestions" value="" onChange={(event)=>{if(!event.target.value)return;setTitleDraft(event.target.value);void patch({title:event.target.value}).catch((cause)=>showActionError(cause,"Could not rename story"))}}><option value="">Previous title suggestions</option>{titleHistory.map((title)=><option key={title}>{title}</option>)}</select>}
            </div>
            <span className="save-status" data-state={syncIssue&&syncIssue.kind!=="draft"?"error":syncStatus.kind} aria-hidden="true">{syncIssue?.kind==="conflict"?"Changed elsewhere":syncIssue?.kind==="deleted"?"Deleted elsewhere":SYNC_LABELS[syncStatus.kind]}</span>
          </header>
          <div className="editor-scroll">{editorEmpty&&<p className="editor-tip editor-empty-tip" aria-hidden="true">Start writing your story here, then press <kbd>Send</kbd> or <kbd>Ctrl</kbd>+<kbd>Enter</kbd> to continue it with AI.</p>}<EditorContent editor={editor} /></div>
          {commentOpen&&<aside className="writing-companion" aria-label="Writing companion"><header><strong>Writing Companion</strong><div><button disabled={commentBusy} onClick={()=>void runAssist("comment")}>{commentBusy?"Thinking…":"Refresh"}</button><button aria-label="Close writing companion" onClick={()=>setCommentOpen(false)}>×</button></div></header>{commentError?<p role="alert">{commentError}</p>:comment?<p>{comment}</p>:<p className="writing-companion-empty">{commentBusy?"Reading the current story…":"No comment yet."}</p>}</aside>}
        </div>
        <span className="save-state sr-only" aria-live="polite">{notice}</span>
        {assistError&&<p className="title-assist-error" role="alert">{assistError}</p>}
        <footer className="generation-bar">
          <NoteToasts notes={newNotes} onDismiss={dismissNewNote}/>
          {syncIssue?.kind==="conflict"&&<div className="sync-banner" role="alert"><span>This story changed on another device. Load the latest text, or keep yours as the newest version; the other stays in Versions.</span><span className="sync-banner-actions"><button type="button" onClick={()=>settleConflict("latest")}>Load latest</button><button type="button" onClick={()=>settleConflict("mine")}>Keep mine</button></span></div>}
          {syncIssue?.kind==="deleted"&&<div className="sync-banner" role="alert"><span>This story was deleted on another device. Its text is still on this screen.</span><span className="sync-banner-actions"><button type="button" onClick={copyStoryText}>Copy text</button></span></div>}
          {syncIssue?.kind==="draft"&&<div className="sync-banner" role="alert"><span>Unsaved text from this device ({revisionTime(syncIssue.draft.updatedAt)}){syncIssue.older?" was written on an older version. Restoring saves it as the newest version, and the other stays in Versions.":"."}</span><span className="sync-banner-actions"><button type="button" onClick={restoreDraft}>Restore</button><button type="button" onClick={discardDraft}>Discard</button></span></div>}
          {(!syncIssue||syncIssue.kind==="draft")&&(syncStatus.kind==="retrying"||syncStatus.kind==="waiting"||syncStatus.kind==="error")&&<div className="sync-banner" role="status"><span>{syncMessage(syncStatus)}</span>{syncStatus.kind!=="waiting"&&<span className="sync-banner-actions"><button type="button" onClick={retryNow}>Retry now</button></span>}</div>}
          {generation?.phase==="reconnecting"&&<div className="sync-banner" role="status"><span>Reconnecting… The reply is still being written and saved on the server.</span></div>}
          {generation?.watching&&generation.phase==="streaming"&&<div className="sync-banner" role="status"><span>Showing a reply that is being written for this story.</span></div>}
          {generationError&&<p className="generation-error" role="alert"><span>{generationError}</span><button type="button" aria-label="Dismiss error" title="Dismiss" onClick={()=>setGenerationError("")}><X/></button></p>}
          {selectionToolbox&&<div className="selection-toolbox" role="toolbar" aria-label="Selection tools" style={{left:selectionToolbox.left,top:selectionToolbox.top}} onPointerDown={(event)=>event.preventDefault()}>
            {!generating&&<>
              <button aria-label="Bold" onClick={()=>{if(!streaming.current&&!generationLock.current)editor?.chain().focus().toggleBold().run()}}><strong>B</strong></button>
              <button aria-label="Italic" onClick={()=>{if(!streaming.current&&!generationLock.current)editor?.chain().focus().toggleItalic().run()}}><em>I</em></button>
              <button aria-label="Underline" onClick={()=>{if(!streaming.current&&!generationLock.current)editor?.chain().focus().toggleUnderline().run()}}><u>U</u></button>
              <button aria-label="Strike" onClick={()=>{if(!streaming.current&&!generationLock.current)editor?.chain().focus().toggleStrike().run()}}><s>S</s></button>
              <button onClick={openRewrite}>Rewrite</button>
            </>}
            <button aria-label="Selection menu" onClick={(event)=>{const rect=event.currentTarget.getBoundingClientRect();setContextMenu({x:Math.max(5,Math.min(rect.left,window.innerWidth-220)),y:Math.max(5,Math.min(rect.top,window.innerHeight-260))})}}>Menu</button>
          </div>}
          {question&&<div className="tool-question" role="group" aria-label="Question from the AI"><p>{question.question}</p><div className="tool-question-options">{question.options.map((option)=><button key={option} onClick={()=>answerQuestion(option)}>{option}</button>)}</div><button className="tool-question-dismiss" aria-label="Dismiss question" onClick={()=>current&&setDismissedQuestion(current.id)}><X/></button></div>}
          <div className="generation-row">
            <div className="generation-control-group" ref={controlsRef}>
              {data.story.mode==="text-adventure"&&<div className="adventure-input"><div role="group" aria-label="Adventure command mode"><button disabled={generating||submittingAdventure} className={adventureMode==="DO"?"selected":""} onClick={()=>setAdventureMode("DO")}>Do</button><button disabled={generating||submittingAdventure} className={adventureMode==="SAY"?"selected":""} onClick={()=>setAdventureMode("SAY")}>Say</button></div><input aria-label="Adventure command" disabled={generating||submittingAdventure} value={adventureInput} onChange={(event)=>setAdventureInput(event.target.value)} onKeyDown={(event)=>{if(event.key==="Enter"){event.preventDefault();void submitAdventure();}}} placeholder={adventureMode==="DO"?"What do you do?":"What do you say?"}/></div>}
              <div className="generation-main-controls">
                <button className="generation-lorebook" aria-label="Lorebook" title="Lorebook" onClick={() => {setLorebookInitialDraft(null);setLorebookSelectedEntryId(null);setLorebookOpen(true)}}><BookIcon /><span>Lorebook</span></button>
                <div className="generation-history">
                  <button aria-label="Undo branch" title="Undo branch" disabled={generating||(!current?.parentId&&!dirty)} onClick={undo}><UndoIcon /><span className="sr-only">Undo</span></button>
                  <button aria-label="Redo branch" title="Redo branch" disabled={generating||!current?.selectedChildId} onClick={redo}><RedoIcon /><span className="sr-only">Redo</span></button>
                  <button aria-label="Generation versions" title="Generation versions" aria-expanded={versionsOpen} onClick={() => setVersionsOpen((value) => !value)}><History /><span>{alternatives.length}</span><span className="sr-only"> versions</span></button>
                  <button aria-label="Retry generation" title="Retry generation" disabled={generation!==null||current?.kind!=="generation"} onClick={()=>void generate("retry")}><RetryIcon /><span className="sr-only">Retry</span></button>
                  <button className="mobile-tools-trigger" aria-label="More tools" onClick={()=>setMobileToolsOpen((value)=>!value)}>•••</button>
                </div>
                {mobileToolsOpen&&<div className="mobile-tools-menu"><button onClick={()=>{setLorebookInitialDraft(null);setLorebookSelectedEntryId(null);setLorebookOpen(true);setMobileToolsOpen(false)}}><BookIcon /> Lorebook</button><button onClick={()=>{setRightRail(true);setMobileToolsOpen(false)}}>Story settings</button><button onClick={()=>{setChat(true);setMobileToolsOpen(false)}}>Ask about the story</button><button onClick={()=>{void openContext("current");setMobileToolsOpen(false)}}>Context</button><button onClick={()=>{openTokenizer();setMobileToolsOpen(false)}}>Tokenizer</button></div>}
              </div>
              {versionsOpen && <div className="versions" role="dialog" aria-label="Revisions">
                {alternatives.length>0&&<section aria-label="Alternatives"><h3>Alternatives</h3>{alternatives.map((node,index)=>{const active=node===activeVersion,landing=landings?.get(node.id)??node;return <button key={node.id} className={`versions-alternative${active?" selected":""}`} aria-current={active?"true":undefined} disabled={generating} onClick={()=>{if(active||landing.id===current?.id)setVersionsOpen(false);else void select(landing.id)}}><span className="versions-heading"><span>Version {index+1}{active?" · current":""}</span><time>{revisionTime(node.createdAt)}</time></span><span className="versions-preview">{node.id in previews?previews[node.id]||"No story text":"Loading…"}</span></button>})}</section>}
                {/* Every edit is a revision, so this list is long; it stays folded unless there are no replies to show above it. */}
                <details className="versions-revisions" open={alternatives.length===0}><summary>Every edit on this branch</summary><section aria-label="Recent revisions">{branch.slice(-RECENT_REVISIONS).reverse().map((node)=><button key={node.id} className={node.id===current?.id?"selected":""} aria-current={node.id===current?.id?"true":undefined} disabled={generating} onClick={()=>{if(node.id===current?.id)setVersionsOpen(false);else void select(node.id)}}><span>{NODE_KIND_LABELS[node.kind??""]??node.kind??"Revision"}</span><time>{revisionTime(node.createdAt)}</time></button>)}{branch.length>RECENT_REVISIONS&&<p className="versions-more">{(branch.length-RECENT_REVISIONS).toLocaleString()} earlier revisions — use Undo to step back further.</p>}</section></details>
              </div>}
            </div>
            <button className="send" aria-label={generation?"Stop generation":"Generate"} onClick={()=>generation?void stop():void generate()}>{generation?<><Square /> Stop</>:<>Send <SendIcon /></>}</button>
          </div>
        </footer>
      </section>
      <SideChat key={data.story.id} storyId={data.story.id} open={chatOpen} onOpenChange={setChat} onBeforeAsk={()=>beforeStoryAction(data.story.id)} wake={wake} draft={chatDraft} inspectorOpen={inspectorOpen} />
      <StoryInspector privateNotes={privateNotes} onChangeNote={changeNote} onAddNote={addNote} story={data.story} onPatch={patch} open={inspectorOpen} onOpenChange={setRightRail} onOpenLorebook={(entryId) => {setLorebookInitialDraft(null);setLorebookSelectedEntryId(entryId??null);setLorebookOpen(true)}} onBeforeStoryAction={() => beforeStoryAction(data.story.id)} onMaintainHistory={maintainHistory} onApplyScript={applyUserScript} onOpenContext={(mode) => void openContext(mode)} onLoadContext={(mode) => void openContext(mode, false)} context={context} contextLoading={contextLoading} lorebookSession={lorebookSession} deleteRequest={deleteRequest} currentStep={currentStep} />
      <LorebookModal open={lorebookOpen} story={data.story} session={lorebookSession} selectedEntryId={lorebookSelectedEntryId} initialDraft={lorebookInitialDraft} onClose={() => setLorebookOpen(false)} />
      <TokenizerDialog open={tokenizerOpen} onOpenChange={setTokenizerOpen} initialText={tokenizerText} model={{connectionId:data.story.connectionId??null,modelId:data.story.modelId??"demo"}}/>
      <ContextViewer open={contextOpen} onOpenChange={setContextOpen} context={context} loading={contextLoading} selectedMode={contextMode} onLoad={(mode) => void openContext(mode)} />
      <TokenProbabilities open={probabilitiesOpen} onOpenChange={setProbabilitiesOpen} metadata={probabilityMetadata} spans={probabilitySpans} canReplace={probabilityEditable} onReplace={replaceProbability}/>
      {rewrite&&<RewriteDialog key={rewrite.id} storyId={data.story.id} text={rewrite.text} actions={rewriteActions(data.story.contextSettings)} onApply={applyRewrite} onClose={()=>setRewrite(null)}/>}
      {contextMenu&&<div className="editor-context-menu" role="menu" style={{left:contextMenu.x,top:contextMenu.y}}><button onClick={()=>openSelectionLore("entry")}>Add to Lorebook</button><button onClick={()=>openSelectionLore("generation")}>Generate Lore</button><button onClick={askAboutSelection}>Ask in side chat</button></div>}
    </main>
  );
}
