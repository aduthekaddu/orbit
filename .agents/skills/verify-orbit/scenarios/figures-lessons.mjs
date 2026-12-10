import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, chatIdOf, drawAll, FIGURE, instrument, PART, settled, shareChat, stopSharing } from "../figure-kit.mjs";

// The quiz, the deck, the comparison, the timeline and the plot by hand, key and touch, on one page that holds all
// five ([qa:fig-lessons]): picks and their feedback, the flip and the stack, the held criterion column, the focused
// event, the slider that redraws each frame, the answers the lessons raise, a reload that starts them over, and their
// saved and shared copies. Assertions read what a reader sees. FIGURES_LESSONS_ONLY=below,touch runs some parts.
const HOSTILE = ["<img src=x onerror=alert(1)>", '"><svg onload=x>', "javascript:alert(1)", "</text><script>"];
const ONLY = process.env.FIGURES_LESSONS_ONLY?.split(",") ?? null;
const runs = (part) => !ONLY || ONLY.includes(part);
const text = (value) => (value ?? "").replace(/\s+/g, " ").trim();
const lesson = (page, kind) => page.locator(`${PART} ${FIGURE}[data-figure="${kind}"]`).first();
const status = (figure) => figure.locator("[data-fig-status]").evaluate((node) => node.textContent.replace(/\s+/g, " ").trim());
const opacity = (locator) => locator.evaluateAll((nodes) => nodes.map((node) => Math.round(Number(getComputedStyle(node).opacity) * 100) / 100));

/** Records every Element.animate call, so a check can see a press or a flip that is over before it can be read. */
function recordAnimations() {
  window.__animated = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const keys = [...new Set((Array.isArray(frames) ? frames : [frames]).flatMap((frame) => Object.keys(frame ?? {})))];
    const duration = typeof options === "number" ? options : Number(options?.duration ?? 0);
    window.__animated.push({ keys, duration, figure: this.closest?.("[data-figure]")?.getAttribute("data-figure") ?? null });
    return animate.call(this, frames, options);
  };
}

async function hostWidth(page, width) {
  await page.evaluate((width) => {
    const style = document.getElementById("fig-lessons-host") ?? Object.assign(document.head.appendChild(document.createElement("style")), { id: "fig-lessons-host" });
    style.textContent = width === null ? "" : `[data-tool-name="render_ui"] { width: ${width}px !important; max-width: none !important; --fig-bleed: 0px !important; }`;
  }, width);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settled(page);
}

