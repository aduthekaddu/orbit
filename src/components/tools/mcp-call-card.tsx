"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import Link from "next/link";
import { z } from "zod";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { useAISDKChat } from "@assistant-ui/react-ai-sdk";
import type { UIMessage } from "ai";
import { CaretRightIcon, PlugsConnectedIcon } from "@phosphor-icons/react";
import { disclosureBody, disclosureTrigger } from "@/components/chat/disclosure";
import { useChatId } from "@/components/chat/chat-id";
import { useReplyLink } from "@/components/chat/reply-link";
import { OrbitMark } from "@/components/orbit-mark";
import { Button } from "@/components/ui/button";
import { ScrollFade } from "@/components/ui/scroll-fade";
import type { McpCallView } from "@/lib/mcp/types";
import { requestJson } from "@/lib/request-json";
import type { ToolRunEnd } from "@/lib/tools/run-status";
import { cn } from "@/lib/utils";
import { GenericOutput } from "./generic-output";
import { callsInHistory, mcpCardModel, pendingAnswers, withCall, type McpCardModel } from "./mcp-call";
import { hintWords, mcpDecisionSchema } from "./mcp-view";
import { Alert } from "@/components/page/failure";
import { ToolLine } from "./tool-line";

/** A card's own request: idle, sending an answer, or reading the chat back after an answer whose reply was lost. */
export type Decision =
  | { kind: "idle"; error?: string }
  | { kind: "submitting"; approved: boolean }
  | { kind: "checking"; error: string };

const IDLE: Decision = { kind: "idle" };

