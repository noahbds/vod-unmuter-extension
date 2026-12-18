// Dev page: what every tab uses (dates, sizes, tables, bars, the long list).
import { h as el } from '../../../common/dom.js';
import { span } from '../../../dev/analysis/findings/words.js';
export { el, span };

/** What is under the pointer (or focused), at once: any element with data-tip. */
let tipBox = null;
/** Shows the tip of the element under the mouse. */
function tip(ev) {
  const at = ev.target.closest ? ev.target.closest('[data-tip]') : null;
  if (!at) {
    if (tipBox) tipBox.hidden = true;
    return;
  }
  if (!tipBox) document.body.append((tipBox = el('div', { class: 'tip', role: 'tooltip' })));
  tipBox.textContent = at.dataset.tip;
  tipBox.hidden = false;
  const r = at.getBoundingClientRect(),
    b = tipBox.getBoundingClientRect();
  const x = ev.clientX || r.left + r.width / 2;
  tipBox.style.left = `${Math.max(6, Math.min(innerWidth - b.width - 6, x - b.width / 2))}px`;
  tipBox.style.top = `${r.top - b.height - 6 > 0 ? r.top - b.height - 6 : r.bottom + 6}px`;
}
for (const e of ['pointerover', 'focusin']) document.addEventListener(e, tip);
addEventListener(
  'scroll',
  () => {
    if (tipBox) tipBox.hidden = true;
  },
  true,
);

