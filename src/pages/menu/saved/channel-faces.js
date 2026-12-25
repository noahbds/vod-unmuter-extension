// Menu, Saved tab: the names and pictures of the channels with saved VODs
// (the saved list only has their logins). Kept in storage.local
// ("channelFaces": login -> { name, picture, at }), only for those channels.
import { api } from '../../page-parts/background-request.js';
import { pictureUrl } from '../../page-parts/avatar.js';
import { GQL_MAX_FIELDS, gqlJson, isTwitchLogin } from '../../../common/twitch-names.js';

/** Asked for again after this long. */
const KEEP_MS = 7 * 864e5;

/** A VOD's channel as Twitch writes it in addresses. */
const loginOf = (channel) => String(channel || '').toLowerCase();

/** What to show for a channel: { login, name, picture }. */
export function faceOf(channel, faces) {
  const login = loginOf(channel);
  const face = faces[login] || {};
  return { login, name: face.name || channel || 'Unknown channel', picture: pictureUrl(face.picture) };
}

/**
 * The channels' names and pictures: those kept, those auto-save already has,
 * then Twitch's answer for the rest. Without an answer, the logins are shown
 * and Twitch is asked again next time.
 */
export async function channelFaces(vods) {
  const { channelFaces: kept, autoState } = await api.storage.local.get({ channelFaces: {}, autoState: null });
  const known = (autoState && autoState.channels) || {};
  const now = Date.now();
  const faces = {};
  const ask = [];
  for (const login of new Set(vods.map((v) => loginOf(v.channel)).filter(isTwitchLogin))) {
    const auto = known[login];
    if (auto && auto.picture) faces[login] = { name: auto.name || login, picture: auto.picture, at: now };
    else {
      if (kept[login]) faces[login] = kept[login];
      if (!kept[login] || now - kept[login].at > KEEP_MS) ask.push(login);
    }
  }
  try {
    for (let i = 0; i < ask.length; i += GQL_MAX_FIELDS) {
      const chunk = ask.slice(i, i + GQL_MAX_FIELDS);
      const fields = chunk.map(
        (login, j) => `u${j}: user(login: ${JSON.stringify(login)}) { displayName profileImageURL(width: 70) }`,
      );
      const { data } = await gqlJson(`query {\n${fields.join('\n')}\n}`);
      if (!data) break;
      chunk.forEach((login, j) => {
        const user = data['u' + j] || {};
        faces[login] = { name: user.displayName || login, picture: user.profileImageURL || '', at: now };
      });
    }
  } catch (e) {}
  if (ask.length || Object.keys(kept).length !== Object.keys(faces).length)
    await api.storage.local.set({ channelFaces: faces });
  return faces;
}
