import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue #310: the first load of a chat ships the code the chat needs to show and type. Features opened later load
// when they open. A budget is the script bytes a cold load transfers, gzip as `next start` sends it. Each fails the
// scenario, and so the "End to end (browse)" job, when its page transfers more.
const NEW_CHAT_BUDGET = 600_000;
// The target for a saved chat is also 600,000 (#310). It is at 666 KB with markdown and code until #453 lands, so the
// budget holds it there: the 665,863 bytes measured plus about 2% of margin. Lower it with each cut, to 600,000 at the end.
const SAVED_CHAT_BUDGET = 680_000;

// What a chat usually holds: headings, lists, a table and code blocks in several languages.
const PROMPTS = ["[qa:markdown] Deploy guide", "[qa:wide-code] A wide code block"];

async function send(page, text, replies) {
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(text);
  await composer.press("Enter");
  await page.locator('[data-message-role="assistant"]').nth(replies).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 30_000 });
}

// Every script a page fetched, from the browser's own resource timing. transferSize counts the response headers and
// the compressed body, which is what the network carries.
function scriptsLoaded() {
  return performance
    .getEntriesByType("resource")
    .filter((entry) => new URL(entry.name).pathname.endsWith(".js"))
    .map((entry) => ({ file: new URL(entry.name).pathname.split("/").pop(), transferred: entry.transferSize, decoded: entry.decodedBodySize }));
}

// A fresh browser context has an empty HTTP cache, so every script is fetched. No pointer or key input reaches the
// page, as on a load the reader has not touched yet.
async function coldLoad({ page, origin }, url, ready) {
  const context = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies(await page.context().cookies(origin));
  const cold = await context.newPage();
  try {
    await cold.goto(`${origin}${url}`);
    await ready(cold);
    await cold.waitForLoadState("networkidle");
    const scripts = await eventually(
      () => cold.evaluate(scriptsLoaded),
      (list) => list.length > 0 && list.every((script) => script.transferred > 0),
      { timeoutMs: 10_000, what: "every script's transfer size" },
    );
    return { scripts, transferred: scripts.reduce((sum, script) => sum + script.transferred, 0) };
  } finally {
    await context.close();
  }
}

function report(step, label, { scripts, transferred }, budget) {
  const largest = [...scripts].sort((a, b) => b.transferred - a.transferred).slice(0, 6).map((script) => `${script.file} ${script.transferred}`).join(", ");
  step(
    `${label} transfers at most ${budget} bytes of script on a cold load`,
    transferred <= budget,
    `${transferred} bytes in ${scripts.length} scripts; largest: ${largest}`,
  );
  console.log(`${label}: ${transferred} bytes of script in ${scripts.length} files`);
}

export default async function scriptBudget(context) {
  const { page, origin, step, useProvider } = context;
  await useProvider();
  await page.goto(`${origin}/new`);
  for (const [index, prompt] of PROMPTS.entries()) await send(page, prompt, index);
  await page.waitForURL(/\/c\/[^/?]+$/, { timeout: 15_000 });
  const chatId = new URL(page.url()).pathname.split("/").pop();
  try {
    const saved = await coldLoad(context, `/c/${chatId}`, (cold) =>
      cold.locator('[data-message-role="assistant"] pre span.token').first().waitFor({ timeout: 30_000 }),
    );
    report(step, "a saved chat with markdown and code", saved, SAVED_CHAT_BUDGET);
    const fresh = await coldLoad(context, "/new", (cold) => cold.locator("[data-empty-chat] textarea:enabled").waitFor({ timeout: 30_000 }));
    report(step, "a new chat", fresh, NEW_CHAT_BUDGET);
  } finally {
    const deleted = await page.request.delete(`${origin}/api/chats/${chatId}`);
    step("the budget chat is deleted", deleted.ok(), `HTTP ${deleted.status()}`);
  }
}
