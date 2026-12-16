import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { pdf, raster } from "../../../../scripts/qa/files-fixtures.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { replyText } from "../../../../scripts/qa/reply-text.mjs";

const isPost = (response, path) => response.request().method() === "POST" && new URL(response.url()).pathname === path;
const uploadRoute = /\/api\/files\?/;
const observed = (locator) => locator.waitFor({ state: "visible", timeout: 3000 }).then(() => true, () => false);
const sameOriginFile = /^\/api\/files\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function draft(page, origin) {
  const id = crypto.randomUUID();
  const response = await page.goto(`${origin}/c/${id}?new`);
  assert.equal(response?.status(), 200, "the signed-in draft opens");
  const input = page.getByPlaceholder("Ask anything");
  await eventually(() => input.isEnabled(), Boolean, { timeoutMs: 8000, what: "the draft composer to hydrate" });
  return input;
}

function dispatchFile(target, mode, name) {
  return target.evaluate((element, { mode, name }) => {
    const data = new DataTransfer();
    data.items.add(new File(["Synthetic browser fixture"], name, { type: "text/plain" }));
    const options = { bubbles: true, cancelable: true };
    const event = mode === "paste"
      ? new ClipboardEvent("paste", { ...options, clipboardData: data })
      : new DragEvent("drop", { ...options, dataTransfer: data });
    element.dispatchEvent(event);
  }, { mode, name });
}

async function sendFileWithKeyboard(page, input, name, step, label) {
  const sent = page.waitForResponse((response) => isPost(response, "/api/chat"), { timeout: 5000 }).catch(() => null);
  await input.press("Enter");
  const response = await sent;
  const parts = response?.request().postDataJSON()?.messages.at(-1)?.parts ?? [];
  const file = parts.find(({ type }) => type === "file");
  const text = parts.some(({ type }) => type === "text");
  step(label, response?.ok() && file?.filename === name && sameOriginFile.test(file.url) &&
    (label.startsWith("a mixed") ? text : !text),
    `HTTP ${response?.status() ?? "no request"}, part types ${parts.map(({ type }) => type).join(",") || "none"}`);
}

async function composerAccessibility(page, origin, step, shot) {
  const input = await draft(page, origin);
  const form = input.locator("xpath=ancestor::form[1]");
  const field = page.getByRole("textbox");
  const before = await field.ariaSnapshot();
  await field.evaluate((el) => el.removeAttribute("placeholder"));
  const without = await field.ariaSnapshot();
  step("the textbox keeps its Ask anything name without the placeholder",
    await page.getByRole("textbox", { name: "Ask anything", exact: true }).count() === 1,
    `before: ${before}, without placeholder: ${without}`);
  await field.evaluate((el) => el.setAttribute("placeholder", "Ask anything"));
  await shot("composer", form);

  const status = form.getByRole("status");
  const [region] = await status.elementHandles();
  step("an empty polite status exists before the first attachment",
    !!region && await region.evaluate((el) => !el.textContent && (el.getAttribute("aria-live") ?? "polite") === "polite"),
    await form.ariaSnapshot());
  const send = form.getByRole("button", { name: "Send", exact: true });
  async function checkStatus(message) {
    const text = (await status.allTextContents()).join("");
    const sameRegion = region && await status.evaluateAll((els, original) => els.length === 1 && els[0] === original, region);
    step(`the original status reports ${message}`, sameRegion && text.includes(message) &&
      !(message.startsWith("Uploaded") && text.includes("Uploading")), await form.ariaSnapshot());
    step(`the textbox stays focused during ${message}`, await input.evaluate((el) => el === document.activeElement));
  }
  const viewport = page.viewportSize();
  await input.fill("Review the attached notes");
  for (const name of ["first.txt", "second.txt", "third.txt"]) {
    const folded = name === "third.txt";
    if (folded) await page.setViewportSize({ width: 390, height: 844 });
    const { promise: held, resolve: release } = Promise.withResolvers();
    await page.route(uploadRoute, async (route) => {
      await held;
      await route.continue();
    }, { times: 1 });
    try {
      const started = page.waitForRequest((request) => request.method() === "POST" && uploadRoute.test(request.url()));
      await dispatchFile(input, "paste", name);
      await started;
      await eventually(() => send.isDisabled(), Boolean, { timeoutMs: 3000, what: "Send to wait for the upload" });
      if (folded) await form.getByRole("button", { name: "3 files", expanded: false }).waitFor();
      await checkStatus(`Uploading ${name}`);
      if (name !== "second.txt") await shot(folded ? "folded-upload" : "first-upload", form);
    } finally {
      release();
    }
    await eventually(() => send.isEnabled(), Boolean, { timeoutMs: 5000, what: "Send to allow the uploaded file" });
    await checkStatus(`Uploaded ${name}`);
    if (folded) {
      step("the three attachments stay folded", await form.getByRole("button", { name: "3 files", expanded: false }).isVisible());
      await shot("folded-ready", form);
    }
  }
  await page.setViewportSize(viewport);
}

