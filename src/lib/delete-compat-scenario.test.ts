import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const scenario = pathToFileURL(path.resolve(".agents/skills/verify-orbit/scenarios/delete-compat.mjs"));

for (const captureFails of [false, true]) {
  test(`delete-compat reports the blocked row action and preserves its error when capture ${captureFails ? "fails" : "succeeds"}`, async () => {
    const { default: run } = await import(scenario.href);
    const timeout = new Error([
      "locator.click: Timeout 30000ms exceeded.",
      "  - waiting for getByRole('button', { name: 'Actions for private-title' })",
      "  - <div data-test='private-value'>…</div> intercepts pointer events\n".repeat(100),
    ].join("\n"));
    const row = {
      first: () => row,
      locator: () => row,
      hover: async () => {},
      getByRole: () => ({ click: async () => { throw timeout; } }),
    };
    const view = {
      on() {},
      request: { post: async () => ({ ok: () => true, json: async () => ({ id: "fixture" }) }) },
      goto: async () => {},
      locator: () => row,
    };
    let closed = false;
    const child = {
      addCookies() {},
      addInitScript() {},
      newPage: () => view,
      close() { closed = true; },
    };
    const page = { context: () => ({ cookies: () => [], browser: () => ({ newContext: () => child }) }) };
    const failures: string[] = [];
    const shots: string[] = [];

    await assert.rejects(run({
      page,
      origin: "https://orbit.invalid",
      step(name: string, ok: boolean, detail: string) {
        if (!ok) failures.push(`${name}: ${detail}`);
      },
      async shot(name: string, target: unknown) {
        if (!closed && target === view) shots.push(name);
        if (captureFails) throw new Error("capture failed");
      },
    }), (error: unknown) => error === timeout);

    assert.equal(closed, true);
    assert.deepEqual(shots, ["delete-compat-1440-error"]);
    assert.deepEqual(failures, ["1440: click Actions for chat: intercepts pointer events"]);
  });
}
