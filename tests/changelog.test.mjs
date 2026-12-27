import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { updateNotes } from "../scripts/release.mjs";
import { loadModule } from "./load-module.mjs";

const { parseChangelog, parseUpdateNotes, withUpdate } = await loadModule(
  "/src/features/updates/changelog.ts",
);
const file = readFileSync("CHANGELOG.md", "utf8");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));

test("the app can read every version in the changelog", () => {
  const releases = parseChangelog(file);
  const headings = [...file.matchAll(/^## (.+?)\r?$/gm)].map((m) => m[1]);
  assert.deepEqual(
    releases.map((r) => (r.date ? `${r.version} - ${r.date}` : r.version)),
    headings.filter((heading) => heading !== "Unreleased"),
  );
  assert.ok(releases.some((r) => r.version === version));
  for (const { version, users, developers } of releases) {
    assert.ok(users, version + " says nothing to users");
    assert.doesNotMatch(users + developers, /For developers/);
  }
});

test("notes for users and developers are kept apart", () => {
  const text =
    "# Changelog\n\n## Unreleased\n\n- Soon\n\n## 1.1.0 - 2026-01-02\n\n" +
    "### New\n\n- Maps\n\n### For developers\n\n- Rust\n\n## 1.0.0\n\nFirst.\n";
  const expected = [
    {
      version: "1.1.0",
      date: "2026-01-02",
      users: "### New\n\n- Maps",
      developers: "- Rust",
    },
    { version: "1.0.0", date: null, users: "First.", developers: "" },
  ];
  assert.deepEqual(parseChangelog(text), expected);
  assert.deepEqual(parseChangelog(text.replace(/\n/g, "\r\n")), expected);
});

test("the notes a release sends are read back as its changelog section", () => {
  const sent = parseUpdateNotes(version, updateNotes(file));
  const own = parseChangelog(file).find((r) => r.version === version);
  assert.deepEqual({ ...sent, date: own.date }, own);
  assert.equal(parseUpdateNotes("2.0.0", "Only a line").users, "Only a line");
});

test("an update goes on top and is listed once", () => {
  const releases = parseChangelog("## 1.1.0\n\nB\n\n## 1.0.0\n\nA\n");
  const versions = (update) =>
    withUpdate(releases, update).map((r) => r.version);
  assert.deepEqual(versions(null), ["1.1.0", "1.0.0"]);
  assert.deepEqual(versions(parseUpdateNotes("1.2.0", "C")), [
    "1.2.0",
    "1.1.0",
    "1.0.0",
  ]);
  assert.deepEqual(versions(parseUpdateNotes("1.1.0", "C")), [
    "1.1.0",
    "1.0.0",
  ]);
});
