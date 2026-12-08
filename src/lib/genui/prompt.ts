import { FIGURE_TYPES } from "./component-names";
import { FIGURES } from "./figures";

// The render_ui contract the model reads: the system text, the tool description and the artifact line. All three are
// built from the FIGURES registry, so a figure that is not built is never offered. Server code only: the client never
// imports this file.

const decisions = FIGURE_TYPES.map((type) => FIGURES[type].decision);

export const RENDER_UI_SYSTEM = [
  "Answer in plain text. Call render_ui once when a figure explains better than a paragraph or a markdown table, and not otherwise.",
  "One view per call, and one figure per answer unless the user asks for more.",
  "The tool argument is one object with root and elements; elements maps each key to an element with type, props and children. The root element is the figure, with children [].",
  "Leave out an optional field you are not using, and keep a caption under 160 characters. Pass numbers as numbers, never as text like \"$1,200\" or \"12%\".",
  "Use ids exactly as you defined them: x and y name column keys, not labels.",
  "A bar chart's y is a list of one key, and its category names are the cells of the x column.",
  "Rows hold as many cells as there are columns. Percent values are the number of percent: 12.5 with format {\"kind\":\"percent\",\"digits\":1}, not 0.125.",
  "Do not write the data twice: after a figure, add at most two sentences.",
  ...decisions,
  "Use Table for data with several columns, Metric for one number, Callout for one notice. Use a markdown table for two or three short columns, and plain text for explanations, opinions and short lists.",
  "For a free-form page, game or simulation, write an artifact, not render_ui.",
].join(" ");

// Not every provider reads a tool's input examples, so the description carries one: a bar chart, which also shows a
// list of one y key and categories as cells.
const example = FIGURES.Chart.examples.find((spec) => JSON.stringify(spec).includes('"kind":"bar"')) ?? FIGURES.Chart.examples[0];

export const RENDER_UI_TOOL_DESCRIPTION = `Draw one figure or view inside the reply. The argument is one object: root names the element to draw, and elements maps each key to its element. Example: ${JSON.stringify(example)}`;

const nouns = FIGURE_TYPES.flatMap((type) => FIGURES[type].artifactNouns);
const either = (list: readonly string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} or ${list.at(-1)}`);

/** The artifact line: artifacts stay for free-form pages, and only figures that exist are kept out of them. */
export const ARTIFACT_INSTRUCTIONS = [
  "For a page, game or interactive component, write one complete fenced code block tagged html, svg, or jsx.",
  `Do not use an artifact for a ${either(nouns.map((noun, index) => (index === 0 ? noun : `a ${noun}`)))}; use render_ui.`,
  "A jsx block imports only from react and default-exports one component.",
].join(" ");
