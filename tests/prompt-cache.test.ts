import { describe, expect, it } from "vitest";
import type { LoreEntry } from "@/domain/models";
import { buildContext, type BuiltContext } from "@/lib/context/build-context";
import { DIALOGUE_CUE } from "@/lib/context/continuation-cue";

function entry(overrides: Partial<LoreEntry> & Pick<LoreEntry, "id" | "name">): LoreEntry {
  return { categoryId: null, position: 0, enabled: true, hidden: false, alwaysOn: false, cascadeActivation: false, text: "fact", keys: [], searchRange: 1_000, placement: null, conditions: [], phraseBiasGroups: [], createdAt: 0, updatedAt: 0, ...overrides };
}
const summary = (text: string) => entry({ id: "summary", name: "Story Summary", position: 0, alwaysOn: true, text });
const mara = entry({ id: "mara", name: "Mara", position: 1, keys: ["Mara"], text: "Mara is a scout." });
const elias = entry({ id: "elias", name: "Elias", position: 2, keys: ["Elias"], text: "Elias is a smith." });
const defaults = { rebuildEvery: 15, evictAfter: 20, tailTokens: 2_000, rebuildRequest: 0 };

async function send(storyText: string, entries: LoreEntry[], previous: BuiltContext | null, sendIndex: number, options: { settings?: Partial<typeof defaults>; contextTokens?: number; searchRange?: number; authorsNote?: string; notes?: string; cue?: string } = {}) {
  return buildContext({
    model: { contextTokens: options.contextTokens ?? 4_096, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText, memory: "", authorsNote: options.authorsNote ?? "", notes: options.notes, cue: options.cue,
    mode: "storyteller", modelId: "demo", currentStep: sendIndex, activationSeed: 1, loreSearchRange: options.searchRange, lorebook: { categories: [], entries },
    promptCache: { settings: { ...defaults, ...options.settings }, previous: previous?.promptCache?.state ?? null, send: sendIndex },
  });
}
const narrative = (context: BuiltContext) => context.messages.find((message) => message.role === "user")!.content;
// Distinct sentences, about 430 characters in all, so a story runs past the 400 characters the prompt cache keeps after material it puts near the end.
const filler = (tag: string) => Array.from({ length: 10 }, (_, index) => `The ${tag} wind turns the mill sail ${index + 1} times.`).join(" ");
const ELIAS = "----\nElias is a smith.\n\n";
// A context whose prompt cache state has Elias placed at `offset` of `story`, as an earlier send could have left it.
const pinnedAt = (context: BuiltContext, offset: number, story: string) => ({ ...context, promptCache: { ...context.promptCache!, state: { ...context.promptCache!.state!, inStory: [{ id: "elias", offset, anchor: story.slice(offset, offset + 40) }] } } });

describe("prompt cache", () => {
  it("puts newly activated lore before the story's tail and keeps it there, so each send only changes the prompt after it", async () => {
    const entries = [summary("Summary one."), mara, elias];
    const first = await send(`Mara walks.\n${filler("north")}`, entries, null, 0);
    expect(first.promptCache?.status).toMatchObject({ rebuilt: true, reasons: ["first send"], poolEntries: 2, inStoryEntries: 0 });
    expect(first.promptCache?.state?.pool).toEqual(["summary", "mara"]);
    const second = await send(`Mara walks.\n${filler("north")}\nElias arrives. ${filler("east")}`, entries, first, 1), text = narrative(second);
    expect(second.promptCache?.status).toMatchObject({ rebuilt: false, inStoryEntries: 1 });
    expect(text.startsWith(narrative(first))).toBe(true);
    expect(text.endsWith(`Elias arrives. \n\n${ELIAS}${filler("east")}`)).toBe(true);
    const third = await send(`Mara walks.\n${filler("north")}\nElias arrives. ${filler("east")} Night falls.\nMorning comes.`, entries, second, 2);
    expect(third.promptCache?.status).toMatchObject({ rebuilt: false, inStoryEntries: 1 });
    expect(narrative(third).startsWith(text)).toBe(true);
  });

  it("puts material for the tail of a story shorter than the tail before the whole story", async () => {
    const first = await send("Mara walks.", [mara, elias], null, 0), second = await send("Mara walks.\nElias nods.", [mara, elias], first, 1, { notes: "- Elias owes her." });
    expect(narrative(second).endsWith(`***\n\n${ELIAS}[Private notes]\n- Elias owes her.\n\nMara walks.\nElias nods.`)).toBe(true);
  });

  it("finds an entry's place again after an edit before it, and moves the entry before the tail when its sentence is rewritten", async () => {
    const entries = [mara, elias], story = `Mara walks.\n${filler("north")}\nElias arrives. ${filler("east")}`, first = await send(`Mara walks.\n${filler("north")}`, entries, null, 0);
    const second = await send(story, entries, first, 1), placed = second.promptCache!.state!.inStory[0];
    const edited = await send(`${story.replace("Mara walks.", "Mara walks slowly.")} It rains.`, entries, second, 2);
    expect(edited.promptCache?.state?.inStory).toEqual([{ ...placed, offset: placed.offset + 7 }]);
    expect(narrative(edited)).toContain(`${ELIAS}${placed.anchor}`);
    const rewritten = await send(`Mara walks slowly.\n${filler("north")}\nElias limps in. ${filler("west")} It rains.`, entries, edited, 3);
    expect(narrative(rewritten).endsWith(`Elias limps in. \n\n${ELIAS}${filler("west")} It rains.`)).toBe(true);
    expect(rewritten.promptCache?.status).toMatchObject({ rebuilt: false, inStoryEntries: 1 });
  });

  it("keeps a line of dialogue the story stops inside whole after new lore, the Author's Note, and private notes, each set off by a blank line", async () => {
    const entries = [mara, elias], first = await send(`Mara walks.\n${filler("north")}`, entries, null, 0);
    const line = `Mara smiles as she says "That's great.  ${filler("east")} You are free to do anything just,`;
    const second = await send(`Mara walks.\n${filler("north")}\nElias nods. ${line}`, entries, first, 1, { authorsNote: "Keep it short.", notes: "- Elias owes her." });
    expect(narrative(second).endsWith(`Elias nods. \n\n${ELIAS}[Author's Note]\nKeep it short.\n\n[Private notes]\n- Elias owes her.\n\n${line}`)).toBe(true);
  });

  it("keeps the stretch after the notes as long with a continuation cue as without, so the next send can still reuse the server's cache", async () => {
    const line = `He then says "Let's get you out of this`, story = `${filler("north")}\n${filler("east")} ${line}`, notes = "- Elias owes her.";
    const plain = narrative(await send(story, [], null, 0, { notes })), cued = narrative(await send(story, [], null, 0, { notes, cue: DIALOGUE_CUE }));
    const afterNotes = (text: string) => text.slice(text.indexOf(notes) + notes.length).trimStart();
    expect(cued.endsWith(`${line}\n\n${DIALOGUE_CUE}`)).toBe(true);
    // The tail gives up the cue's length, a sentence at a time, so the notes sit closer to the story's end but no closer to the prompt's.
    expect(afterNotes(cued).length).toBeLessThan(afterNotes(plain).length + 45);
    expect(afterNotes(cued).indexOf(line)).toBeGreaterThan(0);
    expect(afterNotes(plain).length).toBeGreaterThanOrEqual(400);
  });
  it("moves lore an earlier send left inside a line of dialogue back to where its sentence starts", async () => {
    const entries = [mara, elias], first = await send("Mara walks.", entries, null, 0), opening = `Mara smiles as she says "That's great.  `;
    const story = `Mara walks.\nElias nods. ${opening}You are free to do anything just, as long as you keep the mask on." ${filler("east")}`;
    const second = await send(story, entries, first, 1), inside = story.indexOf("You are free");
    const third = await send(`${story} It rains.`, entries, pinnedAt(second, inside, story), 2);
    expect(narrative(third)).toContain(`Elias nods. \n\n${ELIAS}${opening}You are free`);
    expect(third.promptCache?.state?.inStory).toEqual([{ id: "elias", offset: story.indexOf(opening), anchor: story.slice(story.indexOf(opening), story.indexOf(opening) + 40) }]);
    expect(third.promptCache?.status).toMatchObject({ rebuilt: false, inStoryEntries: 1 });
  });

  it("moves lore an earlier send left inside the tail back before it, as when a reply is retried, with the private notes after it", async () => {
    const entries = [mara, elias], first = await send("Mara walks.", entries, null, 0), fragment = "Elias didn't know that Mara already took some ";
    const story = `Mara walks.\n${filler("north")} Elias nods. ${filler("east")} ${fragment}`, second = await send(story, entries, first, 1);
    const retried = await send(story, entries, pinnedAt(second, story.indexOf(fragment), story), 2, { notes: "- Elias owes her." }), text = narrative(retried);
    const tail = text.slice(text.lastIndexOf("[Private notes]\n- Elias owes her.\n\n") + "[Private notes]\n- Elias owes her.\n\n".length);
    expect(tail.length).toBeGreaterThanOrEqual(400);
    expect(tail.endsWith(fragment)).toBe(true);
    expect(text).toContain(`${ELIAS}[Private notes]`);
    expect(retried.promptCache?.state?.inStory[0].offset).toBe(story.length - tail.length);
  });

  it("holds always-on edits until a rebuild, and a rebuild request applies them", async () => {
    const first = await send("Mara walks.", [summary("Summary one."), mara], null, 0);
    const edited = await send("Mara walks.\nShe waits.", [summary("Summary two."), mara], first, 1);
    expect(narrative(edited)).toContain("Summary one.");
    expect(narrative(edited)).not.toContain("Summary two.");
    expect(edited.promptCache?.status.pendingEdits).toEqual(["Story Summary"]);
    const applied = await send("Mara walks.\nShe waits.", [summary("Summary two."), mara], edited, 2, { settings: { rebuildRequest: 1 } });
    expect(narrative(applied)).toContain("Summary two.");
    expect(applied.promptCache?.status).toMatchObject({ rebuilt: true, reasons: ["rebuild requested"], pendingEdits: [] });
  });

  it("keeps unused lore in the pool until a scheduled rebuild drops it and pools the new lore", async () => {
    const entries = [mara, elias], options = { settings: { rebuildEvery: 3, evictAfter: 2 }, searchRange: 20 };
    let context = await send("Mara walks.", entries, null, 0, options);
    for (const index of [1, 2]) context = await send(`Mara walks.\n${"Far away. ".repeat(index * 3)}\nElias works.`, entries, context, index, options);
    expect(context.promptCache?.status).toMatchObject({ rebuilt: false, inStoryEntries: 1 });
    expect(context.loreTrace.find((item) => item.entryId === "mara")).toMatchObject({ active: false, included: true, inclusionReason: "kept in the prompt cache pool" });
    context = await send(`Mara walks.\n${"Far away. ".repeat(9)}\nElias works.`, entries, context, 3, options);
    expect(context.promptCache?.status).toMatchObject({ rebuilt: true, reasons: ["3 sends since the last rebuild"], inStoryEntries: 0 });
    expect(context.promptCache?.state?.pool).toEqual(["elias"]);
    expect(narrative(context).indexOf("Elias is a smith.")).toBeLessThan(narrative(context).indexOf("***"));
  });

  it("rebuilds early once new lore passes the tail limit", async () => {
    const first = await send("Mara walks.", [mara, elias], null, 0, { settings: { tailTokens: 5 } });
    const second = await send("Mara walks.\nElias works.", [mara, elias], first, 1, { settings: { tailTokens: 5 } });
    expect(second.promptCache?.status).toMatchObject({ rebuilt: true, reasons: ["new lore in the story passed 5 tokens"], inStoryEntries: 0 });
    expect(second.promptCache?.state?.pool).toEqual(["mara", "elias"]);
  });

  it("rebuilds when a pooled entry is disabled", async () => {
    const first = await send("Mara walks.", [mara], null, 0);
    const second = await send("Mara walks.", [{ ...mara, enabled: false }], first, 1);
    expect(second.promptCache?.status).toMatchObject({ rebuilt: true, reasons: ["a placed entry was removed or moved after the story"], poolEntries: 0 });
    expect(narrative(second)).not.toContain("Mara is a scout.");
  });

  it("cuts at least a quarter of the story at once when it no longer fits, then keeps the same start", async () => {
    const lines = Array.from({ length: 80 }, (_, index) => `Line ${index} of the story goes here.`), options = { contextTokens: 600 };
    const first = await send(lines.join("\n"), [], null, 0, options), cut = first.promptCache!.state!.storyCutLines;
    expect(cut).toBeGreaterThanOrEqual(20);
    expect(narrative(first).startsWith(`Line ${cut} of the story`)).toBe(true);
    expect(first.promptCache?.status).toMatchObject({ rebuilt: true, storyCutLines: cut });
    const second = await send([...lines, "Line 80 of the story goes here."].join("\n"), [], first, 1, options);
    expect(second.promptCache?.state?.storyCutLines).toBe(cut);
    expect(narrative(second).startsWith(narrative(first))).toBe(true);
  });

  it("starts the cut over when the story has become shorter than it", async () => {
    const lines = Array.from({ length: 80 }, (_, index) => `Line ${index} of the story goes here.`), options = { contextTokens: 600 };
    const first = await send(lines.join("\n"), [], null, 0, options);
    const second = await send("A short story now.", [], first, 1, options);
    expect(narrative(second)).toBe("A short story now.");
    expect(second.promptCache?.status).toMatchObject({ rebuilt: true, reasons: ["the story became shorter than its cut"], storyCutLines: 0 });
  });
});
