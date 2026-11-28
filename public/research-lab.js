/*!
 * 前列腺癌随访与科研数据库 · 科研分析工作台前端 (M4)
 * - 多条件组合队列筛选器 + CONSORT 纳排漏斗计数 + 一键脱敏导出筛选队列
 * - Kaplan-Meier 生存曲线 + Log-rank p 值 + At-Risk 风险人数表 + Reverse KM
 * - PSA 最佳反应瀑布图 (Waterfall Plot + PSA50/PSA90)
 * - 队列多线泳道图 (Cohort Swimmer Plot)
 * - 诊疗路径桑基图 (Treatment Sankey Flow)
 * - 学术三线基线表 (Auto Table 1 + 一键复制 / 导出 CSV)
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

  const ST = {
    subtab: 'km',
    filters: {},
    km: { endpoint: 'os', origin: 'diag', groupBy: 'risk', showCi: true },
    wf: { drug: '' },
    sw: { limit: 40 },
    t1: { groupBy: 'risk' },
    lastData: null
  };

  const MODULE_GROUPS = [
    {
      num: '01',
      title: '生存与风险建模',
      items: [
        ['km', 'Kaplan-Meier 生存曲线'],
        ['cox', 'Cox 回归 & 亚组森林图'],
        ['cif', '竞争风险 CIF 曲线'],
        ['nomogram', '预测模型 ROC / DCA / 列线图']
      ]
    },
    {
      num: '02',
      title: '疗效与治疗轨迹',
      items: [
        ['waterfall', 'PSA 瀑布图 (Waterfall)'],
        ['trajectory', '纵向群体轨迹 (PSA/化验/PRO)'],
        ['swimmer', '多线治疗泳道 (Swimmer)'],
        ['sankey', '诊疗流向桑基图 (Sankey)']
      ]
    },
    {
      num: '03',
      title: '标志物与多组学',
      items: [
        ['biomarker', '标志物相关热图 & 小提琴图'],
        ['omics', '分子基因 & IHC OncoPrint'],
        ['pathimg', '病理-影像一致性 & UpSet']
      ]
    },
    {
      num: '04',
      title: '安全性与无监督分型',
      items: [
        ['toxicity', 'CTCAE 毒性谱 & 方案热图'],
        ['cluster', 'PCA 降维聚类 & 共病网络']
      ]
    },
    {
      num: '05',
      title: '流行病学与基线质控',
      items: [
        ['trends', '年度趋势 & 12域多模态质控'],
        ['table1', '学术三线基线表 (Table 1+SMD)']
      ]
    }
  ];

  function collectFilters() {
    const g = id => (document.getElementById(id) || {}).value || '';
    const f = {};
    if (g('rl-diag-from')) f.diagFrom = g('rl-diag-from');
    if (g('rl-diag-to')) f.diagTo = g('rl-diag-to');
    if (g('rl-age-min')) f.ageMin = Number(g('rl-age-min'));
    if (g('rl-age-max')) f.ageMax = Number(g('rl-age-max'));
    if (g('rl-risk')) f.risk = [g('rl-risk')];
    if (g('rl-mstage')) f.mStage = [g('rl-mstage')];
    if (g('rl-isup')) f.isup = [Number(g('rl-isup'))];
    if (g('rl-exp')) f.exposure = [g('rl-exp')];
    if (g('rl-fu-min')) f.minFollowupMonths = Number(g('rl-fu-min'));
    if (g('rl-status')) f.followupStatus = g('rl-status');
    ST.filters = f;
    return f;
  }

  function clearFilters() {
    ['rl-diag-from', 'rl-diag-to', 'rl-age-min', 'rl-age-max', 'rl-risk', 'rl-mstage', 'rl-isup', 'rl-exp', 'rl-fu-min', 'rl-status']
      .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    ST.filters = {};
    runCurrent();
  }

  function renderShell() {
    const box = document.getElementById('researchLabRoot');
    if (!box) return;
    if (box.dataset.ready === '1') { runCurrent(); return; }
    box.dataset.ready = '1';
    box.innerHTML = `
      <section class="rl-builder">
        <div class="rl-builder-head">
          <div class="rl-builder-title">
            <b>组合队列筛选器 · Cohort Builder</b>
            <span>全服务端索引计算，支持万例规模秒级切片</span>
          </div>
          <div class="rl-builder-actions">
            <button type="button" class="btn btn-primary btn-sm" onclick="ResearchLab.applyFilters()">▶ 应用筛选并分析</button>
            <button type="button" class="btn btn-outline btn-sm" onclick="ResearchLab.clearFilters()">重置</button>
            <button type="button" class="btn btn-outline btn-sm" onclick="ResearchLab.exportFilteredZip()">⬇ 导出筛选子队列 ZIP</button>
          </div>
        </div>
        <div class="rl-builder-body">
          <div class="rl-filter-grid">
            <div class="rl-field"><label>确诊日期起</label><input id="rl-diag-from" type="date"></div>
            <div class="rl-field"><label>确诊日期止</label><input id="rl-diag-to" type="date"></div>
            <div class="rl-field"><label>诊断年龄 ≥</label><input id="rl-age-min" type="number" min="20" max="110" placeholder="岁"></div>
            <div class="rl-field"><label>诊断年龄 ≤</label><input id="rl-age-max" type="number" min="20" max="110" placeholder="岁"></div>
            <div class="rl-field"><label>CSCO 风险分层</label>
              <select id="rl-risk"><option value="">全部</option><option value="low">低危</option><option value="fav">中危(预后良好)</option><option value="unfav">中危(预后不良)</option><option value="high">高危</option><option value="veryhigh">极高危</option><option value="regional">区域(N1)</option><option value="metastatic">转移(M1)</option></select>
            </div>
            <div class="rl-field"><label>M 分期</label>
              <select id="rl-mstage"><option value="">全部</option><option value="M0">M0</option><option value="M1a">M1a</option><option value="M1b">M1b</option><option value="M1c">M1c</option><option value="m1_nos">M1(未细分)</option></select>
            </div>
            <div class="rl-field"><label>ISUP 分级</label>
              <select id="rl-isup"><option value="">全部</option><option value="1">ISUP 1</option><option value="2">ISUP 2</option><option value="3">ISUP 3</option><option value="4">ISUP 4</option><option value="5">ISUP 5</option></select>
            </div>
            <div class="rl-field"><label>治疗暴露</label>
              <select id="rl-exp"><option value="">全部</option><option value="surgery">根治性手术</option><option value="rt">放疗</option><option value="adt">ADT</option><option value="arpi">ARPI</option><option value="chemo">化疗</option><option value="parp">PARP/试验</option></select>
            </div>
            <div class="rl-field"><label>随访时长 ≥ (月)</label><input id="rl-fu-min" type="number" min="0" placeholder="如 12"></div>
            <div class="rl-field"><label>随访状态</label>
              <select id="rl-status"><option value="">全部</option><option value="在访">在访</option><option value="失访">失访</option><option value="死亡">死亡</option></select>
            </div>
          </div>
        </div>
        <div class="rl-consort" id="rlConsort">正在加载队列统计…</div>
      </section>
      <div class="rl-pub-bar" id="rlPubBar"></div>
      <div class="rl-nav-groups">
        ${MODULE_GROUPS.map((grp, idx) => `<div class="rl-nav-grp rl-grp-${idx + 1}"><div class="rl-nav-grp-t"><i class="rl-grp-num">${esc(grp.num)}</i><span>${esc(grp.title)}</span></div><div class="rl-subtabs">${grp.items.map(([k, l]) => `<button type="button" class="rl-subtab${ST.subtab === k ? ' active' : ''}" data-rltab="${k}" onclick="ResearchLab.setSubtab('${k}')">${esc(l)}</button>`).join('')}</div></div>`).join('')}
      </div>
      <div id="rlBody"></div>`;
    renderPubBar();
    runCurrent();
  }

  function renderPubBar() {
    const bar = document.getElementById('rlPubBar');
    if (!bar || !root.PubTheme) return;
    const cur = root.PubTheme.current();
    const btns = root.PubTheme.listThemes().map(t => {
      const dots = t.palette.slice(0, 5).map(c => `<i style="background:${c}"></i>`).join('');
      return `<button type="button" class="rl-pub-btn${t.id === cur.id ? ' active' : ''}" onclick="ResearchLab.setJournalTheme('${t.id}')" title="${esc(t.subtitle)}"><span class="rl-pub-dots">${dots}</span>${esc(t.name)}</button>`;
    }).join('');
    bar.innerHTML = `<div class="rl-pub-lbl"><b>顶刊制图主题</b><span>纯白底色 · 经典 L 型细黑轴 · 外向刻度 · Helvetica/Arial · 色盲安全色带</span></div><div class="rl-pub-btns">${btns}</div>`;
  }

  function setJournalTheme(id) {
    if (!root.PubTheme) return;
    root.PubTheme.setTheme(id);
    renderPubBar();
    runCurrent();
  }

  function setSubtab(k) {
    ST.subtab = k;
    document.querySelectorAll('.rl-subtab').forEach(b => b.classList.toggle('active', b.dataset.rltab === k));
    runCurrent();
  }

  let __rlReqSeq = 0;

  async function runCurrent() {
    const body = document.getElementById('rlBody');
    if (!body) return;
    const seq = ++__rlReqSeq;
    body.innerHTML = '<div class="rl-panel rl-loading">正在服务端计算科研统计…</div>';
    try {
      if (ST.subtab === 'km') await loadKm(body, seq);
      else if (ST.subtab === 'waterfall') await loadWaterfall(body, seq);
      else if (ST.subtab === 'swimmer') await loadSwimmer(body, seq);
      else if (ST.subtab === 'sankey') await loadSankey(body, seq);
      else if (ST.subtab === 'table1') await loadTable1(body, seq);
      else if (root.ResearchBioinfo) await root.ResearchBioinfo.load(ST.subtab, body, ST.filters, seq, s => s === __rlReqSeq);
    } catch (e) {
      if (seq !== __rlReqSeq) return;
      body.innerHTML = '<div class="rl-panel rl-error">⚠ 统计计算失败：' + esc(e.message) + '</div>';
    }
  }

  /* ---------- 1. Kaplan-Meier ---------- */
  async function loadKm(body, seq) {
    const data = await api('/api/research/km', {
      method: 'POST',
      body: JSON.stringify({ ...ST.km, filters: ST.filters })
    });
    if (seq !== __rlReqSeq) return;
    ST.lastData = data;
    const c = data.consort;
    const cons = document.getElementById('rlConsort');
    if (cons && c) {
      cons.innerHTML = `<span class="rl-consort-lbl">CONSORT 纳排</span>
        <span class="rl-consort-step is-total">可见总库 N = ${c.totalScope}</span>
        <span class="rl-consort-arrow">→</span>
        <span class="rl-consort-step is-filter">筛选入组 n = ${c.afterFilter}</span>
        <span class="rl-consort-arrow">→</span>
        <span class="rl-consort-step is-elig">终点可评估 n = ${c.eligible}</span>
        ${c.excludedNoOrigin ? `<span class="rl-consort-note">（排除缺起始/有效随访日期 ${c.excludedNoOrigin} 例）</span>` : ''}`;
    }

    const pt = root.PubTheme;
    const epTitleMap = { os: 'Overall Survival (OS)', css: 'Cancer-Specific Survival (CSS)', bcr: 'Biochemical Recurrence-Free Survival', crpc: 'CRPC-Free Survival', met: 'Metastasis-Free Survival (MFS)' };
    const nGrp = (data.groups || []).length;
    const riskRowH = 16;
    const riskBlockH = nGrp ? (28 + nGrp * riskRowH) : 0;
    const W = 860, plotTop = 36, plotH = 290, padL = 112, padR = 26;
    const plotW = W - padL - padR;
    const yAxisBot = plotTop + plotH;
    const H = yAxisBot + 48 + riskBlockH;
    const maxT = Math.max(12, data.ticks[data.ticks.length - 1] || data.maxTime || 12);
    const xOf = t => padL + (t / maxT) * plotW;
    const yOf = s => plotTop + (1 - s) * plotH;

    let svg = pt.svgOpen('rlKmSvg', W, H, 920);
    svg += pt.panelHeader('a', epTitleMap[ST.km.endpoint] || 'Kaplan–Meier Survival Curve', 14, 22);
    svg += pt.lAxes(padL, plotTop, W - padR, yAxisBot);

    /* 纯净顶刊坐标刻度（无冗余网格，仅保留 50% 中位生存细虚线） */
    for (let i = 0; i <= 5; i++) {
      const s = i * 0.2;
      svg += pt.yTick(padL, yOf(s), Math.round(s * 100) + '%');
    }
    svg += `<line x1="${padL}" y1="${yOf(0.5).toFixed(1)}" x2="${W - padR}" y2="${yOf(0.5).toFixed(1)}" stroke="#BDBDBD" stroke-width="0.9" stroke-dasharray="4,3"/>`;
    data.ticks.forEach(tk => { svg += pt.xTick(xOf(tk), yAxisBot, String(tk)); });
    svg += `<text class="pub-axlbl" x="${padL + plotW / 2}" y="${yAxisBot + 34}" text-anchor="middle">Time (months)</text>`;
    svg += `<text class="pub-axlbl" x="20" y="${plotTop + plotH / 2}" text-anchor="middle" transform="rotate(-90 20 ${plotTop + plotH / 2})">Survival Probability (%)</text>`;

    data.groups.forEach((g, gi) => {
      if (!g.points || !g.points.length) return;
      const col = pt.color(gi);
      if (ST.km.showCi && g.points.length >= 2) {
        let hiPts = [], loPts = [], prevHi = 1, prevLo = 1;
        g.points.forEach((q, idx) => {
          const x = xOf(Math.min(maxT, q.t));
          if (idx > 0) {
            hiPts.push(`${x.toFixed(1)},${yOf(prevHi).toFixed(1)}`);
            loPts.push(`${x.toFixed(1)},${yOf(prevLo).toFixed(1)}`);
          }
          hiPts.push(`${x.toFixed(1)},${yOf(q.hi).toFixed(1)}`);
          loPts.push(`${x.toFixed(1)},${yOf(q.lo).toFixed(1)}`);
          prevHi = q.hi; prevLo = q.lo;
        });
        svg += `<polygon points="${hiPts.join(' ')} ${loPts.reverse().join(' ')}" fill="${col}" opacity="0.13"/>`;
      }
      let d = '', prevS = 1;
      g.points.forEach((q, idx) => {
        const x = xOf(Math.min(maxT, q.t)), yPrev = yOf(prevS), yCur = yOf(q.s);
        if (idx === 0) d += `M${x.toFixed(1)},${yCur.toFixed(1)}`;
        else d += ` L${x.toFixed(1)},${yPrev.toFixed(1)} L${x.toFixed(1)},${yCur.toFixed(1)}`;
        prevS = q.s;
      });
      svg += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.1"/>`;
      /* 经典 survminer 十字删失标记 (+) */
      g.points.forEach(q => {
        if (q.censored > 0) {
          const x = xOf(Math.min(maxT, q.t)), y = yOf(q.s);
          svg += `<line x1="${x.toFixed(1)}" y1="${(y - 3.2).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(y + 3.2).toFixed(1)}" stroke="${col}" stroke-width="1.15"/>`;
          svg += `<line x1="${(x - 2.6).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + 2.6).toFixed(1)}" y2="${y.toFixed(1)}" stroke="${col}" stroke-width="1.15"/>`;
        }
      });
      const ly = plotTop + 14 + gi * 17;
      svg += `<line x1="${W - padR - 186}" y1="${ly - 3}" x2="${W - padR - 168}" y2="${ly - 3}" stroke="${col}" stroke-width="2.2"/>`;
      svg += `<text x="${W - padR - 162}" y="${ly}" font-size="10">${esc(g.label)} (<tspan class="pub-it">n</tspan>=${g.n}, E=${g.events})</text>`;
    });
    if (data.logRank && data.logRank.p != null) {
      svg += `<text x="${padL + 12}" y="${yAxisBot - 14}" font-size="11" font-weight="700">Log-rank ${pt.fmtPSvg(data.logRank.p)}  (χ² = ${data.logRank.chi2})</text>`;
    }

    /* 顶刊风格：SVG 内嵌精确对齐的 Number at Risk 风险人数表（导出投稿直接可用） */
    if (nGrp) {
      const rTop = yAxisBot + 50;
      svg += `<text x="${padL - 8}" y="${rTop + 4}" text-anchor="end" font-size="9.5" font-weight="700">No. at risk</text>`;
      svg += `<line x1="${padL}" y1="${rTop + 8}" x2="${W - padR}" y2="${rTop + 8}" stroke="#CCCCCC" stroke-width="0.7"/>`;
      data.groups.forEach((g, gi) => {
        const col = pt.color(gi);
        const ry = rTop + 22 + gi * riskRowH;
        svg += `<text x="${padL - 8}" y="${ry}" text-anchor="end" font-size="9.2" font-weight="700" fill="${col}">${esc(g.label.slice(0, 11))}</text>`;
        (g.atRisk || []).forEach(ar => {
          svg += `<text x="${xOf(ar.t).toFixed(1)}" y="${ry}" text-anchor="middle" font-size="9.2" fill="#222222">${ar.n}</text>`;
        });
      });
    }
    svg += `</svg>`;

    const atRiskTable = `<div class="ws2-table-wrap" style="margin-top:10px"><table class="ws2-table"><thead><tr><th>分组 (Number at Risk)</th>${data.ticks.map(t => `<th>${t}月</th>`).join('')}<th>中位生存(月)</th><th>1年/3年/5年生存率</th></tr></thead><tbody>` +
      data.groups.map((g, gi) => `<tr><td><span style="display:inline-block;width:10px;height:10px;background:${pt.color(gi)};margin-right:6px"></span><b>${esc(g.label)}</b></td>${g.atRisk.map(x => `<td>${x.n}</td>`).join('')}<td><b>${g.median != null ? g.median : 'NR (未达到)'}</b></td><td>${g.rates.m12 != null ? g.rates.m12 + '%' : '—'} / ${g.rates.m36 != null ? g.rates.m36 + '%' : '—'} / ${g.rates.m60 != null ? g.rates.m60 + '%' : '—'}</td></tr>`).join('') +
      `</tbody></table></div>`;

    const sel = (k, val, opts) => `<select onchange="ResearchLab.setKm('${k}',this.value)">${opts.map(([v, l]) => `<option value="${v}"${val === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>生存终点 ${sel('endpoint', ST.km.endpoint, [['os', 'OS 总生存'], ['css', 'CSS 肿瘤特异性生存'], ['bcr', 'BCR-FS 无生化复发'], ['crpc', 'CRPC-FS 无去势抵抗'], ['met', 'MFS 无转移生存']])}</label>
        <label>起始时间 ${sel('origin', ST.km.origin, [['diag', '初诊日期'], ['surg', '根治术日期'], ['rt', '放疗结束日'], ['adt', '首次ADT日期']])}</label>
        <label>分组维度 ${sel('groupBy', ST.km.groupBy, [['risk', 'CSCO 风险分层'], ['isup', 'ISUP 分级'], ['treatment', '一线治疗'], ['mstage', 'M0 vs M1'], ['burden', 'CHAARTED 瘤负荷'], ['age', '诊断年龄段'], ['hrr', 'HRR 基因状态'], ['none', '不分组(全队列)']])}</label>
        <label style="cursor:pointer"><input type="checkbox"${ST.km.showCi ? ' checked' : ''} onchange="ResearchLab.setKm('showCi',this.checked)"> 95% CI 置信带</label>
        <div class="rl-exp-group">
          <button type="button" class="btn btn-outline btn-sm" onclick="ChartsCockpit.exportSvg('#rlKmSvg','KM_${esc(ST.km.endpoint)}.svg')">⬇ SVG</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="PubTheme.exportPng('#rlKmSvg','KM_${esc(ST.km.endpoint)}_300dpi.png',3)">⬇ 300DPI PNG</button>
        </div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">可评估例数<b>${c.eligible}</b></div>
        <div class="rl-stat-badge">Reverse KM 中位随访<b>${data.reverseKmMedianFollowup != null ? data.reverseKmMedianFollowup + ' 月' : '未达到'}</b></div>
        <div class="rl-stat-badge">Log-rank p 值<b>${fmtP(data.logRank && data.logRank.p)}</b></div>
      </div>
      ${svg}
      ${atRiskTable}
    </div>`;
  }

  /* ---------- 2. PSA Waterfall Plot ---------- */
  async function loadWaterfall(body, seq) {
    const data = await api('/api/research/waterfall', {
      method: 'POST',
      body: JSON.stringify({ drug: ST.wf.drug, filters: ST.filters })
    });
    if (seq !== __rlReqSeq) return;
    const pt = root.PubTheme;
    const th = pt.current();
    const W = 860, H = 330, pad = { t: 36, r: 24, b: 42, l: 62 };
    const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const yOf = pct => pad.t + ((100 - pct) / 200) * plotH;
    const y0 = yOf(0), y50 = yOf(-50), y90 = yOf(-90);
    let svg = pt.svgOpen('rlWfSvg', W, H, 920);
    svg += pt.panelHeader('a', `Best PSA Change from Baseline (Waterfall Plot · <tspan class="pub-it">n</tspan>=${data.evaluable})`, 14, 22);
    svg += `<line class="pub-axis" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${H - pad.b}"/>`;
    [100, 50, 0, -50, -90, -100].forEach(v => {
      const y = yOf(v);
      svg += pt.yTick(pad.l, y, (v > 0 ? '+' : '') + v + '%');
      if (v === 0) svg += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#111111" stroke-width="1.1"/>`;
      else if (v === -50 || v === -90) svg += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="${th.primary}" stroke-width="0.95" stroke-dasharray="4,3"/>`;
    });
    const bars = data.bars || [];
    if (bars.length) {
      const bw = Math.max(2, plotW / bars.length - 1);
      bars.forEach((b, i) => {
        const x = pad.l + (i / bars.length) * plotW;
        const y = b.pct >= 0 ? yOf(b.pct) : y0;
        const h = Math.max(1.5, Math.abs(yOf(b.pct) - y0));
        const col = b.pct <= -90 ? th.wf.deep : b.pct <= -50 ? th.wf.mid : b.pct < 0 ? th.wf.mild : th.wf.prog;
        svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${col}" style="cursor:pointer" onclick="openPatientFromCohort('${esc(b.id)}')"><title>${esc(b.id + ' ' + b.name + ' · ' + b.regimen + ' · 基线 ' + b.basePsa + ' → 最低 ' + b.nadirPsa + ' (' + b.rawPct + '%)')}</title></rect>`;
      });
    } else {
      svg += `<text x="${pad.l + plotW / 2}" y="${H / 2}" text-anchor="middle" font-size="11.5" class="pub-muted">暂无满足基线+治疗后 PSA 评估条件的病例</text>`;
    }
    svg += `<text x="${W - pad.r - 4}" y="${(y50 - 4).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="700" fill="${th.primary}">PSA50 (${data.psa50Rate}%)</text>`;
    svg += `<text x="${W - pad.r - 4}" y="${(y90 - 4).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="700" fill="${th.primary}">PSA90 (${data.psa90Rate}%)</text>`;
    svg += `<text class="pub-axlbl" x="16" y="${pad.t + plotH / 2}" text-anchor="middle" transform="rotate(-90 16 ${pad.t + plotH / 2})">Best PSA Change (%)</text>`;
    svg += `<text class="pub-axlbl" x="${pad.l + plotW / 2}" y="${H - 10}" text-anchor="middle">Individual Patients (Ranked by Best PSA Response)</text>`;
    svg += `</svg>`;

    /* 药物/方案筛选下拉：把当前队列里真实存在的全部药品与方案列出来，
       医生直接选，不用手输药名（手输拼错/简写都会静默得到空图）。 */
    const drugOpts = Array.isArray(data.drugOptions) ? data.drugOptions : [];
    const regimenOpts = Array.isArray(data.regimenOptions) ? data.regimenOptions : [];
    const curDrug = ST.wf.drug || '';
    const seenDrug = new Set(drugOpts.map(o => o.name));
    const regimenOnly = regimenOpts.filter(o => !seenDrug.has(o.name));
    const optHtml = o => `<option value="${esc(o.name)}"${o.name === curDrug ? ' selected' : ''}>${esc(o.name)}（${o.count} 例）</option>`;
    const knownCur = !curDrug || seenDrug.has(curDrug) || regimenOnly.some(o => o.name === curDrug);
    const wfSelect = `<select id="rlWfDrug" onchange="ResearchLab.setWfDrug()" style="width:320px;max-width:100%">` +
      `<option value=""${curDrug ? '' : ' selected'}>全部（按一线方案）</option>` +
      (knownCur ? '' : `<option value="${esc(curDrug)}" selected>${esc(curDrug)}（自定义）</option>`) +
      (drugOpts.length ? `<optgroup label="药品">${drugOpts.map(optHtml).join('')}</optgroup>` : '') +
      (regimenOnly.length ? `<optgroup label="方案">${regimenOnly.map(optHtml).join('')}</optgroup>` : '') +
      `</select>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>筛选特定药物/方案 ${wfSelect}</label>
        <div class="rl-exp-group">
          <button type="button" class="btn btn-outline btn-sm" onclick="ChartsCockpit.exportSvg('#rlWfSvg','PSA_Waterfall.svg')">⬇ SVG</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="PubTheme.exportPng('#rlWfSvg','PSA_Waterfall_300dpi.png',3)">⬇ 300DPI PNG</button>
        </div>
      </div>
      <div class="rl-stat-badges">
        <div class="rl-stat-badge">可评估例数<b>${data.evaluable} / ${data.total}${data.sampled ? '（分位保真抽样 180 柱展示）' : ''}</b></div>
        <div class="rl-stat-badge">PSA50 达标率<b>${data.psa50Rate}% (${data.psa50Count})</b></div>
        <div class="rl-stat-badge">PSA90 达标率<b>${data.psa90Rate}% (${data.psa90Count})</b></div>
        ${data.psa02Rate != null ? `<div class="rl-stat-badge">深度缓解 PSA≤0.2<b>${data.psa02Rate}% (${data.psa02Count})</b></div>` : ''}
      </div>
      ${svg}
      <div class="ws2-muted" style="margin-top:6px">点击任意柱条可直接跳转到该患者工作台；涨幅超过 +100% 截断于 +100% 展示。</div>
    </div>`;
  }

  /* ---------- 3. Cohort Swimmer Plot ---------- */
  async function loadSwimmer(body, seq) {
    const data = await api('/api/research/swimmer', {
      method: 'POST',
      body: JSON.stringify({ limit: ST.sw.limit, filters: ST.filters })
    });
    if (seq !== __rlReqSeq) return;
    const pt = root.PubTheme;
    const th = pt.current();
    const lanes = data.lanes || [];
    const rowH = 18, pad = { t: 36, r: 34, b: 44, l: 108 };
    const W = 880, H = Math.max(200, pad.t + pad.b + lanes.length * rowH);
    const plotW = W - pad.l - pad.r;
    const maxM = Math.max(12, data.maxMonths || 12);
    const xOf = m => pad.l + (m / maxM) * plotW;

    let svg = pt.svgOpen('rlSwSvg', W, H, 940);
    svg += pt.panelHeader('a', `Cohort Treatment Duration &amp; Milestones (Swimmer Plot · Top ${lanes.length})`, 14, 22);
    svg += pt.lAxes(pad.l, pad.t, W - pad.r, H - pad.b);
    const step = maxM <= 24 ? 6 : 12;
    for (let t = 0; t <= maxM; t += step) {
      svg += pt.xTick(xOf(t), H - pad.b, String(t));
    }
    svg += `<text class="pub-axlbl" x="${pad.l + plotW / 2}" y="${H - 8}" text-anchor="middle">Follow-up Duration (months)</text>`;
    lanes.forEach((ln, i) => {
      const y = pad.t + i * rowH;
      svg += `<text x="${pad.l - 7}" y="${y + 12}" text-anchor="end" font-size="9.2" fill="#222222" style="cursor:pointer" onclick="openPatientFromCohort('${esc(ln.id)}')">${esc(ln.id)} ${esc(ln.name.slice(0, 4))}</text>`;
      svg += `<rect x="${pad.l}" y="${y + 4}" width="${Math.max(3, xOf(ln.months) - pad.l).toFixed(1)}" height="9" fill="#EAEAEA"/>`;
      ln.segs.forEach(s => {
        const sx = xOf(s.s), sw = Math.max(3, xOf(s.e) - sx);
        const col = th.tx[s.group] || s.color;
        svg += `<rect x="${sx.toFixed(1)}" y="${y + 4}" width="${sw.toFixed(1)}" height="9" fill="${col}"><title>${esc(ln.id + ' · ' + s.label + ' (' + s.s + '→' + s.e + '月)')}</title></rect>`;
      });
      if (ln.ongoing) {
        const ex = xOf(ln.months);
        svg += `<polygon points="${ex.toFixed(1)},${y + 3.5} ${(ex + 5.5).toFixed(1)},${y + 8.5} ${ex.toFixed(1)},${y + 13.5}" fill="#111111"/>`;
      }
      ln.events.forEach(ev => {
        const ex = xOf(Math.min(maxM, ev.m));
        const evCol = ev.kind === '死亡' ? '#111111' : (ev.kind === 'CRPC' ? th.accent : (ev.kind === '转移' ? th.warn : th.primary));
        svg += `<circle cx="${ex.toFixed(1)}" cy="${y + 8.5}" r="3.6" fill="${evCol}" stroke="#FFFFFF" stroke-width="1"><title>${esc(ev.kind + ' @ ' + ev.m + '月')}</title></circle>`;
      });
    });
    svg += `</svg>`;
    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>展示例数（按随访时长排序）
          <select onchange="ResearchLab.setSwLimit(this.value)">${[20, 40, 60, 100].map(n => `<option value="${n}"${ST.sw.limit === n ? ' selected' : ''}>Top ${n}</option>`).join('')}</select>
        </label>
        <div class="ck-legend" style="margin:0">
          <span><i style="color:${th.tx.surgery}">■</i> 手术</span><span><i style="color:${th.tx.rt}">■</i> 放疗</span><span><i style="color:${th.tx.adt}">■</i> ADT</span><span><i style="color:${th.tx.adt_arpi}">■</i> ADT+ARPI</span><span><i style="color:${th.tx.chemo}">■</i> 化疗</span>
          <span><i style="color:${th.primary}">●</i> BCR</span><span><i style="color:${th.warn}">●</i> 转移</span><span><i style="color:${th.accent}">●</i> CRPC</span><span><i style="color:#111111">▶</i> 在访</span>
        </div>
        <div class="rl-exp-group">
          <button type="button" class="btn btn-outline btn-sm" onclick="ChartsCockpit.exportSvg('#rlSwSvg','Cohort_Swimmer.svg')">⬇ SVG</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="PubTheme.exportPng('#rlSwSvg','Cohort_Swimmer_300dpi.png',3)">⬇ 300DPI PNG</button>
        </div>
      </div>
      ${svg}
    </div>`;
  }

  /* ---------- 4. Treatment Sankey Flow ---------- */
  async function loadSankey(body, seq) {
    const data = await api('/api/research/sankey', {
      method: 'POST',
      body: JSON.stringify({ filters: ST.filters })
    });
    if (seq !== __rlReqSeq) return;
    const pt = root.PubTheme;
    const cols = data.columns || [];
    const W = 900, H = 420, padT = 48, padB = 20, nodeW = 14;
    const colXs = [24, 292, 562, 816];

    const nodeGeom = new Map();
    const usableH = H - padT - padB;
    cols.forEach((col, ci) => {
      const tot = col.nodes.reduce((s, x) => s + x.value, 0) || 1;
      const gap = 8;
      const avail = Math.max(80, usableH - gap * Math.max(0, col.nodes.length - 1));
      let curY = padT;
      col.nodes.forEach((nd, ni) => {
        const h = Math.max(6, (nd.value / tot) * avail);
        nodeGeom.set(`${ci}|${nd.name}`, { x: colXs[ci], y: curY, h, outOff: 0, inOff: 0, color: pt.color(ni), value: nd.value });
        curY += h + gap;
      });
    });

    let svg = pt.svgOpen('rlSkSvg', W, H, 940);
    svg += pt.panelHeader('a', `Real-World Treatment Pathway Flow (Alluvial / Sankey · <tspan class="pub-it">N</tspan>=${data.total})`, 14, 20);
    cols.forEach((col, ci) => {
      svg += `<text x="${colXs[ci] + nodeW / 2}" y="38" text-anchor="${ci === 0 ? 'start' : ci === 3 ? 'end' : 'middle'}" font-size="10.5" font-weight="700">${esc(col.title)}</text>`;
    });

    (data.links || []).forEach(lk => {
      const s = nodeGeom.get(`${lk.sc}|${lk.sn}`);
      const d = nodeGeom.get(`${lk.dc}|${lk.dn}`);
      if (!s || !d) return;
      const sh = Math.max(1.5, (lk.value / Math.max(1, s.value)) * s.h);
      const dh = Math.max(1.5, (lk.value / Math.max(1, d.value)) * d.h);
      const y0 = s.y + s.outOff + sh / 2;
      const y1 = d.y + d.inOff + dh / 2;
      s.outOff += sh;
      d.inOff += dh;
      const x0 = s.x + nodeW, x1 = d.x, mx = (x0 + x1) / 2;
      svg += `<path d="M${x0},${y0.toFixed(1)} C${mx},${y0.toFixed(1)} ${mx},${y1.toFixed(1)} ${x1},${y1.toFixed(1)}" fill="none" stroke="${s.color}" stroke-width="${Math.max(1.5, Math.min(sh, dh)).toFixed(1)}" opacity="0.26"><title>${esc(lk.sn + ' → ' + lk.dn + '：' + lk.value + ' 例')}</title></path>`;
    });

    nodeGeom.forEach((g, key) => {
      const [ciStr, name] = key.split('|');
      const ci = Number(ciStr);
      svg += `<rect x="${g.x}" y="${g.y.toFixed(1)}" width="${nodeW}" height="${g.h.toFixed(1)}" fill="${g.color}"/>`;
      const tx = ci === 3 ? g.x - 6 : g.x + nodeW + 6;
      const anc = ci === 3 ? 'end' : 'start';
      svg += `<text x="${tx}" y="${(g.y + g.h / 2 + 3.5).toFixed(1)}" text-anchor="${anc}" font-size="10" font-weight="600">${esc(name)} (${g.value})</text>`;
    });
    svg += `</svg>`;

    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <span>真实世界诊疗流向（总计 <b>${data.total}</b> 例 · 悬停路径查看人数）</span>
        <div class="rl-exp-group">
          <button type="button" class="btn btn-outline btn-sm" onclick="ChartsCockpit.exportSvg('#rlSkSvg','Treatment_Sankey.svg')">⬇ SVG</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="PubTheme.exportPng('#rlSkSvg','Treatment_Sankey_300dpi.png',3)">⬇ 300DPI PNG</button>
        </div>
      </div>
      ${svg}
    </div>`;
  }

  /* ---------- 5. Auto Table 1 ---------- */
  async function loadTable1(body, seq) {
    const data = await api('/api/research/table1', {
      method: 'POST',
      body: JSON.stringify({ groupBy: ST.t1.groupBy, filters: ST.filters })
    });
    if (seq !== __rlReqSeq) return;
    ST.lastData = data;
    const head = `<tr><th>变量</th><th>总队列 (N=${data.total})</th>${data.groupHeaders.map(g => `<th>${esc(g.name)} (n=${g.n})</th>`).join('')}<th>SMD</th><th>p 值</th><th>检验方法</th></tr>`;
    const rowsHtml = data.rows.map(r => `<tr class="${r.type === 'group' ? 't1-grp' : ''}"><td>${esc(r.label)}</td><td>${esc(r.overall)}</td>${r.values.map(v => `<td>${esc(v)}</td>`).join('')}<td>${r.smd != null ? `<b style="color:${r.smd >= 0.2 ? '#A8443C' : '#00694B'}">${r.smd.toFixed(3)}</b>` : ''}</td><td><b>${r.p != null ? fmtP(r.p) : ''}</b></td><td class="ws2-muted">${esc(r.test || '')}</td></tr>`).join('');
    const sel = opts => `<select onchange="ResearchLab.setT1Group(this.value)">${opts.map(([v, l]) => `<option value="${v}"${ST.t1.groupBy === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    body.innerHTML = `<div class="rl-panel">
      <div class="rl-ctrl-bar">
        <label>分组列 ${sel([['risk', 'CSCO 风险分层'], ['treatment', '一线治疗'], ['mstage', 'M0 vs M1'], ['burden', 'CHAARTED 瘤负荷'], ['age', '诊断年龄段'], ['hrr', 'HRR 状态'], ['none', '不分组']])}</label>
        <button type="button" class="btn btn-outline btn-sm" style="margin-left:auto" onclick="ResearchLab.exportTable1Csv()">⬇ 导出 Table 1 CSV</button>
      </div>
      <div class="ws2-table-wrap"><table class="rl-t1-table"><thead>${head}</thead><tbody>${rowsHtml}</tbody></table></div>
      <div class="ws2-muted" style="margin-top:8px">连续变量：Median [Q1, Q3] (Mean±SD)；分类变量：n (%)；SMD = 标准化均差（万例大样本下 SMD &lt; 0.1 提示均衡，≥0.2 提示显著不均衡）。</div>
    </div>`;
  }

  function exportTable1Csv() {
    const d = ST.lastData;
    if (!d || !d.rows) return;
    const csvCell = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = [['变量', `总队列(N=${d.total})`, ...d.groupHeaders.map(g => `${g.name}(n=${g.n})`), 'SMD', 'p值', '检验方法']];
    d.rows.forEach(r => lines.push([r.label.trim(), r.overall, ...r.values, r.smd != null ? r.smd.toFixed(3) : '', r.p != null ? fmtP(r.p) : '', r.test || '']));
    const content = '\uFEFF' + lines.map(r => r.map(csvCell).join(',')).join('\r\n');
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    a.href = url;
    a.download = 'Table1_' + (d.groupBy || 'cohort') + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function exportFilteredZip() {
    collectFilters();
    if (typeof window.exportResearchZip === 'function') {
      await window.exportResearchZip({ filters: ST.filters });
    }
  }

  root.ResearchLab = {
    open: renderShell,
    refresh: runCurrent,
    setSubtab,
    setJournalTheme,
    applyFilters: () => { collectFilters(); runCurrent(); },
    clearFilters,
    setKm: (k, v) => { ST.km[k] = v; runCurrent(); },
    setWfDrug: () => { ST.wf.drug = (document.getElementById('rlWfDrug') || {}).value || ''; runCurrent(); },
    setSwLimit: v => { ST.sw.limit = Number(v) || 40; runCurrent(); },
    setT1Group: v => { ST.t1.groupBy = v; runCurrent(); },
    exportTable1Csv,
    exportFilteredZip
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
