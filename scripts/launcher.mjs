#!/usr/bin/env node
/**
 * 前列腺癌随访与科研数据库 · 一键启动器
 * ============================================================
 * 由仓库根目录的「启动数据库.cmd」调用，负责：
 *   1. 检查 Node 版本、依赖与 .env 配置；
 *   2. 计算当前源码指纹，判断端口上已有服务是否为「同一份代码」；
 *   3. 若端口被旧版本/其他程序占用，安全处理（旧版本自动重启，其他程序明确报错）；
 *   4. 启动 node server.js，等服务真正就绪后再打开浏览器；
 *   5. 打开带版本号的地址，避免浏览器缓存导致「换代码后仍看到旧界面」。
 *
 * 直接用命令行调试：
 *   node scripts/launcher.mjs --dry-run     # 只做检查，不启动服务
 *   node scripts/launcher.mjs --no-browser  # 启动服务但不打开浏览器
 *   node scripts/launcher.mjs --restart     # 强制重启，即使当前服务已是最新代码
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_NAME = '前列腺癌随访与科研数据库';
const APP_MARKER = '前列腺癌';
const SERVER_ENTRY = 'server.js';
const STATE_FILE = path.join(ROOT, 'data', '.launcher-state.json');

const ARGS = new Set(process.argv.slice(2));
const NO_BROWSER = ARGS.has('--no-browser') || process.env.PCF_NO_BROWSER === '1';
const DRY_RUN = ARGS.has('--dry-run');
const FORCE_RESTART = ARGS.has('--restart');

/* 退出码约定：0 = 无需保留窗口（复用已有服务）；1 = 启动失败；2 = 本次启动的服务已停止 */
const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_SESSION_ENDED = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readPackage() {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}
const PKG = readPackage();
const VERSION = String(PKG.version || '0.0.0');

/* ---------- .env 读取（与 dotenv 行为一致：进程环境变量优先） ---------- */
function parseEnvFile(file) {
  const result = {};
  if (!existsSync(file)) return result;
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

const ENV_FILE = parseEnvFile(path.join(ROOT, '.env'));
const pickEnv = (key, fallback) => process.env[key] ?? ENV_FILE[key] ?? fallback;

const PORT = Number(pickEnv('PORT', '3000'));
const HOST = String(pickEnv('HOST', '127.0.0.1'));
const BROWSER_HOST = ['0.0.0.0', '::', '[::]', ''].includes(HOST)
  ? '127.0.0.1'
  : HOST.replace(/^\[|\]$/g, '');
/* IPv6 字面量在 URL 中必须加方括号 */
const URL_HOST = BROWSER_HOST.includes(':') ? `[${BROWSER_HOST}]` : BROWSER_HOST;
const BASE_URL = `http://${URL_HOST}:${PORT}/`;

function printBanner() {
  const line = '='.repeat(58);
  console.log(line);
  console.log(`   ${APP_NAME}  v${VERSION}`);
  console.log('-'.repeat(58));
  console.log('   本窗口就是服务进程：保持打开 = 服务运行中');
  console.log('   关闭本窗口 = 停止服务');
  console.log(`   页面地址：${BASE_URL}`);
  console.log(line);
  console.log('');
}

function fail(message) {
  console.error('');
  console.error(`[错误] ${message}`);
  return EXIT_ERROR;
}

/* ---------- 依赖检查 ---------- */
function runNpm(args) {
  const shell = process.env.ComSpec || 'cmd.exe';
  const result = spawnSync(shell, ['/d', '/s', '/c', `npm.cmd ${args.join(' ')}`], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: false,
  });
  return result.status == null ? 1 : result.status;
}

function ensureDependencies() {
  const expressMarker = path.join(ROOT, 'node_modules', 'express', 'package.json');
  if (!existsSync(expressMarker)) {
    if (DRY_RUN) return '[试运行] 未安装依赖（node_modules 缺失）';
    console.log('   未检测到依赖，正在执行 npm install …');
    if (runNpm(['install']) !== 0) return '依赖安装失败，请检查网络后重试';
  }

  try {
    createRequire(import.meta.url)('better-sqlite3');
  } catch {
    if (DRY_RUN) return '[试运行] better-sqlite3 与当前 Node 版本不匹配';
    console.log('   检测到 better-sqlite3 与当前 Node 版本不匹配，正在重建原生模块 …');
    if (runNpm(['rebuild', 'better-sqlite3']) !== 0) {
      return 'better-sqlite3 重建失败，请检查构建工具链后重试';
    }
    try {
      createRequire(import.meta.url)('better-sqlite3');
    } catch {
      return 'better-sqlite3 仍无法加载，请执行 npm rebuild better-sqlite3';
    }
  }
  return null;
}

