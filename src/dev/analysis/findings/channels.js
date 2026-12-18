// Dev version. Pure: the auto-save channels, most at risk first, and how
// long Twitch keeps each one's originals.
import { vodList } from './vods.js';

// Channels.
export const KEEPS = { none: 'Never seen there', short: 'Goes fast', long: 'Stays for days', '': 'Not known yet' };
/** Src/background/channel-vods.js LATE_AFTER_HOURS */
const LATE_HOURS = 36;
/** How long a channel's VODs keep their muted parts, from its looks. */
export function keepsOf(looks) {
  const late = looks.filter((x) => x[0] > LATE_HOURS).pop();
  if (late && late[1]) return 'long';
  if (!looks.some((x) => !x[1])) return '';
  return looks.some((x) => x[1]) ? 'short' : 'none';
}
/** One row per channel with a VOD or a remembered look, most at risk first. */
export function channels(d) {
  const by = new Map();
  const at = (login) => {
    const k = String(login).toLowerCase();
    if (!by.has(k))
      by.set(k, {
        login: k,
        name: k,
        looks: [],
        vods: 0,
        muted: 0,
        saved: 0,
        lost: 0,
        goneFirst: 0,
        gone: 0,
        bytes: 0,
        last: 0,
      });
    return by.get(k);
  };
  const known = (d.autoState && d.autoState.channels) || {};
  for (const [login, c] of Object.entries(known))
    if (c.lasting && c.lasting.length) {
      const x = at(login);
      x.looks = c.lasting.map(([h, there]) => ({ hours: h, there: !!there }));
    }
  for (const v of vodList(d)) {
    if (!v.channel || !(v.key || v.rec)) continue;
    const c = at(v.channel);
    c.vods++;
    c.muted += v.muted;
    c.saved += v.savedParts;
    c.lost += v.lost;
    c.goneFirst += v.goneFirst;
    if (v.result === 'gone') c.gone++;
    c.bytes += v.stat ? v.stat.bytes : 0;
    c.last = Math.max(c.last, v.last);
    for (const x of v.checks)
      if (x.endedAt && x.at > x.endedAt && x.muted)
        (c.checks || (c.checks = [])).push({
          hours: Math.round((x.at - x.endedAt) / 36e4) / 10,
          left: x.restorable,
          of: x.muted,
        });
    for (const x of v.checks.length || !v.stat ? [] : v.stat.checks)
      if (v.endedAt && x.t > v.endedAt && x.muted)
        (c.checks || (c.checks = [])).push({
          hours: Math.round((x.t - v.endedAt) / 36e4) / 10,
          left: x.restorable,
          of: x.muted,
        });
  }
  const RISK = { none: 3, short: 2, '': 1, long: 0 };
  return [...by.values()]
    .map((c) => {
      c.checks = (c.checks || []).sort((a, b) => a.hours - b.hours);
      c.keeps = keepsOf(
        c.looks.length ? c.looks.map((l) => [l.hours, l.there]) : c.checks.map((x) => [x.hours, x.left > 0]),
      );
      c.name = (known[c.login] && known[c.login].name) || c.name;
      c.risk = RISK[c.keeps] * 1000 + (c.lost > 0 ? 500 : 0) + Math.min(400, c.lost + c.gone * 10);
      return c;
    })
    .sort((a, b) => b.risk - a.risk || b.last - a.last);
}
