import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import {
  BASE, UI, UI_WAIT, REPLY_WAIT, need, withScope, seedLineage, panelReady, chatKit, axSession, checker, styleIn, rowStyleIn, transitionOf, sameEasing,
  color, shadow, composite, contrast, parseEasing,
} from "../artifact-kit.mjs";

// Slice 30: the artifact card, panel, sheet and library against the core prototype's parts, as
// scripts/parity/extract-prototype.mjs read them into data/prototype-core.json. Each check names the app element and the
// prototype part it follows. Lengths are compared within 0.5px, colors within 1 of 255, durations within 5ms and
// curves within 0.001. The size sweep is design-artifacts-sizes.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const { controls: C, parts: P, tokens } = FIXTURE;
const TOK = tokens.dark.pear;
// The rows of docs/slices/30.md that no prototype part has a number for: the card row, the versions row and the tab row.
const CARD_ROW = 56;
const TILE = 36;
const VERSIONS_ROW = 36;
const TAB_ROW = 44;
const LIBRARY_ROW = 56;
const SHEET_GAP = 32;
// A row rule is an inset hairline, as the prototype draws them (settings.css .set-row), so a row's height holds it.
const RULE = [{ inset: true, x: 0, y: -1, blur: 0, spread: 0, color: TOK["--line"] }];
const ACCENT = (theme) => tokens[theme].pear["--accent"];

const NEUTRAL = { x: 700, y: 450 };
// On /artifacts NEUTRAL lies over the preview frame, which reloads on a theme change. Chrome can drop the input
// acknowledgement of a mouse event that reaches the frame while it reloads, and page.mouse.move then never returns,
// so the theme checks there rest on the empty list pane under the rows.
const LIST_REST = { x: 420, y: 800 };
const LOOK_WAIT = 5_000;

export default function designArtifacts(context) {
  return withScope(context, (scope) => run(context, scope));
}

