"use client";

import { useId, useLayoutEffect, useRef, useState, type ComponentType, type Ref } from "react";
import { flushSync } from "react-dom";
import {
  ActionBarPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  useAui,
  useAuiState,
  type EmptyMessagePartComponent,
  type MessagePrimitive as MessagePrimitiveTypes,
  type TextMessagePartComponent,
} from "@assistant-ui/react";
import { ArrowClockwiseIcon, CheckIcon, CopyIcon, PencilSimpleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { IconAction, replyActionClass } from "./icon-action";
import { LazyMarkdownText } from "./message-parts";
import { RunCard } from "@/components/tools/run-card";
import { MessageTextEditor } from "./message-editor";
import { Reasoning, ThoughtIcon } from "./reasoning";
import { ReplyEnd } from "./reply-end";
import { ReplyLabel } from "./reply-label";
import { useReplyLink } from "./reply-link";
import { useChatHandle } from "./chat-handle";
import { useEditTarget } from "./chat-id";
import { useReturnFocus } from "./use-return-focus";
import { BranchPicker } from "./branch-picker";
import { COPIED_MS } from "./use-copy";
import { AttachButton, DraftAttachments, DropTarget, useComposerFiles } from "@/components/files/draft-attachments";
import { FileContextLine } from "@/components/files/file-context";
import { MessageAttachments } from "@/components/files/message-attachments";

type PartComponents = NonNullable<MessagePrimitiveTypes.Parts.Props["components"]>;

// Before any reasoning text exists, the Thinking line without its caret. It is 24px high, the running text part's
// minimum, so the reply never shrinks for a frame when text replaces it.
const Pending: EmptyMessagePartComponent = ({ status }) => {
  if (status.type !== "running") return null;
  return (
    <div className="act">
      <div data-running className="act-line h-6 max-[45rem]:h-6 pointer-coarse:h-6">
        <span role="status" className="sr-only">
          Thinking
        </span>
        <ThoughtIcon />
        <span aria-hidden className="act-label shimmer-text">Thinking</span>
      </div>
    </div>
  );
};

// The markdown reveal shows no words in a text part's first frame. While the part streams it keeps the Thinking
// row's 24px, so the reply never shrinks for a frame: that would pull a prompt pinned by turnAnchor="top" down.
const AssistantText: TextMessagePartComponent = ({ status }) => (
  <div className={cn(status.type === "running" && "min-h-6")}>
    <LazyMarkdownText editable />
  </div>
);

const PlainText: TextMessagePartComponent = ({ text }) => <>{text}</>;

const assistantParts: PartComponents = {
  Text: AssistantText,
  Reasoning,
  Empty: Pending,
  tools: { Override: RunCard },
  data: { by_name: { "reply-end": ReplyEnd, "file-context": FileContextLine } },
};

const userParts: PartComponents = { Text: PlainText };

function CopyAction() {
  const copied = useAuiState((s) => s.message.isCopied);
  return (
    <>
      <IconAction label="Copy">
        <ActionBarPrimitive.Copy copiedDuration={COPIED_MS} className={replyActionClass}>
          {copied ? <CheckIcon weight="bold" /> : <CopyIcon weight="bold" />}
        </ActionBarPrimitive.Copy>
      </IconAction>
      <span aria-live="polite" className="sr-only">{copied ? "Copied" : ""}</span>
    </>
  );
}

// The bar always renders so Tab reaches it. With a mouse it shows on hover, and at once on focus.
const hoverActionsClass =
  "transition-opacity duration-(--dur-3) ease-out pointer-fine:opacity-0 pointer-fine:group-hover/message:opacity-100 pointer-fine:group-hover/message:duration-(--dur-1) focus-within:opacity-100 focus-within:transition-none";

function EditAction({ onClick, label = "Edit reply", ref }: { onClick: () => void; label?: string; ref?: Ref<HTMLButtonElement> }) {
  return (
    <IconAction label={label}>
      <button ref={ref} type="button" aria-label={label} onClick={onClick} className={replyActionClass}>
        <PencilSimpleIcon weight="bold" />
      </button>
    </IconAction>
  );
}

function ReplyStatus({ kind }: { kind: "reconnecting" | "lost" }) {
  return (
    <p role="status" className="reply-status">
      {kind === "reconnecting" ? "Reconnecting" : "Interrupted"}
    </p>
  );
}

function AssistantMessage() {
  const reply = useReplyLink();
  const running = useAuiState((s) => s.message.status?.type === "running");
  const threadRunning = useAuiState((s) => s.thread.isRunning);
  const sdkFailed = useAuiState((s) => s.message.status?.type === "incomplete" && s.message.status.reason === "error");
  const last = useAuiState((s) => s.message.isLast);
  const reconnecting = last && reply.kind === "reconnecting";
  const lost = last && !threadRunning && reply.kind === "lost";
  const failed = sdkFailed || lost;
  const busy = reply.kind === "reconnecting" || reply.kind === "stopping";
  const messageId = useAuiState((s) => s.message.id);
  const text = useAuiState((s) =>
    s.message.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n"),
  );
  const [editing, setEditing] = useState(false);
  const editButton = useReturnFocus<HTMLButtonElement>(editing);

  return (
    <MessagePrimitive.Root
      data-message-role="assistant"
      data-message-id={messageId}
      data-actions={!last && !failed ? "hover" : "shown"}
      className="msg-reply group/message relative mx-auto w-full max-w-chat"
    >
      {editing ? (
        <MessageTextEditor messageId={messageId} initialText={text} onClose={() => setEditing(false)} label="Edit reply" />
      ) : (
        <>
          <MessagePrimitive.Parts components={assistantParts} />
          {reconnecting || lost ? (
            <ReplyStatus kind={reconnecting ? "reconnecting" : "lost"} />
          ) : (
            <MessagePrimitive.Error>
              <ErrorPrimitive.Root className="mt-2 flex items-start gap-2 text-activity text-destructive first:mt-0">
                <WarningCircleIcon weight="bold" className="mt-[0.1875rem] size-4 shrink-0" />
                <ErrorPrimitive.Message className="min-w-0 break-words" />
              </ErrorPrimitive.Root>
            </MessagePrimitive.Error>
          )}
        </>
      )}
      {!editing && (
        <div className="reply-foot">
          {busy ? null : (
            <ActionBarPrimitive.Root hideWhenRunning className="flex items-center gap-0.5">
              {text && <CopyAction />}
              {text && !failed && <EditAction ref={editButton} onClick={() => setEditing(true)} />}
              {failed ? (
                <ActionBarPrimitive.Reload asChild>
                  <Button size="xs" className="ml-1.5">
                    <ArrowClockwiseIcon weight="bold" />
                    Retry
                  </Button>
                </ActionBarPrimitive.Reload>
              ) : (
                <IconAction label="Regenerate">
                  <ActionBarPrimitive.Reload className={replyActionClass}>
                    <ArrowClockwiseIcon weight="bold" />
                  </ActionBarPrimitive.Reload>
                </IconAction>
              )}
            </ActionBarPrimitive.Root>
          )}
          <BranchPicker />
          <ReplyLabel />
        </div>
      )}
      {editing ? <BranchPicker /> : null}
    </MessagePrimitive.Root>
  );
}

function UserMessage() {
  const reply = useReplyLink();
  const chat = useChatHandle();
  const aui = useAui();
  const running = useAuiState((s) => s.thread.isRunning);
  const busy = running || reply.kind === "reconnecting" || reply.kind === "stopping";
  const id = useAuiState((s) => s.message.id);
  const last = useAuiState((s) => s.message.isLast);
  const editing = useAuiState((s) => s.message.composer.isEditing);
  const hasText = useAuiState((s) => s.message.parts.some((part) => part.type === "text" && part.text.trim() !== ""));
  // A prompt lands when it mounts as the newest prompt of a reply that is starting. Saved prompts, earlier ones that
  // mount as the reader scrolls up, and a branch switch show at once. The landing ends with its animation, so Edit and
  // Cancel bring the bubble back without it. The server never runs this, so hydration matches.
  const [landing, setLanding] = useState(() => {
    const thread = aui.thread.getState();
    return thread.isRunning && thread.messages.findLast((message) => message.role === "user")?.id === id;
  });
  const reconnecting = last && reply.kind === "reconnecting";
  const lost = last && !running && reply.kind === "lost";
  if (editing) return <UserEditComposer busy={busy} />;
  // One wrapping row, so placement is CSS only and nothing shifts after hydration. With a mouse the actions sit beside
  // the bubble, which leaves them 4rem so it never wraps under them, and the branch picker wraps below. On touch the
  // bubble takes the first line, and the branch picker and the 44px actions share the line under it, so the actions
  // take no width from the text.
  return (
    // turnAnchor="top" pins this root's top edge; msg-person's 20px of top padding puts the pinned bubble 20px under the
    // header, and a jump to the prompt lands there too.
    <MessagePrimitive.Root data-turn-id={id} data-message-id={id} tabIndex={-1} className="msg-person group/message mx-auto flex w-full max-w-chat flex-col items-end gap-1.5 outline-none">
      <MessageAttachments />
      <div className="flex w-full flex-wrap items-end justify-end gap-1.5">
        <ActionBarPrimitive.Root className={cn("flex gap-0.5 pointer-coarse:order-last", hoverActionsClass)}>
          <CopyAction />
          <IconAction label="Edit">
            <ActionBarPrimitive.Edit disabled={busy} className={replyActionClass}>
              <PencilSimpleIcon weight="bold" />
            </ActionBarPrimitive.Edit>
          </IconAction>
        </ActionBarPrimitive.Root>
        {hasText ? (
          <div className="flex min-w-0 max-w-[min(85%,calc(100%-4rem))] justify-end pointer-coarse:max-w-none pointer-coarse:basis-full">
            <div onAnimationEnd={() => setLanding(false)} className={cn("bubble min-w-0 whitespace-pre-wrap pointer-coarse:max-w-[85%]", landing && "message-land")}>
              <UserText key={id} />
            </div>
          </div>
        ) : null}
        <div className="flex basis-full justify-end empty:hidden pointer-coarse:basis-auto">
          <BranchPicker />
        </div>
      </div>
      {(reconnecting || lost) && <ReplyStatus kind={reconnecting ? "reconnecting" : "lost"} />}
      {lost && (
        <Button size="xs" onClick={() => void chat()?.regenerate({ messageId: id })}>
          <ArrowClockwiseIcon weight="bold" />
          Retry
        </Button>
      )}
    </MessagePrimitive.Root>
  );
}

export type Fold = "fits" | "folded" | "expanded";

/** A user message taller than this many lines folds to 12 lines (`max-h-[12lh]`) with Show more. */
export const FOLD_AFTER_LINES = 14;

/** The fold after measuring the text: taller than 14 lines (a pixel of rounding allowed) folds, and while it stays tall the reader's choice holds. */
export function measuredFold(fold: Fold, scrollHeight: number, lineHeight: number): Fold {
  const tall = Number.isFinite(lineHeight) && lineHeight > 0 && scrollHeight > lineHeight * FOLD_AFTER_LINES + 1;
  if (!tall) return "fits";
  return fold === "fits" ? "folded" : fold;
}

/** Show more and Show less. A message that fits has no toggle. */
export function toggledFold(fold: Fold): Fold {
  if (fold === "folded") return "expanded";
  if (fold === "expanded") return "folded";
  return fold;
}

// Copy and Edit read the message from the runtime, so they get every line while the text is folded.
function UserText() {
  const text = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const textId = useId();
  const [fold, setFold] = useState<Fold>("fits");
  // A layout effect, so a long message paints folded the first time. The observer measures again when the width or
  // the text size changes; scrollHeight counts the hidden lines while folded.
  useLayoutEffect(() => {
    const element = text.current;
    if (!element) return;
    const measure = () => setFold((current) => measuredFold(current, element.scrollHeight, parseFloat(getComputedStyle(element).lineHeight)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const folded = fold === "folded";
  return (
    <>
      <div className="relative">
        {/* The fold fades its last line by a mask, since the bubble's fill is translucent. */}
        <div
          ref={text}
          id={textId}
          data-folded={folded ? "true" : undefined}
          className={cn(folded && "max-h-[12lh] overflow-hidden [mask-image:linear-gradient(to_bottom,#000_calc(100%-1lh),transparent)]")}
        >
          <MessagePrimitive.Parts components={userParts} />
        </div>
      </div>
      {fold !== "fits" && (
        <button
          ref={toggle}
          type="button"
          aria-expanded={fold === "expanded"}
          aria-controls={textId}
          onClick={() => {
            if (folded) return setFold(toggledFold(fold));
            // Folding a long message moves its end up; keep the toggle in view so the reader stays at this message.
            flushSync(() => setFold(toggledFold(fold)));
            toggle.current?.scrollIntoView({ block: "nearest" });
          }}
          className="mt-1 rounded-sm text-meta font-label text-muted-foreground transition-colors duration-(--dur-1) ease-out hover:text-foreground"
        >
          {folded ? "Show more" : "Show less"}
        </button>
      )}
    </>
  );
}

// The edit keeps the bubble's shape and place, so it reads as changing this message, not writing a new one.
function UserEditComposer({ busy }: { busy: boolean }) {
  const id = useAuiState((s) => s.message.id);
  const editTarget = useEditTarget();
  const files = useComposerFiles();
  // Enter submits the form, and Send sends on click without a submit, so both name the edited message. The server lets
  // an edit keep only that message's files.
  // An edit the composer will not send, such as a blank one, must not name its message. Escape closes the editor
  // without clearing the target, so the next plain send would carry it and the server would refuse it.
  const canSend = useAuiState((s) => s.message.composer.canSend);
  const submit = (event: { preventDefault: () => void }) => {
    if (busy || !files.ready || !canSend) return event.preventDefault();
    editTarget(id);
  };
  return (
    <MessagePrimitive.Root className="msg-person mx-auto flex w-full max-w-chat justify-end">
      {/* The composer's look (proto/core/css/composer.css .composer) at the bubble's size. */}
      <ComposerPrimitive.Root
        {...files.dropHandlers}
        onSubmit={submit}
        className="relative flex w-[85%] max-w-full min-w-[min(16rem,100%)] flex-col overflow-hidden rounded-xl bg-card inset-ring inset-ring-line transition-shadow duration-(--dur-1) ease-out has-[textarea:focus]:inset-ring-(--line-focus)"
      >
        <DraftAttachments files={files} />
        <ComposerPrimitive.Input
          autoFocus
          rows={1}
          cancelOnEscape
          disabled={busy}
          aria-label="Edit message"
          addAttachmentOnPaste={false}
          onPaste={files.onPaste}
          className="block max-h-60 max-w-full resize-none bg-transparent px-3.5 pt-3 text-field outline-none field-sizing-content scrollbar-thin"
        />
        <div className="flex items-center justify-end gap-1.5 px-2.5 pt-1.5 pb-2.5">
          <AttachButton files={files} disabled={busy} className="mr-auto size-7" />
          <ComposerPrimitive.Cancel onClick={() => editTarget(null)} className={buttonVariants({ variant: "ghost", size: "xs" })}>Cancel</ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send disabled={busy || !files.ready} onClick={submit} className={buttonVariants({ variant: "primary", size: "xs" })}>Send</ComposerPrimitive.Send>
        </div>
        <DropTarget files={files} />
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
}

export const messageByRole: Record<"user" | "assistant" | "system", ComponentType> = {
  user: UserMessage,
  assistant: AssistantMessage,
  system: () => null,
};
