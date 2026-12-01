const LATENCY_MS = 400;
const ARRIVAL_TIMEOUT_MS = 15_000;

async function startFrames(page) {
  await page.evaluate(() => {
    const start = performance.now();
    const frames = [];
    window.__homeFrames = frames;
    const sample = () => {
      const main = document.getElementById("content");
      frames.push({
        t: Math.round(performance.now() - start),
        url: location.pathname + location.search,
        composer: Boolean(main?.querySelector("textarea")),
      });
      if (window.__homeFrames === frames) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

async function stopFrames(page) {
  return page.evaluate(() => {
    const frames = window.__homeFrames;
    window.__homeFrames = null;
    return frames;
  });
}

function emptyFrames(frames) {
  return frames.filter((frame) => !frame.composer);
}

function describe(frames) {
  if (frames.length === 0) return "none";
  return `${frames.length} frames from ${frames[0].t} to ${frames.at(-1).t} ms at ${[...new Set(frames.map((frame) => frame.url))].join(", ")}`;
}

async function tapHome(page, landed) {
  const from = new URL(page.url());
  const lands = (url) => {
    url.searchParams.delete("_rsc");
    return landed(url.pathname + url.search, from);
  };
  const requests = [];
  const record = (response) => {
    if (response.request().headers().rsc !== "1") return;
    const url = new URL(response.url());
    requests.push(`${url.pathname}${url.search.replace(/_rsc=[^&]*/, "_rsc")} ${response.status()}`);
  };
  page.on("response", record);
  await startFrames(page);
  const target = page.waitForResponse((response) => response.request().headers().rsc === "1" && lands(new URL(response.url())), {
    timeout: ARRIVAL_TIMEOUT_MS,
  });
  await page.locator("aside").getByRole("link", { name: "orbit" }).click();
  await target;
  await page.waitForURL(lands, { timeout: ARRIVAL_TIMEOUT_MS });
  await page.getByPlaceholder("Ask anything").waitFor({ timeout: ARRIVAL_TIMEOUT_MS });
  page.off("response", record);
  console.log(`requests: ${requests.join(", ") || "none"}`);
  return stopFrames(page);
}

function checkTap(step, label, frames, landed) {
  const last = frames.at(-1);
  step(`${label}: lands on the target`, Boolean(last?.composer && landed(last.url)), `last url ${last?.url}`);
  step(`${label}: the URL never reads /`, !frames.some((frame) => frame.url === "/"), describe(frames.filter((frame) => frame.url === "/")));
  step(`${label}: the main area is never empty`, emptyFrames(frames).length === 0, describe(emptyFrames(frames)));
  return last?.t;
}

export default async function homeLink({ page, origin, step, shot }) {
  const listed = await (await page.request.get(`${origin}/api/chats`)).json();
  for (const chat of listed.chats) await page.request.delete(`${origin}/api/chats/${chat.id}`);
  const older = (await (await page.request.post(`${origin}/api/chats`)).json()).id;
  const newest = (await (await page.request.post(`${origin}/api/chats`)).json()).id;

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const throttle = () =>
    cdp.send("Network.emulateNetworkConditions", { offline: false, latency: LATENCY_MS, downloadThroughput: -1, uploadThroughput: -1 });
  const unthrottle = () =>
    cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  const document = await page.goto(`${origin}/`);
  step("a document load of / opens the newest chat", new URL(page.url()).pathname === `/c/${newest}`, `url ${page.url()} status ${document?.status()}`);

  await page.goto(`${origin}/c/${older}`);
  await page.getByPlaceholder("Ask anything").waitFor({ timeout: ARRIVAL_TIMEOUT_MS });
  await throttle();
  const toNewest = (url) => url === `/c/${newest}`;
  const fromOlderFrames = (await tapHome(page, toNewest).catch(() => null)) ?? (await stopFrames(page));
  const fromOlderAt = checkTap(step, "from an older chat", fromOlderFrames, toNewest);
  console.log(`from an older chat: settled at ${fromOlderAt ?? "never"} ms, empty ${describe(emptyFrames(fromOlderFrames))}`);
  await shot("from-older");

  const fromNewestFrames = (await tapHome(page, toNewest).catch(() => null)) ?? (await stopFrames(page));
  const fromNewestAt = checkTap(step, "from the newest chat", fromNewestFrames, toNewest);
  console.log(`from the newest chat: settled at ${fromNewestAt ?? "never"} ms, empty ${describe(emptyFrames(fromNewestFrames))}`);

  const later = (await (await page.request.post(`${origin}/api/chats`)).json()).id;
  await page.goto(`${origin}/c/${older}`);
  await page.getByPlaceholder("Ask anything").waitFor({ timeout: ARRIVAL_TIMEOUT_MS });
  const toLater = (url) => url === `/c/${later}`;
  const laterFrames = (await tapHome(page, toLater).catch(() => null)) ?? (await stopFrames(page));
  const laterAt = checkTap(step, "to a newer chat the sidebar lists", laterFrames, toLater);
  console.log(`to a newer chat the sidebar lists: settled at ${laterAt ?? "never"} ms, empty ${describe(emptyFrames(laterFrames))}`);
  await unthrottle();

  for (const id of [older, newest, later]) await page.request.delete(`${origin}/api/chats/${id}`);
  const remaining = (await (await page.request.get(`${origin}/api/chats`)).json()).chats.length;
  step("the workspace is empty", remaining === 0, `${remaining} chats`);

  await page.goto(`${origin}/`);
  const firstDraft = new URL(page.url());
  step("a document load of / with no chats opens a draft", /^\/c\/[0-9a-f-]{36}$/.test(firstDraft.pathname) && firstDraft.searchParams.has("new"), `url ${page.url()}`);
  await page.getByPlaceholder("Ask anything").waitFor({ timeout: ARRIVAL_TIMEOUT_MS });

  await throttle();
  const toNewDraft = (url, from = firstDraft) => /^\/c\/[0-9a-f-]{36}\?new=?$/.test(url) && !url.startsWith(from.pathname);
  const draftFrames = (await tapHome(page, toNewDraft).catch(() => null)) ?? (await stopFrames(page));
  await unthrottle();
  const draftAt = checkTap(step, "with no chats", draftFrames, toNewDraft);
  console.log(`with no chats: settled at ${draftAt ?? "never"} ms, empty ${describe(emptyFrames(draftFrames))}`);
  const after = (await (await page.request.get(`${origin}/api/chats`)).json()).chats.length;
  step("opening a draft adds no chat row", after === 0, `${after} chats`);
  await shot("empty-workspace");

  const signedOut = await page.context().browser().newContext();
  const anonymous = await signedOut.request.get(`${origin}/`, { maxRedirects: 0 });
  step("signed out, / redirects to /login", anonymous.status() === 307 && anonymous.headers().location?.endsWith("/login"), `${anonymous.status()} ${anonymous.headers().location}`);
  await signedOut.close();
}
