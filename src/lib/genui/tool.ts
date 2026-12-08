import { asSchema, jsonSchema, tool } from "ai";
import type { JSONSchema7 } from "@ai-sdk/provider";
import type { Spec } from "@json-render/core";
import { catalog, RENDER_UI_TOOL_DESCRIPTION } from "./catalog";
import { admissionIssue, parseRenderSpec } from "./spec";

const catalogInput = asSchema(catalog.zodSchema());

/**
 * The model reads this schema without `repeat`, since a view has no list to repeat over. Input is still checked against
 * the whole catalog schema, and a repeat the model sends anyway is refused by name in `execute`.
 */
function advertisedSchema() {
  const advertised = structuredClone(catalogInput.jsonSchema) as JSONSchema7;
  const element = (advertised.properties?.elements as JSONSchema7 | undefined)?.additionalProperties as JSONSchema7;
  delete element.properties?.repeat;
  return advertised;
}

/**
 * The AI SDK runs this on every input before `execute`. A view the tool is going to refuse goes straight on to `execute`,
 * so the catalog schema never parses and copies it first (#300).
 */
function validateInput(input: unknown) {
  return admissionIssue(input) ? { success: true as const, value: input as Spec } : catalogInput.validate!(input);
}

export const renderUiTool = tool({
  description: RENDER_UI_TOOL_DESCRIPTION,
  inputSchema: jsonSchema<Spec>(advertisedSchema(), { validate: validateInput }),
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
    return issue ? { ok: false as const, error: issue, raw: input } : parseRenderSpec(input, "new");
  },
});
