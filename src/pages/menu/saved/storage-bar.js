// Menu, Saved tab: how much is stored, and what is deleted next.
import { h as el } from '../../../common/dom.js';
import { timeAgo } from '../../../common/format.js';
import { size, storageUse } from './saved-model.js';

/** The browser's own limit is worth a word this close to it. */
const QUOTA_NEAR = 200e6;

/** A colour's name, under the bar. */
const key = (cls, text) => el('small', { class: 'key' }, el('i', { class: cls }), text);

/**
 * The bar's elements: one line, and more only when storage is nearly full.
 * `list`: { vods, quota, cached, at }; `limit`: bytes, 0 for none.
 */
export function storageBar({ vods, quota, cached, at }, limit) {
  const use = storageUse(vods, limit);
  const full = use.next.length > 0;
  const quotaBytes = Number(quota) || 0;
  return [
    el(
      'div',
      { class: 'line' },
      el('span', null, el('b', null, size(use.total)), limit ? ` of ${size(limit)}` : ' · no limit'),
      limit
        ? el(
            'div',
            { class: 'meter', role: 'img', 'aria-label': `${Math.round(use.percent)}% of the storage limit used` },
            el('div', { class: 'pinned-fill', style: `width:${full ? use.pinnedPercent : use.percent}%` }),
            full
              ? el('div', { class: 'evictable-fill', style: `width:${Math.max(0, use.percent - use.pinnedPercent)}%` })
              : null,
          )
        : null,
      cached && at ? el('small', null, `Updated ${timeAgo(at)}`) : null,
    ),
    full && use.pinned
      ? el(
          'div',
          { class: 'keys' },
          key('pinned-fill', `Pinned ${size(use.pinned)}`),
          key('evictable-fill', `Other ${size(use.total - use.pinned)}`),
        )
      : null,
    full
      ? el(
          'small',
          { class: 'warn' },
          `Nearly full. Deleted first to make room: ${use.next.map((v) => `“${v.title || v.channel || 'a VOD'}”`).join(', ')}. Pin what you want to keep.`,
        )
      : null,
    quotaBytes > 0 && (!limit || quotaBytes < limit) && quotaBytes - use.total < QUOTA_NEAR
      ? el('small', { class: 'warn' }, `The browser allows ${size(quotaBytes)} here.`)
      : null,
  ].filter(Boolean);
}
