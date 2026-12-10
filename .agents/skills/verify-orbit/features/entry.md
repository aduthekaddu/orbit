# Entry pages

Slice 32 builds sign in, sign up, invite, the first run, the public share page, the not-found pages and the Share dialog's panel from the parts `docs/slices/32.md` names. Run from the repo root after a build, on a mock sandbox. Both scenarios seed their own data through `entry-kit.mjs` (a shared chat with a file, a code block, a figure and a long title), switch the hosting mode each first-run screen needs, and put the instance back in Personal mode at the end. Personal mode takes one account, so they remove the seeded member `member@orbit.local` first; a later scenario that needs it signs it in again, which seeds it again.

```sh
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs browse design-entry
node .agents/skills/verify-orbit/verify.mjs browse design-entry-sizes
node .agents/skills/verify-orbit/verify.mjs cleanup
```

## design-entry

Compares the screens with `data/prototype-core.json` (`entry`, read by `scripts/parity/extract-prototype.mjs` from `chat.html`, `settings.html` and `empty.html`): lengths within 0.5px, colors within 1 of 255.

- Sign in at 1440 in Dark and Light: the wordmark, the 22/28 title, one 360px column with no second pane, no drawing, 40px fields under 14/20 labels, the ink submit (no accent, the 86% hover mix), the secondary link 16px under it, and no request to another origin.
- A held sign-in: `aria-disabled` with its name, the label's shimmer the one loop (none under reduced motion), no transparent text, then the failure line (14/20, no box, 12px over the submit).
- Invite not valid with signup open: Sign in in ink and Create account neutral, full width, 40px, 12px apart.
- First run (a Community member with no connection): the 480px column 28px under the header, two kind rows (hairline, caret, hover fill), and for each kind Back above the fields, at most two fields before Add a name and one more after, and Add at the right.
- The share page: the 48px bar with the wordmark and a hairline that shows after a scroll, the 736px column, the title and meta, the bubble, the file line, the code head, 96px under the last turn, and no request to another origin.
- Not found and Link not available: no numeral and nothing over 28px, the title, Back to chats 24px under it, and the sentence 8px under it with no link.
- The Share panel: the status word in ink at 550 with its 6px dot, the 32px mono link well, Stop sharing in error text on the neutral fill, no OrbitMark and no accent.

Screenshots: `sign-in-1440-<theme>.png`, `sign-in-pending-*.png`, `sign-in-failed.png`, `invite-not-valid-1440-dark.png`, `first-run-*.png`, `share-1440-dark.png`, `not-found-1440-dark.png`, `link-not-available-1440-dark.png` and `share-dialog-1440-dark.png`.

## design-entry-sizes

Widths 320, 375, 390, 480, 768, 1024, 1440, 1920 and 2560, heights 812 and 375, text sizes Medium and Extra large, on Provider unavailable, sign in, the share page, both not-found pages, sign up with a long error, invite not valid, first run step one, step two of each kind with a long error, and Choose a model with 40 more models. Each screen loads once per pointer (touch up to 768) and is resized in place. At each size: no sideways scroll, no cut text, the column no wider than 360 (entry), 480 (first run) or 736 (share) at Medium and never within 16px of the edge, a 44px hit area for every control on touch, and at 320 and 1440 each focus ring inside every box that clips it.

Screenshots: `<screen>-375.png` and `<screen>-1440.png`.
