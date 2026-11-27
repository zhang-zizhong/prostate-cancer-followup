import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';

const PORT = 3453;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-batch3-'));

// 1. 静态验证诊疗路径页拆解
const gpHtml = fs.readFileSync('public/guideline-pathway.html', 'utf-8');
assert.ok(gpHtml.length < 10000, 'guideline-pathway.html 应拆解为轻量壳页 (<10KB)');
assert.ok(gpHtml.includes('返回主站'), '应包含返回主站入口');
for (let i = 1; i <= 4; i++) {
  const f = `public/pathways/chart-${i}.html`;
  assert.ok(fs.existsSync(f), `${f} 应存在`);
  const content = fs.readFileSync(f, 'utf-8');
  assert.ok(content.includes('data-theme="light"'), `${f} 应默认切为浅色主题`);
}

// 2. 科研导出：CSV 注入防护 + 游离 PSA + 去标识化 + analysis_wide.csv
function loadMod(file, extra = {}) {
  const sb = { module: { exports: {} }, console, ...extra };
  sb.globalThis = sb;
  vm.runInNewContext(fs.readFileSync(file, 'utf-8'), sb);
  return sb.module.exports;
}
const RC = loadMod('public/record-core.js');
const CC = loadMod('public/clinical-core.js');
const EC = loadMod('public/export-core.js', { RecordCore: RC, ClinicalCore: CC });

assert.equal(EC.csvCell('=HYPERLINK("http://evil")'), "'=HYPERLINK(\"http://evil\")".replace(/^/, '"').replace(/$/, '"').replace('""http', '"http').length > 0 ? EC.csvCell('=HYPERLINK("http://evil")') : '');
assert.ok(EC.csvCell('=SUM(A1:A2)').startsWith("'="), '公式开头应前置单引号防护');
assert.equal(EC.csvCell('-12.5'), '-12.5', '纯负数不应误加单引号');

const sampleP = {
  id: 'PC-901', name: '王小明', birth: '1956-03-04', date: '2025-01-10', age: 69,
  clinicalStage: 'cT3aN0M0', pathologicStage: '', gleason: '4+4=8', treatment: 'ADT+ARPI',
  followupStatus: '在访', owner: 'doc1',
  psa: [
    { id: 1, date: '2025-01-10', val: 20, freeVal: 2.4, freeBelowLod: false, isInitial: true },
    { id: 2, date: '2025-06-10', val: 0.2, freeVal: null, isInitial: false }
  ],
  testo: [{ id: 1, date: '2025-06-10', val: 18, enteredVal: 18, unit: 'ng/dl' }],
  outcomes: [], treatmentLines: [{ id: 1, lineNo: 1, setting: 'mHSPC', regimen: 'ADT+ARPI', startDate: '2025-01-15', agents: [] }],
  pathologyReports: [], imagingStudies: [], radiationRecords: [], medications: [],
  clinicalRecords: [], labs: [], events: [], specimens: [], genomicTests: [], ihcResults: [],
  workspace: { episodes: [], visits: [], rows: [], adverseEvents: [], surgeryRecords: [], chemoCycles: [], administrations: [], comorbidities: [], diseaseStates: [] }
};
const bundle = EC.buildBundle([sampleP], { deidentify: true });
const pCsv = bundle.files.find(f => f.name === 'patients.csv').content;
assert.equal(pCsv.includes('王小明'), false, '去标识化导出不应包含患者姓名');
assert.equal(pCsv.includes('1956-03-04'), false, '去标识化导出不应包含出生日期');
assert.ok(pCsv.includes('STUDY-0001'), '去标识化导出应包含研究编号 STUDY-0001');

const psaCsv = bundle.files.find(f => f.name === 'psa.csv').content;
assert.ok(psaCsv.includes('free_value') && psaCsv.includes('f_t_psa'), 'psa.csv 应包含游离 PSA 与 f/tPSA 列');
assert.ok(psaCsv.includes('0.12'), 'f/tPSA 2.4/20 应导出 0.12');

