/* Mindview MCP server.
   One file, no dependencies. Run by an AI app as:  <Mindview.exe> <this file>   with ELECTRON_RUN_AS_NODE=1
   It speaks MCP over stdin/stdout. When Mindview is open it hands each call to the app (so the canvas stays in step);
   otherwise it works on the project files directly, and has Mindview draw a screenshot without opening (drawClosed).
   It keeps itself equal to the installed app (syncWithApp), so an update counts even before Mindview is opened again. The app also loads this file for the tools themselves. */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const VERSION = '1.5.0';
const COLORS = ['none', 'amber', 'red', 'pink', 'violet', 'blue', 'teal', 'green'];
const SIZES = ['sm', 'md', 'lg'];
const LAYOUTS = ['row', 'column', 'grid', 'auto'];

/* ---------------- the tools ---------------- */

const note = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Existing note to change. Leave out to add a new note.' },
    ref: { type: 'string', description: 'A temporary name for a new note, so later notes in the same call can use it as their parent.' },
    parent: { type: 'string', description: 'Parent note: an id, or the ref of a note earlier in this call. Empty string makes it a top-level note.' },
    title: { type: 'string', description: 'Short text shown on the canvas. Style words with <b>bold</b>, <i>italic</i>, <hand>handwritten</hand>, <red>, <green> or <blue> (saved with the Text styles mod, which this switches on for the project; \\<b> writes the tag itself).' },
    description: { type: 'string', description: 'Longer text, shown only when the note is selected. Takes the same style tags as the title: <red>, <green>, <blue>, <b>, <i>, <hand>. A line starting with "- " is a bullet (indent for a list inside a list). If read_project says Markdown is on, headings (#), numbered lists, **bold**, *italic*, ~~strike~~, `code`, quotes, links and tables are drawn too.' },
    color: { type: 'string', enum: COLORS },
    size: { type: 'string', enum: SIZES },
    url: { type: 'string', description: 'Link followed when the note is clicked: a web address, or a mindview:// link to a note or section (clicking brings it into view). Empty string removes it.' },
    x: { type: 'number', description: 'Place by hand. Top-level note: its left edge on the canvas. Note under another note: how far its left edge is from its parent\'s left edge (it then keeps that place beside its parent). Notes are about 220 wide and 60 to 90 tall; leave about 40 between them. To put several in a row or a grid, arrange_notes is easier.' },
    y: { type: 'number', description: 'Same for the top edge (y grows downwards).' },
    width: { type: 'number', description: 'Width of the note at 100% zoom, for a wide picture or table (a timeline reads well at 900). 0 goes back to the normal width.' },
    images: { type: 'array', description: 'Pictures to add to the note. Give each as exactly one of svg, path or base64. For something you draw, such as a timeline or a chart, svg is simplest; give the note a `width` so it can be read.', items: { type: 'object', properties: {
      svg: { type: 'string', description: 'The complete SVG source, with a viewBox. Use a solid background: the app has dark and light themes.' },
      path: { type: 'string', description: 'Full path of a picture on the computer Mindview runs on.' },
      base64: { type: 'string', description: 'The picture file, base64-encoded (png, jpg, gif, webp, bmp, avif or svg).' },
      in: { type: 'string', enum: ['note', 'description'], description: 'Show it in the note on the canvas (default), or only with the description.' } } } },
    remove_images: { type: 'array', items: { type: 'string' }, description: 'Pictures to take off the note, by the names read_project gives, or ["all"]. Done before `images` are added.' },
    table: { type: 'object', description: 'The table shown in the note; replaces the one there. No rows removes it. Cells take the same style tags as the title (<red>, <green>, <blue>, <b>, <i>, <hand>). With Markdown on, cells may use **bold**, *italic*, ~~strike~~, `code` and links, and columns of numbers are aligned right.', properties: { rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } }, header: { type: 'boolean', description: 'The first row is a header (default true).' } }, required: ['rows'] },
    cells: { type: 'array', description: 'Change single cells of the table, leaving the rest as it is. Rows and columns count from 1, the header row included; one past the end adds a row or column.', items: { type: 'object', properties: { row: { type: 'number' }, column: { type: 'number' }, text: { type: 'string', description: 'Takes style tags too.' } }, required: ['row', 'column', 'text'] } },
    section: { type: 'string', description: 'Put the note in this section (its id or label). Empty string takes it out. A section frame wraps its notes by itself.' },
  },
};
const TOOLS = [
  { name: 'list_projects', description: 'List the Mindview projects (id, name, number of notes).', inputSchema: { type: 'object', properties: {} } },
  { name: 'read_project', description: 'Read a project as an indented outline of its notes (ids in brackets), with arrows and sections listed below. Notes placed by hand show their position; styled words show their tags, as write_notes takes them. A title, description or cell you write replaces the old one with its styles, so keep the tags you want to keep. Give `note` to read one note in full with its branch, or `query` to list only the notes whose title, description or table contains the text.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'Project id or name.' }, note: { type: 'string' }, query: { type: 'string' } }, required: ['project'] } },
  { name: 'write_notes', description: 'Add new notes and/or change existing ones, several at once. A note with `id` is changed (only the fields given); a note without is added. Notes form a tree through `parent`; build a whole branch in one call by giving new notes a `ref` and using it as the `parent` of later ones. Words in a title, a description or a table cell can be coloured and styled with tags in the text itself: <red>, <green>, <blue>, <b>, <i>, <hand>, each closed as in <red>late</red>. They work together with Markdown.',
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, notes: { type: 'array', items: note, minItems: 1 } }, required: ['project', 'notes'] } },
  { name: 'arrange_notes', description: 'Lay notes out in a row (left to right), a column or a grid, in the order given, spaced by their real size so nothing overlaps. Example: the days of a month left to right, or as a calendar with layout grid and columns 7. The notes must all be top-level, or all sit under the same parent. What hangs under a note comes along. Layout "auto" hands notes under a parent back to the automatic tree layout.',
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, notes: { type: 'array', items: { type: 'string' }, description: 'Note ids, in order.' }, section: { type: 'string', description: 'Instead of notes: all top-level notes of this section (id or label), in reading order.' }, layout: { type: 'string', enum: LAYOUTS }, columns: { type: 'number', description: 'Grid only: notes per line.' }, gap: { type: 'number', description: 'Space between notes, default 40.' }, x: { type: 'number', description: 'Left edge of the whole block: on the canvas, or from the parent\'s left edge. Left out: where the notes are now, or below their parent.' }, y: { type: 'number', description: 'Top edge of the whole block, likewise.' } }, required: ['project', 'layout'] } },
  { name: 'delete_notes', description: 'Delete notes. The notes under a deleted note are deleted with it.',
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, ids: { type: 'array', items: { type: 'string' }, minItems: 1 } }, required: ['project', 'ids'] } },
  { name: 'link_notes', description: 'Draw an arrow between two notes that are not parent and child (or remove it with remove: true).',
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, both_ways: { type: 'boolean' }, remove: { type: 'boolean' } }, required: ['project', 'from', 'to'] } },
  { name: 'write_section', description: 'Add a section (a labelled frame around notes) or change one. Returns its id and its mindview:// link: put that link on a note (write_notes url) to make the note a shortcut to the section. Put notes in it with write_notes `section`; the frame fits around them by itself.',
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, id: { type: 'string', description: 'Existing section to change. Leave out to add one.' }, label: { type: 'string' }, color: { type: 'string', enum: COLORS }, parent: { type: 'string', description: 'A bigger section this one sits inside (id or label). Empty string: none.' } }, required: ['project'] } },
  { name: 'create_project', description: 'Create a new, empty project.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'mod_guide', description: 'How to change Mindview itself (its looks, shortcuts, behaviour, new features) by writing a mod: returns the guide, the map of the window, and the mods already installed. Give `id` to also get the source of one installed mod. Call this before save_mod.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'save_mod', description: 'Install or replace a mod (one JavaScript file with the @mindview-mod header) and switch it on. To change an earlier mod, read it with mod_guide and save the whole new source under the same id.',
    inputSchema: { type: 'object', properties: { source: { type: 'string', description: 'The complete mod file.' }, project: { type: 'string', description: 'Switch it on for this project only. Leave out to switch it on for all projects.' }, media: { type: 'array', description: 'Example pictures or GIFs for the mod page, saved in a folder named after the mod; list their names in the header "media".', items: { type: 'object', properties: { name: { type: 'string', description: 'File name, e.g. example.gif' }, base64: { type: 'string', description: 'The file content, base64-encoded (png, jpg, gif or webp).' }, path: { type: 'string', description: 'Or: the full path of a picture on this computer to copy.' } }, required: ['name'] } } }, required: ['source'] } },
  { name: 'set_mod', description: 'Turn an installed mod on or off for one project, such as markdown. Other projects stay as they are, and nothing a mod stored in the notes is lost when it is off. mod_guide lists the installed mods; read_project says which are on.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The id of the mod.' }, project: { type: 'string', description: 'Project id or name.' }, on: { type: 'boolean' } }, required: ['id', 'project', 'on'] } },
  { name: 'requests', description: 'Requests the user left for you inside Mindview (they pointed at something there and typed an instruction). Call it when they ask you to do their Mindview requests. Carry each one out with the other tools, then call this again with `done` to report what you did.',
    inputSchema: { type: 'object', properties: { done: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, summary: { type: 'string', description: 'One or two short sentences on what you did.' } }, required: ['id', 'summary'] } } } } },
  { name: 'screenshot', description: 'See how a project looks in Mindview, as a picture: the whole project, one section, or one note with its description open and the notes right under it. Use it to check your work after writing notes. It does not move what the user has on screen, and works with Mindview closed too.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'Project id or name.' }, note: { type: 'string', description: 'Note id.' }, section: { type: 'string', description: 'Section id or label.' }, zoom: { type: 'number', description: '1 is 100%. Left out: what fits.' }, width: { type: 'number', description: 'Pixels, default 1400.' }, height: { type: 'number', description: 'Pixels, default 900. Give more for a long description.' } }, required: ['project'] } },
  { name: 'show_note', description: 'Bring a note into view in the Mindview window (Mindview must be open).',
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, note: { type: 'string' } }, required: ['project', 'note'] } },
];

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const first = s => String(s || '').split('\n')[0];
const fail = msg => { const e = new Error(msg); e.expected = true; return e; };

