import fs from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { openNewChat, PART, send, setTheme, settled, shareChat, stopSharing } from "../figure-kit.mjs";

async function askMarkdown(page, origin, prompt, { readyText = null, reloadAfterSave = false, timeout = 45_000 } = {}) {
  await openNewChat(page, origin);
  await send(page, prompt);
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout });
  await page.waitForURL(/\/c\/[^/?]+/, { timeout });
  if (reloadAfterSave) {
    await page.reload();
  }
  await page.locator('[data-message-role="assistant"] table').first().waitFor({ timeout });
  if (readyText) {
    await page.locator('[data-message-role="assistant"]').last().getByText(readyText, { exact: false }).first().waitFor({ timeout });
  }
  return page.url();
}

async function askWidget(page, origin, prompt, timeout = 45_000) {
  await openNewChat(page, origin);
  await send(page, prompt);
  await page.locator(PART).first().waitFor({ timeout });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout });
  await page.waitForURL(/\/c\/[^/?]+/, { timeout });
  await eventually(
    () => page.evaluate((part) => [...document.querySelectorAll(part)].map((node) => node.querySelector("[data-genui-state]")?.getAttribute("data-genui-state") ?? null), PART),
    (states) => states.length > 0 && states.every((state) => state !== null && state !== "waiting" && state !== "frame"),
    { timeoutMs: timeout, what: "widget reply to settle" },
  );
  return page.url();
}

async function readColumnCells(scope, colIndex) {
  return scope.locator("tbody tr").evaluateAll((rows, idx) => rows.map((row) => (row.cells[idx]?.textContent ?? "").trim()), colIndex);
}

async function copyCsvFrom(page, scope, expectedContains) {
  await page.evaluate(() => navigator.clipboard.writeText("__SEED__"));
  const copyBtn = scope.locator("[data-table-actions]").getByRole("button", { name: /^Copy CSV$|^Copied$|^Not copied$/ });
  await copyBtn.click();
  return eventually(
    () => page.evaluate(() => navigator.clipboard.readText()),
    (text) => text !== "__SEED__" && (!expectedContains || text.includes(expectedContains)),
    { timeoutMs: 5_000, what: "Copy CSV to write clipboard" },
  );
}

