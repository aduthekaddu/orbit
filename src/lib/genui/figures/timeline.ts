import { z } from "zod";
import { readTimelineDate, type TimelineDate } from "../timeline-dates";
import { caption, type FigureDef, id, label, listed, optional, pick, quoted } from "./common";

// Timeline: dated events along an axis (proto/figures/shapes.md 10, js/timeline.js), with the plan's corrections: a
// month is 01 to 12 and a day exists in its month, the range runs forward, and a year is the whole year, so a range
// that ends with 1972 holds 19 December 1972.

const rangeForm = 'A timeline needs a range of two dates, such as ["1961", "1973"].';
const eventCount = "A timeline needs 1 to 40 events.";
/** The longest date: a minus sign and YYYY-MM-DD. */
const date = () => z.string().max(11);

export const timelineProps = z.object({
  title: optional(label()),
  range: z.array(date(), { error: rangeForm }).length(2, { error: rangeForm }),
  kinds: optional(z.array(z.object({ id: id(), label: label() })).max(3, { error: "A timeline takes at most 3 kinds." })),
  events: z.array(z.object({
    date: date(),
    title: label(60),
    kind: optional(id()),
    detail: optional(z.string().min(1).max(200)),
  })).min(1, { error: eventCount }).max(40, { error: eventCount }),
  caption: caption(),
});

type TimelineProps = z.infer<typeof timelineProps>;

function check(props: TimelineProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const kinds = new Set<string>();
  for (const [n, kind] of (props.kinds ?? []).entries()) {
    if (kinds.has(kind.id)) fail(`Two kinds share the id ${quoted(kind.id)}.`, ["kinds", n, "id"]);
    kinds.add(kind.id);
  }
  const ends = props.range.map((text) => readTimelineDate(text));
  let range: [TimelineDate, TimelineDate] | null = null;
  if (ends.length === 2 && ends[0].ok && ends[1].ok) {
    if (ends[0].date.start < ends[1].date.end) range = [ends[0].date, ends[1].date];
    else fail("The range runs from its first date to its second, so the first comes first.", ["range"]);
  } else fail(rangeForm, ["range"]);
  for (const [n, event] of props.events.entries()) {
    const read = readTimelineDate(event.date);
    if (!read.ok) {
      fail(read.reason === "form" ? `Event ${n + 1} has a date ${quoted(event.date)} that is not YYYY, YYYY-MM or YYYY-MM-DD.` : `Event ${n + 1} has a date ${quoted(event.date)} that is not a real date.`, ["events", n, "date"]);
    } else if (range && (read.date.start < range[0].start || read.date.end > range[1].end)) {
      fail(`Event ${n + 1} (${event.date}) falls outside the range ${props.range[0]} to ${props.range[1]}.`, ["events", n, "date"]);
    }
    if (event.kind != null && !kinds.has(event.kind)) {
      fail(kinds.size ? `Event ${n + 1} has kind ${quoted(event.kind)}; the kinds are ${listed(kinds)}.` : `Event ${n + 1} has kind ${quoted(event.kind)}, but the timeline has no kinds.`, ["events", n, "kind"]);
    }
  }
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "caption", "v"]);
  if (Array.isArray(props.range)) out.range = props.range.map(String);
  if (Array.isArray(props.kinds)) out.kinds = props.kinds.map((kind: Record<string, unknown>) => pick(kind, ["id", "label"]));
  else if (props.kinds === null) out.kinds = null;
  if (Array.isArray(props.events)) out.events = props.events.map((event: Record<string, unknown>) => pick(event, ["date", "title", "kind", "detail"]));
  return out;
}

export const timeline: FigureDef = {
  objects: [timelineProps],
  schema: timelineProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "timeline",
  artifactNouns: ["timeline"],
  decision: "Use Timeline for up to 40 events dated YYYY, YYYY-MM or YYYY-MM-DD inside range.",
  examples: [
    { root: "t", elements: { t: { type: "Timeline", props: { range: ["1961", "1972"], events: [{ date: "1969-07-20", title: "First Moon landing" }] }, children: [] } } },
  ],
  actions: () => ["list", "copy-image"],
  PUBLIC_FIELDS: ["title", "range", "kinds", "events", "caption"],
  publicProps,
};
