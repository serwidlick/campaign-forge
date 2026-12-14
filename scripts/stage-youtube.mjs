// Keep Node workers, runtime data and licences together outside Vite's dist.
// Resolve from each real package because pnpm links dependencies alongside it.
import {
  cpSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";

if (["android", "ios"].includes(process.env.TAURI_ENV_PLATFORM))
  process.exit(0);

const root = realpathSync(resolve(import.meta.dirname, ".."));
const packages = new Map();
function collect(parent, name) {
  const from = createRequire(join(parent, "package.json"));
  const path = from.resolve
    .paths(name + "/package.json")
    .map((base) => join(base, name))
    .find((dir) => existsSync(join(dir, "package.json")));
  if (!path) throw new Error(`Missing ${name}. Run pnpm install first.`);
  const dir = realpathSync(path);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  // The pinned runtime is flat. Never silently pick a conflicting version.
  const existing = packages.get(name);
  if (pkg.name !== name || (existing && existing.version !== pkg.version))
    throw new Error(`Review the desktop dependency layout for ${name}.`);
  if (existing) return;
  packages.set(name, { dir, version: pkg.version });
  for (const dep of Object.keys(pkg.dependencies ?? {})) collect(dir, dep);
}
collect(root, "@distube/ytdl-core");

// Only replace our generated tree, never the workspace's node_modules.
const runtime = join(root, "src-tauri", "youtube-runtime");
const output = join(runtime, "node_modules");
if (
  realpathSync(runtime) !== runtime ||
  (existsSync(output) && realpathSync(output) !== output)
)
  throw new Error("Unexpected link in the desktop runtime output.");
rmSync(output, { recursive: true, force: true });
for (const [name, { dir }] of packages) {
  cpSync(dir, join(output, name), {
    recursive: true,
    // Drop development artifacts. Keep runtime data, worker files and notices.
    filter: (file) =>
      basename(file) !== "node_modules" &&
      !/\.(?:map|[cm]?ts|tsbuildinfo)$/.test(file),
  });
}
