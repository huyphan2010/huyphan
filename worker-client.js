'use strict';
/* v2.0.38 Worker online (máy Huy): app local nhận việc nặng từ bản online
   Vercel qua hàng đợi worker. Giao thức đúng bản online:
     POST /api/worker/heartbeat
     POST /api/worker/claim
     GET  /api/worker/files?path=<path>          (tải file online về máy Huy)
     POST /api/worker/jobs/:id/progress          {percent,stage,workerId}
     POST /api/worker/jobs/:id/file-chunk        {name,index,total,contentBase64}
     POST /api/worker/jobs/:id/result            (header X-Worker-Token)
   Job {id,type,payload}; result {status:'done'|'error',result|error}
   kèm file {name,contentBase64} <=3MB khi có (thumbnail).
   CHỈ allowlist: echo, ffmpeg-probe, ffmpeg-thumbnail, ffmpeg-concat,
   ffmpeg-convert. Không chạy lệnh tùy ý: mọi tham số ffmpeg đều qua
   validate khoảng an toàn, execFile không shell.
   payload.inputs: [{source:'online'|'local', path}]; payload.path cũ = local
   (trong ket-qua/data). Online path dạng 'ket-qua/<rel>' hoặc
   'data/uploads/<name>', tải về trần 100MB/file.
   Kết quả ghép/chuyển video upload theo chunk thô <=2MB, tổng <=100MB;
   file kết quả cũng giữ trong ket-qua/worker-local/ trên máy Huy.
   Token không bao giờ log / trả ra API dạng rõ.
   Lỗi mạng/auth: backoff, không sập app, ghi trạng thái gần nhất cho UI. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const crypto = require('crypto');

const MAX_RESULT_FILE_BYTES = 3 * 1024 * 1024;        // legacy base64 (thumbnail)
const MAX_ONLINE_INPUT_BYTES = 100 * 1024 * 1024;      // trần tải file online /file
const MAX_LOCAL_INPUT_BYTES = 200 * 1024 * 1024;      // trần file local /file
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;            // trần tổng upload kết quả
const CHUNK_BYTES = 2 * 1024 * 1024;                  // chunk thô tối đa 2MB
const ALLOWED_TYPES = ['echo', 'ffmpeg-probe', 'ffmpeg-thumbnail',
  'ffmpeg-concat', 'ffmpeg-convert', 'migrate-inventory', 'migrate-export'];
const VIDEO_EXTS = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v',
  '.mpg', '.mpeg', '.wmv', '.flv', '.ts'];

function cleanOnlineWorkerSettings(raw) {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  let url = typeof r.url === 'string' ? r.url.trim().slice(0, 500) : '';
  url = normalizeOnlineUrl(url) || url.replace(/\/+$/, '');
  const poll = Number(r.pollMs);
  return {
    enabled: !!r.enabled,
    url,
    token: typeof r.token === 'string' ? r.token.trim().slice(0, 500) : '',
    // v2.0.38 tối ưu miễn phí 24h: mặc định hỏi việc 45 giây/lần lúc rảnh,
    // sàn 30 giây (cấu hình cũ 5 giây tự nâng lên, không cần Huy sửa tay)
    // để không vượt trần lượt gọi Vercel Hobby khi chạy cả ngày.
    pollMs: Number.isFinite(poll) ? Math.max(30000, Math.min(300000, Math.round(poll))) : 45000,
  };
}

/* Chuẩn hoá URL bản online: chỉ http/https, bỏ dấu / cuối, bỏ tên file
   .html nếu Huy dán cả trang panel (vd .../online-jobs.html). Trả '' nếu
   không phải URL http/https hợp lệ. */
function normalizeOnlineUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch (_) { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  let p = u.pathname.replace(/\/+$/, '');
  if (/\.html?$/i.test(p)) p = p.replace(/\/[^/]*$/, '');
  return u.origin + p;
}

function publicOnlineWorkerSettings(raw) {
  const c = cleanOnlineWorkerSettings(raw);
  return {
    enabled: c.enabled,
    url: c.url,
    hasToken: !!c.token,
    tokenLast4: c.token ? c.token.slice(-4) : '',
    pollMs: c.pollMs,
    allowedTypes: ALLOWED_TYPES.slice(),
  };
}

function isInsideDir(file, dir) {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/* Giải payload.path thành file thật NẰM TRONG các thư mục cho phép.
   - Đường dẫn tuyệt đối: phải nằm trong 1 root cho phép.
   - Đường dẫn tương đối: thử lần lượt từng root (bỏ tiền tố ket-qua/ hoặc
     data/ nếu có). Chặn path traversal (../) và symlink trỏ ra ngoài bằng
     realpath. Trả {full, root, rel} hoặc ném Error rõ ràng. */
function resolveAllowedFile(inputPath, roots) {
  const raw = String(inputPath || '').trim();
  if (!raw) throw new Error('Thiếu payload.path (đường dẫn file trong ket-qua/data).');
  const cleanRoots = (roots || []).filter(Boolean).map((r) => path.resolve(r));
  const candidates = [];
  if (path.isAbsolute(raw)) {
    candidates.push(path.resolve(raw));
  } else {
    const rel = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    cleanRoots.forEach((root) => {
      candidates.push(path.resolve(root, rel));
      // Bỏ tiền tố tên thư mục gốc: "ket-qua/x.mp4" -> root ket-qua + x.mp4
      const base = path.basename(root);
      if (rel === base || rel.startsWith(base + '/')) {
        candidates.push(path.resolve(root, rel.slice(base.length + 1)));
      }
    });
  }
  let sawOutside = false;
  for (const cand of candidates) {
    const root = cleanRoots.find((r) => isInsideDir(cand, r));
    if (!root) { sawOutside = true; continue; }
    let real;
    try { real = fs.realpathSync(cand); } catch (_) { continue; }
    let realRoot = root;
    try { realRoot = fs.realpathSync(root); } catch (_) {}
    if (!isInsideDir(real, realRoot)) { sawOutside = true; continue; }
    let st;
    try { st = fs.statSync(real); } catch (_) { continue; }
    if (!st.isFile()) continue;
    return { full: real, root: realRoot, rel: path.relative(realRoot, real).split(path.sep).join('/'), size: st.size };
  }
  if (sawOutside) {
    throw new Error('payload.path nằm ngoài thư mục cho phép (ket-qua/data) — worker từ chối để tránh đọc file ngoài app.');
  }
  throw new Error('Không thấy file payload.path trong ket-qua/data của app local: ' + raw.slice(0, 200));
}

/* Đường dẫn file online hợp lệ: chỉ 'ket-qua/<rel>' hoặc 'data/uploads/<name>',
   không '..', không tuyệt đối, không ký tự lạ. Trả path đã chuẩn hoá hoặc ném. */
function cleanOnlinePath(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/');
  if (!s || s.length > 500 || s.startsWith('/') || /^[a-zA-Z]:/.test(s)) {
    throw new Error('Đường dẫn file online không hợp lệ: ' + s.slice(0, 200));
  }
  const parts = s.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error('Đường dẫn file online không hợp lệ (chứa đoạn rỗng/../.): ' + s.slice(0, 200));
  }
  const okRoot = (parts[0] === 'ket-qua' && parts.length >= 2) ||
    (parts[0] === 'data' && parts[1] === 'uploads' && parts.length >= 3);
  if (!okRoot) {
    throw new Error('File online chỉ được nằm trong ket-qua/ hoặc data/uploads/: ' + s.slice(0, 200));
  }
  if (!/^[\p{L}\p{N} ._+\-()[\]\/]+$/u.test(s)) {
    throw new Error('Đường dẫn file online chứa ký tự không cho phép: ' + s.slice(0, 200));
  }
  return s;
}

