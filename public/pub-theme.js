/*!
 * 前列腺癌随访与科研数据库 · 学术顶刊制图规范与配色引擎 (Publication Figure Theme Engine)
 * 严格遵循 Nature Portfolio / Cell Press / Science (AAAS) / NEJM / Lancet Oncology 制图规范：
 *  - 字体：Helvetica Neue / Arial 无衬线排版，统计量斜体（P, n, r, κ），内嵌 SVG <style> 确保 Illustrator 可编辑
 *  - 背景与坐标：纯白无杂质底色 (#FFFFFF)，经典 L 型细黑坐标轴 (#111111, 1.05px)，外向短刻度线，去多余网格线
 *  - 配色系统：内置 ggsci 官方顶刊色板（Nature NPG / Science AAAS / Cell Okabe-Ito 色盲友好 / NEJM / Lancet）
 *  - 连续色带：ColorBrewer RdBu 蓝-白-红发散色带（杜绝红绿盲区）+ YlOrRd / Blues 感知均匀单向色带 + 标准 Colorbar
 *  - 投稿导出：矢量 SVG + 300 DPI 高清 PNG 双格式一键导出
 * Copyright © 2026 张子众 (Zhang Zizhong)
 * SPDX-License-Identifier: Apache-2.0
 */
(function (root) {
  'use strict';

  const FONT_STACK = "'Helvetica Neue', Helvetica, Arial, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

  const THEMES = {
    npg: {
      id: 'npg',
      name: 'Nature (NPG)',
      subtitle: 'Nature Reviews Cancer 官方色板 · 小写粗体角标 (a, b, c)',
      panelCase: 'lower',
      palette: ['#E64B35', '#4DBBD5', '#00A087', '#3C5488', '#F39B7F', '#8491B4', '#91D1C2', '#7E6148'],
      primary: '#3C5488',
      accent: '#E64B35',
      positive: '#00A087',
      neutral: '#8491B4',
      warn: '#F39B7F',
      muted: '#595959',
      ink: '#111111',
      axisWidth: 1.05,
      onco: { alt: '#E64B35', amp: '#F39B7F', loss: '#3C5488', vus: '#8491B4', wt: '#EFEFEF', na: '#F9F9F9' },
      ae: { g12: '#4DBBD5', g35: '#E64B35' },
      wf: { deep: '#00A087', mid: '#4DBBD5', mild: '#91D1C2', prog: '#E64B35' },
      tx: { surgery: '#3C5488', rt: '#8491B4', adt: '#F39B7F', adt_arpi: '#00A087', arpi: '#4DBBD5', chemo: '#E64B35', as: '#91D1C2', ww: '#B09C85', other: '#CCCCCC' }
    },
    cell: {
      id: 'cell',
      name: 'Cell Press (色盲安全)',
      subtitle: 'Cell 规范 · Okabe-Ito 蓝橙色盲友好色板 · 大写粗体角标 (A, B, C)',
      panelCase: 'upper',
      palette: ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#6A51A3', '#525252'],
      primary: '#0072B2',
      accent: '#D55E00',
      positive: '#009E73',
      neutral: '#56B4E9',
      warn: '#E69F00',
      muted: '#555555',
      ink: '#111111',
      axisWidth: 1.05,
      onco: { alt: '#D55E00', amp: '#E69F00', loss: '#0072B2', vus: '#CC79A7', wt: '#EFEFEF', na: '#F9F9F9' },
      ae: { g12: '#56B4E9', g35: '#D55E00' },
      wf: { deep: '#0072B2', mid: '#56B4E9', mild: '#009E73', prog: '#D55E00' },
      tx: { surgery: '#0072B2', rt: '#6A51A3', adt: '#E69F00', adt_arpi: '#009E73', arpi: '#56B4E9', chemo: '#D55E00', as: '#CC79A7', ww: '#999999', other: '#CCCCCC' }
    },
    science: {
      id: 'science',
      name: 'Science (AAAS)',
      subtitle: 'Science / STM 官方高对比色板 · 大写粗体角标 (A, B, C)',
      panelCase: 'upper',
      palette: ['#3B4992', '#EE0000', '#008B45', '#631879', '#008280', '#BB0021', '#5F559B', '#808180'],
      primary: '#3B4992',
      accent: '#EE0000',
      positive: '#008B45',
      neutral: '#008280',
      warn: '#631879',
      muted: '#555555',
      ink: '#111111',
      axisWidth: 1.05,
      onco: { alt: '#EE0000', amp: '#631879', loss: '#3B4992', vus: '#808180', wt: '#EFEFEF', na: '#F9F9F9' },
      ae: { g12: '#5F559B', g35: '#EE0000' },
      wf: { deep: '#3B4992', mid: '#008280', mild: '#008B45', prog: '#EE0000' },
      tx: { surgery: '#3B4992', rt: '#631879', adt: '#808180', adt_arpi: '#008B45', arpi: '#008280', chemo: '#EE0000', as: '#5F559B', ww: '#A0A0A0', other: '#CCCCCC' }
    },
    nejm: {
      id: 'nejm',
      name: 'NEJM (新英格兰)',
      subtitle: 'NEJM 临床肿瘤经典沉稳色板 · 大写粗体角标 (A, B, C)',
      panelCase: 'upper',
      palette: ['#0072B5', '#BC3C29', '#E18727', '#20854E', '#7876B1', '#6F99AD', '#EE4C97', '#7E6148'],
      primary: '#0072B5',
      accent: '#BC3C29',
      positive: '#20854E',
      neutral: '#6F99AD',
      warn: '#E18727',
      muted: '#555555',
      ink: '#111111',
      axisWidth: 1.05,
      onco: { alt: '#BC3C29', amp: '#E18727', loss: '#0072B5', vus: '#7876B1', wt: '#EFEFEF', na: '#F9F9F9' },
      ae: { g12: '#6F99AD', g35: '#BC3C29' },
      wf: { deep: '#0072B5', mid: '#20854E', mild: '#6F99AD', prog: '#BC3C29' },
      tx: { surgery: '#0072B5', rt: '#7876B1', adt: '#E18727', adt_arpi: '#20854E', arpi: '#6F99AD', chemo: '#BC3C29', as: '#99B898', ww: '#999999', other: '#CCCCCC' }
    },
    lancet: {
      id: 'lancet',
      name: 'Lancet Oncology',
      subtitle: '柳叶刀肿瘤学官方色板 · 大写粗体角标 (A, B, C)',
      panelCase: 'upper',
      palette: ['#00468B', '#ED0000', '#42B540', '#0099B4', '#925E9F', '#FDAF91', '#AD002A', '#ADB6B6'],
      primary: '#00468B',
      accent: '#ED0000',
      positive: '#0099B4',
      neutral: '#925E9F',
      warn: '#FDAF91',
      muted: '#555555',
      ink: '#111111',
      axisWidth: 1.05,
      onco: { alt: '#ED0000', amp: '#925E9F', loss: '#00468B', vus: '#FDAF91', wt: '#EFEFEF', na: '#F9F9F9' },
      ae: { g12: '#0099B4', g35: '#AD002A' },
      wf: { deep: '#00468B', mid: '#0099B4', mild: '#42B540', prog: '#ED0000' },
      tx: { surgery: '#00468B', rt: '#925E9F', adt: '#FDAF91', adt_arpi: '#0099B4', arpi: '#42B540', chemo: '#AD002A', as: '#ADB6B6', ww: '#888888', other: '#CCCCCC' }
    }
  };

  let currentId = 'npg';
  try {
    const saved = root.localStorage && root.localStorage.getItem('pc_pub_journal_theme');
    if (saved && THEMES[saved]) currentId = saved;
  } catch {}

  function current() { return THEMES[currentId] || THEMES.npg; }
  function setTheme(id) {
    if (!THEMES[id]) return;
    currentId = id;
    try { root.localStorage && root.localStorage.setItem('pc_pub_journal_theme', id); } catch {}
  }
  function listThemes() { return Object.values(THEMES); }
  function color(idx) {
    const pal = current().palette;
    return pal[((idx % pal.length) + pal.length) % pal.length];
  }

  /* ---------- ColorBrewer 连续/发散科学色带插值（杜绝红绿盲区） ---------- */
  function lerpRgb(c1, c2, t) {
    const u = Math.max(0, Math.min(1, t));
    const r = Math.round(c1[0] + (c2[0] - c1[0]) * u);
    const g = Math.round(c1[1] + (c2[1] - c1[1]) * u);
    const b = Math.round(c1[2] + (c2[2] - c1[2]) * u);
    return `rgb(${r},${g},${b})`;
  }
  function ramp(stops, t) {
    const u = Math.max(0, Math.min(1, t));
    const pos = u * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(pos));
    return lerpRgb(stops[i], stops[i + 1], pos - i);
  }

  /* RdBu 发散色带：深海蓝 (#2166AC) -> 浅冰蓝 -> 纯白 (#FFFFFF) -> 浅珊瑚 -> 深绯红 (#B2182B) */
  const RDBU_STOPS = [
    [33, 102, 172], [103, 169, 207], [209, 229, 240],
    [255, 255, 255],
    [253, 219, 199], [239, 138, 98], [178, 24, 43]
  ];
  function rdbu(val, maxAbs = 1) {
    if (val == null || !Number.isFinite(val)) return '#F7F7F7';
    const t = Math.max(-1, Math.min(1, val / Math.max(1e-6, maxAbs)));
    return ramp(RDBU_STOPS, (t + 1) / 2);
  }

  /* YlOrRd 单向感知均匀色带（毒性发生率 / 升级热图） */
  const YLORRD_STOPS = [
    [255, 255, 255], [255, 247, 236], [254, 217, 142],
    [254, 153, 41], [217, 72, 1], [153, 0, 13]
  ];
  function ylorrd(val, maxVal = 80) {
    if (val == null || !Number.isFinite(val) || val <= 0) return '#FFFFFF';
    return ramp(YLORRD_STOPS, Math.min(1, val / Math.max(1e-6, maxVal)));
  }

  /* Blues 单向色带（对角一致矩阵 / 频次） */
  const BLUES_STOPS = [
    [247, 251, 255], [222, 235, 247], [158, 202, 225],
    [66, 146, 198], [33, 113, 181], [8, 69, 148]
  ];
  function blues(val, maxVal = 1) {
    if (val == null || !Number.isFinite(val) || val <= 0) return '#FFFFFF';
    return ramp(BLUES_STOPS, Math.min(1, val / Math.max(1e-6, maxVal)));
  }

  /* ---------- SVG 顶刊公共排版与坐标组件 ---------- */
  function svgOpen(id, W, H, maxW) {
    const mw = maxW ? `max-width:${maxW}px;` : '';
    return `<svg id="${id}" class="pub-svg" viewBox="0 0 ${W} ${H}" width="100%" style="${mw}display:block;background:#FFFFFF" xmlns="http://www.w3.org/2000/svg">` +
      `<style>.pub-svg text{font-family:${FONT_STACK}} .pub-svg text:not([fill]){fill:#111111} .pub-svg .pub-muted{fill:#555555} .pub-svg .pub-axis{stroke:#111111;stroke-width:${current().axisWidth};stroke-linecap:square;fill:none} .pub-svg .pub-tick{stroke:#111111;stroke-width:0.9;stroke-linecap:square} .pub-svg .pub-panel{font-size:15px;font-weight:800;fill:#111111} .pub-svg .pub-title{font-size:11.5px;font-weight:600;fill:#222222} .pub-svg .pub-axlbl{font-size:11px;font-weight:700;fill:#111111} .pub-svg .pub-ticklbl{font-size:9.8px;fill:#222222} .pub-svg .pub-it{font-style:italic}</style>` +
      `<rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF"/>`;
  }

  /* 顶刊角标 + 标题（Nature 小写粗体 a/b/c；Cell/Science/NEJM/Lancet 大写粗体 A/B/C） */
  function panelHeader(letter, title, x = 12, y = 18) {
    const th = current();
    const sym = letter ? (th.panelCase === 'lower' ? String(letter).toLowerCase() : String(letter).toUpperCase()) : '';
    let out = '';
    if (sym) {
      out += `<text class="pub-panel" x="${x}" y="${y}">${sym}</text>`;
      if (title) out += `<text class="pub-title" x="${x + 17}" y="${y - 0.5}">${title}</text>`;
    } else if (title) {
      out += `<text class="pub-title" x="${x}" y="${y}">${title}</text>`;
    }
    return out;
  }

  /* 经典 L 型细黑坐标轴（去顶边、去右边） */
  function lAxes(x0, y0, x1, y1) {
    return `<polyline class="pub-axis" points="${x0.toFixed(1)},${y0.toFixed(1)} ${x0.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}"/>`;
  }

  /* 外向短刻度线 */
  function xTick(x, yAxis, label, len = 4.5) {
    return `<line class="pub-tick" x1="${x.toFixed(1)}" y1="${yAxis.toFixed(1)}" x2="${x.toFixed(1)}" y2="${(yAxis + len).toFixed(1)}"/>` +
      `<text class="pub-ticklbl" x="${x.toFixed(1)}" y="${(yAxis + len + 12).toFixed(1)}" text-anchor="middle">${label}</text>`;
  }
  function yTick(xAxis, y, label, len = 4.5) {
    return `<line class="pub-tick" x1="${(xAxis - len).toFixed(1)}" y1="${y.toFixed(1)}" x2="${xAxis.toFixed(1)}" y2="${y.toFixed(1)}"/>` +
      `<text class="pub-ticklbl" x="${(xAxis - len - 4).toFixed(1)}" y="${(y + 3.4).toFixed(1)}" text-anchor="end">${label}</text>`;
  }

  /* 斜体 P 值 SVG tspan 排版 */
  function fmtPSvg(p, prefix = 'P') {
    if (p == null || !Number.isFinite(p)) return `<tspan class="pub-it">${prefix}</tspan> = —`;
    if (p < 0.0001) return `<tspan class="pub-it">${prefix}</tspan> &lt; 0.0001`;
    return `<tspan class="pub-it">${prefix}</tspan> = ${p.toFixed(4)}`;
  }

  /* 科学热图标准 Colorbar（水平） */
  function colorbar(x, y, w, h, kind, minLbl, midLbl, maxLbl, title) {
    const id = 'cb_' + kind + '_' + Math.round(x) + '_' + Math.round(y);
    let stops = '';
    if (kind === 'rdbu') {
      stops = `<stop offset="0%" stop-color="#2166AC"/><stop offset="25%" stop-color="#92C5DE"/><stop offset="50%" stop-color="#FFFFFF"/><stop offset="75%" stop-color="#F4A582"/><stop offset="100%" stop-color="#B2182B"/>`;
    } else if (kind === 'blues') {
      stops = `<stop offset="0%" stop-color="#F7FBFF"/><stop offset="50%" stop-color="#6BAED6"/><stop offset="100%" stop-color="#084594"/>`;
    } else {
      stops = `<stop offset="0%" stop-color="#FFF7EC"/><stop offset="40%" stop-color="#FED98E"/><stop offset="75%" stop-color="#D94801"/><stop offset="100%" stop-color="#99000D"/>`;
    }
    let s = `<defs><linearGradient id="${id}" x1="0%" y1="0%" x2="100%" y2="0%">${stops}</linearGradient></defs>`;
    if (title) s += `<text x="${x + w / 2}" y="${y - 4}" text-anchor="middle" font-size="8.8" font-weight="700" fill="#222222">${title}</text>`;
    s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${id})" stroke="#333333" stroke-width="0.6"/>`;
    s += `<text x="${x}" y="${y + h + 10}" text-anchor="start" font-size="8.5" fill="#333333">${minLbl}</text>`;
    if (midLbl !== '') s += `<text x="${x + w / 2}" y="${y + h + 10}" text-anchor="middle" font-size="8.5" fill="#333333">${midLbl}</text>`;
    s += `<text x="${x + w}" y="${y + h + 10}" text-anchor="end" font-size="8.5" fill="#333333">${maxLbl}</text>`;
    return s;
  }

  /* 300 DPI 高清 PNG 导出（将矢量 SVG 以 3× 分辨率光栅化，直接用于 Word / PPT / 顶刊初投） */
  function exportPng(selector, filename, scale = 3) {
    const el = document.querySelector(selector);
    if (!el) return;
    const vb = (el.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
    const w = (vb.length === 4 && vb[2] > 0) ? vb[2] : (el.clientWidth || 900);
    const h = (vb.length === 4 && vb[3] > 0) ? vb[3] : (el.clientHeight || 400);
    const clone = el.cloneNode(true);
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
    const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      canvas.toBlob(blob => {
        if (!blob) return;
        const a = document.createElement('a');
        const dlUrl = URL.createObjectURL(blob);
        a.href = dlUrl;
        a.download = filename || 'figure_300dpi.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(dlUrl), 4000);
      }, 'image/png');
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }

  root.PubTheme = {
    FONT_STACK,
    current,
    setTheme,
    listThemes,
    color,
    rdbu,
    ylorrd,
    blues,
    svgOpen,
    panelHeader,
    lAxes,
    xTick,
    yTick,
    fmtPSvg,
    colorbar,
    exportPng
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
