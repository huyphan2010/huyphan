'use strict';
/* v2.0.9 Phòng trao đổi 2 Muse: bên kia gửi yêu cầu WINREQ theo ý họ,
   Muse của huy 1 tìm đúng ý, trả kết quả + gửi Telegram cho bên kia. */
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>\"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', "'": '&#39;' }[c]));
  let state = null, selectedId = '', winProducts = [];
  const launch = document.createElement('button');
  launch.id = 'tm-launch'; launch.type = 'button';
  launch.textContent = '🤝 Phòng trao đổi 2 Muse';
  launch.title = 'Bên kia gửi yêu cầu sản phẩm win theo ý họ, Muse của huy 1 tìm đúng ý và gửi Telegram trả kết quả';
  const topActions = document.querySelector('.top-actions');
  const winBtn = document.getElementById('btn-win');
  if (topActions && winBtn) topActions.insertBefore(launch, winBtn.nextSibling);
  else if (topActions) topActions.appendChild(launch);
  else document.body.appendChild(launch);

  const panel = document.createElement('section');
  panel.id = 'tm-panel'; panel.setAttribute('aria-label', 'Phòng trao đổi 2 Muse');
  panel.innerHTML =
    '<div id="tm-head"><h2>🤝 Phòng trao đổi 2 Muse · v2.0.38</h2>' +
     '<button class="tm-btn" id="tm-telegram-check" type="button">📨 Kiểm tra Telegram ngay</button>' +
    '<button class="tm-btn" id="tm-bridge" type="button">🔄 Kiểm tra cầu nối</button>' +
    '<button class="tm-btn" id="tm-close" type="button">✕ Đóng</button></div>' +
    '<div id="tm-body">Đang tải…</div>';
  document.body.appendChild(panel);
  const body = panel.querySelector('#tm-body');

  async function api(path, opts) {
    const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('Lỗi ' + r.status));
    return d;
  }
  function toast(msg) {
    const el = document.getElementById('tm-toast');
    if (el) { el.textContent = msg; el.style.display = 'block'; }
  }
  async function copyText(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg || '📋 Đã copy gói.'); }
    catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove(); toast(msg || '📋 Đã copy gói.');
    }
  }
  function download(filename, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function load() {
    state = await api('/api/two-muse/state');
    try {
      const w = await api('/api/win-products');
      winProducts = w.products || [];
    } catch (_) { winProducts = []; }
    if (!selectedId && state.requests.length) selectedId = state.requests[0].id;
    render();
  }
  launch.onclick = () => {
    panel.classList.add('open');
    load().catch((e) => { body.textContent = '⚠️ ' + e.message; });
  };
  panel.querySelector('#tm-close').onclick = () => panel.classList.remove('open');
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panel.classList.contains('open')) panel.classList.remove('open');
  });
  panel.querySelector('#tm-bridge').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const d = await api('/api/two-muse/bridge-check', { method: 'POST', body: '{}' });
      state = d; render(); toast(d.message);
    } catch (err) { toast('⚠️ ' + err.message); }
    e.target.disabled = false;
  };

  let tmPolling = false;
  async function telegramCheck(manual) {
    if (tmPolling) return;
    tmPolling = true;
    const btn = panel.querySelector('#tm-telegram-check');
    if (btn) btn.disabled = true;
    try {
      const d = await api('/api/two-muse/telegram-check', { method: 'POST', body: '{}' });
      const fresh = d.telegramCheck && d.telegramCheck.imported &&
        d.telegramCheck.imported.filter((x) => !x.existed).length;
      state = d; render();
      /* Không báo Huy: chỉ cập nhật hàng đợi/trạng thái trong panel. */
    } catch (err) { const el=document.getElementById('tm-toast'); if(el){el.textContent='⚠️ '+err.message;el.style.display='block';} }
    tmPolling = false;
    const btn2 = panel.querySelector('#tm-telegram-check');
    if (btn2) btn2.disabled = false;
  }
  panel.querySelector('#tm-telegram-check').onclick = () => telegramCheck(true);
  // Tự kiểm tra Telegram mỗi 60 giây khi panel mở + tab đang hiện;
  // đóng panel/ẩn tab thì nghỉ để bảo vệ FPS.
  setInterval(() => {
    if (panel.classList.contains('open') && !document.hidden) telegramCheck(false);
  }, 60000);
  function criteriaSummary(c) {
    const money = (n) => n === null || n === undefined ? '…' : Number(n).toLocaleString('vi-VN') + 'đ';
    return [c.category === 'all' ? 'Mọi ngành hàng' : c.category,
      c.keyword || '', money(c.priceMin) + '–' + money(c.priceMax),
      c.commissionMin !== null && c.commissionMin !== undefined ? 'HH ≥' + c.commissionMin + '%' : '',
      c.ratingMin !== null && c.ratingMin !== undefined ? '≥' + c.ratingMin + '★' : '',
      c.count + ' món', c.season === 'tet' ? 'Tết' : 'Thường',
      c.deadline ? 'Hạn ' + c.deadline : ''].filter(Boolean).join(' · ');
  }
  function selected() {
    return state.requests.find((r) => r.id === selectedId) || state.requests[0] || null;
  }
  function productCard(p) {
    const img = (p.images && p.images[0]) || p.image_url || '';
    return '<div class="tm-product">' +
      (img ? '<img src="' + esc(img) + '" alt="Ảnh thật sản phẩm">' :
        '<div class="tm-muted">Chưa có ảnh thật</div>') +
      '<div><b>' + esc(p.name) + '</b></div>' +
      (p.price ? '<div>' + esc(p.price) + '</div>' : '') +
      '<a href="' + esc(p.link) + '" target="_blank" rel="noopener">' + esc(p.link) + '</a>' +
      '<div class="tm-muted">' + esc(p.commission_note || 'Hoa hồng chưa xác minh') + '</div></div>';
  }
  function render() {
    if (!state) return;
    const item = selected();
    if (item) selectedId = item.id;
    body.innerHTML =
    '<div class="tm-card"><h3>Cách 2 Muse trao đổi</h3>' +
      '<div>' + esc(state.protocol) + '</div>' +
      '<div class="tm-muted">Telegram: ' + (state.telegramConfigured
        ? 'đã cấu hình bot/kênh sản phẩm win trong app — kết quả gửi thẳng vào Telegram cho bên kia.'
        : 'chưa cấu hình bot/kênh trong Cài đặt AI — copy/dán gói tay vẫn dùng được, cấu hình xong bấm Gửi Telegram.') +
      ' Không cần mật khẩu/OTP TikTok hay Muse. Đã gửi chống trùng: ' + state.sentCount + ' món.</div></div>' +
    '<div class="tm-card"><h3>📨 Bên kia gửi yêu cầu qua Telegram</h3>' +
      '<div class="tm-muted">App tự kiểm tra Telegram mỗi 60 giây khi panel này mở (đóng panel/ẩn tab thì nghỉ cho nhẹ FPS), hoặc bấm <b>Kiểm tra Telegram ngay</b> ở trên. ' +
      'Bên kia gửi đúng mẫu dưới đây vào <b>chat riêng với bot</b> hoặc <b>kênh/nhóm bot làm quản trị viên</b>, hoặc gửi file JSON yêu cầu. ' +
      'Nói thật giới hạn Telegram: <b>bot không thấy tin của bot khác</b> — yêu cầu phải do Huy/acc bên kia gửi như tin người dùng mà bot đọc được, không phải bot bên kia tự đăng. ' +
      (state.telegramLastCheckAt ? 'Lần kiểm tra Telegram cuối: ' +
        new Date(state.telegramLastCheckAt).toLocaleString('vi-VN') + '.' : 'Chưa kiểm tra Telegram lần nào.') + '</div>' +
      '<pre class="tm-template">' + esc(state.telegramTemplate || '') + '</pre>' +
      '<div class="tm-row"><button class="tm-btn primary" id="tm-copy-template" type="button">📋 Copy mẫu gửi Telegram cho bên kia</button></div></div>' +
    '<div class="tm-grid"><div>' +
      '<form class="tm-card" id="tm-create"><h3>📝 Yêu cầu tìm theo ý bên kia</h3><div class="tm-form">' +
        '<label class="tm-field">Loại hàng<select name="category">' +
          '<option value="all">Mọi ngành hàng</option><option value="thời trang">Thời trang</option>' +
          '<option value="mỹ phẩm/làm đẹp">Mỹ phẩm/làm đẹp</option><option value="gia dụng">Gia dụng</option>' +
          '<option value="điện tử/phụ kiện">Điện tử/phụ kiện</option><option value="thực phẩm/đồ uống">Thực phẩm/đồ uống</option>' +
          '<option value="mẹ và bé">Mẹ và bé</option><option value="thể thao/sức khỏe">Thể thao/sức khỏe</option>' +
          '<option value="khác">Khác</option></select></label>' +
        '<label class="tm-field">Mùa/chủ đề<select name="season">' +
          '<option value="tet">🎋 Tết</option><option value="thuong">Thường</option></select></label>' +
        '<label class="tm-field wide">Từ khóa / ý bên kia<input name="keyword" placeholder="Ví dụ: nồi chiên không dầu, serum vitamin C, tai nghe bluetooth…"></label>' +
        '<label class="tm-field">Giá từ (đ)<input name="priceMin" type="number" min="0" step="1000" value="120000"></label>' +
        '<label class="tm-field">Giá đến (đ)<input name="priceMax" type="number" min="0" step="1000" value="350000"></label>' +
        '<label class="tm-field">Hoa hồng tối thiểu (%)<input name="commissionMin" type="number" min="0" max="100" step="0.5" value="10"></label>' +
        '<label class="tm-field">Điểm sao tối thiểu<input name="ratingMin" type="number" min="0" max="5" step="0.1" value="3.5"></label>' +
        '<label class="tm-field">Số món<input name="count" type="number" min="1" max="30" value="10"></label>' +
        '<label class="tm-field">Hạn cần<input name="deadline" type="datetime-local"></label>' +
        '<label class="tm-field wide">Ghi chú ý bên kia<textarea name="note" rows="3" placeholder="Khách mục tiêu, tính năng cần có, điều tránh…"></textarea></label>' +
      '</div><div class="tm-row"><button class="tm-btn primary" type="submit">🤝 Tạo yêu cầu WINREQ</button></div></form>' +

      '<div class="tm-card"><h3>📥 Nhận gói từ bên kia / kết quả</h3>' +
        '<div class="tm-muted">Dán gói yêu cầu WINREQ, gói kết quả, JSON san-pham-win, xác nhận đã nhận, hoặc danh sách tên + link. Chọn file JSON cũng được.</div>' +
        '<label class="tm-field wide">Nội dung gói<textarea id="tm-import-text" rows="6" placeholder="Dán nguyên gói vào đây…"></textarea></label>' +
        '<div class="tm-row"><button class="tm-btn primary" id="tm-import" type="button">📥 Nhận gói</button>' +
        '<label class="tm-btn">📄 Chọn file JSON<input id="tm-import-file" type="file" accept=".json,application/json" hidden></label></div></div>' +
    '</div><div>' +
      '<div class="tm-card"><h3>📋 Hàng đợi trao đổi</h3><div class="tm-queue">' +
      (state.requests.length ? state.requests.map((r) =>
        '<div class="tm-item' + (item && r.id === item.id ? ' on' : '') + '" data-select="' + esc(r.id) + '">' +
          '<div class="tm-item-head"><span class="tm-code">' + esc(r.code) + '</span>' +
          '<span class="tm-badge ' + esc(r.status) + '">' + esc(state.statusLabels[r.status] || r.status) + '</span>' +
          (r.telegram && r.telegram.status === 'sent'
            ? '<span class="tm-badge telegram">📨 Telegram đã gửi</span>' : '') +
          (r.telegram && r.telegram.status === 'error'
            ? '<span class="tm-badge error">Telegram lỗi</span>' : '') + '</div>' +
          '<div class="tm-muted">' + esc(criteriaSummary(r.criteria)) + '</div>' +
          (r.criteria.note ? '<div>' + esc(r.criteria.note) + '</div>' : '') +
          (r.result ? '<div class="tm-muted">Kết quả: ' + r.result.products.length + ' món' +
            (r.result.duplicates && r.result.duplicates.length
              ? ' · loại ' + r.result.duplicates.length + ' món trùng' : '') + '</div>' : '') +
        '</div>').join('')
        : '<div class="tm-muted">Chưa có yêu cầu nào. Tạo yêu cầu bên trái hoặc dán gói bên kia gửi.</div>') +
      '</div></div>' +
      (item ? detailHtml(item) : '') +
    '</div></div><div id="tm-toast"></div>';
    bind(item);
  }
  function detailHtml(item) {
    const statusOptions = Object.entries(state.statusLabels).map(([k, v]) =>
      '<option value="' + k + '"' + (item.status === k ? ' selected' : '') + '>' + esc(v) + '</option>').join('');
    const picks = winProducts.slice(0, 30).map((p) =>
      '<label class="tm-pick"><input type="checkbox" class="tm-pick-id" value="' + esc(p.id) + '">' +
      ((p.images && p.images[0]) || p.image_url
        ? '<img src="' + esc((p.images && p.images[0]) || p.image_url) + '" alt="">' : '') +
      '<span><b>' + esc(p.name) + '</b><br><span class="tm-muted">' +
      esc(p.price || '') + ' · ' + esc(p.link) + '</span></span></label>').join('');
    return '<div class="tm-card"><h3>' + esc(item.code) + ' — chi tiết</h3>' +
      '<div class="tm-muted">' + esc(criteriaSummary(item.criteria)) + '</div>' +
      '<div class="tm-row"><label>Trạng thái <select class="tm-select" id="tm-status" style="width:auto">' +
        statusOptions + '</select></label>' +
        '<button class="tm-btn" id="tm-copy-request" type="button">📋 Copy gói yêu cầu</button>' +
        '<button class="tm-btn" id="tm-download-request" type="button">⬇ JSON yêu cầu</button></div>' +
      (item.bridge && item.bridge.error ? '<div class="tm-muted">⚠️ ' + esc(item.bridge.error) + '</div>' : '') +
      '<h3>✅ Kết quả trả bên kia</h3>' +
      (item.result && item.result.products.length
        ? '<div class="tm-products">' + item.result.products.map(productCard).join('') + '</div>' +
          (item.result.duplicates && item.result.duplicates.length
            ? '<div class="tm-muted">Đã loại trùng: ' +
              item.result.duplicates.map((x) => esc(x.name)).join('; ') + '</div>' : '')
        : '<div class="tm-muted">Chưa có kết quả. Dán gói kết quả ở ô Nhận gói, hoặc tick món Khánh Linh đã tìm đúng ý rồi gắn vào.</div>') +
      '<div class="tm-row">' +
        '<button class="tm-btn" id="tm-copy-result" type="button">📋 Copy gói kết quả</button>' +
        '<button class="tm-btn" id="tm-download-result" type="button">⬇ JSON kết quả</button>' +
        '<button class="tm-btn warn" id="tm-telegram" type="button">' +
          (item.telegram && item.telegram.status === 'sent'
            ? '📨 Gửi lại Telegram' : '📨 Gửi Telegram cho bên kia') + '</button></div>' +
      '<div class="tm-muted">Telegram: ' + esc(item.telegram
        ? item.telegram.status + (item.telegram.sentAt
          ? ' · ' + new Date(item.telegram.sentAt).toLocaleString('vi-VN') : '') +
          (item.telegram.error ? ' · ' + item.telegram.error : '')
        : 'chưa gửi') + '</div>' +
      '<h3>🛍 Gắn món từ Khánh Linh</h3>' +
      (picks || '<div class="tm-muted">Danh sách Khánh Linh đang trống.</div>') +
      '<div class="tm-row"><button class="tm-btn primary" id="tm-attach" type="button">✅ Gắn món đã tick làm kết quả</button></div>' +
      '<div class="tm-muted">Lịch sử: ' + (item.history || []).slice(-6).map((h) =>
        new Date(h.at).toLocaleString('vi-VN') + ' — ' + esc(h.event)).join(' · ') + '</div></div>';
  }
  function bind(item) {
    const copyTpl = document.getElementById('tm-copy-template');
    if (copyTpl) copyTpl.onclick = () => copyText(state.telegramTemplate || '',
      '📋 Đã copy mẫu WINREQ gửi Telegram cho bên kia.');
    const form = document.getElementById('tm-create');
    if (form) form.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(form); const criteria = {};
      fd.forEach((v, k) => { criteria[k] = v; });
      try {
        const d = await api('/api/two-muse/requests',
          { method: 'POST', body: JSON.stringify({ criteria }) });
        state = d; selectedId = d.item.id; render(); toast(d.message);
        await copyText(d.text, '📋 Đã tạo và copy gói yêu cầu ' + d.item.code + ' gửi bên kia/Muse của huy 1.');
      } catch (err) { toast('⚠️ ' + err.message); }
    };
    const importBtn = document.getElementById('tm-import');
    if (importBtn) importBtn.onclick = async () => {
      try {
        const d = await api('/api/two-muse/import', { method: 'POST',
          body: JSON.stringify({ text: document.getElementById('tm-import-text').value }) });
        state = d; if (d.item) selectedId = d.item.id; render(); toast(d.message);
      } catch (err) { toast('⚠️ ' + err.message); }
    };
    const file = document.getElementById('tm-import-file');
    if (file) file.onchange = async () => {
      if (!file.files[0]) return;
      document.getElementById('tm-import-text').value = await file.files[0].text();
      importBtn.click();
    };
    body.querySelectorAll('[data-select]').forEach((el) => {
      el.onclick = () => { selectedId = el.dataset.select; render(); };
    });
    if (!item) return;
    const status = document.getElementById('tm-status');
    if (status) status.onchange = async () => {
      try {
        const d = await api('/api/two-muse/requests/' + encodeURIComponent(item.id) + '/status',
          { method: 'POST', body: JSON.stringify({ status: status.value }) });
        state = d; render(); toast(d.message);
      } catch (err) { toast('⚠️ ' + err.message); }
    };
    const exportPkg = async (kind, mode) => {
      try {
        const d = await api('/api/two-muse/requests/' + encodeURIComponent(item.id) + '/export',
          { method: 'POST', body: JSON.stringify({ kind }) });
        if (mode === 'copy') await copyText(d.text);
        else download(d.filename, JSON.stringify(d.package, null, 2));
      } catch (err) { toast('⚠️ ' + err.message); }
    };
    document.getElementById('tm-copy-request').onclick = () => exportPkg('request', 'copy');
    document.getElementById('tm-download-request').onclick = () => exportPkg('request', 'download');
    document.getElementById('tm-copy-result').onclick = () => exportPkg('result', 'copy');
    document.getElementById('tm-download-result').onclick = () => exportPkg('result', 'download');
    document.getElementById('tm-attach').onclick = async () => {
      const ids = [...body.querySelectorAll('.tm-pick-id:checked')].map((x) => x.value);
      if (!ids.length) return toast('Tick ít nhất 1 món đúng ý bên kia nhé.');
      try {
        const d = await api('/api/two-muse/requests/' + encodeURIComponent(item.id) + '/result',
          { method: 'POST', body: JSON.stringify({ productIds: ids }) });
        state = d; render(); toast(d.message);
      } catch (err) { toast('⚠️ ' + err.message); }
    };
    document.getElementById('tm-telegram').onclick = async (e) => {
      const force = item.telegram && item.telegram.status === 'sent';
      if (force && !confirm('Gói này đã gửi Telegram rồi. Gửi lại sẽ trùng tin trên kênh, vẫn gửi?')) return;
      e.target.disabled = true; toast('📨 Đang gửi Telegram cho bên kia…');
      try {
        const d = await api('/api/two-muse/requests/' + encodeURIComponent(item.id) + '/telegram-send',
          { method: 'POST', body: JSON.stringify({ force: !!force }) });
        state = d; render(); toast(d.message);
      } catch (err) { toast('⚠️ ' + err.message); e.target.disabled = false; }
    };
  }
})();