async function quiz(page, step, shot) {
  const figure = lesson(page, "quiz");
  if (!(await figure.count())) return step("Quiz draws", false, '[data-figure="quiz"] not found');
  const fixture = { prompts: ["Which event in June 1914 set off the crisis that became the First World War?", "Why did a quarrel between Austria-Hungary and Serbia spread across Europe within weeks?"] };
  const rows = figure.locator("[data-quiz-option]");
  const rest = { prompt: text(await figure.locator("[data-quiz-prompt]").textContent()), keys: await figure.locator("[data-quiz-option] [data-quiz-key]").allTextContents(), count: text(await figure.locator("[data-quiz-count]").textContent()), segments: await figure.locator("[data-quiz-strip] [data-segment]").count(), next: await figure.locator("[data-quiz-next]").evaluate((node) => getComputedStyle(node).visibility) };
  step("Quiz at rest: the first question, four rows keyed A to D, 1 of 5, a strip of five, Next unseen", rest.prompt === fixture.prompts[0] && rest.keys.join("") === "ABCD" && rest.count === "1 of 5" && rest.segments === 5 && rest.next === "hidden", JSON.stringify(rest));

  // Key 3 picks C, a wrong answer, with the 120 ms press a click gives.
  await rows.first().focus();
  await page.evaluate(() => { window.__animated = []; });
  await page.keyboard.press("3");
  const chosen = figure.locator('[data-quiz-option][data-chosen]');
  await chosen.waitFor({ timeout: 5_000 }).catch(() => {});
  // The rows fade to their rest over 160 ms: read them once the motion has ended.
  await settled(page);
  const press = await page.evaluate(() => window.__animated.filter((call) => call.figure === "quiz" && call.keys.includes("scale")).map((call) => call.duration));
  step("a key pick gets the 120 ms press", press.length === 1 && press[0] === 120, JSON.stringify(press));
  const told = await figure.evaluate((node) => {
    const options = [...node.querySelectorAll("[data-quiz-option]")];
    return {
      results: options.map((row) => row.getAttribute("data-result")),
      marks: options.map((row) => {
        const mark = row.querySelector("[data-quiz-mark]");
        return mark ? { word: mark.textContent.trim(), icon: Boolean(mark.querySelector("svg")) } : null;
      }),
      rest: options.filter((row) => row.hasAttribute("data-rest")).map((row) => Math.round(Number(getComputedStyle(row).opacity) * 100) / 100),
      why: node.querySelector("[data-quiz-why]")?.textContent.trim() ?? "",
      next: node.querySelector("[data-quiz-next]")?.textContent.trim() ?? "",
      focus: document.activeElement?.hasAttribute("data-quiz-next") ?? false,
      dashed: getComputedStyle(node.querySelector("[data-quiz-strip] [data-segment]")).backgroundImage.includes("repeating-linear-gradient"),
    };
  });
  step("the chosen and the right row each get an icon and a word: Not quite and Right answer", JSON.stringify(told.results) === JSON.stringify([null, "right", "wrong", null]) && told.marks[1]?.word === "Right answer" && told.marks[2]?.word === "Not quite" && told.marks[1].icon && told.marks[2].icon, JSON.stringify({ results: told.results, marks: told.marks }));
  step("the other rows drop to 55%", JSON.stringify(told.rest) === "[0.55,0.55]", JSON.stringify(told.rest));
  step("the explanation opens, and Next takes focus", told.why.startsWith("Gavrilo Princip shot the heir") && told.next === "Next" && told.focus, JSON.stringify({ why: told.why.slice(0, 40), next: told.next, focus: told.focus }));
  step("a wrong result is dashed in the strip", told.dashed, "");
  await shot("quiz-wrong");

  // The pick survives a resize to a phone's width and back, because nothing remounts.
  await hostWidth(page, 375);
  const narrow = await figure.evaluate((node) => {
    const row = node.querySelector("[data-quiz-option][data-chosen]");
    const mark = row?.querySelector("[data-quiz-mark]")?.getBoundingClientRect();
    const words = row?.querySelector("[data-quiz-text]")?.getBoundingClientRect();
    return { result: row?.getAttribute("data-result") ?? null, why: Boolean(node.querySelector("[data-quiz-why]")?.textContent.trim()), under: Boolean(mark && words && mark.top >= words.bottom - 1) };
  });
  await hostWidth(page, null);
  step("a pick made at 1440 stays through a resize to 375", narrow.result === "wrong" && narrow.why, JSON.stringify(narrow));
  step("narrow, the result word sits under the option text", narrow.under, JSON.stringify(narrow));

  // Enter goes on; B, C, D and 1 pick the rest by letter and number; the last Next reads See score.
  await page.keyboard.press("Enter");
  await eventually(() => figure.locator("[data-quiz-count]").textContent(), (value) => text(value) === "2 of 5", { timeoutMs: 5_000, what: "question 2" }).catch(() => null);
  step("Enter goes on to question 2", text(await figure.locator("[data-quiz-prompt]").textContent()) === fixture.prompts[1], text(await figure.locator("[data-quiz-count]").textContent()));
  const picks = [];
  for (const key of ["b", "C", "D", "1"]) {
    await rows.first().focus();
    await page.keyboard.press(key);
    await figure.locator("[data-quiz-option][data-chosen]").waitFor({ timeout: 5_000 }).catch(() => {});
    picks.push((await figure.locator("[data-quiz-option][data-chosen]").getAttribute("data-result").catch(() => null)) ?? "none");
    if (key === "1") step("the last question's Next reads See score", text(await figure.locator("[data-quiz-next]").textContent()) === "See score", "");
    await page.keyboard.press("Enter");
  }
  step("letters and numbers pick: four right answers", JSON.stringify(picks) === '["right","right","right","right"]', JSON.stringify(picks));
  const end = await eventually(() => figure.evaluate((node) => ({
    score: node.querySelector("[data-quiz-score]")?.textContent.replace(/\s+/g, " ").trim() ?? null,
    strip: [...node.querySelectorAll("[data-quiz-results] [data-result]")].map((item) => item.getAttribute("data-result")),
    icons: node.querySelectorAll("[data-quiz-results] [data-result] svg").length,
  })), (value) => value.score !== null, { timeoutMs: 5_000, what: "the score screen" }).catch(() => ({ score: null, strip: [], icons: 0 }));
  step("the score screen says 4 of 5 right, with an icon for each question", end.score === "4 of 5 right" && JSON.stringify(end.strip) === '["wrong","right","right","right","right"]' && end.icons === 5, JSON.stringify(end));
  await figure.getByRole("button", { name: "Review answers" }).click();
  const review = await figure.evaluate((node) => ({ items: node.querySelectorAll("[data-quiz-review] > li").length, first: node.querySelector("[data-quiz-review] > li")?.textContent.replace(/\s+/g, " ").trim() ?? "" }));
  step("Review answers lists every question with your answer, and the right one where you missed", review.items === 5 && /Your answer: Germany's invasion of Belgium/.test(review.first) && /Right answer: The assassination of Archduke Franz Ferdinand in Sarajevo/.test(review.first), JSON.stringify(review));
  await shot("quiz-review");
  await figure.getByRole("button", { name: "Hide answers" }).click();
  step("Hide answers folds the review away", (await figure.locator("[data-quiz-review]").count()) === 0, "");
  const answers = await page.evaluate(() => window.__orbitFigureAnswers.filter((answer) => answer.kind === "quiz"));
  step("the score screen raises one quiz answer, with every pick, to a listener", answers.length === 1 && JSON.stringify(answers[0].picks.map((pick) => pick.choice)) === "[2,1,2,3,0]" && answers[0].correct === 4 && answers[0].total === 5, JSON.stringify(answers));
}

async function cards(page, step, shot) {
  const figure = lesson(page, "cards");
  if (!(await figure.count())) return step("Flashcards draws", false, '[data-figure="cards"] not found');
  const word = () => figure.locator('[data-card][data-slot="0"] [data-card-word]').textContent().then(text);
  const count = () => figure.locator("[data-cards-count]").textContent().then(text);
  const piles = () => figure.locator("[data-cards-pile]").allTextContents().then((all) => all.map(text));
  const rest = { word: await word(), label: text(await figure.locator('[data-card][data-slot="0"] [data-card-front] [data-card-label]').textContent()), count: await count(), piles: await piles(), buttons: (await figure.locator("[data-cards-controls] button").allTextContents()).map(text), behind: await opacity(figure.locator('[data-card]:not([data-slot="0"]):not([data-empty])')) };
  step("the deck at rest: ser on top, Spanish, Card 1 of 10, Known 0 and Again 0, two cards behind", rest.word === "ser" && rest.label === "Spanish" && rest.count === "Card 1 of 10" && JSON.stringify(rest.piles) === '["Known 0","Again 0"]' && JSON.stringify(rest.buttons) === '["Again","Know it"]' && rest.behind.filter((value) => value > 0).length === 2, JSON.stringify(rest));

  // A click flips the top card in 320 ms on the plain curve, no bounce; its name then says the back.
  const deck = figure.locator("[data-cards-deck]");
  await deck.click();
  const flip = await figure.locator('[data-card][data-slot="0"] [data-card-inner]').evaluate((node) => {
    const style = getComputedStyle(node);
    const props = style.transitionProperty.split(",").map((value) => value.trim());
    const at = Math.max(0, props.indexOf("transform"));
    const curve = style.transitionTimingFunction.split(/,(?![^(]*\))/)[at].trim();
    const ys = (/cubic-bezier\(([^)]+)\)/.exec(curve)?.[1] ?? "").split(",").map(Number);
    return { duration: style.transitionDuration.split(",")[at].trim(), curve, bounce: ys.length !== 4 || ys[1] < 0 || ys[1] > 1 || ys[3] < 0 || ys[3] > 1, flipped: node.closest("[data-card]").hasAttribute("data-flipped") };
  });
  const said = await deck.getAttribute("aria-label");
  step("a click flips the card in 320 ms with no bounce", flip.flipped && flip.duration === "0.32s" && !flip.bounce, JSON.stringify(flip));
  step("the flipped deck is named by its back, with no key hint", said === "ser: to be (identity). Soy de Lisboa. I am from Lisbon." && !/Press|Space/.test(said ?? ""), JSON.stringify(said));
  await shot("cards-flipped");
  await deck.focus();
  await page.keyboard.press("Space");
  step("Space flips it back", !(await figure.locator('[data-card][data-slot="0"]').evaluate((node) => node.hasAttribute("data-flipped"))), "");

  await figure.getByRole("button", { name: "Know it" }).click();
  const known = { word: await word(), count: await count(), piles: await piles() };
  step("Know it moves on and counts the card", known.word === "estar" && known.count === "Card 2 of 10" && JSON.stringify(known.piles) === '["Known 1","Again 0"]', JSON.stringify(known));
  await figure.getByRole("button", { name: "Know it" }).click();
  await figure.getByRole("button", { name: "Again" }).click();
  const again = { word: await word(), count: await count(), piles: await piles() };
  step("Again sends tener behind the stack: hacer is next, and the card count stays", again.word === "hacer" && again.count === "Card 3 of 10" && JSON.stringify(again.piles) === '["Known 2","Again 1"]', JSON.stringify(again));
  await deck.focus();
  await page.keyboard.press("ArrowRight");
  const stepped = await word();
  await page.keyboard.press("ArrowLeft");
  step("arrow keys move between cards without grading them", stepped === "poder" && (await word()) === "hacer" && JSON.stringify(await piles()) === '["Known 2","Again 1"]', JSON.stringify({ stepped }));
  // Know it for the seven left, then tener comes back once; Again on it ends the deck, since it went back once.
  for (let n = 0; n < 7; n++) await figure.getByRole("button", { name: "Know it" }).click();
  const back = await word();
  await figure.getByRole("button", { name: "Again" }).click();
  const ended = await eventually(() => figure.evaluate((node) => ({
    score: node.querySelector("[data-cards-score]")?.textContent.replace(/\s+/g, " ").trim() ?? null,
    later: node.querySelector("[data-cards-later]")?.textContent.replace(/\s+/g, " ").trim() ?? null,
    strip: [...node.querySelectorAll("[data-cards-strip] [data-segment]")].map((segment) => segment.getAttribute("data-grade")),
  })), (value) => value.score !== null, { timeoutMs: 5_000, what: "the end of the deck" }).catch(() => ({ score: null }));
  step("tener comes back once at the end of the deck", back === "tener", JSON.stringify(back));
  step("the end shows the score, the strip and what needs another look", ended.score === "9 of 10 known" && ended.later === "tener needs another look." && ended.strip?.filter((grade) => grade === "known").length === 9 && ended.strip?.[2] === "again", JSON.stringify(ended));
  await shot("cards-end");
  await figure.getByRole("button", { name: "Review the 1" }).click();
  const review = { word: await word(), count: await count() };
  await figure.getByRole("button", { name: "Know it" }).click();
  const answers = await eventually(() => page.evaluate(() => window.__orbitFigureAnswers.filter((answer) => answer.kind === "flashcards")), (list) => list.length >= 2, { timeoutMs: 5_000, what: "two deck answers" }).catch(() => []);
  step("Review the 1 studies tener alone", review.word === "tener" && review.count === "Card 1 of 1", JSON.stringify(review));
  step("each end of the deck raises one answer, with the last mark winning", answers.length === 2 && JSON.stringify(answers[0]) === JSON.stringify({ kind: "flashcards", known: [0, 1, 3, 4, 5, 6, 7, 8, 9], again: [2], total: 10 }) && JSON.stringify(answers[1].again) === "[]" && answers[1].known.length === 10, JSON.stringify(answers));
  await figure.getByRole("button", { name: "Start over" }).click();
  step("Start over deals the whole deck again", (await word()) === "ser" && (await count()) === "Card 1 of 10", "");
}

