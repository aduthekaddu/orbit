import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Redactor } from "../chat-errors";
import { MCP_FIELD_CHARS, MCP_TRUNCATED, wrapOutput } from "./execute";

test("bounds MCP output after masking credentials in text, structured strings and keys", () => {
  const credential = randomUUID();
  const redact = new Redactor({ apiKey: credential });
  const padding = "x".repeat(MCP_FIELD_CHARS - MCP_TRUNCATED.length - 8);
  const crossesLimit = `${padding}${credential} ${padding}`;
  const text = wrapOutput("Fixture", "echo", { content: [{ type: "text", text: crossesLimit }] }, redact);
  const structured = wrapOutput("Fixture", "echo", {
    content: [], structuredContent: { [crossesLimit]: crossesLimit },
  }, redact);
  const record = structured.structuredContent as Record<string, string>;
  const fields = [text.content?.[0].text, ...Object.keys(record), ...Object.values(record)];
  assert.equal(fields.length, 3);
  for (const field of fields) {
    assert.ok(typeof field === "string" && field.endsWith(MCP_TRUNCATED));
    assert.equal(field.length, MCP_FIELD_CHARS);
    assert.equal(field.includes(credential.slice(0, 8)), false, "no field retains the credential prefix");
  }
});
