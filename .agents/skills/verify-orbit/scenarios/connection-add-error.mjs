// Run on a fresh launch without a mock connection so the draft opens first run.
export default async function connectionAddError({ page, origin, step, shot }) {
  const endpoint = `${origin}/api/connections`;
  const button = (root, name) => root.getByRole("button", { name, exact: true });

  async function rejectAddress(place, panel) {
    await button(panel, "OpenAI-compatible").click();
    if (place === "first-run") await button(panel, "Add a name").click();
    await panel.getByLabel("Name", { exact: true }).fill("Example");
    await panel.getByLabel("Server address").fill("ftp://example.invalid/v1");
    await panel.getByLabel("API key").fill("test-key-not-real");

    const submitted = page.waitForResponse((res) => res.url() === endpoint && res.request().method() === "POST");
    await button(panel, "Add").click();
    const response = await submitted;
    step(`${place} rejects the address with HTTP 400`, response.status() === 400, `HTTP ${response.status()}`);
    const alert = panel.getByRole("alert");
    await alert.waitFor();
    const message = await alert.innerText();
    await shot(place, panel);
    step(`${place} shows the server error`, message === (await response.json()).error, message);
    step(`${place} names the fields on the form`, message === "Check the name, server address, and API key.", message);
    const list = await page.request.get(endpoint);
    const connections = await list.json();
    step(`${place} leaves zero connections`, list.ok() && Array.isArray(connections) && connections.length === 0, `HTTP ${list.status()}, count ${connections.length}`);
  }

  await page.goto(origin);
  await rejectAddress("first-run", page.getByRole("region", { name: "Add connection" }));
  await page.goto(`${origin}/settings#connections`);
  await button(page.getByRole("region", { name: "Connections" }), "Add").click();
  await rejectAddress("settings-add", page.getByRole("dialog", { name: "Add connection" }));
}
