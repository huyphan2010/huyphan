'use strict';
/* v2.0.21 App Klinkai Shop rieng trong May tinh Giam doc — giao dien
   sao chep klinkai.shop (Huy chot 23/12/2026): nen kem/vang, sidebar
   hep Trang chu/Kham pha/Tao/Ket qua/Toi, thanh thong bao + so du,
   hero, o prompt, Trending the video doc, Danh muc pill, Chon model
   luoi the trang bo goc badge/gia/Tao, trang tao Them anh + Them video
   mau, cot phai Model/Doi, So du, nut Tao video. Model/gia/bao tri tu
   cap nhat 30 giay, job/so du 3 giay. Chon model nao hien dung phan
   model do can. Video mau xem duoc + dung mau. */
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>\"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let state = null, page = 'home', selectedId = '', mode = '', template = null;
  let files = []; // {slot, kind, name, mime, dataUrl, size, source, sourceUrl}
  let form = { prompt: '', name: '', tiktokUrl: '', options: {}, count: 1 };
  // Huy 25/12/2026: them anh/video phai hien preview that ngay trong o;
  // dan link TikTok tai ve o video mau, loi noi ro ly do + buoc tiep theo.
  let tiktokState = { status: 'idle', message: '', hint: '', url: '', startedAt: 0 };
  let tiktokTimer = null;
  let templates = [], tplLoading = false, tplError = '', category = 'Tất cả';
  let timer3 = null, timer30 = null, root = null, confirmResolve = null;
  let createTab = 'video', exploreTab = 'share', resultFilter = 'all', resultSearch = '';
  let tplSort = 'trending', watching = false, heroSlide = 0;
  let lastHtml = '', lastTplSig = ''; // v2.0.21 chong giat nhay cuon

  const confirmBox = document.createElement('div');
  confirmBox.id = 'kl-confirm';
  confirmBox.innerHTML = '<div class="kl-confirm-box" role="dialog" aria-modal="true">' +
    '<h3>⚡ Xác nhận năng lượng Klinkai</h3><div id="kl-confirm-text"></div>' +
    '<div class="kl-row"><button class="kl-btn primary" id="kl-confirm-yes" type="button">Đồng ý tạo</button>' +
    '<button class="kl-btn" id="kl-confirm-no" type="button">Để sau</button></div></div>';
  document.body.appendChild(confirmBox);
  confirmBox.querySelector('#kl-confirm-yes').onclick = () => { confirmBox.classList.remove('open'); if (confirmResolve) confirmResolve(true); };
  confirmBox.querySelector('#kl-confirm-no').onclick = () => { confirmBox.classList.remove('open'); if (confirmResolve) confirmResolve(false); };
  function askConfirm(html) {
    confirmBox.querySelector('#kl-confirm-text').innerHTML = html;
    confirmBox.classList.add('open');
    return new Promise((r) => { confirmResolve = r; });
  }
  async function api(path, opts) {
    const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || ('Lỗi ' + r.status)); e.data = d; throw e; }
    return d;
  }
  const fmt = (n) => n === null || n === undefined ? 'chưa rõ' : Number(n).toLocaleString('vi-VN');
  const vnd = (e) => window.VND ? VND.kl(e) : ''; // v2.0.24 tien Viet nho gon canh ⚡
  const profile = () => (state && state.profiles || []).find((p) => p.id === selectedId) || null;
  function maxCountOf(p) { return p && (p.id === 'omni-text' || p.kind === 'text') ? 5 : 10; }
  function price(p) {
    if (!p) return null;
    const st = p.studio || {};
    if (st.perSecond) {
      const q = form.options.quality || '1080p';
      const per = Number(st.perSecond[q] ?? st.perSecond['1080p']);
      const dur = mode === 'edit' ? 45 : Number(form.options.duration || 15);
      return Math.max(Number(st.minPrice || 0), Math.round(per * dur * 100) / 100);
    }
    if (p.lengthOptions && p.lengthOptions.prices) {
      const len = form.options.length ?? p.lengthOptions.default;
      const v = Number(p.lengthOptions.prices[len]);
      if (Number.isFinite(v)) return v;
    }
    return p.credits;
  }
  // Lua chon dong tu capabilities (studio.modes[].options), thieu thi bang tai lieu API
  function modeSpecOf(p) {
    const modes = (p.studio && p.studio.modes) || [];
    const m = modes.find((x) => x.id === mode) || modes[0] || null;
    if (m && m.options && Object.keys(m.options).length) return m.options;
    if (p.id === 'happy-wan') {
      const dur = { min: 15, max: 45, default: 15 };
      const asp = { values: ['auto', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], default: 'auto' };
      const qual = { values: ['720p', '1080p'], default: '1080p' };
      const snd = { default: true };
      const id = (m && m.id) || 'references';
      if (id === 'edit') return { quality: qual, sound: snd };
      if (id === 'extend') return { duration: dur, quality: qual, sound: snd };
      return { duration: dur, aspectRatio: asp, quality: qual, sound: snd };
    }
    if (p.id === 'motion-vip') return { quality: { values: ['480p', '720p'], default: '720p' } };
    return {};
  }
  function resetOptions(p) {
    form.options = {};
    form.count = Math.max(1, Math.min(maxCountOf(p), form.count || 1));
  }
  function badge(p) {
    if (p.maintenance) return '<span class="kl-badge maint">Bảo trì</span>';
    if (p.free) return '<span class="kl-badge free">Miễn phí*</span>';
    const k = { motion: 'Motion', studio: 'Studio', text: 'Chữ → video', image: 'Ảnh → video',
      ingredients: 'Ghép ảnh', references: 'Tham chiếu', upscale: 'Nâng 4K' }[p.kind] || p.kind;
    return '<span class="kl-badge">' + esc(k) + '</span>';
  }
  function descOf(p) {
    const map = { motion: 'Ghép ảnh nhân vật với video mẫu', studio: 'Nhiều loại file mỗi video, theo chế độ',
      text: 'Video từ mô tả bằng chữ', image: 'Ảnh làm khung đầu, video có tiếng',
      ingredients: 'Ghép 1–3 ảnh vào một cảnh', references: '1–9 ảnh tham chiếu, video dọc có tiếng',
      upscale: 'Nâng video lên 4K, giữ tiếng' };
    return map[p.kind] || 'Tạo video AI';
  }

  async function load(force) {
    try { state = await api('/api/klinkai/state' + (force ? '?refresh=1' : '')); }
    catch (e) { state = state || { profiles: [], jobs: [], hasKey: false, error: e.message }; }
    if (!selectedId && state.profiles && state.profiles.length)
      selectedId = state.defaultProfileId || state.profiles[0].id;
    render();
  }
  function visible() { return root && root.offsetParent !== null && !document.hidden; }
  function startTimers() {
    stopTimers();
    timer3 = setInterval(() => { if (visible()) { load(false); if (!watching && (page === 'explore' || page === 'home')) loadTemplates(true); } }, 3000);
    timer30 = setInterval(() => { if (visible()) load(true); }, 30000);
  }
  function stopTimers() { if (timer3) clearInterval(timer3); if (timer30) clearInterval(timer30); timer3 = timer30 = null; }

  function sidebar() {
    const items = [['home', '⌂', 'Trang chủ'], ['explore', '▦', 'Khám phá'],
      ['create', '＋', 'Tạo'], ['results', '▤', 'Kết quả'], ['me', '◉', 'Tôi']];
    return '<aside class="kl-side"><div class="kl-logo" title="Klinkai Shop">🐷</div>' +
      '<div class="kl-logo-name">Klinkai<br>Shop</div>' +
      items.map(([id, ic, label]) =>
        '<button type="button" class="kl-nav' + (page === id ? ' active' : '') +
        '" data-page="' + id + '"><span>' + ic + '</span><small>' + label + '</small></button>').join('') +
      '</aside>';
  }
  function topbar() {
    const bal = state && state.credits ? state.credits.balance : null;
    return '<div class="kl-top"><div class="kl-announce">📣 Chào mừng bạn đến với Klinkai Shop!</div>' +
       '<button type="button" class="kl-balance" data-goto="me" title="Nạp năng lượng">⚡ ' + fmt(bal) + vnd(bal) + ' ＋</button>' +
      '<button type="button" class="kl-top-ic" data-notify title="Thông báo">🔔</button>' +
      '<a class="kl-top-ic" href="https://klinkai.shop/" target="_blank" rel="noopener" title="Hỗ trợ / Cộng đồng (Zalo trên web Klinkai)">🎧</a>' +
      '<button type="button" class="kl-avatar" data-goto="me" title="Tôi">H</button></div>';
  }
  function modelCard(p) {
    return '<article class="kl-card' + (p.maintenance ? ' maint' : '') + '">' +
      '<div class="kl-card-head"><span class="kl-model-ic">🎬</span>' + badge(p) + '</div>' +
      '<h3>' + esc(p.label || p.id) + '</h3><p>' + esc(descOf(p)) + '</p>' +
       '<div class="kl-card-foot"><b>⚡ ' + fmt(price(p)) + '</b>' + vnd(price(p)) +
      '<button type="button" class="kl-btn primary small" data-create="' + esc(p.id) + '"' +
      (p.maintenance ? ' disabled title="Đang bảo trì phía Klinkai"' : '') + '>Tạo →</button></div></article>';
  }
  function homeHtml() {
    const profiles = (state && state.profiles) || [];
    const cats = ['Tất cả', 'TikTok', 'Gà & động vật', 'Sản phẩm', 'Nhân vật', 'Phong cảnh',
      'Tết & lễ hội', 'Ngoại truyện', 'Đồ ăn', 'Thời trang', 'Thể thao'];
    return '<section class="kl-hero"><div><h1>Biến ảnh thành video chuyển động</h1>' +
      '<p>Tải ảnh nhân vật, chọn chuyển động — AI tạo video sống động trong vài phút.</p>' +
      '<button type="button" class="kl-btn primary big" data-page="create">Tạo video ngay →</button></div>' +
      '<div class="kl-hero-art">🐷🎥</div>' +
      '<div class="kl-hero-nav"><button type="button" class="kl-round" data-hero="-1">‹</button>' +
      '<span class="kl-dots">' + [0,1,2].map((i)=>'<i class="' + (i===heroSlide?'on':'') + '"></i>').join('') + '</span>' +
      '<button type="button" class="kl-round" data-hero="1">›</button></div></section>' +
      '<div class="kl-promptbox"><input id="kl-home-prompt" placeholder="Nhập prompt để bắt đầu..." value="' + esc(form.prompt) + '">' +
      '<button type="button" class="kl-round" id="kl-home-go" title="Bắt đầu tạo">↑</button></div>' +
      '<div class="kl-sec-head"><div><h2>👥 Mọi người chia sẻ · Kho chia sẻ</h2>' +
      '<span class="kl-muted">🔥 Trending — video mẫu mọi người chia sẻ trên Klinkai, bấm ▶ xem được, tự cập nhật 3 giây.</span></div>' +
      '<button type="button" class="kl-btn small" data-page="explore">Xem tất cả →</button></div>' +
      '<div class="kl-trending" id="kl-trending">' + trendingHtml(8) + '</div><div id="kl-watch"></div>' +
      '<h2 class="kl-sec">Danh mục</h2><div class="kl-pills">' +
      cats.map((c) => '<button type="button" class="kl-pill' + (category === c ? ' active' : '') +
        '" data-cat="' + esc(c) + '">' + esc(c) + '</button>').join('') + '</div>' +
      brandsHtml() +
      '<div class="kl-sec-head"><h2>Chọn model</h2><span class="kl-muted">Mỗi model có phong cách và chi phí năng lượng riêng. Bấm để bắt đầu tạo.</span>' +
      '<button type="button" class="kl-link" data-goto="prices">So sánh model →</button></div>' +
      (state && !state.hasKey
        ? featuredHtml()
        : profiles.length
          ? '<div class="kl-grid">' + profiles.map(modelCard).join('') + '</div>'
          : '<div class="kl-empty">Chưa kiểm tra được model Klinkai' + (state && state.error ? ': ' + esc(state.error) : '') + '</div>');
  }

  const catalog = () => (state && state.catalog) || { brands: [], featured: [], imageModels: [], topup: [], categories: [], links: {}, unsupported: {} };
  function brandsHtml() {
    const b = catalog().brands || [];
    if (!b.length) return '';
    return '<div class="kl-sec-head"><h2>Model theo hãng</h2><span class="kl-muted">Bấm hãng mở trang tạo model mặc định của hãng đó (Kling → Kling 2.6 ⚡8,5 ≈ 850đ)</span></div>' +
      '<div class="kl-brands">' + b.map((x) => '<button type="button" class="kl-brand" data-brand="' + esc(x.name) + '">' +
        '<b>' + esc(x.name) + '</b><small>' + x.count + ' model</small></button>').join('') + '</div>' +
      '<article class="kl-promo"><div><b>Nạp năng lượng</b><p>Ưu đãi nạp đầu — tặng thêm năng lượng</p></div>' +
      '<span class="kl-hot static">Giảm giá</span>' +
      '<a class="kl-btn primary" href="https://klinkai.shop/#/credits" target="_blank" rel="noopener">Nạp ngay →</a></article>';
  }
  function featuredHtml() {
    const f = catalog().featured || [];
    return '<div class="kl-grid">' + f.map((x) =>
      '<article class="kl-card"><div class="kl-card-head"><span class="kl-model-ic">🎬</span>' +
      (x.badge ? '<span class="kl-badge">' + esc(x.badge) + '</span>' : '') + '</div><h3>' + esc(x.name) +
       '</h3><p>' + esc(x.desc) + '</p><div class="kl-card-foot"><b>⚡ ' + fmt(x.energy) + '</b>' + vnd(x.energy) +
      '<button type="button" class="kl-btn primary small" data-brand="' + esc(x.name) + '">Tạo →</button></div></article>').join('') + '</div>' +
      '<p class="kl-muted">Danh sách/giá lưu từ web Klinkai 23/12/2026. Dán API key ở mục Tôi để hiện model/giá thật của tài khoản và tạo được.</p>';
  }
  function pricesHtml() {
    const profiles = (state && state.profiles) || [];
    const rows = profiles.length
      ? profiles.map((x) => ({ name: x.label || x.id, energy: price(x), note: x.maintenance ? 'đang bảo trì' : x.kind }))
      : (catalog().featured || []).map((x) => ({ name: x.name, energy: x.energy, note: x.badge || '' }));
    const q = (form.priceSearch || '').toLowerCase();
    const shown = rows.filter((r) => !q || r.name.toLowerCase().includes(q));
    return '<h1 class="kl-title">So sánh model · Giá năng lượng mỗi model</h1>' +
      '<p class="kl-muted">Bảng giá web có ' + (catalog().priceTableModels || 79) + ' model; giá trừ thật lấy từ capabilities của tài khoản, tự cập nhật 30 giây. Kling 2.6 ⚡8,5 ≈ 850đ/video (gói 100⚡=10.000đ), gói lớn nhất ≈ 567đ.</p>' +
      '<input class="kl-input" id="kl-price-search" placeholder="Tìm model..." value="' + esc(form.priceSearch || '') + '">' +
      '<div class="kl-price-list">' + shown.map((r) => '<div class="kl-price-row"><b>' + esc(r.name) + '</b>' +
         '<span class="kl-muted">' + esc(r.note || '') + '</span><span><b>⚡ ' + fmt(r.energy) + '</b>' + vnd(r.energy) + '</span></div>').join('') + '</div>' +
      '<h2 class="kl-sec">Model tạo ảnh (trên web)</h2><div class="kl-price-list">' +
      (catalog().imageModels || []).map((x) =>  '<div class="kl-price-row"><b>' + esc(x.name) + '</b><span></span><span><b>⚡ ' + fmt(x.energy) + '</b>' + vnd(x.energy) + '</span></div>').join('') + '</div>';
  }
  function unsupportedHtml(title, key, energy) {
    return '<h1 class="kl-title">' + esc(title) + '</h1><div class="kl-empty"><p>' +
      esc((catalog().unsupported || {})[key] || 'Phần này ở trên web Klinkai.') + '</p>' +
       (energy ? '<p>Giá trên web: <b>⚡ ' + fmt(energy) + '</b>' + vnd(energy) + '/lượt.</p>' : '') +
      '<a class="kl-btn primary" href="https://klinkai.shop/" target="_blank" rel="noopener">Mở Klinkai Shop trong Chrome →</a></div>';
  }
  function shareEmptyHtml(msg) {
    return '<div class="kl-empty kl-share-empty"><b>👥 Kho chia sẻ — mọi người chia sẻ</b><p>' + esc(msg) + '</p>' +
      (state && !state.hasKey
        ? '<p>Klinkai bắt có API key mới cho xem video mẫu mọi người chia sẻ.</p>' +
          '<button type="button" class="kl-btn primary" data-page="me">Dán API key ở mục Tôi →</button>'
        : '<button type="button" class="kl-btn" id="kl-share-reload">↻ Tải lại kho chia sẻ</button>') + '</div>';
  }
  function trendingHtml(limit) {
    if (tplLoading && !templates.length) return shareEmptyHtml('Đang tải video mẫu mọi người chia sẻ từ Klinkai…');
    if (!templates.length) return shareEmptyHtml(tplError || 'Chưa tải được video mẫu mọi người chia sẻ từ Klinkai.');
    return templates.slice(0, limit || templates.length).map((t) => templateCard(t)).join('');
  }
  function templateCard(t) {
    const p = profile();
    const qs = '?profileId=' + encodeURIComponent(t.profileId || selectedId);
    return '<article class="kl-tpl"><div class="kl-tpl-media">' +
      (t.hasSampleImage || t.sampleImages ? '<img alt="" src="/api/klinkai/templates/' + esc(t.id) + '/thumb' + qs + '">' : '<span>🎬</span>') +
      '<span class="kl-hot">HOT</span>' +
      '<button type="button" class="kl-play" data-watch="' + esc(t.id) + '" title="Xem video mẫu">▶</button></div>' +
      '<b>' + esc(t.title || 'Mẫu Klinkai') + '</b>' +
      '<small>' + (t.duration ? Number(t.duration).toFixed(1) + ' giây · ' : '') +
      (t.timesMade ? fmt(t.timesMade) + ' lượt làm' : '') + '</small>' +
      '<button type="button" class="kl-btn small" data-use-tpl="' + esc(t.id) + '">Dùng mẫu này</button></article>';
  }
  async function loadTemplates(silent) {
    const p = profile();
    if (!silent) { tplLoading = true; tplError = ''; render(); }
    try {
      const qs = new URLSearchParams({ sort: tplSort }); if (p && p.templates) qs.set('profileId', p.id);
      if (category && category !== 'Tất cả') qs.set('category', category);
      if (mode) qs.set('mode', mode);
      const d = await api('/api/klinkai/templates?' + qs);
      const sig = JSON.stringify(d.items || []);
      if (silent && sig === lastTplSig) { tplLoading = false; return; }
      lastTplSig = sig; templates = d.items || []; if (!templates.length && d.error) tplError = d.error;
    } catch (e) { tplError = 'Chưa tải được mẫu Klinkai: ' + e.message; templates = []; }
    tplLoading = false; if (!watching) render();
  }
  function exploreHtml() {
    const profiles = ((state && state.profiles) || []).filter((p) => p.templates);
    const tabs = '<div class="kl-pills kl-tabs">' +
      [['share','👥 Kho chia sẻ (mọi người chia sẻ)'],['opportunity','Cơ hội']].map(([id,l]) =>
        '<button type="button" class="kl-pill' + (exploreTab===id?' active':'') + '" data-explore-tab="' + id + '">' + l + '</button>').join('') + '</div>';
    if (exploreTab === 'opportunity')
      return '<h1 class="kl-title">Khám phá</h1>' + tabs +
        '<p class="kl-muted">Cơ hội: xu hướng/sản phẩm TikTok Shop, lọc ngành, sắp xếp doanh thu/hoa hồng.</p>' +
        unsupportedHtml('Cơ hội', 'opportunity');
    return '<h1 class="kl-title">👥 Kho chia sẻ — mọi người chia sẻ</h1>' + tabs +
      '<p class="kl-muted">Video mẫu mọi người chia sẻ trên Klinkai: bấm ▶ xem được, Dùng mẫu này để tạo theo mẫu. Bài chia sẻ mới tự cập nhật 3 giây.</p>' +
      '<div class="kl-pills">' + [['trending','Trending'],['new','Mới nhất']].map(([id,l]) =>
        '<button type="button" class="kl-pill' + (tplSort===id?' active':'') + '" data-tpl-sort="' + id + '">' + l + '</button>').join('') + '</div>' +
      '<label class="kl-field">Model có thư viện mẫu<select id="kl-tpl-model" class="kl-select">' +
      profiles.map((p) => '<option value="' + esc(p.id) + '"' + (p.id === selectedId ? ' selected' : '') + '>' +
         esc(p.label || p.id) + ' · ⚡ ' + fmt(price(p)) + (window.VND && VND.klT(price(p)) ? ' (' + VND.klT(price(p)) + ')' : '') + (p.maintenance ? ' · bảo trì' : '') + '</option>').join('') +
      '</select></label>' +
       '<div class="kl-trending wrap">' + trendingHtml(0) + '</div><div id="kl-watch"></div>';
  }

  function slotsFor(p) {
    if (!p) return [];
    const kind = p.kind;
    if (kind === 'motion') {
      const s = [{ slot: 'image', kind: 'image', label: p.backImage ? 'Thêm ảnh mặt trước + mặt sau (đúng 2)' : 'Thêm ảnh', accept: 'image/png,image/jpeg,image/webp', multiple: true }];
      s.push({ slot: 'video', kind: 'video', label: 'Thêm video mẫu', accept: 'video/mp4,video/quicktime', multiple: false });
      return s;
    }
    if (kind === 'studio') {
      const modes = (p.studio && p.studio.modes) || [];
      const m = modes.find((x) => x.id === mode) || modes[0];
      if (m && Array.isArray(m.inputs)) return m.inputs.map((inp) => ({
        slot: inp.slot, kind: inp.kind,
        label: 'Thêm ' + ({ image: 'ảnh', video: 'video', audio: 'âm thanh' }[inp.kind] || inp.kind) +
          ' · ' + inp.slot + ' (' + (inp.min || 0) + '–' + (inp.max || '') + ')',
        accept: inp.kind === 'image' ? 'image/png,image/jpeg,image/webp'
          : inp.kind === 'video' ? 'video/mp4,video/quicktime' : 'audio/mpeg,audio/wav,audio/x-m4a,audio/aac',
        multiple: (inp.max || 1) > 1 }));
      return [{ slot: 'image', kind: 'image', label: 'Thêm ảnh', accept: 'image/*', multiple: true },
        { slot: 'video', kind: 'video', label: 'Thêm video mẫu', accept: 'video/mp4,video/quicktime', multiple: true },
        { slot: 'audio', kind: 'audio', label: 'Thêm âm thanh', accept: 'audio/*', multiple: true }];
    }
    if (kind === 'image' || kind === 'ingredients' || kind === 'references')
      return [{ slot: 'image', kind: 'image', label: 'Thêm ảnh', accept: 'image/png,image/jpeg,image/webp', multiple: kind !== 'image' }];
    if (kind === 'upscale')
      return [{ slot: 'video', kind: 'video', label: 'Thêm video cần nâng chất lượng', accept: 'video/mp4,video/quicktime', multiple: false }];
    return [];
  }
  function optionsHtml(p) {
    const o = form.options; const out = [];
    const sel = (key, label, opts, def) => '<label class="kl-field">' + label +
      '<select class="kl-select" data-opt="' + key + '">' +
      opts.map(([v, l]) => '<option value="' + v + '"' + (String(o[key] ?? def) === String(v) ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select></label>';
    const note = (t) => '<p class="kl-muted kl-opt-note">' + t + '</p>';
    const aspLabel = { auto: 'Tự động', '9:16': 'Dọc 9:16', '16:9': 'Ngang 16:9', '1:1': 'Vuông 1:1',
      '3:4': 'Dọc 3:4', '4:3': 'Ngang 4:3', '21:9': 'Siêu rộng 21:9' };
    const spec = p.spec || null;
    if (spec && (spec.resolutions || spec.durations || spec.aspect)) {
      if (spec.resolutions) out.push(sel('resolution', 'Độ phân giải',
        spec.resolutions.map((v) => [v, v]), spec.defaultResolution || spec.resolutions[spec.resolutions.length - 1]));
      if (spec.durations) {
        const d = spec.durations;
        const vals = d.values || Array.from({ length: d.max - d.min + 1 }, (_, i) => d.min + i);
        out.push(sel('duration', 'Độ dài video', vals.map((n) => [n, n + ' giây']), d.default));
      }
      if (spec.aspect) out.push(sel('aspectRatio', 'Khung hình',
        spec.aspect.values.map((v) => [v, aspLabel[v] || v]), spec.aspect.default || spec.aspect.values[0]));
    } else if (p.kind === 'motion') {
      if (p.studio && Array.isArray(p.studio.modes) && p.studio.modes.length > 1)
        out.push('<label class="kl-field">Chế độ<select class="kl-select" id="kl-mode">' +
          p.studio.modes.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === mode ? ' selected' : '') + '>' + esc(m.id) + '</option>').join('') + '</select></label>');
      if (p.lengthOptions && Array.isArray(p.lengthOptions.values))
        out.push(sel('length', 'Độ dài tối đa', p.lengthOptions.values.map((n) =>
          [n, n + ' giây' + (p.lengthOptions.prices && p.lengthOptions.prices[n] !== undefined
            ? ' · ⚡ ' + fmt(p.lengthOptions.prices[n]) : '')]), p.lengthOptions.default));
      if (p.qualityOptions && Array.isArray(p.qualityOptions.values))
        out.push(sel('quality', 'Chất lượng', p.qualityOptions.values.map((v) => [v, v]), p.qualityOptions.default));
      if (p.motionOptions) {
        out.push(sel('orientation', 'Hướng nhân vật', [['video', 'Theo video mẫu (tối đa 30s)'], ['image', 'Giữ hướng như ảnh (10s đầu)']], 'video'));
        out.push(sel('keepSound', 'Âm thanh', [['true', 'Giữ tiếng'], ['false', 'Tắt tiếng']], 'true'));
      }
      const ms = modeSpecOf(p);
      if (ms.quality && !p.qualityOptions)
        out.push(sel('quality', 'Chất lượng', ms.quality.values.map((v) => [v, v]), ms.quality.default));
      if (p.id === 'motion-vip') out.push(note('Video mẫu 4–30 giây, khung hình theo ảnh/video mẫu.'));
      else if (!p.lengthOptions && !p.motionOptions)
        out.push(note('Độ dài + khung hình theo video mẫu (chỉ dùng phần đầu video mẫu, độ dài ghi trong tên model).'));
    } else if (p.kind === 'studio') {
      if (p.studio && Array.isArray(p.studio.modes) && p.studio.modes.length > 1)
        out.push('<label class="kl-field">Chế độ<select class="kl-select" id="kl-mode">' +
          p.studio.modes.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === mode ? ' selected' : '') + '>' + esc(m.id) + '</option>').join('') + '</select></label>');
      const ms = modeSpecOf(p);
      if (ms.duration) {
        const vals = [];
        for (let n = ms.duration.min; n <= ms.duration.max; n++) vals.push(n);
        out.push(sel('duration', 'Độ dài video', vals.map((n) => [n, n + ' giây']), ms.duration.default));
      }
      if (ms.aspectRatio) out.push(sel('aspectRatio', 'Khung hình',
        ms.aspectRatio.values.map((v) => [v, aspLabel[v] || v]), ms.aspectRatio.default));
      if (ms.quality) out.push(sel('quality', 'Chất lượng', ms.quality.values.map((v) =>
        [v, v + (p.studio && p.studio.perSecond && p.studio.perSecond[v] !== undefined
          ? ' · ⚡ ' + fmt(p.studio.perSecond[v]) + '/giây' : '')]), ms.quality.default));
      if (ms.sound) out.push(sel('sound', 'Âm thanh', [['true', 'Có tiếng'], ['false', 'Không tiếng']],
        ms.sound.default === false ? 'false' : 'true'));
      if (p.id === 'happy-wan' && mode === 'edit')
        out.push(note('Độ dài theo video gốc (tối đa 45 giây đầu); lúc tạo giữ chỗ ⚡ theo 45 giây, xong tính theo độ dài thật.'));
      if (p.id === 'isekai') out.push(note('Clip mẫu 4–30 giây; model này không có lựa chọn độ dài/khung hình.'));
    } else if (p.kind === 'text' || p.kind === 'image' || p.kind === 'ingredients') {
      out.push(sel('aspectRatio', 'Khung hình', [['9:16', 'Dọc 9:16'], ['16:9', 'Ngang 16:9']], '9:16'));
      out.push(sel('resolution', 'Độ phân giải', [['1080p', '1080p'], ['720p', '720p']], '1080p'));
      out.push(note('Độ dài cố định 15 giây, có tiếng (model không cho chọn độ dài).'));
    } else if (p.kind === 'references') {
      out.push(sel('resolution', 'Độ phân giải', [['768p', '768p'], ['480p', '480p'], ['1080p', '1080p']], '768p'));
      out.push(sel('duration', 'Độ dài video', [4, 6, 8, 10, 12, 15].map((n) => [n, n + ' giây']), 6));
      out.push(note('Khung hình cố định dọc 9:16, có tiếng.'));
    } else if (p.kind === 'upscale') {
      out.push(sel('upscale', 'Phóng to', [[2, '×2'], [4, '×4 (file rất nặng)']], 2));
      out.push(sel('fps', 'Khung hình/giây', [[30, '30 fps'], [60, '60 fps']], 30));
      out.push(note('Giữ khung hình + tiếng của video gốc, dùng tối đa 30 giây đầu.'));
    }
    const maxC = maxCountOf(p);
    out.push('<label class="kl-field">' + (p.kind === 'text' ? 'Số video từ mô tả này' : 'Số lượng video') +
      ' (1–' + maxC + ')<select class="kl-select" id="kl-count">' +
      Array.from({ length: maxC }, (_, i) => i + 1).map((n) =>
        '<option value="' + n + '"' + (Number(form.count || 1) === n ? ' selected' : '') + '>' + n + ' video</option>').join('') +
      '</select></label>');
    return out.join('');
  }
  function createTabsHtml() {
    const tabs = [['video','Video'],['vip','Video VIP'],['batch','Tạo hàng loạt'],['tryon','Thay đồ'],['image','Tạo ảnh']];
    return '<div class="kl-pills kl-tabs">' + tabs.map(([id,l]) =>
      '<button type="button" class="kl-pill' + (createTab===id?' active':'') + '" data-create-tab="' + id + '">' + l + '</button>').join('') + '</div>';
  }
  function fmtSize(f) {
    let n = Number(f && f.size);
    if (!Number.isFinite(n) || n <= 0) {
      const m = String((f && f.dataUrl) || '').match(/;base64,(.+)$/);
      n = m ? Math.floor(m[1].length * 3 / 4) : 0;
    }
    if (!n) return '';
    return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB'
      : (n / 1048576).toFixed(n < 10485760 ? 1 : 0).replace('.', ',') + ' MB';
  }
  // Preview dung blob URL (tao 1 lan/file) de trang khong phai dung lai
  // chuoi base64 lon moi 3 giay; dataUrl goc van giu de gui khi Tao.
  function previewUrl(f) {
    if (f._previewUrl) return f._previewUrl;
    try {
      const m = String(f.dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
      if (!m) return f.dataUrl;
      const bin = atob(m[2]); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 32768) {
        const end = Math.min(bin.length, i + 32768);
        for (let j = i; j < end; j++) bytes[j] = bin.charCodeAt(j);
      }
      f._previewUrl = URL.createObjectURL(new Blob([bytes], { type: f.mime || m[1] }));
      return f._previewUrl;
    } catch (_) { return f.dataUrl; }
  }
  function dropPreview(f) {
    if (f && f._previewUrl) { try { URL.revokeObjectURL(f._previewUrl); } catch (_) {} delete f._previewUrl; }
  }
  function filePreviewHtml(f, idx, slot) {
    const src = previewUrl(f);
    const media = f.kind === 'image'
      ? '<img class="kl-file-media" alt="' + esc(f.name) + '" src="' + src + '">'
      : f.kind === 'video'
        ? '<video class="kl-file-media" controls preload="metadata" playsinline data-preview-idx="' + idx + '" src="' + src + '"></video>'
        : '<audio class="kl-file-audio" controls preload="metadata" data-preview-idx="' + idx + '" src="' + src + '"></audio>';
    return '<div class="kl-file-preview">' + media +
      '<div class="kl-file-meta"><b title="' + esc(f.name) + '">' + esc(f.name) + '</b>' +
      '<small>' + [fmtSize(f), f.source === 'tiktok' ? 'từ link TikTok' : 'file tải lên'].filter(Boolean).join(' · ') + '</small></div>' +
      '<div class="kl-file-actions">' +
      '<label class="kl-btn small kl-file-replace">Thay file<input type="file" hidden data-replace-file="' + idx +
      '" data-slot="' + esc(slot.slot) + '" data-kind="' + slot.kind + '" accept="' + slot.accept + '"></label>' +
      '<button type="button" class="kl-btn small kl-file-del" data-del-file="' + idx + '">Xóa</button>' +
      '</div></div>';
  }
  function slotHtml(s) {
    const mine = files.map((f, i) => ({ f, i })).filter((x) => x.f.slot === s.slot);
    const unit = { image: 'ảnh', video: 'video', audio: 'âm thanh' }[s.kind] || s.kind;
    const addLabel = !mine.length ? s.label
      : s.multiple ? 'Thêm tiếp ' + unit : 'Thay ' + unit;
    return '<div class="kl-upload-wrap"><div class="kl-upload-head"><b>' + esc(s.label) + '</b>' +
      '<small>' + mine.length + ' ' + unit + (mine.length ? ' — xem ngay trong ô này' : ' — chưa có file') + '</small></div>' +
      mine.map((x) => filePreviewHtml(x.f, x.i, s)).join('') +
      '<label class="kl-upload kl-upload-add' + (mine.length ? ' has-file' : '') + '"><span>' +
      (s.kind === 'image' ? '🖼️' : s.kind === 'video' ? '🎥' : '🎵') + '</span>' +
      '<b>' + esc(addLabel) + '</b><small>' + (mine.length
        ? (s.multiple ? 'Bấm để thêm file nữa' : 'Bấm để chọn file khác thay file trên')
        : 'Bấm để chọn file từ máy') + '</small>' +
      '<input type="file" hidden data-slot="' + esc(s.slot) + '" data-kind="' + s.kind +
      '" data-multiple="' + (s.multiple ? '1' : '') + '" accept="' + s.accept + '"' +
      (s.multiple ? ' multiple' : '') + '></label></div>';
  }
  function tiktokHtml() {
    const st = tiktokState;
    const status = st.status === 'loading'
      ? '<div class="kl-tiktok-status loading" id="kl-tiktok-status" role="status">' +
        '<span class="kl-spinner" aria-hidden="true"></span><span id="kl-tiktok-status-text">' +
        esc(st.message || 'Đang lấy video TikTok về ô video mẫu…') + '</span>' +
        '<span class="kl-tiktok-bar"><i></i></span></div>'
      : st.status === 'ok'
        ? '<div class="kl-tiktok-status ok" id="kl-tiktok-status" role="status">✅ ' + esc(st.message) + '</div>'
        : st.status === 'error'
          ? '<div class="kl-tiktok-status error" id="kl-tiktok-status" role="alert">⚠️ <b>Chưa lấy được video:</b> ' +
            esc(st.message) + (st.hint ? '<br><b>Bước tiếp theo:</b> ' + esc(st.hint) : '') + '</div>'
          : '<div class="kl-tiktok-status" id="kl-tiktok-status">Dán link (kể cả link rút gọn vt.tiktok.com) — app tự tải video về ô video mẫu ở trên để xem trước. Chưa trừ năng lượng.</div>';
    return '<div class="kl-field kl-tiktok-field"><span>Hoặc dán link TikTok video mẫu</span>' +
      '<div class="kl-tiktok-row"><input class="kl-input" id="kl-tiktok" ' +
      'placeholder="https://vt.tiktok.com/... hoặc https://www.tiktok.com/@.../video/..." value="' + esc(form.tiktokUrl) + '">' +
      '<button type="button" class="kl-btn primary" id="kl-tiktok-fetch"' +
      (st.status === 'loading' ? ' disabled' : '') + '>' +
      (st.status === 'loading' ? 'Đang lấy…' : 'Lấy video') + '</button></div>' + status + '</div>';
  }
  function createHtml() {
    if (createTab === 'tryon')
      return createTabsHtml() + '<div class="kl-uploads">' +
        '<label class="kl-upload"><span>🖼️</span><b>Thêm ảnh người</b><small>ảnh người mặc</small></label>' +
        '<label class="kl-upload"><span>👗</span><b>Thêm ảnh trang phục</b><small>ảnh trang phục</small></label></div>' +
        unsupportedHtml('Thay đồ', 'tryon', catalog().tryonEnergy || 6);
    if (createTab === 'image')
      return createTabsHtml() + '<p class="kl-muted">Prompt, ảnh tham chiếu, tỉ lệ khung, số lượng, phong cách.</p>' +
        '<div class="kl-grid">' + (catalog().imageModels || []).map((x) =>
          '<article class="kl-card"><div class="kl-card-head"><span class="kl-model-ic">🖼️</span></div><h3>' +
          esc(x.name) + '</h3><p>Tạo ảnh AI</p><div class="kl-card-foot"><span><b>⚡ ' + fmt(x.energy) + '</b>' + vnd(x.energy) +
          '</span><a class="kl-btn primary small" href="https://klinkai.shop/" target="_blank" rel="noopener">Tạo →</a></div></article>').join('') + '</div>' +
        unsupportedHtml('Tạo ảnh', 'image');
    const p = profile();
    if (!state || !state.hasKey) return createTabsHtml() + '<h1 class="kl-title">Tạo video</h1><div class="kl-empty">Chưa có Klinkai API key. Vào mục <b>Tôi</b> dán key trước nhé.</div>';
    if (!p) return createTabsHtml() + '<h1 class="kl-title">Tạo video</h1><div class="kl-empty">Chưa kiểm tra được model Klinkai' + (state.error ? ': ' + esc(state.error) : '') + '</div>';
    const slots = slotsFor(p);
    const bal = state.credits ? state.credits.balance : null;
    const promptMax = p.kind === 'studio' ? 25000 : p.id === 'motion-vip' ? 6000 : 2500;
    const showPrompt = p.prompt || p.kind !== 'motion' || p.id === 'motion-vip';
    return createTabsHtml() +
      (createTab === 'vip' ? '<p class="kl-muted">Video VIP: ảnh nhân vật + video mẫu hoặc Thư viện mẫu, khoảng ⚡30/video (giá thật theo capabilities).</p>' : '') +
      (createTab === 'batch' ? '<p class="kl-muted">Tạo hàng loạt: nhiều video cùng lúc, prompt chung, tổng giá nhân theo số lượng.' +
        (state.down && state.down.batch ? ' <b>Đang bảo trì phía Klinkai.</b>' : '') + '</p>' : '') +
      '<div class="kl-create-head"><span class="kl-plus">＋</span><div><h1 class="kl-title">Tạo video</h1>' +
      '<p class="kl-muted">' + esc(descOf(p)) + ' để tạo video chuyển động.</p></div></div>' +
      '<div class="kl-create"><div class="kl-create-main">' +
      '<div class="kl-uploads">' + slots.map(slotHtml).join('') + '</div>' +
      (files.length ? '<button type="button" class="kl-btn small" id="kl-clear-files">Xóa file đã chọn</button>' : '') +
      (p.kind === 'motion' || p.kind === 'studio' ? tiktokHtml() : '') +
      (template ? '<div class="kl-note">Đang dùng mẫu: <b>' + esc(template.title || template.id) + '</b> ' +
        '<button type="button" class="kl-btn small" id="kl-clear-tpl">Bỏ mẫu</button></div>' : '') +
      (p.templates ? '<button type="button" class="kl-btn" data-page="explore">Xem thư viện mẫu / Trending</button>' : '') +
      (showPrompt ? '<label class="kl-field">Mô tả video' + (p.kind === 'text' || p.kind === 'image' || p.kind === 'ingredients' || p.kind === 'references' ? ' *' : '') +
        ' (tối đa ' + promptMax.toLocaleString('vi-VN') + ' ký tự)' +
        '<textarea class="kl-input" id="kl-prompt" rows="4" maxlength="' + promptMax + '" placeholder="Mô tả video muốn tạo...">' + esc(form.prompt) + '</textarea></label>' : '') +
      '<label class="kl-field">Tên video (không bắt buộc)<input class="kl-input" id="kl-name" value="' + esc(form.name) + '"></label>' +
      '<div class="kl-opts">' + optionsHtml(p) + '</div></div>' +
      '<aside class="kl-create-side"><div class="kl-side-card kl-model-card"><small class="kl-side-label">Model</small>' +
      '<div class="kl-row between kl-model-name"><b>' + esc(p.label || p.id) + '</b>' +
      '<button type="button" class="kl-link" id="kl-change-model">Đổi ▾</button></div>' +
      '<div class="kl-row kl-model-meta">' + badge(p) + '<span class="kl-muted">' + esc(descOf(p)) + '</span></div></div>' +
      '<div class="kl-side-card kl-balance-card"><div class="kl-row between"><span>Số dư <b>⚡ ' + fmt(bal) + '</b>' + vnd(bal) + '</span>' +
      '<a class="kl-link" href="https://klinkai.shop/#/credits" target="_blank" rel="noopener">Nạp thêm</a></div>' +
      (state.credits && state.credits.freeRuns ? '<small class="kl-muted">lượt miễn phí Wan ' + fmt(state.credits.freeRuns.wan) + ' · VIP ' + fmt(state.credits.freeRuns.vip) + '</small>' : '') +
      '</div>' +
      '<button type="button" class="kl-btn primary big wide kl-create-btn" id="kl-create" ' + (p.maintenance ? 'disabled' : '') + '>' +
      (p.maintenance ? 'Đang bảo trì' : 'Tạo video ⚡ ' + fmt(price(p)) + '/video' + vnd(price(p)) +
        (form.count > 1 ? ' · ' + form.count + ' video tổng ⚡ ' + fmt(Math.round(price(p) * form.count * 100) / 100) + vnd(Math.round(price(p) * form.count * 100) / 100) : '')) + '</button>' +
      '<p class="kl-muted kl-side-note">Năng lượng chỉ trừ khi video xong; video lỗi không mất năng lượng.</p>' +
      '</aside></div><div id="kl-model-dialog"></div>';
  }
  function modelDialogHtml() {
    const profiles = (state && state.profiles) || [];
    return '<div class="kl-dialog-wrap"><div class="kl-dialog"><div class="kl-row between">' +
      '<div><h2>Chọn model</h2><p class="kl-muted">Chọn model phù hợp với video bạn muốn tạo.</p></div>' +
      '<button type="button" class="kl-round" id="kl-dialog-close">✕</button></div>' +
      profiles.map((p) => '<button type="button" class="kl-model-row' + (p.id === selectedId ? ' active' : '') +
        '" data-pick="' + esc(p.id) + '"><span class="kl-model-ic">🎬</span><span class="kl-grow"><b>' +
        esc(p.label || p.id) + '</b><small>' + esc(descOf(p)) + '</small></span>' + badge(p) +
         '<span><b>⚡ ' + fmt(price(p)) + '</b>' + vnd(price(p)) + '</span>' + (p.id === selectedId ? '<span class="kl-tick">✓</span>' : '') + '</button>').join('') +
      '</div></div>';
  }
  function resultsHtml() {
    const all = (state && state.jobs) || [];
    const match = (j) => resultFilter === 'all' ? true
      : resultFilter === 'running' ? ['queued','submitting','processing'].includes(j.status)
      : resultFilter === 'done' ? j.status === 'done'
      : ['failed','unknown','error','cancelled'].includes(j.status);
    const q = resultSearch.toLowerCase();
    const jobs = all.filter((j) => match(j) && (!q ||
      String(j.name || '').toLowerCase().includes(q) ||
      String(j.modelLabel || '').toLowerCase().includes(q)));
    return '<h1 class="kl-title">Kết quả</h1><p class="kl-muted">Kết quả của tôi — video xong tự tải về kho của Văn Phòng AI. Cập nhật 3 giây.</p>' +
      '<div class="kl-pills kl-tabs">' + [['all','Tất cả'],['running','Đang chạy'],['done','Hoàn thành'],['error','Lỗi']]
        .map(([id,l]) => '<button type="button" class="kl-pill' + (resultFilter===id?' active':'') +
          '" data-result-filter="' + id + '">' + l + '</button>').join('') + '</div>' +
      '<input class="kl-input" id="kl-result-search" placeholder="Tìm theo tên/model..." value="' + esc(resultSearch) + '">' +
      (jobs.length ? '<div class="kl-jobs">' + jobs.map((j) => {
        const active = ['queued', 'submitting', 'processing'].includes(j.status);
        return '<article class="kl-job"><div class="kl-row between"><b>' + esc(j.name || j.modelLabel || j.modelId) + '</b>' +
          '<span class="kl-badge">' + esc(j.status) + '</span></div>' +
           '<small>' + esc(j.modelLabel || '') + ' · ⚡ ' + fmt(j.costEnergy) + vnd(j.costEnergy) +
          (j.elapsedSec ? ' · đã chạy ' + j.elapsedSec + ' giây' : '') + '</small>' +
          '<div class="kl-bar"><i style="width:' + Math.min(100, j.progress || 0) + '%"></i></div>' +
          '<small>' + (j.progress || 0) + '%</small>' +
          (j.error ? '<p class="kl-error">' + esc(j.error) + '</p>' : '') +
          (j.chargeText ? '<p class="kl-muted">' + esc(j.chargeText) + '</p>' : '') +
          (j.filePath ? '<p>📁 ' + esc(j.filePath) + ' (đã vào Kho video)</p>' : '') +
          '<div class="kl-row">' +
          (active ? '<button type="button" class="kl-btn small" data-job="cancel" data-id="' + esc(j.id) + '">Dừng chờ</button>' : '') +
          (!active && j.status !== 'done' ? '<button type="button" class="kl-btn small" data-job="retry" data-id="' + esc(j.id) + '">Thử lại</button>' : '') +
          (j.canRestore ? '<button type="button" class="kl-btn small" data-job="restore" data-id="' + esc(j.id) + '">Khôi phục</button>' : '') +
          '<button type="button" class="kl-btn small" data-job="hide" data-id="' + esc(j.id) + '">Ẩn</button></div></article>';
      }).join('') + '</div>' : '<div class="kl-empty">Chưa có video Klinkai nào. Vào Tạo để làm video đầu tiên.</div>');
  }
  function meHtml() {
    const c = state && state.credits;
    return '<h1 class="kl-title">Tôi</h1>' +
      '<div class="kl-side-card"><h3>Klinkai API key</h3>' +
      '<p class="kl-muted">' + (state && state.hasKey
        ? 'Đã lưu key ••••' + esc(state.keyLast4) + ' trong app. Key chỉ nằm trên máy này.'
        : 'Chưa có key. Trên klinkai.shop: Cài đặt → API → Tạo API key, rồi dán vào đây.') + '</p>' +
      '<div class="kl-row"><input class="kl-input grow" id="kl-key" type="password" placeholder="smk_..." autocomplete="off">' +
      '<button type="button" class="kl-btn primary" id="kl-save-key">Lưu key</button>' +
      (state && state.hasKey ? '<button type="button" class="kl-btn" id="kl-del-key">Xóa key</button>' : '') + '</div></div>' +
       '<div class="kl-side-card"><h3>Năng lượng</h3><p>Số dư <b>⚡ ' + fmt(c ? c.balance : null) + '</b>' + vnd(c ? c.balance : null) +
      (c && c.freeRuns ? ' · lượt miễn phí Wan ' + fmt(c.freeRuns.wan) + ' · VIP ' + fmt(c.freeRuns.vip) : '') +
      (c && c.expiry && c.expiry.expiresAt ? ' · phần có hạn hết ' + esc(String(c.expiry.expiresAt).slice(0, 10)) : '') +
      '</p><p class="kl-muted">Nạp năng lượng trên web Klinkai (trang Nạp ⚡), app không có API nạp.</p></div>' +
      '<div class="kl-side-card"><h3>Trạng thái</h3><p>' + ((state && state.profiles) || []).length +
      ' model · bảo trì: ' + (((state && state.profiles) || []).filter((p) => p.maintenance).map((p) => esc(p.label || p.id)).join(', ') || 'không') +
      '</p><button type="button" class="kl-btn" id="kl-refresh">↻ Kiểm tra lại ngay</button></div>' +
      '<div class="kl-side-card"><h3>Nạp năng lượng</h3><div class="kl-topup">' +
      (catalog().topup || []).map((x) => '<div class="kl-topup-card"><b>⚡ ' + fmt(x.energy) + '</b>' +
        '<span>' + fmt(x.vnd) + 'đ</span><small>~' + fmt(x.perEnergy) + 'đ/⚡</small></div>').join('') + '</div>' +
      '<p class="kl-muted">Kling 2.6 ⚡8,5 ≈ 850đ/video (gói nhỏ nhất), gói lớn nhất ≈ 567đ. ' +
      esc((catalog().unsupported || {}).topup || '') + '</p>' +
      '<div class="kl-row"><a class="kl-btn primary" href="https://klinkai.shop/#/credits" target="_blank" rel="noopener">Nạp ngay →</a>' +
      '<a class="kl-btn" href="https://klinkai.shop/#/credits" target="_blank" rel="noopener">Mã quà tặng / Lịch sử / Chuyển năng lượng</a></div></div>' +
      '<div class="kl-side-card"><h3>Tôi · Cài đặt</h3><div class="kl-menu-list">' +
      '<button type="button" data-goto="results">Kết quả của tôi</button>' +
      '<button type="button" data-goto="prices">Bảng giá 79 model · So sánh model</button>' +
      '<a href="https://klinkai.shop/" target="_blank" rel="noopener">Giới thiệu bạn bè nhận năng lượng</a>' +
      '<a href="https://klinkai.shop/api-docs/" target="_blank" rel="noopener">Tài liệu API</a>' +
      '<a href="https://klinkai.shop/" target="_blank" rel="noopener">Hỗ trợ / Cộng đồng (Zalo)</a>' +
      '<a href="https://klinkai.shop/" target="_blank" rel="noopener">Chính sách & điều khoản · Bảo mật</a>' +
      '</div><p class="kl-muted">Cài đặt trên web: mật khẩu tài khoản Google, thiết bị đang đăng nhập, model mặc định trang Tạo, tạo/quản lý API Key (tối đa 5 key). ' +
      'Năng lượng job thành công không hoàn; job lỗi hệ thống hoàn tự động.</p></div>';
  }

  function render(force) {
    if (!root) return;
    // v2.0.21: dang xem video mau thi khong dung lai trang (mat video + nhay cuon),
    // chi cap nhat so du tai cho.
    if (watching && !force && root.querySelector('.kl-watch video')) {
      const bal = root.querySelector('.kl-balance');
      if (bal) bal.innerHTML = '⚡ ' + fmt(state && state.credits ? state.credits.balance : null) + vnd(state && state.credits ? state.credits.balance : null) + ' ＋';
      return;
    }
    // Dang phat video/audio preview trong o: khong dung lai trang (mat hinh),
    // chi cap nhat so du tai cho nhu khi xem mau.
    const playingPreview = !force && [...root.querySelectorAll('.kl-file-preview video, .kl-file-preview audio')]
      .some((el) => !el.paused && !el.ended);
    if (playingPreview) {
      const bal = root.querySelector('.kl-balance');
      if (bal) bal.innerHTML = '⚡ ' + fmt(state && state.credits ? state.credits.balance : null) + vnd(state && state.credits ? state.credits.balance : null) + ' ＋';
      return;
    }
    const previewTimes = {};
    root.querySelectorAll('[data-preview-idx]').forEach((el) => {
      if (el.currentTime > 0) previewTimes[el.dataset.previewIdx] = el.currentTime;
    });
    if (root.querySelector('.kl-main')) readForm();
    const active = document.activeElement;
    const activeId = active && root.contains(active) ? active.id : '';
    const selStart = active && active.selectionStart;
    const mainEl = root.querySelector('.kl-main');
    const scrollTop = mainEl ? mainEl.scrollTop : 0;
    const scrollLeft = mainEl ? mainEl.scrollLeft : 0;
    const main = page === 'prices' ? pricesHtml() : page === 'home' ? homeHtml() : page === 'explore' ? exploreHtml()
      : page === 'create' ? createHtml() : page === 'results' ? resultsHtml() : meHtml();
    const html = '<div class="kl-app">' + sidebar() +
      '<main class="kl-main">' + topbar() + main + '<div id="kl-toast"></div></main></div>';
    if (!force && html === lastHtml && mainEl) return; // du lieu khong doi: khong dung lai
    lastHtml = html;
    root.innerHTML = html;
    bind();
    root.querySelectorAll('[data-preview-idx]').forEach((el) => {
      const t = previewTimes[el.dataset.previewIdx];
      if (t) { try { el.currentTime = t; } catch (_) {} }
    });
    const newMain = root.querySelector('.kl-main');
    if (newMain) { newMain.scrollTop = scrollTop; newMain.scrollLeft = scrollLeft; }
    if (activeId) {
      const el = root.querySelector('#' + CSS.escape(activeId));
      if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(selStart, selStart); } catch (_) {} }
    }
  }
  function toast(msg) {
    const el = root && root.querySelector('#kl-toast');
    if (el) { el.textContent = msg; el.style.display = 'block'; }
  }
  function readForm() {
    const q = (s) => root.querySelector(s);
    if (q('#kl-prompt')) form.prompt = q('#kl-prompt').value;
    if (q('#kl-name')) form.name = q('#kl-name').value;
    if (q('#kl-tiktok')) form.tiktokUrl = q('#kl-tiktok').value;
    if (q('#kl-home-prompt')) form.prompt = q('#kl-home-prompt').value;
    if (q('#kl-count')) form.count = Math.max(1, Math.min(maxCountOf(profile()), Number(q('#kl-count').value) || 1));
    if (q('#kl-price-search')) form.priceSearch = q('#kl-price-search').value;
    root.querySelectorAll('[data-opt]').forEach((el) => {
      let v = el.value;
      if (v === 'true') v = true; else if (v === 'false') v = false;
      else if (/^\d+$/.test(v)) v = Number(v);
      form.options[el.dataset.opt] = v;
    });
  }
  function stopTiktokTimer() { if (tiktokTimer) clearInterval(tiktokTimer); tiktokTimer = null; }
  async function fetchTiktokPreview(rawUrl) {
    const url = String(rawUrl || '').trim();
    if (!url) {
      tiktokState = { status: 'error', url: '', startedAt: 0,
        message: 'Chưa có link TikTok nào trong ô.',
        hint: 'Dán link video TikTok (vt.tiktok.com hoặc www.tiktok.com/@.../video/...) rồi bấm Lấy video.' };
      render(true); return;
    }
    if (tiktokState.status === 'loading' && tiktokState.url === url) return;
    if (tiktokState.status === 'ok' && tiktokState.url === url &&
        files.some((f) => f.source === 'tiktok')) return;
    form.tiktokUrl = url;
    tiktokState = { status: 'loading', url, hint: '', startedAt: Date.now(),
      message: 'Đang lấy video TikTok về ô video mẫu… (0 giây)' };
    render(true);
    stopTiktokTimer();
    tiktokTimer = setInterval(() => {
      const el = root && root.querySelector('#kl-tiktok-status-text');
      if (!el || tiktokState.status !== 'loading') return stopTiktokTimer();
      el.textContent = 'Đang lấy video TikTok về ô video mẫu… (' +
        Math.round((Date.now() - tiktokState.startedAt) / 1000) + ' giây)';
    }, 500);
    try {
      const d = await api('/api/klinkai/tiktok-preview',
        { method: 'POST', body: JSON.stringify({ url }) });
      if (!d || !d.dataUrl) throw new Error('App chưa nhận được file video từ link này.');
      const p = profile();
      const slot = slotsFor(p).find((s) => s.kind === 'video') ||
        { slot: 'video', kind: 'video', multiple: false };
      // Slot 1 video: thay video cu; slot nhieu video: thay video TikTok cu.
      files = files.filter((f) => {
        const drop = f.slot === slot.slot && (!slot.multiple || f.source === 'tiktok');
        if (drop) dropPreview(f);
        return !drop;
      });
      const entry = { slot: slot.slot, kind: 'video', name: d.name || 'tiktok-mau.mp4',
        mime: d.mime || 'video/mp4', dataUrl: d.dataUrl, size: d.size || 0,
        source: 'tiktok', sourceUrl: url, finalUrl: d.finalUrl || '' };
      files.push(entry);
      tiktokState = { status: 'ok', url, hint: '', startedAt: 0,
        message: 'Đã tải về ô video mẫu: ' + entry.name +
          (fmtSize(entry) ? ' (' + fmtSize(entry) + ')' : '') +
          ' — xem/phát ngay ở ô video mẫu phía trên. Ấn Tạo sẽ dùng file này, không tải lại.' };
    } catch (e) {
      tiktokState = { status: 'error', url, startedAt: 0,
        message: e.message || 'Không lấy được video TikTok.',
        hint: (e.data && e.data.hint) ||
          'Thử copy link đầy đủ dạng https://www.tiktok.com/@ten/video/... rồi dán lại; ' +
          'hoặc tải video về máy rồi bấm "Thêm video mẫu" để tải file lên.' };
    } finally {
      stopTiktokTimer();
      render(true);
    }
  }
  function bind() {
    root.querySelectorAll('[data-goto]').forEach((b) => b.onclick = () => { readForm(); page = b.dataset.goto; watching = false; render(true); });
    root.querySelectorAll('[data-notify]').forEach((b) => b.onclick = () => toast('Thông báo: chưa có thông báo mới từ Klinkai.'));
    root.querySelectorAll('[data-hero]').forEach((b) => b.onclick = () => { heroSlide = (heroSlide + Number(b.dataset.hero) + 3) % 3; render(); });
    root.querySelectorAll('[data-brand]').forEach((b) => b.onclick = () => {
      const name = b.dataset.brand.toLowerCase();
      const profiles = (state && state.profiles) || [];
      const hit = profiles.find((x) => String(x.label || x.id).toLowerCase().includes(name)) ||
        (name === 'kling' ? profiles.find((x) => /kling/i.test(x.id + x.label)) : null);
      if (hit) { selectedId = hit.id; mode = hit.studio ? hit.studio.defaultMode || '' : ''; resetOptions(hit); createTab = 'video'; page = 'create'; render(); }
      else toast('Model ' + b.dataset.brand + ' chưa có trong capabilities của tài khoản API — xem trên web Klinkai hoặc dán key ở mục Tôi.');
    });
    root.querySelectorAll('[data-explore-tab]').forEach((b) => b.onclick = () => { exploreTab = b.dataset.exploreTab; render(); if (exploreTab === 'share') loadTemplates(); });
    root.querySelectorAll('[data-tpl-sort]').forEach((b) => b.onclick = () => { tplSort = b.dataset.tplSort; loadTemplates(); });
    root.querySelectorAll('[data-create-tab]').forEach((b) => b.onclick = () => {
      readForm(); createTab = b.dataset.createTab;
      if (createTab === 'vip') {
        const vip = ((state && state.profiles) || []).find((x) => x.id === 'motion-vip');
        if (vip) { selectedId = vip.id; mode = vip.studio ? vip.studio.defaultMode || '' : ''; resetOptions(vip); }
      }
      render();
    });
    root.querySelectorAll('[data-result-filter]').forEach((b) => b.onclick = () => { resultFilter = b.dataset.resultFilter; render(); });
    const rs = root.querySelector('#kl-result-search');
    if (rs) rs.oninput = () => { resultSearch = rs.value; const pos = rs.selectionStart; render();
      const el = root.querySelector('#kl-result-search'); if (el) { el.focus(); el.setSelectionRange(pos, pos); } };
    const ps = root.querySelector('#kl-price-search');
    if (ps) ps.oninput = () => { form.priceSearch = ps.value; const pos = ps.selectionStart; render();
      const el = root.querySelector('#kl-price-search'); if (el) { el.focus(); el.setSelectionRange(pos, pos); } };
    const cnt = root.querySelector('#kl-count');
    if (cnt) cnt.onchange = () => { readForm(); render(); };
    root.querySelectorAll('[data-opt]').forEach((el) => el.onchange = () => { readForm(); render(); });
    root.querySelectorAll('[data-page]').forEach((b) => b.onclick = () => {
      readForm(); page = b.dataset.page; if (page === 'explore') exploreTab = 'share'; watching = false; render(true);
      if (page === 'explore' || page === 'home') loadTemplates();
    });
    const shareReload = root.querySelector('#kl-share-reload'); if (shareReload) shareReload.onclick = () => loadTemplates();
    root.querySelectorAll('[data-cat]').forEach((b) => b.onclick = () => { category = b.dataset.cat; render(); loadTemplates(); });
    root.querySelectorAll('[data-create]').forEach((b) => b.onclick = () => {
      selectedId = b.dataset.create; const p = profile();
      mode = p && p.studio ? p.studio.defaultMode || '' : '';
      template = null; files.forEach(dropPreview); files = []; resetOptions(p); tiktokState = { status: 'idle', message: '', hint: '', url: '', startedAt: 0 }; page = 'create'; watching = false; render(true);
    });
    const tplModel = root.querySelector('#kl-tpl-model');
    if (tplModel) tplModel.onchange = () => { selectedId = tplModel.value; const p = profile(); mode = p && p.studio ? p.studio.defaultMode || '' : ''; loadTemplates(); };
    root.querySelectorAll('[data-watch]').forEach((b) => b.onclick = () => {
      const t = templates.find((x) => x.id === b.dataset.watch);
      const qs = '?profileId=' + encodeURIComponent((t && t.profileId) || selectedId);
      watching = true;
      const host = root.querySelector('#kl-watch') || root.querySelector('#kl-trending');
      if (host) host.innerHTML = '<div class="kl-watch"><b>' + esc(t ? t.title : 'Mẫu') + '</b>' +
        '<video controls autoplay src="/api/klinkai/templates/' + esc(b.dataset.watch) + '/video' + qs + '"></video>' +
        (t && t.hasResult ? '<video controls src="/api/klinkai/templates/' + esc(b.dataset.watch) + '/result' + qs + '"></video>' : '') +
        '</div>';
    });
    root.querySelectorAll('[data-use-tpl]').forEach((b) => b.onclick = () => {
      template = templates.find((x) => x.id === b.dataset.useTpl) || { id: b.dataset.useTpl };
      if (template.profileId) selectedId = template.profileId;
      if (template.prompt) form.prompt = template.prompt;
      page = 'create'; render();
    });
    const homeGo = root.querySelector('#kl-home-go');
    if (homeGo) homeGo.onclick = () => { readForm(); page = 'create'; render(); };
    const readPicked = async (inp) => {
      const picked = [];
      for (const f of inp.files) {
        const dataUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
        picked.push({ slot: inp.dataset.slot, kind: inp.dataset.kind, name: f.name,
          mime: f.type, dataUrl, size: f.size, source: 'upload' });
      }
      return picked;
    };
    root.querySelectorAll('input[type=file][data-slot]:not([data-replace-file])').forEach((inp) => inp.onchange = async () => {
      const picked = await readPicked(inp);
      if (!picked.length) return;
      if (!inp.dataset.multiple) { // slot 1 file: chon moi la thay file cu
        files = files.filter((f) => { const drop = f.slot === inp.dataset.slot; if (drop) dropPreview(f); return !drop; });
        if (inp.dataset.kind === 'video' && tiktokState.status === 'ok')
          tiktokState = { status: 'idle', message: '', hint: '', url: '', startedAt: 0 };
      }
      files.push(...picked);
      readForm(); render(true);
    });
    root.querySelectorAll('input[type=file][data-replace-file]').forEach((inp) => inp.onchange = async () => {
      const picked = await readPicked(inp);
      const idx = Number(inp.dataset.replaceFile);
      if (!picked.length || !files[idx]) return;
      const wasTiktok = files[idx].source === 'tiktok';
      dropPreview(files[idx]);
      files[idx] = picked[0];
      if (wasTiktok) tiktokState = { status: 'idle', message: '', hint: '', url: '', startedAt: 0 };
      readForm(); render(true);
    });
    root.querySelectorAll('[data-del-file]').forEach((b) => b.onclick = () => {
      const idx = Number(b.dataset.delFile);
      const gone = files[idx];
      if (!gone) return;
      dropPreview(gone);
      files.splice(idx, 1);
      if (gone.source === 'tiktok')
        tiktokState = { status: 'idle', url: '', startedAt: 0, hint: '',
          message: '' };
      readForm(); render(true);
      if (gone.source === 'tiktok')
        toast('Đã xóa video TikTok khỏi ô video mẫu. Link vẫn còn — bấm Lấy video để tải lại.');
    });
    const clearFiles = root.querySelector('#kl-clear-files');
    if (clearFiles) clearFiles.onclick = () => {
      files.forEach(dropPreview); files = [];
      tiktokState = { status: 'idle', message: '', hint: '', url: '', startedAt: 0 };
      readForm(); render(true);
    };
    const ttInput = root.querySelector('#kl-tiktok');
    const ttFetch = root.querySelector('#kl-tiktok-fetch');
    if (ttFetch) ttFetch.onclick = () => { readForm(); fetchTiktokPreview(form.tiktokUrl); };
    if (ttInput) {
      ttInput.addEventListener('paste', () => setTimeout(() => {
        form.tiktokUrl = ttInput.value; fetchTiktokPreview(ttInput.value);
      }, 60));
      ttInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); form.tiktokUrl = ttInput.value; fetchTiktokPreview(ttInput.value); }
      });
      ttInput.addEventListener('change', () => {
        if (/tiktok\.com\//i.test(ttInput.value) && ttInput.value.trim() !== tiktokState.url)
          fetchTiktokPreview(ttInput.value);
      });
    }
    const clearTpl = root.querySelector('#kl-clear-tpl');
    if (clearTpl) clearTpl.onclick = () => { template = null; readForm(); render(); };
    const modeSel = root.querySelector('#kl-mode');
    if (modeSel) modeSel.onchange = () => { readForm(); mode = modeSel.value; form.options = { mode }; render(); };
    const change = root.querySelector('#kl-change-model');
    if (change) change.onclick = () => {
      readForm();
      const host = root.querySelector('#kl-model-dialog');
      host.innerHTML = modelDialogHtml();
      host.querySelector('#kl-dialog-close').onclick = () => { host.innerHTML = ''; };
      host.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => {
        selectedId = b.dataset.pick; const p = profile();
        mode = p && p.studio ? p.studio.defaultMode || '' : '';
        template = null; files.forEach(dropPreview); files = []; resetOptions(p); tiktokState = { status: 'idle', message: '', hint: '', url: '', startedAt: 0 }; render();
      });
    };
    const create = root.querySelector('#kl-create');
    if (create) create.onclick = async () => {
      readForm(); const p = profile();
      if (tiktokState.status === 'loading') {
        toast('Đang lấy video TikTok về ô video mẫu — chờ lấy xong rồi ấn Tạo nhé.'); return;
      }
      const hasTiktokFile = files.some((f) => f.source === 'tiktok');
      const body = { profileId: p.id, prompt: form.prompt, name: form.name,
        // Da co file preview tu link: gui file, khong gui link nua (tranh tai trung).
        // Chua lay preview ma con link: backend van tai nhu cu (fallback).
        tiktokUrl: hasTiktokFile ? '' : form.tiktokUrl,
        templateId: template ? template.id : undefined,
        options: { ...form.options, ...(mode ? { mode } : {}) },
        files: files.map((f) => ({ slot: f.slot, kind: f.kind, name: f.name, mime: f.mime, dataUrl: f.dataUrl })),
        count: Math.max(1, Math.min(maxCountOf(p), form.count || 1)) };
      try {
        let out;
        try { out = await api('/api/klinkai/create', { method: 'POST', body: JSON.stringify(body) }); }
        catch (e) {
          if (!e.data || !e.data.needConfirmEnergy) throw e;
          const est = e.data.estimate || {};
          const ok = await askConfirm('Tạo <b>' + (est.count || 1) + ' video</b> <b>' + esc(est.modelLabel || p.label || p.id) + '</b>' +
            ((est.count || 1) > 1 ? ' (⚡ ' + fmt(est.unitEnergy) + '/video)' : '') + ' tốn tổng <b>⚡ ' +
             fmt(est.costEnergy) + '</b>' + vnd(est.costEnergy) + ' năng lượng. Số dư hiện tại: ⚡ ' + fmt(est.balance) + vnd(est.balance) +
            (est.free ? '<br>Model này dùng được lượt miễn phí nếu tài khoản còn lượt.' : '') +
            '<br>Năng lượng chỉ trừ khi video xong; video lỗi không mất năng lượng.');
          if (!ok) return;
          out = await api('/api/klinkai/create', { method: 'POST',
            body: JSON.stringify({ ...body, confirmEnergy: true, expectedEnergy: est.costEnergy }) });
        }
        files.forEach(dropPreview); files = []; template = null; page = 'results';
        form.tiktokUrl = '';
        tiktokState = { status: 'idle', message: '', hint: '', url: '', startedAt: 0 };
        await load(true); toast('Đã gửi tạo video Klinkai, đang chờ kết quả…');
      } catch (e) { toast(e.message); }
    };
    root.querySelectorAll('[data-job]').forEach((b) => b.onclick = async () => {
      try {
        await api('/api/klinkai/jobs/' + encodeURIComponent(b.dataset.id) + '/' + b.dataset.job,
          { method: 'POST', body: '{}' });
        await load(true);
      } catch (e) { toast(e.message); }
    });
    const saveKey = root.querySelector('#kl-save-key');
    if (saveKey) saveKey.onclick = async () => {
      try {
        state = await api('/api/klinkai/key', { method: 'POST',
          body: JSON.stringify({ apiKey: root.querySelector('#kl-key').value }) });
        if (!selectedId && state.profiles.length) selectedId = state.defaultProfileId || state.profiles[0].id;
        render(); toast(state.error ? 'Đã lưu key nhưng chưa kiểm tra được: ' + state.error : 'Đã lưu key, kết nối Klinkai thành công.');
        loadTemplates();
      } catch (e) { toast(e.message); }
    };
    const delKey = root.querySelector('#kl-del-key');
    if (delKey) delKey.onclick = async () => { state = await api('/api/klinkai/key', { method: 'DELETE' }); render(); };
    const refresh = root.querySelector('#kl-refresh');
    if (refresh) refresh.onclick = () => load(true);
  }

  window.__openKlinkai = function (body) {
    root = body; body.classList.add('dbody-klinkai');
    render(); load(false).then(() => loadTemplates());
    startTimers();
  };
  window.__refreshKlinkai = function () { load(false); startTimers(); };
})();
