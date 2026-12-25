// Menu, Saved tab, dev version only (dev-debugging): why a VOD's parts weren't
// saved, from its check history (store-worker/saved-db.js noteVodCheck).

/** A duration in minutes or hours, for the dev lines. */
const span = (ms) =>
  ms < 36e5 ? `${Math.max(0, Math.round(ms / 6e4))} min` : `${(ms / 36e5).toFixed(ms < 36e6 ? 1 : 0)} h`;
/**
 * The line under a VOD: { text, detail (every check, when hovered) }, or null.
 * Parts were deleted before any check could save them, or lost between two
 * checks (saving too late, e.g. the computer asleep).
 */
export function devLines(v) {
  const checks = v.dev && v.dev.checks;
  if (!checks || !checks.length) return null;
  const first = checks[0];
  const when =
    first.live || !first.endedAt || first.at < first.endedAt
      ? 'while live'
      : `${span(first.at - first.endedAt)} after the stream`;
  const firstDeleted = checks.reduce((n, c) => n + c.firstDeleted, 0);
  const late = checks.filter((c) => c.lost > 0);
  const lost = late.reduce((n, c) => n + c.lost, 0);
  const text =
    `dev · ${checks.length} check(s), first recorded ${when} · ${firstDeleted} already deleted when first seen · ` +
    (lost
      ? `${lost} lost between checks (after a gap of ${late.map((c) => span(c.gap)).join(', ')})`
      : 'none lost between checks');
  const time = (t) =>
    new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const detail = checks
    .map(
      (c) =>
        `${time(c.at)} (${c.auto ? 'auto-save' : 'player'}${c.gap ? `, ${span(c.gap)} after the previous` : ''}): ` +
        `${c.restorable}/${c.muted} restorable, ${c.firstDeleted} deleted when first seen, ${c.lost} lost`,
    )
    .join('\n');
  return { text, detail };
}
