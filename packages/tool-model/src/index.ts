import { digestOf } from "@kbs/core";
import { check, questions, type Skill, skillId } from "@kbs/skill";
import { type AiCredits, REPLY_KINDS, type ReplyKind } from "@reply-guy/facts";
import {
  type Judged,
  REV3,
  TRIAGE,
  type Triage,
  type TriageQuery,
  type TriageVars,
  type XRead,
} from "@reply-guy/producers";
import { DECISION_MODEL } from "./skill.ts";

// The Triage port on TypeSafe's Jev, through Vercel AI Gateway's Decisions API: one call per post,
// two closed questions (is it worth replying to: a probability; what kind of reply: a choice). The
// questions are rendered from the skill (@reply-guy/producers' skill.ts): the active revision when
// there is one, else rev 3; a revision that breaks the contract is refused. The post goes as one
// JSON object. The raw answers come back with the judgement, so the cut-off can be re-tuned later
// without asking again; the fingerprint of a request says when an answer can be reused.

export { DECISION_MODEL } from "./skill.ts";

/** The part of fetch this uses, so it runs anywhere fetch does and tests pass a fake. */
export type Fetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface JevTriageOptions {
  apiKey: string;
  fetch?: Fetch;
  url?: string;
}

const GATEWAY = "https://ai-gateway.vercel.sh/v1/decisions";

interface RawAnswer {
  name?: string;
  probability?: unknown;
  choice?: unknown;
  confidence?: unknown;
}

const num = (x: unknown) =>
  typeof x === "number" && Number.isFinite(x) ? x : null;
const failed = (
  reason: string,
  later: boolean,
  retryAfterSeconds: number | null = null,
): Judged => ({ ok: false, reason, later, retryAfterSeconds });

export function jevTriage(options: JevTriageOptions): Triage {
  const fetchFn = options.fetch ?? globalFetch();
  /** The Decisions API's questions for a revision, keys in the order Jev has always been sent. */
  const asked = (skill: Skill) =>
    questions(TRIAGE, skill).map((q) => ({
      type: q.type,
      name: q.name,
      instructions: q.instructions,
      ...(q.choices ? { choices: q.choices } : {}),
    }));
  const rev3 = asked(REV3);

  /** What Jev is sent for a query: the post as one JSON object, and the skill's questions. */
  const request = ({ post, interest, skill }: TriageQuery) => {
    const input: TriageVars = {
      me: interest.me,
      topics: interest.topics,
      skip: interest.skip,
      author: { handle: post.handle },
      post: { type: post.type, text: post.text },
      // Only what rev3 was tuned on: the new display fields would change what Jev reads.
      quoted: post.quoted && {
        author: post.quoted.author,
        ownPost: post.quoted.ownPost,
        text: post.quoted.text,
      },
      metrics: post.metrics && {
        replies: post.metrics.replies,
        likes: post.metrics.likes,
        views: post.metrics.views,
      },
    };
    return {
      model: DECISION_MODEL,
      input: JSON.stringify(input),
      questions: skill ? asked(skill) : rev3,
    };
  };

  return {
    fingerprint: (query) => digestOf(request(query)),

    async judge(query) {
      const { skill } = query;
      const problems = skill ? check(TRIAGE, skill) : [];
      if (skill && problems.length)
        return failed(
          `The active skill ${skillId(skill)} breaks its contract: ${problems.join("; ")}`,
          false,
        );
      let res: Awaited<ReturnType<Fetch>>;
      try {
        res = await fetchFn(options.url ?? GATEWAY, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(request(query)),
        });
      } catch (e) {
        return failed(
          `AI Gateway could not be reached: ${e instanceof Error ? e.message : String(e)}`,
          true,
        );
      }
      if (res.status !== 200) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        const retry = Number(res.headers.get("retry-after"));
        // A bad request, a refused key or no credits: asking again will not help.
        const later = ![400, 401, 402, 403].includes(res.status);
        return failed(
          `AI Gateway answered ${res.status}${detail ? `: ${detail}` : ""}`,
          later,
          later && Number.isFinite(retry) && retry > 0 ? retry : null,
        );
      }
      const body = (await res.json().catch(() => null)) as {
        answers?: RawAnswer[];
        provider_metadata?: { gateway?: { cost?: unknown } };
      } | null;
      const answers = body?.answers ?? [];
      const worth = answers.find((a) => a.name === "worth_replying");
      const kind = answers.find((a) => a.name === "kind");
      const probability = num(worth?.probability);
      if (probability === null)
        return failed("Jev gave no answer to worth_replying", true);
      const chosen =
        typeof kind?.choice === "string" &&
        (REPLY_KINDS as readonly string[]).includes(kind.choice)
          ? (kind.choice as ReplyKind)
          : null;
      return {
        ok: true,
        probability,
        kind: chosen,
        skill: skillId(skill ?? REV3),
        answers,
        cost: num(Number(body?.provider_metadata?.gateway?.cost)),
      };
    },
  };
}

/** The part of fetch a balance read uses. */
export type GetFetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ status: number; json(): Promise<unknown> }>;

/**
 * What is left on the AI Gateway: GET /v1/credits with the gateway key. Vercel sends both numbers
 * as strings.
 */
export function gatewayCredits(options: {
  apiKey: string;
  fetch?: GetFetch;
}): () => Promise<XRead<AiCredits>> {
  return async () => {
    const fetchFn =
      options.fetch ??
      ((globalThis as { fetch?: GetFetch }).fetch?.bind(
        globalThis,
      ) as GetFetch);
    try {
      const res = await fetchFn("https://ai-gateway.vercel.sh/v1/credits", {
        headers: { authorization: `Bearer ${options.apiKey}` },
      });
      if (res.status !== 200)
        return {
          ok: false,
          reason: `AI Gateway answered ${res.status}`,
          later: res.status >= 500,
          retryAfterSeconds: null,
        };
      const body = (await res.json().catch(() => null)) as {
        balance?: unknown;
        total_used?: unknown;
      } | null;
      const balance = Number(body?.balance);
      const used = Number(body?.total_used);
      if (!Number.isFinite(balance))
        return {
          ok: false,
          reason: "AI Gateway sent no balance",
          later: true,
          retryAfterSeconds: null,
        };
      return {
        ok: true,
        value: { balance, used: Number.isFinite(used) ? used : 0 },
      };
    } catch (e) {
      return {
        ok: false,
        reason: `AI Gateway could not be reached: ${e instanceof Error ? e.message : String(e)}`,
        later: true,
        retryAfterSeconds: null,
      };
    }
  };
}

/** A triage that cannot judge, and says why: what runs when no AI Gateway key is set. */
export const unconfiguredTriage = (reason: string): Triage => ({
  judge: async () => failed(reason, false),
  fingerprint: () => "unconfigured",
});

function globalFetch(): Fetch {
  const f = (globalThis as { fetch?: Fetch }).fetch;
  if (!f) throw new Error("No fetch here: pass one to jevTriage");
  return f.bind(globalThis) as Fetch;
}
