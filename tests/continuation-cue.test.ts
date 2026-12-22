import { describe, expect, it } from "vitest";
import { buildContext } from "@/lib/context/build-context";
import { continuationCue, DIALOGUE_CUE, SENTENCE_CUE } from "@/lib/context/continuation-cue";
import { cachedEncoding, countTokens } from "@/lib/ai/encodings";

describe("continuation cue", () => {
  it("tells a reply to finish a line of dialogue the story stops inside, even one that reads as a whole line", () => {
    expect(continuationCue(`She folds the map away. He then says "Let's get you out of this`)).toBe(DIALOGUE_CUE);
    expect(continuationCue(`He leans over the desk and says "You knew it. Admit`)).toBe(DIALOGUE_CUE);
    expect(continuationCue(`She says "Get up.`)).toBe(DIALOGUE_CUE);
    expect(continuationCue(`She whispers “Come here `)).toBe(DIALOGUE_CUE);
    expect(continuationCue(`He turns and says "`)).toBe(DIALOGUE_CUE);
  });

  it("tells a reply to finish a sentence that has no closing punctuation yet", () => {
    expect(continuationCue("She steps out as she checks the lock on the gate")).toBe(SENTENCE_CUE);
    expect(continuationCue("Her knuckles go white on ")).toBe(SENTENCE_CUE);
    expect(continuationCue("She wakes up rested (mainly due to the quiet rain)")).toBe(SENTENCE_CUE);
    expect(continuationCue(`He hears Hrothgar say "Enter"`)).toBe(SENTENCE_CUE);
    // An open quote on an earlier line of the paragraph does not carry over.
    expect(continuationCue(`He says "Wait\nShe walks to the door and`)).toBe(SENTENCE_CUE);
  });

  it("says nothing when the story ends a sentence, is empty, or ends on a comment, chapter break, or title", () => {
    for (const ending of [`Owen smiles and says "I told you."`, "The door opens.", "Really?!", "She waits…", "(She knows.)", `She whispers “Come here.”`, "", "   ", "## fix this later", "***", "[ Chapter Two ]"])
      expect(continuationCue(ending), ending).toBe("");
  });

  it("goes last in the prompt, after the private notes and the story's last words, with its room set aside before the story is fitted", async () => {
    const line = `He then says "Let's get you out of this`, storyText = `${Array.from({ length: 40 }, (_, index) => `Line ${index} of the story goes here.`).join("\n")}\n${line}`;
    const context = await buildContext({ model: { contextTokens: 300, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText, memory: "", authorsNote: "", notes: "- He owes her.", cue: DIALOGUE_CUE, mode: "storyteller", modelId: "demo", currentStep: 0, activationSeed: 1 });
    const narrative = context.messages[1].content, span = context.viewer!.spans.find((item) => item.kind === "cue")!;
    expect(narrative.endsWith(`${line}\n\n${DIALOGUE_CUE}`)).toBe(true);
    expect(narrative.indexOf("[Private notes]")).toBeLessThan(narrative.indexOf(line));
    expect(narrative.slice(span.from, span.to)).toBe(DIALOGUE_CUE);
    // The story is trimmed so the cue fits: the whole request stays inside the context left after the output.
    const encoding = cachedEncoding("cl100k_base"), sent = countTokens(encoding, "system") + countTokens(encoding, narrative);
    expect(narrative).not.toContain("Line 0 ");
    expect(sent).toBeLessThanOrEqual(300 - 32);
    expect(context.usedTokens + context.remainingTokens).toBe(context.availableTokens);
  });
});
