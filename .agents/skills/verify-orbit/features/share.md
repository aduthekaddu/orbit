# Share links

Slice 22 lets a chat owner preview the selected branch, publish a frozen read-only copy at one unguessable URL, update it at the same URL, let it expire, and revoke it from the chat or Settings. Run from the repo root after a build, with an empty verification sandbox.

```sh
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs doctor
node .agents/skills/verify-orbit/verify.mjs seed-member
node .agents/skills/verify-orbit/verify.mjs browse share
node .agents/skills/verify-orbit/verify.mjs cleanup
```

The scenario builds one synthetic chat through the UI. It attaches a text file for `[qa:files-echo]`, approves one echo call with **Allow once** on a loopback MCP fixture for `[qa:mcp-share]`, and asks `[qa:share-mix]` for reasoning, a widget with a Button note, a Markdown image, and an HTML artifact. `scripts/qa/share-fixture.mjs` holds the private markers. They appear only in fields a share must leave out: the file name and body, reasoning, the MCP tool input and output, and the MCP server label. The owner's email and the chat's internal message IDs count as markers too. The scenario regenerates the last reply, then selects the earlier version, so the shared leaf is not the chat head.

It checks, at 1280 by 800 and on phones at 390 by 844 and 360 by 740:

- **Preview, then publish.** Share previews the selected leaf with the omitted counts, the file and tool chips, the widget and the artifact, and no link. A rename in a second tab makes **Create link** answer 409 and refresh the preview, and SQLite still has no row. The second **Create link** stores the refreshed preview's bytes, whose SHA-256 is the preview hash.
- **Readers.** Signed out, the owner, and the seeded member see the same page with the default appearance, even though the owner chose the light theme. The page answers 200 with a fresh nonce, a frame-src for this share only, noindex, no-referrer, no-store and nosniff. It sets no cookie, sends no `/api` request, raises no CSP violation, and holds no marker in its HTML or hydration payload. The member lists no shares and gets 404 for the owner's preview, publish and revoke. A cross-site PUT gets 403, and signed-out `/settings` still redirects to `/login`.
- **Artifact frame.** The public card loads `/s/<token>/frame/0` with `sandbox="allow-scripts"`, and its button works. Inside the frame, cookies, storage and the parent DOM are unreachable. A direct navigation to the frame answers 404. A Markdown image renders as a link and starts no fetch.
- **Same URL.** The published copy stays unchanged while the owner previews another branch. A stale **Update link** keeps the old copy, URL and expiry. The next **Update link** with **1 day** replaces the copy, title and frame at the same URL.
- **End of life.** The row ages by one day and one second in SQLite, then the page and frame answer 404 and Settings shows **Expired**. The backend tests cover the exact boundary with a fixed clock. **Update link** renews the same URL. **Revoke** in Settings and **Revoke link** in the chat each answer 204. Recreating gives a different token, and the revoked token stays 404. Deleting the chat, or the account that owns a share, makes its page and frame 404.

Screenshots mask the share URL through `data-evidence-redact`, and the summary writes `<token>` in place of a token. Proof goes in `.verify/evidence/share/summary.txt`. Post it in the PR thread. Do not commit it.
