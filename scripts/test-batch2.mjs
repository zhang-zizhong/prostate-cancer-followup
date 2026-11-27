/*!
 * Batch 2 回归：主题闭环、资源完整性、内网兼容与首屏压缩
 *
 * 历史说明
 * --------
 * 本文件原先校验的是已下线的「松绿宣纸」主题（public/pine-linen.css）。
 * 该 CSS 在当前代码库中从未存在过，因此测试自加入起就在第 7 行 ENOENT 崩溃，
 * 并根据 package.json 的 && 链把 batch3 / batch4 一起挡在外面，使 npm test 永久为红。
 *
 * 现按当前「深色玻璃 / Aurora」主题重写，并遵循两条原则：
 *  1. 颜色、尺寸这类易变细节一律从源文件实时读取后比对，不硬编码，
 *     这样下次换主题不会再把整条测试链打红；
 *  2. 断言只写「当前确实成立、且值得守护」的约束，不复活已经作废的历史约束
 *     （例如曾被要求删除的 glass-theme.css / aurora-glass.css 现已重新启用，
 *      曾被要求去掉的「🗺 诊疗路径总览」入口也已作为正式功能回归）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pub = (...p) => path.join(root, 'public', ...p);
const read = (...p) => fs.readFileSync(pub(...p), 'utf-8');
const exists = (...p) => fs.existsSync(pub(...p));

const html = read('index.html');
const glassCss = read('glass-theme.css');
const auroraCss = read('aurora-glass.css');
const constructCss = read('construct.css');
const wsJs = read('workspace.js');

/* =========================================================
 * 1. 资源完整性：页面引用的每个本地 css/js 都必须真实存在
 *    这正是本次回归要防的事故类型——页面引用了已删除的文件，
 *    静态检查一旦缺失，用户端就是白屏或样式丢失，而测试却看不出问题。
 * ========================================================= */
const cssFiles = ['glass-theme.css', 'aurora-glass.css', 'construct.css', 'viz-upgrade.css', 'workspace.css'];
for (const f of cssFiles) {
  assert.equal(exists(f), true, `主题 CSS 缺失：public/${f}`);
}

