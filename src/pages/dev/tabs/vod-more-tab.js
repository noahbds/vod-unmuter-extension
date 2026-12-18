// Dev page: the rest of a VOD's page: what was left at each check, its
// playlists compared, the player's buffer, and what its parts wait for now.
import { bufferLooks } from '../../../dev/analysis/contexts.js';
import { span } from '../../../dev/analysis/findings/words.js';
import { comparePlaylists, rangesOf, rewritten, sideBySide } from '../../../dev/analysis/playlist-compare.js';
import { sittings } from '../../../dev/analysis/playback.js';
import { checksOf } from '../../../dev/analysis/race.js';
import { devAsk } from '../data/data.js';
import { lineChart, timeAxis } from '../kit/graphs.js';
import { badge, el, fill, legend, muted, num, plural, qualityName, select, table, when } from '../kit/dev-ui.js';

/** What was left at each check, with what was saved by then. */
export function leftOverTime(app, v) {
  const looks = checksOf(v),
    saves = ((v.stat && v.stat.saves) || []).filter((x) => x.added > 0);
  if (looks.length < 2 && !saves.length) return null;
  const { d } = app,
    now = d.live ? Date.now() : d.now,
    from = Math.min(v.endedAt || Infinity, looks[0] ? looks[0].at : Infinity, ...saves.map((s) => s.t)),
    last = Math.max(looks.length ? looks[looks.length - 1].at : 0, ...saves.map((s) => s.t)),
    to = Math.min(now, last + Math.max(6e5, (last - from) * 0.1)),
    of = Math.max(v.muted, ...looks.map((l) => l.of), 1);
  let sum = 0;
  const open = (t) => () => app.go('trace', { vod: v.key, stages: ['check'], since: t - 10 * 6e4, until: t + 6e4 });
  const left = {
    cls: 'check',
    name: 'Still on Twitch',
    step: true,
    dots: true,
    points: looks.map((l) => ({
      x: l.at,
      y: l.left,
      tip: `${when(l.at)}${v.endedAt && l.at > v.endedAt ? `, ${span(l.at - v.endedAt)} after the stream` : ''}: ${num(l.left)} of ${num(l.of)} still on Twitch`,
      onclick: open(l.at),
    })),
  };
  const saved = {
    cls: 'save',
    name: 'Saved',
    step: true,
    dots: true,
    points: saves.map((s) => {
      sum = Math.min(of, sum + s.added);
      return { x: s.t, y: sum, tip: `${when(s.t)}: ${plural(s.added, 'part')} saved` };
    }),
  };
  return el(
    'div',
    { id: 'leftOver' },
    el('h2', null, 'Still on Twitch, check by check'),
    legend([['check', 'Still on Twitch'], ...(saves.length ? [['save', 'Saved here']] : [])]),
    lineChart(
      [left, saved].filter((s) => s.points.length),
      {
        x: timeAxis(from, Math.max(to, from + 6e4)),
        y: { most: of },
        marks:
          v.endedAt && v.endedAt >= from
            ? [{ from: v.endedAt, to: v.endedAt, kind: 'start', tip: `The stream ended ${when(v.endedAt)}` }]
            : [],
        label: 'Parts still on Twitch at each check',
      },
    ),
  );
}

/**
 * Playlists. An unchanged one isn't kept twice: one entry per text, at its
 * first date.
 */
