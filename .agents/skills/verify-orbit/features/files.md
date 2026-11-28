# Files

Slice 20 attaches images, PDFs, and text files to a prompt, stores them per account, and lists them in each chat and on `/files`. Run from the repo root after a build, with an empty verification sandbox.

```sh
node .agents/skills/verify-orbit/verify.mjs launch --mock
node .agents/skills/verify-orbit/verify.mjs doctor
node .agents/skills/verify-orbit/verify.mjs browse files
node .agents/skills/verify-orbit/verify.mjs cleanup
```

The mock's default model, `mock-genui`, lists text, image, and PDF input; `mock-reasoner` lists images only, and `mock-text` lists text only. `[qa:files-echo]` answers with the number of images, PDFs, and attachment notes the request carried. For a file-bearing request, `.verify/mock-requests.jsonl` keeps the part types, counts, and SHA-256 digests, never the bytes or the attachment text.

It checks, at 1280 by 800:

- **Paste, drop, pick.** A pasted file, a file dropped on the composer form, and one chosen with **Attach files** each show a chip with the file name. Enter sends a file-only prompt and a mixed prompt, each with one canonical `/api/files/<uuid>` part.
- **Mixed paste.** Paste text and an image together. The text replaces the selection and the image gets a chip. A file-only send keeps the filename punctuation in the sidebar title.
- **Failure and Retry.** With the first upload answering 503, the chip shows **Retry** and **Remove**, the typed prompt stays, Send is disabled, and Enter sends nothing. **Retry** sends the same `uploadKey` and the chip becomes ready. **Remove** clears it and keeps the prompt.
- **Search.** An earlier response cannot replace the loading state while Files waits to send the new query.
- **Files panel.** A saved chat with no files still has **Files**. Its desktop panel opens inside the viewport without blurring the chat, and Escape returns focus to **Files**.
- **Proxy limits.** An exact 10 MiB PDF upload through the running server gets a receipt of that size, and a chunked limit-plus-one upload gets 413.

Proof goes in `.verify/evidence/files/summary.txt`. Post it in the PR thread. Do not commit it.
