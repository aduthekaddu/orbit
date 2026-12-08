import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";

// EditableField in a real browser: a bundle of the component and react-dom, driven by the keyboard and by events.
let browser: Browser;
let bundle = "";

before(async () => {
  const system = "/usr/bin/google-chrome";
  browser = await chromium.launch(fs.existsSync(system) ? { executablePath: system } : {});
  const out = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { useRef } from "react";
        import { EditableField } from "./src/components/genui/editable-field";
        function Host({ content, format }) {
          const ref = useRef(null);
          return <EditableField as={format === "code" ? "pre" : "div"} content={content} label="Field" className="f" fieldRef={ref} spellCheck={false} />;
        }
        const root = createRoot(document.getElementById("root"));
        window.mount = (content, format = "plain") => root.render(<Host content={content} format={format} />);
      `,
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
  });
  bundle = out.outputFiles[0].text;
});

after(async () => {
  await browser.close();
});

/** A page with the field mounted; `unknownValue` makes the browser ignore contenteditable="plaintext-only". */
async function open(content: string, { unknownValue = false, throws = false, format = "plain" } = {}) {
  const context = await browser.newContext();
  await context.addInitScript("globalThis.__name = (fn) => fn;");
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (unknownValue) {
    await page.addInitScript(() => {
      const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "contentEditable")!;
      Object.defineProperty(HTMLElement.prototype, "contentEditable", {
        configurable: true,
        get() { return own.get!.call(this); },
        set(value: string) { if (value !== "plaintext-only") own.set!.call(this, value); },
      });
      const attr = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (name: string, value: string) {
        if (name.toLowerCase() === "contenteditable" && value === "plaintext-only") return;
        return attr.call(this, name, value);
      };
    });
  }
  if (throws) {
    // The HTML spec: the setter throws a SyntaxError for a value it does not know.
    await page.addInitScript(() => {
      const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "contentEditable")!;
      Object.defineProperty(HTMLElement.prototype, "contentEditable", {
        configurable: true,
        get() { return own.get!.call(this); },
        set(value: string) {
          if (value === "plaintext-only") throw new DOMException("invalid value", "SyntaxError");
          own.set!.call(this, value);
        },
      });
      const attr = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (name: string, value: string) {
        if (name.toLowerCase() === "contenteditable" && value === "plaintext-only") return;
        return attr.call(this, name, value);
      };
    });
  }
  await page.goto("about:blank");
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(([c, f]) => (window as never as { mount(c: string, f: string): void }).mount(c, f), [content, format] as const);
  await page.getByRole("textbox", { name: "Field" }).waitFor();
  return { context, page, errors };
}

const field = (page: Page) => page.getByRole("textbox", { name: "Field" });

test("where plaintext-only is unknown the field is still editable, and a paste and a drop take plain text only", async () => {
  const { context, page } = await open("start", { unknownValue: true });
  try {
    assert.equal(await field(page).evaluate((el) => (el as HTMLElement).isContentEditable), true, "a textbox the reader cannot edit");
    await field(page).focus();
    await page.keyboard.press("Control+End");
    const outcome = await field(page).evaluate((el) => {
      const hostile = '<b id="bold">bold</b><img src="x" onerror="window.__ran=1">';
      const data = () => { const d = new DataTransfer(); d.setData("text/html", hostile); d.setData("text/plain", "plain"); return d; };
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data(), bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data(), bubbles: true, cancelable: true }));
      return { text: el.textContent, elements: el.querySelectorAll("*").length, ran: (window as never as { __ran?: number }).__ran ?? 0 };
    });
    assert.deepEqual(outcome, { text: "startplainplain", elements: 0, ran: 0 });
  } finally {
    await context.close();
  }
});

test("while untouched the field follows its source; once touched it keeps the reader's text, element and focus", async () => {
  const { context, page } = await open("first");
  try {
    const mount = (content: string) => page.evaluate((c) => (window as never as { mount(c: string): void }).mount(c), content);
    await field(page).evaluate((el) => { (window as never as { __el: Element }).__el = el; });
    await mount("second");
    await page.waitForFunction(() => document.querySelector('[role="textbox"]')?.textContent === "second");
    await field(page).focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" mine");
    await mount("third");
    const after = await field(page).evaluate((el) => ({ text: el.textContent, same: el === (window as never as { __el: Element }).__el, focused: document.activeElement === el }));
    assert.deepEqual(after, { text: "second mine", same: true, focused: true });
  } finally {
    await context.close();
  }
});

test("Enter and a multiline paste read back with their line breaks", async () => {
  for (const unknownValue of [false, true]) {
    const { context, page } = await open("", { unknownValue, format: "code" });
    try {
      await field(page).focus();
      await page.keyboard.type("one");
      await page.keyboard.press("Enter");
      await page.keyboard.type("two");
      await field(page).evaluate((el) => {
        const d = new DataTransfer();
        d.setData("text/plain", "a\nb\nc");
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
      });
      const text = await field(page).evaluate((el) => (el as HTMLElement).innerText);
      assert.match(text, /^one\ntwo/, `unknownValue ${unknownValue}: ${JSON.stringify(text)}`);
    } finally {
      await context.close();
    }
  }
});

test("without plaintext-only, typing raises no error and a formatting command changes nothing", async () => {
  const { context, page } = await open("start", { unknownValue: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await field(page).focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" abc");
    await page.keyboard.press("Control+B");
    await page.keyboard.press("Control+I");
    const formatted = await field(page).evaluate((el) => {
      const event = new InputEvent("beforeinput", { inputType: "formatBold", bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return { prevented: event.defaultPrevented, text: el.textContent, elements: el.querySelectorAll("*").length };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(formatted, { prevented: true, text: "start abc", elements: 0 });
  } finally {
    await context.close();
  }
});

test("where the contentEditable setter throws for plaintext-only the field mounts as the fallback and takes typing", async () => {
  const { context: ctx, page, errors } = await open("start", { throws: true });
  try {
    assert.deepEqual(errors, []);
    await field(page).focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" abc");
    assert.deepEqual(await field(page).evaluate((el) => [el.getAttribute("contenteditable"), el.textContent]), ["true", "start abc"]);
  } finally {
    await ctx.close();
  }
});
