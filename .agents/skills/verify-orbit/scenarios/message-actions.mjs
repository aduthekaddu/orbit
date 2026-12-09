import { eventually } from "../../../../src/lib/eventually.mjs";

// With a mouse resting away from the thread, Tab must still reach the actions of earlier
// messages, and a focused action must be fully visible. Retry stays visible when the last reply
// fails, and a touch screen shows every action at rest.

const ACTIONS = ["Copy", "Edit", "Edit reply", "Regenerate", "Retry"];

// Waits for every animation that has an end, as the page runs it.
export const settleFinite = async () => {
  const finite = () => document.getAnimations().filter((animation) => animation.playState !== "finished" && animation.effect?.getComputedTiming().endTime !== Infinity);
  // A tooltip that finishes closing removes its element and cancels its animation, which rejects `finished`. That is the only
  // cancellation that means nothing: any other cancelled animation is a part that stopped short. A replacement animation
  // (a tooltip that opens again) is picked up by the next pass, so sampling starts only when none is left.
  for (let pass = 0; pass < 20; pass += 1) {
    const running = finite();
    if (running.length === 0) return;
    await Promise.all(
      running.map(async (animation) => {
        const target = animation.effect?.target;
        try {
          await animation.finished;
        } catch (error) {
          const closedTooltip = target?.matches?.('[data-slot="tooltip-content"]') && target.dataset.state === "closed" && !target.isConnected;
          if (!closedTooltip) throw new Error(`an animation on ${target?.tagName?.toLowerCase() ?? "nothing"} was cancelled: ${error?.name}`);
        }
      }),
    );
  }
  const left = finite().map((animation) => `${animation.animationName ?? animation.transitionProperty} on ${animation.effect?.target?.tagName?.toLowerCase()}[${animation.effect?.target?.dataset?.slot ?? ""}] ${animation.playState}`);
  throw new Error(`animations kept starting for 20 passes: ${left.join(", ")}`);
};

// Each message's action buttons, with the opacity a user sees: the button's own times every ancestor's.
// A sent message lands with an animation, so finite animations finish before the measure.
async function actionsAtRest(page) {
  await page.evaluate(settleFinite);
  return page.evaluate((actions) => [...document.querySelectorAll("[data-message-id]")].map((message) =>
    [...message.querySelectorAll("button")]
      .map((button) => {
        let opacity = 1;
        for (let node = button; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        return { label: button.getAttribute("aria-label") ?? button.textContent.trim(), opacity };
      })
      .filter(({ label }) => actions.includes(label))), ACTIONS);
}

function focusedOpacity(page) {
  return page.evaluate(() => {
    let opacity = 1;
    for (let node = document.activeElement; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    return opacity;
  });
}

// Tabs from the top of the page to the composer and records each stop inside a message. The sidebar lists every
// chat earlier scenarios made, two stops each (the link and its Actions button), so the walk is capped by the
// page's own count of focusable elements, not a fixed number of presses.
async function tabStops(page, onStop = async () => {}) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const limit = await page.evaluate(() => document.querySelectorAll("a[href], button, input, select, textarea, [tabindex]").length + 10);
  const stops = [];
  for (let n = 0; n < limit; n += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const element = document.activeElement;
      if (element?.getAttribute("placeholder") === "Ask anything") return { composer: true };
      const message = element?.closest("[data-message-id]");
      if (!message) return null;
      const index = [...document.querySelectorAll("[data-message-id]")].indexOf(message);
      return { message: index, label: element.getAttribute("aria-label") ?? element.textContent.trim() };
    });
    if (stop?.composer) return stops;
    if (!stop) continue;
    // Poll for 500 ms in case a fade is still running. A focused button must end fully visible.
    const opacity = await eventually(() => focusedOpacity(page), (value) => value === 1, {
      timeoutMs: 500,
      intervalMs: 50,
      what: `focused action ${stop.label} to become visible`,
    }).catch(() => focusedOpacity(page));
    stops.push({ ...stop, opacity });
    await onStop(stop);
  }
  return stops;
}

