import { renderMarkdown } from "/markdown.js";

const COLORS = ["vermilion", "cobalt", "forest", "plum", "ochre", "teal", "slate"];
const $ = (s) => document.querySelector(s);
const boardEl = $("#board");

let state = null;        // { version, boards, me }
let me = null;
let images = null;       // where notes may show pictures from: { files, hosts }
let boardId = null;
let ui = { creatingBoard: false, openMenu: null, addingCardIn: null, addingList: false, renamingList: null, renamingBoard: false, confirmBoardDelete: false, showingTrash: false, armedPurge: null, armedEmpty: false };

// Element builder. Text always goes through textContent, never HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

/* ---------- server ---------- */
async function op(body) {
  try {
    const res = await fetch("/api/op", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ boardId, ...body }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Server answered ${res.status}`);
    return data;
  } catch (err) {
    const friendly = err instanceof TypeError ? new Error("Couldn't reach the server, so this wasn't saved. Try again once it's back.") : err;
    toast(friendly.message);
    throw friendly;
  }
}

async function loadInitial() {
  try {
    const res = await fetch("/api/state");
    if (!res.ok) throw new Error();
    const data = await res.json();
    me = data.me; images = data.images;
    setState(data);
    connectLive();
  } catch {
    boardEl.replaceChildren(h("div", { class: "panel" },
      h("h1", { text: "Can't reach the board server" }),
      h("p", { text: "The page loaded but the server didn't answer. Check that it's running, then try again." }),
      h("div", {}, h("button", { type: "button", class: "btn solid", text: "Try again", onclick: () => { boardEl.replaceChildren(h("p", { class: "state-msg", text: "Loading your boards…" })); loadInitial(); } }))));
  }
}

function connectLive() {
  const live = $("#live");
  const es = new EventSource("/api/events");
  es.addEventListener("state", (e) => { live.textContent = "Live"; live.title = "Changes from others appear as they happen"; live.classList.remove("down"); setState(JSON.parse(e.data)); });
  es.onerror = () => { live.textContent = "Offline, reconnecting…"; live.title = "Changes from others will appear when the connection is back"; live.classList.add("down"); };
}

function setState(next) {
  state = next;
  if (!state.boards.some((b) => b.id === boardId)) {
    const fromHash = location.hash.slice(1);
    boardId = state.boards.some((b) => b.id === fromHash) ? fromHash : state.boards[0]?.id ?? null;
  }
  requestRender();
}

/* Live updates rebuild the board, so keep whatever the person is typing: same field, same text, same caret. */
function requestRender() {
  const a = document.activeElement;
  const form = a && boardEl.contains(a) && a.matches("input, textarea") ? a.closest("form[data-key]") : null;
  const saved = form && { key: form.dataset.key, value: a.value, start: a.selectionStart, end: a.selectionEnd };
  // A focused card, trash button or heading gets focus back after the rebuild.
  const host = !form && a && boardEl.contains(a) ? a.closest("[data-card], [data-trash], h1") : null;
  const hostSel = host && (host.dataset.card ? `[data-card="${CSS.escape(host.dataset.card)}"]` : host.dataset.trash ? `[data-trash="${CSS.escape(host.dataset.trash)}"]` : "h1");
  const btnText = host && a !== host ? a.textContent : null;
  const filterCtl = !form && a?.id?.startsWith("flt-") ? a.id : null;
  render();
  refreshDialog();
  if (filterCtl) document.getElementById(filterCtl)?.focus();
  if (hostSel && !dlg.open) {
    const h2 = boardEl.querySelector(hostSel);
    const el = h2 && (btnText == null ? h2 : [...h2.querySelectorAll("button")].find((b) => b.textContent === btnText));
    el?.focus();
  }
  if (pendingFocus && !dlg.open) {
    const el = boardEl.querySelector(`[data-card="${CSS.escape(pendingFocus)}"]`);
    if (el) { el.focus(); pendingFocus = null; return; }
  }
  if (!saved) return;
  const field = boardEl.querySelector(`form[data-key="${CSS.escape(saved.key)}"] :is(input, textarea)`);
  if (field) { field.value = saved.value; field.dispatchEvent(new Event("input")); field.focus(); field.setSelectionRange(saved.start, saved.end); }
}

/* ---------- top bar ---------- */
function renderTop() {
  const sel = $("#board-select");
  sel.hidden = state.boards.length === 0;
  sel.replaceChildren(...state.boards.map((b) => h("option", { value: b.id, text: b.name, selected: b.id === boardId })));

  const n = state.trash?.length || 0;
  $("#trash-btn").textContent = n ? `Trash (${n})` : "Trash";
  $("#trash-btn").setAttribute("aria-pressed", String(ui.showingTrash));

  const meEl = $("#me");
  if (me?.tailscale) {
    const initials = initialsOf(me.name || me.login);
    meEl.replaceChildren(h("span", { class: "initials", "aria-hidden": "true", text: initials }),
      h("span", { class: "who", title: `Signed in through Tailscale as ${me.login}`, text: me.name }));
  } else {
    meEl.replaceChildren(h("span", { class: "local", title: "Open this through tailscale serve to have changes credited to you", text: "Not signed in through Tailscale" }));
  }
}
$("#board-select").addEventListener("change", (e) => { boardId = e.target.value; location.hash = boardId; resetUi(); clearFilter(); render(); });
$("#new-board-btn").addEventListener("click", () => { resetUi(); ui.creatingBoard = true; render(); });
$("#trash-btn").addEventListener("click", () => { resetUi(); ui.showingTrash = true; render(); focusFirst(".trash h1"); });
window.addEventListener("hashchange", () => { const id = location.hash.slice(1); if (state?.boards.some((b) => b.id === id) && id !== boardId) { boardId = id; clearFilter(); render(); } });

function themeLabel() {
  const t = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  $("#theme-btn").textContent = t === "dark" ? "Light theme" : "Dark theme";
}
$("#theme-btn").addEventListener("click", () => {
  const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("kanvas-theme", next); } catch {}
  themeLabel();
});
themeLabel();

let toastTimer;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 6000);
}

/* ---------- board ---------- */
const resetUi = () => (ui = { creatingBoard: false, openMenu: null, addingCardIn: null, addingList: false, renamingList: null, renamingBoard: false, confirmBoardDelete: false, showingTrash: false, armedPurge: null, armedEmpty: false });
const board = () => state.boards.find((b) => b.id === boardId);
const fmtDate = (iso) => new Date(iso + (iso.length === 10 ? "T00:00" : "")).toLocaleDateString(undefined, { month: "short", day: "numeric", year: iso.slice(0, 4) == new Date().getFullYear() ? undefined : "numeric" });
// Today in the viewer's own time zone. toISOString() is UTC, which calls a card overdue hours early or late.
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const initialsOf = (s) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join("");
const person = (login) => (login ? login.split("@")[0] : "someone off Tailscale");

function render() {
  if (!state) return;
  renderTop();
  const b = board();
  if (ui.showingTrash) return renderTrash();
  if (ui.creatingBoard || !b) return renderNewBoard(state.boards.length > 0);
  if (location.hash.slice(1) !== b.id) history.replaceState(null, "", "#" + b.id);
  document.title = `${b.name} · Kanvas`;

  const head = h("div", { class: "board-head" },
    ui.renamingBoard
      ? inlineForm({ key: "rename-board", label: "Board name", value: b.name, submit: "Rename board", onSubmit: async (v) => { await op({ type: "board.rename", name: v }); ui.renamingBoard = false; render(); }, onCancel: () => { ui.renamingBoard = false; render(); } })
      : h("h1", { text: b.name }),
    !ui.renamingBoard && h("div", { class: "tools" },
      h("button", { type: "button", class: "btn ghost", text: "Rename", onclick: () => { ui.renamingBoard = true; render(); focusFirst(".board-head input"); } }),
      h("button", { type: "button", class: "btn danger-text", text: "Delete board", onclick: () => { ui.confirmBoardDelete = true; render(); focusFirst(".delete-board input"); } })),
    ui.confirmBoardDelete && renderDeleteBoard(b));

  if (filter.label && !(b.labels || []).some((l) => l.id === filter.label)) filter.label = "";
  const keep = saveScroll();
  boardEl.replaceChildren(...[head, (countCards(b.lists) > 0 || filterOn()) && renderFilter(b), buildLanes(b)].filter(Boolean));
  restoreScroll(keep);
  paintFilterStatus(b);
}

const buildLanes = (b) => h("div", { class: "lanes", role: "list", "aria-label": "Lists", "data-board": b.id }, b.lists.map((l, i) => renderLane(b, l, i)), renderAddList(b));

/* The board is rebuilt on every change, anyone's. Put each list back where the person had scrolled it. */
function saveScroll() {
  const lanes = boardEl.querySelector(".lanes");
  return lanes && { board: lanes.dataset.board, x: lanes.scrollLeft,
    y: new Map([...lanes.querySelectorAll("[data-list]")].map((n) => [n.dataset.list, n.querySelector(".cards").scrollTop])) };
}
function restoreScroll(keep) {
  const lanes = boardEl.querySelector(".lanes");
  if (!keep || !lanes || keep.board !== lanes.dataset.board) return;
  lanes.scrollLeft = keep.x;
  for (const n of lanes.querySelectorAll("[data-list]")) { const y = keep.y.get(n.dataset.list); if (y) n.querySelector(".cards").scrollTop = y; }
}

/* ---------- filter ---------- */
let filter = { q: "", label: "", person: "", due: "" };
const clearFilter = () => (filter = { q: "", label: "", person: "", due: "" });
const filterOn = () => Boolean(filter.q.trim() || filter.label || filter.person || filter.due);
const dayFromNow = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localDay(d); };

function matches(b, c) {
  if (filter.label && !c.labels?.includes(filter.label)) return false;
  if (filter.person === "@none") { if (c.assignee) return false; }
  else if (filter.person && c.assignee !== filter.person) return false;
  const today = localDay();
  if (filter.due === "overdue" && !(c.due && c.due < today)) return false;
  if (filter.due === "today" && c.due !== today) return false;
  if (filter.due === "week" && !(c.due && c.due >= today && c.due <= dayFromNow(6))) return false;
  if (filter.due === "none" && c.due) return false;
  const words = filter.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [c.title, c.notes, c.assignee, ...(c.checklist || []).map((x) => x.text),
    ...(b.labels || []).filter((l) => c.labels?.includes(l.id)).map((l) => l.name)].filter(Boolean).join("\n").toLowerCase();
  return words.every((w) => hay.includes(w));
}
const shownCards = (b, l) => (filterOn() ? l.cards.filter((c) => matches(b, c)) : l.cards);

function renderFilter(b) {
  const people = [...new Set(b.lists.flatMap((l) => l.cards.map((c) => c.assignee)).filter(Boolean))].sort();
  if (filter.person && filter.person !== "@none" && filter.person !== me?.login && !people.includes(filter.person)) filter.person = "";
  const pick = (key, label, opts) => {
    const id = "flt-" + key;
    return h("div", { class: "field" }, h("label", { for: id, text: label }),
      h("select", { id, onchange: (e) => { filter[key] = e.target.value; render(); focusFirst("#" + id); } },
        opts.map(([v, t]) => h("option", { value: v, text: t, selected: v === filter[key] }))));
  };
  const q = h("input", { id: "flt-q", type: "search", autocomplete: "off", placeholder: "Title, notes, label or person", value: filter.q, "aria-describedby": "flt-status",
    oninput: (e) => { if (e.target.value === filter.q) return; filter.q = e.target.value; paintLanes(); },
    onkeydown: (e) => { if (e.key === "Escape" && q.value) { e.preventDefault(); q.value = ""; filter.q = ""; paintLanes(); } } });
  return h("form", { class: "filter", role: "search", "aria-label": "Filter cards", "data-key": "filter", onsubmit: (e) => e.preventDefault() },
    h("div", { class: "field grow" },
      h("label", { for: "flt-q" }, "Filter cards ", h("span", { class: "key-hint" }, "press ", h("kbd", { text: "/" }))),
      q),
    pick("label", "Label", [["", "Any label"], ...(b.labels || []).map((l) => [l.id, l.name])]),
    pick("person", "Assigned to", [["", "Anyone"], ...(me?.login ? [[me.login, `Me (${person(me.login)})`]] : []),
      ...people.filter((p) => p !== me?.login).map((p) => [p, person(p)]), ["@none", "Nobody"]]),
    pick("due", "Due", [["", "Any time"], ["overdue", "Overdue"], ["today", "Today"], ["week", "In the next 7 days"], ["none", "No due date"]]),
    h("button", { type: "button", class: "btn ghost", id: "flt-clear", text: "Clear filters", hidden: true, onclick: () => { clearFilter(); render(); focusFirst("#flt-q"); } }),
    h("p", { id: "flt-status", class: "filter-status", role: "status" }));
}

function paintFilterStatus(b) {
  const status = $("#flt-status"); if (!status) return;
  const total = countCards(b.lists), shown = b.lists.reduce((n, l) => n + shownCards(b, l).length, 0);
  status.textContent = !filterOn() ? "" : shown === 0 ? `No cards match. All ${plural(total, "card")} on this board are hidden.` : `Showing ${shown} of ${plural(total, "card")}.`;
  $("#flt-clear").hidden = !filterOn();
}

// Typing in the filter redraws only the lists, so the field keeps its focus and caret.
function paintLanes() {
  const b = board(), old = boardEl.querySelector(".lanes");
  if (!b || !old) return;
  const keep = saveScroll();
  old.replaceWith(buildLanes(b));
  restoreScroll(keep);
  paintFilterStatus(b);
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || dlg.open) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  const q = $("#flt-q"); if (!q) return;
  e.preventDefault(); q.focus(); q.select();
});

// A card due yesterday becomes overdue at midnight, not at the next change.
let shownDay = localDay();
setInterval(() => { if (localDay() !== shownDay) { shownDay = localDay(); requestRender(); } }, 60_000);

/* Deleting a board takes typing its name, so a stray click or tap can't do it. */
function renderDeleteBoard(b) {
  const cancel = () => { ui.confirmBoardDelete = false; render(); focusFirst(".board-head .danger-text"); };
  const err = h("p", { class: "field-error", role: "alert", hidden: true });
  const go = h("button", { type: "submit", class: "btn danger-solid", text: "Move to trash", disabled: true });
  const field = h("input", { id: "delete-board-name", autocomplete: "off", spellcheck: "false", "aria-describedby": "delete-board-what",
    oninput: () => { go.disabled = field.value.trim() !== b.name; } });
  const form = h("form", { class: "confirm-bar delete-board", "data-key": "delete-board", "aria-label": "Confirm board delete",
      onkeydown: (e) => { if (e.key === "Escape") { e.preventDefault(); cancel(); } } },
    h("p", { id: "delete-board-what", text: deleteBoardText(b) }),
    h("label", { for: "delete-board-name" }, "Type ", h("strong", { class: "board-name", text: b.name }), " to confirm"),
    field, err,
    h("div", { class: "row-btns" },
      h("button", { type: "button", class: "btn ghost", text: "Keep board", onclick: cancel }), go));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (field.value.trim() !== b.name) { err.textContent = "That doesn't match the board name."; err.hidden = false; field.focus(); return; }
    go.disabled = true;
    try { await op({ type: "board.delete", confirm: field.value.trim() }); ui.confirmBoardDelete = false; boardId = null; setState(state); }
    catch (ex) { err.textContent = ex.message; err.hidden = false; go.disabled = false; }
  });
  return h("div", { class: "delete-row" }, form);
}

function deleteBoardText(b) {
  const n = b.lists.reduce((sum, l) => sum + l.cards.length, 0);
  const what = n === 0 ? "" : n === 1 ? " and its 1 card" : ` and its ${n} cards`;
  return `This moves "${b.name}"${what} to the trash for everyone. You can restore it from the trash until someone deletes it forever.`;
}

/* ---------- trash ---------- */
const KIND = { card: "Card", list: "List", board: "Board" };
const countCards = (lists) => lists.reduce((n, l) => n + l.cards.length, 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Reflect a change right away; the live update that follows says the same thing.
const dropFromTrash = (id) => { state.trash = state.trash.filter((x) => x.id !== id); };

function trashName(t) { return t.kind === "card" ? t.item.title : t.item.name; }
function trashWhere(t) {
  if (t.kind === "card") return `From ${t.boardName} › ${t.listName}`;
  if (t.kind === "list") return `From ${t.boardName}, with ${plural(t.item.cards.length, "card")}`;
  return `With ${plural(t.item.lists.length, "list")} and ${plural(countCards(t.item.lists), "card")}`;
}

function renderTrash() {
  document.title = "Trash · Kanvas";
  const items = state.trash || [];
  const back = board() && h("button", { type: "button", class: "btn ghost", text: `Back to ${board().name}`, onclick: () => { ui.showingTrash = false; render(); focusFirst("#trash-btn"); } });
  const empty = items.length > 0 && (ui.armedEmpty
    ? h("div", { class: "confirm-bar", role: "group", "aria-label": "Confirm empty trash" },
        h("span", { text: `${items.length === 1 ? "Delete the 1 item in the trash" : `Delete all ${items.length} items`} forever? This can't be undone.` }),
        h("button", { type: "button", class: "btn ghost", text: "Keep them", onclick: () => { ui.armedEmpty = false; render(); focusFirst(".trash-head .danger-text"); } }),
        h("button", { type: "button", class: "btn danger-solid", text: "Delete all forever", onclick: async () => {
          try { await op({ type: "trash.empty", count: items.length }); state.trash = []; } catch {}
          ui.armedEmpty = false; render(); focusFirst(".trash h1"); } }))
    : h("button", { type: "button", class: "btn danger-text", text: "Empty trash", onclick: () => { ui.armedEmpty = true; ui.armedPurge = null; render(); focusFirst(".trash-head .confirm-bar .btn"); } }));

  boardEl.replaceChildren(h("div", { class: "trash" },
    h("div", { class: "trash-head" },
      h("h1", { tabindex: "-1", text: "Trash" }),
      h("div", { class: "tools" }, back, empty)),
    h("p", { class: "lede", text: "Deleted cards, lists, and boards wait here. Restore puts them back where they were; Delete forever removes them for everyone." }),
    items.length
      ? h("ul", { class: "trash-list", "aria-label": "Deleted items" }, items.map(renderTrashItem))
      : h("p", { class: "state-msg", text: "The trash is empty." })));
}

