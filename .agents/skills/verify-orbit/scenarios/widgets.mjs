import { settled as settleAnimations } from "../animation-kit.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, PART, setTheme, settled, shareChat, stopSharing } from "../figure-kit.mjs";

// The original eight in the figure style (slice 25): no card surface, a Card is a titled section, a Table has rules
// only, a Callout a 2 px rule, Text is editable in place in a private chat (and read-only in a share). A view that cannot be drawn is one quiet line with Show data.
// A focusable generated control looks different on focus than on hover.
const VIEWS = [
  { name: "1440", width: 1440, height: 900, touch: false, theme: "dark" },
  { name: "390", width: 390, height: 844, touch: true, theme: "dark" },
  { name: "390-light", width: 390, height: 844, touch: true, theme: "light" },
];
const PROMPTS = {
  all: "[qa:all] Show every catalog component.",
  tones: "[qa:tones] Show the team health view.",
  huge: "[qa:huge] Render the huge table.",
  invalid: "[qa:invalid] Render invalid props.",
  loop: "[qa:loop] Render parts that loop back.",
  repeat: "[qa:repeat] Render a repeat.",
  long: "[qa:long] Render long text.",
};
const CALLOUT_RULES = { info: "--ink-2", warning: "--status-warning", success: "--status-success" };

