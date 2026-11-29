// The [qa:share-mix] and [qa:mcp-share] fixture that the mock provider streams and the share scenario checks.
// Only fields a share must leave out carry a PRIVATE marker, so any public response that holds one leaked it.
export const SHARE_PRIVATE = {
  reasoning: "qzshare-reasoning-5821",
  mcpEcho: "qzshare-mcp-echo-7340",
  fileName: "qzshare-file-name-1957.txt",
  fileBody: "qzshare-file-body-2604 synthetic packing notes",
  serverLabel: "qzshare-server-4410",
};

export const SHARE_ARTIFACT_TITLE = "Share demo";
export const SHARE_WIDGET = { title: "Share widget", button: "Show note", note: "Note from the shared widget." };
// A host that never resolves, so any request for it shows that a Markdown image started a fetch.
export const SHARE_IMAGE_URL = "https://images.example.invalid/share-diagram.png";

export const shareWidgetSpec = {
  root: "card",
  elements: {
    card: { type: "Card", props: { title: SHARE_WIDGET.title, description: "Readers can press the button." }, children: ["metric", "button"] },
    metric: { type: "Metric", props: { label: "Readers", value: 3 }, children: [] },
    button: { type: "Button", props: { label: SHARE_WIDGET.button, action: "note", note: SHARE_WIDGET.note }, children: [] },
  },
};

// Each reply gets the next revision, so a regenerated reply differs from the one already published.
export function shareMixReply(revision) {
  return `Here is the share demo, revision ${revision}.

![Share diagram](${SHARE_IMAGE_URL})

\`\`\`html
<title>${SHARE_ARTIFACT_TITLE}</title>
<h1>${SHARE_ARTIFACT_TITLE}</h1>
<p>Revision ${revision}</p>
<button type="button" onclick="document.getElementById('state').textContent = 'Pressed'">Press me</button>
<p id="state">Not pressed</p>
\`\`\``;
}
