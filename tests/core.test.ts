import { describe, expect, it } from "vitest";
import type { LoreCategory, LoreEntry, LorePlacement } from "@/domain/models";
import { buildContext, defaultPlacements } from "@/lib/context/build-context";
import { documentText } from "@/lib/editor/history";
import { activateLore, seedFromString } from "@/lib/lorebook/activation";
import { demoModel, openAiBody, resolveModel } from "@/lib/ai/provider";
import { readSseEvents } from "@/lib/ai/sse";
import { formatAdventureInput } from "@/lib/editor/adventure";

const baseInput = { storyText: "Mara sees a signal at the cafe.", memoryText: "", authorsNoteText: "", modelId: "demo", mode: "storyteller", currentStep: 0, activationSeed: seedFromString("activation") };
function entry(overrides: Partial<LoreEntry> & Pick<LoreEntry, "id" | "name">): LoreEntry {
  return { categoryId: null, position: 0, enabled: true, hidden: false, alwaysOn: false, cascadeActivation: false, text: "fact", keys: [], searchRange: 1_000, placement: null, conditions: [], phraseBiasGroups: [], createdAt: 0, updatedAt: 0, ...overrides };
}
function category(overrides: Partial<LoreCategory> & Pick<LoreCategory, "id" | "name">): LoreCategory {
  return { entryHeader: "", enabled: true, collapsed: false, useCategoryDefaults: false, createSubcontext: false, defaultPlacement: null, subcontextPlacement: null, categoryBiasGroups: [], position: 0, createdAt: 0, updatedAt: 0, ...overrides };
}
const tokenPlacement = (tokenBudget: number): LorePlacement => ({ ...defaultPlacements.lore, tokenBudget: { unit: "tokens", value: tokenBudget } });

describe("lore activation", () => {
  it("keeps sticky entries active without a key match and reports which entries a key activated", () => {
    const entries = [entry({ id: "cafe", name: "Cafe", keys: ["cafe"] }), entry({ id: "dock", name: "Dock", keys: ["dock"] }), entry({ id: "keyless", name: "Keyless", conditions: [{ type: "true" }] })];
    const result = activateLore(entries, [], { ...baseInput, stickyIds: new Set(["dock", "keyless"]) });
    expect(result.activeEntries.map((item) => item.id).sort()).toEqual(["cafe", "dock", "keyless"]);
    expect(result.traces.find((trace) => trace.entryId === "dock")?.activationReason).toBe("sticky");
    // Only key matches feed the next send's sticky set, so stickiness expires instead of renewing itself.
    expect(result.keyActivatedIds).toEqual(["cafe"]);
  });
  it("lets the story search range replace each entry's own range", () => {
    const entries = [entry({ id: "far", name: "Far", keys: ["lighthouse"], searchRange: 20 })];
    const storyText = `The lighthouse. ${"x".repeat(100)}`;
    expect(activateLore(entries, [], { ...baseInput, storyText }).activeEntries).toHaveLength(0);
    expect(activateLore(entries, [], { ...baseInput, storyText, searchRange: 500 }).activeEntries).toHaveLength(1);
  });
  it("activates a keyless True condition and reports evidence", () => {
    const result = activateLore([entry({ id: "true", name: "True", conditions: [{ type: "true" }] })], [], baseInput);
    expect(result.activeEntries.map((item) => item.id)).toEqual(["true"]);
    expect(result.traces[0].activationReason).toBe("advanced conditions true");
  });
  it("uses OR logic for keys and top-level advanced conditions", () => {
    const entries = [entry({ id: "key", name: "Key", keys: ["Mara"], conditions: [{ type: "random", chance: 0 }] }), entry({ id: "condition", name: "Condition", keys: ["missing"], conditions: [{ type: "true" }] })];
    expect(activateLore(entries, [], baseInput).activeEntries.map((item) => item.id)).toEqual(["key", "condition"]);
  });
  it("gates disabled entries and categories but not hidden entries", () => {
    const entries = [entry({ id: "disabled", name: "Disabled", alwaysOn: true, enabled: false }), entry({ id: "category", name: "Category", alwaysOn: true, categoryId: "off" }), entry({ id: "hidden", name: "Hidden", alwaysOn: true, hidden: true })];
    const result = activateLore(entries, [category({ id: "off", name: "Off", enabled: false })], baseInput);
    expect(result.activeEntries.map((item) => item.id)).toEqual(["hidden"]);
    expect(result.traces.map((item) => item.activationReason)).toEqual(["disabled", "category disabled", "always on"]);
  });
  it("cascades keys through memory and active lore without extending story range", () => {
    const entries = [entry({ id: "source", name: "Source", alwaysOn: true, text: "compass" }), entry({ id: "cascade", name: "Cascade", keys: ["compass"], cascadeActivation: true }), entry({ id: "short", name: "Short", keys: ["Mara"], searchRange: 1 })];
    expect(activateLore(entries, [], { ...baseInput, memoryText: "compass", storyText: "Mara" }).activeEntries.map((item) => item.id)).toEqual(["source", "cascade"]);
  });
  it("evaluates nested boolean conditions and seeded random boundaries", () => {
    const nested = entry({ id: "nested", name: "Nested", conditions: [{ type: "and", children: [{ type: "true" }, { type: "not", condition: { type: "random", chance: 0 } }, { type: "or", children: [{ type: "random", chance: 0 }, { type: "true" }] }] }] });
    const random = [entry({ id: "zero", name: "Zero", conditions: [{ type: "random", chance: 0 }] }), entry({ id: "half", name: "Half", conditions: [{ type: "random", chance: 50 }] }), entry({ id: "full", name: "Full", conditions: [{ type: "random", chance: 100 }] })];
    expect(activateLore([nested], [], baseInput).activeEntries).toHaveLength(1);
    expect(activateLore(random, [], baseInput)).toEqual(activateLore(random, [], baseInput));
    expect(activateLore(random, [], baseInput).activeEntries.map((item) => item.id)).toContain("full");
    expect(activateLore(random, [], baseInput).activeEntries.map((item) => item.id)).not.toContain("zero");
  });
});

