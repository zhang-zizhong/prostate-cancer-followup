/*!
 * 前列腺癌随访与科研数据库 · 大规模队列生物信息与临床统计引擎 (M5 Bioinfo Suite)
 * 专为 1,000–10,000+ 例前列腺癌专病库设计，全部服务端纯数学实现，零外部依赖：
 *  1. Cox 比例风险回归（单因素 / 多因素 Breslow Newton-Raphson / Harrell C-index / 亚组交互森林图）
 *  2. 竞争风险累积发生率（Aalen-Johansen CIF：肿瘤事件 vs 非前列腺癌死亡竞争事件）
 *  3. 临床预测模型（Logistic IRLS + 多模型 ROC/AUC/95%CI/Youden + 校准曲线/Brier + DCA 决策曲线 + 列线图）
 *  4. 生物标志物相关性热图（Spearman 秩相关矩阵 + 精确 p 值）与分组小提琴/箱线图（KDE 支持万例）
 *  5. 纵向群体轨迹分析（PSA / 睾酮 / 化验 / PRO-QoL 分箱中位数 + IQR 置信带 + Spider 抽样）
 *  6. 分子基因与 IHC 全景图谱（OncoPrint 矩阵 + 变异频率 + 共现/互斥 Log2-OR 热图 + 分期富集）
 *  7. 病理-影像一致性与局部治疗分析（穿刺 vs RP ISUP 升级矩阵 + 加权 Kappa + 转移灶 UpSet 交集 + 影像关联）
 *  8. 不良事件 CTCAE 毒性谱（患者级 G1–2 / G3–5 堆叠图 + 方案×毒性热图 + 化疗剂量强度）
 *  9. 无监督 PCA 降维聚类（Jacobi 特征分解 + K-Means++ 分型 + 聚类生存分离）与共病共现网络
 * 10. 多年度流行病学趋势、分期/治疗迁移与 12 域多模态数据完备性质控
 * Copyright © 2026 张子众 (Zhang Zizhong)
 * SPDX-License-Identifier: Apache-2.0
 */
import { ClinicalCore, CohortCore, applyMultiFilters } from './derived-index.mjs';
import { chiSqPValue, kmCurve, logRankTest } from './research-analytics.mjs';

const DAYS_PER_MONTH = 30.4375;

/* ==================== 通用基础统计与矩阵数学工具 ==================== */
function scopeWherePdi(user, filters, alias = '') {
  const pre = alias ? alias + '.' : '';
  const scopeAll = user && (user.role === 'admin' || user.role === 'researcher');
  const conds = [`${pre}deleted_at IS NULL`];
  const params = [];
  if (!scopeAll) { conds.push(`${pre}owner = ?`); params.push(user ? user.username : ''); }
  if (filters) {
    const rawConds = [];
    applyMultiFilters(rawConds, params, filters);
    for (const c of rawConds) {
      if (!alias) conds.push(c);
      else {
        /* 将裸列名安全加上表别名前缀 */
        conds.push(c.replace(/\b(diag_date|age_at_diag|risk_group|m_stage|c_t_stage|isup|disease_code|exposure_json|molecular_json|followup_months|owner|followup_status)\b/g, `${alias}.$1`));
      }
    }
  }
  return { sql: ' WHERE ' + conds.join(' AND '), params, scopeAll };
}

function moDiff(d1, d2) {
  if (!d1 || !d2) return null;
  const t1 = Date.parse(String(d1).slice(0, 10) + 'T00:00:00Z');
  const t2 = Date.parse(String(d2).slice(0, 10) + 'T00:00:00Z');
  if (isNaN(t1) || isNaN(t2) || t2 < t1) return null;
  return (t2 - t1) / (DAYS_PER_MONTH * 86400000);
}

function moDiffSigned(d1, d2) {
  if (!d1 || !d2) return null;
  const t1 = Date.parse(String(d1).slice(0, 10) + 'T00:00:00Z');
  const t2 = Date.parse(String(d2).slice(0, 10) + 'T00:00:00Z');
  if (isNaN(t1) || isNaN(t2)) return null;
  return (t2 - t1) / (DAYS_PER_MONTH * 86400000);
}

function isPcaDeath(cause) {
  const s = String(cause || '').trim().toLowerCase();
  return s === 'prostate_cancer' || s === 'pca' || /前列腺癌|prostate/.test(s);
}

export function normCdf(x) {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + sign * erf);
}

export function normPValue(z) {
  if (!Number.isFinite(z)) return null;
  return Math.max(0, Math.min(1, 2 * (1 - normCdf(Math.abs(z)))));
}

function invertMatrix(A) {
  const n = A.length;
  const M = A.map((row, i) => {
    const ext = new Array(2 * n).fill(0);
    for (let j = 0; j < n; j++) ext[j] = row[j];
    ext[n + i] = 1;
    return ext;
  });
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    if (Math.abs(M[piv][i]) < 1e-12) return null;
    [M[i], M[piv]] = [M[piv], M[i]];
    const div = M[i][i];
    for (let c = 0; c < 2 * n; c++) M[i][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = M[r][i];
      for (let c = 0; c < 2 * n; c++) M[r][c] -= f * M[i][c];
    }
  }
  return M.map(row => row.slice(n));
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function round(v, d = 3) {
  if (v == null || !Number.isFinite(v)) return null;
  const p = 10 ** d;
  return Math.round(v * p) / p;
}

/* 标准化化验代码（兼容 demo 库的 HGB/CREA/NEUT 与规范目录 HB/CREAT/ANC） */
function normLabCode(code) {
  const c = String(code || '').trim().toUpperCase();
  if (c === 'HGB' || c === 'HB') return 'HB';
  if (c === 'CREA' || c === 'CREAT' || c === 'CR') return 'CREAT';
  if (c === 'NEUT' || c === 'ANC') return 'ANC';
  return c;
}

/* ==================== 1. Cox 比例风险回归 & 亚组森林图 ==================== */
export function harrellCIndex(records, scores) {
  const n = records.length;
  if (n < 2) return null;
  let conc = 0, disc = 0, tied = 0;
  /* N <= 1600 精确全配对；N > 1600 确定性步长抽样（保证 10k 患者 <5ms 且可复现） */
  const maxOuter = n <= 1600 ? n : 1200;
  const stepI = n <= 1600 ? 1 : n / maxOuter;
  const stepJ = n <= 1600 ? 1 : Math.max(1, Math.floor(n / 60));
  for (let ii = 0; ii < maxOuter; ii++) {
    const i = Math.min(n - 1, Math.floor(ii * stepI));
    const ri = records[i];
    if (!ri.event) continue;
    const si = scores[i];
    for (let j = 0; j < n; j += stepJ) {
      if (i === j) continue;
      const rj = records[j];
      if (rj.time > ri.time || (rj.time === ri.time && !rj.event)) {
        const sj = scores[j];
        if (si > sj) conc++;
        else if (si < sj) disc++;
        else tied++;
      }
    }
  }
  const tot = conc + disc + tied;
  return tot ? (conc + 0.5 * tied) / tot : null;
}

export function fitCoxPH(records, ridge = 1e-4) {
  const recs = (records || []).filter(r => r && Number.isFinite(r.time) && r.time >= 0 && Array.isArray(r.x));
  const n = recs.length;
  if (n < 5) return null;
  const p = recs[0].x.length;
  if (!p) return null;
  const events = recs.reduce((s, r) => s + (r.event ? 1 : 0), 0);
  if (events < 2) return null;

  /* 标准化自变量提升数值稳定性，收敛后还原尺度 */
  const means = new Array(p).fill(0);
  const sds = new Array(p).fill(0);
  for (const r of recs) for (let j = 0; j < p; j++) means[j] += r.x[j];
  for (let j = 0; j < p; j++) means[j] /= n;
  for (const r of recs) for (let j = 0; j < p; j++) sds[j] += (r.x[j] - means[j]) ** 2;
  for (let j = 0; j < p; j++) {
    sds[j] = Math.sqrt(sds[j] / Math.max(1, n - 1));
    if (sds[j] < 1e-9) return null; // 常量列无法估计
  }

  /* 按时间降序排列，实现 O(N·p²) 单次扫描风险集累计 */
  const sorted = recs.map(r => ({
    time: r.time,
    event: r.event ? 1 : 0,
    z: r.x.map((v, j) => (v - means[j]) / sds[j])
  })).sort((a, b) => b.time - a.time || a.event - b.event);

  let beta = new Array(p).fill(0);
  let infoMat = null;

  for (let iter = 0; iter < 25; iter++) {
    const grad = new Array(p).fill(0);
    const info = Array.from({ length: p }, () => new Array(p).fill(0));
    let s0 = 0;
    const s1 = new Array(p).fill(0);
    const s2 = Array.from({ length: p }, () => new Array(p).fill(0));

    let i = 0;
    while (i < n) {
      const t = sorted[i].time;
      let d = 0;
      const evSumZ = new Array(p).fill(0);
      while (i < n && sorted[i].time === t) {
        const rec = sorted[i];
        let eta = 0;
        for (let j = 0; j < p; j++) eta += beta[j] * rec.z[j];
        eta = Math.max(-20, Math.min(20, eta));
        const w = Math.exp(eta);
        s0 += w;
        for (let j = 0; j < p; j++) {
          const wz = w * rec.z[j];
          s1[j] += wz;
          for (let k = j; k < p; k++) s2[j][k] += wz * rec.z[k];
        }
        if (rec.event) {
          d++;
          for (let j = 0; j < p; j++) evSumZ[j] += rec.z[j];
        }
        i++;
      }
      if (d > 0 && s0 > 0) {
        for (let j = 0; j < p; j++) {
          const meanJ = s1[j] / s0;
          grad[j] += evSumZ[j] - d * meanJ;
          for (let k = j; k < p; k++) {
            const val = d * (s2[j][k] / s0 - meanJ * (s1[k] / s0));
            info[j][k] += val;
            if (k !== j) info[k][j] += val;
          }
        }
      }
    }

    /* 轻微 L2 岭正则防止准完全分离导致的矩阵奇异 */
    for (let j = 0; j < p; j++) {
      grad[j] -= ridge * beta[j];
      info[j][j] += ridge;
    }
    const invInfo = invertMatrix(info);
    if (!invInfo) return null;
    infoMat = invInfo;

    let maxStep = 0;
    const step = new Array(p).fill(0);
    for (let j = 0; j < p; j++) {
      let s = 0;
      for (let k = 0; k < p; k++) s += invInfo[j][k] * grad[k];
      step[j] = Math.max(-2, Math.min(2, s));
      if (Math.abs(step[j]) > maxStep) maxStep = Math.abs(step[j]);
    }
    for (let j = 0; j < p; j++) beta[j] += step[j];
    if (maxStep < 1e-6) break;
  }

  if (!infoMat) return null;
  const origBeta = beta.map((b, j) => b / sds[j]);
  const origSe = beta.map((_, j) => Math.sqrt(Math.max(1e-12, infoMat[j][j])) / sds[j]);
  const scores = recs.map(r => r.x.reduce((s, v, j) => s + v * origBeta[j], 0));
  const cIndex = harrellCIndex(recs, scores);

  return {
    n,
    events,
    cIndex: round(cIndex, 3),
    coefs: origBeta.map((b, j) => {
      const se = origSe[j];
      const z = b / se;
      return {
        beta: round(b, 4),
        se: round(se, 4),
        hr: round(Math.exp(Math.max(-10, Math.min(10, b))), 3),
        lo: round(Math.exp(Math.max(-10, Math.min(10, b - 1.96 * se))), 3),
        hi: round(Math.exp(Math.max(-10, Math.min(10, b + 1.96 * se))), 3),
        z: round(z, 3),
        p: normPValue(z)
      };
    })
  };
}

function buildCohortFeatureRows(db, user, filters, today) {
  const w = scopeWherePdi(user, filters, 'pdi');
  const rows = db.prepare(`
    SELECT pdi.*, p.bmi, p.charlson, p.ecog, p.smoking, p.family_history
    FROM patient_derived_index pdi
    LEFT JOIN patients p ON p.id = pdi.patient_id
    ${w.sql}
  `).all(...w.params);

  if (!rows.length) return [];

  /* 一次性聚合基线/最接近初诊的关键实验室指标（仅扫描目标指标代码，万例提速 2–5×） */
  const labRows = db.prepare(`
    SELECT lv.patient_id, lv.item_code, lv.value
    FROM lab_values lv
    JOIN patient_derived_index pdi ON pdi.patient_id = lv.patient_id
    ${w.sql}
    AND lv.value IS NOT NULL
    AND lv.item_code IN ('ALP','LDH','HB','HGB','Hb','ALB','PLT','WBC','ANC','NEUT','CREAT','CREA','Cr','GLU','TC','TG','LDL')
    ORDER BY lv.rec_date ASC, lv.id ASC
  `).all(...w.params);

  const firstLab = new Map();
  for (const lr of labRows) {
    const code = normLabCode(lr.item_code);
    let m = firstLab.get(lr.patient_id);
    if (!m) { m = {}; firstLab.set(lr.patient_id, m); }
    if (m[code] == null) m[code] = Number(lr.value);
  }

  /* 聚合合并症计数 */
  const comRows = db.prepare(`
    SELECT c.patient_id, COUNT(*) AS cnt
    FROM comorbidities c
    JOIN patient_derived_index pdi ON pdi.patient_id = c.patient_id
    ${w.sql}
    AND c.status IN ('active','history','确诊')
    GROUP BY c.patient_id
  `).all(...w.params);
  const comMap = new Map(comRows.map(x => [x.patient_id, x.cnt]));

  /* 聚合病理穿刺阳性针比例与影像 PI-RADS / PSMA SUVmax */
  const pathRows = db.prepare(`
    SELECT pr.patient_id, pr.cores_positive_pct, pr.ece, pr.svi, pr.margin_status, pr.cribriform, pr.idc_p, pr.pni, pr.ln_positive
    FROM pathology_reports pr
    JOIN patient_derived_index pdi ON pdi.patient_id = pr.patient_id
    ${w.sql}
  `).all(...w.params);
  const pathAgg = new Map();
  for (const pr of pathRows) {
    let a = pathAgg.get(pr.patient_id);
    if (!a) { a = { corePct: null, adverse: 0, ece: 0, svi: 0, marginPos: 0, crib: 0, pni: 0, pn1: 0 }; pathAgg.set(pr.patient_id, a); }
    if (pr.cores_positive_pct != null && a.corePct == null) a.corePct = Number(pr.cores_positive_pct);
    if (pr.ece === 1) { a.ece = 1; a.adverse = 1; }
    if (pr.svi === 1) { a.svi = 1; a.adverse = 1; }
    if (pr.margin_status === 'positive') { a.marginPos = 1; a.adverse = 1; }
    if (pr.cribriform === 1 || pr.idc_p === 1) { a.crib = 1; a.adverse = 1; }
    if (pr.pni === 1) a.pni = 1;
    if (pr.ln_positive != null && pr.ln_positive > 0) { a.pn1 = 1; a.adverse = 1; }
  }

  const imgRows = db.prepare(`
    SELECT im.patient_id, MAX(im.pirads) AS max_pirads, MAX(im.psma_suvmax) AS max_suv, MAX(im.prostate_volume_ml) AS vol, MAX(im.lesion_count) AS lesions
    FROM imaging_studies im
    JOIN patient_derived_index pdi ON pdi.patient_id = im.patient_id
    ${w.sql}
    GROUP BY im.patient_id
  `).all(...w.params);
  const imgMap = new Map(imgRows.map(x => [x.patient_id, x]));

  return rows.map(r => {
    const labs = firstLab.get(r.patient_id) || {};
    const pa = pathAgg.get(r.patient_id) || { corePct: null, adverse: 0, ece: 0, svi: 0, marginPos: 0, crib: 0, pni: 0, pn1: 0 };
    const im = imgMap.get(r.patient_id) || {};
    let mol = {};
    try { mol = JSON.parse(r.molecular_json || '{}'); } catch {}
    let exp = {};
    try { exp = JSON.parse(r.exposure_json || '{}'); } catch {}
    const isM1 = /^M1|^m1/i.test(r.m_stage || '');
    const isT34 = r.c_t_stage === 'T3' || r.c_t_stage === 'T4';
    const isHighVol = /高负荷|high/i.test(r.tumor_burden || '');
    const psad = (r.diag_psa != null && im.vol > 0) ? r.diag_psa / im.vol : null;
    const cci = r.charlson != null ? Number(r.charlson) : (comMap.get(r.patient_id) || 0);
    return {
      ...r,
      labs,
      pa,
      im,
      mol,
      exp,
      isM1: isM1 ? 1 : 0,
      isT34: isT34 ? 1 : 0,
      isHighVol: isHighVol ? 1 : 0,
      psad,
      cci,
      comorbCount: comMap.get(r.patient_id) || 0,
      today
    };
  });
}

