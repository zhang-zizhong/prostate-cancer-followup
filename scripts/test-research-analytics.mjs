/*!
 * M4 科研统计引擎验收测试：
 * - Kaplan-Meier 生存率、中位生存、删失处理、精确 Mantel-Cox Log-Rank p 值
 * - Waterfall / Swimmer / Sankey / Auto Table 1 端到端接口测试
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { kmCurve, logRankTest, chiSqPValue } from '../lib/research-analytics.mjs';
import {
  fitCoxPH, aalenJohansenCIF, fitLogisticRegression, computeRocStats,
  spearmanCorr, weightedKappa, jacobiEigen
} from '../lib/bioinfo-analytics.mjs';

test('M4：Kaplan-Meier 曲线、中位生存与 1/3/5 年生存率精确计算', () => {
  /* 4 例：t=6 事件, t=12 删失, t=18 事件, t=24 删失
     S(6) = 3/4 = 0.75; t=12 删失后 atRisk=2; S(18) = 0.75 * (1 - 1/2) = 0.375 -> 中位 = 18 */
  const recs = [
    { time: 6, event: 1 },
    { time: 12, event: 0 },
    { time: 18, event: 1 },
    { time: 24, event: 0 }
  ];
  const res = kmCurve(recs, [0, 6, 12, 18, 24]);
  assert.equal(res.n, 4);
  assert.equal(res.events, 2);
  assert.equal(res.median, 18);
  assert.equal(res.rates.m12, 75);
  assert.deepEqual(res.atRisk.map(x => x.n), [4, 4, 3, 2, 1]);
  const pt18 = res.points.find(p => p.t === 18);
  assert.ok(Math.abs(pt18.s - 0.375) < 1e-9);
});

test('M4：Mantel-Cox Log-Rank 检验与卡方分布 p 值精确验证', () => {
  /* 已知标准卡方分布值：df=1, chi2=3.8415 -> p ≈ 0.05 */
  const p05 = chiSqPValue(3.8414588, 1);
  assert.ok(Math.abs(p05 - 0.05) < 0.001, 'chi2(3.8415, df=1) 应≈0.05，实际=' + p05);

  /* 两组差异显著的生存数据 */
  const gA = [
    { time: 3, event: 1 }, { time: 5, event: 1 }, { time: 7, event: 1 },
    { time: 9, event: 1 }, { time: 11, event: 1 }, { time: 12, event: 0 }
  ];
  const gB = [
    { time: 24, event: 0 }, { time: 30, event: 1 }, { time: 36, event: 0 },
    { time: 42, event: 0 }, { time: 48, event: 0 }, { time: 54, event: 0 }
  ];
  const lr = logRankTest([{ label: 'A', records: gA }, { label: 'B', records: gB }]);
  assert.equal(lr.df, 1);
  assert.ok(lr.chi2 > 6, '两组明显分离时 chi2 应 >6，实际=' + lr.chi2);
  assert.ok(lr.p < 0.02, '两组明显分离时 p 应 <0.02，实际=' + lr.p);

  /* 三组完全相同的生存数据 -> chi2=0, p=1 */
  const lrSame = logRankTest([
    { label: '1', records: gA },
    { label: '2', records: gA },
    { label: '3', records: gA }
  ]);
  assert.equal(lrSame.df, 2);
  assert.ok(lrSame.chi2 < 1e-6);
  assert.ok(lrSame.p > 0.99);
});

