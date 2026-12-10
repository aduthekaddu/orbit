import { eventually } from "../../../../src/lib/eventually.mjs";

// The prototype's curves (proto/core/tokens.css): ease-out, ease-out-strong, ease-move, ease-standard and ease-pop,
// plus the selection indicator's spring. Loops are loaders and run on their own linear timing.
const CURVES = new Set(["cubic-bezier(0.2, 0.8, 0.2, 1)", "cubic-bezier(0.16, 1, 0.3, 1)", "cubic-bezier(0.4, 0, 0.2, 1)", "cubic-bezier(0.2, 0, 0, 1)", "cubic-bezier(0.34, 1.3, 0.64, 1)"]);
const SNAP = /^linear\(/;
const LOADERS = new Set(["orbit-x", "orbit-y", "orbit-z", "shimmer", "shimmer-text"]);

function installProbe() {
  const list = (value) => value.split(/,\s*(?![^(]*\))/);
  const ms = (value) => (value.endsWith("ms") ? parseFloat(value) : parseFloat(value) * 1000);
  const labelledBy = (el) => document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent ?? "";
  const label = (el) => {
    if (!el) return "none";
    const slot = el.getAttribute("data-slot");
    const role = el.getAttribute("role");
    const name = el.getAttribute("aria-label") ?? labelledBy(el);
    return `${el.tagName.toLowerCase()}${slot ? `[${slot}]` : ""}${role ? `[role=${role}]` : ""}${name ? `[${name}]` : ""}`;
  };
  const state = { on: false, run: 0, frame: 0, lastActive: 0, startedAt: 0, seen: new WeakSet(), records: [], expect: [] };
  // Whether a record moves or scales its target: a transform transition, or tw-animate's enter or exit with any travel,
  // scale or turn left in its variables.
  const moves = (record, target) => {
    if (record.kind === "transition") return ["transform", "translate", "scale", "rotate"].includes(record.name);
    // A keyframe animation of its own (a message landing) moves when any keyframe holds a transform other than the identity.
    if (record.name !== "enter" && record.name !== "exit") return Boolean(record.keyframeMoves);
    if (!target) return false;
    const style = getComputedStyle(target);
    const read = (part) => style.getPropertyValue(`--tw-${record.name}-${part}`).trim();
    const is = (value, rest) => value === "" || parseFloat(value) === rest;
    return !(is(read("translate-x"), 0) && is(read("translate-y"), 0) && is(read("scale"), 1) && is(read("rotate"), 0));
  };
  const push = (record, target) => {
    const expected = state.expect.flatMap((e, i) =>
      (e.name === record.name || (e.name === "transition" && record.kind === "transition")) && target?.matches(e.selector) && (!e.labelled || labelledBy(target) === e.labelled) ? [i] : [],
    );
    state.records.push({ ...record, on: label(target), expected, moves: moves(record, target) });
  };
  const add = (animation) => {
    state.seen.add(animation);
    const effect = animation.effect;
    const timing = effect.getComputedTiming();
    const transition = animation instanceof CSSTransition;
    const easings = transition ? [effect.getTiming().easing] : effect.getKeyframes().map((k) => k.easing);
    const name = transition ? animation.transitionProperty : (animation.animationName ?? (animation.id || "script"));
    const identity = /^(none|matrix\(1, 0, 0, 1, 0, 0\)|(translate|scale)(3d|[XYZ])?\((0(px)?|1)(, ?(0(px)?|1))*\))$/;
    const keyframeMoves = !transition && effect.getKeyframes().some((keyframe) => ["transform", "translate", "scale", "rotate"].some((property) => keyframe[property] && !identity.test(String(keyframe[property]))));
    push({ kind: transition ? "transition" : "animation", name, duration: timing.duration, active: timing.activeDuration, easing: [...new Set(easings)].join(" | "), keyframeMoves }, effect.target);
  };
  const started = (event) => {
    if (!state.on) return;
    const transition = event.type === "transitionrun";
    const name = transition ? event.propertyName : event.animationName;
    const target = event.target;
    const same = target.getAnimations({ subtree: true }).filter((a) => a.effect?.target === target && (transition ? a.transitionProperty : a.animationName) === name);
    if (same.length) {
      for (const animation of same) if (!state.seen.has(animation)) add(animation);
      return;
    }
    const style = getComputedStyle(target, event.pseudoElement || undefined);
    const names = list(transition ? style.transitionProperty : style.animationName);
    const index = Math.max(0, names.findLastIndex((n) => n === name || (transition && n === "all")));
    const at = (value) => list(value)[index % list(value).length];
    const duration = ms(at(transition ? style.transitionDuration : style.animationDuration));
    const count = transition ? 1 : at(style.animationIterationCount) === "infinite" ? Infinity : Number(at(style.animationIterationCount));
    push({ kind: transition ? "transition" : "animation", name, duration, active: duration * count, easing: at(transition ? style.transitionTimingFunction : style.animationTimingFunction) }, target);
  };
  document.addEventListener("animationstart", started, true);
  document.addEventListener("transitionrun", started, true);
  const tick = (run) => () => {
    if (run !== state.run) return;
    state.frame += 1;
    for (const animation of document.getAnimations()) {
      if (!state.seen.has(animation) && (animation.playState !== "finished" || animation.startTime >= state.startedAt)) add(animation);
      if (animation.playState === "running" && animation.effect?.getComputedTiming().activeDuration !== Infinity) state.lastActive = state.frame;
    }
    requestAnimationFrame(tick(run));
  };
  window.__motion = {
    start(expect) {
      Object.assign(state, { on: true, run: state.run + 1, frame: 0, lastActive: 0, startedAt: document.timeline.currentTime, seen: new WeakSet(), records: [], expect });
      requestAnimationFrame(tick(state.run));
    },
    settled() {
      state.lastActive = state.frame;
    },
    quiet: () => ({ frames: state.frame - state.lastActive, missing: state.expect.filter((_, i) => !state.records.some((r) => r.expected.includes(i))).map((e) => e.what) }),
    stop() {
      Object.assign(state, { on: false, run: state.run + 1 });
      return state.records;
    },
  };
}

const describe = (records) => [...new Set(records.map((r) => `${r.name} ${Math.round(r.duration * 100) / 100}ms ${r.easing} on ${r.on}`))].join("; ");
const overlay = (name) => ({ what: `overlay ${name}`, name, selector: "[data-slot=dialog-overlay]" });
const slot = (what, slotName, name) => ({ what: `${what} ${name}`, name, selector: `[data-slot=${slotName}]` });
const hovered = (what) => ({ what: `${what} transition`, name: "transition", selector: "[data-motion-target]" });
const exits = (expect) => expect.map((e) => ({ ...e, name: "exit", what: e.what.replace("enter", "exit") }));

export default async function motion({ page, origin, useProvider, step, shot }) {
  await useProvider();
  const other = (await (await page.request.post(`${origin}/api/chats`)).json()).id;
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  const chatUrl = `${origin}/c/${id}`;
  await page.goto(chatUrl);
  const composer = page.getByRole("textbox");
  await composer.fill("[qa:artifact-form] motion");
  await composer.press("Enter");
  await page.getByRole("button", { name: "Regenerate" }).waitFor({ timeout: 30_000 });

  const browser = page.context().browser();
  const storageState = await page.context().storageState();
  const views = [
    { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false, reduced: false },
    { name: "phone", viewport: { width: 390, height: 844 }, touch: true, reduced: false },
    { name: "desktop reduced", viewport: { width: 1280, height: 800 }, touch: false, reduced: true },
    { name: "phone reduced", viewport: { width: 390, height: 844 }, touch: true, reduced: true },
  ];

  for (const view of views) {
    const context = await browser.newContext({
      viewport: view.viewport,
      isMobile: view.touch,
      hasTouch: view.touch,
      reducedMotion: view.reduced ? "reduce" : "no-preference",
      storageState,
    });
    const tab = await context.newPage();
    await tab.addInitScript(installProbe);
    await tab.goto(chatUrl);
    await tab.getByRole("button", { name: "Regenerate" }).waitFor({ timeout: 30_000 });
    const press = (locator) => (view.touch ? locator.tap() : locator.click());
    const visible = (locator) => () => locator.waitFor({ state: "visible", timeout: 5_000 });
    const hidden = (locator) => () => locator.waitFor({ state: "hidden", timeout: 5_000 });
    const escape = () => tab.keyboard.press("Escape");
    const hover = async (locator) => {
      await locator.evaluate((el) => el.setAttribute("data-motion-target", ""));
      await locator.hover();
    };

    const measure = async (label, expect, act, until = async () => {}) => {
      await tab.evaluate((e) => window.__motion.start(e), expect);
      await act();
      await until();
      await tab.evaluate(() => window.__motion.settled());
      await eventually(() => tab.evaluate(() => window.__motion.quiet()), (q) => q.frames >= 5 && q.missing.length === 0, {
        timeoutMs: 5_000,
        what: `${label}: ${expect.map((e) => e.what).join(", ")}, then 5 frames with no finite animation`,
      }).catch(() => {});
      const { missing } = await tab.evaluate(() => window.__motion.quiet());
      const records = await tab.evaluate(() => window.__motion.stop());
      await tab.evaluate(() => document.querySelectorAll("[data-motion-target]").forEach((el) => el.removeAttribute("data-motion-target")));
      console.log(`${view.name} ${label}: ${describe(records) || "none"}`);
      const seen = `${expect.map((e) => e.what).join(" + ")} seen`;
      if (view.reduced) {
        const loops = records.filter((r) => r.active === Infinity);
        const moving = records.filter((r) => r.moves);
        step(`${view.name} ${label}: ${seen}, nothing travels, scales or loops`, missing.length === 0 && loops.length === 0 && moving.length === 0, missing.length ? `missing ${missing.join(", ")}` : `loops: ${describe(loops) || "none"}; moving: ${describe(moving) || "none"}`);
      } else {
        const off = records.filter((r) => !LOADERS.has(r.name) && !CURVES.has(r.easing) && !SNAP.test(r.easing));
        step(`${view.name} ${label}: ${seen}, all ${records.length} on the prototype's curves`, missing.length === 0 && off.length === 0, missing.length ? `missing ${missing.join(", ")}` : `off curve: ${describe(off)}`);
      }
    };

    const dialog = tab.getByRole("dialog");
    const panel = view.touch ? "sheet-content" : "dialog-content";
    await measure("Share dialog opens", [overlay("enter"), slot("dialog", panel, "enter")], () => press(tab.getByRole("button", { name: "Share", exact: true })), visible(dialog));
    await shot(`share-${view.name.replace(" ", "-")}`, tab);
    await measure("Share dialog closes", [overlay("exit"), slot("dialog", panel, "exit")], escape, hidden(dialog));
    const picker = view.touch ? [overlay("enter"), slot("sheet", "sheet-content", "enter")] : [slot("popover", "popover-content", "enter")];
    await measure("model picker opens", picker, () => press(tab.getByRole("button", { name: "mock-genui" })), visible(dialog));
    await measure("model picker closes", exits(picker), escape, hidden(dialog));

    const drawer = tab.getByRole("dialog", { name: "Chats" });
    const drawerMotion = (name) => [overlay(name), { what: `drawer ${name}`, name, selector: "[role=dialog]", labelled: "Chats" }];
    if (view.touch) await measure("drawer opens", drawerMotion("enter"), () => press(tab.getByRole("button", { name: "Open sidebar" })), visible(drawer));
    const menu = tab.getByRole("menu");
    const actions = view.touch ? [overlay("enter"), slot("sheet", "sheet-content", "enter")] : [slot("menu", "dropdown-menu-content", "enter")];
    await measure("chat actions open", actions, () => press(tab.getByRole("button", { name: /^Actions for / }).first()), visible(menu));
    await measure("chat actions close", exits(actions), escape, hidden(menu));

    if (view.touch) {
      await measure("drawer closes", drawerMotion("exit"), escape, hidden(drawer));
      await measure("artifact panel opens", [overlay("enter"), slot("panel", "dialog-content", "enter")], () => press(tab.getByRole("button", { name: /^Open / }).last()), visible(dialog));
    } else {
      const search = tab.getByRole("button", { name: /^Search/ });
      await measure("Search dialog opens", [overlay("enter"), slot("dialog", "dialog-content", "enter")], () => press(search), visible(dialog));
      await measure("Search dialog closes", exits([overlay("enter"), slot("dialog", "dialog-content", "enter")]), escape, hidden(dialog));
      await measure("header button hover", [hovered("Share button")], () => hover(tab.getByRole("button", { name: "Share", exact: true })));
      await measure("Search button hover", [hovered("Search button")], () => hover(search));
      await measure("sidebar link hover", [hovered("Tools link")], () => hover(tab.getByRole("link", { name: "Tools", exact: true })));
      // The row's link holds its fill and its text color (slice 26), so the hover's transitions run there.
      await measure("sidebar row hover", [hovered("inactive chat row")], () => hover(tab.locator(`[data-chat-row="${other}"] [data-chat-link]`)));
    }

    if (view.reduced) {
      // A sent message lands on message-land, and a running label wears shimmer-text; reduced motion keeps the 80 ms fade
      // of the first and the solid ink of the second.
      await tab.goto(`${origin}/c/${other}`);
      const composer = tab.getByRole("textbox");
      await composer.waitFor({ timeout: 15_000 });
      await measure(
        "a sent message appears",
        [{ what: "message landing", name: "message-land", selector: ".message-land" }],
        async () => {
          await composer.fill("[qa:plain] landing");
          await composer.press("Enter");
        },
        () => tab.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 30_000 }).catch(() => {}),
      );
      const painted = await tab.evaluate(() => {
        const label = document.createElement("span");
        label.className = "shimmer-text";
        label.textContent = "Thinking";
        document.body.append(label);
        const style = getComputedStyle(label);
        const read = { color: style.color, fill: style.webkitTextFillColor, image: style.backgroundImage, clip: style.webkitBackgroundClip };
        label.remove();
        return read;
      });
      const alpha = (color) => {
        const slash = /\/\s*([\d.]+)\s*\)$/.exec(color);
        if (slash) return Number(slash[1]);
        const four = /^rgba?\(([^)]*)\)$/.exec(color)?.[1].split(",");
        return four && four.length === 4 ? Number(four[3]) : 1;
      };
      const solid = alpha(painted.color) >= 0.99 && alpha(painted.fill) >= 0.99 && !(painted.clip === "text" && painted.image !== "none");
      step(`${view.name}: the running label's text is painted in solid ink`, solid, JSON.stringify(painted));
    }
    await context.close();
  }
}
