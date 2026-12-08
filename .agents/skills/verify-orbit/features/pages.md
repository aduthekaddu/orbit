# Pages

Slice 31 builds Settings, Memory, Tools, Files and Admin from one frame, one section pattern and one row pattern, the prototype's settings page. Run from the repo root after a build, on a mock sandbox. `design-pages` and `design-pages-sizes` seed their own data (files, memories, a shared link, a connection with a 100-character label and an approved MCP server) and remove it when they end.

```sh
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs seed-member
node .agents/skills/verify-orbit/verify.mjs browse design-pages
node .agents/skills/verify-orbit/verify.mjs browse design-pages-sizes
node .agents/skills/verify-orbit/verify.mjs cleanup
```

## design-pages

Compares the pages with `data/prototype-core.json` (`pages`, read from `settings.html` by `scripts/parity/extract-prototype.mjs`): lengths within 0.5px, colors within 1 of 255, durations within 5ms.

- For each page at 1440 and 375, in Dark and Light: the column and title, the section margin (56, 44 on a phone), the heading, the row (52 high, 56 on a phone, a hairline above, an 8px or 10px padding, a 16 by 8 gap), the label and the note. One visible title: in the column on a desktop, in the shell's header on a phone. No border on a raised fill (no cards). Every row at least 52 high, 56 on a phone.
- One column of 736px at 1440, 1920 and 2560, centered, on all five pages.
- Status dots in Dark, Dim and Light: 6px, an 8px gap, `--ink-3` when idle, `--status-success`, `--status-warning` or `--status-error` by state, and the word in `--ink-2`.
- A running Test on Memory: the button keeps its width, the row is `aria-busy`, the dot goes neutral and breathes over 520ms, and the result brings its color back over 220ms.
- The exit of the connection (Add, Delete), MCP server (Add, Disconnect), file (Delete) and shared-link (Stop sharing) dialogs: 220ms for a large one, 110ms for a confirm.

Screenshots: `<page>-<width>-<theme>.png` for the five pages, and `tools-testing.png`.

## design-pages-sizes

Widths 320, 375, 390, 480, 768, 1024, 1440, 1920 and 2560, heights 812 and 375, text sizes Medium and Extra large, all five pages with the longest data, a running Test, an open tool panel and an open MCP server. At each size: no sideways scroll, no cut text, no two parts of a row on each other, a 44px hit area for every control on touch, the frame below the header, and every focus ring inside the boxes that clip it.