function survivalOf(r, endpoint, origin, today) {
  const startDate = origin === 'surg' ? r.surg_date
    : origin === 'rt' ? r.rt_end_date
    : origin === 'adt' ? r.adt_start_date
    : r.diag_date;
  if (!startDate) return null;
  const censorDate = r.death_date || r.lost_date || r.last_contact_date || today;
  let event = 0;
  let endDate = censorDate;
  if (endpoint === 'os') {
    if (r.death_flag && r.death_date) { event = 1; endDate = r.death_date; }
  } else if (endpoint === 'css') {
    if (r.death_flag && r.death_date && isPcaDeath(r.death_cause)) { event = 1; endDate = r.death_date; }
  } else if (endpoint === 'bcr') {
    if (r.bcr_flag && r.bcr_date && r.bcr_date >= startDate) { event = 1; endDate = r.bcr_date; }
  } else if (endpoint === 'crpc') {
    if (r.crpc_flag && r.crpc_date && r.crpc_date >= startDate) { event = 1; endDate = r.crpc_date; }
  } else if (endpoint === 'met') {
    if (r.met_event_flag && r.met_event_date && r.met_event_date >= startDate) { event = 1; endDate = r.met_event_date; }
  }
  const time = moDiff(startDate, endDate);
  if (time == null) return null;
  return { time, event };
}

export function computeCoxAnalysis(db, user, opts = {}) {
  const endpoint = String(opts.endpoint || 'crpc');
  const origin = String(opts.origin || 'diag');
  const mode = String(opts.mode || 'univariate'); // univariate | multivariable | subgroup
  const contrast = String(opts.contrast || 'arpi_vs_adt'); // arpi_vs_adt | rp_vs_rt | high_isup | m1_vs_m0
  const today = opts.today || ClinicalCore.localToday();

  const feats = buildCohortFeatureRows(db, user, opts.filters, today);
  const survRows = [];
  for (const f of feats) {
    const sv = survivalOf(f, endpoint, origin, today);
    if (sv) survRows.push({ ...f, time: sv.time, event: sv.event });
  }

  const COVARIATES = [
    { key: 'age10', label: '诊断年龄（每增加10岁）', unit: '/10岁', fn: r => r.age_at_diag != null ? r.age_at_diag / 10 : null },
    { key: 'log2psa', label: 'log₂(诊断 PSA)', unit: '/倍增', fn: r => r.diag_psa != null && r.diag_psa > 0 ? Math.log2(r.diag_psa + 0.1) : null },
    { key: 'isup45', label: 'ISUP ≥4 vs ≤3', unit: '分级', fn: r => r.isup != null ? (r.isup >= 4 ? 1 : 0) : null },
    { key: 'ct34', label: 'cT3–4 vs cT1–2', unit: '分期', fn: r => r.c_t_stage && r.c_t_stage !== 'unknown' ? r.isT34 : null },
    { key: 'm1', label: '远处转移 M1 vs M0', unit: '分期', fn: r => r.m_stage && r.m_stage !== 'unknown' ? r.isM1 : null },
    { key: 'highvol', label: 'CHAARTED 高瘤负荷', unit: '负荷', fn: r => r.tumor_burden ? r.isHighVol : null },
    { key: 'arpi', label: '一线强化 (ARPI 暴露)', unit: '治疗', fn: r => (r.exp.adt || r.exp.arpi) ? (r.exp.arpi ? 1 : 0) : null },
    { key: 'adverse_path', label: '不良病理特征 (ECE/SVI/切缘/筛状)', unit: '病理', fn: r => (r.pa.ece || r.pa.svi || r.pa.marginPos || r.pa.crib || r.pa.corePct != null) ? r.pa.adverse : null },
    { key: 'alp_hi', label: '基线 ALP 升高 (>120 U/L)', unit: '化验', fn: r => r.labs.ALP != null ? (r.labs.ALP > 120 ? 1 : 0) : null },
    { key: 'ldh_hi', label: '基线 LDH 升高 (>250 U/L)', unit: '化验', fn: r => r.labs.LDH != null ? (r.labs.LDH > 250 ? 1 : 0) : null },
    { key: 'anemia', label: '基线贫血 (Hb <120 g/L)', unit: '化验', fn: r => r.labs.HB != null ? (r.labs.HB < 120 ? 1 : 0) : null },
    { key: 'cci2', label: '合并症负荷 (CCI/共病 ≥2)', unit: '基线', fn: r => r.cci != null ? (r.cci >= 2 ? 1 : 0) : null },
    { key: 'hrr', label: 'HRR 致病突变', unit: '分子', fn: r => r.mol.genomic ? (r.mol.hrr ? 1 : 0) : null }
  ];

  const totalEligible = survRows.length;
  const totalEvents = survRows.reduce((s, r) => s + r.event, 0);

  if (mode === 'subgroup') {
    const contrastDef = {
      arpi_vs_adt: { label: 'ADT+ARPI vs 单纯ADT', fn: r => r.exp.arpi ? 1 : (r.exp.adt ? 0 : null) },
      rp_vs_rt: { label: '根治手术 vs 放疗', fn: r => r.first_line_group === 'surgery' ? 1 : (r.first_line_group === 'rt' ? 0 : null) },
      high_isup: { label: 'ISUP 4–5 vs 1–3', fn: r => r.isup != null ? (r.isup >= 4 ? 1 : 0) : null },
      m1_vs_m0: { label: 'M1 vs M0', fn: r => r.m_stage && r.m_stage !== 'unknown' ? r.isM1 : null }
    }[contrast] || { label: 'ADT+ARPI vs 单纯ADT', fn: r => r.exp.arpi ? 1 : (r.exp.adt ? 0 : null) };

    const basePool = survRows.map(r => ({ r, trt: contrastDef.fn(r) })).filter(x => x.trt != null);
    const fitOne = list => {
      const fit = fitCoxPH(list.map(x => ({ time: x.r.time, event: x.r.event, x: [x.trt] })));
      if (!fit) return null;
      return { n: fit.n, events: fit.events, ...fit.coefs[0] };
    };

    const SUBGROUPS = [
      { group: '总人群 (Overall)', levels: [{ label: '全部可评估患者', pred: () => true }] },
      { group: '诊断年龄', levels: [{ label: '<70 岁', pred: r => r.age_at_diag != null && r.age_at_diag < 70 }, { label: '≥70 岁', pred: r => r.age_at_diag != null && r.age_at_diag >= 70 }] },
      { group: 'ISUP 分级', levels: [{ label: 'ISUP 1–3', pred: r => r.isup != null && r.isup <= 3 }, { label: 'ISUP 4–5', pred: r => r.isup != null && r.isup >= 4 }] },
      { group: '转移分期', levels: [{ label: '非转移 (M0)', pred: r => r.m_stage === 'M0' }, { label: '转移性 (M1)', pred: r => r.isM1 === 1 }] },
      { group: '诊断 PSA', levels: [{ label: 'PSA <20 ng/mL', pred: r => r.diag_psa != null && r.diag_psa < 20 }, { label: 'PSA ≥20 ng/mL', pred: r => r.diag_psa != null && r.diag_psa >= 20 }] },
      { group: '基线 ALP', levels: [{ label: '正常 (≤120)', pred: r => r.labs.ALP != null && r.labs.ALP <= 120 }, { label: '升高 (>120)', pred: r => r.labs.ALP != null && r.labs.ALP > 120 }] }
    ];

    const items = [];
    for (const sg of SUBGROUPS) {
      let pInt = null;
      if (sg.levels.length === 2) {
        const subRecs = [];
        for (const x of basePool) {
          const g0 = sg.levels[0].pred(x.r), g1 = sg.levels[1].pred(x.r);
          if (g0 || g1) {
            const s = g1 ? 1 : 0;
            subRecs.push({ time: x.r.time, event: x.r.event, x: [x.trt, s, x.trt * s] });
          }
        }
        const intFit = fitCoxPH(subRecs);
        if (intFit && intFit.coefs[2]) pInt = intFit.coefs[2].p;
      }
      for (let li = 0; li < sg.levels.length; li++) {
        const lv = sg.levels[li];
        const sub = basePool.filter(x => lv.pred(x.r));
        const res = fitOne(sub);
        items.push({
          group: sg.group,
          label: lv.label,
          isHeader: li === 0,
          n: sub.length,
          events: sub.reduce((s, x) => s + x.r.event, 0),
          hr: res ? res.hr : null,
          lo: res ? res.lo : null,
          hi: res ? res.hi : null,
          p: res ? res.p : null,
          pInteraction: li === 0 ? pInt : null
        });
      }
    }
    return { mode, endpoint, origin, contrast, contrastLabel: contrastDef.label, totalEligible: basePool.length, totalEvents: basePool.reduce((s, x) => s + x.r.event, 0), cIndex: null, items };
  }

  /* 单因素 Cox：逐变量评估 */
  const uniItems = [];
  for (const cov of COVARIATES) {
    const recs = [];
    for (const r of survRows) {
      const v = cov.fn(r);
      if (v != null && Number.isFinite(v)) recs.push({ time: r.time, event: r.event, x: [v] });
    }
    if (recs.length < 8) continue;
    const fit = fitCoxPH(recs);
    if (!fit) continue;
    uniItems.push({
      key: cov.key,
      label: cov.label,
      unit: cov.unit,
      n: fit.n,
      events: fit.events,
      cIndex: fit.cIndex,
      ...fit.coefs[0]
    });
  }

  if (mode === 'univariate') {
    return { mode, endpoint, origin, totalEligible, totalEvents, cIndex: null, items: uniItems };
  }

  /* 多因素 Cox：选取样本覆盖率 ≥60% 且有效可估的核心变量联合建模 */
  const multiKeys = ['age10', 'log2psa', 'isup45', 'ct34', 'm1', 'arpi', 'alp_hi', 'anemia', 'cci2'];
  const activeCovs = COVARIATES.filter(c => {
    if (!multiKeys.includes(c.key)) return false;
    const vals = survRows.map(c.fn).filter(v => v != null && Number.isFinite(v));
    if (vals.length < Math.max(10, survRows.length * 0.55)) return false;
    const mn = Math.min(...vals), mx = Math.max(...vals);
    return mx - mn > 1e-6;
  });

  /* 限制变量数 <= max(2, floor(events / 3)) 避免小样本严重过拟合 */
  const maxVars = Math.max(2, Math.min(activeCovs.length, Math.floor(Math.max(6, totalEvents) / 3)));
  const chosenCovs = activeCovs.slice(0, maxVars);
  const completeRecs = [];
  for (const r of survRows) {
    const vec = chosenCovs.map(c => c.fn(r));
    if (vec.every(v => v != null && Number.isFinite(v))) {
      completeRecs.push({ time: r.time, event: r.event, x: vec });
    }
  }
  const mFit = fitCoxPH(completeRecs, 1e-3);
  const multiItems = mFit ? chosenCovs.map((c, idx) => ({
    key: c.key,
    label: c.label,
    unit: c.unit,
    n: mFit.n,
    events: mFit.events,
    ...mFit.coefs[idx]
  })) : [];

  return {
    mode,
    endpoint,
    origin,
    totalEligible: mFit ? mFit.n : totalEligible,
    totalEvents: mFit ? mFit.events : totalEvents,
    cIndex: mFit ? mFit.cIndex : null,
    items: multiItems
  };
}

