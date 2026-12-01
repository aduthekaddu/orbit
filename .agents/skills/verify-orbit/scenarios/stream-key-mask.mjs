import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const DB_PATH = fileURLToPath(new URL("../../../../.verify/sandbox/data/orbit.db", import.meta.url));
const MASKED = "Quota used: 100%[redacted] today.";

// The mock repeats the request's key as "100%" plus the key percent-encoded. A key that starts with two hex digits
// and holds characters that need escapes is the shape a percent decoder misreads after a literal "%".
export default async function streamKeyMask({ page, origin, mockUrl, step, shot }) {
  const key = `4d+${randomBytes(12).toString("hex")}/verify=`;
  const forms = [key, encodeURIComponent(key), encodeURIComponent(encodeURIComponent(key))];
  const holdsKey = (text) => forms.some((form) => text.includes(form));

  const before = await (await page.request.get(`${origin}/api/preferences/model`)).text();
  const added = await page.request.post(`${origin}/api/connections`, {
    data: { kind: "openai-compatible", label: "Key echo", baseUrl: `${mockUrl}/key-echo`, apiKey: key },
  });
  const addedText = await added.text();
  step("the key-echo connection is added without returning its key", added.status() === 201 && !holdsKey(addedText), `HTTP ${added.status()}`);
  const connectionId = JSON.parse(addedText).id;

  try {
    const { id: chatId } = await (await page.request.post(`${origin}/api/chats`)).json();
    const isPost = (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/chat";
    await page.route("**/api/chat", async (route) => {
      if (!isPost(route.request())) return route.fallback();
      const body = JSON.parse(route.request().postData() ?? "{}");
      await route.fallback({ postData: JSON.stringify({ ...body, modelChoice: { connectionId, model: "mock-genui", effort: "low" } }) });
    });
    const posted = page.waitForResponse((response) => isPost(response.request()));
    await page.goto(`${origin}/c/${chatId}`);
    const composer = page.getByPlaceholder("Ask anything");
    await composer.fill("[qa:key-echo] how much of the quota is used?");
    await composer.press("Enter");
    const stream = await (await posted).text();
    const reply = page.locator('[data-message-role="assistant"]').last();
    const shown = await reply.getByText(MASKED).waitFor({ timeout: 30_000 }).then(() => true, () => false);
    await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
    await page.unroute("**/api/chat");

    step("the streamed reply holds no form of the key", stream.includes("[redacted]") && !holdsKey(stream), `${stream.length} bytes of stream`);
    step("the live reply shows 100%[redacted]", shown && !holdsKey(await reply.innerText()));
    await shot("live");

    const saved = await (await page.request.get(`${origin}/api/chats/${chatId}`)).text();
    step("the saved chat holds no form of the key", !holdsKey(saved) && saved.includes(MASKED));
    const stored = [DB_PATH, `${DB_PATH}-wal`].filter((file) => fs.existsSync(file)).map((file) => fs.readFileSync(file).toString("latin1")).join("");
    step("orbit.db and its WAL hold no form of the key", stored.length > 0 && !holdsKey(stored), `${stored.length} bytes read`);

    await page.reload();
    const reloaded = page.locator('[data-message-role="assistant"]').last();
    const again = await reloaded.getByText(MASKED).waitFor({ timeout: 30_000 }).then(() => true, () => false);
    step("after a reload the reply reads the same", again && !holdsKey(await reloaded.innerText()));
    await shot("reloaded");
  } finally {
    const removed = await page.request.delete(`${origin}/api/connections/${connectionId}`);
    const after = await (await page.request.get(`${origin}/api/preferences/model`)).text();
    step("the key-echo connection is removed and the default model is unchanged", removed.ok() && after === before, `HTTP ${removed.status()}`);
  }
}
