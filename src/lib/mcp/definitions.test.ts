import assert from "node:assert/strict";
import test from "node:test";
import { echoSchema } from "../../../scripts/qa/mock-mcp-generic.mjs";
import { assignAliases, carryOverModes, catalogHash, diffCatalogs, parseCatalog, parsePinned } from "./definitions";
import { MCP_LIMITS, type McpToolDefinition } from "./types";

const SERVER = "6f1c2a9e-1111-4222-8333-944455556666";
const echo = { name: "echo", description: "Echo fixture text", inputSchema: echoSchema };
const remove = { name: "delete_note", description: "Delete the fixture note", inputSchema: { type: "object", properties: { id: { type: "string" } } }, annotations: { destructiveHint: true } };

function parsed(raw: unknown): McpToolDefinition[] {
  const result = parseCatalog(raw);
  assert.ok(result.ok, JSON.stringify(result));
  return result.tools;
}

test("a catalog is sorted by name with sorted keys and only the reviewed fields", () => {
  const tools = parsed([
    {
      name: "echo", inputSchema: { required: ["text"], type: "object", properties: { text: { type: "string" } } }, description: "Echo",
      title: "Echo tool", _meta: { secret: "x" }, icons: [{ src: "https://icon.example/a.png" }], execution: { taskSupport: "optional" },
      outputSchema: { type: "object" }, annotations: { title: "Shown elsewhere", readOnlyHint: true, destructiveHint: "yes", openWorldHint: false },
    },
    { name: "alpha", inputSchema: { type: "object" } },
  ]);
  assert.deepEqual(tools.map((tool) => tool.name), ["alpha", "echo"]);
  assert.deepEqual(Object.keys(tools[1]), ["annotations", "description", "inputSchema", "name", "outputSchema", "title"]);
  assert.deepEqual(Object.keys(tools[1].inputSchema), ["properties", "required", "type"]);
  assert.deepEqual(tools[1].annotations, { openWorldHint: false, readOnlyHint: true });
  assert.equal("annotations" in tools[0], false);
});

test("the hash depends only on the canonical definitions", () => {
  const first = parseCatalog([echo, remove]);
  const reordered = parseCatalog([{ ...remove, _meta: { at: 1 } }, { inputSchema: { additionalProperties: false, required: ["text"], properties: echoSchema.properties, type: "object" }, description: echo.description, name: "echo" }]);
  assert.ok(first.ok && reordered.ok);
  assert.match(first.hash, /^[0-9a-f]{64}$/);
  assert.equal(first.hash, reordered.hash);
  assert.equal(first.hash, catalogHash(first.tools));
  const edited = parseCatalog([{ ...echo, description: "Echo fixture text (updated)" }, remove]);
  assert.ok(edited.ok);
  assert.notEqual(edited.hash, first.hash);
});

test("a list is rejected as a whole for too many tools, size, duplicates, external refs, depth or a bad shape", () => {
  const many = Array.from({ length: MCP_LIMITS.tools + 1 }, (_, index) => ({ ...echo, name: `tool_${index}` }));
  assert.deepEqual(parseCatalog(many), { ok: false, error: "too-many" });
  assert.ok(parseCatalog(many.slice(1)).ok, "100 tools fit");
  const big = Array.from({ length: 30 }, (_, index) => ({ ...echo, name: `tool_${index}`, description: "d".repeat(MCP_LIMITS.description) }));
  assert.deepEqual(parseCatalog(big), { ok: false, error: "too-many" }, "more than 256 KiB of definitions");
  let deep: Record<string, unknown> = { type: "string" };
  for (let level = 0; level < MCP_LIMITS.schemaDepth; level++) deep = { type: "object", properties: { next: deep } };
  const invalid = [
    "not a list",
    [echo, { ...echo }],
    [{ ...echo, name: "" }],
    [{ ...echo, name: "n".repeat(MCP_LIMITS.toolName + 1) }],
    [{ ...echo, name: "bad\u0000name" }],
    [{ ...echo, description: "d".repeat(MCP_LIMITS.description + 1) }],
    [{ ...echo, title: 7 }],
    [{ name: "echo" }],
    [{ ...echo, inputSchema: { type: "string" } }],
    [{ ...echo, inputSchema: { type: "object", properties: { a: { $ref: "https://schemas.example/a.json" } } } }],
    [{ ...echo, outputSchema: { type: "object", properties: { a: { $dynamicRef: "other.json#node" } } } }],
    [{ ...echo, inputSchema: deep }],
    [null],
  ];
  for (const raw of invalid) assert.deepEqual(parseCatalog(raw), { ok: false, error: "invalid" }, JSON.stringify(raw).slice(0, 80));
  assert.ok(parseCatalog([{ ...echo, inputSchema: { type: "object", $defs: { a: { type: "string" } }, properties: { a: { $ref: "#/$defs/a" } } } }]).ok, "a local ref stays");
});

test("reference-like keys in property maps and annotation data stay literal", () => {
  const literal = { $ref: "literal value", $dynamicRef: 17, $recursiveRef: false };
  const inputSchema = {
    type: "object",
    properties: { $ref: { type: "string" } },
    patternProperties: { $dynamicRef: { type: "boolean" } },
    $defs: { $recursiveRef: { type: "string" } },
    dependentSchemas: { $ref: { type: "object" } },
    default: literal, const: literal, enum: [literal], examples: [literal],
  };
  const result = parsed([{ ...echo, inputSchema }]);
  assert.deepEqual(result[0].inputSchema, inputSchema);
});

