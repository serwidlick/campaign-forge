import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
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
import { basename, join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { rootCertificates } from "node:tls";
import {
  changelogSection,
  prepareRelease,
  publishRelease,
  releaseNotes,
  stageDesktop,
  verifyAndroidSigner,
  verifyDraft,
  verifySource,
  verifyTarget,
} from "../scripts/release.mjs";

const sha = "a".repeat(40);
const other = "b".repeat(40);
const { version, plugins } = JSON.parse(
  readFileSync("src-tauri/tauri.conf.json"),
);
const tag = "v" + version;
const master = "refs/heads/master";
const ref = "refs/tags/" + tag;
const untagged = sha + "\t" + master + "\n";
const repo = "serwidlick/campaign-forge";
const base = "https://github.com/" + repo + "/releases/download/" + tag + "/";

test("APK verification requires the release certificate across signer labels", () => {
  const [pem, different] = rootCertificates;
  const digest = createHash("sha256")
    .update(new X509Certificate(pem).raw)
    .digest("hex");
  const report = "V2 Signer:\n" + pem + "\nV3.0 Signer:\n" + pem;
  verifyAndroidSigner(report, digest);
  assert.throws(() => verifyAndroidSigner("", digest), /No verified APK/);
  assert.throws(
    () => verifyAndroidSigner(report, "0".repeat(64)),
    /unexpected/,
  );
  assert.throws(
    () => verifyAndroidSigner(report + "\n" + different, digest),
    /unexpected/,
  );
});

test("only the promoted commit and its exact release tag can publish", () => {
  assert.equal(verifySource(master, sha, sha), tag);
  assert.equal(verifySource(ref, sha, sha, sha), tag);
  assert.throws(() => verifySource(ref, sha, sha, other));
  assert.throws(() => verifySource(master, sha, other));
  assert.throws(() => verifySource("refs/heads/development", sha, sha));
  assert.throws(() => verifySource("refs/tags/v0.0.0", sha, sha, sha));
});

test("publishing checks the promoted commit against the remote tag and master", () => {
  const lightweight = untagged + sha + "\t" + ref + "\n";
  const annotated =
    untagged + other + "\t" + ref + "\n" + sha + "\t" + ref + "^{}\n";
  verifyTarget(ref, sha, "master", lightweight);
  verifyTarget(ref, sha, "master", annotated);
  verifyTarget(master, sha, "master", annotated);
  verifyTarget(master, sha, sha, untagged);
  assert.throws(() => verifyTarget(master, sha, "master", untagged));
  assert.throws(() => verifyTarget(ref, sha, sha, untagged));
  assert.throws(() =>
    verifyTarget(ref, sha, sha, untagged + other + "\t" + ref),
  );
  assert.throws(() =>
    verifyTarget(ref, sha, sha, lightweight + other + "\t" + ref + "^{}"),
  );
  assert.throws(() =>
    verifyTarget(ref, sha, sha, annotated.replace(sha, other)),
  );
});

// CI runs this on every pull request, so a version bump without notes fails
// there, and the Release workflow runs it before anything is built.
test("the changelog has notes for the version being released", () => {
  const changelog = readFileSync("CHANGELOG.md", "utf8");
  const notes = releaseNotes(changelog, "Run the installer.\n");
  assert.ok(notes.startsWith(changelogSection(changelog, version)));
  assert.ok(notes.endsWith("\n\n## Installing\n\nRun the installer.\n"));
});

test("a changelog section is matched by its exact version", () => {
  const changelog = [
    "# Changelog",
    "## Unreleased",
    "## 1.2.10 - 2026-01-02",
    "### New",
    "- Ten",
    "## 1.2.1",
    "- One",
    "## 1.2.0",
    "### New",
    "",
  ].join("\r\n\r\n");
  assert.equal(changelogSection(changelog, "1.2.10"), "### New\n\n- Ten");
  assert.equal(changelogSection(changelog, "1.2.1"), "- One");
  assert.throws(() => changelogSection(changelog, "1.2"), /needs one section/);
  assert.throws(() => changelogSection(changelog, "1.2.0"), /Empty/);
  assert.throws(
    () => changelogSection(changelog + "## 1.2.1\n\n- Again\n", "1.2.1"),
    /needs one section/,
  );
});

function builds(t) {
  const root = mkdtempSync(join(tmpdir(), "forge-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = (os) => join(root, "release-" + sha + "-" + os);
  const out = join(root, "checked");
  for (const path of [
    "nsis/app-setup.exe",
    "appimage/app.AppImage",
    "deb/app.deb",
    "macos/app.app.tar.gz",
    "dmg/app.dmg",
  ]) {
    const [folder] = path.split("/");
    mkdirSync(join(root, folder));
    writeFileSync(join(root, path), path);
    if (!path.endsWith(".dmg"))
      writeFileSync(join(root, path + ".sig"), "signed " + path);
  }
  for (const os of ["windows", "macos", "linux"])
    stageDesktop(os, root, dir(os));
  mkdirSync(dir("android"));
  const apk = join(dir("android"), "Campaign.Forge_" + version + "_arm64.apk");
  writeFileSync(apk, "apk");
  const verify = (file, signature, key) => {
    assert.equal(key, plugins.updater.pubkey);
    assert.equal(signature, "signed " + readFileSync(file, "utf8"));
  };
  return { root, out, apk, dir, verify };
}

function uploads(files) {
  return files.map((file) => {
    const data = readFileSync(file);
    return {
      name: basename(file),
      state: "uploaded",
      size: data.length,
      digest: "sha256:" + createHash("sha256").update(data).digest("hex"),
    };
  });
}

test("one draft contains the complete installer set and four verified Tauri updates", (t) => {
  const { root, out, verify } = builds(t);
  const checks = t.mock.fn(verify);
  prepareRelease(root, out, repo, sha, checks);
  assert.equal(checks.mock.callCount(), 4);
  const manifest = JSON.parse(readFileSync(join(out, "latest.json")));
  assert.equal(manifest.version, version);
  const changelog = readFileSync("CHANGELOG.md", "utf8");
  assert.equal(
    manifest.notes,
    `What’s new in ${version}\n\n${changelogSection(changelog, version)}`,
  );
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    "darwin-aarch64",
    "linux-x86_64",
    "linux-x86_64-deb",
    "windows-x86_64",
  ]);
  assert.match(manifest.platforms["linux-x86_64"].url, /_amd64\.AppImage$/);
  assert.match(manifest.platforms["linux-x86_64-deb"].url, /_amd64\.deb$/);
  for (const { url, signature } of Object.values(manifest.platforms)) {
    assert.ok(url.startsWith(base));
    assert.equal(
      readFileSync(join(out, url.slice(base.length) + ".sig"), "utf8"),
      signature,
    );
  }
  const assets = uploads(readdirSync(out).map((name) => join(out, name)));
  const draft = {
    assets,
    draft: true,
    prerelease: false,
    target_commitish: sha,
    tag_name: tag,
  };
  const checkDraft = (candidate) =>
    verifyDraft(candidate, out, sha, master, untagged);
  checkDraft(draft);
  verifyDraft(
    { ...draft, target_commitish: "master" },
    out,
    sha,
    ref,
    untagged + sha + "\t" + ref,
  );
  for (const change of [
    { draft: false },
    { tag_name: "wrong" },
    { target_commitish: other },
    { assets: assets.slice(1) },
  ])
    assert.throws(() => checkDraft({ ...draft, ...change }));
  for (const asset of assets) {
    const digest = asset.digest;
    asset.digest = "wrong";
    assert.throws(() => checkDraft(draft));
    asset.digest = digest;
  }
});

// Use the production preparation and publication path with disposable files.
// The only remote operations available to the rehearsal are in memory.
function rehearsal(t) {
  const { root, out, verify } = builds(t);
  prepareRelease(root, out, repo, sha, verify);
  const jobs = {
    "release-source": { result: "success", outputs: { tag, sha } },
    build: { result: "success" },
    android: { result: "success" },
  };
  const previous = {
    tag_name: "v0.0.1",
    draft: false,
    assets: ["old installer", "old latest.json"],
  };
  const records = [previous];
  const remote = { latest: previous, refs: untagged, writes: 0 };
  const path = "repos/" + repo + "/releases";
  function execute(tool, args) {
    const [cmd, action] = args;
    if (tool === "git") {
      if (cmd === "rev-parse") return sha;
      if (cmd === "fetch" || cmd === "tag") return "";
      if (cmd === "ls-remote") return remote.refs;
    }
    if (tool === "gh" && cmd === "release") {
      if (action === "create") {
        assert.ok(args.includes("--draft"));
        const files = args.slice(3, args.indexOf("--draft"));
        records.push({
          tag_name: args[2],
          target_commitish: args[args.indexOf("--target") + 1],
          assets: uploads(files),
          draft: true,
          prerelease: false,
        });
        return "";
      }
      if (action === "view") return String(records.length - 1);
    }
    if (tool === "gh" && cmd === "api") {
      if (args.includes("--paginate")) {
        assert.ok(args.includes(path));
        return records.map((record) => record.tag_name).join("\n");
      }
      if (action === path + "/1") {
        if (remote.corrupt)
          records[1].assets.find(
            (asset) => asset.name === "latest.json",
          ).digest = "wrong";
        return JSON.stringify(records[1]);
      }
      if (args.includes("PATCH")) {
        assert.ok(args.includes(path + "/1"));
        assert.ok(args.includes("draft=false"));
        assert.ok(args.includes("make_latest=true"));
        remote.writes++;
        records[1].draft = false;
        remote.latest = records[1];
        return "";
      }
    }
    assert.fail("Unexpected command: " + [tool, ...args].join(" "));
  }
  const run = () =>
    publishRelease(
      { jobs, repository: repo, ref: master, out, notes: "fixture" },
      execute,
    );
  const unchanged = () => {
    assert.equal(remote.writes, 0);
    assert.equal(remote.latest, previous);
    assert.equal(previous.draft, false);
    assert.deepEqual(previous.assets, ["old installer", "old latest.json"]);
  };
  return { root, jobs, records, remote, run, unchanged };
}

test("release rehearsal: a failed desktop builder blocks even a complete set of files", (t) => {
  const { root, jobs, records, run, unchanged } = rehearsal(t);
  // Run the actual builder's staging command with an unsigned installer.
  const tauri = join(root, "src-tauri");
  const nsis = join(tauri, "target", "release", "bundle", "nsis");
  mkdirSync(nsis, { recursive: true });
  copyFileSync("src-tauri/tauri.conf.json", join(tauri, "tauri.conf.json"));
  writeFileSync(join(nsis, "unsigned-setup.exe"), "unsigned");
  const builder = spawnSync(
    process.execPath,
    [resolve("scripts/release.mjs"), "desktop", "windows"],
    {
      cwd: root,
      env: {},
      encoding: "utf8",
    },
  );
  assert.equal(builder.status, 1, builder.stderr);
  assert.match(builder.stderr, /ENOENT.*unsigned-setup\.exe\.sig/);
  jobs.build.result = builder.status === 0 ? "success" : "failure";
  assert.throws(run, /Failed release job: build/);
  jobs.build.result = "success";
  jobs.android.result = "failure";
  assert.throws(run, /Failed release job: android/);
  jobs.android.result = "success";
  jobs["release-source"].outputs.sha = other;
  assert.throws(run, /checkout differs from the verified source/);
  assert.equal(records.length, 1);
  unchanged();
});

test("release rehearsal: a corrupt uploaded manifest stays in a private draft", (t) => {
  const { records, remote, run, unchanged } = rehearsal(t);
  remote.corrupt = true;
  assert.throws(run, /latest\.json/);
  assert.equal(records[1].draft, true);
  assert.throws(run, /already exists/);
  assert.equal(records.length, 2);
  unchanged();
});

test("release rehearsal: a move of master during upload keeps the draft private", (t) => {
  const { records, remote, run, unchanged } = rehearsal(t);
  remote.refs = untagged.replace(sha, other);
  assert.throws(run, /promoted master commit/);
  assert.equal(records[1].draft, true);
  unchanged();
});

test("release rehearsal: a verified draft replaces latest exactly once", (t) => {
  const { records, remote, run } = rehearsal(t);
  run();
  assert.equal(remote.writes, 1);
  assert.equal(remote.latest, records[1]);
  assert.equal(remote.latest.tag_name, tag);
  assert.equal(remote.latest.draft, false);
});

test("a missing Debian signature or one for the AppImage blocks publication", (t) => {
  for (const missing of [true, false]) {
    const { root, out, dir, verify } = builds(t);
    const deb = join(
      dir("linux"),
      "Campaign.Forge_" + version + "_amd64.deb.sig",
    );
    if (missing) rmSync(deb);
    else writeFileSync(deb, "signed appimage/app.AppImage");
    assert.throws(() => prepareRelease(root, out, repo, sha, verify));
    assert.throws(() => readFileSync(join(out, "latest.json")), {
      code: "ENOENT",
    });
  }
});

test("a failed or mixed build cannot stage an updater manifest", (t) => {
  for (const error of [
    "missing apk",
    "empty apk",
    "wrong commit",
    "wrong repository",
    "invalid signature",
  ]) {
    const { root, out, apk, dir, verify } = builds(t);
    if (error === "missing apk") rmSync(apk);
    if (error === "empty apk") writeFileSync(apk, "");
    if (error === "invalid signature") {
      const sig = readdirSync(dir("macos")).find((p) => p.endsWith(".sig"));
      writeFileSync(join(dir("macos"), sig), "wrong signer");
    }
    assert.throws(() =>
      prepareRelease(
        root,
        out,
        error === "wrong repository" ? "other/repo" : repo,
        error === "wrong commit" ? other : sha,
        verify,
      ),
    );
    assert.throws(() => readFileSync(join(out, "latest.json")), {
      code: "ENOENT",
    });
  }
});