test('M4：科研分析工作台 5 大接口端到端回归（KM / Waterfall / Swimmer / Sankey / Table1）', async () => {
  const PORT = 3468;
  const BASE = `http://127.0.0.1:${PORT}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-m4-'));
  const proc = spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DATA_DIR: path.join(tmpDir, 'data'),
      UPLOAD_DIR: path.join(tmpDir, 'uploads'),
      JWT_SECRET: 'm4-research-secret-0123456789abcdef0123456789',
      INIT_ADMIN_USER: 'm4admin',
      INIT_ADMIN_PASS: 'Research@2026!'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  async function api(p, opts = {}, tok = '') {
    const headers = { ...(opts.headers || {}) };
    if (tok) headers.Authorization = 'Bearer ' + tok;
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const r = await fetch(BASE + p, { ...opts, headers });
    return { status: r.status, json: await r.json().catch(() => null) };
  }

  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${BASE}/api/auth/me`)).status === 401) break; } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    const tok = (await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'm4admin', password: 'Research@2026!' })
    })).json.token;

    const csv = [
      'name,birth,date,psa,stage,gleason,treatment',
      '样本A,1952-01-01,2022-01-01,25,cT3aN0M0,4+4=8,ADT+阿比特龙',
      '样本B,1958-01-01,2022-06-01,8,cT2aN0M0,3+3=6,根治性手术',
      '样本C,1948-01-01,2021-01-01,60,cT4N1M1b,5+4=9,ADT+阿比特龙',
      '样本D,1960-01-01,2023-01-01,12,cT2cN0M0,3+4=7,外照射放疗'
    ].join('\n');
    const imp = await api('/api/patients/import-csv', { method: 'POST', body: JSON.stringify({ csv }) }, tok);
    assert.equal(imp.status, 200);
    assert.equal(imp.json.imported, 4);

    // 补充治疗线与复查 PSA 便于瀑布图与泳道图评估
    const list = (await api('/api/patients/paged?page=1&limit=10', {}, tok)).json.items;
    for (const p of list) {
      const tlRes = await api(`/api/patients/${p.id}/treatment-lines`, {
        method: 'POST',
        body: JSON.stringify({ lineNo: 1, setting: 'mHSPC', regimen: p.treatment || 'ADT+阿比特龙', startDate: p.date })
      }, tok);
      assert.equal(tlRes.status, 200, '补充治疗线应成功: ' + JSON.stringify(tlRes.json));
      const psaRes = await api(`/api/patients/${p.id}/psa`, {
        method: 'POST',
        body: JSON.stringify({ date: '2024-06-01', val: 1.5 })
      }, tok);
      assert.equal(psaRes.status, 200, '补充复查 PSA 应成功: ' + JSON.stringify(psaRes.json));
    }

    const km = await api('/api/research/km', { method: 'POST', body: JSON.stringify({ endpoint: 'os', origin: 'diag', groupBy: 'treatment' }) }, tok);
    assert.equal(km.status, 200);
    assert.equal(km.json.consort.eligible, 4);

    const wf = await api('/api/research/waterfall', { method: 'POST', body: JSON.stringify({}) }, tok);
    assert.equal(wf.status, 200);
    assert.equal(wf.json.evaluable, 4);
    assert.ok(wf.json.psa50Rate >= 75);

    const sw = await api('/api/research/swimmer', { method: 'POST', body: JSON.stringify({ limit: 20 }) }, tok);
    assert.equal(sw.status, 200);
    assert.equal(sw.json.lanes.length, 4);

    const sk = await api('/api/research/sankey', { method: 'POST', body: JSON.stringify({}) }, tok);
    assert.equal(sk.status, 200);
    assert.equal(sk.json.columns.length, 4);
    assert.equal(sk.json.total, 4);

    const t1 = await api('/api/research/table1', { method: 'POST', body: JSON.stringify({ groupBy: 'treatment' }) }, tok);
    assert.equal(t1.status, 200);
    assert.equal(t1.json.total, 4);
    assert.ok(t1.json.rows.length >= 6);

    /* M5 全部 10 个新增生信分析接口端到端回归 */
    for (const [ep, payload] of [
      ['/api/research/cox', { endpoint: 'os', mode: 'univariate' }],
      ['/api/research/cox', { endpoint: 'os', mode: 'subgroup', contrast: 'high_isup' }],
      ['/api/research/cif', { primary: 'css', groupBy: 'risk' }],
      ['/api/research/nomogram', { target: 'crpc' }],
      ['/api/research/biomarker', { metric: 'diag_psa', groupBy: 'risk' }],
      ['/api/research/trajectory', { biomarker: 'psa', alignTo: 'diag', groupBy: 'risk' }],
      ['/api/research/omics', {}],
      ['/api/research/path-imaging', {}],
      ['/api/research/toxicity', {}],
      ['/api/research/cluster', { k: 2, endpoint: 'os' }],
      ['/api/research/trends', {}]
    ]) {
      const r = await api(ep, { method: 'POST', body: JSON.stringify(payload) }, tok);
      assert.equal(r.status, 200, ep + ' 应返回 200，实际=' + r.status);
      assert.ok(r.json && typeof r.json === 'object', ep + ' 应返回 JSON 对象');
    }
  } finally {
    proc.kill('SIGTERM');
    await new Promise(r => { proc.once('exit', r); setTimeout(r, 1500); });
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
});

