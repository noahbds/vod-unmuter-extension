// Dev page: the Rules tab: problem rules of your own. Tried on the live log
// and every opened export at once, then kept (storage.local devRules) and
// looked for with the others on the Overview.
import { api } from '../../page-parts/background-request.js';
import { findings } from '../../../dev/analysis/findings/rules.js';
import { PER, ruleError, runRule } from '../../../dev/analysis/rules.js';
import { STAGES } from './log-and-trace-tab.js';
import { badge, el, fill, link, muted, num, plural, select, table, when } from '../kit/dev-ui.js';

const LEVELS = { 3: 'Serious', 2: 'Look', 1: 'Note' },
  KIND = { 3: 'bad', 2: 'warn', 1: '' },
  MOST = 60000;
const EMPTY = { id: '', title: '', level: 2, filter: {}, atLeast: 1, per: 'log', within: 0 };
let draft = EMPTY;

/** Its problems in one log: only the lines that match are read. */
export async function tryRule(rule, d) {
  const r = await d.query(Object.assign({}, rule.filter, { limit: MOST }));
  return runRule(rule, r.lines);
}
/** Kept rules, for the Overview: the answer is remembered for this log. */
export async function ownFindings(d, rules) {
  const key = JSON.stringify(rules);
  if (d.own && d.own.key === key) return d.own.list;
  const list = (
    await Promise.all(
      rules.map((r) =>
        tryRule(r, d).catch((e) => [
          {
            rule: r.id,
            title: r.title,
            about: 'Your own rule.',
            level: 1,
            at: 0,
            text: `this rule could not run: ${e.message}`,
          },
        ]),
      ),
    )
  ).flat();
  d.own = { key, list };
  return list;
}
/** The rules kept in storage. */
export const keptRules = async () => (await api.storage.local.get({ devRules: [] })).devRules;