function renderTrashItem(t, i) {
  const armed = ui.armedPurge === t.id;
  // After an item leaves, focus the one that took its place, else the one above, else the heading.
  const next = () => [`.trash-list li:nth-child(${i + 1}) .btn`, `.trash-list li:nth-child(${i}) .btn`, ".trash h1"].some((sel) => { const el = document.querySelector(sel); el?.focus(); return el; });
  const actions = armed
    ? h("div", { class: "confirm-bar", role: "group", "aria-label": `Confirm deleting ${trashName(t)} forever` },
        h("span", { text: "Delete forever? This can't be undone." }),
        h("button", { type: "button", class: "btn ghost", text: "Keep", onclick: () => { ui.armedPurge = null; render(); focusFirst(`[data-trash="${t.id}"] .danger-text`); } }),
        h("button", { type: "button", class: "btn danger-solid", text: "Delete forever", onclick: async () => {
          try { await op({ type: "trash.purge", trashId: t.id }); dropFromTrash(t.id); } catch {}
          ui.armedPurge = null; render(); next(); } }))
    : h("div", { class: "row-btns" },
        h("button", { type: "button", class: "btn ghost", text: "Restore", onclick: async () => {
          try {
            const r = await op({ type: "trash.restore", trashId: t.id });
            dropFromTrash(t.id);
            toast(r.movedTo ? `Restored "${trashName(t)}" to "${r.movedTo}", since its old list is gone.` : `Restored "${trashName(t)}".`);
            render(); next();
          } catch {}
        } }),
        h("button", { type: "button", class: "btn danger-text", text: "Delete forever", onclick: () => { ui.armedPurge = t.id; ui.armedEmpty = false; render(); focusFirst(`[data-trash="${t.id}"] .confirm-bar .btn`); } }));
  return h("li", { "data-trash": t.id },
    h("div", { class: "what" },
      h("span", { class: "kind", text: KIND[t.kind] }),
      h("span", { class: "name", text: trashName(t) })),
    h("p", { class: "where", text: `${trashWhere(t)}. Deleted by ${person(t.deletedBy)} on ${fmtDate(t.deletedAt.slice(0, 10))}.` }),
    actions);
}

