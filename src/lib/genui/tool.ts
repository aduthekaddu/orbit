import { asSchema, jsonSchema, tool } from "ai";
import type { JSONSchema7 } from "@ai-sdk/provider";
import type { Spec } from "@json-render/core";
import { z } from "zod";
import { admitSpec } from "./admission";
import { catalog } from "./catalog";
import { FIGURE_TYPES } from "./component-names";
import { ADVERTISED_COMPONENTS, FIGURES } from "./figures";
import { RENDER_UI_TOOL_DESCRIPTION } from "./prompt";
import { parseRenderSpec } from "./spec";

const catalogInput = asSchema(catalog.zodSchema());

type Schema = JSONSchema7 & Record<string, unknown>;

/** What the advertised copy keeps of a JSON schema: types, enums, required keys and list counts. */
const KEPT = new Set(["type", "properties", "required", "items", "enum", "const", "anyOf", "minItems", "maxItems"]);

/**
 * The lean copy of a JSON schema that the model reads. String lengths, patterns and number bounds stay in the strict
 * parse, whose messages teach a retry; an optional field that allows null reads as the field alone.
 */
function lean(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(lean);
  if (!node || typeof node !== "object") return node;
  const record = node as Schema;
  // zod writes a plain union as `anyOf` and a discriminated one as `oneOf`. The model reads both as "one of these".
  const union = Array.isArray(record.anyOf) ? record.anyOf : Array.isArray(record.oneOf) ? record.oneOf : null;
  if (union) {
    const options = union.filter((option) => (option as Schema).type !== "null");
    if (options.length === 1) return lean(options[0]);
    return { anyOf: options.map(lean) };
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!KEPT.has(key)) continue;
    if (key === "properties") out[key] = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, prop]) => [name, lean(prop)]));
    // A nullable field written as a list of types (["boolean","null"]) reads as its one type, as a union does above.
    else if (key === "type" && Array.isArray(value)) {
      const types = value.filter((type) => type !== "null");
      out[key] = types.length === 1 ? types[0] : types;
    } else out[key] = lean(value);
  }
  return out;
}

function propsSchema(name: (typeof ADVERTISED_COMPONENTS)[number]) {
  if ((FIGURE_TYPES as readonly string[]).includes(name)) {
    const objects = FIGURES[name as (typeof FIGURE_TYPES)[number]].objects;
    return lean(z.toJSONSchema(objects.length === 1 ? objects[0] : z.union(objects as unknown as [z.ZodObject, z.ZodObject]), { io: "input", unrepresentable: "any" }));
  }
  const props = catalog.data.components[name as keyof typeof catalog.data.components].props as z.ZodType;
  return lean(z.toJSONSchema(props, { io: "input", unrepresentable: "any" }));
}

/**
 * The model reads one branch per advertised component, `type` before `props`, and `root` before `elements`, so a
 * streamed call names its figure first. No `repeat` and no `v`: a view has no list to repeat over, and the version is
 * stamped on acceptance.
 */
function advertisedSchema(): JSONSchema7 {
  const branches = ADVERTISED_COMPONENTS.map((name) => ({
    type: "object",
    properties: { type: { const: name }, props: propsSchema(name), children: { type: "array", maxItems: 0 } },
    required: ["type", "props", "children"],
  }));
  return {
    type: "object",
    properties: { root: { type: "string" }, elements: { type: "object", additionalProperties: { anyOf: branches } } },
    required: ["root", "elements"],
  } as JSONSchema7;
}

/**
 * The AI SDK runs this on every input before `execute`. A view the gate refuses goes straight on to `execute`, so the
 * catalog schema never parses and copies it first (#300).
 */
function validateInput(input: unknown) {
  return admitSpec(input, "new") ? { success: true as const, value: input as Spec } : catalogInput.validate!(input);
}

export const renderUiTool = tool({
  description: RENDER_UI_TOOL_DESCRIPTION,
  inputSchema: jsonSchema<Spec>(advertisedSchema(), { validate: validateInput }),
  inputExamples: FIGURE_TYPES.flatMap((type) => FIGURES[type].examples.map((input) => ({ input: input as unknown as Spec }))),
  execute: async (input) => parseRenderSpec(input, "new"),
});
