// rev3 exactly as it was sent to Jev before typed skills (commit 7b020ac), kept to prove the typed
// rev3 renders the same text, character for character. Test-only.

export const GOLDEN_WORTH_REPLYING = `Decide whether the user (described in \`me\`) should reply to this post on X. The user chose to watch its author.

Not worth replying to (noise), whoever wrote it:
- a complaint aimed at a company;
- a joke or meme with nothing to answer;
- a bare link with no view of the author's own;
- an offhand riff on news outside the user's field;
- a shout-out that leaves nothing to engage with: thanks to a team, "follow this person".

Praise for a piece of work is NOT noise: when the author is impressed by a tool, an idea or a technique (someone else's included), the work itself is a way in.
Read a quote together with what it quotes; when the author quotes their own earlier post (\`quoted.ownPost\`), judge the two as one.

Anything that is not noise and that the author shares about their own work, their life in the field, their community, or a moment everyone is talking about is worth replying to, on topic or not. The user's \`topics\`, when given, make a post more worth it; their \`skip\` terms make it less.

True when the post is worth replying to.`;

export const GOLDEN_KIND =
  "If the user replied, what kind of reply would fit this post best?";

export const GOLDEN_KIND_CHOICES = [
  {
    value: "give_view",
    description:
      "An opinion or idea, often in the user's field, where the user can add their own view or experience.",
  },
  {
    value: "ask_craft",
    description:
      "A work in progress, a tool, a technique or a launch the user can ask about.",
  },
  {
    value: "share_story",
    description:
      "A personal reflection the user can answer with their own story.",
  },
  {
    value: "show_up",
    description:
      "A community event, a milestone or a shared moment worth showing up for.",
  },
  {
    value: "none",
    description: "Nothing fits: the post is not worth replying to.",
  },
];
