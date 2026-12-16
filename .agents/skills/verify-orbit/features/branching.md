# Branching

Run `node .agents/skills/verify-orbit/verify.mjs launch --mock`, then `doctor` and `browse branches`.

The browser sends a prompt, regenerates its answer, opens the first answer with Previous, and regenerates again to reach `3 / 3`. It sends a follow-up on the third answer, edits the first prompt, and presses Previous on the prompt: the third answer and the follow-up show. Then it reloads. The stored tree keeps both prompts, all three answers, and the follow-up turn. Reload selects the last written branch. Previous on the prompt after the reload shows the same third answer and follow-up, with no chat request. A reply picked after the reload stays picked when the prompt switches away and back. No page request runs during a switch.

From the keyboard, Enter on **Next** or **Previous** in the reply's picker and in the prompt's picker switches the branch and leaves focus in the picker of the message that takes its place. Focus is on the other arrow once the pressed one is disabled, so at `2 / 2` it is on Previous and at `1 / 2` on Next.

With the mock, send `[qa:plain] count`, reload and press **Regenerate** twice. Repeat with `[qa:slow] count`, pressing **Stop** after `word2` on each reply. In both chats the picker must show `2 / 2` and then `3 / 3` before another reload. **Previous** twice opens the original reply. **Next** twice returns to the newest reply. Neither action sends a request. Reload keeps `3 / 3`.

In another mock chat, send a prompt and regenerate its answer once. Send a follow-up on the second answer. Edit the first prompt to `[qa:slow] edited`. Regenerate the edited prompt's reply and reload after `word3` appears. Once the resumed reply is saved, **Previous** on the prompt shows `2 / 2` and the follow-up without sending a request.

A request with a missing parent link must return 409 and leave the stored tree unchanged. A blank edit closed with Escape must leave the next send as a normal message with a 200 response.

The scenario prints only message ids and trigger names from chat requests. Screenshots go under `.verify/evidence/branches/`, including `completed-*.png` and `stopped-*.png` for the live counts, original reply and reload. The mobile view is 390 by 844.

For real-provider proof, start a fresh sandbox without `--mock`. Provide `ORBIT_BASE_URL`, `ORBIT_API_KEY`, and `ORBIT_MODEL` through the environment. Run `drive chat`, then use a fresh sandbox and run `browse branches` against that provider. The scenario connects it with `useProvider` and makes `ORBIT_MODEL` the default. Real-provider prompts ask for one word. Keep the output and picker screenshot in the PR comment.

Run `cleanup` after each server run. Evidence stays on disk.
