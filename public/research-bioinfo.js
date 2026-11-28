/*!
 * 前列腺癌随访与科研数据库 · 高阶生物信息与多模态顶刊制图引擎 (M5 Bioinfo Charts)
 * 严格遵循 Nature / Cell / Science / NEJM / Lancet Oncology 出版级视觉规范（通过 PubTheme 实时切换）：
 *  - 纯白底色、去冗余网格、经典 L 型细黑坐标轴 + 外向短刻度线
 *  - Helvetica/Arial 无衬线排版 + 左上角粗体子图角标 (a/b/c 或 A/B/C) + 斜体统计量 (P, n, r, κ)
 *  - ColorBrewer RdBu / YlOrRd / Blues 感知均匀无红绿盲区热图色带 + 标准 Colorbar
 *  - 全图支持矢量 SVG 与 300 DPI 高清 PNG 双格式投稿级导出
 * Copyright © 2026 张子众 (Zhang Zizhong)
 * SPDX-License-Identifier: Apache-2.0
 */
(function (root) {
  'use strict';

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const fmtP = p => {
    if (p == null || !Number.isFinite(p)) return '—';
    if (p < 0.0001) return '<0.0001';
    return p.toFixed(4);
  };
  const pStars = p => p == null ? '' : (p < 0.001 ? '***' : p < 0.01 ? '**' : p < 0.05 ? '*' : '');
  const selHtml = (handler, val, opts) => `<select onchange="${handler}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(val) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const PT = () => root.PubTheme;

  const ST = {
    cox: { endpoint: 'crpc', origin: 'diag', mode: 'univariate', contrast: 'arpi_vs_adt' },
    cif: { primary: 'crpc', groupBy: 'risk' },
    nomo: { target: 'crpc' },
    bio: { metric: 'diag_psa', groupBy: 'risk', logScale: false },
    traj: { biomarker: 'psa', alignTo: 'diag', groupBy: 'risk', showSpider: false, logY: true },
    cluster: { k: 3, endpoint: 'crpc' }
  };

  const exportBtns = (sel, baseName, label) =>
    `<button type="button" class="btn btn-outline btn-sm" onclick="ChartsCockpit.exportSvg('${sel}','${baseName}.svg')">⬇ ${label ? label + ' ' : ''}SVG</button>` +
    `<button type="button" class="btn btn-outline btn-sm" onclick="PubTheme.exportPng('${sel}','${baseName}_300dpi.png',3)">⬇ 300DPI PNG</button>`;

  /* ==================== 1. Cox 比例风险回归 & 亚组森林图 ==================== */
  async function loadCox(body, filters, seq, checkSeq) {
    const data = await api('/api/research/cox', {
      method: 'POST',
      body: JSON.stringify({ ...ST.cox, filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const th = pt.current();
    const items = data.items || [];
    const isSub = data.mode === 'subgroup';
    const rowH = 27;
    const W = 940;
    const topY = 62;
    const botY = topY + Math.max(1, items.length) * rowH;
    const H = Math.max(220, botY + 48);
    const colStatX = 288, plotL = 352, plotR = 678, plotW = plotR - plotL;

    const minLog = Math.log10(0.1), maxLog = Math.log10(10);
    const xOfHr = hr => {
      const clamped = Math.max(0.1, Math.min(10, hr));
      return plotL + ((Math.log10(clamped) - minLog) / (maxLog - minLog)) * plotW;
    };

    const modeTitle = isSub ? `Subgroup Forest Plot (${data.contrastLabel})` : (data.mode === 'multivariable' ? 'Multivariable Cox Proportional Hazards Model' : 'Univariate Cox Proportional Hazards Model');
    let svg = pt.svgOpen('rlCoxSvg', W, H, 960);
    svg += pt.panelHeader('a', esc(modeTitle), 14, 22);

    /* 顶刊三线表风格表头 */
    svg += `<line x1="14" y1="32" x2="${W - 14}" y2="32" stroke="#111111" stroke-width="1.5"/>`;
    svg += `<line x1="14" y1="56" x2="${W - 14}" y2="56" stroke="#111111" stroke-width="0.9"/>`;
    svg += `<text x="18" y="48" font-size="10.5" font-weight="700">${isSub ? 'Subgroup / Stratum' : 'Covariate'}</text>`;
    svg += `<text x="${colStatX}" y="48" text-anchor="middle" font-size="10.5" font-weight="700"><tspan class="pub-it">n</tspan> / Events</text>`;
    svg += `<text x="${plotL + plotW / 2}" y="48" text-anchor="middle" font-size="10.5" font-weight="700">Hazard Ratio (95% CI)</text>`;
    svg += `<text x="${plotR + 14}" y="48" font-size="10.5" font-weight="700">HR (95% CI)</text>`;
    svg += `<text x="${W - 18}" y="48" text-anchor="end" font-size="10.5" font-weight="700">${isSub ? '<tspan class="pub-it">P</tspan> / <tspan class="pub-it">P</tspan>int' : '<tspan class="pub-it">P</tspan> value'}</text>`;

    /* HR=1 虚线基准线 */
    const x1 = xOfHr(1);
    svg += `<line x1="${x1.toFixed(1)}" y1="${topY - 4}" x2="${x1.toFixed(1)}" y2="${botY}" stroke="#111111" stroke-width="1.0" stroke-dasharray="3.5,3"/>`;

    if (!items.length) {
      svg += `<text x="${W / 2}" y="${topY + 42}" text-anchor="middle" font-size="11.5" class="pub-muted">当前筛选条件下有效事件数或完整协变量不足</text>`;
    } else {
      items.forEach((it, idx) => {
        const y = topY + idx * rowH + rowH / 2;
        if (idx % 2 === 1) svg += `<rect x="14" y="${topY + idx * rowH}" width="${W - 28}" height="${rowH}" fill="#FAFAFA"/>`;
        const lbl = isSub ? (it.isHeader ? `${it.group} · ${it.label}` : `　${it.label}`) : it.label;
        const sig = it.p != null && it.p < 0.05;
        svg += `<text x="18" y="${(y + 3.5).toFixed(1)}" font-size="10.2" font-weight="${sig ? 700 : 400}">${esc(lbl.slice(0, 26))}</text>`;
        svg += `<text x="${colStatX}" y="${(y + 3.5).toFixed(1)}" text-anchor="middle" font-size="10" fill="#444444">${it.n} / ${it.events}</text>`;

        if (it.hr != null && Number.isFinite(it.hr)) {
          const xLo = xOfHr(it.lo || it.hr), xHi = xOfHr(it.hi || it.hr), xPt = xOfHr(it.hr);
          const col = !sig ? '#555555' : (it.hr > 1 ? th.accent : th.primary);
          svg += `<g><title>${esc(`${it.label}: HR=${it.hr} (95%CI ${it.lo}–${it.hi}), P=${fmtP(it.p)}, n=${it.n}, events=${it.events}`)}</title>`;
          svg += `<line x1="${xLo.toFixed(1)}" y1="${y.toFixed(1)}" x2="${xHi.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${col}" stroke-width="1.7"/>`;
          svg += `<line x1="${xLo.toFixed(1)}" y1="${(y - 3.5).toFixed(1)}" x2="${xLo.toFixed(1)}" y2="${(y + 3.5).toFixed(1)}" stroke="${col}" stroke-width="1.2"/>`;
          svg += `<line x1="${xHi.toFixed(1)}" y1="${(y - 3.5).toFixed(1)}" x2="${xHi.toFixed(1)}" y2="${(y + 3.5).toFixed(1)}" stroke="${col}" stroke-width="1.2"/>`;
          const sz = Math.max(3.5, Math.min(5.6, 3.0 + Math.log10(Math.max(10, it.n)) * 0.95));
          svg += `<rect x="${(xPt - sz).toFixed(1)}" y="${(y - sz).toFixed(1)}" width="${(sz * 2).toFixed(1)}" height="${(sz * 2).toFixed(1)}" fill="${col}" stroke="#FFFFFF" stroke-width="0.9"/>`;
          svg += `</g>`;
          svg += `<text x="${plotR + 14}" y="${(y + 3.5).toFixed(1)}" font-size="10" font-weight="${sig ? 700 : 400}" fill="${sig ? col : '#222222'}">${it.hr.toFixed(2)} (${it.lo.toFixed(2)}–${it.hi.toFixed(2)})</text>`;
          const pTxt = isSub && it.pInteraction != null ? `${fmtP(it.p)} / ${fmtP(it.pInteraction)}` : `${fmtP(it.p)}${pStars(it.p) ? ' ' + pStars(it.p) : ''}`;
          svg += `<text x="${W - 18}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" font-weight="${sig ? 700 : 400}" fill="${sig ? col : '#444444'}">${esc(pTxt)}</text>`;
        } else {
          svg += `<text x="${plotL + plotW / 2}" y="${(y + 3.5).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="#999999">事件不足 / 未收敛</text>`;
        }
      });
    }

    /* 底线 + 对数 X 轴外向短刻度 */
    svg += `<line x1="14" y1="${botY}" x2="${W - 14}" y2="${botY}" stroke="#111111" stroke-width="1.4"/>`;
    [0.1, 0.25, 0.5, 1, 2, 4, 10].forEach(tk => {
      svg += pt.xTick(xOfHr(tk), botY, String(tk), 4.5);
    });
    svg += `<text x="${plotL + 6}" y="${botY + 34}" font-size="9.5" font-weight="700" fill="${th.primary}">← Protective (HR &lt; 1)</text>`;
    svg += `<text x="${plotR - 6}" y="${botY + 34}" text-anchor="end" font-size="9.5" font-weight="700" fill="${th.accent}">Higher Risk (HR &gt; 1) →</text>`;
    svg += `</svg>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>建模模式 ${selHtml("ResearchBioinfo.setCox('mode',this.value)", ST.cox.mode, [['univariate', '单因素 Cox 森林图'], ['multivariable', '多因素调整 Cox 回归'], ['subgroup', '亚组交互森林图 (Subgroup)']])}</label>
        <label>生存终点 ${selHtml("ResearchBioinfo.setCox('endpoint',this.value)", ST.cox.endpoint, [['crpc', 'CRPC-FS 无去势抵抗'], ['bcr', 'BCR-FS 无生化复发'], ['met', 'MFS 无转移生存'], ['os', 'OS 总生存'], ['css', 'CSS 肿瘤特异性生存']])}</label>
        <label>起始时间 ${selHtml("ResearchBioinfo.setCox('origin',this.value)", ST.cox.origin, [['diag', '初诊日期'], ['surg', '根治术日期'], ['rt', '放疗结束日'], ['adt', '首次ADT日期']])}</label>
        ${ST.cox.mode === 'subgroup' ? `<label>比较组别 ${selHtml("ResearchBioinfo.setCox('contrast',this.value)", ST.cox.contrast, [['arpi_vs_adt', 'ADT+ARPI vs 单纯ADT'], ['rp_vs_rt', '根治手术 vs 放疗'], ['high_isup', 'ISUP 4–5 vs 1–3'], ['m1_vs_m0', 'M1 vs M0']])}</label>` : ''}
        <div class="rl-exp-group">${exportBtns('#rlCoxSvg', 'Cox_Forest_' + ST.cox.mode)}</div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">模型可评估例数<b>${data.totalEligible}</b></div>
        <div class="rl-stat-badge">终点事件数<b>${data.totalEvents}</b></div>
        ${data.cIndex != null ? `<div class="rl-stat-badge">多因素 Harrell's C-index<b>${data.cIndex.toFixed(3)}</b></div>` : ''}
        ${isSub ? `<div class="rl-stat-badge">比较对照<b>${esc(data.contrastLabel)}</b></div>` : ''}
      </div>
      ${svg}
      <div class="ws2-muted" style="margin-top:8px">Breslow 偏似然 Newton-Raphson 精确求解（含轻量 L2 正则）；采用 NEJM / Nature Medicine 三线森林图排版规范。</div>
    </div>`;
  }

  /* ==================== 2. 竞争风险累积发生率 (Aalen-Johansen CIF) ==================== */
  async function loadCif(body, filters, seq, checkSeq) {
    const data = await api('/api/research/cif', {
      method: 'POST',
      body: JSON.stringify({ ...ST.cif, filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();

    const W = 860, H = 360, pad = { t: 36, r: 28, b: 50, l: 62 };
    const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const maxT = Math.max(12, data.ticks[data.ticks.length - 1] || data.maxTime || 12);
    const xOf = t => pad.l + (t / maxT) * plotW;
    const yOf = p => pad.t + (1 - p) * plotH;

    let svg = pt.svgOpen('rlCifSvg', W, H, 920);
    svg += pt.panelHeader('a', `Competing Risks Cumulative Incidence (${esc(data.primaryLabel)})`, 14, 22);
    svg += pt.lAxes(pad.l, pad.t, W - pad.r, H - pad.b);

    for (let i = 0; i <= 5; i++) {
      const v = i * 0.2;
      svg += pt.yTick(pad.l, yOf(v), Math.round(v * 100) + '%');
    }
    data.ticks.forEach(tk => { svg += pt.xTick(xOf(tk), H - pad.b, String(tk)); });
    svg += `<text class="pub-axlbl" x="${pad.l + plotW / 2}" y="${H - 10}" text-anchor="middle">Time from Diagnosis (months)  ·  Solid: ${esc(data.primaryLabel)}, Dashed: Competing Death</text>`;
    svg += `<text class="pub-axlbl" x="18" y="${pad.t + plotH / 2}" text-anchor="middle" transform="rotate(-90 18 ${pad.t + plotH / 2})">Cumulative Incidence (%)</text>`;

    (data.groups || []).forEach((g, gi) => {
      const col = pt.color(gi);
      const drawStep = (key, dash, sw) => {
        if (!g.points || !g.points.length) return;
        let d = '', prev = 0;
        g.points.forEach((p, idx) => {
          const x = xOf(Math.min(maxT, p.t)), yPrev = yOf(prev), yCur = yOf(p[key]);
          d += idx === 0 ? `M${x.toFixed(1)},${yCur.toFixed(1)}` : ` L${x.toFixed(1)},${yPrev.toFixed(1)} L${x.toFixed(1)},${yCur.toFixed(1)}`;
          prev = p[key];
        });
        svg += `<path d="${d}" fill="none" stroke="${col}" stroke-width="${sw}" ${dash ? `stroke-dasharray="${dash}" opacity="0.72"` : ''}/>`;
      };
      drawStep('cif1', '', 2.1);
      if (g.competingEvents > 0) drawStep('cif2', '4.5,3', 1.3);
      const ly = pad.t + 14 + gi * 17;
      svg += `<line x1="${pad.l + 14}" y1="${ly - 3}" x2="${pad.l + 30}" y2="${ly - 3}" stroke="${col}" stroke-width="2.2"/>`;
      svg += `<text x="${pad.l + 36}" y="${ly}" font-size="10">${esc(g.label)} (<tspan class="pub-it">n</tspan>=${g.n}, E₁=${g.primaryEvents}, E₂=${g.competingEvents})</text>`;
    });
    if (data.causeSpecificLogRank && data.causeSpecificLogRank.p != null) {
      svg += `<text x="${W - pad.r - 8}" y="${pad.t + 14}" text-anchor="end" font-size="11" font-weight="700">Cause-specific ${pt.fmtPSvg(data.causeSpecificLogRank.p)}</text>`;
    }
    svg += `</svg>`;

    const tbl = `<div class="ws2-table-wrap" style="margin-top:10px"><table class="ws2-table"><thead><tr><th>分组</th><th>n</th><th>主要事件</th><th>竞争死亡</th><th>1年 / 3年 / 5年主事件 CIF</th><th>1年 / 3年 / 5年竞争事件 CIF</th></tr></thead><tbody>` +
      (data.groups || []).map((g, gi) => `<tr><td><span style="display:inline-block;width:10px;height:10px;background:${pt.color(gi)};margin-right:6px"></span><b>${esc(g.label)}</b></td><td>${g.n}</td><td>${g.primaryEvents}</td><td>${g.competingEvents}</td><td><b>${g.rates1.m12}% / ${g.rates1.m36}% / ${g.rates1.m60}%</b></td><td>${g.rates2.m12}% / ${g.rates2.m36}% / ${g.rates2.m60}%</td></tr>`).join('') +
      `</tbody></table></div>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>主要关注事件 ${selHtml("ResearchBioinfo.setCif('primary',this.value)", ST.cif.primary, [['crpc', 'CRPC 去势抵抗'], ['bcr', 'BCR 生化复发'], ['met', 'Metastasis 转移进展'], ['css', '前列腺癌特异性死亡 (CSS)']])}</label>
        <label>分层维度 ${selHtml("ResearchBioinfo.setCif('groupBy',this.value)", ST.cif.groupBy, [['risk', 'CSCO 风险分层'], ['age', '诊断年龄段'], ['cci', 'Charlson 共病负荷'], ['mstage', 'M0 vs M1'], ['treatment', '一线治疗'], ['none', '全队列']])}</label>
        <div class="rl-exp-group">${exportBtns('#rlCifSvg', 'CompetingRisks_CIF')}</div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">可评估例数<b>${data.eligible}</b></div>
        <div class="rl-stat-badge">全队列 3年主事件 CIF<b>${data.overall.rates1.m36}%</b></div>
        <div class="rl-stat-badge">全队列 3年竞争事件 CIF<b>${data.overall.rates2.m36}%</b></div>
        <div class="rl-stat-badge">Cause-specific Log-Rank P<b>${fmtP(data.causeSpecificLogRank && data.causeSpecificLogRank.p)}</b></div>
      </div>
      ${svg}
      ${tbl}
    </div>`;
  }

  /* ==================== 3. 预测模型四联图 (ROC / Calibration / DCA / Nomogram) ==================== */
  async function loadNomogram(body, filters, seq, checkSeq) {
    const data = await api('/api/research/nomogram', {
      method: 'POST',
      body: JSON.stringify({ ...ST.nomo, filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const th = pt.current();

    const ctrl = `<div class="rl-ctrl-bar">
      <label>预测临床结局 ${selHtml("ResearchBioinfo.setNomo('target',this.value)", ST.nomo.target, [['crpc', 'CRPC 去势抵抗风险'], ['bcr', 'BCR 生化复发风险'], ['metastasis', '远处转移风险'], ['adverse_path', '不良病理特征 (ECE/SVI/切缘/pN1)'], ['psa90', 'PSA90 深度缓解概率']])}</label>
      <div class="rl-exp-group">${exportBtns('#rlRocSvg', 'Model_ROC', 'ROC')}${exportBtns('#rlNomoSvg', 'Nomogram', '列线图')}</div>
    </div>`;

    if (!data.evaluable) {
      body.innerHTML = `<div class="rl-panel">${ctrl}<div class="ws2-empty">${esc(data.message || '样本不足无法建模')}</div></div>`;
      return;
    }

    /* (a) 多模型 ROC */
    const drawRoc = () => {
      const W = 380, H = 320, p = { t: 32, r: 18, b: 48, l: 52 };
      const pw = W - p.l - p.r, ph = H - p.t - p.b;
      const x = v => p.l + v * pw, y = v => p.t + (1 - v) * ph;
      let s = pt.svgOpen('rlRocSvg', W, H);
      s += pt.panelHeader('a', 'ROC Discrimination', 10, 20);
      s += pt.lAxes(p.l, p.t, W - p.r, H - p.b);
      [0, 0.25, 0.5, 0.75, 1].forEach(v => {
        s += pt.yTick(p.l, y(v), v.toFixed(2));
        s += pt.xTick(x(v), H - p.b, v.toFixed(2));
      });
      s += `<line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke="#999999" stroke-width="0.9" stroke-dasharray="4,3"/>`;
      const series = [
        { key: 'full', name: 'Multivariable', col: pt.color(0), sw: 2.3, dash: '' },
        { key: 'psa', name: 'PSA alone', col: pt.color(3), sw: 1.6, dash: '5,3' },
        { key: 'isup', name: 'ISUP alone', col: pt.color(2), sw: 1.6, dash: '2,2' }
      ];
      series.forEach((sr, idx) => {
        const obj = data.roc[sr.key];
        if (!obj || !obj.curve || !obj.curve.length) return;
        const d = obj.curve.map((q, i) => (i ? 'L' : 'M') + x(q.fpr).toFixed(1) + ',' + y(q.tpr).toFixed(1)).join(' ');
        s += `<path d="${d}" fill="none" stroke="${sr.col}" stroke-width="${sr.sw}" ${sr.dash ? `stroke-dasharray="${sr.dash}"` : ''}/>`;
        const ly = H - p.b - 44 + idx * 15;
        s += `<line x1="${p.l + pw - 168}" y1="${ly}" x2="${p.l + pw - 150}" y2="${ly}" stroke="${sr.col}" stroke-width="${sr.sw}" ${sr.dash ? `stroke-dasharray="${sr.dash}"` : ''}/>`;
        s += `<text x="${p.l + pw - 144}" y="${ly + 3.2}" font-size="9.5" font-weight="600">${sr.name} (AUC=${obj.auc != null ? obj.auc.toFixed(3) : '—'})</text>`;
      });
      s += `<text class="pub-axlbl" x="${p.l + pw / 2}" y="${H - 10}" text-anchor="middle">1 − Specificity (FPR)</text>`;
      s += `<text class="pub-axlbl" x="14" y="${p.t + ph / 2}" text-anchor="middle" transform="rotate(-90 14 ${p.t + ph / 2})">Sensitivity (TPR)</text>`;
      return s + '</svg>';
    };

    /* (b) 校准曲线 Calibration */
    const drawCal = () => {
      const W = 380, H = 320, p = { t: 32, r: 18, b: 48, l: 52 };
      const pw = W - p.l - p.r, ph = H - p.t - p.b;
      const x = v => p.l + v * pw, y = v => p.t + (1 - v) * ph;
      let s = pt.svgOpen('rlCalSvg', W, H);
      s += pt.panelHeader('b', `Calibration (Brier = ${data.brier})`, 10, 20);
      s += pt.lAxes(p.l, p.t, W - p.r, H - p.b);
      [0, 0.25, 0.5, 0.75, 1].forEach(v => {
        s += pt.yTick(p.l, y(v), Math.round(v * 100) + '%');
        s += pt.xTick(x(v), H - p.b, Math.round(v * 100) + '%');
      });
      s += `<line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke="#999999" stroke-width="0.9" stroke-dasharray="4,3"/>`;
      const cal = data.calibration || [];
      if (cal.length) {
        const d = cal.map((c, i) => (i ? 'L' : 'M') + x(c.pred).toFixed(1) + ',' + y(c.obs).toFixed(1)).join(' ');
        s += `<path d="${d}" fill="none" stroke="${th.primary}" stroke-width="2.1"/>`;
        cal.forEach(c => {
          s += `<line x1="${x(c.pred).toFixed(1)}" y1="${y(c.lo).toFixed(1)}" x2="${x(c.pred).toFixed(1)}" y2="${y(c.hi).toFixed(1)}" stroke="${th.primary}" stroke-width="1.2" opacity="0.7"/>`;
          s += `<circle cx="${x(c.pred).toFixed(1)}" cy="${y(c.obs).toFixed(1)}" r="4" fill="${th.accent}" stroke="#FFFFFF" stroke-width="1.2"><title>Bin ${c.bin} (n=${c.n}): Pred ${(c.pred * 100).toFixed(1)}% vs Obs ${(c.obs * 100).toFixed(1)}%</title></circle>`;
        });
      }
      s += `<text class="pub-axlbl" x="${p.l + pw / 2}" y="${H - 10}" text-anchor="middle">Predicted Probability</text>`;
      s += `<text class="pub-axlbl" x="14" y="${p.t + ph / 2}" text-anchor="middle" transform="rotate(-90 14 ${p.t + ph / 2})">Observed Frequency</text>`;
      return s + '</svg>';
    };

    /* (c) 临床决策曲线 DCA */
    const drawDca = () => {
      const W = 380, H = 320, p = { t: 32, r: 18, b: 48, l: 52 };
      const pw = W - p.l - p.r, ph = H - p.t - p.b;
      const dca = data.dca || [];
      const maxNb = Math.max(0.25, ...dca.map(d => Math.max(d.model, d.all))) * 1.15;
      const minNb = -0.05;
      const x = t => p.l + ((t - 0.05) / 0.8) * pw;
      const y = nb => p.t + (1 - (Math.max(minNb, Math.min(maxNb, nb)) - minNb) / (maxNb - minNb)) * ph;
      let s = pt.svgOpen('rlDcaSvg', W, H);
      s += pt.panelHeader('c', 'Decision Curve Analysis (DCA)', 10, 20);
      s += pt.lAxes(p.l, p.t, W - p.r, H - p.b);
      for (let i = 0; i <= 4; i++) {
        const v = minNb + ((maxNb - minNb) * i) / 4;
        s += pt.yTick(p.l, y(v), v.toFixed(2));
      }
      [0.1, 0.3, 0.5, 0.7].forEach(t => { s += pt.xTick(x(t), H - p.b, Math.round(t * 100) + '%'); });
      s += `<line x1="${p.l}" y1="${y(0).toFixed(1)}" x2="${W - p.r}" y2="${y(0).toFixed(1)}" stroke="#666666" stroke-width="1.0"/>`;
      if (dca.length) {
        const dAll = dca.map((d, i) => (i ? 'L' : 'M') + x(d.pt).toFixed(1) + ',' + y(d.all).toFixed(1)).join(' ');
        const dMod = dca.map((d, i) => (i ? 'L' : 'M') + x(d.pt).toFixed(1) + ',' + y(d.model).toFixed(1)).join(' ');
        s += `<path d="${dAll}" fill="none" stroke="${th.neutral}" stroke-width="1.5" stroke-dasharray="4,3"/>`;
        s += `<path d="${dMod}" fill="none" stroke="${th.accent}" stroke-width="2.3"/>`;
      }
      const lx = W - p.r - 110;
      s += `<line x1="${lx}" y1="${p.t + 10}" x2="${lx + 16}" y2="${p.t + 10}" stroke="${th.accent}" stroke-width="2.2"/><text x="${lx + 21}" y="${p.t + 13}" font-size="9.2" font-weight="600">Model</text>`;
      s += `<line x1="${lx}" y1="${p.t + 24}" x2="${lx + 16}" y2="${p.t + 24}" stroke="${th.neutral}" stroke-width="1.5" stroke-dasharray="4,3"/><text x="${lx + 21}" y="${p.t + 27}" font-size="9.2">Treat All</text>`;
      s += `<line x1="${lx}" y1="${p.t + 38}" x2="${lx + 16}" y2="${p.t + 38}" stroke="#666666" stroke-width="1"/><text x="${lx + 21}" y="${p.t + 41}" font-size="9.2">Treat None</text>`;
      s += `<text class="pub-axlbl" x="${p.l + pw / 2}" y="${H - 10}" text-anchor="middle">Threshold Probability</text>`;
      s += `<text class="pub-axlbl" x="14" y="${p.t + ph / 2}" text-anchor="middle" transform="rotate(-90 14 ${p.t + ph / 2})">Net Benefit</text>`;
      return s + '</svg>';
    };

    /* (d) 列线图 Nomogram */
    const drawNomo = () => {
      const axes = data.nomogram.axes || [];
      const W = 960, rowH = 42, H = 114 + (axes.length + 2) * rowH;
      const xL = 188, xR = 768, spanW = xR - xL;
      const xPts = v => xL + (v / 100) * spanW;
      let s = pt.svgOpen('rlNomoSvg', W, H, 960);
      s += pt.panelHeader('d', `Clinical Risk Nomogram (${esc(data.targetLabel)})`, 14, 22);

      const yPts = 58;
      s += `<text x="${xL - 12}" y="${yPts + 3.5}" text-anchor="end" font-size="10.5" font-weight="700">Points</text>`;
      s += `<line x1="${xL}" y1="${yPts}" x2="${xR}" y2="${yPts}" stroke="#111111" stroke-width="1.3"/>`;
      for (let v = 0; v <= 100; v += 20) {
        const px = xPts(v);
        s += `<line x1="${px.toFixed(1)}" y1="${yPts - 5}" x2="${px.toFixed(1)}" y2="${yPts}" stroke="#111111" stroke-width="0.9"/>`;
        s += `<text x="${px.toFixed(1)}" y="${yPts - 8}" text-anchor="middle" font-size="9.2" font-weight="600">${v}</text>`;
      }

      axes.forEach((ax, idx) => {
        const y = yPts + (idx + 1) * rowH;
        const xEnd = xPts(ax.ptsMax);
        const axisLen = Math.max(0, xEnd - xL);
        s += `<text x="${xL - 12}" y="${y + 3.5}" text-anchor="end" font-size="10.2" font-weight="600">${esc(ax.label)}</text>`;
        s += `<line x1="${xL}" y1="${y}" x2="${xEnd.toFixed(1)}" y2="${y}" stroke="${th.primary}" stroke-width="1.5"/>`;
        const isBinary = (ax.lowEnd === 0 && ax.highEnd === 1) || (ax.lowEnd === 1 && ax.highEnd === 0);
        const ticks = isBinary
          ? [0, 1]
          : (axisLen >= 145 ? [0, 0.25, 0.5, 0.75, 1] : (axisLen >= 72 ? [0, 0.5, 1] : [0, 1]));
        const tightEnds = ticks.length === 2 && axisLen < 34;
        ticks.forEach((t, ti) => {
          const px = xL + t * axisLen;
          const val = ax.lowEnd + t * (ax.highEnd - ax.lowEnd);
          const vTxt = Math.abs(val - Math.round(val)) < 0.05 ? String(Math.round(val)) : val.toFixed(1);
          s += `<line x1="${px.toFixed(1)}" y1="${y - 3.5}" x2="${px.toFixed(1)}" y2="${y + 3.5}" stroke="${th.primary}" stroke-width="1.1"/>`;
          if (tightEnds) {
            const tx = ti === 0 ? px - 2 : px + 2;
            const anc = ti === 0 ? 'end' : 'start';
            s += `<text x="${tx.toFixed(1)}" y="${y + 14}" text-anchor="${anc}" font-size="8.8" fill="#333333">${vTxt}</text>`;
          } else {
            s += `<text x="${px.toFixed(1)}" y="${y + 14}" text-anchor="middle" font-size="8.8" fill="#333333">${vTxt}</text>`;
          }
        });
        const orX = Math.min(xR + 10, xEnd + 10);
        s += `<text x="${orX.toFixed(1)}" y="${y + 3.5}" font-size="8.8" fill="#555555">OR=${ax.or} (${pt.fmtPSvg(ax.p)})</text>`;
      });

      const yTot = yPts + (axes.length + 1) * rowH + 8;
      const totMax = Math.max(100, data.nomogram.totalPtsMax || 100);
      const xTot = v => xL + (v / totMax) * spanW;
      s += `<text x="${xL - 12}" y="${yTot + 3.5}" text-anchor="end" font-size="10.5" font-weight="700">Total Points</text>`;
      s += `<line x1="${xL}" y1="${yTot}" x2="${xR}" y2="${yTot}" stroke="#111111" stroke-width="1.3"/>`;
      for (let i = 0; i <= 5; i++) {
        const v = Math.round((totMax * i) / 5);
        const px = xTot(v);
        s += `<line x1="${px.toFixed(1)}" y1="${yTot}" x2="${px.toFixed(1)}" y2="${yTot + 4.5}" stroke="#111111" stroke-width="0.9"/>`;
        s += `<text x="${px.toFixed(1)}" y="${yTot + 15}" text-anchor="middle" font-size="9.2">${v}</text>`;
      }

      const yProb = yTot + rowH + 10;
      s += `<text x="${xL - 12}" y="${yProb + 3.5}" text-anchor="end" font-size="10.5" font-weight="700" fill="${th.accent}">Predicted Risk</text>`;
      const rMap = data.nomogram.riskMapping || [];
      if (rMap.length >= 2) {
        const x0 = xTot(rMap[0].pts), x1 = xTot(rMap[rMap.length - 1].pts);
        s += `<line x1="${x0.toFixed(1)}" y1="${yProb}" x2="${x1.toFixed(1)}" y2="${yProb}" stroke="${th.accent}" stroke-width="1.8"/>`;
        const lbls = rMap.map(rm => {
          const px = xTot(rm.pts);
          const txt = Math.round(rm.prob * 100) + '%';
          return { px, txt, w: txt.length * 5.6 + 6 };
        });
        /* 检查单行是否拥挤；拥挤时自动上下交错排布并做同侧防碰撞过滤 */
        let needStagger = false;
        for (let i = 1; i < lbls.length; i++) {
          if (lbls[i].px - lbls[i - 1].px < (lbls[i].w + lbls[i - 1].w) / 2 + 2) {
            needStagger = true;
            break;
          }
        }
        /* 先绘制所有刻度短线 */
        lbls.forEach(item => {
          s += `<line x1="${item.px.toFixed(1)}" y1="${yProb - 4}" x2="${item.px.toFixed(1)}" y2="${yProb + 4}" stroke="${th.accent}" stroke-width="1.2"/>`;
        });
        /* 再按防碰撞策略放置刻度文字（始终优先保留首尾端点的百分比） */
        const placedTop = [];
        const placedBot = [];
        const canPlace = (arr, x, w) => arr.every(p => Math.abs(p.x - x) >= (p.w + w) / 2 + 3);
        const order = [0, lbls.length - 1];
        for (let i = 1; i < lbls.length - 1; i++) order.push(i);
        order.forEach(idx => {
          const item = lbls[idx];
          if (!needStagger) {
            if (canPlace(placedBot, item.px, item.w)) {
              placedBot.push({ x: item.px, w: item.w });
              s += `<text x="${item.px.toFixed(1)}" y="${yProb + 15}" text-anchor="middle" font-size="9.0" font-weight="700" fill="${th.accent}">${item.txt}</text>`;
            }
          } else {
            const preferTop = idx % 2 === 1;
            const first = preferTop ? placedTop : placedBot;
            const second = preferTop ? placedBot : placedTop;
            if (canPlace(first, item.px, item.w)) {
              first.push({ x: item.px, w: item.w });
              const ly = preferTop ? (yProb - 8) : (yProb + 15);
              s += `<text x="${item.px.toFixed(1)}" y="${ly}" text-anchor="middle" font-size="8.8" font-weight="700" fill="${th.accent}">${item.txt}</text>`;
            } else if (canPlace(second, item.px, item.w)) {
              second.push({ x: item.px, w: item.w });
              const ly = preferTop ? (yProb + 15) : (yProb - 8);
              s += `<text x="${item.px.toFixed(1)}" y="${ly}" text-anchor="middle" font-size="8.8" font-weight="700" fill="${th.accent}">${item.txt}</text>`;
            }
          }
        });
      }
      return s + '</svg>';
    };

    const full = data.roc.full;
    body.innerHTML = `<div class="rl-panel">
      ${ctrl}
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">建模完整样本<b>${data.n}（事件 ${data.events}, ${data.prevalence}%）</b></div>
        <div class="rl-stat-badge">联合模型 AUC<b>${full.auc != null ? `${full.auc.toFixed(3)} (95%CI ${full.lo}–${full.hi})` : '—'}</b></div>
        <div class="rl-stat-badge">Brier 校准评分<b>${data.brier}</b></div>
        ${full.youden ? `<div class="rl-stat-badge">Youden 最佳截断<b>灵敏度 ${full.youden.sens}% / 特异度 ${full.youden.spec}%</b></div>` : ''}
      </div>
      <div class="rl-grid-3">${drawRoc()}${drawCal()}${drawDca()}</div>
      <div style="margin-top:12px;border-top:1px solid #e5e5e5;padding-top:12px">${drawNomo()}</div>
    </div>`;
  }

  /* ==================== 4. 生物标志物 RdBu 相关性热图 & 分组小提琴箱线图 ==================== */
  async function loadBiomarker(body, filters, seq, checkSeq) {
    const data = await api('/api/research/biomarker', {
      method: 'POST',
      body: JSON.stringify({ ...ST.bio, filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();

    /* (a) ColorBrewer RdBu 相关性热图 + Colorbar */
    const labels = data.corrLabels || [];
    const mat = data.corrMatrix || [];
    const nC = labels.length;
    const cell = 36, padL = 104, padT = 92;
    const hW = Math.max(380, padL + nC * cell + 30);
    const hH = Math.max(260, padT + nC * cell + 44);
    let heatSvg = pt.svgOpen('rlCorrSvg', hW, hH, 580);
    heatSvg += pt.panelHeader('a', 'Spearman Rank Correlation Matrix (RdBu)', 10, 20);
    if (nC < 2) {
      heatSvg += `<text x="${hW / 2}" y="130" text-anchor="middle" font-size="11" class="pub-muted">可用数值标志物不足</text>`;
    } else {
      labels.forEach((lb, i) => {
        const y = padT + i * cell + cell / 2;
        const x = padL + i * cell + cell / 2;
        heatSvg += `<text x="${padL - 6}" y="${(y + 3.2).toFixed(1)}" text-anchor="end" font-size="9.2" font-weight="600">${esc(lb.label.slice(0, 9))}</text>`;
        heatSvg += `<text x="${x.toFixed(1)}" y="${padT - 8}" text-anchor="start" font-size="9.2" font-weight="600" transform="rotate(-42 ${x.toFixed(1)} ${padT - 8})">${esc(lb.label.slice(0, 9))}</text>`;
        for (let j = 0; j < nC; j++) {
          const item = mat[i][j] || {};
          const bg = pt.rdbu(item.r, 1);
          const dark = item.r != null && Math.abs(item.r) > 0.52;
          heatSvg += `<g><title>${esc(`${labels[i].label} × ${labels[j].label}: Spearman r=${item.r ?? '—'}, P=${fmtP(item.p)}, n=${item.n || 0}`)}</title>`;
          heatSvg += `<rect x="${padL + j * cell}" y="${padT + i * cell}" width="${cell - 1}" height="${cell - 1}" fill="${bg}" stroke="#FFFFFF" stroke-width="0.8"/>`;
          if (item.r != null) {
            heatSvg += `<text x="${padL + j * cell + cell / 2}" y="${padT + i * cell + cell / 2 + 1.5}" text-anchor="middle" font-size="8.5" font-weight="${i === j ? 700 : 600}" fill="${dark ? '#FFFFFF' : '#111111'}">${i === j ? '1.0' : item.r.toFixed(2)}</text>`;
            if (i !== j && item.p != null && item.p < 0.05) {
              heatSvg += `<text x="${padL + j * cell + cell / 2}" y="${padT + i * cell + cell - 3.5}" text-anchor="middle" font-size="7.8" font-weight="800" fill="${dark ? '#FFFFFF' : '#111111'}">${pStars(item.p)}</text>`;
            }
          }
          heatSvg += `</g>`;
        }
      });
      heatSvg += pt.colorbar(padL, padT + nC * cell + 14, Math.min(200, nC * cell), 10, 'rdbu', '−1.0', '0', '+1.0', 'Spearman ρ');
    }
    heatSvg += `</svg>`;

    /* (b) 分组小提琴 + 内嵌白色箱线图 (Nature/Cell style) */
    const groups = data.groups || [];
    const vW = 540, vH = 380, vp = { t: 36, r: 22, b: 60, l: 60 };
    const vpw = vW - vp.l - vp.r, vph = vH - vp.t - vp.b;
    let vMin = Infinity, vMax = -Infinity;
    groups.forEach(g => { if (g.min < vMin) vMin = g.min; if (g.max > vMax) vMax = g.max; });
    if (!Number.isFinite(vMin)) { vMin = 0; vMax = 10; }
    const padSpan = Math.max(0.2, (vMax - vMin) * 0.08);
    vMin -= padSpan; vMax += padSpan;
    const yV = v => vp.t + (1 - (v - vMin) / Math.max(1e-6, vMax - vMin)) * vph;

    let vioSvg = pt.svgOpen('rlVioSvg', vW, vH, 580);
    vioSvg += pt.panelHeader('b', `${esc(data.metricLabel)} Distribution by Group`, 10, 20);
    vioSvg += `<text x="${vW - vp.r}" y="20" text-anchor="end" font-size="10" font-weight="700">Kruskal–Wallis ${pt.fmtPSvg(data.kwP)}</text>`;
    vioSvg += pt.lAxes(vp.l, vp.t, vW - vp.r, vH - vp.b);
    for (let i = 0; i <= 4; i++) {
      const val = vMin + ((vMax - vMin) * i) / 4;
      vioSvg += pt.yTick(vp.l, yV(val), Math.abs(val) >= 100 ? val.toFixed(0) : val.toFixed(1));
    }
    vioSvg += `<text class="pub-axlbl" x="15" y="${vp.t + vph / 2}" text-anchor="middle" transform="rotate(-90 15 ${vp.t + vph / 2})">${esc(data.metricLabel)} (${esc(data.metricUnit)})</text>`;

    if (groups.length) {
      const slotW = vpw / groups.length;
      const maxHalf = Math.min(34, slotW * 0.38);
      groups.forEach((g, idx) => {
        const col = pt.color(idx);
        const cx = vp.l + (idx + 0.5) * slotW;
        if (g.kde && g.kde.length > 2) {
          const right = g.kde.map(q => `${(cx + q.d * maxHalf).toFixed(1)},${yV(q.x).toFixed(1)}`).join(' ');
          const left = g.kde.slice().reverse().map(q => `${(cx - q.d * maxHalf).toFixed(1)},${yV(q.x).toFixed(1)}`).join(' ');
          vioSvg += `<polygon points="${right} ${left}" fill="${col}" opacity="0.28" stroke="${col}" stroke-width="1.2"/>`;
        }
        (g.jitter || []).forEach((jv, ji) => {
          const jx = cx + (((ji * 37) % 19) - 9) * (maxHalf * 0.042);
          vioSvg += `<circle cx="${jx.toFixed(1)}" cy="${yV(jv).toFixed(1)}" r="1.6" fill="${col}" opacity="0.55"/>`;
        });
        /* 经典 Nature 小提琴内嵌白箱 + 黑中位线 */
        vioSvg += `<line x1="${cx.toFixed(1)}" y1="${yV(g.wLo).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yV(g.wHi).toFixed(1)}" stroke="#111111" stroke-width="1.2"/>`;
        const by1 = yV(g.q3), by2 = yV(g.q1);
        vioSvg += `<rect x="${(cx - 6.5).toFixed(1)}" y="${by1.toFixed(1)}" width="13" height="${Math.max(2, by2 - by1).toFixed(1)}" fill="#FFFFFF" stroke="#111111" stroke-width="1.1"><title>${esc(`${g.label} (n=${g.n}): Median ${g.median}, IQR [${g.q1}, ${g.q3}], Mean ${g.mean}`)}</title></rect>`;
        vioSvg += `<line x1="${(cx - 6.5).toFixed(1)}" y1="${yV(g.median).toFixed(1)}" x2="${(cx + 6.5).toFixed(1)}" y2="${yV(g.median).toFixed(1)}" stroke="#111111" stroke-width="2.2"/>`;
        vioSvg += `<line class="pub-tick" x1="${cx.toFixed(1)}" y1="${vH - vp.b}" x2="${cx.toFixed(1)}" y2="${vH - vp.b + 4.5}"/>`;
        vioSvg += `<text x="${cx.toFixed(1)}" y="${vH - vp.b + 17}" text-anchor="middle" font-size="9.5" font-weight="600">${esc(g.label.slice(0, 8))}</text>`;
        vioSvg += `<text x="${cx.toFixed(1)}" y="${vH - vp.b + 30}" text-anchor="middle" font-size="8.8" fill="#555555"><tspan class="pub-it">n</tspan>=${g.n}</text>`;
      });
    } else {
      vioSvg += `<text x="${vp.l + vpw / 2}" y="${vp.t + vph / 2}" text-anchor="middle" font-size="11" class="pub-muted">该指标暂无有效观测值</text>`;
    }
    vioSvg += `</svg>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>分组对比指标 ${selHtml("ResearchBioinfo.setBio('metric',this.value)", ST.bio.metric, (data.availableMetrics || []).map(m => [m.key, m.label + (m.unit ? ' (' + m.unit + ')' : '')]))}</label>
        <label>分组维度 ${selHtml("ResearchBioinfo.setBio('groupBy',this.value)", ST.bio.groupBy, [['risk', 'CSCO 风险分层'], ['isup', 'ISUP 分级'], ['mstage', 'M0 vs M1'], ['disease', '当前疾病状态'], ['treatment', '一线治疗'], ['age', '年龄段']])}</label>
        <label style="cursor:pointer"><input type="checkbox"${ST.bio.logScale ? ' checked' : ''} onchange="ResearchBioinfo.setBio('logScale',this.checked)"> 对数轴 log₁₀</label>
        <div class="rl-exp-group">${exportBtns('#rlCorrSvg', 'Spearman_Heatmap', '热图')}${exportBtns('#rlVioSvg', 'Biomarker_Violin', '小提琴')}</div>
      </div>
      <div class="rl-grid-2">${heatSvg}${vioSvg}</div>
      <div class="ws2-muted" style="margin-top:8px">左图采用 ColorBrewer RdBu 蓝-白-红无红绿盲区色带（* P&lt;0.05，** P&lt;0.01，*** P&lt;0.001）；右图采用经典 Nature/Cell 透明小提琴 + 内嵌白箱中位线排版。</div>
    </div>`;
  }

  /* ==================== 5. 纵向群体轨迹 (PSA / 睾酮 / 化验 / PRO-QoL) ==================== */
  async function loadTrajectory(body, filters, seq, checkSeq) {
    const data = await api('/api/research/trajectory', {
      method: 'POST',
      body: JSON.stringify({ biomarker: ST.traj.biomarker, alignTo: ST.traj.alignTo, groupBy: ST.traj.groupBy, filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const th = pt.current();

    const useLog = ST.traj.logY && ['psa', 'testo', 'ALP', 'LDH'].includes(data.biomarker);
    const groups = data.groups || [];
    const W = 860, H = 365, pad = { t: 36, r: 26, b: 50, l: 64 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    const allVals = [];
    groups.forEach(g => g.points.forEach(q => {
      if (q.q1 != null) allVals.push(q.q1);
      if (q.q3 != null) allVals.push(q.q3);
      if (q.median != null) allVals.push(q.median);
    }));
    const tf = v => useLog ? Math.log10(Math.max(0.01, v)) : v;
    let yMin = allVals.length ? Math.min(...allVals.map(tf)) : 0;
    let yMax = allVals.length ? Math.max(...allVals.map(tf)) : 10;
    const span = Math.max(0.4, yMax - yMin);
    yMin -= span * 0.1; yMax += span * 0.12;

    const maxM = 60;
    const xOf = m => pad.l + (Math.min(maxM, Math.max(0, m)) / maxM) * pw;
    const yOf = v => pad.t + (1 - (tf(v) - yMin) / Math.max(1e-6, yMax - yMin)) * ph;

    let svg = pt.svgOpen('rlTrajSvg', W, H, 920);
    svg += pt.panelHeader('a', `Longitudinal ${esc(data.label)} Trajectory (Median &amp; IQR)`, 14, 22);
    svg += pt.lAxes(pad.l, pad.t, W - pad.r, H - pad.b);

    for (let i = 0; i <= 4; i++) {
      const lv = yMin + ((yMax - yMin) * i) / 4;
      const y = pad.t + (1 - i / 4) * ph;
      const raw = useLog ? Math.pow(10, lv) : lv;
      const txt = raw < 0.1 ? raw.toFixed(2) : raw < 10 ? raw.toFixed(1) : raw.toFixed(0);
      svg += pt.yTick(pad.l, y, txt);
    }
    [0, 3, 6, 12, 18, 24, 36, 48, 60].forEach(m => { svg += pt.xTick(xOf(m), H - pad.b, String(m)); });
    svg += `<text class="pub-axlbl" x="${pad.l + pw / 2}" y="${H - 10}" text-anchor="middle">Months from Anchor (T = 0)</text>`;
    svg += `<text class="pub-axlbl" x="16" y="${pad.t + ph / 2}" text-anchor="middle" transform="rotate(-90 16 ${pad.t + ph / 2})">${esc(data.label)} (${esc(data.unit)}${useLog ? ', log₁₀' : ''})</text>`;

    if (data.biomarker === 'testo') {
      const y50 = yOf(50);
      if (y50 >= pad.t && y50 <= H - pad.b) {
        svg += `<line x1="${pad.l}" y1="${y50.toFixed(1)}" x2="${W - pad.r}" y2="${y50.toFixed(1)}" stroke="${th.accent}" stroke-width="1" stroke-dasharray="4,3"/>`;
        svg += `<text x="${W - pad.r - 4}" y="${(y50 - 4).toFixed(1)}" text-anchor="end" font-size="9.2" font-weight="700" fill="${th.accent}">Castration threshold (50 ng/dL)</text>`;
      }
    } else if (data.biomarker === 'DEXA_T') {
      const yOsteo = yOf(-2.5);
      if (yOsteo >= pad.t && yOsteo <= H - pad.b) {
        svg += `<line x1="${pad.l}" y1="${yOsteo.toFixed(1)}" x2="${W - pad.r}" y2="${yOsteo.toFixed(1)}" stroke="${th.accent}" stroke-width="1" stroke-dasharray="4,3"/>`;
        svg += `<text x="${W - pad.r - 4}" y="${(yOsteo - 4).toFixed(1)}" text-anchor="end" font-size="9.2" font-weight="700" fill="${th.accent}">Osteoporosis (T = −2.5)</text>`;
      }
    }

    const colorByLabel = new Map(groups.map((g, gi) => [g.label, pt.color(gi)]));
    if (ST.traj.showSpider) {
      (data.spider || []).forEach(sp => {
        const sc = colorByLabel.get(sp.grp) || '#888888';
        const d = sp.pts.map((q, i) => (i ? 'L' : 'M') + xOf(q.m).toFixed(1) + ',' + yOf(q.v).toFixed(1)).join(' ');
        svg += `<path d="${d}" fill="none" stroke="${sc}" stroke-width="0.85" opacity="0.22"/>`;
      });
    }

    groups.forEach((g, gi) => {
      const col = pt.color(gi);
      const valid = g.points.filter(q => q.median != null && q.n > 0);
      if (!valid.length) return;
      if (valid.length >= 2) {
        const upper = valid.map(q => `${xOf(q.m).toFixed(1)},${yOf(q.q3).toFixed(1)}`).join(' ');
        const lower = valid.slice().reverse().map(q => `${xOf(q.m).toFixed(1)},${yOf(q.q1).toFixed(1)}`).join(' ');
        svg += `<polygon points="${upper} ${lower}" fill="${col}" opacity="0.14"/>`;
      }
      const lineD = valid.map((q, i) => (i ? 'L' : 'M') + xOf(q.m).toFixed(1) + ',' + yOf(q.median).toFixed(1)).join(' ');
      svg += `<path d="${lineD}" fill="none" stroke="${col}" stroke-width="2.2"/>`;
      valid.forEach(q => {
        svg += `<circle cx="${xOf(q.m).toFixed(1)}" cy="${yOf(q.median).toFixed(1)}" r="3.4" fill="${col}" stroke="#FFFFFF" stroke-width="1.2"><title>${esc(`${g.label} @ ${q.m}m (n=${q.n}): Median ${q.median} [IQR ${q.q1}–${q.q3}] ${data.unit}`)}</title></circle>`;
      });
      const ly = pad.t + 14 + gi * 16;
      svg += `<line x1="${W - pad.r - 172}" y1="${ly - 3}" x2="${W - pad.r - 156}" y2="${ly - 3}" stroke="${col}" stroke-width="2.2"/>`;
      svg += `<circle cx="${W - pad.r - 164}" cy="${ly - 3}" r="2.8" fill="${col}" stroke="#FFFFFF" stroke-width="0.9"/>`;
      svg += `<text x="${W - pad.r - 150}" y="${ly}" font-size="10">${esc(g.label)}</text>`;
    });
    svg += `</svg>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>纵向指标 ${selHtml("ResearchBioinfo.setTraj('biomarker',this.value)", ST.traj.biomarker, [
          ['psa', '血清 PSA (ng/mL)'], ['testo', '血清睾酮 (ng/dL)'],
          ['ALP', 'ALP 碱性磷酸酶 (骨代谢)'], ['LDH', 'LDH 乳酸脱氢酶 (瘤负荷)'],
          ['HB', '血红蛋白 Hb (骨髓/贫血)'], ['CREA', '血肌酐 CREA (肾功能)'],
          ['ALT', 'ALT 谷丙转氨酶 (肝功能)'], ['DEXA_T', 'DEXA 骨密度 T 值'],
          ['IPSS', 'IPSS 排尿症状评分'], ['BP_SYS', '收缩压 BP_SYS (心血管)']
        ])}</label>
        <label>时间零点 T=0 ${selHtml("ResearchBioinfo.setTraj('alignTo',this.value)", ST.traj.alignTo, [['diag', '初诊日期'], ['adt', '首次ADT起始'], ['surg', '根治手术日'], ['rt', '放疗结束日']])}</label>
        <label>分组 ${selHtml("ResearchBioinfo.setTraj('groupBy',this.value)", ST.traj.groupBy, [['risk', 'CSCO 风险分层'], ['treatment', '一线治疗'], ['mstage', 'M0 vs M1'], ['crpc', '是否发生 CRPC'], ['none', '全队列']])}</label>
        <label style="cursor:pointer"><input type="checkbox"${ST.traj.showSpider ? ' checked' : ''} onchange="ResearchBioinfo.setTraj('showSpider',this.checked)"> 个体 Spider 抽样</label>
        <label style="cursor:pointer"><input type="checkbox"${ST.traj.logY ? ' checked' : ''} onchange="ResearchBioinfo.setTraj('logY',this.checked)"> 对数轴</label>
        <div class="rl-exp-group">${exportBtns('#rlTrajSvg', 'Trajectory_' + data.biomarker)}</div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">可评估患者<b>${data.evaluablePatients}</b></div>
        <div class="rl-stat-badge">纵向检测总条数<b>${data.totalMeasurements}</b></div>
        <div class="rl-stat-badge">展示口径<b>群体中位数 ± 四分位带 (IQR)</b></div>
      </div>
      ${svg}
    </div>`;
  }

  /* ==================== 6. 分子基因与 IHC OncoPrint 全景图谱 ==================== */
  async function loadOmics(body, filters, seq, checkSeq) {
    const data = await api('/api/research/omics', {
      method: 'POST',
      body: JSON.stringify({ filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const th = pt.current();

    const feats = data.features || [];
    const samples = data.samples || [];
    const labelW = 165, barW = 128, padT = 72, rowH = 22;
    const tileW = samples.length ? Math.max(6, Math.min(28, Math.floor(540 / Math.max(1, samples.length)))) : 20;
    const gridW = Math.max(220, samples.length * tileW);
    const W = labelW + gridW + barW + 30;
    const H = Math.max(220, padT + Math.max(1, feats.length) * rowH + 30);

    let svg = pt.svgOpen('rlOncoSvg', W, H, 940);
    svg += pt.panelHeader('a', `Genomic &amp; IHC Alteration Landscape (OncoPrint · top ${samples.length} tested cases)`, 12, 20);

    if (!feats.length || !samples.length) {
      svg += `<text x="${W / 2}" y="115" text-anchor="middle" font-size="11.5" class="pub-muted">当前筛选队列暂无 NGS 基因检测或 IHC 分子记录</text>`;
    } else {
      svg += `<text x="${labelW - 8}" y="44" text-anchor="end" font-size="9.2" font-weight="700" fill="#444444">M1 Status</text>`;
      svg += `<text x="${labelW - 8}" y="57" text-anchor="end" font-size="9.2" font-weight="700" fill="#444444">CRPC</text>`;
      samples.forEach((s, si) => {
        const sx = labelW + si * tileW;
        svg += `<rect x="${sx}" y="36" width="${Math.max(2, tileW - 1.5)}" height="9" fill="${s.m1 ? th.accent : '#E8E8E8'}"><title>${esc(s.id + (s.m1 ? ' · M1' : ' · M0') + (s.tmb != null ? ' · TMB=' + s.tmb : ''))}</title></rect>`;
        svg += `<rect x="${sx}" y="49" width="${Math.max(2, tileW - 1.5)}" height="9" fill="${s.crpc ? th.primary : '#E8E8E8'}"/>`;
      });

      const cc = th.onco;
      feats.forEach((f, fi) => {
        const y = padT + fi * rowH;
        svg += `<text x="${labelW - 8}" y="${y + 14}" text-anchor="end" font-size="10" font-weight="700">${esc(f.label)}</text>`;
        samples.forEach((s, si) => {
          const st = s.cells[fi] || 'na';
          const sx = labelW + si * tileW;
          svg += `<rect x="${sx}" y="${y + 2}" width="${Math.max(2, tileW - 1.5)}" height="${rowH - 4}" fill="${cc[st] || '#F7F7F7'}" style="cursor:pointer" onclick="openPatientFromCohort('${esc(s.id)}')"><title>${esc(`${s.id} · ${f.label}: ${st}`)}</title></rect>`;
        });
        const bx = labelW + gridW + 14;
        const bw = (f.rate / 100) * (barW - 52);
        svg += `<rect x="${bx}" y="${y + 4}" width="${Math.max(1, bw).toFixed(1)}" height="${rowH - 8}" fill="${th.primary}" opacity="0.86"/>`;
        svg += `<text x="${(bx + bw + 5).toFixed(1)}" y="${y + 14}" font-size="9.2" font-weight="700">${f.rate}% (${f.altered}/${f.tested})</text>`;
      });
    }
    svg += `</svg>`;

    const coKeys = data.coKeys || [];
    let coHtml = '';
    if (coKeys.length >= 2) {
      const csz = 42, pl = 68, ptY = 58;
      const cw = pl + coKeys.length * csz + 24, ch = ptY + coKeys.length * csz + 44;
      let cs = pt.svgOpen('rlCoOmicsSvg', cw, ch, 460);
      cs += pt.panelHeader('b', 'Co-Occurrence &amp; Mutual Exclusivity', 10, 20);
      coKeys.forEach((k, i) => {
        cs += `<text x="${pl - 6}" y="${ptY + i * csz + csz / 2 + 3}" text-anchor="end" font-size="9.5" font-weight="700">${esc(k.label)}</text>`;
        cs += `<text x="${pl + i * csz + csz / 2}" y="${ptY - 8}" text-anchor="middle" font-size="9.5" font-weight="700">${esc(k.label)}</text>`;
        coKeys.forEach((_, j) => {
          const item = (data.coMatrix[i] || [])[j] || {};
          const bg = i === j ? '#F2F2F2' : pt.rdbu(item.log2Or, 3);
          const dark = i !== j && item.log2Or != null && Math.abs(item.log2Or) > 1.7;
          cs += `<rect x="${pl + j * csz}" y="${ptY + i * csz}" width="${csz - 1}" height="${csz - 1}" fill="${bg}" stroke="#FFFFFF" stroke-width="0.8"><title>${esc(`${coKeys[i].label} × ${coKeys[j].label}: log2(OR)=${item.log2Or ?? '—'}, both=${item.both || 0}, P=${fmtP(item.p)}`)}</title></rect>`;
          if (i !== j && item.log2Or != null) {
            cs += `<text x="${pl + j * csz + csz / 2}" y="${ptY + i * csz + csz / 2 + 3}" text-anchor="middle" font-size="8.8" font-weight="600" fill="${dark ? '#FFFFFF' : '#111111'}">${item.log2Or > 0 ? '+' : ''}${item.log2Or}</text>`;
          }
        });
      });
      cs += pt.colorbar(pl, ptY + coKeys.length * csz + 14, Math.min(180, coKeys.length * csz), 10, 'rdbu', '−3 (Mutex)', '0', '+3 (Co-occur)', 'log₂ Odds Ratio');
      cs += `</svg>`;
      coHtml = cs;
    }

    const enrichTbl = feats.length ? `<div class="ws2-table-wrap"><table class="ws2-table"><thead><tr><th>分子标志物</th><th>已检</th><th>阳性/变异</th><th>M0 阳性率</th><th>M1 阳性率</th><th>CRPC 阳性率</th></tr></thead><tbody>` +
      feats.map(f => `<tr><td><b>${esc(f.label)}</b></td><td>${f.tested}</td><td><b>${f.altered} (${f.rate}%)</b></td><td>${f.m0Rate != null ? f.m0Rate + '%' : '—'}</td><td>${f.m1Rate != null ? f.m1Rate + '%' : '—'}</td><td>${f.crpcRate != null ? f.crpcRate + '%' : '—'}</td></tr>`).join('') +
      `</tbody></table></div>` : '';

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <div class="ck-legend" style="margin:0">
          <span><i style="color:${th.onco.alt}">■</i> 致病突变/阳性</span><span><i style="color:${th.onco.amp}">■</i> 扩增/高表达</span><span><i style="color:${th.onco.loss}">■</i> 缺失 (Loss)</span><span><i style="color:${th.onco.vus}">■</i> VUS</span><span><i style="color:#d6d6d6">■</i> 野生型/阴性</span>
        </div>
        <div class="rl-exp-group">${exportBtns('#rlOncoSvg', 'Cohort_OncoPrint', 'OncoPrint')}</div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">总筛选队列<b>${data.totalCohort}</b></div>
        <div class="rl-stat-badge">分子可评估例数<b>${data.testedCount} (NGS ${data.ngsCount} / IHC ${data.ihcCount})</b></div>
        <div class="rl-stat-badge">中位 TMB<b>${data.medianTmb != null ? data.medianTmb + ' mut/Mb' : '—'}</b></div>
      </div>
      ${svg}
      <div class="rl-grid-2" style="margin-top:12px">${coHtml}${enrichTbl}</div>
    </div>`;
  }

  /* ==================== 7. 病理-影像一致性、ISUP 升级矩阵 & 转移灶 UpSet ==================== */
  async function loadPathImaging(body, filters, seq, checkSeq) {
    const data = await api('/api/research/path-imaging', {
      method: 'POST',
      body: JSON.stringify({ filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const th = pt.current();

    /* (a) 穿刺 vs RP ISUP 5×5 矩阵（Blues 对角一致 / YlOrRd 升级） */
    const up = data.upgrading;
    const mat = up.matrix || [];
    const maxCell = Math.max(1, ...mat.flat());
    const csz = 46, pl = 86, ptY = 58;
    const mW = pl + 5 * csz + 24, mH = ptY + 5 * csz + 44;
    let upSvg = pt.svgOpen('rlUpSvg', mW, mH, 420);
    upSvg += pt.panelHeader('a', `Biopsy vs RP ISUP Concordance (<tspan class="pub-it">n</tspan>=${up.pairedN}, <tspan class="pub-it">κ</tspan>=${up.weightedKappa ?? '—'})`, 10, 20);
    upSvg += `<text x="${pl + 2.5 * csz}" y="38" text-anchor="middle" font-size="9.5" font-weight="700" fill="#444444">Radical Prostatectomy ISUP Grade →</text>`;
    for (let i = 0; i < 5; i++) {
      upSvg += `<text x="${pl - 8}" y="${ptY + i * csz + csz / 2 + 3.5}" text-anchor="end" font-size="9.5" font-weight="700">Biopsy G${i + 1}</text>`;
      upSvg += `<text x="${pl + i * csz + csz / 2}" y="${ptY - 7}" text-anchor="middle" font-size="9.5" font-weight="700">RP G${i + 1}</text>`;
      for (let j = 0; j < 5; j++) {
        const v = mat[i][j];
        const ratio = v / maxCell;
        const bg = v === 0 ? '#FFFFFF' : (j > i ? pt.ylorrd(20 + ratio * 65, 80) : pt.blues(0.2 + ratio * 0.8, 1));
        const dark = v > 0 && ratio > 0.55;
        upSvg += `<rect x="${pl + j * csz}" y="${ptY + i * csz}" width="${csz - 2}" height="${csz - 2}" fill="${bg}" stroke="${i === j ? '#111111' : '#E2E2E2'}" stroke-width="${i === j ? 1.4 : 0.8}"><title>Biopsy ISUP ${i + 1} → RP ISUP ${j + 1}: ${v}</title></rect>`;
        upSvg += `<text x="${pl + j * csz + csz / 2}" y="${ptY + i * csz + csz / 2 + 4}" text-anchor="middle" font-size="11.5" font-weight="${v > 0 ? 700 : 400}" fill="${dark ? '#FFFFFF' : (v > 0 ? '#111111' : '#CCCCCC')}">${v}</text>`;
      }
    }
    upSvg += `<text x="${pl}" y="${mH - 14}" font-size="9.2" font-weight="700" fill="${th.accent}">Upgraded ${up.upgradeRate}% (${up.upgraded})</text>`;
    upSvg += `<text x="${pl + 106}" y="${mH - 14}" font-size="9.2" font-weight="700" fill="${th.primary}">Concordant ${up.concordanceRate}% (${up.concordant})</text>`;
    upSvg += `</svg>`;

    /* (b) 转移部位交集 UpSet 图 (Nature Methods 经典黑白点阵 + 顶刊主色柱) */
    const ups = data.upset.intersections || [];
    const uW = 460, uH = 326, uPadL = 94, uTop = 40, uBarH = 155, uMatTop = uTop + uBarH + 26;
    let upSetSvg = pt.svgOpen('rlUpSetSvg', uW, uH, 480);
    upSetSvg += pt.panelHeader('b', `Metastatic Site Intersections (UpSet · <tspan class="pub-it">n</tspan>=${data.upset.metastaticPatients})`, 10, 20);
    if (!ups.length) {
      upSetSvg += `<text x="${uW / 2}" y="145" text-anchor="middle" font-size="11" class="pub-muted">暂无结构化转移部位交集数据</text>`;
    } else {
      const maxU = Math.max(1, ...ups.map(x => x.count));
      upSetSvg += pt.lAxes(uPadL, uTop, uW - 18, uTop + uBarH);
      [0, Math.round(maxU / 2), maxU].forEach(tk => {
        const ty = uTop + uBarH - (tk / maxU) * (uBarH - 14);
        upSetSvg += pt.yTick(uPadL, ty, String(tk));
      });
      const colW = Math.min(54, (uW - uPadL - 24) / ups.length);
      const rowsDef = [{ k: 'bone', l: `Bone (${data.upset.setTotals.bone})` }, { k: 'ln', l: `Lymph Node (${data.upset.setTotals.ln})` }, { k: 'visceral', l: `Visceral (${data.upset.setTotals.visceral})` }];
      rowsDef.forEach((rd, ri) => {
        const ry = uMatTop + ri * 28;
        if (ri % 2 === 0) upSetSvg += `<rect x="10" y="${ry - 12}" width="${uW - 20}" height="24" fill="#F6F6F6"/>`;
        upSetSvg += `<text x="${uPadL - 8}" y="${ry + 3.5}" text-anchor="end" font-size="9.5" font-weight="700">${esc(rd.l)}</text>`;
      });
      ups.forEach((it, ci) => {
        const cx = uPadL + (ci + 0.5) * colW;
        const bh = (it.count / maxU) * (uBarH - 18);
        const by = uTop + uBarH - bh;
        const col = it.sets.visceral ? th.accent : (it.sets.bone && it.sets.ln ? th.warn : th.primary);
        upSetSvg += `<rect x="${(cx - 11).toFixed(1)}" y="${by.toFixed(1)}" width="22" height="${Math.max(2, bh).toFixed(1)}" fill="${col}"><title>${esc(it.label + ': ' + it.count)}</title></rect>`;
        upSetSvg += `<text x="${cx.toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700">${it.count}</text>`;
        const activeYs = [];
        rowsDef.forEach((rd, ri) => {
          const ry = uMatTop + ri * 28;
          const on = !!it.sets[rd.k];
          if (on) activeYs.push(ry);
          upSetSvg += `<circle cx="${cx.toFixed(1)}" cy="${ry}" r="5.2" fill="${on ? '#111111' : '#DFDFDF'}"/>`;
        });
        if (activeYs.length >= 2) {
          upSetSvg += `<line x1="${cx.toFixed(1)}" y1="${activeYs[0]}" x2="${cx.toFixed(1)}" y2="${activeYs[activeYs.length - 1]}" stroke="#111111" stroke-width="2.2"/>`;
        }
      });
    }
    upSetSvg += `</svg>`;

    /* (c) 不良病理特征检出率 */
    const adv = data.adversePathology || [];
    const advH = Math.max(190, 52 + adv.length * 26);
    let advSvg = pt.svgOpen('rlAdvPathSvg', 450, advH);
    advSvg += pt.panelHeader('c', 'Adverse Pathological Features (%)', 10, 20);
    advSvg += `<line class="pub-axis" x1="158" y1="34" x2="158" y2="${advH - 18}"/>`;
    adv.forEach((a, i) => {
      const y = 38 + i * 26;
      const bw = (a.pct / 100) * 205;
      advSvg += `<text x="150" y="${y + 11.5}" text-anchor="end" font-size="9.8" font-weight="600">${esc(a.label)}</text>`;
      advSvg += `<rect x="158" y="${y + 2}" width="${Math.max(1.5, bw).toFixed(1)}" height="13" fill="${a.pct >= 40 ? th.accent : th.primary}" opacity="0.88"/>`;
      advSvg += `<text x="${(164 + bw).toFixed(1)}" y="${y + 12}" font-size="9.5" font-weight="700">${a.pct}% (${a.n}/${a.denom})</text>`;
    });
    advSvg += `</svg>`;

    const psma = data.psmaByIsup || [];
    const psmaHtml = `<div class="rl-mini-card">
      <h4>${th.panelCase === 'lower' ? 'd' : 'D'}. 分子影像 (PSMA-PET SUVmax / mpMRI PI-RADS) 与局部治疗质控</h4>
      ${psma.length ? `<table class="ws2-table" style="margin-bottom:8px"><thead><tr><th>分级</th><th>PSMA 例数</th><th>SUVmax 中位 [IQR]</th></tr></thead><tbody>${psma.map(x => `<tr><td><b>${esc(x.isup)}</b></td><td>${x.n}</td><td><b>${x.median}</b> [${x.q1}, ${x.q3}]</td></tr>`).join('')}</tbody></table>` : ''}
      ${data.pirads.length ? `<table class="ws2-table" style="margin-bottom:8px"><thead><tr><th>mpMRI PI-RADS</th><th>检查数</th><th>临床显著癌 (ISUP≥2)</th><th>高级别癌 (ISUP≥4)</th></tr></thead><tbody>${data.pirads.map(x => `<tr><td><b>PI-RADS ${x.score}</b></td><td>${x.total}</td><td>${x.csPcaPct}%</td><td>${x.highGradePct}%</td></tr>`).join('')}</tbody></table>` : ''}
      ${data.surgery.length ? `<div class="ws2-muted" style="font-size:11px"><b>手术围术期：</b>${data.surgery.map(s => `${esc(s.approach)} ${s.n}例 (均出血 ${s.avgBloodLoss ?? '—'}mL, 住院 ${s.avgHospitalDays ?? '—'}天)`).join(' · ')}</div>` : ''}
      ${data.radiation.length ? `<div class="ws2-muted" style="font-size:11px;margin-top:4px"><b>放疗剂量：</b>${data.radiation.map(r => `${esc(r.rtType)}-${esc(r.target)} ${r.n}例 (均 ${r.avgDoseGy ?? '—'}Gy)`).join(' · ')}</div>` : ''}
    </div>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <span><b>病理-影像多模态一致性与转移谱</b></span>
        <div class="rl-exp-group">${exportBtns('#rlUpSvg', 'ISUP_Upgrading', '升级矩阵')}${exportBtns('#rlUpSetSvg', 'Metastatic_UpSet', 'UpSet')}</div>
      </div>
      <div class="rl-grid-2">${upSvg}${upSetSvg}</div>
      <div class="rl-grid-2" style="margin-top:12px">${advSvg}${psmaHtml}</div>
    </div>`;
  }

  /* ==================== 8. CTCAE 不良事件毒性谱 & 方案安全性热图 ==================== */
  async function loadToxicity(body, filters, seq, checkSeq) {
    const data = await api('/api/research/toxicity', {
      method: 'POST',
      body: JSON.stringify({ filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const th = pt.current();

    /* (a) 患者级发生率堆叠条形图 */
    const terms = data.topTerms || [];
    const maxPct = Math.max(20, ...terms.map(t => t.pctTotal));
    const bH = Math.max(230, 56 + terms.length * 22);
    let barSvg = pt.svgOpen('rlAeBarSvg', 480, bH);
    barSvg += pt.panelHeader('a', 'Patient-Level CTCAE Adverse Events (%)', 10, 20);
    if (!terms.length) {
      barSvg += `<text x="240" y="115" text-anchor="middle" font-size="11" class="pub-muted">当前筛选队列暂无 CTCAE ≥1 级不良事件记录</text>`;
    } else {
      barSvg += pt.lAxes(142, 34, 385, bH - 26);
      [0, Math.round(maxPct / 2), Math.round(maxPct)].forEach(tk => {
        barSvg += pt.xTick(142 + (tk / maxPct) * 235, bH - 26, tk + '%');
      });
      terms.forEach((t, i) => {
        const y = 36 + i * 22;
        const w12 = (t.pctG12 / maxPct) * 235;
        const w35 = (t.pctG35 / maxPct) * 235;
        barSvg += `<text x="135" y="${y + 11.5}" text-anchor="end" font-size="9.5" font-weight="600">${esc(t.term.slice(0, 10))}</text>`;
        barSvg += `<rect x="142" y="${y + 2}" width="${w12.toFixed(1)}" height="13" fill="${th.ae.g12}"><title>${esc(`${t.term}: Grade 1–2 ${t.g12} (${t.pctG12}%), Grade 3–5 ${t.g35} (${t.pctG35}%)`)}</title></rect>`;
        if (w35 > 0) barSvg += `<rect x="${(142 + w12).toFixed(1)}" y="${y + 2}" width="${w35.toFixed(1)}" height="13" fill="${th.ae.g35}"><title>${esc(`${t.term} Grade 3–5: ${t.g35} (${t.pctG35}%)`)}</title></rect>`;
        barSvg += `<text x="${(147 + w12 + w35).toFixed(1)}" y="${y + 11.5}" font-size="9.2" font-weight="700">${t.pctTotal}%${t.g35 ? ` (G3+:${t.pctG35}%)` : ''}</text>`;
      });
    }
    barSvg += `</svg>`;

    /* (b) 方案 × AE 发生率热图（ColorBrewer YlOrRd + Colorbar） */
    const cols = data.txColumns || [];
    const hm = data.heatmap || [];
    const cw = 72, rh = 24, pl = 112, ptY = 58;
    const hW = Math.max(380, pl + cols.length * cw + 20);
    const hH = Math.max(240, ptY + hm.length * rh + 44);
    let hmSvg = pt.svgOpen('rlAeHmSvg', hW, hH);
    hmSvg += pt.panelHeader('b', 'Treatment Modality × CTCAE Incidence (%)', 10, 20);
    cols.forEach((c, ci) => {
      hmSvg += `<text x="${pl + ci * cw + cw / 2}" y="${ptY - 18}" text-anchor="middle" font-size="9.5" font-weight="700">${esc(c.label.split(' ')[0])}</text>`;
      hmSvg += `<text x="${pl + ci * cw + cw / 2}" y="${ptY - 6}" text-anchor="middle" font-size="8.5" fill="#555555"><tspan class="pub-it">n</tspan>=${c.denom}</text>`;
    });
    hm.forEach((row, ri) => {
      const y = ptY + ri * rh;
      hmSvg += `<text x="${pl - 6}" y="${y + 15}" text-anchor="end" font-size="9.5" font-weight="600">${esc(row.term.slice(0, 9))}</text>`;
      row.cells.forEach((c, ci) => {
        const bg = pt.ylorrd(c.pct, 80);
        const dark = c.pct > 48;
        hmSvg += `<rect x="${pl + ci * cw}" y="${y}" width="${cw - 1.5}" height="${rh - 1.5}" fill="${bg}" stroke="#EEEEEE" stroke-width="0.7"><title>${esc(`${cols[ci].label} · ${row.term}: ${c.n}/${c.denom} (${c.pct}%), G3+: ${c.nG35} (${c.g35Pct}%)`)}</title></rect>`;
        hmSvg += `<text x="${pl + ci * cw + cw / 2}" y="${y + 15}" text-anchor="middle" font-size="9.2" font-weight="${c.pct > 0 ? 700 : 400}" fill="${dark ? '#FFFFFF' : (c.pct > 0 ? '#111111' : '#CCCCCC')}">${c.pct > 0 ? c.pct + '%' : '—'}</text>`;
      });
    });
    if (cols.length) hmSvg += pt.colorbar(pl, ptY + hm.length * rh + 14, Math.min(200, cols.length * cw), 10, 'ylorrd', '0%', '40%', '≥80%', 'Incidence (%)');
    hmSvg += `</svg>`;

    const ch = data.chemo || {};
    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <div class="ck-legend" style="margin:0">
          <span><i style="color:${th.ae.g12}">■</i> Grade 1–2</span><span><i style="color:${th.ae.g35}">■</i> Grade 3–5</span>
        </div>
        <div class="rl-exp-group">${exportBtns('#rlAeBarSvg', 'CTCAE_Incidence', '毒性谱')}${exportBtns('#rlAeHmSvg', 'Regimen_Toxicity_Heatmap', '热图')}</div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">任何级别 AE 发生率<b>${data.anyAeRate}% (${data.anyAePatients}/${data.totalCohort})</b></div>
        <div class="rl-stat-badge">G3–5 严重 AE 发生率<b>${data.g35Rate}% (${data.g35Patients})</b></div>
        <div class="rl-stat-badge">化疗总周期<b>${ch.cycles} 周期 (${ch.patients} 例)</b></div>
        <div class="rl-stat-badge">化疗减量 / 延迟 / G-CSF<b>${ch.reductionRate}% / ${ch.delayRate}% / ${ch.gcsfRate}%</b></div>
      </div>
      <div class="rl-grid-2">${barSvg}${hmSvg}</div>
    </div>`;
  }

  /* ==================== 9. 无监督 PCA 降维聚类 & 共病共现网络 ==================== */
  async function loadCluster(body, filters, seq, checkSeq) {
    const data = await api('/api/research/cluster', {
      method: 'POST',
      body: JSON.stringify({ ...ST.cluster, filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const pca = data.pca || {};

    /* (a) PCA Biplot (经典 L 轴 + 箭头载荷向量) */
    let pcaSvg = '';
    if (pca.evaluable) {
      const W = 470, H = 370, p = { t: 34, r: 22, b: 48, l: 54 };
      const pw = W - p.l - p.r, ph = H - p.t - p.b;
      const xs = pca.points.map(q => q.pc1), ys = pca.points.map(q => q.pc2);
      const maxAbsX = Math.max(1.5, ...xs.map(Math.abs)) * 1.15;
      const maxAbsY = Math.max(1.5, ...ys.map(Math.abs)) * 1.15;
      const xOf = v => p.l + ((v + maxAbsX) / (2 * maxAbsX)) * pw;
      const yOf = v => p.t + (1 - (v + maxAbsY) / (2 * maxAbsY)) * ph;

      pcaSvg = pt.svgOpen('rlPcaSvg', W, H);
      pcaSvg += `<defs><marker id="pcaArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,1.5 L10,5 L0,8.5 z" fill="#222222"/></marker></defs>`;
      pcaSvg += pt.panelHeader('a', 'Multimodal PCA Biplot &amp; K-Means++ Clusters', 10, 20);
      pcaSvg += pt.lAxes(p.l, p.t, W - p.r, H - p.b);
      [-2, 0, 2].forEach(tk => {
        if (Math.abs(tk) <= maxAbsX) pcaSvg += pt.xTick(xOf(tk), H - p.b, String(tk));
        if (Math.abs(tk) <= maxAbsY) pcaSvg += pt.yTick(p.l, yOf(tk), String(tk));
      });
      pcaSvg += `<line x1="${xOf(0).toFixed(1)}" y1="${p.t}" x2="${xOf(0).toFixed(1)}" y2="${H - p.b}" stroke="#DCDCDC" stroke-width="0.8" stroke-dasharray="3,3"/>`;
      pcaSvg += `<line x1="${p.l}" y1="${yOf(0).toFixed(1)}" x2="${W - p.r}" y2="${yOf(0).toFixed(1)}" stroke="#DCDCDC" stroke-width="0.8" stroke-dasharray="3,3"/>`;

      pca.points.forEach(q => {
        const col = pt.color(q.cluster - 1);
        pcaSvg += `<circle cx="${xOf(q.pc1).toFixed(1)}" cy="${yOf(q.pc2).toFixed(1)}" r="3.8" fill="${col}" opacity="0.74" stroke="#FFFFFF" stroke-width="0.8" style="cursor:pointer" onclick="openPatientFromCohort('${esc(q.id)}')"><title>${esc(`${q.id} · C${q.cluster} · ${q.risk} (PC1=${q.pc1}, PC2=${q.pc2})`)}</title></circle>`;
      });
      const cx0 = xOf(0), cy0 = yOf(0);
      const arrowScaleX = maxAbsX * 0.76, arrowScaleY = maxAbsY * 0.76;
      (pca.loadings || []).forEach(ld => {
        const ex = xOf(ld.pc1 * arrowScaleX), ey = yOf(ld.pc2 * arrowScaleY);
        pcaSvg += `<line x1="${cx0.toFixed(1)}" y1="${cy0.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="#222222" stroke-width="1.15" marker-end="url(#pcaArrow)"/>`;
        pcaSvg += `<text x="${(ex + (ld.pc1 >= 0 ? 5 : -5)).toFixed(1)}" y="${(ey + 3).toFixed(1)}" text-anchor="${ld.pc1 >= 0 ? 'start' : 'end'}" font-size="9.2" font-weight="700">${esc(ld.label)}</text>`;
      });
      pcaSvg += `<text class="pub-axlbl" x="${p.l + pw / 2}" y="${H - 10}" text-anchor="middle">PC1 (${pca.var1Pct}% variance explained)</text>`;
      pcaSvg += `<text class="pub-axlbl" x="15" y="${p.t + ph / 2}" text-anchor="middle" transform="rotate(-90 15 ${p.t + ph / 2})">PC2 (${pca.var2Pct}% variance explained)</text>`;
      pcaSvg += `</svg>`;
    } else {
      pcaSvg = `<div class="ws2-empty">完整特征样本不足，无法执行 PCA 降维聚类</div>`;
    }

    /* (b) 聚类亚群 KM 预后验证曲线 */
    let clKmSvg = '';
    if (pca.evaluable && (pca.clusters || []).length) {
      const W = 450, H = 370, p = { t: 34, r: 22, b: 48, l: 54 };
      const pw = W - p.l - p.r, ph = H - p.t - p.b;
      const maxT = 60;
      const xOf = t => p.l + (Math.min(maxT, t) / maxT) * pw;
      const yOf = s => p.t + (1 - s) * ph;
      clKmSvg = pt.svgOpen('rlClKmSvg', W, H);
      clKmSvg += pt.panelHeader('b', 'Unsupervised Cluster Survival Validation', 10, 20);
      clKmSvg += pt.lAxes(p.l, p.t, W - p.r, H - p.b);
      [0, 0.25, 0.5, 0.75, 1].forEach(v => { clKmSvg += pt.yTick(p.l, yOf(v), Math.round(v * 100) + '%'); });
      [0, 12, 24, 36, 48, 60].forEach(m => { clKmSvg += pt.xTick(xOf(m), H - p.b, String(m)); });
      pca.clusters.forEach((c, ci) => {
        const col = pt.color(ci);
        const pts = (c.km && c.km.points) || [];
        let d = '', prevS = 1;
        pts.forEach((q, idx) => {
          const x = xOf(q.t), yp = yOf(prevS), yc = yOf(q.s);
          d += idx === 0 ? `M${x.toFixed(1)},${yc.toFixed(1)}` : ` L${x.toFixed(1)},${yp.toFixed(1)} L${x.toFixed(1)},${yc.toFixed(1)}`;
          prevS = q.s;
        });
        if (d) clKmSvg += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.2"/>`;
        const ly = p.t + 16 + ci * 16;
        clKmSvg += `<line x1="${W - p.r - 170}" y1="${ly - 3}" x2="${W - p.r - 154}" y2="${ly - 3}" stroke="${col}" stroke-width="2.2"/>`;
        clKmSvg += `<text x="${W - p.r - 148}" y="${ly}" font-size="9.5">${esc(c.label)} (<tspan class="pub-it">n</tspan>=${c.n}, M1 ${c.m1Pct}%)</text>`;
      });
      clKmSvg += `<text x="${p.l + 12}" y="${H - p.b - 14}" font-size="10.5" font-weight="700">Log-rank ${pt.fmtPSvg(pca.clusterLogRank && pca.clusterLogRank.p)}</text>`;
      clKmSvg += `<text class="pub-axlbl" x="${p.l + pw / 2}" y="${H - 10}" text-anchor="middle">Time from Diagnosis (months)</text>`;
      clKmSvg += `<text class="pub-axlbl" x="15" y="${p.t + ph / 2}" text-anchor="middle" transform="rotate(-90 15 ${p.t + ph / 2})">Event-Free Probability (%)</text>`;
      clKmSvg += `</svg>`;
    }

    /* (c) 合并症共现 RdBu 热图 */
    const com = data.comorbidity || {};
    const cLabs = com.labels || [];
    let comSvg = '';
    if (cLabs.length >= 2) {
      const csz = 38, pl = 96, ptY = 78;
      const cw = pl + cLabs.length * csz + 24, ch = ptY + cLabs.length * csz + 44;
      comSvg = pt.svgOpen('rlComorbSvg', cw, ch, 520);
      comSvg += pt.panelHeader('c', 'Comorbidity Co-Occurrence Matrix (Phi)', 10, 20);
      cLabs.forEach((lb, i) => {
        comSvg += `<text x="${pl - 6}" y="${ptY + i * csz + csz / 2 + 3}" text-anchor="end" font-size="9.2" font-weight="600">${esc(lb.slice(0, 8))}</text>`;
        comSvg += `<text x="${pl + i * csz + csz / 2}" y="${ptY - 8}" text-anchor="start" font-size="9.2" font-weight="600" transform="rotate(-38 ${pl + i * csz + csz / 2} ${ptY - 8})">${esc(lb.slice(0, 8))}</text>`;
        cLabs.forEach((_, j) => {
          const cell = (com.matrix[i] || [])[j] || {};
          const bg = i === j ? '#F2F2F2' : pt.rdbu(cell.phi, 0.8);
          const dark = i !== j && cell.phi != null && Math.abs(cell.phi) > 0.42;
          comSvg += `<rect x="${pl + j * csz}" y="${ptY + i * csz}" width="${csz - 1}" height="${csz - 1}" fill="${bg}" stroke="#FFFFFF" stroke-width="0.8"><title>${esc(`${cLabs[i]} × ${cLabs[j]}: Phi=${cell.phi}, co-occur=${cell.both}`)}</title></rect>`;
          comSvg += `<text x="${pl + j * csz + csz / 2}" y="${ptY + i * csz + csz / 2 + 3}" text-anchor="middle" font-size="8.8" font-weight="600" fill="${dark ? '#FFFFFF' : '#111111'}">${i === j ? cell.both : (cell.phi != null ? cell.phi.toFixed(2) : '—')}</text>`;
        });
      });
      comSvg += pt.colorbar(pl, ptY + cLabs.length * csz + 14, Math.min(180, cLabs.length * csz), 10, 'rdbu', '−0.8', '0', '+0.8', 'Phi Coefficient');
      comSvg += `</svg>`;
    }

    const clTable = (pca.clusters || []).length ? `<div class="ws2-table-wrap"><table class="ws2-table"><thead><tr><th>表型亚群</th><th>例数</th><th>中位年龄</th><th>中位诊断PSA</th><th>均 ISUP</th><th>M1 比例</th><th>CRPC 比例</th><th>中位无事件生存</th></tr></thead><tbody>` +
      pca.clusters.map((c, ci) => `<tr><td><span style="display:inline-block;width:10px;height:10px;background:${pt.color(ci)};margin-right:6px"></span><b>${esc(c.label)}</b></td><td>${c.n}</td><td>${c.medianAge ?? '—'}</td><td>${c.medianPsa ?? '—'}</td><td>${c.meanIsup ?? '—'}</td><td>${c.m1Pct}%</td><td>${c.crpcPct}%</td><td><b>${c.km && c.km.median != null ? c.km.median + '月' : 'NR'}</b></td></tr>`).join('') +
      `</tbody></table></div>` : '';

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>无监督分型簇数 K ${selHtml("ResearchBioinfo.setCluster('k',this.value)", ST.cluster.k, [[2, 'K = 2 亚群'], [3, 'K = 3 亚群'], [4, 'K = 4 亚群']])}</label>
        <label>预后验证终点 ${selHtml("ResearchBioinfo.setCluster('endpoint',this.value)", ST.cluster.endpoint, [['crpc', 'CRPC-FS'], ['bcr', 'BCR-FS'], ['met', 'MFS'], ['os', 'OS']])}</label>
        <div class="rl-exp-group">${exportBtns('#rlPcaSvg', 'PCA_Biplot', 'PCA')}${exportBtns('#rlClKmSvg', 'Cluster_KM', '亚群生存')}</div>
      </div>
      <div class="rl-grid-2">${pcaSvg}${clKmSvg}</div>
      <div class="rl-grid-2" style="margin-top:12px">${clTable}${comSvg}</div>
    </div>`;
  }

  /* ==================== 10. 多年度流行病学趋势 & 12 域多模态质控 ==================== */
  async function loadTrends(body, filters, seq, checkSeq) {
    const data = await api('/api/research/trends', {
      method: 'POST',
      body: JSON.stringify({ filters })
    });
    if (!checkSeq(seq)) return;
    const pt = PT();
    const th = pt.current();

    const ann = data.annual || [];
    const W = 480, H = 330, p = { t: 36, r: 48, b: 48, l: 50 };
    const pw = W - p.l - p.r, ph = H - p.t - p.b;
    const maxY = Math.max(5, ...ann.map(a => a.total));
    let trSvg = pt.svgOpen('rlTrendSvg', W, H);
    trSvg += pt.panelHeader('a', 'Annual Enrollment, M1 Stage &amp; ARPI Trends', 10, 20);
    trSvg += pt.lAxes(p.l, p.t, W - p.r, H - p.b);
    if (!ann.length) {
      trSvg += `<text x="${W / 2}" y="155" text-anchor="middle" font-size="11" class="pub-muted">暂无有效诊断年份数据</text>`;
    } else {
      const slot = pw / ann.length;
      const bw = Math.min(32, slot * 0.54);
      const yBar = v => p.t + (1 - v / maxY) * ph;
      const yPct = pct => p.t + (1 - pct / 100) * ph;
      [0, Math.round(maxY / 2), maxY].forEach(tk => { trSvg += pt.yTick(p.l, yBar(tk), String(tk)); });
      /* 右侧百分比副轴 */
      trSvg += `<line class="pub-axis" x1="${W - p.r}" y1="${p.t}" x2="${W - p.r}" y2="${H - p.b}"/>`;
      [0, 50, 100].forEach(pct => {
        const y = yPct(pct);
        trSvg += `<line class="pub-tick" x1="${W - p.r}" y1="${y.toFixed(1)}" x2="${W - p.r + 4.5}" y2="${y.toFixed(1)}"/>`;
        trSvg += `<text class="pub-ticklbl" x="${W - p.r + 7}" y="${(y + 3.4).toFixed(1)}">${pct}%</text>`;
      });

      let m1Path = '', arpiPath = '';
      ann.forEach((a, i) => {
        const cx = p.l + (i + 0.5) * slot;
        const hM0 = (a.m0 / maxY) * ph, hM1 = (a.m1 / maxY) * ph, hMx = (a.mx / maxY) * ph;
        let curY = H - p.b;
        if (hM0 > 0) { curY -= hM0; trSvg += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${curY.toFixed(1)}" width="${bw.toFixed(1)}" height="${hM0.toFixed(1)}" fill="${th.primary}" opacity="0.82"><title>${a.year} M0: ${a.m0}</title></rect>`; }
        if (hM1 > 0) { curY -= hM1; trSvg += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${curY.toFixed(1)}" width="${bw.toFixed(1)}" height="${hM1.toFixed(1)}" fill="${th.accent}" opacity="0.85"><title>${a.year} M1: ${a.m1} (${a.m1Pct}%)</title></rect>`; }
        if (hMx > 0) { curY -= hMx; trSvg += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${curY.toFixed(1)}" width="${bw.toFixed(1)}" height="${hMx.toFixed(1)}" fill="#CCCCCC"/>`; }
        trSvg += `<text x="${cx.toFixed(1)}" y="${(yBar(a.total) - 5).toFixed(1)}" text-anchor="middle" font-size="9.2" font-weight="700">${a.total}</text>`;
        trSvg += pt.xTick(cx, H - p.b, a.year);
        m1Path += (i ? 'L' : 'M') + cx.toFixed(1) + ',' + yPct(a.m1Pct).toFixed(1) + ' ';
        arpiPath += (i ? 'L' : 'M') + cx.toFixed(1) + ',' + yPct(a.arpiPct).toFixed(1) + ' ';
      });
      trSvg += `<path d="${m1Path}" fill="none" stroke="${th.accent}" stroke-width="2" stroke-dasharray="4,2"/>`;
      trSvg += `<path d="${arpiPath}" fill="none" stroke="${th.positive}" stroke-width="2.2"/>`;
    }
    trSvg += `<text class="pub-axlbl" x="14" y="${p.t + ph / 2}" text-anchor="middle" transform="rotate(-90 14 ${p.t + ph / 2})">Patients (n)</text>`;
    trSvg += `</svg>`;

    /* (b) 12 域多模态数据完备性质量审计 */
    const doms = data.domains || [];
    const qH = Math.max(280, 56 + doms.length * 24);
    let qcSvg = pt.svgOpen('rlQcSvg', 460, qH);
    qcSvg += pt.panelHeader('b', `12-Domain Multimodal Data Completeness (<tspan class="pub-it">N</tspan>=${data.total})`, 10, 20);
    qcSvg += pt.lAxes(156, 34, 376, qH - 26);
    [0, 50, 100].forEach(tk => { qcSvg += pt.xTick(156 + (tk / 100) * 212, qH - 26, tk + '%'); });
    doms.forEach((d, i) => {
      const y = 36 + i * 24;
      const bw = (d.pct / 100) * 212;
      const col = d.pct >= 80 ? th.positive : (d.pct >= 40 ? th.primary : th.accent);
      qcSvg += `<text x="148" y="${y + 11.5}" text-anchor="end" font-size="9.5" font-weight="600">${esc(d.label)}</text>`;
      qcSvg += `<rect x="156" y="${y + 2}" width="${Math.max(1.5, bw).toFixed(1)}" height="13" fill="${col}" opacity="0.88"/>`;
      qcSvg += `<text x="${(162 + bw).toFixed(1)}" y="${y + 12}" font-size="9.2" font-weight="700">${d.pct}% (${d.n})</text>`;
    });
    qcSvg += `</svg>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <div class="ck-legend" style="margin:0">
          <span><i style="color:${th.primary}">■</i> M0</span><span><i style="color:${th.accent}">■</i> M1</span>
          <span><i style="color:${th.accent}">┄</i> 初诊M1占比(%)</span><span><i style="color:${th.positive}">━</i> 一线ARPI强化率(%)</span>
        </div>
        <div class="rl-exp-group">${exportBtns('#rlTrendSvg', 'Annual_Trends', '趋势')}${exportBtns('#rlQcSvg', 'Multimodal_QC', '质控')}</div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">筛选队列总例数<b>${data.total}</b></div>
        <div class="rl-stat-badge">平均档案完整度<b>${data.avgCompleteness}%</b></div>
        <div class="rl-stat-badge">覆盖年份跨度<b>${ann.length ? ann[0].year + ' – ' + ann[ann.length - 1].year : '—'}</b></div>
      </div>
      <div class="rl-grid-2">${trSvg}${qcSvg}</div>
    </div>`;
  }

  root.ResearchBioinfo = {
    load: async (subtab, body, filters, seq, checkSeq) => {
      if (subtab === 'cox') return loadCox(body, filters, seq, checkSeq);
      if (subtab === 'cif') return loadCif(body, filters, seq, checkSeq);
      if (subtab === 'nomogram') return loadNomogram(body, filters, seq, checkSeq);
      if (subtab === 'biomarker') return loadBiomarker(body, filters, seq, checkSeq);
      if (subtab === 'trajectory') return loadTrajectory(body, filters, seq, checkSeq);
      if (subtab === 'omics') return loadOmics(body, filters, seq, checkSeq);
      if (subtab === 'pathimg') return loadPathImaging(body, filters, seq, checkSeq);
      if (subtab === 'toxicity') return loadToxicity(body, filters, seq, checkSeq);
      if (subtab === 'cluster') return loadCluster(body, filters, seq, checkSeq);
      if (subtab === 'trends') return loadTrends(body, filters, seq, checkSeq);
    },
    setCox: (k, v) => { ST.cox[k] = v; root.ResearchLab && root.ResearchLab.refresh(); },
    setCif: (k, v) => { ST.cif[k] = v; root.ResearchLab && root.ResearchLab.refresh(); },
    setNomo: (k, v) => { ST.nomo[k] = v; root.ResearchLab && root.ResearchLab.refresh(); },
    setBio: (k, v) => { ST.bio[k] = v; root.ResearchLab && root.ResearchLab.refresh(); },
    setTraj: (k, v) => { ST.traj[k] = v; root.ResearchLab && root.ResearchLab.refresh(); },
    setCluster: (k, v) => { ST.cluster[k] = k === 'k' ? Number(v) : v; root.ResearchLab && root.ResearchLab.refresh(); }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
