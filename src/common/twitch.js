// Shared by every part of the extension. Pure: no state.
//
// Twitch's GraphQL API, called with Twitch's public web client id (the one
// twitch.tv itself uses). `token` (the viewer's "auth-token" cookie, only ever
// sent to Twitch) is needed for subscriber-only VODs. `fetchImpl` lets the
// hook use the page's original fetch. Resolves to the Response.
export const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

export function gql(query, { variables, token, fetchImpl = fetch } = {}) {
  const headers = { 'Client-ID': CLIENT_ID };
  if (token) headers.Authorization = 'OAuth ' + token;
  return fetchImpl('https://gql.twitch.tv/gql', { method: 'POST', headers, body: JSON.stringify(variables ? { query, variables } : { query }) });
}
