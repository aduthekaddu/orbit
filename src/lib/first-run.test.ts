import assert from "node:assert/strict";
import test from "node:test";
import { createTestAccount } from "./auth-test-helpers";
import { firstRun } from "./instance-settings";

test("an instance is in first run until its first account exists", async () => {
  assert.equal(firstRun(), true);
  await createTestAccount({ role: "admin", email: "admin@orbit.test", name: "Admin A" });
  assert.equal(firstRun(), false);
});
