import assert from "node:assert/strict";
import test from "node:test";
import { PercentForm } from "./percent-form";

const makeRng = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
};

const spans = (form: PercentForm, text: string) => {
  const found: string[] = [];
  form.forEachMatch(text, (at, length) => found.push(`${at}+${length}`));
  return found;
};

test("property: the automaton finds the matches that the pattern finds, whatever way each character is written", () => {
  const alphabet = [..."abcdefgh01 +/=&%é🔑-_.~!*'()ABCDEF"];
  const started = performance.now();
  let trials = 0;
  let matching = 0;
  for (const seed of [11, 22, 33]) {
    const rng = makeRng(seed);
    const pick = <T,>(items: readonly T[]) => items[Math.floor(rng() * items.length)]!;
    for (let trial = 0; trial < 400; trial++) {
      const pool = [...alphabet];
      const key = Array.from({ length: 4 + Math.floor(rng() * 9) }, () => pool.splice(Math.floor(rng() * pool.length), 1)[0]).join("");
      const write = (ch: string) => {
        const bytes = Array.from(Buffer.from(ch, "utf8"));
        const hex = (byte: number) => (rng() < 0.5 ? byte.toString(16).padStart(2, "0") : byte.toString(16).padStart(2, "0").toUpperCase());
        const kind = Math.floor(rng() * 5);
        if (kind === 0) return ch === " " && rng() < 0.5 ? "+" : ch;
        if (kind === 1) return bytes.map((byte) => `%${hex(byte)}`).join("");
        if (kind === 2) return bytes.map((byte) => `%25${hex(byte)}`).join("");
        if (kind === 3 && ch === " ") return `%${hex(0x2b)}`;
        return ch;
      };
      const noise = ["", "%", "%4", "100%", "x", "%25", "+", " ", "%2"];
      let text = "";
      for (let part = 0; part < 1 + Math.floor(rng() * 4); part++) {
        text += pick(noise);
        if (rng() < 0.8) {
          const cut = rng() < 0.3 ? Math.floor(rng() * key.length) : key.length;
          text += Array.from(key).slice(0, cut || key.length).map(write).join("");
        }
      }
      const direct = new PercentForm(key, Infinity);
      const automaton = new PercentForm(key, 0);
      const expected = spans(direct, text);
      assert.deepEqual(spans(automaton, text), expected, `key ${JSON.stringify(key)} text ${JSON.stringify(text)}`);
      assert.equal(automaton.test(text), expected.length > 0, `test(): key ${JSON.stringify(key)} text ${JSON.stringify(text)}`);
      trials++;
      if (expected.length > 0) matching++;
    }
  }
  assert.ok(matching > trials / 3, `${matching} of ${trials} trials held a match`);
  console.log(`percent-form property: ${trials} trials, ${matching} with a match, ${(performance.now() - started).toFixed(0)} ms`);
});
