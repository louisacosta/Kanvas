#!/usr/bin/env node
// Builds the files for a Kanvas release into dist/release/:
//
//   kanvas-<version>-portable-windows-x64.zip   unzip and double-click; carries its own Node
//   kanvas-<version>-portable-macos-arm64.zip   (Apple silicon)
//   kanvas-<version>-portable-macos-x64.zip     (Intel)
//   kanvas-<version>-portable-linux-x64.zip
//   kanvas-<version>-portable-linux-arm64.zip
//   kanvas-<version>-selfhost.tar.gz / .zip     for a server: Node, Docker, or systemd
//   SHA256SUMS.txt
//
//   node scripts/release.mjs                          # everything, newest Node LTS
//   node scripts/release.mjs --platforms linux-x64    # fewer portable builds
//   node scripts/release.mjs --node 24.11.1           # a specific Node version
//   node scripts/release.mjs --local                  # no downloads: portable build for this computer only
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { zipDir } from "./zip.mjs";

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "dist", "release");
const STAGE = path.join(OUT, ".staging");
const ALL = ["win-x64", "darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];
const FRIENDLY = { win: "windows", darwin: "macos", linux: "linux" };
const friendly = (p) => { const [os, arch] = p.split("-"); return `${FRIENDLY[os]}-${arch}`; };
const version = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

// Everything a server install needs, and nothing from the portable build.
const SELFHOST = ["server.js", "package.json", "public", "LICENSE", "README.md", "Dockerfile", ".dockerignore",
  "docker-compose.yml", ".env.example", "tailscale/serve.json", "deploy/kanvas.service"];

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; };
const local = argv.includes("--local");
const thisPlatform = `${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
const platforms = local ? [thisPlatform] : (opt("--platforms") || ALL.join(",")).split(",").map((p) => p.trim());

async function portable(p) {
  const dir = path.join(STAGE, p, "Kanvas");
  const args = [path.join(ROOT, "scripts", "build-usb.mjs"), "--out", dir];
  if (local) args.push("--local"); else args.push("--platforms", p);
  if (opt("--node")) args.push("--node", opt("--node"));
  const { stdout } = await run(process.execPath, args, { maxBuffer: 1 << 24 });
  process.stdout.write(stdout.split("\n").filter((l) => l.startsWith("  ")).map((l) => l + "\n").join(""));
  const file = `kanvas-${version}-portable-${friendly(p)}.zip`;
  await zipDir(dir, "Kanvas", path.join(OUT, file));
  return file;
}

async function selfhost() {
  const name = `kanvas-${version}`;
  const dir = path.join(STAGE, "selfhost", name);
  for (const f of SELFHOST) {
    await mkdir(path.dirname(path.join(dir, f)), { recursive: true });
    await cp(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  }
  const tgz = `${name}-selfhost.tar.gz`, zip = `${name}-selfhost.zip`;
  await run("tar", ["-czf", path.join(OUT, tgz), "-C", path.dirname(dir), name]);
  await zipDir(dir, name, path.join(OUT, zip));
  return [tgz, zip];
}

async function main() {
  console.log(`Building Kanvas ${version} release files in ${OUT}`);
  await rm(OUT, { recursive: true, force: true });
  await mkdir(STAGE, { recursive: true });
  const files = [];
  for (const p of platforms) {
    if (!ALL.includes(p)) throw new Error(`Unknown platform "${p}". Pick from: ${ALL.join(", ")}`);
    console.log(`portable ${friendly(p)}`);
    files.push(await portable(p));
  }
  console.log("self-host");
  files.push(...(await selfhost()));

  const sums = [];
  for (const f of files) sums.push(`${createHash("sha256").update(await readFile(path.join(OUT, f))).digest("hex")}  ${f}`);
  await writeFile(path.join(OUT, "SHA256SUMS.txt"), sums.join("\n") + "\n");
  await rm(STAGE, { recursive: true, force: true });

  for (const f of (await readdir(OUT)).sort()) console.log(`  ${f}`);
  console.log("Done.");
}

main().catch((err) => { console.error(`release: ${err.message}`); process.exit(1); });
