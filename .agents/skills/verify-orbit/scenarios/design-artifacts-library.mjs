import { eventually } from "../../../../src/lib/eventually.mjs";
import { BASE, UI, UI_WAIT, WIDTHS, need, withScope, seedLineage, probeIn } from "../artifact-kit.mjs";

// Slice 30: the size sweep of docs/slices/30.md for the library. Widths 320 to 2560 at the md text size, and 320, 375, 768
// and 1440 at xl, with the library holding 0, 1 and 40 rows, a failed load and an account with no artifacts. Pass when the
// page never scrolls sideways, nothing sticks out of the window, no text is cut without an ellipsis, a label fits its
// control and no two controls in a row overlap. A coarse pointer reaches every control with a 44 by 44 area.

const LABEL = { zero: "no rows", one: "one row", forty: "forty rows", boom: "a failed load" };
const XL_WIDTHS = [320, 375, 768, 1440];
const FORTY = 40;
// The widths either side of the 720px break where the shell's header title shows or the page column's title does.
const EDGE_WIDTHS = [720, 721];

/**
 * Issue 500: the shell header and the page column each held a level-1 heading on a phone. The page must hold one visible
 * level-1 heading and one in the accessibility tree, and both read "Artifacts". An open artifact between 721 and 1023 hides
 * the pane that draws the title, and there the one heading is read by a screen reader only.
 */
