import { z } from "zod";
import { MAX_CELL } from "./common";

/**
 * Table, one of the original eight, kept and advertised. A model's table holds numbers of at most 1e12 either side, like
 * every number a figure draws. A stored table is read with the props the code before figures stored it with, so a
 * finite number of any size it holds still draws.
 */
export const tableProps = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.union([z.string(), z.number().min(-MAX_CELL).max(MAX_CELL)]))),
});

export const storedTableProps = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.union([z.string(), z.number()]))),
});
