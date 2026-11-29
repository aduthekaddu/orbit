CREATE TABLE `mcp_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`reply_id` text NOT NULL,
	`tool_call_id` text NOT NULL,
	`submission_id` text NOT NULL,
	`regeneration_id` text,
	`server_id` text NOT NULL,
	`server_revision` integer NOT NULL,
	`approved_hash` text NOT NULL,
	`tool_name` text NOT NULL,
	`alias` text NOT NULL,
	`mode` text NOT NULL,
	`args` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`display` text NOT NULL,
	`outcome` text,
	`claimed_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "mcp_calls_mode" CHECK("mcp_calls"."mode" IN ('ask', 'always')),
	CONSTRAINT "mcp_calls_status" CHECK("mcp_calls"."status" IN ('waiting', 'allowed', 'dispatching', 'succeeded', 'failed', 'denied', 'expired', 'not-sent', 'unknown')),
	CONSTRAINT "mcp_calls_reason" CHECK(("mcp_calls"."status" = 'expired' AND coalesce("mcp_calls"."reason", '') IN ('permission-changed', 'turned-off', 'disconnected', 'catalog-changed', 'connection-changed', 'policy', 'skipped', 'sign-in')) OR ("mcp_calls"."status" = 'not-sent' AND coalesce("mcp_calls"."reason", '') IN ('unreachable', 'catalog-changed', 'sign-in', 'invalid')) OR ("mcp_calls"."status" NOT IN ('expired', 'not-sent') AND "mcp_calls"."reason" IS NULL)),
	CONSTRAINT "mcp_calls_waiting_ask" CHECK("mcp_calls"."status" <> 'waiting' OR "mcp_calls"."mode" = 'ask'),
	CONSTRAINT "mcp_calls_claim" CHECK("mcp_calls"."status" <> 'dispatching' OR "mcp_calls"."claimed_by" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_calls_tool_call_idx` ON `mcp_calls` (`user_id`,`chat_id`,`reply_id`,`tool_call_id`);--> statement-breakpoint
CREATE INDEX `mcp_calls_server_status_idx` ON `mcp_calls` (`user_id`,`server_id`,`status`);--> statement-breakpoint
CREATE INDEX `mcp_calls_chat_status_idx` ON `mcp_calls` (`chat_id`,`status`);--> statement-breakpoint
CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`label` text NOT NULL,
	`url` text NOT NULL,
	`auth_kind` text NOT NULL,
	`auth` text,
	`oauth_state_hash` text,
	`oauth_state_expires_at` integer,
	`revision` integer DEFAULT 1 NOT NULL,
	`catalog_state` text DEFAULT 'new' NOT NULL,
	`candidate_definitions` text,
	`candidate_hash` text,
	`approved_definitions` text,
	`approved_hash` text,
	`last_checked_at` integer,
	`last_ok_at` integer,
	`error_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "mcp_servers_label" CHECK(length("mcp_servers"."label") BETWEEN 1 AND 40),
	CONSTRAINT "mcp_servers_url" CHECK(length("mcp_servers"."url") BETWEEN 1 AND 2000),
	CONSTRAINT "mcp_servers_auth_kind" CHECK("mcp_servers"."auth_kind" IN ('none', 'bearer', 'oauth')),
	CONSTRAINT "mcp_servers_auth" CHECK(("mcp_servers"."auth_kind" = 'none' AND "mcp_servers"."auth" IS NULL) OR ("mcp_servers"."auth_kind" = 'bearer' AND "mcp_servers"."auth" IS NOT NULL) OR "mcp_servers"."auth_kind" = 'oauth'),
	CONSTRAINT "mcp_servers_oauth_state" CHECK(("mcp_servers"."oauth_state_hash" IS NULL) = ("mcp_servers"."oauth_state_expires_at" IS NULL)),
	CONSTRAINT "mcp_servers_revision" CHECK("mcp_servers"."revision" >= 1),
	CONSTRAINT "mcp_servers_catalog_state" CHECK("mcp_servers"."catalog_state" IN ('new', 'ready', 'changed')),
	CONSTRAINT "mcp_servers_pin" CHECK(("mcp_servers"."catalog_state" = 'new') = ("mcp_servers"."approved_hash" IS NULL) AND ("mcp_servers"."approved_hash" IS NULL) = ("mcp_servers"."approved_definitions" IS NULL)),
	CONSTRAINT "mcp_servers_candidate" CHECK(("mcp_servers"."candidate_hash" IS NULL) = ("mcp_servers"."candidate_definitions" IS NULL)),
	CONSTRAINT "mcp_servers_error_code" CHECK("mcp_servers"."error_code" IS NULL OR "mcp_servers"."error_code" IN ('blocked', 'redirect', 'credentials', 'timeout', 'unreachable', 'too-many', 'invalid', 'sign-in'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_servers_id_user_idx` ON `mcp_servers` (`id`,`user_id`);--> statement-breakpoint
CREATE INDEX `mcp_servers_user_idx` ON `mcp_servers` (`user_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_servers_oauth_state_idx` ON `mcp_servers` (`oauth_state_hash`) WHERE "mcp_servers"."oauth_state_hash" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `mcp_tool_permissions` (
	`user_id` text NOT NULL,
	`server_id` text NOT NULL,
	`tool_name` text NOT NULL,
	`mode` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `server_id`, `tool_name`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`server_id`,`user_id`) REFERENCES `mcp_servers`(`id`,`user_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "mcp_tool_permissions_mode" CHECK("mcp_tool_permissions"."mode" IN ('off', 'always'))
);
