import { convertToModelMessages, stepCountIs, streamText, toUIMessageStream, type UIMessage, type UIMessageChunk } from "ai";
import { after } from "next/server";
import { accountExists } from "@/lib/admin-users";
import { fallbackModel } from "@/lib/anthropic-fallback";
import { ARTIFACT_INSTRUCTIONS } from "@/lib/artifacts/detect";
import { logProviderError, streamErrorMessage } from "@/lib/chat-errors";
import { redactUIMessageStream } from "@/lib/chat-stream-redactor";
import { RENDER_UI_SYSTEM } from "@/lib/genui/catalog";
import { assistantHasVisiblePart, settleInterruptedParts } from "@/lib/genui/spec";
import { callsForReplies } from "@/lib/mcp/calls";
import { mcpRetry, reconcileForModel } from "@/lib/mcp/history";
import { mcpNetworkFor } from "@/lib/mcp/policy";
import { APPROVAL_WAITING, mcpApprovalSecret, savedReplyResponse } from "@/lib/mcp/recovery";
import { embedPending } from "@/lib/memory/embed";
import { attachMemoryNotes, quotedMemoryNotes, recall } from "@/lib/memory/recall";
import { toolInstructionFor, toolInstructionsFor, toolsForTurn } from "@/lib/tools";
import { answerStepFor, CHAT_STEP_LIMIT } from "@/lib/tools/answer-step";
import { createStoppedRuns } from "@/lib/tools/stopped-runs";
import { connectionApiKey, mayManageConnections, pickableConnection } from "@/lib/connections";
import { EFFORTS, effortCallOptions, effortLevels, effortOutcome, titleCallOptions } from "@/lib/effort";
import { beginTurn, chatExists, finishChatReply, getChatForUser, parseDisabledTools, redactChatTitle, setChatDisabledTools, storedAssistantParts, storedMessageIds, textFromParts, touchChat } from "@/lib/messages";
import { chatChoice, NOTHING_PINNED, resolveChoice, sameChoice, setChatChoice, type ReplyRecord } from "@/lib/model-choice";
import { cachedCaps } from "@/lib/model-list";
import { providerFetch, refuseDownloads } from "@/lib/net-guard";
import { knownAdaptiveThinking, languageModelFor } from "@/lib/provider";
import { settleReasoningTimes, stampReasoningTimes, stripOrbitTiming } from "@/lib/reasoning-time";
import { bindReplyPlan, findReplyRun, releaseReplyRun, replyResponse, replyWasDiscarded, reserveReplyRun, startReplyRun, type ReplyEndPart, type ReplyEndReason } from "@/lib/reply-runs";
import { startChatTitle } from "@/lib/titles";
import { getInstance } from "@/lib/instance-settings";
import { getMemoryEnabled } from "@/lib/preferences";
import { modelRedactors } from "@/lib/request-redactor";
import { getGithub } from "@/lib/user-github";
import { disabledToolsSchema, LIMITS, r, readJsonBody } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A message the chat already stores can be older than the limits, and the client sends the whole
// path on every turn. Stored messages are held to the request size cap. A message the request adds,
// or that an edit replaces, is held to the message limits.
const historyPartSchema = r.looseObject({
  type: r.history.text(),
  text: r.history.text().optional(),
});

const historyMessageSchema = r.object({
  id: r.text(LIMITS.id).min(1),
  role: r.enum(["user", "assistant", "system"]),
  parts: r.history.list(historyPartSchema).optional(),
});

const bodySchema = r.object({
  id: r.text(LIMITS.id).min(1),
  messages: r.history.list(historyMessageSchema).min(1),
  trigger: r.enum(["submit-message", "regenerate-message", "resume-stream"]).optional(),
  editMessageId: r.text(LIMITS.id).min(1).optional(),
  regenerationId: r.text(LIMITS.id).min(1).optional(),
  messageId: r.text(LIMITS.id).min(1).optional(),
  modelChoice: r
    .object({ connectionId: r.text(LIMITS.id).min(1), model: r.requiredText(LIMITS.modelName), effort: r.enum(EFFORTS) })
    .optional(),
  // Read only on a draft's first send. A saved chat keeps its list in chats.disabled_tools.
  disabledTools: disabledToolsSchema.optional(),
});


