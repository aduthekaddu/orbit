import type { UIMessageChunk } from "ai";
import { type Redactor, type StreamRedactor } from "./chat-errors";

type TextEndChunk = Extract<UIMessageChunk, { type: "text-end" }>;
type TextStartChunk = Extract<UIMessageChunk, { type: "text-start" }>;
type ReasoningEndChunk = Extract<UIMessageChunk, { type: "reasoning-end" }>;
type ReasoningStartChunk = Extract<UIMessageChunk, { type: "reasoning-start" }>;
type DeltaProviderMetadata = Extract<UIMessageChunk, { type: "text-delta" }>["providerMetadata"];

type ClosedSegment<S extends UIMessageChunk, E extends UIMessageChunk> = {
  id: string;
  start?: S;
  lookbehind?: string;
  inSpan?: boolean;
  tail: string;
  providerMetadata?: DeltaProviderMetadata;
  interleaved: UIMessageChunk[];
  end: E;
  afterEnd: UIMessageChunk[];
};

type ActiveSegment<S extends UIMessageChunk> = {
  id: string;
  start?: S;
  stream: StreamRedactor;
  providerMetadata?: DeltaProviderMetadata;
  interleaved: UIMessageChunk[];
};

type DeltaChannel<S extends UIMessageChunk, E extends UIMessageChunk> = {
  kind: "text" | "reasoning";
  // Segments whose end chunk arrived, held briefly in case the next chunk opens another part of the same kind.
  closed: ClosedSegment<S, E>[];
  active: ActiveSegment<S> | null;
  pendingBuffer: string;
  // Characters this channel holds back beyond its streams' own tails: closed tails, the new part's pending text, and
  // chunks queued behind them. Counted against the held-characters cap.
  held: number;
};

function createChannel<S extends UIMessageChunk, E extends UIMessageChunk>(kind: "text" | "reasoning"): DeltaChannel<S, E> {
  return { kind, closed: [], active: null, pendingBuffer: "", held: 0 };
}

// Past this many held characters, the held text is released masked by what is known so far, never unmasked.
export const DEFAULT_MAX_HELD_CHARS = 1 << 20;

function weigh(chunk: UIMessageChunk): number {
  if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") return chunk.delta.length + 64;
  if (chunk.type === "tool-input-delta") return chunk.inputTextDelta.length + 64;
  return JSON.stringify(chunk).length;
}

function redactObjectField<T extends Record<string, unknown>>(chunk: T, redact: Redactor): T {
  const copy: Record<string, unknown> = { ...chunk };
  if ("providerMetadata" in copy && copy.providerMetadata !== undefined) copy.providerMetadata = redact.value(copy.providerMetadata);
  if ("toolMetadata" in copy && copy.toolMetadata !== undefined) copy.toolMetadata = redact.value(copy.toolMetadata);
  if ("messageMetadata" in copy && copy.messageMetadata !== undefined) copy.messageMetadata = redact.value(copy.messageMetadata);
  if ("title" in copy && typeof copy.title === "string") copy.title = redact.text(copy.title);
  if ("citations" in copy && copy.citations !== undefined) copy.citations = redact.value(copy.citations);
  return copy as T;
}

