// Kanvas: a small self-hosted card board. No dependencies, Node 20+.
import http from "node:http";
import { readFile, writeFile, rename, mkdir, open, unlink, realpath, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { isIP } from "node:net";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
// In a portable (USB) build, app/ gets replaced on update, so data lives beside it in ../data.
const PORTABLE = existsSync(path.join(ROOT, ".portable"));
const DATA_DIR = process.env.DATA_DIR || (PORTABLE ? path.join(ROOT, "..", "data") : path.join(ROOT, "data"));
const DATA_FILE = path.join(DATA_DIR, "board.json");
const HOST = process.env.HOST || "127.0.0.1";
const PORT = process.env.PORT ? Number(process.env.PORT) : null; // null: first free port from 3000
const ARGS = new Set(process.argv.slice(2));
const OPEN_BROWSER = ARGS.has("--open") || process.env.OPEN_BROWSER === "1";
const TAILSCALE_SERVE = ARGS.has("--tailscale") || process.env.TAILSCALE_SERVE === "1";

// `tailscale serve` proxies from loopback and adds Tailscale-User-* headers.
// Only trust them on loopback connections, so nobody on the LAN can forge them.
const TRUST_TS = process.env.TRUST_TAILSCALE_HEADERS !== "false";

// Which names this server answers to. Without this check a web page could point its own domain at
// 127.0.0.1 (DNS rebinding) and read or edit the board through a visitor's browser. IP addresses
// can't be rebound, so they always pass; names must be localhost, a tailnet name, or listed here.
const ALLOWED_HOSTS = new Set((process.env.ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
function hostAllowed(header) {
  let name;
  try { name = new URL(`http://${header}`).hostname.toLowerCase().replace(/^\[|\]$/g, ""); } catch { return false; }
  return isIP(name) !== 0 || name === "localhost" || name.endsWith(".localhost") || name.endsWith(".ts.net") || ALLOWED_HOSTS.has(name);
}

const LANE_COLORS = ["vermilion", "cobalt", "forest", "plum", "ochre", "teal", "slate"];
const MAX = { name: 80, title: 200, notes: 5000, label: 30, labels: 40, item: 200, items: 60, assignee: 80 };
const PRIORITIES = ["low", "medium", "high", "urgent"];
// A real calendar date, so "2026-02-31" is refused rather than shown as "Invalid Date".
function isDate(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

let state = { version: 0, boards: [], trash: [] };

class StartupError extends Error {}

async function load() {
  try {
    await mkdir(DATA_DIR, { recursive: true });
    const probe = path.join(DATA_DIR, ".write-test");
    await writeFile(probe, "ok");
    await unlink(probe);
  } catch (err) {
    throw new StartupError(`Can't write to ${DATA_DIR} (${err.code || err.message}). If Kanvas is on a USB drive, check that it isn't locked or full.`);
  }
  if (!existsSync(DATA_FILE)) return;
  try { state = JSON.parse(await readFile(DATA_FILE, "utf8")); }
  catch { throw new StartupError(`${DATA_FILE} isn't valid JSON, so Kanvas stopped rather than overwrite it. Restore it from a backup or move it aside to start fresh.`); }
  state.trash ??= [];
}

// Writes are serialized and atomic: write a temp file, flush it to the disk (USB drives cache writes),
// then rename it over the old one. A crash or a pulled drive leaves the old file or the new one, never half.
let saving = Promise.resolve();
function save() {
  const snapshot = JSON.stringify(state, null, 1);
  const write = async () => {
    const tmp = DATA_FILE + ".tmp";
    const fh = await open(tmp, "w");
    try { await fh.writeFile(snapshot); await fh.sync(); } finally { await fh.close(); }
    await rename(tmp, DATA_FILE);
  };
  // A failed save must not block the ones after it.
  saving = saving.catch(() => {}).then(write);
  return saving;
}

function identity(req) {
  const ip = req.socket.remoteAddress || "";
  const loopback = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  const login = req.headers["tailscale-user-login"];
  if (TRUST_TS && loopback && login) {
    const decode = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
    return { login: decode(login), name: decode(req.headers["tailscale-user-name"] || login), tailscale: true };
  }
  return { login: null, name: null, tailscale: false };
}

/* Pictures in notes. Kanvas never stores images; a note points at one of two places:
   - /files/…, served read-only from a folder the owner manages (FILES_DIR, or a "files" folder in the data folder)
   - another server, only if its host is listed in IMAGE_HOSTS. Opening the card contacts that server, so it's off by default. */
const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
let filesDir = null;
let imageHosts = [];

async function configureImages() {
  imageHosts = (process.env.IMAGE_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean).map((entry) => {
    const m = /^(https?:\/\/)?((?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?)$/.exec(entry);
    if (!m) throw new StartupError(`IMAGE_HOSTS has "${entry}", which isn't a host name. Use names like photos.example.com or *.example.com, separated by commas.`);
    return (m[1] || "https://") + m[2];
  });
  SECURITY_HEADERS["Content-Security-Policy"] = SECURITY_HEADERS["Content-Security-Policy"].replace("img-src 'self' data:", ["img-src 'self' data:", ...imageHosts].join(" "));

  const wanted = process.env.FILES_DIR ? path.resolve(process.env.FILES_DIR) : path.join(DATA_DIR, "files");
  try {
    if ((await stat(wanted)).isDirectory()) filesDir = await realpath(wanted);
    else if (process.env.FILES_DIR) throw new StartupError(`FILES_DIR (${wanted}) is a file, not a folder.`);
  } catch (err) {
    if (err instanceof StartupError) throw err;
    if (process.env.FILES_DIR) throw new StartupError(`Can't open FILES_DIR (${wanted}): ${err.code || err.message}.`);
  }
}

async function sendImage(res, raw) {
  const notFound = () => send(res, 404, "Not found", "text/plain");
  if (!filesDir) return notFound();
  let rel;
  try { rel = decodeURIComponent(raw); } catch { return notFound(); }
  const type = IMAGE_TYPES[path.extname(rel).toLowerCase()];
  // Images only (an SVG can carry scripts), and no hidden files or "..".
  if (!type || rel.split(/[\\/]/).some((part) => !part || part.startsWith("."))) return notFound();
  // On Windows "notes.txt:x.png" is hidden data attached to notes.txt, not a picture.
  if (process.platform === "win32" && rel.includes(":")) return notFound();
  try {
    const file = await realpath(path.join(filesDir, rel));
    // A link pointing out of the folder. The join adds a closing slash, unless filesDir has one already ("E:\").
    if (!file.startsWith(path.join(filesDir, path.sep))) return notFound();
    const body = await readFile(file);
    // Opened on its own, a picture is shown by the browser's viewer, whose light backdrop and centering are inline styles.
    const policy = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "private, max-age=300", ...SECURITY_HEADERS, "Content-Security-Policy": policy });
    res.end(body);
  } catch { notFound(); }
}

class BadRequest extends Error {}
const text = (v, max, field) => {
  if (typeof v !== "string") throw new BadRequest(`${field} must be text`);
  const t = v.trim();
  if (!t) throw new BadRequest(`${field} can't be empty`);
  if (t.length > max) throw new BadRequest(`${field} is longer than ${max} characters`);
  return t;
};
const findBoard = (id) => state.boards.find((b) => b.id === id) || (() => { throw new BadRequest("That board no longer exists"); })();
const findList = (board, id) => board.lists.find((l) => l.id === id) || (() => { throw new BadRequest("That list no longer exists"); })();
function findCard(board, id) {
  for (const list of board.lists) {
    const i = list.cards.findIndex((c) => c.id === id);
    if (i !== -1) return { list, index: i, card: list.cards[i] };
  }
  throw new BadRequest("That card no longer exists");
}
const clampIndex = (i, len) => Math.max(0, Math.min(Number.isInteger(i) ? i : len, len));

// Optional card details, shared by create and update. Only fields present in the request change.
// Everything is checked on a copy first, so a request that fails changes nothing.
function cardFields(target, op, board) {
  const card = { ...target };
  if (op.title !== undefined) card.title = text(op.title, MAX.title, "Card title");
  if (op.notes !== undefined) {
    if (typeof op.notes !== "string" || op.notes.length > MAX.notes) throw new BadRequest(`Notes are longer than ${MAX.notes} characters`);
    card.notes = op.notes;
  }
  for (const k of ["start", "due"]) if (op[k] !== undefined) {
    if (op[k] !== null && !isDate(op[k])) throw new BadRequest(`${k === "due" ? "Due" : "Start"} date must be a date`);
    card[k] = op[k];
  }
  if (card.start && card.due && card.start > card.due) throw new BadRequest("The start date is after the due date");
  if (op.priority !== undefined) {
    if (op.priority !== null && !PRIORITIES.includes(op.priority)) throw new BadRequest("Unknown priority");
    card.priority = op.priority;
  }
  if (op.cover !== undefined) {
    if (op.cover !== null && !LANE_COLORS.includes(op.cover)) throw new BadRequest("Unknown cover color");
    card.cover = op.cover;
  }
  if (op.assignee !== undefined) {
    if (op.assignee !== null && (typeof op.assignee !== "string" || op.assignee.trim().length > MAX.assignee)) throw new BadRequest(`Assignee is longer than ${MAX.assignee} characters`);
    card.assignee = op.assignee?.trim() || null;
  }
  if (op.labels !== undefined) {
    if (!Array.isArray(op.labels)) throw new BadRequest("Labels must be a list");
    const known = new Set((board.labels || []).map((l) => l.id));
    card.labels = [...new Set(op.labels)].filter((id) => known.has(id)); // a label deleted meanwhile is dropped
  }
  if (op.checklist !== undefined) {
    if (!Array.isArray(op.checklist)) throw new BadRequest("Checklist must be a list");
    if (op.checklist.length > MAX.items) throw new BadRequest(`A checklist can have up to ${MAX.items} items`);
    card.checklist = op.checklist.map((it) => {
      if (!it || typeof it !== "object") throw new BadRequest("Checklist items must have text");
      return { id: typeof it.id === "string" && it.id.length <= 40 ? it.id : randomUUID(), text: text(it.text, MAX.item, "Checklist item"), done: it.done === true };
    });
  }
  Object.assign(target, card);
}

// The client must send the board's name back, so a stray click or request can't delete one.
function confirmBoardDelete(op) {
  const board = findBoard(op.boardId);
  if (typeof op.confirm !== "string" || op.confirm.trim() !== board.name) throw new BadRequest("Type the board's exact name to delete it");
  return board;
}

// Deleting moves things to the trash with enough context to put them back where they were.
function toTrash(kind, item, where, by, now) {
  state.trash.unshift({ id: randomUUID(), kind, item, ...where, deletedBy: by, deletedAt: now });
}
const findTrash = (id) => state.trash.find((t) => t.id === id) || (() => { throw new BadRequest("That item is no longer in the trash"); })();

function restore(t) {
  if (t.kind === "board") {
    state.boards.splice(clampIndex(t.index, state.boards.length), 0, t.item);
    return { boardId: t.item.id };
  }
  const board = state.boards.find((b) => b.id === t.boardId);
  if (!board) throw new BadRequest(`Its board "${t.boardName}" is in the trash or gone. Restore the board first.`);
  if (t.kind === "list") {
    board.lists.splice(clampIndex(t.index, board.lists.length), 0, t.item);
    return { boardId: board.id };
  }
  // A card goes back to its list; if that list is gone, to the board's first list.
  let list = board.lists.find((l) => l.id === t.listId);
  let movedTo = null;
  if (!list) {
    if (state.trash.some((x) => x.kind === "list" && x.item.id === t.listId)) throw new BadRequest(`Its list "${t.listName}" is in the trash. Restore the list first.`);
    list = board.lists[0];
    if (!list) throw new BadRequest(`"${board.name}" has no lists to put the card in. Add a list first.`);
    movedTo = list.name;
  }
  list.cards.splice(clampIndex(list.id === t.listId ? t.index : list.cards.length, list.cards.length), 0, t.item);
  return { boardId: board.id, movedTo };
}

function apply(op, who) {
  if (!op || typeof op !== "object" || Array.isArray(op)) throw new BadRequest("Request must be a JSON object");
  const now = new Date().toISOString();
  const by = who.login;
  switch (op.type) {
    case "board.create": {
      const board = { id: randomUUID(), name: text(op.name, MAX.name, "Board name"), lists: [], createdBy: by, createdAt: now };
      state.boards.push(board);
      return { id: board.id };
    }
    case "board.rename": findBoard(op.boardId).name = text(op.name, MAX.name, "Board name"); return {};
    case "board.delete": {
      const board = confirmBoardDelete(op);
      const index = state.boards.indexOf(board);
      state.boards.splice(index, 1);
      toTrash("board", board, { index }, by, now);
      return {};
    }
    case "list.create": {
      const board = findBoard(op.boardId);
      const color = LANE_COLORS.includes(op.color) ? op.color : LANE_COLORS[board.lists.length % LANE_COLORS.length];
      const list = { id: randomUUID(), name: text(op.name, MAX.name, "List name"), color, cards: [] };
      board.lists.push(list);
      return { id: list.id };
    }
    case "list.update": {
      const list = findList(findBoard(op.boardId), op.listId);
      if (op.color !== undefined && !LANE_COLORS.includes(op.color)) throw new BadRequest("Unknown lane color");
      if (op.name !== undefined) list.name = text(op.name, MAX.name, "List name");
      if (op.color !== undefined) list.color = op.color;
      return {};
    }
    case "list.move": {
      const board = findBoard(op.boardId);
      const from = board.lists.findIndex((l) => l.id === op.listId);
      if (from === -1) throw new BadRequest("That list no longer exists");
      const [list] = board.lists.splice(from, 1);
      board.lists.splice(clampIndex(op.index, board.lists.length), 0, list);
      return {};
    }
    case "list.delete": {
      const board = findBoard(op.boardId);
      const index = board.lists.findIndex((l) => l.id === op.listId);
      if (index === -1) throw new BadRequest("That list no longer exists");
      const [list] = board.lists.splice(index, 1);
      toTrash("list", list, { boardId: board.id, boardName: board.name, index }, by, now);
      return {};
    }
    case "card.create": {
      const board = findBoard(op.boardId);
      const list = findList(board, op.listId);
      const card = { id: randomUUID(), title: text(op.title, MAX.title, "Card title"), notes: "", due: null,
        createdBy: by, createdAt: now, updatedBy: by, updatedAt: now };
      cardFields(card, op, board);
      list.cards.splice(clampIndex(op.index, list.cards.length), 0, card);
      return { id: card.id };
    }
    case "card.update": {
      const board = findBoard(op.boardId);
      const { card } = findCard(board, op.cardId);
      cardFields(card, op, board);
      card.updatedBy = by; card.updatedAt = now;
      return {};
    }
    case "label.create": {
      const board = findBoard(op.boardId);
      board.labels ??= [];
      if (board.labels.length >= MAX.labels) throw new BadRequest(`A board can have up to ${MAX.labels} labels`);
      if (!LANE_COLORS.includes(op.color)) throw new BadRequest("Unknown label color");
      const label = { id: randomUUID(), name: text(op.name, MAX.label, "Label name"), color: op.color };
      if (board.labels.some((l) => l.name.toLowerCase() === label.name.toLowerCase())) throw new BadRequest(`There's already a label called "${label.name}"`);
      board.labels.push(label);
      return { id: label.id };
    }
    case "label.delete": {
      const board = findBoard(op.boardId);
      board.labels = (board.labels || []).filter((l) => l.id !== op.labelId);
      for (const list of board.lists) for (const c of list.cards) if (c.labels) c.labels = c.labels.filter((id) => id !== op.labelId);
      return {};
    }
    case "card.move": {
      const board = findBoard(op.boardId);
      const { list, index, card } = findCard(board, op.cardId);
      const target = findList(board, op.toListId);
      list.cards.splice(index, 1);
      target.cards.splice(clampIndex(op.index, target.cards.length), 0, card);
      if (target !== list) { card.movedBy = by; card.movedAt = now; card.movedTo = target.name; }
      return {};
    }
    case "card.delete": {
      const board = findBoard(op.boardId);
      const { list, index, card } = findCard(board, op.cardId);
      list.cards.splice(index, 1);
      toTrash("card", card, { boardId: board.id, boardName: board.name, listId: list.id, listName: list.name, index }, by, now);
      return {};
    }
    case "trash.restore": {
      const t = findTrash(op.trashId);
      const result = restore(t);
      state.trash = state.trash.filter((x) => x !== t);
      return result;
    }
    case "trash.purge": {
      findTrash(op.trashId);
      state.trash = state.trash.filter((x) => x.id !== op.trashId);
      return {};
    }
    case "trash.empty": {
      // The client says how many items it saw, so something deleted a moment ago isn't wiped unseen.
      if (op.count !== state.trash.length) throw new BadRequest("The trash changed while you were looking. Check it and try again.");
      state.trash = [];
      return {};
    }
    default: throw new BadRequest("Unknown action");
  }
}

// Server-sent events: every open tab gets the new state after each change.
const clients = new Set();
function broadcast() {
  const msg = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
  for (const res of clients) res.write(msg);
}
setInterval(() => { for (const res of clients) res.write(": keepalive\n\n"); }, 25000).unref();

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...SECURITY_HEADERS });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 100_000) throw new BadRequest("Request too large"); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new BadRequest("Request wasn't valid JSON"); }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostAllowed(req.headers.host)) return send(res, 403, `Kanvas doesn't answer to "${req.headers.host}". Open it by its localhost, IP or tailnet address, or add this name to ALLOWED_HOSTS.`, "text/plain; charset=utf-8");
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/api/state" && req.method === "GET") return send(res, 200, { ...state, me: identity(req), images: { files: Boolean(filesDir), hosts: imageHosts } });

    if (url.pathname === "/api/events" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", ...SECURITY_HEADERS });
      res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    if (url.pathname === "/api/op" && req.method === "POST") {
      // Same-origin check: blocks other sites from posting into the board through a visitor's browser.
      const origin = req.headers.origin;
      let originHost = null;
      try { if (origin) originHost = new URL(origin).host; } catch {}
      if (origin && originHost !== req.headers.host) return send(res, 403, { error: "Cross-site request refused" });
      const op = await readJson(req);
      const result = apply(op, identity(req));
      state.version++;
      try { await save(); }
      catch (err) {
        console.error(`Couldn't write ${DATA_FILE}: ${err.message}`);
        broadcast();
        return send(res, 507, { error: "That change is on the board but couldn't be written to disk. It will be saved with the next change once the drive is writable again; check that it isn't full, locked, or unplugged." });
      }
      broadcast();
      return send(res, 200, { ok: true, ...result, version: state.version });
    }

    if (url.pathname.startsWith("/files/") && req.method === "GET") return sendImage(res, url.pathname.slice("/files/".length));

    if (req.method === "GET") {
      let rel;
      try { rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, ""); }
      catch { return send(res, 404, "Not found", "text/plain"); }
      const file = path.join(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, "Not found", "text/plain");
      try { return send(res, 200, await readFile(file), TYPES[path.extname(file)] || "application/octet-stream"); }
      catch { return send(res, 404, "Not found", "text/plain"); }
    }
    send(res, 405, { error: "Method not allowed" });
  } catch (err) {
    if (err instanceof BadRequest) return send(res, 400, { error: err.message });
    console.error(err);
    send(res, 500, { error: "The server hit an error saving that change. Check the server log." });
  }
});

