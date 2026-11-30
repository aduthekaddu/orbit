import { formatSpecIssues, validateSpec, type Spec } from "@json-render/core";
import type { z } from "zod";
import { STOP_MARKERS } from "../tools/run-status";
import { catalog } from "./catalog";

export type RenderOutcome = { ok: true; spec: Spec } | { ok: false; error: string; raw: unknown };

/** The state value a Button writes its note to. A Callout whose `statePath` is this path shows that note. */
export const NOTE_PATH = "/note";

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

function tightenProps(spec: Spec): { ok: true; spec: Spec } | { ok: false; error: string } {
  const elements: Spec["elements"] = {};
  const lines: string[] = [];
  for (const [key, element] of Object.entries(spec.elements)) {
    const component = catalog.data.components[element.type as keyof typeof catalog.data.components];
    if (!component) {
      lines.push(`${key}.type: unknown component ${element.type}`);
      continue;
    }
    const parsed = component.props.safeParse(element.props);
    if (!parsed.success) {
      lines.push(...issueText(parsed.error, ["elements", key, "props"]));
      continue;
    }
    if (element.type === "Table") {
      lines.push(...tableWidthIssues(key, parsed.data as { columns: string[]; rows: (string | number)[][] }));
    }
    elements[key] = { ...element, props: parsed.data };
  }
  if (lines.length > 0) return { ok: false, error: lines.slice(0, 8).join("\n") };
  return { ok: true, spec: { ...spec, elements } };
}

/**
 * The first element whose children lead back to one of its own ancestors, as a line for the error, or null. A child
 * two parents share is not a loop, so the walk keeps the path from the root, not every key it has seen. Whatever
 * checks a spec after this one may walk its children without looking for a loop.
 */
function childrenLoop(spec: Spec): string | null {
  const path: string[] = [];
  const open = new Set<string>();
  const done = new Set<string>();
  const walk = (key: string): string | null => {
    if (done.has(key)) return null;
    if (open.has(key)) return `elements.${path[path.length - 1]}.children: ${key} is an ancestor of its own child (${[...path.slice(path.indexOf(key)), key].join(" > ")})`;
    path.push(key);
    open.add(key);
    for (const child of spec.elements[key].children ?? []) {
      const loop = walk(child);
      if (loop) return loop;
    }
    path.pop();
    open.delete(key);
    done.add(key);
    return null;
  };
  return walk(spec.root);
}

export function parseRenderSpec(input: unknown): RenderOutcome {
  try {
    const parsed = catalog.zodSchema().safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: issueText(parsed.error, []).join("\n"), raw: input };
    }
    const tightened = tightenProps(parsed.data);
    if (!tightened.ok) return { ok: false, error: tightened.error, raw: input };
    const tree = validateSpec(tightened.spec);
    if (!tree.valid) {
      return { ok: false, error: formatSpecIssues(tree.issues), raw: input };
    }
    const loop = childrenLoop(tightened.spec);
    if (loop) return { ok: false, error: loop, raw: input };
    return { ok: true, spec: tightened.spec };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The spec could not be checked";
    return { ok: false, error: message, raw: input };
  }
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
