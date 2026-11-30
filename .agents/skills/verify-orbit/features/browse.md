# Browse

Browse drives Chrome through Playwright. Use it to prove a click, a layout, or a screenshot. An HTTP drive cannot prove those.

## How it runs

- **Command.** `node .agents/skills/verify-orbit/verify.mjs browse <scenario>`. The scenario file is `scenarios/<scenario>.mjs`.
- **Browser.** `/usr/bin/google-chrome` when that file exists, and Playwright's own Chromium otherwise. Without Chrome, run `npx playwright install chromium` once first.
- **Account.** The command signs up `verify@orbit.local` on an empty sandbox, or signs in that account. Then it puts the session cookie in the browser.
- **Output.** Each check prints `PASS <name>` or `FAIL <name>: <detail>`. Screenshots go to `.verify/evidence/<scenario>/<name>.png`, and the step lines go to `summary.txt` in the same folder. Each run deletes that scenario's old evidence first.
- **Exit code.** 1 when any step fails or the scenario throws. A throw prints `FAIL scenario finished` and saves `error.png`.

A scenario exports one default function that receives `{ page, origin, mockUrl, useProvider, seedMember, signInMember, step, shot }`. `mockUrl` is the base URL of the mock provider that `launch --mock` started. Reading it with no mock running fails the scenario with the command to run. `useProvider()` connects the mock and makes `mock-genui` at `low` the default model, reusing the connection `launch --mock` added. Pass `{ model, effort }` to change the default, or `{ baseUrl, apiKey, model }` to connect a real provider. It throws when a request fails or a response holds the key. `seedMember()` creates a synthetic member in the sandbox. `signInMember()` returns a separate browser context signed in as that member. `step(name, ok, detail)` records a check. `shot(name, target)` saves a screenshot of `target`, which is `page` by default. Find elements by the label a user sees, such as `Ask anything`, `Retry`, or `Save`, not by CSS classes.

## Preconditions

- Run `node .agents/skills/verify-orbit/verify.mjs launch --mock`. It starts the sandbox server, starts `scripts/qa/mock-provider.mjs` on a free port that the OS picks (saved in `.verify/mock.json`), and adds a connection to it: base URL `http://127.0.0.1:<mock port>/v1`, key `test-key-not-real`, and default model `mock-genui` at `low`.
- `doctor` prints `doctor ok`. `browse` runs the same check first and stops if it fails.
- `launch --mock` creates `verify@orbit.local`, so `drive signup` and `drive chat` cannot run on that sandbox. Use a fresh launch for them.
- `cleanup` stops the mock provider and the server.

## Scenarios

### list-pagination

On a fresh mock sandbox, opens Files and Artifacts with no rows, then sends a chat with a file and an artifact. Holds the first search response to check what each library displays while loading. Fails **Show more**, then retries to check that the same query and cursor append a new row once. Clears the search and checks how each library restores its first page.

Screenshots show both libraries empty and after pagination at 1280×800 and 390×844.

### durable-reply

Drops a live connection during text and thinking. Checks reconnect, explicit Stop, switching chats, a second tab, and an older branch. See [Check durable replies](durable-replies.md).

### retry-stop

Sends `[qa:fail-first] hello <time>`. The mock returns HTTP 500 three times, so the first send shows **Retry**. Clicks **Retry**, waits for `word3`, clicks **Stop**, and reloads. Then it sends `[qa:slow]`, presses Enter and Escape in the composer while the reply streams, and sends `[qa:plain]`.

Pass lines:

```
PASS first send shows Retry
PASS Stop ends the stream early
PASS focus returns to the composer after Stop
PASS reply text visible at stop
PASS reply text survives reload
PASS Stopped survives reload
PASS one reply after reload
PASS Enter during a reply leaves the draft unchanged
PASS Escape stops the reply and shows Stopped
PASS the next message sends after Escape
```

Escape has to stop the reply on the server, as **Stop** does. If it only dropped the browser's request, the server would keep writing and answer the next send with 409, "A reply is still running."

The reload check is a substring match. The server can save a few words that streamed after the last frame the browser drew, so an exact match would fail for a harmless reason.

Screenshots: `before-stop.png`, `after-reload.png`, `after-escape.png`.

### palette

Presses Ctrl+K in a chat, types `Settings`, and presses Enter. Then it opens the palette again and presses Escape. Then it sends `[qa:plain] quokkanest` and searches messages with `/api/search` aborted, answering HTTP 500, and held for 3 seconds.

Pass lines:

```
PASS Ctrl+K opens the palette
PASS Enter on Settings opens /settings
PASS palette closes after select
PASS Esc closes the palette
PASS focus returns to the composer
PASS the chat has a message to search
PASS a failed search does not say No results
PASS a search after a failed one shows the hit and no error
PASS a server error says Could not search
PASS a pending search does not say No results
PASS a canceled search does not say Could not search
PASS a finished search with no match says No results
```

