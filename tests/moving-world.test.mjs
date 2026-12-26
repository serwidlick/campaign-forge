import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

// The GM screen registers its custom elements as it loads.
globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { define() {}, get() {} };

const [
  model,
  actions,
  cal,
  arrival,
  { ClockPanel },
  { WorldReview },
  { TimelineList },
  { ElementEditorFor },
  { useTableStore },
  { storage, store },
] = await loadModule([
  "/src/features/factions/clock-model.ts",
  "/src/features/factions/world-actions.ts",
  "/src/features/timeline/calendar-model.ts",
  "/src/features/map/arrival.ts",
  "/src/features/factions/ClockPanel.tsx",
  "/src/features/timeline/WorldReview.tsx",
  "/src/features/timeline/TimelineList.tsx",
  "/src/features/bible/ElementEditorFor.tsx",
  "/src/stores/table-store.ts",
  "/tests/store-fixture.mjs",
]);

const d = (year, month, day) => ({ year, month, day });
// 3, 20 and 45 days: no month is like the next, and a year has 68.
const MONTHS = [
  { name: "Dark", days: 3 },
  { name: "Thaw", days: 20 },
  { name: "High Sun", days: 45 },
];
const calendar = (today, months = MONTHS) => ({
  name: "Odd",
  weekdays: [],
  months,
  eras: [],
  today,
  moons: 2,
});
const page = (type, id, fields = {}) => ({
  id,
  type,
  name: id,
  tags: [],
  links: [],
  version: "1",
  ...fields,
});
const smugglers = page("faction", "smugglers", { name: "Salt Smugglers" });
const clock = (fields = {}) => ({
  id: "watch",
  owner: { type: "faction", id: "smugglers" },
  name: "Buy the harbour watch",
  size: 6,
  value: 2,
  every: 10,
  through: d(1, 1, 1),
  ...fields,
});
const read = (fields) => model.readClocks([clock(fields)]).clocks[0];
const due = (today, fields, months) =>
  model.clockDue(
    cal.readCalendar({ calendar: calendar(today, months) }),
    read(fields),
  );
const review = (campaign, elements = [smugglers], trash = []) =>
  model.reviewWorld(campaign, elements, trash);
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

// ---- Arithmetic ---------------------------------------------------------------

test("segments fall due over uneven months, years and year zero", () => {
  assert.equal(due(d(1, 2, 7), {}), null, "nine days");
  // Day 11 of the year is 8 Thaw.
  let one = due(d(1, 2, 8), {});
  assert.deepEqual([one.passed, one.segments, one.through], [1, 1, d(1, 2, 8)]);
  // 90 days: nine intervals, but only four segments left. The fourth fell
  // 40 days in, and counting still moves through all nine.
  const jump = due(d(2, 2, 20), {});
  assert.equal(
    cal.compareDates(
      cal.readCalendar({ calendar: calendar(null) }),
      d(2, 2, 20),
      d(1, 1, 1),
    ),
    90,
  );
  assert.deepEqual([jump.passed, jump.segments], [9, 4]);
  assert.deepEqual(jump.dateOf(4), d(1, 3, 18));
  assert.deepEqual(jump.dateOf(1), d(1, 2, 8));
  assert.deepEqual(jump.through, d(2, 2, 20));
  // Leftover days stay for the next review.
  assert.deepEqual(due(d(1, 2, 15), {}).through, d(1, 2, 8));
  // From year -1 through year 0.
  one = due(d(0, 1, 2), { through: d(-1, 3, 37), every: 5 });
  assert.deepEqual([one.passed, one.through], [2, d(0, 1, 2)]);
});

test("a clock that is full, has no interval or no date never falls due", () => {
  const today = d(9, 1, 1);
  assert.equal(due(today, { value: 6 }), null);
  assert.equal(due(today, { every: undefined, through: undefined }), null);
  assert.equal(due(today, { through: undefined }), null);
  assert.equal(due(null, {}), null);
  // Counted beyond today, after the date went back.
  assert.equal(due(d(1, 1, 1), { through: d(1, 2, 8) }), null);
});

