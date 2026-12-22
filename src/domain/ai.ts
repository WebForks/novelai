import { z } from "zod";

export const backendKindSchema = z.enum(["llamacpp", "vllm", "nanogpt", "openrouter", "refuseless"]);
export type BackendKind = z.infer<typeof backendKindSchema>;

export const modelRefSchema = z.object({
  connectionId: z.string().uuid().nullable(),
  modelId: z.string().trim().min(1).max(240),
});
export type ModelRef = z.infer<typeof modelRefSchema>;

export const capabilityStateSchema = z.enum(["supported", "unsupported", "unknown"]);
export const capabilityEvidenceSchema = z.enum(["runtime", "catalog", "profile", "user"]);
export const capabilitySchema = z.object({
  state: capabilityStateSchema,
  evidence: capabilityEvidenceSchema,
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().finite().positive().optional(),
  default: z.number().finite().optional(),
});
export type ModelCapability = z.infer<typeof capabilitySchema>;

export const modelProfileSchema = z.object({
  contextTokens: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  tokenizerId: z.string().trim().max(120).optional(),
  estimatedTokenCounts: z.boolean().optional(),
  assistantPrefill: z.boolean().optional(),
  capabilities: z.record(capabilitySchema).default({}),
  backendOptions: z.record(z.unknown()).default({}),
}).default({});
export type ModelProfile = z.infer<typeof modelProfileSchema>;

export const modelPreferencesSchema = z.object({
  thinking: z.string().trim().min(1).max(40).nullable().optional(),
}).default({});
export type ModelPreferences = z.infer<typeof modelPreferencesSchema>;
export type ThinkingCapability = { kind: "effort"; options: string[]; canDisable: boolean; noneEffort: boolean; defaultEffort?: string } | { kind: "toggle" };

export const aiConnectionWriteSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: backendKindSchema,
  baseUrl: z.string().trim().min(1).max(2_000),
  apiKey: z.string().trim().min(1).max(8_000).nullable().optional(),
  enabled: z.boolean().default(true),
});
export const aiConnectionPatchSchema = aiConnectionWriteSchema.partial().extend({
  expectedRevision: z.number().int().nonnegative(),
});
export type AiConnectionWrite = z.infer<typeof aiConnectionWriteSchema>;

export const aiModelWriteSchema = z.object({
  modelId: z.string().trim().min(1).max(240),
  label: z.string().trim().min(1).max(240),
  contextTokens: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  enabled: z.boolean().default(true),
  profile: modelProfileSchema,
});

export const interfacePreferencesSchema = z.object({
  uiFontSize: z.number().min(10).max(24).default(14),
  editorFontSize: z.number().min(10).max(30).default(16),
  lineHeight: z.number().min(1).max(3).default(1.8),
  paragraphSpacing: z.number().min(0).max(3).default(0.43),
  paragraphIndent: z.number().min(0).max(10).default(5 / 9),
  maxLineWidth: z.number().min(400).max(2400).default(1200),
  buttonScale: z.number().min(0.5).max(2).default(1),
  spellcheck: z.boolean().default(true),
  originHighlighting: z.boolean().default(true),
  speechHighlight: z.enum(["off", "speech", "narration"]).default("off"),
  showTitle: z.boolean().default(true),
  showTips: z.boolean().default(true),
  showToolbox: z.boolean().default(true),
  contextColors: z.boolean().default(true),
  swapContextMenu: z.boolean().default(false),
  minibar: z.boolean().default(false),
  gestureControls: z.boolean().default(true),
});
export type InterfacePreferences = z.infer<typeof interfacePreferencesSchema>;

export const responsePreferencesSchema=z.object({
  streamResponses:z.boolean().default(true),
  streamDelayMs:z.number().int().min(0).max(1000).default(0),
  continueToSentence:z.boolean().default(false),
  tokenProbabilities:z.boolean().default(false),
  editorTokenProbabilities:z.boolean().default(false),
  commentMode:z.enum(["off","automatic","permanent"]).default("off"),
  commentChance:z.number().int().min(0).max(100).default(0),
  commentDelayMs:z.number().int().min(0).max(1000).default(0),
});

export const themeValueSchema = z.string().max(120).refine((value) => !/[;{}\r\n<>\\]|\/\*|\*\/|(?:url|expression)\s*\(/i.test(value), "Invalid theme value");
export const themeSchema = z.record(z.string().min(1).max(64), themeValueSchema).refine((value) => Object.keys(value).length <= 64, "Too many theme entries");

export const appSettingsSchema = z.object({
  defaultModel: modelRefSchema.nullable().default(null),
  loreGeneratorModel: modelRefSchema.nullable().default(null),
  loreGeneratorPresetId: z.string().nullable().default(null),
  interface: interfacePreferencesSchema.default({}),
  ai: responsePreferencesSchema.default({}),
  theme: themeSchema.default({}),
  themeVersion: z.literal(1).default(1),
});
export type AppSettings = z.infer<typeof appSettingsSchema>;

export function normalizeConnectionBaseUrl(kind: BackendKind, input: string): string {
  if (kind === "openrouter") return "https://openrouter.ai/api/v1";
  const source = /^[a-z][a-z\d+.-]*:\/\//i.test(input.trim()) ? input.trim() : `http://${input.trim()}`;
  const url = new URL(source);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Server URL must use HTTP or HTTPS");
  if (url.username || url.password) throw new Error("Server URL must not include user information");
  if (url.search || url.hash) throw new Error("Server URL must not include a query string or fragment");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1`.replace(/\/v1\/v1$/, "/v1");
  return url.toString().replace(/\/$/, "");
}

export function nativeEndpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/v1\/?$/, "")}/${path.replace(/^\//, "")}`;
}