async function compare(page, step, shot) {
  const figure = lesson(page, "compare");
  if (!(await figure.count())) return step("Compare draws", false, '[data-figure="compare"] not found');
  const read = await figure.evaluate((node) => {
    const probe = node.appendChild(document.createElement("div"));
    probe.style.background = "color-mix(in srgb, var(--data-1) 12%, var(--bg-page))";
    const fill = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const wins = [...node.querySelectorAll("td[data-win]")];
    return {
      verdict: node.querySelector("[data-compare-verdict]")?.textContent.replace(/\s+/g, " ").trim() ?? "",
      fill,
      rec: [...node.querySelectorAll("td[data-rec]")].map((cell) => getComputedStyle(cell).backgroundColor),
      wins: wins.length,
      marked: wins.filter((cell) => cell.querySelector("[data-win-mark] svg, svg[data-win-mark]") && Number(getComputedStyle(cell).fontWeight) >= 600).length,
      rows: [...node.querySelectorAll("tbody tr")].map((row) => Math.round(row.getBoundingClientRect().height * 2) / 2),
    };
  });
  step("the verdict line says Best for you, the option and the reason", read.verdict === "Best for youFramework 13. Linux runs without fuss, and you can add memory later as your projects grow.", JSON.stringify(read.verdict));
  step("the recommended column takes the 12% fill of the first hue", read.rec.length === 6 && read.rec.every((color) => color === read.fill), JSON.stringify({ fill: read.fill, rec: read.rec.slice(0, 2) }));
  step("each row's winner has a check and bold text", read.wins === 6 && read.marked === 6, JSON.stringify(read));
  step("a row of one line is 40 px", read.rows[0] >= 40 && read.rows[0] <= 42, JSON.stringify(read.rows));
  await hostWidth(page, 375);
  const narrow = await figure.evaluate(async (node) => {
    const scroller = node.querySelector("[data-compare-scroll]");
    const first = node.querySelector("tbody th");
    const before = first.getBoundingClientRect().left;
    scroller.scrollLeft = 200;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const result = { scrolls: scroller.scrollWidth > scroller.clientWidth + 1, moved: scroller.scrollLeft, held: Math.abs(first.getBoundingClientRect().left - before) < 1, snap: getComputedStyle(scroller).scrollSnapType, focusable: scroller.tabIndex === 0 && Boolean(scroller.getAttribute("aria-label")) };
    scroller.scrollLeft = 0;
    return result;
  });
  await hostWidth(page, null);
  step("at 375 the options scroll sideways past a held criterion column, one option per stop", narrow.scrolls && narrow.moved > 0 && narrow.held && /x mandatory/.test(narrow.snap) && narrow.focusable, JSON.stringify(narrow));
  await shot("compare");
}

