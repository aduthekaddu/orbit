import { eventually } from "../../../../src/lib/eventually.mjs";

// A navigation through /new commits a head with no icon link until the draft's streamed metadata arrives, and
// Chrome then asks for /favicon.ico (#384). That address must answer with Orbit's own icon.
export default async function pageIcon({ page, origin, step }) {
  const direct = await page.request.get(`${origin}/favicon.ico`);
  const type = direct.headers()["content-type"] ?? "";
  step("direct GET /favicon.ico answers 200", direct.status() === 200, `status ${direct.status()}`);
  step("direct GET /favicon.ico is an icon", /^image\/(x-icon|vnd\.microsoft\.icon)\b/.test(type), `content-type ${type || "none"}`);

  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`${message.text()} at ${message.location().url}`);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/settings`);
  await page.getByRole("heading", { name: "Settings" }).first().waitFor({ timeout: 10_000 });
  await page.evaluate(() => {
    const icons = () => document.head.querySelectorAll('link[rel~="icon"]').length;
    window.orbitIconGaps = [];
    new MutationObserver(() => {
      if (icons() === 0) window.orbitIconGaps.push(location.pathname);
    }).observe(document.head, { childList: true, subtree: true });
  });

  await page.locator("aside").getByRole("button", { name: "New chat", exact: true }).click();
  await page.waitForURL(/\/c\/[0-9a-f-]{36}\?new$/, { timeout: 15_000 });
  await page.getByPlaceholder("Ask anything").waitFor({ timeout: 10_000 });
  const icons = await eventually(
    () => page.evaluate(() => document.head.querySelectorAll('link[rel~="icon"]').length),
    (count) => count > 0,
    { timeoutMs: 5_000, what: "an icon link in the draft's head" },
  ).catch(() => 0);
  const gaps = await page.evaluate(() => window.orbitIconGaps);
  console.log(`head had no icon link during New chat at: ${[...new Set(gaps)].join(", ") || "never"}`);
  step("the draft's head has an icon link", icons > 0, `${icons} icon links`);
  step("New chat logs no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  // Chrome's fallback for a head with no icon link, loaded the way the page loads any image.
  const fallback = await page.evaluate(async () => {
    const draw = async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0, 32, 32);
      return context.getImageData(0, 0, 32, 32).data;
    };
    const svg = document.head.querySelector('link[rel~="icon"][type="image/svg+xml"]')?.href;
    if (!svg) return { error: "no svg icon link" };
    const ico = await draw(new URL("/favicon.ico", location.href).href).catch((error) => ({ error: String(error) }));
    if ("error" in ico) return ico;
    const reference = await draw(svg);
    let total = 0;
    for (let index = 0; index < reference.length; index += 1) total += Math.abs(reference[index] - ico[index]);
    return { meanDifference: total / reference.length };
  });
  if (fallback.meanDifference !== undefined) console.log(`favicon.ico against icon.svg at 32px: mean channel difference ${fallback.meanDifference.toFixed(2)} of 255`);
  step("/favicon.ico decodes as an image in Chrome", !("error" in fallback), fallback.error ?? "decoded");
  step(
    "/favicon.ico shows the same picture as icon.svg",
    fallback.meanDifference !== undefined && fallback.meanDifference < 4,
    fallback.meanDifference === undefined ? "not decoded" : `mean channel difference ${fallback.meanDifference.toFixed(2)} of 255`,
  );
}
