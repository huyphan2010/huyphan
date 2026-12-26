/* v1.7.50: nút lớn + AI edit Bắt đầu -> lựa chọn tốt nhất -> chọn -> timeline OpenReel. */
(function () {
  var PRIMARY = /^(export|render|download|save|publish|xuất|xuat|lưu|luu)\b/i;
  var ADD = /^(add|import|upload|new project|create|thêm|them|tạo|tao|nhập|nhap)\b/i;
  function tag(root) {
    var btns = (root || document).querySelectorAll ? (root || document).querySelectorAll('button') : [];
    btns.forEach(function (b) {
      if (b.closest && b.closest('#vpai-openreel-panel')) return;
      if (b.closest && b.closest('[data-timeline-clip],[data-timeline-transition]')) return;
      var text = (b.textContent || '').replace(/\s+/g, ' ').trim();
      var label = b.getAttribute('aria-label') || b.getAttribute('title') || text;
      var r = b.getBoundingClientRect();
      // v1.9.4: chỉ menu trên cùng mới là menubar; rail/timeline/preview
      // không bị gắn vpai-menubar (flex-wrap) làm tràn/che nút như nút Render.
      var inBar = b.closest && b.closest('.workspace-rail,.workspace-timeline-toolbar,.workspace-preview-controls,.workspace-sequence-tabs,.workspace-topbar');
      if (!inBar && r.top < 64 && r.height > 0) { b.classList.add('vpai-menu-btn');
        if (b.parentElement) b.parentElement.classList.add('vpai-menubar'); }
      if (!inBar) {
        if (text.length >= 2) b.classList.add('vpai-big-btn');
        else b.classList.add('vpai-icon-btn');
      }
      if (PRIMARY.test(text) || PRIMARY.test(label)) b.classList.add('vpai-primary-action');
      else if (ADD.test(text)) b.classList.add('vpai-add-action');
      if (!b.getAttribute('title') && label) b.setAttribute('title', label);
    });
  }
  var timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = null; tag(document); panelToggle(); aiEdit(document.getElementById('vpai-openreel-panel')); fullscreenBtn(); aiModalNote(); aiModalNote(); }, 250);
  }
  function cornerBox() {
    var box = document.getElementById('vpai-corner-btns');
    if (!box) { box = document.createElement('div'); box.id = 'vpai-corner-btns'; document.body.appendChild(box); }
    return box;
  }
  function panelToggle() {
    if (document.getElementById('vpai-panel-toggle')) return;
    var btn = document.createElement('button');
    btn.id = 'vpai-panel-toggle'; btn.type = 'button';
    function paint() {
      var panel = document.getElementById('vpai-openreel-panel');
      var hidden = !panel || panel.style.display === 'none';
      btn.textContent = hidden ? '⬆ Hiện hộp xuất MP4' : '⌄ Ẩn hộp xuất MP4';
      btn.title = hidden ? 'Hiện hộp Xuất MP4 vào kho Bảo Trâm' : 'Ẩn gọn hộp xuất để sửa video rộng hơn';
      btn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      document.body.classList.toggle('vpai-panel-open', !hidden);
    }
    btn.onclick = function () {
      var panel = document.getElementById('vpai-openreel-panel');
      if (!panel) {
        // Panel chưa được tạo (editor đang tải): báo rõ thay vì bấm không có gì.
        btn.textContent = '⏳ Editor đang tải hộp xuất…';
        setTimeout(paint, 1500);
        return;
      }
      panel.style.display = panel.style.display === 'none' ? '' : 'none';
      if (panel.style.display !== 'none') panel.scrollTop = 0;
      paint();
    };
    cornerBox().appendChild(btn);
    paint();
    setInterval(paint, 1200);
  }
  // v1.9.3: modal Kết nối AI ghi rõ mặc định pool AccGiaRe, không đòi key OpenAI.
  function aiModalNote() {
    var modal = document.querySelector('.workspace-ai-connect');
    if (!modal || modal.querySelector('#vpai-ai-default-note')) return;
    var note = document.createElement('div');
    note.id = 'vpai-ai-default-note';
    note.setAttribute('data-vpai-pool-status', '');
    note.style.cssText = 'margin:0 22px 10px;padding:10px 12px;border-radius:10px;background:rgba(34,197,94,.14);border:1px solid rgba(34,197,94,.5);font-size:13px;line-height:1.5';
    note.textContent = 'Mặc định: Muse (AccGiaRe) dùng pool key đã lưu trong Văn Phòng AI — không cần nhập key OpenAI/Anthropic. Các nhà cung cấp dưới chỉ là lựa chọn thêm nếu Huy có key riêng.';
    var heading = modal.querySelector('.workspace-ai-connect-heading');
    if (heading && heading.nextSibling) modal.insertBefore(note, heading.nextSibling);
    else modal.appendChild(note);
  }

  function fullscreenBtn() {
    if (document.getElementById('vpai-fullscreen')) return;
    var btn = document.createElement('button');
    btn.id = 'vpai-fullscreen'; btn.type = 'button';
    function paint() {
      var fs = !!document.fullscreenElement;
      btn.textContent = fs ? '⛶ Thu nhỏ (Esc)' : '⛶ Phóng to toàn màn hình';
      btn.title = fs ? 'Thoát toàn màn hình (hoặc bấm Esc)' : 'Phóng OpenReel toàn màn hình, Esc/thu nhỏ để thoát';
    }
    btn.onclick = function () {
      if (document.fullscreenElement) document.exitFullscreen().catch(function(){});
      else document.documentElement.requestFullscreen().catch(function(){});
    };
    document.addEventListener('fullscreenchange', paint);
    cornerBox().insertBefore(btn, cornerBox().firstChild); paint();
  }

  function aiEdit(panel) {
    if (!panel || document.getElementById('vpai-ai-edit')) return;
    var box = document.createElement('div'); box.id = 'vpai-ai-edit';
    box.innerHTML =
      '<h4>🤖 AI tự edit (AccGiaRe)</h4>' +
      '<p id="vpai-ai-pool">Pool key AccGiaRe: đang tải…</p>' +
      '<p>Đưa/tick video theo thứ tự 1 → 2 → 3 rồi bấm <b>▶ Bắt đầu</b>: AI tự phân tích, đưa các lựa chọn tốt nhất. ' +
      'Chọn một phương án là video mở ngay vào timeline/preview để chỉnh tiếp. 🔒 Giữ nguyên nhạc/giọng/SFX gốc.</p>' +
      '<div id="vpai-ai-list">Đang tải video trong kho…</div>' +
      '<select id="vpai-ai-transition" title="Hiệu ứng chuyển cảnh">' +
      '<option value="fade">Chuyển cảnh: Mờ dần (fade)</option>' +
      '<option value="fadeblack">Chuyển cảnh: Mờ qua đen</option>' +
      '<option value="slideleft">Chuyển cảnh: Trượt sang trái</option>' +
      '<option value="slideright">Chuyển cảnh: Trượt sang phải</option>' +
      '<option value="wipeleft">Chuyển cảnh: Quét sang trái</option>' +
      '<option value="zoomin">Chuyển cảnh: Phóng to</option>' +
      '<option value="circleopen">Chuyển cảnh: Mở vòng tròn</option>' +
      '<option value="none">Chuyển cảnh: Cắt thẳng</option></select>' +
      '<input type="text" id="vpai-ai-brief" value="Tự edit đẹp, nhịp rõ, màu tươi, giữ âm thanh gốc">' +
      '<label style="display:flex;gap:9px;align-items:center;font-size:14px">' +
      '<input type="checkbox" id="vpai-ai-audio" style="width:21px;height:21px"> ' +
      '🔓 Cho phép chỉnh âm thanh (mặc định tắt = giữ nguyên gốc)</label>' +
      '<button type="button" id="vpai-ai-run">▶ Bắt đầu phân tích</button>' +
      '<div id="vpai-ai-options"></div>' +
      '<button type="button" id="vpai-ai-direct" style="background:transparent;border:1px solid #9ca3af;color:#e5e7eb">Bỏ qua lựa chọn — tự edit ngay như cũ</button>' +
      '<pre id="vpai-ai-log"></pre>';
    panel.appendChild(box);
    var picked = [];
    (function poolStatus() {
      fetch('/api/openreel-ai/status').then(function (r) { return r.json(); }).then(function (d) {
        var el = box.querySelector('#vpai-ai-pool'); if (!el) return;
        var job = (d.jobs || []).filter(function (j) { return j.state === 'waiting'; }).pop();
        el.textContent = '🔑 Pool AccGiaRe: ' + d.keyCount + ' key · tổng ' +
          (d.totalBalanceB === null || d.totalBalanceB === undefined ? 'chưa rõ' : d.totalBalanceB + 'B') +
          (d.priorityKey ? ' · ưu tiên key ít token nhất: ' + d.priorityKey.label + ' (…' + d.priorityKey.last4 + ')' : '') +
          ' · không key riêng, key thật không xuống trình duyệt' +
          (job ? ' · việc AI ' + job.pct + '% · còn khoảng ' + job.etaSec + ' giây' : '');
        if (job) setStatus(job.pct + '% · ' + job.statusText, job.pct, job.etaSec);
        document.querySelectorAll('[data-vpai-pool-status]').forEach(function (node) {
          node.textContent = d.keyCount + ' key đã lưu · tổng ' +
            (d.totalBalanceB === null || d.totalBalanceB === undefined ? 'chưa rõ' : d.totalBalanceB + 'B') +
            (d.priorityKey ? ' · ưu tiên key ít token nhất: ' + d.priorityKey.label + ' (…' + d.priorityKey.last4 + ')' : '') +
            ' · chat muse-spark · ảnh muse-image · video muse-video · TTS muse-tts' +
            (job ? ' · việc AI ' + job.pct + '% · còn khoảng ' + job.etaSec + ' giây' : ' · chưa có việc AI đang chạy');
        });
      }).catch(function () {});
      setTimeout(poolStatus, 1000);
    })();
    var list = box.querySelector('#vpai-ai-list');
    fetch('/api/aiev/sources').then(function (r) { return r.json(); }).then(function (d) {
      var sources = d.sources || [];
      list.innerHTML = sources.length ? sources.slice(0, 30).map(function (s) {
        return '<label><input type="checkbox" value="' + s.id + '">' +
          '<span class="ord" style="display:none"></span><span>' +
          String(s.title || 'Video').replace(/</g, '&lt;') +
          (s.duration ? ' · ' + Math.round(s.duration) + 's' : '') + '</span></label>';
      }).join('') : 'Kho chưa có video.';
      list.querySelectorAll('input[type="checkbox"]').forEach(function (cb) {
        cb.onchange = function () {
          if (cb.checked) { if (picked.length >= 10) { cb.checked = false; return; } picked.push(cb.value); }
          else picked = picked.filter(function (x) { return x !== cb.value; });
          list.querySelectorAll('input[type="checkbox"]').forEach(function (c) {
            var badge = c.parentElement.querySelector('.ord');
            var i = picked.indexOf(c.value);
            badge.style.display = i >= 0 ? '' : 'none';
            badge.textContent = i >= 0 ? '#' + (i + 1) : '';
          });
        };
      });
    }).catch(function () { list.textContent = 'Chưa tải được danh sách kho.'; });
    var runBtn = box.querySelector('#vpai-ai-run');
    var logEl = box.querySelector('#vpai-ai-log');
    function setStatus(text, pct, eta) {
      var st = document.getElementById('vpai-openreel-status');
      var bar = document.getElementById('vpai-openreel-bar');
      if (st) st.textContent = text;
      if (bar) bar.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
      try { parent.postMessage({ type: 'vpai-openreel-progress', text: text, pct: pct || 0, etaSec: eta }, location.origin); } catch (_) {}
    }
    var analysis = null;
    function esc(t) { return String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
    function payloadBase() {
      return { mediaIds: picked.slice(), prompt: box.querySelector('#vpai-ai-brief').value,
        options: { aspect: '9:16', quality: 'final',
          transition: box.querySelector('#vpai-ai-transition').value,
          allowAudioEdit: box.querySelector('#vpai-ai-audio').checked,
          sfx: box.querySelector('#vpai-ai-audio').checked } };
    }
    function loadIntoTimeline(mediaIds, label) {
      return fetch('/api/editor-apps/openreel/load?mediaIds=' + encodeURIComponent(mediaIds.join(',')))
        .then(function (r) { return r.json(); }).then(function (d) {
          if (!d || !d.items || !d.items.length) throw new Error((d && d.error) || 'Chưa nạp được vào timeline');
          window.postMessage(d, location.origin);
          setStatus('🎬 Đã mở ' + d.items.length + ' video vào timeline/preview OpenReel' +
            (label ? ' · ' + label : '') + ' — Huy chỉnh tiếp được ngay.', 3, null);
          var panel = document.getElementById('vpai-openreel-panel');
          if (panel) panel.style.display = 'none';
          var toggle = document.getElementById('vpai-panel-toggle');
          if (toggle) toggle.textContent = '⬆ Hiện hộp xuất MP4'; toggle.setAttribute('aria-expanded','false');
        });
    }
    function pollJob(jobId) {
      var timer = setInterval(function () {
        fetch('/api/aiev/jobs/' + jobId).then(function (r) { return r.json(); }).then(function (dd) {
          var j = dd.job;
          logEl.textContent = (j.log || []).map(function (l) { return l.pct + '% ' + l.text; }).join('\n');
          logEl.scrollTop = logEl.scrollHeight;
          setStatus(j.pct + '% · ' + j.statusText, j.pct, j.etaSec);
          if (j.status === 'done') {
            clearInterval(timer); runBtn.disabled = false;
            setStatus('100% · Đã xong · MP4 AI edit đã vào kho Bảo Trâm/Tiếp nhận, chờ duyệt.', 100, 0);
            var out = (j.outputs || [])[0];
            if (out && out.mediaId) {
              var b = document.createElement('button'); b.type = 'button';
              b.textContent = '🎬 Nạp bản AI xong vào timeline để chỉnh tiếp';
              b.onclick = function () { loadIntoTimeline([out.mediaId], 'bản AI đã xong').catch(function (e) { setStatus('⚠️ ' + e.message, 100, 0); }); };
              box.appendChild(b);
            }
            try { parent.postMessage({ type: 'vpai-openreel-exported',
              message: '100% · Đã xong · MP4 AI edit (AccGiaRe) đã vào kho Bảo Trâm/Tiếp nhận.' }, location.origin); } catch (_) {}
          } else if (j.status === 'error' || j.status === 'cancelled') {
            clearInterval(timer); runBtn.disabled = false;
            setStatus('⚠️ ' + (j.error || j.statusText), j.pct, null);
          }
        }).catch(function () {});
      }, 1000);
    }
    function startJob(selectedOption) {
      var body = payloadBase();
      body.selectedOption = selectedOption || null;
      body.analysisId = analysis && analysis.analysisId;
      body.analysisTokenCharged = analysis && analysis.tokenCharged;
      logEl.style.display = 'block';
      logEl.textContent = selectedOption
        ? 'Đã chọn: ' + selectedOption.title + '\nĐang mở timeline + dựng đúng phương án…'
        : 'Đang gửi việc AI tự edit…';
      return fetch('/api/aiev/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Chưa chạy được'); return d; }); })
      .then(function (d) {
        pollJob(d.job.id);
        // Chọn phương án là mở ngay timeline/preview OpenReel để chỉnh tiếp.
        return loadIntoTimeline(picked.slice(), selectedOption ? 'phương án: ' + selectedOption.title : '')
          .catch(function (e) { setStatus('⚠️ AI vẫn đang dựng, chưa nạp timeline: ' + e.message, 3, null); });
      });
    }
    function paintOptions() {
      var boxOpt = box.querySelector('#vpai-ai-options');
      if (!analysis || !analysis.options) return;
      boxOpt.innerHTML = '<h4>🤖 AI đã phân tích — chọn phương án</h4>' +
        '<p>Tổng ' + analysis.totalDuration + 's · ' +
        (analysis.audioLocked ? '🔒 Âm thanh gốc giữ nguyên' : '🔓 Huy đã cho phép chỉnh âm thanh') + '</p>' +
        analysis.options.map(function (o, i) {
          return '<article class="vpai-ai-option' + (i === 0 ? ' best' : '') + '">' +
            '<div class="vpai-ai-option-head"><b>' + esc(o.badge) + '</b><span>' + o.score + '/100</span></div>' +
            '<h5>' + esc(o.title) + '</h5><p>' + esc(o.summary) + '</p>' +
            (o.why ? '<p><b>Vì sao hợp:</b> ' + esc(o.why) + '</p>' : '') +
            '<p>Màu: ' + esc(o.settings.colorPreset) + ' · Chuyển cảnh: ' + esc(o.settings.transition) +
            ' · ' + o.scenes.length + ' cảnh<br>' + esc(o.audioNote) + '</p>' +
            '<button type="button" data-vpai-choose="' + i + '">✅ Chọn → mở timeline</button></article>';
        }).join('') +
        '<button type="button" id="vpai-ai-reanalyze">↻ Phân tích lại</button>';
      boxOpt.querySelectorAll('[data-vpai-choose]').forEach(function (b) {
        b.onclick = function () {
          var o = analysis.options[Number(b.dataset.vpaiChoose)];
          b.disabled = true; b.textContent = '⏳ Đang mở timeline…';
          startJob(o).catch(function (e) {
            b.disabled = false; b.textContent = '✅ Chọn → mở timeline';
            setStatus('⚠️ ' + e.message, 0, null);
          });
        };
      });
      var re = boxOpt.querySelector('#vpai-ai-reanalyze');
      if (re) re.onclick = function () { runBtn.onclick(); };
    }
    runBtn.onclick = function () {
      if (!picked.length) { setStatus('⚠️ Đưa/tick chọn video trong hộp AI edit rồi bấm Bắt đầu nhé.', 0, null); return; }
      runBtn.disabled = true;
      var boxOpt = box.querySelector('#vpai-ai-options');
      var t0 = Date.now();
      boxOpt.innerHTML = '<p>🤖 Muse (AccGiaRe) đang phân tích video và lên các lựa chọn tốt nhất… 0s</p>';
      var tick = setInterval(function () {
        if (!boxOpt.isConnected) { clearInterval(tick); return; }
        var p = boxOpt.querySelector('p');
        if (p && !analysis) p.textContent = '🤖 Muse (AccGiaRe) đang phân tích video và lên các lựa chọn tốt nhất… ' +
          Math.round((Date.now() - t0) / 1000) + 's';
      }, 1000);
      analysis = null;
      fetch('/api/aiev/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadBase()) })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'AI chưa phân tích được'); return d; }); })
      .then(function (d) { analysis = d; paintOptions(); setStatus('🤖 AI đã đưa ' + d.options.length + ' lựa chọn — Huy chọn một phương án.', 0, null); })
      .catch(function (e) { boxOpt.innerHTML = '<p>⚠️ ' + esc(e.message) + '</p>'; setStatus('⚠️ ' + e.message, 0, null); })
      .finally(function () { clearInterval(tick); runBtn.disabled = false; });
    };
    box.querySelector('#vpai-ai-direct').onclick = function () {
      if (!picked.length) { setStatus('⚠️ Tick chọn video trước nhé.', 0, null); return; }
      startJob(null).catch(function (e) { setStatus('⚠️ ' + e.message, 0, null); });
    };
  }
  // v1.9.3: Ctrl+lăn chuột trong editor không zoom cả app/trình duyệt;
  // preview tự xử lý zoom riêng (handler của nó vẫn nhận sự kiện).
  document.addEventListener('wheel', function (e) {
    if (e.ctrlKey || e.metaKey) e.preventDefault();
  }, { passive: false, capture: true });
  function start() {
    tag(document); panelToggle(); aiEdit(document.getElementById('vpai-openreel-panel')); fullscreenBtn();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    [600, 1500, 3000].forEach(function (ms) { setTimeout(function () { tag(document); }, ms); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