async function run({ page, origin, step, shot, signInMember }, scope) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await scope.setPrefs(BASE);
  const fixture = await seedLineage(page, origin, scope);
  const { reply, send, newChat } = fixture;
  const aside = UI.aside(page);
  const state = {};

  async function section(name, run) {
    try {
      await run();
    } catch (error) {
      const lines = error.message.split("\n");
      const waited = lines.find((line) => line.includes("waiting for"))?.trim();
      step(name, false, waited ? `${lines[0]} (${waited})` : lines[0]);
    }
  }
  const look = (locator, pseudo) => locator.first().evaluate(styleIn, pseudo ?? null, { timeout: LOOK_WAIT });
  const rowOf = (locator) => locator.first().evaluate(rowStyleIn, undefined, { timeout: LOOK_WAIT });
  // Waits until no animation with an end is running, bounded, and names what still runs on a timeout: awaiting each
  // animation's `finished` held a CI job to its 45 minute limit when one never resolved.
  const settle = () =>
    eventually(
      () =>
        page.evaluate(() =>
          document
            .getAnimations()
            .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().activeDuration !== Infinity)
            .map((a) => `${a.animationName ?? a.transitionProperty ?? "animation"} on ${a.effect?.target?.tagName?.toLowerCase() ?? "no target"}${a.effect?.pseudoElement ?? ""}`),
        ),
      (running) => running.length === 0,
      { timeoutMs: 15_000, what: "every animation with an end to finish" },
    );
  const rest = (point = NEUTRAL) => page.mouse.move(point.x, point.y);
  // A computed color the page paints with the accent, anywhere in `locator`'s subtree, at rest.
  const accentUses = (locator, accent) => locator.evaluate((root, want) => {
    const found = [];
    const close = (text) => {
      const canvas = document.createElement("canvas").getContext("2d");
      canvas.fillStyle = "#000";
      canvas.fillStyle = text;
      const [r, g, b] = canvas.fillStyle.startsWith("#") ? [1, 3, 5].map((i) => parseInt(canvas.fillStyle.slice(i, i + 2), 16)) : canvas.fillStyle.match(/[\d.]+/g).slice(0, 3).map(Number);
      return Math.abs(r - want[0]) <= 1 && Math.abs(g - want[1]) <= 1 && Math.abs(b - want[2]) <= 1;
    };
    for (const el of [root, ...root.querySelectorAll("*")]) {
      const style = getComputedStyle(el);
      for (const [name, value] of [["color", style.color], ["background", style.backgroundColor], ["border", style.borderTopColor], ["outline", style.outlineStyle === "none" ? "transparent" : style.outlineColor]]) {
        if (value && value !== "rgba(0, 0, 0, 0)" && value !== "transparent" && close(value)) found.push(`${el.tagName.toLowerCase()} ${name}`);
      }
    }
    return found;
  }, accent.slice(0, 3));
  const orbitMarks = (locator) => locator.locator('svg[viewBox="0 0 24 24"]:has(ellipse[rx="10"][ry="4"])').count();

  // ---- The card in a reply ----
  await section("card in the thread", async () => {
    const card = page.locator("[data-artifact-card]").first();
    await need(card, "artifact card");
    await rest();
    const surface = await look(card);
    const problems = checker()
      .len("height", surface.height, CARD_ROW)
      .lens("padding", surface.padding, [10, 10, 10, 12])
      .len("gap", surface.gap, 12)
      .len("radius (prototype .code)", surface.radius, P.codeSurface.radius)
      .color("background (prototype .code)", color(surface.background), P.codeSurface.background)
      .lens("border width", surface.border, [0, 0, 0, 0])
      .shadow("shadow is the 5% ring of the prototype's .code", shadow(surface.boxShadow), P.codeSurface.boxShadow);
    step("the card is the sunken surface of the prototype's code block, 56 high", problems.problems.length === 0, problems.text());

    const tile = await look(card.locator("> div").first());
    const tileProblems = checker()
      .len("width", tile.width, TILE).len("height", tile.height, TILE)
      .len("radius (--r-8)", tile.radius, TOK["--r-8"])
      .color("background (--fill-hover)", color(tile.background), TOK["--fill-hover"])
      .lens("border width", tile.border, [0, 0, 0, 0]);
    step("the tile is 36 square, radius 8, the hover fill, no border", tileProblems.problems.length === 0, tileProblems.text());

    const title = await look(card.locator("p").first());
    const kind = await look(card.locator("p").nth(1));
    const type = checker()
      .len("title size (prototype selected row)", title.fontSize, P.sbChatSelected.fontSize)
      .len("title line height", title.lineHeight, P.sbChatSelected.lineHeight)
      .equal("title weight", title.fontWeight, P.sbChatSelected.fontWeight)
      .color("title color", color(title.color), P.sbChatSelected.color)
      .len("kind size (prototype .hd-model)", kind.fontSize, P.hdModel.fontSize)
      .len("kind line height", kind.lineHeight, P.hdModel.lineHeight)
      .color("kind color", color(kind.color), P.hdModel.color);
    step("the title is 14/20 at 550 in ink and the kind line 12.5/16 in tertiary ink", type.problems.length === 0, type.text());

    const open = await look(card.getByRole("button", { name: /^Open / }));
    const edit = await look(card.getByRole("button", { name: "Edit code", exact: true }));
    const buttons = checker()
      .len("Open height (prototype .btn)", open.height, C.button.height)
      .len("Open radius", open.radius, C.button.radius)
      .lens("Open padding", open.padding, C.button.padding)
      .color("Open background", color(open.background), TOK["--fill-hover"])
      .shadow("Open ring", shadow(open.boxShadow), [{ inset: true, x: 0, y: 0, blur: 0, spread: 1, color: TOK["--line"] }])
      .len("Edit height (prototype .text-btn)", edit.height, C.textButton.height)
      .len("Edit radius", edit.radius, C.textButton.radius)
      .lens("Edit padding", edit.padding, C.textButton.padding)
      .len("Edit size", edit.fontSize, C.textButton.fontSize)
      .color("Edit color (--ink-2)", color(edit.color), TOK["--ink-2"])
      .color("Edit background", color(edit.background), [0, 0, 0, 0]);
    step("Open is the neutral button and Edit the quiet text button", buttons.problems.length === 0, buttons.text());

    const used = await accentUses(card, ACCENT("dark"));
    step("no accent color on the card at rest", used.length === 0, used.join(", "));
    step("the card holds no OrbitMark", await orbitMarks(card) === 0);
    const animations = await card.evaluate((node) => document.getAnimations().filter((a) => node.contains(a.effect?.target) && a.effect?.getComputedTiming().iterations === Infinity).length);
    step("a finished card runs no looping animation", animations === 0, `${animations} loops`);
    await shot("card");
  });

  await section("card while its reply streams", async () => {
    await newChat();
    const ax = await axSession(page);
    await fixture.composer.fill("[qa:artifact-form]");
    await fixture.composer.press("Enter");
    const card = page.locator('[data-artifact-card][data-streaming="true"]');
    await need(card, "a streaming card", REPLY_WAIT);
    // Chromium's accessibility tree, read first since a reply streams for about 3 seconds: a reader that speaks generated
    // content says a title the CSS draws twice a second time. The title's own paragraph is the one the card marks with its Open label.
    const spoken = await ax.texts("[data-artifact-card][data-streaming] p");
    const title = ((await card.getByRole("button", { name: /^Open / }).getAttribute("aria-label")) ?? "").replace(/^Open /, "").trim();
    const stillStreaming = await card.evaluate((node) => node.hasAttribute("data-streaming"));
    // One read in the page: the reply streams for about 3 seconds, and a slow runner outlives it between separate reads.
    const streaming = await card.evaluate((node) => {
      const loops = document.getAnimations().filter((a) => node.contains(a.effect?.target) && a.effect?.getComputedTiming().iterations === Infinity).map((a) => a.animationName ?? a.constructor.name);
      const light = node.querySelector("p > [aria-hidden]") ? getComputedStyle(node.querySelector("p > [aria-hidden]")) : { backgroundClip: "no copy", animationName: "no copy" };
      return {
        loops,
        backgroundClip: light.backgroundClip,
        animationName: light.animationName,
        disabled: [...node.querySelectorAll("button")].find((button) => /^Open /.test(button.getAttribute("aria-label") ?? button.textContent ?? ""))?.disabled ?? null,
        marks: node.querySelectorAll('svg[viewBox="0 0 24 24"]:has(ellipse[rx="10"][ry="4"])').length,
      };
    }, undefined, { timeout: LOOK_WAIT });
    const reads = spoken.filter((text) => text.trim() === title);
    step("the accessibility tree holds the streaming title once", stillStreaming && title !== "" && reads.length === 1, `${JSON.stringify(title)} read ${reads.length} times, streaming ${stillStreaming}`);
    await ax.close();
    step("one looping animation runs while a card streams", streaming.loops.length === 1, `${streaming.loops.length}: ${streaming.loops.join(", ")}`);
    step("the streaming title wears the shimmer", streaming.backgroundClip === "text" && streaming.animationName === "shimmer-text", `${streaming.backgroundClip} ${streaming.animationName}`);
    step("Open is disabled and no OrbitMark shows while streaming", streaming.disabled === true && streaming.marks === 0, JSON.stringify({ disabled: streaming.disabled, marks: streaming.marks }));
    await shot("card-streaming");
    await need(page.locator("[data-artifact-card]:not([data-streaming])"), "the finished card", REPLY_WAIT);
    await fixture.settled();
    const after = await page.locator("[data-artifact-card]").first().evaluate((node) => document.getAnimations().filter((a) => node.contains(a.effect?.target) && a.effect?.getComputedTiming().iterations === Infinity).length);
    step("the finished card stops the loop", after === 0, `${after} loops`);
    await page.goto(`${origin}/c/${fixture.chatId}`);
  });

  // ---- The panel beside the thread ----
  await section("panel surface and header", async () => {
    await need(UI.cards(reply).first(), "artifact card");
    await UI.cards(reply).first().click();
    await need(aside, "the artifact panel");
    await panelReady(aside);
    await need(page.locator('iframe[title="Artifact preview"]'), "preview frame");
    await rest();
    await settle();
    const surface = await look(aside);
    const asideProblems = checker()
      .color("background (--bg-page)", color(surface.background), TOK["--bg-page"])
      .lens("border width", surface.border, [0, 0, 0, 1].map((w, i) => (i === 3 ? 1 : w)))
      .color("left edge (--line)", color(surface.borderColor[3]), TOK["--line"]);
    step("the panel is the page surface with a hairline on its left", asideProblems.problems.length === 0, asideProblems.text());
    state.aside = surface;

    const heading = aside.locator("h2:not(.sr-only)");
    const header = await rowOf(heading);
    const headerProblems = checker()
      .len("height (--header-h, prototype .header)", header.height, P.header.height)
      .lens("padding (prototype .header)", header.padding, P.header.padding)
      .shadow("bottom hairline (--line)", shadow(header.boxShadow), RULE);
    step("the header is 52 high with a hairline under it", headerProblems.problems.length === 0, headerProblems.text());

    const title = await look(heading);
    const kind = await look(aside.getByText("HTML · v3", { exact: true })).catch(() => null);
    const lines = checker()
      .ok("no kind line reading HTML · v3 in the header", kind !== null)
      .len("title size (prototype .hd-title)", title.fontSize, P.hdTitle.fontSize)
      .len("title line height", title.lineHeight, P.hdTitle.lineHeight)
      .equal("title weight", title.fontWeight, P.hdTitle.fontWeight)
      .color("title color", color(title.color), P.hdTitle.color)
      .len("kind size (prototype .hd-model)", kind?.fontSize ?? 0, P.hdModel.fontSize)
      .len("kind line height", kind?.lineHeight ?? 0, P.hdModel.lineHeight)
      .color("kind color", kind ? color(kind.color) : [0, 0, 0, 0], P.hdModel.color)
      .ok("kind line sits under the title", kind !== null && kind.top >= title.bottom - 1);
    step("the header holds the title over a kind line, as the chat header holds title over model", lines.problems.length === 0, lines.text());

    const rename = await look(UI.rename(aside));
    const close = await look(UI.button(aside, "Close"));
    const icon = await look(UI.rename(aside).locator("svg"));
    const buttons = checker()
      .len("Rename width (prototype .icon-btn)", rename.width, C.iconButton.width).len("Rename height", rename.height, C.iconButton.height)
      .len("Close width", close.width, C.iconButton.width).len("Close height", close.height, C.iconButton.height)
      .len("radius", rename.radius, C.iconButton.radius)
      .len("icon size (prototype .header .ico)", icon.width, P.hdIcon.width)
      .len("gap between Rename and Close", close.left - rename.right, 2)
      .color("Rename color (--ink-2)", color(rename.color), TOK["--ink-2"])
      .ok("Rename is on the right of the title", rename.left > title.right - 1);
    step("Rename and Close are 32 square icon buttons with 18px icons, 2px apart", buttons.problems.length === 0, buttons.text());
    await shot("panel-header");
  });

  await section("versions row", async () => {
    const group = UI.versionGroup(aside);
    const row = await rowOf(group);
    const open = UI.version(aside, 3);
    const other = UI.version(aside, 1);
    const [a, b] = [await look(open), await look(other)];
    const problems = checker()
      .len("row height", row.height, VERSIONS_ROW)
      .len("item height (prototype .text-btn)", a.height, C.textButton.height)
      .len("item radius", a.radius, C.textButton.radius)
      .lens("item padding", a.padding.map((value, i) => (i % 2 === 1 ? Math.min(value, 8) : value)), [0, 8, 0, 8])
      .len("item size", a.fontSize, C.textButton.fontSize).len("item line height", a.lineHeight, C.textButton.lineHeight)
      .equal("item weight", a.fontWeight, C.textButton.fontWeight)
      .lens("open item border", a.border, [0, 0, 0, 0])
      .color("open item fill (prototype selected row)", color(a.background), P.sbIndicator.background)
      .color("open item color (--ink)", color(a.color), TOK["--ink"])
      .color("other item color (--ink-2)", color(b.color), TOK["--ink-2"])
      .color("other item fill", color(b.background), [0, 0, 0, 0])
      .lens("other item border", b.border, [0, 0, 0, 0]);
    step("versions are text buttons, the open one on the selected fill", problems.problems.length === 0, problems.text());
  });

  await section("tab row and segmented tabs", async () => {
    const list = UI.tablist(aside);
    const row = await rowOf(list);
    const control = await look(list);
    const checked = UI.tab(aside, "Preview");
    const unchecked = UI.tab(aside, "Code");
    const [on, off] = [await look(checked), await look(unchecked)];
    const problems = checker()
      .len("row height", row.height, TAB_ROW)
      .lens("row padding (6 above and below the 32 high actions)", row.padding, [6, 12, 6, 12])
      .shadow("row hairline", shadow(row.boxShadow), RULE)
      .len("control height (prototype .seg)", control.height, C.segmented.height)
      .len("control radius", control.radius, C.segmented.radius)
      .lens("control padding", control.padding, C.segmented.padding)
      .color("control track (--seg-track)", color(control.background), TOK["--seg-track"])
      .len("item height (prototype .seg button)", on.height, C.segmentedItem.height)
      .len("item radius", on.radius, C.segmentedItem.radius)
      .len("item size", on.fontSize, C.segmentedItem.fontSize).len("item line height", on.lineHeight, C.segmentedItem.lineHeight)
      .equal("item weight", on.fontWeight, C.segmentedItem.fontWeight)
      .color("checked color (--ink)", color(on.color), TOK["--ink"])
      .color("unchecked color (--ink-2)", color(off.color), TOK["--ink-2"])
      .color("checked item fill", color(on.background), [0, 0, 0, 0]);
    step("the tabs are the segmented control, 28 high, with no filled pill", problems.problems.length === 0, problems.text());

    const thumb = list.locator('[data-slot="toggle-group-thumb"]');
    const count = await thumb.count();
    step("one thumb marks the checked tab", count === 1, `${count} thumbs`);
    if (count === 1) {
      const [t, tab, mark] = [await look(thumb), await look(checked), await look(thumb, "::after")];
      const line = checker()
        .len("thumb left on the checked tab", t.left, tab.left, 1).len("thumb right", t.right, tab.right, 1)
        .len("mark height", mark.height, 2)
        .len("mark bottom flush with the tab", t.bottom, tab.bottom, 1)
        .color("mark color (--ink)", color(mark.background), TOK["--ink"])
        .duration("thumb translate", transitionOf(t, "translate")?.duration ?? -1, C.segmentedThumb.transitions.translate.duration)
        .ok("thumb curve is the selection spring", transitionOf(t, "translate") !== null && sameEasing(transitionOf(t, "translate").easing, C.segmentedThumb.transitions.translate.easing));
      step("the mark sits under the checked tab within 1px and moves on the selection spring", line.problems.length === 0, line.text());
      await unchecked.click();
      await settle();
      const [moved, next] = [await look(thumb), await look(unchecked)];
      step("clicking Code moves the mark under Code", Math.abs(moved.left - next.left) <= 1 && Math.abs(moved.right - next.right) <= 1, `thumb ${moved.left}-${moved.right}, tab ${next.left}-${next.right}`);
      await checked.click();
      await settle();
    }
    const actions = [];
    for (const name of ["Reload", "Copy", "Download"]) actions.push([name, await look(UI.button(aside, name))]);
    const icons = checker();
    for (const [name, bag] of actions) icons.len(`${name} width (prototype .icon-btn)`, bag.width, C.iconButton.width).len(`${name} height`, bag.height, C.iconButton.height).len(`${name} radius`, bag.radius, C.iconButton.radius);
    icons.len("gap between Reload and Copy", actions[1][1].left - actions[0][1].right, 2);
    icons.len("action icon size", (await look(UI.button(aside, "Reload").locator("svg"))).width, 16);
    step("Reload, Copy and Download are 32 square icon buttons, 2px apart", icons.problems.length === 0, icons.text());
    await rest();
    await shot("panel-tabs");
  });

  await section("rename keeps the header's tab order", async () => {
    await UI.rename(aside).click();
    const input = UI.titleInput(aside);
    await need(input, "the rename field");
    step("while the title is edited the header offers no Rename", await UI.rename(aside).count() === 0, `${await UI.rename(aside).count()} Rename buttons`);
    await input.press("Tab");
    const focus = await eventually(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? ""), (label) => label !== "Artifact title", { timeoutMs: UI_WAIT, what: "focus to leave the rename field" });
    const tips = await page.locator('[data-slot="tooltip-content"]').count();
    step("Tab from the rename field reaches Close, as before the restyle, and opens no tooltip", focus === "Close" && tips === 0, `focus on ${focus}, ${tips} tooltips`);
    // A key press is the input now, and the tab mark jumps for it. A click gives the pointer back.
    await UI.tab(aside, "Preview").click();
    await rest();
  });

  await section("tab views", async () => {
    const preview = page.locator('iframe[title="Artifact preview"]');
    const frame = await look(preview);
    step("the preview frame has no border", frame.border.every((width) => width === 0), JSON.stringify(frame.border));
    const body = await look(UI.tabpanel(aside, "Preview"));
    step("the preview sits on the page surface", closeEnough(color(body.background), [0, 0, 0, 0]) || closeEnough(color(body.background), TOK["--bg-page"]), body.background);

    await UI.tab(aside, "Code").click();
    const code = UI.tabpanel(aside, "Code");
    const well = await look(code);
    const pre = await look(code.locator("pre"));
    const codeProblems = checker()
      .color("well background (--bg-sunken)", color(well.background), TOK["--bg-sunken"])
      .len("code size (prototype .code pre)", pre.fontSize, P.codePre.fontSize)
      .len("code line height", pre.lineHeight, P.codePre.lineHeight)
      .ok(`code family ${pre.fontFamily.slice(0, 30)}`, pre.fontFamily.includes("Commit Mono"))
      .len("left padding", pre.padding[3], P.codePre.padding[3]).len("right padding", pre.padding[1], P.codePre.padding[1])
      .len("top padding", pre.padding[0], 12).len("bottom padding", pre.padding[2], 12);
    step("the Code tab is the prototype's code surface with 12 above and below", codeProblems.problems.length === 0, codeProblems.text());
    await shot("panel-code");

    await UI.tab(aside, "Diff").click();
    const diff = UI.tabpanel(aside, "Diff");
    await need(diff.locator('[data-diff-line="added"]').first(), "an added diff line");
    const headBox = await look(diff.locator("> div > div").first());
    step("the diff head row is 36 high", Math.abs(headBox.height - 36) <= 0.5, `height ${headBox.height}`);
    const counts = [await look(diff.getByText("+1", { exact: true }).first()), await look(diff.getByText("-1", { exact: true }).first())];
    const countProblems = checker()
      .color("+ count (--ink)", color(counts[0].color), TOK["--ink"])
      .color("- count (--status-error)", color(counts[1].color), TOK["--status-error"])
      .len("count size", counts[0].fontSize, P.hdModel.fontSize);
    step("the counts are +1 in ink and -1 in the error color at 12.5", countProblems.problems.length === 0, countProblems.text());
    const added = await look(diff.locator('[data-diff-line="added"]').first());
    const removed = await look(diff.locator('[data-diff-line="removed"]').first());
    const tint = (name, bag, status) => {
      const want = [...TOK[status].slice(0, 3), 0.12];
      return checker().color(`${name} tint (${status} at 12%)`, color(bag.background), want).len(`${name} size`, bag.fontSize, 13).len(`${name} line height`, bag.lineHeight, 20);
    };
    const tints = tint("added line", added, "--status-success");
    tint("removed line", removed, "--status-error").problems.forEach((problem) => tints.problems.push(problem));
    step("added lines carry 12% success, removed 12% error, at 13/20", tints.problems.length === 0, tints.text());
    const signs = await diff.locator('[data-diff-line="added"]').first().locator("span").nth(2).evaluate((node) => getComputedStyle(node).color);
    const gutterTinted = await diff.locator('[data-diff-line="added"]').first().locator("span").first().evaluate((node) => getComputedStyle(node).color);
    const context = diff.locator('[data-diff-line="context"]').first();
    const gutterPlain = context.locator("span").first();
    const plain = await look(gutterPlain);
    const gutters = checker()
      .color("sign on a tinted line (--ink)", color(signs), TOK["--ink"])
      .color("gutter on a tinted line (--ink-2)", color(gutterTinted), TOK["--ink-2"])
      .color("gutter on a plain line (--ink-3)", color(plain.color), TOK["--ink-3"])
      .len("gutter size", plain.fontSize, P.hdModel.fontSize);
    step("signs are ink, gutters ink-3 on plain lines and ink-2 on tinted ones", gutters.problems.length === 0, gutters.text());
    const fold = await look(diff.getByRole("button", { name: /unchanged lines?$/ }).first());
    const foldProblems = checker()
      .len("fold height", fold.height, 28).len("fold radius (--r-6)", fold.radius, TOK["--r-6"])
      .color("fold fill (--fill-hover)", color(fold.background), TOK["--fill-hover"])
      .len("fold size", fold.fontSize, P.hdModel.fontSize)
      .color("fold color (--ink-2)", color(fold.color), TOK["--ink-2"]);
    step("the fold bar is a 28 high text button on the hover fill", foldProblems.problems.length === 0, foldProblems.text());
    await shot("panel-diff");
    await UI.tab(aside, "Preview").click();
  });

  await section("Escape closes the Compare list before the panel", async () => {
    await UI.tab(aside, "Diff").click();
    const diff = UI.tabpanel(aside, "Diff");
    await need(diff.locator('[data-diff-line="added"]').first(), "an added diff line");
    const compare = diff.getByRole("combobox", { name: "Compare with", exact: true });
    await compare.click();
    const list = page.getByRole("listbox");
    await need(list, "the Compare list");
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "detached", timeout: UI_WAIT });
    const stays = await eventually(() => page.evaluate(() => new URL(location.href).searchParams.has("artifact")), Boolean, { timeoutMs: UI_WAIT, what: "the artifact in the address after Escape" });
    const focus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    step("Escape on the open Compare list closes the list only, keeps the panel and the address, and returns focus to Compare", stays && await aside.isVisible() && focus === "Compare with", `address ${stays}, focus on ${focus}`);
    await UI.tab(aside, "Preview").click();
  });

  await section("diff tints keep 4.5:1 in every theme", async () => {
    await UI.tab(aside, "Diff").click();
    const diff = UI.tabpanel(aside, "Diff");
    await need(diff.locator('[data-diff-line="added"]').first(), "an added diff line");
    const problems = [];
    for (const theme of ["dark", "dim", "light"]) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      const base = color(await diff.locator('[data-diff-line="context"]').first().evaluate((node) => {
        let up = node.parentElement;
        while (up && getComputedStyle(up).backgroundColor === "rgba(0, 0, 0, 0)") up = up.parentElement;
        return getComputedStyle(up).backgroundColor;
      }));
      for (const kind of ["added", "removed"]) {
        const line = diff.locator(`[data-diff-line="${kind}"]`).first();
        const [bag, text, gutter] = [await look(line), await look(line.locator("span").last()), await look(line.locator("span").first())];
        const under = base.slice(0, 3);
        const fill = composite(color(bag.background), under);
        for (const [what, ink] of [["text", text.color], ["gutter", gutter.color]]) {
          const ratio = contrast(composite(color(ink), fill), fill);
          if (ratio < 4.5) problems.push(`${theme} ${kind} ${what} ${ratio.toFixed(2)}:1`);
        }
      }
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    step("added and removed lines keep 4.5:1 for text and gutter in Dark, Dim and Light", problems.length === 0, problems.join("; "));
    await UI.tab(aside, "Preview").click();
  });

  await section("panel stays free of the accent and the old loader", async () => {
    await rest();
    await settle();
    const used = await accentUses(aside, ACCENT("dark"));
    step("no accent color in the panel at rest", used.length === 0, used.join(", "));
    step("the panel holds no OrbitMark", await orbitMarks(aside) === 0);
    await page.keyboard.press("Escape");
    await aside.waitFor({ state: "detached", timeout: UI_WAIT });
  });

  // ---- The stale alert ----
  await section("failed refresh alert", async () => {
    const chatId = await newChat();
    await send("[qa:artifact-html]");
    const refused = (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Refused" }) });
    const rowsUrl = `${origin}/api/chats/${chatId}/artifacts`;
    const alert = page.getByRole("alert").filter({ hasText: "Could not refresh artifacts" });
    // The route stays until the alert shows, so a refresh that starts after the editor hides still gets the refusal.
    await page.route(rowsUrl, refused);
    try {
      await chatKit(page, origin, scope).reply.getByRole("button", { name: "Edit code", exact: true }).click();
      const editor = page.getByRole("textbox", { name: "Edit html block", exact: true });
      await editor.fill((await editor.inputValue()).replace("Artifact HTML", "Artifact refreshed"));
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await editor.waitFor({ state: "hidden" });
      await need(alert, "the refresh alert");
    } finally {
      await page.unroute(rowsUrl, refused);
    }
    const box = await look(alert);
    const dot = await look(alert.locator("span").first(), "::before").catch(() => null);
    const retry = await look(alert.getByRole("button", { name: "Retry", exact: true }));
    const words = await look(alert.locator("span").filter({ hasText: "Could not refresh artifacts" }).first());
    const problems = checker()
      .len("padding top (8)", box.padding[0], 8).len("padding side (16)", box.padding[1], 16)
      .color("text color (--status-error)", color(words.color), TOK["--status-error"])
      .len("Retry height (prototype .btn)", retry.height, C.button.height)
      .ok("an error dot shows before the words", dot !== null && dot.width === 6 && dot.height === 6 && closeEnough(color(dot.background), TOK["--status-error"]));
    step("the alert is a 6px error dot, error text and a default Retry button", problems.problems.length === 0, problems.text());
    await shot("alert");
  });

  // ---- The phone sheet ----
  await section("phone sheet", async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${origin}/c/${fixture.chatId}`);
    await need(UI.cards(reply).first(), "artifact card");
    const opened = await page.evaluate(async () => {
      const card = document.querySelector('[data-artifact-card] button[aria-label^="Open "]');
      card.click();
      const seen = [];
      const deadline = performance.now() + 3000;
      while (performance.now() < deadline) {
        const content = document.querySelector('[data-slot="sheet-content"], [data-slot="dialog-content"]');
        if (content) {
          for (const animation of document.getAnimations()) {
            if (animation.effect?.target === content && animation.animationName === "enter") seen.push({ name: animation.animationName ?? "", duration: animation.effect.getTiming().duration, easing: animation.effect.getKeyframes()[0]?.easing ?? animation.effect.getTiming().easing });
          }
          if (seen.length > 0) return { slot: content.getAttribute("data-slot"), seen };
        }
        await new Promise(requestAnimationFrame);
      }
      return { slot: null, seen };
    });
    const sheet = UI.sheet(page);
    await need(sheet, "the phone panel");
    step("the phone panel is a Sheet, not a full-screen Dialog", opened.slot === "sheet-content", `slot ${opened.slot}`);
    const enter = opened.seen[0];
    step("the sheet comes in over --dur-5 on --ease-move", Boolean(enter) && Math.abs(enter.duration - TOK["--dur-5"]) <= 5 && sameEasing(parseEasing(enter.easing), TOK["--ease-move"]), JSON.stringify(opened.seen));
    await settle();
    await panelReady(sheet);
    const box = await look(sheet);
    const sheetProblems = checker()
      .len("height (100dvh - 2rem)", box.height, 812 - SHEET_GAP, 1)
      .len("top gap of scrim", box.top, SHEET_GAP, 1)
      .len("bottom edge", box.bottom, 812, 1)
      .lens("top radii (--r-16)", box.radiusTop, [TOK["--r-16"], TOK["--r-16"]])
      .ok("the sheet floats with a shadow", shadow(box.boxShadow).length > 0)
      .color("sheet surface (--bg-raised)", color(box.background), TOK["--bg-raised"]);
    step("the sheet leaves 32px of scrim, has 16px top corners and the float shadow", sheetProblems.problems.length === 0, sheetProblems.text());
    const header = await rowOf(sheet.locator("h2:not(.sr-only)"));
    const icon = await look(UI.rename(sheet));
    const phone = checker()
      .len("header height (prototype phone .header)", header.height, P.headerPhone.height)
      .len("icon button size (prototype .hd-phone)", icon.width, P.hdPhoneButton.width).len("icon button height", icon.height, P.hdPhoneButton.height);
    step("the phone header is 48 high with 40px icon buttons", phone.problems.length === 0, phone.text());
    await shot("sheet");
    // Escape with the Compare list open closes the list and leaves the sheet and its address alone.
    await UI.tab(sheet, "Diff").click();
    await need(sheet.locator('[data-diff-line="added"]').first(), "an added diff line in the sheet");
    await sheet.getByRole("combobox", { name: "Compare with", exact: true }).click();
    const compareList = page.getByRole("listbox");
    await need(compareList, "the Compare list in the sheet");
    await page.keyboard.press("Escape");
    await compareList.waitFor({ state: "detached", timeout: UI_WAIT });
    const sheetStays = await eventually(() => page.evaluate(() => new URL(location.href).searchParams.has("artifact")), Boolean, { timeoutMs: UI_WAIT, what: "the artifact in the address after Escape on the phone" });
    step("Escape on the open Compare list closes the list only and keeps the sheet and its address", sheetStays && await sheet.isVisible(), `address ${sheetStays}`);
    await UI.tab(sheet, "Preview").click();
    const out = page.evaluate(async () => {
      const content = document.querySelector('[data-slot="sheet-content"], [data-slot="dialog-content"]');
      const found = [];
      const deadline = performance.now() + 3000;
      while (found.length === 0 && performance.now() < deadline) {
        for (const animation of document.getAnimations()) {
          if (animation.effect?.target === content && animation.animationName === "exit") found.push({ duration: animation.effect.getTiming().duration, easing: animation.effect.getKeyframes()[0]?.easing ?? animation.effect.getTiming().easing });
        }
        if (found.length === 0) await new Promise(requestAnimationFrame);
      }
      return found;
    });
    await UI.button(sheet, "Close").click();
    const leaving = await out;
    step("the sheet goes out over --dur-4", leaving.length > 0 && leaving.some((animation) => Math.abs(animation.duration - TOK["--dur-4"]) <= 5), JSON.stringify(leaving));
    await sheet.waitFor({ state: "detached", timeout: UI_WAIT });
    // A tap on the scrim above the sheet closes it.
    await UI.cards(reply).first().click();
    await need(sheet, "the phone panel again");
    await settle();
    await page.mouse.click(187, 16);
    await sheet.waitFor({ state: "detached", timeout: UI_WAIT });
    step("a tap on the scrim above the sheet closes it", true);
  });

  // ---- The library ----
  await section("library on desktop", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/artifacts?id=${encodeURIComponent(fixture.openId)}`);
    const main = page.getByRole("main");
    await need(main.getByRole("heading", { name: "Artifacts", exact: true }), "the Artifacts title");
    await need(page.locator('iframe[title="Artifact preview"]'), "preview in the right pane");
    await need(UI.rows(main).nth(1), "a second row");
    await rest();
    await settle();
    const title = await look(main.getByRole("heading", { name: "Artifacts", exact: true }));
    const search = await look(UI.search(main));
    const kindGroup = await look(main.getByRole("radiogroup", { name: "Kind", exact: true }));
    const head = checker()
      .len("title size (prototype .page-title)", title.fontSize, P.pageTitle.fontSize).len("title line height", title.lineHeight, P.pageTitle.lineHeight)
      .equal("title weight", title.fontWeight, P.pageTitle.fontWeight)
      .color("title color", color(title.color), P.pageTitle.color)
      .len("search height (prototype .sel)", search.height, C.select.height)
      .len("filter height (prototype .seg)", kindGroup.height, C.segmented.height);
    step("the library title, search and filter follow the settings page", head.problems.length === 0, head.text());

    const open = main.locator('[data-artifact-row][aria-current="true"]');
    const other = main.locator('[data-artifact-row]:not([aria-current="true"])').first();
    const [openBox, otherBox] = [await look(open), await look(other)];
    const rows = checker()
      .len("row height", otherBox.height, LIBRARY_ROW)
      .len("row radius (prototype .sb-row)", otherBox.radius, P.sbChatSelected.radius)
      .lens("row padding", otherBox.padding.map((value, i) => (i % 2 === 1 ? value : 0)), [0, 8, 0, 8])
      .len("row gap", otherBox.gap, 12)
      .color("open row fill (--fill-selected)", color(openBox.background), P.sbIndicator.background)
      .color("other row fill", color(otherBox.background), [0, 0, 0, 0])
      .color("other row color (--ink-2)", color(otherBox.color), TOK["--ink-2"]);
    step("rows are 56 high with radius 8, the open one on the selected fill", rows.problems.length === 0, rows.text());
    const marks = await look(open, "::before");
    step("the open row has no accent rule", marks.content === "none" || marks.content === "normal" || marks.content === '""' && marks.width === 0, `before content ${marks.content} width ${marks.width}`);
    // The title span itself: its wrapper inherits a weight and would pass whatever the title has.
    const [openTitle, otherTitle] = [await look(open.locator("span.truncate").first()), await look(other.locator("span.truncate").first())];
    const weights = checker()
      .equal("open title weight (prototype selected row)", openTitle.fontWeight, P.sbChatSelected.fontWeight)
      .equal("other title weight", otherTitle.fontWeight, 450)
      .len("title size", openTitle.fontSize, P.sbChatSelected.fontSize);
    step("the open row title is 550 and the others 450", weights.problems.length === 0, weights.text());
    const tile = await look(other.locator("span[aria-hidden]").first());
    const tileProblems = checker().len("tile size", tile.width, 32).len("tile radius", tile.radius, TOK["--r-8"]).color("tile fill", color(tile.background), TOK["--fill-hover"]).lens("tile border", tile.border, [0, 0, 0, 0]);
    step("the row tile is 32 square on the hover fill with no border", tileProblems.problems.length === 0, tileProblems.text());
    const hoverTransition = transitionOf(otherBox, "background-color");
    step("a row changes color over --dur-1", Boolean(hoverTransition) && Math.abs(hoverTransition.duration - TOK["--dur-1"]) <= 5, JSON.stringify(hoverTransition));
    await other.hover();
    await settle();
    const hovered = await look(other);
    step("hover gives a row the hover fill and ink", closeEnough(color(hovered.background), TOK["--fill-hover"]) && closeEnough(color(hovered.color), TOK["--ink"]), `${hovered.background} ${hovered.color}`);
    await rest();
    const pane = await look(open.locator("xpath=ancestor::div[contains(@class,'border-r') or contains(@class,'w-80')][1]"));
    const edge = checker().len("left pane width (20rem)", pane.width, 320).lens("left pane border", pane.border, [0, 1, 0, 0]);
    step("the left pane is 20rem with a hairline on its right", edge.problems.length === 0, edge.text());
    const used = await accentUses(main, ACCENT("dark"));
    step("no accent color in the library at rest", used.length === 0, used.join(", "));
    step("the library holds no OrbitMark", await orbitMarks(main) === 0);
    await shot("library");

    const searchbox = UI.search(main);
    await searchbox.fill("zzqxnomatch");
    await need(main.getByText("No matching artifacts", { exact: true }), "No matching artifacts");
    const line = await look(main.getByText("No matching artifacts", { exact: true }));
    const quiet = checker().len("size", line.fontSize, 14).len("line height", line.lineHeight, 20).color("color (--ink-2)", color(line.color), TOK["--ink-2"]);
    step("No matching artifacts is a quiet 14/20 line", quiet.problems.length === 0, quiet.text());
    await searchbox.fill("");
  });

  await section("library dates keep 4.5:1 in every theme", async () => {
    const main = page.getByRole("main");
    const open = main.locator('[data-artifact-row][aria-current="true"]');
    const other = main.locator("[data-artifact-row]:not([aria-current=\"true\"])").first();
    await need(other, "a row that is not open");
    // The date is the span after the title in the row's first line.
    const dateOf = (row) => row.locator("span.truncate").first().locator("xpath=following-sibling::span[1]");
    const underRest = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName.toLowerCase(), LIST_REST);
    if (underRest === "iframe") throw new Error(`the list rest point ${LIST_REST.x},${LIST_REST.y} lies over the preview frame`);
    const problems = [];
    try {
      for (const theme of ["dark", "dim", "light"]) {
        await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
        for (const [state, row] of [["resting", other], ["hovered", other], ["selected", open]]) {
          if (state === "hovered") await row.hover();
          else await rest(LIST_REST);
          await settle();
          const [bag, date] = [await look(row), await look(dateOf(row))];
          const page_ = color(await row.evaluate((node) => {
            let up = node.parentElement;
            while (up && getComputedStyle(up).backgroundColor === "rgba(0, 0, 0, 0)") up = up.parentElement;
            return getComputedStyle(up).backgroundColor;
          }));
          const fill = composite(color(bag.background), page_.slice(0, 3));
          const ratio = contrast(composite(color(date.color), fill), fill);
          if (!(ratio >= 4.5)) problems.push(`${theme} ${state} ${ratio.toFixed(2)}:1`);
        }
      }
    } finally {
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      await rest(LIST_REST);
    }
    step("the date on a resting, hovered and selected row keeps 4.5:1 in Dark, Dim and Light", problems.length === 0, problems.join("; "));
  });

  await section("library failure, loading and empty states", async () => {
    const failing = (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Refused" }) });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/artifacts?id=${encodeURIComponent(fixture.openId)}`);
    const main = page.getByRole("main");
    const search = UI.search(main);
    await need(search, "the search field");
    await page.route(`${origin}/api/artifacts?*`, failing);
    try {
      await search.fill("Ledger");
      const alert = main.getByRole("alert").filter({ hasText: "Could not load artifacts" });
      await need(alert, "the load failure");
      const words = await look(alert.locator("span").filter({ hasText: "Could not load artifacts" }).first());
      const retry = await look(alert.getByRole("button", { name: "Retry", exact: true }));
      const dot = await look(alert.locator("span").first(), "::before");
      const problems = checker()
        .color("text color (--status-error)", color(words.color), TOK["--status-error"])
        .len("Retry height (prototype .btn)", retry.height, C.button.height)
        .ok("an error dot of 6px shows before the words", dot.width === 6 && dot.height === 6 && closeEnough(color(dot.background), TOK["--status-error"]));
      step("a failed load is a 6px error dot, error text and a default Retry button", problems.problems.length === 0, problems.text());
      await shot("library-failed");
    } finally {
      await page.unroute(`${origin}/api/artifacts?*`, failing);
    }

    const member = await signInMember();
    const fresh = await member.newPage();
    try {
      await fresh.setViewportSize({ width: 1440, height: 900 });
      await fresh.goto(`${origin}/artifacts`);
      const heading = fresh.getByRole("heading", { name: "Artifacts", exact: true });
      await need(heading, "the Artifacts title on an empty account");
      const empty = fresh.getByText("No artifacts", { exact: true });
      await need(empty, "No artifacts");
      const [titleBox, lineBox] = [await heading.evaluate(styleIn), await empty.evaluate(styleIn)];
      const quiet = checker()
        .len("size", lineBox.fontSize, 14).len("line height", lineBox.lineHeight, 20)
        .color("color (--ink-2)", color(lineBox.color), TOK["--ink-2"])
        .len("12px under the title", lineBox.top - titleBox.bottom, 12, 1)
        .len("aligned with the title", lineBox.left, titleBox.left, 1)
        .ok("no figure", await fresh.getByRole("main").locator("svg").count() === 0);
      step("an empty library shows the title and one quiet line under it, no figure", quiet.problems.length === 0, quiet.text());
      await shot("library-empty", fresh);
    } finally {
      await fresh.close();
    }
  });
}

function closeEnough(a, b) {
  return a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
}
