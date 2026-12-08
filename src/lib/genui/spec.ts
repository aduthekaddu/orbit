import { formatSpecIssues, validateSpec, type Spec } from "@json-render/core";
import type { z } from "zod";
import { STOP_MARKERS } from "../tools/run-status";
import { admitSpec, FORBIDDEN_KEYS, type AdmissionProfile } from "./admission";
import { catalog } from "./catalog";
import { isFigureType } from "./component-names";
import { FIGURE_VERSION, readFigure } from "./figures";
import { storedTableProps } from "./figures/table";
import { NOTE_PATH } from "./note";

export type RenderOutcome = { ok: true; spec: Spec } | { ok: false; error: string; raw: unknown };

/** Whether a Callout in the drawn tree reads the button's note. That callout shows it, so a Button does not repeat it. */
export function calloutShowsNote(spec: Spec): boolean {
  const seen = new Set<string>();
  const visit = (key: string): boolean => {
    const element = spec.elements[key];
    if (!element || seen.has(key)) return false;
    seen.add(key);
    return (element.type === "Callout" && element.props?.statePath === NOTE_PATH) || (element.children ?? []).some(visit);
  };
  return visit(spec.root);
}

function issueText(error: z.ZodError, prefix: Array<string | number>) {
  return error.issues.slice(0, 8).map((issue) => {
    const path = [...prefix, ...issue.path];
    const where = path.length > 0 ? path.join(".") : "spec";
    return `${where}: ${issue.message}`;
  });
}

function tableWidthIssues(key: string, props: { columns: string[]; rows: (string | number)[][] }) {
  return props.rows.flatMap((row, index) =>
    row.length === props.columns.length
      ? []
      : [`elements.${key}.props.rows.${index}: row ${index} has width ${row.length}, expected width ${props.columns.length}`],
  );
}

/**
 * Where every repeat reads its rows. The view's state holds only the note, so no repeat has rows to draw: one that named
 * a missing list drew no rows, and one that named the note failed while it was drawn. A repeat that reads a path that
 * depends on another repeat's row makes the check walk its children once per path, which takes exponential time (#300).
 * One path for all of them keeps the check to one walk, and the renderer draws the same empty section.
 */
const NO_ROWS = { statePath: "/rows" } as const;

/**
 * Checks the tightened view, then drops the children of every repeat from it in place. With no rows they never draw, and
 * a later walk over children, such as a check for a loop, would follow edges that lead nowhere. The check comes first
 * because it refuses a repeat with no children.
 */
function validateDrawn(spec: Spec) {
  const tree = validateSpec(spec);
  if (tree.valid) {
    for (const [key, element] of Object.entries(spec.elements)) {
      if (element.repeat !== undefined) spec.elements[key] = { ...element, children: [] };
    }
  }
  return tree;
}

/** A model's spec gets the version stamped; a stored one is read through `readFigure`, which refuses a newer version. */
function figureProps(type: string, props: Record<string, unknown>, profile: AdmissionProfile) {
  if (!isFigureType(type)) return { ok: true as const, props };
  if (profile === "new") {
    const { v: _written, ...rest } = props;
    return { ok: true as const, props: rest };
  }
  return readFigure(type, props);
}

function tightenProps(spec: Spec, profile: AdmissionProfile): { ok: true; spec: Spec } | { ok: false; error: string } {
  const elements: Spec["elements"] = {};
  const lines: string[] = [];
  const { components } = catalog.data;
  for (const [key, element] of Object.entries(spec.elements)) {
    const component = Object.hasOwn(components, element.type) ? components[element.type as keyof typeof components] : undefined;
    if (!component) {
      lines.push(`${key}.type: unknown component ${element.type}`);
      continue;
    }
    const read = figureProps(element.type, element.props, profile);
    if (!read.ok) {
      lines.push(read.error);
      continue;
    }
    // A stored table keeps the props the code before figures stored it with.
    const schema = profile === "stored" && element.type === "Table" ? storedTableProps : component.props;
    const parsed = schema.safeParse(read.props);
    if (!parsed.success) {
      lines.push(...issueText(parsed.error, ["elements", key, "props"]));
      continue;
    }
    if (element.type === "Table") {
      lines.push(...tableWidthIssues(key, parsed.data as { columns: string[]; rows: (string | number)[][] }));
    }
    const props = isFigureType(element.type) ? { ...(parsed.data as Record<string, unknown>), v: FIGURE_VERSION } : (parsed.data as Record<string, unknown>);
    elements[key] = { ...element, props, ...(element.repeat === undefined ? {} : { repeat: NO_ROWS }) };
  }
  if (lines.length > 0) return { ok: false, error: lines.slice(0, 8).join("\n") };
  return { ok: true, spec: { ...spec, elements } };
}

/**
 * Admits, parses and checks a spec. The gate runs first on every input, decoded or not, so no later step reads a spec
 * that it refused. `new` is a model's call: a version it writes is overwritten. `stored` is a saved reply or a share.
 */
export function parseRenderSpec(input: unknown, profile: AdmissionProfile): RenderOutcome {
  const issue = admitSpec(input, profile);
  if (issue) return { ok: false, error: issue, raw: input };
  try {
    const parsed = catalog.zodSchema().safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: issueText(parsed.error, []).join("\n"), raw: input };
    }
    const tightened = tightenProps(parsed.data, profile);
    if (!tightened.ok) return { ok: false, error: tightened.error, raw: input };
    const tree = validateDrawn(tightened.spec);
    if (!tree.valid) {
      return { ok: false, error: formatSpecIssues(tree.issues), raw: input };
    }
    return { ok: true, spec: tightened.spec };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The spec could not be checked";
    return { ok: false, error: message, raw: input };
  }
}

/** The type and title of a spec's root element, read without trusting it, for a frame or a refused line. */
export function rootHead(input: unknown): { type: string | null; title: string | null } {
  if (!input || typeof input !== "object") return { type: null, title: null };
  const { root, elements } = input as { root?: unknown; elements?: unknown };
  if (typeof root !== "string" || !elements || typeof elements !== "object" || FORBIDDEN_KEYS.has(root) || !Object.hasOwn(elements, root)) return { type: null, title: null };
  const element = (elements as Record<string, unknown>)[root] as { type?: unknown; props?: unknown } | null;
  const type = typeof element?.type === "string" ? element.type.slice(0, 40) : null;
  const props = element?.props && typeof element.props === "object" ? (element.props as Record<string, unknown>) : null;
  const title = isFigureType(type) && typeof props?.title === "string" ? props.title.slice(0, 80) : null;
  return { type, title };
}

export function assistantHasVisiblePart(parts: unknown) {
  if (!Array.isArray(parts)) return false;
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const record = part as { type?: unknown; text?: unknown };
    if ((record.type === "text" || record.type === "reasoning") && typeof record.text === "string" && record.text.trim()) return true;
    const type = typeof record.type === "string" ? record.type : "";
    if (type === "dynamic-tool" || type.startsWith("tool-")) return true;
  }
  return false;
}

/** A stream that failed or was aborted leaves tool parts mid-input; store them as the Stopped card the client showed. */
export function settleInterruptedParts(parts: unknown, interrupted: boolean) {
  if (!interrupted || !Array.isArray(parts)) return parts;
  return parts.map((part) => {
    if (!part || typeof part !== "object") return part;
    const record = part as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type : "";
    const tool = type === "dynamic-tool" || type.startsWith("tool-");
    if (!tool || record.state === "output-available" || record.state === "output-error") return part;
    return { ...record, state: "output-error", errorText: STOP_MARKERS.stopped };
  });
}
