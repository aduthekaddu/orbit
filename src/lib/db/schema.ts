import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
  role: text("role", { enum: ["admin", "member"] }).notNull().default("member"),
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
}, (table) => [uniqueIndex("user_one_admin_idx").on(table.role).where(sql`${table.role} = 'admin'`)]);

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const instanceSettings = sqliteTable("instance_settings", {
  id: integer("id").primaryKey(),
  hostingMode: text("hosting_mode").notNull().default("personal"),
  signupMode: text("signup_mode", { enum: ["invite", "open"] }).notNull().default("invite"),
  searxngUrl: text("searxng_url").notNull().default(""),
  tavilyKeyCiphertext: text("tavily_key_ciphertext").notNull().default(""),
  sandbox: text("sandbox", { enum: ["on", "off"] }).notNull().default("on"),
  dreamHour: integer("dream_hour").notNull().default(3),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  // Null until the startup artifact backfill finishes once. src/lib/artifacts/backfill.ts reads it on every boot.
  artifactsBackfilledAt: integer("artifacts_backfilled_at", { mode: "timestamp_ms" }),
}, (table) => [
  check("instance_settings_single_row", sql`${table.id} = 1`),
  check("instance_settings_signup_mode", sql`${table.signupMode} IN ('invite', 'open')`),
  check("instance_settings_dream_hour", sql`${table.dreamHour} >= 0 AND ${table.dreamHour} <= 23`),
]);

export const invites = sqliteTable("invites", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  createdBy: text("created_by").notNull().references(() => user.id, { onDelete: "cascade" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
  usedBy: text("used_by").references(() => user.id, { onDelete: "set null" }),
}, (table) => [
  index("invites_created_by_idx").on(table.createdBy),
  index("invites_expires_at_idx").on(table.expiresAt),
]);

export const userGithub = sqliteTable("user_github", {
  userId: text("user_id").primaryKey().notNull().references(() => user.id, { onDelete: "cascade" }),
  tokenCiphertext: text("token_ciphertext").notNull().default(""),
  mcpUrl: text("mcp_url").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const providerConnections = sqliteTable(
  "provider_connections",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    baseUrlCiphertext: text("base_url_ciphertext"),
    apiKeyCiphertext: text("api_key_ciphertext").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("provider_connections_user_id_idx").on(table.userId),
    check(
      "provider_connections_base_url",
      sql`(${table.kind} = 'openai-compatible' AND ${table.baseUrlCiphertext} IS NOT NULL) OR (${table.kind} = 'anthropic' AND ${table.baseUrlCiphertext} IS NULL)`,
    ),
  ],
);

export const hiddenModels = sqliteTable(
  "hidden_models",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => providerConnections.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.connectionId, table.modelId] })],
);

// The provider of an install nobody has signed up to yet. The first account takes it.
export const pendingConnection = sqliteTable(
  "pending_connection",
  {
    id: integer("id").primaryKey(),
    baseUrlCiphertext: text("base_url_ciphertext").notNull(),
    apiKeyCiphertext: text("api_key_ciphertext").notNull(),
    model: text("model"),
    effort: text("effort").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [check("pending_connection_single_row", sql`${table.id} = 1`)],
);

export const chats = sqliteTable(
  "chats",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    headId: text("head_id"),
    title: text("title").notNull().default("New chat"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    // Set together or all null, only through setChatChoice. A foreign key would null one of the three.
    connectionId: text("connection_id"),
    model: text("model"),
    reasoningEffort: text("reasoning_effort"),
    disabledTools: text("disabled_tools").notNull().default("[]"),
    shareRevision: integer("share_revision").notNull().default(0),
  },
  (table) => [index("chats_user_id_idx").on(table.userId)],
);

export const shares = sqliteTable("shares", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  token: text("token").notNull(),
  title: text("title").notNull(),
  snapshot: text("snapshot").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
}, (table) => [
  uniqueIndex("shares_chat_idx").on(table.chatId),
  uniqueIndex("shares_token_idx").on(table.token),
  index("shares_owner_updated_idx").on(table.userId, table.updatedAt, table.chatId),
]);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    role: text("role").notNull(),
    content: text("content").notNull(),
    parts: text("parts").notNull(),
    position: integer("position").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    connectionId: text("connection_id").references(() => providerConnections.id, { onDelete: "set null" }),
    model: text("model"),
    reasoningEffort: text("reasoning_effort"),
    effortOutcome: text("effort_outcome"),
  },
  (table) => [index("messages_chat_position_idx").on(table.chatId, table.position), index("messages_chat_parent_idx").on(table.chatId, table.parentId)],
);

