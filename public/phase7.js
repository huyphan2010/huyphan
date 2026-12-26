'use strict';
/* Phase 7 v2.0.9 UI: chuỗi, lịch, doanh thu, đề xuất, giọng nói, đồng bộ,
   Muse tự duyệt Bảng việc. */
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (+n || 0).toLocaleString('vi-VN') + 'đ';
  let state = null, tab = 'chains';
  const launch = document.createElement('button');
  launch.id = 'p7-launch'; launch.textContent = '🚀 Phase 7 · v2.0.38';
  const panel = document.createElement('section'); panel.id = 'p7-panel';
  panel.innerHTML = '<div id="p7-head"><h2>🚀 Phase 7 · v2.0.38 — tự phối hợp · lịch · doanh thu · đề xuất</h2>' +
    '<button class="p7-btn" id="p7-close">✕ Đóng</button></div><div id="p7-tabs"></div><div id="p7-body">Đang tải…</div>';
  // Quy tắc cứng Huy: không phần tử nào được chồng lên phần tử khác.
  // Nút Phase 7 nằm trong hàng nút topbar (chảy theo layout, tự xuống hàng
  // khi hẹp) thay vì fixed góc dưới phải đè taskbar/clock/nút đỏ.
  const topActions = document.querySelector('.top-actions');
  if (topActions) topActions.insertBefore(launch, topActions.firstChild); else document.body.appendChild(launch);
  document.body.appendChild(panel);
  const body = panel.querySelector('#p7-body'), tabsEl = panel.querySelector('#p7-tabs');
  const TABS = [['chains', '🔗 Chuỗi phối hợp'], ['schedules', '⏰ Lịch tự động'],
    ['revenue', '💰 Doanh thu/đơn'], ['suggestions', '💡 Đề xuất video'],
    ['review', '🧡 Muse tự duyệt'], ['voice', '🎙️ Giọng nói'], ['sync', '🔄 Đồng bộ 2 máy']];
  async function api(path, opts) {
    const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('Lỗi ' + r.status));
    return d;
  }
  async function load() { state = await api('/api/phase7/state'); render(); injectBoardToggle(); }
  launch.onclick = () => { panel.classList.add('open'); load().catch((e) => body.textContent = '⚠️ ' + e.message); };
  panel.querySelector('#p7-close').onclick = () => panel.classList.remove('open');
  function render() {
    tabsEl.innerHTML = TABS.map(([k, l]) =>
      '<button data-tab="' + k + '" class="' + (tab === k ? 'on' : '') + '">' + l + '</button>').join('');
    tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { tab = b.dataset.tab; render(); });
    if (!state) return;
    ({ chains: vChains, schedules: vSchedules, revenue: vRevenue, suggestions: vSuggestions,
       review: vReview, voice: vVoice, sync: vSync }[tab] || vChains)();
  }
  function vChains() {
    body.innerHTML = '<p class="p7-muted">Mỗi bước tạo việc thật trong Bảng việc. Cổng duyệt chi phí, Huy tự tạo video sản phẩm và tự duyệt Shorts vẫn giữ nguyên.</p>' +
      state.templates.map((t) => '<div class="p7-card"><b>' + esc(t.name) + '</b><div class="p7-muted">' +
        t.steps.map((s) => esc(s.label)).join(' → ') + '</div><div class="p7-row">' +
        '<input placeholder="Tên chuỗi (tuỳ chọn)" id="ct-' + t.id + '" style="flex:1">' +
        '<button class="p7-btn" data-start="' + t.id + '">▶ Bắt đầu chuỗi</button></div></div>').join('') +
      state.chains.map((c) => '<div class="p7-card"><b>' + esc(c.title) + '</b> · ' + esc(c.status) +
        c.steps.map((s, i) => '<div>' + (s.status === 'done' ? '✅' : s.status === 'doing' ? '🤖' : s.status === 'cancelled' ? '✖' : '⏳') +
          ' ' + esc(s.label) + ' <span class="p7-muted">(' + esc(s.gate) + ')</span></div>').join('') +
        '<div class="p7-row">' +
        (c.status === 'running' ? '<button class="p7-btn" data-act="complete" data-id="' + c.id + '">✔ Xong bước này, sang bước tiếp</button><button class="p7-btn" data-act="pause" data-id="' + c.id + '">⏸ Tạm dừng</button>' : '') +
        (c.status === 'paused' ? '<button class="p7-btn" data-act="resume" data-id="' + c.id + '">▶ Tiếp tục</button>' : '') +
        (['running', 'paused'].includes(c.status) ? '<button class="p7-btn" data-act="cancel" data-id="' + c.id + '">✖ Hủy chuỗi</button>' : '') +
        '</div></div>').join('');
    body.querySelectorAll('[data-start]').forEach((b) => b.onclick = async () => {
      const d = await api('/api/phase7/chains', { method: 'POST', body: JSON.stringify({
        templateId: b.dataset.start, title: document.getElementById('ct-' + b.dataset.start).value }) });
      state = d.state; render(); });
    body.querySelectorAll('[data-act]').forEach((b) => b.onclick = async () => {
      const d = await api('/api/phase7/chains/' + b.dataset.id + '/action',
        { method: 'POST', body: JSON.stringify({ action: b.dataset.act }) });
      state = d.state; render(); });
  }
  function vSchedules() {
    body.innerHTML = '<p class="p7-muted">4 lịch lõi <b>luôn bật</b>: Muse chạy cả khi tắt app; app local chạy khi mở, lỡ lịch sẽ báo và chạy bù khi mở lại.</p>' +
      state.notices.map((n) => '<div class="p7-card">⚠️ ' + esc(n.text) + '</div>').join('') +
      state.schedules.map((s) => '<div class="p7-card"><div class="p7-row">' +
        '<label><input type="checkbox" data-en="' + s.id + '" ' + (s.enabled ? 'checked' : '') + (s.core ? ' disabled' : '') + '> ' + (s.core ? 'Luôn bật' : 'Bật') + '</label>' +
        '<select data-kind="' + s.id + '"' + (s.core ? ' disabled' : '') + '>' + Object.entries(state.scheduleKinds).map(([k, v]) =>
          '<option value="' + k + '" ' + (k === s.kind ? 'selected' : '') + '>' + esc(v.label) + '</option>').join('') + '</select>' +
        '<input type="time" data-time="' + s.id + '" value="' + esc(s.time) + '"' + (s.core ? ' disabled' : '') + '>' +
        (s.core ? '' : '<button class="p7-btn" data-save="' + s.id + '">Lưu</button>' +
        '<button class="p7-btn" data-del="' + s.id + '">Xóa</button>') + '</div>' +
        '<div class="p7-muted">Lần chạy tới: ' + (s.nextRunAt ? new Date(s.nextRunAt).toLocaleString('vi-VN') : '—') +
        ' · Lần chạy cuối: ' + (s.lastRunAt ? new Date(s.lastRunAt).toLocaleString('vi-VN') : 'chưa chạy') + '</div></div>').join('') +
      '<button class="p7-btn" id="sch-add">＋ Thêm lịch</button>';
    const save = async (id) => { const d = await api('/api/phase7/schedules', { method: 'POST',
      body: JSON.stringify({ id, enabled: body.querySelector('[data-en="' + id + '"]').checked,
        kind: body.querySelector('[data-kind="' + id + '"]').value,
        time: body.querySelector('[data-time="' + id + '"]').value }) }); state = d.state; render(); };
    body.querySelectorAll('[data-save]').forEach((b) => b.onclick = () => save(b.dataset.save));
    body.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      const d = await api('/api/phase7/schedules', { method: 'POST',
        body: JSON.stringify({ action: 'delete', id: b.dataset.del }) }); state = d.state; render(); });
    body.querySelector('#sch-add').onclick = async () => {
      const d = await api('/api/phase7/schedules', { method: 'POST',
        body: JSON.stringify({ kind: 'trend', time: '09:00', enabled: false }) }); state = d.state; render(); };
  }
  function vRevenue() {
    const s = state.revenueSummary, max = Math.max(1, ...s.perVideo.map((v) => v.revenue));
    body.innerHTML = '<div class="p7-card"><b>Tổng nhập tay:</b> ' + s.totals.views.toLocaleString('vi-VN') +
      ' lượt xem · ' + s.totals.orders + ' đơn · doanh thu ' + money(s.totals.revenue) +
      ' · hoa hồng ' + money(s.totals.commission) +
      '<div class="p7-muted">Số từ nhập tay/CSV/XLSX TikTok đã có trong app, không bịa dữ liệu.</div></div>' +
      '<div class="p7-card"><b>Nhập doanh thu/đơn</b><div class="p7-row">' +
      '<input id="rv-name" placeholder="Tên video/sản phẩm" style="flex:2"><input id="rv-date" type="date">' +
      '<input id="rv-views" type="number" placeholder="Lượt xem"><input id="rv-orders" type="number" placeholder="Đơn">' +
      '<input id="rv-revenue" type="number" placeholder="Doanh thu đ"><input id="rv-comm" type="number" placeholder="Hoa hồng đ">' +
      '<button class="p7-btn" id="rv-add">＋ Thêm</button></div></div>' +
      '<table class="p7"><tr><th>Video/sản phẩm</th><th>Xem</th><th>Đơn</th><th>Doanh thu</th><th>Hiệu quả</th><th></th></tr>' +
      s.perVideo.map((v) => '<tr><td>' + esc(v.name) + '</td><td>' + v.views.toLocaleString('vi-VN') +
        '</td><td>' + v.orders + '</td><td>' + money(v.revenue) + '</td><td><div class="p7-bar"><i style="width:' +
        Math.round(v.revenue / max * 100) + '%"></i></div><span class="p7-muted">' +
        money(v.revenuePer1000Views) + '/1000 xem · đơn/xem ' + v.orderRate + '%</span></td><td></td></tr>').join('') +
      '</table>' + state.revenue.map((e) => '<div class="p7-row"><span>' + esc(e.date) + ' · ' + esc(e.name) +
        ' · ' + e.orders + ' đơn · ' + money(e.revenue) + '</span><button class="p7-btn" data-rvdel="' + e.id + '">Xóa</button></div>').join('');
    body.querySelector('#rv-add').onclick = async () => {
      const g = (i) => document.getElementById(i).value;
      const d = await api('/api/phase7/revenue', { method: 'POST', body: JSON.stringify({
        name: g('rv-name'), date: g('rv-date'), views: g('rv-views'), orders: g('rv-orders'),
        revenue: g('rv-revenue'), commission: g('rv-comm') }) }); state = d.state; render(); };
    body.querySelectorAll('[data-rvdel]').forEach((b) => b.onclick = async () => {
      const d = await api('/api/phase7/revenue', { method: 'POST',
        body: JSON.stringify({ action: 'delete', id: b.dataset.rvdel }) }); state = d.state; render(); });
  }
  function vSuggestions() {
    body.innerHTML = '<p class="p7-muted">Đề xuất từ dữ liệu thật (đơn/doanh thu/sản phẩm win). Bấm tạo nháp chỉ tạo việc Chờ duyệt, không tự tạo video/chi API.</p>' +
      '<div class="p7-row"><button class="p7-btn" id="sug-gen">💡 Đề xuất từ dữ liệu</button>' +
      '<button class="p7-btn" id="sug-ai">🤖 Đề xuất có AI (Gemini/AccGiaRe)</button></div>' +
      state.suggestions.map((s) => '<div class="p7-card"><b>' + esc(s.title) + '</b>' +
        '<div>' + esc(s.reason) + '</div><div class="p7-muted">Nguồn: ' +
        (s.source === 'ai' ? 'AI từ dữ liệu trong app' : 'theo dữ liệu thật') + ' · ' + esc(s.status) + '</div>' +
        (s.status === 'draft' ? '<button class="p7-btn" data-sug="' + s.id + '">Tạo việc nháp chờ duyệt</button>' : '') +
        '</div>').join('');
    const gen = async (useAI) => { const d = await api('/api/phase7/suggestions/generate',
      { method: 'POST', body: JSON.stringify({ useAI }) }); state = d.state; render(); };
    body.querySelector('#sug-gen').onclick = () => gen(false);
    body.querySelector('#sug-ai').onclick = () => gen(true);
    body.querySelectorAll('[data-sug]').forEach((b) => b.onclick = async () => {
      const d = await api('/api/phase7/suggestions/' + b.dataset.sug + '/task',
        { method: 'POST', body: '{}' }); state = d.state; render(); });
  }
  function vReview() {
    const on = !state.taskAutoReview || state.taskAutoReview.enabled !== false;
    body.innerHTML = '<div class="p7-card"><label><input type="checkbox" id="tr-on" ' + (on ? 'checked' : '') +
      '> <b>Muse tự duyệt cột Chờ duyệt trong Bảng việc</b></label>' +
      '<p>Đúng yêu cầu → tự chuyển <b>Xong</b>. Sai → trả về <b>Đang làm</b> kèm chỗ sai + gợi ý sửa. ' +
      'Việc Shorts, video sản phẩm, duyệt chi phí API Huy tự duyệt — Muse không đụng, thẻ ghi rõ lý do. ' +
      'Không duyệt lại cùng một bản kết quả, tối đa 2 lần/bản.</p>' +
      '<button class="p7-btn" id="tr-run">🧡 Muse duyệt ngay các việc Chờ duyệt</button></div>' +
      '<div class="p7-card"><b>💳 Hạn mức tự dùng hôm nay:</b> đã dùng ' + state.budget.usedB + 'B / ' +
      state.budget.limitB + 'B · còn ' + state.budget.remainingB + 'B' +
      (state.budget.estimatedB ? ' (trong đó ước tính ' + state.budget.estimatedB + 'B, nhà cung cấp không trả số trừ thật)' : '') +
      '<div class="p7-muted">Chỉ cho Muse tự duyệt, phân tích, caption, kịch bản, kiểm tra lỗi. Không dùng tạo video sản phẩm, không Shorts. Hết hạn mức việc tự động chờ, không chi thêm. Reset nửa đêm.</div>' +
      '<div class="p7-row"><input id="bd-limit" type="number" step="0.005" min="0" value="' + state.budget.limitB + '"> B/ngày' +
      '<button class="p7-btn" id="bd-save">Lưu hạn mức</button></div>' +
      (state.budget.calls||[]).slice(-5).reverse().map((c)=>'<div class="p7-muted">' +
        new Date(c.at).toLocaleTimeString('vi-VN') + ' · ' + esc(c.kind) + ' · ' +
        (c.chargedB!=null?c.chargedB+'B (thật)':c.estimatedB+'B (ước tính)') + '</div>').join('') + '</div>' +
      '<h3>Nhật ký quyết định</h3>' + (state.reviewLog || []).slice().reverse().map((d) =>
        '<div class="p7-card">' + (d.ok ? '✅ Tự duyệt' : '↩ Trả lại sửa') + ' · <b>' + esc(d.title) +
        '</b><div>' + esc(d.reason) + '</div><div class="p7-muted">' +
        new Date(d.at).toLocaleString('vi-VN') + '</div></div>').join('');
    body.querySelector('#tr-on').onchange = async (e) => {
      const d = await api('/api/phase7/task-review/toggle', { method: 'POST',
        body: JSON.stringify({ enabled: e.target.checked }) }); state = d.state; render(); injectBoardToggle(); };
    body.querySelector('#bd-save').onclick = async () => {
      const d = await api('/api/phase7/budget', { method: 'POST',
        body: JSON.stringify({ dailyLimitB: body.querySelector('#bd-limit').value }) });
      state = d.state; render(); };
    body.querySelector('#tr-run').onclick = async () => {
      const d = await api('/api/phase7/task-review/run', { method: 'POST', body: '{}' });
      state = d.state; render(); };
  }
  function vVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    body.innerHTML = '<div class="p7-card"><b>🎙️ Điều khiển giọng nói (tiếng Việt)</b>' +
      (SR ? '<p>Nói: “mở bảng việc”, “mở sản phẩm win”, “mở phase 7”, “đóng phase 7”, “dừng lịch”, “giao việc …”. Âm thanh không lưu.</p>' +
        '<button class="p7-btn" id="vc-start">🎙️ Bắt đầu nghe</button> <span id="vc-out"></span>'
        : '<p>⚠️ Trình duyệt này không hỗ trợ nhận giọng nói. Dùng Chrome/Cốc Cốc mới, cho phép micro cho localhost, rồi mở lại mục này.</p>') + '</div>';
    if (!SR) return;
    body.querySelector('#vc-start').onclick = () => {
      const rec = new SR(); rec.lang = 'vi-VN'; rec.interimResults = false;
      const out = body.querySelector('#vc-out'); out.textContent = 'Đang nghe…';
      rec.onresult = async (e) => {
        const text = e.results[0][0].transcript.toLowerCase(); out.textContent = 'Nghe: “' + text + '”';
        if (text.includes('bảng việc')) { panel.classList.remove('open'); document.getElementById('btn-board')?.click(); }
        else if (text.includes('sản phẩm win')) { tab = 'chains'; render(); }
        else if (text.includes('đóng')) panel.classList.remove('open');
        else if (text.includes('dừng lịch')) { for (const s of state.schedules.filter((x) => !x.core))
          await api('/api/phase7/schedules', { method: 'POST', body: JSON.stringify({ ...s, enabled: false }) });
          await load(); out.textContent += ' — đã dừng mọi lịch.'; }
        else if (text.startsWith('giao việc')) out.textContent += ' — mở Bảng việc để giao: ' + text.slice(9);
        else out.textContent += ' — chưa rõ lệnh, thử “mở bảng việc”.';
      };
      rec.onerror = (e) => out.textContent = '⚠️ Lỗi micro/giọng nói: ' + e.error;
      rec.start();
    };
  }
  function vSync() {
    const tg = state.syncTelegram || { enabled: true, times: ['16:30', '23:00'] };
    const fmt = (iso) => iso ? new Date(iso).toLocaleString('vi-VN',
      { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'chưa gửi lần nào';
    body.innerHTML = '<div class="p7-card"><b>🔄 Đồng bộ hai máy</b>' +
      '<p>Gói gồm việc, đội, lịch, doanh thu, chuỗi và cài đặt <b>không chứa API key/token/mật khẩu</b>. ' +
      'Sang máy mới nhập lại key. Chỉ mở app một máy tại một thời điểm. Nhập gói sẽ <b>ghi đè</b> dữ liệu hiện tại (không gộp), app tự sao lưu bản cũ trước khi nhập.</p>' +
      '<div class="p7-row"><button class="p7-btn" id="sy-export">⬇ Xuất gói đồng bộ</button>' +
      '<input type="file" id="sy-file" accept=".json,application/json">' +
      '<button class="p7-btn" id="sy-import">⬆ Nhập gói (ghi đè)</button></div><div id="sy-out"></div></div>' +
      '<div class="p7-card"><b>📩 Tự gửi đồng bộ về Telegram</b>' +
      '<p>Đến khung giờ đã chọn, app tự gửi file đồng bộ (không key thô) qua bot Telegram đã cấu hình trong Cài đặt AI. ' +
      'Lỡ giờ lúc app đóng thì mở app gửi bù 1 file, không gửi trùng. App đóng thì không gửi được.</p>' +
      '<div class="p7-row"><label><input type="checkbox" id="sy-tg-on"' + (tg.enabled ? ' checked' : '') + '> Bật tự gửi</label>' +
      '<label>Giờ 1 <input type="time" id="sy-tg-t1" value="' + esc(tg.times[0] || '16:30') + '"></label>' +
      '<label>Giờ 2 <input type="time" id="sy-tg-t2" value="' + esc(tg.times[1] || '23:00') + '"></label>' +
      '<button class="p7-btn" id="sy-tg-save">💾 Lưu giờ gửi</button>' +
      '<button class="p7-btn" id="sy-tg-now">📩 Gửi thử ngay</button></div>' +
      '<div class="p7-muted">Lần gửi gần nhất: ' + esc(fmt(tg.lastSentAt)) +
      (tg.lastSentSlot ? ' (khung ' + esc(tg.lastSentSlot) + ')' : '') + '</div>' +
      (tg.lastError ? '<div class="p7-muted">⚠️ Lỗi gần nhất ' + esc(fmt(tg.lastErrorAt)) + ': ' + esc(tg.lastError) + '</div>' : '') +
      '<div id="sy-tg-out"></div></div>';
    body.querySelector('#sy-export').onclick = async () => {
      const pkg = await api('/api/phase7/sync/export');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }));
      a.download = 'van-phong-ai-dong-bo-' + new Date().toISOString().slice(0, 10) + '.json'; a.click(); };
    body.querySelector('#sy-import').onclick = async () => {
      const f = body.querySelector('#sy-file').files[0];
      if (!f) return alert('Chọn file gói đồng bộ trước');
      if (!confirm('Nhập sẽ GHI ĐÈ việc/lịch/doanh thu hiện tại (app tự sao lưu bản cũ). Tiếp tục?')) return;
      const pkg = JSON.parse(await f.text());
      const d = await api('/api/phase7/sync/import', { method: 'POST',
        body: JSON.stringify({ package: pkg, confirm: true }) });
      state = d.state; body.querySelector('#sy-out').textContent = '✅ ' + d.note; };
    body.querySelector('#sy-tg-save').onclick = async () => {
      const out = body.querySelector('#sy-tg-out');
      try {
        const d = await api('/api/phase7/sync/telegram/config', { method: 'POST', body: JSON.stringify({
          enabled: body.querySelector('#sy-tg-on').checked,
          times: [body.querySelector('#sy-tg-t1').value, body.querySelector('#sy-tg-t2').value].filter(Boolean) }) });
        state = d.state; vSync();
        body.querySelector('#sy-tg-out').textContent = '✅ Đã lưu: ' +
          (state.syncTelegram.enabled ? 'bật, gửi ' + state.syncTelegram.times.join(' + ') + ' mỗi ngày' : 'đã tắt tự gửi');
      } catch (e) { out.textContent = '⚠️ ' + e.message; } };
    body.querySelector('#sy-tg-now').onclick = async () => {
      const out = body.querySelector('#sy-tg-out'); out.textContent = 'Đang gửi…';
      try {
        const d = await api('/api/phase7/sync/telegram/send-now', { method: 'POST', body: '{}' });
        state = d.state; vSync();
        body.querySelector('#sy-tg-out').textContent = '✅ Đã gửi file đồng bộ về Telegram.';
      } catch (e) { out.textContent = '⚠️ ' + e.message; } };
  }
  /* Công tắc + trạng thái duyệt ngay trong Bảng việc */
  async function injectBoardToggle() {
    const head = document.querySelector('#board .board-head');
    if (!head || head.querySelector('#p7-board-toggle')) return;
    const st = state || await api('/api/phase7/state').catch(() => null); if (!st) return;
    state = st;
    const label = document.createElement('label');
    label.id = 'p7-board-toggle'; label.style.cssText = 'font-weight:700;white-space:nowrap';
    const on = !st.taskAutoReview || st.taskAutoReview.enabled !== false;
    label.innerHTML = '<input type="checkbox" ' + (on ? 'checked' : '') + '> 🧡 Muse tự duyệt Chờ duyệt';
    label.querySelector('input').onchange = async (e) => {
      const d = await api('/api/phase7/task-review/toggle', { method: 'POST',
        body: JSON.stringify({ enabled: e.target.checked }) }); state = d.state; annotateCards(); };
    head.insertBefore(label, head.querySelector('#board-close'));
    annotateCards();
  }
  async function annotateCards() {
    try {
      const d = await api('/api/tasks'); const tasks = d.tasks || d;
      const byTitle = {}; (Array.isArray(tasks) ? tasks : []).forEach((t) => byTitle[t.title] = t);
      document.querySelectorAll('#board .task-card').forEach((card) => {
        if (card.querySelector('.p7-review-note')) return;
        const title = card.querySelector('.t-title')?.textContent;
        const t = byTitle[title]; if (!t || !t.autoReview) return;
        const note = document.createElement('div'); note.className = 'p7-review-note';
        note.style.cssText = 'font-size:12px;margin-top:4px;color:#7a4b00';
        const label = { approved: '🧡 Muse đã tự duyệt: ', rejected: '🧡 Muse trả lại sửa: ',
          reserved: '🧡 ', 'waiting-result': '🧡 ' }[t.autoReview.state] || '🧡 ';
        note.textContent = label + (t.autoReview.reason || '');
        card.appendChild(note);
      });
    } catch (_) {}
  }
  new MutationObserver(() => { injectBoardToggle(); annotateCards(); })
    .observe(document.body, { childList: true, subtree: true });
  injectBoardToggle();
})();