async function uploadFailure(page, origin, step) {
  const input = await draft(page, origin);
  const prompt = "[qa:plain] Keep this draft while retrying";
  const name = "retry-fixture.txt";
  const keys = [];
  await input.fill(prompt);
  await page.route(uploadRoute, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    keys.push(new URL(route.request().url()).searchParams.get("uploadKey"));
    if (keys.length === 1) {
      await route.fulfill({ status: 503, json: { error: "Storage temporarily unavailable." } });
    } else {
      await route.continue();
    }
  });
  try {
    await dispatchFile(input, "paste", name);
    const retry = page.getByRole("button", { name: /^Retry(?: |$)/i }).first();
    const remove = page.getByRole("button", { name: /^Remove(?: |$)/i }).first();
    const hasRetry = await observed(retry);
    step("a failed upload has Retry and Remove and keeps the typed text",
      keys.length === 1 && hasRetry && await remove.isVisible() && await input.inputValue() === prompt,
      hasRetry ? `saw ${keys.length} upload attempts` : "no retryable upload chip appeared");
    if (!hasRetry) return;
    const form = input.locator("xpath=ancestor::form[1]");
    const status = form.getByRole("status");
    step("the failure stays in a single alert and out of upload status",
      await form.getByRole("alert").count() === 1 && !(await status.allTextContents()).join("") &&
      await input.evaluate((el) => el === document.activeElement), await form.ariaSnapshot());
    const send = page.getByRole("button", { name: "Send", exact: true });
    const disabled = await send.isDisabled();
    const chatPosts = [];
    const track = (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/chat") chatPosts.push(1);
    };
    await page.route("**/api/chat", (route) => {
      track(route.request());
      return route.abort();
    });
    try {
      await input.press("Enter");
      const kept = await input.inputValue();
      step("Enter is blocked while the failed chip remains", disabled && chatPosts.length === 0 && kept === prompt, "the draft should keep its text with Send disabled");
    } finally {
      await page.unroute("**/api/chat");
    }
    const next = page.waitForResponse((response) => isPost(response, "/api/files"), { timeout: 5000 }).catch(() => null);
    await retry.click();
    const uploaded = await next;
    step("Retry uses the original upload key and restores readiness",
      uploaded?.status() === 201 && !!keys[0] && keys[0] === keys[1] &&
      await eventually(() => send.isEnabled(), Boolean, { timeoutMs: 3000, what: "the retried attachment to become ready" }),
      `HTTP ${uploaded?.status() ?? "no request"}, stable key ${keys[0] === keys[1]}`);
    if (uploaded?.ok()) {
      step("Retry clears the alert and reports one successful upload",
        await form.getByRole("alert").count() === 0 && (await status.allTextContents()).join("") === `Uploaded ${name}`,
        await form.ariaSnapshot());
      await remove.click();
      const gone = await page.getByText(name, { exact: true }).first().waitFor({ state: "hidden", timeout: 3000 }).then(() => true, () => false);
      step("Remove clears the retried chip while preserving the prompt", gone && await input.inputValue() === prompt, "the chip or typed text was not in its expected state");
    }
  } finally {
    await page.unroute(uploadRoute);
  }
}

