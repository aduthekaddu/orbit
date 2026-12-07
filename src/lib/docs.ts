import { readEnv } from "./env";

const UPSTREAM_DOCS = "https://github.com/aduthekaddu/orbit/blob/main/";

let parsed: { raw: string | undefined; base: string } | null = null;

// A value Orbit cannot use, or one that would put a credential in a link a browser gets, falls back to upstream.
function docsBase(): string {
  const raw = readEnv("ORBIT_DOCS_URL");
  if (parsed && parsed.raw === raw) return parsed.base;
  let base = UPSTREAM_DOCS;
  if (raw !== undefined) {
    const url = URL.canParse(raw) ? new URL(raw) : null;
    // Only the origin and the path make the base, so a query or a hash cannot swallow the page's own path.
    if (url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password) base = `${url.origin}${url.pathname.replace(/\/*$/, "/")}`;
    else console.warn("ORBIT_DOCS_URL must be an http or https URL with no username or password. Using the upstream documentation.");
  }
  parsed = { raw, base };
  return base;
}

/** A page of Orbit's documentation: under ORBIT_DOCS_URL, so a fork can link its own copy, else upstream main. */
export function docsUrl(page: string): string {
  return new URL(page, docsBase()).toString();
}
