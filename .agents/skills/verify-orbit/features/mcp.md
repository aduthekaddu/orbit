# MCP servers

This recipe walks Slice 23's remote MCP servers in Chrome: add a server, review its tools, set Off, Ask or Always, answer approval cards, revoke pending calls, and tell an unsent call from a lost outcome. It uses the mock provider and a loopback MCP fixture. It calls no real service.

## Run

From the repo root, run these commands after `npm run build`.

```sh
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs doctor
node .agents/skills/verify-orbit/verify.mjs browse mcp
node .agents/skills/verify-orbit/verify.mjs cleanup
```

Run `cleanup` after a failed run too.

The scenario starts `startMockMcp({ generic: true })` from `scripts/qa/mock-mcp.mjs` and closes it in `finally`, even when a check fails. The sandbox runs in Personal mode, so the admin may reach the loopback fixture. Before it starts and when it ends, the scenario deletes any `Fixture server` or `OAuth fixture` row left by an earlier run on the same sandbox. That is setup, so it uses `page.request`. Every choice the plan asks a user to make is a click: **Add server**, **Test connection**, **Approve tool list**, the Off, Ask and Always selector, **Allow once**, **Deny**, **Continue** when the card offers it, **Disconnect**, **Sign in**, and the server's switch under **+** in the composer. `GET /api/chats/<id>` and `GET /api/mcp/servers` are read only as evidence.

Orbit refuses a second **Test connection** of one server within 10 seconds and shows "Wait a moment before testing again." The scenario then clicks again once a second, as a user would.

## Counters

Each step that follows a choice ends with the fixture's counters read before the click and after the state settled:

```
[before calls=<n> deletes=<n> note=<present|deleted>; after calls=<n> deletes=<n> note=<present|deleted>]
```

`calls` counts every `tools/call` the fixture received, `deletes` counts those for `delete_note`, and `note` is the fixture note that a received deletion removes. Steps with no choice print the counters once. The harness keeps a detail only on a failed line, so the counters sit in the step name.

## Proof

Require every printed check to pass. In order:

1. **Add and review.** **Add server** with a bearer token saves the row with `authSet` and no fixture request. `GET /api/mcp/servers` never holds the token. **Test connection** lists `echo`, `delete_note` and `inject` with no `tools/call`. The review shows each description and schema, the **Destructive** hint on `delete_note`, and the origin with its port. A `[qa:mcp-registry]` chat before approval answers `[]`. **Approve tool list** shows all three tools on Ask. `echo` on Always runs once from `[qa:mcp]` with no Allow once button. `echo` on Off is gone from the next `[qa:mcp-registry]` answer.
2. **Answer a card.** `[qa:mcp-delete]` shows a waiting card with `http://127.0.0.1:<port>`, `delete_note` and `{"id": "1"}`. A reload keeps it waiting, the note present and `deletes=0`. **Deny** shows **Denied**, the model answers `Fixture turn finished.`, and a reload keeps **Denied** and the note. A second `[qa:mcp-delete]` opens in a second tab, and **Allow once** is clicked in both tabs in one `Promise.all`. The chat holds one reply, that reply shows **Succeeded**, the fixture received one deletion, and both tabs show **Succeeded** after a refresh.
3. **Revoke.** With the note reset, a waiting card expires as **Permission changed** when `delete_note` moves from Ask to Always, also after a reload, and the counters stay put. The tool goes back to Ask. A waiting card shows **Turned off in this chat** after the server's switch goes off under **+**, and stays expired once it is back on. A waiting card shows **Disconnected** after **Disconnect**. After the server is added, tested and approved again, the old card still has no Allow once, and only a new `[qa:mcp]` proposal runs. `setCatalog("changed")` and **Test connection** show **Changed**, the next `[qa:mcp-registry]` answers `[]`, and the review tags `inspect_note` **Added** and `echo` **Changed**. After approval `inspect_note` is on Ask.
4. **Untrusted output and delivery.** With `inject` on Always and `delete_note` on Ask, `[qa:mcp-inject]` runs `inject`. Its output shows `"untrusted": true` and the fixture text as plain text with no link, image, script or frame, and its suggestion becomes a new Ask card for `delete_note`. **Deny** leaves `deletes` unchanged. With `setDelivery("fail-list")`, **Allow once** on a fresh deletion shows **Failed before sending** and the fixture receives no call. With delivery restored, **Test connection** passes. With `setDelivery("drop")`, **Allow once** on a fresh deletion shows **Outcome unknown — check the remote service before trying again** and the fixture received exactly one more deletion. A reload keeps both statuses.
5. **OAuth and phones.** **Add server** with OAuth, then **Sign in**, follows the fixture issuer's redirect to Orbit's callback and back to `/tools`. `tokenRequests()` rises by 1, and **Test connection** reports 3 tools. The Tools review and a waiting card fit 360×740 and 390×844 with `document.documentElement.scrollWidth <= innerWidth`.
6. **Retry.** Answer fresh Ask cards on desktop and in a touch context at 390×844. Reload before and after each decision. Replay the captured Continue request and check that it adds no reply or call. Click **Regenerate** on an Always result and check that it adds one reply and one call. Replay its captured request and check that both counts stay put.

## Screenshots

They land in `.verify/evidence/mcp/`. Desktop shots are 1280×800.

- `review.png`: the first tool list review.
- `pre-call.png`: the waiting `delete_note` card with origin and arguments.
- `denied.png`: the card after **Deny** and the model's answer.
- `two-tab-success.png` and `two-tab-second.png`: both tabs after the race, each showing **Succeeded**.
- `expired.png`: **Permission changed**.
- `turned-off.png`: **Turned off in this chat**.
- `disconnected.png`: **Disconnected**.
- `changed-review.png`: the review of the changed list.
- `inject.png`: the `inject` output and the new Ask card.
- `failed-before-sending.png` and `unknown.png`: the two delivery failures.
- `oauth.png`: the OAuth server after sign-in and test.
- `mobile-360-tools.png`, `mobile-390-tools.png`, `mobile-360-card.png` and `mobile-390-card.png`: the Tools review and a waiting card on phones.

## Covered elsewhere

`scripts/qa/mcp-turn1.test.mjs` is the opt-in acceptance suite. Run it from the repo root after `npm run build`:

```sh
node --import ./scripts/test-data-dir.mjs --test scripts/qa/mcp-turn1.test.mjs
```

It covers what this walk does not repeat:

- A second account cannot list, test, edit, approve or resume the first account's servers and calls ("isolation").
- Public-only policy refuses the loopback fixture for a team member and in community mode, redirects stop, and the bearer stays scoped to its server ("network and credentials").
- A replayed original Send after an Orbit restart does not dispatch again ("duplicate dispatch"), and replay after a failed or lost delivery keeps the counts ("delivery").
- OAuth state binds to the session and a code exchanges once ("OAuth callbacks").
- Revocation while preflight holds `tools/list` leaves the call unsent ("revocation at the preflight boundary").

The plan's Turn 3 names the added tool `export_all`. The fixture adds `inspect_note`, so this recipe checks that name.