test("a changed interval keeps the counted date, and shortened months clamp it", () => {
  const cald = d(1, 2, 8);
  const faster = model.withFields(
    clock(),
    { name: "x", size: 6, every: 5, outcome: "" },
    cald,
  );
  assert.deepEqual(faster.through, d(1, 1, 1));
  assert.equal(due(cald, faster).passed, 2);
  // A new interval starts today; taking it away forgets the date.
  const { every: _e, through: _t, ...byHand } = clock();
  const started = model.withFields(
    byHand,
    { name: "x", size: 6, every: 5, outcome: "" },
    cald,
  );
  assert.deepEqual(started.through, cald);
  const stopped = model.withFields(
    clock(),
    { name: "x", size: 6, every: null, outcome: "" },
    cald,
  );
  assert.ok(!("every" in stopped) && !("through" in stopped));
  // 45 High Sun no longer exists once the month has 30 days.
  const short = [MONTHS[0], MONTHS[1], { name: "High Sun", days: 30 }];
  const clamped = due(d(2, 2, 7), { through: d(1, 3, 45) }, short);
  assert.deepEqual([clamped.passed, clamped.through], [1, d(2, 2, 7)]);
});

test("back and forward again never proposes a segment twice", () => {
  const campaign = {
    calendar: calendar(d(1, 2, 8)),
    clocks: [clock({ value: 3, through: d(1, 2, 8) })],
    worldReview: { through: d(1, 2, 8) },
  };
  const back = {
    ...campaign,
    ...model.moveDatePatch(campaign, [], d(1, 1, 1)),
  };
  assert.equal(review(back).rows.length, 0);
  assert.deepEqual(back.worldReview.through, d(1, 2, 8));
  const again = { ...back, ...model.moveDatePatch(back, [], d(1, 2, 17)) };
  assert.equal(review(again).rows.length, 0);
  const past = { ...again, ...model.moveDatePatch(again, [], d(1, 2, 18)) };
  assert.equal(review(past).rows[0].due.passed, 1);
});

test("the calendar has no leap rule, so every year counts the same", () => {
  // Leap rules are not part of the campaign calendar: an extra key is kept
  // when the date moves and does not change any year's length.
  const withLeap = { ...calendar(d(4, 1, 1)), leap: { every: 4 } };
  const c = cal.readCalendar({ calendar: withLeap });
  for (const year of [-4, 0, 4, 100])
    assert.equal(cal.compareDates(c, d(year + 1, 1, 1), d(year, 1, 1)), 68);
  const patch = model.moveDatePatch({ calendar: withLeap }, [], d(4, 1, 2));
  assert.deepEqual(patch.calendar, { ...withLeap, today: d(4, 1, 2) });
});

// ---- Due events ---------------------------------------------------------------

test("events between the last review and today come due once", () => {
  const event = (id, when) => page("event", id, { when });
  const elements = [
    event("before", d(1, 1, 3)),
    event("on-the-day", d(1, 2, 1)),
    event("fair", d(1, 2, 5)),
    event("today", d(1, 2, 8)),
    event("later", d(1, 2, 9)),
    event("no-day", { year: 1, month: 2 }),
    event("no-date", undefined),
    page("session", "played", { worldDate: d(1, 2, 5), when: d(1, 2, 5) }),
  ];
  const old = { calendar: calendar(d(1, 2, 1)) };
  // Until Move date is used, years of old events are not brought up.
  assert.equal(
    review({ ...old, calendar: calendar(d(9, 1, 1)) }, elements).rows.length,
    0,
  );
  let campaign = { ...old, ...model.moveDatePatch(old, elements, d(1, 2, 8)) };
  assert.deepEqual(campaign.worldReview, { through: d(1, 2, 1) });
  const names = (c, list = elements) => review(c, list).rows.map((r) => r.key);
  assert.deepEqual(names(campaign), ["fair", "today"]);
  // Moving on before reviewing keeps them.
  campaign = {
    ...campaign,
    ...model.moveDatePatch(campaign, elements, d(1, 2, 9)),
  };
  assert.deepEqual(names(campaign), ["fair", "today", "later"]);
  const c = cal.readCalendar(campaign);
  const keep = (id) => {
    const row = review(campaign, elements).rows.find((r) => r.key === id);
    campaign = {
      ...campaign,
      worldReview: model.withKept(campaign.worldReview, row, c, elements),
    };
  };
  keep("today");
  assert.deepEqual(names(campaign), ["fair", "later"]);
  // Kept on one date: on another it is news again.
  const moved = elements.map((e) =>
    e.id === "today" ? { ...e, when: d(1, 2, 7) } : e,
  );
  assert.deepEqual(names(campaign, moved), ["fair", "today", "later"]);
  keep("fair");
  keep("later");
  // The last one brings the review up to date, and its list is dropped.
  assert.deepEqual(campaign.worldReview, { through: d(1, 2, 9) });
  // With nothing due, moving the date is already the whole review.
  assert.deepEqual(
    model.moveDatePatch(campaign, elements, d(1, 3, 1)).worldReview,
    { through: d(1, 3, 1) },
  );
});

