// UI (page MAIN world, in ui.js): the seek bar's colors, watched fill and
// hover details (skipping still-muted stretches: skip-muted.js).

import { dismissSkipToast, maybeSkipMuted } from './skip-muted.js';
import { applyUiSettings, settings, ui, UNREACHABLE_AFTER_MS } from './ui-state.js';
import { explainSource, reasonText, savedCopyLine } from './explanations.js';
import { highlightCurrentRange, placeBadge, renderBadge, setPanelPinned } from './counter-panel.js';
import { CHANNEL } from '../common/messages.js';
import { clock, span } from '../common/format.js';
import { h } from '../common/dom.js';
import { UI_CSS } from './ui-styles.js';
import { cleanVodTitle, currentVodId, findPlayer } from './twitch-page.js';

/**
 * Draws a bar per muted part. A part with an invalid position would only make the browser complain
 *   ("NaN%"): skip it, and say once in the console what was wrong.
 */
function renderBars() {
  const state = ui.state;
  if (ui.barsVersion !== ui.version) {
    ui.barsVersion = ui.version;
    const valid = (r) => Number.isFinite(r.start) && Number.isFinite(r.end) && state.total > 0;
    const bad = state.ranges.filter((r) => !valid(r));
    if (bad.length && !ui.badRangesLogged) {
      ui.badRangesLogged = true;
      console.warn(
        '[VOD Unmuter] · page: skipped seek bar parts with an invalid position',
        JSON.stringify({ total: state.total, type: state.type, example: bad[0] }),
      );
    }
    ui.bars.replaceChildren(
      ...state.ranges.filter(valid).map((r) => {
        const el = h('span', {
          class: `vu-bar ${r.restored ? 'vu-ok' : r.kind === 'pending' ? 'vu-pending' : r.kind === 'wait' ? 'vu-wait' : 'vu-no'}`,
          style: `inset-inline-start:${(r.start / state.total) * 100}%;width:${((r.end - r.start) / state.total) * 100}%`,
        });
        el.vuFrom = (r.start / state.total) * 100;
        el.vuTo = (r.end / state.total) * 100;
        return el;
      }),
    );
  }
  paintPlayed();
}

/**
 * The colored parts cover Twitch's purple "already watched" fill, so the
 * watched part of each one is drawn lighter (almost white) instead.
 */
function playedPercent() {
  const fill = document.querySelector('.seekbar-bar .seekbar-segment[style*="169, 112, 255"]');
  if (fill) {
    const w = parseFloat(fill.style.width);
    if (w >= 0) return w;
  }
  const v = document.querySelector('video');
  return v && ui.state && ui.state.total ? (v.currentTime / ui.state.total) * 100 : 0;
}

/** Fills each bar up to where the player is. */
function paintPlayed() {
  if (!ui.bars) return;
  const p = playedPercent();
  for (const el of ui.bars.children) {
    const f = Math.max(0, Math.min(1, (p - el.vuFrom) / (el.vuTo - el.vuFrom || 1))) * 100;
    el.style.setProperty('--vu-played', f.toFixed(2) + '%');
  }
}

/**
 * Watches the player for changes (Theatre, Fullscreen remount it). Bars only
 * exist for a VOD whose parts were checked (not "restricted",
 *   "unreachable"…): don't redraw on every player change waiting for them.
 */
function observePlayer(player) {
  if (typeof MutationObserver === 'undefined' || ui.observerTarget === player) return;
  if (ui.observer) {
    ui.observer.disconnect();
    ui.observer = null;
  }
  ui.observerTarget = player;
  if (!player) return;
  ui.observer = new MutationObserver(() => {
    if (ui.rafPending || !ui.state) return;
    const wantBars =
      settings.recolor &&
      (ui.state.type === 'result' || ui.state.type === 'checking') &&
      !!ui.state.ranges &&
      ui.state.total > 0;
    if (((ui.badge && ui.badge.isConnected) || !settings.badge) && ((ui.bars && ui.bars.isConnected) || !wantBars))
      return;
    ui.rafPending = true;
    requestAnimationFrame(() => {
      ui.rafPending = false;
      updateUi();
    });
  });
  ui.observer.observe(player, { childList: true, subtree: true });
}

