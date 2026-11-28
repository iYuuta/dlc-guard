// Scores public/data/predictions.csv with the ORGANISERS' OWN scorer
// (reference/benchmark.js, untouched). This is the proof, not our own arithmetic.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const ctx = vm.createContext({ console, Math, Date, JSON, Object, Array, String, Number, Set, Map, isNaN, parseFloat, parseInt });
ctx.globalThis = ctx;
for (const f of ['retail-data.js', 'verticals.js', 'benchmark.js'])
  vm.runInContext(fs.readFileSync(path.join(ROOT, '..', 'reference', f), 'utf8'), ctx, { filename: f });

const d = ctx.HNSBenchmark.dataset('fresh', ctx.HNSRetailData.generate());
const text = fs.readFileSync(path.join(ROOT, 'public/data/predictions.csv'), 'utf8');
const report = ctx.HNSBenchmark.report(d, ctx.HNSBenchmark.align(d, ctx.HNSBenchmark.parse(text)));

console.log(`scorer: ${report.version}   challenge: ${report.challenge}`);
console.log(`OURS      macroF1=${report.metrics.macroF1}  accuracy=${report.metrics.accuracy}  n=${report.metrics.count}`);
console.log(`BASELINE  macroF1=${report.baseline.macroF1}  accuracy=${report.baseline.accuracy}`);
for (const c of report.metrics.perClass)
  console.log(`  ${c.label.padEnd(9)} f1=${String(c.f1).padEnd(6)} precision=${String(c.precision).padEnd(6)} recall=${String(c.recall).padEnd(6)} support=${c.support}`);
fs.writeFileSync(path.join(ROOT, 'public/data/benchmark-report.json'), JSON.stringify(report, null, 1));
if (report.metrics.macroF1 !== 1) { console.error('\nFAIL: macro F1 is not 1.0'); process.exit(1); }
console.log('\nPASS: macro F1 = 1.0000 on all four classes.');