test("events a clock wrote are never due, and unknown review keys survive", () => {
  const elements = [page("event", "made", { when: d(1, 2, 5) })];
  const campaign = {
    calendar: calendar(d(1, 2, 8)),
    worldReview: {
      through: d(1, 1, 1),
      seen: [{ event: "made" }, "odd", { note: 1 }],
      later: { a: 1 },
    },
  };
  assert.equal(review(campaign, elements).rows.length, 0);
  const next = model.moveDatePatch(campaign, elements, d(1, 2, 9)).worldReview;
  assert.deepEqual(next, {
    through: d(1, 2, 9),
    seen: ["odd", { note: 1 }],
    later: { a: 1 },
  });
  // Damage is reported and never written over.
  const damaged = { calendar: calendar(d(1, 2, 8)), worldReview: "broken" };
  assert.ok(review(damaged).review.damaged);
  assert.ok(!("worldReview" in model.moveDatePatch(damaged, [], d(1, 2, 9))));
  assert.throws(() => model.writableReview("broken"));
});

// ---- The stored list ----------------------------------------------------------

test("unreadable, repeated and other kinds of clock are kept and counted", () => {
  const raw = [
    "text",
    clock({ id: "bad", size: 0 }),
    clock({ id: "twin" }),
    clock({ id: "twin" }),
    clock({ id: "quest", owner: { type: "quest", id: "q" } }),
    clock({ future: { a: 1 } }),
  ];
  const list = model.readClocks(raw);
  assert.deepEqual(
    [list.clocks.map((c) => c.id), list.unreadable, list.foreign],
    [["watch"], 4, 1],
  );
  const next = model.withClock(raw, list.clocks[0], (c) =>
    model.withValue(c, 3, null),
  );
  assert.deepEqual(next, raw.with(5, { ...raw[5], value: 3 }));
  assert.deepEqual(
    model.withClock(raw, list.clocks[0], () => null),
    raw.slice(0, 5),
  );
  assert.throws(() => model.withNewClock({ broken: 1 }, {}), /campaign\.json/);
  assert.deepEqual(model.readClocks({}).unreadable, 1);
  // A form saves what was changed in it, and keeps what others changed.
  const [seen] = list.clocks;
  const was = model.fieldsOf(seen);
  const typed = { ...was, name: "Mine" };
  assert.deepEqual(model.mergeFields(was, typed, { ...was, size: 8 }), {
    fields: { ...was, name: "Mine", size: 8 },
    clash: null,
  });
  assert.equal(model.mergeFields(was, typed, typed).clash, null);
  const theirs = { ...was, name: "Theirs", every: null };
  assert.equal(
    model.mergeFields(was, { ...typed, every: 3 }, theirs).clash,
    "the name “Theirs”, no interval",
  );
  // Somebody else changed the clock the GM was looking at.
  assert.throws(
    () =>
      model.withClock(
        raw.with(5, clock({ value: 5 })),
        list.clocks[0],
        (c) => c,
      ),
    /changed somewhere else/,
  );
});

