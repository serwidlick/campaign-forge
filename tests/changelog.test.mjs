import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  addVersion,
  joinEntries,
  parseEntry,
  readEntries,
  releaseEntries,
} from "../scripts/changelog.mjs";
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
    headings,
  );
  assert.ok(releases.some((r) => r.version === version));
  for (const { version, users, developers } of releases) {
    assert.ok(users, version + " says nothing to users");
    assert.doesNotMatch(users + developers, /For developers/);
  }
});

// CI runs these two on every pull request, so an entry that a release could not
// use, or one in the wrong place, fails there.
test("every entry waiting for a release can be read", () => {
  readEntries("changelog");
});

test("changes wait in changelog/, not in CHANGELOG.md", () => {
  assert.doesNotMatch(
    file,
    /^## Unreleased/im,
    "Move what is under Unreleased to changelog/<branch name>.md",
  );
  // A merge can drop the Unreleased heading and keep a line that was under it.
  // No release would pick that line up.
  const [intro] = file.split(/^## /m);
  assert.doesNotMatch(
    intro,
    /^(?:[-*+] |#{3,} )/m,
    "Move what is above the first version to changelog/<branch name>.md",
  );
});

test("entries are joined under one heading each, in the usual order", () => {
  const entries = [
    parseEntry("a.md", "### For developers\n\n- Rust\n\n### Fixed\n\n- One\n"),
    parseEntry("b.md", "### Fixed\r\n\r\n- Two\r\n  and more\r\n- Three\r\n"),
    parseEntry("c.md", "### New\n\n- Maps\n"),
  ];
  assert.equal(
    joinEntries(entries),
    "### New\n\n- Maps\n\n### Fixed\n\n- One\n- Two\n  and more\n- Three\n\n" +
      "### For developers\n\n- Rust",
  );
  assert.equal(joinEntries([]), "");
});

test("an entry a release could not place is refused by name", () => {
  const refused = (text, reason) =>
    assert.throws(() => parseEntry("fix-x.md", text), reason);
  refused("", /changelog\/fix-x\.md: the file is empty/);
  refused("- Loose\n", /start with a ### heading/);
  refused("## Fixed\n\n- One\n", /start with a ### heading/);
  refused("### Bugs\n\n- One\n", /"Bugs" is not one of/);
  refused("### Fixed\n\n### New\n\n- One\n", /"Fixed" has nothing/);
  refused("### New\n\n- One\n\n### New\n\n- Two\n", /"New" is there twice/);
  refused("### New\n\nJust a sentence.\n", /write each change as a list item/);
  refused("### New\n\n- One\n\n## 9.9.9\n", /write each change as a list item/);
});

test("a new version goes above the others and only once", () => {
  const before = "# Changelog\n\nIntro.\n\n## 1.0.0 - 2026-01-02\n\n- First\n";
  const after =
    "# Changelog\n\nIntro.\n\n## 1.1.0 - 2026-02-03\n\n### New\n\n- Maps\n\n" +
    "## 1.0.0 - 2026-01-02\n\n- First\n";
  const add = (text, version, notes = "### New\n\n- Maps") =>
    addVersion(text, version, "2026-02-03", notes);
  const crlf = (text) => text.replace(/\n/g, "\r\n");
  assert.equal(add(before, "1.1.0"), after);
  assert.equal(add(crlf(before), "1.1.0"), crlf(after));
  assert.throws(() => add(before, "1.0.0"), /already has 1\.0\.0/);
  assert.throws(() => add(before, "1.1.0", ""), /no entries/);
});

test("a release empties changelog/ into the version the app then shows", (t) => {
  const root = mkdtempSync(join(tmpdir(), "forge-changelog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "changelog");
  mkdirSync(dir);
  copyFileSync("CHANGELOG.md", join(root, "CHANGELOG.md"));
  copyFileSync("changelog/README.md", join(dir, "README.md"));
  const entry = join(dir, "feat-maps.md");
  writeFileSync(entry, "### New\n\n- Maps\n\n### For developers\n\n- Rust\n");
  const bump = (to) =>
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: to }));

  // Forgetting to raise the version must not lose the entries.
  bump(version);
  assert.throws(() => releaseEntries(root, "2027-01-31"), /already has/);
  assert.deepEqual(readdirSync(dir).sort(), ["README.md", "feat-maps.md"]);
  assert.equal(readFileSync(join(root, "CHANGELOG.md"), "utf8"), file);

  bump("99.0.0");
  assert.equal(releaseEntries(root, "2027-01-31"), "99.0.0");
  assert.deepEqual(readdirSync(dir), ["README.md"]);
  const [newest, ...older] = parseChangelog(
    readFileSync(join(root, "CHANGELOG.md"), "utf8"),
  );
  assert.deepEqual(newest, {
    version: "99.0.0",
    date: "2027-01-31",
    users: "### New\n\n- Maps",
    developers: "- Rust",
  });
  assert.deepEqual(older, parseChangelog(file));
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