async function proxyBoundaries(page, origin, step) {
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const cookies = await page.context().cookies(origin);
  const headers = {
    cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
    origin,
    "content-type": "application/pdf",
  };
  const limit = 10 * 1024 * 1024;
  const bytes = Buffer.alloc(limit, 0x20);
  pdf.copy(bytes);
  const post = (body) => fetch(`${origin}/api/files?${new URLSearchParams({ name: "boundary.pdf", uploadKey: crypto.randomUUID() })}`, {
    method: "POST", body, duplex: "half", headers,
  });
  const exact = await post(bytes);
  const receipt = await exact.json().catch(() => null);
  step("the Next proxy leaves an exact 10 MiB upload intact",
    exact.status === 201 && receipt?.size === limit, `HTTP ${exact.status}, receipt size ${receipt?.size ?? "missing"}`);
  const oversized = await post(Readable.toWeb(Readable.from([bytes, Buffer.from("x")])));
  step("the Next proxy does not let a chunked limit-plus-one upload succeed",
    oversized.status === 413, `HTTP ${oversized.status}`);
  await oversized.body?.cancel();
}

// The desktop panel sits beside the chat, so the chat stays readable behind it, and closing it returns focus to Files.
async function filesPanel(page, trigger, step) {
  await trigger.click();
  const panel = page.getByRole("dialog", { name: "Files" });
  const viewport = page.viewportSize();
  const settled = await eventually(() => panel.boundingBox(), (box) => !!box && Math.abs(box.x + box.width - viewport.width) < 1, {
    timeoutMs: 3000, what: "the Files panel to finish sliding in",
  }).catch(() => null);
  const overlay = await page.locator("[data-slot=dialog-overlay], [data-files-overlay]").last().evaluate((element) => getComputedStyle(element).backdropFilter).catch(() => "missing");
  step("the Files panel opens inside the viewport and leaves the chat behind it unblurred",
    !!settled && settled.x >= 0 && overlay === "none", `panel ${JSON.stringify(settled)}, overlay backdrop-filter ${overlay}`);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden", timeout: 3000 });
  step("Escape closes the Files panel and returns focus to Files", await trigger.evaluate((element) => element === document.activeElement));
}

async function mixedClipboard(page, origin, step, shot) {
  const input = await draft(page, origin);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  try {
    await input.fill("Before replace after");
    await input.evaluate((element) => element.setSelectionRange(7, 14));
    await page.evaluate(async (png) => {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob(["pasted text"], { type: "text/plain" }),
        "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }),
      })]);
    }, Array.from(raster.png));
    await input.press("Control+V");
    const chip = await observed(page.getByText("image.png", { exact: true }).first());
    const pasted = await input.inputValue();
    step("pasting text and an image replaces the text selection and attaches the image",
      chip && pasted === "Before pasted text after", `image chip present: ${chip}, draft: ${JSON.stringify(pasted)}`);
    if (chip && pasted === "Before pasted text after") await shot("mixed-clipboard");
  } finally {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.context().clearPermissions();
  }
}