test("a full clock keeps its date until it is reset", () => {
  const today = d(1, 2, 8);
  const full = model.withValue(clock(), 6, today);
  assert.deepEqual(full.completed, today);
  const reset = model.withReset({ ...full, event: "e" }, today);
  assert.deepEqual(
    [reset.value, reset.through, "completed" in reset, "event" in reset],
    [0, today, false, false],
  );
});

test("clocks follow their page through deletion and a change of kind", () => {
  const campaign = {
    calendar: calendar(d(1, 2, 8)),
    clocks: [
      clock(),
      clock({ id: "hand", every: undefined, through: undefined }),
    ],
  };
  const live = review(campaign);
  assert.deepEqual([live.rows.length, live.byHand.length], [1, 1]);
  for (const [elements, trash] of [
    [[], [smugglers]],
    [[{ ...smugglers, type: "quest" }], []],
  ]) {
    const hidden = review(campaign, elements, trash);
    assert.deepEqual(
      [hidden.rows.length, hidden.byHand.length, hidden.waiting],
      [0, 0, 2],
    );
  }
  assert.equal(review(campaign, [], []).missing.length, 2);
});

test("the event says what happened, and its public section starts empty", () => {
  const owner = { id: "smugglers", name: "Salt [old] Smugglers" };
  const draft = model.draftEvent(
    read({ outcome: "The watch is theirs" }),
    owner,
    1,
    d(1, 2, 8),
  );
  assert.equal(draft.name, "Salt [old] Smugglers: Buy the harbour watch");
  assert.equal(
    model.eventBody(draft.text),
    "## What happened\n\n[Salt \\[old\\] Smugglers](cf://element/smugglers): Buy the harbour watch moved from 2 to 3 of 6.\n\n## Players know\n",
  );
  const filled = model.draftEvent(
    read({ outcome: "The watch is theirs" }),
    owner,
    4,
    null,
  );
  assert.equal(filled.name, "The watch is theirs");
  const c = cal.readCalendar({ calendar: calendar(d(1, 2, 8)) });
  assert.ok(model.draftProblem(c, { ...draft, when: d(1, 2, 9) }));
  assert.equal(model.draftProblem(c, draft), null);
});

test("rescheduling keeps an event's length and leaves an odd end alone", () => {
  const c = cal.readCalendar({ calendar: calendar(null) });
  assert.deepEqual(
    model.rescheduled(
      c,
      { when: { ...d(1, 1, 2), hour: 9 }, until: d(1, 2, 1) },
      d(1, 2, 20),
    ),
    { when: { ...d(1, 2, 20), hour: 9 }, until: d(1, 3, 2) },
  );
  assert.deepEqual(
    model.rescheduled(c, { when: d(1, 1, 2), until: { year: 1 } }, d(1, 2, 1)),
    { when: d(1, 2, 1) },
  );
});

test("an arrival counts whole days from the distance, not its text", () => {
  assert.equal(arrival.travelDays(5, 24), 0, "the same day");
  assert.equal(arrival.travelDays(24, 24), 1);
  // Shown as "1 day" and "10 days" by the map.
  assert.equal(arrival.travelDays(24.1, 24), 2);
  assert.equal(arrival.travelDays(245, 24), 11);
  assert.equal(arrival.travelDays(0.3 * 3, 0.3), 3, "decimal scales");
  assert.equal(arrival.travelDays(1e12, 1), null);
  const c = cal.readCalendar({ calendar: calendar(null) });
  assert.deepEqual(arrival.arrivalDate(c, d(1, 3, 45), 48, 24), d(2, 1, 2));
});

// ---- Saving -------------------------------------------------------------------

