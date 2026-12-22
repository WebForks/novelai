"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type Modifiers } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode } from "react";
import { BookOpen, Copy, Download, Filter, Plus, Search, SquareCheck, Trash2, Upload, X } from "lucide-react";
import { LORE_ENTRY_TEXT_LIMIT, loreEntrySchema, type LoreCategory, type LoreCategoryInput, type LoreEntry, type LoreEntryInput, type LorebookData } from "@/domain/models";
import { buildLorebookV6, lorebookFilename } from "@/lib/lorebook/export";
import { CategoryEditor } from "./CategoryEditor";
import { EntryEditor } from "./EntryEditor";
import type { LorebookSession } from "./useLorebookSession";
import { ConfirmDialog } from "../ActionDialog";
import { GeneratorPanel } from "./Generator";

type Sort = "manual" | "recent" | "alpha" | "created";
type Story = { id: string; title?: string; connectionId?:string|null; modelId?:string };
export type LorebookInitialDraft = { requestId: string; text: string; kind: "entry" | "generation" };
type LorebookModalProps = { open: boolean; story: Story; session: LorebookSession; selectedEntryId?: string | null; initialDraft?: LorebookInitialDraft | null; onClose: () => void };
type DragMeta = { type: "category"; itemId: string } | { type: "entry"; itemId: string; categoryId: string | null };

const categoryDragId = (id: string) => `category:${id}`;
const entryDragId = (id: string) => `entry:${id}`;
const restrictToVerticalAxis: Modifiers = [({ transform }) => ({ ...transform, x: 0 })];

const emptyEntry = (categoryId: string | null): LoreEntryInput => ({ name: "New Lorebook Entry", categoryId, text: "", keys: [], enabled: true, hidden: false, alwaysOn: false, cascadeActivation: false, searchRange: 1_000, placement: null, conditions: [], phraseBiasGroups: [] });
const emptyCategory: LoreCategoryInput = { name: "New Category", entryHeader: "", enabled: true, collapsed: false, useCategoryDefaults: false, createSubcontext: false, defaultPlacement: null, subcontextPlacement: null, categoryBiasGroups: [] };

function entryInput(entry: LoreEntry): LoreEntryInput {
  const { id, position, createdAt, updatedAt, ...input } = entry;
  return input;
}
function sorted<T extends { name: string; position: number; updatedAt: number; createdAt: number }>(values: T[], sort: Sort): T[] {
  return [...values].sort((left, right) => sort === "recent" ? right.updatedAt - left.updatedAt : sort === "alpha" ? left.name.localeCompare(right.name) : sort === "created" ? right.createdAt - left.createdAt : left.position - right.position);
}

