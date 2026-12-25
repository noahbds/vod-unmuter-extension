// Popup: the Help tab. Self-check and diagnostic report: the page part comes
// from an open Twitch tab (the player, saved audio), the auto-save
// part from here.
import { followedTaken, isPaused } from '../../common/settings-defaults.js';
import { $, api, askBackground } from '../page-parts/background-request.js';

/**
 * The auto-save part of the report: { lines, problems, notes }. Only channels
 * still auto-saved count.
 * - Subscriber-only without a subscription is expected: a note, not a problem.
 *   One note for all of them, each channel named once (a channel can have
 *   several such VODs).
 */
async function autoSaveReport() {
  const settings = await api.storage.sync.get({
    autoChannels: [],
    autoFollowed: false,
    leftOut: [],
    channelRules: {},
    autoDownloads: 'all',
  });
  const { autoChannels: own, autoFollowed } = settings;
  const { autoState, followedChannels } = await api.storage.local.get({
    autoState: { vods: {}, channels: {} },
    followedChannels: null,
  });
  const followed = autoFollowed ? followedTaken(settings, followedChannels && followedChannels.logins) : [];
  const autoChannels = [...new Set(own.concat(followed))];
  const paused = autoChannels.filter((c) => isPaused(settings, c)).length;
  const problems = [];
  const notes = [];
  if (autoFollowed && followedChannels && followedChannels.error)
    problems.push(`channels you follow: ${followedChannels.error}`);
  const lines = [
    `- Auto-save: ${autoChannels.length} channel(s)${paused ? `, ${paused} paused` : ''}` +
      (autoFollowed
        ? ` (${own.length} added by hand, ${followed.length} followed, ${settings.leftOut.length} left out)`
        : '') +
      (settings.autoDownloads === 'small' ? ', small files only' : '') +
      (autoState.lastRun ? `, last run ${new Date(autoState.lastRun).toISOString()}` : ', never run'),
  ];
  for (const login of autoChannels) {
    const ch = (autoState.channels || {})[login] || {};
    if (ch.error) problems.push(`auto-save ${login}: ${ch.error}`);
  }
  const subOnly = new Set(),
    tnsFailed = new Set(),
    tnsOld = new Set();
  for (const [id, v] of Object.entries(autoState.vods || {})) {
    if (!autoChannels.includes(v.channel)) continue;
    if (v.error && /subscriber-only/i.test(v.error))
      (/loads its code from the web/.test(v.error)
        ? tnsOld
        : /TwitchNoSub is installed/.test(v.error)
          ? tnsFailed
          : subOnly
      ).add(v.channel);
    else if (v.error) problems.push(`auto-save VOD ${id} (${v.channel}): ${v.error}`);
    if (v.lastRun)
      lines.push(
        `  - VOD ${id} (${v.channel}): ${v.saved || 0}/${v.restorable || 0} saved of ${v.muted || 0} muted${v.tooBig ? `, ${v.tooBig} only in big files` : ''}${v.error ? ', error: ' + v.error : ''}${v.limitReached ? ', limit reached' : ''}`,
      );
  }
  if (subOnly.size)
    notes.push(`subscriber-only VODs can't be auto-saved without a subscription or TwitchNoSub (${namesOf(subOnly)})`);
  if (tnsOld.size)
    notes.push(
      `TwitchNoSub is installed, but its version for Chrome loads its code from the web, which auto-save won't run: use its newer code from github.com/besuper/TwitchNoSub to auto-save subscriber-only VODs (${namesOf(tnsOld)})`,
    );
  if (tnsFailed.size) notes.push(`TwitchNoSub could not open some subscriber-only VODs (${namesOf(tnsFailed)})`);
  if (autoState.note) problems.push(autoState.note);
  return { lines, problems, notes };
}

/** How many names the status box shows. */
const SHOWN = 5;
/** "a, b, c and 12 more": the status box stays short. */
function namesOf(set) {
  const all = [...set];
  return all.length > SHOWN ? `${all.slice(0, SHOWN).join(', ')} and ${all.length - SHOWN} more` : all.join(', ');
}

/** The page's report (from a Twitch tab) and the auto-save part, merged: { text, problems, notes, noTab }. */
async function selfCheck() {
  const [page, auto] = await Promise.all([askBackground('diag', null, false), autoSaveReport()]);
  const problems = [
    ...(page && page.noAccess ? ["the extension isn't allowed on twitch.tv (click Allow at the top)"] : []),
    ...((page && page.problems) || []),
    ...auto.problems,
  ];
  let text =
    page && page.text
      ? page.text
      : `### VOD Unmuter diagnostic report\n- ${page && page.noAccess ? 'No access to twitch.tv (host permission not granted)' : page && page.noTab ? 'No Twitch tab open' : "Couldn't reach the Twitch page"}`;
  text = text.replace('\n\n```', '\n' + auto.lines.join('\n') + '\n\n```');
  if (!text.includes('```')) text += '\n' + auto.lines.join('\n');
  return { text, problems, notes: [...((page && page.notes) || []), ...auto.notes], noTab: page && page.noTab };
}

/** Fills the Help tab's status box. */
export async function showStatus() {
  const { problems, notes, noTab } = await selfCheck();
  const box = $('status');
  box.className = 'status-box' + (problems.length ? ' bad' : '');
  box.textContent = problems.length
    ? `Status: ${problems.length} problem${problems.length > 1 ? 's' : ''}: ${problems.join('; ')}`
    : `Status: OK${noTab ? ' (open a Twitch tab for a full check)' : ''}` +
      (notes.length ? `. Note: ${notes.join('; ')}` : '');
  const dot = $('statusDot');
  dot.className = 'status-dot ' + (problems.length ? 'bad' : 'ok');
  dot.title = problems.length ? `${problems.length} problem(s): open Help` : 'Status: OK';
  dot.setAttribute('aria-label', dot.title);
}

// Dev version only (a temporary or unpacked install): the Dev page.
api.storage.local
  .get({ devInstall: false })
  .then(({ devInstall }) => {
    $('devRow').hidden = !devInstall;
  })
  .catch(() => {});
$('openDev').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('pages/dev/dev.html') });
  window.close();
});

$('copyDiag').addEventListener('click', async () => {
  const b = $('copyDiag');
  b.textContent = 'Preparing…';
  const { text } = await selfCheck();
  try {
    await navigator.clipboard.writeText(text);
    b.textContent = 'Copied ✓';
  } catch (e) {
    b.textContent = "Couldn't copy";
  }
  setTimeout(() => {
    b.textContent = 'Copy report';
  }, 3000);
});
