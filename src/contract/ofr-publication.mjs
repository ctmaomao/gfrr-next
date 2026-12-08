// OFR 主读数的发布契约：决定写进数据文件的那一块长什么样，以及什么样的内容不许发布。
// 字段结构与旧仓库 mainPressureReadout 完全一致，方便新旧逐字段核对。
// 照搬旧仓库 scripts/daily/ofr-publication-contract.mjs 与 publish-ofr-pressure.mjs 的取值规则。
import { OFR_READOUT_CONTRACT, OFR_SOURCE_URL, fetchOfrSnapshot, strictOfrDate, validateOfrRows } from '../sources/ofr.mjs';

export const OFR_PUBLICATION_CONTRACT = 'ofr-primary-pressure-observation-v1';

const DAY = 86400000;
const STATUS = new Set(['available', 'cached', 'stale', 'missing_current', 'unavailable']);
const LAG_NOTE = '数据约为两个营业日前，实际观察日单列。';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function requireThat(condition, message) {
  if (!condition) throw new Error(`OFR publication contract: ${message}`);
}
export function isoTime(value) {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(value)
    && strictOfrDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}
const age = (now, date) => (Date.parse(`${now.slice(0, 10)}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / DAY;

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (plain(value)) return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}

function checkPreparedReadout(readout, now) {
  requireThat(plain(readout) && readout.contractVersion === OFR_READOUT_CONTRACT && readout.lifecycle === 'prepared_not_activated' && readout.productionEligible === false, 'prepared readout identity');
  requireThat(plain(readout.source) && readout.source.provider === 'Office of Financial Research' && readout.source.sourceUrl === OFR_SOURCE_URL, 'official provider identity');
  requireThat(/^[a-f0-9]{64}$/.test(readout.source.snapshotSha256 ?? ''), 'snapshot hash');
  requireThat(isoTime(readout.source.retrievedAt) && Date.parse(readout.source.retrievedAt) <= Date.parse(now), 'receipt time');
  requireThat(strictOfrDate(readout.index?.observedDate) && readout.source.observedDate === readout.index.observedDate && readout.index.observedDate <= readout.source.retrievedAt.slice(0, 10), 'observation time');
  requireThat(readout.index.value === null || finite(readout.index.value), 'raw index');
  requireThat(['available', 'stale', 'missing_current'].includes(readout.status), 'source readout status');
  requireThat((readout.status === 'missing_current') === (readout.index.value === null), 'missing source value');
  requireThat(plain(readout.boundaries) && readout.boundaries.calibratedProbability === false && readout.boundaries.oldThresholdsApplied === false && readout.boundaries.tailFloorAdded === false && readout.boundaries.worldOrderAdded === false && readout.boundaries.decisionMapping === null && readout.boundaries.positionMapping === null, 'readout boundaries');
}

export function buildPublishedOfrComponent({ readout = null, rows = [], previous = null, now, retrievalError = null } = {}) {
  requireThat(isoTime(now), 'publication time');
  let selected = null, status = 'unavailable';
  if (readout) {
    checkPreparedReadout(readout, now);
    validateOfrRows(rows);
    requireThat(rows.at(-1).date === readout.index.observedDate && rows.at(-1).value === readout.index.value, 'receipt/history latest identity');
    selected = structuredClone(readout);
    const last = rows.findLast(row => finite(row.value));
    const lastKnown = last ? { value: last.value, observedDate: last.date } : null;
    requireThat(canonical(readout.lastKnown) === canonical(lastKnown), 'last known receipt/history identity');
    selected.lastKnown = lastKnown;
    status = readout.index.value === null ? 'missing_current' : age(now, readout.index.observedDate) > 7 ? 'stale' : 'available';
  } else if (previous) {
    // 本次没取到：保留上一次已发布的观察，带着它原来的观察日和回执，不冒充本期。
    validatePublishedOfrComponent(previous);
    requireThat(previous.source.retrievedAt === null || Date.parse(previous.source.retrievedAt) <= Date.parse(now), 'cached receipt from future');
    selected = {
      source: structuredClone(previous.source), index: structuredClone(previous.index),
      weeklyChange: structuredClone(previous.weeklyChange), percentile: structuredClone(previous.percentile),
      lastKnown: structuredClone(previous.lastKnown),
    };
    status = selected.index.observedDate === null ? 'unavailable'
      : age(now, selected.index.observedDate) > 7 ? 'stale'
        : selected.index.value === null ? 'missing_current' : 'cached';
  }
  const index = selected?.index
    ? { value: selected.index.value, observedDate: selected.index.observedDate, ageDays: selected.index.observedDate === null ? null : age(now, selected.index.observedDate), freshnessMaxCalendarDays: 7 }
    : { value: null, observedDate: null, ageDays: null, freshnessMaxCalendarDays: 7 };
  // 页面走势图只带最近 63 天有日期的观察值。
  const history = readout
    ? rows.filter(r => strictOfrDate(r?.date) && finite(r.value) && r.date <= index.observedDate && age(now, r.date) <= 63).map(r => ({ date: r.date, value: r.value }))
    : structuredClone(previous?.history ?? []);
  const output = {
    contractVersion: OFR_PUBLICATION_CONTRACT, modelId: 'ofr_fsi_published_index', asOf: now, status,
    currentEligible: status === 'available',
    source: selected
      ? { provider: 'Office of Financial Research', sourceUrl: OFR_SOURCE_URL, observedDate: index.observedDate, retrievedAt: selected.source.retrievedAt, snapshotSha256: selected.source.snapshotSha256, firstReleaseHistory: false, publicationLagNote: LAG_NOTE }
      : { provider: 'Office of Financial Research', sourceUrl: OFR_SOURCE_URL, observedDate: null, retrievedAt: null, snapshotSha256: null, firstReleaseHistory: false, publicationLagNote: LAG_NOTE },
    retrieval: { attemptedAt: now, status: readout ? 'received' : 'failed', fallbackUsed: !readout && Boolean(previous?.index?.observedDate), error: retrievalError === null ? null : String(retrievalError).slice(0, 160) },
    index,
    lastKnown: selected?.lastKnown ?? (finite(index.value) ? { value: index.value, observedDate: index.observedDate } : null),
    weeklyChange: selected?.weeklyChange ?? { value: null, fromDate: null, toDate: null, targetDate: null },
    percentile: selected?.percentile ?? { value: null, method: 'strict_prior_midrank', years: 10, historyRows: 0, startDate: null, endDateExclusive: null, reasons: ['source_unavailable'], meaning: 'historical_relative_position_not_crisis_probability' },
    history, contributionsPublished: false,
    boundaries: { calibratedProbability: false, crisisStateAssigned: false, oldThresholdsApplied: false, tailFloorAdded: false, worldOrderAdded: false, decisionMapping: null, positionMapping: null, notInvestmentAdvice: true },
  };
  validatePublishedOfrComponent(output);
  return output;
}

export function validatePublishedOfrComponent(component) {
  requireThat(plain(component) && component.contractVersion === OFR_PUBLICATION_CONTRACT && component.modelId === 'ofr_fsi_published_index', 'component identity');
  requireThat(isoTime(component.asOf) && STATUS.has(component.status), 'component clock/status');
  requireThat(component.currentEligible === (component.status === 'available'), 'current eligibility');
  requireThat(plain(component.source) && component.source.provider === 'Office of Financial Research' && component.source.sourceUrl === OFR_SOURCE_URL && component.source.firstReleaseHistory === false, 'component source');
  const x = component.index;
  requireThat(plain(x) && x.freshnessMaxCalendarDays === 7 && (x.value === null || finite(x.value)), 'component raw index');
  if (component.status === 'unavailable') {
    requireThat(x.value === null && x.observedDate === null && x.ageDays === null && component.source.retrievedAt === null && component.source.snapshotSha256 === null, 'unavailable clock/value');
  } else {
    requireThat(strictOfrDate(x.observedDate) && x.observedDate === component.source.observedDate && isoTime(component.source.retrievedAt) && Date.parse(component.source.retrievedAt) <= Date.parse(component.asOf) && x.observedDate <= component.source.retrievedAt.slice(0, 10), 'component observation/receipt');
    requireThat(/^[a-f0-9]{64}$/.test(component.source.snapshotSha256 ?? '') && x.ageDays === age(component.asOf, x.observedDate) && x.ageDays >= 0, 'component source age/hash');
    if (component.status === 'available' || component.status === 'cached') requireThat(finite(x.value) && x.ageDays <= 7, 'available/cached index');
    if (component.status === 'stale') requireThat(x.ageDays > 7, 'stale index');
    if (component.status === 'missing_current') requireThat(x.value === null, 'missing current index');
  }
  requireThat(plain(component.retrieval) && isoTime(component.retrieval.attemptedAt) && component.retrieval.attemptedAt === component.asOf && ['received', 'failed'].includes(component.retrieval.status), 'retrieval audit');
  const last = component.lastKnown;
  requireThat(last === null || (plain(last) && finite(last.value) && strictOfrDate(last.observedDate) && strictOfrDate(x.observedDate) && last.observedDate <= x.observedDate && last.observedDate <= component.source.retrievedAt?.slice(0, 10)), 'last known date/value');
  if (finite(x.value)) requireThat(last?.value === x.value && last?.observedDate === x.observedDate, 'last known/current identity');
  else if (last !== null) requireThat(last.observedDate < x.observedDate, 'last known precedes missing observation');
  requireThat(typeof component.retrieval.fallbackUsed === 'boolean', 'fallback audit');
  if (component.status === 'available') requireThat(component.retrieval.status === 'received' && component.retrieval.fallbackUsed === false, 'available requires current receipt');
  if (component.status === 'cached') requireThat(component.retrieval.status === 'failed' && component.retrieval.fallbackUsed === true, 'cached requires failed receipt');
  requireThat(plain(component.percentile) && component.percentile.method === 'strict_prior_midrank' && component.percentile.years === 10 && (component.percentile.value === null || (finite(component.percentile.value) && component.percentile.value >= 0 && component.percentile.value <= 100)), 'percentile scope/range');
  if (component.percentile.value !== null) {
    const p = component.percentile;
    requireThat(p.endDateExclusive === x.observedDate && Number.isInteger(p.historyRows) && p.historyRows >= 2000 && strictOfrDate(p.startDate) && p.startDate < x.observedDate && Array.isArray(p.reasons) && p.reasons.length === 0, 'percentile history qualification');
    requireThat(Number.isInteger(p.lower) && Number.isInteger(p.equal) && p.lower >= 0 && p.equal >= 0 && p.lower + p.equal <= p.historyRows && Math.abs(p.value - 100 * (p.lower + 0.5 * p.equal) / p.historyRows) < 1e-9, 'percentile rank identity');
    requireThat(strictOfrDate(p.firstObservation) && strictOfrDate(p.lastObservation) && p.firstObservation >= p.startDate && age(p.firstObservation + 'T00:00:00Z', p.startDate) <= 7 && p.lastObservation < x.observedDate && finite(p.maxGapDays) && p.maxGapDays <= 14, 'percentile coverage');
  }
  requireThat(plain(component.weeklyChange) && (component.weeklyChange.value === null || finite(component.weeklyChange.value)), 'weekly change');
  if (component.weeklyChange.value !== null) {
    const gap = age(x.observedDate + 'T00:00:00Z', component.weeklyChange.fromDate);
    requireThat(strictOfrDate(component.weeklyChange.fromDate) && component.weeklyChange.toDate === x.observedDate && component.weeklyChange.fromDate < x.observedDate && gap >= 7 && gap <= 11, 'weekly endpoints');
  }
  requireThat(Array.isArray(component.history) && component.history.length <= 64, 'compact observed history');
  let prior = '';
  for (const row of component.history) {
    requireThat(strictOfrDate(row?.date) && row.date > prior && row.date <= x.observedDate && finite(row.value), 'history observation');
    prior = row.date;
  }
  if (last !== null) {
    const match = component.history.find(row => row.date === last.observedDate);
    if (match) requireThat(match.value === last.value, 'last known/history identity');
  }
  // 分项贡献的修订比较没有做完，所以不发布分项。
  requireThat(component.contributionsPublished === false && !Object.hasOwn(component, 'contributions'), 'unreviewed contribution revision scope');
  const b = component.boundaries;
  requireThat(plain(b) && b.calibratedProbability === false && b.crisisStateAssigned === false && b.oldThresholdsApplied === false && b.tailFloorAdded === false && b.worldOrderAdded === false && b.decisionMapping === null && b.positionMapping === null && b.notInvestmentAdvice === true, 'publication boundaries');
  return true;
}

// 取数并生成要发布的那一块。任何失败都收敛成「保留旧观察」或「待更新」，不重试，不换来源。
export async function prepareOfrComponent({ previous = null, fetchSnapshot = fetchOfrSnapshot, clock = () => new Date().toISOString() } = {}) {
  let result = null;
  try { result = await fetchSnapshot(); } catch { /* 单一来源失败不外溢 */ }
  const now = clock();
  let previousComponent = previous ?? null;
  if (previousComponent) {
    try { validatePublishedOfrComponent(previousComponent); } catch { previousComponent = null; }
  }
  let component;
  try {
    component = buildPublishedOfrComponent({
      readout: result?.readout ?? null, rows: result?.rows ?? [], previous: previousComponent, now,
      retrievalError: result?.readout ? null : 'ofr_source_unavailable',
    });
    // 新取到的文件如果比已发布的观察日还旧（被截断或回退），不当作新观察。
    if (result?.readout && previousComponent?.index?.observedDate
      && component.index.observedDate < previousComponent.index.observedDate) {
      component = buildPublishedOfrComponent({ previous: previousComponent, now, retrievalError: 'ofr_observation_date_regressed' });
    }
  } catch {
    try { component = buildPublishedOfrComponent({ previous: previousComponent, now, retrievalError: 'ofr_source_contract_invalid' }); }
    catch { component = buildPublishedOfrComponent({ now, retrievalError: 'ofr_source_contract_invalid' }); }
  }
  return { component, receipt: result?.receipt ?? null };
}