/** A number on two digits. */
const pad = (n) => String(n).padStart(2, '0');
/** A time, short when it's today. */
export function when(t) {
  if (!t) return '';
  const d = new Date(t);
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return d.toDateString() === new Date().toDateString() ? hms : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hms}`;
}
/** A count with thousands separators. */
export const num = (n) => Number(n || 0).toLocaleString('en');
/** A size in KB, MB or GB. */
export const size = (b) =>
  !b
    ? '0'
    : b < 1e6
      ? `${(b / 1e3).toFixed(0)} KB`
      : b < 1e9
        ? `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`
        : `${(b / 1e9).toFixed(1)} GB`;
/** A quality's name as the player shows it. */
export const qualityName = (q) => (q === 'chunked' ? 'Source' : q === 'audio_only' ? 'Audio only' : q || '');
/** A VOD's name: channel, date, title. */
export const vodName = (v) =>
  [v.channel, v.streamedAt ? new Date(v.streamedAt).toLocaleDateString() : '', v.title].filter(Boolean).join(' · ') ||
  v.vodId ||
  v.key;
/** A paragraph in grey. */
export const muted = (text) => el('p', { class: 'muted' }, text);
/** A button that looks like a link. */
export const link = (text, onclick, title) => el('button', { type: 'button', class: 'link', title, onclick }, text);
/** Seconds as "1h02m03s". */
export const clock = (sec) =>
  `${Math.floor(sec / 3600)}h${pad(Math.floor((sec % 3600) / 60))}m${pad(Math.floor(sec % 60))}s`;

/** cols: [title, cell(row), class?]. `onrow`: click a row (those that `can`). */
export function table(cols, rows, { onrow, can = () => true } = {}) {
  return el(
    'div',
    { class: 'scroll' },
    el(
      'table',
      null,
      el(
        'thead',
        null,
        el(
          'tr',
          null,
          cols.map(([t, , c]) => el('th', { class: c }, t)),
        ),
      ),
      el(
        'tbody',
        null,
        rows.map((r) => {
          const tr = el(
            'tr',
            { class: onrow && can(r) ? 'click' : null },
            cols.map(([, f, c]) => el('td', { class: c }, f(r))),
          );
          if (onrow && can(r)) {
            tr.tabIndex = 0;
            tr.addEventListener('click', () => onrow(r));
            tr.addEventListener('keydown', (e) => {
              if (e.key === 'Enter' && e.target === tr) onrow(r);
            });
          }
          return tr;
        }),
      ),
    ),
  );
}

/**
 * Bars of one measure: [{ label, value, text }], longest first as given.
 * `of`: the scale's end (percentages: 100).
 */
export function bars(rows, of = 0) {
  const max = of || Math.max(...rows.map((r) => r.value)) || 1;
  return el(
    'div',
    { class: 'bars' },
    rows.map((r) => [
      el('span', null, r.label),
      el(
        'span',
        { class: 'track', title: `${r.label}: ${r.text}` },
        el('i', { style: `width:${Math.max(r.value ? 0.4 : 0, (100 * r.value) / max)}%` }),
      ),
      el('span', { class: 'num' }, r.text),
    ]),
  );
}

/** A card: a label, a big value, a line under it. */
export const card = (label, value, sub, level) =>
  el(
    'div',
    { class: 'card' + (level ? ` ${level}` : '') },
    el('span', { class: 'muted' }, label),
    el('b', null, value),
    sub ? el('small', { class: 'muted' }, sub) : null,
  );
/** A small label. */
export const badge = (text, kind) => el('span', { class: `badge ${kind || ''}` }, text);
/** A select with `options` ([value, text]), set to `value`. */
export const select = (attrs, options, value) => {
  const s = el(
    'select',
    attrs,
    options.map(([v, t]) => el('option', { value: v }, t)),
  );
  if (value !== undefined) s.value = value;
  return s;
};

/** Fills an element; nothing, empty text and lists in lists are fine. */
export const fill = (box, ...kids) =>
  box.replaceChildren(...kids.flat(Infinity).filter((x) => x != null && x !== false && x !== ''));
/** "1 part", "2 parts". */
export const plural = (n, what, many = `${what}s`) => `${num(n)} ${n === 1 ? what : many}`;
/** 90000 -> "1:30", 5400000 -> "1:30:00" */
export const hms = (ms) => {
  const s = Math.round(ms / 1000);
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
    : `${Math.floor(s / 60)}:${pad(s % 60)}`;
};
/** A duration: seconds under a minute, else hours, minutes and seconds. */
export const long = (ms) => (ms == null ? '' : ms < 60e3 ? span(ms) : hms(ms));
/** A chart's legend: [[class, text]]. */
export const legend = (items) =>
  el(
    'div',
    { class: 'legend' },
    items.map(([cls, text]) => el('span', null, el('i', { class: `sw ${cls}` }), text)),
  );
/** A folded part; `open` (a Set) remembers it when it's drawn again. */
export function fold(open, key, title, ...body) {
  const d = el('details', { class: 'fold' }, el('summary', null, title), ...body);
  d.open = open.has(key);
  d.addEventListener('toggle', () => {
    if (d.open) open.add(key);
    else open.delete(key);
  });
  return d;
}

/**
 * A long list: only the rows on screen are drawn, so 200,000 lines scroll
 * as well as 20. Every row is one line high; a click shows it whole below.
 */
const ROW = 22;
/**
 * - A new list that may hold the one shown below (same `keyOf`): it stays shown
 *   as it is, and the list stays where it was scrolled.
 * - New lines on top: what you were reading stays where it is.
 */
export function longList({ row, detail, label }) {
  const space = el('div', { class: 'space' });
  const box = el('div', { class: 'list', tabindex: '0', role: 'listbox', 'aria-label': label }, space);
  const more = el('div', { class: 'detail', hidden: '' });
  let items = [],
    at = -1,
    drawn = '';
  const draw = (force) => {
    const from = Math.max(0, Math.floor(box.scrollTop / ROW) - 10),
      to = Math.min(items.length, from + Math.ceil((box.clientHeight || 600) / ROW) + 20);
    const now = `${from}-${to}-${at}`;
    if (!force && now === drawn) return;
    drawn = now;
    space.style.height = `${items.length * ROW}px`;
    space.replaceChildren(
      ...items.slice(from, to).map((x, i) => {
        const r = row(x);
        r.classList.add('row');
        if (from + i === at) r.classList.add('on');
        r.setAttribute('role', 'option');
        r.style.top = `${(from + i) * ROW}px`;
        r.addEventListener('click', () => pick(from + i));
        return r;
      }),
    );
  };
  const pick = (i) => {
    at = i === at ? -1 : i;
    more.hidden = at < 0;
    more.replaceChildren(...(at < 0 ? [] : [].concat(detail(items[at]))));
    draw(true);
  };
  box.addEventListener('scroll', () => requestAnimationFrame(() => draw()), { passive: true });
  box.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!d || !items.length) return;
    e.preventDefault();
    const n = Math.max(0, Math.min(items.length - 1, at + d));
    if (n !== at) pick(n);
    if (n * ROW < box.scrollTop) box.scrollTop = n * ROW;
    if ((n + 1) * ROW > box.scrollTop + box.clientHeight) box.scrollTop = (n + 1) * ROW - box.clientHeight;
  });
  new ResizeObserver(() => draw(true)).observe(box);
  return {
    el: el('div', { class: 'longlist' }, box, more),
    set(list) {
      items = list;
      at = -1;
      more.hidden = true;
      box.scrollTop = 0;
      draw(true);
    },
    keep(list, keyOf) {
      const was = at >= 0 ? keyOf(items[at]) : null;
      items = list;
      at = was === null ? -1 : list.findIndex((x) => keyOf(x) === was);
      if (at < 0) {
        more.hidden = true;
        more.replaceChildren();
      }
      draw(true);
    },
    prepend(list) {
      if (!list.length) return;
      items = list.concat(items);
      if (at >= 0) at += list.length;
      if (box.scrollTop > 0) box.scrollTop += list.length * ROW;
      draw(true);
    },
    items: () => items,
  };
}

/** Copies text, and says so on the button. */
export async function copy(button, text) {
  const was = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied ✓';
  } catch (e) {
    button.textContent = "Couldn't copy";
  }
  setTimeout(() => {
    button.textContent = was;
  }, 2500);
}
/** Downloads data as a file. */
export function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
