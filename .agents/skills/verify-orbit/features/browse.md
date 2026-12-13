# Browse

Browse drives Chrome through Playwright. Use it to prove a click, a layout, or a screenshot. An HTTP drive cannot prove those.

## How it runs

- **Command.** `node .agents/skills/verify-orbit/verify.mjs browse <scenario>`. The scenario file is `scenarios/<scenario>.mjs`.
- **Browser.** `/usr/bin/google-chrome` when that file exists, and Playwright's own Chromium otherwise. Without Chrome, run `npx playwright install chromium` once first.
- **Account.** The command signs up `verify@orbit.local` on an empty sandbox, or signs in that account. Then it puts the session cookie in the browser.
- **First run.** A scenario that exports `firstRun = true` gets a signed-out browser and leaves the sandbox with no account. Run it on a fresh `launch`, before anything else creates an account.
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

### focus-rings

Sends five instant mock replies (plain text, a wide code block, reasoning, an artifact and a memory note with a unique text), then presses Tab through the chat, the open artifact panel, the Share dialog, the command palette, each app page, the memory editor and a connection dialog. Each walk starts at the top of the page, so the skip link is the first stop. In each region it names the controls Tab must reach, by role and name, and keeps pressing Tab, up to 150 times, until it has reached them all. A control not reached in time fails the region, so a loop or an artifact frame that holds focus cannot end the walk early.

