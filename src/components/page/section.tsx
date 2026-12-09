import type { Ref } from "react";
import { cn } from "@/lib/utils";

type SectionProps = {
  id?: string;
  /** The heading's text. A section with no heading, such as the first of Memory, has none. */
  heading?: string;
  headingId?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  headingTabIndex?: number;
  /** The one control a heading may carry, on its right. */
  action?: React.ReactNode;
  as?: "section" | "form";
  onSubmit?: React.FormEventHandler<HTMLFormElement>;
  busy?: boolean;
  className?: string;
  children: React.ReactNode;
};

/** A section of a page: a 15/20 heading, then its rows (proto/core/css/settings.css .set-section, .set-heading). */
export function Section({ id, heading, headingId, headingRef, headingTabIndex, action, as: Tag = "section", onSubmit, busy, className, children }: SectionProps) {
  const labelled = heading !== undefined && headingId !== undefined;
  const title = heading === undefined ? null : (
    <h2 ref={headingRef} id={headingId} tabIndex={headingTabIndex} data-set-heading className="rounded-sm pb-2.5 text-dialog font-title text-foreground">
      {heading}
    </h2>
  );
  return (
    <Tag id={id} data-set-section aria-labelledby={labelled ? headingId : undefined} aria-busy={busy || undefined} onSubmit={onSubmit} className={cn("min-w-0", className)}>
      {title && action ? (
        <div data-set-head>
          {title}
          <div data-set-action>{action}</div>
        </div>
      ) : (
        title
      )}
      {children}
    </Tag>
  );
}
