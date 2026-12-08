# Roadmap

Orbit is a self-hosted chat app, shaped like ChatGPT or Claude, that runs on your own machine. This page lists what Orbit is for, what has shipped, and what comes next. Each planned slice links to a build plan in [`docs/slices/`](slices/README.md).

## Goals

- Stream a conversation against any OpenAI-compatible endpoint, or against the Anthropic API from slice 17. To change provider, you change a base URL, a key, and a model id.
- Keep every account, chat, and setting in one SQLite file on your machine. Orbit does not depend on a hosted chat platform.
- Keep the provider API key on the server. The browser only learns whether a key is set.
- Serve one person by default. The admin can host Orbit for a team or for a community ([ADR 0002](adr/0002-several-users.md)).
- Add tools as adapters behind the same chat, not as a new backend.

## Non-goals

- A hosted service. You run Orbit yourself.
- A mobile app. The web app works on a phone.

## Slices

| # | Slice | What a user gets | Status |
| --- | --- | --- | --- |
| 1 | [Walking skeleton](slices/01.md) | Sign up, set a provider, stream a chat that survives reload. | Shipped |
| 2 | [Generative UI](slices/02.md) | The model can answer with cards, tables, and metrics. | Shipped |
| 3 | [Chat polish](slices/03.md) | Starter prompts, fixes from issue #11, and no lost text after retry and stop. | Shipped |
| 4 | [Branching](slices/04.md) | Edit and regenerate keep the old version. Arrows switch between versions. | Shipped in #17 |
| 5 | [Artifact panel](slices/05.md) | HTML, SVG, and React code from the model runs in a side panel. | Shipped in #18 |
| 6 | [Titles and history search](slices/06.md) | Short model-written titles. ⌘K finds any message. | Shipped in #19 |
| 7 | [Web search](slices/07.md) | The model searches through SearXNG or Tavily and cites sources. | Shipped in #20 |
| 8 | [Code sandbox](slices/08.md) | The model runs Python or JavaScript in a locked-down container. | Shipped in #21 |
| 9 | [GitHub](slices/09.md) | The model reads your repositories, issues, and pull requests. | Shipped in #56 |
| 10 | [Memory](slices/10.md) | Orbit remembers facts across chats. A page lists and edits them. | Shipped in #55 |
| 11 | [Dreaming](slices/11.md) | A nightly job turns the day's chats into memories. | Shipped in #57 |
| 12 | [Deploy](slices/12.md) | Reach Orbit from anywhere behind Cloudflare Access. | Shipped in #58 |
| 13 | [Replies that survive a dropped connection](slices/13.md) | A reply keeps generating and saving when the phone drops the connection, and thinking shows a timer. | Shipped in #256 |
| 14 | [Reading foundation and appearance](slices/14.md) | Larger text, a narrower reading column, dark, dim, light, and system themes, and settings for text size, font, and width. | Shipped in #261 |
| 15 | [Widgets and tool cards](slices/15.md) | Generated UI and tool results read as part of the reply, with real color and formatted numbers. | Shipped in #263 |
| 16 | [Messages, artifact cards, phone fixes, rename and delete](slices/16.md) | Long messages collapse, artifacts get a card and a themed preview, phone layouts stop clipping, and chats can be renamed and deleted. | Shipped in #273 |
| 17 | [Model and effort in the chat, plus Anthropic](slices/17.md) | Pick the model and effort for each chat from the composer. Add an Anthropic key. | Shipped in #264 |
| 18 | [Accounts and hosting modes](slices/18.md) | Host Orbit for yourself, a team, or other people, with invites and per-user data. | Shipped in #279 and #281 |
| 19 | [Tools page and tools sheet](slices/19.md) | Test every tool from one page, and switch tools on or off for a chat. | Shipped in #286 |
| 20 | [Files](slices/20.md) | Attach files to a chat, and find, download, or delete them later. | Shipped in #294 |
| 21 | [Artifacts page](slices/21.md) | Find, rename, download, and compare versions of every artifact. | Shipped in #287 |
| 22 | [Share links](slices/22.md) | Share a read-only snapshot of a chat, then update or revoke it. | Shipped in #302 |
| 23 | [Remote MCP servers](slices/23.md) | Connect outside tool servers, and approve each tool before it runs. | Shipped in #293 |
| 24 | [Design system](slices/24.md) | New colors, fonts, motion, and building blocks across the app, with every saved preference kept. | Shipped in #458, #463 and #472 |
| 25 | [Generated figures](slices/25.md) | The model draws colored, interactive charts, diagrams, lessons, quizzes, and comparisons inside a reply. | 25a shipped in #484; 25b and 25c planned |
| 33 | [Speed pass](slices/33.md) | Taps that show their cue at once, less script on a chat page, and a thread that stays smooth while a long reply streams. | Planned |
| 34 | [Skills](slices/34.md) | Install your own skills from a GitHub repository or a ZIP file. The model loads a skill when a task matches, and `/` forces one. | Planned |
| 35 | [Personalization](slices/35.md) | Custom instructions and response styles that apply to every new reply, with a switch to turn them off and a per-chat style. | Planned |
| 36 | [Pin and archive chats, then Projects](slices/36.md) | Pin and archive chats. Then group chats, files and standing instructions in a project. | Planned |
| 37 | [Deep research](slices/37.md) | The model reads full web pages and cites them with numbered sources. Research mode runs many steps in the background and writes a cited report. | Planned |
| 38 | [Model council](slices/38.md) | Ask two to four models the same question and read one synthesis from a chair model, with each model's progress and full answer one click away. | Planned |
| 39 | [Learn step by step](slices/39.md) | A study mode that teaches one step at a time with figures and quizzes, shows an outline, and ends with flashcards. | Planned |
| 40 | [Past chats](slices/40.md) | The model can search and read your earlier chats, and `@` attaches a chat to a message. | Planned |
| 41 | [Tasks and automations](slices/41.md) | Prompts that run on a schedule with no browser open, with results in the task's own chat. The model can propose a task for you to approve. | Planned |
| 42 | [Reuse saved files, and documents you can keep editing](slices/42.md) | Attach a saved file to another chat, edit Markdown documents in the artifact panel, and let the model patch an artifact instead of rewriting it. | Planned |
| 43 | [Data-analysis sandbox](slices/43.md) | Code runs can read the files in a chat, use a fixed set of data packages, and return charts and files. | Planned |
| 44 | [Temporary chat, a context meter, and compaction of long chats](slices/44.md) | A chat that leaves no trace, a meter for how full the model's context is, and compaction of long chats. | Planned |
| 45 | [Image generation and voice](slices/45.md) | Make images from a prompt, dictate a message, and listen to a reply. | Planned |
| 46 | [Message limit in the composer, and attach as file](slices/46.md) | The composer shows the limit before Send and can turn a long paste into an attached text file. | Planned |
| 47 | [First run: a named provider and a default model](slices/47.md) | Pick a provider by name, paste a key, and start chatting with a default model. | Planned |
| 48 | [Wide tables: Expand, sort and copy as CSV](slices/48.md) | Open a wide table in a large view, sort a column, and copy or download it as CSV. | Planned |

Between slices 2 and 3, two pull requests shipped without a slice number: the design system (#3) and inline editing (#5).

## Issue #11

[Issue #11](https://github.com/aduthekaddu/orbit/issues/11) compares Orbit with ChatGPT and Claude. This table shows where each item lands.

| Item | Where |
| --- | --- |
| Stop button while streaming | Shipped in #2 |
| Edit a sent message | Shipped in #17 with version history. |
| Branch from any point | Shipped in #17 |
| Suggested prompts on an empty chat | Shipped in #16 |
| Palette stays open, Esc, short-screen Save, duplicate "New chat" | #16 shows `Untitled` for an untitled chat. The palette and Save did not reproduce. |
| Placeholder text | Shipped in #16 |
| Artifacts | Shipped in #18 |
| Smart titles and full-text search | Shipped in #19 |
| A first-run hint for ⌘K | Not planned. The project avoids helper text. |
| Projects and styles | Planned in slices 36 and 35 |
| Personas | Not planned yet |

## Later

These items have no slice yet:

- Write tools for GitHub, behind an approval step in the chat.
- Live output from the code sandbox while it runs.
- Checking the Cloudflare Access token inside Orbit.