const has = (stops, message, label) => stops.some((stop) => stop.message === message && stop.label === label);
const describeStops = (stops) => stops.map(({ message, label, opacity }) => `${message}:${label}@${opacity}`).join(" ") || "none";
const describeRest = (rest) => rest.map((actions, index) => `${index}=[${actions.map(({ label, opacity }) => `${label}@${opacity}`).join(",")}]`).join(" ");

// What a screen reader can hear after a copy: the message's button names and every live region's text.
function copyFeedback(message) {
  return message.evaluate((node) => ({
    names: [...node.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent.trim()),
    live: [...document.querySelectorAll('[aria-live], [role="status"], [role="alert"]')].map((region) => region.textContent.trim()).filter(Boolean),
  }));
}

const saysCopied = ({ names, live }) => names.includes("Copied") || live.includes("Copied");

// Presses the reply's Copy, then checks the clipboard, the spoken "Copied", and that it goes away.
async function checkCopy(page, origin, reply, press, step, where) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await press(reply.getByRole("button", { name: "Copy", exact: true }));
  const clipboard = await eventually(() => page.evaluate(() => navigator.clipboard.readText()), (text) => text !== "", {
    timeoutMs: 3_000,
    what: `${where} Copy to write the clipboard`,
  }).catch(() => page.evaluate(() => navigator.clipboard.readText()));
  step(`${where} Copy puts the reply on the clipboard`, clipboard === "pong", `clipboard ${JSON.stringify(clipboard)}`);
  const spoken = await eventually(() => copyFeedback(reply), saysCopied, { timeoutMs: 1_000, intervalMs: 50, what: `${where} Copy to say Copied` })
    .catch(() => copyFeedback(reply));
  step(`${where} Copy tells a screen reader it copied`, saysCopied(spoken), JSON.stringify(spoken));
  const after = await eventually(() => copyFeedback(reply), (feedback) => !saysCopied(feedback), { timeoutMs: 3_000, intervalMs: 50, what: `${where} Copied to clear` })
    .catch(() => copyFeedback(reply));
  step(`${where} the Copied confirmation clears and the button is Copy again`, !saysCopied(after) && after.names.includes("Copy"), JSON.stringify(after));
}

async function sendAndWait(page, prompt, done) {
  const composer = page.getByRole("textbox").first();
  await composer.fill(prompt);
  await composer.press("Enter");
  await done.waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
}

