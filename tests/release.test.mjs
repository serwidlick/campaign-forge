import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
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
  prepareRelease,
  stageDesktop,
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

test("one draft contains the complete installer set and four verified Tauri updates", (t) => {
  const { root, out, verify } = builds(t);
  const checks = t.mock.fn(verify);
  prepareRelease(root, out, repo, sha, checks);
  assert.equal(checks.mock.callCount(), 4);
  const manifest = JSON.parse(readFileSync(join(out, "latest.json")));
  assert.equal(manifest.version, version);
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
  const assets = readdirSync(out).map((name) => {
    const data = readFileSync(join(out, name));
    return {
      name,
      state: "uploaded",
      size: data.length,
      digest: "sha256:" + createHash("sha256").update(data).digest("hex"),
    };
  });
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
