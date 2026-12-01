import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { devDependencies }: { devDependencies: Record<string, string> } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

test("Orbit declares the provider types at the version ai uses", () => {
  const { packages }: { packages: Record<string, { dependencies: Record<string, string> }> } = JSON.parse(
    readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"),
  );
  const providerVersion = packages["node_modules/ai"].dependencies["@ai-sdk/provider"];
  assert.ok(providerVersion, "ai must declare its provider version");
  assert.equal(devDependencies["@ai-sdk/provider"], providerVersion, "Declare @ai-sdk/provider in devDependencies at the version ai uses");
});

test("Orbit declares the types for its hast imports", () => {
  assert.ok(devDependencies["@types/hast"], "Declare @types/hast in devDependencies");
});