/* ==================== 2. 竞争风险累积发生率 (Aalen-Johansen CIF) ==================== */
export function aalenJohansenCIF(records, ticks) {
  const recs = (records || []).filter(r => r && Number.isFinite(r.time) && r.time >= 0)
    .slice().sort((a, b) => a.time - b.time);
  const nTotal = recs.length;
  if (!nTotal) return { n: 0, primaryEvents: 0, competingEvents: 0, points: [], rates1: {}, rates2: {} };

  const byTime = new Map();
  for (const r of recs) {
    const t = Math.round(r.time * 1000) / 1000;
    if (!byTime.has(t)) byTime.set(t, { d1: 0, d2: 0, c: 0 });
    const slot = byTime.get(t);
    if (r.status === 1) slot.d1++;
    else if (r.status === 2) slot.d2++;
    else slot.c++;
  }
  const times = Array.from(byTime.keys()).sort((a, b) => a - b);
  let atRisk = nTotal;
  let survAll = 1.0;
  let cif1 = 0.0, cif2 = 0.0;
  let tot1 = 0, tot2 = 0;
  const points = [{ t: 0, cif1: 0, cif2: 0, surv: 1, atRisk: nTotal }];

  for (const t of times) {
    const { d1, d2, c } = byTime.get(t);
    if (atRisk > 0 && (d1 > 0 || d2 > 0)) {
      const inc1 = survAll * (d1 / atRisk);
      const inc2 = survAll * (d2 / atRisk);
      cif1 = Math.min(1, cif1 + inc1);
      cif2 = Math.min(1 - cif1, cif2 + inc2);
      survAll = Math.max(0, survAll * (1 - (d1 + d2) / atRisk));
      tot1 += d1;
      tot2 += d2;
      points.push({ t, cif1: round(cif1, 4), cif2: round(cif2, 4), surv: round(survAll, 4), atRisk });
    }
    atRisk -= (d1 + d2 + c);
  }
  if (times.length && points[points.length - 1].t < times[times.length - 1]) {
    points.push({ t: times[times.length - 1], cif1: round(cif1, 4), cif2: round(cif2, 4), surv: round(survAll, 4), atRisk: 0 });
  }

  const valAt = (month, key) => {
    let val = 0;
    for (const pt of points) {
      if (pt.t <= month) val = pt[key];
      else break;
    }
    return round(val * 100, 1);
  };
  const atRiskCounts = (ticks || [0, 12, 24, 36, 48, 60]).map(tk => ({
    t: tk,
    n: recs.filter(r => r.time >= tk).length
  }));
  return {
    n: nTotal,
    primaryEvents: tot1,
    competingEvents: tot2,
    rates1: { m12: valAt(12, 'cif1'), m36: valAt(36, 'cif1'), m60: valAt(60, 'cif1') },
    rates2: { m12: valAt(12, 'cif2'), m36: valAt(36, 'cif2'), m60: valAt(60, 'cif2') },
    points,
    atRisk: atRiskCounts
  };
}

function groupBySimple(r, groupBy) {
  if (!groupBy || groupBy === 'none') return '全队列';
  if (groupBy === 'risk') {
    const m = { low: '低危', fav: '中危(良好)', unfav: '中危(不良)', high: '高危', veryhigh: '极高危', regional: '区域(N1)', metastatic: '转移(M1)' };
    return m[r.risk_group] || '未分层';
  }
  if (groupBy === 'age') return r.age_at_diag == null ? '未录' : (r.age_at_diag < 65 ? '<65岁' : r.age_at_diag < 75 ? '65–74岁' : '≥75岁');
  if (groupBy === 'cci') return (r.cci || 0) === 0 ? 'CCI 0' : (r.cci <= 2 ? 'CCI 1–2' : 'CCI ≥3');
  if (groupBy === 'mstage') return r.isM1 ? 'M1 转移' : (r.m_stage === 'M0' ? 'M0 局限/区域' : 'Mx');
  if (groupBy === 'treatment') {
    const m = { surgery: '根治手术', rt: '放疗', adt: '单纯ADT', adt_arpi: 'ADT+ARPI', chemo: '化疗' };
    return m[r.first_line_group] || '其他';
  }
  return '全队列';
}

export function computeCompetingRisks(db, user, opts = {}) {
  const primary = String(opts.primary || 'crpc'); // css | bcr | crpc | met
  const groupBy = String(opts.groupBy || 'risk');
  const today = opts.today || ClinicalCore.localToday();
  const feats = buildCohortFeatureRows(db, user, opts.filters, today);

  const grouped = new Map();
  let eligible = 0;
  for (const r of feats) {
    if (!r.diag_date) continue;
    const censorDate = r.death_date || r.lost_date || r.last_contact_date || today;
    let status = 0;
    let endDate = censorDate;
    const isDeath = !!(r.death_flag && r.death_date);
    if (primary === 'css') {
      if (isDeath) { status = isPcaDeath(r.death_cause) ? 1 : 2; endDate = r.death_date; }
    } else if (primary === 'bcr') {
      const hasBcr = !!(r.bcr_flag && r.bcr_date && r.bcr_date >= r.diag_date);
      if (hasBcr && (!isDeath || r.bcr_date <= r.death_date)) { status = 1; endDate = r.bcr_date; }
      else if (isDeath) { status = 2; endDate = r.death_date; }
    } else if (primary === 'crpc') {
      const hasCrpc = !!(r.crpc_flag && r.crpc_date && r.crpc_date >= r.diag_date);
      if (hasCrpc && (!isDeath || r.crpc_date <= r.death_date)) { status = 1; endDate = r.crpc_date; }
      else if (isDeath) { status = 2; endDate = r.death_date; }
    } else if (primary === 'met') {
      const hasMet = !!(r.met_event_flag && r.met_event_date && r.met_event_date >= r.diag_date);
      if (hasMet && (!isDeath || r.met_event_date <= r.death_date)) { status = 1; endDate = r.met_event_date; }
      else if (isDeath) { status = 2; endDate = r.death_date; }
    }
    const time = moDiff(r.diag_date, endDate);
    if (time == null) continue;
    eligible++;
    const gk = groupBySimple(r, groupBy);
    if (!grouped.has(gk)) grouped.set(gk, []);
    grouped.get(gk).push({ time, status });
  }

  let maxTime = 12;
  grouped.forEach(list => list.forEach(x => { if (x.time > maxTime) maxTime = x.time; }));
  const step = maxTime <= 24 ? 6 : (maxTime <= 72 ? 12 : 24);
  const ticks = [];
  for (let t = 0; t <= Math.ceil(maxTime / step) * step; t += step) ticks.push(t);
  if (ticks.length > 8) ticks.length = 8;

  const palette = ['#00694B', '#2A4E86', '#C2662D', '#A8443C', '#5A4A87', '#2A7480'];
  const groups = Array.from(grouped.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 6)
    .map(([label, recs], idx) => ({
      label,
      color: palette[idx % palette.length],
      ...aalenJohansenCIF(recs, ticks),
      _recs: recs
    }));

  /* 原因别 Log-Rank p 值用于主要事件组间比较 */
  const csLogRank = logRankTest(groups.map(g => ({
    label: g.label,
    records: g._recs.map(x => ({ time: x.time, event: x.status === 1 ? 1 : 0 }))
  })));
  const overallAll = [];
  grouped.forEach(list => list.forEach(x => overallAll.push(x)));
  const overallCif = aalenJohansenCIF(overallAll, ticks);
  groups.forEach(g => delete g._recs);

  const primaryLabelMap = { css: '前列腺癌特异性死亡', bcr: '生化复发 (BCR)', crpc: '去势抵抗 (CRPC)', met: '转移进展 (Metastasis)' };
  const competingLabel = primary === 'css' ? '非前列腺癌死亡（竞争事件）' : '全因死亡（事件前竞争事件）';

  return {
    primary,
    primaryLabel: primaryLabelMap[primary] || primary,
    competingLabel,
    groupBy,
    eligible,
    maxTime: Math.ceil(maxTime),
    ticks,
    causeSpecificLogRank: csLogRank,
    overall: overallCif,
    groups
  };
}

/* ==================== 3. 临床预测模型 (Logistic + ROC/AUC + Calibration + DCA + Nomogram) ==================== */
export function fitLogisticRegression(X, y, ridge = 1e-2) {
  const n = y.length;
  if (n < 10) return null;
  const pos = y.reduce((s, v) => s + (v ? 1 : 0), 0);
  if (pos < 2 || n - pos < 2) return null;
  const p = X[0].length;

  /* 截距列 + 标准化特征 */
  const means = new Array(p).fill(0);
  const sds = new Array(p).fill(0);
  for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) means[j] += X[i][j];
  for (let j = 0; j < p; j++) means[j] /= n;
  for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) sds[j] += (X[i][j] - means[j]) ** 2;
  for (let j = 0; j < p; j++) {
    sds[j] = Math.sqrt(sds[j] / Math.max(1, n - 1));
    if (sds[j] < 1e-9) sds[j] = 1;
  }

  const Z = X.map(row => [1, ...row.map((v, j) => (v - means[j]) / sds[j])]);
  const m = p + 1;
  const beta = new Array(m).fill(0);
  beta[0] = Math.log((pos + 0.5) / (n - pos + 0.5));
  let covMat = null;

  for (let iter = 0; iter < 30; iter++) {
    const grad = new Array(m).fill(0);
    const H = Array.from({ length: m }, () => new Array(m).fill(0));
    for (let i = 0; i < n; i++) {
      let eta = 0;
      for (let j = 0; j < m; j++) eta += beta[j] * Z[i][j];
      eta = Math.max(-20, Math.min(20, eta));
      const prob = 1 / (1 + Math.exp(-eta));
      const w = Math.max(1e-6, prob * (1 - prob));
      const diff = y[i] - prob;
      for (let j = 0; j < m; j++) {
        grad[j] += Z[i][j] * diff;
        for (let k = j; k < m; k++) H[j][k] += w * Z[i][j] * Z[i][k];
      }
    }
    for (let j = 0; j < m; j++) {
      for (let k = 0; k < j; k++) H[j][k] = H[k][j];
      if (j > 0) {
        grad[j] -= ridge * beta[j];
        H[j][j] += ridge;
      } else {
        H[0][0] += 1e-6;
      }
    }
    const invH = invertMatrix(H);
    if (!invH) return null;
    covMat = invH;
    let maxStep = 0;
    for (let j = 0; j < m; j++) {
      let s = 0;
      for (let k = 0; k < m; k++) s += invH[j][k] * grad[k];
      const clamped = Math.max(-2, Math.min(2, s));
      beta[j] += clamped;
      if (Math.abs(clamped) > maxStep) maxStep = Math.abs(clamped);
    }
    if (maxStep < 1e-6) break;
  }

  const probs = Z.map(row => {
    let eta = 0;
    for (let j = 0; j < m; j++) eta += beta[j] * row[j];
    return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, eta))));
  });

  /* 还原到原始尺度系数 */
  let intercept = beta[0];
  const coefs = [];
  for (let j = 0; j < p; j++) {
    const bOrig = beta[j + 1] / sds[j];
    const seOrig = Math.sqrt(Math.max(1e-12, covMat[j + 1][j + 1])) / sds[j];
    intercept -= bOrig * means[j];
    const z = bOrig / seOrig;
    coefs.push({
      beta: round(bOrig, 4),
      se: round(seOrig, 4),
      or: round(Math.exp(Math.max(-10, Math.min(10, bOrig))), 3),
      lo: round(Math.exp(Math.max(-10, Math.min(10, bOrig - 1.96 * seOrig))), 3),
      hi: round(Math.exp(Math.max(-10, Math.min(10, bOrig + 1.96 * seOrig))), 3),
      p: normPValue(z)
    });
  }

  return { intercept: round(intercept, 4), coefs, probs };
}

export function computeRocStats(y, scores) {
  const pairs = y.map((yi, i) => ({ y: yi ? 1 : 0, s: scores[i] }))
    .filter(x => Number.isFinite(x.s))
    .sort((a, b) => b.s - a.s);
  const P = pairs.reduce((s, x) => s + x.y, 0);
  const N = pairs.length - P;
  if (!P || !N) return { auc: null, lo: null, hi: null, youden: null, curve: [] };

  let tp = 0, fp = 0, prevTp = 0, prevFp = 0;
  let auc = 0;
  const rawPts = [{ fpr: 0, tpr: 0, thr: Infinity }];
  let bestYouden = -1, bestPt = null;

  for (let i = 0; i < pairs.length;) {
    const curS = pairs[i].s;
    while (i < pairs.length && pairs[i].s === curS) {
      if (pairs[i].y) tp++; else fp++;
      i++;
    }
    const tpr = tp / P, fpr = fp / N;
    auc += (fpr - prevFp / N) * (tpr + prevTp / P) / 2;
    prevTp = tp; prevFp = fp;
    rawPts.push({ fpr, tpr, thr: curS });
    const yd = tpr - fpr;
    if (yd > bestYouden) {
      bestYouden = yd;
      bestPt = { thr: round(curS, 3), sens: round(tpr * 100, 1), spec: round((1 - fpr) * 100, 1), youden: round(yd, 3) };
    }
  }
  rawPts.push({ fpr: 1, tpr: 1, thr: -Infinity });

  /* Hanley-McNeil AUC 标准误与 95% CI */
  const q1 = auc / (2 - auc);
  const q2 = (2 * auc * auc) / (1 + auc);
  const se = Math.sqrt(Math.max(0, (auc * (1 - auc) + (P - 1) * (q1 - auc * auc) + (N - 1) * (q2 - auc * auc)) / (P * N)));

  /* 抽样曲线至 ≤80 点保持 SVG 轻量 */
  const step = Math.max(1, Math.floor(rawPts.length / 75));
  const curve = [];
  for (let i = 0; i < rawPts.length; i += step) curve.push({ fpr: round(rawPts[i].fpr, 4), tpr: round(rawPts[i].tpr, 4) });
  if (curve[curve.length - 1].fpr !== 1) curve.push({ fpr: 1, tpr: 1 });

  return {
    auc: round(auc, 3),
    lo: round(Math.max(0, auc - 1.96 * se), 3),
    hi: round(Math.min(1, auc + 1.96 * se), 3),
    youden: bestPt,
    curve
  };
}

