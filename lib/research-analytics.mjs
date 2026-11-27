/*!
 * 前列腺癌随访与科研数据库 · 服务端科研统计与可视化计算引擎 (M4)
 * - Kaplan-Meier 生存曲线 + Greenwood 95%CI + Exact Log-Rank 检验 + Reverse KM 中位随访
 * - PSA 最佳反应瀑布图 (Waterfall Plot + PSA50/PSA90)
 * - 队列多线泳道图 (Swimmer Plot)
 * - 诊疗流向桑基图 (Treatment Sankey Flow)
 * - 科研三线基线表 (Auto Table 1 + Kruskal-Wallis / Chi-Square p 值)
 * Copyright © 2026 张子众 (Zhang Zizhong)
 * SPDX-License-Identifier: Apache-2.0
 */
import { ClinicalCore, CohortCore, applyMultiFilters } from './derived-index.mjs';

const DAYS_PER_MONTH = 30.4375;

function scopeWhere(user, filters) {
  const scopeAll = user && (user.role === 'admin' || user.role === 'researcher');
  const conds = ['deleted_at IS NULL'];
  const params = [];
  if (!scopeAll) { conds.push('owner = ?'); params.push(user ? user.username : ''); }
  if (filters) applyMultiFilters(conds, params, filters);
  return { sql: ' WHERE ' + conds.join(' AND '), params, scopeAll };
}

function moDiff(d1, d2) {
  if (!d1 || !d2) return null;
  const t1 = Date.parse(String(d1).slice(0, 10) + 'T00:00:00Z');
  const t2 = Date.parse(String(d2).slice(0, 10) + 'T00:00:00Z');
  if (isNaN(t1) || isNaN(t2) || t2 < t1) return null;
  return (t2 - t1) / (DAYS_PER_MONTH * 86400000);
}

/* ---------- 精确卡方上尾 p 值（正则不完全 Gamma 函数，零外部依赖） ---------- */
function logGamma(z) {
  const c = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5
  ];
  let x = z, y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += c[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function gammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 1; n <= 120; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
  }
  let b = x + 1 - a, c = 1 / 1e-30, d = 1 / b, h = d;
  for (let i = 1; i <= 120; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-30) d = 1e-30;
    c = b + an / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}
export function chiSqPValue(stat, df) {
  if (!Number.isFinite(stat) || stat < 0 || !Number.isFinite(df) || df < 1) return null;
  const p = 1 - gammaP(df / 2, stat / 2);
  return Math.max(0, Math.min(1, p));
}

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.slice().concat([b[i]]));
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    if (Math.abs(M[piv][i]) < 1e-12) return null;
    [M[i], M[piv]] = [M[piv], M[i]];
    const div = M[i][i];
    for (let c = i; c <= n; c++) M[i][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = M[r][i];
      for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c];
    }
  }
  return M.map(row => row[n]);
}

/* ---------- Kaplan-Meier 单组曲线 + Greenwood 95% CI ---------- */
export function kmCurve(records, atRiskTicks) {
  const recs = (records || []).filter(r => r && Number.isFinite(r.time) && r.time >= 0)
    .slice().sort((a, b) => a.time - b.time);
  const nTotal = recs.length;
  if (!nTotal) return { n: 0, events: 0, median: null, rates: {}, points: [], atRisk: [] };

  const byTime = new Map();
  for (const r of recs) {
    const t = Math.round(r.time * 1000) / 1000;
    if (!byTime.has(t)) byTime.set(t, { d: 0, c: 0 });
    const slot = byTime.get(t);
    if (r.event) slot.d++; else slot.c++;
  }
  const times = Array.from(byTime.keys()).sort((a, b) => a - b);
  let atRisk = nTotal;
  let surv = 1.0;
  let greenwoodSum = 0;
  let totalEvents = 0;
  let median = null;
  const points = [{ t: 0, s: 1, lo: 1, hi: 1, censored: 0, events: 0, atRisk: nTotal }];

  for (const t of times) {
    const { d, c } = byTime.get(t);
    if (d > 0) {
      totalEvents += d;
      if (atRisk > d) greenwoodSum += d / (atRisk * (atRisk - d));
      surv *= (1 - d / atRisk);
      const se = surv * Math.sqrt(Math.max(0, greenwoodSum));
      points.push({
        t, s: surv,
        lo: Math.max(0, surv - 1.96 * se),
        hi: Math.min(1, surv + 1.96 * se),
        events: d, censored: c, atRisk
      });
      if (median == null && surv <= 0.5) median = Math.round(t * 10) / 10;
    } else if (c > 0) {
      const se = surv * Math.sqrt(Math.max(0, greenwoodSum));
      points.push({
        t, s: surv,
        lo: Math.max(0, surv - 1.96 * se),
        hi: Math.min(1, surv + 1.96 * se),
        events: 0, censored: c, atRisk
      });
    }
    atRisk -= (d + c);
  }

  const rateAt = month => {
    let val = 1;
    let maxT = 0;
    for (const pt of points) {
      maxT = pt.t;
      if (pt.t <= month) val = pt.s;
      else break;
    }
    return maxT < month && val === points[points.length - 1].s && points[points.length - 1].atRisk === 0
      ? (val === 0 ? 0 : null)
      : Math.round(val * 1000) / 10;
  };
  const atRiskCounts = (atRiskTicks || [0, 12, 24, 36, 48, 60]).map(tk => ({
    t: tk,
    n: recs.filter(r => r.time >= tk).length
  }));
  return {
    n: nTotal,
    events: totalEvents,
    median,
    rates: { m12: rateAt(12), m36: rateAt(36), m60: rateAt(60) },
    points,
    atRisk: atRiskCounts
  };
}

