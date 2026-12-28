// The release job alone can write to GitHub. Each builder contributes
// only its own installers and signed updater bundles to this workflow run.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import console from "node:console";
import { createHash, X509Certificate } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const config = readJson("src-tauri/tauri.conf.json");
const { version } = config;
const tag = "v" + version;
const masterRef = "refs/heads/master";
const tagRef = "refs/tags/" + tag;
const stem = "Campaign.Forge_" + version + "_";
const installers = {
  windows: [
    {
      folder: "nsis",
      suffix: "-setup.exe",
      name: stem + "x64-setup.exe",
      target: "windows-x86_64",
    },
  ],
  macos: [
    {
      folder: "macos",
      suffix: ".app.tar.gz",
      name: stem + "aarch64.app.tar.gz",
      target: "darwin-aarch64",
    },
    { folder: "dmg", suffix: ".dmg", name: stem + "aarch64.dmg" },
  ],
  // The updater checks the installer-specific key before the OS/arch key.
  // Debian installations must receive a .deb, even alongside an AppImage.
  linux: [
    {
      folder: "appimage",
      suffix: ".AppImage",
      name: stem + "amd64.AppImage",
      target: "linux-x86_64",
    },
    {
      folder: "deb",
      suffix: ".deb",
      name: stem + "amd64.deb",
      target: "linux-x86_64-deb",
    },
  ],
  android: [{ name: stem + "arm64.apk" }],
};

function names(os) {
  return installers[os].flatMap(({ name, target }) =>
    target ? [name, name + ".sig"] : [name],
  );
}

export function verifySource(ref, head, master, existingTag) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(version, readJson("package.json").version);
  const cargo = readFileSync("src-tauri/Cargo.toml", "utf8");
  assert.equal(version, cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1]);
  assert.equal(config.bundle.createUpdaterArtifacts, true);
  assert.ok(ref === masterRef || ref === tagRef, "Wrong release ref");
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.equal(head, master, "The release must be the promoted master commit");
  if (existingTag || ref === tagRef)
    assert.equal(
      existingTag,
      head,
      "The version tag must name the promoted commit",
    );
  return tag;
}