async function timeline(page, step, shot) {
  const figure = lesson(page, "timeline");
  if (!(await figure.count())) return step("Timeline draws", false, '[data-figure="timeline"] not found');
  // Each label and each mark is its own event's target: no later event's area covers them. Two marks that overlap
  // because their dates nearly meet are left out: the later one is drawn over the earlier.
  const own = figure.locator("svg[data-fig-drawing]");
  await own.evaluate((node) => node.scrollIntoView({ block: "center" }));
  const covered = await own.evaluate((node) => {
    const events = [...node.querySelectorAll("[data-event]")];
    const marks = events.map((event) => event.querySelector("[data-mark]").getBoundingClientRect());
    const touching = (k) => marks.some((mark, j) => j !== k && Math.abs(mark.x - marks[k].x) < 24 && Math.abs(mark.y - marks[k].y) < 24);
    return events.flatMap((event, k) => [...event.querySelectorAll("[data-event-title], [data-event-date], [data-mark]")].filter((part) => !part.hasAttribute("data-mark") || !touching(k)).map((part) => {
      const box = part.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest("[data-event]");
      return hit === event ? null : `${k} ${part.getAttribute("data-event-title") !== null ? "title" : part.hasAttribute("data-mark") ? "mark" : "date"} -> ${events.indexOf(hit)}`;
    })).filter(Boolean);
  });
  step("every timeline label and mark is its own event's target", covered.length === 0, JSON.stringify(covered));
  const drawing = figure.locator("svg[data-fig-drawing]");
  const across = await drawing.evaluate((svg) => {
    const events = [...svg.querySelectorAll("[data-event]")];
    const boxes = events.flatMap((g) => [...g.querySelectorAll("[data-event-title], [data-event-date]")].map((t) => t.getBoundingClientRect()));
    let overlaps = 0;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (boxes[i].left < boxes[j].right - 0.5 && boxes[j].left < boxes[i].right - 0.5 && boxes[i].top < boxes[j].bottom - 0.5 && boxes[j].top < boxes[i].bottom - 0.5) overlaps++;
    return { mode: svg.getAttribute("data-mode"), events: events.length, sides: events.map((g) => g.getAttribute("data-side")), overlaps, stops: svg.querySelectorAll('[tabindex="0"]').length };
  });
  step("eight events across, labels alternating above and below, none overlapping", across.mode === "across" && across.events === 8 && across.sides.join() === "up,down,up,down,up,down,up,down" && across.overlaps === 0, JSON.stringify(across));
  const event = (title) => drawing.locator("[data-event]").filter({ has: page.locator("[data-event-title]", { hasText: title }) }).first();
  await event("Apollo 11 lands").locator("[data-mark]").hover();
  const readHovered = async () => ({ status: await status(figure), on: await drawing.locator("[data-event][data-on] [data-event-title]").allTextContents(), others: await opacity(drawing.locator("[data-event]:not([data-on])")) });
  const hoverShown = (read) => read.status === "July 20, 1969. Apollo 11 lands. Neil Armstrong and Buzz Aldrin walk on the Sea of Tranquility while Michael Collins circles above." && JSON.stringify(read.on) === '["Apollo 11 lands"]' && read.others.length === 7 && read.others.every((value) => value === 0.5);
  // The rest fade over a transition, so the state is read until it settles.
  const hovered = await eventually(readHovered, hoverShown, { timeoutMs: 5_000, what: "the hovered event's status and the faded rest" }).catch(readHovered);
  step("a hovered event darkens and shows its day and detail in the status line, and the rest drop to 0.5", hoverShown(hovered), JSON.stringify(hovered));
  await page.mouse.move(0, 0);
  // One tab stop; arrows, Home and End move and speak; Escape clears.
  step("the timeline is one tab stop", across.stops === 1, `${across.stops} stops`);
  await drawing.locator('[tabindex="0"]').focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  const keyed = { status: await status(figure), focused: await page.evaluate(() => document.activeElement?.querySelector("[data-event-title]")?.textContent ?? null) };
  await page.keyboard.press("End");
  const last = await page.evaluate(() => document.activeElement?.querySelector("[data-event-title]")?.textContent ?? null);
  await page.keyboard.press("Escape");
  const cleared = await status(figure);
  step("arrow keys move between events and say each one's day and detail", keyed.focused === "Apollo 1 fire" && keyed.status.startsWith("January 27, 1967. Apollo 1 fire. A cabin fire") && last === "Program ends", JSON.stringify({ keyed, last }));
  step("Escape clears the focused event", cleared === "", JSON.stringify(cleared));
  await shot("timeline");
  await hostWidth(page, 375);
  const down = await drawing.evaluate((svg) => ({ mode: svg.getAttribute("data-mode"), years: [...svg.querySelectorAll("[data-years] text")].map((t) => t.textContent) }));
  await hostWidth(page, null);
  step("at 375 the timeline runs down the page", down.mode === "down" && down.years[0] === "1961", JSON.stringify(down));
  await figure.hover();
  await figure.getByRole("button", { name: "List", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const list = await dialog.evaluate((node) => [...node.querySelectorAll("li")].map((li) => li.textContent.replace(/\s+/g, " ").trim()));
  step("List holds every event with its day, title and detail", list.length === 8 && list[0].startsWith("May 25, 1961 · Kennedy's Moon speech") && list[0].includes("President Kennedy asks Congress"), JSON.stringify(list.slice(0, 2)));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  step("Escape gives focus back to List", (await page.evaluate(() => document.activeElement?.textContent?.trim())) === "List", "");
}

async function plot(page, step, shot) {
  const figure = lesson(page, "plot");
  if (!(await figure.count())) return step("Plot draws", false, '[data-figure="plot"] not found');
  const equation = () => figure.locator("[data-plot-equation]").textContent().then(text);
  const value = () => figure.locator("[data-plot-value]").first().textContent().then(text);
  const rest = await figure.evaluate((node) => ({ curves: [...node.querySelectorAll("path[data-curve]")].map((path) => (path.getAttribute("d")?.match(/[ML]/g) ?? []).length), labels: [...node.querySelectorAll("[data-curve-label]")].map((label) => label.textContent) }));
  step("the plot draws both curves at 360 samples with their labels", JSON.stringify(rest.curves) === "[361,361]" && JSON.stringify(rest.labels) === '["sin x","sin 2.00x"]', JSON.stringify(rest));
  step("the readout says the period for k = 2", (await value()) === "2.00" && (await equation()) === "y = sin(2.00x)Period = 2π ÷ 2.00 = π ≈ 3.14", JSON.stringify({ value: await value(), equation: await equation() }));

  // A drag on the slider redraws the curve in the frame the value changes.
  const slider = figure.locator('input[type="range"]').first();
  await slider.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const node = document.querySelector('[data-figure="plot"]');
    const input = node.querySelector('input[type="range"]');
    const curve = node.querySelectorAll("path[data-curve]")[1];
    window.__plotFrames = [];
    window.__plotStop = false;
    const sample = () => {
      window.__plotFrames.push([input.value, curve.getAttribute("d")]);
      if (!window.__plotStop && window.__plotFrames.length < 2_000) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const box = await slider.boundingBox();
  const at = (k) => box.x + 9 + ((k - 0.5) / 3.5) * (box.width - 18);
  await page.mouse.move(at(2), box.y + box.height / 2);
  await page.mouse.down();
  for (let k = 2; k >= 0.95; k -= 0.075) await page.mouse.move(at(k), box.y + box.height / 2);
  await page.mouse.move(at(1), box.y + box.height / 2);
  await page.mouse.up();
  const frames = await page.evaluate(() => {
    window.__plotStop = true;
    return window.__plotFrames;
  });
  let changed = 0;
  let stale = 0;
  for (let i = 1; i < frames.length; i++) {
    if (frames[i][0] === frames[i - 1][0]) continue;
    changed++;
    if (frames[i][1] === frames[i - 1][1]) stale++;
  }
  step("dragging the slider redraws the curve in every frame its value changes", changed >= 5 && stale === 0, `${changed} value changes, ${stale} frames without a redraw`);
  step("the readout follows the slider: 2π/k at k = 1", (await value()) === "1.00" && (await equation()) === "y = sin(1.00x)Period = 2π ÷ 1.00 = 2π ≈ 6.28", JSON.stringify({ value: await value(), equation: await equation() }));
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  step("an arrow key on the slider moves it one step", (await value()) === "1.05", await value());
  await figure.getByRole("button", { name: "Reset" }).click();
  step("Reset puts the slider back", (await value()) === "2.00" && (await equation()).startsWith("y = sin(2.00x)"), await value());

  // The hairline: hover, then keys.
  // In the middle of the window: the composer floats over the bottom of the thread and would take the pointer.
  const svg = figure.locator("svg[data-fig-drawing]");
  await svg.evaluate((node) => node.scrollIntoView({ block: "center" }));
  const area = await svg.boundingBox();
  await page.mouse.move(area.x + area.width * 0.4, area.y + area.height * 0.5);
  const hover = await figure.evaluate((node) => ({ line: getComputedStyle(node.querySelector("[data-plot-hairline]")).visibility, dots: [...node.querySelectorAll("[data-plot-dot]")].filter((dot) => getComputedStyle(dot).visibility !== "hidden").length, tip: node.querySelector("[data-fig-tip]")?.textContent.replace(/\s+/g, " ").trim() ?? "" }));
  step("hover puts a hairline with a dot on each curve and a readout of x and each y", hover.line === "visible" && hover.dots === 2 && /^x = /.test(hover.tip) && /sin x/.test(hover.tip) && /sin 2\.00x/.test(hover.tip), JSON.stringify(hover));
  await page.mouse.move(0, 0);
  await svg.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  const spoken = await eventually(() => figure.locator("[data-plot-live]").textContent().then(text), (said) => said.length > 0, { timeoutMs: 3_000, what: "the plot's live region" }).catch(() => "");
  step("arrow keys move the hairline by π/24 and speak x and each y", spoken === "x 1.96π: sin x −0.13, sin 2.00x −0.26", JSON.stringify(spoken));
  await page.keyboard.press("Escape");
  await shot("plot");
  await figure.hover();
  await figure.getByRole("button", { name: "Data", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const table = await dialog.evaluate((node) => ({ head: [...node.querySelectorAll("thead th")].map((th) => th.textContent.trim()), rows: [...node.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent.trim())) }));
  const middle = table.rows[6] ?? [];
  step("Data holds x and each curve's y at 13 points, matching the curves", table.rows.length === 13 && table.head.length === 3 && middle[0] === "π" && middle[1] === "0.00" && middle[2] === "0.00", JSON.stringify({ head: table.head, middle }));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
}

async function reload(page, step) {
  await page.reload();
  await lesson(page, "plot").waitFor({ timeout: 30_000 }).catch(() => {});
  await settled(page);
  // A drawing mounts once it is near the view, and the chat opens at its end: read until every lesson has drawn.
  const readFresh = () => page.evaluate(() => {
    const figure = (kind) => document.querySelector(`[data-figure="${kind}"]`);
    return {
      quiz: figure("quiz")?.querySelector("[data-quiz-count]")?.textContent.trim() ?? null,
      picked: figure("quiz")?.querySelectorAll("[data-quiz-option][data-chosen]").length ?? null,
      cards: figure("cards")?.querySelector("[data-cards-count]")?.textContent.trim() ?? null,
      known: figure("cards")?.querySelector('[data-cards-pile="known"]')?.textContent.trim() ?? null,
      timeline: figure("timeline")?.querySelectorAll("[data-event][data-on]").length ?? null,
      plot: figure("plot")?.querySelector("[data-plot-value]")?.textContent.trim() ?? null,
    };
  });
  await drawAll(page);
  const fresh = await eventually(readFresh, (read) => Object.values(read).every((value) => value !== null), { timeoutMs: 15_000, what: "every lesson drawn after the reload" }).catch(readFresh);
  step("a reload starts every lesson over", JSON.stringify(fresh) === JSON.stringify({ quiz: "1 of 5", picked: 0, cards: "Card 1 of 10", known: "Known 0", timeline: 0, plot: "2.00" }), JSON.stringify(fresh));
}

async function touch(page, url, step) {
  // On a phone: a tap picks a row and stays picked; a tap flips the card; a tap shows an event and keeps it when focus
  // leaves; a finger on the plot moves the hairline.
  const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  try {
    const phone = await context.newPage();
    await phone.goto(url);
    await lesson(phone, "plot").waitFor({ timeout: 30_000 }).catch(() => {});
    await settled(phone);
    const quizFigure = lesson(phone, "quiz");
    if (!(await quizFigure.count())) return step("on a phone a tap picks a quiz row", false, '[data-figure="quiz"] not found');
    await quizFigure.locator("[data-quiz-option]").nth(1).tap();
    await phone.evaluate(() => document.activeElement?.blur());
    step("on a phone a tap picks a quiz row, and the pick stays when focus leaves", (await quizFigure.locator("[data-quiz-option][data-chosen]").getAttribute("data-result").catch(() => null)) === "right", "");
    const cardsFigure = lesson(phone, "cards");
    await cardsFigure.locator("[data-cards-deck]").tap();
    step("on a phone a tap flips the card", await cardsFigure.locator('[data-card][data-slot="0"]').evaluate((node) => node.hasAttribute("data-flipped")).catch(() => false), "");
    const line = lesson(phone, "timeline");
    await line.locator("[data-event]").nth(3).locator("[data-event-title]").tap();
    const shown = await status(line);
    await phone.evaluate(() => document.activeElement?.blur());
    step("on a phone a tap shows an event's day and detail, and it stays when focus leaves", shown.startsWith("July 20, 1969.") && (await status(line)) === shown, JSON.stringify({ shown, after: await status(line) }));
    const plotSvg = lesson(phone, "plot").locator("svg[data-fig-drawing]");
    const area = await plotSvg.boundingBox();
    await plotSvg.tap({ position: { x: area.width * 0.5, y: area.height * 0.5 } });
    const tip = await lesson(phone, "plot").locator("[data-fig-tip]").textContent().then(text).catch(() => "");
    step("on a phone a finger on the plot shows the hairline's readout", /^x = /.test(tip), JSON.stringify(tip));
    // A touch the browser takes over for scrolling ends in pointercancel, never pointerup: the readout must go.
    const cdp = await context.newCDPSession(phone);
    const box = await plotSvg.boundingBox();
    const at = { x: box.x + box.width * 0.4, y: box.y + box.height * 0.5 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await eventually(() => lesson(phone, "plot").locator("[data-plot-hairline]").evaluate((node) => getComputedStyle(node).visibility), (shown) => shown === "visible", { timeoutMs: 2_000, what: "the hairline under the finger" }).catch(() => {});
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    const after = await eventually(() => lesson(phone, "plot").locator("[data-plot-hairline]").evaluate((node) => getComputedStyle(node).visibility), (shown) => shown === "hidden", { timeoutMs: 1_000, what: "the hairline gone after pointercancel" }).catch(() => "visible");
    step("a cancelled touch on the plot clears its readout", after === "hidden", JSON.stringify(after));
  } finally {
    await context.close();
  }
}

async function copyImage(page, url, step) {
  // What Copy image draws for the timeline and the plot: every label, number and line on screen, in the screen's order.
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, storageState: await page.context().storageState() });
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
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
    await tab.goto(url);
    await lesson(tab, "plot").waitFor({ timeout: 30_000 }).catch(() => {});
    await settled(tab);
    for (const [kind, lines] of [["timeline", 8], ["plot", 2]]) {
      const figure = lesson(tab, kind);
      await tab.evaluate(() => { window.__copy.svgs = []; });
      await figure.hover();
      await figure.getByRole("button", { name: "Copy image" }).click();
      await eventually(() => figure.locator("[data-fig-actions]").innerText(), (said) => /Copied|Not copied/.test(said), { timeoutMs: 15_000, what: `the copy of the ${kind}` }).catch(() => "");
      const svg = (await tab.evaluate(() => window.__copy.svgs))[0] ?? "";
      const onScreen = await figure.locator("svg[data-fig-drawing] text").evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).display !== "none" && getComputedStyle(node).visibility !== "hidden").map((node) => node.textContent));
      const copied = [...svg.matchAll(/<text\b[^>]*>(.*?)<\/text>/g)].map((match) => match[1].replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'"));
      const marks = [...svg.matchAll(/<(path|line)\b[^>]*>/g)].length;
      step(`Copy image of the ${kind} keeps every label and line, in the screen's order`, marks >= lines && copied.length > 0 && JSON.stringify(copied) === JSON.stringify(onScreen), `${marks} lines; copied ${JSON.stringify(copied.slice(0, 4))}, on screen ${JSON.stringify(onScreen.slice(0, 4))}`);
    }
  } finally {
    await context.close();
  }
}

