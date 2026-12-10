# Artifact design

Run from the repo root after a build, with the mock provider:

```sh
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs doctor
node .agents/skills/verify-orbit/verify.mjs browse design-artifacts
node .agents/skills/verify-orbit/verify.mjs browse design-artifacts-sizes
node .agents/skills/verify-orbit/verify.mjs browse design-artifacts-library
node .agents/skills/verify-orbit/verify.mjs cleanup
```

`design-artifacts` seeds one artifact with three versions of a long page (a regenerate and an edited prompt, then `PATCH` on each message) and a second chat with an SVG artifact. It compares the card, the panel, the phone sheet and the library with the numbers `scripts/parity/extract-prototype.mjs` read from the core prototype into `data/prototype-core.json`. Each step names the app element and the prototype part it follows. Lengths are compared within 0.5 px, colors within 1 of 255, durations within 5 ms and curves within 0.001. It also checks that no computed color equals `--accent` on the card, the panel or a library row at rest, that the open row has no `::before` mark, that exactly one animation loops while a card streams, that the sheet comes in over `--dur-5` and goes out over `--dur-4`, that no `OrbitMark` is drawn, and that the diff tints keep 4.5:1 for text and gutter in Dark, Dim and Light.

`design-artifacts-sizes` sweeps the card, the panel on each tab (Diff with a long unchanged run), rename, an 80 character title and the 375 high sheet over widths 320 to 2560 at heights 812 and 375 and the `md` and `xl` text sizes, then checks the 44 by 44 hit area on a coarse pointer. `design-artifacts-library` does the same for the library with no rows, one row, 40 rows and a failed load (the search answer is made up in the page), for an account with no artifacts, and on a coarse pointer. A step passes when the page never scrolls sideways, nothing sticks out of the window, no text is cut without an ellipsis, a label fits its control and no two controls in a row overlap. The helpers are in `artifact-kit.mjs`.

Evidence goes to `.verify/evidence/design-artifacts/`, `design-artifacts-sizes/` and `design-artifacts-library/`.