Screenshots: `after-select.png`, `after-escape.png`, `search-failed.png`, `search-recovered.png`, `search-pending.png`.

### settings-short

Sets the viewport to 390×568, opens `/settings`, scrolls **Save** into view, and clicks it.

Pass lines:

```
PASS Save scrolls into the 390x568 viewport
PASS nothing covers Save
PASS clicking Save shows Saved
```

Screenshot: `save-visible.png`.

### request-failures

Fails each browser request with `page.route`: a connection's model list in Settings, `GET /api/connections/<id>/models` (not JSON, a JSON 400, an HTML 400, network, then real), a second Settings Save while one is held, settings Save and the GitHub check on the network, a GitHub check 400, and a reply edit on the network.

Pass lines:

```
PASS a model list that is not JSON shows Failed, not 0 models
PASS a model list 400 from a bad request shows Failed, not Not checked
PASS a model list 400 from a proxy shows Failed, not Not checked
PASS a model list that fails on the network shows Failed
PASS a model list that loads shows its count
PASS a second Settings Save while one is pending does not start another request
PASS a settings save that fails on the network shows Could not save
PASS a GitHub check that fails on the network says GitHub is unavailable.
PASS a GitHub check that gets a 400 shows the server's error
PASS the chat has a reply to edit
PASS Save is disabled while the reply is blank
PASS a reply edit that fails on the network shows Could not save and keeps the editor
PASS no failed request raised a page error
```

New chat opens a draft and sends no request, so it has no failure here. [Thread polish](thread-polish.md) checks drafts.

Screenshots: `models-unreadable.png`, `settings-save-held.png`, `settings-save-offline.png`, `github-check-400.png`, `reply-edit-offline.png`.

### empty-chat

Opens a new chat. Checks the sidebar and palette labels, the placeholder, and the four starters. Clicks **Make a table**. Then it opens the same chat on a 390×844 touch screen and checks the header label.

Pass lines:

```
PASS sidebar shows Untitled for the new chat
PASS sidebar has no chat named New chat
PASS palette lists the new chat as Untitled
PASS composer placeholder is Ask anything
PASS four starters show
PASS Make a table fills the composer
PASS composer has focus with the caret at the end
PASS starter does not send
PASS phone header shows Untitled
PASS starters are at least 44px tall on a phone
```

Screenshots: `starters.png`, `filled.png`, `phone-390x844.png`.

### sign-out

Opens the older of two new chats, because a signed-in visit to `/login` redirects to the newest chat. Presses **Sign out** and checks that it asks `Sign out?` and that **Cancel** keeps the session. Then it confirms three times: with the browser dropping the sign-out request, with the request answered by HTTP 500, and with no route. The failure line shows inside the dialog.

Pass lines:

```
PASS Sign out asks Sign out? and Cancel keeps the session
PASS network error keeps the chat open
PASS network error shows Could not sign out in the dialog
PASS network error raises no page error
PASS HTTP 500 keeps the chat open
PASS HTTP 500 shows Could not sign out in the dialog
PASS Sign out opens /login
PASS session ends after Sign out
```

Screenshots: `confirm.png`, `network-error.png`, `http-error.png`, `signed-out.png`.

### invite-invalid

Switches the sandbox to Community with invite-only signup, then with open signup. A signed-out browser opens `/invite/<unknown token>` at 1280 and 390 pixels. Checks that **Sign in** and, with open signup, **Create account** start at the heading's left edge within 1 pixel. Ends on Personal.

Pass lines:

```
PASS invite-only at 1280px: Sign in lines up with the heading
PASS invite-only at 1280px: no Create account link
PASS open-signup at 390px: Create account lines up with the heading
```

Screenshots: `invite-only-1280.png`, `invite-only-390.png`, `open-signup-1280.png`, `open-signup-390.png`.

### auth-submit

Clears cookies, opens `/login`, fails one sign-in to check that editing clears the error, then stalls navigation to `/` and checks that **Sign in** stays disabled right after success even if a field is edited while navigation is pending, and re-enables when navigation stalls past the reset timeout. Then clears the intercepts and signs in to open a chat.

Pass lines:

```
PASS editing a field clears a sign-in error
PASS Sign in stays disabled after success while navigation is pending
PASS editing a field while navigation is pending keeps Sign in disabled
PASS Sign in re-enables when navigation stalls
PASS real sign-in opens a chat
```

Screenshots: `stalled-disabled.png`, `stalled-recovered.png`, `signed-in.png`.

### thread-map

Sends three `[qa:plain]` prompts. Types two lines in the composer and presses `Alt+ArrowUp`. Then moves focus off the composer without scrolling and reads the current prompt from the map. Presses `Alt+ArrowUp` again and checks that focus moves to the prompt before it.

