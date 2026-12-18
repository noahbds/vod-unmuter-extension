// Dev page: the export box: everything, or only a VOD, a run or a period; a
// note; made-up names; some sound; and what is in it, before it is saved.
import { el, download, fill, muted, num, plural, size, table, vodName, when } from '../kit/dev-ui.js';
import { filesOfExport, gather } from './gather.js';
import { makeZip } from '../kit/zip.js';
import { devAsk, liveReader } from './data.js';
import { parseRanges } from '../../../dev/analysis/signals.js';

/** A time as the value of a datetime-local input (local time). */
const local = (t) => {
  const x = new Date(t - new Date(t).getTimezoneOffset() * 6e4);
  return x.toISOString().slice(0, 16);
};
/** A date and time input, set to `t`. */
export const timeInput = (label, t) =>
  el('input', { type: 'datetime-local', 'aria-label': label, value: t ? local(t) : '' });
/** A date and time input's value as a time, or 0. */
export const timeOf = (input) => (input.value ? new Date(input.value).getTime() : 0);
/** 16-bit sound of a saved part (store-tools.js devPart) as a WAV file. */
export function wavOf(r) {
  const pcm = Uint8Array.from(atob(r.pcm), (c) => c.charCodeAt(0));
  const v = new DataView(new ArrayBuffer(44)),
    word = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  word(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length, true);
  word(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, r.channels, true);
  v.setUint32(24, r.rate, true);
  v.setUint32(28, r.rate * r.channels * 2, true);
  v.setUint16(32, r.channels * 2, true);
  v.setUint16(34, 16, true);
  word(36, 'data');
  v.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length);
  out.set(new Uint8Array(v.buffer));
  out.set(pcm, 44);
  return out;
}

/**
 * `base`: the whole log (live, or an opened export). asked: { vods, from, to,
 * title, note }: what is picked when it opens. done(files): after it's saved.
 */
