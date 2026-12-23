// Popup: the Auto-save tab.
import { h as el } from '../../common/dom.js';
import { $, api } from '../page-parts/background-request.js';
import { bindChannelForm } from '../page-parts/channel-input.js';
import { VU_AUTO_CHECK_NOW } from '../../common/messages.js';
import { followedTaken } from '../../common/settings-defaults.js';
import { timeAgo } from '../../common/format.js';

/** A channel's line under its name: its latest VOD's state, or its error. */
function channelStatus(autoState, login, ch) {
  const vods = Object.entries(autoState.vods || {})
    .filter(([, v]) => v.channel === login)
    .sort((a, b) => new Date(b[1].createdAt) - new Date(a[1].createdAt));
  const latest = vods[0] && vods[0][1];
  const gone = latest ? latest.muted - latest.restorable - (latest.tooBig || 0) : 0;
  let status;
  if (ch.error) status = el('small', { class: 'status-bad' }, ch.error);
  else if (!ch.lastCheck) status = el('small', null, 'Not checked yet');
  else if (!latest) status = el('small', null, `No recent VOD · checked ${timeAgo(ch.lastCheck)}`);
  else if (latest.running)
    status = el('small', { class: 'status-run' }, `Saving ${latest.live ? 'the live stream' : 'the latest VOD'}…`);
  else if (latest.error && /subscriber-only/i.test(latest.error))
    status = el(
      'small',
      null,
      /loads its code from the web/.test(latest.error)
        ? "Latest VOD is subscriber-only: this TwitchNoSub version can't be used (see Help)"
        : /TwitchNoSub is installed/.test(latest.error)
          ? 'Latest VOD is subscriber-only: TwitchNoSub could not open it'
          : 'Latest VOD is subscriber-only: needs a subscription (or TwitchNoSub) to save',
    );
  else if (latest.error) status = el('small', { class: 'status-bad' }, latest.error);
  else if (latest.lastRun) {
    status = el(
      'small',
      { class: latest.saved >= latest.restorable ? 'status-ok' : '' },
      latest.muted
        ? `${latest.live ? 'Live' : 'Latest VOD'}: ${latest.saved}/${latest.restorable} saved` +
            (gone > 0 ? ` (${gone} already deleted by Twitch)` : '') +
            (latest.tooBig ? ` (${latest.tooBig} only in big files)` : '')
        : `${latest.live ? 'Live' : 'Latest VOD'}: nothing muted`,
      ` · ${timeAgo(latest.lastRun)}`,
    );
  } else status = el('small', null, `Waiting to save · checked ${timeAgo(ch.lastCheck)}`);
  return status;
}

/** Leaves a followed channel out of auto-save, or takes it again. */
async function leaveOut(login, out) {
  const { leftOut } = await api.storage.sync.get({ leftOut: [] });
  const rest = leftOut.filter((c) => c !== login);
  await api.storage.sync.set({ leftOut: out ? rest.concat(login).sort() : rest });
}

/** The channels left out of "Channels I follow", each with a button to take it again. */
function renderLeftOut(on, leftOut, autoChannels) {
  const list = leftOut.filter((c) => !autoChannels.includes(c));
  $('leftOutBox').hidden = !on || !list.length;
  $('leftOutSummary').textContent = `Left out: ${list.length} channel${list.length === 1 ? '' : 's'}`;
  $('leftOutList').replaceChildren(
    ...list.map((login) =>
      el(
        'div',
        { class: 'item' },
        el('div', { class: 'grow' }, el('div', { class: 'title' }, login)),
        el(
          'button',
          { type: 'button', 'aria-label': `Auto-save ${login} again`, onclick: () => leaveOut(login, false) },
          'Auto-save again',
        ),
      ),
    ),
  );
}

/**
 * "Channels I follow": a summary, and the followed channels that had a VOD
 * lately (the others have nothing to show), each with a button to leave it out.
 */
