import { createHash } from "node:crypto";
import { evaluateVisibility, type Spec } from "@json-render/core";
import { z } from "zod";
import { artifactKey } from "../artifacts/detect";
import { extractArtifactBlocks } from "../artifacts/extract";
import { listChatArtifacts } from "../artifacts/store";
import { pathTo } from "../chat-tree";
import { RENDER_UI_TOOL, catalog } from "../genui/catalog";
import { NOTE_PATH, calloutShowsNote, parseRenderSpec } from "../genui/spec";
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
/** Checking a spec costs more than linear time in its size (#300), so a widget larger than any drawn one is refused first. */
const MAX_SPEC_ELEMENTS = 2000;
/** Each distinct Button note is one more walk over the widget. */
const MAX_NOTES = 50;
/** A repeat needs state a share never has, and checking one can take exponential time (#300), so it is refused before parsing. */
const checkable = z.object({
  elements: z.record(z.string(), z.looseObject({ repeat: z.never().optional() }))
    .refine((elements) => Object.keys(elements).length <= MAX_SPEC_ELEMENTS),
});

type WidgetElement = Spec["elements"][string];
type PublicSpec = Extract<SharePart, { type: "widget" }>["spec"];
type PublicRule = NonNullable<PublicSpec["elements"][string]["visible"]>;

/**
 * Past this many elements a widget is left out. A child two parents show is drawn under both, so a small spec can
 * double what it draws at every level, and the public page renders on the server.
 */
const MAX_DRAWN = 500;

/** Only a component with a slot draws its children. */
function drawnChildren(element: WidgetElement): string[] {
  const { components } = catalog.data;
  const component = Object.hasOwn(components, element.type) ? components[element.type as keyof typeof components] : undefined;
  return component && "slots" in component && component.slots.length > 0 ? element.children ?? [] : [];
}

/**
 * Walks the elements a widget draws while the note holds `note`, once per key, as the renderer would. Returns false
 * when it cannot be drawn: a key the elements do not own, a child that leads back to its own ancestor, or more than
 * MAX_DRAWN elements. A key with two parents is drawn under both.
 */
function walkDrawn(spec: Spec, note: string, visit: (key: string, element: WidgetElement, shown: boolean) => void): boolean {
  const marks = new Map<string, "open" | "done">();
  const draw = (key: string): boolean => {
    const mark = marks.get(key);
    if (mark) return mark === "done";
    if (!Object.hasOwn(spec.elements, key) || marks.size >= MAX_DRAWN) return false;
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
 * How many elements the public copy can draw, counting a shared child once per parent and every element any note shows.
 * Infinity when the kept edges of different notes form a loop together.
 */
function drawnCount({ root, elements }: PublicSpec): number {
  const counts = new Map<string, number>();
  const open = new Set<string>();
  const count = (key: string): number => {
    if (open.has(key)) return Infinity;
    const known = counts.get(key);
    if (known !== undefined) return known;
    open.add(key);
    const total = (elements[key].children ?? []).reduce((sum, child) => sum + count(child), 1);
    open.delete(key);
    counts.set(key, total);
    return total;
  };
  return count(root);
}

/** A rule built from what the walk saw, so its only operands are notes a shown Button sets, never text from the spec. */
function shownWhen(notes: string[]): PublicRule {
  const rules = notes.map((eq): { $state: typeof NOTE_PATH; eq: string } => ({ $state: NOTE_PATH, eq }));
  return rules.length === 1 ? rules[0] : { $or: rules };
}

/**
 * The public copy of a widget holds only what its preview can show: every note a shown Button can set, starting from
 * none. An element no note shows stays out, one that only some notes show gets a rule naming those notes, and elements
 * are renamed by position, since a key is text no reader sees. A widget whose Button sets a note nothing ever shows is
 * left out, so every string in the copy is one the owner can see while trying it.
 */
function publicWidget(output: unknown): SharePart | null {
  const result = widgetOutput.safeParse(output);
  if (!result.success || !checkable.safeParse(result.data.spec).success) return null;
  const parsed = parseRenderSpec(result.data.spec);
  if (!parsed.ok) return null;
  const { spec } = parsed;
  const seen = new Map<string, { element: WidgetElement; reached: string[]; shown: string[] }>();
  const notes = [""];
  for (const note of notes) {
    const drawable = walkDrawn(spec, note, (key, element, shown) => {
      const entry = seen.get(key) ?? { element, reached: [], shown: [] };
      entry.reached.push(note);
      if (shown) entry.shown.push(note);
      seen.set(key, entry);
      if (shown && element.type === "Button" && typeof element.props.note === "string" && !notes.includes(element.props.note)) notes.push(element.props.note);
    });
    if (!drawable || notes.length > MAX_NOTES) return null;
  }
  const kept = [...seen].filter(([, { shown }]) => shown.length > 0);
  if (kept.length === 0 || kept.length > MAX_DRAWN || !seen.get(spec.root)?.shown.length) return null;

  const names = new Map(kept.map(([key], index) => [key, `e${index}`]));
  const elements: PublicSpec["elements"] = {};
  for (const [key, { element, reached, shown }] of kept) {
    const { type, children } = element;
    const { statePath, ...rest } = element.props;
    const props = type === "Callout" && statePath !== NOTE_PATH ? rest : element.props;
    const drawn = drawnChildren(element).flatMap((child) => names.get(child) ?? []);
    elements[names.get(key) ?? key] = { type, props, ...(children ? { children: drawn } : {}), ...(shown.length < reached.length ? { visible: shownWhen(shown) } : {}) };
  }
  const widget: PublicSpec = { root: names.get(spec.root) ?? spec.root, elements };
  if (drawnCount(widget) > MAX_DRAWN || !notesShow(widget, kept.map(([key, { shown }]) => ({ element: elements[names.get(key) ?? key], shown })))) return null;
  return { type: "widget", spec: widget };
}

/**
 * Whether each shown Button's note shows somewhere once pressed: under the Button while the Button still shows, unless
 * a Callout in the tree reads the note, or in a reader shown while the note holds it.
 */
function notesShow(widget: PublicSpec, kept: { element: PublicSpec["elements"][string]; shown: string[] }[]): boolean {
  const inline = !calloutShowsNote(widget);
  const readers = kept.filter(({ element }) => element.type === "Callout" && element.props.statePath === NOTE_PATH);
  return kept.every(({ element, shown }) => {
    if (element.type !== "Button") return true;
    const note = String(element.props.note);
    return (inline && shown.includes(note)) || readers.some((reader) => reader.shown.includes(note));
  });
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