/* ---------- 多组精确 Mantel-Cox Log-Rank 检验 ---------- */
export function logRankTest(groups) {
  const valid = (groups || []).filter(g => g && g.records && g.records.length > 0);
  const k = valid.length;
  if (k < 2) return { chi2: null, df: 0, p: null };

  const allEvents = new Set();
  valid.forEach(g => g.records.forEach(r => { if (r.event) allEvents.add(Math.round(r.time * 1000) / 1000); }));
  const times = Array.from(allEvents).sort((a, b) => a - b);
  if (!times.length) return { chi2: 0, df: k - 1, p: 1 };

  const O = new Array(k).fill(0);
  const E = new Array(k).fill(0);
  const V = Array.from({ length: k }, () => new Array(k).fill(0));

  for (const t of times) {
    const n = new Array(k).fill(0);
    const d = new Array(k).fill(0);
    let N = 0, D = 0;
    for (let j = 0; j < k; j++) {
      for (const r of valid[j].records) {
        const rt = Math.round(r.time * 1000) / 1000;
        if (rt >= t) {
          n[j]++;
          if (r.event && rt === t) d[j]++;
        }
      }
      N += n[j];
      D += d[j];
    }
    if (N <= 1 || D === 0) continue;
    for (let j = 0; j < k; j++) {
      O[j] += d[j];
      E[j] += (n[j] * D) / N;
    }
    const factor = (D * (N - D)) / (N * N * (N - 1));
    for (let a = 0; a < k; a++) {
      for (let b = 0; b < k; b++) {
        V[a][b] += factor * (a === b ? n[a] * (N - n[a]) : -n[a] * n[b]);
      }
    }
  }

  const m = k - 1;
  const diff = [];
  const Vsub = [];
  for (let i = 0; i < m; i++) {
    diff.push(O[i] - E[i]);
    Vsub.push(V[i].slice(0, m));
  }
  const sol = solveLinear(Vsub, diff);
  if (!sol) return { chi2: null, df: m, p: null };
  let chi2 = 0;
  for (let i = 0; i < m; i++) chi2 += diff[i] * sol[i];
  chi2 = Math.max(0, chi2);
  return { chi2: Math.round(chi2 * 1000) / 1000, df: m, p: chiSqPValue(chi2, m) };
}

/* ---------- 分组键映射 ---------- */
function groupLabelOf(row, groupBy) {
  if (!groupBy || groupBy === 'none') return '全队列';
  if (groupBy === 'risk') {
    const m = { low: '低危', fav: '中危(良好)', unfav: '中危(不良)', high: '高危', veryhigh: '极高危', regional: '区域(N1)', metastatic: '转移(M1)', insufficient: '未分层' };
    return m[row.risk_group] || '未分层';
  }
  if (groupBy === 'isup') return row.isup != null ? ('ISUP ' + row.isup) : '未评估';
  if (groupBy === 'treatment') {
    const m = { surgery: '根治手术', rt: '放疗', adt: 'ADT', adt_arpi: 'ADT+ARPI', arpi: 'ARPI', chemo: '化疗', as: '主动监测', ww: '观察等待', other: '其他' };
    return m[row.first_line_group] || '其他';
  }
  if (groupBy === 'mstage') return row.m_stage === 'M0' ? 'M0' : (/^M1|^m1/.test(row.m_stage || '') ? 'M1' : '未评估/Mx');
  if (groupBy === 'burden') return row.tumor_burden || '未评估';
  if (groupBy === 'age') {
    if (row.age_at_diag == null) return '未录';
    return row.age_at_diag < 65 ? '<65岁' : (row.age_at_diag < 75 ? '65–74岁' : '≥75岁');
  }
  if (groupBy === 'hrr') {
    try {
      const mo = JSON.parse(row.molecular_json || '{}');
      if (mo.hrr) return 'HRR 致病';
      if (mo.genomic) return 'NGS阴性/VUS';
      return '未检';
    } catch { return '未检'; }
  }
  return '全队列';
}