function renderNewBoard(hasOthers) {
  renderTop();
  document.title = "Kanvas";
  boardEl.replaceChildren(h("div", { class: "panel" },
    h("h1", { text: hasOthers ? "New board" : "No boards yet" }),
    h("p", { text: hasOthers ? "Give it a name. You'll add lists next." : "Boards hold lists of cards. Name your first one to start; everyone on your tailnet who opens this page sees the same boards." }),
    inlineForm({ key: "new-board", label: "Board name", placeholder: "Board name", submit: "Create board",
      onSubmit: async (v) => { const r = await op({ type: "board.create", name: v }); ui.creatingBoard = false; boardId = r.id; location.hash = r.id; render(); },
      onCancel: hasOthers ? () => { ui.creatingBoard = false; render(); } : null })));
  if (!boardEl.contains(document.activeElement)) focusFirst(".panel input");
}

function renderLane(b, l, i) {
  const menuOpen = ui.openMenu === l.id;
  const shown = shownCards(b, l);
  const band = h("div", { class: "lane-band" },
    ui.renamingList === l.id
      ? h("div", { style: "flex:1;padding:6px 0" }, inlineForm({ key: "rename-list:" + l.id, label: "List name", value: l.name, submit: "Rename", onBand: true,
          onSubmit: async (v) => { await op({ type: "list.update", listId: l.id, name: v }); ui.renamingList = null; render(); }, onCancel: () => { ui.renamingList = null; render(); } }))
      : [h("h2", { text: l.name }), filterOn()
          ? h("span", { class: "count", "aria-label": `${shown.length} of ${plural(l.cards.length, "card")} shown`, text: `${shown.length} of ${l.cards.length}` })
          : h("span", { class: "count", "aria-label": plural(l.cards.length, "card"), text: String(l.cards.length) })],
    h("div", { class: "menu-wrap" },
      h("button", { type: "button", class: "icon-btn on-band", "aria-label": `Options for ${l.name}`, "aria-expanded": String(menuOpen), "aria-haspopup": "true",
        onclick: () => { ui.openMenu = menuOpen ? null : l.id; render(); if (!menuOpen) focusFirst(`[data-menu="${l.id}"] button`); } },
        dotsIcon()),
      menuOpen && renderLaneMenu(b, l, i)));

  const cards = h("ul", { class: "cards", "aria-label": `Cards in ${l.name}` },
    shown.length ? shown.map((c) => renderCard(b, l, c)) : h("li", { class: "empty", text: l.cards.length ? "No cards here match the filter." : "No cards here yet." }));
  wireDrop(cards, b, l);

  const add = h("div", { class: "add-card" },
    ui.addingCardIn === l.id
      ? inlineForm({ key: "add-card:" + l.id, label: `New card in ${l.name}`, placeholder: "What needs doing?", submit: "Add card", multiline: true, keepOpen: true,
          extra: (field) => h("button", { type: "button", class: "btn ghost", text: "Add details", onclick: () => openNewCard(l.id, field.value.trim()) }),
          onSubmit: async (v) => { await op({ type: "card.create", listId: l.id, title: v }); if (filterOn() && !matches(b, { title: v })) toast(`Added "${v}". The filter is hiding it.`); },
          onCancel: () => { ui.addingCardIn = null; render(); } })
      : h("button", { type: "button", class: "btn", text: "+ Add a card", onclick: () => { ui.addingCardIn = l.id; render(); focusFirst(".add-card textarea"); } }));

  return h("section", { class: "lane", role: "listitem", style: `--c: var(--${l.color})`, "aria-label": l.name, "data-list": l.id }, band, cards, add);
}

