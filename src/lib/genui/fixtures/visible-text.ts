/**
 * The text a reader sees in server-rendered markup: no tags, no visually hidden words, spaces collapsed. The legacy
 * fixtures record their `text` and `share.text` with this function, run on the code from before figures, so a test
 * compares like with like. A code block's Copy action is new in the figure look, so it is left out.
 */
export function visibleText(html: string) {
  return html
    .replace(/<button[^>]*>Copy<\/button>/g, "")
    .replace(/<span class="sr-only"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
