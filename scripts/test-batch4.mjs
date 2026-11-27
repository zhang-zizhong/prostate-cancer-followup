import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';

const PORT = 3454;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-batch4-'));

// 1. LATITUDE 高危判定单元测试
const sb = { module: { exports: {} }, console };
sb.globalThis = sb;
vm.runInNewContext(fs.readFileSync('public/clinical-core.js', 'utf-8'), sb);
const CC = sb.module.exports;

const latHigh = CC.latitudeHighRisk({ gleason: '4+4=8', metCount: 4, visceralMet: false });
assert.equal(latHigh.highRisk, true, 'Gleason≥8 + ≥3 处转移应判 LATITUDE 高危');
const latLow = CC.latitudeHighRisk({ gleason: '3+4=7', metCount: 2, visceralMet: false });
assert.equal(latLow.highRisk, false);

// 2. 启动服务端验证分页、聚合、CSV 批量导入与 RBAC
const proc = spawn('node', ['server.js'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DATA_DIR: path.join(tmpDir, 'data'),
    UPLOAD_DIR: path.join(tmpDir, 'uploads'),
    JWT_SECRET: 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0',
    INIT_ADMIN_USER: 'rootdoc4',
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
  const adminTok = (await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'rootdoc4', password: 'Hospital@2026!' })
  })).json.token;

  // 2a. CSV 批量导入（含重复行与非法行）
  const csvPayload = [
    'name,birth,date,psa,stage,gleason,treatment,admission_no',
    '李一,1955-01-10,2026-01-01,15.2,cT3aN0M0,4+4=8,ADT+ARPI,ZY001',
    '张二,1958-05-20,2026-02-01,8.4,cT2cN0M0,3+4=7,根治性手术,ZY002',
    '李一,1955-01-10,2026-01-01,15.2,cT3aN0M0,4+4=8,ADT+ARPI,ZY001', // 重复应跳过
    '赵三,1960-08-08,2026-03-01,25.0,cT4N1M1b,5+4=9,ADT+ARPI,ZY003',
    '缺项患者,,,,cT2aN0M0,,,' // 非法行应报错跳过
  ].join('\n');

  const imp = await api('/api/patients/import-csv', {
    method: 'POST',
    body: JSON.stringify({ csv: csvPayload })
  }, adminTok);
  assert.equal(imp.status, 200);
  assert.equal(imp.json.imported, 3);
  assert.equal(imp.json.skipped, 1);
  assert.equal(imp.json.errors.length, 1);

  // 2b. 服务端分页与关键词检索 + 聚合总览
  const page1 = await api('/api/patients?page=1&limit=2', {}, adminTok);
  assert.equal(page1.status, 200);
  assert.equal(page1.json.total, 3);
  assert.equal(page1.json.items.length, 2);

  const search = await api('/api/patients?page=1&limit=10&q=cT4N1M1b', {}, adminTok);
  assert.equal(search.status, 200);
  assert.equal(search.json.total, 1);
  assert.equal(search.json.items[0].name, '赵三');

  const ov = await api('/api/overview', {}, adminTok);
  assert.equal(ov.status, 200);
  assert.equal(ov.json.total, 3);

  // 2c. 细粒度 RBAC：随访录入员 coordinator（只录不删） & 科研统计员 researcher（全科脱敏只读）
  assert.equal((await api('/api/users', {
    method: 'POST',
    body: JSON.stringify({ username: 'coord1', display: '随访员', role: 'coordinator', password: 'CoordPass#2026' })
  }, adminTok)).status, 200);
  assert.equal((await api('/api/users', {
    method: 'POST',
    body: JSON.stringify({ username: 'res1', display: '统计员', role: 'researcher', password: 'ResPass#2026' })
  }, adminTok)).status, 200);

  const coordTok = (await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'coord1', password: 'CoordPass#2026' })
  })).json.token;
  const resTok = (await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'res1', password: 'ResPass#2026' })
  })).json.token;

  // coordinator 可新建但禁止删除
  const cCreate = await api('/api/patients', {
    method: 'POST',
    body: JSON.stringify({ name: '随访员建档', birth: '1959-01-01', date: '2026-04-01', psa: 9.1, stage: 'cT2bN0M0' })
  }, coordTok);
  assert.equal(cCreate.status, 200);
  const cDel = await api(`/api/patients/${cCreate.json.id}?soft=1`, { method: 'DELETE' }, coordTok);
  assert.equal(cDel.status, 403, '随访录入员必须被禁止删除患者');

  // researcher 可读全科且姓名/出生日期自动脱敏，禁止写库
  const rList = await api('/api/patients', {}, resTok);
  assert.equal(rList.status, 200);
  assert.equal(rList.json.length, 4);
  assert.ok(rList.json.every(x => x.name === '***' && x.birth === null), '科研统计员读取数据必须自动脱敏');
  const rCreate = await api('/api/patients', {
    method: 'POST',
    body: JSON.stringify({ name: '非法建档', birth: '1959-01-01', date: '2026-04-01', psa: 9.1 })
  }, resTok);
  assert.equal(rCreate.status, 403, '科研统计员必须被禁止写库');

  // M1: researcher 必须能只读脱敏读取单个患者详情与工作台，且批量改派归属正常工作
  const pid0 = rList.json[0].id;
  const rDetail = await api(`/api/patients/${pid0}`, {}, resTok);
  assert.equal(rDetail.status, 200, '科研统计员应可读患者详情');
  assert.equal(rDetail.json.name, '***');
  assert.equal(rDetail.json.birth, null);
  const rWs = await api(`/api/patients/${pid0}/workspace`, {}, resTok);
  assert.equal(rWs.status, 200, '科研统计员应可读脱敏工作台');

  const batchRe = await api('/api/patients/batch-owner', {
    method: 'PUT',
    body: JSON.stringify({ ids: [rList.json[0].id, rList.json[1].id], owner: 'coord1' })
  }, adminTok);
  assert.equal(batchRe.status, 200);
  assert.equal(batchRe.json.updated, 2);

  console.log('✅ Batch 4 性能分页/聚合、LATITUDE高危、CSV批量导入与细粒度RBAC测试全部通过！');
} finally {
  proc.kill('SIGTERM');
  await new Promise(r => { proc.once('exit', r); setTimeout(r, 1500); });
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