export default async function wideTables({ page, origin, step, shot }) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await setTheme(page, origin, "dark");

  // 1. Markdown wide table ([qa:table-wide]).
  const wideUrl = await askMarkdown(page, origin, "[qa:table-wide] Show the 10-column schedule and budget table.", { readyText: "Plan release" });
  const wideChatId = new URL(wideUrl).pathname.split("/").pop();
  const wideBlock = page.locator('[data-message-role="assistant"] .md-table').first();
  await wideBlock.waitFor({ timeout: 20_000 });

  const layout = await wideBlock.evaluate((el) => {
    const table = el.querySelector("table");
    const scroller = table?.parentElement;
    const first = table?.querySelector("tbody tr > :first-child");
    const row = table?.querySelector("tbody tr");
    return {
      region: scroller?.getAttribute("role"),
      label: scroller?.getAttribute("aria-label"),
      tabIndex: scroller?.tabIndex,
      rowCount: table?.querySelectorAll("tbody tr").length ?? 0,
      colCount: table?.querySelectorAll("thead th").length ?? 0,
      rowHeight: row ? Math.round(row.getBoundingClientRect().height) : 0,
      sticky: first ? getComputedStyle(first).position : null,
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      hasCode: el.querySelectorAll("code").length > 0,
      hasStrong: el.querySelectorAll("strong").length > 0,
      safeLink: Boolean(el.querySelector('a[href="https://example.test/spec"][rel="noreferrer noopener"]')),
      badgeLink: Boolean(el.querySelector('a[href="https://example.test/badge.png"]')),
      imgCount: el.querySelectorAll("img").length,
      unsafeHref: el.querySelectorAll('a[href^="javascript:"]').length,
      hasBadText: (el.textContent ?? "").includes("Bad"),
    };
  });
  step(
    "wide Markdown table keeps .md-table look, focusable scroller, 40px rows, sticky first column, and safe inline markup",
    layout.region === "region"
      && layout.label === "Table"
      && layout.tabIndex === 0
      && layout.rowCount === 15
      && layout.colCount === 10
      && layout.rowHeight === 40
      && layout.sticky === "sticky"
      && !layout.pageOverflow
      && layout.hasCode
      && layout.hasStrong
      && layout.safeLink
      && layout.badgeLink
      && layout.imgCount === 0
      && layout.unsafeHref === 0
      && layout.hasBadText,
    JSON.stringify(layout),
  );
  await shot("wide-desktop-dark", page);

  // Three-state numeric sorting on Q1 (column index 3).
  const initialQ1 = await readColumnCells(wideBlock, 3);
  const q1Button = wideBlock.locator("thead th").nth(3).locator("button");
  const hasSortBtn = (await q1Button.count()) === 1;
  step("wide Markdown table renders sortable header buttons", hasSortBtn, `found ${await q1Button.count()}`);
  if (hasSortBtn) {
    await q1Button.click();
    const ascAttr = await wideBlock.locator("thead th").nth(3).getAttribute("aria-sort");
    const ascVals = await readColumnCells(wideBlock, 3);
    step(
      "first click on Q1 sorts numerically ascending with blank cell last",
      ascAttr === "ascending" && ascVals[0] === "−$450" && ascVals.indexOf("$900") < ascVals.indexOf("$1,250") && ascVals.at(-1) === "",
      JSON.stringify({ ascAttr, first: ascVals.slice(0, 4), last: ascVals.at(-1) }),
    );

    // Copy CSV while sorted ascending.
    const copiedAsc = await copyCsvFrom(page, wideBlock, "Task,Owner,Region,Q1");
    const copyLabel = await wideBlock.locator("[data-table-actions]").getByRole("button", { name: /^Copied$/ }).count();
    const csvLines = copiedAsc.split("\r\n");
    step(
      "Copy CSV writes exact RFC 4180 CSV in current sort order and shows Copied",
      copyLabel === 1
        && csvLines.length === 16
        && csvLines[0] === "Task,Owner,Region,Q1,Q2,Delta,Share,Status,Notes,Link"
        && csvLines[1].startsWith("Cut latency,Linus,US West,−$450,")
        && copiedAsc.includes('"""North, East"""')
        && copiedAsc.includes('"Review ""v2"""')
        && copiedAsc.includes(",Badge,Bad"),
      JSON.stringify({ copyLabel, lines: csvLines.length, row1: csvLines[1] }),
    );

    // Download CSV matches copied CSV byte-for-byte.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      wideBlock.locator("[data-table-actions]").getByRole("button", { name: "Download CSV", exact: true }).click(),
    ]);
    const dlPath = await download.path();
    const dlBytes = dlPath ? fs.readFileSync(dlPath, "utf8") : "";
    const dlLabel = await wideBlock.locator("[data-table-actions]").getByRole("button", { name: /^Downloaded$/ }).count();
    step(
      "Download CSV downloads table.csv matching copied CSV byte-for-byte and shows Downloaded",
      download.suggestedFilename() === "table.csv" && dlBytes === copiedAsc && dlLabel === 1,
      JSON.stringify({ file: download.suggestedFilename(), same: dlBytes === copiedAsc, dlLabel }),
    );

    // Second click reverses descending (blank still last).
    await q1Button.click();
    const descAttr = await wideBlock.locator("thead th").nth(3).getAttribute("aria-sort");
    const descVals = await readColumnCells(wideBlock, 3);
    step(
      "second click on Q1 sorts numerically descending with blank cell still last",
      descAttr === "descending" && descVals[0] === "$2,400" && descVals.at(-2) === "−$450" && descVals.at(-1) === "",
      JSON.stringify({ descAttr, first: descVals.slice(0, 3), tail: descVals.slice(-2) }),
    );

    // Third click clears sort and restores original order.
    await q1Button.click();
    const clearedAttr = await wideBlock.locator("thead th").nth(3).getAttribute("aria-sort");
    const restoredVals = await readColumnCells(wideBlock, 3);
    step(
      "third click on Q1 clears aria-sort and restores original row order",
      clearedAttr === null && JSON.stringify(restoredVals) === JSON.stringify(initialQ1),
      JSON.stringify({ clearedAttr, restored: restoredVals.slice(0, 4) }),
    );

    // Sort inline before opening Expand to verify Expand starts independent and unsorted.
    await q1Button.click();
  }

  // Expand dialog on desktop.
  const inlineWidth = (await wideBlock.boundingBox())?.width ?? 0;
  const expandBtn = wideBlock.locator("[data-table-actions]").getByRole("button", { name: "Expand", exact: true });
  await expandBtn.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ timeout: 10_000 });
  await settled(page);
  const dialogMetrics = await dialog.evaluate((el) => ({
    width: el.getBoundingClientRect().width,
    rows: el.querySelectorAll("tbody tr").length,
    cols: el.querySelectorAll("thead th").length,
    sortedHeaders: el.querySelectorAll("thead th[aria-sort]").length,
    expandCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Expand").length,
    copyCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Copy CSV").length,
    downloadCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Download CSV").length,
  }));
  step(
    "Expand opens a wider dialog with all 15x10 cells, Copy/Download CSV, unsorted state, and zero nested Expand",
    dialogMetrics.width > inlineWidth
      && dialogMetrics.rows === 15
      && dialogMetrics.cols === 10
      && dialogMetrics.sortedHeaders === 0
      && dialogMetrics.expandCount === 0
      && dialogMetrics.copyCount === 1
      && dialogMetrics.downloadCount === 1,
    JSON.stringify({ inlineWidth: Math.round(inlineWidth), ...dialogMetrics }),
  );

  // Sort inside dialog by Task (column 0) and verify dialog CSV updates without altering inline table.
  const inlineBeforeDialogSort = await readColumnCells(wideBlock, 0);
  await dialog.locator("thead th").nth(0).locator("button").click();
  await shot("wide-expand-desktop-dark", page);
  const dialogCsv = await copyCsvFrom(page, dialog, "Task,Owner,Region,Q1");
  const inlineAfterDialogSort = await readColumnCells(wideBlock, 0);
  step(
    "sorting inside Expand updates dialog CSV without altering the inline table",
    dialogCsv.split("\r\n")[1].startsWith("Audit backups,") && JSON.stringify(inlineBeforeDialogSort) === JSON.stringify(inlineAfterDialogSort),
    JSON.stringify({ dialogRow1: dialogCsv.split("\r\n")[1].slice(0, 40) }),
  );

  // Escape closes dialog, returns focus to Expand, and reopening starts unsorted.
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 10_000 });
  const returnedTo = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  step("closing Expand with Escape returns focus to the Expand button", returnedTo === "Expand", JSON.stringify(returnedTo));

  await expandBtn.click();
  await dialog.waitFor({ timeout: 10_000 });
  const reopenedSorted = await dialog.locator("thead th[aria-sort]").count();
  step("reopening Expand starts unsorted", reopenedSorted === 0, `${reopenedSorted} sorted headers`);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 10_000 });

  // Reloading resets inline sort order to unsorted.
  await page.reload();
  await page.locator('[data-message-role="assistant"] .md-table').first().waitFor({ timeout: 20_000 });
  const reloadedSorted = await page.locator('[data-message-role="assistant"] .md-table').first().locator("thead th[aria-sort]").count();
  step("reloading resets inline sort order to unsorted", reloadedSorted === 0, `${reloadedSorted} sorted headers`);

  // Desktop light theme + phone 375x812 (dark & light) + short landscape 667x375.
  const cookies = await page.context().cookies(origin);
  await setTheme(page, origin, "light");
  const lightDeskCtx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await lightDeskCtx.addCookies(cookies);
  try {
    const tab = await lightDeskCtx.newPage();
    await tab.goto(wideUrl);
    await tab.locator('[data-message-role="assistant"] .md-table').first().waitFor({ timeout: 20_000 });
    await shot("wide-desktop-light", tab);
  } finally {
    await lightDeskCtx.close();
  }

  for (const [tag, viewport, theme, touch] of [
    ["phone-dark", { width: 375, height: 812 }, "dark", true],
    ["phone-light", { width: 375, height: 812 }, "light", true],
    ["landscape-dark", { width: 667, height: 375 }, "dark", true],
  ]) {
    await setTheme(page, origin, theme);
    const ctx = await page.context().browser().newContext({ viewport, hasTouch: touch, isMobile: touch });
    await ctx.addCookies(cookies);
    try {
      const tab = await ctx.newPage();
      await tab.goto(wideUrl);
      const block = tab.locator('[data-message-role="assistant"] .md-table').first();
      await block.waitFor({ timeout: 20_000 });
      const inlineOverflow = await tab.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      if (tag !== "landscape-dark") await shot(`wide-${tag}`, tab);
      await block.locator("[data-table-actions]").getByRole("button", { name: "Expand", exact: true }).click();
      const dlg = tab.getByRole("dialog");
      await dlg.waitFor({ timeout: 10_000 });
      await settled(tab);
      await dlg.locator("thead th").nth(3).locator("button").click();
      const bounds = await dlg.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const lastRow = el.querySelector("tbody tr:last-child");
        lastRow?.scrollIntoView({ block: "end" });
        const close = el.querySelector('[data-slot="dialog-close"]');
        const closeBox = close?.getBoundingClientRect();
        const lastBox = lastRow?.getBoundingClientRect();
        return {
          inViewport: box.left >= -1 && box.top >= -1 && box.right <= window.innerWidth + 1 && box.bottom <= window.innerHeight + 1,
          closeVisible: Boolean(closeBox && closeBox.width > 0 && closeBox.top >= box.top - 1 && closeBox.bottom <= box.bottom + 1 && closeBox.right <= window.innerWidth + 1),
          lastReachable: Boolean(lastBox && lastBox.bottom <= box.bottom + 4),
          pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      await shot(`wide-expand-${tag}`, tab);
      await dlg.locator('[data-slot="dialog-close"]').click();
      await dlg.waitFor({ state: "detached", timeout: 10_000 });
      step(
        `${tag}: inline table and Expand dialog stay in viewport with clickable Close, reachable last row, and zero overflow`,
        !inlineOverflow && bounds.inViewport && bounds.closeVisible && bounds.lastReachable && !bounds.pageOverflow,
        JSON.stringify({ inlineOverflow, ...bounds }),
      );
    } finally {
      await ctx.close();
    }
  }
  await setTheme(page, origin, "dark");

  // 2. Generated Table ([qa:huge]): collapsed Copy CSV gets all 221 lines, Expand shows all 220 rows.
  await askWidget(page, origin, "[qa:huge] Render the huge table.");
  const hugeTable = page.locator("[data-genui-table]").first();
  await hugeTable.waitFor({ timeout: 20_000 });
  const collapsedRows = await hugeTable.locator("tbody tr").count();
  const hugeCsv = await copyCsvFrom(page, hugeTable, "Row,Team,Owner,Status");
  const hugeLines = hugeCsv.split("\r\n").length;
  await hugeTable.locator("[data-table-actions]").getByRole("button", { name: "Expand", exact: true }).click();
  const hugeDlg = page.getByRole("dialog");
  await hugeDlg.waitFor({ timeout: 10_000 });
  const hugeExpandedRows = await hugeDlg.locator("tbody tr").count();
  await page.keyboard.press("Escape");
  await hugeDlg.waitFor({ state: "detached", timeout: 10_000 });
  step(
    "generated Table opens at 12 rows, copies all 221 CSV lines while collapsed, and expands to 220 rows",
    collapsedRows === 12 && hugeLines === 221 && hugeExpandedRows === 220,
    JSON.stringify({ collapsedRows, hugeLines, hugeExpandedRows }),
  );

  // 3. Figure Data dialog ([qa:fig-line]): 31 rows, Copy CSV and Download CSV, zero nested Expand.
  await askWidget(page, origin, "[qa:fig-line] Show the line chart.");
  await page.locator(PART).first().getByRole("button", { name: "Data", exact: true }).click();
  const dataDlg = page.getByRole("dialog");
  await dataDlg.waitFor({ timeout: 10_000 });
  const figData = await dataDlg.evaluate((el) => ({
    rows: el.querySelectorAll("tbody tr").length,
    expandCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Expand").length,
    copyCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Copy CSV").length,
    downloadCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Download CSV").length,
  }));
  await page.keyboard.press("Escape");
  await dataDlg.waitFor({ state: "detached", timeout: 10_000 });
  step(
    "figure Data dialog renders 31 rows with Copy CSV and Download CSV and zero nested Expand",
    figData.rows === 31 && figData.expandCount === 0 && figData.copyCount === 1 && figData.downloadCount === 1,
    JSON.stringify(figData),
  );

  // 4. Limits: 501 rows, 1,001 rows, 41 columns, 51 columns.
  await askMarkdown(page, origin, "[qa:table-over-expand] Show 501 rows.", { reloadAfterSave: true, readyText: "Row 501" });
  const over501 = page.locator('[data-message-role="assistant"] .md-table').first();
  const state501 = await over501.evaluate((el) => ({
    expandRefused: el.getAttribute("data-table-expand-refused"),
    sortRefused: el.getAttribute("data-table-sort-refused"),
    expandBtns: [...el.querySelectorAll("[data-table-actions] button")].filter((b) => b.textContent.trim() === "Expand").length,
    sortBtns: el.querySelectorAll("thead th button").length,
  }));
  await over501.locator("thead th button").first().click();
  const sorted501 = await over501.locator("thead th[aria-sort]").count();
  const csv501 = await copyCsvFrom(page, over501, "Col 1,Col 2,Col 3,Col 4");
  await shot("over-limit-501", page);
  step(
    "501-row table refuses Expand, keeps sorting, and copies all 502 CSV lines",
    state501.expandRefused === "rows" && state501.sortRefused === null && state501.expandBtns === 0 && state501.sortBtns === 4 && sorted501 === 1 && csv501.split("\r\n").length === 502,
    JSON.stringify({ ...state501, sorted501, lines: csv501.split("\r\n").length }),
  );

  await askMarkdown(page, origin, "[qa:table-over-sort] Show 1001 rows.", { reloadAfterSave: true, readyText: "Row 1001" });
  const over1001 = page.locator('[data-message-role="assistant"] .md-table').first();
  const state1001 = await over1001.evaluate((el) => ({
    expandRefused: el.getAttribute("data-table-expand-refused"),
    sortRefused: el.getAttribute("data-table-sort-refused"),
    expandBtns: [...el.querySelectorAll("[data-table-actions] button")].filter((b) => b.textContent.trim() === "Expand").length,
    sortBtns: el.querySelectorAll("thead th button").length,
  }));
  const csv1001 = await copyCsvFrom(page, over1001, "Col 1,Col 2,Col 3");
  step(
    "1,001-row table refuses Expand and sorting while keeping Copy CSV",
    state1001.expandRefused === "rows" && state1001.sortRefused === "rows" && state1001.expandBtns === 0 && state1001.sortBtns === 0 && csv1001.split("\r\n").length === 1002,
    JSON.stringify({ ...state1001, lines: csv1001.split("\r\n").length }),
  );

  await askMarkdown(page, origin, "[qa:table-over-cols] Show 41 and 51 columns.", { reloadAfterSave: true, readyText: "Col 51" });
  const colTables = page.locator('[data-message-role="assistant"] .md-table');
  const colsState = await colTables.evaluateAll((list) =>
    list.map((el) => ({
      expandRefused: el.getAttribute("data-table-expand-refused"),
      sortRefused: el.getAttribute("data-table-sort-refused"),
      expandBtns: [...el.querySelectorAll("[data-table-actions] button")].filter((b) => b.textContent.trim() === "Expand").length,
      sortBtns: el.querySelectorAll("thead th button").length,
    })),
  );
  step(
    "41-column table refuses Expand only; 51-column table refuses Expand and sorting",
    colsState.length === 2
      && colsState[0].expandRefused === "columns"
      && colsState[0].sortRefused === null
      && colsState[0].expandBtns === 0
      && colsState[0].sortBtns === 41
      && colsState[1].expandRefused === "columns"
      && colsState[1].sortRefused === "columns"
      && colsState[1].expandBtns === 0
      && colsState[1].sortBtns === 0,
    JSON.stringify(colsState),
  );

  // 5. Streaming and Stop ([qa:table-stream]).
  await openNewChat(page, origin);
  await send(page, "[qa:table-stream] Stream a schedule table.");
  await page.locator('[data-message-role="assistant"] .md-table tbody tr').first().waitFor({ timeout: 20_000 });
  const stopBtn = page.getByRole("button", { name: "Stop", exact: true });
  const duringStream = await page.locator('[data-message-role="assistant"] .md-table').first().evaluate((el) => ({
    actions: el.querySelectorAll("[data-table-actions]").length,
    sortBtns: el.querySelectorAll("thead th button").length,
  }));
  const sawStop = await stopBtn.isVisible();
  if (sawStop) await stopBtn.click();
  await stopBtn.waitFor({ state: "detached", timeout: 20_000 });
  const afterStop = await eventually(
    () => page.locator('[data-message-role="assistant"] .md-table').first().evaluate((el) => ({
      actions: el.querySelectorAll("[data-table-actions]").length,
      rows: el.querySelectorAll("tbody tr").length,
      sortBtns: el.querySelectorAll("thead th button").length,
    })),
    (read) => read.actions === 1,
    { timeoutMs: 10_000, what: "table controls to appear after Stop" },
  );
  step(
    "streaming table hides controls while Stop is active and enables them after Stop",
    sawStop && duringStream.actions === 0 && duringStream.sortBtns === 0 && afterStop.actions === 1 && (afterStop.rows < 2 || afterStop.sortBtns > 0),
    JSON.stringify({ sawStop, duringStream, afterStop }),
  );

  // Send [qa:table-stream] again to completion.
  await send(page, "[qa:table-stream] Stream to completion.");
  await stopBtn.waitFor({ state: "detached", timeout: 30_000 });
  const finishedTable = page.locator('[data-message-role="assistant"] .md-table').last();
  const afterFinish = await eventually(
    () => finishedTable.evaluate((el) => ({
      rows: el.querySelectorAll("tbody tr").length,
      actions: el.querySelectorAll("[data-table-actions] button").length,
      sortBtns: el.querySelectorAll("thead th button").length,
    })),
    (read) => read.rows === 6 && read.actions === 3 && read.sortBtns === 6,
    { timeoutMs: 10_000, what: "completed streaming table controls" },
  ).catch(() => null);
  step("completed streaming table enables sort buttons and all three actions", afterFinish !== null, JSON.stringify(afterFinish));

  // 6. Clipboard failure reports Not copied on screen.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
  });
  await finishedTable.locator("[data-table-actions]").getByRole("button", { name: "Copy CSV", exact: true }).click();
  const notCopied = await eventually(
    () => finishedTable.locator("[data-table-actions]").getByRole("button", { name: "Not copied", exact: true }).count(),
    (count) => count === 1,
    { timeoutMs: 5_000, what: "Not copied feedback" },
  ).catch(() => 0);
  step("clipboard rejection shows Not copied on screen", notCopied === 1, `count=${notCopied}`);

  // 7. Shared public copy (/s/<token>): zero /api/* requests, sorting, Expand, Copy CSV, no Download CSV.
  const { url: sharePath } = await shareChat(page, origin, wideChatId);
  const readerCtx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await readerCtx.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const apiRequests = [];
  try {
    const shared = await readerCtx.newPage();
    shared.on("request", (req) => {
      if (new URL(req.url()).pathname.startsWith("/api/")) apiRequests.push(req.url());
    });
    await shared.goto(`${origin}${sharePath}`);
    const sharedTable = shared.locator(".md-table").first();
    await sharedTable.waitFor({ timeout: 20_000 });
    await shot("wide-shared-inline", shared);

    const sharedInline = await sharedTable.evaluate((el) => ({
      sortBtns: el.querySelectorAll("thead th button").length,
      expandCount: [...el.querySelectorAll("[data-table-actions] button")].filter((b) => b.textContent.trim() === "Expand").length,
      copyCount: [...el.querySelectorAll("[data-table-actions] button")].filter((b) => b.textContent.trim() === "Copy CSV").length,
      downloadCount: [...el.querySelectorAll("[data-table-actions] button")].filter((b) => b.textContent.trim() === "Download CSV").length,
    }));
    await sharedTable.locator("thead th").nth(3).locator("button").click();
    const sharedCsv = await copyCsvFrom(shared, sharedTable, "Task,Owner,Region,Q1");
    await sharedTable.locator("[data-table-actions]").getByRole("button", { name: "Expand", exact: true }).click();
    const sharedDlg = shared.getByRole("dialog");
    await sharedDlg.waitFor({ timeout: 10_000 });
    await settled(shared);
    await shot("wide-shared-expand", shared);
    const sharedDlgCheck = await sharedDlg.evaluate((el) => ({
      rows: el.querySelectorAll("tbody tr").length,
      copyCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Copy CSV").length,
      downloadCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Download CSV").length,
      expandCount: [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Expand").length,
    }));
    await sharedDlg.locator("thead th").nth(0).locator("button").click();
    await shared.keyboard.press("Escape");
    await sharedDlg.waitFor({ state: "detached", timeout: 10_000 });
    await sharedTable.locator("[data-table-actions]").getByRole("button", { name: "Expand", exact: true }).click();
    await sharedDlg.waitFor({ timeout: 10_000 });
    const sharedReopenSorted = await sharedDlg.locator("thead th[aria-sort]").count();
    await shared.keyboard.press("Escape");
    await sharedDlg.waitFor({ state: "detached", timeout: 10_000 });

    step(
      "shared public copy makes zero /api/* requests, supports sort/Expand/Copy CSV, and omits Download CSV",
      apiRequests.length === 0
        && sharedInline.sortBtns === 10
        && sharedInline.expandCount === 1
        && sharedInline.copyCount === 1
        && sharedInline.downloadCount === 0
        && sharedCsv.split("\r\n")[1].startsWith("Cut latency,")
        && sharedDlgCheck.rows === 15
        && sharedDlgCheck.copyCount === 1
        && sharedDlgCheck.downloadCount === 0
        && sharedDlgCheck.expandCount === 0
        && sharedReopenSorted === 0,
      JSON.stringify({ apiRequests, sharedInline, sharedDlgCheck, sharedReopenSorted }),
    );
  } finally {
    await readerCtx.close();
    await stopSharing(page, origin, wideChatId);
  }
}
