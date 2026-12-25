// Menu, Auto-save tab: "Recent activity" (background/activity.js).
import { h as el } from '../../../common/dom.js';
import { mb, timeAgo } from '../../../common/format.js';

/** How many entries are shown. */
const SHOWN = 30;

/** What an entry says: { text, tone }. Sound Twitch already deleted is no error: nothing can be done. */
function entryText(x) {
  if (x.error) return { text: `Not saved: ${x.error}`, tone: /subscriber-only/i.test(x.error) ? '' : 'bad' };
  const gone = x.muted - x.restorable;
  const text = [
    x.saved ? `${x.saved} part${x.saved === 1 ? '' : 's'} saved, ${mb(x.bytes)}` : 'Nothing saved',
    gone > 0 && `${gone} already deleted by Twitch`,
    x.limitReached && 'stopped: storage full',
  ]
    .filter(Boolean)
    .join(' · ');
  return { text, tone: x.limitReached ? 'bad' : x.saved ? 'ok' : '' };
}

/** The list's rows for keyedList, the latest first. */
export const activityItems = (history) =>
  history
    .slice(-SHOWN)
    .reverse()
    .map((x) =>
      Object.assign(
        { key: `${x.vodId}|${x.at}`, vodId: x.vodId, who: x.channel, title: x.title, when: timeAgo(x.at) },
        entryText(x),
      ),
    );

/** One row. */
export const activityRow = (x) =>
  el(
    'div',
    { class: 'item' },
    el(
      'div',
      { class: 'grow' },
      el(
        'a',
        {
          class: 'title',
          href: `https://www.twitch.tv/videos/${encodeURIComponent(x.vodId)}`,
          target: '_blank',
          rel: 'noopener',
        },
        x.title || `VOD ${x.vodId}`,
      ),
      el('small', null, `${x.who || 'Unknown channel'} · ${x.when}`),
      el('small', { class: x.tone ? `status-${x.tone}` : null }, x.text),
    ),
  );
