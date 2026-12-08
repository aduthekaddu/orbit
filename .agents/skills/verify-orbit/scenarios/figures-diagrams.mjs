import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, chatIdOf, FIGURE, instrument, openNewChat, PART, send, settled, shareChat, stopSharing } from "../figure-kit.mjs";

// The state machine, the flow, the sequence and the Steps lesson under a hand, a key and a touch, at the widths where
// their layouts change: picking a state, lighting a node, tracing a request, stepping a lesson and a sequence, their
// text alternatives, Copy image, and model text that looks like markup. Assertions read what a reader sees.
const HOSTILE = ["<img src=x onerror=alert(1)>", '"><svg onload=x>', "javascript:alert(1)", "</text><script>"];
const text = (value) => (value ?? "").replace(/\s+/g, " ").trim();

/** Sends a tag in a new chat and returns its drawn figure, or null when the reply drew none of that kind. */
async function show(page, origin, tag, kind) {
  await openNewChat(page, origin);
  await send(page, `[qa:${tag}] Draw it.`);
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
  const figure = page.locator(`${PART} ${FIGURE}[data-figure="${kind}"][data-genui-state="ready"]`).first();
  const found = await figure.waitFor({ timeout: 20_000 }).then(() => true, () => false);
  if (!found) return null;
  await settled(page);
  return figure;
}

/** Sets the width of every figure's host, with no gutter bleed, as a side panel would; null puts it back. */
async function hostWidth(page, width) {
  await hostWidthNow(page, width);
  await settled(page);
}

