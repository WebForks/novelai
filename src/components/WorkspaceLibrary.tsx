"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronLeft, ChevronUp, Clock, Copy, Download, Feather, Folder, Heart, Pencil, Play, Plus, Search, Trash2 } from "lucide-react";
import { ConfirmDialog, TextPromptDialog } from "./ActionDialog";
import { AppSettings } from "./AppSettings";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { SlidersIcon } from "./WorkspaceIcons";
import { useDismiss } from "./useDismiss";
import { useStandalone } from "./useStandalone";
import type { LibrarySession, LibraryShelf, LibraryStory } from "./useStoryLibrary";

export function WorkspaceLibrary({ currentStoryId, session, open, onOpenChange, onOpenTokenizer, onBeforeReload }: {
  currentStoryId: string | null;
  session: LibrarySession;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenTokenizer: () => void;
  onBeforeReload?: () => Promise<void>;
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(Boolean(session.preferences.query));
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDetailsElement>(null);
  useDismiss(menuRef, menuOpen, () => setMenuOpen(false));
  // An installed app has no browser reload button, so the menu offers one. Unsaved text is saved first; if that fails, the
  // leave-page prompt still guards it.
  const standalone = useStandalone();
  const reloadApp = async () => { try { await onBeforeReload?.(); } catch { /* reload anyway; the leave-page prompt covers unsaved text */ } location.reload(); };
  const {
    stories, shelves, visibleStories, loading, error, status, preferences,
    shelfPrompt, setShelfPrompt, deleteTarget, setDeleteTarget, createTarget, setCreateTarget,
    createPending, duplicatePending, downloadPending, importPending, importInputRef,
    reload, requestCreate, requestImport, create, patch, saveShelf, remove, duplicate, download, importFile,
  } = session;
  const { query, setQuery, compact, setCompact, shelvesFirst, setShelvesFirst, sort, setSort, ascending, setAscending, favoritesFirst, setFavoritesFirst } = preferences;

  const storyCard = (story: LibraryStory) => (
    <article key={story.id} className={`mb-story${compact ? " compact" : ""}${story.id === currentStoryId ? " current" : ""}`}>
      <Link className="mb-story-link" href={`/stories/${story.id}`}>
        <span className="mb-story-top"><strong>{story.title || "Untitled"}</strong></span>
        {!compact && <p>{story.preview || "Empty story"}</p>}
      </Link>
      <span className="mb-story-card-tools">
        <details className="mb-story-shelf">
          <summary aria-label={`Move ${story.title || "story"} to shelf`} title="Move to shelf"><Folder size={14} /><span>Shelf</span></summary>
          <label>Move to shelf<select aria-label={`Move ${story.title || "story"} to shelf`} value={story.shelfId ?? ""} onChange={(event) => void patch(story.id, { shelfId: event.target.value || null })}><option value="">No shelf</option>{shelves.map((shelf) => <option key={shelf.id} value={shelf.id}>{shelf.name}</option>)}</select></label>
        </details>
        <button type="button" className="mb-story-favorite" aria-label={`Favorite story: ${story.title || "Untitled"}`} aria-pressed={story.favorite} title={story.favorite ? "Remove favorite" : "Favorite story"} onClick={() => void patch(story.id, { favorite: !story.favorite })}><Heart size={14} fill={story.favorite ? "currentColor" : "none"} /></button>
      </span>
      <footer className="mb-story-meta">
        <em><Clock size={11} /> Last Edited: {formatRelativeTime(story.updated_at)}</em>
        <div className="mb-story-actions">
          <button type="button" aria-label={`Duplicate story: ${story.title || "Untitled"}`} disabled={duplicatePending !== null} onClick={() => void duplicate(story)}><Copy size={14} /></button>
          <button type="button" aria-label={`Download story: ${story.title || "Untitled"}`} disabled={downloadPending !== null} onClick={() => void download(story)}><Download size={14} /></button>
          <button type="button" className="danger" aria-label={`Trash: ${story.title || "Untitled"}`} onClick={() => setDeleteTarget({ type: "story", item: story })}><Trash2 size={14} /></button>
        </div>
      </footer>
    </article>
  );

  const shelfCard = (shelf: LibraryShelf) => (
    <section key={shelf.id} className="mb-shelf-group">
      <div className="mb-shelf"><strong>{shelf.name}</strong><span className="mb-shelf-side"><em>{stories.filter((story) => story.shelfId === shelf.id).length} Stories</em><button aria-label={`Rename ${shelf.name}`} onClick={() => setShelfPrompt({ mode: "rename", shelf })}><Pencil size={12} /></button><button aria-label={`Delete ${shelf.name}`} onClick={() => setDeleteTarget({ type: "shelf", item: shelf })}><Trash2 size={12} /></button></span></div>
      {visibleStories.filter((story) => story.shelfId === shelf.id).map(storyCard)}
    </section>
  );
  const loose = visibleStories.filter((story) => !story.shelfId);

  return <>
    {!open ? <button className="library-toggle" aria-label="Open library" onClick={() => onOpenChange(true)}><Feather size={16} /><Play size={12} fill="currentColor" /></button> : <aside className="workspace-library">
      <header className="mb-header">
        <Link className="workspace-brand" href="/stories" aria-label="Text Studio dashboard"><span>TS</span><strong>Text Studio</strong></Link>
        <span className="mb-header-actions">
          <details ref={menuRef} className="workspace-nav-menu" open={menuOpen} onToggle={(event) => setMenuOpen(event.currentTarget.open)}><summary aria-label="Local navigation">Menu</summary><div onClick={() => setMenuOpen(false)}><Link href="/stories">Dashboard</Link><AppSettings buttonClassName="workspace-menu-action" /><button type="button" onClick={onOpenTokenizer}>Tokenizer</button>{standalone && <button type="button" onClick={() => void reloadApp()}>Reload</button>}</div></details>
          <button aria-label="Close library" onClick={() => onOpenChange(false)}><ChevronLeft size={16} /></button>
        </span>
      </header>
      <div className="mb-section-head"><p>Your Stories</p><span>
        <button aria-label="Sort settings" className={filtersOpen ? "active" : ""} onClick={() => setFiltersOpen((value) => !value)}><SlidersIcon /></button>
        <button aria-label="Search stories" className={searchOpen || query ? "active" : ""} onClick={() => setSearchOpen((value) => !value)}><Search size={15} /></button>
      </span></div>
      {searchOpen && <div className="workspace-search"><Search size={14} /><input autoFocus type="search" aria-label="Search stories" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); setSearchOpen(false); } }} placeholder="Search Stories" /></div>}
      {filtersOpen && <div className="mb-filters">
        <label className="mb-toggle-row"><span>Compact View</span><span className="nai-switch"><input type="checkbox" checked={compact} onChange={(event) => setCompact(event.target.checked)} /><i /></span></label>
        <label className="mb-toggle-row"><span>Favorites First</span><span className="nai-switch"><input type="checkbox" checked={favoritesFirst} onChange={(event)=>setFavoritesFirst(event.target.checked)}/><i/></span></label>
        <div className="mb-chips"><button className={shelvesFirst ? "selected" : ""} onClick={() => setShelvesFirst(true)}>Shelves first</button><button className={!shelvesFirst ? "selected" : ""} onClick={() => setShelvesFirst(false)}>Stories first</button></div>
        <div className="mb-sort-row"><select aria-label="Sort stories" value={sort} onChange={(event) => setSort(event.target.value as "updated_at" | "title")}><option value="updated_at">Most Recent</option><option value="title">Title</option></select><button aria-label="Toggle sort direction" onClick={() => setAscending((value) => !value)}>{ascending ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button></div>
      </div>}
      <div className="mb-story-list">
        {loading && <p className="mb-operation-message">Loading stories…</p>}
        {!loading && !error && visibleStories.length === 0 && <p className="mb-operation-message">{query ? "No stories match this search." : "No stories yet."}</p>}
        {shelvesFirst && shelves.map(shelfCard)}
        {loose.length > 0 && <section className="mb-shelf-group">{loose.map(storyCard)}</section>}
        {!shelvesFirst && shelves.map(shelfCard)}
      </div>
      <footer className="mb-footer">
        {error && <p className="mb-operation-message error" role="alert">{error} <button onClick={() => void reload()}>Retry</button></p>}
        {status && <p className="mb-operation-message" role="status">{status}</p>}
        <div className="mb-new-story"><button onClick={() => requestCreate()}><Plus size={14} /> New Story</button></div>
        <div className="mb-footer-secondary">
          <button className="mb-new-shelf" onClick={() => setShelfPrompt({ mode: "create" })}><Plus size={14} /> New Shelf</button>
          <button type="button" className="mb-import-file" disabled={importPending} onClick={requestImport}>Import File</button>
        </div>
      </footer>
    </aside>}
    <input ref={importInputRef} className="mb-import-input" type="file" accept=".txt,.json,.story,.scenario,text/plain,application/json" onChange={(event) => void importFile(event)} />
    <Dialog.Root open={createTarget !== null} onOpenChange={(next) => { if (!next && !createPending) setCreateTarget(null); }}>
      <Dialog.Portal><Dialog.Overlay className="action-dialog-overlay" /><Dialog.Content className="action-dialog story-mode-dialog"><Dialog.Title>Choose a writing mode</Dialog.Title><Dialog.Description>Start a story in the editor style you want.</Dialog.Description><div className="story-mode-options"><button disabled={createPending} onClick={() => void create("storyteller")}><strong>Storyteller</strong><span>Write prose directly and continue it with AI.</span></button><button disabled={createPending} onClick={() => void create("text-adventure")}><strong>Text Adventure</strong><span>Enter Do and Say commands beneath the story.</span></button></div><Dialog.Close disabled={createPending}>Cancel</Dialog.Close></Dialog.Content></Dialog.Portal>
    </Dialog.Root>
    <TextPromptDialog open={Boolean(shelfPrompt)} onOpenChange={(next) => !next && setShelfPrompt(null)} title={shelfPrompt?.mode === "rename" ? "Rename shelf" : "New shelf"} label="Shelf name" initialValue={shelfPrompt?.mode === "rename" ? shelfPrompt.shelf.name : ""} confirmLabel={shelfPrompt?.mode === "rename" ? "Rename shelf" : "Create shelf"} onSubmit={saveShelf} />
    <ConfirmDialog open={Boolean(deleteTarget)} onOpenChange={(next) => !next && setDeleteTarget(null)} title={deleteTarget?.type === "shelf" ? "Delete shelf" : "Delete story"} description={deleteTarget?.type === "shelf" ? `Delete shelf ${deleteTarget.item.name}? Stories remain.` : `Permanently delete ${deleteTarget?.type === "story" ? deleteTarget.item.title : "story"}? This cannot be undone.`} confirmLabel="Delete" destructive onSubmit={remove} />
  </>;
}
