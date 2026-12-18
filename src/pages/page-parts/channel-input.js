// Shared by src/pages/menu/menu.js and src/pages/welcome/welcome.js: parses one or more Twitch
// channel inputs ("name", "@name", twitch.tv links, or comma/newline lists),
// and checks them in one batched GQL request.
import { gql, isTwitchLogin } from '../../common/twitch-names.js';
import { VU_AUTO_CHECK_NOW } from '../../common/messages.js';

// twitch.tv pages whose address starts with a word that isn't a channel
// (a pasted VOD link, twitch.tv/videos/123, names no channel).
const NOT_CHANNELS = new Set(['videos', 'directory', 'moderator', 'settings', 'subscriptions', 'inventory', 'wallet', 'drops',
  'search', 'downloads', 'jobs', 'turbo', 'prime', 'friends', 'messages', 'payments', 'popout', 'embed', 'p', 'u']);

export function parseChannelLogin(raw) {
  const text = String(raw || '').trim();
  const login = (text.match(/twitch\.tv\/([A-Za-z0-9_]+)/) || [null, text.replace(/^@/, '')])[1].toLowerCase();
  return isTwitchLogin(login) && !NOT_CHANNELS.has(login) ? login : null;
}

export function parseChannelLogins(raw) {
  const tokens = String(raw || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const valid = [];
  const invalid = [];
  for (const tok of tokens) {
    const login = parseChannelLogin(tok);
    if (!login) invalid.push(tok);
    else if (!valid.includes(login)) valid.push(login);
  }
  return { valid, invalid };
}

export async function checkTwitchChannels(logins) {
  if (!logins.length) return { found: [], missing: [] };
  try {
    const query = 'query {\n' + logins.map((l, i) => `u${i}: user(login: ${JSON.stringify(l)}) { login }`).join('\n') + '\n}';
    const r = await gql(query).then((x) => x.json());
    if (!r || !r.data) return { found: logins, missing: [] };
    const found = [], missing = [];
    logins.forEach((l, i) => (r.data['u' + i] ? found : missing).push(l));
    return { found, missing };
  } catch (e) {
    return { found: logins, missing: [] }; // offline: add them anyway
  }
}

export function bindChannelForm({ api, form, input, error, onAdded }) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const { valid, invalid } = parseChannelLogins(input.value);
    if (!valid.length) {
      error.textContent = 'That doesn\'t look like a Twitch channel name.';
      error.hidden = false;
      return;
    }
    const { found, missing } = await checkTwitchChannels(valid);
    if (found.length) {
      const { autoChannels } = await api.storage.sync.get({ autoChannels: [] });
      const merged = [...new Set(autoChannels.concat(found))];
      if (merged.length !== autoChannels.length) await api.storage.sync.set({ autoChannels: merged });
      if (onAdded) onAdded(found[0]);
      api.runtime.sendMessage({ vu: VU_AUTO_CHECK_NOW }).catch(() => {});
    }
    if (missing.length || invalid.length) {
      const bad = missing.concat(invalid);
      error.textContent = bad.length === 1 ? `No Twitch channel called "${bad[0]}".` : `Not found on Twitch: ${bad.join(', ')}.`;
      error.hidden = false;
      if (found.length) input.value = bad.join(', ');
      return;
    }
    input.value = '';
  });
}