export function LorebookModal({ open, story, session, selectedEntryId, initialDraft, onClose }: LorebookModalProps) {
  const { data, loading, error, busy, load, mutate } = session;
  const [localError, setLocalError] = useState("");
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [entryDeleteId, setEntryDeleteId] = useState<string | null>(null);
  const [categoryDeleteId, setCategoryDeleteId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedItems,setSelectedItems]=useState<Set<string>>(()=>new Set());
  const [multiSelect, setMultiSelect] = useState(false);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("manual");
  const [listTool, setListTool] = useState<"none" | "search" | "sort">("none");
  const [docked, setDocked] = useState(false);
  const [draftMode, setDraftMode] = useState<"entry"|"generation"|null>(null);
  const [draftEntry, setDraftEntry] = useState<LoreEntryInput>(()=>({...emptyEntry(null),name:"Selected Text"}));
  const appliedDraft = useRef<string | null>(null);
  const appliedSelection = useRef<string | null>(null);
  const flushEditorRef = useRef<(() => void) | null>(null);
  const dataRef = useRef<LorebookData | null>(data);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  // Reload on every open: background summaries rewrite the Story Summary entry without a revision change.
  useEffect(() => {
    if (open) void load().catch(() => undefined);
  }, [load, open]);
  useEffect(() => {
    if (!open || !data || !selectedEntryId || appliedSelection.current === selectedEntryId) return;
    appliedSelection.current = selectedEntryId;
    if (data.entries.some((entry) => entry.id === selectedEntryId)) {
      setSelected(selectedEntryId);
      setLocalError("");
    } else {
      setSelected(null);
      setLocalError("The selected lorebook entry is no longer available.");
    }
  }, [data, open, selectedEntryId]);
  useEffect(() => {
    if (!open || !initialDraft || appliedDraft.current === initialDraft.requestId) return;
    appliedDraft.current = initialDraft.requestId;
    setSelected(null);
    if (initialDraft.text.length > LORE_ENTRY_TEXT_LIMIT) {
      setDraftMode(null);
      setLocalError(`Selected text exceeds the ${LORE_ENTRY_TEXT_LIMIT.toLocaleString("en-US")} character lorebook entry limit.`);
      return;
    }
    setLocalError("");
    setDraftEntry({...emptyEntry(null),name:"Selected Text",text:initialDraft.text,keys:[]});
    setDraftMode(initialDraft.kind);
  }, [initialDraft, open]);
  useEffect(() => {
    if (open) return;
    appliedSelection.current = null;
    setMultiSelect(false);
    setSelectedItems(new Set());
    setListTool("none");
    setLocalError("");
    setDraftMode(null);
  }, [open]);

  const requestClose = () => {
    if (busy) return;
    flushEditorRef.current?.();
    onClose();
  };
  const selectItem = (id: string | null) => {
    if (id !== selected) flushEditorRef.current?.();
    setSelected(id);
  };

  const entries = useMemo(() => data ? sorted(data.entries, sort).filter((entry) => `${entry.name} ${entry.keys.join(" ")} ${data.categories.find((category) => category.id === entry.categoryId)?.name ?? ""} ${entry.hidden?"":entry.text}`.toLowerCase().includes(search.toLowerCase())) : [], [data, search, sort]);
  const categories = useMemo(() => data ? sorted(data.categories, sort).filter((category) => !search || category.name.toLowerCase().includes(search.toLowerCase()) || entries.some((entry) => entry.categoryId === category.id)) : [], [data, entries, search, sort]);
  const selectedEntry = data?.entries.find((entry) => entry.id === selected);
  const selectedCategory = data?.categories.find((category) => category.id === selected);
  const toggleSelected=(id:string)=>setSelectedItems((current)=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next});

  const createEntry = async (categoryId: string | null) => {
    const previous = new Set(dataRef.current?.entries.map((entry) => entry.id));
    const next = await mutate("POST", { entry: emptyEntry(categoryId) });
    setSelected(next.entries.find((entry) => !previous.has(entry.id))?.id ?? null);
  };
  const createCategory = async () => {
    const previous = new Set(dataRef.current?.categories.map((category) => category.id));
    const next = await mutate("POST", { category: emptyCategory });
    setSelected(next.categories.find((category) => !previous.has(category.id))?.id ?? null);
  };
  const createDraftEntry = async () => {
    const entry=loreEntrySchema.parse(draftEntry);
    const previous=new Set(dataRef.current?.entries.map((item)=>item.id));
    const next=await mutate("POST",{entry});
    setDraftMode(null);
    setSelected(next.entries.find((item)=>!previous.has(item.id))?.id??null);
  };
  const duplicateEntry = async (entry:LoreEntry) => {
    const previous=new Set(dataRef.current?.entries.map((item)=>item.id));
    const next=await mutate("POST",{entry:{...entryInput(entry),name:`${entry.name} Copy`}});
    setSelected(next.entries.find((item)=>!previous.has(item.id))?.id??null);
  };
  const deleteEntry = async (entryId:string) => {
    await mutate("DELETE",{ids:[entryId],deleteContainingEntries:false});
    if(selected===entryId)setSelected(null);
    setEntryDeleteId(null);
  };
  const deleteCategory = async (categoryId:string,deleteContainingEntries:boolean) => {
    await mutate("DELETE",{ids:[categoryId],deleteContainingEntries});
    if(selected===categoryId)setSelected(null);
    setCategoryDeleteId(null);
  };
  const toggleCategory = async (categoryId: string): Promise<void> => {
    await mutate("PATCH", (current) => {
      const category = current.categories.find((candidate) => candidate.id === categoryId);
      if (!category) throw new Error("Lorebook category not found");
      const { id, position, createdAt, updatedAt, ...input } = category;
      return { categoryId, category: { ...input, collapsed: !input.collapsed } };
    });
  };
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id || sort !== "manual" || search || multiSelect || busy) return;
    const current = dataRef.current;
    const activeMeta = active.data.current as DragMeta | undefined;
    const overMeta = over.data.current as DragMeta | undefined;
    if (!current || !activeMeta || !overMeta || activeMeta.type !== overMeta.type) return;
    const orderedCategories = sorted(current.categories, "manual");
    const orderedEntries = sorted(current.entries, "manual");
    if (activeMeta.type === "category" && overMeta.type === "category") {
      const from = orderedCategories.findIndex((category) => category.id === activeMeta.itemId);
      const to = orderedCategories.findIndex((category) => category.id === overMeta.itemId);
      if (from < 0 || to < 0) return;
      const categoryIds = arrayMove(orderedCategories, from, to).map((category) => category.id);
      void mutate("PATCH", { order: [...categoryIds, ...orderedEntries.map((entry) => entry.id)] }).catch(() => undefined);
      return;
    }
    if (activeMeta.type === "entry" && overMeta.type === "entry" && activeMeta.categoryId === overMeta.categoryId) {
      const from = orderedEntries.findIndex((entry) => entry.id === activeMeta.itemId);
      const to = orderedEntries.findIndex((entry) => entry.id === overMeta.itemId);
      if (from < 0 || to < 0) return;
      const entryIds = arrayMove(orderedEntries, from, to).map((entry) => entry.id);
      void mutate("PATCH", { order: [...orderedCategories.map((category) => category.id), ...entryIds] }).catch(() => undefined);
    }
  };
  const exportBook = (selectedOnly = false) => {
    const current = dataRef.current;
    if (!current) return;
    const chosenEntries = selectedOnly ? current.entries.filter((entry) => selectedItems.has(entry.id)) : current.entries;
    const categoryIds = new Set(chosenEntries.map((entry) => entry.categoryId).filter(Boolean));
    const chosenCategories = selectedOnly ? current.categories.filter((category) => selectedItems.has(category.id) || categoryIds.has(category.id)) : current.categories;
    const blob = new Blob([JSON.stringify(buildLorebookV6(chosenCategories, chosenEntries), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = lorebookFilename(story.title ?? "Lorebook");
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const deleteSelected=async(deleteContainingEntries=false)=>{
    if(!selectedItems.size)return;
    await mutate("DELETE",{ids:[...selectedItems],deleteContainingEntries});
    setSelectedItems(new Set());setSelected(null);setMultiSelect(false);setBulkDeleteOpen(false);
  };
  const importBook = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text()) as Record<string, unknown>;
      if (!raw) throw new Error("Invalid lorebook file.");
      await mutate("POST", { import: raw });
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : "Invalid lorebook file.");
    } finally {
      event.target.value = "";
    }
  };
  const visibleItemIds = [...categories.map((category) => category.id), ...entries.map((entry) => entry.id)];
  const dragDisabled = sort !== "manual" || Boolean(search) || multiSelect || busy;
  const uncategorizedEntries = entries.filter((entry) => !entry.categoryId);

  return (
    <>
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) requestClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="lorebook-overlay" />
        <Dialog.Content className={`lorebook-modal${selected||draftMode?" has-selection":""}${docked&&selectedEntry?" docked":""}`} aria-label="Lorebook">
          <aside className="lorebook-sidebar">
            <header className="lorebook-sidebar-header">
              <Dialog.Title><BookOpen aria-hidden="true" /> Lorebook</Dialog.Title>
              <div className="lorebook-sidebar-tools">
                <label className="lorebook-tool" title="Import" aria-label="Import"><Upload aria-hidden="true" /><span>Import</span><input aria-label="Import Lorebook" type="file" accept=".json,.lorebook" disabled={busy} onChange={(event) => void importBook(event)} /></label>
                <button type="button" className="lorebook-tool" title="Export" aria-label="Export" disabled={busy || !data} onClick={() => exportBook()}><Download aria-hidden="true" /><span>Export</span></button>
                <Dialog.Close className="lorebook-tool lorebook-list-close" aria-label="Close Lorebook" disabled={busy}><X /></Dialog.Close>
              </div>
            </header>
            {multiSelect ? <div className="lorebook-multiselect-toolbar">
              <div className="lorebook-multiselect-summary"><strong>{selectedItems.size.toLocaleString()} Entries Selected</strong><button type="button" onClick={() => { setMultiSelect(false); setSelectedItems(new Set()); }}>Cancel</button></div>
              <div className="lorebook-bulk-actions">
                <button type="button" aria-label="Delete Selected" title="Delete selected" disabled={busy||!selectedItems.size} onClick={()=>setBulkDeleteOpen(true)}><Trash2 aria-hidden="true" /></button>
                <button type="button" aria-label="Export Selected" title="Export selected" disabled={busy||!selectedItems.size} onClick={()=>exportBook(true)}><Download aria-hidden="true" /></button>
              </div>
            </div> : <div className="lorebook-list-toolbar">
              <strong>Entries</strong>
              <div className="lorebook-list-actions">
                <button type="button" aria-label="Start Multiselect Operation" title="Select multiple items" onClick={() => { setMultiSelect(true); setSelected(null); setListTool("none"); }}><SquareCheck aria-hidden="true" /></button>
                <button type="button" aria-label="Open Sort Settings" title="Sort entries" aria-pressed={listTool==="sort"} onClick={() => setListTool((current) => current==="sort"?"none":"sort")}><Filter aria-hidden="true" /></button>
                <button type="button" aria-label="Search" title="Search entries" aria-pressed={listTool==="search"} onClick={() => setListTool((current) => current==="search"?"none":"search")}><Search aria-hidden="true" /></button>
              </div>
              {listTool==="search"&&<label className="lorebook-search"><Search aria-hidden="true" /><input aria-label="Search lorebook" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search" autoFocus /></label>}
              {listTool==="sort"&&<select aria-label="Sort lorebook" value={sort} onChange={(event) => setSort(event.target.value as Sort)}><option value="manual">Manual</option><option value="recent">Last Updated</option><option value="alpha">Alphabetical</option><option value="created">Creation Date</option></select>}
            </div>}
            <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={restrictToVerticalAxis} onDragEnd={handleDragEnd}>
              <nav className={`lorebook-list${multiSelect?" multiselect":""}`} aria-label="Lorebook entries">
                {multiSelect&&<label className="lorebook-select-all"><span>Select All</span><input aria-label="Select All" type="checkbox" checked={Boolean(visibleItemIds.length)&&visibleItemIds.every((id)=>selectedItems.has(id))} onChange={(event)=>setSelectedItems(event.target.checked?new Set(visibleItemIds):new Set())}/></label>}
                <SortableContext items={uncategorizedEntries.map((entry) => entryDragId(entry.id))} strategy={verticalListSortingStrategy}>
                  {uncategorizedEntries.map((entry) => <EntryButton key={entry.id} entry={entry} selected={selected === entry.id} checked={selectedItems.has(entry.id)} multiSelect={multiSelect} dragDisabled={dragDisabled} onCheck={()=>toggleSelected(entry.id)} onClick={() => selectItem(entry.id)} onDuplicate={()=>void duplicateEntry(entry).catch(()=>undefined)} onDelete={()=>setEntryDeleteId(entry.id)} />)}
                </SortableContext>
                <SortableContext items={categories.map((category) => categoryDragId(category.id))} strategy={verticalListSortingStrategy}>
                  {categories.map((category) => {
                    const categoryEntries = entries.filter((entry) => entry.categoryId === category.id);
                    const entryCount = data?.entries.filter((entry) => entry.categoryId === category.id).length ?? 0;
                    return <SortableCategoryGroup key={category.id} categoryId={category.id} disabled={dragDisabled}>
                      {({ attributes, listeners, setNodeRef }) => <>
                        <div ref={setNodeRef} {...(dragDisabled ? {} : attributes)} {...listeners} onKeyDown={(event) => { if (event.target === event.currentTarget) listeners?.onKeyDown?.(event); }} className={`lorebook-category-header${selectedItems.has(category.id)?" checked":""}${dragDisabled?"":" draggable"}`}>
                          <button type="button" aria-label={category.name} className={`lorebook-category-row${selected === category.id ? " selected" : ""}`} onClick={() => multiSelect ? toggleSelected(category.id) : selectItem(category.id)}><span>{category.name}</span><small>{entryCount.toLocaleString()} {entryCount === 1 ? "entry" : "entries"}</small></button>
                          {multiSelect ? <input aria-label={`Toggle selection of category "${category.name}"`} type="checkbox" checked={selectedItems.has(category.id)} onChange={()=>toggleSelected(category.id)}/> : <div className="lorebook-category-actions">
                            <button type="button" className="lorebook-category-add" aria-label={`Add entry to ${category.name}`} disabled={busy} onClick={() => void createEntry(category.id).catch(() => undefined)}><Plus aria-hidden="true" /></button>
                            {selected===category.id&&<button type="button" className="lorebook-category-delete" aria-label={`Delete category ${category.name}`} disabled={busy} onClick={()=>setCategoryDeleteId(category.id)}><Trash2 aria-hidden="true"/></button>}
                            <button
                              type="button"
                              className="lorebook-category-toggle"
                              aria-expanded={!category.collapsed}
                              aria-controls={`lorebook-category-entries-${category.id}`}
                              aria-label={`${category.collapsed ? "Expand" : "Collapse"} ${category.name}`}
                              aria-disabled={busy}
                              onClick={() => {
                                if (busy) return;
                                void toggleCategory(category.id).catch(() => undefined);
                              }}
                            >
                              <span className="lorebook-caret" aria-hidden="true" />
                            </button>
                          </div>}
                        </div>
                        <SortableContext items={categoryEntries.map((entry) => entryDragId(entry.id))} strategy={verticalListSortingStrategy}>
                          <div id={`lorebook-category-entries-${category.id}`} className="lorebook-category-entries" hidden={!multiSelect&&category.collapsed}>
                            {(multiSelect||!category.collapsed) && categoryEntries.map((entry) => <EntryButton key={entry.id} entry={entry} selected={selected === entry.id} checked={selectedItems.has(entry.id)} multiSelect={multiSelect} dragDisabled={dragDisabled} onCheck={()=>toggleSelected(entry.id)} onClick={() => selectItem(entry.id)} onDuplicate={()=>void duplicateEntry(entry).catch(()=>undefined)} onDelete={()=>setEntryDeleteId(entry.id)} />)}
                          </div>
                        </SortableContext>
                      </>}
                    </SortableCategoryGroup>;
                  })}
                </SortableContext>
              </nav>
            </DndContext>
            <footer className="lorebook-list-footer"><button disabled={busy} onClick={() => void createEntry(null).catch(() => undefined)}><Plus /> Entry</button><button disabled={busy} onClick={() => void createCategory().catch(() => undefined)}><Plus /> Category</button></footer>
          </aside>
          <main className="lorebook-editor">
            <Dialog.Close className="lorebook-close" aria-label="Close Lorebook" disabled={busy}><X /></Dialog.Close>
            {!data ? <div className="lorebook-loading">{error || localError ? <><p className="lorebook-error">{error || localError}</p><button className="lorebook-primary-button" onClick={() => void load().catch(() => undefined)}>Retry</button></> : <p>Loading Lorebook…</p>}</div>
              : draftMode==="entry" ? <section className="lorebook-entry-editor lorebook-new-draft"><header className="lorebook-editor-header"><h2>New Lorebook Entry</h2></header><label className="lorebook-field"><span>Name</span><input aria-label="Draft lore entry name" value={draftEntry.name} onChange={(event)=>setDraftEntry({...draftEntry,name:event.target.value})}/></label><label className="lorebook-field"><span>Entry text</span><textarea aria-label="Draft lore entry text" value={draftEntry.text} onChange={(event)=>setDraftEntry({...draftEntry,text:event.target.value})}/><output>{draftEntry.text.length.toLocaleString()} characters</output></label><p className="lorebook-hint">Activation keys are empty. Add them after creating the entry.</p><div className="lorebook-editor-footer"><button onClick={()=>setDraftMode(null)}>Cancel</button><button className="lorebook-primary-button" disabled={busy} onClick={()=>void createDraftEntry().catch((cause:unknown)=>setLocalError(cause instanceof Error?cause.message:"Could not create entry"))}>Create</button></div></section>
              : draftMode==="generation"&&initialDraft ? <section className="lorebook-entry-editor lorebook-generator-draft"><header className="lorebook-editor-header"><h2>Generate Lore</h2></header><GeneratorPanel key={initialDraft.requestId} storyId={story.id} currentText="" initialInput={initialDraft.text} onOutput={(text)=>{setDraftEntry({...emptyEntry(null),name:"Selected Text",text});setDraftMode("entry")}}/><button className="lorebook-secondary-button" onClick={()=>setDraftMode(null)}>Cancel</button></section>
              : selectedEntry ? <EntryEditor registerFlush={(fn) => { flushEditorRef.current = fn; }} onImageChanged={() => void load().catch(() => undefined)} entry={selectedEntry} entries={data.entries} categories={data.categories} storyId={story.id} model={{connectionId:story.connectionId??null,modelId:story.modelId??"demo"}} busy={busy} onPatch={(entryId, input) => mutate("PATCH", { entryId, entry: input }).then(() => undefined)} onClose={() => { flushEditorRef.current?.(); setSelected(null); setDocked(false); }} docked={docked} onToggleDock={() => setDocked((value) => !value)} />
              : selectedCategory ? <CategoryEditor registerFlush={(fn) => { flushEditorRef.current = fn; }} category={selectedCategory} busy={busy} onPatch={(categoryId, input) => mutate("PATCH", (current) => {
              const currentCategory = current.categories.find((category) => category.id === categoryId);
              if (!currentCategory) throw new Error("Lorebook category not found");
              return { categoryId, category: { ...input, collapsed: currentCategory.collapsed } };
            }).then(() => undefined)} onClose={() => { flushEditorRef.current?.(); setSelected(null); }} /> : <WelcomePanel empty={!data.entries.length&&!data.categories.length} onCreate={() => void createEntry(null).catch(() => undefined)} busy={busy} />}
            {data && (error || localError) && <p className="lorebook-error" role="alert">{error || localError}</p>}
          </main>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
      <ConfirmDialog open={entryDeleteId!==null} onOpenChange={(open)=>{if(!open)setEntryDeleteId(null)}} title="Delete lorebook entry" description="Delete this entry permanently?" confirmLabel="Delete" destructive onSubmit={async()=>{if(entryDeleteId)await deleteEntry(entryDeleteId)}}/>
      <ChoiceDeleteDialog open={categoryDeleteId!==null} title="Delete lorebook category" description="Choose whether entries in this category become Uncategorized or are deleted with the category." onClose={()=>setCategoryDeleteId(null)} onDelete={async(deleteContained)=>{if(categoryDeleteId)await deleteCategory(categoryDeleteId,deleteContained)}}/>
      <ChoiceDeleteDialog open={bulkDeleteOpen} title="Delete selected lorebook items" description={`Delete ${selectedItems.size} selected item${selectedItems.size===1?"":"s"}. Choose how to handle entries inside selected categories.`} onClose={()=>setBulkDeleteOpen(false)} onDelete={deleteSelected}/>
    </>
  );
}
type SortableBindings = Pick<ReturnType<typeof useSortable>, "attributes" | "listeners" | "setNodeRef">;

