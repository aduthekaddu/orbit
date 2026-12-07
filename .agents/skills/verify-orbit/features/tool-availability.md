# Tool availability

This recipe checks that the composer's tools sheet, `/tools`, and `/memory` show the same state for Memory, read from one value, with the next action beside a problem. It switches a mock Ollama between answering and dropping each connection, and it uses the mock provider. It calls no outside service.

## Run

From the repo root, after `npm run build`. The scenario needs a mock Ollama that it can switch, so start one and launch with its URL, as `scripts/qa/ci-e2e.sh browse` does. Keep the same `ORBIT_VERIFY_PORT` through `cleanup`.

```sh
node scripts/qa/mock-ollama.mjs   # prints mock-ollama port=<n>; leave it running
export ORBIT_OLLAMA_URL=http://127.0.0.1:<n>
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs doctor
node .agents/skills/verify-orbit/verify.mjs browse tool-availability
node .agents/skills/verify-orbit/verify.mjs cleanup
```

Without `ORBIT_OLLAMA_URL` the scenario records one failed line and stops. It refuses to start when a Tavily key is saved, because it could not put that key back, and when a memory with one of its three texts exists, because it deletes only the memories it saved, by id. A browser cannot make SQLite fail, so the scenario breaks the sandbox database itself, with `sqlite-vec` loaded: it renames `memories_fts` for a while, as a broken full-text index would read, drops `memories_vec` for a while, and adds a trigger that refuses every new memory, as a full disk would. The mock Ollama's modes are `ok`, `refuse` (drop each connection), and `slow` (answer after 1.5 seconds, longer than Orbit waits for a question). At the end it drops the trigger, renames the index back, creates the vector table again, sets the mock Ollama to answer and runs one Test so the server's Ollama record reads answering, and puts back the SearXNG URL, the Memory switch, and Memory's `tool_status` row as it found them.

## Proof

Read `.verify/evidence/tool-availability/summary.txt`. Every line must be `PASS`.

- With the mock Ollama dropping connections, `[qa:remember] I keep oolong for Sundays` still saves that memory, and `GET /api/memories` lists it with `embedded: false`.
- In that state `/memory` at 1280 by 800 shows Memory as `Text search only`, with no alert, a **Test** button, and a **Setup instructions** link to the README's `#memory-embeddings` section. The **Memory** row on `/tools` shows the same word, **Test**, and link. The Memory row in the **+** popover shows the same word, **Test**, and link, and keeps its switch on.
- That switch turns Memory off and on again, and each change saves with a `PATCH /api/chats/<id>` that answers 200.
- A chat sent in that state gets a reply. Its request to the mock provider carries `remember`, `forget`, the memory instruction, and `I prefer green tea` as a saved note, found by full-text search alone.
- At 375 by 812 with touch, the three places show the same state, and the bottom sheet keeps the switch. Each **Test** and **Setup instructions** is at least 44px tall, and `/memory` and `/tools` do not scroll sideways.
- With the full-text index renamed, **Test** in the popover answers `Memory storage is unavailable.` and turns the row into `Failing` with that reason, keeps the switch, and keeps keyboard focus on the same **Test** button. With the index back, **Test** turns it into `Text search only`, and focus stays on **Test**.
- With the trigger refusing new memories, `[qa:remember] I keep jasmine for guests` saves nothing, the chat shows that `remember` call as failed with `Could not save memory`, and `/memory`, `/tools`, and the popover show `Failing` with that reason and **Test**, and the popover keeps the switch. A chat sent then still carries `remember`, `forget`, the memory instruction, and the saved note. **Test** keeps `Failing` while the trigger is there, and answers `Text search only` once it is gone.
- After a failed **Test** on **Web search** against a closed SearXNG URL, the popover shows Web search with its switch on, `Failing`, `Search is unavailable`, **Test**, and **Configure** to `/admin#search`. A chat sent then still offers `web_search`, and the switch turns it off and on with two `PATCH` answers of 200.
- With the mock Ollama answering after 1.5 seconds, longer than Orbit waits for a question, **Test** on `/memory`, the page after that Test, and the page after a reload all show `Text search only`.
- With `/tools` in one tab and `/memory` in another, both at `Text search only`, **Test** on `/memory` shows `Working` there, and the `/tools` tab shows `Working` once it is shown again, with no reload. Headless Chrome keeps every tab visible, so the scenario sends the `visibilitychange` events a browser sends when a tab is hidden and shown.
- With the mock answering again, **Test** in the popover turns Memory into a bare switch that is on, and focus moves to that switch. The popover's **Tools** link, the sidebar's **Memory** link, and Back twice then show Memory as `Working` on `/tools` and `/memory` and as a bare switch in the chat, with no reload. The memory saved while the mock dropped connections now has `embedded: true`.
- At 375 by 812, **Test** on `/memory` turns `Text search only` into `Working` with no reload while focus stays on **Test**, and `/tools` and the bottom sheet agree.
- Back restores a chat from the router's cache: after a Test sent outside the page changes the server's state, Back to the chat sends no request for it and the sheet's first paint is old, but opening the sheet sends `GET /api/tools` and shows Memory as a bare switch. With the sheet open, a Test in another tab shows `Text search only` in the sheet once the tab is shown again.
- A person who presses **Test** in the sheet and moves focus to the **Tools** link while it runs keeps focus there when the Test takes its button away. The scenario holds the Test's answer until focus has moved.
- Memory off and then on in the popover sends two `PATCH /api/chats/<id>` that answer 200, and the next request carries `remember`, `forget`, the memory instruction, and the saved note.
- With the `memories_vec` table dropped, **Test** answers `Memory storage is unavailable.`, and `/memory` still renders with Memory as `Failing`, its reason, and `Could not read memories.` beside it. With the table back, **Test** passes again and the table holds the vector rows it had, which the scenario saves before it drops the table.
- The scenario leaves the search URL, the Memory switch, Memory's stored `tool_status` row, the index, the vector table, and the triggers as it found them.

Screenshots in `.verify/evidence/tool-availability/`: `memory-limited-desktop.png`, `tools-limited-desktop.png`, `sheet-limited-desktop.png`, `memory-limited-375.png`, `tools-limited-375.png`, `sheet-limited-375.png`, `sheet-failing-desktop.png`, `sheet-web-search-failing.png`, `sheet-ready-desktop.png`, `tools-ready-desktop.png`, `memory-ready-desktop.png`, `memory-ready-375.png`, `tools-ready-375.png`, and `sheet-ready-375.png`.
