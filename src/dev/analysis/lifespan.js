/**
 * Dev version. Pure: how long muted sound stays on Twitch, from every VOD
 * ever looked at (archive.js archiveOf), and what that says about those that
 * still have some.
 */
const H = 36e5;

/** A VOD's looks after its stream ended: hours since, share still there. */
const looksAfterEnd = (r) =>
  r.endedAt
    ? r.looks
        .filter((l) => l.at > r.endedAt && l.of > 0)
        .map((l) => ({ h: (l.at - r.endedAt) / H, share: Math.min(1, l.left / l.of) }))
    : [];

/**
 * One curve: [{ h, share, vods }], the share of muted sound still there, at
 * each time a look was made. A VOD counts until its last look, whatever that
 * one found (Kaplan-Meier, with each VOD's share as its weight): else those
 * found empty would stay in the mean for ever, and those still whole leave it.
 * `vods`: how many are followed that long.
 */
export function survivalCurve(records) {
  const all = records
    .map(looksAfterEnd)
    .filter((l) => l.length)
    .map((l) => {
      let was = 1;
      return {
        last: l[l.length - 1].h,
        steps: l.map((x) => {
          const before = was;
          was = Math.min(was, x.share);
          return { h: x.h, before, after: was };
        }),
      };
    });
  const times = [...new Set(all.flatMap((v) => v.steps.map((x) => x.h)))].sort((a, b) => a - b),
    out = [];
  let share = 1;
  for (const h of times) {
    let left = 0,
      lost = 0,
      vods = 0;
    for (const v of all) {
      if (v.last < h) continue;
      vods++;
      const at = v.steps.filter((x) => x.h === h),
        next = v.steps.find((x) => x.h >= h);
      left += next.before;
      if (at.length) lost += at[0].before - at[at.length - 1].after;
    }
    if (left > 0) share *= Math.max(0, 1 - lost / left);
    out.push({ h, share, vods });
  }
  return out;
}

/**
 * When half of a VOD's muted sound was gone, as far as the looks tell:
 * { from, to } hours: still there at `from`, gone by `to` (Infinity: still
 * there at the last look).
 */
export function goneBetween(r) {
  const looks = looksAfterEnd(r);
  if (!looks.length) return null;
  const i = looks.findIndex((l) => l.share < 0.5);
  if (i < 0) return { from: looks[looks.length - 1].h, to: Infinity };
  return { from: i ? looks[i - 1].h : 0, to: looks[i].h };
}

/**
 * The usual lifetime from a list of records, those at least `age` hours old
 * only counting if their sound lasted that long: { hours, seen, vods, gone },
 * or null when fewer than MIN_VODS say anything. hours: when half of them had
 * lost it. A VOD last seen with its sound counts until that look, no further
 * (Kaplan-Meier): one look an hour after the end doesn't say that it stays.
 * hours Infinity: half never lost it, as far as `seen` hours after the end.
 */
const MIN_VODS = 3;
/** How long muted parts usually stay, for VODs older than `age`. */
export function usualLife(records, age = 0) {
  const spans = records
    .map(goneBetween)
    .filter((g) => g && (g.to === Infinity ? g.from > age : g.to > age))
    .map((g) =>
      g.to === Infinity ? { h: g.from, gone: false } : { h: Math.max(age, (g.from + g.to) / 2), gone: true },
    );
  if (spans.length < MIN_VODS) return null;
  spans.sort((a, b) => a.h - b.h || b.gone - a.gone);
  let left = 1,
    hours = Infinity;
  spans.forEach((x, i) => {
    if (x.gone && hours === Infinity) {
      left *= 1 - 1 / (spans.length - i);
      if (left <= 0.5 + 1e-9) hours = x.h;
    }
  });
  return {
    hours,
    seen: spans[spans.length - MIN_VODS].h,
    vods: spans.length,
    gone: spans.filter((x) => x.gone).length,
  };
}

/**
 * For a VOD whose sound was still there at the last look: when it will
 * probably be gone. { at (null: not within `seen`), hours, seen, vods, from
 * ('channel' or 'all') } or null.
 */
export function deadlineOf(record, records, now) {
  const last = record.looks[record.looks.length - 1];
  if (!record.endedAt || !last || !last.left) return null;
  const age = Math.max(0, (now - record.endedAt) / H);
  const others = records.filter((r) => r.vodId !== record.vodId);
  const own = others.filter((r) => r.channel && r.channel.toLowerCase() === String(record.channel).toLowerCase());
  for (const [from, list] of [
    ['channel', own],
    ['all', others],
  ]) {
    const u = usualLife(list, age);
    if (u)
      return {
        at: u.hours === Infinity ? null : record.endedAt + u.hours * H,
        hours: u.hours,
        seen: u.seen,
        vods: u.vods,
        from,
      };
  }
  return null;
}

/**
 * How late each VOD was first checked, against how much was gone by then:
 * [{ r, hours, gone (0-1), parts }].
 */
