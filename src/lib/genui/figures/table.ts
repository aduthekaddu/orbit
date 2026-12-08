import { z } from "zod";
import { MAX_CELL } from "./common";

/**
 * Table, one of the original eight, kept and advertised. Its props are today's, so a stored table parses as it did;
 * a number cell is finite and at most 1e12 either side, like every number a figure draws.
 */
const shown = () => z.union([z.string(), z.number().min(-MAX_CELL).max(MAX_CELL)]);

export const tableProps = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(shown())),
});
