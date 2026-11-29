import { getInstance } from "../instance-settings";
import type { Viewer } from "../policy";
import { readJsonBody } from "../route-schema";
import { mcpNetworkFor, type McpNetwork } from "./policy";
import { MCP_ERROR_TEXT, type McpErrorCode } from "./types";

// Shared answers for the /api/mcp routes. Each route still parses its own input with a schema built from `r`.

/** Every MCP request body is small. A larger one is refused before it is parsed. */
export const MCP_BODY_BYTES = 16 * 1024;

export function notFound() {
  return Response.json({ error: "Not found" }, { status: 404 });
}

export function invalid(error = "Invalid request") {
  return Response.json({ error }, { status: 400 });
}

/** A remote failure. Its text is one of the fixed MCP error texts. */
export function remoteFailure(code: McpErrorCode) {
  return Response.json({ error: MCP_ERROR_TEXT[code] }, { status: 502 });
}

/** The network the viewer's MCP requests may reach under the current hosting mode. */
export function viewerNetwork(viewer: Viewer): McpNetwork {
  return mcpNetworkFor(getInstance().hostingMode, viewer.role);
}

export async function readBody(request: Request): Promise<{ ok: true; json: unknown } | { ok: false; response: Response }> {
  const body = await readJsonBody(request, MCP_BODY_BYTES);
  if (body.ok) return body;
  return { ok: false, response: body.reason === "too-large" ? Response.json({ error: "Request too large" }, { status: 413 }) : invalid() };
}
