import { z } from "zod";
import { modelRefSchema } from "./ai";

export const modeSchema = z.enum(["storyteller", "text-adventure"]);
export const nodeKindSchema = z.enum(["root", "user-edit", "user-input", "generation"]);

export const placementSchema = z.object({
  prefix: z.string().default(""),
  suffix: z.string().default(""),
  tokenBudget: z.object({ unit: z.enum(["tokens", "fraction"]), value: z.number().nonnegative() }),
  reservedTokens: z.object({ unit: z.enum(["tokens", "fraction"]), value: z.number().nonnegative() }),
  insertionOrder: z.number(),
  insertionPosition: z.number(),
  trimDirection: z.enum(["start", "end", "none"]),
  maximumTrimType: z.enum(["token", "sentence", "newline"]),
  insertionType: z.enum(["token", "sentence", "newline"]),
});
export type LorePlacement = z.infer<typeof placementSchema>;
export const loreBiasGroupSchema = z.object({
  phrases: z.array(z.string()).default([]),
  ensureSequenceFinish: z.boolean().default(false),
  generateOnce: z.boolean().default(false),
  bias: z.number().default(0),
  enabled: z.boolean().default(true),
  whenInactive: z.boolean().default(false),
});
export type LoreBiasGroup = z.infer<typeof loreBiasGroupSchema>;
export const ephemeralEntrySchema=z.object({id:z.string().min(1).max(200),text:z.string().max(100_000),createdAtStep:z.number().int().nonnegative(),delay:z.number().int(),duration:z.number().int().positive(),repeat:z.boolean(),insertionPosition:z.number().int()});
export type EphemeralEntry=z.infer<typeof ephemeralEntrySchema>;
export const userScriptSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(120),
  source: z.string().max(100_000),
  enabled: z.boolean(),
}).strict();
export const userScriptsSchema = z.array(userScriptSchema).max(32).refine(
  (scripts) => new Set(scripts.map((script) => script.id)).size === scripts.length,
  "Script IDs must be unique",
);
export const userScriptResultSchema = z.object({
  text: z.string().max(1_000_000).optional(),
  memory: z.string().max(100_000).optional(),
  authorsNote: z.string().max(100_000).optional(),
}).strict().refine((result) => Object.keys(result).length > 0, "At least one changed field is required")
  .refine((result) => Object.values(result).every((value) => typeof value === "string"), "Result fields must be strings");
export const summarySettingsSchema=z.object({enabled:z.boolean().default(false),sizePercent:z.number().int().min(5).max(60).default(20),model:modelRefSchema.nullable().default(null)});
export type SummarySettings=z.infer<typeof summarySettingsSchema>;
// room: tokens a reply may spend on tool blocks on top of Output Length, which then counts story text only.
export const toolSettingsSchema=z.object({questions:z.boolean().default(false),notes:z.boolean().default(false),webSearch:z.boolean().default(false),systemInfo:z.boolean().default(false),room:z.number().int().min(0).max(2_000).optional()});
export const DEFAULT_TOOL_ROOM=150;
export type ToolSettings=z.infer<typeof toolSettingsSchema>;
// searchRange replaces every entry's own key search range; stickySends keeps a key-activated entry active for that many more sends after its key leaves the range.
export const loreActivationSettingsSchema=z.object({searchRange:z.number().int().min(100).max(100_000).optional(),stickySends:z.number().int().min(0).max(20).optional()});
export type LoreActivationSettings=z.infer<typeof loreActivationSettingsSchema>;
export const DEFAULT_STICKY_SENDS=3;
// The prompt cache keeps the start of the prompt identical from send to send so the server reuses its cached work and only processes new text.
// Lore placed before the story stays in a fixed pool that changes only at a rebuild; lore a key newly activates waits after the story until then.
// rebuildRequest is bumped by "Rebuild now"; any change makes the next send rebuild.
export const promptCacheSettingsSchema=z.object({enabled:z.boolean().default(true),rebuildEvery:z.number().int().min(1).max(200).default(15),evictAfter:z.number().int().min(1).max(500).default(20),tailTokens:z.number().int().min(0).max(32_000).default(2_000),rebuildRequest:z.number().int().nonnegative().default(0)});
export type PromptCacheSettings=z.infer<typeof promptCacheSettingsSchema>;
// When the story no longer fits, this share of it is cut from the start at once, so the prompt start then stays fixed for many sends.
export const PROMPT_CACHE_STORY_CUT=.25;
// A rewrite action (Condense, later Expand or Restyle) is an ordered list of strength levels, each with its own prompt.
export const rewriteLevelSchema=z.object({id:z.string().min(1).max(64),label:z.string().trim().min(1).max(80),prompt:z.string().max(10_000)});
export const rewriteActionSchema=z.object({id:z.string().min(1).max(64),label:z.string().trim().min(1).max(80),levels:z.array(rewriteLevelSchema).min(1).max(12)});
export const rewriterSettingsSchema=z.object({actions:z.array(rewriteActionSchema).max(24)});
export type RewriteLevel=z.infer<typeof rewriteLevelSchema>;
export type RewriteAction=z.infer<typeof rewriteActionSchema>;
export const contextSettingsSchema=z.object({rewriter:rewriterSettingsSchema.optional(),loreActivation:loreActivationSettingsSchema.optional(),summary:summarySettingsSchema.optional(),tools:toolSettingsSchema.optional(),promptCache:promptCacheSettingsSchema.partial().optional(),placements:z.object({memory:placementSchema.optional(),authorsNote:placementSchema.optional(),lore:placementSchema.optional(),story:placementSchema.optional()}).partial().optional(),maxContextTokens:z.number().int().positive().optional(),ephemeralEntries:z.array(ephemeralEntrySchema).optional(),phraseBiasGroups:z.array(loreBiasGroupSchema).optional(),userScripts:userScriptsSchema.optional()}).passthrough();
export type ContextSettings=z.infer<typeof contextSettingsSchema>;
export type ContextPlacement = LorePlacement;