At each stop it reads the computed outline. Focus is one outline from the base layer of `globals.css`: solid, 2px wide, 2px from the control (or 2px inside for a scroller that clips its children, and on the edge of a segmented control's item, offset 0, so it stays on the track), in the color `--accent` resolves to in a probe. For a scroller, a sidebar row and a diff line, the outline's outer box must lie inside every ancestor that clips its overflow; any other partly clipped outline is printed, for the slice that rebuilds that part. The outline must go away when the control loses focus, and a field may mark focus on its box instead. On `/settings` it walks Dark and Light with Pear, then Dark with Cobalt and with Ink. It also marks a blurred `Select` and `Input` as invalid and reads the 2px outline in `--status-error`. In an open row menu, the row Arrow Down focuses must paint a fill that differs from an unfocused sibling by at least 4 of 255 on a channel. In the chat row menu and the command palette it presses an arrow key, moves the pointer over no row (the page behind the menu, the palette's search field), and requires the keyboard's row to keep its outline; it then moves the pointer onto another row and requires that row to show the fill and no row an outline. With `forcedColors: "active"`, every stop on `/settings` and the focused menu row must draw an outline the system can paint, and a menu or select opened by the mouse has no row with an outline until an arrow key gives exactly one. The scenario deletes its chat and its memory note when it ends, also after a failure.

Pass lines:

```
PASS chat with replies, a code block and an artifact card: every focus stop shows a 2px solid outline in the accent, 2px out or 2px in
PASS /settings in Dark: no scroller, sidebar row or diff line has its outline cut by an ancestor that clips
PASS /settings select in Dark: an invalid control that is not focused shows a 2px solid outline in the error color
PASS forced colors: every /settings stop has an outline the system can paint
```

A stop with no outline fails with its tag, name, outline and classes. The composer, the palette's search field, an artifact frame, a container focused by script and a menu row with a fill mark focus another way.

Screenshots: `chat.png`, `connection-dialog.png`, `settings-focus.png`.

### design-tokens

Compares the running app with `data/prototype-core.json`, the numbers `scripts/parity/extract-prototype.mjs` reads from the core prototype. For Dark, Dim and Light with Pear, Cobalt and Ink it reads every token through a probe on `/settings` (colors within 1 of 255 and 0.005 alpha, shadows layer by layer, lengths, durations and curves exact), the body's family, size, line height, weight, color and background, and the outline on a focused button. A color probe sits in a container colored `rgb(255 0 255)`, so a token that does not resolve fails. It then reads a `[qa:markdown]` reply at the default root: the paragraph's reading type, the code block's family and size, the 736px and 840px column, `--figure-w` at 960px, and the Newsreader family with the serif reply.

The cascade checks: `<html>`'s computed `color-scheme`, the body, the float shadow and `-webkit-font-smoothing` agree in Dark, Dim, Light and System under a light and a dark OS; the row menu and the Share dialog paint `--bg-raised` with the float shadow in the root's scheme; the memory kind `<select>` and a thin scrollbar take the root's scheme and the ink mix; under System an OS change flips the page and the artifact frame with no reload; Dim's surface mixes differ from Dark's; the server HTML carries the saved theme and accent; nothing runs on the old `cubic-bezier(0.2, 0.7, 0.2, 1)`; and switching the theme starts no color transition.

Pass lines look like these:

```
PASS Dark/Pear: body type and paint match the prototype
PASS Light/Cobalt: every token resolves to the prototype's value
PASS System: an OS change flips the background, the shadow, the smoothing and the artifact frame with no reload
```

Screenshots: `focus-dark.png`, `focus-light.png`, `chat-dark.png`, `share-dark.png`, `share-light.png`.

### design-thread

Compares the thread with the core prototype's `thread.css`, `message.css`, `reply.css`, `activity.css`, `table.css` and `empty.css`, through the `thread` block that `scripts/parity/extract-prototype.mjs` reads into `data/prototype-core.json`. It needs `launch --mock`. In Dark and Pear at 1440×900 it builds one chat: the `[qa:markdown]` reply, regenerated so it has a branch picker, a `[qa:think-now]` reply with reasoning, and a 24-line prompt. It finds each part by what a reader sees (the bubble is the filled element around the prompt's text, the code head holds **Copy code**, the footer holds **Regenerate**), not by class names, and checks:

- the column (736px, 840px wide), 28px above the first message and a `stable both-edges` scrollbar gutter;
- the bubble (fill, radius 16 with the 6px tail, padding 10 14, 15.5/24, no border, 85% of the column at most) and the turn rhythm (20px from a prompt to its reply, 40px to the next prompt);
- the reply text (16/26 in the reply face, 14px between blocks), headings h1 to h4 in the sans, bullets (a 5px ink-3 dot, 22px indent, 6px between items), numbers in ink-3, tabular, weight 450, the link (accent, `--accent-soft` underline 3px down, 80ms), inline code (0.86em, 2 5, radius 6, fill, no border, no wrap) and the quote (a 2px ink-2 rule, 14px inset, no fill, 22px above);
- the code block (radius 12, `--bg-sunken`, a 40px head with the language in 12.5 ink-3 and not mono, **Copy** that reads **Copied** with a check that scales in over 120ms, a pressed **Wrap** on `--fill-selected`, 13.5/21 code with 16px sides, 28px above and 24px below);
- the table (no box, a 12.5/550 header on `--line-strong`, 40px rows of 14.5/22 tabular cells on `--line`, a 28px inset, a sticky first column of at least 64px on the page, a scroller that takes keyboard focus with its outline 4px out, 28px above and 24px below);
- the footer (28px, 16px under the last block, a 6px hang, 28px buttons, the branch picker on the same line, the count in 12.5 ink-2, the model label in 12.5 ink-3 and not mono, hidden at rest and shown on hover; an older reply's actions in the DOM at opacity 0, fading out over 160ms, and the last reply's at 1);
- the activity line (28px of 14/22 ink-3 with a 14px icon, no box, a 12px caret that turns over 220ms, a 300ms settle, 16px above the reply text, a body that opens on `grid-template-rows` over 220ms with a 16px inset and 14/22 ink-2 reasoning);
- no 24px mark drawing and no mono label in a message;
- a new prompt lands once on `message-land` over 220ms on `--ease-pop` from opacity 0 and `translateY(8px) scale(0.96)` at its bottom right, and the reply does not rise;
- while `[qa:think-slow]` thinks, exactly one loop runs on the page: the 1.6s linear `shimmer-text` sweep on the **Thinking** label in ink-2;
- an empty chat shows the composer and three recent chats in the sidebar's row look (36px, 0 14, ink-2, the time in ink-3 and tabular, 10px under the composer), no figure and no starter chips, and never lists itself;
- with the serif reply font, the reply is Newsreader 1px larger on the same 26px line, and the headings, the code head, the table and the model label stay in the sans;
- at 375×812 on touch: a 48px code head, a 40px footer with 40px buttons, a 40px activity line, 40px table rows whose cells keep one line, and 20px above the first message.

Then it opens the chat at 27 sizes (widths 320 to 2560, heights 375 and 812 at Medium, and 812 at XL) and, at the top, middle and bottom of the thread, checks that the page and the thread never scroll sideways, that every reply block stays in the column, that tables scroll in their own box, that no thread button clips its text, runs out of the thread or overlaps another, that a prompt's actions never lie on its text, that reply buttons are 40px on touch, and that four reply lines stay visible above the composer. It prints one `sizes` line per size. The size audit lives in the scenario file because `scripts/parity/audit.mjs` is not on `main` yet. Last it saves screenshots in Dark and Light at 1440 and 375 for the side-by-side with `proto/core/shots/`: `resting-top-*`, `resting-bottom-*`, `code-copied-*` and its `code-copied-crop-*`, `table-scrolled-*` and its `table-scrolled-crop-*`, `reply-hover-1440-*`, `empty-resting-*`, `bubble-file-1440-*` (a prompt sent with a CSV file), plus `thinking-1440-dark.png`, `empty-1440-dark.png` and `serif-1440-dark.png`. Every chat it made is deleted and the preferences are put back in `finally`.

Pass lines look like these:

```
PASS column: 736px (wide 840), 28px above the first message, a stable scrollbar gutter on both edges
PASS landing: a new prompt lands once on message-land over 220ms on --ease-pop from 0.96 and 8px lower at its bottom right; the reply does not rise
PASS sizes: nothing clips, overlaps or scrolls sideways, tables scroll in their own box, 40px targets on touch and four lines above the composer at 27 sizes from 320 to 2560 wide, 375 and 812 tall, Medium and XL
```

### design-composer

Compares the composer with the core prototype's `composer.css`, its menus (`#menu-model`, `#menu-tools`) and the lift in `empty.css`, through the `composer` block that `scripts/parity/extract-prototype.mjs` reads into `data/prototype-core.json`. It needs `launch --mock`. It makes the mock's `mock-reasoner` the default model at Medium, so the model control reads `model · Effort`, and puts the account's default back at the end. In Dark and Pear at 1440×900 it checks:

- the surface (radius 16, padding 14, `--bg-raised`, a 1px `--line` ring that turns `--line-focus` on focus over 80ms) and the field (15.5/24 at 400, the accent caret, `--ink-3` placeholder, 8 lines at most, fewer at 560 and 420 tall);
- the dock: the composer outside the thread's scroller, 20px above the pane's bottom, 736px wide, `--dock-h` equal to its height and that gap, the thread's end padding (`--dock-h` + 32) and scroll padding (`--dock-h` + 8), the fade over it, and `--dock-h` following the field as it grows;
- the bottom row: **Attach** and **Tools** as an icon and a word (32px, 0 10 0 8, radius 8, 14/20 at 450, `--ink-2`, the hover and open fills), 10px under the text with the first fill 8px into the padding, the quiet model control reading `model · Effort` with a 14px caret, no mono, no round button, one **Attach files** on the page and none in the header; Send at 32px with radius 8 in the accent, and on `--fill-disabled` when empty;
- Stop while a `[qa:slow]` reply runs (an ink square with a 10px square); two chips (40px, radius 12, a 4% fill and 1px ring, a 28px badge, the name in 500 with an ellipsis, 11.5/14 meta, a 24px remove, 6px apart, 8px above the text, arriving over 220ms from 0.96); a refused send (the reason in a ruled 12.5/16 row with a 14px warning icon above the bottom row, and a 1.5px `--status-warning` ring);
- the model panel (32px rows, 6 10 padding, radius 8, the 12/16 500 group label in `--ink-3`, a 16px check, the `--fill-selected` hover, the Effort row) and the Tools panel (32px rows, a 16px icon in `--ink-2`);
- the container steps (words at 736px of composer, icons under 500px, no effort under 400px, the text still `model · Effort`), a phone at 375 (12px padding, 40px controls, a 40px Send with radius 10, 12px from the bottom), the empty chat (the one docked composer lifted to the pane's middle, the recent chats 10px under it and 16px above a short pane's edge; the first send keeps the same form and fades it in at its dock over `--dur-3`), and the inline editor (the composer's surface and text);
- the sizes: with five lines (a long URL and a long word among them) and two chips (a long PDF name the model cannot read), widths 320 to 2560, heights 375 and 812, Medium and XL: nothing clips, overlaps or scrolls sideways, touch controls reach 40px, four reply lines stay above the composer, and the model panel stays in the window; at 375 tall the four lines are checked with the text alone; and at 375×420 the composer stays on screen.

`DESIGN_COMPOSER_ONLY=bar,chips` runs only the named parts. `DESIGN_COMPOSER_SHOTS=1` also takes the screenshots for the PR (empty, focused, text, model and Tools panels, the empty chat; 1440 and 375, Dark and Light).

Pass lines look like these:

```
PASS dock: the composer sits outside the scroller 20px above the pane's bottom, 736px wide, and publishes --dock-h for the thread's end padding, scroll padding and fade
PASS steps: Attach and Tools keep their words at 736px, lose them under 500px, and the model drops its effort under 400px while its text stays model · Effort
```

### composer-review

What review of the composer found, each measured in Chrome. It needs `launch --mock`, and `COMPOSER_REVIEW_ONLY=lift,jump` runs only the named parts. At 320×375 with Extra large text, a long draft and two long-named chips in an empty chat, every composer button stays on screen and reachable. On touch at Small and Extra large text, Retry and Remove on a failed chip each keep a 44px reach with no tap landing on the other. A reply control focused at the padded view's bottom stays clear of the Jump to latest strip. A keyboard focus on the field draws an outline after a refused send and in forced colors. The Tools count reads at 4.5:1 on hover. A long unbroken provider error in the model panel breaks inside its row at 320px. `--dock-h` follows the gap under the form when only the gap changes.

### fonts

Checks that the body is set in Schibsted Grotesk and code in Commit Mono, both loaded, and prints the font preload links of the raw HTML, which may name at most the two Schibsted files, and, with the serif reply saved, Newsreader's regular face as well. Commit Mono is `font-display: optional`; a code block keeps the face it first painted in when its file arrives late (a held request), and with the serif reply Newsreader is loaded when the reply first paints. The Newsreader bytes of a serif chat may not exceed the 50,936 bytes main shipped. From a cold cache it prints the font files and bytes a plain chat, a chat with a code block and a serif reply transfer, and requires the code and serif faces to load only when used. It reads the built stylesheets for the Schibsted and Newsreader fallback faces with `size-adjust` and `ascent-override`. It holds every `.woff2` request, loads a `[qa:markdown]` chat and `/settings`, records five landmarks (a reply paragraph, a sidebar row, the composer, a table header and a settings row), releases the fonts, and requires each landmark to move at most 1px, single-line landmarks to keep their line count, and the layout shift to stay under 0.01. Chromium's `CSS.getPlatformFontsForNode` reports which font draws `Zażółć gęślą jaźń. Việt Nam.`. Last, with the serif reply, a `[qa:accents]` reply (a heading, `tiếng Việt`, `Łódź` and bold text) must have bold and heading weights that a loaded Newsreader file provides, draw every letter in Newsreader with no fallback face, and request the Latin Extended and Vietnamese files; a plain reply of basic Latin requests none of them, and the page preloads none. It saves screenshots of the bold text in dark and light. Measure fonts on a clean production build on Node 22, as `docs/slices/24.md` says.

Screenshots: `glyphs.png`.

### design-primitives

Compares the primitives in `src/components/ui` with the core prototype's parts, through the numbers `scripts/parity/extract-prototype.mjs` reads into `data/prototype-core.json`. It sends one `[qa:markdown]` reply, then measures real elements in Dark and Pear at 1440×900: the connection's **Edit** against the prototype's text button and **Close sidebar** against its icon button; the connection's **Delete** confirm against the prototype's confirm (400px wide, radius 16, padding 20 20 16, a 16/22 title, neutral **Cancel** and **Delete**, **Cancel** first); the **Sign out** confirm's motion (in over 160ms and out over 110ms from 0.96, a scrim with no blur, focus back on **Sign out**, a 120ms press); the **Theme** segmented control and its thumb, which glides on a click and jumps on an arrow key that checks the next item; the **Memory** switch on and off; the default connection select and its list 6px under it; a settings field, a row label and the palette's Esc key; the models skeleton while its request is held; the first tooltip after 400ms with a 120ms fade and the next one at once; the row menu (232 to 340 wide, 32px rows, in 160ms and out 110ms from the trigger's corner); the model picker popover; the **Share** dialog (radius 16, in 320ms, out 220ms); a code block's 44px side fades; and, with `reducedMotion: "reduce"`, menus and dialogs that only fade over 80ms. Lengths match within 0.5px, colors within 1 of 255, durations within 5ms and curves within 0.001. Where the prototype changes a color on CSS `ease`, the app must use one of the curve tokens.

Then the narrow-width table of `docs/slices/24.md` at 375×812 and the largest text size: the row menu stays 12px inside the window (with a mouse, because touch opens a sheet), the confirm fits and returns focus to **Delete**, the thumb sits under every theme, and every primitive on `/settings` has a 44px hit area on touch. A phone sheet slides in over 320ms and out over 220ms on the move curve. Last, at 27 sizes (widths 320 to 2560, heights 375 and 812, and the largest text at each width) no primitive on `/settings` or in the open confirm clips its text, overlaps another or runs past the window; the select's list, a tooltip and the row menu open inside the window with whole rows; and the page never scrolls sideways. The scenario prints one `sizes` line per size. A failed **Delete** request in the confirm must show its alert inside the dialog.

Then the review checks: the switch knob changes color and does not travel under reduced motion, a key held with Ctrl, Meta or Alt checks nothing, every effort-grid item on touch is 44 by 44 and a tap inside it reaches it, the select, input and switch keep a border under forced colors, the pointer can move onto a tooltip and it stays open, and a phone sheet slides in and out but only fades under reduced motion. The size sweep adds one connection with a 90-character label, so the select's list is tested with an option that cannot wrap at a space, and it checks each settings row for overflow. The run's writes are undone in `finally`.

Pass lines look like these:

```
PASS calm dialog: the connection's Delete confirm is the prototype's confirm (400 wide, radius 16, 20 20 16, title 16/22, neutral buttons, Cancel first)
PASS segmented control: a click glides the thumb over 290ms, an arrow key checks the next item and the thumb jumps
PASS sizes: no primitive clips, overlaps or runs past the window, and the confirm, select list, tooltip and row menu stay inside it, at 27 sizes from 320 to 2560 wide, 375 and 812 tall, and at the largest text
```

Screenshots, for the side-by-side with `proto/core/shots/`: `menu-1440-dark.png`, `menu-1440-light.png`, `tooltip-1440-dark.png`, `tooltip-1440-light.png`, `settings-1440-dark.png`, `settings-1440-light.png`, `confirm-1440-dark.png`, `confirm-1440-light.png`, `settings-375-dark.png`, `settings-375-light.png`.

### design-tool-rows

Compares what a reply shows while and after tools run with the core prototype's activity line, source list, code block and status word, through the numbers `scripts/parity/extract-prototype.mjs` reads into `data/prototype-core.json` (`activity` and `status`, in Dark and Light). Lengths match within 0.5px, colors within 1 of 255, durations within 5ms and curves within 0.001. Where the prototype changes a color on CSS `ease`, the app must use one of the curve tokens. The sandbox can be off: code runs are saved into a chat through `finishChatReply`, as `search-stopped` does, and the MCP server is added through the API against the loopback fixture.

- **Running and stopped**, in a chat of their own: `[qa:search] slow orbit` shows a running search line. It is 28 high at 1440, takes the prototype's running ink and has a shimmering label copy (1.6s linear, infinite, the prototype's gradient) and no border. The reasoning line is stage 27's, checked by `design-thread` and `thinking-indicator`. A running search line has no caret and does not open. **Stop** turns it into a stopped line, in quiet ink, with no caret and no loop.
- **Finished lines**, in one chat: GitHub, a search, a memory and a failed search, then an MCP call. The closed search line is the prototype's `.act-line` (padding, radius, gap, 14/22, ink-3, a 300ms color transition, a `·` before the count, a 12px caret that turns 90 degrees over 220ms, a 14px icon) and holds no tile. Hover moves its color, its count and its caret to the secondary ink. Open, it has the 1px inset line along the body's left edge (margin 2 0 8 8, padding-left 16), and `details::details-content` grows over 220ms where `interpolate-size` is supported. The source list has 34px rows with a 16px tile, a quiet title and host, and a fill on hover; the GitHub rows are the same rows. A failed search starts open with its label and error in the error color. A saved memory previews its text after a `·`.
- **Cards**: the code-run card (saved runs: one succeeded with stdout and stderr, one that exited 3) and the MCP card waiting for approval are one sunken surface with a ring and no border, a 40px header, a 6px dot and a word for the status (success, error or neutral), the language as plain text, Commit Mono 13.5/21 regions on 16px sides, 28px copy buttons and a result line of 12.5px `tabular-nums` text. **Allow once** is not the accent. After **Allow once** the card shows a success dot and an Output line in the activity style.
- **Sizes**: at widths 320 to 2560 and heights 375 and 812, and at the largest text size, for the running, stopped, finished, code-run and finished-MCP states, no page scrolls sideways, no line runs past the window, no text is cut except by an ellipsis, and a card header's title and status do not overlap. On touch at 375 and 390, every line is at least 44 high and no hover color applies.

