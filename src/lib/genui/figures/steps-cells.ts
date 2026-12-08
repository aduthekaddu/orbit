/** The text a Steps cell shows: a number as it is written, a string as it is. No zod, so a drawing can import it. */
export const cellText = (cell: number | string) => (typeof cell === "number" ? String(cell) : cell);
