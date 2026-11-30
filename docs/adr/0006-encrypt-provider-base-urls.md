Doc ID: orbit/adr-0006

# 0006. Store provider base URLs encrypted, whole, in a numbered SQL migration

Status: Proposed

## Context and problem

Slice 17 encrypts provider API keys at rest with AES-256-GCM (`encryptSecret` in `src/lib/secrets.ts`) and sets the rule that the database file holds no key in plain text. The base URL of an OpenAI-compatible connection stayed in plain text in `provider_connections.base_url`, and the provider of an install nobody has signed up to yet stayed in plain text in `pending_connection.base_url`. Some providers put a credential in the URL itself, as userinfo, a query parameter, or a path segment. Such a credential sat in `data/orbit.db` and in every backup of it. Issue #266.

This was decided under the owner's standing grant of 2026-11-30: decide, get a second model family's choice, act, and record. It stays Proposed until the owner accepts it.

## Decision

- Encrypt the whole base URL with `encryptSecret` and the associated data `provider_connections.base_url` (`BASE_URL_AAD`), so a URL ciphertext cannot be swapped with a key ciphertext. The column is renamed to `base_url_ciphertext` in both `provider_connections` and `pending_connection`, so its name says what it holds. An Anthropic connection keeps a null URL, and the existing CHECK still requires a URL for `openai-compatible` and forbids one for `anthropic`.
- Only `src/lib/connections.ts` decrypts the URL. Every screen and API response keeps showing the URL through `redactUrl`, masked exactly as before, and an edit that resends the masked URL still resolves against the saved one. `redactUrl` masks the userinfo, credential-named query and fragment parameters, and any value Orbit already knows as a secret, such as the connection's API key. It does not mask a token that sits only in a path segment. That gap existed before this change and is tracked in issue #413. This decision does not widen the masking.
- Before it writes anything, migration 0027 calls `orbit_require_secret_key` with every saved provider and pending API-key ciphertext. When at least one exists and the key in use (`ORBIT_SECRET_KEY`, or else `data/secret-key`) opens none of them, the function throws `SecretKeyMismatch`. The migration transaction rolls back, Orbit does not start, and the error names the variable or the key file. Without this check, a missing or replaced key would encrypt the URLs under a new key while the API keys stay under the old one, so restoring the old key later would leave every URL unreadable. One readable key is enough, so an install that re-entered some keys after an earlier key loss still upgrades.
- Migration `0027_encrypt_provider_base_url` renames the columns with `ALTER TABLE ... RENAME COLUMN` and encrypts every row with the `orbit_encrypt_field` SQL function that `src/lib/db/index.ts` registers before the migrations run, as migration 0018 does for the Tavily key and GitHub token. A rename keeps the table, so no rebuild cascades into the chats, messages, defaults and hidden models that reference a connection.
- The same migration sets `PRAGMA user_version = 1`. The existing scrub in `src/lib/db/index.ts` (`scrubDroppedSecrets`) then runs VACUUM and a truncating WAL checkpoint, so the old plain URL leaves the free pages and the WAL. No second mechanism is added.
- A connection whose URL this server's secret key cannot open is still listed, with an empty base URL and `keyReadable: false`. A provider call on it fails with the same `SecretUnreadable` path as an unreadable key. `reentryOf` decides what the models and chat routes ask for: the API key alone when the base URL is readable, and the base URL and API key when it is not, because a new base URL always needs its key. An edit that sends both repairs the connection.

## Alternatives and why rejected

- A plain origin and path, plus an encrypted query. Rejected: a credential can also sit in the userinfo or the path, and the split makes edits of masked URLs harder.
- A startup step in TypeScript instead of SQL. Not needed: the SQL migrator already has the install key through `orbit_encrypt_field`, and it runs under the migration lock.

## Consequences

- Losing the install's secret key now loses the provider URL as well as the key. The connection stays visible for repair and asks for both again.
- An upgrade under a lost key stops until the admin restores it. If the key is lost for good, the admin starts the previous release, enters a connection's API key again or deletes the unreadable connections, then upgrades. The README's backup section says this.
- The scrub has a known limit, inherited from #264 and not changed here. A reader that holds an old snapshot while Orbit starts can keep the truncating WAL checkpoint busy. `scrubDroppedSecrets` then leaves `user_version` at 1, and the plain URL can stay in the WAL or free pages until the next start retries the scrub. A copy of the data directory taken in that window can still hold it.
- Code that reads the table directly, such as verify-orbit's member fixture, can no longer match a connection by URL. It finds the connection through `GET /api/connections` and copies it by id.
- Migration numbers: open pull requests #332 and #353 also add `drizzle/0027_*`. Whichever lands later regenerates its number.

## Evidence

- Issue #266.
- `src/lib/db/base-url-migration.test.ts` upgrades a database at the previous migration that holds a URL with a synthetic key in its query, for a signed-up install and for a pending connection before first signup. It checks that the raw database and WAL bytes no longer hold the key, that ids, labels, defaults and hidden models survive, that the provider receives the original URL, that the settings list shows the same masked URL, that a masked edit resolves against the saved URL, and that a wrong install key leaves the connection listed for repair. The fixture starts with no scrub pending, so the tests fail if 0027 stops asking for the scrub. A third test upgrades under another `ORBIT_SECRET_KEY` and under a missing key file, checks that `orbit.db` is byte for byte unchanged and that no key file was created, then upgrades with the right key.
- `src/lib/connections.test.ts` checks the re-entry message and the repair for an unreadable key, an unreadable URL, and both.
- Two opinions from different model families chose this option independently.
- An independent read-only review from a second model family found the key split on upgrade, the overstated masking, the wrong re-entry fields, and the scrub test gap. This record covers how each was handled.