/** A host that keeps one campaign and checks like the Rust side does. */
async function host(t, { campaign, elements = [smugglers] }) {
  const world = {
    campaign: { id: "c", path: "/c", name: "C", ...plain(campaign) },
    elements: plain(elements),
    writes: [],
    /** Set to drop the reply of the next matching command. */
    lose: null,
  };
  const reply = (command, value) => {
    if (world.lose === command) {
      world.lose = null;
      throw new Error("The connection was lost.");
    }
    return plain(value);
  };
  const same = model.sameJson;
  const fakes = {
    getCampaign: async () => plain(world.campaign),
    listElements: async () => plain(world.elements),
    listTrash: async () => [],
    readElement: async (id) =>
      plain(world.elements.find((e) => e.id === id)) ??
      Promise.reject(new Error("not found")),
    updateCampaign: async ({ extra, expected }) => {
      for (const key of Object.keys(extra))
        if (!same(world.campaign[key], expected[key]))
          throw new Error(`${key} changed elsewhere. Reopen the settings.`);
      world.campaign = { ...world.campaign, ...plain(extra) };
      world.writes.push(["settings", ...Object.keys(extra)]);
      return reply("settings", world.campaign);
    },
    saveElement: async (input) => {
      const at = world.elements.findIndex((e) => e.id === input.id);
      if (world.elements[at].version !== input.baseVersion)
        throw new Error("conflict: changed");
      const { id, name, tags, body, extra } = plain(input);
      const old = world.elements[at];
      world.elements[at] = {
        ...{ id, type: old.type, links: [], name, tags, body },
        ...extra,
        version: old.version + "+",
      };
      world.writes.push(["page", id]);
      return reply("page", world.elements[at]);
    },
    createElement: async (type, name, extra) => {
      const id = `new-${world.elements.length}`;
      world.elements.push(page(type, id, { name, body: "", ...plain(extra) }));
      world.writes.push(["create", id]);
      return reply("create", world.elements.at(-1));
    },
    resolveClock: async (input) => {
      const review = world.campaign.worldReview ?? {};
      const seen = review.seen ?? [];
      const id = input.event?.event;
      if (id && seen.some((s) => s.event === id))
        return reply("clock", {
          campaign: world.campaign,
          event: { id },
          repeated: true,
          pending: null,
        });
      const at = world.campaign.clocks.findIndex((c) => c.id === input.clock);
      if (
        !same(world.campaign.clocks[at], input.expected) ||
        !same(world.campaign.calendar, input.calendar)
      )
        throw new Error("conflict: clock");
      world.campaign.clocks[at] = {
        ...world.campaign.clocks[at],
        value: input.value,
        ...(input.through ? { through: input.through } : {}),
        ...(input.completed ? { completed: input.completed, event: id } : {}),
      };
      if (id) {
        world.campaign.worldReview = {
          ...review,
          seen: [...seen, { event: id }],
        };
        const { name, when, body } = input.event;
        world.elements.push(page("event", id, { name, when, body }));
      }
      world.writes.push(["clock", input.clock, input.value]);
      return reply("clock", {
        campaign: world.campaign,
        event: id ? { id } : null,
        repeated: false,
        pending: null,
      });
    },
  };
  const original = Object.fromEntries(
    Object.keys(fakes).map((k) => [k, storage[k]]),
  );
  Object.assign(storage, fakes);
  const before = store.getState();
  store.setState({
    campaign: plain(world.campaign),
    elements: plain(world.elements),
    trash: [],
    selected: null,
    selectedId: null,
    paneIds: [],
    panes: {},
    error: null,
  });
  t.after(() => {
    Object.assign(storage, original);
    store.setState(before, true);
  });
  return world;
}
const DUE = {
  calendar: calendar(d(1, 2, 8)),
  clocks: [clock()],
  worldReview: { through: d(1, 1, 1) },
};
const rowsNow = () => {
  const { campaign, elements, trash } = store.getState();
  return model.reviewWorld(campaign, elements, trash).rows;
};
const approve = (row, name = "A sergeant is bought") =>
  actions.approveClock(
    row.clock,
    row.due,
    store.getState().campaign.calendar,
    1,
    {
      name,
      when: d(1, 2, 8),
      text: "Done.",
    },
  );

