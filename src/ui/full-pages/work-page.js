// UI (page MAIN world, in ui.js): the page of the extension's own Twitch tab
// (twitch.tv/robots.txt#vod-unmuter-work, background/work-tab.js). Instead of
// Twitch's robots.txt text, it says in plain words which VOD is being saved,
// how far along, what was saved, and that the tab closes by itself. Progress
// comes from this page's hook as "vod-unmuter-work" window events.

// Inlined by the build (a data: URL): the page can't load the extension's files.
import LOGO from '../../../assets/icons/icon-128.png';
import { WORK_EVENT } from '../../common/messages.js';
import { when } from '../../common/format.js';
import { mb } from '../../common/format.js';
import { h } from '../../common/dom.js';
import { isOwnPage } from './own-page.js';

/** Whether this is our work tab's page. */
export const isWorkPage = (loc) => isOwnPage('#vod-unmuter-work', loc);

const CSS = `
  :root { color-scheme: dark; }
  html, body { margin: 0; min-height: 100%; background: #0e0e10; color: #efeff1;
    font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { background: radial-gradient(1200px 500px at 50% -10%, #2a1650 0%, #0e0e10 60%) no-repeat, #0e0e10; }
  main { max-width: 560px; margin: 0 auto; padding: 48px 16px 64px; }
  .brand { display: flex; align-items: center; justify-content: center; gap: 10px; font-weight: 700; font-size: 16px; color: #dcd0ff; }
  .logo { width: 32px; height: 32px; }
  .hero { margin: 40px 0 24px; text-align: center; }
  .eq { display: inline-flex; gap: 5px; align-items: flex-end; height: 44px; margin-bottom: 16px; }
  .eq i { width: 7px; border-radius: 4px; background: linear-gradient(#bf94ff, #9146ff); animation: eq 1.1s ease-in-out infinite; }
  .eq i:nth-child(2) { animation-delay: -.25s } .eq i:nth-child(3) { animation-delay: -.5s }
  .eq i:nth-child(4) { animation-delay: -.75s } .eq i:nth-child(5) { animation-delay: -.95s }
  @keyframes eq { 0%, 100% { height: 10px } 50% { height: 44px } }
  .done .eq i { animation: none; height: 10px; background: #22c55e; }
  @media (prefers-reduced-motion: reduce) { .eq i { animation: none; height: 24px; } }
  h1 { font-size: 26px; line-height: 1.25; margin: 0 0 8px; }
  .lead { color: #adadb8; margin: 0 auto; max-width: 440px; }
  .card { background: rgba(24, 24, 27, .9); border: 1px solid #2f2f35; border-radius: 12px; padding: 16px 18px; margin-top: 16px; }
  .card-head { display: flex; justify-content: space-between; gap: 12px; color: #adadb8; font-size: 13px; }
  .card-head b { color: #efeff1; font-weight: 600; }
  .bar { height: 4px; border-radius: 4px; background: #26262c; overflow: hidden; margin-top: 8px; }
  .bar > span { display: block; height: 100%; width: 0; border-radius: 4px; background: linear-gradient(90deg, #9146ff, #bf94ff); transition: width .4s ease; }
  .bar.total { height: 8px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { padding: 12px 0; border-top: 1px solid #26262c; }
  .card-head + ul, .bar + ul { margin-top: 12px; }
  li:last-child { padding-bottom: 0; }
  .row { display: flex; gap: 12px; align-items: baseline; }
  .row > :first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name { font-size: 14px; font-weight: 600; }
  .sub { color: #adadb8; font-size: 13px; }
  .what { color: #adadb8; font-size: 13px; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .what.ok { color: #22c55e; } .what.part { color: #fbbf24; } .what.bad { color: #f87171; }
  .next { color: #adadb8; font-size: 13px; margin: 12px 0 0; padding-top: 12px; border-top: 1px solid #26262c; }
  details { margin-top: 24px; color: #adadb8; font-size: 14px; }
  summary { cursor: pointer; color: #bf94ff; text-align: center; }
  details p { margin: 8px 0; }
`;

/** Nothing to show for this long: the page says so (a save usually starts within seconds). */
const SLOW_MS = 20000;

