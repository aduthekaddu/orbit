"use client";

/** A number in tabular figures whose commas, periods and colons stay narrow (proto/core/js/chart.js setNum). */
export function Num({ text, svg = false }: { text: string; svg?: boolean }) {
  const parts = text.split(/([,.:])/).filter(Boolean);
  return <>{parts.map((part, index) => (/^[,.:]$/.test(part) ? (svg ? <tspan key={index} className="pc">{part}</tspan> : <span key={index} className="pc">{part}</span>) : part))}</>;
}