export const generationSettingsPatchSchema = z.object({
  outputLimit: z.number().int().positive().nullable().optional(),
  temperature: z.number().finite().min(0).nullable().optional(),
  topP: z.number().finite().min(0).max(1).nullable().optional(),
  topK: z.number().int().nullable().optional(),
  minP: z.number().finite().min(0).max(1).nullable().optional(),
  presencePenalty: z.number().finite().nullable().optional(),
  frequencyPenalty: z.number().finite().nullable().optional(),
  repetitionPenalty: z.number().finite().positive().nullable().optional(),
  seed: z.number().int().nullable().optional(),
  stop: z.array(z.string()).nullable().optional(),
  minTokens: z.number().int().nonnegative().nullable().optional(),
  logprobs: z.boolean().nullable().optional(),
  topLogprobs: z.number().int().nonnegative().nullable().optional(),
  logitBias: z.record(z.number().finite()).nullable().optional(),
  backendOptions: z.record(z.unknown()).nullable().optional(),
}).strict();

// text: shared from another app (the share target), to start the story with.
export const storyInputSchema = z.object({ title: z.string().trim().max(240).optional(), shelfId: z.string().uuid().nullable().optional(), mode: modeSchema.optional(), text: z.string().max(200_000).optional() });
export const storyPatchSchema = z.object({ expectedRevision: z.number().int().nonnegative(), title: z.string().trim().max(240).optional(), shelfId: z.string().uuid().nullable().optional(), favorite: z.boolean().optional(), mode: modeSchema.optional(), genre: z.string().max(240).optional(), tags: z.array(z.string().max(80)).max(30).optional(), memory: z.string().max(100_000).optional(), authorsNote: z.string().max(100_000).optional(), ephemeralContext: z.string().max(100_000).optional(), systemPrompt: z.string().max(30_000).optional(), prefill: z.string().max(30_000).optional(), connectionId: z.string().uuid().nullable().optional(), modelId: z.string().trim().min(1).max(240).optional(), presetId: z.string().nullable().optional(), generationSettings: generationSettingsPatchSchema.optional(), contextSettings: contextSettingsSchema.optional() });
export const shelfInputSchema = z.object({ name: z.string().trim().min(1).max(120) });
export const revisionSchema = z.object({ expectedRevision: z.number().int().nonnegative() });