function dotsIcon() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ "aria-hidden": "true", viewBox: "0 0 16 16", width: "18", height: "18" })) svg.setAttribute(k, v);
  for (const x of [3, 8, 13]) {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", x); c.setAttribute("cy", 8); c.setAttribute("r", 1.8); c.setAttribute("fill", "currentColor");
    svg.append(c);
  }
  return svg;
}

function renderLaneMenu(b, l, i) {
  const close = () => { ui.openMenu = null; render(); focusFirst(`[data-list="${l.id}"] .lane-band .icon-btn`); };
  const menu = h("div", { class: "menu", "data-menu": l.id, onkeydown: (e) => { if (e.key === "Escape") close(); } },
    h("button", { type: "button", class: "item", text: "Rename list", onclick: () => { ui.openMenu = null; ui.renamingList = l.id; render(); focusFirst(`[data-list="${l.id}"] input`); } }),
    h("button", { type: "button", class: "item", text: "Move left", disabled: i === 0, onclick: async () => { await op({ type: "list.move", listId: l.id, index: i - 1 }); } }),
    h("button", { type: "button", class: "item", text: "Move right", disabled: i === b.lists.length - 1, onclick: async () => { await op({ type: "list.move", listId: l.id, index: i + 1 }); } }),
    h("span", { class: "label", id: `sw-${l.id}`, text: "Lane color" }),
    h("div", { class: "swatches", role: "group", "aria-labelledby": `sw-${l.id}` },
      COLORS.map((c) => h("button", { type: "button", class: "swatch", style: `--sw: var(--${c})`, "aria-label": c, "aria-pressed": String(c === l.color),
        onclick: () => op({ type: "list.update", listId: l.id, color: c }) }))),
    h("button", { type: "button", class: "item danger", text: l.cards.length ? `Move list and ${l.cards.length} card${l.cards.length === 1 ? "" : "s"} to trash` : "Move list to trash",
      onclick: async () => {
        if (l.cards.length && !menu.dataset.armed) { menu.dataset.armed = "1"; menu.querySelector(".danger").textContent = "Click again to move it for everyone"; return; }
        await op({ type: "list.delete", listId: l.id }); ui.openMenu = null;
        toast(`Moved "${l.name}" to the trash.`);
      } }));
  return menu;
}
document.addEventListener("click", (e) => { if (ui.openMenu && !e.target.closest(".menu-wrap")) { ui.openMenu = null; render(); } });

