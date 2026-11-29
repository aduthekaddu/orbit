import { createHash } from "node:crypto";
import { VisibilityConditionStrictSchema, evaluateVisibility, type Spec, type VisibilityCondition } from "@json-render/core";
import { z } from "zod";
import { artifactKey } from "../artifacts/detect";
import { extractArtifactBlocks } from "../artifacts/extract";
import { listChatArtifacts } from "../artifacts/store";
import { pathTo } from "../chat-tree";
import { RENDER_UI_TOOL, catalog } from "../genui/catalog";
import { NOTE_PATH, parseRenderSpec } from "../genui/spec";
import { getChatForUser, messageRepository } from "../messages";
import type { UserId } from "../policy";
import { isMcpToolName, titleFor, toolIdFor } from "../tools/metadata";
import { toolRunEnd } from "../tools/run-status";
import type { LeftOut, ShareMessage, SharePart, ShareSnapshot } from "./contract";

const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024;
type SnapshotResult =
  | { kind: "ready"; snapshot: ShareSnapshot; leftOut: LeftOut; previewHash: string; bytes: string }
  | { kind: "not-found" | "too-large" };

const storedPart = z.object({
  type: z.string(),
  text: z.unknown().optional(),
  toolName: z.unknown().optional(),
  state: z.unknown().optional(),
  preliminary: z.unknown().optional(),
  output: z.unknown().optional(),
  errorText: z.unknown().optional(),
  approval: z.object({ approved: z.boolean().optional() }).optional().catch(undefined),
});
const widgetOutput = z.object({ ok: z.literal(true), spec: z.unknown() });

type WidgetElement = Spec["elements"][string];

/** Only a component with a slot draws its children. A repeat draws none, since a widget's only state is the Button note. */
function drawnChildren(element: WidgetElement): string[] {
  const { components } = catalog.data;
  const component = Object.hasOwn(components, element.type) ? components[element.type as keyof typeof components] : undefined;
  return component && "slots" in component && component.slots.length > 0 && !element.repeat ? element.children ?? [] : [];
}

/**
 * Walks the elements a widget draws while the note holds `note`, once per key, as the renderer would. Returns false when
 * a drawn child leads back to its own ancestor, which no renderer can draw. A key with two parents is drawn under both.
 */
function walkDrawn(spec: Spec, note: string, visit: (key: string, element: WidgetElement, shown: boolean) => void): boolean {
  const marks = new Map<string, "open" | "done">();
  const draw = (key: string): boolean => {
    const mark = marks.get(key);
    if (mark) return mark === "done";
    marks.set(key, "open");
    const element = spec.elements[key];
    const shown = evaluateVisibility(element.visible, { stateModel: { note } });
    visit(key, element, shown);
    const drawn = !shown || drawnChildren(element).every(draw);
    marks.set(key, "done");
    return drawn;
  };
  return draw(spec.root);
}

/**
 * The public copy of a widget holds what the chat can draw: every note a shown Button can set, starting from none.
 * An element no note shows stays out. One that only some notes show keeps its visibility condition.
 */
function publicWidget(output: unknown): SharePart | null {
  const result = widgetOutput.safeParse(output);
  if (!result.success) return null;
  const parsed = parseRenderSpec(result.data.spec);
  if (!parsed.ok) return null;
  const { spec } = parsed;
  const reached = new Map<string, { element: WidgetElement; notes: number; shown: number }>();
  const notes = [""];
  for (const note of notes) {
    const drawable = walkDrawn(spec, note, (key, element, shown) => {
      const entry = reached.get(key) ?? { element, notes: 0, shown: 0 };
      entry.notes++;
      if (shown) entry.shown++;
      reached.set(key, entry);
      if (shown && element.type === "Button" && typeof element.props.note === "string" && !notes.includes(element.props.note)) notes.push(element.props.note);
    });
    if (!drawable) return null;
  }
  if (!reached.get(spec.root)?.shown) return null;

  const elements: Spec["elements"] = {};
  for (const [key, { element, notes: reachedIn, shown }] of reached) {
    if (shown === 0) continue;
    const { type, children } = element;
    const { statePath, ...rest } = element.props;
    const props = type === "Callout" && statePath !== NOTE_PATH ? rest : element.props;
    let visible: VisibilityCondition | undefined;
    if (shown < reachedIn) {
      const condition = VisibilityConditionStrictSchema.safeParse(element.visible);
      if (!condition.success) return null;
      visible = condition.data;
    }
    const drawn = drawnChildren(element).filter((child) => reached.get(child)?.shown);
    elements[key] = { type, props, ...(children ? { children: drawn } : {}), ...(visible === undefined ? {} : { visible }) };
  }
  return { type: "widget", spec: { root: spec.root, elements } };
}

