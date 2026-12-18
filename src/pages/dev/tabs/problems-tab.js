// Dev page: the Overview's problems: those with one cause as one row, those
// you marked as known apart, each ready to paste in a bug report.
import { api } from '../../page-parts/background-request.js';
import { groupProblems, isKnown, knownKey, madeOf } from '../../../dev/analysis/causes.js';
import { reportOf } from '../../../dev/analysis/report.js';
import { badge, copy, el, fold, link, muted, plural, when } from '../kit/dev-ui.js';

export const LEVEL = { 3: ['Serious', 'bad'], 2: ['Look', 'warn'], 1: ['Note', ''] };
const open = new Set();

/** Markdown for a bug report; its key lines come from the log. */
export async function copyReport(button, app, what) {
  button.disabled = true;
  const f = what.filter || (what.vod ? { vod: what.vod, problems: true } : null);
  const lines = f ? (await app.d.query(Object.assign({}, f, { limit: 40 })).catch(() => ({ lines: [] }))).lines : [];
  button.disabled = false;
  return copy(button, reportOf(app.d, what, lines, app.vodByKey.get(what.vod)));
}
/** Marks a problem as known (with a reason), or not. */
async function setKnown(app, f, reason) {
  const { devKnown } = await api.storage.local.get({ devKnown: {} }),
    k = knownKey(f);
  if (reason === null) delete devKnown[k];
  else devKnown[k] = { reason, at: Date.now(), version: app.d.version, count: f.count || 1 };
  await api.storage.local.set({ devKnown });
  app.d.known = devKnown;
}

/** A list of problems, grouped by cause. */
export function problemList(app, list, show, draw) {
  const { d } = app,
    known = list.filter((f) => isKnown(f, d.known, d.version)),
    fresh = list.filter((f) => !known.includes(f));
  const row = (f) => {
    const v = f.vod && app.vodByKey.get(f.vod),
      was = d.known && d.known[knownKey(f)],
      ask = el('span');
    const mark = () => {
      const i = el('input', { type: 'text', placeholder: 'Why is it fine?', 'aria-label': 'Why is it fine?' }),
        keep = async () => {
          await setKnown(app, f, i.value.trim());
          draw();
        };
      i.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') keep();
      });
      ask.replaceChildren(i, el('button', { type: 'button', onclick: keep }, 'Hide it'));
      i.focus();
    };
    return el(
      'li',
      null,
      badge(...LEVEL[f.level]),
      el(
        'div',
        null,
        el('b', { title: f.about }, f.title),
        el('span', null, ` ${f.text}`),
        el(
          'div',
          { class: 'muted' },
          [
            f.at ? when(f.at) : '',
            f.about,
            was &&
              `${known.includes(f) ? 'known' : 'was known'} since ${when(was.at)}${was.reason ? `: ${was.reason}` : ''}`,
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        ask,
      ),
      el(
        'div',
        { class: 'row-actions' },
        v
          ? link(
              `${v.channel || 'VOD'}${v.streamedAt ? ' ' + new Date(v.streamedAt).toLocaleDateString() : ''}`,
              () => app.openVod(f.vod),
              'Open this VOD',
            )
          : null,
        f.filter || f.tab ? link('Show', () => show(f)) : null,
        link('Copy', (e) => copyReport(e.target, app, f), 'For a bug report, as Markdown'),
        f.at
          ? link(
              'Export',
              () =>
                app.exportOnly(
                  f.vod
                    ? { vods: [f.vod], title: f.title, note: `${f.title}: ${f.text}` }
                    : { from: f.at - 30 * 6e4, to: f.at + 10 * 6e4, title: f.title, note: `${f.title}: ${f.text}` },
                ),
              'An export of only this: its VOD, or the half hour before it',
            )
          : null,
        d.live
          ? known.includes(f)
            ? link('Not known', async () => {
                await setKnown(app, f, null);
                draw();
              })
            : link('Known', mark, 'Hides it until a newer version, or until it gets worse')
          : null,
      ),
    );
  };
  const rows = (l) => el('ul', { class: 'findings' }, l.map(row));
  const group = (g, i) =>
    el(
      'li',
      { class: 'group' },
      badge(...LEVEL[g.level]),
      fold(
        open,
        g.title,
        [
          el('b', null, g.title),
          ` ${plural(g.items.length, 'problem')}: ${madeOf(g.items)}${g.why ? `. ${g.why}` : ''}`,
        ],
        rows(g.items),
      ),
    );
  const all = groupProblems(fresh, d);
  return el(
    'div',
    null,
    all.length
      ? el(
          'ul',
          { class: 'findings', id: 'findings' },
          all.map((x, i) => (x.items ? group(x, i) : row(x))),
        )
      : muted(known.length ? 'Nothing but what you marked as known.' : 'Nothing wrong in this log.'),
    known.length ? fold(open, 'known', `${plural(known.length, 'known problem')}, hidden`, rows(known)) : '',
  );
}