export function redactUIMessageStream(
  redact: Redactor,
  options: { maxHeldChars?: number } = {},
): TransformStream<UIMessageChunk, UIMessageChunk> {
  const maxHeldChars = options.maxHeldChars ?? DEFAULT_MAX_HELD_CHARS;
  const textChannel = createChannel<TextStartChunk, TextEndChunk>("text");
  const reasoningChannel = createChannel<ReasoningStartChunk, ReasoningEndChunk>("reasoning");
  const toolInputs = new Map<string, StreamRedactor>();
  const hold = redact.streamHoldback;

  const emitDelta = (
    controller: TransformStreamDefaultController<UIMessageChunk>,
    kind: "text" | "reasoning",
    id: string,
    delta: string,
    providerMetadata?: DeltaProviderMetadata,
  ) => {
    if (!delta && providerMetadata === undefined) return;
    const metadata = providerMetadata !== undefined ? { providerMetadata } : {};
    if (kind === "text") controller.enqueue({ type: "text-delta", id, delta, ...metadata });
    else controller.enqueue({ type: "reasoning-delta", id, delta, ...metadata });
  };

  const emitClosedSegments = <S extends UIMessageChunk, E extends UIMessageChunk>(
    channel: DeltaChannel<S, E>,
    masked: readonly string[],
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    for (let i = 0; i < channel.closed.length; i++) {
      const seg = channel.closed[i];
      if (seg.start) controller.enqueue(seg.start);
      emitDelta(controller, channel.kind, seg.id, masked[i], seg.providerMetadata);
      for (const item of seg.interleaved) controller.enqueue(item);
      controller.enqueue(seg.end);
      for (const item of seg.afterEnd) controller.enqueue(item);
    }
    channel.closed = [];
    channel.held = 0;
  };

  const resolveClosedIntoActive = <S extends UIMessageChunk, E extends UIMessageChunk>(
    channel: DeltaChannel<S, E>,
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    if (channel.closed.length === 0 || !channel.active) return;
    const first = channel.closed[0];
    const segments = [...channel.closed.map((seg) => seg.tail), channel.pendingBuffer];
    const masked = redact.maskSegments(segments, { lookbehind: first.lookbehind, inSpan: first.inSpan });
    emitClosedSegments(channel, masked, controller);
    if (channel.active.start) {
      controller.enqueue(channel.active.start);
      channel.active.start = undefined;
    }
    const nextText = masked[masked.length - 1];
    channel.pendingBuffer = "";
    const out = channel.active.stream.push(nextText);
    if (out) {
      emitDelta(controller, channel.kind, channel.active.id, out, channel.active.providerMetadata);
      channel.active.providerMetadata = undefined;
    }
    for (const item of channel.active.interleaved) controller.enqueue(item);
    channel.active.interleaved = [];
  };

  const flushChannel = <S extends UIMessageChunk, E extends UIMessageChunk>(
    channel: DeltaChannel<S, E>,
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    if (channel.closed.length > 0) {
      const first = channel.closed[0];
      const prefix = { lookbehind: first.lookbehind, inSpan: first.inSpan };
      if (channel.active) {
        const segments = [...channel.closed.map((seg) => seg.tail), channel.pendingBuffer];
        const masked = redact.maskSegments(segments, prefix);
        emitClosedSegments(channel, masked, controller);
        if (channel.active.start) {
          controller.enqueue(channel.active.start);
          channel.active.start = undefined;
        }
        const tail = channel.active.stream.flush(masked[masked.length - 1]);
        emitDelta(controller, channel.kind, channel.active.id, tail, channel.active.providerMetadata);
        for (const item of channel.active.interleaved) controller.enqueue(item);
        channel.active = null;
        channel.pendingBuffer = "";
        return;
      }
      const masked = redact.maskSegments(channel.closed.map((seg) => seg.tail), prefix);
      emitClosedSegments(channel, masked, controller);
      return;
    }
    if (channel.active) {
      if (channel.active.start) {
        controller.enqueue(channel.active.start);
        channel.active.start = undefined;
      }
      const tail = channel.active.stream.flush(channel.pendingBuffer);
      emitDelta(controller, channel.kind, channel.active.id, tail, channel.active.providerMetadata);
      for (const item of channel.active.interleaved) controller.enqueue(item);
      channel.active = null;
      channel.pendingBuffer = "";
    }
  };

  // The tail of a part that ended is held across a switch to the other kind of part, so a key that the next part of
  // its kind finishes is masked the way the saved reply masks it. Any other chunk ends the hold, because a tool call
  // or source can wait on the text before it, and the tail would otherwise stay back until the tool returns.
  const flushIfClosedOnly = <S extends UIMessageChunk, E extends UIMessageChunk>(
    channel: DeltaChannel<S, E>,
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    if (channel.closed.length > 0 && !channel.active) flushChannel(channel, controller);
  };

  const enqueueMidStream = (
    chunk: UIMessageChunk,
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    flushIfClosedOnly(textChannel, controller);
    flushIfClosedOnly(reasoningChannel, controller);
    for (const channel of [textChannel, reasoningChannel]) {
      if (channel.closed.length > 0 && channel.active) {
        channel.active.interleaved.push(chunk);
        channel.held += weigh(chunk);
        return;
      }
    }
    controller.enqueue(chunk);
  };

  const flushToolInput = (toolCallId: string, controller: TransformStreamDefaultController<UIMessageChunk>) => {
    const stream = toolInputs.get(toolCallId);
    if (!stream) return;
    toolInputs.delete(toolCallId);
    const tail = stream.flush();
    if (tail) enqueueMidStream({ type: "tool-input-delta", toolCallId, inputTextDelta: tail }, controller);
  };

  const flushAll = (controller: TransformStreamDefaultController<UIMessageChunk>) => {
    flushChannel(textChannel, controller);
    flushChannel(reasoningChannel, controller);
    for (const toolCallId of [...toolInputs.keys()]) flushToolInput(toolCallId, controller);
  };

  const handleStart = <S extends TextStartChunk | ReasoningStartChunk, E extends UIMessageChunk>(
    channel: DeltaChannel<S, E>,
    chunk: S,
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    const safe = redactObjectField(chunk, redact);
    if (channel.active) flushChannel(channel, controller);
    // Segments of the part before stay held, so a key that starts in them and ends in this part is masked. This
    // part's start waits behind them, and so does every chunk after it, so the browser gets them in the saved order.
    if (channel.closed.length > 0 && hold > 0) {
      channel.active = { id: safe.id, start: safe, stream: redact.createStream(), interleaved: [] };
      channel.pendingBuffer = "";
      return;
    }
    flushChannel(channel, controller);
    channel.active = { id: safe.id, stream: redact.createStream(), interleaved: [] };
    channel.pendingBuffer = "";
    controller.enqueue(safe);
  };

  const handleDelta = <S extends UIMessageChunk, E extends UIMessageChunk>(
    channel: DeltaChannel<S, E>,
    id: string,
    delta: string,
    providerMetadata: DeltaProviderMetadata,
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    if (!channel.active) {
      channel.active = { id, stream: redact.createStream(), interleaved: [] };
      channel.pendingBuffer = "";
    }
    if (providerMetadata !== undefined) {
      channel.active.providerMetadata = redact.value(providerMetadata) as DeltaProviderMetadata;
    }
    if (channel.closed.length > 0) {
      channel.pendingBuffer += delta;
      channel.held += delta.length;
      // Once the new part has enough characters past the boundary, resolve the boundary and resume streaming.
      if (channel.pendingBuffer.length > hold * 6 + 64) {
        resolveClosedIntoActive(channel, controller);
      }
      return;
    }
    const out = channel.active.stream.push(delta);
    if (out) {
      emitDelta(controller, channel.kind, channel.active.id, out, channel.active.providerMetadata);
      channel.active.providerMetadata = undefined;
    } else if (!delta && providerMetadata !== undefined && !channel.active.start) {
      emitDelta(controller, channel.kind, channel.active.id, "", channel.active.providerMetadata);
      channel.active.providerMetadata = undefined;
    }
  };

  const handleEnd = <S extends UIMessageChunk, E extends TextEndChunk | ReasoningEndChunk>(
    channel: DeltaChannel<S, E>,
    chunk: E,
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    const safe = redactObjectField(chunk, redact);
    if (!channel.active || channel.active.id !== safe.id || hold === 0) {
      flushChannel(channel, controller);
      controller.enqueue(safe);
      return;
    }
    if (channel.closed.length > 0) {
      channel.closed.push({
        id: channel.active.id,
        start: channel.active.start,
        tail: channel.pendingBuffer,
        providerMetadata: channel.active.providerMetadata,
        interleaved: channel.active.interleaved,
        end: safe,
        afterEnd: [],
      });
    } else {
      const { lookbehind, tail, inSpan } = channel.active.stream.takeTail();
      channel.held += tail.length;
      channel.closed.push({
        id: channel.active.id,
        lookbehind,
        inSpan,
        tail,
        providerMetadata: channel.active.providerMetadata,
        interleaved: channel.active.interleaved,
        end: safe,
        afterEnd: [],
      });
    }
    channel.active = null;
    channel.pendingBuffer = "";
  };

  const handle = (chunk: UIMessageChunk, controller: TransformStreamDefaultController<UIMessageChunk>) => {
    // A kind that holds a tail after one part keeps it while the other kind's parts go by. When a part after the first
    // is also waiting, its start has not been sent, so nothing of the other kind may pass it.
    const part = partOf(chunk);
    if (part && textChannel.closed.length > 1 && !textChannel.active && part.kind !== "text") flushChannel(textChannel, controller);
    if (part && reasoningChannel.closed.length > 1 && !reasoningChannel.active && part.kind !== "reasoning") flushChannel(reasoningChannel, controller);
    switch (chunk.type) {
      case "text-start":
        handleStart(textChannel, chunk, controller);
        return;
      case "text-delta":
        handleDelta(textChannel, chunk.id, chunk.delta, chunk.providerMetadata, controller);
        return;
      case "text-end":
        handleEnd(textChannel, chunk, controller);
        return;
      case "reasoning-start":
        handleStart(reasoningChannel, chunk, controller);
        return;
      case "reasoning-delta":
        handleDelta(reasoningChannel, chunk.id, chunk.delta, chunk.providerMetadata, controller);
        return;
      case "reasoning-end":
        handleEnd(reasoningChannel, chunk, controller);
        return;
      case "tool-input-start": {
        toolInputs.set(chunk.toolCallId, redact.createStream());
        enqueueMidStream(redactObjectField(chunk, redact), controller);
        return;
      }
      case "tool-input-delta": {
        let stream = toolInputs.get(chunk.toolCallId);
        if (!stream) {
          stream = redact.createStream();
          toolInputs.set(chunk.toolCallId, stream);
        }
        const out = stream.push(chunk.inputTextDelta);
        if (out) enqueueMidStream({ ...chunk, inputTextDelta: out }, controller);
        return;
      }
      case "tool-input-available":
        flushToolInput(chunk.toolCallId, controller);
        enqueueMidStream({
          ...redactObjectField(chunk, redact),
          input: redact.value(chunk.input),
        }, controller);
        return;
      case "tool-input-error":
        flushToolInput(chunk.toolCallId, controller);
        enqueueMidStream({
          ...redactObjectField(chunk, redact),
          input: redact.value(chunk.input),
          errorText: redact.diagnostic(chunk.errorText),
        }, controller);
        return;
      case "tool-output-available":
        enqueueMidStream({
          ...redactObjectField(chunk, redact),
          output: redact.value(chunk.output),
        }, controller);
        return;
      case "tool-output-error":
        enqueueMidStream({
          ...redactObjectField(chunk, redact),
          errorText: redact.diagnostic(chunk.errorText),
        }, controller);
        return;
      case "tool-approval-request":
        enqueueMidStream({
          ...chunk,
          ...(chunk.approvalDescriptor !== undefined ? { approvalDescriptor: redact.value(chunk.approvalDescriptor) } : {}),
          ...(chunk.inputSchemaInput !== undefined ? { inputSchemaInput: redact.value(chunk.inputSchemaInput) } : {}),
          ...(chunk.reason !== undefined ? { reason: redact.text(chunk.reason) } : {}),
        }, controller);
        return;
      case "tool-approval-response":
        enqueueMidStream({
          ...redactObjectField(chunk, redact),
          ...(chunk.reason !== undefined ? { reason: redact.text(chunk.reason) } : {}),
        }, controller);
        return;
      case "tool-output-denied":
        enqueueMidStream(redactObjectField(chunk, redact), controller);
        return;
      case "error":
        flushAll(controller);
        controller.enqueue({ ...chunk, errorText: redact.diagnostic(chunk.errorText) });
        return;
      case "abort":
        flushAll(controller);
        controller.enqueue({
          ...chunk,
          ...(chunk.reason !== undefined ? { reason: redact.diagnostic(chunk.reason) } : {}),
        });
        return;
      case "source-url":
        enqueueMidStream(
          {
            ...redactObjectField(chunk, redact),
            url: redact.text(chunk.url),
          },
          controller,
        );
        return;
      case "source-document":
        enqueueMidStream(
          {
            ...redactObjectField(chunk, redact),
            ...(chunk.filename !== undefined ? { filename: redact.text(chunk.filename) } : {}),
          },
          controller,
        );
        return;
      case "file":
      case "reasoning-file":
        enqueueMidStream(
          {
            ...redactObjectField(chunk, redact),
            url: redact.text(chunk.url),
          },
          controller,
        );
        return;
      case "message-metadata": {
        const safe = redactObjectField(chunk, redact);
        for (const channel of [textChannel, reasoningChannel]) {
          if (channel.closed.length > 0 && !channel.active) {
            channel.closed[channel.closed.length - 1].afterEnd.push(safe);
            channel.held += weigh(safe);
            return;
          }
        }
        enqueueMidStream(safe, controller);
        return;
      }
      case "custom":
        enqueueMidStream(redactObjectField(chunk, redact), controller);
        return;
      case "steering-message":
        flushAll(controller);
        controller.enqueue({
          ...chunk,
          parts: redact.value(chunk.parts) as typeof chunk.parts,
        });
        return;
      case "start":
      case "start-step":
      case "finish-step":
      case "reset-step":
      case "finish":
        flushAll(controller);
        controller.enqueue(redactObjectField(chunk, redact));
        return;
      default: {
        const record = chunk as Record<string, unknown>;
        if ("data" in record) {
          enqueueMidStream({ ...redactObjectField(record, redact), data: redact.value(record.data) } as UIMessageChunk, controller);
          return;
        }
        enqueueMidStream(redactObjectField(record, redact) as UIMessageChunk, controller);
      }
    }
  };

  // Two things make chunks wait, in one queue that is read from the front once, so replaying them costs time in their
  // number. A part that opens while another part of its kind is open waits, with every chunk after it, until that part
  // ends ("overlap"), so each kind streams one part at a time and a key split inside a part or across two is masked.
  // A part of one kind that arrives while a part of the other kind waits for the text before it ("boundary") waits
  // too, so a start never overtakes a start held before it and the browser gets the parts in the saved order.
  type Block = { kind: "text" | "reasoning"; openId: string; reason: "overlap" | "boundary" };
  type Waiting = { chunk: UIMessageChunk; size: number };
  let queue: Waiting[] = [];
  let head = 0;
  let queued = 0;
  let blocked: Block | null = null;
  let relieving = false;

  const partOf = (chunk: UIMessageChunk): { kind: "text" | "reasoning"; id: string } | null => {
    if (chunk.type === "text-start" || chunk.type === "text-delta" || chunk.type === "text-end") return { kind: "text", id: chunk.id };
    if (chunk.type === "reasoning-start" || chunk.type === "reasoning-delta" || chunk.type === "reasoning-end") return { kind: "reasoning", id: chunk.id };
    return null;
  };

  const activeOf = (kind: "text" | "reasoning") => (kind === "text" ? textChannel.active : reasoningChannel.active);
  const flushKind = (kind: "text" | "reasoning", controller: TransformStreamDefaultController<UIMessageChunk>) => {
    if (kind === "text") flushChannel(textChannel, controller);
    else flushChannel(reasoningChannel, controller);
  };

  const blockFor = (chunk: UIMessageChunk): Block | null => {
    const part = partOf(chunk);
    const open = part && activeOf(part.kind);
    if (part && open && open.id !== part.id) return { kind: part.kind, openId: open.id, reason: "overlap" };
    const other = part && (part.kind === "text" ? reasoningChannel : textChannel);
    if (other && other.closed.length > 0 && other.active) return { kind: other.kind, openId: other.active.id, reason: "boundary" };
    return null;
  };

  const released = (block: Block, chunk: UIMessageChunk) => {
    if (block.reason === "overlap") return chunk.type === "text-end" || chunk.type === "reasoning-end";
    const channel = block.kind === "text" ? textChannel : reasoningChannel;
    return channel.closed.length === 0 || !channel.active;
  };

  const enqueueWaiting = (chunk: UIMessageChunk) => {
    const size = weigh(chunk);
    queue.push({ chunk, size });
    queued += size;
  };

  const drain = (controller: TransformStreamDefaultController<UIMessageChunk>) => {
    while (!blocked && head < queue.length) {
      const next = queue[head];
      const block = blockFor(next.chunk);
      if (block) {
        blocked = block;
        break;
      }
      head++;
      queued -= next.size;
      handle(next.chunk, controller);
      relieve(controller);
    }
    if (head === queue.length) {
      queue = [];
      head = 0;
    } else if (head > 1024 && head * 2 > queue.length) {
      queue = queue.slice(head);
      head = 0;
    }
  };

  // Past the cap, the held content is released masked with what is known so far: a complete key is always masked,
  // and a key split across the release point is the one thing this can no longer join.
  const relieve = (controller: TransformStreamDefaultController<UIMessageChunk>) => {
    if (relieving) return;
    relieving = true;
    try {
      while (queued + textChannel.held + reasoningChannel.held > maxHeldChars) {
        if (blocked) {
          flushKind(blocked.kind, controller);
          blocked = null;
          drain(controller);
        } else if (textChannel.held > 0 || reasoningChannel.held > 0) {
          if (textChannel.held > 0) flushChannel(textChannel, controller);
          if (reasoningChannel.held > 0) flushChannel(reasoningChannel, controller);
        } else {
          break;
        }
      }
    } finally {
      relieving = false;
    }
  };

  const accept = (chunk: UIMessageChunk, controller: TransformStreamDefaultController<UIMessageChunk>) => {
    if (blocked) {
      const part = partOf(chunk);
      if (part?.kind === blocked.kind && part.id === blocked.openId) {
        const block = blocked;
        handle(chunk, controller);
        if (released(block, chunk)) {
          blocked = null;
          drain(controller);
        }
      } else {
        enqueueWaiting(chunk);
      }
    } else {
      const block = blockFor(chunk);
      if (block) {
        blocked = block;
        enqueueWaiting(chunk);
      } else {
        handle(chunk, controller);
      }
    }
    relieve(controller);
  };

  return new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform: accept,
    flush(controller) {
      // Each pass ends the open part the queue waits on and reads on, until no chunk waits, so every part and every
      // queued chunk after it reaches the browser once, in order.
      while (blocked) {
        flushKind(blocked.kind, controller);
        blocked = null;
        drain(controller);
      }
      flushAll(controller);
    },
  });
}
