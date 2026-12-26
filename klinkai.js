'use strict';
/* v2.0.21 App Klinkai Shop rieng trong May tinh Giam doc (Huy chot
   23/12/2026): giao dien sao chep klinkai.shop, model/gia/bao tri lay
   dong tu GET /api/capabilities (30 giay), nang luong + job cap nhat
   3 giay. Tai lieu API Huy dan 16:00 23/12/2026 +
   https://klinkai.shop/api-docs/ — chi dung endpoint/truong trong tai
   lieu, khong doan. Key nhap trong app, luu settings, khong lo ra
   response. Nang luong chi tru khi video xong; loi khong mat nang
   luong. Upload 3 buoc moi file, poll job, tai MP4 ve ket-qua/kho. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = '2.0.21';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME_BY_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/x-m4a', '.aac': 'audio/aac' };
const LIMITS = { image: 12 * 1024 * 1024, video: 100 * 1024 * 1024, audio: 30 * 1024 * 1024 };


/* v2.0.21 catalog luu tru toan bo Klinkai (ra soat 16:09-16:13 23/12/2026,
   chi tiet KLINKAI-SHOP-LUU-TRU.txt). Chi de hien thi/so sanh; model/gia
   tru THAT luon tu capabilities/credits dong. */
const CATALOG = {
  savedAt: '2026-12-23 16:13 +07', web: 'https://klinkai.shop',
  brands: [['Piggy',1],['Kling',17],['Wan',6],['Seedance',12],['Veo',2],['PixVerse',4],
    ['Hailuo',6],['Runway',2],['Luma',3],['Pika',2],['Vidu',1],['Hunyuan',1],['Mochi',2],
    ['LTX',2],['CogVideo',2],['Minimax',1],['Sora',1],['Grok',1]].map(([name,count])=>({name,count})),
  featured: [
    {name:'Piggy',desc:'Model VIP — chuyển động mượt, chi tiết cao',badge:'VIP',energy:15},
    {name:'Kling',desc:'Chuyển động tự nhiên, ổn định',badge:'Mới',energy:10},
    {name:'Wan',desc:'Ghép ảnh nhân vật với video mẫu',badge:'Ổn định',energy:17},
    {name:'Seedance',desc:'Model cao cấp, giàu biểu cảm',badge:'VIP',energy:12},
    {name:'Seedance Fast',desc:'Tạo nhanh, tiết kiệm năng lượng',badge:'Nhanh',energy:8},
    {name:'Seedance Mini',desc:'Nhẹ, hợp thử nghiệm',badge:'Tiết kiệm',energy:6},
    {name:'Pixverse',desc:'Phong cách anime, màu sắc tươi',badge:'Anime',energy:9},
    {name:'Veo 3.1',desc:'Video kèm âm thanh, chất lượng điện ảnh',badge:'Có tiếng',energy:25},
    {name:'Model VIP',desc:'Model VIP độc quyền, chất lượng đỉnh',badge:'HOT',energy:30},
    {name:'Kling 3.0',desc:'Phiên bản mới nhất của Kling',badge:'Mới',energy:15},
    {name:'Wan 2.7',desc:'Nâng cấp từ Wan, mượt hơn',badge:'Mới',energy:18},
    {name:'Kling 2.6',desc:'Trang chủ → Kling → mặc định Kling 2.6',badge:'',energy:8.5},
    {name:'Kling 2.6 Pro',desc:'Bản Pro của Kling 2.6',badge:'Pro',energy:11.5},
    {name:'Piggy Wan 15s 60fps',desc:'Ghép ảnh nhân vật với video mẫu',badge:'',energy:20},
    {name:'Kling Motion',desc:'Chuyển động theo video mẫu',badge:'',energy:10},
    {name:'Wan Animate',desc:'Ghép ảnh nhân vật với video mẫu',badge:'',energy:17},
    {name:'Seedance 2.0',desc:'Model cao cấp, giàu biểu cảm',badge:'',energy:12},
    {name:'Veo Motion',desc:'Video kèm âm thanh',badge:'Có tiếng',energy:25},
    {name:'Seedance 1.5 Pro',desc:'Giàu biểu cảm',badge:'Pro',energy:12}],
  imageModels: [['Nano Banana',4],['Nano Banana Pro',8],['GPT Image',6],['Flux Pro',5],
    ['Flux Schnell',2],['Seedream',4],['Imagen 4',7],['Ideogram',5],['Recraft',5],['SDXL',2]]
    .map(([name,energy])=>({name,energy})),
  topup: [[100,10000],[250,25000],[550,50000],[1200,100000],[3200,250000],[7000,500000],[15000,1000000]]
    .map(([energy,vnd])=>({energy,vnd,perEnergy:Math.round(vnd/energy)})),
  tryonEnergy: 6, vipEnergy: 30, priceTableModels: 79,
  categories: ['Tất cả','TikTok','Gà & động vật','Sản phẩm','Nhân vật','Phong cảnh',
    'Tết & lễ hội','Ngoại truyện','Đồ ăn','Thời trang','Thể thao'],
  links: { home:'https://klinkai.shop/', credits:'https://klinkai.shop/#/credits',
    apiDocs:'https://klinkai.shop/api-docs/', kling26:'https://klinkai.shop/#/create/kling-26-b' },
  unsupported: {
    topup:'Nạp tiền/mã quà tặng/lịch sử/chuyển năng lượng không có API — mở trang Nạp của Klinkai.',
    opportunity:'Cơ hội TikTok Shop không có API — mở Klinkai trong Chrome.',
    tryon:'Thay đồ chưa có endpoint API trong tài liệu — mở Klinkai trong Chrome, không giả lập.',
    image:'Tạo ảnh chưa có endpoint API trong tài liệu (API chỉ tạo video) — mở Klinkai trong Chrome.',
    referral:'Giới thiệu bạn bè/Hỗ trợ/Cộng đồng (Zalo) ở trên web Klinkai.' },
};

/* Lua chon tung model (khao sat 25/12/2026, klinkai-survey-2026-12-25.md):
   uu tien du lieu dong tu capabilities (lengthOptions/qualityOptions/spec/
   studio.modes[].options), thieu thi dung bang tai lieu API. Chi truyen
   option API nhan; gia tri sai bao loi tieng Viet truoc khi tru nang luong. */
