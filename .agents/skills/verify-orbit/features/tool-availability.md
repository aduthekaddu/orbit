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

Without `ORBIT_OLLAMA_URL` the scenario records one failed line and stops. It refuses to start when a Tavily key is saved, because it could not put that key back. At the end it sets the mock Ollama to answer, puts back the SearXNG URL and the Memory switch, deletes its chat and its `I prefer green tea` memory, and checks that Memory is not left `Failing`.

## Proof

Read `.verify/evidence/tool-availability/summary.txt`. Every line must be `PASS`.

- With the mock Ollama dropping connections, `/memory` at 1280 by 800 shows Memory as `Failing` with `Ollama is unreachable` as an alert, a **Test** button, and a **Setup instructions** link to the README's `#memory-embeddings` section. The **Memory** row on `/tools` and the Memory row in the **+** popover show the same word, reason, **Test**, and link. The popover row has no switch.
- A chat sent in that state gets a reply. Its request to the mock provider carries no `remember`, no `forget`, no memory instruction, and no saved notes.
- At 375 by 812 with touch, the three places show the same state. Each **Test** and **Setup instructions** is at least 44px tall, and `/memory` and `/tools` do not scroll sideways.
- After a failed **Test** on **Web search** against a closed SearXNG URL, the popover shows Web search as `Failing` with `Search is unavailable`, **Test**, and **Configure** to `/admin#search`, and no switch.
- With the mock answering again, **Test** in the popover turns Memory back into a switch that is on, and focus moves to that switch. The popover's **Tools** link, the sidebar's **Memory** link, and Back twice then show Memory as `Working` on `/tools` and `/memory` and as a switch in the chat, with no reload.
- At 375 by 812, **Test** on `/memory` turns `Failing` into `Working` with no reload while focus stays on **Test**, and `/tools` and the bottom sheet agree.
- **Test** on `/tools`, reached from a chat by the sidebar link, then Back to that chat, shows Memory as a switch again. Back restores the chat from the router's cache, so this checks that a Test refreshes it.
- Memory off and then on in the popover sends two `PATCH /api/chats/<id>` that answer 200, and the next request carries `remember`, `forget`, the memory instruction, and the saved note.

Screenshots in `.verify/evidence/tool-availability/`: `memory-failing-desktop.png`, `tools-failing-desktop.png`, `sheet-failing-desktop.png`, `memory-failing-375.png`, `tools-failing-375.png`, `sheet-failing-375.png`, `sheet-web-search-failing.png`, `sheet-ready-after-test-desktop.png`, `tools-ready-desktop.png`, `memory-ready-desktop.png`, `memory-ready-375.png`, `tools-ready-375.png`, and `sheet-ready-375.png`.
