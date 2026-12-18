// Dev page: what every chart can do: drag over one with a time axis to pick
// that time for the whole page, and save any of them as a picture.
import { download, el, link, span, when } from './dev-ui.js';

/** Drag to pick a time. A plot with data-from and data-to (times) is one. */
export function dragToZoom(onpick) {
  let at = null,
    box = null,
    menu = null;
  const close = () => {
    if (menu) menu.remove();
    if (box) box.remove();
    menu = box = at = null;
  };
  document.addEventListener('pointerdown', (e) => {
    if (menu && menu.contains(e.target)) return;
    close();
    const plot = e.button === 0 && e.target.closest('[data-from]');
    if (!plot) return;
    const r = plot.getBoundingClientRect();
    at = { plot, r, x: e.clientX, from: Number(plot.dataset.from), to: Number(plot.dataset.to) };
  });
  document.addEventListener('pointermove', (e) => {
    if (!at || menu) return;
    const a = Math.max(at.r.left, Math.min(at.x, e.clientX)),
      b = Math.min(at.r.right, Math.max(at.x, e.clientX));
    if (!box) {
      if (b - a < 6) return;
      at.plot.append((box = el('i', { class: 'picked' })));
    }
    e.preventDefault();
    box.style.left = `${a - at.r.left}px`;
    box.style.width = `${b - a}px`;
    Object.assign(at, { a, b });
  });
  document.addEventListener('pointerup', (e) => {
    if (!at || !box) {
      at = null;
      return;
    }
    if (menu) return;
    /** (The click that ends a drag opens nothing under it.) */
    const swallow = (c) => {
      c.stopPropagation();
      c.preventDefault();
    };
    addEventListener('click', swallow, true);
    setTimeout(() => removeEventListener('click', swallow, true), 0);
    const time = (x) => Math.round(at.from + ((x - at.r.left) / at.r.width) * (at.to - at.from)),
      from = time(at.a),
      to = time(at.b),
      act = (what) => () => {
        const p = { from, to };
        close();
        onpick(what, p);
      };
    menu = el(
      'div',
      { class: 'picked-menu', role: 'dialog', 'aria-label': 'The time picked' },
      el('b', null, `${when(from)} to ${when(to)}`),
      el('span', { class: 'muted' }, span(to - from)),
      link('Show only this time', act('period')),
      link('Its lines', act('lines')),
      link('Export it', act('export')),
      link('Cancel', close),
    );
    document.body.append(menu);
    const m = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(6, Math.min(innerWidth - m.width - 6, e.clientX - m.width / 2))}px`;
    menu.style.top = `${Math.min(innerHeight - m.height - 6, at.r.bottom + 6)}px`;
    menu.querySelector('button').focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
  return close;
}

// A chart as a picture: its HTML and the page's styles in an SVG, drawn.
// on a canvas. Nothing is fetched.
let styles = null;
/** A chart as a PNG picture. */
export async function pictureOf(chart) {
  if (styles === null)
    styles = [...document.styleSheets]
      .flatMap((s) => {
        try {
          return [...s.cssRules].map((r) => r.cssText);
        } catch (e) {
          return [];
        }
      })
      .join('\n');
  const r = chart.getBoundingClientRect(),
    pad = 14,
    title = titleOf(chart),
    head = title ? 26 : 0,
    W = Math.ceil(r.width + 2 * pad),
    hgt = Math.ceil(r.height + 2 * pad + head),
    copyOf = chart.cloneNode(true),
    legend = chart.previousElementSibling,
    key = legend && legend.classList.contains('legend') ? legend.cloneNode(true) : null,
    extra = key ? Math.ceil(legend.getBoundingClientRect().height) + 6 : 0;
  for (const x of copyOf.querySelectorAll('button')) {
    const i = document.createElement('i');
    for (const a of x.attributes) if (a.name === 'class' || a.name === 'style') i.setAttribute(a.name, a.value);
    i.append(...x.childNodes);
    x.replaceWith(i);
  }
  const body = el(
    'div',
    { class: 'picture', style: `width:${W}px;height:${hgt + extra}px;padding:${pad}px` },
    title ? el('div', { class: 'picture-title' }, title) : null,
    key,
    copyOf,
  );
  const dark = matchMedia('(prefers-color-scheme: dark)').matches,
    css = `${styles.replace(/:root/g, '.picture')}`.replace(
      /@media \(prefers-color-scheme: dark\)/g,
      dark ? '@media all' : '@media not all',
    );
  const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${hgt + extra}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>${css.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style>${new XMLSerializer().serializeToString(body)}</div></foreignObject></svg>`;
  const img = new Image();
  await new Promise((ok, no) => {
    img.onload = ok;
    img.onerror = () => no(new Error("this browser can't draw it"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
  });
  const c = Object.assign(document.createElement('canvas'), { width: W * 2, height: (hgt + extra) * 2 }),
    g = c.getContext('2d');
  g.scale(2, 2);
  g.fillStyle = getComputedStyle(document.body).backgroundColor;
  g.fillRect(0, 0, W, hgt + extra);
  g.drawImage(img, 0, 0);
  return new Promise((ok, no) =>
    c.toBlob((b) => (b ? ok(b) : no(new Error("this browser can't draw it"))), 'image/png'),
  );
}
/** A chart's title, for its picture's file name. */
function titleOf(chart) {
  for (let x = chart; x && x.id !== 'main'; x = x.parentElement)
    for (let p = x.previousElementSibling; p; p = p.previousElementSibling)
      if (p.tagName === 'H2') return p.textContent;
      else {
        const h = p.querySelector && [...p.querySelectorAll('h2')].pop();
        if (h) return h.textContent;
      }
  return '';
}
/** A button in the corner of the chart under the pointer (or focused). */
export function pictureButton() {
  const b = el(
    'button',
    { type: 'button', class: 'picture-button', hidden: '', title: 'Save this chart as a PNG' },
    'PNG',
  );
  let chart = null;
  document.body.append(b);
  document.addEventListener('pointerover', (e) => {
    if (e.target === b) return;
    const c = e.target.closest && e.target.closest('.graph, .lanes, .heat, .columns');
    if (c === chart) return;
    chart = c;
    b.hidden = !c;
    if (!c) return;
    const r = c.getBoundingClientRect();
    b.style.left = `${Math.min(document.documentElement.clientWidth, r.right) + scrollX - b.offsetWidth}px`;
    b.style.top = `${r.top + scrollY - b.offsetHeight - 2}px`;
  });
  b.addEventListener('click', async () => {
    const c = chart;
    b.disabled = true;
    try {
      download(`${(titleOf(c) || 'chart').replace(/[^\w]+/g, '-').toLowerCase()}.png`, await pictureOf(c), 'image/png');
    } catch (e) {
      b.textContent = e.message;
      setTimeout(() => {
        b.textContent = 'PNG';
      }, 3000);
    }
    b.disabled = false;
  });
}
