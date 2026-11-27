import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = 3451;
const AI_PORT = 3452;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-batch1-'));

/* 启动模拟院内本地 AI 服务（无 API Key、检查不带 enable_thinking 与 response_format） */
let lastAiReq = null;
const aiServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    lastAiReq = { url: req.url, headers: req.headers, body: JSON.parse(body || '{}') };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      model: lastAiReq.body.model || 'local-qwen',
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: [], warnings: [] }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 }
    }));
  });
});

await new Promise(r => aiServer.listen(AI_PORT, '127.0.0.1', r));

const serverProc = spawn('node', ['server.js'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DATA_DIR: path.join(tmpDir, 'data'),
    UPLOAD_DIR: path.join(tmpDir, 'uploads'),
    JWT_SECRET: 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0',
    INIT_ADMIN_USER: 'rootdoc',
    INIT_ADMIN_PASS: 'Hospital@2026!',
    AI_BASE_URL: `http://127.0.0.1:${AI_PORT}/v1`,
    AI_MODEL_EXTRACT: 'local-qwen-vl',
    AI_JSON_MODE: 'off',
    AI_REDACT_ENABLED: 'false',
    NODE_ENV: 'production'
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
  throw new Error('Server did not start in time');
}

async function api(p, opts = {}, tok = '') {
  const headers = { ...(opts.headers || {}) };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const r = await fetch(BASE + p, { ...opts, headers });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
}

try {
  await waitReady();

  // 1. 登录并校验 token
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'rootdoc', password: 'Hospital@2026!' })
  });
  assert.equal(login.status, 200);
  const adminTok = login.json.token;

  // 2. 弱密码创建用户被拒，强密码创建成功
  const weakU = await api('/api/users', {
    method: 'POST',
    body: JSON.stringify({ username: 'doc1', display: '张医生', role: 'user', password: '123456' })
  }, adminTok);
  assert.equal(weakU.status, 400);

  const okU = await api('/api/users', {
    method: 'POST',
    body: JSON.stringify({ username: 'doc1', display: '张医生', role: 'user', password: 'DocPass#2026' })
  }, adminTok);
  assert.equal(okU.status, 200);

  // 3. 登录普通医生，管理员重置其密码后旧 JWT 立即失效
  const docLogin = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'doc1', password: 'DocPass#2026' })
  });
  assert.equal(docLogin.status, 200);
  const oldDocTok = docLogin.json.token;
  assert.equal((await api('/api/auth/me', {}, oldDocTok)).status, 200);

  const reset = await api('/api/users/doc1/password', {
    method: 'PUT',
    body: JSON.stringify({ password: 'NewDocPass#2027' })
  }, adminTok);
  assert.equal(reset.status, 200);
  const revoked = await api('/api/auth/me', {}, oldDocTok);
  assert.equal(revoked.status, 401, '改密后旧 JWT 必须立即失效');

  // 4. 创建患者并测试文件上传魔数校验与 sha256
  const pRes = await api('/api/patients', {
    method: 'POST',
    body: JSON.stringify({ name: '测试患者甲', birth: '1958-05-01', date: '2026-01-10', psa: 12.5, stage: 'cT2cN0M0', gleason: '4+3=7' })
  }, adminTok);
  assert.equal(pRes.status, 200);
  const pid = pRes.json.id;

  // 4a. 上传伪造 MIME 的假图片应被魔数嗅探拒绝 (400)
  const fakeFd = new FormData();
  fakeFd.append('reports', new Blob(['<html><script>alert(1)</script></html>'], { type: 'image/jpeg' }), 'evil.jpg');
  const fakeUp = await api(`/api/patients/${pid}/reports`, { method: 'POST', body: fakeFd }, adminTok);
  assert.equal(fakeUp.status, 400, '伪造 MIME 的 HTML 应被拒绝');

  // 4b. 上传合法 PNG 成功且 sha256 非空
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const okFd = new FormData();
  okFd.append('reports', new Blob([pngBytes], { type: 'image/png' }), 'report.png');
  const okUp = await api(`/api/patients/${pid}/reports`, { method: 'POST', body: okFd }, adminTok);
  assert.equal(okUp.status, 200);
  const filesRes = await api(`/api/patients/${pid}/files`, {}, adminTok);
  assert.equal(filesRes.status, 200);
  assert.equal(filesRes.json.length, 1);
  assert.equal(filesRes.json[0].sha256.length, 64, 'file_assets.sha256 必须正确计算');

  // 5. SQLite 在线热备快照
  const snap = await api('/api/backup/sqlite-snapshot', { method: 'POST' }, adminTok);
  assert.equal(snap.status, 200);
  assert.ok(snap.json.bytes > 0);

  // 6. 审计日志分页与 IP 记录
  const audit = await api('/api/audit?paged=1&limit=5', {}, adminTok);
  assert.equal(audit.status, 200);
  assert.ok(audit.json.total >= 3);
  assert.ok(audit.json.items.some(x => x.ip && x.ip.length > 0), '审计日志应记录来源 IP');

  // 7. 医院本地 AI 无 Key 直连验证（不发 Authorization / enable_thinking / response_format）
  const aiSt = await api('/api/ai-intake/status', {}, adminTok);
  assert.equal(aiSt.status, 200);
  assert.equal(aiSt.json.configured, true, '配置内网 AI_BASE_URL 后无 Key 也应视为已配置');
  assert.equal(aiSt.json.offline, false);
  assert.equal(aiSt.json.localEndpoint, true);
  assert.equal(aiSt.json.jsonMode, false);

  // 直接调用 ai-client 验证请求体
  process.env.AI_BASE_URL = `http://127.0.0.1:${AI_PORT}/v1`;
  process.env.AI_API_KEY = '';
  process.env.DASHSCOPE_API_KEY = '';
  process.env.AI_JSON_MODE = 'off';
  process.env.AI_MODEL_EXTRACT = 'local-qwen-vl';
  const { chatCompletion } = await import('../lib/ai-client.mjs');
  const aiRes = await chatCompletion({ role: 'extract', messages: [{ role: 'user', content: 'test' }], jsonSchema: true });
  assert.ok(aiRes.content);
  assert.equal(lastAiReq.headers.authorization, undefined, '无 Key 内网请求不应带 Authorization 头');
  assert.equal('enable_thinking' in lastAiReq.body, false, '本地模型默认不应发送百炼私有 enable_thinking');
  assert.equal('response_format' in lastAiReq.body, false, 'AI_JSON_MODE=off 时不应发送 response_format');
  assert.equal(lastAiReq.body.max_tokens, 8192, '默认 max_tokens 应为 8192');

  console.log('✅ Batch 1 全部安全、本地 AI 与数据防丢失测试通过！');
} finally {
  serverProc.kill('SIGTERM');
  aiServer.close();
  await new Promise(r => { serverProc.once('exit', r); setTimeout(r, 1500); });
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
