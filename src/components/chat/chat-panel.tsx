"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { AssistantRuntimeProvider, useAuiState, type ThreadHistoryAdapter, type ThreadRuntime } from "@assistant-ui/react";
import { useChatRuntime } from "@assistant-ui/react-ai-sdk";
import { lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";
import { focusedHead, otherLeaves, type toRepository } from "@/lib/chat-tree";
import { hasOpenCodeRun } from "@/lib/chat-stopped-runs";
import { orbitChatTransport } from "@/lib/chat-transport";
import type { StoredChatArtifact } from "@/lib/artifacts/store";
import type { PickableConnection } from "@/lib/connections";
import type { Effort } from "@/lib/effort";
import type { ModelChoice } from "@/lib/model-choice";
import type { UserId } from "@/lib/policy";
import { ArtifactProvider } from "@/components/artifacts/use-artifact";
import { ArtifactWorkspace } from "@/components/artifacts/artifact-workspace";
import { ChatFilesProvider, createChatFilesStore, type ChatFileMap } from "@/components/files/chat-files";
import { UploadsProvider } from "@/components/files/draft-attachments";
import { createUploadAdapter } from "@/components/files/upload-adapter";
import { orbitCreateMessage } from "@/lib/file-message";
import { ChatActionsMount } from "./chat-actions";
import { ChatShellLine } from "./chat-shell-line";
import { ChatHandleProvider } from "./chat-handle";
import { ChatIdProvider } from "./chat-id";
import { savedParts } from "./message-parts";
import { ComposerDraft } from "./composer-draft";
import { dropNewParam } from "./draft-url";
import { ModelChoiceProvider } from "./model-picker";
import { createReplyLink, ReplyLink } from "./reply-link";
import { StoppedRunSync } from "./stopped-run-sync";
import { TakeBackProvider } from "./take-back";
import { Thread } from "./thread";
import { createToolsStore, ToolsProvider, type AvailableTool } from "./tools-sheet";

const NO_TOOLS: AvailableTool[] = [];
const NONE_OFF: string[] = [];

// One object for every render, so ArtifactProvider does not read a missing prop as fresh rows.
const NO_ARTIFACTS: Record<string, StoredChatArtifact> = {};
const NO_FILES: ChatFileMap = {};

export function ChatPanel({
  accountId,
  chatId,
  isDraft = false,
  initialHistory,
  initialArtifacts = NO_ARTIFACTS,
  initialFiles = NO_FILES,
  focusMessageId,
  choice: resolvedChoice,
  choiceLevels = null,
  connections,
  canManageConnections,
  needsOwnConnection = false,
  liveReplyId = null,
  restorePending = true,
  availableTools = NO_TOOLS,
  initialDisabledTools = NONE_OFF,
}: {
  /** The signed-in account, which owns the composer's stored drafts. */
  accountId: UserId;
  chatId: string;
  /** `/c/<id>?new` with no chats row yet. The first send creates the row. */
  isDraft?: boolean;
  initialHistory: ReturnType<typeof toRepository>;
  /** The chat's saved artifact rows by block key, across every branch. */
  initialArtifacts?: Record<string, StoredChatArtifact>;
  /** Display metadata for every file the chat's messages reference, on every branch, by canonical id. */
  initialFiles?: ChatFileMap;
  focusMessageId: string | null;
  choice: ModelChoice | null;
  choiceLevels?: Effort[] | null;
  connections: PickableConnection[];
  canManageConnections: boolean;
  needsOwnConnection?: boolean;
  liveReplyId?: string | null;
  restorePending?: boolean;
  /** The ready tools this chat may turn off. */
  availableTools?: AvailableTool[];
  initialDisabledTools?: string[];
}) {
  const router = useRouter();
  const editMessageId = useRef<string | null>(null);
  // A pick in the picker holds until its connection is gone. Without one the chat uses the choice the page resolved,
  // its pinned choice or the defaults, which a refresh can change.
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const choice = picked && connections.some((connection) => connection.id === picked.connectionId) ? picked : resolvedChoice;
  const sendChoice = useRef(choice);
  useEffect(() => {
    sendChoice.current = choice;
  }, [choice]);
  const [stopped, setStopped] = useState<string[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // Offline, a refresh cannot fetch the page, so Next loads it in full instead, and the browser shows its offline
  // page and then reloads, which drops a draft's picked model. The refresh waits for the connection.
  const refreshOnline = useRef<AbortController | null>(null);
  useEffect(() => () => refreshOnline.current?.abort(), []);
  const refresh = useCallback(() => {
    if (navigator.onLine) {
      router.refresh();
      return;
    }
    if (refreshOnline.current && !refreshOnline.current.signal.aborted) return;
    const waiting = new AbortController();
    refreshOnline.current = waiting;
    window.addEventListener("online", () => {
      waiting.abort();
      router.refresh();
    }, { once: true, signal: waiting.signal });
  }, [router]);
  const link = useMemo(() => createReplyLink(chatId, refresh), [chatId, refresh]);
  // A draft that sent its first message may have a saved chat row before any answer arrives.
  const sentDraft = useRef(false);
  const draft = useRef(isDraft);
  useEffect(() => {
    draft.current = isDraft;
    // A send that dropped before its headers lands here once a refresh finds the committed row.
    if (!isDraft && navigator.onLine) dropNewParam(chatId, router);
  }, [chatId, isDraft, router]);
  const [tools] = useState(() => createToolsStore({ chatId, initialDisabledTools, draft: isDraft }));
  const [files] = useState(() => createChatFilesStore(initialFiles));
  const [uploads] = useState(() => createUploadAdapter({ onSent: files.seed }));
  useEffect(() => files.hydrate(initialFiles), [files, initialFiles]);
  // A draft gets its chat actions once POST /api/chat commits its row, before the refresh that ends the draft.
  const [saved, setSaved] = useState(!isDraft);
  useEffect(() => {
    if (!isDraft) setSaved(true);
  }, [isDraft]);
  // From a send's start until its outcome, the composer's draft stays with the chat. A refusal that saved nothing puts
  // the text back after this ends, and the next New chat can then start with it.
  const sending = useRef(false);
  // A first send that lost its reply id still saved the row, which the refresh after it finds.
  useEffect(() => {
    if (!isDraft) tools.chatCreated(initialDisabledTools);
  }, [initialDisabledTools, isDraft, tools]);
  useEffect(() => () => {
    // Leaving before the reply ends skips its refresh, and the sidebar would miss the new chat. The server can save
    // the chat seconds before the headers arrive, so any send counts. A refresh after a failed send changes nothing.
    if (draft.current && sentDraft.current) router.refresh();
  }, [router]);
  const { state, recovering } = useSyncExternalStore(link.subscribe, link.getSnapshot, link.getServerSnapshot);
  const rows = useMemo(() => initialHistory.messages.map(({ parentId, message }) => ({ id: message.id, parentId })), [initialHistory]);
  const savedIds = useMemo(() => new Set(rows.map((message) => message.id)), [rows]);
  const savedMessages = useMemo(() => savedParts(initialHistory.messages), [initialHistory]);
  const headId = focusedHead(rows, initialHistory.headId, focusMessageId);
  const transport = useMemo(() => orbitChatTransport(chatId, {
    editMessageId: () => {
      const id = editMessageId.current;
      editMessageId.current = null;
      return id;
    },
    modelChoice: () => sendChoice.current,
    disabledTools: () => tools.draftDisabledTools(),
    beforeSend: () => tools.flush(),
    onSend: () => {
      if (draft.current) sentDraft.current = true;
      tools.sendStarted();
      link.sendStarted();
    },
    // A reply ID proves POST /api/chat committed the chat and its prompt, so a reload must open the saved chat and
    // the sidebar can list it while the reply streams.
    onReplyId: (replyId) => {
      if (draft.current) {
        if (navigator.onLine) dropNewParam(chatId, router);
        refresh();
      }
      setSaved(true);
      tools.chatCreated();
      link.accept(replyId);
    },
    onReconnectResponse: link.reconnectResponse,
    onServerTime: link.syncClock,
  }), [chatId, link, refresh, router, tools]);
  const history = useMemo<ThreadHistoryAdapter>(() => ({
    async load() { throw new Error("Chat history requires the ai-sdk/v6 format"); },
    async append() {},
    withFormat(format) {
      if (format.format !== "ai-sdk/v6") throw new Error("Unsupported chat history format");
      return {
        async load() {
          const messages = initialHistory.messages.map(({ parentId, message: { id, ...content } }) => format.decode({
            id, parent_id: parentId, format: format.format,
            content: content as unknown as Parameters<typeof format.decode>[0]["content"],
          }));
          setHistoryLoaded(true);
          return { headId, messages };
        },
        // POST /api/chat already stores each message, so the history adapter must not write it again.
        async append() {},
      };
    },
  }), [headId, initialHistory]);
  const runtime = useChatRuntime({
    id: chatId,
    adapters: { history, attachments: uploads },
    toCreateMessage: orbitCreateMessage,
    transport,
    // A message sent while a lost send still recovers would save as a sibling of the reply the server saved.
    isSendDisabled: state.kind === "reconnecting" || state.kind === "stopping" || recovering,
    // An MCP card gives the runtime its answer only after the server recorded it. Once every request in the reply's
    // last step has one, the reply continues through POST /api/chat, which reads the decisions from its own rows.
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    // The SDK calls onFinish after an error or an abort too, so a refused first send unlocks the switches.
    onFinish: ({ message, messages, isAbort, isDisconnect }) => {
      sending.current = false;
      transport.sends.finish();
      tools.sendFinished();
      link.finish({ isAbort, isDisconnect, messages });
      if (!isDisconnect && hasOpenCodeRun(message)) {
        setStopped((ids) => ids.includes(message.id) ? ids : [...ids, message.id]);
      }
    },
  });

  useEffect(() => {
    void runtime.threads.mainItem.initialize();
  }, [runtime]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ComposerDraft accountId={accountId} chatId={chatId} saved={saved || !isDraft} sending={sending} />
      <ChatIdProvider chatId={chatId} onEdit={(id) => { editMessageId.current = id; }}>
        <ReplyLink link={link} historyLoaded={historyLoaded} history={initialHistory} headId={headId} liveReplyId={liveReplyId} savedIds={savedIds} restorePending={restorePending}>
          <LastWrittenBranches thread={runtime.thread} rows={rows} headId={headId} live={liveReplyId !== null} />
          <ChatHandleProvider>
          <TakeBackProvider sends={transport.sends}>
          <ArtifactProvider chatId={chatId} initialArtifacts={initialArtifacts}>
            <StoppedRunSync chatId={chatId} stopped={stopped}>
              <ArtifactWorkspace>
                <ModelChoiceProvider
                  choice={choice}
                  connections={connections}
                  canManageConnections={canManageConnections}
                  known={resolvedChoice && { connectionId: resolvedChoice.connectionId, model: resolvedChoice.model, levels: choiceLevels }}
                  onChoose={setPicked}
                >
                  <ChatShellLine chatId={chatId} />
                  <ToolsProvider store={tools} availableTools={availableTools}>
                    <ChatFilesProvider store={files}>
                      <UploadsProvider adapter={uploads}>
                        <Thread
                          ready={choice !== null}
                          needsOwnConnection={needsOwnConnection}
                          focusMessageId={focusMessageId}
                          saved={savedMessages}
                          actions={saved ? <ChatActionsMount chatId={chatId} savedIds={savedIds} /> : null}
                        />
                      </UploadsProvider>
                    </ChatFilesProvider>
                  </ToolsProvider>
                </ModelChoiceProvider>
              </ArtifactWorkspace>
            </StoppedRunSync>
          </ArtifactProvider>
          </TakeBackProvider>
          </ChatHandleProvider>
        </ReplyLink>
      </ChatIdProvider>
    </AssistantRuntimeProvider>
  );
}

// The runtime opens a branch that was off screen at load on its first reply. Showing every other leaf, oldest first,
// and then the last message on screen makes each branch open on the one written last below it, as a reload or a
// search hit does. A switch to a message with replies below it would open one of them, so a head that has some waits
// for its live reply to end, or is left as it is. Rendered inside ReplyLink so this runs before ReplyLink resumes a
// live reply, which would block a switch.
function LastWrittenBranches({ thread, rows, headId, live }: {
  thread: ThreadRuntime;
  rows: readonly { id: string; parentId: string | null }[];
  headId: string | null;
  live: boolean;
}) {
  const shown = useAuiState((state) => {
    const { isLoading, isRunning, messages } = state.thread;
    if (isLoading || isRunning || (headId !== null && !messages.some((message) => message.id === headId))) return undefined;
    return messages.at(-1)?.id ?? null;
  });
  // Once only: a later run would undo the branches picked since the load.
  const done = useRef(false);
  useEffect(() => {
    if (shown === undefined || done.current) return;
    const leaves = shown === null ? [] : otherLeaves(rows, shown);
    if (leaves === null && live) return;
    done.current = true;
    if (shown === null || !leaves?.length) return;
    for (const id of [...leaves, shown]) thread.getMessageById(id).switchToBranch({ branchId: id });
  }, [shown, rows, live, thread]);
  return null;
}
