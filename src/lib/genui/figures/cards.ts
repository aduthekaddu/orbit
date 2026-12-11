import { z } from "zod";
import { caption, type FigureDef, label, optional, pick } from "./common";

// Flashcards: a deck with a front and a back on each card (proto/figures/shapes.md 8, js/cards.js). `front` and `back`
// name the two faces. The first draft's `note` is gone: a card's note is dropped, as any unknown field is.

const deckCount = "A deck has 1 to 40 cards.";

export const cardsProps = z.object({
  title: optional(label()),
  front: optional(label()),
  back: optional(label()),
  cards: z.array(z.object({
    front: z.string().min(1).max(60),
    back: z.string().min(1).max(80),
    example: optional(z.string().min(1).max(140)),
  })).min(1, { error: deckCount }).max(40, { error: deckCount }),
  caption: caption(),
});

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "front", "back", "caption", "v"]);
  if (Array.isArray(props.cards)) out.cards = props.cards.map((card: Record<string, unknown>) => pick(card, ["front", "back", "example"]));
  return out;
}

export const flashcards: FigureDef = {
  objects: [cardsProps],
  schema: cardsProps as z.ZodType<Record<string, unknown>>,
  noun: "deck",
  artifactNouns: ["deck of flashcards"],
  decision: "Use Flashcards for up to 40 cards to learn, each a front and a back.",
  examples: [
    { root: "c", elements: { c: { type: "Flashcards", props: { front: "Spanish", back: "English", cards: [{ front: "hola", back: "hello" }] }, children: [] } } },
  ],
  actions: () => [],
  PUBLIC_FIELDS: ["title", "front", "back", "cards", "caption"],
  publicProps,
};