export const memories = sqliteTable(
  "memories",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    id: text("id").notNull().unique(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    text: text("text").notNull(),
    textNorm: text("text_norm").notNull(),
    source: text("source", { enum: ["user", "tool", "dream", "unknown"] }).notNull().default("unknown"),
    sourceChatId: text("source_chat_id").references(() => chats.id, { onDelete: "set null" }),
    sourceMessageId: text("source_message_id").references(() => messages.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("memories_user_id_idx").on(table.userId),
    uniqueIndex("memories_user_text_norm_idx").on(table.userId, table.textNorm),
    index("memories_source_chat_idx").on(table.sourceChatId),
    index("memories_source_message_idx").on(table.sourceMessageId),
  ],
);

// One row per HTML, SVG, or React block in a saved assistant reply. `seq` is the stable rowid of artifacts_fts.
// Every version in a lineage holds the lineage's user_title, so a rename touches every row and search sees it on each.
export const artifacts = sqliteTable(
  "artifacts",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    id: text("id").notNull().unique(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
    textOrdinal: integer("text_ordinal").notNull(),
    blockIndex: integer("block_index").notNull(),
    kind: text("kind", { enum: ["html", "svg", "react"] }).notNull(),
    language: text("language", { enum: ["html", "svg", "jsx", "tsx"] }).notNull(),
    code: text("code").notNull(),
    derivedTitle: text("derived_title").notNull(),
    userTitle: text("user_title"),
    lineageId: text("lineage_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    check("artifacts_slot_nonneg", sql`${table.textOrdinal} >= 0 AND ${table.blockIndex} >= 0`),
    check(
      "artifacts_kind_language",
      sql`(${table.kind} = 'html' AND ${table.language} = 'html') OR (${table.kind} = 'svg' AND ${table.language} = 'svg') OR (${table.kind} = 'react' AND ${table.language} IN ('jsx', 'tsx'))`,
    ),
    uniqueIndex("artifacts_message_slot_idx").on(table.messageId, table.textOrdinal, table.blockIndex),
    index("artifacts_user_updated_idx").on(table.userId, table.updatedAt, table.seq),
    index("artifacts_user_lineage_idx").on(table.userId, table.lineageId, table.createdAt, table.seq),
    index("artifacts_chat_idx").on(table.chatId),
  ],
);

export const memoryRuns = sqliteTable("memory_runs", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  date: text("date").notNull(),
  state: text("state").notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  owner: text("owner"),
  leaseUntil: integer("lease_until", { mode: "timestamp_ms" }),
  chatIds: text("chat_ids").notNull(),
  doneChatIds: text("done_chat_ids").notNull(),
  retryChatIds: text("retry_chat_ids").notNull(),
  added: integer("added").notNull(),
  merged: integer("merged").notNull(),
  error: text("error"),
}, (table) => [primaryKey({ columns: [table.userId, table.date] })]);

export const userPreferences = sqliteTable("user_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  memory: text("memory", { enum: ["on", "off"] }).notNull().default("on"),
  theme: text("theme").notNull().default("dark"),
  textSize: text("text_size").notNull().default("md"),
  replyFont: text("reply_font").notNull().default("sans"),
  chatWidth: text("chat_width").notNull().default("normal"),
  accent: text("accent").notNull().default("sun"),
  defaultConnectionId: text("default_connection_id").references(() => providerConnections.id, { onDelete: "set null" }),
  defaultModel: text("default_model"),
  defaultEffort: text("default_effort"),
  providerSetupComplete: integer("provider_setup_complete", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const toolStatus = sqliteTable("tool_status", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  toolId: text("tool_id").notNull(),
  lastOkAt: integer("last_ok_at", { mode: "timestamp_ms" }),
  lastFailedAt: integer("last_failed_at", { mode: "timestamp_ms" }),
  lastError: text("last_error"),
  // What a working tool runs without. Ollama's answers set and clear it, so a memory call that proves storage leaves it.
  limitReason: text("limit_reason", { enum: ["no-embeddings"] }),
}, (table) => [primaryKey({ columns: [table.userId, table.toolId] })]);

// One upload. Its state decides whether it belongs to a chat: a pending row has no chat or message, a sent or deleted
// row has both. A deleted row keeps its place in the chat so every copy of the part can say the file is gone.
export const attachments = sqliteTable("attachments", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  uploadKey: text("upload_key").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["image", "pdf", "text"] }).notNull(),
  mediaType: text("media_type").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  textChars: integer("text_chars"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  state: text("state", { enum: ["pending", "sent", "deleted"] }).notNull(),
  chatId: text("chat_id").references(() => chats.id, { onDelete: "cascade" }),
  messageId: text("message_id").references(() => messages.id, { onDelete: "cascade" }),
}, (table) => [
  uniqueIndex("attachments_user_key_idx").on(table.userId, table.uploadKey),
  index("attachments_user_created_idx").on(table.userId, table.createdAt, table.id),
  index("attachments_chat_idx").on(table.chatId),
  index("attachments_message_idx").on(table.messageId),
  index("attachments_user_sha_idx").on(table.userId, table.sha256),
  check("attachments_size", sql`${table.size} > 0 AND ${table.size} = cast(${table.size} as integer)`),
  check("attachments_kind", sql`${table.kind} IN ('image', 'pdf', 'text')`),
  check("attachments_text_chars", sql`(${table.kind} = 'text' AND ${table.textChars} IS NOT NULL AND ${table.textChars} >= 0) OR (${table.kind} <> 'text' AND ${table.textChars} IS NULL)`),
  check(
    "attachments_state",
    sql`(${table.state} = 'pending' AND ${table.chatId} IS NULL AND ${table.messageId} IS NULL) OR (${table.state} IN ('sent', 'deleted') AND ${table.chatId} IS NOT NULL AND ${table.messageId} IS NOT NULL)`,
  ),
]);

