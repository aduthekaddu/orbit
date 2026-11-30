import assert from "node:assert/strict";
import test from "node:test";
import { argsValidator } from "./args";

const tuple = {
  type: "array",
  items: [{ type: "string" }, { type: "integer" }],
  minItems: 2,
  additionalItems: false,
};
const draft07 = {
  type: "object",
  definitions: { pair: tuple },
  properties: { pair: { $ref: "#/definitions/pair" } },
  required: ["pair"],
};

test("an undeclared Draft-07 tuple validates tool arguments in order", () => {
  const validate = argsValidator(draft07);
  assert.equal(validate({ pair: [12, "fixture"] }).success, false);
  assert.equal(validate({ pair: ["fixture"] }).success, false);
  assert.equal(validate({ pair: ["fixture", 12, 34] }).success, false);
  const args = { pair: ["fixture", 12] };
  assert.deepEqual(validate(args), { success: true, value: args });
});

test("an explicit 2020-12 schema refuses legacy tuple syntax", () => {
  const validate = argsValidator({ ...draft07, $schema: "https://json-schema.org/draft/2020-12/schema" });
  assert.equal(validate({ pair: ["fixture", 12] }).success, false);
});

test("an undeclared 2020-12 tuple still enforces prefixItems", () => {
  const validate = argsValidator({
    type: "object",
    properties: { pair: { type: "array", prefixItems: tuple.items, items: false } },
  });
  assert.equal(validate({ pair: ["fixture", 12] }).success, true);
  assert.equal(validate({ pair: [12, "fixture"] }).success, false);
});

test("legacy fallback refuses an undeclared schema that mixes draft constraints", () => {
  const validate = argsValidator({ ...draft07, unevaluatedProperties: false });
  assert.equal(validate({ pair: ["fixture", 12], extra: true }).success, false);
});

test("legacy fallback refuses malformed tuple schemas", () => {
  const validate = argsValidator({ ...draft07, definitions: { pair: { ...tuple, items: ["string"] } } });
  assert.equal(validate({ pair: ["fixture", 12] }).success, false);
});

const integerArg = { type: "object", properties: { count: { type: "integer" } }, required: ["count"] };

for (const [name, schema] of [
  ["an undeclared schema", integerArg],
  ["a 2020-12 schema", { $schema: "https://json-schema.org/draft/2020-12/schema", ...integerArg }],
  ["a Draft-07 schema", { $schema: "http://json-schema.org/draft-07/schema#", ...integerArg }],
  ["a Draft-04 schema", { $schema: "http://json-schema.org/draft-04/schema#", ...integerArg }],
  ["an undeclared schema with legacy tuples", { ...draft07, properties: { pair: { $ref: "#/definitions/pair" }, ...integerArg.properties } }],
] as const) {
  test(`${name} that is asynchronous never makes a call eligible`, () => {
    assert.equal(argsValidator(schema)({ count: 3, pair: ["fixture", 12] }).success, true);
    const validate = argsValidator({ ...schema, $async: true });
    const wrong = validate({ count: "three", pair: ["fixture", 12] });
    assert.equal(wrong.success, false);
    const right = validate({ count: 3, pair: ["fixture", 12] });
    assert.equal(right.success, false);
    assert.equal(right.success ? "" : right.error.message, "The arguments do not match the reviewed schema.");
  });
}

test("$async: false stays a synchronous schema", () => {
  const validate = argsValidator({ ...integerArg, $async: false });
  assert.equal(validate({ count: "three" }).success, false);
  assert.equal(validate({ count: 3 }).success, true);
});
