// A small Markdown renderer for card notes. It builds DOM nodes and sets text with textContent,
// so nothing in a note is ever parsed as HTML.
//
// Blocks: # headings (three levels), paragraphs, - or * lists, 1. lists, > quotes, ``` code blocks.
// Inline: **bold**, *italic* or _italic_, ~~struck~~, `code`, [text](url), bare https:// links.
// A single line break stays a line break, so plain-text notes look the way they were typed.
// Images: ![description](address) shows a picture only from where the server allows, which is the
// read-only /files/ folder and any hosts its owner listed. Any other image stays a link, so opening
// a card contacts no server the owner didn't choose.

const el = (tag, ...kids) => { const n = document.createElement(tag); n.append(...kids); return n; };

// Links may only go to the web or to email. Anything else (javascript:, data:, file:) stays plain text.
function safeUrl(raw) {
  try {
    const u = new URL(raw);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.href : null;
  } catch { return null; }
}

function link(url, ...kids) {
  const a = el("a", ...kids);
  a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
  return a;
}

let allow = { files: false, hosts: [] }; // set for the length of one renderMarkdown call
const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;

// Turns %20 and the like back into the characters they stand for; a name with a stray % stays as typed.
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// The address of a picture in the files folder. The name may be typed as it looks on disk ("pic (1).png") or encoded.
function fileSrc(raw) {
  if (!allow.files || !raw.startsWith("/files/")) return null;
  const parts = decoded(raw.slice("/files/".length).trim()).replaceAll("\\", "/").split("/");
  if (!IMAGE_NAME.test(parts.at(-1)) || parts.some((part) => !part || part.startsWith("."))) return null;
  try { return "/files/" + parts.map(encodeURIComponent).join("/"); } catch { return null; }
}

// The address to load a picture from, or null if this one may not be shown inline.
function imageSrc(raw) {
  if (raw.startsWith("/")) return fileSrc(raw);
  let u;
  try { u = new URL(raw); } catch { return null; }
  const ok = allow.hosts.some((entry) => {
    const [scheme, host] = entry.split("://");
    return u.protocol === scheme + ":" && (host.startsWith("*.") ? u.host.endsWith(host.slice(1)) : u.host === host);
  });
  return ok ? u.href : null;
}

function image(src, alt) {
  const img = el("img");
  // The picture is the only thing in its link, so without a description the file name has to name it.
  const name = alt.trim() || decoded(src.split("/").at(-1)) || src;
  img.alt = name; img.loading = "lazy"; img.src = src;
  const a = link(new URL(src, location.href).href, img);
  a.className = "pic";
  // A picture that was moved or deleted leaves its description and address, not a broken icon.
  img.addEventListener("error", () => { a.className = ""; a.replaceChildren(`Picture not found: ${name}`); });
  return a;
}

const INLINE = new RegExp([
  "`([^`\\n]+)`",                                            // 1 code
  // 2,3 image: a /files/ address may hold spaces and matched brackets, any other address ends at the first of either
  "!\\[([^\\]\\n]*)\\]\\((\\/files\\/(?:[^()\\n]|\\([^()\\n]*\\))+|[^)\\s]+)\\)",
  "\\[([^\\]\\n]+)\\]\\(([^)\\s]+)\\)",                      // 4,5 link
  "\\*\\*(?!\\s)(.+?)(?<!\\s)\\*\\*",                        // 6 bold
  "~~(?!\\s)(.+?)(?<!\\s)~~",                                // 7 struck
  "(?<![\\w*])\\*(?![\\s*])(.+?)(?<![\\s*])\\*(?![\\w*])",   // 8 italic with *
  "(?<!\\w)_(?!\\s)(.+?)(?<!\\s)_(?!\\w)",                   // 9 italic with _
  "(https?:\\/\\/[^\\s<>]*[^\\s<>.,;:!?)\\]'\"])",           // 10 bare link
].join("|"));

function inline(text, into) {
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { into.append(rest); break; }
    if (m.index) into.append(rest.slice(0, m.index));
    rest = rest.slice(m.index + m[0].length);
    if (m[1] != null) into.append(el("code", m[1]));
    else if (m[2] != null) {
      const src = imageSrc(m[3]), url = safeUrl(m[3]);
      src ? into.append(image(src, m[2])) : url ? into.append(link(url, `Image: ${m[2] || m[3]}`)) : into.append(m[0]);
    } else if (m[4] != null) {
      const url = safeUrl(m[5]);
      url ? into.append(inline(m[4], link(url))) : into.append(m[0]);
    } else if (m[6] != null) into.append(inline(m[6], el("strong")));
    else if (m[7] != null) into.append(inline(m[7], el("s")));
    else if (m[8] != null || m[9] != null) into.append(inline(m[8] ?? m[9], el("em")));
    else { const url = safeUrl(m[10]); url ? into.append(link(url, m[10])) : into.append(m[0]); }
  }
  return into;
}

const HEADING = /^(#{1,3})\s+(.+?)\s*#*$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const FENCE = /^```/;
const startsBlock = (line) => HEADING.test(line) || BULLET.test(line) || NUMBER.test(line) || QUOTE.test(line) || FENCE.test(line);

// The card title is the heading above the notes, so note headings start one level down.
const HEADING_TAG = ["h3", "h4", "h5"];

function blocks(lines, into) {
  let i = 0;
  const take = (re) => { const out = []; for (let m; i < lines.length && (m = re.exec(lines[i])); i++) out.push(m[1]); return out; };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (FENCE.test(line)) {
      const code = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      i++;
      into.append(el("pre", el("code", code.join("\n"))));
    } else if (HEADING.test(line)) {
      const m = HEADING.exec(line); i++;
      into.append(inline(m[2], el(HEADING_TAG[m[1].length - 1])));
    } else if (BULLET.test(line)) into.append(el("ul", ...take(BULLET).map((t) => inline(t, el("li")))));
    else if (NUMBER.test(line)) into.append(el("ol", ...take(NUMBER).map((t) => inline(t, el("li")))));
    else if (QUOTE.test(line)) into.append(blocks(take(QUOTE), el("blockquote")));
    else {
      const p = el("p");
      for (let first = true; i < lines.length && lines[i].trim() && (first || !startsBlock(lines[i])); i++, first = false) {
        if (!first) p.append(el("br"));
        inline(lines[i], p);
      }
      into.append(p);
    }
  }
  return into;
}

export function renderMarkdown(source, images) {
  allow = { files: Boolean(images?.files), hosts: images?.hosts || [] };
  return blocks(String(source ?? "").replace(/\r\n?/g, "\n").split("\n"), document.createDocumentFragment());
}
