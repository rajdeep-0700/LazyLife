// Safe summary: counts only, no names/dates/values.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(DIR, 'fixtures');

function read(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
  } catch {
    return null;
  }
}

const detail = read('raw-detail.json');
const subjects = detail?.json?.response?.studentattendancelist ?? [];
console.log('subjects:', subjects.length);
for (let i = 0; i < subjects.length; i++) {
  const s = subjects[i];
  const has = (k) => (s[k] === undefined || s[k] === null ? '-' : 'y');
  const nameLike = (v) => (typeof v === 'string' && /\s/.test(v.trim()) ? 'spaces' : 'nospace');
  console.log(
    `  #${i} L:${has('Lsubjectcomponentid')} T:${has('Tsubjectcomponentid')} P:${has('Psubjectcomponentid')} ` +
      `Lpct:${has('Lpercentage')} Tpct:${has('Tpercentage')} Ppct:${has('Ppercentage')} LT:${has('LTpercantage')} ` +
      `subjectcode:${nameLike(s.subjectcode)} individual:${nameLike(s.individualsubjectcode)}`
  );
}

for (const index of [0, 1]) {
  for (const variant of ['LT', 'L', 'T', 'P']) {
    const raw = read(`raw-${index}-percentage-${variant}.json`);
    if (!raw) continue;
    const list = raw?.json?.response?.studentAttdsummarylist ?? [];
    const byClass = {};
    const byPresent = {};
    for (const row of list) {
      const c = String(row.classtype ?? '?');
      const p = String(row.present ?? '?');
      byClass[c] = (byClass[c] ?? 0) + 1;
      byPresent[p] = (byPresent[p] ?? 0) + 1;
    }
    console.log(
      `subject ${index} ${variant}: records=${list.length} byClass=${JSON.stringify(byClass)} byPresent=${JSON.stringify(byPresent)}`
    );
  }
}