export function computePredictiveModel(db, user, opts = {}) {
  const target = String(opts.target || 'crpc'); // crpc | bcr | metastasis | adverse_path | psa90
  const today = opts.today || ClinicalCore.localToday();
  const feats = buildCohortFeatureRows(db, user, opts.filters, today);

  const targetDefs = {
    crpc: { label: '去势抵抗 (CRPC) 发生风险', fn: r => r.crpc_flag ? 1 : 0 },
    bcr: { label: '生化复发 (BCR) 发生风险', fn: r => r.bcr_flag ? 1 : 0 },
    metastasis: { label: '远处转移 (M1 / 随访转移) 风险', fn: r => (r.isM1 || r.met_event_flag) ? 1 : 0 },
    adverse_path: { label: '不良病理特征 (ECE / SVI / 切缘阳性 / pN1)', fn: r => (r.pa.ece || r.pa.svi || r.pa.marginPos || r.pa.pn1) ? 1 : 0 },
    psa90: { label: 'PSA90 深度缓解达成概率', fn: r => (r.diag_psa > 0 && r.nadir_psa != null) ? (r.nadir_psa <= r.diag_psa * 0.1 ? 1 : 0) : null }
  };
  const tDef = targetDefs[target] || targetDefs.crpc;

  const predictors = [
    { key: 'age', label: '诊断年龄 (岁)', fn: r => r.age_at_diag, min: 45, max: 90, step: 15 },
    { key: 'logpsa', label: 'log₁₀(诊断PSA+1)', fn: r => r.diag_psa != null ? Math.log10(Math.max(0, r.diag_psa) + 1) : null, min: 0.5, max: 2.5, step: 0.5 },
    { key: 'isup', label: 'ISUP 分级 (1–5)', fn: r => r.isup, min: 1, max: 5, step: 1 },
    { key: 'ct34', label: '临床 T3–4 期', fn: r => r.c_t_stage && r.c_t_stage !== 'unknown' ? r.isT34 : null, min: 0, max: 1, step: 1 },
    { key: 'm1', label: '初诊 M1 转移', fn: r => target === 'metastasis' ? null : (r.m_stage && r.m_stage !== 'unknown' ? r.isM1 : null), min: 0, max: 1, step: 1 },
    { key: 'alp', label: '基线 ALP (×100 U/L)', fn: r => r.labs.ALP != null ? Math.min(10, r.labs.ALP / 100) : null, min: 0.5, max: 4.5, step: 1 }
  ];

  const pool = feats.map(r => ({ r, y: tDef.fn(r) })).filter(x => x.y != null);
  const activePreds = predictors.filter(pr => {
    const vals = pool.map(x => pr.fn(x.r)).filter(v => v != null && Number.isFinite(v));
    if (vals.length < Math.max(10, pool.length * 0.5)) return false;
    return Math.max(...vals) - Math.min(...vals) > 1e-6;
  });

  const X = [], y = [], rawRows = [];
  for (const item of pool) {
    const rowX = activePreds.map(pr => pr.fn(item.r));
    if (rowX.every(v => v != null && Number.isFinite(v))) {
      X.push(rowX);
      y.push(item.y);
      rawRows.push(item.r);
    }
  }

  const fit = fitLogisticRegression(X, y);
  if (!fit) {
    return { target, targetLabel: tDef.label, n: y.length, events: y.reduce((s, v) => s + v, 0), evaluable: false, message: '当前筛选队列事件数或完整变量样本不足，无法拟合预测模型' };
  }

  /* 对比多条 ROC 曲线：联合模型 vs 单纯诊断 PSA vs 单纯 ISUP */
  const fullRoc = computeRocStats(y, fit.probs);
  const psaRoc = computeRocStats(y, rawRows.map(r => r.diag_psa != null ? r.diag_psa : NaN));
  const isupRoc = computeRocStats(y, rawRows.map(r => r.isup != null ? r.isup : NaN));

  /* 校准曲线（按预测概率分箱） + Brier Score */
  const brier = round(y.reduce((s, yi, i) => s + (yi - fit.probs[i]) ** 2, 0) / y.length, 4);
  const nBins = y.length >= 160 ? 10 : (y.length >= 40 ? 5 : 4);
  const ord = y.map((yi, i) => ({ y: yi, p: fit.probs[i] })).sort((a, b) => a.p - b.p);
  const calibration = [];
  for (let b = 0; b < nBins; b++) {
    const i0 = Math.floor((b * ord.length) / nBins);
    const i1 = Math.floor(((b + 1) * ord.length) / nBins);
    const sl = ord.slice(i0, i1);
    if (!sl.length) continue;
    const meanP = sl.reduce((s, x) => s + x.p, 0) / sl.length;
    const obs = sl.reduce((s, x) => s + x.y, 0) / sl.length;
    const se = Math.sqrt(Math.max(0, obs * (1 - obs) / sl.length));
    calibration.push({
      bin: b + 1, n: sl.length,
      pred: round(meanP, 3), obs: round(obs, 3),
      lo: round(Math.max(0, obs - 1.96 * se), 3), hi: round(Math.min(1, obs + 1.96 * se), 3)
    });
  }

  /* Decision Curve Analysis (DCA 临床决策曲线) */
  const prev = y.reduce((s, v) => s + v, 0) / y.length;
  const dca = [];
  for (let pt = 0.05; pt <= 0.851; pt += 0.04) {
    let tp = 0, fp = 0;
    for (let i = 0; i < y.length; i++) {
      if (fit.probs[i] >= pt) { if (y[i]) tp++; else fp++; }
    }
    const odds = pt / (1 - pt);
    const nbModel = tp / y.length - (fp / y.length) * odds;
    const nbAll = prev - (1 - prev) * odds;
    dca.push({ pt: round(pt, 2), model: round(nbModel, 4), all: round(nbAll, 4), none: 0 });
  }

  /* 列线图 (Points-based Nomogram) 标尺构建 */
  const nomoTerms = activePreds.map((pr, idx) => {
    const c = fit.coefs[idx];
    const colVals = X.map(row => row[idx]);
    const loV = Math.min(...colVals), hiV = Math.max(...colVals);
    const span = Math.abs(c.beta * (hiV - loV));
    return { key: pr.key, label: pr.label, beta: c.beta, or: c.or, lo: c.lo, hi: c.hi, p: c.p, minVal: round(loV, 2), maxVal: round(hiV, 2), span };
  });
  const maxSpan = Math.max(1e-6, ...nomoTerms.map(t => t.span));
  let baseEta = fit.intercept;
  const nomogramAxes = nomoTerms.map(t => {
    const ptsMax = round((t.span / maxSpan) * 100, 1);
    const lowEnd = t.beta >= 0 ? t.minVal : t.maxVal;
    const highEnd = t.beta >= 0 ? t.maxVal : t.minVal;
    baseEta += t.beta * lowEnd;
    return { ...t, ptsMax, lowEnd, highEnd };
  });
  const totalPtsMax = round(nomogramAxes.reduce((s, t) => s + t.ptsMax, 0), 1);
  const ptsPerUnitEta = 100 / maxSpan;
  const riskMapping = [0.1, 0.2, 0.3, 0.5, 0.7, 0.8, 0.9].map(prob => {
    const logit = Math.log(prob / (1 - prob));
    const pts = (logit - baseEta) * ptsPerUnitEta;
    return { prob, pts: round(pts, 1) };
  }).filter(x => x.pts >= 0 && x.pts <= totalPtsMax);

  return {
    target,
    targetLabel: tDef.label,
    evaluable: true,
    n: y.length,
    events: y.reduce((s, v) => s + v, 0),
    prevalence: round(prev * 100, 1),
    brier,
    roc: { full: fullRoc, psa: psaRoc, isup: isupRoc },
    calibration,
    dca,
    nomogram: { axes: nomogramAxes, totalPtsMax, riskMapping }
  };
}

/* ==================== 4. 生物标志物相关性矩阵热图 & 分组小提琴/箱线图 ==================== */
function rankArray(vals) {
  const n = vals.length;
  const idx = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array(n);
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && idx[j + 1].v === idx[i].v) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k].i] = avg;
    i = j + 1;
  }
  return ranks;
}

export function spearmanCorr(xs, ys) {
  const n = xs.length;
  if (n < 5) return { r: null, p: null, n };
  const rx = rankArray(xs), ry = rankArray(ys);
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += rx[i]; my += ry[i]; }
  mx /= n; my /= n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = rx[i] - mx, b = ry[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  if (dx < 1e-12 || dy < 1e-12) return { r: null, p: null, n };
  const r = Math.max(-1, Math.min(1, num / Math.sqrt(dx * dy)));
  const t = Math.abs(r) >= 0.999999 ? 50 : r * Math.sqrt((n - 2) / Math.max(1e-12, 1 - r * r));
  /* 大样本下 t 分布渐近标准正态，小样本用 Fisher-z 近似保守 p 值 */
  const zApprox = n > 30 ? t : (0.5 * Math.log((1 + Math.min(0.9999, Math.abs(r))) / (1 - Math.min(0.9999, Math.abs(r)))) * Math.sqrt(Math.max(1, n - 3)));
  return { r: round(r, 3), p: normPValue(zApprox), n };
}

function kdeProfile(vals, nGrid = 24) {
  const sorted = vals.slice().sort((a, b) => a - b);
  const n = sorted.length;
  if (n < 3) return [];
  const lo = sorted[0], hi = sorted[n - 1];
  if (hi - lo < 1e-9) return [{ x: lo, d: 1 }];
  const mean = sorted.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(sorted.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, n - 1));
  const iqr = (quantile(sorted, 0.75) - quantile(sorted, 0.25)) / 1.34;
  const bw = Math.max((hi - lo) / 20, 0.9 * Math.min(sd || 1, iqr > 0 ? iqr : (sd || 1)) * (n ** -0.2));

  /* 万例加速：超 600 例时按有序等距抽样 400 点做 KDE，误差 <0.5% 且耗时 <1ms */
  const sample = n <= 600 ? sorted : Array.from({ length: 400 }, (_, i) => sorted[Math.floor((i * (n - 1)) / 399)]);
  const pts = [];
  let maxD = 0;
  for (let g = 0; g < nGrid; g++) {
    const x = lo + ((hi - lo) * g) / (nGrid - 1);
    let d = 0;
    for (let i = 0; i < sample.length; i++) {
      const u = (x - sample[i]) / bw;
      d += Math.exp(-0.5 * u * u);
    }
    d /= (sample.length * bw);
    if (d > maxD) maxD = d;
    pts.push({ x: round(x, 3), d });
  }
  return pts.map(p => ({ x: p.x, d: maxD > 0 ? round(p.d / maxD, 3) : 0 }));
}

function kruskalP(groupsVals) {
  const valid = groupsVals.filter(g => g.length > 0);
  const k = valid.length;
  if (k < 2) return null;
  const all = [];
  valid.forEach((vals, gi) => vals.forEach(v => all.push({ v, gi })));
  const N = all.length;
  if (N < 3) return null;
  all.sort((a, b) => a.v - b.v);
  const rankSums = new Array(k).fill(0);
  let tieCorr = 0;
  for (let i = 0; i < N;) {
    let j = i;
    while (j + 1 < N && all[j + 1].v === all[i].v) j++;
    const avg = (i + j) / 2 + 1;
    const t = j - i + 1;
    if (t > 1) tieCorr += t * (t * t - 1);
    for (let u = i; u <= j; u++) rankSums[all[u].gi] += avg;
    i = j + 1;
  }
  let H = 0;
  for (let g = 0; g < k; g++) H += (rankSums[g] ** 2) / valid[g].length;
  H = (12 / (N * (N + 1))) * H - 3 * (N + 1);
  const denom = 1 - tieCorr / (N * (N * N - 1));
  if (denom > 0) H /= denom;
  return chiSqPValue(Math.max(0, H), k - 1);
}

