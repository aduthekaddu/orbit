// Size audits the design scenarios share (design-primitives, design-shell, and the thread and composer stages). Each
// function runs in the page through `page.evaluate`, so it uses nothing from its module.

// Runs in the page: primitives that clip their text, overlap one another or run past the window, and a page that
// scrolls sideways.
export function auditPrimitives() {
  const problems = [];
  const width = innerWidth;
  if (document.documentElement.scrollWidth > width + 0.5) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth} in ${width})`);
  const slots = ["button", "toggle-group", "toggle-group-item", "switch", "select-trigger", "input", "label", "kbd", "dialog-content"];
  // With a dialog open, the page behind its scrim is out of reach, so only the dialog counts.
  const dialog = document.querySelector('[data-slot="dialog-content"], [data-slot="sheet-content"]');
  const selector = slots.map((slot) => `[data-slot="${slot}"]`).join(",");
  const nodes = (dialog ? [dialog, ...dialog.querySelectorAll(selector)] : [...document.querySelectorAll(selector)]).filter((node) => node.checkVisibility() && node.getClientRects().length);
  const name = (node) => `${node.dataset.slot} "${(node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 24)}"`;
  for (const node of nodes) {
    const box = node.getBoundingClientRect();
    if (box.left < -0.5 || box.right > width + 0.5) problems.push(`${name(node)} runs past the window (${Math.round(box.left)} to ${Math.round(box.right)})`);
    if (node.dataset.slot === "dialog-content" && (box.top < -0.5 || box.bottom > innerHeight + 0.5)) problems.push(`${name(node)} runs past the window (${Math.round(box.top)} to ${Math.round(box.bottom)} tall)`);
    if (["button", "toggle-group-item", "label", "kbd", "select-trigger"].includes(node.dataset.slot)) {
      const ellipsis = [node, ...node.querySelectorAll("*")].some((child) => getComputedStyle(child).textOverflow === "ellipsis");
      if (!ellipsis && node.scrollWidth > node.clientWidth + 1) problems.push(`${name(node)} clips its text (${node.scrollWidth} in ${node.clientWidth})`);
    }
  }
  // A settings row keeps its label and its control inside it and apart: beside each other when they fit, stacked when not.
  if (!dialog) {
    for (const label of document.querySelectorAll('[data-slot="label"][id$="-label"]')) {
      const row = label.parentElement;
      if (!row || !label.checkVisibility()) continue;
      const control = label.nextElementSibling;
      if (row.scrollWidth > row.clientWidth + 1) problems.push(`the row "${label.textContent.trim()}" overflows (${row.scrollWidth} in ${row.clientWidth})`);
      if (!control) continue;
      const [a, b] = [label.getBoundingClientRect(), control.getBoundingClientRect()];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) problems.push(`the row "${label.textContent.trim()}" lays its label over its control`);
      if (b.left < row.getBoundingClientRect().left - 0.5 || b.right > row.getBoundingClientRect().right + 0.5) problems.push(`the row "${label.textContent.trim()}" runs its control out of the row (${Math.round(b.left)} to ${Math.round(b.right)})`);
    }
  }
  const controls = nodes.filter((node) => ["button", "toggle-group", "switch", "select-trigger", "input"].includes(node.dataset.slot));
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const [a, b] = [controls[i], controls[j]];
      if (a.contains(b) || b.contains(a)) continue;
      const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
      const x = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (x > 1 && y > 1) problems.push(`${name(a)} overlaps ${name(b)}`);
    }
  }
  return problems;
}

// Runs in the page: a floating part that runs past the window or clips one of its rows, and a page that scrolls sideways.
export function auditFloating(selector) {
  const problems = [];
  const part = document.querySelector(selector);
  if (!part) return [`no ${selector}`];
  const box = part.getBoundingClientRect();
  if (box.left < -0.5 || box.right > innerWidth + 0.5 || box.top < -0.5 || box.bottom > innerHeight + 0.5) problems.push(`runs past the window (${Math.round(box.left)},${Math.round(box.top)} to ${Math.round(box.right)},${Math.round(box.bottom)} in ${innerWidth}x${innerHeight})`);
  for (const row of part.querySelectorAll('[role="menuitem"], [role="option"]')) {
    if (row.scrollWidth > row.clientWidth + 1) problems.push(`clips "${row.textContent.trim().slice(0, 24)}" (${row.scrollWidth} in ${row.clientWidth})`);
  }
  if (part.scrollWidth > part.clientWidth + 1) problems.push(`scrolls sideways (${part.scrollWidth} in ${part.clientWidth})`);
  if (document.documentElement.scrollWidth > innerWidth + 0.5) problems.push("the page scrolls sideways");
  return problems;
}