The scenario takes about 45 seconds. When it ends, also after a failure, it puts the preferences, the SearXNG URL and the GitHub URL back as it found them, clears the GitHub token, and deletes its MCP server, its chats and the memory its remember line saved, checking every response. A saved Tavily key or GitHub token cannot be read back, so a run that finds one stops before it changes anything.

Screenshots, for the side-by-side with `proto/core/shots/activity-expanded-*.png`: `search-open-1440-dark.png`, `search-open-1440-light.png`, `search-open-375-dark.png`, `search-open-375-light.png`, and our own `code-card-` and `mcp-card-` shots at 1440 and 375 in Dark and Light.

### design-shell

Compares the app shell with the core prototype's `chat.html`, through the `shell` block that `scripts/parity/extract-prototype.mjs` reads into `data/prototype-core.json` (1440×900 Dark, and the phone parts at 375×812). It seeds two `[qa:plain]` chats and measures, with the same tolerances as `design-primitives`: the sidebar (264 wide, the sidebar surface and its inset hairline, a 52px top with the **Orbit** wordmark at 16/20 and 650, a 32px **Close sidebar**, no orbit mark); **New chat** and **Search** as 36px labelled rows with their hover and press fill and the shortcut shown only on hover; the 12/16 group labels, the 36px chat rows, the open chat in ink at 550 on its 36px selected fill (the row's own, since the prototype's glide is deferred) and no accent bar; the row menu button (24px, 6px from the row's end, hidden at rest); the foot (hairline, 36px destinations, a 44px account row with a 22px avatar); the 52px header with the title over the model line beside the sidebar, and **Share** and **Files** as 32px buttons with 18px icons. The header's **Files** draws the prototype's folder and the sidebar's **Files** its library drawing; neither is the paperclip. **Close sidebar**'s tooltip opens to the right clear of **New chat** and **Search**; **Share** and **Files in this chat** open below.