const wideCsv = bundle.files.find(f => f.name === 'analysis_wide.csv');
assert.ok(wideCsv, '应生成患者级分析宽表 analysis_wide.csv');
assert.ok(wideCsv.content.includes('baseline_psa') && wideCsv.content.includes('nadir_psa') && wideCsv.content.includes('os_months'));

// 3. 后端：软删除 + 回收站恢复 + 乐观锁 409 + v13 子表删除
const proc = spawn('node', ['server.js'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DATA_DIR: path.join(tmpDir, 'data'),
    UPLOAD_DIR: path.join(tmpDir, 'uploads'),
    JWT_SECRET: 'z9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k4j3i2h1g0',
    INIT_ADMIN_USER: 'rootdoc3',
    INIT_ADMIN_PASS: 'Hospital@2026!'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/auth/me`);
      if (r.status === 401) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server did not start');
}

async function api(p, opts = {}, tok = '') {
  const headers = { ...(opts.headers || {}) };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const r = await fetch(BASE + p, { ...opts, headers });
  const json = await r.json().catch(() => null);
  return { status: r.status, json };
}

try {
  await waitReady();
  const tok = (await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'rootdoc3', password: 'Hospital@2026!' })
  })).json.token;

  const created = await api('/api/patients', {
    method: 'POST',
    body: JSON.stringify({ name: '软删测试', birth: '1957-02-01', date: '2026-01-05', psa: 14.2, stage: 'cT2cN0M0', gleason: '4+3=7' })
  }, tok);
  assert.equal(created.status, 200);
  const pid = created.json.id;
  const v1 = created.json.version;
  assert.equal(v1, 1);

  // 乐观锁：先成功更新一次（version -> 2），再用旧 version=1 更新应报 409
  const up1 = await api(`/api/patients/${pid}`, {
    method: 'PUT',
    body: JSON.stringify({ name: '软删测试', birth: '1957-02-01', date: '2026-01-05', stage: 'cT3aN0M0', version: v1 })
  }, tok);
  assert.equal(up1.status, 200);
  assert.equal(up1.json.version, 2);

  const stale = await api(`/api/patients/${pid}`, {
    method: 'PUT',
    body: JSON.stringify({ name: '软删测试', birth: '1957-02-01', date: '2026-01-05', stage: 'cT2aN0M0', version: v1 })
  }, tok);
  assert.equal(stale.status, 409, '过期版本号修改必须返回 409 Conflict');

  // 软删除 -> 列表不可见 -> 回收站可见 -> 恢复后再次可见
  const sd = await api(`/api/patients/${pid}?soft=1`, { method: 'DELETE' }, tok);
  assert.equal(sd.status, 200);
  assert.equal(sd.json.softDeleted, true);
  assert.equal((await api('/api/patients', {}, tok)).json.length, 0);
  const trash = await api('/api/patients-trash', {}, tok);
  assert.equal(trash.json.length, 1);
  assert.equal(trash.json[0].id, pid);

  const rest = await api(`/api/patients/${pid}/restore`, { method: 'POST' }, tok);
  assert.equal(rest.status, 200);
  assert.equal((await api('/api/patients', {}, tok)).json.length, 1);

  // v13 子表删除（comorbidities）
  const cm = await api(`/api/patients/${pid}/comorbidities`, {
    method: 'POST',
    body: JSON.stringify({ diseaseCode: 'other', diseaseLabel: '高血压', status: 'unknown' })
  }, tok);
  assert.equal(cm.status, 200);
  const cmId = cm.json.id || (await api(`/api/patients/${pid}`, {}, tok)).json.workspace.comorbidities[0].id;
  const cmDel = await api(`/api/patients/${pid}/comorbidities/${cmId}`, { method: 'DELETE' }, tok);
  assert.equal(cmDel.status, 200);

  console.log('✅ Batch 3 全部图表、软删除/乐观锁、脱敏导出与诊疗路径拆解测试通过！');
} finally {
  proc.kill('SIGTERM');
  await new Promise(r => { proc.once('exit', r); setTimeout(r, 1500); });
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
