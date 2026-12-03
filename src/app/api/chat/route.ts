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
import { attachMemoryNotes, quotedMemoryNotes, startRecall } from "@/lib/memory/recall";
import { toolInstructionFor, toolInstructionsFor, toolsForTurn, withoutTool } from "@/lib/tools";
import { answerStepFor, CHAT_STEP_LIMIT } from "@/lib/tools/answer-step";
import { recordToolCall } from "@/lib/tools/status";
import { createStoppedRuns } from "@/lib/tools/stopped-runs";
import { connectionApiKey, mayManageConnections, pickableConnection, REENTER } from "@/lib/connections";
import { EFFORTS, effortCallOptions, effortLevels, effortOutcome, titleCallOptions } from "@/lib/effort";
import { beginTurn, chatExists, chatHoldsMessage, finishChatReply, getChatForUser, parseDisabledTools, redactChatTitle, referencedFiles, setChatDisabledTools, storedAssistantParts, storedMessageIds, storedUserFileParts, textFromParts, touchChat } from "@/lib/messages";
import { chatChoice, NOTHING_PINNED, resolveChoice, sameChoice, setChatChoice, type ReplyRecord } from "@/lib/model-choice";
import { FILE_CONTEXT_PART, FILE_LIMITS, fileIdFromUrl } from "@/lib/files/limits";
import { branchHasFiles, FILE_INSTRUCTIONS, fileContextPart, projectFiles, type FileCaps } from "@/lib/files/model-input";
import { admitPromptFiles, type PromptFile } from "@/lib/files/store";
import { cachedCaps, listModels } from "@/lib/model-list";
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
import { refusal } from "@/lib/chat-refusal";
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
} as const;

const TEXT_TOO_LONG = "text-too-long";

const textTotal = (parts: { text?: string }[]) => parts.reduce((total, part) => total + (part.text?.length ?? 0), 0);

// A new user part is text, or a reference to the owner's upload as POST /api/files answered it. Any other file part,
// a remote URL among them, would make the AI SDK fetch that URL from the server, and an inline one would skip the store.
const userFileSchema = r.object({
  type: r.literal("file"),
  url: r.text(64).refine((url) => fileIdFromUrl(url) !== null),
  mediaType: r.text(LIMITS.partType).min(1),
  filename: r.text(FILE_LIMITS.nameChars * 2).min(1),
}).strict();

const userPartsSchema = r
  .list(r.discriminatedUnion("type", [r.looseObject({ type: r.literal("text"), text: r.text(LIMITS.userMessageText).optional() }), userFileSchema]), LIMITS.partsPerMessage)
  .refine((parts) => textTotal(parts.map((part) => (part.type === "text" ? part : {}))) <= LIMITS.userMessageText, { message: TEXT_TOO_LONG })
  .refine((parts) => {
    const ids = parts.flatMap((part) => (part.type === "file" ? [part.url] : []));
    return ids.length <= FILE_LIMITS.filesPerMessage && new Set(ids).size === ids.length;
  })
  .optional();

const otherPartsSchema = r
  .list(r.looseObject({ type: r.text(LIMITS.partType), text: r.text(LIMITS.assistantText).optional() }), LIMITS.partsPerMessage)
  .refine((parts) => textTotal(parts) <= LIMITS.assistantText, { message: TEXT_TOO_LONG })
  .optional();

const addedMessageSchema = r.discriminatedUnion("role", [
  r.object({
    id: r.text(LIMITS.id).min(1),
    role: r.literal("user"),
    parts: userPartsSchema,
  }),
  r.object({
    id: r.text(LIMITS.id).min(1),
    role: r.enum(["assistant", "system"]),
    parts: otherPartsSchema,
  }),
]);

const BINARY_REFUSED = {
  image: { false: "This model can't read images. Choose another model or remove the image.", null: "This model may not read images. Choose a model that does, or remove the image." },
  pdf: { false: "This model can't read PDFs. Choose another model or remove the PDF.", null: "PDF support for this model is unknown. Choose a model that reads PDFs, or remove the PDF." },
} as const;