async function headingProblems(target, { paneHidden = false } = {}) {
  // A page with no level-1 heading is a failure to report, so the wait ends in an empty list and not a throw.
  const accessible = await eventually(() => target.getByRole("heading", { level: 1 }).allTextContents(), (texts) => texts.length > 0,
    { timeoutMs: UI_WAIT, what: "a level-1 heading on the Artifacts page" }).catch(() => []);
  const visible = await target.evaluate(() => [...document.querySelectorAll("h1")].filter((heading) => {
    const box = heading.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return false;
    for (let node = heading; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || node.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  }).map((heading) => (heading.textContent ?? "").trim()));
  const problems = [];
  if (accessible.length !== 1 || accessible[0].trim() !== "Artifacts") problems.push(`accessible level-1 headings ${JSON.stringify(accessible)}`);
  // Between the phone and two panes, an open artifact hides the list pane that holds the title, so the page's heading is not drawn.
  if (paneHidden ? visible.length !== 0 : visible.length !== 1 || visible[0] !== "Artifacts") problems.push(`visible level-1 headings ${JSON.stringify(visible)}`);
  return problems;
}

function item(index) {
  const id = `fake-${index}`;
  return {
    id, lineageId: `lineage-${index}`, kind: ["html", "svg", "react"][index % 3], language: ["html", "svg", "tsx"][index % 3],
    title: index === 0 ? "A deliberately long artifact title that keeps going well past what any row could hold on one line" : `Artifact number ${index}`,
    derivedTitle: `Artifact number ${index}`, userTitle: null, chatId: "chat", chatTitle: index % 2 ? "A chat with a long name that does not fit beside the kind and the version count" : "Short chat",
    messageId: "message", key: `message.0.${index}`, versionCount: 1 + (index % 4), createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-0" + (1 + (index % 8)) + "T10:00:00.000Z",
  };
}

export default function designArtifactsLibrary(context) {
  return withScope(context, (scope) => run(context, scope));
}

async function run({ page, origin, step, shot, signInMember }, scope) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await scope.setPrefs(BASE);
  const fixture = await seedLineage(page, origin, scope);
  const problems = new Map();
  const note = (state, size, found) => {
    if (found.length === 0) return;
    const list = problems.get(state) ?? [];
    list.push(`${size.width} ${size.textSize}: ${found.slice(0, 2).join("; ")}`);
    problems.set(state, list);
  };
  const probe = (target, touch = false) => target.evaluate(probeIn, { selector: "main", touch });

  // The search answers with rows made up here: none, one, forty with a Show more, or a refusal.
  const answers = {
    zero: () => ({ status: 200, body: { items: [], nextCursor: null } }),
    one: () => ({ status: 200, body: { items: [item(0)], nextCursor: null } }),
    forty: () => ({ status: 200, body: { items: Array.from({ length: FORTY }, (_, index) => item(index)), nextCursor: "more" } }),
    boom: () => ({ status: 500, body: { error: "Refused" } }),
  };
  const handler = (route) => {
    const q = new URL(route.request().url()).searchParams.get("q");
    const answer = answers[q];
    if (!answer) return route.continue();
    const { status, body } = answer();
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  };
  await page.route(`${origin}/api/artifacts?*`, handler);
  const main = page.getByRole("main");
  const wanted = { zero: (rows, text) => rows === 0 && text.includes("No matching artifacts"), one: (rows) => rows === 1, forty: (rows) => rows === FORTY, boom: (_rows, text) => text.includes("Could not load artifacts") };

  try {
    for (const textSize of ["md", "xl"]) {
      await scope.setPrefs({ ...BASE, textSize });
      for (const width of textSize === "md" ? WIDTHS : XL_WIDTHS) {
        const size = { width, textSize };
        await page.setViewportSize({ width, height: 812 });
        await page.goto(`${origin}/artifacts`);
        await need(UI.search(main), "the search field");
        await eventually(() => UI.rows(main).count(), (count) => count >= 2, { timeoutMs: UI_WAIT, what: "the seeded rows" });
        note("the real rows", size, await probe(page));
        for (const q of ["zero", "one", "forty", "boom"]) {
          await UI.search(main).fill(q);
          await eventually(async () => [await UI.rows(main).count(), await main.innerText()], ([rows, text]) => wanted[q](rows, text), { timeoutMs: UI_WAIT, what: `the answer for ${q}` });
          await eventually(() => main.locator('[aria-busy="true"]').count(), (count) => count === 0, { timeoutMs: UI_WAIT, what: "the list to settle" });
          note(LABEL[q], size, await probe(page));
          if (q === "forty" && width === 375 && textSize === "md") await shot("library-40-375", page);
        }
        if (width === 1440 && textSize === "md") {
          await page.setViewportSize({ width: 1440, height: 375 });
          await UI.search(main).fill("forty");
          await eventually(() => UI.rows(main).count(), (count) => count === FORTY, { timeoutMs: UI_WAIT, what: "forty rows at 375 high" });
          note("forty rows at 375 high", size, await probe(page));
        }
      }
    }
  } finally {
    await page.unroute(`${origin}/api/artifacts?*`, handler);
  }
  const labels = ["the real rows", ...Object.values(LABEL), "forty rows at 375 high"];
  for (const state of labels) {
    const list = problems.get(state) ?? [];
    step(`library, ${state}: no sideways scroll, clip or overlap`, list.length === 0, `${list.length} sizes: ${list.slice(0, 3).join(" | ")}`);
  }

  // An account with no artifacts, at every width, and the touch pass.
  const member = await signInMember();
  const empty = await member.newPage();
  const found = [];
  try {
    for (const width of [...WIDTHS, ...EDGE_WIDTHS]) {
      await empty.setViewportSize({ width, height: 812 });
      await empty.goto(`${origin}/artifacts`);
      await need(empty.getByText("No artifacts", { exact: true }), "No artifacts");
      const list = await empty.evaluate(probeIn, { selector: "main", touch: false });
      if (list.length) found.push(`${width}: ${list.slice(0, 2).join("; ")}`);
      const headings = await headingProblems(empty);
      if (headings.length) found.push(`${width}: ${headings.join("; ")}`);
    }
    await shot("library-empty-320", empty);
  } finally {
    await empty.close();
  }
  step("an account with no artifacts: no sideways scroll, clip or overlap and one level-1 heading at 9 widths", found.length === 0, found.slice(0, 3).join(" | "));

  // The list and the detail of an account that has artifacts, either side of 720px.
  const headingFound = [];
  for (const width of EDGE_WIDTHS) {
    await page.setViewportSize({ width, height: 812 });
    for (const [state, path] of [["list", "/artifacts"], ["detail", `/artifacts?id=${encodeURIComponent(fixture.openId)}`]]) {
      await page.goto(`${origin}${path}`);
      await need(UI.search(main).or(page.getByRole("button", { name: "Back", exact: true })), `the ${state} at ${width}`);
      const headings = await headingProblems(page, { paneHidden: state === "detail" && width > 720 });
      if (headings.length) headingFound.push(`${state} at ${width}: ${headings.join("; ")}`);
    }
  }
  step("Artifacts has one accessible level-1 heading at 720 and 721 in the list and the detail, drawn wherever the title shows", headingFound.length === 0, headingFound.slice(0, 3).join(" | "));
  await scope.setPrefs(BASE);
  const browser = page.context().browser();
  const coarse = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  try {
    await coarse.addCookies(await page.context().cookies());
    const touchPage = await coarse.newPage();
    const touch = [];
    for (const width of [320, 375, 768, 1024]) {
      await touchPage.setViewportSize({ width, height: 812 });
      await touchPage.goto(`${origin}/artifacts`);
      await eventually(() => UI.rows(touchPage.getByRole("main")).count(), (count) => count >= 2, { timeoutMs: UI_WAIT, what: "rows on touch" });
      const list = await touchPage.evaluate(probeIn, { selector: "main", touch: true });
      if (list.length) touch.push(`${width}: ${list.slice(0, 3).join("; ")}`);
    }
    step("every control in the library reaches 44 by 44 on a coarse pointer", touch.length === 0, touch.slice(0, 3).join(" | "));
  } finally {
    await coarse.close();
  }
}