function renderCard(b, l, c) {
  const today = localDay();
  const overdue = c.due && c.due < today;
  const labels = (b.labels || []).filter((x) => c.labels?.includes(x.id));
  const items = c.checklist || [];
  const done = items.filter((x) => x.done).length;
  const info = [];
  if (c.priority) info.push(h("span", { class: "prio p-" + c.priority, text: PRIORITY_TEXT[c.priority] }));
  if (c.due || c.start) {
    const range = c.start && c.due ? `${fmtDate(c.start)} – ${fmtDate(c.due)}` : c.due ? "Due " + fmtDate(c.due) : "Starts " + fmtDate(c.start);
    info.push(h("span", { class: "due" + (overdue ? " overdue" : ""), text: (overdue ? "Overdue · " : "") + range }));
  }
  if (items.length) info.push(h("span", { class: "checks" + (done === items.length ? " complete" : ""), text: done === items.length ? `All ${items.length} done` : `${done}/${items.length} done` }));
  if (c.notes) info.push(h("span", { text: "Has notes" }));
  const who = c.assignee && h("span", { class: "assignee" },
    h("span", { class: "initials", "aria-hidden": "true", text: initialsOf(person(c.assignee)) }), h("span", { text: person(c.assignee) }));
  const btn = h("button", { type: "button", class: "card" + (c.cover ? " has-cover" : ""), style: c.cover ? `--cv: var(--${c.cover})` : null, draggable: "true", "data-card": c.id, onclick: () => openCard(c.id) },
    c.cover ? h("span", { class: "cover", "aria-hidden": "true" }) : null,
    labels.length ? h("span", { class: "labels" }, labels.map((lb) => h("span", { class: "lchip", style: `--lc: var(--${lb.color})`, text: lb.name }))) : null,
    h("span", { class: "title", text: c.title }),
    info.length ? h("span", { class: "info" }, info) : null,
    who || null);
  btn.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-card", c.id); e.dataTransfer.effectAllowed = "move"; btn.classList.add("dragging"); });
  btn.addEventListener("dragend", () => { btn.classList.remove("dragging"); clearDrop(); });
  return h("li", {}, btn);
}

/* Drag and drop (mouse). Keyboard and touch users move cards from the card dialog. */
let dropBar = h("li", { class: "drop-bar", "aria-hidden": "true" });
function clearDrop() { dropBar.remove(); document.querySelectorAll(".drop-target").forEach((n) => n.classList.remove("drop-target")); }
function dropIndex(ul, y) {
  const cards = [...ul.querySelectorAll(".card:not(.dragging)")];
  const i = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
  return i === -1 ? cards.length : i;
}
function wireDrop(ul, b, l) {
  ul.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("text/x-card")) return;
    e.preventDefault();
    document.querySelectorAll(".drop-target").forEach((n) => n.classList.remove("drop-target"));
    ul.closest(".lane").classList.add("drop-target");
    const items = [...ul.querySelectorAll(".card:not(.dragging)")].map((c) => c.parentElement);
    const i = dropIndex(ul, e.clientY);
    ul.querySelector(".empty")?.remove();
    items[i] ? ul.insertBefore(dropBar, items[i]) : ul.append(dropBar);
  });
  ul.addEventListener("dragleave", (e) => { if (!ul.contains(e.relatedTarget)) clearDrop(); });
  ul.addEventListener("drop", async (e) => {
    e.preventDefault();
    const id = e.dataTransfer.getData("text/x-card");
    const i = dropIndex(ul, e.clientY);
    clearDrop();
    // dropIndex counts the cards on screen without the dragged one. With a filter on, some cards are
    // hidden, so place the card next to the visible neighbour it was dropped beside.
    const rest = l.cards.filter((c) => c.id !== id), seen = filterOn() ? rest.filter((c) => matches(b, c)) : rest;
    const index = i < seen.length ? rest.indexOf(seen[i]) : seen.length ? rest.indexOf(seen.at(-1)) + 1 : rest.length;
    await op({ type: "card.move", cardId: id, toListId: l.id, index }).catch(() => render());
  });
}

/* ---------- inline form ---------- */
function inlineForm({ key, label, value = "", placeholder, submit, onSubmit, onCancel, multiline, keepOpen, onBand, extra }) {
  const id = "f" + Math.random().toString(36).slice(2, 8);
  const field = multiline
    ? h("textarea", { id, rows: "2", placeholder, maxlength: "200", required: true })
    : h("input", { id, value, placeholder, maxlength: "80", required: true, autocomplete: "off" });
  if (!multiline) field.value = value;
  const err = h("p", { class: "field-error", role: "alert", hidden: true });
  const form = h("form", { class: "inline-form", "data-key": key, onkeydown: (e) => {
      if (e.key === "Escape" && onCancel) { e.preventDefault(); onCancel(); }
      if (e.key === "Enter" && multiline && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    } },
    h("label", { for: id, class: onBand ? "sr-only" : multiline ? "sr-only" : null, text: label }),
    field, err,
    h("div", { class: "row-btns" },
      h("button", { type: "submit", class: "btn solid", text: submit }),
      extra?.(field),
      onCancel && h("button", { type: "button", class: "btn ghost" + (onBand ? " on-band" : ""), style: onBand ? "color:var(--on-band);border-color:var(--on-band)" : null, text: "Cancel", onclick: onCancel })));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = field.value.trim();
    if (!v) { err.textContent = `${label} can't be empty.`; err.hidden = false; field.focus(); return; }
    const btn = form.querySelector("[type=submit]"); btn.disabled = true;
    try {
      await onSubmit(v);
      if (keepOpen) {
        // A live update may have rebuilt this form while saving; clear whichever copy is on screen now.
        const current = (key && document.querySelector(`form[data-key="${CSS.escape(key)}"] :is(input, textarea)`)) || field;
        current.value = ""; err.hidden = true; current.focus();
      }
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    finally { btn.disabled = false; }
  });
  return form;
}
const focusFirst = (sel) => document.querySelector(sel)?.focus();