// Bidirectional and zero-width marks could make an identifier read as another. They show as escapes instead.
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
export const visible = (text: string) => text.replace(INVISIBLE, (mark) => `\\u${mark.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** The arguments as the server saved them, indented, with every value escaped by JSON and React. */
export const formatArgs = (args: unknown) => (args === undefined ? null : visible(JSON.stringify(args, null, 2)));

const statusTone = (call: McpCallView) => {
  switch (call.state.status) {
    case "succeeded": return "text-muted-foreground";
    case "failed":
    case "unknown":
    case "not-sent": return "text-destructive";
    case "waiting": return "text-foreground";
    default: return "text-muted-foreground";
  }
};

/** Where to fix a call that stopped for a reason the Tools page can fix. */
function recoveryFor(call: McpCallView): string | null {
  const { state } = call;
  if (state.status === "not-sent" && state.reason === "unreachable") return "Test connection";
  if ((state.status === "not-sent" || state.status === "expired") && state.reason === "catalog-changed") return "Review tools";
  if ((state.status === "not-sent" || state.status === "expired") && state.reason === "sign-in") return "Sign in";
  if (state.status === "expired" && state.reason === "connection-changed") return "Test connection";
  return null;
}

export function McpCallCardView({
  model,
  decision,
  onDecide,
  onContinue,
  statusRef,
}: {
  model: McpCardModel;
  decision: Decision;
  onDecide: (approved: boolean) => void;
  onContinue: () => void;
  statusRef?: Ref<HTMLSpanElement>;
}) {
  const { call, canDecide, offerContinue } = model;
  const args = formatArgs(model.args);
  const hints = hintWords(call.hints);
  const busy = decision.kind !== "idle";
  const error = decision.kind === "idle" ? decision.error : decision.kind === "checking" ? decision.error : undefined;
  const recovery = recoveryFor(call);
  const choice = (approved: boolean, label: string, variant: "default" | "outline") => {
    const pressed = decision.kind === "submitting" && decision.approved === approved;
    return (
      <Button
        type="button"
        variant={variant}
        size="sm"
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        onClick={() => { if (!busy) onDecide(approved); }}
        className="aria-disabled:cursor-default aria-disabled:opacity-50 max-sm:min-h-touch"
      >
        {pressed ? <OrbitMark busy tone="mono" className="size-3.5" /> : null}
        {label}
      </Button>
    );
  };
  return (
    <section data-mcp-call={call.callId} data-mcp-status={call.state.status} className="my-3 min-w-0 max-w-chat rounded-lg border bg-card first:mt-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2.5 text-meta">
        {call.state.status === "dispatching" ? (
          <OrbitMark busy tone="mono" className="size-4 shrink-0" />
        ) : (
          <PlugsConnectedIcon weight="regular" className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span data-mcp-tool-name className="min-w-0 font-mono font-medium wrap-anywhere">{visible(call.toolName)}</span>
        <span ref={statusRef} tabIndex={-1} role="status" className={cn("ml-auto min-w-0 text-right wrap-anywhere outline-none", statusTone(call))}>
          {call.state.status === "succeeded" && <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-success align-middle" />}
          {call.text}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-2.5 p-3">
        <p className="min-w-0 text-meta text-muted-foreground wrap-anywhere">
          <span data-mcp-server-label className="text-foreground">{visible(call.serverLabel)}</span>
          {" · "}
          <span data-mcp-origin className="font-mono">{call.origin}</span>
        </p>
        {hints.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {hints.map((word) => (
              <span key={word} className={cn("rounded-sm border px-1.5 text-meta", word === "Destructive" ? "border-destructive/40 text-destructive" : "text-muted-foreground")}>
                {word}
              </span>
            ))}
          </span>
        ) : null}
        {args !== null ? (
          <ScrollFade axis="y" fade="var(--bg-sunken)" className="rounded-md bg-sunken" scrollerClassName="max-h-tool-content" scrollerLabel="Arguments">
            <pre data-mcp-args className="p-3 font-mono text-code whitespace-pre-wrap text-foreground wrap-anywhere">{args}</pre>
          </ScrollFade>
        ) : null}
        {model.output !== undefined ? (
          <details className="group/output min-w-0">
            <summary className={cn(disclosureTrigger, "w-fit group-open/output:text-foreground")}>
              Output
              <CaretRightIcon weight="regular" className="size-3 shrink-0 transition-transform duration-200 ease-out group-open/output:rotate-90" />
            </summary>
            <div className={disclosureBody}>
              <GenericOutput output={model.output} />
            </div>
          </details>
        ) : null}
        {error ? <Alert text={error} /> : null}
        {canDecide ? (
          <div className="flex flex-wrap justify-end gap-2">
            {choice(false, "Deny", "outline")}
            {choice(true, "Allow once", "default")}
          </div>
        ) : null}
        {offerContinue || recovery ? (
          <div className="flex flex-wrap justify-end gap-2">
            {recovery ? (
              <Button asChild variant="outline" size="sm" className="max-sm:min-h-touch">
                <Link href="/tools">{recovery}</Link>
              </Button>
            ) : null}
            {offerContinue ? (
              <Button type="button" size="sm" className="max-sm:min-h-touch" onClick={onContinue}>Continue</Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

const historySchema = z.object({
  messages: z.array(z.object({ message: z.object({ id: z.string(), role: z.enum(["system", "user", "assistant"]), parts: z.array(z.unknown()) }) })),
});

const LOST = "Could not save the answer.";

/**
 * An MCP call in a reply. The answer goes to the decision route first; only after the server records it does the
 * runtime get its approval response, so `sendAutomaticallyWhen` continues the reply through POST /api/chat.
 */
export function McpRunCard({ props, end }: { props: ToolCallMessagePartProps; end: ToolRunEnd }) {
  const chat = useAISDKChat();
  const chatId = useChatId();
  const reply = useReplyLink();
  const [decision, setDecision] = useState<Decision>(IDLE);
  const statusRef = useRef<HTMLSpanElement>(null);
  const focusStatus = useRef(false);
  const messages = chat?.messages;
  const latest = useRef(messages);
  useEffect(() => {
    latest.current = messages;
  }, [messages]);
  const busy = chat?.status === "submitted" || chat?.status === "streaming" || reply.kind === "reconnecting" || reply.kind === "stopping";
  const model = messages ? mcpCardModel(messages, props.toolCallId, busy) : null;

  useEffect(() => {
    if (!focusStatus.current || model?.canDecide) return;
    focusStatus.current = false;
    // The buttons are gone, so focus would fall to the page. The status that replaced them takes it.
    statusRef.current?.focus();
  });

  if (!model || !chat) return <ToolLine kind="generic" props={props} end={end} />;
  const helpers = chat;
  const call = model.call;

  // The runtime gets the answers the server holds for the reply's last step. Once none is missing it sends.
  async function answerRuntime(saved: McpCallView) {
    helpers.setMessages((current) => withCall(current, saved));
    const next = withCall(latest.current ?? [], saved);
    const message = next.find((candidate) => candidate.parts.some((part) => "toolCallId" in part && part.toolCallId === props.toolCallId));
    if (!message) return;
    for (const answer of pendingAnswers(message as UIMessage)) {
      await helpers.addToolApprovalResponse({ id: answer.approvalId, approved: answer.approved, reason: answer.reason });
    }
  }

  function reconcile(error: string) {
    setDecision({ kind: "checking", error });
    void requestJson(`/api/chats/${encodeURIComponent(chatId)}`, { method: "GET" }, {
      parse: historySchema,
      onOk: (history) => {
        const saved = callsInHistory(history.messages as { message: UIMessage }[]).get(call.callId);
        if (saved && saved.state.status !== "waiting") {
          setDecision(IDLE);
          focusStatus.current = true;
          void answerRuntime(saved);
          return;
        }
        setDecision({ kind: "idle", error });
      },
      onFailed: () => setDecision({ kind: "idle", error }),
    });
  }

  function decide(approved: boolean) {
    const approvalId = call.approvalId;
    if (decision.kind !== "idle" || !approvalId) return;
    setDecision({ kind: "submitting", approved });
    void requestJson(`/api/mcp/approvals/${encodeURIComponent(approvalId)}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approved }),
    }, {
      parse: mcpDecisionSchema,
      onOk: ({ call: saved }) => {
        setDecision(IDLE);
        focusStatus.current = true;
        void answerRuntime(saved);
      },
      // A conflict, a lost answer or an unreadable one: the chat's stored call says what happened.
      onFailed: (failure) => reconcile((failure.kind === "http" && failure.error) || LOST),
    });
  }

  async function resume() {
    const message = (latest.current ?? []).find((candidate) => candidate.parts.some((part) => "toolCallId" in part && part.toolCallId === props.toolCallId));
    const answers = message ? pendingAnswers(message as UIMessage) : [];
    if (answers.length === 0) {
      await helpers.sendMessage();
      return;
    }
    for (const answer of answers) {
      await helpers.addToolApprovalResponse({ id: answer.approvalId, approved: answer.approved, reason: answer.reason });
    }
  }

  return <McpCallCardView model={model} decision={decision} onDecide={decide} onContinue={() => void resume()} statusRef={statusRef} />;
}
