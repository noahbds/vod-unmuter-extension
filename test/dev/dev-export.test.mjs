// The Dev page's export (src/pages/dev/data/export.js, src/pages/dev/kit/zip.js): a ZIP with a
// folder per VOD and a JSON file per trace stage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { crc32, makeZip } from '../../src/pages/dev/kit/zip.js';
import { exportFiles, vodFolders } from '../../src/pages/dev/data/export.js';

// Reads a ZIP back from its central directory: name -> text.
function unzip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const end = buf.length - 22;
  assert.equal(dv.getUint32(end, true), 0x06054b50, 'end record');
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50);
    const method = dv.getUint16(p + 10, true),
      crc = dv.getUint32(p + 16, true),
      size = dv.getUint32(p + 20, true),
      raw = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true),
      local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    assert.equal(dv.getUint32(local, true), 0x04034b50, `${name}: local header`);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const body = buf.subarray(start, start + size);
    const bytes = method === 8 ? new Uint8Array(inflateRawSync(body)) : body;
    assert.equal(bytes.length, raw, `${name}: size`);
    assert.equal(crc32(bytes), crc, `${name}: CRC`);
    out.set(name, new TextDecoder().decode(bytes));
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return out;
}

test('zip: files and folders come back exactly, deflated or stored', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926, 'CRC-32 check value');
  const big = 'x'.repeat(50000);
  const zip = await makeZip([
    { name: 'a/b/big.json', data: big },
    { name: 'a/tiny.txt', data: 'é' },
    { name: 'bin', data: new Uint8Array([0, 255, 7]) },
  ]);
  const files = unzip(zip);
  assert.deepEqual([...files.keys()], ['a/b/big.json', 'a/tiny.txt', 'bin']);
  assert.equal(files.get('a/b/big.json'), big);
  assert.equal(files.get('a/tiny.txt'), 'é');
  assert.ok(zip.length < 2000, 'repetitive text is deflated');
});

const T0 = Date.UTC(2026, 11, 8, 12);
const tr = (stage, vod, seg, text, data, i = 0) =>
  Object.assign(
    { t: T0 + i, where: 'player', tab: 'k1', level: 'trace', stage, text, data },
    vod ? { vod, q: 'chunked' } : {},
    seg !== null ? { seg } : {},
  );
const sample = () => ({
  now: T0 + 3600e3,
  version: '2.0.2',
  userAgent: 'test',
  bg: [
    { t: T0, where: 'background', level: 'info', text: 'auto-save run' },
    {
      t: T0 + 1,
      where: 'background',
      level: 'trace',
      stage: 'auto-save',
      text: 'VOD selection',
      data: { work: ['111'] },
    },
  ],
  runs: [{ at: T0, kind: 'alarm', gap: 9 * 36e5, result: 'saving 1 VOD(s)' }],
  page: {
    lines: [{ t: T0, where: 'page', level: 'info', text: 'checking' }],
    vods: [
      {
        vod: 'f1_berlu_111_1796600000',
        vodId: '111',
        channel: 'berlu',
        title: 'A',
        streamedAt: T0 - 864e5,
        muted: 3,
        restorable: 2,
        segments: 2,
        dev: { checks: [{ at: T0, muted: 3, restorable: 2, lost: 0 }] },
      },
      { vod: 'f2_berlu_222_1796700000', vodId: '222', channel: 'berlu', streamedAt: T0 - 864e5 },
    ],
    requests: { 'https://cdn/f1_berlu_111_1796600000/': { kinds: { check: { 200: 2 } } } },
  },
  traces: [
    tr('playlist', 'f1_berlu_111_1796600000', null, 'quality playlist read', { muted: 3 }, 1),
    tr('check', 'f1_berlu_111_1796600000', 7, 'part 7: restorable', { asked: [] }, 2),
    tr('check', 'f1_berlu_111_1796600000', 8, 'part 8: deleted everywhere', {}, 3),
    tr('play', 'f1_berlu_111_1796600000', 7, 'part 7: spliced', { steps: [{ step: 'splice', ok: true }] }, 4),
    tr('play', 'f2_berlu_222_1796700000', 1, 'part 1: muted', {}, 5),
    tr('limit', null, null, 'checks: 16 → 8 at a time', { from: 16, to: 8 }, 6),
  ],
});