export default async function messageActions({ page, origin, step, shot }) {
  const replies = page.locator('[data-message-role="assistant"]');

  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  await sendAndWait(page, "[qa:plain] first prompt", replies.nth(0).getByText("pong", { exact: true }));
  await sendAndWait(page, "[qa:plain] second prompt", replies.nth(1).getByText("pong", { exact: true }));
  await page.goto(`${origin}/c/${id}`);
  await replies.nth(1).getByText("pong", { exact: true }).waitFor({ timeout: 15_000 });
  await page.mouse.move(5, 795);

  const pointer = await page.evaluate(() => `pointer:fine=${matchMedia("(pointer: fine)").matches}`);
  const rest = await eventually(
    () => actionsAtRest(page),
    (items) => items.length === 4 && items.slice(0, 3).every((actions) => actions.every(({ opacity }) => opacity === 0)),
    { timeoutMs: 1_000, intervalMs: 50, what: "earlier message actions to hide at rest" },
  ).catch(() => actionsAtRest(page));
  step("earlier message actions are hidden at rest", rest.length === 4 && rest.slice(0, 3).every((actions) => actions.every(({ opacity }) => opacity === 0)), `${pointer} ${describeRest(rest)}`);
  step("last reply actions show at rest", ["Copy", "Edit reply", "Regenerate"].every((label) => rest[3]?.some((action) => action.label === label && action.opacity === 1)), describeRest(rest));
  await shot("rest");

  let tooltip = false;
  const stops = await tabStops(page, async ({ message, label }) => {
    if (message !== 0 || label !== "Copy") return;
    tooltip = await page.getByRole("tooltip", { name: "Copy" }).waitFor({ timeout: 1_000 }).then(() => true, () => false);
    await shot("first-prompt-copy-focused");
  });
  step("Tab reaches Copy and Edit on the first prompt", has(stops, 0, "Copy") && has(stops, 0, "Edit"), describeStops(stops));
  step("Tab reaches Copy, Edit reply and Regenerate on the first reply", ["Copy", "Edit reply", "Regenerate"].every((label) => has(stops, 1, label)), describeStops(stops));
  step("Tab reaches Copy and Edit on the second prompt", has(stops, 2, "Copy") && has(stops, 2, "Edit"), describeStops(stops));
  step("every focused message action is fully visible", stops.length > 0 && stops.every(({ opacity }) => opacity === 1), describeStops(stops));
  step("focus on the first prompt's Copy opens its tooltip", tooltip);

  await page.locator("[data-message-id]").first().hover();
  const hovered = await eventually(
    async () => (await actionsAtRest(page))[0]?.some(({ label, opacity }) => label === "Copy" && opacity === 1) ?? false,
    Boolean,
    { timeoutMs: 1_000, intervalMs: 50, what: "hover to show the first prompt's actions" },
  ).then(() => true, () => false);
  step("hover shows the first prompt's actions", hovered);

  await checkCopy(page, origin, replies.nth(1), async (copy) => {
    await copy.focus();
    await page.keyboard.press("Enter");
  }, step, "keyboard:");
  await shot("reply-copied");

  const failedChat = (await (await page.request.post(`${origin}/api/chats`)).json()).id;
  await page.goto(`${origin}/c/${failedChat}`);
  const firstReply = replies.first();
  const retry = firstReply.getByRole("button", { name: "Retry", exact: true });
  await sendAndWait(page, `[qa:fail-first] keyboard ${Date.now()}`, retry);
  const failedReplyId = await firstReply.getAttribute("data-message-id");
  await page.mouse.move(5, 795);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const failedRest = (await actionsAtRest(page)).flat();
  step("a failed reply shows Retry at rest", failedRest.some(({ label, opacity }) => label === "Retry" && opacity === 1), failedRest.map(({ label, opacity }) => `${label}@${opacity}`).join(","));
  const failedStops = await tabStops(page);
  step("Tab reaches a visible Retry on a failed reply", failedStops.some(({ label, opacity }) => label === "Retry" && opacity === 1), describeStops(failedStops));
  await shot("failed");

  await sendAndWait(page, "[qa:plain] after the failed reply", replies.nth(1).getByText("pong", { exact: true }));
  step("the failed reply stays before the follow-up reply", await firstReply.getAttribute("data-message-id") === failedReplyId);
  const earlierFailedStops = await tabStops(page);
  step("Tab reaches visible Regenerate on the earlier failed reply", earlierFailedStops.some(({ message, label, opacity }) => message === 1 && label === "Regenerate" && opacity === 1), describeStops(earlierFailedStops));

  // Save, Escape and Cancel close an editor and take its text box away. Focus goes back to the button that opened it.
  const editorChat = (await (await page.request.post(`${origin}/api/chats`)).json()).id;
  await page.goto(`${origin}/c/${editorChat}`);
  const codeReply = replies.nth(0);
  await sendAndWait(page, "[qa:wide-code] editors", codeReply.getByRole("button", { name: "Edit code", exact: true }));
  const focusAt = () => page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return "body";
    return element.getAttribute("aria-label") ?? element.textContent.trim();
  });
  async function closesTo(opener, close, what) {
    await opener.focus();
    await page.keyboard.press("Enter");
    await eventually(() => page.evaluate(() => document.activeElement?.tagName), (tag) => tag === "TEXTAREA", { timeoutMs: 3_000, what: `the editor's text box before ${what}` });
    await close();
    const back = await eventually(() => opener.evaluate((element) => element === document.activeElement).catch(() => false), Boolean, { timeoutMs: 3_000, what: `focus back on the opener after ${what}` }).catch(() => false);
    return { back, at: await focusAt() };
  }
  const editReply = codeReply.getByRole("button", { name: "Edit reply", exact: true });
  const editCode = codeReply.getByRole("button", { name: "Edit code", exact: true });
  const replyText = () => codeReply.innerText();

  let closed = await closesTo(editReply, () => page.keyboard.press("Escape"), "Escape in the reply editor");
  step("Escape in the reply editor returns focus to Edit reply", closed.back, `focus ${closed.at}`);
  closed = await closesTo(editReply, async () => {
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
  }, "Cancel in the reply editor");
  step("Cancel in the reply editor returns focus to Edit reply", closed.back, `focus ${closed.at}`);
  closed = await closesTo(editReply, async () => {
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Saved from the keyboard.");
    await page.keyboard.press("Control+Enter");
    await eventually(replyText, (text) => text.includes("Saved from the keyboard."), { timeoutMs: 10_000, what: "the saved reply text" });
  }, "saving the reply");
  step("Ctrl+Enter in the reply editor saves and returns focus to Edit reply", closed.back, `focus ${closed.at}`);
  await shot("reply-saved-focus");

  closed = await closesTo(editCode, () => page.keyboard.press("Escape"), "Escape in the code editor");
  step("Escape in the code editor returns focus to Edit code", closed.back, `focus ${closed.at}`);
  closed = await closesTo(editCode, async () => {
    await page.keyboard.type("# saved from the keyboard\n");
    await page.keyboard.press("Control+Enter");
    await eventually(replyText, (text) => text.includes("# saved from the keyboard"), { timeoutMs: 10_000, what: "the saved code" });
  }, "saving the code");
  step("Ctrl+Enter in the code editor saves and returns focus to Edit code", closed.back, `focus ${closed.at}`);
  await shot("code-saved-focus");

  const artifactReply = replies.nth(1);
  await sendAndWait(page, "[qa:artifact-version] editors", artifactReply.locator("[data-artifact-card]").getByRole("button", { name: "Edit code", exact: true }));
  closed = await closesTo(artifactReply.locator("[data-artifact-card]").getByRole("button", { name: "Edit code", exact: true }), () => page.keyboard.press("Escape"), "Escape in an artifact's code editor");
  step("Escape in an artifact's code editor returns focus to the card's Edit code", closed.back, `focus ${closed.at}`);

  const editArtifact = artifactReply.locator("[data-artifact-card]").getByRole("button", { name: "Edit code", exact: true });
  const editorOpen = () => page.locator("textarea[aria-label^='Edit']").count();
  for (const [opener, editor] of [[editReply, "reply editor"], [editCode, "code editor"], [editArtifact, "artifact's code editor"]]) {
    for (const [tabs, button] of [[1, "Cancel"], [2, "Save"]]) {
      const before = await replyText();
      let pressedOn = "";
      closed = await closesTo(opener, async () => {
        for (let tab = 0; tab < tabs; tab++) await page.keyboard.press("Tab");
        pressedOn = await focusAt();
        await page.keyboard.press("Escape");
      }, `Escape on ${button} in the ${editor}`);
      const open = await editorOpen();
      step(`Escape on ${button} in the ${editor} closes it and returns focus to its opener`, pressedOn === button && closed.back && open === 0 && (await replyText()) === before, `pressed on ${pressedOn}, focus ${closed.at}, open editors ${open}`);
      if (open) await page.getByRole("button", { name: "Cancel", exact: true }).click();
    }
  }

  const touch = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await touch.addCookies(await page.context().cookies());
    const phone = await touch.newPage();
    await phone.goto(`${origin}/c/${id}`);
    await phone.locator('[data-message-role="assistant"]').nth(1).getByText("pong", { exact: true }).waitFor({ timeout: 15_000 });
    const media = await phone.evaluate(() => `pointer:coarse=${matchMedia("(pointer: coarse)").matches}`);
    const touchRest = await actionsAtRest(phone);
    const shown = touchRest.length === 4 && touchRest.every((actions) => actions.length > 0 && actions.every(({ opacity }) => opacity === 1));
    step("touch shows every message's actions at rest", shown, `${media} ${describeRest(touchRest)}`);
    await shot("touch", phone);
    await checkCopy(phone, origin, phone.locator('[data-message-role="assistant"]').nth(1), (copy) => copy.tap(), step, "touch:");
  } finally {
    await touch.close();
  }
}
