// Dev page: Ctrl/Cmd+K: a tab, a VOD, a channel, a run, a saved search or an
// action, by typing a part of its name.
import { el, vodName, when } from './dev-ui.js';

/** items(): [{ kind, text, run }] */
export function palette(items) {
  let box = null;
  const open = () => {
    if (box) {
      box.close();
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    const all = items(),
      q = el('input', {
        type: 'search',
        placeholder: 'A tab, VOD, channel, run or action…',
        'aria-label': 'Go to',
        autocomplete: 'off',
        role: 'combobox',
        'aria-expanded': 'true',
        'aria-controls': 'paletteList',
      }),
      list = el('ul', { id: 'paletteList', role: 'listbox' });
    let shown = [],
      at = 0;
    const go = (x) => {
      box.close();
      if (x) x.run();
    };
    const draw = () => {
      const words = q.value.toLowerCase().split(/\s+/).filter(Boolean),
        score = (x) => {
          const t = x.text.toLowerCase();
          return words.length && t.startsWith(words[0]) ? 0 : 1;
        };
      shown = all
        .filter((x) => {
          const t = `${x.kind} ${x.text} ${x.more || ''}`.toLowerCase();
          return words.every((w) => t.includes(w));
        })
        .sort((a, b) => score(a) - score(b))
        .slice(0, 40);
      at = Math.min(at, Math.max(0, shown.length - 1));
      list.replaceChildren(
        ...(shown.length
          ? shown.map((x, i) =>
              el(
                'li',
                {
                  role: 'option',
                  id: `pal${i}`,
                  class: i === at ? 'on' : '',
                  'aria-selected': String(i === at),
                  onclick: () => go(x),
                },
                el('span', { class: 'muted' }, x.kind),
                el('span', null, x.text),
              ),
            )
          : [el('li', { class: 'muted' }, 'Nothing has this name.')]),
      );
      q.setAttribute('aria-activedescendant', shown.length ? `pal${at}` : '');
      if (list.children[at] && list.children[at].scrollIntoView) list.children[at].scrollIntoView({ block: 'nearest' });
    };
    q.addEventListener('input', () => {
      at = 0;
      draw();
    });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length);
        draw();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        go(shown[at]);
      }
    });
    box = el('dialog', { class: 'palette', 'aria-label': 'Go to' }, q, list);
    box.addEventListener('click', (e) => {
      if (e.target === box) box.close();
    });
    box.addEventListener('close', () => {
      box.remove();
      box = null;
    });
    document.body.append(box);
    draw();
    box.showModal();
    q.focus();
  };
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      open();
    }
  });
  return open;
}
/** The command palette's items: tabs, actions, runs, VODs. */
export function paletteItems(app, tabs, actions, runs) {
  return [
    ...tabs.map(([k, title]) => ({ kind: 'Tab', text: title, run: () => app.go(k) })),
    ...actions,
    ...Object.entries(app.filters || {}).map(([name, f]) => ({
      kind: 'Search',
      text: name,
      run: () => app.go('trace', f),
    })),
    ...[...new Map(app.archive.filter((r) => r.channel).map((r) => [r.channel.toLowerCase(), r.channel]))].map(
      ([k, name]) => ({ kind: 'Channel', text: name, run: () => app.go('channel', k) }),
    ),
    ...app.vods
      .filter((v) => v.key)
      .map((v) => ({ kind: 'VOD', text: vodName(v), more: `${v.vodId} ${v.key}`, run: () => app.openVod(v.key) })),
    ...runs.map((r) => ({
      kind: 'Run',
      text: `${when(r.at)}, ${r.phases.length} VOD(s)`,
      more: String(r.id),
      run: () => app.openRun(r.id || r.at),
    })),
  ];
}
