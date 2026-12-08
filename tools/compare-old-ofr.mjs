// 新旧核对（本地工具，不进发布流程）：
// 用今天取到的官方文件，退回到旧站那一期的观察日和计算时点，按新代码重算，
// 再和旧站已发布的 mainPressureReadout 逐字段比较。
// 用法：node tools/compare-old-ofr.mjs [旧站 radar-data.json 路径]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildOfrReadout, fetchOfrSnapshot } from '../src/sources/ofr.mjs';
import { buildPublishedOfrComponent } from '../src/contract/ofr-publication.mjs';

const oldPath = process.argv[2] ?? fileURLToPath(new URL('../reference/old-site/data/radar-data.json', import.meta.url));
const old = JSON.parse(readFileSync(oldPath, 'utf8')).mainPressureReadout;

const snapshot = await fetchOfrSnapshot();
if (!snapshot.rows) { console.error(`取不到官方文件：${snapshot.receipt.error}`); process.exit(1); }

const rows = snapshot.rows.filter(row => row.date <= old.index.observedDate);
const readout = buildOfrReadout(rows, { asOf: old.source.retrievedAt, retrievedAt: old.source.retrievedAt, snapshotSha256: old.source.snapshotSha256 });
const mine = buildPublishedOfrComponent({ readout, rows, now: old.asOf });

const differences = [];
function compare(path, a, b) {
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) compare(`${path}.${key}`, a[key], b[key]);
  } else if (a !== b) differences.push({ 字段: path, 旧站: a, 新版: b });
}
compare('mainPressureReadout', old, mine);

const fields = JSON.stringify(old).match(/":/g).length;
console.log(`旧站这一期：观察日 ${old.index.observedDate}，原值 ${old.index.value}，约一周变化 ${old.weeklyChange.value}，十年历史位置 ${old.percentile.value}`);
console.log(`新版重算  ：观察日 ${mine.index.observedDate}，原值 ${mine.index.value}，约一周变化 ${mine.weeklyChange.value}，十年历史位置 ${mine.percentile.value}`);
console.log(`共比较约 ${fields} 个字段（含 ${old.history.length} 个走势点），不同 ${differences.length} 处。`);
if (differences.length) { console.table(differences); process.exit(2); }