/* ========== 1. Kaplan-Meier 完整接口 ========== */
export function computeKaplanMeier(db, user, opts = {}) {
  const endpoint = String(opts.endpoint || 'os');
  const origin = String(opts.origin || 'diag');
  const groupBy = String(opts.groupBy || 'risk');
  const today = opts.today || ClinicalCore.localToday();

  const totalScope = db.prepare('SELECT COUNT(*) AS n FROM patient_derived_index' + scopeWhere(user, null).sql)
    .get(...scopeWhere(user, null).params).n;
  const w = scopeWhere(user, opts.filters);
  const rows = db.prepare('SELECT * FROM patient_derived_index' + w.sql).all(...w.params);

  const grouped = new Map();
  const revFuRecs = [];
  let eligible = 0;
  let excludedNoOrigin = 0;

  for (const r of rows) {
    const startDate = origin === 'surg' ? r.surg_date
      : origin === 'rt' ? r.rt_end_date
      : origin === 'adt' ? r.adt_start_date
      : r.diag_date;
    if (!startDate) { excludedNoOrigin++; continue; }

    const censorDate = r.death_date || r.lost_date || r.last_contact_date || today;
    let event = 0;
    let endDate = censorDate;
    if (endpoint === 'os') {
      if (r.death_flag && r.death_date) { event = 1; endDate = r.death_date; }
    } else if (endpoint === 'css') {
      const dc = String(r.death_cause || '').trim().toLowerCase();
      if (r.death_flag && r.death_date && (dc === 'prostate_cancer' || dc === 'pca' || /前列腺癌|prostate/.test(dc))) { event = 1; endDate = r.death_date; }
    } else if (endpoint === 'bcr') {
      if (r.bcr_flag && r.bcr_date && r.bcr_date >= startDate) { event = 1; endDate = r.bcr_date; }
    } else if (endpoint === 'crpc') {
      if (r.crpc_flag && r.crpc_date && r.crpc_date >= startDate) { event = 1; endDate = r.crpc_date; }
    } else if (endpoint === 'met') {
      if (r.met_event_flag && r.met_event_date && r.met_event_date >= startDate) { event = 1; endDate = r.met_event_date; }
    }
    const time = moDiff(startDate, endDate);
    if (time == null) { excludedNoOrigin++; continue; }
    eligible++;

    const fuTime = moDiff(startDate, censorDate);
    if (fuTime != null) revFuRecs.push({ time: fuTime, event: r.death_flag ? 0 : 1 });

    const gKey = groupLabelOf(r, groupBy);
    if (!grouped.has(gKey)) grouped.set(gKey, []);
    grouped.get(gKey).push({ id: r.patient_id, time, event });
  }

  let maxTime = 12;
  grouped.forEach(list => list.forEach(x => { if (x.time > maxTime) maxTime = x.time; }));
  const step = maxTime <= 24 ? 6 : (maxTime <= 72 ? 12 : 24);
  const ticks = [];
  for (let t = 0; t <= Math.ceil(maxTime / step) * step; t += step) ticks.push(t);
  if (ticks.length > 8) ticks.length = 8;

  const palette = ['#00694B', '#2A4E86', '#C2662D', '#A8443C', '#5A4A87', '#2A7480', '#B58900', '#6E7F78'];
  const groupsOut = Array.from(grouped.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 8)
    .map(([label, records], idx) => ({
      label,
      color: palette[idx % palette.length],
      ...kmCurve(records, ticks),
      _records: records
    }));

  const lr = logRankTest(groupsOut.map(g => ({ label: g.label, records: g._records })));
  const revKm = kmCurve(revFuRecs, ticks);
  groupsOut.forEach(g => delete g._records);

  return {
    consort: { totalScope, afterFilter: rows.length, eligible, excludedNoOrigin },
    endpoint, origin, groupBy,
    maxTime: Math.ceil(maxTime),
    ticks,
    logRank: lr,
    reverseKmMedianFollowup: revKm.median,
    groups: groupsOut
  };
}