const UNRESOLVED = {
  "no-connection": "Add a provider connection in Settings.",
  "no-model": "Choose a default model in Settings.",
  "key-unreadable": "Re-enter the API key for this connection in Settings.",
} as const;

const TEXT_TOO_LONG = "text-too-long";

// Orbit's composer sends only text. A file part with a remote URL would make the AI SDK fetch that URL from the server.
const USER_PART_TYPE = r.literal("text");
const PART_TYPE = r.text(LIMITS.partType);

const partsSchema = (type: typeof USER_PART_TYPE | typeof PART_TYPE, textMax: number) =>
  r
    .list(r.looseObject({ type, text: r.text(textMax).optional() }), LIMITS.partsPerMessage)
    .refine((parts) => parts.reduce((total, part) => total + (part.text?.length ?? 0), 0) <= textMax, {
      message: TEXT_TOO_LONG,
    })
    .optional();

const addedMessageSchema = r.discriminatedUnion("role", [
  r.object({
    id: r.text(LIMITS.id).min(1),
    role: r.literal("user"),
    parts: partsSchema(USER_PART_TYPE, LIMITS.userMessageText),
  }),
  r.object({
    id: r.text(LIMITS.id).min(1),
    role: r.enum(["assistant", "system"]),
    parts: partsSchema(PART_TYPE, LIMITS.assistantText),
  }),
]);

