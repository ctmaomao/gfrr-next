// 数据契约校验：发布前的最后一道门。不通过就不发布，线上保留上一版。
// 用法：node src/validate-data.mjs [数据文件路径]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isoTime, validatePublishedOfrComponent } from './contract/ofr-publication.mjs';

export const RADAR_DATA_PATH = fileURLToPath(new URL('../site/data/radar-data.json', import.meta.url));
export const RADAR_SCHEMA = 'gfrr-radar-v1';
const ALLOWED_KEYS = new Set(['schema', 'updatedAt', 'mainPressureReadout']);

export function validateRadarData(data) {
  const problems = [];
  const check = (label, fn) => {
    try { if (fn() === false) problems.push(label); } catch (error) { problems.push(`${label}：${error.message}`); }
  };
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return ['数据文件不是一个对象'];
  check('版本标识不对', () => data.schema === RADAR_SCHEMA);
  check('更新时间格式不对', () => isoTime(data.updatedAt));
  check('出现了未登记的字段', () => Object.keys(data).every(key => ALLOWED_KEYS.has(key)));
  check('金融压力主读数不合契约', () => validatePublishedOfrComponent(data.mainPressureReadout));
  check('主读数的计算时间晚于文件更新时间', () => Date.parse(data.mainPressureReadout?.asOf) <= Date.parse(data.updatedAt));
  // 禁止出现的内容：概率、仓位、买卖建议（边界第 2 条）。
  check('数据里出现了概率或仓位类字段', () => !/"(?:probabilit|position|allocation|exposure|buy|sell)[A-Za-z]*"\s*:/i.test(
    JSON.stringify(data).replace(/"(?:calibratedProbability|positionMapping)"/g, '"_"')));
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const path = process.argv[2] ?? RADAR_DATA_PATH;
  let data;
  try { data = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { console.error(`数据校验失败：读不了 ${path}（${error.message}）`); process.exit(1); }
  const problems = validateRadarData(data);
  if (problems.length) {
    console.error(`数据校验失败，共 ${problems.length} 项：`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const m = data.mainPressureReadout;
  console.log(`数据校验通过：观察日 ${m.index.observedDate ?? '无'}，状态 ${m.status}，更新于 ${data.updatedAt}`);
}
