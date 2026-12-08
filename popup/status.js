// Popup: the Help tab. Self-check and diagnostic report: the page part comes
// from an open Twitch tab (the player, saved audio), the auto-save
// part from here.
import { $, api, ask } from './shared.js';

async function autoSaveReport() {
  const { autoChannels: own, autoFollowed } = await api.storage.sync.get({ autoChannels: [], autoFollowed: false });
  const { autoState, followedChannels } = await api.storage.local.get({ autoState: { vods: {}, channels: {} }, followedChannels: null });
  const followed = autoFollowed ? ((followedChannels && followedChannels.logins) || []) : [];
  const autoChannels = [...new Set(own.concat(followed))];
  const problems = [];
  const notes = [];
  if (autoFollowed && followedChannels && followedChannels.error) problems.push(`channels you follow: ${followedChannels.error}`);
  const lines = [`- Auto-save: ${autoChannels.length} channel(s)` + (autoFollowed ? ` (${own.length} added by hand, ${followed.length} followed)` : '') +
    (autoState.lastRun ? `, last run ${new Date(autoState.lastRun).toISOString()}` : ', never run')];
  for (const login of autoChannels) {
    const ch = (autoState.channels || {})[login] || {};
    if (ch.error) problems.push(`auto-save ${login}: ${ch.error}`);
  }
  for (const [id, v] of Object.entries(autoState.vods || {})) {
    if (!autoChannels.includes(v.channel)) continue; // channel removed since
    // Subscriber-only without a subscription is expected: a note, not a problem.
    if (v.error && /subscriber-only/i.test(v.error)) notes.push(`${v.channel}'s latest VOD is subscriber-only: it can't be auto-saved without a subscription or TwitchNoSub${/TwitchNoSub is installed/.test(v.error) ? ' (TwitchNoSub is installed but could not open it)' : ''}`);
    else if (v.error) problems.push(`auto-save VOD ${id} (${v.channel}): ${v.error}`);
    if (v.lastRun) lines.push(`  - VOD ${id} (${v.channel}): ${v.saved || 0}/${v.restorable || 0} saved of ${v.muted || 0} muted${v.error ? ', error: ' + v.error : ''}${v.limitReached ? ', limit reached' : ''}`);
  }
  if (autoState.note) problems.push(autoState.note);
  return { lines, problems, notes };
}

async function selfCheck() {
  const [page, auto] = await Promise.all([ask('diag', null, false), autoSaveReport()]);
  const problems = [...(page && page.noAccess ? ['the extension isn\'t allowed on twitch.tv (click Allow at the top)'] : []), ...((page && page.problems) || []), ...auto.problems];
  let text = page && page.text ? page.text : `### VOD Unmuter diagnostic report\n- ${page && page.noAccess ? 'No access to twitch.tv (host permission not granted)' : page && page.noTab ? 'No Twitch tab open' : 'Couldn\'t reach the Twitch page'}`;
  text = text.replace('\n\n```', '\n' + auto.lines.join('\n') + '\n\n```');
  if (!text.includes('```')) text += '\n' + auto.lines.join('\n');
  return { text, problems, notes: [...((page && page.notes) || []), ...auto.notes], noTab: page && page.noTab };
}

export async function showStatus() {
  const { problems, notes, noTab } = await selfCheck();
  const box = $('status');
  box.className = 'status-box' + (problems.length ? ' bad' : '');
  box.textContent = problems.length
    ? `Status: ${problems.length} problem${problems.length > 1 ? 's' : ''}: ${problems.join('; ')}`
    : `Status: OK${noTab ? ' (open a Twitch tab for a full check)' : ''}` + (notes.length ? `. Note: ${notes.join('; ')}` : '');
  const dot = $('statusDot');
  dot.className = 'status-dot ' + (problems.length ? 'bad' : 'ok');
  dot.title = problems.length ? `${problems.length} problem(s): open Help` : 'Status: OK';
  dot.setAttribute('aria-label', dot.title);
}

// Dev version only (a temporary or unpacked install): the Dev page.
api.storage.local.get({ devInstall: false }).then(({ devInstall }) => { $('devRow').hidden = !devInstall; }).catch(() => {});
$('openDev').addEventListener('click', () => { api.tabs.create({ url: api.runtime.getURL('popup/dev.html') }); window.close(); });

$('copyDiag').addEventListener('click', async () => {
  const b = $('copyDiag');
  b.textContent = 'Preparing…';
  const { text } = await selfCheck();
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copied ✓'; } catch (e) { b.textContent = 'Couldn\'t copy'; }
  setTimeout(() => { b.textContent = 'Copy report'; }, 3000);
});
