// UI module (page MAIN world): see src/ui/entry.js.
//
// The extension's own Twitch tab. Saved audio lives in twitch.tv's browser
// storage, so auto-save (and the menu, when no Twitch tab is open) needs a
// twitch.tv page: the background opens twitch.tv/robots.txt#vod-unmuter-work
// in the background, and closes it when done (extension/tabs.js). Instead of
// Twitch's robots.txt text, this shows what the tab is doing, in plain words:
// which VOD is being saved, how far along, what was saved, and that the tab
// closes by itself.
//
// Progress comes from the hook in this page (page/page-bridge.js and
// page/auto-save.js) as "vod-unmuter-work" window events.

import { h, mb, speakerIcon } from './dom.js';
import { WORK_EVENT } from '../common/protocol.js';

export function isWorkPage(loc) {
  const l = loc || (typeof location !== 'undefined' ? location : null);
  return !!(l && l.hostname === 'www.twitch.tv' && l.pathname === '/robots.txt' &&
    String(l.hash || '').startsWith('#vod-unmuter-work') && typeof window !== 'undefined' && window === window.top);
}

const FAVICON = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#9146ff"/>' +
  '<path d="M7 13h5l6-5v16l-6-5H7z" fill="#fff"/><path d="M21 12.5a5 5 0 0 1 0 7M24 9.5a9 9 0 0 1 0 13" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>');

const CSS = `
  :root { color-scheme: dark; }
  html, body { margin: 0; min-height: 100%; background: #0e0e10; color: #efeff1;
    font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { background: radial-gradient(1200px 500px at 50% -10%, #2a1650 0%, #0e0e10 60%) no-repeat, #0e0e10; }
  main { max-width: 560px; margin: 0 auto; padding: 48px 16px 64px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; color: #dcd0ff; }
  .logo { width: 32px; height: 32px; border-radius: 8px; background: #9146ff; display: grid; place-items: center; color: #fff; }
  .logo svg { width: 22px; height: 22px; }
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
  .now-label { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #adadb8; }
  .now-what { font-weight: 600; margin: 2px 0 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { height: 8px; border-radius: 4px; background: #26262c; overflow: hidden; }
  .bar > span { display: block; height: 100%; width: 0; background: linear-gradient(90deg, #9146ff, #bf94ff); transition: width .4s ease; }
  .meta { display: flex; justify-content: space-between; color: #adadb8; font-size: 13px; margin-top: 6px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; gap: 10px; padding: 7px 0; border-top: 1px solid #26262c; font-size: 14px; }
  li:first-child { border-top: 0; }
  li .who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  li .what { color: #adadb8; white-space: nowrap; }
  li .what.ok { color: #22c55e; } li .what.bad { color: #f87171; }
  details { margin-top: 24px; color: #adadb8; font-size: 14px; }
  summary { cursor: pointer; color: #bf94ff; }
  details p { margin: 8px 0; }
`;

