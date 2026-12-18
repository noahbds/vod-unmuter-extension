// Dev page: your notes and bookmarks on lines, VODs, runs and moments
// (storage.local devNotes); in every export, and shown from an opened one.
import { api } from '../../page-parts/background-request.js';
import { el, fill, link, muted, table, when } from '../kit/dev-ui.js';

const KINDS = { line: 'Line', vod: 'VOD', run: 'Run', time: 'Moment' };
/** Opens what a note is about: a VOD, a run or a moment. */
const open = (app, n) =>
  n.kind === 'vod'
    ? app.openVod(n.vod)
    : n.kind === 'run'
      ? app.openRun(n.run)
      : app.go('trace', { since: n.t - 10000, until: n.t + 10000 });
/** Whether two notes are about the same thing. */
const sameAs = (a, b) =>
  a.kind === b.kind &&
  (a.kind === 'vod' ? a.vod === b.vod : a.kind === 'run' ? a.run === b.run : a.t === b.t && a.title === b.title);
/** Changes the notes and keeps them. */
async function write(app, change) {
  const { devNotes } = await api.storage.local.get({ devNotes: {} });
  change(devNotes);
  await api.storage.local.set({ devNotes });
  app.noted(devNotes);
}

/**
 * "Note" next to something: { kind, t, vod, run, title }. Its text is asked
 * for in place; empty: a bookmark.
 */
export function noteOn(app, about) {
  const box = el('span', { class: 'noteon' }),
    notes = () => app.d.notes || {};
  const draw = () => {
    const n = Object.values(notes()).find((x) => sameAs(x, about));
    if (!app.canNote()) {
      fill(box, n ? el('span', { class: 'mine' }, n.text || 'Bookmarked') : '');
      return;
    }
    fill(
      box,
      n
        ? [
            el('span', { class: 'mine' }, n.text || 'Bookmarked'),
            link('Change', () => ask(n)),
            link('Remove', async () => {
              await write(app, (all) => {
                delete all[n.id];
              });
              draw();
            }),
          ]
        : link('Note', () => ask(null), 'A note or a bookmark, kept here and in your exports'),
    );
  };
  const ask = (n) => {
    const i = el('input', {
      type: 'text',
      'aria-label': 'Note',
      placeholder: 'A note, or empty for a bookmark',
      value: n ? n.text : '',
    });
    const save = async () => {
      const x = Object.assign({ id: `n${Date.now().toString(36)}`, at: Date.now() }, about, n, {
        text: i.value.trim(),
      });
      await write(app, (all) => {
        all[x.id] = x;
      });
      draw();
    };
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save();
      else if (e.key === 'Escape') draw();
    });
    fill(box, i, el('button', { type: 'button', onclick: save }, 'Keep'));
    i.focus();
  };
  draw();
  return box;
}
/** The Notes tab. */
export function notesTab(app) {
  const list = Object.values(app.d.notes || {}).sort((a, b) => (b.t || b.at) - (a.t || a.at));
  const now = Date.now(),
    here = app.d.live
      ? el('div', { class: 'filters' }, 'This moment:', noteOn(app, { kind: 'time', t: now, title: `At ${when(now)}` }))
      : '';
  return {
    el: el(
      'div',
      { id: 'notes' },
      here,
      list.length
        ? table(
            [
              ['About', (n) => KINDS[n.kind]],
              ['When', (n) => when(n.t)],
              ['', (n) => n.title, 'title'],
              ['Note', (n) => n.text || 'Bookmark'],
              ['Written', (n) => when(n.at)],
              ['', (n) => link('Open', () => open(app, n))],
            ],
            list,
          )
        : muted('None yet. "Note" is next to each line, VOD and run.'),
    ),
    refresh: () => app.show('notes'),
  };
}
