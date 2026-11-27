/*!
 * M2 万例规模与高并发压测验收脚本 (10,000 例患者 + 30 并发混合读写 + Worker ZIP 导出)
 * 运行：node scripts/bench-10k.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';

const TOTAL = Number(process.env.BENCH_N || 10000);
const PORT = 3466;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-bench10k-'));
const dataDir = path.join(tmpDir, 'data');
const dbFile = path.join(dataDir, 'clinical.db');

function startServer() {
  return spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      UPLOAD_DIR: path.join(tmpDir, 'uploads'),
      JWT_SECRET: 'bench10k-secret-key-0123456789abcdef0123456789',
      INIT_ADMIN_USER: 'benchadmin',
      INIT_ADMIN_PASS: 'BenchAdmin@2026!',
      NODE_ENV: 'production'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

async function waitReady(proc) {
  let errOut = '';
  proc.stderr.on('data', d => { errOut += d.toString(); });
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${BASE}/api/auth/me`);
      if (r.status === 401) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server did not start: ' + errOut);
}

async function stopServer(proc) {
  proc.kill('SIGTERM');
  await new Promise(r => { proc.once('exit', r); setTimeout(r, 2000); });
}

async function api(p, opts = {}, tok = '') {
  const headers = { ...(opts.headers || {}) };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const t0 = performance.now();
  const r = await fetch(BASE + p, { ...opts, headers });
  const buf = Buffer.from(await r.arrayBuffer());
  const ms = performance.now() - t0;
  let json = null;
  if ((r.headers.get('content-type') || '').includes('application/json')) {
    try { json = JSON.parse(buf.toString('utf8')); } catch {}
  }
  return { status: r.status, json, buf, ms, headers: r.headers };
}

function seed10k(dbPath) {
  const t0 = performance.now();
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = OFF');
  const insP = db.prepare(`INSERT INTO patients
    (id,name,age,birth_date,diag_date,gleason,stage,clinical_stage,treatment,followup_status,admission_no,created_at,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insPsa = db.prepare(`INSERT INTO psa_records(patient_id,rec_date,value,is_initial,created_by) VALUES(?,?,?,?,?)`);
  const insTesto = db.prepare(`INSERT INTO testosterone_records(patient_id,rec_date,value,unit,entered_value,created_by) VALUES(?,?,?,?,?,?)`);
  const insPath = db.prepare(`INSERT INTO pathology_reports(patient_id,specimen_type,report_date,cores_total,cores_positive,cores_positive_pct,gleason_primary,gleason_secondary,gleason_total,isup,is_primary,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,1,?)`);
  const insLine = db.prepare(`INSERT INTO treatment_lines(patient_id,line_no,setting,regimen,start_date,created_by) VALUES(?,1,?,?,?,?)`);

  const stages = ['cT1cN0M0', 'cT2aN0M0', 'cT2cN0M0', 'cT3aN0M0', 'cT3bN1M0', 'cT4N1M1b', 'cT3bN0M1c'];
  const gleasons = [[3, 3, 1], [3, 4, 2], [4, 3, 3], [4, 4, 4], [4, 5, 5]];
  const regimens = [
    ['局限治疗', '根治性前列腺切除术(RP)'],
    ['局限治疗', '外照射放疗(EBRT)'],
    ['mHSPC', 'ADT+阿比特龙'],
    ['mHSPC', 'ADT+阿帕他胺'],
    ['nmCRPC', 'ADT+达罗他胺'],
    ['主动监测', '主动监测']
  ];
  const owners = ['benchadmin', 'doc_a', 'doc_b', 'doc_c'];

  db.transaction(() => {
    for (let i = 1; i <= TOTAL; i++) {
      const id = 'PC-' + String(i).padStart(5, '0');
      const g = gleasons[i % gleasons.length];
      const st = stages[i % stages.length];
      const reg = regimens[i % regimens.length];
      const owner = owners[i % owners.length];
      const birthYr = 1940 + (i % 35);
      const diagYr = 2019 + (i % 7);
      const diagDate = `${diagYr}-${String((i % 12) + 1).padStart(2, '0')}-15`;
      const gStr = `${g[0]}+${g[1]}=${g[0] + g[1]}`;
      const fs = i % 25 === 0 ? '死亡' : (i % 30 === 0 ? '失访' : '在访');
      insP.run(id, '压测患者' + i, diagYr - birthYr, `${birthYr}-06-10`, diagDate, gStr, st, st, reg[1], fs, 'ZY' + String(100000 + i), '2026-01-01T00:00:00Z', owner);
      insPath.run(id, 'biopsy', diagDate, 12, 2 + (i % 10), Math.round(((2 + (i % 10)) / 12) * 1000) / 10, g[0], g[1], g[0] + g[1], g[2], owner);
      insLine.run(id, reg[0], reg[1], diagDate, owner);
      const p0 = Number((5 + (i % 40) * 0.7).toFixed(2));
      insPsa.run(id, diagDate, p0, 1, owner);
      insPsa.run(id, `${Math.min(2026, diagYr + 1)}-03-15`, Number((p0 * 0.12).toFixed(2)), 0, owner);
      insPsa.run(id, `${Math.min(2026, diagYr + 1)}-09-15`, Number((p0 * 0.08).toFixed(2)), 0, owner);
      if (i % 2 === 0) insTesto.run(id, '2026-10-01', (i % 10 === 0) ? 68 : 18, 'ng/dl', (i % 10 === 0) ? 68 : 18, owner);
    }
    db.prepare("DELETE FROM meta WHERE key='derived_index_ver'").run();
  })();
  db.close();
  return Math.round(performance.now() - t0);
}

let proc = null;
try {
  // 1. 首次启动初始化建表，然后停服注入 10,000 例
  proc = startServer();
  await waitReady(proc);
  await stopServer(proc);
  proc = null;

  const seedMs = seed10k(dbFile);
  console.log(`📦 已注入 ${TOTAL} 例模拟患者（含病理/治疗线/PSA/睾酮），耗时 ${seedMs} ms`);

  // 2. 重启服务，自动构建 10,000 例物化派生索引
  const boot0 = performance.now();
  proc = startServer();
  await waitReady(proc);
  const bootMs = Math.round(performance.now() - boot0);
  console.log(`⚡ 服务启动并完成 ${TOTAL} 例物化索引冷构建，总耗时 ${bootMs} ms`);

  const tok = (await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'benchadmin', password: 'BenchAdmin@2026!' })
  })).json.token;

  // 3. 测试总览首次（冷）与缓存（热）
  const ovCold = await api('/api/overview/full', {}, tok);
  assert.equal(ovCold.status, 200);
  assert.equal(ovCold.json.n, TOTAL);
  const ovHot = await api('/api/overview/full', {}, tok);
  assert.equal(ovHot.status, 200);
  console.log(`📊 /api/overview/full (${TOTAL} 例): 冷查询 ${ovCold.ms.toFixed(1)} ms | 缓存命中 ${ovHot.ms.toFixed(1)} ms`);

  // 4. 测试索引分页、住院号搜索、工作台筛选、排序
  const p1 = await api('/api/patients/paged?page=1&limit=20&sort=latestPsa&dir=desc', {}, tok);
  assert.equal(p1.status, 200);
  assert.equal(p1.json.total, TOTAL);
  assert.equal(p1.json.items.length, 20);
  assert.ok(Array.isArray(p1.json.items[0].psaSparkline) && p1.json.items[0].psaSparkline.length === 3);

  const admSearch = await api('/api/patients/paged?page=1&limit=20&q=ZY105432', {}, tok);
  assert.equal(admSearch.status, 200);
  assert.equal(admSearch.json.total, 1);
  assert.equal(admSearch.json.items[0].id, 'PC-05432');

  const dueFilter = await api('/api/patients/paged?page=1&limit=20&filter=wb-due', {}, tok);
  assert.equal(dueFilter.status, 200);
  assert.equal(dueFilter.json.total, ovCold.json.workbench.due, '工作台到期计数与分页筛选总数必须完全一致');
  console.log(`🔍 /api/patients/paged: 分页排序 ${p1.ms.toFixed(1)} ms | 住院号检索 ${admSearch.ms.toFixed(1)} ms | 工作台筛选 ${dueFilter.ms.toFixed(1)} ms`);

  // 5. 30 并发混合压测（24 并发读 + 6 并发写 + 1 后台 Worker 导出 500 例同时运行）
  const conc0 = performance.now();
  const tasks = [];
  for (let i = 0; i < 12; i++) {
    tasks.push(api(`/api/patients/paged?page=${i + 1}&limit=20&filter=ov:risk:high`, {}, tok));
  }
  for (let i = 0; i < 12; i++) {
    tasks.push(api('/api/overview/full', {}, tok));
  }
  for (let i = 1; i <= 6; i++) {
    /* 避开 i%25===0 (死亡) 与 i%30===0 (失访) 的终止随访患者 */
    const pid = 'PC-' + String(i * 100 + 1).padStart(5, '0');
    tasks.push(api(`/api/patients/${pid}/psa`, {
      method: 'POST',
      body: JSON.stringify({ date: '2026-11-20', val: 0.35 + i * 0.1 })
    }, tok));
  }
  // 同时触发 Worker 线程导出 500 例脱敏科研包
  const expIds = Array.from({ length: 500 }, (_, i) => 'PC-' + String(i + 1).padStart(5, '0'));
  tasks.push(api('/api/export/research-zip', {
    method: 'POST',
    body: JSON.stringify({ ids: expIds, deidentify: true })
  }, tok));

  const results = await Promise.all(tasks);
  const concMs = performance.now() - conc0;
  const failures = results.filter(r => r.status !== 200);
  assert.equal(failures.length, 0, '30+1 并发混合读写导出不应有失败请求: ' + JSON.stringify(failures.map(f => f.status)));
  const readTimes = results.slice(0, 24).map(r => r.ms).sort((a, b) => a - b);
  const p95Read = readTimes[Math.floor(readTimes.length * 0.95)];
  const expRes = results[results.length - 1];
  assert.equal(expRes.buf[0], 0x50);
  assert.equal(expRes.buf[1], 0x4B);

  // 验证导出已记入 audit_log
  const audit = await api('/api/audit?paged=1&limit=10', {}, tok);
  assert.ok(audit.json.items.some(x => x.action === 'EXPORT_RESEARCH_ZIP'), '科研 ZIP 导出必须写入审计日志');

  console.log(`🚀 31 并发混合压测（24 读 + 6 写 + 500 例 Worker ZIP 导出）总耗时 ${concMs.toFixed(0)} ms`);
  console.log(`   并发读 P95: ${p95Read.toFixed(1)} ms | 500 例 Worker 导出: ${expRes.ms.toFixed(0)} ms (${Math.round(expRes.buf.length / 1024)} KB)`);
  assert.ok(p95Read < 500, '并发读 P95 应远低于 500ms');
  console.log(`✅ M2 万例规模与高并发压测全部通过！`);
} finally {
  if (proc) await stopServer(proc);
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