test('export: a folder per VOD, a JSON file per stage, logs and runs apart', async () => {
  const files = unzip(await makeZip(exportFiles(sample())));
  const root = [...files.keys()][0].split('/')[0] + '/';
  assert.match(root, /^vod-unmuter-dev-2026-12-08-13-00\/$/);
  const names = [...files.keys()].map((n) => n.slice(root.length)).sort();
  assert.deepEqual(names, [
    'README.txt',
    'ai-summary.md',
    'background/auto-save.json',
    'background/channels.json',
    'background/history.json',
    'background/log.json',
    'background/log.txt',
    'background/runs-detailed.json',
    'background/runs.json',
    'background/state.json',
    'other/limit.json',
    'overview.json',
    'overview.txt',
    'page/log.json',
    'page/log.txt',
    'page/requests.json',
    'page/saved.json',
    'page/stats.json',
    'page/tools.json',
    'report.html',
    'summary.json',
    'tables/archive.csv',
    'tables/channels.csv',
    'tables/checks.csv',
    'tables/days.csv',
    'tables/encoder-restarts.csv',
    'tables/files-asked.csv',
    'tables/left-alone.csv',
    'tables/parts.csv',
    'tables/playback.csv',
    'tables/race.csv',
    'tables/requests.csv',
    'tables/runs.csv',
    'tables/vods.csv',
    ...['check.json', 'parts.json', 'play.json', 'playlist.json', 'test.vodtest', 'timeline.json', 'vod.json'].map(
      (f) => 'vods/berlu_2026-12-07_111/' + f,
    ),
    ...['play.json', 'timeline.json', 'vod.json'].map((f) => 'vods/berlu_2026-12-07_222/' + f),
  ]);
  const get = (n) => files.get(root + n);
  const checks = JSON.parse(get('vods/berlu_2026-12-07_111/check.json'));
  assert.deepEqual(
    checks.map((c) => [c.part, c.text, c.quality, c.time]),
    [
      [7, 'part 7: restorable', 'chunked', '2026-12-08 12:00:00.002'],
      [8, 'part 8: deleted everywhere', 'chunked', '2026-12-08 12:00:00.003'],
    ],
  );
  assert.equal(get('vods/berlu_2026-12-07_111/check.json').split('\n').length, 5, 'one entry per line');
  const vod = JSON.parse(get('vods/berlu_2026-12-07_111/vod.json'));
  assert.equal(vod.checks.length, 1);
  assert.deepEqual(vod.traces, { playlist: 1, check: 2, play: 1 });
  assert.deepEqual(vod.requests, { kinds: { check: { 200: 2 } } });
  assert.deepEqual(JSON.parse(get('other/limit.json'))[0].data, { from: 16, to: 8 });
  assert.deepEqual(JSON.parse(get('background/auto-save.json'))[0].data, { work: ['111'] });
  assert.match(get('background/log.txt'), /auto-save run/);
  assert.doesNotMatch(get('background/log.txt'), /VOD selection/, 'traces are not in the log');
  assert.equal(JSON.parse(get('background/runs.json'))[0].gap, 9 * 36e5);
  assert.equal(JSON.parse(get('summary.json')).counts.pageTraces, 6);
});

test('export: VOD folders are unique and safe file names', () => {
  const f = vodFolders(
    ['k1', 'k2', 'k3', 'a/b'],
    [
      { vod: 'k1', channel: 'x', vodId: '9', streamedAt: T0 },
      { vod: 'k2', channel: 'x', vodId: '9', streamedAt: T0 },
      { vod: 'k3', channel: 'bad:/name?' },
    ],
  );
  assert.equal(f.get('k1'), 'x_2026-12-08_9');
  assert.equal(f.get('k2'), 'x_2026-12-08_9_k2');
  assert.equal(f.get('k3'), 'bad-name-');
  assert.equal(f.get('a/b'), 'a-b');
});