test('M5：Cox 比例风险、Aalen-Johansen 竞争风险、Logistic ROC/AUC、Spearman、Weighted Kappa、PCA 精确数学验证', () => {
  /* 1. Cox PH：高危组 (x=1) 明显早发事件（风险集有重叠，避免完全分离 Hauck-Donner 效应） -> HR > 2.5, p < 0.05, C-index > 0.7 */
  const coxRecs = [
    { time: 2, event: 1, x: [1] }, { time: 4, event: 1, x: [1] }, { time: 6, event: 1, x: [1] },
    { time: 8, event: 1, x: [1] }, { time: 10, event: 1, x: [1] }, { time: 14, event: 1, x: [1] },
    { time: 18, event: 1, x: [1] }, { time: 26, event: 0, x: [1] },
    { time: 12, event: 1, x: [0] }, { time: 22, event: 1, x: [0] }, { time: 28, event: 0, x: [0] },
    { time: 32, event: 0, x: [0] }, { time: 36, event: 0, x: [0] }, { time: 40, event: 0, x: [0] },
    { time: 44, event: 0, x: [0] }, { time: 48, event: 0, x: [0] }
  ];
  const cox = fitCoxPH(coxRecs);
  assert.ok(cox && cox.coefs[0].hr > 2.5, '高危组 HR 应 >2.5，实际=' + (cox && cox.coefs[0].hr));
  assert.ok(cox.coefs[0].p < 0.05, '高危组 p 应 <0.05，实际=' + cox.coefs[0].p);
  assert.ok(cox.cIndex > 0.7, 'C-index 应 >0.7，实际=' + cox.cIndex);

  /* 2. Aalen-Johansen CIF：4 例（t=6 主事件, t=12 竞争事件, t=18 主事件, t=24 删失）
     t=6: S=1 -> cif1=0.25, S=0.75; t=12: cif2=0.75*(1/3)=0.25, S=0.5; t=18: cif1=0.25+0.5*(1/2)=0.5 */
  const cif = aalenJohansenCIF([
    { time: 6, status: 1 }, { time: 12, status: 2 }, { time: 18, status: 1 }, { time: 24, status: 0 }
  ], [0, 12, 24]);
  assert.equal(cif.primaryEvents, 2);
  assert.equal(cif.competingEvents, 1);
  assert.equal(cif.rates1.m12, 25);
  assert.equal(cif.rates2.m12, 25);
  assert.equal(cif.rates1.m24 ?? cif.points[cif.points.length - 1].cif1, 0.5);

  /* 3. Logistic 回归 + ROC/AUC */
  const X = Array.from({ length: 40 }, (_, i) => [i < 20 ? 1 + (i % 4) * 0.2 : 5 + (i % 4) * 0.3]);
  const y = Array.from({ length: 40 }, (_, i) => (i < 20 ? 0 : 1));
  const lg = fitLogisticRegression(X, y);
  assert.ok(lg && lg.coefs[0].or > 1);
  const roc = computeRocStats(y, lg.probs);
  assert.ok(roc.auc > 0.95, '完全可分数据 AUC 应 >0.95，实际=' + roc.auc);

  /* 4. Spearman 秩相关：严格单调正相关 -> r = 1 */
  const sp = spearmanCorr([1, 2, 3, 4, 5, 6], [2, 5, 10, 20, 50, 100]);
  assert.equal(sp.r, 1);
  assert.ok(sp.p < 0.05);

  /* 5. Quadratic Weighted Kappa：完全一致 -> κ = 1 */
  const kap = weightedKappa([
    [10, 0, 0, 0, 0],
    [0, 12, 0, 0, 0],
    [0, 0, 8, 0, 0],
    [0, 0, 0, 6, 0],
    [0, 0, 0, 0, 4]
  ]);
  assert.equal(kap, 1);

  /* 6. Jacobi 对称矩阵特征分解：[[3, 1], [1, 3]] 特征值应为 4 和 2 */
  const eig = jacobiEigen([[3, 1], [1, 3]]);
  assert.ok(Math.abs(eig.values[0] - 4) < 1e-6);
  assert.ok(Math.abs(eig.values[1] - 2) < 1e-6);
});