function toolLabel(name: string): string {
  if (isMcpToolName(name)) return "Remote tool";
  if (name.startsWith("github_")) return "GitHub";
  return toolIdFor(name) ? titleFor(name) : "Tool";
}

function toolOutcome(part: z.infer<typeof storedPart>, name: string) {
  switch (part.state) {
    case "output-denied":
      return "cancelled";
    case "approval-responded":
      return part.approval?.approved === false ? "cancelled" : "running";
    case "output-available":
      return part.preliminary === true ? "running" : toolRunEnd({ state: part.state, output: part.output }, false, name).status;
    case "output-error":
      return toolRunEnd({ state: part.state, errorText: typeof part.errorText === "string" ? part.errorText : undefined }, false, name).status;
    default:
      return "running";
  }
}

function sharePart(input: unknown, role: ShareMessage["role"], leftOut: LeftOut): SharePart | null {
  const parsed = storedPart.safeParse(input);
  if (!parsed.success) return null;
  const part = parsed.data;
  if (part.type === "text" && typeof part.text === "string") return { type: "text", text: part.text };
  if (part.type === "file") {
    leftOut.files++;
    return { type: "file" };
  }
  if (part.type === "reasoning") leftOut.reasoning++;
  if (part.type === `tool-${RENDER_UI_TOOL}` && role === "assistant") {
    return part.state === "output-available" && part.preliminary !== true ? publicWidget(part.output) : null;
  }
  if (part.type !== "dynamic-tool" && !part.type.startsWith("tool-")) return null;
  leftOut.toolDetails++;
  const name = part.type === "dynamic-tool"
    ? typeof part.toolName === "string" ? part.toolName : ""
    : part.type.slice("tool-".length);
  const outcome = toolOutcome(part, name);
  return outcome === "running" ? null : { type: "tool", label: toolLabel(name), outcome };
}

/** Called inside a transaction so the title, path and artifact titles come from the same SQLite view. */
export function snapshotForShare({ userId, chatId, leafId }: { userId: UserId; chatId: string; leafId: string }): SnapshotResult {
  const chat = getChatForUser(chatId, userId);
  if (!chat) return { kind: "not-found" };
  const repository = messageRepository(chatId).messages.map(({ message, parentId }) => ({ ...message, parentId }));
  const path = pathTo(repository, leafId);
  if (path.length === 0) return { kind: "not-found" };

  const leftOut = { files: 0, reasoning: 0, toolDetails: 0 };
  const messages: ShareMessage[] = [];
  const sourceIds: string[] = [];
  for (const { id, role, parts } of path) {
    if ((role !== "user" && role !== "assistant") || !Array.isArray(parts)) continue;
    const projected = parts.map((part) => sharePart(part, role, leftOut)).filter((part) => part !== null);
    if (projected.length === 0) continue;
    sourceIds.push(id);
    messages.push({ id: `m${messages.length}`, role, parts: projected });
  }

  const snapshot: ShareSnapshot = { version: 1, title: chat.title, messages, artifacts: [] };
  let bytes = JSON.stringify(snapshot);
  if (Buffer.byteLength(bytes) > MAX_SNAPSHOT_BYTES) return { kind: "too-large" };

  const owned = listChatArtifacts(userId, chatId);
  if (Object.keys(owned).length > 0) messages.forEach(({ id, role, parts }, index) => {
    if (role !== "assistant") return;
    for (const { textOrdinal, blockIndex } of extractArtifactBlocks(parts)) {
      const row = owned[artifactKey(sourceIds[index], textOrdinal, blockIndex)];
      if (row) snapshot.artifacts.push({ key: artifactKey(id, textOrdinal, blockIndex), title: row.title });
    }
  });
  if (snapshot.artifacts.length > 0) {
    bytes = JSON.stringify(snapshot);
    if (Buffer.byteLength(bytes) > MAX_SNAPSHOT_BYTES) return { kind: "too-large" };
  }
  return { kind: "ready", snapshot, leftOut, bytes, previewHash: createHash("sha256").update(bytes).digest("hex") };
}