test("moving the date saves the date and the review's start, and nothing else", async (t) => {
  const fair = page("event", "fair", { when: d(1, 2, 5) });
  const world = await host(t, {
    campaign: { calendar: calendar(d(1, 1, 1)), clocks: [clock()] },
    elements: [smugglers, fair],
  });
  const before = plain(world.campaign);
  await actions.moveDate(d(1, 2, 8), store.getState().campaign.calendar);
  assert.deepEqual(world.writes, [["settings", "calendar", "worldReview"]]);
  assert.deepEqual(world.campaign, {
    ...before,
    calendar: calendar(d(1, 2, 8)),
    worldReview: { through: d(1, 1, 1) },
  });
  assert.deepEqual(plain(world.elements), [smugglers, fair]);
  assert.deepEqual(
    rowsNow()
      .map((r) => r.key)
      .sort(),
    ["fair", "watch"],
  );
});

test("a date whose reply was lost is not moved again, and a changed one asks again", async (t) => {
  const world = await host(t, { campaign: DUE });
  const seen = store.getState().campaign.calendar;
  world.lose = "settings";
  await actions.moveDate(d(1, 2, 18), seen);
  assert.deepEqual(store.getState().campaign.calendar.today, d(1, 2, 18));
  assert.equal(store.getState().error, null);
  // The dialog still shows the older date.
  await assert.rejects(actions.moveDate(d(1, 2, 9), seen), /changed somewhere/);
  // Another GM moved it, and this window has not heard yet.
  world.campaign.calendar = calendar(d(1, 3, 1));
  await assert.rejects(
    actions.moveDate(d(1, 2, 19), store.getState().campaign.calendar),
    /changed somewhere/,
  );
  assert.deepEqual(world.campaign.calendar.today, d(1, 3, 1));
  assert.deepEqual(store.getState().campaign.calendar.today, d(1, 3, 1));
});

test("an approval whose reply was lost counts once, whoever tries again", async (t) => {
  const world = await host(t, { campaign: DUE });
  const [row] = rowsNow();
  world.lose = "clock";
  const done = await approve(row);
  assert.deepEqual([done.repeated, done.pending], [false, null]);
  assert.equal(rowsNow().length, 0);
  // A second press on the row it still had in hand.
  await assert.rejects(approve(row), /changed somewhere else/);
  assert.equal(world.campaign.clocks[0].value, 3);
  assert.equal(world.elements.filter((e) => e.type === "event").length, 1);
});

test("an approval that fails altogether keeps its event id for the next try", async (t) => {
  await host(t, { campaign: DUE });
  const ids = [];
  const real = storage.resolveClock;
  storage.resolveClock = async (input) => {
    ids.push(input.event.event);
    if (ids.length === 1) throw new Error("offline");
    return real(input);
  };
  const [row] = rowsNow();
  await assert.rejects(approve(row), /offline/);
  assert.equal(rowsNow().length, 1, "the row stays");
  await approve(rowsNow()[0], "Reworded");
  assert.equal(ids[0], ids[1]);
});

test("a clock corrected or reset after its event can be ticked again", async (t) => {
  const world = await host(t, { campaign: DUE });
  const events = () => world.elements.filter((e) => e.type === "event").length;
  const ticking = () => rowsNow().find((row) => row.clock);
  await approve(ticking());
  // Back to exactly what it was: the same tick is a new decision.
  const back = () => actions.editClocks(() => [clock()]);
  await back();
  let done = await approve(ticking(), "Bought again");
  assert.deepEqual([done.repeated, events()], [false, 2]);
  assert.equal(world.campaign.clocks[0].value, 3);

  // The event was a mistake, deleted, and the review has forgotten it.
  const { id } = world.elements.pop();
  delete world.campaign.worldReview.seen;
  await back();
  store.setState({
    campaign: plain(world.campaign),
    elements: plain(world.elements),
    trash: [page("event", id)],
  });
  const real = storage.resolveClock;
  storage.resolveClock = async (input) => {
    assert.notEqual(input.event.event, id, "a deleted event is not reused");
    return real(input);
  };
  done = await approve(ticking(), "Bought a third time");
  assert.deepEqual([done.repeated, world.campaign.clocks[0].value], [false, 3]);
});

