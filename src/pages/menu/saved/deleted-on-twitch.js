// Menu, Saved tab: which saved VODs Twitch deleted.
import { api } from '../../page-parts/background-request.js';
import { gqlJson } from '../../../common/twitch-names.js';

const sessionStore = api.storage.session || api.storage.local;
/** How long an answer is good for. */
const KEEP_MS = 15 * 60 * 1000;
/** VODs per request. */
const AT_ONCE = 25;

/**
 * Asks Twitch which of these saved VODs it deleted: a Set of their ids (kept
 * 15 minutes), or null when Twitch can't be asked.
 */
export async function deletedOnTwitch(vods) {
  const ids = [...new Set(vods.map((v) => v.vodId && String(v.vodId)).filter(Boolean))];
  if (!ids.length) return new Set();
  try {
    const { deletedVodCacheV2: kept } = await sessionStore.get({ deletedVodCacheV2: null });
    if (kept && Date.now() - kept.at < KEEP_MS && ids.every((id) => kept.checked.includes(id)))
      return new Set(kept.missing);
    const missing = [];
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const chunk = ids.slice(i, i + AT_ONCE);
      const query =
        'query {\n' + chunk.map((id, j) => `v${j}: video(id: ${JSON.stringify(id)}) { id }`).join('\n') + '\n}';
      const body = await gqlJson(query);
      if (!body || body.errors || !body.data || typeof body.data !== 'object') return null;
      chunk.forEach((id, j) => {
        if (body.data['v' + j] === null) missing.push(id);
      });
    }
    await sessionStore.set({ deletedVodCacheV2: { at: Date.now(), checked: ids, missing } });
    return new Set(missing);
  } catch (e) {
    return null;
  }
}
