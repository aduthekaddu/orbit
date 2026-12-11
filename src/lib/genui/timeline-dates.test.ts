import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { datePosition, longDate, readTimelineDate, shortDate, type TimelineDate } from "./timeline-dates";

function date(text: string): TimelineDate {
  const read = readTimelineDate(text);
  assert.equal(read.ok, true, `'${text}' was refused`);
  if (!read.ok) throw new Error("unreachable");
  return read.date;
}

const reason = (text: string) => {
  const read = readTimelineDate(text);
  return read.ok ? "ok" : read.reason;
};

test("a day exists in its month, with the leap-year rule", () => {
  assert.equal(reason("2024-02-29"), "ok");
  assert.equal(reason("2023-02-29"), "day");
  assert.equal(reason("2000-02-29"), "ok");
  assert.equal(reason("1900-02-29"), "day");
  assert.equal(reason("2025-04-31"), "day");
  assert.equal(reason("2025-13-01"), "day");
  assert.equal(reason("2025-00"), "day");
  assert.equal(reason("2025-12-00"), "day");
});

test("only YYYY, YYYY-MM and YYYY-MM-DD are dates, with years of up to four digits from -9999 to 9999", () => {
  for (const text of ["1969-7-20", "1969/07/20", "1969-07-20T00:00", " 1969", "July 1969", "", "12345", "1969-07-20-01", "+1969", "1969-007"]) assert.equal(reason(text), "form", `'${text}' read as a date`);
  // A year is written as people write it, as the prototype reads it: 476 is the year 476.
  for (const text of ["0", "0000", "476", "-500", "-9999", "9999", "1969", "1969-07", "0004-02-29"]) assert.equal(reason(text), "ok", `'${text}' refused`);
  assert.equal(reason("-10000"), "form");
});

test("a year is the whole year, a month the whole month, a day one day", () => {
  const year = date("1999");
  const month = date("2024-02");
  const day = date("1999-12-31");
  assert.equal(year.end - year.start, 365);
  assert.equal(date("2000").end - date("2000").start, 366);
  assert.equal(month.end - month.start, 29);
  assert.equal(day.end - day.start, 1);
  // 1999-12-31 sits inside a range that ends with 1999.
  assert.ok(day.start >= date("1990").start && day.end <= year.end, "1999-12-31 is inside 1999");
  assert.equal(date("2000-01-01").start, year.end, "the day after 1999 is 1 January 2000");
  assert.equal(date("1970-01-01").start - date("1969-12-31").start, 1);
  assert.ok(datePosition(date("1969-07")) > datePosition(date("1969-06-30")) && datePosition(date("1969-07")) < datePosition(date("1969-08-01")), "a month sits in its middle");
  assert.equal(date("0").end - date("0").start, 366, "year 0 is a leap year");
});

test("dates read as words from a fixed English table", () => {
  assert.equal(shortDate(date("1961-05-25")), "May 1961");
  assert.equal(shortDate(date("1961-05")), "May 1961");
  assert.equal(shortDate(date("1961")), "1961");
  assert.equal(longDate(date("1967-01-27")), "January 27, 1967");
  assert.equal(longDate(date("1969-07")), "July 1969");
  assert.equal(longDate(date("1972")), "1972");
  assert.equal(longDate(date("-500")), "−500");
});

test("reading a date builds no Date from a string", () => {
  const RealDate = globalThis.Date;
  const built: unknown[] = [];
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args) {
      built.push(args[0]);
      return Reflect.construct(target, args);
    },
    apply(target, self, args) {
      built.push("Date()");
      return Reflect.apply(target, self, args);
    },
  });
  try {
    for (const text of ["1961-05-25", "1969-07", "1972", "2024-02-29", "2023-02-29", "1969-7-20"]) {
      const read = readTimelineDate(text);
      if (read.ok) {
        shortDate(read.date);
        longDate(read.date);
      }
    }
  } finally {
    globalThis.Date = RealDate;
  }
  assert.deepEqual(built, []);
});

test("the same output in every time zone", () => {
  const script = `
    import { readTimelineDate, shortDate, longDate, datePosition } from "./src/lib/genui/timeline-dates.ts";
    const out = ["1961-05-25", "1969-07-20", "1972-12", "2024-02-29", "0", "-500"].map((text) => {
      const read = readTimelineDate(text);
      return read.ok ? [read.date, shortDate(read.date), longDate(read.date), datePosition(read.date)] : read.reason;
    });
    console.log(JSON.stringify(out));
  `;
  const outputs = ["UTC", "Pacific/Kiritimati", "America/Los_Angeles"].map((zone) => execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: { ...process.env, TZ: zone }, encoding: "utf8" }).trim());
  assert.ok(outputs[0].startsWith("[["), `no dates read: ${outputs[0].slice(0, 80)}`);
  assert.equal(outputs[1], outputs[0], "Pacific/Kiritimati differs from UTC");
  assert.equal(outputs[2], outputs[0], "America/Los_Angeles differs from UTC");
});