async function hostile(page, origin, step) {
  await ask(page, origin, "[qa:fig-lessons-hostile] Draw them.").catch(() => null);
  const drawn = await eventually(() => page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).count(), (n) => n === 5, { timeoutMs: 20_000, what: "the five hostile figures" }).catch(() => 0);
  await settled(page);
  const read = await page.locator(PART).last().evaluate((node) => ({ tags: node.querySelectorAll("img, script, [onerror], [onload]").length, text: node.textContent }));
  const missing = HOSTILE.filter((value) => !read.text.includes(value.slice(0, 15)));
  step("model text that looks like markup draws as text in all five figures", drawn === 5 && read.tags === 0 && missing.length === 0, JSON.stringify({ drawn, tags: read.tags, missing }));
}

async function below(page, origin, step) {
  // A saved and a shared chat of four of the five, each with text under it, and one of the plot and the reply's closing
  // line: a reload or a share paints each figure at its own height from the first paint, and the text under it never
  // moves. The reader starts with an empty cache.
  for (const [tag, last] of [["fig-below-learn", "timeline"], ["fig-below-plot", "plot"]]) {
    const url = await ask(page, origin, `[qa:${tag}] Figures and a paragraph.`).catch(() => null);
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
          window.__belowTops = {};
          const look = () => {
            for (const node of document.querySelectorAll("p")) {
              const start = node.textContent.startsWith("The balance grows faster") ? "between" : node.textContent.startsWith("Done.") ? "after" : null;
              const message = node.closest("[data-message-role]");
              if (!start || !message || !node.checkVisibility({ visibilityProperty: true })) continue;
              const index = [...message.querySelectorAll("p")].filter((p) => p.textContent.startsWith("The balance grows faster")).indexOf(node);
              const key = start === "after" ? "after" : `between${index}`;
              (window.__belowTops[key] ??= []).push(Math.round((node.getBoundingClientRect().top - message.getBoundingClientRect().top) * 10) / 10);
            }
            if ((window.__belowTops.after?.length ?? 0) < 120) requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        });
        const reader = await context.newPage();
        await reader.goto(shared ? `${origin}${shared.url}` : url);
        const drawn = await reader.locator(`${FIGURE}[data-figure="${last}"][data-genui-state="ready"]`).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
        await settled(reader);
        const read = await reader.evaluate(() => ({ shifts: window.__fig.shifts.filter((shift) => shift.inThread), tops: Object.fromEntries(Object.entries(window.__belowTops).map(([key, list]) => [key, [...new Set(list)]])) }));
        step(`[qa:${tag}] ${label}: every figure draws with zero layout shift in the thread`, drawn && read.shifts.length === 0, JSON.stringify({ drawn, shifts: read.shifts }).slice(0, 300));
        step(`[qa:${tag}] ${label}: the text under each figure keeps its place from first paint`, drawn && Object.keys(read.tops).length > 0 && Object.values(read.tops).every((tops) => tops.length === 1), JSON.stringify(read.tops));
      } finally {
        await context.close();
        if (shared) await stopSharing(page, origin, chatIdOf(url));
      }
    }
  }
}

