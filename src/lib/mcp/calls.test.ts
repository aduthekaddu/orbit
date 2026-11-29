import assert from "node:assert/strict";
import test from "node:test";
import { callStateOf, isTerminal, stateColumns, transition, UNDISPATCHED, type McpCallEvent } from "./calls";
import { mcpCallText, type McpCallState } from "./types";

const waiting: McpCallState = { status: "waiting" };
const allowed: McpCallState = { status: "allowed" };
const dispatching: McpCallState = { status: "dispatching", claimedBy: "boot-a" };
const events: McpCallEvent[] = [
  { type: "allow" }, { type: "deny" }, { type: "claim", bootId: "boot-a" }, { type: "expire", reason: "permission-changed" },
  { type: "check-failed", code: "unreachable" },
  { type: "not-sent", reason: "unreachable" }, { type: "finish", isError: false }, { type: "finish", isError: true }, { type: "lose" },
];

function moves(state: McpCallState) {
  return events.flatMap((event) => {
    const next = transition(state, event);
    return next ? [[event.type + ("isError" in event ? `:${event.isError}` : ""), next.status]] : [];
  });
}

test("each status has exactly the moves the plan lists", () => {
  assert.deepEqual(moves(waiting), [["allow", "allowed"], ["deny", "denied"], ["expire", "expired"], ["check-failed", "not-sent"]]);
  assert.deepEqual(moves(allowed), [["claim", "dispatching"], ["expire", "expired"], ["check-failed", "not-sent"], ["not-sent", "not-sent"]]);
  assert.deepEqual(moves(dispatching), [["finish:false", "succeeded"], ["finish:true", "failed"], ["lose", "unknown"]]);
  for (const state of [{ status: "succeeded" }, { status: "failed" }, { status: "denied" }, { status: "unknown" }, { status: "expired", reason: "skipped" }, { status: "not-sent", reason: "invalid" }] as McpCallState[]) {
    assert.deepEqual(moves(state), [], state.status);
    assert.equal(isTerminal(state), true, state.status);
  }
  assert.equal(isTerminal(waiting), false);
  assert.deepEqual(transition(allowed, { type: "claim", bootId: "boot-b" }), { status: "dispatching", claimedBy: "boot-b" });
  assert.deepEqual(transition(waiting, { type: "expire", reason: "turned-off" }), { status: "expired", reason: "turned-off" });
});

test("sweeps expire only calls nothing has sent", () => {
  assert.deepEqual([...UNDISPATCHED], ["waiting", "allowed"]);
});

test("a failed connection check settles only calls that have not been sent", () => {
  const unreachable = { type: "check-failed", code: "unreachable" } as const;
  const result = { status: "not-sent", reason: "unreachable" };
  assert.deepEqual(transition(waiting, unreachable), result);
  assert.deepEqual(transition(allowed, unreachable), result);
  assert.equal(transition(dispatching, unreachable), null);
  assert.equal(transition({ status: "succeeded" }, unreachable), null);
  assert.deepEqual(transition(waiting, { type: "check-failed", code: "sign-in" }), { status: "expired", reason: "sign-in" });
  assert.deepEqual(transition(allowed, { type: "check-failed", code: "blocked" }), { status: "expired", reason: "policy" });
});

test("a claim left by another process reads as unknown, and a corrupt row throws", () => {
  assert.deepEqual(callStateOf({ status: "dispatching", reason: null, claimedBy: "boot-a" }, "boot-a"), dispatching);
  assert.deepEqual(callStateOf({ status: "dispatching", reason: null, claimedBy: "boot-a" }, "boot-b"), { status: "unknown" });
  assert.deepEqual(callStateOf({ status: "expired", reason: "skipped", claimedBy: null }), { status: "expired", reason: "skipped" });
  assert.throws(() => callStateOf({ status: "expired", reason: "nope", claimedBy: null }));
  assert.throws(() => callStateOf({ status: "dispatching", reason: null, claimedBy: null }));
  assert.throws(() => callStateOf({ status: "paused" as "waiting", reason: null, claimedBy: null }));
  assert.deepEqual(stateColumns({ status: "not-sent", reason: "sign-in" }), { status: "not-sent", reason: "sign-in" });
  assert.deepEqual(stateColumns(dispatching), { status: "dispatching", reason: null, claimedBy: "boot-a" });
});

test("cards show the exact text for every state", () => {
  const texts: [McpCallState, string][] = [
    [waiting, "Waiting for approval"], [allowed, "Allowed"], [dispatching, "Running"], [{ status: "succeeded" }, "Succeeded"],
    [{ status: "failed" }, "Failed"], [{ status: "denied" }, "Denied"],
    [{ status: "expired", reason: "permission-changed" }, "Permission changed"], [{ status: "expired", reason: "turned-off" }, "Turned off in this chat"],
    [{ status: "expired", reason: "disconnected" }, "Disconnected"], [{ status: "expired", reason: "catalog-changed" }, "Server tools changed"],
    [{ status: "expired", reason: "connection-changed" }, "Connection changed"], [{ status: "expired", reason: "policy" }, "Blocked by hosting policy"],
    [{ status: "expired", reason: "skipped" }, "Skipped"], [{ status: "expired", reason: "sign-in" }, "Sign in again"],
    [{ status: "not-sent", reason: "unreachable" }, "Failed before sending"],
    [{ status: "unknown" }, "Outcome unknown — check the remote service before trying again"],
  ];
  for (const [state, text] of texts) assert.equal(mcpCallText(state), text);
});