/** Runs in the page: the computed color of a token. */
function colorOf(name) {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

async function tokens(tab) {
  return tab.evaluate((source) => {
    const read = new Function(`return (${source})`)();
    return Object.fromEntries(["--ink", "--ink-2", "--ink-3", "--status-warning", "--status-success", "--status-error"].map((name) => [name, read(name)]));
  }, colorOf.toString());
}

export default async function widgets({ page, origin, step, shot }) {
  const urls = {};
  for (const [kind, prompt] of Object.entries(PROMPTS)) urls[kind] = await ask(page, origin, prompt);
  const cookies = await page.context().cookies(origin);
  for (const view of VIEWS) {
    await setTheme(page, origin, view.theme);
    const context = await page.context().browser().newContext({ viewport: { width: view.width, height: view.height }, hasTouch: view.touch, isMobile: view.touch, reducedMotion: "reduce" });
    await context.addCookies(cookies);
    const tab = await context.newPage();
    const open = async (kind) => {
      await tab.goto(urls[kind]);
      await tab.locator(PART).first().waitFor({ timeout: 30_000 });
      await settled(tab);
      return tab.locator(PART).first();
    };
    try {
      // [qa:all]: no surface, sections with hairlines, grouped numbers, one editable text.
      const all = await open("all");
      const ink = await tokens(tab);
      const read = await all.evaluate((root) => {
        const framed = [...root.querySelectorAll("*")].filter((el) => {
          const cs = getComputedStyle(el);
          return ["Top", "Right", "Bottom", "Left"].every((side) => cs[`border${side}Style`] === "solid" && parseFloat(cs[`border${side}Width`]) > 0) && !el.closest("button, [role=dialog]");
        }).map((el) => el.tagName.toLowerCase());
        const card = root.querySelector("[data-genui-card]");
        const title = card?.querySelector("h3");
        const description = card?.querySelector("[data-card-description]");
        const budget = [...root.querySelectorAll("dd, td")].find((el) => el.textContent.trim() === "42,000");
        return {
          framed, cardBg: card && getComputedStyle(card).backgroundColor,
          title: title && { size: getComputedStyle(title).fontSize, weight: getComputedStyle(title).fontWeight },
          description: description && getComputedStyle(description).color,
          budget: budget && getComputedStyle(budget).fontVariantNumeric,
          editable: root.querySelectorAll("[contenteditable], [role=textbox]").length,
        };
      });
      step(`${view.name}: a card has no box or fill`, read.framed.length === 0 && read.cardBg === "rgba(0, 0, 0, 0)", JSON.stringify(read));
      step(`${view.name}: a card's title is 14/600 and its description tertiary`, read.title?.size === "14px" && read.title?.weight === "600" && read.description === ink["--ink-3"], JSON.stringify({ title: read.title, description: read.description }));
      step(`${view.name}: 42,000 shows in tabular figures`, /tabular-nums/.test(read.budget ?? ""), JSON.stringify(read.budget));
      step(`${view.name}: the one generated text is editable`, read.editable === 1, `${read.editable} editable`);
      await checkEditable(step, tab, all, view, { name: "Editable text", frame: "plain" });
      await shot(`all-${view.name}`, tab);

      // Focus looks different from hover on every focusable generated control.
      if (!view.touch) {
        for (const name of ["Save note"]) {
          const control = all.getByRole("button", { name, exact: true }).first();
          const look = () => control.evaluate((el) => { const cs = getComputedStyle(el); return [cs.outlineStyle, cs.outlineColor, cs.boxShadow, cs.backgroundColor].join(" | "); });
          await tab.evaluate(() => document.activeElement?.blur());
          await control.hover();
          const hover = await look();
          await control.focus();
          await tab.keyboard.press("Shift+Tab");
          await tab.keyboard.press("Tab");
          const focus = await look();
          step(`${view.name}: ${name} looks different focused than hovered`, hover !== focus, `hover ${hover}; focus ${focus}`);
          await tab.mouse.move(0, 0);
        }
      }

      // [qa:tones]: callout rules in their tokens with a tone word for screen readers; changes as an arrow and ink.
      const tones = await open("tones");
      const toneRead = await tones.evaluate((root) => ({
        callouts: [...root.querySelectorAll("[data-callout]")].map((el) => ({ tone: el.getAttribute("data-tone"), rule: getComputedStyle(el).borderLeftColor, width: getComputedStyle(el).borderLeftWidth, bg: getComputedStyle(el).backgroundColor, word: el.querySelector(".sr-only")?.textContent })),
        changes: [...root.querySelectorAll("[data-change]")].map((el) => ({ text: el.textContent.trim(), color: getComputedStyle(el.querySelector("[data-change-value]") ?? el).color, arrow: el.querySelector("[data-arrow]")?.getAttribute("data-arrow") ?? null })),
      }));
      for (const callout of toneRead.callouts) {
        step(`${view.name}: the ${callout.tone} callout is a 2 px rule in ${CALLOUT_RULES[callout.tone]}, no fill, with its tone word`, callout.width === "2px" && callout.rule === ink[CALLOUT_RULES[callout.tone]] && callout.bg === "rgba(0, 0, 0, 0)" && Boolean(callout.word), JSON.stringify(callout));
      }
      step(`${view.name}: a change's number is never in a status color`, toneRead.changes.length > 0 && toneRead.changes.every((change) => change.color === ink["--ink-2"]), JSON.stringify(toneRead.changes));
      await shot(`tones-${view.name}`, tab);

      // [qa:huge]: rules only, 12 rows, its own sideways scroll, Show all and Show fewer, sort by header.
      const huge = await open("huge");
      const table = await huge.evaluate((root) => {
        const head = root.querySelector("thead th");
        const row = root.querySelector("tbody tr");
        const first = root.querySelector("tbody tr > :first-child");
        return {
          rows: root.querySelectorAll("tbody tr").length, headerSize: head && getComputedStyle(head).fontSize,
          // The held first column is painted with the page, so scrolled cells pass under it; no header has a fill of its own.
          headerFill: [...root.querySelectorAll("thead th")].some((cell) => !["rgba(0, 0, 0, 0)", getComputedStyle(document.body).backgroundColor, getComputedStyle(document.documentElement).getPropertyValue("--bg-page")].includes(getComputedStyle(cell).backgroundColor)),
          rowHeight: row && Math.round(row.getBoundingClientRect().height), sticky: first && getComputedStyle(first).position,
          pageScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      step(`${view.name}: huge opens at 12 rows under a plain header, rules only`, table.rows === 12 && !table.headerFill && table.headerSize === "12.5px", JSON.stringify(table));
      step(`${view.name}: rows are 36 px and the first column holds while the rest scroll`, table.rowHeight === 36 && table.sticky === "sticky" && !table.pageScroll, JSON.stringify(table));
      const showAll = huge.getByRole("button", { name: "Show all 220 rows" });
      if (await showAll.count()) {
        await showAll.click();
        const expanded = await huge.locator("tbody tr").count();
        step(`${view.name}: Show all 220 rows shows 220 rows`, expanded === 220, `${expanded} rows`);
        await huge.getByRole("button", { name: "Show fewer" }).click();
        const collapsed = await huge.locator("tbody tr").count();
        step(`${view.name}: Show fewer returns to 12 rows`, collapsed === 12, `${collapsed} rows`);
      } else step(`${view.name}: Show all 220 rows shows 220 rows`, false, "no Show all 220 rows button");
      const sortable = huge.locator("thead th button").nth(4);
      if (await sortable.count()) {
        await sortable.click();
        const sorted = await huge.locator("thead th[aria-sort]").getAttribute("aria-sort");
        step(`${view.name}: a click on a header sorts by it`, sorted === "ascending" || sorted === "descending", JSON.stringify(sorted));
      } else step(`${view.name}: a click on a header sorts by it`, false, "no header button");
      await shot(`huge-${view.name}`, tab);

      // A view that cannot be drawn: one quiet line, never red, with Show data.
      for (const kind of ["invalid", "loop", "repeat"]) {
        const part = await open(kind);
        const line = await part.evaluate((root) => {
          const fallback = root.querySelector("[data-genui-fallback]");
          return { count: root.querySelectorAll("[data-genui-fallback]").length, text: fallback?.textContent.replace(/\s+/g, " ").trim(), color: fallback && getComputedStyle(fallback).color, details: root.querySelectorAll("details").length };
        });
        step(`${view.name}: ${kind} is one quiet line, Could not draw this view, with Show data`, line.count === 1 && /^Could not draw this view\./.test(line.text ?? "") && /Show data/.test(line.text ?? "") && line.color !== ink["--status-error"] && line.details === 0, JSON.stringify(line));
        if (kind === "repeat" && line.count === 1) {
          await part.getByRole("button", { name: "Show data" }).click();
          const dialog = tab.getByRole("dialog");
          await dialog.waitFor();
          const source = await dialog.innerText();
          step(`${view.name}: Show data names the repeat and shows the JSON`, /elements\.card\.repeat/.test(source) && /"elements"/.test(source), JSON.stringify(source.slice(0, 120)));
          await tab.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          const back = await tab.evaluate(() => document.activeElement?.textContent?.trim());
          step(`${view.name}: closing Show data gives focus back to it`, back === "Show data", JSON.stringify(back));
        }
      }
      await shot(`invalid-${view.name}`, tab);

      const long = await open("long");
      const wide = await long.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));
      step(`${view.name}: long text does not scroll the page sideways`, wide.scroll <= wide.width, JSON.stringify(wide));
      await checkEditable(step, tab, long, view, { name: "Long code", frame: "code" });
    } finally {
      await context.close();
    }
  }
  await setTheme(page, origin, "dark");
  await sharedTextStaysReadOnly({ page, origin, step, url: urls.all, codeUrl: urls.long });
  await checkForcedColors(step, page, origin, urls.all, cookies, VIEWS[0]);
  await storedBeforeFigures({ page, origin, step });
}

const SIDES = ["Top", "Right", "Bottom", "Left"];

/**
 * A generated Text in a private chat edits in place: a dashed border at rest that turns solid on focus and takes the
 * accent, typing and a plain-text paste change it, nothing typed becomes markup, Escape leaves it, Copy takes the
 * edited code, and a reload shows the reply as the model wrote it.
 */
async function checkEditable(step, tab, root, view, { name, frame }) {
  const label = `${view.name}: ${name}`;
  const box = root.getByRole("textbox", { name, exact: true });
  const found = await box.count();
  step(`${label} is a textbox`, found === 1, `${found} textboxes`);
  if (found !== 1) return;
  const field = box.locator("xpath=ancestor-or-self::*[@data-text-field][1]");
  const sides = () => field.evaluate((el, names) => names.map((side) => getComputedStyle(el)[`border${side}Style`]), SIDES);
  const rest = await sides().catch(() => ["no frame"]);
  step(`${label} has a dashed border at rest`, rest.every((side) => side === "dashed"), `border ${rest.join(" ")}`);
  await box.focus();
  const solid = await eventually(sides, (read) => read.every((side) => side === "solid"), { timeoutMs: 2_000, what: "the focused text to draw a solid border" }).catch(() => null);
  step(`${label} border turns solid on focus`, solid !== null, `border ${solid?.join(" ")}`);
  if (!view.touch) {
    const colorOf = async () => {
      await settleAnimations(field, { filter: "all" });
      return field.evaluate((el) => getComputedStyle(el).borderTopColor);
    };
    await tab.evaluate(() => document.activeElement?.blur());
    await box.hover();
    const hover = await colorOf();
    await box.focus();
    const focus = await colorOf();
    step(`${label} border takes its own color on focus, apart from hover`, hover !== focus, `hover ${hover}, focus ${focus}`);
    await tab.mouse.move(0, 0);
  }
  await box.focus();
  await tab.keyboard.press("Control+End");
  await tab.keyboard.type(" <b>typed</b>");
  const typed = await box.evaluate((el) => ({ text: el.textContent, children: el.querySelectorAll("b, img, script").length }));
  step(`${label} shows what is typed, as text`, typed.text.endsWith(" <b>typed</b>") && typed.children === 0, JSON.stringify({ tail: typed.text.slice(-20), children: typed.children }));
  await tab.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(tab.url()).origin });
  await tab.evaluate(() => navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob(['<b id="pasted">bold</b><img src="x" onerror="window.__pasted=1">'], { type: "text/html" }), "text/plain": new Blob(["plain pasted"], { type: "text/plain" }) })]));
  await tab.keyboard.press("Control+End");
  await tab.keyboard.press("ControlOrMeta+V");
  const pasted = await eventually(() => box.evaluate((el) => ({ text: el.textContent, elements: el.querySelectorAll("*").length, ran: window.__pasted ?? 0 })), (read) => read.text.includes("plain pasted"), { timeoutMs: 3_000, what: "the pasted text" }).catch(() => null);
  step(`${label} takes a paste as plain text`, pasted !== null && pasted.elements === 0 && pasted.ran === 0 && !pasted.text.includes("bold"), JSON.stringify(pasted));
  if (frame === "code") {
    await checkLines(step, tab, root, box, label);
    await box.focus();
    if (!view.touch) {
      await tab.keyboard.press("Tab");
      const out = await box.evaluate((el) => document.activeElement !== el);
      await tab.keyboard.press("Shift+Tab");
      const inside = await box.evaluate((el) => document.activeElement === el);
      await tab.keyboard.press("Shift+Tab");
      const copyFocused = await root.getByRole("button", { name: "Copy", exact: true }).evaluate((el) => document.activeElement === el);
      step(`${label} Tab leaves the code editor, Shift+Tab returns and goes on to Copy: no trap`, out && inside && copyFocused, JSON.stringify({ out, inside, copyFocused }));
      await box.focus();
    }
  }
  await tab.keyboard.press("Escape");
  const left = await box.evaluate((el) => document.activeElement !== el);
  step(`${label} Escape leaves the field`, left, `still focused: ${!left}`);
  await tab.reload();
  await tab.locator(PART).first().waitFor({ timeout: 30_000 });
  await settled(tab);
  const again = await root.getByRole("textbox", { name, exact: true }).evaluate((el) => el.textContent);
  step(`${label} shows the reply as written after a reload`, !again.includes("typed") && !again.includes("plain pasted"), JSON.stringify(again.slice(-40)));
}