export function renderWorkPage() {
  document.documentElement.replaceChildren(
    h('head', null,
      h('meta', { charset: 'utf-8' }),
      h('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }),
      h('link', { rel: 'icon', href: FAVICON }),
      h('style', null, CSS)),
    h('body'));
  document.title = 'VOD Unmuter is working…';

  const logo = h('span', { class: 'logo' });
  logo.append(speakerIcon(true));
  const title = h('h1', null, 'Getting ready…');
  const lead = h('p', { class: 'lead' }, 'VOD Unmuter opened this tab in the background. It closes by itself when it\'s done: you can ignore it.');
  const hero = h('section', { class: 'hero' },
    h('div', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i')), title, lead);

  const nowWhat = h('div', { class: 'now-what' }, '');
  const fill = h('span');
  const left = h('span');
  const right = h('span');
  const now = h('div', { class: 'card', hidden: '' },
    h('div', { class: 'now-label' }, 'Now saving'), nowWhat,
    h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Progress' }, fill),
    h('div', { class: 'meta' }, left, right));

  const list = h('ul');
  const results = h('div', { class: 'card', hidden: '' }, list);

  const why = h('details', null,
    h('summary', null, 'Why is this tab open?'),
    h('p', null, 'Twitch deletes the original sound of muted parts about a day after a stream. ' +
      'VOD Unmuter saves it on this computer before that, for the channels you chose, so those VODs stay unmuted.'),
    h('p', null, 'The saved sound is kept in twitch.tv\'s storage in this browser, so the extension needs a twitch.tv page to reach it. ' +
      'This one is the smallest page Twitch has. Nothing here is sent anywhere.'),
    h('p', null, 'Prefer it never opens? Turn off "Open a Twitch tab if needed" in the extension\'s menu: ' +
      'it will then only use Twitch tabs you already have open.'));

  const main = h('main', null, h('div', { class: 'brand' }, logo, 'VOD Unmuter'), hero, now, results, why);
  document.body.append(main);

  let total = 0, index = 0, parts = null;
  const done = { saved: 0, bytes: 0, vods: 0 };
  const label = (d) => [d.channel, d.title].filter(Boolean).join(' · ') || ('VOD ' + (d.vodId || ''));

  function drawProgress() {
    const vodShare = parts && parts.restorable ? Math.min(1, parts.saved / parts.restorable) : 0;
    const pct = total ? Math.round(((index + vodShare) / total) * 100) : 0;
    fill.style.width = pct + '%';
    left.textContent = total ? `VOD ${index + 1} of ${total}` : '';
    right.textContent = parts && parts.restorable ? `${parts.saved} / ${parts.restorable} parts` : parts ? 'checking parts…' : '';
    document.title = total ? `Saving ${index + 1}/${total} · VOD Unmuter` : 'VOD Unmuter is working…';
  }

  function addResult(d) {
    const r = d.result || {};
    let what, cls;
    if (!r.ok) { what = /subscriber-only/i.test(r.error || '') ? 'subscriber-only' : 'couldn\'t save'; cls = /subscriber-only/i.test(r.error || '') ? 'quiet' : 'bad'; }
    else if (!r.muted) { what = 'nothing muted'; cls = 'quiet'; }
    else if (r.restorable) { what = `${r.saved} parts saved · ${mb(r.bytes || 0)}`; cls = 'ok'; }
    else { what = 'already deleted by Twitch'; cls = 'quiet'; }
    if (r.ok && r.saved) { done.saved += r.saved; done.bytes += r.bytes || 0; done.vods++; }
    list.prepend(h('li', null, h('span', { class: 'who' }, label(d)), h('span', { class: 'what ' + cls, title: r.error || '' }, what)));
    while (list.children.length > 12) list.lastChild.remove();
    results.hidden = false;
  }

  window.addEventListener(WORK_EVENT, (ev) => {
    const d = ev.detail || {};
    if (d.type === 'start') {
      total = d.total || 1; index = d.index || 0; parts = null;
      title.textContent = 'Saving muted audio';
      lead.textContent = 'While Twitch still has it. This tab closes by itself when it\'s done: you can keep watching in other tabs.';
      nowWhat.textContent = label(d);
      now.hidden = false;
      drawProgress();
    } else if (d.type === 'parts') {
      parts = { saved: d.saved || 0, restorable: d.restorable || 0 };
      drawProgress();
    } else if (d.type === 'done') {
      parts = null;
      addResult(d);
      drawProgress();
    } else if (d.type === 'menu') {
      if (!total) {
        title.textContent = 'Reading your saved audio';
        lead.textContent = 'For the extension\'s menu. This tab closes by itself a minute after you\'re done.';
      }
    } else if (d.type === 'finished') {
      hero.classList.add('done');
      now.hidden = true;
      title.textContent = 'All done';
      lead.textContent = (done.vods ? `${done.saved} muted parts saved from ${done.vods} VOD${done.vods > 1 ? 's' : ''} (${mb(done.bytes)}). ` : 'Nothing new to save this time. ') +
        'This tab closes in a moment.';
      document.title = 'Done · VOD Unmuter';
    }
  });
}
