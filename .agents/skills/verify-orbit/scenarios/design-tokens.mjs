import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { ms, parseColor, parseEasing, parseShadow } from "../../../../scripts/parity/color.mjs";

// Slice 24a: the app's tokens, type, column and focus outline against the numbers scripts/parity/extract-prototype.mjs
// read from the core prototype (data/prototype-core.json), and the theme cascade on real consumers: the scheme each
// theme paints with, open portals, native controls, System under an OS change, the wide column and Dim. Every value is
// normalized before the comparison, and a color probe sits in a container colored rgb(255 0 255), so a token that does
// not resolve fails instead of matching by accident.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const THEMES = ["dark", "dim", "light"];
const ACCENTS = ["pear", "cobalt", "ink"];
const NAMES = { dark: "Dark", dim: "Dim", light: "Light", pear: "Pear", cobalt: "Cobalt", ink: "Ink" };
const RENAMED = { "--spring-snap": "--ease-snap" };
// Spacing equals Tailwind's scale, --hit sits under the 44px touch rule, and type is checked on real text below.
const NOT_PORTED = /^--(s-\d+|hit|t-|lh-|w-|track-)/;
const SENTINEL = [255, 0, 255, 1];
const OLD_CURVE = "cubic-bezier(0.2, 0.7, 0.2, 1)";
const LAST_WORDS = "only a guess about the future";

const kindOf = (name, value) => {
  if (Array.isArray(value)) return typeof value[0] === "number" ? "color" : "shadow";
  if (value && typeof value === "object") return "easing";
  if (/^--(dur-|delay-|warm-|hold-|stagger)/.test(name)) return "time";
  if (name === "--press-scale") return "number";
  return "length";
};

// Runs in the page: each token through a probe, as the computed text of the property that resolves it.
function probeTokens(specs) {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;visibility:hidden;color:rgb(255 0 255)";
  document.body.append(host);
  const property = { color: "color", shadow: "box-shadow", easing: "transition-timing-function", time: "transition-duration", number: "scale", length: "width" };
  const out = {};
  for (const { name, kind } of specs) {
    const probe = document.createElement("div");
    probe.style.setProperty(property[kind], `var(${name})`);
    host.append(probe);
    out[name] = getComputedStyle(probe).getPropertyValue(property[kind]);
  }
  host.remove();
  return out;
}

const closeColor = (a, b) => a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
const sameShadow = (a, b) =>
  a.length === b.length && a.every((layer, i) => layer.inset === b[i].inset && ["x", "y", "blur", "spread"].every((key) => Math.abs(layer[key] - b[i][key]) < 0.01) && closeColor(layer.color, b[i].color));

function compareTokens(expected, raw) {
  const problems = [];
  for (const [name, want] of Object.entries(expected)) {
    if (NOT_PORTED.test(name)) continue;
    const app = RENAMED[name] ?? name;
    const kind = kindOf(name, want);
    const text = raw[app];
    try {
      if (kind === "color") {
        const got = parseColor(text);
        if (got.every((value, i) => value === SENTINEL[i])) problems.push(`${app} does not resolve`);
        else if (!closeColor(got, want)) problems.push(`${app} ${got.join(",")} against ${want.join(",")}`);
      } else if (kind === "shadow") {
        // Slice 24b draws the segmented thumb's edge as its own border (--seg-thumb-edge), so the prototype's 0.5px ring layer
        // would double it and is left out of this one token.
        const layers = name === "--seg-thumb-shadow" ? want.filter((layer) => !(!layer.inset && layer.x === 0 && layer.y === 0 && layer.blur === 0 && layer.spread === 0.5)) : want;
        if (!sameShadow(parseShadow(text), layers)) problems.push(`${app} ${text} against ${JSON.stringify(want)}`);
      } else if (kind === "easing") {
        const got = parseEasing(text);
        if (got.kind !== want.kind || got.points.length !== want.points.length || got.points.some((point, i) => Math.abs(point - want.points[i]) > 0.001)) problems.push(`${app} ${text}`);
      } else {
        const got = kind === "time" ? ms(text) : parseFloat(text);
        if (!(Math.abs(got - want) < 0.01)) problems.push(`${app} ${text || "unset"} against ${want}`);
      }
    } catch (error) {
      problems.push(`${app} "${text}": ${error.message}`);
    }
  }
  return problems;
}

