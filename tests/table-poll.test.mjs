import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { letterOf, tally, TablePoll, turnout } from "../src/lib/table-poll.js";

const poll = (more = {}) => ({
  id: "p1",
  question: "What should the party do?",
  options: [
    { text: "Be a murder hobo", votes: 1 },
    { text: "Leave the poor merchant alone", votes: 2 },
    { text: "Steal from the merchant", votes: 0 },
  ],
  open: true,
  voted: 3,
  voters: 5,
  canVote: true,
  mine: null,
  ...more,
});

test("answers are lettered and counted, and only a closed poll has winners", () => {
  assert.deepEqual([0, 1, 5].map(letterOf), ["A", "B", "F"]);
  assert.deepEqual(
    tally(poll()).map((o) => [o.percent, o.won]),
    [
      [33, false],
      [67, false],
      [0, false],
    ],
  );
  assert.deepEqual(
    tally(poll({ open: false })).map((o) => o.won),
    [false, true, false],
  );
  const nobody = poll({
    open: false,
    voted: 0,
    options: [
      { text: "a", votes: 0 },
      { text: "b", votes: 0 },
    ],
  });
  assert.ok(tally(nobody).every((o) => o.percent === 0 && !o.won));
  assert.equal(turnout(poll()), "3 of 5 voted");
  assert.equal(
    turnout(poll({ open: false, voted: 1 })),
    "Voting closed · 1 vote",
  );
});

test("a vote names the poll and the identity, once per choice", () => {
  const sent = [];
  const table = new TablePoll({ send: (c) => (sent.push(c), true) });
  table.receive({ epoch: 4, poll: { current: poll() } });
  table.vote(1);
  table.vote(1);
  assert.deepEqual(sent, [{ t: "pollVote", epoch: 4, poll: "p1", option: 1 }]);
  table.receive({ poll: { current: poll({ mine: 1 }) } });
  table.vote(1);
  assert.equal(sent.length, 1, "already that person's answer");
  table.vote(2);
  assert.equal(sent.length, 2, "minds change");
  table.dispose();
});

test("nothing is sent when the vote could not count", () => {
  const send = mock.fn(() => true);
  const table = new TablePoll({ send });
  table.vote(0);
  table.receive({ epoch: 1, poll: { current: poll({ canVote: false }) } });
  table.vote(0);
  table.receive({ poll: { current: poll({ open: false }) } });
  table.vote(0);
  table.receive({ poll: { current: poll() } });
  table.connected(false);
  table.vote(0);
  assert.equal(send.mock.callCount(), 0);
  table.receive({ poll: { current: null } });
  assert.equal(table.poll, null);
});
