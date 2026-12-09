import assert from "node:assert/strict";
import { eventually } from "../../../../src/lib/eventually.mjs";

const features = [
  { path: "files", row: "[data-file-row]", label: "name", date: "createdAt", duplicateId: "id" },
  { path: "artifacts", row: "[data-artifact-row]", label: "title", date: "updatedAt", duplicateId: "lineageId" },
];

async function capture(page, shot, name) {
  const clip = await page.locator("#content").boundingBox();
  await shot(name, page, { clip, animations: "disabled" });
}

export default async function listPagination({ page, origin, shot, step }) {
  for (const { width, height } of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize({ width, height });
    for (const { path } of features) {
      await page.goto(`${origin}/${path}`);
      // The title sits in the page's column on a desktop and in the shell's header on a phone.
      const title = path === "files" ? "Files" : "Artifacts";
      await eventually(() => page.getByRole("heading", { level: 1 }).allTextContents(), (titles) => titles.length > 0 && titles.every((text) => text === title),
        { timeoutMs: 10000, what: `the ${path} page's title to read ${title}` });
      await page.getByText(`No ${path}`, { exact: true }).waitFor();
      await capture(page, shot, `${path}-empty-${width}`);
    }
  }

  const draft = await page.goto(`${origin}/c/${crypto.randomUUID()}?new`);
  assert.equal(draft?.status(), 200);
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill("[qa:artifact-svg]");
  await composer.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["List fixture"], "pagination.txt", { type: "text/plain" }));
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await eventually(() => page.getByRole("button", { name: "Send", exact: true }).isEnabled(), Boolean,
    { timeoutMs: 8000, what: "the attached file to finish uploading" });
  await composer.press("Enter");
  await eventually(async () => {
    const pages = await Promise.all(features.map(async ({ path }) => (await page.request.get(`${origin}/api/${path}`)).json()));
    return pages.every(({ items }) => items.length > 0);
  }, Boolean, { timeoutMs: 10000, what: "the file and generated artifact to appear in their libraries" });

  for (const { path, row, label, date, duplicateId } of features) {
    const { items: [original] } = await (await page.request.get(`${origin}/api/${path}`)).json();
    const first = { ...original, [label]: "First fixture", [date]: "2020-01-02T12:00:00.000Z", chatTitle: "Fixture chat" };
    const duplicate = { ...first, id: path === "files" ? first.id : "new-artifact-version", [label]: "Duplicate fixture" };
    const second = { ...first, id: "second-fixture", [duplicateId]: "second-fixture", [label]: "Second fixture" };
    const pattern = new RegExp(`/api/${path}\\?`);
    let attempts = 0;
    const cursors = [];
    const { promise: firstPageHeld, resolve: releaseFirstPage } = Promise.withResolvers();
    const { promise: held, resolve: release } = Promise.withResolvers();
    const handler = async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const cursor = params.get("cursor");
      if (!params.has("q")) return route.continue();
      if (!cursor) {
        await firstPageHeld;
        return route.fulfill({ json: { items: [first], nextCursor: "cursor-one" } });
      }
      cursors.push([params.get("q"), cursor]);
      if (++attempts === 1) {
        await held;
        return route.fulfill({ status: 503, json: { error: "Unavailable" } });
      }
      return route.fulfill({ json: { items: [duplicate, second], nextCursor: null } });
    };
    await page.route(pattern, handler);
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${origin}/${path}`);
      await page.locator(row).first().waitFor();
      const search = page.getByRole("searchbox", { name: `Search ${path}` });
      const requested = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === `/api/${path}` && url.searchParams.get("q") === "fixture";
      });
      await search.fill("  fixture  ");
      await requested;
      await page.locator('#content [aria-busy="true"]').waitFor();
      assert.equal(await page.locator(row).count(), path === "files" ? 0 : 1);
      assert.equal(await page.getByText(`No matching ${path}`, { exact: true }).isVisible(), false);
      step(`${path} shows its pending search state`, true);
      releaseFirstPage();
      await page.getByText("First fixture", { exact: true }).waitFor();
      const more = page.getByRole("button", { name: "Show more", exact: true });
      await more.click();
      await eventually(() => more.isDisabled(), Boolean, { timeoutMs: 5000, what: `${path} Show more to be disabled` });
      assert.equal(await page.getByText("First fixture", { exact: true }).isVisible(), true);
      release();
      await page.getByRole("alert").getByText(`Could not load ${path}`).waitFor();
      assert.equal(await page.getByText("First fixture", { exact: true }).isVisible(), true);
      assert.equal(await page.getByText(`No matching ${path}`, { exact: true }).isVisible(), false);
      step(`${path}: pending and failed pagination keep the first page`, true);
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page.getByText("Second fixture", { exact: true }).waitFor();
      assert.deepEqual(cursors, [["fixture", "cursor-one"], ["fixture", "cursor-one"]]);
      assert.equal(await page.locator(row).count(), 2);
      assert.equal(await page.getByText("Duplicate fixture", { exact: true }).count(), 0);
      assert.equal(await more.count(), 0);
      step(`${path}: retry keeps the query and cursor, appends once, and ends pagination`, true);
      await capture(page, shot, `${path}-paged-1280`);
      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, shot, `${path}-paged-390`);

      const cleared = [];
      const onRequest = (request) => {
        if (new URL(request.url()).pathname === `/api/${path}`) cleared.push(request.url());
      };
      page.on("request", onRequest);
      try {
        await search.fill("");
        await page.getByText(original[label], { exact: true }).first().waitFor();
        assert.equal(await page.getByText("First fixture", { exact: true }).count(), 0);
        assert.equal(cleared.length, path === "files" ? 1 : 0);
        step(`${path}: clearing search restores the unfiltered list`, true);
      } finally {
        page.off("request", onRequest);
      }
    } finally {
      releaseFirstPage();
      release();
      await page.unroute(pattern, handler);
    }
  }
}