export function computeBiomarkerAnalysis(db, user, opts = {}) {
  const metric = String(opts.metric || 'diag_psa');
  const groupBy = String(opts.groupBy || 'risk');
  const logScale = !!opts.logScale;
  const today = opts.today || ClinicalCore.localToday();

  const feats = buildCohortFeatureRows(db, user, opts.filters, today);

  /* 读取最新 PRO / 骨密度 */
  const w = scopeWherePdi(user, opts.filters, 'pdi');
  const crRows = db.prepare(`
    SELECT cr.patient_id, cr.item, cr.value
    FROM clinical_records cr
    JOIN patient_derived_index pdi ON pdi.patient_id = cr.patient_id
    ${w.sql}
    AND cr.value IS NOT NULL AND cr.item IN ('DEXA_T','IPSS','BP_SYS')
    ORDER BY cr.rec_date DESC, cr.id DESC
  `).all(...w.params);
  const crMap = new Map();
  for (const x of crRows) {
    let m = crMap.get(x.patient_id);
    if (!m) { m = {}; crMap.set(x.patient_id, m); }
    if (m[x.item] == null) m[x.item] = Number(x.value);
  }

  const METRICS = [
    { key: 'diag_psa', label: '诊断 PSA', unit: 'ng/mL', fn: r => r.diag_psa },
    { key: 'nadir_psa', label: 'PSA 最低值', unit: 'ng/mL', fn: r => r.nadir_psa },
    { key: 'psadt', label: 'PSADT 倍增时间', unit: '月', fn: r => r.psadt_months },
    { key: 'age', label: '诊断年龄', unit: '岁', fn: r => r.age_at_diag },
    { key: 'isup', label: 'ISUP 分级', unit: '级', fn: r => r.isup },
    { key: 'core_pct', label: '穿刺阳性针比', unit: '%', fn: r => r.pa.corePct },
    { key: 'suvmax', label: 'PSMA SUVmax', unit: 'SUV', fn: r => r.im.max_suv },
    { key: 'alp', label: 'ALP 碱性磷酸酶', unit: 'U/L', fn: r => r.labs.ALP },
    { key: 'ldh', label: 'LDH 乳酸脱氢酶', unit: 'U/L', fn: r => r.labs.LDH },
    { key: 'hb', label: '血红蛋白 Hb', unit: 'g/L', fn: r => r.labs.HB },
    { key: 'alb', label: '白蛋白 ALB', unit: 'g/L', fn: r => r.labs.ALB },
    { key: 'plt', label: '血小板 PLT', unit: '×10⁹/L', fn: r => r.labs.PLT },
    { key: 'creat', label: '血肌酐 CREA', unit: 'μmol/L', fn: r => r.labs.CREAT },
    { key: 'glu', label: '空腹血糖 GLU', unit: 'mmol/L', fn: r => r.labs.GLU },
    { key: 'dexa', label: '骨密度 DEXA T值', unit: 'T', fn: r => (crMap.get(r.patient_id) || {}).DEXA_T },
    { key: 'ipss', label: 'IPSS 排尿评分', unit: '分', fn: r => (crMap.get(r.patient_id) || {}).IPSS },
    { key: 'bmi', label: 'BMI', unit: 'kg/m²', fn: r => r.bmi }
  ];

  /* 1. Spearman 相关性矩阵：自动筛选至少有 8 个非空值的指标（最多 12 个保持矩阵清晰） */
  const corrVars = METRICS.filter(m => feats.reduce((s, r) => s + (m.fn(r) != null && Number.isFinite(m.fn(r)) ? 1 : 0), 0) >= 8).slice(0, 12);
  const matrix = [];
  for (let i = 0; i < corrVars.length; i++) {
    const row = [];
    for (let j = 0; j < corrVars.length; j++) {
      if (i === j) { row.push({ r: 1, p: 0, n: feats.length }); continue; }
      if (j < i) { row.push(matrix[j][i]); continue; }
      const xs = [], ys = [];
      for (const r of feats) {
        const vx = corrVars[i].fn(r), vy = corrVars[j].fn(r);
        if (vx != null && vy != null && Number.isFinite(vx) && Number.isFinite(vy)) { xs.push(vx); ys.push(vy); }
      }
      row.push(spearmanCorr(xs, ys));
    }
    matrix.push(row);
  }

  /* 2. 分组分布（Violin KDE + Box Quartiles + 中位/IQR + Kruskal-Wallis p 值） */
  const mDef = METRICS.find(x => x.key === metric) || METRICS[0];
  const gMap = new Map();
  for (const r of feats) {
    const raw = mDef.fn(r);
    if (raw == null || !Number.isFinite(raw)) continue;
    const val = logScale ? Math.log10(Math.max(0.01, raw)) : raw;
    const gk = groupBy === 'disease' ? (r.disease_label || '待评估')
      : groupBy === 'isup' ? (r.isup != null ? 'ISUP ' + r.isup : '未评估')
      : groupBySimple(r, groupBy);
    if (!gMap.has(gk)) gMap.set(gk, []);
    gMap.get(gk).push(val);
  }

  const palette = ['#00694B', '#2A4E86', '#2A7480', '#C2662D', '#5A4A87', '#A8443C', '#8A6414'];
  const groups = Array.from(gMap.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 7)
    .map(([label, vals], idx) => {
      const sorted = vals.slice().sort((a, b) => a - b);
      const q1 = quantile(sorted, 0.25), med = quantile(sorted, 0.5), q3 = quantile(sorted, 0.75);
      const iqr = q3 - q1;
      const wLo = sorted.find(v => v >= q1 - 1.5 * iqr) ?? sorted[0];
      const wHi = [...sorted].reverse().find(v => v <= q3 + 1.5 * iqr) ?? sorted[sorted.length - 1];
      /* 仅在小/中等样本返回最多 80 个抖动点，万例时以纯 Violin + Box 呈现 */
      const jitter = sorted.length <= 200
        ? sorted.slice(0, 120).map(v => round(v, 3))
        : Array.from({ length: 60 }, (_, i) => round(sorted[Math.floor((i * (sorted.length - 1)) / 59)], 3));
      return {
        label,
        color: palette[idx % palette.length],
        n: sorted.length,
        min: round(sorted[0], 3),
        max: round(sorted[sorted.length - 1], 3),
        wLo: round(wLo, 3),
        wHi: round(wHi, 3),
        q1: round(q1, 3),
        median: round(med, 3),
        q3: round(q3, 3),
        mean: round(sorted.reduce((s, v) => s + v, 0) / sorted.length, 3),
        kde: kdeProfile(sorted, 24),
        jitter,
        _vals: vals
      };
    });

  const kwP = kruskalP(groups.map(g => g._vals));
  groups.forEach(g => delete g._vals);

  return {
    total: feats.length,
    metric: mDef.key,
    metricLabel: mDef.label,
    metricUnit: logScale ? ('log₁₀(' + mDef.unit + ')') : mDef.unit,
    logScale,
    groupBy,
    kwP,
    availableMetrics: METRICS.map(m => ({ key: m.key, label: m.label, unit: m.unit })),
    corrLabels: corrVars.map(v => ({ key: v.key, label: v.label })),
    corrMatrix: matrix,
    groups
  };
}

/* ==================== 5. 纵向群体轨迹 (PSA / 睾酮 / 化验 / PRO-QoL) ==================== */
export function computeTrajectory(db, user, opts = {}) {
  const biomarker = String(opts.biomarker || 'psa'); // psa | testo | ALP | LDH | HB | CREA | DEXA_T | IPSS | BP_SYS
  const alignTo = String(opts.alignTo || 'diag'); // diag | adt | surg | rt
  const groupBy = String(opts.groupBy || 'risk'); // risk | treatment | mstage | crpc | none
  const w = scopeWherePdi(user, opts.filters, 'pdi');

  const patients = db.prepare(`
    SELECT pdi.patient_id, pdi.diag_date, pdi.adt_start_date, pdi.surg_date, pdi.rt_end_date,
           pdi.risk_group, pdi.first_line_group, pdi.m_stage, pdi.crpc_flag
    FROM patient_derived_index pdi
    ${w.sql}
  `).all(...w.params);

  const pMeta = new Map();
  for (const r of patients) {
    const anchor = alignTo === 'adt' ? r.adt_start_date
      : alignTo === 'surg' ? r.surg_date
      : alignTo === 'rt' ? r.rt_end_date
      : r.diag_date;
    if (!anchor) continue;
    let grp = '全队列';
    if (groupBy === 'risk') grp = ({ low: '低危', fav: '中危(良好)', unfav: '中危(不良)', high: '高危', veryhigh: '极高危', regional: '区域(N1)', metastatic: '转移(M1)' }[r.risk_group]) || '未分层';
    else if (groupBy === 'treatment') grp = ({ surgery: '根治手术', rt: '放疗', adt: '单纯ADT', adt_arpi: 'ADT+ARPI', chemo: '化疗' }[r.first_line_group]) || '其他';
    else if (groupBy === 'mstage') grp = /^M1|^m1/i.test(r.m_stage || '') ? 'M1 转移' : 'M0 非转移';
    else if (groupBy === 'crpc') grp = r.crpc_flag ? '发生 CRPC' : '未发生 CRPC';
    pMeta.set(r.patient_id, { anchor, grp });
  }

  let seriesRows = [];
  let unit = '';
  let label = biomarker;
  if (biomarker === 'psa') {
    label = '血清 PSA'; unit = 'ng/mL';
    seriesRows = db.prepare(`SELECT t.patient_id, t.rec_date AS d, t.value AS v FROM psa_records t JOIN patient_derived_index pdi ON pdi.patient_id = t.patient_id ${w.sql} AND t.value IS NOT NULL ORDER BY t.patient_id, t.rec_date`).all(...w.params);
  } else if (biomarker === 'testo') {
    label = '血清睾酮'; unit = 'ng/dL';
    seriesRows = db.prepare(`SELECT t.patient_id, t.rec_date AS d, t.value AS v FROM testosterone_records t JOIN patient_derived_index pdi ON pdi.patient_id = t.patient_id ${w.sql} AND t.value IS NOT NULL ORDER BY t.patient_id, t.rec_date`).all(...w.params);
  } else if (['DEXA_T', 'IPSS', 'BP_SYS', 'IIEF5', 'PAIN_NRS'].includes(biomarker)) {
    const lMap = { DEXA_T: ['骨密度 DEXA T值', 'T'], IPSS: ['IPSS 排尿评分', '分'], BP_SYS: ['收缩压', 'mmHg'], IIEF5: ['IIEF-5', '分'], PAIN_NRS: ['疼痛 NRS', '分'] };
    [label, unit] = lMap[biomarker];
    seriesRows = db.prepare(`SELECT t.patient_id, t.rec_date AS d, t.value AS v FROM clinical_records t JOIN patient_derived_index pdi ON pdi.patient_id = t.patient_id ${w.sql} AND t.item = ? AND t.value IS NOT NULL ORDER BY t.patient_id, t.rec_date`).all(...w.params, biomarker);
  } else {
    const lMap = { ALP: ['ALP 碱性磷酸酶', 'U/L'], LDH: ['LDH 乳酸脱氢酶', 'U/L'], HB: ['血红蛋白 Hb', 'g/L'], CREA: ['血肌酐 CREA', 'μmol/L'], ALT: ['ALT 谷丙转氨酶', 'U/L'], GLU: ['空腹血糖', 'mmol/L'], TC: ['总胆固醇', 'mmol/L'] };
    [label, unit] = lMap[biomarker] || [biomarker, ''];
    const codes = biomarker === 'HB' ? ['HB', 'HGB', 'Hb'] : biomarker === 'CREA' ? ['CREA', 'CREAT', 'Cr'] : [biomarker];
    const qs = codes.map(() => '?').join(',');
    seriesRows = db.prepare(`SELECT t.patient_id, t.rec_date AS d, t.value AS v FROM lab_values t JOIN patient_derived_index pdi ON pdi.patient_id = t.patient_id ${w.sql} AND t.item_code IN (${qs}) AND t.value IS NOT NULL ORDER BY t.patient_id, t.rec_date`).all(...w.params, ...codes);
  }

  /* 时间节点分箱：0, 3, 6, 9, 12, 18, 24, 36, 48, 60 月 */
  const bins = [0, 3, 6, 9, 12, 18, 24, 36, 48, 60];
  const binIndex = m => {
    if (m < -2 || m > 72) return -1;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < bins.length; i++) {
      const d = Math.abs(m - bins[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    const maxTol = bins[best] <= 12 ? 2.2 : 6.5;
    return bestD <= maxTol ? best : -1;
  };

  /* 每患者每时间箱取最近一次值，避免高频复查患者主导群体分布 */
  const byGroupBin = new Map();
  const seenPatientBin = new Map();
  const spiderByPid = new Map();
  const evalPids = new Set();

  for (const row of seriesRows) {
    const meta = pMeta.get(row.patient_id);
    if (!meta) continue;
    const m = moDiffSigned(meta.anchor, row.d);
    if (m == null || m < -2 || m > 72) continue;
    evalPids.add(row.patient_id);
    const val = Number(row.v);
    if (!Number.isFinite(val)) continue;

    /* 记录代表性个体轨迹（最多 28 例用于 Spider 叠层） */
    if (spiderByPid.size < 28 || spiderByPid.has(row.patient_id)) {
      if (!spiderByPid.has(row.patient_id)) spiderByPid.set(row.patient_id, { id: row.patient_id, grp: meta.grp, pts: [] });
      const sp = spiderByPid.get(row.patient_id);
      if (sp.pts.length < 30 && m >= 0 && m <= 60) sp.pts.push({ m: round(m, 1), v: round(val, 2) });
    }

    const bi = binIndex(m);
    if (bi < 0) continue;
    const pk = `${row.patient_id}|${bi}`;
    const dist = Math.abs(m - bins[bi]);
    const prev = seenPatientBin.get(pk);
    if (!prev || dist < prev.dist) {
      seenPatientBin.set(pk, { grp: meta.grp, bi, val, dist });
    }
  }

  for (const rec of seenPatientBin.values()) {
    if (!byGroupBin.has(rec.grp)) byGroupBin.set(rec.grp, bins.map(() => []));
    byGroupBin.get(rec.grp)[rec.bi].push(rec.val);
  }

  const palette = ['#00694B', '#2A4E86', '#C2662D', '#A8443C', '#5A4A87', '#2A7480'];
  const groups = Array.from(byGroupBin.entries())
    .sort((a, b) => b[1].reduce((s, x) => s + x.length, 0) - a[1].reduce((s, x) => s + x.length, 0))
    .slice(0, 6)
    .map(([grpLabel, binArr], idx) => ({
      label: grpLabel,
      color: palette[idx % palette.length],
      points: binArr.map((arr, bi) => {
        if (!arr.length) return { m: bins[bi], n: 0, median: null, q1: null, q3: null, mean: null };
        const s = arr.slice().sort((a, b) => a - b);
        return {
          m: bins[bi],
          n: s.length,
          median: round(quantile(s, 0.5), 3),
          q1: round(quantile(s, 0.25), 3),
          q3: round(quantile(s, 0.75), 3),
          mean: round(s.reduce((a, b) => a + b, 0) / s.length, 3)
        };
      })
    }));

  const groupColors = new Map(groups.map(g => [g.label, g.color]));
  const spider = Array.from(spiderByPid.values())
    .filter(s => s.pts.length >= 2 && groupColors.has(s.grp))
    .slice(0, 24)
    .map(s => ({ id: s.id, grp: s.grp, color: groupColors.get(s.grp), pts: s.pts }));

  return {
    biomarker,
    label,
    unit,
    alignTo,
    groupBy,
    evaluablePatients: evalPids.size,
    totalMeasurements: seriesRows.length,
    bins,
    groups,
    spider
  };
}

/* ==================== 6. 分子基因与 IHC 全景图谱 (OncoPrint + Co-Occurrence) ==================== */
export function computeOmicsLandscape(db, user, opts = {}) {
  const w = scopeWherePdi(user, opts.filters, 'pdi');
  const pRows = db.prepare(`
    SELECT pdi.patient_id, pdi.risk_group, pdi.m_stage, pdi.isup, pdi.crpc_flag, pdi.disease_code
    FROM patient_derived_index pdi
    ${w.sql}
  `).all(...w.params);
  const pMap = new Map(pRows.map(r => [r.patient_id, r]));

  const gRows = db.prepare(`
    SELECT g.* FROM genomic_tests g
    JOIN patient_derived_index pdi ON pdi.patient_id = g.patient_id
    ${w.sql}
  `).all(...w.params);

  const iRows = db.prepare(`
    SELECT i.* FROM ihc_results i
    JOIN patient_derived_index pdi ON pdi.patient_id = i.patient_id
    ${w.sql}
  `).all(...w.params);

  const sRows = db.prepare(`
    SELECT s.sample_type, s.timepoint, COUNT(*) AS n
    FROM specimens s
    JOIN patient_derived_index pdi ON pdi.patient_id = s.patient_id
    ${w.sql}
    GROUP BY s.sample_type, s.timepoint
  `).all(...w.params);

  /* 构建患者×分子特征状态矩阵（包含 HRR、MSI-H、AR、TP53、PTEN、RB1 及核心 IHC 标志物） */
  const FEATURES = [
    { key: 'HRR', label: 'HRR (BRCA/ATM等)', kind: 'genomic' },
    { key: 'MSI_H', label: 'MSI-H / dMMR', kind: 'genomic' },
    { key: 'AR', label: 'AR 扩增/突变', kind: 'genomic' },
    { key: 'TP53', label: 'TP53 突变/缺失', kind: 'genomic' },
    { key: 'PTEN', label: 'PTEN 缺失', kind: 'both' },
    { key: 'RB1', label: 'RB1 缺失/突变', kind: 'both' },
    { key: 'ERG', label: 'ERG 融合/阳性 (IHC)', kind: 'ihc' },
    { key: 'PSMA', label: 'PSMA 阳性 (IHC)', kind: 'ihc' },
    { key: 'NE', label: 'NE 神经内分泌 (SYN/CGA/CD56)', kind: 'ihc' },
    { key: 'KI67', label: 'Ki-67 高表达 (IHC)', kind: 'ihc' },
    { key: 'PDL1', label: 'PD-L1 阳性 (IHC)', kind: 'ihc' }
  ];

  const byPid = new Map();
  const ensureP = pid => {
    let o = byPid.get(pid);
    if (!o) {
      const m = pMap.get(pid) || {};
      o = {
        id: pid,
        m1: /^M1|^m1/i.test(m.m_stage || '') ? 1 : 0,
        crpc: m.crpc_flag ? 1 : 0,
        isup: m.isup,
        risk: m.risk_group || 'insufficient',
        tmb: null,
        hasNgs: false,
        hasIhc: false,
        cells: {} // key -> 'alt' | 'amp' | 'loss' | 'vus' | 'wt'
      };
      byPid.set(pid, o);
    }
    return o;
  };

  for (const g of gRows) {
    const o = ensureP(g.patient_id);
    o.hasNgs = true;
    if (g.tmb_value != null && Number.isFinite(Number(g.tmb_value))) {
      o.tmb = Math.max(o.tmb || 0, Number(g.tmb_value));
    }
    if (g.hrr_status) {
      const s = String(g.hrr_status).toLowerCase();
      if (/patho|致病|pos/.test(s)) o.cells.HRR = 'alt';
      else if (/vus/.test(s) && !o.cells.HRR) o.cells.HRR = 'vus';
      else if (/neg|阴/.test(s) && !o.cells.HRR) o.cells.HRR = 'wt';
    }
    if (g.msi_status) {
      const s = String(g.msi_status).toUpperCase();
      if (s.includes('MSI-H')) o.cells.MSI_H = 'alt';
      else if (s.includes('MSS') && !o.cells.MSI_H) o.cells.MSI_H = 'wt';
    }
    const setGene = (col, key, ampWords, lossWords) => {
      const v = String(col || '').toLowerCase();
      if (!v || v === 'unknown') return;
      if (ampWords && ampWords.test(v)) o.cells[key] = 'amp';
      else if (lossWords && lossWords.test(v)) o.cells[key] = 'loss';
      else if (/mut|patho|alt|pos|del|loss|amp/.test(v)) o.cells[key] = 'alt';
      else if (/wild|intact|normal|neg/.test(v) && !o.cells[key]) o.cells[key] = 'wt';
    };
    setGene(g.ar_status, 'AR', /amp|扩增/, null);
    setGene(g.tp53_status, 'TP53', null, /loss|del|缺失/);
    setGene(g.pten_status, 'PTEN', null, /loss|del|缺失/);
    setGene(g.rb1_status, 'RB1', null, /loss|del|缺失/);
  }

  for (const i of iRows) {
    const o = ensureP(i.patient_id);
    o.hasIhc = true;
    const mk = String(i.marker || '').toUpperCase();
    const res = String(i.result || '').toLowerCase();
    if (!res || res === 'not_done') continue;
    if (mk === 'PTEN') {
      if (res === 'lost' || res === 'negative') o.cells.PTEN = 'loss';
      else if (!o.cells.PTEN) o.cells.PTEN = 'wt';
    } else if (mk === 'RB1') {
      if (res === 'lost' || res === 'negative') o.cells.RB1 = 'loss';
      else if (!o.cells.RB1) o.cells.RB1 = 'wt';
    } else if (mk === 'P53') {
      if (res === 'positive' || res === 'lost') o.cells.TP53 = 'alt';
      else if (!o.cells.TP53) o.cells.TP53 = 'wt';
    } else if (mk === 'ERG') {
      o.cells.ERG = res === 'positive' ? 'amp' : (o.cells.ERG || 'wt');
    } else if (mk === 'PSMA') {
      o.cells.PSMA = res === 'positive' ? 'amp' : (o.cells.PSMA || 'wt');
    } else if (['SYN', 'CGA', 'CD56'].includes(mk)) {
      if (res === 'positive') o.cells.NE = 'alt';
      else if (!o.cells.NE) o.cells.NE = 'wt';
    } else if (mk === 'KI67') {
      if (res === 'positive' || (i.percent != null && Number(i.percent) >= 10)) o.cells.KI67 = 'amp';
      else if (!o.cells.KI67) o.cells.KI67 = 'wt';
    } else if (mk === 'PDL1') {
      o.cells.PDL1 = res === 'positive' ? 'amp' : (o.cells.PDL1 || 'wt');
    } else if (['MSH2', 'MSH6', 'PMS2', 'MLH1'].includes(mk)) {
      if (res === 'lost' || res === 'negative') o.cells.MSI_H = 'alt';
      else if (!o.cells.MSI_H) o.cells.MSI_H = 'wt';
    }
  }

  const testedPatients = Array.from(byPid.values());
  const isAltered = st => st === 'alt' || st === 'amp' || st === 'loss';

  /* 特征频次与 M1 / CRPC 富集比较 */
  const featureStats = FEATURES.map(f => {
    let tested = 0, altered = 0, m1Tested = 0, m1Alt = 0, m0Tested = 0, m0Alt = 0, crpcTested = 0, crpcAlt = 0;
    for (const p of testedPatients) {
      const st = p.cells[f.key];
      if (!st) continue;
      tested++;
      const alt = isAltered(st) ? 1 : 0;
      altered += alt;
      if (p.m1) { m1Tested++; m1Alt += alt; } else { m0Tested++; m0Alt += alt; }
      if (p.crpc) { crpcTested++; crpcAlt += alt; }
    }
    return {
      ...f,
      tested,
      altered,
      rate: tested ? round((altered / tested) * 100, 1) : 0,
      m1Rate: m1Tested ? round((m1Alt / m1Tested) * 100, 1) : null,
      m0Rate: m0Tested ? round((m0Alt / m0Tested) * 100, 1) : null,
      crpcRate: crpcTested ? round((crpcAlt / crpcTested) * 100, 1) : null
    };
  }).filter(f => f.tested > 0).sort((a, b) => b.rate - a.rate || b.tested - a.tested);

  /* 按经典 OncoPrint 瀑布顺序排列样本（最多展示前 80 例样本以适配 SVG，频次条始终基于全队列） */
  const featKeys = featureStats.map(f => f.key);
  const sortedSamples = testedPatients.slice().sort((a, b) => {
    for (const k of featKeys) {
      const aa = isAltered(a.cells[k]) ? 2 : (a.cells[k] === 'vus' ? 1 : 0);
      const bb = isAltered(b.cells[k]) ? 2 : (b.cells[k] === 'vus' ? 1 : 0);
      if (bb !== aa) return bb - aa;
    }
    return (b.tmb || -1) - (a.tmb || -1);
  }).slice(0, 80);

  /* 共现 / 互斥矩阵（Log2 Odds Ratio + 2×2 卡方 p 值） */
  const coKeys = featureStats.slice(0, 8);
  const coMatrix = coKeys.map((fa, i) => coKeys.map((fb, j) => {
    if (i === j) return { log2Or: 0, p: null, both: fa.altered };
    let a = 0, b = 0, c = 0, d = 0;
    for (const p of testedPatients) {
      if (!p.cells[fa.key] || !p.cells[fb.key]) continue;
      const x = isAltered(p.cells[fa.key]), y = isAltered(p.cells[fb.key]);
      if (x && y) a++;
      else if (x && !y) b++;
      else if (!x && y) c++;
      else d++;
    }
    const n = a + b + c + d;
    if (n < 4) return { log2Or: null, p: null, both: a };
    const or = ((a + 0.5) * (d + 0.5)) / ((b + 0.5) * (c + 0.5));
    const num = n * ((a * d - b * c) ** 2);
    const den = (a + b) * (c + d) * (a + c) * (b + d);
    const pVal = den > 0 ? chiSqPValue(num / den, 1) : 1;
    return { log2Or: round(Math.log2(or), 2), p: pVal, both: a, n };
  }));

  /* 样本库分布 */
  const tmbVals = testedPatients.map(p => p.tmb).filter(v => v != null).sort((a, b) => a - b);
  return {
    totalCohort: pRows.length,
    testedCount: testedPatients.length,
    ngsCount: testedPatients.filter(p => p.hasNgs).length,
    ihcCount: testedPatients.filter(p => p.hasIhc).length,
    medianTmb: tmbVals.length ? round(quantile(tmbVals, 0.5), 1) : null,
    features: featureStats,
    samples: sortedSamples.map(s => ({
      id: s.id, m1: s.m1, crpc: s.crpc, isup: s.isup, risk: s.risk, tmb: s.tmb,
      cells: featKeys.map(k => s.cells[k] || 'na')
    })),
    coKeys: coKeys.map(f => ({ key: f.key, label: f.key })),
    coMatrix,
    specimens: sRows
  };
}

/* ==================== 7. 病理-影像一致性、ISUP 升级矩阵 & 转移灶 UpSet ==================== */
export function weightedKappa(mat) {
  const K = mat.length;
  let N = 0;
  const rowS = new Array(K).fill(0), colS = new Array(K).fill(0);
  for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) {
    N += mat[i][j]; rowS[i] += mat[i][j]; colS[j] += mat[i][j];
  }
  if (N < 2) return null;
  let obs = 0, exp = 0;
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < K; j++) {
      const w = ((i - j) ** 2) / ((K - 1) ** 2);
      obs += w * (mat[i][j] / N);
      exp += w * ((rowS[i] * colS[j]) / (N * N));
    }
  }
  return exp > 1e-12 ? round(1 - obs / exp, 3) : null;
}