// Runs in the page: the body's type and paint, and the first family of each next/font variable with its load state.
function readBody() {
  const first = (family) => family.split(",")[0].trim().replace(/^["']|["']$/g, "");
  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const loaded = (family) => [...document.fonts].some((face) => first(face.family) === family && face.status === "loaded");
  const faces = Object.fromEntries(["--font-schibsted", "--font-commit-mono", "--font-newsreader"].map((name) => [name, first(root.getPropertyValue(name))]));
  return {
    family: first(body.fontFamily),
    loaded: loaded(first(body.fontFamily)),
    faces,
    size: parseFloat(body.fontSize),
    lineHeight: parseFloat(body.lineHeight),
    weight: Number(body.fontWeight),
    color: body.color,
    background: body.backgroundColor,
    scheme: root.colorScheme,
    smoothing: body.webkitFontSmoothing,
  };
}

function shadowProbe() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;box-shadow:var(--shadow-float)";
  document.body.append(probe);
  const shadow = getComputedStyle(probe).boxShadow;
  probe.remove();
  return shadow;
}

export default async function designTokens({ page, origin, step, shot }) {
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  await page.setViewportSize({ width: 1440, height: 900 });

  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  const chatUrl = `${origin}/c/${id}`;
  const send = async (text) => {
    const before = await page.locator('[data-message-role="assistant"]').count();
    const composer = page.getByPlaceholder("Ask anything");
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
    await composer.fill(text);
    await composer.press("Enter");
    await page.waitForFunction((count) => document.querySelectorAll('[data-message-role="assistant"]').length > count, before, { timeout: 30_000 });
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
  };
  try {
    await page.goto(chatUrl);
    await send("[qa:markdown] Write a deploy guide for Orbit.");
    await send("[qa:remember] I keep the design tokens fixture in mind");
    await send("[qa:artifact-form-now] build a signup form");

    // 1. Body type and paint, then every token, for each theme and accent.
    for (const theme of THEMES) {
      for (const accent of ACCENTS) {
        await prefs({ theme, accent, textSize: "md", chatWidth: "normal", replyFont: "sans" });
        await page.goto(`${origin}/settings`);
        await page.evaluate(() => document.fonts.ready);
        const label = `${NAMES[theme]}/${NAMES[accent]}`;
        if (accent === "pear") {
          const body = await page.evaluate(readBody);
          const want = FIXTURE.body[theme];
          const background = parseColor(body.background);
          const problems = [
            ...(closeColor(background, want.background) ? [] : [`body background ${body.background}, prototype rgb(${want.background.slice(0, 3).join(", ")})`]),
            ...(closeColor(parseColor(body.color), want.color) ? [] : [`body color ${body.color}, prototype rgb(${want.color.slice(0, 3).join(", ")})`]),
            ...(body.size === want.size && body.lineHeight === want.lineHeight && body.weight === want.weight ? [] : [`body ${body.size}/${body.lineHeight} weight ${body.weight}, prototype ${want.size}/${want.lineHeight} weight ${want.weight}`]),
            ...(body.family === body.faces["--font-schibsted"] && body.loaded ? [] : [`font ${body.family} (loaded ${body.loaded}), Schibsted is ${body.faces["--font-schibsted"] || "not defined"}`]),
          ];
          step(`${label}: body type and paint match the prototype`, problems.length === 0, problems.join("; "));
        }
        const raw = await page.evaluate(probeTokens, Object.entries(FIXTURE.tokens[theme][accent]).filter(([name]) => !NOT_PORTED.test(name)).map(([name, value]) => ({ name: RENAMED[name] ?? name, kind: kindOf(name, value) })));
        const problems = compareTokens(FIXTURE.tokens[theme][accent], raw);
        step(`${label}: every token resolves to the prototype's value`, problems.length === 0, `${problems.length} off: ${problems.slice(0, 8).join("; ")}`);

        // A segmented item has its own focus rule (offset 0, on the track's edge), so the first plain button stands for "a button".
        await page.locator('main button:not([data-slot="toggle-group-item"])').first().focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        const ring = await page.evaluate(() => {
          const style = getComputedStyle(document.activeElement);
          return { on: document.activeElement.textContent.trim().slice(0, 30), style: style.outlineStyle, width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset), color: style.outlineColor };
        });
        const wantRing = FIXTURE.focusRing[theme][accent];
        const ringColor = parseColor(ring.color);
        step(
          `${label}: the focused button shows the prototype's outline`,
          ring.style === wantRing.style && ring.width === wantRing.width && ring.offset === wantRing.offset && closeColor(ringColor, wantRing.color),
          `${ring.on}: ${ring.style} ${ring.width}px offset ${ring.offset}px ${ring.color}; prototype ${wantRing.style} ${wantRing.width}px offset ${wantRing.offset}px rgb(${wantRing.color.slice(0, 3).join(", ")})`,
        );
        if (theme !== "dim" && accent === "pear") await shot(`focus-${theme}`);
      }
    }

    // 2. Reply, code and column at the default root, and the fonts each family resolves to.
    await prefs({ theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" });
    const readChat = () =>
      page.evaluate((lastWords) => {
        const first = (family) => family.split(",")[0].trim().replace(/^["']|["']$/g, "");
        const reply = [...document.querySelectorAll('[data-message-role="assistant"]')].find((message) => message.textContent.includes(lastWords));
        const paragraph = reply?.querySelector("p");
        const code = reply?.querySelector("pre code, pre");
        const style = (el) => (el ? getComputedStyle(el) : null);
        const root = getComputedStyle(document.documentElement);
        return {
          root: parseFloat(root.fontSize),
          box: reply?.getBoundingClientRect().width ?? 0,
          paragraph: paragraph && { family: first(style(paragraph).fontFamily), size: parseFloat(style(paragraph).fontSize), lineHeight: parseFloat(style(paragraph).lineHeight), weight: Number(style(paragraph).fontWeight) },
          code: code && { family: first(style(code).fontFamily), size: parseFloat(style(code).fontSize), lineHeight: parseFloat(style(code).lineHeight) },
          faces: Object.fromEntries(["--font-schibsted", "--font-commit-mono", "--font-newsreader"].map((name) => [name, first(root.getPropertyValue(name))])),
          figure: (() => {
            const probe = document.createElement("div");
            probe.style.cssText = "position:absolute;visibility:hidden;width:var(--figure-w)";
            document.body.append(probe);
            const width = probe.getBoundingClientRect().width;
            probe.remove();
            return width;
          })(),
        };
      }, LAST_WORDS);
    await page.goto(chatUrl);
    await page.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 20_000 });
    const normal = await readChat();
    const read = FIXTURE.reading;
    step(
      "a reply paragraph is the prototype's reading type at the default root",
      normal.root === 16 && normal.paragraph?.size === read.size && normal.paragraph.lineHeight === read.lineHeight && normal.paragraph.weight === read.weight && normal.paragraph.family === normal.faces["--font-schibsted"],
      JSON.stringify({ root: normal.root, paragraph: normal.paragraph, schibsted: normal.faces["--font-schibsted"] }),
    );
    step(
      "a code block is the prototype's code type in Commit Mono",
      normal.code?.size === FIXTURE.code.size && normal.code.lineHeight === FIXTURE.code.lineHeight && normal.code.family === normal.faces["--font-commit-mono"] && Boolean(normal.code.family),
      JSON.stringify({ code: normal.code, commitMono: normal.faces["--font-commit-mono"] }),
    );
    await shot("chat-dark");
    await prefs({ chatWidth: "wide" });
    await page.goto(chatUrl);
    await page.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 20_000 });
    const wide = await readChat();
    step(
      "the reading column is 736px, and 840px wide with --figure-w at 960px, at 1440 by 900",
      Math.abs(normal.box - FIXTURE.column.normal) <= 0.5 && Math.abs(wide.box - FIXTURE.column.wide) <= 0.5 && wide.figure === 960,
      `normal ${normal.box}px, wide ${wide.box}px, --figure-w ${wide.figure}px; prototype ${FIXTURE.column.normal} and ${FIXTURE.column.wide}`,
    );
    await prefs({ chatWidth: "normal", replyFont: "serif" });
    await page.goto(chatUrl);
    await page.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 20_000 });
    const serif = await readChat();
    step("with the serif reply a reply paragraph is set in Newsreader", Boolean(serif.faces["--font-newsreader"]) && serif.paragraph?.family === serif.faces["--font-newsreader"], JSON.stringify({ paragraph: serif.paragraph, newsreader: serif.faces["--font-newsreader"] }));
    await prefs({ replyFont: "sans" });

    // 3. The scheme each theme paints with: <html>, the body, the float shadow and the text smoothing agree.
    const expectScheme = async (label, scheme) => {
      const body = await page.evaluate(readBody);
      const shadow = parseShadow(await page.evaluate(shadowProbe));
      const want = FIXTURE.tokens[scheme === "light" ? "light" : "dark"].pear;
      const background = FIXTURE.body[scheme === "light" ? "light" : label.startsWith("Dim") ? "dim" : "dark"].background;
      const ok = body.scheme === scheme && closeColor(parseColor(body.background), background) && sameShadow(shadow, want["--shadow-float"]) && body.smoothing === (scheme === "light" ? "auto" : "antialiased");
      step(`${label}: <html> paints ${scheme}, and the body, the float shadow and the smoothing agree`, ok, `color-scheme ${body.scheme}, background ${body.background}, smoothing ${body.smoothing}, shadow layers ${shadow.length}`);
    };
    for (const [theme, scheme] of [["dark", "dark"], ["dim", "dark"], ["light", "light"]]) {
      await prefs({ theme });
      await page.goto(`${origin}/settings`);
      await expectScheme(NAMES[theme], scheme);
    }
    await prefs({ theme: "system" });
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`${origin}/settings`);
      await expectScheme(`System under a ${scheme} OS`, scheme);
    }

    // 4. Open portals and native controls take the root's scheme and the raised surface.
    for (const [theme, scheme] of [["dark", "dark"], ["light", "light"]]) {
      await prefs({ theme });
      await page.emulateMedia({ colorScheme: null });
      await page.goto(chatUrl);
      await page.getByPlaceholder("Ask anything").waitFor({ timeout: 15_000 });
      const raised = parseColor(await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.cssText = "position:absolute;visibility:hidden;background-color:var(--bg-raised)";
        document.body.append(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      }));
      const want = FIXTURE.tokens[scheme].pear["--shadow-float"];
      const portal = async (name, open, selector, close) => {
        await open();
        const surface = page.locator(selector).last();
        await surface.waitFor({ timeout: 10_000 });
        await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().activeDuration !== Infinity).map((a) => a.finished.catch(() => {}))));
        const read = await surface.evaluate((el) => ({ background: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow, scheme: getComputedStyle(el).colorScheme, root: getComputedStyle(document.documentElement).colorScheme }));
        step(
          `${NAMES[theme]}: the ${name} is the raised surface with the float shadow in the root's scheme`,
          closeColor(parseColor(read.background), raised) && sameShadow(parseShadow(read.shadow), want) && read.scheme === read.root && read.root === scheme,
          JSON.stringify(read),
        );
        await close();
      };
      await portal("row menu", () => page.getByRole("button", { name: /^Actions for / }).first().click(), '[role="menu"]', () => page.keyboard.press("Escape"));
      await portal("Share dialog", () => page.getByRole("button", { name: "Share", exact: true }).first().click(), '[role="dialog"]', () => page.keyboard.press("Escape"));
      await shot(`share-${theme}`);

      await page.goto(`${origin}/memory`);
      await page.getByRole("button", { name: "Edit" }).first().click();
      const kind = page.getByRole("combobox", { name: "Kind" });
      await kind.waitFor({ timeout: 10_000 });
      const native = await kind.evaluate((el) => {
        const scroller = document.querySelector(".scrollbar-thin") ?? (() => {
          const made = document.createElement("div");
          made.className = "scrollbar-thin";
          document.body.append(made);
          return made;
        })();
        const ink = document.createElement("div");
        ink.style.cssText = "position:absolute;visibility:hidden;color:color-mix(in srgb, var(--ink) 20%, transparent)";
        document.body.append(ink);
        const read = { select: getComputedStyle(el).colorScheme, root: getComputedStyle(document.documentElement).colorScheme, thumb: getComputedStyle(scroller).scrollbarColor, ink: getComputedStyle(ink).color };
        ink.remove();
        return read;
      });
      const thumb = native.thumb.split(/\s(?![^(]*\))/)[0];
      step(
        `${NAMES[theme]}: the memory kind select and a thin scrollbar take the root's scheme and the ink mix`,
        native.select === native.root && native.root === scheme && closeColor(parseColor(thumb), parseColor(native.ink)),
        JSON.stringify(native),
      );
    }

    // 5. System follows the OS with no reload, and the artifact frame follows it too.
    await prefs({ theme: "system" });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(chatUrl);
    await page.locator("[data-artifact-card]").last().getByRole("button", { name: /^Open / }).click();
    const frame = page.frameLocator('iframe[title="Artifact preview"]');
    const frameScheme = () => frame.locator("html").evaluate((html) => getComputedStyle(html).colorScheme).catch((error) => `unreadable: ${error.message.split("\n")[0]}`);
    await eventually(frameScheme, (value) => value === "dark", { timeoutMs: 15_000, what: "the artifact frame in dark" }).catch(() => {});
    const before = { ...(await page.evaluate(readBody)), shadow: await page.evaluate(shadowProbe), frame: await frameScheme() };
    await page.evaluate(() => { window.__sameDocument = true; });
    await page.emulateMedia({ colorScheme: "light" });
    const after = await eventually(
      async () => ({ ...(await page.evaluate(readBody)), shadow: await page.evaluate(shadowProbe), frame: await frameScheme() }),
      (value) => value.scheme === "light" && value.frame === "light",
      { timeoutMs: 10_000, what: "the page and the frame in light" },
    ).catch(async () => ({ ...(await page.evaluate(readBody)), shadow: await page.evaluate(shadowProbe), frame: await frameScheme() }));
    const same = await page.evaluate(() => window.__sameDocument === true);
    step(
      "System: an OS change flips the background, the shadow, the smoothing and the artifact frame with no reload",
      same && before.scheme === "dark" && after.scheme === "light" && before.background !== after.background && before.shadow !== after.shadow && before.smoothing === "antialiased" && after.smoothing === "auto" && before.frame === "dark" && after.frame === "light",
      `before ${before.scheme} ${before.background} ${before.smoothing} frame ${before.frame}; after ${after.scheme} ${after.background} ${after.smoothing} frame ${after.frame}; same document ${same}`,
    );
    await page.emulateMedia({ colorScheme: null });

    // 6. Dim's surface mixes differ from Dark's because their surface differs.
    const mixes = async (theme) => {
      await prefs({ theme });
      await page.goto(`${origin}/settings`);
      return page.evaluate(probeTokens, ["--seg-thumb", "--switch-knob-off", "--accent-press"].map((name) => ({ name, kind: "color" })));
    };
    const darkMixes = await mixes("dark");
    const dimMixes = await mixes("dim");
    const unchanged = Object.keys(darkMixes).filter((name) => darkMixes[name] === dimMixes[name]);
    step("Dim: the thumb, the switch knob and the pressed accent differ from Dark's", unchanged.length === 0, `same in both: ${unchanged.join(", ") || "none"}`);

    // 7. The server HTML carries the saved theme and accent with scripts off.
    await prefs({ theme: "light", accent: "cobalt" });
    const html = await (await page.request.get(`${origin}/settings`)).text();
    const tag = /<html[^>]*>/.exec(html)?.[0] ?? "";
    step("the server HTML carries data-theme and data-accent", /\sdata-theme="light"/.test(tag) && /\sdata-accent="cobalt"/.test(tag), tag);

    // 8. Nothing runs on the old curve, and a theme change starts no color transition.
    await prefs({ theme: "dark", accent: "pear" });
    const oldCurve = [];
    for (const path of [`/c/${id}`, "/settings"]) {
      await page.goto(`${origin}${path}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      const found = await page.evaluate((curve) => [...document.querySelectorAll("*")].filter((el) => {
        const style = getComputedStyle(el);
        return style.transitionTimingFunction.includes(curve) || style.animationTimingFunction.includes(curve);
      }).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`), OLD_CURVE);
      oldCurve.push(...found.map((name) => `${path} ${name}`));
    }
    step("no element runs on the old cubic-bezier(0.2, 0.7, 0.2, 1) curve", oldCurve.length === 0, oldCurve.slice(0, 6).join("; "));
    // The repaint of a switch lands in the first two frames after its click, so a color transition that starts then
    // smears it. Later ones come from the save's own re-render and are printed, not counted. The radio is clicked from
    // script, so the pointer's hover is not counted either.
    await page.goto(`${origin}/settings`);
    await page.evaluate(() => {
      window.__colorRuns = [];
      document.addEventListener("transitionrun", (event) => {
        if (window.__recording && /color/.test(event.propertyName)) window.__colorRuns.push({ frame: window.__frame, what: `${event.propertyName} on ${event.target.tagName.toLowerCase()} ${event.target.getAttribute("aria-label") ?? event.target.textContent.trim().slice(0, 20)}` });
      }, true);
    });
    const region = page.getByRole("region", { name: "Appearance" });
    await page.mouse.move(0, 0);
    const runs = [];
    for (const name of ["Light", "Dim", "Dark"]) {
      await page.waitForLoadState("networkidle").catch(() => {});
      await region.getByRole("radio", { name, exact: true }).evaluate((radio) => {
        window.__colorRuns = [];
        window.__recording = true;
        window.__frame = 0;
        const count = () => {
          window.__frame += 1;
          if (window.__recording) requestAnimationFrame(count);
        };
        requestAnimationFrame(count);
        radio.click();
      });
      await page.waitForFunction((theme) => document.documentElement.getAttribute("data-theme") === theme, name.toLowerCase(), { timeout: 5_000 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
      const recorded = await page.evaluate(() => { window.__recording = false; return window.__colorRuns; });
      runs.push(...recorded.filter((run) => run.frame <= 2).map((run) => `${name}: ${run.what} in frame ${run.frame}`));
      for (const run of recorded.filter((entry) => entry.frame > 2)) console.log(`after the ${name} repaint: ${run.what} in frame ${run.frame}`);
    }
    step("switching the theme starts no color transition", runs.length === 0, runs.slice(0, 6).join("; "));
  } finally {
    await page.emulateMedia({ colorScheme: null, forcedColors: null }).catch(() => {});
    await page.request.patch(`${origin}/api/preferences`, { data: { theme: saved.theme, textSize: saved.textSize, replyFont: saved.replyFont, chatWidth: saved.chatWidth, accent: ["pear", "cobalt", "ink"].includes(saved.accent) ? saved.accent : "pear" } });
    await page.request.delete(`${origin}/api/chats/${id}`);
    const { memories } = await (await page.request.get(`${origin}/api/memories`)).json();
    for (const memory of memories.filter((entry) => entry.text.includes("design tokens fixture"))) await page.request.delete(`${origin}/api/memories/${memory.id}`);
  }
}
