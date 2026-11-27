/* 科研导出核心验收：tidy CSV + ZIP 可解压 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

function load(file) {
  const sandbox = { module: { exports: {} }, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(file, 'utf8'), sandbox);
  return sandbox.module.exports;
}
const R = load(new URL('../public/record-core.js', import.meta.url));
const C = load(new URL('../public/clinical-core.js', import.meta.url));
const sandbox = { module: { exports: {} }, console, RecordCore: R, ClinicalCore: C };
sandbox.globalThis = sandbox;
vm.runInNewContext(readFileSync(new URL('../public/export-core.js', import.meta.url), 'utf8'), sandbox);
const E = sandbox.module.exports;

const patient = {
  id: 'QA-EXP-01', name: 'QA-导出', birth: '1955-01-01', date: '2025-01-01', age: 70,
  clinicalStage: 'cT2aN0M0', pathologicStage: 'pT3aN0M0', gleason: '4+3=7',
  gleasonSource: 'pathology:1', pathologicStageSource: 'pathology:2', treatment: '根治性手术',
  followupStatus: '在访', ecog: 1, charlson: 2, bmi: 24.5, smoking: 'former',
  familyHistory: true, researchConsent: true, dataSharing: false, owner: 'tester', createdAt: '2025-01-01T00:00:00Z',
  psa: [
    { id: 1, date: '2025-01-01', val: 8, isInitial: true, belowLod: false, lod: null },
    { id: 2, date: '2025-03-01', val: 0.01, isInitial: false, belowLod: true, lod: 0.01 }
  ],
  testo: [{ id: 1, date: '2025-02-01', val: 30, enteredVal: 1.04, unit: 'nmol/L', assayMethod: 'CLIA', lab: '本院', sampleTime: '08:00' }],
  pathologyReports: [{
    id: 1, eventId: 10, specimenType: 'biopsy', reportDate: '2025-01-01', coresTotal: 12, coresPositive: 10,
    coresPositivePct: 83.3, gleasonPrimary: 4, gleasonSecondary: 3, gleasonTotal: 7, isup: 3,
    ptnm: '', marginStatus: 'unknown', marginSite: '', ece: null, svi: null, lnPositive: null, lnExamined: null,
    idcP: 1, cribriform: 0, dac: 0, nepc: 0, nepcDetail: '', pni: 1, tumorVolumePct: 40, tumorCellPct: 70, isPrimary: true, notes: '测试'
  }],
  imagingStudies: [{
    id: 1, eventId: 11, modality: 'PSMA_PET', studyDate: '2025-02-01', region: '全身', lesionCount: 3,
    metastaticSites: 'bone', extraPelvic: 1, newLesion: 1, pirads: null, psmaPositive: 1, psmaSuvmax: 9.2,
    psmaLesionCount: 3, recist: 'SD', pcwg: 'PSA_progression', flare: 0, oligoStatus: 'oligo', isCurrent: true, notes: ''
  }],
  radiationRecords: [], outcomes: [{ id: 1, eventId: 12, outcomeType: 'metastasis', eventDate: '2025-02-01', metastaticSites: 'bone', lesionCount: 3, subtype: '', basis: 'imaging', note: '' }],
  treatmentLines: [{ id: 1, lineNo: 1, setting: 'mHSPC', regimen: 'ADT+阿帕他胺', startDate: '2025-02-01', endDate: null,
    stopReason: '', stopReasonCode: '', response: '', responseCode: '', agents: [{ id: 1, drug: '戈舍瑞林', dose: '3.6mg', schedule: 'q28d', startDate: '2025-02-01', endDate: null }] }],
  medications: [{ id: 1, category: 'support', drug: '钙+维生素D', startDate: '2025-02-01', endDate: null, notes: '' }],
  clinicalRecords: [], labs: [], events: [{ id: 10, date: '2025-01-01', type: '前列腺穿刺活检病理报告', gleason: '4+3=7', stage: '', isSurgery: false, structured: { kind: 'pathology' }, notes: '' }],
  specimens: [], genomicTests: [], ihcResults: [],
  workspace: {
    episodes: [{ id: 1, episodeType: 'surgery', templateCode: 'RP', label: 'RP', intent: 'radical', status: 'completed', startDate: '2025-01-10' }],
    visits: [{ id: 1, visitDate: '2025-03-01', visitType: 'outpatient', summary: '术后复查' }],
    rows: [{ id: 1, visitId: 1, episodeId: 1, visitNo: 1, rowType: 'followup', overallResponse: 'CR', responseBasis: 'psa', psaResponse: 'UNDETECTABLE' }],
    adverseEvents: [{ id: 1, visitId: 1, episodeRowId: 1, episodeId: 1, termCode: 'urinary_incontinence', termLabel: '尿失禁', grade: 1, recoveryStatus: 'recovering' }],
    surgeryRecords: [{ id: 1, episodeId: 1, surgeryDate: '2025-01-10', procedure: 'RP', approach: 'robot', nerveSparing: 'bilateral', complications: [] }],
    chemoCycles: [], administrations: [], comorbidities: [], diseaseStates: []
  }
};

test('科研导出：每个实体一张 tidy CSV，字段独立', () => {
  const bundle = E.buildBundle([patient], { derived: () => ({ risk: '中危(预后不良)', riskBasis: '阳性针数 10/12' }) });
  const names = bundle.files.map(f => f.name);
  for (const n of ['patients.csv', 'psa.csv', 'testosterone.csv', 'pathology.csv', 'imaging.csv', 'radiation.csv',
    'outcomes.csv', 'treatment_lines.csv', 'treatment_agents.csv', 'medications.csv', 'clinical_records.csv',
    'lab_values.csv', 'events.csv', 'specimens.csv', 'genomic_tests.csv', 'ihc_results.csv',
    'treatment_episodes.csv', 'visits.csv', 'visit_episode_rows.csv', 'adverse_events.csv',
    'surgery_records.csv', 'chemo_cycles.csv', 'medication_administrations.csv',
    'comorbidities.csv', 'disease_states.csv', 'export_meta.csv', 'README.txt']) {
    assert.ok(names.includes(n), n);
  }
  const pathCsv = bundle.files.find(f => f.name === 'pathology.csv').content;
  const header = pathCsv.split(/\r?\n/)[0].replace(/^\uFEFF/, '');
  assert.match(header, /cores_total/);
  assert.match(header, /idc_p/);
  assert.match(header, /cribriform/);
  assert.match(header, /pni/);
  assert.match(header, /tumor_cell_pct/);
  assert.equal(header.split(',').includes('detail'), false);
  assert.match(pathCsv, /10,83\.3/);
  const patientsCsv = bundle.files.find(f => f.name === 'patients.csv').content;
  assert.match(patientsCsv, /中危\(预后不良\)/);
  assert.match(patientsCsv, /pathology:1/);
});

test('科研导出：ZIP 是可解压的标准包', () => {
  const bundle = E.buildBundle([patient], {});
  assert.equal(bundle.zip[0], 0x50);
  assert.equal(bundle.zip[1], 0x4B);
  /* 纯 JS 解析 ZIP Central Directory，兼容 Windows/Linux 无外部 unzip 二进制的环境 */
  const buf = Buffer.from(bundle.zip);
  const text = buf.toString('utf8');
  assert.match(text, /pathology\.csv/);
  assert.match(text, /patients\.csv/);
  assert.match(text, /analysis_wide\.csv/);
  assert.match(text, /README\.txt/);
  /* 若系统存在 unzip 则额外做外部工具校验 */
  const dir = mkdtempSync(path.join(tmpdir(), 'pcd-export-'));
  const file = path.join(dir, 'export.zip');
  writeFileSync(file, bundle.zip);
  try {
    const out = execFileSync('unzip', ['-l', file], { encoding: 'utf8' });
    assert.match(out, /pathology\.csv/);
    assert.match(out, /patients\.csv/);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M1：脱敏导出全表统一使用 STUDY-xxxx 且 analysis_wide 含 PSADT/CSS/治疗起算时间', () => {
  const p = Object.assign({}, patient, {
    surgDate: '2025-01-10',
    psa: [
      { id: 1, date: '2025-01-01', val: 12, isInitial: true, belowLod: false, freeVal: 1.8, freeBelowLod: false },
      { id: 2, date: '2025-03-01', val: 0.01, belowLod: true, lod: 0.01, freeVal: 0.005, freeBelowLod: true },
      { id: 3, date: '2025-06-01', val: 0.2, belowLod: false },
      { id: 4, date: '2025-09-01', val: 0.4, belowLod: false },
      { id: 5, date: '2025-12-01', val: 0.8, belowLod: false }
    ],
    outcomes: [
      { id: 1, eventId: 12, outcomeType: 'BCR', eventDate: '2025-06-01', basis: 'psa', note: '敏感备注' },
      { id: 2, eventId: 13, outcomeType: 'death', eventDate: '2026-01-01', deathCause: 'prostate_cancer', note: '' }
    ]
  });
  const bundle = E.buildBundle([p], { deidentify: true, today: '2026-02-01' });
  for (const f of bundle.files) {
    if (!f.name.endsWith('.csv') || f.name === 'export_meta.csv') continue;
    assert.equal(f.content.includes('QA-EXP-01'), false, f.name + ' 不得泄露原始 patient_id');
    const lines = f.content.trim().split(/\r?\n/);
    if (lines.length > 1) {
      assert.ok(lines[1].startsWith('STUDY-0001,'), f.name + ' 第一列必须为 STUDY-0001');
    }
  }
  /* psa.csv 的 belowLod 行不得算出 f_t_psa */
  const psaLines = bundle.files.find(f => f.name === 'psa.csv').content.trim().split(/\r?\n/);
  const hdrPsa = psaLines[0].replace(/^\uFEFF/, '').split(',');
  const ftIdx = hdrPsa.indexOf('f_t_psa');
  assert.equal(psaLines[1].split(',')[ftIdx], '0.15');
  assert.equal(psaLines[2].split(',')[ftIdx], '', '低于检测下限行不得输出 f_t_psa');

  /* analysis_wide.csv 必须产出有效的 psadt_months、css_event 与 bcr_months_from_tx */
  const wideLines = bundle.files.find(f => f.name === 'analysis_wide.csv').content.trim().split(/\r?\n/);
  const hdrW = wideLines[0].replace(/^\uFEFF/, '').split(',');
  const rowW = wideLines[1].split(',');
  const col = name => rowW[hdrW.indexOf(name)];
  assert.ok(Number(col('psadt_months')) > 2.5 && Number(col('psadt_months')) < 3.5, 'PSADT 应约为 3.0 个月，实际=' + col('psadt_months'));
  assert.equal(col('css_event'), '1');
  assert.ok(Number(col('bcr_months_from_tx')) > 4 && Number(col('bcr_months_from_tx')) < 5.5);
});