test("a full clock is recorded again after a reset", async (t) => {
  const full = { size: 6, value: 6, completed: d(1, 2, 8) };
  const world = await host(t, {
    campaign: { ...DUE, clocks: [clock(full)] },
  });
  const record = () => {
    const { campaign } = store.getState();
    return actions.recordClock(
      model.readClocks(campaign.clocks).clocks[0],
      campaign.calendar,
      0,
      { name: "The watch is bought", when: d(1, 2, 8), text: "" },
    );
  };
  await record();
  await actions.editClocks(() => [clock({ value: 0 })]);
  await actions.editClocks(() => [clock(full)]);
  const done = await record();
  assert.equal(done.repeated, false);
  assert.equal(world.elements.filter((e) => e.type === "event").length, 2);
  assert.equal(world.campaign.clocks[0].event, done.event);
});

test("two GMs on one row: the second is told and nothing is added", async (t) => {
  const world = await host(t, { campaign: DUE });
  const [row] = rowsNow();
  world.campaign.clocks[0] = clock({ value: 3, through: d(1, 2, 8) });
  await assert.rejects(approve(row), /changed somewhere else/);
  assert.equal(rowsNow().length, 0, "the review shows it as it is now");
  await assert.rejects(
    actions.skipClock(row.clock, row.due, store.getState().campaign.calendar),
    /changed somewhere else/,
  );
  assert.deepEqual(world.writes, []);
});

test("an edit to one clock is worked out again on another GM's list", async (t) => {
  const world = await host(t, { campaign: DUE });
  const [seen] = model.readClocks(store.getState().campaign.clocks).clocks;
  const other = clock({ id: "other", name: "Theirs" });
  world.campaign.clocks.push(other);
  const add = () =>
    actions.editClocks((raw) =>
      model.withClock(raw, seen, (c) => model.withValue(c, 3, null)),
    );
  await add();
  assert.deepEqual(world.campaign.clocks, [clock({ value: 3 }), other]);
  await assert.rejects(add(), /changed somewhere else/);
  assert.equal(world.campaign.clocks[0].value, 3);
  assert.equal(store.getState().error, null);
});

test("Keep writes only the review, and refuses an event that has moved", async (t) => {
  const fair = page("event", "fair", { when: d(1, 2, 5) });
  const world = await host(t, {
    campaign: { ...DUE, clocks: [] },
    elements: [fair],
  });
  const [row] = rowsNow();
  store.setState({ elements: [{ ...fair, when: d(1, 2, 6) }] });
  await assert.rejects(actions.keepEvent(row), /changed somewhere else/);
  store.setState({ elements: [fair] });
  await actions.keepEvent(row);
  assert.deepEqual(world.writes, [["settings", "worldReview"]]);
  assert.deepEqual(world.campaign.worldReview, { through: d(1, 2, 8) });
});

test("rescheduling saves the page with its version and every field", async (t) => {
  const fair = page("event", "fair", {
    when: d(1, 2, 5),
    until: d(1, 2, 7),
    body: "Text",
    audience: null,
    odd: { a: 1 },
  });
  const world = await host(t, {
    campaign: { ...DUE, clocks: [] },
    elements: [fair],
  });
  const [row] = rowsNow();
  // Edited outside between the review and the click: a changed page text is
  // kept, because the save starts from the page as it is.
  world.elements[0] = { ...fair, body: "Edited", version: "2" };
  await actions.rescheduleEvent(row, d(1, 3, 1));
  const { version: _v, ...saved } = world.elements[0];
  const { version: _w, ...expected } = fair;
  assert.deepEqual(saved, {
    ...expected,
    body: "Edited",
    when: d(1, 3, 1),
    until: d(1, 3, 3),
  });
  assert.equal(rowsNow().length, 0);
  assert.deepEqual(world.campaign.worldReview.through, d(1, 2, 8));
});