export function exportBox(app, base, asked = {}, done = () => {}) {
  const radio = (value, label, ...more) => {
    const i = el('input', { type: 'radio', name: 'scope', value });
    return [i, el('label', null, i, ` ${label}`), ...more];
  };
  const [all, allRow] = radio('all', 'Everything'),
    [vod, vodRow] = radio('vod', asked.vods && asked.title ? asked.title : 'One VOD'),
    [time, timeRow] = radio('time', asked.from && asked.title ? asked.title : 'A period');
  const pick = el(
    'select',
    { 'aria-label': 'VOD' },
    app.vods.filter((v) => v.key).map((v) => el('option', { value: v.key }, vodName(v).slice(0, 90))),
  );
  if (asked.vods) pick.value = asked.vods[0];
  const now = base.live ? Date.now() : base.now,
    from = timeInput('From', asked.from || now - 36e5),
    to = timeInput('To', asked.to || now);
  const note = el('textarea', {
      rows: '3',
      placeholder: 'What happened, what you expected. Shown first when it is opened.',
      'aria-label': 'Your note',
    }),
    safe = el('input', { type: 'checkbox' }),
    sounds = el('input', {
      type: 'text',
      placeholder: 'None. For example 12, 40-42',
      'aria-label': 'Parts whose sound goes along',
    });
  note.value = asked.note || '';
  (asked.vods ? vod : asked.from || asked.to ? time : all).checked = true;
  const say = el('p', { class: 'muted', role: 'status' }),
    seen = el('div', { class: 'preview' }),
    warn = el('p', { class: 'muted' });
  const soundRow = el('label', { class: 'field' }, 'Sound of these saved parts', sounds),
    go = el('button', { type: 'button', id: 'exportNow' }, 'Save the ZIP'),
    look = el('button', { type: 'button', id: 'exportLook' }, 'Look first'),
    cancel = el('button', { type: 'button', onclick: () => box.close() }, 'Cancel');
  const box = el(
    'dialog',
    { class: 'confirm exportbox', 'aria-labelledby': 'exportTitle' },
    el(
      'div',
      { class: 'confirm-body' },
      el('b', { id: 'exportTitle' }, base.live ? 'Export' : `Export from ${base.name}`),
      el('div', { class: 'choices' }, allRow, el('div', null, vodRow, pick), el('div', null, timeRow, from, 'to', to)),
      el('label', { class: 'field' }, 'Your note', note),
      soundRow,
      el('label', null, safe, ' Made-up names for channels, titles and VODs'),
      warn,
      say,
      seen,
      el('div', { class: 'confirm-actions' }, cancel, look, go),
    ),
  );
  const update = () => {
    pick.disabled = !vod.checked;
    from.disabled = to.disabled = !time.checked;
    soundRow.hidden = !(vod.checked && base.live && (app.vodByKey.get(pick.value) || {}).savedParts);
    warn.textContent = safe.checked
      ? "Dates stay: someone who knows these streams could still guess. Your note is kept as you write it, except names found in the log. Twitch's API replies are left out."
      : 'It has channel names, titles and what you watched; no login and no address.';
    ready = null;
    seen.replaceChildren();
  };
  let ready = null,
    got = null;
  const scope = () =>
    vod.checked
      ? { vods: [pick.value], title: vodName(app.vodByKey.get(pick.value) || {}) }
      : time.checked
        ? {
            from: asked.from && from.value === local(asked.from) ? asked.from : timeOf(from),
            to: asked.to && to.value === local(asked.to) ? asked.to : timeOf(to) + 59999,
            title: asked.title,
          }
        : {};
  const prepare = async () => {
    if (ready) return ready;
    const what = Object.assign(scope(), { note: note.value.trim(), safe: safe.checked, notes: base.notes || {} });
    if (what.from && what.to && what.from >= what.to) throw new Error('the period ends before it begins');
    if (base.live && !got)
      got = await gather(base, liveReader(base), (t) => {
        say.textContent = t;
      });
    if (!soundRow.hidden && sounds.value.trim()) {
      what.sounds = {};
      for (const n of parseRanges(sounds.value).slice(0, 30)) {
        say.textContent = `The sound of part ${n}…`;
        try {
          what.sounds[`part-${n}.wav`] = wavOf(await devAsk({ act: 'part', vod: pick.value, num: n }));
        } catch (e) {
          got.missing = got.missing
            .filter((m) => m.what !== `The sound of part ${n}`)
            .concat({ what: `The sound of part ${n}`, why: e.message });
        }
      }
    }
    say.textContent = 'Putting it together…';
    await new Promise((r) => setTimeout(r, 30));
    const files = filesOfExport(base, got, what),
      root = `${files[0].name.split('/')[0]}`,
      zip = await makeZip(files, new Date(base.now));
    say.textContent = '';
    ready = {
      files,
      zip,
      name: `${root}${what.vods ? '-vod' : what.from ? '-period' : ''}${what.safe ? '-shared' : ''}.zip`,
      whole: !what.vods && !what.from && !what.safe,
    };
    return ready;
  };
  const busy = (on) => {
    for (const b of [go, look]) b.disabled = on;
  };
  const run = (work) => async () => {
    busy(true);
    try {
      await work(await prepare());
    } catch (e) {
      say.textContent = `The export failed: ${e.message}`;
    }
    busy(false);
  };
  look.addEventListener(
    'click',
    run((x) => {
      const groups = new Map(),
        bytes = (f) => (typeof f.data === 'string' ? f.data.length : f.data.byteLength);
      for (const f of x.files) {
        const [, a, b] = f.name.split('/'),
          k = b ? `${a}/` : a,
          y = groups.get(k) || { k, n: 0, b: 0 };
        y.n++;
        y.b += bytes(f);
        groups.set(k, y);
      }
      const missing = x.files.find((f) => f.name.endsWith('/MISSING.txt'));
      fill(
        seen,
        el('p', null, el('b', null, `${size(x.zip.length)} as a ZIP, ${plural(x.files.length, 'file')}`)),
        missing
          ? el('div', { class: 'notice' }, 'Not in it:', el('pre', null, missing.data))
          : muted('Nothing is missing.'),
        table(
          [
            ['What', (g) => g.k],
            ['Files', (g) => num(g.n), 'num'],
            ['Size', (g) => size(g.b), 'num'],
          ],
          [...groups.values()].sort((a, b) => b.b - a.b),
        ),
      );
    }),
  );
  go.addEventListener(
    'click',
    run(async (x) => {
      download(x.name, x.zip, 'application/zip');
      await done(x);
      box.close();
    }),
  );
  for (const x of [all, vod, time, pick, from, to, safe, note, sounds]) x.addEventListener('input', update);
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  update();
  box.showModal();
  go.focus();
  return box;
}

/** What an opened export says about itself, over every tab. */
export function exportFacts(d) {
  const s = d.scope,
    bits = [];
  if (d.note) bits.push(el('p', { class: 'their-note' }, el('b', null, 'Note: '), d.note));
  if (s)
    bits.push(
      el(
        'p',
        null,
        `Only a part of the log: ${[s.title, s.from || s.to ? `${s.from ? when(s.from) : 'the start'} to ${when(s.to || d.now)}` : ''].filter(Boolean).join(', ')}.`,
      ),
    );
  if (d.safe) bits.push(el('p', null, 'Channels, titles and VODs have made-up names.'));
  if (d.missing && d.missing.length)
    bits.push(
      el(
        'details',
        null,
        el('summary', null, `${plural(d.missing.length, 'thing')} couldn't be read when it was made, or now`),
        el(
          'ul',
          null,
          d.missing.map((m) => el('li', null, el('b', null, m.what), `: ${m.why}`)),
        ),
      ),
    );
  if (d.apart && d.apart.length)
    bits.push(
      el(
        'details',
        null,
        el(
          'summary',
          null,
          `${plural(d.apart.length, 'total')} kept while it ran ${d.apart.length === 1 ? "doesn't" : "don't"} match the traces`,
        ),
        el('p', null, 'Lines were lost on the way, or the log had already dropped some.'),
        table(
          [
            ['VOD', (x) => x.vod || 'none'],
            ['What', (x) => x.what],
            ['While it ran', (x) => num(x.live), 'num'],
            ['From the traces', (x) => num(x.traces), 'num'],
          ],
          d.apart.slice(0, 50),
        ),
      ),
    );
  return bits;
}