/* ========== 2. PSA 最佳反应瀑布图 (Waterfall Plot) ========== */
export function computeWaterfall(db, user, opts = {}) {
  const w = scopeWhere(user, opts.filters);
  const isRes = user && user.role === 'researcher';
  const drugQ = String(opts.drug || '').trim().toLowerCase();
  const rows = db.prepare('SELECT patient_id, name, diag_date, current_regimen, risk_label, disease_label FROM patient_derived_index' + w.sql).all(...w.params);
  if (!rows.length) return { total: 0, evaluable: 0, psa50Rate: 0, psa90Rate: 0, bars: [] };

  const idSet = new Set(rows.map(r => r.patient_id));
  const rowMap = new Map(rows.map(r => [r.patient_id, r]));

  /* 批量查询治疗起点与 PSA 序列（无 N+1） */
  const ids = Array.from(idSet);
  const startByPid = new Map();
  const psaByPid = new Map();
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const sl = ids.slice(i, i + CHUNK);
    const qs = sl.map(() => '?').join(',');
    if (drugQ) {
      db.prepare(`SELECT patient_id, drug_name, start_date, end_date FROM medication_records WHERE patient_id IN (${qs}) ORDER BY start_date`).all(...sl).forEach(m => {
        if (String(m.drug_name || '').toLowerCase().includes(drugQ) && !startByPid.has(m.patient_id)) {
          startByPid.set(m.patient_id, { start: m.start_date, end: m.end_date || '', label: m.drug_name });
        }
      });
      db.prepare(`SELECT patient_id, regimen, start_date, end_date FROM treatment_lines WHERE patient_id IN (${qs}) ORDER BY line_no, start_date`).all(...sl).forEach(l => {
        if (String(l.regimen || '').toLowerCase().includes(drugQ) && !startByPid.has(l.patient_id)) {
          startByPid.set(l.patient_id, { start: l.start_date, end: l.end_date || '', label: l.regimen });
        }
      });
    } else {
      db.prepare(`SELECT patient_id, regimen, start_date, end_date FROM treatment_lines WHERE patient_id IN (${qs}) ORDER BY line_no, start_date`).all(...sl).forEach(l => {
        if (l.start_date && !startByPid.has(l.patient_id)) {
          startByPid.set(l.patient_id, { start: l.start_date, end: l.end_date || '', label: l.regimen });
        }
      });
      db.prepare(`SELECT patient_id, drug_name, start_date, end_date FROM medication_records WHERE patient_id IN (${qs}) ORDER BY start_date`).all(...sl).forEach(m => {
        if (m.start_date && !startByPid.has(m.patient_id)) {
          startByPid.set(m.patient_id, { start: m.start_date, end: m.end_date || '', label: m.drug_name });
        }
      });
      sl.forEach(pid => {
        if (!startByPid.has(pid)) {
          const meta = rowMap.get(pid);
          if (meta && meta.diag_date) {
            startByPid.set(pid, { start: meta.diag_date, end: '', label: meta.current_regimen || '基线' });
          }
        }
      });
    }
    db.prepare(`SELECT patient_id, rec_date, value, is_initial, is_below_lod FROM psa_records WHERE patient_id IN (${qs}) ORDER BY rec_date, id`).all(...sl).forEach(p => {
      if (!psaByPid.has(p.patient_id)) psaByPid.set(p.patient_id, []);
      psaByPid.get(p.patient_id).push(p);
    });
  }

  const bars = [];
  for (const id of ids) {
    const tx = startByPid.get(id);
    if (!tx || !tx.start) continue;
    const psas = psaByPid.get(id) || [];
    if (psas.length < 2) continue;
    const pre = psas.filter(x => x.rec_date <= tx.start);
    const base = pre.length ? pre[pre.length - 1] : psas[0];
    if (!base || !(Number(base.value) > 0)) continue;
    const post = psas.filter(x => x.rec_date > tx.start && (!tx.end || x.rec_date <= tx.end));
    if (!post.length) continue;
    const nadir = Math.min(...post.map(x => Number(x.value)));
    const rawPct = ((nadir - Number(base.value)) / Number(base.value)) * 100;
    const pct = Math.max(-100, Math.min(100, Math.round(rawPct * 10) / 10));
    const meta = rowMap.get(id);
    bars.push({
      id,
      name: isRes ? '***' : (meta ? meta.name : ''),
      regimen: tx.label || (meta ? meta.current_regimen : ''),
      basePsa: Number(base.value),
      nadirPsa: nadir,
      pct,
      rawPct: Math.round(rawPct * 10) / 10
    });
  }

  bars.sort((a, b) => b.pct - a.pct);
  const evaluable = bars.length;
  const psa50 = bars.filter(b => b.pct <= -50).length;
  const psa90 = bars.filter(b => b.pct <= -90).length;
  const psa02 = bars.filter(b => b.nadirPsa <= 0.2).length;

  /* 筛选下拉的全部可选项：当前队列里真实存在的药品与方案，带病例数。
     前端不再让医生手输药名（拼错/简写都会静默得到空图）。 */
  const drugOptions = [];
  const regimenOptions = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const sl = ids.slice(i, i + CHUNK);
    const qs = sl.map(() => '?').join(',');
    db.prepare(`SELECT drug_name AS name, COUNT(DISTINCT patient_id) AS n FROM medication_records
                WHERE patient_id IN (${qs}) AND drug_name IS NOT NULL AND drug_name <> ''
                GROUP BY drug_name`).all(...sl)
      .forEach(r => drugOptions.push({ name: String(r.name), count: Number(r.n) || 0 }));
    db.prepare(`SELECT regimen AS name, COUNT(DISTINCT patient_id) AS n FROM treatment_lines
                WHERE patient_id IN (${qs}) AND regimen IS NOT NULL AND regimen <> ''
                GROUP BY regimen`).all(...sl)
      .forEach(r => regimenOptions.push({ name: String(r.name), count: Number(r.n) || 0 }));
  }
  /* 分块会重复计数同一个名字，这里按名字合并病例数 */
  const mergeOptions = list => {
    const map = new Map();
    list.forEach(o => map.set(o.name, (map.get(o.name) || 0) + o.count));
    return Array.from(map, ([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  };

  /* 万例级瀑布图降采样：保持头尾和分位形态完全保真，最多渲染 180 柱 */
  let displayBars = bars;
  let sampled = false;
  if (bars.length > 180) {
    sampled = true;
    displayBars = Array.from({ length: 180 }, (_, i) => bars[Math.floor((i * (bars.length - 1)) / 179)]);
  }
  return {
    total: rows.length,
    evaluable,
    sampled,
    drug: drugQ,
    drugOptions: mergeOptions(drugOptions),
    regimenOptions: mergeOptions(regimenOptions),
    psa50Count: psa50,
    psa90Count: psa90,
    psa02Count: psa02,
    psa50Rate: evaluable ? Math.round((psa50 / evaluable) * 1000) / 10 : 0,
    psa90Rate: evaluable ? Math.round((psa90 / evaluable) * 1000) / 10 : 0,
    psa02Rate: evaluable ? Math.round((psa02 / evaluable) * 1000) / 10 : 0,
    bars: displayBars
  };
}

/* ========== 3. 队列多线泳道图 (Swimmer Plot) ========== */
export function computeSwimmer(db, user, opts = {}) {
  const w = scopeWhere(user, opts.filters);
  const isRes = user && user.role === 'researcher';
  const limit = Math.min(Math.max(Number(opts.limit) || 40, 5), 100);
  const rows = db.prepare(`
    SELECT patient_id, name, diag_date, followup_months, followup_status, risk_label,
           bcr_flag, bcr_date, crpc_flag, crpc_date, met_event_flag, met_event_date,
           death_flag, death_date, last_contact_date
    FROM patient_derived_index${w.sql}
    WHERE diag_date <> '' AND followup_months IS NOT NULL
    ORDER BY followup_months DESC
    LIMIT ?
  `.replace('WHERE diag_date', 'AND diag_date')).all(...w.params, limit);

  if (!rows.length) return { total: 0, maxMonths: 12, lanes: [] };
  const ids = rows.map(r => r.patient_id);
  const qs = ids.map(() => '?').join(',');
  const tlMap = new Map();
  db.prepare(`SELECT patient_id, line_no, setting, regimen, start_date, end_date FROM treatment_lines WHERE patient_id IN (${qs}) ORDER BY line_no, start_date`).all(...ids)
    .forEach(l => {
      if (!tlMap.has(l.patient_id)) tlMap.set(l.patient_id, []);
      tlMap.get(l.patient_id).push(l);
    });

  const colorMap = { surgery: '#2A4E86', rt: '#5A4A87', adt: '#E0AE33', adt_arpi: '#00694B', arpi: '#2A7480', chemo: '#C2662D', as: '#7FBFA5', ww: '#8B9A93', other: '#A0B0A8' };
  let maxM = 12;
  const lanes = rows.map(r => {
    const totalM = Math.max(0.5, Number(r.followup_months || 0));
    if (totalM > maxM) maxM = totalM;
    const lines = tlMap.get(r.patient_id) || [];
    const segs = lines.map((l, i) => {
      const s = Math.max(0, moDiff(r.diag_date, l.start_date) || 0);
      const nextStart = lines[i + 1] && lines[i + 1].start_date;
      const eDate = l.end_date || nextStart || r.death_date || r.last_contact_date;
      const e = Math.min(totalM, Math.max(s + 0.5, moDiff(r.diag_date, eDate) || totalM));
      const grp = CohortCore.classifyTreatment([l.setting, l.regimen].join(' '));
      return { s: Math.round(s * 10) / 10, e: Math.round(e * 10) / 10, group: grp, label: l.regimen || l.setting, color: colorMap[grp] || '#888' };
    });
    const events = [];
    if (r.bcr_flag && r.bcr_date) { const m = moDiff(r.diag_date, r.bcr_date); if (m != null) events.push({ m: Math.round(m * 10) / 10, kind: 'BCR', color: '#C2662D' }); }
    if (r.met_event_flag && r.met_event_date) { const m = moDiff(r.diag_date, r.met_event_date); if (m != null) events.push({ m: Math.round(m * 10) / 10, kind: '转移', color: '#A8443C' }); }
    if (r.crpc_flag && r.crpc_date) { const m = moDiff(r.diag_date, r.crpc_date); if (m != null) events.push({ m: Math.round(m * 10) / 10, kind: 'CRPC', color: '#7A2E28' }); }
    if (r.death_flag && r.death_date) { const m = moDiff(r.diag_date, r.death_date); if (m != null) events.push({ m: Math.round(m * 10) / 10, kind: '死亡', color: '#2c2c2c' }); }
    return {
      id: r.patient_id,
      name: isRes ? '***' : r.name,
      risk: r.risk_label,
      months: Math.round(totalM * 10) / 10,
      ongoing: r.followup_status === '在访',
      segs,
      events
    };
  });
  return { total: lanes.length, maxMonths: Math.ceil(maxM), lanes };
}

/* ========== 4. 诊疗路径桑基图 (Treatment Sankey Flow) ========== */
export function computeSankey(db, user, opts = {}) {
  const w = scopeWhere(user, opts.filters);
  const rows = db.prepare('SELECT patient_id, risk_group, first_line_group, disease_code FROM patient_derived_index' + w.sql).all(...w.params);
  if (!rows.length) return { total: 0, columns: [], links: [] };

  const line2Map = new Map();
  const ids = rows.map(r => r.patient_id);
  for (let i = 0; i < ids.length; i += 400) {
    const sl = ids.slice(i, i + 400);
    const qs = sl.map(() => '?').join(',');
    db.prepare(`SELECT patient_id, setting, regimen FROM treatment_lines WHERE patient_id IN (${qs}) AND line_no = 2 ORDER BY start_date`).all(...sl).forEach(l => {
      if (!line2Map.has(l.patient_id)) line2Map.set(l.patient_id, CohortCore.classifyTreatment([l.setting, l.regimen].join(' ')));
    });
  }

  const col0Label = r => {
    if (['low', 'fav', 'unfav'].includes(r.risk_group)) return '局限低/中危';
    if (['high', 'veryhigh'].includes(r.risk_group)) return '局限高/极高危';
    if (r.risk_group === 'regional') return '区域 (N1)';
    if (r.risk_group === 'metastatic') return '转移 (M1)';
    return '未分层';
  };
  const txLabel = k => ({ surgery: '根治手术', rt: '放疗', adt: '单纯ADT', adt_arpi: 'ADT+ARPI', arpi: 'ARPI', chemo: '化疗', as: '主动监测', ww: '观察等待' }[k] || '其他/未录');
  const outLabel = d => ({ stable: '稳定在访', bcr: '生化复发', persistent: '持续可测', metastasis: '转移', crpc: 'CRPC', death: '死亡', lost: '失访' }[d] || '待评估');

  const counts = [new Map(), new Map(), new Map(), new Map()];
  const links = new Map();
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const link = (c1, n1, c2, n2) => {
    const k = `${c1}|${n1}=>${c2}|${n2}`;
    links.set(k, (links.get(k) || 0) + 1);
  };

  for (const r of rows) {
    const a = col0Label(r);
    const b = txLabel(r.first_line_group);
    const l2 = line2Map.get(r.patient_id);
    const c = l2 ? ('2L: ' + txLabel(l2)) : '保持1线/未换线';
    const d = outLabel(r.disease_code);
    inc(counts[0], a); inc(counts[1], b); inc(counts[2], c); inc(counts[3], d);
    link(0, a, 1, b);
    link(1, b, 2, c);
    link(2, c, 3, d);
  }

  const colTitles = ['基线分层', '一线治疗', '二线演进', '当前结局'];
  const columns = counts.map((m, ci) => ({
    title: colTitles[ci],
    nodes: Array.from(m.entries()).sort((x, y) => y[1] - x[1]).map(([name, value]) => ({ name, value }))
  }));
  const linkList = Array.from(links.entries()).map(([k, value]) => {
    const [src, dst] = k.split('=>');
    const [sc, sn] = src.split('|');
    const [dc, dn] = dst.split('|');
    return { sc: Number(sc), sn, dc: Number(dc), dn, value };
  }).sort((a, b) => b.value - a.value);

  return { total: rows.length, columns, links: linkList };
}

/* ========== 5. 科研基线三线表生成器 (Auto Table 1) ========== */
function kruskalWallisP(groupsVals) {
  const valid = groupsVals.filter(g => g.length > 0);
  const k = valid.length;
  if (k < 2) return null;
  const all = [];
  valid.forEach((vals, gi) => vals.forEach(v => all.push({ v, gi })));
  const N = all.length;
  if (N < 3) return null;
  all.sort((a, b) => a.v - b.v);
  const rankSums = new Array(k).fill(0);
  let tieCorrection = 0;
  for (let i = 0; i < N;) {
    let j = i;
    while (j + 1 < N && all[j + 1].v === all[i].v) j++;
    const avgRank = (i + j) / 2 + 1;
    const t = j - i + 1;
    if (t > 1) tieCorrection += t * (t * t - 1);
    for (let u = i; u <= j; u++) rankSums[all[u].gi] += avgRank;
    i = j + 1;
  }
  let H = 0;
  for (let g = 0; g < k; g++) H += (rankSums[g] * rankSums[g]) / valid[g].length;
  H = (12 / (N * (N + 1))) * H - 3 * (N + 1);
  const denom = 1 - tieCorrection / (N * (N * N - 1));
  if (denom > 0) H /= denom;
  return chiSqPValue(Math.max(0, H), k - 1);
}

function chiSquareContP(table) {
  const R = table.length;
  const C = R ? table[0].length : 0;
  if (R < 2 || C < 2) return null;
  const rowSums = table.map(r => r.reduce((s, x) => s + x, 0));
  const colSums = new Array(C).fill(0);
  let N = 0;
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) { colSums[c] += table[r][c]; N += table[r][c]; }
  if (N === 0) return null;
  let stat = 0, activeR = 0, activeC = 0;
  for (let r = 0; r < R; r++) if (rowSums[r] > 0) activeR++;
  for (let c = 0; c < C; c++) if (colSums[c] > 0) activeC++;
  if (activeR < 2 || activeC < 2) return null;
  for (let r = 0; r < R; r++) {
    if (!rowSums[r]) continue;
    for (let c = 0; c < C; c++) {
      if (!colSums[c]) continue;
      const exp = (rowSums[r] * colSums[c]) / N;
      stat += ((table[r][c] - exp) ** 2) / exp;
    }
  }
  return chiSqPValue(stat, (activeR - 1) * (activeC - 1));
}

function fmtCont(vals) {
  if (!vals.length) return '—';
  const med = CohortCore.median(vals);
  const [q1, q3] = CohortCore.iqr(vals);
  const mean = vals.reduce((s, x) => s + x, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, vals.length - 1));
  return `${med.toFixed(1)} [${q1.toFixed(1)}, ${q3.toFixed(1)}] (${mean.toFixed(1)}±${sd.toFixed(1)})`;
}

