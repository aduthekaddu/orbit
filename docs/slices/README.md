# Slices

Orbit grows in slices. A slice is one pull request that ships one user-visible capability with its own proof. This page says how to build a slice. Each `NN.md` file is the plan for one slice.

| # | Slice | Branch | Status |
| --- | --- | --- | --- |
| 1 | [Walking skeleton](01.md) | `feat/walking-skeleton` | Shipped in #2 |
| 2 | [Generative UI](02.md) | `feat/generative-ui` | Shipped in #4 |
| 3 | [Chat polish](03.md) | `feat/chat-polish` | Shipped in #16 |
| 4 | [Branching](04.md) | `feat/branching` | Shipped in #17 |
| 5 | [Artifact panel](05.md) | `feat/artifacts` | Shipped in #18 |
| 6 | [Titles and history search](06.md) | `feat/history-search` | Shipped in #19 |
| 7 | [Web search](07.md) | `feat/search` | Shipped in #20 |
| 8 | [Code sandbox](08.md) | `feat/sandbox` | Shipped in #21 |
| 9 | [GitHub](09.md) | `feat/github-tools` | Shipped in #56 |
| 10 | [Memory](10.md) | `feat/memory` | Shipped in #55 |
| 11 | [Dreaming](11.md) | `feat/dreaming` | Shipped in #57 |
| 12 | [Deploy](12.md) | `feat/deploy` | Shipped in #58 |
| 13 | [Replies that survive a dropped connection](13.md) | `feat/durable-replies` | Shipped in #256 |
| 14 | [Reading foundation and appearance](14.md) | `feat/reading-appearance` | Shipped in #261 |
| 15 | [Widgets and tool cards](15.md) | `feat/widgets-tool-cards` | Shipped in #263 |
| 16 | [Messages, artifact cards, phone fixes, rename and delete](16.md) | `feat/thread-polish` | Shipped in #273 |
| 17 | [Model and effort in the chat, plus Anthropic](17.md) | `feat/model-picker` | Shipped in #264 |
| 18 | [Accounts and hosting modes](18.md) | `feat/accounts`, then `feat/accounts-modes` | Shipped in #279 and #281 |
| 19 | [Tools page and tools sheet](19.md) | `feat/tools-page` | Shipped in #286 |
| 20 | [Files](20.md) | `feat/files` | Shipped in #294 |
| 21 | [Artifacts page](21.md) | `feat/artifacts-page` | Shipped in #287 |
| 22 | [Share links](22.md) | `feat/share-links` | Shipped in #302 |
| 23 | [Remote MCP servers](23.md) | `feat/mcp-servers` | Shipped in #293 |
| 24 | [Design system](24.md) | `chore/read-new-accents`, then `feat/design-tokens`, then `feat/ui-primitives` | Shipped in #458, #463 and #472 |
| 25 | [Generated figures](25.md) | `feat/figure-frame`, then `feat/figure-diagrams`, then `feat/figure-lessons` | 25a shipped in #484; 25b and 25c planned |
| 33 | [Speed pass](33.md) | `perf/taps-and-overlays`, then `perf/script-weight`, then `perf/streaming-and-threads` | Planned |
| 34 | [Skills](34.md) | `feat/skills`, then `feat/skills-zip-and-slash` | Planned |
| 35 | [Personalization](35.md) | `feat/personalization` | Planned |
| 36 | [Pin and archive chats, then Projects](36.md) | `feat/pin-archive-chats`, then `feat/projects` | Planned |
| 37 | [Deep research](37.md) | `feat/fetch-url-citations`, then `feat/deep-research` | Planned |
| 38 | [Model council](38.md) | `feat/model-council` | Planned |
| 39 | [Learn step by step](39.md) | `feat/learn-mode`, then `feat/learn-outline` | Planned |
| 40 | [Past chats](40.md) | `feat/past-chats-tools`, then `feat/past-chats-mentions` | Planned |
| 41 | [Tasks and automations](41.md) | `feat/tasks-core`, then `feat/tasks-chat-tool` | Planned |
| 42 | [Reuse saved files, and documents you can keep editing](42.md) | `feat/reuse-saved-files`, then `feat/markdown-documents`, then `feat/artifact-patch` | Planned |
| 43 | [Data-analysis sandbox](43.md) | `feat/sandbox-workspace`, then `feat/sandbox-outputs` | Planned |
| 44 | [Temporary chat, a context meter, and compaction of long chats](44.md) | `feat/temporary-chat`, then `feat/context-compaction` | Planned |
| 45 | [Image generation and voice](45.md) | `feat/image-generation`, then `feat/voice-input-and-speech` | Planned |
| 46 | [Message limit in the composer, and attach as file](46.md) | `feat/composer-limit` | Planned |
| 47 | [First run: a named provider and a default model](47.md) | `feat/first-run-presets` | Planned |
| 48 | [Wide tables: Expand, sort and copy as CSV](48.md) | `feat/wide-tables` | Planned |

The design system and inline editing shipped between slices, in #3 and #5.

## Order

Slice 3 comes first because it adds the browser drive to verify-orbit, and every later UI slice proves itself with that drive. Slices 4, 5, and 6 depend only on slice 3. Slice 7 adds the tool registry and the run card, so slices 8, 9, and 10 depend on it. Slice 11 depends on slice 10. Slice 12 can ship any time after slice 3, but it is last on purpose. The sandbox and GitHub tools should exist behind Cloudflare Access from the first day they are public.