function sortableStyle(transform: ReturnType<typeof useSortable>["transform"], transition: string | undefined, dragging: boolean): CSSProperties {
  return {
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0) scaleX(${transform.scaleX}) scaleY(${transform.scaleY})` : undefined,
    transition,
    zIndex: dragging ? 3 : undefined,
  };
}

function SortableCategoryGroup({ categoryId, disabled, children }: { categoryId: string; disabled: boolean; children: (bindings: SortableBindings) => ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: categoryDragId(categoryId), data: { type: "category", itemId: categoryId } satisfies DragMeta, disabled });
  return <section style={sortableStyle(transform, transition, isDragging)} className={`lorebook-category-group${isDragging ? " dragging" : ""}`}>{children({ attributes, listeners, setNodeRef })}</section>;
}

function EntryButton({ entry, selected, checked, multiSelect, dragDisabled, onCheck, onClick, onDuplicate, onDelete }: { entry: LoreEntry; selected: boolean; checked: boolean; multiSelect: boolean; dragDisabled: boolean; onCheck: () => void; onClick: () => void; onDuplicate:()=>void; onDelete:()=>void }) {
  const missingKeys = !entry.keys.length && !entry.alwaysOn;
  const summary = entry.alwaysOn ? "Always active" : entry.keys.length ? entry.keys.join(", ") : "Entry has no keys.";
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: entryDragId(entry.id), data: { type: "entry", itemId: entry.id, categoryId: entry.categoryId } satisfies DragMeta, disabled: dragDisabled });
  return <div ref={setNodeRef} style={sortableStyle(transform, transition, isDragging)} {...(dragDisabled ? {} : attributes)} {...listeners} onKeyDown={(event) => { if (event.target === event.currentTarget) listeners?.onKeyDown?.(event); }} className={`lorebook-entry-row${selected ? " selected" : ""}${checked ? " checked" : ""}${entry.enabled ? "" : " disabled"}${isDragging ? " dragging" : ""}${dragDisabled ? "" : " draggable"}`}>
    <button type="button" className="lorebook-entry-select" aria-label={entry.name} onClick={multiSelect ? onCheck : onClick}><span>{entry.name}{entry.contextOrder ? <em className="lorebook-order-badge" title={`Context order ${entry.contextOrder}`}>{entry.contextOrder}</em> : null}</span><small className={missingKeys ? "lorebook-missing-keys" : undefined}>{missingKeys && <span className="lorebook-warning-icon" aria-hidden="true">!</span>}{summary}</small></button>
    {multiSelect ? <input aria-label={`Toggle selection of entry "${entry.name}"`} type="checkbox" checked={checked} onChange={onCheck}/> : selected ? <div className="lorebook-row-tools"><button type="button" aria-label={`Delete entry ${entry.name}`} title="Delete entry" onClick={onDelete}><Trash2/></button><button type="button" aria-label={`Duplicate entry ${entry.name}`} title="Duplicate entry" onClick={onDuplicate}><Copy/></button></div> : null}
  </div>;
}
function WelcomePanel({ onCreate, busy, empty }: { onCreate: () => void; busy: boolean; empty:boolean }) {
  return <section className="lorebook-welcome"><span aria-hidden="true" className="lorebook-welcome-mark" /><h2>{empty?"Your Lorebook is empty":"Select a Lorebook item"}</h2><p>{empty?"Create an entry for a character, place, object, or event. Activation keys decide when it enters AI context.":"Choose an entry or category from the list to edit it."}</p>{empty&&<button className="lorebook-primary-button" disabled={busy} onClick={onCreate}><Plus /> Create an Entry</button>}</section>;
}
function ChoiceDeleteDialog({open,title,description,onClose,onDelete}:{open:boolean;title:string;description:string;onClose:()=>void;onDelete:(deleteContained:boolean)=>Promise<void>}){
  const[pending,setPending]=useState(false),[failure,setFailure]=useState("");
  const submit=async(deleteContained:boolean)=>{if(pending)return;setPending(true);setFailure("");try{await onDelete(deleteContained);onClose()}catch(cause){setFailure(cause instanceof Error?cause.message:"Could not delete lorebook items")}finally{setPending(false)}};
  return <Dialog.Root open={open} onOpenChange={(value)=>{if(!value&&!pending)onClose()}}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="action-dialog"><Dialog.Title>{title}</Dialog.Title><Dialog.Description>{description}</Dialog.Description><div className="action-dialog-actions lorebook-delete-choices"><button disabled={pending} onClick={onClose}>Cancel</button><button className="action-dialog-confirm destructive" disabled={pending} onClick={()=>void submit(false)}>Delete category only</button><button className="action-dialog-confirm destructive" disabled={pending} onClick={()=>void submit(true)}>Delete contained entries</button></div>{failure&&<p className="action-dialog-error" role="alert">{failure}</p>}</Dialog.Content></Dialog.Portal></Dialog.Root>;
}