async function searchFiles(page, origin, step) {
  await page.goto(`${origin}/files`);
  const search = page.getByRole("searchbox", { name: "Search files" });
  const existing = page.getByRole("link", { name: "drop-fixture.txt", exact: true });
  await existing.waitFor();
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  const { promise: held, resolve: release } = Promise.withResolvers();
  const oldQuery = /\/api\/files\?q=no-such-fixture$/;
  await page.route(oldQuery, async (route) => {
    await held;
    await route.fulfill({ json: { items: [], nextCursor: null } }).catch(() => {});
  });
  try {
    const requested = page.waitForRequest(oldQuery);
    await search.fill("no-such-fixture");
    await page.clock.runFor(200);
    await requested;
    await search.fill("drop-fixture");
    release();
    const stale = await page.getByText("No matching files", { exact: true }).waitFor({ timeout: 1000 }).then(() => true, () => false);
    step("an earlier search cannot replace the loading state during debounce",
      !stale && await page.locator('[aria-busy="true"]').count() > 0,
      "the earlier empty response replaced the new query's loading state");
    const next = page.waitForResponse((response) => new URL(response.url()).searchParams.get("q") === "drop-fixture");
    await page.clock.runFor(200);
    const response = await next;
    await existing.waitFor();
    step("the new filename search shows its own result", response.ok() && await existing.isVisible());
  } finally {
    release();
    await page.unroute(oldQuery);
    await page.clock.resume();
  }
}

export default async function files({ page, origin, mockUrl, step, shot, useProvider }) {
  assert.equal(new URL(mockUrl).hostname, "127.0.0.1");
  await useProvider();
  for (const mode of ["paste", "drop", "pick"]) {
    const input = await draft(page, origin);
    const name = mode === "paste" ? "paste_fixture.txt" : `${mode}-fixture.txt`;
    if (mode === "pick") {
      const attach = page.getByRole("button", { name: "Attach files", exact: true });
      if (!await attach.isVisible()) {
        step("Attach files opens the file chooser and shows a chip", false, "Attach files control missing");
        continue;
      }
      const choosing = page.waitForEvent("filechooser");
      await attach.click();
      await (await choosing).setFiles({ name, mimeType: "text/plain", buffer: Buffer.from("Synthetic picker fixture") });
    } else {
      if (mode === "drop") await input.fill("[qa:plain] mixed browser attachment");
      const target = mode === "paste" ? input : input.locator("xpath=ancestor::form[1]");
      await dispatchFile(target, mode, name);
    }
    const chip = await observed(page.getByText(name, { exact: true }).first());
    const label = mode === "pick" ? "Attach files opens the file chooser and shows a chip" : `${mode} places a named attachment chip in the composer`;
    step(label, chip, "attachment chip missing");
    if (mode === "pick") continue;
    const sendLabel = mode === "paste" ? "a file-only prompt can be sent with Enter and a canonical reference" : "a mixed prompt can be sent with Enter and a canonical reference";
    if (chip) {
      const send = page.getByRole("button", { name: "Send", exact: true });
      await eventually(() => send.isEnabled(), Boolean, { timeoutMs: 5000, what: "the attachment upload to become ready" });
      await sendFileWithKeyboard(page, input, name, step, sendLabel);
      if (mode === "paste") {
        const title = page.getByRole("link", { name, exact: true });
        const named = await observed(title);
        step("the file-only chat title keeps the filename's underscore", named, "the sidebar title did not match the filename");
        if (named) await shot("filename-title");
      }
    } else {
      step(sendLabel, false, "no ready upload chip to submit");
    }
  }

  await composerAccessibility(page, origin, step, shot);
  await uploadFailure(page, origin, step);
  await mixedClipboard(page, origin, step, shot);

  const input = await draft(page, origin);
  await input.fill("[qa:plain] a chat without files");
  await input.press("Enter");
  const reply = page.locator('[data-message-role="assistant"]').last();
  await reply.waitFor({ timeout: 10000 });
  const text = await eventually(() => replyText(reply), Boolean, { timeoutMs: 10000, what: "the mock text reply to appear" });
  step("the ordinary file-less chat still gets a mock reply", text.length > 0);
  const filesAction = page.getByRole("button", { name: "Files", exact: true });
  step("a file-less saved chat still has a Files action", await observed(filesAction), "Files action missing");
  await filesPanel(page, filesAction, step);
  await proxyBoundaries(page, origin, step);
  await searchFiles(page, origin, step);
}
