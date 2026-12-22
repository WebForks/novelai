// Unsaved story text kept on this device, so it survives the app being closed or killed while the server can't be reached.
// One record per story, in IndexedDB (localStorage is small and blocks the page while it writes). Everything here quietly does
// nothing where IndexedDB is missing or refused; the server copy is still the real one.
export type StoryDraft = {
  storyId: string;
  // The server version the text was written on, so a restore can say whether the story has moved on since.
  baseRevision: number;
  baseNodeId: string;
  document: Record<string, unknown>;
  updatedAt: number;
  // The editor that wrote it, so a late clear from one tab can't delete a newer draft another tab wrote.
  tabId: string;
};

const DATABASE = "text-studio", STORE = "drafts";
let opening: Promise<IDBDatabase | null> | null = null;
// Writes and clears run one after another, so a write queued before a clear can't land after it.
let queue: Promise<unknown> = Promise.resolve();

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return opening ??= new Promise((resolve) => {
    let request: IDBOpenDBRequest, settled = false;
    try { request = indexedDB.open(DATABASE, 1); } catch { opening = null; resolve(null); return; }
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "storyId" });
    request.onsuccess = () => {
      const database = request.result;
      if (settled) { database.close(); return; }
      settled = true;
      database.onversionchange = () => { database.close(); opening = null; };
      database.onclose = () => { opening = null; };
      resolve(database);
    };
    request.onerror = () => { if (!settled) { settled = true; opening = null; resolve(null); } };
    request.onblocked = () => { if (!settled) { settled = true; opening = null; resolve(null); } };
  });
}

function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void, fallback: T): Promise<T> {
  return open().then((database) => new Promise<T>((resolve) => {
    if (!database) { resolve(fallback); return; }
    let result = fallback;
    try {
      const transaction = database.transaction(STORE, mode);
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = transaction.onabort = () => resolve(fallback);
      work(transaction.objectStore(STORE), (value) => { result = value; });
    } catch { opening = null; resolve(fallback); }
  }));
}

function serialized<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

let persistAsked = false;
export function writeDraft(draft: StoryDraft): Promise<void> {
  // Ask once for storage the browser won't evict under pressure; it may say no, which only makes drafts best effort.
  if (!persistAsked && typeof navigator !== "undefined" && navigator.storage?.persist) { persistAsked = true; void navigator.storage.persist().catch(() => false); }
  return serialized(() => transact<void>("readwrite", (store) => { store.put(draft); }, undefined));
}

export function readDraft(storyId: string): Promise<StoryDraft | null> {
  return serialized(() => transact<StoryDraft | null>("readonly", (store, done) => {
    const request = store.get(storyId);
    request.onsuccess = () => done((request.result as StoryDraft | undefined) ?? null);
  }, null));
}

// With an owner, the draft is deleted only if that editor wrote it and it isn't newer than `upTo`: the moment the text that was
// just saved was read. Without one (the reader chose Discard, or Load latest) it is deleted outright.
export function clearDraft(storyId: string, owner?: { tabId: string; upTo: number; document?: Record<string, unknown> }): Promise<void> {
  return serialized(() => transact<void>("readwrite", (store) => {
    if (!owner) { store.delete(storyId); return; }
    const request = store.get(storyId);
    request.onsuccess = () => {
      const draft = request.result as StoryDraft | undefined;
      if (!draft) return;
      const sameContent = owner.document !== undefined && JSON.stringify(draft.document) === JSON.stringify(owner.document);
      if (sameContent || (draft.tabId === owner.tabId && draft.updatedAt <= owner.upTo)) store.delete(storyId);
    };
  }, undefined));
}
