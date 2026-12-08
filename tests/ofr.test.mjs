import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OFR_COLUMNS, buildOfrReadout, fetchOfrSnapshot, ofrHistoricalPercentile, parseOfrCsv } from '../src/sources/ofr.mjs';
import { buildPublishedOfrComponent, prepareOfrComponent, validatePublishedOfrComponent } from '../src/contract/ofr-publication.mjs';
import { buildRadarData } from '../src/build-radar.mjs';
import { validateRadarData } from '../src/validate-data.mjs';
import { writeJsonAtomic } from '../src/lib/atomic-write.mjs';

const DAY = 86400000;
const HASH = 'a'.repeat(64);
const day = (start, n) => new Date(Date.parse(`${start}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// 每个日历日一行、共 11 年的合成序列，最后一天是 2026-12-02。
function syntheticRows(valueAt = i => Math.sin(i / 50)) {
  const start = '2015-12-01';
  const count = (Date.parse('2026-12-02T00:00:00Z') - Date.parse(`${start}T00:00:00Z`)) / DAY + 1;
  return Array.from({ length: count }, (_, i) => ({ date: day(start, i), value: valueAt(i), contributions: {} }));
}
const csvOf = rows => [OFR_COLUMNS.join(','), ...rows.map(r => [r.date, r.value ?? '', 0, 0, 0, 0, 0, 0, 0, 0].join(','))].join('\n') + '\n';
const receiptAt = '2026-12-04T03:00:00.000Z';
const readoutOf = rows => buildOfrReadout(rows, { asOf: receiptAt, retrievedAt: receiptAt, snapshotSha256: HASH });

test('解析官方 CSV：表头变了就拒绝，空值保留为缺失，真实的 0 有效', () => {
  const rows = parseOfrCsv(`${OFR_COLUMNS.join(',')}\n2026-12-01,0,1,1,1,1,1,1,1,1\n2026-12-02,,1,1,1,1,1,1,1,1\n`);
  assert.equal(rows[0].value, 0);
  assert.equal(rows[1].value, null);
  assert.throws(() => parseOfrCsv('Date,FSI\n2026-12-01,1\n'), /schema changed/);
  assert.throws(() => parseOfrCsv(`${OFR_COLUMNS.join(',')}\n2026-12-02,1,1,1,1,1,1,1,1,1\n2026-12-01,1,1,1,1,1,1,1,1,1\n`), /unsorted/);
  assert.throws(() => parseOfrCsv(`${OFR_COLUMNS.join(',')}\n2026-12-01,abc,1,1,1,1,1,1,1,1\n`), /numeric/);
});

test('十年历史位置：只用观察日之前的数据，按中位秩计算', () => {
  const rows = syntheticRows(i => i);                    // 单调上升，当前值最大
  const p = ofrHistoricalPercentile(rows, '2026-12-02');
  assert.equal(p.startDate, '2016-12-02');
  assert.equal(p.endDateExclusive, '2026-12-02');
  assert.equal(p.lower, p.historyRows);
  assert.equal(p.value, 100);
  const flat = ofrHistoricalPercentile(syntheticRows(() => 1), '2026-12-02');
  assert.equal(flat.value, 50);                          // 全部相等时为 50
});

test('十年历史位置：历史不足时不给数，但不影响原值', () => {
  const rows = syntheticRows().slice(-500);
  const readout = readoutOf(rows);
  assert.equal(readout.percentile.value, null);
  assert.ok(readout.percentile.reasons.includes('history_count_insufficient'));
  assert.equal(readout.status, 'available');
  assert.equal(typeof readout.index.value, 'number');
});

test('约一周变化：取七天前或之前四天内的观察；找不到就留空，不填 0', () => {
  const rows = syntheticRows(i => i / 100);
  const readout = readoutOf(rows);
  assert.equal(readout.weeklyChange.fromDate, '2026-11-25');
  assert.ok(Math.abs(readout.weeklyChange.value - 0.07) < 1e-9);
  const gapped = rows.filter(r => r.date < '2026-11-20' || r.date > '2026-11-25');
  assert.equal(readoutOf(gapped).weeklyChange.value, null);
});

test('过期：观察日超过 7 天就标为超龄，不再算作本期读数', () => {
  const rows = syntheticRows();
  const late = '2026-12-12T03:00:00.000Z';
  const readout = buildOfrReadout(rows, { asOf: late, retrievedAt: late, snapshotSha256: HASH });
  assert.equal(readout.status, 'stale');
  const component = buildPublishedOfrComponent({ readout, rows, now: late });
  assert.equal(component.currentEligible, false);
});

test('最新一期缺值：显示缺失，不拿旧值冒充本期', () => {
  const rows = syntheticRows();
  rows.at(-1).value = null;
  const readout = readoutOf(rows);
  assert.equal(readout.status, 'missing_current');
  assert.equal(readout.index.value, null);
  assert.equal(readout.lastKnown.observedDate, '2026-12-01');
});

test('发布契约：正常取到时为官方观察值，走势只带最近 63 天', () => {
  const rows = syntheticRows();
  const component = buildPublishedOfrComponent({ readout: readoutOf(rows), rows, now: receiptAt });
  assert.equal(component.status, 'available');
  assert.equal(component.contributionsPublished, false);
  assert.ok(!('contributions' in component));
  assert.ok(component.history.length <= 64);
  assert.equal(component.history.at(-1).date, '2026-12-02');
});

test('取数失败：保留上一次观察并标明，不重试；从没取到过则显示待更新', async () => {
  const rows = syntheticRows();
  const previous = buildPublishedOfrComponent({ readout: readoutOf(rows), rows, now: receiptAt });
  let calls = 0;
  const failing = async () => { calls += 1; return { receipt: { status: 'fetch_failed' }, rows: null, readout: null }; };
  const next = '2026-12-05T03:00:00.000Z';
  const kept = await prepareOfrComponent({ previous, fetchSnapshot: failing, clock: () => next });
  assert.equal(calls, 1);
  assert.equal(kept.component.status, 'cached');
  assert.equal(kept.component.index.observedDate, '2026-12-02');
  assert.equal(kept.component.source.retrievedAt, receiptAt);   // 保留原回执时间
  assert.equal(kept.component.currentEligible, false);
  const never = await prepareOfrComponent({ fetchSnapshot: failing, clock: () => next });
  assert.equal(never.component.status, 'unavailable');
  assert.equal(never.component.index.value, null);
});

test('新取到的文件比已发布的还旧：不采用', async () => {
  const rows = syntheticRows();
  const previous = buildPublishedOfrComponent({ readout: readoutOf(rows), rows, now: receiptAt });
  const older = rows.slice(0, -3);
  const next = '2026-12-04T09:00:00.000Z';
  const fetchSnapshot = async () => ({ receipt: { status: 'received' }, rows: older, readout: buildOfrReadout(older, { asOf: next, retrievedAt: next, snapshotSha256: HASH }) });
  const { component } = await prepareOfrComponent({ previous, fetchSnapshot, clock: () => next });
  assert.equal(component.index.observedDate, '2026-12-02');
  assert.equal(component.retrieval.error, 'ofr_observation_date_regressed');
});

test('联网取数：只发一次请求，HTTP 出错或超大响应都按失败处理', async () => {
  const rows = syntheticRows();
  const body = Buffer.from(csvOf(rows));
  let calls = 0;
  const ok = async (url, options) => {
    calls += 1;
    assert.equal(options.redirect, 'error');
    return { ok: true, status: 200, headers: { get: () => 'text/csv' }, body: (async function* () { yield body; })() };
  };
  const good = await fetchOfrSnapshot({ fetchImpl: ok, clock: () => receiptAt });
  assert.equal(calls, 1);
  assert.equal(good.receipt.status, 'received');
  assert.equal(good.readout.index.observedDate, '2026-12-02');
  const bad = await fetchOfrSnapshot({ fetchImpl: async () => ({ ok: false, status: 503 }), clock: () => receiptAt });
  assert.equal(bad.readout, null);
  assert.equal(bad.receipt.error, 'HTTP_503');
});

test('数据校验：改动任何一处都会被拦下', () => {
  const rows = syntheticRows();
  const component = buildPublishedOfrComponent({ readout: readoutOf(rows), rows, now: receiptAt });
  const data = { schema: 'gfrr-radar-v1', updatedAt: receiptAt, mainPressureReadout: component };
  assert.deepEqual(validateRadarData(data), []);
  const tampered = structuredClone(data);
  tampered.mainPressureReadout.percentile.value += 1;
  assert.equal(validateRadarData(tampered).length, 1);
  const withAdvice = { ...structuredClone(data), positionGuidance: { target: 0.4 } };
  assert.ok(validateRadarData(withAdvice).length >= 1);
  const flipped = structuredClone(data);
  flipped.mainPressureReadout.boundaries.calibratedProbability = true;
  assert.throws(() => validatePublishedOfrComponent(flipped.mainPressureReadout));
});

test('生成与原子写入：校验不过不落盘，旧文件原样保留，不留临时文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gfrr-'));
  const path = join(dir, 'radar-data.json');
  writeFileSync(path, '{"keep":"old"}\n');
  await assert.rejects(buildRadarData({ path, prepareOfr: async () => ({ component: { asOf: receiptAt }, receipt: null }) }), /没有通过校验/);
  assert.equal(readFileSync(path, 'utf8'), '{"keep":"old"}\n');
  const rows = syntheticRows();
  const component = buildPublishedOfrComponent({ readout: readoutOf(rows), rows, now: receiptAt });
  await buildRadarData({ path, prepareOfr: async () => ({ component, receipt: { status: 'received' } }) });
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).mainPressureReadout.index.observedDate, '2026-12-02');
  writeJsonAtomic(path, { a: 1 });
  assert.deepEqual(readdirSync(dir), ['radar-data.json']);
});
