/** Copy image: a figure's drawing as an SVG document, then a PNG on the clipboard. Scaffold: writes nothing. */
export type SvgNode = { tag: string; attrs: Record<string, string>; text?: string; children: SvgNode[] };

export function svgMarkup(_root: SvgNode): string {
  return "";
}