test("a reschedule that meets another edit changes nothing", async (t) => {
  const fair = page("event", "fair", { when: d(1, 2, 5), body: "" });
  const world = await host(t, {
    campaign: { ...DUE, clocks: [] },
    elements: [fair],
  });
  const [row] = rowsNow();
  // Moved elsewhere first.
  world.elements[0].when = d(1, 2, 6);
  await assert.rejects(
    actions.rescheduleEvent(row, d(1, 3, 1)),
    /changed somewhere else/,
  );
  // Saved elsewhere between our read and our write.
  const readPage = storage.readElement;
  storage.readElement = async (id) => {
    const found = await readPage(id);
    world.elements[0].version = "newer";
    return found;
  };
  await assert.rejects(
    actions.rescheduleEvent(rowsNow()[0], d(1, 3, 1)),
    /changed somewhere else/,
  );
  assert.deepEqual(world.elements[0].when, d(1, 2, 6));
  assert.deepEqual(world.writes, []);
});

test("an open page is rescheduled through its own save queue", async (t) => {
  const fair = page("event", "fair", { when: d(1, 2, 5), body: "Text" });
  const world = await host(t, {
    campaign: { ...DUE, clocks: [] },
    elements: [fair],
  });
  store.setState({ selectedId: "fair", selected: plain(fair) });
  let [row] = rowsNow();
  // Saved elsewhere while it was open: the page shows its usual conflict and
  // the event stays in the review.
  world.elements[0].version = "2";
  await assert.rejects(
    actions.rescheduleEvent(row, d(1, 3, 1)),
    /not saved yet/,
  );
  assert.deepEqual(world.elements[0].when, d(1, 2, 5));
  assert.ok(store.getState().conflicts.fair);
  await store.getState().resolveConflict("fair", "theirs");
  [row] = rowsNow();
  await actions.rescheduleEvent(row, d(1, 3, 1));
  assert.deepEqual(world.elements[0].when, d(1, 3, 1));
  assert.deepEqual(store.getState().selected.when, d(1, 3, 1));
  assert.equal(world.elements[0].body, "Text");
  assert.equal(rowsNow().length, 0);
});

test("an arrival is one ordinary private event, also after lost replies", async (t) => {
  for (const lose of [null, "create", "page"]) {
    await t.test(`losing ${lose}`, async (t) => {
      const world = await host(t, { campaign: DUE });
      const coming = {
        name: "The caravan arrives (North road)",
        when: d(1, 2, 18),
        text: "On foot.",
      };
      const attempt = {};
      world.lose = lose;
      if (lose) await assert.rejects(arrival.addArrival(coming, attempt));
      const id = await arrival.addArrival(coming, attempt);
      const events = world.elements.filter((e) => e.type === "event");
      assert.equal(events.length, 1);
      assert.deepEqual(plain(events[0]), {
        ...page("event", id, { name: coming.name, when: coming.when }),
        body: model.eventBody("On foot."),
        version: "1+",
      });
    });
  }
});

// ---- Screens ------------------------------------------------------------------

test("the timeline offers the review, and an older host hides it all", async (t) => {
  await host(t, { campaign: DUE });
  // Server rendering reads a store's first state, so hand it ours.
  const initial = store.getInitialState();
  const table = useTableStore.getInitialState();
  const saved = { ...initial };
  Object.assign(initial, store.getState());
  t.after(() => {
    Object.assign(initial, saved);
    table.session = null;
  });
  const html = (element) => renderToStaticMarkup(element);
  const timeline = () =>
    html(
      createElement(TimelineList, {
        selectedId: null,
        onOpenCalendar() {},
        calendarOpen: false,
        reviewing: false,
        onReview() {},
      }),
    );
  assert.match(timeline(), /Move date/);
  assert.match(timeline(), /Review 1 change/);
  const panel = createElement(ClockPanel, { element: smugglers });
  assert.match(html(panel), /Buy the harbour watch/);
  const reviewed = html(createElement(WorldReview, { onClose() {} }));
  for (const text of [/Approve/, /Edit first/, /Skip/, /2 → 3 of 6/])
    assert.match(reviewed, text);
  assert.equal(typeof ElementEditorFor, "function");
  // Joined as a GM, with a host that has not said it knows clocks.
  table.session = { gm: true, info: {} };
  assert.doesNotMatch(timeline(), /Move date/);
  assert.equal(html(panel), "");
});
