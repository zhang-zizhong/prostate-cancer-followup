/*!
 * 前列腺癌随访与科研数据库 · 物化派生索引与高并发聚合引擎 (M2)
 * Copyright © 2026 张子众 (Zhang Zizhong)
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/* 同构加载前端纯函数核心：确保服务端索引与前端工作台 100% 同口径 */
function loadCoreBundle() {
  const sandbox = { module: { exports: {} }, console, Date, Math, Number, String, Array, Object, Set, Map, RegExp, JSON, isNaN, parseFloat, parseInt };
  sandbox.globalThis = sandbox;
  const run = rel => {
    sandbox.module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(PUBLIC_DIR, rel), 'utf8'), sandbox, { filename: rel });
    return sandbox.module.exports;
  };
  const ClinicalCore = run('clinical-core.js');
  sandbox.ClinicalCore = ClinicalCore;
  const RecordCore = run('record-core.js');
  sandbox.RecordCore = RecordCore;
  const CohortCore = run('cohort-core.js');
  sandbox.CohortCore = CohortCore;
  return { ClinicalCore, RecordCore, CohortCore };
}

export const { ClinicalCore, RecordCore, CohortCore } = loadCoreBundle();

export const DERIVED_SCHEMA_VERSION = '2026-11-27-m2-v1';

