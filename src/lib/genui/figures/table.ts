import { z } from "zod";

const shown = () => z.union([z.string(), z.number()]);

/** Table, one of the original eight, kept and restyled. Its props are today's. */
export const tableProps = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(shown())),
});
