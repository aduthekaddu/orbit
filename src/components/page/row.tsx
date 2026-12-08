import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/** How the control sits: beside the label at its own size (default), a text field up to 20rem, or a segmented control. */
export type RowLayout = "inline" | "wide" | "segmented";

type ShellProps = Omit<React.HTMLAttributes<HTMLElement>, "children"> & {
  as?: "div" | "li";
  /** The row has a note under its label, which takes 10px above and below instead of 8. */
  note?: boolean;
  layout?: RowLayout;
  /** A test is running: the row is aria-busy, so its status dot goes neutral and breathes. */
  busy?: boolean;
  /** A row of a list: it takes a hover fill on a fine pointer. */
  hover?: boolean;
  children: React.ReactNode;
};

/**
 * A row of a page (proto/core/css/settings.css .set-row): a hairline above, the label on the left and the control on
 * the right. A control that cannot fit beside its label drops under it. A label with a note shrinks and wraps first,
 * and a one-word label never shrinks. The rules are in `globals.css`.
 */
export function RowShell({ as: Tag = "div", note, layout = "inline", busy, hover, className, children, ...props }: ShellProps) {
  return (
    <Tag
      data-set-row
      data-note={note ? "" : undefined}
      data-wide={layout === "wide" ? "" : undefined}
      data-seg={layout === "segmented" ? "" : undefined}
      data-hover={hover ? "" : undefined}
      aria-busy={busy || undefined}
      className={className}
      {...props}
    >
      {children}
    </Tag>
  );
}

const label = "text-sm font-ui text-foreground";

/** The left side of a list row, which is not the label of a control: a title and an optional note under it. */
export function RowText({ title, note, className }: { title: React.ReactNode; note?: React.ReactNode; className?: string }) {
  return (
    <div data-set-text className={className}>
      <span data-set-label className={cn(label, "min-w-0 wrap-anywhere")}>
        {title}
      </span>
      {note ? <div data-set-note className="wrap-anywhere">{note}</div> : null}
    </div>
  );
}

/** The controls at the right of a row. */
export function RowControls({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div data-set-ctl className={className} {...props} />;
}

/** A row that labels one control. `labelledControl={false}` leaves the label to the control's own `aria-labelledby`. */
export function Row({
  id,
  label: text,
  note,
  labelledControl = true,
  layout,
  busy,
  className,
  children,
}: {
  id: string;
  label: string;
  note?: React.ReactNode;
  labelledControl?: boolean;
  layout?: RowLayout;
  busy?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const labelProps = { id: `${id}-label`, htmlFor: labelledControl ? id : undefined, "data-set-label": "" };
  return (
    <RowShell note={note !== undefined} layout={layout} busy={busy} className={className}>
      {note !== undefined ? (
        <div data-set-text>
          <Label {...labelProps}>{text}</Label>
          <div data-set-note className="wrap-anywhere">{note}</div>
        </div>
      ) : (
        <Label {...labelProps}>{text}</Label>
      )}
      <RowControls>{children}</RowControls>
    </RowShell>
  );
}

/** The last row of a section that has a form: the save status and the buttons, at the right. */
export function ActionsRow({ children }: { children: React.ReactNode }) {
  return (
    <RowShell data-section-actions="" className="justify-end gap-x-3">
      {children}
    </RowShell>
  );
}
