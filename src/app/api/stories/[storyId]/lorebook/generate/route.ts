import { NextRequest } from "next/server";
import { z } from "zod";
import { getAppSettings } from "@/db/repositories/ai-settings";
import { getPreset } from "@/db/repositories/presets";
import { getStory, resolvedDocument } from "@/db/repositories/stories";
import { lorebook } from "@/db/repositories/lorebook";
import { generationSettingsSchema, resolveModel } from "@/lib/ai/provider";
import { documentText } from "@/lib/editor/history";
import { LORE_ENTRY_TEXT_LIMIT } from "@/domain/models";

const input = z.object({ input: z.string().trim().min(1).max(8_000), generationType: z.string().trim().min(1).max(160).default("General"), currentText: z.string().max(LORE_ENTRY_TEXT_LIMIT).default(""), context: z.object({ memory: z.boolean().default(false), authorsNote: z.boolean().default(false), story: z.boolean().default(false), loreSearch: z.string().max(500).default("") }).default({}) });
export async function POST(request: NextRequest, { params }: { params: Promise<{ storyId: string }> }) {
  const storyId = (await params).storyId, story = getStory(storyId);
  const fail = (error: string, status = 400) => new Response(`data: ${JSON.stringify({ type: "error", error })}\n\n`, { status, headers: { "content-type": "text/event-stream" } });
  if (!story) return fail("Story not found", 404);
  let body: z.infer<typeof input>;
  try { body = input.parse(await request.json()); } catch { return fail("Invalid generation request"); }
  const appSettings = getAppSettings().settings;
  const preset = appSettings.loreGeneratorPresetId ? getPreset(appSettings.loreGeneratorPresetId) : undefined;
  const modelRef = appSettings.loreGeneratorModel ?? preset?.model ?? { connectionId: story.connectionId ?? null, modelId: story.modelId };
  let resolved: ReturnType<typeof resolveModel>;
  try { resolved = resolveModel(modelRef); } catch (cause) { return fail(cause instanceof Error ? cause.message : "Model unavailable", 400); }
  const { provider, model } = resolved;
  const rawSettings = preset?.settings ?? story.generationSettings ?? {};
  const cleaned = Object.fromEntries(Object.entries(rawSettings).filter(([key, value]) => value !== null && value !== undefined && Object.hasOwn(generationSettingsSchema.shape, key)));
  const parsedSettings = generationSettingsSchema.safeParse(cleaned);
  const baseSettings = parsedSettings.success ? parsedSettings.data : {};
  const settings = {
    ...(baseSettings.temperature !== undefined ? { temperature: baseSettings.temperature } : {}),
    ...(baseSettings.topP !== undefined && model.capabilities.topP?.state !== "unsupported" ? { topP: baseSettings.topP } : {}),
    ...(baseSettings.presencePenalty !== undefined && model.capabilities.presencePenalty?.state !== "unsupported" ? { presencePenalty: baseSettings.presencePenalty } : {}),
    ...(baseSettings.frequencyPenalty !== undefined && model.capabilities.frequencyPenalty?.state !== "unsupported" ? { frequencyPenalty: baseSettings.frequencyPenalty } : {}),
    ...(baseSettings.topK !== undefined && model.capabilities.topK?.state === "supported" ? { topK: baseSettings.topK } : {}),
    ...(baseSettings.minP !== undefined && model.capabilities.minP?.state === "supported" ? { minP: baseSettings.minP } : {}),
    ...(baseSettings.repetitionPenalty !== undefined && model.capabilities.repetitionPenalty?.state === "supported" ? { repetitionPenalty: baseSettings.repetitionPenalty } : {}),
    ...(baseSettings.outputLimit !== undefined ? { outputLimit: Math.min(baseSettings.outputLimit, model.maxOutputTokens) } : {}),
  };
  let prompt: string;
  try {
    const terms = body.context.loreSearch.split(",").map((term) => term.trim().toLocaleLowerCase()).filter(Boolean);
    const book = lorebook(storyId), categories = new Map(book.categories.map((category) => [category.id, category]));
    const selectedLore = terms.length ? book.entries.filter((entry) => !entry.hidden && entry.enabled && (!entry.categoryId || categories.get(entry.categoryId)?.enabled) && terms.some((term) => `${entry.name} ${entry.keys.join(" ")}`.toLocaleLowerCase().includes(term))).slice(0, 20) : [];
    const contextParts = [
      body.context.memory ? `[Memory]\n${story.memory.slice(-2_500)}` : "",
      body.context.authorsNote ? `[Author's Note]\n${story.authors_note.slice(-2_500)}` : "",
      body.context.story ? `[Story]\n${documentText(resolvedDocument(storyId), { forContext: true }).slice(-2_500)}` : "",
      ...selectedLore.map((entry) => `[Lore: ${entry.name}]\n${entry.text.slice(0, 2_500)}`),
    ].filter(Boolean);
    const maxPromptChars = Math.max(8_000, Math.min(60_000, Math.floor(model.contextTokens * 2.5)));
    const maxCurrentChars = Math.max(2_000, Math.floor(maxPromptChars * 0.5));
    const currentText = body.currentText.length > maxCurrentChars ? body.currentText.slice(-maxCurrentChars) : body.currentText;
    const rawPrompt = [`Generate ${body.generationType} lorebook text.`, `Request: ${body.input}`, currentText ? `Current entry text:\n${currentText}` : "", contextParts.join("\n\n")].filter(Boolean).join("\n\n");
    prompt = rawPrompt.length > maxPromptChars ? rawPrompt.slice(0, maxPromptChars) : rawPrompt;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Could not load story context";
    return fail(message, message === "Story not found" ? 404 : 400);
  }
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (request.signal.aborted) stop(); else request.signal.addEventListener("abort", stop);
  const encoder = new TextEncoder(), keepAlive = encoder.encode(": keep-alive\n\n");
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (data: unknown) => {
        if (abort.signal.aborted) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`)); } catch {}
      };
      const timer = setInterval(() => { if (!abort.signal.aborted) try { controller.enqueue(keepAlive); } catch {} }, 15_000);
      (timer as { unref?: () => void }).unref?.();
      try {
        for await (const chunk of provider.stream({ kind: "lore", model, messages: [{ role: "user", content: prompt }], settings }, abort.signal)) {
          if (abort.signal.aborted) break;
          if (chunk.type === "delta") emit({ type: "delta", text: chunk.text });
        }
        emit({ type: "done" });
      } catch (cause) {
        if (!abort.signal.aborted) emit({ type: "error", error: cause instanceof Error ? cause.message : "Generation failed" });
      } finally {
        clearInterval(timer);
        request.signal.removeEventListener("abort", stop);
        try { controller.close(); } catch {}
      }
    },
    cancel() { stop(); },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
}