export type LoreCondition = { type: string; [key: string]: unknown };
export const loreConditionSchema: z.ZodType<LoreCondition, z.ZodTypeDef, unknown> = z.lazy(() => z.union([
  z.object({ type: z.literal("true") }).passthrough(),
  z.object({ type: z.literal("key"), key: z.string(), in: z.array(z.string()).default(["story"]), range: z.number() }).passthrough(),
  z.object({ type: z.literal("lore"), entryId: z.string() }).passthrough(),
  z.object({ type: z.literal("model"), model: z.string() }).passthrough(),
  z.object({ type: z.literal("storymode"), mode: z.enum(["story", "adventure"]) }).passthrough(),
  z.object({ type: z.literal("random"), chance: z.number() }).passthrough(),
  z.object({ type: z.literal("equation"), terms: z.array(z.object({ value: z.union([z.number(), z.string()]), operator: z.string().optional() }).passthrough()).default([]), comparison: z.enum(["=", "<", ">", "<=", ">="]).default("="), target: z.union([z.number(), z.object({ value: z.union([z.number(), z.string()]) }).passthrough()]) }).passthrough(),
  z.object({ type: z.literal("string"), left: z.string(), comparison: z.enum(["equals", "includes", "startswith", "endswith"]).default("equals"), right: z.string() }).passthrough(),
  z.object({ type: z.literal("and"), children: z.array(loreConditionSchema).default([]) }).passthrough(),
  z.object({ type: z.literal("or"), children: z.array(loreConditionSchema).default([]) }).passthrough(),
  z.object({ type: z.literal("not"), condition: loreConditionSchema.optional() }).passthrough(),
  z.object({ type: z.string() }).passthrough(),
]));


// The auto-written Story Summary grows with the story, so entries get far more room than other text fields.
export const LORE_ENTRY_TEXT_LIMIT = 1_000_000;
export const loreEntrySchema = z.object({
  name: z.string().trim().min(1).max(160),
  categoryId: z.string().min(1).max(200).nullable().default(null),
  text: z.string().max(LORE_ENTRY_TEXT_LIMIT).default(""),
  keys: z.array(z.string().max(500)).max(100).default([]),
  enabled: z.boolean().default(true),
  hidden: z.boolean().default(false),
  alwaysOn: z.boolean().default(false),
  cascadeActivation: z.boolean().default(false),
  searchRange: z.number().int().min(0).max(1_000_000).default(1000),
  // Lower tiers come first in the context; entries in the same tier keep lorebook order, and unset entries follow every tier.
  contextOrder: z.number().int().min(1).max(999).nullable().optional(),
  keyRelative: z.boolean().optional(),
  placement: placementSchema.nullable().default(null),
  conditions: z.array(loreConditionSchema).default([]),
  phraseBiasGroups: z.array(loreBiasGroupSchema).default([]),
});
export type LoreEntryInput = z.infer<typeof loreEntrySchema>;
export type LoreEntry = LoreEntryInput & { id: string; position: number; createdAt: number; updatedAt: number; imageUpdatedAt?: number | null };

export const loreCategorySchema = z.object({
  name: z.string().trim().min(1).max(160),
  entryHeader: z.string().max(2_000).default(""),
  enabled: z.boolean().default(true),
  collapsed: z.boolean().default(false),
  useCategoryDefaults: z.boolean().default(false),
  createSubcontext: z.boolean().default(false),
  defaultPlacement: placementSchema.nullable().default(null),
  subcontextPlacement: placementSchema.nullable().default(null),
  categoryBiasGroups: z.array(loreBiasGroupSchema).default([]),
});
export type LoreCategoryInput = z.infer<typeof loreCategorySchema>;
export type LoreCategory = LoreCategoryInput & { id: string; position: number; createdAt: number; updatedAt: number };
export type LorebookData = { storyRevision: number; categories: LoreCategory[]; entries: LoreEntry[] };

export type LoreActivationReason = "always on" | "activation key" | "sticky" | "advanced conditions true" | "disabled" | "category disabled" | "no match";
export type LoreActivationTrace = { entryId: string; name: string; hidden: boolean; active: boolean; activationReason: LoreActivationReason; matchedKey?:string; matchedText?:string; matchedOffset?:number };
export type LoreContextTrace = LoreActivationTrace & { included: boolean; inclusionReason: "included" | "trimmed" | "budget exhausted" | "inactive" | "key anchor trimmed" | "story anchor unavailable"; tokens: number };