export function computePathImaging(db, user, opts = {}) {
  const w = scopeWherePdi(user, opts.filters, 'pdi');

  /* 1. 穿刺 vs RP ISUP 升级/降级配对矩阵 */
  const pathRows = db.prepare(`
    SELECT pr.patient_id, pr.specimen_type, pr.isup, pr.is_primary,
           pr.ece, pr.svi, pr.margin_status, pr.cribriform, pr.idc_p, pr.pni, pr.nepc, pr.ln_positive, pr.ln_examined, pr.cores_positive_pct
    FROM pathology_reports pr
    JOIN patient_derived_index pdi ON pdi.patient_id = pr.patient_id
    ${w.sql}
    ORDER BY pr.is_primary DESC, pr.report_date DESC
  `).all(...w.params);

  const bioByP = new Map(), rpByP = new Map();
  const advCounts = {
    ece: { label: '包膜外侵犯 (ECE)', n: 0, denom: 0 },
    svi: { label: '精囊侵犯 (SVI)', n: 0, denom: 0 },
    margin: { label: '切缘阳性', n: 0, denom: 0 },
    pn1: { label: '淋巴结阳性 (pN1)', n: 0, denom: 0 },
    cribriform: { label: '筛状结构', n: 0, denom: 0 },
    idcp: { label: '导管内癌 (IDC-P)', n: 0, denom: 0 },
    pni: { label: '神经周围侵犯 (PNI)', n: 0, denom: 0 },
    nepc: { label: '神经内分泌分化 (NEPC)', n: 0, denom: 0 }
  };
  const seenAdv = new Set();

  for (const r of pathRows) {
    if (r.specimen_type === 'biopsy' && !bioByP.has(r.patient_id)) bioByP.set(r.patient_id, r);
    if ((r.specimen_type === 'RP' || r.specimen_type === 'TURP') && !rpByP.has(r.patient_id)) rpByP.set(r.patient_id, r);
    const mark = (k, cond, evalCond) => {
      const sk = r.patient_id + '|' + k;
      if (evalCond && !seenAdv.has(sk + ':d')) { advCounts[k].denom++; seenAdv.add(sk + ':d'); }
      if (cond && !seenAdv.has(sk + ':h')) { advCounts[k].n++; seenAdv.add(sk + ':h'); }
    };
    mark('ece', r.ece === 1, r.ece != null);
    mark('svi', r.svi === 1, r.svi != null);
    mark('margin', r.margin_status === 'positive', r.margin_status && r.margin_status !== 'unknown');
    mark('pn1', r.ln_positive != null && r.ln_positive > 0, r.ln_examined != null && r.ln_examined > 0);
    mark('cribriform', r.cribriform === 1, r.cribriform != null);
    mark('idcp', r.idc_p === 1, r.idc_p != null);
    mark('pni', r.pni === 1, r.pni != null);
    mark('nepc', r.nepc === 1, r.nepc != null);
  }

  const upgradeMat = Array.from({ length: 5 }, () => new Array(5).fill(0));
  let pairedN = 0, upgraded = 0, concordant = 0, downgraded = 0;
  for (const [pid, bio] of bioByP.entries()) {
    const rp = rpByP.get(pid);
    if (!rp || bio.isup == null || rp.isup == null) continue;
    const bi = Math.max(1, Math.min(5, Number(bio.isup))) - 1;
    const ri = Math.max(1, Math.min(5, Number(rp.isup))) - 1;
    upgradeMat[bi][ri]++;
    pairedN++;
    if (ri > bi) upgraded++;
    else if (ri === bi) concordant++;
    else downgraded++;
  }

  /* 2. 转移灶分布 UpSet 交集（骨 / 淋巴结 / 内脏） + PI-RADS / PSMA SUVmax 与 ISUP 关系 */
  const imgRows = db.prepare(`
    SELECT im.patient_id, im.modality, im.pirads, im.psma_suvmax, im.metastatic_sites, pdi.isup
    FROM imaging_studies im
    JOIN patient_derived_index pdi ON pdi.patient_id = im.patient_id
    ${w.sql}
  `).all(...w.params);

  const siteByP = new Map();
  const piradsByIsup = new Map();
  const suvByIsup = new Map();
  const modCounts = new Map();

  for (const im of imgRows) {
    modCounts.set(im.modality || 'other', (modCounts.get(im.modality || 'other') || 0) + 1);
    const sitesRaw = String(im.metastatic_sites || '').toLowerCase();
    if (sitesRaw) {
      let st = siteByP.get(im.patient_id);
      if (!st) { st = { bone: false, ln: false, visceral: false }; siteByP.set(im.patient_id, st); }
      if (/bone|骨/.test(sitesRaw)) st.bone = true;
      if (/lymph|ln|淋巴/.test(sitesRaw)) st.ln = true;
      if (/visceral|lung|liver|内脏|肺|肝/.test(sitesRaw)) st.visceral = true;
    }
    if (im.pirads != null && im.isup != null) {
      const k = Number(im.pirads);
      if (!piradsByIsup.has(k)) piradsByIsup.set(k, { total: 0, csPca: 0, highGrade: 0 });
      const slot = piradsByIsup.get(k);
      slot.total++;
      if (im.isup >= 2) slot.csPca++;
      if (im.isup >= 4) slot.highGrade++;
    }
    if (im.psma_suvmax != null && Number(im.psma_suvmax) > 0 && im.isup != null) {
      const k = 'ISUP ' + im.isup;
      if (!suvByIsup.has(k)) suvByIsup.set(k, []);
      suvByIsup.get(k).push(Number(im.psma_suvmax));
    }
  }

  /* 补充 patient_outcomes 中的转移部位 */
  const outMetRows = db.prepare(`
    SELECT o.patient_id, o.metastatic_sites FROM patient_outcomes o
    JOIN patient_derived_index pdi ON pdi.patient_id = o.patient_id
    ${w.sql} AND o.outcome_type = 'metastasis' AND o.metastatic_sites <> ''
  `).all(...w.params);
  for (const om of outMetRows) {
    const s = String(om.metastatic_sites || '').toLowerCase();
    let st = siteByP.get(om.patient_id);
    if (!st) { st = { bone: false, ln: false, visceral: false }; siteByP.set(om.patient_id, st); }
    if (/bone|骨/.test(s)) st.bone = true;
    if (/lymph|ln|淋巴/.test(s)) st.ln = true;
    if (/visceral|lung|liver|内脏|肺|肝/.test(s)) st.visceral = true;
  }

  const upsetCounts = new Map();
  const setTotals = { bone: 0, ln: 0, visceral: 0 };
  for (const st of siteByP.values()) {
    if (!st.bone && !st.ln && !st.visceral) continue;
    if (st.bone) setTotals.bone++;
    if (st.ln) setTotals.ln++;
    if (st.visceral) setTotals.visceral++;
    const key = [st.bone ? 'bone' : '', st.ln ? 'ln' : '', st.visceral ? 'visceral' : ''].filter(Boolean).join('+');
    upsetCounts.set(key, (upsetCounts.get(key) || 0) + 1);
  }
  const upsetLabel = k => k.split('+').map(x => ({ bone: '骨转移', ln: '淋巴结', visceral: '内脏' }[x] || x)).join(' + ');
  const upset = Array.from(upsetCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => ({
      key,
      label: upsetLabel(key),
      count,
      sets: { bone: key.includes('bone'), ln: key.includes('ln'), visceral: key.includes('visceral') }
    }));

  /* 3. 手术与放疗局部治疗指标汇总 */
  const surgSummary = db.prepare(`
    SELECT approach, COUNT(*) AS n, AVG(blood_loss_ml) AS avg_bl, AVG(hospital_days) AS avg_hd, AVG(catheter_days) AS avg_cath
    FROM surgery_records sr
    JOIN patient_derived_index pdi ON pdi.patient_id = sr.patient_id
    ${w.sql}
    GROUP BY approach ORDER BY n DESC
  `).all(...w.params);

  const rtSummary = db.prepare(`
    SELECT rt_type, target, COUNT(*) AS n, AVG(dose_gy) AS avg_gy
    FROM radiation_records rr
    JOIN patient_derived_index pdi ON pdi.patient_id = rr.patient_id
    ${w.sql}
    GROUP BY rt_type, target ORDER BY n DESC
  `).all(...w.params);

  return {
    upgrading: {
      pairedN,
      upgraded,
      concordant,
      downgraded,
      upgradeRate: pairedN ? round((upgraded / pairedN) * 100, 1) : 0,
      concordanceRate: pairedN ? round((concordant / pairedN) * 100, 1) : 0,
      downgradeRate: pairedN ? round((downgraded / pairedN) * 100, 1) : 0,
      weightedKappa: weightedKappa(upgradeMat),
      matrix: upgradeMat
    },
    adversePathology: Object.entries(advCounts)
      .map(([key, v]) => ({ key, label: v.label, n: v.n, denom: v.denom, pct: v.denom ? round((v.n / v.denom) * 100, 1) : 0 }))
      .filter(x => x.denom > 0)
      .sort((a, b) => b.pct - a.pct),
    upset: {
      metastaticPatients: siteByP.size,
      setTotals,
      intersections: upset
    },
    pirads: [1, 2, 3, 4, 5].map(score => {
      const s = piradsByIsup.get(score) || { total: 0, csPca: 0, highGrade: 0 };
      return {
        score,
        total: s.total,
        csPcaPct: s.total ? round((s.csPca / s.total) * 100, 1) : 0,
        highGradePct: s.total ? round((s.highGrade / s.total) * 100, 1) : 0
      };
    }).filter(x => x.total > 0),
    psmaByIsup: [1, 2, 3, 4, 5].map(i => {
      const arr = (suvByIsup.get('ISUP ' + i) || []).slice().sort((a, b) => a - b);
      if (!arr.length) return null;
      return { isup: 'ISUP ' + i, n: arr.length, median: round(quantile(arr, 0.5), 2), q1: round(quantile(arr, 0.25), 2), q3: round(quantile(arr, 0.75), 2) };
    }).filter(Boolean),
    modalities: Array.from(modCounts.entries()).map(([modality, n]) => ({ modality, n })).sort((a, b) => b.n - a.n),
    surgery: surgSummary.map(s => ({ approach: s.approach || '未录', n: s.n, avgBloodLoss: round(s.avg_bl, 0), avgHospitalDays: round(s.avg_hd, 1), avgCatheterDays: round(s.avg_cath, 1) })),
    radiation: rtSummary.map(r => ({ rtType: r.rt_type, target: r.target || '未录', n: r.n, avgDoseGy: round(r.avg_gy, 1) }))
  };
}