Slices 13 to 23 come from the [v1 plan](../design/v1-plan.md). Slice 13 can ship any time. Slice 14 comes first among the UI slices because 15 and 16 build on its type scale and themes, and 17 adds columns to its `user_preferences` table. Slice 17 creates `provider_connections`, which slice 18 shares or keeps private by hosting mode. Slice 18 comes before files, artifacts, sharing, and tool servers, so each new table has an owner from its first row. Slice 22 needs the `artifacts` table from slice 21 and the chat toolbar from slice 20. Slice 23 builds on the Tools page from slice 19, and it needs the hosting modes and the network guard from 18b, the second part of slice 18.

Slices 20 and 23 both start their migrations at `0024`. Rebase the PR that lands second onto `main` and regenerate its unpublished migrations with `npm run db:generate`. Keep the migrations already on `main`. Test the upgrade with data from the first slice before merging the second.

Slices 24 and 25 are the redesign. Slice 24 ships 24p, 24a, and 24b in that order. Pull request #450 merges before 25a. Slice 25 ships 25a, 25b, and 25c in that order. Slice 39 comes after 25c. Numbers 26 to 32 are the remaining stages of the redesign, which restyle the screens and change no behavior. Slice 33 is the speed pass.

Slices 33 to 48 are plans written against `main` as it stood when each was written. Slices 46, 47 and 48 hold the behavior that the restyle of the composer, first run and tables leaves out. Each slice with two or three parts ships its parts in order, and each part is one pull request. Slice 39 needs `Quiz`, `Steps`, and `Flashcards` from slice 25, so it merges after 25c. Slices 37, 38, and 41 use catalog components only when they exist. Slice 35 adds `buildChatInstructions` in `src/lib/chat-prompt.ts`. Slices 34 and 36 plug into it when 35 has merged, and append to the inline list in `src/app/api/chat/route.ts` when it has not. Part 36a (pin and archive) comes before part 36b (Projects). Slice 40 includes the archived chats from 36a. Slice 44 keeps temporary chats out of SQLite, so slice 40 needs nothing from it. Slices 37, 38, and 41 run server-owned replies through `src/lib/reply-runs.ts`. Slices 37 and 40 each add a built-in tool row, so the one that merges second updates the tool counts in the tests the other changed. No slice from 34 to 44 fixes a migration number. Each one runs `npm run db:generate` on current `main` and takes the next free number, which is `0031` today. Rebase the pull request that lands second, drop its unpublished migration files, and regenerate them.

## Build a slice in three turns

Every plan splits its work into the same three turns. One turn is one prompt to the implementing agent. Finish each turn's check before you start the next turn.

### Turn 1. Reproduce, then write failing tests

1. Branch from current `main` with the branch name in the plan.
2. Reproduce the gap on a running server, as the plan's **Reproduce** list says. For a bug, show the wrong behavior. For a feature, show that it is missing. Save the output or the screenshot.
3. Write the tests the plan names. Assert what a user or caller sees, not how the code does it.
4. Run the tests. They must fail, and the failure message must match the reason the plan gives. A test that fails for a different reason is not done.
5. Commit with a `test:` message, push, and open a draft pull request. Post the reproduction and the failing test output as the first PR comment.

### Turn 2. Make the tests pass

1. Make the smallest change that turns the new tests green.
2. Run `npm test`, `npm run typecheck`, and `npm run build`. All three exit 0.
3. Commit with a `feat:` or `fix:` message and push.

### Turn 3. Prove it with verify-orbit

1. Add the drive or browse scenario the plan names to [verify-orbit](../../.agents/skills/verify-orbit/SKILL.md). Document it in that skill's `features/` folder.
2. Run `launch`, `doctor`, the new drive, and `cleanup`.
3. Post the real terminal output as a PR comment. Paste it unedited. Redact only secrets. Attach every screenshot the plan lists. If your tools cannot upload images, list each file path and say that you did not upload it.
4. Add the change under `## [Unreleased]` in [CHANGELOG.md](../../CHANGELOG.md). Set the slice to **Shipped** in the table above and in [the roadmap](../roadmap.md).
5. Mark the PR ready with `gh pr ready`.

Proof lives in the PR thread, never in the repo. Do not commit logs, screenshots, or QA reports. `.verify/` is gitignored for this reason.

## What counts as proof

- The command you ran and its real output, from a server that this run started.
- For UI, a screenshot of the state after the action, with the action named. A final screen with no action before it proves nothing.
- For a fix, the same check failing before the change and passing after it.
- A unit test passing is necessary and never enough. Each plan's **Proof** section names the live check that must pass too.

## Providers in proofs

Use the mock provider in `scripts/qa/mock-provider.mjs` for any check that must be repeatable. It picks a scenario from a `[qa:<name>]` tag in the user message. Use a real provider once per slice for the main path. Pass the key through the environment as `ORBIT_API_KEY` and never print it.

## Plan layout

Each plan uses these sections, in this order:

1. **Why.** The user problem and who has it.
2. **Scope.** What ships and what does not.
3. **Design.** The data shape first, then the flow, then the boundaries.
4. **Files.** What to create, what to edit, and what to leave alone.
5. **Rules.** What to do and what to avoid.
6. **Build.** Turn 1, turn 2, and turn 3, with the slice's own steps.
7. **Done when.** The acceptance list.
8. **Proof.** The output and screenshots the PR must carry.
