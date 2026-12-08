import { eventually } from "../../../../src/lib/eventually.mjs";

const RAPID = [
  ["Tab", "Copy"],
  ["Shift+Tab", "Reload"],
  ["Tab", "Copy"],
  ["Tab", "Download"],
  ["Shift+Tab", "Copy"],
];

function recordTooltips() {
  const contents = () => [...document.querySelectorAll('[data-slot="tooltip-content"]')]
    .map((node) => `${node.childNodes[0]?.textContent}:${node.dataset.state}`);
  window.__tooltipTrace = [];
  document.addEventListener("tooltip.open", () => {
    window.__tooltipTrace.push({ event: "tooltip.open", focused: document.activeElement?.getAttribute("aria-label") ?? null, mounted: contents() });
  }, true);
  new MutationObserver((records) => {
    for (const record of records) {
      const node = record.target;
      if (node instanceof Element && node.matches('[data-slot="tooltip-trigger"]')) {
        window.__tooltipTrace.push({ trigger: node.getAttribute("aria-label"), state: node.getAttribute("data-state") });
      }
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-state"] });
}

async function snapshot(page) {
  return page.evaluate(() => ({
    active: document.activeElement?.getAttribute("aria-label") ?? null,
    tooltips: [...document.querySelectorAll('[data-slot="tooltip-content"]')]
      .map((node) => ({ label: node.childNodes[0]?.textContent, state: node.dataset.state })),
  }));
}

const twoFrames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const isOpen = (state, label) => state.tooltips.some((tooltip) => tooltip.label === label && tooltip.state !== "closed");
const isClosing = (state, label) => state.tooltips.some((tooltip) => tooltip.label === label && tooltip.state === "closed");
const format = (state) => `active ${state.active} tooltips ${JSON.stringify(state.tooltips.map((tooltip) => `${tooltip.label}:${tooltip.state}`))}`;
const settled = (page) => eventually(() => snapshot(page), (state) => !state.tooltips.some((tooltip) => tooltip.state === "closed"), { timeoutMs: 3_000, what: "closing tooltips to finish" });

const blur = (page) => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
const toolbar = (page) => page.locator('[aria-label="Artifact view"]').locator("..");

async function describedBy(page, label) {
  return toolbar(page).getByRole("button", { name: label, exact: true }).evaluate((node) => {
    const ids = (node.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
    return ids.map((id) => document.getElementById(id)).filter(Boolean).map((target) => ({ role: target.getAttribute("role"), text: target.textContent }));
  });
}

async function rapid(view, page, { step, shot, motion }) {
  const panel = toolbar(page);
  await panel.getByRole("button", { name: "Reload", exact: true }).focus();
  await eventually(() => snapshot(page), (state) => isOpen(state, "Reload"), { timeoutMs: 3_000, what: `${view} Reload tooltip to open on focus` });
  const lines = [`start ${format(await snapshot(page))}`];
  const keys = ["focus Reload"];
  for (const [key, label] of RAPID) {
    const before = await snapshot(page);
    keys.push(key);
    await page.keyboard.press(key);
    // Two frames, not eventually(): waiting longer lets the closing tooltip finish and hides the race under test.
    await twoFrames(page);
    const after = await snapshot(page);
    lines.push(`${key.padEnd(9)} ${format(after)}`);
    const returned = isClosing(before, label);
    if (motion && key === "Shift+Tab" && label === "Reload") {
      step(`${view} Reload tooltip is still closing when focus returns`, returned, format(before));
    }
    step(`${view} ${label} tooltip opens after ${keys.join(", ")}${returned ? " while it was closing" : ""}`, after.active === label && isOpen(after, label), format(after));
  }
  const rest = await settled(page);
  lines.push(`settled   ${format(rest)}`);
  step(`${view} Copy tooltip stays open after closing tooltips finish`, rest.active === "Copy" && isOpen(rest, "Copy"), format(rest));
  const described = await describedBy(page, "Copy");
  step(`${view} Copy is described by its open tooltip`, described.some((target) => target.role === "tooltip" && target.text === "Copy"), JSON.stringify(described));
  step(`${view} Copy keeps its aria-label`, (await toolbar(page).getByRole("button", { name: "Copy", exact: true }).count()) === 1);
  const trace = await page.evaluate(() => window.__tooltipTrace.splice(0));
  return { lines, trace };
}

async function returnShot(view, page, { step, shot }) {
  const panel = toolbar(page);
  await blur(page);
  await panel.getByRole("button", { name: "Reload", exact: true }).focus();
  await eventually(() => snapshot(page), (state) => isOpen(state, "Reload"), { timeoutMs: 3_000, what: `${view} Reload tooltip to open before the screenshot` });
  await page.keyboard.press("Tab");
  await twoFrames(page);
  await page.keyboard.press("Shift+Tab");
  await twoFrames(page);
  const box = await panel.boundingBox();
  await shot(`${view}-reload-returned`, page, { clip: { x: box.x + box.width - 200, y: box.y - 48, width: 200, height: box.height + 56 } });
  const state = await snapshot(page);
  step(`${view} screenshot shows focus back on Reload`, state.active === "Reload", format(state));
  return state;
}

async function deliberateClose(view, page, { step }) {
  const panel = toolbar(page);
  const reload = panel.getByRole("button", { name: "Reload", exact: true });
  await blur(page);
  await reload.focus();
  await eventually(() => snapshot(page), (state) => isOpen(state, "Reload"), { timeoutMs: 3_000, what: `${view} Reload tooltip to open before Escape` });
  await page.keyboard.press("Escape");
  const state = await settled(page);
  step(`${view} Escape closes the focused tooltip and keeps focus`, state.active === "Reload" && !isOpen(state, "Reload"), format(state));
}

async function hoverReturn(page, { step }) {
  const panel = toolbar(page);
  const reload = panel.getByRole("button", { name: "Reload", exact: true });
  const center = async (locator) => {
    const box = await locator.boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const [reloadX, reloadY] = await center(reload);
  const [awayX, awayY] = await center(panel.getByRole("tab", { name: "Preview", exact: true }));
  await blur(page);
  await page.mouse.move(reloadX, reloadY, { steps: 4 });
  await eventually(() => snapshot(page), (state) => isOpen(state, "Reload"), { timeoutMs: 3_000, what: "Reload tooltip to open on hover" });
  await page.mouse.move(awayX, awayY, { steps: 4 });
  const away = await eventually(() => snapshot(page), (state) => isClosing(state, "Reload"), { timeoutMs: 3_000, what: "Reload tooltip to start closing after the pointer leaves" });
  step("hover: pointer leaving Reload closes its tooltip", !isOpen(away, "Reload"), format(away));
  await page.mouse.move(reloadX, reloadY, { steps: 4 });
  await twoFrames(page);
  const back = await snapshot(page);
  step(`hover: Reload tooltip reopens when the pointer returns${isClosing(away, "Reload") ? " while it was closing" : ""}`, isOpen(back, "Reload"), format(back));
  await page.mouse.click(reloadX, reloadY);
  const clicked = await settled(page);
  step("click on Reload closes its tooltip", !isOpen(clicked, "Reload"), format(clicked));
}

// A touch gesture that ends with no click and no pointercancel must not stop a later keyboard focus from opening the
// tooltip, and a tap must open none while the keys still do (a phone with a keyboard has both).
async function touchThenKeys(view, page, { step }) {
  const panel = toolbar(page);
  const copy = panel.getByRole("button", { name: "Copy", exact: true });
  const reload = panel.getByRole("button", { name: "Reload", exact: true });
  await blur(page);
  await reload.focus();
  await eventually(() => snapshot(page), (state) => isOpen(state, "Reload"), { timeoutMs: 3_000, what: `${view} Reload tooltip to open before the touch` });
  await copy.evaluate((node) => {
    for (const type of ["pointerdown", "pointerup"]) node.dispatchEvent(new PointerEvent(type, { pointerType: "touch", bubbles: true }));
  });
  await page.keyboard.press("Tab");
  const afterKey = await eventually(() => snapshot(page), (state) => state.active === "Copy", { timeoutMs: 3_000, what: `${view} focus to reach Copy by Tab` });
  const opened = await eventually(() => snapshot(page), (state) => isOpen(state, "Copy"), { timeoutMs: 3_000, what: `${view} Copy tooltip to open on a keyboard focus` }).then(() => true, () => false);
  step(`${view} a touch with no click does not stop a later keyboard focus from opening the tooltip`, opened, format(opened ? await snapshot(page) : afterKey));

  await blur(page);
  await settled(page);
  await copy.tap();
  const tapped = await eventually(() => snapshot(page), (state) => state.active === "Copy", { timeoutMs: 3_000, what: `${view} focus to reach Copy by a tap` });
  step(`${view} a tap on Copy opens no tooltip`, !isOpen(tapped, "Copy"), format(tapped));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const back = await eventually(() => snapshot(page), (state) => state.active === "Copy" && isOpen(state, "Copy"), { timeoutMs: 3_000, what: `${view} Copy tooltip to open on a keyboard focus after a tap` }).then(
    (state) => state,
    () => snapshot(page),
  );
  step(`${view} keys open the tooltip again after a tap`, back.active === "Copy" && isOpen(back, "Copy"), format(back));
}

export default async function tooltipRefocus({ page, origin, step, shot }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill("[qa:artifact-html]");
  await composer.press("Enter");
  const reply = page.locator('[data-message-role="assistant"]').last();
  await reply.locator('[data-status="complete"]').waitFor({ timeout: 30_000 });
  await reply.getByRole("button", { name: /^Open / }).click();
  await page.locator('iframe[title="Artifact preview"]').waitFor({ timeout: 10_000 });
  const artifactUrl = page.url();
  step("artifact panel is open", new URL(artifactUrl).searchParams.has("artifact"));

  const views = [
    { name: "desktop", options: { viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" }, motion: true },
    { name: "phone", options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "no-preference" }, motion: true },
    { name: "reduced-motion", options: { viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" }, motion: false },
  ];
  const report = [];
  for (const view of views) {
    const context = await page.context().browser().newContext(view.options);
    try {
      await context.addCookies(await page.context().cookies());
      await context.addInitScript(recordTooltips);
      const tab = await context.newPage();
      await tab.goto(artifactUrl);
      await tab.locator('iframe[title="Artifact preview"]').waitFor({ timeout: 15_000 });
      const { lines, trace } = await rapid(view.name, tab, { step, shot, motion: view.motion });
      report.push(`## ${view.name}`, ...lines, "trace:", ...trace.map((entry) => JSON.stringify(entry)));
      report.push(`screenshot ${format(await returnShot(view.name, tab, { step, shot }))}`);
      await settled(tab);
      await deliberateClose(view.name, tab, { step });
      if (view.name === "desktop") await hoverReturn(tab, { step });
      if (view.name === "phone") await touchThenKeys(view.name, tab, { step });
    } finally {
      await context.close();
    }
  }
  console.log(report.join("\n"));
}
