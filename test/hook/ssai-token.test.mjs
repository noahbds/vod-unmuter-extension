import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv } from '../helpers/env.mjs';

setupHookEnv({ page: false });
const { bestToken, cookieAuth } = await import('../../src/hook/player/ssai-token.js');

const tok = (ssai, res) => ({
  value: JSON.stringify({ vod_ssai_options: { enabled: ssai }, maximum_resolution: res }),
  signature: 's',
});

test('the SSAI fallback asks with the login (1440p allowed), anonymously only when that fails or has SSAI', async () => {
  const asked = [];
  const twitch = (answers) => async (auth) => {
    asked.push(auth ? 'login' : 'anon');
    return answers[auth ? 'login' : 'anon'];
  };
  let r = await bestToken(twitch({ login: { status: 200, tok: tok(false, 'QUAD_HD') } }), 'abcdefghij0123456789');
  assert.equal(r.how, 'login');
  assert.match(r.tok.value, /QUAD_HD/);
  assert.deepEqual(asked.splice(0), ['login']);
  r = await bestToken(
    twitch({ login: { status: 200, tok: tok(true, 'QUAD_HD') }, anon: { status: 200, tok: tok(false, 'FULL_HD') } }),
    'abcdefghij0123456789',
  );
  assert.deepEqual([r.how, r.why], ['anonymous', 'ssai']);
  assert.deepEqual(asked.splice(0), ['login', 'anon']);
  r = await bestToken(
    twitch({ login: { status: 401, tok: null }, anon: { status: 200, tok: tok(false, 'FULL_HD') } }),
    'abcdefghij0123456789',
  );
  assert.deepEqual([r.how, r.why, r.status], ['anonymous', 'refused', 200]);
  r = await bestToken(twitch({ anon: { status: 200, tok: tok(false, 'FULL_HD') } }), null);
  assert.equal(r.how, 'anonymous');
  assert.equal(r.why, undefined);
});

test("the login is read from Twitch's auth-token cookie, nothing else", () => {
  assert.equal(cookieAuth('a=1; auth-token=abcdefghij0123456789; b=2'), 'abcdefghij0123456789');
  assert.equal(cookieAuth('a=1; b=2'), null);
  assert.equal(cookieAuth('auth-token='), null);
  assert.equal(cookieAuth('auth-token=bad"value;'), null);
});
