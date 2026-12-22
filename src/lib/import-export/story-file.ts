import { addExtension, Unpackr } from "msgpackr/unpack";
import { z } from "zod";
import { storyPatchSchema } from "@/domain/models";
import { emptyDocument } from "@/lib/editor/history";
import { textStudioSchema } from "@/lib/editor/schema";
import { novelAILorebookV6Schema, type NovelAILorebookV6 } from "@/lib/lorebook/export";
import { validateNativeStory,type NativeStory } from "./native-story";

const editableMetadataSchema = storyPatchSchema.omit({ expectedRevision: true, shelfId: true });
type EditableMetadata = z.infer<typeof editableMetadataSchema>;

export type ImportedStory = {
  metadata: Omit<z.infer<typeof storyPatchSchema>, "expectedRevision" | "shelfId">;
  document: Record<string, unknown>;
  hasGenerated: boolean;
  presetId: string | null;
  lorebook?: NovelAILorebookV6;
  native?:NativeStory;
  modelHint?:{backendKind?:string;modelId?:string};
};

for (const type of [20, 30, 31, 40, 41, 42]) {
  addExtension({ type, read: (value: unknown) => value });
}

function safeSlice(value: string, max: number) {
  let cut = Math.min(value.length, max);
  if (cut > 0 && cut < value.length) {
    const code = value.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return value.slice(0, cut);
}

function filenameTitle(filename: string) {
  const basename = filename.split(/[\\/]/).at(-1) ?? "";
  const title = safeSlice(basename.replace(/\.[^.]*$/, "").trim(), 240);
  return title || "Untitled Story";
}

function checkedDocument(document: unknown) {
  try {
    const node = textStudioSchema.nodeFromJSON(document);
    if (node.type.name !== "doc") throw new Error();
    node.check();
    return node.toJSON() as Record<string, unknown>;
  } catch {
    throw new Error("Invalid story document.");
  }
}

function paragraph(text: string) {
  if (!text) return { type: "paragraph" };
  const content: Record<string, unknown>[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (const [index, line] of lines.entries()) {
    if (index) content.push({ type: "hardBreak" });
    if (line) content.push({ type: "text", text: line });
  }
  return { type: "paragraph", content };
}

function parsePlainText(filename: string, contents: string): ImportedStory {
  const normalized = contents.replace(/\r\n?/g, "\n");
  const document = normalized.length
    ? { type: "doc", content: normalized.split("\n").map((line) => paragraph(line)) }
    : emptyDocument;
  return {
    metadata: editableMetadataSchema.parse({ title: filenameTitle(filename) }),
    document: checkedDocument(document),
    hasGenerated: false,
    presetId: null,
  };
}

function parseAppStory(value: Record<string, unknown>): ImportedStory {
  try {
    if (!value.story || typeof value.story !== "object" || !value.document) throw new Error();
    const story = value.story as Record<string, unknown>;
    const metadata: Record<string, unknown> = {};
    for (const key of ["title", "favorite", "mode", "genre", "tags", "memory", "prefill", "modelId", "generationSettings", "contextSettings"] as const) {
      if (key in story) metadata[key] = story[key];
    }
    if ("authors_note" in story) metadata.authorsNote = story.authors_note;
    if ("ephemeral_context" in story) metadata.ephemeralContext = story.ephemeral_context;
    if ("system_prompt" in story) metadata.systemPrompt = story.system_prompt;
    if ("modelId" in metadata) metadata.connectionId = null;
    const hasGenerated = "hasGenerated" in story ? z.boolean().parse(story.hasGenerated) : false;
    const presetId = "preset_id" in story ? z.string().nullable().parse(story.preset_id) : null;
    return {
      metadata: editableMetadataSchema.parse(metadata),
      document: checkedDocument(value.document),
      hasGenerated,
      presetId,
    };
  } catch {
    throw new Error("Invalid story document.");
  }
}

function decodeBase64Document(encoded: unknown) {
  if (typeof encoded !== "string" || !encoded.length || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error();
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length) throw new Error();
  return new Unpackr({ mapsAsObjects: false }).unpack(bytes) as unknown;
}

function decodeNovelAIDocument(encoded: unknown) {
  const decoded = decodeBase64Document(encoded);
  if (!decoded || typeof decoded !== "object") throw new Error();
  const value = decoded as { sections?: unknown; order?: unknown };
  if (!(value.sections instanceof Map) || !Array.isArray(value.order)) throw new Error();
  const seen = new Set<number>();
  const content: Record<string, unknown>[] = [];
  for (const sectionId of value.order) {
    if (!Number.isSafeInteger(sectionId) || seen.has(sectionId)) throw new Error();
    seen.add(sectionId);
    const section = value.sections.get(sectionId) as { type?: unknown; text?: unknown } | undefined;
    if (!section || section.type !== 1 || typeof section.text !== "string") throw new Error();
    content.push(paragraph(section.text));
  }
  return checkedDocument(content.length ? { type: "doc", content } : emptyDocument);
}

function contextText(context: unknown, index: number) {
  if (context === undefined || context === null) return "";
  if (!Array.isArray(context)) throw new Error();
  const item = context[index];
  if (item === undefined || item === null) return "";
  if (typeof item !== "object" || typeof (item as { text?: unknown }).text !== "string") throw new Error();
  return (item as { text: string }).text;
}

function finiteSetting(value: unknown, valid: (setting: number) => boolean) {
  if (typeof value !== "number" || !Number.isFinite(value) || !valid(value)) throw new Error();
  return value;
}

function parsedLorebook(value: unknown) {
  if (value === undefined || value === null) return undefined;
  const lorebook = novelAILorebookV6Schema.parse(value);
  const entryIds = new Set<string>();
  const categoryIds = new Set<string>();
  for (const entry of lorebook.entries) {
    if (entryIds.has(entry.id) || categoryIds.has(entry.id)) throw new Error();
    entryIds.add(entry.id);
  }
  for (const category of lorebook.categories) {
    if (categoryIds.has(category.id) || entryIds.has(category.id)) throw new Error();
    categoryIds.add(category.id);
  }
  const validIds = new Set([...entryIds, ...categoryIds]);
  return {
    ...lorebook,
    order: lorebook.order.filter((id) => validIds.has(id)),
    categories: lorebook.categories.map((category) => ({
      ...category,
      order: category.order.filter((id) => entryIds.has(id)),
    })),
  };
}

function parseNovelAI(filename: string, value: Record<string, unknown>): ImportedStory {
  try {
    if (value.storyContainerVersion !== 1 || !value.metadata || typeof value.metadata !== "object" || !value.content || typeof value.content !== "object") throw new Error();
    const sourceMetadata = value.metadata as Record<string, unknown>;
    const sourceContent = value.content as Record<string, unknown>;
    if (typeof sourceContent.document !== "string") throw new Error();

    const title = typeof sourceMetadata.title === "string" && sourceMetadata.title.trim()
      ? safeSlice(sourceMetadata.title.trim(), 240)
      : filenameTitle(filename);
    const metadata: Record<string, unknown> = {
      title,
      favorite: sourceMetadata.favorite ?? false,
      mode: sourceMetadata.isTA === true ? "text-adventure" : "storyteller",
      memory: contextText(sourceContent.context, 0),
      authorsNote: contextText(sourceContent.context, 1),
    };
    const attg = sourceContent.attg;
    if (attg !== undefined && attg !== null) {
      if (typeof attg !== "object" || Array.isArray(attg)) throw new Error();
      const tags = (attg as Record<string, unknown>).tags;
      const genre = (attg as Record<string, unknown>).genre;
      if (tags !== undefined && tags !== null) metadata.tags = z.array(z.string()).parse(tags).slice(0, 30).map((tag) => safeSlice(tag, 80));
      if (genre !== undefined && genre !== null) metadata.genre = safeSlice(z.array(z.string()).parse(genre).join(", "), 240);
    }

    const settings = sourceContent.settings;
    if (settings !== undefined && settings !== null) {
      if (typeof settings !== "object" || Array.isArray(settings)) throw new Error();
      const parameters = (settings as Record<string, unknown>).parameters;
      if (parameters !== undefined && parameters !== null) {
        if (typeof parameters !== "object" || Array.isArray(parameters)) throw new Error();
        const source = parameters as Record<string, unknown>;
        const generationSettings: Record<string, number> = {};
        if (source.temperature !== undefined && source.temperature !== null) generationSettings.temperature = finiteSetting(source.temperature, (setting) => setting >= 0);
        if (source.max_length !== undefined && source.max_length !== null) generationSettings.outputLimit = finiteSetting(source.max_length, (setting) => Number.isInteger(setting) && setting > 0);
        if (source.top_p !== undefined && source.top_p !== null) generationSettings.topP = finiteSetting(source.top_p, (setting) => setting >= 0 && setting <= 1);
        if (source.top_k !== undefined && source.top_k !== null) generationSettings.topK = finiteSetting(source.top_k, (setting) => Number.isInteger(setting) && setting >= 0);
        if (Object.keys(generationSettings).length) metadata.generationSettings = generationSettings;
      }
    }

    const hasGenerated = sourceContent.didGenerate === undefined || sourceContent.didGenerate === null ? false : z.boolean().parse(sourceContent.didGenerate);
    return {
      metadata: editableMetadataSchema.parse(metadata),
      document: decodeNovelAIDocument(sourceContent.document),
      hasGenerated,
      presetId: null,
      lorebook: parsedLorebook(sourceContent.lorebook),
    };
  } catch {
    throw new Error("Unsupported or invalid NovelAI story document.");
  }
}

export function parseStoryFile(filename: string, contents: string): ImportedStory {
  const extension = filename.toLowerCase().match(/\.[^.]+$/)?.[0];
  if (extension !== ".txt" && extension !== ".json" && extension !== ".story"&&extension!==".scenario") {
    throw new Error("Unsupported file type. Use .txt, .json, .story, or .scenario.");
  }
  const withoutBom = contents.startsWith("\uFEFF") ? contents.slice(1) : contents;
  if (extension === ".txt") return parsePlainText(filename, withoutBom);

  let value: unknown;
  try {
    value = JSON.parse(withoutBom);
  } catch {
    throw new Error("Invalid JSON story file.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Unsupported story file format.");
  const record = value as Record<string, unknown>;
  if (record.format==="text-studio"&&record.version===2){const native=validateNativeStory(record);return{metadata:{title:native.story.title,favorite:native.story.favorite,mode:native.story.mode,genre:native.story.genre,tags:native.story.tags,memory:native.story.memory,authorsNote:native.story.authorsNote,ephemeralContext:native.story.ephemeralContext??"",systemPrompt:native.story.systemPrompt,prefill:native.story.prefill,contextSettings:native.story.contextSettings,generationSettings:native.story.generationSettings,connectionId:null,modelId:native.story.model.modelId,presetId:null},document:native.document,hasGenerated:native.story.hasGenerated,presetId:null,lorebook:native.lorebook,native}}
  if(record.format==="text-studio-scenario"&&record.version===1){
    if(!record.story||typeof record.story!=="object"||Array.isArray(record.story))throw new Error("Invalid scenario story file.");
    const source=record.story as Record<string,unknown>,document=checkedDocument(record.document),lorebook=parsedLorebook(record.lorebook)??{lorebookVersion:6,entries:[],categories:[],order:[]},model=source.model&&typeof source.model==="object"?source.model as {backendKind?:string;modelId?:string}:undefined;
    return{metadata:editableMetadataSchema.parse({title:typeof source.title==="string"?safeSlice(source.title,240):source.title,favorite:source.favorite,mode:source.mode,genre:source.genre,tags:source.tags,memory:source.memory,authorsNote:source.authorsNote,ephemeralContext:typeof source.ephemeralContext==="string"?source.ephemeralContext:"",systemPrompt:source.systemPrompt,prefill:source.prefill,contextSettings:source.contextSettings,generationSettings:source.generationSettings,connectionId:null,modelId:model?.modelId?.trim()||"demo",presetId:null}),document,hasGenerated:false,presetId:null,lorebook,modelHint:model};
  }
  if ("story" in record) return parseAppStory(record);
  if (record.storyContainerVersion === 1 && "metadata" in record && "content" in record) return parseNovelAI(filename, record);
  throw new Error("Unsupported story file format.");
}