export const noticedVsLost = (records) =>
  records
    .filter((r) => r.endedAt && r.looks.length && r.looks[0].at > r.endedAt)
    .map((r) => ({
      r,
      hours: (r.looks[0].at - r.endedAt) / H,
      gone: 1 - Math.min(1, r.looks[0].left / r.looks[0].of),
      parts: r.looks[0].of,
    }));

/**
 * A channel's habits: { starts: 24 counts, ends: 24 counts, days: 7 counts
 * (Monday first), muteMs: [ms from the end to the muting] }.
 */
export function habits(records) {
  const out = {
    starts: new Array(24).fill(0),
    ends: new Array(24).fill(0),
    days: new Array(7).fill(0),
    muteMs: [],
    lengths: [],
  };
  for (const r of records) {
    if (r.streamedAt) {
      const x = new Date(r.streamedAt);
      out.starts[x.getHours()]++;
      out.days[(x.getDay() + 6) % 7]++;
    }
    if (r.endedAt) out.ends[new Date(r.endedAt).getHours()]++;
    if (r.endedAt && r.mutedAt >= r.endedAt) out.muteMs.push(r.mutedAt - r.endedAt);
    if (r.endedAt > r.streamedAt && r.streamedAt) out.lengths.push(r.endedAt - r.streamedAt);
  }
  out.muteMs.sort((a, b) => a - b);
  return out;
}

/**
 * Parts saved, lost and gone before the first look, per local day of the
 * VOD's end: [{ day (its midnight), saved, lost, gone }], without holes.
 */
export function perDay(records, from = 0) {
  const by = new Map(),
    midnight = (t) => {
      const x = new Date(t);
      x.setHours(0, 0, 0, 0);
      return x.getTime();
    };
  for (const r of records) {
    const t = r.endedAt || r.savedAt || r.last;
    if (!t || t < from || !(r.saved || r.lost || r.goneFirst)) continue;
    const k = midnight(t),
      x = by.get(k) || { day: k, saved: 0, lost: 0, gone: 0 };
    x.saved += r.saved;
    x.lost += r.lost;
    x.gone += r.goneFirst;
    by.set(k, x);
  }
  const days = [...by.keys()].sort((a, b) => a - b),
    out = [];
  if (!days.length) return out;
  for (let k = days[0]; k <= days[days.length - 1];) {
    out.push(by.get(k) || { day: k, saved: 0, lost: 0, gone: 0 });
    const x = new Date(k);
    x.setDate(x.getDate() + 1);
    k = x.getTime();
  }
  return out;
}

/**
 * Used storage.
 * { perDay (bytes), fullAt, limit, what ('limit' of the settings, 'browser'),
 * next (VODs the limit would delete first) }. `samples`: archive.js addSample.
 * - Growth: the last two weeks' samples, or what was saved per day since the
 *   oldest save when there are no samples yet.
 */
export function forecast(samples, vods, settings, now) {
  const used = vods.reduce((n, v) => n + (v.bytes || 0), 0),
    last = samples[samples.length - 1];
  const own = Number(settings && settings.maxStorageMB) > 0 ? settings.maxStorageMB * 1e6 : 0;
  const browser = (last && last.q && (last.q.quota || last.q)) || 0;
  const limit = own || Number(browser) || 0;
  const out = {
    used,
    limit,
    what: own ? 'limit' : 'browser',
    perDay: null,
    fullAt: null,
    next: vods
      .filter((v) => !v.pinned && v.segments > 0)
      .sort((a, b) => a.savedAt - b.savedAt)
      .slice(0, 8),
    keepDays: Number(settings && settings.keepDays) || 0,
  };
  const recent = samples.filter((s) => now - s.at < 14 * 864e5),
    days = recent.length > 1 ? (recent[recent.length - 1].at - recent[0].at) / 864e5 : 0;
  if (days >= 1) {
    out.perDay = (recent[recent.length - 1].b - recent[0].b) / days;
    out.from = `${recent.length} samples over ${days.toFixed(1)} days`;
  } else {
    const first = Math.min(...vods.filter((v) => v.savedAt && v.bytes).map((v) => v.savedAt)),
      d = (now - first) / 864e5;
    if (d >= 0.5 && d < Infinity) {
      out.perDay = used / d;
      out.from = 'what is saved now, over the days it took';
    }
  }
  if (limit && out.perDay > 0 && limit > used) out.fullAt = now + ((limit - used) / out.perDay) * 864e5;
  return out;
}
/**
 * Used space at the end of each save, from the saves still there: what is
 * known before the first sample.
 */
export function growthFromSaves(vods) {
  let b = 0;
  return vods
    .filter((v) => v.savedAt && v.bytes)
    .sort((a, z) => a.savedAt - z.savedAt)
    .map((v) => ({ at: v.savedAt, b: (b += v.bytes) }));
}