/* ---- pictures ---- */
const MAX_IMAGE = 8 * 1024 * 1024; // the most live sync carries
function imageType(buf) {
  const at = (i, t) => buf.toString('latin1', i, i + t.length) === t;
  if (at(1, 'PNG')) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (at(0, 'GIF8')) return 'gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  if (at(0, 'BM')) return 'bmp';
  if (at(4, 'ftypavi')) return 'avif';
  return /^\uFEFF?\s*(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(buf.toString('utf8', 0, 4096)) ? 'svg' : null;
}
// shown as a picture, an svg needs its namespace, and a size to have a shape
function wholeSvg(text) {
  return text.replace(/<svg\b([^>]*)>/i, (all, attrs) => {
    if (!/\sxmlns\s*=/.test(attrs)) attrs = ' xmlns="http://www.w3.org/2000/svg"' + attrs;
    const vb = /\sviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(attrs), has = k => new RegExp('\\s' + k + '\\s*=\\s*["\']\\s*[\\d.]+(px)?\\s*["\']', 'i').test(attrs);
    if (vb && !(has('width') && has('height'))) attrs = ` width="${vb[1]}" height="${vb[2]}"` + attrs.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    return `<svg${attrs}>`;
  });
}
function readImage(a) { // {svg | path | base64} -> { buf, ext }
  if (!a || [a.svg, a.path, a.base64].filter(v => v !== undefined && v !== '').length !== 1) throw fail('Give each picture as exactly one of svg, path or base64.');
  if (a.in !== undefined && a.in !== 'note' && a.in !== 'description') throw fail('A picture goes in "note" or "description".');
  let buf;
  if (a.svg) buf = Buffer.from(String(a.svg), 'utf8');
  else if (a.base64) buf = Buffer.from(String(a.base64).replace(/^data:[^,]*,/, ''), 'base64');
  else {
    const p = String(a.path); let st = null; try { st = fs.statSync(p); } catch { /* not there */ }
    if (!path.isAbsolute(p) || !st || !st.isFile()) throw fail(`There is no picture at "${p}" on the computer Mindview runs on. Give a full path, or send the picture as svg or base64.`);
    if (st.size > MAX_IMAGE) throw fail('A picture can be at most 8 MB.');
    buf = fs.readFileSync(p);
  }
  if (buf.length > MAX_IMAGE) throw fail('A picture can be at most 8 MB.');
  const ext = imageType(buf);
  if (!ext) throw fail('That is not a picture Mindview can show (png, jpg, gif, webp, bmp, avif or svg).');
  if (ext === 'svg') { if (!/<\/svg>\s*$/i.test(buf.toString('utf8'))) throw fail('The svg is not complete: it must end with </svg>.'); buf = Buffer.from(wholeSvg(buf.toString('utf8')), 'utf8'); }
  return { buf, ext };
}

/* ---- tables: n.table = { head: true|false, rows: [[text, ...], ...] }, every row equally long ---- */
const MAX_ROWS = 300, MAX_COLS = 30;
function makeTable(rows, head) {
  if (!Array.isArray(rows) || rows.some(r => !Array.isArray(r))) throw fail('A table is a list of rows, each a list of texts.');
  const cols = Math.max(0, ...rows.map(r => r.length));
  if (rows.length > MAX_ROWS || cols > MAX_COLS) throw fail(`A table holds at most ${MAX_ROWS} rows and ${MAX_COLS} columns.`);
  if (!rows.length || !cols) return null;
  return { head: head !== false, rows: rows.map(r => Array.from({ length: cols }, (_, i) => (r[i] === undefined || r[i] === null ? '' : String(r[i])))) };
}
const hasTable = n => !!(n.table && Array.isArray(n.table.rows) && n.table.rows.length);

/* ---- sizes, guessed: only an open window knows them. Used for a first placement, which the app makes exact (settlePlaces in app.js) ---- */
const FONT = { sm: 13.5, md: 16, lg: 21 };
let shapeOf = () => 0.6; // a picture's height for a width of 1
function guessSize(d, n) {
  let depth = 0, root = n; while (root.parentId && d.nodes[root.parentId] && depth < 99) { root = d.nodes[root.parentId]; depth++; }
  const tree = depth > 0 || Object.values(d.nodes).some(o => o.parentId === n.id), em = tree ? Math.max(8, FONT[root.size || 'md'] * Math.pow(0.82, depth)) : FONT[n.size || 'md'];
  const longest = Math.max(0, ...String(n.text || '').split('\n').map(t => t.length)), t = hasTable(n) ? n.table.rows : null;
  let w = tree ? (depth ? 12 : 11) : (n.images || []).length ? 14 : Math.min(17, Math.max(9, longest * 0.55 + 2.1)), tw = 0;
  if (t) for (let c = 0; c < t[0].length; c++) tw += Math.min(16, Math.max(3, ...t.map(r => r[c].length * 0.5))) + 1.2;
  if (n.width) w = n.width / em; else if (t) w = Math.max(9, tw + 2.1);
  const lines = String(n.text || '').split('\n').reduce((s, l) => s + Math.max(1, Math.ceil(l.length * 0.55 / (w - 2.1))), 0);
  let h = 1.7 + (n.text || !(t || (n.images || []).length) ? lines * 1.42 : 0);
  if ((n.images || []).length) h += n.width ? n.images.reduce((s, i) => s + (w - 2.1) * shapeOf(i), 0.5) : Math.min(10, 12 * shapeOf(n.images[0])) + 0.5;
  if (t) h += t.length * 1.9 + 0.5;
  return { w: Math.round(w * em), h: Math.round(h * em) };
}
// cells: [{ l, t, r, b }], how far each block reaches left, above, right and below its note's top-left corner.
// Returns where each note goes. The same rule is in app.js (gridPlaces), for the real sizes.
function gridPlaces(cells, columns, gap, x0, y0) {
  const colL = [], colR = [], rowT = [], rowB = [];
  cells.forEach((c, i) => { const q = i % columns, p = Math.floor(i / columns); colL[q] = Math.max(colL[q] || 0, c.l); colR[q] = Math.max(colR[q] || 0, c.r); rowT[p] = Math.max(rowT[p] || 0, c.t); rowB[p] = Math.max(rowB[p] || 0, c.b); });
  const xs = [], ys = []; let x = x0, y = y0;
  colL.forEach((l, q) => { xs[q] = x + l; x = xs[q] + colR[q] + gap; });
  rowT.forEach((t, p) => { ys[p] = y + t; y = ys[p] + rowB[p] + gap; });
  return cells.map((_, i) => ({ x: Math.round(xs[i % columns]), y: Math.round(ys[Math.floor(i / columns)]) }));
}

/* ---- text styles: what the Text styles mod (src/mods/text-style.js) keeps in n.mod['text-style'].
   AI apps write and read them as tags; the tags themselves never end up in the text ---- */
const STYLES = 'text-style', STYLE_KEYS = ['b', 'i', 'h', 'c'];
const TAGS = { b: ['b', true], i: ['i', true], hand: ['h', true], red: ['c', 'red'], green: ['c', 'green'], blue: ['c', 'blue'] };
const sameStyle = (x, y) => STYLE_KEYS.every(k => (x && x[k]) === (y && y[k]));
const spread = (len, runs) => { const a = new Array(len).fill(null); for (const [s, e, st] of Array.isArray(runs) ? runs : []) for (let i = Math.max(0, s); i < Math.min(len, e); i++) a[i] = st; return a; };
function runsOf(a) { const out = []; let i = 0; while (i < a.length) { let j = i; while (j < a.length && sameStyle(a[j], a[i])) j++; if (a[i] && STYLE_KEYS.some(k => a[i][k])) out.push([i, j, a[i]]); i = j; } return out; }
// '<b>Due</b> today' -> { text: 'Due today', runs: [[0, 3, {b: true}]] }. A tag without its partner is ordinary text; \<b> writes the tag itself.
function readTags(src) {
  const re = /(\\?)<(\/?)(b|i|hand|red|green|blue)>/g, marks = [], open = []; let m;
  while ((m = re.exec(src))) {
    const mark = { at: m.index, len: m[0].length, name: m[3], esc: !!m[1] }; marks.push(mark);
    if (mark.esc) continue;
    if (!m[2]) { open.push(mark); continue; }
    let q = open.length - 1; while (q >= 0 && open[q].name !== mark.name) q--;
    if (q >= 0) { mark.closes = open[q]; open[q].paired = true; open.splice(q, 1); }
  }
  let text = '', at = 0; const chars = [], on = [];
  const put = t => { const st = {}; for (const o of on) st[TAGS[o.name][0]] = TAGS[o.name][1]; for (let i = 0; i < t.length; i++) chars.push(on.length ? st : null); text += t; };
  for (const k of marks) {
    put(src.slice(at, k.at)); at = k.at + k.len;
    if (k.esc) put(src.slice(k.at + 1, at));
    else if (k.closes) on.splice(on.indexOf(k.closes), 1);
    else if (k.paired) on.push(k);
    else put(src.slice(k.at, at));
  }
  put(src.slice(at));
  return { text, runs: runsOf(chars) };
}
const cellKey = (r, c) => `c${r},${c}`; // a cell's styles, counted from 0
const textOf = (n, key) => { const m = /^c(\d+),(\d+)$/.exec(key); return String((key === 't' ? n.text : key === 'd' ? n.body : m && hasTable(n) && (n.table.rows[m[1]] || [])[m[2]]) || ''); };
// the styles of a title (t), description (d) or cell, on the words they were put on even if the text changed since (as follow() in the mod)
function styleRuns(n, key) {
  const text = textOf(n, key), part = n.mod && n.mod[STYLES] && n.mod[STYLES][key];
  if (!part || typeof part.text !== 'string') return [];
  if (part.text === text) return runsOf(spread(text.length, part.runs));
  const o = part.text; let p = 0, q = 0; while (p < o.length && p < text.length && o[p] === text[p]) p++;
  while (q < o.length - p && q < text.length - p && o[o.length - 1 - q] === text[text.length - 1 - q]) q++;
  const a = spread(o.length, part.runs);
  return runsOf(a.slice(0, p).concat(new Array(text.length - p - q).fill(p > 0 ? a[p - 1] : null), a.slice(o.length - q)));
}
function withTags(n, key, oneLine) { // the text with its tags, as write_notes takes it
  const full = textOf(n, key), text = oneLine ? first(full) : full, plain = t => t.replace(/\\?<\/?(b|i|hand|red|green|blue)>/g, '\\$&'); let out = '', at = 0;
  for (const [s, e0, st] of styleRuns(n, key)) {
    const e = Math.min(e0, text.length); if (s >= e) continue;
    const names = [st.b && 'b', st.i && 'i', st.h && 'hand', TAGS[st.c] && st.c].filter(Boolean);
    out += plain(text.slice(at, s)) + names.map(x => `<${x}>`).join('') + plain(text.slice(s, e)) + names.reverse().map(x => `</${x}>`).join(''); at = e;
  }
  return out + plain(text.slice(at));
}
const wholeStyle = n => { const s = (n.mod && n.mod[STYLES]) || {}; return [s.bold && 'bold', s.italic && 'italic', s.hand && 'handwritten', s.color].filter(Boolean).join(', '); };
function setStyles(n, key, text, runs) {
  const s = { ...((n.mod && n.mod[STYLES]) || {}) };
  if (runs.length) s[key] = { text, runs }; else delete s[key];
  if (Object.keys(s).length) n.mod = { ...n.mod, [STYLES]: s };
  else if (n.mod) { n.mod = { ...n.mod }; delete n.mod[STYLES]; if (!Object.keys(n.mod).length) delete n.mod; }
}

// the person's own switches (settings.mods) after a mod is turned on or off for one project
function switchMod(prefs, { id, kind, project, on }) {
  const m = { ...prefs, global: (prefs && prefs.global) || [], projects: { ...(prefs && prefs.projects) }, excluded: { ...(prefs && prefs.excluded) } };
  const put = (k, yes) => { const l = (m[k][project] || []).filter(x => x !== id); if (yes) l.push(id); if (l.length || m[k][project]) m[k][project] = l; };
  put('projects', on && kind !== 'content' && !m.global.includes(id));
  put('excluded', !on && m.global.includes(id));
  return m;
}

function modHeader(source) {
  const m = /^\s*\/\*\s*@mindview-mod\s*([\s\S]*?)\*\//.exec(source); if (!m) return null;
  try { const j = JSON.parse(m[1]); if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(j.id || '')) return null; return { id: j.id, name: String(j.name || j.id), kind: j.kind === 'content' ? 'content' : 'usage', description: String(j.description || ''), tags: (Array.isArray(j.tags) ? j.tags : []).map(String) }; } catch { return null; }
}
function makeOps(dataDir, livePrefs) { // livePrefs: the mod switches as the open app holds them; without it they are read from the settings file
  const dir = path.join(dataDir, 'projects');
  const file = id => path.join(dir, id + '.json');
  const list = () => {
    let files = []; try { files = fs.readdirSync(dir).filter(f => /^[a-z0-9-]{1,80}\.json$/.test(f)); } catch { /* none yet */ }
    return files.map(f => { try { const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { id: f.slice(0, -5), name: d.name || f.slice(0, -5), notes: Object.keys(d.nodes || {}).length }; } catch { return null; } }).filter(Boolean);
  };
  const find = p => {
    const all = list(), q = String(p || '').trim().toLowerCase();
    const hit = all.find(x => x.id === q) || all.find(x => x.name.toLowerCase() === q) || (all.filter(x => x.name.toLowerCase().includes(q)).length === 1 && q ? all.find(x => x.name.toLowerCase().includes(q)) : null);
    if (!hit) throw fail(`No project "${p}". Projects: ${all.map(x => `${x.name} (${x.id})`).join(', ') || 'none'}.`);
    return hit.id;
  };
  const load = id => { const d = JSON.parse(fs.readFileSync(file(id), 'utf8')); d.nodes = d.nodes || {}; d.links = d.links || []; return d; };
  const save = (id, d) => { d.updated = Date.now(); const tmp = file(id) + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 1), 'utf8'); fs.renameSync(tmp, file(id)); };
  const kids = (d, id) => Object.values(d.nodes).filter(n => (n.parentId || null) === id || (id === null && n.parentId && !d.nodes[n.parentId])).sort((a, b) => a.y - b.y || a.x - b.x);
  const need = (d, id) => { const n = d.nodes[id]; if (!n) throw fail(`No note with id "${id}" in this project.`); return n; };
  const linkTo = (pid, target) => 'mindview://' + encodeURIComponent(pid) + '/' + target;
  const secOf = (d, v) => { // a section by id, or by its label
    const all = Object.values(d.sections || {}), q = String(v || '').trim();
    const hit = (d.sections || {})[q] || all.find(s => (s.label || '') === q) || all.find(s => (s.label || '').toLowerCase() === q.toLowerCase());
    if (!hit) throw fail(`No section "${v}" in this project. Sections: ${all.map(s => `${s.label || '(no label)'} (${s.id})`).join(', ') || 'none'}.`);
    return hit.id;
  };
  const sectionOf = (d, n) => { let s = n; while (s && s.section === undefined && s.parentId) s = d.nodes[s.parentId]; return s && s.section && d.sections && d.sections[s.section] ? d.sections[s.section].label || '' : ''; };
  const effSec = (d, n) => { for (let m = n, g = 0; m && g < 60; g++, m = d.nodes[m.parentId]) if (m.section !== undefined) return m.section && (d.sections || {})[m.section] ? m.section : null; return null; };
  // a section dragged away from its tree carries an offset (ox, oy) that its notes are drawn with
  const secOff = (d, n) => { let x = 0, y = 0, s = (d.sections || {})[effSec(d, n)], g = 0; while (s && g++ < 20) { x += s.ox || 0; y += s.oy || 0; s = d.sections[s.parent]; } return { x, y }; };
  const relOff = (d, n) => { const p = d.nodes[n.parentId], a = secOff(d, n), b = p ? secOff(d, p) : a; return { x: a.x - b.x, y: a.y - b.y }; };
  // where a note is: on the canvas for a top-level one, from its parent for one placed by hand under another, else null (its tree places it)
  const placeOf = (d, n) => { if (!d.nodes[n.parentId]) return { x: Math.round(n.x), y: Math.round(n.y) }; if (!n.spot) return null; const o = relOff(d, n); return { x: Math.round(n.spot.x + o.x), y: Math.round(n.spot.y + o.y) }; };
  function setPlace(d, n, x, y) {
    delete n.nudge;
    if (!d.nodes[n.parentId]) { if (x !== undefined) n.x = Math.round(Number(x) || 0); if (y !== undefined) n.y = Math.round(Number(y) || 0); delete n.spot; return; }
    const was = placeOf(d, n) || { x: 0, y: 0 }, o = relOff(d, n), v = (a, b) => (a === undefined ? b : Math.round(Number(a) || 0));
    n.spot = { x: v(x, was.x) - o.x, y: v(y, was.y) - o.y };
    if (d.nodes[n.parentId]) { n.x = d.nodes[n.parentId].x + n.spot.x; n.y = d.nodes[n.parentId].y + n.spot.y; }
  }
  // placed again before the window made an earlier arrangement exact: that one no longer holds
  const dropPlans = (d, ids) => { if (!Array.isArray(d.toPlace)) return; d.toPlace = d.toPlace.filter(p => !p.ids.some(i => ids.includes(i))); if (!d.toPlace.length) delete d.toPlace; };
  // how far a note with everything under it reaches from its top-left corner (a guess: see guessSize)
  function reach(d, n) {
    const z = guessSize(d, n), box = { l: 0, t: 0, r: z.w, b: z.h }, ks = kids(d, n.id), add = (c, x, y) => { box.l = Math.max(box.l, c.l - x); box.t = Math.max(box.t, c.t - y); box.r = Math.max(box.r, x + c.r); box.b = Math.max(box.b, y + c.b); };
    const free = ks.filter(k => !k.spot).map(k => reach(d, k)), sum = free.reduce((s, c) => s + c.t + c.b + 16, -16);
    let y = (z.h - sum) / 2; for (const c of free) { add(c, z.w + 70, y + c.t); y += c.t + c.b + 16; }
    for (const k of ks) if (k.spot) { const p = placeOf(d, k); add(reach(d, k), p.x, p.y); }
    return box;
  }
  const boxOf = (d, n) => { const b = reach(d, n); return { x0: n.x - b.l, y0: n.y - b.t, x1: n.x + b.r, y1: n.y + b.b }; };
  const images = path.join(dataDir, 'images');
  shapeOf = name => {
    try {
      if (!/^[\w.-]+$/.test(name)) return 0.6;
      const fd = fs.openSync(path.join(images, name), 'r'), b = Buffer.alloc(2048); try { fs.readSync(fd, b, 0, 2048, 0); } finally { fs.closeSync(fd); }
      if (name.endsWith('.png')) return b.readUInt32BE(20) / b.readUInt32BE(16) || 0.6;
      if (name.endsWith('.gif')) return b.readUInt16LE(8) / b.readUInt16LE(6) || 0.6;
      const tag = (/<svg\b[^>]*>/i.exec(b.toString('utf8')) || [''])[0], q = k => +(new RegExp('\\s' + k + '\\s*=\\s*["\']\\s*([\\d.]+)', 'i').exec(tag) || [])[1];
      return q('height') / q('width') || 0.6;
    } catch { return 0.6; }
  };
  const saveImage = ({ buf, ext }) => { // as the app names them: by content
    fs.mkdirSync(images, { recursive: true });
    const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20) + '.' + ext, f = path.join(images, name);
    if (!fs.existsSync(f)) fs.writeFileSync(f, buf);
    return name;
  };
  const line = (d, n, depth) => {
    const tags = [];
    if (n.color && n.color !== 'none') tags.push(n.color);
    if (wholeStyle(n)) tags.push('title style: ' + wholeStyle(n));
    if (n.body) tags.push('has description');
    if (n.url) tags.push('link');
    if ((n.images || []).length + (n.bodyImages || []).length) tags.push('images');
    if (hasTable(n)) tags.push(`table ${n.table.rows.length}x${n.table.rows[0].length}`);
    const at = placeOf(d, n); if (at) tags.push(d.nodes[n.parentId] ? `placed ${at.x},${at.y} from its parent` : `at ${at.x},${at.y}`);
    const sec = !n.parentId || n.section !== undefined ? sectionOf(d, n) : '';
    if (sec) tags.push('section: ' + sec);
    return `${'  '.repeat(depth)}- [${n.id}] ${withTags(n, 't', true) || '(untitled)'}${tags.length ? '  (' + tags.join(', ') + ')' : ''}`;
  };
  const outline = (d, id, depth, out) => { for (const n of kids(d, id)) { out.push(line(d, n, depth)); outline(d, n.id, depth + 1, out); } return out; };
  const arrows = (d, only) => d.links.filter(L => L.kind === 'flow' && d.nodes[L.a] && d.nodes[L.b] && (!only || only.has(L.a) || only.has(L.b)))
    .map(L => `[${L.a}] ${first(d.nodes[L.a].text)} ${L.dir === 'both' ? '<->' : '->'} [${L.b}] ${first(d.nodes[L.b].text)}`);

  const installed = () => { // id -> header; the person's own copy of a mod wins
    const out = new Map();
    for (const from of [path.join(dataDir, 'mcp', 'included-mods'), path.join(dataDir, 'mods')]) { let fl = []; try { fl = fs.readdirSync(from).filter(f => f.endsWith('.js')); } catch { /* none */ } for (const f of fl) { try { const m = modHeader(fs.readFileSync(path.join(from, f), 'utf8')); if (m) out.set(m.id, m); } catch { /* skip */ } } }
    return out;
  };
  const isTheme = m => m.tags.some(t => t.toLowerCase() === 'theme');
  const modPrefs = () => { if (livePrefs) return livePrefs() || {}; try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).mods || {}; } catch { return {}; } };
  const has = (l, mod) => Array.isArray(l) && l.includes(mod);
  const modOn = (id, d, mod) => { // as modsWanted in app.js
    const m = modPrefs();
    return (has(m.global, mod) && !has((m.excluded || {})[id], mod)) || has((m.projects || {})[id], mod) || has(d.mods, mod) || (d.requires || []).some(q => q && q.id === mod);
  };

  const run = {
    list_projects() {
      const all = list();
      return { text: all.length ? all.map(p => `${p.name}  (id: ${p.id}, ${p.notes} notes)`).join('\n') : 'There are no projects yet.' };
    },
    read_project({ project, note: nid, query }) {
      const id = find(project), d = load(id);
      if (nid) {
        const n = need(d, nid), path_ = []; for (let p = d.nodes[n.parentId]; p; p = d.nodes[p.parentId]) path_.unshift(first(p.text));
        const out = [`Note [${n.id}] in "${d.name || id}"`, `Title: ${withTags(n, 't')}`];
        if (path_.length) out.push('Under: ' + path_.join(' > '));
        if (wholeStyle(n)) out.push('Style of the whole title: ' + wholeStyle(n));
        out.push(`Colour: ${n.color || 'none'}, size: ${n.size || 'md'}`);
        if (n.url) out.push('Link: ' + n.url);
        const sec = sectionOf(d, n); if (sec) out.push('Section: ' + sec);
        const at = placeOf(d, n); if (at) out.push(d.nodes[n.parentId] ? `Placed by hand: ${at.x},${at.y} from its parent's top-left corner` : `Position: ${at.x},${at.y}`);
        if (n.width) out.push('Width: ' + n.width);
        for (const [k, where] of [['images', 'the note'], ['bodyImages', 'the description']]) if ((n[k] || []).length) out.push(`Pictures in ${where}: ` + n[k].map(i => (/^data:/.test(i) ? '(inline picture)' : i)).join(', '));
        if (hasTable(n)) out.push(`Table (${n.table.head ? 'row 1 is the header' : 'no header'}):\n` + n.table.rows.map((r, i) => `${i + 1} | ` + r.map((_, c) => withTags(n, cellKey(i, c)).replace(/\n/g, ' / ')).join(' | ')).join('\n'));
        if (n.body) out.push('Description:\n' + withTags(n, 'd'));
        const sub = outline(d, n.id, 0, []); if (sub.length) out.push('Notes under it:\n' + sub.join('\n'));
        const ar = arrows(d, new Set([n.id])); if (ar.length) out.push('Arrows:\n' + ar.join('\n'));
        return { text: out.join('\n') };
      }
      if (query) {
        const q = String(query).toLowerCase();
        const hits = Object.values(d.nodes).filter(n => (n.text || '').toLowerCase().includes(q) || (n.body || '').toLowerCase().includes(q) || (hasTable(n) && n.table.rows.some(r => r.some(c => c.toLowerCase().includes(q)))));
        return { text: hits.length ? `${hits.length} note${hits.length > 1 ? 's' : ''} in "${d.name || id}" matching "${query}":\n` + hits.slice(0, 100).map(n => line(d, n, 0)).join('\n') : `Nothing in "${d.name || id}" matches "${query}".` };
      }
      const out = outline(d, null, 0, []), ar = arrows(d);
      const secs = Object.values(d.sections || {}).map(s => `[${s.id}] ${s.label || '(no label)'}${s.parent && d.sections[s.parent] ? `  (inside: ${d.sections[s.parent].label || s.parent})` : ''}  link: ${linkTo(id, s.id)}`);
      return { text: `Project "${d.name || id}" (id: ${id}), ${Object.keys(d.nodes).length} notes. Markdown is ${modOn(id, d, 'markdown') ? 'on' : 'off'}. Mods on: ${[...installed().values()].filter(m => !isTheme(m) && modOn(id, d, m.id)).map(m => m.id).join(', ') || 'none'}.\n` + (out.join('\n') || '(empty)') + (ar.length ? '\n\nArrows:\n' + ar.join('\n') : '') + (secs.length ? '\n\nSections:\n' + secs.join('\n') : '') };
    },
    write_section({ project, id: sid, label, color, parent }) {
      const id = find(project), d = load(id);
      if (color !== undefined && !COLORS.includes(color)) throw fail(`Unknown colour "${color}". Use one of: ${COLORS.join(', ')}.`);
      d.sections = d.sections || {};
      let s, verb = 'changed';
      if (sid) s = d.sections[secOf(d, sid)];
      else { // a frame with no notes yet: placed below everything, it wraps its notes once they are put in it
        const ys = Object.values(d.nodes).map(n => n.y).concat(Object.values(d.sections).map(x => x.y + x.h));
        const nid = 'sec' + uid();
        s = d.sections[nid] = { id: nid, x: 0, y: (ys.length ? Math.max(...ys) : 0) + 300, w: 400, h: 200, label: '', color: 'none', parent: null, v: 2, ox: 0, oy: 0 };
        verb = 'added';
      }
      if (label !== undefined) s.label = String(label);
      if (color !== undefined) s.color = color;
      if (parent !== undefined) { const p = parent === '' ? null : secOf(d, parent); if (p === s.id) throw fail('A section cannot sit inside itself.'); s.parent = p; }
      save(id, d);
      return { text: `${verb} section [${s.id}] ${s.label || '(no label)'}\nlink: ${linkTo(id, s.id)}`, changed: id };
    },
    arrange_notes({ project, notes, section, layout, columns, gap, x, y }) {
      const id = find(project), d = load(id);
      if (!LAYOUTS.includes(layout)) throw fail(`Layout is one of: ${LAYOUTS.join(', ')}.`);
      let list;
      if (Array.isArray(notes) && notes.length) list = [...new Set(notes)].map(n => need(d, n));
      else if (section) {
        const s = secOf(d, section); list = Object.values(d.nodes).filter(n => !d.nodes[n.parentId] && n.section === s).sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x));
        if (!list.length) throw fail('That section holds no top-level notes. Give the ids of the notes to arrange in `notes`.');
      } else throw fail('Give the notes to arrange, or a section.');
      const up = n => (d.nodes[n.parentId] ? n.parentId : null), pid = up(list[0]);
      if (list.some(n => up(n) !== pid)) throw fail('Arrange notes that are all top-level, or all under the same parent.');
      const ids = list.map(n => n.id), p = pid && d.nodes[pid];
      dropPlans(d, ids);
      if (layout === 'auto') {
        if (!p) throw fail('Only notes under a parent have an automatic place.');
        for (const n of list) { delete n.spot; delete n.nudge; }
        list.forEach((n, i) => { n.y = p.y + i * 60; });
        save(id, d);
        return { text: `${list.length} note${list.length > 1 ? 's are' : ' is'} back in the automatic layout.`, changed: id };
      }
      const num = v => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
      if (layout === 'grid' && !(num(columns) >= 1)) throw fail('A grid needs columns, for example 7 for a calendar.');
      const plan = { ids, columns: layout === 'row' ? list.length : layout === 'column' ? 1 : num(columns), gap: Math.max(0, num(gap) === null ? 40 : num(gap)), x: num(x), y: num(y) };
      const now = list.map(n => placeOf(d, n)).filter(Boolean), least = k => (now.length ? Math.min(...now.map(q => q[k])) : null);
      if (plan.x === null) plan.x = p ? (now.length === list.length ? least('x') : 0) : least('x');
      if (plan.y === null && !(p && now.length < list.length)) plan.y = least('y'); // null: just below the parent, once its height is known
      const at = gridPlaces(list.map(n => reach(d, n)), plan.columns, plan.gap, plan.x, plan.y === null ? guessSize(d, p).h + 60 : plan.y);
      list.forEach((n, i) => setPlace(d, n, at[i].x, at[i].y));
      d.toPlace = [...(d.toPlace || []), plan];
      let text = `Arranged ${list.length} note${list.length > 1 ? 's' : ''}.`;
      if (!p) { // what else is in the way
        const b = list.map(n => boxOf(d, n)).reduce((a, c) => ({ x0: Math.min(a.x0, c.x0), y0: Math.min(a.y0, c.y0), x1: Math.max(a.x1, c.x1), y1: Math.max(a.y1, c.y1) }));
        text += ` The block runs from about ${Math.round(b.x0)},${Math.round(b.y0)} to ${Math.round(b.x1)},${Math.round(b.y1)}.`;
        const hit = Object.values(d.nodes).filter(n => !d.nodes[n.parentId] && !ids.includes(n.id)).filter(n => { const o = boxOf(d, n); return o.x0 < b.x1 && o.x1 > b.x0 && o.y0 < b.y1 && o.y1 > b.y0; });
        if (hit.length) text += ` These notes may lie under it: ${hit.slice(0, 12).map(n => `[${n.id}] ${first(n.text) || '(untitled)'}`).join(', ')}.`;
      }
      save(id, d);
      return { text, changed: id };
    },
    write_notes({ project, notes }) {
      const id = find(project), d = load(id);
      if (!Array.isArray(notes) || !notes.length) throw fail('Give at least one note.');
      let styled = false;
      const refs = {}, done = [], pictures = notes.map(a => { if (a.images !== undefined && !Array.isArray(a.images)) throw fail('images is a list.'); return (a.images || []).map(readImage); }); // all read first: a bad one stops the call before anything is kept
      const parentOf = v => { if (v === '' || v === null) return null; if (refs[v]) return refs[v]; need(d, v); return v; };
      for (const [i, a] of notes.entries()) {
        if (a.color !== undefined && !COLORS.includes(a.color)) throw fail(`Unknown colour "${a.color}". Use one of: ${COLORS.join(', ')}.`);
        if (a.size !== undefined && !SIZES.includes(a.size)) throw fail('Size is sm, md or lg.');
        let n;
        if (a.id) {
          n = need(d, a.id);
          if (a.parent !== undefined) {
            const p = parentOf(a.parent);
            for (let x = p; x; x = d.nodes[x] && d.nodes[x].parentId) if (x === n.id) throw fail(`Cannot move [${n.id}] under itself or one of its own notes.`);
            if ((n.parentId || null) !== p) { const sib = kids(d, p); n.parentId = p; n.y = sib.length ? sib[sib.length - 1].y + 60 : (p ? d.nodes[p].y : 0); if (p) { n.x = d.nodes[p].x + 300; delete n.section; } delete n.nudge; delete n.spot; dropPlans(d, [n.id]); }
          }
          done.push(() => `changed [${n.id}] ${first(n.text)}`);
        } else {
          const p = a.parent === undefined ? null : parentOf(a.parent), sib = kids(d, p), nid = uid();
          n = d.nodes[nid] = { id: nid, parentId: p, x: p ? d.nodes[p].x + 300 : (sib.length ? sib[sib.length - 1].x : 0), y: sib.length ? sib[sib.length - 1].y + (p ? 60 : 240) : (p ? d.nodes[p].y : 0), text: '', size: p ? 'md' : 'lg', color: p ? d.nodes[p].color || 'none' : 'none' };
          if (a.ref) refs[a.ref] = nid;
          done.push(() => `added [${nid}] ${first(n.text)}`);
        }
        if (a.title !== undefined) { const t = readTags(String(a.title)); n.text = t.text; setStyles(n, 't', t.text, t.runs); styled = styled || !!t.runs.length; }
        if (a.description !== undefined) { const t = readTags(String(a.description || '')); if (t.text) n.body = t.text; else delete n.body; setStyles(n, 'd', t.text, t.text ? t.runs : []); styled = styled || !!t.runs.length; }
        if (a.color !== undefined) n.color = a.color;
        if (a.size !== undefined) n.size = a.size;
        if (a.url !== undefined) { if (a.url) { if (!/^(https?|mindview):\/\//i.test(a.url)) throw fail('A link must start with http://, https:// or mindview://'); n.url = a.url; } else delete n.url; }
        if (a.section !== undefined) { const s = a.section === '' ? null : secOf(d, a.section); if (s) n.section = s; else if (n.parentId) n.section = false; else delete n.section; }
        if (a.width !== undefined) { const w = Number(a.width); if (!Number.isFinite(w) || w < 0) throw fail('Width is a number of pixels, or 0 for the normal width.'); if (w) n.width = Math.round(Math.min(4000, Math.max(120, w))); else delete n.width; }
        if (a.remove_images !== undefined) {
          const out = [].concat(a.remove_images).map(String), all = out.includes('all');
          for (const k of ['images', 'bodyImages']) if (n[k]) { n[k] = n[k].filter(v => !all && !out.includes(v)); if (!n[k].length) delete n[k]; }
        }
        pictures[i].forEach((pic, q) => { const k = a.images[q].in === 'description' ? 'bodyImages' : 'images'; n[k] = [...(n[k] || []), saveImage(pic)]; });
        const putCell = (y, x) => { const t = readTags(n.table.rows[y][x]); n.table.rows[y][x] = t.text; setStyles(n, cellKey(y, x), t.text, t.runs); styled = styled || !!t.runs.length; };
        if (a.table !== undefined) {
          const t = a.table && makeTable(a.table.rows, a.table.header); if (t) n.table = t; else delete n.table;
          for (const k of Object.keys((n.mod && n.mod[STYLES]) || {})) if (/^c\d/.test(k)) setStyles(n, k, '', []);
          if (t) t.rows.forEach((r, y) => r.forEach((_, x) => putCell(y, x)));
        }
        for (const c of a.cells || []) {
          if (!hasTable(n)) throw fail(`[${n.id}] has no table. Give it one with \`table\`.`);
          const rows = n.table.rows, y = Math.round(Number(c.row)) - 1, x = Math.round(Number(c.column)) - 1;
          if (!(y >= 0 && y <= rows.length && y < MAX_ROWS) || !(x >= 0 && x <= rows[0].length && x < MAX_COLS)) throw fail(`There is no cell at row ${c.row}, column ${c.column}: the table in [${n.id}] is ${rows.length} rows by ${rows[0].length} columns.`);
          if (y === rows.length) rows.push(rows[0].map(() => ''));
          if (x === rows[0].length) for (const r of rows) r.push('');
          rows[y][x] = c.text === undefined || c.text === null ? '' : String(c.text);
          putCell(y, x);
        }
        if (a.x !== undefined || a.y !== undefined) { setPlace(d, n, a.x, a.y); dropPlans(d, [n.id]); }
        else if (!a.id && !n.parentId && n.section) { // a new note in a section, no place given: under what the section holds
          const s = d.sections[n.section], mates = Object.values(d.nodes).filter(o => o !== n && effSec(d, o) === s.id).map(o => ({ o, z: guessSize(d, o) }));
          n.x = Math.round(mates.length ? Math.min(...mates.map(m => m.o.x)) : s.x + 22); n.y = Math.round(mates.length ? Math.max(...mates.map(m => m.o.y + m.z.h)) + 40 : s.y + 44);
        }
      }
      if (styled && !has((modPrefs().excluded || {})[id], STYLES) && !(d.requires || []).some(q => q && q.id === STYLES)) d.requires = [...(d.requires || []), { id: STYLES, name: 'Text styles', version: '2.3.0' }]; // the project now needs the mod: this switches it on here
      save(id, d);
      return { text: done.map(f => f()).join('\n') + (styled && !modOn(id, d, STYLES) ? '\nThe Text styles mod is off for this project, so the styles are saved but not shown. set_mod turns it on.' : ''), changed: id };
    },
    delete_notes({ project, ids }) {
      const id = find(project), d = load(id); let count = 0;
      const drop = nid => { for (const k of kids(d, nid)) drop(k.id); delete d.nodes[nid]; count++; };
      for (const nid of ids || []) { if (d.nodes[nid]) drop((need(d, nid)).id); }
      if (!count) throw fail('None of those notes exist in this project.');
      d.links = d.links.filter(L => d.nodes[L.a] && d.nodes[L.b]);
      save(id, d);
      return { text: `Deleted ${count} note${count > 1 ? 's' : ''}.`, changed: id };
    },
    link_notes({ project, from, to, both_ways, remove }) {
      const id = find(project), d = load(id); need(d, from); need(d, to);
      if (from === to) throw fail('A note cannot link to itself.');
      const same = L => L.kind === 'flow' && ((L.a === from && L.b === to) || (L.a === to && L.b === from));
      const had = d.links.some(same);
      d.links = d.links.filter(L => !same(L));
      if (remove) { if (!had) throw fail('There is no arrow between those notes.'); }
      else d.links.push({ id: uid(), kind: 'flow', a: from, b: to, dir: both_ways ? 'both' : 'one' });
      save(id, d);
      return { text: remove ? 'Arrow removed.' : 'Arrow added.', changed: id };
    },
    create_project({ name }) {
      name = String(name || '').trim().slice(0, 80); if (!name) throw fail('Give the project a name.');
      fs.mkdirSync(dir, { recursive: true });
      const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'project';
      let id = base, i = 2; while (fs.existsSync(file(id)) || fs.existsSync(path.join(dataDir, 'archive', id + '.json'))) id = `${base}-${i++}`;
      save(id, { version: 1, name, nodes: {}, links: [], sections: {} });
      return { text: `Created "${name}" (id: ${id}).`, created: id };
    },
    mod_guide({ id }) {
      let guide = ''; try { guide = fs.readFileSync(path.join(dataDir, 'mcp', 'mod-guide.md'), 'utf8'); } catch { guide = 'The guide is missing: open Mindview once, then try again.'; }
      const mods = [];
      for (const d of [path.join(dataDir, 'mcp', 'included-mods'), path.join(dataDir, 'mods')]) { let fl = []; try { fl = fs.readdirSync(d).filter(f => f.endsWith('.js')); } catch { /* none */ }
        for (const f of fl) { try { const m = modHeader(fs.readFileSync(path.join(d, f), 'utf8')); if (m) mods.push(`- ${m.id} (${m.kind}${m.tags.length ? '; tags: ' + m.tags.join(', ') : ''}): ${m.name}. ${m.description}`); } catch { /* skip */ } } }
      let out = guide + '\n\n## Mods installed now\n' + (mods.join('\n') || '(none)');
      if (id) { let src = null; for (const d of [path.join(dataDir, 'mods'), path.join(dataDir, 'mcp', 'included-mods')]) { try { src = src || fs.readFileSync(path.join(d, id + '.js'), 'utf8'); } catch { /* next */ } } out += `\n\n## Source of ${id}\n` + (src ? '```js\n' + src + '\n```' : 'There is no mod with that id.'); }
      return { text: out };
    },
    save_mod({ source, project, media }, live) {
      const m = modHeader(String(source || ''));
      if (!m) throw fail('That is not a mod package: it must start with the /* @mindview-mod { ...JSON... } */ header (id of lowercase letters, digits and dashes) and then call Mindview.mod(api => { ... }).');
      if (!/Mindview\.mod\s*\(/.test(source)) throw fail('The file must call Mindview.mod(api => { ... }).');
      try { new Function('Mindview', source); } catch (e) { throw fail('The mod has a syntax error, so it was not saved: ' + e.message); }
      const pid = project ? find(project) : null;
      fs.mkdirSync(path.join(dataDir, 'mods'), { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'mods', m.id + '.js'), source);
      for (const f of Array.isArray(media) ? media.slice(0, 8) : []) { // the mod page's example pictures
        const name = String(f && f.name || ''); if (!/^[\w.-]+\.(png|jpe?g|gif|webp)$/i.test(name)) throw fail('Media names must be plain file names ending in .png, .jpg, .gif or .webp.');
        const dir = path.join(dataDir, 'mods', m.id); fs.mkdirSync(dir, { recursive: true });
        if (f.base64) fs.writeFileSync(path.join(dir, name), Buffer.from(String(f.base64), 'base64'));
        else if (f.path && fs.existsSync(String(f.path))) fs.copyFileSync(String(f.path), path.join(dir, name));
        else throw fail('Each media item needs base64 content or a path to an existing file.');
      }
      if (!live) { // Mindview is closed: switch it on in the settings file
        const sf = path.join(dataDir, 'settings.json'); let st = {}; try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { /* new */ }
        st.mods = st.mods || {}; st.mods.global = st.mods.global || []; st.mods.projects = st.mods.projects || {};
        if (m.kind === 'content' && pid) { const d = load(pid); d.mods = [...new Set([...(d.mods || []), m.id])]; save(pid, d); }
        else if (pid) st.mods.projects[pid] = [...new Set([...(st.mods.projects[pid] || []), m.id])];
        else st.mods.global = [...new Set([...st.mods.global, m.id])];
        fs.writeFileSync(sf, JSON.stringify(st, null, 1));
      }
      return { text: `Saved the mod "${m.name}" (${m.id}) and switched it on ${pid ? 'for this project' : 'for all projects'}.`, mod: { id: m.id, project: pid } };
    },
    set_mod({ id: mod, project, on }, live) {
      if (typeof on !== 'boolean') throw fail('Give `on` as true or false.');
      const pid = find(project), all = installed(), m = all.get(String(mod || ''));
      if (!m) throw fail(`No mod "${mod}" is installed. Installed: ${[...all.values()].filter(x => !isTheme(x)).map(x => x.id).join(', ')}.`);
      if (isTheme(m)) throw fail('That is a theme. The user chooses themes in Mindview.');
      const d = load(pid), was = modOn(pid, d, m.id), text = `${m.name} (${m.id}) is ${was === on ? 'already ' : ''}${on ? 'on' : 'off'} for "${d.name || pid}".`;
      if (was === on) return { text };
      const mods = (d.mods || []).filter(x => x !== m.id), needs = (d.requires || []).filter(r => !r || r.id !== m.id); // a content mod is part of the project itself
      if (on && m.kind === 'content') mods.push(m.id);
      const before = JSON.stringify([d.mods || [], d.requires || []]);
      if (mods.length) d.mods = mods; else delete d.mods;
      if (needs.length) d.requires = needs; else delete d.requires;
      const changed = JSON.stringify([d.mods || [], d.requires || []]) !== before; if (changed) save(pid, d);
      const flip = { id: m.id, name: m.name, kind: m.kind, project: pid, on };
      if (!live) { // Mindview is closed: the switch goes in the settings file
        const sf = path.join(dataDir, 'settings.json'); let st = {}; try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { /* new */ }
        st.mods = switchMod(st.mods, flip); fs.writeFileSync(sf, JSON.stringify(st, null, 1));
      }
      return { text, flip, changed: changed ? pid : undefined };
    },
    requests({ done }) {
      const f = path.join(dataDir, 'mcp', 'requests.json'); let list = []; try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* none */ }
      const finished = (done || []).filter(d => d && list.some(r => r.id === d.id));
      if (finished.length) { list = list.filter(r => !finished.some(d => d.id === r.id)); fs.writeFileSync(f, JSON.stringify(list, null, 1)); }
      const text = list.length ? `${list.length} request${list.length > 1 ? 's' : ''} waiting. Carry each out with the mindview tools (to change Mindview itself rather than notes, write a mod: mod_guide, then save_mod), then call requests again with done.\n\n` +
        list.map(r => `Request ${r.id}, in project "${r.projectName}" (id: ${r.project}).\nThey pointed at ${r.pointed}\nInstruction: ${r.instruction}`).join('\n\n') : 'No requests are waiting.';
      return { text: (finished.length ? `Marked ${finished.length} done. ` : '') + text, requestsDone: finished };
    },
    screenshot({ project, note: nid, section, zoom, width, height }) {
      const id = find(project), d = load(id), px = (v, or) => (Number(v) > 0 ? Math.round(Math.min(3000, Math.max(300, Number(v)))) : or);
      if (nid && section) throw fail('Give a note or a section, not both.');
      if (nid) need(d, nid);
      const sec = section ? secOf(d, section) : undefined, what = nid ? `"${first(d.nodes[nid].text) || '(untitled)'}" in "${d.name || id}"` : sec ? `the section "${d.sections[sec].label || '(no label)'}" in "${d.name || id}"` : `"${d.name || id}"`;
      return { text: `This is ${what}.`, shot: { project: id, note: nid || undefined, section: sec, zoom: Number(zoom) > 0 ? Math.min(16, Math.max(0.12, Number(zoom))) : undefined, width: px(width, 1400), height: px(height, 900) } };
    },
    show_note({ project, note: nid }) {
      const id = find(project), d = load(id); need(d, nid);
      return { text: `Showing "${first(d.nodes[nid].text)}" in Mindview.`, show: { project: id, note: nid }, offline: 'Mindview is not open, so there is nothing to show it in. Open Mindview and try again.' };
    },
  };
  return { call(tool, args, live) { if (!run[tool]) throw fail(`Unknown tool "${tool}".`); return run[tool](args || {}, live); } };
}

module.exports = { TOOLS, VERSION, makeOps, switchMod, answer, shotAnswer, drawClosed };

// what the app or makeOps gave back, as MCP content
function answer(r) { return { content: [...(r.image ? [{ type: 'image', data: r.image, mimeType: 'image/png' }] : []), { type: 'text', text: r.text }], isError: !!r.error }; }

// a taken picture ({ png, zoom, small, cut }, from takeShot in main.js) and what to say with it
function shotAnswer(text, s) {
  const extra = [];
  if (s.small) extra.push(`${s.small} note${s.small > 1 ? 's are' : ' is'} too small to read here, as in Mindview at this zoom: ask for a section or a note to see more`);
  if (s.cut) extra.push(`${s.cut} note${s.cut > 1 ? 's run' : ' runs'} past the edge: a larger width or height, or a smaller zoom, shows more`);
  return { text: `${text} Zoom ${s.zoom}.${extra.map(t => ' ' + t + '.').join('')}`, image: s.png };
}
// Mindview is closed: start it only to draw this one picture. No window shows, it changes nothing, and it ends by itself (main.js, drawOnly).
async function drawClosed(dataDir, shot) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'mindview-')), job = path.join(dir, 'job.json'), out = path.join(dir, 'out.json');
  try {
    fs.writeFileSync(job, JSON.stringify({ shot, out, userData: path.join(dir, 'data') }));
    const env = { ...process.env, MINDVIEW_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
    const args = [...(process.env.MINDVIEW_APP ? [process.env.MINDVIEW_APP] : []), '--mindview-draw=' + job]; // MINDVIEW_APP: for tests, the source folder
    await new Promise((done, no) => {
      const child = require('child_process').spawn(process.execPath, args, { env, stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(() => child.kill(), 40000);
      child.on('error', e => { clearTimeout(timer); no(e); }); child.on('exit', () => { clearTimeout(timer); done(); });
    });
    let r = null; try { r = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* it ended without a picture */ }
    if (!r || r.error) throw new Error(r ? r.error : 'the picture could not be drawn.');
    return r;
  } finally { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the system clears its temporary folder */ } }
}

/* ---------------- the stdio server ---------------- */

if (require.main === module) {
  const dataDir = process.env.MINDVIEW_DATA || path.resolve(__dirname, '..');
  const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
  // The app keeps this file, the mod guide and the included mods beside the data. An update put in place while Mindview
  // closes would leave them old until it is opened, so they are brought in step here from the installed app itself.
  process.noAsar = true; // app.asar is read as the plain file it is
  const appFile = path.join(path.dirname(process.execPath), 'resources', 'app.asar');
  function syncWithApp() {
    if (!fs.existsSync(appFile)) return; // running from source
    const buf = fs.readFileSync(appFile), base = 8 + buf.readUInt32LE(4), tree = JSON.parse(buf.toString('utf8', 16, 16 + buf.readUInt32LE(12)));
    const src = tree.files.src.files, mods = src.mods.files, here = path.dirname(__filename);
    const read = f => { const at = base + Number(f.offset); if (!(at + f.size <= buf.length)) throw new Error('app.asar is not complete'); return buf.subarray(at, at + f.size); };
    const want = [[path.join(here, 'mod-guide.md'), mods['HOW-TO-WRITE-A-MOD.md']], ...Object.keys(mods).filter(f => f.endsWith('.js')).map(f => [path.join(here, 'included-mods', f), mods[f]]), [__filename, src['mcp-server.js']]].map(([to, f]) => [to, read(f)]);
    fs.mkdirSync(path.join(here, 'included-mods'), { recursive: true });
    for (const [to, data] of want) { let old = null; try { old = fs.readFileSync(to); } catch { /* new */ } if (!old || !old.equals(data)) { fs.writeFileSync(to + '.new', data); fs.renameSync(to + '.new', to); } }
    for (const f of fs.readdirSync(path.join(here, 'included-mods'))) if (f.endsWith('.js') && !mods[f]) fs.rmSync(path.join(here, 'included-mods', f), { force: true });
  }
  // An update of Mindview replaces this file while AI apps keep this process running: it then goes on with the new
  // tools and tells the AI app, so nobody has to restart it to see them.
  let now = { TOOLS, makeOps, answer, shotAnswer, drawClosed }, ops = makeOps(dataDir), running = null;
  function reload(tell) {
    try {
      const source = fs.readFileSync(__filename, 'utf8'); if (source === running) return;
      delete require.cache[__filename]; const next = require(__filename);
      if (!Array.isArray(next.TOOLS) || !next.makeOps || !next.answer || !next.shotAnswer || !next.drawClosed) return;
      ops = next.makeOps(dataDir); now = next; running = source;
      if (tell) send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    } catch { /* half written: the next change brings it */ }
  }
  function step(tell, again) { try { syncWithApp(); } catch (e) { if (again) setTimeout(() => step(tell), 3000).unref(); else process.stderr.write('mindview: ' + e.message + '\n'); } reload(tell); }
  step(false, true);
  fs.watchFile(__filename, { interval: 3000, persistent: false }, () => reload(true));
  fs.watchFile(appFile, { interval: 3000, persistent: false }, () => step(true, true));
  // is Mindview open? then let it do the work, so what is on screen and what is on disk stay the same
  const viaApp = (tool, args) => new Promise(resolve => {
    let live; try { live = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp', 'live.json'), 'utf8')); } catch { return resolve(null); }
    const body = JSON.stringify({ tool, args });
    const req = http.request({ host: '127.0.0.1', port: live.port, method: 'POST', path: '/', timeout: 40000, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-mindview': live.token } }, res => {
      let s = ''; res.setEncoding('utf8'); res.on('data', c => { s += c; }); res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(s) : null); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => resolve(null)); req.end(body);
  });
  async function callTool(name, args) {
    try {
      const live = await viaApp(name, args);
      if (live) return now.answer(live);
      const r = ops.call(name, args);
      if (r.shot) return now.answer(now.shotAnswer(r.text, await now.drawClosed(dataDir, r.shot)));
      return now.answer({ text: r.offline || r.text, error: !!r.offline });
    } catch (e) { return { content: [{ type: 'text', text: e.expected ? e.message : 'Mindview could not do that: ' + e.message }], isError: true }; }
  }
  const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
  async function handle(m) {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return;
    const reply = result => { if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result }); };
    if (m.method === 'initialize') return reply({ protocolVersion: PROTOCOLS.includes(m.params && m.params.protocolVersion) ? m.params.protocolVersion : PROTOCOLS[0], capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'mindview', title: 'Mindview', version: VERSION },
      instructions: 'Mindview is a canvas of notes arranged as trees. Each note has a short title and an optional longer description. Read a project before changing it, and use the note ids shown in brackets.' });
    if (m.method === 'ping') return reply({});
    if (m.method === 'tools/list') return reply({ tools: now.TOOLS });
    if (m.method === 'tools/call') return reply(await callTool(m.params && m.params.name, m.params && m.params.arguments));
    if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found: ' + m.method } });
  }
  let buf = '', chain = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const text = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!text) continue;
      let m; try { m = JSON.parse(text); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      chain = chain.then(() => handle(m)).catch(e => process.stderr.write(String(e && e.stack || e) + '\n'));
    }
  });
  process.stdin.on('end', () => chain.then(() => process.exit(0)));
}
