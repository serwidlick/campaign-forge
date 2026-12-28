// Each pull request adds its own file to changelog/, so no two of them edit the
// same lines and a merge never leaves the others in conflict. A release moves
// what the files say into CHANGELOG.md, under the new version.
import assert from "node:assert/strict";
import console from "node:console";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// In the order a version lists them. The app folds everything after "For
// developers", so that one stays last.
export const HEADINGS = [
  "Before you update",
  "New",
  "Improved",
  "Fixed",
  "For developers",
];

/** What one entry file says, as Markdown list items by heading. */
export function parseEntry(name, text) {
  const [before, ...sections] = text.replace(/\r\n/g, "\n").split(/^### /m);
  const where = "changelog/" + name + ": ";
  assert.equal(before.trim(), "", where + "start with a ### heading");
  assert.ok(sections.length, where + "the file is empty");
  const entry = new Map();
  for (const section of sections) {
    const [first, ...lines] = section.split("\n");
    const heading = first.trim();
    assert.ok(
      HEADINGS.includes(heading),
      where + `"${heading}" is not one of ${HEADINGS.join(", ")}`,
    );
    assert.ok(!entry.has(heading), where + `"${heading}" is there twice`);
    const items = lines.join("\n").trim();
    assert.ok(items, where + `"${heading}" has nothing under it`);
    for (const line of items.split("\n"))
      assert.match(
        line,
        /^(- \S.*| {2,}\S.*|)$/,
        where + "write each change as a list item that starts with “- ”",
      );
    entry.set(heading, items);
  }
  return entry;
}

/** The entry files in a folder by name. Its README.md is not one of them. */
export function readEntries(dir) {
  return readdirSync(dir)
    .filter((name) => name !== "README.md")
    .sort()
    .map((name) => {
      assert.match(name, /\.md$/, "changelog/" + name + " is not a .md file");
      return parseEntry(name, readFileSync(join(dir, name), "utf8"));
    });
}

/** All entries as the text of one version, each heading listed once. */
export function joinEntries(entries) {
  return HEADINGS.flatMap((heading) => {
    const items = entries.flatMap((entry) => entry.get(heading) ?? []);
    return items.length ? [`### ${heading}\n\n${items.join("\n")}`] : [];
  }).join("\n\n");
}

/** The changelog with a new version on top. Keeps the file's line endings. */
export function addVersion(changelog, version, date, notes) {
  const text = changelog.replace(/\r\n/g, "\n");
  assert.ok(notes, "There are no entries in changelog/ to release");
  const versions = [...text.matchAll(/^## (\S+)/gm)].map((match) => match[1]);
  assert.ok(
    !versions.includes(version),
    `CHANGELOG.md already has ${version}. Raise the version in package.json first`,
  );
  const top = text.search(/^## /m);
  const at = top < 0 ? text.length : top;
  const section = `## ${version} - ${date}\n\n${notes}\n\n`;
  const result = text.slice(0, at) + section + text.slice(at);
  return changelog.includes("\r\n") ? result.replace(/\n/g, "\r\n") : result;
}

/** Moves the entry files under `root` into its CHANGELOG.md. */
export function releaseEntries(root, date) {
  const dir = join(root, "changelog");
  const file = join(root, "CHANGELOG.md");
  const { version } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const notes = joinEntries(readEntries(dir));
  writeFileSync(
    file,
    addVersion(readFileSync(file, "utf8"), version, date, notes),
  );
  // Only once their text is safely in CHANGELOG.md.
  for (const name of readdirSync(dir))
    if (name !== "README.md") rmSync(join(dir, name));
  return version;
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const root = resolve(script, "../..");
  const [option, ...rest] = process.argv.slice(2);
  if (option === undefined) {
    const notes = joinEntries(readEntries(join(root, "changelog")));
    console.log(notes || "Nothing to release yet.");
  } else {
    assert.ok(option === "--release" && !rest.length, "Use --release or none");
    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
      .map((part) => String(part).padStart(2, "0"))
      .join("-");
    const version = releaseEntries(root, date);
    console.log(`Moved the entries to ${version} in CHANGELOG.md.`);
  }
}