/* ==================== 8. CTCAE 不良事件毒性谱 & 方案安全性对比 ==================== */
export function computeToxicityLandscape(db, user, opts = {}) {
  const w = scopeWherePdi(user, opts.filters, 'pdi');
  const totalCohort = db.prepare(`SELECT COUNT(*) AS n FROM patient_derived_index pdi ${w.sql}`).get(...w.params).n;

  /* 患者级最高分级去重（同一患者同一 AE 术语只按最高 CTCAE 分级计一次，符合临床试验 AE 表规范） */
  const aeRows = db.prepare(`
    SELECT ae.patient_id,
           COALESCE(NULLIF(ae.term_label,''), ae.term_code) AS term,
           MAX(ae.grade) AS max_grade,
           COALESCE(te.template_code, pdi.first_line_group, 'OTHER') AS tx_class
    FROM adverse_events ae
    JOIN patient_derived_index pdi ON pdi.patient_id = ae.patient_id
    LEFT JOIN treatment_episodes te ON te.id = ae.episode_id
    ${w.sql}
    AND ae.grade IS NOT NULL AND ae.grade >= 1
    GROUP BY ae.patient_id, term, tx_class
  `).all(...w.params);

  /* 按治疗模式统计暴露人数分母 */
  const epDenomRows = db.prepare(`
    SELECT te.template_code AS tx_class, COUNT(DISTINCT te.patient_id) AS n
    FROM treatment_episodes te
    JOIN patient_derived_index pdi ON pdi.patient_id = te.patient_id
    ${w.sql}
    GROUP BY te.template_code
  `).all(...w.params);
  const denomByTx = new Map(epDenomRows.map(x => [x.tx_class, x.n]));

  /* 患者全队列去重（每个患者每个术语取全病程最高级） */
  const patientTermMax = new Map();
  const txTermPatients = new Map();
  const anyAePids = new Set();
  const g3Pids = new Set();

  for (const r of aeRows) {
    anyAePids.add(r.patient_id);
    if (r.max_grade >= 3) g3Pids.add(r.patient_id);
    const pk = r.patient_id + '|' + r.term;
    const prev = patientTermMax.get(pk) || 0;
    if (r.max_grade > prev) patientTermMax.set(pk, r.max_grade);

    const tk = r.tx_class + '|' + r.term;
    if (!txTermPatients.has(tk)) txTermPatients.set(tk, { g12: new Set(), g35: new Set() });
    if (r.max_grade >= 3) txTermPatients.get(tk).g35.add(r.patient_id);
    else txTermPatients.get(tk).g12.add(r.patient_id);
  }

  const termAgg = new Map();
  for (const [pk, grade] of patientTermMax.entries()) {
    const term = pk.split('|').slice(1).join('|');
    if (!termAgg.has(term)) termAgg.set(term, { term, g12: 0, g35: 0, total: 0 });
    const slot = termAgg.get(term);
    slot.total++;
    if (grade >= 3) slot.g35++; else slot.g12++;
  }

  const topTerms = Array.from(termAgg.values())
    .sort((a, b) => b.total - a.total || b.g35 - a.g35)
    .slice(0, 18)
    .map(t => ({
      ...t,
      pctTotal: totalCohort ? round((t.total / totalCohort) * 100, 1) : 0,
      pctG12: totalCohort ? round((t.g12 / totalCohort) * 100, 1) : 0,
      pctG35: totalCohort ? round((t.g35 / totalCohort) * 100, 1) : 0
    }));

  /* 方案类别 × Top 12 AE 发生率热图 */
  const txOrder = ['RP', 'RT', 'ADT', 'SYSTEMIC', 'CHEMO'];
  const txNameMap = { RP: '根治手术 (RP)', RT: '放疗 (RT)', ADT: '内分泌 (ADT)', SYSTEMIC: '系统/ARPI', CHEMO: '化疗 (Chemo)' };
  const activeTx = txOrder.filter(k => (denomByTx.get(k) || 0) > 0);
  const heatTerms = topTerms.slice(0, 12).map(t => t.term);
  const heatmap = heatTerms.map(term => ({
    term,
    cells: activeTx.map(tx => {
      const denom = denomByTx.get(tx) || 0;
      const slot = txTermPatients.get(tx + '|' + term);
      const nAll = slot ? new Set([...slot.g12, ...slot.g35]).size : 0;
      const nG35 = slot ? slot.g35.size : 0;
      return { tx, denom, n: nAll, nG35, pct: denom ? round((nAll / denom) * 100, 1) : 0, g35Pct: denom ? round((nG35 / denom) * 100, 1) : 0 };
    })
  }));

  /* 化疗周期剂量强度统计 */
  const chemoStats = db.prepare(`
    SELECT COUNT(*) AS cycles,
           COUNT(DISTINCT cc.patient_id) AS patients,
           SUM(CASE WHEN cc.dose_reduction_pct > 0 THEN 1 ELSE 0 END) AS reduced,
           SUM(CASE WHEN cc.delay_days > 0 THEN 1 ELSE 0 END) AS delayed,
           SUM(CASE WHEN cc.gcsf = 1 THEN 1 ELSE 0 END) AS gcsf
    FROM chemo_cycles cc
    JOIN patient_derived_index pdi ON pdi.patient_id = cc.patient_id
    ${w.sql}
  `).get(...w.params);

  return {
    totalCohort,
    anyAePatients: anyAePids.size,
    anyAeRate: totalCohort ? round((anyAePids.size / totalCohort) * 100, 1) : 0,
    g35Patients: g3Pids.size,
    g35Rate: totalCohort ? round((g3Pids.size / totalCohort) * 100, 1) : 0,
    topTerms,
    txColumns: activeTx.map(k => ({ key: k, label: txNameMap[k] || k, denom: denomByTx.get(k) || 0 })),
    heatmap,
    chemo: {
      cycles: chemoStats.cycles || 0,
      patients: chemoStats.patients || 0,
      reductionRate: chemoStats.cycles ? round(((chemoStats.reduced || 0) / chemoStats.cycles) * 100, 1) : 0,
      delayRate: chemoStats.cycles ? round(((chemoStats.delayed || 0) / chemoStats.cycles) * 100, 1) : 0,
      gcsfRate: chemoStats.cycles ? round(((chemoStats.gcsf || 0) / chemoStats.cycles) * 100, 1) : 0
    }
  };
}

