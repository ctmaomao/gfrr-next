// OFR 主读数的页面展示。只做展示资格判断，不构造分数、档位或仓位。
// 判断规则照搬旧仓库 scripts/modules/renderOfrPrimary.js。

const DAY = 86400000;
const finite = Number.isFinite;

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(value + 'T00:00:00Z');
  return finite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : null;
}
const raw = value => finite(value) ? value.toFixed(3) : '—';
const signed = value => finite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(3)}` : '待累计';
const STATUS = {
  available: '官方观察值',
  cached: '抓取失败 · 保留旧观察',
  stale: '观察已超龄',
  missing_current: '最新观察缺值',
  unavailable: '官方读数待更新',
};

function timeLabel(value, nowMs) {
  const at = Date.parse(value ?? '');
  if (typeof value !== 'string' || !value.includes('T') || !finite(at) || at > nowMs) return '未记录或待核验';
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function buildOfrView(radarData, nowMs = Date.now()) {
  const c = radarData?.mainPressureReadout;
  const today = finite(nowMs) ? new Date(nowMs).toISOString().slice(0, 10) : null;
  const observation = date(c?.index?.observedDate);
  const receipt = Date.parse(c?.source?.retrievedAt ?? '');
  const publication = Date.parse(c?.asOf ?? '');
  const valid = c?.contractVersion === 'ofr-primary-pressure-observation-v1'
    && c.modelId === 'ofr_fsi_published_index' && Object.hasOwn(STATUS, c.status)
    && c.source?.provider === 'Office of Financial Research'
    && c.source?.sourceUrl === 'https://www.financialresearch.gov/financial-stress-index/'
    && /^[a-f0-9]{64}$/.test(c.source?.snapshotSha256 ?? '')
    && observation !== null && observation === c.source.observedDate && observation <= today
    && finite(receipt) && finite(publication) && receipt <= publication && publication <= nowMs
    && observation <= c.source.retrievedAt.slice(0, 10)
    && c.boundaries?.oldThresholdsApplied === false && c.boundaries?.tailFloorAdded === false
    && c.boundaries?.worldOrderAdded === false && c.boundaries?.positionMapping === null;
  if (!valid) return { current: false, status: 'unavailable', label: STATUS.unavailable, value: null, date: null, percentile: null, weekly: null, history: [], retrievedAt: null, asOf: null };
  // 页面打开时再算一次数据龄：数据文件写好之后放久了，也要显示为超龄。
  const days = (Date.parse(today) - Date.parse(observation)) / DAY;
  const status = days > 7 ? 'stale' : c.status;
  const current = c.currentEligible === true && status === 'available' && c.retrieval?.status === 'received' && c.retrieval?.fallbackUsed === false && finite(c.index.value);
  const p = c.percentile;
  const percentile = finite(p?.value) && p.value >= 0 && p.value <= 100 && p.years === 10 && p.method === 'strict_prior_midrank' && p.endDateExclusive === observation && p.historyRows >= 2000 && p.reasons?.length === 0 ? p.value : null;
  const w = c.weeklyChange;
  const weeklyDays = date(w?.fromDate) ? (Date.parse(observation) - Date.parse(w.fromDate)) / DAY : null;
  const weekly = finite(w?.value) && finite(c.index.value) && w.toDate === observation && weeklyDays >= 7 && weeklyDays <= 11 ? { value: w.value, fromDate: w.fromDate, toDate: w.toDate } : null;
  let prior = '';
  const history = Array.isArray(c.history) && c.history.length <= 64 && c.history.every(r => {
    const ok = date(r?.date) && r.date > prior && r.date <= observation && finite(r.value);
    prior = r?.date;
    return ok;
  }) ? c.history : [];
  return { current, status, label: STATUS[status], value: finite(c.index.value) ? c.index.value : null, date: observation, ageDays: days, percentile, weekly, history, retrievedAt: c.source.retrievedAt, asOf: c.asOf };
}

const text = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };

export function renderOfr(radarData, nowMs = Date.now()) {
  const v = buildOfrView(radarData, nowMs);
  const old = v.current ? '' : '（旧观察）';
  text('ofr-value', v.current ? raw(v.value) : '—');
  text('ofr-attribution', v.current
    ? `指数原值 · 观察日 ${v.date}`
    : `${v.label}${v.date ? ` · 原观察日 ${v.date} · 原值 ${raw(v.value)}` : ''}`);
  text('ofr-headline', v.current ? (v.value > 0 ? '高于历史平均' : v.value < 0 ? '低于历史平均' : '处于历史平均') : v.label);
  text('ofr-body', `${v.current
    ? '指数原值以 0 为历史平均参考；负值不等于没有风险。'
    : '当前主读数暂不具备有效的本期资格；不以其他分数代替。'}这是近期已实现的金融市场压力测量，约滞后两个营业日，并非实时行情，不能直接判断估值泡沫、危机概率或市场顶部。`);
  text('ofr-percentile', v.percentile === null ? '十年历史位置待累计' : `过去十年历史位置 ${v.percentile.toFixed(1)}（0 最低，100 最高）· 观察日 ${v.date}${old}`);
  text('ofr-observed', v.date ?? '观察日待更新');
  text('ofr-weekly', v.weekly ? `${signed(v.weekly.value)} · ${v.weekly.fromDate} → ${v.weekly.toDate}${old}` : '趋势待累计');
  text('ofr-health', v.date ? `${v.label} · 距观察日 ${v.ageDays} 天` : v.label);
  text('ofr-provenance', `观察日 ${v.date ?? '待核验'} · 获取 ${timeLabel(v.retrievedAt, nowMs)} · 计算 ${timeLabel(v.asOf, nowMs)}`);
  text('meta-observed', `观察日 ${v.date ?? '—'}`);
  text('meta-retrieved', `获取时间 ${timeLabel(v.retrievedAt, nowMs)}`);
  text('meta-status', `数据状态 ${v.label}`);
  renderTrend(v);
  return v;
}

function svgEl(tag, attributes, content) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
  if (content !== undefined) el.textContent = content;
  return el;
}

function renderTrend(v) {
  const svg = document.getElementById('ofr-trend');
  if (!svg) return;
  svg.replaceChildren();
  const width = Math.max(280, Math.round(svg.getBoundingClientRect?.().width || 800));
  svg.setAttribute('viewBox', `0 0 ${width} 220`);
  if (v.history.length < 2) {
    svg.append(svgEl('text', { x: 20, y: 100, class: 'trend-label' }, '有日期的走势待累计'));
    return;
  }
  const rows = v.history;
  const lo = Math.min(0, ...rows.map(r => r.value)), hi = Math.max(0, ...rows.map(r => r.value));
  const pad = Math.max(0.2, (hi - lo) * 0.15), min = lo - pad, max = hi + pad;
  const start = Date.parse(rows[0].date), span = Date.parse(rows.at(-1).date) - start;
  const end = width - 14;
  const x = r => 58 + (end - 58) * (Date.parse(r.date) - start) / span;
  const y = value => 190 - 170 * (value - min) / (max - min);
  for (const value of [min, 0, max]) {
    svg.append(svgEl('line', { x1: 58, x2: end, y1: y(value), y2: y(value), class: value === 0 ? 'trend-zero-line' : 'trend-grid-line' }));
    svg.append(svgEl('text', { x: 50, y: y(value) + 4, 'text-anchor': 'end', class: 'trend-label' }, value.toFixed(2)));
  }
  svg.append(svgEl('polyline', { points: rows.map(r => `${x(r).toFixed(2)},${y(r.value).toFixed(2)}`).join(' '), class: 'trend-line' }));
  for (const r of [rows[0], rows.at(-1)]) {
    svg.append(svgEl('text', { x: x(r), y: 212, 'text-anchor': r === rows[0] ? 'start' : 'end', class: 'trend-label' }, r.date));
  }
}
