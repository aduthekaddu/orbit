"use client";

import { useRef, type CSSProperties, type KeyboardEvent } from "react";

/**
 * The panel's views as the segmented control (proto/core/css/base.css .seg), with `role="tab"` where the primitive's
 * radios would be. It takes the primitive's look and motion by its `data-slot`s, which globals.css styles: the checked
 * tab's cell is the thumb, placed by --col and --row from the checked index, with the ink bar under its label. Arrow
 * keys, Home and End check and focus the next tab, and the thumb jumps with no animation while a key is the input.
 */
export function PanelTabs<T extends string>({ label, values, labels, value, onChange }: {
  label: string;
  values: readonly T[];
  labels: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  const refs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const index = values.indexOf(value);
  const place = { "--cols": values.length, "--rows": 1, "--col": index, "--row": 0 } as CSSProperties;

  function keyDown(event: KeyboardEvent<HTMLButtonElement>, at: T) {
    const from = values.indexOf(at);
    let next: T;
    switch (event.key) {
      case "ArrowLeft": next = values[(from - 1 + values.length) % values.length]; break;
      case "ArrowRight": next = values[(from + 1) % values.length]; break;
      case "Home": next = values[0]; break;
      case "End": next = values[values.length - 1]; break;
      default: return;
    }
    event.preventDefault();
    onChange(next);
    refs.current[next]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      data-slot="toggle-group"
      style={place}
      className="relative isolate inline-grid w-fit auto-cols-[minmax(0,1fr)] grid-flow-col rounded-md bg-(--seg-track) p-0.5"
    >
      <span aria-hidden data-slot="toggle-group-thumb" />
      {values.map((tab) => (
        <button
          key={tab}
          ref={(node) => { refs.current[tab] = node; }}
          type="button"
          role="tab"
          data-slot="toggle-group-item"
          data-state={value === tab ? "on" : "off"}
          tabIndex={value === tab ? 0 : -1}
          aria-selected={value === tab}
          aria-controls={`artifact-${tab}`}
          id={`artifact-tab-${tab}`}
          onClick={() => onChange(tab)}
          onKeyDown={(event) => keyDown(event, tab)}
        >
          {labels[tab]}
        </button>
      ))}
    </div>
  );
}