/** The Rules tab. */
export function rulesTab(app) {
  const box = el('div', { id: 'rules' }),
    result = el('div'),
    kept = el('div');
  const input = (type, attrs, value) => {
    const i = el('input', Object.assign({ type }, attrs));
    i.value = value ?? '';
    return i;
  };
  const form = () => {
    const f = draft.filter,
      title = input('text', { placeholder: 'What to call it', 'aria-label': 'Name' }, draft.title);
    const level = select({ 'aria-label': 'How serious' }, Object.entries(LEVELS).reverse(), String(draft.level));
    const stage = select(
      { 'aria-label': 'Stage' },
      [['', 'Any stage'], ...Object.keys(STAGES).map((s) => [s, s])],
      (f.stages || [])[0] || '',
    );
    const words = input('search', { placeholder: 'All these words', 'aria-label': 'Words' }, f.words),
      status = input('text', { placeholder: '403, error, or bad', 'aria-label': 'HTTP answer' }, f.status),
      ms = input('number', { min: '0', placeholder: 'ms', 'aria-label': 'Took at least, ms' }, f.minMs || '');
    const vod = input('search', { placeholder: 'A part of its folder, e.g. the channel', 'aria-label': 'VOD' }, f.vod),
      bad = input('checkbox', {}, ''),
      atLeast = input('number', { min: '1', 'aria-label': 'Lines' }, draft.atLeast),
      within = input('number', { min: '0', 'aria-label': 'Minutes' }, draft.within || ''),
      per = select({ 'aria-label': 'Counted' }, Object.entries(PER), draft.per);
    bad.checked = !!f.problems;
    const say = el('span', { class: 'muted', role: 'status' });
    const read = () => {
      const filter = {
        stages: stage.value ? [stage.value] : undefined,
        words: words.value.trim() || undefined,
        status: status.value.trim() || undefined,
        minMs: Number(ms.value) || undefined,
        vod: vod.value.trim() || undefined,
        problems: bad.checked || undefined,
      };
      return {
        id: draft.id || `own-${Date.now().toString(36)}`,
        title: title.value.trim(),
        level: Number(level.value),
        filter: JSON.parse(JSON.stringify(filter)),
        atLeast: Number(atLeast.value),
        per: per.value,
        within: Number(within.value) || 0,
      };
    };
    const good = (named) => {
      const r = read(),
        wrong = ruleError(named ? r : Object.assign({}, r, { title: r.title || 'x' }));
      say.textContent = wrong;
      return wrong ? null : r;
    };
    const row = (label, ...kids) => [el('span', null, label), el('span', { class: 'row-actions' }, ...kids)];
    return el(
      'div',
      { class: 'panel' },
      el(
        'div',
        { class: 'rule' },
        row('Name', title),
        row('Lines', stage, 'with', words),
        row('Answer', status, 'taking at least', ms),
        row('VOD', vod, el('label', null, bad, ' only real failures')),
        row('It is a problem from', atLeast, 'lines', per, 'within', within, 'minutes (empty: any time)'),
        row('Shown as', level),
      ),
      el(
        'div',
        { class: 'row-actions' },
        el(
          'button',
          {
            type: 'button',
            onclick: async () => {
              const r = good(false);
              if (!r) return;
              draft = r;
              say.textContent = 'Reading…';
              await test(r);
              say.textContent = '';
            },
          },
          'Try it',
        ),
        el(
          'button',
          {
            type: 'button',
            onclick: async () => {
              const r = good(true);
              if (!r) return;
              const all = await keptRules();
              await api.storage.local.set({ devRules: all.filter((x) => x.id !== r.id).concat(r) });
              draft = EMPTY;
              draw();
            },
          },
          draft.id ? 'Keep the change' : 'Keep it',
        ),
        draft.id
          ? link('Start a new one', () => {
              draft = EMPTY;
              draw();
            })
          : null,
        say,
      ),
    );
  };
  const test = async (rule) => {
    const out = [];
    for (const d of app.sources()) {
      const list = await tryRule(rule, d).catch((e) => e);
      out.push(
        el('h2', null, d.name),
        list instanceof Error
          ? muted(`Couldn't be read: ${list.message}`)
          : list.length
            ? table(
                [
                  ['Last', (x) => when(x.at)],
                  ['VOD', (x) => ((d.vodByKey && d.vodByKey.get(x.vod)) || {}).channel || x.vod || ''],
                  ['Lines', (x) => num(x.count), 'num'],
                  ['What', (x) => x.text],
                ],
                list.slice(0, 50),
                { can: () => d === app.d, onrow: (x) => app.go('trace', x.filter) },
              )
            : muted('It finds nothing here.'),
        Array.isArray(list) && list.length > 50 ? muted(`And ${num(list.length - 50)} more.`) : '',
      );
    }
    fill(result, el('p', null, 'Not kept yet: this is what it would find.'), out);
  };
  const draw = async () => {
    const rules = await keptRules();
    fill(
      kept,
      rules.length
        ? table(
            [
              ['Shown as', (r) => badge(LEVELS[r.level], KIND[r.level])],
              ['Name', (r) => r.title],
              [
                'From',
                (r) => `${plural(r.atLeast, 'line')} ${PER[r.per]}${r.within ? `, within ${r.within} min` : ''}`,
              ],
              [
                'Looks for',
                (r) =>
                  Object.entries(r.filter)
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(', '),
              ],
              [
                '',
                (r) =>
                  el(
                    'span',
                    { class: 'row-actions' },
                    link('Change', () => {
                      draft = r;
                      draw();
                    }),
                    link('Forget', async () => {
                      await api.storage.local.set({ devRules: rules.filter((x) => x.id !== r.id) });
                      draw();
                    }),
                  ),
              ],
            ],
            rules,
          )
        : muted('None yet. The ones you keep are looked for on the Overview, with the others.'),
    );
    fill(
      box,
      el(
        'p',
        { class: 'muted' },
        'Say which lines are a problem, try it on this log and every opened export, then keep it.',
      ),
      form(),
      result,
      el('h2', null, 'Your rules'),
      kept,
      el(
        'p',
        { class: 'muted' },
        `The page has ${num(new Set(findings(app.d).map((f) => f.rule)).size)} of its own that found something in this log.`,
      ),
    );
  };
  draw();
  return { el: box };
}
