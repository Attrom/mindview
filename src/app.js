'use strict';

/* =========================================================
   The Phone Calls · Notes — a tree of notes on a canvas
   ========================================================= */

const COLORS = [
  { key: 'none',   name: 'Plain',  dark: null,      light: null },
  { key: 'amber',  name: 'Amber',  dark: '#e8b04b', light: '#d1961f' },
  { key: 'red',    name: 'Red',    dark: '#ef4444', light: '#dc2626' },
  { key: 'pink',   name: 'Pink',   dark: '#e07ab0', light: '#cc5592' },
  { key: 'violet', name: 'Violet', dark: '#9d86f0', light: '#7a5fe0' },
  { key: 'blue',   name: 'Blue',   dark: '#5b9cf0', light: '#3a7fdc' },
  { key: 'teal',   name: 'Teal',   dark: '#3ec1b5', light: '#1fa094' },
  { key: 'green',  name: 'Green',  dark: '#7dc36b', light: '#55a443' },
];
const SIZES = ['sm', 'md', 'lg'];
const GAP_X = 70, GAP_Y = 16, ROOT_GAP = 56;
const MIN_K = 0.12, MAX_K = 16; // deep levels are tiny: focusing one zooms far in

const host = window.desktop || null;
if (host) document.body.classList.add("desktop");

/* ---------------- storage: one file per project ---------------- */
// In the desktop app this goes to projects\<id>.json; in a plain browser it uses localStorage.
const store = host ? {
  list: () => host.listProjects(),
  load: id => host.load(id),
  save: (id, t) => host.save(id, t),
  saveSync: (id, t) => host.saveSync(id, t),
  create: name => host.createProject(name),
  remove: id => host.deleteProject(id),
  archived: () => host.listArchived(),
  archive: id => host.archiveProject(id),
  restore: id => host.restoreProject(id),
  settings: () => host.getSettings() || {},
  setSettings: patch => host.setSettings(patch),
} : (() => {
  const key = id => 'nc-project:' + id, akey = id => 'nc-archive:' + id;
  const move = (from, to) => { const t = localStorage.getItem(from); if (t === null || localStorage.getItem(to) !== null) return false; localStorage.setItem(to, t); localStorage.removeItem(from); return true; };
  const S = () => JSON.parse(localStorage.getItem('nc-settings') || '{}');
  const api = {
    list(prefix = 'nc-project:') {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k.startsWith(prefix)) continue;
        try { const d = JSON.parse(localStorage.getItem(k)); const id = k.slice(prefix.length); out.push({ id, name: d.name || id, notes: Object.keys(d.nodes || {}).length, updated: d.updated || 0 }); } catch {}
      }
      return out.sort((a, b) => b.updated - a.updated);
    },
    load: id => localStorage.getItem(key(id)),
    save: async (id, t) => localStorage.setItem(key(id), t),
    saveSync: (id, t) => localStorage.setItem(key(id), t),
    create(name) {
      let base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project', id = base, i = 2;
      while (localStorage.getItem(key(id)) || localStorage.getItem(akey(id))) id = `${base}-${i++}`;
      localStorage.setItem(key(id), JSON.stringify({ version: 1, name, view: { x: 0, y: 0, k: 1 }, nodes: {} }));
      return id;
    },
    remove: id => { localStorage.removeItem(key(id)); return true; },
    archived: () => api.list('nc-archive:'),
    archive: id => move(key(id), akey(id)),
    restore: id => move(akey(id), key(id)),
    settings: S,
    setSettings: patch => localStorage.setItem('nc-settings', JSON.stringify(Object.assign(S(), patch))),
  };
  const legacy = localStorage.getItem('phonecalls-board'); // older single-board preview data
  if (legacy && !api.list().length) {
    const d = JSON.parse(legacy); d.name = d.name || 'The Phone Calls';
    localStorage.setItem(key('the-phone-calls'), JSON.stringify(d));
    localStorage.removeItem('phonecalls-board');
  }
  return api;
})();
const settings = store.settings();
let uiTheme = settings.theme === 'light' ? 'light' : 'dark';
let currentId = null;

/* ---------------- state ---------------- */

let doc = { version: 1, theme: 'dark', view: { x: 0, y: 0, k: 1 }, nodes: {}, sections: {} };
let selectedId = null;
let editingId = null;
const multi = new Set(); // notes picked together with the selection rectangle
let nodeMenuFor = null; // note whose right-click menu is open (its size/colour bar shows with it)
let freshId = null;          // note just created; deleted if left empty
const sizeCache = {};        // id -> {w,h}
const els = {};              // id -> element
const undoStack = [], redoStack = [];

const $ = s => document.querySelector(s);
const viewport = $('#viewport'), world = $('#world'), nodesLayer = $('#nodes');
const edgesSvg = $('#edges'), grid = $('#grid'), sectionsLayer = $('#sections');
const toolbar = $('#node-toolbar');

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const N = id => doc.nodes[id];
const all = () => Object.values(doc.nodes);
// While one of the big jobs runs (a redraw, a layout, a zoom step) the tree is looked up through an index built once
// for that job, instead of searching every note again for each question. It lives only for the length of the job;
// anything that adds, removes or re-parents notes calls touch() so a job in progress rebuilds it.
let idx = null;
const bySpot = (a, b) => a.y - b.y || a.x - b.x;
function treeIndex() {
  if (idx.kids) return idx;
  const kids = new Map(), roots = [];
  for (const id in doc.nodes) { const n = doc.nodes[id]; if (n.parentId && doc.nodes[n.parentId]) { const a = kids.get(n.parentId); if (a) a.push(n); else kids.set(n.parentId, [n]); } else roots.push(n); }
  for (const a of kids.values()) a.sort(bySpot);
  idx.kids = kids; idx.roots = roots; idx.depth = new Map(); idx.count = new Map(); idx.jumps = null;
  return idx;
}
const touch = () => { if (idx) idx = {}; };
const NONE = Object.freeze([]);
function indexed(fn) { return function (...a) { if (idx) return fn.apply(this, a); idx = {}; try { return fn.apply(this, a); } finally { idx = null; } }; }
const childrenOf = id => (idx ? (treeIndex().kids.get(id) || NONE).slice() : all().filter(n => n.parentId === id).sort(bySpot));
const hasKids = id => (idx ? treeIndex().kids.has(id) : all().some(o => o.parentId === id));
const roots = () => (idx ? treeIndex().roots.slice() : all().filter(n => !n.parentId || !N(n.parentId)));
// how many notes hang under this one
function countUnder(id) {
  if (!idx) return descendants(id).length;
  const t = treeIndex(); let c = t.count.get(id);
  if (c === undefined) { c = 0; for (const k of t.kids.get(id) || NONE) c += 1 + countUnder(k.id); t.count.set(id, c); }
  return c;
}
// a note with a link attached is blue unless it was given a colour (or set to plain) by hand; blue is not in the note picker
const colorKey = n => (n.url && !n.linkPlain && (!n.color || n.color === 'none')) ? 'blue' : n.color;
const paintNote = (n, c) => { if (c === 'blue' && !n.url) return; if (c !== 'blue') delete n.preLink; n.color = c === 'blue' ? 'none' : c; if (c === 'none' && n.url) n.linkPlain = true; else delete n.linkPlain; }; // blue = the link's own colour
const colorOf = n => {
  const c = COLORS.find(c => c.key === colorKey(n));
  return c ? c[uiTheme] : null;
};
function descendants(id, out = []) {
  for (const c of childrenOf(id)) { out.push(c.id); descendants(c.id, out); }
  return out;
}
/* ---- zoom-based unfolding: deeper levels appear as you zoom in ---- */
function depthOf(n) {
  if (idx) {
    const m = treeIndex().depth; let d = m.get(n.id);
    if (d === undefined) { const p = n.parentId && N(n.parentId); d = p ? Math.min(99, depthOf(p) + 1) : 0; m.set(n.id, d); }
    return d;
  }
  let d = 0, p = n.parentId && N(n.parentId);
  while (p && d < 99) { d++; p = p.parentId && N(p.parentId); }
  return d;
}
// a level unfolds once its text is big enough to read; before that its parent shows a +N badge.
// Roots and their children always show.
const READ_PX = 8.5; // smallest text worth showing, in screen pixels
// on-screen font size of a tree note at depth d and zoom k (same rules as computeScales)
function levelScreenPx(d, k) {
  let font = 0;
  for (let i = 0; i <= d; i++) {
    const cls = treeClass(i);
    let f = TREE_PX(i) * (k >= 1 ? 1 : Math.min(6, Math.pow(k, SHRINK[cls] - 1)));
    if (i) f = Math.max(Math.min(f, font * CHILD_RATIO), Math.min(MIN_FONT, font * CHILD_RATIO));
    font = f;
  }
  return font * k;
}
const textZoomCache = [];
function textZoom(d) { // zoom at which depth d becomes readable
  if (textZoomCache[d] !== undefined) return textZoomCache[d];
  let lo = 0.01, hi = 50;
  if (levelScreenPx(d, lo) >= READ_PX) hi = lo;
  for (let i = 0; i < 50 && hi - lo > 1e-4; i++) { const m = (lo + hi) / 2; if (levelScreenPx(d, m) >= READ_PX) hi = m; else lo = m; }
  return (textZoomCache[d] = hi);
}
const revealZoom = d => (d <= 1 ? 0 : textZoom(d)); // a level unfolds once its own text is readable; until then its parent shows +N
const startZoom = d => (d <= 1 ? 0 : revealZoom(d) * 0.95); // short unfold, no long half-faded stage
const fullZoom = d => (d <= 1 ? 0 : revealZoom(d));
let forcedDepth = null;
function levelP(d, k = doc.view.k) {
  if (forcedDepth !== null) return d <= forcedDepth ? 1 : 0;
  if (d <= 1) return 1;
  const a = startZoom(d), b = fullZoom(d);
  return Math.min(1, Math.max(0, (k - a) / (b - a)));
}
const maxDepthAt = k => { let d = 1; while (d < 60 && k > startZoom(d + 1)) d++; return d; };
const maxDepth = () => (forcedDepth !== null ? forcedDepth : maxDepthAt(doc.view.k));
let lastPointer = null; // where the cursor is, so zooming keeps that spot steady
// A note in focus (focusBranch) shows just its children; their own children stay folded behind the +N badge
// until that child is clicked (focusOpen). Selecting something else ends it; zooming by hand does not.
let focusId = null; const focusOpen = new Set();
let focusScroll = 0, focusScrollGoal = 0, focusScrollRaf = 0; // screen px the focused note's children are scrolled by
// how unfolded the children of n are (0..1)
/* pinned notes (click the description mark): n.pin = true keeps the note's description open inside it. Nothing else changes:
   the note sizes, folds and moves like any other, and the layout simply gives it the room it takes. */
// right-click the + of a note: its children fold away behind +N at every zoom until it is right-clicked again.
// Kept per person in the file (doc.folds), never sent to others by live sync.
const foldedByHand = id => !!(doc.folds && doc.folds.includes(id));
function toggleFold(id) {
  const n = N(id); if (!n || !childrenOf(id).length) return false;
  const on = !foldedByHand(id);
  doc.folds = (doc.folds || []).filter(f => f !== id && N(f));
  if (on) doc.folds.push(id);
  if (!doc.folds.length) delete doc.folds;
  if (on && selectedId && selectedId !== id && isAncestor(id, selectedId)) select(id); // what was selected just folded away
  // the notes shrink into the +N as they slide to it (folding), or grow out of it as they slide back (unfolding)
  clearTimeout(foldTimer); folding.clear();
  const under = descendants(id).filter(c => els[c] && (on ? !goneNow.has(c) && !els[c].classList.contains('zhide') : true));
  for (const c of under) folding.add(c);
  render(); relayout(); scheduleSave();
  if (on) foldTimer = setTimeout(() => { folding.clear(); render(); sweepGone(); }, 400);
  else { for (const c of under) if (els[c]) els[c].getBoundingClientRect(); requestAnimationFrame(() => requestAnimationFrame(() => { folding.clear(); for (const c of under) if (els[c]) els[c].classList.remove('folding'); })); }
  return true;
}
const folding = new Set(); let foldTimer = 0;
function kidsP(n) {
  if (doc.folds) for (let m = n, g = 0; m && g < 60; g++, m = m.parentId && N(m.parentId)) if (doc.folds.includes(m.id)) return 0; // folded here or above
  const d = depthOf(n) + 1;
  if (forcedDepth !== null || !focusId || !N(focusId)) return levelP(d);
  const fd = depthOf(N(focusId));
  if (d <= fd + 1) return levelP(d);
  return d === fd + 2 && focusOpen.has(n.id) ? 1 : 0;
}
const pOf = n => (n.parentId && N(n.parentId) ? kidsP(N(n.parentId)) : levelP(0));
const foldedAway = n => pOf(n) < 1; // levels only show once fully unfolded
const isHidden = n => foldedAway(n) || inShut(n);
const kidsHidden = n => kidsP(n) <= 0;
function clearFocus() {
  if (!focusId) return;
  focusId = null; focusOpen.clear(); lastDepth = -1; focusScroll = focusScrollGoal = 0;
  render(); relayout();
}
function isAncestor(a, b) { // is a an ancestor of b?
  let p = N(b) && N(b).parentId;
  while (p) { if (p === a) return true; p = N(p) && N(p).parentId; }
  return false;
}
// The selected note's description opens in a frame that grows out of the note, to the right and down. The layout leaves
// that much room (room) after the note: what sits below it moves down and its children move right, nothing else moves.
let room = null, roomRaf = 0;
const NOSIZE = { w: 160, h: 40 };
const size = id => sizeCache[id] || NOSIZE;
function setRoom(id, w, h) {
  if (room ? room.id === id && Math.abs(room.w - w) < 0.5 && Math.abs(room.h - h) < 0.5 : !id) return;
  room = id ? { id, w, h } : null;
  cancelAnimationFrame(roomRaf);
  roomRaf = requestAnimationFrame(() => { if (!dragState && !viewAnimating) relayout(); else drawEdges(); });
}
const shellSteady = () => bodyShell && bodyShell.isConnected && !bodyShell.classList.contains('opening') && !bodyShell.classList.contains('closing');

/* ---------------- persistence ---------------- */

function serialize() {
  if (typeof computeRequires === 'function' && modMetas) { const r = computeRequires(); if (r.length) doc.requires = r; else delete doc.requires; }
  return JSON.stringify({ ...doc, nodes: canonNodes(), sections: canonSections() }, null, 1);
}

let migrated = false; const wasFolded = [];
function load(id) {
  let text = null;
  try { text = store.load(id); } catch {}
  if (text) {
    try {
      const d = JSON.parse(text);
      if (d && d.nodes) doc = Object.assign(doc, d);
    } catch (e) { console.error('Could not read board', e); }
  }
  normalizeDoc();
}
function normalizeDoc() {
  doc.view = doc.view || { x: 0, y: 0, k: 1 };
  if (!doc.sections || typeof doc.sections !== 'object') doc.sections = {};
  for (const sec of Object.values(doc.sections)) {
    for (const k of ['x', 'y', 'w', 'h']) sec[k] = Number(sec[k]) || 0;
    sec.label = sec.label || ''; sec.color = sec.color || 'none';
  }
  for (const n of all()) {
    n.size = SIZES.includes(n.size) ? n.size : 'md';
    n.text = n.text || '';
    if (n.table) { const t = n.table, rows = Array.isArray(t.rows) ? t.rows.filter(Array.isArray) : [], w = Math.max(0, ...rows.map(r => r.length)); if (w) n.table = { ...t, rows: rows.map(r => Array.from({ length: w }, (_, i) => (r[i] == null ? '' : String(r[i])))) }; else delete n.table; }
    if (n.width && !(n.width > 0)) delete n.width;
    if (n.pin) n.pin = true; else delete n.pin; // older files kept a place and a size here
    if ('collapsed' in n) { if (n.collapsed) wasFolded.push(n.id); delete n.collapsed; migrated = true; } // folding is now driven by zoom
  }
  doc.links = Array.isArray(doc.links) ? doc.links.filter(L => N(L.a) && N(L.b) && L.a !== L.b) : [];
}
// notes under the same parent all share one size (the largest one among them)
const RANK = { sm: 0, md: 1, lg: 2 };
function unifySiblingSizes() {
  const groups = {};
  for (const n of all()) if (n.parentId && N(n.parentId)) (groups[n.parentId] = groups[n.parentId] || []).push(n);
  for (const g of Object.values(groups)) {
    const top = g.reduce((a, n) => (RANK[n.size] > RANK[a] ? n.size : a), 'sm');
    for (const n of g) n.size = top;
  }
}
const siblingsOf = n => (n.parentId && N(n.parentId) ? all().filter(o => o.parentId === n.parentId) : [n]);

let saveTimer = null, liveHold = 0, liveState = null;
const saveState = $('#save-state');
function scheduleSave() {
  saveState.textContent = 'Saving…'; saveState.className = 'save-state saving';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 350);
}
async function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (liveHold) { saveTimer = setTimeout(saveNow, 200); return; } // the others' changes are being combined with this
  try {
    if (!currentId) return;
    doc.updated = Date.now();
    await store.save(currentId, serialize());
    saveState.textContent = 'Saved'; saveState.className = 'save-state';
  } catch (e) {
    console.error(e);
    saveState.textContent = 'Not saved!'; saveState.className = 'save-state error';
  }
}
window.addEventListener('beforeunload', () => {
  if (editingId) commitEdit();
  if (editingSection) finishSectionLabel(true);
  if (currentId) store.saveSync(currentId, serialize());
});

/* ---------------- history ---------------- */

function snapshot() { return JSON.stringify({ n: canonNodes(), l: doc.links || [], s: canonSections() }); }
function checkpoint() {
  undoStack.push(snapshot());
  if (undoStack.length > 300) undoStack.shift();
  redoStack.length = 0;
}
function restore(from, to) {
  if (!from.length) return;
  if (editingId) finishEditing(false);
  to.push(snapshot());
  if (editingSection) finishSectionLabel(false);
  const snap = JSON.parse(from.pop());
  spreadReset();
  if (snap && snap.n) { doc.nodes = snap.n; doc.links = snap.l || []; doc.sections = snap.s || {}; } else doc.nodes = snap;
  touch();
  if (selectedId && !N(selectedId)) selectedId = null;
  if (selectedLink && !linkById(selectedLink)) selectedLink = null;
  if (selectedSection && !SEC(selectedSection)) selectedSection = null;
  render(); fromCanon(); render(); scheduleSave();
}
const undo = () => restore(undoStack, redoStack);
const redo = () => restore(redoStack, undoStack);

/* ---------------- snapping while dragging ---------------- */
// Ctrl held: the note lands on the grid (the dots). Otherwise it lines up with the notes it is connected to when close.
const GRID = 24;
function snapMove(d, ox, oy, onGrid) {
  const s0 = d.start[d.id], sz = size(d.id), guides = [];
  let nx = s0.x + ox, ny = s0.y + oy;
  if (onGrid) return { x: Math.round((nx + sz.w / 2) / GRID) * GRID - sz.w / 2 - s0.x, y: Math.round((ny + sz.h / 2) / GRID) * GRID - sz.h / 2 - s0.y, guides }; // the note's centre lands on a grid point
  const me = N(d.id), th = 8 / view().k;
  const linked = new Set([me.parentId, ...childrenOf(d.id).map(c => c.id), ...doc.links.flatMap(L => L.a === d.id ? [L.b] : L.b === d.id ? [L.a] : [])]);
  let bx = null, by = null;
  for (const id of linked) {
    const c = N(id); if (!c || d.exclude.has(id) || !els[id] || els[id].classList.contains('zhide')) continue;
    const cs = size(id);
    for (const [t, line] of [[c.y + cs.h / 2 - sz.h / 2, 'mid'], [c.y, 'top'], [c.y + cs.h - sz.h, 'bottom']]) { const dd = Math.abs(ny - t); if (dd < th && (!by || dd < by.dd)) by = { dd, t, c, cs, line }; }
    for (const [t, line] of [[c.x + cs.w / 2 - sz.w / 2, 'mid'], [c.x, 'left'], [c.x + cs.w - sz.w, 'right']]) { const dd = Math.abs(nx - t); if (dd < th && (!bx || dd < bx.dd)) bx = { dd, t, c, cs, line }; }
  }
  if (by) { ny = by.t; const y = by.line === 'mid' ? ny + sz.h / 2 : by.line === 'top' ? ny : ny + sz.h; guides.push(`M${Math.min(nx, by.c.x)} ${y}H${Math.max(nx + sz.w, by.c.x + by.cs.w)}`); }
  if (bx) { nx = bx.t; const x = bx.line === 'mid' ? nx + sz.w / 2 : bx.line === 'left' ? nx : nx + sz.w; guides.push(`M${x} ${Math.min(ny, bx.c.y)}V${Math.max(ny + sz.h, bx.c.y + bx.cs.h)}`); }
  return { x: nx - s0.x, y: ny - s0.y, guides };
}

/* ---------------- view transform ---------------- */

const view = () => doc.view;
function paintView() {
  const { x, y, k } = view();
  world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
  world.style.setProperty('--k', k);
  const g = 24 * k;
  grid.style.backgroundSize = `${g}px ${g}px`;
  grid.style.backgroundPosition = `${x}px ${y}px`;
  grid.style.opacity = k < 0.35 ? 0 : 1;
  $('#z-level').textContent = Math.round(k * 100) + '%';
}
let lastK = null, lastDepth = null, inZoomUpdate = false;
function applyView() {
  paintView();
  if (view().k !== lastK && !inZoomUpdate) {
    inZoomUpdate = true;
    try { onZoomChange(); } finally { inZoomUpdate = false; }
    lastK = view().k;
    paintView();
  } else if (cullAt && (Math.abs(view().x - cullAt.x) > CULL_PAD / 2 || Math.abs(view().y - cullAt.y) > CULL_PAD / 2)) drawEdges(); // moved far: other notes and lines come into reach
  positionToolbar();
  positionLinkToolbar();
  paintRootMarkers();
  positionSectionToolbar();
}

/* ---- readable at any zoom: notes shrink slower than the canvas,
        and a note is never bigger than its parent ---- */
const BASE_PX = { sm: 13.5, md: 16, lg: 21 };
const SHRINK = { sm: 0.5, md: 0.38, lg: 0.28 }; // 1 = shrinks with the canvas, 0 = never shrinks
const CHILD_RATIO = 0.82, MIN_FONT = 7;
// a tree's root keeps its own S/M/L size; each level below is a little smaller than its parent
const rootSize = s => (BASE_PX[s] ? s : 'md');
const TREE_PX = (d, rs) => Math.max(8, BASE_PX[rootSize(rs)] * Math.pow(CHILD_RATIO, d));
const treeClass = (d, rs) => ['sm', 'md', 'lg'][Math.max(0, RANK[rootSize(rs)] - d)];
const rootOf = n => { let r = n, g = 0; while (r.parentId && N(r.parentId) && g++ < 99) r = N(r.parentId); return r; };
const isTree = n => !!(n.parentId && N(n.parentId)) || hasKids(n.id);
const isChild = n => !!(n && n.parentId && N(n.parentId)); // placed by its tree; roots and free notes are placed by hand
function classOf(n, hasKids) {
  const inTree = (n.parentId && N(n.parentId)) || hasKids;
  return inTree ? treeClass(depthOf(n), rootOf(n).size) : n.size;
}
const CHIP = 0.55; // a note too small to read shrinks to a small chip
function computeScales(k, chips) {
  const kids = {};
  for (const n of all()) { const pid = n.parentId && N(n.parentId) ? n.parentId : '_'; (kids[pid] = kids[pid] || []).push(n); }
  const out = {};
  const grow = cls => (k >= 1 ? 1 : Math.min(6, Math.pow(k, SHRINK[cls] - 1)));
  const visit = (n, parentFont, d, rs) => {
    const inTree = d > 0 || (kids[n.id] || []).length > 0;
    const cls = inTree ? treeClass(d, rs) : n.size;
    let font = (inTree ? TREE_PX(d, rs) : BASE_PX[cls]) * grow(cls);
    if (parentFont) font = Math.max(Math.min(font, parentFont * CHILD_RATIO), Math.min(MIN_FONT, parentFont * CHILD_RATIO));
    const chip = font * k < READ_PX * 0.9 && n.id !== editingId && n.id !== freshId;
    if (chip && chips) chips.add(n.id);
    out[n.id] = font / BASE_PX[cls] * (chip ? CHIP : 1);
    if (d < 60) for (const c of kids[n.id] || []) visit(c, font, d + 1, rs);
  };
  for (const r of kids['_'] || []) visit(r, 0, 0, r.size);
  return out;
}
const scaleNow = {}, chipNow = new Set();
// set each note's size for zoom k; returns ids whose size changed noticeably
let scaleK = 1; // the zoom the notes are sized for now
function applyScales(k, exact) {
  scaleK = k;
  chipNow.clear();
  const changed = [], sc = computeScales(k, chipNow);
  for (const id in sc) {
    const el = els[id]; if (!el) continue;
    const old = scaleNow[id];
    if (old === undefined || exact ? old !== sc[id] : Math.abs(sc[id] / old - 1) > 0.008) {
      scaleNow[id] = sc[id]; if (goneNow.has(id)) ; else el.style.setProperty('--s', sc[id].toFixed(4)); changed.push(id);
    }
  }
  paintText();
  return changed;
}
// too small to read: the words go
function paintText() {
  for (const id in els) if (!goneNow.has(id)) els[id].classList.toggle('notext', chipNow.has(id));
}
function paintLevels() {
  for (const n of all()) {
    const el = els[n.id]; if (!el) continue;
    const pinned = n.id === editingId || n.id === freshId || folding.has(n.id);
    const pv = pinned ? 1 : isHidden(n) ? 0 : 1; // a level pops in once fully unfolded (no half-faded stage)
    if (goneNow.has(n.id)) continue; // off the page
    el.style.setProperty('--p', pv);
    el.classList.toggle('zhide', pv <= 0);
  }
}
let gestureAnchor = null, gestureTimer = null;
// runs on every zoom change: fade levels in/out, resize notes, reflow the tree
function onZoomChange() {
  const k = view().k;
  const md = maxDepthAt(k) * 2 + (levelP(maxDepthAt(k), k) >= 1 ? 1 : 0); // also re-render when a level finishes unfolding (badges)
  if (md !== lastDepth) {
    lastDepth = md;
    if (editingId && editingId !== freshId && isHidden(N(editingId))) commitEdit();
    render(); // badges + visibility
  }
  const anchor = !viewAnimating && !noteDragging()
    ? (gestureAnchor && N(gestureAnchor) && !isHidden(N(gestureAnchor)) ? gestureAnchor : (gestureAnchor = anchorNote()))
    : null;
  clearTimeout(gestureTimer); gestureTimer = setTimeout(() => (gestureAnchor = null), 250);
  const pre = anchor && centerOnScreen(anchor);
  const before = {};
  for (const id in sizeCache) before[id] = sizeCache[id];
  paintLevels();
  const changed = applyScales(k);
  if (changed.length) measure();
  if (noteDragging()) { drawEdges(); return; }
  settleLayout();
  if (anchor) { // keep the note under the cursor still
    const after = centerOnScreen(anchor);
    view().x += pre.x - after.x; view().y += pre.y - after.y;
  }
  void before; void changed;
  drawEdges();
}
function toWorld(cx, cy) {
  const { x, y, k } = view();
  return { x: (cx - x) / k, y: (cy - y) / k };
}
function toScreen(wx, wy) {
  const { x, y, k } = view();
  return { x: wx * k + x, y: wy * k + y };
}
let viewSaveTimer = null;
let settleTimer = null;
function viewChanged() {
  world.classList.add('moving');
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => world.classList.remove('moving'), 180);
  applyView();
  clearTimeout(viewSaveTimer);
  viewSaveTimer = setTimeout(scheduleSave, 600);
}
function zoomAt(cx, cy, factor) {
  const v = view();
  const k = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
  const f = k / v.k;
  v.x = cx - (cx - v.x) * f;
  v.y = cy - (cy - v.y) * f;
  v.k = k;
  viewChanged();
}
let viewAnim = null;
let viewAnimating = false;
function animateView(target, ms = 320) {
  cancelAnimationFrame(viewAnim);
  viewAnimating = true;
  const from = { ...view() }, t0 = performance.now();
  const step = now => {
    const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 3);
    const v = view();
    v.x = from.x + (target.x - from.x) * e;
    v.y = from.y + (target.y - from.y) * e;
    v.k = from.k + (target.k - from.k) * e;
    viewChanged();
    if (t < 1) viewAnim = requestAnimationFrame(step); else viewAnimating = false;
  };
  viewAnim = requestAnimationFrame(step);
}
function zoomCenter(factor) {
  lastPointer = { x: innerWidth / 2, y: innerHeight / 2 };
  cancelAnimationFrame(viewAnim); viewAnimating = false;
  smoothZoom(lastPointer.x, lastPointer.y, factor);
}
// bounds of what shows at depth d (using the tidy layout for that depth when auto-arrange is on)
function boundsAtDepth(d) {
  forcedDepth = d;
  const pos = layoutTargets();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of all()) {
    if (depthOf(n) > d || inShut(n)) continue;
    const s = size(n.id), p = pos ? pos[n.id] : n;
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + s.w); y1 = Math.max(y1, p.y + s.h);
  }
  for (const b of Object.values(framesAt(pos))) { x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
  forcedDepth = null;
  return { x0, y0, x1, y1 };
}
function fitAll(animate = true) {
  clearFocus();
  if (!all().length && !allSections().length) { animateView({ x: innerWidth / 2, y: innerHeight / 2, k: 1 }); return; }
  const pad = 80, top = 44;
  const W = innerWidth - pad * 2, H = innerHeight - top - pad * 2;
  const deepest = Math.max(1, ...all().map(depthOf));
  let x0, y0, x1, y1, k;
  // show the deepest level whose whole tree still fits on screen
  for (let d = deepest; d >= 1; d--) {
    k = view().k;
    for (let it = 0; it < 12; it++) { // notes grow and make way when zoomed out, so settle on a zoom
      applyScales(k); measure();
      ({ x0, y0, x1, y1 } = boundsAtDepth(d));
      const was = k;
      k = Math.min(1.1, Math.max(MIN_K, Math.min(W / (x1 - x0), H / (y1 - y0))));
      if (Math.abs(k / was - 1) < 0.004) break;
    }
    if (d === 1 || k >= fullZoom(d)) { k = Math.max(k, fullZoom(d)); if (d < deepest) k = Math.min(k, startZoom(d + 1) - 0.001); break; }
  }
  const target = {
    k,
    x: innerWidth / 2 - ((x0 + x1) / 2) * k,
    y: top + (innerHeight - top) / 2 - ((y0 + y1) / 2) * k,
  };
  applyScales(view().k, true); measure();
  if (animate) animateView(target); else { cancelAnimationFrame(viewAnim); viewAnimating = true; Object.assign(view(), target); viewChanged(); viewAnimating = false; } // exactly there: no note is held still under the cursor
}
function ensureVisible(id) {
  const n = N(id); if (!n) return;
  const s = size(id), k = view().k;
  const a = toScreen(n.x, n.y), b = toScreen(n.x + s.w, n.y + s.h);
  const m = 60, top = 44 + 60;
  let dx = 0, dy = 0;
  if (b.x > innerWidth - m) dx = innerWidth - m - b.x;
  if (a.x + dx < m) dx = m - a.x;
  if (b.y > innerHeight - m) dy = innerHeight - m - b.y;
  if (a.y + dy < top) dy = top - a.y;
  if (dx || dy) animateView({ x: view().x + dx, y: view().y + dy, k }, 260);
}

/* ---------------- rendering ---------------- */

/* ---- lists: a line of a title or description that starts with "- " or "• " is drawn as a list item with a round bullet ----
   The block's textContent always stays exactly the note's text: what is not shown is only hidden (.tx-x), and while the
   text is being written the lines are plain text again (style.css). Mods that draw text themselves rely on this too. */
const LIST_LINE = /^([ \t]*)([-•][ \t]+)(?=\S)/;
function putText(el, text) {
  el.textContent = text;
  if (!/(^|\n)[ \t]*[-•][ \t]+\S/.test(text)) return;
  const lines = text.split('\n'), out = document.createDocumentFragment(), span = (cls, t) => { const x = document.createElement('span'); x.className = cls; x.textContent = t; return x; };
  let depths = []; // the indents of the list being drawn
  lines.forEach((line, i) => {
    const nl = i < lines.length - 1 ? '\n' : '', m = LIST_LINE.exec(line), row = span('tx-l', '');
    if (m) {
      const at = m[1].replace(/\t/g, '    ').length;
      while (depths.length && depths[depths.length - 1] > at) depths.pop();
      if (!depths.length || depths[depths.length - 1] < at) depths.push(at);
      row.classList.add('tx-li'); row.style.setProperty('--d', depths.length - 1);
      if (m[1]) row.appendChild(span('tx-x', m[1]));
      const mark = span('tx-m', ''); mark.appendChild(span('tx-x', m[2])); row.appendChild(mark);
      row.appendChild(document.createTextNode(line.slice(m[0].length) + nl));
    } else { if (line.trim()) depths = []; row.textContent = line + nl; }
    out.appendChild(row);
  });
  el.replaceChildren(out);
}

// everything one note shows: its classes, colour, place, text and badges
function renderNode(n, el) {
  const kids = childrenOf(n.id);
  const cls = classOf(n, kids.length > 0);
  if (!el.classList.contains(cls)) { el.classList.remove('sm', 'md', 'lg'); el.classList.add(cls); }

  el.classList.toggle('selected', n.id === selectedId);
  el.classList.toggle('msel', multi.has(n.id));
  const folded = kids.length > 0 && kidsP(n) < 1; // +N stays until the children have fully unfolded
  el.classList.toggle('collapsed', folded && !foldedByHand(n.id)); // the stacked-card look hints at notes the zoom folded; folded by hand they are simply gone
  const pv = n.id === editingId || n.id === freshId || folding.has(n.id) ? 1 : isHidden(n) ? 0 : 1;
  el.style.setProperty('--p', pv);
  el.classList.toggle('zhide', pv <= 0);
  el.classList.toggle('folding', folding.has(n.id));
  const c = colorOf(n);
  if (c) el.style.setProperty('--c', c); else el.style.removeProperty('--c');
  el.style.left = n.x + 'px';
  el.style.top = n.y + 'px';
  const t = el.firstChild;
  if (n.id !== editingId && t.textContent !== n.text) putText(t, n.text);
  let fold = el.querySelector('.fold');
  if (folded) {
    if (!fold) { fold = document.createElement('div'); fold.className = 'fold'; el.appendChild(fold); }
    const count = countUnder(n.id);
    fold.textContent = '+' + count;
    fold.title = `${count} more note${count > 1 ? 's' : ''}. Zoom in, or click to zoom into this branch`;
  } else if (fold) fold.remove();
  paintThumbs(el, n.images, 'note');
  paintTable(el, n);
  el.classList.toggle('sized', !!n.width);
  el.classList.toggle('pinned', !!n.pin);
  let pb = el.querySelector(':scope > .pin-body');
  const pinText = n.pin && n.body && n.body.trim() ? n.body : '', pinImgs = (n.pin && n.bodyImages) || [];
  if (pinText || pinImgs.length) { // pinned: the description stays open, as part of the note
    if (!pb) { pb = document.createElement('div'); pb.className = 'pin-body'; pb.innerHTML = '<div class="pb-imgs"></div><div class="pb-text"></div>'; el.insertBefore(pb, el.querySelector(':scope > .handle')); }
    if (pb.lastChild.textContent !== pinText) putText(pb.lastChild, pinText);
    const key = pinImgs.join('|');
    if (pb.firstChild.dataset.k !== key) {
      pb.firstChild.dataset.k = key; pb.firstChild.textContent = '';
      for (const name of pinImgs) { const img = document.createElement('img'); img.draggable = false; img.alt = ''; img.onload = img.onerror = () => { pictured.add(n.id); cancelAnimationFrame(thumbRelayout); thumbRelayout = requestAnimationFrame(() => { measure(); relayout(); positionToolbar(); }); }; img.src = imgSrc(name); pb.firstChild.appendChild(img); }
    }
  } else if (pb) pb.remove();
  el.classList.toggle('has-url', !!n.url);
  el.classList.toggle('has-imgs', !!(n.images && n.images.length));
  el.classList.toggle('has-table', hasTable(n)); el.classList.toggle('no-title', hasTable(n) && !n.text);
  el.classList.toggle('img-only', imgOnly(n));
  let bm = el.querySelector('.body-mark');
  const hasBody = !!(n.body && n.body.trim()), hasBodyImgs = !hasBody && !!(n.bodyImages && n.bodyImages.length); // a description that is only pictures gets a picture mark
  el.classList.toggle('has-body', hasBody || hasBodyImgs);
  if (hasBody || hasBodyImgs) {
    if (!bm) { bm = document.createElement('div'); bm.className = 'body-mark'; el.appendChild(bm); }
    const html = (hasBody ? '<svg viewBox="0 0 16 16"><path d="M4 5h8M4 8h8M4 11h5"/></svg>' : '') + (hasBodyImgs ? '<svg viewBox="0 0 16 16"><rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><path d="M3 11l3.2-3.2 2.3 2.3 1.6-1.6L13 11.5"/><circle cx="10.3" cy="6.3" r=".9"/></svg>' : '');
    if (bm.dataset.k !== html) { bm.innerHTML = html; bm.dataset.k = html; }
  } else if (bm) bm.remove();
  const jumps = jumpTargets(n.id);
  let jb = el.querySelector('.jump');
  if (jumps.length) {
    if (!jb) { jb = document.createElement('div'); jb.className = 'jump'; el.appendChild(jb); }
    jb.innerHTML = '<svg viewBox="0 0 16 16"><path d="M6.5 9.5l3-3M7 4.5l1.2-1.2a2.5 2.5 0 013.5 3.5L10.5 8M9 11.5l-1.2 1.2a2.5 2.5 0 01-3.5-3.5L5.5 8"/></svg>' + (jumps.length > 1 ? `<span>${jumps.length}</span>` : '');
    jb.title = jumps.length === 1 ? `Jump to “${firstLine(N(jumps[0]).text)}” (right-click for options)` : `${jumps.length} linked notes`;
  } else if (jb) jb.remove();
}
function render() {
  if (doc.shut) { // what was selected went into a collapsed section
    if (selectedId && selectedId !== editingId && selectedId !== freshId && N(selectedId) && inShut(N(selectedId))) selectedId = null;
    for (const m of multi) if (N(m) && inShut(N(m))) multi.delete(m);
  }
  const live = new Set();
  for (const n of all()) {
    live.add(n.id);
    let el = els[n.id], made = false;
    if (!el) {
      el = document.createElement('div');
      el.className = 'node';
      el.dataset.id = n.id;
      el.innerHTML = '<div class="text" data-ph="Write something…"></div><div class="handle" title="Drag to connect, click to add"></div>';
      els[n.id] = el; made = true;
    }
    // folded away: it stays off the page untouched, and is drawn when it comes back (ungone)
    if (made) goneNow.add(n.id); // off the page until cull() finds it in view
    if (goneNow.has(n.id)) { if (pinnedNote(n.id)) ungone(n.id); continue; }
    renderNode(n, el);
  }
  for (const id of Object.keys(els)) {
    if (!live.has(id)) { if (els[id].contains(bodyPanel)) { bodyShell = null; bodyFor = null; bodyPanel.hidden = true; document.body.appendChild(bodyPanel); } els[id].remove(); delete els[id]; delete sizeCache[id]; delete sizedAt[id]; delete sizedText[id]; goneNow.delete(id); dirtyEl.delete(id); }
  }
  if (modLive.size) { for (const n of all()) if (els[n.id] && !goneNow.has(n.id)) modEmit('note', els[n.id], n); modEmit('render'); } // mods dress the notes before they are measured
  if (window.findHook) window.findHook(); // keep search matches lit after a redraw
  applyScales(view().k, true);
  measure();
  drawEdges();
  renderSections();
  $('#empty').hidden = all().length > 0 || allSections().length > 0;
  updateToolbar();
}

// siblings get the same width: the widest one's natural width
// tree notes get a width set by their level (in em of their own font, so a child is always
// narrower than its parent); free notes keep their natural width
const TREE_EM = d => (d === 0 ? 11 : 12);
// Only the notes that can be seen are on the page. A note folded away, or far outside the window, has its element
// taken out of the document (goneNow), so the browser has nothing to style, lay out or paint for it. It keeps its
// last measured size (sizeUp scales it for another zoom) and is drawn afresh when it comes back (ungone).
// cull() decides, from where each note sits; it runs with every redraw of the lines and every move of the view.
const goneNow = new Set(); let goneTimer = 0;
const dirtyEl = new Set();
const pinnedNote = id => id === editingId || id === freshId || id === selectedId || (dragState && dragState.moving && dragState.moving.includes(id)) || (els[id] && els[id].contains(bodyPanel));
function gone(id) { if (goneNow.has(id)) return; goneNow.add(id); const el = els[id]; if (el && el.parentNode) el.remove(); }
function ungone(id) {
  if (!goneNow.delete(id)) return;
  const el = els[id], n = N(id); if (!el) return;
  if (n) { renderNode(n, el); if (scaleNow[id] !== undefined) el.style.setProperty('--s', scaleNow[id].toFixed(4)); }
  nodesLayer.appendChild(el);
  if (n && modLive.size) modEmit('note', el, n);
}
// folded-away notes leave once they have faded
function sweepGone() {
  clearTimeout(goneTimer);
  goneTimer = setTimeout(() => { for (const id in els) if (!goneNow.has(id) && !pinnedNote(id) && els[id].classList.contains('zhide')) gone(id); }, 260);
}
const CULL_PAD = 420; // how far outside the window a note is still kept on the page
let cullBox = null, cullAt = null;
function cull() {
  const v = view(), k = v.k, pad = CULL_PAD / k;
  const x0 = -v.x / k - pad, y0 = -v.y / k - pad, x1 = (innerWidth - v.x) / k + pad, y1 = (innerHeight - v.y) / k + pad;
  cullBox = { x0, y0, x1, y1 }; cullAt = { x: v.x, y: v.y };
  let swept = false;
  for (const id in els) {
    const n = N(id); if (!n) continue;
    const isGone = goneNow.has(id);
    if (pinnedNote(id)) { if (isGone) ungone(id); continue; }
    if (isHidden(n)) { if (!isGone) swept = true; continue; } // folded: fades, then sweepGone takes it
    const z = size(id), on = n.x < x1 && n.x + z.w > x0 && n.y < y1 && n.y + z.h > y0;
    if (on) { if (isGone) ungone(id); } else if (!isGone) gone(id);
  }
  if (swept) sweepGone();
}
// a free note or root that changes scale, or gets its pictures, moves so that its corner at 100% (freeOff) stays the same
const regrown = (id, sc) => { const p = pictured.delete(id); return measuredScale[id] !== undefined && (p || measuredScale[id] !== sc) && id !== (dragState && dragState.id); };
const growth = (id, old, z, sc) => { const was = measuredScale[id]; return { x: (z.w - z.w / sc - old.w + old.w / was) / 2, y: (z.h - z.h / sc - old.h + old.h / was) / 2 }; };
const sizedAt = {}; // id -> what its cached size was measured for
const sizeKey = (n, inTree) => (scaleNow[n.id] || 1).toFixed(4) + '|' + (inTree ? 't' + depthOf(n) + rootOf(n).size : 'f' + n.size);
const sizedText = {}; // id -> the content its cached size was measured with
const textKey = n => n.text + '\u0001' + ((n.images && n.images.length) || 0) + (n.body ? 'b' : '') + (n.bodyImages && n.bodyImages.length ? 'i' : '') + (n.pin ? '\u0001' + (n.body || '') + '\u0001' + ((n.bodyImages && n.bodyImages.length) || 0) : '') + (n.width ? '\u0002' + n.width : '') + (hasTable(n) ? '\u0003' + tableKey(n) : '');
// a tree note's width comes from its level; pinned with its description open it is wider
const PIN_EM = 17;
const fontAt100 = (n, inTree) => (inTree ? TREE_PX(depthOf(n), rootOf(n).size) : BASE_PX[n.size]);
// a width given to the note, or the room its table takes, comes before the width of its level
const noteWidth = (n, inTree) => (n.width ? (n.width / fontAt100(n, inTree)).toFixed(3) + 'em' : hasTable(n) ? 'max-content' : inTree ? treeWidth(n) : '');
const treeWidth = n => (n.pin && ((n.body && n.body.trim()) || (n.bodyImages && n.bodyImages.length)) ? PIN_EM : TREE_EM(depthOf(n))) + 'em';
// make sure these notes have an up-to-date size, whether or not they are on the page right now
function sizeUp(ids) {
  const need = [];
  for (const id of ids) {
    const n = N(id), el = els[id]; if (!n || !el) continue;
    const inTree = isTree(n), key = sizeKey(n, inTree);
    if (unrolling.has(id)) continue; // its description is still opening: the size taken before that stands
    if (sizeCache[id] && sizedAt[id] === key && sizedText[id] === textKey(n)) continue;
    const old = sizeCache[id], was = sizedAt[id], sc = scaleNow[id] || 1;
    // everything in a note is sized in em, so a known size at another zoom scales with the note's scale
    if (old && was && sizedText[id] === textKey(n) && was.slice(was.indexOf('|')) === key.slice(key.indexOf('|')) && goneNow.has(id) && measuredScale[id]) {
      const f = sc / measuredScale[id];
      const z = { w: old.w * f, h: old.h * f };
      if (!isChild(n)) { n.x -= (z.w - old.w) / 2; n.y -= (z.h - old.h) / 2; } // a free note or a root grows around its centre (as in measure)
      sizeCache[id] = z; measuredScale[id] = sc; sizedAt[id] = key;
      continue;
    }
    need.push([id, n, el, inTree, key]);
  }
  if (!need.length) return;
  const back = [];
  for (const [id, n, el, inTree] of need) { if (goneNow.has(id)) back.push(id); ungone(id); el.style.width = noteWidth(n, inTree); }
  for (const [id, n, el, inTree, key] of need) {
    const z = { w: el.offsetWidth, h: el.offsetHeight }, old = sizeCache[id], sc = scaleNow[id] || 1;
    if (old && !isChild(n) && regrown(id, sc)) { const g = growth(id, old, z, sc); n.x -= g.x; n.y -= g.y; el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; }
    sizeCache[id] = z; measuredScale[id] = sc; sizedAt[id] = key; sizedText[id] = textKey(n);
  }
  for (const id of back) gone(id); // straight back off the page
}
function measure() {
  const tree = new Set();
  for (const n of all()) if (n.parentId && N(n.parentId)) { tree.add(n.id); tree.add(n.parentId); }
  const todo = [];
  for (const id in els) {
    const n = N(id);
    if (goneNow.has(id) || unrolling.has(id)) continue; // off the page: sizeUp answers for it
    if (n && !pinnedNote(id) && (pOf(n) <= 0 || inShut(n)) && els[id].classList.contains('zhide')) continue; // folded away, fading
    todo.push(id);
    els[id].style.width = n ? noteWidth(n, tree.has(id)) : '';
  }
  for (const id of todo) {
    const el = els[id], z = { w: el.offsetWidth, h: el.offsetHeight }, old = sizeCache[id], n = N(id), sc = scaleNow[id] || 1;
    if (n) { sizedAt[id] = sizeKey(n, tree.has(id)); sizedText[id] = textKey(n); }
    // a free note that grew or shrank with the zoom does so around its centre, so notes lined up at one zoom stay lined up at every zoom
    if (n && old && !isChild(n) && regrown(id, sc)) {
      const g = growth(id, old, z, sc); n.x -= g.x; n.y -= g.y; el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
    }
    measuredScale[id] = sc; sizeCache[id] = z;
  }
}
// In files and undo steps a free note's x,y is its top-left corner at 100% zoom; on screen it is kept centred on the same spot.
const measuredScale = {};
const freeOff = n => { const sc = scaleNow[n.id] || 1, z = sizeCache[n.id]; return !z || sc === 1 || isChild(n) ? null : { x: (z.w - z.w / sc) / 2, y: (z.h - z.h / sc) / 2 }; };
function canonNodes() {
  const out = {}, r = v => Math.round(v * 100) / 100;
  for (const n of all()) {
    const o = freeOff(n), a = spreadAt[rootOf(n).id];
    const dx = (o ? o.x : 0) - (a ? a.x : 0), dy = (o ? o.y : 0) - (a ? a.y : 0);
    out[n.id] = dx || dy ? { ...n, x: r(n.x + dx), y: r(n.y + dy) } : n;
  }
  return out;
}
function fromCanon() {
  sizeUp(roots().map(r => r.id)); // also the ones that are off the page: their place depends on their size
  for (const n of all()) { const o = freeOff(n); if (!o) continue; n.x -= o.x; n.y -= o.y; if (els[n.id]) { els[n.id].style.left = n.x + 'px'; els[n.id].style.top = n.y + 'px'; } }
  if (spreadRaw) { spreadRaw = false; for (const r of roots()) spreadAt[r.id] = { x: 0, y: 0 }; if (scaleK < 1) settleLayout(); }
  drawEdges();
}
/* ---- nothing overlaps when zoomed out ----
   Notes grow when zoomed out. Free notes, whole trees and section frames that would run into each other make way, inside
   each section first and then around it. Sections side by side also keep the gap they have at 100%.
   On screen only: files and undo keep positions at 100% (canonNodes takes the shift back out). */
const spreadAt = {}; // root or free note -> {x, y}: how far it (with its tree) is shifted now
const placedByHand = new Map(); // roots just dropped somewhere -> the group they were dragged in: they stay where they were dropped
let spreadRaw = false; // positions were just read from a file or an undo step (fromCanon has not run yet)
const NOTE_GAP = 14; // screen pixels kept between notes when zoomed out
function spreadReset() { for (const id in spreadAt) delete spreadAt[id]; placedByHand.clear(); spreadRaw = true; }
const boxUnion = (a, b) => ({ x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) });
const boxMove = (b, x, y) => ({ x0: b.x0 + x, x1: b.x1 + x, y0: b.y0 + y, y1: b.y1 + y });
// a section's frame around the box of what is in it
function frameBox(b, sec, m) {
  const q = sec.pad || { l: 0, t: 0, r: 0, b: 0 };
  return { x0: b.x0 - SEC_PAD * m - q.l, x1: b.x1 + SEC_PAD * m + q.r, y0: b.y0 - SEC_TOP * m - q.t, y1: b.y1 + SEC_PAD * m + q.b };
}
// a collapsed section takes only the room of its title
function shutBox(b, sec, m) {
  if (!isShut(sec.id)) return b;
  const z = shutSize[sec.id] || SHUT_SIZE;
  return { x0: b.x0, y0: b.y0, x1: b.x0 + z.w * m, y1: b.y0 + z.h * m };
}
// Moves boxes apart. Each item has its box at 100% (b0) and now (b1); returns how far each goes.
// Two boxes stay apart along the side that separates them best at 100%. That gives every axis a fixed order, so one sweep
// that only pushes forward and one that only pushes back each clear every overlap, and so does the middle of the two.
// links: arrows between items. Notes in line with each other move as one along that axis, so a straight arrow stays straight;
// an arrow keeps room to be drawn, and one that turns a corner beside other notes keeps its proportions, so it stays clear of them.
const ARROW_GAP = 30, IN_LINE = 24; // screen pixels an arrow keeps; how far off a joined note may be and still count as in line
function pushApart(items, k, links) {
  const n = items.length, gap = NOTE_GAP / k, ramp = Math.min(1, (1 - k) / 0.15); // notes overlapping at 100% come apart gradually
  const c0 = items.map(i => ({ x: (i.b0.x0 + i.b0.x1) / 2, y: (i.b0.y0 + i.b0.y1) / 2 })), c1 = items.map(i => ({ x: (i.b1.x0 + i.b1.x1) / 2, y: (i.b1.y0 + i.b1.y1) / 2 }));
  const half = (b, ax) => (ax === 'x' ? b.x1 - b.x0 : b.y1 - b.y0) / 2;
  const h0 = { x: items.map(i => half(i.b0, 'x')), y: items.map(i => half(i.b0, 'y')) }, h1 = { x: items.map(i => half(i.b1, 'x')), y: items.map(i => half(i.b1, 'y')) };
  const apart = (i, j, ax) => Math.abs(c0[j][ax] - c0[i][ax]) / (h0[ax][i] + h0[ax][j]); // 1 and up: clear of each other along ax at 100%
  const other = { x: 'y', y: 'x' }, out = items.map(() => ({ x: 0, y: 0 }));
  // the least distance between two items, by pair
  const asked = { x: new Map(), y: new Map() }, ask = (ax, i, j, d) => { const key = i < j ? i * n + j : j * n + i; asked[ax].set(key, Math.max(asked[ax].get(key) || 0, d)); };
  const corners = [];
  for (const { i, j, a, b } of links) {
    const g0 = { x: Math.abs(c0[j].x - c0[i].x) - h0.x[i] - h0.x[j], y: Math.abs(c0[j].y - c0[i].y) - h0.y[i] - h0.y[j] };
    for (const ax of ['x', 'y']) if (g0[ax] >= IN_LINE || (g0[ax] > 0 && g0[other[ax]] <= 0)) ask(ax, i, j, h1[ax][i] + h1[ax][j] + Math.min(g0[ax], ARROW_GAP / k));
    const ax = g0.x >= IN_LINE || g0.x >= g0.y ? 'x' : 'y', ot = other[ax]; if (g0[ax] <= 0 || Math.abs(b[ot + '0'] - a[ot + '0']) <= IN_LINE) continue;
    const [p, q] = c0[i][ax] < c0[j][ax] ? [i, j] : [j, i], from = c0[p][ax] - h0[ax][p], to = c0[q][ax] + h0[ax][q], lo = Math.min(a[ot + '0'], b[ot + '0']), hi = Math.max(a[ot + '0'], b[ot + '0']);
    const beside = items.map((_, m) => m).filter(m => m !== p && m !== q && c0[m][ax] + h0[ax][m] > from && c0[m][ax] - h0[ax][m] < to && c0[m][ot] + h0[ot][m] > lo && c0[m][ot] - h0[ot][m] < hi);
    if (!beside.length) continue;
    const grown = Math.max(...[p, q, ...beside].map(m => h1[ax][m] / h0[ax][m])), keep = (u, v) => { const g = c0[v][ax] - h0[ax][v] - c0[u][ax] - h0[ax][u]; if (g > 0) ask(ax, u, v, h1[ax][u] + h1[ax][v] + g * grown); };
    keep(p, q); for (const m of beside) { keep(p, m); keep(m, q); corners.push({ ax, grown, m, by: apart(p, m, ax) < 1 ? p : apart(m, q, ax) < 1 ? q : -1 }); }
  }
  // who moves as one: lines[ax][i] = its line, with where i sits on it (at)
  const lines = {};
  for (const ax of ['x', 'y']) {
    const ot = other[ax], line = lines[ax] = items.map((_, i) => ({ of: [i] })), at = items.map(() => 0);
    const join = (i, j, d) => { // j ends up d further along ax than i
      const A = line[i], B = line[j]; if (A === B) return;
      for (const p of A.of) for (const q of B.of) if (apart(p, q, ot) < 1 || (lines.x !== line && lines.x[p] === lines.x[q])) return; // those two need this axis to stay clear of each other
      const by = at[i] + d - at[j]; for (const q of B.of) { at[q] += by; line[q] = A; A.of.push(q); }
    };
    for (const L of links) { const d = L.b[ax + '0'] - L.a[ax + '0']; if (Math.abs(d) <= IN_LINE) join(L.i, L.j, d + L.a[ax + '1'] - L.b[ax + '1']); }
    for (const c of corners) if (c.ax === ax && c.by >= 0 && !items[c.m].sec && !items[c.by].sec) join(c.by, c.m, (c0[c.m][ax] - c0[c.by][ax]) * c.grown); // above or below an end of a line that turns there
    const byPlace = items.map((_, i) => i).filter(i => !items[i].sec).sort((a, b) => c0[a][ax] - c0[b][ax]); // and notes lined up without an arrow
    for (let p = 1; p < n && p < byPlace.length; p++) { const i = byPlace[p - 1], j = byPlace[p], d = c0[j][ax] - c0[i][ax]; if (d <= 2) join(i, j, d); }
    line.at = at;
  }
  for (const ax of ['x', 'y']) {
    const ot = other[ax], line = lines[ax], at = line.at;
    const pairs = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (line[i] === line[j]) continue; // the other side keeps them apart
      const w0 = h0[ax][i] + h0[ax][j], w1 = h1[ax][i] + h1[ax][j], dd = c0[j][ax] - c0[i][ax], d = Math.abs(dd), t = d / w0, to = apart(i, j, ot), extra = asked[ax].get(i * n + j);
      let need = extra || 0;
      if (lines[ot][i] === lines[ot][j] || t > to || (t === to && ax === 'y')) { // this side separates them best
        const g0 = d - w0, facing = items[i].sec && items[j].sec && to < 1;
        const g = facing ? Math.max(g0, 0) : Math.min(gap, Math.max(g0, 0) + gap * ramp);
        need = Math.max(need, g + (t >= 1 ? w1 : w1 * (t + (1 - t) * ramp)));
      } else if (!extra) continue;
      if (dd >= 0) pairs.push([i, j, need]); else pairs.push([j, i, need]);
    }
    // the lines in order along the axis. Two lines that would each have to come first can't both stay whole: the longest is let go
    let order;
    for (;;) {
      const next = new Map(), wait = new Map(); for (const l of line) { next.set(l, new Set()); wait.set(l, 0); }
      for (const [i, j] of pairs) if (line[i] !== line[j] && !next.get(line[i]).has(line[j])) { next.get(line[i]).add(line[j]); wait.set(line[j], wait.get(line[j]) + 1); }
      order = [...wait.keys()].filter(l => !wait.get(l));
      for (let p = 0; p < order.length; p++) for (const l of next.get(order[p])) { wait.set(l, wait.get(l) - 1); if (!wait.get(l)) order.push(l); }
      if (order.length === wait.size) break;
      const stuck = [...wait.keys()].filter(l => wait.get(l) > 0 && l.of.length > 1).reduce((a, b) => (b.of.length > a.of.length ? b : a));
      for (const i of stuck.of) { line[i] = { of: [i] }; at[i] = 0; }
      for (const i of stuck.of) for (const j of stuck.of) if (i < j) { const dd = c0[j][ax] - c0[i][ax], g0 = Math.abs(dd) - h0[ax][i] - h0[ax][j]; if (g0 >= 0 && apart(i, j, ax) > apart(i, j, ot)) pairs.push([dd >= 0 ? i : j, dd >= 0 ? j : i, h1[ax][i] + h1[ax][j] + Math.min(g0, gap)]); }
    }
    const rank = new Map(order.map((l, p) => [l, p])), fwd = new Map(), back = new Map();
    for (const l of order) { const v = l.of.reduce((t, i) => t + (items[i].sec ? c0 : c1)[i][ax] - at[i], 0) / l.of.length; fwd.set(l, v); back.set(l, v); }
    pairs.sort((a, b) => rank.get(line[a[0]]) - rank.get(line[b[0]]));
    for (const [i, j, need] of pairs) { const v = fwd.get(line[i]) + at[i] + need - at[j]; if (v > fwd.get(line[j])) fwd.set(line[j], v); }
    pairs.sort((a, b) => rank.get(line[b[1]]) - rank.get(line[a[1]]));
    for (const [i, j, need] of pairs) { const v = back.get(line[j]) + at[j] - need - at[i]; if (v < back.get(line[i])) back.set(line[i], v); }
    items.forEach((it, i) => { out[i][ax] = (fwd.get(line[i]) + back.get(line[i])) / 2 + at[i] - c1[i][ax]; });
  }
  return out;
}
// bodies: root id -> {b0, b1} where it sits at 100%. arrows: the two notes each joins. Returns root id -> shift.
function spreadShifts(bodies, k, arrows) {
  const m = 1 / k, shift = {}, groups = new Map();
  const at = id => { let g = groups.get(id); if (!g) { groups.set(id, g = { items: [], roots: [] }); if (id) { const sec = SEC(id); at(sec.parent && SEC(sec.parent) && !secInside(sec.parent, id) ? sec.parent : null); } } return g; };
  at(null);
  for (const id in bodies) { const g = at(effSec(N(id)) || null); g.items.push({ ...bodies[id], roots: [id] }); shift[id] = { x: 0, y: 0 }; }
  const solve = g => {
    const where = new Map(); g.items.forEach((it, i) => { for (const r of it.roots) where.set(r, i); });
    const links = [];
    for (const [a, b] of arrows) {
      const i = where.get(a.r), j = where.get(b.r); if (i === undefined || j === undefined || i === j) continue;
      const end = (e, it) => ({ x0: e.x0, y0: e.y0, x1: e.x1 + shift[e.r].x - (it.b1.x0 + it.b1.x1) / 2, y1: e.y1 + shift[e.r].y - (it.b1.y0 + it.b1.y1) / 2 }); // now: from the middle of its box
      links.push({ i, j, a: end(a, g.items[i]), b: end(b, g.items[j]) });
    }
    const by = pushApart(g.items, k, links);
    g.items.forEach((it, i) => { it.b1 = boxMove(it.b1, by[i].x, by[i].y); for (const r of it.roots) { shift[r].x += by[i].x; shift[r].y += by[i].y; } });
  };
  for (const id of [...groups.keys()].filter(Boolean).sort((a, b) => secDepth(SEC(b)) - secDepth(SEC(a)))) { // innermost first
    const g = groups.get(id), sec = SEC(id); if (!g.items.length) continue;
    solve(g);
    at(sec.parent && SEC(sec.parent) && !secInside(sec.parent, id) ? sec.parent : null).items.push({
      sec: true, roots: g.items.flatMap(i => i.roots),
      b0: shutBox(frameBox(g.items.map(i => i.b0).reduce(boxUnion), sec, 1), sec, 1), b1: shutBox(frameBox(g.items.map(i => i.b1).reduce(boxUnion), sec, m), sec, m),
    });
  }
  solve(groups.get(null));
  return shift;
}
// put everything where the layout wants it, at once
function settleLayout() {
  cancelAnimationFrame(layoutAnim);
  const pos = layoutTargets();
  for (const id in pos) {
    const n = N(id); if (!n) continue;
    putAt(n, pos[id]);
    if (!goneNow.has(id) && els[id]) { els[id].style.left = n.x + 'px'; els[id].style.top = n.y + 'px'; }
  }
}
// the frame of each section for notes placed at pos
function framesAt(pos) {
  const m = Math.max(1, 1 / scaleK), boxes = {}, out = {};
  const add = (id, b) => { boxes[id] = boxes[id] ? boxUnion(boxes[id], b) : b; };
  for (const n of all()) { const es = effSec(n), v = es && shownAs(n), p = v && pos[v.id]; if (p) { const z = size(v.id); add(es, { x0: p.x, y0: p.y, x1: p.x + z.w + badgeRoom(v), y1: p.y + z.h }); } }
  for (const sec of allSections().sort((a, b) => secDepth(b) - secDepth(a))) {
    out[sec.id] = shutBox(boxes[sec.id] ? frameBox(boxes[sec.id], sec, m) : { x0: sec.x, y0: sec.y, x1: sec.x + sec.w, y1: sec.y + sec.h }, sec, m);
    if (sec.parent && SEC(sec.parent)) add(sec.parent, out[sec.id]);
  }
  return out;
}
const badgeRoom = n => (hasKids(n.id) && kidsHidden(n) ? 52 * (scaleNow[n.id] || 1) : 0); // the +N beside a note

function edgePath(p, c) {
  const ps = size(p.id), cs = size(c.id);
  if (c.spot && (c.y > p.y + ps.h + 8 || c.y + cs.h < p.y - 8)) { // placed by hand above or below its parent: the line leaves from the middle
    const down = c.y > p.y, x1 = p.x + ps.w / 2, y1 = down ? p.y + ps.h : p.y, x2 = c.x + cs.w / 2, y2 = down ? c.y : c.y + cs.h;
    // out, along and in, with round corners: a row of notes shares one line that runs beside the parent
    const dir = down ? 1 : -1, side = x2 > x1 ? 1 : -1, my = y1 + dir * Math.min(30 * (scaleNow[c.id] || 1), Math.abs(y2 - y1) / 2), q = Math.min(12, Math.abs(x2 - x1) / 2, Math.abs(my - y1));
    return `M${x1},${y1} V${my - dir * q} Q${x1},${my} ${x1 + side * q},${my} H${x2 - side * q} Q${x2},${my} ${x2},${my + dir * q} V${y2}`;
  }
  const pcx = p.x + ps.w / 2, ccx = c.x + cs.w / 2;
  let x1, x2;
  const y1 = p.y + ps.h / 2, y2 = c.y + cs.h / 2;
  if (ccx >= pcx) { x1 = p.x + ps.w; x2 = c.x; } else { x1 = p.x; x2 = c.x + cs.w; }
  const dx = Math.max(30, Math.abs(x2 - x1) * 0.5) * (x2 >= x1 ? 1 : -1);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

let ghostEdge = null; // {from:id, x, y}
let focusKidClick = null; // last click on a child of the note in focus
function drawEdges() {
  cull();
  fitSections();
  const cb = cullBox, off = (a, b) => { const sa = size(a.id), sb = size(b.id); return Math.max(a.x + sa.w, b.x + sb.w) < cb.x0 || Math.min(a.x, b.x) > cb.x1 || Math.max(a.y + sa.h, b.y + sb.h) < cb.y0 || Math.min(a.y, b.y) > cb.y1; };
  // a note in focus: everything but it and the notes under it steps back a little
  const keep = selectedId && N(selectedId) && multi.size < 2 ? new Set([selectedId, ...descendants(selectedId)]) : null;
  for (const k in els) if (!goneNow.has(k)) els[k].classList.toggle('dim', !!keep && !keep.has(k));
  let html = '';
  for (const n of all()) {
    if (!n.parentId || !N(n.parentId) || isHidden(n) || inShut(N(n.parentId))) continue;
    const p = N(n.parentId);
    const c = colorOf(n);
    const hl = selectedId && (selectedId === n.id || selectedId === p.id);
    const pv = n.id === editingId || n.id === freshId ? 1 : pOf(n) >= 1 ? 1 : 0;
    if (!pv || off(p, n)) continue; // not showing, or the whole line is outside the window
    const style = (c ? `stroke:${c};opacity:${(hl ? .95 : .55) * pv}` : `opacity:${pv}` + (hl ? ';stroke:var(--text-dim)' : ''));
    html += `<path d="${edgePath(p, n)}" data-child="${n.id}" class="${hl ? 'hl' : ''}${keep && !keep.has(n.id) ? ' dim' : ''}" style="${style}"/>`;
  }
  for (const L of doc.links) {
    if (L.kind !== 'flow') continue;
    const A = N(L.a), B = N(L.b);
    if (!A || !B || isHidden(A) || isHidden(B) || (L.id !== selectedLink && off(A, B))) continue;
    const sel = L.id === selectedLink;
    const hl = sel || selectedId === L.a || selectedId === L.b;
    const d = flowPath(A, B);
    const m = sel ? 'url(#arr-sel)' : hl ? 'url(#arr-hl)' : 'url(#arr)';
    html += `<path class="flow${sel ? ' sel' : hl ? ' hl' : ''}${keep && !hl && !(keep.has(L.a) && keep.has(L.b)) ? ' dim' : ''}" data-flow="${L.id}" d="${d}" marker-end="${m}"${L.dir === 'both' ? ` marker-start="${m}"` : ''}/>`;
    html += `<path class="hit" data-link="${L.id}" d="${d}"/>`;
  }
  if (ghostEdge) {
    const p = N(ghostEdge.from), ps = size(p.id);
    const x1 = ghostEdge.x >= p.x + ps.w / 2 ? p.x + ps.w : p.x, y1 = p.y + ps.h / 2;
    const dx = Math.max(30, Math.abs(ghostEdge.x - x1) * .5) * (ghostEdge.x >= x1 ? 1 : -1);
    html += `<path class="ghost" d="M${x1},${y1} C${x1 + dx},${y1} ${ghostEdge.x - dx},${ghostEdge.y} ${ghostEdge.x},${ghostEdge.y}"/>`;
  }
  if (dragState && dragState.guides) for (const g of dragState.guides) html += `<path class="snap-guide" d="${g}"/>`; // lining up with a connected note
  edgesSvg.innerHTML = ARROW_DEFS + html;
}
const ARROW_DEFS = '<defs>' + ['arr', 'arr-hl', 'arr-sel'].map(id =>
  `<marker id="${id}" class="${id}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z"/></marker>`).join('') + '</defs>';
// straight connector between the edges of two boxes (flow-chart style)
function flowPath(A, B) {
  const a = size(A.id), b = size(B.id);
  const ax = A.x + a.w / 2, ay = A.y + a.h / 2, bx = B.x + b.w / 2, by = B.y + b.h / 2;
  const edge = (cx, cy, w, h, tx, ty) => {
    const dx = tx - cx, dy = ty - cy;
    if (!dx && !dy) return { x: cx, y: cy };
    const t = Math.min(dx ? (w / 2 + 6) / Math.abs(dx) : Infinity, dy ? (h / 2 + 6) / Math.abs(dy) : Infinity);
    return { x: cx + dx * t, y: cy + dy * t };
  };
  const p = edge(ax, ay, a.w, a.h, bx, by), q = edge(bx, by, b.w, b.h, ax, ay);
  return `M${p.x.toFixed(1)},${p.y.toFixed(1)} L${q.x.toFixed(1)},${q.y.toFixed(1)}`;
}

/* ---------------- relations: arrows and jump links ---------------- */

let selectedLink = null;
const linkById = id => (doc.links || []).find(L => L.id === id);
const firstLine = t => (t || 'Untitled note').split('\n')[0].slice(0, 40);
function jumpTargets(id) {
  if (idx) { // one pass over the links for the whole job
    const t = treeIndex();
    if (!t.jumps) { t.jumps = new Map(); const put = (a, b) => { const l = t.jumps.get(a); if (l) l.push(b); else t.jumps.set(a, [b]); }; for (const L of doc.links || []) if (L.kind === 'jump') { if (N(L.b)) put(L.a, L.b); if (N(L.a)) put(L.b, L.a); } }
    return t.jumps.get(id) || NONE;
  }
  const out = [];
  for (const L of doc.links || []) {
    if (L.kind !== 'jump') continue;
    if (L.a === id && N(L.b)) out.push(L.b);
    else if (L.b === id && N(L.a)) out.push(L.a);
  }
  return out;
}
function addLink(kind, a, b, dir = 'one') {
  if (!N(a) || !N(b) || a === b) return null;
  const same = doc.links.find(L => L.kind === kind && ((L.a === a && L.b === b) || (L.a === b && L.b === a)));
  if (same) { if (kind === 'flow') { same.dir = same.a === a && same.b === b && same.dir === dir ? same.dir : 'both'; } return same.id; }
  const id = uid();
  doc.links.push({ id, kind, a, b, dir });
  return id;
}
function selectLink(id) {
  if (editingId) commitEdit();
  select(null);
  selectedLink = id;
  drawEdges();
  updateLinkToolbar();
}
const linkBar = $('#link-toolbar');
function updateLinkToolbar() {
  const L = selectedLink && linkById(selectedLink);
  if (!L || dragState) { linkBar.hidden = true; return; }
  linkBar.hidden = false;
  linkBar.querySelector('[data-dir=one]').classList.toggle('active', L.dir !== 'both');
  linkBar.querySelector('[data-dir=both]').classList.toggle('active', L.dir === 'both');
  linkBar.querySelector('[data-act=flip]').disabled = L.dir === 'both';
  positionLinkToolbar();
}
function positionLinkToolbar() {
  const L = selectedLink && linkById(selectedLink);
  if (linkBar.hidden || !L) return;
  const A = N(L.a), B = N(L.b), a = size(A.id), b = size(B.id);
  const m = toScreen((A.x + a.w / 2 + B.x + b.w / 2) / 2, (A.y + a.h / 2 + B.y + b.h / 2) / 2);
  linkBar.style.left = Math.max(8, Math.min(innerWidth - linkBar.offsetWidth - 8, m.x - linkBar.offsetWidth / 2)) + 'px';
  linkBar.style.top = Math.max(50, m.y - linkBar.offsetHeight - 14) + 'px';
}
linkBar.addEventListener('pointerdown', e => e.stopPropagation());
linkBar.addEventListener('click', e => {
  const b = e.target.closest('button'); const L = selectedLink && linkById(selectedLink);
  if (!b || !L) return;
  checkpoint();
  if (b.dataset.dir) L.dir = b.dataset.dir;
  else if (b.dataset.act === 'flip') [L.a, L.b] = [L.b, L.a];
  else if (b.dataset.act === 'delete') { deleteLink(L.id); return; }
  drawEdges(); updateLinkToolbar(); scheduleSave();
});
function deleteLink(id) {
  doc.links = doc.links.filter(L => L.id !== id);
  if (selectedLink === id) selectedLink = null;
  linkBar.hidden = true;
  render(); scheduleSave();
  toast('Connection removed', 'Undo', undo);
}

// a section's link: bring the whole section into view and select it
function focusSection(sid) {
  if (!SEC(sid)) return;
  clearFocus();
  if (editingId) commitEdit();
  if (selectedId) select(null);
  const pad = 80, top = 44, W = innerWidth - pad * 2, H = innerHeight - top - pad * 2;
  let k = view().k, b;
  for (let it = 0; it < 12; it++) { // notes grow and make way when zoomed out, so settle on a zoom
    const was = k;
    applyScales(k); measure(); b = framesAt(layoutTargets())[sid];
    k = Math.min(1.1, Math.max(MIN_K, Math.min(W / (b.x1 - b.x0), H / (b.y1 - b.y0))));
    if (Math.abs(k / was - 1) < 0.004) break;
  }
  const target = { k, x: innerWidth / 2 - (b.x0 + b.x1) / 2 * k, y: top + (innerHeight - top) / 2 - (b.y0 + b.y1) / 2 * k };
  applyScales(view().k, true); measure();
  animateView(target, 420);
  setTimeout(() => selectSection(sid), 430);
}

// jump: move the view to a linked note (zooming in far enough for it to show)
let jumpHistory = [];
function focusNote(id, fromId) {
  const n = N(id); if (!n) return;
  openAround(id);
  clearFocus();
  if (editingId) commitEdit();
  const d = depthOf(n);
  const k = Math.min(MAX_K, Math.max(view().k, d >= 2 ? fullZoom(d) + 0.02 : 0, 0.55));
  forcedDepth = Math.max(maxDepthAt(k), d);
  applyScales(k); measure();
  const pos = layoutTargets();
  forcedDepth = null;
  const p = pos ? pos[id] : n, s = size(id);
  applyScales(view().k, true); measure();
  animateView({ k, x: innerWidth / 2 - (p.x + s.w / 2) * k, y: 22 + innerHeight / 2 - (p.y + s.h / 2) * k }, 420);
  if (fromId) jumpHistory.push(fromId);
  setTimeout(() => {
    select(id);
    const el = els[id];
    if (el) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }
  }, 430);
  if (fromId) toast(`Jumped to “${firstLine(n.text)}”`, 'Back', () => { const back = jumpHistory.pop(); if (back) focusNote(back); });
}
const jumpMenu = $('#jump-menu');
function openJumpMenu(id, sx, sy) {
  const targets = jumpTargets(id);
  let html = '<div class="pm-label">Jump to</div>';
  for (const t of targets) {
    html += `<div class="jm-row"><button class="pm-item" data-jump="${t}"><span class="pm-name">${esc(firstLine(N(t).text))}</span></button>` +
      `<button class="jm-x" data-unlink="${t}" title="Remove this link">×</button></div>`;
  }
  jumpMenu.innerHTML = html;
  jumpMenu.classList.remove('node-menu');
  jumpMenu.dataset.from = id;
  jumpMenu.hidden = false;
  jumpMenu.style.left = Math.min(innerWidth - jumpMenu.offsetWidth - 8, sx) + 'px';
  jumpMenu.style.top = Math.min(innerHeight - jumpMenu.offsetHeight - 8, sy + 8) + 'px';
}
jumpMenu.addEventListener('pointerdown', e => e.stopPropagation());
jumpMenu.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const from = jumpMenu.dataset.from;
  jumpMenu.hidden = true;
  if (b.dataset.moditem) { const it = modMenuItems().find(x => x.key === b.dataset.moditem); if (it && N(from)) { try { it.run(N(from)); } catch (err) { console.error('mod menu', err); } } return; }
  if (b.dataset.table) { tableAct(from, b.dataset.table, +b.dataset.r, +b.dataset.c); return; }
  if (b.dataset.unlinkurl) { const n = N(from); if (n && n.url) { checkpoint(); delete n.url; if (n.preLink && !n.linkPlain && (!n.color || n.color === 'none')) n.color = n.preLink; delete n.preLink; delete n.linkPlain; render(); scheduleSave(); toast('Link removed'); } return; }
  if (b.dataset.copylink) { copyText(noteLink(from)); toast('Link copied: paste it onto a note to make that note a shortcut here'); return; }
  if (b.dataset.jump) focusNote(b.dataset.jump, from);
  else if (b.dataset.unlink) {
    const t = b.dataset.unlink;
    checkpoint();
    doc.links = doc.links.filter(L => !(L.kind === 'jump' && ((L.a === from && L.b === t) || (L.a === t && L.b === from))));
    render(); scheduleSave();
    toast('Link removed', 'Undo', undo);
  }
});
document.addEventListener('pointerdown', e => { if (!jumpMenu.hidden && !e.target.closest('#jump-menu')) jumpMenu.hidden = true; });

// after dragging the + handle: choose what kind of relation to make
const relMenu = $('#relation-menu');
let relPending = null;
function openRelationMenu(from, to, at, sx, sy) {
  relPending = { from, to, at };
  const canChild = to && !isAncestor(to, from);
  const item = (act, icon, label, hint, disabled) =>
    `<button class="rm-item" data-rel="${act}"${disabled ? ' disabled' : ''}><span class="rm-ic">${icon}</span><span class="rm-text"><b>${label}</b><small>${hint}</small></span></button>`;
  let html = '';
  if (to) {
    html += item('child', '⤷', 'Make it a child', 'Part of this note’s tree', !canChild);
    html += item('flow', '→', 'Arrow', 'A one-way connection', false);
    html += item('both', '↔', 'Two-way arrow', 'Connected both ways', false);
    html += item('jump', '⇢', 'Jump link', 'Hidden; click the link badge to jump', false);
  } else {
    html += item('new-child', '⤷', 'Child note', 'A new note in this tree', false);
    html += item('new-flow', '→', 'Connected note', 'A free note with an arrow to it', false);
  }
  relMenu.innerHTML = html;
  relMenu.hidden = false;
  relMenu.style.left = Math.max(8, Math.min(innerWidth - relMenu.offsetWidth - 8, sx + 10)) + 'px';
  relMenu.style.top = Math.max(50, Math.min(innerHeight - relMenu.offsetHeight - 8, sy + 10)) + 'px';
}
function closeRelationMenu() { relMenu.hidden = true; relPending = null; ghostEdge = null; drawEdges(); }
relMenu.addEventListener('pointerdown', e => e.stopPropagation());
relMenu.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !relPending) return;
  const { from, to, at } = relPending;
  closeRelationMenu();
  const act = b.dataset.rel;
  if (act === 'new-child') { addChild(from, at); return; }
  if (act === 'new-flow') {
    if (editingId) commitEdit();
    checkpoint();
    const id = createNode({ x: Math.round(at.x - 60), y: Math.round(at.y - 20), size: 'md', color: N(from).color || 'none' });
    addLink('flow', from, id, 'one');
    freshId = id; render(); startEditing(id);
    return;
  }
  checkpoint();
  if (act === 'child') {
    if (reparent(to, from)) { select(to); toast('Moved under this note', 'Undo', undo); } else undoStack.pop();
    render(); relayout(); scheduleSave(); return;
  }
  if (act === 'flow' || act === 'both') { const id = addLink('flow', from, to, act === 'both' ? 'both' : 'one'); render(); selectLink(id); }
  if (act === 'jump') { addLink('jump', from, to); render(); select(from); toast('Jump link added: click the link badge on either note to jump'); }
  scheduleSave();
});
document.addEventListener('pointerdown', e => { if (!relMenu.hidden && !e.target.closest('#relation-menu')) closeRelationMenu(); });

/* ---------------- selection & toolbar ---------------- */

function setMulti(ids) {
  multi.clear(); for (const i of ids) if (N(i)) multi.add(i);
  for (const k in els) els[k].classList.toggle('msel', multi.has(k));
}
function select(id) {
  if (id && N(id)) openAround(id);
  if (id !== selectedId && modLive.size) queueMicrotask(() => modEmit('select', id));
  if (multi.size && !(id && multi.has(id))) setMulti([]);
  if (editingId && editingId !== id) commitEdit();
  if (id && selectedLink) { selectedLink = null; linkBar.hidden = true; }
  if (id && selectedSection) selectSection(null);
  if (selectedId === id) return;
  selectedId = id;
  if (focusId && id !== focusId) clearFocus();
  for (const k in els) if (!goneNow.has(k) || k === id) els[k].classList.toggle('selected', k === id);
  drawEdges();
  updateToolbar();
}

function buildToolbar() {
  for (const wrap of [$('#nt-colors'), $('#st-colors')]) {
    for (const c of COLORS) {
      const b = document.createElement('button');
      b.dataset.color = c.key;
      b.title = c.name;
      b.innerHTML = '<span class="swatch"></span>';
      wrap.appendChild(b);
    }
  }
  paintSwatches();
}
function paintSwatches() {
  for (const b of document.querySelectorAll('#nt-colors button, #st-colors button')) {
    const c = COLORS.find(c => c.key === b.dataset.color);
    b.firstChild.style.setProperty('--sw', c[uiTheme] || 'var(--neutral)');
  }
}
function updateToolbar() {
  const n = selectedId && N(selectedId);
  if (!n || dragState || (editingId && editingId !== n.id) || isHidden(n)) { toolbar.hidden = true; hideBody(); return; }
  showBody(n);
  toolbar.hidden = nodeMenuFor !== n.id; // the size/colour bar shows only with the right-click menu
  if (toolbar.hidden) return;
  const tree = !!(n.parentId && N(n.parentId)); // a root keeps its own size; only the notes under it follow their level
  for (const b of toolbar.querySelectorAll('[data-size]')) {
    b.classList.toggle('active', !tree && b.dataset.size === n.size);
    b.disabled = tree;
  }
  $('#nt-sizes').title = tree ? 'Notes in a tree are sized by their level' : '';
  for (const b of toolbar.querySelectorAll('[data-color]')) b.classList.toggle('active', b.dataset.color === (colorKey(n) || 'none'));
  toolbar.querySelector('[data-color="blue"]').hidden = !n.url; // blue is offered only to notes with a link
  const hasKids = childrenOf(n.id).length > 0;
  const col = $('#nt-collapse');
  col.disabled = !hasKids;
  col.title = 'Zoom into this branch (Space)';
  $('#nt-detach').disabled = !n.parentId;
  $('#nt-unlink').hidden = !n.url;
  positionToolbar();
}
/* ---- fully zoomed out: round markers on the screen edge point at root notes that are out of view ---- */
let rootMarkersEl = null;
function paintRootMarkers() {
  if (!rootMarkersEl) { rootMarkersEl = document.createElement('div'); rootMarkersEl.id = 'root-markers'; document.body.appendChild(rootMarkersEl); }
  const out = [];
  if (view().k <= MIN_K * 1.03) {
    const v0 = viewport.getBoundingClientRect(), top = Math.max(v0.top, $('#titlebar').getBoundingClientRect().bottom), pad = 26;
    const vr = { left: v0.left, right: v0.right, top, bottom: v0.bottom, width: v0.width, height: v0.bottom - top };
    const cx = vr.left + vr.width / 2, cy = vr.top + vr.height / 2;
    for (const r of roots()) {
      if (!els[r.id] || inShut(r)) continue;
      const z = size(r.id), a = toScreen(r.x, r.y), b = toScreen(r.x + z.w, r.y + z.h);
      if (b.x > vr.left && a.x < vr.right && b.y > vr.top && a.y < vr.bottom) continue; // on screen
      const tx = (a.x + b.x) / 2, ty = (a.y + b.y) / 2, dx = tx - cx, dy = ty - cy;
      const t = Math.min(Math.abs((vr.width / 2 - pad) / (dx || 1e-9)), Math.abs((vr.height / 2 - pad) / (dy || 1e-9)));
      out.push({ id: r.id, x: cx + dx * t, y: cy + dy * t, ang: Math.atan2(dy, dx) * 180 / Math.PI, c: colorOf(r) || 'var(--text-dim)', label: firstLine(r.text) });
    }
  }
  const html = out.map(m => `<button class="root-marker${m.x > innerWidth / 2 ? ' tl' : ''}${m.y < 90 ? ' tb' : m.y > innerHeight - 60 ? ' tt' : ''}" data-root="${m.id}" data-tip="${esc(m.label)}" style="left:${m.x}px;top:${m.y}px;--c:${m.c}"><span style="transform:rotate(${m.ang}deg)"><svg viewBox="0 0 16 16"><path d="M3 8h9.5M9 4.5L12.5 8 9 11.5"/></svg></span></button>`).join('');
  if (rootMarkersEl.innerHTML !== html) rootMarkersEl.innerHTML = html;
}
document.addEventListener('pointerdown', e => {
  const m = e.target.closest && e.target.closest('.root-marker'); if (!m) return;
  e.preventDefault(); e.stopPropagation();
  if (N(m.dataset.root)) focusBranch(m.dataset.root);
}, true);
function positionToolbar() {
  positionBody();
  positionNodeMenu();
  if (toolbar.hidden || !selectedId || !N(selectedId)) return;
  const n = N(selectedId), s = size(n.id);
  const a = toScreen(n.x, n.y), b = toScreen(n.x + s.w, n.y + s.h);
  const tw = toolbar.offsetWidth, th = toolbar.offsetHeight;
  let left = (a.x + b.x) / 2 - tw / 2;
  let top = a.y - th - 12;
  if (top < 50) top = b.y + 12;
  left = Math.max(8, Math.min(innerWidth - tw - 8, left));
  top = Math.max(50, Math.min(innerHeight - th - 8, top));
  toolbar.style.left = left + 'px';
  toolbar.style.top = top + 'px';
}

/* ---- a note's body: longer text kept off the canvas, shown in a panel under the note while it's selected ---- */
const bodyPanel = $('#note-body'), bodyText = $('#note-body .nb-text'), bodyImgsEl = $('#note-body .nb-imgs');
// the description is an editable block (so mods can style parts of it); .value reads and writes its plain text
Object.defineProperty(bodyText, 'value', { get() { return this.textContent; }, set(v) { putText(this, v); } });
let bodyFor = null, bodyDirty = false;
function showBody(n) {
  if (bodyFor !== n.id) {
    commitBody();
    if (document.activeElement === bodyText) bodyText.blur(); // it now belongs to another note
    bodyFor = n.id;
  }
  if (document.activeElement !== bodyText) {
    if (bodyText.value !== (n.body || '')) bodyText.value = n.body || ''; // e.g. after undo
    if (modLive.size) modEmit('body', bodyText, n); // mods dress the description
  }
  paintThumbs(bodyImgsEl, n.bodyImages, 'body');
  bodyPanel.classList.toggle('empty', !bodyText.value && !(n.bodyImages && n.bodyImages.length));
  openBody(n.id);
}
// The description lives inside its note: a frame (.nb-shell) grows out of the note's own box to hold it.
// The frame floats over the canvas, so the note keeps its size for lines, snapping and the layout.
let bodyShell = null;
function shellMetrics(el, shell) {
  const cs = getComputedStyle(el);
  const pb = el.querySelector(':scope > .pin-body'); // a pinned note: the frame takes the place of the description shown in it
  shell.style.setProperty('--nh', el.offsetHeight - (pb ? pb.offsetHeight : 0) + 'px'); shell.style.setProperty('--nw', el.offsetWidth + 'px');
  shell.style.setProperty('--pl', cs.paddingLeft); shell.style.setProperty('--bw', cs.borderTopWidth);
}
// the + handle rides on the frame's right edge
const setGrow = (el, w) => el.style.setProperty('--grow', Math.max(0, (w - el.offsetWidth) / (scaleNow[el.dataset.id] || 1)).toFixed(1) + 'px');
function closeShell(shell, el) {
  if (!shell) return;
  if (el) el.style.removeProperty('--grow');
  if (!el || !el.isConnected) { shell.remove(); return; }
  const w = shell.offsetWidth, h = shell.offsetHeight;
  shell.classList.add('closing'); shell.style.width = w + 'px'; shell.style.height = h + 'px';
  shell.getBoundingClientRect(); // start the shrink from the open size
  shell.style.width = el.offsetWidth + 'px'; shell.style.height = el.offsetHeight + 'px';
  setTimeout(() => { shell.remove(); if (!el.querySelector(':scope > .nb-shell')) el.classList.remove('nb-open'); }, 230);
}
function openBody(id) {
  const el = els[id]; if (!el) return;
  if (bodyShell && bodyShell.parentNode === el && bodyShell.contains(bodyPanel)) { bodyPanel.hidden = false; shellMetrics(el, bodyShell); if (shellSteady()) setRoom(id, bodyShell.offsetWidth, bodyShell.offsetHeight); return; }
  const old = bodyShell, oldEl = old && old.parentNode;
  for (const g of el.querySelectorAll(':scope > .nb-shell')) if (g !== old) g.remove(); // a frame still closing on this note
  bodyPanel.style.width = '';
  const shell = document.createElement('div'); shell.className = 'nb-shell';
  el.appendChild(shell); shell.appendChild(bodyPanel); bodyPanel.hidden = false; bodyShell = shell;
  el.classList.add('nb-open'); shellMetrics(el, shell);
  if (old) { if (oldEl === el) old.remove(); else closeShell(old, oldEl); }
  const w = shell.offsetWidth, h = shell.offsetHeight; // grow from the note's size to the full frame
  bodyPanel.style.width = bodyPanel.offsetWidth + 'px'; // the text keeps its line breaks while the frame grows
  setRoom(id, w, h);
  setGrow(el, w);
  shell.classList.add('opening'); shell.style.width = el.offsetWidth + 'px'; shell.style.height = el.offsetHeight + 'px';
  shell.getBoundingClientRect();
  shell.style.width = w + 'px'; shell.style.height = h + 'px';
  setTimeout(() => { if (shell.isConnected && !shell.classList.contains('closing')) { shell.classList.remove('opening'); shell.style.width = shell.style.height = ''; if (bodyShell === shell) bodyPanel.style.width = ''; } }, 240);
}
function hideBody() {
  commitBody(); bodyFor = null;
  if (bodyPanel.hidden && !bodyShell) return;
  if (document.activeElement === bodyText) bodyText.blur();
  const shell = bodyShell, el = shell && shell.parentNode; bodyShell = null;
  setRoom(null);
  bodyPanel.hidden = true; document.body.appendChild(bodyPanel); // parked outside the canvas until the next note
  closeShell(shell, el);
}
function commitBody() { bodyDirty = false; }
function fitBody() {} // the frame grows with its text
function positionBody() {
  const el = bodyShell && bodyFor && els[bodyFor]; if (!el || bodyShell.parentNode !== el) return;
  shellMetrics(el, bodyShell); if (!bodyShell.classList.contains('opening')) setGrow(el, bodyShell.offsetWidth);
  if (shellSteady()) setRoom(bodyFor, bodyShell.offsetWidth, bodyShell.offsetHeight);
}
bodyText.addEventListener('focus', () => { if (editingId) commitEdit(); bodyDirty = false; });
bodyText.addEventListener('input', () => {
  const n = bodyFor && N(bodyFor); if (!n) return;
  if (!bodyDirty) { checkpoint(); bodyDirty = true; } // one undo step per editing session
  const v = bodyText.value;
  if (v.trim()) n.body = v; else delete n.body;
  bodyPanel.classList.toggle('empty', !v);
  fitBody(); positionBody();
  render(); if (n.pin) { positionBody(); relayout(); } scheduleSave();
});
bodyText.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); bodyText.blur(); }
  if (e.key === 'Tab') { e.preventDefault(); const id = bodyFor; if (e.shiftKey && id && N(id)) { bodyText.blur(); startEditing(id, false); } } // Shift+Tab: back to the title
});
bodyText.addEventListener('focus', positionBody);
bodyText.addEventListener('blur', () => {
  bodyDirty = false;
  const n = bodyFor && N(bodyFor); if (!n || document.activeElement === bodyText) return; // the window lost focus, not the text
  bodyText.value = bodyText.value; // written: drawn again, with its lists
  if (modLive.size) modEmit('body', bodyText, n);
  positionBody();
});
bodyPanel.addEventListener('pointerdown', e => e.stopPropagation());
for (const t of ['dblclick', 'contextmenu']) bodyPanel.addEventListener(t, e => e.stopPropagation());

/* ---- tables: n.table = { head, rows: [[text]] }, drawn in the note. A click in a selected note's table writes in that cell ---- */
const hasTable = n => !!(n.table && n.table.rows && n.table.rows.length);
const tableKey = n => JSON.stringify([n.table.head, n.table.rows]);
let cellAt = null; // { id, r, c, fresh } while a cell is being written in (fresh: no undo step taken yet)
function paintTable(el, n) {
  let box = el.querySelector(':scope > .tbl');
  if (!hasTable(n)) { if (box) box.remove(); return; }
  if (!box) {
    box = document.createElement('div'); box.className = 'tbl';
    box.innerHTML = '<table><tbody></tbody></table><button class="t-add" data-t="row" aria-label="Add row"></button><button class="t-add" data-t="col" aria-label="Add column"></button>';
    el.insertBefore(box, el.querySelector(':scope > .pin-body') || el.querySelector(':scope > .handle'));
  }
  const key = tableKey(n); if (box.dataset.k === key) return;
  box.dataset.k = key;
  const body = document.createElement('tbody');
  n.table.rows.forEach((row, r) => {
    const tr = body.insertRow();
    for (const text of row) { const cell = document.createElement(n.table.head && !r ? 'th' : 'td'); cell.textContent = text; tr.appendChild(cell); }
  });
  box.firstChild.replaceChildren(body);
}
const cellEl = (id, r, c) => { const t = els[id] && els[id].querySelector(':scope > .tbl > table'); return t && t.rows[r] && t.rows[r].cells[c]; };
function editCell(id, r, c, pt) {
  if (!N(id) || !hasTable(N(id))) return;
  if (editingId) commitEdit();
  if (cellAt) document.activeElement.blur();
  if (selectedId !== id) select(id);
  ungone(id);
  const cell = cellEl(id, r, c); if (!cell) return;
  cell.contentEditable = 'plaintext-only'; cell.spellcheck = false;
  cellAt = { id, r, c, fresh: true };
  cell.focus({ preventScroll: true });
  const sel = getSelection(); let range = pt && document.caretRangeFromPoint(pt.x, pt.y);
  if (!range || !cell.contains(range.startContainer)) { range = document.createRange(); range.selectNodeContents(cell); if (pt) range.collapse(false); }
  sel.removeAllRanges(); sel.addRange(range);
}
function editCellAt(id, x, y) {
  const under = document.elementFromPoint(x, y), cell = under && under.closest('.tbl td, .tbl th');
  if (!cell || cell.closest('.node').dataset.id !== id) return false;
  if (cell !== document.activeElement) editCell(id, cell.parentNode.rowIndex, cell.cellIndex, { x, y });
  return true;
}
function setTable(id, change, what) { // one undo step
  const n = N(id); if (!n) return;
  checkpoint();
  const t = hasTable(n) ? { ...n.table, rows: n.table.rows.map(r => [...r]) } : { head: true, rows: [] };
  change(t);
  if (t.rows.length && t.rows[0].length) n.table = t; else delete n.table;
  if (what && modLive.size) modEmit('table', n, ...what); // mods that keep something with a cell move it along
  render(); relayout(); scheduleSave();
}
function growTable(id, what) {
  if (cellAt) document.activeElement.blur();
  const row = what === 'row';
  setTable(id, t => { if (row) t.rows.push(t.rows[0].map(() => '')); else for (const r of t.rows) r.push(''); });
  const t = N(id).table; editCell(id, row ? t.rows.length - 1 : 0, row ? 0 : t.rows[0].length - 1);
}
function tableMenu(n, cell) {
  const item = (act, label, r = 0, c = 0) => `<button class="pm-item" data-table="${act}" data-r="${r}" data-c="${c}"><span class="pm-name">${label}</span></button>`;
  if (!hasTable(n)) return item('add', 'Add table');
  let h = '';
  if (cell) {
    const r = cell.parentNode.rowIndex, c = cell.cellIndex, put = (a, l) => { h += item(a, l, r, c); };
    if (r || !n.table.head) put('row', 'Insert row above');
    put('col', 'Insert column left'); put('delrow', 'Delete row'); put('delcol', 'Delete column');
    if (!r) put('head', n.table.head ? 'Plain first row' : 'First row as header');
  }
  return h + item('drop', 'Remove table');
}
function tableAct(id, act, r, c) {
  setTable(id, t => {
    if (act === 'add') t.rows = [0, 1, 2].map(() => ['', '', '']);
    else if (act === 'row') t.rows.splice(r, 0, t.rows[0].map(() => ''));
    else if (act === 'col') for (const row of t.rows) row.splice(c, 0, '');
    else if (act === 'delrow') t.rows.splice(r, 1);
    else if (act === 'delcol') for (const row of t.rows) row.splice(c, 1);
    else if (act === 'head') t.head = !t.head;
    else if (act === 'drop') t.rows = [];
  }, [act, r, c]);
  if (act === 'add') editCell(id, 0, 0); else if (act === 'row' || act === 'col') editCell(id, r, c);
}
// a block copied from a spreadsheet: cells between tabs, a cell with line breaks or quotes in it is quoted
function readTsv(text) {
  const rows = [[]]; let i = 0;
  text = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  while (i <= text.length) {
    let v = '', q = text[i] === '"' && /^"(?:[^"]|"")*"(?=\t|\n|$)/.exec(text.slice(i));
    if (q) { v = q[0].slice(1, -1).replace(/""/g, '"'); i += q[0].length; } else { const e = text.slice(i).search(/[\t\n]/), end = e < 0 ? text.length : i + e; v = text.slice(i, end); i = end; }
    rows[rows.length - 1].push(v);
    if (text[i] === '\n') rows.push([]);
    i++;
  }
  return rows;
}
const inCell = e => cellAt && e.target.closest && e.target.closest('.tbl td, .tbl th');
nodesLayer.addEventListener('input', e => {
  const cell = inCell(e), n = cell && N(cellAt.id); if (!n || !hasTable(n)) return;
  if (cellAt.fresh) { checkpoint(); cellAt.fresh = false; }
  n.table = { ...n.table, rows: n.table.rows.map((row, r) => (r === cellAt.r ? row.map((v, c) => (c === cellAt.c ? cell.textContent : v)) : row)) };
  cell.closest('.tbl').dataset.k = tableKey(n); // the page already shows it
  measure(); drawEdges(); positionBody(); relayout(); scheduleSave();
});
nodesLayer.addEventListener('focusout', e => {
  const cell = inCell(e); if (!cell) return;
  const id = cell.closest('.node').dataset.id;
  cell.contentEditable = 'false'; cellAt = null; getSelection().removeAllRanges();
  if (modLive.size && N(id)) { modEmit('note', els[id], N(id)); measure(); drawEdges(); } // mods dress what was written
});
nodesLayer.addEventListener('keydown', e => {
  if (!inCell(e)) return;
  e.stopPropagation();
  const { id, r, c } = cellAt, rows = N(id).table.rows, w = rows[0].length;
  if (e.key === 'Escape') { e.preventDefault(); e.target.blur(); }
  else if (e.key === 'Tab') {
    e.preventDefault();
    const at = r * w + c + (e.shiftKey ? -1 : 1);
    if (at >= rows.length * w) growTable(id, 'row'); else if (at >= 0) editCell(id, Math.floor(at / w), at % w);
  } else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (r + 1 < rows.length) editCell(id, r + 1, c); else e.target.blur(); }
});
nodesLayer.addEventListener('paste', e => {
  const text = inCell(e) && e.clipboardData.getData('text/plain'); if (!text || !text.includes('\t')) return;
  e.preventDefault(); e.stopPropagation();
  const { id, r, c } = cellAt, block = readTsv(text);
  e.target.blur();
  setTable(id, t => {
    const w = Math.max(t.rows[0].length, c + Math.max(...block.map(b => b.length)));
    while (t.rows.length < r + block.length) t.rows.push([]);
    for (const row of t.rows) while (row.length < w) row.push('');
    block.forEach((b, y) => b.forEach((v, x) => { t.rows[r + y][c + x] = v; }));
  });
});

/* ---- images: in the note itself (n.images, shown on the canvas) or in its body (n.bodyImages, shown in the panel).
   The desktop app keeps each picture as a file in <data>\images; in a plain browser they're stored inline ---- */
const imgBase = host && host.imageBase ? host.imageBase() : '';
const imgOnly = n => !n.text && !hasTable(n) && !!(n.images && n.images.length); // a note that is just its picture (the title shows only while writing it)
const imgSrc = name => (/^(data|blob|file|https?):/.test(name) ? name : imgBase + encodeURIComponent(name));
let thumbRelayout = 0;
const pictured = new Set(); // notes whose pictures just arrived: they grow, but keep their place at 100%
function paintThumbs(box, list, where) {
  list = list || [];
  let wrap = where === 'note' ? box.querySelector(':scope > .imgs') : box;
  if (!list.length) { if (where === 'note' && wrap) wrap.remove(); else if (wrap) wrap.textContent = ''; return; }
  if (!wrap) { wrap = document.createElement('div'); wrap.className = 'imgs'; box.firstChild.after(wrap); }
  const key = list.join('|');
  if (wrap.dataset.k === key) return;
  wrap.dataset.k = key;
  wrap.classList.toggle('multi', list.length > 1);
  wrap.innerHTML = list.map((name, i) => `<div class="thumb" data-where="${where}" data-i="${i}"><img draggable="false" alt=""><button class="x" title="Remove image">×</button></div>`).join('');
  wrap.querySelectorAll('img').forEach((img, i) => {
    img.onload = img.onerror = () => { // notes change size as their pictures arrive
      if (where === 'note') pictured.add(box.dataset.id);
      cancelAnimationFrame(thumbRelayout);
      thumbRelayout = requestAnimationFrame(() => { measure(); relayout(); positionToolbar(); });
    };
    img.src = imgSrc(list[i]);
  });
}
const IMG_TYPES = /^image\/(png|jpe?g|gif|webp|bmp|svg\+xml|avif)$/;
async function storeImages(files) {
  const names = [];
  for (const f of files) {
    const ext = (f.type.split('/')[1] || 'png').replace('svg+xml', 'svg').replace('jpeg', 'jpg');
    if (host && host.saveImage) names.push(await host.saveImage(new Uint8Array(await f.arrayBuffer()), ext));
    else names.push(await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); }));
  }
  return names;
}
async function addImages(id, files, where) {
  if (!N(id)) return;
  files = [...files].filter(f => IMG_TYPES.test(f.type));
  if (files.length) pushImages(id, await storeImages(files), where);
}
// a picture pasted with no note selected becomes a note of its own at the cursor
async function newImageNote(files) {
  const pt = lastPointer || { x: innerWidth / 2, y: innerHeight / 2 }, w = toWorld(pt.x, pt.y), into = doc;
  const images = await storeImages(files);
  if (doc !== into) return; // another project was opened meanwhile
  if (editingId) commitEdit();
  checkpoint();
  let x = Math.round(w.x), y = Math.round(w.y);
  while (all().some(n => Math.abs(n.x - x) < 12 && Math.abs(n.y - y) < 12)) { x += 24; y += 24; } // pasted again without moving: not right on top
  createNode({ x, y, size: 'lg', images });
  render(); relayout(); scheduleSave();
}
function pushImages(id, names, where) {
  const n = N(id); if (!n || !names.length) return;
  if (freshId === id) freshId = null; // a brand new note that gets a picture is kept, even with no title
  if (editingId) commitEdit();
  checkpoint();
  const k = where === 'body' ? 'bodyImages' : 'images';
  n[k] = [...(n[k] || []), ...names];
  render(); relayout(); scheduleSave();
  toast(names.length > 1 ? `${names.length} images added` : 'Image added');
}
function removeImage(id, where, i) {
  const n = N(id), k = where === 'body' ? 'bodyImages' : 'images';
  if (!n || !n[k] || !n[k][i]) return;
  checkpoint();
  n[k] = n[k].filter((_, j) => j !== i);
  if (!n[k].length) delete n[k];
  render(); relayout(); scheduleSave();
}
async function pickImages(id, where) {
  if (host && host.pickImages) { pushImages(id, await host.pickImages(), where); return; }
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
  inp.onchange = () => addImages(id, inp.files, where);
  inp.click();
}
const clipImages = dt => (dt ? [...dt.items].filter(it => it.kind === 'file' && IMG_TYPES.test(it.type)).map(it => it.getAsFile()).filter(Boolean) : []);
// full-size view
const lightbox = $('#lightbox');
function openLightbox(src) { lightbox.querySelector('img').src = src; lightbox.hidden = false; }
lightbox.addEventListener('pointerdown', e => { e.stopPropagation(); lightbox.hidden = true; });
window.addEventListener('keydown', e => { if (!lightbox.hidden && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); lightbox.hidden = true; } }, true);
// pasting a picture: into the body when typing there, otherwise into the selected note
const URL_RE = /^(https?:\/\/|www\.|mindview:\/\/)\S+$/i;
document.addEventListener('paste', e => {
  const files = clipImages(e.clipboardData);
  if (!files.length) { // a web address pasted onto a selected note (not while writing) is attached to it, hidden
    const txt = (e.clipboardData && e.clipboardData.getData('text/plain') || '').trim();
    if (txt.startsWith(CLIP_MARK) && !editingId && !editingSection && !typingTarget(e)) {
      let pack = null; try { pack = JSON.parse(txt.slice(CLIP_MARK.length)); } catch (_) {}
      if (pack) { e.preventDefault(); pasteNotes(pack); return; }
    }
    if (!URL_RE.test(txt) || editingId || !selectedId || !N(selectedId)) return;
    if (e.target.closest && e.target.closest('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]')) return;
    e.preventDefault();
    const n = N(selectedId);
    checkpoint();
    if (!n.url) { if (n.color && n.color !== 'none') n.preLink = n.color; n.color = 'none'; delete n.linkPlain; } // a new link turns the note blue; its old colour comes back if the link is removed
    n.url = /^www\./i.test(txt) ? 'https://' + txt : txt;
    render(); scheduleSave();
    const toSec = (m => m && !N(m[1]) && SEC(m[1]))(/^mindview:\/\/[^/]+\/(.+)$/i.exec(n.url));
    toast(/^mindview:/i.test(n.url) ? (toSec ? 'Shortcut attached: clicking the note brings the section into view' : 'Shortcut attached: clicking the note brings the linked note into focus') : 'Link attached: clicking the note opens it');
    return;
  }
  const inBody = e.target.closest && e.target.closest('#note-body');
  const id = inBody ? bodyFor : editingId || selectedId;
  if (!inBody && e.target.closest && e.target.closest('input, textarea')) return;
  if (!id || !N(id)) {
    if (editingSection || typingTarget(e)) return;
    e.preventDefault();
    newImageNote(files);
    return;
  }
  e.preventDefault();
  addImages(id, files, inBody ? 'body' : 'note');
});
// dropping picture files: onto a note puts them in the note, onto the panel in its body
document.addEventListener('dragover', e => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  e.preventDefault();
  const t = e.target.closest && e.target.closest('.node, #note-body');
  e.dataTransfer.dropEffect = t ? 'copy' : 'none';
  document.querySelectorAll('.img-drop').forEach(x => x !== t && x.classList.remove('img-drop'));
  if (t) t.classList.add('img-drop');
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.querySelectorAll('.img-drop').forEach(x => x.classList.remove('img-drop')); });
document.addEventListener('drop', e => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  e.preventDefault();
  document.querySelectorAll('.img-drop').forEach(x => x.classList.remove('img-drop'));
  const files = e.dataTransfer.files;
  if (e.target.closest && e.target.closest('#note-body')) { if (bodyFor) addImages(bodyFor, files, 'body'); return; }
  const nodeEl = e.target.closest && e.target.closest('.node');
  if (nodeEl) { select(nodeEl.dataset.id); addImages(nodeEl.dataset.id, files, 'note'); }
  else toast('Drop images onto a note, or onto its text panel');
});
// clicking a thumbnail opens it; its × removes it (on the canvas and in the panel)
bodyImgsEl.addEventListener('click', e => {
  const th = e.target.closest('.thumb'); if (!th || !bodyFor) return;
  if (e.target.closest('.x')) removeImage(bodyFor, 'body', +th.dataset.i);
  else openLightbox(th.querySelector('img').src);
});

/* ---------------- editing ---------------- */

let editStartedAt = 0;
let pendingFocus = 0; // a click's branch focus waits briefly in case it turns into a double-click
function openNoteLink(id) { const n = N(id); return !!(n && n.url) && openLink(n.url); }
function openLink(url) {
  const m = /^mindview:\/\/([^/]+)\/(.+)$/i.exec(url);
  if (m) { // a shortcut to another note: bring it into focus (switching project if it lives in another one)
    const pid = decodeURIComponent(m[1]), nid = m[2];
    if (host && pid !== currentId) {
      if (store.list().some(p => p.id === pid)) openProject(pid);
      else if (store.archived().some(p => p.id === pid)) { toast('That project is archived', 'Restore', () => restoreProject(pid)); return true; }
    }
    if (N(nid)) { select(nid); focusBranch(nid); } else if (SEC(nid)) focusSection(nid); else toast('The linked note no longer exists');
    return true;
  }
  if (!/^https?:\/\//i.test(url)) return false;
  window.open(url, '_blank', 'noopener'); // the desktop app hands it to the default browser
  return true;
}
// enter edit mode with the caret where the pointer clicked
function editAt(id, cx, cy) {
  startEditing(id, false);
  editStartedAt = performance.now();
  const t = els[id] && els[id].firstChild;
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(cx, cy);
  if (t && r && t.contains(r.startContainer)) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
}
function startEditing(id, selectAll = true) {
  const el = els[id]; if (!el) return;
  ungone(id);
  if (editingId && editingId !== id) commitEdit();
  select(id);
  editingId = id;
  el.classList.add('editing');
  const t = el.firstChild;
  t.contentEditable = 'plaintext-only';
  t.focus();
  const range = document.createRange();
  range.selectNodeContents(t);
  if (!selectAll) range.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  updateToolbar();
}
function finishEditing(save) {
  const id = editingId; if (!id) return;
  const el = els[id], n = N(id);
  editingId = null;
  if (el) {
    const t = el.firstChild, written = t.innerText; // read before the lists are drawn again
    t.contentEditable = 'false';
    el.classList.remove('editing');
    if (n) t.textContent = ''; // drawn afresh
    if (n && save) {
      const text = written.replace(/ /g, ' ').replace(/\n+$/, '').trim();
      if (!text && freshId === id) {
        // empty brand new note: drop it quietly
        delete doc.nodes[id]; touch();
        doc.links = doc.links.filter(L => N(L.a) && N(L.b));
        undoStack.pop();
        const parent = n.parentId;
        selectedId = parent && N(parent) ? parent : null;
      } else if (text !== n.text) {
        if (freshId !== id) checkpoint();
        n.text = text;
      }
    }
  }
  freshId = null;
  getSelection().removeAllRanges();
  render();
  relayout();
  scheduleSave();
}
const commitEdit = () => finishEditing(true);

/* ---------------- mutations ---------------- */

function createNode(props) {
  const id = uid();
  const n = doc.nodes[id] = Object.assign({ id, parentId: null, x: 0, y: 0, text: '', size: 'md', color: 'none' }, props); touch();
  const p = n.parentId && N(n.parentId);
  if (!p) { const sid = sectionAt(n.x + 60, n.y + 20); if (sid) n.section = sid; } // a child simply follows its parent
  return id;
}
function newRootAt(wx, wy) {
  if (editingId) commitEdit();
  checkpoint();
  const id = createNode({ x: Math.round(wx - 80), y: Math.round(wy - 20), size: 'lg' });
  freshId = id;
  render();
  startEditing(id);
}
function newRootCenter() {
  const c = toWorld(innerWidth / 2, innerHeight / 2);
  newRootAt(c.x + (Math.random() - .5) * 40, c.y + (Math.random() - .5) * 40);
}
function addChild(pid, at) {
  const p = N(pid); if (!p) return;
  if (editingId) commitEdit();
  if (!N(pid)) return;
  checkpoint();
  if (kidsHidden(p)) zoomToBranch(pid, true);
  const ps = size(pid);
  const kids = childrenOf(pid);
  const childSize = kids.length ? kids[0].size : (p.size === 'lg' ? 'md' : 'sm');
  let x, y;
  if (at) { x = at.x; y = at.y - 18; }
  else if (kids.length) {
    const last = kids.reduce((a, b) => (a.y + size(a.id).h > b.y + size(b.id).h ? a : b));
    x = last.x; y = last.y + size(last.id).h + GAP_Y;
  } else {
    x = p.x + ps.w + GAP_X; y = p.y + ps.h / 2 - 18;
  }
  const id = createNode({ parentId: pid, x: Math.round(x), y: Math.round(y), size: childSize, color: p.color || 'none' });
  freshId = id;
  render();
  if (true) {
    // arrange the branch so the new note slots in neatly
    const target = layoutTargets();
    putAt(N(id), target[id], Math.round(target[id].x), Math.round(target[id].y));
    render();
    animateLayout(target);
    setTimeout(() => ensureVisible(id), 400);
  } else ensureVisible(id);
  startEditing(id);
  return id;
}
function addSibling(id) {
  const n = N(id); if (!n) return;
  if (!n.parentId) {
    if (editingId) commitEdit();
    checkpoint();
    const s = size(id);
    const nid = createNode({ x: n.x, y: n.y + s.h + ROOT_GAP, size: n.size, color: n.color });
    freshId = nid; render(); relayout(); ensureVisible(nid); startEditing(nid);
    return;
  }
  addChild(n.parentId);
}
function deleteNode(id) {
  const n = N(id); if (!n) return;
  if (editingId) finishEditing(false);
  checkpoint();
  const gone = [id, ...descendants(id)];
  for (const g of gone) delete doc.nodes[g]; touch();
  doc.links = doc.links.filter(L => N(L.a) && N(L.b));
  selectedId = n.parentId && N(n.parentId) ? n.parentId : null;
  render(); relayout(); scheduleSave();
  const label = (n.text || 'Note').split('\n')[0].slice(0, 28);
  toast(gone.length > 1 ? `Deleted “${label}” and ${gone.length - 1} more` : `Deleted “${label}”`, 'Undo', undo);
}
/* ---- copy / paste / duplicate: notes with everything under them, their contents and the arrows between them ---- */
const CLIP_MARK = 'mindview-notes:';
function packNotes(ids) {
  const set = new Set(ids.filter(i => N(i)).flatMap(i => [i, ...descendants(i)]));
  return {
    nodes: [...set].map(i => JSON.parse(JSON.stringify(N(i)))),
    links: doc.links.filter(L => set.has(L.a) && set.has(L.b)).map(L => ({ ...L })),
  };
}
// adds packed notes as new ones. keepParents: the top notes stay under their old parent (a duplicate);
// otherwise they become notes of their own, with the group's top-left corner at `at`
function insertNotes(pack, { keepParents = false, at = null } = {}) {
  const map = {}, inSet = new Set(pack.nodes.map(n => n.id));
  for (const n of pack.nodes) map[n.id] = uid();
  const tops = pack.nodes.filter(n => !inSet.has(n.parentId));
  let dx = 0, dy = 0;
  if (at && tops.length) { dx = Math.round(at.x - Math.min(...tops.map(n => n.x))); dy = Math.round(at.y - Math.min(...tops.map(n => n.y))); }
  for (const src of pack.nodes) {
    const n = JSON.parse(JSON.stringify(src));
    n.id = map[src.id]; n.x += dx; n.y += dy; delete n.pin;
    touch();
    if (inSet.has(src.parentId)) n.parentId = map[src.parentId];
    else if (!(keepParents && src.parentId && N(src.parentId))) {
      n.parentId = null; delete n.nudge; delete n.spot;
      const sid = sectionAt(n.x + 60, n.y + 20); if (sid) n.section = sid; else delete n.section;
    }
    if (n.section && !SEC(n.section)) delete n.section;
    doc.nodes[n.id] = n;
  }
  for (const L of pack.links || []) if (map[L.a] && map[L.b]) doc.links.push({ ...L, id: uid(), a: map[L.a], b: map[L.b] });
  return tops.map(n => map[n.id]);
}
function pasteNotes(pack) {
  if (!pack || !Array.isArray(pack.nodes) || !pack.nodes.length) return;
  if (editingId) commitEdit();
  checkpoint();
  const pt = lastPointer || { x: innerWidth / 2, y: innerHeight / 2 };
  const tops = insertNotes(pack, { at: toWorld(pt.x, pt.y) });
  render(); relayout(); scheduleSave();
  if (tops.length === 1) select(tops[0]); else { select(null); setMulti(tops); }
  toast(pack.nodes.length > 1 ? `Pasted ${pack.nodes.length} notes` : 'Pasted note');
}
const typingTarget = e => e.target.closest && e.target.closest('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]');
document.addEventListener('copy', e => {
  if (editingId || editingSection || typingTarget(e)) return;
  const ids = multi.size ? [...multi] : selectedId && N(selectedId) ? [selectedId] : [];
  if (!ids.length) return;
  const pack = packNotes(ids);
  e.clipboardData.setData('text/plain', CLIP_MARK + JSON.stringify(pack));
  e.preventDefault();
  toast(pack.nodes.length > 1 ? `Copied ${pack.nodes.length} notes` : 'Copied note');
});
function deleteMany(ids) {
  ids = ids.filter(i => N(i)); if (!ids.length) return;
  if (editingId) finishEditing(false);
  checkpoint();
  const gone = new Set(ids.flatMap(i => [i, ...descendants(i)]));
  for (const g of gone) delete doc.nodes[g]; touch();
  doc.links = doc.links.filter(L => N(L.a) && N(L.b));
  selectedId = null; setMulti([]);
  render(); relayout(); scheduleSave();
  toast(`Deleted ${gone.size} notes`, 'Undo', undo);
}
function setSize(id, s) {
  const n = N(id); if (!n || n.size === s || (n.parentId && N(n.parentId))) return; // notes under a parent are sized by level
  checkpoint(); n.size = s; render(); relayout(); scheduleSave();
}
function setColor(id, c) { const n = N(id); if (!n || (colorKey(n) || 'none') === c) return; checkpoint(); paintNote(n, c); render(); scheduleSave(); }
// zoom in on a note just enough to show its children, centred on its branch
function zoomToBranch(id, instant) {
  const n = N(id); if (!n) return;
  openAround(id);
  clearFocus();
  const ids = [id, ...descendants(id).filter(d => depthOf(N(d)) <= depthOf(n) + 1)];
  forcedDepth = Math.max(maxDepth(), depthOf(n) + 1);
  const need = fullZoom(depthOf(n) + 1) + 0.02;
  let x0, y0, x1, y1, k = view().k;
  for (let it = 0; it < 2; it++) { // where things will sit once revealed, first at this zoom and then at the one it leads to
    if (it) { applyScales(k); measure(); }
    const pos = layoutTargets();
    x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
    for (const d of ids) {
      const m = pos ? pos[d] : N(d), s = size(d);
      x0 = Math.min(x0, m.x); y0 = Math.min(y0, m.y); x1 = Math.max(x1, m.x + s.w); y1 = Math.max(y1, m.y + s.h);
    }
    if (!it) k = Math.min(MAX_K, Math.max(need, k, Math.min((innerWidth - 160) / (x1 - x0), (innerHeight - 200) / (y1 - y0), 1.1)));
  }
  forcedDepth = null;
  applyScales(view().k, true); measure();
  const target = { k, x: innerWidth / 2 - ((x0 + x1) / 2) * k, y: 22 + innerHeight / 2 - ((y0 + y1) / 2) * k };
  if (instant) { cancelAnimationFrame(viewAnim); viewAnimating = true; Object.assign(view(), target); viewChanged(); viewAnimating = false; }
  else animateView(target);
}
const toggleCollapse = zoomToBranch;
// focus: the note in focus always ends up with the same title size on screen, whatever its level or its children
const FOCUS_PX = 20;
function focusZoom(id) {
  const n = N(id), base = BASE_PX[classOf(n, childrenOf(id).length > 0)];
  const px = k => (computeScales(k)[id] || 1) * base * k;
  let lo = MIN_K, hi = MAX_K;
  if (px(lo) >= FOCUS_PX) return lo;
  if (px(hi) <= FOCUS_PX) return hi;
  for (let i = 0; i < 40 && hi / lo > 1.0005; i++) { const m = Math.sqrt(lo * hi); if (px(m) < FOCUS_PX) lo = m; else hi = m; }
  return hi;
}
function focusBranch(id) {
  const n = N(id); if (!n) return;
  if (focusId !== id) { focusOpen.clear(); focusId = id; focusScroll = focusScrollGoal = 0; }
  for (const c of [...focusOpen]) if (!N(c) || N(c).parentId !== id) focusOpen.delete(c);
  select(id);
  lastDepth = -1; render(); // the folds follow the focus
  const kids = childrenOf(id);
  const ids = [id, ...kids.map(c => c.id), ...kids.filter(c => focusOpen.has(c.id)).flatMap(c => childrenOf(c.id).map(g => g.id))];
  const k = Math.min(MAX_K, focusZoom(id) * (focusOpen.size ? FOCUS_STEP : 1)); // one step closer while a child is open
  const kNow = view().k; view().k = k;
  applyScales(k); measure();
  const pos = layoutTargets(); // as it will sit at that zoom
  view().k = kNow;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of ids) {
    const m = pos ? pos[c] || N(c) : N(c), s = size(c);
    x0 = Math.min(x0, m.x); y0 = Math.min(y0, m.y); x1 = Math.max(x1, m.x + s.w); y1 = Math.max(y1, m.y + s.h);
  }
  const me = pos ? pos[id] || n : n, ms = size(id);
  applyScales(view().k, true); measure();
  if (focusScroll) { // scrolled: the note stays exactly where it is on screen
    const c0 = centerOnScreen(id);
    if (Math.abs(k / view().k - 1) < 0.002) relayout();
    animateView({ k, x: c0.x - (me.x + ms.w / 2) * k, y: c0.y - (me.y + ms.h / 2) * k }, 420);
    return;
  }
  // centre the note with what it shows; when that does not all fit, the note itself stays in view
  let x = innerWidth / 2 - ((x0 + x1) / 2) * k, y = 22 + innerHeight / 2 - ((y0 + y1) / 2) * k;
  const mx = 90, top = 110, bot = 150;
  x = Math.min(Math.max(x, mx - me.x * k), Math.max(mx - me.x * k, innerWidth - mx - (me.x + ms.w) * k));
  y = Math.min(Math.max(y, top - me.y * k), Math.max(top - me.y * k, innerHeight - bot - (me.y + ms.h) * k));
  if (Math.abs(k / view().k - 1) < 0.002) relayout(); // same zoom: only the folds moved
  animateView({ k, x, y }, 420);
}
// wheel at the right edge: scroll what hangs under the note in focus, which itself does not move
function focusScrollBy(delta) {
  const k = view().k; let top = Infinity, bottom = -Infinity;
  for (const c of descendants(focusId)) { const n = N(c); if (isHidden(n)) continue; const y = n.y * k + view().y - focusScroll; top = Math.min(top, y); bottom = Math.max(bottom, y + size(c).h * k); }
  if (top === Infinity) return;
  const lo = Math.min(0, innerHeight - 60 - bottom), hi = Math.max(0, 80 - top); // far enough to bring either end into view
  focusScrollGoal = Math.min(hi, Math.max(lo, focusScrollGoal + delta));
  if (focusScrollRaf) return;
  const step = () => {
    focusScrollRaf = 0;
    if (!focusId) return;
    const d = focusScrollGoal - focusScroll;
    focusScroll = Math.abs(d) < 1 ? focusScrollGoal : focusScroll + d * 0.3;
    cancelAnimationFrame(layoutAnim);
    const pos = layoutTargets();
    for (const id in pos) { const n = N(id); if (!n) continue; putAt(n, pos[id]); if (!goneNow.has(id) && els[id]) { els[id].style.left = n.x + 'px'; els[id].style.top = n.y + 'px'; } }
    drawEdges(); positionToolbar();
    if (focusScroll !== focusScrollGoal) focusScrollRaf = requestAnimationFrame(step);
  };
  focusScrollRaf = requestAnimationFrame(step);
}
// wheel at the left edge: the focus steps to the sibling above or below
let focusStepAt = 0;
function focusSiblings() {
  const n = N(focusId); if (!n) return [];
  const sibs = n.parentId && N(n.parentId) ? childrenOf(n.parentId) : roots().sort((a, b) => a.y - b.y || a.x - b.x);
  return sibs.filter(s => !isHidden(s) || s.id === focusId);
}
function focusStep(dir) {
  if (performance.now() - focusStepAt < 320) return; // one sibling per turn of the wheel
  const sibs = focusSiblings(), i = sibs.findIndex(s => s.id === focusId), next = sibs[i + dir];
  if (!next) return;
  focusStepAt = performance.now();
  focusBranch(next.id);
}
const EDGE_ZONE = 0.12;
// click a child of the note in focus: its own children unfold or fold back, the focus stays where it is
const FOCUS_STEP = 1.25;
function toggleFocusKid(cid) {
  if (!focusId || !N(cid) || N(cid).parentId !== focusId) return;
  if (focusOpen.has(cid)) focusOpen.delete(cid); else focusOpen.add(cid);
  focusBranch(focusId);
}
function applyLayoutNow(id) {
  const pos = layoutTargets(id); delete pos[id];
  for (const k in pos) Object.assign(N(k), { x: Math.round(pos[k].x), y: Math.round(pos[k].y) });
  render();
}
// lay the unfolded branch out neatly beside its parent
function unfoldLayout(id) {
  const target = layoutTargets(id);
  delete target[id];
  animateLayout(target);
}
function reparent(id, newParent) {
  const n = N(id);
  if (!n || id === newParent || (newParent && isAncestor(id, newParent))) return false;
  n.parentId = newParent || null; delete n.spot; touch();
  if (newParent) { const sib = all().find(o => o.parentId === newParent && o.id !== id); if (sib) n.size = sib.size; }
  return true;
}

/* ---------------- tidy layout ---------------- */

/* ---- hand placement: with auto-arrange off, a dragged note keeps a nudge from its arranged spot,
   stored per zoom level (how many levels are unfolded), relative to its parent. `any` holds at every level without its own ---- */
const lastNudgeY = {};
const unrolling = new Set();
// the description mark (top right of a note): keep the note's description open; again to close it
function togglePin(id) {
  const n = N(id); if (!n || isHidden(n)) return;
  if (editingId) commitEdit();
  checkpoint();
  if (n.pin) delete n.pin; else n.pin = true;
  touch();
  render(); relayout(); scheduleSave(); updateToolbar();
  const el = els[id]; if (!el || !n.pin) return;
  const pb = el.querySelector(':scope > .pin-body');
  if (pb && !el.classList.contains('nb-open')) { // the description unrolls open
    const h = pb.offsetHeight;
    pb.style.height = '0px'; pb.style.opacity = '0'; void pb.offsetHeight;
    pb.classList.add('unroll'); pb.style.height = h + 'px'; pb.style.opacity = '';
    unrolling.add(id); // nothing may measure the note while it is half open
    setTimeout(() => { pb.classList.remove('unroll'); pb.style.height = ''; unrolling.delete(id); const z = sizeCache[id]; measure(); const a = sizeCache[id]; if (z && a && (Math.abs(z.h - a.h) > 0.5 || Math.abs(z.w - a.w) > 0.5)) relayout(); }, 300);
  }
}
function zoomLevel(k = doc.view.k) { let d = 1; while (d < 60 && levelP(d + 1, k) >= 1) d++; return d; }
function nudgeOf(n, k = doc.view.k) {
  if (!n.nudge) return { x: 0, y: 0 };
  const L = zoomLevel(k), t = levelP(L + 1, k), any = n.nudge.any || { x: 0, y: 0 }, a = n.nudge[L] || any, b = n.nudge[L + 1] || any;
  return t > 0 ? { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t } : a;
}
function addNudge(n, dx, dy) {
  const L = zoomLevel(), cur = (n.nudge && (n.nudge[L] || n.nudge.any)) || { x: 0, y: 0 };
  n.nudge = n.nudge || {};
  const x = Math.round(cur.x + dx), y = Math.round(cur.y + dy);
  if (x || y || n.nudge.any) n.nudge[L] = { x, y }; else delete n.nudge[L];
  if (!Object.keys(n.nudge).length) delete n.nudge;
}
// a tree note put in a section away from its family stays where it was dropped, at every zoom, so the section only grows around it there
function holdPlace(n) {
  const at = { x: n.x, y: n.y };
  n.nudge = { any: { x: 0, y: 0 } };
  const p = layoutTargets()[n.id];
  n.nudge.any = { x: Math.round(at.x - p.x), y: Math.round(at.y - p.y) };
}
// how much bigger a family is drawn than at 100%: the places given by hand (n.spot, from the parent's corner) spread as much, so notes clear of each other stay clear
const spotScale = (pid, kids, full) => Math.max(...[N(pid), ...kids].map(n => (scaleNow[n.id] || 1) / (chipNow.has(n.id) ? CHIP : 1) / (full[n.id] || 1)));
function layoutTargets(onlyId) {
  if (room && shellSteady() && bodyShell.parentNode === els[room.id]) { room.w = bodyShell.offsetWidth; room.h = bodyShell.offsetHeight; } // the frame as it is at this zoom
  const pos = {};
  const sub = {};
  const shown = []; // tree notes that take up room now
  const kidsMap = {};
  for (const n of all()) if (n.parentId && N(n.parentId)) (kidsMap[n.parentId] = kidsMap[n.parentId] || []).push(n);
  const orderY = n => n.y - (lastNudgeY[n.id] || 0); // sibling order ignores hand nudges
  const sorted = new Set(); // each family is put in order the first time the layout asks for it
  const kidsOf = id => { const l = kidsMap[id]; if (!l) return NONE; if (!sorted.has(id)) { sorted.add(id); l.sort((a, b) => orderY(a) - orderY(b) || a.x - b.x); } return l; };
  const depth = {};
  const dOf = id => (depth[id] !== undefined ? depth[id] : (depth[id] = depthOf(N(id))));
  const pk = id => kidsP(N(id)); // how unfolded this note's children are
  const visKids = id => (pk(id) > 0 ? kidsOf(id) : NONE);
  // spacing grows with the notes when zoomed out
  const ksMemo = new Map();
  const kidScale = id => { let v = ksMemo.get(id); if (v === undefined) { v = 1; for (const c of kidsMap[id] || NONE) { const sc = scaleNow[c.id] || 1; if (sc > v) v = sc; } ksMemo.set(id, v); } return v; };
  const gx = id => GAP_X * Math.max(scaleNow[id] || 1, kidScale(id));
  const gy = id => GAP_Y * kidScale(id);
  // siblings whose own children are showing get extra room, so each family reads as a group
  const GROUP = 2.2;
  // ...but only a family whose children stack up taller than the note itself: a child or two that fit beside it need no extra room
  const kidsH = {}; // height of a note's stacked children, fully unfolded (set by measureSub)
  const famP = id => (visKids(id).length && kidsH[id] > size(id).h + 0.5 ? pk(id) : 0);
  const secM = Math.max(1, 1 / scaleK);
  const secMemo = new Map();
  const secOf = n => { let v = secMemo.get(n.id); if (v === undefined) { v = effSec(n); secMemo.set(n.id, v); } return v; };
  const gapAfter = (pid, kids, i) => {
    const g = gy(pid) * (1 + GROUP * Math.max(famP(kids[i].id), famP(kids[i + 1].id)));
    const a = secOf(kids[i]), b = secOf(kids[i + 1]);
    if (a === b) return g;
    // leave room for the section frames (and the label of the one below) between neighbours in different sections
    return Math.max(g, ((a ? SEC_PAD : 0) + (b ? SEC_TOP : 0) + 14) * secM);
  };
  const gapsSum = (pid, kids) => { let g = 0; for (let i = 0; i < kids.length - 1; i++) g += gapAfter(pid, kids, i); return g; };
  const tuck = (id, at) => { for (const c of kidsMap[id] || NONE) { pos[c.id] = { x: at.x, y: at.y }; tuck(c.id, at); } };
  // folded by hand: the notes go into the +N badge (centred on it), and come back out of it
  const tuckBadge = (id, p) => {
    const s = size(id), bx = p.x + s.w + 30 * (scaleNow[id] || 1), by = p.y + s.h / 2;
    // all on the same spot, a pixel apart in their order, so they come back out in the order they went in
    const walk = pid => kidsOf(pid).forEach((c, i) => { pos[c.id] = { x: bx - 40, y: by - 15 + i }; walk(c.id); });
    walk(id);
  };
  // a section dragged away from its tree's layout carries an offset (ox, oy); its notes are placed shifted by it
  const noOff = { x: 0, y: 0 }, anySec = allSections().length > 0;
  const off = id => { if (!anySec) return noOff; let x = 0, y = 0, sid = N(id) && secOf(N(id)), sec = sid && SEC(sid), g = 0; while (sec && g++ < 20) { x += sec.ox || 0; y += sec.oy || 0; sec = sec.parent && SEC(sec.parent); } return { x, y }; };
  const relOff = id => { const n = N(id), a = off(id); if (!n.parentId || !N(n.parentId)) return a; const b = off(n.parentId); return { x: a.x - b.x, y: a.y - b.y }; };
  // a subtree pulled away by its section no longer takes room among its siblings
  const spotted = id => { const n = N(id); return !!n.spot && isChild(n); }; // has a place of its own beside its parent
  let full100 = null; const spotF = id => spotScale(id, kidsMap[id] || NONE, full100 || (full100 = computeScales(1)));
  const detached = id => { if (spotted(id)) return true; const r = relOff(id); return r.x !== 0 || r.y !== 0; };
  const stackKids = id => visKids(id).filter(k => !detached(k.id));
  // ext: room a branch needs below its own block (the open description of the selected note, passed up the tree)
  const ext = {}, roomH = id => (room && room.id === id && !noteDragging() ? room.h : 0), roomW = id => (room && room.id === id && !noteDragging() ? room.w : 0);
  const measureSub = id => {
    const all = visKids(id), kids = all.filter(k => !detached(k.id)), h = size(id).h, p = pk(id), rh = roomH(id);
    for (const k of all) if (detached(k.id)) measureSub(k.id);
    if (!kids.length) { ext[id] = Math.max(0, rh - h); return (sub[id] = h); }
    kidsH[id] = kids.reduce((s, k) => s + measureSub(k.id), 0) + gapsSum(id, kids);
    const sum = kidsH[id] * p;
    const block = Math.max(h, sum), under = kids.reduce((s, k) => s + (ext[k.id] || 0), 0) * p;
    ext[id] = Math.max(0, under - (block - sum) / 2, rh ? rh - (block + h) / 2 : 0);
    return (sub[id] = block);
  };
  const place = (id, x, top) => {
    const ro = relOff(id); x += ro.x; top += ro.y;
    const n0 = N(id); shown.push(id);
    if (n0.parentId && N(n0.parentId)) { const a = nudgeOf(n0); x += a.x; top += a.y; lastNudgeY[id] = a.y; } // moved by hand at this zoom level
    const s = size(id), p = pk(id);
    pos[id] = { x, y: top + (sub[id] - s.h) / 2 };
    if (!visKids(id).length) { if (foldedByHand(id)) tuckBadge(id, pos[id]); else tuck(id, pos[id]); return; } // folded away behind their parent
    const cx = x + Math.max(s.w, roomW(id)) + gx(id) * (0.45 + 0.55 * p);
    // detached kids that moved together (same offset) stack as their own group, centred on the parent
    const groups = {};
    for (const k of visKids(id)) if (detached(k.id) && !spotted(k.id)) { const r = relOff(k.id), key = r.x + ',' + r.y; (groups[key] = groups[key] || []).push(k); }
    const stack = list => {
      const sum = (list.reduce((a, k) => a + sub[k.id], 0) + gapsSum(id, list)) * p;
      let cy = top + (sub[id] - sum) / 2;
      list.forEach((k, i) => {
        const slot = sub[k.id] * p;
        place(k.id, cx, cy + (slot - sub[k.id]) / 2);
        if (i < list.length - 1) cy += slot + ((ext[k.id] || 0) + gapAfter(id, list, i)) * p;
      });
    };
    for (const g of Object.values(groups)) stack(g);
    const own = visKids(id).filter(k => spotted(k.id));
    if (own.length) { const f = spotF(id); for (const k of own) place(k.id, pos[id].x + k.spot.x * f, pos[id].y + k.spot.y * f - (sub[k.id] - size(k.id).h) / 2); }
    const kids = stackKids(id);
    if (kids.length) stack(kids);
    // the kids that stay in the tree make way for any group a section pulled away, so nothing ends up over its frame
    const fixed = [...Object.values(groups), ...own.map(k => [k])];
    if (!fixed.length || !kids.length) return;
    for (const g of fixed) pushAway(id, kids, g.map(k => subBox(k.id)).reduce(unionBox));
  };
  // the children of pid in `kids` move up or down, whichever side they are on, until they are clear of the box F
  const pushAway = (pid, kids, F) => {
    const gap = Math.max(gy(pid), 14 * secM);
    const fc = (F.y0 + F.y1) / 2;
    const boxes = kids.map(k => subBox(k.id));
    const centre = i => (boxes[i].y0 + boxes[i].y1) / 2;
    const idx = kids.map((k, i) => i);
    const above = idx.filter(i => centre(i) < fc).reverse(), below = idx.filter(i => centre(i) >= fc);
    for (const [list, dir] of [[above, -1], [below, 1]]) {
      const obst = [F];
      for (const i of list) {
        const b = boxes[i];
        let need = 0;
        for (const o of obst) {
          if (b.x0 >= o.x1 + gap || b.x1 <= o.x0 - gap) continue;
          need = dir < 0 ? Math.min(need, o.y0 - gap - b.y1) : Math.max(need, o.y1 + gap - b.y0);
        }
        if (need) { shiftSub(kids[i].id, need); b.y0 += need; b.y1 += need; }
        obst.push(b);
      }
    }
  };
  // a subtree's extent as drawn, with room for the frames of the sections its notes sit in
  const subBox = id => {
    const p = pos[id], s = size(id), sec = secOf(N(id));
    const pad = sec ? SEC_PAD * secM : 0, top = sec ? SEC_TOP * secM : 0;
    let b = { x0: p.x - pad, x1: p.x + s.w + pad, y0: p.y - top, y1: p.y + s.h + pad };
    for (const k of visKids(id)) b = unionBox(b, subBox(k.id));
    return b;
  };
  const unionBox = (a, b) => ({ x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) });
  const shiftSub = (id, dy) => { pos[id].y += dy; for (const k of kidsOf(id)) if (pos[k.id]) shiftSub(k.id, dy); };
  // zoomed out, a branch moved by hand onto the one beside it: the two part just enough. Returns whether anything under id was moved by hand
  const untangle = id => {
    const kids = visKids(id).slice(); let moved = false;
    for (const c of kids) if (untangle(c.id) || c.nudge) moved = true;
    if (!moved || kids.length < 2) return moved;
    const gap = 6 * secM, ramp = Math.min(1, (1 - scaleK) / 0.15);
    const rects = kid => { const out = [], walk = q => { const p = pos[q], s = size(q); out.push({ x0: p.x, x1: p.x + s.w, y0: p.y, y1: p.y + s.h }); for (const c of visKids(q)) walk(c.id); }; walk(kid); return out; };
    const items = kids.map(c => ({ id: c.id, r: rects(c.id), y: pos[c.id].y + size(c.id).h / 2 })).sort((a, b) => a.y - b.y);
    // how far b has to sit below where it is, with a where it is, for no note of one to be on a note of the other
    const need = (a, b) => { let d = 0, hit = false; for (const p of a.r) for (const q of b.r) { if (p.x0 >= q.x1 || q.x0 >= p.x1) continue; d = Math.max(d, p.y1 + gap - q.y0); if (p.y0 < q.y1 && q.y0 < p.y1) hit = true; } return hit ? d : -Infinity; };
    for (let guard = 0; guard < 20; guard++) {
      let any = false;
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        const d = need(items[i], items[j]); if (!(d > 0.01)) continue;
        any = true;
        for (let t = j; t < items.length; t++) { items[t].dy = (items[t].dy || 0) + d; for (const q of items[t].r) { q.y0 += d; q.y1 += d; } } // the ones below go along
      }
      if (!any) break;
    }
    const mid = (items[items.length - 1].dy || 0) / 2; // around the middle, so the family stays beside its parent
    if (mid) for (const q of items) shiftSub(q.id, ((q.dy || 0) - mid) * ramp);
    return moved;
  };
  { // every note this layout gives room to needs a true size, also one that is off the page right now
    const need = [], walk = id => { need.push(id); for (const k of visKids(id)) walk(k.id); };
    if (onlyId) walk(onlyId); else for (const r of roots()) walk(r.id);
    sizeUp(need);
  }
  if (onlyId) {
    measureSub(onlyId);
    const oo = relOff(onlyId);
    place(onlyId, N(onlyId).x - oo.x, N(onlyId).y - oo.y - (sub[onlyId] - size(onlyId).h) / 2);
    return pos;
  }
  // where each root and free note belongs at 100%: its place on screen without the shift it has now
  const zoomedOut = scaleK < 1, held = noteDragging() || (dragState && dragState.type === 'section-move'); // nothing makes way during a drag
  const rs = roots(), base = {}, loose = [];
  for (const id in spreadAt) if (!N(id) || isChild(N(id))) delete spreadAt[id];
  for (const r of rs) {
    let a = spreadAt[r.id];
    if (!held && !spreadRaw && (!a || placedByHand.has(r.id))) {
      if (zoomedOut) loose.push(r);
      if (!zoomedOut) a = null;
      else if (!a) { // a new note: a first guess from the nearest one
        let bd = Infinity;
        for (const o of rs) { const b = spreadAt[o.id], d = Math.hypot(o.x - r.x, o.y - r.y); if (b && d < bd) { bd = d; a = b; } }
      }
    }
    base[r.id] = { x: r.x - (a ? a.x : 0), y: r.y - (a ? a.y : 0) - (r.push || 0) };
  }
  rs.sort((a, b) => base[a.id].y - base[b.id].y || base[a.id].x - base[b.id].x);
  const boxes = [], frees = [], members = {};
  const away = id => inShut(N(id)), allAway = r => (members[r.id] || [r.id]).every(away); // in a collapsed section: nothing outside makes way for it
  shown.length = 0;
  for (const r of rs) {
    const at = base[r.id], from = shown.length;
    if (!kidsOf(r.id).length) { pos[r.id] = { x: at.x, y: at.y }; frees.push(r); continue; } // free notes stay put (r.push: how far a tree pushed it from there)
    measureSub(r.id);
    const ro = off(r.id), rx = at.x - ro.x; // place() adds the offset back
    let top = at.y - ro.y - (sub[r.id] - size(r.id).h) / 2;
    place(r.id, rx, top);
    members[r.id] = shown.slice(from);
    if (zoomedOut) { untangle(r.id); continue; } // makes way below, for as long as it is zoomed out
    if (allAway(r)) continue;
    const box = subBox(r.id), y0 = box.y0; // whole tree as drawn, including groups a section pulled away
    box.y1 += ext[r.id] || 0; // and the open description hanging below it
    clearOf(boxes, box);
    if (box.y0 !== y0) shiftSub(r.id, box.y0 - y0);
    boxes.push(box);
  }
  if (!zoomedOut) {
    if (alignWho) { const who = alignWho; alignWho = null; alignLinked(pos, who); }
    const rect = id => { const p = pos[id], s = size(id); return { x0: p.x, x1: p.x + s.w, y0: p.y, y1: p.y + s.h }; };
    const obst = shown.filter(id => !away(id)).map(rect);
    for (const r of frees) { const p = pos[r.id]; p.home = p.y; if (!away(r.id)) p.y += makeWay(obst, rect(r.id), r.push || 0); }
    for (const r of rs) { pos[r.id].sx = 0; pos[r.id].sy = 0; }
  } else if (held || spreadRaw) {
    for (const r of rs) { const a = spreadAt[r.id] || { x: 0, y: 0 }; for (const id of members[r.id] || [r.id]) { pos[id].x += a.x; pos[id].y += a.y; } pos[r.id].sx = a.x; pos[r.id].sy = a.y; }
  } else {
    const full = computeScales(1);
    // each free note and each tree, as a box now and as it would be at 100% (`rects`: the notes of a tree at 100%)
    const body = r => {
      const p0 = pos[r.id], z0 = size(r.id), cx = p0.x + z0.w / 2, cy = p0.y + z0.h / 2, own = secOf(r) || null, rects = [], mid = {};
      let b0 = null, b1 = null;
      for (const id of members[r.id] || [r.id]) {
        const p = pos[id], z = size(id), f = (scaleNow[id] || 1) / (full[id] || 1), badge = badgeRoom(N(id));
        const hw = z.w / f / 2, hh = z.h / f / 2, up = id !== r.id && mid[N(id).parentId], pf = up && up.f;
        let nx = cx + (p.x + z.w / 2 - cx) / f, ny = cy + (p.y + z.h / 2 - cy) / f;
        if (up) { // from its parent, whose own size has grown by another factor
          const q = pos[N(id).parentId], qz = size(N(id).parentId), dx = p.x + z.w / 2 - q.x - qz.w / 2, gap = Math.abs(dx) - (z.w + qz.w) / 2, sp = N(id).spot && relOff(id);
          nx = up.x0 + (sp ? sp.x + N(id).spot.x + hw - qz.w / pf / 2 : gap > 0 ? Math.sign(dx) * (gap / Math.max(f, pf) + hw + qz.w / pf / 2) : dx / f);
          ny = up.y0 + (sp ? sp.y + N(id).spot.y + hh - qz.h / pf / 2 : (p.y + z.h / 2 - q.y - qz.h / 2) / f);
        }
        const framed = secOf(N(id)) && secOf(N(id)) !== own ? 1 : 0; // a section inside the tree has its frame around it
        mid[id] = { r: r.id, f, x0: nx, y0: ny, x1: p.x + z.w / 2, y1: p.y + z.h / 2 }; // its centre at 100% and now
        rects.push({ x0: nx - hw, x1: nx + hw, y0: ny - hh, y1: ny + hh });
        const a0 = { x0: nx - hw - framed * SEC_PAD, x1: nx + hw + badge / f + framed * SEC_PAD, y0: ny - hh - framed * SEC_TOP, y1: ny + hh + framed * SEC_PAD };
        const gw = chipNow.has(id) && !members[r.id] ? z.w * (1 / CHIP - 1) / 2 : 0, gh = gw && z.h * (1 / CHIP - 1) / 2; // a chip keeps the room of the note it was, so nothing jumps when it turns into one
        const a1 = { x0: p.x - gw - framed * SEC_PAD * secM, x1: p.x + z.w + gw + badge + framed * SEC_PAD * secM, y0: p.y - gh - framed * SEC_TOP * secM, y1: p.y + z.h + gh + framed * SEC_PAD * secM };
        b0 = b0 ? boxUnion(b0, a0) : a0; b1 = b1 ? boxUnion(b1, a1) : a1;
      }
      return { b0, b1, rects, mid };
    };
    const own = {}; for (const r of rs) own[r.id] = body(r);
    const mids = Object.assign({}, ...rs.map(r => own[r.id].mid)), arrows = (doc.links || []).filter(L => L.kind === 'flow' && mids[L.a] && mids[L.b] && !isHidden(N(L.a)) && !isHidden(N(L.b)));
    const off0 = {}; for (const r of rs) off0[r.id] = { x: 0, y: 0 }; // how far a dropped note's place at 100% is from the first guess
    // the shift of every root for the places off0 gives them
    const solve = open => {
      const bodies = {}, obst = [], trees = [], made = {};
      for (const r of rs) if (allAway(r)) made[r.id] = 0; else if (members[r.id]) { // trees that would lie over each other make way as they do at 100%
        const o = off0[r.id], b = boxMove(own[r.id].rects.reduce(boxUnion), o.x, o.y), y0 = b.y0;
        clearOf(trees, b, 0, 0); trees.push(b); made[r.id] = b.y0 - y0;
        for (const q of own[r.id].rects) obst.push(boxMove(q, o.x, o.y + made[r.id]));
      }
      for (const r of frees) if (!allAway(r)) { const o = off0[r.id]; made[r.id] = makeWay(obst, boxMove(own[r.id].rects[0], o.x, o.y), 0); }
      for (const r of rs) { const o = off0[r.id], w = own[r.id]; bodies[r.id] = { b0: boxMove(w.b0, o.x, o.y + made[r.id]), b1: boxMove(w.b1, o.x, o.y + made[r.id]) }; if (open === r.id) bodies[r.id].b1.y1 += ext[r.id]; }
      const end = id => { const q = mids[id], o = off0[q.r], dy = o.y + made[q.r]; return { r: q.r, x0: q.x0 + o.x, y0: q.y0 + dy, x1: q.x1 + o.x, y1: q.y1 + dy }; };
      const sh = spreadShifts(bodies, scaleK, arrows.map(L => [end(L.a), end(L.b)]));
      for (const id in sh) sh[id].y += made[id];
      return sh;
    };
    if (loose.length) { // what was just dropped or added stays where it is: find the place at 100% that ends up there
      const sets = new Map();
      for (const r of loose) { const key = placedByHand.get(r.id) || r; if (!sets.has(key)) sets.set(key, []); sets.get(key).push(r); }
      let best = null, bestErr = Infinity;
      for (let it = 0; it < 10 && bestErr > 1; it++) {
        const sh = solve(), errs = []; let worst = 0;
        for (const list of sets.values()) { // notes dragged together keep their arrangement
          const e = { x: 0, y: 0 };
          for (const r of list) { const b = base[r.id], o = off0[r.id], s = sh[r.id]; e.x += (r.x - b.x - o.x - s.x) / list.length; e.y += (r.y - b.y - o.y - s.y) / list.length; }
          errs.push(e); worst = Math.max(worst, Math.hypot(e.x, e.y));
        }
        if (worst < bestErr) { bestErr = worst; best = loose.map(r => ({ ...off0[r.id] })); }
        let i = 0; for (const list of sets.values()) { const e = errs[i++]; for (const r of list) { off0[r.id].x += e.x; off0[r.id].y += e.y; } }
      }
      loose.forEach((r, i) => { off0[r.id] = best[i]; });
    }
    const move = (r, x, y) => { for (const id of members[r.id] || [r.id]) { pos[id].x += x; pos[id].y += y; } };
    if (alignWho) { // lined up by their places at 100%
      const who = alignWho; alignWho = null;
      for (const r of rs) move(r, off0[r.id].x, off0[r.id].y);
      const was = {}; for (const r of rs) was[r.id] = { x: pos[r.id].x, y: pos[r.id].y };
      alignLinked(pos, who);
      for (const r of rs) { const p = pos[r.id], w = was[r.id], dx = p.x - w.x, dy = p.y - w.y; p.x = w.x; p.y = w.y; move(r, -off0[r.id].x, -off0[r.id].y); off0[r.id].x += dx; off0[r.id].y += dy; }
    }
    let sh = solve();
    // an open description takes room too; its own note stays still and the others move away from it
    const open = room && N(room.id) ? rootOf(N(room.id)).id : null;
    if (open && ext[open] > 0) { const s1 = solve(open), dx = sh[open].x - s1[open].x, dy = sh[open].y - s1[open].y; for (const id in s1) { s1[id].x += dx; s1[id].y += dy; } sh = s1; }
    for (const r of rs) { const o = off0[r.id], s = sh[r.id]; move(r, o.x + s.x, o.y + s.y); pos[r.id].sx = s.x; pos[r.id].sy = s.y; }
  }
  for (const r of rs) for (const id of members[r.id] || NONE) if (!visKids(id).length && kidsOf(id).length) { if (foldedByHand(id)) tuckBadge(id, pos[id]); else tuck(id, pos[id]); } // what is folded away comes along
  // the note in focus: what hangs under it can be scrolled past it (a passing shift, the note itself stays)
  if (focusScroll && focusId && N(focusId) && forcedDepth === null) {
    const dy = focusScroll / doc.view.k;
    for (const c of descendants(focusId)) if (pos[c]) { pos[c].y += dy; if (pos[c].home !== undefined) pos[c].home += dy; }
  }
  return pos;
}
// Auto-arrange for diagrams: free notes joined by an arrow get their centres lined up when they are already nearly in line
// (within ALIGN_NEAR), so a column or a row of boxes is exact while notes placed apart on purpose are left alone.
const ALIGN_NEAR = 24;
let alignWho = null; // 'all' (Arrange) or the notes just moved (Auto): who the next layout may line up
function alignLinked(pos, who) {
  const free = id => N(id) && pos[id] && !isChild(N(id)) && !isHidden(N(id)); // roots line up like free notes
  const c = id => { const z = size(id); return { x: pos[id].x + z.w / 2, y: pos[id].y + z.h / 2 }; };
  for (const ax of ['x', 'y']) {
    const o = ax === 'x' ? 'y' : 'x', up = {}, find = i => (up[i] === undefined || up[i] === i ? i : (up[i] = find(up[i])));
    for (const L of doc.links || []) {
      if (L.kind !== 'flow' || !free(L.a) || !free(L.b)) continue;
      const a = c(L.a), b = c(L.b), d = Math.abs(a[ax] - b[ax]);
      if (d <= ALIGN_NEAR && Math.abs(a[o] - b[o]) > d) { up[L.a] = find(L.a); up[L.b] = find(L.b); up[find(L.a)] = find(L.b); }
    }
    const groups = {};
    for (const id in up) (groups[find(id)] = groups[find(id)] || []).push(id);
    for (const g of Object.values(groups)) {
      const mine = who === 'all' ? g : g.filter(id => who.has(id)); if (!mine.length) continue;
      const rest = who === 'all' ? g : g.filter(id => !who.has(id)); // moved notes join the ones that stayed
      const v = (rest.length ? rest : g).map(id => c(id)[ax]).sort((p, q) => p - q), t = v[(v.length - 1) >> 1]; // the middle one stays, the rest join it
      for (const id of mine) { const dd = t - c(id)[ax]; pos[id][ax] += dd; if (ax === 'y' && pos[id].home !== undefined) pos[id].home += dd; } // lining up is not being pushed aside by a tree
    }
  }
}
// moves the box of a tree down until it is clear of the trees already placed
function clearOf(boxes, box, gx = 40, gy = ROOT_GAP) {
  for (let guard = 0; guard < 200; guard++) {
    const hit = boxes.find(b => box.x0 < b.x1 + gx && box.x1 > b.x0 - gx && box.y0 < b.y1 + gy && box.y1 > b.y0 - gy);
    if (!hit) break;
    const shift = hit.y1 + ROOT_GAP - box.y0;
    box.y0 += shift; box.y1 += shift;
  }
}
// a free note makes way (up or down, whichever is nearer) for a tree that unfolds over it, and goes back once there is room again:
// returns how far it goes, and adds it to what the next ones make way for
function makeWay(obst, b, pushed) {
  const PAD = NOTE_GAP, near = obst.filter(o => o.x0 < b.x1 + PAD && o.x1 > b.x0 - PAD);
  const clear = d => !near.some(o => o.y0 < b.y1 + d + PAD - 0.01 && o.y1 > b.y0 + d - PAD + 0.01);
  if (clear(0)) return 0;
  let best = null, cost = Infinity;
  for (const o of near) for (const d of [o.y0 - PAD - b.y1, o.y1 + PAD - b.y0]) {
    const c = Math.abs(d) * (pushed * d < 0 ? 1.5 : 1); // rather stay on the side it is already on
    if (c < cost && clear(d)) { best = d; cost = c; }
  }
  if (best === null) return 0;
  obst.push(boxMove(b, 0, best));
  return best;
}
let layoutAnim = null;
function tidy() {
  if (editingId) commitEdit();
  if (!all().length) return;
  checkpoint();
  const L = zoomLevel(); // tidy clears hand placement at this zoom level
  for (const n of all()) if (n.nudge && n.nudge[L]) { delete n.nudge[L]; if (!Object.keys(n.nudge).length) delete n.nudge; }
  alignWho = 'all';
  animateLayout(layoutTargets());
}
const autoOn = () => doc.autoLayout !== false;
function relayout() { if (all().length) animateLayout(layoutTargets()); }
function anchorNote() {
  const pt = lastPointer || { x: innerWidth / 2, y: innerHeight / 2 };
  const w = toWorld(pt.x, pt.y);
  let best = null, bd = Infinity;
  for (const n of all()) {
    if (isHidden(n) && !(n.parentId && N(n.parentId) && !isHidden(N(n.parentId)))) continue;
    const s = size(n.id), dx = Math.max(n.x - w.x, 0, w.x - n.x - s.w), dy = Math.max(n.y - w.y, 0, w.y - n.y - s.h);
    const d = dx * dx + dy * dy;
    if (!isHidden(n) && d < bd) { bd = d; best = n.id; }
  }
  return best;
}
// put a note where the layout wants it (or on its way there, at x,y). A free note that made way for a tree remembers how far it
// went (n.push), so it can go back; a root or a free note remembers how far it is from its place at 100% (spreadAt)
function putAt(n, p, x = p.x, y = p.y) {
  n.x = x; n.y = y;
  if (p.sx !== undefined) { spreadAt[n.id] = { x: x - (p.x - p.sx), y: y - (p.y - p.sy) }; placedByHand.delete(n.id); }
  const d = p.home === undefined ? 0 : p.y - p.sy - p.home;
  if (Math.abs(d) > 0.5) n.push = d; else delete n.push;
}
const centerOnScreen = id => { const n = N(id), z = size(id); return toScreen(n.x + z.w / 2, n.y + z.h / 2); };
function animateLayout(target, anchor, ms = 380, pre = null) {
  const from = {};
  for (const id in target) from[id] = { x: N(id).x, y: N(id).y };
  cancelAnimationFrame(layoutAnim);
  const t0 = performance.now();
  const step = now => {
    const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 3);
    const A = anchor && N(anchor);
    const before = A && (pre || centerOnScreen(anchor)); pre = null;
    for (const id in target) {
      const n = N(id); if (!n) continue;
      putAt(n, target[id], Math.round(from[id].x + (target[id].x - from[id].x) * e), Math.round(from[id].y + (target[id].y - from[id].y) * e));
      if (!goneNow.has(id) && els[id]) { els[id].style.left = n.x + 'px'; els[id].style.top = n.y + 'px'; }
    }
    if (A) { // keep the note under the cursor still while the tree reshapes
      const after = centerOnScreen(anchor);
      view().x += before.x - after.x; view().y += before.y - after.y; applyView();
    }
    drawEdges(); positionToolbar();
    if (t < 1) layoutAnim = requestAnimationFrame(step);
    else scheduleSave();
  };
  layoutAnim = requestAnimationFrame(step);
}

/* ---------------- sections: rectangles that group a region ----------------
   Right-drag on empty canvas draws one. They sit behind notes and pan/zoom
   with the canvas. Drag the label to move (with its member notes; frames refit
   around their notes on every move/zoom), drag a corner to resize, double-click the label to
   rename, Delete removes (Ctrl+Z brings it back). */

const MIN_SECTION = 40;            // smallest section, in canvas units
const secEls = {};                 // id -> element
let selectedSection = null;
let editingSection = null;         // section whose label is being edited
let freshSection = null;           // section just drawn (its label edit is part of the same undo step)
const sectionToolbar = $('#section-toolbar');
const SEC = id => doc.sections && doc.sections[id];
const allSections = () => Object.values(doc.sections || {});
const noteDragging = () => !!dragState && (dragState.type === 'move' || dragState.type === 'link');

/* ---- collapsed sections: just the frame around the title. What is inside keeps its place, unseen, so expanding
   brings it back as it was. Kept per person in the file (doc.shut), like folded notes, never sent by live sync ---- */
const isShut = id => !!(doc.shut && doc.shut.includes(id) && SEC(id));
const secAway = sec => { if (doc.shut) for (let p = sec, g = 0; p && p.parent && SEC(p.parent) && g++ < 20; p = SEC(p.parent)) if (isShut(p.parent)) return true; return false; }; // inside a collapsed one
const inShut = n => { if (!doc.shut) return false; const es = effSec(n); return !!es && (isShut(es) || secAway(SEC(es))); };
const SHUT_SIZE = { w: 150, h: 44 };
const shutSize = {};               // id -> size of the collapsed frame at 100%
const fullSize = new WeakMap();    // collapsed section -> the size it has expanded (sec.w, sec.h are what shows)
const canonSections = () => (doc.shut ? Object.fromEntries(Object.entries(doc.sections || {}).map(([id, s]) => [id, fullSize.has(s) ? { ...s, ...fullSize.get(s) } : s])) : doc.sections || {});
function toggleSection(id) {
  const sec = SEC(id); if (!sec) return;
  if (editingId) commitEdit();
  if (editingSection) finishSectionLabel(true);
  const on = !isShut(id);
  if (selectedLink) { selectedLink = null; linkBar.hidden = true; }
  doc.shut = (doc.shut || []).filter(s => s !== id && SEC(s));
  if (on) doc.shut.push(id);
  else if (fullSize.has(sec)) { Object.assign(sec, fullSize.get(sec)); fullSize.delete(sec); }
  if (!doc.shut.length) delete doc.shut;
  if (on && focusId && N(focusId) && inShut(N(focusId))) clearFocus();
  const el = secEls[id];
  if (el) { el.classList.add('turning'); clearTimeout(el.turn); el.turn = setTimeout(() => el.classList.remove('turning'), 220); }
  render(); relayout(); scheduleSave();
}
// something is about to show this note: expand the collapsed sections it is in
function openAround(id) {
  for (let g = 0; g < 20 && inShut(N(id)); g++) { let s = SEC(effSec(N(id))); while (s && !isShut(s.id)) s = SEC(s.parent); if (!s) return; toggleSection(s.id); }
}
// dropped into a collapsed section: under what it already holds, so nothing lies on top of anything when it expands
function tuckInto(sid, ids) {
  const sec = SEC(sid); if (!sec || !isShut(sid) || !ids.length) return;
  const m = Math.max(1, 1 / view().k), mine = new Set(ids), full = fullSize.get(sec), q = sec.pad || { b: 0, l: 0 };
  const holds = all().some(n => { const e = effSec(n); return !mine.has(n.id) && e && (e === sid || secInside(e, sid)); });
  const y = holds && full ? sec.y + full.h - SEC_PAD * m - q.b + 24 * m : sec.y + SEC_TOP * m, x = sec.x + SEC_PAD * m + q.l;
  const dx = x - Math.min(...ids.map(i => N(i).x)), dy = y - Math.min(...ids.map(i => N(i).y));
  for (const i of ids) { N(i).x += dx; N(i).y += dy; delete N(i).push; }
}
// the collapsed frame fits its title
function sizeShut() {
  if (!doc.shut) return;
  const m = Math.max(1, 1 / view().k); let changed = false;
  for (const id of doc.shut) {
    const el = secEls[id]; if (!el || !SEC(id) || !el.classList.contains('shut') || el.classList.contains('away')) continue;
    const t = el.firstChild, w = (t.offsetLeft + t.offsetWidth + 2 * el.clientLeft) / m + 9, h = (2 * t.offsetTop + t.offsetHeight + 2 * el.clientTop) / m, z = shutSize[id];
    if (z && Math.abs(z.w - w) < 1 && Math.abs(z.h - h) < 1) continue;
    shutSize[id] = { w, h }; changed = true;
  }
  if (changed) fitSections();
}
sectionsLayer.addEventListener('pointerdown', e => { if (e.target.closest('.sec-fold')) e.stopPropagation(); });
sectionsLayer.addEventListener('dblclick', e => { if (e.target.closest('.sec-fold')) e.stopPropagation(); });
sectionsLayer.addEventListener('click', e => { const b = e.target.closest('.sec-fold'); if (b) { e.stopPropagation(); toggleSection(b.parentNode.dataset.sid); } });
sectionsLayer.addEventListener('input', () => { if (editingSection && isShut(editingSection)) sizeShut(); });

function renderSections() {
  const live = new Set();
  // big sections first, so smaller ones nested inside stay on top and clickable
  const list = allSections().sort((a, b) => b.w * b.h - a.w * a.h);
  for (const sec of list) {
    live.add(sec.id);
    let el = secEls[sec.id];
    if (!el) {
      el = document.createElement('div');
      el.className = 'section';
      el.dataset.sid = sec.id;
      el.innerHTML = '<div class="sec-label" data-ph="Section"></div><button class="sec-fold" tabindex="-1"><svg viewBox="0 0 16 16"><path d="M4.5 6.500l3.500 3.500 3.500-3.500"/></svg></button>' +
        ['nw', 'ne', 'sw', 'se'].map(c => `<div class="sec-h ${c}" data-corner="${c}"></div>`).join('');
      secEls[sec.id] = el;
    }
    placeSection(sec);
    el.classList.toggle('shut', isShut(sec.id)); el.classList.toggle('away', secAway(sec));
    el.children[1].setAttribute('aria-label', isShut(sec.id) ? 'Expand section' : 'Collapse section');
    el.classList.toggle('selected', sec.id === selectedSection);
    const c = colorOf(sec);
    if (c) el.style.setProperty('--c', c); else el.style.removeProperty('--c');
    const t = el.firstChild;
    if (sec.id !== editingSection && t.textContent !== sec.label) t.textContent = sec.label;
  }
  for (const id of Object.keys(secEls)) {
    if (!live.has(id)) { secEls[id].remove(); delete secEls[id]; }
  }
  // stacking order (only touch the DOM when it changed, so a label being edited keeps focus)
  const order = list.map(s => secEls[s.id]), now = [...sectionsLayer.children].filter(c => c !== draftEl);
  if (order.length !== now.length || order.some((el, i) => el !== now[i])) for (const el of order) sectionsLayer.appendChild(el);
  if (draftEl) sectionsLayer.appendChild(draftEl);
  sizeShut();
  updateSectionToolbar();
}
function placeSection(sec) {
  const el = secEls[sec.id]; if (!el) return;
  el.style.left = sec.x + 'px'; el.style.top = sec.y + 'px';
  el.style.width = sec.w + 'px'; el.style.height = sec.h + 'px';
}

function selectSection(id) {
  if (editingSection && editingSection !== id) finishSectionLabel(true);
  if (id && (selectedId || editingId)) select(null);
  if (selectedSection === id) { updateSectionToolbar(); return; }
  selectedSection = id;
  for (const k in secEls) secEls[k].classList.toggle('selected', k === id);
  updateSectionToolbar();
}
function updateSectionToolbar() {
  const sec = selectedSection && SEC(selectedSection);
  if (!sec || (dragState && dragState.type !== 'pan') || editingSection) { sectionToolbar.hidden = true; return; }
  sectionToolbar.hidden = false;
  for (const b of sectionToolbar.querySelectorAll('[data-color]')) b.classList.toggle('active', b.dataset.color === (sec.color || 'none'));
  positionSectionToolbar();
}
function positionSectionToolbar() {
  if (sectionToolbar.hidden || !selectedSection || !SEC(selectedSection)) return;
  const sec = SEC(selectedSection);
  const a = toScreen(sec.x, sec.y), b = toScreen(sec.x + sec.w, sec.y + sec.h);
  const tw = sectionToolbar.offsetWidth, th = sectionToolbar.offsetHeight;
  let left = a.x, top = a.y - th - 10;
  if (top < 50) top = Math.min(Math.max(a.y, 50) + 44, b.y + 10); // no room above: tuck inside, under the label
  left = Math.max(8, Math.min(innerWidth - tw - 8, left));
  top = Math.max(50, Math.min(innerHeight - th - 8, top));
  sectionToolbar.style.left = left + 'px';
  sectionToolbar.style.top = top + 'px';
}

function createSection(rect) {
  if (editingId) commitEdit();
  checkpoint();
  const id = uid();
  doc.sections[id] = { id, x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h), label: '', color: 'none' };
  freshSection = id;
  const r = doc.sections[id];
  const outer = sectionAt(r.x + r.w / 2, r.y + r.h / 2, id);
  if (outer && SEC(outer).w * SEC(outer).h > r.w * r.h) r.parent = outer;
  r.v = 2; claimArea(r);
  renderSections(); fitSections();
  selectSection(id);
  startSectionLabel(id);
  scheduleSave();
  $('#empty').hidden = true;
}
function deleteSection(id) {
  const sec = SEC(id); if (!sec) return;
  if (editingSection) finishSectionLabel(false);
  if (editingId) finishEditing(false);
  checkpoint();
  // the section goes with everything inside it: its notes (and their children) and any sections nested in it
  const secs = [id, ...allSections().filter(o => secInside(o.id, id)).map(o => o.id)], fam = new Set(secs);
  const gone = new Set();
  for (const n of all()) if (fam.has(effSec(n))) { gone.add(n.id); for (const d of descendants(n.id)) gone.add(d); }
  for (const g of gone) delete doc.nodes[g]; touch();
  doc.links = doc.links.filter(L => N(L.a) && N(L.b));
  for (const s2 of secs) delete doc.sections[s2];
  for (const o of allSections()) if (o.parent && !SEC(o.parent)) o.parent = sec.parent || null;
  if (selectedSection && !SEC(selectedSection)) selectedSection = null;
  if (selectedId && !N(selectedId)) selectedId = null;
  render(); relayout(); scheduleSave();
  $('#empty').hidden = all().length > 0 || allSections().length > 0;
  const what = sec.label ? `section “${sec.label.slice(0, 28)}”` : 'section';
  toast(gone.size ? `Deleted ${what} and its ${gone.size} note${gone.size > 1 ? 's' : ''}` : `Deleted ${what}`, 'Undo', undo);
}

function setSectionColor(id, c) {
  const sec = SEC(id); if (!sec || sec.color === c) return;
  checkpoint(); sec.color = c; renderSections(); scheduleSave();
}

function startSectionLabel(id) {
  const el = secEls[id]; if (!el) return;
  if (editingId) commitEdit();
  editingSection = id;
  el.classList.add('editing');
  const t = el.firstChild;
  t.contentEditable = 'plaintext-only';
  t.focus();
  const range = document.createRange(); range.selectNodeContents(t);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  updateSectionToolbar();
}
function finishSectionLabel(save) {
  const id = editingSection; if (!id) return;
  editingSection = null;
  const el = secEls[id], sec = SEC(id);
  if (el) {
    const t = el.firstChild;
    t.contentEditable = 'false';
    el.classList.remove('editing');
    if (sec && save) {
      const text = t.innerText.replace(/\s+/g, ' ').trim().slice(0, 120);
      if (text !== sec.label) { if (freshSection !== id) checkpoint(); sec.label = text; scheduleSave(); }
    }
    if (sec) t.textContent = sec.label;
  }
  freshSection = null;
  getSelection().removeAllRanges();
  renderSections();
}
sectionsLayer.addEventListener('keydown', e => {
  if (!editingSection) return;
  e.stopPropagation();
  if (e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); finishSectionLabel(true); }
});
sectionsLayer.addEventListener('focusout', () => {
  setTimeout(() => { if (editingSection && document.activeElement !== secEls[editingSection]?.firstChild) finishSectionLabel(true); }, 0);
});

/* live rectangle while right-dragging */
let draftEl = null;
function showDraft(r) {
  if (!draftEl) { draftEl = document.createElement('div'); draftEl.className = 'section draft'; sectionsLayer.appendChild(draftEl); }
  draftEl.style.left = r.x + 'px'; draftEl.style.top = r.y + 'px';
  draftEl.style.width = r.w + 'px'; draftEl.style.height = r.h + 'px';
}
function hideDraft() { if (draftEl) { draftEl.remove(); draftEl = null; } }
const rectFrom = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });


// a note's section: its own (n.section), or else its parent's. false = explicitly in none
function effSec(n) {
  for (let m = n, g = 0; m && g < 60; g++) {
    if (m.section !== undefined) return m.section && SEC(m.section) ? m.section : null;
    m = m.parentId && N(m.parentId);
  }
  return null;
}
/* ---- membership: each note belongs to at most one section (n.section). A section with
   members wraps them: its frame is fitted around them every time things move or zoom ---- */
const secDepth = sec => { let d = 0, p = sec; while (p && p.parent && SEC(p.parent) && d < 20) { p = SEC(p.parent); d++; } return d; };
const secInside = (id, anc) => { let p = SEC(id), g = 0; while (p && p.parent && g++ < 20) { if (p.parent === anc) return true; p = SEC(p.parent); } return false; };
function sectionAt(x, y, except) {
  let best = null;
  for (const sec of allSections()) {
    if (sec.id === except || secAway(sec)) continue;
    if (x >= sec.x && x <= sec.x + sec.w && y >= sec.y && y <= sec.y + sec.h && (!best || sec.w * sec.h < best.w * best.h)) best = sec;
  }
  return best ? best.id : null;
}
// the section a dragged note is dropped into. A small section can't hold the note's middle, so what counts first is where
// the pointer lets go, then the note's middle, then a section the note covers (but not the one it is being pulled out of)
function dropSection(n, pt, was) {
  const c = noteCentre(n), at = pt && sectionAt(pt.x, pt.y), mid = sectionAt(c.x, c.y);
  if (at) return mid && secInside(mid, at) ? mid : at;
  if (mid) return mid;
  const z = size(n.id);
  const under = allSections().filter(s => { if (secAway(s)) return false; const x = s.x + s.w / 2, y = s.y + s.h / 2; return s.id !== was && !(was && secInside(was, s.id)) && x >= n.x && x <= n.x + z.w && y >= n.y && y <= n.y + z.h; });
  return under.length ? under.reduce((a, b) => (b.w * b.h < a.w * a.h ? b : a)).id : null;
}
const noteCentre = n => { const z = size(n.id); return { x: n.x + z.w / 2, y: n.y + z.h / 2 }; };
// claim the notes (and smaller sections) lying in sec's current rectangle
function claimArea(sec) {
  const r = sec, inR = (x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  for (const o of allSections()) {
    if (o.id === sec.id || secInside(sec.id, o.id) || secAway(o)) continue;
    if (inR(o.x, o.y) && inR(o.x + o.w, o.y + o.h) && o.w * o.h < r.w * r.h) { if (!o.parent || !SEC(o.parent) || o.parent === sec.parent) o.parent = sec.id; }
    else if (o.parent === sec.id) o.parent = sec.parent || null;
  }
  for (const n of all()) {
    if (inShut(n)) continue; // goes with its collapsed section
    const c = noteCentre(n);
    const e = effSec(n), mine = e === sec.id || (e && secInside(e, sec.id));
    if (inR(c.x, c.y)) { if (!mine) n.section = sec.id; }
    else if (n.section === sec.id) delete n.section; // falls back to whatever its parent is in
  }
}
// a hidden note is folded into its nearest visible ancestor: the frame wraps that instead
function shownAs(n) { let m = n, g = 0; while (m && foldedAway(m) && m.parentId && g++ < 60) m = N(m.parentId); return m && !foldedAway(m) ? m : null; }
const SEC_PAD = 22, SEC_TOP = 44;
let fitting = false;
function fitSections() {
  if (fitting || !doc.sections) return;
  const list = allSections();
  if (!list.length) return;
  fitting = true;
  try {
    // sections drawn before membership existed: adopt whatever lies inside them now
    for (const sec of list.filter(x => !x.v).sort((a, b) => a.w * a.h - b.w * b.h)) { sec.v = 2; claimArea(sec); }
    const frozen = dragState && (dragState.type === 'move' || (dragState.type === 'section-resize' && dragState.sid));
    // while a section is dragged, the others hold still (so it can be dropped into or out of them)
    const moving = dragState && dragState.type === 'section-move' && dragState.moved ? new Set(dragState.secs) : null;
    const m = Math.max(1, 1 / view().k); // keep the padding readable when zoomed out
    const boxes = {};
    for (const n of all()) {
      const es = effSec(n); if (!es) continue;
      const v = shownAs(n); if (!v || !els[v.id]) continue;
      const z = size(v.id), fold = els[v.id].querySelector('.fold') ? 52 * (scaleNow[v.id] || 1) : 0; // room for the +N badge
      (boxes[es] = boxes[es] || []).push({ x0: v.x, y0: v.y, x1: v.x + z.w + fold, y1: v.y + z.h });
    }
    for (const sec of list.sort((a, b) => secDepth(b) - secDepth(a))) { // innermost first
      const shut = isShut(sec.id), z = shut && (shutSize[sec.id] || SHUT_SIZE);
      if (shut && !fullSize.has(sec)) fullSize.set(sec, { w: sec.w, h: sec.h });
      if (moving && !moving.has(sec.id)) continue;
      if (frozen && (dragState.type === 'move' || dragState.sid === sec.id)) { if (sec.parent && SEC(sec.parent)) (boxes[sec.parent] = boxes[sec.parent] || []).push({ x0: sec.x, y0: sec.y, x1: sec.x + sec.w, y1: sec.y + sec.h }); continue; }
      const b = boxes[sec.id];
      if (b && b.length) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const q of b) { x0 = Math.min(x0, q.x0); y0 = Math.min(y0, q.y0); x1 = Math.max(x1, q.x1); y1 = Math.max(y1, q.y1); }
        let nx = x0 - SEC_PAD * m, ny = y0 - SEC_TOP * m, nw = x1 - x0 + 2 * SEC_PAD * m, nh = y1 - y0 + (SEC_TOP + SEC_PAD) * m;
        if (sec.stretched) { // just stretched by hand (auto-arrange off): remember how far beyond its notes each side reaches
          const q = { l: Math.max(0, Math.round(nx - sec.x)), t: Math.max(0, Math.round(ny - sec.y)), r: Math.max(0, Math.round(sec.x + sec.w - nx - nw)), b: Math.max(0, Math.round(sec.y + sec.h - ny - nh)) };
          delete sec.stretched;
          if (q.l || q.t || q.r || q.b) sec.pad = q; else delete sec.pad;
        }
        if (sec.pad) { const q = sec.pad; nx -= q.l; ny -= q.t; nw += q.l + q.r; nh += q.t + q.b; }
        if (shut) { fullSize.set(sec, { w: nw, h: nh }); nw = z.w * m; nh = z.h * m; }
        if (Math.abs(nx - sec.x) + Math.abs(ny - sec.y) + Math.abs(nw - sec.w) + Math.abs(nh - sec.h) > 0.5) {
          Object.assign(sec, { x: nx, y: ny, w: nw, h: nh });
          placeSection(sec);
        }
      } else if (shut && Math.abs(z.w * m - sec.w) + Math.abs(z.h * m - sec.h) > 0.5) { sec.w = z.w * m; sec.h = z.h * m; placeSection(sec); }
      if (sec.parent && SEC(sec.parent) && !(moving && sec.id === dragState.sid)) (boxes[sec.parent] = boxes[sec.parent] || []).push({ x0: sec.x, y0: sec.y, x1: sec.x + sec.w, y1: sec.y + sec.h });
    }
  } finally { fitting = false; }
  if (selectedSection) positionSectionToolbar();
}
// what moves with a section: notes whose centre is inside it, and sections fully inside it.
// With auto-arrange on, a note's place comes from its tree, so only whole trees whose root is inside move.
function sectionContents(sec) {
  const secs = allSections().filter(o => secInside(o.id, sec.id)).map(o => o.id);
  const fam = new Set([sec.id, ...secs]);
  let notes = all().filter(n => fam.has(effSec(n))).map(n => n.id);
  const isRoot = id => !N(id).parentId || !N(N(id).parentId);
  const rootOf = id => { let n = N(id), g = 0; while (n.parentId && N(n.parentId) && g++ < 60) n = N(n.parentId); return n.id; };
  void rootOf; // notes follow the section's offset in the layout
  void isRoot;
  notes = [...new Set(notes)];
  return { notes, secs };
}

/* ---------------- pointer interaction ---------------- */

let dragState = null;
let spaceDown = false;

function nodeAtPoint(wx, wy, exclude) {
  const list = all().filter(n => !isHidden(n) && !exclude.has(n.id));
  for (let i = list.length - 1; i >= 0; i--) {
    const n = list[i], s = size(n.id);
    if (wx >= n.x && wx <= n.x + s.w && wy >= n.y && wy <= n.y + s.h) return n.id;
  }
  return null;
}
function setDropTarget(id) {
  if (dragState.drop === id) return;
  if (dragState.drop && els[dragState.drop]) els[dragState.drop].classList.remove('drop-target');
  dragState.drop = id;
  if (id && els[id]) els[id].classList.add('drop-target');
}

viewport.addEventListener('pointerdown', e => {
  if (cellAt) { if (e.button === 0 && e.target === document.activeElement) return; document.activeElement.blur(); } // writing in a table: a click in the cell places the caret, one elsewhere ends it
  const hit = e.button === 0 && e.target.closest && e.target.closest('.hit');
  if (hit && !spaceDown) { e.preventDefault(); selectLink(hit.dataset.link); return; }
  const nodeEl = e.target.closest('.node');
  const id = nodeEl && nodeEl.dataset.id;
  if (nodeEl && e.target.closest('.jump') && e.button === 0) {
    e.preventDefault(); e.stopPropagation();
    const t = jumpTargets(id);
    if (t.length === 1) focusNote(t[0], id); else openJumpMenu(id, e.clientX, e.clientY);
    return;
  }
  if (nodeEl && e.target.closest('.body-mark') && e.button === 0 && !spaceDown) { // the description mark keeps the description open, or closes it
    e.preventDefault(); e.stopPropagation();
    togglePin(id);
    return;
  }
  let picture = null;
  if (nodeEl && e.button === 0 && !spaceDown && e.target.closest('.thumb')) {
    e.preventDefault(); e.stopPropagation();
    const th = e.target.closest('.thumb');
    if (document.activeElement === bodyText) bodyText.blur();
    if (e.target.closest('.x')) { removeImage(id, 'note', +th.dataset.i); return; }
    if (!imgOnly(N(id)) || id === editingId) { select(id); openLightbox(th.querySelector('img').src); return; }
    picture = th.querySelector('img').src; // nothing but the picture to hold: dragging it moves the note, a click opens it
  }
  if (!nodeEl && selectedLink) { selectedLink = null; linkBar.hidden = true; drawEdges(); }

  if (e.button === 2) {
    // right-drag on empty canvas (or inside a section) draws a section; a plain right-click does nothing
    if (nodeEl || dragState) return;
    viewport.setPointerCapture(e.pointerId);
    dragState = { type: 'section-draw', sx: e.clientX, sy: e.clientY, moved: false, start: toWorld(e.clientX, e.clientY) };
    return;
  }
  if (dragState && dragState.type === 'section-draw') return;

  // sections: drag the label to move, a corner to resize, click the label to select
  const secEl = !nodeEl && e.button === 0 && !spaceDown && e.target.closest('.sec-label, .sec-h') && e.target.closest('.section');
  if (secEl) {
    const sid = secEl.dataset.sid, sec = SEC(sid);
    if (sid === editingSection && e.target.closest('.sec-label')) return; // let text selection happen
    e.preventDefault();
    if (editingId) commitEdit();
    selectSection(sid);
    viewport.setPointerCapture(e.pointerId);
    const corner = e.target.dataset.corner;
    if (corner) {
      dragState = { type: 'section-resize', sid, corner, sx: e.clientX, sy: e.clientY, moved: false, orig: { ...sec } };
    } else {
      const inside = sectionContents(sec);
      const secs = [sid, ...inside.secs];
      dragState = {
        type: 'section-move', sid, sx: e.clientX, sy: e.clientY, moved: false, ox0: sec.ox || 0, oy0: sec.oy || 0,
        notes: inside.notes, secs,
        start: Object.fromEntries([...inside.notes.map(n => [n, { x: N(n).x, y: N(n).y }]), ...secs.map(s => [s, { x: SEC(s).x, y: SEC(s).y }])]),
      };
    }
    return;
  }

  // pan: middle button or space+drag. A left-drag on empty canvas draws a selection rectangle
  if (e.button === 1 || spaceDown || !nodeEl) {
    if (editingId) commitEdit();
    if (editingSection) finishSectionLabel(true);
    e.preventDefault();
    viewport.setPointerCapture(e.pointerId);
    if (!nodeEl && e.button === 0 && !spaceDown) {
      select(null); selectSection(null);
      dragState = { type: 'marquee', sx: e.clientX, sy: e.clientY, moved: false, start: toWorld(e.clientX, e.clientY) };
      return;
    }
    dragState = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: view().x, vy: view().y };
    viewport.classList.add('panning');
    return;
  }
  if (id === editingId) return; // let text selection happen
  if (e.button === 0 && e.target.closest('.t-add')) { e.preventDefault(); growTable(id, e.target.closest('.t-add').dataset.t); return; }

  if (e.target.classList.contains('fold')) {
    e.stopPropagation(); select(id); if (foldedByHand(id)) toggleFold(id); else toggleCollapse(id); return;
  }

  if (e.target.classList.contains('handle')) {
    e.preventDefault();
    select(id);
    viewport.setPointerCapture(e.pointerId);
    dragState = { type: 'link', id, sx: e.clientX, sy: e.clientY, moved: false, drop: null };
    updateToolbar();
    return;
  }

  e.preventDefault();
  const wasSelected = selectedId === id && !pendingFocus;
  const group = multi.size > 1 && multi.has(id); // dragging one of several selected notes moves them all
  // a child of the note in focus: a click folds/unfolds it and the focus stays on its parent
  const focusKid = !group && !e.altKey && e.button === 0 && focusId && selectedId === focusId && N(id).parentId === focusId && childrenOf(id).length > 0;
  if (!focusKid) select(id);
  const moving = group ? [...new Set([...multi].flatMap(m => [m, ...descendants(m)]))] : [id, ...descendants(id)];
  dragState = {
    type: 'move', id, sx: e.clientX, sy: e.clientY, moved: false, drop: null, wasSelected, group, focusKid, picture, dup: e.altKey,
    moving, exclude: new Set(moving),
    start: Object.fromEntries(moving.map(m => [m, { x: N(m).x, y: N(m).y }])),
  };
  viewport.setPointerCapture(e.pointerId);
});

window.addEventListener('pointermove', e => { lastPointer = { x: e.clientX, y: e.clientY }; });
viewport.addEventListener('pointermove', e => {
  const d = dragState; if (!d) return;
  const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
  if (d.type === 'pan') {
    view().x = d.vx + dx; view().y = d.vy + dy; viewChanged(); return;
  }
  if (!d.moved && Math.hypot(dx, dy) < 4) return;
  if (!d.moved) {
    d.moved = true;
    if (d.type === 'move') {
      hideBody(); // while it is being dragged a note shows only its title
      cancelAnimationFrame(layoutAnim); checkpoint(); els[d.id] && els[d.id].classList.add('dragging'); for (const m of d.moving) d.start[m] = { x: N(m).x, y: N(m).y };
      if (d.dup) { // Alt+drag: a copy stays behind where the selection was
        const tops = d.group ? [...multi] : [d.id];
        insertNotes(packNotes(tops), { keepParents: true });
        render();
      }
    }
    if (d.type === 'section-move' || d.type === 'section-resize') { checkpoint(); secEls[d.sid] && secEls[d.sid].classList.add('dragging'); }
    toolbar.hidden = true; sectionToolbar.hidden = true;
  }
  const w = toWorld(e.clientX, e.clientY);
  const k = view().k;
  if (d.type === 'section-draw') { showDraft(rectFrom(d.start, w)); return; }
  if (d.type === 'marquee') { showDraft(rectFrom(d.start, w)); draftEl.classList.add('marquee'); return; }
  if (d.type === 'section-move') {
    if (d.moved) { // tree notes: shift the section's offset and re-run the layout, so only its notes move
      const sec = SEC(d.sid);
      d.corr = d.corr || { x: 0, y: 0 };
      if (sec) { sec.ox = Math.round(d.ox0 + d.corr.x + dx / k); sec.oy = Math.round(d.oy0 + d.corr.y + dy / k); }
      for (const m of d.notes) { const n = N(m); if (n && !(n.parentId && N(n.parentId)) && d.start[m]) { n.x = Math.round(d.start[m].x + dx / k); n.y = Math.round(d.start[m].y + dy / k); delete n.push; } } // roots keep their own place
      let pos = layoutTargets();
      const a = d.notes.find(m => pos[m] && d.start[m]);
      if (sec && a && !d.corrected) { // the subtree may have jumped when it left its siblings: cancel that once
        d.corrected = true;
        const ex = d.start[a].x + dx / k - pos[a].x, ey = d.start[a].y + dy / k - pos[a].y;
        if (Math.abs(ex) + Math.abs(ey) > 1) { d.corr = { x: ex, y: ey }; sec.ox += Math.round(ex); sec.oy += Math.round(ey); pos = layoutTargets(); }
      }
      for (const id in pos) { const n = N(id); if (!n) continue; putAt(n, pos[id]); if (els[id]) { els[id].style.left = n.x + 'px'; els[id].style.top = n.y + 'px'; } }
      for (const s2 of d.secs) { const o = SEC(s2); if (!o) continue; o.x = Math.round(d.start[s2].x + dx / k); o.y = Math.round(d.start[s2].y + dy / k); placeSection(o); }
      drawEdges();
      return;
    }
    let gx = dx / k, gy = dy / k;
    const s0 = (e.ctrlKey || e.metaKey) && d.secs.length && d.start[d.secs[0]];
    if (s0) { gx = Math.round((s0.x + gx) / GRID) * GRID - s0.x; gy = Math.round((s0.y + gy) / GRID) * GRID - s0.y; }
    for (const m of d.notes) {
      const n = N(m); if (!n) continue;
      n.x = Math.round(d.start[m].x + gx); n.y = Math.round(d.start[m].y + gy); delete n.push;
      if (els[m]) { els[m].style.left = n.x + 'px'; els[m].style.top = n.y + 'px'; }
    }
    for (const s of d.secs) {
      const sec = SEC(s); if (!sec) continue;
      sec.x = Math.round(d.start[s].x + gx); sec.y = Math.round(d.start[s].y + gy);
      placeSection(sec);
    }
    if (d.notes.length) drawEdges();
    return;
  }
  if (d.type === 'section-resize') {
    const o = d.orig, sec = SEC(d.sid); if (!sec) return;
    let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
    if (d.corner.includes('w')) x0 = Math.min(o.x + dx / k, x1 - MIN_SECTION); else x1 = Math.max(x1 + dx / k, x0 + MIN_SECTION);
    if (d.corner.includes('n')) y0 = Math.min(o.y + dy / k, y1 - MIN_SECTION); else y1 = Math.max(y1 + dy / k, y0 + MIN_SECTION);
    Object.assign(sec, { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) });
    placeSection(sec);
    return;
  }
  if (d.type === 'move') {
    const off = snapMove(d, dx / k, dy / k, e.ctrlKey || e.metaKey);
    for (const m of d.moving) {
      const n = N(m);
      n.x = Math.round(d.start[m].x + off.x);
      n.y = Math.round(d.start[m].y + off.y); delete n.push;
      if (els[m]) { els[m].style.left = n.x + 'px'; els[m].style.top = n.y + 'px'; }
    }
    const target = d.group ? null : nodeAtPoint(w.x, w.y, d.exclude);
    setDropTarget(target && target !== N(d.id).parentId ? target : null);
    d.guides = off.guides; drawEdges();
  } else if (d.type === 'link') {
    const target = nodeAtPoint(w.x, w.y, new Set([d.id]));
    setDropTarget(target);
    ghostEdge = { from: d.id, x: w.x, y: w.y };
    drawEdges();
  }
});

const markDropped = ids => { const group = {}; for (const id of ids) if (N(id) && !isChild(N(id))) placedByHand.set(id, group); }; // dragged together, they stay together
// a note with a place of its own beside its parent was dragged: that is its place now
function moveSpot(n, from) {
  const f = spotScale(n.parentId, childrenOf(n.parentId), computeScales(1));
  n.spot = { x: Math.round(n.spot.x + (n.x - from.x) / f), y: Math.round(n.spot.y + (n.y - from.y) / f) };
}
function endDrag(e) {
  const d = dragState; if (!d) return;
  dragState = null;
  viewport.classList.remove('panning');
  if (d.type === 'pan') {
    updateToolbar(); updateSectionToolbar(); return;
  }
  if (d.type === 'marquee') {
    hideDraft();
    if (!d.moved || e.type === 'pointercancel') return;
    const r = rectFrom(d.start, toWorld(e.clientX, e.clientY));
    const hit = all().filter(n => { if (isHidden(n)) return false; const z = size(n.id); return n.x < r.x + r.w && n.x + z.w > r.x && n.y < r.y + r.h && n.y + z.h > r.y; }).map(n => n.id);
    if (hit.length === 1) select(hit[0]); else setMulti(hit);
    updateToolbar();
    return;
  }
  if (d.type === 'section-draw') {
    hideDraft();
    if (!d.moved || e.type === 'pointercancel') return; // a plain right-click: nothing happens, as before
    const r = rectFrom(d.start, toWorld(e.clientX, e.clientY));
    // too small to be on purpose? (measured on screen, so it works at any zoom)
    if (r.w * view().k < 12 && r.h * view().k < 12) return;
    r.w = Math.max(r.w, MIN_SECTION); r.h = Math.max(r.h, MIN_SECTION);
    createSection(r);
    return;
  }
  if (d.type === 'section-move' || d.type === 'section-resize') {
    if (secEls[d.sid]) secEls[d.sid].classList.remove('dragging');
    if (d.moved) {
      if (d.type === 'section-resize' && SEC(d.sid)) {
        claimArea(SEC(d.sid));
        // auto-arrange off: the frame keeps the size you gave it; on: it snaps back around its notes
        if (autoOn()) delete SEC(d.sid).pad; else SEC(d.sid).stretched = true;
      }
      if (d.type === 'section-move' && SEC(d.sid)) { // dropped into (or out of) another section
        const me = SEC(d.sid), pw = toWorld(e.clientX, e.clientY), cx = pw.x, cy = pw.y; // where the pointer lets go
        let best = null;
        for (const o of allSections()) {
          if (d.secs.includes(o.id) || secAway(o) || o.w * o.h <= me.w * me.h) continue;
          if (cx >= o.x && cx <= o.x + o.w && cy >= o.y && cy <= o.y + o.h && (!best || o.w * o.h < best.w * best.h)) best = o;
        }
        me.parent = best ? best.id : null;
      }
      if (d.type === 'section-move' && d.notes.length) { markDropped(d.notes); render(); relayout(); }
      else { renderSections(); drawEdges(); }
      scheduleSave();
    }
    updateSectionToolbar();
    return;
  }
  if (d.drop && els[d.drop]) els[d.drop].classList.remove('drop-target');
  if (d.type === 'move' && d.group) { // several notes moved together: each keeps the place it was dragged to
    if (els[d.id]) els[d.id].classList.remove('dragging');
    if (!d.moved) { setMulti([]); d.group = false; }
    else {
      const set = new Set(d.moving), pt = toWorld(e.clientX, e.clientY);
      const at = sectionAt(pt.x, pt.y), into = at && at !== effSec(N(d.id)) ? at : null; // carried into a section: they all go in
      for (const m of multi) {
        const n = N(m); if (!n || !d.start[m]) continue;
        const dx = n.x - d.start[m].x, dy = n.y - d.start[m].y;
        if (n.parentId && N(n.parentId)) { if (n.spot) { if (!set.has(n.parentId)) moveSpot(n, d.start[m]); } else if (!set.has(n.parentId) && !autoOn()) { addNudge(n, dx, dy); lastNudgeY[n.id] = nudgeOf(n).y; } }
        else { const t = into || dropSection(n, n.id === d.id ? pt : null, effSec(n)); if (t) n.section = t; else delete n.section; for (const c of descendants(n.id)) if (set.has(c) && N(c)) delete N(c).section; }
      }
      const tucked = {};
      for (const m of d.moving) { const s = N(m) && !isChild(N(m)) && effSec(N(m)); if (s && isShut(s)) (tucked[s] = tucked[s] || []).push(m); }
      for (const s in tucked) tuckInto(s, tucked[s]);
      markDropped(d.moving);
      if (autoOn()) alignWho = new Set(d.moving);
      render(); relayout(); scheduleSave(); updateToolbar();
      return;
    }
  }
  if (d.type === 'move') {
    if (els[d.id]) els[d.id].classList.remove('dragging');
    if (d.moved) {
      const dropped = N(d.id);
      let hold = false;
      if (dropped) {
        const was = effSec(dropped);
        const target = d.drop && N(d.drop) ? effSec(N(d.drop)) : dropSection(dropped, toWorld(e.clientX, e.clientY), was);
        const parentSec = dropped.parentId && N(dropped.parentId) ? effSec(N(dropped.parentId)) : null;
        if ((target || null) === parentSec && !(d.drop && !dropped.parentId)) delete dropped.section; // same as its parent: just follow it
        else dropped.section = target || false;
        hold = !d.drop && isChild(dropped) && !dropped.spot && target && target !== parentSec && (target !== was || !!(dropped.nudge && dropped.nudge.any))
          && !all().some(o => o !== dropped && o.parentId === dropped.parentId && effSec(o) === target);
        const went = new Set(d.moving); // the notes under it that moved with it go in or out of the section with it
        for (const c of descendants(dropped.id)) if (went.has(c) && N(c)) delete N(c).section;
      }
      const mn = N(d.id);
      const spot = mn && mn.spot && isChild(mn) && !d.drop && d.start[d.id]; if (spot) moveSpot(mn, spot);
      if (!hold && !spot && !autoOn() && !d.drop && mn && mn.parentId && N(mn.parentId) && d.start[d.id]) {
        const dx = mn.x - d.start[d.id].x, dy = mn.y - d.start[d.id].y;
        addNudge(mn, dx, dy); lastNudgeY[mn.id] = nudgeOf(mn).y; // keep its place among siblings
        if (d.moving.length === 1) for (const c of childrenOf(mn.id)) addNudge(c, -dx, -dy); // Alt: the branch stays put
      }
      if (autoOn() && mn && mn.nudge) { // moved while auto-arrange is on: this note goes back to its arranged place at this zoom level
        const L = zoomLevel(); delete mn.nudge[L]; delete mn.nudge.any; if (!Object.keys(mn.nudge).length) delete mn.nudge;
      }
      if (d.drop && reparent(d.id, d.drop)) {
        if (mn) delete mn.nudge;
        // snap beside new parent
        const p = N(d.drop), ps = size(p.id), n = N(d.id);
        const ox = p.x + ps.w + GAP_X - n.x, oy = 0;
        if (n.x < p.x + ps.w) for (const m of d.moving) { N(m).x += ox; N(m).y += oy; }
        toast('Attached under “' + (p.text || 'note').split('\n')[0].slice(0, 30) + '”', 'Undo', undo);
      }
      if (mn && !d.drop && (hold || !isChild(mn))) tuckInto(effSec(mn), d.moving.filter(m => N(m)));
      markDropped(d.moving);
      if (hold) holdPlace(mn);
      if (autoOn()) alignWho = new Set(d.moving);
      render(); relayout(); scheduleSave();
    } else if (e && e.type === 'pointerup' && !e.altKey && N(d.id) && els[d.id]) {
      if (d.picture) { openLightbox(d.picture); updateToolbar(); return; }
      if (d.focusKid) { // one click folds/unfolds; a double-click moves the focus into that child instead
        const id = d.id, again = focusKidClick && focusKidClick.id === id;
        if (focusKidClick) { clearTimeout(focusKidClick.t); focusKidClick = null; }
        if (again) focusBranch(id);
        else focusKidClick = { id, t: setTimeout(() => { focusKidClick = null; toggleFocusKid(id); }, 260) }; // wait: it may be a double-click
        updateToolbar(); return;
      }
      // click a note: select it and bring its branch into view; click it again (or double-click) to write
      if (d.wasSelected || pendingFocus) { clearTimeout(pendingFocus); pendingFocus = 0; if (!editCellAt(d.id, e.clientX, e.clientY)) editAt(d.id, e.clientX, e.clientY); return; }
      const id = d.id;
      if (openNoteLink(id) && /^mindview:/i.test(N(id).url)) return; // a shortcut: focus went to the linked note
      pendingFocus = setTimeout(() => { pendingFocus = 0; if (N(id) && selectedId === id && !editingId) focusBranch(id); }, 260); // wait: it may be a double-click
      updateToolbar();
      return;
    }
    updateToolbar();
  } else if (d.type === 'link') {
    if (!d.moved) { ghostEdge = null; drawEdges(); addChild(d.id); return; }
    const w = toWorld(e.clientX, e.clientY);
    if (d.drop) { const t = N(d.drop), ts = size(d.drop); ghostEdge = { from: d.id, x: t.x + ts.w / 2, y: t.y + ts.h / 2 }; }
    drawEdges();
    openRelationMenu(d.id, d.drop, w, e.clientX, e.clientY);
  }
}
viewport.addEventListener('pointerup', endDrag);
viewport.addEventListener('pointercancel', endDrag);

viewport.addEventListener('dblclick', e => {
  // the click lands on the canvas (it captures the pointer while you press), so look at what's under it
  const under = document.elementFromPoint(e.clientX, e.clientY) || e.target;
  const nodeEl = under.closest('.node:not(.zhide)');
  if (under.closest('.handle, .fold, .sec-h')) return;
  if (nodeEl) {
    const id = nodeEl.dataset.id;
    // double-click writes (the second click of it already started editing); while writing it selects a word
    clearTimeout(pendingFocus); pendingFocus = 0;
    if (editingId === id || editCellAt(id, e.clientX, e.clientY)) return;
    editAt(id, e.clientX, e.clientY);
    return;
  }
  const label = under.closest('.sec-label');
  if (label) { const sid = label.parentNode.dataset.sid; if (sid !== editingSection) { selectSection(sid); startSectionLabel(sid); } return; }
  const w = toWorld(e.clientX, e.clientY);
  newRootAt(w.x, w.y);
});

viewport.addEventListener('wheel', e => {
  e.preventDefault();
  if (!e.ctrlKey && focusId && N(focusId) && selectedId === focusId && e.deltaY) { // the screen edges give the wheel another job while a note is in focus (checked first: these turns must not stop the camera on its way to the note)
    const dy = e.deltaY * (e.deltaMode === 1 ? 30 : 1);
    if (e.clientX >= innerWidth * (1 - EDGE_ZONE)) { if (descendants(focusId).length) { focusScrollBy(-dy); return; } }
    else if (e.clientX <= innerWidth * EDGE_ZONE && focusSiblings().length > 1) { focusStep(dy > 0 ? 1 : -1); return; }
  }
  cancelAnimationFrame(viewAnim); viewAnimating = false;
  lastPointer = { x: e.clientX, y: e.clientY };
  const trackpadPan = !e.ctrlKey && (Math.abs(e.deltaX) > 0 || (e.deltaMode === 0 && Math.abs(e.deltaY) < 40 && !Number.isInteger(e.deltaY)));
  if (trackpadPan) {
    view().x -= e.deltaX; view().y -= e.deltaY; viewChanged(); return;
  }
  const scale = e.deltaMode === 1 ? 30 : 1;
  const factor = Math.exp(-e.deltaY * scale * (e.ctrlKey ? 0.01 : 0.0018));
  smoothZoom(e.clientX, e.clientY, factor);
}, { passive: false });

// glide toward the wheel's target zoom instead of jumping a notch at a time
let zoomGoal = null, zoomRaf = null;
function smoothZoom(cx, cy, factor) {
  const base = zoomGoal ? zoomGoal.k : view().k;
  zoomGoal = { k: Math.min(MAX_K, Math.max(MIN_K, base * factor)), cx, cy };
  if (zoomRaf) return;
  const step = () => {
    const k = view().k, r = zoomGoal.k / k;
    if (Math.abs(r - 1) < 0.002) { zoomAt(zoomGoal.cx, zoomGoal.cy, r); zoomGoal = null; zoomRaf = null; return; }
    zoomAt(zoomGoal.cx, zoomGoal.cy, Math.pow(r, 0.22));
    zoomRaf = requestAnimationFrame(step);
  };
  zoomRaf = requestAnimationFrame(step);
}

viewport.addEventListener('contextmenu', e => {
  e.preventDefault();
  const jb = e.target.closest && e.target.closest('.jump');
  if (jb) { openJumpMenu(jb.parentElement.dataset.id, e.clientX, e.clientY); return; }
  const under = document.elementFromPoint(e.clientX, e.clientY) || e.target;
  const nodeEl = under.closest && under.closest('.node:not(.zhide)');
  if (nodeEl && under.closest('.handle, .fold') && toggleFold(nodeEl.dataset.id)) return; // fold or unfold its children
  if (nodeEl) openNodeMenu(nodeEl.dataset.id, e.clientX, e.clientY, under.closest('.tbl td, .tbl th'));
});
/* right-click a note: its context menu */
function openNodeMenu(id, sx, sy, cell) {
  if (editingId && editingId !== id) commitEdit();
  clearTimeout(pendingFocus); pendingFocus = 0;
  select(id);
  jumpMenu.innerHTML = '<button class="pm-item" data-copylink="1"><span class="pm-name">Copy link</span></button>' +
    (N(id).url ? '<button class="pm-item" data-unlinkurl="1"><span class="pm-name">Remove link</span></button>' : '') + tableMenu(N(id), cell) +
    modMenuItems().filter(it => !it.show || it.show(N(id))).map(it => `<button class="pm-item" data-moditem="${esc(it.key)}"><span class="pm-name">${esc(typeof it.label === 'function' ? it.label(N(id)) : it.label)}</span></button>`).join('');
  nodeMenuFor = id;
  jumpMenu.classList.add('node-menu');
  jumpMenu.dataset.from = id;
  jumpMenu.hidden = false;
  positionNodeMenu();
  updateToolbar();
}
// the menu sits just right of the note (clear of its + handle and badges), or left of it when there's no room
function positionNodeMenu() {
  if (!nodeMenuFor || jumpMenu.hidden || !N(nodeMenuFor)) return;
  const n = N(nodeMenuFor), z = size(n.id), el = els[n.id];
  const a = toScreen(n.x, n.y), b = toScreen(n.x + z.w, n.y + z.h);
  let right = b.x;
  if (el) for (const c of el.querySelectorAll('.fold, .handle')) right = Math.max(right, c.getBoundingClientRect().right);
  const w = jumpMenu.offsetWidth, h = jumpMenu.offsetHeight;
  let left = right + 10;
  if (left + w > innerWidth - 8) left = Math.max(8, a.x - 10 - w);
  const top = Math.max(50, Math.min(innerHeight - h - 8, a.y));
  jumpMenu.style.left = left + 'px'; jumpMenu.style.top = top + 'px';
}
new MutationObserver(() => { if (jumpMenu.hidden && nodeMenuFor) { nodeMenuFor = null; updateToolbar(); } }).observe(jumpMenu, { attributes: true, attributeFilter: ['hidden'] });
// a note's link is a shortcut that brings that note into focus: paste it onto another note, then click that note
const noteLink = id => 'mindview://' + encodeURIComponent(currentId || 'board') + '/' + id;
function copyText(t) {
  const fallback = () => { const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); };
  try { navigator.clipboard.writeText(t).catch(fallback); } catch (_) { fallback(); }
}

/* ---------------- text editing events ---------------- */

// "- " at the start of a line becomes a round bullet, Enter goes on with the list, Enter on an empty item ends it.
// Done as typing (execCommand), so Ctrl+Z takes it back step by step.
const listBox = e => e.target.closest && e.target.closest('.node.editing > .text, #note-body .nb-text');
function lineBefore(box) { // the text between the start of the line and the caret
  const sel = getSelection(); if (!sel.rangeCount || !sel.isCollapsed || !box.contains(sel.anchorNode)) return null;
  const r = document.createRange(); r.setStart(box, 0); r.setEnd(sel.anchorNode, sel.anchorOffset);
  return r.toString().split('\n').pop();
}
function typeOver(count, text) { // replace the last characters before the caret
  const sel = getSelection(); for (let i = 0; i < count; i++) sel.modify('extend', 'backward', 'character');
  if (text) document.execCommand('insertText', false, text); else document.execCommand('delete');
}
document.addEventListener('input', e => {
  const box = e.inputType === 'insertText' && e.data === ' ' && listBox(e); if (!box) return;
  if (/^[ \t]*- $/.test(lineBefore(box) || '')) typeOver(2, '• ');
});
let breaking = false; // the line break below is our own
document.addEventListener('beforeinput', e => {
  if (breaking || (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph')) return;
  const box = listBox(e), line = box && lineBefore(box), m = line && /^([ \t]*)([-•] )(.*)$/.exec(line); if (!m) return;
  e.preventDefault();
  if (m[3].trim()) { breaking = true; try { document.execCommand('insertLineBreak'); document.execCommand('insertText', false, m[1] + m[2]); } finally { breaking = false; } } else typeOver(line.length, '');
});

nodesLayer.addEventListener('keydown', e => {
  if (!editingId) return;
  e.stopPropagation();
  const id = editingId;
  if (e.key === 'Escape') { e.preventDefault(); commitEdit(); return; }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitEdit(); if (N(id)) addSibling(id); return; }
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitEdit(); return; }
  if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowDown' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); commitEdit(); if (N(id)) { select(id); updateToolbar(); bodyText.focus(); const r = document.createRange(); r.selectNodeContents(bodyText); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); } return; }
});
nodesLayer.addEventListener('input', () => {
  if (!editingId) return;
  measure(); drawEdges();
  if (bodyFor === editingId) positionBody(); // the title wrapped onto more lines: the description moves down with it
});
nodesLayer.addEventListener('focusout', e => {
  if (editingId && els[editingId] && els[editingId].contains(e.target)) {
    // defer so clicks that start a new edit are handled first
    setTimeout(() => { if (editingId && document.activeElement !== els[editingId]?.firstChild) commitEdit(); }, 0);
  }
});

/* ---------------- keyboard ---------------- */

function navigate(dir) {
  const n = selectedId && N(selectedId);
  if (!n) { const r = roots().find(o => !inShut(o)); if (r) { select(r.id); ensureVisible(r.id); } return; }
  let next = null;
  if (dir === 'left') next = n.parentId;
  else if (dir === 'right') {
    if (childrenOf(n.id).length && kidsHidden(n)) zoomToBranch(n.id);
    const kids = childrenOf(n.id).filter(o => !inShut(o)); if (kids.length) next = kids[Math.floor((kids.length - 1) / 2)].id;
  } else {
    const sibs = (n.parentId ? childrenOf(n.parentId) : roots().sort((a, b) => a.y - b.y)).filter(o => !inShut(o));
    const i = sibs.findIndex(s => s.id === n.id);
    const j = dir === 'up' ? i - 1 : i + 1;
    if (sibs[j]) next = sibs[j].id;
  }
  if (next && N(next) && !inShut(N(next))) {
    select(next);
    if (isHidden(N(next))) zoomToBranch(N(next).parentId); else ensureVisible(next);
  }
}

window.addEventListener('keydown', e => {
  if (!$('#help').hidden) {
    if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); $('#help').hidden = true; }
    return;
  }
  if (editingId || editingSection) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const id = selectedId && N(selectedId) ? selectedId : null;
  if (e.key === 'F2' && !id && !(selectedSection && SEC(selectedSection)) && !multi.size) { e.preventDefault(); renameProjectInline(); return; }
  const k = e.key;

  if (dragState && dragState.type === 'section-draw') { // Esc cancels the section being drawn
    if (k === 'Escape') { dragState = null; hideDraft(); }
    return;
  }
  const sid = !id && selectedSection && SEC(selectedSection) ? selectedSection : null;
  if (sid && !ctrl) {
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); deleteSection(sid); return; }
    if (k === 'Enter' || k === 'F2') { e.preventDefault(); startSectionLabel(sid); return; }
    if (k === 'Escape') { selectSection(null); return; }
  }

  if (k === ' ' && !id) { spaceDown = true; viewport.style.cursor = 'grab'; e.preventDefault(); return; }
  if (ctrl && k.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
  if (ctrl && (k.toLowerCase() === 'y' || (k.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
  if (ctrl && k.toLowerCase() === 'n') { e.preventDefault(); newRootCenter(); return; }
  if (ctrl && k.toLowerCase() === 'o') { e.preventDefault(); menu.hidden ? openMenu() : closeMenu(); return; }
  if (!menu.hidden && k === 'Escape') { closeMenu(); return; }
  if (ctrl && k.toLowerCase() === 'l') { e.preventDefault(); tidy(); return; }
  if (ctrl && k === '0') { e.preventDefault(); fitAll(); return; }
  if (ctrl && (k === '=' || k === '+')) { e.preventDefault(); zoomCenter(1.25); return; }
  if (ctrl && k === '-') { e.preventDefault(); zoomCenter(0.8); return; }
  if (ctrl && e.shiftKey && k.toLowerCase() === 'i' && host) { host.toggleDevTools(); return; }
  if (k === '?') { openHelp(); return; }

  if (k === 'Escape') { if (!relMenu.hidden) closeRelationMenu(); jumpMenu.hidden = true; if (selectedLink) { selectedLink = null; linkBar.hidden = true; drawEdges(); } select(null); return; }
  if (selectedLink && (k === 'Delete' || k === 'Backspace')) { e.preventDefault(); checkpoint(); deleteLink(selectedLink); return; }
  if (multi.size > 1) {
    if (k === 'Escape') { setMulti([]); return; }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); deleteMany([...multi]); return; }
  }
  if (k.startsWith('Arrow')) { e.preventDefault(); navigate(k.slice(5).toLowerCase()); return; }
  if (!id) return;
  if (k === 'Tab') { e.preventDefault(); addChild(id); return; }
  if (k === 'Enter' && ctrl) { e.preventDefault(); addSibling(id); return; }
  if (k === 'Enter' || k === 'F2') { e.preventDefault(); startEditing(id, false); return; }
  if (k === ' ') { e.preventDefault(); toggleCollapse(id); return; }
  if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); deleteNode(id); return; }
  if (!ctrl && ['1', '2', '3'].includes(k)) { setSize(id, SIZES[+k - 1]); return; }
});
window.addEventListener('keyup', e => {
  if (e.key === ' ') { spaceDown = false; viewport.style.cursor = ''; }
});

/* ---------------- chrome buttons ---------------- */

toolbar.addEventListener('pointerdown', e => e.stopPropagation());
sectionToolbar.addEventListener('pointerdown', e => e.stopPropagation());
sectionToolbar.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !selectedSection) return;
  const sid = selectedSection;
  if (b.dataset.color) setSectionColor(sid, b.dataset.color);
  else if (b.id === 'st-rename') startSectionLabel(sid);
  else if (b.id === 'st-link') { copyText(noteLink(sid)); toast('Link copied: paste it onto a note to make that note a shortcut to this section'); }
  else if (b.id === 'st-delete') deleteSection(sid);
});
toolbar.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !selectedId) return;
  const id = selectedId;
  if (b.dataset.size) setSize(id, b.dataset.size);
  else if (b.dataset.color && multi.size > 1 && multi.has(id)) { checkpoint(); for (const m of multi) if (N(m)) paintNote(N(m), b.dataset.color); render(); scheduleSave(); }
  else if (b.dataset.color) setColor(id, b.dataset.color);
  else if (b.id === 'nt-child') addChild(id);
  else if (b.id === 'nt-collapse') toggleCollapse(id);
  else if (b.id === 'nt-detach') { checkpoint(); reparent(id, null); render(); relayout(); scheduleSave(); }
  else if (b.id === 'nt-unlink') { checkpoint(); delete N(id).url; render(); updateToolbar(); scheduleSave(); toast('Link removed'); }
  else if (b.id === 'nt-delete') deleteNode(id);
});

/* no hover tooltips: every title attribute becomes an aria-label (kept for screen readers) */
function stripTitles(root) {
  const list = root.querySelectorAll ? root.querySelectorAll('[title]') : [];
  for (const el of [root, ...list]) {
    if (!el.getAttribute || !el.hasAttribute('title')) continue;
    const t = el.getAttribute('title');
    if (t) el.setAttribute('aria-label', t);
    el.removeAttribute('title');
  }
}
stripTitles(document.body);
new MutationObserver(ms => { for (const m of ms) { if (m.type === 'attributes') stripTitles(m.target); else m.addedNodes.forEach(n => n.nodeType === 1 && stripTitles(n)); } })
  .observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
$('#btn-tidy').onclick = tidy;
$('#btn-auto').onclick = () => {
  doc.autoLayout = !autoOn(); paintAuto(); scheduleSave();
  toast(autoOn() ? 'Auto on: what you add or move from now on is arranged for you' : 'Auto off: place notes and stretch sections by hand');
};
function paintAuto() { $('#btn-auto').classList.toggle('on', autoOn()); }
$('#btn-help').onclick = openHelp;
/* ---------------- Share: live sync (live.js in the main process) ---------------- */
const shareMenu = $('#share-menu'), shareBusy = $('#share-busy');
let shareView = null, shareMsg = null;
const shareCall = async (method, ...args) => {
  if (!host || !host.share) throw new Error('Sharing works in the desktop app.');
  const r = await host.share(method, ...args);
  if (r.error) { const e = new Error(r.error); e.code = r.code; throw e; }
  return r.ok;
};
async function shareBusyWhile(text, fn) {
  $('#share-busy-text').textContent = text; shareBusy.hidden = false;
  try { return await fn(); } finally { shareBusy.hidden = true; }
}
// everything on screen goes to disk first, so the shared copy is made from what you see
function flushForShare() { if (editingId) finishEditing(true); clearTimeout(saveTimer); saveTimer = null; doc.updated = Date.now(); store.saveSync(currentId, serialize()); saveState.textContent = 'Saved'; saveState.className = 'save-state'; }
function reloadAfterShare() { openProject(currentId); return placing; } // done once what was arranged is in place
/* live sync (main process, live.js): what the others change comes in while you work */
// main asks for what is on screen before it combines it with the others' changes; saving waits until liveApply
function liveTake(id) {
  if (id !== currentId) return 'closed';
  if (editingId || editingSection || dragState || (document.activeElement && document.activeElement.isContentEditable)) return 'busy';
  clearTimeout(saveTimer); saveTimer = null;
  clearTimeout(liveHold); liveHold = setTimeout(() => { liveHold = 0; }, 3000);
  return serialize();
}
function liveApply(id, text) {
  clearTimeout(liveHold); liveHold = 0;
  if (id !== currentId) return;
  const d = JSON.parse(text);
  const keep = { view: doc.view, viewSet: doc.viewSet };
  for (const k of Object.keys(doc)) if (!(k in d)) delete doc[k];
  Object.assign(doc, d, keep);
  spreadReset();
  normalizeDoc();
  touch();
  if (selectedId && !N(selectedId)) selectedId = null;
  if (selectedLink && !linkById(selectedLink)) selectedLink = null;
  if (selectedSection && !SEC(selectedSection)) selectedSection = null;
  render(); fromCanon(); render();
  paintProjectName();
  saveState.textContent = 'Saved'; saveState.className = 'save-state';
}
function liveChanged(id) { if (id === currentId) refreshShare(); }
async function refreshShare() {
  try { liveState = await shareCall('liveStatus', currentId); } catch (_) { liveState = null; }
  if (!shareMenu.hidden) paintShare();
}
function paintShare() {
  let h = '';
  const msg = shareMsg ? `<div class="${shareMsg.err ? 'sh-err' : 'sh-ok'}">${esc(shareMsg.err || shareMsg.ok)}</div>` : '';
  if (!host || !host.share) h = '<div class="sh-note" style="padding-top:8px">Sharing works in the desktop app.</div>';
  else {
    const lv = liveState || {};
    h += '<div class="pm-label">Live</div>';
    if (lv.live) {
      h += `<div class="sh-row"><span class="sh-grow"><span class="lv-dot${lv.connected ? ' on' : ''}"></span>${lv.connected ? 'Live' : 'Connecting…'}</span><span class="sh-link" data-act="live-copy">Copy link</span>${shareView === 'live-stop' ? '' : '<span class="sh-link" data-act="live-stop">Stop</span>'}</div>`;
      if (shareView === 'live-stop') h += '<div class="pm-confirm sh-stop"><span>Stop live sync?</span><button data-act="live-stop-here">Only here</button><button class="pm-danger" data-act="live-end">For everyone</button><button data-act="back">Cancel</button></div>';
    } else if (shareView === 'live-join') {
      h += `<form class="pm-form" data-form="livejoin"><input id="sh-live" placeholder="Live link"><button class="pm-ok">Join</button></form>
        <div class="sh-note"><span class="sh-link" data-act="back">Back</span></div>`;
    } else h += '<button class="sh-big" data-act="live-start">Go live</button><button class="sh-big quiet" data-act="live-join">Join with a link</button>';
  }
  const keep = document.activeElement && shareMenu.contains(document.activeElement) && document.activeElement.id ? { id: document.activeElement.id, v: document.activeElement.value } : null;
  shareMenu.innerHTML = msg + h;
  if (keep && $('#' + keep.id)) { $('#' + keep.id).value = keep.v; $('#' + keep.id).focus(); }
}
const underButton = (menu, btn) => { menu.style.right = 'auto'; menu.style.left = Math.max(8, Math.min(btn.getBoundingClientRect().left, innerWidth - menu.offsetWidth - 8)) + 'px'; };
function openShare() { shareView = null; shareMsg = null; shareMenu.hidden = false; underButton(shareMenu, $('#btn-share')); $('#btn-share').classList.add('open'); paintShare(); refreshShare(); }
function closeShare() { shareMenu.hidden = true; $('#btn-share').classList.remove('open'); }
async function shareDo(text, fn) {
  shareMsg = null;
  try { await shareBusyWhile(text, fn); } catch (e) { shareMsg = { err: e.message }; }
  shareView = shareMsg && shareMsg.err ? shareView : null;
  if (!(shareMsg && shareMsg.err) && document.activeElement && shareMenu.contains(document.activeElement)) document.activeElement.blur(); // done: clear the field
  await refreshShare(); paintShare();
}
const shareActions = {
  back: () => { shareView = null; shareMsg = null; paintShare(); },
  'live-start': () => shareDo('Going live…', async () => { flushForShare(); const r = await shareCall('liveStart', currentId); await shareCall('copy', r.link); shareMsg = { ok: 'Live. The link is copied: send it to the people you work with.' }; }),
  'live-copy': async () => { if (!liveState || !liveState.link) return; await shareCall('copy', liveState.link); shareMsg = { ok: 'Link copied.' }; paintShare(); },
  'live-join': () => { shareView = 'live-join'; paintShare(); const i = $('#sh-live'); if (i) i.focus(); },
  'live-stop': () => { shareView = 'live-stop'; paintShare(); },
  'live-stop-here': () => shareDo('Stopping…', async () => { await shareCall('liveStop', currentId); }),
  'live-end': () => shareDo('Stopping…', async () => { await shareCall('liveEnd', currentId); }),
};
const shareForms = {
  livejoin: v => shareDo('Joining…', async () => { flushForShare(); const r = await shareCall('liveJoin', v); openProject(r.id); shareMsg = { ok: r.already ? 'You already have this project. Switched to it.' : 'Joined “' + (r.name || r.id) + '”.' }; }),
};
$('#btn-share').addEventListener('click', e => { e.stopPropagation(); if (shareMenu.hidden) openShare(); else closeShare(); });
shareMenu.addEventListener('pointerdown', e => e.stopPropagation());
shareMenu.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeShare(); });
shareMenu.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (el && shareActions[el.dataset.act]) { e.preventDefault(); shareActions[el.dataset.act](el); } });
shareMenu.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target.closest('form'), v = (f.querySelector('input').value || '').trim();
  if (v && shareForms[f.dataset.form]) shareForms[f.dataset.form](v);
});
document.addEventListener('pointerdown', e => { if (!shareMenu.hidden && !e.target.closest('#share-menu, #btn-share')) closeShare(); });

$('#help-close').onclick = () => ($('#help').hidden = true);
$('#help').addEventListener('pointerdown', e => { if (e.target.id === 'help') $('#help').hidden = true; });
// Light / dark. With theme mods installed (tag "Theme"), the button opens a list of every theme instead.
const themeMenu = $('#theme-menu');
// Themes that come with Mindview start in the Library; the ones added to the collection are listed here.
// (Dark and Light are always there.) Removing one sends it back to the Library.
function themesIn() {
  settings.mods = settings.mods || {};
  if (!settings.mods.themesIn) { // first run with this: keep what is in use, unless it was removed before
    const t = settings.themes || { global: { key: ':dark' }, projects: {} }, hid = settings.mods.hidden || [];
    settings.mods.themesIn = [...new Set([t.global, ...Object.values(t.projects || {})].map(e => e && e.key).filter(k => k && k[0] !== ':' && !hid.includes(k)))];
    delete settings.mods.hidden; store.setSettings({ mods: settings.mods });
  }
  return settings.mods.themesIn;
}
const shelved = () => (settings.mods.shelved = settings.mods.shelved || []); // things I made, moved to the Library
const themeInCollection = m => m.from === 'user' ? !shelved().includes(m.id) : themesIn().includes(m.id);
const themeMods = () => { refreshMods(); return modMetas.filter(m => isThemeMod(m) && themeInCollection(m)); };
// Theme choice lives in the user's own settings, never in a project: { global: entry, projects: { pid: entry } },
// entry = { key: ':dark' | ':light' | full theme mod id, mode: 'dark' | 'light', accent: accent (partial) theme id or null }
function isThemeMod(m) { return (m.tags || []).some(t => t.toLowerCase() === 'theme'); }
const isThemeId = id => { const m = modMeta(id); return !!m && isThemeMod(m); };
function themeState() {
  if (!settings.themes) { // first run with this: take over what was on before
    const old = ((settings.mods || {}).global || []).find(isThemeId);
    settings.themes = { global: old ? { key: old, mode: uiTheme } : { key: ':' + uiTheme, mode: uiTheme }, projects: {} };
  }
  settings.themes.projects = settings.themes.projects || {};
  for (const e of [settings.themes.global, ...Object.values(settings.themes.projects)]) { // older choices: an accent picked on its own sat on Dark or Light
    const m = e.key[0] !== ':' && modMeta(e.key); if (m && m.partial) { e.accent = e.key; e.key = ':' + e.mode; }
  }
  return settings.themes;
}
const themeEntry = () => { const t = themeState(); return t.projects[currentId] || t.global; };
const themeHere = () => !!themeState().projects[currentId];
const usable = k => !!k && k[0] !== ':' && !!modMeta(k) && themeInCollection(modMeta(k));
const themeActive = () => { const k = themeEntry().key; return usable(k) ? k : null; }; // the full theme (null = plain Dark or Light)
const accentActive = () => { const k = themeEntry().accent; return usable(k) ? k : null; };
const saveThemes = () => store.setSettings({ themes: settings.themes });
function applyThemeMode() { const e = themeEntry(); const m = themeActive() && modMeta(e.key); const mode = m && m.base ? m.base : e.mode; if (mode !== uiTheme) setTheme(mode, false); }
function paintThemes() {
  const act = themeActive();
  const row = (key, name, on, part) => `<div class="ai-row ai-agent${on ? ' on' : ''}" data-theme="${esc(key)}"><span class="ai-radio"></span><b>${esc(name)}</b>${part ? '<span class="ai-state">Partial</span>' : ''}</div>`;
  const mods = host && host.modsList ? themeMods() : [];
  const parts = mods.filter(m => m.partial);
  const full = row(':dark', 'Dark', !act && uiTheme === 'dark') + row(':light', 'Light', !act && uiTheme === 'light') + mods.filter(m => !m.partial).map(m => row(m.id, m.name, act === m.id)).join('');
  themeMenu.classList.toggle('two', parts.length > 0);
  themeMenu.innerHTML = (parts.length ? `<div class="tm-cols"><div><div class="pm-label">Full themes</div>${full}</div><div><div class="pm-label">Accents</div>${parts.map(m => row(m.id, m.name, accentActive() === m.id)).join('')}</div></div>` : full)
    + `<div class="tm-sep"></div><button class="tm-scope${themeHere() ? ' on' : ''}" data-tm="scope"><span class="switch"></span>This project only</button>`
    + (host && host.modsList ? `<button class="tm-act" data-tm="manage"><svg viewBox="0 0 20 20"><path d="M10 3a7 7 0 1 0 0 14c1 0 1.500-.7 1.500-1.500 0-1.200-1-1.500-1-2.500 0-.8.7-1.500 1.500-1.500H14a3 3 0 0 0 3-3C17 5.500 14 3 10 3z"/><circle cx="6.500" cy="9" r=".9"/><circle cx="9" cy="6" r=".9"/><circle cx="12.500" cy="6.500" r=".9"/></svg>Manage themes</button>` : '');
}
// a removed theme: wherever it was chosen, fall back to the plain Dark or Light it sat on
function forgetTheme(id) { const t = themeState(); for (const e of [t.global, ...Object.values(t.projects)]) { if (e.key === id) e.key = ':' + e.mode; if (e.accent === id) e.accent = null; } }
async function setThemeScope(here) {
  const t = themeState();
  if (here) t.projects[currentId] = { ...t.global, ...(t.projects[currentId] || {}) }; else delete t.projects[currentId];
  saveThemes(); await refreshTheme();
}
function closeThemes() { themeMenu.hidden = true; $('#btn-theme').classList.remove('open'); }
async function pickTheme(key) {
  const t = themeState(), m = key[0] === ':' ? null : modMeta(key);
  const e = { ...themeEntry() };
  if (m && m.partial) e.accent = e.accent === key ? null : key; // accents go on top of the theme; the same one again takes it off
  else { e.key = key; e.mode = key[0] === ':' ? key.slice(1) : m && m.base ? m.base : uiTheme; }
  if (themeHere()) t.projects[currentId] = e; else t.global = e;
  saveThemes(); await refreshTheme();
}
async function refreshTheme() {
  applyThemeMode(); store.setSettings({ theme: uiTheme }); await syncMods(); render();
  if (!modsMenu.hidden) paintMods();
}
$('#btn-theme').addEventListener('click', e => {
  e.stopPropagation();
  if (!themeMenu.hidden) return closeThemes();
  themeMenu.hidden = false; $('#btn-theme').classList.add('open'); paintThemes(); underButton(themeMenu, $('#btn-theme'));
});
themeMenu.addEventListener('pointerdown', e => e.stopPropagation());
themeMenu.addEventListener('click', async e => {
  const a = e.target.closest('[data-tm]');
  if (a && a.dataset.tm === 'scope') { await setThemeScope(!themeHere()); paintThemes(); return; }
  if (a) { closeThemes(); openMods('themes'); return; }
  const r = e.target.closest('[data-theme]'); if (!r) return; await pickTheme(r.dataset.theme); closeThemes();
});
document.addEventListener('pointerdown', e => { if (!themeMenu.hidden && !e.target.closest('#theme-menu, #btn-theme')) closeThemes(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !themeMenu.hidden) closeThemes(); });
$('#z-in').onclick = () => zoomCenter(1.25);
$('#z-out').onclick = () => zoomCenter(0.8);
$('#z-fit').onclick = () => fitAll();
$('#z-level').onclick = () => {
  const v = view(), cx = innerWidth / 2, cy = innerHeight / 2, f = 1 / v.k;
  animateView({ x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f, k: 1 }, 220);
};

// top of the help card: which build is running, and checking for a newer one
let updReady = 0; // a newer build already downloaded: the button restarts into it
function showUpdate(r) {
  const b = $('#help-update');
  b.disabled = false;
  if (r.state === 'ready') { updReady = r.build; b.textContent = `Restart to update to build ${r.build}`; }
  else if (r.state === 'latest') { b.textContent = 'Up to date'; b.disabled = true; }
  else if (r.state === 'checking') { b.textContent = 'Checking…'; b.disabled = true; }
  else if (r.state === 'off') { b.textContent = 'Running from source'; b.disabled = true; }
  else b.textContent = 'Could not check. Try again';
}
$('#help-update').onclick = async () => {
  if (!host || !host.checkUpdate) return;
  if (updReady) { host.restart(); return; }
  showUpdate({ state: 'checking' });
  showUpdate(await host.checkUpdate());
};
function openHelp() {
  $('.help-ver').hidden = !(host && host.build);
  if (host && host.build) { $('#help-build').textContent = 'Mindview build ' + host.build(); if (!updReady) { const b = $('#help-update'); if (b.textContent !== 'Checking…') { b.disabled = false; b.textContent = 'Check for updates'; } } }
  if (host) $('#help-path').textContent = 'Your notes are saved automatically, one file per project, in ' + host.dataPath() + '\\projects';
  else $('#help-path').textContent = 'Browser preview: notes are saved in this browser only.';
  $('#help').hidden = false;
}

function setTheme(t, save) {
  uiTheme = t === 'light' ? 'light' : 'dark';
  if (save) store.setSettings({ theme: uiTheme });
  document.body.classList.toggle('theme-dark', uiTheme === 'dark');
  document.body.classList.toggle('theme-light', uiTheme === 'light');
  if (host) host.setTheme(uiTheme);
  paintSwatches();
  if (save) { render(); scheduleSave(); }
}

let toastTimer = null;
function toast(text, action, fn) {
  const t = $('#toast');
  $('#toast-text').textContent = text;
  const a = $('#toast-action');
  a.hidden = !action; a.textContent = action || '';
  a.onclick = () => { t.hidden = true; fn && fn(); };
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 5000);
}

window.addEventListener('resize', () => { positionToolbar(); positionSectionToolbar(); });

/* ---------------- projects ---------------- */

function resetCanvas() {
  if (editingId) commitEdit();
  if (saveTimer) saveNow();
  spreadReset();
  cancelAnimationFrame(layoutAnim); cancelAnimationFrame(viewAnim);
  if (zoomRaf) { cancelAnimationFrame(zoomRaf); zoomRaf = null; zoomGoal = null; }
  if (editingSection) finishSectionLabel(true);
  for (const id in els) { els[id].remove(); delete els[id]; }
  for (const id in measuredScale) delete measuredScale[id];
  for (const id in secEls) { secEls[id].remove(); delete secEls[id]; }
  selectedSection = null; freshSection = null; sectionToolbar.hidden = true;
  for (const id in sizeCache) delete sizeCache[id];
  for (const id in scaleNow) delete scaleNow[id];
  undoStack.length = 0; redoStack.length = 0;
  selectedId = null; editingId = null; freshId = null; selectedLink = null; jumpHistory = [];
  linkBar.hidden = true; jumpMenu.hidden = true; relMenu.hidden = true;
  lastK = null; lastDepth = null; gestureAnchor = null; focusId = null; focusOpen.clear(); focusScroll = focusScrollGoal = 0;
  migrated = false; wasFolded.length = 0;
  toolbar.hidden = true; $('#toast').hidden = true;
}

/* ---- notes an AI app arranged in a row or a grid (doc.toPlace, written by mcp-server.js with guessed sizes):
   placed again here by their real sizes at 100%, pictures included ---- */
let placing = Promise.resolve();
function gridPlaces(cells, columns, gap, x0, y0) { // the same rule as in mcp-server.js
  const colL = [], colR = [], rowT = [], rowB = [];
  cells.forEach((c, i) => { const q = i % columns, p = Math.floor(i / columns); colL[q] = Math.max(colL[q] || 0, c.l); colR[q] = Math.max(colR[q] || 0, c.r); rowT[p] = Math.max(rowT[p] || 0, c.t); rowB[p] = Math.max(rowB[p] || 0, c.b); });
  const xs = [], ys = []; let x = x0, y = y0;
  colL.forEach((l, q) => { xs[q] = x + l; x = xs[q] + colR[q] + gap; });
  rowT.forEach((t, p) => { ys[p] = y + t; y = ys[p] + rowB[p] + gap; });
  return cells.map((_, i) => ({ x: Math.round(xs[i % columns]), y: Math.round(ys[Math.floor(i / columns)]) }));
}
async function settlePlaces() {
  if (!Array.isArray(doc.toPlace)) { delete doc.toPlace; return; }
  const mine = doc, wait = ms => new Promise(res => setTimeout(res, ms));
  const famOf = p => (p.ids || []).filter(N).flatMap(id => [id, ...descendants(id)]);
  const ids = [...new Set(doc.toPlace.flatMap(famOf))];
  for (const id of ids) if (els[id]) ungone(id);
  const pics = ids.flatMap(id => (els[id] ? [...els[id].querySelectorAll('.imgs img, .pin-body img')] : [])).filter(i => !i.complete);
  if (pics.length) await Promise.race([wait(4000), Promise.all(pics.map(i => new Promise(res => { i.addEventListener('load', res); i.addEventListener('error', res); })))]);
  while (doc === mine && (dragState || editingId || cellAt || viewAnimating)) await wait(300);
  if (doc !== mine || !Array.isArray(doc.toPlace)) return;
  const plans = doc.toPlace; delete doc.toPlace;
  const canon = canonNodes(), k = view().k;
  cancelAnimationFrame(layoutAnim);
  for (const p of plans) {
    const list = (p.ids || []).filter(i => canon[i]), par = list.length && isChild(N(list[0])) ? N(list[0]).parentId : null;
    if (!list.length || list.some(i => (isChild(N(i)) ? N(i).parentId : null) !== par)) continue;
    // everything unfolded, at 100%
    doc.nodes = Object.fromEntries(Object.entries(canon).map(([i, n]) => [i, { ...n }])); touch(); spreadReset();
    let cells, below = 0;
    forcedDepth = 99; view().k = 1;
    try {
      applyScales(1, true);
      for (const i of ids) delete sizedAt[i];
      sizeUp([...new Set([...list.flatMap(i => [i, ...descendants(i)]), ...(par ? [par] : [])])]);
      const pos = layoutTargets();
      cells = list.map(i => {
        const o = pos[i], c = { l: 0, t: 0, r: 0, b: 0 };
        const walk = j => { const q = pos[j], z = size(j); c.l = Math.max(c.l, o.x - q.x); c.t = Math.max(c.t, o.y - q.y); c.r = Math.max(c.r, q.x + z.w - o.x); c.b = Math.max(c.b, q.y + z.h - o.y); if (!kidsHidden(N(j))) for (const h of childrenOf(j)) walk(h.id); };
        walk(i); return c;
      });
      if (par) below = size(par).h + 60;
    } finally { forcedDepth = null; view().k = k; }
    const off = n => { let x = 0, y = 0, s = SEC(effSec(n)), g = 0; while (s && g++ < 20) { x += s.ox || 0; y += s.oy || 0; s = SEC(s.parent); } return { x, y }; };
    const at = gridPlaces(cells, Math.max(1, p.columns || 1), p.gap || 0, p.x || 0, p.y == null ? below : p.y);
    list.forEach((i, q) => {
      if (!par) { canon[i] = { ...canon[i], x: at[q].x, y: at[q].y }; return; }
      const a = off(N(i)), b = off(N(par));
      canon[i] = { ...canon[i], spot: { x: at[q].x - a.x + b.x, y: at[q].y - a.y + b.y } };
    });
  }
  doc.nodes = canon; touch(); spreadReset();
  for (const i in measuredScale) delete measuredScale[i];
  for (const i in sizeCache) delete sizeCache[i];
  render(); fromCanon(); settleLayout(); render(); scheduleSave();
}

function openProject(id) {
  if (modsMenu && !modsMenu.hidden) closeMods();
  if (currentId && currentId !== id) { if (editingId) commitEdit(); store.saveSync(currentId, serialize()); }
  resetCanvas();
  currentId = id;
  doc = { version: 1, view: { x: 0, y: 0, k: 1 }, nodes: {}, links: [], sections: {} };
  load(id);
  delete doc.theme;
  doc.name = doc.name || 'Untitled project';
  store.setSettings({ lastProject: id });
  paintProjectName();
  paintAuto();
  try { applyFonts(); } catch (_) { /* fonts not set up yet: done once they are */ }
  applyView();
  render();
  fromCanon();
  if (migrated && !doc.needsTidy) {
    // notes that used to be folded were never laid out: place them now
    if (autoOn()) doc.needsTidy = true;
    else {
      for (const nid of wasFolded.sort((a, b) => depthOf(N(a)) - depthOf(N(b)))) if (N(nid)) applyLayoutNow(nid);
      scheduleSave();
    }
  }
  if (doc.needsTidy) {
    const pos = layoutTargets();
    for (const nid in pos) putAt(N(nid), pos[nid], Math.round(pos[nid].x), Math.round(pos[nid].y));
    delete doc.needsTidy;
    render(); scheduleSave();
  }
  placing = settlePlaces();
  if (!doc.viewSet) requestAnimationFrame(() => { fitAll(false); doc.viewSet = true; });
  setTimeout(() => { if (host && host.share) refreshShare(); }, 0);
  refreshMods(); applyThemeMode(); syncMods().then(() => { modEmit('open', doc); checkMissingMods(); });
}

function paintProjectName() {
  $('#project-name').textContent = doc.name;
  document.title = doc.name + ' · Mindview';
  if (host) host.setTitle(document.title);
}

// F2 with nothing selected: rename the project right in the top bar
function renameProjectInline() {
  closeMenu();
  const el = $('#project-name'), before = doc.name || '';
  el.contentEditable = 'plaintext-only'; el.spellcheck = false; el.classList.add('renaming'); el.focus();
  const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  let done = false;
  const end = save => {
    if (done) return; done = true;
    el.removeEventListener('keydown', onKey, true); el.removeEventListener('blur', onBlur);
    const name = el.textContent.replace(/\s+/g, ' ').trim().slice(0, 120);
    el.contentEditable = 'false'; el.classList.remove('renaming'); getSelection().removeAllRanges();
    if (save && name && name !== before) { doc.name = name; scheduleSave(); }
    paintProjectName();
  };
  const onKey = e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); end(true); } else if (e.key === 'Escape') { e.preventDefault(); end(false); } };
  const onBlur = () => end(true);
  const noClick = e => { if (e.key === ' ') e.preventDefault(); }; // a space in a button would press it
  el.addEventListener('keyup', noClick, true);
  el.addEventListener('keydown', onKey, true); el.addEventListener('blur', onBlur);
}

/* project menu */
const menu = $('#project-menu');
const ARCHIVE_ICON = '<svg viewBox="0 0 20 20"><path d="M3.500 4.500h13v3h-13zM4.500 7.500v8h11v-8M8 10.500h4"/></svg>';
let menuMode = null; // null | 'new' | 'delete' | 'archive' (the archived projects)
let menuTarget = null; // the project a delete is about
function openMenu() { menuMode = null; paintMenu(); menu.hidden = false; $('#project-btn').classList.add('open'); }
function closeMenu() { menu.hidden = true; menuMode = null; $('#project-btn').classList.remove('open'); }
function esc(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function archiveProject(id) {
  const wasOpen = id === currentId, p = store.list().find(o => o.id === id), next = store.list().find(o => o.id !== id);
  if (!p || !next) return;
  if (wasOpen) { if (editingSection) finishSectionLabel(true); flushForShare(); }
  if (!store.archive(id)) { toast('Could not archive the project'); return; }
  if (wasOpen) { currentId = null; openProject(next.id); }
  paintMenu();
  toast('Project archived', 'Undo', () => restoreProject(id, wasOpen));
}
function restoreProject(id, open = true) {
  if (!store.restore(id)) { toast('Could not restore the project'); return; }
  if (open) { openProject(id); closeMenu(); } else if (!menu.hidden) paintMenu();
}
function paintArchive(list) {
  menu.innerHTML = '<button class="pm-act" data-act="cancel"><span class="pm-ic">‹</span>Archive</button><div class="pm-sep"></div><div class="pm-list">' +
    list.map(p => `<div class="pm-row pm-archived"><span class="pm-name">${esc(p.name)}</span><button class="pm-ok" data-restore="${esc(p.id)}">Restore</button></div>`).join('') + '</div>';
}
function paintMenu() {
  const list = store.list(), archived = store.archived();
  if (menuMode === 'archive' && archived.length) { paintArchive(archived); return; }
  let html = '<div class="pm-label">Projects</div><div class="pm-list">';
  for (const p of list) {
    html += `<div class="pm-row"><button class="pm-item${p.id === currentId ? ' current' : ''}" data-open="${esc(p.id)}">
      <span class="pm-dot"></span><span class="pm-name">${esc(p.name)}</span></button>${list.length > 1 ? `<button class="pm-trash pm-archive" data-archive="${esc(p.id)}" aria-label="Archive ${esc(p.name)}">${ARCHIVE_ICON}</button><button class="pm-trash" data-trash="${esc(p.id)}" aria-label="Delete ${esc(p.name)}"><svg viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6M8.500 9v4M11.500 9v4"/></svg></button>` : ''}</div>`;
  }
  html += '</div><div class="pm-sep"></div>';
  if (menuMode === 'new' || menuMode === 'rename') {
    html += `<form class="pm-form" data-form="${menuMode}">
      <input id="pm-input" maxlength="120" placeholder="${menuMode === 'new' ? 'Project name' : 'New name'}" value="${menuMode === 'rename' ? esc(doc.name) : ''}">
      <button type="submit" class="pm-ok">${menuMode === 'new' ? 'Create' : 'Rename'}</button></form>`;
  } else if (menuMode === 'delete') {
    const tp = store.list().find(p => p.id === menuTarget);
    html += `<div class="pm-confirm"><span>Delete “${esc(tp ? tp.name : '')}”? A copy is kept in backups.</span>
      <button class="pm-danger" data-act="confirm-delete">Delete</button><button data-act="cancel">Cancel</button></div>`;
  } else {
    html += `<button class="pm-act" data-act="new"><span class="pm-ic">+</span>New project</button>`;
    if (archived.length) html += `<button class="pm-act" data-act="archive"><span class="pm-ic">${ARCHIVE_ICON}</span>Archive</button>`;
  }
  menu.innerHTML = html;
  const input = $('#pm-input');
  if (input) { input.focus(); input.select(); }
}
menu.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.archive) { menuMode = null; archiveProject(b.dataset.archive); return; }
  if (b.dataset.restore) { restoreProject(b.dataset.restore); return; }
  if (b.dataset.trash) { menuTarget = b.dataset.trash; menuMode = 'delete'; paintMenu(); return; }
  if (b.dataset.open) { if (b.dataset.open !== currentId) openProject(b.dataset.open); closeMenu(); return; }
  const act = b.dataset.act;
  if (act === 'new' || act === 'archive') { menuMode = act; paintMenu(); }
  else if (act === 'cancel') { menuMode = null; paintMenu(); }
  else if (act === 'confirm-delete') {
    const gone = menuTarget, others = store.list().filter(p => p.id !== gone);
    if (!gone || !others.length) return;
    if (gone === currentId) { clearTimeout(saveTimer); saveTimer = null; }
    store.remove(gone);
    if (gone === currentId) { currentId = null; openProject(others[0].id); closeMenu(); }
    else { menuMode = null; menuTarget = null; paintMenu(); }
    toast('Project deleted. A copy is in the backups folder.');
  }
});
menu.addEventListener('submit', e => {
  e.preventDefault();
  const name = $('#pm-input').value.trim(); if (!name) return;
  const id = store.create(name); openProject(id);
  closeMenu();
});
menu.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeMenu(); });
menu.addEventListener('pointerdown', e => e.stopPropagation());
$('#project-btn').addEventListener('click', () => { if ($('#project-name').classList.contains('renaming')) return; menu.hidden ? openMenu() : closeMenu(); });
document.addEventListener('pointerdown', e => { if (!menu.hidden && !e.target.closest('#project-menu, #project-btn')) closeMenu(); });

/* ---------------- Mods: packages that change how Mindview works (usage) or what a project can hold (content) ----------------
   A mod is one .js file with a JSON header. It gets a small toolkit (`api`); everything it adds is removed when it is switched off.
   Usage mods are a personal choice (settings). Content mods add data to the project, so the project remembers that it needs them. */
const MOD_API = 1;
const modsMenu = $('#mods-menu'), modsPrompt = $('#mods-prompt');
let modsPrev = {};
let modMetas = [];                     // every package on this computer
const modLive = new Map();             // id -> { dispose: [fn], handlers: {event: [fn]}, keys: [], items: [] }
let modRegister = null;                // set while a package's script runs
settings.mods = settings.mods || {}; settings.mods.global = settings.mods.global || []; settings.mods.projects = settings.mods.projects || {};
const saveModSettings = () => store.setSettings({ mods: settings.mods });
const modMeta = id => modMetas.find(m => m.id === id);
const refreshMods = () => { modMetas = host && host.modsList ? host.modsList() : []; };
settings.mods.excluded = settings.mods.excluded || {};
const modExcluded = () => (settings.mods.excluded[currentId] = settings.mods.excluded[currentId] || []); // on for all projects, but not this one
const projMods = () => (settings.mods.projects[currentId] = settings.mods.projects[currentId] || []);
const hasModData = id => all().some(n => n.mod && n.mod[id] !== undefined) || !!(doc.modData && doc.modData[id] !== undefined);
// which mods should be running for the open project
function modsWanted() {
  const want = new Set([...settings.mods.global.filter(id => !modExcluded().includes(id)), ...projMods(), ...(doc.mods || []), ...(doc.requires || []).map(r => r.id)]);
  const th = themeActive(), ac = accentActive(); // theme mods come from the theme choice, not from the mod switches
  return [...want].filter(id => modMeta(id) && !isThemeId(id)).concat(th ? [th] : [], ac ? [ac] : []);
}
// what this project needs to be seen as intended: its own content mods, plus any whose data it holds
function computeRequires() {
  const out = [];
  for (const m of modMetas) if (m.kind === 'content' && ((doc.mods || []).includes(m.id) || (modLive.has(m.id) && hasModData(m.id)))) out.push({ id: m.id, name: m.name, version: m.version });
  for (const r of doc.requires || []) if (r && r.id && !modMeta(r.id)) out.push(r); // a mod I don't have: keep the note of it
  return out;
}
function modEmit(event, ...args) {
  for (const first of [true, false]) for (const live of modLive.values()) for (const h of live.handlers[event] || []) if (h.first === first) { try { h.fn(...args); } catch (e) { console.error('mod', event, e); } }
}
const keyName = e => (e.ctrlKey || e.metaKey ? 'ctrl+' : '') + (e.altKey ? 'alt+' : '') + (e.shiftKey ? 'shift+' : '') + (e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase());
function modKey(e) { // a mod's shortcut wins over the built-in one
  const typing = e.target.closest && e.target.closest('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]');
  const k = keyName(e);
  for (const live of modLive.values()) for (const c of live.keys) {
    if (c.keys !== k || (typing && !(e.ctrlKey || e.metaKey || e.altKey))) continue;
    e.preventDefault(); e.stopPropagation();
    try { c.run(e); } catch (err) { console.error('mod key', err); }
    return true;
  }
  return false;
}
window.addEventListener('keydown', e => { if (modLive.size && modKey(e)) e.stopImmediatePropagation(); }, true);
// ---- search (Ctrl+F): finds notes by title or text, lights them up on the canvas ----
const findBox = document.createElement('div');
findBox.id = 'find'; findBox.hidden = true;
findBox.innerHTML = '<input placeholder="Search notes..." spellcheck="false"><div class="fd-list"></div>';
document.body.appendChild(findBox);
const findInput = findBox.querySelector('input'), findList = findBox.querySelector('.fd-list');
let findAll = [], findAt = 0, findMarked = [];
const findFirst = t => String(t || '').split('\n')[0];
function findMark() {
  for (const el of findMarked) el.classList.remove('fd-hit', 'fd-at', 'fd-in');
  findMarked = [];
  if (findBox.hidden) return;
  const shown = el => el && !el.classList.contains('zhide');
  findAll.forEach((n, i) => {
    let el = els[n.id];
    if (shown(el)) { el.classList.add('fd-hit'); el.classList.toggle('fd-at', i === findAt); findMarked.push(el); return; }
    // hidden inside a folded branch: light up the nearest note you can see
    for (let p = n.parentId && N(n.parentId); p; p = p.parentId && N(p.parentId)) { el = els[p.id]; if (shown(el)) { el.classList.add('fd-in'); findMarked.push(el); break; } }
  });
}
function findPaint() {
  const list = findAll.slice(0, 50);
  findList.textContent = '';
  if (findInput.value.trim() && !list.length) { const d = document.createElement('div'); d.className = 'fd-none'; d.textContent = 'Nothing found'; findList.appendChild(d); }
  list.forEach((n, i) => {
    const d = document.createElement('div'); d.className = 'fd-item' + (i === findAt ? ' on' : ''); d.dataset.i = i;
    d.textContent = findFirst(n.text) || '(untitled)';
    if (n.body) { const sm = document.createElement('small'); sm.textContent = findFirst(n.body); d.appendChild(sm); }
    findList.appendChild(d);
  });
  const on = findList.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  findMark();
}
function findRun() {
  const q = findInput.value.trim().toLowerCase();
  findAll = !q ? [] : all().filter(n => (n.text || '').toLowerCase().includes(q) || (n.body || '').toLowerCase().includes(q) || (hasTable(n) && n.table.rows.some(r => r.some(c => c.toLowerCase().includes(q)))));
  findAt = 0; findPaint();
}
function openFind() { if (editingId) finishEditing(true); findBox.hidden = false; findInput.select(); findInput.focus(); findRun(); }
function closeFind() { if (findBox.hidden) return; findBox.hidden = true; findMark(); }
function findGo(i) { const n = findAll[i]; if (!n) return; closeFind(); focusNote(n.id); select(n.id); }
findInput.addEventListener('input', findRun);
findBox.addEventListener('pointerdown', e => e.stopPropagation());
findBox.addEventListener('keydown', e => {
  e.stopPropagation();
  const max = Math.min(findAll.length, 50) - 1;
  if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); findAt = Math.min(max, findAt + 1); findPaint(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); findAt = Math.max(0, findAt - 1); findPaint(); }
  else if (e.key === 'Enter') { e.preventDefault(); findGo(findAt); }
});
window.findHook = () => { if (!findBox.hidden) findMark(); };
findList.addEventListener('click', e => { const d = e.target.closest('.fd-item'); if (d) findGo(+d.dataset.i); });
document.addEventListener('pointerdown', e => { if (!findBox.hidden && !e.target.closest('#find')) closeFind(); });
window.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); e.stopImmediatePropagation(); openFind(); }
}, true);

const modMenuItems = () => [...modLive.entries()].flatMap(([id, live]) => live.items.map((it, i) => ({ ...it, key: id + ':' + i })));

function makeModApi(id, live) {
  const meta = modMeta(id);
  const track = fn => { live.dispose.push(fn); return fn; };
  return {
    version: MOD_API, id, meta,
    // --- usage ---
    addStyle(css) { const el = document.createElement('style'); el.dataset.mod = id; el.textContent = css; document.head.appendChild(el); track(() => el.remove()); return el; },
    addKey(keys, run) { const c = { keys: String(keys).toLowerCase().replace(/\s+/g, '').replace('cmd+', 'ctrl+'), run }; live.keys.push(c); },
    addButton({ label, onClick }) { const b = document.createElement('button'); b.className = 'tb-btn mod-btn'; b.dataset.mod = id; b.innerHTML = `<span>${esc(label)}</span>`; b.addEventListener('click', e => { e.stopPropagation(); onClick(e); }); $('.tb-actions').insertBefore(b, $('.tb-actions').firstChild); track(() => b.remove()); return b; },
    addMenuItem(label, run, show) { live.items.push({ label, run, show }); },   // in a note's right-click menu; label may be a function of the note
    addElement(el) { el.dataset.mod = id; document.body.appendChild(el); track(() => el.remove()); return el; },
    on(event, fn, { first = false } = {}) { (live.handlers[event] = live.handlers[event] || []).push({ fn, first: !!first }); }, // first: before the other mods (for one that redraws text others then dress)
      // 'open' | 'render' | 'note' (el, note) | 'body' (el, note: the description panel) | 'select' (id)
    onCleanup(fn) { track(fn); },
    toast: (text) => toast(text),
    // --- content: data saved in the project, kept under this mod's own name ---
    data: note => (note && note.mod ? note.mod[id] : undefined),
    setData(note, value) {
      if (!note) return; checkpoint();
      if (value === undefined || value === null) { if (note.mod) { delete note.mod[id]; if (!Object.keys(note.mod).length) delete note.mod; } }
      else { note.mod = note.mod || {}; note.mod[id] = value; }
      render(); relayout(); scheduleSave();
    },
    projectData: () => (doc.modData ? doc.modData[id] : undefined),
    setProjectData(value) { checkpoint(); doc.modData = doc.modData || {}; if (value === undefined) delete doc.modData[id]; else doc.modData[id] = value; render(); scheduleSave(); },
    // --- the app itself, for anything the toolkit does not cover (may change between versions) ---
    app: {
      get doc() { return doc; }, get selected() { return selectedId; }, get projectId() { return currentId; },
      note: i => N(i), notes: () => all(), children: i => childrenOf(i), element: i => els[i], size: i => ({ ...size(i) }),
      select: i => select(i), focus: i => focusBranch(i), goTo: i => focusNote(i), open: url => openLink(String(url)), edit: i => startEditing(i, false),
      render: () => render(), relayout: () => relayout(), checkpoint: () => checkpoint(), save: () => scheduleSave(),
      toWorld: (x, y) => toWorld(x, y), toScreen: (x, y) => toScreen(x, y), view: () => view(),
    },
  };
}
function stopMod(id) {
  const live = modLive.get(id); if (!live) return;
  for (const fn of live.dispose.reverse()) { try { fn(); } catch (e) { console.error('mod cleanup', e); } }
  modLive.delete(id);
}
function startMod(id) {
  return new Promise(resolve => {
    const src = host.modRead(id); if (!src) return resolve(false);
    const live = { dispose: [], handlers: {}, keys: [], items: [] };
    let setup = null;
    modRegister = fn => { setup = fn; };
    const url = URL.createObjectURL(new Blob([`(function (Mindview) {\n${src}\n})({ mod: f => window.__mvModRegister(f), api: ${MOD_API} });\n//# sourceURL=mindview-mod-${id}.js`], { type: 'text/javascript' }));
    const s = document.createElement('script');
    const done = ok => { URL.revokeObjectURL(url); s.remove(); resolve(ok); };
    s.onload = () => {
      modRegister = null;
      if (typeof setup !== 'function') { console.error('mod', id, 'did not call Mindview.mod(...)'); toast(`The mod “${(modMeta(id) || {}).name || id}” failed to start`); return done(false); }
      try { modLive.set(id, live); const r = setup(makeModApi(id, live)); if (typeof r === 'function') live.dispose.push(r); done(true); }
      catch (e) { console.error('mod', id, e); stopMod(id); toast(`The mod “${(modMeta(id) || {}).name || id}” failed to start`); done(false); }
    };
    s.onerror = () => { modRegister = null; toast(`The mod “${(modMeta(id) || {}).name || id}” failed to start`); done(false); };
    s.src = url; document.head.appendChild(s);
  });
}
window.__mvModRegister = f => { if (modRegister) modRegister(f); };
let modSyncing = Promise.resolve();
// bring the running mods in line with what this project and my settings ask for
function syncMods() {
  modSyncing = modSyncing.then(async () => {
    if (!host || !host.modsList) return;
    refreshMods();
    const want = new Set(modsWanted());
    let changed = false;
    for (const id of [...modLive.keys()]) if (!want.has(id)) { stopMod(id); changed = true; }
    for (const id of want) if (!modLive.has(id)) { if (await startMod(id)) changed = true; }
    if (changed) { for (const id in sizedText) delete sizedText[id]; modEmit('open', doc); render(); relayout(); }
    if (!modsMenu.hidden) paintMods();
  });
  return modSyncing;
}
// opening a project made with content mods I don't have
function checkMissingMods() {
  if (!host || !host.modsList) return;
  const missing = (doc.requires || []).filter(r => r && r.id && !modMeta(r.id));
  if (!missing.length) { modsPrompt.hidden = true; return; }
  const inProject = host.modsInProject(currentId).map(m => m.id);
  modsPrompt.querySelector('.mp-card').innerHTML = `<div class="mp-title">This project needs ${missing.length > 1 ? 'mods' : 'a mod'} you don't have</div>
    <div class="mp-text">It was made with ${missing.length > 1 ? 'these mods' : 'this mod'}. Without ${missing.length > 1 ? 'them' : 'it'} some of its content will not show as intended (nothing is lost).</div>
    ${missing.map(r => `<div class="mp-mod"><b>${esc(r.name || r.id)}</b><span>${esc(r.version || '')}</span>${inProject.includes(r.id) ? `<button data-mp="project" data-id="${esc(r.id)}">Install from this project</button>` : `<button data-mp="catalog" data-id="${esc(r.id)}">Get from the Library</button>`}</div>`).join('')}
    <div class="mp-text mp-warn">Mods are code that runs inside Mindview. Add only mods from people you trust.</div>
    <div class="mp-err" hidden></div>
    <div class="mp-actions"><button data-mp="file">Add a mod package…</button><button data-mp="skip">Open without ${missing.length > 1 ? 'them' : 'it'}</button></div>`;
  modsPrompt.hidden = false;
}
modsPrompt.addEventListener('pointerdown', e => e.stopPropagation());
modsPrompt.addEventListener('keydown', e => e.stopPropagation());
modsPrompt.addEventListener('click', async e => {
  const b = e.target.closest('[data-mp]'); if (!b) return;
  const err = t => { const el = modsPrompt.querySelector('.mp-err'); el.textContent = t; el.hidden = false; };
  if (b.dataset.mp === 'skip') { modsPrompt.hidden = true; return; }
  let r = null;
  if (b.dataset.mp === 'file') r = await host.modsAdd();
  if (b.dataset.mp === 'project') r = await host.modAddFromProject(currentId, b.dataset.id);
  if (b.dataset.mp === 'catalog') { b.textContent = 'Looking…'; r = await host.modInstall(b.dataset.id); }
  if (r && r.error) { err(r.error); if (b.dataset.mp === 'catalog') b.textContent = 'Get from the Library'; return; }
  if (r && r.ok) for (const m of [].concat(r.ok)) markSaved(m && m.id);
  await syncMods(); checkMissingMods();
});

/* ---- the Mods menu ---- */
let modsCatalog = null, modsMsg = null, modsSig = null;
let modsTab = settings.modsTab === 'browse' ? 'browse' : 'saved'; // what I made sits at the top of Collection
let modsTag = null; // tag the list is narrowed to
let modsOpen = null; // the mod whose page is open
let modsKind = ['themes', 'fonts'].includes(settings.modsKind) ? settings.modsKind : 'mods'; // the page shows mods, themes or fonts
// ---- fonts: one for the notes, one for the rest of the window (a personal preference, never saved in projects)
const FONTS = [
  ['', 'Mindview', ''],
  ['georgia', 'Georgia', 'Georgia, "Times New Roman", serif'],
  ['book', 'Cambria', 'Cambria, "Palatino Linotype", Palatino, Georgia, serif'],
  ['trebuchet', 'Trebuchet', '"Trebuchet MS", "Segoe UI", sans-serif'],
  ['verdana', 'Verdana', 'Verdana, Geneva, sans-serif'],
  ['bahn', 'Bahnschrift', 'Bahnschrift, "DIN Alternate", "Segoe UI", sans-serif'],
  ['mono', 'Consolas', 'Consolas, "Cascadia Mono", "SF Mono", Menlo, monospace'],
  ['hand', 'Segoe Print', '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive'],
  ['comic', 'Comic Sans', '"Comic Sans MS", "Comic Neue", cursive'],
];
const fontCss = k => (FONTS.find(f => f[0] === k) || FONTS[0])[2];
// the notes' font, for all projects or for one: { global: key, projects: { pid: key } } (personal, never saved in projects)
function fontPrefs() {
  let f = settings.fonts;
  if (!f || typeof f !== 'object' || 'notes' in f || 'ui' in f) f = { global: (f && f.notes) || '', projects: {} }; // earlier: { notes, ui }
  f.projects = f.projects || {}; settings.fonts = f; return f;
}
const fontHere = () => currentId && Object.prototype.hasOwnProperty.call(fontPrefs().projects, currentId);
const fontNow = () => fontHere() ? fontPrefs().projects[currentId] : fontPrefs().global;
function applyFonts() {
  const css = fontCss(fontNow());
  if (css) document.body.style.setProperty('--note-font', css); else document.body.style.removeProperty('--note-font');
  document.body.style.removeProperty('--font');
}
applyFonts();
function saveFonts() { store.setSettings({ fonts: fontPrefs() }); applyFonts(); render(); relayout(); }
function pickFont(k) { const f = fontPrefs(); if (fontHere()) f.projects[currentId] = k; else f.global = k; saveFonts(); }
function setFontScope(here) { const f = fontPrefs(); if (here) f.projects[currentId] = f.global; else delete f.projects[currentId]; saveFonts(); }
function fontPage() {
  const now = fontNow();
  const tile = ([k, name, css]) => `<button class="ft${now === k ? ' on' : ''}" data-md="font" data-font="${k}">
    <div class="ft-pv" style="${css ? `font-family:${esc(css)}` : ''}"><span class="ft-aa">Aa</span><span class="ft-note">The quick brown fox jumps over the lazy dog. 0123456789</span></div>
    <div class="ft-foot"><b>${esc(name)}</b>${now === k ? '<span>In use</span>' : ''}</div></button>`;
  return `<div class="th-scope"><button class="tm-scope${fontHere() ? ' on' : ''}" data-md="fontscope"><span class="switch"></span>This project only</button><span>${fontHere() ? 'The font you pick applies only to this project. This stays on your computer and is not saved in the project.' : 'The font you pick applies to all projects.'}</span></div>
    <div class="ft-grid">${FONTS.map(tile).join('')}</div>`;
}
const libJust = new Map(); // themes added from the Library during this visit: their cards stay, with Undo
settings.mods.saved = settings.mods.saved || []; // mods taken from Browse (the rest of what is on this computer was made here)
const modIsSaved = m => m.from !== 'user' || settings.mods.saved.includes(m.id);
const markSaved = id => { if (id && !settings.mods.saved.includes(id)) { settings.mods.saved.push(id); saveModSettings(); } };
const TAB_NAME = { saved: 'Collection', browse: 'Library' };
const TAB_NOTE = {
  mods: { saved: 'Mods you made, the ones you added from the Library, and the ones that come with Mindview.', browse: 'Every mod people have published. Add the ones you like to your collection.' },
  themes: { saved: 'Themes you made, the ones you added from the Library, and the ones that come with Mindview. Click one to use it.', browse: 'Every theme people have published. Add the ones you like to your collection.' },
};
const MOD_TAGS = ['Quality of life', 'Text formatting', 'Nodes', 'Connections', 'External applications', 'Style', 'Feature', 'Data formats', 'Presentation']; // same list as the mod guide
const MOD_PROMPT = `I want to make a mod for my Mindview app. Use the mindview tools: first call mod_guide to read how mods work (follow its "Feel and practicality" rules), then write the mod and install it with save_mod.
Make it feel natural and practical to use: every option it adds must be easy to find and to change, right where I would look for it (no hidden shortcuts as the only way in). Write as little text as possible in the interface: no descriptions, explanations or hints, just short labels or icons. Keep the code as small as it can be, give it fitting tags (pick from ${MOD_TAGS.map(t => '"' + t + '"').join(', ')} when one fits) its own icon (the "icon" field of the header). Give it a mod page in the same style as the included Text styles mod (read it with mod_guide, id "text-style"): an "about" with one opening line on what it does, a short "- " list of how to use it step by step, then any extra notes; and example pictures or a GIF in "media" showing it in use (pass the files to save_mod as media), and tell me in one sentence what it does.

What I want: `;
const THEME_PROMPT = `I want to make a colour theme for my Mindview app. Use the mindview tools: first call mod_guide to read how mods and themes work, then write the theme as a mod tagged "Theme" and install it with save_mod. Make it a full theme (a "base" of dark or light in the header, and every colour variable set) unless I only ask to change a few things, give it its own icon and keep its description to a few words. Tell me in one sentence what it looks like.

The look I want: `;
// deleting something I made: it is gone for good, so ask first
function askDelete(name) {
  return askBox(`<div class="mp-title">Delete “${esc(name)}”?</div><div class="mcr-note">It will be permanently deleted from this computer. This cannot be undone.</div>
      <div class="mp-actions"><button class="danger" data-ok="1">Delete permanently</button><button data-ok="">Cancel</button></div>`);
}
// a newer build is waiting (called from main.js): not while something is being typed or another box is open
async function askRestart(build) {
  const typing = () => editingId || editingSection || $('#mod-confirm, #mod-create') || document.activeElement.matches('input, textarea, [contenteditable="true"]');
  while (typing()) await new Promise(r => setTimeout(r, 1000));
  if (build) showUpdate({ state: 'ready', build });
  if (await askBox(`<div class="mp-title">Update ready</div>
      <div class="mp-actions"><button data-ok="1">Restart now</button><button data-ok="">Later</button></div>`)) host.restart();
}
function askBox(html) {
  return new Promise(done => {
    const box = document.createElement('div'); box.id = 'mod-confirm';
    box.innerHTML = `<div class="mp-card">${html}</div>`;
    document.body.appendChild(box);
    const end = ok => { box.remove(); document.removeEventListener('keydown', onKey, true); done(ok); };
    const onKey = e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); end(false); } };
    document.addEventListener('keydown', onKey, true);
    box.addEventListener('pointerdown', e => { e.stopPropagation(); if (e.target === box) end(false); });
    box.addEventListener('click', e => { const b = e.target.closest('[data-ok]'); if (b) end(!!b.dataset.ok); });
    setTimeout(() => box.querySelector('[data-ok=""]').focus(), 30);
  });
}
// "Create a mod": a box to say what the mod should do; the whole prompt, with that text, is copied on Done
function openModCreate(kind) {
  let box = $('#mod-create'); if (box) box.remove();
  box = document.createElement('div'); box.id = 'mod-create';
  const th = (kind || modsKind) === 'themes';
  box.innerHTML = `<div class="mp-card"><div class="mp-title">Create a ${th ? 'theme' : 'mod'}</div><div class="mcr-note">${th ? 'Describe the look you want.' : 'Say what you want the mod to do.'} The full prompt for Claude is copied when you are done.</div>
    <textarea id="mcr-text" rows="6" placeholder="${th ? 'For example: warm paper colours, dark brown text, a deep red accent' : 'For example: a shortcut that collapses every branch except the one I am on'}"></textarea>
    <div class="mp-actions"><button data-mcr="done">Copy prompt</button><button data-mcr="cancel">Cancel</button></div></div>`;
  document.body.appendChild(box);
  const ta = box.querySelector('textarea');
  const onKey = e => { if (!box.isConnected) return; e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(); } };
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey, true); };
  document.addEventListener('keydown', onKey, true);
  const done = () => { const t = ta.value.trim(); if (!t) { ta.focus(); return; } copyText((th ? THEME_PROMPT : MOD_PROMPT) + t + '\n'); close(); const msg = `Prompt copied. Paste it into Claude (the desktop app or Claude Code) and send. Claude writes the ${th ? 'theme' : 'mod'} and installs it here.`; if (!modsMenu.hidden) { modsMsg = { ok: msg }; paintMods(); } else toast(msg); };
  box.addEventListener('pointerdown', e => { e.stopPropagation(); if (e.target === box) close(); });
  box.addEventListener('click', e => { const b = e.target.closest('[data-mcr]'); if (b) (b.dataset.mcr === 'done' ? done : close)(); });
  setTimeout(() => ta.focus(), 30);
}
const modTint = id => { let n = 2166136261; for (const ch of id) n = Math.imul(n ^ ch.charCodeAt(0), 16777619) >>> 0; n = (n ^ (n >>> 15)) >>> 0; const c = COLORS[1 + n % (COLORS.length - 1)]; return uiTheme === 'light' ? c.light : c.dark; };
const MOD_ICONS = {
  back: '<svg viewBox="0 0 20 20"><path d="M12 4l-6 6 6 6"/></svg>',
  plus: '<svg viewBox="0 0 20 20"><path d="M10 4v12M4 10h12"/></svg>',
  shelf: '<svg viewBox="0 0 20 20"><path d="M3.500 4.500h13v11h-13zM3.500 10h13M8 4.500v5.500M12.500 10v5.500"/></svg>',
  puzzle: '<svg viewBox="0 0 20 20"><path d="M8 3.500h4v2.200a1.600 1.600 0 1 0 3 0h1.500v4.300h-1.700a1.600 1.600 0 1 0 0 3h1.700v3.500h-12v-3.500h1.700a1.600 1.600 0 1 0 0-3H3.500V5.700H8z"/></svg>',
  check: '<svg viewBox="0 0 20 20"><path d="M4.500 10.500l3.500 3.500 7.500-8"/></svg>',
};
function modCard(m, body, cls = '') {
  return `<div class="mc${cls}" data-card="${esc(m.id)}"${body.st ? ` data-st="${body.st}"` : ''} style="--c:${modTint(m.id)}"><div class="mc-top"><div class="mc-icon">${m.icon ? `<svg viewBox="0 0 20 20"><path d="${esc(m.icon)}"/></svg>` : esc((m.name || '?').trim()[0].toUpperCase())}</div>
    <div class="mc-id"><div class="md-head"><b>${esc(m.name)}</b></div><div class="mc-meta">v${esc(m.version)}${m.author ? ' · ' + esc(m.author) : ''}</div></div>${body.side || ''}</div>
    <div class="mc-desc">${esc(m.description || 'No description.')}</div>
    ${(m.tags || []).length || m.kind === 'content' ? `<div class="mc-tags">${(m.tags || []).map(t => `<button class="mc-tag${modsTag === t.toLowerCase() ? ' on' : ''}" data-md="tag" data-tag="${esc(t.toLowerCase())}">${esc(t)}</button>`).join('')}${m.kind === 'content' ? '<span class="mc-tag data">Saved in projects</span>' : ''}</div>` : ''}${body.foot || ''}</div>`;
}
// ---- themes shelf: Dark, Light and theme mods, one in use at a time
const BASE_PREVIEW = { dark: { bg: '#111214', card: '#1b1c20', text: '#e8e6e1', accent: '#e8b04b', line: '#2b2d33', edge: '#464953' }, light: { bg: '#f4f2ee', card: '#ffffff', text: '#24252a', accent: '#c98a1a', line: '#e3e0da', edge: '#c3c0b9' } };
function themeTile(key, name, pv, sub, extra, on) {
  const c = Object.assign({}, BASE_PREVIEW[pv && pv.mode || uiTheme], pv && pv.c);
  const v = Object.entries(c).map(([k, x]) => `--p${k}:${esc(x)}`).join(';');
  return `<div class="th${on ? ' on' : ''}"${key ? ` data-md="theme" data-theme="${esc(key)}"` : ''}>
    <div class="th-pv" style="${v}"><i class="th-a"></i><i class="th-b"></i><i class="th-c"></i><svg viewBox="0 0 100 56" preserveAspectRatio="none"><path d="M34 28C46 28 46 15 58 15M34 28C46 28 46 41 58 41"/></svg></div>
    <div class="th-foot"><div class="th-id"><b>${esc(name)}</b><span>${sub}</span></div>${extra || ''}</div></div>`;
}
function themeShelf(themes, builtIn = modsTab === 'saved', own = false) {
  if (!themes.length && !builtIn) return '';
  const act = modsTab === 'browse' ? null : themeActive();
  const modPv = m => { const p = m.preview || {}; return m.base ? { mode: m.base, c: p[m.base] || p.dark || p.light } : { c: p[uiTheme] || p.dark || p.light || { accent: modTint(m.id) } }; };
  const sub = (m, on) => on ? 'In use' : m.partial ? 'Accent' : (m.author ? 'by ' + esc(m.author) : 'v' + esc(m.version));
  let t = '', tp = '';
  if (builtIn) t += themeTile(':dark', 'Dark', { mode: 'dark' }, !act && uiTheme === 'dark' ? 'In use' : 'Comes with Mindview', '', !act && uiTheme === 'dark') + themeTile(':light', 'Light', { mode: 'light' }, !act && uiTheme === 'light' ? 'In use' : 'Comes with Mindview', '', !act && uiTheme === 'light');
  for (const m of themes) {
    if (modsTab === 'browse') {
      const have = modMeta(m.id), same = have && have.version === m.version;
      const just = libJust.has(m.id);
      const tile = just ? themeTile('', m.name, modPv(m), 'Added · in use', `<button class="mc-btn quiet" data-md="undotheme" data-id="${esc(m.id)}">Undo</button>`, true)
        : !m.url ? themeTile('', m.name, modPv(m), sub(m, false), `${m.from === 'user' ? `<button class="mc-rm" data-md="remove" data-id="${esc(m.id)}">Delete</button>` : ''}<button class="mc-btn" data-md="addtheme" data-id="${esc(m.id)}">Add</button>`) : themeTile('', m.name, modPv(m), sub(m, false), `<button class="mc-btn${have && same ? ' quiet' : ''}" data-md="install" data-id="${esc(m.id)}">${have ? (same ? 'Added' : 'Update') : 'Add'}</button>`);
      if (m.partial) tp += tile; else t += tile;
    } else {
      const on = m.partial ? accentActive() === m.id : act === m.id;
      const tile = themeTile(m.id, m.name, modPv(m), sub(m, on), `<button class="mc-rm" data-md="hide" data-id="${esc(m.id)}">Remove</button>`, on);
      if (m.partial) tp += tile; else t += tile;
    }
  }
  const col = (title, note, tiles) => `<div class="th-col"><div class="mp-sec">${title}</div>${note ? `<div class="th-colnote">${note}</div>` : ''}${tiles ? `<div class="mp-shelf">${tiles}</div>` : '<div class="th-none">None yet.</div>'}</div>`;
  if (own) return `<div class="th-cols">${t ? col('Full themes', '', t) : ''}${tp ? col('Accents', '', tp) : ''}</div>`; // what I made: only the kinds I have
  return `<div class="th-cols">${col('Full themes', 'A complete look of their own.', t)}${col('Accents', 'Add one on top of the theme in use.', tp)}</div>`;
}
// a mod's page: what it does and how to use it, with example pictures
function modPage(m) {
  if (!m) return '';
  const blocks = String(m.about || m.description || '').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean).map(b => {
    const lines = b.split('\n');
    if (lines.every(l => /^\s*[-•]\s+/.test(l))) return `<ul>${lines.map(l => `<li>${esc(l.replace(/^\s*[-•]\s+/, ''))}</li>`).join('')}</ul>`;
    return `<p>${esc(b).replace(/\n/g, '<br>')}</p>`;
  }).join('');
  const media = (m.media || []).map(u => `<button class="mpg-shot" data-md="shot" data-src="${esc(u)}"><img src="${esc(u)}" alt="" loading="lazy"></button>`).join('');
  return `<div class="mpg">${blocks ? `<div class="mpg-text">${blocks}</div>` : ''}${media ? `<div class="mpg-media">${media}</div>` : ''}</div>`;
}
function paintMods() {
  refreshMods();
  const keep = modsMenu.scrollTop;
  const head = extra => `<div class="mp-head">${extra || ''}</div>`;
  const looks = `<button class="mp-bigback" data-md="close">${MOD_ICONS.back}<span>Back to notes</span></button><div class="mp-kind${modsKind === 'fonts' ? ' th' : ''}"><i></i><button class="${modsKind === 'themes' ? 'on' : ''}" data-md="kind" data-kind="themes">Themes</button><button class="${modsKind === 'fonts' ? 'on' : ''}" data-md="kind" data-kind="fonts">Fonts</button></div>`;
  if (modsKind === 'fonts') { modsMenu.innerHTML = head(looks) + `<div class="mp-col">${fontPage()}</div>`; modsSig = null; modsMenu.scrollTop = keep; return; }
  if (!host || !host.modsList) { modsMenu.innerHTML = head() + '<div class="mp-col"><div class="mp-empty"><div class="mp-empty-title">Mods work in the desktop app</div></div></div>'; return; }
  const inCatalog = modsTab === 'browse';
  const th = modsKind === 'themes', ofKind = m => isThemeMod(m) === th;
  const mine = modMetas.filter(m => ofKind(m) && !modIsSaved(m) && !shelved().includes(m.id)), saved = modMetas.filter(m => ofKind(m) && modIsSaved(m) && !(th && !themeInCollection(m)));
  const libAll = (modsCatalog && modsCatalog.ok) || [], ownLib = modMetas.filter(m => ofKind(m) && (th ? (m.from === 'included' || m.from === 'user') && (!themeInCollection(m) || libJust.has(m.id)) : shelved().includes(m.id)));
  const lib = ownLib.concat(libAll.filter(m => ofKind(m) && !ownLib.some(o => o.id === m.id)));
  const pool = inCatalog ? lib : mine.concat(saved);
  const themesHere = th ? pool : [], rest = th ? [] : pool; // themes are a page of their own (the Mods / Themes switch)
  const known = th ? [] : MOD_TAGS.concat(modMetas.concat(libAll).filter(m => !isThemeMod(m)).flatMap(m => m.tags || [])); // every tag, even ones nothing has yet
  const tagsHere = [...new Map(known.concat(rest.flatMap(m => m.tags || [])).filter(t => t.toLowerCase() !== 'theme').map(t => [t.toLowerCase(), t])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  if (modsTag && !tagsHere.some(t => t[0] === modsTag)) modsTag = null;
  if (modsOpen && (th || !rest.some(m => m.id === modsOpen))) modsOpen = null;
  const list = modsOpen ? rest.filter(m => m.id === modsOpen) : rest.filter(m => !modsTag || (m.tags || []).some(t => t.toLowerCase() === modsTag));
  const sig = modsKind + '/' + modsTab + '/' + (modsTag || '') + '/' + (modsOpen || ''), nowSt = {};
  let h = '';
  if (modsMsg) h += `<div class="mp-banner ${modsMsg.err ? 'sh-err' : 'sh-ok'}"><span>${esc(modsMsg.err || modsMsg.ok)}</span><button data-md="dismiss">×</button></div>`;
  if (th && !inCatalog) h += `<div class="th-scope"><button class="tm-scope${themeHere() ? ' on' : ''}" data-md="scope"><span class="switch"></span>This project only</button><span>${themeHere() ? 'The theme you pick applies only to this project. This stays on your computer and is not saved in the project.' : 'The theme you pick applies to all projects.'}</span></div>`;
  const madeSec = modsOpen ? '' : '<div class="mp-sec mp-made">Made by me</div>', split = '<hr class="mp-split">';
  if (th && inCatalog && themesHere.length) h += themeShelf(themesHere);
  if (th && !inCatalog) { if (mine.length) h += madeSec + themeShelf(mine, false, true) + split; h += themeShelf(saved); }
  if (modsOpen) h += `<button class="mp-back" data-md="page-close">${MOD_ICONS.back}<span>${TAB_NAME[modsTab]}</span></button>`;
  else if (tagsHere.length) h += `<div class="mp-filter"><button class="mc-tag${modsTag ? '' : ' on'}" data-md="tag" data-tag="">All</button>${tagsHere.map(([k, t]) => `<button class="mc-tag${modsTag === k ? ' on' : ''}" data-md="tag" data-tag="${esc(k)}">${esc(t)}</button>`).join('')}</div>`;
  const empty = (title, text) => `<div class="mp-empty"><div class="mp-empty-icon">${MOD_ICONS.puzzle}</div><div class="mp-empty-title">${title}</div><div class="mp-empty-text">${text}</div></div>`;
  if (inCatalog) {
    const myShelf = th ? [] : list.filter(m => ownLib.includes(m));
    if (myShelf.length) h += madeSec + '<div class="mp-grid">' + myShelf.map(m => modCard(m, { foot: `<div class="mc-foot"><button class="mc-rm" data-md="remove" data-id="${esc(m.id)}">Delete</button><span class="sh-grow"></span><button class="mc-btn" data-md="unshelve" data-id="${esc(m.id)}">Add</button></div>` })).join('') + '</div>' + (modsOpen ? '' : split);
    const others = list.filter(m => !ownLib.includes(m)); list.length = 0; list.push(...others);
    if (th && themesHere.length) { /* themes shown above; what comes with Mindview needs no library */ }
    else if (!modsCatalog) h += '<div class="mp-empty"><span class="spin"></span><div class="mp-empty-text">Loading…</div></div>';
    else if (!modsCatalog.repo) h += empty('No library set yet', 'Enter the GitHub repository that holds the mods below.');
    else if (modsCatalog.error) h += `<div class="mp-banner sh-err"><span>${esc(modsCatalog.error)}</span></div>`;
    else if (!list.length && modsTag) { /* nothing with this tag */ }
    else if (!list.length && !themesHere.length) h += empty('Nothing here yet', `No ${th ? 'themes' : 'mods'} have been published.`);
    else if (!list.length) { /* only themes */ }
    else {
      h += '<div class="mp-grid">';
      for (const m of list) {
        const have = modMeta(m.id), same = have && have.version === m.version;
        h += modCard(m, { foot: `<div class="mc-foot"><span class="mc-state">${have ? (same ? 'In your collection' : `You have v${esc(have.version)}`) : ''}</span><button class="mc-btn${have && same ? ' quiet' : ''}" data-md="install" data-id="${esc(m.id)}">${have ? (same ? 'Add again' : 'Update') : 'Add'}</button></div>` });
      }
      h += '</div>';
    }
    h += `<form class="mp-source" data-form="repo"><label for="md-repo">Library source</label><input id="md-repo" placeholder="owner/name on GitHub" value="${esc((modsCatalog && modsCatalog.repo) || settings.mods.repo || '')}"><button class="mc-btn quiet">Set</button></form>`;
  } else {
    const missing = (doc.requires || []).filter(r => r && r.id && !modMeta(r.id));
    if (missing.length) h += `<div class="mp-banner sh-err"><span>Missing for this project: ${missing.map(r => esc(r.name || r.id)).join(', ')}.</span><button class="mp-banner-act" data-md="missing">Add…</button></div>`;
    if (th) { /* shelves above */ }
    else if (!list.length) { if (!modsTag) h += empty('Your collection is empty', 'Find mods in the Library.'); }
    else {
      const needed = new Set((doc.requires || []).map(r => r.id));
      h += '<div class="mp-grid">';
      const stOf = m => { const g = settings.mods.global.includes(m.id), x = g && modExcluded().includes(m.id); return g ? (x ? 'excluded' : 'global') : (m.kind === 'content' ? (doc.mods || []).includes(m.id) || needed.has(m.id) : projMods().includes(m.id)) ? 'project' : 'off'; };
      const rank = { global: 0, project: 1, excluded: 2, off: 3 };
      list.sort((a, b) => rank[stOf(a)] - rank[stOf(b)] || a.name.localeCompare(b.name));
      const myList = list.filter(m => mine.includes(m)), theirs = list.filter(m => !mine.includes(m));
      if (myList.length) { h = h.replace(/<div class="mp-grid">$/, madeSec + '<div class="mp-grid">'); }
      let sec = 0;
      for (const m of myList.concat(theirs)) {
        if (myList.length && theirs.length && sec === 0 && !mine.includes(m)) { sec = 1; h += '</div>' + split + '<div class="mp-grid">'; }
        const st = stOf(m), was = sig === modsSig && modsPrev[m.id] ? modsPrev[m.id] : st; nowSt[m.id] = st;
        const g = settings.mods.global.includes(m.id), p = m.kind === 'content' ? (doc.mods || []).includes(m.id) || needed.has(m.id) : projMods().includes(m.id);
        const x = g && modExcluded().includes(m.id);
        const need = m.kind === 'content' && !x && (p || (g && hasModData(m.id)));
        h += modCard(m, {
          st,
          side: `<div class="md-toggles md-inline"><button class="md-tog${g ? ' on' : ''}" data-md="global" data-id="${esc(m.id)}">All projects</button>${g ? `<button class="md-tog excl${x ? ' on' : ''}" data-md="exclude" data-id="${esc(m.id)}">Exclude project</button>` : `<button class="md-tog${p ? ' on' : ''}" data-md="project" data-id="${esc(m.id)}">This project</button>`}${m.from === 'user' ? `<button class="mc-rm md-rm" data-md="${modIsSaved(m) ? 'uninstall' : 'shelve'}" data-id="${esc(m.id)}">Remove</button>` : ''}</div>`,
          foot: need ? '<div class="md-need">This project needs this mod: others will be asked to add it.</div>' : '',
        }, ` st-${was}${was !== 'off' ? ' fill' : ''}`);
      }
      h += '</div>';
    }
  }
  if (modsOpen) h += modPage(modMeta(modsOpen) || lib.find(m => m.id === modsOpen));
  const counts = { saved: mine.length + saved.length + (th ? 2 : 0), browse: th || (modsCatalog && modsCatalog.ok) ? lib.length : '' };
  const kinds = `<div class="mp-kind${th ? ' th' : ''}"><i></i><button class="${th ? '' : 'on'}" data-md="kind" data-kind="mods">Mods</button><button class="${th ? 'on' : ''}" data-md="kind" data-kind="themes">Themes</button></div>`;
  const back = th ? looks : '';
  const tabs = back + `<div class="mp-tabs">${['saved', 'browse'].map(k => `<button class="mp-tab${modsTab === k ? ' on' : ''}" data-md="tab" data-tab="${k}">${TAB_NAME[k]}</button>`).join('')}</div>`;
  const actions = `<span class="sh-grow"></span><button class="mp-act primary" data-md="create">${MOD_ICONS.plus}Create a ${th ? 'theme' : 'mod'}</button>`;
  // cards keep their place and colour for one frame, then slide to the new order while the colour wipes in or out
  const before = new Map(); if (sig === modsSig) for (const c of modsMenu.querySelectorAll('.mc[data-card]')) before.set(c.dataset.card, c.getBoundingClientRect());
  modsMenu.innerHTML = head(tabs + actions) + `<div class="mp-col${sig === modsSig ? ' still' : ''}">${h}</div>`;
  modsSig = sig; modsPrev = nowSt;
  modsMenu.scrollTop = keep;
  for (const c of modsMenu.querySelectorAll('.mc[data-st]')) {
    const st = c.dataset.st, r0 = before.get(c.dataset.card), r1 = c.getBoundingClientRect();
    const moved = r0 && (Math.abs(r0.left - r1.left) > 1 || Math.abs(r0.top - r1.top) > 1), recolour = !c.classList.contains('st-' + st);
    if (!moved && !recolour) continue;
    if (moved) { c.style.transition = 'none'; c.style.transform = `translate(${r0.left - r1.left}px, ${r0.top - r1.top}px)`; }
    c.getBoundingClientRect();
    requestAnimationFrame(() => {
      if (recolour) { if (st === 'off') c.classList.remove('fill'); else { c.className = c.className.replace(/st-\w+/, 'st-' + st); c.classList.add('fill'); } }
      if (moved) { c.style.transition = 'transform .42s cubic-bezier(.3,.9,.3,1)'; c.style.transform = ''; setTimeout(() => { c.style.transition = ''; }, 460); }
    });
  }
  modsMenu.scrollTop = keep;
}
async function loadCatalog() { modsCatalog = null; paintMods(); modsCatalog = await host.modsCatalog(); if (!modsMenu.hidden) paintMods(); }
function setModsKind(k) { modsKind = k; settings.modsKind = k; store.setSettings({ modsKind: k }); const open = !modsMenu.hidden; $('#btn-theme').classList.toggle('open', open && k !== 'mods'); $('#btn-mods').classList.toggle('open', open && k === 'mods'); }
function openMods(kind) { closeThemes(); setModsKind(['themes', 'fonts'].includes(kind) ? kind : 'mods'); modsMsg = null; modsTag = null; if (editingId) commitEdit(); modsMenu.hidden = false; $('#btn-theme').classList.toggle('open', modsKind !== 'mods'); $('#btn-mods').classList.toggle('open', modsKind === 'mods'); paintMods(); modsMenu.scrollTop = 0; if (modsTab === 'browse' && host && host.modsCatalog) loadCatalog(); }
function closeMods() { modsOpen = null; libJust.clear(); modsSig = null; modsMenu.hidden = true; $('#btn-theme').classList.remove('open'); $('#btn-mods').classList.remove('open'); }
$('#btn-mods').addEventListener('click', e => { e.stopPropagation(); if (modsMenu.hidden) openMods(); else if (modsKind !== 'mods') { setModsKind('mods'); modsTag = null; modsMsg = null; modsMenu.scrollTop = 0; paintMods(); } else closeMods(); });
// right-click the dark-mode button: the Themes page
$('#btn-theme').addEventListener('contextmenu', e => {
  e.preventDefault(); e.stopPropagation();
  if (modsMenu.hidden) openMods('themes');
  else if (modsKind !== 'themes') { setModsKind('themes'); modsTag = null; modsMsg = null; modsMenu.scrollTop = 0; paintMods(); }
  else closeMods();
});
modsMenu.addEventListener('pointerdown', e => e.stopPropagation());
modsMenu.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeMods(); });
window.addEventListener('keydown', e => { if (e.key === 'Escape' && !modsMenu.hidden && !aiMode && !e.target.closest('input, textarea')) { e.preventDefault(); closeMods(); } });
modsMenu.addEventListener('submit', async e => {
  e.preventDefault();
  const v = $('#md-repo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
  settings.mods.repo = v; saveModSettings(); await loadCatalog();
});
modsMenu.addEventListener('click', async e => {
  const b = e.target.closest('[data-md]');
  if (!b) { const c = e.target.closest('.mc[data-card]'); if (c && !modsOpen && modsKind === 'mods') { modsOpen = c.dataset.card; modsMenu.scrollTop = 0; paintMods(); } return; }
  const id = b.dataset.id, act = b.dataset.md, meta = id && modMeta(id);
  if (act === 'page-close') { modsOpen = null; paintMods(); return; }
  if (act === 'shot') { openLightbox(b.dataset.src); return; }
  if (act === 'dismiss') { modsMsg = null; paintMods(); return; }
  if (act === 'font') { pickFont(b.dataset.font); paintMods(); return; }
  if (act === 'fontscope') { setFontScope(!fontHere()); paintMods(); return; }
  if (act === 'theme') { if (e.target.closest('button')) return; await pickTheme(b.dataset.theme); paintMods(); return; }
  const flip = act === 'global' || act === 'project' || act === 'exclude'; if (flip) { b.classList.toggle('on'); b.blur(); } // the switch moves at once; the page catches up after
  modsMsg = null;
  const toggle = (list, on) => { const i = list.indexOf(id); if (on && i < 0) list.push(id); if (!on && i >= 0) list.splice(i, 1); };
  if (act === 'global') { toggle(settings.mods.global, !settings.mods.global.includes(id)); saveModSettings(); await syncMods(); scheduleSave(); }
  else if (act === 'exclude') {
    const on = !modExcluded().includes(id); toggle(modExcluded(), on);
    if (on) { // off here means off here: drop this project's own switch for it too
      toggle(projMods(), false);
      if (meta.kind === 'content' && ((doc.mods || []).includes(id) || (doc.requires || []).some(r => r.id === id))) { checkpoint(); doc.mods = (doc.mods || []).filter(i => i !== id); if (!doc.mods.length) delete doc.mods; doc.requires = (doc.requires || []).filter(r => r.id !== id); scheduleSave(); }
      if (meta.kind === 'content' && hasModData(id)) modsMsg = { ok: `“${meta.name}” is off for this project. What it added to the notes is kept, hidden, in case you turn it back on.` };
    }
    saveModSettings(); await syncMods(); scheduleSave();
  }
  else if (act === 'project') {
    if (meta.kind === 'content') { // part of the project itself, shared with everyone who opens it
      const on = !((doc.mods || []).includes(id) || (doc.requires || []).some(r => r.id === id));
      checkpoint(); doc.mods = doc.mods || []; toggle(doc.mods, on);
      if (!on) { doc.requires = (doc.requires || []).filter(r => r.id !== id); if (hasModData(id) && !settings.mods.global.includes(id)) modsMsg = { ok: `“${meta.name}” is off for this project. What it added to the notes is kept, hidden, in case you turn it back on.` }; }
      if (!doc.mods.length) delete doc.mods;
      scheduleSave();
    } else { toggle(projMods(), !projMods().includes(id)); saveModSettings(); }
    await syncMods();
  }
  else if (act === 'scope') { await setThemeScope(!themeHere()); }
  else if (act === 'shelve') { settings.mods.global = settings.mods.global.filter(x => x !== id); for (const k in settings.mods.projects) settings.mods.projects[k] = settings.mods.projects[k].filter(x => x !== id); for (const k in settings.mods.excluded) settings.mods.excluded[k] = settings.mods.excluded[k].filter(x => x !== id); if (!shelved().includes(id)) shelved().push(id); saveModSettings(); await syncMods(); }
  else if (act === 'unshelve') { settings.mods.shelved = shelved().filter(x => x !== id); saveModSettings(); await syncMods(); }
  else if (act === 'hide') { if (meta && meta.from === 'user' && !shelved().includes(id)) shelved().push(id); const l = themesIn(), i = l.indexOf(id); if (i >= 0) l.splice(i, 1); forgetTheme(id); saveModSettings(); saveThemes(); modsMsg = { ok: `Moved ${meta ? meta.name : id} back to the Library.` }; await refreshTheme(); }
  else if (act === 'addtheme') { // add and use at once; the card stays, with Undo
    const t = themeState(); libJust.set(id, { scope: themeHere() ? currentId : null, before: { ...themeEntry() } });
    if (meta && meta.from === 'user') settings.mods.shelved = shelved().filter(x => x !== id); else if (!themesIn().includes(id)) themesIn().push(id);
    saveModSettings(); await pickTheme(id);
  }
  else if (act === 'undotheme') {
    const j = libJust.get(id); libJust.delete(id);
    const l = themesIn(), i = l.indexOf(id); if (i >= 0) l.splice(i, 1); if (meta && meta.from === 'user' && !shelved().includes(id)) shelved().push(id); saveModSettings();
    const t = themeState(); if (j) { if (j.scope) t.projects[j.scope] = j.before; else t.global = j.before; } forgetTheme(id);
    if (j && j.fromLibrary) { settings.mods.saved = settings.mods.saved.filter(x => x !== id); saveModSettings(); await host.modRemove(id); }
    saveThemes(); await refreshTheme();
  }
  else if (act === 'remove' || act === 'uninstall') { const mm = modMeta(id); if (act === 'remove' && !await askDelete(mm ? mm.name : id)) return; if (isThemeId(id)) { forgetTheme(id); saveThemes(); } settings.mods.global = settings.mods.global.filter(x => x !== id); for (const k in settings.mods.projects) settings.mods.projects[k] = settings.mods.projects[k].filter(x => x !== id); for (const k in settings.mods.excluded) settings.mods.excluded[k] = settings.mods.excluded[k].filter(x => x !== id); settings.mods.saved = settings.mods.saved.filter(x => x !== id); settings.mods.shelved = shelved().filter(x => x !== id); saveModSettings(); await host.modRemove(id); await syncMods(); }
  else if (act === 'file') { const r = await host.modsAdd(); if (r.error) modsMsg = { err: r.error }; else if (r.ok.length) modsMsg = { ok: `Added ${r.ok.map(m => m.name).join(', ')}. Switch ${r.ok.length > 1 ? 'them' : 'it'} on below.` }; await syncMods(); checkMissingMods(); }
  else if (act === 'create') { openModCreate(); return; }
  else if (act === 'folder') host.modsOpenFolder();
  else if (act === 'close') { closeMods(); return; }
  else if (act === 'tab') { modsOpen = null; libJust.clear(); modsTab = b.dataset.tab; modsTag = null; settings.modsTab = modsTab; store.setSettings({ modsTab }); modsMsg = null; modsMenu.scrollTop = 0; if (modsTab === 'browse') { loadCatalog(); return; } }
  else if (act === 'tag') { modsOpen = null; modsTag = b.dataset.tag || null; }
  else if (act === 'kind') { if (b.dataset.kind === modsKind) return; modsOpen = null; setModsKind(b.dataset.kind); modsTag = null; modsMenu.scrollTop = 0; }
  else if (act === 'missing') { closeMods(); checkMissingMods(); return; }
  else if (act === 'install' && modsKind === 'themes') {
    b.textContent = 'Adding…'; const had = !!modMeta(id); const before = { ...themeEntry() }, scope = themeHere() ? currentId : null;
    const r = await host.modInstall(id);
    if (r.error) modsMsg = { err: r.error }; else { markSaved(r.ok.id); refreshMods(); libJust.set(r.ok.id, { scope, before, fromLibrary: !had }); await pickTheme(r.ok.id); }
  }
  else if (act === 'install') { b.textContent = 'Adding…'; const r = await host.modInstall(id); if (!r.error) markSaved(r.ok.id); modsMsg = r.error ? { err: r.error } : { ok: isThemeMod(r.ok) ? `Added ${r.ok.name} to your collection. Use it from Collection, or the dark-mode button.` : `Added ${r.ok.name} to your collection. Switch it on under Collection.` }; if (!r.error && modLive.has(id)) { stopMod(id); } await syncMods(); checkMissingMods(); }
  if (flip) await new Promise(r => setTimeout(r, 190));
  paintMods();
});

/* ---- the AI menu: connect AI apps to Mindview (MCP) ---- */
const aiMenu = $('#ai-menu');
let aiApps = null, aiMsg = null, aiAgentsState = null;
const aiAgentName = () => { const s = aiAgentsState, a = s && s.list.find(x => x.id === s.selected); return a ? a.name : 'the AI'; };
if (host && host.aiAgents) host.aiAgents().then(s => { aiAgentsState = s; });
function paintAi() {
  let h = '';
  if (!host || !host.mcpStatus) { aiMenu.innerHTML = h + '<div class="sh-note">This works in the desktop app.</div>'; return; }
  if (aiAgentsState) {
    h += '<div class="pm-label">AI mode (Alt+A)</div>';
    for (const a of aiAgentsState.list) h += `<div class="ai-row ai-agent${a.id === aiAgentsState.selected ? ' on' : ''}${a.found ? '' : ' missing'}" data-agent="${a.id}"><span class="ai-radio"></span><b>${esc(a.name)}</b><span class="ai-state">${a.found ? '' : 'Not found'}</span>${a.queue || a.found ? '' : `<span class="sh-link" data-locate="${a.id}">Locate…</span>`}</div>`;
    if (!aiAgentsState.selected) h += '<div class="sh-note">Claude was not found by itself. If Claude Code is installed, use Locate to point to its program.</div>';
    h += '<div class="pm-sep"></div>';
  }
  const open = !!settings.aiConnectOpen || !!aiMsg;
  const linked = (aiApps || []).some(a => a.installed && !a.stale);
  h += `<div class="pm-label ai-fold${open ? ' open' : ''}" data-fold="1"><span class="ai-chev">›</span>MCP connection${aiApps ? `<span class="ai-conn${linked ? ' on' : ''}">${linked ? 'Connected' : 'Not connected'}</span>` : ''}</div>`;
  if (!open) { aiMenu.innerHTML = h; return; }
  if (aiMsg) h += `<div class="${aiMsg.err ? 'sh-err' : 'sh-ok'}">${esc(aiMsg.err || aiMsg.ok)}</div>`;
  for (const a of aiApps || []) h += `<div class="ai-row"><b>${esc(a.name)}</b><span class="ai-state${a.installed && !a.stale ? ' on' : ''}">${a.stale ? 'Mindview has moved' : a.installed ? 'Connected' : a.found ? '' : 'Not found on this PC'}</span><span class="sh-link" data-ai="${a.installed && !a.stale ? 'remove' : 'install'}" data-id="${a.id}">${a.stale ? 'Reconnect' : a.installed ? 'Remove' : 'Install'}</span></div>`;
  aiMenu.innerHTML = h;
}
async function openAi() { aiMsg = null; aiMenu.hidden = false; $('#btn-ai').classList.add('open'); underButton(aiMenu, $('#btn-ai')); paintAi(); if (host && host.mcpStatus) { [aiApps, aiAgentsState] = await Promise.all([host.mcpStatus(), host.aiAgents()]); paintAi(); } }
function closeAi() { aiMenu.hidden = true; $('#btn-ai').classList.remove('open'); }
$('#btn-ai').addEventListener('click', e => { e.stopPropagation(); if (aiMenu.hidden) openAi(); else closeAi(); });
aiMenu.addEventListener('pointerdown', e => e.stopPropagation());
document.addEventListener('pointerdown', e => { if (!aiMenu.hidden && !e.target.closest('#ai-menu, #btn-ai')) closeAi(); });
aiMenu.addEventListener('click', async e => {
  if (e.target.closest('[data-fold]')) { settings.aiConnectOpen = !(settings.aiConnectOpen || aiMsg); aiMsg = null; store.setSettings({ aiConnectOpen: settings.aiConnectOpen }); paintAi(); return; }
  const ag = e.target.closest('[data-agent]'); if (ag) { aiAgentsState = await host.aiPick(ag.dataset.agent, !!e.target.closest('[data-locate]')); paintAi(); return; }
  const b = e.target.closest('[data-ai]'); if (!b) return;
  const app = (aiApps || []).find(a => a.id === b.dataset.id), on = b.dataset.ai === 'install';
  const r = on ? await host.mcpInstall(app.id) : await host.mcpRemove(app.id);
  aiApps = r.ok || aiApps;
  aiMsg = r.error ? { err: r.error } : { ok: on ? `Mindview is now connected to ${app.name}. ${app.note || 'Restart it if it is open.'}` : `Removed from ${app.name}.` };
  paintAi();
});

/* ---- AI mode (Alt+A): point at something, or drag over an area, and tell the AI what to do ---- */
let aiMode = false, aiDrag = null, aiTarget = null;
const aiBox = document.createElement('div'); aiBox.id = 'ai-box'; aiBox.hidden = true;
aiBox.innerHTML = '<div class="ab-target"></div><textarea rows="2" placeholder="Tell the AI what to do..."></textarea><div class="ab-hint">Enter to send · Esc to cancel</div>';
const aiRect = document.createElement('div'); aiRect.id = 'ai-rect'; aiRect.hidden = true;
const aiTasks = document.createElement('div'); aiTasks.id = 'ai-tasks';
document.body.append(aiRect, aiBox, aiTasks);
const aiInput = aiBox.querySelector('textarea');
aiBox.addEventListener('pointerdown', e => e.stopPropagation()); // typing an instruction must not close the menu being pointed at
function setAiMode(on) {
  aiMode = on; document.body.classList.toggle('ai-mode', on); $('#btn-ai').classList.toggle('on', on);
  if (on) { if (editingId) commitEdit(); } else closeAiBox();
}
function closeAiBox() { showMark(null); for (const el of document.querySelectorAll('.ai-hover')) el.classList.remove('ai-hover'); aiBox.hidden = true; aiRect.hidden = true; aiTarget = null; for (const el of document.querySelectorAll('.ai-pick')) el.classList.remove('ai-pick'); }
const aiLabel = el => (el.getAttribute('aria-label') || el.innerText || el.id || el.tagName).trim().split('\n')[0].slice(0, 60);
// what is under the pointer, in words the AI can act on
const aiSelector = el => (el.id ? '#' + el.id : (el.closest('[id]') ? '#' + el.closest('[id]').id + ' ' : '') + el.tagName.toLowerCase() + [...el.classList].filter(c => c !== 'ai-pick').map(c => '.' + c).join(''));
// the path to an element, from the nearest element with an id: enough for a mod to find exactly that element
const aiPath = el => { const out = []; for (let e = el; e && e !== document.body && out.length < 7; e = e.parentElement) { out.unshift(e.id ? '#' + e.id : e.tagName.toLowerCase() + [...e.classList].filter(c => !/^ai-/.test(c)).map(c => '.' + c).join('')); if (e.id) break; } return out.join(' > '); };
const aiHtml = el => el.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>').replace(/\s+/g, ' ').slice(0, 300);
// the word under the pointer, when pointing at text
function aiWord(x, y) {
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y); if (!r || r.startContainer.nodeType !== 3) return '';
  const t = r.startContainer.textContent, i = r.startOffset; let a = i, b = i;
  while (a > 0 && /[\p{L}\p{N}'-]/u.test(t[a - 1])) a--; while (b < t.length && /[\p{L}\p{N}'-]/u.test(t[b])) b++;
  if (a === b) return '';
  const wr = document.createRange(); wr.setStart(r.startContainer, a); wr.setEnd(r.startContainer, b); aiWordRect = wr.getBoundingClientRect();
  return t.slice(a, b);
}
let aiWordRect = null;
const aiMark = document.createElement('div'); aiMark.id = 'ai-mark'; aiMark.hidden = true; document.body.appendChild(aiMark);
function showMark(rect, solid) { // a frame around just the word pointed at
  if (!rect) { aiMark.hidden = true; return; }
  Object.assign(aiMark.style, { left: rect.left - 3 + 'px', top: rect.top - 2 + 'px', width: rect.width + 6 + 'px', height: rect.height + 4 + 'px' });
  aiMark.classList.toggle('solid', !!solid); aiMark.hidden = false;
}
const NOTE_PARTS = [['.handle', 'its + handle (drag to connect, click to add a child)', '+ handle'], ['.fold', 'its badge counting hidden children', 'hidden-children badge'], ['.body-mark', 'the mark showing it has a description', 'description mark'], ['.jump', 'its link badge', 'link badge'], ['.thumb, img', 'an image shown in it', 'image']];
function aiDescribe(x, y) {
  let el = document.elementFromPoint(x, y); if (!el) return null;
  const hit = el.closest('path.hit[data-link]');
  if (hit) { const L = doc.links.find(l => l.id === hit.dataset.link); if (L && N(L.a) && N(L.b)) return { kind: 'link', ids: [L.a, L.b], part: `the ${L.kind === 'jump' ? 'jump link' : 'arrow'} from the first note to the second`, label: `Arrow: ${firstLine(N(L.a).text)} → ${firstLine(N(L.b).text)}`, selector: aiPath(hit), els: [hit] }; }
  const sv = el.closest('svg'); if (sv && el !== sv && !el.closest('#viewport')) el = sv; // an icon counts as a whole
  const node = el.closest('#note-body') ? null : el.closest('.node');
  if (node && N(node.dataset.id)) {
    const n = N(node.dataset.id), title = firstLine(n.text) || '(untitled)';
    for (const [sel, part, short] of NOTE_PARTS) { const p = el.closest(sel); if (p && node.contains(p)) return { kind: 'note', ids: [n.id], part, label: `${short} of “${title}”`, selector: aiPath(p), html: aiHtml(p), els: [p] }; }
    aiWordRect = null; const word = aiWord(x, y);
    return { kind: 'note', ids: [n.id], part: word ? `the word “${word}” in its title` : 'the note itself', word, rect: word ? aiWordRect : null, label: word ? `“${word}” in “${title}”` : 'Note: ' + title, selector: aiPath(el), els: word ? [] : [node] };
  }
  const nb = el.closest('#note-body');
  if (nb && bodyFor && N(bodyFor)) {
    aiWordRect = null; const title = firstLine(N(bodyFor).text) || '(untitled)', img = el.closest('.thumb'), word = img ? '' : aiWord(x, y);
    return { kind: 'note', ids: [bodyFor], part: img ? 'an image in its description' : word ? `the word “${word}” in its description` : 'its description', word, label: img ? `Image in the description of “${title}”` : word ? `“${word}” in the description of “${title}”` : `Description of “${title}”`, selector: aiPath(img || el), rect: word ? aiWordRect : null, els: word ? [] : [img || nb] };
  }
  // section frames let clicks through, so find one by where the pointer is
  for (const [sid, sel] of Object.entries(secEls)) {
    const b = sel.getBoundingClientRect(), s = doc.sections[sid];
    if (s && el.closest('#viewport') && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) { const ids = all().filter(n => effSec(n) === sid).map(n => n.id); return { kind: 'section', section: s.label || '', ids, label: 'Section: ' + (s.label || '(unnamed)'), els: [sel] }; }
  }
  if (!el.closest('#viewport') && el !== document.body && el !== document.documentElement) {
    // the smallest thing under the pointer, named with the control or panel it belongs to
    const ctl = el.closest('button, [data-act], [data-md], .pm-item, .ai-row, .md-row, .sh-row, .mc, .th, .ft, label');
    const panel = el.closest('#titlebar, #project-menu, #share-menu, #mods-menu, #ai-menu, #theme-menu, #note-body, #help, #node-toolbar, #jump-menu, #toast, #find');
    const own = aiLabel(el), where = [ctl && ctl !== el ? aiLabel(ctl) : '', panel ? (panel.id || '').replace(/-/g, ' ') : ''].filter(Boolean).join(', in ');
    const what = (el.tagName === 'svg' ? 'the icon' : `“${own}”`) + (where ? ` (in ${where})` : '');
    return { kind: 'interface', label: 'Interface: ' + (el.tagName === 'svg' ? 'icon' + (ctl ? ' of ' + aiLabel(ctl) : '') : own), what, selector: aiPath(el), html: aiHtml(el) + (ctl && ctl !== el ? ' — inside: ' + aiHtml(ctl) : ''), els: [el] };
  }
  const w = toWorld(x, y);
  return { kind: 'canvas', label: 'Empty canvas', at: { x: Math.round(w.x), y: Math.round(w.y) }, els: [] };
}
function aiDescribeArea(r) {
  const hit = all().filter(n => { const el = els[n.id]; if (!el || el.classList.contains('zhide')) return false; const b = el.getBoundingClientRect(); return b.width && b.left < r.x + r.w && b.right > r.x && b.top < r.y + r.h && b.bottom > r.y; });
  if (!hit.length) { // an area of the interface: say which panel, and what the area shows
    const mid = document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2), panel = mid && !mid.closest('#viewport') && mid.closest('#project-menu, #share-menu, #mods-menu, #ai-menu, #note-body, #help, #titlebar, #node-toolbar, #jump-menu');
    if (panel) {
      const inside = [...panel.querySelectorAll('*')].filter(c => { if (c.children.length && ![...c.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return false; const b = c.getBoundingClientRect(); return b.width && b.left < r.x + r.w && b.right > r.x && b.top < r.y + r.h && b.bottom > r.y; });
      const words = [...new Set(inside.map(c => c.innerText.replace(/[›\s]+/g, ' ').trim().slice(0, 80)).filter(Boolean))].join(' | ').slice(0, 300);
      return { kind: 'interface', label: 'Interface: ' + (words.slice(0, 44) || aiLabel(panel)), what: `an area of ${aiSelector(panel)} showing: ${words}`, selector: aiSelector(panel), html: panel.innerHTML.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/\s+/g, ' ').slice(0, 600), els: [] };
    }
    const w = toWorld(r.x + r.w / 2, r.y + r.h / 2); return { kind: 'canvas', label: 'Empty area', at: { x: Math.round(w.x), y: Math.round(w.y) }, els: [] }; }
  return { kind: 'notes', ids: hit.map(n => n.id), label: hit.length === 1 ? 'Note: ' + firstLine(hit[0].text) : `${hit.length} notes`, els: hit.map(n => els[n.id]) };
}
function openAiBox(target, x, y) {
  closeAiBox(); aiTarget = target;
  for (const el of target.els) el.classList.add('ai-pick'); showMark(target.rect, true);
  aiBox.querySelector('.ab-target').textContent = target.label;
  aiBox.querySelector('.ab-hint').textContent = `Enter to send to ${aiAgentName()} · Esc to cancel`; aiInput.placeholder = `Tell ${aiAgentName()} what to do...`;
  aiBox.hidden = false; aiInput.value = '';
  aiBox.style.left = Math.max(8, Math.min(x + 12, innerWidth - aiBox.offsetWidth - 8)) + 'px';
  aiBox.style.top = Math.max(50, Math.min(y + 12, innerHeight - aiBox.offsetHeight - 8)) + 'px';
  aiInput.focus();
}
const aiOwn = e => e.target.closest && e.target.closest('#ai-box, #ai-tasks, #btn-ai, #btn-mods, #btn-share, #project-btn, #btn-theme'); // these still open their menus, so a menu can be pointed at
window.addEventListener('pointerdown', e => {
  if (!aiMode || aiOwn(e)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.button !== 0) return;
  aiDrag = { x: e.clientX, y: e.clientY, moved: false };
}, true);
let aiHoverEls = [], aiHoverRaf = 0;
function aiHover(x, y) { // show exactly what a click would pick
  for (const el of aiHoverEls) el.classList.remove('ai-hover'); aiHoverEls = [];
  if (!aiMode || aiDrag || !aiBox.hidden || x < 0) { if (aiBox.hidden) showMark(null); return; }
  const t = aiDescribe(x, y); if (t) { aiHoverEls = t.els; for (const el of aiHoverEls) el.classList.add('ai-hover'); } showMark(t && t.rect, false);
}
window.addEventListener('pointermove', e => {
  if (!aiMode) return;
  if (!aiOwn(e)) e.stopImmediatePropagation();
  if (!aiDrag) { const x = aiOwn(e) ? -1 : e.clientX, y = e.clientY; cancelAnimationFrame(aiHoverRaf); aiHoverRaf = requestAnimationFrame(() => aiHover(x, y)); return; }
  if (!aiDrag.moved && Math.hypot(e.clientX - aiDrag.x, e.clientY - aiDrag.y) < 6) return;
  if (!aiDrag.moved) { aiDrag.moved = true; closeAiBox(); }
  const x = Math.min(aiDrag.x, e.clientX), y = Math.min(aiDrag.y, e.clientY), w = Math.abs(e.clientX - aiDrag.x), h = Math.abs(e.clientY - aiDrag.y);
  Object.assign(aiRect.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' }); aiRect.hidden = false; aiDrag.r = { x, y, w, h };
}, true);
window.addEventListener('pointerup', e => {
  if (!aiMode) return;
  if (!aiOwn(e)) e.stopImmediatePropagation();
  const d = aiDrag; aiDrag = null; if (!d) return;
  if (d.moved && d.r) { const t = aiDescribeArea(d.r); openAiBox(t, d.r.x + d.r.w, d.r.y + d.r.h); aiRect.hidden = false; }
  else { const t = aiDescribe(e.clientX, e.clientY); if (t) openAiBox(t, e.clientX, e.clientY); }
}, true);
for (const ev of ['click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup', 'auxclick']) window.addEventListener(ev, e => { if (aiMode && !aiOwn(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
window.addEventListener('keydown', e => {
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyA') { e.preventDefault(); e.stopImmediatePropagation(); setAiMode(!aiMode); return; }
  if (!aiMode) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (!aiBox.hidden) closeAiBox(); else setAiMode(false); return; }
  if (e.target === aiInput) { e.stopImmediatePropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAi(); } }
}, true);
function aiTask(text) {
  const el = document.createElement('div'); el.className = 'ai-task working';
  el.innerHTML = '<span class="spin"></span><div class="at-text"></div><button class="at-x">×</button>';
  el.querySelector('.at-text').textContent = text; el.querySelector('.at-x').onclick = () => el.remove();
  aiTasks.appendChild(el);
  return {
    wait(msg) { el.className = 'ai-task waiting'; el.querySelector('.at-text').textContent = text + '\n' + msg; },
    done(msg, err) { el.className = 'ai-task' + (err ? ' err' : ''); el.querySelector('.at-text').textContent = msg; if (!err) setTimeout(() => el.remove(), 20000); } };
}
// the AI saved a mod: switch it on and (re)start it
function aiModPrefs(mods) { settings.mods = mods; saveModSettings(); } // an AI app turned a mod on or off for a project (set_mod)
async function aiModSaved(id, project) {
  refreshMods(); const meta = modMeta(id); if (!meta) return;
  if (meta.kind === 'content' && project === currentId) { doc.mods = [...new Set([...(doc.mods || []), id])]; scheduleSave(); }
  else if (project) { const l = settings.mods.projects[project] = settings.mods.projects[project] || []; if (!l.includes(id)) l.push(id); }
  else if (!settings.mods.global.includes(id)) settings.mods.global.push(id);
  saveModSettings();
  if (modLive.has(id)) stopMod(id);
  await syncMods(); render(); relayout();
  toast(`Mod “${meta.name}” is on`, 'Turn off', () => { settings.mods.global = settings.mods.global.filter(x => x !== id); for (const k in settings.mods.projects) settings.mods.projects[k] = settings.mods.projects[k].filter(x => x !== id); if (doc.mods) doc.mods = doc.mods.filter(x => x !== id); saveModSettings(); scheduleSave(); syncMods(); });
}
const aiWaiting = {};
function aiRequestDone(id, summary) { const t = aiWaiting[id]; delete aiWaiting[id]; if (t) t.done(summary); else toast(summary); }
async function sendAi() {
  const text = aiInput.value.trim(), t = aiTarget; if (!text || !t) return;
  closeAiBox();
  if (!host || !host.aiAsk) { toast('AI mode works in the desktop app'); return; }
  flushForShare();
  const task = aiTask(`${aiAgentName()}: ${text}`);
  const target = { kind: t.kind, part: t.part, word: t.word, section: t.section, what: t.what, selector: t.selector, html: t.html, at: t.at, notes: (t.ids || []).slice(0, 80).map(id => ({ id, title: firstLine(N(id).text) })) };
  const r = await host.aiAsk({ project: currentId, projectName: doc.name || currentId, target, instruction: text });
  if (r.queued) { task.wait(r.ok); aiWaiting[r.queued] = task; return; }
  task.done(r.error || r.ok || 'Done', !!r.error);
}

/* the big jobs look the tree up through one index each (see treeIndex) */
render = indexed(render);
applyView = indexed(applyView);
onZoomChange = indexed(onZoomChange);
layoutTargets = indexed(layoutTargets);
drawEdges = indexed(drawEdges);
measure = indexed(measure);
paintLevels = indexed(paintLevels);
paintText = indexed(paintText);
focusBranch = indexed(focusBranch);
fitAll = indexed(fitAll);
select = indexed(select);
relayout = indexed(relayout);
renderSections = indexed(renderSections);
boundsAtDepth = indexed(boundsAtDepth);
zoomToBranch = indexed(zoomToBranch);
focusNote = indexed(focusNote);
updateToolbar = indexed(updateToolbar);
fitSections = indexed(fitSections);
anchorNote = indexed(anchorNote);
paintRootMarkers = indexed(paintRootMarkers);
serialize = indexed(serialize);
snapshot = indexed(snapshot);
tidy = indexed(tidy);
toggleFocusKid = indexed(toggleFocusKid);
focusStep = indexed(focusStep);
clearFocus = indexed(clearFocus);
focusScrollBy = indexed(focusScrollBy);
focusSiblings = indexed(focusSiblings);
restore = indexed(restore);
deleteNode = indexed(deleteNode);
deleteMany = indexed(deleteMany);
insertNotes = indexed(insertNotes);
applyScales = indexed(applyScales);
togglePin = indexed(togglePin);

/* ---- the picture an AI app asked for: runs only in a hidden window that cannot write (preload.js, main.js takeShot) ---- */
async function lookAt({ note, section, zoom }) {
  const wait = ms => new Promise(res => setTimeout(res, ms)), frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
  const limit = (p, ms) => Promise.race([p, wait(ms)]);
  const shown = () => all().filter(n => els[n.id] && !goneNow.has(n.id) && !isHidden(n));
  const centre = (r, k) => { const v = view(), mx = (r.x0 + r.x1) / 2, my = (r.y0 + r.y1) / 2, f = k / v.k; v.x = innerWidth / 2 - (mx - v.x) * f; v.y = innerHeight / 2 - (my - v.y) * f; v.k = k; cancelAnimationFrame(viewAnim); viewAnimating = true; viewChanged(); viewAnimating = false; };
  const boxOf = ids => { // on screen, the open description included
    const r = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const id of ids) for (const el of [els[id], els[id] && els[id].querySelector(':scope > .nb-shell')]) if (el && el.isConnected && !isHidden(N(id))) { const b = el.getBoundingClientRect(); r.x0 = Math.min(r.x0, b.left); r.y0 = Math.min(r.y0, b.top); r.x1 = Math.max(r.x1, b.right); r.y1 = Math.max(r.y1, b.bottom); }
    return r;
  };
  document.body.classList.add('look');
  await limit(Promise.all([modSyncing, placing, document.fonts.ready]), 6000);
  const frame = async () => {
    if (note) {
      openAround(note); if (selectedId !== note) select(note);
      zoomToBranch(note, true); await wait(320); // its description has opened
      const ids = [note, ...childrenOf(note).map(n => n.id)], m = 40;
      for (let i = 0; i < 4; i++) {
        const r = boxOf(ids), f = Math.min((innerWidth - 2 * m) / (r.x1 - r.x0), (innerHeight - 2 * m) / (r.y1 - r.y0));
        centre(r, zoom ? zoom : f < 1 ? Math.max(MIN_K, view().k * f) : view().k); await frames();
        if (zoom ? i : f >= 1) break;
      }
      const r = boxOf([note]); if (r.y0 < m || r.x0 < m) { view().y += Math.max(0, m - r.y0); view().x += Math.max(0, m - r.x0); viewChanged(); } // too big for the picture: from its top
    } else {
      if (section) { focusSection(section); await wait(520); selectSection(null); } else fitAll(false);
      if (zoom) centre({ x0: 0, y0: 0, x1: innerWidth, y1: innerHeight }, zoom);
    }
    await frames();
  };
  await frame();
  const pics = [...document.querySelectorAll('#nodes img')].filter(i => !i.complete);
  if (pics.length) { await limit(Promise.all(pics.map(i => new Promise(res => { i.addEventListener('load', res); i.addEventListener('error', res); }))), 5000); await wait(60); }
  await frame(); await wait(300); // what was still fading or opening
  let small = 0, cut = 0;
  for (const n of shown()) { const el = els[n.id], b = (el.querySelector(':scope > .nb-shell') || el).getBoundingClientRect(); if (b.right <= 0 || b.bottom <= 0 || b.left >= innerWidth || b.top >= innerHeight) continue; if (chipNow.has(n.id)) small++; else if (b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight) cut++; }
  return { zoom: Math.round(view().k * 100) / 100, small, cut };
}

/* ---------------- boot ---------------- */

buildToolbar();
setTheme(uiTheme, false);
{
  const list = store.list();
  let id = settings.lastProject && list.some(p => p.id === settings.lastProject) ? settings.lastProject : list[0] && list[0].id;
  if (!id) id = store.create('My first project');
  openProject(id);
}
