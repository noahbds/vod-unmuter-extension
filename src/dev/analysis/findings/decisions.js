/**
 * Dev version. Pure: what auto-save decided about one VOD, run after run.
 * Auto-save's decisions about one VOD.
 * Each look at the channels leaves one trace about every recent VOD ("VOD
 * selection: 0 to save of 203"). On a VOD's page: what was decided about that
 * VOD, the same decision several times in a row as one line.
 */
export const isSelection = (l) => l.stage === 'auto-save' && /^VOD selection: /.test(l.text);
/**
 * - Stored apart for the last runs, a moment after the trace.
 * - Too long for a trace: the start of its JSON.
 */
function decisionIn(l, selections, vodId) {
  const near = selections
    .filter((s) => Math.abs(s.at - l.t) < 5000)
    .sort((a, b) => Math.abs(a.at - l.t) - Math.abs(b.at - l.t))[0];
  const own = near && near.decisions.find((x) => String(x.vodId) === vodId);
  if (own) return Object.assign({ run: near.run }, own);
  const d = l.data || {};
  if (d.decisions) {
    const x = d.decisions.find((y) => String(y.vodId) === vodId);
    return x && { why: x.decision, muted: x.mutedSecondsApi, live: x.live, endedAt: x.endedAt };
  }
  const from = d.truncated ? d.json.indexOf(`"vodId":"${vodId}"`) : -1;
  if (from < 0) return null;
  const m = /"decision":("(?:[^"\\]|\\.)*")/.exec(d.json.slice(from + 1).split('"vodId":')[0]);
  return m && { why: JSON.parse(m[1]) };
}
/** (Not the hour or "2.1 h ago": they change each time.) */
const sameWhy = (why) => why.replace(/[\d.]+ h ago/g, '').replace(/checked again at .*/, '');
/** Why auto-save took or left a VOD, run by run, as lines. */
export function decisionLines(d, vodId) {
  const out = [];
  if (!vodId) return out;
  for (const l of d.bg.filter(isSelection).sort((a, b) => a.t - b.t)) {
    const x = decisionIn(l, d.selections || [], String(vodId));
    if (!x) continue;
    const look = Object.assign({ at: new Date(l.t).toISOString() }, x),
      last = out[out.length - 1];
    if (last && last.key === sameWhy(x.why)) {
      last.looks.push(look);
      last.l = l;
    } else out.push({ key: sameWhy(x.why), first: l.t, looks: [look], l });
  }
  return out.map(({ first, looks, l }) => {
    const { why } = looks[looks.length - 1],
      n = looks.length;
    const what = /^to save/.test(why)
      ? 'chosen: '
      : /^(done|no new|nothing muted)/.test(why)
        ? 'nothing to do: '
        : 'not now: ';
    return Object.assign({}, l, {
      text: `${what}${why}`,
      since: n > 1 ? first : undefined,
      times: n,
      data: { decision: why, times: n, looks: looks.slice().reverse() },
    });
  });
}