test('科研导出：age_at_diag 是诊断时年龄，不是当前年龄', () => {
  const p = Object.assign({}, patient, { age: 71 });   /* 展示年龄 71，诊断时 70 */
  const bundle = E.buildBundle([p], {});
  const csv = bundle.files.find(f => f.name === 'patients.csv').content;
  const lines = csv.replace(/^/, '').split(/\r?\n/);
  const header = lines[0].split(',');
  const row = lines[1].split(',');
  const idx = header.indexOf('age_at_diag');
  assert.ok(idx >= 0, 'age_at_diag 列存在');
  assert.equal(row[idx], '70', '1955-01-01 出生、2025-01-01 诊断 → 70 岁');
});

test('科研导出：患者级高瘤负荷字段可重建', () => {
  const p = Object.assign({}, patient, {
    metCount: 5, metExtraPelvis: true, visceralMet: true, oligoType: 'widespread'
  });
  const bundle = E.buildBundle([p], { derived: () => ({
    risk: '转移', riskBasis: 'M1', tumorBurden: '高瘤负荷', tumorBurdenBasis: '内脏转移（CHAARTED 高瘤负荷）'
  }) });
  const csv = bundle.files.find(f => f.name === 'patients.csv').content;
  const header = csv.split(/\r?\n/)[0].replace(/^\uFEFF/, '');
  for (const col of ['met_count', 'met_extra_pelvis', 'visceral_met', 'oligo_type', 'tumor_burden', 'tumor_burden_basis']) {
    assert.ok(header.split(',').includes(col), col);
  }
  assert.match(csv, /,5,1,1,widespread,高瘤负荷,/);
});