function renderFollowed(on, followed, autoChannels, autoState, leftOut) {
  const box = $('followedBox');
  box.hidden = !on;
  if (!on) return [];
  const logins = followedTaken({ leftOut }, followed && followed.logins).filter((c) => !autoChannels.includes(c));
  const recent = logins
    .map((login) => ({
      login,
      latest: Math.max(
        0,
        ...Object.values(autoState.vods || {})
          .filter((v) => v.channel === login)
          .map((v) => new Date(v.createdAt).getTime()),
      ),
    }))
    .filter((x) => x.latest > 0)
    .sort((a, b) => b.latest - a.latest);
  let text;
  if (!followed || !followed.at) text = 'Channels you follow: not read yet';
  else if (followed.error && !logins.length) text = `Channels you follow: ${followed.error}`;
  else
    text =
      `Channels you follow: ${logins.length}${followed.partial ? '+ (the 100 most recent: open a Twitch tab to read the rest)' : ''}` +
      (recent.length ? ` · ${recent.length} with a recent VOD` : '') +
      (followed.error ? ` · last read failed: ${followed.error}` : ` · read ${timeAgo(followed.at)}`);
  $('followedSummary').textContent = text;
  $('followedSummary').classList.toggle('status-bad', !!followed && !!followed.error);
  const list = $('followedList');
  list.replaceChildren();
  if (!recent.length)
    list.append(el('p', { class: 'muted' }, logins.length ? 'No VOD in the last 7 days.' : 'Nothing to show.'));
  for (const { login } of recent) {
    const ch = autoState.channels[login] || {};
    list.append(
      el(
        'div',
        { class: 'item' },
        el(
          'div',
          { class: 'grow' },
          el('div', { class: 'title' }, ch.name || login),
          channelStatus(autoState, login, ch),
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'icon',
            title: "Don't auto-save this channel (what is saved stays)",
            'aria-label': `Leave ${login} out`,
            onclick: () => leaveOut(login, true),
          },
          '✕',
        ),
      ),
    );
  }
  return logins;
}

/**
 * Draws the auto-save channels, then the channels whose VODs you saved (in
 * the extension's copy of the list) but that aren't auto-saved: one click to
 * add.
 */
export async function renderChannels() {
  const { autoChannels, autoFollowed, leftOut } = await api.storage.sync.get({
    autoChannels: [],
    autoFollowed: false,
    leftOut: [],
  });
  const { autoState, followedChannels } = await api.storage.local.get({
    autoState: { vods: {}, channels: {} },
    followedChannels: null,
  });
  const followedLogins = renderFollowed(autoFollowed, followedChannels, autoChannels, autoState, leftOut);
  renderLeftOut(autoFollowed, leftOut, autoChannels);
  const box = $('channels');
  box.replaceChildren();
  if (!autoChannels.length && !autoFollowed) {
    box.append(
      el('p', null, el('b', null, 'Auto-save is off.'), ' Add a channel, or turn on "Channels I follow" below.'),
    );
  }
  for (const login of autoChannels) {
    const ch = autoState.channels[login] || {};
    const status = channelStatus(autoState, login, ch);
    box.append(
      el(
        'div',
        { class: 'item' },
        el('div', { class: 'grow' }, el('div', { class: 'title' }, ch.name || login), status),
        el(
          'button',
          {
            type: 'button',
            class: 'icon',
            title: 'Stop auto-saving this channel',
            'aria-label': `Remove ${login}`,
            onclick: async () => {
              const { autoChannels: list } = await api.storage.sync.get({ autoChannels: [] });
              await api.storage.sync.set({ autoChannels: list.filter((c) => c !== login) });
            },
          },
          '✕',
        ),
      ),
    );
  }
  const saved = ((await api.storage.local.get({ savedCache: null })).savedCache || {}).vods || [];
  const counts = new Map();
  for (const v of saved) if (v.channel) counts.set(v.channel, (counts.get(v.channel) || 0) + 1);
  const suggestions = [...counts]
    .filter(([c]) => !autoChannels.includes(c) && !followedLogins.includes(c) && !(autoFollowed && leftOut.includes(c)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);
  const sug = $('suggest');
  sug.replaceChildren();
  sug.hidden = !suggestions.length;
  if (suggestions.length) {
    sug.append(el('small', null, 'You watched VODs of: '));
    for (const [c] of suggestions) {
      sug.append(
        el(
          'button',
          {
            type: 'button',
            class: 'chip',
            title: `Auto-save ${c}'s next VODs`,
            onclick: async () => {
              const { autoChannels: list } = await api.storage.sync.get({ autoChannels: [] });
              if (!list.includes(c)) await api.storage.sync.set({ autoChannels: list.concat(c) });
              api.runtime.sendMessage({ vu: VU_AUTO_CHECK_NOW }).catch(() => {});
            },
          },
          `+ ${c}`,
        ),
      );
    }
  }
  $('autoNote').hidden = !autoState.note;
  $('autoNote').textContent = autoState.note || '';
}

bindChannelForm({
  api,
  form: $('addChannel'),
  input: $('channelInput'),
  error: $('channelError'),
});

$('checkNow').addEventListener('click', async () => {
  $('checkNow').disabled = true;
  $('checkNow').textContent = 'Checking…';
  try {
    await api.runtime.sendMessage({ vu: VU_AUTO_CHECK_NOW, all: true });
  } catch (e) {}
  $('checkNow').disabled = false;
  $('checkNow').textContent = 'Check now';
  renderChannels();
});

api.storage.onChanged.addListener((changes) => {
  const shown = ['autoState', 'autoChannels', 'autoFollowed', 'followedChannels', 'leftOut'];
  if (shown.some((k) => changes[k])) renderChannels();
});
