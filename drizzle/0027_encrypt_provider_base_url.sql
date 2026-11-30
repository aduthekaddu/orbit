-- Encrypt every saved provider base URL, because some providers put a credential in it (ADR 0006). RENAME COLUMN keeps the table and its CHECK, so no rebuild cascades into the rows that reference a connection. orbit_encrypt_field leaves an Anthropic connection's NULL as NULL.
ALTER TABLE `provider_connections` RENAME COLUMN `base_url` TO `base_url_ciphertext`;
--> statement-breakpoint
UPDATE `provider_connections` SET `base_url_ciphertext` = orbit_encrypt_field(`base_url_ciphertext`, 'provider_connections.base_url');
--> statement-breakpoint
ALTER TABLE `pending_connection` RENAME COLUMN `base_url` TO `base_url_ciphertext`;
--> statement-breakpoint
UPDATE `pending_connection` SET `base_url_ciphertext` = orbit_encrypt_field(`base_url_ciphertext`, 'provider_connections.base_url');
--> statement-breakpoint
-- In the same transaction as the updates: user_version 1 tells src/lib/db/index.ts that free space may still hold the plain URLs.
PRAGMA user_version = 1;
