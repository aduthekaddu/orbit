# Widgets and tool lines

This recipe checks how a `render_ui` reply, the generated figures and finished tool calls look in Chrome. It uses the local model fixture and the local SearXNG fixture. It calls no provider and no search engine.

## Run

1. `node .agents/skills/verify-orbit/verify.mjs launch --mock`
2. `node .agents/skills/verify-orbit/verify.mjs doctor`
3. `node .agents/skills/verify-orbit/verify.mjs browse widgets`
4. `node .agents/skills/verify-orbit/verify.mjs browse tool-cards`
5. `node .agents/skills/verify-orbit/verify.mjs cleanup`

On macOS, run these inside the Linux Playwright image, because verify-orbit reads `/proc` (#257).

## `browse widgets`

The original eight in the figure style, at 1440 by 900, at 390 wide with touch, and at 390 in the light theme.

- `[qa:all]`: a Card is a titled section with no box or fill, its title 14/600 and its description in `--ink-3`. `42,000` shows in tabular figures. The generated text and code edit in place: a dashed border, solid on focus in the accent, typing and a plain-text paste, Escape, Copy takes the edited code, a reload shows the reply as written, and a share has no field to edit. **Save note** looks different focused than hovered.
- `[qa:tones]`: each callout is a 2 px left rule in `--ink-2`, `--status-warning` or `--status-success`, with no fill and its tone as a hidden word. A change's number is in `--ink-2`; only its arrow takes a status color.
- `[qa:huge]`: the table opens at 12 rows under a plain header with rules only, rows 36 px, the first column held while the rest scroll sideways in their own box. **Show all 220 rows** and **Show fewer** work, and a click on a header sorts.
- `[qa:invalid]`, `[qa:loop]` and `[qa:repeat]` each show one quiet line, "Could not draw this view.", never red and never a disclosure. **Show data** names `elements.card.repeat` and shows the JSON, and closing it gives focus back.
- `[qa:long]` leaves no page-level sideways scroll.
- Replies the code before figures stored (`src/lib/genui/fixtures/legacy/`, written on 9b173e7, seeded by `scripts/qa/seed-figure-thread.ts --legacy`) draw the words that code drew after a reload, and a share of them read signed out shows what that code's share showed.

## Figures (slice 25)

Each runs after `launch --mock` with `browse <name>`. The mock's `[qa:fig-*]` tags are in `scripts/qa/figure-replies.mjs`, from the fixtures in `scripts/qa/fixtures/figures/`.

- `browse figures-frame`: `[qa:fig-line]` draws a figure with its title, caption and the actions Expand, Data and Copy image, no surface. Data shows the 31 rows; Expand shows the chart large; Escape returns focus to each button; Tab from the skip link reaches Expand; Copy image puts a PNG at twice the drawing's size on the clipboard. Reload draws the stored figure; after a reload, a face whose URL redirects to another origin is never read and Copy image says Not copied. A share link draws it for a signed-out reader. With text measuring broken, the figure shows the refused line: on the share page the sentence alone, with no Show data, error or spec; in the chat with Show data. No sideways scroll at 375; at 667 by 375 the dialog's Close is on screen. Each refused tag (`fig-invalid`, `fig-proto`, `fig-proto-child`, `fig-diamond`, `fig-diamond-wide`, `fig-huge-text`, `fig-big-over`, `fig-unused-loop`) is one quiet line, not an alert, not red, with no task over 200 ms; `fig-diamond-ok` and `fig-big` draw; `fig-old` has its one text editable. Reading what Copy image writes: a line chart's copy keeps each line's path, a Parts copy writes its text as the screen shows it ($1,200), and a narrow Parts copy draws every part's name and amount and the total. Last, in a browser context of its own, `fig-log-tiny` (a log scale over 5e-324) is refused with the 1e-12 floor.
- `browse figures-stream`: the end states of a streamed figure. The frame shows within 300 ms of the head and the title within 300 ms of its string closing, busy, with no mark until the spec completes, and keeps its top edge still and its height into the drawing except by what the data decides, once (a bar chart's note, each extra caption line, the narrow Parts list; `figure-shift.mjs`), with no layout shift in the figure or above it (`-slow` tags). The reply's own footer, its Thinking line and action row, sits after the part and moves down whenever the reply grows, so its shifts are printed but not counted. A bar never draws from a cut number (`fig-partial-number`). Four silent seconds change nothing (`fig-line-stall`). Stop, once the title shows, leaves the Stopped line under the title and nothing touches it after; a dropped connection reloads as Stopped (`fig-line-cut`). Admission refusals freeze nothing. A blocked chunk shows "Could not load this chart." with Retry. `[qa:fig-below]` shifts nothing in the thread on reload or on its share page, and the paragraph below the first figure keeps its place in its message from first paint. At 1440 and at 375, each slow tag (`fig-line-short-slow` and `fig-bar-plain-slow`, which nothing in their data lengthens, `fig-line-slow`, `fig-bar-slow`, `fig-bar-note-slow` with its note on the tallest bar, `fig-parts-slow`) holds that rule, and the first two and the wide Parts keep their height exactly; a refusal by admission comes with the end of the run.
- `browse figures-charts`: the line chart's crosshair, tooltip, keys and Linear and Log, and an end label that mutes its line; the bar chart's readout and dimming, by pointer and by keys; Parts' lift and readout, Amount and Share, and its 40 px rows when narrow. At 375 with touch, a tap on a Parts row keeps its part selected and a second tap clears it. `fig-table-sticky`: a long first cell keeps its column to 60% of the box and covers nothing scrolled under it. At 320, the stress set's 24 bars stay inside their bands with no negative hit area, and the long-label line chart's tooltip at its first point stays on screen. `fig-line-one-scale` traces each line once while the pointer moves and shows its end labels when the trace ends.
- `browse figures-a11y`: names, no control inside an image, Data tables, one tab stop per drawing, focus kept through a resize, cues beyond color, live regions, contrast and size in both themes, and reduced motion. Arrow keys on a line chart put the year and its values in a live region; in forced colors a part's name keeps a color apart from its part; reduced motion turned on mid-draw ends the draw-in and shows the end labels at once.
- `browse figures-sizes`: the prototype's size checks (`figure-checks.mjs`) on the gallery and the stress set, after proving the checker fails its three trap pages: containers from 280 to 880, a drag from 880 to 280, a sweep every 8 px, eleven windows with touch at 720 and below, and root sizes 15, 18 and 20 px. It prints the report as a table.
- `browse figures-bytes`: the scripts a figure adds, asked for after its head and not before, none in a new chat or a saved chat with no figure, none among the chat route's first-load chunks in `.next/diagnostics/route-bundle-stats.json`; then MEASURE lines for a saved thread of 30 figures (Earlier messages mounts them all; the scroll runs from the end to the first message) and the largest stream. The chat first takes three turns, so the thread's own map of prompts is loaded before any figure is measured.
- `browse figure-parity`: line, bar and parts beside the numbers in `data/prototype-figures.json` (written by `scripts/parity/extract-figures.mjs`), at 1440 and 375 in Dark and Light.
- `browse figures-real` (not run in CI): a real model on prompts 2, 14 and 6 of the real-model baseline, three runs each, with the acceptance gates. Load the key inside the one command: `bash -c 'set -a; . ~/.orbit-keys.env; set +a; node .agents/skills/verify-orbit/verify.mjs browse figures-real'`.

## `browse tool-cards`

- `[qa:search] orbit` reads "Searching the web", then "Searched the web, 3 sources", closed, with three tiles in at least two colors. Opening the line shows three links with `target="_blank"` and `rel="noopener noreferrer nofollow"`.
- `[qa:remember]` with a 100 character sentence reads "Saved to memory" and previews the text on the line, closed. A click, or a tap at 390 and 360 wide with touch, opens the line to the whole text in its body with the preview hidden, so the text shows once. The body does not cut the text and the page does not scroll sideways. No visible text says `remember`.
- With the SearXNG fixture stopped, `[qa:search] orbit` reads "Search failed" and starts open.
- After a reload, each line keeps its text, its status, and its open or closed state.
- At 360 wide with touch, each line is at least 44px tall and the page does not scroll sideways.