async function narrowest(page, url, step) {
  // At 120 px of host every figure keeps a usable drawing: nothing takes a negative width, content wider than its
  // figure scrolls in a focusable sideways scroller with a name, and the page never scrolls sideways.
  await page.goto(url);
  await lesson(page, "plot").waitFor({ timeout: 30_000 }).catch(() => {});
  await hostWidth(page, 120);
  await drawAll(page);
  // A slow runner draws the five after the load: read once all five are ready and the two scrollers are laid out.
  const measure = () => page.evaluate(() => {
    const figures = [...document.querySelectorAll('[data-tool-name="render_ui"] [data-figure]')];
    return {
      negative: figures.flatMap((figure) => [...figure.querySelectorAll("*")].filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width < 0 || box.height < 0 || ["width", "height"].some((name) => Number(node.getAttribute(name)) < 0);
      }).map((node) => `${figure.getAttribute("data-figure")} ${node.tagName}`)).slice(0, 5),
      wide: figures.flatMap((figure) => [...figure.querySelectorAll("*")].filter((node) => node.scrollWidth > node.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(node).overflowX)).map((node) => ({ figure: figure.getAttribute("data-figure"), focusable: node.tabIndex === 0, named: Boolean(node.getAttribute("aria-label") || node.getAttribute("aria-labelledby")) }))),
      page: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1,
      drawn: figures.map((figure) => figure.getAttribute("data-genui-state")),
      // A finger on a drawing that scrolls sideways must be able to scroll it.
      pan: figures.flatMap((figure) => [...figure.querySelectorAll(".fig-hscroll svg")].map((svg) => ({ figure: figure.getAttribute("data-figure"), touch: getComputedStyle(svg).touchAction }))),
    };
  });
  const read = await eventually(measure, (one) => one.drawn.length === 5 && one.drawn.every((state) => state === "ready") && ["plot", "timeline"].every((kind) => one.pan.some((each) => each.figure === kind)), { timeoutMs: 20_000, what: "the five figures drawn at 120 px" }).catch(measure);
  await hostWidth(page, null);
  step("at 120 px no figure draws a negative size", read.negative.length === 0 && read.drawn.length === 5 && read.drawn.every((state) => state === "ready"), JSON.stringify(read.negative));
  step("at 120 px a figure wider than its host scrolls in a focusable, named scroller, and the page does not scroll sideways", read.wide.every((scroller) => scroller.focusable && scroller.named) && !read.page, JSON.stringify(read));
  step("at 120 px the plot and the timeline in their sideways scrollers let a finger pan sideways", ["plot", "timeline"].every((kind) => read.pan.some((one) => one.figure === kind)) && read.pan.every((one) => /pan-x|auto|manipulation/.test(one.touch)), JSON.stringify(read.pan));
}

