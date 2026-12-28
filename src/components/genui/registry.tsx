"use client";

import { defineRegistry, useStateStore } from "@json-render/react";
import { CheckIcon } from "@phosphor-icons/react";
import { createContext, useContext, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { catalog } from "@/lib/genui/catalog";
import { NOTE_PATH } from "@/lib/genui/note";
import { cn } from "@/lib/utils";
import { formatValue, numericColumns, TABLE_ROW_CAP, type Cell } from "@/lib/genui/format";
import { EditableField, fieldText } from "./editable-field";
import { Figure, FigureHost } from "./figure-frame";
import { CalloutView } from "./figures/callout";
import { DataTable } from "./figures/data-table";
import { MetricView } from "./figures/metric";

/** True when a callout in the view shows the button's note, so the button leaves it to the callout. */
export const CalloutShowsNote = createContext(false);

// The original eight keep their props and draw in the figure style (docs/slices/25.md, "Mapping that keeps the old
// eight rendering"): no card surface, rules for a table, a 2 px rule for a callout, text that edits in place. The figures draw in
// their own frame, from code each loads on first use.
export const { registry } = defineRegistry(catalog, {
  components: {
    Card: ({ props, children }) => (
      <section data-genui-card className="min-w-0 in-data-genui-card:border-t in-data-genui-card:border-line in-data-genui-card:pt-5">
        <h3 className="fig-title">{props.title}</h3>
        {props.description ? <p data-card-description className="mt-1 text-meta break-words text-tertiary">{props.description}</p> : null}
        {children ? <div className="mt-5 flex min-w-0 flex-col gap-5">{children}</div> : null}
      </section>
    ),
    Metric: ({ props }) => <MetricView {...props} />,
    KeyValue: ({ props }) => (
      <dl data-keyvalue className="grid min-w-0 grid-cols-[fit-content(40%)_minmax(0,1fr)] text-prose">
        {props.items.map((item, index) => (
          <div className="contents" key={`${item.label}-${index}`}>
            <dt className="py-2 pr-6 break-words text-muted-foreground shadow-[inset_0_-1px_0_var(--line)]">{item.label}</dt>
            <dd className="min-w-0 py-2 break-words text-foreground tabular-nums shadow-[inset_0_-1px_0_var(--line)]">{formatValue(item.value)}</dd>
          </div>
        ))}
      </dl>
    ),
    Table: ({ props }) => <TableView columns={props.columns} rows={props.rows} />,
    List: ({ props }) => (
      <ul className="list-disc space-y-1.5 pl-5 text-prose break-words marker:text-tertiary">
        {props.items.map((item, index) => (
          <li key={`${item}-${index}`}>{formatValue(item)}</li>
        ))}
      </ul>
    ),
    Text: ({ props }) => <TextView {...props} />,
    Callout: ({ props }) => <CalloutView {...props} />,
    Button: ({ props }) => <ButtonView {...props} />,
    Chart: ({ props }) => <Figure type="Chart" props={props} />,
    Parts: ({ props }) => <Figure type="Parts" props={props} />,
    StateMachine: ({ props }) => <Figure type="StateMachine" props={props} />,
    Flow: ({ props }) => <Figure type="Flow" props={props} />,
    Steps: ({ props }) => <Figure type="Steps" props={props} />,
    Sequence: ({ props }) => <Figure type="Sequence" props={props} />,
    Quiz: ({ props }) => <Figure type="Quiz" props={props} />,
    Flashcards: ({ props }) => <Figure type="Flashcards" props={props} />,
    Compare: ({ props }) => <Figure type="Compare" props={props} />,
    Timeline: ({ props }) => <Figure type="Timeline" props={props} />,
    Plot: ({ props }) => <Figure type="Plot" props={props} />,
  },
});

function TableView({ columns, rows }: { columns: string[]; rows: Cell[][] }) {
  const { shared } = useContext(FigureHost);
  const numeric = numericColumns(rows);
  return <DataTable columns={columns.map((label, index) => ({ label, numeric: numeric[index] ?? false }))} rows={rows} cap={TABLE_ROW_CAP} shared={shared} />;
}

// A dashed border at rest, solid on hover, the accent on focus. The mark on focus is the border, so the outline is off.
const CODE_BODY = "w-max min-w-full px-4 pb-3 font-mono text-code";
// Forced colors map both borders to one system color, so focus keeps a system-colored outline that hover lacks.
const FORCED_FOCUS = "forced-colors:focus:outline-2 forced-colors:focus:outline-solid forced-colors:focus:outline-[Highlight] forced-colors:focus:-outline-offset-2";
const FIELD = "border border-dashed border-line-strong transition-colors duration-150 ease-out hover:border-solid";

/**
 * Text or code that the reader can change in place. The edit lives in the page only: it is not sent to the model or
 * saved, and a reload shows the reply as written. `plaintext-only` takes a paste as text, and the content is a React
 * text child, so nothing typed is read as markup. Source changes reach the field only while it is untouched (`EditableField`).
 */
function TextView({ label, content, format }: { label?: string | null; content: string; format?: "plain" | "code" | null }) {
  const code = format === "code";
  const field = useRef<HTMLElement | null>(null);
  const [copied, setCopied] = useState(false);
  // A shared copy (the share page and its preview) is read-only: the reader sees the text, with no field to change.
  const { shared } = useContext(FigureHost);
  const name = label || (code ? "Generated code" : "Generated text");
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {label ? <p className="text-meta text-muted-foreground">{label}</p> : null}
      {code ? (
        <div data-text-field={shared ? undefined : ""} className={cn("relative min-w-0 rounded-lg bg-sunken", shared ? undefined : cn("has-[[role=textbox]:focus]:border-solid has-[[role=textbox]:focus]:border-brand", FIELD))}>
          <div className="flex h-9 items-center justify-end px-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="pointer-coarse:h-10"
              onClick={() => navigator.clipboard.writeText(field.current ? fieldText(field.current) : content).then(() => setCopied(true), () => setCopied(false))}
              onBlur={() => setCopied(false)}
            >
              {copied ? <><CheckIcon weight="bold" aria-hidden className="size-3.5" />Copied</> : "Copy"}
            </Button>
          </div>
          <ScrollFade axis="x" fade="var(--bg-sunken)">
            {shared ? <pre className={CODE_BODY}>{content}</pre> : <EditableField as="pre" content={content} label={name} fieldRef={field} spellCheck={false} className={`${CODE_BODY} outline-none ${FORCED_FOCUS}`} />}
          </ScrollFade>
        </div>
      ) : (
        shared ? (
          <p className="text-prose whitespace-pre-wrap break-words">{content}</p>
        ) : (
          <EditableField as="div" content={content} label={name} fieldRef={field} spellCheck fieldProps={{ "data-text-field": "" }} className={cn("rounded-md px-2.5 py-1.5 text-prose whitespace-pre-wrap break-words outline-none focus:border-solid focus:border-brand", FORCED_FOCUS, FIELD)} />
        )
      )}
    </div>
  );
}

function ButtonView({ label, note }: { label: string; action: "note"; note: string }) {
  const { set } = useStateStore();
  const calloutShows = useContext(CalloutShowsNote);
  const [shown, setShown] = useState("");
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="secondary"
        className="pointer-coarse:min-h-touch"
        onClick={() => {
          setShown(note);
          // Callouts may watch the note path, so the click also updates the shared value.
          set(NOTE_PATH, note);
        }}
      >
        {label}
      </Button>
      {!calloutShows && shown.trim() ? <p className="text-meta text-muted-foreground">{shown}</p> : null}
    </div>
  );
}