/** Notices another VOD was opened: starts over and says hello to the hook. True if it changed. */
function syncVodId() {
  const id = currentVodId();
  if (id === ui.vodId) return false;
  ui.vodId = id;
  ui.state = null;
  ui.version++;
  ui.vodSince = Date.now();
  ui.owner = null;
  ui.lastSkippedStart = -1;
  ui.currentTime = 0;
  ui.mutedSeenSince = 0;
  dismissSkipToast();
  if (id && ui.channel)
    ui.channel.postMessage({
      type: 'hello',
      tab: typeof window !== 'undefined' ? window.__vodUnmuterTab : '',
      vodId: id,
    });
  return true;
}

/**
 * Brings what is shown up to date. Not a VOD (a live stream, the directory…): nothing to show, so nothing to
 *   watch either: no player lookup, no observer.
 */
function updateUi() {
  syncVodId();
  if (!ui.vodId) {
    observePlayer(null);
    if (ui.badge) ui.badge.remove();
    if (ui.bars) ui.bars.remove();
    if (ui.tip) ui.tip.remove();
    document.documentElement.classList.remove('vu-recolor');
    return;
  }

  const player = findPlayer();
  observePlayer(player);
  const twitchShowsMuted =
    !ui.state &&
    ui.vodId &&
    player &&
    settings.enabled &&
    (player.querySelector('.seekbar-segment[style*="212, 73, 73"]') ||
      document.querySelector('[data-test-selector^="muted-segments-alert"]'));
  if (!twitchShowsMuted) ui.mutedSeenSince = 0;
  else if (!ui.mutedSeenSince) ui.mutedSeenSince = Date.now();
  else if (Date.now() - ui.mutedSeenSince > 8000 && Date.now() - ui.vodSince > UNREACHABLE_AFTER_MS) {
    ui.state = { type: 'unreachable', vod: null };
    ui.version++;
  }
  const show = !!(ui.state && ui.vodId && player);

  if (show && settings.badge) {
    if (player.clientHeight > 0 && ui.badge.style && ui.badge.style.setProperty) {
      ui.badge.style.setProperty('--vu-max-panel-h', `${Math.max(160, Math.min(340, player.clientHeight - 76))}px`);
    }
    placeBadge(player);
    renderBadge();
  } else if (ui.badge) ui.badge.remove();

  const bar = player && player.querySelector('.seekbar-bar');
  const recolor =
    show &&
    settings.recolor &&
    (ui.state.type === 'result' || ui.state.type === 'checking') &&
    ui.state.ranges &&
    bar &&
    ui.state.total > 0;
  document.documentElement.classList.toggle('vu-recolor', !!recolor);
  if (recolor) {
    if (ui.bars.parentNode !== bar) bar.append(ui.bars);
    renderBars();
  } else if (ui.bars) ui.bars.remove();

  if (!recolor && ui.tip) ui.tip.remove();
}

/**
 * Starts the UI: hover details on the seek bar (a part counts as hovered
 * ~4 px either side), and messaging with the hook instances in this tab.
 */
