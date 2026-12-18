// Dev page: the Exports tab: what is kept in this browser (opened ones and
// the automatic ones), and the switches of the automatic ones.
import { api } from '../../page-parts/background-request.js';
import { archiveOf, mergeRecord } from '../../../dev/analysis/archive.js';
import { forget, listKept, zipOf } from './library.js';
import { badge, download, el, fill, link, muted, num, plural, size, table, when } from '../kit/dev-ui.js';

/** The Exports tab: the kept exports, made by hand or by themselves. */
export function exportsTab(app) {
  const box = el('div', { id: 'exports' }),
    list = el('div'),
    say = el('p', { class: 'muted', role: 'status' });
  const flip = (key, title, about, on) => {
    const c = el('input', { type: 'checkbox', value: key });
    c.checked = on;
    c.addEventListener('change', async () => {
      const { devAutoExport } = await api.storage.local.get({ devAutoExport: {} });
      await api.storage.local.set({ devAutoExport: Object.assign(devAutoExport, { [key]: c.checked }) });
    });
    return el('label', null, c, el('span', null, el('b', null, title), el('span', { class: 'muted' }, about)));
  };
  const draw = async () => {
    const [kept, { devAutoExport: auto }] = await Promise.all([
      listKept(),
      api.storage.local.get({ devAutoExport: {} }),
    ]);
    fill(
      list,
      kept.length
        ? table(
            [
              ['Made or opened', (x) => when(x.at)],
              ['Name', (x) => x.name],
              ['', (x) => badge(x.kind === 'auto' ? 'Automatic' : 'Opened')],
              ['Why', (x) => x.why, 'title'],
              ['Size', (x) => size(x.size), 'num'],
              [
                '',
                (x) =>
                  el(
                    'span',
                    { class: 'row-actions' },
                    link('Open', async () => {
                      say.textContent = 'Opening…';
                      await app.openKept(x);
                    }),
                    link('Save as a file', async () => download(`${x.name}.zip`, await zipOf(x.id), 'application/zip')),
                    link('Forget', async () => {
                      await forget(x.id);
                      draw();
                    }),
                  ),
              ],
            ],
            kept,
          )
        : muted('None yet.'),
      el('h2', null, 'Made by themselves'),
      el(
        'div',
        { class: 'switches' },
        flip('problem', 'On a serious problem', 'At most one every 6 hours.', auto.problem !== false),
        flip('daily', 'Once a day', 'While the browser runs.', auto.daily !== false),
      ),
      muted(
        "The last 5 are kept, in this browser only. With no Twitch tab open they have the background's part alone: no tab is opened for this.",
      ),
    );
  };
  const others = app.sources().filter((d) => !d.live);
  fill(
    box,
    el('h2', null, 'Kept in this browser'),
    list,
    others.length
      ? [
          el('h2', null, 'Add to what is known for good'),
          muted(
            "The VODs of an opened export (muted, saved, lost, each check) join this browser's own record: the Race and Channels graphs then count them too. One that is in both is counted once.",
          ),
          el(
            'div',
            { class: 'row-actions' },
            others.map((d) =>
              d.safe
                ? muted(`${d.name} has made-up names: it can't be added.`)
                : el(
                    'button',
                    {
                      type: 'button',
                      onclick: async (e) => {
                        const b = e.target;
                        b.disabled = true;
                        say.textContent = await addArchive(d);
                        await app.reload();
                      },
                    },
                    `Add ${d.name}`,
                  ),
            ),
          ),
        ]
      : '',
    say,
  );
  draw().catch((e) => fill(list, muted(`They can't be read: ${e.message}`)));
  return { el: box };
}
/** Adds what an export knows of each VOD to the archive. */
async function addArchive(d) {
  const { devArchive } = await api.storage.local.get({ devArchive: {} }),
    before = Object.keys(devArchive).length;
  /** (A cut export knows only a part of its VODs: what is kept says more.) */
  const record = (r) => ({
    c: r.channel,
    t: r.title,
    s: r.streamedAt || undefined,
    e: r.endedAt || undefined,
    mu: r.mutedAt || undefined,
    m: r.muted,
    sv: r.saved,
    k: r.savedAt || undefined,
    g: r.goneFirst,
    l: r.lost,
    at: r.last,
    n: r.looks.map((x) => [x.at, x.left, x.of]),
  });
  const all = archiveOf(d).filter((r) => r.vodId);
  for (const r of all)
    devArchive[r.vodId] = devArchive[r.vodId] ? mergeRecord(record(r), devArchive[r.vodId]) : record(r);
  await api.storage.local.set({ devArchive });
  return `${plural(all.length, 'VOD')} read, ${num(Object.keys(devArchive).length - before)} new.`;
}
