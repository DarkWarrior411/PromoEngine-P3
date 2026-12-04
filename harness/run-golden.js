// npm run harness: runs every golden cart and prints a PASS/FAIL table. Exit 1 on any failure.
import fs from 'node:fs';
import { evaluateCase } from './invariant-checker.js';

const pack = JSON.parse(fs.readFileSync(new URL('./golden-carts.json', import.meta.url), 'utf8'));
const results = pack.cases.map((c) => ({ c, r: evaluateCase(c) }));

console.log(`${pack.note}\nid    result  total  greedy  oracle  nodes  title`);
for (const { c, r } of results) {
  console.log(`${c.id.padEnd(5)} ${(r.pass ? 'PASS' : 'FAIL').padEnd(7)} ${String(r.total).padStart(5)}  ${String(r.greedyTotal).padStart(6)}  ${String(r.oracleTotal).padStart(6)}  ${String(r.nodes).padStart(5)}  ${c.title.slice(0, 60)}`);
  r.failures.forEach((f) => console.log(`      - ${f}`));
}
const failed = results.filter(({ r }) => !r.pass).length;
const greedyCases = results.filter(({ c, r }) => c.greedyFailure && r.pass).length;
console.log(`\n${results.length - failed}/${results.length} passed; ${greedyCases} greedy-failure cases confirmed by the oracle`);
process.exit(failed ? 1 : 0);
