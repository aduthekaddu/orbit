-- Encrypt every saved provider base URL, because some providers put a credential in it (ADR 0006). RENAME COLUMN keeps the table and its CHECK, so no rebuild cascades into the rows that reference a connection. orbit_encrypt_field leaves an Anthropic connection's NULL as NULL.
-- Stop, with nothing written, when this server's secret key opens none of the saved API keys: encrypting the URLs with another key would leave each connection under two keys.
SELECT orbit_require_secret_key((SELECT json_group_array(`api_key_ciphertext`) FROM (SELECT `api_key_ciphertext` FROM `provider_connections` UNION ALL SELECT `api_key_ciphertext` FROM `pending_connection`)));
--> statement-breakpoint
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