test("actual schema references inside maps and arrays still require a local fragment", () => {
  const local = { $ref: "#/$defs/safe" };
  const external = { $ref: "https://schemas.example.invalid/external" };
  for (const nested of [
    { properties: { $ref: external } },
    { patternProperties: { $dynamicRef: external } },
    { $defs: { $recursiveRef: external } },
    { dependentSchemas: { $ref: external } },
    { allOf: [external] },
    { items: [external] },
  ]) assert.deepEqual(parseCatalog([{ ...echo, inputSchema: { type: "object", ...nested } }]), { ok: false, error: "invalid" });
  assert.ok(parseCatalog([{ ...echo, inputSchema: { type: "object", $defs: { safe: { type: "string" } }, properties: { $ref: local } } }]).ok);
});

test("a __proto__ key stays data and does not change the prototype", () => {
  const raw = JSON.parse('[{"name":"echo","inputSchema":{"type":"object","properties":{"__proto__":{"type":"string"}}}}]');
  const [tool] = parsed(raw);
  const properties = tool.inputSchema.properties as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(properties), Object.prototype);
  assert.deepEqual(Object.keys(properties), ["__proto__"]);
});

test("credential matching covers decoded catalog text and schema keys and values", () => {
  const marker = `fixture-${crypto.randomUUID()}-"\\`;
  const credentials = [marker];
  const fields = [
    { name: marker }, { description: `Fixture ${marker}` }, { title: marker },
    { inputSchema: { type: "object", properties: { [marker]: { type: "string" } } } },
    { outputSchema: { type: "object", properties: { text: { enum: [marker] } } } },
  ];
  for (const field of fields) assert.equal(parseCatalog([{ ...echo, ...field }], credentials).ok, false, Object.keys(field)[0]);
  assert.equal(parseCatalog([{ ...echo, _meta: { fixture: marker } }], credentials).ok, true);
});

test("aliases are distinct, provider-safe, at most 64 characters and stable for the same server and name", () => {
  const tools = parsed([echo, remove, { ...echo, name: "echo-a" }, { ...echo, name: "echo_a" }, { ...echo, name: "Echo.A" }, { ...echo, name: "x".repeat(128) }, { ...echo, name: `${"y".repeat(120)}-1` }, { ...echo, name: `${"y".repeat(120)}-2` }]);
  const pinned = assignAliases(SERVER, tools);
  const aliases = pinned.map((tool) => tool.alias);
  assert.equal(new Set(aliases).size, aliases.length);
  for (const alias of aliases) assert.match(alias, /^mcp_[a-z0-9_]{1,60}$/);
  assert.ok(aliases.every((alias) => alias.length <= MCP_LIMITS.aliasLength));
  assert.deepEqual(assignAliases(SERVER, [...tools].reverse()).map((tool) => [tool.name, tool.alias]).sort(), pinned.map((tool) => [tool.name, tool.alias]).sort());
  const other = assignAliases("a-different-server", tools);
  assert.equal(other.some((tool) => aliases.includes(tool.alias)), false, "two servers never share an alias");
  assert.equal(pinned.find((tool) => tool.name === "echo")?.alias.endsWith("_echo"), true);
});

test("a reapproval keeps the alias of a tool it already pinned", () => {
  const [first] = assignAliases(SERVER, parsed([echo]));
  const kept = { ...first, alias: `${first.alias}_kept` };
  const next = assignAliases(SERVER, parsed([echo, { ...echo, name: "echo2" }]), [kept]);
  assert.equal(next.find((tool) => tool.name === "echo")?.alias, kept.alias);
});

test("the diff names added, changed and removed tools", () => {
  const before = parsed([echo, remove, { ...echo, name: "inject" }]);
  const after = parsed([{ ...echo, description: "Echo fixture text (updated)" }, remove, { ...echo, name: "inspect_note" }]);
  assert.deepEqual(diffCatalogs(before, after), { added: ["inspect_note"], changed: ["echo"], removed: ["inject"] });
  assert.deepEqual(diffCatalogs(null, before), { added: ["delete_note", "echo", "inject"], changed: [], removed: [] });
  assert.deepEqual(diffCatalogs(before, before), { added: [], changed: [], removed: [] });
});

test("reapproval keeps identical choices, keeps changed Off, returns changed Always to Ask and drops removed tools", () => {
  const before = parsed([echo, remove, { ...echo, name: "inject" }, { ...echo, name: "stable" }]);
  const after = parsed([{ ...echo, description: "changed" }, { ...remove, description: "changed" }, { ...echo, name: "stable" }, { ...echo, name: "added" }]);
  const modes = new Map([["echo", "always"], ["delete_note", "off"], ["inject", "off"], ["stable", "always"]] as const);
  assert.deepEqual([...carryOverModes(before, after, modes)].sort(), [["delete_note", "off"], ["stable", "always"]]);
});

test("a stored pin parses back, and a corrupt one throws", () => {
  const pinned = assignAliases(SERVER, parsed([echo, remove]));
  assert.deepEqual(parsePinned(JSON.stringify(pinned)), pinned);
  assert.throws(() => parsePinned(JSON.stringify([{ ...pinned[0], alias: "github_echo" }])));
  assert.throws(() => parsePinned(JSON.stringify([pinned[0], { ...pinned[1], alias: pinned[0].alias }])));
  assert.throws(() => parsePinned("{"));
});
