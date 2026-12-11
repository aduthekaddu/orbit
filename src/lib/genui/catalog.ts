import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import { FIGURES } from "./figures";
import { tableProps } from "./figures/table";

const text = () => z.string();
const shown = () => z.union([z.string(), z.number()]);

export const RENDER_UI_TOOL = "render_ui";

// The components a view can hold: the figures, and the original eight with their props as they were, so stored
// replies parse as they did. Which of them the model is offered is `ADVERTISED_COMPONENTS` in figures.ts.

export const catalog = defineCatalog(schema, {
  components: {
    Card: {
      props: z.object({
        title: text(),
        description: text().nullable().optional(),
      }),
      description: "A card with a title, an optional description, and child components.",
      slots: ["default"],
    },
    Metric: {
      props: z.object({
        label: text(),
        value: shown(),
        hint: text().nullable().optional(),
        change: z.number().nullable().optional(),
        changeFormat: z.enum(["percent", "number"]).nullable().optional(),
        changeTone: z.enum(["positive", "negative", "neutral"]).nullable().optional(),
      }),
      description: "One labeled number or short value. change is how much it moved, in changeFormat units (default number). changeTone defaults to positive for a rise and negative for a drop.",
    },
    KeyValue: {
      props: z.object({
        items: z.array(z.object({ label: text(), value: shown() })),
      }),
      description: "Pairs of labels and values. No chart.",
    },
    Table: {
      props: tableProps,
      description: "A table. Each row is an array of strings or numbers in column order.",
    },
    List: {
      props: z.object({
        items: z.array(shown()),
      }),
      description: "A bullet list of strings.",
    },
    Text: {
      props: z.object({
        content: text(),
        format: z.enum(["plain", "code"]).nullable().optional(),
        label: text().nullable().optional(),
      }),
      description: "Text or code, shown as written.",
    },
    Callout: {
      props: z.object({
        tone: z.enum(["info", "warning", "success"]),
        title: text().nullable().optional(),
        text: text(),
        statePath: text().nullable().optional(),
      }),
      description: "A short notice. statePath reads a state value when it is set, for example /note.",
    },
    Button: {
      props: z.object({
        label: text(),
        action: z.literal("note"),
        note: text(),
      }),
      description: "A button. action is note. A click stores note and shows it under the button.",
    },
    Chart: {
      props: FIGURES.Chart.schema,
      description: "A line chart or a bar chart.",
    },
    Parts: {
      props: FIGURES.Parts.schema,
      description: "One total split into parts.",
    },
    StateMachine: {
      props: FIGURES.StateMachine.schema,
      description: "States and the events that move between them.",
    },
    Flow: {
      props: FIGURES.Flow.schema,
      description: "Parts of a system in lanes, joined by edges.",
    },
    Steps: {
      props: FIGURES.Steps.schema,
      description: "A lesson over a row of cells, one step at a time.",
    },
    Sequence: {
      props: FIGURES.Sequence.schema,
      description: "Messages between two or three actors, in order.",
    },
    Quiz: {
      props: FIGURES.Quiz.schema,
      description: "Questions with choices, one at a time.",
    },
    Flashcards: {
      props: FIGURES.Flashcards.schema,
      description: "A deck of cards with a front and a back.",
    },
    Compare: {
      props: FIGURES.Compare.schema,
      description: "Options side by side against criteria.",
    },
    Timeline: {
      props: FIGURES.Timeline.schema,
      description: "Dated events along a time axis.",
    },
    Plot: {
      props: FIGURES.Plot.schema,
      description: "Functions of x, with sliders for their parameters.",
    },
  },
  actions: {},
});
