/*!
 * 前列腺癌随访与科研数据库 · 全景可视化引擎 (M3)
 * - 单患者四轨同轴临床驾驶舱（PSA + 睾酮 + 治疗泳道 + 影像/病理/事件）
 * - 检验 Sparklines 矩阵 + CTCAE 5.0 毒性热图 + 病理/转移/分子 OncoPrint
 * - MDT 多学科会诊一页纸视图 + 列表迷你 PSA Sparkline + 高清 SVG/PNG 导出
 * Copyright © 2026 张子众 (Zhang Zizhong)
 * SPDX-License-Identifier: Apache-2.0
 */
(function (root) {
  'use strict';

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const arr = v => Array.isArray(v) ? v : [];
  const msOf = iso => {
    if (!iso) return NaN;
    return Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z');
  };
  const isoOf = ms => {
    const d = new Date(ms);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  };
  const todayIso = () => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };

  /* 治疗大类配色（与松绿构成视觉规范统一）
     —— 药条里的药名是白色 9px 小字，底色必须够深才算可读。原先的浅色
     （支持用药 #8B9A93、合并症 #7C8B96、化疗 #C2662D）白字对比度只有
     2.4–3.1，几乎糊成一片。下面这组按「白字 + 0.82 透明度叠在 #fbfcfc」
     实测，最差也 ≥4.6:1（WCAG AA 4.5 门槛），见 commit 说明。 */
  const CAT_META = {
    adt:       { label: 'ADT 去势',   color: '#00543C' },  // 8.10 / 5.70
    arpi:      { label: 'ARPI 新内分', color: '#22406E' }, // 9.20 / 6.20
    endocrine: { label: '一代抗雄',   color: '#1F5A63' },  // 7.08 / 4.98
    chemo:     { label: '化疗',       color: '#8A3F12' },  // 6.81 / 4.97
    parp:      { label: 'PARP/靶向',  color: '#473869' },  // 9.18 / 6.17
    radionuclide: { label: '核素',    color: '#6E4218' },  // 7.73 / 5.40
    bone:      { label: '骨保护',     color: '#3F5D52' },  // 6.57 / 4.64
    support:   { label: '支持用药',   color: '#4C5B54' },  // 6.50 / 4.60
    other:     { label: '合并症用药', color: '#4A5862' }   // 6.59 / 4.66
  };

  /* 泳道顺序：肿瘤治疗 → 支持 → 合并症。合并症排最后，避免长期慢病用药
     与抗肿瘤治疗抢视觉焦点，但同样会画出来，医生不必去别处找。 */
  const LANE_ORDER = ['adt', 'arpi', 'endocrine', 'chemo', 'parp', 'radionuclide', 'bone', 'support', 'other'];
  /* 兼容历史/前端两套分类名：数据库里可能存 parpi / nuc（新版表单用），
     泳道用 parp / radionuclide（首版驾驶舱）。不归一化的话，
     奥拉帕利、氯化镭-223 这类药会整条失踪。 */
  const LANE_ALIAS = { parpi: 'parp', nuc: 'radionuclide' };
  const laneMedCat = m => {
    const c = String((m && m.category) || 'support').toLowerCase();
    return LANE_ALIAS[c] || c;
  };

  /* 单实例驾驶舱状态缓存 */
  const STATE = {
    pid: null,
    scale: 'auto', // 'auto' | 'linear' | 'log'
    showFit: true,
    preset: 'all', // 'all' | '1y' | '2y' | 'line' | 'local'
    winStart: null,
    winEnd: null,
    patient: null,
    assess: null,
    workspace: null
  };

  /* 会画进泳道的用药大类 = 上面的 LANE_ORDER（含合并症用药）。 */
  const LANE_MED_CATS = LANE_ORDER;

  function collectRange(p, w) {
    const all = [];       // 全部可画时间点：决定右端
    const clinic = [];    // 诊疗记录：决定左端（长期用药允许从窗口左边缘延伸进来）
    const pushAll = d => { const m = msOf(d); if (Number.isFinite(m)) all.push(m); };
    const pushClinic = d => { const m = msOf(d); if (Number.isFinite(m)) { all.push(m); clinic.push(m); } };
    pushClinic(p.date);
    pushClinic(p.surgDate);
    pushClinic(p.rtEndDate);
    arr(p.psa).forEach(x => pushClinic(x.date));
    arr(p.testo).forEach(x => pushClinic(x.date));
    arr(p.radiationRecords).forEach(r => { pushClinic(r.startDate); pushClinic(r.endDate || r.startDate); });
    arr(p.events).forEach(e => pushClinic(e.date));
    arr(p.outcomes).forEach(o => pushClinic(o.eventDate));
    arr(p.medications).forEach(m => {
      if (LANE_MED_CATS.indexOf(laneMedCat(m)) < 0) return;
      pushAll(m.startDate); pushAll(m.endDate || todayIso());
    });
    if (!all.length) {
      const now = msOf(todayIso());
      return { min: now - 180 * 86400000, max: now };
    }
    const max = Math.max(...all);
    /* 左端只认诊疗记录。长期用药（骨质疏松的阿仑膦酸钠、降压/降糖药）常比
       首次 PSA 早好几年，让它们决定左端就会在曲线之前空出一大截；这些药
       本来就该显示成「窗口开始前已在服用」，条形从左边框起画即可（绘制处
       已按 winStart 裁剪），开始日期在悬浮卡里仍看得到。 */
    const min = clinic.length ? Math.min(...clinic) : Math.min(...all);
    const pad = Math.max(15 * 86400000, (max - min) * 0.04);
    return { min: min - pad, max: max + pad };
  }

  function applyPresetRange(p, a, w, preset) {
    const full = collectRange(p, w);
    const now = msOf(todayIso());
    const DAY = 86400000;
    if (preset === '1y') return { start: Math.max(full.min, full.max - 365 * DAY), end: full.max };
    if (preset === '2y') return { start: Math.max(full.min, full.max - 730 * DAY), end: full.max };
    if (preset === 'line' && a && a.ctx && a.ctx.since) {
      const s = msOf(a.ctx.since);
      if (Number.isFinite(s)) return { start: s - 30 * DAY, end: Math.max(full.max, now) };
    }
    if (preset === 'local') {
      const s = (a && a.surgeryCtx && a.surgeryCtx.since) || (a && a.rtCtx && a.rtCtx.since) || p.surgDate || p.rtEndDate;
      const sm = msOf(s);
      if (Number.isFinite(sm)) return { start: sm - 15 * DAY, end: full.max };
    }
    return { start: full.min, end: full.max };
  }

  function effectiveScale(psas, mode) {
    if (mode === 'linear' || mode === 'log') return mode;
    const pos = psas.map(x => Number(x.val)).filter(v => v > 0);
    if (pos.length < 2) return 'linear';
    const ratio = Math.max(...pos) / Math.max(0.005, Math.min(...pos));
    return ratio >= 25 ? 'log' : 'linear';
  }

  function formatTicks(startMs, endMs) {
    const spanDays = (endMs - startMs) / 86400000;
    const ticks = [];
    const d0 = new Date(startMs);
    const stepMonths = spanDays > 1800 ? 12 : spanDays > 720 ? 6 : spanDays > 240 ? 3 : 1;
    let y = d0.getUTCFullYear();
    let m = Math.floor(d0.getUTCMonth() / stepMonths) * stepMonths;
    /* 轴首是「首个数据 - 4% 留白」，通常不落在整年刻度上。只按整年打刻度时
       左端会缺一个年份（2022-01 起轴，第一个标签却是 2023）。只要离下一个
       整年刻度还够远（>60 天，不会贴字），就在轴首补一个年份刻度。 */
    if (stepMonths >= 12 && Date.UTC(y, m, 1) < startMs && Date.UTC(y + 1, 0, 1) - startMs > 60 * 86400000) {
      ticks.push({ ms: startMs, label: String(y), major: true });
    }
    for (let guard = 0; guard < 80; guard++) {
      const t = Date.UTC(y, m, 1);
      if (t > endMs) break;
      if (t >= startMs) {
        const label = stepMonths >= 12 ? String(y) : (String(y).slice(2) + '-' + String(m + 1).padStart(2, '0'));
        ticks.push({ ms: t, label, major: m === 0 });
      }
      m += stepMonths;
      while (m >= 12) { m -= 12; y++; }
    }
    return ticks;
  }

  function buildCockpitSvg(p, a, w, opts) {
    const o = opts || {};
    const W = o.width || 920;
    const padL = 62, padR = 26;
    const plotW = W - padL - padR;

    const full = collectRange(p, w);
    const winStart = Number.isFinite(o.winStart) ? o.winStart : full.min;
    const winEnd = Number.isFinite(o.winEnd) && o.winEnd > winStart ? o.winEnd : full.max;
    const span = Math.max(86400000, winEnd - winStart);
    const xOf = ms => padL + ((ms - winStart) / span) * plotW;

    const psasAll = arr(p.psa).slice().sort((x, y) => String(x.date).localeCompare(String(y.date)));
    const psas = psasAll.filter(x => { const m = msOf(x.date); return m >= winStart && m <= winEnd; });
    const textosAll = arr(p.testo).slice().sort((x, y) => String(x.date).localeCompare(String(y.date)));
    const textos = textosAll.filter(x => { const m = msOf(x.date); return m >= winStart && m <= winEnd; });
    const meds = arr(p.medications);
    const rads = arr(p.radiationRecords);
    const todayMs = msOf(todayIso());

    /* 泳道分组（顺序与配色见模块顶部 LANE_ORDER / CAT_META） */
    const lanes = [];
    const hasLocal = !!(p.surgDate || (a && a.surgeryCtx && a.surgeryCtx.since) || rads.length);
    if (hasLocal) lanes.push({ key: '_local', label: '手术/放疗', color: '#1F4658', items: [] });
    for (const cat of LANE_ORDER) {
      const items = meds.filter(m => laneMedCat(m) === cat);
      if (items.length) lanes.push({ key: cat, label: (CAT_META[cat] || { label: cat }).label, color: (CAT_META[cat] || { color: '#607d8b' }).color, items });
    }

    /* 关键临床事件（病理/影像/结局/G3+ AE）—— 统一译为简洁中文标签并按类别分泳道 */
    const SPEC_CN = {
      biopsy: '穿刺', RP: '根治病理', TURP: '电切病理', metastasis: '转移活检', other: '病理'
    };
    const MOD_CN = {
      MRI: 'MRI', mpMRI: 'mpMRI', CT: 'CT', bone_scan: '骨扫描', 'PSMA-PET': 'PSMA PET',
      PSMA_PET: 'PSMA PET', PET: 'PET', US: '超声', Xray: 'X线'
    };
    const OUT_CN = {
      BCR: '生化复发', CRPC: '去势抵抗', metastasis: '转移确认', death: '死亡', lost: '失访'
    };
    const OUT_SUB_CN = {
      biochemical: 'PSA', post_rp: '术后', post_rt: '放疗后', persistence: '持续可测',
      nmCRPC: 'nmCRPC', mCRPC: 'mCRPC'
    };
    const markers = [];
    arr(p.pathologyReports).forEach(x => {
      const m = msOf(x.reportDate);
      if (m >= winStart && m <= winEnd) {
        const sp = SPEC_CN[x.specimenType] || x.specimenType || '病理';
        const gl = x.gleasonPrimary && x.gleasonSecondary ? (' ' + x.gleasonPrimary + '+' + x.gleasonSecondary) : (x.gleasonTotal ? (' G' + x.gleasonTotal) : '');
        const ptnm = x.ptnm ? (' ' + x.ptnm) : '';
        const shortLabel = sp + (gl || ptnm);
        const fullLabel = [sp, gl.trim() ? ('Gleason ' + gl.trim()) : '', x.ptnm || '', x.marginStatus === 'positive' ? '切缘阳性' : ''].filter(Boolean).join(' · ');
        markers.push({ ms: m, date: x.reportDate, kind: 'path', color: '#2A4E86', label: shortLabel, fullLabel });
      }
    });
    arr(p.imagingStudies).forEach(x => {
      const m = msOf(x.studyDate);
      if (m >= winStart && m <= winEnd) {
        const pd = x.recist === 'PD' || x.comparison === 'progress' || x.newLesion;
        const mod = MOD_CN[x.modality] || x.modality || '影像';
        const tag = pd ? ' 进展' : (x.recist ? (' ' + x.recist) : (x.pirads ? (' PI-RADS ' + x.pirads) : ''));
        const shortLabel = mod + tag;
        const fullLabel = [mod, x.region || '', x.recist ? ('RECIST ' + x.recist) : '', x.pirads ? ('PI-RADS ' + x.pirads) : '', x.metastaticSites ? ('转移:' + x.metastaticSites) : '', pd ? '提示进展/新灶' : ''].filter(Boolean).join(' · ');
        markers.push({ ms: m, date: x.studyDate, kind: 'img', color: pd ? '#A8443C' : '#2A7480', label: shortLabel, fullLabel });
      }
    });
    arr(p.outcomes).forEach(x => {
      const m = msOf(x.eventDate);
      if (m >= winStart && m <= winEnd) {
        const ot = OUT_CN[x.outcomeType] || x.outcomeType || '结局';
        const sub = x.subtype ? (OUT_SUB_CN[x.subtype] || x.subtype) : '';
        const shortLabel = sub && sub !== ot ? (ot + '·' + sub) : ot;
        const fullLabel = [ot, sub, x.basis ? ('依据:' + x.basis) : '', x.psaValue != null ? ('PSA ' + x.psaValue) : ''].filter(Boolean).join(' · ');
        markers.push({ ms: m, date: x.eventDate, kind: 'out', color: '#A8443C', label: shortLabel, fullLabel });
      }
    });
    arr(w && w.adverseEvents).filter(x => x.grade != null && x.grade >= 3 && (x.onsetDate || x.visitDate)).forEach(x => {
      const d = x.onsetDate || x.visitDate;
      const m = msOf(d);
      if (m >= winStart && m <= winEnd) {
        const shortLabel = 'G' + x.grade + ' ' + (x.termLabel || x.termCode);
        markers.push({ ms: m, date: d, kind: 'ae', color: '#8A4D0D', label: shortLabel, fullLabel: shortLabel });
      }
    });

    /* 将关键节点按临床类别拆分为独立子行（仅有数据的类别才占行） */
    const markerLaneDefs = [
      { kind: 'out', label: '临床结局' },
      { kind: 'path', label: '病理报告' },
      { kind: 'img', label: '影像检查' },
      { kind: 'ae', label: 'G3+毒性' }
    ];
    const markerLanes = markerLaneDefs
      .map(def => ({ ...def, items: markers.filter(m => m.kind === def.kind).sort((a, b) => a.ms - b.ms) }))
      .filter(l => l.items.length > 0);
    const mLaneH = 22;

    /* 四轨纵向坐标规划 */
    const t1Top = 26, t1H = 148;
    const t2Top = t1Top + t1H + 18, t2H = textosAll.length ? 86 : 36;
    const laneH = 22;
    const t3Top = t2Top + t2H + 18, t3H = Math.max(30, lanes.length * laneH + 10);
    const t4Top = t3Top + t3H + 22, t4H = Math.max(28, markerLanes.length * mLaneH + 8);
    const H = t4Top + t4H + 26;

    const ticks = formatTicks(winStart, winEnd);
    let svg = `<svg class="ck-svg" viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg" data-win-start="${winStart}" data-win-end="${winEnd}" data-pad-l="${padL}" data-plot-w="${plotW}" data-w="${W}" data-h="${H}">`;
    svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`;

    /* 公共纵向时间网格 */
    ticks.forEach(tk => {
      const x = xOf(tk.ms).toFixed(1);
      svg += `<line x1="${x}" y1="${t1Top}" x2="${x}" y2="${t4Top + t4H}" stroke="${tk.major ? '#d9e3df' : '#eef3f1'}" stroke-width="${tk.major ? 1.2 : 0.8}"/>`;
      svg += `<text x="${x}" y="${H - 8}" text-anchor="middle" font-size="10" fill="${tk.major ? '#2c443b' : '#7b8e87'}" font-weight="${tk.major ? 700 : 400}">${esc(tk.label)}</text>`;
    });

    /* ========== 轨道 1：PSA 动力学 ========== */
    const scale = effectiveScale(psas.length ? psas : psasAll, o.scale || STATE.scale);
    svg += `<rect x="${padL}" y="${t1Top}" width="${plotW}" height="${t1H}" fill="#fafdfb" stroke="#dfe8e4"/>`;
    svg += `<text x="${padL + 6}" y="${t1Top - 8}" font-size="11" font-weight="700" fill="#00694B">① 血清 PSA 动力学 (ng/mL · ${scale === 'log' ? '对数轴 Log₁₀' : '线性轴'})</text>`;

    const pVals = (psas.length ? psas : psasAll).map(x => Number(x.val)).filter(v => Number.isFinite(v) && v >= 0);
    const maxP = pVals.length ? Math.max(...pVals, 0.2) * 1.18 : 10;
    const minPos = pVals.filter(v => v > 0).length ? Math.min(...pVals.filter(v => v > 0), 0.01) : 0.01;
    const minLog = Math.log10(Math.max(0.005, minPos * 0.7));
    const maxLog = Math.log10(Math.max(maxP, 0.5));
    const yPsa = v => {
      const nv = Number(v);
      if (scale === 'log') {
        const lv = Math.log10(Math.max(0.005, nv > 0 ? nv : 0.005));
        const r = (lv - minLog) / Math.max(0.2, maxLog - minLog);
        return t1Top + (1 - Math.max(0, Math.min(1, r))) * (t1H - 18) + 9;
      }
      const r = Math.max(0, Math.min(1, nv / maxP));
      return t1Top + (1 - r) * (t1H - 18) + 9;
    };

    for (let i = 0; i <= 4; i++) {
      const y = t1Top + 9 + i * (t1H - 18) / 4;
      const tv = scale === 'log' ? Math.pow(10, maxLog - (maxLog - minLog) * i / 4) : maxP * (1 - i / 4);
      const txt = tv < 0.1 ? tv.toFixed(2) : tv < 10 ? tv.toFixed(1) : tv.toFixed(0);
      svg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="#edf2ef" stroke-dasharray="2,3"/>`;
      svg += `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#6b7e76">${txt}</text>`;
    }

    /* BCR / Phoenix 阈值参考线 */
    if (a && a.surgeryCtx) {
      const yb = yPsa(0.1);
      svg += `<line x1="${padL}" y1="${yb.toFixed(1)}" x2="${padL + plotW}" y2="${yb.toFixed(1)}" stroke="#C2662D" stroke-width="1" stroke-dasharray="5,3"/>`;
      svg += `<text x="${padL + plotW - 4}" y="${(yb - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#C2662D">RP 复发阈值 0.1</text>`;
    } else if (a && a.rtCtx && a.nadir != null) {
      const thr = a.nadir + 2;
      if (thr <= maxP * 1.1) {
        const yb = yPsa(thr);
        svg += `<line x1="${padL}" y1="${yb.toFixed(1)}" x2="${padL + plotW}" y2="${yb.toFixed(1)}" stroke="#C2662D" stroke-width="1" stroke-dasharray="5,3"/>`;
        svg += `<text x="${padL + plotW - 4}" y="${(yb - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#C2662D">Phoenix nadir+2 (${thr.toFixed(2)})</text>`;
      }
    }

    /* PSADT 拟合区间阴影 + 指数拟合曲线（支持全局评估与当前缩放窗口动态拟合，未达标时显式提示原因） */
    if (o.showFit !== false) {
      const globalFit = a && a.psadtFit;
      const winFit = (window.ClinicalCore && ClinicalCore.psadtFit) ? ClinicalCore.psadtFit(psas) : null;
      const isZoomed = STATE.preset !== 'all';
      const fit = isZoomed ? (winFit || globalFit) : (globalFit || winFit);
      const fromWindow = !!(fit && fit === winFit && (!globalFit || isZoomed));
      let drewFit = false;
      if (fit && fit.startDate && fit.endDate) {
        const f0 = Math.max(winStart, msOf(fit.startDate));
        const f1 = Math.min(winEnd, msOf(fit.endDate));
        if (f1 > f0) {
          drewFit = true;
          const fx0 = xOf(f0), fx1 = xOf(f1);
          svg += `<rect x="${fx0.toFixed(1)}" y="${t1Top}" width="${(fx1 - fx0).toFixed(1)}" height="${t1H}" fill="#00694B" opacity="0.065"/>`;
          const steps = 16;
          let pathD = '';
          const t0Ms = msOf(fit.t0);
          for (let k = 0; k <= steps; k++) {
            const tm = f0 + ((f1 - f0) * k) / steps;
            const months = (tm - t0Ms) / (30.4375 * 86400000);
            const pred = Math.exp(fit.intercept + fit.slope * months);
            pathD += (k ? 'L' : 'M') + xOf(tm).toFixed(1) + ',' + yPsa(pred).toFixed(1) + ' ';
          }
          svg += `<path d="${pathD}" fill="none" stroke="#A8443C" stroke-width="1.8" stroke-dasharray="4,3"/>`;
          const tag = (fromWindow ? '当前窗口 ' : '') + 'PSADT ' + fit.months.toFixed(1) + '月 (R²=' + fit.r2.toFixed(2) + ')';
          svg += `<text x="${Math.min(padL + plotW - 8, Math.max(padL + 160, fx1)).toFixed(1)}" y="${t1Top + 14}" text-anchor="end" font-size="10" font-weight="700" fill="#A8443C">${esc(tag)}</text>`;
        }
      }
      if (!drewFit) {
        const detPts = psas.filter(x => !x.belowLod && Number(x.val) > 0);
        let reason = '当前区间 PSA 呈平台/下降或 R²<0.7，未生成倍增线（可拖滑块框选上升段）';
        if (detPts.length < 3) reason = '可见区间实测 PSA 不足 3 次，无法拟合 PSADT';
        else if ((msOf(detPts[detPts.length - 1].date) - msOf(detPts[0].date)) < 90 * 86400000) reason = '可见区间跨度不足 3 个月，无法拟合 PSADT';
        const pillW = Math.min(plotW - 16, reason.length * 9.2 + 24);
        const pillX = padL + plotW - pillW - 6;
        svg += `<rect x="${pillX.toFixed(1)}" y="${t1Top + 5}" width="${pillW.toFixed(1)}" height="18" rx="3" fill="#fff7ec" stroke="#e4c38e" stroke-width="0.9"/>`;
        svg += `<text x="${(padL + plotW - 12).toFixed(1)}" y="${t1Top + 17}" text-anchor="end" font-size="9.5" fill="#8a5a18">${esc(reason)}</text>`;
      }
    }

    /* PSA 折线与节点（<LOD 用空心下三角 ▽ 清晰区分） */
    if (psas.length) {
      const lineD = psas.map((x, i) => (i ? 'L' : 'M') + xOf(msOf(x.date)).toFixed(1) + ',' + yPsa(x.val).toFixed(1)).join(' ');
      svg += `<path d="${lineD}" fill="none" stroke="#00694B" stroke-width="2.2" stroke-linejoin="round"/>`;
      let nadirRec = null;
      psas.forEach(x => { if (!nadirRec || Number(x.val) < Number(nadirRec.val)) nadirRec = x; });
      const dense = psas.length > 18;
      psas.forEach((x, i) => {
        const cx = xOf(msOf(x.date));
        const cy = yPsa(x.val);
        const isNadir = nadirRec && x === nadirRec && psas.length >= 3;
        if (x.belowLod) {
          svg += `<polygon points="${(cx - 4.2).toFixed(1)},${(cy - 3.2).toFixed(1)} ${(cx + 4.2).toFixed(1)},${(cy - 3.2).toFixed(1)} ${cx.toFixed(1)},${(cy + 4.5).toFixed(1)}" fill="#fff" stroke="#00694B" stroke-width="1.6"/>`;
        } else {
          svg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isNadir ? 4.8 : 3.5}" fill="${isNadir ? '#2A4E86' : '#00694B'}" stroke="#fff" stroke-width="1.5"/>`;
        }
        if (!dense || i === 0 || i === psas.length - 1 || isNadir || i % Math.ceil(psas.length / 10) === 0) {
          const vTxt = x.belowLod ? ('<' + (x.lod != null ? x.lod : x.val)) : String(x.val);
          svg += `<text x="${cx.toFixed(1)}" y="${(cy - 7).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="600" fill="${isNadir ? '#2A4E86' : '#183a2d'}">${esc(vTxt)}</text>`;
        }
      });
    } else {
      svg += `<text x="${padL + plotW / 2}" y="${t1Top + t1H / 2}" text-anchor="middle" font-size="11" fill="#8fa39b">当前时间窗内无 PSA 记录</text>`;
    }

    /* ========== 轨道 2：血清睾酮（严格同轴） ========== */
    const isAdtOrArpiMed = m => {
      if (!m) return false;
      const cat = String(m.category || '').toLowerCase();
      if (cat === 'adt' || cat === 'arpi') return true;
      return /戈舍瑞林|亮丙瑞林|曲普瑞林|地加瑞克|瑞卢戈利|诺雷得|抑那通|达菲林|阿比特龙|恩扎卢胺|阿帕他胺|达罗他胺|瑞维鲁胺|比卡鲁胺|氟他胺|去势/i.test(String(m.drug || ''));
    };
    const isOnCastrationAt = dateStr => {
      if (meds.some(m => isAdtOrArpiMed(m) && m.startDate && m.startDate <= dateStr && (!m.endDate || m.endDate >= dateStr))) return true;
      const adtStart = window.ClinicalCore && ClinicalCore.adtStartDateOf ? ClinicalCore.adtStartDateOf(p) : null;
      return !!(adtStart && dateStr >= adtStart);
    };
    const anyCastrateCtx = textos.some(x => isOnCastrationAt(x.date)) || !!(a && a.castration && a.castration.applicable);
    svg += `<rect x="${padL}" y="${t2Top}" width="${plotW}" height="${t2H}" fill="#fcfbfe" stroke="#e5e0ec"/>`;
    svg += `<text x="${padL + 6}" y="${t2Top - 5}" font-size="11" font-weight="700" fill="#5A4A87">② 血清睾酮 (ng/dL · ${anyCastrateCtx ? '绿区 &lt;50 去势水平 / 20 深度降酮' : '未行去势治疗，正常基线参考'})</text>`;
    if (textos.length) {
      const maxT = Math.max(80, ...textos.map(x => Number(x.val))) * 1.15;
      const yT = v => t2Top + (1 - Math.max(0, Math.min(1, Number(v) / maxT))) * (t2H - 14) + 7;
      const y50 = yT(50), y20 = yT(20);
      svg += `<rect x="${padL}" y="${y50.toFixed(1)}" width="${plotW}" height="${Math.max(1, t2Top + t2H - y50).toFixed(1)}" fill="#00875A" opacity="0.07"/>`;
      svg += `<line x1="${padL}" y1="${y50.toFixed(1)}" x2="${padL + plotW}" y2="${y50.toFixed(1)}" stroke="#B58900" stroke-width="1" stroke-dasharray="4,3"/>`;
      svg += `<text x="${padL - 6}" y="${(y50 + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#B58900">50</text>`;
      svg += `<line x1="${padL}" y1="${y20.toFixed(1)}" x2="${padL + plotW}" y2="${y20.toFixed(1)}" stroke="#00875A" stroke-width="0.9" stroke-dasharray="2,3"/>`;
      svg += `<text x="${padL - 6}" y="${(y20 + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#00875A">20</text>`;
      const td = textos.map((x, i) => (i ? 'L' : 'M') + xOf(msOf(x.date)).toFixed(1) + ',' + yT(x.val).toFixed(1)).join(' ');
      svg += `<path d="${td}" fill="none" stroke="#5A4A87" stroke-width="1.9"/>`;
      textos.forEach((x, i) => {
        const cx = xOf(msOf(x.date)), cy = yT(x.val);
        const hi = Number(x.val) >= 50 && isOnCastrationAt(x.date);
        if (hi) svg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7" fill="none" stroke="#A8443C" stroke-width="1.4" opacity="0.7"/>`;
        svg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.4" fill="${hi ? '#A8443C' : '#5A4A87'}" stroke="#fff" stroke-width="1.2"/>`;
        if (textos.length <= 14 || i === 0 || i === textos.length - 1 || hi) {
          svg += `<text x="${cx.toFixed(1)}" y="${(cy - 6).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="600" fill="${hi ? '#A8443C' : '#5A4A87'}">${x.val}</text>`;
        }
      });
    } else {
      svg += `<text x="${padL + plotW / 2}" y="${t2Top + t2H / 2 + 4}" text-anchor="middle" font-size="10.5" fill="#9a93a6">当前时间窗内无睾酮记录</text>`;
    }

    /* ========== 轨道 3：治疗与用药泳道（严格同轴） ========== */
    svg += `<rect x="${padL}" y="${t3Top}" width="${plotW}" height="${t3H}" fill="#fbfcfc" stroke="#dfe8e4"/>`;
    svg += `<text x="${padL + 6}" y="${t3Top - 5}" font-size="11" font-weight="700" fill="#1F4658">③ 治疗与用药泳道（手术/放疗里程碑 + 系统用药周期）</text>`;
    if (lanes.length) {
      lanes.forEach((lane, idx) => {
        const ry = t3Top + 5 + idx * laneH;
        svg += `<text x="${padL - 6}" y="${ry + 13}" text-anchor="end" font-size="9.5" fill="#4c645c" font-weight="600">${esc(lane.label)}</text>`;
        svg += `<line x1="${padL}" y1="${ry + laneH}" x2="${padL + plotW}" y2="${ry + laneH}" stroke="#f0f4f2"/>`;
        if (lane.key === '_local') {
          const sd = (a && a.surgeryCtx && a.surgeryCtx.since) || p.surgDate;
          const visibleRads = rads.map(r => {
            const r0 = Math.max(winStart, msOf(r.startDate));
            const r1 = Math.min(winEnd, msOf(r.endDate || r.startDate) + 7 * 86400000);
            if (r1 < winStart || r0 > winEnd) return null;
            const x0 = xOf(r0), x1 = Math.max(x0 + 8, xOf(r1));
            return { r, x0, x1 };
          }).filter(Boolean);
          let localRightUsed = -Infinity;
          if (sd) {
            const sm = msOf(sd);
            if (sm >= winStart && sm <= winEnd) {
              const sx = xOf(sm);
              const blockedRight = visibleRads.some(vr => vr.x0 >= sx - 4 && vr.x0 <= sx + 120);
              const rpLbl = blockedRight ? 'RP' : ('RP 根治术 (' + sd + ')');
              svg += `<g><title>RP 根治术 (${esc(sd)})</title>`;
              svg += `<polygon points="${sx.toFixed(1)},${ry + 2} ${(sx + 6).toFixed(1)},${ry + 9} ${sx.toFixed(1)},${ry + 16} ${(sx - 6).toFixed(1)},${ry + 9}" fill="#2A4E86"/>`;
              if (blockedRight && sx - 32 > padL) {
                svg += `<text x="${(sx - 8).toFixed(1)}" y="${ry + 13}" text-anchor="end" font-size="9" font-weight="700" fill="#2A4E86">${esc(rpLbl)}</text>`;
                localRightUsed = sx + 8;
              } else {
                svg += `<text x="${(sx + 8).toFixed(1)}" y="${ry + 13}" font-size="9.5" font-weight="700" fill="#2A4E86">${esc(rpLbl)}</text>`;
                localRightUsed = sx + 8 + (blockedRight ? 20 : 112);
              }
              svg += `</g>`;
            }
          }
          visibleRads.forEach(({ r, x0, x1 }) => {
            const rtTxt = (r.rtType || 'RT') + (r.doseGy ? ' ' + r.doseGy + 'Gy' : '');
            svg += `<g><title>${esc(rtTxt + ' · ' + (r.startDate || '') + (r.endDate ? ' → ' + r.endDate : ''))}</title>`;
            svg += `<rect x="${x0.toFixed(1)}" y="${ry + 3}" width="${(x1 - x0).toFixed(1)}" height="12" rx="2" fill="#5A4A87" opacity="0.88"/>`;
            if (x1 + 4 >= localRightUsed) {
              svg += `<text x="${(x1 + 4).toFixed(1)}" y="${ry + 13}" font-size="9" fill="#5A4A87" font-weight="600">${esc(rtTxt)}</text>`;
              localRightUsed = x1 + 4 + rtTxt.length * 6.5 + 8;
            }
            svg += `</g>`;
          });
        } else {
          lane.items.forEach(m => {
            const m0 = msOf(m.startDate);
            const m1 = msOf(m.endDate || todayIso());
            if (!Number.isFinite(m0) || m1 < winStart || m0 > winEnd) return;
            const c0 = Math.max(winStart, m0);
            const c1 = Math.min(winEnd, Math.max(m1, m0 + 3 * 86400000));
            const x0 = xOf(c0), bw = Math.max(5, xOf(c1) - x0);
            svg += `<rect x="${x0.toFixed(1)}" y="${ry + 3}" width="${bw.toFixed(1)}" height="13" rx="2" fill="${lane.color}" opacity="${m.endDate ? '0.82' : '0.96'}"/>`;
            if (!m.endDate && m1 <= winEnd) {
              svg += `<polygon points="${(x0 + bw).toFixed(1)},${ry + 3} ${(x0 + bw + 5).toFixed(1)},${ry + 9.5} ${(x0 + bw).toFixed(1)},${ry + 16}" fill="${lane.color}"/>`;
            }
            if (bw >= 34) {
              const maxCh = Math.max(2, Math.floor((bw - 8) / 9));
              const txt = String(m.drug || '').slice(0, maxCh) + (String(m.drug || '').length > maxCh ? '…' : '');
              svg += `<text x="${(x0 + 4).toFixed(1)}" y="${ry + 13}" font-size="9" fill="#fff" font-weight="600">${esc(txt)}</text>`;
            }
          });
        }
      });
    } else {
      svg += `<text x="${padL + plotW / 2}" y="${t3Top + 19}" text-anchor="middle" font-size="10.5" fill="#8fa39b">暂无用药或局部治疗记录</text>`;
    }

    /* ========== 轨道 4：关键临床节点（按 结局 / 病理 / 影像 / G3+毒性 独立分行 + 严格防重叠中文标注） ========== */
    svg += `<rect x="${padL}" y="${t4Top}" width="${plotW}" height="${t4H}" fill="#f8faf9" stroke="#dfe8e4"/>`;
    svg += `<text x="${padL + 6}" y="${t4Top - 6}" font-size="11" font-weight="700" fill="#2A4E86">④ 关键临床节点（病理 · 影像 · 结局 · G3+毒性，悬停查看完整详情）</text>`;
    const estWidth = str => Array.from(String(str || '')).reduce((s, ch) => s + (/[\u4e00-\u9fa5]/.test(ch) ? 10.4 : 6.0), 0);
    if (markerLanes.length) {
      markerLanes.forEach((ml, lIdx) => {
        const ry = t4Top + 4 + lIdx * mLaneH;
        const cy = ry + mLaneH / 2;
        svg += `<text x="${padL - 6}" y="${(cy + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#4c645c" font-weight="600">${esc(ml.label)}</text>`;
        if (lIdx > 0) svg += `<line x1="${padL}" y1="${ry}" x2="${padL + plotW}" y2="${ry}" stroke="#e8efec"/>`;
        let lastLabelRight = padL - 2;
        ml.items.forEach((mk, mIdx) => {
          const mx = xOf(mk.ms);
          const nextMx = mIdx + 1 < ml.items.length ? xOf(ml.items[mIdx + 1].ms) : Infinity;
          svg += `<line x1="${mx.toFixed(1)}" y1="${t1Top}" x2="${mx.toFixed(1)}" y2="${t4Top}" stroke="${mk.color}" stroke-width="0.7" stroke-dasharray="2,4" opacity="0.28"/>`;
          svg += `<g><title>${esc(mk.date + ' · ' + (mk.fullLabel || mk.label))}</title>`;
          if (mk.kind === 'out') {
            svg += `<circle cx="${mx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.4" fill="${mk.color}" stroke="#fff" stroke-width="1.2"/>`;
          } else if (mk.kind === 'path') {
            svg += `<polygon points="${mx.toFixed(1)},${(cy - 4.5).toFixed(1)} ${(mx + 4.3).toFixed(1)},${(cy + 3.5).toFixed(1)} ${(mx - 4.3).toFixed(1)},${(cy + 3.5).toFixed(1)}" fill="${mk.color}"/>`;
          } else {
            svg += `<rect x="${(mx - 3.5).toFixed(1)}" y="${(cy - 3.5).toFixed(1)}" width="7" height="7" transform="rotate(45 ${mx.toFixed(1)} ${cy.toFixed(1)})" fill="${mk.color}"/>`;
          }
          const lbl = mk.label;
          const lw = estWidth(lbl);
          const rightSpace = (padL + plotW - 6) - (mx + 7);
          const nextCrowded = (nextMx - mx) < (lw + 14);
          const canFlipLeft = (mx - 7 - lw) >= Math.max(padL + 2, lastLabelRight + 8);
          const flipLeft = (rightSpace < lw || nextCrowded) && canFlipLeft;
          const lx = flipLeft ? (mx - 7) : (mx + 7);
          const boxLeft = flipLeft ? (mx - 7 - lw) : (mx + 7);
          const boxRight = flipLeft ? (mx - 7) : (mx + 7 + lw);
          const fitsRight = !flipLeft && rightSpace >= lw && boxLeft >= lastLabelRight + 8;
          if (flipLeft || fitsRight) {
            svg += `<text x="${lx.toFixed(1)}" y="${(cy + 3.2).toFixed(1)}" text-anchor="${flipLeft ? 'end' : 'start'}" font-size="9" fill="${mk.color}" font-weight="600">${esc(lbl)}</text>`;
            lastLabelRight = Math.max(lastLabelRight, Math.max(mx + 6, boxRight));
          } else {
            lastLabelRight = Math.max(lastLabelRight, mx + 6);
          }
          svg += `</g>`;
        });
      });
    } else {
      svg += `<text x="${padL + plotW / 2}" y="${t4Top + 18}" text-anchor="middle" font-size="10.5" fill="#8fa39b">当前时间窗内无病理/影像/结局节点</text>`;
    }

    /* 交互十字准星占位线 + 透明命中层 */
    svg += `<line class="ck-crosshair" x1="0" y1="${t1Top}" x2="0" y2="${t4Top + t4H}" stroke="#00694B" stroke-width="1.1" stroke-dasharray="3,2" style="display:none;pointer-events:none"/>`;
    svg += `<rect class="ck-hit" x="${padL}" y="${t1Top}" width="${plotW}" height="${t4Top + t4H - t1Top}" fill="transparent" style="cursor:crosshair"/>`;
    svg += `</svg>`;
    return { svg, winStart, winEnd, fullMin: full.min, fullMax: full.max, markers };
  }

  /* 供总览页渲染四轨同轴驾驶舱 */
  function renderCockpit(p, a, w) {
    if (!p) return '';
    if (STATE.pid !== p.id) {
      STATE.pid = p.id;
      STATE.preset = 'all';
      STATE.winStart = null;
      STATE.winEnd = null;
      STATE.markers = [];
    }
    STATE.patient = p;
    STATE.assess = a;
    STATE.workspace = w;
    let built;
    try {
      const rng = STATE.winStart != null ? { start: STATE.winStart, end: STATE.winEnd } : applyPresetRange(p, a, w, STATE.preset);
      built = buildCockpitSvg(p, a, w, { winStart: rng.start, winEnd: rng.end, scale: STATE.scale, showFit: STATE.showFit });
      STATE.winStart = built.winStart;
      STATE.winEnd = built.winEnd;
      STATE.markers = built.markers || [];
    } catch (e) {
      return `<section class="ws2-card ck-card" id="ws2CockpitCard"><div class="ws2-card-h">全景同轴临床驾驶舱</div><div class="ws2-empty">驾驶舱渲染异常：${esc(e.message)}</div></section>`;
    }

    const fullSpan = Math.max(1, built.fullMax - built.fullMin);
    const pStart = Math.max(0, Math.min(95, Math.round(((built.winStart - built.fullMin) / fullSpan) * 100)));
    const pEnd = Math.max(5, Math.min(100, Math.round(((built.winEnd - built.fullMin) / fullSpan) * 100)));

    const btn = (k, lbl) => `<button type="button" class="ck-btn${STATE.preset === k ? ' active' : ''}" data-ck-preset="${k}" onclick="ChartsCockpit.setPreset('${k}')">${lbl}</button>`;
    const sBtn = (k, lbl) => `<button type="button" class="ck-btn${STATE.scale === k ? ' active' : ''}" data-ck-scale="${k}" onclick="ChartsCockpit.setScale('${k}')">${lbl}</button>`;

    return `<section class="ws2-card ck-card" id="ws2CockpitCard">
      <div class="ck-head">
        <div>
          <div class="ws2-card-h" style="margin:0">全景同轴临床驾驶舱 <span>PSA · 睾酮 · 治疗泳道 · 影像病理节点 严格时间对齐</span></div>
        </div>
        <div class="ck-toolbar">
          <div class="ck-group">${btn('all', '全部')}${btn('2y', '近2年')}${btn('1y', '近1年')}${btn('line', '当前线')}${btn('local', '术后/放疗后')}</div>
          <div class="ck-group">${sBtn('auto', '自动轴')}${sBtn('linear', '线性')}${sBtn('log', '对数 Log')}</div>
          <button type="button" class="ck-btn${STATE.showFit ? ' active' : ''}" id="ckFitBtn" onclick="ChartsCockpit.toggleFit()">PSADT拟合</button>
          <button type="button" class="ck-btn" onclick="ChartsCockpit.exportSvg()" title="导出高清矢量图用于汇报或论文">⬇ SVG</button>
          <button type="button" class="ck-btn" onclick="window.Workspace && Workspace.openMdt ? Workspace.openMdt() : ChartsCockpit.openMdt()" title="打开 MDT 多学科会诊一页纸视图">🖥 MDT视图</button>
        </div>
      </div>
      <div class="ck-stage" id="ckStage">
        ${built.svg}
        <div class="ck-hud" id="ckHud" style="display:none"></div>
      </div>
      <div class="ck-brush-row">
        <span class="ck-brush-lbl" id="ckBrushStart">${esc(isoOf(built.winStart))}</span>
        <div class="ck-brush-sliders">
          <input type="range" id="ckRangeStart" min="0" max="95" value="${pStart}" oninput="ChartsCockpit.setBrush(this.value, null)" title="调整窗口起点">
          <input type="range" id="ckRangeEnd" min="5" max="100" value="${pEnd}" oninput="ChartsCockpit.setBrush(null, this.value)" title="调整窗口终点">
        </div>
        <span class="ck-brush-lbl" id="ckBrushEnd">${esc(isoOf(built.winEnd))}</span>
      </div>
      <div class="ck-legend">
        <span><i>●</i> PSA实测</span><span><i>▽</i> &lt;LOD低于下限</span><span><i style="color:#2A4E86">●</i> Nadir谷底</span>
        <span><i style="color:#A8443C">○</i> 去势期睾酮突破≥50</span><span><i style="color:#2A4E86">▲</i> 病理</span><span><i style="color:#2A7480">◆</i> 影像</span><span><i style="color:#A8443C">●</i> 结局</span>
        <span style="margin-left:auto;color:#6c827a">悬停图表查看同时间点临床切片</span>
      </div>
    </section>`;
  }

  function bindCockpitEvents() {
    const stage = document.getElementById('ckStage');
    if (!stage) return;
    const svg = stage.querySelector('.ck-svg');
    const hit = stage.querySelector('.ck-hit');
    const line = stage.querySelector('.ck-crosshair');
    const hud = document.getElementById('ckHud');
    if (!svg || !hit || !line || !hud) return;

    const winStart = Number(svg.dataset.winStart);
    const winEnd = Number(svg.dataset.winEnd);
    const padL = Number(svg.dataset.padL);
    const plotW = Number(svg.dataset.plotW);
    const svgW = Number(svg.dataset.w);

    const onMove = ev => {
      const rect = svg.getBoundingClientRect();
      const relX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * svgW;
      const clampedX = Math.max(padL, Math.min(padL + plotW, relX));
      const ratio = (clampedX - padL) / plotW;
      const curMs = winStart + ratio * (winEnd - winStart);
      const curIso = isoOf(curMs);
      line.setAttribute('x1', clampedX.toFixed(1));
      line.setAttribute('x2', clampedX.toFixed(1));
      line.style.display = '';

      const p = STATE.patient;
      if (!p) return;
      const nearest = (list, key) => {
        let best = null, bestD = Infinity;
        for (const it of list) {
          const d = Math.abs(msOf(it[key]) - curMs);
          if (d < bestD) { bestD = d; best = it; }
        }
        return best;
      };
      const nPsa = nearest(arr(p.psa), 'date');
      const nTesto = nearest(arr(p.testo), 'date');
      const activeMeds = arr(p.medications).filter(m => m.startDate <= curIso && (!m.endDate || m.endDate >= curIso));
      const nearSpan = Math.max(30 * 86400000, (winEnd - winStart) * 0.035);
      const nearMarkers = arr(STATE.markers)
        .filter(mk => Math.abs(mk.ms - curMs) <= nearSpan)
        .sort((x, y) => Math.abs(x.ms - curMs) - Math.abs(y.ms - curMs))
        .slice(0, 4);
      const nearEvs = !nearMarkers.length
        ? arr(p.events).filter(e => Math.abs(msOf(e.date) - curMs) <= 21 * 86400000).slice(0, 3)
        : [];
      const markerHtml = nearMarkers.length
        ? nearMarkers.map(mk => `<div class="ck-hud-row"><b>${esc(mk.date)}：</b>${esc(mk.fullLabel || mk.label)}</div>`).join('')
        : (nearEvs.length ? `<div class="ck-hud-row"><b>附近节点：</b>${esc(nearEvs.map(e => e.date + ' ' + e.type).join('；'))}</div>` : '');

      hud.innerHTML = `<div class="ck-hud-date">${esc(curIso)}</div>` +
        `<div class="ck-hud-row"><b>最近 PSA：</b>${nPsa ? (nPsa.belowLod ? '&lt;' + (nPsa.lod ?? nPsa.val) : nPsa.val) + ' ng/mL (' + esc(nPsa.date) + ')' : '—'}</div>` +
        `<div class="ck-hud-row"><b>最近睾酮：</b>${nTesto ? nTesto.val + ' ng/dL (' + esc(nTesto.date) + (Number(nTesto.val) < 50 ? ' · 去势' : ' · 未去势') + ')' : '—'}</div>` +
        `<div class="ck-hud-row"><b>当时用药：</b>${activeMeds.length ? esc(activeMeds.map(m => m.drug).join(' + ')) : '无在用系统药物'}</div>` +
        markerHtml;
      hud.style.display = 'block';
      const leftPx = ev.clientX - rect.left;
      hud.style.left = (leftPx > rect.width * 0.58 ? Math.max(8, leftPx - 270) : Math.min(rect.width - 260, leftPx + 14)) + 'px';
      hud.style.top = '12px';
    };
    hit.addEventListener('mousemove', onMove);
    hit.addEventListener('mouseleave', () => { line.style.display = 'none'; hud.style.display = 'none'; });
  }

  function updateStageInPlace() {
    const stage = document.getElementById('ckStage');
    if (!stage || !STATE.patient) return;
    const built = buildCockpitSvg(STATE.patient, STATE.assess, STATE.workspace, {
      winStart: STATE.winStart, winEnd: STATE.winEnd, scale: STATE.scale, showFit: STATE.showFit
    });
    STATE.winStart = built.winStart;
    STATE.winEnd = built.winEnd;
    STATE.markers = built.markers || [];
    stage.innerHTML = built.svg + '<div class="ck-hud" id="ckHud" style="display:none"></div>';
    const fullSpan = Math.max(1, built.fullMax - built.fullMin);
    const pStart = Math.max(0, Math.min(95, Math.round(((built.winStart - built.fullMin) / fullSpan) * 100)));
    const pEnd = Math.max(5, Math.min(100, Math.round(((built.winEnd - built.fullMin) / fullSpan) * 100)));
    const bs = document.getElementById('ckBrushStart');
    const be = document.getElementById('ckBrushEnd');
    if (bs) bs.textContent = isoOf(built.winStart);
    if (be) be.textContent = isoOf(built.winEnd);
    const rs = document.getElementById('ckRangeStart');
    const re = document.getElementById('ckRangeEnd');
    if (rs && document.activeElement !== rs) rs.value = String(pStart);
    if (re && document.activeElement !== re) re.value = String(pEnd);
    const card = document.getElementById('ws2CockpitCard');
    if (card) {
      card.querySelectorAll('[data-ck-preset]').forEach(b => b.classList.toggle('active', b.dataset.ckPreset === STATE.preset));
      card.querySelectorAll('[data-ck-scale]').forEach(b => b.classList.toggle('active', b.dataset.ckScale === STATE.scale));
      const fb = document.getElementById('ckFitBtn');
      if (fb) fb.classList.toggle('active', !!STATE.showFit);
    }
    bindCockpitEvents();
  }

  function rerenderCockpit() {
    if (!STATE.patient) return;
    if (document.getElementById('ckStage')) {
      updateStageInPlace();
      return;
    }
    const card = document.getElementById('ws2CockpitCard');
    if (!card) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderCockpit(STATE.patient, STATE.assess, STATE.workspace);
    card.replaceWith(tmp.firstElementChild);
    bindCockpitEvents();
  }

  function setPreset(k) {
    if (!STATE.patient) return;
    STATE.preset = k;
    const r = applyPresetRange(STATE.patient, STATE.assess, STATE.workspace, k);
    STATE.winStart = r.start;
    STATE.winEnd = r.end;
    updateStageInPlace();
  }
  function setScale(s) { if (!STATE.patient) return; STATE.scale = s; updateStageInPlace(); }
  function toggleFit() { if (!STATE.patient) return; STATE.showFit = !STATE.showFit; updateStageInPlace(); }
  function setBrush(startPct, endPct) {
    if (!STATE.patient) return;
    const full = collectRange(STATE.patient, STATE.workspace);
    const span = Math.max(86400000, full.max - full.min);
    const curS = Math.round(((STATE.winStart - full.min) / span) * 100);
    const curE = Math.round(((STATE.winEnd - full.min) / span) * 100);
    let s = startPct != null ? Number(startPct) : curS;
    let e = endPct != null ? Number(endPct) : curE;
    if (e - s < 5) {
      if (startPct != null) s = Math.max(0, e - 5);
      else e = Math.min(100, s + 5);
    }
    STATE.preset = 'custom';
    STATE.winStart = full.min + (s / 100) * span;
    STATE.winEnd = full.min + (e / 100) * span;
    updateStageInPlace();
  }

  function exportSvg(selector, filename) {
    const el = document.querySelector(selector || '#ckStage svg');
    if (!el) return;
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.ck-crosshair,.ck-hit').forEach(n => n.remove());
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename || ((STATE.patient ? STATE.patient.id + '_' : '') + 'clinical_cockpit_' + todayIso() + '.svg');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* ========== 检验 Sparkline 矩阵（骨髓/肝功骨代谢/肾功代谢 + CTCAE 色标） ========== */
  const LAB_GROUPS = [
    {
      title: '骨髓功能', items: [
        { code: 'HB', label: '血红蛋白', unit: 'g/L', lo: 120, hi: 175, grade: v => v >= 120 ? 0 : v >= 100 ? 1 : v >= 80 ? 2 : 3 },
        { code: 'ANC', label: '中性粒细胞', unit: '×10⁹/L', lo: 2.0, hi: 7.0, grade: v => v >= 2.0 ? 0 : v >= 1.5 ? 1 : v >= 1.0 ? 2 : v >= 0.5 ? 3 : 4 },
        { code: 'WBC', label: '白细胞', unit: '×10⁹/L', lo: 4.0, hi: 10.0, grade: v => v >= 4.0 ? 0 : v >= 3.0 ? 1 : v >= 2.0 ? 2 : v >= 1.0 ? 3 : 4 },
        { code: 'PLT', label: '血小板', unit: '×10⁹/L', lo: 100, hi: 300, grade: v => v >= 100 ? 0 : v >= 75 ? 1 : v >= 50 ? 2 : v >= 25 ? 3 : 4 }
      ]
    },
    {
      title: '肝功与骨转移代谢', items: [
        { code: 'ALT', label: 'ALT', unit: 'U/L', lo: 0, hi: 40, grade: v => v <= 40 ? 0 : v <= 120 ? 1 : v <= 200 ? 2 : v <= 800 ? 3 : 4 },
        { code: 'AST', label: 'AST', unit: 'U/L', lo: 0, hi: 40, grade: v => v <= 40 ? 0 : v <= 120 ? 1 : v <= 200 ? 2 : v <= 800 ? 3 : 4 },
        { code: 'TBIL', label: '总胆红素', unit: 'μmol/L', lo: 0, hi: 21, grade: v => v <= 21 ? 0 : v <= 31.5 ? 1 : v <= 63 ? 2 : v <= 210 ? 3 : 4 },
        { code: 'ALP', label: 'ALP 碱性磷酸酶', unit: 'U/L', lo: 40, hi: 130 },
        { code: 'LDH', label: 'LDH 乳酸脱氢酶', unit: 'U/L', lo: 120, hi: 250 }
      ]
    },
    {
      title: '肾功与代谢', items: [
        { code: 'CREAT', label: '血肌酐', unit: 'μmol/L', lo: 53, hi: 106, grade: v => v <= 106 ? 0 : v <= 159 ? 1 : v <= 318 ? 2 : v <= 636 ? 3 : 4 },
        { code: 'EGFR', label: 'eGFR', unit: 'mL/min', lo: 60, hi: 130, grade: v => v >= 60 ? 0 : v >= 45 ? 1 : v >= 30 ? 2 : v >= 15 ? 3 : 4 },
        { code: 'CA', label: '血钙', unit: 'mmol/L', lo: 2.1, hi: 2.55 },
        { code: 'GLU', label: '空腹血糖', unit: 'mmol/L', lo: 3.9, hi: 6.1 }
      ]
    }
  ];

  function sparkSvg(vals, lo, hi, color) {
    const w = 128, h = 34, p = 4;
    if (!vals.length) return `<svg width="${w}" height="${h}"><line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="#e3ece8" stroke-dasharray="2,2"/></svg>`;
    const all = vals.concat(lo != null ? [lo] : [], hi != null ? [hi] : []);
    const min = Math.min(...all) * 0.92;
    const max = Math.max(...all) * 1.08 || 1;
    const yOf = v => p + (1 - (v - min) / Math.max(0.001, max - min)) * (h - p * 2);
    let band = '';
    if (lo != null && hi != null) {
      const yHi = yOf(hi), yLo = yOf(lo);
      band = `<rect x="0" y="${yHi.toFixed(1)}" width="${w}" height="${Math.max(1, yLo - yHi).toFixed(1)}" fill="#00875A" opacity="0.1"/>`;
    }
    const pts = vals.map((v, i) => [vals.length === 1 ? w / 2 : p + (i / (vals.length - 1)) * (w - p * 2), yOf(v), v]);
    const d = pts.map((pt, i) => (i ? 'L' : 'M') + pt[0].toFixed(1) + ',' + pt[1].toFixed(1)).join(' ');
    const dots = pts.map(([x, y, v]) => {
      const abn = (lo != null && v < lo) || (hi != null && v > hi);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${abn ? 2.6 : 1.8}" fill="${abn ? '#A8443C' : color}"/>`;
    }).join('');
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${band}${pts.length > 1 ? `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.6"/>` : ''}${dots}</svg>`;
  }

  function renderLabSparklines(p) {
    const labs = arr(p && p.labValues);
    if (!labs.length) return '';
    const byCode = new Map();
    labs.forEach(x => {
      const c = String(x.itemCode || '').toUpperCase();
      if (!byCode.has(c)) byCode.set(c, []);
      if (x.value != null && Number.isFinite(Number(x.value))) byCode.get(c).push(x);
    });
    const sections = LAB_GROUPS.map(grp => {
      const cards = grp.items.map(it => {
        const list = (byCode.get(it.code) || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
        if (!list.length) return '';
        const vals = list.slice(-12).map(x => Number(x.value));
        const last = list[list.length - 1];
        const prev = list.length > 1 ? Number(list[list.length - 2].value) : null;
        const lv = Number(last.value);
        const g = it.grade ? it.grade(lv) : null;
        const abn = (it.lo != null && lv < it.lo) || (it.hi != null && lv > it.hi);
        const delta = prev != null ? (lv > prev ? '↑' : lv < prev ? '↓' : '→') : '';
        const gBadge = g != null && g > 0 ? `<span class="ck-g-badge g${g}">G${g}</span>` : '';
        return `<div class="ck-spark-card${abn ? ' is-abn' : ''}">
          <div class="ck-spark-top"><b>${esc(it.label)}</b>${gBadge}</div>
          <div class="ck-spark-val"><strong>${lv}</strong> <span>${esc(last.unit || it.unit)} ${delta}</span></div>
          ${sparkSvg(vals, it.lo, it.hi, abn ? '#A8443C' : '#00694B')}
          <div class="ck-spark-meta">${esc(last.date)} · ${list.length}次 · 参考 ${it.lo}–${it.hi}</div>
        </div>`;
      }).filter(Boolean);
      if (!cards.length) return '';
      return `<div class="ck-lab-grp"><div class="ck-lab-grp-h">${esc(grp.title)}</div><div class="ck-spark-grid">${cards.join('')}</div></div>`;
    }).filter(Boolean);
    if (!sections.length) return '';
    return `<section class="ws2-card"><div class="ws2-card-h">核心化验趋势与器官毒性（CTCAE 5.0）<span>绿带为参考范围 · 红点为超限</span></div>${sections.join('')}</section>`;
  }

  /* ========== 不良事件（AE）CTCAE 热图矩阵 ========== */
  function renderAeHeatmap(w) {
    const aes = arr(w && w.adverseEvents);
    if (!aes.length) return '';
    const termsMap = new Map();
    const datesSet = new Set();
    aes.forEach(a => {
      const d = a.visitDate || a.onsetDate || '未注日期';
      datesSet.add(d);
      if (!termsMap.has(a.termCode)) termsMap.set(a.termCode, a.termLabel || a.termCode);
    });
    const dates = Array.from(datesSet).sort().slice(-12);
    const terms = Array.from(termsMap.entries());
    const lookup = new Map();
    aes.forEach(a => {
      const d = a.visitDate || a.onsetDate || '未注日期';
      const k = a.termCode + '|' + d;
      const cur = lookup.get(k);
      if (!cur || (a.grade != null && (cur.grade == null || a.grade > cur.grade))) lookup.set(k, a);
    });
    const actShort = { dose_reduce: '减', delay: '延', interrupt: '暂', stop: '停' };
    const head = '<tr><th>毒性术语</th>' + dates.map(d => `<th>${esc(d.slice(2))}</th>`).join('') + '</tr>';
    const body = terms.map(([code, label]) => {
      const cells = dates.map(d => {
        const a = lookup.get(code + '|' + d);
        if (!a || a.grade == null) return `<td class="hm-cell hm-na" title="未评估">—</td>`;
        const act = actShort[a.action] ? `<sup>${actShort[a.action]}</sup>` : '';
        return `<td class="hm-cell hm-g${Math.min(5, a.grade)}" title="${esc(label + ' · ' + d + ' · G' + a.grade + (a.management ? ' · ' + a.management : ''))}">G${a.grade}${act}</td>`;
      }).join('');
      return `<tr><td class="hm-term">${esc(label)}</td>${cells}</tr>`;
    }).join('');
    return `<section class="ws2-card"><div class="ws2-card-h">不良事件（AE）CTCAE 热图矩阵 <span>空=未评估 · G0=无 · 角标: 减/延/暂/停药</span></div>
      <div class="ws2-table-wrap"><table class="hm-table"><thead>${head}</thead><tbody>${body}</tbody></table></div></section>`;
  }

  /* ========== 诊断/转移/分子可视化增强卡片（OncoPrint + 转移负荷 + 病理针数） ========== */
  function renderDiagnosisVisuals(p, a, w) {
    const bio = window.ClinicalCore && ClinicalCore.pickBiopsyPathology ? ClinicalCore.pickBiopsyPathology(p) : null;
    const tb = window.ClinicalCore && ClinicalCore.tumorBurden ? ClinicalCore.tumorBurden(p) : { level: 'unknown', label: '未评估', basis: '' };
    const lat = window.ClinicalCore && ClinicalCore.latitudeHighRisk ? ClinicalCore.latitudeHighRisk(p) : { highRisk: null, label: '未评估', basis: '' };
    const ev = window.ClinicalCore && ClinicalCore.metastasisEvidence ? ClinicalCore.metastasisEvidence(p) : { sites: [] };

    /* 1. 穿刺针数与高危组织学微图 */
    let pathHtml = '<div class="ws2-muted">尚未录主要穿刺活检针数</div>';
    if (bio && bio.coresTotal) {
      const pos = bio.coresPositive || 0, tot = bio.coresTotal;
      const pct = Math.min(100, Math.round((pos / tot) * 1000) / 10);
      const dots = Array.from({ length: Math.min(24, tot) }, (_, i) => `<i class="ck-core ${i < pos ? 'pos' : 'neg'}"></i>`).join('');
      pathHtml = `<div class="ck-core-bar"><div class="ck-core-dots">${dots}</div><b>${pos}/${tot} 针阳性 (${pct}%)</b></div>`;
    }
    const allPaths = arr(p.pathologyReports);
    const histFlags = [
      ['IDC-P', allPaths.some(x => x.idcP === true)],
      ['筛状结构', allPaths.some(x => x.cribriform === true)],
      ['导管腺癌 DAC', allPaths.some(x => x.dac === true)],
      ['神经内分泌 NEPC', allPaths.some(x => x.nepc === true)],
      ['神经侵犯 PNI', allPaths.some(x => x.pni === true)]
    ].map(([lbl, on]) => `<span class="ck-hist-pill ${on ? 'on' : ''}">${lbl}${on ? ' +' : ''}</span>`).join('');

    /* 2. 转移负荷解剖分区图 */
    const sites = new Set(ev.sites || []);
    const hasN1 = /N1/i.test((p.clinicalStage || '') + ' ' + (p.pathologicStage || ''));
    const zone = (lbl, active, cls) => `<div class="ck-zone ${active ? 'active ' + cls : ''}"><b>${lbl}</b><span>${active ? '受累' : '无/未报'}</span></div>`;
    const metHtml = `<div class="ck-zones">
      ${zone('区域淋巴结 (N1)', hasN1, 'warn')}
      ${zone('远处淋巴结 (M1a)', sites.has('lymph_node'), 'warn')}
      ${zone('骨转移 (M1b)', sites.has('bone'), 'danger')}
      ${zone('内脏转移 (M1c)', sites.has('visceral'), 'danger')}
    </div>
    <div class="ck-burden-row">
      <span class="ck-burden-chip ${tb.level === 'high' ? 'danger' : tb.level === 'low' ? 'ok' : ''}">CHAARTED: ${esc(tb.label)}</span>
      <span class="ck-burden-chip ${lat.highRisk === true ? 'danger' : lat.highRisk === false ? 'ok' : ''}">LATITUDE: ${esc(lat.label)}</span>
    </div>`;

    /* 3. 分子与 IHC OncoPrint 条带 */
    const gens = arr(p.genomicTests);
    const ihcs = arr(p.ihcResults);
    const genesText = gens.map(g => g.genes || '').join(',').toUpperCase();
    const hrrPos = gens.some(g => g.hrrStatus === 'pathogenic');
    const msiH = gens.some(g => g.msiStatus === 'MSI-H');
    const tmbMax = gens.reduce((m, g) => g.tmbValue != null ? Math.max(m, Number(g.tmbValue)) : m, -1);
    const ihcHit = (mk, res) => ihcs.some(x => String(x.marker).toUpperCase() === mk && String(x.result).toLowerCase() === res);
    const tracks = [
      ['HRR/BRCA', hrrPos ? 'pos' : gens.length ? 'neg' : 'na', hrrPos ? '致病 (PARPi靶点)' : gens.length ? '阴性/VUS' : '未检'],
      ['MSI-H', msiH ? 'pos' : gens.some(g => g.msiStatus) ? 'neg' : 'na', msiH ? 'MSI-H (免疫靶点)' : gens.some(g => g.msiStatus) ? 'MSS' : '未检'],
      ['TMB', tmbMax >= 10 ? 'pos' : tmbMax >= 0 ? 'neg' : 'na', tmbMax >= 0 ? tmbMax + ' mut/Mb' : '未检'],
      ['PTEN', ihcHit('PTEN', 'lost') || gens.some(g => /loss|del|mut/i.test(g.ptenStatus || '')) ? 'loss' : (ihcs.some(x => x.marker === 'PTEN') ? 'neg' : 'na'), ihcHit('PTEN', 'lost') ? '缺失' : '—'],
      ['TP53/RB1', gens.some(g => /mut|loss|del/i.test((g.tp53Status || '') + (g.rb1Status || ''))) ? 'loss' : (gens.length ? 'neg' : 'na'), genesText.includes('TP53') || genesText.includes('RB1') ? '变异' : '—'],
      ['PSMA', ihcHit('PSMA', 'positive') || arr(p.imagingStudies).some(x => x.psmaPositive) ? 'pos' : 'na', arr(p.imagingStudies).some(x => x.psmaPositive) || ihcHit('PSMA', 'positive') ? '阳性 (Lu-177)' : '未评估'],
      ['NE标志物', ihcHit('SYN', 'positive') || ihcHit('CGA', 'positive') || ihcHit('CD56', 'positive') ? 'loss' : 'na', (ihcHit('SYN', 'positive') || ihcHit('CGA', 'positive')) ? '阳性' : '未检/阴']
    ];
    const oncoHtml = `<div class="ck-onco">${tracks.map(([k, st, val]) =>
      `<div class="ck-onco-cell st-${st}"><b>${k}</b><span>${esc(val)}</span></div>`).join('')}</div>`;

    return `<div class="ws2-grid2">
      <section class="ws2-card"><div class="ws2-card-h">穿刺病理与高危组织学</div>${pathHtml}<div class="ck-hist-row">${histFlags}</div></section>
      <section class="ws2-card"><div class="ws2-card-h">转移解剖负荷 · CHAARTED / LATITUDE</div>${metHtml}</section>
    </div>
    <section class="ws2-card"><div class="ws2-card-h">分子与免疫组化图谱（OncoPrint）<span>自动标注 PARPi / 免疫 / Lu-177 靶点提示</span></div>${oncoHtml}</section>`;
  }

  /* ========== MDT 多学科会诊一页纸投屏/打印视图 ========== */
  function openMdt(pIn, aIn, wIn) {
    const p = pIn || STATE.patient;
    const a = aIn || STATE.assess;
    const w = wIn || STATE.workspace;
    if (!p) return;
    const old = document.getElementById('mdtOverlay');
    if (old) old.remove();
    const built = buildCockpitSvg(p, a, w, { width: 960, scale: STATE.scale, showFit: true });
    const latestImgs = arr(p.imagingStudies).slice(-3).reverse();
    const cci = w && w.charlsonAuto;
    const html = `<div class="mdt-mask" id="mdtOverlay" role="dialog" aria-modal="true" onclick="if(event.target===this)this.remove()">
      <div class="mdt-sheet">
        <div class="mdt-top">
          <div>
            <div class="mdt-kicker">MDT 多学科会诊汇报单 · 前列腺癌专病库</div>
            <h2>${esc(p.name)} <span>${esc(p.id)} · ${p.age != null ? p.age + '岁' : '—'} · 确诊 ${esc(p.date || '—')} · ${esc(p.clinicalStage || p.stage || '分期未录')} / ${esc(p.pathologicStage || '—')}</span></h2>
          </div>
          <div class="mdt-actions no-print">
            <button type="button" class="btn btn-outline btn-sm" onclick="ChartsCockpit.exportSvg('#mdtCockpitBox svg','${esc(p.id)}_MDT.svg')">⬇ 导出图</button>
            <button type="button" class="btn btn-primary btn-sm" onclick="window.print()">🖨 打印 / 存PDF</button>
            <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('mdtOverlay').remove()">✕ 关闭</button>
          </div>
        </div>
        <div class="mdt-kpi-strip">
          <div><b>当前疾病状态</b><span class="tone-${a && a.warning ? a.warning.color : ''}">${esc((a && a.disease && a.disease.label) || '—')}</span></div>
          <div><b>CSCO 风险分层</b><span>${esc((a && a.strata && a.strata.strata) || '—')}</span></div>
          <div><b>去势状态</b><span>${esc((a && a.castration && a.castration.label) || '未评估')}</span></div>
          <div><b>PSADT / Nadir</b><span>${a && a.psadt != null ? a.psadt.toFixed(1) + '月' : '—'} / ${a && a.nadir != null ? a.nadir : '—'}</span></div>
          <div><b>ECOG / Charlson</b><span>${p.ecog != null ? 'ECOG ' + p.ecog : '—'} / ${cci && cci.acci != null ? 'aCCI ' + cci.acci : (p.charlson != null ? 'CCI ' + p.charlson : '—')}</span></div>
        </div>
        <div class="mdt-cockpit" id="mdtCockpitBox">${built.svg}</div>
        <div class="mdt-grid2">
          <div class="mdt-box">
            <h4>近期影像与转移演变</h4>
            ${latestImgs.length ? latestImgs.map(x => `<div class="mdt-item"><b>${esc(x.studyDate)} · ${esc(x.modality)}</b>：${esc([x.pirads ? 'PI-RADS ' + x.pirads : '', x.metastaticSites, x.lesionCount != null ? x.lesionCount + '灶' : '', x.recist ? 'RECIST ' + x.recist : '', x.notes].filter(Boolean).join(' · ') || '—')}</div>`).join('') : '<div class="ws2-muted">暂无影像记录</div>'}
          </div>
          <div class="mdt-box">
            <h4>本次 MDT 讨论焦点与拟定方案（会前可编辑后打印）</h4>
            <textarea class="mdt-notes" rows="4" placeholder="在此输入本次会诊拟讨论问题、影像复核意见及多学科决议…"></textarea>
          </div>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
  }

  /* ========== 患者列表 48×18 迷你 PSA 趋势火花线 ========== */
  function miniPsaSparkline(points) {
    const pts = arr(points);
    if (!pts.length) return '<span class="ws2-muted">—</span>';
    if (pts.length === 1) return `<span class="mini-spark-single">${pts[0].l ? '&lt;' : ''}${pts[0].v}</span>`;
    const vals = pts.map(x => Number(x.v)).filter(Number.isFinite);
    const min = Math.min(...vals), max = Math.max(...vals);
    const last = vals[vals.length - 1], prev = vals[vals.length - 2];
    const rising = last > prev && !pts[pts.length - 1].l && last >= 0.05;
    const color = rising ? '#A8443C' : (last < prev ? '#00694B' : '#2A4E86');
    const w = 54, h = 20, p = 2;
    const d = vals.map((v, i) => {
      const x = p + (i / (vals.length - 1)) * (w - p * 2);
      const y = max === min ? h / 2 : p + (1 - (v - min) / (max - min)) * (h - p * 2);
      return (i ? 'L' : 'M') + x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    const lx = w - p;
    const ly = max === min ? h / 2 : p + (1 - (last - min) / (max - min)) * (h - p * 2);
    return `<svg class="mini-psa-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" title="近 ${vals.length} 次 PSA 走势"><path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round"/><circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.2" fill="${color}"/></svg>`;
  }

  root.ChartsCockpit = {
    renderCockpit, bindCockpitEvents, setPreset, setScale, toggleFit, setBrush, exportSvg,
    renderLabSparklines, renderAeHeatmap, renderDiagnosisVisuals, openMdt, miniPsaSparkline
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
