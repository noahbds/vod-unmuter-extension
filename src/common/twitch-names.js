// Shared by every part of the extension. Pure: no state. Twitch's GraphQL
// API, and channel names.

/** Twitch's public web client id (the one twitch.tv itself uses). */
export const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

/** Twitch refuses a query with more than this many root fields (400). */
export const GQL_MAX_FIELDS = 15;

/** A valid Twitch login (channel name), lowercase. */
export const isTwitchLogin = (s) => typeof s === 'string' && /^[a-z0-9_]{2,25}$/.test(s);

/**
 * Asks Twitch's GraphQL API. `token` (the viewer's "auth-token" cookie, only
 * ever sent to Twitch) is needed for subscriber-only VODs. `fetchImpl` lets the
 * hook use the page's original fetch. Resolves to the Response.
 */
export function gql(query, { variables, token, fetchImpl = fetch } = {}) {
  const headers = { 'Client-ID': CLIENT_ID };
  if (token) headers.Authorization = 'OAuth ' + token;
  return fetchImpl('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers,
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });
}

/**
 * gql(), then its JSON. Throws "Twitch answered <status> (<Twitch's reason>)"
 * when Twitch refuses.
 */
export async function gqlJson(query, options) {
  const res = await gql(query, options);
  if (!res.ok) {
    const why = await res.json().then(
      (j) => (j && (j.message || (j.errors && j.errors[0] && j.errors[0].message))) || '',
      () => '',
    );
    throw new Error('Twitch answered ' + res.status + (why ? ` (${why})` : ''));
  }
  return res.json();
}