export function ensureDerivedIndexSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_derived_index (
      patient_id             TEXT PRIMARY KEY,
      owner                  TEXT DEFAULT '',
      deleted_at             TEXT,
      name                   TEXT DEFAULT '',
      admission_no           TEXT DEFAULT '',
      admission_no_masked    TEXT DEFAULT '',
      diag_date              TEXT DEFAULT '',
      age_at_diag            INTEGER,
      current_age            INTEGER,
      followup_status        TEXT DEFAULT '在访',
      clinical_stage         TEXT DEFAULT '',
      pathologic_stage       TEXT DEFAULT '',
      stage_summary          TEXT DEFAULT '',
      gleason                TEXT DEFAULT '',
      isup                   INTEGER,
      c_t_stage              TEXT DEFAULT 'unknown',
      m_stage                TEXT DEFAULT 'unknown',
      m_stage_label          TEXT DEFAULT '',
      risk_group             TEXT DEFAULT 'insufficient',
      risk_label             TEXT DEFAULT '',
      tumor_burden           TEXT DEFAULT '',
      disease_code           TEXT DEFAULT 'pending',
      disease_label          TEXT DEFAULT '待评估',
      warning_color          TEXT DEFAULT 'pending',
      warning_label          TEXT DEFAULT '待评估',
      first_line_group       TEXT DEFAULT 'other',
      line_count             INTEGER DEFAULT 0,
      current_regimen        TEXT DEFAULT '',
      treatment              TEXT DEFAULT '',
      diag_psa               REAL,
      latest_psa             REAL,
      latest_psa_date        TEXT DEFAULT '',
      latest_psa_below_lod   INTEGER DEFAULT 0,
      latest_psa_lod         REAL,
      psa_sparkline_json     TEXT DEFAULT '[]',
      psadt_months           REAL,
      psav_yr                REAL,
      nadir_psa              REAL,
      latest_testo           REAL,
      latest_testo_entered   REAL,
      latest_testo_unit      TEXT DEFAULT 'ng/dl',
      latest_testo_date      TEXT DEFAULT '',
      needs_castration       INTEGER DEFAULT 0,
      castration_status      TEXT DEFAULT 'unknown',
      castration_label       TEXT DEFAULT '未评估',
      castration_source      TEXT DEFAULT 'none',
      has_testo              INTEGER DEFAULT 0,
      next_due_date          TEXT DEFAULT '',
      next_due_item          TEXT DEFAULT '',
      psa_testo_due_date     TEXT DEFAULT '',
      missing_baseline_count INTEGER DEFAULT 0,
      missing_baseline_item  TEXT DEFAULT '',
      crpc_indeterminate     INTEGER DEFAULT 0,
      bcr_flag               INTEGER DEFAULT 0,
      bcr_date               TEXT DEFAULT '',
      crpc_flag              INTEGER DEFAULT 0,
      crpc_date              TEXT DEFAULT '',
      met_event_flag         INTEGER DEFAULT 0,
      met_event_date         TEXT DEFAULT '',
      death_flag             INTEGER DEFAULT 0,
      death_date             TEXT DEFAULT '',
      death_cause            TEXT DEFAULT '',
      lost_flag              INTEGER DEFAULT 0,
      lost_date              TEXT DEFAULT '',
      last_contact_date      TEXT DEFAULT '',
      followup_months        REAL,
      surg_date              TEXT DEFAULT '',
      rt_end_date            TEXT DEFAULT '',
      adt_start_date         TEXT DEFAULT '',
      core_ready             INTEGER DEFAULT 0,
      all_ready              INTEGER DEFAULT 0,
      readiness_json         TEXT DEFAULT '{}',
      completeness_pct       INTEGER DEFAULT 0,
      missing_core_profile   INTEGER DEFAULT 0,
      exposure_json          TEXT DEFAULT '{}',
      pathology_json         TEXT DEFAULT '{}',
      molecular_json         TEXT DEFAULT '{}',
      data_issue_count       INTEGER DEFAULT 0,
      updated_at             TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_pdi_scope_id ON patient_derived_index(deleted_at, owner, patient_id);
    CREATE INDEX IF NOT EXISTS idx_pdi_warn ON patient_derived_index(deleted_at, warning_color);
    CREATE INDEX IF NOT EXISTS idx_pdi_disease ON patient_derived_index(deleted_at, disease_code);
    CREATE INDEX IF NOT EXISTS idx_pdi_risk ON patient_derived_index(deleted_at, risk_group);
    CREATE INDEX IF NOT EXISTS idx_pdi_due ON patient_derived_index(deleted_at, next_due_date);
    CREATE INDEX IF NOT EXISTS idx_pdi_diag ON patient_derived_index(deleted_at, diag_date);
    CREATE INDEX IF NOT EXISTS idx_pdi_name ON patient_derived_index(name);
    CREATE INDEX IF NOT EXISTS idx_pdi_adm ON patient_derived_index(admission_no);
  `);
}

function stageSummaryText(p) {
  const c = (p.clinicalStage || '').trim();
  const pa = (p.pathologicStage || '').trim();
  if (c && pa) return c + ' / ' + pa;
  return c || pa || p.stage || '';
}

function currentRegimenText(p) {
  const lines = (p.treatmentLines || []).slice().sort((a, b) =>
    String(b.startDate || '').localeCompare(String(a.startDate || '')) || (Number(b.lineNo) || 0) - (Number(a.lineNo) || 0)
  );
  if (lines.length) {
    const l = lines[0];
    return [l.setting, l.regimen].filter(Boolean).join(' · ') || p.treatment || '—';
  }
  const meds = (p.medications || []).filter(m => !m.endDate);
  if (meds.length) return meds.map(m => m.drug).slice(0, 3).join('+');
  return p.treatment || '—';
}

function earliestOutcomeDate(p, type) {
  const dates = (p.outcomes || []).filter(o => o && o.outcomeType === type && o.eventDate).map(o => o.eventDate).sort();
  return dates[0] || '';
}
function earliestEventDate(p, types) {
  const dates = (p.events || []).filter(e => e && e.date && types.includes(e.type)).map(e => e.date).sort();
  return dates[0] || '';
}

export function computeDerivedRow(p, rawRow, todayIso) {
  const today = todayIso || ClinicalCore.localToday();
  const a = ClinicalCore.assess(p, today);
  const psas = (p.psa || []).slice().sort((x, y) => String(x.date).localeCompare(String(y.date)) || (x.id || 0) - (y.id || 0));
  const lastPsa = psas.length ? psas[psas.length - 1] : null;
  const diagPsaObj = CohortCore.diagnosticPsa(p);
  const spark = psas.slice(-8).map(x => ({
    d: x.date,
    v: Number(x.val),
    l: x.belowLod ? 1 : 0
  }));
  const textos = (p.testo || []).slice().sort((x, y) => String(x.date).localeCompare(String(y.date)) || (x.id || 0) - (y.id || 0));
  const lastTesto = textos.length ? textos[textos.length - 1] : null;

  /* 随访计划下次到期日期锚点 */
  const intervals = (a.plan && a.plan.intervals) || [];
  const withDue = intervals.filter(x => x.due).slice().sort((x, y) => String(x.due).localeCompare(String(y.due)));
  const firstDue = withDue[0] || null;
  const psaTestoDue = withDue.find(x => /PSA|睾酮/.test(x.item)) || null;
  const missingBase = (a.plan && a.plan.missing) || [];

  /* 科研就绪度 6 层 */
  const layers = CohortCore.readiness(p, today);
  const readMap = {};
  layers.forEach(x => { readMap[x.key] = x.ready ? 1 : 0; });
  const coreReady = (readMap.baseline && readMap.pathology && readMap.treatment && readMap.followup) ? 1 : 0;
  const allReady = layers.every(x => x.ready) ? 1 : 0;

  /* 病理高危特征（含 eligible 与 hit，便于服务端 O(1) 聚合） */
  const pathObj = {};
  CohortCore.pathologyRows([p]).forEach(r => {
    pathObj[r.key] = { e: r.eligible ? 1 : 0, h: r.n ? 1 : 0 };
  });
  /* 治疗暴露 */
  const expObj = CohortCore.treatmentExposure(p);
  /* 分子/样本 */
  const molObj = {};
  CohortCore.molecularRows([p]).forEach(r => { molObj[r.key] = r.n ? 1 : 0; });

  /* 结局标记与日期 */
  const bcrFlag = ((p.outcomes || []).some(o => o.outcomeType === 'BCR') ||
    (p.events || []).some(e => e.type === '生化复发确认') || !!a.bcrConfirmed) ? 1 : 0;
  const bcrDate = earliestOutcomeDate(p, 'BCR') || earliestEventDate(p, ['生化复发确认']);
  const crpcFlag = ((p.outcomes || []).some(o => o.outcomeType === 'CRPC') ||
    (p.events || []).some(e => e.type === '去势抵抗确认') || (a.disease && a.disease.code === 'crpc')) ? 1 : 0;
  const crpcDate = earliestOutcomeDate(p, 'CRPC') || earliestEventDate(p, ['去势抵抗确认']);
  const metEvFlag = ((p.outcomes || []).some(o => o.outcomeType === 'metastasis') ||
    (p.events || []).some(e => e.type === '转移确认' || e.type === '转移灶局部治疗')) ? 1 : 0;
  const metEvDate = earliestOutcomeDate(p, 'metastasis') || earliestEventDate(p, ['转移确认', '转移灶局部治疗']);
  const deathOut = (p.outcomes || []).find(o => o && o.outcomeType === 'death');
  const deathFlag = (deathOut || p.followupStatus === '死亡') ? 1 : 0;
  const deathDate = (deathOut && deathOut.eventDate) || '';
  const deathCause = (deathOut && deathOut.deathCause) || '';
  const lostOut = (p.outcomes || []).find(o => o && o.outcomeType === 'lost');
  const lostFlag = (lostOut || p.followupStatus === '失访') ? 1 : 0;
  const lostDate = (lostOut && (lostOut.lastContactDate || lostOut.eventDate)) || (lostFlag ? (p.lastFollowupDate || '') : '');
  const lastC = CohortCore.lastContact(p, today) || '';
  const fuMonths = CohortCore.followupMonths(p, today);

  const hasTx = !!(p.treatment || (p.treatmentLines || []).length ||
    (p.medications || []).some(m => m && ['adt', 'arpi', 'endocrine'].includes(m.category)));
  const needsCast = ClinicalCore.needsCastration(p) ? 1 : 0;
  const missingCoreProfile = (!p.clinicalStage || !p.gleason || !hasTx || (needsCast && !textos.length)) ? 1 : 0;
  const crpcIndet = ((a.crpc && a.crpc.state === 'indeterminate') || (a.mprog && a.mprog.state === 'indeterminate')) ? 1 : 0;

  const isup = CohortCore.isupOfPatient(p);
  const comp = RecordCore.completeness(p);
  const tb = ClinicalCore.tumorBurden(p);

  return {
    patient_id: p.id,
    owner: p.owner || '',
    deleted_at: (rawRow && rawRow.deleted_at) || null,
    name: p.name || '',
    admission_no: (rawRow && rawRow.admission_no) || '',
    admission_no_masked: p.admissionNoMasked || '',
    diag_date: p.date || '',
    age_at_diag: ClinicalCore.ageAtDiag(p),
    current_age: p.age != null ? Number(p.age) : null,
    followup_status: p.followupStatus || '在访',
    clinical_stage: p.clinicalStage || '',
    pathologic_stage: p.pathologicStage || '',
    stage_summary: stageSummaryText(p),
    gleason: CohortCore.gleasonOf(p) || '',
    isup: isup != null ? Number(isup) : null,
    c_t_stage: CohortCore.cStageGroup(p),
    m_stage: CohortCore.mStageGroup(p),
    m_stage_label: ClinicalCore.mStageOf(p),
    risk_group: CohortCore.riskGroup(a),
    risk_label: (a.strata && a.strata.strata) || '待评估',
    tumor_burden: tb ? tb.label : '',
    disease_code: CohortCore.diseaseGroup(a),
    disease_label: (a.disease && a.disease.label) || '待评估',
    warning_color: CohortCore.warningGroup(a),
    warning_label: (a.warning && a.warning.label) || '待评估',
    first_line_group: CohortCore.firstLineGroup(p),
    line_count: (p.treatmentLines || []).length,
    current_regimen: currentRegimenText(p),
    treatment: p.treatment || '',
    diag_psa: diagPsaObj ? Number(diagPsaObj.val) : null,
    latest_psa: lastPsa ? Number(lastPsa.val) : null,
    latest_psa_date: lastPsa ? (lastPsa.date || '') : '',
    latest_psa_below_lod: lastPsa && lastPsa.belowLod ? 1 : 0,
    latest_psa_lod: lastPsa && lastPsa.lod != null ? Number(lastPsa.lod) : null,
    psa_sparkline_json: JSON.stringify(spark),
    psadt_months: a.psadt != null ? Math.round(a.psadt * 10) / 10 : null,
    psav_yr: a.psav != null ? Math.round(a.psav * 100) / 100 : null,
    nadir_psa: a.nadir != null ? Number(a.nadir) : null,
    latest_testo: lastTesto ? Number(lastTesto.val) : null,
    latest_testo_entered: lastTesto && lastTesto.enteredVal != null ? Number(lastTesto.enteredVal) : (lastTesto ? Number(lastTesto.val) : null),
    latest_testo_unit: lastTesto ? (lastTesto.unit || 'ng/dl') : 'ng/dl',
    latest_testo_date: lastTesto ? (lastTesto.date || '') : '',
    needs_castration: needsCast,
    castration_status: (a.castration && a.castration.status) || 'unknown',
    castration_label: (a.castration && a.castration.label) || '未评估',
    castration_source: (a.castration && a.castration.source) || 'none',
    has_testo: textos.length ? 1 : 0,
    next_due_date: firstDue ? firstDue.due : '',
    next_due_item: firstDue ? firstDue.item : '',
    psa_testo_due_date: psaTestoDue ? psaTestoDue.due : '',
    missing_baseline_count: missingBase.length,
    missing_baseline_item: missingBase[0] ? missingBase[0].item : '',
    crpc_indeterminate: crpcIndet,
    bcr_flag: bcrFlag,
    bcr_date: bcrDate,
    crpc_flag: crpcFlag,
    crpc_date: crpcDate,
    met_event_flag: metEvFlag,
    met_event_date: metEvDate,
    death_flag: deathFlag,
    death_date: deathDate,
    death_cause: deathCause,
    lost_flag: lostFlag,
    lost_date: lostDate,
    last_contact_date: lastC,
    followup_months: fuMonths != null ? Math.round(fuMonths * 10) / 10 : null,
    surg_date: (a.surgeryCtx && a.surgeryCtx.since) || p.surgDate || '',
    rt_end_date: (a.rtCtx && a.rtCtx.since) || p.rtEndDate || '',
    adt_start_date: a.adtStart || p.adtStartDate || '',
    core_ready: coreReady,
    all_ready: allReady,
    readiness_json: JSON.stringify(readMap),
    completeness_pct: comp ? comp.pct : 0,
    missing_core_profile: missingCoreProfile,
    exposure_json: JSON.stringify(expObj),
    pathology_json: JSON.stringify(pathObj),
    molecular_json: JSON.stringify(molObj),
    data_issue_count: (a.dataIssues || []).length,
    updated_at: new Date().toISOString()
  };
}

const UPSERT_COLS = [
  'patient_id', 'owner', 'deleted_at', 'name', 'admission_no', 'admission_no_masked', 'diag_date',
  'age_at_diag', 'current_age', 'followup_status', 'clinical_stage', 'pathologic_stage', 'stage_summary',
  'gleason', 'isup', 'c_t_stage', 'm_stage', 'm_stage_label', 'risk_group', 'risk_label', 'tumor_burden',
  'disease_code', 'disease_label', 'warning_color', 'warning_label', 'first_line_group', 'line_count',
  'current_regimen', 'treatment', 'diag_psa', 'latest_psa', 'latest_psa_date', 'latest_psa_below_lod',
  'latest_psa_lod', 'psa_sparkline_json', 'psadt_months', 'psav_yr', 'nadir_psa', 'latest_testo',
  'latest_testo_entered', 'latest_testo_unit', 'latest_testo_date', 'needs_castration', 'castration_status',
  'castration_label', 'castration_source', 'has_testo', 'next_due_date', 'next_due_item', 'psa_testo_due_date',
  'missing_baseline_count', 'missing_baseline_item', 'crpc_indeterminate', 'bcr_flag', 'bcr_date', 'crpc_flag',
  'crpc_date', 'met_event_flag', 'met_event_date', 'death_flag', 'death_date', 'death_cause', 'lost_flag',
  'lost_date', 'last_contact_date', 'followup_months', 'surg_date', 'rt_end_date', 'adt_start_date',
  'core_ready', 'all_ready', 'readiness_json', 'completeness_pct', 'missing_core_profile', 'exposure_json',
  'pathology_json', 'molecular_json', 'data_issue_count', 'updated_at'
];

const UPSERT_SQL = `INSERT OR REPLACE INTO patient_derived_index (${UPSERT_COLS.join(',')}) VALUES (${UPSERT_COLS.map(c => '@' + c).join(',')})`;

export function upsertDerivedPatient(db, patientId, buildPatientFn, buildResearchMapsFn) {
  const raw = db.prepare('SELECT * FROM patients WHERE id=?').get(patientId);
  if (!raw) {
    db.prepare('DELETE FROM patient_derived_index WHERE patient_id=?').run(patientId);
    return;
  }
  const rMap = buildResearchMapsFn([raw.id]);
  const full = buildPatientFn(raw, { detail: false, research: rMap.get(raw.id) });
  const row = computeDerivedRow(full, raw);
  db.prepare(UPSERT_SQL).run(row);
}

export function rebuildDerivedIndex(db, buildPatientFn, buildResearchMapsFn, opts = {}) {
  const force = !!opts.force;
  const metaRow = db.prepare("SELECT value FROM meta WHERE key='derived_index_ver'").get();
  const pCount = db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;
  const idxCount = db.prepare('SELECT COUNT(*) AS n FROM patient_derived_index').get().n;
  if (!force && metaRow && metaRow.value === DERIVED_SCHEMA_VERSION && pCount === idxCount) {
    return { rebuilt: false, count: idxCount };
  }
  const t0 = Date.now();
  const allRaw = db.prepare('SELECT * FROM patients ORDER BY id').all();
  const stmt = db.prepare(UPSERT_SQL);
  const today = ClinicalCore.localToday();
  db.prepare('DELETE FROM patient_derived_index').run();
  const BATCH = 200;
  for (let i = 0; i < allRaw.length; i += BATCH) {
    const slice = allRaw.slice(i, i + BATCH);
    const rMap = buildResearchMapsFn(slice.map(x => x.id));
    db.transaction(() => {
      for (const raw of slice) {
        const p = buildPatientFn(raw, { detail: false, research: rMap.get(raw.id) });
        stmt.run(computeDerivedRow(p, raw, today));
      }
    })();
  }
  db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('derived_index_ver', ?)").run(DERIVED_SCHEMA_VERSION);
  return { rebuilt: true, count: allRaw.length, ms: Date.now() - t0 };
}

/* ---- 高并发动态筛选 SQL 构建：支持今日工作台、总览下钻与 M4 多条件组合筛选 ---- */
function scopeClause(user) {
  const isRes = user && user.role === 'researcher';
  const scopeAll = (user && user.role === 'admin') || isRes;
  if (scopeAll) return { sql: 'deleted_at IS NULL', params: [] };
  return { sql: 'deleted_at IS NULL AND owner = ?', params: [user ? user.username : ''] };
}

function addFilterClause(conds, params, filterKey, today) {
  if (!filterKey || filterKey === 'all' || filterKey === 'ov:all') return;
  const active = "followup_status = '在访'";
  if (filterKey === 'wb-due') {
    conds.push(active + " AND next_due_date <> '' AND next_due_date < ?");
    params.push(today);
    return;
  }
  if (filterKey === 'wb-testo') {
    conds.push(active + " AND needs_castration = 1 AND has_testo = 1 AND castration_status = 'noncastrate'");
    return;
  }
  if (filterKey === 'wb-crpc') {
    conds.push(active + " AND (crpc_indeterminate = 1 OR (needs_castration = 1 AND has_testo = 1 AND latest_testo_date <> '' AND julianday(?) - julianday(latest_testo_date) > 120))");
    params.push(today);
    return;
  }
  if (filterKey === 'wb-m1' || filterKey === 'm1-unspecified') {
    conds.push(active + " AND m_stage = 'm1_nos'");
    return;
  }
  if (filterKey === 'testo-missing') {
    conds.push(active + ' AND needs_castration = 1 AND has_testo = 0');
    return;
  }
  if (filterKey === 'wb-missing') {
    conds.push(active + ' AND missing_core_profile = 1');
    return;
  }
  if (filterKey === 'wb-core') {
    conds.push(active + ' AND completeness_pct < 80');
    return;
  }
  if (filterKey === 'ov:kpi-surgery' || filterKey === 'ov:exposure:surgery') {
    conds.push("json_extract(exposure_json, '$.surgery') = 1");
    return;
  }
  if (filterKey === 'ov:kpi-radio' || filterKey === 'ov:exposure:rt') {
    conds.push("json_extract(exposure_json, '$.rt') = 1");
    return;
  }
  if (filterKey === 'ov:kpi-hormone') {
    conds.push("(json_extract(exposure_json, '$.adt') = 1 OR json_extract(exposure_json, '$.arpi') = 1)");
    return;
  }
  if (filterKey === 'ov:kpi-red') { conds.push("warning_color = 'red'"); return; }
  if (filterKey === 'ov:kpi-yellow') { conds.push("warning_color = 'yellow'"); return; }
  if (filterKey === 'ov:ready:core') { conds.push('core_ready = 1'); return; }
  if (filterKey === 'ov:ready:all') { conds.push('all_ready = 1'); return; }

  const parts = String(filterKey).split(':');
  if (parts[0] !== 'ov' || parts.length < 3) return;
  const kind = parts[1];
  const val = parts.slice(2).join(':');
  switch (kind) {
    case 'treat': conds.push('first_line_group = ?'); params.push(val); break;
    case 'disease': conds.push('disease_code = ?'); params.push(val); break;
    case 'gleason':
      if (val === 'unknown') conds.push("(gleason = '' OR gleason IS NULL)");
      else { conds.push('gleason = ?'); params.push(val); }
      break;
    case 'warning': conds.push('warning_color = ?'); params.push(val); break;
    case 'risk': conds.push('risk_group = ?'); params.push(val); break;
    case 'mstage': conds.push('m_stage = ?'); params.push(val); break;
    case 'cstage': conds.push('c_t_stage = ?'); params.push(val); break;
    case 'isup':
      if (val === 'unknown') conds.push('isup IS NULL');
      else { conds.push('isup = ?'); params.push(Number(val)); }
      break;
    case 'age':
      if (val === 'lt60') conds.push('age_at_diag IS NOT NULL AND age_at_diag < 60');
      else if (val === '60_69') conds.push('age_at_diag >= 60 AND age_at_diag < 70');
      else if (val === '70_79') conds.push('age_at_diag >= 70 AND age_at_diag < 80');
      else if (val === 'ge80') conds.push('age_at_diag >= 80');
      else conds.push('age_at_diag IS NULL');
      break;
    case 'lines':
      if (val === '3') conds.push('line_count >= 3');
      else { conds.push('line_count = ?'); params.push(Number(val)); }
      break;
    case 'endpoint':
      if (val === 'bcr') conds.push('bcr_flag = 1');
      else if (val === 'crpc') conds.push('crpc_flag = 1');
      else if (val === 'met') conds.push('met_event_flag = 1');
      else if (val === 'death') conds.push('death_flag = 1');
      else if (val === 'lost') conds.push('lost_flag = 1');
      break;
    case 'followup':
      if (val === 'lt1') conds.push('followup_months IS NOT NULL AND followup_months < 12');
      else if (val === '1_3') conds.push('followup_months >= 12 AND followup_months < 36');
      else if (val === '3_5') conds.push('followup_months >= 36 AND followup_months < 60');
      else if (val === 'ge5') conds.push('followup_months >= 60');
      else conds.push('followup_months IS NULL');
      break;
    case 'path':
      if (/^[a-z0-9_]+$/i.test(val)) {
        conds.push(`json_extract(pathology_json, '$.${val}.e') = 1 AND json_extract(pathology_json, '$.${val}.h') = 1`);
      }
      break;
    case 'exposure':
      if (val === 'parp') {
        conds.push("(json_extract(exposure_json, '$.parp') = 1 OR json_extract(exposure_json, '$.trial') = 1)");
      } else if (/^[a-z0-9_]+$/i.test(val)) {
        conds.push(`json_extract(exposure_json, '$.${val}') = 1`);
      }
      break;
    case 'molecular':
      if (/^[a-z0-9_]+$/i.test(val)) {
        conds.push(`json_extract(molecular_json, '$.${val}') = 1`);
      }
      break;
    case 'ready':
      if (/^[a-z0-9_]+$/i.test(val)) {
        conds.push(`COALESCE(json_extract(readiness_json, '$.${val}'), 0) = 0`);
      }
      break;
  }
}

export function applyMultiFilters(conds, params, f = {}) {
  if (!f || typeof f !== 'object') return;
  if (f.diagFrom) { conds.push('diag_date >= ?'); params.push(String(f.diagFrom)); }
  if (f.diagTo) { conds.push('diag_date <= ?'); params.push(String(f.diagTo)); }
  if (f.ageMin != null && f.ageMin !== '') { conds.push('age_at_diag >= ?'); params.push(Number(f.ageMin)); }
  if (f.ageMax != null && f.ageMax !== '') { conds.push('age_at_diag <= ?'); params.push(Number(f.ageMax)); }
  if (f.risk && Array.isArray(f.risk) && f.risk.length) {
    conds.push('risk_group IN (' + f.risk.map(() => '?').join(',') + ')');
    params.push(...f.risk);
  }
  if (f.mStage && Array.isArray(f.mStage) && f.mStage.length) {
    conds.push('m_stage IN (' + f.mStage.map(() => '?').join(',') + ')');
    params.push(...f.mStage);
  }
  if (f.cT && Array.isArray(f.cT) && f.cT.length) {
    conds.push('c_t_stage IN (' + f.cT.map(() => '?').join(',') + ')');
    params.push(...f.cT);
  }
  if (f.isup && Array.isArray(f.isup) && f.isup.length) {
    conds.push('isup IN (' + f.isup.map(() => '?').join(',') + ')');
    params.push(...f.isup.map(Number));
  }
  if (f.disease && Array.isArray(f.disease) && f.disease.length) {
    conds.push('disease_code IN (' + f.disease.map(() => '?').join(',') + ')');
    params.push(...f.disease);
  }
  if (f.exposure && Array.isArray(f.exposure) && f.exposure.length) {
    for (const ex of f.exposure) {
      if (/^[a-z0-9_]+$/i.test(ex)) conds.push(`json_extract(exposure_json, '$.${ex}') = 1`);
    }
  }
  if (f.molecular && Array.isArray(f.molecular) && f.molecular.length) {
    for (const m of f.molecular) {
      if (/^[a-z0-9_]+$/i.test(m)) conds.push(`json_extract(molecular_json, '$.${m}') = 1`);
    }
  }
  if (f.minFollowupMonths != null && f.minFollowupMonths !== '') {
    conds.push('followup_months >= ?');
    params.push(Number(f.minFollowupMonths));
  }
  if (f.owner) { conds.push('owner = ?'); params.push(String(f.owner)); }
  if (f.followupStatus) { conds.push('followup_status = ?'); params.push(String(f.followupStatus)); }
}

const SORT_WHITELIST = {
  id: 'patient_id',
  diagDate: 'diag_date',
  latestPsa: 'latest_psa',
  psadt: 'psadt_months',
  nextDue: "CASE WHEN next_due_date='' THEN '9999-12-31' ELSE next_due_date END",
  completeness: 'completeness_pct',
  warning: "CASE warning_color WHEN 'red' THEN 1 WHEN 'yellow' THEN 2 WHEN 'pending' THEN 3 WHEN 'green' THEN 4 ELSE 5 END"
};

export function queryIndexedPatients(db, user, opts = {}) {
  const today = opts.today || ClinicalCore.localToday();
  const isRes = !!(user && user.role === 'researcher');
  const sc = scopeClause(user);
  const conds = [sc.sql];
  const params = [...sc.params];

  const q = String(opts.q || '').trim();
  if (q) {
    if (isRes) {
      conds.push('(patient_id LIKE ? OR clinical_stage LIKE ? OR pathologic_stage LIKE ? OR current_regimen LIKE ? OR gleason LIKE ?)');
      const lk = '%' + q + '%';
      params.push(lk, lk, lk, lk, lk);
    } else {
      conds.push('(patient_id LIKE ? OR name LIKE ? OR admission_no LIKE ? OR clinical_stage LIKE ? OR pathologic_stage LIKE ? OR current_regimen LIKE ? OR gleason LIKE ?)');
      const lk = '%' + q + '%';
      params.push(lk, lk, lk, lk, lk, lk, lk);
    }
  }
  if (opts.filter) addFilterClause(conds, params, opts.filter, today);
  if (opts.filters) applyMultiFilters(conds, params, opts.filters);

  const whereSql = ' WHERE ' + conds.join(' AND ');
  const total = db.prepare('SELECT COUNT(*) AS n FROM patient_derived_index' + whereSql).get(...params).n;
  const limit = Math.min(Math.max(Number(opts.limit) || 20, 1), 200);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(Number(opts.page) || 1, 1), totalPages);
  const offset = (page - 1) * limit;

  const sortCol = SORT_WHITELIST[opts.sort] || 'patient_id';
  const dir = String(opts.dir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const rows = db.prepare(
    `SELECT * FROM patient_derived_index${whereSql} ORDER BY ${sortCol} ${dir}, patient_id ASC LIMIT ? OFFSET ?`
  ).all(...params, limit, offset);

  const items = rows.map(r => {
    let spark = [];
    try { spark = JSON.parse(r.psa_sparkline_json || '[]'); } catch {}
    const overdue = !!(r.followup_status === '在访' && r.next_due_date && r.next_due_date < today);
    return {
      id: r.patient_id,
      name: isRes ? '***' : r.name,
      age: r.current_age,
      ageAtDiag: r.age_at_diag,
      date: r.diag_date,
      gleason: r.gleason,
      isup: r.isup,
      clinicalStage: r.clinical_stage,
      pathologicStage: r.pathologic_stage,
      stageSummary: r.stage_summary,
      treatment: r.treatment,
      currentRegimen: r.current_regimen,
      followupStatus: r.followup_status,
      diseaseCode: r.disease_code,
      diseaseLabel: r.disease_label,
      warningColor: r.warning_color,
      warningLabel: r.warning_label,
      riskGroup: r.risk_group,
      riskLabel: r.risk_label,
      mStageLabel: r.m_stage_label,
      tumorBurden: r.tumor_burden,
      latestPsa: r.latest_psa,
      latestPsaDate: r.latest_psa_date,
      latestPsaBelowLod: !!r.latest_psa_below_lod,
      latestPsaLod: r.latest_psa_lod,
      psaSparkline: spark,
      psadt: r.psadt_months,
      latestTesto: r.latest_testo,
      latestTestoEntered: r.latest_testo_entered,
      latestTestoUnit: r.latest_testo_unit,
      latestTestoDate: r.latest_testo_date,
      castrationStatus: r.castration_status,
      castrationLabel: r.castration_label,
      nextDueDate: r.next_due_date,
      nextDueItem: r.next_due_item,
      missingBaselineCount: r.missing_baseline_count,
      missingBaselineItem: r.missing_baseline_item,
      overdue,
      completenessPct: r.completeness_pct,
      coreReady: !!r.core_ready,
      followupMonths: r.followup_months,
      admissionNoMasked: isRes ? '' : r.admission_no_masked,
      owner: isRes ? '' : r.owner
    };
  });

  return { items, total, page, limit, totalPages, today };
}

/* ---- 服务端高速聚合总览（替代浏览器全量拉取计算，10,000 例 <15ms） ---- */
export function buildServerOverview(db, user, opts = {}) {
  const today = opts.today || ClinicalCore.localToday();
  const sc = scopeClause(user);
  const conds = [sc.sql];
  const params = [...sc.params];
  if (opts.filters) applyMultiFilters(conds, params, opts.filters);
  const whereSql = ' WHERE ' + conds.join(' AND ');

  const rows = db.prepare(`
    SELECT patient_id, age_at_diag, diag_psa, followup_months, followup_status,
           first_line_group, disease_code, gleason, warning_color, risk_group,
           m_stage, c_t_stage, isup, line_count,
           needs_castration, has_testo, castration_status, latest_testo_date,
           next_due_date, crpc_indeterminate, missing_core_profile, completeness_pct,
           bcr_flag, bcr_date, crpc_flag, crpc_date, met_event_flag, met_event_date,
           death_flag, death_date, lost_flag, lost_date, diag_date,
           core_ready, all_ready, readiness_json, exposure_json, pathology_json, molecular_json
    FROM patient_derived_index${whereSql}
  `).all(...params);

  const n = rows.length;
  const ages = [], psas = [], fus = [];
  const cnt = (map, k) => { map[k] = (map[k] || 0) + 1; };
  const mTreat = {}, mDis = {}, mG = {}, mWarn = {}, mRisk = {}, mM = {}, mCT = {}, mIsup = {}, mAge = {}, mLines = {};
  const wb = { due: 0, testo: 0, crpc: 0, m1: 0, missing: 0, core: 0, testoMissing: 0 };
  let surgeryN = 0, radioN = 0, hormoneN = 0, coreReadyN = 0, allReadyN = 0;

  const epTimes = { bcr: [], crpc: [], met: [], death: [], lost: [] };
  const epCounts = { bcr: 0, crpc: 0, met: 0, death: 0, lost: 0 };
  const fuBuckets = { lt1: 0, '1_3': 0, '3_5': 0, ge5: 0, unknown: 0 };
  const pathStats = {};
  const expStats = { surgery: 0, rt: 0, adt: 0, arpi: 0, chemo: 0, parp: 0 };
  const molStats = {};
  const readyStats = { baseline: 0, pathology: 0, treatment: 0, followup: 0, sample: 0, molecular: 0 };

  const todayMs = Date.parse(today + 'T00:00:00Z');
  const moDiff = (a, b) => {
    if (!a || !b) return null;
    const ta = Date.parse(a + 'T00:00:00Z'), tb = Date.parse(b + 'T00:00:00Z');
    if (isNaN(ta) || isNaN(tb) || tb < ta) return null;
    return (tb - ta) / (30.4375 * 86400000);
  };

  for (const r of rows) {
    if (r.age_at_diag != null) {
      ages.push(r.age_at_diag);
      const ak = r.age_at_diag < 60 ? 'lt60' : r.age_at_diag < 70 ? '60_69' : r.age_at_diag < 80 ? '70_79' : 'ge80';
      cnt(mAge, ak);
    } else {
      cnt(mAge, 'unknown');
    }
    if (r.diag_psa != null) psas.push(r.diag_psa);
    if (r.followup_months != null) {
      fus.push(r.followup_months);
      if (r.followup_months < 12) fuBuckets.lt1++;
      else if (r.followup_months < 36) fuBuckets['1_3']++;
      else if (r.followup_months < 60) fuBuckets['3_5']++;
      else fuBuckets.ge5++;
    } else {
      fuBuckets.unknown++;
    }

    cnt(mTreat, r.first_line_group || 'other');
    cnt(mDis, r.disease_code || 'pending');
    cnt(mG, CohortCore.GLEASONS.includes(r.gleason) ? r.gleason : 'unknown');
    cnt(mWarn, r.warning_color || 'pending');
    cnt(mRisk, r.risk_group || 'insufficient');
    cnt(mM, r.m_stage || 'unknown');
    cnt(mCT, r.c_t_stage || 'unknown');
    cnt(mIsup, r.isup != null ? String(r.isup) : 'unknown');
    cnt(mLines, r.line_count <= 0 ? '0' : r.line_count === 1 ? '1' : r.line_count === 2 ? '2' : '3');

    if (r.core_ready) coreReadyN++;
    if (r.all_ready) allReadyN++;

    if (r.followup_status === '在访') {
      if (r.next_due_date && r.next_due_date < today) wb.due++;
      if (r.needs_castration && r.has_testo && r.castration_status === 'noncastrate') wb.testo++;
      const testoStale = r.needs_castration && r.has_testo && r.latest_testo_date &&
        ((todayMs - Date.parse(r.latest_testo_date + 'T00:00:00Z')) / 86400000 > 120);
      if (r.crpc_indeterminate || testoStale) wb.crpc++;
      if (r.m_stage === 'm1_nos') wb.m1++;
      if (r.needs_castration && !r.has_testo) wb.testoMissing++;
      if (r.missing_core_profile) wb.missing++;
      if (r.completeness_pct < 80) wb.core++;
    }

    if (r.bcr_flag) { epCounts.bcr++; const m = moDiff(r.diag_date, r.bcr_date); if (m != null) epTimes.bcr.push(m); }
    if (r.crpc_flag) { epCounts.crpc++; const m = moDiff(r.diag_date, r.crpc_date); if (m != null) epTimes.crpc.push(m); }
    if (r.met_event_flag) { epCounts.met++; const m = moDiff(r.diag_date, r.met_event_date); if (m != null) epTimes.met.push(m); }
    if (r.death_flag) { epCounts.death++; const m = moDiff(r.diag_date, r.death_date); if (m != null) epTimes.death.push(m); }
    if (r.lost_flag) { epCounts.lost++; const m = moDiff(r.diag_date, r.lost_date); if (m != null) epTimes.lost.push(m); }

    try {
      const exp = JSON.parse(r.exposure_json || '{}');
      if (exp.surgery) { surgeryN++; expStats.surgery++; }
      if (exp.rt) { radioN++; expStats.rt++; }
      if (exp.adt || exp.arpi) hormoneN++;
      if (exp.adt) expStats.adt++;
      if (exp.arpi) expStats.arpi++;
      if (exp.chemo) expStats.chemo++;
      if (exp.parp || exp.trial) expStats.parp++;
    } catch {}
    try {
      const pa = JSON.parse(r.pathology_json || '{}');
      for (const k of Object.keys(pa)) {
        if (!pathStats[k]) pathStats[k] = { n: 0, eligible: 0 };
        if (pa[k].e) { pathStats[k].eligible++; if (pa[k].h) pathStats[k].n++; }
      }
    } catch {}
    try {
      const mo = JSON.parse(r.molecular_json || '{}');
      for (const k of Object.keys(mo)) if (mo[k]) molStats[k] = (molStats[k] || 0) + 1;
    } catch {}
    try {
      const rd = JSON.parse(r.readiness_json || '{}');
      for (const k of Object.keys(readyStats)) if (rd[k]) readyStats[k]++;
    } catch {}
  }

  const fillPie = (defs, map) => defs.map(d => Object.assign({}, d, { n: map[d.key] || 0 }));
  const gleasonDefs = CohortCore.GLEASONS.map((g, i) => ({
    key: g, label: g,
    color: [CohortCore.COLOR.blue, CohortCore.COLOR.green, CohortCore.COLOR.amber, CohortCore.COLOR.purple,
      CohortCore.COLOR.orange, CohortCore.COLOR.teal, CohortCore.COLOR.gray, CohortCore.COLOR.brown, CohortCore.COLOR.red][i]
  })).concat([{ key: 'unknown', label: '未录', color: CohortCore.COLOR.lightGray }]);

  const pathLabels = [
    ['isup4', 'ISUP ≥4'], ['pt34', 'pT3–4'], ['pn1', 'pN1'], ['margin', '切缘阳性/近'],
    ['ece', 'ECE 阳性'], ['svi', 'SVI 阳性'], ['cores50', '穿刺阳性 ≥50%'],
    ['idcp', 'IDC-P'], ['cribriform', '筛状结构'], ['nepc', 'NEPC']
  ];
  const molLabels = [
    ['tissue', '组织样本'], ['blood', '血液/ctDNA'], ['tumorCell', '肿瘤细胞含量'], ['biobank', '生物样本库编号'],
    ['paired', '样本-分子配对'], ['ihc', 'IHC 检测'], ['genomic', 'NGS/基因检测'], ['hrr', 'HRR 致病/可能致病'],
    ['msi', 'MSI-H'], ['pten', 'PTEN 缺失'], ['erg', 'ERG 阳性'], ['ar', 'AR 阳性'],
    ['psma', 'PSMA 阳性'], ['ne', 'NE 标志物阳性']
  ];
  const readyDefs = [
    { key: 'baseline', label: '基线', hint: '年龄、诊断日期、诊断 PSA、种族/民族、结构化家族史' },
    { key: 'pathology', label: '病理', hint: 'primary 活检 Gleason/ISUP/针数 + cTNM；RP/TURP 另需 pTNM/切缘/ECE/SVI/LN' },
    { key: 'treatment', label: '治疗', hint: '至少一条结构化治疗线含情境/方案/开始日期' },
    { key: 'followup', label: '随访/结局', hint: '诊断日期 + 末次接触/随访状态' },
    { key: 'sample', label: '样本', hint: '至少一条样本含类型/采样日期/采样时点' },
    { key: 'molecular', label: '分子', hint: '至少一条 IHC 或 NGS/基因检测结果' }
  ];

  return {
    n,
    cutoff: today,
    workbench: wb,
    kpis: {
      total: n,
      surgeryN, radioN, hormoneN,
      redN: mWarn.red || 0,
      yellowN: mWarn.yellow || 0,
      coreReady: coreReadyN,
      readyAll: allReadyN,
      medianAge: CohortCore.median(ages),
      ageIqr: CohortCore.iqr(ages),
      medianPsa: CohortCore.median(psas),
      psaIqr: CohortCore.iqr(psas),
      medianFollowup: CohortCore.median(fus),
      followupIqr: CohortCore.iqr(fus),
      bcr: epCounts.bcr,
      crpc: epCounts.crpc,
      met: epCounts.met
    },
    pies: {
      treatment: fillPie(CohortCore.PIE.treatment, mTreat),
      disease: fillPie(CohortCore.PIE.disease, mDis),
      gleason: fillPie(gleasonDefs, mG),
      warning: fillPie(CohortCore.PIE.warning, mWarn),
      risk: fillPie(CohortCore.PIE.risk, mRisk),
      mstage: fillPie(CohortCore.PIE.mstage, mM),
      cstage: fillPie(CohortCore.PIE.cstage, mCT),
      isup: fillPie(CohortCore.PIE.isup, mIsup),
      age: fillPie(CohortCore.PIE.age, mAge),
      lines: fillPie(CohortCore.PIE.lines, mLines)
    },
    research: {
      endpoints: [
        { key: 'bcr', label: 'BCR', n: epCounts.bcr, dated: epTimes.bcr.length, medianMonths: CohortCore.median(epTimes.bcr) },
        { key: 'crpc', label: 'CRPC', n: epCounts.crpc, dated: epTimes.crpc.length, medianMonths: CohortCore.median(epTimes.crpc) },
        { key: 'met', label: '转移事件', n: epCounts.met, dated: epTimes.met.length, medianMonths: CohortCore.median(epTimes.met) },
        { key: 'death', label: '死亡', n: epCounts.death, dated: epTimes.death.length, medianMonths: CohortCore.median(epTimes.death) },
        { key: 'lost', label: '失访', n: epCounts.lost, dated: epTimes.lost.length, medianMonths: CohortCore.median(epTimes.lost) }
      ],
      followup: [
        { key: 'lt1', label: '<1年', color: CohortCore.COLOR.gray, n: fuBuckets.lt1 },
        { key: '1_3', label: '1–3年', color: CohortCore.COLOR.blue, n: fuBuckets['1_3'] },
        { key: '3_5', label: '3–5年', color: CohortCore.COLOR.teal, n: fuBuckets['3_5'] },
        { key: 'ge5', label: '≥5年', color: CohortCore.COLOR.purple, n: fuBuckets.ge5 },
        { key: 'unknown', label: '随访未知', color: CohortCore.COLOR.lightGray, n: fuBuckets.unknown }
      ],
      pathology: pathLabels.map(([k, label]) => ({
        key: k, label,
        n: (pathStats[k] && pathStats[k].n) || 0,
        eligible: (pathStats[k] && pathStats[k].eligible) || 0
      })),
      exposures: [
        { key: 'surgery', label: '根治性手术', n: expStats.surgery },
        { key: 'rt', label: '放疗', n: expStats.rt },
        { key: 'adt', label: 'ADT', n: expStats.adt },
        { key: 'arpi', label: 'ARPI', n: expStats.arpi },
        { key: 'chemo', label: '化疗', n: expStats.chemo },
        { key: 'parp', label: 'PARP/核素/试验', n: expStats.parp }
      ],
      molecular: molLabels.map(([k, label]) => ({ key: k, label, n: molStats[k] || 0 })),
      readiness: readyDefs.map(d => ({
        key: d.key, label: d.label, hint: d.hint,
        n: readyStats[d.key] || 0, total: n, missingCount: n - (readyStats[d.key] || 0)
      }))
    }
  };
}