/** A VOD's title, or its channel, or its id. */
const vodName = (v) => v.title || v.channel || `VOD ${v.vodId || ''}`;
/** Channel and stream time: several VODs of a channel often have the same title. */
const vodAbout = (v) => [v.title && v.channel, when(v.streamedAt)].filter(Boolean).join(' · ');

/**
 * How far a VOD is. When the storage is nearly full, what was saved before is
 * made smaller first.
 */
function activeText(p) {
  if (!p) return 'starting…';
  if (p.compressing)
    return p.compressing.total
      ? `making room first, ${p.compressing.done} / ${p.compressing.total} parts`
      : 'making room first…';
  return p.restorable ? `${p.saved} / ${p.restorable} parts` : 'checking parts…';
}

/** What happened to a VOD. `quiet`: nothing to do there, and nothing wrong. */
export function outcome(r) {
  if (!r.ok)
    return /subscriber-only/i.test(r.error || '')
      ? { what: 'subscriber-only', cls: '', quiet: true }
      : { what: "couldn't save", cls: 'bad', why: r.error };
  if (!r.muted) return { what: 'nothing muted', cls: '', quiet: true };
  if (!r.restorable) return { what: 'already deleted by Twitch', cls: '', quiet: true };
  const saved = r.saved || 0;
  if (saved < r.restorable)
    return {
      what: `${saved} of ${r.restorable} parts saved`,
      cls: 'part',
      why: r.limitReached ? 'storage limit reached' : '',
    };
  const gone = r.muted - r.restorable;
  return {
    what: `${saved} part${saved === 1 ? '' : 's'} saved · ${mb(r.bytes || 0)}`,
    cls: 'ok',
    why: gone > 0 ? `${gone} already deleted by Twitch` : '',
  };
}

/** Parts, bytes and VODs saved by the finished VODs. */
export function savedTotals(finished) {
  const t = { parts: 0, bytes: 0, vods: 0 };
  for (const { result: r } of finished)
    if (r.ok && r.saved) {
      t.parts += r.saved;
      t.bytes += r.bytes || 0;
      t.vods++;
    }
  return t;
}

/**
 * The finished VODs, newest first: what was saved or went wrong one by one,
 * then the VODs with nothing to do, one row per channel and reason.
 */
export function resultRows(finished) {
  const rows = [],
    groups = new Map();
  for (const { vod, result } of [...finished].reverse()) {
    const o = outcome(result);
    if (!o.quiet) {
      rows.push({
        name: vodName(vod),
        about: [vodAbout(vod), o.why].filter(Boolean).join(' · '),
        what: o.what,
        cls: o.cls,
      });
      continue;
    }
    const key = (vod.channel || vod.vodId) + '|' + o.what;
    if (!groups.has(key)) groups.set(key, { vods: [], o });
    groups.get(key).vods.push(vod);
  }
  for (const { vods, o } of groups.values()) {
    rows.push(
      vods.length === 1
        ? { name: vodName(vods[0]), about: vodAbout(vods[0]), what: o.what, cls: o.cls }
        : {
            name: `${vods[0].channel} · ${vods.length} VODs`,
            about: vods
              .map((v) => when(v.streamedAt))
              .filter(Boolean)
              .join(' · '),
            what: o.what,
            cls: o.cls,
          },
    );
  }
  return rows;
}

/**
 * Draws the page and follows the hook's events. Auto-save runs a couple of
 * VODs at once (bridge/bridge.js): `active` holds vodId -> { vod, parts, els }
 * (els are kept, so the bars move smoothly), `finished` { vod, result }.
 * Until a save starts, a page with no news for SLOW_MS says it can be closed.
 * After a run's end, a 'start' means the tab is used again for another run.
 * When every VOD of the run is saved, a new run can start meanwhile: its
 * 'start' shows it, and these stay out of its way.
 */