/* ---------- add list ---------- */
function renderAddList(b) {
  return h("div", { class: "add-list" },
    ui.addingList
      ? inlineForm({ key: "add-list", label: "List name", placeholder: b.lists.length ? "List name" : "e.g. To do", submit: "Add list", keepOpen: true,
          onSubmit: async (v) => { await op({ type: "list.create", name: v }); }, onCancel: () => { ui.addingList = false; render(); } })
      : h("button", { type: "button", class: "btn ghost", text: b.lists.length ? "+ Add another list" : "+ Add your first list", onclick: () => { ui.addingList = true; render(); focusFirst(".add-list input"); } }));
}

/* ---------- card dialog (edit an existing card, or add a new one with details) ---------- */
const dlg = $("#card-dialog");
let dlgCtx = null;     // { id } for an existing card, { newIn: listId } for a new one
let base = null;       // the card as the server last had it; only fields that differ from this are saved
let draft = null;      // labels, checklist and cover live here until Save
let labelManage = false;
let pendingFocus = null;
const PRIORITY_TEXT = { low: "Low priority", medium: "Medium priority", high: "High priority", urgent: "Urgent" };
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

function findCard(id) {
  const b = board(); if (!b) return null;
  for (const l of b.lists) { const i = l.cards.findIndex((c) => c.id === id); if (i !== -1) return { b, l, i, c: l.cards[i] }; }
  return null;
}
function dlgInfo() {
  if (!dlgCtx) return null;
  if (dlgCtx.id) return findCard(dlgCtx.id);
  const b = board(); const l = b?.lists.find((x) => x.id === dlgCtx.newIn);
  return l ? { b, l, i: null, c: null } : null;
}

const FIELDS = { title: "#dlg-title", notes: "#dlg-notes", start: "#dlg-start", due: "#dlg-due", priority: "#dlg-priority", assignee: "#dlg-assignee" };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const snapshot = (c) => ({ title: c.title ?? "", notes: c.notes || "", start: c.start || null, due: c.due || null, priority: c.priority || null,
  assignee: c.assignee || null, labels: [...(c.labels || [])].sort(), cover: c.cover || null,
  checklist: (c.checklist || []).map(({ id, text, done }) => ({ id, text, done })) });
function readDialog() {
  const v = (k) => $(FIELDS[k]).value;
  return { title: v("title").trim(), notes: v("notes"), start: v("start") || null, due: v("due") || null, priority: v("priority") || null,
    assignee: v("assignee").trim() || null, labels: [...draft.labels].sort(), cover: draft.cover,
    checklist: draft.checklist.map(({ id, text, done }) => ({ id, text, done })) };
}

const openCard = (id) => openDialog({ id });
const openNewCard = (listId, title) => openDialog({ newIn: listId }, title);

function openDialog(ctx, title = "") {
  dlgCtx = ctx;
  const f = dlgInfo(); if (!f) return;
  const c = f.c || {};
  $("#dlg-title").value = c.title ?? title;
  $("#dlg-notes").value = c.notes || "";
  $("#dlg-start").value = c.start || "";
  $("#dlg-due").value = c.due || "";
  $("#dlg-priority").value = c.priority || "";
  $("#dlg-assignee").value = c.assignee || "";
  $("#dlg-check-new").value = "";
  $("#dlg-error").hidden = true;
  notesEditing = !c.notes; notesShown = null; paintNotes();
  draft = { labels: new Set(c.labels || []), checklist: (c.checklist || []).map((x) => ({ ...x })), cover: c.cover || null, newLabel: null };
  base = snapshot({ ...c, title: c.title ?? title });
  labelManage = false;
  $("#dlg-list").replaceChildren(...f.b.lists.map((l) => h("option", { value: l.id, text: l.name, selected: l.id === f.l.id })));
  fillPositions(f.l.id, f.i);
  renderLabels(); renderNewLabel(); renderChecklist(); renderCover(); renderPeople(); paintDialog(f);
  $("#dlg-save").textContent = f.c ? "Save card" : "Add card";
  f.c ? resetDelete() : $("#dlg-delete-zone").replaceChildren();
  dlg.showModal();
  const t = $("#dlg-title"); t.focus(); t.setSelectionRange(t.value.length, t.value.length);
}

/* Someone else changed the board while the dialog is open: refresh what comes from the board, keep the draft. */
function refreshDialog() {
  if (!dlg.open) return;
  const f = dlgInfo();
  if (!f) { showDlgError(dlgCtx.id ? "Someone else deleted this card, so it can't be saved. Close to go back." : "Someone else deleted this list, so the card can't be added here."); return; }
  if (f.c) followCard(f.c);
  renderLabels(); renderPeople(); paintDialog(f); paintNotes();
}

/* Notes are Markdown. A card that has notes opens with them rendered, links and all; "Edit notes" swaps in the text box. */
let notesEditing = true, notesShown = null;
function paintNotes() {
  const box = $("#dlg-notes"), view = $("#dlg-notes-view");
  box.hidden = !notesEditing; $("#dlg-notes-hint").hidden = !notesEditing; view.hidden = notesEditing;
  $("#dlg-notes-toggle").textContent = notesEditing ? "Preview" : "Edit notes";
  $("#dlg-notes-pics").textContent = images?.files ? " Pictures from the files folder: ![description](/files/name.png)."
    : images?.hosts.length ? ` Pictures from ${images.hosts.map((x) => x.split("://")[1]).join(", ")}: ![description](https://…).` : "";
  if (notesEditing || notesShown === box.value) return; // unchanged: leave it, someone may be tabbing through its links
  notesShown = box.value;
  view.replaceChildren(box.value.trim() ? renderMarkdown(box.value, images) : h("p", { class: "hint", text: "No notes yet." }));
}
$("#dlg-notes-toggle").addEventListener("click", () => { notesEditing = !notesEditing; paintNotes(); if (notesEditing) $("#dlg-notes").focus(); });

/* Someone else edited this card while it's open. Fields this person hasn't touched take the new value;
   fields they have changed keep their version, and only those are sent on Save. */
function followCard(c) {
  const next = snapshot(c), mine = readDialog();
  if (same(next, base)) return;
  for (const k of Object.keys(FIELDS)) if (same(mine[k], base[k]) && !same(next[k], base[k])) $(FIELDS[k]).value = next[k] ?? "";
  if (same(mine.labels, base.labels)) draft.labels = new Set(next.labels);
  if (same(mine.cover, base.cover) && draft.cover !== next.cover) { draft.cover = next.cover; renderCover(); }
  if (same(mine.checklist, base.checklist) && !same(next.checklist, base.checklist)) { draft.checklist = next.checklist.map((x) => ({ ...x })); renderChecklist(); }
  base = next;
}

