import type { Loaded } from "@/lib/request-json";

// "empty" means Command.Empty may show "No results". A pending or failed search must not.
export function paletteSearchNotice(status: Loaded<unknown>["status"]): "empty" | "failed" | "none" {
  if (status === "failed") return "failed";
  if (status === "idle" || status === "done") return "empty";
  return "none";
}

/**
 * Whether an Enter typed in the plain field, while the list's code downloaded, picks the top row now. It waits for the
 * results of the typed query, so a row that only message search finds can be picked, and it never acts in a palette
 * that has closed.
 */
export function enterReady({ queued, open, query, search }: { queued: boolean; open: boolean; query: string; search: Loaded<unknown>["status"] }): boolean {
  return queued && open && (query.trim() === "" || search === "done" || search === "failed");
}