Then it collapses the sidebar: the panel slides over 320ms to a 56px rail, the parts marked `data-pane-move` move by transform (`full` by the whole change, `half` by half of it), the layout shifts 0 times, the list is inert, and a rail tooltip opens to the right. It opens the palette (640 wide, radius 16, 14dvh from the top, a 56px search row, 40px rows under **Actions** and **Chats**, in from 0.98 over 160ms, out over 110ms), deletes a chat for the toast (radius 12, padding 8 6 8 14, 12px above the composer and centered on it, rising 60% of its height over 320ms, leaving over 220ms after **Undo**), and checks the phone: a 48px header with 40px buttons, the drawer at `min(304px, 86vw)` in over 320ms and out over 220ms over the scrim, its 56px top bar, and the palette 8px from the top. A `[qa:slow-long]` reply shows the live dot on the open chat's row until it stops. Last, at 27 sizes (widths 320 to 2560, heights 375 and 812, and the largest text at each width), with the drawer open on a phone, nothing in the shell scrolls sideways, runs past the window or clips without an ellipsis, the header title lies under no button, touch targets are at least 40px, focus rings stay inside the window, and the palette and the row menu open inside it. The run's writes are undone in `finally`. `DESIGN_SHELL_PARTS=sidebar,rail` runs only the named parts (`sidebar`, `rail`, `palette`, `toast`, `phone`, `live dot`, `sizes`, `screenshots`).

Pass lines look like these:

```
PASS sidebar: 264 wide on the sidebar surface with its hairline, a 52px top with the Orbit wordmark (16/20 at 650) and a 32px collapse button, no logo drawing
PASS rail: collapse slides the panel to a 56px rail by translate, moves the pane's parts by transform (half and full), shifts nothing, and the rail's tooltips open to the right
PASS sizes: the shell scrolls nowhere sideways, overlaps and clips nothing, keeps 40px touch targets and its focus rings inside the window, and opens the palette and the row menu inside it, at 27 sizes
```

Screenshots, for the side-by-side with `proto/core/shots/`: `hover-row-1440-*`, `menu-row-1440-*`, `header-1440-*`, `chat-1440-*`, `sidebar-collapsed-1440-*`, `palette-1440-*`, `chat-375-*`, `drawer-open-375-*`, `palette-375-*` in Dark and Light, and `toast-1440-dark.png`.

### design-pages

Compares Settings, Memory, Tools, Files and Admin with the core prototype's settings page (frame, section, row, status, one 736px column, no cards) and checks the exit of the four dialogs that issue 469 named. See [Pages](pages.md).

### design-pages-sizes

Opens the five pages with the longest data at 27 window and text sizes and checks for sideways scroll, cut text, overlap, 44px touch targets and clipped focus rings. See [Pages](pages.md).

### early-stop

Sends `[qa:slow] stop at once <time>` and clicks **Stop** before the first word. Checks **Stopped** and **Regenerate** on the empty reply, the saved reply in `GET /api/chats/<id>`, and both again after a reload. Then **Regenerate** streams words, and a second **Regenerate** stopped before its first word keeps **Stopped** after a reload.

Pass lines:

```
PASS Stop lands before the first word
PASS Stopped shows after an early Stop
PASS Regenerate shows after an early Stop
PASS the stopped reply is saved
PASS one reply after reload
PASS Stopped survives reload
PASS Regenerate shows after reload
PASS Regenerate after an early Stop streams a reply
PASS an early-stopped Regenerate shows Stopped
PASS an early-stopped Regenerate keeps Stopped after reload
```

