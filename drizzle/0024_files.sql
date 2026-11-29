CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`upload_key` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`media_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`text_chars` integer,
	`created_at` integer NOT NULL,
	`state` text NOT NULL,
	`chat_id` text,
	`message_id` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "attachments_size" CHECK("attachments"."size" > 0 AND "attachments"."size" = cast("attachments"."size" as integer)),
	CONSTRAINT "attachments_kind" CHECK("attachments"."kind" IN ('image', 'pdf', 'text')),
	CONSTRAINT "attachments_text_chars" CHECK(("attachments"."kind" = 'text' AND "attachments"."text_chars" IS NOT NULL AND "attachments"."text_chars" >= 0) OR ("attachments"."kind" <> 'text' AND "attachments"."text_chars" IS NULL)),
	CONSTRAINT "attachments_state" CHECK(("attachments"."state" = 'pending' AND "attachments"."chat_id" IS NULL AND "attachments"."message_id" IS NULL) OR ("attachments"."state" IN ('sent', 'deleted') AND "attachments"."chat_id" IS NOT NULL AND "attachments"."message_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachments_user_key_idx` ON `attachments` (`user_id`,`upload_key`);--> statement-breakpoint
CREATE INDEX `attachments_user_created_idx` ON `attachments` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `attachments_chat_idx` ON `attachments` (`chat_id`);--> statement-breakpoint
CREATE INDEX `attachments_user_sha_idx` ON `attachments` (`user_id`,`sha256`);