export function playlists(app, traces) {
  const { d } = app,
    box = el('div', { id: 'playlistDiff' }),
    all = traces
      .filter(
        (l) => l.stage === 'answer' && l.data && l.data.kind === 'quality playlist' && (l.data.answer || l.data.text),
      )
      .sort((a, b) => a.t - b.t);
  const kept = [...new Map(all.map((l) => [l.data.answer || l.data.text, l]).reverse()).values()].sort(
    (a, b) => a.t - b.t,
  );
  if (!kept.length) return null;
  const name = (l) => `${when(l.t)}, ${qualityName(l.q) || 'playlist'}`,
    texts = new Map(),
    out = el('div');
  const a = select(
      { 'aria-label': 'Playlist' },
      kept.map((l, i) => [String(i), name(l)]),
      String(kept.length - 1),
    ),
    b = select({ 'aria-label': 'Compared with' }, []);
  const text = async (l) => {
    if (typeof l.data.text === 'string') return l.data.text;
    const k = l.data.answer;
    if (!texts.has(k)) texts.set(k, (await d.answerTexts([k]))[k]);
    return texts.get(k);
  };
  const others = () => {
    const x = kept[Number(a.value)],
      was = b.value;
    b.replaceChildren(
      el('option', { value: '' }, 'What the player was given'),
      ...kept
        .map((l, i) => [l, i])
        .filter(([l]) => l !== x && l.q === x.q)
        .map(([l, i]) => el('option', { value: String(i) }, name(l))),
    );
    b.value = [...b.options].some((o) => o.value === was) ? was : '';
  };
  const list = (label, nums) => [label, nums.length ? `${num(nums.length)}: ${rangesOf(nums)}` : 'none'];
  const draw = async () => {
    const x = kept[Number(a.value)],
      y = b.value === '' ? null : kept[Number(b.value)];
    fill(out, muted('Reading…'));
    try {
      const [p, q] = await Promise.all([text(x), y ? text(y) : null]);
      if (p === undefined || (y && q === undefined)) {
        fill(out, muted('Its text is no longer kept (the newest 300 are).'));
        return;
      }
      if (!y) {
        const rows = sideBySide(p, rewritten(p, x.data.url)),
          changed = rows.filter((r) => !r.skipped && !r.same).length;
        fill(
          out,
          muted(
            changed
              ? `${plural(changed, 'line')} changed: each muted file is asked for by its original name. Worked out again from Twitch's answer.`
              : 'Nothing is muted in it: the player gets it as it is.',
          ),
          changed
            ? el(
                'div',
                { class: 'diff', tabindex: '0' },
                el('div', null, el('span'), el('b', null, 'From Twitch'), el('b', null, 'To the player')),
                rows
                  .slice(0, 1500)
                  .map((r) =>
                    r.skipped
                      ? el(
                          'div',
                          { class: 'skip' },
                          el('span'),
                          el('span', null, `${plural(r.skipped, 'line')} the same`),
                        )
                      : el(
                          'div',
                          { class: r.same ? null : 'changed' },
                          el('span', { class: 'n' }, r.n),
                          el('span', { class: 'a', title: r.a }, r.a),
                          el('span', { class: 'b', title: r.b }, r.b),
                        ),
                  ),
              )
            : '',
        );
        return;
      }
      const [old, young] = x.t < y.t ? [p, q] : [q, p],
        c = comparePlaylists(old, young);
      fill(
        out,
        table(
          [
            [`From ${when(Math.min(x.t, y.t))} to ${when(Math.max(x.t, y.t))}`, (r) => r[0]],
            ['', (r) => r[1]],
          ],
          [
            ['Muted parts', `${num(c.muted[0])}, then ${num(c.muted[1])}`],
            list('Became muted', c.newlyMuted),
            list('No longer muted', c.unmuted),
            ['Parts in all', `${num(c.parts[0])}, then ${num(c.parts[1])}`],
            list('New parts', c.added),
            list('Parts gone', c.gone),
            ['Length', `${span(c.seconds[0] * 1000)}, then ${span(c.seconds[1] * 1000)}`],
            ['Finished', `${c.ended[0] ? 'yes' : 'no'}, then ${c.ended[1] ? 'yes' : 'no'}`],
            ...c.tags.map((t) => [t.tag, `${t.from ?? 'not there'}, then ${t.to ?? 'not there'}`]),
          ],
        ),
      );
    } catch (e) {
      fill(out, muted(`It can't be read: ${e.message}`));
    }
  };
  a.addEventListener('change', () => {
    others();
    draw();
  });
  b.addEventListener('change', draw);
  others();
  box.append(
    el(
      'details',
      {
        class: 'fold',
        ontoggle: (e) => {
          if (e.target.open && !out.firstChild) draw();
        },
      },
      el('summary', null, `Playlists compared (${plural(kept.length, 'version')} kept)`),
      el('div', { class: 'filters' }, a, 'with', b),
      out,
    ),
  );
  return box;
}

/** The player's buffer, with what happened to it. */
export function bufferChart(app, lines, traces) {
  const looks = bufferLooks(lines);
  if (!looks.length) return null;
  const sits = sittings(traces),
    from = looks[0].t,
    groups = [];
  for (const x of looks) {
    const g = groups[groups.length - 1];
    if (!g || x.t - g[g.length - 1].t > 5 * 6e4) groups.push([x]);
    else g.push(x);
  }
  const g = groups[groups.length - 1],
    to = g[g.length - 1].t,
    events = sits.flatMap((s) => s.events).filter((e) => e.t >= g[0].t && e.t <= to),
    parts = sits
      .flatMap((s) => s.parts)
      .filter((p) => (p.kind === 'saved' || p.kind === 'other') && p.t >= g[0].t && p.t <= to);
  const aheadAt = (t) => g.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).ahead;
  const dot = (cls, t, tip, l) => ({ x: t, y: aheadAt(t), cls, tip, mark: true, onclick: l });
  const show = (t) => () =>
    app.go('trace', { vod: traces[0] && traces[0].vod, stages: ['play'], since: t - 15000, until: t + 5000 });
  const line = {
    cls: 'check',
    name: 'ahead',
    dots: false,
    points: g.map((x) => ({
      x: x.t,
      y: x.ahead,
      tip: `${when(x.t)}: ${x.ahead} s ready ahead${x.still ? ', not moving' : ''}`,
    })),
  };
  const marks = {
    cls: 'line0',
    name: '',
    dots: true,
    points: [
      ...events
        .filter((e) => ['wait', 'jump', 'error'].includes(e.kind))
        .map((e) =>
          dot(
            e.kind === 'jump' ? 'other' : 'badbar',
            e.t,
            `${when(e.t)}: ${e.kind === 'wait' ? `stood still for ${span(e.ms)}` : e.kind === 'jump' ? `jumped to ${span((e.to || 0) * 1000)}` : `error: ${e.message}`}`,
            show(e.t),
          ),
        ),
      ...parts.map((p) =>
        dot('save', p.t, `${when(p.t)}: part ${p.num} with sound put in, after ${span(p.ms)}`, show(p.t)),
      ),
    ].sort((a, b) => a.x - b.x),
  };
  return el(
    'div',
    { id: 'buffer' },
    el('h2', null, 'Seconds ready ahead of the player'),
    legend([
      ['check', 'Ready ahead'],
      ['save', 'A part with sound put in'],
      ['other', 'Jump'],
      ['badbar', 'Stood still, or an error'],
    ]),
    lineChart([line], {
      x: timeAxis(g[0].t, Math.max(to, g[0].t + 6e4)),
      y: { most: Math.max(10, ...g.map((x) => x.ahead)), fmt: (n) => `${n} s` },
      marks: [],
      label: 'Player buffer',
      extra: marks,
    }),
    groups.length > 1 ? muted(`The last of ${num(groups.length)} times it was watched, since ${when(from)}.`) : '',
  );
}