function studioModeOf(profile, modeId) {
  const modes = (profile && profile.studio && profile.studio.modes) || [];
  return modes.find((m) => m.id === modeId) || modes[0] || null;
}
function modeOptionsSpec(profile, mode) {
  if (mode && mode.options && Object.keys(mode.options).length) return mode.options;
  if (profile.id === 'happy-wan') {
    const dur = { min: 15, max: 45, default: 15 };
    const asp = { values: ['auto', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], default: 'auto' };
    const qual = { values: ['720p', '1080p'], default: '1080p' };
    const snd = { default: true };
    const id = (mode && mode.id) || 'references';
    if (id === 'edit') return { quality: qual, sound: snd };
    if (id === 'extend') return { duration: dur, quality: qual, sound: snd };
    return { duration: dur, aspectRatio: asp, quality: qual, sound: snd };
  }
  if (profile.id === 'motion-vip')
    return { quality: { values: ['480p', '720p'], default: '720p' } };
  return {};
}
function maxCountOf(profile) {
  if (!profile) return 1;
  if (profile.id === 'omni-text' || profile.kind === 'text') return 5; // web: So video tu mo ta 1-5
  return 10; // motion-vip/happy-wan/isekai toi da 10 theo API; model khac app gioi han 10/lan
}
function normalizeOptions(profile, raw) {
  const options = (raw && typeof raw === 'object') ? raw : {};
  const bad = (msg) => { const e = new Error(msg); e.httpStatus = 400; e.code = 'INVALID_OPTIONS'; throw e; };
  const pick = (label, value, values, def) => {
    if (value === undefined || value === null || value === '') return def;
    const v = values.find((x) => String(x) === String(value));
    if (v === undefined) bad(label + ' "' + value + '" không hợp lệ với model ' + profile.label +
      ' — chọn: ' + values.join(', ') + '.');
    return v;
  };
  const out = {};
  const spec = profile.spec || null;
  if (spec && (spec.resolutions || spec.durations || spec.aspect)) {
    if (spec.resolutions) out.resolution = pick('Độ phân giải', options.resolution,
      spec.resolutions, spec.defaultResolution || spec.resolutions[spec.resolutions.length - 1]);
    if (spec.durations) {
      const d = spec.durations;
      const vals = d.values || Array.from({ length: d.max - d.min + 1 }, (_, i) => d.min + i);
      out.duration = Number(pick('Độ dài', options.duration, vals, d.default));
    }
    if (spec.aspect) out.aspectRatio = pick('Khung hình', options.aspectRatio,
      spec.aspect.values, spec.aspect.default || spec.aspect.values[0]);
    return out;
  }
  if (profile.kind === 'motion') {
    if (profile.lengthOptions && Array.isArray(profile.lengthOptions.values))
      out.length = Number(pick('Độ dài tối đa', options.length,
        profile.lengthOptions.values, profile.lengthOptions.default));
    if (profile.qualityOptions && Array.isArray(profile.qualityOptions.values))
      out.quality = pick('Chất lượng', options.quality,
        profile.qualityOptions.values, profile.qualityOptions.default);
    if (profile.motionOptions) {
      out.orientation = pick('Hướng khung hình', options.orientation, ['video', 'image'], 'video');
      out.keepSound = options.keepSound === undefined ? true : !!options.keepSound;
    }
    if (profile.studio) {
      const mode = studioModeOf(profile, options.mode);
      if (options.mode && mode && mode.id !== options.mode)
        bad('Chế độ "' + options.mode + '" không có ở model ' + profile.label + '.');
      if (mode) out.mode = mode.id;
      const ms = modeOptionsSpec(profile, mode);
      if (ms.quality) out.quality = pick('Chất lượng', options.quality, ms.quality.values, ms.quality.default);
    }
    return out;
  }
  if (profile.kind === 'studio') {
    const mode = studioModeOf(profile, options.mode);
    if (options.mode && mode && mode.id !== options.mode)
      bad('Chế độ "' + options.mode + '" không có ở model ' + profile.label + '.');
    if (mode) out.mode = mode.id;
    const ms = modeOptionsSpec(profile, mode);
    if (ms.duration) {
      const d = options.duration === undefined || options.duration === ''
        ? ms.duration.default : Math.round(Number(options.duration));
      if (!Number.isFinite(d) || d < ms.duration.min || d > ms.duration.max)
        bad('Độ dài phải từ ' + ms.duration.min + ' đến ' + ms.duration.max + ' giây với model ' + profile.label + '.');
      out.duration = d;
    }
    if (ms.aspectRatio) out.aspectRatio = pick('Khung hình', options.aspectRatio, ms.aspectRatio.values, ms.aspectRatio.default);
    if (ms.quality) out.quality = pick('Chất lượng', options.quality, ms.quality.values, ms.quality.default);
    if (ms.sound) out.sound = options.sound === undefined ? ms.sound.default !== false : !!options.sound;
    return out;
  }
  if (['text', 'image', 'ingredients'].includes(profile.kind)) {
    out.aspectRatio = pick('Khung hình', options.aspectRatio, ['9:16', '16:9'], '9:16');
    out.resolution = pick('Độ phân giải', options.resolution, ['720p', '1080p'], '1080p');
  } else if (profile.kind === 'references') {
    out.resolution = pick('Độ phân giải', options.resolution, ['480p', '768p', '1080p'], '768p');
    const d = options.duration === undefined || options.duration === '' ? 6 : Math.round(Number(options.duration));
    if (!Number.isFinite(d) || d < 4 || d > 15) bad('Độ dài phải từ 4 đến 15 giây với model ' + profile.label + '.');
    out.duration = d;
  } else if (profile.kind === 'upscale') {
    out.upscale = Number(pick('Mức nâng', options.upscale, [2, 4], 2));
    out.fps = Number(pick('Khung hình/giây', options.fps, [30, 60], 30));
  }
  return out;
}

function priceOf(profile, options) {
  if (!profile) return null;
  const st = profile.studio || {};
  if (st.perSecond) {
    const q = (options && options.quality) || '1080p';
    const per = Number(st.perSecond[q] ?? st.perSecond['1080p'] ?? st.perSecond['720p']);
    // Mode edit: gia theo do dai video goc, luc tao giu cho theo 45 giay
    const dur = (options && options.mode === 'edit') ? 45
      : Number((options && options.duration) || 15);
    if (Number.isFinite(per)) return Math.max(Number(st.minPrice || 0), Math.round(per * dur * 100) / 100);
  }
  if (profile.lengthOptions && profile.lengthOptions.prices) {
    const len = (options && options.length) ?? profile.lengthOptions.default;
    const p = Number(profile.lengthOptions.prices[len]);
    if (Number.isFinite(p)) return p;
  }
  const c = Number(profile.credits);
  return Number.isFinite(c) ? c : null;
}

