"use client";

import { CheckIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { formatValue } from "@/lib/genui/format";
import { cn } from "@/lib/utils";
import { FigureFrame } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { tokenMs } from "./diagram-draw";
import type { DrawingProps } from "./index";

// Compare (proto/figures/js/compare.js): options as columns and criteria as rows, rules only. The recommended column
// takes a quiet 12% fill of the first hue, and a line above the table says "Best for you" and why. In each row the
// winning cell has a check and bold text. Under 560 px the options scroll sideways past a held criterion column, one
// option per stop.

type Option = { id: string; name: string };
type Criterion = { label: string; values: (string | number)[]; best?: string | null };
type CompareProps = { title?: string | null; options: Option[]; criteria: Criterion[]; verdict?: { option: string; reason: string } | null; caption?: string | null };

/** Which sides of a scroller have more to show, so each edge fades only while it can still scroll. */
function useEdges(ref: React.RefObject<HTMLElement | null>) {
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => setEdges((before) => {
      const next = { start: node.scrollLeft > 1, end: node.scrollLeft + node.clientWidth < node.scrollWidth - 1 };
      return before.start === next.start && before.end === next.end ? before : next;
    });
    update();
    node.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => {
      node.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [ref]);
  return edges;
}

export function CompareDrawing({ props }: DrawingProps) {
  const spec = props as unknown as CompareProps;
  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const edges = useEdges(scrollRef);
  const recommended = spec.verdict ? spec.options.findIndex((option) => option.id === spec.verdict?.option) : -1;
  const title = spec.title ?? null;

  // The draw-in: each option's column fades in, one after another, then the checks; the verdict rises in. Once.
  const [shown, setShown] = useState(false);
  useMotionStop(figureRef);
  useEffect(() => {
    const body = bodyRef.current;
    if (!client || shown || !entered || !body) return;
    setShown(true);
    if (prefersReducedMotion()) return;
    const d4 = tokenMs("--dur-4", 220);
    const d3 = tokenMs("--dur-3", 160);
    spec.options.forEach((_, i) => body.querySelectorAll(`tr > :nth-child(${i + 2})`).forEach((cell) => cell.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, delay: 40 + i * 40, fill: "backwards" })));
    body.querySelectorAll("[data-win-mark]").forEach((mark, k) => mark.animate([{ opacity: 0, transform: "scale(0.6)" }, { opacity: 1, transform: "none" }], { duration: d3, delay: 260 + k * 20, fill: "backwards" }));
    body.querySelector("[data-compare-verdict]")?.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: d4, fill: "backwards" });
  }, [client, entered, shown, spec.options]);

  const pre = client && !shown && !prefersReducedMotion();
  return (
    <FigureFrame type="Compare" state="ready" title={title} caption={spec.caption ?? null} figureRef={figureRef}>
      <div ref={bodyRef} className={cn("cmp-body", pre && "cmp-pre")}>
        {spec.verdict && recommended >= 0 ? (
          <p data-compare-verdict className="cmp-verdict">
            <span data-compare-tag className="cmp-tag"><CheckIcon weight="bold" aria-hidden className="size-3" /><span>Best for you</span></span>
            <strong>{`${spec.options[recommended].name}.`}</strong>{` ${spec.verdict.reason}`}
          </p>
        ) : null}
        <div className="cmp-wrap">
          <div ref={scrollRef} data-compare-scroll role="region" tabIndex={0} aria-label={`${title ?? "Comparison"} table`} className="cmp-scroll">
            <table data-compare-table className="cmp-table">
              <colgroup>
                <col className="cmp-c0" />
                {spec.options.map((option, i) => <col key={option.id} className={i === recommended ? "rec" : undefined} />)}
              </colgroup>
              <thead>
                <tr>
                  <th aria-label="Criterion" />
                  {spec.options.map((option, i) => (
                    <th key={option.id} scope="col" data-rec={i === recommended ? "" : undefined} className={i === recommended ? "rec" : undefined}>
                      <span data-compare-option className="cmp-name">{option.name}</span>
                      {i === recommended ? <span className="sr-only">, best for you</span> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {spec.criteria.map((criterion, row) => (
                  <tr key={row}>
                    <th scope="row">{criterion.label}</th>
                    {spec.options.map((option, i) => {
                      const win = criterion.best === option.id;
                      const value = criterion.values[i];
                      return (
                        <td key={option.id} data-mark data-rec={i === recommended ? "" : undefined} data-win={win ? "" : undefined} className={cn(i === recommended && "rec", win && "win")}>
                          <span className="cmp-cell">
                            {win ? <><CheckIcon data-win-mark weight="bold" aria-hidden className="size-3" /><span className="sr-only">Best: </span></> : null}
                            <span>{value === undefined ? "" : typeof value === "number" ? formatValue(value) : value}</span>
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <span aria-hidden className={cn("cmp-fade cmp-fade-start", edges.start && "on")} />
          <span aria-hidden className={cn("cmp-fade cmp-fade-end", edges.end && "on")} />
        </div>
      </div>
    </FigureFrame>
  );
}
