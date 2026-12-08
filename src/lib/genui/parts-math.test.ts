import assert from "node:assert/strict";
import { test } from "node:test";
import { partsModel, partWidths } from "./parts-math";

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

test("shares are whole percents that add to 100, for twenty random sets", () => {
  const random = seeded(7);
  for (let run = 0; run < 20; run++) {
    const count = 2 + Math.floor(random() * 11);
    const items = Array.from({ length: count }, (_, i) => ({ label: `Part ${i}`, value: Math.round(random() * 100_000) / 100 }));
    if (items.every((item) => item.value === 0)) items[0].value = 1;
    const total = random() < 0.5 ? undefined : items.reduce((sum, item) => sum + item.value, 0) * (1 + random());
    const model = partsModel(items, total);
    const sum = model.parts.reduce((acc, part) => acc + part.percent, 0);
    assert.equal(sum, 100, `run ${run}: shares add to ${sum}: ${model.parts.map((part) => part.shareText).join(", ")}`);
    for (const part of model.parts) assert.ok(Number.isInteger(part.percent));
  }
});

test("parts are ordered by size, largest first, with ties in input order", () => {
  const model = partsModel([{ label: "B", value: 2 }, { label: "A", value: 5 }, { label: "C", value: 2 }]);
  assert.deepEqual(model.parts.map((part) => part.label), ["A", "B", "C"]);
});

test("the budget's shares add to 100 by largest remainder", () => {
  const items = [["Rent", 1200], ["Food", 450], ["Transport", 180], ["Savings", 500], ["Fun", 250], ["Utilities", 160], ["Other", 460]].map(([label, value]) => ({ label: String(label), value: Number(value) }));
  const model = partsModel(items, 3200);
  assert.deepEqual(model.parts.map((part) => `${part.label} ${part.shareText}`), ["Rent 37%", "Savings 16%", "Other 14%", "Food 14%", "Fun 8%", "Transport 6%", "Utilities 5%"]);
});

test("a tiny part shows <1%, and a zero part draws no segment", () => {
  const model = partsModel([{ label: "Big", value: 999 }, { label: "Tiny", value: 0.4 }, { label: "Zero", value: 0 }]);
  const tiny = model.parts.find((part) => part.label === "Tiny");
  const zero = model.parts.find((part) => part.label === "Zero");
  assert.equal(tiny?.shareText, "<1%");
  assert.equal(tiny?.drawn, true);
  assert.equal(zero?.drawn, false);
  assert.equal(zero?.shareText, "0%");
});

test("a total above the sum adds Not assigned for the rest", () => {
  const model = partsModel([{ label: "Rent", value: 1200 }, { label: "Food", value: 450 }], 3200);
  const rest = model.parts.at(-1);
  assert.equal(rest?.label, "Not assigned");
  assert.equal(rest?.rest, true);
  assert.equal(rest?.value, 1550);
  assert.equal(model.total, 3200);
  assert.equal(model.parts.reduce((acc, part) => acc + part.percent, 0), 100);
});

test("sums are exact on cents: 0.1 + 0.2 parts of 0.3 leave nothing unassigned", () => {
  const model = partsModel([{ label: "A", value: 0.1 }, { label: "B", value: 0.2 }], 0.3);
  assert.equal(model.parts.some((part) => part.rest), false);
});

test("every unassigned cent counts: two parts of 0.25 in a total of 1 leave half of it not assigned", () => {
  const model = partsModel([{ label: "A", value: 0.25 }, { label: "B", value: 0.25 }], 1);
  assert.deepEqual(model.parts.map((part) => `${part.label} ${part.shareText}`), ["A 25%", "B 25%", "Not assigned 50%"]);
});

test("a remainder too small to show leaves the parts as the whole, and their shares add to 100", () => {
  const model = partsModel([{ label: "A", value: 1066.63 }, { label: "B", value: 1066.63 }, { label: "C", value: 1066.64 }], 3200);
  assert.equal(model.parts.length, 3);
  assert.equal(model.parts.reduce((sum, part) => sum + part.percent, 0), 100);
});

test("a part too small for a cent still shows <1%", () => {
  const model = partsModel([{ label: "Big", value: 100 }, { label: "Speck", value: 0.001 }]);
  assert.equal(model.parts.find((part) => part.label === "Speck")?.shareText, "<1%");
});

test("the drawn parts fill the bar whether the parts sum to the total or miss it within the slack", () => {
  for (const sum of [100, 99.6, 100.4]) {
    const model = partsModel([{ label: "A", value: sum - 50 }, { label: "B", value: 30 }, { label: "C", value: 20 }], 100);
    const avail = 600;
    const widths = partWidths(model.parts, model.total, avail);
    const drawn = widths.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(drawn - avail) <= 0.5, `sum ${sum}: drawn ${drawn} of ${avail}`);
    assert.ok(widths.every((w) => w <= avail), `sum ${sum}: a part is wider than the bar`);
  }
});