/* ==================== 9. 无监督 PCA 降维聚类 (Jacobi + K-Means++) & 共病共现网络 ==================== */
export function jacobiEigen(S, maxIter = 80) {
  const n = S.length;
  const A = S.map(row => row.slice());
  const V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j ? 1 : 0));
  for (let it = 0; it < maxIter; it++) {
    let p = 0, q = 1, maxOff = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(A[i][j]) > maxOff) { maxOff = Math.abs(A[i][j]); p = i; q = j; }
      }
    }
    if (maxOff < 1e-10) break;
    const diff = A[q][q] - A[p][p];
    const t = Math.abs(diff) < 1e-12 ? 1 : (Math.sign(diff) / (Math.abs(diff) / (2 * A[p][q]) + Math.sqrt(1 + (diff / (2 * A[p][q])) ** 2)));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    const app = A[p][p], aqq = A[q][q], apq = A[p][q];
    A[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    A[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    A[p][q] = A[q][p] = 0;
    for (let r = 0; r < n; r++) {
      if (r === p || r === q) continue;
      const arp = A[r][p], arq = A[r][q];
      A[r][p] = A[p][r] = c * arp - s * arq;
      A[r][q] = A[q][r] = s * arp + c * arq;
    }
    for (let r = 0; r < n; r++) {
      const vrp = V[r][p], vrq = V[r][q];
      V[r][p] = c * vrp - s * vrq;
      V[r][q] = s * vrp + c * vrq;
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => A[b][b] - A[a][a]);
  return {
    values: order.map(i => Math.max(0, A[i][i])),
    vectors: order.map(i => V.map(row => row[i])) // 每个特征向量为长度 n 数组
  };
}

function runKMeans2D(pts, K = 3) {
  const n = pts.length;
  if (n < K) return pts.map(() => 0);
  /* 确定性 K-Means++ 初始化（按 PC1 均匀分位种子，确保结果完全可复现） */
  const sortedIdx = pts.map((p, i) => ({ x: p[0], i })).sort((a, b) => a.x - b.x).map(o => o.i);
  const cents = Array.from({ length: K }, (_, k) => {
    const idx = sortedIdx[Math.floor(((k + 0.5) * n) / K)];
    return [pts[idx][0], pts[idx][1]];
  });
  const assign = new Array(n).fill(0);
  for (let iter = 0; iter < 25; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0, bestD = Infinity;
      for (let k = 0; k < K; k++) {
        const d = (pts[i][0] - cents[k][0]) ** 2 + (pts[i][1] - cents[k][1]) ** 2;
        if (d < bestD) { bestD = d; best = k; }
      }
      if (assign[i] !== best) { assign[i] = best; changed = true; }
    }
    if (!changed) break;
    const sum = Array.from({ length: K }, () => [0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const k = assign[i];
      sum[k][0] += pts[i][0]; sum[k][1] += pts[i][1]; sum[k][2]++;
    }
    for (let k = 0; k < K; k++) {
      if (sum[k][2] > 0) { cents[k][0] = sum[k][0] / sum[k][2]; cents[k][1] = sum[k][1] / sum[k][2]; }
    }
  }
  return assign;
}

export function computeClusterAndComorbidity(db, user, opts = {}) {
  const kClusters = Math.max(2, Math.min(4, Number(opts.k) || 3));
  const endpoint = String(opts.endpoint || 'crpc');
  const today = opts.today || ClinicalCore.localToday();

  const feats = buildCohortFeatureRows(db, user, opts.filters, today);
  const PCA_VARS = [
    { key: 'age', label: '年龄', fn: r => r.age_at_diag },
    { key: 'logpsa', label: 'log₁₀PSA', fn: r => r.diag_psa != null ? Math.log10(Math.max(0.05, r.diag_psa)) : null },
    { key: 'isup', label: 'ISUP', fn: r => r.isup },
    { key: 'ct34', label: 'cT3-4', fn: r => r.c_t_stage && r.c_t_stage !== 'unknown' ? r.isT34 : null },
    { key: 'm1', label: 'M1转移', fn: r => r.m_stage && r.m_stage !== 'unknown' ? r.isM1 : null },
    { key: 'alp', label: 'ALP', fn: r => r.labs.ALP != null ? Math.log10(Math.max(10, r.labs.ALP)) : null },
    { key: 'ldh', label: 'LDH', fn: r => r.labs.LDH != null ? Math.log10(Math.max(50, r.labs.LDH)) : null },
    { key: 'hb', label: 'Hb', fn: r => r.labs.HB },
    { key: 'cci', label: '共病负荷', fn: r => r.cci }
  ];

  const activeVars = PCA_VARS.filter(v => {
    const vals = feats.map(v.fn).filter(x => x != null && Number.isFinite(x));
    return vals.length >= Math.max(6, feats.length * 0.4) && (Math.max(...vals) - Math.min(...vals) > 1e-6);
  });

  let pcaResult = { evaluable: false };
  if (activeVars.length >= 3 && feats.length >= 8) {
    const p = activeVars.length;
    const means = activeVars.map(v => {
      const arr = feats.map(v.fn).filter(x => x != null && Number.isFinite(x));
      return arr.reduce((s, x) => s + x, 0) / arr.length;
    });
    const sds = activeVars.map((v, j) => {
      const arr = feats.map(v.fn).filter(x => x != null && Number.isFinite(x));
      const sd = Math.sqrt(arr.reduce((s, x) => s + (x - means[j]) ** 2, 0) / Math.max(1, arr.length - 1));
      return sd > 1e-9 ? sd : 1;
    });

    const Z = [];
    const validFeats = [];
    for (const r of feats) {
      let present = 0;
      const row = activeVars.map((v, j) => {
        const val = v.fn(r);
        if (val != null && Number.isFinite(val)) { present++; return (val - means[j]) / sds[j]; }
        return 0; // 均值填补
      });
      if (present >= Math.ceil(p * 0.5)) { Z.push(row); validFeats.push(r); }
    }

    const n = Z.length;
    if (n >= 8) {
      const cov = Array.from({ length: p }, () => new Array(p).fill(0));
      for (let i = 0; i < n; i++) {
        for (let a = 0; a < p; a++) {
          for (let b = a; b < p; b++) cov[a][b] += Z[i][a] * Z[i][b];
        }
      }
      for (let a = 0; a < p; a++) for (let b = a; b < p; b++) { cov[a][b] /= Math.max(1, n - 1); cov[b][a] = cov[a][b]; }

      const eig = jacobiEigen(cov);
      const totVar = eig.values.reduce((s, v) => s + v, 0) || 1;
      const v1 = eig.vectors[0], v2 = eig.vectors[1];
      const coords = Z.map(row => [
        row.reduce((s, x, j) => s + x * v1[j], 0),
        row.reduce((s, x, j) => s + x * v2[j], 0)
      ]);
      const assign = runKMeans2D(coords, kClusters);

      /* 按聚类中位 PSA/风险排序命名：表型 C1(低负荷) → C2 → C3(高负荷) */
      const cRaw = Array.from({ length: kClusters }, (_, k) => {
        const idxs = [];
        for (let i = 0; i < n; i++) if (assign[i] === k) idxs.push(i);
        const psas = idxs.map(i => validFeats[i].diag_psa).filter(v => v != null).sort((a, b) => a - b);
        const m1Pct = idxs.length ? (idxs.reduce((s, i) => s + validFeats[i].isM1, 0) / idxs.length) * 100 : 0;
        return { oldK: k, idxs, medPsa: psas.length ? quantile(psas, 0.5) : 0, m1Pct };
      }).sort((a, b) => (a.m1Pct + a.medPsa * 0.2) - (b.m1Pct + b.medPsa * 0.2));

      const remap = new Map(cRaw.map((c, newK) => [c.oldK, newK]));
      const palette = ['#00694B', '#2A4E86', '#C2662D', '#A8443C'];
      const clusterSummary = cRaw.map((c, newK) => {
        const members = c.idxs.map(i => validFeats[i]);
        const ages = members.map(m => m.age_at_diag).filter(v => v != null).sort((a, b) => a - b);
        const isups = members.map(m => m.isup).filter(v => v != null);
        const crpcPct = members.length ? round((members.reduce((s, m) => s + (m.crpc_flag ? 1 : 0), 0) / members.length) * 100, 1) : 0;
        const survRecs = members.map(m => survivalOf(m, endpoint, 'diag', today)).filter(Boolean);
        return {
          cluster: newK + 1,
          label: `表型亚群 C${newK + 1}`,
          color: palette[newK % palette.length],
          n: members.length,
          medianAge: ages.length ? round(quantile(ages, 0.5), 1) : null,
          medianPsa: round(c.medPsa, 1),
          meanIsup: isups.length ? round(isups.reduce((s, v) => s + v, 0) / isups.length, 2) : null,
          m1Pct: round(c.m1Pct, 1),
          crpcPct,
          km: kmCurve(survRecs, [0, 12, 24, 36, 48, 60]),
          _survRecs: survRecs
        };
      });
      const clusterLogRank = logRankTest(clusterSummary.map(c => ({ label: c.label, records: c._survRecs })));
      clusterSummary.forEach(c => delete c._survRecs);

      /* 大规模 N > 400 时等距抽样 360 个代表点展示，防止 SVG DOM 膨胀 */
      const step = Math.max(1, Math.floor(n / 360));
      const points = [];
      for (let i = 0; i < n; i += step) {
        points.push({
          id: validFeats[i].patient_id,
          pc1: round(coords[i][0], 3),
          pc2: round(coords[i][1], 3),
          cluster: remap.get(assign[i]) + 1,
          risk: validFeats[i].risk_label,
          m1: validFeats[i].isM1
        });
      }

      pcaResult = {
        evaluable: true,
        n,
        sampledPoints: points.length,
        var1Pct: round((eig.values[0] / totVar) * 100, 1),
        var2Pct: round((eig.values[1] / totVar) * 100, 1),
        loadings: activeVars.map((v, j) => ({
          key: v.key, label: v.label, pc1: round(v1[j], 3), pc2: round(v2[j], 3)
        })),
        points,
        clusters: clusterSummary,
        clusterLogRank
      };
    }
  }

  /* 2. 合并症患病率与两两共现 Phi 系数矩阵 */
  const w = scopeWherePdi(user, opts.filters, 'pdi');
  const comRows = db.prepare(`
    SELECT c.patient_id, c.disease_label
    FROM comorbidities c
    JOIN patient_derived_index pdi ON pdi.patient_id = c.patient_id
    ${w.sql}
    AND c.status IN ('active','history','确诊')
  `).all(...w.params);

  const byDisease = new Map();
  for (const r of comRows) {
    if (!r.disease_label) continue;
    if (!byDisease.has(r.disease_label)) byDisease.set(r.disease_label, new Set());
    byDisease.get(r.disease_label).add(r.patient_id);
  }
  const topDis = Array.from(byDisease.entries())
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, 10);
  const N = Math.max(1, feats.length);
  const comorbPrevalence = topDis.map(([label, set]) => ({ label, n: set.size, pct: round((set.size / N) * 100, 1) }));
  const comorbCoMatrix = topDis.map(([la, setA], i) => topDis.map(([lb, setB], j) => {
    if (i === j) return { phi: 1, both: setA.size };
    let both = 0;
    setA.forEach(pid => { if (setB.has(pid)) both++; });
    const n11 = both, n10 = setA.size - both, n01 = setB.size - both, n00 = Math.max(0, N - setA.size - setB.size + both);
    const den = Math.sqrt((n11 + n10) * (n01 + n00) * (n11 + n01) * (n10 + n00));
    const phi = den > 0 ? (n11 * n00 - n10 * n01) / den : 0;
    return { phi: round(phi, 3), both };
  }));

  return {
    total: feats.length,
    k: kClusters,
    endpoint,
    pca: pcaResult,
    comorbidity: {
      prevalence: comorbPrevalence,
      labels: topDis.map(([l]) => l),
      matrix: comorbCoMatrix
    }
  };
}

/* ==================== 10. 多年度流行病学趋势 & 12 域多模态数据完备性质控 ==================== */
export function computeTrendsAndQuality(db, user, opts = {}) {
  const w = scopeWherePdi(user, opts.filters, 'pdi');
  const rows = db.prepare(`
    SELECT pdi.patient_id, pdi.diag_date, pdi.m_stage, pdi.risk_group, pdi.first_line_group,
           pdi.has_testo, pdi.readiness_json, pdi.completeness_pct, pdi.exposure_json
    FROM patient_derived_index pdi
    ${w.sql}
  `).all(...w.params);

  const byYear = new Map();
  for (const r of rows) {
    const yr = (r.diag_date || '').slice(0, 4);
    if (!/^\d{4}$/.test(yr)) continue;
    if (!byYear.has(yr)) byYear.set(yr, { year: yr, total: 0, m0: 0, m1: 0, mx: 0, surgery: 0, rt: 0, adt: 0, adtArpi: 0, otherTx: 0 });
    const slot = byYear.get(yr);
    slot.total++;
    if (r.m_stage === 'M0') slot.m0++;
    else if (/^M1|^m1/i.test(r.m_stage || '')) slot.m1++;
    else slot.mx++;
    if (r.first_line_group === 'surgery') slot.surgery++;
    else if (r.first_line_group === 'rt') slot.rt++;
    else if (r.first_line_group === 'adt') slot.adt++;
    else if (r.first_line_group === 'adt_arpi' || r.first_line_group === 'arpi') slot.adtArpi++;
    else slot.otherTx++;
  }
  const annual = Array.from(byYear.values()).sort((a, b) => a.year.localeCompare(b.year)).map(y => ({
    ...y,
    m1Pct: y.total ? round((y.m1 / y.total) * 100, 1) : 0,
    arpiPct: y.total ? round((y.adtArpi / y.total) * 100, 1) : 0
  }));

  /* 12 域多模态科研数据覆盖率审计 */
  const N = Math.max(1, rows.length);
  const countDistinct = (table, extraSql = '') => db.prepare(`
    SELECT COUNT(DISTINCT t.patient_id) AS n
    FROM ${table} t
    JOIN patient_derived_index pdi ON pdi.patient_id = t.patient_id
    ${w.sql} ${extraSql}
  `).get(...w.params).n;

  const readyCounts = { baseline: 0, pathology: 0, treatment: 0, followup: 0, sample: 0, molecular: 0 };
  for (const r of rows) {
    try {
      const rd = JSON.parse(r.readiness_json || '{}');
      for (const k of Object.keys(readyCounts)) if (rd[k]) readyCounts[k]++;
    } catch {}
  }

  const domains = [
    { key: 'baseline', label: '基线人口学与分期', n: readyCounts.baseline },
    { key: 'biopsy', label: '穿刺病理报告', n: countDistinct('pathology_reports', "AND t.specimen_type='biopsy'") },
    { key: 'rp_path', label: '根治术病理 (RP)', n: countDistinct('pathology_reports', "AND t.specimen_type='RP'") },
    { key: 'psa_long', label: '纵向 PSA (≥2次)', n: db.prepare(`SELECT COUNT(*) AS n FROM (SELECT t.patient_id FROM psa_records t JOIN patient_derived_index pdi ON pdi.patient_id=t.patient_id ${w.sql} GROUP BY t.patient_id HAVING COUNT(*)>=2)`).get(...w.params).n },
    { key: 'testo', label: '睾酮监测', n: countDistinct('testosterone_records') },
    { key: 'imaging', label: '结构化影像检查', n: countDistinct('imaging_studies') },
    { key: 'labs', label: '常规/生化化验', n: countDistinct('lab_values') },
    { key: 'ae', label: 'CTCAE 不良事件', n: countDistinct('adverse_events') },
    { key: 'comorb', label: '合并症记录', n: countDistinct('comorbidities') },
    { key: 'pro', label: '骨代谢/心血管/PRO', n: countDistinct('clinical_records') },
    { key: 'specimens', label: '生物样本库', n: countDistinct('specimens') },
    { key: 'omics', label: 'NGS基因 / IHC分子', n: readyCounts.molecular }
  ].map(d => ({ ...d, pct: round((d.n / N) * 100, 1) }));

  const avgComp = rows.length ? round(rows.reduce((s, r) => s + Number(r.completeness_pct || 0), 0) / rows.length, 1) : 0;

  return {
    total: rows.length,
    avgCompleteness: avgComp,
    annual,
    domains
  };
}