export async function POST(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();

  const body = await readJsonBody(request, LIMITS.requestBytes);
  if (!body.ok) {
    if (body.reason === "too-large") return Response.json({ error: "This chat is too large." }, { status: 413 });
    return Response.json({ error: "Invalid chat request" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body.json);
  if (!parsed.success) return Response.json({ error: "Invalid chat request" }, { status: 400 });

  const userId = session.user.id;
  const chatId = parsed.data.id;
  // Another user's chat answers 404 before anything reads its messages. A missing chat is a draft:
  // beginTurn creates it with the first prompt.
  const existingChat = getChatForUser(chatId, userId);
  if (!existingChat && chatExists(chatId)) return Response.json({ error: "Not found" }, { status: 404 });

  const storedIds = storedMessageIds(chatId);
  for (const message of parsed.data.messages) {
    if (storedIds.has(message.id)) continue;
    const added = addedMessageSchema.safeParse(message);
    if (added.success) continue;
    if (added.error.issues.some((issue) => (issue.code === "too_big" && issue.path.at(-1) === "text") || issue.message === TEXT_TOO_LONG)) {
      return Response.json({ error: "Message is too long." }, { status: 413 });
    }
    return Response.json({ error: "Invalid chat request" }, { status: 400 });
  }

  // A transport retry of work that already recorded MCP calls joins that reply or answers its saved state, so no
  // second model turn runs and no recorded call gets new ids.
  const recoverMcpRetry = (ids: ReadonlySet<string>) => {
    const retry = mcpRetry(userId, chatId, parsed.data, ids);
    if (retry.kind === "waiting") return Response.json({ error: APPROVAL_WAITING }, { status: 409 });
    if (retry.kind === "recover") {
      const live = findReplyRun(chatId, userId, retry.replyId);
      return live ? replyResponse(live.run, retry.replyId) : savedReplyResponse(session.user, chatId, retry.replyId);
    }
    return null;
  };
  const recovered = existingChat ? recoverMcpRetry(storedIds) : null;
  if (recovered) return recovered;

  const requested = parsed.data.modelChoice;
  const resolveSend = (chat: ReturnType<typeof getChatForUser>) => {
    if (requested && !pickableConnection(session.user, { from: "request", id: requested.connectionId })) return Response.json({ error: "Not found" }, { status: 404 });
    const resolved = resolveChoice(session.user, chat ?? NOTHING_PINNED, requested);
    if (!resolved.ok) {
      const shared = !mayManageConnections(session.user);
      const error = shared && resolved.reason === "key-unreadable" ? "The shared provider is unavailable."
        : shared && resolved.reason === "no-connection" ? "No provider connection is available."
        : UNRESOLVED[resolved.reason];
      return Response.json({ error }, { status: 400 });
    }
    return resolved;
  };
  const early = resolveSend(existingChat);
  if (early instanceof Response) return early;

  const reserved = await reserveReplyRun(chatId, userId);
  if (!reserved.ok) {
    if (reserved.reason === "busy") {
      const recovered = recoverMcpRetry(storedMessageIds(chatId));
      if (recovered) return recovered;
      // A second Continue of a reply whose MCP calls are running joins that run instead of starting another.
      const tail = parsed.data.messages.at(-1);
      const joins = tail?.role === "assistant" && storedIds.has(tail.id) && callsForReplies(userId, chatId, [tail.id]).has(tail.id);
      const live = tail && joins ? findReplyRun(chatId, userId, tail.id) : null;
      if (live) return replyResponse(live.run, live.replyId);
      return Response.json({ error: "A reply is still running." }, { status: 409 });
    }
    return Response.json({ error: "Too many replies running." }, { status: 429 });
  }
  const { run } = reserved;
  const signal = run.controller.signal;

  let detached = false;
  let closeTools = async () => {};
  let logRequestError: (message: string) => void = () => console.error("chat request error");
  const respond = (replyId: string, stream: ReadableStream<UIMessageChunk>, endReason: () => ReplyEndReason | null) => {
    after(() => run.done);
    startReplyRun(run, stream, endReason);
    detached = true;
    return replyResponse(run, replyId);
  };

  try {
    // Deletion can discard a reservation before this request resumes to write its prompt.
    if (replyWasDiscarded(run) || !accountExists(userId)) return Response.json({ error: "Not found" }, { status: 404 });
    // A stopping reply can delay this send. Read the choice, credentials, and settings after claiming the slot.
    // A chat deleted while the send waited stays deleted.
    const latestChat = getChatForUser(chatId, userId);
    if (existingChat && !latestChat) return Response.json({ error: "Not found" }, { status: 404 });
    if (latestChat) {
      const recovered = recoverMcpRetry(storedMessageIds(chatId));
      if (recovered) return recovered;
    }
    const resolved = resolveSend(latestChat);
    if (resolved instanceof Response) return resolved;
    const { choice, connection } = resolved;
    const apiKey = connectionApiKey(connection.userId, connection.id);
    const instance = getInstance();
    const fetch = providerFetch(instance.hostingMode);
    const github = getGithub(userId);
    const memory = getMemoryEnabled(userId);
    const { input: inputRedact, output: redact } = modelRedactors(
      session.user, { apiKey, baseUrl: connection.kind === "openai-compatible" ? connection.baseUrl : undefined },
      { ownProvider: connection.userId === userId, instance, github },
    );
    logRequestError = (message) => redact.logError("chat request error", message);
    const incoming = parsed.data.messages;
    // No await from here to storedAssistantParts, so the turn's rows and the saved reply it continues are one read.
    const turn = beginTurn(chatId, userId, incoming, inputRedact, parsed.data.trigger, parsed.data.editMessageId);
    if (!turn.ok) {
      if (turn.error === "not-found") {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      if (turn.error === "invalid-edit") {
        return Response.json({ error: "Invalid edit request" }, { status: 400 });
      }
      if (turn.error === "no-prompt") {
        return Response.json({ error: "A chat request needs a user message." }, { status: 400 });
      }
      if (turn.error === "cross-chat") {
        return Response.json({ error: "A message id belongs to a different chat." }, { status: 409 });
      }
      return Response.json({ error: "The chat changed. Reload and try again." }, { status: 409 });
    }
    const { chat, write, messagesBeforeTurn } = turn;
    bindReplyPlan(run, write.id, write.prompt.id);
    // A chat pins its model on its first send, so a later change of the defaults does not move it.
    if (!sameChoice(chatChoice(chat), choice)) setChatChoice(session.user, chat.id, choice);
    const draftOff = parsed.data.disabledTools ?? [];
    const disabledTools = !latestChat && draftOff.length > 0
      ? setChatDisabledTools(chat.id, userId, draftOff) ?? []
      : parseDisabledTools(chat.disabledTools);
    const memoryActive = memory && !disabledTools.includes("memory");
    const caps = cachedCaps(connection.id, choice.model);
    const levels = connection.kind === "anthropic" ? (caps?.efforts ?? null) : effortLevels(connection.kind, caps);
    const adaptiveThinking = connection.kind === "anthropic"
      ? (caps?.anthropic?.adaptiveThinking ?? knownAdaptiveThinking(choice.model))
      : null;
    const firstUser = incoming.find((message) => message.role === "user");
    const lastUser = incoming.findLast((message) => message.role === "user");
    const title = textFromParts(firstUser?.parts).trim();
    if (title) touchChat(chat.id, title, inputRedact);
    else touchChat(chat.id);
    if (title) {
      startChatTitle({
        messagesBeforeTurn,
        chatId: chat.id,
        firstMessage: title,
        fallbackTitle: redactChatTitle(title, inputRedact),
        model: languageModelFor({ connection, apiKey, model: choice.model, chatId: chat.id, fetch }),
        call: titleCallOptions(connection.kind, levels, adaptiveThinking),
        inputRedact,
        redact,
        onError: (message) => redact.logError("chat title", message),
      });
    }

    const stored = storedAssistantParts(chat.id, incoming.filter((message) => message.role === "assistant").map((message) => message.id));
    // Unresolved MCP calls take their state from the call rows, so only decisions the server recorded reach the model.
    const reconciled = reconcileForModel(userId, chat.id, incoming.map((message) => ({
      id: message.id,
      role: message.role,
      parts: (message.role === "assistant" ? stored.get(message.id) ?? message.parts ?? [] : message.parts ?? []) as UIMessage["parts"],
    })) as UIMessage[]);
    if (!reconciled.ok) return Response.json({ error: APPROVAL_WAITING }, { status: 409 });
    const uiMessages = reconciled.messages;

    const effort = effortCallOptions(connection.kind, choice.effort, levels, adaptiveThinking);
    let dropped = false;
    const warnings: { type: string; feature?: string }[] = [];
    let reply: ReplyRecord = { connectionId: connection.id, model: choice.model, effort: effort.sent === null ? null : choice.effort, effortOutcome: null };
    // A response can name the model asked for and still hand the reply to a fallback model partway through.
    let fellBackTo: string | null = null;
    // The model that wrote the reply can differ from the one asked for, so the record takes the response's model id.
    const recordReply = (modelId?: string) => {
      reply = { ...reply, model: fellBackTo ?? (modelId || reply.model), effortOutcome: effortOutcome({ sent: effort.sent, requested: choice.effort, dropped, warnings }) };
      return reply;
    };
    const updateReply = () => {
      const previous = reply;
      const next = recordReply();
      if (previous.model !== next.model || previous.effortOutcome !== next.effortOutcome) return { reply: next };
    };
    const stopped = createStoppedRuns();
    const originalCalls = write.continues ? callsForReplies(userId, chatId, [write.id]).get(write.id) : undefined;
    const regenerationId = parsed.data.trigger === "regenerate-message"
      ? parsed.data.regenerationId ?? crypto.randomUUID()
      : originalCalls?.[0]?.regenerationId ?? undefined;
    const loaded = await toolsForTurn({ instance, user: { id: userId, memory, github } }, stopped, { chatId: chat.id, messageId: lastUser?.id ?? null }, signal, redact, {
      disabled: disabledTools,
      mcp: {
        network: mcpNetworkFor(instance.hostingMode, session.user.role),
        turn: { userId, chatId: chat.id, replyId: write.id, submissionId: write.prompt.id, redact, regenerationId },
      },
    });
    const mcp = loaded.mcp;
    let closed = false;
    closeTools = async () => {
      if (closed) return;
      closed = true;
      try {
        await loaded.close();
      } catch (error) {
        const message = error instanceof Error ? error.message : "GitHub tools close failed";
        redact.logError("github tools close", message);
      }
    };
    const tools = loaded.tools;
    const recalled = memoryActive ? await recall(userId, textFromParts(lastUser?.parts), 3) : [];
    const notes = quotedMemoryNotes(recalled.map((hit) => hit.memory));
    const instructions = [toolInstructionFor("render_ui"), ARTIFACT_INSTRUCTIONS, ...toolInstructionsFor(tools).filter((line) => line !== RENDER_UI_SYSTEM)]
      .filter((part) => part !== null)
      .join("\n\n");
    const modelMessages = await convertToModelMessages(stripOrbitTiming(uiMessages), { tools });
    signal.throwIfAborted();
    const result = streamText({
      model: languageModelFor({ connection, apiKey, model: choice.model, chatId: chat.id, fetch, onDropped: () => { dropped = true; } }),
      instructions,
      messages: attachMemoryNotes(modelMessages, notes),
      tools,
      stopWhen: stepCountIs(CHAT_STEP_LIMIT),
      prepareStep: answerStepFor(tools),
      abortSignal: signal,
      experimental_download: refuseDownloads,
      experimental_toolApprovalSecret: mcpApprovalSecret(),
      ...effort.options,
      onError: ({ error }) => logProviderError(error, redact),
    });

    // Send the response id so the client reuses it. Without it the client mints
    // its own id and the next turn stores the assistant reply a second time.
    let savedEndReason: ReplyEndReason | null = null;
    const stamped = result.stream.pipeThrough(stampReasoningTimes());
    const uiStream = toUIMessageStream({
      // Each MCP approval request is recorded as a waiting call before it reaches the client.
      stream: mcp ? stamped.pipeThrough(mcp.approvals()) : stamped,
      tools,
      originalMessages: uiMessages,
      generateMessageId: () => write.id,
      onError: (error) => streamErrorMessage(error, redact),
      // Publish changes before redaction and the replay buffer. A stopped reply or failed step can end without finish.
      messageMetadata: ({ part }) => {
        if (part.type === "start") return { reply };
        if (part.type === "start-step") {
          warnings.push(...part.warnings);
          return updateReply();
        }
        if (part.type === "custom") {
          const model = fallbackModel(part);
          if (model === null) return undefined;
          fellBackTo = model;
          return updateReply();
        }
        if (part.type === "finish-step") return { reply: recordReply(part.response.modelId) };
        if (part.type === "finish" || part.type === "abort" || part.type === "error") return { reply: recordReply() };
        return undefined;
      },
      onEnd: async ({ responseMessage, isAborted, outcome, finishReason }) => {
        try {
          if (replyWasDiscarded(run)) return;
          const interrupted = isAborted || outcome.status !== "completed" || finishReason === "error";
          const toolParts = settleInterruptedParts(interrupted ? await stopped.apply(responseMessage.parts) : responseMessage.parts, interrupted);
          if (replyWasDiscarded(run)) return;
          if (memoryActive) void embedPending(userId);
          const settled = interrupted ? settleReasoningTimes(toolParts) : toolParts;
          // Each MCP call is saved with its data part, as its row stands now.
          const parts = mcp ? mcp.withCallParts(settled) : settled;
          if (!assistantHasVisiblePart(parts)) {
            const types = Array.isArray(responseMessage.parts)
              ? responseMessage.parts
                  .map((part) => (part && typeof part === "object" && "type" in part ? String(part.type) : "?"))
                  .slice(0, 8)
              : [];
            const status = outcome && typeof outcome === "object" && "status" in outcome ? String(outcome.status) : "";
            redact.logError("chat end without text", isAborted ? "aborted" : "finished", status, types.join(",") || "none");
            return;
          }
          const record = recordReply();
          if (!interrupted) {
            if (finishChatReply(write, parts, redact, record)) touchChat(chat.id);
            return;
          }
          if (!Array.isArray(parts)) return;
          const reason = isAborted && signal.reason === "stopped" ? "stopped" : "failed";
          const endPart: ReplyEndPart = { type: "data-reply-end", data: { reason } };
          if (finishChatReply(write, [...parts, endPart], redact, record)) {
            savedEndReason = reason;
            touchChat(chat.id);
          }
        } finally {
          await closeTools();
        }
      },
    });

    const withCalls = mcp ? uiStream.pipeThrough(mcp.callParts()) : uiStream;
    return respond(write.id, withCalls.pipeThrough(redactUIMessageStream(redact)), () => savedEndReason);
  } catch (error) {
    await closeTools();
    if (signal.aborted && run.identity) {
      const stream = new ReadableStream<UIMessageChunk>({
        start(controller) {
          controller.enqueue({ type: "abort" });
          controller.close();
        },
      });
      return respond(run.identity.replyId, stream, () => null);
    }
    const message = error instanceof Error ? error.message : "The model request failed";
    logRequestError(message);
    return Response.json({ error: "The model request failed" }, { status: 502 });
  } finally {
    if (!detached) releaseReplyRun(run);
  }
}
