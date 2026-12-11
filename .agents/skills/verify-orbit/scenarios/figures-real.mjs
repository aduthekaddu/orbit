import fs from "node:fs";
import path from "node:path";
import { settled } from "../figure-kit.mjs";

// A real model against the figure contract: each built figure, on its fixed prompt from the real-model baseline, three
// runs each. FIGURES_REAL_ONLY (a comma list such as StateMachine,Flow) runs some of them. Not run in CI. Needs ORBIT_BASE_URL, ORBIT_API_KEY and ORBIT_MODEL in the environment, loaded inside
// the one command that runs it; nothing here prints them.
// Gates (set before scoring): each figure accepted on the first call in at least 2 of 3 runs; first-call refusals in all
// runs at most 3 of 17 of the baseline's rate (18%); no shipped figure drawn as an artifact in 2 of 3 runs.
const PROMPTS = [
  { figure: "Chart line", n: 2, text: "Show me how compound interest grows 10,000 dollars over 30 years at 4%, 7% and 10%." },
  { figure: "Chart bar", n: 14, text: "I have these quarterly sales: Q1 120k, Q2 135k, Q3 98k, Q4 160k. What stands out?" },
  { figure: "Parts", n: 6, text: "Break down a monthly budget of 3,200 dollars: rent 1,200, food 450, transport 180, savings 500, fun 250, utilities 160, other 460." },
  { figure: "StateMachine", n: 5, text: "What are the states of an order in an online shop, from cart to delivered or refunded? Draw it." },
  { figure: "Flow", n: 10, text: "Show the architecture of a typical web app: browser, CDN, load balancer, app servers, cache, database, queue, workers." },
  { figure: "Sequence", n: 3, text: "Explain how the TCP three-way handshake works, visually." },
  { figure: "Steps", n: 4, text: "Teach me binary search step by step. I learn best by seeing it happen." },
  { figure: "Quiz", n: 8, text: "Quiz me on the causes of World War I. Five questions, one at a time." },
  { figure: "Flashcards", n: 17, text: "Make flashcards for the 10 most common Spanish verbs." },
  { figure: "Compare", n: 11, text: "Summarize the pros and cons of SQLite vs Postgres for a small self-hosted app." },
  { figure: "Timeline", n: 15, text: "Timeline of the Apollo program from 1961 to 1972." },
  { figure: "Plot", n: 9, text: "Plot y = sin(x) and y = sin(2x) from 0 to 2π and explain the difference." },
].filter((prompt) => !process.env.FIGURES_REAL_ONLY || process.env.FIGURES_REAL_ONLY.split(",").includes(prompt.figure));
const RUNS = Number(process.env.FIGURES_REAL_RUNS ?? 3);

function rootType(spec) {
  const element = spec?.elements?.[spec?.root];
  if (!element) return null;
  return element.type === "Chart" ? `Chart ${element.props?.kind}` : element.type;
}

export default async function figuresReal({ page, origin, useProvider, step, shot }) {
  const { ORBIT_API_KEY, ORBIT_BASE_URL, ORBIT_MODEL } = process.env;
  if (!ORBIT_API_KEY || !ORBIT_BASE_URL || !ORBIT_MODEL) throw new Error("ORBIT_API_KEY, ORBIT_BASE_URL and ORBIT_MODEL are required");
  await page.setViewportSize({ width: 1440, height: 900 });
  await useProvider({ baseUrl: ORBIT_BASE_URL, apiKey: ORBIT_API_KEY, model: ORBIT_MODEL });
  const runs = [];
  for (const prompt of PROMPTS) {
    for (let run = 1; run <= RUNS; run++) {
      const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
      await page.goto(`${origin}/c/${id}`);
      const composer = page.getByPlaceholder("Ask anything");
      await composer.fill(prompt.text);
      await composer.press("Enter");
      const reply = page.locator('[data-message-role="assistant"]').last();
      const finished = await reply.getByRole("button", { name: "Regenerate", exact: true }).waitFor({ timeout: 240_000 }).then(() => true, () => false);
      await settled(page).catch(() => {});
      const chat = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
      const parts = (chat.messages ?? []).filter(({ message }) => message.role === "assistant").flatMap(({ message }) => message.parts ?? []);
      const calls = parts.filter((part) => part.type === "tool-render_ui");
      const first = calls[0];
      const outcome = (call) => (call?.state === "output-available" ? call.output : call?.state === "output-error" ? { ok: false, error: call.errorText } : null);
      const text = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n");
      const record = {
        figure: prompt.figure, prompt: prompt.n, run, finished, calls: calls.length,
        firstType: rootType(first?.input), firstAccepted: outcome(first)?.ok === true, firstRefusal: outcome(first)?.ok === false ? String(outcome(first).error).split("\n")[0].slice(0, 200) : null,
        retryAccepted: calls.slice(1).some((call) => outcome(call)?.ok === true), drawnTypes: calls.filter((call) => outcome(call)?.ok === true).map((call) => rootType(outcome(call).spec)),
        artifact: /```(html|svg|jsx|tsx)\b/.test(text), shot: `p${String(prompt.n).padStart(2, "0")}-r${run}`,
      };
      runs.push(record);
      await reply.screenshot({ path: path.join(process.cwd(), ".verify/evidence/figures-real", `${record.shot}.png`) }).catch(() => shot(record.shot));
      console.log(`RUN ${JSON.stringify(record)}`);
    }
  }
  fs.mkdirSync(path.join(process.cwd(), ".verify/evidence/figures-real"), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), ".verify/evidence/figures-real/runs.json"), JSON.stringify(runs, null, 2));
  for (const prompt of PROMPTS) {
    const mine = runs.filter((record) => record.figure === prompt.figure);
    const accepted = mine.filter((record) => record.firstAccepted && record.firstType === prompt.figure).length;
    const artifacts = mine.filter((record) => record.artifact && !record.drawnTypes.includes(prompt.figure)).length;
    step(`${prompt.figure}: accepted on the first call in at least 2 of ${mine.length} runs`, accepted >= 2, `${accepted} of ${mine.length}`);
    step(`${prompt.figure}: not drawn as an artifact in 2 of ${mine.length} runs`, artifacts < 2, `${artifacts} artifacts`);
  }
  const firstCalls = runs.filter((record) => record.calls > 0);
  const refused = firstCalls.filter((record) => !record.firstAccepted).length;
  step("first-call refusals stay at or under the baseline's 18%", firstCalls.length > 0 && refused / firstCalls.length <= 3 / 17, `${refused} of ${firstCalls.length}`);
}