export async function POST(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();

  const body = await readJsonBody(request, LIMITS.requestBytes);
  if (!body.ok) {
    if (body.reason === "too-large") return refusal("This chat is too large.", 413, false);
    return refusal("Invalid chat request", 400, false);
  }
  const parsed = bodySchema.safeParse(body.json);
  if (!parsed.success) return refusal("Invalid chat request", 400, false);

  const userId = session.user.id;
  const chatId = parsed.data.id;
  // Every answer after this point says whether the chat holds the request's incoming prompt, its last user message.
  // The answer is read when it is built, so a replay of a prompt an earlier submission saved says so.
  const incomingPrompt = parsed.data.messages.findLast((message) => message.role === "user")?.id;
  const refuse = (error: string, status: number) =>
    refusal(error, status, incomingPrompt !== undefined && chatHoldsMessage(userId, chatId, incomingPrompt));
  // Another user's chat answers 404 before anything reads its messages. A missing chat is a draft:
  // beginTurn creates it with the first prompt.
  const existingChat = getChatForUser(chatId, userId);
  if (!existingChat && chatExists(chatId)) return refuse("Not found", 404);

  const storedIds = storedMessageIds(chatId);
  const promptFiles: PromptFile[] = [];
  for (const message of parsed.data.messages) {
    if (storedIds.has(message.id)) continue;
    const added = addedMessageSchema.safeParse(message);
    if (added.success) {
      if (added.data.role !== "user") continue;
      for (const part of added.data.parts ?? []) {
        if (part.type === "file") promptFiles.push({ id: fileIdFromUrl(part.url)!, filename: part.filename, mediaType: part.mediaType });
      }
      continue;
    }
    if (added.error.issues.some((issue) => (issue.code === "too_big" && issue.path.at(-1) === "text") || issue.message === TEXT_TOO_LONG)) {
      return refuse("Message is too long.", 413);
    }
    return refuse("Invalid chat request", 400);
  }

  // A transport retry of work that already recorded MCP calls joins that reply or answers its saved state, so no
  // second model turn runs and no recorded call gets new ids.
  const recoverMcpRetry = (ids: ReadonlySet<string>) => {
    const retry = mcpRetry(userId, chatId, parsed.data, ids);
    if (retry.kind === "waiting") return refuse(APPROVAL_WAITING, 409);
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
    if (requested && !pickableConnection(session.user, { from: "request", id: requested.connectionId })) return refuse("Not found", 404);
    const resolved = resolveChoice(session.user, chat ?? NOTHING_PINNED, requested);
    if (!resolved.ok) {
      const shared = !mayManageConnections(session.user);
      const error = shared && resolved.reason === "key-unreadable" ? "The shared provider is unavailable."
        : shared && resolved.reason === "no-connection" ? "No provider connection is available."
        : resolved.reason === "key-unreadable" ? REENTER[resolved.reenter]
        : UNRESOLVED[resolved.reason];
      return refuse(error, 400);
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
      return refuse("A reply is still running.", 409);
    }
    return refuse("Too many replies running.", 429);
  }
  const { run } = reserved;
  const signal = run.controller.signal;

  let detached = false;
  let closeTools = async () => {};
  let saveStopped = (): ReplyRecord | null => null;
  let logRequestError: (message: string) => void = () => console.error("chat request error");
  const respond = (replyId: string, stream: ReadableStream<UIMessageChunk>, endReason: () => ReplyEndReason | null) => {
    after(() => run.done);
    startReplyRun(run, stream, endReason);
    detached = true;
    return replyResponse(run, replyId);
  };

  try {
    // Deletion can discard a reservation before this request resumes to write its prompt.
    if (replyWasDiscarded(run) || !accountExists(userId)) return refuse("Not found", 404);
    // A stopping reply can delay this send. Read the choice, credentials, and settings after claiming the slot.
    // A chat deleted while the send waited stays deleted.
    const latestChat = getChatForUser(chatId, userId);
    if (existingChat && !latestChat) return refuse("Not found", 404);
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
    // The caps the last model list gave this choice. A miss lists the models once, as the picker would.
    let fileCaps: FileCaps | null = null;
    const capsForFiles = async (): Promise<FileCaps | null> => {
      fileCaps ??= cachedCaps(connection.id, choice.model)
        ?? (await listModels(connection, apiKey, redact, { fetch }), cachedCaps(connection.id, choice.model))
        ?? { images: null, pdf: null };
      return fileCaps;
    };
    // A new prompt's files are checked before the turn writes anything. beginTurn claims them again in its transaction.
    if (promptFiles.length > 0) {
      const admitted = admitPromptFiles(userId, chatId, promptFiles, referencedFiles(chatId, parsed.data.editMessageId));
      if (!admitted.ok) return refuse(admitted.error, 400);
      if (admitted.binary.size > 0) {
        const caps = await capsForFiles();
        if (replyWasDiscarded(run) || !accountExists(userId) || (existingChat && !getChatForUser(chatId, userId))) {
          return refuse("Not found", 404);
        }
        for (const kind of admitted.binary) {
          const supported = kind === "image" ? caps?.images : caps?.pdf;
          if (supported !== true) return refuse(BINARY_REFUSED[kind][supported === false ? "false" : "null"], 400);
        }
      }
    }
    const incoming = parsed.data.messages;
    // No await from here to storedAssistantParts, so the turn's rows and the saved reply it continues are one read.
    const turn = beginTurn(chatId, userId, incoming, inputRedact, parsed.data.trigger, parsed.data.editMessageId);
    if (!turn.ok) {
      if (turn.error === "not-found") {
        return refuse("Not found", 404);
      }
      if (turn.error === "invalid-edit") {
        return refuse("Invalid edit request", 400);
      }
      if (turn.error === "no-prompt") {
        return refuse("A chat request needs a user message.", 400);
      }
      if (turn.error === "file-unavailable") {
        return refuse("A file is no longer available. Attach it again.", 400);
      }
      if (turn.error === "cross-chat") {
        return refuse("A message id belongs to a different chat.", 409);
      }
      return refuse("The chat changed. Reload and try again.", 409);
    }
    const { chat, write, messagesBeforeTurn } = turn;
    bindReplyPlan(run, write.id, write.prompt.id);
    // A Stop before the model call starts saves a new reply as its Stopped mark alone.
    saveStopped = () => {
      if (write.continues) return null;
      const record: ReplyRecord = { connectionId: connection.id, model: choice.model, effort: null, effortOutcome: null };
      const endPart: ReplyEndPart = { type: "data-reply-end", data: { reason: "stopped" } };
      if (!finishChatReply(write, [endPart], redact, record)) return null;
      touchChat(chat.id);
      return record;
    };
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
    // A file-only first prompt names the chat after its first file. Only typed text starts a generated title.
    const firstFile = firstUser?.parts?.find((part): part is typeof part & { filename: string } => part.type === "file" && typeof (part as { filename?: unknown }).filename === "string");
    const fallbackTitle = title ? redactChatTitle(title, inputRedact)
      : firstFile ? redactChatTitle(firstFile.filename, inputRedact, "filename") : "";
    touchChat(chat.id, fallbackTitle);
    if (title) {
      startChatTitle({
        messagesBeforeTurn,
        chatId: chat.id,
        firstMessage: title,
        fallbackTitle,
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
    if (!reconciled.ok) return refuse(APPROVAL_WAITING, 409);
    const uiMessages = reconciled.messages;
    // Use saved file references and keep the matching text as typed. The path check has already compared any echoes.
    const savedFiles = storedUserFileParts(chat.id, incoming.filter((message) => message.role === "user").map((message) => message.id));
    const branch = savedFiles.size === 0 ? uiMessages : uiMessages.map((message) => {
      const saved = message.role === "user" ? savedFiles.get(message.id) : undefined;
      if (!Array.isArray(saved)) return message;
      const parts = saved.map((part, index) => {
        const submitted = message.parts[index];
        return part?.type === "text" && submitted?.type === "text" ? submitted : part;
      });
      return { ...message, parts };
    });
    const files = branchHasFiles(branch)
      ? projectFiles({
        userId, chatId: chat.id, messages: branch,
        caps: branch.some((message) => message.role === "user" && message.parts.some((part) => part.type === "file" && part.mediaType !== "text/plain"))
          ? (await capsForFiles()) ?? { images: null, pdf: null }
          : { images: null, pdf: null },
      })
      : null;
    // A reply saves its file context first. A continued reply replaces the one it had.
    const withFileContext = (parts: unknown) => files && Array.isArray(parts)
      ? [fileContextPart(files.context), ...parts.filter((part) => part?.type !== FILE_CONTEXT_PART)]
      : parts;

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
    // The memory query to Ollama and GitHub setup read nothing from each other, so their waits overlap. The query starts first.
    // Memory rows are read and marked used only after setup and the abort check, so a memory deleted or a Stop during setup counts.
    const recalling = memoryActive ? startRecall(userId, textFromParts(lastUser?.parts), 3) : Promise.resolve(null);
    recalling.catch(() => {});
    const toolContext = { instance, user: { id: userId, memory, github } };
    const loaded = await toolsForTurn(toolContext, stopped, { chatId: chat.id, messageId: lastUser?.id ?? null }, signal, redact, {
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
    const recall = await recalling;
    // Memory runs on Ollama's embeddings. A turn whose question Ollama could not embed leaves memory out, and the answer is
    // recorded either way, so the tools sheet, /tools and /memory show what this turn found.
    if (recall) recordToolCall(toolContext, "memory", recall.embeddings, redact);
    const readMemories = recall?.embeddings.ok ? recall.read : null;
    const tools = recall && !readMemories ? withoutTool(loaded.tools, "memory") : loaded.tools;
    const instructions = [toolInstructionFor("render_ui"), ARTIFACT_INSTRUCTIONS, files ? FILE_INSTRUCTIONS : null, ...toolInstructionsFor(tools).filter((line) => line !== RENDER_UI_SYSTEM)]
      .filter((part) => part !== null)
      .join("\n\n");
    const modelMessages = await convertToModelMessages(stripOrbitTiming(files?.messages ?? uiMessages), { tools });
    signal.throwIfAborted();
    const notes = quotedMemoryNotes((readMemories?.() ?? []).map((hit) => hit.memory));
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
          if (readMemories) void embedPending(userId);
          const settled = interrupted ? settleReasoningTimes(toolParts) : toolParts;
          // Each MCP call is saved with its data part, as its row stands now.
          const parts = mcp ? mcp.withCallParts(settled) : settled;
          const stoppedByUser = isAborted && signal.reason === "stopped";
          if (!assistantHasVisiblePart(parts) && !stoppedByUser) {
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
            if (finishChatReply(write, withFileContext(parts), redact, record)) touchChat(chat.id);
            return;
          }
          if (!Array.isArray(parts)) return;
          const reason = stoppedByUser ? "stopped" : "failed";
          const endPart: ReplyEndPart = { type: "data-reply-end", data: { reason } };
          // A reply stopped before any visible part keeps only its mark, so no empty text reaches the next turn's model.
          const kept = assistantHasVisiblePart(parts) ? parts : [];
          if (finishChatReply(write, withFileContext([...kept, endPart]), redact, record)) {
            savedEndReason = reason;
            touchChat(chat.id);
          }
        } finally {
          await closeTools();
        }
      },
    });

    const withCalls = mcp ? uiStream.pipeThrough(mcp.callParts()) : uiStream;
    const live = files ? withCalls.pipeThrough(afterStart(fileContextPart(files.context) as UIMessageChunk)) : withCalls;
    return respond(write.id, live.pipeThrough(redactUIMessageStream(redact)), () => savedEndReason);
  } catch (error) {
    await closeTools();
    if (signal.aborted && run.identity) {
      const replyId = run.identity.replyId;
      const saved = signal.reason === "stopped" && !replyWasDiscarded(run) ? saveStopped() : null;
      const stream = new ReadableStream<UIMessageChunk>({
        start(controller) {
          if (saved) controller.enqueue({ type: "start", messageId: replyId, messageMetadata: { reply: saved } });
          controller.enqueue({ type: "abort" });
          controller.close();
        },
      });
      return respond(replyId, stream, () => (saved ? "stopped" : null));
    }
    const message = error instanceof Error ? error.message : "The model request failed";
    logRequestError(message);
    return refuse("The model request failed", 502);
  } finally {
    if (!detached) releaseReplyRun(run);
  }
}

// Sends one chunk right after the stream's start, so an open tab shows the reply's file context as the saved reply will.
function afterStart(chunk: UIMessageChunk) {
  let sent = false;
  return new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(part, controller) {
      controller.enqueue(part);
      if (!sent && part.type === "start") {
        sent = true;
        controller.enqueue(chunk);
      }
    },
  });
}