// The section of CHANGELOG.md for one version, without its heading. A date
// may follow the version. An absent or empty section stops the release.
export function changelogSection(changelog, wanted) {
  const [, ...sections] = changelog.replace(/\r\n/g, "\n").split(/^## /m);
  const found = sections.filter(
    (section) => section.split("\n", 1)[0].split(" - ")[0].trim() === wanted,
  );
  assert.equal(found.length, 1, "CHANGELOG.md needs one section for " + wanted);
  const text = found[0].slice(found[0].indexOf("\n")).trim();
  assert.match(text, /^(?!#).+/m, "Empty CHANGELOG.md section for " + wanted);
  return text;
}

export function releaseNotes(changelog, install) {
  return (
    changelogSection(changelog, version) +
    "\n\n## Installing\n\n" +
    install.trim() +
    "\n"
  );
}

// What the app shows under "What's new" when it offers this version. Apps up
// to 0.7.4 show the first line on their update strip and nothing else.
export function updateNotes(changelog) {
  return (
    "What’s new in " + version + "\n\n" + changelogSection(changelog, version)
  );
}

// Tauri's macOS updater archive does not include an architecture suffix.
// The workflow also checks the Rust host triple for every desktop builder.
export function stageDesktop(os, bundle, out) {
  mkdirSync(out);
  for (const { folder, suffix, name, target } of installers[os]) {
    const dir = join(bundle, folder);
    const matches = readdirSync(dir).filter((f) => f.endsWith(suffix));
    assert.equal(matches.length, 1, "Expected one " + suffix);
    const src = join(dir, matches[0]);
    copyFileSync(src, join(out, name));
    if (target) copyFileSync(src + ".sig", join(out, name + ".sig"));
  }
}

// apksigner labels vary by SDK and signature scheme. Compare each certificate
// it verified with the DER fingerprint exported from the release keystore.
export function verifyAndroidSigner(report, expected) {
  assert.match(expected, /^[0-9a-f]{64}$/);
  const certs = report.match(
    /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
  );
  assert.ok(certs?.length, "No verified APK signing certificate");
  for (const pem of certs) {
    const der = new X509Certificate(pem).raw;
    assert.equal(
      createHash("sha256").update(der).digest("hex"),
      expected,
      "APK signed with an unexpected certificate",
    );
  }
}

function verifySignature(file, signature, key, dir) {
  // Keep decoded inputs in the incoming artifact directory, outside
  // the exact set of files that will be attached to the draft.
  const pub = join(dir, "updater.pub");
  const sig = join(dir, "bundle.minisig");
  writeFileSync(pub, Buffer.from(key, "base64"));
  writeFileSync(sig, Buffer.from(signature, "base64"));
  execFileSync("minisign", ["-V", "-m", file, "-p", pub, "-x", sig]);
}

export function prepareRelease(
  root,
  out,
  repository,
  sha,
  verify = verifySignature,
) {
  const url = "https://github.com/" + repository + "/releases/";
  assert.ok(
    config.plugins.updater.endpoints.some(
      (endpoint) =>
        endpoint.toLowerCase() ===
        (url + "latest/download/latest.json").toLowerCase(),
    ),
    "The updater must use this repository",
  );
  const platforms = {};
  mkdirSync(out);
  for (const os of Object.keys(installers)) {
    const dir = join(root, "release-" + sha + "-" + os);
    const expected = names(os);
    assert.deepEqual(readdirSync(dir).sort(), [...expected].sort());
    for (const name of expected) {
      const src = join(dir, name);
      assert.ok(
        statSync(src).isFile() && statSync(src).size > 0,
        "Empty release file " + name,
      );
      copyFileSync(src, join(out, name));
    }
    for (const { name, target } of installers[os]) {
      if (!target) continue;
      const file = join(out, name);
      const signature = readFileSync(file + ".sig", "utf8").trim();
      assert.ok(signature, "Missing updater signature");
      verify(file, signature, config.plugins.updater.pubkey, dir);
      platforms[target] = {
        signature,
        url: url + "download/" + tag + "/" + name,
      };
    }
  }
  const metadata = {
    version,
    notes: updateNotes(readFileSync("CHANGELOG.md", "utf8")),
    pub_date: new Date().toISOString(),
    platforms,
  };
  writeFileSync(join(out, "latest.json"), JSON.stringify(metadata, null, 2));
}

// GitHub ignores target_commitish for existing tags. Read both live refs
// together because a fetch can leave a deleted tag in the local checkout.
export function verifyTarget(ref, sha, target, remoteRefs) {
  const refs = new Map();
  for (const line of remoteRefs.trim().split(/\r?\n/)) {
    const [oid, name] = line.split("\t");
    assert.match(oid, /^[0-9a-f]{40}$/);
    assert.ok(!refs.has(name), "Duplicate remote ref");
    refs.set(name, oid);
  }
  const tagged = refs.get(tagRef);
  const peeled = refs.get(tagRef + "^{}");
  assert.ok(!peeled || tagged, "Missing remote tag");
  verifySource(ref, sha, refs.get(masterRef), peeled ?? tagged);
  // Only a manual dispatch on master may create a new tag at publish time.
  if (!tagged) assert.equal(target, sha, "Wrong target for new release tag");
}

// Compare the entire draft, including the updater manifest and APK, with
// the bytes we just checked. A partial upload or a different draft fails.
export function verifyDraft(draft, out, sha, ref, remoteRefs) {
  assert.equal(draft.draft, true);
  assert.equal(draft.prerelease, false);
  assert.equal(draft.tag_name, tag);
  verifyTarget(ref, sha, draft.target_commitish, remoteRefs);
  const expected = Object.keys(installers).flatMap(names).concat("latest.json");
  assert.deepEqual(
    draft.assets.map((asset) => asset.name).sort(),
    expected.sort(),
  );
  for (const asset of draft.assets) {
    const file = join(out, asset.name);
    assert.equal(asset.state, "uploaded");
    assert.equal(asset.size, statSync(file).size);
    const digest = createHash("sha256")
      .update(readFileSync(file))
      .digest("hex");
    assert.equal(asset.digest, "sha256:" + digest, asset.name);
  }
}

function cli(name, execute) {
  return (...args) => execute(name, args, { encoding: "utf8" }).trim();
}

function sourceTag(ref, git, expectedSha) {
  const head = git("rev-parse", "HEAD");
  if (expectedSha !== undefined)
    assert.equal(
      head,
      expectedSha,
      "Release checkout differs from the verified source",
    );
  const tagged = git("tag", "--list", tag);
  return verifySource(
    ref,
    head,
    git("rev-parse", "origin/master"),
    tagged && git("rev-parse", tagRef + "^{commit}"),
  );
}

function remoteRefs(git) {
  return git("ls-remote", "origin", masterRef, tagRef, tagRef + "^{}");
}

// Run the same command sequence in the rehearsal, with git and gh replaced
// at the process boundary. There is no workflow switch to skip the checks.
export function publishRelease({ jobs, repository, ref, out, notes }, execute) {
  for (const job of ["release-source", "build", "android"])
    assert.equal(jobs[job].result, "success", "Failed release job: " + job);
  const source = jobs["release-source"].outputs;
  assert.match(source.sha, /^[0-9a-f]{40}$/);
  const git = cli("git", execute);
  const gh = cli("gh", execute);
  assert.equal(sourceTag(ref, git, source.sha), source.tag);

  const path = "repos/" + repository + "/releases";
  const tags = gh("api", "--paginate", path, "--jq", ".[].tag_name");
  assert.ok(
    !tags.split(/\r?\n/).includes(tag),
    "A release or draft already exists for this tag. Review it before retrying.",
  );
  const files = readdirSync(out).map((name) => join(out, name));
  execute(
    "gh",
    [
      "release",
      "create",
      tag,
      ...files,
      "--draft",
      "--target",
      source.sha,
      "--title",
      "Campaign Forge " + tag,
      "--notes-file",
      "-",
    ],
    { input: notes },
  );
  const id = gh(
    "release",
    "view",
    tag,
    "--json",
    "databaseId",
    "--jq",
    ".databaseId",
  );
  assert.match(id, /^\d+$/);
  const draft = path + "/" + id;
  git("fetch", "--tags", "origin", "master:refs/remotes/origin/master");
  assert.equal(sourceTag(ref, git, source.sha), source.tag);
  verifyDraft(
    JSON.parse(gh("api", draft)),
    out,
    source.sha,
    ref,
    remoteRefs(git),
  );
  gh(
    "api",
    "--method",
    "PATCH",
    draft,
    "-F",
    "draft=false",
    "-f",
    "make_latest=true",
    "--silent",
  );
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , command, arg] = process.argv;
  const { GITHUB_REF, GITHUB_REPOSITORY, RELEASE_SHA } = process.env;
  const git = cli("git", execFileSync);
  if (command === "source") {
    console.log(sourceTag(GITHUB_REF, git));
  } else if (command === "desktop") {
    stageDesktop(arg, "src-tauri/target/release/bundle", "release-assets");
  } else if (command === "android") {
    verifyAndroidSigner(readFileSync(0, "utf8"), process.env.RELEASE_CERT);
  } else if (command === "prepare") {
    prepareRelease("bundles", "release-assets", GITHUB_REPOSITORY, RELEASE_SHA);
  } else if (command === "verify") {
    verifyDraft(
      readJson(0),
      "release-assets",
      RELEASE_SHA,
      GITHUB_REF,
      remoteRefs(git),
    );
  } else if (command === "publish") {
    publishRelease(
      {
        jobs: JSON.parse(process.env.RELEASE_JOBS),
        repository: GITHUB_REPOSITORY,
        ref: GITHUB_REF,
        out: "release-assets",
        notes: releaseNotes(
          readFileSync("CHANGELOG.md", "utf8"),
          readFileSync(0, "utf8"),
        ),
      },
      execFileSync,
    );
  } else throw Error("Unknown release operation");
}