export function startUiLoop() {
  ui.vodId = currentVodId();
  const style = h('style', { id: 'vod-unmuter-style' }, UI_CSS);
  (document.head || document.documentElement).append(style);
  ui.badge = h('div', { class: 'vu-ctrl' });
  /** A closed panel isn't kept up to date (counter-panel.js): bring it up to date as it opens. */
  const openPanel = () => {
    if (ui.panelStale) renderBadge();
  };
  ui.badge.addEventListener('mouseenter', openPanel);
  ui.badge.addEventListener('focusin', openPanel);
  ui.bars = h('div', { class: 'vu-bars' });
  ui.tip = h('div', { class: 'vu-tip' });

  document.addEventListener(
    'click',
    (e) => {
      if (ui.pinned && !ui.badge.contains(e.target)) setPanelPinned(false, false);
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && ui.pinned) {
        e.stopPropagation();
        setPanelPinned(false, true);
      }
    },
    true,
  );

  let tipTimers = [];
  document.addEventListener(
    'pointermove',
    (e) => {
      const state = ui.state;
      if (!state || (state.type !== 'result' && state.type !== 'checking') || !settings.recolor || !e.target.closest) {
        ui.tip.remove();
        return;
      }
      const area = e.target.closest('[data-a-target="player-seekbar"]');
      const bar = area && area.querySelector('.seekbar-bar');
      const player = area && area.closest('[data-a-target="video-player"]');
      if (!bar || !player) {
        ui.tip.remove();
        return;
      }

      const br = bar.getBoundingClientRect();
      let frac = (e.clientX - br.left) / br.width;
      if (getComputedStyle(bar).direction === 'rtl') frac = 1 - frac;
      const t = frac * state.total;
      const tolerance = (4 / br.width) * state.total;
      let hit = null,
        best = Infinity;
      for (const r of state.ranges) {
        const d = t < r.start ? r.start - t : t > r.end ? t - r.end : 0;
        if (d <= tolerance && d < best) {
          best = d;
          hit = r;
        }
      }
      if (!hit) {
        ui.tip.remove();
        return;
      }

      const segsText = (n) => `${n} segment${n > 1 ? 's' : ''}`;
      const sources = hit.sources || [];
      ui.tip.replaceChildren(
        ...[
          h(
            'div',
            {
              class:
                'vu-tip-head ' +
                (hit.restored ? 'vu-ok-c' : hit.kind === 'pending' || hit.kind === 'wait' ? 'vu-part-c' : 'vu-no-c'),
            },
            hit.restored
              ? '✓ Audio unmuted'
              : hit.kind === 'pending'
                ? '… Not checked yet'
                : hit.kind === 'wait'
                  ? '… Checked again soon'
                  : '✕ Still muted',
          ),
          h(
            'div',
            { class: 'vu-tip-line' },
            `${clock(hit.start)} – ${clock(hit.end)} · ${span(hit.end - hit.start)} · ${segsText(hit.segments)}`,
          ),
          hit.restored
            ? [
                h('div', { class: 'vu-tip-title' }, 'Where the sound comes from'),
                sources.map((src, i) => {
                  const d = explainSource(src, state);
                  if (sources.slice(0, i).some((o) => explainSource(o, state).why === d.why)) d.why = null;
                  return h(
                    'div',
                    { class: 'vu-src' },
                    h('span', { class: 'vu-dot', style: `background:${d.color}` }),
                    h(
                      'div',
                      null,
                      h(
                        'div',
                        { class: 'vu-src-name' },
                        sources.length > 1 ? `${segsText(src.segments)}: ${d.name}` : d.name,
                      ),
                      d.why ? h('div', { class: 'vu-src-why' }, d.why) : null,
                    ),
                  );
                }),
              ]
            : Object.entries(hit.reasons || { gone: hit.segments })
                .sort((a, b) => b[1] - a[1])
                .map(([reason, n], i, all) =>
                  h(
                    'div',
                    { class: 'vu-src-why', style: 'margin-top:4px' },
                    all.length > 1 ? h('b', null, `${segsText(n)}: `) : null,
                    reasonText(reason, state),
                  ),
                ),
          savedCopyLine(hit, state),
        ].flat(Infinity),
      );

      if (ui.tip.parentNode !== player) player.append(ui.tip);
      const clientX = e.clientX;
      const place = () => {
        if (!ui.tip.parentNode) return;
        const pr = player.getBoundingClientRect();
        let top = br.top - 14;
        const preview = player.querySelector('[data-test-selector="vod-seekbar-preview-overlay-preview-image"]');
        const card = preview && (preview.closest('.tw-balloon') || preview.parentElement);
        const cr = card && card.getBoundingClientRect();
        if (cr && cr.height > 0 && cr.bottom <= br.top + 2) top = cr.top - 8;
        const half = ui.tip.offsetWidth / 2;
        ui.tip.style.left = `${Math.min(Math.max(clientX - pr.left, half + 6), pr.width - half - 6)}px`;
        ui.tip.style.top = `${Math.max(top - pr.top, ui.tip.offsetHeight + 4)}px`;
      };
      requestAnimationFrame(place);
      clearTimeout(tipTimers[0]);
      clearTimeout(tipTimers[1]);
      tipTimers = [setTimeout(place, 150), setTimeout(place, 450)];
    },
    true,
  );

  const channel = new BroadcastChannel(CHANNEL);
  ui.channel = channel;
  channel.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m) return;
    if (m.tab && window.__vodUnmuterTab && m.tab !== window.__vodUnmuterTab) return;
    if (m.type === 'hello' && m.where === 'player') {
      ui.playerHellos++;
      if (ui.state && ui.state.type === 'unreachable') {
        ui.version++;
        updateUi();
      }
      return;
    }
    syncVodId();
    if (m.vodId && ui.vodId && String(m.vodId) !== String(ui.vodId)) return;
    if (m.instance && ['checking', 'result', 'none'].includes(m.type)) {
      if (m.playing) ui.owner = m.instance;
      else if (ui.owner && m.instance !== ui.owner) return;
    }
    if (m.type === 'settings') {
      applyUiSettings(m.settings);
    } else if (m.type === 'checking') {
      if (ui.state && ui.state.type === 'result' && ui.state.key === m.key) return;
      ui.state = m;
      ui.version++;
    } else if (m.type === 'result') {
      ui.state = m;
      ui.version++;
    } else if (m.type === 'restricted') {
      if (ui.state && ui.state.type === 'restricted' && ui.state.vod === m.vod) return;
      ui.state = m;
      ui.version++;
    } else if (m.type === 'none') {
      if (!ui.state || ui.state.vod !== m.vod) return;
      ui.state = null;
      ui.version++;
    } else return;
    updateUi();
  });
  channel.postMessage({ type: 'hello', tab: window.__vodUnmuterTab, vodId: ui.vodId });

  setInterval(updateUi, 1200);

  let lastWatched = null;
  setInterval(() => {
    if (!ui.vodId) {
      lastWatched = null;
      return;
    }
    const v = document.querySelector('video');
    const isVod =
      v && ui.state && ui.state.total && Number.isFinite(v.duration) && Math.abs(v.duration - ui.state.total) < 120;
    if (v && ui.vodId && isVod) {
      ui.currentTime = v.currentTime;
      highlightCurrentRange();
      channel.postMessage({
        type: 'position',
        tab: window.__vodUnmuterTab,
        t: v.currentTime,
        vodId: ui.vodId,
        title: cleanVodTitle(document.title),
      });
    }
    if (!v || v.paused || !ui.vodId || !isVod) {
      lastWatched = null;
      return;
    }
    maybeSkipMuted(v);
    const t = v.currentTime;
    if (lastWatched !== null && t > lastWatched && t - lastWatched <= 5) {
      channel.postMessage({ type: 'played', tab: window.__vodUnmuterTab, from: lastWatched, to: t });
    }
    lastWatched = t;
  }, 1000);

  for (const type of ['timeupdate', 'seeked']) {
    document.addEventListener(
      type,
      (e) => {
        if (!ui.vodId) return;
        if (e.target && e.target.tagName === 'VIDEO') {
          ui.currentTime = e.target.currentTime;
          highlightCurrentRange();
          if (type === 'timeupdate') maybeSkipMuted(e.target);
        }
        if (ui.bars && ui.bars.isConnected && ui.state && ui.state.ranges) paintPlayed();
      },
      true,
    );
  }
}
