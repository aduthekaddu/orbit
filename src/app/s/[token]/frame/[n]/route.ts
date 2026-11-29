import { artifactKey } from "@/lib/artifacts/detect";
import { ARTIFACT_CSP, artifactDocument, artifactSource } from "@/lib/artifacts/document";
import { extractArtifactBlocks } from "@/lib/artifacts/extract";
import { LIMITS, r } from "@/lib/route-schema";
import { PUBLIC_SHARE_HEADERS, SHARE_TOKEN_LENGTH, isShareToken } from "@/lib/share/public-http";
import { shareByToken } from "@/lib/share/store";

const paramsSchema = r.object({
  token: r.text(SHARE_TOKEN_LENGTH).refine(isShareToken),
  n: r.text(LIMITS.shareFrameIndex).regex(/^(?:0|[1-9][0-9]*)$/).refine((value) => Number.isSafeInteger(Number(value)) && String(Number(value)) === value),
});

const frameHeaders = {
  ...PUBLIC_SHARE_HEADERS,
  "Content-Security-Policy": `${ARTIFACT_CSP}; sandbox allow-scripts; frame-ancestors 'self'`,
};

const notFound = () => new Response("Not found", { status: 404, headers: frameHeaders });
type FrameParams = { params: Promise<{ token: string; n: string }> };

export async function GET(request: Request, context: FrameParams) {
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success || request.headers.get("sec-fetch-dest") !== "iframe") return notFound();

  const { token, n } = params.data;
  const share = shareByToken(token, Date.now());
  const artifact = share?.snapshot.artifacts[Number(n)];
  if (!artifact) return notFound();

  const [messageId] = artifact.key.split(".", 1);
  const message = share.snapshot.messages.find(({ id }) => id === messageId);
  if (message?.role !== "assistant") return notFound();
  const block = extractArtifactBlocks(message.parts).find(({ textOrdinal, blockIndex }) =>
    artifactKey(message.id, textOrdinal, blockIndex) === artifact.key,
  );
  if (!block) return notFound();

  let html: string;
  try {
    html = artifactDocument(block.kind, artifactSource(block.kind, block.code));
  } catch {
    html = artifactDocument("html", "<p>Artifact could not be rendered.</p>");
  }
  return new Response(html, { headers: { ...frameHeaders, "Content-Type": "text/html; charset=utf-8" } });
}