function paintDialog(f) {
  const target = f.b.lists.find((l) => l.id === $("#dlg-list").value) || f.l;
  dlg.style.setProperty("--c", `var(--${target.color})`);
  $("#dlg-where").textContent = !f.c ? `New card in ${target.name}` : target.id === f.l.id ? `In ${f.l.name}` : `Moving to ${target.name}`;
  const bits = [];
  if (f.c?.createdAt) bits.push(`Added by ${person(f.c.createdBy)} on ${fmtDate(f.c.createdAt.slice(0, 10))}`);
  if (f.c?.updatedAt && f.c.updatedAt !== f.c.createdAt) bits.push(`edited by ${person(f.c.updatedBy)} on ${fmtDate(f.c.updatedAt.slice(0, 10))}`);
  if (f.c?.movedAt) bits.push(`moved to ${f.c.movedTo} by ${person(f.c.movedBy)}`);
  $("#dlg-meta").textContent = bits.join(", ") + (bits.length ? "." : "");
  $("#dlg-meta").hidden = !bits.length;
}

function fillPositions(listId, current) {
  const f = dlgInfo();
  const l = f.b.lists.find((x) => x.id === listId);
  const n = f.c && l.id === f.l.id ? l.cards.length : l.cards.length + 1;
  const sel = current ?? n - 1;
  $("#dlg-pos").replaceChildren(...Array.from({ length: n }, (_, i) =>
    h("option", { value: String(i), text: n === 1 ? "1 (only card)" : i === 0 ? "1 (top)" : i === n - 1 ? `${i + 1} (bottom)` : String(i + 1), selected: i === sel })));
}
$("#dlg-list").addEventListener("change", (e) => { const f = dlgInfo(); if (!f) return; fillPositions(e.target.value, f.c && e.target.value === f.l.id ? f.i : null); paintDialog(f); });

/* Labels belong to the board; a card picks any of them. */
function renderLabels() {
  const labels = board()?.labels || [];
  for (const id of draft.labels) if (!labels.some((l) => l.id === id)) draft.labels.delete(id);
  if (!labels.length) labelManage = false;
  const manageBtn = $("#dlg-label-manage");
  manageBtn.hidden = !labels.length;
  manageBtn.textContent = labelManage ? "Done editing" : "Edit labels";
  manageBtn.setAttribute("aria-pressed", String(labelManage));

  const chips = labels.map((lb) => labelManage
    ? h("span", { class: "chip-row" },
        h("span", { class: "lchip", style: `--lc: var(--${lb.color})`, text: lb.name }),
        h("button", { type: "button", class: "btn danger-text small", "aria-label": `Delete label ${lb.name} from the board`, text: "Delete",
          onclick: async (e) => {
            const b = e.currentTarget;
            const used = board().lists.reduce((n, l) => n + l.cards.filter((c) => c.labels?.includes(lb.id)).length, 0);
            if (used && !b.dataset.armed) {
              const n = `${used} card${used === 1 ? "" : "s"}`;
              b.dataset.armed = "1"; b.textContent = `Delete from ${n} too?`;
              b.setAttribute("aria-label", `Confirm: delete ${lb.name} from the board and from ${n}`);
              return;
            }
            draft.labels.delete(lb.id);
            await op({ type: "label.delete", labelId: lb.id }).catch(() => {});
          } }))
    : h("button", { type: "button", class: "lchip toggle", style: `--lc: var(--${lb.color})`, "aria-pressed": String(draft.labels.has(lb.id)),
        onclick: (e) => { draft.labels.has(lb.id) ? draft.labels.delete(lb.id) : draft.labels.add(lb.id); e.currentTarget.setAttribute("aria-pressed", String(draft.labels.has(lb.id))); } },
        h("span", { class: "tick", "aria-hidden": "true", text: "✓" }), lb.name));
  if (!labels.length && !draft.newLabel) chips.push(h("span", { class: "hint", text: "No labels on this board yet." }));
  $("#dlg-labels").replaceChildren(...chips);
}
$("#dlg-label-manage").addEventListener("click", () => { labelManage = !labelManage; renderLabels(); $("#dlg-label-manage").focus(); });

function renderNewLabel() {
  const box = $("#dlg-label-new");
  if (!draft.newLabel) {
    box.replaceChildren(h("button", { type: "button", class: "btn link", text: "+ New label", onclick: () => {
      const used = new Set((board().labels || []).map((l) => l.color));
      draft.newLabel = { name: "", color: COLORS.find((c) => !used.has(c)) || COLORS[0] };
      renderNewLabel(); renderLabels(); $("#dlg-label-name").focus();
    } }));
    return;
  }
  let busy = false;
  const add = async () => {
    if (busy) return;
    const input = $("#dlg-label-name"), btn = $("#dlg-label-new .btn.solid");
    const name = input.value.trim();
    if (!name) { showDlgError("Give the label a name."); input.focus(); return; }
    busy = true; btn.disabled = true;
    try {
      const r = await op({ type: "label.create", name, color: draft.newLabel.color });
      draft.labels.add(r.id); draft.newLabel = null; $("#dlg-error").hidden = true;
      renderNewLabel(); renderLabels();
      $("#dlg-label-new .btn").focus();
    } catch (ex) { showDlgError(ex.message); btn.disabled = false; input.focus(); }
    finally { busy = false; }
  };
  const cancel = () => { draft.newLabel = null; renderNewLabel(); renderLabels(); $("#dlg-label-new .btn").focus(); };
  box.replaceChildren(h("div", { class: "new-label", onkeydown: (e) => {
      if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); add(); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
    } },
    h("label", { for: "dlg-label-name", text: "Label name" }),
    h("input", { id: "dlg-label-name", maxlength: "30", autocomplete: "off", placeholder: "e.g. Bug, Design, Waiting", value: draft.newLabel.name,
      oninput: (e) => (draft.newLabel.name = e.target.value) }),
    h("span", { class: "sect-title", id: "dlg-label-color-h", text: "Color" }),
    h("div", { class: "swatches", role: "group", "aria-labelledby": "dlg-label-color-h" },
      COLORS.map((c) => h("button", { type: "button", class: "swatch", style: `--sw: var(--${c})`, "aria-label": c, "aria-pressed": String(c === draft.newLabel.color),
        onclick: (e) => { draft.newLabel.color = c; e.currentTarget.parentElement.querySelectorAll(".swatch").forEach((s) => s.setAttribute("aria-pressed", String(s === e.currentTarget))); } }))),
    h("div", { class: "row-btns" },
      h("button", { type: "button", class: "btn solid", text: "Create label", onclick: add }),
      h("button", { type: "button", class: "btn ghost", text: "Cancel", onclick: cancel }))));
}