/* ---------- 端口与进程 ---------- */
/** 返回 { port: pid } 的监听表；netstat 的 LISTENING 状态在中文 Windows 上仍是英文。 */
function listTcpListeners() {
  const result = spawnSync('netstat.exe', ['-ano'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const listeners = new Map();
  const text = result.stdout || '';
  for (const line of text.split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const local = cols[1] || '';
    const portMatch = /:(\d+)$/.exec(local);
    if (!portMatch) continue;
    const pid = Number(cols[cols.length - 1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    listeners.set(Number(portMatch[1]), pid);
  }
  return listeners;
}

function findPortOwner(port) {
  return listTcpListeners().get(port) || null;
}

function getProcessInfo(pid) {
  let name = '';
  let cmd = '';
  const tasklist = spawnSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const firstLine = (tasklist.stdout || '').trim().split(/\r?\n/)[0] || '';
  const nameMatch = /^"([^"]+)"/.exec(firstLine);
  if (nameMatch) name = nameMatch[1];

  const ps = spawnSync(
    'powershell.exe',
    [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  cmd = (ps.stdout || '').trim();
  return { pid, name, cmd };
}

function isOurServer(info) {
  if (!info) return false;
  const isNode = /^(node|nodejs)(\.exe)?$/i.test(info.name);
  return isNode && /server\.js/i.test(info.cmd);
}

function stopProcess(pid) {
  spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
    stdio: 'ignore',
    windowsHide: true,
  });
}

async function waitForPortFree(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (findPortOwner(port) == null) return true;
    await sleep(300);
  }
  return findPortOwner(port) == null;
}

/* ---------- 源码指纹与运行状态 ---------- */
const HASH_ROOTS = [SERVER_ENTRY, 'package.json', '.env', 'lib', 'public'];

function walkSources(relative) {
  const absolute = path.join(ROOT, relative);
  if (!existsSync(absolute)) return [];
  const stat = statSync(absolute);
  if (stat.isFile()) return [relative];
  if (!stat.isDirectory()) return [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) =>
    walkSources(path.join(relative, entry.name)));
}

/** 对服务端代码、前端静态资源与 .env 做内容指纹：只有指纹一致才复用已在运行的服务。 */
function computeSourceFingerprint() {
  const files = [...new Set(HASH_ROOTS.flatMap(walkSources))].sort();
  const hash = createHash('sha256');
  for (const relative of files) {
    hash.update(relative);
    hash.update('\0');
    hash.update(readFileSync(path.join(ROOT, relative)));
    hash.update('\0');
  }
  return { hash: hash.digest('hex'), files: files.length };
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeState(state) {
  try {
    mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    /* 状态文件只是加速判断，写不进去不影响启动 */
  }
}

function clearState(pid) {
  const state = readState();
  if (!state || !pid || state.pid === pid) {
    try { rmSync(STATE_FILE, { force: true }); } catch { /* ignore */ }
  }
}

/* ---------- HTTP 健康检查 ---------- */
function httpOk(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = http.get(url, { timeout: timeoutMs }, (response) => {
      response.resume();
      done(response.statusCode === 200);
    });
    request.on('timeout', () => {
      request.destroy();
      done(false);
    });
    request.on('error', () => done(false));
  });
}

async function waitForHealth(timeoutMs, child) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) return false;
    if (await httpOk(BASE_URL)) return true;
    await sleep(400);
  }
  return false;
}

/** 读取首页前 200KB，确认端口上的服务确实属于本项目，避免误杀其他 node server.js。 */
function responseHasAppMarker(timeoutMs = 2500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = http.get(BASE_URL, { timeout: timeoutMs }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        done(false);
        return;
      }
      response.setEncoding('utf8');
      let text = '';
      response.on('data', (chunk) => {
        text += chunk;
        if (text.includes(APP_MARKER)) {
          done(true);
          request.destroy();
        } else if (text.length > 200000) {
          done(false);
          request.destroy();
        }
      });
      response.on('end', () => done(text.includes(APP_MARKER)));
    });
    request.on('timeout', () => {
      request.destroy();
      done(false);
    });
    request.on('error', () => done(false));
  });
}

/* ---------- 打开浏览器 ---------- */
function openBrowser() {
  if (NO_BROWSER || DRY_RUN) {
    console.log('   （已跳过自动打开浏览器）');
    return;
  }
  const url = `${BASE_URL}?v=${encodeURIComponent(VERSION)}&t=${Date.now()}`;
  console.log(`   正在打开浏览器：${url}`);
  try {
    /* 用 Start-Process 而非 cmd 的 start：URL 里的 & 不会被执行，
       也不会因为 cmd 引号解析问题留下卡住的命令行进程。 */
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
        '-Command', `Start-Process '${url.replace(/'/g, "''")}'`,
      ],
      { detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.unref();
  } catch {
    console.error(`   无法自动打开浏览器，请手动访问 ${BASE_URL}`);
  }
}