// Slice 23. A user's remote MCP server. `auth` holds the encrypted credential blob (src/lib/mcp/auth.ts), never
// plaintext. `revision` grows when the URL or auth identity is replaced. The pin (`approved_*`) exists exactly when
// the catalog is reviewed (`ready` or `changed`); the last tested list (`candidate_*`) stays for the review screen.
export const mcpServers = sqliteTable(
  "mcp_servers",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    url: text("url").notNull(),
    authKind: text("auth_kind", { enum: ["none", "bearer", "oauth"] }).notNull(),
    auth: text("auth"),
    oauthStateHash: text("oauth_state_hash"),
    oauthStateExpiresAt: integer("oauth_state_expires_at", { mode: "timestamp_ms" }),
    revision: integer("revision").notNull().default(1),
    catalogState: text("catalog_state", { enum: ["new", "ready", "changed"] }).notNull().default("new"),
    candidateDefinitions: text("candidate_definitions"),
    candidateHash: text("candidate_hash"),
    approvedDefinitions: text("approved_definitions"),
    approvedHash: text("approved_hash"),
    lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
    lastOkAt: integer("last_ok_at", { mode: "timestamp_ms" }),
    errorCode: text("error_code"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    // The parent key of the owner-matched foreign keys below.
    uniqueIndex("mcp_servers_id_user_idx").on(table.id, table.userId),
    index("mcp_servers_user_idx").on(table.userId, table.createdAt),
    uniqueIndex("mcp_servers_oauth_state_idx").on(table.oauthStateHash).where(sql`${table.oauthStateHash} IS NOT NULL`),
    check("mcp_servers_label", sql`length(${table.label}) BETWEEN 1 AND 40`),
    check("mcp_servers_url", sql`length(${table.url}) BETWEEN 1 AND 2000`),
    check("mcp_servers_auth_kind", sql`${table.authKind} IN ('none', 'bearer', 'oauth')`),
    check("mcp_servers_auth", sql`(${table.authKind} = 'none' AND ${table.auth} IS NULL) OR (${table.authKind} = 'bearer' AND ${table.auth} IS NOT NULL) OR ${table.authKind} = 'oauth'`),
    check("mcp_servers_oauth_state", sql`(${table.oauthStateHash} IS NULL) = (${table.oauthStateExpiresAt} IS NULL)`),
    check("mcp_servers_revision", sql`${table.revision} >= 1`),
    check("mcp_servers_catalog_state", sql`${table.catalogState} IN ('new', 'ready', 'changed')`),
    check("mcp_servers_pin", sql`(${table.catalogState} = 'new') = (${table.approvedHash} IS NULL) AND (${table.approvedHash} IS NULL) = (${table.approvedDefinitions} IS NULL)`),
    check("mcp_servers_candidate", sql`(${table.candidateHash} IS NULL) = (${table.candidateDefinitions} IS NULL)`),
    check("mcp_servers_error_code", sql`${table.errorCode} IS NULL OR ${table.errorCode} IN ('blocked', 'redirect', 'credentials', 'timeout', 'unreachable', 'too-many', 'invalid', 'sign-in')`),
  ],
);

