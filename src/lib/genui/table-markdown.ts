import { Children, isValidElement, type CSSProperties, type ReactElement, type ReactNode } from "react";

export type MarkdownTableColumn = {
  readonly label: string;
  readonly node: ReactNode;
  readonly style?: CSSProperties;
  readonly align?: "left" | "center" | "right" | "justify" | "char";
};

export type MarkdownTableCell = {
  readonly text: string;
  readonly node: ReactNode;
  readonly style?: CSSProperties;
  readonly align?: "left" | "center" | "right" | "justify" | "char";
};

export type MarkdownTableData = {
  readonly columns: readonly MarkdownTableColumn[];
  readonly rows: readonly (readonly MarkdownTableCell[])[];
};

export function imageLinkLabel(props: { alt?: unknown; src?: unknown }): string {
  const alt = typeof props.alt === "string" ? props.alt.trim() : "";
  if (alt) return alt;
  return typeof props.src === "string" ? props.src : "";
}

export function extractCellText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractCellText).join("");
  if (isValidElement<{ children?: ReactNode; src?: unknown; alt?: unknown }>(node)) {
    if (node.type === "br") return "\n";
    if (node.props.children === undefined && ("src" in node.props || "alt" in node.props)) {
      return imageLinkLabel(node.props);
    }
    return extractCellText(node.props.children);
  }
  return "";
}

type CellElementProps = {
  children?: ReactNode;
  style?: CSSProperties;
  align?: "left" | "center" | "right" | "justify" | "char";
};

function childElements(node: ReactNode): ReactElement<CellElementProps>[] {
  const out: ReactElement<CellElementProps>[] = [];
  Children.forEach(node, (child) => {
    if (isValidElement<CellElementProps>(child)) out.push(child);
  });
  return out;
}

function tableSectionRows(section: ReactElement<CellElementProps> | undefined): ReactElement<CellElementProps>[] {
  if (!section) return [];
  return childElements(section.props.children).filter((child) => child.type === "tr");
}

function rowCells(row: ReactElement<CellElementProps>): ReactElement<CellElementProps>[] {
  return childElements(row.props.children).filter((child) => child.type === "th" || child.type === "td");
}

const EMPTY_CELL: MarkdownTableCell = { text: "", node: "" };

export function extractMarkdownTable(children: ReactNode): MarkdownTableData | null {
  const sections = childElements(children);
  const thead = sections.find((child) => child.type === "thead");
  const tbody = sections.find((child) => child.type === "tbody");
  const headerRow = tableSectionRows(thead)[0];
  if (!headerRow) return null;

  const headerCells = rowCells(headerRow);
  if (headerCells.length === 0) return null;

  const columns: MarkdownTableColumn[] = headerCells.map((cell) => ({
    label: extractCellText(cell.props.children).trim(),
    node: cell.props.children,
    style: cell.props.style,
    align: cell.props.align,
  }));

  const bodyRows = tableSectionRows(tbody);
  const rows: MarkdownTableCell[][] = bodyRows.map((row) => {
    const cells = rowCells(row);
    const out: MarkdownTableCell[] = [];
    for (let col = 0; col < columns.length; col += 1) {
      const cell = cells[col];
      if (!cell) {
        out.push(EMPTY_CELL);
      } else {
        out.push({
          text: extractCellText(cell.props.children),
          node: cell.props.children,
          style: cell.props.style,
          align: cell.props.align,
        });
      }
    }
    return out;
  });

  return { columns, rows };
}
