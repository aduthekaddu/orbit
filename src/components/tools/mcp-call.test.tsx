import assert from "node:assert/strict";
import test from "node:test";
import type { UIMessage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { mcpCallText, type McpCallState, type McpCallView } from "@/lib/mcp/types";
import { callsInHistory, mcpCardModel, pendingAnswers, withCall } from "./mcp-call";
import { formatArgs, McpCallCardView, visible, type Decision } from "./mcp-call-card";

const ORIGIN = "http://127.0.0.1:43123";

function view(id: string, state: McpCallState, extra: Partial<McpCallView> = {}): McpCallView {
  return {
    callId: `call-${id}`, toolCallId: `tc-${id}`, approvalId: `call-${id}`, serverLabel: "Fixture server", origin: ORIGIN,
    toolName: "remove_note", hints: { destructiveHint: true }, mode: "ask", state, text: mcpCallText(state), ...extra,
  };
}

type ToolState = "approval-requested" | "approval-responded" | "output-available" | "output-denied";

// A tool part as the chat stores it, with the data part the server emits for the same call.
function pair(call: McpCallView, toolState: ToolState, input: unknown = { id: "1" }) {
  const approval = toolState === "approval-requested" ? { id: call.approvalId } : { id: call.approvalId, approved: toolState !== "output-denied" };
  const tool = {
    type: "tool-mcp_ab12cd34_remove_note", toolCallId: call.toolCallId, state: toolState, input, approval,
    ...(toolState === "output-available" ? { output: { untrusted: true, isError: false, content: [{ type: "text", text: "removed" }] } } : {}),
  };
  return [tool, { type: "data-mcp-call", id: call.callId, data: call }];
}

function reply(...parts: unknown[]): UIMessage {
  return { id: "reply", role: "assistant", parts: [{ type: "step-start" }, ...parts] as UIMessage["parts"] };
}

const user: UIMessage = { id: "prompt", role: "user", parts: [{ type: "text", text: "[qa:mcp-delete]" }] };
const idle: Decision = { kind: "idle" };

function card(messages: UIMessage[], toolCallId: string, decision: Decision = idle, busy = false) {
  const model = mcpCardModel(messages, toolCallId, busy);
  assert.ok(model, "the reply has a card for the call");
  return { model, html: renderToStaticMarkup(<McpCallCardView model={model} decision={decision} onDecide={() => {}} onContinue={() => {}} />) };
}

const decode = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const textOf = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const buttons = (html: string) => [...html.matchAll(/<(button|a)\b([^>]*)>(.*?)<\/\1>/gs)].map((match) => ({ attrs: match[2], text: textOf(match[3]) }));

test("a waiting call shows the saved destination, tool, hints and formatted arguments with Allow once and Deny", () => {
  const waiting = view("a", { status: "waiting" });
  const { model, html } = card([user, reply(...pair(waiting, "approval-requested"))], "tc-a");
  assert.equal(model.canDecide, true);
  assert.equal(model.offerContinue, false, "a waiting card has nothing to continue");
  const text = textOf(html);
  for (const expected of ["Waiting for approval", "Fixture server", ORIGIN, "remove_note", "Destructive"]) assert.ok(text.includes(expected), expected);
  assert.match(decode(html), /<pre[^>]*>\{\n {2}"id": "1"\n\}<\/pre>/, "the complete arguments, indented");
  assert.deepEqual(buttons(html).map((button) => button.text), ["Deny", "Allow once"]);
  assert.ok(buttons(html).every((button) => !/\sdisabled=""|\saria-disabled="/.test(button.attrs)), "both answers start enabled");
});

test("while an answer is sent both buttons stay focusable with aria-disabled and aria-busy", () => {
  const waiting = view("a", { status: "waiting" });
  const { html } = card([user, reply(...pair(waiting, "approval-requested"))], "tc-a", { kind: "submitting", approved: false });
  const answers = buttons(html);
  assert.equal(answers.length, 2);
  for (const button of answers) {
    assert.match(button.attrs, /aria-disabled="true"/);
    assert.match(button.attrs, /aria-busy="true"/);
    assert.doesNotMatch(button.attrs, /\sdisabled=""/, "a disabled button would drop focus to the page");
  }
});

test("a denied, succeeded, expired or unknown call shows the server's text and no answers", () => {
  const cases: [McpCallState, ToolState, string][] = [
    [{ status: "denied" }, "approval-requested", "Denied"],
    [{ status: "succeeded" }, "output-available", "Succeeded"],
    [{ status: "expired", reason: "permission-changed" }, "approval-requested", "Permission changed"],
    [{ status: "expired", reason: "catalog-changed" }, "approval-requested", "Server tools changed"],
    [{ status: "unknown" }, "output-available", "Outcome unknown — check the remote service before trying again"],
  ];
  for (const [state, toolState, text] of cases) {
    const call = view("a", state);
    const { model, html } = card([user, reply(...pair(call, toolState))], "tc-a", idle, true);
    assert.equal(model.canDecide, false, text);
    // A succeeded call's word follows a decorative success dot.
    assert.equal(/role="status"[^>]*>(?:<span aria-hidden="true"[^>]*><\/span>)?([^<]*)</.exec(html)?.[1], text);
    assert.ok(!buttons(html).some((button) => ["Allow once", "Deny"].includes(button.text)), `${text} has no answers`);
    assert.match(decode(html), /"id": "1"/, `${text} keeps the arguments`);
  }
});

test("a succeeded call opens to its output, and a tools change links to the Tools page", () => {
  const done = card([user, reply(...pair(view("a", { status: "succeeded" }), "output-available"))], "tc-a").html;
  assert.match(done, /<summary[^>]*>Output/);
  const changed = card([user, reply(...pair(view("a", { status: "expired", reason: "catalog-changed" }), "approval-requested"))], "tc-a", idle, true).html;
  assert.deepEqual(buttons(changed).filter((link) => /href="\/tools"/.test(link.attrs)).map((link) => link.text), ["Review tools"]);
});

test("the card trusts the server's state over the tool part: a stale request with a decided call cannot be answered", () => {
  const denied = view("a", { status: "denied" });
  assert.equal(mcpCardModel([user, reply(...pair(denied, "approval-requested"))], "tc-a", false)?.canDecide, false);
  const [tool] = pair(view("a", { status: "waiting" }), "approval-requested");
  const [, other] = pair(view("a", { status: "waiting" }, { approvalId: "other" }), "approval-requested");
  assert.equal(mcpCardModel([user, reply(tool, other)], "tc-a", false)?.canDecide, false, "the request and the call name different approvals");
});

test("a tool part with no call part yet has no card", () => {
  const tool = pair(view("a", { status: "waiting" }), "approval-requested")[0];
  assert.equal(mcpCardModel([user, reply(tool)], "tc-a", false), null);
  const broken = { type: "data-mcp-call", id: "call-a", data: { toolCallId: "tc-a", state: { status: "waiting" } } };
  assert.equal(mcpCardModel([user, reply(tool, broken)], "tc-a", false), null, "a call part that does not parse is ignored");
});

test("after reload with every card decided, the last card offers Continue once and the runtime gets the stored answers", () => {
  const denied = view("a", { status: "denied" });
  const allowed = view("b", { status: "allowed" }, { toolName: "echo", hints: {} });
  const messages = [user, reply(...pair(denied, "approval-requested"), ...pair(allowed, "approval-requested", { text: "hello" }))];
  assert.equal(mcpCardModel(messages, "tc-a", false)?.offerContinue, false);
  assert.equal(mcpCardModel(messages, "tc-b", false)?.offerContinue, true);
  assert.equal(mcpCardModel(messages, "tc-b", true)?.offerContinue, false, "no Continue while the chat streams or reconnects");
  assert.match(card(messages, "tc-b").html, />Continue</);
  assert.deepEqual(pendingAnswers(messages[1]), [
    { approvalId: "call-a", approved: false, reason: "Denied" },
    { approvalId: "call-b", approved: true },
  ]);
});

test("one waiting card in the step holds back Continue, and an answered request is not answered again", () => {
  const denied = view("a", { status: "denied" });
  const waiting = view("b", { status: "waiting" });
  const messages = [user, reply(...pair(denied, "approval-responded"), ...pair(waiting, "approval-requested"))];
  assert.equal(mcpCardModel(messages, "tc-b", false)?.offerContinue, false);
  assert.deepEqual(pendingAnswers(messages[1]), [], "the responded request needs nothing, the waiting one needs the owner");
});

test("a reply that already resumed into a later step offers no Continue", () => {
  const denied = view("a", { status: "denied" });
  const resumed: UIMessage = { ...reply(...pair(denied, "approval-responded")) };
  resumed.parts = [...resumed.parts, { type: "step-start" }, { type: "text", text: "The deletion was denied." }] as UIMessage["parts"];
  assert.equal(mcpCardModel([user, resumed], "tc-a", false)?.offerContinue, false);
  assert.equal(mcpCardModel([user, resumed, user], "tc-a", false)?.offerContinue, false);
});

test("withCall puts the server's copy in place of the streamed call part and keeps other messages", () => {
  const waiting = view("a", { status: "waiting" });
  const messages = [user, reply(...pair(waiting, "approval-requested"))];
  const next = withCall(messages, view("a", { status: "denied" }));
  assert.equal(next[0], messages[0]);
  assert.equal(mcpCardModel(next, "tc-a", false)?.call.text, "Denied");
  assert.equal(mcpCardModel(messages, "tc-a", false)?.call.text, "Waiting for approval", "the input is not changed");
  assert.equal(callsInHistory(next.map((message) => ({ message }))).get("call-a")?.state.status, "denied");
});

test("remote text is escaped, and invisible direction marks show as escapes", () => {
  const sneaky = view("a", { status: "waiting" }, { serverLabel: "<img src=x onerror=alert(1)>", toolName: "send\u202eetoner" });
  const { html } = card([user, reply(...pair(sneaky, "approval-requested", { to: "ann\u200b@example.com", note: "<b>hi</b>" }))], "tc-a");
  assert.doesNotMatch(html, /<img|<b>/);
  assert.ok(textOf(html).includes("send\\u202eetoner"));
  assert.equal(formatArgs({ to: "ann\u200b@example.com" }), '{\n  "to": "ann\\u200b@example.com"\n}');
  assert.equal(visible("plain"), "plain");
});
