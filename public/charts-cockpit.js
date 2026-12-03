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
      return `<section class="ws2-card ck-card" id="ws2CockpitCard"><div class="ws2-card-h">全景同轴临床时序图</div><div class="ws2-empty">图表渲染异常：${esc(e.message)}</div></section>`;
    }

    const fullSpan = Math.max(1, built.fullMax - built.fullMin);
    const pStart = Math.max(0, Math.min(95, Math.round(((built.winStart - built.fullMin) / fullSpan) * 100)));
    const pEnd = Math.max(5, Math.min(100, Math.round(((built.winEnd - built.fullMin) / fullSpan) * 100)));

    const btn = (k, lbl) => `<button type="button" class="ck-btn${STATE.preset === k ? ' active' : ''}" data-ck-preset="${k}" onclick="ChartsCockpit.setPreset('${k}')">${lbl}</button>`;
    const sBtn = (k, lbl) => `<button type="button" class="ck-btn${STATE.scale === k ? ' active' : ''}" data-ck-scale="${k}" onclick="ChartsCockpit.setScale('${k}')">${lbl}</button>`;

    return `<section class="ws2-card ck-card" id="ws2CockpitCard">
      <div class="ck-head">
        <div>
          <div class="ws2-card-h" style="margin:0">全景同轴临床时序图 <span>PSA · 睾酮 · 治疗泳道 · 影像病理节点 严格时间对齐</span></div>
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

  /* ========== 化验趋势总览（全部化验项目 · 分类 · 搜索 · 悬停读数） ==========
     数据只有一个来源：patient.labValues（结构化化验行）。
       - ≥2 次数值  → 折线趋势（小卡 Sparkline；点开大图，十字准星悬停显示日期与数值）
       - 仅 1 次数值 → 单值范围图（数值落在参考区间的位置），不硬画一条没有走势的线
       - 无数值（定性/文本结果）→ 结果时间线 + 结果分布
     参考区间优先取该条记录自带的 refRange（检验科报告），缺失时回退到内置通用区间。
     图形只用于展示，不改变任何临床判定口径。 */

  const LAB_META = {
    HB:   { label: '血红蛋白', unit: 'g/L', lo: 120, hi: 175, grade: v => v >= 120 ? 0 : v >= 100 ? 1 : v >= 80 ? 2 : 3 },
    ANC:  { label: '中性粒细胞', unit: '×10⁹/L', lo: 2.0, hi: 7.0, grade: v => v >= 2.0 ? 0 : v >= 1.5 ? 1 : v >= 1.0 ? 2 : v >= 0.5 ? 3 : 4 },
    WBC:  { label: '白细胞', unit: '×10⁹/L', lo: 4.0, hi: 10.0, grade: v => v >= 4.0 ? 0 : v >= 3.0 ? 1 : v >= 2.0 ? 2 : v >= 1.0 ? 3 : 4 },
    PLT:  { label: '血小板', unit: '×10⁹/L', lo: 100, hi: 300, grade: v => v >= 100 ? 0 : v >= 75 ? 1 : v >= 50 ? 2 : v >= 25 ? 3 : 4 },
    ALT:  { label: 'ALT', unit: 'U/L', lo: 0, hi: 40, grade: v => v <= 40 ? 0 : v <= 120 ? 1 : v <= 200 ? 2 : v <= 800 ? 3 : 4 },
    AST:  { label: 'AST', unit: 'U/L', lo: 0, hi: 40, grade: v => v <= 40 ? 0 : v <= 120 ? 1 : v <= 200 ? 2 : v <= 800 ? 3 : 4 },
    TBIL: { label: '总胆红素', unit: 'μmol/L', lo: 0, hi: 21, grade: v => v <= 21 ? 0 : v <= 31.5 ? 1 : v <= 63 ? 2 : v <= 210 ? 3 : 4 },
    ALP:  { label: 'ALP 碱性磷酸酶', unit: 'U/L' },
    LDH:  { label: 'LDH 乳酸脱氢酶', unit: 'U/L' },
    CREAT:{ label: '血肌酐', unit: 'μmol/L', lo: 53, hi: 106 },
    EGFR: { label: 'eGFR', unit: 'mL/min/1.73m²' },
    CA:   { label: '血钙', unit: 'mmol/L', lo: 2.1, hi: 2.55 },
    GLU:  { label: '空腹血糖', unit: 'mmol/L', lo: 3.9, hi: 6.1 },
    ALB:  { label: '白蛋白', unit: 'g/L' },
    GGT:  { label: 'GGT', unit: 'U/L' },
    K:    { label: '血钾', unit: 'mmol/L' },
    NA:   { label: '血钠', unit: 'mmol/L' },
    UREA: { label: '尿素', unit: 'mmol/L' },
    TC:   { label: '总胆固醇', unit: 'mmol/L' },
    TG:   { label: '甘油三酯', unit: 'mmol/L' },
    HDL:  { label: '高密度脂蛋白', unit: 'mmol/L' },
    LDL:  { label: '低密度脂蛋白', unit: 'mmol/L' },
    CEA:  { label: 'CEA', unit: 'ng/mL' },
    CGA:  { label: 'CGA', unit: 'ng/mL' },
    NSE:  { label: 'NSE', unit: 'ng/mL' },
    CTC:  { label: 'CTC', unit: '个/7.5mL' }
  };
  Object.keys(LAB_META).forEach(k => { LAB_META[k].code = k; });

  /* 分类摆放（按临床习惯排序；未收录项目进「其他化验」） */
  const LAB_CATEGORIES = [
    { key: 'cbc',       title: '血常规',           codes: ['HB', 'WBC', 'ANC', 'PLT'] },
    { key: 'liver',     title: '肝功能',           codes: ['ALT', 'AST', 'ALB', 'TBIL', 'GGT'] },
    { key: 'renal',     title: '肾功能与电解质',   codes: ['CREAT', 'UREA', 'EGFR', 'CA', 'K', 'NA'] },
    { key: 'metabolic', title: '血糖与血脂',       codes: ['GLU', 'TC', 'TG', 'HDL', 'LDL'] },
    { key: 'bone',      title: '骨转移与肿瘤负荷', codes: ['ALP', 'LDH'] },
    { key: 'tumor',     title: '肿瘤标志物',       codes: ['CEA', 'CGA', 'NSE', 'CTC'] },
    { key: 'other',     title: '其他化验',         codes: [] }
  ];
  const LAB_CAT_TITLE = {};
  const LAB_CAT_ORDER = {};
  LAB_CATEGORIES.forEach((c, i) => { LAB_CAT_TITLE[c.key] = c.title; LAB_CAT_ORDER[c.key] = i; });
  const LAB_CAT_OF = (() => {
    const m = {};
    LAB_CATEGORIES.forEach(c => c.codes.forEach(code => { m[code] = c.key; }));
    return m;
  })();

  /* 化验代码归一：历史数据、AI 采用、不同实验室导入可能写成 Cr/HGB/血肌酐 等，
     不归一就会出现「有数据但没出图」。只影响展示分组，不改库里的原始代码。 */
  const LAB_CODE_ALIAS = {
    CR: 'CREAT', SCR: 'CREAT', CREA: 'CREAT', CREATININE: 'CREAT',
    HGB: 'HB', HEMOGLOBIN: 'HB',
    NEUT: 'ANC', NEUTROPHIL: 'ANC',
    LEU: 'WBC',
    GPT: 'ALT', SGPT: 'ALT',
    GOT: 'AST', SGOT: 'AST',
    BILI: 'TBIL', TBL: 'TBIL',
    AKP: 'ALP',
    GFR: 'EGFR',
    BUN: 'UREA',
    CHOL: 'TC', CHOLESTEROL: 'TC',
    TRIG: 'TG',
    GLU_F: 'GLU', FPG: 'GLU', FBG: 'GLU'
  };
  const LAB_LABEL_ALIAS = {
    '肌酐': 'CREAT', '血肌酐': 'CREAT',
    '血红蛋白': 'HB', '血色素': 'HB',
    '白细胞': 'WBC', '白细胞计数': 'WBC',
    '中性粒细胞': 'ANC', '中性粒细胞绝对计数': 'ANC', '中性粒细胞绝对值': 'ANC', '中性粒细胞计数': 'ANC',
    '血小板': 'PLT', '血小板计数': 'PLT',
    '谷丙转氨酶': 'ALT', '丙氨酸氨基转移酶': 'ALT',
    '谷草转氨酶': 'AST', '天门冬氨酸氨基转移酶': 'AST',
    '总胆红素': 'TBIL', '胆红素': 'TBIL',
    '碱性磷酸酶': 'ALP',
    '乳酸脱氢酶': 'LDH',
    '肾小球滤过率': 'EGFR', '估算肾小球滤过率': 'EGFR',
    '血钙': 'CA', '钙': 'CA',
    '血糖': 'GLU', '空腹血糖': 'GLU',
    '白蛋白': 'ALB',
    'γ-谷氨酰转肽酶': 'GGT', '谷氨酰转肽酶': 'GGT', 'γ-GT': 'GGT',
    '血钾': 'K', '钾': 'K',
    '血钠': 'NA', '钠': 'NA',
    '尿素': 'UREA', '尿素氮': 'UREA',
    '总胆固醇': 'TC', '胆固醇': 'TC',
    '甘油三酯': 'TG',
    '高密度脂蛋白': 'HDL', '高密度脂蛋白胆固醇': 'HDL', 'HDL-C': 'HDL',
    '低密度脂蛋白': 'LDL', '低密度脂蛋白胆固醇': 'LDL', 'LDL-C': 'LDL',
    '癌胚抗原': 'CEA',
    '嗜铬粒蛋白A': 'CGA',
    '神经元特异性烯醇化酶': 'NSE',
    '循环肿瘤细胞': 'CTC'
  };

  let _labCanonSet = null;
  function normLabCode(x) {
    if (!_labCanonSet) {
      _labCanonSet = new Set(Object.keys(LAB_META));
    }
    const code = String((x && x.itemCode) || '').trim().toUpperCase();
    if (code && _labCanonSet.has(code)) return code;
    if (code && LAB_CODE_ALIAS[code]) return LAB_CODE_ALIAS[code];
    const label = String((x && (x.item || x.itemLabel)) || '').trim();
    if (label && LAB_LABEL_ALIAS[label]) return LAB_LABEL_ALIAS[label];
    return code;
  }

  function normUnit(u) {
    const s = String(u == null ? '' : u).trim();
    if (!s) return '';
    const k = s.toLowerCase().replace(/\s+/g, '');
    const fix = {
      'umol/l': 'μmol/L', 'μmol/l': 'μmol/L',
      '10^9/l': '×10⁹/L', '×10^9/l': '×10⁹/L', '10⁹/l': '×10⁹/L',
      '10^12/l': '×10¹²/L',
      'ml/min/1.73m2': 'mL/min/1.73m²',
      'g/l': 'g/L', 'u/l': 'U/L', 'mmol/l': 'mmol/L', 'ng/ml': 'ng/mL', 'nmol/l': 'nmol/L', 'pg/ml': 'pg/mL'
    };
    return fix[k] || s;
  }

  /* 解析检验科参考区间：支持 "40-130"、">1.0"、"<5.2"、全角波浪线等写法 */
  function parseRefRange(s) {
    const t = String(s == null ? '' : s).trim().replace(/[～〜~–—]/g, '-').replace(/[，,；;]/g, ' ');
    if (!t) return null;
    let m = t.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
    }
    m = t.match(/^[<≤]\s*=?\s*(\d+(?:\.\d+)?)$/);
    if (m) return { lo: null, hi: Number(m[1]) };
    m = t.match(/^[>≥]\s*=?\s*(\d+(?:\.\d+)?)$/);
    if (m) return { lo: Number(m[1]), hi: null };
    return null;
  }

  function rangeText(r) {
    if (!r) return '';
    if (r.lo != null && r.hi != null) return r.lo + '–' + r.hi;
    if (r.hi != null) return '≤' + r.hi;
    if (r.lo != null) return '≥' + r.lo;
    return '';
  }

  function fmtLabNum(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    const d = a >= 100 ? 0 : a >= 10 ? 1 : 2;
    return String(Number(n.toFixed(d)));
  }

  function niceScale(lo, hi, count) {
    if (!(hi > lo)) { const c = Number.isFinite(lo) ? lo : 0; lo = c - 1; hi = c + 1; }
    const raw = (hi - lo) / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
    return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
  }

  function decimalsOfStep(step) {
    for (let d = 0; d <= 3; d++) {
      const k = Math.pow(10, d);
      if (Math.abs(step * k - Math.round(step * k)) < 1e-6) return d;
    }
    return 3;
  }

  function fmtAxis(v, dec) {
    return Number(v).toFixed(dec);
  }

  function labTextOf(rec) {
    if (!rec) return '—';
    const v = rec.value;
    if (v != null && Number.isFinite(Number(v))) return fmtLabNum(Number(v));
    const parts = [rec.note, rec.flag].map(x => String(x == null ? '' : x).trim()).filter(Boolean);
    return parts.length ? parts[0] : '已记录';
  }

  function parseJsonAttr(s) {
    try {
      const v = JSON.parse(s || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }

  /* ---------------- 数据整理：把 lab_values 变成「项目 → 分类 → 图」 ---------------- */
  function buildLabSeries(p) {
    const labs = arr(p && p.labValues);
    if (!labs.length) return [];
    const byCode = new Map();
    labs.forEach(x => {
      const code = normLabCode(x);
      if (!code) return;
      let s = byCode.get(code);
      if (!s) { s = { code, points: [] }; byCode.set(code, s); }
      s.points.push(x);
    });
    const out = [];
    byCode.forEach(s => {
      s.points.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.id) || 0) - (Number(b.id) || 0));
      const meta = LAB_META[s.code] || null;
      const num = [];
      s.points.forEach(x => {
        const v = Number(x.value);
        if (x.value != null && Number.isFinite(v)) num.push({ rec: x, v });
      });
      const rawLabel = (() => {
        for (let i = s.points.length - 1; i >= 0; i--) {
          const l = String(s.points[i].item || s.points[i].itemLabel || '').trim();
          if (l) return l;
        }
        return '';
      })();
      let ref = null;
      for (let i = s.points.length - 1; i >= 0; i--) {
        const r = parseRefRange(s.points[i].refRange);
        if (r) { ref = r; break; }
      }
      if (!ref && meta && (meta.lo != null || meta.hi != null)) ref = { lo: meta.lo, hi: meta.hi };
      const lastNum = num.length ? num[num.length - 1] : null;
      const lastRec = lastNum ? lastNum.rec : (s.points[s.points.length - 1] || null);
      const unitRaw = (lastNum && lastNum.rec.unit) || (lastRec && lastRec.unit) || (meta && meta.unit) || '';
      out.push({
        code: s.code,
        label: (meta && meta.label) || rawLabel || s.code,
        unit: normUnit(unitRaw),
        meta,
        points: s.points,
        num,
        lastNum,
        lastRec,
        ref,
        kind: num.length >= 2 ? 'line' : num.length === 1 ? 'point' : 'text',
        category: LAB_CAT_OF[s.code] || 'other'
      });
    });
    out.sort((a, b) => {
      const ca = LAB_CAT_ORDER[a.category], cb = LAB_CAT_ORDER[b.category];
      if (ca !== cb) return ca - cb;
      const codes = (LAB_CATEGORIES[ca] || { codes: [] }).codes;
      const ia = codes.indexOf(a.code), ib = codes.indexOf(b.code);
      if (ia >= 0 || ib >= 0) { if (ia < 0) return 1; if (ib < 0) return -1; return ia - ib; }
      return String(a.label).localeCompare(String(b.label), 'zh-Hans-CN');
    });
    return out;
  }

  function refOfRec(series, rec) {
    const r = parseRefRange(rec && rec.refRange);
    if (r) return r;
    return series.ref || null;
  }

  function statusOf(series, rec, v) {
    const r = refOfRec(series, rec);
    if (r) {
      if (r.lo != null && v < r.lo) return 'low';
      if (r.hi != null && v > r.hi) return 'high';
      return 'normal';
    }
    const flag = String((rec && rec.flag) || '').toUpperCase();
    if (flag === 'H' || flag === 'HH' || flag === '高') return 'high';
    if (flag === 'L' || flag === 'LL' || flag === '低') return 'low';
    return 'normal';
  }

  function statusText(st) { return st === 'high' ? '偏高' : st === 'low' ? '偏低' : '正常'; }

  function gradeOf(series, v) {
    if (!series.meta || typeof series.meta.grade !== 'function') return null;
    try {
      const g = series.meta.grade(Number(v));
      return g == null ? null : Number(g);
    } catch (e) { return null; }
  }

  function refTextOf(series) {
    for (let i = series.points.length - 1; i >= 0; i--) {
      const raw = String(series.points[i].refRange || '').trim();
      if (raw) return raw.replace(/-/g, '–');
    }
    return rangeText(series.ref);
  }

  function searchTextOf(series) {
    const parts = [series.label, series.code, LAB_CAT_TITLE[series.category] || ''];
    Object.keys(LAB_LABEL_ALIAS).forEach(k => { if (LAB_LABEL_ALIAS[k] === series.code) parts.push(k); });
    Object.keys(LAB_CODE_ALIAS).forEach(k => { if (LAB_CODE_ALIAS[k] === series.code) parts.push(k); });
    series.points.forEach(x => {
      const l = String(x.item || x.itemLabel || '').trim();
      if (l) parts.push(l);
    });
    return Array.from(new Set(parts.filter(Boolean))).join(' ').toLowerCase();
  }

  /* ---------------- 图元：折线火花线 / 单值范围条 / 定性结果分布 ---------------- */
  function sparkLineSvg(values, series, w, h, withBand) {
    const W = w || 128, H = h || 34, P = 4;
    if (!values.length) return `<svg width="${W}" height="${H}"></svg>`;
    let lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
    const ref = series.ref;
    if (ref && ref.lo != null) lo = Math.min(lo, ref.lo);
    if (ref && ref.hi != null) hi = Math.max(hi, ref.hi);
    const min = lo - (hi - lo) * 0.08 || lo * 0.92;
    const max = hi + (hi - lo) * 0.08 || hi * 1.08;
    const yOf = v => P + (1 - (v - min) / Math.max(0.0001, max - min)) * (H - P * 2);
    const xOf = i => values.length === 1 ? W / 2 : P + (i / (values.length - 1)) * (W - P * 2);
    let band = '';
    if (withBand !== false && ref && ref.lo != null && ref.hi != null) {
      const yHi = yOf(ref.hi), yLo = yOf(ref.lo);
      band = `<rect x="0" y="${yHi.toFixed(1)}" width="${W}" height="${Math.max(1, yLo - yHi).toFixed(1)}" fill="#00875A" opacity="0.1"/>`;
    }
    const stLast = statusOf(series, series.num[series.num.length - 1].rec, values[values.length - 1]);
    const lineColor = stLast === 'normal' ? '#00694B' : '#A8443C';
    const pts = values.map((v, i) => [xOf(i), yOf(v), v]);
    const d = pts.map((pt, i) => (i ? 'L' : 'M') + pt[0].toFixed(1) + ',' + pt[1].toFixed(1)).join(' ');
    const dots = pts.map((pt, i) => {
      const rec = series.num[series.num.length - values.length + i].rec;
      const abn = statusOf(series, rec, pt[2]) !== 'normal';
      return `<circle cx="${pt[0].toFixed(1)}" cy="${pt[1].toFixed(1)}" r="${abn ? 2.6 : 1.8}" fill="${abn ? '#A8443C' : lineColor}"/>`;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="ck-spark-svg-el">${band}${values.length > 1 ? `<path d="${d}" fill="none" stroke="${lineColor}" stroke-width="1.6"/>` : ''}${dots}</svg>`;
  }

  /* 单值范围图：数值在参考区间中的位置（横向轨道 + 参考带 + 位置标记） */
  function bulletSvg(series, w, h, showLabels) {
    const W = w || 128, H = h || 34;
    const v = series.lastNum.v;
    const ref = series.ref || {};
    let lo = v, hi = v;
    if (ref.lo != null) { lo = Math.min(lo, ref.lo); hi = Math.max(hi, ref.lo); }
    if (ref.hi != null) { lo = Math.min(lo, ref.hi); hi = Math.max(hi, ref.hi); }
    if (hi === lo) { lo = v * 0.85; hi = v * 1.15; if (hi === lo) { lo = 0; hi = v * 2 || 1; } }
    const span = hi - lo;
    lo -= span * 0.1; hi += span * 0.1;
    const ML = showLabels ? 8 : 4, MR = showLabels ? 8 : 4;
    const xOf = val => ML + ((val - lo) / Math.max(0.0001, hi - lo)) * (W - ML - MR);
    const trackY = showLabels ? H * 0.52 : H / 2 - 4;
    const trackH = showLabels ? 8 : 8;
    let band = '';
    if (ref.lo != null && ref.hi != null) {
      band = `<rect x="${xOf(ref.lo).toFixed(1)}" y="${(trackY - trackH / 2).toFixed(1)}" width="${Math.max(1, xOf(ref.hi) - xOf(ref.lo)).toFixed(1)}" height="${trackH}" fill="#00875A" opacity="0.16"/>`;
    } else if (ref.hi != null) {
      band = `<line x1="${xOf(ref.hi).toFixed(1)}" y1="${(trackY - 8).toFixed(1)}" x2="${xOf(ref.hi).toFixed(1)}" y2="${(trackY + 8).toFixed(1)}" stroke="#00875A" stroke-width="1.2" stroke-dasharray="3,2"/>`;
    } else if (ref.lo != null) {
      band = `<line x1="${xOf(ref.lo).toFixed(1)}" y1="${(trackY - 8).toFixed(1)}" x2="${xOf(ref.lo).toFixed(1)}" y2="${(trackY + 8).toFixed(1)}" stroke="#00875A" stroke-width="1.2" stroke-dasharray="3,2"/>`;
    }
    const st = statusOf(series, series.lastNum.rec, v);
    const color = st === 'normal' ? '#00694B' : '#A8443C';
    const x = xOf(v);
    let labels = '';
    if (showLabels) {
      labels = `<text x="${ML}" y="${H - 3}" font-size="9" fill="#8A948C" text-anchor="start">${fmtLabNum(lo)}</text>` +
        `<text x="${W - MR}" y="${H - 3}" font-size="9" fill="#8A948C" text-anchor="end">${fmtLabNum(hi)}</text>`;
    }
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="ck-spark-svg-el">` +
      `<line x1="${ML}" y1="${trackY}" x2="${W - MR}" y2="${trackY}" stroke="#DDE4DC" stroke-width="${trackH}" stroke-linecap="round"/>` +
      band + labels +
      `<line x1="${x.toFixed(1)}" y1="${(trackY - (showLabels ? 10 : 8)).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(trackY + (showLabels ? 10 : 8)).toFixed(1)}" stroke="${color}" stroke-width="2.4"/>` +
      `<circle cx="${x.toFixed(1)}" cy="${trackY}" r="4" fill="${color}" stroke="#fff" stroke-width="1.2"/>` +
      `</svg>`;
  }

  const TEXT_PALETTE = ['#00694B', '#C9971F', '#A8443C', '#2A4E86', '#6B7A70', '#7A4F9A'];

  function textDistribution(series) {
    const map = new Map();
    series.points.forEach(x => {
      const t = labTextOf(x);
      map.set(t, (map.get(t) || 0) + 1);
    });
    return Array.from(map.entries()).map(([text, count], i) => ({ text, count, color: TEXT_PALETTE[i % TEXT_PALETTE.length] }))
      .sort((a, b) => b.count - a.count);
  }

  function textDistSvg(series, w, h) {
    const W = w || 128, H = h || 30;
    const dist = textDistribution(series);
    const total = series.points.length || 1;
    let x = 0;
    const bars = dist.map(d => {
      const bw = (d.count / total) * W;
      const seg = `<rect x="${x.toFixed(1)}" y="${(H / 2 - 5).toFixed(1)}" width="${Math.max(1, bw - 1).toFixed(1)}" height="10" fill="${d.color}"/>`;
      x += bw;
      return seg;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="ck-spark-svg-el">${bars}</svg>`;
  }

  /* ---------------- 卡片 ---------------- */
  function labCardHtml(s) {
    const numCount = s.num.length;
    const last = s.lastNum;
    const prev = numCount > 1 ? s.num[numCount - 2] : null;
    const st = last ? statusOf(s, last.rec, last.v) : '';
    const g = last ? gradeOf(s, last.v) : null;
    const abn = st === 'high' || st === 'low';
    const delta = prev ? (last.v > prev.v ? '↑' : last.v < prev.v ? '↓' : '→') : '';
    const gBadge = g != null && g > 0 ? `<span class="ck-g-badge g${g}">G${g}</span>` : '';
    const codeEnc = encodeURIComponent(s.code).replace(/'/g, '%27');
    const click = `if(window.Workspace&&Workspace.openLabTrend)Workspace.openLabTrend(decodeURIComponent('${codeEnc}'))`;
    const keydown = `if((event.key==='Enter'||event.key===' ')){event.preventDefault();${click}}`;
    const search = esc(searchTextOf(s));
    const refTxt = refTextOf(s);
    const refLine = refTxt ? `参考 ${esc(refTxt)}` : '参考未设置';
    const openAttr = `class="ck-spark-card is-clickable${abn ? ' is-abn' : ''}" role="button" tabindex="0" data-ck-code="${esc(s.code)}" data-ck-search="${search}" data-ck-kind="${s.kind}" onclick="${click}" onkeydown="${keydown}"`;

    if (s.kind === 'line') {
      const lastN = s.num.slice(-12);
      const vals = lastN.map(x => x.v);
      const startIdx = s.num.length - lastN.length;
      const hover = lastN.map((x, i) => ({
        x: vals.length === 1 ? 64 : 4 + (i / (vals.length - 1)) * 120,
        d: String(x.rec.date || ''),
        v: fmtLabNum(x.v),
        st: statusOf(s, x.rec, x.v)
      }));
      return `<div ${openAttr} data-ck-unit="${esc(s.unit)}" data-ck-hover='${JSON.stringify(hover)}'>` +
        `<div class="ck-spark-top"><b>${esc(s.label)}</b>${gBadge}</div>` +
        `<div class="ck-spark-val"><strong class="${abn ? 'is-abn-val' : ''}">${fmtLabNum(last.v)}</strong> <span>${esc(s.unit)} ${delta}</span></div>` +
        `<div class="ck-spark-svg">${sparkLineSvg(vals, s)}</div>` +
        `<div class="ck-spark-meta"><span>${esc(String(last.rec.date || ''))} · ${numCount}次</span><i class="ck-spark-open">明细 ›</i></div>` +
        `<div class="ck-spark-ref">${refLine}</div></div>`;
    }
    if (s.kind === 'point') {
      return `<div ${openAttr}>` +
        `<div class="ck-spark-top"><b>${esc(s.label)}</b>${gBadge}</div>` +
        `<div class="ck-spark-val"><strong class="${abn ? 'is-abn-val' : ''}">${fmtLabNum(last.v)}</strong> <span>${esc(s.unit)} ${statusText(st)}</span></div>` +
        `<div class="ck-spark-svg">${bulletSvg(s)}</div>` +
        `<div class="ck-spark-meta"><span>${esc(String(last.rec.date || ''))} · 仅1次</span><i class="ck-spark-open">明细 ›</i></div>` +
        `<div class="ck-spark-ref">${refLine}</div></div>`;
    }
    const latest = s.lastRec;
    const latestText = labTextOf(latest);
    return `<div ${openAttr}>` +
      `<div class="ck-spark-top"><b>${esc(s.label)}</b></div>` +
      `<div class="ck-spark-val ck-spark-textval"><strong>${esc(latestText)}</strong> <span>${esc(String((latest && latest.date) || ''))}</span></div>` +
      `<div class="ck-spark-svg">${textDistSvg(s)}</div>` +
      `<div class="ck-spark-meta"><span>${s.points.length}次 · 定性结果</span><i class="ck-spark-open">明细 ›</i></div></div>`;
  }

  const LAB_SEARCH_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>';

  function renderLabSparklines(p) {
    const all = buildLabSeries(p);
    if (!all.length) return '';
    const groups = LAB_CATEGORIES.map(cat => {
      const items = all.filter(s => s.category === cat.key);
      if (!items.length) return '';
      return `<div class="ck-lab-grp" data-ck-cat="${esc(cat.key)}"><div class="ck-lab-grp-h">${esc(cat.title)}<span>${items.length} 项</span></div>` +
        `<div class="ck-spark-grid">${items.map(labCardHtml).join('')}</div></div>`;
    }).filter(Boolean).join('');
    const total = all.length;
    return `<section class="ws2-card ck-lab-section" id="ws2LabTrends">` +
      `<div class="ws2-card-h">全部化验趋势 <span>有数据即出图 · 点击卡片看走势与全部记录 · 悬停曲线读数</span></div>` +
      `<div class="ck-lab-toolbar">` +
        `<div class="ck-lab-search"><span class="ck-lab-search-ic">${LAB_SEARCH_ICON}</span>` +
        `<input id="ckLabSearch" type="search" placeholder="搜索化验项目：名称 / 代码 / 分类，如 血红蛋白、HGB、肌酐" autocomplete="off" aria-label="搜索化验项目">` +
        `<button type="button" class="ck-lab-search-clear" id="ckLabSearchClear" title="清除搜索" aria-label="清除搜索">✕</button></div>` +
        `<span class="ck-lab-count" id="ckLabCount">共 ${total} 项</span>` +
      `</div>` +
      `<div class="ck-lab-empty" id="ckLabEmpty" style="display:none">没有找到匹配的化验项目</div>` +
      `<div class="ck-lab-groups" id="ckLabGroups">${groups}</div>` +
      `<div class="ck-lab-foot">参考区间取自检验科报告（缺失时才用内置通用区间）；图形仅作趋势展示，具体判读以报告与临床为准。</div>` +
      `</section>`;
  }

  /* ---------------- 详情：折线大图（带十字准星悬停读数） ---------------- */
  function labTrendChartHtml(series) {
    const num = series.num;
    const W = 760, H = 248, ML = 52, MR = 16, MT = 22, MB = 40;
    const vals = num.map(x => x.v);
    let lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    const ref = series.ref;
    if (ref && ref.lo != null) lo = Math.min(lo, ref.lo);
    if (ref && ref.hi != null) hi = Math.max(hi, ref.hi);
    const sc = niceScale(lo, hi, 4);
    const dec = decimalsOfStep(sc.step);
    const xOf = i => num.length === 1 ? ML + (W - ML - MR) / 2 : ML + (i / (num.length - 1)) * (W - ML - MR);
    const yOf = v => MT + (1 - (v - sc.lo) / (sc.hi - sc.lo)) * (H - MT - MB);
    let grid = '', yLabels = '';
    const tickCount = Math.max(2, Math.round((sc.hi - sc.lo) / sc.step));
    for (let i = 0; i <= tickCount; i++) {
      const v = sc.lo + i * sc.step;
      const y = yOf(v);
      grid += `<line x1="${ML}" y1="${y.toFixed(1)}" x2="${W - MR}" y2="${y.toFixed(1)}" stroke="#E3ECE8" stroke-width="1"/>`;
      yLabels += `<text x="${ML - 7}" y="${(y + 3.2).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#6B7A70">${v.toFixed(dec)}</text>`;
    }
    let refLayer = '';
    if (ref && ref.lo != null && ref.hi != null) {
      const yHi = yOf(ref.hi), yLo = yOf(ref.lo);
      refLayer = `<rect x="${ML}" y="${yHi.toFixed(1)}" width="${(W - ML - MR).toFixed(1)}" height="${Math.max(1, yLo - yHi).toFixed(1)}" fill="#00875A" opacity="0.09"/>` +
        `<text x="${W - MR - 2}" y="${(yHi - 4).toFixed(1)}" text-anchor="end" font-size="9" fill="#2F7A5D">参考范围 ${esc(rangeText(ref))}</text>`;
    } else if (ref && (ref.lo != null || ref.hi != null)) {
      const yv = yOf(ref.hi != null ? ref.hi : ref.lo);
      refLayer = `<line x1="${ML}" y1="${yv.toFixed(1)}" x2="${W - MR}" y2="${yv.toFixed(1)}" stroke="#00875A" stroke-width="1" stroke-dasharray="4,3"/>` +
        `<text x="${W - MR - 2}" y="${(yv - 4).toFixed(1)}" text-anchor="end" font-size="9" fill="#2F7A5D">参考 ${ref.hi != null ? '≤' + ref.hi : '≥' + ref.lo}</text>`;
    }
    const idxs = [];
    if (num.length <= 6) { for (let i = 0; i < num.length; i++) idxs.push(i); }
    else { for (let k = 0; k < 6; k++) idxs.push(Math.round(k * (num.length - 1) / 5)); }
    const xLabels = idxs.map(i => {
      const anchor = i === 0 ? 'start' : i === num.length - 1 ? 'end' : 'middle';
      return `<text x="${xOf(i).toFixed(1)}" y="${H - 14}" text-anchor="${anchor}" font-size="9.5" fill="#6B7A70">${esc(String(num[i].rec.date || ''))}</text>`;
    }).join('');
    const payload = num.map((x, i) => {
      const st = statusOf(series, x.rec, x.v);
      const g = gradeOf(series, x.v);
      let chg = '';
      if (i > 0) {
        const dv = x.v - num[i - 1].v;
        const pct = num[i - 1].v !== 0 ? (dv / num[i - 1].v) * 100 : null;
        chg = (dv > 0 ? '↑' : dv < 0 ? '↓' : '→') + ' ' + fmtLabNum(Math.abs(dv)) + (pct == null ? '' : ' / ' + (pct > 0 ? '+' : '') + pct.toFixed(1) + '%');
      }
      const r = refOfRec(series, x.rec);
      return {
        x: Number(xOf(i).toFixed(1)),
        y: Number(yOf(x.v).toFixed(1)),
        d: String(x.rec.date || ''),
        v: fmtLabNum(x.v),
        st,
        stText: statusText(st),
        g,
        chg,
        ref: r ? rangeText(r) : ''
      };
    });
    const lineColor = '#00694B';
    const path = num.map((x, i) => (i ? 'L' : 'M') + xOf(i).toFixed(1) + ',' + yOf(x.v).toFixed(1)).join(' ');
    const dots = num.map((x, i) => {
      const st = statusOf(series, x.rec, x.v);
      const color = st === 'normal' ? lineColor : '#A8443C';
      return `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(x.v).toFixed(1)}" r="${st === 'normal' ? 3 : 3.8}" fill="${color}" stroke="#fff" stroke-width="1.2"/>`;
    }).join('');
    const last = num[num.length - 1];
    const lastX = xOf(num.length - 1), lastY = yOf(last.v);
    const lastLabel = `<text x="${lastX.toFixed(1)}" y="${Math.max(MT + 10, lastY - 10).toFixed(1)}" text-anchor="${lastX > W - 90 ? 'end' : 'middle'}" font-size="11" font-weight="700" fill="#111111">${fmtLabNum(last.v)}</text>`;
    const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.label)}趋势图" style="display:block;width:100%;height:auto">` +
      `<text x="6" y="12" font-size="9.5" fill="#6B7A70">${esc(series.unit)}</text>${refLayer}${grid}${yLabels}${xLabels}` +
      `<path d="${path}" fill="none" stroke="${lineColor}" stroke-width="2" stroke-linejoin="round"/>${dots}${lastLabel}` +
      `<g class="ck-lab-cross" style="display:none;pointer-events:none"><line class="ck-lab-cross-line" x1="0" y1="${MT}" x2="0" y2="${H - MB}" stroke="#00694B" stroke-width="1.1" stroke-dasharray="3,3"/><circle class="ck-lab-cross-dot" r="5" fill="#fff" stroke="#A8443C" stroke-width="2.2"/></g>` +
      `</svg>`;
    return `<div class="ck-trend-chart ck-lab-chart" data-ck-chart="line" data-ck-w="${W}" data-ck-h="${H}" data-ck-points="${esc(JSON.stringify(payload))}" data-ck-unit="${esc(series.unit)}">${svg}</div>`;
  }

  /* 单值大图：更宽的参考区间轨道 */
  function labSingleChartHtml(series) {
    const v = series.lastNum.v;
    const ref = series.ref || {};
    let lo = v, hi = v;
    if (ref.lo != null) { lo = Math.min(lo, ref.lo); hi = Math.max(hi, ref.lo); }
    if (ref.hi != null) { lo = Math.min(lo, ref.hi); hi = Math.max(hi, ref.hi); }
    if (hi === lo) { lo = v * 0.85; hi = v * 1.15; if (hi === lo) { lo = 0; hi = v * 2 || 1; } }
    const span = hi - lo;
    lo -= span * 0.12; hi += span * 0.12;
    const W = 760, H = 168, ML = 60, MR = 60, MID = 88;
    const xOf = val => ML + ((val - lo) / Math.max(0.0001, hi - lo)) * (W - ML - MR);
    const st = statusOf(series, series.lastNum.rec, v);
    const color = st === 'normal' ? '#00694B' : '#A8443C';
    let band = '';
    const labels = [];
    if (ref.lo != null && ref.hi != null) {
      band = `<rect x="${xOf(ref.lo).toFixed(1)}" y="${MID - 13}" width="${Math.max(1, xOf(ref.hi) - xOf(ref.lo)).toFixed(1)}" height="26" fill="#00875A" opacity="0.16"/>`;
      labels.push(`<text x="${xOf(ref.lo).toFixed(1)}" y="${MID - 22}" text-anchor="middle" font-size="10" fill="#2F7A5D">${ref.lo}</text>`);
      labels.push(`<text x="${xOf(ref.hi).toFixed(1)}" y="${MID - 22}" text-anchor="middle" font-size="10" fill="#2F7A5D">${ref.hi}</text>`);
    } else if (ref.hi != null || ref.lo != null) {
      const rv = ref.hi != null ? ref.hi : ref.lo;
      band = `<line x1="${xOf(rv).toFixed(1)}" y1="${MID - 26}" x2="${xOf(rv).toFixed(1)}" y2="${MID + 20}" stroke="#00875A" stroke-width="1.4" stroke-dasharray="4,3"/>` +
        `<text x="${xOf(rv).toFixed(1)}" y="${MID - 32}" text-anchor="middle" font-size="10" fill="#2F7A5D">${ref.hi != null ? '≤' + ref.hi : '≥' + ref.lo}</text>`;
    }
    const x = xOf(v);
    return `<div class="ck-trend-chart ck-lab-chart" data-ck-chart="point">` +
      `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.label)}单次结果" style="display:block;width:100%;height:auto">` +
      `<text x="${ML}" y="18" font-size="10" fill="#6B7A70">${esc(series.unit)}</text>` +
      `<line x1="${ML}" y1="${MID}" x2="${W - MR}" y2="${MID}" stroke="#DDE4DC" stroke-width="13" stroke-linecap="round"/>` +
      band + labels.join('') +
      `<line x1="${x.toFixed(1)}" y1="${MID - 26}" x2="${x.toFixed(1)}" y2="${MID + 26}" stroke="${color}" stroke-width="2.6"/>` +
      `<circle cx="${x.toFixed(1)}" cy="${MID}" r="7" fill="${color}" stroke="#fff" stroke-width="1.6"/>` +
      `<text x="${x.toFixed(1)}" y="${MID + 46}" text-anchor="middle" font-size="15" font-weight="800" fill="${color}">${fmtLabNum(v)} ${esc(series.unit)}</text>` +
      `<text x="${x.toFixed(1)}" y="${MID + 64}" text-anchor="middle" font-size="10" fill="#5A5A5A">${esc(String(series.lastNum.rec.date || ''))} · ${esc(statusText(st))}</text>` +
      `</svg></div>`;
  }

  /* 定性结果：时间线 + 分布（不硬画曲线） */
  function labTextTimelineHtml(series) {
    const dist = textDistribution(series);
    const total = series.points.length || 1;
    const legend = dist.map(d => `<span class="ck-text-legend"><i style="background:${d.color}"></i>${esc(d.text)} <b>${d.count}</b></span>`).join('');
    const bar = dist.map(d => `<span class="ck-text-bar-seg" style="width:${(d.count / total * 100).toFixed(1)}%;background:${d.color}" title="${esc(d.text)} ${d.count} 次"></span>`).join('');
    const rows = series.points.slice().reverse().map(x => {
      const t = labTextOf(x);
      const di = dist.findIndex(d => d.text === t);
      const color = di >= 0 ? dist[di].color : '#6B7A70';
      const meta = [x.lab, x.method, x.note && x.note !== t ? x.note : ''].filter(Boolean).join(' · ');
      return `<div class="ck-text-tl-row"><span class="ck-text-tl-date">${esc(String(x.date || ''))}</span>` +
        `<span class="ck-text-tl-res" style="border-color:${color}"><i style="background:${color}"></i>${esc(t)}</span>` +
        `<span class="ck-text-tl-meta">${esc(meta || '—')}</span></div>`;
    }).join('');
    return `<div class="ck-trend-chart ck-lab-chart ck-lab-textchart" data-ck-chart="text">` +
      `<div class="ck-text-dist-bar">${bar}</div><div class="ck-text-legend-row">${legend}</div>` +
      `<div class="ck-text-tl">${rows}</div></div>`;
  }

  /* ---------------- 统计卡 ---------------- */
  function statCard(title, strongHtml, spanHtml) {
    return `<div class="ck-trend-stat"><b>${title}</b><strong>${strongHtml}</strong><span>${spanHtml}</span></div>`;
  }

  function numericStatsHtml(series) {
    const num = series.num;
    const last = num[num.length - 1];
    const prev = num.length > 1 ? num[num.length - 2] : null;
    const st = statusOf(series, last.rec, last.v);
    const g = gradeOf(series, last.v);
    const delta = prev ? last.v - prev.v : null;
    const pct = prev && prev.v !== 0 ? (delta / prev.v) * 100 : null;
    let minItem = num[0], maxItem = num[0];
    num.forEach(x => { if (x.v < minItem.v) minItem = x; if (x.v > maxItem.v) maxItem = x; });
    let abnCount = 0, maxG = null;
    num.forEach(x => {
      if (statusOf(series, x.rec, x.v) !== 'normal') abnCount++;
      const gx = gradeOf(series, x.v);
      if (gx != null && (maxG == null || gx > maxG)) maxG = gx;
    });
    const first = num[0];
    const firstToLast = first.v !== 0 ? ((last.v - first.v) / first.v) * 100 : null;
    const flagCls = st === 'high' || st === 'low' ? st : 'normal';
    const flagHtml = `<span class="ck-trend-flag ${flagCls}">${statusText(st)}${g != null && g > 0 ? ' · G' + g : ''}</span>`;
    if (series.kind === 'point') {
      return `<div class="ck-trend-stats">` +
        statCard('最新结果', `<span class="${flagCls}">${fmtLabNum(last.v)}</span>`, esc(series.unit) + ' ' + flagHtml + ' <i>' + esc(String(last.rec.date || '')) + '</i>') +
        statCard('参考范围', `<span style="font-size:14px">${esc(refTextOf(series) || '未设置')}</span>`, esc(series.unit) + ' · 检验科报告区间') +
        statCard('记录次数', '1 次', '暂无法形成趋势，按单值范围图展示') +
        statCard('实验室 / 来源', `<span style="font-size:13px">${esc(last.rec.lab || last.rec.method || '—')}</span>`, esc(last.rec.note || '') || '—') +
        `</div>`;
    }
    return `<div class="ck-trend-stats">` +
      statCard('最新结果', `<span class="${flagCls}">${fmtLabNum(last.v)}</span>`, esc(series.unit) + ' ' + flagHtml + ' <i>' + esc(String(last.rec.date || '')) + '</i>') +
      statCard('较上次' + (prev ? '（' + esc(String(prev.rec.date || '')) + '）' : ''), delta == null ? '—' : (delta > 0 ? '↑ ' : delta < 0 ? '↓ ' : '→ ') + fmtLabNum(Math.abs(delta)), pct == null ? (prev ? '基线值' : '仅 1 条记录') : (pct > 0 ? '+' : '') + pct.toFixed(1) + '%') +
      statCard('波动范围', `<span>${fmtLabNum(minItem.v)} – ${fmtLabNum(maxItem.v)}</span>`, '共 ' + num.length + ' 次 · 异常 ' + abnCount + ' 次') +
      statCard('首 → 末变化', firstToLast == null ? '—' : (firstToLast > 0 ? '+' : '') + firstToLast.toFixed(1) + '%', esc(String(first.rec.date || '')) + ' → ' + esc(String(last.rec.date || '')) + (maxG != null && maxG > 0 ? ' · 最高 G' + maxG : '')) +
      `</div>`;
  }

  function textStatsHtml(series) {
    const dist = textDistribution(series);
    const latest = series.points[series.points.length - 1];
    return `<div class="ck-trend-stats">` +
      statCard('最新结果', `<span style="font-size:15px">${esc(labTextOf(latest))}</span>`, esc(String(latest && latest.date || ''))) +
      statCard('结果种类', String(dist.length) + ' 种', dist.slice(0, 3).map(d => esc(d.text) + '×' + d.count).join(' · ')) +
      statCard('记录条数', series.points.length + ' 次', '定性/文本结果，按时间线展示') +
      statCard('最近记录', `<span style="font-size:14px">${esc(String(latest && latest.date || '—'))}</span>`, esc([latest && latest.lab, latest && latest.method].filter(Boolean).join(' · ') || '—')) +
      `</div>`;
  }

  /* ---------------- 详情：整体 ---------------- */
  function renderLabTrendDetail(p, code) {
    const all = buildLabSeries(p);
    const series = all.find(s => s.code === String(code == null ? '' : code));
    if (!series) return '';
    const rows = series.points.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.id) || 0) - (Number(a.id) || 0));
    const numIdx = new Map();
    series.num.forEach((n, i) => numIdx.set(n.rec.id, i));
    const isNumeric = series.kind !== 'text';
    const tableHead = isNumeric
      ? '<th>日期</th><th>结果</th><th>参考</th><th>较上次</th><th>状态</th><th>实验室 / 备注</th><th></th>'
      : '<th>日期</th><th>结果</th><th>实验室 / 备注</th><th></th>';
    const tableBody = rows.map(x => {
      const txt = labTextOf(x);
      const meta = [x.lab, x.method, x.note && x.note !== txt ? x.note : ''].filter(Boolean).join(' · ') || '—';
      const edit = `<button type="button" class="ws2-link" onclick="Workspace.openLabEditor(${Number(x.id) || 0})">编辑</button>`;
      const isNum = x.value != null && Number.isFinite(Number(x.value));
      if (!isNum) {
        return `<tr><td class="ck-trend-date">${esc(String(x.date || ''))}</td>` +
          `<td>${esc(txt)}${x.flag ? ' <span class="ck-trend-unit">' + esc(x.flag) + '</span>' : ''}</td>` +
          `<td class="ck-trend-src">${esc(meta)}</td><td>${edit}</td></tr>`;
      }
      const v = Number(x.value);
      const st = statusOf(series, x, v);
      const g = gradeOf(series, v);
      const r = refOfRec(series, x);
      const ref = String(x.refRange || '').trim().replace(/-/g, '–') || (r ? rangeText(r) : '—');
      const i = numIdx.get(x.id);
      const prev = i != null && i > 0 ? series.num[i - 1] : null;
      const dv = prev ? v - prev.v : null;
      const dpct = prev && prev.v !== 0 ? (dv / prev.v) * 100 : null;
      const dTxt = dv == null ? '—' : (dv > 0 ? '↑ ' : dv < 0 ? '↓ ' : '→ ') + fmtLabNum(Math.abs(dv)) + (dpct == null ? '' : ' / ' + (dpct > 0 ? '+' : '') + dpct.toFixed(1) + '%');
      const stHtml = `<span class="ck-trend-flag ${st}">${statusText(st)}${g != null && g > 0 ? ' · G' + g : ''}</span>`;
      return `<tr><td class="ck-trend-date">${esc(String(x.date || ''))}</td>` +
        `<td><b>${fmtLabNum(v)}</b> <span class="ck-trend-unit">${esc(normUnit(x.unit) || series.unit)}</span></td>` +
        `<td>${esc(ref)}</td><td>${dTxt}</td><td>${stHtml}</td><td class="ck-trend-src">${esc(meta)}</td><td>${edit}</td></tr>`;
    }).join('');

    const stats = isNumeric ? numericStatsHtml(series) : textStatsHtml(series);
    const chart = series.kind === 'line' ? labTrendChartHtml(series)
      : series.kind === 'point' ? labSingleChartHtml(series)
        : labTextTimelineHtml(series);
    const note = series.kind === 'line'
      ? `悬停曲线任意位置可显示该次日期与数值；共 <b>${series.points.length}</b> 条结构化记录（${series.num.length} 次有数值），按时间倒序排列。参考区间取自检验科报告，缺失时才使用内置通用区间。`
      : series.kind === 'point'
        ? `该项目前只有 <b>1 次</b>数值记录，无法形成趋势，改用「数值在参考区间中的位置」展示；共 ${series.points.length} 条结构化记录。`
        : `该项为定性/文本结果，无法绘制连续曲线，改用结果分布 + 时间线展示；共 <b>${series.points.length}</b> 条记录。`;
    const codeEnc = encodeURIComponent(series.code).replace(/'/g, '%27');
    return `<div class="ck-trend">` +
      stats +
      chart +
      `<div class="ck-trend-note">${note}</div>` +
      `<div class="ck-trend-table-wrap"><table class="ck-trend-table"><thead><tr>${tableHead}</tr></thead><tbody>${tableBody}</tbody></table></div>` +
      `<div class="ck-trend-actions"><button class="btn btn-primary btn-sm" type="button" onclick="Workspace.openLabTrendAdd(decodeURIComponent('${codeEnc}'))">＋ 新增${esc(series.label)}</button>` +
      `<span class="ws2-muted">点表格里的「编辑」可修改某一条记录</span></div>` +
      `</div>`;
  }

  function labSeriesMeta(p, code) {
    const series = buildLabSeries(p).find(s => s.code === String(code == null ? '' : code));
    if (!series) return null;
    return { code: series.code, label: series.label, unit: series.unit, refText: refTextOf(series), kind: series.kind, count: series.points.length };
  }

  function labItemMeta(code) {
    return LAB_META[String(code == null ? '' : code).toUpperCase()] || null;
  }

  /* ---------------- 交互绑定：搜索 + 卡片悬停读数 ---------------- */
  function ensureLabHoverTip() {
    let tip = document.getElementById('ckLabHoverTip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'ckLabHoverTip';
      tip.className = 'ck-lab-hovertip';
      tip.style.display = 'none';
      document.body.appendChild(tip);
    }
    return tip;
  }

  function bindLabOverview() {
    const root = document.getElementById('ws2LabTrends');
    if (!root) return;
    const input = root.querySelector('#ckLabSearch');
    const clearBtn = root.querySelector('#ckLabSearchClear');
    const countEl = root.querySelector('#ckLabCount');
    const emptyEl = root.querySelector('#ckLabEmpty');
    const groupsBox = root.querySelector('#ckLabGroups');
    if (!groupsBox) return;
    if (typeof window.__ckLabQuery !== 'string') window.__ckLabQuery = '';
    const apply = () => {
      const q = String(window.__ckLabQuery || '').trim().toLowerCase();
      const cards = Array.from(groupsBox.querySelectorAll('.ck-spark-card'));
      let visible = 0;
      cards.forEach(c => {
        const hit = !q || String(c.dataset.ckSearch || '').indexOf(q) >= 0;
        c.style.display = hit ? '' : 'none';
        if (hit) visible++;
      });
      Array.from(groupsBox.querySelectorAll('.ck-lab-grp')).forEach(g => {
        const any = Array.from(g.querySelectorAll('.ck-spark-card')).some(c => c.style.display !== 'none');
        g.style.display = any ? '' : 'none';
      });
      if (countEl) countEl.textContent = q ? ('匹配 ' + visible + ' / ' + cards.length + ' 项') : ('共 ' + cards.length + ' 项');
      if (emptyEl) emptyEl.style.display = visible ? 'none' : '';
      if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
    };
    if (input) {
      input.value = window.__ckLabQuery || '';
      input.addEventListener('input', () => { window.__ckLabQuery = input.value; apply(); });
      input.addEventListener('keydown', ev => {
        if (ev.key === 'Escape') { input.value = ''; window.__ckLabQuery = ''; apply(); }
      });
    }
    if (clearBtn) clearBtn.addEventListener('click', () => {
      window.__ckLabQuery = '';
      if (input) { input.value = ''; input.focus(); }
      apply();
    });
    apply();

    /* 卡片悬停读数：鼠标停在曲线某处时显示最近一次的日期与数值 */
    const tip = ensureLabHoverTip();
    const hideTip = () => {
      tip.style.display = 'none';
      root.querySelectorAll('.ck-spark-cross').forEach(l => { l.style.display = 'none'; });
    };
    const onMove = ev => {
      const card = ev.target && ev.target.closest ? ev.target.closest('.ck-spark-card') : null;
      if (!card || card.style.display === 'none' || card.dataset.ckKind !== 'line') { hideTip(); return; }
      const data = parseJsonAttr(card.dataset.ckHover);
      const svg = card.querySelector('.ck-spark-svg svg');
      if (!data.length || !svg) { hideTip(); return; }
      const rect = svg.getBoundingClientRect();
      const px = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 128;
      let best = data[0], bestD = Infinity;
      data.forEach(pt => { const d = Math.abs(Number(pt.x) - px); if (d < bestD) { bestD = d; best = pt; } });
      /* 卡片内画一条竖直位置指引线（与总览时序图同一交互语言） */
      let cross = svg.querySelector('.ck-spark-cross');
      if (!cross) {
        cross = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        cross.setAttribute('class', 'ck-spark-cross');
        cross.setAttribute('y1', '0');
        cross.setAttribute('y2', '34');
        cross.setAttribute('stroke', '#00694B');
        cross.setAttribute('stroke-width', '1');
        cross.setAttribute('stroke-dasharray', '2,2');
        svg.appendChild(cross);
      }
      cross.setAttribute('x1', best.x);
      cross.setAttribute('x2', best.x);
      cross.style.display = '';
      const unit = card.dataset.ckUnit || '';
      const flag = best.st && best.st !== 'normal' ? `<i class="hovertip-flag ${best.st}">${best.st === 'high' ? '偏高' : '偏低'}</i>` : '';
      tip.innerHTML = `<b>${esc(best.d)}</b><span>${esc(best.v)} ${esc(unit)}</span>${flag}`;
      tip.style.display = 'block';
      const tw = tip.offsetWidth || 170;
      tip.style.left = Math.max(8, Math.min(window.innerWidth - tw - 12, ev.clientX + 14)) + 'px';
      tip.style.top = Math.max(8, ev.clientY - 44) + 'px';
    };
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerleave', hideTip);
    root.addEventListener('scroll', hideTip, true);
  }

  /* 大图十字准星：鼠标在曲线上移动时显示日期 / 结果 / 状态 / 较上次 / 参考 */
  function bindLabTrendChart(host) {
    const wrap = (host || document).querySelector('.ck-lab-chart[data-ck-chart="line"]');
    if (!wrap) return;
    const svg = wrap.querySelector('svg');
    const cross = svg && svg.querySelector('.ck-lab-cross');
    const line = cross && cross.querySelector('.ck-lab-cross-line');
    const dot = cross && cross.querySelector('.ck-lab-cross-dot');
    const payload = parseJsonAttr(wrap.dataset.ckPoints);
    if (!svg || !cross || !line || !dot || !payload.length) return;
    let hud = wrap.querySelector('.ck-lab-hud');
    if (!hud) {
      hud = document.createElement('div');
      hud.className = 'ck-hud ck-lab-hud';
      hud.style.display = 'none';
      wrap.appendChild(hud);
    }
    const hide = () => { hud.style.display = 'none'; cross.style.display = 'none'; };
    const onMove = ev => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const px = ev.clientX - rect.left;
      if (px < 0 || px > rect.width) { hide(); return; }
      const W = Number(wrap.dataset.ckW) || 760;
      const sx = (px / rect.width) * W;
      let best = payload[0], bestD = Infinity;
      payload.forEach(pt => { const d = Math.abs(Number(pt.x) - sx); if (d < bestD) { bestD = d; best = pt; } });
      line.setAttribute('x1', best.x);
      line.setAttribute('x2', best.x);
      dot.setAttribute('cx', best.x);
      dot.setAttribute('cy', best.y);
      dot.setAttribute('stroke', best.st === 'normal' ? '#00694B' : '#A8443C');
      dot.setAttribute('fill', best.st === 'normal' ? '#00694B' : '#A8443C');
      cross.style.display = '';
      hud.innerHTML = `<div class="ck-hud-date">${esc(best.d)}</div>` +
        `<div class="ck-hud-row"><b>结果：</b>${esc(best.v)} ${esc(wrap.dataset.ckUnit || '')}</div>` +
        `<div class="ck-hud-row"><b>状态：</b>${esc(best.stText)}${best.g != null && best.g > 0 ? ' · CTCAE G' + best.g : ''}</div>` +
        (best.chg ? `<div class="ck-hud-row"><b>较上次：</b>${esc(best.chg)}</div>` : '') +
        (best.ref ? `<div class="ck-hud-row"><b>参考：</b>${esc(best.ref)}</div>` : '');
      hud.style.display = 'block';
      const tw = 232;
      const left = px > rect.width * 0.58 ? Math.max(6, px - tw - 16) : Math.min(rect.width - tw - 8, px + 16);
      hud.style.left = left + 'px';
      /* 与总览时序图一致：读数固定在图表上方，不遮挡曲线本身 */
      hud.style.top = '10px';
    };
    wrap.addEventListener('pointermove', onMove);
    wrap.addEventListener('pointerdown', onMove);
    wrap.addEventListener('pointerleave', hide);
    wrap.addEventListener('pointercancel', hide);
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
    renderLabSparklines, renderAeHeatmap, renderDiagnosisVisuals, openMdt, miniPsaSparkline,
    labItemMeta, labSeriesMeta, renderLabTrendDetail, bindLabOverview, bindLabTrendChart
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
