"use client";

import { createContext, useCallback, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { useAISDKChat } from "@assistant-ui/react-ai-sdk";
import type { UseChatHelpers } from "@ai-sdk/react";
import type { ChatOnFinishCallback, UIMessage } from "ai";
import { z } from "zod";
import { pathTo, type toRepository } from "@/lib/chat-tree";
import { requestJson } from "@/lib/request-json";

const RETRY_MS = [250, 500, 1_000, 2_000, 4_000, 5_000];
const STOP_FALLBACK_MS = 1_500;

type Attached = { kind: "attached"; replyId: string };
type Reconnecting = { kind: "reconnecting"; replyId: string; attempt: number };
type ActiveReply = Attached | Reconnecting;
type IdleOrActive = ActiveReply | { kind: "attached"; replyId: null } | { kind: "lost"; replyId: string };
type ReplyLinkState = IdleOrActive
  | { kind: "stopping"; reply: IdleOrActive; request: "sending" | "confirmed" };

// `recovering` is true while a send that lost its headers may still turn out to have a saved reply the thread lacks.
type Snapshot = { state: ReplyLinkState; stopError: string; clockOffsetMs: number; recovering: boolean };
type ResumeAttempt = { signal: AbortSignal; controller: AbortController; target: Reconnecting; status?: number };
type RefreshedChat = { history: ReturnType<typeof toRepository>; headId: string | null; liveReplyId: string | null };
// What the tab knew about a send before it started: the prompt, and every reply its live thread held at that moment.
type SendEvidence = { promptId: string; held: ReadonlySet<string> };
// Recovery of a send whose response headers never arrived. `initial` waits for the first mount. `awaiting-refresh`
// waits for a page that shows what the server saved. `showing` has decided on exactly one saved reply and waits for the
// thread to drop its failure before it shows that reply. The decision and its path never change after that.
type Recovery =
  | { kind: "initial" | "idle" }
  | { kind: "awaiting-refresh"; evidence: SendEvidence; staleHistory: RefreshedChat["history"] | null; refreshed: boolean }
  | { kind: "showing"; promptId: string; path: UIMessage[] };
type RecoveryEvent =
  | { kind: "send" }
  | { kind: "lost-send"; promptId: string }
  | { kind: "settled" }
  | { kind: "view"; page: RefreshedChat; tail: string | null; failureShown: boolean; ready: boolean };
type LostSendOutcome = { kind: "running"; replyId: string } | { kind: "saved"; path: UIMessage[] } | { kind: "none" };

function activeReply(state: ReplyLinkState): ActiveReply | null {
  const reply = state.kind === "stopping" ? state.reply : state;
  if (reply.kind === "reconnecting" || (reply.kind === "attached" && reply.replyId !== null)) return reply;
  return null;
}

function savedPath(messages: readonly { parentId: string | null; message: UIMessage }[], endId: string): UIMessage[] {
  return pathTo(messages.map(({ message, parentId }) => ({ ...message, parentId })), endId)
    .map(({ parentId: _parentId, ...message }) => message);
}

function replyIdsOf(promptId: string, messages: readonly { parentId: string | null; message: UIMessage }[]) {
  return messages.filter(({ parentId, message }) => parentId === promptId && message.role === "assistant")
    .map(({ message }) => message.id);
}

// The reply to this send is a saved reply of its prompt that the tab did not hold when the send started. Two of them
// mean another tab answered the same prompt too, and nothing says which is ours.
function lostSendOutcome({ promptId, held }: SendEvidence, { history, headId, liveReplyId }: RefreshedChat): LostSendOutcome {
  const fresh = replyIdsOf(promptId, history.messages).filter((id) => !held.has(id));
  if (fresh.length === 1) return { kind: "saved", path: savedPath(history.messages, fresh[0]!) };
  if (fresh.length === 0 && headId === promptId && liveReplyId) return { kind: "running", replyId: liveReplyId };
  return { kind: "none" };
}

type Chat = Pick<UseChatHelpers<UIMessage>, "resumeStream" | "clearError" | "setMessages" | "stop"> & {
  // The ids of every assistant message the tab's own thread holds, on every branch.
  liveReplyIds: () => ReadonlySet<string>;
};
type Finish = Pick<Parameters<ChatOnFinishCallback<UIMessage>>[0], "isDisconnect" | "isAbort" | "messages">;

const stoppedReply = z.object({ ok: z.literal(true), stopped: z.boolean() });
const savedMessage = z.looseObject({
  id: z.string(),
  role: z.enum(["system", "user", "assistant"]),
  parts: z.array(z.looseObject({ type: z.string() })),
});
const savedChat = z.object({
  headId: z.string().nullable(),
  messages: z.array(z.object({
    parentId: z.string().nullable(),
    message: z.custom<UIMessage>((value) => savedMessage.safeParse(value).success),
  })),
});

function readCheckpoint(key: string) {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeCheckpoint(key: string, replyId: string | null) {
  try {
    if (replyId === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, replyId);
  } catch {
    // The in-memory checkpoint still works when a browser blocks storage.
  }
}

export function createReplyLink(chatId: string, refresh: () => void, now = Date.now) {
  const key = `orbit-stream:${chatId}`;
  const api = `/api/chats/${encodeURIComponent(chatId)}`;
  const initial = { state: { kind: "attached", replyId: null }, stopError: "", clockOffsetMs: 0, recovering: false } satisfies Snapshot;
  let snapshot: Snapshot = initial;
  const listeners = new Set<() => void>();
  let connection: { chat: Chat; controller: AbortController } | null = null;
  let attempt: ResumeAttempt | null = null;
  let recovery: Recovery = { kind: "initial" };
  let heldAtSend: ReadonlySet<string> = new Set();
  let viewedHistory: RefreshedChat["history"] | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;

  function update(state: ReplyLinkState, stopError = activeReply(state) ? snapshot.stopError : "") {
    snapshot = { ...snapshot, state, stopError };
    for (const render of listeners) render();
  }

  function setRecovery(next: Recovery) {
    recovery = next;
    const recovering = next.kind === "showing" || (next.kind === "awaiting-refresh" && !next.refreshed);
    if (snapshot.recovering === recovering) return;
    snapshot = { ...snapshot, recovering };
    for (const render of listeners) render();
  }

  function syncClock(serverTime: number) {
    const clockOffsetMs = now() - serverTime;
    if (snapshot.clockOffsetMs === clockOffsetMs) return;
    snapshot = { ...snapshot, clockOffsetMs };
    for (const render of listeners) render();
  }

  function updateReply(reply: ActiveReply) {
    const { state } = snapshot;
    update(state.kind === "stopping" ? { ...state, reply } : reply);
  }

  function reconnecting() {
    const { state } = snapshot;
    if (state.kind === "stopping" && state.request === "sending") return null;
    const reply = activeReply(state);
    return reply?.kind === "reconnecting" ? reply : null;
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    const reply = reconnecting();
    if (!reply || !connection || attempt) return;
    retryTimer = setTimeout(wake, RETRY_MS[reply.attempt] ?? RETRY_MS[RETRY_MS.length - 1]);
  }

  function settle(state: { kind: "attached"; replyId: null } | { kind: "lost"; replyId: string }) {
    writeCheckpoint(key, null);
    update(state);
  }

  function lost(replyId: string) {
    connection?.chat.clearError();
    settle({ kind: "lost", replyId });
  }

  async function resume() {
    clearTimeout(retryTimer);
    const target = reconnecting();
    const active = connection;
    if (!target || !active || attempt ||
      navigator.onLine === false || document.visibilityState !== "visible") return;
    const controller = new AbortController();
    const signal = AbortSignal.any([active.controller.signal, controller.signal]);
    const request: ResumeAttempt = { signal, controller, target };
    const { replyId } = target;
    const stillReconnecting = () => !signal.aborted && reconnecting()?.replyId === replyId;
    attempt = request;
    try {
      await active.chat.resumeStream({ body: { replyId } });
      if (!stillReconnecting()) return;
      if (request.status === 204) {
        await requestJson(api, { signal }, {
          parse: savedChat,
          onOk: ({ messages }) => {
            if (!stillReconnecting()) return;
            if (!messages.some(({ message }) => message.id === replyId)) {
              lost(replyId);
              return;
            }
            active.chat.setMessages(savedPath(messages, replyId));
            active.chat.clearError();
            settle({ kind: "attached", replyId: null });
            refresh();
          },
          onFailed: (failure) => {
            if (stillReconnecting() && failure.kind !== "network" &&
              !(failure.kind === "http" && failure.status >= 500)) lost(replyId);
          },
        });
      } else if (request.status && request.status >= 400 && request.status < 500 && request.status !== 429) {
        lost(replyId);
      }
      if (stillReconnecting()) updateReply({ ...target, attempt: target.attempt + 1 });
    } finally {
      attempt = null;
      scheduleRetry();
    }
  }

  function wake() {
    if (recovery.kind === "awaiting-refresh" && connection &&
        navigator.onLine && document.visibilityState === "visible") {
      refresh();
      return;
    }
    void resume();
  }

  function reconnect(replyId: string) {
    writeCheckpoint(key, replyId);
    update({ kind: "reconnecting", replyId, attempt: 0 });
    wake();
  }

  // The one place recovery changes state. What the user does (a send, a branch switch) always ends it.
  function recover(event: RecoveryEvent) {
    switch (event.kind) {
      case "send":
        heldAtSend = connection?.chat.liveReplyIds() ?? new Set();
        setRecovery({ kind: "idle" });
        return;
      case "settled":
        setRecovery({ kind: "idle" });
        return;
      case "lost-send":
        setRecovery({
          kind: "awaiting-refresh",
          evidence: { promptId: event.promptId, held: heldAtSend },
          staleHistory: viewedHistory,
          refreshed: false,
        });
        return;
      case "view": {
        const { history } = event.page;
        viewedHistory = history;
        const active = connection;
        if (!active || (recovery.kind !== "awaiting-refresh" && recovery.kind !== "showing")) return;
        if (snapshot.state.kind !== "attached" || snapshot.state.replyId) return;
        const promptId = recovery.kind === "showing" ? recovery.promptId : recovery.evidence.promptId;
        if (event.tail !== promptId) {
          setRecovery({ kind: "idle" });
          return;
        }
        if (!event.ready) return;
        if (recovery.kind === "showing") {
          if (event.failureShown) {
            active.chat.clearError();
            return;
          }
          const { path } = recovery;
          setRecovery({ kind: "idle" });
          active.chat.setMessages(path);
          return;
        }
        // A view the thread causes by itself, such as the failure appearing, still carries the page from before the send.
        if (history === recovery.staleHistory) return;
        const outcome = lostSendOutcome(recovery.evidence, event.page);
        if (outcome.kind === "none") {
          setRecovery({ ...recovery, refreshed: true });
          return;
        }
        if (outcome.kind === "running") {
          setRecovery({ kind: "idle" });
          reconnect(outcome.replyId);
          return;
        }
        if (event.failureShown) {
          // The thread keeps a failure it shows as a sibling of a reply that arrives in the same render, which would
          // add a branch. This view decides the one reply, and the next view shows it once the failure is gone. The
          // path is fixed now, so a page that arrives in between cannot change what shows.
          active.chat.clearError();
          setRecovery({ kind: "showing", promptId, path: outcome.path });
          return;
        }
        setRecovery({ kind: "idle" });
        active.chat.setMessages(outcome.path);
        return;
      }
    }
  }

  function accept(replyId: string) {
    recover({ kind: "settled" });
    writeCheckpoint(key, replyId);
    if (snapshot.state.kind === "stopping") {
      update({ ...snapshot.state, reply: { kind: "attached", replyId } }, "");
      return;
    }
    update({ kind: "attached", replyId }, "");
  }

  function finish({ isDisconnect, isAbort, messages }: Finish) {
    if (!connection || isAbort) return;
    clearTimeout(stopTimer);
    const reply = activeReply(snapshot.state);
    if (isDisconnect && reply) {
      updateReply({ kind: "reconnecting", replyId: reply.replyId, attempt: attempt?.target.attempt ?? 0 });
      scheduleRetry();
      return;
    }
    if (snapshot.state.kind === "stopping") {
      if (isDisconnect && snapshot.state.request === "sending") return;
      recover({ kind: "settled" });
      settle({ kind: "attached", replyId: null });
      refresh();
      return;
    }
    const prompt = isDisconnect ? messages.at(-1) : undefined;
    recover(prompt?.role === "user" ? { kind: "lost-send", promptId: prompt.id } : { kind: "settled" });
    settle({ kind: "attached", replyId: null });
    refresh();
  }

  function reconnectResponse(status: number) {
    if (!attempt || attempt.signal.aborted) return;
    attempt.status = status;
    if (status === 200) {
      const reply = activeReply(snapshot.state);
      if (reply?.kind === "reconnecting" && reply.replyId === attempt.target.replyId) {
        connection?.chat.clearError();
        updateReply({ kind: "attached", replyId: reply.replyId });
      }
    }
  }

  function replaceStream(chat: Chat) {
    attempt?.controller.abort();
    void chat.stop().then(wake);
  }

  function armStopFallback(chat: Chat) {
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => {
      const reply = activeReply(snapshot.state);
      if (reply) {
        updateReply({ kind: "reconnecting", replyId: reply.replyId, attempt: attempt?.target.attempt ?? 0 });
        replaceStream(chat);
        return;
      }
      if (snapshot.state.kind !== "stopping") return;
      recover({ kind: "settled" });
      void chat.stop();
      settle({ kind: "attached", replyId: null });
      refresh();
    }, STOP_FALLBACK_MS);
  }

  async function stop() {
    const active = connection;
    const { state } = snapshot;
    if (!active || state.kind === "stopping") return;
    let targetState: IdleOrActive = state;
    for (;;) {
      const replyId = activeReply(targetState)?.replyId ?? null;
      const next: { reply: ActiveReply | null } = { reply: null };
      clearTimeout(retryTimer);
      update({ kind: "stopping", reply: targetState, request: "sending" }, "");
      await requestJson(`${api}/stop`, { method: "POST", signal: active.controller.signal }, {
        parse: stoppedReply,
        onOk: ({ stopped }) => {
          const { state: current } = snapshot;
          if (current.kind !== "stopping" || current.request !== "sending") return;
          const currentReply = activeReply(current);
          if (replyId !== null && currentReply?.replyId !== replyId) return;
          if (!stopped && replyId === null && currentReply !== null) {
            next.reply = currentReply;
            return;
          }
          if (!stopped && currentReply?.kind !== "reconnecting") {
            recover({ kind: "settled" });
            void active.chat.stop();
            settle({ kind: "attached", replyId: null });
            refresh();
            return;
          }
          update({ ...current, request: "confirmed" });
          if (currentReply?.kind === "reconnecting") {
            if (attempt) replaceStream(active.chat);
            else wake();
            return;
          }
          armStopFallback(active.chat);
        },
        onFailed: () => {
          const { state: current } = snapshot;
          if (current.kind !== "stopping" || current.request !== "sending") return;
          if (replyId !== null && activeReply(current)?.replyId !== replyId) return;
          update(current.reply, "Could not stop");
          scheduleRetry();
        },
      });
      if (!next.reply) return;
      targetState = next.reply;
    }
  }

  return {
    accept,
    finish,
    reconnectResponse,
    syncClock,
    stop,
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initial,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect(chat: Chat) {
      const controller = new AbortController();
      connection = { chat, controller };
      window.addEventListener("online", wake, { signal: controller.signal });
      document.addEventListener("visibilitychange", wake, { signal: controller.signal });
      scheduleRetry();
      return () => {
        controller.abort();
        if (connection?.controller !== controller) return;
        connection = null;
        clearTimeout(retryTimer);
        clearTimeout(stopTimer);
        if (attempt?.signal.aborted) {
          const reply = activeReply(snapshot.state);
          if (reply?.kind === "attached") {
            updateReply({ kind: "reconnecting", replyId: reply.replyId, attempt: attempt.target.attempt });
          }
          void chat.stop();
        }
      };
    },
    mount(liveReplyId: string | null, savedIds: ReadonlySet<string>, restorePending: boolean) {
      if (recovery.kind !== "initial") return;
      setRecovery({ kind: "idle" });
      if (snapshot.state.kind !== "attached" || snapshot.state.replyId) return;
      const stored = readCheckpoint(key);
      if (stored && savedIds.has(stored)) writeCheckpoint(key, null);
      const replyId = liveReplyId ?? (restorePending ? stored : null);
      if (replyId && !savedIds.has(replyId)) reconnect(replyId);
    },
    sendStarted: () => recover({ kind: "send" }),
    view: (view: Omit<Extract<RecoveryEvent, { kind: "view" }>, "kind">) => recover({ kind: "view", ...view }),
  };
}

type Link = ReturnType<typeof createReplyLink>;
const ReplyLinkContext = createContext<Link | null>(null);
const noSubscribe = () => () => {};
const emptySnapshot: Snapshot = { state: { kind: "attached", replyId: null }, stopError: "", clockOffsetMs: 0, recovering: false };
const getEmptySnapshot = () => emptySnapshot;

export function useReplyLink() {
  const link = useContext(ReplyLinkContext);
  const { state, stopError, clockOffsetMs } = useSyncExternalStore(
    link?.subscribe ?? noSubscribe,
    link?.getSnapshot ?? getEmptySnapshot,
    link?.getServerSnapshot ?? getEmptySnapshot,
  );
  return { kind: state.kind, stopError, clockOffsetMs, canStop: link !== null && state.kind !== "stopping", stop: link?.stop };
}

export function ReplyLink({
  link, historyLoaded, history, headId, liveReplyId, savedIds, restorePending, children,
}: {
  link: Link;
  historyLoaded: boolean;
  history: RefreshedChat["history"];
  headId: string | null;
  liveReplyId: string | null;
  savedIds: ReadonlySet<string>;
  restorePending: boolean;
  children: ReactNode;
}) {
  const chat = useAISDKChat();
  const aui = useAui();
  const liveReplyIds = useCallback(() => new Set(aui.thread().export().messages
    .filter(({ message }) => message.role === "assistant").map(({ message }) => message.id)), [aui]);
  const { resumeStream, clearError, setMessages, stop } = chat ?? {};
  const settled = useAuiState((state) => !state.thread.isLoading && !state.thread.isRunning);
  const headShown = useAuiState((state) => headId === null || state.thread.messages.some((message) => message.id === headId));
  const failureShown = useAuiState((state) => {
    const status = state.thread.messages.at(-1)?.status;
    return status?.type === "incomplete" && status.reason === "error";
  });

  useEffect(() => {
    if (!resumeStream || !clearError || !setMessages || !stop) return;
    return link.connect({ resumeStream, clearError, setMessages, stop, liveReplyIds });
  }, [link, resumeStream, clearError, setMessages, stop, liveReplyIds]);

  useEffect(() => {
    if (historyLoaded && settled && headShown && resumeStream) link.mount(liveReplyId, savedIds, restorePending);
  }, [link, historyLoaded, settled, headShown, resumeStream, liveReplyId, savedIds, restorePending]);

  // The last message the thread holds. A branch switch or a new send moves it off the prompt a recovery waits on.
  const tail = chat?.messages.at(-1)?.id ?? null;
  // A saved reply this tab never received is not in the thread yet, so this does not wait for the head.
  useEffect(() => {
    if (resumeStream) link.view({ page: { history, headId, liveReplyId }, tail, failureShown, ready: historyLoaded && settled });
  }, [link, historyLoaded, settled, resumeStream, history, headId, liveReplyId, tail, failureShown]);

  return <ReplyLinkContext.Provider value={link}>{children}</ReplyLinkContext.Provider>;
}
