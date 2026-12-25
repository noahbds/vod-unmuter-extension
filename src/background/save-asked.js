// Background: saves the VODs the viewer asks for in the menu, from their link
// or with "Try again", whatever their channel, auto-saved or not.
import { DEFAULTS } from '../common/settings-defaults.js';
import { GQL_MAX_FIELDS, gqlJson } from '../common/twitch-names.js';
import { api, log, updateState } from './background-state.js';
import { check } from './auto-save-run.js';
import { mutedSecondsOf } from './channel-vods.js';
import { noteWanted } from './leave-alone.js';

/** The most VODs asked for at once: one request to Twitch. */
const MOST = GQL_MAX_FIELDS;

/** Twitch's details of these VODs, in the same order (null: not found). */
async function detailsOf(ids) {
  const fields = ids.map(
    (id, i) =>
      `v${i}: video(id: ${JSON.stringify(id)}) { id title createdAt lengthSeconds status owner { login } muteInfo { mutedSegmentConnection { nodes { offset duration } } } }`,
  );
  const reply = await gqlJson(`query {\n${fields.join('\n')}\n}`);
  if (!reply || !reply.data) throw new Error('Twitch did not say');
  return ids.map((_, i) => reply.data['v' + i] || null);
}

/**
 * Marks these VODs as asked for (`asked` in autoState.vods: every run takes
 * them until one gives a result, auto-save-run.js) and starts a run for them.
 * Resolves once it is handed to a Twitch tab: { ok, vods: [{ title,
 * channel }], run (auto-save-run.js) } or { error }.
 */
export async function saveVods(vodIds) {
  const ids = [...new Set((Array.isArray(vodIds) ? vodIds : []).map(String))]
    .filter((id) => /^\d{1,20}$/.test(id))
    .slice(0, MOST);
  if (!ids.length) return { error: 'No VOD to save.' };
  const { saveAudio } = await api.storage.sync.get(DEFAULTS);
  if (!saveAudio) return { error: 'Turn on "Save audio for later" in Settings first.' };
  let videos;
  try {
    videos = (await detailsOf(ids)).filter(Boolean);
  } catch (e) {
    return { error: `Twitch didn't answer (${(e && e.message) || e}). Try again in a moment.` };
  }
  if (!videos.length) return { error: 'Twitch has no such VOD: it may be deleted.' };
  for (const v of videos) await noteWanted(v.id);
  await updateState((state) => {
    for (const v of videos) {
      const live = v.status === 'RECORDING';
      const rec = state.vods[v.id] || (state.vods[v.id] = {});
      Object.assign(rec, {
        channel: (v.owner && v.owner.login) || rec.channel || '',
        createdAt: v.createdAt,
        title: v.title || '',
        live,
        endedAt: live ? null : new Date(v.createdAt).getTime() + (Number(v.lengthSeconds) || 0) * 1000,
        length: v.lengthSeconds,
        asked: true,
        done: false,
        skip: null,
        error: null,
        retryAfter: 0,
        mutedSeconds: mutedSecondsOf(v),
        runMutedSeconds: mutedSecondsOf(v),
      });
    }
  });
  log('info', `auto-save: asked in the menu to save ${videos.map((v) => `VOD ${v.id}`).join(', ')}`);
  const run = await check(true, 'asked', []);
  return {
    ok: true,
    vods: videos.map((v) => ({ title: v.title || '', channel: (v.owner && v.owner.login) || '' })),
    run,
  };
}