/* ---------- startup ---------- */
const sh = promisify(execFile);

function listen(port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => { server.off("listening", onOk); reject(err); };
    const onOk = () => { server.off("error", onError); resolve(port); };
    server.once("error", onError);
    server.once("listening", onOk);
    server.listen(port, HOST);
  });
}

// A USB copy runs on whatever computer it's plugged into, so take the first free port from 3000 unless PORT is set.
async function listenSomewhere() {
  if (PORT !== null) {
    try { return await listen(PORT); }
    catch (err) { throw new StartupError(err.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Set PORT to another number, or leave it unset to pick a free one.` : err.message); }
  }
  for (let port = 3000; port < 3020; port++) {
    try { return await listen(port); }
    catch (err) { if (err.code !== "EADDRINUSE") throw err; }
  }
  throw new StartupError("Ports 3000 to 3019 are all in use. Set PORT to a free port.");
}

function openBrowser(url) {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

// The Tailscale CLI isn't always on PATH (the Mac app keeps it inside the bundle).
const TAILSCALE_BINS = process.platform === "darwin"
  ? ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
  : process.platform === "win32" ? ["tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"] : ["tailscale"];
let tailscaleBin = null;

async function startTailscaleServe(port) {
  for (const bin of TAILSCALE_BINS) {
    try { await sh(bin, ["version"]); tailscaleBin = bin; break; } catch {}
  }
  if (!tailscaleBin) return console.warn("Tailscale isn't installed on this computer, so Kanvas is only on this machine. Install it from https://tailscale.com/download");
  try {
    await sh(tailscaleBin, ["serve", "--bg", String(port)]);
    const { stdout } = await sh(tailscaleBin, ["status", "--json"]);
    const host = JSON.parse(stdout).Self?.DNSName?.replace(/\.$/, "");
    console.log(`On your tailnet: https://${host || "<this machine>.<tailnet>.ts.net"}`);
  } catch (err) {
    tailscaleBin = null;
    console.warn(`Couldn't share Kanvas with tailscale serve: ${(err.stderr || err.message).trim()}`);
  }
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log("\nStopping Kanvas…");
  server.close();
  for (const res of clients) res.end();
  if (tailscaleBin) await sh(tailscaleBin, ["serve", "--https=443", "off"]).catch(() => {});
  await saving.catch(() => {});
  console.log("All changes are saved. It's safe to close this window or unplug the drive.");
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await load();
  await configureImages();
  const port = await listenSomewhere();
  const url = `http://${HOST.includes(":") ? `[${HOST}]` : HOST}:${port}`;
  console.log(`Kanvas is running at ${url}`);
  console.log(`Data: ${DATA_FILE}`);
  if (filesDir) console.log(`Pictures for notes: ${filesDir}`);
  if (imageHosts.length) console.log(`Notes may show pictures from: ${imageHosts.join(", ")}`);
  if (HOST !== "127.0.0.1" && HOST !== "::1") console.warn("Listening beyond loopback: anyone who can reach this port can edit boards.");
  if (TAILSCALE_SERVE) await startTailscaleServe(port);
  if (OPEN_BROWSER) openBrowser(url.replace("127.0.0.1", "localhost"));
  console.log("Press Ctrl+C to stop.");
} catch (err) {
  if (!(err instanceof StartupError)) throw err;
  console.error(`Kanvas couldn't start: ${err.message}`);
  process.exit(1);
}