Pass lines:

```
PASS Alt+Up in the composer keeps focus in the composer
PASS Alt+Up on the page moves focus to the previous prompt
```

Screenshots: `composer.png`, `page.png`.

### thread-first-paint

Sends one `[qa:plain]` prompt, then opens that chat and a new empty chat with the `/_next/static/chunks/**` scripts held, so the page shows its server HTML. It samples the layout on animation frames, releases the scripts, and waits for hydration. It runs at 1280×800 and again on a 390×844 touch screen with the labels prefixed `phone`. The held and hydrated composer positions are compared after finite animations end. Frame positions allow the empty composer’s 4px entrance motion.

Pass lines, per label `empty chat` and `saved chat`:

```
PASS empty chat: no Jump to latest button before hydration
PASS empty chat: the composer does not move at hydration
PASS empty chat: the composer stays in place across rendered frames
PASS empty chat: the starters show before hydration
PASS empty chat: the empty layout stays at every point
PASS saved chat: no Jump to latest button before hydration
PASS saved chat: the composer does not move at hydration
PASS saved chat: the composer stays in place across rendered frames
PASS saved chat: no empty-chat layout at any point
PASS saved chat: no Jump to latest button over an empty thread
```

Screenshots: `<label>-held.png` and `<label>-hydrated.png`, with spaces as dashes.

### long-message

Posts 80,000 letters to `/api/chat`, then sends a 60,000 character message from the composer, then a short one.

Pass lines:

```
PASS 80,000 letters get 413 from the route
PASS composer shows the refusal as plain text
PASS a refused message is not saved
PASS a short message still gets a reply
```

Screenshot: `too-long.png`.

### refused-send

First, in an empty chat, sends a 60,000 character message that the route refuses with 413. The only prompt leaves, the empty-state composer swaps for the thread's, and the reason must still show after the thread settled and painted. Then sends `[qa:plain]` and a second 60,000 character message that the route refuses with 413. A refusal that saved nothing takes the message off the thread at once and puts its text and files back in the composer with the reason, so no Retry shows. Enter in an empty composer then sends nothing, and a new `[qa:plain]` message gets a reply without a reload. Next it regenerates the reply, gets a 413 on that second branch, sends on the first branch, returns to the second and sends again, then reloads. Then a second tab attaches a file and sends while the first tab streams `[qa:slow]`, gets 409 "A reply is still running.", removes the restored file chip and checks that this deletes its pending upload (`DELETE /api/files/<id>?if=pending`), attaches the file again, waits for that reply to be saved, and sends the same message again with the **Send** button. Each new message must get a reply, saved under that message's own row. Issue #269.

Pass lines:

```
PASS the first refusal in an empty chat keeps its reason after the empty composer is swapped
PASS a new message in that chat gets a reply
PASS the first message gets a reply
PASS a message over the limit is refused with 413
PASS the refused message goes back to the composer with the reason, and leaves the thread
PASS Enter in an empty composer sends nothing
PASS a new message after a 413 gets a reply without a reload
PASS the reply after a 413 is saved under the new message
PASS no 'The chat changed' after a 413
PASS Regenerate makes a second branch
PASS a 413 on the second branch goes back to the composer
PASS a message on the first branch gets a reply
PASS the second branch holds no refused message
PASS a message back on the refused branch gets a reply
PASS the reply on the refused branch is saved under the new message
PASS after a reload the thread shows the saved messages only
PASS the second tab is refused with 409 while a reply runs
PASS the refused message and its file go back to the second tab's composer
PASS removing the restored file deletes its pending upload
PASS the same message sends with the Send button after a 409
PASS the reply after a 409 is saved under the new message
PASS no 'The chat changed' after a 409
PASS the resent message is saved with its file
PASS the second tab counts only saved branches
```

Screenshots: `empty-refused.png`, `too-long.png`, `after-too-long.png`, `after-branches.png`, `busy-refused.png`, `after-busy.png`.

### chat-manage and thread-polish

Slice 16's scenarios. `chat-manage` checks draft chats, rename, delete with a five-second undo, and the sidebar footer with the Sign out confirmation. `thread-polish` checks the message fold, touch actions, top-anchored streaming, the Jump to latest strip, artifact cards, code Wrap, palette rows, the phone Prompts sheet, and the Memory page dream status. Both run at 1440×900, 390×844, and 360×740. See [Thread polish](thread-polish.md).

## Gotchas

- The mock counts `fail-first` failures for each prompt text. `retry-stop` adds the time to the prompt, so a second run fails three times again.
- The SDK waits 2 seconds, then 4 seconds, between retries. The **Retry** button shows about 6 seconds after the send.
- Ctrl+K is the palette shortcut on Linux. On a Mac it is ⌘K.

`browse search-tool` checks the web search settings and cards. See [Web search](./web-search.md).
