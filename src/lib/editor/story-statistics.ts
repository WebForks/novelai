import type { JSONContent } from "@tiptap/core";
import type { ContextSettings } from "@/domain/models";
import { documentText, type StoredNode } from "./history";
import { textStudioSchema } from "./schema";

export type StatisticsHistoryNode = Pick<StoredNode, "id" | "parentId" | "kind">;
export type StoryStatisticsSnapshot = {
  story: { currentNodeId: string; contextSettings?: Pick<ContextSettings, "ephemeralEntries"> };
  document: JSONContent;
  nodes: StatisticsHistoryNode[];
};
export type StoryStatistics = {
  text: string;
  sections: number;
  lorebookEntries: number;
  ephemeralEntries: number;
  characters: number;
  userCharacters: number;
  aiCharacters: number;
  editedCharacters: number;
  paragraphs: number;
  currentStep: number;
  furthestStep: number;
  deadEnds: number;
  noRetryStreak: number;
  longestAbandonedBranch: number;
  mostRetries: number;
  averageRetries: number;
};
export type AdditionalStoryStatistics = {
  words: number;
  sentences: number;
  mostUsedWords: Array<{ word: string; count: number }>;
};

export const storyStatisticsTitles = {
  sections: "Populated top-level document blocks, including paragraphs, headings, lists and adventure actions. Empty or whitespace-only blocks are excluded.",
  lorebookEntries: "All saved lorebook entries, including disabled and hidden entries; categories are not entries.",
  ephemeralEntries: "All saved scheduled ephemeral entries, including entries not currently active.",
  characters: "Unicode code points in text, including spaces but excluding line and paragraph breaks. User + AI + Edits equals Characters.",
  userCharacters: "Prompt, user and unmarked text. Line and paragraph breaks are excluded.",
  aiCharacters: "Text carrying the AI origin mark. Line and paragraph breaks are excluded.",
  editedCharacters: "Text carrying the edited origin mark. Line and paragraph breaks are excluded.",
  paragraphs: "Populated paragraph nodes, including paragraphs within lists or quotes. Headings, adventure actions and hard line breaks are not paragraphs.",
  currentStep: "Generation nodes on the path to the current version. Root, user edits and user inputs do not add steps.",
  furthestStep: "Largest generation-only depth reached anywhere in the saved history tree.",
  deadEnds: "Terminal history branches outside the current path with at least one generation after they diverge. Unselected continuations also count when viewing an older version.",
  noRetryStreak: "Consecutive generation steps at the end of the current path with no alternative generation sharing the exact same parent. User edits and inputs are skipped.",
  longestAbandonedBranch: "Most generation steps after divergence from the current path on any other branch, including unselected continuations of an older version.",
  mostRetries: "Largest number of extra generation children of one exact history parent (generation children minus one). Edits are not retries.",
  averageRetries: "Average extra generation children per parent with at least one generation child, including parents with zero retries. These are Text Studio history metrics, not NovelAI counters.",
  words: "Word-like segments from Intl.Segmenter, including one- and two-letter words and numbers. Hard breaks and block boundaries separate words.",
  sentences: "Intl.Segmenter sentence boundaries, counted separately for each nonempty line; only segments containing letters or numbers count. A final unpunctuated sentence counts.",
  mostUsedWords: "Top three word-like segments by frequency, including short words and numbers; Unicode-normalized and case-insensitive. Ties are alphabetized.",
} satisfies Record<string, string>;

