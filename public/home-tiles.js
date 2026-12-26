'use strict';
/* v2.0.13 Trang chủ ô lớn: ấn ô mở đúng panel cũ, không mất chức năng nào. */
(function () {
  var GROUPS = [
    ['🎬 Tạo video', 'c-video', [
      ['⚡', 'Klinkai Shop', 'App riêng như klinkai.shop — Wan/Kling/Happy Wan/Isekai/Omni/Topaz, giá ⚡ thật', 'desktop:klinkai'],
      ['🌊', 'Nov AI', 'App Nov AI riêng — 74 công cụ ảnh/video/giọng/nhạc/bán hàng, giá Credit thật', 'desktop:nov', 'featured'],
      ['🎬', 'Motion Control', 'Ảnh nhân vật + video mẫu, AccGiaRe / Nov', 'btn-motion'],
      ['🧡', 'Muse của huy 1', 'Thay mẫu / thay trang phục giữ mặt', 'btn-replace'],
      ['🎞', 'Shorts 3D', 'Hoạt hình dọc, giọng đọc, render về kho', 'desktop:shorts'],
      ['🎬', 'Chỉnh sửa video (OpenReel)', 'Cắt ghép, nhạc, xuất MP4', 'desktop:openreel'],
      ['🤖', 'Tự edit video (AIEV)', 'AI tự dựng video', 'desktop:aiev'],
      ['🎬', 'Kho video', 'Video đã tạo, xem và tải về', 'btn-media']
    ]],
    ['🛍 Bán hàng TikTok', 'c-sale', [
      ['🛍', 'Sản phẩm win', 'Danh sách 18:00, nhận đợt link hôm nay', 'btn-win'],
      ['🤝', 'Phòng trao đổi 2 Muse', 'Nhận WINREQ, trả kết quả Telegram', 'tm-launch'],
      ['🔥', 'Bắt trend', 'Trend TikTok Gia Bảo gợi ý', 'btn-trend']
    ]],
    ['📋 Công việc & cài đặt', 'c-work', [
      ['📋', 'Bảng việc', 'Việc đang làm, chờ duyệt, đã xong', 'btn-board'],
      ['➕', 'Giao việc chung', 'Giao cho Quản lý chia đội', 'btn-assign-general'],
      ['🗣️', 'Họp chung', 'Cả đội họp, chốt việc', 'btn-meeting'],
      ['💬', 'Phòng chatbot', 'Chat với nhân viên AI', 'btn-chat'],
      ['🧑‍💼', 'Tuyển nhân viên', 'Thêm nhân viên vào văn phòng', 'btn-hire'],
      ['🚀', 'Phase 7 · Lịch · Doanh thu', 'Lịch tự động, doanh thu, đề xuất, Muse tự duyệt', 'p7-launch'],
      ['🖥', 'Máy tính Giám đốc', 'Desktop Huy OS, mọi app con', 'btn-desktop'],
      ['⚙️', 'Cài đặt AI', 'Key Gemini / AccGiaRe / Nov, số dư', 'btn-settings']
    ]]
  ];
  var launch = document.createElement('button');
  launch.id = 'home-launch'; launch.type = 'button';
  launch.textContent = '🏠 Trang chủ';
  launch.title = 'Mở trang chủ dạng ô lớn — mỗi chức năng một ô';
  var topActions = document.querySelector('.top-actions');
  if (topActions) topActions.insertBefore(launch, topActions.firstChild);
  else document.body.appendChild(launch);

  var panel = document.createElement('section');
  panel.id = 'home-panel'; panel.setAttribute('aria-label', 'Trang chủ Văn Phòng AI');
  var html = '<div id="home-head"><div><h2>🏠 Văn Phòng AI · v2.0.38</h2>' +
    '<p>Ấn vào ô để mở chức năng. Cần xem văn phòng 3D thì ấn nút bên phải.</p></div>' +
    '<div id="home-actions"><button id="home-close" type="button">🏢 Vào văn phòng 3D</button>' +
    '<button id="home-x" type="button" title="Đóng Trang chủ, về văn phòng 3D" aria-label="Đóng Trang chủ">✕</button></div></div><div id="home-body">';
  GROUPS.forEach(function (g) {
    html += '<div class="home-group">' + g[0] + '</div><div class="home-grid">';
    g[2].forEach(function (t) {
      html += '<button type="button" class="home-tile ' + g[1] + (t[4] ? ' ' + t[4] : '') +
        '" data-home-target="' + t[3] + '"><span class="ht-icon">' + t[0] +
        '</span><span class="ht-name">' + t[1] + '</span><span class="ht-desc">' + t[2] + '</span></button>';
    });
    html += '</div>';
  });
  html += '</div>';
  panel.innerHTML = html;
  document.body.appendChild(panel);

  function open() { panel.classList.add('open'); document.body.classList.add('home-open'); }
  function close() { panel.classList.remove('open'); document.body.classList.remove('home-open'); }
  launch.onclick = open;
  panel.querySelector('#home-close').onclick = close;
  panel.querySelector('#home-x').onclick = close;
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && panel.classList.contains('open')) close();
  });
  panel.querySelectorAll('[data-home-target]').forEach(function (tile) {
    tile.onclick = function () {
      var target = tile.dataset.homeTarget;
      close();
      if (target.indexOf('desktop:') === 0) {
        var appId = target.slice(8);
        var desk = document.getElementById('btn-desktop');
        if (desk) desk.click();
        setTimeout(function () {
          var icon = document.getElementById('dicon-' + appId);
          if (icon) icon.click();
        }, 350);
        return;
      }
      var btn = document.getElementById(target);
      if (btn) btn.click();
    };
  });
  /* v2.0.13 Huy chot: mo app vao thang van phong 3D chinh, khong tu mo Trang chu/panel nao. */
})();

/* Dropdown màu theo nhóm: gắn class theo panel chứa nó, quét định kỳ
   vì nhiều panel dựng động. */
(function () {
  function tag() {
    document.querySelectorAll('select:not([data-dd-tagged])').forEach(function (s) {
      s.dataset.ddTagged = '1';
      var host = (s.closest('[id]') || {}).id || '';
      var key = (host + ' ' + s.id + ' ' + s.className).toLowerCase();
      var cls = 'dd-work';
      if (/sv-|win|sale|tm-/.test(key)) cls = 'dd-sale';
      else if (/motion|replace|shorts|openreel|media|trend/.test(key)) cls = 'dd-video';
      else if (/voice|giong|tts/.test(key)) cls = 'dd-voice';
      s.classList.add(cls);
    });
  }
  tag(); setInterval(tag, 1500);
})();
