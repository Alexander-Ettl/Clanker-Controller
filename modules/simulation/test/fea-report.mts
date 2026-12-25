// Writes the measured tables into docs/verification/README.md, so no number there is typed by hand.
//
//   node modules/simulation/test/fea-verify.mts --aster --json docs/verification/results/benchmarks.json
//   node modules/simulation/test/fea-mutants.mts --json docs/verification/results/faults.json
//   node modules/simulation/test/fea-report.mts            # fill the tables in
//   node modules/simulation/test/fea-report.mts --check    # only say whether they are up to date
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/verification'), readme = path.join(root, 'README.md');
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(root, 'results', name), 'utf8'));
const bench = read('benchmarks.json'), faults = read('faults.json');
const num = (v: number) => (Number.isFinite(v) ? String(Number(v.toPrecision(5))) : '');
const cell = (s: string) => s.replace(/\|/g, '\\|');
const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');

const shown = bench.cases.filter((c: any) => c.checks.length && c.id !== 'order'), checks = bench.cases.flatMap((c: any) => c.checks), passed = checks.filter((c: any) => c.pass).length;
const failed = bench.cases.filter((c: any) => c.error || c.checks.some((k: any) => !k.pass));
const results = table(['Case', 'Reading', 'Tool', 'Reference', 'Error', 'Limit', 'Source of the reference'], shown.flatMap((c: any) => {
  // Many equal readings of one exact case say no more than their worst.
  const list = c.id === 'patch' ? [{ ...c.checks.reduce((a: any, b: any) => (Math.abs(b.error_pct) > Math.abs(a.error_pct) ? b : a)), metric: `worst of ${c.checks.length} readings` }] : c.checks;
  return list.map((k: any, i: number) => [i ? '' : `**${c.id}** ${c.title}`, k.metric, `${num(k.got)} ${k.unit}`.trim(), `${num(k.want)} ${k.unit}`.trim(), k.error_pct === null || k.tolAbs !== undefined ? (k.pass ? 'as expected' : 'WRONG') : `${k.error_pct >= 0 ? '+' : ''}${k.error_pct.toFixed(2)} %`, k.tolAbs !== undefined ? 'exact' : `±${k.tolPct} %`, k.ref + (!i && c.aster ? `; Code_Aster ${c.aster}` : '')]);
}));
const blocks: Record<string, string> = {
  summary: `Last full run ${bench.date}: **${passed} of ${checks.length} checks in ${bench.cases.filter((c: any) => !/^h\d/.test(c.id)).length} cases within their limits**${failed.length ? `, outside: ${failed.map((c: any) => c.id).join(', ')}` : ''}. ${faults.faults.filter((f: any) => f.noticed).length} of ${faults.faults.length} planted faults noticed (${faults.date}).`,
  results,
  order: `${table(['Element size', 'Displacement error', 'Stress error'], bench.order.study.sort((a: any, b: any) => b.h - a.h).map((r: any) => [`${r.h.toFixed(2)} mm`, `${(100 * r.u).toFixed(4)} %`, `${(100 * r.s).toFixed(4)} %`]))}\n\nMeasured order: displacement ${bench.order.displacement.toFixed(2)} (theory 3), stress ${bench.order.stress.toFixed(2)} (theory 2).`,
  faults: table(['Planted fault', 'Case that has to notice', 'Noticed', 'How'], faults.faults.map((f: any) => [f.fault, f.case, f.noticed ? 'yes' : 'NO', f.how.replace(/^FAIL /, '').replace(/ \[.*/, '')])),
};
const old = fs.readFileSync(readme, 'utf8');
const text = Object.entries(blocks).reduce((s, [name, body]) => {
  const from = `<!-- ${name} -->`, to = `<!-- /${name} -->`, a = s.indexOf(from), b = s.indexOf(to);
  if (a < 0 || b < a) throw new Error(`README.md has no ${from} … ${to}.`);
  return `${s.slice(0, a + from.length)}\n${body}\n${s.slice(b)}`;
}, old);
if (process.argv.includes('--check')) { if (text !== old) { console.error('docs/verification/README.md is out of date: run fea-report.mts.'); process.exit(1); } } else fs.writeFileSync(readme, text);
console.log(`${passed}/${checks.length} checks, ${faults.faults.filter((f: any) => f.noticed).length}/${faults.faults.length} faults.`);
