import { eventually } from "../../../../src/lib/eventually.mjs";
import { BASE, UI, UI_WAIT, WIDTHS, need, prefs, seedLineage, probeIn } from "../artifact-kit.mjs";

// Slice 30: the size sweep of docs/slices/30.md for the library. Widths 320 to 2560 at the md text size, and 320, 375, 768
// and 1440 at xl, with the library holding 0, 1 and 40 rows, a failed load and an account with no artifacts. Pass when the
// page never scrolls sideways, nothing sticks out of the window, no text is cut without an ellipsis, a label fits its
// control and no two controls in a row overlap. A coarse pointer reaches every control with a 44 by 44 area.

const LABEL = { zero: "no rows", one: "one row", forty: "forty rows", boom: "a failed load" };
const XL_WIDTHS = [320, 375, 768, 1440];
const FORTY = 40;

function item(index) {
  const id = `fake-${index}`;
  return {
    id, lineageId: `lineage-${index}`, kind: ["html", "svg", "react"][index % 3], language: ["html", "svg", "tsx"][index % 3],
    title: index === 0 ? "A deliberately long artifact title that keeps going well past what any row could hold on one line" : `Artifact number ${index}`,
    derivedTitle: `Artifact number ${index}`, userTitle: null, chatId: "chat", chatTitle: index % 2 ? "A chat with a long name that does not fit beside the kind and the version count" : "Short chat",
    messageId: "message", key: `message.0.${index}`, versionCount: 1 + (index % 4), createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-0" + (1 + (index % 8)) + "T10:00:00.000Z",
  };
}

export default async function designArtifactsLibrary(context) {
  const held = {};
  try {
    await run(context, held);
  } finally {
    if (held.fixture) await held.fixture.cleanup().catch((error) => context.step("the fixture chats are deleted", false, error.message));
  }
}

async function run({ page, origin, step, shot, signInMember }, held) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prefs(page, origin, BASE);
  held.fixture = await seedLineage(page, origin);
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
      await prefs(page, origin, { ...BASE, textSize });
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
    for (const width of WIDTHS) {
      await empty.setViewportSize({ width, height: 812 });
      await empty.goto(`${origin}/artifacts`);
      await need(empty.getByText("No artifacts", { exact: true }), "No artifacts");
      const list = await empty.evaluate(probeIn, { selector: "main", touch: false });
      if (list.length) found.push(`${width}: ${list.slice(0, 2).join("; ")}`);
      // Issue 500: the shell header and the page column each held a level-1 heading on a phone.
      const titles = await eventually(() => empty.getByRole("heading", { level: 1 }).allTextContents(), (texts) => texts.length > 0,
        { timeoutMs: 10000, what: "the empty Artifacts page's level-1 heading" });
      if (titles.length !== 1 || titles[0] !== "Artifacts") found.push(`${width}: level-1 headings ${JSON.stringify(titles)}`);
    }
    await shot("library-empty-320", empty);
  } finally {
    await empty.close();
  }
  step("an account with no artifacts: no sideways scroll, clip or overlap and one level-1 heading at 9 widths", found.length === 0, found.slice(0, 3).join(" | "));

  await prefs(page, origin, BASE);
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