function runFileCapture(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs || 30000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''),
          error: err ? String(err.message || err).slice(0, 300) : null,
          code: err && typeof err.code !== 'undefined' ? err.code : 0 });
      });
  });
}

function deriveFfprobePath(ffmpegPath) {
  const f = String(ffmpegPath || 'ffmpeg');
  const base = path.basename(f);
  if (/^ffmpeg(\.exe)?$/i.test(base)) {
    const probe = base.replace(/^ffmpeg/i, 'ffprobe');
    const dir = path.dirname(f);
    return dir && dir !== '.' ? path.join(dir, probe) : probe;
  }
  return 'ffprobe';
}

/* ---- validate options ghép/chuyển video (khoảng an toàn, sai là báo rõ) ---- */
function intInRange(value, name, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.round(n) !== n || n < min || n > max) {
    throw new Error('options.' + name + ' phải là số nguyên ' + min + '..' + max +
      ' (nhận được: ' + String(value).slice(0, 40) + ').');
  }
  return n;
}
function evenDim(value, name, fallback) {
  const n = intInRange(value, name, 240, 1920, fallback);
  if (n !== null && n !== undefined && n % 2 !== 0) {
    throw new Error('options.' + name + ' phải là số chẵn 240..1920 (nhận được: ' + n + ').');
  }
  return n;
}
function clampEven(n, min, max) {
  let v = Math.round(Number(n) || min);
  v = Math.max(min, Math.min(max, v));
  if (v % 2 !== 0) v = v >= max ? v - 1 : v + 1;
  return v;
}

/* Chuẩn hoá options theo meta đoạn đầu khi thiếu width/height. */
function cleanVideoOptions(rawOptions, firstMeta, isConcat) {
  const o = (rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions))
    ? rawOptions : {};
  let width = evenDim(o.width, 'width', null);
  let height = evenDim(o.height, 'height', null);
  const mw = firstMeta && firstMeta.width ? firstMeta.width : 720;
  const mh = firstMeta && firstMeta.height ? firstMeta.height : 1280;
  if (width === null && height === null) {
    width = clampEven(mw, 240, 1920);
    height = clampEven(mh, 240, 1920);
  } else if (width === null) {
    width = clampEven(height * mw / mh, 240, 1920);
  } else if (height === null) {
    height = clampEven(width * mh / mw, 240, 1920);
  }
  const fps = intInRange(o.fps, 'fps', 12, 60, 30);
  const crf = intInRange(o.crf, 'crf', 14, 32, 18);
  let transition = 'cut';
  let xfadeSec = 0.5;
  let audio = 'each';
  if (isConcat) {
    transition = o.transition === undefined || o.transition === null || o.transition === ''
      ? 'cut' : String(o.transition);
    if (transition !== 'cut' && transition !== 'xfade') {
      throw new Error('options.transition chỉ nhận "cut" hoặc "xfade" (nhận được: ' +
        transition.slice(0, 40) + ').');
    }
    if (o.xfadeSec !== undefined && o.xfadeSec !== null && o.xfadeSec !== '') {
      xfadeSec = Number(o.xfadeSec);
      if (!Number.isFinite(xfadeSec) || xfadeSec < 0.1 || xfadeSec > 2) {
        throw new Error('options.xfadeSec phải nằm trong 0.1..2 giây (nhận được: ' +
          String(o.xfadeSec).slice(0, 40) + ').');
      }
    }
    audio = o.audio === undefined || o.audio === null || o.audio === '' ? 'each' : String(o.audio);
    if (audio !== 'each' && audio !== 'first' && audio !== 'none') {
      throw new Error('options.audio chỉ nhận "each", "first" hoặc "none" (nhận được: ' +
        audio.slice(0, 40) + ').');
    }
  } else if (o.audio !== undefined && o.audio !== null && o.audio !== '') {
    audio = String(o.audio) === 'none' ? 'none' : 'each';
  }
  return { width, height, fps, crf, transition, xfadeSec, audio };
}

function slugifyTitle(title, fallback) {
  const s = String(title || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60).replace(/-+$/g, '');
  return s || fallback;
}

function fmtSec(n) { return Math.round(Number(n) * 1000) / 1000; }

/* Nhịp chờ tick kế tiếp (v2.0.38): có job -> 0 nhận tiếp ngay; rảnh ->
   dùng pollMs server trả về nếu có, sàn 30 giây; server không trả ->
   dùng pollMs cấu hình (đã clamp sàn 30 giây). */
function nextPollDelay(serverPollMs, cfgPollMs, hasJob) {
  if (hasJob) return 0;
  const srv = Number(serverPollMs);
  if (Number.isFinite(srv) && srv > 0) {
    return Math.max(30000, Math.min(300000, Math.round(srv)));
  }
  const cfg = Number(cfgPollMs);
  return Number.isFinite(cfg) ? Math.max(30000, Math.min(300000, Math.round(cfg))) : 45000;
}