function createKlinkai(deps) {
  const BASE = String(process.env.KLINKAI_API_BASE || 'https://klinkai.shop').replace(/\/+$/, '');
  const CAP_TTL = Math.max(5000, Number(process.env.KLINKAI_CAP_TTL_MS || 30000));
  const CREDIT_TTL = Math.max(1000, Number(process.env.KLINKAI_CREDIT_TTL_MS || 3000));
  const POLL_MS = Math.max(1000, Number(process.env.KLINKAI_POLL_MS || 3000));
  const TIMEOUT_MS = Number(process.env.KLINKAI_TIMEOUT_MS || 2 * 60 * 60 * 1000);
  const file = path.join(deps.dataDir, 'klinkai.json');
  const running = new Map();
  let capCache = null, capInflight = null, creditCache = null, creditInflight = null;

  function read() {
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { jobs: Array.isArray(d.jobs) ? d.jobs : [] }; }
    catch (_) { return { jobs: [] }; }
  }
  function write(d) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }
  function patchJob(id, patch) {
    const d = read(); const j = d.jobs.find((x) => x.id === id);
    if (!j) return null;
    Object.assign(j, patch); write(d); return j;
  }
  function publicJob(j) {
    const { payload, ...rest } = j; return rest;
  }
  function key() { return String(deps.getKey() || '').trim(); }
  function noKey() {
    const e = new Error('Chưa có Klinkai API key — vào mục Tôi trong app Klinkai Shop dán key (Cài đặt → API → Tạo API key trên klinkai.shop).');
    e.httpStatus = 401; e.code = 'NO_KEY'; return e;
  }
  async function api(method, p, opts = {}) {
    const k = key(); if (!k && !opts.optionalAuth) throw noKey();
    let resp;
    try {
      resp = await fetch(BASE + p, { method,
        headers: { ...(k ? { Authorization: 'Bearer ' + k } : {}),
          ...(opts.json ? { 'Content-Type': 'application/json' } : {}) },
        body: opts.json ? JSON.stringify(opts.json) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs || 60000) });
    } catch (e) {
      const err = new Error('Chưa liên lạc được Klinkai Shop (mạng/timeout): ' + e.message);
      err.httpStatus = 502; err.code = 'NETWORK'; throw err;
    }
    if (opts.raw) return resp;
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(String(data.message || ('Klinkai báo lỗi HTTP ' + resp.status)));
      err.httpStatus = resp.status; err.code = String(data.code || 'KLINKAI_ERROR');
      throw err;
    }
    return data;
  }
  async function capabilities(force) {
    if (!force && capCache && Date.now() - capCache.at < CAP_TTL) return capCache.data;
    if (capInflight && !force) return capInflight;
    capInflight = (async () => {
      const data = await api('GET', '/api/capabilities');
      capCache = { at: Date.now(), data };
      return data;
    })();
    try { return await capInflight; } finally { capInflight = null; }
  }
  async function credits(force) {
    if (!force && creditCache && Date.now() - creditCache.at < CREDIT_TTL) return creditCache.data;
    if (creditInflight && !force) return creditInflight;
    creditInflight = (async () => {
      const data = await api('GET', '/api/credits');
      creditCache = { at: Date.now(), data };
      return data;
    })();
    try { return await creditInflight; } finally { creditInflight = null; }
  }
  async function queue() {
    try { return await api('GET', '/api/queue', { timeoutMs: 15000 }); }
    catch (_) { return null; }
  }

  async function uploadBuffer(buf, name, mime, kind, sourceUrl) {
    if (buf.length > (LIMITS[kind] || LIMITS.image)) {
      const e = new Error('File ' + name + ' quá lớn (giới hạn ' +
        Math.round((LIMITS[kind] || LIMITS.image) / 1048576) + 'MB cho ' + kind + ').');
      e.httpStatus = 413; throw e;
    }
    const init = await api('POST', '/api/uploads/init',
      { json: { kind, name: String(name).slice(0, 200), mime, size: buf.length,
        ...(sourceUrl ? { sourceUrl } : {}) } });
    const absolute = /^https?:\/\//i.test(String(init.url || ''));
    const put = await fetch(absolute ? init.url : BASE + init.url, { method: 'PUT',
      headers: { ...(init.headers || {}), ...(absolute ? {} : { Authorization: 'Bearer ' + key() }) },
      body: buf, signal: AbortSignal.timeout(300000) });
    if (!put.ok) throw new Error('Tải file ' + name + ' lên Klinkai thất bại: HTTP ' + put.status);
    const done = await api('POST', '/api/uploads/' + encodeURIComponent(init.id) + '/complete');
    return done.id || init.id;
  }
  function decodeFile(f) {
    const m = String(f.dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!m) { const e = new Error('File ' + (f.name || '') + ' không hợp lệ.'); e.httpStatus = 400; throw e; }
    const buf = Buffer.from(m[2], 'base64');
    const ext = path.extname(String(f.name || '')).toLowerCase();
    return { buf, mime: f.mime || m[1] || MIME_BY_EXT[ext] || 'application/octet-stream',
      name: String(f.name || ('file' + ext)).replace(/[\\/]/g, '_').slice(0, 200) };
  }
  /* Huy 25/12/2026: dan link TikTok (ke ca rut gon vt./vm.) phai tai
     video ve ngay, hien preview phat duoc trong o video mau; loi phai
     noi ly do that + buoc tiep theo, khong de o trong im lang.
     Route POST /api/klinkai/tiktok-preview {url} tra video base64 de
     frontend dua vao files[] nhu file tai len (an Tao dung lai file
     do, khong tai lai lan hai, khong tru nang luong khi lay preview). */
  const TIKTOK_HINT = 'Thử mở link trên TikTok, copy link đầy đủ dạng ' +
    'https://www.tiktok.com/@ten/video/123... rồi dán lại; kiểm tra video còn công khai ' +
    '(không riêng tư/đã xóa). Nếu vẫn không được, tải video về máy rồi bấm ' +
    '"Thêm video mẫu" để tải file lên.';
  const tiktokErr = (msg, status, code, hint) => {
    const e = new Error(msg); e.httpStatus = status || 502;
    e.code = code || 'TIKTOK_FAILED'; e.hint = hint || TIKTOK_HINT; return e;
  };
  function parseTiktokUrl(raw) {
    let text = String(raw || '').trim();
    const found = text.match(/https?:\/\/[^\s"'<>]+/i);
    if (found) text = found[0].replace(/[)\].,;]+$/, '');
    else if (/^(vt|vm|www|m)\.tiktok\.com\//i.test(text) || /^tiktok\.com\//i.test(text))
      text = 'https://' + text;
    let u;
    try { u = new URL(text); } catch (_) {
      throw tiktokErr('Link TikTok chưa đúng dạng — dán link video TikTok nhé.', 400, 'TIKTOK_BAD_URL');
    }
    const host = u.hostname.toLowerCase();
    if (host !== 'tiktok.com' && !host.endsWith('.tiktok.com'))
      throw tiktokErr('Đây không phải link TikTok (' + host + ') — chỉ nhận link tiktok.com ' +
        '(vt.tiktok.com, vm.tiktok.com, www.tiktok.com...).', 400, 'TIKTOK_BAD_HOST');
    if (!u.pathname || u.pathname === '/')
      throw tiktokErr('Link TikTok này chưa trỏ tới video nào.', 400, 'TIKTOK_BAD_URL');
    return u.href;
  }
  const isShortTiktok = (url) => {
    try { return /^(vt|vm)\.tiktok\.com$/i.test(new URL(url).hostname); } catch (_) { return false; }
  };
  async function resolveTiktokUrl(original) {
    if (!isShortTiktok(original)) return { finalUrl: original, resolved: false };
    // KLINKAI_TIKTOK_RESOLVE_BASE chi de test mock redirect tren may local.
    const override = String(process.env.KLINKAI_TIKTOK_RESOLVE_BASE || '').replace(/\/+$/, '');
    const u = new URL(original);
    let current = override ? override + u.pathname + u.search : original;
    try {
      for (let i = 0; i < 6; i++) {
        const resp = await fetch(current, { redirect: 'manual',
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
            Accept: 'text/html' },
          signal: AbortSignal.timeout(20000) });
        const loc = resp.headers.get('location');
        try { if (resp.body) await resp.body.cancel(); } catch (_) {}
        if (![301, 302, 303, 307, 308].includes(resp.status) || !loc) break;
        current = new URL(loc, current).href;
        let cu; try { cu = new URL(current); } catch (_) { break; }
        if (/(^|\.)tiktok\.com$/i.test(cu.hostname) && !isShortTiktok(current)) break;
      }
    } catch (e) {
      return { finalUrl: original, resolved: false, resolveError: String(e.message || e) };
    }
    let finalUrl = current;
    if (override && finalUrl.startsWith(override)) {
      const fu = new URL(finalUrl);
      finalUrl = 'https://www.tiktok.com' + fu.pathname + fu.search;
    }
    try {
      const fu = new URL(finalUrl);
      if (fu.hostname.toLowerCase() !== 'tiktok.com' && !fu.hostname.toLowerCase().endsWith('.tiktok.com'))
        return { finalUrl: original, resolved: false, resolveError: 'link rút gọn chuyển sang ' + fu.hostname };
    } catch (_) { return { finalUrl: original, resolved: false, resolveError: 'link rút gọn không mở được' }; }
    return { finalUrl, resolved: finalUrl !== original };
  }
  async function fetchTiktokVideoOnce(url) {
    const timeoutMs = Math.max(5000, Number(process.env.KLINKAI_TIKTOK_TIMEOUT_MS || 120000));
    const resp = await api('POST', '/api/tiktok/video', { json: { url }, raw: true, timeoutMs });
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({}));
      throw tiktokErr('Klinkai không lấy được video TikTok (HTTP ' + resp.status + ')' +
        (data.message ? ': ' + String(data.message).slice(0, 300) : '') + '.',
        resp.status, String(data.code || 'TIKTOK_FAILED'));
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const mime = String(resp.headers.get('content-type') || 'video/mp4').split(';')[0].trim() || 'video/mp4';
    if (!buf.length)
      throw tiktokErr('Klinkai trả về file video rỗng cho link TikTok này.', 502, 'TIKTOK_EMPTY');
    if (!/^video\//i.test(mime) && mime !== 'application/octet-stream')
      throw tiktokErr('Klinkai không trả video cho link này (nhận ' + mime + ') — ' +
        'có thể TikTok đang chặn hoặc video không còn công khai.', 502, 'TIKTOK_NOT_VIDEO');
    return { buf, mime: /^video\//i.test(mime) ? mime : 'video/mp4' };
  }
  /* Thu link da resolve truoc (link rut gon vt./vm. hay bi chan), loi
     thi thu link goc, va nguoc lai voi link day du. */
  async function fetchTiktokVideo(rawUrl) {
    const original = parseTiktokUrl(rawUrl);
    if (!key()) { const e = noKey(); e.hint = 'Vào mục Tôi trong app Klinkai Shop dán API key rồi dán link lại.'; throw e; }
    const r = await resolveTiktokUrl(original);
    const candidates = [];
    if (r.finalUrl && r.finalUrl !== original) candidates.push(r.finalUrl, original);
    else candidates.push(original);
    const errors = [];
    for (const cand of candidates) {
      try {
        const out = await fetchTiktokVideoOnce(cand);
        return { ...out, originalUrl: original, finalUrl: r.finalUrl || original,
          usedUrl: cand, resolved: !!r.resolved, tried: candidates };
      } catch (e) { errors.push(e); }
    }
    const last = errors[errors.length - 1];
    const triedNote = candidates.length > 1
      ? ' Đã thử cả link đầy đủ (' + r.finalUrl + ') và link rút gọn gốc mà vẫn không được.'
      : (r.resolveError ? ' Không mở được link rút gọn (' + r.resolveError + ') nên đã thử link gốc.' : '');
    throw tiktokErr(String(last.message || last) + triedNote,
      last.httpStatus || 502, last.code || 'TIKTOK_FAILED', last.hint || TIKTOK_HINT);
  }
  function tiktokFileName(finalUrl) {
    const m = String(finalUrl || '').match(/\/video\/(\d+)/);
    return m ? 'tiktok-' + m[1] + '.mp4' : 'tiktok-mau.mp4';
  }
  async function tiktokPreview(rawUrl) {
    const out = await fetchTiktokVideo(rawUrl);
    const maxBytes = Math.max(1024,
      Number(process.env.KLINKAI_TIKTOK_PREVIEW_MAX_BYTES || 60 * 1024 * 1024));
    if (out.buf.length > maxBytes)
      throw tiktokErr('Video TikTok này nặng ' + Math.round(out.buf.length / 1048576) +
        'MB, quá giới hạn xem trước ' + Math.round(maxBytes / 1048576) +
        'MB trong app nên chưa đưa vào ô video mẫu được.', 413, 'TIKTOK_TOO_BIG',
        'Để nguyên link rồi ấn Tạo video — app vẫn tải phía sau (tối đa 100MB); ' +
        'hoặc tải video về máy rồi bấm "Thêm video mẫu" để tải file lên.');
    return { ok: true, name: tiktokFileName(out.finalUrl), mime: out.mime,
      size: out.buf.length, dataUrl: 'data:' + out.mime + ';base64,' + out.buf.toString('base64'),
      finalUrl: out.finalUrl, sourceUrl: out.originalUrl, resolved: out.resolved,
      note: 'Đã tải video TikTok về ô video mẫu — xem/phát ngay trong ô, ấn Tạo sẽ dùng file này.' };
  }
  async function tiktokUpload(url) {
    const out = await fetchTiktokVideo(url);
    return uploadBuffer(out.buf, tiktokFileName(out.finalUrl), out.mime, 'video', out.originalUrl);
  }

  /* Dung payload pairs/items dung kind cua model theo tai lieu muc 7.
     files: [{slot, kind, name, mime, dataUrl}] da upload thanh ids theo slot. */
  function buildBody(profile, body, idsBySlot, tiktokVideoId) {
    const kind = profile.kind;
    const prompt = String(body.prompt || '').trim();
    const name = String(body.name || '').trim().slice(0, 200) || undefined;
    const options = (body.options && typeof body.options === 'object') ? body.options : {};
    const images = idsBySlot.image || [];
    const videos = [...(idsBySlot.video || []), ...(tiktokVideoId ? [tiktokVideoId] : [])];
    const bad = (msg) => { const e = new Error(msg); e.httpStatus = 400; throw e; };
    if (kind === 'motion') {
      const pair = { name };
      if (profile.backImage) {
        if (images.length !== 2) bad('Model Wan VIP cần đúng 2 ảnh: mặt trước và mặt sau.');
        pair.imageIds = images;
      } else if (images.length > 1) pair.imageIds = images;
      else if (images.length === 1) pair.imageId = images[0];
      else bad('Thiếu ảnh nhân vật — thêm ảnh rồi tạo nhé.');
      if (body.templateId) pair.templateId = String(body.templateId);
      else if (videos.length) pair.videoId = videos[0];
      else bad('Thiếu video mẫu — thêm video mẫu, dán link TikTok hoặc chọn mẫu có sẵn.');
      if (profile.prompt && prompt) pair.prompt = prompt.slice(0, 6000);
      const out = { profileId: profile.id, pairs: [pair] };
      const opts = normalizeOptions(profile, options);
      if (Object.keys(opts).length) out.options = opts;
      return out;
    }
    if (kind === 'studio') {
      const media = {};
      for (const [slot, ids] of Object.entries(idsBySlot)) if (ids.length) media[slot] = ids;
      if (tiktokVideoId) { media.video = [...(media.video || []), tiktokVideoId]; }
      const item = { media, name };
      if (body.templateId) item.templateId = String(body.templateId);
      if (profile.prompt || profile.id === 'happy-wan') { if (prompt) item.prompt = prompt.slice(0, 25000); }
      const opts = normalizeOptions(profile, options);
      return { profileId: profile.id, items: [item], ...(Object.keys(opts).length ? { options: opts } : {}) };
    }
    const item = { name };
    if (kind === 'text') {
      if (!prompt) bad('Thiếu mô tả video (prompt).');
      item.prompt = prompt.slice(0, 2500);
    } else if (kind === 'image') {
      if (!images.length) bad('Thiếu ảnh khung đầu.');
      if (!prompt) bad('Thiếu mô tả video (prompt).');
      item.imageId = images[0]; item.prompt = prompt.slice(0, 2500);
    } else if (kind === 'ingredients' || kind === 'references') {
      const max = kind === 'ingredients' ? 3 : 9;
      if (!images.length || images.length > max) bad('Cần 1–' + max + ' ảnh tham chiếu.');
      if (!prompt) bad('Thiếu mô tả video (prompt).');
      item.imageIds = images; item.prompt = prompt.slice(0, 2500);
    } else if (kind === 'upscale') {
      if (body.sourceJobId) item.sourceJobId = String(body.sourceJobId);
      else if (videos.length) item.videoId = videos[0];
      else bad('Thiếu video cần nâng chất lượng.');
      if (prompt) item.prompt = prompt.slice(0, 2500);
    } else bad('Model kind "' + kind + '" chưa hỗ trợ trong app.');
    const opts = normalizeOptions(profile, options);
    return { profileId: profile.id, items: [item], ...(Object.keys(opts).length ? { options: opts } : {}) };
  }

  async function downloadJobVideo(providerId) {
    // Redirect 302 sang link MP4 co han: khong gui Authorization sang host khac
    let resp = await fetch(BASE + '/api/jobs/' + encodeURIComponent(providerId) + '/video?download=1',
      { headers: { Authorization: 'Bearer ' + key() }, redirect: 'manual',
        signal: AbortSignal.timeout(300000) });
    for (let i = 0; i < 5 && [301, 302, 303, 307, 308].includes(resp.status); i++) {
      const loc = resp.headers.get('location');
      if (!loc) break;
      const next = new URL(loc, BASE);
      const sameHost = next.origin === new URL(BASE).origin;
      resp = await fetch(next, { redirect: 'manual',
        headers: sameHost ? { Authorization: 'Bearer ' + key() } : {},
        signal: AbortSignal.timeout(300000) });
    }
    if (!resp.ok) throw new Error('Tải video kết quả từ Klinkai lỗi HTTP ' + resp.status);
    return Buffer.from(await resp.arrayBuffer());
  }

  async function runJob(jobId) {
    if (running.has(jobId)) return;
    const ctl = { cancelled: false }; running.set(jobId, ctl);
    try {
      let job = read().jobs.find((x) => x.id === jobId);
      if (!job) return;
      if (!job.providerJobId) {
        patchJob(jobId, { status: 'submitting', error: '' });
        const out = await api('POST', '/api/jobs', { json: job.payload });
        const jid = out.jobs && out.jobs[0] && out.jobs[0].id;
        if (!jid) throw new Error('Klinkai không trả mã job. Bấm Thử lại nhé.');
        job = patchJob(jobId, { providerJobId: String(jid), status: 'queued',
          balanceAfter: out.balance ?? null, freeUsed: out.freeUsed || 0 });
        creditCache = null;
      }
      const started = job.startedAt || Date.now();
      for (;;) {
        if (ctl.cancelled) {
          patchJob(jobId, { status: 'cancelled', finishedAt: Date.now(),
            chargeText: 'Đã dừng chờ trong app. Job phía Klinkai có thể vẫn chạy; năng lượng chỉ trừ khi video xong — xem mục Kết quả/Klinkai để tải về.',
            error: 'Huy đã hủy chờ kết quả trong app.' });
          return;
        }
        const out = await api('GET', '/api/jobs/' + encodeURIComponent(job.providerJobId));
        const pj = out.job || {};
        const st = String(pj.status || '').toLowerCase();
        const elapsedSec = Math.round((Date.now() - started) / 1000);
        const progress = pj.hasVideo ? 100
          : st === 'queued' ? 8 : st === 'submitting' ? 20 : st === 'processing' ? Math.min(95, 30 + Math.round(elapsedSec / 6)) : job.progress || 5;
        job = patchJob(jobId, { status: st || 'processing', progress, elapsedSec,
          canRetry: !!pj.canRetry, canRestore: !!pj.canRestore,
          expiresAt: pj.expiresAt || null, providerError: pj.error || null }) || job;
        if (pj.hasVideo) {
          const buf = await downloadJobVideo(job.providerJobId);
          const saved = deps.saveResultFile(buf, { kind: 'video',
            title: 'klinkai-' + (job.name || job.modelLabel || job.modelId), ext: '.mp4' });
          const rel = saved.rel.split(path.sep).join('/');
          const entry = deps.registerMedia({
            id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            type: 'video', source: 'klinkai', creator: 'Klinkai Shop',
            creatorId: 'klinkai', origin: 'klinkai', taskId: null,
            prompt: String(job.prompt || job.modelLabel || '').slice(0, 4000),
            model: job.modelId, filePath: saved.rel, fileName: path.basename(saved.rel),
            width: null, height: null, codec: null, framingWarning: '',
            duration: null, aspect: '', status: 'review', createdAt: Date.now(),
            providerJobId: job.providerJobId, productName: '', productLink: '',
            trendName: '', trendLink: '', characterName: '',
            parentMediaId: null, rootMediaId: null, version: 1, editInstruction: '',
            reviewRefs: [] });
          patchJob(jobId, { status: 'done', progress: 100, finishedAt: Date.now(),
            mediaId: entry.id, filePath: rel,
            chargeText: job.freeUsed ? 'Dùng lượt miễn phí, không trừ năng lượng.'
              : 'Đã trừ ' + job.costEnergy + '⚡ năng lượng Klinkai cho video này.',
            error: '' });
          creditCache = null;
          return;
        }
        if (st === 'failed' || st === 'unknown') {
          patchJob(jobId, { status: st, finishedAt: Date.now(),
            error: 'Klinkai tạo video thất bại' + (pj.error ? ' (' + pj.error + ')' : '') + '.',
            chargeText: 'Video lỗi không mất năng lượng.' });
          creditCache = null;
          return;
        }
        if (Date.now() - started > TIMEOUT_MS) {
          patchJob(jobId, { status: 'error', finishedAt: Date.now(),
            error: 'Klinkai xử lý quá lâu. Bấm Thử lại để hỏi tiếp đúng job cũ.',
            chargeText: 'Job vẫn có thể đang chạy phía Klinkai; năng lượng chỉ trừ khi video xong.' });
          return;
        }
        await sleep(POLL_MS);
      }
    } catch (err) {
      patchJob(jobId, { status: 'error', finishedAt: Date.now(),
        error: String(err.message || err).slice(0, 600),
        chargeText: err.code === 'INSUFFICIENT_CREDITS'
          ? 'Không đủ năng lượng, chưa tạo video nào, không mất năng lượng.'
          : 'Chưa rõ trạng thái phía Klinkai — bấm Thử lại để hỏi tiếp/ tạo lại an toàn. Video lỗi không mất năng lượng.' });
    } finally { running.delete(jobId); }
  }

  async function createJob(body) {
    const caps = await capabilities(false);
    const profile = (caps.profiles || []).find((p) => p.id === (body && body.profileId));
    if (!profile) { const e = new Error('Model Klinkai không có trong danh sách tài khoản.'); e.httpStatus = 400; throw e; }
    if (profile.maintenance) {
      const e = new Error('Model ' + (profile.label || profile.id) + ' đang bảo trì phía Klinkai, tạm không nhận video mới. Không mất năng lượng.');
      e.httpStatus = 503; e.code = 'MODEL_MAINTENANCE'; throw e;
    }
    const maxCount = maxCountOf(profile);
    const count = Math.max(1, Math.min(maxCount, Math.round(Number(body.count) || 1)));
    if (Math.round(Number(body.count) || 1) > maxCount) {
      const e = new Error('Model ' + (profile.label || profile.id) + ' tạo tối đa ' + maxCount +
        ' video mỗi lần — giảm số lượng xuống ' + maxCount + ' rồi tạo tiếp đợt nữa.');
      e.httpStatus = 400; e.code = 'TOO_MANY_COUNT'; throw e;
    }
    const cleanOptions = normalizeOptions(profile, body.options);
    const unitCost = priceOf(profile, cleanOptions);
    const cost = unitCost === null ? null : Math.round(unitCost * count * 100) / 100;
    const cred = await credits(true).catch(() => null);
    const balance = cred && Number.isFinite(Number(cred.balance)) ? Number(cred.balance) : null;
    const freeRuns = cred ? cred.freeRuns || null : null;
    if (!body.confirmEnergy || Number(body.expectedEnergy) !== Number(cost)) {
      const e = new Error('Cần xác nhận năng lượng: ' + cost + '⚡ cho video ' + (profile.label || profile.id) + '.');
      e.httpStatus = 409; e.needConfirmEnergy = true;
      e.estimate = { costEnergy: cost, unitEnergy: unitCost, count, balance, freeRuns, modelId: profile.id,
        modelLabel: profile.label || profile.id, free: !!profile.free };
      throw e;
    }
    const idsBySlot = {};
    for (const f of (Array.isArray(body.files) ? body.files : [])) {
      const kind = ['image', 'video', 'audio'].includes(f.kind) ? f.kind : 'image';
      const slot = String(f.slot || kind).slice(0, 40);
      const dec = decodeFile(f);
      const id = await uploadBuffer(dec.buf, dec.name, dec.mime, kind);
      (idsBySlot[slot] = idsBySlot[slot] || []).push(id);
    }
    let tiktokVideoId = null;
    // Da lay preview thi file nam trong files[] (slot video) -> dung lai,
    // khong tai TikTok lan hai. Con link ma chua lay preview thi tai o day.
    if (body.tiktokUrl && !(idsBySlot.video || []).length && !body.templateId)
      tiktokVideoId = await tiktokUpload(String(body.tiktokUrl).trim());
    const payload = buildBody(profile, body, idsBySlot, tiktokVideoId);
    const made = [];
    for (let bi = 0; bi < count; bi++) {
    const id = 'klinkai-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const job = { id, modelId: profile.id, modelLabel: profile.label || profile.id,
      kind: profile.kind, name: (String(body.name || '').slice(0, 190) + (count > 1 ? ' (' + (bi + 1) + '/' + count + ')' : '')),
      prompt: String(body.prompt || '').slice(0, 4000), payload,
      status: 'submitting', progress: 3, providerJobId: null,
      costEnergy: unitCost, batchIndex: bi + 1, batchCount: count, freeUsed: 0, balanceAfter: null,
      canRetry: false, canRestore: false, expiresAt: null, providerError: null,
      error: '', chargeText: '', mediaId: null, filePath: '',
      createdAt: Date.now(), startedAt: Date.now(), finishedAt: null, elapsedSec: 0 };
    const d = read(); d.jobs.unshift(job); d.jobs = d.jobs.slice(0, 300); write(d);
    made.push(job);
    runJob(id).catch(() => {});
    }
    const first = publicJob(made[0]); first.batchJobs = made.map(publicJob);
    return first;
  }

  async function state(force) {
    const hasKey = !!key();
    let caps = null, cred = null, q = null, error = '';
    if (hasKey) {
      try { caps = await capabilities(!!force); } catch (e) { error = e.message; }
      try { cred = await credits(!!force); } catch (e) { error = error || e.message; }
      q = await queue();
    }
    return { ok: true, version: VERSION, hasKey,
      keyLast4: hasKey ? key().slice(-4) : '',
      profiles: caps ? caps.profiles || [] : [],
      defaultProfileId: caps ? caps.defaultProfileId || null : null,
      down: caps ? caps.down || null : null,
      credits: cred, queue: q, error,
      jobs: read().jobs.map(publicJob),
      catalog: CATALOG,
      refresh: { jobBalanceSeconds: 3, modelSeconds: 30, shareSeconds: 3 },
      note: 'Model/giá năng lượng/bảo trì lấy thẳng từ Klinkai capabilities; năng lượng chỉ trừ khi video xong, video lỗi không mất năng lượng.' };
  }

  async function connectionRow() {
    if (!key()) return { id: 'klinkai', label: '⚡ Klinkai Shop', status: 'not_configured',
      detail: 'Chưa có Klinkai API key — mở app Klinkai Shop trong Máy tính Giám đốc, mục Tôi, dán key.' };
    try {
      const [caps, cred] = await Promise.all([capabilities(false), credits(false)]);
      const profiles = caps.profiles || [];
      const maint = profiles.filter((p) => p.maintenance);
      return { id: 'klinkai', label: '⚡ Klinkai Shop',
        status: maint.length && maint.length === profiles.length ? 'error' : maint.length ? 'warning' : 'ok',
        detail: profiles.length + ' model · năng lượng còn ' +
          (cred && cred.balance !== undefined ? Number(cred.balance).toLocaleString('vi-VN') + '⚡' : 'chưa rõ') +
          (maint.length ? ' · đang bảo trì: ' + maint.map((p) => p.label || p.id).join(', ') : ' · không model nào bảo trì') +
          ' (capabilities + credits, không tốn năng lượng).',
        balance: cred ? cred.balance ?? null : null, total: profiles.length,
        maintenance: maint.map((p) => p.label || p.id) };
    } catch (e) {
      return { id: 'klinkai', label: '⚡ Klinkai Shop', status: 'unknown',
        detail: 'Chưa kiểm tra được Klinkai Shop: ' + String(e.message || e).slice(0, 300) };
    }
  }

  async function handle(req, res, pathname, url, sendJson, readJsonBody) {
    const fail = (err) => sendJson(res, err.httpStatus || 500,
      { ok: false, error: String(err.message || err), code: err.code || null,
        hint: err.hint || null,
        needConfirmEnergy: !!err.needConfirmEnergy, estimate: err.estimate || null });
    try {
      if (pathname === '/api/klinkai/state' && req.method === 'GET') {
        sendJson(res, 200, await state(url.searchParams.get('refresh') === '1')); return true;
      }
      if (pathname === '/api/klinkai/key' && req.method === 'POST') {
        readJsonBody(req, res, 65536, async (body) => {
          try {
            const k = String((body && body.apiKey) || '').trim();
            if (!k || /\s/.test(k)) return sendJson(res, 400, { error: 'Dán đủ Klinkai API key (smk_…) nhé.' });
            deps.setKey(k); capCache = null; creditCache = null;
            sendJson(res, 200, await state(true));
          } catch (err) { fail(err); }
        }); return true;
      }
      if (pathname === '/api/klinkai/key' && req.method === 'DELETE') {
        deps.setKey(''); capCache = null; creditCache = null;
        sendJson(res, 200, await state(false)); return true;
      }
      if (pathname === '/api/klinkai/tiktok-preview' && req.method === 'POST') {
        // Lay video TikTok ve xem truoc trong o video mau; khong tao job,
        // khong tru nang luong. Loi tra {error, hint} ro ly do + buoc tiep.
        readJsonBody(req, res, 65536, async (body) => {
          try { sendJson(res, 200, await tiktokPreview(body && body.url)); }
          catch (err) { fail(err); }
        }); return true;
      }
      if (pathname === '/api/klinkai/create' && req.method === 'POST') {
        readJsonBody(req, res, 160 * 1024 * 1024, async (body) => {
          try { sendJson(res, 200, { ok: true, job: await createJob(body || {}) }); }
          catch (err) { fail(err); }
        }); return true;
      }
      if (pathname === '/api/klinkai/templates' && req.method === 'GET') {
        // v2.0.21: Trending/Kham pha luon co video mau nhu web. Thu khong key
        // truoc (API tra 401 thi bao ro can key), co key thi gom mau tu moi
        // model co thu vien (Motion Vip/Happy Wan/Isekai) + showcase cong dong.
        const sort = url.searchParams.get('sort') || 'trending';
        const category = url.searchParams.get('category') || '';
        const wantProfile = url.searchParams.get('profileId') || '';
        const tries = [];
        const addTry = (profileId, library) => {
          const qs = new URLSearchParams({ sort });
          if (profileId) qs.set('profileId', profileId);
          if (library) qs.set('library', library);
          if (category) qs.set('category', category);
          if (url.searchParams.get('mode') && profileId === wantProfile) qs.set('mode', url.searchParams.get('mode'));
          tries.push({ profileId, library, qs });
        };
        if (wantProfile) addTry(wantProfile, '');
        addTry('', 'showcase'); addTry('motion-vip', ''); addTry('happy-wan', ''); addTry('isekai', '');
        const seen = new Set(); const items = []; let lastErr = null;
        for (const t of tries) {
          try {
            const data = await api('GET', '/api/templates?' + t.qs, { optionalAuth: true });
            for (const it of (data.items || data.templates || [])) {
              const id = String(it.id || '');
              if (!id || seen.has(id)) continue; seen.add(id);
              items.push({ ...it, profileId: it.profileId || t.profileId || wantProfile || 'motion-vip',
                library: t.library || it.library || '' });
            }
            if (wantProfile && items.length && t.profileId === wantProfile) break;
          } catch (e) { lastErr = e; if (!key()) break; }
        }
        if (!items.length && lastErr) {
          sendJson(res, key() ? 200 : 401, { ok: false, items: [],
            error: key() ? 'Chưa tải được mẫu Klinkai: ' + lastErr.message
              : 'Klinkai API cần API key mới xem được video mẫu Trending/Khám phá — vào mục Tôi dán key (Cài đặt → API → Tạo API key trên klinkai.shop).' });
          return true;
        }
        sendJson(res, 200, { ok: true, items }); return true;
      }
      const tm = pathname.match(/^\/api\/klinkai\/templates\/([^/]+)\/(thumb|video|result|sample)(?:\/(\d+))?$/);
      if (tm && req.method === 'GET') {
        const qs = new URLSearchParams();
        for (const k of ['profileId', 'mode', 'library'])
          if (url.searchParams.get(k)) qs.set(k, url.searchParams.get(k));
        const p = '/api/templates/' + tm[1] + '/' + tm[2] + (tm[3] ? '/' + tm[3] : '') +
          (qs.toString() ? '?' + qs : '');
        const resp = await api('GET', p, { raw: true, timeoutMs: 120000, optionalAuth: true });
        if (!resp.ok) { sendJson(res, resp.status, { error: 'Không xem được mẫu này (' + resp.status + ').' }); return true; }
        const buf = Buffer.from(await resp.arrayBuffer());
        res.writeHead(200, { 'Content-Type': resp.headers.get('content-type') || 'application/octet-stream',
          'Content-Length': buf.length, 'Cache-Control': 'private, max-age=300' });
        res.end(buf); return true;
      }
      if (pathname === '/api/klinkai/jobs/remote' && req.method === 'GET') {
        const data = await api('GET', '/api/jobs');
        sendJson(res, 200, { ok: true, jobs: data.jobs || [] }); return true;
      }
      const jm = pathname.match(/^\/api\/klinkai\/jobs\/([^/]+)\/(retry|restore|hide|cancel)$/);
      if (jm && req.method === 'POST') {
        readJsonBody(req, res, 65536, async () => {
          try {
            const job = read().jobs.find((x) => x.id === jm[1]);
            if (!job) return sendJson(res, 404, { error: 'Không thấy job Klinkai này.' });
            if (jm[2] === 'cancel') {
              const ctl = running.get(jm[1]);
              if (ctl) ctl.cancelled = true;
              else patchJob(jm[1], { status: 'cancelled', finishedAt: Date.now(),
                error: 'Huy đã hủy chờ job trong app.',
                chargeText: 'Năng lượng chỉ trừ khi video xong phía Klinkai.' });
              return sendJson(res, 200, { ok: true, jobs: read().jobs.map(publicJob) });
            }
            if (!job.providerJobId) {
              if (jm[2] === 'retry') {
                patchJob(jm[1], { status: 'submitting', error: '', startedAt: Date.now(), finishedAt: null });
                runJob(jm[1]).catch(() => {});
                return sendJson(res, 200, { ok: true, jobs: read().jobs.map(publicJob) });
              }
              return sendJson(res, 400, { error: 'Job chưa có mã phía Klinkai.' });
            }
            const out = await api('POST', '/api/jobs/' + encodeURIComponent(job.providerJobId) + '/' + jm[2]);
            if (jm[2] === 'retry' && out.job && out.job.id) {
              patchJob(jm[1], { providerJobId: String(out.job.id), status: 'queued',
                error: '', startedAt: Date.now(), finishedAt: null, progress: 8 });
              creditCache = null;
              runJob(jm[1]).catch(() => {});
            } else if (jm[2] === 'restore') {
              patchJob(jm[1], { status: 'processing', error: '', startedAt: Date.now(), finishedAt: null });
              runJob(jm[1]).catch(() => {});
            } else if (jm[2] === 'hide') {
              const d = read(); d.jobs = d.jobs.filter((x) => x.id !== jm[1]); write(d);
            }
            sendJson(res, 200, { ok: true, jobs: read().jobs.map(publicJob) });
          } catch (err) { fail(err); }
        }); return true;
      }
      return false;
    } catch (err) { fail(err); return true; }
  }

  for (const j of read().jobs) {
    if (['queued', 'submitting', 'processing'].includes(j.status) && (j.providerJobId || j.payload))
      runJob(j.id).catch(() => {});
  }
  return { handle, state, connectionRow, priceOf, _buildBody: buildBody, _normalizeOptions: normalizeOptions, _maxCountOf: maxCountOf,
    _tiktokPreview: tiktokPreview, _parseTiktokUrl: parseTiktokUrl };
}
module.exports = { createKlinkai, priceOf, normalizeOptions, maxCountOf, CATALOG };