async function edges(page, origin, step) {
  // The review's edges, on one reply ([qa:fig-lessons-edges]): keys held down, what the live regions say, focus after
  // the deck ends, timeline targets, the plot's equation, slider precision, its end keys and a curve near 1e308.
  await ask(page, origin, "[qa:fig-lessons-edges] Edges.").catch(() => null);
  await drawAll(page);
  await settled(page);
  const quizFigure = lesson(page, "quiz");
  if (!(await quizFigure.count())) return step("the edge figures draw", false, '[data-figure="quiz"] not found');
  const live = (figure) => figure.locator('[aria-live="polite"]').evaluateAll((nodes) => nodes.map((node) => node.textContent.replace(/\s+/g, " ").trim()).join(" | "));

  // Enter held on a row: one pick, and the repeats neither go on nor pick on the next question.
  await quizFigure.locator("[data-quiz-option]").first().focus();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await settled(page);
  const held = { count: text(await quizFigure.locator("[data-quiz-count]").textContent()), picked: await quizFigure.locator("[data-quiz-option][data-chosen]").count(), focus: await page.evaluate(() => document.activeElement?.hasAttribute("data-quiz-next") ?? false) };
  step("Enter held on a quiz row picks once and stays on the question", held.count === "1 of 2" && held.picked === 1 && held.focus, JSON.stringify(held));
  await page.keyboard.press("Enter");
  const asked = await eventually(() => live(quizFigure), (said) => said.includes("Which planet is closest to the Sun?"), { timeoutMs: 3_000, what: "the next prompt in the live region" }).catch(async () => live(quizFigure));
  step("Next says the new question in the quiz's live region", asked.includes("Which planet is closest to the Sun?"), JSON.stringify(asked));
  await page.keyboard.press("2");
  await quizFigure.locator("[data-quiz-next]").press("Enter", { timeout: 5_000 }).catch(() => {});
  const scored = await eventually(() => live(quizFigure), (said) => /2 of 2 right/.test(said), { timeoutMs: 3_000, what: "the score in the live region" }).catch(async () => live(quizFigure));
  step("See score says the score in the quiz's live region", /2 of 2 right/.test(scored), JSON.stringify(scored));

  // An arrow from Know it changes the card, and a live region says which; Start over brings focus back to the deck.
  const deck = lesson(page, "cards");
  await deck.getByRole("button", { name: "Know it" }).focus({ timeout: 5_000 }).catch(() => {});
  await page.keyboard.press("ArrowRight");
  const card = await eventually(() => live(deck), (said) => said.includes("perro"), { timeoutMs: 3_000, what: "the next card in the live region" }).catch(async () => live(deck));
  step("an arrow from Know it says the new card in a live region", card.includes("perro"), JSON.stringify(card));
  await deck.getByRole("button", { name: "Know it" }).press("Enter", { timeout: 5_000 }).catch(() => {});
  const restart = deck.getByRole("button", { name: "Start over" });
  await restart.waitFor({ timeout: 5_000 }).catch(() => {});
  await restart.press("Enter", { timeout: 5_000 }).catch(() => {});
  const focused = await eventually(() => page.evaluate(() => (document.activeElement?.hasAttribute("data-cards-deck") ? "deck" : document.activeElement?.tagName ?? null)), (on) => on === "deck", { timeoutMs: 3_000, what: "focus on the deck" }).catch(async () => page.evaluate(() => document.activeElement?.tagName ?? null));
  step("Start over puts focus on the deck", focused === "deck", JSON.stringify(focused));

  const line = lesson(page, "timeline");
  const events = line.locator("[data-event]");
  await events.nth(0).focus();
  const second = await events.nth(1).locator("[data-mark]").boundingBox();
  await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);
  await page.mouse.move(2, 2);
  const kept = await eventually(() => status(line), (said) => said.startsWith("March 1, 2000."), { timeoutMs: 2_000, what: "the focused event's status" }).catch(() => status(line));
  step("leaving a hovered event shows the focused one again", kept.startsWith("March 1, 2000."), JSON.stringify(kept));
  await events.nth(2).focus();
  const gamma = await eventually(() => live(line), (said) => said.includes("March 8, 2000"), { timeoutMs: 2_000, what: "the third event's status" }).catch(() => "");
  await page.keyboard.press("ArrowRight");
  const delta = await eventually(() => live(line), (said) => said !== gamma, { timeoutMs: 2_000, what: "the fourth event's status" }).catch(() => gamma);
  step("two events on one date say different things to the live region", gamma !== "" && delta !== gamma, JSON.stringify({ gamma, delta }));

  // The plot: the equation keeps x × k, the slider shows thousandths, Home and End reach the ends, no NaN in a path.
  const plotFigure = lesson(page, "plot");
  const equation = text(await plotFigure.locator("[data-plot-equation]").textContent());
  step("the equation of x*k keeps the product", /x × 0\.000/.test(equation), JSON.stringify(equation));
  await plotFigure.locator('input[type="range"]').focus({ timeout: 5_000 }).catch(() => {});
  await page.keyboard.press("ArrowRight");
  const slider = await eventually(async () => ({ shown: text(await plotFigure.locator("[data-plot-value]").textContent()), told: await plotFigure.locator('input[type="range"]').getAttribute("aria-valuetext") }), (read) => read.shown === "0.001", { timeoutMs: 2_000, what: "the slider's value" }).catch(async () => ({ shown: text(await plotFigure.locator("[data-plot-value]").textContent()), told: await plotFigure.locator('input[type="range"]').getAttribute("aria-valuetext") }));
  step("one step of a 0.001 slider shows and says 0.001", slider.shown === "0.001" && /= 0\.001$/.test(slider.told ?? ""), JSON.stringify(slider));
  const drawing = plotFigure.locator("svg[data-fig-drawing]");
  await drawing.focus();
  const said = () => plotFigure.locator("[data-plot-live]").textContent().then(text);
  await page.keyboard.press("Home");
  const home = await eventually(said, (value) => value.startsWith("x −0.32π"), { timeoutMs: 2_000, what: "x at Home" }).catch(said);
  await page.keyboard.press("End");
  const end = await eventually(said, (value) => value.startsWith("x 0.64π"), { timeoutMs: 2_000, what: "x at End" }).catch(said);
  step("Home and End put the hairline on the ends of x, not the nearest step", home.startsWith("x −0.32π") && end.startsWith("x 0.64π"), JSON.stringify({ home, end }));
  await page.keyboard.press("Escape");
  const paths = await drawing.evaluate((node) => ({ bad: [...node.querySelectorAll("path, line, circle, rect, text")].flatMap((el) => [...el.attributes].filter((attr) => /NaN|Infinity/.test(attr.value)).map((attr) => `${el.tagName} ${attr.name}`)).slice(0, 5), text: /NaN|Infinity/.test(node.textContent) }));
  step("a curve at ±1.7e308 puts no NaN or Infinity in the drawing", paths.bad.length === 0 && !paths.text, JSON.stringify(paths));
}

