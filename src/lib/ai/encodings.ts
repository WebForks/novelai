import { getEncoding, type Tiktoken } from "js-tiktoken";

export type EncodingId = "cl100k_base" | "o200k_base";
// js-tiktoken's getEncoding builds a new encoder from its rank table on every call, which takes a few hundred milliseconds,
// so each encoding is built once per process and shared.
const encodings = new Map<EncodingId, Tiktoken>();
export function cachedEncoding(id: EncodingId): Tiktoken {
  let encoding = encodings.get(id);
  if (!encoding) { encoding = getEncoding(id); encodings.set(id, encoding); }
  return encoding;
}

// js-tiktoken keeps its split pattern and special tokens on the instance without typing them.
type EncodingInternals = { patStr?: unknown; specialTokens?: unknown };
const pieceCounts = new WeakMap<Tiktoken, { pattern: RegExp; specials: string[]; counts: Map<string, number> }>();
const PIECE_CACHE_LIMIT = 200_000;
// Matches encoding.encode(text, [], []).length, treating special-token strings as ordinary literal text so prose
// containing sequences like "<|endoftext|>" never crashes tokenization. The encoder splits text into pieces (words,
// spaces, punctuation runs) and byte-pair merges each piece on its own, so a piece's count is kept: the next prompt
// of a long story repeats nearly every piece of the last one, and only new words are merged again.
export function countTokens(encoding: Tiktoken, text: string): number {
  let state = pieceCounts.get(encoding);
  if (!state) {
    const { patStr, specialTokens } = encoding as unknown as EncodingInternals;
    if (typeof patStr !== "string" || !specialTokens || typeof specialTokens !== "object") return encoding.encode(text, [], []).length;
    state = { pattern: new RegExp(patStr, "ug"), specials: Object.keys(specialTokens), counts: new Map() };
    pieceCounts.set(encoding, state);
  }
  if (state.specials.some((special) => text.includes(special))) return encoding.encode(text, [], []).length;
  if (state.counts.size > PIECE_CACHE_LIMIT) state.counts.clear();
  let total = 0;
  for (const [piece] of text.matchAll(state.pattern)) {
    let count = state.counts.get(piece);
    if (count === undefined) { count = encoding.encode(piece, [], []).length; state.counts.set(piece, count); }
    total += count;
  }
  return total;
}