export function renderWorkPage() {
  document.documentElement.replaceChildren(
    h(
      'head',
      null,
      h('meta', { charset: 'utf-8' }),
      h('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }),
      h('link', { rel: 'icon', href: LOGO }),
      h('style', null, CSS),
    ),
    h('body'),
  );
  document.title = 'VOD Unmuter is working…';

  const logo = h('img', { class: 'logo', src: LOGO, alt: '' });
  const title = h('h1', null, 'Getting ready…');
  const lead = h(
    'p',
    { class: 'lead' },
    "VOD Unmuter opened this tab in the background. It closes by itself when it's done: you can ignore it.",
  );
  const hero = h(
    'section',
    { class: 'hero' },
    h('div', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i')),
    title,
    lead,
  );

  const nowList = h('ul');
  const fill = h('span');
  const left = h('b');
  const right = h('span');
  const bar = h(
    'div',
    { class: 'bar total', role: 'progressbar', 'aria-label': 'All VODs', 'aria-valuemin': 0, 'aria-valuemax': 100 },
    fill,
  );
  const next = h('p', { class: 'next', hidden: '' });
  const now = h(
    'section',
    { class: 'card', hidden: '' },
    h('div', { class: 'card-head' }, left, right),
    bar,
    nowList,
    next,
  );

  const smallerFill = h('span');
  const smallerLeft = h('b');
  const smallerRight = h('span');
  const smallerBar = h(
    'div',
    {
      class: 'bar total',
      role: 'progressbar',
      'aria-label': 'Parts made smaller',
      'aria-valuemin': 0,
      'aria-valuemax': 100,
    },
    smallerFill,
  );
  const smaller = h(
    'section',
    { class: 'card', hidden: '' },
    h('div', { class: 'card-head' }, smallerLeft, smallerRight),
    smallerBar,
  );

  const list = h('ul');
  const savedText = h('span');
  const results = h(
    'section',
    { class: 'card', hidden: '' },
    h('div', { class: 'card-head' }, h('b', null, 'Finished'), savedText),
    list,
  );

  const why = h(
    'details',
    null,
    h('summary', null, 'Why is this tab open?'),
    h(
      'p',
      null,
      'Twitch deletes the original sound of muted parts, from minutes to several weeks after a stream, depending on the channel. ' +
        'VOD Unmuter saves it on this computer before that, for the channels you chose, so those VODs stay unmuted.',
    ),
    h(
      'p',
      null,
      "The saved sound is kept in twitch.tv's storage in this browser, so the extension needs a twitch.tv page to reach it. " +
        'This one is the smallest page Twitch has. Nothing here is sent anywhere.',
    ),
    h(
      'p',
      null,
      'Prefer it never opens? Turn off "Open a Twitch tab if needed" in the extension\'s menu: ' +
        'it will then only use Twitch tabs you already have open.',
    ),
  );

  const main = h('main', null, h('div', { class: 'brand' }, logo, 'VOD Unmuter'), hero, now, smaller, results, why);
  document.body.append(main);

  let total = 0,
    over = false,
    shownPct = 0;
  const active = new Map();
  let finished = [];

  let slowTimer = 0;
  /** Something happened: the "taking longer" text waits again (`again`), or isn't needed. */
  function news(again) {
    clearTimeout(slowTimer);
    if (again)
      slowTimer = setTimeout(() => {
        title.textContent = 'Taking longer than usual';
        lead.textContent = 'You can close this tab: auto-save tries again by itself.';
      }, SLOW_MS);
  }
  news(true);

  /** How far making the saved audio smaller is. */
  function drawSmaller(done, all) {
    const pct = all ? Math.min(100, Math.round((done / all) * 100)) : 0;
    smaller.hidden = !all;
    smallerFill.style.width = pct + '%';
    smallerBar.setAttribute('aria-valuenow', pct);
    smallerLeft.textContent = `${done} of ${all} part${all === 1 ? '' : 's'} done`;
    smallerRight.textContent = `${pct}%`;
    document.title = `${pct}% · Making saved audio smaller · VOD Unmuter`;
  }

  /** - Never backwards (a VOD's parts are still being counted while it saves). */
  function drawProgress() {
    let share = 0;
    for (const { parts, els } of active.values()) {
      const part = parts && parts.restorable ? Math.min(1, parts.saved / parts.restorable) : 0;
      share += part;
      els.what.textContent = activeText(parts);
      els.fill.style.width = part * 100 + '%';
    }
    if (total) shownPct = Math.max(shownPct, Math.min(100, Math.round(((finished.length + share) / total) * 100)));
    fill.style.width = shownPct + '%';
    bar.setAttribute('aria-valuenow', shownPct);
    left.textContent = `${finished.length} of ${total} VOD${total === 1 ? '' : 's'} done`;
    right.textContent = `${shownPct}%`;
    const waiting = total - finished.length - active.size;
    next.hidden = waiting <= 0;
    next.textContent = `${waiting} more VOD${waiting === 1 ? '' : 's'} after ${active.size === 1 ? 'this one' : 'these'}`;
    document.title = `${shownPct}% · Saving muted audio · VOD Unmuter`;
  }

  function addActive(d) {
    const els = { what: h('span', { class: 'what' }), fill: h('span') };
    const row = h(
      'li',
      null,
      h('div', { class: 'row' }, h('span', { class: 'name', title: d.title || null }, vodName(d)), els.what),
      h('div', { class: 'sub' }, vodAbout(d)),
      h('div', { class: 'bar' }, els.fill),
    );
    active.set(String(d.vodId), { vod: d, parts: null, els, row });
    nowList.append(row);
  }

  function drawResults() {
    list.replaceChildren(
      ...resultRows(finished).map((r) =>
        h(
          'li',
          null,
          h(
            'div',
            { class: 'row' },
            h('span', { class: 'name', title: r.name }, r.name),
            h('span', { class: 'what ' + r.cls }, r.what),
          ),
          r.about && h('div', { class: 'sub' }, r.about),
        ),
      ),
    );
    const t = savedTotals(finished);
    savedText.textContent = t.parts ? `${t.parts} part${t.parts === 1 ? '' : 's'} saved · ${mb(t.bytes)}` : '';
    results.hidden = !finished.length;
  }

  window.addEventListener(WORK_EVENT, (ev) => {
    const d = ev.detail || {};
    news(d.type === 'follows' && !total);
    if (d.type === 'start') {
      if (over) {
        over = false;
        finished = [];
        shownPct = 0;
        active.clear();
        nowList.replaceChildren();
        hero.classList.remove('done');
        drawResults();
      }
      total = d.total || 1;
      addActive(d);
      title.textContent = 'Saving muted audio';
      lead.textContent = "You can keep using your other tabs. This one closes by itself when it's done.";
      now.hidden = false;
      smaller.hidden = true;
      drawProgress();
    } else if (d.type === 'parts') {
      const a = active.get(String(d.vodId));
      if (!a) return;
      a.parts = { saved: d.saved || 0, restorable: d.restorable || 0, compressing: d.compressing };
      drawProgress();
    } else if (d.type === 'done') {
      const a = active.get(String(d.vodId));
      if (a) a.row.remove();
      active.delete(String(d.vodId));
      finished.push({ vod: d, result: d.result || {} });
      drawResults();
      drawProgress();
    } else if (d.type === 'compressing') {
      if (active.size || finished.length < total) return;
      over = true;
      now.hidden = true;
      title.textContent = 'Making the saved audio smaller';
      lead.textContent = 'Everything is saved. This tab closes by itself after this step.';
      drawSmaller(d.done || 0, d.total || 0);
    } else if (d.type === 'follows') {
      if (!total) {
        title.textContent = 'Reading the channels you follow';
        lead.textContent = "To know which channels to auto-save. This tab closes by itself when it's done.";
      }
    } else if (d.type === 'menu') {
      if (!total) {
        title.textContent = 'Reading your saved audio';
        lead.textContent = "For the extension's menu. This tab closes by itself a minute after you're done.";
      }
    } else if (d.type === 'finished') {
      over = true;
      hero.classList.add('done');
      now.hidden = true;
      smaller.hidden = true;
      title.textContent = 'All done';
      const t = savedTotals(finished);
      lead.textContent =
        (t.parts
          ? `${t.parts} muted part${t.parts === 1 ? '' : 's'} saved from ${t.vods} VOD${t.vods === 1 ? '' : 's'} (${mb(t.bytes)}). `
          : 'Nothing new to save this time. ') + 'This tab closes in a moment.';
      document.title = 'Done · VOD Unmuter';
    }
  });
}
