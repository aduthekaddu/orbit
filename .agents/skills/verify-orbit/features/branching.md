# Branching

Run `node .agents/skills/verify-orbit/verify.mjs launch --mock`, then `doctor` and `browse branches`.

The browser sends a prompt, regenerates its answer, opens the first answer with Previous, and regenerates again to reach `3 / 3`. It sends a follow-up on the third answer, edits the first prompt, and presses Previous on the prompt: the third answer and the follow-up show. Then it reloads. The stored tree keeps both prompts, all three answers, and the follow-up turn. Reload selects the last written branch. Previous on the prompt after the reload shows the same third answer and follow-up, with no chat request. A reply picked after the reload stays picked when the prompt switches away and back. No page request runs during a switch.

<<<<<<< HEAD
From the keyboard, Enter on **Next** or **Previous** in the reply's picker and in the prompt's picker switches the branch and leaves focus in the picker of the message that takes its place. Focus is on the other arrow once the pressed one is disabled, so at `2 / 2` it is on Previous and at `1 / 2` on Next.

The scenario prints only message ids and trigger names from chat requests. It saves `regenerated.png`, `previous.png`, `keyboard-next.png`, `edited.png`, `reloaded.png`, and `mobile.png` under `.verify/evidence/branches/`. The mobile view is 390 by 844. A request with a missing parent link must return 409 and leave the stored tree unchanged.
=======
<<<<<<< HEAD
With the mock, a second chat builds the same tree, edits the first prompt to `[qa:slow] edited`, and reloads while that prompt regenerates. Once the resumed reply is saved, Previous on the prompt shows the newest original answer and its follow-up.

The scenario prints only message ids and trigger names from chat requests. It saves `regenerated.png`, `previous.png`, `edited.png`, `reloaded.png`, `restored.png`, `mobile.png`, `regenerate-reloaded.png`, and `regenerate-restored.png` under `.verify/evidence/branches/`. The mobile view is 390 by 844. A request with a missing parent link must return 409 and leave the stored tree unchanged.
=======
The scenario prints only message ids and trigger names from chat requests. It saves `regenerated.png`, `previous.png`, `edited.png`, `reloaded.png`, and `mobile.png` under `.verify/evidence/branches/`. The mobile view is 390 by 844. A request with a missing parent link must return 409 and leave the stored tree unchanged. Last, in a new chat, the scenario empties a prompt in the inline editor, presses Enter and then Escape, and sends a normal message. That send must return 200: a blank edit must not mark the next message as an edit.
>>>>>>> origin/main
>>>>>>> origin/main

For real-provider proof, start a fresh sandbox without `--mock`. Provide `ORBIT_BASE_URL`, `ORBIT_API_KEY`, and `ORBIT_MODEL` through the environment. Run `drive chat`, then use a fresh sandbox and run `browse branches` against that provider. The scenario connects it with `useProvider` and makes `ORBIT_MODEL` the default. Real-provider prompts ask for one word. Keep the output and picker screenshot in the PR comment.

Run `cleanup` after each server run. Evidence stays on disk.
