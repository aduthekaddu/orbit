import assert from "node:assert/strict";

const origin = `http://127.0.0.1:${process.env.ORBIT_VERIFY_PORT}`;
const signIn = await fetch(`${origin}/api/auth/sign-in/email`, {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ email: "verify@orbit.local", password: "orbit-verify-pass" }),
});
assert.equal(signIn.status, 200, "sign in to the verify account");
const cookie = signIn.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
await signIn.body?.cancel();
assert.ok(cookie, "sign-in response sets a session cookie");

const created = await fetch(`${origin}/api/chats`, { method: "POST", headers: { origin, cookie } });
assert.ok(created.ok, `create a chat (HTTP ${created.status})`);
const { id } = await created.json();
assert.ok(id, "chat creation returns an ID");

let failures = 0;
function check(name, ok, detail) {
  console.log(ok ? `PASS ${name}` : `FAIL ${name} (${detail})`);
  if (!ok) failures += 1;
}

const login = await fetch(`${origin}/login`);
const script = (await login.text()).match(/\/_next\/static\/[^"']+\.js/)?.[0];
assert.ok(script, "the login page references a static script");

const page = ["frame-src 'none'", "frame-ancestors 'none'"];
const unusedToken = "A".repeat(43);
const sharePage = `/s/${unusedToken}`;
const responses = [
  { path: "/login", label: "login page", status: 200, frame: page },
  { path: "/admin", label: "admin page", status: 200, cookie, frame: page },
  { path: "/admin", label: "signed-out admin page", status: 307, frame: page, location: "/login" },
  { path: "/invite/fixture-token", label: "invalid invite page", status: 200, frame: page, invite: true },
  { path: "/invite/fixture-token", label: "signed-in invite page", status: 307, cookie, frame: page, invite: true, location: "/" },
  { path: `/c/${id}`, label: "chat page", status: 200, cookie, frame: page },
  { path: "/response-headers-missing-page", label: "missing page", status: 404, cookie },
  { path: "/api/chats", label: "signed-in API", status: 200, cookie },
  { path: "/api/chats", label: "signed-out API", status: 401 },
  { path: script, label: "static script", status: 200 },
  { path: sharePage, label: "unused share page", status: 404, share: true, frame: [
    `frame-src ${origin}${sharePage}/frame/`, "frame-ancestors 'none'",
  ] },
  { path: `${sharePage}/frame/0`, label: "unused share frame", status: 404, share: true, frame: [
    "default-src 'none'", "connect-src 'none'", "sandbox allow-scripts", "frame-ancestors 'self'",
  ] },
];

for (const response of responses) {
  const { path, label, status, frame } = response;
  const { headers, status: actualStatus, body } = await fetch(origin + path, {
    headers: response.cookie ? { cookie: response.cookie } : {},
    redirect: "manual",
  });
  await body?.cancel();
  check(`${label} returns HTTP ${status}`, actualStatus === status, `got ${actualStatus}`);
  if (response.location) {
    const location = headers.get("location");
    check(`${label} redirects to ${response.location}`, location !== null && new URL(location, origin).pathname === response.location, `got ${location}`);
  }
  for (const [name, expected] of Object.entries({
    "x-content-type-options": "nosniff",
    "referrer-policy": response.invite || response.share ? "no-referrer" : "same-origin",
    ...(response.invite ? { "cache-control": "no-store" } : {}),
    ...(response.share ? { "x-robots-tag": "noindex, nofollow" } : {}),
    "x-powered-by": null,
    ...(frame ? { "x-frame-options": response.share ? null : "DENY" } : {}),
  })) {
    const actual = headers.get(name);
    check(`${label}: ${name} = ${expected ?? "absent"}`, actual === expected, `got ${actual ?? "absent"}`);
  }
  if (response.share) {
    check(`${label}: no-store`, /\bno-store\b/.test(headers.get("cache-control") ?? ""), "missing no-store");
    check(`${label}: no session refresh`, headers.getSetCookie().length === 0, "unexpected Set-Cookie");
  }
  if (!frame) continue;
  const csp = headers.get("content-security-policy");
  const directives = csp?.split(";").map(directive => directive.trim()) ?? [];
  check(`${label}: CSP includes ${frame.join(", ")}`, frame.every(directive => directives.includes(directive)), csp ?? "no CSP");
}

if (failures) process.exitCode = 1;
