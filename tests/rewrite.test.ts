import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { cleanRewrite, DEFAULT_REWRITE_ACTIONS, joinRewriteParts, PART_WORDS, readRewriteResponse, rewriteActions, rewriteMessages, rewriteParts, wordCount, type RewriteProgress } from "@/lib/rewrite/actions";
import type { GenerationRequest } from "@/lib/ai/provider";
import { Transform } from "@tiptap/pm/transform";
import { textStudioSchema } from "@/lib/editor/schema";
import { rewriteReplacement } from "@/lib/rewrite/apply";

describe("rewrite prompts", () => {
  it("offers Condense with three increasing strengths until a story customizes them", () => {
    expect(rewriteActions({})).toBe(DEFAULT_REWRITE_ACTIONS);
    expect(DEFAULT_REWRITE_ACTIONS[0].levels.map((level) => level.label)).toEqual(["A little", "Quite a bit", "A lot"]);
    const custom = [{ id: "expand", label: "Expand", levels: [{ id: "more", label: "More", prompt: "Expand it." }] }];
    expect(rewriteActions({ rewriter: { actions: custom } })).toEqual(custom);
    expect(rewriteActions({ rewriter: { actions: "broken" } })).toBe(DEFAULT_REWRITE_ACTIONS);
  });

  it("sends the passage, then the level prompt as the instruction after it, with the passage's word count filled in", () => {
    const messages = rewriteMessages({ id: "a", label: "A", prompt: "Cut {{words}} words to {{words}}." }, "One two three.");
    expect(messages).toEqual([{ role: "user", content: "One two three.\n\n---\n\nCut 3 words to 3.\n\nThe passage is one paragraph. Reply with exactly one paragraph, with no line breaks." }]);
  });

  it("gives Quite a bit a calculated half-length target and a tighter upper budget", () => {
    const level = DEFAULT_REWRITE_ACTIONS[0].levels.find((item) => item.id === "condense-quite")!;
    const [instruction] = rewriteMessages(level, "word ".repeat(3_137).trim());
    expect(instruction.content).toContain("3137-word passage in about 1569 words");
    expect(instruction.content).toContain("Do not exceed 1725 words.");
    expect(instruction.content).not.toContain("{{");
  });

  it("expands custom percentage budgets without rounding a short passage to zero", () => {
    const level = { id: "custom", label: "Custom", prompt: "From {{words}} words, aim for {{words:37.5%}} and at most {{words:50%}} in {{paragraphs}} paragraphs." };
    expect(rewriteMessages(level, "one two three four five six seven eight")[0].content).toMatch(/\n---\n\nFrom 8 words, aim for 3 and at most 4 in 1 paragraphs\./);
    expect(rewriteMessages(level, "one")[0].content).toMatch(/\n---\n\nFrom 1 words, aim for 1 and at most 1 in 1 paragraphs\./);
  });

  it("numbers a passage's paragraphs and asks for the same count back, even under a custom prompt", () => {
    const messages = rewriteMessages({ id: "a", label: "A", prompt: "Keep {{paragraphs}} paragraphs." }, "One.\n\nTwo.\n Three.");
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toMatch(/^\[1\] One\.\n\[2\] Two\.\n\[3\] Three\.\n\n---\n\nKeep 3 paragraphs\.\n\nThe passage has 3 paragraphs, .*exactly 3 paragraphs/);
  });

  it("unwraps replies the model fenced or quoted as a whole", () => {
    expect(cleanRewrite("```text\nShorter prose.\n```", "Longer prose.")).toBe("Shorter prose.");
    expect(cleanRewrite("“Shorter prose.”", "Longer prose.")).toBe("Shorter prose.");
    expect(cleanRewrite("\"Go,\" she said. \"Now.\"", "Longer prose.")).toBe("\"Go,\" she said. \"Now.\"");
  });

  it("joins a reply the model split into paragraphs when the passage was one", () => {
    expect(cleanRewrite("First part.\n\nSecond part.\n Third part.", "One long paragraph.")).toBe("First part. Second part. Third part.");
  });

  it("rebuilds the passage's paragraphs from a numbered reply", () => {
    expect(cleanRewrite("[1] Alpha,\n\nstill alpha.\n[2] Beta.", "One.\nTwo.")).toBe("Alpha, still alpha.\nBeta.");
    expect(cleanRewrite("```\n[1] Alpha. [2] Beta.\n```", "One.\nTwo.")).toBe("Alpha. [2] Beta.");
    expect(cleanRewrite("[1] Alpha.\n[3] Beta.", "One.\nTwo.")).toBe("Alpha.\nBeta.");
    expect(cleanRewrite("[1] Alpha.\n[2] Beta.\n[3] Gamma.", "One.\nTwo.")).toBe("Alpha.\nBeta.\nGamma.");
  });

  it("keeps the quotes of a passage that is itself one quoted line", () => {
    expect(cleanRewrite("\"I'll be there.\"", "\"I'll be there soon, I promise.\"")).toBe("\"I'll be there.\"");
    expect(cleanRewrite("“Run.”", "“Run, now.”")).toBe("“Run.”");
  });
});

