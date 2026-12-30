/* @mindview-mod
{
  "id": "markdown",
  "name": "Markdown",
  "version": "1.0.0",
  "kind": "content",
  "description": "Draws Markdown in titles, descriptions and tables: headings, lists, bold, italic, links and more.",
  "author": "Mindview",
  "tags": ["Text formatting"],
  "icon": "M3 14V6l3.500 4L10 6v8M14.500 6v8M12 11.500l2.500 2.500L17 11.500",
  "about": "Write Markdown in a note and see it formatted. It works in titles, in descriptions and in the cells of a table.\n\n- # Heading, ## Smaller heading\n- 1. Numbered list (Enter goes on with the next number)\n- **bold**, *italic*, ~~strike~~, `code`\n- > Quote, and --- on its own for a line\n- [text](https://address) for a link; click it to open it\n- Three backticks above and below for a block of code\n- | a | b | rows with a | --- | row under the first make a table\n\nWhile you write in a text you see what you typed; it is formatted when you leave it.\n\nIn tables, a column of numbers is aligned to the right.\n\nThe notes keep the text exactly as written, so nothing changes in them when you switch this off.",
  "media": ["example.png"]
}
*/
Mindview.mod(api => {
  // The text stays in the page exactly as written: signs that are not shown are only hidden (.tx-x), so
  // textContent is always the note's own text. While a text is being written it is shown plain (the last styles below).
  const EDIT = ':is(.node.editing > .text, #note-body .nb-text:focus, .tbl [contenteditable="plaintext-only"])';
  api.addStyle(`
    .md-h { font-weight: 700; line-height: 1.3; }
    .md-h1 { font-size: 1.45em; } .md-h2 { font-size: 1.25em; } .md-h3 { font-size: 1.1em; }
    .md + .md-h { margin-top: .35em; } .md-h + .md:not(.md-gap) { margin-top: .15em; }
    .md-gap { line-height: .8; }
    .tx-li.num { padding-left: calc(var(--d, 0) * 1.15em + 1.6em); } .tx-m.num { min-width: 1.6em; margin-left: -1.6em; }
    .md-b { font-weight: 700; } .md-i { font-style: italic; } .md-s { text-decoration: line-through; }
    .md-c, .md-pre { font-family: Consolas, "Cascadia Mono", "SF Mono", Menlo, monospace; font-size: .92em; background: color-mix(in srgb, var(--text) 9%, transparent); border-radius: .3em; }
    .md-c { padding: .08em .32em; }
    .md-pre { display: block; padding: .45em .7em; margin: .2em 0; }
    .md-q { border-left: .18em solid var(--line); padding-left: .7em; color: var(--text-dim); }
    .md-hr { height: 0; margin: .6em 0; border-top: max(1px, .08em) solid var(--line); }
    .md-a { color: var(--accent); text-decoration: underline; text-underline-offset: .15em; cursor: pointer; }
    .node.notext .md-a { pointer-events: none; }
    .md-t { display: table; border-collapse: collapse; margin: .25em 0; }
    .md-tr { display: table-row; } .md-tr.head { font-weight: 600; }
    .md-td { display: table-cell; padding: .2em .6em; border: max(1px, .07em) solid var(--line); vertical-align: top; }
    .md-tr.head > .md-td { background: color-mix(in srgb, var(--text) 7%, transparent); }
    .md-right { text-align: right; } .md-center { text-align: center; }
    .tbl .md-num { text-align: right; font-variant-numeric: tabular-nums; }
    ${EDIT} :is(.md, .md *):not(.ts) { display: inline; margin: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: none; }
  `);

  const span = (cls, text) => { const s = document.createElement('span'); s.className = cls; if (text) s.textContent = text; return s; };
  const hide = text => span('tx-x', text);

  // ---- inside a line ----
  const INLINE = new RegExp([
    /\\(?<esc>[\\`*_~[\]()#+\-.!|>])/,
    /(?<tick>`+)(?<code>[^`\n](?:[^\n]*?[^`\n])?)\k<tick>(?!`)/,
    /\[(?<label>[^\]\n]+)\]\((?<url>(?:https?|mindview):\/\/[^\s)]+)\)/,
    /(?<bare>https?:\/\/[^\s<>)\]|]*[^\s<>)\]|.,;:!?'"*_~])/,
    /(?<!\*)\*\*\*(?=[^\s*])(?<both>[^*\n]*[^\s*])\*\*\*(?!\*)/,
    /(?<!\*)\*\*(?=[^\s*])(?<b1>[^\n]*?[^\s])\*\*(?!\*)/,
    /(?<![\w_])__(?=[^\s_])(?<b2>[^\n]*?[^\s])__(?![\w_])/,
    /~~(?=[^\s~])(?<strike>[^\n]*?[^\s])~~/,
    /(?<![*\w])\*(?=[^\s*])(?<i1>(?:[^*\n]|\*\*[^*\n]+\*\*)*?[^\s*]|\*\*[^*\n]+\*\*)\*(?![*\w])/,
    /(?<![_\w])_(?=[^\s_])(?<i2>(?:[^_\n]|(?<=\w)_(?=\w))*?[^\s_])_(?![_\w])/,
  ].map(r => r.source).join('|'), 'g');
  function inline(to, text) {
    let at = 0; const plain = t => { if (t) to.appendChild(document.createTextNode(t)); };
    for (const m of text.matchAll(INLINE)) {
      const g = m.groups, all = m[0]; plain(text.slice(at, m.index)); at = m.index + all.length;
      const wrap = (cls, sign, inner, raw) => { const s = span(cls); if (raw) s.textContent = inner; else inline(s, inner); to.append(hide(sign), s, hide(all.slice(sign.length + inner.length))); return s; };
      if (g.esc) { to.append(hide('\\'), g.esc); }
      else if (g.code) wrap('md-c', g.tick, g.code, true);
      else if (g.url) wrap('md-a', '[', g.label).dataset.url = g.url;
      else if (g.bare) { const s = span('md-a', all); s.dataset.url = all; to.appendChild(s); }
      else if (g.both) wrap('md-b md-i', '***', g.both);
      else if (g.b1 || g.b2) wrap('md-b', all.slice(0, 2), g.b1 || g.b2);
      else if (g.strike) wrap('md-s', '~~', g.strike);
      else wrap('md-i', all[0], g.i1 || g.i2);
    }
    plain(text.slice(at));
  }

  // ---- lines ----
  const SPLIT = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
  // a number, with a sign, a currency, a % or a short unit: 12, -3.5, 1,200, €40, 12 kg, 95%
  const NUM = /^[-+−]?\s?[$€£¥]?\s?[-+−]?\d[\d.,\u00a0' ]*(?:\s?(?:%|[$€£¥]|[a-zA-Zµ]{1,3}))?$/;
  const bare = t => t.replace(/[*_~`\\]/g, '').trim();
  const numeric = list => { const v = list.map(bare).filter(t => t && !/^[-–—]$/.test(t)); return v.length > 0 && v.every(t => NUM.test(t)); };
  function cellsOf(line) { // [before, text, before, text, ..., end]: the signs and spaces between cells, and the cells
    const out = []; let sign = '', i = 0;
    const lead = /^\s*\|?/.exec(line)[0]; sign = lead; i = lead.length;
    while (i < line.length) {
      let j = i; while (j < line.length && line[j] !== '|') j += line[j] === '\\' ? 2 : 1;
      j = Math.min(j, line.length);
      const raw = line.slice(i, j), text = raw.trim(), a = text ? raw.indexOf(text) : raw.length;
      if (j >= line.length && !text) { sign += raw; break; } // after the last |
      out.push(sign + raw.slice(0, a), text); sign = raw.slice(a + text.length) + (line[j] || ''); i = j + 1;
    }
    out.push(sign); return out;
  }
  function table(rows) {
    const box = span('md md-t'), parts = rows.map(cellsOf), marks = parts[1], w = parts[0].length;
    const side = []; for (let c = 1; c < w; c += 2) { const k = marks[c] || ''; side[c] = /^:-+:$/.test(k) ? ' md-center' : /-:$/.test(k) || (!/^:/.test(k) && numeric(parts.slice(2).map(p => (c < p.length - 1 ? p[c] : '')))) ? ' md-right' : ''; }
    parts.forEach((p, r) => {
      const nl = r < rows.length - 1 ? '\n' : '';
      if (r === 1) { box.appendChild(hide(rows[1] + nl)); return; }
      const tr = span('md-tr' + (r ? '' : ' head'));
      for (let c = 0; c + 1 < p.length; c += 2) { const td = span('md-td' + (side[c + 1] || '')); td.appendChild(hide(p[c])); inline(td, p[c + 1]); tr.appendChild(td); }
      const tail = hide(p[p.length - 1] + nl); (tr.lastChild || tr).appendChild(tail); box.appendChild(tr);
    });
    return box;
  }
  function draw(text) {
    const out = document.createDocumentFragment(), lines = text.split('\n'), end = i => (i < lines.length - 1 ? '\n' : ''); let depths = [], num = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], nl = end(i); let m;
      if ((m = /^\s*(`{3,})[^`]*$/.exec(line))) {
        let j = i + 1; while (j < lines.length && !(lines[j].trim().startsWith(m[1]) && /^\s*`+\s*$/.test(lines[j]))) j++;
        if (j < lines.length) {
          const pre = span('md md-pre'); pre.append(hide(line + nl), lines.slice(i + 1, j).join('\n'), hide((j > i + 1 ? '\n' : '') + lines[j] + end(j)));
          out.appendChild(pre); i = j; depths = []; continue;
        }
      }
      if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && SPLIT.test(lines[i + 1]) && cellsOf(line).length === cellsOf(lines[i + 1]).length) {
        let j = i + 2; while (j < lines.length && lines[j].includes('|')) j++;
        const t = table(lines.slice(i, j)); if (j < lines.length) t.appendChild(hide('\n'));
        out.appendChild(t); i = j - 1; depths = []; continue;
      }
      const row = span('md tx-l'); out.appendChild(row);
      if (!line.trim()) { row.classList.add('md-gap'); row.textContent = line + nl; continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { row.classList.add('md-hr'); row.appendChild(hide(line + nl)); depths = []; continue; }
      if ((m = /^(#{1,6})[ \t]+(?=\S)/.exec(line))) { row.classList.add('md-h', 'md-h' + m[1].length); row.appendChild(hide(m[0])); inline(row, line.slice(m[0].length)); row.append(nl); depths = []; continue; }
      if ((m = /^\s*>[ \t]?/.exec(line))) { row.classList.add('md-q'); row.appendChild(hide(m[0])); inline(row, line.slice(m[0].length)); row.append(nl); depths = []; continue; }
      if ((m = /^([ \t]*)([-*+•]|\d{1,4}[.)])([ \t]+)(?=\S)/.exec(line))) {
        const at = m[1].replace(/\t/g, '    ').length; num = /\d/.test(m[2]);
        while (depths.length && depths[depths.length - 1] > at) depths.pop();
        if (!depths.length || depths[depths.length - 1] < at) depths.push(at);
        row.classList.add('tx-li'); row.style.setProperty('--d', depths.length - 1); if (num) row.classList.add('num');
        if (m[1]) row.appendChild(hide(m[1]));
        const mark = span('tx-m' + (num ? ' num' : '')); if (num) mark.textContent = m[2] + m[3]; else mark.appendChild(hide(m[2] + m[3]));
        row.appendChild(mark); inline(row, line.slice(m[0].length)); row.append(nl); continue;
      }
      if (depths.length && (m = /^[ \t]+/.exec(line))) { row.classList.add('tx-li'); row.style.setProperty('--d', depths.length - 1); if (num) row.classList.add('num'); row.appendChild(hide(m[0])); inline(row, line.slice(m[0].length)); row.append(nl); continue; } // goes on with the item above
      depths = []; inline(row, line); row.append(nl);
    }
    return out;
  }

  // ---- the texts on the page ----
  const SIGNS = /[*_~`#>|[\\]|https?:\/\/|^\s*(?:\d{1,4}[.)]|\+)[ \t]|^\s*-{3,}\s*$/m; // without any of these there is nothing to draw
  const done = new WeakMap(); // element -> the text drawn in it
  function dress(el, cell) {
    const text = el.textContent, has = !!el.querySelector(':scope > .md');
    if (done.get(el) === text && (has || !SIGNS.test(text))) return;
    done.set(el, text);
    if (!SIGNS.test(text)) { if (has) el.textContent = text; return; }
    let out; if (cell) { out = span('md'); inline(out, text); } else out = draw(text);
    if (out.textContent !== text) { console.error('markdown: text left as it is'); return; } // never show anything else than what is written
    el.replaceChildren(out);
  }
  const tables = new WeakMap(); // a drawn table's body -> the content it was drawn for
  function dressTable(box) {
    const body = box.querySelector('tbody'), key = box.dataset.k; if (!body || tables.get(body) === key) return;
    const rows = [...body.rows], writing = body.querySelector('[contenteditable="plaintext-only"]');
    for (const row of rows) for (const c of row.cells) if (c !== writing) dress(c, true);
    const data = rows.filter(r => r.cells[0].tagName !== 'TH');
    for (let c = 0; c < rows[0].cells.length; c++) { const num = numeric(data.map(r => r.cells[c].textContent)); for (const r of rows) r.cells[c].classList.toggle('md-num', num); }
    if (!writing) tables.set(body, key);
  }
  const wrote = e => { const c = e.target.closest && e.target.closest('.tbl td, .tbl th'); if (c) tables.delete(c.closest('tbody')); }; // written in: drawn again, even if it says the same
  document.addEventListener('focusout', wrote, true);
  api.onCleanup(() => document.removeEventListener('focusout', wrote, true));
  api.on('note', el => {
    const t = el.querySelector(':scope > .text'), pb = el.querySelector(':scope > .pin-body > .pb-text'), box = el.querySelector(':scope > .tbl');
    if (t && !el.classList.contains('editing')) dress(t);
    if (pb) dress(pb);
    if (box) dressTable(box);
  }, { first: true });
  api.on('body', el => dress(el), { first: true });
  api.onCleanup(() => { // empty: Mindview draws them afresh
    for (const n of api.app.notes()) {
      const el = api.app.element(n.id); if (!el) continue;
      if (!el.classList.contains('editing')) el.querySelector('.text').textContent = '';
      const pb = el.querySelector(':scope > .pin-body > .pb-text'), box = el.querySelector(':scope > .tbl');
      if (pb) pb.textContent = ''; if (box) delete box.dataset.k;
    }
    const b = document.querySelector('#note-body .nb-text'); if (b && document.activeElement !== b) b.textContent = '';
  });

  // ---- Enter goes on with a numbered list; on an empty item it ends it ----
  let busy = false; // the line break below is our own
  const onEnter = e => { if (busy) return; busy = true; try { enter(e); } finally { busy = false; } };
  const enter = e => {
    if (e.defaultPrevented || (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph')) return;
    const box = e.target.closest && e.target.closest('.node.editing > .text, #note-body .nb-text'), sel = getSelection();
    if (!box || !sel.rangeCount || !sel.isCollapsed) return;
    const r = document.createRange(); r.setStart(box, 0); r.setEnd(sel.anchorNode, sel.anchorOffset);
    const line = r.toString().split('\n').pop(), m = /^([ \t]*)(\d{1,4})([.)] )(.*)$/.exec(line); if (!m) return;
    e.preventDefault();
    if (m[4].trim()) { document.execCommand('insertLineBreak'); document.execCommand('insertText', false, m[1] + (+m[2] + 1) + m[3]); return; }
    for (let i = 0; i < line.length; i++) sel.modify('extend', 'backward', 'character');
    document.execCommand('delete');
  };
  document.addEventListener('beforeinput', onEnter);
  api.onCleanup(() => document.removeEventListener('beforeinput', onEnter));

  // ---- links ----
  const link = e => { const a = e.target.closest && e.target.closest('.md-a'); return a && e.button === 0 && !a.closest(EDIT) ? a : null; };
  const hold = e => { if (link(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }; // the note is not dragged, the text not opened for writing
  const go = e => { const a = link(e); if (!a) return; e.preventDefault(); e.stopImmediatePropagation(); api.app.open(a.dataset.url); };
  for (const t of ['pointerdown', 'mousedown', 'dblclick']) window.addEventListener(t, hold, true);
  window.addEventListener('click', go, true);
  api.onCleanup(() => { for (const t of ['pointerdown', 'mousedown', 'dblclick']) window.removeEventListener(t, hold, true); window.removeEventListener('click', go, true); });
});
