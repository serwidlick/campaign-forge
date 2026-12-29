import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [{ commitEventDate, commitEventYear }, { DEFAULT_CALENDAR: calendar }] =
  await loadModule([
    "/src/features/timeline/event-dates.ts",
    "/src/features/timeline/calendar-model.ts",
  ]);

const when = { year: 1490, month: 3, day: 5 };
const until = { year: 1491, month: 3, day: 5 };
const dates = { when, until };

test("a partly typed end year never removes the stored end date", () => {
  let stored = dates;
  for (const text of ["1", "14", "149", "1492"]) {
    const { patch } = commitEventYear(calendar, stored, "until", text);
    stored = { ...stored, ...patch };
    assert.ok(stored.until, `end date lost after "${text}"`);
  }
  assert.deepEqual(stored, { when, until: { ...until, year: 1492 } });
});

test("emptying the end year removes the end date", () => {
  const result = commitEventYear(calendar, dates, "until", "");
  assert.deepEqual(result, { patch: { until: undefined } });
  assert.ok("until" in result.patch);
});

test("an end before the start is refused", () => {
  for (const result of [
    commitEventYear(calendar, dates, "until", "1489"),
    commitEventDate(calendar, dates, "until", { ...when, day: 4 }),
  ]) {
    assert.ok(result.error);
    assert.equal(result.patch, undefined);
  }
  assert.deepEqual(commitEventDate(calendar, dates, "until", when), {
    patch: { until: when },
  });
});

test("a start after the end is refused", () => {
  assert.ok(commitEventYear(calendar, dates, "when", "1500").error);
  const earlier = commitEventYear(calendar, dates, "when", "1400");
  assert.deepEqual(earlier.patch, { when: { ...when, year: 1400 } });
});

test("a range already stored backwards can still be corrected", () => {
  const backwards = { when: until, until: when };
  assert.ok(commitEventYear(calendar, backwards, "when", "1492").patch);
});

test("an emptied or unreadable start year changes nothing", () => {
  assert.ok(commitEventYear(calendar, dates, "when", "").error);
  assert.ok(commitEventYear(calendar, { when }, "when", "").error);
  for (const field of ["when", "until"]) {
    assert.ok(commitEventYear(calendar, dates, field, "", true).error);
    assert.ok(commitEventYear(calendar, dates, field, "14.5").error);
  }
  const blank = { when: null, until: null };
  assert.deepEqual(commitEventYear(calendar, blank, "when", ""), {});
  assert.deepEqual(commitEventYear(calendar, { when }, "until", ""), {});
});

test("removing the start date removes the end date with it", () => {
  assert.deepEqual(commitEventDate(calendar, dates, "when", null), {
    patch: { when: undefined, until: undefined },
  });
});

test("a new end date is built from the start date", () => {
  const result = commitEventYear(calendar, { when }, "until", "1492");
  assert.deepEqual(result.patch, { until: { ...when, year: 1492 } });
});

test("a new end date can be filled in day first", () => {
  const start = { year: 1490, month: 3, day: 20 };
  const pick = (from, next) =>
    commitEventDate(calendar, { when: from }, "until", next).patch?.until;
  // An earlier day means that day of the next month.
  assert.deepEqual(pick(start, { ...start, day: 5 }), {
    year: 1490,
    month: 4,
    day: 5,
  });
  // An earlier month means that month of the next year.
  assert.deepEqual(pick(start, { ...start, month: 1 }), {
    year: 1491,
    month: 1,
    day: 20,
  });
  // The last month rolls into the first of the next year.
  const months = calendar.months.length;
  const late = { year: 1490, month: months, day: 20 };
  assert.deepEqual(pick(late, { ...late, day: 5 }), {
    year: 1491,
    month: 1,
    day: 5,
  });
  // A day or month on or after the start is kept as picked.
  assert.deepEqual(pick(start, { ...start, day: 25 }), { ...start, day: 25 });
  // A typed year is taken as written, so an earlier one is still refused.
  assert.ok(commitEventYear(calendar, { when: start }, "until", "1489").error);
});

test("an end date across a year can be filled in day, month, year", () => {
  const start = { year: 1490, month: 11, day: 20 };
  let stored = { when: start };
  // What the picker sends: the end so far, or the start, with one part new.
  const pick = (part) => {
    const next = { ...(stored.until ?? start), ...part };
    const result = commitEventDate(calendar, stored, "until", next);
    assert.equal(result.error, undefined);
    stored = { ...stored, ...result.patch };
    return stored.until;
  };
  assert.deepEqual(pick({ day: 5 }), { year: 1490, month: 12, day: 5 });
  assert.deepEqual(pick({ month: 1 }), { year: 1491, month: 1, day: 5 });
  const typed = commitEventYear(calendar, stored, "until", "1492");
  assert.deepEqual(typed.patch, { until: { year: 1492, month: 1, day: 5 } });

  // A later day first, then the month.
  stored = { when: start };
  assert.deepEqual(pick({ day: 25 }), { year: 1490, month: 11, day: 25 });
  assert.deepEqual(pick({ month: 1 }), { year: 1491, month: 1, day: 25 });
  // An earlier day in a stored end date moves on a month as well.
  stored = { when: start, until: { ...start, day: 25 } };
  assert.deepEqual(pick({ day: 5 }), { year: 1490, month: 12, day: 5 });
  // A typed year that puts a stored end before the start is refused.
  assert.ok(commitEventYear(calendar, stored, "until", "1489").error);
  stored = { when: start, until: { year: 1491, month: 1, day: 5 } };
  assert.ok(commitEventYear(calendar, stored, "until", "1490").error);
});
