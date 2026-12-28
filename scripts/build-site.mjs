// Builds the website's pages from `site-src/` into `site/`, the folder the
// Pages workflow publishes as it is. The output is committed, so publishing
// needs no build step; `tests/site-build.test.mjs` fails when it is stale.
//
//   node scripts/build-site.mjs          write the pages
//   node scripts/build-site.mjs --check  exit 1 if `site/` is out of date
//
// Both also fail when `site/` holds a file that is neither built here nor
// named in `KEPT`, since everything in that folder is published.
//
// `site-src/site.config.json` is the one place the product's name lives.
// `site-src/layout.html` wraps every page in `site-src/pages/` whose first
// line is a `<!--meta {...}-->` comment; a page with `"layout": false` is a
// whole document of its own and only has its tokens filled in, and a page
// with `"publish": false` is not built at all.
//
// Tokens: {{name}} {{appName}} {{repo}} {{repoUrl}} {{tagline}} {{root}}
// {{title}} {{description}} {{content}}, {{current:<nav>}} for the active
// nav link, and {{shot:<id>|<alt>}} or {{shot:<id>|<alt>|<caption>}} for a
// screenshot, which is the image `site/shots/<id>.(png|webp|jpg)` when that
// file exists and nothing at all when it does not.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "site-src");
const OUT = join(ROOT, "site");
const SHOT_TYPES = ["png", "webp", "jpg"];

// Files copied into the site from elsewhere in the repository, so there is
// one copy to update.
const COPIES = [
  ["src-tauri/web/marked.umd.js", "vendor/marked.umd.js"],
  ["src-tauri/web/purify.min.js", "vendor/purify.min.js"],
];

// Files in `site/` that are written by hand, not built. Screenshots in
// `site/shots/` are the only other files allowed there.
const KEPT = [
  "download.js",
  "icon.png",
  "scrollbars.css",
  "site.css",
  "tips.css",
];

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const lf = (text) => text.replace(/\r\n/g, "\n");

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function filesIn(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesIn(path)));
    else found.push(path);
  }
  return found.sort();
}

function shot(id, alt, caption, root) {
  const type = SHOT_TYPES.find((t) =>
    existsSync(join(OUT, "shots", `${id}.${t}`)),
  );
  if (!type) return "";
  return (
    `<figure class="shot"><img src="${root}shots/${id}.${type}" alt="${alt}" ` +
    `loading="lazy" decoding="async" />` +
    (caption ? `<figcaption>${caption}</figcaption>` : "") +
    `</figure>`
  );
}

function fill(text, values) {
  return text
    .replace(
      /\{\{shot:([\w-]+)\|([^|}]+)(?:\|([^}]+))?\}\}/g,
      (_, id, alt, caption) =>
        shot(id, oneLine(alt), oneLine(caption ?? ""), values.root),
    )
    .replace(/\{\{current:([\w-]+)\}\}/g, (_, nav) =>
      nav === values.nav ? ' aria-current="page"' : "",
    )
    .replace(/\{\{(\w+)\}\}/g, (whole, key) => {
      if (!(key in values)) throw new Error(`Unknown token ${whole}`);
      return values[key];
    });
}

/** Every generated file, as a map from its path under `site/` to its text. */
export async function renderSite() {
  const config = JSON.parse(
    await readFile(join(SRC, "site.config.json"), "utf8"),
  );
  const layout = lf(await readFile(join(SRC, "layout.html"), "utf8"));
  const shared = {
    name: escapeHtml(config.name),
    appName: escapeHtml(config.appName),
    repo: escapeHtml(config.repo),
    repoUrl: `https://github.com/${escapeHtml(config.repo)}`,
    tagline: escapeHtml(config.tagline),
    themeColor: escapeHtml(config.themeColor),
  };

  const files = new Map();
  const pagesDir = join(SRC, "pages");
  for (const path of await filesIn(pagesDir)) {
    if (!path.endsWith(".html")) continue;
    const out = relative(pagesDir, path).replace(/\\/g, "/");
    const source = lf(await readFile(path, "utf8"));
    const match = /^<!--meta (.*?)-->\n/s.exec(source);
    if (!match) throw new Error(`${out}: missing the <!--meta {...}--> line`);
    const meta = JSON.parse(match[1]);
    if (meta.publish === false) continue;
    const root = "../".repeat(out.split("/").length - 1);
    const values = {
      ...shared,
      root,
      nav: meta.nav ?? "",
      robots: meta.noindex ? '<meta name="robots" content="noindex" />' : "",
    };
    values.title = fill(escapeHtml(meta.title), values);
    values.description = fill(escapeHtml(meta.description), values);
    const body = fill(source.slice(match[0].length), values);
    const page =
      meta.layout === false ? body : fill(layout, { ...values, content: body });
    files.set(out, page);
  }

  for (const [from, to] of COPIES) {
    files.set(to, lf(await readFile(join(ROOT, from), "utf8")));
  }
  return files;
}

/** The generated files whose copy in `site/` is missing or different. */
export async function staleFiles() {
  const stale = [];
  for (const [path, text] of await renderSite()) {
    const target = join(OUT, path);
    if (!existsSync(target) || lf(await readFile(target, "utf8")) !== text) {
      stale.push(path);
    }
  }
  return stale;
}

/**
 * What is wrong with the set of files in `site/`: files nothing accounts
 * for, which would be published all the same, and hand-written files that
 * have gone missing.
 */
export async function strayFiles() {
  const built = new Set((await renderSite()).keys());
  const present = (await filesIn(OUT)).map((path) =>
    relative(OUT, path).replace(/\\/g, "/"),
  );
  const shotPath = new RegExp(`^shots/[\\w-]+\\.(${SHOT_TYPES.join("|")})$`);
  return {
    orphans: present.filter(
      (path) =>
        !built.has(path) && !KEPT.includes(path) && !shotPath.test(path),
    ),
    missing: KEPT.filter((path) => !present.includes(path)),
  };
}

function reportStrays({ orphans, missing }) {
  if (orphans.length) {
    console.error(
      `site/ holds files the build does not produce (${orphans.join(", ")}). ` +
        "Delete them, or list them in KEPT in scripts/build-site.mjs.",
    );
  }
  if (missing.length) {
    console.error(`site/ is missing ${missing.join(", ")}.`);
  }
  return orphans.length + missing.length > 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.includes("--check")) {
    const stale = await staleFiles();
    if (stale.length) {
      console.error(
        `site/ is out of date (${stale.join(", ")}). Run: pnpm site:build`,
      );
      process.exit(1);
    }
    if (reportStrays(await strayFiles())) process.exit(1);
    console.log("site/ is up to date.");
  } else {
    const files = await renderSite();
    for (const [path, text] of files) {
      const target = join(OUT, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, text);
    }
    console.log(`Wrote ${files.size} files to site/.`);
    if (reportStrays(await strayFiles())) process.exit(1);
  }
}