function createOnlineWorker(opts) {
  const o = opts || {};
  const getSettings = typeof o.getSettings === 'function' ? o.getSettings : () => ({});
  const resultsDir = o.resultsDir || '';
  const dataDir = o.dataDir || '';
  const getFfmpegPath = typeof o.getFfmpegPath === 'function' ? o.getFfmpegPath : () => 'ffmpeg';
  const getFfprobePath = typeof o.getFfprobePath === 'function'
    ? o.getFfprobePath : () => deriveFfprobePath(getFfmpegPath());
  const version = String(o.version || '');
  const log = typeof o.log === 'function' ? o.log : () => {};
  const workerId = String(o.workerId || ('may-huy-' + os.hostname())).slice(0, 80);

  const state = {
    running: false,      // vòng lặp đang bật (app đang mở)
    busy: false,         // đang xử lý 1 job / đang gọi API
    lastSeen: null,      // lần heartbeat/claim thành công gần nhất (ISO)
    lastError: null,     // {at, message, auth}
    lastJob: null,       // {id, type, status, at, error}
    jobsDone: 0,
    jobsError: 0,
    nextRetryAt: null,
    consecutiveErrors: 0,
    lastHeartbeatAt: 0,
  };
  let timer = null;
  let stopped = true;

  function cfg() {
    try { return cleanOnlineWorkerSettings(getSettings()); }
    catch (_) { return cleanOnlineWorkerSettings(null); }
  }
  function configured(c) { return !!(c && c.url && normalizeOnlineUrl(c.url) && c.token); }

  function status() {
    const c = cfg();
    return {
      ok: true,
      version,
      workerId,
      running: state.running,
      busy: state.busy,
      enabled: c.enabled,
      configured: configured(c),
      url: c.url,
      hasToken: !!c.token,
      tokenLast4: c.token ? c.token.slice(-4) : '',
      pollMs: c.pollMs,
      allowedTypes: ALLOWED_TYPES.slice(),
      lastSeen: state.lastSeen,
      lastError: state.lastError,
      lastJob: state.lastJob,
      jobsDone: state.jobsDone,
      jobsError: state.jobsError,
      nextRetryAt: state.nextRetryAt,
    };
  }

  function recordError(err) {
    const auth = !!(err && (err.status === 401 || err.status === 403));
    state.lastError = {
      at: new Date().toISOString(),
      auth,
      message: (auth ? 'Bản online từ chối token worker (HTTP ' + err.status + ') — kiểm tra lại token đã dán. '
        : '') + String((err && err.message) || err || 'Lỗi không rõ').slice(0, 400),
    };
    return state.lastError;
  }

  async function api(c, pathname, body, timeoutMs) {
    const base = normalizeOnlineUrl(c.url);
    if (!base) throw new Error('URL bản online chưa đúng (cần dạng https://...vercel.app).');
    if (!c.token) throw new Error('Chưa dán token worker.');
    const limit = timeoutMs || 20000;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), limit);
    let res;
    try {
      res = await fetch(base + pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Worker-Token': c.token },
        body: JSON.stringify(body || {}),
        signal: ctrl.signal,
      });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        throw new Error('Bản online không trả lời sau ' + Math.round(limit / 1000) + ' giây (timeout).');
      }
      throw new Error('Không nối được bản online: ' + String((e && e.message) || e).slice(0, 200));
    } finally { clearTimeout(t); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(String((data && data.error) || ('HTTP ' + res.status)).slice(0, 300));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* Báo tiến độ về bản online, throttle ~1 lần/5 giây (v2.0.38 tiết kiệm lượt gọi). Lỗi progress
     (kể cả bản online cũ chưa có endpoint) không bao giờ làm hỏng job. */
  function makeProgress(c, jobId) {
    let lastAt = 0;
    let lastPercent = -1;
    const canSend = !!(jobId && configured(c));
    function send(percent, stage, force) {
      if (!canSend) return;
      const p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
      const now = Date.now();
      if (!force && (now - lastAt < 5000 || p === lastPercent)) return;
      lastAt = now;
      lastPercent = p;
      api(c, '/api/worker/jobs/' + encodeURIComponent(jobId) + '/progress',
        { percent: p, stage: String(stage || '').slice(0, 200), workerId }, 15000)
        .catch(() => {});
    }
    return send;
  }

  /* Tải 1 file online về destFile, trần 25MB (kiểm cả content-length lẫn
     byte thật khi stream). onFraction(0..1) khi biết tổng dung lượng. */
  async function downloadOnlineFile(c, onlinePath, destFile, onFraction) {
    const base = normalizeOnlineUrl(c.url);
    if (!base || !c.token) {
      throw new Error('Job cần tải file từ bản online nhưng Worker chưa cấu hình URL/token.');
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 180000);
    let res;
    try {
      res = await fetch(base + '/api/worker/files?path=' + encodeURIComponent(onlinePath), {
        method: 'GET',
        headers: { 'X-Worker-Token': c.token },
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(t);
      if (e && e.name === 'AbortError') throw new Error('Tải file online ' + onlinePath + ' quá 180 giây (timeout).');
      throw new Error('Không tải được file online ' + onlinePath + ': ' +
        String((e && e.message) || e).slice(0, 200));
    }
    if (!res.ok) {
      clearTimeout(t);
      const data = await res.json().catch(() => ({}));
      const err = new Error('Bản online không cho tải file ' + onlinePath + ' (HTTP ' + res.status + ')' +
        (data && data.error ? ': ' + String(data.error).slice(0, 200) : '') + '.');
      err.status = res.status;
      throw err;
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_ONLINE_INPUT_BYTES) {
      clearTimeout(t);
      try { await res.body.cancel(); } catch (_) {}
      throw new Error('File online ' + onlinePath + ' nặng ' + Math.round(declared / 1048576 * 10) / 10 +
        'MB, vượt trần 25MB/file của worker — không tải.');
    }
    let received = 0;
    const out = fs.createWriteStream(destFile);
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > MAX_ONLINE_INPUT_BYTES) {
          try { await reader.cancel(); } catch (_) {}
          throw new Error('File online ' + onlinePath + ' vượt trần 25MB/file của worker — đã dừng tải.');
        }
        if (!out.write(Buffer.from(value))) {
          await new Promise((r) => out.once('drain', r));
        }
        if (onFraction && Number.isFinite(declared) && declared > 0) {
          onFraction(Math.min(1, received / declared));
        }
      }
      await new Promise((resolve, reject) => {
        out.end((e) => (e ? reject(e) : resolve()));
      });
    } catch (e) {
      try { out.destroy(); } catch (_) {}
      try { fs.rmSync(destFile, { force: true }); } catch (_) {}
      if (e && e.name === 'AbortError') {
        throw new Error('Tải file online ' + onlinePath + ' quá 180 giây (timeout).');
      }
      throw e;
    } finally { clearTimeout(t); }
    if (!received) throw new Error('File online ' + onlinePath + ' tải về rỗng (0 byte).');
    return received;
  }

  function info() {
    return { platform: process.platform, node: process.version, appVersion: version,
      types: ALLOWED_TYPES.slice() };
  }

  async function heartbeat(c) {
    const data = await api(c, '/api/worker/heartbeat', { workerId, info: info() });
    state.lastSeen = new Date().toISOString();
    state.lastHeartbeatAt = Date.now();
    state.lastError = null;
    state.consecutiveErrors = 0;
    return data;
  }

  /* Kiểm tra kết nối thật (nút trong Cài đặt AI). override {url, token}:
     token để trống = dùng token đã lưu. Không lưu gì ở đây. */
  async function test(override) {
    const saved = cfg();
    const c = cleanOnlineWorkerSettings({
      enabled: saved.enabled,
      url: override && typeof override.url === 'string' && override.url.trim() ? override.url : saved.url,
      token: override && typeof override.token === 'string' && override.token.trim() ? override.token : saved.token,
      pollMs: saved.pollMs,
    });
    if (!c.url || !normalizeOnlineUrl(c.url)) {
      const e = new Error('Chưa có URL bản online đúng dạng https://... — dán URL rồi bấm Kiểm tra lại.');
      recordError(e); throw e;
    }
    if (!c.token) {
      const e = new Error('Chưa dán token worker — dán token rồi bấm Kiểm tra lại.');
      recordError(e); throw e;
    }
    try {
      const data = await heartbeat(c);
      return { ok: true, workerId, url: c.url, lastSeen: state.lastSeen,
        onlineWorker: (data && data.worker) || null,
        message: 'Kết nối bản online thành công — máy Huy đã báo danh worker, bản online sẽ thấy chấm xanh "Máy Huy đang online".' };
    } catch (e) {
      recordError(e);
      throw e;
    }
  }

  async function probeVersion(cmd) {
    const r = await runFileCapture(cmd, ['-version'], 15000);
    const first = String(r.stdout || r.stderr || '').split(/\r?\n/)[0].trim();
    return { cmd: String(cmd), ok: r.ok && !!first, version: first ? first.slice(0, 200) : null,
      error: r.ok ? null : (r.error || 'Không chạy được') };
  }

  /* ffprobe 1 file: duration/khổ/có tiếng hay không. */
  async function probeMedia(file, label) {
    const r = await runFileCapture(getFfprobePath(),
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], 30000);
    if (!r.ok) {
      throw new Error('ffprobe không đọc được file ' + label + ': ' +
        String(r.stderr || r.error || '').slice(0, 300));
    }
    let parsed = {};
    try { parsed = JSON.parse(r.stdout || '{}'); } catch (_) {}
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const v = streams.find((s) => s.codec_type === 'video') || null;
    const a = streams.find((s) => s.codec_type === 'audio') || null;
    const fmt = parsed.format || {};
    let duration = Number(fmt.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      duration = v ? Number(v.duration) : NaN;
    }
    return {
      format: fmt.format_name || null,
      durationSec: Number.isFinite(duration) && duration > 0 ? duration : null,
      bitRate: fmt.bit_rate ? Number(fmt.bit_rate) : null,
      width: v && v.width ? Number(v.width) : null,
      height: v && v.height ? Number(v.height) : null,
      hasVideo: !!v,
      hasAudio: !!a,
      streams: streams.slice(0, 8).map((s) => ({
        codecType: s.codec_type || null, codec: s.codec_name || null,
        width: s.width || null, height: s.height || null,
        durationSec: s.duration ? Number(s.duration) : null,
      })),
    };
  }

  /* Chuẩn hoá payload.inputs (hoặc payload.path cũ) thành danh sách
     {source, path}. Kiểm số lượng theo loại job. */
  function cleanInputs(payload, min, max, typeLabel) {
    let list = null;
    if (Array.isArray(payload.inputs) && payload.inputs.length) {
      list = payload.inputs;
    } else if (payload.path) {
      list = [{ source: 'local', path: payload.path }];
    }
    if (!list) {
      throw new Error('Job ' + typeLabel + ' thiếu payload.inputs (danh sách file đầu vào).');
    }
    if (list.length < min || list.length > max) {
      throw new Error('Job ' + typeLabel + ' cần ' + (min === max ? 'đúng ' + min : min + '..' + max) +
        ' file đầu vào (nhận được ' + list.length + ').');
    }
    return list.map((item, i) => {
      const it = (item && typeof item === 'object') ? item : {};
      const source = it.source === undefined || it.source === null || it.source === ''
        ? 'local' : String(it.source);
      if (source !== 'online' && source !== 'local') {
        throw new Error('inputs[' + i + '].source chỉ nhận "online" hoặc "local" (nhận được: ' +
          source.slice(0, 40) + ').');
      }
      const p = String(it.path || '').trim();
      if (!p) throw new Error('inputs[' + i + '] thiếu path.');
      return { source, path: source === 'online' ? cleanOnlinePath(p) : p };
    });
  }

  /* Đưa từng input về file thật trên máy: online thì tải về tmpDir (trần
     25MB), local thì resolve trong ket-qua/data (trần 200MB). Trả
     [{file, label, source, size}]. progressBase..progressSpan cho tải file. */
  async function materializeInputs(c, inputs, tmpDir, progress, progressBase, progressSpan) {
    const out = [];
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i];
      const stage = 'Đang tải file ' + (i + 1) + '/' + inputs.length + ' từ bản online';
      if (input.source === 'online') {
        const ext = path.extname(input.path).toLowerCase();
        const dest = path.join(tmpDir, 'input-' + i + (VIDEO_EXTS.includes(ext) ? ext : '.bin'));
        progress(progressBase + progressSpan * i / inputs.length, stage);
        const size = await downloadOnlineFile(c, input.path, dest, (frac) => {
          progress(progressBase + progressSpan * (i + frac) / inputs.length, stage);
        });
        out.push({ file: dest, label: input.path, source: 'online', size });
      } else {
        const f = resolveAllowedFile(input.path, [resultsDir, dataDir]);
        if (f.size > MAX_LOCAL_INPUT_BYTES) {
          throw new Error('File local ' + f.rel + ' nặng ' + Math.round(f.size / 1048576) +
            'MB, vượt trần ' + Math.round(MAX_LOCAL_INPUT_BYTES / 1048576) + 'MB/file của worker.');
        }
        out.push({ file: f.full, label: f.rel, source: 'local', size: f.size });
      }
    }
    return out;
  }

  function checkVideoExts(inputs) {
    inputs.forEach((input, i) => {
      const ext = path.extname(String(input.path)).toLowerCase();
      if (!VIDEO_EXTS.includes(ext)) {
        throw new Error('inputs[' + i + '] không phải file video được hỗ trợ (' +
          (ext || 'không có đuôi file') + '): ' + String(input.path).slice(0, 200) +
          '. Chỉ nhận: ' + VIDEO_EXTS.join(' '));
      }
    });
  }

  /* Chạy ffmpeg (execFile, không shell), parse time= từ stderr ra % thật,
     giữ đuôi stderr để báo lỗi rút gọn. */
  function runFfmpeg(args, timeoutMs, totalSec, onPercent) {
    return new Promise((resolve) => {
      let tail = '';
      let lastPercent = -1;
      const child = execFile(getFfmpegPath(), args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
        (err) => {
          const timedOut = !!(err && err.killed && err.signal);
          resolve({ ok: !err, tail, timedOut,
            error: err ? String(err.message || err).slice(0, 300) : null });
        });
      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          const s = String(chunk);
          tail = (tail + s).slice(-16384);
          if (onPercent && totalSec > 0) {
            const matches = [...s.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
            if (matches.length) {
              const m = matches[matches.length - 1];
              const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
              const pct = Math.max(0, Math.min(100, Math.round(sec / totalSec * 100)));
              if (pct !== lastPercent) { lastPercent = pct; onPercent(pct); }
            }
          }
        });
      }
      if (child.stdin) { try { child.stdin.end(); } catch (_) {} }
    });
  }

  function ffmpegErrorText(tail) {
    const lines = String(tail || '').split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^frame=/.test(l) && !/^size=/.test(l));
    return lines.slice(-3).join(' | ').slice(0, 400);
  }

  /* Upload file kết quả theo chunk tuần tự; trả {filePath, fileUrl} từ
     response chunk cuối. */
  async function uploadResultChunks(c, jobId, filePath, fileName, progress, base, span) {
    const size = fs.statSync(filePath).size;
    const total = Math.max(1, Math.ceil(size / CHUNK_BYTES));
    const fd = fs.openSync(filePath, 'r');
    let last = {};
    try {
      for (let index = 0; index < total; index++) {
        const len = Math.min(CHUNK_BYTES, size - index * CHUNK_BYTES);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, index * CHUNK_BYTES);
        try {
          last = await api(c, '/api/worker/jobs/' + encodeURIComponent(jobId) + '/file-chunk',
            { name: fileName, index, total, contentBase64: buf.toString('base64') }, 120000);
        } catch (e) {
          throw new Error('Tải kết quả lên bản online lỗi ở phần ' + (index + 1) + '/' + total +
            ': ' + String((e && e.message) || e).slice(0, 300));
        }
        progress(base + span * (index + 1) / total,
          'Đang tải kết quả lên bản online (' + (index + 1) + '/' + total + ')');
      }
    } finally { try { fs.closeSync(fd); } catch (_) {} }
    return { filePath: (last && last.filePath) || null, fileUrl: (last && last.fileUrl) || null };
  }

  /* Ghép (concat) / chuyển (convert) video thật bằng ffmpeg máy Huy. */
  async function runVideoJob(c, job, payload, isConcat) {
    const typeLabel = isConcat ? 'ffmpeg-concat' : 'ffmpeg-convert';
    const inputs = cleanInputs(payload, isConcat ? 2 : 1, isConcat ? 12 : 1, typeLabel);
    checkVideoExts(inputs);
    const title = String(payload.title || '').trim().slice(0, 120) ||
      (isConcat ? 'Video ghép' : 'Video chuyển đổi');
    const progress = makeProgress(c, job && job.id);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpai-worker-'));
    try {
      progress(2, isConcat ? 'Đang chuẩn bị ghép video' : 'Đang chuẩn bị chuyển video', true);
      const files = await materializeInputs(c, inputs, tmpDir, progress, 2, 13);
      const metas = [];
      for (const f of files) {
        const meta = await probeMedia(f.file, f.label);
        if (!meta.hasVideo || !meta.width || !meta.height) {
          throw new Error('File ' + f.label + ' không có luồng hình video đọc được — không ' +
            (isConcat ? 'ghép' : 'chuyển') + ' được.');
        }
        if (!meta.durationSec || meta.durationSec <= 0) {
          throw new Error('Không đọc được thời lượng của file ' + f.label + '.');
        }
        if (meta.durationSec > 1800) {
          throw new Error('File ' + f.label + ' dài ' + Math.round(meta.durationSec) +
            ' giây, vượt trần 1800 giây/file của worker.');
        }
        metas.push({ ...f, ...meta });
      }
      const sumDur = metas.reduce((s, m) => s + m.durationSec, 0);
      if (sumDur > 3600) {
        throw new Error('Tổng thời lượng các đoạn ' + Math.round(sumDur) +
          ' giây, vượt trần 3600 giây của worker.');
      }
      const opt = cleanVideoOptions(payload.options, metas[0], isConcat);
      const n = metas.length;

      /* Chuyển cảnh xfade: nếu đoạn ngắn hơn xfadeSec thì rút ngắn chuyển
         cảnh cho vừa (tối đa 45% đoạn ngắn nhất) thay vì lỗi. */
      let effXfade = opt.xfadeSec;
      if (isConcat && opt.transition === 'xfade') {
        const minDur = Math.min(...metas.map((m) => m.durationSec));
        effXfade = Math.min(opt.xfadeSec, Math.max(0.05, minDur * 0.45));
      }
      const totalSec = isConcat && opt.transition === 'xfade'
        ? sumDur - (n - 1) * effXfade : sumDur;

      /* Filtergraph: chuẩn hoá từng đoạn về đúng khổ/fps/yuv420p, tiếng
         48kHz stereo đúng độ dài đoạn (thiếu tiếng -> im lặng). */
      const filters = [];
      metas.forEach((m, i) => {
        const d = fmtSec(m.durationSec);
        filters.push('[' + i + ':v]scale=' + opt.width + ':' + opt.height +
          ':force_original_aspect_ratio=decrease,pad=' + opt.width + ':' + opt.height +
          ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=' + opt.fps + ',format=yuv420p,settb=AVTB' +
          ',trim=duration=' + d + ',setpts=PTS-STARTPTS' +
          ',tpad=stop_mode=clone:stop_duration=1,trim=duration=' + d +
          ',setpts=PTS-STARTPTS[v' + i + ']');
        if (opt.audio === 'each' || (!isConcat && opt.audio !== 'none')) {
          if (m.hasAudio) {
            filters.push('[' + i + ':a]aresample=48000,' +
              'aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:' + d +
              ',asetpts=PTS-STARTPTS,apad=whole_dur=' + d + '[a' + i + ']');
          } else {
            filters.push('anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:' + d +
              ',asetpts=PTS-STARTPTS[a' + i + ']');
          }
        }
      });
      const wantAudio = opt.audio !== 'none';
      if (!isConcat) {
        filters.push('[v0]null[vout]');
        if (wantAudio) filters.push('[a0]anull[aout]');
      } else if (opt.transition === 'cut') {
        if (opt.audio === 'each') {
          const pads = metas.map((_, i) => '[v' + i + '][a' + i + ']').join('');
          filters.push(pads + 'concat=n=' + n + ':v=1:a=1[vout][aout]');
        } else {
          const pads = metas.map((_, i) => '[v' + i + ']').join('');
          filters.push(pads + 'concat=n=' + n + ':v=1:a=0[vout]');
        }
      } else {
        /* xfade chain: offset từ duration thật từng đoạn. */
        let vPrev = 'v0';
        let cum = metas[0].durationSec;
        for (let i = 1; i < n; i++) {
          const offset = fmtSec(cum - effXfade);
          const vOut = i === n - 1 ? 'vout' : 'vx' + i;
          filters.push('[' + vPrev + '][v' + i + ']xfade=transition=fade:duration=' +
            fmtSec(effXfade) + ':offset=' + offset + '[' + vOut + ']');
          vPrev = vOut;
          cum += metas[i].durationSec - effXfade;
        }
        if (opt.audio === 'each') {
          let aPrev = 'a0';
          for (let i = 1; i < n; i++) {
            const aOut = i === n - 1 ? 'aout' : 'ax' + i;
            filters.push('[' + aPrev + '][a' + i + ']acrossfade=d=' + fmtSec(effXfade) +
              '[' + aOut + ']');
            aPrev = aOut;
          }
        }
      }
      if (isConcat && opt.audio === 'first') {
        const d = fmtSec(totalSec);
        if (metas[0].hasAudio) {
          filters.push('[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo' +
            ',apad,atrim=0:' + d + ',asetpts=PTS-STARTPTS[aout]');
        } else {
          filters.push('anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:' + d +
            ',asetpts=PTS-STARTPTS[aout]');
        }
      }

      const fileName = slugifyTitle(title, isConcat ? 'video-ghep' : 'video-chuyen') +
        '-' + Date.now().toString(36) + '.mp4';
      const tmpOut = path.join(tmpDir, 'out.mp4');
      const args = ['-hide_banner', '-nostdin', '-y'];
      metas.forEach((m) => { args.push('-i', m.file); });
      args.push('-filter_complex', filters.join(';'), '-map', '[vout]');
      if (wantAudio) args.push('-map', '[aout]');
      args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(opt.crf),
        '-pix_fmt', 'yuv420p', '-r', String(opt.fps));
      if (wantAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
      args.push('-movflags', '+faststart', tmpOut);

      const stageRun = isConcat ? 'Đang ghép video trên máy Huy' : 'Đang chuyển video trên máy Huy';
      progress(15, stageRun, true);
      const timeoutMs = Math.min(2 * 3600 * 1000,
        Math.max(600 * 1000, Math.ceil(totalSec * 15) * 1000));
      const r = await runFfmpeg(args, timeoutMs, totalSec, (pct) => {
        progress(15 + 70 * pct / 100, stageRun + ' (' + pct + '%)');
      });
      if (!r.ok || !fs.existsSync(tmpOut) || !fs.statSync(tmpOut).size) {
        const why = r.timedOut
          ? 'quá thời gian chờ ' + Math.round(timeoutMs / 60000) + ' phút'
          : ffmpegErrorText(r.tail) || r.error || 'không rõ nguyên nhân';
        throw new Error('ffmpeg ' + (isConcat ? 'ghép' : 'chuyển') + ' video thất bại: ' + why);
      }

      /* Giữ bản kết quả trên máy Huy để lấy tay được kể cả khi không
         upload nổi. */
      let localPath = null;
      let localFull = tmpOut;
      if (resultsDir) {
        const localDir = path.join(resultsDir, 'worker-local');
        fs.mkdirSync(localDir, { recursive: true });
        localFull = path.join(localDir, fileName);
        fs.copyFileSync(tmpOut, localFull);
        localPath = 'ket-qua/worker-local/' + fileName;
      }
      const fileSize = fs.statSync(localFull).size;
      const outMeta = await probeMedia(localFull, fileName).catch(() => ({}));
      const result = {
        title, kind: 'video', fileName, fileSize,
        durationSec: outMeta.durationSec ? fmtSec(outMeta.durationSec) : fmtSec(totalSec),
        width: outMeta.width || opt.width,
        height: outMeta.height || opt.height,
        localPath, workerId, at: new Date().toISOString(),
      };
      if (isConcat) {
        result.transition = opt.transition;
        if (opt.transition === 'xfade') result.xfadeSec = fmtSec(effXfade);
        result.audio = opt.audio;
        result.inputCount = n;
      }
      if (fileSize > MAX_UPLOAD_BYTES) {
        progress(100, 'Video xong nhưng quá nặng để gửi lên bản online', true);
        return { status: 'error',
          error: 'Video kết quả nặng ' + Math.round(fileSize / 1048576 * 10) / 10 +
            'MB, vượt trần 100MB gửi lên bản online — không upload. ' +
            'Hãy giảm khổ (width/height) hoặc tăng crf rồi chạy lại. ' +
            (localPath ? 'File vẫn giữ trên máy Huy tại ' + localPath + '.' : ''),
          result };
      }
      if (!job || !job.id || !configured(c)) {
        throw new Error('Chưa cấu hình URL/token Worker nên không gửi được kết quả lên bản online.' +
          (localPath ? ' File kết quả đã giữ tại ' + localPath + '.' : ''));
      }
      progress(85, 'Đang tải kết quả lên bản online', true);
      const uploaded = await uploadResultChunks(c, job.id, localFull, fileName, progress, 85, 15);
      result.filePath = uploaded.filePath;
      if (uploaded.fileUrl) result.fileUrl = uploaded.fileUrl;
      progress(100, 'Hoàn tất', true);
      return { status: 'done', result };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }


  /* Chuyển toàn bộ dữ liệu máy Huy lên online (v2.0.36): kiểm kê +
     xuất data/*.json (trừ settings.json chứa key) và ket-qua/*,
     file <=100MB, upload theo chunk, manifest gửi kèm result để
     bản online hợp nhất chống trùng. Không xoá gì ở máy. */
  const MIGRATE_SKIP = new Set(['settings.json', 'online-auth.json',
    'worker-jobs.json', 'company-chat.json', 'meetings.json']);
  function migrateInventory() {
    const items = [];
    const skipped = [];
    const walk = (dir, relBase) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        const rel = relBase + '/' + e.name;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (['chrome-render-profile', 'render-gpu', 'review-frames',
            'replace-ref-cache', 'worker-local'].includes(e.name)) {
            skipped.push(rel + ' (thư mục cache/tạm)'); continue;
          }
          walk(full, rel);
        } else if (e.isFile()) {
          if (relBase === 'data' && (!e.name.endsWith('.json') || MIGRATE_SKIP.has(e.name))) {
            skipped.push(rel + (MIGRATE_SKIP.has(e.name) ? ' (chứa key/cài đặt, không chuyển)' : ''));
            continue;
          }
          const size = fs.statSync(full).size;
          if (size > MAX_UPLOAD_BYTES) {
            skipped.push(rel + ' (' + Math.round(size / 1048576) + 'MB, quá 100MB)');
            continue;
          }
          items.push({ rel, full, size });
        }
      }
    };
    if (dataDir) walk(dataDir, 'data');
    if (resultsDir) walk(resultsDir, 'ket-qua');
    let tasks = null, media = null, win = null;
    const countOf = (file, keys) => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
        for (const k of keys) if (Array.isArray(d[k])) return d[k].length;
        if (Array.isArray(d)) return d.length;
      } catch (_) {}
      return null;
    };
    tasks = countOf('tasks.json', ['tasks']);
    media = countOf('media.json', ['media']);
    win = countOf('win-products.json', ['products', 'items']);
    return { items, skipped,
      summary: { files: items.length,
        totalBytes: items.reduce((a, i) => a + i.size, 0),
        dataFiles: items.filter((i) => i.rel.startsWith('data/')).length,
        resultFiles: items.filter((i) => i.rel.startsWith('ket-qua/')).length,
        tasks, media, winProducts: win, skippedCount: skipped.length } };
  }
  async function runMigrate(c, job, doExport) {
    const progress = makeProgress(c, job && job.id);
    progress(2, 'Đang kiểm kê dữ liệu trên máy Huy', true);
    const inv = migrateInventory();
    if (!doExport) {
      progress(100, 'Kiểm kê xong', true);
      return { status: 'done', result: { inventory: inv.summary,
        skipped: inv.skipped.slice(0, 100), workerId,
        at: new Date().toISOString() } };
    }
    if (!job || !job.id || !configured(c)) {
      throw new Error('Chưa cấu hình URL/token Worker nên không chuyển được dữ liệu lên online.');
    }
    const manifest = [];
    const errors = [];
    let doneBytes = 0;
    for (const item of inv.items) {
      const ext = path.extname(item.rel).slice(0, 10);
      const name = 'migrate-' +
        crypto.createHash('sha1').update(item.rel).digest('hex').slice(0, 16) + ext;
      try {
        await uploadResultChunks(c, job.id, item.full, name,
          (pct, stage) => progress(2 + 93 * (doneBytes / Math.max(1, inv.summary.totalBytes)),
            'Đang chuyển ' + item.rel), 0, 0);
        manifest.push({ name, rel: item.rel, size: item.size });
      } catch (e) {
        errors.push(item.rel + ': ' + String((e && e.message) || e).slice(0, 200));
      }
      doneBytes += item.size;
      progress(2 + 93 * doneBytes / Math.max(1, inv.summary.totalBytes),
        'Đã chuyển ' + manifest.length + '/' + inv.items.length + ' file', true);
    }
    progress(100, 'Đã tải xong, bản online đang hợp nhất dữ liệu', true);
    return { status: 'done', result: { inventory: inv.summary, manifest,
      skipped: inv.skipped.slice(0, 100), errors: errors.slice(0, 100),
      workerId, at: new Date().toISOString() } };
  }

  async function runJob(job, cOverride) {
    const c = cOverride || cfg();
    const type = String((job && job.type) || '');
    const payload = (job && job.payload && typeof job.payload === 'object') ? job.payload : {};
    if (type === 'echo') {
      return { status: 'done', result: { echo: payload, workerId, at: new Date().toISOString() } };
    }
    if (type === 'migrate-inventory') return runMigrate(c, job, false);
    if (type === 'migrate-export') return runMigrate(c, job, true);
    if (type === 'ffmpeg-concat') return runVideoJob(c, job, payload, true);
    if (type === 'ffmpeg-convert') return runVideoJob(c, job, payload, false);
    if (type === 'ffmpeg-probe') {
      const [ffmpeg, ffprobe] = await Promise.all([
        probeVersion(getFfmpegPath()),
        probeVersion(getFfprobePath()),
      ]);
      const result = { ffmpeg, ffprobe, platform: process.platform, node: process.version,
        workerId, at: new Date().toISOString() };
      const hasInput = (Array.isArray(payload.inputs) && payload.inputs.length) || payload.path;
      if (hasInput) {
        const inputs = cleanInputs(payload, 1, 1, 'ffmpeg-probe');
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpai-probe-'));
        try {
          const progress = makeProgress(c, job && job.id);
          const files = await materializeInputs(c, inputs, tmpDir, progress, 5, 85);
          const f = files[0];
          const meta = await probeMedia(f.file, f.label);
          result.file = {
            path: f.label, source: f.source, size: f.size,
            format: meta.format, durationSec: meta.durationSec,
            bitRate: meta.bitRate, width: meta.width, height: meta.height,
            hasVideo: meta.hasVideo, hasAudio: meta.hasAudio, streams: meta.streams,
          };
          progress(100, 'Hoàn tất', true);
        } finally {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
        }
      }
      return { status: 'done', result };
    }
    if (type === 'ffmpeg-thumbnail') {
      const inputs = cleanInputs(payload, 1, 1, 'ffmpeg-thumbnail');
      const atSecRaw = Number(payload.atSec !== undefined ? payload.atSec
        : (payload.options && payload.options.atSec));
      const atSec = Number.isFinite(atSecRaw) ? Math.max(0, Math.min(3600, atSecRaw)) : 0;
      const title = String(payload.title || '').trim().slice(0, 120) || 'Ảnh khung hình';
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpai-thumb-'));
      try {
        const progress = makeProgress(c, job && job.id);
        progress(5, 'Đang chuẩn bị trích khung hình', true);
        const files = await materializeInputs(c, inputs, tmpDir, progress, 5, 45);
        const f = files[0];
        const out = path.join(tmpDir, 'thumbnail.jpg');
        progress(55, 'Đang trích khung hình trên máy Huy', true);
        const r = await runFileCapture(getFfmpegPath(), [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
          '-ss', String(atSec), '-i', f.file,
          '-frames:v', '1', '-vf', "scale='min(720,iw)':-2", '-q:v', '3', out,
        ], 60000);
        if (!r.ok || !fs.existsSync(out)) {
          throw new Error('ffmpeg không trích được khung hình từ ' + f.label + ' ở giây ' + atSec +
            ': ' + String(r.stderr || r.error || '').slice(0, 300));
        }
        const buf = fs.readFileSync(out);
        if (!buf.length) throw new Error('ffmpeg trích khung hình ra file rỗng (video có thể ngắn hơn giây ' + atSec + ').');
        if (buf.length > MAX_RESULT_FILE_BYTES) {
          throw new Error('Ảnh khung hình ' + buf.length + ' byte, vượt trần 3MB gửi qua API — không gửi.');
        }
        const name = path.basename(f.label).replace(/\.[^.]+$/, '') + '-thumb-' + atSec + 's.jpg';
        progress(100, 'Hoàn tất', true);
        return { status: 'done',
          result: { title, kind: 'image', path: f.label, source: f.source, atSec,
            fileName: name, fileSize: buf.length, workerId, at: new Date().toISOString() },
          file: { name, contentBase64: buf.toString('base64') } };
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      }
    }
    return { status: 'error',
      error: 'Worker máy Huy chưa hỗ trợ job type "' + type.slice(0, 64) +
        '" (chỉ: ' + ALLOWED_TYPES.join(', ') + '). Không chạy lệnh tùy ý.' };
  }

  function schedule(delayMs) {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    const d = Math.max(0, delayMs);
    state.nextRetryAt = d > 0 ? new Date(Date.now() + d).toISOString() : null;
    timer = setTimeout(() => { timer = null; tick().catch(() => {}); }, d);
    if (timer.unref) timer.unref();
  }

  async function tick() {
    if (stopped || state.busy) return;
    const c = cfg();
    if (!c.enabled || !configured(c)) { schedule(30000); return; } // chưa bật: chỉ kiểm tra lại local 30s/lần, lưu cài đặt có wake() ngay
    state.busy = true;
    let nextDelay = c.pollMs;
    try {
      if (Date.now() - state.lastHeartbeatAt > 300000) await heartbeat(c); // heartbeat riêng tối đa 5 phút/lần, claim đã báo danh mỗi nhịp
      const claimed = await api(c, '/api/worker/claim', { workerId, info: info() });
      state.lastSeen = new Date().toISOString();
      state.lastError = null;
      state.consecutiveErrors = 0;
      const job = claimed && claimed.job;
      if (job && job.id) {
        log('[worker-online] Nhận job ' + job.id + ' (' + job.type + ')');
        let outcome;
        try {
          outcome = await runJob(job, c);
        } catch (e) {
          outcome = { status: 'error', error: String((e && e.message) || e).slice(0, 1000) };
        }
        await api(c, '/api/worker/jobs/' + encodeURIComponent(job.id) + '/result',
          { ...outcome, workerId }, 60000);
        state.lastSeen = new Date().toISOString();
        state.lastJob = { id: String(job.id), type: String(job.type || ''),
          status: outcome.status, at: new Date().toISOString(),
          error: outcome.status === 'error' ? String(outcome.error || '').slice(0, 400) : null };
        if (outcome.status === 'done') state.jobsDone += 1; else state.jobsError += 1;
        log('[worker-online] Xong job ' + job.id + ' -> ' + outcome.status);
        nextDelay = 0; // còn job thì nhận tiếp ngay, hết job tick sau sẽ chờ pollMs
      } else {
        nextDelay = nextPollDelay(claimed && claimed.pollMs, c.pollMs, false);
      }
    } catch (e) {
      recordError(e);
      state.consecutiveErrors += 1;
      nextDelay = Math.max(30000, Math.min(300000, c.pollMs * Math.pow(2, Math.min(4, state.consecutiveErrors - 1))));
      log('[worker-online] Lỗi: ' + state.lastError.message + ' — thử lại sau ' + nextDelay + 'ms');
    } finally {
      state.busy = false;
      schedule(nextDelay);
    }
  }

  function start() {
    if (state.running) return status();
    stopped = false;
    state.running = true;
    schedule(500);
    return status();
  }
  function stop() {
    stopped = true;
    state.running = false;
    if (timer) { clearTimeout(timer); timer = null; }
    state.nextRetryAt = null;
    return status();
  }
  /* Sau khi Huy lưu cài đặt: kiểm tra lại ngay, không chờ hết nhịp poll. */
  function wake() {
    state.consecutiveErrors = 0;
    state.lastHeartbeatAt = 0;
    if (!stopped && !state.busy) schedule(0);
    return status();
  }

  return { start, stop, wake, status, test, runJob, workerId };
}

module.exports = { createOnlineWorker, cleanOnlineWorkerSettings, nextPollDelay,
  publicOnlineWorkerSettings, normalizeOnlineUrl, resolveAllowedFile,
  deriveFfprobePath, cleanOnlinePath, cleanVideoOptions, slugifyTitle,
  ALLOWED_TYPES, MAX_RESULT_FILE_BYTES, MAX_ONLINE_INPUT_BYTES,
  MAX_LOCAL_INPUT_BYTES, MAX_UPLOAD_BYTES, CHUNK_BYTES };
