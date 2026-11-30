import { asSchema, jsonSchema, tool } from "ai";
import type { JSONSchema7 } from "@ai-sdk/provider";
import type { Spec } from "@json-render/core";
import { catalog, RENDER_UI_TOOL_DESCRIPTION } from "./catalog";
import { admissionIssue, parseRenderSpec } from "./spec";

const catalogInput = asSchema(catalog.zodSchema());

/**
 * The model reads this schema without `repeat`, since a view has no list to repeat over. Input is still checked against
 * the whole catalog schema, so a repeat the model sends anyway reaches `admissionIssue`, which refuses it by name.
 */
function advertisedSchema() {
  const advertised = structuredClone(catalogInput.jsonSchema) as JSONSchema7;
  const element = (advertised.properties?.elements as JSONSchema7 | undefined)?.additionalProperties as JSONSchema7;
  delete element.properties?.repeat;
  return advertised;
}

export const renderUiTool = tool({
  description: RENDER_UI_TOOL_DESCRIPTION,
  inputSchema: jsonSchema<Spec>(advertisedSchema(), { validate: catalogInput.validate }),
  inputExamples: [
    {
      input: {
        root: "card",
        elements: {
          card: {
            type: "Card",
            props: { title: "Smoke", description: null },
            children: ["metric"],
          },
          metric: {
            type: "Metric",
            props: { label: "Checks", value: "1", hint: null },
            children: [],
          },
        },
      },
    },
  ],
  execute: async (input) => {
    const issue = admissionIssue(input);
    return issue ? { ok: false as const, error: issue, raw: input } : parseRenderSpec(input);
  },
});