// Off and Always for a pinned tool. Ask is the default and has no row.
export const mcpToolPermissions = sqliteTable(
  "mcp_tool_permissions",
  {
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    serverId: text("server_id").notNull(),
    toolName: text("tool_name").notNull(),
    mode: text("mode", { enum: ["off", "always"] }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.serverId, table.toolName] }),
    foreignKey({ columns: [table.serverId, table.userId], foreignColumns: [mcpServers.id, mcpServers.userId] }).onDelete("cascade"),
    check("mcp_tool_permissions_mode", sql`${table.mode} IN ('off', 'always')`),
  ],
);

// One remote tool call a reply proposed. For Ask, `id` is the AI SDK approval id the card submits. `server_id` has no
// foreign key: the outcome stays with its chat after the server is disconnected. `status` moves only through
// `transition` in src/lib/mcp/calls.ts, and `reason` is set exactly for the two statuses that carry one.
export const mcpCalls = sqliteTable(
  "mcp_calls",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
    replyId: text("reply_id").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    submissionId: text("submission_id").notNull(),
    regenerationId: text("regeneration_id"),
    serverId: text("server_id").notNull(),
    serverRevision: integer("server_revision").notNull(),
    approvedHash: text("approved_hash").notNull(),
    toolName: text("tool_name").notNull(),
    alias: text("alias").notNull(),
    mode: text("mode", { enum: ["ask", "always"] }).notNull(),
    args: text("args").notNull(),
    status: text("status", { enum: ["waiting", "allowed", "dispatching", "succeeded", "failed", "denied", "expired", "not-sent", "unknown"] }).notNull(),
    reason: text("reason"),
    display: text("display").notNull(),
    outcome: text("outcome"),
    claimedBy: text("claimed_by"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("mcp_calls_tool_call_idx").on(table.userId, table.chatId, table.replyId, table.toolCallId),
    index("mcp_calls_server_status_idx").on(table.userId, table.serverId, table.status),
    index("mcp_calls_chat_status_idx").on(table.chatId, table.status),
    check("mcp_calls_mode", sql`${table.mode} IN ('ask', 'always')`),
    check("mcp_calls_status", sql`${table.status} IN ('waiting', 'allowed', 'dispatching', 'succeeded', 'failed', 'denied', 'expired', 'not-sent', 'unknown')`),
    check("mcp_calls_reason", sql`(${table.status} = 'expired' AND coalesce(${table.reason}, '') IN ('permission-changed', 'turned-off', 'disconnected', 'catalog-changed', 'connection-changed', 'policy', 'skipped', 'sign-in')) OR (${table.status} = 'not-sent' AND coalesce(${table.reason}, '') IN ('unreachable', 'catalog-changed', 'sign-in', 'invalid')) OR (${table.status} NOT IN ('expired', 'not-sent') AND ${table.reason} IS NULL)`),
    check("mcp_calls_waiting_ask", sql`${table.status} <> 'waiting' OR ${table.mode} = 'ask'`),
    check("mcp_calls_claim", sql`${table.status} <> 'dispatching' OR ${table.claimedBy} IS NOT NULL`),
  ],
);

// One row per one-time startup pass that has finished. src/lib/mask-saved-credentials.ts writes its row in the
// transaction that does its work, under the migration lock, so a pass cut short runs again and a finished one never does.
export const startupPasses = sqliteTable("startup_passes", {
  name: text("name", { enum: ["mask-saved-credentials"] }).primaryKey(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }).notNull(),
});
