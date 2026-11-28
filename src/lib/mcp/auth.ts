import { decryptSecret, encryptSecret, SecretUnreadable } from "../secrets";
import type { McpAuthKind } from "./types";

// The only module that encrypts or decrypts an MCP server's credential. The blob is bound to its owner and server,
// so a ciphertext copied to another row does not open. Decrypted values stay in the caller's request and are never
// cached on globalThis, logged or returned.

export type McpAuthBlob = { bearer: string };

export class McpAuthError extends Error {
  constructor(readonly code: "credentials" | "sign-in") {
    super(code === "sign-in" ? "Sign in again" : "Credentials rejected");
    this.name = "McpAuthError";
  }
}

export type McpAuthRow = { id: string; userId: string; authKind: McpAuthKind; auth: string | null };

export function mcpAuthAad(userId: string, serverId: string): string {
  return `mcp_servers.auth:${userId}:${serverId}`;
}

export function sealAuth(userId: string, serverId: string, blob: McpAuthBlob): string {
  return encryptSecret(JSON.stringify(blob), mcpAuthAad(userId, serverId));
}

function openAuth(row: McpAuthRow): McpAuthBlob {
  if (!row.auth) throw new McpAuthError("credentials");
  let parsed: unknown;
  try {
    parsed = JSON.parse(decryptSecret(row.auth, mcpAuthAad(row.userId, row.id)));
  } catch (error) {
    if (error instanceof SecretUnreadable || error instanceof SyntaxError) throw new McpAuthError("credentials");
    throw error;
  }
  if (!parsed || typeof parsed !== "object" || typeof (parsed as { bearer?: unknown }).bearer !== "string") throw new McpAuthError("credentials");
  return { bearer: (parsed as McpAuthBlob).bearer };
}

/** True when the row holds the credential its auth kind needs. OAuth sign-in comes with the OAuth phase. */
export function authReady(row: McpAuthRow): boolean {
  switch (row.authKind) {
    case "none": return true;
    case "bearer": return row.auth !== null;
    case "oauth": return false;
  }
}

/** The headers for this server only. Throws McpAuthError when the saved credential cannot be used. */
export async function authHeaders(row: McpAuthRow): Promise<Record<string, string>> {
  switch (row.authKind) {
    case "none": return {};
    case "bearer": return { Authorization: `Bearer ${openAuth(row).bearer}` };
    case "oauth": throw new McpAuthError("sign-in");
  }
}

/** The owner's decrypted MCP credentials for this server, for the Redactor. Unreadable ones are skipped. */
export function authSecrets(row: McpAuthRow): string[] {
  if (row.authKind !== "bearer") return [];
  try {
    return [openAuth(row).bearer];
  } catch (error) {
    if (error instanceof McpAuthError) return [];
    throw error;
  }
}
