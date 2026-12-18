// Dev version. Pure: is saved sound right? Works on decoded samples.

/** The loudness (RMS) of samples a to b. */
export const rms = (x, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
};

/**
 * Is there a short hole around sample `i`: 4 ms of near silence between two
 * loud sides? A natural pause is longer, so its sides are quiet too. Quiet
 * there: can't tell (false).
 */
export function holeAt(x, i, rate) {
  const w = Math.round(rate * 0.004),
    reach = Math.round(rate * 0.02),
    side = Math.round(rate * 0.12);
  if (i - reach - side < 0 || i + reach + side > x.length) return false;
  const before = rms(x, i - reach - side, i - reach),
    after = rms(x, i + reach, i + reach + side);
  const ref = Math.min(before, after);
  if (ref < 0.004) return false;
  let low = Infinity;
  for (let p = i - reach; p + w <= i + reach; p += w >> 1) low = Math.min(low, rms(x, p, p + w));
  const near = Math.round(rate * 0.02);
  return (
    low < 0.06 * ref &&
    rms(x, i - reach - near, i - reach) > 0.35 * ref &&
    rms(x, i + reach, i + reach + near) > 0.35 * ref
  );
}

/** A wave drawn from `n` columns: the highest sample of each, 0 to 1. */
export function peaks(x, n = 600) {
  const out = [];
  for (let c = 0; c < n; c++) {
    let m = 0;
    for (let i = Math.floor((c * x.length) / n), e = Math.floor(((c + 1) * x.length) / n); i < e; i++)
      m = Math.max(m, Math.abs(x[i]));
    out.push(Math.round(m * 1000) / 1000);
  }
  return out;
}

/**
 * How alike two recordings are: the shift that fits best (samples), then the
 * correlation (1: the same sound) and the level difference (dB) at it.
 * - Around the loudest second, where there is something to compare.
 */
export function compareSound(a, b, maxLag = 4096) {
  const n = Math.min(a.length, b.length);
  const score = (lag, from, to, step) => {
    let c = 0,
      p = 0,
      q = 0;
    for (let i = from; i < to; i += step) {
      const x = a[i],
        y = b[i + lag] || 0;
      c += x * y;
      p += x * x;
      q += y * y;
    }
    return { r: c / Math.sqrt(p * q || 1), p, q };
  };
  let mid = maxLag,
    loud = -1;
  const sec = Math.min(48000, n - 2 * maxLag);
  if (sec <= 0) return null;
  for (let i = maxLag; i + sec + maxLag <= n; i += sec >> 1) {
    const v = rms(a, i, i + sec);
    if (v > loud) {
      loud = v;
      mid = i;
    }
  }
  let best = { r: -2 },
    lagAt = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const s = score(lag, mid, mid + sec, 7);
    if (s.r > best.r) {
      best = s;
      lagAt = lag;
    }
  }
  const all = score(lagAt, maxLag, n - maxLag, 1);
  return {
    shift: lagAt,
    correlation: Math.round(all.r * 10000) / 10000,
    levelDb: Math.round(100 * 10 * Math.log10((all.p || 1e-12) / (all.q || 1e-12))) / 100,
    quiet: loud < 0.001,
  };
}

/**
 * 16-bit samples of all channels, interleaved, as base64 (messages between
 * the page and the extension can only carry text in Chrome).
 */
export function toPcm16(chans, from = 0, to = chans[0].length) {
  const n = to - from,
    c = chans.length;
  const out = new Int16Array(n * c);
  for (let k = 0; k < c; k++)
    for (let i = 0; i < n; i++)
      out[i * c + k] = Math.max(-32768, Math.min(32767, Math.round(chans[k][from + i] * 32767)));
  const bytes = new Uint8Array(out.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