/**
 * Two lines typed with Enter and three lines pasted read back, and Copy puts them on the clipboard, with their line
 * breaks. The clipboard holds a seed no expected text contains, so only Copy can satisfy the wait.
 */
async function checkLines(step, tab, root, box, label) {
  await box.focus();
  await tab.keyboard.press("Control+A");
  await tab.keyboard.press("Delete");
  await tab.keyboard.type("one");
  await tab.keyboard.press("Enter");
  await tab.keyboard.type("two");
  await tab.evaluate(() => navigator.clipboard.writeText("seed a\nseed b\nseed c"));
  await tab.keyboard.press("Control+End");
  await tab.evaluate(() => navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob(["a\nb\nc"], { type: "text/plain" }) })]));
  await tab.keyboard.press("ControlOrMeta+V");
  await tab.evaluate(() => navigator.clipboard.writeText("SEED"));
  await root.getByRole("button", { name: "Copy", exact: true }).click();
  const expected = "one\ntwoa\nb\nc";
  const copied = await eventually(() => tab.evaluate(() => navigator.clipboard.readText()), (text) => text === expected, { timeoutMs: 3_000, what: "Copy to put the two typed and three pasted lines on the clipboard" }).catch((error) => error.message.slice(-80));
  step(`${label} Copy keeps the line breaks of typed and pasted lines`, copied === expected, JSON.stringify(copied));
}