/* ---------- 标准化均差 SMD（万例大样本下替代单纯 p 值衡量组间均衡度） ---------- */
function smdContinuous(groupsVals) {
  const valid = groupsVals.filter(g => g.length >= 2);
  if (valid.length < 2) return null;
  const stats = valid.map(g => {
    const mean = g.reduce((s, x) => s + x, 0) / g.length;
    const v = g.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, g.length - 1);
    return { mean, v };
  });
  let sum = 0, pairs = 0;
  for (let i = 0; i < stats.length; i++) {
    for (let j = i + 1; j < stats.length; j++) {
      const denom = Math.sqrt((stats[i].v + stats[j].v) / 2);
      sum += denom > 1e-9 ? Math.abs(stats[i].mean - stats[j].mean) / denom : 0;
      pairs++;
    }
  }
  return pairs ? Math.round((sum / pairs) * 1000) / 1000 : null;
}

function smdCategorical(matrix, groupSizes) {
  const G = groupSizes.length;
  if (G < 2) return null;
  let sum = 0, pairs = 0;
  for (let a = 0; a < G; a++) {
    for (let b = a + 1; b < G; b++) {
      if (!groupSizes[a] || !groupSizes[b]) continue;
      let maxD = 0;
      for (let r = 0; r < matrix.length; r++) {
        const pa = matrix[r][a] / groupSizes[a];
        const pb = matrix[r][b] / groupSizes[b];
        const den = Math.sqrt((pa * (1 - pa) + pb * (1 - pb)) / 2);
        const d = den > 1e-9 ? Math.abs(pa - pb) / den : 0;
        if (d > maxD) maxD = d;
      }
      sum += maxD;
      pairs++;
    }
  }
  return pairs ? Math.round((sum / pairs) * 1000) / 1000 : null;
}

