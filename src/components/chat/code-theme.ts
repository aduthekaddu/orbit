import type { PrismTheme } from "prism-react-renderer";

/** Prism colors from the --syn-* tokens, shared by /tools schemas and the artifact Code tab: comments in italics. */
export const orbitCodeTheme: PrismTheme = {
  plain: { color: "var(--ink)", backgroundColor: "transparent" },
  styles: [
    { types: ["comment", "prolog", "doctype", "cdata"], style: { color: "var(--syn-comment)", fontStyle: "italic" } },
    { types: ["keyword", "boolean", "important", "atrule", "null"], style: { color: "var(--syn-keyword)" } },
    {
      types: ["string", "char", "attr-value", "template-string", "triple-quoted-string"],
      style: { color: "var(--syn-string)" },
    },
    { types: ["number", "constant", "symbol"], style: { color: "var(--syn-number)" } },
    { types: ["function", "function-variable", "method"], style: { color: "var(--syn-function)" } },
    { types: ["builtin", "class-name"], style: { color: "var(--syn-function)" } },
    { types: ["property", "property-access"], style: { color: "var(--syn-function)" } },
    { types: ["operator", "entity", "url"], style: { color: "var(--ink-2)" } },
    { types: ["tag"], style: { color: "var(--syn-function)" } },
    { types: ["attr-name", "selector"], style: { color: "var(--syn-function)" } },
    { types: ["punctuation"], style: { color: "var(--ink-2)" } },
    { types: ["decorator", "interpolation-punctuation", "format-spec"], style: { color: "var(--syn-function)" } },
  ],
};

/** The thread's code blocks (stage 27): the same colors, comments upright as in the prototype. */
export const threadCodeTheme: PrismTheme = {
  ...orbitCodeTheme,
  styles: orbitCodeTheme.styles.map((entry) => {
    if (!entry.types.includes("comment")) return entry;
    const { fontStyle: _fontStyle, ...style } = entry.style;
    return { ...entry, style };
  }),
};