/** Under forced colors hover and focus can share one border color, so focus keeps a system-colored outline hover lacks. */
async function checkForcedColors(step, page, origin, url, cookies, view) {
  const context = await page.context().browser().newContext({ viewport: { width: view.width, height: view.height }, forcedColors: "active" });
  try {
    await context.addCookies(cookies);
    const tab = await context.newPage();
    await tab.goto(url);
    await tab.locator(PART).first().waitFor({ timeout: 30_000 });
    await settled(tab);
    for (const name of ["Editable text"]) {
      const box = tab.getByRole("textbox", { name, exact: true });
      const outline = () => box.evaluate((el) => { const cs = getComputedStyle(el); return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), color: cs.outlineColor }; });
      await tab.evaluate(() => document.activeElement?.blur());
      await box.hover();
      const hover = await outline();
      await box.focus();
      const focus = await outline();
      step(`forced colors: ${name} shows an outline on focus that hover does not`, focus.style !== "none" && focus.width >= 2 && (hover.style === "none" || hover.width === 0), `hover ${JSON.stringify(hover)}, focus ${JSON.stringify(focus)}`);
    }
  } finally {
    await context.close();
  }
}

/** A share link shows the editable text as plain text: nothing to focus or type in. */
async function sharedTextStaysReadOnly({ page, origin, step, url, codeUrl }) {
  for (const [kind, chatUrl, words] of [["plain", url, "Click this sentence to edit it in place."], ["code", codeUrl, "supercalifragilistic"]]) {
    const chatId = new URL(chatUrl).pathname.split("/").pop();
    const { url: shareUrl } = await shareChat(page, origin, chatId);
    const reader = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const shared = await reader.newPage();
      await shared.goto(`${origin}${shareUrl}`);
      await shared.getByText(words, { exact: false }).first().waitFor({ timeout: 20_000 });
      const read = await shared.evaluate(() => ({
        editable: [...document.querySelectorAll("*")].filter((el) => el.isContentEditable || el.getAttribute("role") === "textbox").length,
        ownerActions: [...document.querySelectorAll("button, textarea, [role=textbox]")].map((el) => el.getAttribute("aria-label") || el.textContent.trim()).filter((name) => /^(Share|Regenerate|Edit|Edit message|Ask anything|Send)$/.test(name)),
      }));
      step(`a signed-out share of ${kind} text has nothing editable and no owner action`, read.editable === 0 && read.ownerActions.length === 0, JSON.stringify(read));
    } finally {
      await reader.close();
    }
    // The preview in the owner's Share dialog draws the same snapshot, read-only too.
    await page.goto(chatUrl);
    await page.locator(PART).first().waitFor({ timeout: 30_000 });
    await page.getByRole("toolbar", { name: "Chat actions" }).getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Share chat" });
    await dialog.getByText(words, { exact: false }).first().waitFor({ timeout: 20_000 });
    const preview = await dialog.evaluate((node) => ({ editable: [...node.querySelectorAll("*")].filter((el) => el.isContentEditable || el.getAttribute("role") === "textbox").length }));
    step(`the share preview of ${kind} text has nothing editable`, preview.editable === 0, JSON.stringify(preview));
    await page.keyboard.press("Escape");
    await stopSharing(page, origin, chatId);
  }
}

