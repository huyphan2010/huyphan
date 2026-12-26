'use strict';
/* v2.0.33 App Nov AI trong May tinh Giam doc — sao dung giao dien nov.ai.vn
   (kiem ke 24/12/2026): sidebar trai logo song xanh-tim, tim cong cu,
   Bang dieu khien / Grok vo han HOT / Lich su, 9 nhom CONG CU AI, the so du
   Credit; main: thanh tren tim ⌘K + Credit + Nap tien, luoi tool theo nhom,
   bam tool mo form (breadcrumb, SV + ten model, chip gia, Thiet lap trai +
   ket qua phai, Model AI + Doi mo hop chon model con, fields dung schema,
   preview anh/video/audio tham chieu that, o link ban hang nut Lay tu dien
   ten + anh, Chi phi estimate + So du + nguon gia, nut Tao ngay xanh la:
   estimate -> hop xac nhan Credit -> create). Model bao tri: Tao khoa.
   Model web-only/khong apiModel: ghi ro tao tren web Nov, khong gia vo.
   Poll state 3 giay khi co job chay, chi cap nhat vung job/so du khi form
   dang mo (khong dung lai DOM lam mat file/preview/chu dang go). */
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (n) => n === null || n === undefined || n === '' || !Number.isFinite(Number(n))
    ? 'chưa rõ' : Number(n).toLocaleString('vi-VN');
  const vnd = (c) => window.VND ? VND.nov(c) : '';

  let state = null, stateAt = 0, root = null;
  let page = 'home'; // home | tool | history | grok
  let selectedToolId = '', modelIndex = 0, groupFilter = '', query = '';
  let formValues = {}, filesByKey = {}, linkStatus = '', linkBusy = false;
  let lastEstimate = null, estimateBusy = false, estimateSeq = 0, estimateTimer = null;
  let createBusy = false, historyFilter = 'all';
  let pollTimer = null, tickTimer = null, confirmResolve = null, toastTimer = null;

  /* ---------- hop xac nhan Credit + toast + hop chon model (gan 1 lan) ---------- */
  const confirmBox = document.createElement('div');
  confirmBox.id = 'nv-confirm';
  confirmBox.innerHTML = '<div class="nv-confirm-box" role="dialog" aria-modal="true">' +
    '<h3>💳 Xác nhận trừ Credit Nov AI</h3><div id="nv-confirm-text"></div>' +
    '<div class="nv-row"><button class="nv-btn primary" id="nv-confirm-yes" type="button">Đồng ý tạo</button>' +
    '<button class="nv-btn" id="nv-confirm-no" type="button">Để sau</button></div></div>';
  document.body.appendChild(confirmBox);
  const closeConfirm = (v) => { confirmBox.classList.remove('open'); if (confirmResolve) { const r = confirmResolve; confirmResolve = null; r(v); } };
  confirmBox.querySelector('#nv-confirm-yes').onclick = () => closeConfirm(true);
  confirmBox.querySelector('#nv-confirm-no').onclick = () => closeConfirm(false);
  confirmBox.addEventListener('click', (e) => { if (e.target === confirmBox) closeConfirm(false); });
  function askConfirm(html) {
    confirmBox.querySelector('#nv-confirm-text').innerHTML = html;
    confirmBox.classList.add('open');
    return new Promise((r) => { confirmResolve = r; });
  }

  const toastEl = document.createElement('div');
  toastEl.id = 'nv-toast'; toastEl.setAttribute('role', 'status');
  document.body.appendChild(toastEl);
  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add('open');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('open'), 6500);
  }

  const modelDialog = document.createElement('div');
  modelDialog.id = 'nv-model-dialog';
  document.body.appendChild(modelDialog);
  modelDialog.addEventListener('click', (e) => { if (e.target === modelDialog) closeModelDialog(); });
  function closeModelDialog() { modelDialog.classList.remove('open'); modelDialog.innerHTML = ''; }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeModelDialog(); if (confirmBox.classList.contains('open')) closeConfirm(false); }
    if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'k' && root && root.offsetParent !== null) {
      e.preventDefault();
      const inp = root.querySelector('#nv-search-top');
      if (inp) { inp.focus(); inp.select(); }
    }
  });

  async function api(path, opts) {
    const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || ('Lỗi ' + r.status)); e.data = d; throw e; }
    return d;
  }

  /* ---------- du lieu ---------- */
  const tools = () => (state && state.tools) || [];
  const jobs = () => (state && state.jobs) || [];
  function groups() {
    if (state && Array.isArray(state.groups) && state.groups.length) return state.groups;
    const seen = [];
    for (const t of tools()) {
      const name = t.groupName || t.group || 'Công cụ AI';
      if (!seen.find((g) => g.id === name)) seen.push({ id: name, name, tools: [] });
    }
    return seen;
  }
  function toolsOfGroup(g) {
    if (Array.isArray(g.tools) && g.tools.length && typeof g.tools[0] === 'object') return g.tools;
    const ids = Array.isArray(g.tools) ? g.tools : null;
    return tools().filter((t) => ids ? ids.includes(t.id)
      : (t.group === g.id || t.group === g.name || t.groupName === g.name));
  }
  function groupNameOf(t) {
    const g = groups().find((x) => toolsOfGroup(x).some((y) => y.id === t.id));
    return (g && g.name) || t.groupName || t.group || 'Công cụ AI';
  }
  const toolById = (id) => tools().find((t) => t.id === id) || null;
  const curTool = () => toolById(selectedToolId);
  const modelsOf = (t) => (t && t.models) || [];
  const curModel = () => { const t = curTool(); return t ? (modelsOf(t)[modelIndex] || null) : null; };
  const defaultModel = (t) => modelsOf(t)[t.defaultModelIndex || 0] || modelsOf(t)[0] || null;
  function apiOk(t, m) {
    if (!t || !m) return false;
    const support = m.apiSupport !== undefined ? m.apiSupport : t.apiSupport;
    if (support === false) return false;
    if (typeof support === 'string' && /web|none|unsupported|khong|không/i.test(support)) return false;
    return !!m.apiModel;
  }
  const priceLabel = (m) => {
    if (!m || m.price === null || m.price === undefined) return 'giá theo lựa chọn';
    const p = m.livePricing;
    const unit = m.unit ? (String(m.unit).startsWith('/') ? m.unit : '/' + m.unit) : '';
    if (p && p.min_price !== undefined && p.max_price !== undefined &&
        Number(p.min_price) !== Number(p.max_price) && Number(p.min_price) > 0)
      return 'từ ' + fmt(p.min_price) + ' Credit' + unit;
    return fmt(m.price) + ' Credit' + unit;
  };
  /* ---- v2.0.33: lua chon + gia dung nhu web Nov (liveParams/livePricing) ---- */
  const PARAM_ALIASES = { aspect_ratio: ['p_aspect_ratio', 'size'], p_aspect_ratio: ['aspect_ratio', 'size'],
    size: ['aspect_ratio', 'p_aspect_ratio'], resolution: ['p_resolution'], p_resolution: ['resolution'],
    duration: ['p_duration', 'seconds', 'output_seconds', 'p_duration_seconds'], p_duration: ['duration'],
    quality: ['p_quality'], voice: ['p_voice_id', 'tbh_voice'], speed: ['p_speed'], p_speed: ['speed'],
    prompt: ['text'], text: ['prompt'] };
  function liveParamOf(m, key) {
    const ps = (m && m.liveParams) || [];
    for (const name of [key, ...(PARAM_ALIASES[key] || [])]) {
      const p = ps.find((x) => x.name === name);
      if (p) return p;
    }
    return null;
  }
  function fieldOptions(f) {
    const lp = liveParamOf(curModel(), f.key);
    if (lp && Array.isArray(lp.options) && lp.options.length) return lp.options;
    return f.options || [];
  }
  function visibleFields(t) {
    const m = curModel();
    const fields = (t && t.fields) || [];
    if (!m || !Array.isArray(m.liveParams) || !m.liveParams.length) return fields;
    return fields.filter((f) => {
      if (['image', 'video', 'audio', 'link'].includes(f.type)) return true;
      if (f.key === 'n') return !!liveParamOf(m, 'n');
      if (['select', 'number', 'toggle'].includes(f.type) || /duration/.test(f.key))
        return !!liveParamOf(m, f.key);
      return true;
    });
  }
  function normalizeFormValues() {
    const t = curTool(); if (!t) return;
    for (const f of visibleFields(t)) {
      const lp = liveParamOf(curModel(), f.key);
      const opts = fieldOptions(f);
      if ((f.type === 'select' || (lp && lp.options && lp.options.length)) && opts.length) {
        const v = formValues[f.key] !== undefined ? formValues[f.key] : f.default;
        if (!opts.some((o) => String(o.value) === String(v))) {
          const d = opts.find((o) => String(o.value) === String(lp && lp.default)) || opts[0];
          formValues[f.key] = d.value;
        }
      }
    }
  }
  function liveCostFrontend() {
    const t = curTool(), m = curModel();
    if (!t || !m || !m.livePricing) return null;
    const params = collectParams();
    const p = m.livePricing;
    const fileSecs = Object.values(filesByKey).flat()
      .map((x) => Number(x.durationSec) || 0).find((x) => x > 0) || null;
    const secs = Number(params.duration ?? params.p_duration ?? params.output_seconds) || fileSecs || null;
    const n = Math.max(1, Number(params.n) || 1);
    const chars = String(params.text || params.prompt || '').length;
    const sel = [];
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '' || typeof v === 'boolean') continue;
      sel.push(String(v).toLowerCase());
      const lp = liveParamOf(m, k);
      const o = lp && (lp.options || []).find((x) => String(x.value) === String(v));
      if (o && o.label) sel.push(String(o.label).toLowerCase());
    }
    for (const tb of p.tables || []) {
      const row = (tb.rows || []).find((r) => sel.includes(String(r.label).toLowerCase()));
      if (row && row.prices && row.prices.length) {
        const xs = (tb.columns || []).map((c) => parseFloat(String(c).replace(/[^0-9.]/g, '')));
        let price = row.prices[0];
        if (secs && xs.length) {
          if (secs <= xs[0]) price = Math.round(row.prices[0] * secs / xs[0]);
          else {
            price = null;
            for (let i = 1; i < xs.length; i++) if (secs <= xs[i]) {
              price = Math.round(row.prices[i - 1] +
                (secs - xs[i - 1]) / (xs[i] - xs[i - 1]) * (row.prices[i] - row.prices[i - 1]));
              break;
            }
            if (price === null) {
              const i = xs.length - 1;
              const slope = i > 0 ? (row.prices[i] - row.prices[i - 1]) / (xs[i] - xs[i - 1]) : row.prices[i] / xs[i];
              price = Math.round(row.prices[i] + slope * (secs - xs[i]));
            }
          }
        }
        return Math.round(price * n);
      }
    }
    let best = null;
    for (const it of p.items || []) {
      const parts = String(it.label || '').toLowerCase().split('·').map((x) => x.trim()).filter(Boolean);
      let score = 0; let ok = parts.length > 0;
      for (const part of parts) {
        const dur = part.match(/^(\d+(?:\.\d+)?)s$/);
        const cnt = part.match(/^(\d+)\s*(ảnh|video|lượt|giây|ký tự)$/);
        if (dur) { if (secs && Math.abs(secs - Number(dur[1])) < 0.01) score += 2; else if (secs) { ok = false; break; } }
        else if (cnt) score += 1;
        else if (sel.some((s) => s === part || part.includes(s) || s.includes(part))) score += 2;
        else { ok = false; break; }
      }
      if (ok && (!best || score > best.score)) best = { it, score };
    }
    const calc = (price, unit, label) => {
      const u = String(unit || p.unit || '').toLowerCase();
      if (/ký tự/.test(u)) return Math.max(1, Math.ceil(chars / 1000) * price);
      if (u === 'giây') {
        const base = /^(2k|4k)$/i.test(String(label || '').trim()) && p.default_price > price
          ? Number(p.default_price) : 0;
        return Math.round(base + price * (secs || m.maxSeconds || 5));
      }
      return Math.round(price * n);
    };
    if (best) return calc(Number(best.it.price), best.it.unit, best.it.label);
    if (p.default_price !== undefined && p.default_price !== null)
      return calc(Number(p.default_price), p.unit, '');
    return null;
  }
  const modelTitle = (m, t) => m ? ((m.server ? m.server + ' · ' : '') + (m.name || (t && t.name) || 'Model AI'))
    : ((t && t.name) || 'Công cụ AI');
  const modelDesc = (m, t) => (m && m.desc) || (t && t.desc) || '';
  const maxLabel = (m, t) => m && m.maxSeconds
    ? '⏱ Tối đa ' + fmt(m.maxSeconds) + ' giây'
    : (t && ['video', 'sales'].includes(t.kind) ? '⏱ Nov chưa ghi thời gian tối đa' : '');
  const isActive = (j) => ['submitting', 'queued', 'processing', 'running', 'pending'].includes(j.status);
  const isDone = (j) => ['succeeded', 'done', 'completed', 'success'].includes(j.status);
  function statusLabel(s) {
    return { submitting: 'Đang gửi job', queued: 'Đang xếp hàng', pending: 'Đang chờ',
      processing: 'Đang tạo', running: 'Đang tạo', succeeded: 'Đã xong', done: 'Đã xong',
      completed: 'Đã xong', success: 'Đã xong', failed: 'Thất bại', error: 'Lỗi',
      cancelled: 'Đã hủy', canceled: 'Đã hủy' }[s] || s || '—';
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
    const mm = String(m).padStart(2, '0'), ss = String(x).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }
  function elapsedOf(j) {
    const base = Number(j.elapsedSec) || 0;
    return isActive(j) && stateAt ? base + Math.max(0, (Date.now() - stateAt) / 1000) : base;
  }
  function sourceLabel(src) {
    if (!src) return 'nguồn giá: chưa rõ';
    if (/nov-estimate/i.test(src)) return 'estimate thật từ Nov AI';
    if (/bang-gia/i.test(src)) return 'bảng giá Nov hiện tại';
    if (/local|catalog|kiem-ke/i.test(src)) return 'theo kiểm kê 24/12/2026 (chưa lấy được bảng giá trực tiếp)';
    return 'nguồn giá: ' + src;
  }
  const balanceHtml = () => state && state.hasKey
    ? '💰 ' + fmt(state.balanceCredit) + ' Credit' + vnd(state.balanceCredit)
    : '⚠️ Chưa có key Nov';

  /* ---------- khung chung: sidebar + thanh tren ---------- */
  function logoHtml() {
    return '<div class="nv-logo"><svg viewBox="0 0 44 28" aria-hidden="true">' +
      '<defs><linearGradient id="nv-wave" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0" stop-color="#22c55e"/><stop offset=".55" stop-color="#38bdf8"/>' +
      '<stop offset="1" stop-color="#a855f7"/></linearGradient></defs>' +
      '<path d="M2 20 C9 4, 15 26, 22 12 C29 -2, 35 22, 42 8" fill="none" ' +
      'stroke="url(#nv-wave)" stroke-width="4.5" stroke-linecap="round"/></svg>' +
      '<span>Nov <b>AI</b></span></div>';
  }
  function sidebarHtml() {
    const running = jobs().filter(isActive).length;
    const gs = groups();
    return '<aside class="nv-side">' + logoHtml() +
      '<input id="nv-search-side" class="nv-search" type="search" placeholder="Tìm công cụ…" ' +
      'value="' + esc(query) + '" autocomplete="off">' +
      '<nav class="nv-nav">' +
      '<button type="button" class="nv-nav-item' + (page === 'home' && !groupFilter ? ' active' : '') + '" data-nv-page="home">▦ Bảng điều khiển</button>' +
      '<button type="button" class="nv-nav-item grok' + (page === 'grok' ? ' active' : '') + '" data-nv-page="grok">✦ Grok vô hạn <span class="nv-badge hot">HOT</span></button>' +
      '<button type="button" class="nv-nav-item' + (page === 'history' ? ' active' : '') + '" data-nv-page="history">▤ Lịch sử' +
      (running ? ' <span class="nv-badge run" data-nv-running>' + running + ' đang chạy</span>' : '') + '</button></nav>' +
      '<div class="nv-side-label">CÔNG CỤ AI</div><nav class="nv-groups">' +
      gs.map((g) => '<button type="button" class="nv-group-item' + (page === 'home' && groupFilter === g.id ? ' active' : '') +
        '" data-nv-group="' + esc(g.id) + '"><span>' + esc(g.name) + '</span><small>' + toolsOfGroup(g).length + '</small></button>').join('') +
      '</nav>' +
      '<div class="nv-balance-card"><div class="nv-balance-label">Số dư Credit</div>' +
      '<div class="nv-balance-num" data-nv-balance>' + esc(balanceHtml()) + '</div>' +
      (state && state.balanceAt ? '<div class="nv-muted small">cập nhật ' +
        esc(new Date(state.balanceAt).toLocaleTimeString('vi-VN')) + '</div>' : '') +
      (state && state.balanceError ? '<div class="nv-warn small">⚠️ ' + esc(state.balanceError) + '</div>' : '') +
      '<div class="nv-row tight"><a class="nv-btn gold small" href="https://nov.ai.vn/pricing" target="_blank" rel="noopener">Nạp tiền</a>' +
      '<button type="button" class="nv-btn small" data-nv-balance-refresh>↻ Số dư</button></div></div>' +
      '<div class="nv-side-foot">Nov AI trong Văn Phòng AI · ' + esc((state && state.version) || 'v2.0.38') + '</div></aside>';
  }
  function topbarHtml() {
    return '<div class="nv-top"><div class="nv-top-search"><span>⌕</span>' +
      '<input id="nv-search-top" type="search" placeholder="Tìm công cụ…  (⌘K)" value="' + esc(query) + '" autocomplete="off"></div>' +
      '<span class="nv-credit-chip" data-nv-balance>' + esc(balanceHtml()) + '</span>' +
      '<a class="nv-btn gold" href="https://nov.ai.vn/pricing" target="_blank" rel="noopener">+ Nạp tiền</a></div>';
  }
  function noKeyHtml() {
    if (!state || state.hasKey) return '';
    return '<div class="nv-alert">⚠️ <b>Chưa có Nov AI API key.</b> Vào <b>⚙️ Cài đặt AI</b> của Văn Phòng AI, ' +
      'dán key Nov vào (key đã kết nối sẵn trong app chính thì số dư tự hiện ở đây). Chưa có key thì chưa tạo được, ' +
      'vẫn xem được danh sách công cụ + giá.</div>';
  }

  /* ---------- the cong cu / trang chu ---------- */
  function toolCardHtml(t) {
    const m = defaultModel(t);
    const allMaint = modelsOf(t).length > 0 && modelsOf(t).every((x) => x.maintenance);
    return '<button type="button" class="nv-tool-card" data-nv-tool="' + esc(t.id) + '">' +
      '<span class="nv-tool-top"><span class="nv-tool-no">' + (t.no ? '#' + esc(t.no) : '✦') + '</span>' +
      (m && m.isNew ? '<span class="nv-badge new">NEW</span>' : '') +
      (m && m.hot ? '<span class="nv-badge hot">HOT</span>' : '') +
      (allMaint || (m && m.maintenance) ? '<span class="nv-badge maint">BẢO TRÌ</span>' : '') +
      (m && !apiOk(t, m) ? '<span class="nv-badge web">WEB</span>' : '') + '</span>' +
      '<span class="nv-tool-name">' + esc(t.name) + '</span>' +
      '<span class="nv-tool-desc">' + esc(t.desc || '') + '</span>' +
      '<span class="nv-tool-meta"><span class="nv-server">' + esc(m ? (m.server || 'SV') : 'SV') + '</span>' +
      '<span class="nv-tool-model">' + esc(m ? m.name : '') + '</span></span>' +
      '<span class="nv-tool-foot"><span class="nv-price">' + esc(priceLabel(m)) + vnd(m && m.price) + '</span>' +
      '<span class="nv-muted small">' + fmt(t.modelCount || modelsOf(t).length) + ' model</span></span></button>';
  }
  function filteredTools(list) {
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((t) => (t.name + ' ' + (t.desc || '') + ' ' +
      modelsOf(t).map((m) => (m.server || '') + ' ' + (m.name || '')).join(' ')).toLowerCase().includes(q));
  }
  function homeGridHtml() {
    const gs = groupFilter ? groups().filter((g) => g.id === groupFilter) : groups();
    let any = false;
    const html = gs.map((g) => {
      const list = filteredTools(toolsOfGroup(g));
      if (!list.length) return '';
      any = true;
      return '<section class="nv-group-sec"><div class="nv-sec-head"><h2>' + esc(g.name) + '</h2>' +
        '<span class="nv-muted">' + list.length + ' công cụ</span></div>' +
        '<div class="nv-tool-grid">' + list.map(toolCardHtml).join('') + '</div></section>';
    }).join('');
    return any ? html : '<div class="nv-empty">Không thấy công cụ nào khớp “' + esc(query) + '”. Xóa chữ tìm kiếm để xem tất cả.</div>';
  }
  function grokBannerHtml() {
    const g = state && state.grokUnlimited;
    if (!g) return '';
    return '<div class="nv-grok-banner"><div><b>✦ ' + esc(g.name || 'Grok vô hạn') + '</b>' +
      (g.hot ? ' <span class="nv-badge hot">HOT</span>' : '') +
      '<div class="nv-muted">' + esc(g.note || 'Tạo Grok không giới hạn theo gói trên web Nov.') + '</div></div>' +
      '<div class="nv-grok-price">' + esc(g.priceLabel || '') + '</div>' +
      '<a class="nv-btn purple" href="' + esc(g.url || 'https://nov.ai.vn/pricing') + '" target="_blank" rel="noopener">Xem gói trên Nov →</a></div>';
  }
  function homeHtml() {
    return '<h1 class="nv-title">Bảng điều khiển</h1>' +
      '<p class="nv-muted nv-sub">' + fmt(tools().length) + ' công cụ AI của Nov — bấm công cụ nào mở form tạo của công cụ đó, ' +
      'đổi model con, xem giá Credit trước khi tạo.' +
      (state && state.catalogNote ? ' ' + esc(state.catalogNote) : '') + '</p>' +
      noKeyHtml() + grokBannerHtml() +
      '<div id="nv-home-grid">' + homeGridHtml() + '</div>' +
      '<section class="nv-card nv-home-jobs"><div class="nv-sec-head"><h2>Lịch sử gần đây</h2>' +
      '<button type="button" class="nv-btn small" data-nv-page="history">Xem tất cả →</button></div>' +
      '<div data-nv-jobs="recent">' + jobsHtml(jobs().slice(0, 5)) + '</div></section>';
  }
  function grokHtml() {
    const g = (state && state.grokUnlimited) || {};
    const grokTools = tools().filter((t) => /grok/i.test(t.name));
    return '<h1 class="nv-title">✦ Grok vô hạn <span class="nv-badge hot">HOT</span></h1>' + noKeyHtml() +
      '<div class="nv-grok-banner big"><div><b>' + esc(g.name || 'Gói Grok vô hạn') + '</b>' +
      '<div class="nv-muted">' + esc(g.note || 'Gói tạo Grok không giới hạn theo thời gian, mua trên web Nov AI.') + '</div></div>' +
      '<div class="nv-grok-price">' + esc(g.priceLabel || '') + '</div>' +
      '<a class="nv-btn purple" href="' + esc(g.url || 'https://nov.ai.vn/pricing') + '" target="_blank" rel="noopener">Mở gói trên Nov →</a></div>' +
      '<div class="nv-sec-head"><h2>Công cụ Grok trong app</h2><span class="nv-muted">' + grokTools.length + ' công cụ</span></div>' +
      (grokTools.length ? '<div class="nv-tool-grid">' + grokTools.map(toolCardHtml).join('') + '</div>'
        : '<div class="nv-empty">Chưa thấy công cụ Grok trong danh sách app trả về.</div>');
  }

  /* ---------- job / ket qua ---------- */
  function mediaHtml(j) {
    if (!j.filePath) return '';
    const url = '/ket-qua/' + String(j.filePath).split('/').map(encodeURIComponent).join('/');
    const ext = String(j.filePath).split('.').pop().toLowerCase();
    let media = '';
    if (['mp4', 'webm', 'mov', 'm4v'].includes(ext)) media = '<video controls preload="metadata" src="' + esc(url) + '"></video>';
    else if (['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) media = '<audio controls preload="metadata" src="' + esc(url) + '"></audio>';
    else if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'].includes(ext)) media = '<img alt="Kết quả ' + esc(j.toolName || '') + '" src="' + esc(url) + '">';
    else media = '<a class="nv-btn small" href="' + esc(url) + '" target="_blank" rel="noopener">Mở file kết quả →</a>';
    return '<div class="nv-job-media">' + media + '</div>' +
      '<div class="nv-muted small">📁 ket-qua/' + esc(j.filePath) + '</div>';
  }
  function jobHtml(j) {
    const active = isActive(j);
    const prog = Math.max(0, Math.min(100, Number(j.progress) || 0));
    return '<article class="nv-job" data-nv-job="' + esc(j.id) + '" data-status="' + esc(j.status) + '">' +
      '<div class="nv-job-head"><b>' + esc(j.toolName || 'Nov AI') + '</b>' +
      '<span class="nv-badge st-' + esc(j.status) + '" data-nv-job-status>' + esc(statusLabel(j.status)) + '</span>' +
      '<span class="nv-muted small">' + esc((j.server ? j.server + ' · ' : '') + (j.modelName || '')) +
      (j.costCredit !== null && j.costCredit !== undefined ? ' · ' + fmt(j.costCredit) + ' Credit' + vnd(j.costCredit) : '') +
      (j.createdAt ? ' · ' + esc(new Date(j.createdAt).toLocaleString('vi-VN')) : '') + '</span></div>' +
      (active ? '<div class="nv-bar"><i data-nv-job-bar style="width:' + Math.max(3, prog) + '%"></i></div>' +
        '<div class="nv-muted small"><span data-nv-job-prog>' + prog + '%</span> · ⏱ đã chờ ' +
        '<span data-nv-elapsed="' + esc(j.id) + '">' + fmtDur(elapsedOf(j)) + '</span></div>' : '') +
      (j.error ? '<div class="nv-warn">⚠️ ' + esc(j.error) + '</div>' : '') +
      (j.chargeText ? '<div class="nv-muted small">💳 ' + esc(j.chargeText) + '</div>' : '') +
      (isDone(j) ? mediaHtml(j) || '<div class="nv-muted small">Đã xong nhưng app chưa thấy file kết quả trong ket-qua.</div>' : '') +
      '<div class="nv-row tight">' +
      (active ? '<button type="button" class="nv-btn small" data-nv-job-action="cancel" data-id="' + esc(j.id) + '">⏹ Hủy chờ</button>' : '') +
      (!active && !isDone(j) ? '<button type="button" class="nv-btn small" data-nv-job-action="retry" data-id="' + esc(j.id) + '">🔁 Thử lại</button>' : '') +
      '</div></article>';
  }
  function jobsHtml(list) {
    if (!list.length) return '<p class="nv-muted">Chưa có lượt tạo nào. Chọn một công cụ rồi bấm Tạo ngay nhé.</p>';
    return list.map(jobHtml).join('');
  }
  function historyHtml() {
    const match = (j) => historyFilter === 'all' ? true
      : historyFilter === 'running' ? isActive(j)
      : historyFilter === 'done' ? isDone(j) : (!isActive(j) && !isDone(j));
    const list = jobs().filter(match);
    return '<h1 class="nv-title">Lịch sử</h1>' +
      '<p class="nv-muted nv-sub">Mọi lượt tạo Nov AI trong app — xong là file nằm trong thư mục ket-qua, xem/phát ngay tại đây.</p>' +
      '<div class="nv-pills">' + [['all', 'Tất cả'], ['running', 'Đang chạy'], ['done', 'Hoàn thành'], ['error', 'Thất bại']]
        .map(([id, l]) => '<button type="button" class="nv-pill' + (historyFilter === id ? ' active' : '') +
          '" data-nv-history-filter="' + id + '">' + l + '</button>').join('') + '</div>' +
      '<div data-nv-jobs="history">' + jobsHtml(list) + '</div>';
  }
  function resultHtml() {
    const t = curTool();
    const mine = jobs().filter((j) => j.toolId === selectedToolId);
    const latest = mine[0];
    if (!latest) return '<div class="nv-result-empty"><div class="nv-result-art">✦</div>' +
      '<b>Tác phẩm của bạn sẽ xuất hiện ở đây</b>' +
      '<div class="nv-perks"><span>◆ Chất lượng cao</span><span>↩ Hoàn tiền khi lỗi</span><span>▤ Lưu trong lịch sử</span></div></div>';
    return jobHtml(latest) +
      '<div class="nv-perks"><span>◆ Chất lượng cao</span><span>↩ Hoàn tiền khi lỗi</span><span>▤ Lưu trong lịch sử</span></div>';
  }

  /* ---------- form cong cu ---------- */
  const FILE_ACCEPT = { image: 'image/png,image/jpeg,image/webp,image/gif',
    video: 'video/mp4,video/quicktime,video/webm', audio: 'audio/mpeg,audio/wav,audio/x-m4a,audio/aac,audio/ogg' };
  const fieldVal = (f) => formValues[f.key] !== undefined ? formValues[f.key]
    : (f.default !== undefined ? f.default : '');
  function fileFieldHtml(f) {
    const list = filesByKey[f.key] || [];
    const max = Math.max(1, Number(f.max) || 1);
    const kindLabel = { image: 'ảnh', video: 'video', audio: 'âm thanh' }[f.type] || f.type;
    const previews = list.map((file, i) => {
      const media = f.type === 'image' ? '<img alt="' + esc(file.name) + '" src="' + file.dataUrl + '">'
        : f.type === 'video' ? '<video controls preload="metadata" src="' + file.dataUrl + '"></video>'
        : '<audio controls preload="metadata" src="' + file.dataUrl + '"></audio>';
      return '<div class="nv-file-item">' + media +
        '<div class="nv-file-name" title="' + esc(file.name) + '">' + esc(file.name) + '</div>' +
        '<button type="button" class="nv-file-del" data-nv-file-del="' + esc(f.key) + '" data-idx="' + i +
        '" title="Xóa file này">✕ Xóa</button></div>';
    }).join('');
    const addTile = list.length < max
      ? '<label class="nv-file-add" data-nv-drop="' + esc(f.key) + '"><span class="nv-file-plus">＋</span>' +
        '<b>Thêm ' + kindLabel + '</b><small>bấm chọn hoặc kéo thả · ' + list.length + '/' + max + '</small>' +
        '<input type="file" hidden data-nv-file="' + esc(f.key) + '" data-kind="' + f.type + '" accept="' +
        FILE_ACCEPT[f.type] + '"' + (max > 1 ? ' multiple' : '') + '></label>'
      : '<div class="nv-file-full">Đã đủ ' + max + ' ' + kindLabel + ' — xóa bớt để thêm file khác.</div>';
    const mm = curModel();
    const flabel = f.type === 'video' && mm && mm.maxSeconds && /tối đa\s*\d+\s*giây/.test(f.label)
      ? f.label.replace(/tối đa\s*\d+\s*giây/, 'tối đa ' + fmt(mm.maxSeconds) + ' giây') : f.label;
    return '<div class="nv-field wide"><span class="nv-field-label">' + esc(flabel) + (f.required ? ' *' : '') +
      ' <small class="nv-muted">(' + list.length + '/' + max + ')</small></span>' +
      '<div class="nv-file-grid">' + previews + addTile + '</div>' +
      (f.hint ? '<span class="nv-hint">' + esc(f.hint) + '</span>' : '') + '</div>';
  }
  function linkFieldHtml(f) {
    return '<div class="nv-field wide nv-linkbox"><span class="nv-field-label">🔗 ' + esc(f.label) + (f.required ? ' *' : '') + '</span>' +
      '<div class="nv-linkrow"><input type="text" data-nv-field="' + esc(f.key) + '" data-nv-link-input value="' +
      esc(fieldVal(f)) + '" placeholder="Dán link TikTok / Shopee…" autocomplete="off">' +
      '<button type="button" class="nv-btn primary" data-nv-link-fetch="' + esc(f.key) + '"' + (linkBusy ? ' disabled' : '') + '>' +
      (linkBusy ? '⏳ Đang lấy…' : 'Lấy') + '</button></div>' +
      '<span class="nv-hint">' + esc(f.hint || 'Tự điền tên + ảnh sản phẩm. Không mất phí.') + '</span>' +
      (linkStatus ? '<div class="nv-linkstatus">' + esc(linkStatus) + '</div>' : '') + '</div>';
  }
  function fieldHtml(f) {
    if (['image', 'video', 'audio'].includes(f.type)) return fileFieldHtml(f);
    if (f.type === 'link') return linkFieldHtml(f);
    const v = fieldVal(f);
    const wide = (f.type === 'prompt' || f.type === 'textarea') ? ' wide' : '';
    const durMax = /duration/.test(f.key)
      ? Math.min(Number(f.max) || Infinity, (curModel() && curModel().maxSeconds) || Infinity) : null;
    const lpMax = (liveParamOf(curModel(), f.key) || {}).max;
    const maxLen = lpMax || f.maxLength;
    const label = '<span class="nv-field-label">' + esc(f.label) + (f.required ? ' *' : '') +
      (maxLen ? ' <small class="nv-muted">(tối đa ' + fmt(maxLen) + ' ký tự)</small>' : '') +
      (durMax && isFinite(durMax) ? ' <small class="nv-muted">(tối đa ' + fmt(durMax) + ' giây)</small>' : '') + '</span>';
    const hint = f.hint ? '<span class="nv-hint">' + esc(f.hint) + '</span>' : '';
    let inner = '';
    if (f.type === 'prompt' || f.type === 'textarea') {
      inner = '<textarea rows="' + (f.type === 'prompt' ? 5 : 3) + '" data-nv-field="' + esc(f.key) + '"' +
        (maxLen ? ' maxlength="' + maxLen + '"' : '') +
        ' placeholder="' + esc(f.type === 'prompt' ? 'Mô tả điều bạn muốn tạo…' : f.label) + '">' + esc(v) + '</textarea>' +
        (maxLen ? '<span class="nv-charcount" data-nv-count="' + esc(f.key) + '">' +
          String(v || '').length.toLocaleString('vi-VN') + '/' + fmt(maxLen) + '</span>' : '');
    } else if (f.type === 'select' || (liveParamOf(curModel(), f.key) &&
        (liveParamOf(curModel(), f.key).options || []).length)) {
      inner = '<select data-nv-field="' + esc(f.key) + '">' + fieldOptions(f).map((o) =>
        '<option value="' + esc(o.value) + '"' + (String(o.value) === String(v) ? ' selected' : '') + '>' +
        esc(o.label || o.value) + (o.hint ? ' — ' + esc(o.hint) : '') + '</option>').join('') + '</select>';
    } else if (f.type === 'toggle') {
      const on = v === true || v === 'true' || v === 1;
      inner = '<button type="button" class="nv-toggle' + (on ? ' on' : '') + '" data-nv-toggle="' + esc(f.key) +
        '" role="switch" aria-checked="' + on + '"><i></i><span>' + (on ? 'Bật' : 'Tắt') + '</span></button>';
    } else if (f.type === 'number') {
      inner = '<input type="number" data-nv-field="' + esc(f.key) + '" value="' + esc(v) + '"' +
        (f.min !== undefined && f.min !== null ? ' min="' + f.min + '"' : '') +
        (f.max !== undefined && f.max !== null ? ' max="' + f.max + '"' : '') + ' step="any">';
    } else {
      inner = '<input type="text" data-nv-field="' + esc(f.key) + '" value="' + esc(v) + '"' +
        (f.maxLength ? ' maxlength="' + f.maxLength + '"' : '') + ' autocomplete="off">';
    }
    return '<label class="nv-field' + wide + '">' + label + inner + hint + '</label>';
  }
  function estimateHtml() {
    const t = curTool(), m = curModel();
    if (!apiOk(t, m)) return '';
    if (estimateBusy && !lastEstimate) return '<div class="nv-estimate">🧮 Đang báo giá từ Nov…</div>';
    if (!lastEstimate) return '<div class="nv-estimate">💳 Giá model: <b>' + esc(priceLabel(m)) + '</b>' + vnd(m && m.price) +
      ' · Số dư: <b>' + fmt(state && state.balanceCredit) + ' Credit</b>' + vnd(state && state.balanceCredit) +
      '<div class="nv-muted small">Bấm “Báo giá trước” hoặc Tạo ngay để lấy chi phí lượt này.</div></div>';
    const e = lastEstimate;
    const cost = e.costCredit !== null && e.costCredit !== undefined ? e.costCredit : e.localPrice;
    return '<div class="nv-estimate">💳 Chi phí lượt này: <b>' +
      (cost !== null && cost !== undefined ? fmt(cost) + ' Credit' + vnd(cost) : 'chưa báo được') + '</b>' +
      ' · Số dư: <b>' + fmt(e.balanceCredit !== undefined ? e.balanceCredit : state && state.balanceCredit) + ' Credit</b>' +
      vnd(e.balanceCredit !== undefined ? e.balanceCredit : state && state.balanceCredit) +
      '<div class="nv-muted small">' + esc(sourceLabel(e.source)) +
      (estimateBusy ? ' · đang xác nhận giá thật với Nov…' : '') + '</div>' +
      (e.estimateError ? '<div class="nv-warn small">⚠️ ' + esc(e.estimateError) + '</div>' : '') + '</div>';
  }
  function createBlockReason() {
    const t = curTool(), m = curModel();
    if (!t) return 'Chưa chọn công cụ.';
    if (!m) return 'Công cụ này chưa có model trong app — mở trên web Nov.';
    if (m.maintenance) return 'Model ' + modelTitle(m, t) + ' đang BẢO TRÌ phía Nov — chọn model khác bằng nút Đổi.';
    if (!apiOk(t, m)) return 'API Nov chưa trả model này — tạo trên web Nov.';
    if (state && !state.hasKey) return 'Chưa có key Nov — vào ⚙️ Cài đặt AI dán key trước.';
    return '';
  }
  function toolHtml() {
    const t = curTool();
    if (!t) return '<div class="nv-empty">Không thấy công cụ này nữa. <button type="button" class="nv-btn small" data-nv-page="home">Về Bảng điều khiển</button></div>';
    const m = curModel();
    normalizeFormValues();
    const fields = visibleFields(t);
    const isSales = /bán hàng|ban-hang|sales|review sản phẩm/i.test(groupNameOf(t) + ' ' + t.name + ' ' + (t.kind || ''));
    const syntheticLink = isSales && !fields.some((f) => f.type === 'link')
      ? linkFieldHtml({ key: '__link', label: 'Dán link TikTok / Shopee', hint: 'Tự điền tên + ảnh sản phẩm. Không mất phí.' }) : '';
    const reason = createBlockReason();
    const webOnly = m && !apiOk(t, m);
    const estCost = lastEstimate && (lastEstimate.costCredit ?? lastEstimate.localPrice);
    return '<div class="nv-breadcrumb"><button type="button" data-nv-page="home">Bảng điều khiển</button> › ' +
      '<button type="button" data-nv-group="' + esc((groups().find((g) => toolsOfGroup(g).some((y) => y.id === t.id)) || {}).id || '') + '">' +
      esc(groupNameOf(t)) + '</button> › <span>' + esc(t.name) + '</span></div>' +
      '<h1 class="nv-title">' + esc(modelTitle(m, t)) + '</h1>' +
      '<p class="nv-muted nv-sub">' + esc(modelDesc(m, t)) + '</p>' +
      '<div class="nv-chips"><span class="nv-chip price">💳 ' + esc(priceLabel(m)) + vnd(m && m.price) + '</span>' +
      (maxLabel(m, t) ? '<span class="nv-chip">' + esc(maxLabel(m, t)) + '</span>' : '') +
      (estCost !== null && estCost !== undefined ? '<span class="nv-chip">Dự kiến: ' + fmt(estCost) + ' Credit' + vnd(estCost) + '</span>' : '') +
      '<span class="nv-chip">' + fmt(t.modelCount || modelsOf(t).length) + ' model</span>' +
      (m && m.maintenance ? '<span class="nv-badge maint">BẢO TRÌ</span>' : '') +
      (m && m.isNew ? '<span class="nv-badge new">NEW</span>' : '') +
      (m && m.hot ? '<span class="nv-badge hot">HOT</span>' : '') +
      '<button type="button" class="nv-chip btn" data-nv-page="history">▤ Lịch sử</button></div>' +
      noKeyHtml() +
      '<div class="nv-form-grid"><section class="nv-card nv-setup"><h2>Thiết lập</h2>' +
      '<div class="nv-model-row"><div class="nv-model-info"><span class="nv-field-label">Model AI · ' +
      fmt(t.modelCount || modelsOf(t).length) + ' model</span><b>' + esc(modelTitle(m, t)) + '</b>' +
      '<span class="nv-muted small">' + esc(priceLabel(m)) + vnd(m && m.price) +
      (maxLabel(m, t) ? ' · ' + esc(maxLabel(m, t)) : '') +
      (m && m.maintenance ? ' · <span class="nv-maint-text">BẢO TRÌ</span>' : '') +
      (webOnly ? ' · chỉ tạo trên web Nov' : '') + '</span></div>' +
      '<button type="button" class="nv-btn purple" id="nv-change-model">Đổi ▾</button></div>' +
      syntheticLink +
      '<div class="nv-fields">' + fields.map(fieldHtml).join('') + '</div>' +
      (webOnly ? '<div class="nv-alert web">🌐 <b>API Nov chưa trả model này — tạo trên web Nov.</b> ' +
        'App không giả vờ tạo được; bấm nút dưới mở đúng trang công cụ trên nov.ai.vn.' +
        (t.webUrl ? '<div class="nv-row tight"><a class="nv-btn purple" href="' + esc(t.webUrl) +
          '" target="_blank" rel="noopener">Mở trên web Nov →</a></div>' : '') + '</div>' : '') +
      '<div id="nv-estimate-box">' + estimateHtml() + '</div>' +
      '<div class="nv-row">' +
      (webOnly ? '' : '<button type="button" class="nv-btn" id="nv-estimate">🧮 Báo giá trước (không trừ)</button>') +
      '<button type="button" class="nv-btn create" id="nv-create"' + (reason || createBusy ? ' disabled' : '') + '>' +
      (createBusy ? '⏳ Đang gửi…' : m && m.maintenance ? '🛠️ Đang bảo trì' : '✦ Tạo ngay') + '</button></div>' +
      (reason ? '<div class="nv-warn" id="nv-create-reason">' + esc(reason) + '</div>' : '<div id="nv-create-reason"></div>') +
      '<p class="nv-muted small">Tạo ngay sẽ báo giá trước, hiện hộp xác nhận Credit rồi mới gửi. Lỗi/hủy phía Nov thì Credit được hoàn (app báo rõ ở lịch sử).</p>' +
      '</section>' +
      '<section class="nv-card nv-result"><h2>Kết quả</h2><div id="nv-result">' + resultHtml() + '</div></section></div>' +
      '<section class="nv-card"><div class="nv-sec-head"><h2>Lịch sử công cụ này</h2>' +
      '<button type="button" class="nv-btn small" data-nv-page="history">Xem tất cả →</button></div>' +
      '<div data-nv-jobs="tool">' + jobsHtml(jobs().filter((j) => j.toolId === selectedToolId)) + '</div></section>';
  }

  /* ---------- render / cap nhat tai cho ---------- */
  function render() {
    if (!root) return;
    const mainEl = root.querySelector('.nv-main');
    const scrollTop = mainEl ? mainEl.scrollTop : 0;
    const active = document.activeElement;
    const activeId = active && root.contains(active) ? active.id : '';
    const selStart = active && active.selectionStart;
    let main;
    if (!state) main = '<div class="nv-empty">⏳ Đang tải danh sách công cụ Nov AI…</div>';
    else if (state.error && !tools().length)
      main = '<div class="nv-empty">⚠️ Chưa tải được Nov AI: ' + esc(state.error) +
        '<div class="nv-row"><button type="button" class="nv-btn primary" data-nv-reload>↻ Tải lại</button></div></div>';
    else main = page === 'tool' ? toolHtml() : page === 'history' ? historyHtml()
      : page === 'grok' ? grokHtml() : homeHtml();
    root.innerHTML = '<div class="nv-app">' + sidebarHtml() +
      '<main class="nv-main">' + topbarHtml() + main + '</main></div>';
    bind();
    const newMain = root.querySelector('.nv-main');
    if (newMain) newMain.scrollTop = scrollTop;
    if (activeId) {
      const el = root.querySelector('#' + CSS.escape(activeId));
      if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(selStart, selStart); } catch (_) {} }
    }
  }
  function paintBalance() {
    if (!root) return;
    root.querySelectorAll('[data-nv-balance]').forEach((el) => { el.textContent = balanceHtml(); });
  }
  /* Chi cap nhat vung job/so du: job doi trang thai/file thi dung lai dung
     vung do, con lai cap nhat thanh %/thoi gian tai cho — form, file
     preview va chu dang go khong bi dung toi. */
  function paintJobs() {
    if (!root) return;
    paintBalance();
    const scopes = { recent: jobs().slice(0, 5),
      history: jobs().filter((j) => historyFilter === 'all' ? true
        : historyFilter === 'running' ? isActive(j) : historyFilter === 'done' ? isDone(j)
        : (!isActive(j) && !isDone(j))),
      tool: jobs().filter((j) => j.toolId === selectedToolId) };
    root.querySelectorAll('[data-nv-jobs]').forEach((box) => {
      const list = scopes[box.dataset.nvJobs] || [];
      const sig = list.map((j) => j.id + ':' + j.status + ':' + (j.filePath || '') + ':' + (j.error || '')).join('|');
      if (box.dataset.sig !== sig) { box.dataset.sig = sig; box.innerHTML = jobsHtml(list); bindJobButtons(box); }
      else updateJobBars(box, list);
    });
    const res = root.querySelector('#nv-result');
    if (res) {
      const latest = jobs().find((j) => j.toolId === selectedToolId);
      const sig = latest ? latest.id + ':' + latest.status + ':' + (latest.filePath || '') + ':' + (latest.error || '') : 'none';
      if (res.dataset.sig !== sig) { res.dataset.sig = sig; res.innerHTML = resultHtml(); bindJobButtons(res); }
      else if (latest) updateJobBars(res, [latest]);
    }
    const runBadge = root.querySelector('[data-nv-running]');
    const running = jobs().filter(isActive).length;
    if (runBadge) runBadge.textContent = running + ' đang chạy';
  }
  function updateJobBars(box, list) {
    for (const j of list) {
      const el = box.querySelector('[data-nv-job="' + CSS.escape(j.id) + '"]');
      if (!el) continue;
      const prog = Math.max(0, Math.min(100, Number(j.progress) || 0));
      const bar = el.querySelector('[data-nv-job-bar]');
      if (bar) bar.style.width = Math.max(3, prog) + '%';
      const p = el.querySelector('[data-nv-job-prog]');
      if (p) p.textContent = prog + '%';
      const st = el.querySelector('[data-nv-job-status]');
      if (st) st.textContent = statusLabel(j.status);
    }
  }
  function tickElapsed() {
    if (!root || document.hidden) return;
    root.querySelectorAll('[data-nv-elapsed]').forEach((el) => {
      const j = jobs().find((x) => x.id === el.dataset.nvElapsed);
      if (j) el.textContent = fmtDur(elapsedOf(j));
    });
  }

  /* ---------- thu thap params / files ---------- */
  function collectParams() {
    const t = curTool(); const params = {};
    for (const f of visibleFields(t)) {
      if (['image', 'video', 'audio'].includes(f.type)) continue;
      let v = fieldVal(f);
      if (f.type === 'toggle') v = v === true || v === 'true' || v === 1;
      else if (f.type === 'number') v = v === '' || v === null || v === undefined ? undefined : Number(v);
      if (v !== undefined && v !== '') params[f.key] = v;
    }
    return params;
  }
  function collectFiles() {
    const t = curTool(); const out = [];
    for (const f of (t && t.fields) || []) {
      if (!['image', 'video', 'audio'].includes(f.type)) continue;
      for (const file of filesByKey[f.key] || [])
        out.push({ key: f.key, kind: f.type, name: file.name, mime: file.mime, dataUrl: file.dataUrl,
          fileId: file.fileId, durationSec: file.durationSec, uploaded: !!file.uploaded });
    }
    return out;
  }
  function missingRequired() {
    const t = curTool(); const missing = [];
    for (const f of visibleFields(t)) {
      if (!f.required) continue;
      if (['image', 'video', 'audio'].includes(f.type)) {
        if (!(filesByKey[f.key] || []).length) missing.push(f.label);
      } else if (f.type !== 'toggle' && String(fieldVal(f) ?? '').trim() === '') missing.push(f.label);
    }
    return missing;
  }

  /* ---------- estimate / create ---------- */
  function paintEstimate() {
    const box = root && root.querySelector('#nv-estimate-box');
    if (box) box.innerHTML = estimateHtml();
  }
  async function runEstimate(silent, forceData) {
    const t = curTool(), m = curModel();
    if (!t || !m || !apiOk(t, m) || m.maintenance) return null;
    const seq = ++estimateSeq;
    estimateBusy = true; paintEstimate();
    try {
      const d = await api('/api/nov-app/estimate', { method: 'POST',
        body: JSON.stringify({ toolId: t.id, modelIndex, params: collectParams(),
          files: collectFiles().map((f) => ({ key: f.key, kind: f.kind, name: f.name, mime: f.mime,
            fileId: f.fileId, durationSec: f.durationSec,
            dataUrl: (forceData || !f.uploaded) ? f.dataUrl : undefined })) }) });
      if (seq !== estimateSeq) return null;
      if (d.needFileData && !forceData) return runEstimate(silent, true);
      for (const id of d.uploadedFileIds || [])
        for (const list of Object.values(filesByKey))
          for (const file of list) if (file.fileId === id) file.uploaded = true;
      lastEstimate = d;
      if (d.balanceCredit !== undefined && state) state.balanceCredit = d.balanceCredit;
      return d;
    } catch (e) {
      if (seq !== estimateSeq) return null;
      lastEstimate = { costCredit: null, localPrice: m.price, source: 'local',
        estimateError: e.message, balanceCredit: state && state.balanceCredit };
      if (!silent) toast('⚠️ ' + e.message);
      return lastEstimate;
    } finally {
      if (seq === estimateSeq) { estimateBusy = false; paintEstimate(); paintBalance(); }
    }
  }
  function scheduleEstimate() {
    const local = liveCostFrontend();
    if (local !== null) lastEstimate = { costCredit: local, localPrice: local, source: 'bang-gia-nov',
      balanceCredit: state && state.balanceCredit };
    else lastEstimate = null;
    paintEstimate();
    clearTimeout(estimateTimer);
    estimateTimer = setTimeout(() => runEstimate(true), 300);
  }
  function confirmHtml(est, modelName) {
    const cost = est.costCredit !== null && est.costCredit !== undefined ? est.costCredit : est.localPrice;
    const bal = est.balanceCredit !== undefined ? est.balanceCredit : state && state.balanceCredit;
    return '<p>Tạo bằng <b>' + esc(modelName || modelTitle(curModel(), curTool())) + '</b> tốn <b>' +
      (cost !== null && cost !== undefined ? fmt(cost) + ' Credit' + vnd(cost) : 'chưa báo được giá') + '</b> Nov AI.</p>' +
      '<p>Số dư hiện tại: <b>' + fmt(bal) + ' Credit</b>' + vnd(bal) +
      (bal !== null && bal !== undefined && cost !== null && cost !== undefined && bal < cost
        ? ' — ⚠️ <b>không đủ Credit</b>, nạp thêm trên nov.ai.vn nhé.' : '') + '</p>' +
      '<p class="nv-muted">' + esc(sourceLabel(est.source)) +
      (est.estimateError ? ' · ⚠️ ' + esc(est.estimateError) : '') +
      '. Lỗi/hủy phía Nov AI thì Credit được hoàn (app báo rõ đã hoàn hay chưa).</p>';
  }
  async function doCreate() {
    const t = curTool(), m = curModel();
    const reason = createBlockReason();
    if (reason) { toast('⚠️ ' + reason); return; }
    const missing = missingRequired();
    if (missing.length) { toast('⚠️ Còn thiếu: ' + missing.join(', ') + ' — điền đủ rồi tạo nhé.'); return; }
    createBusy = true; render();
    try {
      const est = await runEstimate(false);
      if (!est) return;
      const cost = est.costCredit !== null && est.costCredit !== undefined ? est.costCredit : est.localPrice;
      const ok = await askConfirm(confirmHtml(est, modelTitle(m, t)));
      if (!ok) { toast('Đã để sau — chưa trừ Credit nào.'); return; }
      const payload = { toolId: t.id, modelIndex, params: collectParams(), files: collectFiles(),
        confirmCost: true, expectedCost: cost };
      let out;
      try { out = await api('/api/nov-app/create', { method: 'POST', body: JSON.stringify(payload) }); }
      catch (e) {
        if (!e.data || !e.data.needConfirmCost || !e.data.estimate) throw e;
        const est2 = e.data.estimate;
        lastEstimate = { ...est2, localPrice: m.price };
        const ok2 = await askConfirm('<p>💳 Giá vừa thay đổi.</p>' + confirmHtml(lastEstimate, est2.modelName));
        if (!ok2) { toast('Đã để sau — chưa trừ Credit nào.'); return; }
        out = await api('/api/nov-app/create', { method: 'POST',
          body: JSON.stringify({ ...payload, expectedCost: est2.costCredit }) });
      }
      toast('✦ Đã gửi job ' + ((out.job && out.job.modelName) || modelTitle(m, t)) +
        ' — đang tạo, xem % và kết quả ở khung phải.');
      await loadState(true);
    } catch (e) { toast('⚠️ ' + e.message); }
    finally { createBusy = false; if (page === 'tool') render(); }
  }

  /* ---------- hop chon model con ---------- */
  function openModelDialog() {
    const t = curTool(); if (!t) return;
    const g = state && state.grokUnlimited;
    const showGrok = g && /grok/i.test(t.name);
    modelDialog.innerHTML = '<div class="nv-dialog-box" role="dialog" aria-modal="true">' +
      '<div class="nv-row between"><div><h3>Chọn model AI</h3>' +
      '<p class="nv-muted small">' + esc(t.name) + ' · ' + fmt(modelsOf(t).length) +
      ' model — giá Credit theo từng model, model bảo trì không tạo được.</p></div>' +
      '<button type="button" class="nv-btn small" id="nv-dialog-close">✕</button></div>' +
      (showGrok ? grokBannerHtml() : '') +
      '<div class="nv-model-list">' + modelsOf(t).map((m, i) =>
        '<button type="button" class="nv-model-row' + (i === modelIndex ? ' active' : '') +
        (m.maintenance ? ' maint' : '') + '" data-nv-model-idx="' + i + '">' +
        '<span class="nv-server">' + esc(m.server || 'SV') + '</span>' +
        '<span class="nv-model-row-main"><b>' + esc(m.name || t.name) + '</b>' +
        '<small>' + esc(modelDesc(m, t)) + '</small>' +
        (maxLabel(m, t) ? '<small><b>' + esc(maxLabel(m, t)) + '</b></small>' : '') +
        '<small>' + (m.maintenance ? 'Đang bảo trì phía Nov — chọn thì nút Tạo khóa'
          : apiOk(t, m) ? 'Tạo được trong app qua API Nov' : 'API Nov chưa trả model này — tạo trên web Nov') + '</small></span>' +
        (m.isNew ? '<span class="nv-badge new">NEW</span>' : '') +
        (m.hot ? '<span class="nv-badge hot">HOT</span>' : '') +
        (m.maintenance ? '<span class="nv-badge maint">BẢO TRÌ</span>' : '') +
        (!apiOk(t, m) && !m.maintenance ? '<span class="nv-badge web">WEB</span>' : '') +
        '<span class="nv-price">' + esc(priceLabel(m)) + vnd(m.price) + '</span>' +
        (i === modelIndex ? '<span class="nv-tick">✓</span>' : '') + '</button>').join('') + '</div></div>';
    modelDialog.classList.add('open');
    modelDialog.querySelector('#nv-dialog-close').onclick = closeModelDialog;
    modelDialog.querySelectorAll('[data-nv-model-idx]').forEach((b) => b.onclick = () => {
      modelIndex = Number(b.dataset.nvModelIdx);
      closeModelDialog(); lastEstimate = null; render(); runEstimate(true);
    });
  }

  /* ---------- link ban hang: Lay tu dien ten + anh ---------- */
  async function fetchLink(key) {
    const input = root.querySelector('[data-nv-link-input]');
    const link = String((input && input.value) || formValues[key] || '').trim();
    formValues[key] = link;
    if (!link) { linkStatus = '⚠️ Dán link TikTok/Shopee vào ô trên rồi bấm Lấy nhé.'; render(); return; }
    linkBusy = true; linkStatus = '⏳ Đang lấy tên + ảnh sản phẩm từ link…'; render();
    try {
      const d = await api('/api/nov-app/fetch-link', { method: 'POST', body: JSON.stringify({ link }) });
      const t = curTool(); const fields = (t && t.fields) || []; const filled = [];
      const nameField = fields.find((f) => ['text', 'textarea'].includes(f.type) &&
        /name|tên|ten|product|sản phẩm/i.test(f.key + ' ' + f.label)) ||
        fields.find((f) => f.type === 'text');
      if (d.productName && nameField) { formValues[nameField.key] = d.productName; filled.push('tên sản phẩm'); }
      const descField = fields.find((f) => ['textarea', 'prompt'].includes(f.type) &&
        /desc|mô tả|mo ta/i.test(f.key + ' ' + f.label));
      if (d.description && descField && !formValues[descField.key]) {
        formValues[descField.key] = d.description; filled.push('mô tả');
      }
      const imgField = fields.find((f) => f.type === 'image');
      const imgs = d.images || [];
      if (imgField && imgs.length) {
        const max = Math.max(1, Number(imgField.max) || 1);
        filesByKey[imgField.key] = imgs.slice(0, max).map((im, i) => ({
          key: imgField.key, kind: 'image', name: im.name || ('anh-san-pham-' + (i + 1) + '.jpg'),
          mime: im.mime || 'image/jpeg', dataUrl: im.dataUrl }));
        filled.push(imgs.slice(0, max).length + ' ảnh sản phẩm (xem trước ngay trong ô)');
      }
      linkStatus = filled.length
        ? '✅ Đã tự điền ' + filled.join(' + ') + ' từ link. Sửa tay được trước khi tạo. Không mất phí.'
        : '⚠️ Link mở được nhưng chưa lấy được tên/ảnh — điền tay giúp nhé.';
      toast(linkStatus);
      scheduleEstimate();
    } catch (e) {
      linkStatus = '⚠️ ' + e.message; toast('⚠️ ' + e.message);
    } finally { linkBusy = false; render(); }
  }

  /* ---------- mo cong cu / trang ---------- */
  function openTool(id) {
    const t = toolById(id); if (!t) return;
    selectedToolId = id; page = 'tool';
    modelIndex = Math.min(Math.max(0, t.defaultModelIndex || 0), Math.max(0, modelsOf(t).length - 1));
    formValues = {}; filesByKey = {}; linkStatus = ''; lastEstimate = null;
    render();
    const main = root.querySelector('.nv-main'); if (main) main.scrollTop = 0;
    runEstimate(true);
  }
  function gotoPage(p) {
    page = p;
    if (p === 'home') groupFilter = '';
    render();
    const main = root.querySelector('.nv-main'); if (main) main.scrollTop = 0;
  }

  /* ---------- bind ---------- */
  function bindJobButtons(scope) {
    scope.querySelectorAll('[data-nv-job-action]').forEach((b) => b.onclick = async () => {
      const id = b.dataset.id, action = b.dataset.nvJobAction;
      b.disabled = true;
      try {
        await api('/api/nov-app/jobs/' + encodeURIComponent(id) + '/' + action,
          { method: 'POST', body: '{}' });
        toast(action === 'cancel' ? '⏹ Đã hủy chờ job.' : '🔁 Đang hỏi tiếp đúng job cũ — không tạo/trừ trùng.');
        await loadState(true);
      } catch (e) {
        if (action === 'retry' && e.data && e.data.needConfirmCost && e.data.estimate) {
          const est = e.data.estimate;
          const ok = await askConfirm('<p>Job cũ đã lỗi/hủy phía Nov AI. Tạo lại lượt mới tốn thêm Credit.</p>' +
            confirmHtml({ ...est, localPrice: est.costCredit }, est.modelName));
          if (ok) {
            try {
              await api('/api/nov-app/jobs/' + encodeURIComponent(id) + '/retry',
                { method: 'POST', body: JSON.stringify({ confirmCost: true, expectedCost: est.costCredit }) });
              toast('✦ Đã tạo lại lượt mới.');
            } catch (e2) { toast('⚠️ ' + e2.message); }
          } else toast('Đã để sau — chưa trừ Credit nào.');
          await loadState(true);
        } else toast('⚠️ ' + e.message);
      } finally { b.disabled = false; }
    });
  }
  function bindSearch(inp) {
    if (!inp) return;
    inp.addEventListener('input', () => {
      query = inp.value;
      const other = root.querySelector(inp.id === 'nv-search-top' ? '#nv-search-side' : '#nv-search-top');
      if (other) other.value = query;
      if (page !== 'home') { page = 'home'; groupFilter = ''; render();
        const el = root.querySelector('#' + inp.id);
        if (el) { el.focus(); try { el.setSelectionRange(query.length, query.length); } catch (_) {} }
        return; }
      const grid = root.querySelector('#nv-home-grid');
      if (grid) { grid.innerHTML = homeGridHtml(); bindToolCards(grid); }
    });
  }
  function bindToolCards(scope) {
    scope.querySelectorAll('[data-nv-tool]').forEach((b) => b.onclick = () => openTool(b.dataset.nvTool));
  }
  function bind() {
    if (!root) return;
    root.querySelectorAll('[data-nv-page]').forEach((b) => b.onclick = () => gotoPage(b.dataset.nvPage));
    root.querySelectorAll('[data-nv-group]').forEach((b) => b.onclick = () => {
      groupFilter = b.dataset.nvGroup || ''; page = 'home'; render();
      const main = root.querySelector('.nv-main'); if (main) main.scrollTop = 0;
    });
    bindToolCards(root);
    bindSearch(root.querySelector('#nv-search-top'));
    bindSearch(root.querySelector('#nv-search-side'));
    root.querySelectorAll('[data-nv-history-filter]').forEach((b) => b.onclick = () => {
      historyFilter = b.dataset.nvHistoryFilter; render();
    });
    const reload = root.querySelector('[data-nv-reload]');
    if (reload) reload.onclick = () => loadState(false);
    root.querySelectorAll('[data-nv-balance-refresh]').forEach((b) => b.onclick = async () => {
      b.disabled = true;
      try {
        const d = await api('/api/nov-app/balance', { method: 'POST', body: '{}' });
        mergeState(d); paintJobs();
        toast('💰 Số dư Nov: ' + fmt(state && state.balanceCredit) + ' Credit');
      } catch (e) { toast('⚠️ ' + e.message); }
      b.disabled = false;
    });
    bindJobButtons(root);

    /* form */
    root.querySelectorAll('[data-nv-field]').forEach((el) => {
      el.addEventListener('input', () => {
        formValues[el.dataset.nvField] = el.value;
        const counter = root.querySelector('[data-nv-count="' + CSS.escape(el.dataset.nvField) + '"]');
        if (counter) counter.textContent = el.value.length.toLocaleString('vi-VN') +
          '/' + Number(el.getAttribute('maxlength') || 0).toLocaleString('vi-VN');
        scheduleEstimate();
      });
      el.addEventListener('change', () => { formValues[el.dataset.nvField] = el.value; scheduleEstimate(); });
      if (el.hasAttribute('data-nv-link-input')) el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); fetchLink(el.dataset.nvField); }
      });
    });
    root.querySelectorAll('[data-nv-toggle]').forEach((b) => b.onclick = () => {
      const key = b.dataset.nvToggle;
      const cur = formValues[key] !== undefined ? formValues[key]
        : ((curTool().fields || []).find((f) => f.key === key) || {}).default;
      formValues[key] = !(cur === true || cur === 'true' || cur === 1);
      render(); scheduleEstimate();
    });
    root.querySelectorAll('[data-nv-link-fetch]').forEach((b) => b.onclick = () => fetchLink(b.dataset.nvLinkFetch));
    root.querySelectorAll('[data-nv-file]').forEach((inp) => inp.onchange = () => {
      addFiles(inp.dataset.nvFile, inp.dataset.kind, [...inp.files]);
    });
    root.querySelectorAll('[data-nv-drop]').forEach((zone) => {
      zone.ondragover = (e) => { e.preventDefault(); zone.classList.add('over'); };
      zone.ondragleave = () => zone.classList.remove('over');
      zone.ondrop = (e) => {
        e.preventDefault(); zone.classList.remove('over');
        const key = zone.dataset.nvDrop;
        const f = ((curTool() || {}).fields || []).find((x) => x.key === key);
        if (f) addFiles(key, f.type, [...e.dataTransfer.files]);
      };
    });
    root.querySelectorAll('[data-nv-file-del]').forEach((b) => b.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      const list = filesByKey[b.dataset.nvFileDel] || [];
      list.splice(Number(b.dataset.idx), 1);
      filesByKey[b.dataset.nvFileDel] = list;
      render(); scheduleEstimate();
    });
    const change = root.querySelector('#nv-change-model');
    if (change) change.onclick = openModelDialog;
    const estBtn = root.querySelector('#nv-estimate');
    if (estBtn) estBtn.onclick = async () => {
      estBtn.disabled = true;
      const d = await runEstimate(false);
      if (d && (d.costCredit !== null && d.costCredit !== undefined))
        toast('💳 Chi phí lượt này: ' + fmt(d.costCredit) + ' Credit · ' + sourceLabel(d.source));
      const b2 = root.querySelector('#nv-estimate'); if (b2) b2.disabled = false;
    };
    const createBtn = root.querySelector('#nv-create');
    if (createBtn) createBtn.onclick = doCreate;
    /* danh dau sig cho vung job vua dung de poll khong dung lai oan */
    root.querySelectorAll('[data-nv-jobs]').forEach((box) => {
      const scopes = { recent: jobs().slice(0, 5), tool: jobs().filter((j) => j.toolId === selectedToolId),
        history: jobs().filter((j) => historyFilter === 'all' ? true
          : historyFilter === 'running' ? isActive(j) : historyFilter === 'done' ? isDone(j)
          : (!isActive(j) && !isDone(j))) };
      const list = scopes[box.dataset.nvJobs] || [];
      box.dataset.sig = list.map((j) => j.id + ':' + j.status + ':' + (j.filePath || '') + ':' + (j.error || '')).join('|');
    });
    const res = root.querySelector('#nv-result');
    if (res) {
      const latest = jobs().find((j) => j.toolId === selectedToolId);
      res.dataset.sig = latest ? latest.id + ':' + latest.status + ':' + (latest.filePath || '') + ':' + (latest.error || '') : 'none';
    }
  }
  async function addFiles(key, kind, fileList) {
    const f = ((curTool() || {}).fields || []).find((x) => x.key === key);
    const max = Math.max(1, Number(f && f.max) || 1);
    const list = filesByKey[key] || [];
    let added = 0;
    for (const file of fileList) {
      if (list.length >= max) { toast('⚠️ Ô này tối đa ' + max + ' file — xóa bớt rồi thêm tiếp nhé.'); break; }
      if (file.type && !file.type.startsWith(kind + '/')) {
        toast('⚠️ “' + file.name + '” không phải ' + ({ image: 'ảnh', video: 'video', audio: 'âm thanh' }[kind] || kind) + ', đã bỏ qua.');
        continue;
      }
      const dataUrl = await new Promise((r) => {
        const fr = new FileReader(); fr.onload = () => r(fr.result); fr.onerror = () => r(null);
        fr.readAsDataURL(file);
      });
      if (!dataUrl) { toast('⚠️ Không đọc được file “' + file.name + '”.'); continue; }
      const durationSec = (kind === 'video' || kind === 'audio')
        ? await new Promise((r) => {
            const el = document.createElement(kind);
            el.preload = 'metadata';
            el.onloadedmetadata = () => r(Number.isFinite(el.duration) ? el.duration : null);
            el.onerror = () => r(null);
            el.src = dataUrl;
            setTimeout(() => r(null), 3000);
          }) : null;
      list.push({ key, kind, name: file.name, mime: file.type || '', dataUrl, durationSec,
        fileId: key + '-' + file.name + '-' + file.size + '-' + (file.lastModified || 0) + '-' +
          Math.random().toString(36).slice(2, 8) });
      added++;
    }
    filesByKey[key] = list;
    if (added) { render(); scheduleEstimate(); }
  }

  /* ---------- tai state / poll ---------- */
  function mergeState(d) {
    if (!d || typeof d !== 'object') return;
    if (Array.isArray(d.tools) || Array.isArray(d.groups)) state = d;
    else if (state) {
      for (const k of ['balanceCredit', 'balanceAt', 'balanceError', 'hasKey', 'jobs', 'grokUnlimited', 'catalogNote', 'version'])
        if (d[k] !== undefined) state[k] = d[k];
    } else state = d;
    stateAt = Date.now();
  }
  async function loadState(silent) {
    try {
      const d = await api('/api/nov-app/state');
      mergeState(d);
      if (silent && root && root.querySelector('.nv-app')) paintJobs();
      else render();
    } catch (e) {
      if (!state) { state = { tools: [], groups: [], jobs: [], hasKey: false, error: e.message }; render(); }
      else if (!silent) toast('⚠️ ' + e.message);
    }
  }
  function visible() { return root && root.offsetParent !== null && !document.hidden; }
  function startTimers() {
    clearInterval(pollTimer); clearInterval(tickTimer);
    pollTimer = setInterval(() => {
      if (visible() && jobs().some(isActive)) loadState(true);
    }, 3000);
    tickTimer = setInterval(tickElapsed, 1000);
  }

  window.__openNovApp = function (body) {
    root = body; body.classList.add('dbody-nov');
    render();
    loadState(false).then(() => {
      /* mo app thi lam moi so du Nov luon (khong tru tien) */
      api('/api/nov-app/balance', { method: 'POST', body: '{}' })
        .then((d) => { mergeState(d); paintJobs(); }).catch(() => {});
    });
    startTimers();
  };
  window.__refreshNovApp = function () {
    if (!root) return;
    loadState(true); startTimers();
  };
})();
