import type { Triage } from "@reply-guy/producers";

// The Triage port, v0: a keyword stand-in, no model. A post (with the text it quotes) that names one
// of your topics and none of your skip terms scores 0.9; anything else 0.1. Terms match whole words,
// in any case. The real triage (a model through the AI SDK on Workers AI) replaces this later.

export const HIT = 0.9;
export const MISS = 0.1;

/** Whether a term appears in text as a whole word or phrase, in any case. */
export function mentions(text: string, term: string): boolean {
  const t = term.trim();
  if (t.length === 0) return false;
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
    "iu",
  ).test(text);
}

export const keywordTriage: Triage = {
  async judge({ post, interest }) {
    const text = [post.text, post.quotedText ?? ""].join("\n");
    const skipped = interest.skip.filter((s) => mentions(text, s));
    const topics = interest.topics.filter((t) => mentions(text, t));
    if (skipped.length > 0)
      return {
        score: MISS,
        why: `Mentions ${skipped.join(", ")}, which you skip.`,
        cost: null,
      };
    if (topics.length > 0)
      return {
        score: HIT,
        why: `Mentions ${topics.join(", ")}.`,
        cost: null,
      };
    return { score: MISS, why: "Mentions none of your topics.", cost: null };
  },
};