/** Runs in the page: the words of a node as server markup reads them (the legacy fixtures' visibleText). */
function wordsOf(node) {
  const words = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (text.parentElement?.closest(".sr-only, [data-table-actions]")) continue;
    const button = text.parentElement?.closest("button");
    if (button && button.textContent.trim() === "Copy") continue;
    words.push(text.textContent);
  }
  return words.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Replies stored by the code from before figures (src/lib/genui/fixtures/legacy, written on 9b173e7) draw the words
 * that code drew, after a reload, and a share of them shows what that code's share showed, read signed out.
 */
async function storedBeforeFigures({ page, origin, step }) {
  const dir = "src/lib/genui/fixtures/legacy";
  const fixtures = fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort().map((file) => ({ file, ...JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) }));
  const sandbox = path.join(process.cwd(), ".verify", "sandbox");
  const chatId = execFileSync(process.execPath, ["--import", "tsx", "scripts/qa/seed-figure-thread.ts", "--legacy"], { env: { ...process.env, ORBIT_DATA_DIR: path.join(sandbox, "data") }, encoding: "utf8" }).trim().split("\n").pop();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/c/${chatId}`);
  const replies = page.locator('[data-message-role="assistant"]');
  await replies.first().waitFor({ timeout: 30_000 });
  // A reloaded chat mounts its latest messages; Earlier messages mounts the rest (message-window.tsx).
  const earlier = page.getByRole("button", { name: "Earlier messages" });
  while (await earlier.count()) {
    const mounted = await page.locator("[data-message-id]").count();
    await earlier.evaluate((button) => button.click());
    await eventually(() => page.locator("[data-message-id]").count(), (count) => count > mounted, { timeoutMs: 10_000, what: "earlier messages" });
  }
  const settledAll = await eventually(() => page.evaluate((part) => [...document.querySelectorAll(part)].map((node) => node.querySelector("[data-genui-state], [data-genui]")?.getAttribute("data-genui-state") ?? "ready"), PART), (states) => states.length === fixtures.length && states.every((state) => state !== "waiting" && state !== "frame"), { timeoutMs: 30_000, what: "every stored reply to settle" }).then(() => true, () => false);
  step(`a saved chat of the ${fixtures.length} stored replies shows each of them`, settledAll, `${await page.locator(PART).count()} replies drawn`);
  const drawn = await page.evaluate(({ part, source }) => {
    const words = new Function(`return (${source})`)();
    return [...document.querySelectorAll(part)].map((node) => ({ text: words(node), refused: node.querySelectorAll("[data-genui-fallback]").length }));
  }, { part: PART, source: wordsOf.toString() });
  for (const [index, fixture] of fixtures.entries()) {
    const seen = drawn[index];
    step(`stored ${fixture.file} draws the words it drew before figures, after a reload`, seen?.text === fixture.text && seen.refused === 0, seen?.text === fixture.text ? "" : `${JSON.stringify(seen?.text?.slice(0, 160))}, recorded ${JSON.stringify(fixture.text.slice(0, 160))}`);
  }

  const { url } = await shareChat(page, origin, chatId);
  const reader = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const shared = await reader.newPage();
    await shared.goto(`${origin}${url}`);
    await shared.locator("[data-genui], [data-figure]").first().waitFor({ timeout: 20_000 });
    const texts = await shared.evaluate((source) => {
      const words = new Function(`return (${source})`)();
      return [...document.querySelectorAll('[data-message-role="assistant"]')].map((node) => words(node));
    }, wordsOf.toString());
    for (const fixture of fixtures.filter((entry) => entry.share)) {
      const found = texts.some((text) => text.includes(fixture.share.text));
      step(`a share of stored ${fixture.file} shows what the share before figures showed, signed out`, found, found ? "" : `recorded ${JSON.stringify(fixture.share.text.slice(0, 160))}`);
    }
  } finally {
    await reader.close();
    await stopSharing(page, origin, chatId);
  }
}
