import type { ComponentProps, ReactNode } from "react";
import type { ArtifactKind } from "@/lib/artifacts/detect";
import { ARTIFACT_KIND_LABEL } from "@/lib/artifacts/title";
import { cn } from "@/lib/utils";

/**
 * The rule under a panel row. The prototype draws its rules as an inset shadow (settings.css .set-row), so a row's own
 * height holds its rule and the rows add up to the plan's 52, 36 and 44.
 */
export const ROW_RULE = "shadow-[inset_0_-1px_0_var(--line)]";

/**
 * On touch a control keeps a 44 by 44 hit area, drawn by the base layer's ::after. Icon buttons 2px apart would share
 * pixels and the later one would take a tap meant for the first, so on a coarse pointer an icon button is 44 square.
 */
export const TOUCH_ICON = "pointer-coarse:size-11";

/** The color a scroller in the panel fades into: the sheet's surface, else the page. */
export const PANEL_FADE = "var(--panel-fade, var(--bg-page))";

/** The panel's header bar (proto/core/css/header.css .header): 52 high with 0 12 0 16 of padding, 48 and 4 on a phone. */
export function PanelBar({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex h-13 shrink-0 items-center gap-0.5 pr-3 pl-4 max-[720px]:h-12 max-[720px]:px-1", ROW_RULE, className)} {...props} />;
}

/** `HTML`, or `HTML · v2` once the lineage has several versions. */
export function KindLine({ kind, version }: { kind: ArtifactKind; version?: number }) {
  return (
    <>
      {ARTIFACT_KIND_LABEL[kind]}
      {version === undefined ? null : <> · <span className="tabular-nums">{`v${version}`}</span></>}
    </>
  );
}

/** The title over a line of secondary text, the way the chat header holds title over model (.hd-title, .hd-model). */
export function PanelTitle({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col max-[720px]:px-1">
      <h2 className="truncate text-title font-title text-foreground">{title}</h2>
      {children ? <p className="truncate text-meta text-tertiary">{children}</p> : null}
    </div>
  );
}

/** A failure: the settings status word with a 6px error dot (settings.css .status), and an action beside it. */
export function ErrorLine({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div role="alert" className={cn("flex shrink-0 items-center gap-3 px-4 py-2 text-sm", className)}>
      <span className="flex min-w-0 flex-1 items-center gap-2 text-destructive before:size-1.5 before:shrink-0 before:rounded-full before:bg-destructive before:content-['']">{children}</span>
      {action}
    </div>
  );
}
