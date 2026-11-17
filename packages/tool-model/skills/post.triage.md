# Skill: post.triage — rev 3 (Jev)

Status: BUILT (2026-11-17). The live wording is `REV3` in `src/skill.ts`, a kbs typed skill (`@kbs/skill`)
checked against the `TRIAGE` contract; this file is its write-up and test record. Triage runs as two closed decisions on TypeSafe's Jev
(`typesafe-ai/jev-1.14.0`) through Vercel AI Gateway's Decisions API, not as free text from a general model.
Written from the user's own judgement of 20 posts by @caidanwilliams and tested blind on them (Results).
The code side, the contract, is `post.triage@2` (`TRIAGE`: what Jev is given, the two decisions and their
shapes, the names the wording may mention, the cut-off range 0.4–0.85). Everything below the contract is the
skill: data, typed in three bands. Strict: the decisions, the kinds' keys, the cut-off, the anchor cases.
Light: the rules, each an id (`complaint`, `joke`, `bare-link`, `offhand-riff`, `shout-out`, `praise`,
`quotes`, `default-yes`) and free text. Free: the guidance and the layout. A revision is rev 3 plus typed
edits (`revise`), refused if it breaks the contract; once promoted as the `skill.active` fact, `post.triage`
judges with it. Typed rev 3 renders exactly the text sent before (`src/rev3.golden.ts`, tested).

## What it decides

Whether one post is worth replying to for this user, and what kind of reply would fit. It never writes the
reply. Age is not its job: the 48-hour window already keeps old posts out.

## Contract: post.triage@2 (code)

Input, sent to Jev as one JSON object:

| Field | Type | Where it comes from |
|---|---|---|
| `me` | string | One or two lines on who the user is and what they build. NEW: a field on interest. |
| `topics`, `skip` | string[] | interest (exists). |
| `author` | `{ handle }` | post. (Your note on the watch is left out: reading it would re-judge every post whenever any watch changes.) |
| `post` | `{ type, text }` | post (exists). |
| `quoted` | `{ author, ownPost, text }` or null | NEW shape: the quoted post's author and text, always fetched with the post; `ownPost` when they quote themselves. |
| `metrics` | `{ replies, likes, views }` | NEW: X's `public_metrics`, read with the post. |

Output, read by code from Jev's answers:

```ts
{
  probability: number;          // worth_replying, 0..1: the verdict's score
  relevant: boolean;            // probability >= interest.threshold (default 0.6)
  kind: "give_view" | "ask_craft" | "share_story" | "show_up" | null;  // read only when relevant
  kindConfidence: number | null;
  raw: unknown;                 // Jev's full answers, kept so the cut-off can be re-tuned without asking again
}
```

There is no free-text "why": the kind stands in for it ("Worth it: ask about the craft"). A one-line why for
posts that pass can be added later with a small text model, if the kind proves not enough.

## The skill (data)

### Question 1: `worth_replying` (predicate)

The wording is in `src/skill.ts` (`REV3.decisions.worth_replying`). Since rev 3 was tested it drops the relationship rule:
everyone you watch gets the default-yes rule for posts that are not noise, and your topics and skips only
raise or lower the odds.

### Question 2: `kind` (choice)

Instructions: `If the user replied, what kind of reply would fit this post best?`

| Value | Description |
|---|---|
| `give_view` | An opinion or idea, often in the user's field, where the user can add their own view or experience. |
| `ask_craft` | A work in progress, a tool, a technique or a launch the user can ask about. |
| `share_story` | A personal reflection the user can answer with their own story. |
| `show_up` | A community event, a milestone or a shared moment worth showing up for. |
| `none` | Nothing fits: the post is not worth replying to. |

(Rev 2's "take a side" and "add expertise" are merged into `give_view`: every model confused them.)

### Cut-off

`threshold` = 0.6 by default (the user's choice), editable per user on interest. Jev answers the kind
independently of the predicate, so the kind is read only for relevant posts.

## Results (blind, 2026-11-17)

Batch: the 20 cases below, with quoted posts; case 1 left out by the user's call (19 scored).

| Run | Agrees with the user | Mistakes | Cost per post |
|---|---|---|---|
| rev 1, Sonnet (text) | 17 / 19 | missed 1, 14 | |
| rev 1, Haiku (text) | 16 / 19 | missed 1, 14; yes on 13 | |
| rev 2, Sonnet (text) | 18 / 19 | missed 1; and its yes on 14, 15 scored under 0.6 | |
| rev 2, Haiku (text) | 18 / 19 | missed 1; and its yes on 14, 15, 19, 20 scored under 0.6 | |
| **rev 3, Jev, cut-off 0.6** | **18 / 19** | yes on 13 (p 0.66), the case the user marked "maybe" | **≈ $0.00004** |

Jev's probabilities: every yes 0.79 to 0.96, every no 0.09 to 0.66, case 1 at 0.49. A cut-off of 0.7 would
have scored 19 / 19; the user chose 0.6, letting borderline riffs through. Kinds matched 10 of 11 yes cases
(case 17: `give_view` for the user's `share_story`). About half a second per call.

## Cases (ground truth, @caidanwilliams, relationship = mutual, judged 2026-11-17)

Text lives outside git in `cases/caidanwilliams.json` (X's terms: keep ids, not content); an evaluation loads
it, or re-reads the posts through reply-guy's X reader. Kinds are rev 3's.

| Post id | Reply | Kind | Why (the user's call) |
|---|---|---|---|
| 2122558334469583055 | (left out) | | Praise for two people's work on a wearables OS; too ambiguous to score. |
| 2121412668842205406 | yes | show_up | A community event he is starting. |
| 2120763688076624206 | no | none | A bare link admiring someone else's career. |
| 2120675718552338575 | yes | ask_craft | An internal tool built from public floorplans. |
| 2120262328176484607 | no | none | A thank-you to a partner team. |
| 2119310301829230746 | yes | ask_craft | WIP: a real-time sound engine for his simulated world. |
| 2118770402873020761 | no | none | A joke quoting someone else's post. |
| 2117767187704512618 | no | none | A complaint to his internet provider. |
| 2117746926062051670 | yes | ask_craft | WIP with an explicit invitation; his biggest post. |
| 2117086292257509825 | yes | give_view | An opinion on software factories, the user's field. |
| 2116321577101050224 | no | none | A complaint to his internet provider. |
| 2113700012115087686 | no | none | A photo joke. |
| 2113689100289274177 | no | none | An offhand business riff (judged "maybe"; counts as no). |
| 2113334853177602218 | yes | give_view | Praise for a dev-tools technique (type inference from SQL). |
| 2113325049877045388 | yes | give_view | A shared moment: a browser everyone used shutting down. |
| 2112737049661063247 | no | none | "Follow this person." |
| 2112654370848580064 | yes | share_story | A reflection on years of coding by hand. |
| 2111603517874200850 | yes | ask_craft | A design exploration with an explicit invitation. |
| 2108389198986424404 | yes | ask_craft | A product release (Terminal Graph v0.16). |
| 2108007353211814236 | yes | ask_craft | A product release (Terminal Graph v0.15). |

## Open

1. Cases from other authors, and from people who are not mutuals (rule for "you follow" and strangers is untested).
2. Whether a one-line why is needed beyond the kind.