export function computeTable1(db, user, opts = {}) {
  const groupBy = String(opts.groupBy || 'risk');
  const w = scopeWhere(user, opts.filters);
  const rows = db.prepare(`
    SELECT pdi.*, p.bmi, p.charlson, p.ecog
    FROM patient_derived_index pdi
    LEFT JOIN patients p ON p.id = pdi.patient_id
  ` + w.sql.replace(/\b(deleted_at|owner|diag_date|age_at_diag|risk_group|m_stage|c_t_stage|isup|disease_code|exposure_json|molecular_json|followup_months|followup_status)\b/g, 'pdi.$1')).all(...w.params);

  const gMap = new Map();
  for (const r of rows) {
    const gk = groupLabelOf(r, groupBy);
    if (!gMap.has(gk)) gMap.set(gk, []);
    gMap.get(gk).push(r);
  }
  const groups = Array.from(gMap.entries()).sort((a, b) => b[1].length - a[1].length).slice(0, 6);
  const groupHeaders = groups.map(([name, list]) => ({ name, n: list.length }));
  const groupSizes = groups.map(([, list]) => list.length);

  const outRows = [];
  const addCont = (label, fn) => {
    const allVals = rows.map(fn).filter(v => v != null && Number.isFinite(v));
    if (!allVals.length) return;
    const gVals = groups.map(([, list]) => list.map(fn).filter(v => v != null && Number.isFinite(v)));
    const p = groups.length >= 2 ? kruskalWallisP(gVals) : null;
    const smd = groups.length >= 2 ? smdContinuous(gVals) : null;
    outRows.push({
      type: 'cont',
      label,
      overall: fmtCont(allVals),
      values: gVals.map(fmtCont),
      p,
      smd,
      test: groups.length === 2 ? 'Mann-Whitney U' : (groups.length > 2 ? 'Kruskal-Wallis' : '')
    });
  };
  const addCat = (title, cats, fn) => {
    const matrix = cats.map(c => groups.map(([, list]) => list.filter(r => fn(r) === c.key).length));
    const p = groups.length >= 2 ? chiSquareContP(matrix) : null;
    const smd = groups.length >= 2 ? smdCategorical(matrix, groupSizes) : null;
    outRows.push({ type: 'group', label: title, overall: '', values: groups.map(() => ''), p, smd, test: groups.length >= 2 ? 'Chi-square' : '' });
    cats.forEach((c, ci) => {
      const ovN = rows.filter(r => fn(r) === c.key).length;
      if (ovN === 0) return;
      outRows.push({
        type: 'cat',
        label: '　' + c.label,
        overall: `${ovN} (${rows.length ? ((ovN / rows.length) * 100).toFixed(1) : '0.0'}%)`,
        values: groups.map(([, list], gi) => {
          const n = matrix[ci][gi];
          return `${n} (${list.length ? ((n / list.length) * 100).toFixed(1) : '0.0'}%)`;
        }),
        p: null, smd: null, test: ''
      });
    });
  };

  addCont('诊断年龄 (岁)', r => r.age_at_diag);
  addCont('诊断 PSA (ng/mL)', r => r.diag_psa);
  addCont('PSA 最低值 Nadir (ng/mL)', r => r.nadir_psa);
  addCont('BMI (kg/m²)', r => r.bmi);
  addCont('Charlson 合并症指数', r => r.charlson);
  addCont('随访时间 (月)', r => r.followup_months);
  addCont('系统治疗线数', r => r.line_count);
  addCat('cT 分期', [
    { key: 'T1', label: 'cT1' }, { key: 'T2', label: 'cT2' }, { key: 'T3', label: 'cT3' },
    { key: 'T4', label: 'cT4' }, { key: 'unknown', label: '未录' }
  ], r => r.c_t_stage || 'unknown');
  addCat('M 分期', [
    { key: 'M0', label: 'M0' }, { key: 'M1a', label: 'M1a' }, { key: 'M1b', label: 'M1b' },
    { key: 'M1c', label: 'M1c' }, { key: 'm1_nos', label: 'M1(未细分)' }, { key: 'unknown', label: '未评估/Mx' }
  ], r => r.m_stage || 'unknown');
  addCat('ISUP 分级分组', [
    { key: '1', label: 'ISUP 1' }, { key: '2', label: 'ISUP 2' }, { key: '3', label: 'ISUP 3' },
    { key: '4', label: 'ISUP 4' }, { key: '5', label: 'ISUP 5' }, { key: 'unknown', label: '未评估' }
  ], r => r.isup != null ? String(r.isup) : 'unknown');
  addCat('结局事件（累计）', [
    { key: 'bcr', label: '生化复发 (BCR)' },
    { key: 'crpc', label: '去势抵抗 (CRPC)' },
    { key: 'death', label: '死亡' }
  ], r => r.death_flag ? 'death' : (r.crpc_flag ? 'crpc' : (r.bcr_flag ? 'bcr' : 'none')));

  return {
    total: rows.length,
    groupBy,
    groupHeaders,
    rows: outRows
  };
}
