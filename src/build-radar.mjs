// 生成首页数据文件 site/data/radar-data.json。
// 目前只有 OFR 金融压力主读数这一条线；其余来源按保留清单逐个加进来。
// 用法：node src/build-radar.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prepareOfrComponent } from './contract/ofr-publication.mjs';
import { writeJsonAtomic } from './lib/atomic-write.mjs';
import { RADAR_DATA_PATH, RADAR_SCHEMA, validateRadarData } from './validate-data.mjs';

function readPrevious(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

export async function buildRadarData({ path = RADAR_DATA_PATH, prepareOfr = prepareOfrComponent } = {}) {
  const previous = readPrevious(path);
  const { component, receipt } = await prepareOfr({ previous: previous?.mainPressureReadout ?? null });
  const data = { schema: RADAR_SCHEMA, updatedAt: component.asOf, mainPressureReadout: component };
  const problems = validateRadarData(data);
  if (problems.length) throw new Error(`生成的数据没有通过校验，未写入：${problems.join('；')}`);
  writeJsonAtomic(path, data);
  return { data, receipt };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { data, receipt } = await buildRadarData();
    const m = data.mainPressureReadout;
    console.log(`OFR 取数：${receipt?.status === 'received' ? '成功' : `失败（${receipt?.error ?? '无回执'}）`}`);
    console.log(`已写入：状态 ${m.status}，观察日 ${m.index.observedDate ?? '无'}，原值 ${m.index.value ?? '无'}，约一周变化 ${m.weeklyChange.value ?? '无'}，十年历史位置 ${m.percentile.value ?? '无'}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