/** The same, without waiting for animations to end: for a figure that is mid-trace or playing. */
async function hostWidthNow(page, width) {
  await page.evaluate((width) => {
    const style = document.getElementById("fig-diagrams-host") ?? Object.assign(document.head.appendChild(document.createElement("style")), { id: "fig-diagrams-host" });
    style.textContent = width === null ? "" : `[data-tool-name="render_ui"] { width: ${width}px !important; max-width: none !important; --fig-bleed: 0px !important; }`;
  }, width);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

const status = (figure) => figure.locator("[data-fig-status]").evaluate((node) => node.textContent.replace(/\s+/g, " ").trim());
const opacity = (locator) => locator.evaluateAll((nodes) => nodes.map((node) => Number(getComputedStyle(node).opacity)));

async function stateMachine(page, origin, step, shot) {
  const figure = await show(page, origin, "fig-states", "states");
  if (!figure) return step("StateMachine draws", false, '[data-figure="states"] not found');
  const drawing = figure.locator("svg[data-fig-drawing]");
  const names = await figure.locator("[data-state] [data-state-name]").allTextContents();
  step("StateMachine draws its 11 states with their names", names.length === 11 && names.includes("Awaiting payment") && names.includes("Return requested"), JSON.stringify(names));
  const finals = await figure.locator("[data-state] [data-outer]").count();
  step("the four final states have a double border", finals === 4, `${finals} outer borders`);
  const mode = await drawing.getAttribute("data-mode");
  step("at 880 px of drawing the main path runs across", mode === "row", `mode ${mode}`);
  const arrows = await figure.locator("[data-transition] path[data-edge]").evaluateAll((nodes) => nodes.map((node) => /^M[\d.]+,[\d.]+(L[\d.]+,[\d.]+)+$/.test(node.getAttribute("d") ?? "")));
  step("every transition draws an arrow with a head", arrows.length === 11 && arrows.every(Boolean) && (await figure.locator("[data-transition] [data-head]").count()) === 11, JSON.stringify(arrows));
  const caption = await figure.locator("[data-fig-caption]").textContent();
  const firstStop = await drawing.locator('[tabindex="0"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
  step("before any pick, the drawing's one tab stop is the initial state", firstStop.length === 1 && /^Cart, in progress/.test(firstStop[0] ?? ""), JSON.stringify(firstStop));

  // A click keeps the state and what it reaches at full strength; the rest drop to 0.3; the status line says what follows.
  await figure.getByRole("button", { name: /^Delivered,/ }).click();
  await settled(page);
  const faded = await opacity(figure.locator("[data-state][data-faded]"));
  const kept = await figure.locator("[data-state]:not([data-faded]) [data-state-name]").allTextContents();
  step("a picked state keeps itself and what it reaches at full strength, and the rest drop to 0.3", faded.length === 7 && faded.every((value) => Math.abs(value - 0.3) < 0.01) && JSON.stringify(kept.sort()) === JSON.stringify(["Completed", "Delivered", "Refunded", "Return requested"]), JSON.stringify({ faded, kept }));
  const said = await status(figure);
  step("the status line says what can follow the picked state", said === "Delivered can go to Completed (14 days pass), or Return requested (ask to return).", JSON.stringify(said));
  const captionShown = await figure.locator("[data-fig-caption]").evaluate((node) => getComputedStyle(node).visibility !== "hidden" && Number(getComputedStyle(node).opacity) > 0);
  step("while a state is picked the status line takes the caption's place", !captionShown && caption === "A typical online shop", JSON.stringify({ captionShown, caption }));
  await shot("states-picked");
  await figure.getByRole("button", { name: /^Delivered,/ }).click();
  await settled(page);
  step("a second click on the picked state clears the pick", (await figure.locator("[data-state][data-faded]").count()) === 0 && (await status(figure)) === "", await status(figure));

  // Keys: one tab stop, on the state last clicked; arrows move; Enter picks; a move while picked picks the next; Home;
  // Escape. Home first, so the walk starts from the initial state.
  await drawing.locator('[tabindex="0"]').focus();
  await page.keyboard.press("Home");
  const first = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  await page.keyboard.press("ArrowRight");
  const second = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  await page.keyboard.press("Enter");
  const picked = await status(figure);
  await page.keyboard.press("ArrowRight");
  const moved = { status: await status(figure), pressed: (await figure.locator('[data-state][aria-pressed="true"] [data-state-name]').allTextContents()).map((name) => name.trim()) };
  await page.keyboard.press("Home");
  const home = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  await page.keyboard.press("Escape");
  const cleared = await status(figure);
  const stops = await drawing.locator('[tabindex="0"]').count();
  step("the drawing keeps one tab stop, and Home goes to the initial state", stops === 1 && /^Cart, in progress/.test(first ?? ""), JSON.stringify({ stops, first }));
  step("arrow keys move between states, and Enter picks one", /^Awaiting payment/.test(second ?? "") && /^Awaiting payment can go to Paid \(pay\), Expired \(30 min pass\), or Cancelled \(cancel\)\.$/.test(picked), JSON.stringify({ second, picked }));
  // An arrow key only moves focus: the picked state stays picked, and the status line previews the focused one.
  step("an arrow key while a state is picked keeps the pick and previews the focused state", /^Paid can go to /.test(moved.status) && JSON.stringify(moved.pressed) === '["Awaiting payment"]', JSON.stringify(moved));
  step("Home goes to the initial state and Escape clears the pick", /^Cart/.test(home ?? "") && cleared === "", JSON.stringify({ home, cleared }));
  await page.keyboard.press("Tab");
  const left = await drawing.evaluate((node) => !node.contains(document.activeElement));
  step("one Tab leaves the drawing", left, "");

  // Narrower than 860 px of drawing, the main path runs down the left; a focused state keeps focus through the change.
  await drawing.getByRole("button", { name: /^Shipped,/ }).focus();
  await hostWidth(page, 840);
  const column = await drawing.evaluate((node) => ({ mode: node.getAttribute("data-mode"), lefts: [...node.querySelectorAll("[data-state][data-main] [data-block]")].map((rect) => Math.round(Number(rect.getAttribute("x")))) }));
  step("below 860 px of drawing the main path runs down the left", column.mode === "column" && column.lefts.length === 7 && new Set(column.lefts).size === 1, JSON.stringify(column));
  for (const width of [400, 280]) await hostWidth(page, width);
  const stillFocused = await page.evaluate(() => /^Shipped,/.test(document.activeElement?.getAttribute("aria-label") ?? ""));
  step("a focused state keeps focus through 880, 840, 400 and 280", stillFocused, "");
  await shot("states-280");
  await hostWidth(page, null);

  // Outline: each state and where it leads, as text; Escape gives focus back to Outline.
  await figure.hover();
  await figure.getByRole("button", { name: "Outline", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const outline = await dialog.evaluate((node) => ({ states: node.querySelectorAll("ul > li > strong").length, moves: [...node.querySelectorAll("ul ul li")].map((li) => li.textContent.trim()) }));
  step("Outline lists every state and each of its transitions as text", outline.states === 11 && outline.moves.length === 11 && outline.moves.includes("ask to return → Return requested"), JSON.stringify(outline).slice(0, 300));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  step("Escape gives focus back to Outline", (await page.evaluate(() => document.activeElement?.textContent?.trim())) === "Outline", "");
}

async function flow(page, origin, step, shot) {
  const figure = await show(page, origin, "fig-flow", "flow");
  if (!figure) return step("Flow draws", false, '[data-figure="flow"] not found');
  const drawing = figure.locator("svg[data-fig-drawing]");
  const counts = await drawing.evaluate((node) => ({ nodes: node.querySelectorAll("[data-node]").length, lanes: node.querySelectorAll("[data-lane]").length, laneNames: [...node.querySelectorAll("[data-lane-name]")].map((t) => t.textContent), stacks: node.querySelectorAll("[data-node] [data-back]").length, count: [...node.querySelectorAll("[data-count]")].map((t) => t.textContent), icons: node.querySelectorAll("[data-node] [data-icon]").length, edges: node.querySelectorAll("[data-flow-edge] path[data-edge]").length }));
  step("Flow draws 8 parts in 3 lanes with 7 edges and an icon each", counts.nodes === 8 && counts.lanes === 3 && JSON.stringify(counts.laneNames) === '["Edge","App","Data"]' && counts.edges === 7 && counts.icons === 8, JSON.stringify(counts));
  step("two app servers draw as a stack marked ×2", counts.stacks === 1 && JSON.stringify(counts.count) === '["×2"]', JSON.stringify(counts));

  // Hover lights the node, its edges and its neighbours; the rest dim to 0.4; its detail takes the status line.
  const app = figure.getByRole("button", { name: /^App servers/ });
  await app.hover();
  await settled(page);
  const lit = await drawing.evaluate((node) => ({ on: [...node.querySelectorAll("[data-node][data-on] [data-node-name]")].map((t) => t.textContent.trim()), near: [...node.querySelectorAll("[data-node][data-near] [data-node-name]")].map((t) => t.textContent.trim()).sort(), edges: node.querySelectorAll("[data-flow-edge][data-lit]").length, dim: [...node.querySelectorAll("[data-node]:not([data-on]):not([data-near])")].map((g) => Number(getComputedStyle(g).opacity)) }));
  step("hovering a node lights its edges and neighbours and dims the rest to 0.4", lit.on.length === 1 && JSON.stringify(lit.near) === JSON.stringify(["Cache", "Database", "Load balancer", "Queue"]) && lit.edges === 4 && lit.dim.length === 3 && lit.dim.every((value) => Math.abs(value - 0.4) < 0.01), JSON.stringify(lit));
  step("the hovered node's detail shows in the status line", (await status(figure)) === "App servers (2) Run your code. There are two, so one can fail or update while the other keeps serving.", await status(figure));
  await shot("flow-hover");
  await page.mouse.move(0, 0);
  await settled(page);
  step("moving away clears the light", (await status(figure)) === "" && (await drawing.locator("[data-node][data-on]").count()) === 0, await status(figure));

  // Keys: one tab stop, arrows move by position, focus shows the detail, Escape clears.
  await drawing.locator('[tabindex="0"]').focus();
  const firstFocus = await status(figure);
  await page.keyboard.press("ArrowDown");
  const down = await status(figure);
  await page.keyboard.press("ArrowRight");
  const right = await status(figure);
  await page.keyboard.press("Escape");
  step("a focused node shows its detail, and arrow keys move to the nearest node that way", /^Browser /.test(firstFocus) && /^CDN /.test(down) && /^Load balancer /.test(right), JSON.stringify({ firstFocus, down, right }));
  step("Escape clears the focused node's light", (await status(figure)) === "", await status(figure));

  // The trace: a dot travels the path and back in 2,400 ms; the status line names each stop as the dot reaches it.
  await page.evaluate(() => {
    window.__trace = [];
    const line = document.querySelector('[data-figure="flow"] [data-fig-status]');
    new MutationObserver(() => {
      const said = line.textContent.replace(/\s+/g, " ").trim();
      if (said && window.__trace.at(-1)?.said !== said) window.__trace.push({ said, at: performance.now() });
    }).observe(line, { subtree: true, childList: true, characterData: true });
  });
  const trace = figure.getByRole("button", { name: "Trace a request" });
  await trace.click();
  const dot = await eventually(() => figure.locator("[data-trace-dot]").evaluate((node) => node.getAnimations().map((animation) => animation.effect.getTiming().duration)), (durations) => durations.length > 0, { timeoutMs: 2_000, what: "the dot's travel" }).catch(() => []);
  const busy = await trace.getAttribute("aria-disabled");
  await shot("flow-trace");
  const narration = await eventually(() => page.evaluate(() => window.__trace.map((entry) => entry.said)), (said) => said.length >= 9 && said.at(-1).startsWith("Browser"), { timeoutMs: 8_000, what: "the trace's last stop" }).catch(() => page.evaluate(() => window.__trace.map((entry) => entry.said)));
  const stops = narration.map((said) => said.split(" ").slice(0, said.startsWith("Load") || said.startsWith("App") ? 2 : 1).join(" "));
  step("the trace moves a dot along the path in 2,400 ms", dot.length === 1 && Math.abs(dot[0] - 2400) <= 5, JSON.stringify(dot));
  step("the status line narrates each stop there and back", JSON.stringify(stops) === JSON.stringify(["Browser", "CDN", "Load balancer", "App servers", "Database", "App servers", "Load balancer", "CDN", "Browser"]) && /The answer arrives\.$/.test(narration.at(-1) ?? "") && /The answer passes back through\.$/.test(narration[5] ?? ""), JSON.stringify(narration));
  step("the trace button cannot start a second trace while one runs", busy === "true", `aria-disabled ${busy}`);
  const after = await eventually(() => status(figure), (said) => said === "", { timeoutMs: 5_000, what: "the trace to end" }).catch(() => "unended");
  step("after the trace the caption comes back", after === "" && (await trace.getAttribute("aria-disabled")) !== "true", JSON.stringify(after));

  // Narrow: under about 408 px every icon sits over its label.
  await hostWidth(page, 400);
  const stacked = await drawing.evaluate((node) => [...node.querySelectorAll("[data-node]")].map((g) => {
    const icon = g.querySelector("[data-icon]").getBoundingClientRect();
    const label = g.querySelector("[data-node-name]").getBoundingClientRect();
    return icon.bottom <= label.top + 1;
  }));
  step("under 408 px every icon sits over its label", stacked.length === 8 && stacked.every(Boolean), JSON.stringify(stacked));
  await shot("flow-400");
  await hostWidth(page, null);
}

async function steps(page, origin, step, shot) {
  await page.addInitScript(() => { window.__orbitFigureAnswers = []; });
  const figure = await show(page, origin, "fig-steps", "steps");
  if (!figure) return step("Steps draws", false, '[data-figure="steps"] not found');
  const count = () => figure.locator("[data-steps-count]").evaluate((node) => node.textContent.replace(/\s+/g, " ").trim());
  const say = figure.locator("[data-steps-say]");
  const cells = await figure.locator("[data-cell] [data-cell-value]").allTextContents();
  const pointers = () => figure.locator("[data-pointer]:not([data-gone])").evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
  step("Steps draws 10 cells, the first step, its pointers and its count", JSON.stringify(cells) === '["2","5","8","12","16","23","38","56","72","91"]' && JSON.stringify(await pointers()) === '["low","high"]' && (await count()) === "Step 1 of 5·0 comparisons", JSON.stringify({ cells, pointers: await pointers(), count: await count() }));
  const heights = [await say.evaluate((node) => node.parentElement.getBoundingClientRect().height)];
  const next = figure.getByRole("button", { name: "Next" });
  await next.click();
  const glide = await figure.locator('[data-pointer="mid"]').evaluate((node) => ({ property: getComputedStyle(node).transitionProperty, duration: getComputedStyle(node).transitionDuration }));
  await settled(page);
  heights.push(await say.evaluate((node) => node.parentElement.getBoundingClientRect().height));
  step("Next goes on: the probe appears and the count adds a comparison", (await count()) === "Step 2 of 5·1 comparison" && (await pointers()).includes("mid"), await count());
  step("pointers glide between cells", /translate/.test(glide.property) && glide.duration.split(",").some((value) => Math.abs(parseFloat(value) - 0.32) < 0.001), JSON.stringify(glide));
  await next.click();
  await settled(page);
  heights.push(await say.evaluate((node) => node.parentElement.getBoundingClientRect().height));
  const faded = await opacity(figure.locator("[data-cell][data-out]"));
  step("cells outside the window fade", faded.length === 5 && faded.every((value) => Math.abs(value - 0.3) < 0.01), JSON.stringify(faded));
  await shot("steps-step3");
  await figure.getByRole("button", { name: "Back" }).click();
  await settled(page);
  step("Back goes back a step", (await count()) === "Step 2 of 5·1 comparison", await count());
  await figure.locator("[data-steps-stage]").focus();
  await page.keyboard.press("ArrowRight");
  const arrowed = await count();
  await page.keyboard.press("End");
  await settled(page);
  heights.push(await say.evaluate((node) => node.parentElement.getBoundingClientRect().height));
  const found = await figure.locator("[data-cell]").evaluateAll((nodes) => nodes.findIndex((node) => node.hasAttribute("data-found")));
  step("an arrow key steps, and End goes to the last step", arrowed === "Step 3 of 5·2 comparisons" && (await count()) === "Step 5 of 5·3 comparisons", JSON.stringify({ arrowed, end: await count() }));
  step("finding 23 ends with its cell marked", found === 5 && (await figure.locator("[data-cell][data-found] [data-check]").count()) === 1 && /^Found 23 at index 5/.test(await say.textContent()), JSON.stringify({ found }));
  step("the sentence keeps one height at every step, so the controls never move", new Set(heights.map((value) => Math.round(value))).size === 1, JSON.stringify(heights));
  await shot("steps-found");
  const answered = await page.evaluate(() => window.__orbitFigureAnswers);
  step("arriving at the last step raises one steps answer", JSON.stringify(answered) === JSON.stringify([{ kind: "steps", completed: 5, total: 5 }]), JSON.stringify(answered));
  await page.keyboard.press("Home");
  await page.keyboard.press("End");
  step("going back and arriving again raises it again", (await page.evaluate(() => window.__orbitFigureAnswers.length)) === 2, "");

  // Autoplay: one step every 1,500 ms, and it stops at the end.
  await page.keyboard.press("Home");
  await page.evaluate(() => {
    window.__counts = [];
    const node = document.querySelector('[data-figure="steps"] [data-steps-count]');
    new MutationObserver(() => window.__counts.push({ said: node.textContent, at: performance.now() })).observe(node, { subtree: true, childList: true, characterData: true });
  });
  const play = figure.getByRole("button", { name: "Autoplay" });
  await play.click();
  const pressed = await figure.locator('[aria-pressed="true"]').filter({ hasText: "Pause" }).count();
  const played = await eventually(() => page.evaluate(() => window.__counts.map((entry) => ({ said: entry.said.replace(/\s+/g, " "), at: entry.at }))), (entries) => entries.some((entry) => entry.said.startsWith("Step 5 of 5")), { timeoutMs: 10_000, what: "Autoplay to reach the end" }).catch(() => []);
  const arrivals = played.filter((entry, i) => i === 0 || entry.said !== played[i - 1].said).map((entry) => entry.at);
  const gaps = arrivals.slice(1).map((at, i) => Math.round(at - arrivals[i]));
  step("Autoplay steps on every 1,500 ms", pressed === 1 && gaps.length >= 3 && gaps.every((gap) => Math.abs(gap - 1500) <= 150), JSON.stringify({ pressed, gaps }));
  const stopped = await eventually(() => figure.getByRole("button", { name: "Autoplay" }).count(), (n) => n === 1, { timeoutMs: 3_000, what: "Autoplay to stop" }).catch(() => 0);
  step("Autoplay stops at the last step", stopped === 1 && (await count()).startsWith("Step 5 of 5"), await count());

  // All steps: every sentence as a numbered list.
  await figure.hover();
  await figure.getByRole("button", { name: "All steps", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const all = await dialog.locator("ol > li").allTextContents();
  step("All steps lists every step's sentence", all.length === 5 && /^The list is sorted/.test(all[0]) && /^Found 23/.test(all[4]), JSON.stringify(all.map((t) => t.slice(0, 20))));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  step("Escape gives focus back to All steps", (await page.evaluate(() => document.activeElement?.textContent?.trim())) === "All steps", "");

  // The progress bar: a segment goes to its step.
  await figure.getByRole("button", { name: "Step 3", exact: true }).click();
  step("a progress segment goes to its step", (await count()) === "Step 3 of 5·2 comparisons", await count());
}

async function sequence(page, origin, step, shot) {
  const figure = await show(page, origin, "fig-sequence", "sequence");
  if (!figure) return step("Sequence draws", false, '[data-figure="sequence"] not found');
  const count = () => figure.locator("[data-sequence-count]").textContent();
  const rest = await figure.evaluate((node) => ({
    actors: [...node.querySelectorAll("[data-actor] text")].map((t) => t.textContent),
    shown: node.querySelectorAll("[data-message][data-shown]").length,
    chips: [...node.querySelectorAll("[data-chip][data-shown] text")].map((t) => t.textContent),
    now: [...node.querySelectorAll("[data-chip][data-now] text")].map((t) => t.textContent),
  }));
  step("at rest the whole exchange shows, with the final states as chips", JSON.stringify(rest.actors) === '["Client","Server"]' && rest.shown === 3 && JSON.stringify(rest.now) === '["ESTABLISHED","ESTABLISHED"]' && rest.chips.length === 6 && (await count()) === "Step 3 of 3", JSON.stringify({ ...rest, count: await count() }));
  const next = figure.getByRole("button", { name: "Next" });
  step("Next cannot go past the last step and keeps its place in the tab order", (await next.getAttribute("aria-disabled")) === "true", "");
  await figure.getByRole("button", { name: "Back" }).click();
  await settled(page);
  step("Back steps to message 2: the third arrow hides and its sentence shows", (await count()) === "Step 2 of 3" && (await figure.locator("[data-message][data-shown]").count()) === 2 && /^The server sends its own starting number/.test(await figure.locator("[data-sequence-say]").textContent()), await count());
  await shot("sequence-step2");
  await figure.getByRole("button", { name: "Back" }).focus();
  await page.keyboard.press("Home");
  step("Home steps to the start, before any message, with the introduction", (await count()) === "Step 0 of 3" && /^The server is listening/.test(await figure.locator("[data-sequence-say]").textContent()), await count());
  await page.keyboard.press("End");
  step("End steps to the last message", (await count()) === "Step 3 of 3", await count());
  await page.keyboard.press("ArrowLeft");
  step("an arrow key steps back", (await count()) === "Step 2 of 3", await count());

  // Replay: from the start, each arrow draws in 320 ms, one after the other, to the end (the arrows' draw-ins are
  // recorded as they start, by the page's own record of animate()).
  await page.evaluate(() => { window.__arrowDraws = []; });
  await figure.getByRole("button", { name: "Replay" }).click();
  const replayed = await eventually(() => count(), (said) => said === "Step 3 of 3", { timeoutMs: 8_000, what: "Replay to reach the end" }).catch(() => "");
  await settled(page);
  const arrows = await page.evaluate(() => window.__arrowDraws);
  step("Replay draws each arrow in 320 ms, one after the other, to the end", replayed === "Step 3 of 3" && JSON.stringify(arrows.map((arrow) => arrow.message)) === "[0,1,2]" && arrows.every((arrow) => Math.abs(arrow.duration - 320) <= 5), JSON.stringify({ replayed, arrows }));

  await figure.hover();
  await figure.getByRole("button", { name: "Outline", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const items = await dialog.locator("ol > li").allTextContents();
  step("Outline lists each message with its sender, receiver and values", items.length === 3 && /^Client → Server: SYN/.test(items[0]) && /seq = 100/.test(items[0]), JSON.stringify(items.map((t) => t.slice(0, 40))));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // Narrow: the lifelines sit 56 px from the sides and the messages 86 px apart.
  await hostWidth(page, 375);
  const narrow = await figure.locator("svg[data-fig-drawing]").evaluate((svg) => {
    const box = svg.getBoundingClientRect();
    const lines = [...svg.querySelectorAll("[data-lifeline]")].map((line) => line.getBoundingClientRect().left - box.left);
    const ys = [...svg.querySelectorAll("[data-message-label]")].map((t) => Number(t.getAttribute("y")));
    return { left: Math.round(lines[0]), right: Math.round(box.width - lines.at(-1)), gap: ys[1] - ys[0] };
  });
  step("a narrow sequence sets its lifelines 56 px from the sides and its messages 86 px apart", Math.abs(narrow.left - 56) <= 1 && Math.abs(narrow.right - 56) <= 1 && narrow.gap === 86, JSON.stringify(narrow));
  await hostWidth(page, null);
}

async function touch(page, origin, step) {
  // On a phone a tap picks a state and a second tap clears it: the tap's focus never undoes its own click.
  const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  try {
    const phone = await context.newPage();
    const states = await show(phone, origin, "fig-states", "states");
    if (!states) return step("on a phone a tap picks a state", false, '[data-figure="states"] not found');
    const paid = states.getByRole("button", { name: /^Paid,/ });
    await paid.tap();
    const tapped = await status(states);
    await paid.tap();
    step("on a phone a tap picks a state, and a second tap clears it", /^Paid can go to/.test(tapped) && (await status(states)) === "", JSON.stringify({ tapped, after: await status(states) }));
    const flowFigure = await show(phone, origin, "fig-flow", "flow");
    if (!flowFigure) return step("on a phone a tap lights a node", false, '[data-figure="flow"] not found');
    const db = flowFigure.getByRole("button", { name: /^Database/ });
    await db.tap();
    const lit = await status(flowFigure);
    // Focus moving to another node, and away again, previews it and then gives the tapped node back.
    await flowFigure.getByRole("button", { name: /^Cache/ }).focus();
    const previewed = await status(flowFigure);
    await phone.evaluate(() => document.activeElement?.blur());
    const kept = { status: await status(flowFigure), pressed: await flowFigure.locator('[data-node][aria-pressed="true"] [data-node-name]').allTextContents() };
    step("on a phone a tapped node keeps its light when focus visits another node and leaves", /^Cache /.test(previewed) && /^Database The source of truth/.test(kept.status) && JSON.stringify(kept.pressed.map((name) => name.trim())) === '["Database"]', JSON.stringify({ previewed, kept }));
    await db.tap();
    step("on a phone a tap lights a node and shows its detail, and a second tap clears it", /^Database The source of truth/.test(lit) && (await status(flowFigure)) === "", JSON.stringify({ lit, after: await status(flowFigure) }));
  } finally {
    await context.close();
  }
}

async function copyImage(page, origin, step) {
  // What Copy image draws, read where the exporter writes it: each arrow's path and each name, in the screen's order.
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, storageState: await page.context().storageState() });
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await context.addInitScript(() => {
      window.__copy = { svgs: [] };
      const source = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
      Object.defineProperty(HTMLImageElement.prototype, "src", {
        ...source,
        set(value) {
          const markup = String(value);
          if (markup.startsWith("data:image/svg+xml")) window.__copy.svgs.push(decodeURIComponent(markup.slice(markup.indexOf(",") + 1)));
          source.set.call(this, value);
        },
      });
    });
    const tab = await context.newPage();
    for (const [tag, kind, wanted] of [["fig-states", "states", 11], ["fig-flow", "flow", 7], ["fig-sequence", "sequence", 3]]) {
      const figure = await show(tab, origin, tag, kind);
      if (!figure) {
        step(`Copy image of the ${kind} keeps every arrow and name`, false, `[data-figure="${kind}"] not found`);
        continue;
      }
      await figure.hover();
      await figure.getByRole("button", { name: "Copy image" }).click();
      await eventually(() => figure.locator("[data-fig-actions]").innerText(), (said) => /Copied|Not copied/.test(said), { timeoutMs: 15_000, what: `the copy of ${kind}` }).catch(() => "");
      const svg = (await tab.evaluate(() => window.__copy.svgs))[0] ?? "";
      const onScreen = await figure.locator("svg[data-fig-drawing] text").evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).display !== "none").map((node) => node.textContent));
      const copied = [...svg.matchAll(/<text\b[^>]*>(.*?)<\/text>/g)].map((match) => match[1].replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
      const edges = [...svg.matchAll(/<(path|line)\b[^>]*>/g)].filter((match) => / d="M/.test(match[0]) || /<line\b/.test(match[0])).length;
      step(`Copy image of the ${kind} keeps every arrow and every name, in the screen's order`, edges >= wanted && copied.length > 0 && JSON.stringify(copied) === JSON.stringify(onScreen), `${edges} lines; copied ${JSON.stringify(copied.slice(0, 5))}, on screen ${JSON.stringify(onScreen.slice(0, 5))}`);
    }
  } finally {
    await context.close();
  }
}

async function hostile(page, origin, step) {
  await openNewChat(page, origin);
  await send(page, "[qa:fig-diagrams-hostile] Draw them.");
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
  const drawn = await eventually(() => page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).count(), (n) => n === 4, { timeoutMs: 20_000, what: "the four hostile figures" }).catch(() => 0);
  await settled(page);
  const read = await page.locator(PART).last().evaluate((node) => ({ tags: node.querySelectorAll("img, script, [onerror], [onload]").length, text: node.textContent }));
  const missing = HOSTILE.filter((value) => !read.text.includes(value.slice(0, 19)));
  step("model text that looks like markup draws as text in all four figures", drawn === 4 && read.tags === 0 && missing.length === 0, JSON.stringify({ drawn, tags: read.tags, missing }));
}

async function below(page, origin, step) {
  // A saved and a shared chat of a diagram, a paragraph and a second diagram, then the reply's closing line: each
  // diagram takes its data's height, so a reload or a share must paint it at that height from the first paint, and the
  // text under each never moves. The reader's context starts with an empty cache, so each drawing's code downloads.
  for (const [tag, last] of [["fig-below-diagrams", "flow"], ["fig-below-lessons", "steps"]]) {
    const url = await ask(page, origin, `[qa:${tag}] Two figures and a paragraph.`).catch(() => null);
    if (!url) {
      step(`[qa:${tag}] draws`, false, "the reply did not settle");
      continue;
    }
    for (const label of ["reload", "share"]) {
      const shared = label === "share" ? await shareChat(page, origin, chatIdOf(url)) : null;
      const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, ...(shared ? {} : { storageState: await page.context().storageState() }) });
      try {
        await context.addInitScript(instrument);
        await context.addInitScript(() => {
          window.__belowTops = { between: [], after: [] };
          // From each line's first paint: a copy the page holds unseen until the figures above it are laid out is not
          // on screen yet.
          const look = () => {
            const lines = [...document.querySelectorAll("p")];
            for (const [key, start] of [["between", "The balance grows faster"], ["after", "Done."]]) {
              const text = lines.find((node) => node.textContent.startsWith(start));
              const message = text?.closest("[data-message-role]");
              if (text && message && text.checkVisibility({ visibilityProperty: true })) window.__belowTops[key].push(Math.round((text.getBoundingClientRect().top - message.getBoundingClientRect().top) * 10) / 10);
            }
            if (window.__belowTops.after.length < 120) requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        });
        const reader = await context.newPage();
        await reader.goto(shared ? `${origin}${shared.url}` : url);
        const drawn = await reader.locator(`${FIGURE}[data-figure="${last}"][data-genui-state="ready"]`).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
        await settled(reader);
        const read = await reader.evaluate(() => ({ shifts: window.__fig.shifts.filter((shift) => shift.inThread), between: [...new Set(window.__belowTops.between)], after: [...new Set(window.__belowTops.after)] }));
        step(`[qa:${tag}] ${label}: both figures draw with zero layout shift in the thread`, drawn && read.shifts.length === 0, JSON.stringify({ drawn, shifts: read.shifts }).slice(0, 300));
        step(`[qa:${tag}] ${label}: the text under each figure keeps its place from first paint`, drawn && read.between.length === 1 && read.after.length === 1, JSON.stringify({ between: read.between, after: read.after }));
      } finally {
        await context.close();
        if (shared) await stopSharing(page, origin, chatIdOf(url));
      }
    }
  }
}

async function replace(page, origin, step) {
  // A provider that numbers its calls can send one call id on two branches. Moving between the branches must draw
  // each lesson from its own first step: a lesson left on step five must not carry that step into a two-step lesson.
  const url = await ask(page, origin, "[qa:fig-replace] Draw it.").catch(() => null);
  if (!url) return step("[qa:fig-replace] draws", false, "the reply did not settle");
  const lesson = () => page.locator(`${PART} ${FIGURE}[data-figure="steps"]`).first();
  const count = () => lesson().locator("[data-steps-count]").evaluate((node) => node.textContent.replace(/\s+/g, " ").trim()).catch(() => null);
  const promptPicker = page.locator("[data-turn-id] [data-branch-picker]").first();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await lesson().locator("[data-steps-stage]").focus();
  await page.keyboard.press("End");
  const atEnd = await eventually(count, (value) => value?.startsWith("Step 5 of 5"), { timeoutMs: 5_000, what: "the five-step lesson at its last step" }).catch(() => null);
  const prompt = page.locator("[data-turn-id]").first();
  await prompt.hover();
  await prompt.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill("[qa:fig-replace-short] Draw it.");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
  await promptPicker.getByText("2 / 2", { exact: true }).waitFor({ timeout: 10_000 }).catch(() => {});
  await promptPicker.getByRole("button", { name: "Previous", exact: true }).click();
  await eventually(count, (value) => value?.startsWith("Step 1 of 5"), { timeoutMs: 10_000, what: "the five-step lesson" }).catch(() => null);
  await lesson().locator("[data-steps-stage]").focus();
  await page.keyboard.press("End");
  const again = await eventually(count, (value) => value?.startsWith("Step 5 of 5"), { timeoutMs: 5_000, what: "the five-step lesson at its last step again" }).catch(() => null);
  await promptPicker.getByRole("button", { name: "Next", exact: true }).click();
  const short = await eventually(count, (value) => value?.startsWith("Step 1 of 2"), { timeoutMs: 10_000, what: "the two-step lesson at its first step" }).catch(() => null);
  await settled(page);
  const state = await lesson().getAttribute("data-genui-state").catch(() => null);
  step("[qa:fig-replace] a lesson on another branch under the same call id draws from its own first step", atEnd !== null && again !== null && short !== null && state === "ready" && errors.length === 0, JSON.stringify({ atEnd, again, short, state, errors: errors.slice(0, 2) }));
}

/** A lesson of 16 six-letter cells at 360 px: the values stay whole inside their cells, the row scrolls sideways and
 * follows the step, and no two pointer labels ever touch. */
async function wideLesson(page, origin, step) {
  const figure = await show(page, origin, "fig-stress", "steps");
  if (!figure) return step("the 16-cell lesson draws", false, '[data-figure="steps"] not found in the stress set');
  await hostWidth(page, 360);
  const stage = figure.locator("[data-steps-stage]");
  const fit = await figure.locator("[data-cell]").evaluateAll((cells) => cells.map((cell) => {
    const box = cell.getBoundingClientRect();
    const value = cell.querySelector("[data-cell-value]");
    const text = value.getBoundingClientRect();
    return { value: value.textContent, size: parseFloat(getComputedStyle(value).fontSize), inside: text.left >= box.left - 0.5 && text.right <= box.right + 0.5 };
  }));
  step("at 360 px every cell holds its whole value at 12 px or more", fit.length === 16 && fit.every((cell) => cell.inside && cell.size >= 12), JSON.stringify(fit.filter((cell) => !cell.inside || cell.size < 12).slice(0, 4)));
  const scroll = await stage.evaluate((node) => ({ overflow: getComputedStyle(node).overflowX, wide: node.scrollWidth - node.clientWidth }));
  step("the row scrolls sideways when its cells do not fit", scroll.overflow === "auto" && scroll.wide > 1, JSON.stringify(scroll));
  const read = () => figure.evaluate((fig) => {
    const view = fig.querySelector("[data-steps-stage]").getBoundingClientRect();
    const labels = [...fig.querySelectorAll("[data-pointer]:not([data-gone]) [data-pointer-name]")].map((node) => ({ name: node.closest("[data-pointer]").getAttribute("data-pointer"), box: node.getBoundingClientRect() }));
    const touching = labels.flatMap((a, i) => labels.slice(i + 1).filter((b) => Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 0.5 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 0.5).map((b) => `${a.name}/${b.name}`));
    const mid = labels.find((label) => label.name === "mid")?.box;
    return { count: fig.querySelector("[data-steps-count] span").textContent, touching, midInView: Boolean(mid) && mid.left >= view.left - 0.5 && mid.right <= view.right + 0.5 };
  });
  // A row that scrolls keeps its arrow keys: Right scrolls it, and the lesson stays on its step.
  await stage.focus();
  const scrolled = await stage.evaluate((node) => node.scrollLeft);
  const room = await stage.evaluate((node) => node.scrollWidth - node.clientWidth - node.scrollLeft);
  await page.keyboard.press(room > 2 ? "ArrowRight" : "ArrowLeft");
  const moved = await eventually(() => stage.evaluate((node) => node.scrollLeft), (left) => Math.abs(left - scrolled) > 1, { timeoutMs: 2_000, what: "the focused row to scroll" }).catch((error) => error.message.slice(0, 80));
  const stayed = await figure.locator("[data-steps-count] span").first().textContent();
  step("a focused row wider than the figure scrolls on an arrow key, and the lesson stays on its step", typeof moved === "number" && stayed === "Step 1 of 12", JSON.stringify({ scrolled, moved, stayed }));
  // The lesson's keys work from its controls.
  await figure.locator("[data-steps-controls] button").first().focus();
  await page.keyboard.press("Home");
  const seen = [];
  // Each step at rest: the pointers have glided there (labels pass each other on the way) and the row has followed.
  for (let k = 1; k <= 12; k++) {
    await eventually(read, (state) => state.count === `Step ${k} of 12`, { timeoutMs: 3_000, what: `step ${k}` }).catch(() => null);
    await settled(page);
    seen.push(await eventually(read, (state) => state.midInView, { timeoutMs: 3_000, what: `step ${k} with its probe in view` }).catch(read));
    if (k < 12) await page.keyboard.press("ArrowRight");
  }
  step("at every step the probe's label is in view", seen.every((state) => state.midInView), JSON.stringify(seen.filter((state) => !state.midInView).map((state) => state.count)));
  step("at every step no two pointer labels touch", seen.every((state) => state.touching.length === 0), JSON.stringify(seen.filter((state) => state.touching.length).map((state) => `${state.count}: ${state.touching.join(" ")}`).slice(0, 4)));
  await hostWidth(page, null);
}

const pressedNames = (figure, selector) => figure.locator(`${selector}[aria-pressed="true"]`).evaluateAll((nodes) => nodes.map((node) => node.textContent.replace(/\s+/g, " ").trim()));

/** A key only moves focus, and Enter, Space or Escape change what is picked; a trace follows the layout it started in. */
async function hands(page, origin, step) {
  const machine = await show(page, origin, "fig-states", "states");
  if (!machine) return step("StateMachine under a key", false, '[data-figure="states"] not found');
  const drawing = machine.locator("svg[data-fig-drawing]");
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label")?.split(",")[0] ?? "");
  // Before any pick, moving focus previews what can follow the focused state.
  await drawing.locator('[tabindex="0"]').focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  const preview = { focused: await focused(), status: await status(machine), pressed: await pressedNames(machine, "[data-state]") };
  step("moving focus with no state picked previews the focused state's transitions", preview.focused !== "" && preview.status.startsWith(`${preview.focused} `) && preview.pressed.length === 0, JSON.stringify(preview));
  // With a state picked, an arrow key inspects another one and leaves the pick alone; Escape clears it.
  await machine.getByRole("button", { name: /^Delivered,/ }).click();
  await page.keyboard.press("ArrowLeft");
  const inspect = { focused: await focused(), status: await status(machine), pressed: await pressedNames(machine, "[data-state]"), faded: await machine.locator("[data-state][data-faded]").count() };
  step("an arrow key with a state picked previews the focused one and keeps the pick", inspect.focused !== "Delivered" && inspect.status.startsWith(`${inspect.focused} `) && JSON.stringify(inspect.pressed) === '["Delivered"]' && inspect.faded === 7, JSON.stringify(inspect));
  await page.keyboard.press("Escape");
  const cleared = { status: await status(machine), pressed: await pressedNames(machine, "[data-state]") };
  step("Escape clears the pick and the preview", cleared.status === "" && cleared.pressed.length === 0, JSON.stringify(cleared));

  const flowFigure = await show(page, origin, "fig-flow", "flow");
  if (!flowFigure) return step("Flow under a key", false, '[data-figure="flow"] not found');
  const flowDrawing = flowFigure.locator("svg[data-fig-drawing]");
  await flowDrawing.locator('[tabindex="0"]').focus();
  await page.keyboard.press("Enter");
  const entered = { status: await status(flowFigure), pressed: await pressedNames(flowFigure, "[data-node]") };
  await page.keyboard.press("ArrowDown");
  const visited = { status: await status(flowFigure), pressed: await pressedNames(flowFigure, "[data-node]") };
  step("Enter picks the focused node, and moving focus previews another and keeps the pick", /^Browser /.test(entered.status) && entered.pressed.length === 1 && /^CDN /.test(visited.status) && JSON.stringify(visited.pressed) === JSON.stringify(entered.pressed), JSON.stringify({ entered, visited }));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Space");
  const spaced = await pressedNames(flowFigure, "[data-node]");
  await page.keyboard.press("Space");
  const unspaced = await pressedNames(flowFigure, "[data-node]");
  step("Space picks the focused node, a second Space clears it, and Escape clears a pick", spaced.length === 1 && unspaced.length === 0 && (await flowFigure.locator("[data-node][data-on]").count()) === 0, JSON.stringify({ spaced, unspaced }));

  // A trace follows the layout it started in: narrowing the figure ends it, and no stop lights in the new layout.
  const trace = flowFigure.getByRole("button", { name: "Trace a request" });
  await trace.click();
  await flowFigure.locator("svg.tracing").waitFor({ timeout: 2_000 });
  await hostWidthNow(page, 400);
  const ended = await eventually(
    () => flowFigure.evaluate((fig) => ({ tracing: fig.querySelector("svg.tracing") !== null, lit: fig.querySelectorAll("[data-node][data-lit]").length, dot: fig.querySelector("[data-trace-dot]").getAnimations().length })),
    (state) => !state.tracing && state.lit === 0 && state.dot === 0,
    { timeoutMs: 1_500, what: "the trace to end with the layout" },
  ).catch((error) => error.message.slice(0, 160));
  step("narrowing the figure during a trace ends it, with no stop lit and no dot travelling", typeof ended === "object", String(ended));
  await settled(page);
  await hostWidth(page, null);
}

/** At 120 px every drawing keeps a width its boxes fit in, inside a named sideways scroller the keyboard reaches. */
async function narrowest(page, origin, step) {
  for (const [tag, kind] of [["fig-states", "states"], ["fig-flow", "flow"], ["fig-sequence-quiet", "sequence"]]) {
    const figure = await show(page, origin, tag, kind);
    if (!figure) {
      step(`${kind} at 120 px`, false, `[data-figure="${kind}"] not found`);
      continue;
    }
    await hostWidth(page, 120);
    const read = await figure.evaluate((fig) => {
      const svg = fig.querySelector("svg[data-fig-drawing]");
      const scroller = svg.closest("[tabindex]");
      const heads = [...fig.querySelectorAll("[data-actor-head]")].map((rect) => Math.round(rect.getBoundingClientRect().width));
      return {
        drawing: Math.round(svg.getBoundingClientRect().width),
        scroller: scroller !== null && scroller !== svg && scroller.getAttribute("tabindex") === "0" && /auto|scroll/.test(getComputedStyle(scroller).overflowX) && Boolean(scroller.getAttribute("aria-label")),
        sideways: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        heads,
      };
    });
    const focusable = await figure.evaluate((fig) => {
      const scroller = fig.querySelector("svg[data-fig-drawing]").closest("[tabindex]");
      scroller?.focus();
      return document.activeElement === scroller;
    });
    step(`${kind} at 120 px keeps its drawing wide in a named scroller the keyboard reaches, and the page does not scroll`, read.drawing >= 160 && read.scroller && read.sideways > 0 && focusable && read.page <= 0 && read.heads.every((width) => width >= 40), JSON.stringify({ ...read, focusable }));
    await hostWidth(page, null);
  }
}

/** One live region says the step number with its sentence, and the Outline of a sequence says what each actor is in. */
async function announce(page, origin, step) {
  const quiet = await show(page, origin, "fig-sequence-quiet", "sequence");
  if (!quiet) return step("Sequence announces", false, '[data-figure="sequence"] not found');
  const live = (figure) => figure.locator("[aria-live]").evaluateAll((nodes) => nodes.map((node) => node.textContent.replace(/\s+/g, " ").trim()).filter(Boolean));
  await quiet.getByRole("button", { name: "Back" }).focus();
  await page.keyboard.press("Home");
  const said = [];
  for (let k = 1; k <= 4; k++) {
    await page.keyboard.press("ArrowRight");
    said.push(await eventually(() => live(quiet), (lines) => lines.length === 1 && lines[0].includes(`Step ${k} of 4`), { timeoutMs: 1_500, what: `the live region at step ${k}` }).catch(async () => live(quiet)));
  }
  step("a sequence's one live region says each step's number, with its sentence when it has one", said.every((lines, i) => lines.length === 1 && lines[0].includes(`Step ${i + 1} of 4`)) && said[0][0].includes("The app asks the hub") && said[3][0].includes("The hub tells the app"), JSON.stringify(said));
  await quiet.hover();
  await quiet.getByRole("button", { name: "Outline", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const outline = (await dialog.textContent()).replace(/\s+/g, " ");
  step("a sequence's Outline gives each actor's first state and what each message changes", /App[^.]*Idle/.test(outline) && /Lamp[^.]*Off/.test(outline) && /App becomes Ready/.test(outline) && /Lamp becomes On/.test(outline), outline.slice(0, 300));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  const lesson = await show(page, origin, "fig-steps", "steps");
  if (!lesson) return step("Steps announces", false, '[data-figure="steps"] not found');
  await lesson.getByRole("button", { name: "Back" }).focus();
  const said2 = [];
  for (let k = 1; k <= 5; k++) {
    await page.keyboard.press(k === 1 ? "Home" : "ArrowRight");
    const text = await lesson.locator("[data-steps-say]").textContent();
    said2.push(await eventually(() => live(lesson), (lines) => lines.length === 1 && lines[0].includes(`Step ${k} of 5`) && lines[0].includes(text.slice(0, 30)), { timeoutMs: 1_500, what: `the live region at step ${k}` }).catch(async () => live(lesson)));
  }
  step("a lesson's one live region says each step's number with its sentence", said2.length === 5 && said2.every((lines, i) => lines.length === 1 && lines[0].includes(`Step ${i + 1} of 5`)), JSON.stringify(said2.map((lines) => lines[0]?.slice(0, 50))));
}

/** Autoplay keeps its pace through a resize and stops for reduced motion; absent pointers never draw; forced colors keep the cues. */
async function lesson(page, origin, step) {
  const figure = await show(page, origin, "fig-steps", "steps");
  if (!figure) return step("Steps care", false, '[data-figure="steps"] not found');
  const count = () => figure.locator("[data-steps-count] span").first().textContent();
  const absent = await page.evaluate(() => ({ drawn: window.__goneDraws, hidden: [...document.querySelectorAll('[data-figure="steps"] [data-pointer][data-gone]')].map((node) => node.getAttribute("aria-hidden")) }));
  step("the entrance animation skips absent pointers, and they stay out of the accessibility tree", absent.drawn.length === 0 && absent.hidden.length > 0 && absent.hidden.every((value) => value === "true"), JSON.stringify(absent));

  // Autoplay: the next step comes 1,500 ms after the last, however often the figure is resized between.
  await figure.getByRole("button", { name: "Autoplay" }).click();
  let wide = false;
  const advanced = await eventually(async () => {
    wide = !wide;
    await hostWidthNow(page, wide ? 900 : 860);
    return count();
  }, (said) => said !== "Step 1 of 5", { timeoutMs: 4_000, what: "Autoplay to step on through resizes" }).catch(() => "Step 1 of 5");
  step("Autoplay steps on while the figure is resized again and again", advanced !== "Step 1 of 5", advanced);
  await hostWidthNow(page, null);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const stopped = await eventually(() => figure.getByRole("button", { name: "Autoplay" }).count(), (n) => n === 1, { timeoutMs: 1_000, what: "Autoplay to stop for reduced motion" }).catch(() => 0);
  const at = await count();
  await page.emulateMedia({ reducedMotion: null });
  step("turning on reduced motion stops Autoplay", stopped === 1, `${at}`);

  // Forced colors: the cells keep a border, the probe and the found cell differ from it, and the three progress states differ.
  await figure.getByRole("button", { name: "Step 3", exact: true }).click();
  await page.emulateMedia({ forcedColors: "active" });
  const cue = (selector) => figure.locator(selector).first().evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.borderTopStyle, style.borderTopWidth, style.borderBottomWidth, style.borderTopColor, style.borderBottomColor].join(" ");
  });
  const plain = await cue("[data-cell]:not([data-probe]):not([data-found]):not([data-out])");
  const probe = await cue("[data-cell][data-probe]").catch(() => "none");
  await figure.getByRole("button", { name: "Step 5", exact: true }).click();
  const found = await cue("[data-cell][data-found]").catch(() => "none");
  await figure.getByRole("button", { name: "Step 3", exact: true }).click();
  const segment = (index) => figure.locator("[data-steps-progress] button").nth(index).evaluate((node) => {
    const style = getComputedStyle(node, "::before");
    return [style.backgroundColor, style.height, style.borderTopWidth, style.borderTopColor].join(" ");
  });
  const progress = [await segment(0), await segment(2), await segment(4)];
  await page.emulateMedia({ forcedColors: null });
  step("in forced colors a Steps cell has a border, and the probe and the found cell are told apart by theirs", !plain.startsWith("none") && !/^none/.test(probe) && new Set([plain, probe, found]).size === 3, JSON.stringify({ plain, probe, found }));
  step("in forced colors a finished, a current and an upcoming progress segment look different", new Set(progress).size === 3, JSON.stringify(progress));
}

export default async function figuresDiagrams({ page, origin, step, shot }) {
  await page.addInitScript(() => {
    window.__arrowDraws = [];
    window.__goneDraws = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (this.matches?.("[data-pointer][data-gone]")) window.__goneDraws.push(this.getAttribute("data-pointer"));
      if (this.matches?.("[data-message] [data-edge]")) window.__arrowDraws.push({ message: Number(this.closest("[data-message]").getAttribute("data-message")), duration: typeof options === "number" ? options : options?.duration });
      return animate.call(this, frames, options);
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  // FIGURES_DIAGRAMS_ONLY=below,replace runs those parts alone, for a quick rerun of one fix.
  const only = process.env.FIGURES_DIAGRAMS_ONLY?.split(",").map((name) => name.trim()).filter(Boolean) ?? [];
  const parts = { stateMachine, flow, steps, wideLesson, sequence, touch, copyImage, hostile, below, replace, hands, narrowest, announce, lesson };
  for (const [name, part] of Object.entries(parts)) {
    if (only.length === 0 || only.includes(name)) await part(page, origin, step, shot);
  }
  console.log(`figures-diagrams: ${text("done")}`);
}
