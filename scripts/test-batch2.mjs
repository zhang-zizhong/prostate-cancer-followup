import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf-8');
const pineCss = fs.readFileSync(path.join(root, 'public/pine-linen.css'), 'utf-8');
const constructCss = fs.readFileSync(path.join(root, 'public/construct.css'), 'utf-8');
const wsJs = fs.readFileSync(path.join(root, 'public/workspace.js'), 'utf-8');

// 1. 废弃主题已下线且文件已删除
assert.equal(fs.existsSync(path.join(root, 'public/glass-theme.css')), false, 'glass-theme.css 应已移除');
assert.equal(fs.existsSync(path.join(root, 'public/aurora-glass.css')), false, 'aurora-glass.css 应已移除');
assert.equal(html.includes('glass-theme.css'), false);
assert.equal(html.includes('aurora-glass.css'), false);
assert.ok(html.includes('/pine-linen.css'), 'index.html 应加载 pine-linen.css');
assert.ok(html.includes('content="#0D5C46"'), 'theme-color 应已同步为松绿 #0D5C46');

// 2. 低饱和四阶纸面色阶与 Windows 字体栈
assert.ok(pineCss.includes('--surf-canvas: #EAE8E0'), '应定义暖亚麻画布底色');
assert.ok(pineCss.includes('--surf-card: #F4F2EB'), '应定义暖宣纸卡片底色（非纯白）');
assert.ok(pineCss.includes('--surf-sage: #E3E9E3'), '应定义浅苔灰底色');
assert.ok(pineCss.includes('Microsoft YaHei'), '应包含 Windows 微软雅黑字体回退');
assert.ok(pineCss.includes('tabular-nums'), '应启用等宽数字对齐');

// 3. 老旧内网浏览器兼容性
assert.equal(constructCss.includes(':has('), false, 'construct.css 不应残留 :has() 选择器');
assert.equal(constructCss.includes('background-attachment:fixed'), false, '不应残留 background-attachment:fixed');

// 4. 首屏压缩与去误删按钮
assert.ok(wsJs.includes('ws2-alerts-fold'), '预警卡应折叠为单行摘要条');
assert.ok(wsJs.includes('ws2-meta-strip'), '患者头部应使用点分元数据带替代密集彩色药丸');
assert.ok(html.includes('id="backupToggleBtn"'), '数据备份面板应改为工具栏按需展开按钮');
assert.equal(html.includes('🗺 诊疗路径总览'), false, '顶栏/总览不应残留地图 Emoji');

console.log('✅ Batch 2 松绿宣纸美术重构、CSS瘦身与首屏压缩测试全部通过！');