/** Runs a part and prints how long it took, so the scenario's time on a runner can be read part by part. */
async function timed(name, run) {
  const started = Date.now();
  await run();
  console.log(`MEASURE figures-lessons ${name}: ${Date.now() - started} ms`);
}

export default async function figuresLessons({ page, origin, step, shot }) {
  await page.addInitScript(() => { window.__orbitFigureAnswers = []; });
  await page.addInitScript(recordAnimations);
  await page.setViewportSize({ width: 1440, height: 900 });
  let url = null;
  await timed("ask", async () => {
    url = await ask(page, origin, "[qa:fig-lessons] Every lesson.").catch(() => null);
  });
  if (!url || !(await lesson(page, "quiz").count())) {
    step("the five lessons draw", false, '[data-figure="quiz"] not found');
  }
  if (url && runs("hands")) {
    await settled(page);
    await timed("quiz", () => quiz(page, step, shot));
    await timed("cards", () => cards(page, step, shot));
    await timed("compare", () => compare(page, step, shot));
    await timed("timeline", () => timeline(page, step, shot));
    await timed("plot", () => plot(page, step, shot));
    await timed("reload", () => reload(page, step));
  }
  if (url && runs("touch")) await timed("touch", () => touch(page, url, step));
  if (url && runs("copy")) await timed("copy", () => copyImage(page, url, step));
  if (url && runs("narrowest")) await timed("narrowest", () => narrowest(page, url, step));
  if (runs("hostile")) await timed("hostile", () => hostile(page, origin, step));
  if (runs("below")) await timed("below", () => below(page, origin, step));
  if (runs("edges")) await timed("edges", () => edges(page, origin, step));
}