The mock streams its first word 200 ms after the request. If **Stop lands before the first word** fails, the run did not test an early Stop. The last check expects the branch picker to read `3 / 3` after the reload. It does not check the live count, which is one reply short before a reload (#366).

Screenshots: `after-stop.png`, `after-reload.png`, `regenerate-stopped.png`, `regenerate-reloaded.png`.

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

### settings-status

Holds each `GET /api/connections/<id>/models` and `POST /api/settings/github/check` with `page.route` while it reads the running animations on the status row, then lets it go. It starts the mock MCP server and saves its token and URL, and refuses to start when a GitHub token is already saved. When it ends it removes the token and restores the MCP URL, because later scenarios such as `tools` expect no saved token. In order: the first model list waits, then gets a JSON 502 and shows Failed; **Retry** waits, then loads from the mock provider; a model switch turns off and back on; **Check** with a wrong token waits, then shows the rejection; **Check** with the saved token waits, then shows Connected. It runs at 1280×800 with normal and reduced motion. With normal motion each `Checking` row holds a busy `OrbitMark`, and its satellite is the only motion in the row. With reduced motion the row still holds the mark, and nothing in it runs for 20 ms or more. Each settled row holds one still dot.

Pass lines, per view `desktop` and `desktop reduced` (the busy and satellite lines only without reduced motion, the 20 ms line only with it), for `model list Checking`, `model list Checking after Retry`, `GitHub Checking`, and `GitHub Checking again`:

```
PASS desktop model list Checking shows the OrbitMark
PASS desktop model list Checking has a busy OrbitMark
PASS desktop model list Checking runs only the OrbitMark satellite
PASS desktop reduced model list Checking runs nothing for 20 ms or more
PASS desktop model list Failed shows a still dot
PASS desktop a failed model list shows Retry
PASS desktop model list count shows a still dot
PASS desktop a model switch hides and shows mock-genui
PASS desktop model list count after the switch shows a still dot
PASS desktop Check is disabled while it checks
PASS desktop GitHub rejected token shows a still dot
PASS desktop GitHub Connected shows a still dot
PASS the scenario leaves no saved GitHub token and the original MCP URL
```

Screenshots: `<view>-models-checking.png`, `<view>-models-failed.png`, `<view>-models-done.png`, `<view>-github-checking.png`, `<view>-github-failed.png`, `<view>-github-connected.png`, with spaces as dashes.

### empty-chat

Makes an older chat, then opens a new one. Checks the sidebar and palette labels and the placeholder, that none of the four old starter chips shows, and that **Recent chats** lists at most three other chats, the older one among them and never the open one. Then it opens the same chat on a 390×844 touch screen and checks the header label and that each recent chat is a 40px row. Both chats are deleted at the end.

Pass lines:

```
PASS sidebar shows Untitled for the new chat
PASS sidebar has no chat named New chat
PASS palette lists the new chat as Untitled
PASS composer placeholder is Ask anything
PASS no starter chips show
PASS recent chats list at most three other chats, the older one among them
PASS phone header shows Untitled
PASS recent chats are 40px rows on a phone
PASS chat opened is deleted
PASS chat listed is deleted
```

Screenshots: `recents.png`, `phone-390x844.png`.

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

First it opens `/login` in a second page with every script held back, types an email and a password, and checks that **Sign in** is disabled. Then it lets the scripts load, presses **Sign in**, and checks that the request carries the typed text and that a refused sign-in leaves the email in the field. This is what a slow connection does: the form is on screen seconds before its scripts run.

Pass lines:

```
PASS Sign in is disabled until the page's scripts run
PASS text typed before the scripts ran is sent
PASS the typed email stays in the field after a refused sign-in
PASS editing a field clears a sign-in error
PASS Sign in stays disabled after success while navigation is pending
PASS editing a field while navigation is pending keeps Sign in disabled
PASS Sign in re-enables when navigation stalls
PASS real sign-in opens a chat
```

Screenshots: `stalled-disabled.png`, `stalled-recovered.png`, `signed-in.png`.

### signup-early

Needs a fresh `launch` with no account. Opens `/login` with every script held back and checks that it lands on **Create account**. Types a name, an email, and a password, and checks that **Create account** is disabled. Then it lets the scripts load, presses **Create account**, and checks that the request carries the typed text, that a refused signup leaves the email in the field, and that the form has no **Sign in** link. The signup request is refused in the browser, so the sandbox still has no account and `drive signup` can run next.

Pass lines:

```
PASS a first visit to /login opens Create account
PASS Create account is disabled until the page's scripts run
PASS text typed before the scripts ran is sent
PASS the typed email stays in the field after a refused signup
PASS the first-run form has no Sign in link
```

Screenshots: `typed-before-scripts.png`, `refused.png`.

### thread-map

Sends three `[qa:plain]` prompts. Types two lines in the composer and presses `Alt+ArrowUp`. Then moves focus off the composer without scrolling and reads the current prompt from the map. Presses `Alt+ArrowUp` again and checks that focus moves to the prompt before it. Then, with the pointer away from the rail, it tabs onto the first prompt row of the open list, blurs the row and focuses it again at once (as `focus-rings` does at each stop), waits for the list's own transitions to end, and checks that the list is still open and visible with the row focused and outlined. Last, it presses Escape on the trigger and then Tab, and checks that focus does not land on a row of the closing list.

Pass lines:

```
PASS Alt+Up in the composer keeps focus in the composer
PASS Alt+Up on the page moves focus to the previous prompt
PASS a prompt row keeps keyboard focus and its outline after focus leaves it and returns
PASS Tab right after Escape skips the prompt rows of the closing list
```

Screenshots: `composer.png`, `page.png`, `row-refocused.png`.

### thread-first-paint

Sends one `[qa:plain]` prompt, then opens that chat and a new empty chat with the `/_next/static/chunks/**` scripts held, so the page shows its server HTML. It samples the layout on animation frames, releases the scripts, and waits for hydration. It runs at 1280×800 and again on a 390×844 touch screen with the labels prefixed `phone`. The held and hydrated composer positions are compared after finite animations end. Frame positions allow the empty composer’s 4px entrance motion.

Pass lines, per label `empty chat` and `saved chat`:

```
PASS empty chat: no Jump to latest button before hydration
PASS empty chat: the composer does not move at hydration
PASS empty chat: the composer stays in place across rendered frames
PASS empty chat: the empty chat shows before hydration
PASS empty chat: the empty layout stays at every point
PASS saved chat: no Jump to latest button before hydration
PASS saved chat: the composer does not move at hydration
PASS saved chat: the composer stays in place across rendered frames
PASS saved chat: no empty-chat layout at any point
PASS saved chat: no Jump to latest button over an empty thread
```

Screenshots: `<label>-held.png` and `<label>-hydrated.png`, with spaces as dashes.

### script-budget

Issue #310. Sends `[qa:markdown]` and `[qa:wide-code]` in a new chat, then loads that saved chat and a new chat, each in a fresh browser context with an empty cache and no pointer or key input. After the page settles it sums `transferSize` of every `.js` resource the page fetched, which counts the gzip body `next start` sends and the response headers. A new chat over 600,000 bytes, the target in #310, fails with its total and its largest scripts. A saved chat fails over 680,000, the 665,863 it transfers plus 2% of margin, because it is over the 600,000 target until #453 lands; lower that budget with each cut. The CI job `End to end (browse)` runs every scenario, so a rise in either page fails it. The chat is deleted at the end.

Pass lines:

```
PASS a saved chat with markdown and code transfers at most 680000 bytes of script on a cold load
PASS a new chat transfers at most 600000 bytes of script on a cold load
PASS the budget chat is deleted
```

`node scripts/bench-chat-load.mjs` measures the same bytes for every page, with the load and first-open times.

### lazy-failures

Review of #450. Loads a saved chat cold, then holds or fails the scripts the page asks for after that through Playwright routing. It checks that a Share chunk that cannot download shows **Retry** in the dialog and that Retry fills it in; that on a 375px touch screen the artifact dialog has a **Close** control, and answers a tap and Escape, while its code is held; that Enter then Escape in the palette picks nothing, and that an Enter typed for a query only message search answers opens the hit once it arrives; that a first prompt never leaves the screen while the reply's code is held; that a tool's row shows its name and status while its card's code is held and gives way to the card once it arrives; that a prompt map chunk that fails to download shows **Retry** and leaves the messages readable; and that the Tools popover keeps its top edge at the default and the largest text size and with the font files blocked. Screenshots before and after for the last.

### lazy-features

Issue #310. Sends `[qa:markdown]` and `[qa:artifact-react]`, then opens Share, the artifact panel, Files, Tools, the model picker and the command palette at 1280×800, and Share, the artifact panel and Files on a 390×844 touch screen. Each check loads the saved chat cold, holds every script the page requests after that, opens the feature, and lets the scripts through, as a slow network would. The palette is opened with Ctrl+K and typed into while its code is held. A second pass hovers the trigger first, or moves the pointer for the palette, waits for an idle callback and for every script it started, and records every animation frame while the feature opens. Last, it checks that a saved chat paints its code highlighted from the first frame that shows it, and sends a first message in a new chat while the reply's code is held.

Pass lines, per feature, with `phone` before the phone ones:

```
PASS Share: opens at once while its code is still loading
PASS Share: shows its content or a loading state, never an empty panel
PASS Share: the trigger keeps its place
PASS Share: fills in once its code arrives
PASS Share: works on first use
PASS Share: no loading state is left
PASS Share: after a hover it opens without a loading state
PASS a saved chat paints its code highlighted from the first frame
PASS a first message in a new chat shows at once while the reply's code loads
PASS the first reply shows its code highlighted
```

The artifact panel skips the trigger check, because the chat column narrows when the panel opens. The palette has no trigger. Screenshots: `<feature>-held.png` and `<feature>-filled.png` per feature, and `first-reply-held.png`, `first-reply.png`.

### sidebar-hydration

Creates five chats and sets their `updated_at` in the sandbox database to now and 1, 3, 10, and 40 days ago, so the sidebar shows all five recency groups. The 10-day chat is renamed `Hover target <time>`. The browser runs in `Pacific/Kiritimati` while the sandbox server runs in UTC. One plain load lets the browser save the `orbit-time-zone` cookie. Then it opens the newest chat with the `/_next/static/chunks/**` scripts held, so the page shows its server HTML, moves the pointer over the hover target row, releases the scripts, and reads the sidebar ten animation frames after hydration. The pointer does not move again. Last, it clears the cookie and repeats the held load to check the first-visit path. It needs no mock provider.
### long-chat-window

Sends 12 turns in a new chat, which mounts every message in that tab. Turn 1 is an HTML artifact and turn 3 is a prompt of 100 lines. Reloads the chat and checks that only the latest messages mount, with the end of the last reply between the top of the thread and the Jump to latest strip, and that an **Earlier messages** button is there. Scrolls the thread to the top and checks that the earlier messages mount, including the 100-line prompt that folds itself, and that the message that was at the top does not move. Reloads again, focuses the button, presses Enter, and checks that earlier messages mount and the first of them takes focus. Reloads again, picks the first prompt in the thread map, and checks that it mounts and takes focus. Opens the chat with `?m=` on an early message, and with `?artifact=` for the block in turn 1, and checks that the message is on screen and the panel opens. Edits a prompt near the end, which opens a shorter branch, and switches back to the longer branch, and checks that each opens with a window.

Pass lines:

```
PASS the hover target chat is renamed
PASS the browser saves its time zone for the server
PASS before hydration the pointer's row shows hover and its actions button
PASS the server HTML already holds the recency headings
PASS hydration keeps the same headings
PASS hydration leaves the row in place
PASS hydration keeps the row's element
PASS after hydration the row still shows hover and its actions button with no pointer move
PASS the console reports no hydration error
PASS with no saved zone, the server HTML has no headings
PASS with no saved zone, the browser adds the headings
PASS with no saved zone, hydration still keeps the row's element
```

Screenshots: `held.png`, `hydrated.png`.
PASS the chat sent in this session shows every message
PASS a reloaded long chat mounts only its latest messages
PASS the reply at the end of the chat is on screen above the jump strip
PASS a reloaded long chat offers its earlier messages as a button
PASS scrolling up reaches the first prompt
PASS messages mounted above the reader do not move what is on screen
PASS the button is gone once every message is mounted
PASS the button mounts earlier messages and moves focus to the first of them
PASS picking the first prompt in the map mounts it and moves focus to it
PASS the map jump mounted the earlier messages
PASS a search hit in an old message is mounted and on screen
PASS an artifact link to an old reply opens its panel
PASS an edited prompt opens its branch with a window, not every message
PASS switching to the longer sibling branch mounts only its latest messages
```

Screenshots: `opened.png`, `search-hit.png` and `artifact-link.png`.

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
### composer-draft

Checks that text typed in a chat's composer and not sent comes back. Each check that leaves right after typing does so while the browser's clock stands still (Playwright's `page.clock`, shared by every tab), so the save after a pause in typing cannot run and only the save on leaving keeps the text. In a saved chat it opens Files, then Settings, Tools, Memory and Artifacts, and comes back through the sidebar. It reloads right after typing, and switches between two chats that each hold their own text. It opens **New chat**, types, opens Files, and opens **New chat** again under a new chat id, which must show the text, with a copy in each chat (two stored copies), and keep it after a reload. It sends a kept draft in a saved chat and in a new chat. In a new chat it holds the server's answer to the first message, types a follow-up, then lets the answer through and reloads the saved chat. It sends a first message the server refuses with 413, opens Files, and the next **New chat** must hold it. It sends 60,000 characters and then over 100,000, which the route refuses with 413, and reloads after each. Text of only spaces and line breaks is not kept. A second tab on the same chat checks that each tab keeps its own text when the other saves, that a reload shows the text saved last, and that a send in one tab leaves the other tab's text alone. A new chat open in two tabs is saved by a send in one. The other tab, refreshed in place by a rename, keeps text typed after that in its chat, and **New chat** does not take it. A 375 px phone leaves through the drawer. It replaces a stored draft with a value that does not parse and reloads, and a tab whose `localStorage` throws types, leaves and sends. Then a fixture member, made by `seedMember` with its own copy of the mock connection, signs in on the same browser in a second tab while the first still shows the admin's New chat. Once the member's app opens, the admin's draft must be gone from storage, and text the first tab saves after that goes under the admin. A rename in the first tab's sidebar answers 404 and refreshes that page in place for the member. The member signs out, the admin's cookies come back, and the fixture account is removed. Last, the admin's session ends without Sign out (its cookies are cleared), and a send in chat B gets a 401. The check holds the chat refresh until the message returns to the composer without Retry. Then it lets the refresh redirect to Sign in. The admin signs in again through the form and finds both the refused message in chat B and the unsent draft in chat A. Sending the message in chat B and reloading must show one copy and an empty composer. With the clock still, Sign out must remove every draft, including the text typed just before it. The run ends signed out. Before each composer read the tab comes to the front and waits two painted frames, with a 5 second deadline.

Pass lines:

```
PASS the draft is back after opening Files
PASS Send is enabled for the restored draft
PASS typing after coming back adds to the end of the draft
PASS the draft is back after opening Settings, Tools, Memory and Artifacts
PASS the draft is back after a reload
PASS another chat does not show the first chat's draft
PASS each chat keeps its own draft across switches
PASS New chat starts empty while no new chat holds unsent text
PASS the next New chat offers the text of the new chat left unsent, which keeps its own copy
PASS that text is back after a reload
PASS a kept draft that is sent is gone after a reload
PASS a new chat's draft that is sent is gone from that chat and from the next New chat
PASS a follow-up typed before the first reply stays with its chat, not with New chat
PASS a new chat's first message that the server refused comes back in the next New chat
PASS a refused message stays in the composer after a reload
PASS a refused message over 100,000 characters is kept as well
PASS a draft of only spaces and line breaks is not kept
PASS each tab keeps its own text on screen
PASS a reload shows the text saved last
PASS a send in one tab leaves the other tab's text on screen
PASS text typed in a chat saved from another tab stays with that chat, and New chat does not take it
PASS on a 375 px phone the draft is back after Files through the drawer
PASS a stored draft that does not parse opens an empty composer, and the next text is kept
PASS with storage refused, the composer still types, leaves and sends
PASS after another account signs in, this browser keeps none of the first account's drafts
PASS another account on this browser gets an empty New chat
PASS a tab whose account changed in place drops the other account's text
PASS text typed after the account changed belongs to the new account and comes to its next New chat
PASS that account's own draft is back after a reload
PASS after Sign out this browser keeps no draft of either account
PASS the fixture account is removed
PASS a 401 puts the message back in the composer without Retry
PASS the same account finds the refused message only in the composer after signing in
PASS sending the recovered draft leaves one message after reload and clears the draft
PASS after the session ends, signing in again as the same account brings the draft back
PASS Sign out leaves none of the account's drafts on this browser, also text typed just before it
PASS no page errors
```

The storage checks search every `localStorage` and `sessionStorage` value for the typed text, so they do not depend on how drafts are stored.

Screenshots: `back-from-files.png`, `new-chat-draft.png`, `phone-375.png`, `other-account.png`, `session-ended.png`, `signed-in-again.png`.

### home-link

Issue #333. Loads `/` as a document, then clicks the `orbit` link in the sidebar at 400 ms latency: from an older chat, from the newest chat, and from a page whose sidebar lists a newer chat. Then it deletes every chat and clicks the link from a draft, which must open a new draft. It records every frame from the click until the target chat shows its composer, and prints a `settled` line with the time and a `requests` line with the RSC requests the click sent.

Pass lines include:

```
PASS from an older chat: lands on the target
PASS from an older chat: the URL never reads /
PASS from an older chat: the main area is never empty
PASS to a newer chat the sidebar lists: lands on the target
PASS with no chats: lands on the target
PASS opening a draft adds no chat row
PASS signed out, / redirects to /login
```

Screenshots: `from-older.png`, `empty-workspace.png`.
### dialog-open-focus

Opens each `DialogContent` dialog at 1440×900, and the artifact dialog on a 390×844 touch screen, the way a user does. It checks that focus lands on the expected control or the dialog itself with no tooltip, and that Escape gives focus back to the button that opened the dialog. Each dialog with no `DialogTrigger` also closes from its **Cancel** or **Close** button, and the next Tab must go where it goes from that button when no dialog opens. Deleting a memory from its confirm checks that focus is not left on the removed row. Evidence goes to `.verify/evidence/dialog-open-focus/`.
Opens each `DialogContent` dialog at 1440×900, and the artifact dialog on a 390×844 touch screen, the way a user does. It checks that focus lands on the expected control or the dialog itself with no tooltip, then records where Escape puts focus. Evidence goes to `.verify/evidence/dialog-open-focus/`.
### thinking-indicator

Sends `[qa:think-slow]` and reads the running animations while the **Thinking** line shows, then presses **Stop** and reads the **Thought** line. It runs at 1280×800 and on a 390×844 touch screen, each with normal and reduced motion. The running line reads Thinking. With normal motion exactly one looping loader runs in the line and in the whole reply, and every loop in the reply is a loader: a busy `OrbitMark` counts once for its three satellite animations, and the `shimmer-text` sweep on the label counts once. With reduced motion nothing in the reply runs for 20 ms or more. After Stop the line shows no `OrbitMark` and no loop.

Pass lines, per view `desktop`, `phone`, `desktop reduced` and `phone reduced` (the loader lines only without reduced motion, the 20 ms line only with it):

```
PASS desktop the running line reads Thinking
PASS desktop exactly one looping loader runs in the Thinking line
PASS desktop every loop in the reply is a loader
PASS desktop exactly one looping loader runs in the reply
PASS desktop reduced nothing in the reply runs for 20 ms or more
PASS desktop the Thought line is still: no OrbitMark and no loop
```

Screenshots: `<view>-thinking.png` and `<view>-thought.png`, with spaces as dashes.

### page-icon

The direct route check asks for `/favicon.ico` over HTTP. The browser check opens `/settings` at 1440×900, watches the head, and presses **New chat**. Next commits `/new` and the draft's first frame with no icon link, so Chrome falls back to `/favicon.ico`. The scenario logs where the head had no icon link. Then it decodes `/favicon.ico` in the page and compares it with `icon.svg` at 32px. The pass limit is a mean channel difference under 4 of 255.
### chat-visits

Seeds a 20-turn `[qa:markdown]` chat through `/api/chat` with the mock provider, then moves between it and **Settings** with the sidebar links, the way a user does in one tab. In each visit it waits until all earlier replies show and sends one message, which the mock answers with a `render_ui` tool call, so the chat's runtime streams a tool call. It then goes to **Settings** and waits until the chat has left the page. After 3 warm-up visits it forces garbage collection through Chrome DevTools Protocol (`HeapProfiler.collectGarbage`) and reads `Runtime.getHeapUsage`. It does that again after 12 more visits, and prints the two heap sizes and the growth per visit. It also counts open stream pipes, through a wrapper around `ReadableStream.prototype.pipeTo` that it adds before the page loads, while the chat is open and after the user leaves it.

When a chat's runtime stays in memory after the user leaves the chat, each visit leaves one more pipe open and 12 visits add 48.4 MB in Chromium, measured in 3 runs (#308). Without that leak, each visit opens one pipe and leaving ends it, and 12 visits added 1.9 to 2.4 MB in 3 runs. The heap check allows 12 MB of growth.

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
PASS direct GET /favicon.ico answers 200
PASS direct GET /favicon.ico is an icon
PASS the draft's head has an icon link
PASS New chat logs no console errors
PASS /favicon.ico decodes as an image in Chrome
PASS /favicon.ico shows the same picture as icon.svg
PASS a chat that streams a tool call opens a stream pipe, and leaving the chat ends it
PASS heap after garbage collection stays flat across chat visits
PASS leaving a chat logs no tool pipeline error
```

### chat-manage and thread-polish

Slice 16's scenarios. `chat-manage` checks draft chats, rename, delete with a five-second undo, and the sidebar footer with the Sign out confirmation. `thread-polish` checks the message fold, touch actions, top-anchored streaming, the Jump to latest strip, artifact cards, code Wrap, palette rows, the phone Prompts sheet, and the Memory page dream status. Both run at 1440×900, 390×844, and 360×740. See [Thread polish](thread-polish.md).

### message-actions

Checks the action buttons under messages at 1280×800 with a mouse resting away from the thread. Earlier messages hide their actions at rest, and Tab reaches each one fully visible. A failed reply keeps **Retry** visible. A touch screen shows every action at rest. Then it sends `[qa:wide-code]` and `[qa:artifact-version]` and checks that Escape, Cancel, and Ctrl+Enter in the reply editor return focus to **Edit reply**, that Escape and Ctrl+Enter in the code editor return focus to **Edit code**, and that Escape in an artifact's code editor returns focus to the card's **Edit code**. In all three editors, Escape with focus on **Cancel** or **Save** closes the editor without saving and returns focus to its opener.

Screenshots: `rest.png`, `first-prompt-copy-focused.png`, `failed.png`, `reply-saved-focus.png`, `code-saved-focus.png`, `touch.png`.
### sidebar-navigation

Issue #320. A 390×844 touch phone runs with that issue's slow profile: CPU ×4, 400 ms latency, 400 kbit/s down and 200 up. It first adds 300 older chats to the account, so the sidebar is as long as a long-used account's, and removes them at the end. It taps each sidebar destination (Settings, Tools, Artifacts, Files, Memory, Admin) and then a chat row to go back, and records every frame from the tap until the page arrives. It also taps the home link, a link to the open page, a waiting row a second time, another row while waiting, and outside the drawer while waiting. Then it runs once with reduced motion, where the drawer may fade but nothing may travel, scale or loop, and once on a desktop. Each navigation prints a `measure` line with its times.
### cue-before-teardown

Issue #466. A tap that starts a navigation shows its wait in the first frame after the tap, and the overlay it tapped closes after that frame. On a 390×844 touch phone with 400 ms of network latency it picks Settings in the command palette opened from the drawer, and deletes the open chat from its row menu. At 1280×800 it picks Files in the palette with Ctrl+K and Enter. A probe records every frame from the tap. Each action has two steps: the wait shows in the first frame (the pressed link's `aria-busy`, or the busy orbit mark for Delete), and the palette or the menu sheet is still open in that frame and closes in a later one. The menu sheet of a delete closes by itself when the chat leaves, so the later frame is the one where it is gone.

```
PASS phone palette Settings: the first frame after the tap shows the wait
PASS phone palette Settings: the palette is still open in that frame and closes after it
PASS phone delete the open chat: the sheet is still open in that frame and closes after it
PASS desktop palette Files: the palette is still open in that frame and closes after it
```

### motion

Sends `[qa:artifact-form] motion` in one chat and makes a second, inactive chat. Then it opens and closes the Share dialog, the model picker, and the chat actions menu. At 1280×800 with a mouse it also opens and closes the Search dialog, and it hovers the Share button, the Search button, the Tools link, and the inactive chat row. At 390×844 on a touch screen it also opens and closes the sidebar drawer and opens the artifact panel. Each run also repeats the steps with `reducedMotion: "reduce"`.

A probe records each animation and transition that starts during a step. It reads `document.getAnimations()` every frame and listens for `animationstart` and `transitionrun`, so an animation shorter than a frame still counts. The curve comes from the running effect: the transition's own easing, or the keyframes' easing for a CSS animation. A step names the animations it expects, such as the overlay `enter` and the `[data-slot=dialog-content]` `enter`, or a transition on the hovered element. It waits until each one has run and no finite animation has run for 5 frames.

With normal motion, each step passes when every expected animation ran and every recorded one runs on one of the prototype's curves: `ease-out`, `ease-out-strong`, `ease-move`, `ease-standard` and `ease-pop` (`proto/core/tokens.css`), or the selection indicator's `linear()` spring. Only the loaders (the mark's satellite `orbit-x`, `orbit-y`, `orbit-z`, `shimmer` and `shimmer-text`) may use another curve. With reduced motion, each expected animation still runs as a fade: nothing loops, no transition moves or scales, and no `enter` or `exit` keyframe keeps any travel, scale or turn in its `--tw-enter-*` or `--tw-exit-*` variables.

The phone artifact panel has no close step, because the panel unmounts at once and plays no exit animation. The desktop artifact panel has no open or close animation.

Pass lines look like these:

```
PASS desktop Share dialog opens: overlay enter + dialog enter seen, all <n> on the prototype's curves
PASS desktop reduced Share dialog opens: overlay enter + dialog enter seen, nothing travels, scales or loops
```

Screenshots: `share-desktop.png`, `share-phone.png`, `share-desktop-reduced.png`, `share-phone-reduced.png`.
### tooltip-refocus

Opens an `[qa:artifact-html]` preview and focuses **Reload** in the artifact toolbar. Then it presses Tab, Shift+Tab, Tab, Tab, Shift+Tab, two animation frames apart, so focus returns to a button while its tooltip is still closing. It runs at 1440×900, at 390×844 with touch, and at 1440×900 with reduced motion. It also checks Escape, hover out and back, and a click on **Reload**. The output lists each tooltip's `data-state` after each key, and every `tooltip.open` event with the tooltips mounted when it fired.

Pass lines include:

```
PASS phone Settings: a cue shows within 100 ms of the tap
PASS phone Settings: the cue stays until the page arrives
PASS phone Settings: the old page never shows alone
PASS phone Settings: nothing shifts
PASS phone link to the open page closes the drawer at once
PASS phone second tap on a waiting row sends no second navigation
PASS phone reduced motion only fades: nothing travels, scales or loops
PASS desktop Settings: a cue shows within 100 ms of the click
```

Issue #334 adds three more ways to leave a page on the same phone. It taps **New chat** in the drawer, picks Settings and then a chat in the palette opened from the drawer's Search, and deletes the open chat from its row menu. Before that delete it deletes the same chat once and taps **Undo** in the drawer while the draft is on its way, and checks that the wait ends on the chat. The cue for the delete is the drawer's busy home link (`a[data-home-link][aria-busy="true"]`, whose wordmark shimmers; before slice 26, the busy orbit mark), because the row leaves at once, and that check has no "nothing shifts" line, because the rows under it move up. The desktop run also clicks **New chat** and picks Files in the palette with Ctrl+K and Enter. The phone run's error check skips 404s for `/favicon.ico`, because a navigation through `/new` drops the icon link (#384).

```
PASS phone New chat: the cue stays until the page arrives
PASS phone palette Settings: the old page never shows alone
PASS phone delete the open chat: a cue shows within 100 ms of the tap
PASS desktop palette Files: a cue shows within 100 ms of the key press
```

The home link has no "cue stays until the page arrives" line. `/` redirects, and Next shows an empty page before it follows the redirect (#333).

Screenshots: `phone-settings-waiting.png`, `phone-settings-arrived.png`.
PASS desktop Reload tooltip is still closing when focus returns
PASS desktop Reload tooltip opens after focus Reload, Tab, Shift+Tab while it was closing
PASS desktop Copy tooltip opens after focus Reload, Tab, Shift+Tab, Tab while it was closing
PASS hover: Reload tooltip reopens when the pointer returns while it was closing
PASS phone Reload tooltip opens after focus Reload, Tab, Shift+Tab while it was closing
PASS reduced-motion Copy tooltip stays open after closing tooltips finish
```

Screenshots: `desktop-reload-returned.png`, `phone-reload-returned.png`, `reduced-motion-reload-returned.png`. Each crops the toolbar right after Tab, Shift+Tab back to **Reload**.

## Gotchas

- The mock counts `fail-first` failures for each prompt text. `retry-stop` adds the time to the prompt, so a second run fails three times again.
- The SDK waits 2 seconds, then 4 seconds, between retries. The **Retry** button shows about 6 seconds after the send.
- Ctrl+K is the palette shortcut on Linux. On a Mac it is ⌘K.

`browse search-tool` checks the web search settings and cards. See [Web search](./web-search.md).
