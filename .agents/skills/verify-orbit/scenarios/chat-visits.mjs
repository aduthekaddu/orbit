import { eventually } from "../../../../src/lib/eventually.mjs";

const TURNS = 20;
const WARM_VISITS = 3;
const VISITS = 12;
const MB = 1024 * 1024;
// In Chromium a leaked visit keeps this whole chat, 12 visits added 48.4 MB in 3 runs. Without the leak they added 1.9 to 2.4 MB.
const MAX_GROWTH = 12 * MB;

export default async function chatVisits({ page, origin, step, useProvider }) {
  await useProvider();
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  const title = `Visits ${id.slice(0, 8)}`;
  const filler = Array.from({ length: 40 }, (_, index) => `Line ${index + 1} keeps this prompt as long as a pasted log.`).join("\n");
  let history = [];
  for (let turn = 1; turn <= TURNS; turn += 1) {
    const message = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: `[qa:markdown] turn ${turn}\n${filler}` }] };
    const sent = await page.request.post(`${origin}/api/chat`, { data: { id, messages: [...history, message], trigger: "submit-message" } });
    if (!sent.ok()) throw new Error(`Seed turn ${turn} returned ${sent.status()}`);
    history = (await (await page.request.get(`${origin}/api/chats/${id}`)).json()).messages.map(({ message: saved }) => saved);
  }
  const renamed = await page.request.patch(`${origin}/api/chats/${id}`, { data: { title } });
  if (!renamed.ok()) throw new Error(`Rename returned ${renamed.status()}`);

  // A stream pipe with a pending read is a garbage-collection root in Chromium, so a pipe left open keeps its chat alive.
  await page.addInitScript(() => {
    const pipeTo = ReadableStream.prototype.pipeTo;
    window.__openPipes = 0;
    ReadableStream.prototype.pipeTo = function (...args) {
      window.__openPipes += 1;
      const piped = pipeTo.apply(this, args);
      piped.then(() => { window.__openPipes -= 1; }, () => { window.__openPipes -= 1; });
      return piped;
    };
  });
  const openPipes = () => page.evaluate(() => window.__openPipes);
  const pipelineErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("ToolInvocationTracker")) pipelineErrors.push(message.text());
  });
  const replies = page.locator('[data-message-role="assistant"]');
  const lastReplyId = () => page.evaluate(() => [...document.querySelectorAll('[data-message-role="assistant"]')].at(-1)?.getAttribute("data-message-id") ?? null);
  const pipes = { idle: 0, inChat: [], afterLeaving: [] };
  let sent = 0;
  // Each visit sends one message, and the mock answers with a render_ui tool call, so the chat's runtime streams a tool call.
  const visit = async () => {
    await page.getByRole("link", { name: title, exact: true }).click();
    await page.waitForURL(`${origin}/c/${id}`);
    // A reloaded long chat mounts its latest messages and may prepend an earlier batch when the tail is short, so wait
    // for the last reply's id to change rather than counting every mounted reply.
    const previousReply = await eventually(lastReplyId, Boolean, { timeoutMs: 30_000, what: "the chat's latest replies to mount" });
    const composer = page.getByPlaceholder("Ask anything");
    await composer.fill(`visit ${sent + 1}`);
    await composer.press("Enter");
    sent += 1;
    await eventually(lastReplyId, (replyId) => Boolean(replyId) && replyId !== previousReply, { timeoutMs: 30_000, what: `the reply to visit ${sent}` });
    await replies.last().getByText("A short note.", { exact: true }).waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
    pipes.inChat.push(await openPipes() - pipes.idle);
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.waitForURL(`${origin}/settings`);
    await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
    await eventually(() => replies.count(), (count) => count === 0, { timeoutMs: 10_000, what: "the chat to unmount" });
    pipes.afterLeaving.push(await eventually(openPipes, (open) => open === pipes.idle, { timeoutMs: 5_000, what: "the chat's stream pipes to end" }).catch(() => openPipes()) - pipes.idle);
  };
  const cdp = await page.context().newCDPSession(page);
  const heapAfterGc = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };

  await page.goto(`${origin}/settings`);
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  pipes.idle = await openPipes();
  for (let count = 0; count < WARM_VISITS; count += 1) await visit();
  const before = await heapAfterGc();
  for (let count = 0; count < VISITS; count += 1) await visit();
  const after = await heapAfterGc();
  const growth = after - before;
  const measured = `heap after GC ${(before / MB).toFixed(1)} MB -> ${(after / MB).toFixed(1)} MB over ${VISITS} visits to a ${TURNS}-turn chat, ${(growth / VISITS / MB).toFixed(2)} MB per visit`;
  console.log(measured);
  const pipeCounts = `open stream pipes beyond Settings' ${pipes.idle}: in the chat ${pipes.inChat.join(",")}; after leaving ${pipes.afterLeaving.join(",")}`;
  console.log(pipeCounts);
  step("a chat that streams a tool call opens a stream pipe, and leaving the chat ends it", pipes.inChat.every((open) => open > 0) && pipes.afterLeaving.every((open) => open === 0), pipeCounts);
  step("heap after garbage collection stays flat across chat visits", growth < MAX_GROWTH, `${measured}, limit ${MAX_GROWTH / MB} MB`);
  step("leaving a chat logs no tool pipeline error", pipelineErrors.length === 0, pipelineErrors.slice(0, 3).join(" | "));
}