describe("rewrite parts", () => {
  it("keeps a passage of up to a part's length whole", () => {
    expect(rewriteParts("One.\n\n Two.")).toEqual([{ text: "One.\nTwo.", paragraphs: [0, 1] }]);
    const scene = "She walks to the door. ".repeat(PART_WORDS / 5).trim();
    expect(rewriteParts(scene)).toEqual([{ text: scene, paragraphs: [0] }]);
  });

  it("cuts one long paragraph at sentence ends into parts of about equal length", () => {
    const sentences = Array.from({ length: 870 }, (_, index) => index % 3 ? `She walks to door ${index} and opens it slowly.` : `"Wait," he says.`);
    const paragraph = sentences.join(" "), parts = rewriteParts(paragraph);
    expect(wordCount(paragraph)).toBeGreaterThan(6_000);
    expect(parts).toHaveLength(Math.ceil(wordCount(paragraph) / PART_WORDS));
    for (const part of parts) {
      expect(part.paragraphs).toEqual([0]);
      expect(wordCount(part.text)).toBeGreaterThan(PART_WORDS * .8);
      expect(wordCount(part.text)).toBeLessThanOrEqual(PART_WORDS * 1.05);
      expect(part.text).toMatch(/^(She|"Wait)/);
      expect(part.text).toMatch(/[."]$/);
    }
    expect(parts.map((part) => part.text).join(" ")).toBe(paragraph);
  });

  it("cuts a sentence longer than a part between words", () => {
    const parts = rewriteParts("a ".repeat(2_500).trim());
    expect(parts.map((part) => wordCount(part.text))).toEqual([1_000, 1_000, 500]);
  });

  it("groups whole paragraphs into parts and splits only the ones too long for one", () => {
    const short = (word: string) => `${word} `.repeat(400).trim(), long = "Long. ".repeat(1_500).trim();
    const parts = rewriteParts([short("x"), short("y"), short("z"), long].join("\n"));
    expect(parts.map((part) => part.paragraphs)).toEqual([[0, 1], [2], [3], [3]]);
    expect(parts[0].text).toBe(`${short("x")}\n${short("y")}`);
  });

  it("joins the pieces of a split paragraph back into one", () => {
    const parts = [{ text: "x", paragraphs: [0] }, { text: "y\nz", paragraphs: [0, 1] }];
    expect(joinRewriteParts(parts, ["A.", "B.\nC."])).toBe("A. B.\nC.");
    // A part whose reply lost a line keeps what it got, and the dialog warns that the paragraph count changed.
    expect(joinRewriteParts(parts, ["A.", "B and C."])).toBe("A.\nB and C.");
  });
});

describe("rewrite replacement", () => {
  const paragraph = (text: string) => textStudioSchema.nodes.paragraph.create(null, textStudioSchema.text(text));
  const doc = textStudioSchema.nodes.doc.create(null, [paragraph("Alpha one."), paragraph("Beta two."), paragraph("Gamma three.")]);
  const beta = 13;
  const replaced = (from: number, to: number, text: string) => {
    const replacement = rewriteReplacement(doc, from, to, text)!, transform = new Transform(doc);
    transform.replace(replacement.from, replacement.to, replacement.slice);
    return transform.doc.content.content.map((node) => node.textContent);
  };

  it("keeps the spaces and paragraph breaks at the edges of the selection", () => {
    expect(replaced(beta, beta + 5, "BETA")).toEqual(["Alpha one.", "BETA two.", "Gamma three."]);
    expect(replaced(beta - 2, beta + 4, "BETA")).toEqual(["Alpha one.", "BETA two.", "Gamma three."]);
  });

  it("joins a multi-paragraph rewrite to the text around a partial selection", () => {
    expect(replaced(beta + 5, beta + 8, "X.\nY.")).toEqual(["Alpha one.", "Beta X.", "Y..", "Gamma three."]);
    expect(replaced(1, beta + 9, "Merged.")).toEqual(["Merged.", "Gamma three."]);
    expect(replaced(beta, beta + 9, "X.\nY.")).toEqual(["Alpha one.", "X.", "Y.", "Gamma three."]);
  });

  it("has nothing to replace in a whitespace-only selection or with an empty rewrite", () => {
    expect(rewriteReplacement(doc, beta + 4, beta + 5, "Word")).toBeNull();
    expect(rewriteReplacement(doc, beta, beta + 4, " \n ")).toBeNull();
  });
});

describe("rewrite API", () => {
  let directory = "";
  const sent: GenerationRequest[] = [];
  let replies: string[] = [];
  let contextTokens: number | undefined;
  beforeEach(() => {
    replies = [];
    contextTokens = undefined;
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-rewrite-"));
    vi.stubEnv("DATABASE_URL", `file:${path.join(directory, "rewrite.sqlite")}`);
    sent.length = 0;
    vi.doMock("@/lib/ai/provider", async (load) => {
      const actual = await load<typeof import("@/lib/ai/provider")>();
      // The demo model counts no request text, so this one counts it with cl100k like a hosted backend.
      const model = { ...actual.demoModel, backendKind: "openai" as const, profile: { tokenizerId: "cl100k_base" } };
      return { ...actual, resolveModel: () => ({ model: contextTokens ? { ...model, contextTokens } : model, provider: { listModels: () => [], async *stream(request: GenerationRequest) { sent.push(request); yield { type: "delta" as const, text: replies.shift() ?? "```\nShort.\n```" }; yield { type: "finish" as const, finishReason: "stop" }; } } }) };
    });
  });
  afterEach(() => {
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    vi.doUnmock("@/lib/ai/provider");
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(directory, { recursive: true, force: true });
  });

  async function post(storyId: string, body: unknown) {
    const { POST } = await import("@/app/api/stories/[storyId]/rewrite/route");
    const request = new NextRequest(`http://localhost/api/stories/${storyId}/rewrite`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return POST(request, { params: Promise.resolve({ storyId }) });
  }

  it("rewrites with the story's own prompt for the chosen level", async () => {
    const stories = await import("@/db/repositories/stories");
    let story = stories.createStory({ title: "Rewrite" });
    story = stories.updateStory(story.id, story.revision, { contextSettings: { rewriter: { actions: [{ id: "condense", label: "Condense", levels: [{ id: "tiny", label: "Tiny", prompt: "Shrink {{words}} words." }] }] } } });
    const response = await post(story.id, { actionId: "condense", levelId: "tiny", text: "A long and winding passage." });
    expect(response.status).toBe(200);
    expect(await readRewriteResponse(response)).toEqual({ text: "Short.", finishReason: "stop" });
    expect(sent[0]).toMatchObject({ kind: "rewrite", messages: [{ role: "user", content: expect.stringMatching(/^A long and winding passage\.\n\n---\n\nShrink 5 words\.\n\n/) }] });
  });

  it("asks once more when the reply has a different paragraph count, then shows what it got", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    replies = ["[1] Only one.", "[1] First.\n[2] Second."];
    expect(await readRewriteResponse(await post(story.id, { actionId: "condense", levelId: "condense-quite", text: "One.\nTwo." }))).toEqual({ text: "First.\nSecond.", finishReason: "stop" });
    expect(sent).toHaveLength(2);
    sent.length = 0;
    replies = ["[1] Only one.", "Still one."];
    expect(await readRewriteResponse(await post(story.id, { actionId: "condense", levelId: "condense-quite", text: "One.\nTwo." }))).toEqual({ text: "Still one.", finishReason: "stop" });
    expect(sent).toHaveLength(2);
  });

  it("rejects unknown levels and empty passages without calling the model", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    expect((await post(story.id, { actionId: "condense", levelId: "missing", text: "Text." })).status).toBe(404);
    expect((await post(story.id, { actionId: "condense", levelId: "condense-little", text: "   " })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("explains which part of a request was invalid", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    expect(await (await post(story.id, { actionId: "condense", levelId: "condense-little", text: " \n " })).json()).toEqual({ error: "The selection has no story text to rewrite." });
    expect(await (await post(story.id, { actionId: "", levelId: "condense-little", text: "Text." })).json()).toEqual({ error: "Invalid rewrite request" });
  });

  it("rewrites a long passage in parts, each with its own word budget, and joins them into its paragraph", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    // About the size of a 17,000-word scene in one paragraph, well past the 50,000 characters the rewriter used to stop at.
    const passage = "Mara wakes before dawn and walks down to the quiet harbor.  ".repeat(1_600).trim();
    expect(passage.length).toBeGreaterThan(80_000);
    const response = await post(story.id, { actionId: "condense", levelId: "condense-quite", text: passage }), progress: RewriteProgress[] = [];
    expect(response.status).toBe(200);
    expect((await readRewriteResponse(response, (value) => progress.push(value))).text).toBe(Array(18).fill("Short.").join(" "));
    expect(sent).toHaveLength(18);
    for (const request of sent) {
      const [part, instruction] = request.messages[0].content.split("\n\n---\n\n");
      expect(part).toMatch(/^Mara wakes.*harbor\.$/);
      expect(instruction).toContain(`this ${wordCount(part)}-word passage in about ${Math.round(wordCount(part) / 2)} words`);
    }
    expect(progress[0]).toEqual({ done: 0, total: 18 });
    expect(progress.at(-1)).toEqual({ done: 18, total: 18 });
  });

  it("reports the error when one part of a long passage fails", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    replies = ["Short.", ""];
    const result = await readRewriteResponse(await post(story.id, { actionId: "condense", levelId: "condense-quite", text: "a ".repeat(3_000).trim() }));
    expect(result).toEqual({ error: "The model returned no text." });
  });

  it("keeps the connection alive while the model writes, then sends the result or the error", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    const response = await post(story.id, { actionId: "condense", levelId: "condense-little", text: "A long and winding passage." });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const body = await response.text();
    expect(body.startsWith(": keep-alive\n\n")).toBe(true);
    expect(body.trimEnd().endsWith('data: {"text":"Short.","finishReason":"stop"}')).toBe(true);
    replies = [""];
    expect(await readRewriteResponse(await post(story.id, { actionId: "condense", levelId: "condense-little", text: "A long and winding passage." }))).toEqual({ error: "The model returned no text." });
  });

  it("refuses a passage that leaves the model no room to reply, without calling it", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    contextTokens = 600;
    const response = await post(story.id, { actionId: "condense", levelId: "condense-little", text: "a ".repeat(2_000).trim() });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/too long for the model's context/);
    expect(sent).toHaveLength(0);
  });

  it("caps the reply at the context left beside the passage", async () => {
    const story = (await import("@/db/repositories/stories")).createStory({ title: "Rewrite" });
    expect((await readRewriteResponse(await post(story.id, { actionId: "condense", levelId: "condense-little", text: "a ".repeat(4_000).trim() }))).text).toBe("Short. Short. Short. Short.");
    expect(sent.map((request) => request.settings.outputLimit)).toEqual([256, 256, 256, 256]);
    contextTokens = 1_250;
    expect((await readRewriteResponse(await post(story.id, { actionId: "condense", levelId: "condense-little", text: "a ".repeat(950).trim() }))).text).toBe("Short.");
    expect(sent[4].settings.outputLimit).toBeGreaterThan(0);
    expect(sent[4].settings.outputLimit).toBeLessThan(256);
  });
});
