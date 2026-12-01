Doc ID: orbit/adr-0005

Status: Proposed

# 0005. Mask credentials already saved in history with a one-time pass at startup

## Context and problem

Messages, titles, memories and search rows saved before credential masking (PR #243, issues #182, #202, #186) can still hold a provider key, the Tavily key, a GitHub token or an MCP credential that a reply repeated. New writes are masked. The old text is still in the database file, in the search index, and on screen when the chat loads. Issue #245 asked the owner to choose between a one-time startup pass and a manual `npm run redact-history` script.

The owner was away and gave a standing grant on 2026-11-30: decide, get a second model family's independent choice, act, and record it. This record stays Proposed until the owner accepts it. The Notion Decisions record with the same Doc ID holds the same decision.

## Decision

One pass runs at server start, after the migrations and under the migration lock. `src/instrumentation.ts` calls `maskSavedCredentialsAtStart` after `getDb` has migrated the database and before the artifact backfill, and Next.js finishes `register` before the server answers a request. `npm run dream` reads saved history and sends it to the model without starting the server, so `scripts/dream.ts` calls the same locked function before it reads anything. The pass is not called from `migrateAndScrub` in `src/lib/db/index.ts`, because the modules that decrypt credentials and mask message parts would then load with every database user. The auth proxy's import graph grew from 36 to 60 modules, with the AI SDK in it, and `src/proxy.test.ts` failed to load. `maskSavedCredentials` in `src/lib/mask-saved-credentials.ts` builds one `Redactor` from every stored credential of every account: the instance search settings, each account's GitHub settings, provider connections and MCP servers. It masks these columns with the same rules new writes use:

- `messages.parts`, `messages.content` and `messages.model`
- `chats.title`
- `memories.text` and `memories.text_norm`
- `shares.title` and `shares.snapshot`
- `artifacts.code`, `artifacts.derived_title` and `artifacts.user_title`

Only the exact credential strings and the encoded forms the `Redactor` knows become `[redacted]`. The pass changes string values in saved JSON and nothing else. It never renames or reorders a property, so two properties cannot collapse into one and drop a value. It leaves the fields that say what a part is (`type`, `state`, `toolCallId`, `id` and `outcome` on a part, the ids and role of a shared message, the `version` of a snapshot) as saved. It walks the JSON with its own stack and writes it back with its own serializer, so a reply nested thousands of levels deep cannot throw and stop the start, which every restart would repeat. Ids, branches and every other byte stay as saved, and a row that holds no credential is not written. A saved tool error is masked in place, like every other saved text, rather than replaced whole the way a new write shows it.

All three search indexes (`messages_fts`, `memories_fts`, `artifacts_fts`) are rebuilt from their tables on every pass, whatever it changed, because FTS5 keeps a deleted term in its segments until a merge. A key that only a message deleted before the upgrade held would otherwise stay in the file with no live row to show for it. Search for a word next to a masked key still finds the message.

A memory whose text changed loses its embedding, as an edit does, and the next embed run indexes the masked text. Its dedupe text `text_norm` is made again from the masked text with the same normalizer that saving uses and then masked itself, because the lowercase of a text that spells a key in capitals spells the key exactly. A memory whose masked dedupe text equals another memory of the same owner is deleted, as saving the same text twice keeps one.

The pass records itself in the new `startup_passes` table, in the same transaction as the rewrite. A pass cut short commits nothing and runs again, also when the process dies in the middle of the rewrite. A finished pass never runs again. The migration lock makes two servers that start together run it once. The pass sets `SCRUB_PENDING` in that transaction, whether or not it changed a row. It then calls the existing `scrubDroppedSecrets`, still under the lock, so the VACUUM and WAL checkpoint remove the old bytes before the server answers a request. If that is cut short, the next open runs it again.

## Alternatives and why rejected

- A manual script with a preview, an `--apply` flag, a hidden prompt for retired keys and an admin notice. This was the second opinion (codex gpt-6.2-astra xhigh). Rejected because a self-hosted owner may never run it, so live keys stay in history. Its strength, finding keys that were already rotated, matters less because a rotated key no longer grants access. Its admin notice adds UI scope.
- Doing nothing. Rejected because a live key stays readable in the database file and in backups.
- A marker in `PRAGMA user_version`. Rejected because migrations already write `user_version = 1` for the scrub, so a later migration in the same upgrade could erase the marker.
- A marker column in `instance_settings`. Rejected because that row is seeded after the migrations, so it may not exist when the pass runs.

## Consequences

- Every install is cleaned once with no owner action. The rewrite cannot be undone, but it replaces only stored credential strings with the existing mask, so chats keep working.
- The pass finds only a credential that is stored and readable when it runs, and only a value of 12 or more characters, the rule new writes use. These stay as saved:
  - a credential shorter than 12 characters, even while it is valid
  - a credential this server's secret key cannot open, even while it is valid (the pass still records itself as finished)
  - a key that was rotated or removed before the pass runs, so rotating a leaked key stays the first step, because backups may hold copies
  - a key saved later that a chat repeated earlier
  - a key that a saved text spells in another case or in an encoding the `Redactor` does not know
  - a key that a saved JSON object uses as a property name, because the pass never renames a property
- Text that `messages.parts` or `shares.snapshot` holds but that is not a JSON list or object is left as saved, because nothing can show it.
- The pass leaves out the tables added after PR #243 (2026-11-26) that copy no older text: `tool_status`, `attachments`, `mcp_servers` and `mcp_calls`. `artifacts` and `shares` came later too, but they copy text from older messages, so the pass covers them. `memory_runs.error` holds only fixed messages. The account, login and settings tables hold no reply text.
- A legacy `user_preferences.default_model`, which migration 0014 copied from an old model id, is not masked. That is outside #245.
- When a reader keeps the WAL checkpoint busy at that moment, for example a backup that holds a read transaction, the old bytes stay in the WAL until the next start. This is how `scrubDroppedSecrets` already works for migrations 0015 and 0018, and the pass does not change it.
- A shared link whose snapshot changed may show as changed on the owner's Share panel until the owner publishes it again.
- The migration that adds `startup_passes` must take the next free number when it lands after other migrations.

## Evidence

- Issue: https://github.com/aduthekaddu/orbit/issues/245
- Test: `src/lib/mask-saved-credentials.test.ts` starts a child process through `register` in `src/instrumentation.ts` on a database written before masking, for two accounts. It checks every masked column, the search indexes, a raw scan of the database and WAL, a second start, two servers starting together, a crash after the pass commits, a kill in the middle of the rewrite, a key that only a deleted message held, a reply nested 20 000 levels deep, the structure of a saved tool part, the dedupe text of a memory, and `scripts/dream.ts`.