// A job at work in a tab: what each part waits for.
const JOB = {
  saved: ['saved', 'Saved'],
  restorable: ['restorable', 'To save'],
  unchecked: ['skipped', 'Not checked yet'],
  deleted: ['gone', 'Deleted'],
  skipped: ['skipped', 'Skipped'],
  unknown: ['failed', 'No answer'],
};
/** A job's state in the page, for a VOD. */
export function jobInspector(app, key) {
  const box = el('div', { id: 'job' });
  let timer = null,
    open = false,
    seen = false;
  /** - no tab: nothing is at work */
  const read = async () => {
    clearTimeout(timer);
    const job = app.live && app.live.tabs.flatMap((t) => t.jobs).find((j) => j.vod === key);
    if (job || open) {
      try {
        const { job: j } = await devAsk({ act: 'job', vod: key }, { open: false, quiet: true });
        if (j) {
          draw(j);
          seen = true;
        } else if (seen) fill(box, el('h2', null, 'At work'), muted('No tab works on this VOD any more.'));
      } catch (e) {}
    }
    if (box.isConnected) timer = setTimeout(() => (document.hidden ? (timer = setTimeout(read, 2000)) : read()), 2000);
  };
  const draw = (j) => {
    const by = new Map();
    for (const p of j.parts) {
      if (!by.has(p.state)) by.set(p.state, 0);
      by.set(p.state, by.get(p.state) + 1);
    }
    const waits = j.parts.filter((p) => p.waits && p.state !== 'deleted'),
      was = box.querySelector('.jobparts') ? box.querySelector('.jobparts').scrollTop : 0;
    fill(
      box,
      el(
        'div',
        { class: 'detail-head' },
        el('h2', null, 'At work'),
        badge(
          j.paused ? 'Paused' : !j.finished ? 'Checking' : j.saving ? 'Saving' : j.compressing ? 'Compressing' : 'Idle',
          j.paused ? 'warn' : j.finished && !j.saving && !j.compressing ? '' : 'good',
        ),
        el('span', { class: 'muted' }, `${qualityName(j.q)}, in the ${j.where}${j.auto ? ', for auto-save' : ''}`),
      ),
      el(
        'p',
        null,
        [...by].map(([k, n]) => `${JOB[k][1]}: ${num(n)}`).join(' · '),
        ` · checks ${j.checks.running} of ${j.checks.limit}, ${j.checks.waiting} waiting · downloads ${j.saves.running} of ${j.saves.limit}, ${j.saves.waiting} waiting · ${Math.round(j.held / 1e6)} of 45 MB held`,
      ),
      waits.length
        ? el(
            'details',
            {
              class: 'fold',
              open: open ? '' : null,
              ontoggle: (e) => {
                open = e.target.open;
              },
            },
            el('summary', null, `What ${plural(waits.length, 'part')} wait${waits.length === 1 ? 's' : ''} for`),
            el(
              'div',
              { class: 'jobparts' },
              table(
                [
                  ['Part', (p) => p.num, 'num'],
                  ['State', (p) => JOB[p.state][1]],
                  ['Place in line', (p) => (p.place ? num(p.place) : ''), 'num'],
                  ['Waits for', (p) => p.waits],
                ],
                waits.slice(0, 400),
              ),
            ),
          )
        : '',
    );
    const list = box.querySelector('.jobparts');
    if (list) list.scrollTop = was;
  };
  setTimeout(read, 0);
  return box;
}
