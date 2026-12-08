#!/usr/bin/env node
// Packs and publishes the @skillsregistry/* SDK packages whose package.json
// version is not on npm yet. Used by .github/workflows/publish-sdk.yml.
//
//   node scripts/sdk-release.mjs plan
//       Print the unpublished packages, in dependency order. Exits 0 either way.
//   node scripts/sdk-release.mjs pack <dir>
//       `pnpm pack` each unpublished package into <dir> (pnpm rewrites
//       `workspace:*` to the real version, which `npm pack` would not) and
//       write <dir>/release.json listing the tarballs in publish order.
//       Writes "pending=<names>" to $GITHUB_OUTPUT when that is set.
//       Run after `pnpm build`.
//   node scripts/sdk-release.mjs publish <dir>
//       `npm publish --provenance` each tarball in <dir>/release.json, in
//       order, skipping any version that is already on npm (so a re-run after a
//       partial failure picks up where it stopped). Needs npm >= 11.5.1 and an
//       OIDC token (npm trusted publishing); no npm token is used.
//
// Plain Node with no dependencies, so the publish job never installs or runs
// the repository's dependency tree.

import { existsSync, readdirSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(root, "packages");

const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: "utf8", ...opts });

// Every public package under packages/, sorted so each one comes after the
// first-party packages it depends on.
export const publishablePackages = () => {
  const pkgs = new Map();
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(packagesDir, entry.name, "package.json");
    if (!existsSync(manifestPath)) continue;
    const pkg = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (pkg.private === true) continue;
    pkgs.set(pkg.name, { name: pkg.name, version: pkg.version, dir: join("packages", entry.name), pkg });
  }
  const ordered = [];
  const state = new Map();
  const visit = (name, trail) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "visiting") {
      throw new Error(`dependency cycle: ${[...trail, name].join(" -> ")}`);
    }
    state.set(name, "visiting");
    const { pkg } = pkgs.get(name);
    const deps = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies };
    for (const dep of Object.keys(deps).sort()) {
      if (pkgs.has(dep)) visit(dep, [...trail, name]);
    }
    state.set(name, "done");
    ordered.push(pkgs.get(name));
  };
  for (const name of [...pkgs.keys()].sort()) visit(name, []);
  return ordered;
};

// true when name@version is on the registry. A 404 (new package) or an empty
// answer (package exists, version does not) both mean "not published"; any
// other failure stops the release rather than guessing.
export const isPublished = (name, version) => {
  const res = run("npm", ["view", `${name}@${version}`, "version", "--json"]);
  if (res.status === 0) {
    const out = res.stdout.trim();
    if (out === "") return false;
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed.includes(version) : parsed === version;
  }
  if (/E404|404 Not Found/.test(`${res.stdout}\n${res.stderr}`)) return false;
  throw new Error(`npm view ${name}@${version} failed (exit ${res.status}):\n${res.stderr}`);
};

const unpublished = () => publishablePackages().filter((p) => !isPublished(p.name, p.version));

const plan = () => {
  const pending = unpublished();
  if (pending.length === 0) {
    console.log("Every @skillsregistry/* package version is already on npm.");
  } else {
    for (const p of pending) console.log(`${p.name}@${p.version}  (${p.dir})`);
  }
  return pending;
};

const pack = (outDir) => {
  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });
  const pending = plan();
  const release = [];
  for (const p of pending) {
    const before = new Set(readdirSync(out));
    const res = run("pnpm", ["pack", "--pack-destination", out], { cwd: join(root, p.dir), stdio: ["ignore", "pipe", "inherit"] });
    if (res.status !== 0) throw new Error(`pnpm pack failed for ${p.name} (exit ${res.status})`);
    const created = readdirSync(out).filter((f) => f.endsWith(".tgz") && !before.has(f));
    if (created.length !== 1) throw new Error(`expected one new tarball for ${p.name}, found: ${created.join(", ") || "none"}`);
    // A workspace: range left in the packed manifest would publish a package
    // nobody can install.
    const manifest = run("tar", ["-xzOf", join(out, created[0]), "package/package.json"]);
    if (manifest.status !== 0) throw new Error(`could not read package.json from ${created[0]}`);
    if (manifest.stdout.includes("workspace:")) throw new Error(`${created[0]} still has a workspace: range`);
    release.push({ name: p.name, version: p.version, tarball: created[0] });
    console.log(`packed ${created[0]}`);
  }
  writeFileSync(join(out, "release.json"), `${JSON.stringify(release, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `pending=${release.map((r) => r.name).join(" ")}\n`);
  }
};

const publish = (dir) => {
  const base = resolve(dir);
  const release = JSON.parse(readFileSync(join(base, "release.json"), "utf8"));
  if (release.length === 0) {
    console.log("Nothing to publish.");
    return;
  }
  for (const r of release) {
    if (isPublished(r.name, r.version)) {
      console.log(`skip ${r.name}@${r.version}: already on npm`);
      continue;
    }
    console.log(`publishing ${r.name}@${r.version}`);
    const res = run("npm", ["publish", `./${r.tarball}`, "--provenance", "--access", "public"], { cwd: base, stdio: "inherit" });
    if (res.status !== 0) throw new Error(`npm publish failed for ${r.name}@${r.version} (exit ${res.status})`);
  }
};

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [cmd, dir] = process.argv.slice(2);
  try {
    if (cmd === "plan") plan();
    else if (cmd === "pack" && dir) pack(dir);
    else if (cmd === "publish" && dir) publish(dir);
    else {
      console.error("usage: sdk-release.mjs plan | pack <dir> | publish <dir>");
      process.exit(2);
    }
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
