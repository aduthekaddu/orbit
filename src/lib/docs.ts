import { readEnv } from "./env";

const UPSTREAM_DOCS = "https://github.com/aduthekaddu/orbit/blob/main/";

/** A page of Orbit's documentation: under ORBIT_DOCS_URL, so a fork can link its own copy, else upstream main. */
export function docsUrl(page: string): string {
  const base = readEnv("ORBIT_DOCS_URL") ?? UPSTREAM_DOCS;
  const root = base.endsWith("/") ? base : `${base}/`;
  if (!URL.canParse(root) || !["http:", "https:"].includes(new URL(root).protocol)) throw new Error("ORBIT_DOCS_URL must be an http or https URL.");
  return new URL(page, root).toString();
}
