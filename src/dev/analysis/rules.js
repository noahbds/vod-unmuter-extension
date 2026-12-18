// Dev version. Pure: problem rules written on the Dev page, tried on the log
// before they are kept. A rule is data, not code (an extension may not run
// code made from text): which lines, and how many of them are a problem.
import { matcher } from './signals.js';

// { id, title, level (1-3), filter (signals.js matcher), atLeast, per
//   ('log' | 'vod' | 'part' | 'run'), within (minutes, 0: the whole log) }

export const PER = { log: 'in the whole log', vod: 'for one VOD', part: 'for one part', run: 'in one run' };
const keyOf = {
  log: () => '',
  vod: (l) => l.vod || '',
  part: (l) => `${l.vod || ''} ${l.seg ?? ''}`,
  run: (l) => l.run || '',
};

/** What is wrong with a rule, or ''. */
export function ruleError(r) {
  const f = (r && r.filter) || {};
  if (!String((r && r.title) || '').trim()) return 'It needs a name.';
  if (
    !Object.values(f).some((v) =>
      Array.isArray(v) ? v.length : v !== undefined && v !== null && v !== '' && v !== false && v !== 0,
    )
  )
    return 'Choose at least one thing its lines have in common, else every line matches.';
  if (!(r.atLeast >= 1)) return 'The number of lines must be 1 or more.';
  return '';
}

/** Where it finds a problem: [{ level, at, vod, count, text, filter }]. */
export function runRule(r, lines) {
  const match = matcher(r.filter),
    by = new Map(),
    key = keyOf[r.per] || keyOf.log,
    within = (Number(r.within) || 0) * 6e4;
  for (const l of lines) {
    if (!match(l) || (r.per !== 'log' && !key(l).trim())) continue;
    const k = key(l);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(l);
  }
  const out = [];
  for (const list of by.values()) {
    list.sort((a, b) => a.t - b.t);
    let best = list.length,
      at = list[list.length - 1].t,
      from = null;
    if (within) {
      best = 0;
      for (let a = 0, b = 0; b < list.length; b++) {
        while (list[b].t - list[a].t > within) a++;
        if (b - a + 1 > best) {
          best = b - a + 1;
          at = list[b].t;
          from = list[a].t;
        }
      }
    }
    if (best < (r.atLeast || 1)) continue;
    const l = list[list.length - 1];
    out.push({
      rule: r.id,
      title: r.title,
      about: 'Your own rule.',
      level: r.level || 1,
      at,
      vod: r.per === 'vod' || r.per === 'part' ? l.vod : undefined,
      count: best,
      text: `${best.toLocaleString('en')} ${best === 1 ? 'line' : 'lines'}${r.per === 'part' ? `, part ${l.seg}` : r.per === 'run' ? `, run ${l.run}` : ''}${within ? ` within ${r.within} min` : ''}: ${String(l.text).slice(0, 160)}`,
      filter: Object.assign(
        {},
        r.filter,
        r.per === 'vod' || r.per === 'part' ? { vod: l.vod } : null,
        r.per === 'part' ? { seg: l.seg } : null,
        r.per === 'run' ? { run: l.run } : null,
        from ? { since: from, until: at } : null,
      ),
    });
  }
  return out.sort((a, b) => b.count - a.count);
}
