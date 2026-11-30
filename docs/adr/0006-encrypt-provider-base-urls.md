Doc ID: orbit/adr-0006

# 0006. Store provider base URLs encrypted, whole, in a numbered SQL migration

Status: Proposed

## Context and problem

Slice 17 encrypts provider API keys at rest with AES-256-GCM (`encryptSecret` in `src/lib/secrets.ts`) and sets the rule that the database file holds no key in plain text. The base URL of an OpenAI-compatible connection stayed in plain text in `provider_connections.base_url`, and the provider of an install nobody has signed up to yet stayed in plain text in `pending_connection.base_url`. Some providers put a credential in the URL itself, as userinfo, a query parameter, or a path segment. Such a credential sat in `data/orbit.db` and in every backup of it, even though every response and log line already masks it through `redactUrl` and `Redactor`. Issue #266.

This was decided under the owner's standing grant of 2026-11-30: decide, get a second model family's choice, act, and record. It stays Proposed until the owner accepts it.

## Decision

- Encrypt the whole base URL with `encryptSecret` and the associated data `provider_connections.base_url` (`BASE_URL_AAD`), so a URL ciphertext cannot be swapped with a key ciphertext. The column is renamed to `base_url_ciphertext` in both `provider_connections` and `pending_connection`, so its name says what it holds. An Anthropic connection keeps a null URL, and the existing CHECK still requires a URL for `openai-compatible` and forbids one for `anthropic`.
- Only `src/lib/connections.ts` decrypts the URL. Every screen and API response keeps showing the masked URL through `redactUrl`, and an edit that resends the masked URL still resolves against the saved one.
- Migration `0027_encrypt_provider_base_url` renames the columns with `ALTER TABLE ... RENAME COLUMN` and encrypts every row with the `orbit_encrypt_field` SQL function that `src/lib/db/index.ts` registers before the migrations run, as migration 0018 does for the Tavily key and GitHub token. A rename keeps the table, so no rebuild cascades into the chats, messages, defaults and hidden models that reference a connection.
- The same migration sets `PRAGMA user_version = 1`. The existing scrub in `src/lib/db/index.ts` (`scrubDroppedSecrets`) then runs VACUUM and a truncating WAL checkpoint, so the old plain URL leaves the free pages and the WAL. No second mechanism is added.
- A connection whose URL this server's secret key cannot open is still listed, with an empty base URL and `keyReadable: false`, so its owner can enter the URL and key again. A provider call on it fails with the same `SecretUnreadable` path as an unreadable key.

## Alternatives and why rejected

- A plain origin and path, plus an encrypted query. Rejected: a credential can also sit in the userinfo or the path, and the split makes edits of masked URLs harder.
- A startup step in TypeScript instead of SQL. Not needed: the SQL migrator already has the install key through `orbit_encrypt_field`, and it runs under the migration lock.

## Consequences

- Losing the install's secret key now loses the provider URL as well as the key. The connection stays visible for repair and asks for both again.
- Code that reads the table directly, such as verify-orbit's member fixture, can no longer match a connection by URL. It finds the connection through `GET /api/connections` and copies it by id.
- Migration numbers: open pull requests #332 and #353 also add `drizzle/0027_*`. Whichever lands later regenerates its number.

## Evidence

- Issue #266.
- `src/lib/db/base-url-migration.test.ts` upgrades a database at the previous migration that holds a URL with a synthetic key in its query, for a signed-up install and for a pending connection before first signup. It checks that the raw database and WAL bytes no longer hold the key, that ids, labels, defaults and hidden models survive, that the provider receives the original URL, that the settings list shows the same masked URL, that a masked edit resolves against the saved URL, and that a wrong install key leaves the connection listed for repair.
- Both opinions (the coordinator and codex gpt-6.2-astra xhigh) chose this option independently.
