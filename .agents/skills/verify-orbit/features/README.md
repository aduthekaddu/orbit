# Orbit verification map

Read this index, then use one feature file as the recipe. The harness is `verify-orbit`.

## Baseline preconditions

- The port set by `ORBIT_VERIFY_PORT` on `127.0.0.1` is free, default `3210`. Export another port if the deployment owns `3210`.
- Parallel runs on one host, each in its own checkout, need only different `ORBIT_VERIFY_PORT` values. The mock provider and the mock Ollama pick free ports. verify-orbit refuses a port inside the range where the OS picks those free ports: `net.ipv4.ip_local_port_range` on Linux, `net.inet.ip.portrange.first` to `.last` on macOS.
- `npm run build` has produced `.next`.
- Launch with `node .agents/skills/verify-orbit/verify.mjs launch` so the server cwd is `.verify/sandbox` and `data/orbit.db` is created there.
- Run `node .agents/skills/verify-orbit/verify.mjs doctor` and require `doctor ok` plus the sandbox cwd.
- Drive only the server this launch started. A server whose cwd is the repo uses the repo database. Do not drive that one from this map.

## Driving conventions

- Start from the baseline unless the feature names a different precondition.
- `<port>` in a recipe is the port in `ORBIT_VERIFY_PORT`, default `3210`. The sandbox origin is `http://127.0.0.1:<port>`. Where the deployment owns `3210`, `http://127.0.0.1:3210` opens the deployment, not the sandbox.
- Page checks use the visible strings `Create account`, `Sign in`, `Ask anything`, and the settings headings `Connections` and `Default model`.
- Run every command through `node .agents/skills/verify-orbit/verify.mjs`.
- Keep `.verify/evidence/` after cleanup.

## Proof and skip reporting

- Record the action and the state after it. Status codes, redirect targets, and row counts belong in the evidence file.
- Report an unreachable path with the command and the unmet precondition.
- A skipped entry point is not verified by a different path.

## CI

`scripts/qa/ci-e2e.sh core|browse|sandbox` runs these recipes the way GitHub Actions does, one suite per job. It finds scenarios by file name, so a new scenario joins the `browse` suite, or the `sandbox` suite when its name starts with `sandbox`. Name a scenario that needs a real provider `*-real` and CI skips it.

## Features

- [Sign up](./signup.md) creates the only account, opens a draft chat with no chat row, and closes signup.
- [Sign in](./signin.md) returns that account to a chat.
- [Accounts](./accounts.md) checks hosting modes, invites, removal, and account isolation in separate browser sessions.
- [Settings](./settings.md) stores a provider without returning the key.
- [Chat](./chat.md) streams one turn and reads it back from SQLite.
- [Model picker](./model-picker.md) picks a model and effort per chat, labels each reply, and covers hidden models, deleted connections, and unreadable keys.
- [Entry pages](./entry.md) checks sign in, sign up, invite, the first run, the share page, the not-found pages and the Share panel against the parts slice 32 names, and at 36 window and text sizes.
- [Pages](./pages.md) checks Settings, Memory, Tools, Files and Admin against the prototype's settings page and at 27 window and text sizes.
- [Durable replies](./durable-replies.md) reconnects a dropped stream and checks that Stop saves the thinking duration.
- [Reading and appearance](./appearance.md) measures reply type, line length, input sizes, and contrast in every theme, and checks that saved appearance paints from the server.
- [Widgets, figures and tool lines](./widgets.md) checks the original eight in the figure style, the generated figures (frame, streaming, charts, diagrams and the Steps lesson, accessibility, sizes, bytes, parity with the prototype), and that finished tool calls shrink to one line.
- [Browse](./browse.md) drives Chrome for retry and stop, the palette, short-screen settings, failed requests, a new message after a refused send, the empty chat, sign out, and the thread map shortcut.
- [Browse](./browse.md) drives Chrome for retry and stop, the palette, short-screen settings, sidebar links on a slow phone, failed requests, the empty chat, sign out, and the thread map shortcut.
- [Browse](./browse.md) drives Chrome for retry and stop, the palette, short-screen settings, failed requests, the empty chat, sign out, the thread map shortcut, and focus when each dialog opens.
- [Browse](./browse.md) drives Chrome for retry and stop, the palette, short-screen settings, failed requests, the Settings status rows while they check, the empty chat, sign out, and the thread map shortcut.
- [Browse](./browse.md) also checks the chat page's script budget (`script-budget`) and that each feature whose code loads on first open still opens at once and works on a slow load (`lazy-features`), and when that code is held or fails (`lazy-failures`).
- [Composer drafts](./browse.md#composer-draft) keep text typed and not sent across other pages, reloads, chat switches and New chat, keep each tab's own text, keep one account's text from another, keep it when a session ends, and clear it on send, Sign out and when another account signs in.
- [Thread polish](./thread-polish.md) checks draft chats, rename and delete with undo, the sidebar footer, the message fold, streaming position, artifact cards, code Wrap, palette rows, the phone Prompts sheet, and the dream status.
- [Wide tables](./wide-tables.md) checks three-state sorting, the **Expand** dialog, **Copy CSV**, **Download CSV**, row and column limits, streaming behavior, and shared-link rules across Markdown tables, generated `Table` widgets, and figure **Data** dialogs.

- [Branching](./branching.md) keeps edited prompts and regenerated answers, switches versions, and restores the last written branch.
- [History search](./search.md) finds a message from the command palette and titles a new chat.
- [Artifacts](./artifacts.md) previews HTML, SVG and React, checks frame isolation, and restores the selected preview after reload.
- [Artifacts page](./artifacts-page.md) links artifact versions, renames and diffs them, and checks the private `/artifacts` library on desktop and phones.
- [Artifact design](./artifact-design.md) compares the artifact card, panel, phone sheet and library with the core prototype's parts and sweeps them over widths, heights and text sizes.
- [Files](./files.md) attaches files by paste, drop, and picker, retries a failed upload, opens the Files panel, and checks the upload size limits through the proxy.
- [Share links](./share.md) previews a non-head branch with a file, an MCP call, a widget and an artifact, publishes it after a stale 409, reads it signed out and as another account, updates, expires, renews, and revokes it on desktop and phones.
- [Phone Back](./phone-back.md) checks that Back closes the sidebar or the top sheet on a phone, keeps the chat open, and leaves no extra Back step.

- [Web search](./web-search.md) calls a search tool, reads its results, keeps source links after reload, and shows failed and cancelled runs.
- [Code sandbox](./sandbox.md) runs Python in real containers, shows code and output, rejects a network escape, and checks the real-provider hash.
- [GitHub](./github.md) checks a read-only token and links an issue card through a local MCP fixture.
- [MCP servers](./mcp.md) adds a remote MCP server, reviews its tools, sets Off, Ask and Always, answers and revokes approval cards, and tells an unsent call from a lost outcome.
- [Memory](./memory.md) saves a fact from chat, lists it on `/memory`, and sends it with a later question.
- [Dreaming](./dreaming.md) reads the day's chats into memory, then a second run leaves the counts unchanged.
- [Tools](./tools.md) lists each tool's status on `/tools`, runs **Test**, shows the model's tool schemas, and turns tools off per chat from **+** in the composer.
- [Tool availability](./tool-availability.md) checks that the tools sheet, `/tools`, and `/memory` show the same Memory state, with **Test** and the setup link beside a problem: `Text search only` while Ollama is down, `Failing` after a storage failure, and `Working` after Ollama answers again.
- [Public URL](./public.md) checks that Cloudflare Access guards the public URL and that local sign-in still works.
