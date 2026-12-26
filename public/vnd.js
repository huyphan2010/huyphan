'use strict';
/* v2.0.24 Huy muon tu chuyen credit ra tien Viet, hien nho gon canh gia.
   Klinkai: goi nho nhat 100⚡=10.000d (100d/⚡), goi lon nhat ~67d/⚡
   -> hien khoang ≈67–100d moi ⚡. Nov/AccGiaRe: ti gia Huy tu nhap
   trong Cai dat AI, chua nhap thi khong hien (khong bia ti gia). */
(function () {
  var rates = { novPerCredit: null, accgiarePerB: null };
  var style = document.createElement('style');
  style.textContent = '.vnd-note{font-size:.78em;opacity:.72;font-weight:400;white-space:nowrap}';
  document.head.appendChild(style);
  function num(n) { var v = Number(n); return Number.isFinite(v) ? v : null; }
  function fmtVnd(v) {
    v = num(v); if (v === null) return '';
    return Math.round(v).toLocaleString('vi-VN') + 'đ';
  }
  function note(text) { return text ? ' <small class="vnd-note">' + text + '</small>' : ''; }
  function klText(energy) {
    var e = num(energy); if (e === null || e <= 0) return '';
    var lo = Math.round(e * 1000000 / 15000); // goi lon nhat 15.000⚡=1.000.000d
    var hi = Math.round(e * 100); // goi nho nhat 100⚡=10.000d
    return lo === hi ? '≈' + fmtVnd(hi) : '≈' + fmtVnd(lo) + '–' + fmtVnd(hi);
  }
  function novText(credit) {
    var c = num(credit); if (c === null || c <= 0 || !rates.novPerCredit) return '';
    return '≈' + fmtVnd(c * rates.novPerCredit);
  }
  function accText(balanceB) {
    var b = num(balanceB); if (b === null || b <= 0 || !rates.accgiarePerB) return '';
    return '≈' + fmtVnd(b * rates.accgiarePerB);
  }
  window.VND = {
    rates: rates,
    setRates: function (r) {
      if (!r || typeof r !== 'object') return;
      rates.novPerCredit = num(r.novPerCredit) > 0 ? num(r.novPerCredit) : null;
      rates.accgiarePerB = num(r.accgiarePerB) > 0 ? num(r.accgiarePerB) : null;
    },
    fmt: fmtVnd,
    kl: function (e) { return note(klText(e)); },
    klT: klText,
    nov: function (c) { return note(novText(c)); },
    novT: novText,
    acc: function (b) { return note(accText(b)); },
    accT: accText,
  };
  fetch('/api/settings', { cache: 'no-store' }).then(function (r) { return r.json(); })
    .then(function (d) { if (d && d.vndRates) window.VND.setRates(d.vndRates); })
    .catch(function () { /* chua co ti gia thi khong hien, khong bia */ });
})();
