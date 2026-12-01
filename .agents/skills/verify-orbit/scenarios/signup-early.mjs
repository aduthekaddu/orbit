import { eventually } from "../../../../src/lib/eventually.mjs";

const SIGN_UP = "**/api/auth/sign-up/email";

export const firstRun = true;

export default async function signupEarly({ page, origin, step, shot }) {
  const heldScripts = [];
  let holding = true;
  let sent = null;
  await page.route("**/_next/static/**/*.js", (route) => (holding ? heldScripts.push(route) : route.continue()));
  // The refused signup keeps the instance on its first run, so the sandbox stays usable for drive signup.
  await page.route(SIGN_UP, (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ code: "VERIFY_REFUSED", message: "Signup refused by verify" }),
    });
  });

  await page.goto(`${origin}/login`, { waitUntil: "commit" });
  await page.getByLabel("Name").fill("Early Verify");
  step("a first visit to /login opens Create account", new URL(page.url()).pathname === "/signup", `url is ${page.url()}`);
  await page.getByLabel("Email").fill("early@orbit.local");
  await page.getByLabel("Password").fill("typed-before-scripts");
  const button = page.getByRole("button", { name: "Create account" });
  step("Create account is disabled until the page's scripts run", await button.isDisabled());
  await shot("typed-before-scripts");

  holding = false;
  for (const route of heldScripts.splice(0)) await route.continue().catch(() => {});
  await button.click({ timeout: 15_000 });
  await eventually(() => sent, Boolean, { timeoutMs: 10_000, what: "the signup request typed before the scripts ran" }).catch(() => {});
  step(
    "text typed before the scripts ran is sent",
    sent?.name === "Early Verify" && sent?.email === "early@orbit.local" && sent?.password === "typed-before-scripts",
    `name sent: ${JSON.stringify(sent?.name ?? null)}, email sent: ${JSON.stringify(sent?.email ?? null)}`,
  );
  await page.getByRole("alert").filter({ hasText: "Signup refused by verify" }).waitFor({ timeout: 5_000 }).catch(() => {});
  const kept = await page.getByLabel("Email").inputValue();
  await shot("refused");
  step("the typed email stays in the field after a refused signup", kept === "early@orbit.local", `field holds ${JSON.stringify(kept)}`);
  step("the first-run form has no Sign in link", (await page.getByRole("link", { name: "Sign in", exact: true }).count()) === 0);
}