/* Checklist: edited in the draft, saved with the card. */
function renderChecklist() {
  const items = draft.checklist;
  const done = items.filter((x) => x.done).length;
  $("#dlg-check-progress").textContent = items.length ? `${done} of ${items.length} done` : "";
  const bar = $("#dlg-check-bar");
  bar.hidden = !items.length;
  bar.firstElementChild.style.width = items.length ? `${(done / items.length) * 100}%` : "0";
  $("#dlg-checklist").replaceChildren(...items.map((it, i) => {
    const id = "chk-" + it.id;
    return h("li", { class: it.done ? "done" : null },
      h("input", { type: "checkbox", id, checked: it.done, onchange: (e) => { it.done = e.target.checked; renderChecklist(); document.getElementById(id)?.focus(); } }),
      h("label", { for: id, text: it.text }),
      h("button", { type: "button", class: "icon-btn", "aria-label": `Remove "${it.text}"`, onclick: () => {
        items.splice(i, 1); renderChecklist();
        (document.querySelector(`#dlg-checklist li:nth-child(${Math.min(i + 1, items.length)}) .icon-btn`) || $("#dlg-check-new")).focus();
      } }, crossIcon()));
  }));
}
function addCheckItem() {
  const input = $("#dlg-check-new");
  const t = input.value.trim();
  if (!t) return;
  if (draft.checklist.length >= 60) { showDlgError("A checklist can have up to 60 items."); return; }
  draft.checklist.push({ id: newId(), text: t, done: false });
  input.value = ""; renderChecklist();
}
$("#dlg-check-add").addEventListener("click", () => { addCheckItem(); $("#dlg-check-new").focus(); });
$("#dlg-check-new").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addCheckItem(); } });

function crossIcon() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ "aria-hidden": "true", viewBox: "0 0 16 16", width: "14", height: "14" })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", "M3 3l10 10M13 3L3 13"); p.setAttribute("stroke", "currentColor"); p.setAttribute("stroke-width", "2"); p.setAttribute("fill", "none");
  svg.append(p);
  return svg;
}

function renderCover() {
  const pick = (c) => () => { draft.cover = c; renderCover(); $(`#dlg-cover [data-cover="${c || "none"}"]`).focus(); };
  $("#dlg-cover").replaceChildren(
    h("button", { type: "button", class: "swatch none", "data-cover": "none", "aria-label": "No cover", "aria-pressed": String(!draft.cover), onclick: pick(null) }, crossIcon()),
    ...COLORS.map((c) => h("button", { type: "button", class: "swatch", "data-cover": c, style: `--sw: var(--${c})`, "aria-label": c, "aria-pressed": String(draft.cover === c), onclick: pick(c) })));
}

/* Suggest people who already work on this board, plus whoever is signed in. */
function renderPeople() {
  const seen = new Set();
  if (me?.login) seen.add(me.login);
  for (const l of board()?.lists || []) for (const c of l.cards) for (const p of [c.createdBy, c.updatedBy, c.movedBy, c.assignee]) if (p) seen.add(p);
  $("#dlg-people").replaceChildren(...[...seen].sort().map((p) => h("option", { value: p })));
}

$("#card-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = dlgInfo();
  if (!f) { dlg.close(); toast(dlgCtx?.id ? "Someone else deleted that card." : "Someone else deleted that list."); return; }
  const title = $("#dlg-title").value.trim();
  if (!title) { showDlgError("The card needs a title."); $("#dlg-title").focus(); return; }
  const start = $("#dlg-start").value || null, due = $("#dlg-due").value || null;
  if (start && due && start > due) { showDlgError("The start date is after the due date."); $("#dlg-start").focus(); return; }
  addCheckItem(); // an item typed but not yet added still counts
  const details = readDialog();
  const toList = $("#dlg-list").value, index = Number($("#dlg-pos").value);
  const save = $("#dlg-save"); save.disabled = true;
  try {
    if (!f.c) {
      const r = await op({ type: "card.create", listId: toList, index, ...details });
      pendingFocus = r.id;
      if (filterOn() && !matches(f.b, details)) toast(`Added "${details.title}". The filter is hiding it.`);
      const quick = document.querySelector(`form[data-key="add-card:${CSS.escape(f.l.id)}"] textarea`);
      if (quick) quick.value = "";
    } else {
      // Send only what this person changed, so someone else's edit to another field isn't undone.
      const changed = Object.fromEntries(Object.entries(details).filter(([k, v]) => !same(v, base[k])));
      if (Object.keys(changed).length) await op({ type: "card.update", cardId: f.c.id, ...changed });
      if (toList !== f.l.id || index !== f.i) await op({ type: "card.move", cardId: f.c.id, toListId: toList, index });
      pendingFocus = f.c.id;
    }
    dlg.close();
  } catch (ex) { showDlgError(ex.message); }
  finally { save.disabled = false; }
});
function showDlgError(msg) { const e = $("#dlg-error"); e.textContent = msg; e.hidden = false; }
$("#dlg-close").addEventListener("click", () => dlg.close());
$("#dlg-cancel").addEventListener("click", () => dlg.close());
dlg.addEventListener("close", () => {
  const ctx = dlgCtx; dlgCtx = null;
  const target = pendingFocus || ctx?.id;
  const el = target && document.querySelector(`[data-card="${CSS.escape(target)}"]`);
  if (el) { el.focus(); pendingFocus = null; return; }
  // A card just added may not be drawn yet; requestRender() focuses it when it arrives.
  if (!pendingFocus && ctx?.newIn) document.querySelector(`[data-list="${CSS.escape(ctx.newIn)}"] .add-card :is(textarea, .btn)`)?.focus();
});
dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });

function resetDelete() {
  $("#dlg-delete-zone").replaceChildren(h("button", { type: "button", class: "btn danger-text", id: "dlg-delete", text: "Move to trash", onclick: armDelete }));
}
function armDelete() {
  $("#dlg-delete-zone").replaceChildren(h("span", { class: "confirm-bar" },
    h("span", { text: "Move this card to the trash?" }),
    h("button", { type: "button", class: "btn ghost", text: "Keep", onclick: () => { resetDelete(); $("#dlg-delete").focus(); } }),
    h("button", { type: "button", class: "btn danger-solid", text: "Move to trash", onclick: async () => { await op({ type: "card.delete", cardId: dlgCtx.id }).catch(() => {}); dlg.close(); } })));
  $("#dlg-delete-zone .danger-solid").focus();
}

loadInitial();
