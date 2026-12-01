# Phone Back

On a phone, an open bottom sheet holds one history entry, so browser Back closes the sheet and stays in the chat (#336). Run from the repo root after a build, with an empty verification sandbox.

```sh
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs doctor
node .agents/skills/verify-orbit/verify.mjs browse phone-back
node .agents/skills/verify-orbit/verify.mjs cleanup
```

The scenario sends three `[qa:plain]` prompts, the first with a text file, so the chat has a Files row and a Prompts button. At 390 by 844 with touch, it opens `/tools` and then the chat by a client navigation, so the entry before the chat is `/tools`. It checks:

- **Each sheet.** Share, Files, Tools (**+**), the model picker and Prompts each close on Back, and the path stays `/c/<id>`. The next Back reaches `/tools`.
- **Other closes.** After Escape closes Share, one Back reaches `/tools`. After `router.refresh()` with the model picker open, Back still closes it.
- **A link in a sheet.** The file link in Files closes the sheet and opens `/c/<id>?m=<message>`. Back returns to the chat, and the next Back reaches `/tools`.
- **Row menu over the drawer.** Back closes a chat's menu sheet and keeps the drawer open. After **Rename** from that menu, one Back reaches `/tools`.

Back after **Delete** from the phone row menu is covered by `browse chat-manage`. The sidebar drawer itself has no history entry yet, so Back with only the drawer open still leaves the chat.

Proof goes in `.verify/evidence/phone-back/summary.txt`. Post it in the PR thread. Do not commit it.