/** Counts actual origin-marked text; structural separators carry no authorship. */
export function calculateStoryStatistics(snapshot: StoryStatisticsSnapshot, lorebookEntries: number): StoryStatistics {
  const document = textStudioSchema.nodeFromJSON(snapshot.document);
  let sections = 0, paragraphs = 0, userCharacters = 0, aiCharacters = 0, editedCharacters = 0;
  document.forEach((block) => { if (block.textContent.trim()) sections++; });
  document.descendants((node) => {
    if (node.type.name === "paragraph" && node.textContent.trim()) paragraphs++;
    if (!node.isText || !node.text) return;
    let count = 0;
    for (const character of node.text) if (character !== "\r" && character !== "\n" && character !== "\u2028" && character !== "\u2029") count++;
    const origin = node.marks.find((mark) => mark.type.name === "origin")?.attrs.kind;
    if (origin === "ai") aiCharacters += count;
    else if (origin === "edited") editedCharacters += count;
    else userCharacters += count;
  });

  const byId = new Map<string, StatisticsHistoryNode>();
  const children = new Map<string | null, StatisticsHistoryNode[]>();
  const generationChildren = new Map<string, number>();
  const isGeneration = (node: StatisticsHistoryNode) => node.kind === "generation";
  for (const node of snapshot.nodes) {
    if (byId.has(node.id)) throw new Error("History contains duplicate nodes");
    byId.set(node.id, node);
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
    if (node.parentId !== null && isGeneration(node)) generationChildren.set(node.parentId, (generationChildren.get(node.parentId) ?? 0) + 1);
  }
  const path: StatisticsHistoryNode[] = [], active = new Set<string>();
  let current = byId.get(snapshot.story.currentNodeId);
  if (!current) throw new Error("Current history node is missing");
  while (current) {
    if (active.has(current.id)) throw new Error("History contains a cycle");
    path.push(current);
    active.add(current.id);
    if (current.parentId === null) break;
    current = byId.get(current.parentId);
    if (!current) throw new Error("History parent is missing");
  }
  let currentStep = 0, furthestStep = 0, deadEnds = 0, noRetryStreak = 0, longestAbandonedBranch = 0;
  for (const node of path) if (isGeneration(node)) currentStep++;
  for (const node of path) {
    if (!isGeneration(node)) continue;
    if (node.parentId !== null && (generationChildren.get(node.parentId) ?? 0) > 1) break;
    noRetryStreak++;
  }
  const pending = (children.get(null) ?? []).map((node) => ({ node, depth: 0, abandoned: 0 }));
  let visited = 0;
  while (pending.length) {
    const item = pending.pop()!;
    visited++;
    const step = Number(isGeneration(item.node)), depth = item.depth + step;
    const abandoned = active.has(item.node.id) ? 0 : item.abandoned + step;
    furthestStep = Math.max(furthestStep, depth);
    longestAbandonedBranch = Math.max(longestAbandonedBranch, abandoned);
    const next = children.get(item.node.id);
    if (!next?.length && abandoned > 0) deadEnds++;
    for (const node of next ?? []) pending.push({ node, depth, abandoned });
  }
  if (visited !== snapshot.nodes.length) throw new Error("History contains a cycle or missing parent");
  let mostRetries = 0, totalRetries = 0;
  for (const count of generationChildren.values()) {
    mostRetries = Math.max(mostRetries, count - 1);
    totalRetries += count - 1;
  }
  return {
    text: documentText(snapshot.document), sections, lorebookEntries,
    ephemeralEntries: snapshot.story.contextSettings?.ephemeralEntries?.length ?? 0,
    characters: userCharacters + aiCharacters + editedCharacters,
    userCharacters, aiCharacters, editedCharacters, paragraphs,
    currentStep, furthestStep, deadEnds, noRetryStreak, longestAbandonedBranch, mostRetries,
    averageRetries: generationChildren.size ? totalRetries / generationChildren.size : 0,
  };
}

export function calculateAdditionalStoryStatistics(text: string, locale?: string): AdditionalStoryStatistics {
  const wordSegmenter = new Intl.Segmenter(locale, { granularity: "word" });
  const sentenceSegmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
  const frequency = new Map<string, number>();
  let words = 0, sentences = 0;
  for (const segment of wordSegmenter.segment(text)) {
    if (!segment.isWordLike) continue;
    words++;
    const word = segment.segment.normalize("NFC").toLocaleLowerCase(locale);
    frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }
  for (const line of text.split(/[\r\n\u2028\u2029]+/)) {
    if (!line.trim()) continue;
    for (const segment of sentenceSegmenter.segment(line)) if (/[\p{L}\p{N}]/u.test(segment.segment)) sentences++;
  }
  const mostUsedWords = Array.from(frequency, ([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word, locale)).slice(0, 3);
  return { words, sentences, mostUsedWords };
}
