import { eventually } from "../../../../src/lib/eventually.mjs";
import { parseColor } from "../../../../scripts/parity/color.mjs";

// What review of the composer (stage 28) found, measured in Chrome: nothing of the composer leaves a short, narrow pane
// at the largest text size; the fold toggle holds its words; Retry and Remove each keep a 44px reach on touch at the smallest and the largest text size;
// a focused reply control clears the Jump strip; a refused send and a keyboard focus both show an outline; the Tools
// count reads at 4.5:1 on hover; a long provider error breaks at 320px; the dock follows its gap.

const MARKDOWN = "[qa:markdown] Write a deploy guide for Orbit.";
const LAST_WORDS = "only a guess about the future";
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
const TWO_LONG_LINES = "A question that runs long,\nhttps://example.com/a/very/long/path/that/keeps/going/and/going/without/any/space/at/all";
const FILES = [
  { name: "budget-2026.csv", mimeType: "text/csv", buffer: Buffer.from("month,amount\nJan,200\n") },
  { name: "a-very-long-file-name-that-keeps-going-past-the-chip-width-quarterly-report-final-v2.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n") },
];
const LONG_ERROR = `Upstream refused ${"x".repeat(160)}`;

const luminance = ([r, g, b]) => {
  const lin = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));

export default async function composerReview({ page, origin, mockUrl, step }) {
  if (!mockUrl) throw new Error("composer-review needs launch --mock");
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const savedModel = await (await page.request.get(`${origin}/api/preferences/model`)).json();
  const contexts = [];
  const chats = [];
  const storageState = await page.context().storageState();
  const open = async (options = {}) => {
    const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 900 }, ...options });
    contexts.push(context);
    return context.newPage();
  };
  const part = async (name, run) => {
    const only = process.env.COMPOSER_REVIEW_ONLY?.split(",");
    if (only && !only.includes(name)) return;
    try {
      await prefs(BASE);
      await run();
    } catch (error) {
      step(`${name}: the check could not finish`, false, String(error.message).split("\n")[0]);
    }
  };
  const newChat = async () => {
    const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
    chats.push(id);
    return id;
  };
  const composerOf = (target) => target.locator("[data-chat-composer]");
  const ready = async (target) => {
    await composerOf(target).waitFor({ timeout: 30_000 });
    await eventually(() => composerOf(target).isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
    await target.locator("[data-model-chip]").first().waitFor({ timeout: 15_000 });
    await target.evaluate(() => document.fonts.ready);
  };
  const goto = async (target, path) => {
    await target.goto(`${origin}${path}`);
    await ready(target);
  };
  const attach = async (target, files) => {
    const before = await target.locator('form button[aria-label^="Remove "]').count();
    const choosing = target.waitForEvent("filechooser");
    await target.getByRole("button", { name: "Attach files", exact: true }).click();
    await (await choosing).setFiles(files);
    await eventually(() => target.locator('form button[aria-label^="Remove "]').count(), (count) => count >= before + files.length, { timeoutMs: 15_000, what: "the chips to show" });
    await eventually(() => target.evaluate(() => !document.querySelector("form li .shimmer")), Boolean, { timeoutMs: 15_000, what: "the uploads to finish" });
  };
  // Takes the staged files off the draft, so nothing stays staged when the window closes.
  const clearDraft = async (target) => {
    for (;;) {
      const remove = target.locator('form button[aria-label^="Remove "]').first();
      if ((await remove.count()) === 0) break;
      await remove.evaluate((el) => el.click());
    }
    await eventually(() => target.locator('form button[aria-label^="Remove "]').count(), (count) => count === 0, { timeoutMs: 10_000, what: "the chips to go" });
  };

  try {
    const chose = await page.request.put(`${origin}/api/preferences/model`, { data: { connectionId: savedModel.connectionId, model: "mock-reasoner", effort: "medium" } });
    if (!chose.ok()) throw new Error(`could not choose mock-reasoner: ${chose.status()}`);

    // 1. Short, narrow, largest text, an empty chat with a long draft and two chips: every control stays on screen.
    await part("lift", async () => {
      await prefs({ textSize: "xl" });
      const tab = await open({ viewport: { width: 320, height: 375 }, hasTouch: true, isMobile: true });
      await goto(tab, `/c/${await newChat()}`);
      await composerOf(tab).fill(TWO_LONG_LINES);
      await attach(tab, FILES);
      const lost = await eventually(
        () =>
          tab.evaluate(() => {
            const form = document.querySelector("[data-chat-composer]").closest("form");
            const lost = [];
            for (const button of form.querySelectorAll("button")) {
              const box = button.getBoundingClientRect();
              if (box.width === 0) continue;
              const x = box.left + box.width / 2;
              const y = Math.min(Math.max(box.top + box.height / 2, 0), window.innerHeight - 1);
              const hit = document.elementFromPoint(x, y);
              const name = button.getAttribute("aria-label") ?? button.textContent?.trim().slice(0, 12);
              if (box.top < 0 || box.bottom > window.innerHeight || !(hit && button.contains(hit))) lost.push(`${name} ${Math.round(box.top)}-${Math.round(box.bottom)} of ${window.innerHeight}`);
            }
            return lost;
          }),
        (found) => found.length === 0,
        { timeoutMs: 3000, what: "every control on screen" },
      ).then(() => [], () => tab.evaluate(() => [...document.querySelector("[data-chat-composer]").closest("form").querySelectorAll("button")].map((b) => `${b.getAttribute("aria-label") ?? b.textContent?.trim().slice(0, 10)} ${Math.round(b.getBoundingClientRect().top)}-${Math.round(b.getBoundingClientRect().bottom)}`)));
      step(`lift: at 320x375 with Extra large text, a long draft and two long-named chips every control stays on screen and reachable`, lost.length === 0, lost.slice(0, 6).join(" | "));
      await clearDraft(tab);
    });

    // 2. Retry and Remove on a failed chip, touch, at the smallest and largest text sizes.
    for (const size of ["sm", "xl"]) {
      await part(`retry-${size}`, async () => {
        await prefs({ textSize: size });
        const tab = await open({ viewport: { width: 390, height: 812 }, hasTouch: true, isMobile: true });
        await tab.route(/\/api\/files\?/, (route) => (route.request().method() === "POST" ? route.fulfill({ status: 503, json: { error: "Storage temporarily unavailable." } }) : route.continue()));
        await goto(tab, `/c/${await newChat()}`);
        const choosing = tab.waitForEvent("filechooser");
        await tab.getByRole("button", { name: "Attach files", exact: true }).click();
        await (await choosing).setFiles([FILES[0]]);
        await tab.getByRole("button", { name: /^Retry /i }).waitFor({ timeout: 15_000 });
        const seen = await tab.evaluate(() => {
          const retry = document.querySelector('button[aria-label^="Retry "]');
          const remove = document.querySelector('button[aria-label^="Remove "]');
          const at = (x, y) => document.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label")?.split(" ")[0] ?? "none";
          const reach = (button, name) => {
            const box = button.getBoundingClientRect();
            const y = box.top + box.height / 2;
            // 19px from the centre of a 44px target is 3px inside its edge. 21px is 1px inside, where the hit test and the
            // snapped layout can differ by a pixel: it failed once in three CI runs ("Retry loses taps at 21px").
            const left = box.left + box.width / 2 - 19;
            const wrong = [];
            for (let x = left; x <= left + 38; x += 2) if (at(x, y) !== name) wrong.push(Math.round(x - box.left - box.width / 2));
            return wrong;
          };
          // The sweep stops 3px inside each edge. The edges the two buttons face are also hit 1.5px inside (1px, and half a
          // pixel for the hit test's rounding), from the measured bounds, so Retry cannot take the first pixels of Remove.
          const [retryBox, removeBox] = [retry.getBoundingClientRect(), remove.getBoundingClientRect()];
          const facing = [];
          if (at(retryBox.right - 1.5, retryBox.top + retryBox.height / 2) !== "Retry") facing.push("Retry's last pixels");
          if (at(removeBox.left + 1.5, removeBox.top + removeBox.height / 2) !== "Remove") facing.push("Remove's first pixels");
          return { retry: reach(retry, "Retry"), remove: reach(remove, "Remove"), facing };
        });
        const problems = [];
        if (seen.retry.length) problems.push(`Retry loses taps at ${seen.retry.join(", ")}px from its centre`);
        if (seen.remove.length) problems.push(`Remove loses taps at ${seen.remove.join(", ")}px from its centre`);
        if (seen.facing.length) problems.push(`taps within 1px of the edge between the buttons land on the other: ${seen.facing.join(" and ")}`);
        step(`retry-${size}: at ${size === "sm" ? "Small" : "Extra large"} text Retry and Remove each own a 44px reach with no taps landing on the other`, problems.length === 0, problems.join(" | "));
        await clearDraft(tab);
      });
    }

    // 2b. The fold toggle of three or more chips on a phone holds its label, so its fill and its tap area cover the words.
    await part("fold", async () => {
      for (const width of [320, 390]) {
        const tab = await open({ viewport: { width, height: 812 }, hasTouch: true, isMobile: true });
        await goto(tab, `/c/${await newChat()}`);
        const choosing = tab.waitForEvent("filechooser");
        await tab.getByRole("button", { name: "Attach files", exact: true }).click();
        await (await choosing).setFiles([FILES[0], { ...FILES[0], name: "budget-2027.csv" }, { ...FILES[0], name: "budget-2028.csv" }]);
        const toggle = tab.getByRole("button", { name: /^3 files/ });
        await toggle.waitFor({ timeout: 15_000 });
        const fit = await toggle.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const text = range.getBoundingClientRect();
          return { left: Math.round((text.left - box.left) * 10) / 10, right: Math.round((box.right - text.right) * 10) / 10, width: Math.round(box.width) };
        });
        step(`fold: at ${width}px the "3 files" toggle is as wide as its words (${fit.width}px wide, ${fit.left}px left and ${fit.right}px right of the words)`, fit.left >= -0.5 && fit.right >= -0.5, `the words leave the button by ${Math.min(fit.left, fit.right)}px`);
        await toggle.click();
        await clearDraft(tab);
      }
    });

    // 3. A reply control at the bottom of the padded view stays clear of the Jump strip.
    await part("jump", async () => {
      const id = await newChat();
      await page.goto(`${origin}/c/${id}`);
      await ready(page);
      await composerOf(page).fill(MARKDOWN);
      await composerOf(page).press("Enter");
      await page.getByText(LAST_WORDS).first().waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
      const tab = await open();
      await goto(tab, `/c/${id}`);
      await tab.getByText(LAST_WORDS).first().waitFor();
      const verdict = await tab.evaluate(async () => {
        const scroller = document.querySelector(".thread-scroll");
        const target = [...scroller.querySelectorAll("button")].filter((b) => b.getAttribute("aria-label") === "Copy code").at(-1);
        if (!target) return { ok: false, why: "no Copy code button in the reply" };
        const dockH = parseFloat(getComputedStyle(scroller.parentElement).getPropertyValue("--dock-h"));
        const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        // Just under the padded view's bottom edge, so focus scrolls it up by the least that clears the padding.
        scroller.scrollTop += target.getBoundingClientRect().bottom - (scroller.getBoundingClientRect().bottom - dockH - 8) + 6;
        await frame();
        target.focus();
        await frame();
        await frame();
        const strip = document.querySelector("[data-jump-strip]");
        const jump = document.querySelector("[data-scroll-to-bottom]");
        const box = target.getBoundingClientRect();
        const band = strip?.getBoundingClientRect();
        const shown = Boolean(jump && !jump.disabled);
        return { ok: !shown || !band || box.bottom <= band.top || box.top >= band.bottom, why: `button ${Math.round(box.top)}-${Math.round(box.bottom)}, strip ${band ? `${Math.round(band.top)}-${Math.round(band.bottom)}` : "none"}, Jump ${shown ? "shows" : "hidden"}` };
      });
      step("jump: a reply control scrolled into view while Jump to latest shows is not behind its strip", verdict.ok, verdict.why);
    });

    // 4. The refused-send ring and a forced-colors ring leave a visible outline for the keyboard.
    await part("focus", async () => {
      const tab = await open();
      await goto(tab, `/c/${await newChat()}`);
      const outline = () =>
        tab.evaluate(() => {
          const input = document.querySelector("[data-chat-composer]");
          const form = input.closest("form");
          const seen = (el) => {
            const style = getComputedStyle(el);
            return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
          };
          return { focused: input.matches(":focus-visible"), outline: seen(form) || seen(input) };
        });
      await composerOf(tab).fill("word ".repeat(12_000));
      await composerOf(tab).press("Enter");
      await tab.getByText("Message is too long.").waitFor({ timeout: 15_000 });
      await tab.keyboard.press("Shift+Tab");
      await tab.keyboard.press("Tab");
      const refused = await eventually(outline, (state) => state.focused, { timeoutMs: 5000, what: "the keyboard focus on the field" });
      step("focus: after a refused send a keyboard focus on the field draws an outline beside the warning ring", refused.outline, "the field has focus-visible and no outline");
      await composerOf(tab).fill("");
      await tab.emulateMedia({ forcedColors: "active" });
      await composerOf(tab).blur();
      await tab.keyboard.press("Shift+Tab");
      await tab.keyboard.press("Tab");
      const forced = await eventually(outline, (state) => state.focused, { timeoutMs: 5000, what: "the keyboard focus on the field" });
      step("focus: in forced colors a keyboard focus on the field draws an outline", forced.outline, "the field has focus-visible and no outline");
    });

    // 5. The Tools count reads at 4.5:1 on hover and while open.
    await part("count", async () => {
      const tab = await open();
      await goto(tab, `/c/${await newChat()}`);
      const trigger = tab.locator("[data-tools-trigger]").first();
      await trigger.click();
      const panel = tab.locator('[data-tools-sheet="popover"]');
      await panel.waitFor();
      await panel.getByRole("switch").first().click();
      await tab.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await tab.mouse.move(1, 1);
      const count = trigger.locator(".cmp-count");
      await count.waitFor();
      const read = async () => {
        const box = await trigger.boundingBox();
        await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        const style = await trigger.evaluate((el) => {
          const get = (node) => getComputedStyle(node);
          const raised = get(el.closest("form")).backgroundColor;
          return { fill: get(el).backgroundColor, ink: get(el.querySelector(".cmp-count")).color, raised };
        });
        return style;
      };
      const style = await eventually(read, (s) => parseColor(s.fill)[3] > 0, { timeoutMs: 3000, what: "the hover fill" });
      const fill = parseColor(style.fill);
      const raised = parseColor(style.raised);
      const ratio = contrast(parseColor(style.ink), over(fill, raised));
      step(`count: the Tools count on hover reads at 4.5:1 or more (${ratio.toFixed(2)}:1)`, ratio >= 4.5, `${ratio.toFixed(2)}:1`);
    });

    // 6. A long unbroken provider error breaks inside the model panel at 320px, clear of Retry.
    await part("error", async () => {
      const tab = await open({ viewport: { width: 320, height: 812 }, hasTouch: true, isMobile: true });
      await tab.route("**/api/connections/*/models**", (route) => route.fulfill({ status: 502, json: { error: LONG_ERROR } }));
      await goto(tab, `/c/${await newChat()}`);
      await tab.locator("[data-model-chip]").first().click();
      const alert = tab.locator('[data-model-picker] [role="alert"]').first();
      await alert.waitFor({ timeout: 15_000 });
      const fit = await alert.evaluate((el) => {
        const text = el.querySelector("span").getBoundingClientRect();
        const retry = el.querySelector("button").getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return { spill: el.scrollWidth - el.clientWidth, over: text.right - retry.left, right: retry.right - box.right };
      });
      step("error: a long unbroken provider error breaks inside the row at 320px and stays clear of Retry", fit.spill <= 0.5 && fit.over <= 0.5 && fit.right <= 0.5, `spill ${fit.spill}px, over Retry ${Math.round(fit.over)}px, Retry past the row ${Math.round(fit.right)}px`);
    });

    // 7. --dock-h follows the gap under the form when only the gap changes.
    await part("gap", async () => {
      const tab = await open();
      await goto(tab, `/c/${await newChat()}`);
      const verdict = await tab.evaluate(async () => {
        const form = document.querySelector("[data-chat-composer]").closest("form");
        const pane = form.closest("[data-composer-dock]").parentElement;
        const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await frames();
        const height = form.offsetHeight;
        pane.style.setProperty("--dock-gap", "60px");
        await frames();
        await frames();
        return { want: height + 60, got: parseFloat(pane.style.getPropertyValue("--dock-h")), same: form.offsetHeight === height };
      });
      step("gap: --dock-h follows the gap under the form when the form keeps its size", verdict.same && Math.abs(verdict.got - verdict.want) <= 1, `--dock-h ${verdict.got}, want ${verdict.want}`);
    });
  } finally {
    const outcome = [];
    const attempt = async (what, run) => {
      try {
        const result = await run();
        if (result && typeof result.ok === "function" && !result.ok()) outcome.push(`${what}: ${result.status()}`);
      } catch (error) {
        outcome.push(`${what}: ${String(error.message).split("\n")[0]}`);
      }
    };
    for (const context of contexts) await attempt("close a window", () => context.close());
    await attempt("restore the preferences", () => page.request.patch(`${origin}/api/preferences`, { data: { theme: saved.theme, textSize: saved.textSize, replyFont: saved.replyFont, chatWidth: saved.chatWidth, accent: ["pear", "cobalt", "ink"].includes(saved.accent) ? saved.accent : "pear" } }));
    if (savedModel.connectionId) await attempt("restore the default model", () => page.request.put(`${origin}/api/preferences/model`, { data: { connectionId: savedModel.connectionId, model: savedModel.model, effort: savedModel.effort } }));
    for (const chat of chats) await attempt("delete a chat", () => page.request.delete(`${origin}/api/chats/${chat}`));
    if (outcome.length > 0) step("cleanup: every change the run made is undone", false, outcome.join("; "));
  }
}