describe("text adventure formatting",()=>{
  it("formats shorthand actions and spoken questions",()=>{
    expect(formatAdventureInput("x book","DO")).toEqual({text:"You examine the book.",mode:"DO",open:false});
    expect(formatAdventureInput("Who are you?","SAY")).toEqual({text:'You ask "Who are you?"',mode:"SAY",open:false});
  });
  it("renders action blocks differently for readers and model context",()=>{
    const document={type:"doc",content:[{type:"adventureAction",attrs:{mode:"DO",open:false},content:[{type:"text",text:"You examine the book."}]}]};
    expect(documentText(document)).toBe("You examine the book.");
    expect(documentText(document,{forContext:true})).toBe("> You examine the book.");
  });
});
describe("context", () => {
  it("preserves readable ProseMirror paragraphs and hard breaks", () => {
    expect(documentText({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "First" }, { type: "hardBreak" }, { type: "text", text: "line" }] }, { type: "paragraph", content: [{ type: "text", text: "Second." }] }] })).toBe("First\nline\nSecond.");
  });
  it("preserves linked text from ProseMirror documents", () => {
    expect(documentText({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Text Studio", marks: [{ type: "link", attrs: { href: "https://example.test" } }] }] }] })).toBe("Text Studio");
  });
  it("includes categorized lore in the budgeted narrative and traces every entry", async () => {
    const context = await buildContext({ model: { contextTokens: 4_096, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText: "Elias enters.", memory: "", authorsNote: "", mode: "storyteller", modelId: "demo", currentStep: 1, activationSeed: 1, lorebook: { categories: [category({ id: "characters", name: "Characters", entryHeader: "[Characters]" })], entries: [entry({ id: "elias", name: "Elias", categoryId: "characters", keys: ["Elias"], text: "Elias carries a silver compass." }), entry({ id: "idle", name: "Idle" }), entry({ id: "trim", name: "Trim", alwaysOn: true, text: "One. Two. Three. Four. Five. Six. Seven. Eight.", placement: tokenPlacement(8) }), entry({ id: "empty", name: "Empty", alwaysOn: true, text: "must not appear", placement: tokenPlacement(0) })] } });
    expect(context.messages.find((message) => message.role === "user")?.content).toContain("[Characters]\nElias carries a silver compass.");
    expect(context.loreTrace).toHaveLength(4);
    expect(context.loreTrace.map((item) => item.inclusionReason)).toEqual(["included", "inactive", "trimmed", "budget exhausted"]);
    expect(context.trace.some((item) => item.id === "elias")).toBe(true);
  });
  it("opens each lorebook entry with a ---- line between blank lines", async () => {
    const context = await buildContext({ model: { contextTokens: 4_096, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText: "Mara meets Elias.", memory: "", authorsNote: "", mode: "storyteller", modelId: "demo", currentStep: 1, activationSeed: 1, lorebook: { categories: [], entries: [entry({ id: "a", name: "Mara", position: 0, keys: ["Mara"], text: "Mara is a scout." }), entry({ id: "b", name: "Elias", position: 1, keys: ["Elias"], text: "Elias is a smith." })] } });
    expect(context.messages.find((message) => message.role === "user")?.content).toBe("----\nMara is a scout.\n\n----\nElias is a smith.\n\n***\nMara meets Elias.");
  });
  it("starts the story without a *** line when nothing comes before it", async () => {
    const context = await buildContext({ model: { contextTokens: 4_096, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText: "Mara meets Elias.", memory: "", authorsNote: "", mode: "storyteller", modelId: "demo", currentStep: 1, activationSeed: 1 });
    expect(context.messages.find((message) => message.role === "user")?.content).toBe("Mara meets Elias.");
  });
  it("orders lore by context order tier, keeping lorebook order inside a tier and unset entries last", async () => {
    const entries = [entry({ id: "a", name: "A", position: 0, alwaysOn: true, text: "A." }), entry({ id: "b", name: "B", position: 1, alwaysOn: true, text: "B.", contextOrder: 2 }), entry({ id: "c", name: "C", position: 2, alwaysOn: true, text: "C.", contextOrder: 1 }), entry({ id: "d", name: "D", position: 3, alwaysOn: true, text: "D.", contextOrder: 2 })];
    const context = await buildContext({ model: { contextTokens: 4_096, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText: "Story.", memory: "", authorsNote: "", mode: "storyteller", modelId: "demo", currentStep: 1, activationSeed: 1, lorebook: { categories: [], entries } });
    expect(context.messages.find((message) => message.role === "user")?.content).toBe("----\nC.\n\n----\nB.\n\n----\nD.\n\n----\nA.\n\n***\nStory.");
  });
  it("accounts for the available model budget", async () => {
    const context = await buildContext({ model: { contextTokens: 256, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText: "A short story.", memory: "Remember this.", authorsNote: "Tense.", mode: "storyteller", modelId: "demo", currentStep: 0, activationSeed: 1 });
    expect(context.usedTokens + context.remainingTokens).toBe(context.availableTokens);
    expect(context.trace.some((item) => item.name === "Memory")).toBe(true);
  });
  it("places memory first and author's note immediately before the final paragraph", async () => {
    const context=await buildContext({model:{contextTokens:1024,tokenizer:"cl100k_base"},outputLimit:32,systemPrompt:"system",prefill:"",storyText:"First paragraph.\nSecond paragraph.\nFinal paragraph.",memory:"The key is silver.",authorsNote:"Write in present tense.",mode:"storyteller",modelId:"demo",currentStep:0,activationSeed:1});
    const narrative=context.messages.find((message)=>message.role==="user")!.content;
    expect(narrative.indexOf("The key is silver.")).toBeLessThan(narrative.indexOf("First paragraph."));
    expect(narrative.indexOf("Write in present tense.")).toBeLessThan(narrative.indexOf("Final paragraph."));
    expect(narrative.indexOf("Write in present tense.")).toBeGreaterThan(narrative.indexOf("Second paragraph."));
  });
  it("puts sentence-placed lore before a sentence that does not cut into dialogue or a dialogue tag", async () => {
    const placement: LorePlacement = { ...defaultPlacements.lore, insertionOrder: -100, insertionPosition: -2, insertionType: "sentence" };
    const narrativeFor = async (storyText: string) => (await buildContext({ model: { contextTokens: 4_096, tokenizer: "cl100k_base" }, outputLimit: 32, systemPrompt: "system", prefill: "", storyText, memory: "", authorsNote: "", mode: "storyteller", modelId: "demo", currentStep: 0, activationSeed: 1, lorebook: { categories: [], entries: [entry({ id: "fact", name: "Fact", alwaysOn: true, text: "A fact.", placement })] } })).messages[1].content;
    expect(await narrativeFor(`Mara walks. Elias smiles as he says "That's great.  You are free to do anything just,`)).toBe(`Mara walks. \n\n----\nA fact.\n\nElias smiles as he says "That's great.  You are free to do anything just,`);
    expect(await narrativeFor(`Mara walks. Elias runs in. "Stop!" he yells as`)).toBe(`Mara walks. Elias runs in. \n\n----\nA fact.\n\n"Stop!" he yells as`);
  });
  it("accounts for wrappers and protects all-or-nothing reservations", async () => {
    const placement={...defaultPlacements.lore,prefix:"LONG WRAPPER ".repeat(8),suffix:" END",tokenBudget:{unit:"tokens" as const,value:30},reservedTokens:{unit:"tokens" as const,value:30},trimDirection:"none" as const};
    const context=await buildContext({model:{contextTokens:128,tokenizer:"cl100k_base"},outputLimit:32,systemPrompt:"system",prefill:"",storyText:"First.\nFinal.",memory:"",authorsNote:"",mode:"storyteller",modelId:"demo",currentStep:0,activationSeed:1,lorebook:{categories:[],entries:[entry({id:"protected",name:"Protected",alwaysOn:true,text:"This complete entry cannot be split.",placement})]}});
    expect(context.remainingTokens).toBeGreaterThanOrEqual(0);
    const trace=context.loreTrace.find((item)=>item.entryId==="protected")!;
    expect(trace.included).toBe(false);
    expect(context.messages.find((message)=>message.role==="user")!.content).not.toContain("This complete entry");
  });
  it("records exact source spans and stage message references during insertion", async () => {
    const context=await buildContext({model:{contextTokens:1024,tokenizer:"cl100k_base"},outputLimit:32,systemPrompt:"system",prefill:"prefill",storyText:"Repeated text.\nFinal.",memory:"Repeated text.",authorsNote:"",mode:"storyteller",modelId:"demo",currentStep:0,activationSeed:1,lorebook:{categories:[],entries:[entry({id:"secret",name:"Secret",alwaysOn:true,hidden:true,text:"Hidden phrase."})]}});
    const narrative=context.messages[1].content,spans=context.viewer!.spans.filter((span)=>span.messageIndex===1);
    expect(context.viewer!.stages.map((stage)=>stage.name)).toEqual(["Fixed","Narrative","Request"]);
    expect(context.viewer!.stages[0].messageIndexes).toEqual([0,2]);
    expect(spans.find((span)=>span.id==="memory")).toBeTruthy();
    expect(spans.find((span)=>span.id==="story")).toBeTruthy();
    expect(spans.find((span)=>span.id==="secret")).toMatchObject({kind:"lore",hidden:true});
    for(const span of spans)expect(narrative.slice(span.from,span.to).length).toBeGreaterThan(0);
    expect(narrative.slice(spans.find((span)=>span.id==="secret")!.from,spans.find((span)=>span.id==="secret")!.to)).toContain("Hidden phrase.");
  });
});
describe("SSE framing", () => {
  it("reconstructs CRLF and split multiline records", async () => {
    const encoder = new TextEncoder(), stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(encoder.encode("data: first\r")); controller.enqueue(encoder.encode("\ndata: second\r\n\r\ndata: final")); controller.close(); } });
    const events = [];
    for await (const event of readSseEvents(stream)) events.push(event);
    expect(events).toEqual([{ data: "first\nsecond" }, { data: "final" }]);
  });
});
describe("demo provider", () => { it("streams deterministic prose", async () => { const chunks: string[] = [], { provider: service } = resolveModel({connectionId:null,modelId:"demo"}), controller = new AbortController(); for await (const chunk of service.stream({ kind:"generation",model: service.listModels()[0], messages: [], settings: {} }, controller.signal)) if(chunk.type==="delta")chunks.push(chunk.text); expect(chunks.join("")).toBe("The door opened, and the room fell silent."); }); });
describe("request compilation", () => { it("maps runtime settings and caps output", () => { const model = {...demoModel,id:"m",backendKind:"llamacpp" as const,maxOutputTokens:512}; const body = openAiBody({ kind:"generation",model, messages: [], settings: { outputLimit: 4096, temperature: .7, topP: .9, topK: 0, minP:.12,repetitionPenalty:1.15,stop: ["END"] } }); expect(body.max_tokens).toBe(512); expect(body).toMatchObject({ model: "m", temperature: .7, top_p: .9, top_k:0,min_p:.12,repeat_penalty:1.15,stop: ["END"] }); expect(body).not.toHaveProperty("repetition_penalty"); expect(body).not.toHaveProperty("outputLimit"); }); });
