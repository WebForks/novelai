"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, Plus, Upload } from "lucide-react";
import { WorkspaceLibrary } from "./WorkspaceLibrary";
import { useStoryLibrary } from "./useStoryLibrary";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { TokenizerDialog } from "./TokenizerDialog";
import type { ModelRef } from "@/domain/ai";

export function StoryLibrary() {
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [tokenizerOpen,setTokenizerOpen]=useState(false);
  const [defaultModel,setDefaultModel]=useState<ModelRef>({connectionId:null,modelId:"demo"});
  useEffect(()=>{
    const media=window.matchMedia("(max-width: 1250px)");
    const sync=()=>setLibraryOpen(!media.matches);
    sync();
    media.addEventListener("change",sync);
    return()=>media.removeEventListener("change",sync);
  },[]);
  useEffect(()=>{
    const narrow=window.matchMedia("(max-width: 1250px)").matches;
    document.documentElement.dataset.overlays=String(narrow&&libraryOpen?1:0);
    return()=>{delete document.documentElement.dataset.overlays};
  },[libraryOpen]);
  useEffect(()=>{
    if(!libraryOpen)return;
    const onKey=(event:KeyboardEvent)=>{if(event.key==="Escape"&&window.matchMedia("(max-width: 1250px)").matches&&!document.querySelector('[role="dialog"], [role="alertdialog"]')){event.preventDefault();setLibraryOpen(false)}};
    document.addEventListener("keydown",onKey);
    return()=>document.removeEventListener("keydown",onKey);
  },[libraryOpen]);
  useEffect(()=>{void fetch("/api/settings").then((response)=>response.json()).then((value)=>setDefaultModel(value.settings.defaultModel??{connectionId:null,modelId:"demo"})).catch(()=>{});const open=()=>setTokenizerOpen(true);document.addEventListener("text-studio-open-tokenizer",open);return()=>document.removeEventListener("text-studio-open-tokenizer",open)},[]);
  const session = useStoryLibrary({ currentStoryId: null, onBeforeStoryAction: async () => undefined });
  // The "New story" shortcut on the app icon opens the library with the story-mode picker showing.
  useEffect(() => { if (!new URLSearchParams(location.search).has("new")) return; session.requestCreate(); history.replaceState(history.state, "", "/stories"); }, []);
  const recent = session.visibleStories.slice(0, 12);

  return <>
    <main className="workspace dashboard-workspace">
      <WorkspaceLibrary
        currentStoryId={null}
        session={session}
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
        onOpenTokenizer={() => setTokenizerOpen(true)}
      />
      <section className="dashboard-pane">
        <div className="dashboard-content">
          <div className="dashboard-heading">
            <div><p>{session.stories.length ? `${session.stories.length} ${session.stories.length === 1 ? "story" : "stories"}` : "Writing"}</p><h1>Continue a Story</h1></div>
            <div className="dashboard-actions">
              <button className="dashboard-secondary-action" onClick={session.requestImport}><Upload size={15} /> Import File</button>
              <button className="dashboard-primary-action" onClick={() => session.requestCreate()}><Plus size={15} /> New Story</button>
            </div>
          </div>
          {session.error && <section className="library-error" role="alert"><span>{session.error}</span><button onClick={() => void session.reload()}>Retry</button></section>}
          {session.loading ? <div className="dashboard-story-grid" aria-label="Loading stories"><div className="library-loading-card" /><div className="library-loading-card" /></div> : recent.length ? (
            <div className="dashboard-story-grid">
              {recent.map((story) => <article className="dashboard-story-card" key={story.id}><Link href={`/stories/${story.id}`}><strong>{story.title || "Untitled"}</strong><p>{story.preview || "Empty story"}</p><span>{story.mode === "text-adventure" ? "Text Adventure · " : ""}Last Edited: {formatRelativeTime(story.updated_at)}</span><ChevronRight aria-hidden="true" /></Link></article>)}
            </div>
          ) : <section className="library-empty"><strong>{session.preferences.query ? "No matching stories" : "No stories yet"}</strong><span>{session.preferences.query ? "Clear or change the search in the library." : "Start with Storyteller or Text Adventure."}</span><button className="dashboard-primary-action" onClick={() => session.requestCreate()}><Plus size={15} /> New Story</button></section>}
        </div>
      </section>
    </main>
    <TokenizerDialog open={tokenizerOpen} onOpenChange={setTokenizerOpen} initialText="" model={defaultModel}/>
  </>;
}