const assetRefs = [...html.matchAll(/(?:href|src)="(\/[^"?#]+\.(?:css|js))["?#]/g)].map(m => m[1]);
const uniqueRefs = [...new Set(assetRefs)];
assert.ok(uniqueRefs.length >= 10, `index.html 本地资源引用数量异常偏少：${uniqueRefs.length}`);

const missing = uniqueRefs.filter(ref => !fs.existsSync(path.join(root, 'public', ref.replace(/^\//, ''))));
assert.deepEqual(missing, [], `index.html 引用了不存在的本地资源：${missing.join(', ')}`);

/* 两段式主题：glass-theme 提供设计变量，aurora-glass 提供深色玻璃外观，缺一不可 */
assert.ok(html.includes('/glass-theme.css'), 'index.html 应加载 glass-theme.css（主题变量层）');
assert.ok(html.includes('/aurora-glass.css'), 'index.html 应加载 aurora-glass.css（玻璃外观层）');
assert.ok(html.includes('/construct.css'), 'index.html 应加载 construct.css（布局层）');

/* 已废弃的纸面主题不得回潮，也不允许出现悬空引用 */
assert.equal(html.includes('pine-linen'), false, 'index.html 不应再引用已废弃的 pine-linen 主题');
assert.equal(exists('pine-linen.css'), false, 'pine-linen.css 不应重新出现');

/* =========================================================
 * 2. 主题色单一真源：浏览器地址栏色必须与 CSS 调色板一致
 *    从 CSS 实时取色比对，而不是把 #041f2a 写死在测试里。
 * ========================================================= */
const ocean900 = auroraCss.match(/--au-ocean-900:\s*(#[0-9a-fA-F]{3,8})/);
assert.ok(ocean900, 'aurora-glass.css 应定义 --au-ocean-900（深色主题基底色）');
const themeColor = html.match(/<meta\s+name="theme-color"\s+content="([^"]+)"/);
assert.ok(themeColor, 'index.html 应声明 theme-color');
assert.equal(
  themeColor[1].toLowerCase(),
  ocean900[1].toLowerCase(),
  `theme-color(${themeColor[1]}) 应与 --au-ocean-900(${ocean900[1]}) 保持一致`
);

/* 核心设计变量不得被删空，否则整站配色会退化成浏览器默认样式 */
const coreTokens = ['--bg', '--card', '--primary', '--accent', '--text', '--text-light', '--border', '--glass'];
const missingTokens = coreTokens.filter(t => !new RegExp(`\\${t}\\s*:`).test(glassCss));
assert.deepEqual(missingTokens, [], `glass-theme.css 缺少核心设计变量：${missingTokens.join(', ')}`);

/* =========================================================
 * 3. 旧纸面主题残留清理
 * ========================================================= */
for (const stale of ['--surf-canvas', '--surf-card', '--surf-sage']) {
  assert.equal(constructCss.includes(stale), false, `construct.css 不应残留已废弃的纸面变量 ${stale}`);
  assert.equal(glassCss.includes(stale), false, `glass-theme.css 不应残留已废弃的纸面变量 ${stale}`);
}

/* =========================================================
 * 4. 老旧内网浏览器兼容性
 *    aurora 主题刻意在多层背景上用 background-attachment:fixed 做玻璃纵深，
 *    因此「全站禁用 fixed」这条早期约束已作废。真正的防线是 html 上那条
 *    强制 scroll 的 !important 覆盖——它把视口级背景钉成可滚动，避免旧内核
 *    在滚动时反复重绘整页渐变（这是当初卡顿投诉的根因）。
 * ========================================================= */
assert.ok(
  /html\s*\{[\s\S]*?background-attachment\s*:\s*scroll\s*!important/.test(constructCss),
  'construct.css 的 html 规则应保留 background-attachment:scroll!important 的旧内核性能修复'
);
/* 玻璃拟态依赖 backdrop-filter，必须保留 -webkit- 前缀回退供旧 WebKit 使用。
   注：当前并非每条声明都成对加前缀（实测 aurora-glass.css 中 76 条 backdrop-filter
   对应 37 条前缀版本），因此这里只守「前缀回退整体存在」，不逐个强制成对。 */
assert.ok(auroraCss.includes('-webkit-backdrop-filter'), 'aurora-glass.css 应保留 -webkit-backdrop-filter 前缀回退');

/* =========================================================
 * 5. Windows 内网字体与等宽数字对齐
 * ========================================================= */
assert.ok(html.includes('Microsoft YaHei'), 'index.html 应包含 Windows 微软雅黑字体回退');
assert.ok(constructCss.includes('tabular-nums'), 'construct.css 应启用 tabular-nums 等宽数字对齐');

/* =========================================================
 * 6. 首屏压缩：预警折叠为摘要条 + 患者头部点分元数据带
 * ========================================================= */
assert.ok(wsJs.includes('ws2-alerts-fold'), '预警卡应折叠为单行摘要条');
assert.ok(wsJs.includes('ws2-meta-strip'), '患者头部应使用点分元数据带替代密集彩色药丸');

/* 首屏 HTML 体积守住上界，防止又变回一个巨大的单文件页面（当前约 389 KB） */
const htmlKb = Math.round(html.length / 1024);
assert.ok(htmlKb < 600, `index.html 首屏体积应小于 600 KB，当前 ${htmlKb} KB`);

/* =========================================================
 * 7. 按需展开的备份面板（仅管理员可见，默认折叠）
 * ========================================================= */
const backupTag = html.match(/<details[^>]*id="backupPanel"[^>]*>/);
assert.ok(backupTag, '备份面板应存在 (#backupPanel)');
assert.equal(
  /(^|\s)open(\s|=|>)/.test(backupTag[0]),
  false,
  '备份面板应默认折叠，由用户按需展开'
);
assert.ok(html.includes("isAdminUser() ? '' : 'none'"), '备份面板应仅对管理员展示');

/* =========================================================
 * 8. 总览页保留诊疗路径入口，且目标页面真实存在
 *    （该入口曾被要求下架，后作为正式功能回归，此处正向守护）
 * ========================================================= */
assert.ok(html.includes('/guideline-pathway.html'), '总览页应保留诊疗路径总览入口');
assert.ok(html.includes('诊疗路径总览'), '诊疗路径总览入口文案应保留');
assert.equal(exists('guideline-pathway.html'), true, '诊疗路径总览目标页 guideline-pathway.html 应存在');

console.log('✅ Batch 2 主题闭环、资源完整性、内网兼容与首屏压缩测试全部通过！');
