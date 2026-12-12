import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { invalidCalendarDates, compareDates } = await loadModule(
  "/src/features/timeline/calendar-model.ts",
);
test("shorter or removed months identify every affected date without changing the entries", () => {
  const months = [
    { name: "Dawn", days: 28 },
    { name: "Dusk", days: 30 },
  ];
  const last = { year: 1, month: 1, day: 30 },
    other = { year: 1, month: 2, day: 2 };
  const entries = [
    { type: "event", when: last, until: other },
    { type: "event", until: last },
    { type: "session", worldDate: last },
    { type: "journal", worldDate: last },
    { type: "character", worldDate: last },
  ];
  assert.deepEqual(
    invalidCalendarDates({ months }, entries).map((x) => x.field),
    ["when", "until", "worldDate", "worldDate"],
  );
  assert.equal(
    invalidCalendarDates({ months: months.slice(0, 1) }, entries).length,
    5,
  );
  assert.equal(
    invalidCalendarDates(
      { months: months.map((m) => ({ ...m, days: 30 })) },
      entries,
    ).length,
    0,
  );
  assert.equal(last.day, 30);
  assert.ok(compareDates({ months }, { ...last, day: 28 }, other) < 0);
});