// Seen in a real export: traces kept before the fix held the viewer's IP
// (also inside a truncated trace, where the JSON is escaped twice).
test('export: the IP, serving id and country are blanked, however escaped', async () => {
  const tags = [
    '#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="2a01:e0a::1"',
    '#EXT-X-SESSION-DATA:DATA-ID="SERVING-ID",VALUE="1ab3"',
    '#EXT-X-SESSION-DATA:DATA-ID="ORIGIN",VALUE="s3"',
  ];
  const d = sample();
  d.traces.push(
    tr('playlist', null, null, 'master', { tags }, 7),
    tr('playlist', null, null, 'master', { truncated: true, json: JSON.stringify({ tags }) }, 8),
  );
  const files = unzip(await makeZip(exportFiles(d)));
  const all = [...files.values()].join('\n');
  assert.ok(!all.includes('2a01:e0a') && !all.includes('1ab3'), 'nothing left');
  assert.ok(all.includes('s3'), 'other session data kept');
  const other = [...files].find(([n]) => n.endsWith('other/playlist.json'))[1];
  const rows = JSON.parse(other);
  assert.equal(rows[0].data.tags[0], '#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="…"');
  assert.match(JSON.parse(rows[1].data.json).tags[1], /SERVING-ID",VALUE="…"/);
});

test('export: a VOD never checked gets channel_day_id from its Twitch folder name and master playlist', async () => {
  const key = 'f20833d00b086ba3aa62_fil_drong_318599670756_1796733300';
  assert.deepEqual(
    [...vodFolders([key], [], new Map([[key, '2952831902']]))],
    [[key, 'fil_drong_2026-12-08_2952831902']],
  );
  assert.deepEqual([...vodFolders([key], [])], [[key, 'fil_drong_2026-12-08']], 'no master trace: no id');
});

test("export: the mute watch's timelines, apart and in each VOD's vod.json", async () => {
  const d = sample();
  const end = T0 - 30 * 6e4;
  d.muteWatch = {
    111: {
      vodId: '111',
      channel: 'berlu',
      firstSeenAt: T0 - 36e5,
      lastAt: T0,
      live: false,
      endedAt: end,
      endSeenAt: end + 6e4,
      events: [
        { at: T0 - 36e5, prevAt: null, live: true, mutedSec: 0 },
        { at: end + 6e4, prevAt: end - 6e4, live: false, mutedSec: 0 },
        { at: end + 18 * 6e4, prevAt: end + 16 * 6e4, live: false, mutedSec: 540 },
      ],
      checks: [
        {
          at: end + 19 * 6e4,
          mutedSec: 540,
          result: 'saving 1 VOD(s)',
          minutesAfterEnd: 19,
          outcome: {
            at: end + 20 * 6e4,
            ok: true,
            muted: 54,
            restorable: 40,
            deleted: 14,
            saved: 40,
            minutesAfterEnd: 20,
            minutesAfterMuted: 2,
          },
        },
      ],
      results: [
        {
          at: end + 20 * 6e4,
          ok: true,
          muted: 54,
          restorable: 40,
          deleted: 14,
          saved: 40,
          minutesAfterEnd: 20,
          minutesAfterMuted: 2,
        },
      ],
    },
  };
  d.muteWatch[222] = {
    vodId: '222',
    channel: 'berlu',
    firstSeenAt: T0,
    lastAt: T0,
    live: false,
    endedAt: T0 - 77 * 6e4,
    events: [{ at: T0, prevAt: null, live: false, mutedSec: 1440 }],
    checks: [],
  };
  const files = unzip(await makeZip(exportFiles(d)));
  const root = [...files.keys()][0].split('/')[0] + '/';
  const seenLate = files
    .get(root + 'background/mute-timeline.json')
    .split('\n')
    .map((l) => l.replace(/,$/, ''))
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l))
    .find((x) => x.vodId === '222');
  assert.equal(seenLate.firstMutedAtFirstLook, true, 'muted before the first look: when is not known');
  assert.equal(seenLate.firstMutedWindowMinutes, null);
  const lines = files
    .get(root + 'background/mute-timeline.json')
    .trim()
    .split('\n')
    .filter((l) => l.startsWith('{'));
  const m = lines.map((l) => JSON.parse(l.replace(/,$/, ''))).find((x) => x.vodId === '111');
  assert.equal(m.firstMutedMinutesAfterEnd, 18);
  assert.equal(m.firstMutedWindowMinutes, 2, 'it happened within the 2 minutes before');
  assert.equal(m.firstMutedAtFirstLook, false);
  assert.equal(m.events[2].minutesAfterEnd, 18);
  assert.equal(m.events[0].minutesAfterEnd, null, 'live: no "after the end"');
  assert.equal(m.checks[0].result, 'saving 1 VOD(s)');
  assert.deepEqual([m.checks[0].found.deleted, m.checks[0].found.minutesAfterMuted], [14, 2], 'what the check found');
  assert.equal(m.results.length, 1);
  const vodJson = JSON.parse(
    [...files].find(([n]) => n.endsWith('/vod.json') && n.includes('berlu_') && n.includes('111'))[1],
  );
  assert.equal(vodJson.muteTimeline.firstMutedMinutesAfterEnd, 18);
  assert.equal(JSON.parse(files.get(root + 'summary.json')).counts.muteWatched, 2);
  assert.ok(files.get(root + 'README.txt').includes('mute-timeline.json'));
});
