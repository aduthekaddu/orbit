import fs from "node:fs";
import path from "node:path";
import { eventually } from "../../../../src/lib/eventually.mjs";

const requestLog = path.join(process.cwd(), ".verify", "mock-requests.jsonl");

function requests() {
  if (!fs.existsSync(requestLog)) return [];
  return fs
    .readFileSync(requestLog, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function textOf(entry, role) {
  const messages = Array.isArray(entry.body?.messages) ? entry.body.messages : [];
  return messages
    .filter((message) => message.role === role)
    .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "")))
    .join("");
}

const userText = (entry) => textOf(entry, "user");

function quotedFirstMessage(text) {
  try {
    return JSON.parse(text)?.firstMessage;
  } catch {
    return undefined;
  }
}

export default async function titlePrompt({ page, origin, step, shot }) {
  fs.mkdirSync(path.dirname(requestLog), { recursive: true });
  fs.writeFileSync(requestLog, "");

  const head = `[qa:plain] title source ${Date.now()} `;
  const message = `${head}${"a".repeat(40_000 - head.length)}`;
  const created = await page.request.post(`${origin}/api/chats`);
  const { id } = await created.json();
  await page.goto(`${origin}/c/${id}`);
  await page.getByRole("textbox").fill(message);
  await page.getByRole("textbox").press("Enter");
  const replied = await page
    .locator('[data-message-role="assistant"]')
    .getByText("pong", { exact: true })
    .waitFor({ timeout: 30_000 })
    .then(() => true, () => false);
  step("first message of 40,000 characters gets a reply", replied);

  const titleRequest = await eventually(
    () =>
      requests().find(
        (entry) => entry.body?.stream !== true && textOf(entry, "system").includes("Write a title of at most six words.") && userText(entry).includes(head),
      ),
    Boolean,
    { timeoutMs: 10_000, intervalMs: 100, what: "the title request in the mock provider log" },
  ).catch(() => undefined);
  const replyRequest = requests().find((entry) => entry.body?.stream === true && userText(entry).includes(head));
  const replyLength = replyRequest ? Array.from(userText(replyRequest)).length : 0;
  step("reply request carries the whole first message", replyLength >= message.length, `user text ${replyLength} characters`);
  const titleText = titleRequest ? userText(titleRequest) : "";
  const titleLength = Array.from(titleText).length;
  step("title request was sent with its instruction as the system message", Boolean(titleRequest));
  step("title prompt holds at most 2,100 characters", titleRequest !== undefined && titleLength <= 2_100, `title prompt ${titleLength} characters`);
  step("title user message is the first 2,000 characters as quoted data", quotedFirstMessage(titleText) === message.slice(0, 2_000));

  let titled = false;
  for (let attempt = 0; attempt < 8 && !titled; attempt += 1) {
    titled = await page.locator(`a[href="/c/${id}"]`).getByText("Mock title", { exact: true }).isVisible().catch(() => false);
    if (titled) break;
    await page.reload();
    await page.getByRole("textbox").waitFor({ timeout: 10_000 }).catch(() => {});
  }
  await shot("title");
  step("sidebar title is Mock title", titled);
}