/* ---------- 启动服务 ---------- */
function startServer(fingerprint) {
  console.log('   正在启动服务，请稍候 …');
  console.log('');

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: { ...process.env },
    stdio: 'inherit',
    windowsHide: false,
  });

  let stopping = false;
  let ready = false;

  const requestStop = () => {
    if (stopping) {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      return;
    }
    stopping = true;
    console.log('');
    console.log('   正在停止服务 …');
    /* 同控制台的 node server.js 会收到同一个 Ctrl+C 并自行关闭数据库；这里留出兜底时间。 */
    setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, 5000).unref();
  };

  process.on('SIGINT', requestStop);
  process.on('SIGTERM', requestStop);

  (async () => {
    const healthy = await waitForHealth(45000, child);
    if (stopping) return;
    if (!healthy) {
      if (child.exitCode !== null) return; /* 子进程已退出，交给 exit 事件处理 */
      console.error('');
      console.error('[错误] 服务启动超时（45 秒内没有响应）。请查看上方日志排查。');
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 3000).unref();
      return;
    }
    ready = true;
    writeState({
      pid: child.pid,
      port: PORT,
      sourceHash: fingerprint,
      version: VERSION,
      node: process.version,
      startedAt: new Date().toISOString(),
    });
    console.log('');
    console.log(`   服务已就绪：${BASE_URL}`);
    console.log('   提示：保持本窗口打开；关闭窗口即停止服务。');
    console.log('');
    openBrowser();
  })().catch((error) => {
    console.error('[错误] 启动流程异常：', error);
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  });

  child.on('error', (error) => {
    console.error('[错误] 无法启动 node server.js：', error.message);
    clearState(child.pid);
    process.exit(EXIT_ERROR);
  });

  child.on('exit', (code, signal) => {
    clearState(child.pid);
    console.log('');
    if (signal) {
      console.log(`服务已停止（信号：${signal}）。`);
    } else {
      console.log(`服务已停止（退出码：${code == null ? '未知' : code}）。`);
    }
    if (!ready) {
      process.exit(EXIT_ERROR);
    }
    process.exit(EXIT_SESSION_ENDED);
  });
}

/* ---------- 主流程 ---------- */
async function main() {
  printBanner();

  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    return fail(`.env 中的 PORT 不是合法端口：${pickEnv('PORT', '')}`);
  }

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  console.log(`   Node.js ${process.version} · ${process.platform}`);
  if (nodeMajor < 20) {
    return fail(`当前 Node.js 版本为 ${process.version}，本项目要求 Node.js 20 或更高版本。`);
  }

  if (!existsSync(path.join(ROOT, '.env'))) {
    return fail('未找到 .env 配置文件。请先复制 .env.example 为 .env，并填写 JWT_SECRET 等配置。');
  }

  const dependencyProblem = ensureDependencies();
  if (dependencyProblem) {
    return fail(dependencyProblem);
  }

  const fingerprint = computeSourceFingerprint();
  console.log(`   源码指纹：${fingerprint.hash.slice(0, 12)}（${fingerprint.files} 个文件）`);

  const owner = findPortOwner(PORT);
  if (owner) {
    const info = getProcessInfo(owner);
    const state = readState();
    const stateMatches =
      state != null &&
      state.pid === owner &&
      Number(state.port) === PORT &&
      state.sourceHash === fingerprint.hash;
    const nodeServer = isOurServer(info);
    /* 状态文件一致时可以直接确认；否则要求首页出现本项目标识，
       避免把另一个项目的 node server.js 当成旧版本误杀。 */
    const ours = nodeServer && (stateMatches || await responseHasAppMarker());
    const healthy = ours ? await httpOk(BASE_URL) : false;

    if (ours && stateMatches && !FORCE_RESTART && healthy) {
      console.log(`   检测到正在运行的最新版本（PID ${owner}），无需重启。`);
      openBrowser();
      return EXIT_OK;
    }

    if (ours) {
      const reason = FORCE_RESTART
        ? '按要求强制重启'
        : !healthy
          ? '当前服务没有正常响应'
          : stateMatches
            ? '检测到服务端代码或配置已变更'
            : '检测到本项目的服务，但无法确认它加载的是当前代码';
      console.log(`   端口 ${PORT} 上已有本项目的服务（PID ${owner}）：${reason}，需要重启。`);
      if (DRY_RUN) {
        console.log('   [试运行] 正式启动时会先停止该进程，再启动最新代码。');
        return EXIT_OK;
      }
      stopProcess(owner);
      if (!await waitForPortFree(PORT, 10000)) {
        return fail(`旧服务（PID ${owner}）未能停止，请手动结束该进程后重试。`);
      }
      console.log('   旧服务已停止。');
    } else {
      const detail = info && info.name ? `，进程名 ${info.name}` : '';
      console.error('');
      console.error(`[错误] 端口 ${PORT} 已被其他程序占用（PID ${owner}${detail}）。`);
      console.error('       请关闭占用该端口的程序，或修改 .env 中的 PORT 后重新打开启动器。');
      return EXIT_ERROR;
    }
  } else {
    console.log(`   端口 ${PORT} 空闲，可以启动。`);
  }

  if (DRY_RUN) {
    console.log('   [试运行] 环境检查通过；正式启动将运行 node server.js。');
    return EXIT_OK;
  }

  startServer(fingerprint.hash);
  return null;
}

main()
  .then((code) => {
    if (typeof code === 'number') process.exit(code);
  })
  .catch((error) => {
    console.error('[错误] 启动器异常：', error);
    process.exit(EXIT_ERROR);
  });
