import Ajv, { type ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020";
import type { Redactor } from "../chat-errors";
import { MCP_LIMITS, type JsonObject, type JsonValue } from "./types";

// The arguments of one MCP call: plain JSON with sorted keys, at most 32 KiB and 32 levels, valid against the pinned
// input schema, and free of any saved credential. The same canonical text is saved, shown on the card and sent.

class Unbounded extends Error {}

const TOO_LARGE = "The arguments are too large or too deeply nested.";
const NOT_VALID = "The arguments do not match the reviewed schema.";
const HOLDS_SECRET = "The arguments contain a saved credential.";

function canonical(value: unknown, depth: number): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Unbounded();
    return value;
  }
  if (depth >= MCP_LIMITS.argsDepth) throw new Unbounded();
  if (Array.isArray(value)) return value.map((item) => canonical(item, depth + 1));
  const prototype = typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  if (prototype !== Object.prototype && prototype !== null) throw new Unbounded();
  const record = value as Record<string, unknown>;
  // Object.fromEntries defines "__proto__" as data, so a key cannot reach the prototype.
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonical(record[key], depth + 1)]));
}

/** The call's arguments as canonical JSON, or null when they are not a plain JSON object within the bounds. */
export function canonicalArgs(value: unknown): string | null {
  let copy: JsonValue;
  try {
    copy = canonical(value, 0);
  } catch (error) {
    if (error instanceof Unbounded) return null;
    throw error;
  }
  if (!copy || typeof copy !== "object" || Array.isArray(copy)) return null;
  const text = JSON.stringify(copy);
  return Buffer.byteLength(text) <= MCP_LIMITS.argsBytes ? text : null;
}

const OLDER_DRAFT = /draft-0[4-7]/;

function hasLegacyTuple(value: JsonValue): boolean {
  if (Array.isArray(value)) return value.some(hasLegacyTuple);
  if (value === null || typeof value !== "object") return false;
  return Array.isArray(value.items) || Object.values(value).some(hasLegacyTuple);
}

// A fresh compiler for each pinned schema, so a long-lived process keeps no compiled schemas from old turns. Formats
// and extension keywords do not affect argument validation for a schema whose draft can already be compiled.
function compileForDraft(schema: JsonObject): ValidateFunction | null {
  const { $schema, ...rest } = schema;
  const options = { strict: false, validateFormats: false, validateSchema: false, allErrors: false } as const;
  const compiler = typeof $schema === "string" && OLDER_DRAFT.test($schema) ? new Ajv(options) : new Ajv2020(options);
  try {
    return compiler.compile(rest);
  } catch {
    if ($schema !== undefined || !hasLegacyTuple(rest)) return null;
  }
  try {
    // Infer Draft-07 only for a valid schema whose keywords it supports. Mixed drafts can lose constraints.
    return new Ajv({ ...options, strictSchema: true, validateSchema: true }).compile(rest);
  } catch {
    return null;
  }
}

// Every draft's compiled validator passes through here. An async validator (`$async: true`) returns a Promise, which is
// truthy, so a call would read as valid before the schema had answered.
function compile(schema: JsonObject): ValidateFunction | null {
  const validate = compileForDraft(schema);
  return validate && !("$async" in validate && validate.$async === true) ? validate : null;
}

export type ArgsCheck = { success: true; value: Record<string, unknown> } | { success: false; error: Error };

/**
 * A validator for the AI SDK's `jsonSchema(..., { validate })`. The SDK runs it on the model's input before an
 * approval request or an Always call, and again on an approved input before it executes. With a redactor, an input
 * that would need masking to show is refused, so the card never hides part of what would be sent.
 */
export function argsValidator(schema: JsonObject, redact?: Redactor): (value: unknown) => ArgsCheck {
  let check: ValidateFunction | null | undefined;
  return (value) => {
    const text = canonicalArgs(value);
    if (text === null) return { success: false, error: new Error(TOO_LARGE) };
    if (redact && redact.text(text) !== text) return { success: false, error: new Error(HOLDS_SECRET) };
    if (check === undefined) check = compile(schema);
    if (!check || !check(JSON.parse(text))) return { success: false, error: new Error(NOT_VALID) };
    return { success: true, value: value as Record<string, unknown> };
  };
}
