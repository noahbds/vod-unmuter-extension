// The export's report.html: the problems, totals and main graphs in one file
// that opens in any browser, without the extension. No script, nothing
// loaded from anywhere; every text in it is escaped. (Also used without a
// browser: it only makes text.)
import { channels, KEEPS } from '../../../dev/analysis/findings/channels.js';
import { findings, totals } from '../../../dev/analysis/findings/rules.js';
import { RESULTS, vodList } from '../../../dev/analysis/findings/vods.js';
import { span } from '../../../dev/analysis/findings/words.js';
import { CAUSES, groupProblems, lossCauses, madeOf, offTime } from '../../../dev/analysis/causes.js';
import { archiveOf } from '../../../dev/analysis/archive.js';
import { perDay } from '../../../dev/analysis/lifespan.js';
import { wasteOf } from '../../../dev/analysis/waste.js';
import { browserOf } from '../../../dev/analysis/report.js';

/** Text escaped for HTML. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** A count, and a size in MB or GB. */
const n = (x) => Number(x || 0).toLocaleString('en'),
  mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${((b || 0) / 1e6).toFixed(1)} MB`);
/** A time as "2026-12-14 18:00", or ''. */
const at = (t) => (t ? new Date(t).toISOString().replace('T', ' ').slice(0, 16) : '');
/** Rows as an HTML table: `cols` is [[title, value of a row, numeric]]. */
const table = (cols, rows) =>
  `<div class="scroll"><table><thead><tr>${cols.map(([t, , c]) => `<th${c ? ' class="num"' : ''}>${esc(t)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map(([, f, c]) => `<td${c ? ' class="num"' : ''}>${esc(f(r))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
/** [label, value] rows as HTML bars. */
const bars = (rows) => {
  const most = Math.max(1, ...rows.map((r) => r[1]));
  return `<div class="bars">${rows.map(([label, v, text]) => `<span>${esc(label)}</span><span class="track"><i style="width:${((100 * v) / most).toFixed(1)}%"></i></span><span class="num">${esc(text)}</span>`).join('')}</div>`;
};

const CSS = `:root{color-scheme:light dark;--bg:light-dark(#fff,#18181b);--fg:light-dark(#18181b,#efeff1);--muted:light-dark(#63636e,#adadb8);--line:light-dark(#e2e2e6,#34343a);--field:light-dark(#f4f4f5,#26262c);--s1:light-dark(#257de0,#338ced);--s2:light-dark(#f47230,#e76624);--other:light-dark(#b9b9c2,#5d5d68);--bad:light-dark(#b91c1c,#ff8f8f);--warn:light-dark(#92400e,#fbbf24)}
*{box-sizing:border-box}body{margin:0 auto;max-width:1100px;padding:20px;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}h1{font-size:20px;margin:0}h2{font-size:16px;margin:28px 0 8px}p{max-width:80ch}.muted{color:var(--muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;margin:16px 0}.cards div{background:var(--field);border-radius:8px;padding:10px 12px}.cards b{display:block;font-size:19px}.cards small,.cards span{color:var(--muted)}
.note{white-space:pre-wrap;overflow-wrap:anywhere;border-left:3px solid var(--s1);padding:4px 12px;margin:12px 0}ul{padding:0;list-style:none}li{border-bottom:1px solid var(--line);padding:7px 0;overflow-wrap:anywhere}li b.l3{color:var(--bad)}li b.l2{color:var(--warn)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:4px 10px 4px 0;border-bottom:1px solid var(--line);vertical-align:top}.num{text-align:right;font-variant-numeric:tabular-nums}
.bars{display:grid;grid-template-columns:minmax(6em,max-content) 1fr max-content;gap:5px 12px;align-items:center}.track{height:12px}.track i{display:block;height:100%;background:var(--s1);border-radius:0 3px 3px 0}
.days{display:flex;align-items:flex-end;gap:2px;height:120px;border-bottom:1px solid var(--line);max-width:700px}.days span{flex:1;max-width:30px;height:100%;display:flex;flex-direction:column;justify-content:flex-end;gap:2px}.days i{display:block}.c1{background:var(--s1)}.c2{background:var(--s2)}.c3{background:var(--other)}.key i{display:inline-block;width:10px;height:10px;margin:0 5px 0 14px;border-radius:2px}`;

/** d: the log (dev-parts.js fields), with `note`. */
export function reportPage(d) {
  const t = totals(d),
    vods = vodList(d),
    list = groupProblems(findings(d), d),
    records = archiveOf(d, vods),
    causes = lossCauses(records, offTime(d)),
    days = perDay(records, d.now - 30 * 864e5),
    waste = wasteOf(d.stats),
    most = Math.max(1, ...days.map((x) => x.saved + x.lost + x.gone));
  const mutedVods = vods
      .filter((v) => v.muted || v.savedParts)
      .sort((a, b) => (b.endedAt || b.last || 0) - (a.endedAt || a.last || 0)),
    card = (label, value, sub) => `<div><span>${esc(label)}</span><b>${esc(value)}</b><small>${esc(sub)}</small></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>VOD Unmuter report, ${at(d.now)}</title><style>${CSS}</style></head><body>
<h1>VOD Unmuter ${esc(d.version)}</h1><p class="muted">${esc(browserOf(d.userAgent))}. Made ${at(d.now)} UTC. Every time here is UTC.</p>${d.note ? `<div class="note">${esc(d.note)}</div>` : ''}
<div class="cards">${card('Saved', `${n(t.saved.parts)} parts`, `${n(t.saved.vods)} VODs, ${mb(t.saved.bytes)}`)}${card('Muted', `${n(t.sound.muted)} parts`, `${n(t.sound.goneFirst)} gone before the first check`)}${card('Lost between two checks', n(t.sound.lost), 'parts')}${card('Requests', n(t.requests), `half under ${span(t.ms.median) || '?'}`)}${card('Downloaded', mb(t.bytes), `${waste.asked ? Math.round((100 * waste.found) / waste.asked) : 0}% of the files asked for were found`)}</div>
<h2>Problems</h2>${list.length ? `<ul>${list.map((f) => `<li><b class="l${f.level}">${{ 3: 'Serious', 2: 'Look', 1: 'Note' }[f.level]}</b> <b>${esc(f.title)}</b> ${esc(f.items ? `${f.items.length} problems: ${madeOf(f.items)}` : f.text)} <span class="muted">${at(f.at)}</span></li>`).join('')}</ul>` : '<p>None found.</p>'}
${causes.length ? `<h2>Why sound was lost</h2>${bars(causes.map((c) => [CAUSES[c.cause], c.parts, `${n(c.parts)} parts, ${c.n} VOD(s)`]))}` : ''}
${
  days.length
    ? `<h2>Saved and lost, by day</h2><p class="key"><i class="c1"></i>Saved<i class="c2"></i>Lost between two checks<i class="c3"></i>Gone before the first check</p><div class="days">${days
        .map(
          (x) =>
            `<span title="${new Date(x.day).toISOString().slice(0, 10)}: ${x.saved} saved, ${x.lost} lost, ${x.gone} gone before the first check">${[
              ['c3', x.gone],
              ['c2', x.lost],
              ['c1', x.saved],
            ]
              .filter(([, v]) => v)
              .map(([c, v]) => `<i class="${c}" style="height:${((100 * v) / most).toFixed(1)}%"></i>`)
              .join('')}</span>`,
        )
        .join('')}</div>${table(
        [
          ['Day', (x) => new Date(x.day).toISOString().slice(0, 10)],
          ['Saved', (x) => n(x.saved), 1],
          ['Lost', (x) => n(x.lost), 1],
          ['Gone first', (x) => n(x.gone), 1],
        ],
        days.filter((x) => x.saved + x.lost + x.gone),
      )}`
    : ''
}
<h2>VODs with something muted</h2>${table(
    [
      ['Ended', (v) => at(v.endedAt)],
      ['Channel', (v) => v.channel],
      ['Title', (v) => v.title],
      ['Result', (v) => RESULTS[v.result]],
      ['Muted', (v) => n(v.muted), 1],
      ['Saved', (v) => n(v.savedParts), 1],
      ['Gone first', (v) => n(v.goneFirst), 1],
      ['Lost', (v) => n(v.lost), 1],
    ],
    mutedVods.slice(0, 300),
  )}
<h2>Channels</h2>${table(
    [
      ['Channel', (c) => c.name],
      ['Its sound', (c) => KEEPS[c.keeps]],
      ['VODs', (c) => n(c.vods), 1],
      ['Muted', (c) => n(c.muted), 1],
      ['Saved', (c) => n(c.saved), 1],
      ['Gone first', (c) => n(c.goneFirst), 1],
      ['Downloaded', (c) => mb(c.bytes), 1],
    ],
    channels(d)
      .sort((a, b) => b.muted - a.muted)
      .slice(0, 100),
  )}
<h2>Files asked for</h2>${table(
    [
      ['File', (r) => r.name],
      ['Asked', (r) => n(r.asked), 1],
      ['Found', (r) => n(r.found), 1],
      ['Share', (r) => `${Math.round(100 * r.share)}%`, 1],
    ],
    waste.by.file
      .slice()
      .sort((a, b) => b.asked - a.asked)
      .slice(0, 40),
  )}
</body></html>
`;
}
