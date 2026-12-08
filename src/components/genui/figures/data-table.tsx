"use client";

/** The figures' table: Table's own look, and the Data view of every figure. Scaffold: draws nothing. */
export type DataColumn = { label: string; numeric: boolean };

export function DataTable(_props: { columns: DataColumn[]; rows: (string | number)[][]; caption?: string | null }) {
  return null;
}
