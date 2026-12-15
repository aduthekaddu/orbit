# Phone Back

On a phone, the sidebar drawer and each bottom sheet get their own history entry. Back closes the top one and keeps the chat open (#336, #369). Run from the repo root after a build, with an empty verification sandbox.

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
- **Sidebar focus.** Open the drawer with Enter and close it with Escape. Then open it by touch and tap outside or press Back. Each dismissal returns focus to **Open sidebar** in the same chat.
- **Sidebar.** Back closes the drawer and keeps the chat open. The next Back reaches `/tools`. After a tap on **Files** in the drawer, Back returns to the chat with the drawer closed. The next Back reaches `/tools`.
- **Row menu over the drawer.** Back closes the menu and keeps the drawer open. After **Rename**, Back closes the drawer and stays in the chat. The next Back reaches `/tools`.
- **Without the Navigation API.** The scenario removes `window.navigation` before the page loads. It opens the saved chat from **Tools** and presses Back from the row menu. Following **Files** and going back once, or tapping outside the drawer, leaves the chat open. In both cases the next Back reaches `/tools`.

Run `browse sidebar-navigation` to check the wait for a slow link and `browse chat-manage` to check Back after **Delete**.

Proof goes in `.verify/evidence/phone-back/summary.txt`. Post it in the PR thread. Do not commit it.
