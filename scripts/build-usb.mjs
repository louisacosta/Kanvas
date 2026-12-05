#!/usr/bin/env node
// Builds a portable copy of Kanvas that runs from a USB drive (or any folder) on Windows, macOS and Linux.
//
//   node scripts/build-usb.mjs                         # all platforms, newest Node LTS, into dist/Kanvas
//   node scripts/build-usb.mjs --out /media/me/USB/Kanvas
//   node scripts/build-usb.mjs --platforms win-x64,darwin-arm64
//   node scripts/build-usb.mjs --node 24.11.1          # a specific Node version
//   node scripts/build-usb.mjs --local                 # no downloads: copy the Node running this script
//
// Node binaries come from nodejs.org and are checked against its published SHA-256 sums.
// Running it again updates app/ and runtime/ and never touches data/.
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { chmod, copyFile, cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALL = ["win-x64", "darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];
const DIST = "https://nodejs.org/dist";

function args() {
  const a = process.argv.slice(2);
  const get = (name) => { const i = a.indexOf(name); return i === -1 ? null : a[i + 1]; };
  if (a.includes("--help")) { console.log(usage()); process.exit(0); }
  const platforms = (get("--platforms") || ALL.join(",")).split(",").map((p) => p.trim()).filter(Boolean);
  for (const p of platforms) if (!ALL.includes(p)) fail(`Unknown platform "${p}". Pick from: ${ALL.join(", ")}`);
  return { out: path.resolve(get("--out") || path.join(ROOT, "dist", "Kanvas")), platforms, node: get("--node"), local: a.includes("--local") };
}
// Usage is the comment block at the top of this file.
const usage = () => readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1).filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n");
function fail(msg) { console.error(`build-usb: ${msg}`); process.exit(1); }

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) fail(`${url} answered ${res.status}`);
  return res.text();
}

async function download(url, file) {
  const res = await fetch(url);
  if (!res.ok || !res.body) fail(`${url} answered ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
}

async function sha256(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

async function pickVersion(wanted) {
  if (wanted) return wanted.replace(/^v/, "");
  const index = JSON.parse(await fetchText(`${DIST}/index.json`));
  const lts = index.find((r) => r.lts);
  if (!lts) fail("Couldn't find a Node LTS release on nodejs.org");
  return lts.version.slice(1);
}

// Fetch one platform's node binary into runtime/<platform>/, using a download cache in dist/.cache.
async function addRuntime(version, platform, sums, runtimeDir) {
  const cache = path.join(ROOT, "dist", ".cache", `v${version}`);
  await mkdir(cache, { recursive: true });
  const isWin = platform.startsWith("win");
  const remote = isWin ? `${platform}/node.exe` : `node-v${version}-${platform}.tar.gz`;
  const expected = sums.get(remote);
  if (!expected) fail(`nodejs.org has no ${remote} for v${version}`);
  const cached = path.join(cache, remote.replace("/", "-"));
  if (!existsSync(cached) || (await sha256(cached)) !== expected) {
    process.stdout.write(`  downloading ${remote} … `);
    await download(`${DIST}/v${version}/${remote}`, cached);
    console.log(`${((await stat(cached)).size / 1e6).toFixed(0)} MB`);
  }
  if ((await sha256(cached)) !== expected) { await rm(cached); fail(`${remote} didn't match its published checksum, so it was discarded. Try again.`); }

  const dest = path.join(runtimeDir, platform);
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  if (isWin) return copyFile(cached, path.join(dest, "node.exe"));
  // Only bin/node is needed from the archive. tar ships with macOS, Linux and Windows 10+.
  await promisify(execFile)("tar", ["-xzf", cached, "-C", dest, "--strip-components=2", `node-v${version}-${platform}/bin/node`]);
  await chmod(path.join(dest, "node"), 0o755);
}

const thisPlatform = () => `${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;

async function main() {
  const { out, platforms, node, local } = args();
  console.log(`Building Kanvas for USB in ${out}`);
  await mkdir(out, { recursive: true });

  // The program. Replaced on every build; data/ sits beside it and is left alone.
  const app = path.join(out, "app");
  await rm(app, { recursive: true, force: true });
  await mkdir(app, { recursive: true });
  for (const f of ["server.js", "package.json", "LICENSE", "README.md"]) await copyFile(path.join(ROOT, f), path.join(app, f));
  await cp(path.join(ROOT, "public"), path.join(app, "public"), { recursive: true });
  // Tells server.js its data lives in ../data, so a rebuild (which replaces app/) never touches it.
  await writeFile(path.join(app, ".portable"), "Data for this copy of Kanvas is in ../data\n");

  // Launchers and the plain-text guide go at the top level, where people look first.
  // Only the launchers for the systems this copy can run on.
  const targets = local ? [thisPlatform()] : platforms;
  const LAUNCHER = { win: "Start Kanvas (Windows).bat", darwin: "Start Kanvas (Mac).command", linux: "Start Kanvas (Linux).sh" };
  const launchers = [...new Set(targets.map((p) => LAUNCHER[p.split("-")[0]]))];
  for (const f of [...launchers, "README.txt"]) {
    await copyFile(path.join(ROOT, "usb", f), path.join(out, f));
    if (/\.(command|sh)$/.test(f)) await chmod(path.join(out, f), 0o755);
  }
  await mkdir(path.join(out, "data"), { recursive: true });

  const runtimeDir = path.join(out, "runtime");
  if (local) {
    const p = thisPlatform();
    if (!ALL.includes(p)) fail(`--local doesn't support ${p}`);
    const dest = path.join(runtimeDir, p);
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    await copyFile(process.execPath, path.join(dest, p.startsWith("win") ? "node.exe" : "node"));
    if (!p.startsWith("win")) await chmod(path.join(dest, "node"), 0o755);
    console.log(`  runtime: copied this computer's Node ${process.version} for ${p} only`);
  } else {
    const version = await pickVersion(node);
    console.log(`  runtime: Node ${version} for ${platforms.join(", ")}`);
    const sums = new Map((await fetchText(`${DIST}/v${version}/SHASUMS256.txt`)).trim().split("\n").map((line) => {
      const [hash, name] = line.trim().split(/\s+/);
      return [name, hash];
    }));
    for (const p of platforms) await addRuntime(version, p, sums, runtimeDir);
  }

  console.log(`Done. Copy ${out} to a USB drive (or build straight onto it with --out) and open README.txt there.`);
}

main().catch((err) => fail(err.stack || String(err)));
