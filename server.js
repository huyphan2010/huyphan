// Văn Phòng AI 3D — server local, không cần cài thêm thư viện nào.
// Chạy: node server.js  (hoặc bấm Mo-Van-Phong-AI-3D.bat trên Windows)
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec, execFile, spawn } = require('child_process');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
/* v2.0.31: Huy xoa app Tao video ban hang rieng (da co app Nov AI).
   Zip de Replace khong tu xoa file cu tren may Huy nen server don dung
   3 file cua app do luc khoi dong; khong dung data/ket-qua/key. */
for (const f of ['sales-video.js', path.join('public', 'sales-video.js'),
                 path.join('public', 'sales-video.css')]) {
  try { fs.rmSync(path.join(ROOT, f), { force: true }); } catch (_) {}
}
const PORT = Number(process.env.PORT || 4877);
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data', 'tasks.json');
const STAFF_FILE = process.env.STAFF_FILE ||
  path.join(path.dirname(DATA_FILE), 'staff.json');
const SETTINGS_FILE = process.env.SETTINGS_FILE ||
  path.join(path.dirname(DATA_FILE), 'settings.json');
const CHATS_FILE = process.env.CHATS_FILE ||
  path.join(path.dirname(DATA_FILE), 'chats.json');
const COMPANY_CHAT_FILE = process.env.COMPANY_CHAT_FILE ||
  path.join(path.dirname(DATA_FILE), 'company-chat.json');
const MEETINGS_FILE = process.env.MEETINGS_FILE ||
  path.join(path.dirname(DATA_FILE), 'meetings.json');
const MEDIA_FILE = process.env.MEDIA_FILE ||
  path.join(path.dirname(DATA_FILE), 'media.json');
const SOCIAL_FILE = process.env.SOCIAL_FILE ||
  path.join(path.dirname(DATA_FILE), 'social.json');
const UPLOADS_DIR = process.env.UPLOADS_DIR ||
  path.join(path.dirname(DATA_FILE), 'uploads');
const RESULTS_DIR = process.env.RESULTS_DIR || path.join(ROOT, 'ket-qua');
const MEDIA_POLL_MS = Number(process.env.MEDIA_POLL_MS || 4000);
const MEDIA_TIMEOUT_MS = Number(process.env.MEDIA_TIMEOUT_MS || 15 * 60 * 1000);
// v1.7.25: POST tạo media timeout/502 chưa có mã job -> tra /me (số dư/lịch
// sử nếu AccGiaRe trả kèm) rồi gửi lại ĐÚNG Idempotency-Key cũ để khôi phục
// job, không tạo/trừ trùng. Chỉ 502/5xx rõ ràng (docs: upstream lỗi hoàn
// 100%) mới được đổi key tạo lượt mới sau khi tra không thấy job.
const MEDIA_CREATE_RECOVERY_ATTEMPTS = Math.max(1, Number(process.env.MEDIA_CREATE_RECOVERY_ATTEMPTS || 2));
const MEDIA_CREATE_RETRY_BACKOFF_MS = Number(process.env.MEDIA_CREATE_RETRY_BACKOFF_MS || 4000);
// v1.7.30 ca đoạn1 5xx chờ 4:53/đoạn3 xếp hàng: POST tạo chỉ là nhận job,
// không phải chờ tạo xong. Trước đây 180s x (base chính+base dự phòng) x
// 3 lượt x 2 pha = chờ tới ~18 phút cho một đoạn lỗi, giữ slot làm đoạn sau
// xếp hàng trong app. Nay trần gửi 60s, timeout KHÔNG thử base dự phòng
// ngay (chưa rõ job đã nhận chưa), tổng tối đa 3 lượt gửi/đoạn.
const MEDIA_CREATE_TIMEOUT_MS = Number(process.env.MEDIA_CREATE_TIMEOUT_MS || 60000);
const MEDIA_CREATE_FALLBACK_TIMEOUT_MS = Number(process.env.MEDIA_CREATE_FALLBACK_TIMEOUT_MS || 45000);
// v1.7.33: bỏ trần gửi media 2 luồng cũ — mọi request API đi qua hàng đợi
// chung withApiSlot (1–100 luồng Huy chỉnh, tự giảm tốc khi 429/5xx/timeout).
async function withMediaSubmitSlot(fn) { return fn(); }
/* v2.0.26 Motion tự khôi phục nền: timeout chưa rõ job (uncertainCreate)
   thì app tự tra/khôi phục bằng ĐÚNG Idempotency-Key + key đã ghim cũ theo
   backoff 30s -> 60s -> 120s (trần 8 lần nền), không tạo job mới/không
   đổi key khi chưa rõ đã trừ. Huy không phải bấm Thử lại mới chạy. */
const MOTION_RECOVERY_DELAYS_MS = String(process.env.MOTION_RECOVERY_DELAYS_MS || '30000,60000,120000')
  .split(',').map((x) => Math.max(50, Number(x) || 0)).filter((x) => x > 0);
const MOTION_RECOVERY_MAX = Math.max(1, Number(process.env.MOTION_RECOVERY_MAX || 8));
const MOTION_RECOVERY_SWEEP_MS = Number(process.env.MOTION_RECOVERY_SWEEP_MS || 60000);
function motionRecoveryDelayMs(attemptsDone) {
  const list = MOTION_RECOVERY_DELAYS_MS.length ? MOTION_RECOVERY_DELAYS_MS : [30000, 60000, 120000];
  return list[Math.min(Math.max(0, attemptsDone), list.length - 1)];
}
const GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image';
// v1.9.6 Nov AI (nov.ai.vn) Motion Control: model motion-2.6 (Kling 2.6),
// 1.300 Credit/video toi da 13s. Key Huy tu dan trong Cai dat AI, luu local.
const NOV_API_BASE = (process.env.NOV_API_BASE || 'https://nov.ai.vn/api').replace(/\/$/, '');
const NOV_MODEL = 'motion-2.6';
const NOV_MODELS = ['motion-2.6', 'motion-3.0', 'muse-video-7', 'muse-video-8', 'muse-video-2', 'muse-video-pro', 'muse-video-2-2'];
// v2.0.13: 5 server Muse Video tinh theo video 720p trong anh Huy gui
// 09:48 23/12/2026, tra api-docs + GET /v1/models/<id>/servers cung ngay:
// SV58 muse-video-7 87 Credit (anh+video tham chieu, 4-30s, healthy)
// SV59 muse-video-8 135 Credit (anh+video, ref_type face, 3-30s, healthy, hang cho dai)
// SV47 muse-video-2 205 Credit (mode ref/v2v rieng, 4-30s, MAINTENANCE)
// SV51 muse-video-pro 446 Credit (chi anh, khong video tham chieu, co dinh 10s)
// SV18 muse-video-2-2 tu 1.820 Credit/4s (chi anh, 4-30s theo giay)
// Day la video THAM CHIEU, khong phai Motion Control chuyen dung nhu Kling.
// Estimate that la chot cuoi: cao hon gia xac nhan thi dung chua tru, bao gia
// estimate va bat xac nhan lai. Estimate loi voi Muse thi dung, khong tru.
const NOV_COST_CREDIT = 1300;
const NOV_MUSE_INFO = {
  'muse-video-7': { server: 'sv58', label: 'SV58 - Muse Video 2', cost: 87, durMin: 4, durMax: 30, videoRef: true, note: '87 Credit/video · 720p 4–30s · ảnh + video tham chiếu' },
  'muse-video-8': { server: 'sv59', label: 'SV59 - Muse Video 2', cost: 135, durMin: 3, durMax: 30, videoRef: true, note: '135 Credit/video · 720p 3–30s · ảnh + video tham chiếu, giữ khuôn mặt' },
  'muse-video-2': { server: 'sv47', label: 'SV47 - Muse 2 Video · 720p', cost: 205, durMin: 4, durMax: 30, videoRef: true, note: '205 Credit/video · 720p 4–30s' },
  'muse-video-pro': { server: 'sv51', label: 'SV51 - Muse Video Pro', cost: 446, durMin: 10, durMax: 10, videoRef: false, note: '446 Credit/video · 720p cố định 10s · chỉ ảnh tham chiếu, không nhận video mẫu' },
  'muse-video-2-2': { server: 'sv18', label: 'SV18 - Muse Video 2.0', cost: 1820, durMin: 4, durMax: 30, videoRef: false, note: 'từ 1.820 Credit/video (4s) · 720p 4–30s tính theo giây · chỉ ảnh tham chiếu, không nhận video mẫu' },
};
function novMuseInfo(model) { return NOV_MUSE_INFO[model] || null; }
function novModelCost(model) { const i = novMuseInfo(model); return i ? i.cost : NOV_COST_CREDIT; }
function novModelLabel(model) { const i = novMuseInfo(model); return i ? 'Nov ' + i.label + ' (' + model + ' · ' + i.server.toUpperCase() + ')' : 'Nov AI ' + (model || NOV_MODEL); }
// v1.9.9 Nov AI ElevenLabs voice (elevenlabs-voice, sv25): 40 Credit/1.000
// ky tu, text toi da 5.000, language vi mac dinh (docs nov.ai.vn 22/12/2026).
const NOV_VOICE_MODEL = 'elevenlabs-voice';
const NOV_VOICE_COST_PER_1000 = 40;
const NOV_VOICE_DEFAULT = 'c75aa1d0';
const NOV_VOICE_IDS = ['c75aa1d0','cddc607d','85d63685','06c2cacd','590876f9','032bcbe2','0dd3657d','a4fde921','0256f103','060158bf','470a8781','7fbf1d71','8631aa62','bded2ab7','aca89ed6','bad6e494','c19ea901','e40000cb','05f7c09f','cbe7da7a','e3013d63','93c5e7cb','bc6a8f5c','52478393'];
const NOV_VOICE_LANGS = ['vi','en','en-gb','zh','ja','ko','th','id','ms','fr','de','es','pt','it','ru','hi','ar'];
const NOV_VOICE_VARIANTS = ['auto','v4','v3','multilingual-v2','turbo-2-5','turbo-2'];
// v1.9.9 Shorts 3D: chon giong ngay trong panel Shorts + nghe thu.
const SHORTS_ACC_VOICES = [
  { id: 'nam-tram', label: 'Nam trầm 4 (mặc định)', voice: 'avocado_v2:vd2_r8_rep5k_3497_v068_28k_g5k' },
  { id: 'nu-thanh', label: 'Nữ thanh 5 (dự phòng)', voice: 'avocado_v2:vd2_r82_rep500_0211_v068_28k_g5k' },
  { id: 'giang', label: 'Giang (ancavn — báo ký tự, xin duyệt trước)', voice: 'giang-ancavn' },
];
const SHORTS_VOICE_SAMPLE = 'Xin chào Huy, đây là giọng đọc thử cho video Shorts 3D của bạn.';
// Giá AccGiaRe theo docs chính thức của họ (api.accgiare.id.vn/v1/docs.md, kiểm chứng 2026-12-20):
// ảnh 0.004B/ảnh; video 5s 0.006B, 8-10s 0.007B. Chỉ là mức tạm giữ/ước tính, đối soát theo thực tế.
const MEDIA_COST_B = { image: 0.004, video5: 0.006, videoLong: 0.007 };
function mediaCostEstimate(kind, duration, source, refVideoSeconds) {
  if (source === 'gemini') return { costB: null, text: 'Gemini: tính theo quota/billing tài khoản Google của bạn (model ảnh có thể không nằm trong hạn mức miễn phí).' };
  const costB = kind === 'image' ? MEDIA_COST_B.image : (Number(duration) >= 8 ? MEDIA_COST_B.videoLong : MEDIA_COST_B.video5);
  return { costB, text: 'Ước tính trừ khoảng ' + costB + 'B số dư AccGiaRe cho lượt này (đối soát theo thực tế, lỗi phía máy chủ được hoàn token theo chính sách AccGiaRe).' };
}
function estimateTotal(est, count) {
  const n = Math.max(1, Number(count) || 1);
  return { costB: est.costB === null || est.costB === undefined ? null
      : Math.round(est.costB * n * 10000) / 10000,
    text: est.text };
}
function estimateTotalText(total) {
  return total.costB === null || total.costB === undefined
    ? 'theo quota/billing tài khoản Google của Huy (Gemini)'
    : total.costB + 'B số dư AccGiaRe';
}
const VERSION = '2.0.38';
const PHASE = 7;
/* v2.0.36 Worker online (máy Huy): app local nhận việc nặng từ bản online
   Vercel (hàng đợi /api/worker/*, header X-Worker-Token). Chỉ allowlist
   echo/ffmpeg-probe/ffmpeg-thumbnail/ffmpeg-concat (ghép video)/
   ffmpeg-convert (chuyển video), không chạy lệnh tùy ý. Token chỉ lưu
   data/settings.json trên máy Huy, API chỉ trả đã-có-token + 4 ký tự cuối.
   Thiếu file worker-client.js (copy đè dở) thì app vẫn mở, mục Worker báo rõ. */
let onlineWorkerModule = null;
try { onlineWorkerModule = require('./worker-client'); } catch (_) {}
const cleanOnlineWorkerSettings = onlineWorkerModule
  ? onlineWorkerModule.cleanOnlineWorkerSettings
  : (raw) => ({ enabled: !!(raw && raw.enabled),
      url: String((raw && raw.url) || '').trim().replace(/\/+$/, ''),
      token: String((raw && raw.token) || '').trim(), pollMs: 5000 });
const publicOnlineWorkerSettings = onlineWorkerModule
  ? onlineWorkerModule.publicOnlineWorkerSettings
  : (raw) => { const c = cleanOnlineWorkerSettings(raw); return {
      enabled: c.enabled, url: c.url, hasToken: !!c.token,
      tokenLast4: c.token ? c.token.slice(-4) : '', pollMs: c.pollMs,
      allowedTypes: ['echo', 'ffmpeg-probe', 'ffmpeg-thumbnail', 'ffmpeg-concat', 'ffmpeg-convert'] }; };
const onlineWorker = onlineWorkerModule ? onlineWorkerModule.createOnlineWorker({
  getSettings: () => readSettings().onlineWorker,
  resultsDir: RESULTS_DIR,
  dataDir: path.dirname(DATA_FILE),
  getFfmpegPath: () => ffmpegPathSync(),
  version: VERSION,
  log: (m) => console.log(m),
}) : null;
function onlineWorkerStatus() {
  if (onlineWorker) return onlineWorker.status();
  return { ok: false, version: VERSION, running: false, busy: false,
    ...publicOnlineWorkerSettings(readSettings().onlineWorker), configured: false,
    lastSeen: null, lastJob: null, jobsDone: 0, jobsError: 0, nextRetryAt: null,
    lastError: { at: new Date().toISOString(), auth: false,
      message: 'Thiếu file worker-client.js trong thư mục app — giải nén zip v2.0.38 copy đè Replace lại đủ thư mục.' } };
} // Phase 7 Huy duyệt 22/12/2026: tự phối hợp/lịch/doanh thu/đề xuất/giọng nói/đồng bộ + Muse tự duyệt Bảng việc, hạn mức tự dùng 0,02B/ngày
/* v1.7.52 Muse kiểm tra sức khỏe app: heartbeat lọc dữ liệu lên cầu nối
   kvdb key app-health-status mỗi 5 phút + khi lỗi nghiêm trọng; lệnh
   app-health-command chỉ allowlist an toàn. Không key/token/chat ID. */
const appHealthState = { enabled: true, lastSentAt: null, lastError: '',
  lastAttemptAt: null, sending: false, lastPayload: null,
  lastCommandId: '', lastCommandResult: null, seriousErrors: [] };
// v1.7.37: zip v1.7.36 con launcher/health-check 1.7.35 (Mo-*.bat +
// server-run.bat) trong khi server/health 1.7.36 -> launcher tuong server
// moi la server cu, tat nham, Huy update van thay ban cu. Nay dong bo
// MOI version string hien hanh (bat/console/health/package/index/manifest)
// dung 1.7.37; app.js/style.css cache-bust cung 1.7.37.
// v1.7.35 Huy bao localhost ERR_CONNECTION_REFUSED + thanh do mat ket noi sau v1.7.34:
// health nhe khong doc media/win/trends, server khong chet vi loi khoi dong/timer/request,
// launcher cho health that moi mo trinh duyet, server-run tu khoi dong lai khi crash.
// v1.7.32 Huy báo Thay mẫu lấy background ảnh tham chiếu: nguyên nhân video
// gốc >1,5MB bị bỏ khỏi payload chống 5xx, chỉ còn ảnh mặt/toàn thân nên
// model neo cảnh theo ảnh. Nay gửi clip đúng đoạn gốc nén nhỏ + khung cảnh
// gốc TRƯỚC ảnh danh tính, prompt khóa chỉ lấy mặt/người/trang phục từ ảnh
// tham chiếu và bỏ qua hoàn toàn background của ảnh đó. Đoạn xong tự nối
// mượt, nhạc/giọng gốc một track liền tù, chỉ một MP4 hoàn chỉnh vào kho;
// đoạn lẻ là file nội bộ ẩn khỏi kho. Mọi gói SHORTS/Thay mẫu có % thật
// theo đoạn/khung/ghép + ETA ước tính + trạng thái Đã xong/vào kho.
// v1.7.31 Huy báo không có nút duyệt API: ước tính đoạn/chi phí cho mọi gói
// SHORTS (Phương Thảo/lịch sử/Tuấn Kiệt) ngay cả khi chưa có gói render
// api-first trên cầu nối. Đoạn API tối đa 10 giây.

// v1.7.36 Huy chốt bỏ hẳn Nhóm chat công ty + Zoom và dữ liệu riêng.
try { fs.rmSync(COMPANY_CHAT_FILE,{force:true}); fs.rmSync(MEETINGS_FILE,{force:true}); } catch(_){}
process.on('uncaughtException', (err) => {
  console.error('[v1.9.4] Loi khong bat duoc, server van chay:', err && err.stack || err);
  try { appHealthNoteSeriousError('uncaughtException: ' + (err && err.message || err)); } catch (_) {}
});
process.on('unhandledRejection', (err) => {
  console.error('[v1.9.4] Promise loi, server van chay:', err && err.stack || err);
  try { appHealthNoteSeriousError('unhandledRejection: ' + (err && err.message || err)); } catch (_) {}
});

function apiEstimateForSeconds(seconds) {
  const total = Math.max(1, Math.min(600, Number(seconds) || 60));
  let remaining = total, segments = 0, cost = 0;
  while (remaining > 0.01) {
    const dur = remaining <= 5 ? 5 : Math.min(10, Math.ceil(remaining));
    segments++; cost += mediaCostEstimate('video', dur, 'muse').costB;
    remaining -= dur;
  }
  return { durationSeconds: total, segments,
    estimatedCostB: Math.round(cost * 10000) / 10000 };
}
function parseDurationSeconds(v, fallback) {
  if (Number(v) > 0) return Number(v);
  const t = String(v || '');
  const m = t.match(/(\d+(?:[.,]\d+)?)\s*phút/i);
  if (m) return Math.round(parseFloat(m[1].replace(',', '.')) * 60);
  const g = t.match(/(\d+(?:[.,]\d+)?)\s*(?:giây|s\b)/i);
  if (g) return Math.round(parseFloat(g[1].replace(',', '.')));
  return fallback || 60;
}
// v1.7.2: cửa sổ render Chrome profile riêng để cờ GPU áp vào tiến trình
// mới, không bị Chrome cũ chạy nền (đang giữ Intel UHD) nuốt mất.
const CHROME_RENDER_FLAGS = ['--use-angle=d3d11', '--enable-gpu-rasterization',
  '--ignore-gpu-blocklist', '--enable-webgl'];
function chromeRenderProfileDir() {
  return path.join(path.dirname(DATA_FILE), 'chrome-render-profile');
}
function chromeRenderUrl() {
  return 'http://localhost:' + PORT + '/?gpuWindow=1';
}
function findChromeExecutable() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA].filter(Boolean);
    roots.forEach((r) => candidates.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')));
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  }
  return candidates.find((c) => { try { return fs.statSync(c).isFile(); } catch (_) { return false; } }) || '';
}
function openRenderChromeWindow() {
  const exe = findChromeExecutable();
  if (!exe) {
    const e = new Error('Chưa tìm thấy Google Chrome trên máy. Huy cài Chrome, đóng hẳn Chrome đang chạy nền, rồi bấm lại nút mở cửa sổ render ép GPU.');
    e.status = 404; throw e;
  }
  const profileDir = chromeRenderProfileDir();
  fs.mkdirSync(profileDir, { recursive: true });
  const args = ['--user-data-dir=' + profileDir, '--new-window', '--no-first-run',
    '--no-default-browser-check', ...CHROME_RENDER_FLAGS, chromeRenderUrl()];
  const dryRun = process.env.RENDER_CHROME_DRY_RUN === '1';
  if (!dryRun) {
    const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
  }
  return { ok: true, dryRun, chrome: exe, profileDir, flags: CHROME_RENDER_FLAGS,
    url: chromeRenderUrl(),
    message: 'Đã mở cửa sổ render Chrome profile riêng với cờ ép GPU. Cửa sổ mới mở ở văn phòng; khi cần render, Huy tự vào máy tính > Shorts 3D rồi bấm Kiểm tra lại GPU: chỉ khi tên GPU hiện NVIDIA/RTX mới là đang dùng RTX; còn hiện Intel UHD là chưa dùng RTX. Nếu vẫn Intel, đóng hẳn mọi Chrome chạy nền rồi bấm lại nút này.' };
}
// Gemini API chính thức của Google (ai.google.dev): POST /v1beta/models/{model}:generateContent,
// header x-goog-api-key. GEMINI_BASE_URL chỉ dùng cho test với mock server local.
const GEMINI_BASE = (process.env.GEMINI_BASE_URL ||
  'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
// Muse (AccGiaRe) — bên thứ ba, không tự động hoá
// phiên Muse cá nhân (không OTP/cookie/mật khẩu). OpenAI-compatible:
// POST /chat/completions, GET /models, GET /me, auth Bearer sk-muse-...
// MUSE_BASE_URL chỉ dùng cho test với mock server local.
const MUSE_BASE = (process.env.MUSE_BASE_URL ||
  'https://api.accgiare.id.vn/v1').replace(/\/+$/, '');
// v1.7.28: docs AccGiaRe có Base URL dự phòng dùng chung key + DB. Lỗi
// 502/503/timeout ở base chính thì thử lại base dự phòng (GET hoặc POST có
// Idempotency-Key mới thử, chống tạo/trừ trùng). Mock test đặt MUSE_BASE_URL
// thì không fallback ra internet thật.
const MUSE_FALLBACK_BASE = (process.env.MUSE_BASE_URL && !process.env.MUSE_FALLBACK_BASE_URL) ? '' :
  (process.env.MUSE_FALLBACK_BASE_URL || 'https://accgiare.id.vn/api/muse-v1').replace(/\/+$/, '');
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || process.env.GEMINI_TIMEOUT_MS || 90000);
const GEMINI_TIMEOUT_MS = AI_TIMEOUT_MS;
// v1.7.24: phân tích khung hình thử tối đa 2 lượt/nhà cung cấp (Gemini ->
// Muse (AccGiaRe) -> thử lại bên lỗi tạm thời 503/timeout), mỗi lượt chờ tối
// đa VISION_ATTEMPT_TIMEOUT_MS nên tổng trần phân tích phải đủ dài cho 4 lượt.
// v2.0.26 tăng tốc phân tích: lượt chính 120s (trước 180s), lỗi 5xx nhanh
// chuyển base dự phòng với trần 90s, timeout KHÔNG thử base kia ngay để
// không nhân đôi chờ; tối đa 2 vòng Muse, không chuyển Gemini.
const VISION_ATTEMPT_TIMEOUT_MS = Number(process.env.VISION_ATTEMPT_TIMEOUT_MS || 120000);
const VISION_FALLBACK_TIMEOUT_MS = Number(process.env.VISION_FALLBACK_TIMEOUT_MS || 90000);
const VISION_RETRY_BACKOFF_MS = Number(process.env.VISION_RETRY_BACKOFF_MS || 3000);
const REPLACE_ANALYSIS_TIMEOUT_MS = Number(process.env.REPLACE_ANALYSIS_TIMEOUT_MS || 480000);
const ANALYSIS_PROMPT_VERSION = 'v2026-1';
const ANALYSIS_MAX_TOKENS = Number(process.env.ANALYSIS_MAX_TOKENS || 2200);
const ANALYSIS_IMAGE_MAX_PX = 768;
const ANALYSIS_CACHE_FILE = process.env.ANALYSIS_CACHE_FILE ||
  path.join(path.dirname(DATA_FILE), 'analysis-cache.json');
const ANALYSIS_CACHE_MAX = 40;
const REPLACE_STUCK_MS = Number(process.env.REPLACE_STUCK_MS || Math.max(REPLACE_ANALYSIS_TIMEOUT_MS + 60000, 480000));
const DEFAULT_MODEL = 'gemini-3.5-flash';
const DEFAULT_MUSE_MODEL = 'muse-spark';
const PROVIDERS = ['gemini', 'muse'];
const PROVIDER_LABEL = { gemini: 'Gemini', muse: 'Muse (AccGiaRe)' };
const MAX_STAFF = 12; // 8 bàn chính + 4 bàn dự phòng (Giám đốc Huy không tính vào giới hạn này)
const ZONES = ['dieu-hanh', 'san-pham-win', 'video', 'bien-kich', 'bat-trend', 'ky-thuat', 'phong-hop'];
// Bàn làm việc: 8 bàn chính theo khu + 4 bàn dự phòng hàng giữa
const DESK_SLOTS = [
  { id: 'ban-1', zone: 'dieu-hanh' }, { id: 'ban-2', zone: 'san-pham-win' },
  { id: 'ban-3', zone: 'video' }, { id: 'ban-4', zone: 'video' },
  { id: 'ban-5', zone: 'video' }, { id: 'ban-6', zone: 'bien-kich' },
  { id: 'ban-7', zone: 'bat-trend' }, { id: 'ban-8', zone: 'ky-thuat' },
  { id: 'ban-du-phong-1', zone: 'video' }, { id: 'ban-du-phong-2', zone: 'bien-kich' },
  { id: 'ban-du-phong-3', zone: 'bat-trend' }, { id: 'ban-du-phong-4', zone: 'ky-thuat' },
];
const DEFAULT_STAFF = [
  { id: 'quan-ly', name: 'Minh Anh', role: 'Quản lý', emoji: '🧭', shirt: 0xef6f8f, hair: 0x3b2d28, female: false, zone: 'dieu-hanh', slotId: 'ban-1',
    desc: 'Nhận việc chung, chia cho đúng nhân viên, theo dõi tiến độ và báo cáo lại cho Huy.' },
  { id: 'san-pham-win', name: 'Khánh Linh', role: 'Sản phẩm win', emoji: '🛍️', shirt: 0xf4b942, hair: 0x2d2d33, female: false, zone: 'san-pham-win', slotId: 'ban-2',
    desc: 'Tìm sản phẩm thời trang nữ TikTok Shop bán tốt, gửi danh sách kèm ảnh thật và file JSON lúc 18h.' },
  { id: 'hai-anh', name: 'Thu Hằng', role: 'Video Hải Anh', emoji: '🎬', shirt: 0x7c6bd9, hair: 0x1f1a17, female: true, zone: 'video', slotId: 'ban-3',
    desc: 'Tạo video Hải Anh nhảy theo video mẫu, giữ chuẩn khuôn mặt, trang phục, background và nhạc gốc.' },
  { id: 'ha-vii', name: 'Ngọc Mai', role: 'Video Hạ Vii', emoji: '🎥', shirt: 0x38b6a5, hair: 0x241d1a, female: true, zone: 'video', slotId: 'ban-4',
    desc: 'Tạo video Hạ Vii theo trang phục đã lưu, ưu tiên chuẩn khuôn mặt và tóc búi thấp.' },
  { id: 'shorts-3d', name: 'Tuấn Kiệt', role: 'Shorts 3D', emoji: '🧊', shirt: 0x5aa9e6, hair: 0x4a3428, female: false, zone: 'video', slotId: 'ban-5',
    desc: 'Làm video shorts hoạt hình 3D dọc: nhân vật toon, phụ đề tiếng Việt, giọng đọc và nhạc nền.' },
  { id: 'bien-kich', name: 'Phương Thảo', role: 'Biên kịch — Đăng bài', emoji: '✍️', shirt: 0x95c94f, hair: 0x33261e, female: false, zone: 'bien-kich', slotId: 'ban-6',
    desc: 'Viết kịch bản, lời thoại, caption, tiêu đề và hashtag. Không tự đăng khi Huy chưa duyệt.' },
  { id: 'bat-trend', name: 'Gia Bảo', role: 'Bắt trend TikTok', emoji: '🔥', shirt: 0xf2762e, hair: 0x201a18, female: false, zone: 'bat-trend', slotId: 'ban-7',
    desc: 'Tìm nhạc đang hot, điệu nhảy và mẫu video thời trang nữ đang lên, kèm link mẫu và gợi ý người làm.' },
  { id: 'lap-trinh', name: 'Quang Minh', role: 'Lập trình Studio', emoji: '💻', shirt: 0x64748b, hair: 0x17181c, female: false, zone: 'ky-thuat', slotId: 'ban-8',
    desc: 'Lập trình AI MUSE Studio theo từng phase, trình kế hoạch chờ Huy duyệt rồi mới code và test.' },
];

const SEED_TASKS = [
  {
    id: 'mau-1',
    title: 'Mẫu: Gửi Muse thật tìm 5 sản phẩm win',
    note: 'Việc mẫu: Khánh Linh không tự chốt sản phẩm bằng AI text khi chưa có dữ liệu thật. Mở Sản phẩm win, bấm “🧡 Gửi Muse thật tìm sản phẩm” để chính Muse tìm, hoặc “🛍 Tìm sản phẩm win” để tìm công khai. Xóa được trong Bảng việc.',
    assignee: 'san-pham-win',
    status: 'doing',
    createdAt: Date.now(),
  },
  {
    id: 'mau-2',
    title: 'Mẫu: Tìm nhạc đang hot tuần này',
    note: 'Việc mẫu để xem văn phòng hoạt động. Xóa được trong Bảng việc.',
    assignee: 'bat-trend',
    status: 'doing',
    createdAt: Date.now(),
  },
  {
    id: 'mau-3',
    title: 'Mẫu: Caption video váy hoa',
    note: 'Việc mẫu đang chờ Huy duyệt. Xóa được trong Bảng việc.',
    assignee: 'bien-kich',
    status: 'review',
    createdAt: Date.now(),
  },
];

function ensureData() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify({ version: 1, tasks: SEED_TASKS }, null, 2), 'utf8');
  }
}

function readTasks() {
  ensureData();
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data.tasks)) return data.tasks;
    if (Array.isArray(data)) return data;
  } catch (e) {
    // File hỏng: sao lưu lại rồi tạo mới, không làm mất dữ liệu cũ lặng lẽ.
    try { fs.copyFileSync(DATA_FILE, DATA_FILE + '.hong-' + Date.now()); } catch (_) {}
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify({ version: 1, tasks: SEED_TASKS }, null, 2), 'utf8');
  return SEED_TASKS.slice();
}

function writeTasks(tasks) {
  ensureData();
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, tasks }, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

function readStaff() {
  fs.mkdirSync(path.dirname(STAFF_FILE), { recursive: true });
  if (!fs.existsSync(STAFF_FILE)) {
    fs.writeFileSync(STAFF_FILE, JSON.stringify({ version: 1, staff: DEFAULT_STAFF }, null, 2), 'utf8');
    return DEFAULT_STAFF.map((s) => ({ ...s }));
  }
  try {
    const data = JSON.parse(fs.readFileSync(STAFF_FILE, 'utf8'));
    const staff = Array.isArray(data.staff) ? data.staff : data;
    if (Array.isArray(staff) && staff.length) {
      // Migration tên người: giữ id/việc/lịch sử, chỉ đổi tên hiển thị + role
      let changed = false;
      const migrated = staff.map((m) => {
        const def = DEFAULT_STAFF.find((d) => d.id === m.id);
        if (def && (m.name !== def.name || !m.role)) { changed = true; return { ...m, name: def.name, role: def.role }; }
        if (!m.role) { changed = true; return { ...m, role: m.desc ? String(m.desc).slice(0, 60) : 'Nhân viên' }; }
        return m;
      });
      if (changed) fs.writeFileSync(STAFF_FILE, JSON.stringify({ version: 2, staff: migrated }, null, 2), 'utf8');
      return migrated;
    }
  } catch (e) {
    try { fs.copyFileSync(STAFF_FILE, STAFF_FILE + '.hong-' + Date.now()); } catch (_) {}
  }
  fs.writeFileSync(STAFF_FILE, JSON.stringify({ version: 1, staff: DEFAULT_STAFF }, null, 2), 'utf8');
  return DEFAULT_STAFF.map((s) => ({ ...s }));
}
/* ---------- Cài đặt AI (API key chỉ lưu trên máy Huy, không vào zip) ----------
   v1.1.1: hai nhà cung cấp độc lập, đổi qua lại không mất key/model bên kia.
   { provider: 'gemini'|'muse',
     gemini: { apiKey, model },
     muse:   { apiKey, model, balance, balanceAt } }
   File cũ v1.1.0 { geminiApiKey, model } tự chuyển sang dạng mới khi đọc. */

/* v1.7.2: phong cách nhân vật Shorts — Huy bấm chip chọn riêng từng video,
   lựa chọn gắn đúng gói SHORTS đó; mặc định chỉ là gợi ý ban đầu. */
/* v1.7.4: danh sách phong cách CUỐI Huy chốt — đúng 6 nút, mỗi phong cách
   một bộ nhân vật + bối cảnh riêng đóng gói trong app, không lẫn bộ khác. */
function stylePack(pack,chars){const base='assets/styles/'+pack+'/';
 return {assetPack:pack,background:base+'boi-canh.webp',
  characters:(chars||[]).map(([role,label,file])=>({role,label,image:base+file}))};}
const STYLE_CHARS=[['hao','Hạo','hao.webp'],['ban-nu','Bạn nữ','ban-nu.webp'],
 ['ma-nu','Ma nữ','ma-nu.webp'],['ong-lao','Ông lão','ong-lao.webp']];
const CHARACTER_STYLES=[
 {id:'stick',label:'Người que',desc:'Người que 2D mặt tròn trắng, thân viên nang, tay chân que cong',...stylePack('nguoi-que',STYLE_CHARS)},
 {id:'chibi',label:'Chibi',desc:'Đầu to, thân nhỏ, mắt to, dễ thương',...stylePack('chibi',STYLE_CHARS)},
 {id:'chibi-comic',label:'Chibi truyện tranh',desc:'Chibi viền truyện tranh, bộ nhân vật + nền riêng',...stylePack('chibi-truyen-tranh',STYLE_CHARS)},
 {id:'hand-drawn',label:'Vẽ tay',desc:'Nét vẽ tay, màu nước/gouache',...stylePack('ve-tay',STYLE_CHARS)},
 {id:'toon-adult',label:'Toon người lớn',desc:'Tỷ lệ người lớn, toon rõ nét (chưa có bộ nhân vật riêng)',assetPack:null,background:null,characters:[]},
 {id:'fixed-channel',label:'Nhân vật cố định',desc:'Giữ một nhân vật nhận diện cố định mọi video (chưa có bộ riêng)',assetPack:null,background:null,characters:[]},
];
/* Gói cũ (v1.7.2/1.7.3) dùng id đã bỏ khỏi UI: vẫn đọc được, quy về
   Toon người lớn và giữ legacyId để không mất dấu gói cũ. */
const STICKMAN_STYLES=[{"code": "A1", "engine": "model", "label": "Classic Black & White", "desc": "Đen trắng, điểm đỏ, nét nguệch ngoạc", "accent": "#e11d2e", "bg": "#050505", "effect": "grain", "voice": "Giọng kể trầm, nhịp phim câm", "sfx": "piano cũ, tiếng lách cách phim"}, {"code": "A2", "engine": "model", "label": "Modern Pop", "desc": "Mũ đỏ, áo vàng, phố trắng tối giản", "accent": "#e11d2e", "bg": "#f4f7f8", "effect": "pop", "voice": "Giọng trẻ, nhanh, nhấn hook", "sfx": "pop, whoosh, chuông ngắn"}, {"code": "A3", "engine": "model", "label": "Prehistoric Cave", "desc": "Hang động, lửa trại, da thú", "accent": "#8a5a33", "bg": "#caa06a", "effect": "cave", "voice": "Giọng kể thô, chậm", "sfx": "trống da, đá gõ, gió hang"}, {"code": "A4", "engine": "model", "label": "Cozy Storytelling", "desc": "Quán cà phê ấm, nét dịu", "accent": "#7c8da6", "bg": "#d8e2e5", "effect": "warm", "voice": "Giọng ấm, gần gũi", "sfx": "guitar nhẹ, tách trà, giấy lật"}, {"code": "A5", "engine": "model", "label": "Historical Cartoon", "desc": "Phố cổ/lâu đài, trang phục lịch sử chi tiết", "accent": "#7c4a21", "bg": "#a8d8f0", "effect": "sepia", "voice": "Giọng thuyết minh trang trọng", "sfx": "trống hành quân, chuông, giấy cuộn"}, {"code": "A6", "engine": "model", "label": "Amber Noir", "desc": "Mặt đen, hoodie cam, phố đêm hổ phách", "accent": "#f59e0b", "bg": "#1c1410", "effect": "amber", "voice": "Giọng trầm đêm muộn", "sfx": "jazz đêm, mưa phố, neon xa"}, {"code": "A7", "engine": "model", "label": "Rubber Hose Classic", "desc": "Tay chân cao su, găng trắng, phố xám", "accent": "#222222", "bg": "#cfd4d1", "effect": "rubber", "voice": "Giọng vui nhộn cổ điển", "sfx": "kèn, lò xo, bước chân hoạt hình"}, {"code": "A8", "engine": "model", "label": "Gouache Storybook", "desc": "Gouache vẽ tay, phố nắng dịu", "accent": "#5b8c5a", "bg": "#bfe3f2", "effect": "ghibli", "voice": "Giọng dịu, chậm", "sfx": "piano, gió đồng, chim xa"}, {"code": "A9", "engine": "model", "label": "Voxel Sandbox", "desc": "Rừng voxel đêm tím, khối phát sáng", "accent": "#a855f7", "bg": "#160b2e", "effect": "voxel", "voice": "Giọng phiêu lưu game", "sfx": "chiptune nhẹ, khối xếp, bước chân"}, {"code": "A10", "engine": "model", "label": "Paper Stop Motion", "desc": "Giấy cắt stop-motion, tuyết ấm", "accent": "#c94f3d", "bg": "#315b7a", "effect": "paper", "voice": "Ít thoại, kể bằng hành động", "sfx": "giấy xé, bìa cọ, đồ vật gỗ"}, {"code": "B1", "engine": "code", "label": "Minimal Line Art", "desc": "Nét tối giản đen trắng, điểm đỏ", "accent": "#e11d2e", "bg": "#ffffff", "effect": "minimal", "voice": "Giọng deadpan, bình thản", "sfx": "click, pop tối giản, im lặng có nhịp"}, {"code": "B2", "engine": "code", "label": "Colorful Hand-Drawn", "desc": "Vẽ tay màu, phòng đêm xanh", "accent": "#f2c14e", "bg": "#14213d", "effect": "hand", "voice": "Giọng thân thiện, biểu cảm", "sfx": "bút chì, giấy, chuông màu"}, {"code": "B3", "engine": "code", "label": "Retro TV", "desc": "Biểu tượng trắng, TV CRT retro", "accent": "#22ff88", "bg": "#050505", "effect": "crt", "voice": "Giọng phát thanh cũ", "sfx": "nhiễu TV, beep, băng tua"}, {"code": "B4", "engine": "code", "label": "Survival Thriller", "desc": "Áo trùm vàng, mặt nạ chảy, đêm tối gắt sinh tồn", "accent": "#dc2626", "bg": "#0b1622", "effect": "thriller", "voice": "Giọng căng, câu ngắn", "sfx": "tim đập, gió, cành gãy"}, {"code": "B5", "engine": "code", "label": "Avatar Explainer", "desc": "Avatar người que, nền kem điểm đỏ", "accent": "#e11d2e", "bg": "#f3ead8", "effect": "avatar", "voice": "Giọng rõ, tốc độ vừa", "sfx": "pop thông tin, click, whoosh nhẹ"}, {"code": "B6", "engine": "code", "label": "Meme Story Animation", "desc": "Đầu to nửa người mặt meme, thân vest nhỏ tay chân que, phố watercolor", "accent": "#a855f7", "bg": "#f6c453", "effect": "meme", "voice": "Giọng hài, nhấn punchline", "sfx": "vine boom nhẹ, pop, record scratch"}, {"code": "B7", "engine": "code", "label": "Pixel Theater", "desc": "Sân thượng/rừng/phòng pixel, nhân vật pixel nhỏ", "accent": "#22c55e", "bg": "#241b4d", "effect": "pixel", "voice": "Giọng game 8-bit", "sfx": "chiptune, coin, jump"}, {"code": "B8", "engine": "code", "label": "Greek Mythology", "desc": "Thần thoại cel shading phẳng, đền Hy Lạp hoàng hôn", "accent": "#b45309", "bg": "#e8d5a8", "effect": "greek", "voice": "Giọng kể sử thi", "sfx": "đàn lia, sấm xa, chuông đền"}, {"code": "B9", "engine": "code", "label": "Whiteboard Animation", "desc": "Bảng trắng vẽ từng nét xanh", "accent": "#2563eb", "bg": "#ffffff", "effect": "whiteboard", "voice": "Giọng giảng giải từng bước", "sfx": "bút lông vẽ, tẩy, pop"}, {"code": "B10", "engine": "code", "label": "Slice of Life", "desc": "Phòng phẳng mảng đặc, nhân vật trắng bo tròn", "accent": "#fb7185", "bg": "#e8c39a", "effect": "warm", "voice": "Giọng đời thường, ấm", "sfx": "quán cà phê, bước chân, chuông cửa"}];

/* v1.7.19: spec 4 phần từng bản theo mẫu gốc Huy gửi (phan-tich-cach-ve-A-B.md). Mẫu gốc chuẩn duy nhất, v1.7.15 hủy. */
const STICKMAN_SPEC={"A1": ["stick đen/trắng rất nhỏ, đầu tròn, điểm đỏ duy nhất", "nền trắng/đen phẳng, khối hình học lớn, đường chéo, 3 lớp, nhiều khoảng trống", "di chuyển đồ họa, nhảy cắt theo khối", "tương phản đen/trắng + điểm đỏ, hook trực diện"], "A2": ["đầu tròn trắng nhỏ, mũ đỏ, áo vàng, tay chân đen mảnh", "trắng lưới phối cảnh mờ ánh cyan hoặc cảnh màu điện ảnh, nhân vật 1/4-1/3 khung", "đi/chạy nhẹ rõ nhịp", "hiện đại nhanh, chuyển cảnh theo lưới"], "A3": ["người hang vẽ tay thô, tóc xù, áo da thú đốm", "hang/lửa/đá màu đất, nét thô, hang tối lớp xa, nhân vật nhỏ hơn hang/gấu", "vụng, ngã, phản ứng phóng đại", "hài sinh tồn, vấn đề nhỏ thành thảm họa"], "A4": ["trắng đầu tròn vừa, thân capsule, má hồng nhẹ", "ga/quán pastel ấm bo tròn, nội thất đúng tỉ lệ, 35-45% khung", "đi chậm, ngồi, cầm cốc", "đời thường ấm, nhịp chậm"], "A5": ["đầu tròn trắng viền mực đậm, trang phục lịch sử chi tiết", "phố/đền/lâu đài nhiều màu viền mực, công trình lớn hơn nhân vật", "đi/chạy cử chỉ rõ theo trang phục", "lịch sử hài, đạo cụ cùng thời kỳ"], "A6": ["đầu tròn đen mắt miệng cam phát sáng, hoodie cam", "phố đêm đen/tím/cam amber, đèn, vũng phản sáng, nhân vật nhỏ dưới đèn", "đi phố đêm, dừng dưới đèn, quay đầu", "bí ẩn điện ảnh, ánh sáng dẫn cảm xúc"], "A7": ["mặt tròn trắng mắt oval lớn, găng trắng, quần short giày đen", "phố cổ xám/xanh nhạt/kem nét xước, nhà hơi méo đúng tỉ lệ", "tay chân đàn hồi squash-and-stretch", "slapstick cổ điển, phản ứng dây chuyền"], "A8": ["nhỏ tỉ lệ tự nhiên, khăn đỏ, trang phục rõ", "gouache trời xanh mây lớn, phố châu Âu phối cảnh sâu, nhân vật rất nhỏ so nhà", "đi/đạp xe nhẹ, khăn tóc bay", "thơ du hành, cảnh đẹp dẫn truyện"], "A9": ["đầu hộp vuông, thân tay chân khối voxel", "thế giới voxel khối vuông cạnh sắc, nhà/cây/đất theo lưới", "di chuyển theo khối, nhảy từng ô", "sandbox/game xây dựng khám phá"], "A10": ["đầu tròn giấy ngà, trang phục giấy cắt lớp", "sân khấu giấy nhiều lớp, mép giấy bóng đổ thật, nhà lớn hơn nhân vật", "stop-motion giật nhẹ, giấy rung", "thủ công ấm, vật giấy biến đổi"], "B1": ["giấy ngà nét đen mảnh, đầu tròn thân stick nhỏ, biểu cảm lớn", "giấy trống, vài nét đen, đạo cụ/chữ đỏ, nhiều khoảng trống", "nét vẽ xuất hiện, đi/chỉ tối giản", "tối giản, chữ và đạo cụ đỏ nhấn ý"], "B2": ["stick nhỏ đầu tròn nét mực mảnh màu mềm", "phòng ngủ giấy ấm, giường/cửa/bàn đúng tỉ lệ, nhân vật nhỏ trong phòng", "đời thường nhỏ, nhẹ", "tâm lý/giấc ngủ/điện thoại, phụ đề nhẹ"], "B3": ["trắng/xám phát sáng bo tròn gần không mặt", "nền đen scanline nhiễu hạt, khung TV phát sáng, ít vật thể", "chậm, bí ẩn, nhấp nháy nhẹ", "bí ẩn tín hiệu đêm, nhiều khoảng tối"], "B4": ["trùm mũ vàng, mặt nạ trắng chảy, tỉ lệ người thật hơn stick", "đêm/sinh tồn tối gắt hoạt hình, ánh sáng một hướng, mưa/sương, công trình đúng tỉ lệ", "thận trọng, chạy trốn, cận mặt lo âu", "luật sinh tồn, đếm ngược, đe dọa ngoài khung"], "B5": ["người dẫn stick góc, nhân vật chính giữa, biểu cảm rõ", "giấy ấm trống, đạo cụ minh họa, chữ đen/đỏ", "chỉ tay, diễn lại theo lời đọc", "giải thích, mỗi câu một hình"], "B6": ["đầu tròn trắng rất to khoảng nửa chiều cao, tóc nâu chẻ ngôi, mặt meme mày nhướng mắt nửa nhắm liếc ngang miệng nhỏ lệch phẳng, thân vest rất nhỏ, tay chân que mảnh dài", "phố/quán watercolor sơn mềm viền mực lỏng kem ấm painterly, nhà lớn hơn nhân vật, 3 lớp", "mặt đổi biểu cảm, dừng nhịp hài, tay chân que vung", "đời thường phóng đại, punchline bằng mặt"], "B7": ["pixel rất nhỏ nét sắc, đầu pixel xương trắng", "sân thượng/rừng/phòng pixel bộ đầu tiên Huy chốt, nền tảng/đạo cụ pixel sắc, nhân vật nhỏ hơn công trình", "bước pixel, nhảy nền tảng", "game lựa chọn, giao diện/vật phẩm dẫn truyện"], "B8": ["hoạt hình chi tiết đầu to vừa, tóc xoăn râu vương miện toga, mặt mắt mũi miệng má", "đền Hy Lạp cel shading phẳng sơn ấm, cột/bậc thang lớn hơn nhân vật nhiều lần, hoàng hôn mảng đặc không thật", "mượt, cử chỉ hoàng gia", "thần thoại thử thách trả giá bài học"], "B9": ["nét đen mảnh bảng trắng đầu tròn mặt đơn giản", "bảng trắng sơ đồ/đạo cụ vẽ từng nét, ít màu xanh/xám, bố cục thoáng", "nét vẽ từng nét rồi hành động", "sơ đồ ẩn dụ chữ tay"], "B10": ["trắng bo tròn gần không mặt, thân capsule tay chân mảnh", "phòng/đêm 2D phẳng mảng màu đặc, không gradient/texture/đổ bóng thật, nội thất đúng tỉ lệ 35-45% khung", "đi/ngồi/nhìn điện thoại chậm", "lát cắt đời sống, ánh sáng cyan/vàng dẫn cảm xúc"]};
function cleanStickmanStyle(raw,fallback){
 const src=(raw&&typeof raw==='object')?raw:{};const fb=(fallback&&typeof fallback==='object')?fallback:{};
 const code=String(src.code||src.id||fb.code||fb.id||'B1').toUpperCase();
 const def=STICKMAN_STYLES.find(x=>x.code===code)||STICKMAN_STYLES.find(x=>x.code==='B1');
 const sp=STICKMAN_SPEC[def.code]||[];
 return {...def,spec:{character:sp[0]||'',background:sp[1]||'',movement:sp[2]||'',storytelling:sp[3]||'',consistency:'Đồng nhất nhân vật mọi cảnh/mọi video cùng bản: tỉ lệ đầu/thân, mặt, tóc, trang phục, tay chân; chỉ đổi biểu cảm/tư thế/hành động/bối cảnh. Nhân vật nhỏ hơn nhà/công trình, bối cảnh 3 lớp xa/giữa/gần, phụ đề nhỏ dưới cùng không che thân, cảnh 2D nhân vật chuyển động thật.'},enabled:src.enabled!==undefined?!!src.enabled:!!fb.enabled,
  localDefault:def.engine==='code',paidApiDefault:false,
  source:'doorlessai/stickman-video-director (MIT) — catalog tích hợp trong app, renderer local tự triển khai'};
}
const LEGACY_STYLE_IDS=['anime-3d','robot','pet','clay','near-real','flat-cartoon','pastel','neon','cinematic'];
function cleanCharacterStyle(raw,fallback){
 const src=(raw&&typeof raw==='object'&&!Array.isArray(raw))?raw:{};
 const fb=(fallback&&typeof fallback==='object')?fallback:{};
 const legacyId=LEGACY_STYLE_IDS.includes(src.id)?src.id:(LEGACY_STYLE_IDS.includes(fb.id)?fb.id:null);
 const id=CHARACTER_STYLES.some(x=>x.id===src.id)?src.id:
   (CHARACTER_STYLES.some(x=>x.id===fb.id)?fb.id:'toon-adult');
 const def=CHARACTER_STYLES.find(x=>x.id===id);
 const c=(src.custom&&typeof src.custom==='object')?src.custom:((fb.custom&&typeof fb.custom==='object')?fb.custom:{});
 const txt=(v,n)=>String(v||'').trim().slice(0,n||300);
 const color=(v,d)=>/^#[0-9a-f]{6}$/i.test(String(v||''))?String(v):d;
 let ref=null; const r=src.referenceImage||fb.referenceImage;
 if(r&&typeof r==='object'){
  const dataUrl=String(r.dataUrl||'');
  if(/^data:image\/(png|jpe?g|webp);base64,/i.test(dataUrl)&&dataUrl.length<=3500000)
   ref={name:txt(r.name,160)||'anh-mau.png',dataUrl};
  else if(r.name) ref={name:txt(r.name,160),dataUrl:''};
 }
 return {id,label:def.label,desc:def.desc,legacyId,
  assetPack:def.assetPack||null,background:def.background||null,
  characters:(def.characters||[]).map(c=>({...c})),
  fixedCharacter:src.fixedCharacter!==undefined?!!src.fixedCharacter:(id==='fixed-channel'||!!fb.fixedCharacter),
  characterName:txt(src.characterName||fb.characterName,120),
  custom:{hair:txt(c.hair),face:txt(c.face),outfit:txt(c.outfit),
   mainColor:color(c.mainColor,'#2f6fb2'),accentColor:color(c.accentColor,'#f2c14e'),
   accessories:txt(c.accessories),notes:txt(c.notes,600)},
  referenceImage:ref,stickman:cleanStickmanStyle(src.stickman||src.stickmanStyle,fb.stickman||fb.stickmanStyle)};
}

/* v1.7.7: gói render có thể ghi style/assetPack thay characterStyle */
function styleIdFromAny(v){
 if(!v)return null;
 if(typeof v==='string'){
  const x=v.trim().toLowerCase();
  return {'nguoi-que':'stick','người que':'stick',stick:'stick',chibi:'chibi',
   'chibi-truyen-tranh':'chibi-comic','chibi truyện tranh':'chibi-comic','chibi-comic':'chibi-comic',
   've-tay':'hand-drawn','vẽ tay':'hand-drawn','hand-drawn':'hand-drawn'}[x]||null;
 }
 if(typeof v==='object')return styleIdFromAny(v.id)||styleIdFromAny(v.assetPack)||styleIdFromAny(v.label)||styleIdFromAny(v.name);
 return null;
}
function characterStyleFromPackage(pkg,scene){
 const vals=[scene&&scene.characterStyle,scene&&scene.style,scene&&scene.assetPack,
  pkg&&pkg.characterStyle,pkg&&pkg.style,pkg&&pkg.assetPack];
 for(const v of vals){const id=styleIdFromAny(v);if(id)return cleanCharacterStyle({id,
  custom:(v&&typeof v==='object'&&v.custom)||undefined,
  characterName:(v&&typeof v==='object'&&v.characterName)||undefined,
  stickman:(v&&typeof v==='object'&&(v.stickman||v.stickmanStyle))||pkg.stickmanStyle||pkg.stickman||undefined});}
 return cleanCharacterStyle(pkg&&pkg.characterStyle,readSettings().shortsCharacterStyle);
}
function characterStyleText(st){
 const x=cleanCharacterStyle(st); const c=x.custom;
 return 'Phong cách nhân vật video này: '+x.label+' ('+x.desc+').'+
  (x.assetPack?' Bộ assets riêng của phong cách này (assetPack: '+x.assetPack+'): bối cảnh '+x.background+
   (x.characters.length?'; nhân vật '+x.characters.map(c=>c.label+' ('+c.image+')').join(', '):'; chưa có bộ nhân vật riêng, chỉ dùng nền của bộ này')+
   '. Chỉ dùng đúng bộ này, KHÔNG lẫn nhân vật/bối cảnh của phong cách khác.':' Phong cách này chưa có bộ nhân vật/bối cảnh riêng trong app.')+
  (x.fixedCharacter?' Nhân vật cố định nhận diện kênh'+(x.characterName?': '+x.characterName:'')+', giữ nguyên nhận diện qua mọi cảnh/video.':'')+
  (c.hair?' Tóc: '+c.hair+'.':'')+(c.face?' Mặt: '+c.face+'.':'')+
  (c.outfit?' Trang phục: '+c.outfit+'.':'')+
  ' Màu chính '+c.mainColor+', màu nhấn '+c.accentColor+'.'+
  (c.accessories?' Phụ kiện: '+c.accessories+'.':'')+
  (c.notes?' Ghi chú phong cách: '+c.notes+'.':'')+
  ' TẤT CẢ nhân vật trong video — nhân vật chính, nhân vật phụ, ma/quái và nhân vật mới Phương Thảo nghĩ ra — đều phải vẽ đúng phong cách '+x.label+' này, cùng một bộ nhận diện/trạng thái của bộ đã chọn, không chỉ nhân vật chính và không lẫn phong cách khác.'+
  (x.referenceImage?' Ảnh mẫu tham chiếu: '+x.referenceImage.name+
   (x.referenceImage.dataUrl?' (đi kèm gói cầu nối characterStyle.referenceImage, tách chunk nếu lớn)':'')+'.':'');
}

/* v1.7.4: trường style rõ ràng trong mọi gói SHORTS/IDEA (cầu nối +
   Telegram) để Muse tự tạo chính/phụ/ma đúng bộ khi đóng gói/render. */
function styleField(st){const x=cleanCharacterStyle(st);
 return {id:x.id,label:x.label,assetPack:x.assetPack,background:x.background,
  characters:x.characters,legacyId:x.legacyId||null,stickman:x.stickman};}
function styleFieldText(st){const s=styleField(st);
 return 'style: '+JSON.stringify(s)+'\nPhong cách đã chọn: '+s.label+' ('+s.id+')'+
  (s.assetPack?'; bộ nhân vật/bối cảnh assetPack='+s.assetPack+', background='+s.background+
   (s.characters.length?', nhân vật: '+s.characters.map(c=>c.label+'='+c.image).join(', '):', chưa có bộ nhân vật riêng')
   :'; chưa có bộ nhân vật/bối cảnh riêng')+
  '. Muse đóng gói/render: TẤT CẢ nhân vật chính/phụ/ma/quái/mới đều đúng phong cách + bộ này, không lẫn bộ khác.';}
/* v1.7.3: thể loại Shorts chọn riêng từng video (Huy chốt chỉnh một thể).
   "Hoạt hình kinh dị" theo skill horror-toon-shorts: nhân vật chính cố định
   Hạo, bối cảnh/phụ/ma nguyên bản thay đổi theo Phương Thảo. */
const SHORTS_GENRES=[
 {id:'realtoon',label:'Realtoon thường',desc:'Hoạt hình 3D realtoon như trước'},
 {id:'hoat-hinh-kinh-di',label:'Hoạt hình kinh dị',desc:'Hạo 17 tuổi · mưa đêm · đếm ngược · cú hù cuối'},
];
const HAO_CHARACTER={
 name:'Hạo', age:17, role:'Học sinh cấp 3, tò mò nhưng nhát, hay bị cuốn vào chuyện ma',
 look:'Tóc đen rối ướt mưa, mắt to biểu cảm, áo mưa vàng sẫm dài mũ trùm hạ sau lưng, áo thun đen, khăn quàng đỏ nhỏ thắt nút trước cổ, quần jean xanh đậm, sneaker trắng bẩn, tay cầm đèn pin nhỏ ánh sáng lạnh',
 colors:{raincoat:'#D9A62E',scarf:'#B3232A',night:'#10283F',black:'#101418'},
 style:'Hoạt hình 3D low-poly đơn giản: đầu tròn to, thân ngắn, tay chân mảnh, mặt đơn giản, matte ít chi tiết, viền sáng mảnh',
 referenceImage:'assets/nhan-vat-chinh-hao.webp', fixed:true,
};
function cleanGenre(raw,fallback){
 const src=(raw&&typeof raw==='object'&&!Array.isArray(raw))?raw:{};
 const fb=(fallback&&typeof fallback==='object')?fallback:{};
 const idIn=typeof raw==='string'?raw:src.id;
 const id=SHORTS_GENRES.some(x=>x.id===idIn)?idIn:
   (SHORTS_GENRES.some(x=>x.id===fb.id)?fb.id:'realtoon');
 const def=SHORTS_GENRES.find(x=>x.id===id);
 const captionEn=src.captionEn!==undefined?!!src.captionEn:!!fb.captionEn;
 return {id,label:def.label,desc:def.desc,captionEn: id==='hoat-hinh-kinh-di'?captionEn:false,
  mainCharacter: id==='hoat-hinh-kinh-di'?{...HAO_CHARACTER}:null};
}
function isHorrorGenre(g){return cleanGenre(g).id==='hoat-hinh-kinh-di';}
function genreText(g){
 const x=cleanGenre(g);
 if(x.id!=='hoat-hinh-kinh-di') return 'Thể loại video này: Realtoon thường (genre: realtoon).';
 return 'Thể loại video này: Hoạt hình kinh dị (genre: hoat-hinh-kinh-di) theo skill horror-toon-shorts. '+
  'Nhân vật chính CỐ ĐỊNH mọi video: '+HAO_CHARACTER.name+', '+HAO_CHARACTER.age+' tuổi, '+HAO_CHARACTER.role+'. '+
  'Nhận diện khóa không đổi tên/tuổi/ngoại hình: '+HAO_CHARACTER.look+'. '+
  'Phong cách vẽ: '+HAO_CHARACTER.style+'; bối cảnh 3D tối xanh navy, mưa/sương, ánh sáng lạnh, đèn pin là nguồn sáng chính. '+
  'Bối cảnh, nhân vật phụ, ma/quái và đạo cụ NGUYÊN BẢN thay đổi theo câu chuyện. '+
  'Cấu trúc: hook 3 giây, 1 luật chơi/lời nguyền rõ, 3-5 cảnh leo thang, đếm ngược hoặc lựa chọn sinh tử gần cuối, cú hù cuối cắt đen. '+
  'Không máu me chi tiết, không sao chép cốt truyện/nhân vật/ma của video mẫu hay nguồn nào, không thương hiệu/logo/tiền thật. '+
  'Phụ đề Việt chính chữ trắng viền đen; phụ đề Anh phụ '+(x.captionEn?'BẬT (mỗi cảnh thêm captionEn ngắn)':'TẮT')+'. '+
  'Số đếm ngược hiện to giữa khung, số cuối màu đỏ.';
}

/* v1.7.8: bước Chọn skill trước phong cách/kịch bản (Huy chốt).
   Realtoon Shorts / Hoạt hình kinh dị / Stickman Video Director.
   Lựa chọn skill+style gắn gói SHORTS/IDEA/render. */
const SHORTS_SKILLS=[
 {id:'realtoon',label:'Realtoon Shorts',desc:'Toon 3D trong bối cảnh gần thật, phụ đề Việt, giọng nam chính',
  styleIds:['toon-adult','fixed-channel']},
 {id:'hoat-hinh-kinh-di',label:'Hoạt hình kinh dị',desc:'Hạo 17 tuổi cố định · 6 phong cách · mưa đêm · đếm ngược · cú hù',
  styleIds:['stick','chibi','chibi-comic','hand-drawn','toon-adult','fixed-channel']},
 {id:'stickman-director',label:'Stickman Video Director',desc:'A1–A10 Model Engine · B1–B10 Code Engine local mặc định · cảnh 2D, nhân vật 3D chuyển động thật',
  styleIds:['stick'],stickmanCodes:STICKMAN_STYLES.map(x=>x.code)},
];
function skillIdFromAny(v){
 if(!v)return null;
 const raw=typeof v==='string'?v:(v.id||v.skillId||v.name||v.label||'');
 const x=String(raw).trim().toLowerCase();
 return {'realtoon':'realtoon','realtoon-shorts':'realtoon','realtoon shorts':'realtoon',
  'hoat-hinh-kinh-di':'hoat-hinh-kinh-di','horror':'hoat-hinh-kinh-di','hoạt hình kinh dị':'hoat-hinh-kinh-di',
  'stickman-director':'stickman-director','stickman':'stickman-director',
  'stickman video director':'stickman-director','directing-stickman-videos':'stickman-director'}[x]||null;
}
function cleanSkill(raw,fallback,genre,style){
 const id=skillIdFromAny(raw)||skillIdFromAny(fallback)||
  ((style&&style.stickman&&style.stickman.enabled)?'stickman-director':
   cleanGenre(genre).id==='hoat-hinh-kinh-di'?'hoat-hinh-kinh-di':
   (style&&style.assetPack)?'hoat-hinh-kinh-di':'realtoon');
 const def=SHORTS_SKILLS.find(x=>x.id===id);
 return {id:def.id,label:def.label,desc:def.desc,styleIds:def.styleIds.slice(),
  ...(def.stickmanCodes?{stickmanCodes:def.stickmanCodes.slice()}:{})};
}
function savedSkill(){const v=readSettings().shortsSkill;return skillIdFromAny(v)?cleanSkill(v):null;}
function skillText(skill,genre,style){
 const x=cleanSkill(skill,null,genre,style);
 const styleLine=x.id==='stickman-director'&&style&&style.stickman
  ?' Phong cách Stickman: '+style.stickman.code+' · '+style.stickman.label+
   ' ('+(style.stickman.engine==='code'?'Code Engine local, mặc định, không API trả phí':'Model Engine: storyboard/prompt direction, app vẫn render local, không tự gọi API trả phí')+
   '), giọng: '+style.stickman.voice+', SFX: '+style.stickman.sfx+'. Spec 4 phần bản '+style.stickman.code+': nhân vật: '+((style.stickman.spec||{}).character||'')+'; bối cảnh: '+((style.stickman.spec||{}).background||'')+'; di chuyển: '+((style.stickman.spec||{}).movement||'')+'; kể truyện: '+((style.stickman.spec||{}).storytelling||'')+'. '+((style.stickman.spec||{}).consistency||'')
  :' Phong cách: '+((style&&style.label)||'')+'.';
 return 'Skill đã chọn: '+x.label+' (skill: '+x.id+').'+styleLine+
  ' Chọn skill xong mới chọn phong cách rồi mới ghi kịch bản; Phương Thảo viết và Muse đóng gói/render đúng skill + phong cách này, không lẫn skill/phong cách khác.'+
  (x.id==='stickman-director'?' Cảnh vật 2D theo phong cách, nhân vật 3D có khớp chuyển động thật (đi/chạy vung tay chân, quay đầu, cầm đèn), không dán ảnh tĩnh. Nguồn catalog: doorlessai/stickman-video-director (MIT), renderer local tự triển khai trong app.':'');
}
/* Chuẩn hóa một lựa chọn skill+genre+style cho nhất quán, giữ tương thích gói cũ. */
function reconcileSkillSelection(skillRaw,genreRaw,styleRaw,opts){
 const settings=readSettings();
 const useFb=!(opts&&opts.noSettingsFallback);
 let genre=cleanGenre(genreRaw,useFb?settings.shortsGenre:undefined);
 let style=cleanCharacterStyle(styleRaw,useFb?settings.shortsCharacterStyle:undefined);
 const explicitGenre=genreRaw&&(typeof genreRaw==='string'?genreRaw:genreRaw.id);
 const skill=cleanSkill(skillRaw||(explicitGenre?(genre.id==='hoat-hinh-kinh-di'?'hoat-hinh-kinh-di':
   (style.stickman&&style.stickman.enabled)?'stickman-director':'realtoon'):null),
  useFb?settings.shortsSkill:null,genre,style);
 if(skill.id==='hoat-hinh-kinh-di'){
   genre=cleanGenre({id:'hoat-hinh-kinh-di',captionEn:genre.captionEn});
   if(!skill.styleIds.includes(style.id))style=cleanCharacterStyle({...style,id:'stick'});
   style=cleanCharacterStyle({...style,stickman:{...style.stickman,enabled:false}});
 }else if(skill.id==='stickman-director'){
   genre=cleanGenre({id:'realtoon'});
   const code=(style.stickman&&style.stickman.code)||'B1';
   style=cleanCharacterStyle({...style,id:'stick',stickman:{code,enabled:true}});
 }else{
   genre=cleanGenre({id:'realtoon'});
   if(!skill.styleIds.includes(style.id))style=cleanCharacterStyle({...style,id:'toon-adult'});
   style=cleanCharacterStyle({...style,stickman:{...style.stickman,enabled:false}});
 }
 return {skill,genre,characterStyle:style};
}
function saveSkillSelectionDefaults(sel,opts){
 if(!(opts&&(opts.saveSkillDefault||opts.saveGenreDefault||opts.saveCharacterStyleDefault)))return;
 const st=readSettings();
 if(opts.saveSkillDefault||opts.saveGenreDefault)st.shortsSkill=sel.skill;
 if(opts.saveGenreDefault||opts.saveSkillDefault)st.shortsGenre=sel.genre;
 if(opts.saveCharacterStyleDefault||opts.saveSkillDefault)st.shortsCharacterStyle=sel.characterStyle;
 writeSettings(st);
}

const HORROR_SKILL_RULES=
 '\n\nKỸ NĂNG HOẠT HÌNH KINH DỊ (skill horror-toon-shorts, Huy chốt 21/12/2026):'+
 '\n- Nhân vật chính CỐ ĐỊNH: Hạo, 17 tuổi, học sinh cấp 3, tò mò nhưng nhát, hay bị cuốn vào chuyện ma. Nhận diện khóa: áo mưa vàng sẫm, khăn quàng đỏ nhỏ, đèn pin ánh sáng lạnh, tóc đen rối ướt mưa, quần jean xanh đậm, sneaker trắng bẩn. KHÔNG đổi tên/tuổi/ngoại hình Hạo trong bất kỳ kịch bản kinh dị nào.'+
 '\n- Phong cách đã chọn áp dụng cho TẤT CẢ nhân vật: Hạo, nhân vật phụ, ma/quái và mọi nhân vật mới nghĩ ra đều đổi theo đúng phong cách + bộ assets (assetPack) Huy bấm chọn, không chỉ Hạo, không lẫn bộ phong cách khác.'+
 '\n- Bối cảnh, nhân vật phụ, ma/quái, đạo cụ: tự sáng tạo NGUYÊN BẢN mỗi video (làng quê, trường học, bệnh viện bỏ hoang, chung cư, rừng, bến xe đêm…), không sao chép cốt truyện/nhân vật/thiết kế ma của video mẫu hay nguồn nào, không ma có tên nhận diện được.'+
 '\n- Cấu trúc: hook 3 giây đầu (tình huống chết người/câu hỏi rợn người) → 1 luật chơi/lời nguyền đơn giản có hậu quả rõ → 3-5 cảnh leo thang mỗi cảnh căng hơn → đếm ngược 5…4…3…2…1 hoặc lựa chọn sinh tử gần cuối → cú hù cuối 2-3 giây (mặt ma lao cận camera, cắt đen đột ngột) hoặc kết mở.'+
 '\n- Không máu me chi tiết: không nội tạng/chặt chém/máu phun/tra tấn; kinh dị bằng không khí, bóng tối, âm thanh, ánh mắt, chuyển động bất thường. Nhân vật có thể biến mất/bị kéo vào bóng tối/đông cứng.'+
 '\n- Hình ảnh: 3D low-poly đơn giản đầu to tay chân mảnh mặt đơn giản matte, nền tối xanh navy (#0b1622, #12263a, #1d3a52), mưa chéo khung, sương thấp, đèn nhấp nháy, chớp sáng, vignette; điểm nhấn đỏ duy nhất cho vật nguy hiểm, ánh đèn vàng yếu cho vùng an toàn.'+
 '\n- Camera: cận mặt/vật nguy hiểm ngay khung đầu, zoom chậm leo thang, rung nhẹ khi hoảng, đứng yên 1-2 giây im lặng trước cú hù, cắt cứng theo nhịp âm thanh.'+
 '\n- Lời đọc câu ngắn, ngắt nhịp dấu ba chấm chỗ gây căng; giọng nam trầm tốc độ bình thường, đoạn đếm ngược/lời nguyền có thể thì thầm.'+
 '\n- Mỗi cảnh ghi rõ cho Tuấn Kiệt đóng gói: bối cảnh, nhân vật (Hạo/phụ/ma), hành động (run/tremble/fall/crawl/ghost-float/lunge/point/coverFace), hiệu ứng (rain/fog/flicker/lightning/vignette), đạo cụ (wheel/well/door/lantern/gravestone), góc máy, lời đọc, phụ đề Việt, ghi chú âm thanh.';

const STICKMAN_SKILL_RULES=
 '\n\nKỸ NĂNG STICKMAN VIDEO DIRECTOR (catalog doorlessai/stickman-video-director, MIT; renderer local tự triển khai trong app):'+
 '\n- Huy bấm chọn skill Stickman Video Director rồi bấm phong cách A1–A10 (Model Engine) hoặc B1–B10 (Code Engine) trước khi ghi kịch bản; viết đúng phong cách đã chọn, không lẫn phong cách khác.'+
 '\n- Code Engine B1–B10 là mặc định local: render bằng code trong app + ffmpeg, KHÔNG dùng API tài trợ/trả phí. Model Engine A1–A10 chỉ là storyboard/prompt direction gắn vào gói, app vẫn render local, không tự gọi API trả phí.'+
 '\n- Cảnh vật 2D theo phong cách đã chọn; nhân vật là 3D có khớp chuyển động thật: đi/chạy tay chân vung ngược nhịp, quay đầu, biểu cảm, cầm đạo cụ/đèn; KHÔNG dán ảnh nhân vật 2D tĩnh trượt qua lại.'+
 '\n- Tất cả nhân vật chính/phụ đều cùng nét/màu phong cách đã chọn. Phụ đề, hướng giọng và SFX theo phong cách (ghi trong gói).'+
 '\n- Mỗi bản ghi đủ 4 phần trong gói (spec: nhân vật/bối cảnh/di chuyển/kể truyện) theo mẫu gốc Huy gửi; chọn bản nào đúng phong cách vẽ nhân vật + bối cảnh bản đó, đồng nhất nhân vật mọi cảnh, nhân vật nhỏ hơn công trình, bối cảnh 3 lớp xa/giữa/gần, phụ đề nhỏ dưới cùng. B10 phẳng mảng đặc không gradient/texture; B6 đầu to nửa người mặt meme tay chân que, bối cảnh watercolor; B7 sân thượng/rừng/phòng pixel bộ đầu tiên; B8 cel shading phẳng; B4 tối gắt hoạt hình.'+
 '\n- Cấu trúc: hook 3 giây, mỗi beat một hành động nhìn thấy được, camera theo hành động, kết có câu chốt/punchline. Truyện gốc, không thương hiệu/logo/tiền thật.';

function defaultSettings() {
  return {
    provider: 'gemini',
    gemini: { apiKey: '', model: DEFAULT_MODEL },
    muse: { apiKey: '', model: DEFAULT_MUSE_MODEL, keys: [], balance: null, balanceAt: null },
    nov: { apiKey: '', model: NOV_MODEL, balanceCredit: null, balanceAt: null, balanceError: '' },
    klinkai: { apiKey: '' }, // v2.0.21 app Klinkai Shop rieng
    onlineWorker: { enabled: false, url: '', token: '', pollMs: 45000 }, // v2.0.38 worker hỏi việc 45s/lần lúc rảnh, tối ưu miễn phí 24h
    vndRates: { novPerCredit: null, accgiarePerB: null }, // v2.0.24 ti gia Huy tu nhap, chua nhap = null khong bia
    telegram: { botToken: '', chatId: '', autoCheck: false, offset: 0, seen: [] },
    autoReview: true, // Muse quản trị viên tự duyệt ảnh/video kết quả (Huy chốt v1.6.1)
    replaceAnalysisGeminiFallback: false, // v1.7.26 QUY TẮC CỨNG Huy: Muse của huy 1 luôn Muse AccGiaRe (kịch bản/video/phân tích), không Gemini, lỗi thử lại Muse
    dailyShorts: false, // v2.0.36: Phương Thảo 08:00 phía Muse đảm nhiệm
    healthCheck: true, // v1.7.52 Muse kiểm tra sức khỏe app (Huy chốt mặc định bật) // Phương Thảo viết kịch bản hoạt hình 2 phút mỗi ngày khi mở app (Huy chốt v1.6.3)
    scriptProvider: 'auto', // v1.7.29 Huy chốt: nguồn viết kịch bản Phương Thảo — 'auto' Gemini lỗi tự chuyển Muse AccGiaRe, hoặc chọn tay 'gemini'/'muse'
    apiConcurrency: 100, // v1.7.33 Huy chốt đa luồng tối đa 100, chỉnh 1–100 trong Cài đặt AI
    shortsCharacterStyle: cleanCharacterStyle({ id: 'toon-adult' }), // gợi ý ban đầu, từng video chọn riêng
    shortsGenre: cleanGenre({ id: 'realtoon' }), // thể loại gợi ý ban đầu, từng video chọn riêng (v1.7.3)
    shortsSkill: null, // skill gợi ý đã lưu (v1.7.8); null = Huy chưa chọn/lưu skill
    shortsVoice: cleanShortsVoice(null), // v1.9.9 giọng Shorts; mặc định AccGiaRe nam trầm, tự trừ Nov hằng ngày TẮT
  };
}

/* v1.7.41 gộp chung nhiều key AccGiaRe: muse.keys[] là nguồn thật,
   muse.apiKey chỉ mirror key đầu tiên cho code cũ. Ưu tiên key ÍT token
   nhất trước để dùng hết, hết/lỗi chắc chắn chưa trừ thì chuyển key còn
   token; timeout/5xx mơ hồ không chuyển key để không trừ trùng. */
function museKeyId(apiKey) {
  return 'key-' + crypto.createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 12);
}
function cleanMuseKeys(rawMuse) {
  const raw = (rawMuse && typeof rawMuse === 'object') ? rawMuse : {};
  const out = [], seen = new Set();
  const push = (apiKey, label, balance, balanceAt, disabled) => {
    const k = String(apiKey || '').trim();
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push({ id: museKeyId(k), label: String(label || ('Key ' + (out.length + 1))).slice(0, 60),
      apiKey: k, balance: (balance && typeof balance === 'object') ? balance : null,
      balanceAt: balanceAt || null, disabled: !!disabled });
  };
  (Array.isArray(raw.keys) ? raw.keys : []).forEach((x) => {
    if (x && typeof x === 'object') push(x.apiKey, x.label, x.balance, x.balanceAt, x.disabled);
    else push(x, '', null, null, false);
  });
  if (raw.apiKey) push(raw.apiKey, out.length ? 'Key chính' : 'Key 1', raw.balance, raw.balanceAt, false);
  // Key chính cũ đứng đầu nếu vừa migrate; giữ thứ tự Huy thêm sau đó.
  return out.slice(0, 50);
}
function syncMuseMirror(muse) {
  muse.keys = cleanMuseKeys(muse);
  muse.apiKey = muse.keys.length ? muse.keys[0].apiKey : '';
  return muse;
}
function addMuseKey(muse, apiKey, label) {
  const k = String(apiKey || '').trim();
  muse.keys = cleanMuseKeys(muse);
  if (!k) return null;
  const existing = muse.keys.find((x) => x.apiKey === k);
  if (existing) { if (label) existing.label = String(label).slice(0, 60); syncMuseMirror(muse); return existing; }
  const entry = { id: museKeyId(k), label: String(label || ('Key ' + (muse.keys.length + 1))).slice(0, 60),
    apiKey: k, balance: null, balanceAt: null, disabled: false };
  muse.keys.push(entry);
  syncMuseMirror(muse);
  museBalanceCache = { at: 0, data: null, inflight: null, nextTryAt: 0, backoffMs: 0 };
  return entry;
}
function museKeyRemainingB(key) {
  const b = key && key.balance;
  if (!b) return null;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return n(b.keyRemainingB) !== null ? n(b.keyRemainingB) : n(b.balanceB);
}
function museTotalBalanceB(keys) {
  let total = 0, known = false;
  (keys || []).forEach((k) => { const v = museKeyRemainingB(k); if (v !== null) { total += Math.max(0, v); known = true; } });
  return known ? total : null;
}

function cleanProviderSettings(raw, fallbackModel) {
  const p = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  return {
    apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
    model: typeof p.model === 'string' && p.model ? p.model : fallbackModel,
  };
}
function cleanVndRates(r) {
  const one = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= 1e9 ? n : null; };
  return { novPerCredit: one(r && r.novPerCredit), accgiarePerB: one(r && r.accgiarePerB) };
}
function readSettings() {
  const out = defaultSettings();
  try {
    const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    // Nhà cung cấp cũ đã gỡ khỏi app: xóa hẳn cài đặt + key của nó khỏi
    // settings.json ngay khi đọc, giữ nguyên mọi cài đặt còn lại
    // (Gemini/Muse key, Telegram...). Provider cũ quay về mặc định Gemini,
    // nguồn kịch bản cũ quay về Tự động dự phòng.
    if (data && typeof data === 'object' && !Array.isArray(data) &&
        ('meta' in data || 'metaApiKey' in data || 'metaModel' in data ||
         'metaVideoModel' in data || 'metaImageModel' in data ||
         data.provider === 'meta' || data.scriptProvider === 'meta' ||
         (data.providers && typeof data.providers === 'object' && 'meta' in data.providers))) {
      const cleaned = { ...data };
      delete cleaned.meta; delete cleaned.metaApiKey; delete cleaned.metaModel;
      delete cleaned.metaVideoModel; delete cleaned.metaImageModel;
      if (cleaned.providers && typeof cleaned.providers === 'object') {
        cleaned.providers = { ...cleaned.providers }; delete cleaned.providers.meta;
      }
      if (cleaned.provider === 'meta') cleaned.provider = 'gemini';
      if (cleaned.scriptProvider === 'meta') cleaned.scriptProvider = 'auto';
      try { writeSettings(cleaned); } catch (_) { /* không ghi được thì vẫn dùng bản đã lọc trong bộ nhớ */ }
    }
    if (PROVIDERS.includes(data.provider)) out.provider = data.provider;
    out.gemini = cleanProviderSettings(data.gemini, DEFAULT_MODEL);
    // Migrate v1.1.0: { geminiApiKey, model } ở cấp ngoài cùng
    if (!out.gemini.apiKey && typeof data.geminiApiKey === 'string') out.gemini.apiKey = data.geminiApiKey;
    if ((!data.gemini || !data.gemini.model) && typeof data.model === 'string' && data.model) {
      out.gemini.model = data.model;
    }
    out.muse = cleanProviderSettings(data.muse, DEFAULT_MUSE_MODEL);
    out.muse.keys = cleanMuseKeys(data.muse);
    out.muse.apiKey = out.muse.keys.length ? out.muse.keys[0].apiKey : '';
    out.nov = cleanProviderSettings(data.nov, NOV_MODEL);
    if (!NOV_MODELS.includes(out.nov.model)) out.nov.model = NOV_MODEL;
    out.nov.balanceCredit = (data.nov && Number.isFinite(Number(data.nov.balanceCredit)) && data.nov.balanceCredit !== null && data.nov.balanceCredit !== '')
      ? Number(data.nov.balanceCredit) : null;
    out.nov.balanceAt = (data.nov && data.nov.balanceAt) || null;
    out.nov.balanceError = String((data.nov && data.nov.balanceError) || '').slice(0, 300);
    out.klinkai = { apiKey: (data.klinkai && typeof data.klinkai.apiKey === 'string') ? data.klinkai.apiKey : '' };
    out.onlineWorker = cleanOnlineWorkerSettings(data.onlineWorker);
    out.vndRates = cleanVndRates(data.vndRates);
    if (data.telegram && typeof data.telegram === 'object') {
      out.telegram = {
        botToken: typeof data.telegram.botToken === 'string' ? data.telegram.botToken : '',
        chatId: typeof data.telegram.chatId === 'string' ? data.telegram.chatId : '',
        autoCheck: !!data.telegram.autoCheck,
        offset: Number(data.telegram.offset || 0),
        seen: Array.isArray(data.telegram.seen) ? data.telegram.seen.slice(-500) : [],
      };
    }
    out.autoReview = data.autoReview !== false;
    out.replaceAnalysisGeminiFallback = false; // quy tắc cứng: bỏ qua giá trị cũ, không Gemini cho Muse của huy 1
    out.dailyShorts = data.dailyShorts === true && !!data.scheduleMigratedV2036;
    out.scheduleMigratedV2036 = !!data.scheduleMigratedV2036;
    out.healthCheck = data.healthCheck !== false;
    out.scriptProvider = cleanScriptProvider(data.scriptProvider);
    out.apiConcurrency = cleanApiConcurrency(data.apiConcurrency);
    out.shortsCharacterStyle = cleanCharacterStyle(data.shortsCharacterStyle);
    out.shortsGenre = cleanGenre(data.shortsGenre);
    out.shortsSkill = skillIdFromAny(data.shortsSkill) ? cleanSkill(data.shortsSkill) : null;
    out.shortsVoice = cleanShortsVoice(data.shortsVoice);
    if (data.muse && typeof data.muse === 'object') {
      out.muse.balance = (data.muse.balance && typeof data.muse.balance === 'object') ? data.muse.balance : null;
      out.muse.balanceAt = data.muse.balanceAt || null;
      const totalB = museTotalBalanceB(out.muse.keys);
      if (totalB !== null) out.muse.balance = { ...(out.muse.balance || {}), keyRemainingB: totalB, totalB };
    }
  } catch (_) { /* chưa có file / file hỏng: dùng mặc định, không bịa key */ }
  return out;
}
function writeSettings(settings) {
  // Không bao giờ ghi lại cài đặt/key của nhà cung cấp đã gỡ.
  if (settings && typeof settings === 'object') {
    delete settings.meta; delete settings.metaApiKey; delete settings.metaModel;
    delete settings.metaVideoModel; delete settings.metaImageModel;
    if (settings.providers && typeof settings.providers === 'object') delete settings.providers.meta;
    if (settings.provider === 'meta') settings.provider = 'gemini';
    if (settings.scriptProvider === 'meta') settings.scriptProvider = 'auto';
  }
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  const tmp = SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf8');
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  fs.renameSync(tmp, SETTINGS_FILE);
}
function publicProvider(p, defaultModel, extra) {
  return {
    hasKey: !!p.apiKey,
    keyLast4: p.apiKey ? p.apiKey.slice(-4) : '',
    model: p.model,
    defaultModel,
    ...(extra || {}),
  };
}
function publicSettings() {
  const s = readSettings();
  const active = s[s.provider];
  return {
    provider: s.provider,
    // Trường tương thích bản cũ: luôn chỉ nhà cung cấp ĐANG DÙNG
    hasKey: !!active.apiKey,
    keyLast4: active.apiKey ? active.apiKey.slice(-4) : '',
    model: active.model,
    defaultModel: s.provider === 'muse' ? DEFAULT_MUSE_MODEL : DEFAULT_MODEL,
    providers: {
      gemini: publicProvider(s.gemini, DEFAULT_MODEL),
      muse: publicProvider(s.muse, DEFAULT_MUSE_MODEL,
        { balance: s.muse.balance || null, balanceAt: s.muse.balanceAt || null,
          keyCount: (s.muse.keys || []).length,
          totalBalanceB: museTotalBalanceB(s.muse.keys || []),
          keys: publicMuseKeys(s.muse.keys || []) }),
      nov: publicProvider(s.nov || { apiKey: '', model: NOV_MODEL }, NOV_MODEL,
        { costCredit: NOV_COST_CREDIT, maxSeconds: 13,
          balanceCredit: (s.nov && s.nov.balanceCredit !== undefined) ? s.nov.balanceCredit : null,
          balanceAt: (s.nov && s.nov.balanceAt) || null,
          balanceError: (s.nov && s.nov.balanceError) || '' }),
    },
    klinkai: { hasKey: !!(s.klinkai && s.klinkai.apiKey), keyLast4: s.klinkai && s.klinkai.apiKey ? s.klinkai.apiKey.slice(-4) : '' },
    onlineWorker: publicOnlineWorkerSettings(s.onlineWorker),
    vndRates: cleanVndRates(s.vndRates),
    autoReview: s.autoReview !== false,
    shortsVoice: cleanShortsVoice(s.shortsVoice),
    replaceAnalysisGeminiFallback: false, museCuaHuy1Provider: 'muse',
    replaceAnalysisProvider: 'muse',
    dailyShorts: s.dailyShorts === true, scriptProvider: cleanScriptProvider(s.scriptProvider),
    healthCheck: s.healthCheck !== false, appHealth: appHealthPublic(),
    apiConcurrency: cleanApiConcurrency(s.apiConcurrency), apiGate: apiGateStatus(),
    shortsCharacterStyle: cleanCharacterStyle(s.shortsCharacterStyle),
    characterStyles: CHARACTER_STYLES, stickmanStyles: STICKMAN_STYLES,
    shortsGenre: cleanGenre(s.shortsGenre), genres: SHORTS_GENRES, haoCharacter: HAO_CHARACTER,
    shortsSkill: skillIdFromAny(s.shortsSkill) ? cleanSkill(s.shortsSkill) : null, skills: SHORTS_SKILLS,
    telegram: {
      hasToken: !!s.telegram.botToken,
      tokenLast4: s.telegram.botToken ? s.telegram.botToken.slice(-4) : '',
      chatId: s.telegram.chatId || '',
      autoCheck: !!s.telegram.autoCheck,
    },
  };
}

function writeStaff(staff) {
  fs.mkdirSync(path.dirname(STAFF_FILE), { recursive: true });
  const tmp = STAFF_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, staff }, null, 2), 'utf8');
  fs.renameSync(tmp, STAFF_FILE);
}
function cleanStaffMember(input, existing) {
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) return { error: 'Thiếu tên nhân viên' };
  const zone = ZONES.includes(input.zone) ? input.zone : 'video';
  const usedSlots = new Set(existing.map((s) => s.slotId));
  // Ưu tiên bàn trống đúng khu, sau đó bàn dự phòng, cuối cùng bàn trống bất kỳ
  const free = DESK_SLOTS.filter((d) => !usedSlots.has(d.id));
  const slot = free.find((d) => d.zone === zone) ||
    free.find((d) => d.id.startsWith('ban-du-phong')) || free[0];
  if (!slot) return { error: 'Hết bàn trống rồi (tối đa ' + MAX_STAFF + ' nhân viên). Sa thải bớt hoặc chờ bản mở rộng văn phòng.' };
  const shirtNum = Number(input.shirt);
  return {
    member: {
      id: 'nv-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      name,
      role: String(input.role || input.desc || 'Nhân viên').trim().slice(0, 80),
      emoji: String(input.emoji || (input.female ? '👩' : '🧑')).slice(0, 8),
      shirt: Number.isFinite(shirtNum) ? (shirtNum & 0xffffff) : 0x5aa9e6,
      hair: 0x2d2622,
      female: !!input.female,
      zone,
      slotId: slot.id,
      desc: String(input.desc || 'Nhân viên mới của Văn phòng AI.').trim().slice(0, 400),
    },
  };
}
// Việc của nhân viên bị sa thải / không còn trong đội: chuyển về Chưa giao, không mất việc.
// Việc đã Xong giữ nguyên trạng thái Xong, chỉ bỏ người phụ trách.
function releaseTasksOf(staffIds) {
  const ids = new Set(staffIds);
  const tasks = readTasks();
  let moved = 0;
  tasks.forEach((t) => {
    if (t.assignee && ids.has(t.assignee)) {
      // hủy việc đang xếp hàng / đang gọi AI của người bị sa thải
      const qi = runQueue.findIndex((q) => q.taskId === t.id);
      if (qi >= 0) runQueue.splice(qi, 1);
      const controller = running.get(t.id);
      if (controller) controller.abort();
      t.runState = null; t.error = '';
      t.assignee = null;
      if (t.status !== 'done') { t.status = 'unassigned'; moved++; }
    }
  });
  writeTasks(tasks);
  return moved;
}

const STATUSES = ['unassigned', 'doing', 'review', 'done'];
function cleanTasks(input) {
  if (!Array.isArray(input)) return null;
  if (input.length > 500) return null;
  const out = [];
  for (const t of input) {
    if (!t || typeof t !== 'object') return null;
    const title = String(t.title || '').trim().slice(0, 200);
    if (!title) continue;
    const attempts = Array.isArray(t.attempts) ? t.attempts.slice(-20).map((a) => ({
      at: Number(a && a.at || Date.now()),
      provider: [...PROVIDERS, 'nov'].includes(a && a.provider) ? a.provider : 'gemini',
      model: String(a && a.model || '').slice(0, 80),
      status: a && a.status === 'ok' ? 'ok' : 'error',
      result: String(a && a.result || '').slice(0, 60000),
      error: String(a && a.error || '').slice(0, 2000),
      feedback: String(a && a.feedback || '').slice(0, 2000),
      mediaId: a && a.mediaId ? String(a.mediaId).slice(0, 120) : null,
    })) : [];
    out.push({
      id: String(t.id || ('viec-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8))).slice(0, 80),
      title,
      note: String(t.note || '').slice(0, 8000),
      assignee: t.assignee ? String(t.assignee).slice(0, 40) : null,
      status: STATUSES.includes(t.status) ? t.status : 'unassigned',
      createdAt: Number(t.createdAt || Date.now()),
      result: String(t.result || '').slice(0, 60000),
      error: String(t.error || '').slice(0, 2000),
      runState: ['queued', 'running', 'error'].includes(t.runState) ? t.runState : null,
      attempts,
      feedback: String(t.feedback || '').slice(0, 2000),
      parentId: t.parentId ? String(t.parentId).slice(0, 80) : null,
      kind: ['text', 'image', 'video'].includes(t.kind) ? t.kind : 'text',
      mediaSource: ['gemini', 'muse', 'nov'].includes(t.mediaSource) ? t.mediaSource : null,
      providerSource: ['gemini', 'muse', 'nov'].includes(t.providerSource) ? t.providerSource : null,
      novUpscale: ['goc', '2k', '4k'].includes(t.novUpscale) ? t.novUpscale : 'goc',
      novModel: NOV_MODELS.includes(t.novModel) ? t.novModel : NOV_MODEL,
      novCostCredit: Number(t.novCostCredit) > 0 ? Number(t.novCostCredit) : null,
      aspect: ['9:16', '16:9', '1:1', '3:4', '4:3', '4:5', '21:9'].includes(t.aspect) ? t.aspect : '9:16',
      duration: Number(t.duration) >= 4 && Number(t.duration) <= 30 ? Math.round(Number(t.duration)) : 5,
      refVideoSeconds: Number(t.refVideoSeconds) > 0 ? Math.round(Number(t.refVideoSeconds)) : null,
      refUploadId: t.refUploadId ? String(t.refUploadId).slice(0, 120) : null,
      refUploadIds: (Array.isArray(t.refUploadIds) ? t.refUploadIds : []).map((x) => String(x).slice(0, 140)).filter(Boolean).slice(0, 8),
      faceLock: !!t.faceLock,
      mediaId: t.mediaId ? String(t.mediaId).slice(0, 120) : null,
      providerJobId: t.providerJobId ? String(t.providerJobId).slice(0, 200) : null,
      providerKeyId: t.providerKeyId ? String(t.providerKeyId).slice(0, 80) : null,
      providerJobKind: t.providerJobKind ? String(t.providerJobKind).slice(0, 40) : null,
      mediaStatus: t.mediaStatus ? String(t.mediaStatus).slice(0, 200) : '',
      origin: ['chat','motion','trend','win','replace'].includes(t.origin) ? t.origin : 'task',
      refVideoUploadId: t.refVideoUploadId ? String(t.refVideoUploadId).slice(0, 140) : null,
      tiktokUrl: String(t.tiktokUrl || '').slice(0, 600),
      motionColumnId: t.motionColumnId ? String(t.motionColumnId).slice(0, 80) : null,
      quality: ['720p','1080p'].includes(t.quality) ? t.quality : null,
      replaceJobId: t.replaceJobId ? String(t.replaceJobId).slice(0, 80) : null,
      segmentIndex: Number(t.segmentIndex || 0), segmentCount: Number(t.segmentCount || 1),
      sceneIndex: Number(t.sceneIndex || 0), segmentStart: Number(t.segmentStart || 0),
      segmentEnd: Number(t.segmentEnd || 0), targetDuration: Number(t.targetDuration || 0),
      creatorName: String(t.creatorName || '').slice(0, 80),
      costConfirmed: !!t.costConfirmed,
    });
  }
  return out;
}

/* ============================================================
   Phase 2 — nhân viên làm việc thật bằng Gemini API (key của Huy)
   ============================================================ */

/* v1.6.3: Phương Thảo học skill realtoon-shorts (quy tắc cốt lõi nhúng vào hồ sơ/prompt).
   v1.7.29: nguồn viết kịch bản Huy tự chọn Gemini / Muse AccGiaRe / Tự động
   dự phòng (Gemini lỗi tự chuyển Muse), mặc định tự động. */
const REALTOON_SKILL_RULES =
  '\n\nKỸ NĂNG SHORTS 3D REALTOON (đã học từ skill realtoon-shorts của Muse):' +
  '\n- Chỉ truyện/chủ đề GỐC tự nghĩ, không sao chép phim/truyện có bản quyền, không thương hiệu/logo/tiền thật, không người thật nổi tiếng.' +
  '\n- Hook 3 giây đầu: câu mở gây tò mò/nghịch lý, nói thẳng vấn đề, không chào hỏi vòng vo.' +
  '\n- Nhân vật toon 3D đơn giản, biểu cảm rõ, bối cảnh gần thật; mỗi cảnh một hành động rõ, chuyển cảnh theo nhịp lời thoại (beat).' +
  '\n- Lời thoại/lời dẫn tiếng Việt ngắn, dễ đọc thành tiếng; độ dài kịch bản khớp thời lượng yêu cầu (10 giây ≈ 25–35 từ lời đọc; 2 phút ≈ 260–320 từ lời đọc).' +
  '\n- Chia cảnh/beat theo mốc thời gian, mỗi beat ghi: hình ảnh nhân vật làm gì, góc máy, lời đọc, phụ đề ngắn hiện trên màn hình.' +
  '\n- Phụ đề tiếng Việt ngắn gọn từng câu, chữ lớn dễ đọc trên điện thoại dọc 9:16.' +
  '\n- Giọng đọc: nam trầm, tốc độ bình thường, rõ chữ. Video render 24fps, dọc 9:16.' +
  '\n- Kết thúc có câu chốt/đảo ngược đáng nhớ, gợi bình luận tự nhiên, không kêu gọi mua hàng nếu không được giao.';

const ROLE_PROMPTS = {
  'quan-ly': 'Bạn là Quản lý trong Văn phòng AI của Huy. Nhiệm vụ: nhận việc chung, phân tích yêu cầu, đề xuất cách chia việc cho đúng nhân viên, theo dõi tiến độ và báo cáo ngắn gọn, rõ ràng cho Giám đốc Huy. Trả lời bằng tiếng Việt, có cấu trúc, nêu rõ việc nào giao cho ai và bước tiếp theo.',
  'san-pham-win': 'Bạn là nhân viên Sản phẩm win trong Văn phòng AI của Huy, chuyên tiếp thị liên kết TikTok Shop thời trang nữ: chỉ áo, váy, đầm và set/bộ nguyên bộ (không quần lẻ, không chân váy). Phân tích sản phẩm Huy đưa vào: điểm bán hàng, đối tượng khách, góc quay/video, câu hook, rủi ro. Chỉ dùng dữ liệu Huy cung cấp; số liệu nào không có thì ghi rõ "chưa xác minh", tuyệt đối không bịa giá, lượt bán, hoa hồng hay link. Nếu Huy bảo tìm/chốt danh sách sản phẩm win mà không đưa dữ liệu sản phẩm thật, KHÔNG tự chốt danh sách: hướng dẫn Huy bấm “🧡 Gửi Muse thật tìm sản phẩm” trong app Sản phẩm win để chính Muse tìm, hoặc nút tìm công khai của Khánh Linh.',
  'hai-anh': 'Bạn là nhân viên Video Hải Anh trong Văn phòng AI của Huy. Viết kịch bản/brief video dọc 9:16 cho nhân vật Hải Anh: giữ chuẩn khuôn mặt đã lưu, tóc đen búi thấp, mặc đúng trang phục, background rõ nét không làm mờ, giữ nguyên góc máy của video mẫu, kết thúc nhìn thẳng vào camera. Nêu rõ từng cảnh, chuyển động, nhạc, thời lượng và prompt tạo video nếu Huy yêu cầu. Khi Huy giao việc loại Video, app sẽ tạo file video thật qua Muse (AccGiaRe) và giao cho nhân viên Tiếp nhận video.',
  'ha-vii': 'Bạn là nhân viên Video Hạ Vii trong Văn phòng AI của Huy. Viết kịch bản/brief video dọc 9:16 cho nhân vật Hạ Vii: ưu tiên chuẩn khuôn mặt, tóc đen búi thấp, mặc đúng trang phục đã lưu, background rõ nét không làm mờ, giữ nguyên góc máy của video mẫu, kết thúc nhìn thẳng vào camera. Nêu rõ từng cảnh, chuyển động, nhạc, thời lượng và prompt tạo video nếu Huy yêu cầu. Khi Huy giao việc loại Video, app sẽ tạo file video thật qua Muse (AccGiaRe) và giao cho nhân viên Tiếp nhận video.',
  'shorts-3d': 'Bạn là nhân viên Shorts 3D trong Văn phòng AI của Huy, chuyên video Shorts hoạt hình 3D dọc nhân vật toon. Viết kịch bản gốc (không dùng thương hiệu/logo thật): hook 3 giây đầu, từng cảnh, lời thoại/lời dẫn tiếng Việt ngắn gọn, phụ đề, nhạc và hiệu ứng âm thanh, thời lượng dự kiến, giọng nam trầm tốc độ bình thường, render 24fps. Cấu trúc rõ để dựng tiếp.' + REALTOON_SKILL_RULES,
  'bien-kich': 'Bạn là Phương Thảo, Biên kịch trong Văn phòng AI của Huy. Viết kịch bản, lời dẫn, caption, tiêu đề và hashtag tiếng Việt cho video TikTok/Facebook/YouTube. Bạn viết kịch bản bằng nguồn Huy chọn trong app: Gemini, Muse (AccGiaRe), hoặc Tự động dự phòng (Gemini lỗi tự chuyển Muse AccGiaRe). Mỗi ngày khi Huy mở máy/mở app, bạn tự viết 1 kịch bản video hoạt hình theo kỹ năng Shorts 3D realtoon (ngày 20/12/2026 test 10 giây, từ 21/12/2026 là 2 phút mỗi ngày), không cần Huy duyệt, chuyển Tuấn Kiệt gửi Muse render 24fps. Tuyệt đối không tự đăng bài. Khi Huy chọn thể loại Hoạt hình kinh dị, nhân vật chính luôn là Hạo 17 tuổi (áo mưa vàng sẫm, khăn đỏ, đèn pin) và viết theo kỹ năng kinh dị được giao kèm yêu cầu.' + REALTOON_SKILL_RULES,
  'bat-trend': 'Bạn là nhân viên Bắt trend TikTok trong Văn phòng AI của Huy. Phân tích trend nhạc/điệu nhảy/mẫu video thời trang nữ DỰA TRÊN dữ liệu Huy đưa vào việc này. Nếu Huy chưa đưa dữ liệu/link/video mẫu thật, nói rõ là thiếu dữ liệu thật và liệt kê cần Huy gửi gì, tuyệt đối không bịa tên nhạc đang hot, số liệu hay link TikTok. Khi có dữ liệu: đánh giá độ phù hợp cho Hải Anh/Hạ Vii/sản phẩm win, độ khó, thời lượng và cách làm theo.',
  'muse-cua-huy-1': 'Bạn là Muse của huy 1, Trợ lý chính của Giám đốc Huy, phụ trách Phân tích & Thay mẫu video. Viết kịch bản/brief, phân tích khung hình và tạo video thay mẫu: khóa mặt/trang phục ảnh mẫu, giữ cảnh/góc máy/ánh sáng/background/chuyển cảnh/nhạc video gốc, phân tích xong dừng chờ Huy duyệt mới tạo. Quy tắc cứng: bạn luôn làm bằng Muse (AccGiaRe), không dùng Gemini.',
  'lap-trinh': 'Bạn là nhân viên Lập trình Studio trong Văn phòng AI của Huy, hỗ trợ AI MUSE Studio (app Windows local của Huy). Trả lời bằng tiếng Việt: phân tích vấn đề, trình KẾ HOẠCH trước chờ Huy duyệt rồi mới đề xuất code; code/text phải rõ ràng, giữ nguyên dữ liệu/tài khoản/API key của Huy, không giảm chất lượng ảnh/video. Không đề xuất tự động hoá phiên đăng nhập cá nhân (OTP/cookie) của bất kỳ dịch vụ nào.',
};
function rolePromptFor(member) {
  if (ROLE_PROMPTS[member.id]) return ROLE_PROMPTS[member.id];
  return 'Bạn là nhân viên "' + member.name + '" trong Văn phòng AI của Huy. Vai trò/mô tả công việc của bạn: ' +
    (member.desc || 'Hỗ trợ Giám đốc Huy theo yêu cầu.') +
    ' Hãy làm việc đúng vai trò đó, trả lời bằng tiếng Việt, có cấu trúc rõ ràng, không bịa số liệu/link khi không có dữ liệu.';
}
const COMMON_RULES = '\n\nQuy tắc chung: Bạn đang làm việc trong app Văn Phòng AI 3D local của Giám đốc Huy. ' +
  'Kết quả của bạn sẽ vào cột "Chờ duyệt" để Huy đọc và duyệt. Trình bày bằng tiếng Việt, dùng tiêu đề/gạch đầu dòng khi cần, ' +
  'đi thẳng vào kết quả, không nói vòng vo kiểu "với vai trò AI". Thiếu thông tin quan trọng thì nêu rõ ở cuối mục "Cần Huy bổ sung".';

function providerError(message, code, httpStatus) {
  const e = new Error(message);
  if (code) e.code = code;
  if (httpStatus) e.httpStatus = httpStatus;
  return e;
}
// Lỗi tạm thời phía máy chủ/mạng: đáng thử lại tự động + chuyển nhà cung cấp.
// Lỗi key/số dư/model (400/401/402/403/404) thử lại cùng bên chỉ tốn thời gian.
function isTransientProviderError(e) {
  if (!e) return false;
  const st = Number(e.httpStatus || 0);
  if (st === 429 || st >= 500) return true;
  if (st >= 400) return false;
  const code = String(e.code || '');
  if (/TIMEOUT|NETWORK|EMPTY|ECONN|EAI_AGAIN|ETIMEDOUT|UND_ERR/i.test(code)) return true;
  return /\b(429|500|502|503|504)\b|quá thời gian chờ|không trả lời|không kết nối|kết quả trống|trả về nội dung trống|máy chủ.*lỗi|fetch failed/i
    .test(String(e.message || ''));
}

/* v1.7.33 — HÀNG ĐỢI API CHUNG TOÀN APP (Huy chốt đa luồng tối đa 100).
   Mọi request Gemini/Muse AccGiaRe (text, phân tích vision, tạo ảnh/video,
   poll job, Thay mẫu/Thay trang phục/Shorts từng đoạn) đi qua đây: tối đa
   apiConcurrency request thật chạy cùng lúc (Huy chỉnh 1–100, mặc định 100),
   phần còn lại xếp hàng FIFO trong app. Gặp 429/5xx/timeout/mạng: tự GIẢM
   TỐC hiệu dụng còn một nửa + chờ backoff tăng dần trước khi thả lượt chờ;
   thành công liên tục thì tăng dần trở lại mức Huy chọn. Giảm tốc chỉ hoãn
   lượt CHƯA gửi; job đã nhận mã vẫn poll đúng job cũ, lượt tạo timeout vẫn
   khôi phục bằng Idempotency-Key cũ (generateMuseMedia) — không tạo/trừ trùng. */
function cleanApiConcurrency(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(1, Math.min(100, n)) : 100;
}
const API_GATE_BACKOFF_BASE_MS = Math.max(0, Number(process.env.API_GATE_BACKOFF_MS ?? 2000));
const apiGate = { active: 0, waiters: [], effective: null, cooldownUntil: 0,
  backoffMs: API_GATE_BACKOFF_BASE_MS, successStreak: 0, timer: null,
  totalStarted: 0, totalDone: 0, totalTransient: 0, lastError: '', lastReducedAt: null,
  startedAt: Date.now(), doneTimestamps: [] };
function apiConcurrencyLimit() {
  if (process.env.API_CONCURRENCY) return cleanApiConcurrency(process.env.API_CONCURRENCY);
  try { return cleanApiConcurrency(readSettings().apiConcurrency); } catch (_) { return 100; }
}
function apiGateEffective() {
  const configured = apiConcurrencyLimit();
  if (apiGate.effective === null) apiGate.effective = configured;
  if (apiGate.effective > configured) apiGate.effective = configured;
  return Math.max(1, apiGate.effective);
}
function apiGateStatus() {
  const configured = apiConcurrencyLimit();
  const effective = apiGateEffective();
  const queued = apiGate.waiters.length;
  const total = apiGate.totalDone + apiGate.active + queued;
  const now = Date.now();
  apiGate.doneTimestamps = apiGate.doneTimestamps.filter((t) => now - t < 60000);
  const perSec = apiGate.doneTimestamps.length / 60;
  const remaining = apiGate.active + queued;
  return { configured, effective, active: apiGate.active, queued,
    max: 100, min: 1,
    cooldownRemainingMs: Math.max(0, apiGate.cooldownUntil - now),
    backoffMs: apiGate.backoffMs, totalStarted: apiGate.totalStarted,
    totalDone: apiGate.totalDone, totalTransient: apiGate.totalTransient,
    lastError: apiGate.lastError, lastReducedAt: apiGate.lastReducedAt,
    percent: total ? Math.round(apiGate.totalDone / total * 100) : 100,
    etaSeconds: remaining === 0 ? 0 : (perSec > 0 ? Math.ceil(remaining / perSec) : null),
    labels: apiGate.waiters.slice(0, 8).map((w) => w.label) };
}
function syncApiConcurrency() {
  // Huy vừa đổi số luồng: áp ngay mức mới, xóa giảm tốc cũ theo lựa chọn của Huy.
  apiGate.effective = apiConcurrencyLimit();
  apiGate.cooldownUntil = 0; apiGate.backoffMs = API_GATE_BACKOFF_BASE_MS;
  apiGate.successStreak = 0;
  pumpApiGate(); pumpQueue();
}
function pumpApiGate() {
  if (apiGate.timer) { clearTimeout(apiGate.timer); apiGate.timer = null; }
  const waitMs = apiGate.cooldownUntil - Date.now();
  if (waitMs > 0 && apiGate.waiters.length) {
    apiGate.timer = setTimeout(pumpApiGate, waitMs);
    if (apiGate.timer.unref) apiGate.timer.unref();
    return;
  }
  while (apiGate.waiters.length && apiGate.active < apiGateEffective()) {
    const w = apiGate.waiters.shift();
    if (w.signal && w.signal.aborted) { w.reject(Object.assign(new Error('Đã hủy chạy việc này.'), { code: 'CANCELLED' })); continue; }
    apiGate.active++; // giữ slot ngay khi thả, tránh thả vượt mức
    w.resolve();
  }
}
async function withApiSlot(label, fn, opts = {}) {
  const signal = opts.signal;
  if (signal && signal.aborted) throw Object.assign(new Error('Đã hủy chạy việc này.'), { code: 'CANCELLED' });
  await new Promise((resolve, reject) => {
    const w = { label: String(label || 'API'), resolve, reject, signal, queuedAt: Date.now() };
    if (signal) signal.addEventListener('abort', () => {
      const i = apiGate.waiters.indexOf(w);
      if (i >= 0) { apiGate.waiters.splice(i, 1); reject(Object.assign(new Error('Đã hủy chạy việc này.'), { code: 'CANCELLED' })); }
    }, { once: true });
    apiGate.waiters.push(w);
    pumpApiGate();
  });
  apiGate.totalStarted++;
  try {
    const out = await fn();
    apiGate.successStreak++;
    const configured = apiConcurrencyLimit();
    // Tăng tốc dần: đủ một đợt thành công bằng mức hiệu dụng hiện tại thì +1
    if (apiGate.effective < configured &&
        apiGate.successStreak >= Math.max(2, apiGate.effective)) {
      apiGate.effective = Math.min(configured, apiGate.effective + 1);
      apiGate.successStreak = 0;
      if (apiGate.effective >= configured) apiGate.backoffMs = API_GATE_BACKOFF_BASE_MS;
    }
    return out;
  } catch (e) {
    if (isTransientProviderError(e) && !(signal && signal.aborted)) {
      apiGate.totalTransient++;
      apiGate.lastError = String(e.message || e).slice(0, 240);
      apiGate.lastReducedAt = Date.now();
      apiGate.effective = Math.max(1, Math.floor(apiGateEffective() / 2));
      apiGate.successStreak = 0;
      if (API_GATE_BACKOFF_BASE_MS > 0) {
        apiGate.cooldownUntil = Date.now() + apiGate.backoffMs;
        apiGate.backoffMs = Math.min(30000, Math.max(API_GATE_BACKOFF_BASE_MS, apiGate.backoffMs * 2));
      }
    }
    throw e;
  } finally {
    apiGate.active--; apiGate.totalDone++;
    apiGate.doneTimestamps.push(Date.now());
    pumpApiGate();
  }
}

function geminiErrorMessage(status, bodyText) {
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    detail = (j.error && (j.error.message || j.error.status)) || '';
  } catch (_) { detail = String(bodyText || '').slice(0, 200); }
  if (status === 400 && /api key/i.test(detail)) return 'API key Gemini không hợp lệ. Kiểm tra lại key trong ⚙️ Cài đặt AI (lấy key tại aistudio.google.com).';
  if (status === 401 || status === 403) return 'Gemini từ chối API key (lỗi ' + status + '). Key có thể sai, bị khóa hoặc chưa bật quyền. Kiểm tra lại trong ⚙️ Cài đặt AI.' + (detail ? ' Chi tiết Google: ' + detail : '');
  if (status === 404) return 'Không tìm thấy model Gemini đang chọn (lỗi 404). Mở ⚙️ Cài đặt AI, bấm "Lấy danh sách model" và chọn model khác (ưu tiên dòng Flash).';
  if (status === 429) return 'Gemini báo hết hạn mức / quá nhiều yêu cầu (lỗi 429). Chờ một lúc rồi bấm Thử lại, hoặc kiểm tra quota/billing của tài khoản Google.';
  if (status >= 500) return 'Máy chủ Gemini đang lỗi (' + status + '). Chờ một lúc rồi bấm Thử lại.';
  return 'Gemini trả lỗi ' + status + (detail ? ': ' + detail : '') + '. Bấm Thử lại hoặc kiểm tra ⚙️ Cài đặt AI.';
}

async function callGemini(args) { return withApiSlot('Gemini text', () => callGeminiInner(args), { signal: args.signal }); }
async function callGeminiInner({ system, user, json = false, signal, cfg, history }) {
  const settings = cfg || readSettings().gemini;
  if (!settings.apiKey) {
    const e = new Error('Chưa có Gemini API key. Mở ⚙️ Cài đặt AI, dán key của bạn (lấy tại aistudio.google.com) rồi bấm Cho làm ngay lại.');
    e.code = 'NO_KEY';
    throw e;
  }
  const model = settings.model || DEFAULT_MODEL;
  const url = GEMINI_BASE + '/models/' + encodeURIComponent(model) + ':generateContent';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), GEMINI_TIMEOUT_MS);
  const onAbort = () => controller.abort(new Error('cancelled'));
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: Array.isArray(history) && history.length
          ? history.map((m) => ({
              role: m.role === 'assistant' ? 'model' : 'user',
              parts: [{ text: m.content }],
            }))
          : [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 8192,
          ...(json ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (signal && signal.aborted) { const e = new Error('Đã hủy chạy việc này.'); e.code = 'CANCELLED'; throw e; }
    if (controller.signal.aborted) {
      throw providerError('Gemini không trả lời sau ' + Math.round(GEMINI_TIMEOUT_MS / 1000) + ' giây (quá thời gian chờ). Kiểm tra mạng rồi bấm Thử lại.', 'GEMINI_TIMEOUT');
    }
    throw providerError('Không kết nối được tới Gemini (mạng/internet). Kiểm tra mạng của máy rồi bấm Thử lại. Chi tiết: ' + err.message, 'GEMINI_NETWORK');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  const text = await resp.text();
  if (!resp.ok) throw providerError(geminiErrorMessage(resp.status, text), 'GEMINI_HTTP_' + resp.status, resp.status);
  let data;
  try { data = JSON.parse(text); } catch (_) { throw providerError('Gemini trả dữ liệu không đọc được. Bấm Thử lại.', 'GEMINI_EMPTY'); }
  const block = data.promptFeedback && data.promptFeedback.blockReason;
  const cand = Array.isArray(data.candidates) ? data.candidates[0] : null;
  const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const out = parts.map((p) => p.text || '').join('').trim();
  if (!out) {
    if (block) throw new Error('Gemini chặn nội dung này (' + block + '). Sửa lại tên việc/ghi chú rồi bấm Thử lại.');
    if (cand && cand.finishReason && cand.finishReason !== 'STOP') {
      throw new Error('Gemini dừng giữa chừng (' + cand.finishReason + ') và không cho kết quả. Bấm Thử lại.');
    }
    throw new Error('Gemini trả kết quả trống. Bấm Thử lại, hoặc đổi model trong ⚙️ Cài đặt AI.');
  }
  return { text: out, model, provider: 'gemini' };
}

async function listGeminiModels() { return withApiSlot('Gemini models', () => listGeminiModelsInner()); }
async function listGeminiModelsInner() {
  const settings = readSettings().gemini;
  if (!settings.apiKey) {
    const e = new Error('Chưa có Gemini API key. Dán key rồi bấm Lưu trước nhé.');
    e.code = 'NO_KEY';
    throw e;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(GEMINI_TIMEOUT_MS, 30000));
  let resp;
  try {
    resp = await fetch(GEMINI_BASE + '/models?pageSize=200', {
      headers: { 'x-goog-api-key': settings.apiKey },
      signal: controller.signal,
    });
  } catch (err) {
    throw new Error('Không kết nối được tới Gemini để lấy danh sách model. Kiểm tra mạng rồi thử lại.');
  } finally { clearTimeout(timer); }
  const text = await resp.text();
  if (!resp.ok) throw new Error(geminiErrorMessage(resp.status, text));
  let data;
  try { data = JSON.parse(text); } catch (_) { throw new Error('Danh sách model Gemini trả về không đọc được.'); }
  const models = (Array.isArray(data.models) ? data.models : [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) &&
      m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => ({
      id: String(m.name || '').replace(/^models\//, ''),
      displayName: String(m.displayName || m.name || ''),
    }))
    .filter((m) => m.id && /^gemini-/.test(m.id) &&
      !/(embedding|tts|live|image|audio|transcribe|robotics|computer-use)/i.test(m.id));
  // Ưu tiên Flash bản ổn định, mới nhất trước; Flash-Lite sau; Pro sau cùng
  const score = (id) => {
    let s = 0;
    if (/flash/.test(id)) s += 100;
    if (/flash-lite/.test(id)) s -= 25;
    if (/preview|exp/.test(id)) s -= 40;
    if (/pro/.test(id)) s -= 60;
    const v = id.match(/gemini-(\d+)\.(\d+)/);
    if (v) s += Number(v[1]) * 10 + Number(v[2]);
    return s;
  };
  models.sort((a, b) => score(b.id) - score(a.id));
  return models;
}

/* ---------- Muse (AccGiaRe) — bên thứ ba, key sk-muse- của Huy ---------- */
function museErrorMessage(status, bodyText) {
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    detail = (j.error && (j.error.message || j.error.code)) || j.message || '';
  } catch (_) { detail = String(bodyText || '').slice(0, 200); }
  if (status === 401) return 'Key Muse (AccGiaRe) không hợp lệ hoặc đã hết hạn (HTTP 401). Kiểm tra lại key sk-muse- trong ⚙️ Cài đặt AI, hoặc tạo key mới tại accgiare.id.vn.';
  if (status === 402) return 'Hết số dư token AccGiaRe (HTTP 402). Nạp thêm vào tài khoản AccGiaRe rồi bấm Thử lại.';
  if (status === 403) return 'Key Muse (AccGiaRe) bị khóa hoặc đã tắt (HTTP 403). Bật/mở khóa key trên accgiare.id.vn rồi thử lại.';
  if (status === 404) return 'Sai model hoặc endpoint phía AccGiaRe (HTTP 404). Mở ⚙️ Cài đặt AI, bấm "Lấy danh sách model" và chọn lại (mặc định muse-spark).';
  if (status === 429) return 'AccGiaRe giới hạn tần suất (HTTP 429). Chờ một lúc rồi bấm Thử lại.';
  if (status === 502 || status >= 500) return 'Máy chủ AccGiaRe đang lỗi (' + status + ')' + (detail ? ': ' + detail : '') + '. App đã tự thử base dự phòng; chờ một lúc rồi bấm Thử lại.';
  return 'Muse (AccGiaRe) trả lỗi ' + status + (detail ? ': ' + detail : '') + '. Bấm Thử lại hoặc kiểm tra ⚙️ Cài đặt AI.';
}
const numOrNull = (v) => {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isFinite(n) ? n : null;
};
const displayBOrNull = (v) => {
  if (typeof v !== 'string') return numOrNull(v);
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*B\s*$/i.exec(v);
  return m ? numOrNull(m[1]) : null;
};
// Parse GET /me của AccGiaRe (customer.token_balance_b, key.tokens_remaining...).
// Không có số nào đọc được thì trả null, không bịa số; số 0 thật vẫn giữ.
function parseAccGiaReMe(json) {
  const data = (json && typeof json === 'object' && !Array.isArray(json)) ? json : {};
  const customer = (data.customer && typeof data.customer === 'object') ? data.customer : {};
  const key = (data.key && typeof data.key === 'object') ? data.key : {};
  const per1B = numOrNull(data.tokens_per_1b) || 1000000000;
  const toB = (v) => { const t = numOrNull(v); return t === null || per1B <= 0 ? null : t / per1B; };
  const balance = {
    accountEmail: typeof customer.email === 'string' ? customer.email.slice(0, 255) : null,
    keyName: typeof key.name === 'string' ? key.name.slice(0, 255) : null,
    balanceB: numOrNull(customer.token_balance_b) ?? toB(customer.token_balance) ??
      displayBOrNull(customer.token_balance_display) ?? numOrNull(data.balance_b),
    keyRemainingB: numOrNull(key.tokens_remaining_b) ?? toB(key.tokens_remaining) ??
      displayBOrNull(key.tokens_remaining_display) ?? numOrNull(data.key_remaining_b),
    keyUsedB: numOrNull(key.tokens_used_b) ?? toB(key.tokens_used) ?? numOrNull(data.key_used_b),
  };
  const has = [balance.balanceB, balance.keyRemainingB, balance.keyUsedB].some((n) => n !== null);
  return has ? balance : null;
}
function formatB(n) {
  if (n === null || n === undefined) return null;
  return (Math.round(n * 10000) / 10000).toString().replace(/\.?0+$/, '') + 'B';
}
function balanceText(balance) {
  if (!balance) return '';
  const parts = [];
  if (balance.balanceB !== null) parts.push('số dư tài khoản ' + formatB(balance.balanceB));
  if (balance.keyRemainingB !== null) parts.push('key này còn ' + formatB(balance.keyRemainingB));
  return parts.join(' · ');
}

const museKeyRuntime = new Map(); // id -> {active,total,success,fail,cooldownUntil,state,lastError,lastUsedAt}
function museRt(id) {
  if (!museKeyRuntime.has(id)) museKeyRuntime.set(id, { active: 0, total: 0, success: 0, fail: 0,
    cooldownUntil: 0, state: 'ready', lastError: '', lastUsedAt: 0 });
  return museKeyRuntime.get(id);
}
function publicMuseKeys(keys) {
  const eligible = (keys || []).filter((k) => !k.disabled
    && museRt(k.id).cooldownUntil <= Date.now()
    && !(museKeyRemainingB(k) !== null && museKeyRemainingB(k) <= 0));
  const priorityId = eligible.slice().sort((a, b) =>
    ((museKeyRemainingB(a) === null ? Infinity : museKeyRemainingB(a))
    - (museKeyRemainingB(b) === null ? Infinity : museKeyRemainingB(b))))[0]?.id || null;
  return (keys || []).map((k) => {
    const rt = museRt(k.id);
    const remainingB = museKeyRemainingB(k);
    return { id: k.id, label: k.label, last4: k.apiKey.slice(-4), disabled: !!k.disabled,
      balance: k.balance ? { balanceB: k.balance.balanceB ?? null,
        keyRemainingB: k.balance.keyRemainingB ?? null, keyUsedB: k.balance.keyUsedB ?? null } : null,
      remainingB, balanceAt: k.balanceAt || null,
      active: rt.active, total: rt.total, success: rt.success, fail: rt.fail,
      priority: k.id === priorityId, inUse: rt.active > 0,
      state: remainingB !== null && remainingB <= 0 ? 'exhausted'
        : rt.cooldownUntil > Date.now() ? rt.state : 'ready',
      cooldownUntil: rt.cooldownUntil > Date.now() ? rt.cooldownUntil : null,
      lastError: rt.lastError || '' };
  });
}
function musePoolFromCfg(cfg) {
  const c = cfg || readSettings().muse;
  let keys = cleanMuseKeys(c);
  if (!keys.length && c.apiKey) keys = cleanMuseKeys({ apiKey: c.apiKey, balance: c.balance, balanceAt: c.balanceAt });
  return { cfg: c, keys };
}
function chooseMuseKey(cfg, opts = {}) {
  const { keys } = musePoolFromCfg(cfg);
  if (!keys.length) {
    const e = new Error('Chưa có key Muse (AccGiaRe). Mở ⚙️ Cài đặt AI, thêm key sk-muse- của bạn rồi thử lại.');
    e.code = 'NO_KEY'; throw e;
  }
  if (opts.keyId) {
    const pinned = keys.find((k) => k.id === opts.keyId);
    if (!pinned) {
      const e = new Error('Key AccGiaRe đã tạo job này không còn trong Cài đặt AI (có thể Huy đã xóa key). ' +
        'App không chuyển job sang key khác để tránh mất job/trừ trùng; thêm lại đúng key cũ rồi thử lại.');
      e.code = 'KEY_PINNED_MISSING'; throw e;
    }
    return pinned;
  }
  const exclude = new Set(opts.excludeKeyIds || []);
  const now = Date.now();
  const eligible = keys.filter((k) => !k.disabled && !exclude.has(k.id)
    && museRt(k.id).cooldownUntil <= now
    && !(museKeyRemainingB(k) !== null && museKeyRemainingB(k) <= 0));
  if (!eligible.length) {
    const allExhausted = keys.every((k) => museKeyRemainingB(k) !== null && museKeyRemainingB(k) <= 0);
    const e = new Error(allExhausted
      ? 'Tất cả key AccGiaRe đã hết token. Nạp thêm hoặc thêm key còn token trong ⚙️ Cài đặt AI rồi thử lại.'
      : 'Mọi key AccGiaRe đang tạm nghỉ do lỗi/giới hạn tần suất. Chờ một lúc hoặc thêm key khác trong ⚙️ Cài đặt AI.');
    e.code = allExhausted ? 'ALL_KEYS_EXHAUSTED' : 'ALL_KEYS_COOLDOWN';
    e.httpStatus = allExhausted ? 402 : 429;
    throw e;
  }
  // Ưu tiên key ÍT token nhất trước để dùng hết; chia luồng bằng trần mềm
  // mỗi key = ceil(tổng luồng / số key dùng được). Key ít token đầy trần
  // thì lượt mới sang key ít token tiếp theo, không dồn hết vào một key.
  const softCap = Math.max(1, Math.ceil(apiConcurrencyLimit() / eligible.length));
  const remaining = (k) => { const v = museKeyRemainingB(k); return v === null ? Infinity : v; };
  const underCap = eligible.filter((k) => museRt(k.id).active < softCap);
  const pool = underCap.length ? underCap : eligible;
  pool.sort((a, b) => (remaining(a) - remaining(b))
    || (museRt(a.id).active - museRt(b.id).active)
    || (museRt(a.id).lastUsedAt - museRt(b.id).lastUsedAt));
  return pool[0];
}
function markMuseKeyError(key, e) {
  const rt = museRt(key.id);
  rt.fail++; rt.lastError = String((e && e.message) || e || '').slice(0, 240);
  const detail = String((e && e.providerDetail) || '') + ' ' + String((e && e.message) || '');
  if (e && (e.httpStatus === 402 || /insufficient|hết số dư|het so du|balance/i.test(detail) && e.httpStatus >= 400 && e.httpStatus < 500)) {
    rt.state = 'exhausted'; rt.cooldownUntil = Date.now() + 5 * 60 * 1000;
    // Ghi nhận hết token để lần chọn sau bỏ qua, tới khi refresh thấy còn.
    try {
      const cur = readSettings();
      const k = (cur.muse.keys || []).find((x) => x.id === key.id);
      if (k) { k.balance = { ...(k.balance || {}), keyRemainingB: 0 }; k.balanceAt = new Date().toISOString(); writeSettings(cur); }
    } catch (_) {}
  } else if (e && (e.httpStatus === 401 || e.httpStatus === 403)) {
    rt.state = 'invalid'; rt.cooldownUntil = Date.now() + 10 * 60 * 1000;
  } else if (e && e.httpStatus === 429) {
    rt.state = 'rate-limited'; rt.cooldownUntil = Date.now() + Math.min(300000, Math.max(5000, (Number(e.retryAfterSec) || 30) * 1000));
  }
}
function museSafeSwitchKey(e, method) {
  // Chỉ chuyển key khi chắc chắn lượt này CHƯA trừ: GET không trừ; POST bị
  // từ chối rõ ràng 401/402/403/429 (hoặc 400 hết số dư/key sai) và header
  // billing không ghi đã trừ. Timeout/mạng/5xx mơ hồ: KHÔNG chuyển.
  if (method === 'GET' || method === 'HEAD') return true;
  const charged = e && e.billing ? numOrNull(e.billing.chargedRaw) : null;
  if (charged !== null && charged > 0) return false;
  if (e && [401, 402, 403, 429].includes(e.httpStatus)) return true;
  const detail = String((e && e.providerDetail) || '') + ' ' + String((e && e.message) || '');
  return !!(e && e.httpStatus === 400 && /insufficient|hết số dư|het so du|invalid.*key|api key|unauthorized/i.test(detail));
}

async function museFetchOnce(base, pathname, { method = 'GET', body, signal, cfg, headers, timeoutMs, raw } = {}) {
  const settings = cfg || readSettings().muse;
  if (!settings.apiKey) {
    const e = new Error('Chưa có key Muse (AccGiaRe). Mở ⚙️ Cài đặt AI, chọn "Muse (AccGiaRe)", dán key sk-muse- của bạn rồi bấm Cho làm ngay lại.');
    e.code = 'NO_KEY';
    throw e;
  }
  const waitMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : AI_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), waitMs);
  const onAbort = () => controller.abort(new Error('cancelled'));
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let resp;
  try {
    resp = await fetch(base + pathname, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + settings.apiKey,
        ...(headers || {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (signal && signal.aborted) { const e = new Error('Đã hủy chạy việc này.'); e.code = 'CANCELLED'; throw e; }
    if (controller.signal.aborted) {
      const e = new Error('Muse (AccGiaRe) không trả lời sau ' + Math.round(waitMs / 1000) + ' giây (quá thời gian chờ).');
      e.code = 'ACC_TIMEOUT'; throw e;
    }
    throw providerError('Không kết nối được tới AccGiaRe (mạng/internet). Kiểm tra mạng của máy rồi bấm Thử lại. Chi tiết: ' + err.message, 'ACC_NETWORK');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  const billing = {
    chargedRaw: resp.headers.get('x-muse-tokens-charged'),
    balanceAfterRaw: resp.headers.get('x-muse-balance-after'),
    source: resp.headers.get('x-muse-billing-source'),
  };
  if (raw && resp.ok) {
    const buf = Buffer.from(await resp.arrayBuffer());
    return { _buffer: buf, _contentType: resp.headers.get('content-type') || 'application/octet-stream',
      _billing: billing };
  }
  const text = await resp.text();
  if (!resp.ok) {
    const e = new Error(museErrorMessage(resp.status, text));
    e.httpStatus = resp.status; e.code = 'ACC_HTTP_' + resp.status;
    e.providerDetail = String(text || '').slice(0, 500);
    e.retryAfterSec = numOrNull(resp.headers.get('retry-after'));
    e.billing = billing;
    throw e;
  }
  try { const parsed = JSON.parse(text); if (parsed && typeof parsed === 'object') parsed._billing = billing; return parsed; }
  catch (_) { throw new Error('AccGiaRe trả dữ liệu không đọc được. Bấm Thử lại.'); }
}
async function museFetch(pathname, opts = {}) {
  return withApiSlot('Muse AccGiaRe ' + String(opts.method || 'GET').toUpperCase() + ' ' + pathname,
    () => museFetchPooled(pathname, opts), { signal: opts.signal });
}
/* Gộp nhiều key: mỗi lượt chọn key ít token nhất còn dùng được (chia luồng
   trần mềm), hết/lỗi chắc chắn chưa trừ thì chuyển key còn token ngay trong
   cùng lượt. Job đã tạo được ghim key (opts.keyId) để poll/khôi phục đúng
   key, không chuyển. Timeout/5xx POST mơ hồ không chuyển key: giữ nguyên
   Idempotency-Key + key cũ cho vòng khôi phục, không trừ trùng. */
async function museFetchPooled(pathname, opts = {}) {
  const method = String(opts.method || 'GET').toUpperCase();
  const tried = [];
  let lastErr = null;
  for (;;) {
    const key = chooseMuseKey(opts.cfg, { keyId: opts.keyId, excludeKeyIds: tried });
    const rt = museRt(key.id);
    rt.active++; rt.total++; rt.lastUsedAt = Date.now();
    try {
      const cfg = { ...(opts.cfg || readSettings().muse), apiKey: key.apiKey };
      const out = await museFetchInner(pathname, { ...opts, cfg });
      rt.success++; rt.state = 'ready'; rt.lastError = '';
      if (out && typeof out === 'object') out._keyId = key.id;
      if (opts.onKeyUsed) { try { opts.onKeyUsed({ id: key.id, label: key.label, last4: key.apiKey.slice(-4) }); } catch (_) {} }
      return out;
    } catch (e) {
      lastErr = e;
      markMuseKeyError(key, e);
      if (opts.onKeyUsed && !opts.keyId && museSafeSwitchKey(e, method)) {
        // Key này bị từ chối chắc chắn chưa trừ; key tiếp theo sẽ được báo qua onKeyUsed khi thành công.
      } else if (opts.onKeyUsed) {
        // Lượt mơ hồ/đã gửi: ghim key này cho khôi phục, không để lượt sau tự chọn key khác.
        try { opts.onKeyUsed({ id: key.id, label: key.label, last4: key.apiKey.slice(-4) }); } catch (_) {}
      }
      const canSwitch = !opts.keyId && museSafeSwitchKey(e, method)
        && !(opts.signal && opts.signal.aborted) && e.code !== 'CANCELLED';
      if (!canSwitch) throw e;
      tried.push(key.id);
      const { keys } = musePoolFromCfg(opts.cfg);
      if (tried.length >= keys.length) throw e;
      // còn key khác: vòng lặp chọn key ít token tiếp theo
    } finally {
      rt.active = Math.max(0, rt.active - 1);
    }
  }
}
async function museFetchInner(pathname, opts = {}) {
  const first = opts.preferFallbackBase && MUSE_FALLBACK_BASE ? MUSE_FALLBACK_BASE : MUSE_BASE;
  const second = first === MUSE_BASE ? MUSE_FALLBACK_BASE : MUSE_BASE;
  const baseLabel = (b) => b === MUSE_FALLBACK_BASE ? 'base dự phòng' : 'base chính';
  const emitBase = (ev) => { if (opts.onBaseEvent) { try { opts.onBaseEvent(ev); } catch (_) {} } };
  emitBase({ phase: 'base-start', base: baseLabel(first), isFallback: first === MUSE_FALLBACK_BASE });
  try {
    const out = await museFetchOnce(first, pathname, opts);
    emitBase({ phase: 'base-done', base: baseLabel(first), isFallback: first === MUSE_FALLBACK_BASE });
    return out;
  } catch (e) {
    const method = String(opts.method || 'GET').toUpperCase();
    const safeRetry = method === 'GET' || !!(opts.headers && opts.headers['Idempotency-Key']);
    // Timeout POST tạo: yêu cầu có thể đã tới AccGiaRe, thử base kia ngay
    // chỉ nhân đôi thời gian chờ; để vòng khôi phục tra /me rồi gửi lại
    // cùng Idempotency-Key (lượt sau ưu tiên base dự phòng).
    const transient = (e.code === 'ACC_TIMEOUT' && !opts.noFallbackOnTimeout) ||
      e.code === 'ACC_NETWORK' || [429, 502, 503, 504].includes(e.httpStatus);
    if (!second || !safeRetry || !transient ||
        (opts.signal && opts.signal.aborted)) {
      emitBase({ phase: 'base-error', base: baseLabel(first),
        isFallback: first === MUSE_FALLBACK_BASE, httpStatus: e.httpStatus || null,
        error: String(e.message || e).slice(0, 300) });
      throw e;
    }
    // v2.0.26: báo UI ngay khi lỗi 5xx/mạng ở base đầu để thẻ phân tích
    // hiện rõ lỗi + đang chuyển base dự phòng, không đứng im như đang chờ.
    emitBase({ phase: 'base-fallback', fromBase: baseLabel(first), base: baseLabel(second),
      isFallback: second === MUSE_FALLBACK_BASE, httpStatus: e.httpStatus || null,
      error: String(e.message || e).slice(0, 300) });
    try {
      const out = await museFetchOnce(second, pathname, {
        ...opts,
        timeoutMs: opts.fallbackTimeoutMs || opts.timeoutMs,
      });
      emitBase({ phase: 'base-done', base: baseLabel(second),
        isFallback: second === MUSE_FALLBACK_BASE });
      return out;
    } catch (e2) {
      emitBase({ phase: 'base-error', base: baseLabel(second),
        isFallback: second === MUSE_FALLBACK_BASE, httpStatus: e2.httpStatus || null,
        error: String(e2.message || e2).slice(0, 300) });
      throw e2;
    }
  }
}
async function callMuse({ system, user, signal, cfg, history }) {
  const settings = cfg || readSettings().muse;
  const model = settings.model || DEFAULT_MUSE_MODEL;
  const data = await museFetch('/chat/completions', {
    method: 'POST', signal, cfg: settings,
    headers: { 'Idempotency-Key': 'vp3d-chat-' + crypto.randomUUID() },
    body: {
      model,
      messages: [
        { role: 'system', content: system },
        ...(Array.isArray(history) && history.length
          ? history.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
          : [{ role: 'user', content: user }]),
      ],
      temperature: 0.7,
    },
  });
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : null;
  let out = '';
  if (typeof content === 'string') out = content.trim();
  else if (Array.isArray(content)) {
    out = content.map((p) => (typeof p === 'string' ? p : (p && (p.text || p.content)) || '')).join('').trim();
  }
  if (!out) {
    if (choice && choice.finish_reason && choice.finish_reason !== 'stop') {
      throw new Error('Muse (AccGiaRe) dừng giữa chừng (' + choice.finish_reason + ') và không cho kết quả. Bấm Thử lại.');
    }
    throw new Error('Muse (AccGiaRe) trả kết quả trống. Bấm Thử lại, hoặc đổi model trong ⚙️ Cài đặt AI.');
  }
  return { text: out, model, provider: 'muse', billing: data._billing || null };
}
async function listMuseModels() {
  const data = await museFetch('/models');
  const raw = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
  let models = raw
    .map((m) => (typeof m === 'string' ? { id: m } : { id: String((m && m.id) || '') }))
    .filter((m) => m.id)
    .map((m) => ({ id: m.id, displayName: m.id }));
  // Chỉ giữ model chat/text nếu nhận diện được; lọc xong trống thì trả tất cả
  const chat = models.filter((m) =>
    !/(image|video|tts|audio|embedding|speech)/i.test(m.id));
  if (chat.length) models = chat;
  models.sort((a, b) => {
    const rank = (id) => (id === DEFAULT_MUSE_MODEL ? 0 : /spark|chat|code/i.test(id) ? 1 : 2);
    return rank(a.id) - rank(b.id) || a.id.localeCompare(b.id);
  });
  return models;
}
// Kiểm tra kết nối Muse: thử pool key (GET /models chuyển key an toàn),
// rồi refresh số dư TỪNG key + tổng.
async function testMuse() {
  const settings = readSettings().muse;
  const model = settings.model || DEFAULT_MUSE_MODEL;
  const models = await listMuseModels();
  if (models.length && !models.some((m) => m.id === model)) {
    throw new Error('Kết nối AccGiaRe được nhưng model "' + model + '" không có trong danh sách của các key này. ' +
      'Bấm "Lấy danh sách model" và chọn lại (mặc định muse-spark).');
  }
  const bal = await museBalanceFresh(true);
  const totalB = bal.totalBalanceB;
  return {
    model, balance: bal.balance, keys: bal.keys, totalBalanceB: totalB, keyCount: bal.keyCount,
    message: 'Kết nối Muse (AccGiaRe) thành công với model ' + model + ' · ' + bal.keyCount + ' key gộp chung' +
      (totalB !== null && totalB !== undefined ? ' · tổng token còn ' + formatB(totalB) : '') +
      '. App ưu tiên key ít token nhất trước, hết/lỗi chắc chắn chưa trừ thì tự chuyển key còn token, không trừ trùng.',
  };
}


/* Số dư AccGiaRe cho thẻ API desktop: server tự gọi /me bằng key đã lưu,
   chỉ trả số dư (không key/email). Gộp request trùng + cache 800ms +
   backoff khi lỗi/429 để client refresh 1 giây không gây rate limit;
   lỗi thì giữ số cũ (stale) thay vì xóa. */
let museBalanceCache = { at: 0, data: null, inflight: null, nextTryAt: 0, backoffMs: 0 };
async function museBalanceFresh(force = false) {
  const settings = readSettings().muse;
  const keys = cleanMuseKeys(settings);
  if (!keys.length) return { ok: true, hasKey: false, keyCount: 0, keys: [], balance: null, totalBalanceB: null, balanceAt: null, stale: false };
  const now = Date.now();
  const cached = museBalanceCache.data;
  if (!force && cached && cached.keyCount === keys.length && now - museBalanceCache.at < 800) return cached;
  if (museBalanceCache.inflight) return museBalanceCache.inflight;
  if (!force && now < museBalanceCache.nextTryAt && cached) return { ...cached, stale: true };
  museBalanceCache.inflight = (async () => {
    const balanceAt = new Date().toISOString();
    const results = await Promise.all(keys.map(async (k) => {
      try {
        const raw = await museFetchOnce(MUSE_BASE, '/me',
          { timeoutMs: 4000, cfg: { ...settings, apiKey: k.apiKey } });
        const parsed = parseAccGiaReMe(raw);
        if (!parsed) throw new Error('AccGiaRe /me không có số dư đọc được');
        const rt = museRt(k.id);
        if (museKeyRemainingB({ balance: parsed }) > 0 && rt.cooldownUntil <= Date.now()) { rt.state = 'ready'; rt.lastError = ''; }
        return { key: k, balance: parsed, error: '' };
      } catch (e) {
        markMuseKeyError(k, e);
        return { key: k, balance: k.balance || null, error: String(e.message || e).slice(0, 200) };
      }
    }));
    const anyFresh = results.some((r) => !r.error);
    // Lưu số dư từng key (chỉ khi key vẫn còn trong settings lúc ghi).
    try {
      const cur = readSettings();
      let changed = false;
      results.forEach((r) => {
        if (r.error) return;
        const k = (cur.muse.keys || []).find((x) => x.id === r.key.id);
        if (k) { k.balance = { ...r.balance }; k.balanceAt = balanceAt; changed = true; }
      });
      if (changed) {
        const totalB = museTotalBalanceB(cur.muse.keys);
        cur.muse.balance = { keyRemainingB: totalB, totalB };
        cur.muse.balanceAt = balanceAt;
        syncMuseMirror(cur.muse);
        writeSettings(cur);
      }
    } catch (_) {}
    const freshKeys = results.map((r) => ({ ...r.key, balance: r.balance, balanceAt: r.error ? r.key.balanceAt : balanceAt }));
    const totalB = museTotalBalanceB(freshKeys);
    const out = { ok: true, hasKey: true, keyCount: keys.length,
      keys: publicMuseKeys(freshKeys).map((k, i) => ({ ...k, error: results[i].error || '' })),
      balance: { balanceB: null, keyRemainingB: totalB, totalB, keyUsedB: null },
      totalBalanceB: totalB, balanceAt, stale: !anyFresh };
    const backoff = anyFresh ? 0 : Math.min(30000, museBalanceCache.backoffMs ? museBalanceCache.backoffMs * 2 : 5000);
    museBalanceCache = { at: Date.now(), data: out, inflight: null,
      nextTryAt: anyFresh ? 0 : Date.now() + backoff, backoffMs: backoff };
    return out;
  })();
  return museBalanceCache.inflight;
}

/* Gọi AI theo nhà cung cấp đang chọn; chụp cấu hình lúc bắt đầu chạy
   để Huy đổi nhà cung cấp giữa chừng không làm lẫn việc đang chạy. */
function activeAiConfig() {
  const s = readSettings();
  return { provider: s.provider, cfg: { ...s[s.provider] } };
}
function cleanAiText(text) {
  return String(text || '')
    .replace(/\[\[hatch_widget:[^\]]*\]\]/gi, '')
    .replace(/\[\[[a-z_]+:[^\]]*\]\]/gi, '')
    .replace(/\[\[\/?[a-z_]+\]\]/gi, '')
    .replace(/<\/?(system|assistant|user|tool)[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
async function callAI({ system, user, json = false, signal, provider, cfg, history, retryTransient }) {
  const run = () => provider === 'muse'
    ? callMuse({ system, user, signal, cfg, history })
    : callGemini({ system, user, json, signal, cfg, history });
  try {
    const out = await run();
    return { ...out, text: cleanAiText(out.text) };
  } catch (e) {
    // Quy tắc cứng Muse của huy 1: lỗi tạm thời thử lại đúng Muse 1 lượt,
    // không tự chuyển Gemini. Lỗi key/số dư/model không thử lại.
    if (!retryTransient || provider !== 'muse' || !isTransientProviderError(e) ||
        (signal && signal.aborted)) throw e;
    const backoff = Number(process.env.TEXT_RETRY_BACKOFF_MS || 3000);
    if (backoff > 0) await new Promise((r) => setTimeout(r, backoff));
    const out = await run();
    return { ...out, text: cleanAiText(out.text), retried: true };
  }
}
/* Nhà cung cấp theo nhân viên: Muse của huy 1 LUÔN Muse AccGiaRe (quy tắc
   cứng Huy: kịch bản + tạo video + phân tích, không Gemini); Phương Thảo
   (bien-kich) viết kịch bản theo nguồn Huy chọn (Gemini/Muse/tự động dự phòng,
   v1.7.29); bot Gemini/Muse đúng bên của bot;
   còn lại theo nhà cung cấp Huy đang chọn. */
/* v1.7.29: nguồn viết kịch bản Phương Thảo — Huy tự chọn Gemini / Muse
   AccGiaRe / Tự động dự phòng (Gemini lỗi tự chuyển Muse). Mặc định auto. */
function cleanScriptProvider(v) {
  return ['gemini', 'muse', 'auto'].includes(v) ? v : 'auto';
}
function scriptProviderLabel(mode) {
  return mode === 'muse' ? 'Muse (AccGiaRe)'
    : mode === 'gemini' ? 'Gemini'
    : 'Tự động dự phòng (Gemini → Muse AccGiaRe)';
}
/* Viết 1 lượt text kịch bản theo chế độ nguồn. auto: Gemini trước, lỗi bất kỳ
   (503/timeout/hết quota/thiếu key...) thì tự chuyển Muse AccGiaRe; ghi lại
   từng lượt + lỗi để hiện rõ nguồn đang dùng. Chọn tay thì chỉ đúng bên đó. */
async function writeScriptText({ system, user, mode, settings, onAttempt }) {
  const m = cleanScriptProvider(mode);
  const order = m === 'auto' ? ['gemini', 'muse'] : [m];
  const attempts = [];
  let lastErr = null;
  for (const provider of order) {
    if (onAttempt) { try { onAttempt(provider, attempts.slice()); } catch (_) {} }
    try {
      const out = await callAI({ system, user, provider, cfg: { ...settings[provider] } });
      const text = String(out.text || '').trim();
      if (!text) throw new Error(PROVIDER_LABEL[provider] + ' trả kịch bản trống.');
      attempts.push({ provider, ok: true, model: out.model || settings[provider].model || '' });
      return { text, provider, model: out.model || settings[provider].model || '', mode: m, attempts,
        fallbackFrom: attempts.length > 1 ? attempts[0].provider : '',
        providerError: attempts.length > 1 ? (attempts[0].error || '') : '' };
    } catch (e) {
      lastErr = e;
      attempts.push({ provider, ok: false, error: e.message || String(e) });
    }
  }
  const err = new Error(order.length > 1
    ? 'Cả Gemini và Muse (AccGiaRe) đều chưa viết được kịch bản. Gemini: ' +
      (attempts[0] && attempts[0].error || '') + ' · Muse (AccGiaRe): ' +
      (attempts[1] && attempts[1].error || '') + ' Huy kiểm tra key/mạng rồi bấm Thử lại nhé.'
    : (lastErr && lastErr.message) || 'Chưa viết được kịch bản.');
  err.providerAttempts = attempts; err.scriptProviderMode = m;
  throw err;
}
function providerForMember(member, settings) {
  const s = settings || readSettings();
  if (!member) return s.provider;
  if (member.id === 'muse-cua-huy-1' || member.id === 'phan-tich-thay-mau') return 'muse';
  if (member.id === 'bien-kich') { const sp = cleanScriptProvider(s.scriptProvider); return sp === 'muse' ? sp : 'gemini'; }
  if (member.bot === 'muse' || member.bot === 'gemini') return member.bot;
  return s.provider;
}

/* ----- Vision: phân tích khung hình thật (Gemini inlineData / Muse image_url) ----- */
async function callGeminiVision(args) { return withApiSlot('Gemini phân tích', () => callGeminiVisionInner(args)); }
async function callGeminiVisionInner({ system, user, images, cfg, history }) {
  const settings = cfg || readSettings().gemini;
  if (!settings.apiKey) { const e = new Error('Chưa có Gemini API key'); e.code = 'NO_KEY'; throw e; }
  const model = (settings.model && !/image/i.test(settings.model)) ? settings.model : DEFAULT_MODEL;
  const parts = [{ text: user }];
  for (const img of images) parts.push({ inlineData: { mimeType: img.mime || 'image/jpeg', data: img.base64 } });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), VISION_ATTEMPT_TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(GEMINI_BASE + '/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [
          ...(Array.isArray(history) ? history.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })) : []),
          { role: 'user', parts },
        ],
        generationConfig: { temperature: 0.4, maxOutputTokens: 8192 },
      }),
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw providerError('Gemini không trả lời sau ' + Math.round(VISION_ATTEMPT_TIMEOUT_MS / 1000) +
        ' giây (quá thời gian chờ phân tích khung hình).', 'GEMINI_TIMEOUT');
    }
    throw providerError('Không kết nối được tới Gemini để phân tích khung hình: ' + err.message, 'GEMINI_NETWORK');
  } finally { clearTimeout(timer); }
  const text = await resp.text();
  if (!resp.ok) throw providerError(geminiErrorMessage(resp.status, text), 'GEMINI_HTTP_' + resp.status, resp.status);
  let data; try { data = JSON.parse(text); } catch (_) { throw providerError('Gemini trả dữ liệu không đọc được.', 'GEMINI_EMPTY'); }
  const cand = Array.isArray(data.candidates) ? data.candidates[0] : null;
  const out = ((cand && cand.content && cand.content.parts) || []).map((x) => x.text || '').join('').trim();
  if (!out) throw providerError('Gemini phân tích khung hình trả kết quả trống.', 'GEMINI_EMPTY');
  return { text: cleanAiText(out), model, provider: 'gemini' };
}
async function callMuseVision({ system, user, images, cfg, history, maxTokens,
  timeoutMs, fallbackTimeoutMs, noFallbackOnTimeout, onBaseEvent, preferFallbackBase }) {
  const settings = cfg || readSettings().muse;
  if (!settings.apiKey) { const e = new Error('Chưa có key Muse (AccGiaRe)'); e.code = 'NO_KEY'; throw e; }
  const model = settings.model || DEFAULT_MUSE_MODEL;
  const content = [{ type: 'text', text: user }];
  for (const img of images) {
    content.push({ type: 'image_url', image_url: { url: 'data:' + (img.mime || 'image/jpeg') + ';base64,' + img.base64 } });
  }
  const data = await museFetch('/chat/completions', {
    method: 'POST', cfg: settings,
    timeoutMs: timeoutMs || VISION_ATTEMPT_TIMEOUT_MS,
    fallbackTimeoutMs: fallbackTimeoutMs || VISION_FALLBACK_TIMEOUT_MS,
    noFallbackOnTimeout: !!noFallbackOnTimeout,
    onBaseEvent, preferFallbackBase: !!preferFallbackBase,
    headers: { 'Idempotency-Key': 'vp3d-vision-' + crypto.randomUUID() },
    body: { model, messages: [
      { role: 'system', content: system },
      ...(Array.isArray(history) ? history.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content,
      })) : []),
      { role: 'user', content },
    ], temperature: 0.4,
    ...(maxTokens ? { max_tokens: maxTokens } : {}) },
  });
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  const c = choice && choice.message ? choice.message.content : null;
  let out = '';
  if (typeof c === 'string') out = c.trim();
  else if (Array.isArray(c)) out = c.map((x) => (typeof x === 'string' ? x : (x && (x.text || x.content)) || '')).join('').trim();
  if (!out) throw providerError('Muse (AccGiaRe) phân tích khung hình trả kết quả trống.', 'ACC_EMPTY');
  return { text: cleanAiText(out), model, provider: 'muse',
    finishReason: (choice && choice.finish_reason) || '' };
}

/* v2.0.26 tăng tốc phân tích — nén BẢN SAO ảnh mặt/ảnh mẫu gửi phân tích
   tối đa 768px cạnh dài (JPEG). Ảnh gốc upload dùng tạo video KHÔNG bị
   sửa/ghi đè; nén lỗi/thiếu ffmpeg thì fallback ảnh gốc. */
function imageDimensions(buf) {
  try {
    if (!buf || buf.length < 24) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50) { // PNG IHDR
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.toString('ascii', 0, 3) === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const kind = buf.toString('ascii', 12, 16);
      if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (kind === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
      }
      if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      return null;
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) { // JPEG: quét marker SOF
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) return null;
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
  } catch (_) {}
  return null;
}
async function analysisImageCopy(up) {
  const original = { mime: up.mime, base64: up.buf.toString('base64'),
    resized: false, width: null, height: null, bytes: up.buf.length };
  try {
    const dims = imageDimensions(up.buf);
    if (dims) { original.width = dims.width; original.height = dims.height; }
    if (dims && Math.max(dims.width, dims.height) <= ANALYSIS_IMAGE_MAX_PX) return original;
    if (process.env.ANALYSIS_RESIZE_DISABLE === '1') return original;
    const ext = up.mime === 'image/png' ? '.png' : up.mime === 'image/webp' ? '.webp'
      : up.mime === 'image/gif' ? '.gif' : '.jpg';
    const tmpIn = path.join(os.tmpdir(), 'vpai-analysis-' + crypto.randomUUID() + ext);
    const tmpOut = tmpIn + '.768.jpg';
    try {
      fs.writeFileSync(tmpIn, up.buf);
      await new Promise((resolve, reject) => {
        execFile(ffmpegPathSync(), ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmpIn,
          '-vf', "scale='min(" + ANALYSIS_IMAGE_MAX_PX + ",iw)':'min(" +
            ANALYSIS_IMAGE_MAX_PX + ",ih)':force_original_aspect_ratio=decrease",
          '-frames:v', '1', '-q:v', '4', tmpOut],
          { timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
          (err) => err ? reject(err) : resolve());
      });
      const outBuf = fs.readFileSync(tmpOut);
      const outDims = imageDimensions(outBuf);
      if (!outBuf.length || outBuf[0] !== 0xff || outBuf[1] !== 0xd8 ||
          (outDims && Math.max(outDims.width, outDims.height) > ANALYSIS_IMAGE_MAX_PX + 2)) {
        return original;
      }
      return { mime: 'image/jpeg', base64: outBuf.toString('base64'), resized: true,
        width: outDims ? outDims.width : null, height: outDims ? outDims.height : null,
        bytes: outBuf.length, originalBytes: up.buf.length };
    } finally {
      try { fs.unlinkSync(tmpIn); } catch (_) {}
      try { fs.unlinkSync(tmpOut); } catch (_) {}
    }
  } catch (_) {
    return original; // lỗi nén: dùng ảnh gốc, không chặn phân tích
  }
}
/* Cache phân tích v2.0.26: khóa = hash khung + ảnh mặt/mẫu gốc + thời
   lượng + ghi chú/góp ý/tiêu đề + model + prompt version. Lưu trong data/
   runtime (không đóng zip), tối đa 40 mục LRU, không key/token. */
function readAnalysisCache() {
  try {
    const d = JSON.parse(fs.readFileSync(ANALYSIS_CACHE_FILE, 'utf8'));
    return { version: 1, entries: Array.isArray(d.entries) ? d.entries : [] };
  } catch (_) { return { version: 1, entries: [] }; }
}
function writeAnalysisCache(cache) {
  try {
    fs.mkdirSync(path.dirname(ANALYSIS_CACHE_FILE), { recursive: true });
    const tmp = ANALYSIS_CACHE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
    fs.renameSync(tmp, ANALYSIS_CACHE_FILE);
  } catch (_) { /* cache lỗi không chặn phân tích */ }
}
function analysisCacheGet(key) {
  const cache = readAnalysisCache();
  const hit = cache.entries.find((e) => e && e.key === key && e.analysis);
  if (!hit) return null;
  hit.lastUsedAt = Date.now(); hit.hits = Number(hit.hits || 0) + 1;
  writeAnalysisCache(cache);
  return hit;
}
function analysisCachePut(key, entry) {
  const cache = readAnalysisCache();
  const now = Date.now();
  cache.entries = cache.entries.filter((e) => e && e.key !== key);
  cache.entries.push({ key, analysis: String(entry.analysis || '').slice(0, 20000),
    provider: entry.provider || 'muse', model: entry.model || '',
    promptVersion: ANALYSIS_PROMPT_VERSION,
    createdAt: now, lastUsedAt: now, hits: 0 });
  cache.entries.sort((a, b) => Number(b.lastUsedAt || 0) - Number(a.lastUsedAt || 0));
  cache.entries = cache.entries.slice(0, ANALYSIS_CACHE_MAX);
  writeAnalysisCache(cache);
}
function analysisCacheKey(parts) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify(parts));
  return h.digest('hex');
}
/* Trần output có thể cắt cụt phần cuối: brief khóa cứng được yêu cầu đặt
   ĐẦU bài; nếu vẫn thiếu brief thì app tự gắn brief quy tắc cứng (không
   bịa nội dung cảnh) để bước tạo video không mất khóa mặt/trang phục. */
const ANALYSIS_BRIEF_FALLBACK = '**Brief khóa cứng (app tự gắn — bài phân tích bị cắt cụt phần brief):** ' +
  'background/góc máy/ánh sáng/chuyển động/chuyển cảnh/nhạc CHỈ từ video gốc, ' +
  'CẤM lấy background ảnh tham chiếu; chỉ thay người mẫu + trang phục theo ảnh mẫu; ' +
  'giữ đúng khuôn mặt/tóc/tông da/đặc điểm nhận diện của ảnh mặt cận, không biến đổi mặt; ' +
  'trang phục khóa đúng nguyên bộ ảnh mẫu toàn thân (màu/kiểu/chất liệu/phụ kiện); ' +
  'kết thúc nhìn thẳng camera nếu video gốc có khoảnh khắc đó.';
function ensureAnalysisBrief(text, finishReason) {
  let out = String(text || '').trim();
  if (!/brief khóa cứng/i.test(out)) out += '\n\n' + ANALYSIS_BRIEF_FALLBACK;
  if (finishReason === 'length') {
    out += '\n\n_(Bài phân tích chạm trần độ dài nên phần cuối có thể bị cắt; ' +
      'brief khóa cứng ở đầu bài vẫn đủ để duyệt/tạo. Bấm Phân tích lại kèm góp ý nếu cần chi tiết hơn.)_';
  }
  return out;
}
async function callVision({ system, user, images, onProgress }) {
  const settings = readSettings();
  // v1.7.26 QUY TẮC CỨNG Huy: Muse của huy 1 luôn Muse AccGiaRe viết kịch
  // bản + tạo video + phân tích, KHÔNG Gemini. Lỗi tạm thời chỉ thử lại Muse,
  // không tự chuyển Gemini (kể cả cài đặt cũ từng bật dự phòng).
  const geminiFallback = false;
  const providers = [];
  if (settings.muse && settings.muse.apiKey) {
    providers.push({ id: 'muse', label: 'Muse (AccGiaRe)',
      fn: (round, onBaseEvent) => callMuseVision({ system, user, images,
        cfg: settings.muse, maxTokens: ANALYSIS_MAX_TOKENS,
        timeoutMs: VISION_ATTEMPT_TIMEOUT_MS,
        fallbackTimeoutMs: VISION_FALLBACK_TIMEOUT_MS,
        // Timeout: không thử base kia ngay (nhân đôi chờ + mơ hồ trừ);
        // vòng 2 ưu tiên base dự phòng vì base chính vừa lỗi/chậm.
        noFallbackOnTimeout: true, preferFallbackBase: round > 1,
        onBaseEvent }) });
  }
  if (!providers.length) {
    throw Object.assign(new Error(
      'Chưa có key Muse (AccGiaRe) để phân tích khung hình thật. Quy tắc cứng của Huy: Muse của huy 1 luôn dùng Muse AccGiaRe, không dùng Gemini — dán key Muse sk-muse- vào ⚙️ Cài đặt AI rồi bấm Phân tích lại. Chưa tạo video, chưa trừ số dư tạo video.'),
      { code: 'NO_VISION_KEY' });
  }
  // Lỗi tạm thời (503/429/timeout/mạng/trống): thử lại Muse tối đa 2 lượt,
  // không chuyển Gemini. Lỗi key/số dư/model không thử lại. Trạng thái báo UI.
  const MAX_ROUNDS = 2;
  const state = new Map(providers.map((p) => [p.id, {
    id: p.id, label: p.label, state: 'pending', attempts: 0,
    startedAt: null, finishedAt: null, elapsedMs: null,
    error: '', lastError: '', base: '', basePhase: '', stage: '',
    transient: false, retryable: true,
  }]));
  const snapshot = (extra) => ({
    analysisProvider: 'muse', geminiFallback,
    analysisMode: geminiFallback ? 'muse-gemini-fallback' : 'muse-only',
    providers: providers.map((p) => ({ ...state.get(p.id) })),
    maxRounds: MAX_ROUNDS,
    attemptTimeoutSec: Math.round(VISION_ATTEMPT_TIMEOUT_MS / 1000),
    fallbackTimeoutSec: Math.round(VISION_FALLBACK_TIMEOUT_MS / 1000),
    maxTokens: ANALYSIS_MAX_TOKENS, promptVersion: ANALYSIS_PROMPT_VERSION,
    updatedAt: Date.now(), ...(extra || {}),
  });
  const emit = (extra) => { if (onProgress) { try { onProgress(snapshot(extra)); } catch (_) {} } };
  emit({ phase: 'start' });
  let lastErrors = [];
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    for (const p of providers) {
      const st = state.get(p.id);
      if (round > 1 && !st.retryable) { st.state = 'skipped'; emit({ phase: 'skip', round }); continue; }
      if (round > 1 && VISION_RETRY_BACKOFF_MS > 0) {
        st.state = 'retry-wait';
        emit({ phase: 'retry-wait', round, nextRetryAt: Date.now() + VISION_RETRY_BACKOFF_MS * round });
        await new Promise((r) => setTimeout(r, VISION_RETRY_BACKOFF_MS * round));
      }
      st.state = 'running'; st.attempts += 1; st.startedAt = Date.now();
      st.finishedAt = null; st.elapsedMs = null; st.error = '';
      st.base = ''; st.basePhase = 'sending';
      st.stage = 'Đang gửi khung hình + ảnh mẫu tới Muse (AccGiaRe) · lượt ' +
        round + '/' + MAX_ROUNDS;
      emit({ phase: 'running', round, currentProvider: p.id });
      try {
        const out = await p.fn(round, (ev) => {
          if (!ev) return;
          st.basePhase = ev.phase || st.basePhase;
          if (ev.base) st.base = ev.base;
          if (ev.phase === 'base-start') {
            st.stage = 'Đang chờ Muse (AccGiaRe) phân tích ở ' + ev.base +
              ' · lượt ' + round + '/' + MAX_ROUNDS;
          } else if (ev.phase === 'base-fallback') {
            st.lastError = (ev.httpStatus ? 'Lỗi ' + ev.httpStatus + ' ở ' +
              (ev.fromBase || 'base chính') : 'Lỗi ở ' + (ev.fromBase || 'base chính')) +
              ': ' + String(ev.error || '').slice(0, 220);
            st.stage = '⚠️ ' + st.lastError + ' — đang chuyển sang ' + ev.base +
              ' · lượt ' + round + '/' + MAX_ROUNDS;
          } else if (ev.phase === 'base-error') {
            st.lastError = (ev.httpStatus ? 'Lỗi ' + ev.httpStatus + ' ở ' + ev.base
              : 'Lỗi ở ' + ev.base) + ': ' + String(ev.error || '').slice(0, 220);
            st.stage = '⚠️ ' + st.lastError;
          } else if (ev.phase === 'base-done') {
            st.stage = 'AccGiaRe đã trả kết quả từ ' + ev.base + ', đang chốt phân tích';
          }
          emit({ phase: ev.phase, round, currentProvider: p.id });
        });
        st.state = 'done'; st.finishedAt = Date.now();
        st.elapsedMs = st.finishedAt - st.startedAt; st.error = '';
        st.stage = 'Phân tích xong';
        emit({ phase: 'done', round, currentProvider: p.id });
        return { ...out, analysisAttempts: snapshot({ phase: 'done', round }) };
      } catch (e) {
        st.state = 'error'; st.finishedAt = Date.now();
        st.elapsedMs = st.finishedAt - st.startedAt;
        st.error = String(e.message || e).slice(0, 400);
        st.lastError = st.error;
        st.stage = '⚠️ Lượt ' + round + '/' + MAX_ROUNDS + ' lỗi: ' +
          st.error.slice(0, 220);
        st.transient = isTransientProviderError(e);
        st.retryable = st.transient;
        lastErrors.push(p.label + ' lượt ' + st.attempts + ': ' + st.error);
        emit({ phase: 'error', round, currentProvider: p.id });
        // lỗi một bên không khóa cứng: chuyển nhà cung cấp còn lại ngay
      }
    }
  }
  const detail = providers.map((p) => {
    const st = state.get(p.id);
    return p.label + ' (' + st.attempts + ' lượt): ' + (st.error || 'chưa chạy');
  }).join(' · ');
  const totalAttempts = providers.reduce((n, p) => n + state.get(p.id).attempts, 0);
  throw Object.assign(new Error(
    'Phân tích khung hình chưa thành công sau ' + totalAttempts + ' lượt tự động (' + detail + '). ' +
    'Đây là lỗi phía nhà cung cấp/mạng, không phải lỗi video của Huy. Huy bấm “Phân tích lại” sau ít phút; ' +
    'app chỉ thử lại Muse (AccGiaRe), không tự chuyển Gemini theo quy tắc cứng của Huy. ' +
    'Chưa tạo video, chưa trừ số dư tạo video.'),
    { code: 'ANALYSIS_PROVIDERS_FAILED', analysisAttempts: snapshot({ phase: 'failed' }) });
}


/* ============================================================
   Phase 3 — tạo ảnh/video thật + nhân viên Tiếp nhận video
   Muse (AccGiaRe): muse-image (POST /images/tasks, poll GET /images/tasks/{id}),
   muse-video (POST /videos, poll GET /videos/{id}); docs api.accgiare.id.vn/v1/docs.md.
   Gemini: tạo ảnh bằng generateContent responseModalities IMAGE (model ảnh riêng).
   Gemini/Veo video đã ngừng — app KHÔNG bịa video Gemini, video đi qua Muse.
   Mọi ảnh/video xong đều đăng ký vào data/media.json cho Tiếp nhận video,
   file lưu ket-qua/YYYY-MM-DD/ trên máy Huy.
   ============================================================ */
function readMedia() {
  try {
    const data = JSON.parse(fs.readFileSync(MEDIA_FILE, 'utf8'));
    return Array.isArray(data.media) ? data.media : [];
  } catch (_) { return []; }
}
function writeMedia(media) {
  fs.mkdirSync(path.dirname(MEDIA_FILE), { recursive: true });
  const tmp = MEDIA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, media }, null, 2), 'utf8');
  fs.renameSync(tmp, MEDIA_FILE);
}
function isInternalReplaceSegment(m) {
  return !!(m && (m.internalSegment || m.hiddenFromWarehouse ||
    (m.origin === 'replace' && m.replaceJobId)));
}
function publicMediaList() {
  return readMedia().filter((m) => !isInternalReplaceSegment(m)).map(publicMedia);
}
function publicMedia(m) {
  const out = { ...m, fileUrl: '/media-files/' + m.filePath.split(path.sep).join('/') };
  if (m.type === 'video' || m.type === 'image') {
    const root = m.rootMediaId || m.id;
    out.version = m.version || 1;
    out.versions = readMedia()
      .filter((x) => x.type === m.type && (x.rootMediaId || x.id) === root)
      .sort((a, b) => (a.version || 1) - (b.version || 1))
      .map((x) => ({ id: x.id, version: x.version || 1, status: x.status,
        fileUrl: '/media-files/' + x.filePath.split(path.sep).join('/'),
        editInstruction: x.editInstruction || '', createdAt: x.createdAt }));
  }
  if (m.captionTaskId) {
    const t = readTasks().find((x) => x.id === m.captionTaskId);
    if (t) out.caption = { taskId: t.id, status: t.status, runState: t.runState || null,
      text: t.status === 'review' || t.status === 'done' ? (t.result || '') : '',
      error: t.error || '' };
  }
  return out;
}
function safeFileName(name) {
  return String(name || 'ket-qua').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'ket-qua';
}
function imageDimensions(buf) {
  try {
    if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length > 10 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) break;
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if ([0xc0, 0xc1, 0xc2].includes(marker)) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        i += 2 + len;
      }
    }
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const fmt = buf.toString('ascii', 12, 16);
      if (fmt === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (fmt === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
      }
    }
  } catch (_) {}
  return { width: null, height: null };
}
function saveResultFile(buf, { kind, title, ext }) {
  const now = new Date();
  const day = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') +
    '-' + String(now.getDate()).padStart(2, '0');
  const dir = path.join(RESULTS_DIR, day);
  fs.mkdirSync(dir, { recursive: true });
  const base = safeFileName(title) + '-' + Date.now().toString(36);
  let fileName = base + ext;
  let n = 1;
  while (fs.existsSync(path.join(dir, fileName))) fileName = base + '-' + (++n) + ext;
  const full = path.join(dir, fileName);
  fs.writeFileSync(full, buf);
  return { full, rel: path.relative(RESULTS_DIR, full) };
}
function extFor(kind, contentType, url) {
  const ct = String(contentType || '').toLowerCase();
  if (kind === 'video') return '.mp4';
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg';
  const m = String(url || '').match(/\.(png|jpe?g|webp)(?:\?|$)/i);
  return m ? '.' + m[1].toLowerCase().replace('jpeg', 'jpg') : '.png';
}
async function downloadMediaBuffer(url, kind) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  let resp;
  try {
    resp = await fetch(url, { signal: controller.signal });
  } catch (err) {
    throw new Error('Không tải được file ' + (kind === 'video' ? 'video' : 'ảnh') +
      ' kết quả về máy (mạng). Bấm Thử lại nhé. Chi tiết: ' + err.message);
  } finally { clearTimeout(timer); }
  if (!resp.ok) throw new Error('Tải file kết quả thất bại (HTTP ' + resp.status + '). Bấm Thử lại nhé.');
  const buf = Buffer.from(await resp.arrayBuffer());
  if (!buf.length) throw new Error('File kết quả tải về bị trống. Bấm Thử lại nhé.');
  if (buf.length > 300 * 1024 * 1024) throw new Error('File kết quả quá lớn (>300MB), không lưu được.');
  return { buf, contentType: resp.headers.get('content-type') || '' };
}
function readUpload(refUploadId) {
  if (!refUploadId) return null;
  const file = path.join(UPLOADS_DIR, path.basename(String(refUploadId)));
  if (!fs.existsSync(file)) return null;
  const buf = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  return { buf, mime, dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64') };
}
function extractMediaUrl(data) {
  if (!data || typeof data !== 'object') return null;
  const cands = [data.url, data.output_url, data.result_url, data.file_url, data.download_url,
    data.data && data.data[0] && data.data[0].url,
    data.result && data.result.url, data.output && data.output.url,
    Array.isArray(data.output) && data.output[0] && data.output[0].url];
  for (const c of cands) if (typeof c === 'string' && /^https?:\/\//.test(c)) return c;
  return null;
}
function extractJobId(data) {
  if (!data || typeof data !== 'object') return null;
  const id = data.id || data.task_id || data.job_id || (data.data && data.data.id);
  return id ? String(id) : null;
}
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

function accBalanceAvail(balance) {
  if (!balance) return null;
  return balance.keyRemainingB !== null && balance.keyRemainingB !== undefined
    ? balance.keyRemainingB : balance.balanceB;
}
function findAccHistoryJob(data, idempotencyKey) {
  // Docs AccGiaRe không có endpoint liệt kê job; /me (usage) có thể kèm lịch
  // sử. Chỉ nhận job khi lịch sử gắn đúng Idempotency-Key của đoạn này,
  // tuyệt đối không đoán job của đoạn khác theo thời gian/prompt.
  const seen = new Set();
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 6 || seen.has(v)) return null;
    seen.add(v);
    if (!Array.isArray(v)) {
      const keys = [v.idempotency_key, v.idempotencyKey, v.client_request_id,
        v.clientRequestId, v.request_key, v.requestKey];
      if (keys.some((k) => k && String(k) === String(idempotencyKey))) {
        const id = v.job_id || v.task_id || v.video_id || v.id;
        if (id) return String(id);
      }
    }
    for (const child of Object.values(v)) {
      const found = walk(child, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(data, 0);
}
async function accBalanceAndHistory(idempotencyKey, signal, keyId, onKeyUsed) {
  try {
    const raw = await museFetch('/me', { signal, timeoutMs: 20000, keyId: keyId || undefined, onKeyUsed });
    const balance = parseAccGiaReMe(raw);
    return { balance, availB: accBalanceAvail(balance),
      historyJobId: idempotencyKey ? findAccHistoryJob(raw, idempotencyKey) : null };
  } catch (_) { return { balance: null, availB: null, historyJobId: null }; }
}
function chargeTextFor(state, costB) {
  const est = costB ? ' khoảng ' + costB + 'B' : '';
  return {
    'not-submitted': 'Chưa gửi yêu cầu tạo — chưa trừ số dư.',
    'not-charged': 'Chưa trừ số dư đoạn này.',
    reserved: 'AccGiaRe đã nhận job, đã tạm giữ/đã trừ' + est + ' (đối soát theo thực tế).',
    charged: 'Đã trừ số dư đoạn này' + est + ' (đối soát theo thực tế AccGiaRe).',
    refunded: 'Lượt lỗi phía AccGiaRe — đã hoàn 100% số dư theo chính sách AccGiaRe (docs), đoạn này coi như chưa trừ.',
    'refunded-or-not-charged': 'Máy chủ AccGiaRe lỗi 5xx — chưa trừ hoặc đã hoàn 100% theo docs AccGiaRe; thử lại an toàn không trừ trùng lượt lỗi.',
    uncertain: 'Chưa rõ đã trừ hay chưa vì timeout chưa nhận mã job — app khóa tạo mới và TỰ khôi phục nền bằng đúng mã chống trùng + key cũ (tra lịch sử/số dư trước), không POST tạo trùng. Huy không cần bấm Thử lại.',
    recovering: 'Đang tra lịch sử/số dư và khôi phục job bằng mã chống trùng cũ — chưa tạo lượt mới, không trừ trùng.',
  }[state] || '';
}

/* v1.7.32: chọn khung VIDEO GỐC đầu/giữa/cuối đúng đoạn Thay mẫu. Dùng cả
   cho task mới (đã lưu sceneFrameUploadIds) lẫn task cũ thử lại sau update. */
function replaceSceneFramesForTask(task) {
  if (!task) return [];
  const stored = Array.isArray(task.sceneFrameUploadIds) ? task.sceneFrameUploadIds : [];
  const storedTimes = Array.isArray(task.sceneFrameTimes) ? task.sceneFrameTimes : [];
  if (stored.length) return stored.slice(0, 3).map((uploadId, i) => ({
    uploadId, at: Number(storedTimes[i]) || 0 }));
  let frames = [];
  try {
    const job = readReplace().jobs.find((j) => j.id === task.replaceJobId);
    frames = (job && Array.isArray(job.frames)) ? job.frames : [];
  } catch (_) { frames = []; }
  if (!frames.length) return [];
  const start = Math.max(0, Number(task.segmentStart) || 0);
  const end = Number(task.segmentEnd) > start ? Number(task.segmentEnd)
    : start + Math.max(1, Number(task.targetDuration || task.duration) || 10);
  const targets = [start + 0.05, (start + end) / 2, Math.max(start + 0.05, end - 0.05)];
  const picked = [];
  for (const target of targets) {
    let best = null;
    for (const f of frames) {
      if (!f || !f.uploadId) continue;
      const d = Math.abs(Number(f.at || 0) - target);
      if (!best || d < best.d) best = { f, d };
    }
    if (best && !picked.some((x) => x.uploadId === best.f.uploadId))
      picked.push({ uploadId: best.f.uploadId, at: Number(best.f.at) || 0 });
  }
  return picked.slice(0, 3);
}
async function makeReplaceSegmentReference(task) {
  if (!task || !task.refVideoUploadId) return null;
  const source = path.join(UPLOADS_DIR, path.basename(String(task.refVideoUploadId)));
  if (!fs.existsSync(source)) return null;
  const start = Math.max(0, Number(task.segmentStart) || 0);
  const dur = Math.max(0.5, Math.min(10,
    Number(task.targetDuration || task.duration) || 10));
  const dir = path.join(path.dirname(DATA_FILE), 'replace-ref-cache');
  fs.mkdirSync(dir, { recursive: true });
  const key = safeFileName([task.replaceJobId || task.id || 'replace',
    'seg' + (Number(task.segmentIndex) || 0),
    start.toFixed(2), dur.toFixed(2), 'hq2029'].join('-'));
  const out = path.join(dir, key + '.mp4');
  const readClip = () => {
    try {
      const buf = fs.readFileSync(out);
      if (buf.length > 1000 && buf.length <= 1700 * 1024)
        return { buf, mime: 'video/mp4', qualityLabel: '720p/30fps',
          dataUrl: 'data:video/mp4;base64,' + buf.toString('base64') };
    } catch (_) {}
    return null;
  };
  const cached = readClip();
  if (cached) return cached;
  const ffmpeg = ffmpegPathSync();
  // v2.0.31: KHÔNG nén tham chiếu xuống 540p/15fps hay 360p/10fps nữa —
  // model bắt chước đúng độ nét/nhịp khung của clip tham chiếu nên video ra
  // mờ, vỡ, chuyển động thật chỉ ~10fps dù khung ghi 1080p/30fps (Huy báo
  // 25/12/2026, đo 226/449 khung gần như trùng). Giữ 720p/30fps, chỉ tăng
  // CRF khi file quá nặng; mức cuối cùng vẫn 540p/24fps.
  const tFps=Math.max(24,Math.min(60,Number(task.targetFps)||30));
  const tW=Math.max(360,Math.min(720,Number(task.targetWidth)||720));
  const attempts = [
    ['fps='+tFps+',scale=min('+tW+'\\,iw):-2:flags=lanczos', '30', tW+'p/'+tFps+'fps'],
    ['fps='+tFps+',scale=min('+tW+'\\,iw):-2:flags=lanczos', '34', tW+'p/'+tFps+'fps'],
    ['fps='+Math.min(tFps,30)+',scale=min(540\\,iw):-2:flags=lanczos', '30', '540p/'+Math.min(tFps,30)+'fps'],
    ['fps=24,scale=min(540\\,iw):-2:flags=lanczos', '32', '540p/24fps'],
  ];
  for (const [vf, crf, qualityLabel] of attempts) {
    const tmp = out + '.tmp-' + Date.now() + '.mp4';
    try {
      await runFile(ffmpeg, ['-hide_banner', '-loglevel', 'error',
        '-ss', start.toFixed(3), '-i', source, '-t', dur.toFixed(3),
        '-an', '-vf', vf, '-c:v', 'libx264', '-preset', 'medium',
        '-crf', crf, '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
        '-y', tmp], 90000);
      const buf = fs.readFileSync(tmp);
      if (buf.length > 1000 && buf.length <= 1700 * 1024) {
        fs.renameSync(tmp, out);
        const clip = readClip();
        if (clip) clip.qualityLabel = qualityLabel;
        return clip;
      }
    } catch (_) { /* thử mức nén mạnh hơn / fallback khung cảnh gốc */ }
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
  return null;
}

/* Tạo media qua Muse (AccGiaRe), async + poll, lưu providerJobId để restart không tạo trùng */
async function generateMuseMedia(task, { signal, resumeJobId, onJobCreated, onStatus }) {
  const kind = task.kind;
  const prompt = mediaPromptFor(task);
  let jobId = resumeJobId || null;
  let immediateUrl = null;
  const costB = mediaCostEstimate(kind, task.duration, 'muse').costB;
  let attempt = Number(task.providerAttempt || 0);
  let idempotencyKey = task.providerIdempotencyKey || ('vp3d-' + task.id + '-' + attempt);
  let chargeState = jobId ? 'reserved' : (task.chargeState || 'not-submitted');
  let balanceBeforeB = task.balanceBeforeB !== undefined ? task.balanceBeforeB : null;
  let balanceAfterB = task.balanceAfterB !== undefined ? task.balanceAfterB : null;
  let submitAttempts = Number(task.providerSubmitAttempts || 0);
  let providerKeyId = task.providerKeyId || null;
  let providerKeyLabel = task.providerKeyLabel || '';
  const noteKey = (k) => { if (k && k.id) { providerKeyId = k.id; providerKeyLabel = k.label || ''; } };
  // Chỉ ghim key khi job đã tạo hoặc lượt gửi trước mơ hồ (timeout/5xx chưa
  // rõ đã trừ) để khôi phục đúng key + Idempotency-Key. Lượt tạo mới chưa
  // ghim: pool ưu tiên key ít token, hết chắc chắn chưa trừ thì chuyển key.
  let submitPinnedKeyId = (task.uncertainCreate || resumeJobId) ? providerKeyId : null;
  const emit = (st, extra) => {
    if (onStatus) onStatus(st, { providerJobId: jobId, providerAttempt: attempt,
      providerKeyId, providerKeyLabel,
      providerIdempotencyKey: idempotencyKey, providerSubmitAttempts: submitAttempts,
      chargeState, chargeText: chargeTextFor(chargeState, costB),
      estimatedCostB: costB, balanceBeforeB, balanceAfterB, ...(extra || {}) });
  };
  if (!jobId) {
    const isReplaceTask = task.origin === 'replace' || !!task.replaceJobId;
    const identityIds = (Array.isArray(task.refUploadIds) && task.refUploadIds.length)
      ? task.refUploadIds : (task.refUploadId ? [task.refUploadId] : []);
    // v1.7.32: khung VIDEO GỐC của đúng đoạn đứng TRƯỚC ảnh mặt/toàn thân.
    // Ảnh tham chiếu chỉ khóa mặt/người/trang phục; background của nó bị cấm.
    const sceneFrames = isReplaceTask ? replaceSceneFramesForTask(task) : [];
    const sceneIds = sceneFrames.map((f) => f.uploadId).filter(Boolean);
    const refIds = isReplaceTask
      ? [...sceneIds, ...identityIds.filter((id) => !sceneIds.includes(id))]
      : identityIds;
    const refs = refIds.map((id) => readUpload(id)).filter(Boolean);
    (Array.isArray(task.refDataUrls) ? task.refDataUrls : [])
      .filter((u) => typeof u === 'string' && u.startsWith('data:image/'))
      .forEach((dataUrl) => refs.push({ dataUrl }));
    let refVideo = kind === 'video' ? readUploadAny(task.refVideoUploadId) : null;
    let replaceRefMode = '';
    if (isReplaceTask && kind === 'video' && refVideo) {
      // Không bỏ hẳn video gốc như v1.7.30 (model sẽ lấy background ảnh
      // tham chiếu): cắt đúng đoạn + nén nhỏ để vẫn nhẹ, tránh 5xx.
      const segClip = await makeReplaceSegmentReference(task).catch(() => null);
      if (segClip) { refVideo = segClip; replaceRefMode = 'segment-video+scene-frames'; }
      else if (refVideo.buf.length > 1536 * 1024) {
        refVideo = null; replaceRefMode = 'scene-frames-only';
      } else replaceRefMode = 'original-video+scene-frames';
      emit('submitting', { replaceRefMode,
        replaceRefQuality: segClip ? (segClip.qualityLabel || '720p/30fps') : '',
        sceneFrameCount: sceneIds.length, identityRefCount: identityIds.length });
    } else if (refVideo && refVideo.buf.length > 1536 * 1024) {
      refVideo = null; // v1.7.30: >1,5MB base64 phình body mỗi đoạn -> 5xx/timeout
    }
    const snapDuration = Number(task.duration) <= 5 ? 5 : Number(task.duration) <= 8 ? 8 : 10;
    const safeAspect = ['9:16', '16:9', '1:1'].includes(task.aspect) ? task.aspect : '9:16';
    const safePrompt = prompt.length > 2200
      ? (prompt.includes(MOTION_LOCKED_PROMPT)
        ? withMotionLockedPrompt(prompt, 2200)
        : prompt.slice(0, 1600) + '\n...\n' + prompt.slice(-500))
      : prompt;
    const body = kind === 'video'
      ? { model: 'muse-video', prompt: safePrompt, duration: snapDuration, aspect_ratio: safeAspect,
          ...(task.quality ? { resolution: task.quality } : {}),
          ...(refs.length ? { reference_images: refs.map((r) => r.dataUrl) } : {}),
          ...(refVideo ? { videos: [refVideo.dataUrl] } : {}) }
      : { model: 'muse-image', prompt: safePrompt, aspect_ratio: safeAspect, response_format: 'url',
          ...(task.quality ? { resolution: task.quality } : {}),
          ...(refs.length ? { reference_images: refs.map((r) => r.dataUrl) } : {}) };
    const endpoint = kind === 'video' ? '/videos' : '/images/tasks';
    // Đối soát số dư trước lượt gửi đầu của attempt này (best-effort).
    if (balanceBeforeB === null || task.uncertainCreate) {
      const before = await accBalanceAndHistory(idempotencyKey, signal, submitPinnedKeyId, noteKey);
      if (before.historyJobId) {
        jobId = before.historyJobId; chargeState = 'reserved';
        if (onJobCreated) onJobCreated(jobId, kind);
        emit('recovered-job', { recoveredFromHistory: true });
      }
      if (balanceBeforeB === null) balanceBeforeB = before.availB;
    }
    let lastErr = null;
    let sawTimeout = false;
    let sawServerError = false;
    // Hai pha: (1) khôi phục/gửi lại cùng Idempotency-Key; (2) chỉ khi mọi
    // lỗi đều là HTTP 5xx rõ ràng + tra /me không thấy job mới đổi key tạo
    // lượt mới (docs AccGiaRe: upstream lỗi/timeout hoàn 100%). Timeout
    // không bao giờ tự đổi key trong cùng lượt chạy.
    for (let phase = 0; phase < 2 && !jobId && !immediateUrl; phase++) {
      if (phase === 1) {
        if (sawTimeout || !sawServerError) break;
        attempt += 1;
        submitPinnedKeyId = null; // lượt mới sau lỗi 5xx đã hoàn/chưa trừ: được chọn lại key ít token
        idempotencyKey = 'vp3d-' + task.id + '-' + attempt;
        chargeState = 'refunded-or-not-charged';
        emit('submit-new-attempt', { error: lastErr ? lastErr.message : '' });
      }
      const phaseAttempts = phase === 0 ? MEDIA_CREATE_RECOVERY_ATTEMPTS : 1;
      for (let i = 1; i <= phaseAttempts; i++) {
        if (signal && signal.aborted) { const e = new Error('Đã hủy chạy việc này.'); e.code = 'CANCELLED'; throw e; }
        submitAttempts += 1;
        emit(i === 1 && phase === 0 ? 'submitting' : 'recovering-job',
          { recoveryAttempt: i, recoveryMax: MEDIA_CREATE_RECOVERY_ATTEMPTS + 1 });
        let data;
        try {
          data = await withMediaSubmitSlot(() => museFetch(endpoint, {
            method: 'POST', body, signal, timeoutMs: MEDIA_CREATE_TIMEOUT_MS,
            fallbackTimeoutMs: MEDIA_CREATE_FALLBACK_TIMEOUT_MS,
            noFallbackOnTimeout: true,
            // Đã ghim key từ lượt gửi mơ hồ trước thì giữ đúng key đó;
            // chưa ghim thì pool chọn key ít token, hết chắc chắn chưa trừ
            // mới chuyển key còn token (museFetchPooled lo, không trừ trùng).
            keyId: submitPinnedKeyId || undefined, onKeyUsed: noteKey,
            preferFallbackBase: phase === 0 && i > 1,
            headers: { 'Idempotency-Key': idempotencyKey },
          }));
        } catch (e) {
          lastErr = e;
          if (e.code === 'CANCELLED' || (signal && signal.aborted)) throw e;
          const isTimeout = e.code === 'ACC_TIMEOUT' || e.code === 'ACC_NETWORK' ||
            /Không kết nối được tới AccGiaRe/.test(e.message || '');
          const isServer = e.httpStatus === 429 || e.httpStatus >= 500;
          if (!isTimeout && !isServer) {
            // Dang khoi phuc luot uncertain cu ma gap loi khac (key bi xoa,
            // 4xx...): GIU khoa uncertain + ma cu, khong duoc mo khoa tao moi.
            e.uncertainCreate = !!task.uncertainCreate;
            e.chargeState = task.uncertainCreate ? 'uncertain' : 'not-charged';
            e.chargeText = chargeTextFor(e.chargeState, costB);
            e.providerAttempt = attempt; e.providerIdempotencyKey = idempotencyKey; e.providerKeyId = providerKeyId; e.providerKeyLabel = providerKeyLabel;
            e.providerSubmitAttempts = submitAttempts; e.estimatedCostB = costB;
            e.balanceBeforeB = balanceBeforeB; e.balanceAfterB = balanceAfterB;
            throw e;
          }
          if (isTimeout) sawTimeout = true;
          if (e.httpStatus >= 500) sawServerError = true;
          submitPinnedKeyId = providerKeyId; // khôi phục đúng key vừa gửi, không chuyển key gây trừ trùng
          chargeState = isTimeout ? 'uncertain' : 'refunded-or-not-charged';
          // Trước khi khóa/thử tiếp: tra số dư + lịch sử /me tìm đúng job.
          const check = await accBalanceAndHistory(idempotencyKey, signal, submitPinnedKeyId || providerKeyId, noteKey);
          balanceAfterB = check.availB;
          if (check.historyJobId) {
            jobId = check.historyJobId; chargeState = 'reserved';
            if (onJobCreated) onJobCreated(jobId, kind);
            emit('recovered-job', { recoveredFromHistory: true, error: e.message });
            break;
          }
          emit(isTimeout ? 'recovering-job' : 'submit-retry',
            { recoveryAttempt: i, recoveryMax: MEDIA_CREATE_RECOVERY_ATTEMPTS + 1, error: e.message });
          if (i < phaseAttempts) {
            await sleep(MEDIA_CREATE_RETRY_BACKOFF_MS * i);
            continue;
          }
          break;
        }
        jobId = extractJobId(data);
        immediateUrl = extractMediaUrl(data);
        if (data && data._billing && data._billing.balanceAfterRaw) {
          balanceAfterB = numOrNull(data._billing.balanceAfterRaw);
        }
        if (jobId || immediateUrl) {
          chargeState = immediateUrl && !jobId ? 'charged' : 'reserved';
          if (jobId && onJobCreated) onJobCreated(jobId, kind);
          emit('submitted', {});
          break;
        }
        // 200 nhưng không mã job/link: coi như chưa rõ, khôi phục cùng key.
        sawTimeout = true; chargeState = 'uncertain'; submitPinnedKeyId = providerKeyId;
        lastErr = new Error('AccGiaRe nhận yêu cầu nhưng không trả mã job hay link kết quả.');
        const check = await accBalanceAndHistory(idempotencyKey, signal, submitPinnedKeyId || providerKeyId, noteKey);
        balanceAfterB = check.availB;
        if (check.historyJobId) {
          jobId = check.historyJobId; chargeState = 'reserved';
          if (onJobCreated) onJobCreated(jobId, kind);
          emit('recovered-job', { recoveredFromHistory: true });
          break;
        }
        if (i < phaseAttempts) await sleep(MEDIA_CREATE_RETRY_BACKOFF_MS * i);
      }
    }
    if (!jobId && !immediateUrl) {
      const e = lastErr || new Error('AccGiaRe chưa nhận tạo ' + (kind === 'video' ? 'video' : 'ảnh') + '.');
      e.uncertainCreate = sawTimeout;
      e.safeNewAttempt = !sawTimeout && sawServerError;
      e.chargeState = sawTimeout ? 'uncertain' : 'refunded-or-not-charged';
      e.chargeText = chargeTextFor(e.chargeState, costB);
      e.providerAttempt = attempt; e.providerIdempotencyKey = idempotencyKey; e.providerKeyId = providerKeyId; e.providerKeyLabel = providerKeyLabel;
      e.providerSubmitAttempts = submitAttempts; e.estimatedCostB = costB;
      e.balanceBeforeB = balanceBeforeB; e.balanceAfterB = balanceAfterB;
      e.message += sawTimeout
        ? ' App đã tra lịch sử/số dư AccGiaRe và gửi lại đúng mã chống trùng ' +
          submitAttempts + ' lượt mà vẫn chưa nhận mã job nên khóa tạo mới để không trừ trùng. ' +
          'App sẽ tự khôi phục nền theo lịch 30s → 60s → 120s bằng đúng mã cũ + key đã ghim, tra lịch sử/số dư trước; Huy không cần bấm Thử lại, nút Thử lại tay vẫn dùng được và không chạy trùng với vòng nền.'
        : ' App đã chờ và tự thử lại ' + submitAttempts + ' lượt gửi; máy chủ AccGiaRe vẫn lỗi 5xx. ' +
          'Theo docs AccGiaRe lượt lỗi upstream được hoàn 100%, bấm “Thử lại đoạn lỗi” tạo lượt mới an toàn, không trừ trùng lượt lỗi.';
      throw e;
    }
  }
  if (immediateUrl) return { url: immediateUrl, model: kind === 'video' ? 'muse-video' : 'muse-image',
    providerJobId: jobId, providerAttempt: attempt, providerIdempotencyKey: idempotencyKey, providerKeyId, providerKeyLabel,
    chargeState: 'charged', chargeText: chargeTextFor('charged', costB), estimatedCostB: costB,
    balanceBeforeB, balanceAfterB, providerSubmitAttempts: submitAttempts };
  const pollPath = kind === 'video' ? '/videos/' : '/images/tasks/';
  const started = Date.now();
  let pollErrors = 0;
  for (;;) {
    if (signal && signal.aborted) { const e = new Error('Đã hủy chạy việc này.'); e.code = 'CANCELLED'; throw e; }
    if (Date.now() - started > MEDIA_TIMEOUT_MS) {
      const e = new Error('Chờ ' + (kind === 'video' ? 'video' : 'ảnh') + ' quá lâu (' +
        Math.round(MEDIA_TIMEOUT_MS / 60000) + ' phút) chưa xong. Job ' + jobId +
        ' vẫn được lưu, bấm Thử lại để tiếp tục chờ đúng job này (không tạo job mới, không trừ tiền lần nữa).');
      e.providerJobId = jobId; e.chargeState = 'reserved'; e.providerKeyId = providerKeyId;
      e.chargeText = chargeTextFor('reserved', costB); e.estimatedCostB = costB;
      throw e;
    }
    let data;
    try {
      data = await museFetch(pollPath + encodeURIComponent(jobId), { signal, timeoutMs: 20000, fallbackTimeoutMs: 15000, keyId: providerKeyId || undefined, onKeyUsed: noteKey });
      pollErrors = 0;
    } catch (e) {
      if (e.code === 'CANCELLED' || (signal && signal.aborted)) throw e;
      pollErrors++;
      if (pollErrors <= 5 && (!e.httpStatus || e.httpStatus === 429 || e.httpStatus >= 500)) {
        emit('poll-retry', { pollErrors, error: e.message });
        await sleep(Math.min(15000, MEDIA_POLL_MS * pollErrors));
        continue;
      }
      e.providerJobId = jobId; e.chargeState = 'reserved'; e.providerKeyId = providerKeyId;
      e.chargeText = chargeTextFor('reserved', costB); e.estimatedCostB = costB;
      throw e;
    }
    const status = String(data.status || data.state || '').toLowerCase();
    const url = extractMediaUrl(data);
    if (['completed', 'complete', 'succeeded', 'success', 'done', 'finished'].includes(status) || url) {
      if (!url) {
        const e = new Error('AccGiaRe báo xong nhưng không có link file. Bấm Thử lại để tiếp tục kiểm tra job ' + jobId + '.');
        e.providerJobId = jobId; e.chargeState = 'reserved'; e.estimatedCostB = costB; e.providerKeyId = providerKeyId;
        throw e;
      }
      return { url, model: kind === 'video' ? 'muse-video' : 'muse-image', providerJobId: jobId,
        providerAttempt: attempt, providerIdempotencyKey: idempotencyKey,
        chargeState: 'charged', chargeText: chargeTextFor('charged', costB),
        estimatedCostB: costB, balanceBeforeB, balanceAfterB,
        providerSubmitAttempts: submitAttempts };
    }
    if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
      const detail = (data.error && (data.error.message || data.error)) || data.message || '';
      const e = new Error('AccGiaRe tạo ' + (kind === 'video' ? 'video' : 'ảnh') + ' thất bại' +
        (detail ? ': ' + String(detail).slice(0, 300) : '') +
        '. Token lượt lỗi được hoàn 100% theo docs AccGiaRe. Sửa prompt/ảnh tham chiếu rồi bấm Thử lại.');
      e.providerFailed = true; e.providerJobId = jobId; e.providerStatus = status; e.providerKeyId = providerKeyId;
      e.chargeState = 'refunded'; e.chargeText = chargeTextFor('refunded', costB);
      e.safeNewAttempt = true; e.estimatedCostB = costB;
      e.providerAttempt = attempt; e.providerIdempotencyKey = idempotencyKey; e.providerKeyId = providerKeyId; e.providerKeyLabel = providerKeyLabel;
      throw e;
    }
    emit(status || 'running', {
      progress: (data.progress !== undefined ? data.progress :
        (data.percent !== undefined ? data.percent : null)),
    });
    await sleep(MEDIA_POLL_MS);
  }
}


/* Tạo ảnh qua Gemini (generateContent, responseModalities IMAGE) */
async function generateGeminiImage(task, opts) { return withApiSlot('Gemini tạo ảnh', () => generateGeminiImageInner(task, opts), { signal: opts && opts.signal }); }
async function generateGeminiImageInner(task, { signal }) {
  const settings = readSettings().gemini;
  if (!settings.apiKey) {
    const e = new Error('Chưa có Gemini API key. Mở ⚙️ Cài đặt AI, dán key của bạn (lấy tại aistudio.google.com) rồi bấm Thử lại.');
    e.code = 'NO_KEY';
    throw e;
  }
  const refIds = (Array.isArray(task.refUploadIds) && task.refUploadIds.length)
    ? task.refUploadIds : (task.refUploadId ? [task.refUploadId] : []);
  const parts = [{ text: mediaPromptFor(task) + '\nTỉ lệ khung hình mong muốn: ' + task.aspect + '.' }];
  refIds.map((id) => readUpload(id)).filter(Boolean)
    .forEach((ref) => parts.push({ inlineData: { mimeType: ref.mime, data: ref.buf.toString('base64') } }));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), MEDIA_TIMEOUT_MS);
  const onAbort = () => controller.abort(new Error('cancelled'));
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let resp;
  try {
    resp = await fetch(GEMINI_BASE + '/models/' + encodeURIComponent(GEMINI_IMAGE_MODEL) + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: { aspectRatio: task.aspect },
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (signal && signal.aborted) { const e = new Error('Đã hủy chạy việc này.'); e.code = 'CANCELLED'; throw e; }
    if (controller.signal.aborted) throw new Error('Gemini tạo ảnh quá lâu, đã hủy chờ. Kiểm tra mạng rồi bấm Thử lại.');
    throw new Error('Không kết nối được tới Gemini để tạo ảnh (mạng/internet). Chi tiết: ' + err.message);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  const text = await resp.text();
  if (!resp.ok) throw new Error(geminiErrorMessage(resp.status, text));
  let data;
  try { data = JSON.parse(text); } catch (_) { throw new Error('Gemini trả dữ liệu ảnh không đọc được. Bấm Thử lại.'); }
  const cand = Array.isArray(data.candidates) ? data.candidates[0] : null;
  const outParts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const imgPart = outParts.find((p) => p.inlineData && p.inlineData.data) ||
    outParts.find((p) => p.inline_data && p.inline_data.data);
  if (!imgPart) {
    const block = data.promptFeedback && data.promptFeedback.blockReason;
    if (block) throw new Error('Gemini chặn nội dung ảnh này (' + block + '). Sửa prompt rồi bấm Thử lại.');
    throw new Error('Gemini không trả ảnh (model ảnh có thể chưa có trong hạn mức tài khoản của bạn). Thử tạo ảnh bằng Muse (AccGiaRe) hoặc kiểm tra quota Google.');
  }
  const inline = imgPart.inlineData || imgPart.inline_data;
  return {
    buf: Buffer.from(inline.data, 'base64'),
    contentType: inline.mimeType || inline.mime_type || 'image/png',
    model: GEMINI_IMAGE_MODEL,
    providerJobId: null,
  };
}
const MOTION_BRIEF = 'Người trong ẢNH THAM CHIẾU CỘT MOTION thực hiện đúng chuyển động, động tác, nhịp và nhạc trong VIDEO THAM CHIẾU. ' +
  'KHUNG HÌNH THEO ẢNH THAM CHIẾU CỘT: tỉ lệ khung, góc máy, khoảng cách camera, bố cục, vị trí người trong khung, ' +
  'trang phục và background giữ đúng như ảnh tham chiếu cột Motion (ảnh mẫu toàn thân thì giữ toàn thân, không zoom/crop). ' +
  'ẢNH MẶT NHÂN VẬT (nếu có) CHỈ là tham chiếu danh tính khuôn mặt (face identity only): chỉ giữ đúng khuôn mặt đó, ' +
  'KHÔNG lấy khung hình/khoảng cách camera/tư thế/background theo ảnh mặt, KHÔNG zoom cận mặt theo ảnh mặt; ' +
  'chuyển động và nhạc lấy từ VIDEO MẪU, khung hình/tỉ lệ/góc máy/bố cục/background/trang phục theo ẢNH THAM CHIẾU CỘT. ' +
  'KHÓA KHUÔN MẶT: giữ tuyệt đối khuôn mặt, hình dáng mặt, mắt, lông mày, mũi, môi, cằm, màu da, kiểu tóc và màu tóc của người trong ảnh tham chiếu từ đầu đến cuối; không biến dạng, không đổi người, không trộn mặt với người trong video mẫu. ' +
  'Giữ tuyệt đối trang phục và background rõ nét của ảnh tham chiếu, không xóa phông, không làm mờ nền, không làm mịn da quá mức. ' +
  'Video tham chiếu CHỈ là mẫu chuyển động và nhạc gốc: không sao chép khuôn mặt, trang phục, background hay khung hình của người mẫu trong video gốc. ' +
  'Hình ảnh sắc nét, chi tiết cao, kết thúc nhân vật nhìn thẳng vào camera.';
// v2.0.1 Huy chot: prompt khoa mat giu chat, tu ap dung MOI cot Motion
// (AccGiaRe + Nov), tao tung cot + Tao tat ca + thu lai. Gan server-side
// nen khong mat duoc; prompt rieng cua Huy giu nguyen, trung thi chi 1 lan.
const MOTION_LOCKED_PROMPT = 'Giữ nguyên tuyệt đối khuôn mặt trong ảnh tham chiếu: đúng danh tính, đúng tỉ lệ mặt, hai mắt bằng nhau, cân đối, nhìn thẳng tự nhiên, không lé, không mắt to nhỏ lệch nhau, lông mày/mũi/miệng đúng vị trí, miệng khép mở tự nhiên, răng đều, không lệch miệng. Da mặt rõ nét, chi tiết mắt/mũi/miệng sắc nét, không mờ, không biến dạng mặt, không đổi người. Giữ nguyên trang phục, màu sắc, background và góc máy trong ảnh. Chỉ lấy chuyển động cơ thể từ video mẫu, chuyển động mượt, tự nhiên, không giật, không méo tay/chân.';
function withMotionLockedPrompt(custom, maxLen) {
  const clean = String(custom || '').split(MOTION_LOCKED_PROMPT).join(' ')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const limit = Number(maxLen) > 0 ? Number(maxLen) : 0;
  if (!clean) return MOTION_LOCKED_PROMPT;
  const room = limit ? Math.max(0, limit - MOTION_LOCKED_PROMPT.length - 1) : clean.length;
  return clean.slice(0, room).trimEnd() + '\n' + MOTION_LOCKED_PROMPT;
}
function ensureMotionLockedPrompt(prompt) {
  return withMotionLockedPrompt(prompt);
}
function replaceBriefFor(task) {
  const sceneCount = replaceSceneFramesForTask(task)
    .filter((f) => readUpload(f.uploadId)).length;
  const identityCount = ((task.refUploadIds || []).length || (task.refUploadId ? 1 : 0));
  const sceneText = sceneCount
    ? 'ẢNH 1–' + sceneCount + ' là KHUNG HÌNH VIDEO GỐC của đúng đoạn này (đầu/giữa/cuối đoạn). '
    : '';
  const identityText = identityCount
    ? 'Các ảnh TIẾP THEO (' + identityCount + ' ảnh mặt cận/toàn thân) là ẢNH DANH TÍNH. '
    : '';
  return 'THAY MẪU VIDEO — ƯU TIÊN TUYỆT ĐỐI VIDEO GỐC. ' + sceneText + identityText +
    'Trường videos là CLIP VIDEO GỐC đúng đoạn cần thay. VIDEO GỐC + KHUNG CẢNH GỐC là nguồn duy nhất cho ' +
    'BACKGROUND/BỐI CẢNH, địa điểm, đồ vật, khung hình, vị trí/tỉ lệ người, góc máy/chuyển động camera, ' +
    'tư thế/chuyển động/nhịp, ánh sáng, màu sắc, hiệu ứng và chuyển cảnh. ' +
    'ẢNH DANH TÍNH CHỈ ĐƯỢC LẤY đúng khuôn mặt/tóc/tông da/đặc điểm nhận diện, dáng người và nguyên bộ trang phục. ' +
    'BỎ QUA HOÀN TOÀN background/bối cảnh/địa điểm/tường/sàn/đồ vật/ánh sáng/tư thế/khung hình trong ảnh danh tính; ' +
    'TUYỆT ĐỐI KHÔNG lấy, không tái tạo, không trộn background của ảnh tham chiếu vào video. ' +
    'Nếu ảnh danh tính và video gốc xung đột về cảnh/góc máy/ánh sáng/tư thế, VIDEO GỐC THẮNG TUYỆT ĐỐI. ' +
    'Chỉ thay người trong video gốc bằng người/trang phục của ảnh danh tính, giữ nguyên vị trí, kích thước, ' +
    'hướng nhìn và quỹ đạo chuyển động của người gốc trong cùng background gốc. ' +
    'KHÓA MẶT: giữ đúng khuôn mặt/tóc/tông da/đặc điểm nhận diện, không morphing, không làm đẹp đổi danh tính, ' +
    'không trộn mặt người gốc. KHÓA TRANG PHỤC: đúng màu/kiểu/chất liệu/độ dài/phụ kiện/giày/túi trong ảnh toàn thân, ' +
    'không đổi theo trang phục video gốc. Không thêm/bớt người, không xóa phông, không làm mờ/đổi background gốc.';
}
function compactReplaceNote(note) {
  const text = String(note || '');
  const segAt = text.indexOf('ĐOẠN THEO CẢNH GỐC');
  const segment = segAt >= 0 ? text.slice(segAt) : '';
  const analysis = segAt >= 0 ? text.slice(0, segAt) : text;
  const keep = analysis.split(/\n+/).map((x) => x.trim()).filter((line) =>
    /background|bối cảnh|góc máy|camera|ánh sáng|hiệu ứng|chuyển động|biểu cảm|tư thế|cảnh|mốc|mặt|tóc|trang phục|brief/i.test(line));
  return [keep.join('\n').slice(0, 850), segment.slice(0, 650)]
    .filter(Boolean).join('\n');
}
const REPLACE_FINAL_LOCK = 'NHẮC LẠI KHÓA CỨNG CUỐI PROMPT: background/góc máy/chuyển động/ánh sáng ' +
  'phải là của VIDEO GỐC; ảnh tham chiếu chỉ cho mặt/người/trang phục, CẤM lấy background ảnh tham chiếu. ' +
  'CHẤT LƯỢNG BẮT BUỘC: xuất 1080x1920, 30fps thật, chuyển động mượt liên tục từng khung như video gốc, ' +
  'hình sắc nét chi tiết cao, không mờ, không vỡ hạt/nén, không giật khung, không lặp khung hình, ' +
  'không giảm độ phân giải hay fps so với video gốc.';
function mediaPromptFor(task) {
  if (task.origin === 'api-storyboard-segment') return task.note || '';
  if (task.origin === 'studio-image-text-video') {
    return 'Từ ẢNH THAM CHIẾU, tạo video theo mô tả chuyển động/góc máy/âm thanh của Huy: ' +
      (task.note || '') + '\nGIỮ NGUYÊN khuôn mặt, trang phục và background rõ nét trong ảnh tham chiếu' +
      (task.characterName ? ' (nhân vật ' + task.characterName + ', tóc đen búi thấp; ảnh mặt nhân vật CHỈ khóa danh tính khuôn mặt, không lấy khung hình theo ảnh mặt, không zoom cận mặt; khung hình/tỉ lệ/góc máy/bố cục/background/trang phục theo ẢNH THAM CHIẾU)' : '') +
      ', không đổi người, không làm mờ nền, không làm mịn da quá mức. ' +
      'Tỉ lệ ' + task.aspect + ', thời lượng ' + task.duration + ' giây, hình ảnh sắc nét, kết thúc nhân vật nhìn thẳng camera. Xuất MP4 codec H.264 (avc1).';
  }
  if (task.origin === 'studio-outfit-change') {
    return 'THAY TRANG PHỤC: người mẫu trong ẢNH MẪU (ảnh tham chiếu đầu tiên) mặc đúng trang phục trong ẢNH TRANG PHỤC (ảnh tham chiếu tiếp theo). ' +
      'KHÓA CỨNG KHUNG HÌNH/BỐ CỤC THEO ẢNH MẪU NGƯỜI MẪU: giữ nguyên tỉ lệ khung hình, khoảng cách camera, góc máy, ' +
      'vị trí người mẫu trong khung và tỉ lệ người mẫu chiếm khung hình như ảnh mẫu. Ảnh mẫu toàn thân thì kết quả ' +
      'BẮT BUỘC toàn thân thấy đủ từ đầu tới chân/giày, còn khoảng trống trên đầu và dưới chân như ảnh mẫu. ' +
      'TUYỆT ĐỐI KHÔNG phóng to/zoom vào, KHÔNG crop cắt khung, KHÔNG cận mặt, KHÔNG nửa người/bán thân nếu ảnh mẫu ' +
      'toàn thân, không đổi góc máy, không đổi background. ẢNH MẪU LÀ NỀN CHUẨN KHÓA TOÀN BỘ: ảnh tạo ra phải ' +
      'giống hệt ảnh mẫu về khuôn mặt, người/dáng người, tư thế, tay chân, kiểu tóc, khung hình, góc máy, ánh sáng ' +
      'và background — CHỈ thay đúng phần quần áo/trang phục bằng trang phục trong ảnh trang phục, không thay ' +
      'khuôn mặt/người, không đổi tư thế, không thêm/bớt người hay vật thể. ' +
      'KHÓA KHUÔN MẶT/DÁNG/BACKGROUND của ảnh mẫu tuyệt đối' +
      (task.characterName ? ' (nhân vật ' + task.characterName + ', tóc đen búi thấp)' : '') +
      '; chỉ lấy trang phục từ ảnh trang phục, không lấy mặt/dáng/background của ảnh trang phục. ' +
      (task.productName ? 'Trang phục là sản phẩm win: ' + task.productName + '. Giữ đúng nguyên bộ trang phục sản phẩm (màu/kiểu/chất liệu/chi tiết), không đổi sang trang phục khác.\n' : '') +
      (task.note ? 'Prompt bổ sung của Huy: ' + task.note + '\n' : '') +
      'Ảnh tỉ lệ ' + task.aspect + ', sắc nét, chi tiết cao, background rõ nét, ánh sáng tự nhiên.';
  }
  if (task.origin === 'motion-image') {
    const hasRef = (task.refUploadIds || []).length || task.refUploadId;
    return (hasRef
      ? 'Dựa trên ẢNH THAM CHIẾU Huy gửi kèm, tạo/sửa ảnh theo đúng yêu cầu: giữ nguyên khuôn mặt, tóc đen búi thấp (nếu là Hải Anh/Hạ Vii), trang phục và background rõ nét của ảnh tham chiếu, chỉ thay đổi đúng phần Huy yêu cầu (thay trang phục/sửa ảnh theo prompt). '
      : 'Tạo ảnh mới theo đúng mô tả của Huy. ') +
      (task.characterName ? 'Nhân vật: ' + task.characterName + ' — khóa đúng khuôn mặt trong ảnh tham chiếu mặt, tóc đen búi thấp. ' : '') +
      'Yêu cầu của Huy: ' + (task.note || task.title) + '\n' +
      'Ảnh tỉ lệ ' + task.aspect + ', sắc nét, chi tiết cao, background rõ nét không làm mờ, không làm mịn da quá mức.';
  }
  if (task.origin === 'media-edit' && task.kind === 'image') {
    return 'SỬA ẢNH theo đúng lỗi/yêu cầu Giám đốc Huy viết. ẢNH THAM CHIẾU ĐẦU TIÊN là ảnh gốc cần sửa: ' +
      'giữ nguyên khuôn mặt/người, tư thế, khung hình, tỉ lệ, góc máy, ánh sáng và background rõ nét của ảnh gốc, trừ đúng phần Huy bảo sửa. ' +
      ((task.refUploadIds || []).length > 1 ? 'ẢNH THAM CHIẾU TIẾP THEO là ảnh mẫu Huy gửi kèm cho phần cần sửa (mặt/trang phục/background/vật thể theo ảnh đó). ' : '') +
      'LỖI/YÊU CẦU SỬA CỦA HUY (sửa đúng phần này và tạo lại bản sửa): ' + (task.editInstruction || task.note || '') + '\n' +
      'GIỮ NGUYÊN TUYỆT ĐỐI mọi phần Huy không nhắc tới: khuôn mặt, trang phục, background, bố cục và chất lượng ảnh gốc. ' +
      'Không thêm/bớt người, không đổi người, không zoom/crop đổi khung hình, không làm mờ nền, không làm mịn da quá mức. ' +
      'Ảnh tỉ lệ ' + task.aspect + ', sắc nét, chi tiết cao.';
  }
  if (task.origin === 'video-edit' || (task.origin === 'media-edit' && task.kind === 'video')) {
    return 'SỬA VIDEO theo đúng yêu cầu của Giám đốc Huy. VIDEO THAM CHIẾU là video gốc cần sửa: ' +
      'giữ nguyên chuyển động, nhịp, góc máy/chuyển cảnh và nhạc gốc của video gốc, trừ phần Huy bảo đổi. ' +
      (task.refUploadId ? 'ẢNH THAM CHIẾU Huy gửi kèm là mẫu cho phần cần sửa (mặt/trang phục/background/vật thể theo ảnh đó). ' : '') +
      'YÊU CẦU SỬA CỦA HUY (làm đúng phần này): ' + (task.editInstruction || task.note || '') + '\n' +
      'GIỮ NGUYÊN TUYỆT ĐỐI mọi phần Huy không nhắc tới: khuôn mặt, trang phục, background rõ nét, ánh sáng, hiệu ứng, nhạc và bố cục cảnh. ' +
      'Không thêm người, không đổi người, không làm mờ nền, không làm mịn da quá mức. ' +
      'Tỉ lệ ' + task.aspect + ', thời lượng ' + task.duration + ' giây, hình ảnh sắc nét. Xuất MP4 codec H.264 (avc1) tương thích trình duyệt.';
  }
  if (task.origin === 'replace' || task.replaceJobId) {
    return replaceBriefFor(task) +
      (task.note ? '\nPhân tích đoạn gốc đã duyệt (rút gọn để không bị cắt khóa cứng):\n' +
        compactReplaceNote(task.note) : '') +
      '\n' + REPLACE_FINAL_LOCK +
      '\nTỉ lệ dọc 9:16, ' + (task.targetWidth||1080) + 'x' + (task.targetHeight||1920) +
      ', ' + (task.targetFps||30) + 'fps' +
      (task.qualityMode==='original' ? ' đúng chất lượng video gốc' : '') +
      ', thời lượng ' + task.duration + ' giây. Xuất MP4 codec H.264 (avc1) tương thích trình duyệt.';
  }
  if (task.origin === 'motion' || task.motionColumnId) {
    return MOTION_BRIEF +
      (task.outfitUploadId ? '\nNHIỀU TRANG PHỤC TRONG MỘT CỘT: ẢNH THAM CHIẾU ĐẦU TIÊN là ẢNH MẪU NGƯỜI MẪU duy nhất của cột — khóa đúng khuôn mặt/người/tư thế chuẩn/khung hình/góc máy/background của ảnh mẫu. ẢNH THAM CHIẾU THỨ HAI là MỘT ảnh trang phục trong loạt trang phục của cột — CHỈ lấy đúng trang phục trong ảnh thứ hai mặc lên người mẫu, không lấy mặt/dáng/background của ảnh trang phục, không trộn trang phục khác. Mỗi ảnh trang phục tạo một kết quả riêng.' : '') +
      (task.characterName ? '\nNhân vật: ' + task.characterName + ' — khóa đúng khuôn mặt trong ảnh tham chiếu, tóc đen búi thấp.' : '') +
      (task.productName ? '\nSản phẩm win: ' + task.productName + (task.productLink ? ' · link giỏ hàng: ' + task.productLink : '') + ' — giữ đúng sản phẩm/trang phục trong ảnh tham chiếu.' : '') +
      (task.trendName ? '\nTrend mẫu: ' + task.trendName : '') +
      (task.note ? '\nYêu cầu thêm của Giám đốc Huy: ' + String(task.note).split(MOTION_LOCKED_PROMPT).join(' ').trim() : '') +
      '\nTỉ lệ ' + task.aspect + ', thời lượng ' + task.duration + ' giây. Xuất MP4 codec H.264 (avc1) tương thích trình duyệt.' +
      '\n' + MOTION_LOCKED_PROMPT;
  }
  const base = [task.title, task.note].filter(Boolean).join('\n');
  const feedback = task._redoFeedback ? '\nGóp ý làm lại của Giám đốc Huy: ' + task._redoFeedback : '';
  if (task.kind === 'video') {
    return base + feedback +
      '\nVideo dọc/ngang theo tỉ lệ ' + task.aspect + ', thời lượng ' + task.duration + ' giây, hình ảnh sắc nét, background rõ nét không làm mờ.' +
      (task.refUploadId ? ' Giữ nguyên khuôn mặt, trang phục và background trong ảnh tham chiếu.' : '') +
      ' Kết thúc nhân vật nhìn thẳng vào camera (nếu có nhân vật).';
  }
  return base + feedback + '\nẢnh tỉ lệ ' + task.aspect + ', sắc nét, chi tiết rõ.' +
    (task.refUploadId ? ' Giữ nguyên khuôn mặt/trang phục trong ảnh tham chiếu, chỉ thay đổi theo yêu cầu trên.' : '');
}
function videoCodec(buf) {
  if (!buf || buf.length < 12) return null;
  const head = buf.subarray(0, Math.min(buf.length, 4 * 1024 * 1024));
  const has = (tag) => head.includes(Buffer.from(tag, 'ascii'));
  if (has('avc1') || has('avc3')) return 'H.264 (avc1)';
  if (has('hev1') || has('hvc1')) return 'HEVC/H.265';
  if (has('vp09')) return 'VP9';
  if (has('av01')) return 'AV1';
  if (has('mp4v')) return 'MPEG-4';
  return 'chưa nhận diện';
}
function reviewRefsForEntry(entry) {
  const task = entry.taskId ? readTasks().find((t) => t.id === entry.taskId) : null;
  const replaceJobId = entry.replaceJobId || (task && task.replaceJobId) || null;
  if (entry.origin === 'replace-merged' || replaceJobId) {
    let job = null;
    try { job = readReplace().jobs.find((j) => j.id === replaceJobId) || null; } catch (_) {}
    const sceneFrames = task ? replaceSceneFramesForTask(task)
      : ((job && job.frames) || []).filter((_, i, a) =>
          i === 0 || i === Math.floor(a.length / 2)).slice(0, 2)
          .map((f) => ({ uploadId: f.uploadId, at: f.at }));
    const identityIds = task
      ? [...new Set([...(task.refUploadIds || []), task.refUploadId].filter(Boolean))]
      : [job && job.faceUploadId, job && job.imageUploadId].filter(Boolean);
    return [
      ...sceneFrames.slice(0, 2).map((f) => ({ uploadId: path.basename(String(f.uploadId)),
        role: 'KHUNG VIDEO GỐC ' + Number(f.at || 0).toFixed(1) +
          's — chuẩn duy nhất để chấm background/góc máy/khung hình/chuyển động' })),
      ...identityIds.slice(0, 2).map((uploadId, i) => ({
        uploadId: path.basename(String(uploadId)),
        role: i === 0 ? 'ẢNH DANH TÍNH mặt/trang phục — CHỈ chấm mặt/người/trang phục, BỎ QUA background của ảnh này'
          : 'ẢNH DANH TÍNH toàn thân/trang phục — CHỈ chấm trang phục, BỎ QUA background của ảnh này' })),
    ];
  }
  if (Array.isArray(entry.reviewRefs) && entry.reviewRefs.length) return entry.reviewRefs;
  if (!task) return [];
  const ids = [...new Set([...(task.refUploadIds || []), task.refUploadId,
    task.outfitUploadId, task.editRefUploadId].filter(Boolean).map((x) => path.basename(String(x))))];
  return ids.map((uploadId, i) => ({
    uploadId,
    role: uploadId === task.outfitUploadId ? 'trang phục cần mặc đúng'
      : uploadId === task.editRefUploadId ? 'ảnh tham chiếu sửa'
      : (task.origin === 'media-edit' || task.origin === 'video-edit') && i === 0 ? 'kết quả gốc trước khi sửa'
      : task.faceLock && i === 0 ? 'mặt cận khóa danh tính'
      : i === 0 ? 'ảnh mẫu/nguồn (người mẫu, background, khung hình)' : 'ảnh tham chiếu nguồn',
  }));
}
function registerMedia(entry) {
  if (!entry.reviewRefs) entry.reviewRefs = reviewRefsForEntry(entry);
  if (entry.status === 'review' && !entry.autoReview && !isInternalReplaceSegment(entry)) {
    entry.autoReview = readSettings().autoReview === false
      ? { state: 'off', reviewer: 'Muse (Quản trị viên)', reason: 'Muse tự duyệt đang tắt — Huy duyệt tay như cũ.' }
      : { state: 'waiting', reviewer: 'Muse (Quản trị viên)', reason: 'Chờ Muse đối chiếu ảnh trang phục/ảnh mẫu với kết quả…' };
  }
  const media = readMedia();
  media.unshift(entry);
  writeMedia(media.slice(0, 1000));
  if (entry.status === 'review' && !isInternalReplaceSegment(entry)) scheduleAutoReview(entry.id);
  if (entry.source === 'nov') refreshNovBalance().catch(() => {});
  return entry;
}

/* ---------- v1.6.1: Muse quản trị viên TỰ DUYỆT ảnh/video kết quả ----------
   Huy chốt: Huy không cần duyệt nữa, dùng API Muse trong app duyệt cho nhanh
   (không chờ Muse thật ở tab chat). Muse đối chiếu ảnh trang phục + ảnh
   mẫu/nguồn với ảnh kết quả (video: trích khung hình) bằng vision API Muse
   (AccGiaRe) — quy tắc cứng không Gemini, lỗi tạm thời thử lại Muse.
   Đúng: tự duyệt (Đã duyệt) + ghi lý do/điểm đối chiếu.
   Sai: báo rõ sai chỗ nào + gợi ý sửa, KHÔNG tự duyệt, KHÔNG tự tạo lại
   (tạo lại vẫn qua cổng xác nhận chi phí của Huy).
   Thiếu key vision: chờ Muse duyệt, không duyệt bừa. */
const autoReviewRunning = new Set();
function updateMediaEntry(mediaId, patchFn) {
  const media = readMedia();
  const entry = media.find((x) => x.id === mediaId);
  if (!entry) return null;
  patchFn(entry);
  writeMedia(media);
  return entry;
}
function visionImageFromFile(full) {
  const buf = fs.readFileSync(full);
  if (!buf.length || buf.length > 12 * 1024 * 1024) return null;
  const ext = path.extname(full).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  return { mime, base64: buf.toString('base64') };
}
async function extractReviewFrames(entry, clientFrames) {
  if (Array.isArray(clientFrames) && clientFrames.length) {
    return clientFrames.slice(0, 4).map((f) => {
      const m = String(f || '').match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
      return m ? { mime: m[1], base64: m[2] } : null;
    }).filter(Boolean);
  }
  const full = path.normalize(path.join(RESULTS_DIR, entry.filePath));
  if (!full.startsWith(RESULTS_DIR) || !fs.existsSync(full)) {
    throw new Error('File video kết quả không còn trong ket-qua để trích khung hình.');
  }
  const dur = Number(entry.duration) || 10;
  const stamps = [...new Set([0.5, Math.max(0.6, dur / 2), Math.max(0.7, dur - 0.5)]
    .map((t) => Math.round(t * 10) / 10))];
  const dir = path.join(path.dirname(MEDIA_FILE), 'review-frames');
  fs.mkdirSync(dir, { recursive: true });
  const frames = [];
  try {
    for (let i = 0; i < stamps.length; i++) {
      const out = path.join(dir, entry.id + '-' + i + '.jpg');
      await runFile(ffmpegPathSync(),
        ['-hide_banner', '-loglevel', 'error', '-ss', String(stamps[i]), '-i', full,
         '-frames:v', '1', '-q:v', '3', '-y', out], 60000);
      const img = visionImageFromFile(out);
      if (img) frames.push(img);
    }
  } catch (e) {
    throw new Error('Chưa trích được khung hình video trên máy này (thiếu ffmpeg hoặc file lỗi codec). ' +
      'Bấm nút “🧡 Muse duyệt ngay” trong kho để trình duyệt trích khung hình rồi Muse đối chiếu. Chi tiết: ' + e.message);
  } finally {
    for (let i = 0; i < stamps.length; i++) {
      try { fs.unlinkSync(path.join(dir, entry.id + '-' + i + '.jpg')); } catch (_) {}
    }
  }
  if (!frames.length) throw new Error('Không trích được khung hình nào từ video kết quả.');
  return frames;
}
function parseAutoReview(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{'); const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let data; try { data = JSON.parse(raw.slice(start, end + 1)); } catch (_) { return null; }
  const verdictRaw = String(data.verdict || data.ket_luan || '').toLowerCase();
  const verdict = /approve|duyệt|duyet|đạt|dat|pass|ok/.test(verdictRaw) && !/reject|không|khong|sai|fail/.test(verdictRaw)
    ? 'approve' : /reject|sai|fail|không|khong/.test(verdictRaw) ? 'reject' : null;
  if (!verdict) return null;
  const checksIn = (data.checks && typeof data.checks === 'object') ? data.checks : {};
  const normCheck = (v) => v === true ? 'đạt' : v === false ? 'sai' : String(v || 'không rõ').slice(0, 200);
  return {
    verdict,
    score: Number.isFinite(Number(data.score)) ? Math.max(0, Math.min(10, Number(data.score))) : null,
    checks: {
      outfit: normCheck(checksIn.outfit || checksIn.trang_phuc),
      model: normCheck(checksIn.model || checksIn.nguoi_mau || checksIn.mat),
      background: normCheck(checksIn.background || checksIn.phong_nen),
      framing: normCheck(checksIn.framing || checksIn.khung_hinh),
      deformity: normCheck(checksIn.deformity || checksIn.bien_dang),
    },
    issues: (Array.isArray(data.issues) ? data.issues : []).map((x) => String(x).slice(0, 300)).filter(Boolean).slice(0, 8),
    reason: String(data.reason || data.ly_do || '').slice(0, 1000),
    suggestion: String(data.suggestion || data.goi_y_sua || '').slice(0, 1000),
  };
}
async function callReviewVision({ system, user, images }) {
  const settings = readSettings();
  const attempts = [];
  // Quy tắc cứng: Muse duyệt bằng Muse AccGiaRe, không Gemini dự phòng;
  // lỗi tạm thời thử lại Muse 1 lượt.
  if (settings.muse && settings.muse.apiKey) {
    attempts.push(['Muse (AccGiaRe)', () => callMuseVision({ system, user, images, cfg: settings.muse })]);
    attempts.push(['Muse (AccGiaRe) thử lại', async () => {
      const backoff = Number(process.env.TEXT_RETRY_BACKOFF_MS || 3000);
      if (backoff > 0) await new Promise((r) => setTimeout(r, backoff));
      return callMuseVision({ system, user, images, cfg: settings.muse });
    }]);
  }
  if (!attempts.length) {
    throw Object.assign(new Error(
      'Chờ Muse duyệt: chưa có key vision. Dán key Muse sk-muse- (AccGiaRe) vào ⚙️ Cài đặt AI ' +
      'để Muse tự đối chiếu và duyệt ngay trong app (quy tắc cứng: chỉ Muse AccGiaRe, không Gemini). ' +
      'Chưa có key thì Muse không duyệt bừa, kết quả vẫn Chờ duyệt và Huy duyệt tay được.'), { code: 'NO_VISION_KEY' });
  }
  const errors = [];
  for (let i = 0; i < attempts.length; i++) {
    const [name, fn] = attempts[i];
    try { return await fn(); } catch (e) {
      errors.push(name + ': ' + e.message);
      if (!isTransientProviderError(e)) break; // lỗi key/số dư: không thử lại
    }
  }
  throw new Error('Muse chưa đối chiếu được (' + errors.join(' · ') + '). Kiểm tra key/số dư/mạng rồi bấm “🧡 Muse duyệt ngay”.');
}
async function autoReviewMedia(mediaId, opts) {
  const force = !!(opts && opts.force);
  const resend = !!(opts && opts.resend);
  if (autoReviewRunning.has(mediaId)) return readMedia().find((x) => x.id === mediaId) || null;
  let entry = readMedia().find((x) => x.id === mediaId);
  if (!entry || entry.status !== 'review') return entry || null;
  if (!force && readSettings().autoReview === false) {
    return updateMediaEntry(mediaId, (e) => {
      e.autoReview = { state: 'off', reviewer: 'Muse (Quản trị viên)',
        reason: 'Muse tự duyệt đang tắt — Huy duyệt tay như cũ.' };
    });
  }
  autoReviewRunning.add(mediaId);
  try {
    updateMediaEntry(mediaId, (e) => {
      e.autoReview = { ...(e.autoReview || {}), state: 'checking', reviewer: 'Muse (Quản trị viên)',
        reason: 'Muse đang đối chiếu ảnh trang phục/ảnh mẫu với ' + (e.type === 'video' ? 'khung hình video' : 'ảnh') + ' kết quả…' };
    });
    entry = readMedia().find((x) => x.id === mediaId);
    const refs = reviewRefsForEntry(entry);
    const images = []; const labels = [];
    for (const ref of refs.slice(0, entry.origin === 'replace-merged' || entry.replaceJobId ? 4 : 4)) {
      const up = readUpload(ref.uploadId);
      if (up && up.buf.length <= 12 * 1024 * 1024) {
        images.push({ mime: up.mime, base64: up.buf.toString('base64') });
        labels.push('Ảnh ' + images.length + ': ' + ref.role);
      }
    }
    const refCount = images.length;
    if (entry.type === 'video') {
      const frames = await extractReviewFrames(entry, opts && opts.frames);
      frames.forEach((f, i) => { images.push(f); labels.push('Ảnh ' + images.length + ': khung hình video kết quả ' + (i + 1) + '/' + frames.length); });
    } else {
      const full = path.normalize(path.join(RESULTS_DIR, entry.filePath));
      if (!full.startsWith(RESULTS_DIR) || !fs.existsSync(full)) throw new Error('File ảnh kết quả không còn trong ket-qua.');
      const img = visionImageFromFile(full);
      if (!img) throw new Error('Ảnh kết quả quá lớn/trống, Muse chưa đối chiếu được.');
      images.push(img); labels.push('Ảnh ' + images.length + ': ẢNH KẾT QUẢ cần duyệt');
    }
    const isReplaceReview = entry.origin === 'replace-merged' || !!entry.replaceJobId;
    const system = 'Bạn là Muse, Quản trị viên dưới Giám đốc Huy trong Văn Phòng AI 3D, phụ trách duyệt ảnh/video kết quả thay Huy. ' +
      (isReplaceReview
        ? 'Đây là THAY MẪU: background/bối cảnh/góc máy/khung hình/chuyển động CHỈ đối chiếu với KHUNG VIDEO GỐC; ' +
          'mặt/người/trang phục CHỈ đối chiếu với ẢNH DANH TÍNH. Bỏ qua hoàn toàn background trong ảnh danh tính. ' +
          'Nếu background kết quả giống ảnh danh tính mà khác video gốc thì BẮT BUỘC reject, ghi rõ sai background. '
        : '') +
      'Đối chiếu nghiêm nhưng công bằng: đúng trang phục, đúng người mẫu/khuôn mặt, đúng background, đúng khung hình/tỉ lệ/góc máy, không biến dạng mặt/tay/cơ thể/chữ. ' +
      'Sai lệch nhỏ không ảnh hưởng (ánh sáng, nếp vải) vẫn duyệt; sai trang phục/mặt/background/khung hình hoặc biến dạng rõ thì không duyệt. Chỉ trả JSON, không markdown.';
    const user = 'Đối chiếu và duyệt ' + (entry.type === 'video' ? 'video' : 'ảnh') + ' kết quả này thay Giám đốc Huy.\n' +
      labels.join('\n') + '\n' +
      (refCount ? 'Các ảnh đầu là mẫu/nguồn để đối chiếu, ảnh cuối (video: các khung hình cuối) là kết quả.\n'
        : 'Không có ảnh mẫu/nguồn lưu kèm: đối chiếu theo mô tả yêu cầu và chất lượng hình.\n') +
      'Yêu cầu gốc: ' + String(entry.prompt || '').slice(0, 1500) + '\n' +
      (entry.productName ? 'Sản phẩm: ' + entry.productName + '\n' : '') +
      (entry.editInstruction ? 'Yêu cầu sửa bản này: ' + entry.editInstruction + '\n' : '') +
      'Trả đúng JSON: {"verdict":"approve"|"reject","score":0-10,' +
      '"checks":{"outfit":"đạt|sai + ngắn gọn","model":"...","background":"...","framing":"...","deformity":"..."},' +
      '"issues":["sai chỗ nào, cụ thể"],"reason":"lý do duyệt/không duyệt",' +
      '"suggestion":"câu viết sẵn để dán vào ô chỉnh sửa tạo lại nếu sai, rỗng nếu duyệt"}';
    const out = await callReviewVision({ system, user, images });
    const parsed = parseAutoReview(out.text);
    if (!parsed) throw new Error('Muse trả kết quả đối chiếu không đọc được, chưa duyệt. Bấm “🧡 Muse duyệt ngay” để thử lại.');
    const approved = parsed.verdict === 'approve';
    const updated = updateMediaEntry(mediaId, (e) => {
      e.autoReview = {
        state: approved ? 'approved' : 'rejected', reviewer: 'Muse (Quản trị viên)',
        verdict: parsed.verdict, score: parsed.score, checks: parsed.checks,
        issues: parsed.issues, reason: parsed.reason, suggestion: parsed.suggestion,
        provider: out.provider, model: out.model, at: Date.now(), refCount,
      };
      if (approved) e.status = 'done';
    });
    if (updated && updated.taskId) {
      updateTask(updated.taskId, approved
        ? { status: 'done', mediaStatus: '✓ Muse đã duyệt' }
        : { status: 'review', mediaStatus: '⚠️ Muse báo sai — chờ sửa' });
      const task = readTasks().find((t) => t.id === updated.taskId);
      if (task && approved) updateMotionColumnForTask(task, { status: 'done', error: '' });
    }
    socialAutoPost('muse-cua-huy-1', approved
      ? '🧡 Muse đã đối chiếu và TỰ DUYỆT ' + (entry.type === 'video' ? 'video' : 'ảnh') + ' kết quả' +
        (parsed.score !== null ? ' (' + parsed.score + '/10)' : '') + ': ' + (parsed.reason || 'đúng trang phục, người mẫu, background và khung hình.')
      : '⚠️ Muse đối chiếu thấy ' + (entry.type === 'video' ? 'video' : 'ảnh') + ' kết quả chưa đúng: ' +
        (parsed.issues.join('; ') || parsed.reason || 'xem chi tiết trong kho') + '. Chưa duyệt, chờ sửa theo gợi ý trong kho.',
      { eventKey: 'auto-review-' + mediaId + '-' + Date.now(), mediaId, tags: ['#MuseDuyet'] });
    return updated;
  } catch (err) {
    return updateMediaEntry(mediaId, (e) => {
      e.autoReview = { ...(e.autoReview || {}),
        state: err.code === 'NO_VISION_KEY' ? 'no-key' : 'error',
        reviewer: 'Muse (Quản trị viên)', reason: err.message, at: Date.now() };
    });
  } finally { autoReviewRunning.delete(mediaId); }
}
function scheduleAutoReview(mediaId) {
  if (readSettings().autoReview === false) return;
  setImmediate(() => { autoReviewMedia(mediaId).catch(() => {}); });
}
/* ----- v1.9.6 Nov AI Motion Control (motion-2.6, 1.300 Credit/video) ----- */
function novKey() { return String((readSettings().nov || {}).apiKey || '').trim(); }
async function novFetch(pathname, opts = {}) {
  const key = opts.apiKey || novKey();
  if (!key && !opts.allowNoKey) { const e = new Error('Chưa có Nov AI API key. Vào ⚙️ Cài đặt AI → mục Nov AI, lấy key ở trang API Keys trên nov.ai.vn rồi dán vào app nhé.'); e.code = 'NO_KEY'; throw e; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 60000);
  const onAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  let resp;
  try {
    resp = await fetch(NOV_API_BASE + pathname, {
      method: opts.method || 'GET',
      headers: { ...(key ? { 'X-API-Key': key } : {}), ...(opts.json ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}) },
      body: opts.form || (opts.json ? JSON.stringify(opts.json) : undefined),
      signal: controller.signal,
    });
  } catch (err) {
    if (opts.signal && opts.signal.aborted) { const e = new Error('Đã hủy'); e.code = 'CANCELLED'; throw e; }
    throw providerError('Không kết nối được Nov AI (mạng/timeout): ' + err.message, 'NETWORK', 0);
  } finally { clearTimeout(timer); if (opts.signal) opts.signal.removeEventListener('abort', onAbort); }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg = String((data && (data.message || data.error)) || ('Nov AI trả lỗi HTTP ' + resp.status)).slice(0, 500);
    throw providerError(resp.status === 401 || resp.status === 403
      ? 'Nov AI từ chối API key (HTTP ' + resp.status + '). Kiểm tra lại key ở trang API Keys trên nov.ai.vn rồi dán lại trong ⚙️ Cài đặt AI. Chi tiết: ' + msg
      : 'Nov AI lỗi HTTP ' + resp.status + ': ' + msg, 'NOV_HTTP', resp.status);
  }
  return data;
}

/* ----- v1.9.9 So du Nov AI qua MCP get_balance (docs nov.ai.vn/api-docs/mcp) -----
   Nov khong cong bo REST balance; MCP Streamable HTTP tai /api/mcp, xac thuc
   API key bang header X-API-Key / Authorization Bearer, JSON-RPC tools/call.
   Chi doc so du, khong tru tien. Loi thi giu so cu + ghi balanceError, khong bia. */
const NOV_MCP_URL = process.env.NOV_MCP_URL || (NOV_API_BASE + '/mcp');
function novBalanceFromValue(v, depth) {
  if (v === null || v === undefined || (depth || 0) > 6) return null;
  if (typeof v === 'string') {
    const t = v.trim();
    if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
      try { return novBalanceFromValue(JSON.parse(t), (depth || 0) + 1); } catch (_) { return null; }
    }
    const m = t.match(/(?:số dư|so du|balance|credit)[^0-9-]{0,30}(-?[\d][\d.,]*)/i);
    if (m) { const n = Number(m[1].replace(/\./g, '').replace(',', '.')); if (Number.isFinite(n)) return n; }
    return null;
  }
  if (Array.isArray(v)) {
    for (const x of v) { const n = novBalanceFromValue(x, (depth || 0) + 1); if (n !== null) return n; }
    return null;
  }
  if (typeof v === 'object') {
    const keys = ['balanceCredit', 'balance_credit', 'creditBalance', 'credit_balance',
      'balance', 'credits', 'credit', 'walletBalance', 'wallet_balance', 'wallet', 'amount', 'total'];
    for (const k of keys) {
      if (v[k] !== undefined && v[k] !== null && v[k] !== '') {
        const n = typeof v[k] === 'object' ? novBalanceFromValue(v[k], (depth || 0) + 1) : Number(v[k]);
        if (Number.isFinite(n)) return n;
      }
    }
    for (const k of ['structuredContent', 'content', 'text', 'data', 'result']) {
      if (v[k] !== undefined) { const n = novBalanceFromValue(v[k], (depth || 0) + 1); if (n !== null) return n; }
    }
  }
  return null;
}
async function fetchNovBalance(apiKey) {
  const key = String(apiKey || novKey() || '').trim();
  if (!key) { const e = new Error('Chưa có Nov AI API key. Vào ⚙️ Cài đặt AI → mục Nov AI dán key rồi xem số dư nhé.'); e.code = 'NO_KEY'; throw e; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let resp;
  try {
    resp = await fetch(NOV_MCP_URL, {
      method: 'POST',
      headers: { ...(key ? { 'X-API-Key': key } : {}), 'Authorization': 'Bearer ' + key,
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'get_balance', arguments: {} } }),
      signal: controller.signal,
    });
  } catch (err) {
    throw providerError('Không kết nối được Nov AI để tra số dư (mạng/timeout): ' + err.message, 'NETWORK', 0);
  } finally { clearTimeout(timer); }
  const text = await resp.text().catch(() => '');
  let data = null;
  try { data = JSON.parse(text); } catch (_) {
    // Streamable HTTP co the tra SSE: lay dong data: cuoi cung chua JSON-RPC.
    const lines = text.split(/\r?\n/).filter((l) => l.startsWith('data:'));
    for (let i = lines.length - 1; i >= 0 && !data; i--) {
      try { data = JSON.parse(lines[i].slice(5).trim()); } catch (_) {}
    }
  }
  if (!resp.ok) {
    const msg = String((data && ((data.error && data.error.message) || data.message)) || ('HTTP ' + resp.status)).slice(0, 400);
    throw providerError(resp.status === 401 || resp.status === 403
      ? 'Nov AI từ chối API key khi tra số dư (HTTP ' + resp.status + '). Kiểm tra lại key ở trang API Keys trên nov.ai.vn. Chi tiết: ' + msg
      : 'Nov AI lỗi tra số dư HTTP ' + resp.status + ': ' + msg, 'NOV_HTTP', resp.status);
  }
  if (data && data.error) {
    throw providerError('Nov AI lỗi tra số dư: ' + String(data.error.message || JSON.stringify(data.error)).slice(0, 400), 'NOV_MCP', 0);
  }
  const result = data && data.result !== undefined ? data.result : data;
  if (result && result.isError) {
    const t = novBalanceFromValue(result);
    if (t === null) throw providerError('Nov AI báo lỗi khi tra số dư, chưa rõ số dư Credit.', 'NOV_MCP', 0);
  }
  const balanceCredit = novBalanceFromValue(result);
  if (balanceCredit === null) {
    throw providerError('Nov AI không trả số dư Credit đọc được (chưa rõ số dư).', 'NOV_MCP', 0);
  }
  return { balanceCredit, balanceAt: Date.now() };
}
let novBalanceInflight = null;
async function refreshNovBalance(apiKey) {
  if (!novBalanceInflight) {
    novBalanceInflight = (async () => {
      try {
        const out = await fetchNovBalance(apiKey);
        const cur = readSettings();
        cur.nov.balanceCredit = out.balanceCredit;
        cur.nov.balanceAt = out.balanceAt;
        cur.nov.balanceError = '';
        writeSettings(cur);
        return { ok: true, hasKey: true, balanceCredit: out.balanceCredit, balanceAt: out.balanceAt, balanceError: '' };
      } catch (err) {
        const cur = readSettings();
        cur.nov.balanceError = String(err.message || err).slice(0, 300);
        writeSettings(cur);
        return { ok: false, hasKey: !!novKey(),
          balanceCredit: (cur.nov.balanceCredit !== undefined ? cur.nov.balanceCredit : null),
          balanceAt: cur.nov.balanceAt || null, balanceError: cur.nov.balanceError, error: cur.nov.balanceError };
      } finally { novBalanceInflight = null; }
    })();
  }
  return novBalanceInflight;
}

/* v2.0.17 Motion + v2.0.17 ban hang: trang thai bao tri tu cap nhat
   tu Nov, khong ghi co dinh. Endpoint that theo api-docs tung model:
   GET /api/v1/models/<id>/servers (docs muse-video-2 ghi SV47 maintenance
   ngay 23/12/2026). Chi doc trang thai, khong ton Credit. Loi mang thi
   tra unknown "chua kiem tra duoc", khong giu chu cu nhu su that. */
const NOV_SERVER_TARGETS = [
  { model: 'motion-2.6', server: null, label: 'Kling Motion Control 2.6', group: 'motion' },
  { model: 'motion-3.0', server: null, label: 'Kling Motion Control 3.0', group: 'motion' },
  ...Object.entries(NOV_MUSE_INFO).map(([model, i]) =>
    ({ model, server: i.server, label: i.label, group: 'motion' })),
];
const NOV_STATUS_TTL_MS = Math.max(5000, Number(process.env.NOV_STATUS_TTL_MS || 30000)); // v2.0.18 Huy chot: tat ca trang thai lien tuc 30 giay
const novStatusCache = {}, novStatusInflight = {};
function novStatusEntries(data, depth) {
  if (!data || (depth || 0) > 5) return [];
  if (Array.isArray(data)) return data.flatMap((x) => novStatusEntries(x, (depth || 0) + 1));
  if (typeof data !== 'object') return [];
  const self = (data.server_id || data.server || data.sv || data.status || data.health ||
    data.state || data.maintenance !== undefined || data.healthy !== undefined) ? [data] : [];
  let out = self;
  for (const k of ['servers', 'data', 'items', 'results', 'packages']) {
    if (data[k] !== undefined) out = out.concat(novStatusEntries(data[k], (depth || 0) + 1));
  }
  return out;
}
function novNormalizeStatus(entry) {
  if (!entry) return { status: 'unknown', rawStatus: '' };
  if (entry.maintenance === true || entry.is_maintenance === true || entry.isMaintenance === true)
    return { status: 'maintenance', rawStatus: 'maintenance' };
  if (entry.healthy === false || entry.is_healthy === false || entry.available === false)
    return { status: 'maintenance', rawStatus: 'unavailable' };
  const raw = String(entry.status || entry.health || entry.state || entry.availability || '').trim();
  const low = raw.toLowerCase();
  if (/maint|bao tri|bảo trì|offline|down|unavailable|disabled|inactive/.test(low))
    return { status: 'maintenance', rawStatus: raw };
  if (/healthy|active|online|available|ready|operational|running|ok/.test(low) ||
      entry.healthy === true || entry.is_healthy === true || entry.available === true)
    return { status: 'healthy', rawStatus: raw || 'healthy' };
  return { status: raw ? 'other' : 'unknown', rawStatus: raw };
}
function novPickStatusEntry(entries, target) {
  if (!entries.length) return null;
  if (target.server) {
    const hit = entries.find((e) => [e.server_id, e.server, e.sv, e.id, e.name, e.server_name]
      .some((v) => String(v || '').toLowerCase() === target.server));
    if (hit) return hit;
    return entries.length === 1 ? entries[0] : null;
  }
  const norm = entries.map(novNormalizeStatus);
  if (norm.some((x) => x.status === 'healthy')) return entries[norm.findIndex((x) => x.status === 'healthy')];
  return entries[0];
}
async function fetchNovServerStatuses(force, group) {
  const g = ['motion', 'all'].includes(group) ? group : 'motion';
  if (!force && novStatusCache[g] && Date.now() - novStatusCache[g].checkedAt < NOV_STATUS_TTL_MS)
    return novStatusCache[g];
  if (novStatusInflight[g] && !force) return novStatusInflight[g];
  const targets = NOV_SERVER_TARGETS.filter((x) => g === 'all' || x.group === g);
  novStatusInflight[g] = (async () => {
    const checkedAt = Date.now();
    const servers = await Promise.all(targets.map(async (t) => {
      try {
        const data = await novFetch('/v1/models/' + encodeURIComponent(t.model) + '/servers',
          { allowNoKey: true, timeoutMs: 10000 });
        const entry = novPickStatusEntry(novStatusEntries(data), t);
        const norm = novNormalizeStatus(entry);
        return { model: t.model, server: t.server, label: t.label, group: t.group,
          status: norm.status, rawStatus: norm.rawStatus, checkedAt,
          error: entry ? '' : 'Nov không trả server này trong danh sách.' };
      } catch (err) {
        return { model: t.model, server: t.server, label: t.label, group: t.group,
          status: 'unknown', rawStatus: '', checkedAt,
          error: String(err.message || err).slice(0, 300) };
      }
    }));
    novStatusCache[g] = { ok: servers.some((x) => x.status !== 'unknown'),
      group: g, checkedAt, servers };
    return novStatusCache[g];
  })();
  try { return await novStatusInflight[g]; } finally { novStatusInflight[g] = null; }
}
/* v2.0.18 (Huy duyet 13:12 23/12/2026): trang thai lien tuc cho TAT CA
   ket noi ngoai, tu lam moi 30 giay khi panel hien (Huy chot tat ca
   trang thai lien tuc deu 30 giay: Motion, ban hang, bang ket noi).
   Chi dung endpoint DOC re nhat, khong goi tao noi dung, khong ton
   Credit/token tra phi: AccGiaRe GET /me tung key, Gemini GET model,
   Telegram getMe, kvdb GET key nho, Nov MCP get_balance + GET servers.
   Khong lo key/token: chi ten goi + 4 ky tu cuoi. Loi mang ghi ro
   "chua kiem tra duoc", khong giu trang thai cu nhu su that. */
const CONNECTIONS_STATUS_TTL_MS = Math.max(5000,
  Number(process.env.CONNECTIONS_STATUS_TTL_MS || 30000));
let connectionsStatusCache = null, connectionsStatusInflight = null;
function connRow(id, label, status, detail, extra) {
  return { id, label, status, detail: String(detail || '').slice(0, 600), ...(extra || {}) };
}
async function connAccGiaRe(force) {
  const keys = cleanMuseKeys(readSettings().muse);
  if (!keys.length) return connRow('accgiare', '🔑 AccGiaRe (Muse)', 'not_configured',
    'Chưa có key AccGiaRe — thêm key sk-muse- trong Cài đặt AI.', { keyCount: 0, keys: [] });
  const bal = await museBalanceFresh(!!force).catch((e) => ({ error: e.message, keys: [] }));
  const rows = (bal.keys && bal.keys.length ? bal.keys : publicMuseKeys(keys)).map((k) => ({
    id: k.id, label: k.label, last4: k.last4, remainingB: k.remainingB ?? null,
    state: k.state, inUse: !!k.inUse, priority: !!k.priority, active: k.active || 0,
    error: k.error || '' }));
  const usable = rows.filter((k) => k.state === 'ready' &&
    !(k.remainingB !== null && k.remainingB <= 0));
  const errored = rows.filter((k) => k.error);
  const totalB = bal.totalBalanceB !== undefined ? bal.totalBalanceB : museTotalBalanceB(keys);
  const inUse = rows.find((k) => k.inUse);
  const priority = rows.find((k) => k.priority);
  const detail = rows.length + ' key gộp chung · tổng token còn ' +
    (totalB !== null && totalB !== undefined ? formatB(totalB) : 'chưa rõ') +
    (inUse ? ' · Đang dùng: ' + inUse.label + ' ••••' + inUse.last4
      : priority ? ' · Ưu tiên dùng trước (ít token nhất): ' + priority.label + ' ••••' + priority.last4 : '') +
    (errored.length ? ' · ' + errored.length + '/' + rows.length + ' key lỗi khi tra: ' +
      errored.map((k) => k.label + ' (' + k.error + ')').join('; ') : '') +
    (bal.stale ? ' · số dư đang là số cũ (tra mới nhất lỗi)' : '');
  const status = usable.length ? (errored.length || bal.stale ? 'warning' : 'ok')
    : (errored.length === rows.length ? 'unknown' : 'error');
  return connRow('accgiare', '🔑 AccGiaRe (Muse)', status,
    status === 'unknown' ? 'Chưa kiểm tra được AccGiaRe (mạng/API lỗi): ' + detail : detail,
    { keyCount: rows.length, totalBalanceB: totalB ?? null, keys: rows });
}
async function connGemini() {
  const g = readSettings().gemini;
  if (!g.apiKey) return connRow('gemini', '✨ Gemini', 'not_configured',
    'Chưa có Gemini API key — dán key trong Cài đặt AI.', { model: g.model });
  let resp;
  try {
    resp = await fetch(GEMINI_BASE + '/models/' + encodeURIComponent(g.model),
      { headers: { 'x-goog-api-key': g.apiKey }, signal: AbortSignal.timeout(10000) });
  } catch (e) {
    return connRow('gemini', '✨ Gemini', 'unknown',
      'Chưa kiểm tra được Gemini (mạng/timeout): ' + e.message, { model: g.model });
  }
  const text = await resp.text().catch(() => '');
  if (!resp.ok) return connRow('gemini', '✨ Gemini', 'error',
    geminiErrorMessage(resp.status, text), { model: g.model });
  let name = g.model;
  try { const d = JSON.parse(text); name = String(d.displayName || d.name || g.model).replace(/^models\//, ''); } catch (_) {}
  return connRow('gemini', '✨ Gemini', 'ok',
    'Key dùng được · model ' + g.model + (name !== g.model ? ' (' + name + ')' : '') +
    ' · kiểm tra bằng đọc thông tin model, không tốn quota tạo nội dung.', { model: g.model });
}
async function connTelegram() {
  const tg = readSettings().telegram;
  if (!tg.botToken) return connRow('telegram', '📩 Telegram (WINREQ/sản phẩm win/Tuấn Kiệt)',
    'not_configured', 'Chưa lưu token bot Telegram trong Cài đặt AI.');
  let resp;
  try {
    resp = await fetch(TELEGRAM_API_BASE + '/bot' + tg.botToken + '/getMe',
      { signal: AbortSignal.timeout(10000) });
  } catch (e) {
    return connRow('telegram', '📩 Telegram (WINREQ/sản phẩm win/Tuấn Kiệt)', 'unknown',
      'Chưa kiểm tra được Telegram (mạng/timeout): ' + e.message);
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.ok === false) {
    const desc = String(data.description || ('HTTP ' + resp.status));
    return connRow('telegram', '📩 Telegram (WINREQ/sản phẩm win/Tuấn Kiệt)', 'error',
      /unauthorized/i.test(desc) || resp.status === 401
        ? 'Token bot Telegram không đúng hoặc đã bị thu hồi — dán lại đúng token trong Cài đặt AI.'
        : 'Telegram báo lỗi: ' + desc);
  }
  const bot = data.result || {};
  const botName = bot.username ? '@' + bot.username : (bot.first_name || 'bot');
  return connRow('telegram', '📩 Telegram (WINREQ/sản phẩm win/Tuấn Kiệt)',
    tg.chatId ? 'ok' : 'warning',
    'Bot ' + botName + ' hoạt động (getMe, không gửi tin)' +
    (tg.chatId ? ' · chat ' + tg.chatId : ' · ⚠️ chưa có chat ID nên app chưa gửi được vào kênh/chat') +
    ' · tự kiểm tra khi mở app: ' + (tg.autoCheck ? 'bật' : 'tắt') + '.',
    { botUsername: bot.username || '', hasChatId: !!tg.chatId, autoCheck: !!tg.autoCheck });
}
async function connKvdbProbe(base, label) {
  try {
    const resp = await fetch(base + '/app-health-status',
      { signal: AbortSignal.timeout(10000) });
    try { if (resp.body) await resp.body.cancel(); } catch (_) {}
    if (resp.status === 404) return { label, ok: true, note: 'liên lạc được (chưa có heartbeat)' };
    if (resp.ok) return { label, ok: true, note: 'liên lạc được' };
    return { label, ok: false, note: 'HTTP ' + resp.status };
  } catch (e) {
    return { label, ok: false, note: 'mạng/timeout: ' + e.message };
  }
}
async function connKvdb() {
  const bases = [{ base: WIN_BRIDGE_BASE, label: 'sản phẩm win/WINREQ' }];
  if (SHORTS_BRIDGE_BASE !== WIN_BRIDGE_BASE)
    bases.push({ base: SHORTS_BRIDGE_BASE, label: 'Shorts/Tuấn Kiệt' });
  else bases[0].label = 'sản phẩm win/WINREQ + Shorts/Tuấn Kiệt (dùng chung)';
  const probes = await Promise.all(bases.map((b) => connKvdbProbe(b.base, b.label)));
  const bad = probes.filter((p) => !p.ok);
  return connRow('kvdb', '🌉 Cầu nối kvdb', bad.length ? (bad.length === probes.length ? 'unknown' : 'warning') : 'ok',
    probes.map((p) => p.label + ': ' + p.note).join(' · ') +
    (bad.length ? ' — chưa kiểm tra được cầu nối lỗi, app không giữ trạng thái cũ.' : '.'));
}
async function connNovBalance() {
  if (!novKey()) return connRow('nov-balance', '💰 Nov AI — số dư Credit', 'not_configured',
    'Chưa có Nov AI API key — dán key trong Cài đặt AI → Nov AI.', { balanceCredit: null });
  const bal = await refreshNovBalance().catch((e) => ({ ok: false, error: e.message, balanceCredit: null }));
  if (bal.ok) return connRow('nov-balance', '💰 Nov AI — số dư Credit', 'ok',
    'Số dư ' + Number(bal.balanceCredit).toLocaleString('vi-VN') +
    ' Credit (tra bằng get_balance, không trừ Credit).', { balanceCredit: bal.balanceCredit });
  return connRow('nov-balance', '💰 Nov AI — số dư Credit', 'unknown',
    'Chưa kiểm tra được số dư Nov: ' + (bal.error || bal.balanceError || 'lỗi không rõ') +
    (bal.balanceCredit !== null && bal.balanceCredit !== undefined
      ? ' · số cũ còn giữ: ' + Number(bal.balanceCredit).toLocaleString('vi-VN') + ' Credit' : ''),
    { balanceCredit: bal.balanceCredit ?? null });
}
async function connNovVoice() {
  let serverStatus = 'unknown', raw = '', err = '';
  try {
    const data = await novFetch('/v1/models/' + encodeURIComponent(NOV_VOICE_MODEL) + '/servers',
      { allowNoKey: true, timeoutMs: 10000 });
    const norm = novNormalizeStatus(novPickStatusEntry(novStatusEntries(data),
      { model: NOV_VOICE_MODEL, server: 'sv25' }));
    serverStatus = norm.status; raw = norm.rawStatus;
  } catch (e) { err = String(e.message || e).slice(0, 240); }
  const hasKey = !!novKey();
  const status = serverStatus === 'maintenance' ? 'error'
    : !hasKey ? 'not_configured'
    : serverStatus === 'healthy' ? 'ok' : 'unknown';
  return connRow('nov-voice', '🎙️ Nov ElevenLabs (giọng đọc)', status,
    'Model ' + NOV_VOICE_MODEL + ' · SV25 · 40 Credit/1.000 ký tự · server Nov: ' +
    (serverStatus === 'maintenance' ? 'đang bảo trì (Nov báo)'
      : serverStatus === 'healthy' ? 'đang hoạt động'
      : 'chưa kiểm tra được' + (err ? ' (' + err + ')' : raw ? ' (Nov báo: ' + raw + ')' : '')) +
    (hasKey ? '.' : ' · chưa có Nov AI API key nên chưa tạo giọng được.'),
    { serverStatus, hasKey });
}
function connNovGroup(id, label, groupData) {
  const servers = (groupData && groupData.servers) || [];
  const healthy = servers.filter((x) => x.status === 'healthy');
  const maint = servers.filter((x) => x.status === 'maintenance');
  const unknown = servers.filter((x) => x.status === 'unknown' || x.status === 'other');
  const status = !servers.length || unknown.length === servers.length ? 'unknown'
    : maint.length && !healthy.length ? 'error'
    : maint.length || unknown.length ? 'warning' : 'ok';
  return connRow(id, label, status,
    servers.length + ' model/server · ' + healthy.length + ' đang hoạt động' +
    (maint.length ? ' · đang bảo trì: ' + maint.map((x) => x.label).join(', ') : '') +
    (unknown.length ? ' · chưa kiểm tra được: ' + unknown.map((x) => x.label).join(', ') : '') +
    ' (trạng thái thật từ Nov, không tốn Credit).',
    { total: servers.length, healthy: healthy.length,
      maintenance: maint.map((x) => x.label), unknown: unknown.map((x) => x.label) });
}
async function fetchConnectionsStatus(force) {
  if (!force && connectionsStatusCache &&
      Date.now() - connectionsStatusCache.checkedAt < CONNECTIONS_STATUS_TTL_MS)
    return connectionsStatusCache;
  if (connectionsStatusInflight && !force) return connectionsStatusInflight;
  connectionsStatusInflight = (async () => {
    const checkedAt = Date.now();
    const [acc, gem, tg, kv, novBal, novVoice, motion, klinkai] = await Promise.all([
      connAccGiaRe(force).catch((e) => connRow('accgiare', '🔑 AccGiaRe (Muse)', 'unknown',
        'Chưa kiểm tra được AccGiaRe: ' + e.message)),
      connGemini().catch((e) => connRow('gemini', '✨ Gemini', 'unknown',
        'Chưa kiểm tra được Gemini: ' + e.message)),
      connTelegram().catch((e) => connRow('telegram', '📩 Telegram (WINREQ/sản phẩm win/Tuấn Kiệt)',
        'unknown', 'Chưa kiểm tra được Telegram: ' + e.message)),
      connKvdb().catch((e) => connRow('kvdb', '🌉 Cầu nối kvdb', 'unknown',
        'Chưa kiểm tra được cầu nối kvdb: ' + e.message)),
      connNovBalance().catch((e) => connRow('nov-balance', '💰 Nov AI — số dư Credit', 'unknown',
        'Chưa kiểm tra được số dư Nov: ' + e.message)),
      connNovVoice().catch((e) => connRow('nov-voice', '🎙️ Nov ElevenLabs (giọng đọc)', 'unknown',
        'Chưa kiểm tra được giọng Nov: ' + e.message)),
      fetchNovServerStatuses(!!force, 'motion').catch(() => ({ servers: [] })),
      getKlinkai().connectionRow().catch((e) => connRow('klinkai', '⚡ Klinkai Shop', 'unknown',
        'Chưa kiểm tra được Klinkai Shop: ' + e.message)),
    ]);
    const connections = [acc, gem, tg, kv, novBal, novVoice,
      connNovGroup('nov-motion', '🎬 Nov Motion (Kling + Muse Video)', motion), klinkai];
    connectionsStatusCache = { ok: true, version: VERSION, checkedAt,
      refreshSeconds: Math.round(CONNECTIONS_STATUS_TTL_MS / 1000), connections };
    return connectionsStatusCache;
  })();
  try { return await connectionsStatusInflight; }
  finally { connectionsStatusInflight = null; }
}
async function novUpload(buf, filename, mime, opts = {}) {
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mime || 'application/octet-stream' }), filename);
  const data = await novFetch('/account/ai/uploads', { method: 'POST', form, signal: opts.signal, timeoutMs: 180000 });
  const url = data.url || (data.data && data.data.url);
  if (!url) throw new Error('Nov AI tải file lên không trả link file. Thử lại nhé.');
  return url;
}
/* v2.0.14 (Huy chot 09:56 23/12/2026): form tung model sao chep dung cac
   phan Nov hien cho model do, cong dung that: moi truong gui dung tham so
   API (tra nov.ai.vn llms.txt + api-docs + GET /api/v1/models/<id>/servers
   ngay 23/12/2026, doi chieu 3 anh form SV59 Huy gui). Truong API khong
   nhan thi form khong hien, payload khong gui thua:
   SV58: prompt<=20000, image_urls<=10, video_urls<=5, audio_urls<=5
     (tong media<=10), aspect 6 khung, duration 4-30, upscale4k.
     Khong dau/cuoi khung rieng, khong ref_type/negative/style.
   SV59: prompt<=3800, image_url dau + last_frame_url cuoi, image_urls<=20
     (tong anh<=20), ref_type image/face/product, video_urls<=5 (20MB,
     >=4s, tong<=30s), audio_urls<=5 (30MB), negative<=1000, style<=500,
     aspect 6 khung, duration 3-30 cung gia, upscale4k. 135 Credit.
   SV47: mode t2v/i2v/ref/v2v/start-end/extend, prompt<=4000,
     image/last chi i2v/start-end, image_urls<=20 + audio_url chi ref,
     video_url chi v2v/extend, length 1-40 + style ai_generate/loop chi
     extend, duration 4-30 (tru v2v/extend), upscale4k. Dang bao tri.
   SV51: prompt<=4000, image_url dau, image_urls tong<=10, aspect 4 khung,
     co dinh 10s/720p/co tieng, upscale4k. Khong video/audio/cuoi/negative.
   SV18: prompt<=7600, image_urls<=20, resolution 720p/2k/4k-upscale,
     duration "4".."30", aspect 6 khung + auto, audio bool.
     Khong video/audio file/dau/cuoi/negative/style.
   Kling motion-2.6/3.0: image_url + video_url bat buoc, prompt tuy chon,
     upscale4k. Khong aspect/duration/negative/style rieng.
   So luong x1-x4 + them mo ta toi da 8 (giao dien Nov) khong co tham so
   API: app tao job rieng tung mo ta x so luong, gia nhan tuong ung. */
const NOV_PROMPT_LIMIT = { 'muse-video-7': 20000, 'muse-video-8': 3800,
  'muse-video-2': 4000, 'muse-video-pro': 4000, 'muse-video-2-2': 7600 };
function novPayload(task, imageUrl, videoUrl, imageUrls, extra) {
  const model = NOV_MODELS.includes(task.novModel) ? task.novModel : NOV_MODEL;
  const upscale4k = ['goc', '2k', '4k'].includes(task.novUpscale) ? task.novUpscale : 'goc';
  const info = novMuseInfo(model);
  const ex = extra || {};
  const form = task.novForm || {};
  if (info) {
    const legacyImgs = (Array.isArray(imageUrls) && imageUrls.length ? imageUrls : [imageUrl]).filter(Boolean);
    const refImgs = (Array.isArray(ex.refImageUrls) ? ex.refImageUrls : legacyImgs).filter(Boolean);
    const refVids = (Array.isArray(ex.refVideoUrls) ? ex.refVideoUrls : (videoUrl ? [videoUrl] : [])).filter(Boolean);
    const refAuds = (Array.isArray(ex.refAudioUrls) ? ex.refAudioUrls : []).filter(Boolean);
    const firstUrl = ex.firstFrameUrl || '';
    const lastUrl = ex.lastFrameUrl || '';
    const aspectAll = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'];
    const aspect = aspectAll.includes(task.aspect) ? task.aspect : '9:16';
    const duration = Math.max(info.durMin, Math.min(info.durMax, Math.round(Number(task.duration) || 10)));
    const limit = NOV_PROMPT_LIMIT[model] || 3800;
    const refs = [];
    const imgCount = model === 'muse-video-8' || model === 'muse-video-pro'
      ? refImgs.length + (firstUrl ? 1 : 0) + (lastUrl ? 1 : 0) : refImgs.length;
    if (imgCount) refs.push('@Ảnh 1 là nhân vật chính, giữ đúng khuôn mặt/trang phục/background của @Ảnh 1' +
      (imgCount > 1 ? '; các @Ảnh tiếp theo là tham chiếu trang phục/sản phẩm phải giữ đúng' : ''));
    if (refVids.length) refs.push('@Video 1 là video mẫu: chỉ lấy chuyển động cơ thể, nhịp và góc máy từ @Video 1, kết thúc nhìn thẳng camera');
    if (refAuds.length) refs.push('@Âm thanh 1 là âm thanh tham chiếu: dùng đúng nhịp/giọng/nhạc của @Âm thanh 1');
    if (!refVids.length && model !== 'muse-video-2') refs.push('Nhân vật chuyển động tự nhiên theo mô tả, kết thúc nhìn thẳng camera');
    const prompt = ((refs.length ? refs.join('. ') + '.\n' : '') +
      withMotionLockedPrompt(task.note, Math.max(200, limit - 700))).slice(0, limit);
    if (model === 'muse-video-7') return { model, server: 'sv58', prompt,
      ...(refImgs.length ? { image_urls: refImgs.slice(0, 10) } : {}),
      ...(refVids.length ? { video_urls: refVids.slice(0, 5) } : {}),
      ...(refAuds.length ? { audio_urls: refAuds.slice(0, 5) } : {}),
      aspect_ratio: aspect, duration, upscale4k };
    if (model === 'muse-video-8') return { model, server: 'sv59', prompt,
      ...(firstUrl ? { image_url: firstUrl } : {}),
      ...(lastUrl ? { last_frame_url: lastUrl } : {}),
      ...(refImgs.length ? { image_urls: refImgs.slice(0, 20),
        ref_type: ['image', 'face', 'product'].includes(form.refType) ? form.refType : 'face' } : {}),
      ...(refVids.length ? { video_urls: refVids.slice(0, 5) } : {}),
      ...(refAuds.length ? { audio_urls: refAuds.slice(0, 5) } : {}),
      ...(String(form.negativePrompt || '').trim() ? { negative_prompt: String(form.negativePrompt).trim().slice(0, 1000) } : {}),
      ...(String(form.styleText || '').trim() ? { style: String(form.styleText).trim().slice(0, 500) } : {}),
      aspect_ratio: aspect, duration, upscale4k };
    if (model === 'muse-video-pro') {
      const first = firstUrl || refImgs[0] || '';
      const rest = (firstUrl ? refImgs : refImgs.slice(1)).slice(0, 9);
      return { model, server: 'sv51', prompt, ...(first ? { image_url: first } : {}),
        ...(rest.length ? { image_urls: rest } : {}),
        aspect_ratio: ['9:16', '16:9', '1:1', '4:3'].includes(aspect) ? aspect : '9:16', upscale4k };
    }
    if (model === 'muse-video-2-2') return { model, server: 'sv18', prompt,
      ...(refImgs.length ? { image_urls: refImgs.slice(0, 20) } : {}),
      resolution: upscale4k === '2k' ? '2k-upscale' : upscale4k === '4k' ? '4k-upscale' : '720p',
      duration: String(duration),
      aspect_ratio: [...aspectAll, 'auto'].includes(task.aspect) ? task.aspect : '9:16',
      audio: form.audioEnabled !== false };
    // SV47: 6 che do rieng, chi gui truong che do do nhan
    const mode = ['t2v', 'i2v', 'ref', 'v2v', 'start-end', 'extend'].includes(task.novMuseMode)
      ? task.novMuseMode : 'ref';
    const aspect47 = mode === 'v2v'
      ? (['9:16', '16:9', '1:1'].includes(task.aspect) ? task.aspect : '9:16')
      : ([...aspectAll, 'auto'].includes(task.aspect) ? task.aspect : '9:16');
    const base47 = { model, server: 'sv47', mode, prompt, aspect_ratio: aspect47, upscale4k };
    if (mode === 't2v') return { ...base47, duration };
    if (mode === 'i2v') return { ...base47, ...(firstUrl || refImgs[0] ? { image_url: firstUrl || refImgs[0] } : {}), duration };
    if (mode === 'start-end') return { ...base47,
      ...(firstUrl || refImgs[0] ? { image_url: firstUrl || refImgs[0] } : {}),
      ...(lastUrl ? { last_frame_url: lastUrl } : {}), duration };
    if (mode === 'ref') return { ...base47,
      ...(refImgs.length ? { image_urls: refImgs.slice(0, 20) } : {}),
      ...(refAuds.length ? { audio_url: refAuds[0] } : {}), duration };
    if (mode === 'v2v') return { ...base47, ...(refVids[0] ? { video_url: refVids[0] } : {}) };
    return { ...base47, ...(refVids[0] ? { video_url: refVids[0] } : {}),
      length: Math.max(1, Math.min(40, Math.round(Number(form.extendLength) || 5))),
      style: ['ai_generate', 'loop'].includes(form.extendStyle) ? form.extendStyle : 'ai_generate' };
  }
  return { model, server: 'sv1', image_url: imageUrl, video_url: videoUrl,
    prompt: withMotionLockedPrompt(task.note, 2000), upscale4k };
}
async function novEstimate(task, imageUrl, videoUrl, opts = {}) {
  const data = await novFetch('/v1/generations/estimate', { method: 'POST', signal: opts.signal,
    json: novPayload(task || {}, imageUrl, videoUrl, opts.imageUrls, opts.novExtra) });
  return { costCredit: Number(data.cost) > 0 ? Number(data.cost) : novModelCost(task && task.novModel), raw: data };
}
async function testNov(apiKey) {
  // Estimate khong tru tien: kiem tra key + gia motion-2.6.
  const data = await novFetch('/v1/generations/estimate', { method: 'POST', apiKey,
    json: { model: NOV_MODEL, server: 'sv1',
      image_url: 'https://example.com/character.jpg', video_url: 'https://example.com/motion.mp4',
      upscale4k: 'goc' } });
  const bal = await refreshNovBalance(apiKey).catch(() => null);
  return { model: NOV_MODEL, costCredit: Number(data.cost) > 0 ? Number(data.cost) : NOV_COST_CREDIT,
    balanceCredit: bal ? bal.balanceCredit : null, balanceAt: bal ? bal.balanceAt : null };
}

/* ----- v1.9.9 Nov AI ElevenLabs voice: 40 Credit/1.000 ky tu ----- */
function novVoiceEstimateCredit(text) {
  return Math.max(1, Math.ceil(String(text || '').length * NOV_VOICE_COST_PER_1000 / 1000));
}
function novVoicePayload(body) {
  const text = String((body && (body.input || body.text)) || '').trim();
  if (!text) { const e = new Error('Chưa có chữ để tạo giọng đọc.'); e.httpStatus = 400; throw e; }
  if (text.length > 5000) { const e = new Error('Giọng Nov ElevenLabs tối đa 5.000 ký tự mỗi lượt.'); e.httpStatus = 400; throw e; }
  let voice = String((body && body.voice) || NOV_VOICE_DEFAULT).trim();
  if (voice.startsWith('nov:')) voice = voice.slice(4);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(voice)) { const e = new Error('Mã giọng Nov không hợp lệ (chỉ chữ/số/-/_).'); e.httpStatus = 400; throw e; }
  const language = NOV_VOICE_LANGS.includes(body && body.language) ? body.language : 'vi';
  let variant = String((body && (body.model_variant || body.variant)) || 'auto');
  if (variant === 'turbo') variant = 'turbo-2-5';
  if (!NOV_VOICE_VARIANTS.includes(variant)) variant = 'auto';
  const speed = Math.max(0.5, Math.min(2, Number(body && body.speed) || 1));
  return { model: NOV_VOICE_MODEL, server: 'sv25', voice, text, language,
    model_variant: variant, speed, advanced: false };
}
async function novVoiceEstimate(body) {
  const payload = novVoicePayload(body);
  const local = novVoiceEstimateCredit(payload.text);
  let costCredit = local, confirmed = false;
  try {
    const data = await novFetch('/v1/generations/estimate', { method: 'POST', json: payload });
    if (Number(data.cost) > 0) { costCredit = Number(data.cost); confirmed = true; }
  } catch (e) { if (e.code === 'NO_KEY') throw e; }
  const st = (readSettings().nov || {});
  return { ok: true, provider: 'nov', model: NOV_VOICE_MODEL, voice: payload.voice,
    language: payload.language, variant: payload.model_variant, chars: payload.text.length,
    costCredit, estimateConfirmed: confirmed, balanceCredit: st.balanceCredit ?? null,
    balanceAt: st.balanceAt || null,
    text: payload.text.length.toLocaleString('vi-VN') + ' ký tự · khoảng ' + costCredit +
      ' Credit Nov AI (40 Credit/1.000 ký tự)' +
      (st.balanceCredit !== null && st.balanceCredit !== undefined
        ? ' · số dư hiện tại ' + st.balanceCredit + ' Credit' : ' · số dư chưa rõ') };
}
async function generateNovVoice(body, job, opts = {}) {
  const payload = novVoicePayload(body);
  const est = await novVoiceEstimate(body);
  if (!(body && body.confirmCost)) {
    const e = new Error('Cần xác nhận chi phí giọng Nov ElevenLabs: ' + est.text + '.');
    e.httpStatus = 409; e.needConfirmCost = true; e.estimate = est; throw e;
  }
  if (job) job.statusText = 'Đang tạo giọng Nov ElevenLabs (' + est.chars + ' ký tự, khoảng ' + est.costCredit + ' Credit)…';
  const idem = 'vpai-nov-voice-' + crypto.createHash('sha256')
    .update(JSON.stringify(payload)).digest('hex').slice(0, 32);
  const gen = await novFetch('/v1/generations', { method: 'POST', idempotencyKey: idem, json: payload });
  const genId = gen.id || (gen.data && gen.data.id);
  if (!genId) throw new Error('Nov AI không trả mã job giọng đọc. Kiểm tra số dư Credit rồi thử lại.');
  if (job) { job.providerJobId = String(genId); job.providerSource = 'nov'; }
  let costCredit = Number(gen.cost) > 0 ? Number(gen.cost) : est.costCredit;
  const started = Date.now();
  for (;;) {
    const g = await novFetch('/v1/generations/' + encodeURIComponent(genId));
    const st = String(g.status || '').toLowerCase();
    if (Number(g.cost) > 0) costCredit = Number(g.cost);
    if (job && Number(g.progress) >= 0) job.pct = Math.max(job.pct || 3, Math.min(98, Number(g.progress)));
    if (st === 'succeeded') {
      const files = (g.output && g.output.files) || [];
      const url = files[0] && files[0].url;
      if (!url) throw new Error('Nov AI báo xong nhưng không có link audio kết quả.');
      const dl = await downloadMediaBuffer(url, 'audio');
      const saved = opts.skipSave ? null : saveResultFile(dl.buf, { kind: 'audio', title: 'giong-nov-elevenlabs-' + payload.voice, ext: '.mp3' });
      refreshNovBalance().catch(() => {});
      return { buffer: dl.buf, contentType: /audio/i.test(dl.contentType) ? dl.contentType : 'audio/mpeg',
        provider: 'Nov AI ElevenLabs', model: NOV_VOICE_MODEL, voice: payload.voice,
        chars: payload.text.length, costCredit, providerJobId: String(genId),
        filePath: saved ? saved.rel.split(path.sep).join('/') : '' };
    }
    if (st === 'failed' || st === 'cancelled') {
      refreshNovBalance().catch(() => {});
      throw new Error('Nov AI tạo giọng ' + (st === 'cancelled' ? 'bị hủy' : 'thất bại') +
        (g.error ? ': ' + String(g.error).slice(0, 400) : '') +
        (g.refunded ? ' — Credit đã được hoàn lại ví Nov AI.' : ' — kiểm tra ví Nov AI xem Credit đã hoàn chưa.'));
    }
    if (Date.now() - started > MEDIA_TIMEOUT_MS) throw new Error('Nov AI tạo giọng quá lâu, thử lại sau nhé (mã job ' + genId + ').');
    await sleep(Math.max(1000, MEDIA_POLL_MS));
  }
}

/* ----- v1.9.9 Shorts 3D voice picker + preview + narration ----- */
function cleanShortsVoice(raw) {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const provider = v.provider === 'nov' ? 'nov' : 'accgiare';
  const accVoice = SHORTS_ACC_VOICES.some((x) => x.id === v.accVoice) ? v.accVoice : 'nam-tram';
  let novVoice = String(v.novVoice || NOV_VOICE_DEFAULT).trim().replace(/^nov:/, '');
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(novVoice)) novVoice = NOV_VOICE_DEFAULT;
  const custom = String(v.custom || '').trim().slice(0, 64);
  let variant = String(v.variant || 'auto'); if (variant === 'turbo') variant = 'turbo-2-5';
  if (!NOV_VOICE_VARIANTS.includes(variant)) variant = 'auto';
  return { provider, accVoice, novVoice, custom: /^[A-Za-z0-9_-]{4,64}$/.test(custom) ? custom : '',
    variant, autoSpendNov: v.autoSpendNov === true };
}
function shortsVoiceId(sel) { const v = cleanShortsVoice(sel); return v.custom || v.novVoice; }
function shortsVoiceLabel(sel) {
  const v = cleanShortsVoice(sel);
  if (v.provider === 'nov') {
    const i = NOV_VOICE_IDS.indexOf(shortsVoiceId(v));
    return 'Nov AI ElevenLabs · ' + (i >= 0 ? 'Giọng ' + String(i + 1).padStart(2, '0') : 'mã riêng') +
      ' (' + shortsVoiceId(v) + ') · biến thể ' + v.variant + ' · tiếng Việt';
  }
  const a = SHORTS_ACC_VOICES.find((x) => x.id === v.accVoice) || SHORTS_ACC_VOICES[0];
  return 'Muse AccGiaRe · ' + a.label + ', tốc độ bình thường';
}
function narrationTextFromScript(script) {
  const lines = String(script || '').split(/\n+/).map((x) => x.trim()).filter(Boolean)
    .filter((x) => !/^(tiêu đề|hook|thời lượng|giọng|khung hình|chủ đề|hướng triển khai|ghi chú|phong cách|skill|thể loại)\s*:/i.test(x))
    .map((x) => x.replace(/^\[[^\]]*\]\s*/, '').replace(/^beat\s*\d+\s*[:.-]\s*/i, '')
      .replace(/^\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?\s*[:.-]?\s*/, '')
      .replace(/^(lời thoại|thoại|voice|narration|nội dung kể)\s*:\s*/i, '').trim())
    .filter(Boolean);
  return lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 20000);
}
function shortsNarrationEstimate(script) {
  const text = narrationTextFromScript(script);
  return { text, chars: text.length, costCredit: text ? novVoiceEstimateCredit(text) : 0 };
}
async function generateShortsNarration(script, sel) {
  const v = cleanShortsVoice(sel);
  const text = narrationTextFromScript(script);
  if (!text) throw new Error('Kịch bản chưa có lời đọc để tạo giọng Nov.');
  const chunks = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + 4500);
    if (end < text.length) { const cut = text.lastIndexOf('. ', end); if (cut > i + 1000) end = cut + 1; }
    chunks.push(text.slice(i, end).trim()); i = end;
  }
  const bufs = []; let costCredit = 0;
  for (const chunk of chunks) {
    const out = await generateNovVoice({ input: chunk, voice: shortsVoiceId(v),
      language: 'vi', variant: v.variant, confirmCost: true }, null, { skipSave: true });
    bufs.push(out.buffer); costCredit += Number(out.costCredit) || novVoiceEstimateCredit(chunk);
  }
  return { buffer: Buffer.concat(bufs), chars: text.length, costCredit,
    voice: shortsVoiceId(v), variant: v.variant, chunks: chunks.length };
}
/* v2.0.31 (Huy bao 25/12/2026): goi SHORTS-QLCBD dong dau giong Nov luc
   viet, Huy doi sang AccGiaRe sau do ma app van bat xac nhan Credit Nov.
   Tu nay lua chon giong HIEN TAI thang goi cu: doi giong la cac goi dang
   cho duyet cap nhat theo, duyet tao dung dung nha cung cap dang chon. */
async function generateAccShortsNarration(script, sel) {
  const v = cleanShortsVoice(sel);
  const acc = SHORTS_ACC_VOICES.find((x) => x.id === v.accVoice) || SHORTS_ACC_VOICES[0];
  if (acc.id === 'giang') throw Object.assign(new Error(
    'Giọng Giang (ancavn) trừ credit theo ký tự và chưa tạo tự động trong app được. ' +
    'Huy chọn Nam trầm/Nữ thanh AccGiaRe hoặc Nov ElevenLabs rồi bấm Duyệt lại nhé.'),
    { status: 409 });
  const text = narrationTextFromScript(script);
  if (!text) throw new Error('Kịch bản chưa có lời đọc để tạo giọng AccGiaRe.');
  const chunks = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + 1800);
    if (end < text.length) { const cut = text.lastIndexOf('. ', end); if (cut > i + 600) end = cut + 1; }
    chunks.push(text.slice(i, end).trim()); i = end;
  }
  const bufs = [];
  for (const chunk of chunks) {
    const out = await openReelAiSpeech({ input: chunk, voice: acc.voice });
    if (!out || !out.buffer || !out.buffer.length)
      throw new Error('AccGiaRe TTS không trả file giọng đọc cho một đoạn lời.');
    bufs.push(out.buffer);
  }
  return { buffer: Buffer.concat(bufs), chars: text.length, voice: acc.voice,
    accVoice: acc.id, chunks: chunks.length };
}
function applyShortsVoiceToPending(sel) {
  const v = cleanShortsVoice(sel);
  const label = shortsVoiceLabel(v);
  let touched = 0;
  try {
    const d = readShorts(); let changed = false;
    const fixRec = (x, isDaily) => {
      if (!x || ['done', 'cancelled', 'approved'].includes(String(x.status || ''))) return;
      const prov = x.narrationAudio && x.narrationAudio.provider;
      if (prov && prov !== v.provider) { x.narrationAudio = null; x.narrationFile = ''; }
      x.voiceSelection = v;
      if (isDaily) x.voiceLabel = label; else x.voice = label;
      x.voiceStatus = x.narrationFile ? 'ready'
        : (v.provider === 'nov' ? 'pending-approval' : 'accgiare');
      changed = true; touched++;
    };
    (d.daily || []).forEach((x) => fixRec(x, true));
    (d.jobs || []).forEach((x) => fixRec(x, false));
    if (changed) writeShorts(d);
  } catch (_) {}
  try {
    const d = readRenderGpu(); let changed = false;
    (d.jobs || []).forEach((j) => {
      if (!['awaiting-cost-approval', 'api-error', 'failed'].includes(String(j.status || ''))) return;
      const prov = j.narrationAudio && j.narrationAudio.provider;
      if (prov && prov !== v.provider) {
        j.narrationAudio = null; j.narrationFile = '';
        if (j.audio) { delete j.audio.voice; delete j.audio.mixed; }
      }
      j.voiceSelection = v; j.voice = label;
      j.voiceStatus = (j.audio && (j.audio.voice || j.audio.mixed)) ? 'ready'
        : (v.provider === 'nov' ? 'pending-approval' : 'accgiare');
      j.updatedAt = Date.now(); changed = true; touched++;
    });
    if (changed) writeRenderGpu(d);
  } catch (_) {}
  return touched;
}
function voicePreviewDir() { return path.join(path.dirname(DATA_FILE), 'voice-previews'); }
function voicePreviewFile(voice, variant) {
  const key = crypto.createHash('sha256').update(voice + '|' + variant + '|' + SHORTS_VOICE_SAMPLE).digest('hex').slice(0, 16);
  return path.join(voicePreviewDir(), 'nov-' + voice.replace(/[^A-Za-z0-9_-]/g, '') + '-' + variant + '-' + key + '.mp3');
}
function cachedVoicePreviews() {
  try { return fs.readdirSync(voicePreviewDir()).filter((f) => f.endsWith('.mp3'))
    .map((f) => { const m = f.match(/^nov-(.+)-(auto|v4|v3|multilingual-v2|turbo-2-5|turbo-2)-[0-9a-f]{16}\.mp3$/);
      return m ? m[1] + '|' + m[2] : null; }).filter(Boolean); } catch (_) { return []; }
}
async function shortsVoicePreview(body) {
  const v = cleanShortsVoice({ provider: 'nov', novVoice: body && body.voice,
    custom: body && body.custom, variant: body && body.variant });
  const voice = shortsVoiceId(v);
  const file = voicePreviewFile(voice, v.variant);
  const chars = SHORTS_VOICE_SAMPLE.length;
  const costCredit = novVoiceEstimateCredit(SHORTS_VOICE_SAMPLE);
  const bal = (readSettings().nov || {}).balanceCredit ?? null;
  if (fs.existsSync(file) && fs.statSync(file).size > 100) {
    return { ok: true, cached: true, costCredit: 0, sampleCostCredit: costCredit, chars,
      sample: SHORTS_VOICE_SAMPLE, voice, variant: v.variant, balanceCredit: bal,
      audioDataUrl: 'data:audio/mpeg;base64,' + fs.readFileSync(file).toString('base64'),
      message: '▶ Đang phát bản nghe thử đã lưu — không trừ Credit thêm.' };
  }
  if (!(body && body.confirmCost)) {
    const e = new Error('Nghe thử giọng Nov ElevenLabs: câu mẫu ' + chars + ' ký tự, khoảng ' +
      costCredit + ' Credit (40 Credit/1.000 ký tự)' +
      (bal !== null ? ', số dư hiện tại ' + bal + ' Credit' : ', số dư chưa rõ') +
      '. Nghe lại giọng này sau đó miễn phí nhờ bản lưu.');
    e.httpStatus = 409; e.needConfirmCost = true;
    e.estimate = { chars, costCredit, balanceCredit: bal, sample: SHORTS_VOICE_SAMPLE, voice, variant: v.variant };
    throw e;
  }
  const out = await generateNovVoice({ input: SHORTS_VOICE_SAMPLE, voice,
    language: 'vi', variant: v.variant, confirmCost: true }, null, { skipSave: true });
  fs.mkdirSync(voicePreviewDir(), { recursive: true });
  fs.writeFileSync(file + '.tmp', out.buffer); fs.renameSync(file + '.tmp', file);
  return { ok: true, cached: false, costCredit: out.costCredit, sampleCostCredit: costCredit, chars,
    sample: SHORTS_VOICE_SAMPLE, voice, variant: v.variant,
    balanceCredit: (readSettings().nov || {}).balanceCredit ?? null,
    audioDataUrl: 'data:audio/mpeg;base64,' + out.buffer.toString('base64'),
    message: '▶ Đã tạo nghe thử (khoảng ' + out.costCredit + ' Credit) và lưu lại — nghe lại miễn phí.' };
}

function fmtClockSec(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  const mm = String(m).padStart(2, '0'), ss = String(x).padStart(2, '0');
  return h ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}
function novProgressText(task, info) {
  const pct = info && Number(info.progress) > 0 ? Math.min(99, Math.round(Number(info.progress))) : 0;
  const elapsed = info && Number(info.elapsedSec) > 0 ? Math.round(Number(info.elapsedSec)) : 0;
  let eta = ' · dự kiến: đang ước tính…';
  if (pct >= 5 && elapsed >= 10) {
    const remain = Math.max(1, Math.round(elapsed * (100 - pct) / pct));
    const finish = new Date(Date.now() + remain * 1000);
    eta = ' · dự kiến còn ~' + fmtClockSec(remain) + ' · xong khoảng ' +
      finish.toLocaleTimeString('vi-VN', { hour12: false });
  }
  return '🎬 ' + novModelLabel(task.novModel) + ' đang tạo video' + (pct ? ' ' + pct + '%' : '') +
    ' · ⏱ đã chạy ' + fmtClockSec(elapsed) + eta + '…';
}
async function generateNovMotion(task, opts = {}) {
  const onStatus = opts.onStatus || (() => {});
  let genId = opts.resumeJobId || null;
  let costCredit = null;
  if (!genId) {
    const form = task.novForm || {};
    const muse = !!novMuseInfo(task.novModel);
    const mode47 = task.novModel === 'muse-video-2' ? (task.novMuseMode || 'ref') : '';
    const outfitId = task.outfitUploadId || null;
    const firstId = form.firstFrameUploadId || task.refUploadId || null;
    const lastId = form.lastFrameUploadId || null;
    let refImageIds = Array.isArray(form.refImageUploadIds) ? [...form.refImageUploadIds] : [];
    if (!refImageIds.length && muse && !['muse-video-8', 'muse-video-pro'].includes(task.novModel) &&
        !['t2v', 'v2v', 'extend', 'i2v', 'start-end'].includes(mode47)) {
      refImageIds = [...(task.refUploadIds || [])];
    } else if (outfitId && !refImageIds.includes(outfitId) &&
        !['t2v', 'v2v', 'extend'].includes(mode47)) {
      refImageIds.push(outfitId);
    }
    let refVideoIds = Array.isArray(form.refVideoUploadIds) ? [...form.refVideoUploadIds] : [];
    if (!refVideoIds.length && task.refVideoUploadId) refVideoIds = [task.refVideoUploadId];
    const refAudioIds = Array.isArray(form.refAudioUploadIds) ? [...form.refAudioUploadIds] : [];
    const needFirst = !muse || task.novModel === 'muse-video-8' || task.novModel === 'muse-video-pro' ||
      ['i2v', 'start-end'].includes(mode47);
    const needLast = task.novModel === 'muse-video-8' || mode47 === 'start-end';
    const needRefImgs = muse && !['t2v', 'v2v', 'extend'].includes(mode47);
    const needRefVids = !muse || ['muse-video-7', 'muse-video-8'].includes(task.novModel) ||
      ['v2v', 'extend'].includes(mode47);
    const needRefAuds = ['muse-video-7', 'muse-video-8'].includes(task.novModel) || mode47 === 'ref';
    onStatus('uploading', {});
    const upOne = async (id, prefix) => {
      const f = readUploadAny(id);
      if (!f) throw new Error('File tham chiếu của cột Motion không còn trên máy (' + prefix + '). Thêm lại file rồi tạo lại nhé.');
      return novUpload(f.buf, prefix + path.extname(String(id || '.bin')), f.mime, opts);
    };
    const upList = async (ids, prefix) => {
      const urls = [];
      for (const id of ids) urls.push(await upOne(id, prefix + (urls.length + 1)));
      return urls;
    };
    const firstFrameUrl = needFirst && firstId ? await upOne(firstId, 'first-frame') : '';
    const lastFrameUrl = needLast && lastId ? await upOne(lastId, 'last-frame') : '';
    const refImageUrls = needRefImgs ? await upList(refImageIds, 'ref-image') : [];
    let refVideoUrls = needRefVids ? await upList(refVideoIds, 'ref-video') : [];
    if (needRefVids && !refVideoUrls.length && task.tiktokUrl) refVideoUrls = [task.tiktokUrl];
    const refAudioUrls = needRefAuds ? await upList(refAudioIds.slice(0, mode47 === 'ref' ? 1 : 5), 'ref-audio') : [];
    const imageUrl = firstFrameUrl || refImageUrls[0] || '';
    const videoUrl = refVideoUrls[0] || '';
    const imageUrls = refImageUrls.length ? refImageUrls : (imageUrl ? [imageUrl] : []);
    const novExtra = { firstFrameUrl, lastFrameUrl, refImageUrls, refVideoUrls, refAudioUrls };
    let est = null;
    try { est = await novEstimate(task, imageUrl, videoUrl, { ...opts, imageUrls, novExtra }); }
    catch (e) {
      if (muse) {
        throw new Error('Nov AI chưa nhận báo giá ' + novModelLabel(task.novModel) + ' nên app dừng trước khi tạo, chưa trừ Credit. Chi tiết: ' + e.message);
      }
    }
    if (est) {
      costCredit = est.costCredit;
      const confirmed = Number(task.novConfirmedCost) > 0 ? Number(task.novConfirmedCost) : novModelCost(task.novModel);
      if (muse && est.costCredit > confirmed) {
        try { updateMotionColumnForTask(task, { novAcceptedCost: est.costCredit }); } catch (_) {}
        throw new Error('Nov AI báo giá ' + novModelLabel(task.novModel) + ' là ' + est.costCredit + ' Credit/video, khác giá ' + confirmed +
          ' Credit đã xác nhận nên app dừng trước khi tạo, chưa trừ Credit. Bấm Tạo lại và xác nhận giá ' + est.costCredit + ' Credit nếu bạn đồng ý.');
      }
    }
    onStatus('submitting', { costCredit });
    const idem = 'vpai-nov-' + task.id + '-' + crypto.createHash('sha256')
      .update(String(task.id) + '|' + imageUrl + '|' + videoUrl + '|' +
        JSON.stringify(novExtra) + '|' + String(task.note || '')).digest('hex').slice(0, 24);
    const gen = await novFetch('/v1/generations', { method: 'POST', signal: opts.signal,
      idempotencyKey: idem, json: novPayload(task, imageUrl, videoUrl, imageUrls, novExtra) });
    genId = gen.id || (gen.data && gen.data.id);
    if (!genId) throw new Error('Nov AI không trả mã job. Kiểm tra số dư Credit trên nov.ai.vn rồi thử lại.');
    if (Number(gen.cost) > 0) costCredit = Number(gen.cost);
    if (opts.onJobCreated) opts.onJobCreated(String(genId));
  }
  const started = Date.now();
  for (;;) {
    if (opts.signal && opts.signal.aborted) { const e = new Error('Đã hủy'); e.code = 'CANCELLED'; throw e; }
    const gen = await novFetch('/v1/generations/' + encodeURIComponent(genId), { signal: opts.signal });
    const st = String(gen.status || '').toLowerCase();
    if (Number(gen.cost) > 0) costCredit = Number(gen.cost);
    onStatus(st || 'processing', { progress: Number(gen.progress) >= 0 ? Number(gen.progress) : null,
      elapsedSec: Math.round((Date.now() - started) / 1000), costCredit });
    if (st === 'succeeded') {
      const files = (gen.output && gen.output.files) || [];
      const url = files[0] && files[0].url;
      if (!url) throw new Error('Nov AI báo xong nhưng không có link video kết quả. Bấm Thử lại để hỏi lại đúng job.');
      return { url, model: NOV_MODELS.includes(task.novModel) ? task.novModel : NOV_MODEL, providerJobId: String(genId), costCredit,
        chargeState: 'charged', chargeText: 'Đã trừ ' + (costCredit || novModelCost(task.novModel)) + ' Credit Nov AI cho video này.',
        estimatedCostB: null, balanceBeforeB: null, balanceAfterB: null,
        providerAttempt: null, providerIdempotencyKey: null, providerKeyId: null, providerSubmitAttempts: 1 };
    }
    if (st === 'failed' || st === 'cancelled') {
      const e = new Error('Nov AI tạo video ' + (st === 'cancelled' ? 'bị hủy' : 'thất bại') +
        (gen.error ? ': ' + String(gen.error).slice(0, 400) : '') +
        (gen.refunded ? ' — Credit đã được hoàn lại ví Nov AI.' : ' — kiểm tra ví Nov AI xem Credit đã hoàn chưa.'));
      e.providerFailed = true; e.providerStatus = st; e.chargeState = gen.refunded ? 'refunded' : 'unknown';
      e.chargeText = gen.refunded ? 'Nov AI đã hoàn Credit cho lượt lỗi này.' : 'Chưa rõ Nov AI đã hoàn Credit chưa — kiểm tra ví trên nov.ai.vn.';
      throw e;
    }
    if (Date.now() - started > MEDIA_TIMEOUT_MS) {
      throw new Error('Nov AI xử lý quá lâu (>' + Math.round(MEDIA_TIMEOUT_MS / 60000) + ' phút). Bấm Thử lại để hỏi tiếp đúng job cũ, không tạo/trừ trùng.');
    }
    await sleep(Math.max(1000, MEDIA_POLL_MS));
  }
}

async function runMediaJob(job, controller, task, member) {
  const kind = task.kind;
  // Quy tắc cứng giữ nguyên: Muse của huy 1/thay mẫu luôn AccGiaRe.
  // Job đã có mã phía nhà cung cấp thì poll tiếp đúng bên đã tạo (providerSource;
  // job cũ không có trường này là AccGiaRe). Việc cũ từng chọn nhà cung cấp
  // đã gỡ: chưa có mã job thì quay về mặc định Muse (AccGiaRe); đã có mã job
  // của bên cũ thì dừng rõ ràng, không gửi mã đó sang AccGiaRe và không tự
  // tạo lượt mới tốn phí — Huy bấm Thử lại sẽ qua cổng xác nhận chi phí.
  if (task.providerJobId && task.providerSource && !['gemini', 'muse', 'nov'].includes(task.providerSource)) {
    updateTask(job.taskId, {
      status: 'doing', runState: 'error', providerJobId: null, providerSource: null,
      mediaSource: 'muse', providerStatus: 'error', providerUpdatedAt: Date.now(),
      runFinishedAt: Date.now(),
      error: 'Nhà cung cấp của lượt tạo cũ đã bị gỡ khỏi app nên không kiểm tra tiếp được job cũ. ' +
        'App không tự tạo lượt mới để tránh tốn phí ngoài ý muốn — Huy bấm Thử lại để tạo bằng Muse (AccGiaRe).',
      mediaStatus: '⚠️ Lượt tạo cũ thuộc nhà cung cấp đã gỡ — bấm Thử lại để tạo bằng Muse (AccGiaRe).',
    });
    return;
  }
  const source = (task.assignee === 'muse-cua-huy-1' || task.origin === 'replace' || task.replaceJobId)
    ? 'muse'
    : (task.providerJobId && ['gemini', 'muse', 'nov'].includes(task.providerSource)) ? task.providerSource
    : task.providerJobId ? 'muse'
    : (kind === 'video' && task.mediaSource === 'nov') ? 'nov'
    : kind === 'video' ? 'muse'
    : (['gemini', 'muse'].includes(task.mediaSource) ? task.mediaSource : 'muse');
  const sourceLabel = source === 'gemini' ? 'Gemini' : source === 'nov' ? 'Nov AI' : 'Muse (AccGiaRe)';
  const modelName = source === 'gemini' ? GEMINI_IMAGE_MODEL
    : source === 'nov' ? (NOV_MODELS.includes(task.novModel) ? task.novModel : NOV_MODEL)
    : (kind === 'video' ? 'muse-video' : 'muse-image');
  const fail = (message, clearJob, err) => {
    const cur = readTasks().find((t) => t.id === job.taskId);
    if (!cur) return;
    const attempts = [...(cur.attempts || []),
      { at: Date.now(), provider: source, model: modelName, status: 'error', result: '', error: message, feedback: job.feedback || '', mediaId: null }].slice(-20);
    updateTask(job.taskId, {
      status: 'doing', runState: 'error', error: message, attempts,
      mediaStatus: '⚠️ Lỗi: ' + String(message).slice(0, 180),
      providerStatus: (err && err.providerStatus) || (clearJob ? 'failed' : 'error'),
      providerErrorCode: (err && err.code) || null,
      providerHttpStatus: (err && err.httpStatus) || null,
      uncertainCreate: !!(err && err.uncertainCreate),
      safeNewAttempt: !!(err && err.safeNewAttempt),
      chargeState: (err && err.chargeState) || cur.chargeState || null,
      chargeText: (err && err.chargeText) || cur.chargeText || '',
      estimatedCostB: (err && err.estimatedCostB !== undefined) ? err.estimatedCostB : (cur.estimatedCostB ?? null),
      providerSource: source,
      balanceBeforeB: (err && err.balanceBeforeB !== undefined) ? err.balanceBeforeB : (cur.balanceBeforeB ?? null),
      balanceAfterB: (err && err.balanceAfterB !== undefined) ? err.balanceAfterB : (cur.balanceAfterB ?? null),
      providerAttempt: (err && err.providerAttempt !== undefined) ? err.providerAttempt : cur.providerAttempt,
      providerIdempotencyKey: (err && err.providerIdempotencyKey) || cur.providerIdempotencyKey || null,
      providerKeyId: (err && err.providerKeyId) || cur.providerKeyId || null,
      providerSubmitAttempts: (err && err.providerSubmitAttempts !== undefined) ? err.providerSubmitAttempts : (cur.providerSubmitAttempts || 0),
      runFinishedAt: Date.now(), providerUpdatedAt: Date.now(),
      providerError: message,
      uncertainSince: (err && err.uncertainCreate)
        ? (cur.uncertainSince || Date.now()) : (cur.uncertainSince || null),
      recoveryState: (err && err.uncertainCreate) ? 'waiting' : (cur.recoveryState || null),
      ...(clearJob ? { providerJobId: null } : {}),
    });
    if (err && err.uncertainCreate && !clearJob) {
      // v2.0.26: tự khôi phục nền, Huy không phải bấm Thử lại. Hết trần
      // lần nền thì ghi rõ exhausted để UI báo bấm Thử lại tay.
      const scheduled = scheduleMotionRecovery(job.taskId, 'uncertain',
        { allowWhileRunning: true });
      if (!scheduled) {
        const cur2 = readTasks().find((t) => t.id === job.taskId);
        if (cur2 && Number(cur2.recoveryAttempts || 0) >= MOTION_RECOVERY_MAX &&
            !cur2.autoRecoveryStopped) {
          updateTask(job.taskId, { recoveryState: 'exhausted', nextRecoveryAt: null,
            providerStatus: 'recovering-exhausted',
            mediaStatus: '⚠️ App đã tự khôi phục nền ' + MOTION_RECOVERY_MAX +
              ' lần bằng đúng mã chống trùng cũ mà AccGiaRe vẫn chưa trả mã job. ' +
              'App dừng tự thử để tránh spam nhà cung cấp — Huy bấm Thử lại tay khi AccGiaRe hồi, vẫn dùng đúng mã cũ, không tạo trùng.' });
        }
      }
    }
    appendChatMediaMessage(cur, '⚠️ Tạo ' + (kind === 'video' ? 'video' : 'ảnh') + ' lỗi: ' + message, null);
    if (source === 'nov') refreshNovBalance().catch(() => {});
  };
  updateTask(job.taskId, {
    status: 'doing', runState: 'running', error: '',
    runStartedAt: Date.now(), runFinishedAt: null,
    firstSubmittedAt: task.firstSubmittedAt || Date.now(),
    nextRecoveryAt: null,
    recoveryState: task.uncertainCreate ? 'running' : (task.recoveryState || null),
    providerStatus: task.providerJobId ? 'resuming' : (task.uncertainCreate ? 'recovering-job' : 'submitting'),
    chargeState: task.providerJobId ? 'reserved' : (task.uncertainCreate ? 'recovering' : (task.chargeState || 'not-submitted')),
    chargeText: chargeTextFor(task.providerJobId ? 'reserved' : (task.uncertainCreate ? 'recovering' : (task.chargeState || 'not-submitted')),
      mediaCostEstimate(kind, task.duration, 'muse').costB),
    providerSource: source,
    providerUpdatedAt: Date.now(),
    mediaStatus: kind === 'video' ? '🎬 Đang tạo video…' : '🖼 Đang tạo ảnh…',
  });
  try {
    const workTask = { ...task, _redoFeedback: job.feedback || '' };
    let buf, contentType, model, providerJobId = task.providerJobId || null, providerCharge = null;
    if (source === 'gemini') {
      const out = await generateGeminiImage(workTask, { signal: controller.signal });
      buf = out.buf; contentType = out.contentType; model = out.model;
    } else if (source === 'nov') {
      const out = await generateNovMotion(workTask, {
        signal: controller.signal, resumeJobId: task.providerJobId || null,
        onJobCreated: (id) => { providerJobId = id;
          updateTask(job.taskId, { providerJobId: id, providerJobKind: kind, providerSource: 'nov',
            providerStatus: 'submitted', providerUpdatedAt: Date.now(),
            mediaStatus: '🎬 Đã gửi Nov AI (' + (task.novModel || NOV_MODEL) + '), đang chờ tạo video (job ' + String(id).slice(0, 24) + ')…' }); },
        onStatus: (st, info) => updateTask(job.taskId, {
          providerStatus: st, providerUpdatedAt: Date.now(),
          providerProgress: info && info.progress !== undefined ? info.progress : null,
          novCostCredit: (info && info.costCredit) || task.novCostCredit || novModelCost(task.novModel),
          mediaStatus: st === 'uploading' ? '⬆️ Đang tải ảnh nhân vật + video mẫu lên Nov AI…'
            : st === 'submitting' ? '🎬 Đang gửi job ' + novModelLabel(task.novModel) + ' (khoảng ' + ((info && info.costCredit) || novModelCost(task.novModel)) + ' Credit)…'
            : novProgressText(task, info),
        }),
      });
      model = out.model; providerJobId = out.providerJobId || providerJobId; providerCharge = out;
      const dl = await downloadMediaBuffer(out.url, kind);
      buf = dl.buf; contentType = dl.contentType;
    } else {
      const out = await generateMuseMedia(workTask, {
        signal: controller.signal,
        // Có mã job phía AccGiaRe thì luôn poll tiếp đúng job đó, không POST
        // tạo trùng (kể cả bấm thử lại/thử duyệt lại).
        resumeJobId: task.providerJobId || null,
        onJobCreated: (id) => {
          providerJobId = id;
          updateTask(job.taskId, { providerJobId: id, providerJobKind: kind,
            providerStatus: 'submitted', providerUpdatedAt: Date.now(),
            mediaStatus: (kind === 'video' ? '🎬 Đã gửi AccGiaRe, đang chờ tạo video' : '🖼 Đã gửi AccGiaRe, đang chờ tạo ảnh') + ' (job ' + String(id).slice(0, 24) + ')…' });
        },
        onStatus: (st, info) => updateTask(job.taskId, {
          providerStatus: st, providerUpdatedAt: Date.now(),
          providerError: (info && info.error) || '',
          providerProgress: info && info.progress !== undefined ? info.progress : null,
          ...(info && info.providerAttempt !== undefined ? { providerAttempt: info.providerAttempt } : {}),
          ...(info && info.providerIdempotencyKey ? { providerIdempotencyKey: info.providerIdempotencyKey } : {}),
          ...(info && info.providerKeyId ? { providerKeyId: info.providerKeyId, providerKeyLabel: info.providerKeyLabel || '' } : {}),
          ...(info && info.providerSubmitAttempts !== undefined ? { providerSubmitAttempts: info.providerSubmitAttempts } : {}),
          ...(info && info.chargeState ? { chargeState: info.chargeState, chargeText: info.chargeText || '' } : {}),
          ...(info && info.estimatedCostB !== undefined ? { estimatedCostB: info.estimatedCostB } : {}),
          ...(info && info.balanceBeforeB !== undefined ? { balanceBeforeB: info.balanceBeforeB } : {}),
          ...(info && info.balanceAfterB !== undefined ? { balanceAfterB: info.balanceAfterB } : {}),
          mediaStatus: st === 'poll-retry'
            ? '🔄 Mất kết nối kiểm tra AccGiaRe, đang hỏi lại đúng job cũ (lần ' + ((info && info.pollErrors) || 1) + '/5)…'
            : st === 'recovering-job'
            ? '🔎 Timeout/chưa có mã job — đang tra lịch sử/số dư và khôi phục bằng mã chống trùng cũ (lượt ' + ((info && info.recoveryAttempt) || 1) + '/' + ((info && info.recoveryMax) || MEDIA_CREATE_RECOVERY_ATTEMPTS) + '), không tạo/trừ trùng…'
            : st === 'submit-retry'
            ? '🔄 Máy chủ AccGiaRe lỗi 5xx — chờ rồi tự thử lại an toàn (lượt ' + ((info && info.recoveryAttempt) || 1) + '/' + ((info && info.recoveryMax) || MEDIA_CREATE_RECOVERY_ATTEMPTS) + '), lượt lỗi được hoàn 100%…'
            : st === 'recovered-job'
            ? '✅ Đã khôi phục đúng job AccGiaRe cũ, đang chờ kết quả (không tạo/trừ trùng)…'
            : st === 'submit-new-attempt'
            ? '🔄 Lượt lỗi 5xx đã xác nhận hoàn/chưa trừ — đang tạo lượt mới an toàn…'
            : (kind === 'video' ? '🎬 Đang tạo video' : '🖼 Đang tạo ảnh') +
              (st === 'queued' || st === 'pending' ? ' (đang xếp hàng phía AccGiaRe)…' :
               st === 'processing' || st === 'running' ? ' (AccGiaRe đang xử lý)…' : ' (' + st + ')…'),
        }),
      });
      model = out.model; providerJobId = out.providerJobId || providerJobId; providerCharge = out;
      const dl = await downloadMediaBuffer(out.url, kind);
      buf = dl.buf; contentType = dl.contentType;
    }
    // Lượt đã bị Huy xóa/hủy trong lúc tạo: không lưu file, không vào kho, không tạo trùng
    if (controller.signal.aborted || !readTasks().find((t) => t.id === job.taskId)) return;
    const ext = extFor(kind, contentType, '');
    const saved = saveResultFile(buf, { kind, title: task.title, ext });
    const dims = kind === 'image' ? imageDimensions(buf) : { width: null, height: null };
    const codec = kind === 'video' ? videoCodec(buf) : null;
    let framingWarning = '';
    if (kind === 'image' && task.origin === 'studio-outfit-change' && dims.width && dims.height) {
      const resultRatio = dims.width / dims.height;
      let refRatio = null;
      const refId = (task.refUploadIds || [])[0] || task.refUploadId;
      if (refId) {
        try {
          const rd = imageDimensions(fs.readFileSync(path.join(UPLOADS_DIR, refId)));
          if (rd.width && rd.height) refRatio = rd.width / rd.height;
        } catch (_) { /* không đọc được ảnh mẫu thì so với tỉ lệ yêu cầu */ }
      }
      const wantRatio = refRatio || ({ '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1, '4:5': 4 / 5 }[task.aspect] || null);
      if (wantRatio && Math.abs(resultRatio - wantRatio) / wantRatio > 0.08) {
        framingWarning = '⚠️ Khung hình kết quả (' + dims.width + '×' + dims.height + 'px, tỉ lệ ' +
          resultRatio.toFixed(2) + ') lệch tỉ lệ ảnh mẫu/yêu cầu (' + wantRatio.toFixed(2) +
          ') — có thể ảnh đã bị phóng to/crop cận hơn ảnh mẫu. Huy kiểm tra toàn thân đầu-tới-chân, chưa đúng thì bấm Tạo lại.';
      }
    }
    const creatorName = (task.origin === 'video-edit' || task.origin === 'media-edit')
      ? 'Bảo Trâm (Tiếp nhận video) — bản sửa v' + (task.version || 2)
      : task.origin === 'chat'
      ? (source === 'gemini' ? 'Gemini' : 'Muse')
      : (member ? member.name + (member.role ? ' (' + member.role + ')' : '') : (task.creatorName || 'Nhân viên'));
    const entry = registerMedia({
      id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      type: kind,
      source,
      creator: creatorName,
      creatorId: task.assignee || source,
      origin: task.origin || 'task',
      replaceJobId: task.replaceJobId || null,
      segmentIndex: task.segmentIndex !== undefined ? task.segmentIndex : null,
      segmentCount: task.segmentCount || null,
      internalSegment: task.origin === 'replace' || !!task.replaceJobId,
      hiddenFromWarehouse: task.origin === 'replace' || !!task.replaceJobId,
      taskId: task.id,
      prompt: mediaPromptFor(workTask).slice(0, 4000),
      model,
      filePath: saved.rel,
      fileName: path.basename(saved.rel),
      width: dims.width, height: dims.height, codec, framingWarning,
      duration: kind === 'video' ? task.duration : null,
      aspect: task.aspect,
      status: 'review',
      createdAt: Date.now(),
      providerJobId,
      productName: task.productName || '', productLink: task.productLink || '',
      trendName: task.trendName || '', trendLink: task.trendLink || '',
      characterName: task.characterName || '',
      parentMediaId: task.parentMediaId || null, rootMediaId: task.rootMediaId || null,
      version: task.version || 1, editInstruction: task.editInstruction || '',
      editRefUploadId: (task.origin === 'video-edit' || task.origin === 'media-edit') ? (task.editRefUploadId || null) : null,
    });
    const cur = readTasks().find((t) => t.id === job.taskId);
    if (!cur) return;
    const attempts = [...(cur.attempts || []),
      { at: Date.now(), provider: source, model, status: 'ok', result: 'Đã tạo ' + (kind === 'video' ? 'video' : 'ảnh') + ' và giao cho Tiếp nhận video.', error: '', feedback: job.feedback || '', mediaId: entry.id }].slice(-20);
    const dimText = (dims.width ? ' Kích thước thật: ' + dims.width + '×' + dims.height + 'px.' : '') +
      (framingWarning ? ' ' + framingWarning : '') +
      (codec ? ' Codec video: ' + codec + (codec.startsWith('HEVC') ? ' — một số trình duyệt chỉ phát tiếng không hình; app sẽ hiện nút tải/mở bằng trình phát trên máy.' : '.') : '');
    updateTask(job.taskId, {
      status: 'review', runState: null, error: '', mediaId: entry.id,
      providerStatus: 'completed', providerUpdatedAt: Date.now(), runFinishedAt: Date.now(),
      uncertainCreate: false, safeNewAttempt: false,
      recoveryState: null, nextRecoveryAt: null, uncertainSince: null, providerError: '',
      chargeState: (providerCharge && providerCharge.chargeState) || 'charged',
      chargeText: (providerCharge && providerCharge.chargeText) || chargeTextFor('charged', mediaCostEstimate(kind, task.duration, source).costB),
      estimatedCostB: providerCharge ? providerCharge.estimatedCostB : mediaCostEstimate(kind, task.duration, source).costB,
      providerSource: source,
      balanceBeforeB: providerCharge ? providerCharge.balanceBeforeB : (cur.balanceBeforeB ?? null),
      balanceAfterB: providerCharge ? providerCharge.balanceAfterB : (cur.balanceAfterB ?? null),
      providerAttempt: providerCharge && providerCharge.providerAttempt !== undefined ? providerCharge.providerAttempt : cur.providerAttempt,
      providerIdempotencyKey: (providerCharge && providerCharge.providerIdempotencyKey) || cur.providerIdempotencyKey || null,
      providerKeyId: (providerCharge && providerCharge.providerKeyId) || cur.providerKeyId || null,
      providerSubmitAttempts: providerCharge ? providerCharge.providerSubmitAttempts : (cur.providerSubmitAttempts || 0),
      mediaStatus: '📥 Tiếp nhận video đã nhận',
      result: ((task.origin === 'video-edit' || task.origin === 'media-edit')
        ? '✏️ Bản sửa v' + (task.version || 2) + ' đã xong, vào kho Bảo Trâm Chờ duyệt cạnh bản gốc (không ghi đè bản gốc). AI tạo lại theo yêu cầu sửa của Huy, không sửa từng khung hình tuyệt đối. '
        : (kind === 'video' ? '🎬 Video đã xong' : '🖼 Ảnh đã xong')) + ' (' +
        sourceLabel + ' · ' + model + ').' + dimText +
        '\nĐã giao cho nhân viên Tiếp nhận video và lưu tại ket-qua/' + saved.rel.split(path.sep).join('/') +
        '. Mở 🎬 Kho video để xem, duyệt hoặc làm lại.',
      attempts,
    });
    if (!entry.internalSegment) socialAutoPost('tiep-nhan-video', '📥 Mình vừa nhận ' + (kind === 'video' ? 'video' : 'ảnh') + ' mới từ ' + sourceLabel + ' (' + creatorName + ' tạo), đã kiểm tra và lưu vào kho ket-qua. Chờ sếp Huy duyệt nhé! 🎬', { eventKey: 'media-' + entry.id, mediaId: entry.id, tags: ['#KhoVideo'] });
    updateMotionColumnForTask(cur, { status: 'review', error: '' });
    updateReplaceJobForTask(cur, true);
    appendChatMediaMessage(cur,
      (kind === 'video' ? '🎬 Video xong rồi sếp! ' : '🖼 Ảnh xong rồi sếp! ') +
      'Đã giao cho Tiếp nhận video, lưu ở ket-qua/' + saved.rel.split(path.sep).join('/') + '.' + dimText,
      entry.id);
  } catch (err) {
    if (err.code === 'CANCELLED') {
      updateTask(job.taskId, { status: 'doing', runState: null, error: '', mediaStatus: '' });
      return;
    }
    updateMotionColumnForTask(task, { status: 'error', error: err.message || 'Lỗi tạo Motion Control' });
    updateReplaceJobForTask(task, false);
    fail(err.message || 'Lỗi tạo media không rõ. Bấm Thử lại.', !!err.providerFailed, err);
  }
}
function appendChatMediaMessage(task, content, mediaId) {
  if (!task || task.origin !== 'chat') return;
  const bot = task.mediaSource === 'gemini' || task.assignee === 'gemini' ? 'gemini' : 'muse';
  const chats = readChats();
  chats[bot] = [...chats[bot],
    { role: 'assistant', content, at: Date.now(), mediaId: mediaId || null, mediaTaskId: task.id }].slice(-200);
  writeChats(chats);
}

/* ---------- Phòng chatbot: trò chuyện trực tiếp với Gemini / Muse ---------- */
const CHAT_BOTS = {
  gemini: {
    name: 'Gemini',
    system: 'Bạn là Gemini, nhân viên phòng chatbot trong Văn Phòng AI 3D của Giám đốc Huy. ' +
      'Trò chuyện thân thiện, trả lời bằng tiếng Việt, rõ ràng và hữu ích. ' +
      'Khi Huy đính kèm ảnh, hãy xem kỹ ảnh và trả lời về nội dung trong ảnh. ' +
      'Không bịa số liệu/link khi không có dữ liệu; thiếu thông tin thì nói rõ.',
  },
  muse: {
    name: 'Muse',
    system: 'Bạn là Muse, nhân viên phòng chatbot trong Văn Phòng AI 3D của Giám đốc Huy ' +
      '(kết nối qua AccGiaRe bằng key của Huy). Trò chuyện thân thiện, trả lời bằng tiếng Việt, ' +
      'rõ ràng và hữu ích. Khi Huy đính kèm ảnh, hãy xem kỹ ảnh và trả lời về nội dung trong ảnh. ' +
      'Không bịa số liệu/link khi không có dữ liệu; thiếu thông tin thì nói rõ.',
  },
};
function readChats() {
  try {
    const data = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8'));
    const clean = (arr) => (Array.isArray(arr) ? arr : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-200)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 20000), at: Number(m.at || Date.now()),
        mediaId: m.mediaId || null, mediaTaskId: m.mediaTaskId || null,
        images: (Array.isArray(m.images) ? m.images : []).slice(0, CHAT_IMAGE_MAX)
          .filter((im) => im && typeof im.uploadId === 'string' && /^[a-zA-Z0-9._-]+$/.test(im.uploadId))
          .map((im) => ({ uploadId: im.uploadId, name: String(im.name || 'Ảnh đính kèm').slice(0, 120),
            url: '/api/uploads/' + encodeURIComponent(im.uploadId) })) }));
    return { gemini: clean(data.chats && data.chats.gemini), muse: clean(data.chats && data.chats.muse) };
  } catch (_) {
    return { gemini: [], muse: [] };
  }
}
function writeChats(chats) {
  fs.mkdirSync(path.dirname(CHATS_FILE), { recursive: true });
  const tmp = CHATS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, chats }, null, 2), 'utf8');
  fs.renameSync(tmp, CHATS_FILE);
}
const chatBusy = new Set(); // bot đang trả lời, tránh gửi chồng
/* v1.5.1: đính kèm ảnh vào phòng chatbot (kéo-thả / dán Ctrl+V / nút 📎).
   Ảnh chỉ gửi tới đúng provider của bot đang chat (Gemini inlineData /
   Muse AccGiaRe image_url), lưu local trong data/uploads để hiện lại
   thumbnail trong lịch sử. Giới hạn rõ ràng, lỗi tiếng Việt. */
const CHAT_IMAGE_MAX = 4;
const CHAT_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const CHAT_IMAGE_TOTAL_BYTES = 16 * 1024 * 1024;
function chatImageError(msg) {
  return Object.assign(new Error(msg), { status: 400, code: 'BAD_IMAGE' });
}
function parseChatImages(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw chatImageError('Ảnh đính kèm không hợp lệ. Kéo-thả, dán (Ctrl+V) hoặc bấm 📎 chọn lại ảnh nhé.');
  if (raw.length > CHAT_IMAGE_MAX) {
    throw chatImageError('Mỗi tin nhắn đính kèm tối đa ' + CHAT_IMAGE_MAX + ' ảnh. Bỏ bớt ảnh rồi gửi lại nhé.');
  }
  const out = [];
  let total = 0;
  for (const item of raw) {
    const dataUrl = String((item && item.dataUrl) || '');
    const name = String((item && item.name) || 'Ảnh đính kèm').slice(0, 120);
    const m = dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) {
      throw chatImageError('Ảnh "' + name + '" sai định dạng. Phòng chatbot chỉ nhận ảnh PNG, JPG hoặc WebP.');
    }
    const buf = Buffer.from(m[2], 'base64');
    const magicOk = m[1] === 'png'
      ? buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      : m[1] === 'jpeg'
        ? buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
        : buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    if (!magicOk) {
      throw chatImageError('Ảnh "' + name + '" không đọc được hoặc sai định dạng. Chỉ nhận ảnh PNG, JPG hoặc WebP thật.');
    }
    if (buf.length > CHAT_IMAGE_MAX_BYTES) {
      throw chatImageError('Ảnh "' + name + '" quá lớn (' + (buf.length / 1048576).toFixed(1) +
        'MB). Mỗi ảnh tối đa 8MB, thu nhỏ ảnh rồi gửi lại nhé.');
    }
    total += buf.length;
    if (total > CHAT_IMAGE_TOTAL_BYTES) {
      throw chatImageError('Tổng ảnh đính kèm quá lớn (tối đa 16MB cho một tin nhắn). Bỏ bớt hoặc thu nhỏ ảnh rồi gửi lại nhé.');
    }
    out.push({ buf, mime: 'image/' + m[1], name,
      ext: m[1] === 'png' ? '.png' : m[1] === 'webp' ? '.webp' : '.jpg' });
  }
  return out;
}
async function chatWithBot(bot, message, images = []) {
  const settings = readSettings();
  const cfg = { ...settings[bot] };
  const chats = readChats();
  const prior = chats[bot];
  const context = prior.slice(-19); // ngữ cảnh text gần nhất, không gửi lại ảnh cũ
  let result;
  if (images.length) {
    // Chỉ gửi ảnh tới đúng provider của bot này, không chuyển sang bên kia
    const visionImages = images.map((im) => ({ mime: im.mime, base64: im.buf.toString('base64') }));
    result = bot === 'gemini'
      ? await callGeminiVision({ system: CHAT_BOTS[bot].system, user: message, images: visionImages, cfg, history: context })
      : await callMuseVision({ system: CHAT_BOTS[bot].system, user: message, images: visionImages, cfg, history: context });
  } else {
    result = await callAI({
      system: CHAT_BOTS[bot].system,
      user: message,
      history: [...context, { role: 'user', content: message, at: Date.now() }],
      provider: bot,
      cfg,
    });
  }
  const { text, model, provider } = result;
  // Bot trả lời xong mới lưu ảnh + lịch sử: lỗi thì không để lại file mồ côi
  const savedImages = images.map((im) => {
    const uploadId = saveUploadBuffer(im.buf, 'chat-' + bot, im.ext);
    return { uploadId, name: im.name, url: '/api/uploads/' + encodeURIComponent(uploadId) };
  });
  const history = [...prior,
    { role: 'user', content: message, at: Date.now(), images: savedImages },
    { role: 'assistant', content: text, at: Date.now() }];
  chats[bot] = history.slice(-200);
  writeChats(chats);
  return { reply: text, model, provider, chats };
}
/* ---------- Nhóm chat chung toàn công ty (v1.5.1) ----------
   Huy + toàn bộ nhân viên + Gemini/Muse trong một phòng. Chỉ gọi AI khi
   Huy gửi tin; mở/xem lịch sử không tốn key. @Tên hỏi đúng người; không
   @ thì nhân viên liên quan nhất trả lời (tối đa 2, không spam cả đội). */
const COMPANY_SPECIAL_STAFF = [
  { id: 'tiep-nhan-video', name: 'Bảo Trâm', role: 'Tiếp nhận video', emoji: '🎬', shirt: 0x0f766e, hair: 0x241d1a, female: true,
    desc: 'Nhận, kiểm tra và giữ kho mọi ảnh/video Gemini/Muse tạo, báo Giám đốc duyệt.' },
  { id: 'motion-control', name: 'Thanh Tùng', role: 'Motion Control', emoji: '🎬', shirt: 0x7c3aed, hair: 0x1f1633, female: false,
    desc: 'Tạo video Motion Control từ ảnh mẫu + link/video TikTok, giữ mặt/trang phục/background ảnh mẫu.' },
  { id: 'muse-cua-huy-1', name: 'Muse của huy 1', role: 'Trợ lý chính của Giám đốc', emoji: '🧡', shirt: 0xd97706, hair: 0x2b1a12, female: false,
    desc: 'Trợ lý chính, phụ trách phân tích và thay mẫu video: khóa mặt/trang phục ảnh mẫu, giữ cảnh/nhạc video gốc.' },
  { id: 'gemini', name: 'Gemini', role: 'Nhân viên chatbot', emoji: '✨', bot: 'gemini', shirt: 0x4f7df9, hair: 0x6d5bd0, female: false,
    desc: 'Chatbot Gemini của phòng chatbot.' },
  { id: 'muse', name: 'Muse', role: 'Nhân viên chatbot', emoji: '🧡', bot: 'muse', shirt: 0xd97706, hair: 0x4a2f16, female: false,
    desc: 'Chatbot Muse (AccGiaRe) của phòng chatbot.' },
];
/* v1.5.9: Huy Admin cao nhất; Muse + Gemini Quản trị viên dưới Huy
   (Zoom/Messenger/nhóm), Huy bật/tắt quyền quản trị của từng người. */
const MODERATOR_IDS = ['muse', 'gemini'];
function moderatorRights(data) {
  const r = (data && data.settings && data.settings.adminRights) || {};
  return { muse: r.muse !== false, gemini: r.gemini !== false };
}
function companyRoster() {
  const staff = readStaff().map((m) => ({ id: m.id, name: m.name, role: m.role || 'Nhân viên',
    emoji: m.emoji || '🙂', desc: m.desc || '',
    shirt: m.shirt, hair: m.hair, female: !!m.female }));
  const ids = new Set(staff.map((m) => m.id));
  for (const m of COMPANY_SPECIAL_STAFF) if (!ids.has(m.id)) staff.push({ ...m });
  return staff;
}
function readCompanyChat() {
  try {
    const data = JSON.parse(fs.readFileSync(COMPANY_CHAT_FILE, 'utf8'));
    const messages = (Array.isArray(data.messages) ? data.messages : [])
      .filter((m) => m && typeof m.content === 'string' && m.authorName)
      .slice(-300)
      .map((m) => ({ id: String(m.id || ''), role: m.role === 'user' ? 'user' : 'staff',
        authorId: String(m.authorId || ''), authorName: String(m.authorName).slice(0, 80),
        authorRole: String(m.authorRole || '').slice(0, 80), emoji: String(m.emoji || '').slice(0, 8),
        content: m.content.slice(0, 20000), at: Number(m.at || Date.now()),
        retryOf: m.retryOf ? String(m.retryOf).slice(0, 80) : undefined,
        replyTo: (m.replyTo && m.replyTo.id) ? { id: String(m.replyTo.id).slice(0, 80),
          authorName: String(m.replyTo.authorName || '').slice(0, 80),
          content: String(m.replyTo.content || '').slice(0, 240) } : undefined,
        reactions: (Array.isArray(m.reactions) ? m.reactions : []).slice(0, 60)
          .filter((x) => x && ['heart', 'like', 'haha'].includes(x.type) && x.byId)
          .map((x) => ({ type: x.type, byId: String(x.byId).slice(0, 80),
            byName: String(x.byName || '').slice(0, 80) })),
        seenBy: (Array.isArray(m.seenBy) ? m.seenBy : []).slice(0, 30)
          .map((x) => String(x).slice(0, 80)),
        images: (Array.isArray(m.images) ? m.images : []).slice(0, CHAT_IMAGE_MAX)
          .filter((im) => im && typeof im.uploadId === 'string' && /^[a-zA-Z0-9._-]+$/.test(im.uploadId))
          .map((im) => ({ uploadId: im.uploadId, name: String(im.name || 'Ảnh đính kèm').slice(0, 120),
            url: '/api/uploads/' + encodeURIComponent(im.uploadId) })) }));
    const members = {};
    if (data.members && typeof data.members === 'object') {
      for (const [id, v] of Object.entries(data.members)) {
        if (v && ['active', 'muted', 'kicked'].includes(v.status)) members[id] = { status: v.status };
      }
    }
    const st = data.settings || {};
    return { messages, members, settings: {
      autoChat: !!st.autoChat,
      frequency: ['low', 'medium', 'high'].includes(st.frequency) ? st.frequency : 'low',
      lastAutoAt: Number(st.lastAutoAt || 0),
      adminRights: { muse: !st.adminRights || st.adminRights.muse !== false,
        gemini: !st.adminRights || st.adminRights.gemini !== false },
    } };
  } catch (_) {
    return { messages: [], members: {}, settings: { autoChat: false, frequency: 'low', lastAutoAt: 0,
      adminRights: { muse: true, gemini: true } } };
  }
}
function writeCompanyChat(data) {
  fs.mkdirSync(path.dirname(COMPANY_CHAT_FILE), { recursive: true });
  const tmp = COMPANY_CHAT_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, messages: (data.messages || []).slice(-300),
    members: data.members || {}, settings: data.settings || { autoChat: false, frequency: 'low', lastAutoAt: 0 } }, null, 2), 'utf8');
  fs.renameSync(tmp, COMPANY_CHAT_FILE);
}
function companyMemberStatus(data, id) {
  return (data.members && data.members[id] && data.members[id].status) || 'active';
}
function publicCompanyChat() {
  const data = readCompanyChat();
  return { messages: data.messages, settings: data.settings,
    roster: [{ id: 'giam-doc', name: 'Huy — Giám đốc', role: 'Giám đốc · Admin cao nhất', emoji: '👔',
        shirt: 0x2f3e5c, hair: 0x1d1a17, female: false, status: 'admin', isAdmin: true },
      ...companyRoster().map((m) => { const mod = MODERATOR_IDS.includes(m.id);
        const rights = moderatorRights(data);
        return { id: m.id, name: m.name,
          role: mod ? m.role + ' · Quản trị viên' : m.role,
          emoji: m.emoji || '🙂', shirt: m.shirt, hair: m.hair, female: !!m.female,
          isModerator: mod, adminEnabled: mod ? rights[m.id] !== false : false,
          status: companyMemberStatus(data, m.id) }; })],
    provider: readSettings().provider };
}
const stripAccents = (x) => String(x || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
function pickCompanyResponders(message, roster) {
  const text = ' ' + stripAccents(message) + ' ';
  let mentioned = roster.filter((m) => {
    const name = stripAccents(m.name);
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.includes('@' + name) || text.includes('@' + name.replace(/\s+/g, '')) ||
      new RegExp('(^|[\\s,.:;!?])' + esc + '($|[\\s,.:;!?])').test(text);
  });
  mentioned.sort((a, b) => b.name.length - a.name.length);
  if (mentioned.some((m) => m.id === 'muse-cua-huy-1')) {
    mentioned = mentioned.filter((m) => m.id !== 'muse');
  }
  if (mentioned.length) return mentioned.slice(0, 3);
  const routes = [
    [/san pham win|tiktok shop|gio hang|hoa hong/, 'san-pham-win'],
    [/trend|nhac hot|dieu nhay|dang hot/, 'bat-trend'],
    [/motion|video mau|chuyen dong/, 'motion-control'],
    [/thay mau|phan tich video/, 'muse-cua-huy-1'],
    [/caption|kich ban|hashtag|tieu de|dang bai/, 'bien-kich'],
    [/shorts|hoat hinh 3d|realtoon/, 'shorts-3d'],
    [/hai anh/, 'hai-anh'],
    [/ha vii/, 'ha-vii'],
    [/studio|lap trinh|code|app|loi phan mem/, 'lap-trinh'],
    [/kho video|duyet video|duyet anh/, 'tiep-nhan-video'],
    [/gemini/, 'gemini'],
    [/muse/, 'muse'],
    [/quan ly|chia viec|tien do|bao cao|hop/, 'quan-ly'],
  ];
  const picked = [];
  for (const [re, id] of routes) {
    if (re.test(text)) {
      const m = roster.find((x) => x.id === id);
      if (m && !picked.includes(m)) picked.push(m);
      if (picked.length >= 2) break;
    }
  }
  if (!picked.length) {
    const mgr = roster.find((x) => x.id === 'quan-ly') || roster[0];
    if (mgr) picked.push(mgr);
  }
  return picked.slice(0, 2);
}
let companyChatBusy = false;
async function companyChatSend(message, images = [], retryMessageId, replyToId) {
  const settings = readSettings();
  const roster = companyRoster();
  const data = readCompanyChat();
  let userMsg;
  if (retryMessageId) {
    userMsg = data.messages.find((m) => m.id === retryMessageId && m.role === 'user');
    if (!userMsg) throw new Error('Không tìm thấy tin nhắn cần thử lại trong nhóm.');
    message = userMsg.content;
    images = (userMsg.images || []).map((im) => {
      try {
        const buf = fs.readFileSync(path.join(UPLOADS_DIR, im.uploadId));
        const mime = im.uploadId.endsWith('.png') ? 'image/png'
          : im.uploadId.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
        return { mime, buf, ext: path.extname(im.uploadId).slice(1) || 'jpg', name: im.name };
      } catch (_) { return null; }
    }).filter(Boolean);
  }
  let replyTarget = null;
  if (replyToId && !retryMessageId) {
    replyTarget = data.messages.find((m) => m.id === replyToId) || null;
  }
  let picked = pickCompanyResponders(message, roster);
  // Trả lời trích dẫn tin của nhân viên: đúng người đó phải trả lời (kiểu Messenger),
  // trừ khi Huy đã @/gọi tên người khác rõ ràng trong tin.
  if (replyTarget && replyTarget.role !== 'user' && replyTarget.authorId) {
    const mentionedSomeone = picked.some((m) =>
      stripAccents(message).includes(stripAccents(m.name)));
    const author = roster.find((m) => m.id === replyTarget.authorId);
    if (author && !mentionedSomeone) picked = [author];
  }
  let responders = picked.filter((m) => companyMemberStatus(data, m.id) === 'active');
  const unavailable = picked.filter((m) => companyMemberStatus(data, m.id) !== 'active');
  if (!responders.length && !unavailable.length) {
    const anyActive = roster.find((m) => companyMemberStatus(data, m.id) === 'active');
    if (anyActive) responders = [anyActive];
  }
  if (!retryMessageId) {
    const savedImages = images.map((im) => {
      const uploadId = saveUploadBuffer(im.buf, 'company-chat', im.ext);
      return { uploadId, name: im.name, url: '/api/uploads/' + encodeURIComponent(uploadId) };
    });
    userMsg = { id: uid('cmsg'), role: 'user', authorId: 'giam-doc',
      authorName: 'Huy — Giám đốc', authorRole: 'Giám đốc', emoji: '👔',
      content: message, at: Date.now(), images: savedImages, reactions: [], seenBy: [],
      replyTo: replyTarget ? { id: replyTarget.id, authorName: replyTarget.authorName,
        content: String(replyTarget.content || '').slice(0, 240) } : undefined };
    data.messages.push(userMsg);
  }
  const context = data.messages.filter((m) => m.id !== userMsg.id).slice(-12).map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: m.authorName + ': ' + m.content + (m.images && m.images.length ? ' [kèm ' + m.images.length + ' ảnh]' : ''),
  }));
  const replies = [];
  let warning = '';
  if (unavailable.length && !responders.length) {
    const names = unavailable.map((m) => m.name +
      (companyMemberStatus(data, m.id) === 'kicked' ? ' (đã bị đuổi khỏi nhóm)' : ' (đang bị cấm chat)')).join(', ');
    const notice = { id: uid('cmsg'), role: 'staff', authorId: 'quan-ly',
      authorName: 'Minh Anh', authorRole: 'Quản lý', emoji: '🧭',
      content: '⚠️ ' + names + ' nên không trả lời trong nhóm được. Sếp Huy là Admin, bấm Mời lại/Bật chat trong danh sách thành viên nếu muốn họ nói lại nhé.',
      at: Date.now(), images: [] };
    data.messages.push(notice);
    replies.push(notice);
    writeCompanyChat(data);
    return { ...publicCompanyChat(), replies, responders: [], warning: names };
  }
  for (let i = 0; i < responders.length; i++) {
    const member = responders[i];
    const provider = providerForMember(member, settings);
    const cfg = { ...settings[provider] };
    const system = 'Bạn là ' + member.name + ' (' + member.role + ') trong nhóm chat chung toàn công ty ' +
      'của Văn Phòng AI 3D, Giám đốc Huy đang nhắn chung với cả đội. Mô tả công việc của bạn: ' +
      (member.desc || member.role) + ' Trả lời bằng tiếng Việt, ngắn gọn đúng vai trò của mình, ' +
      'xưng hô với Huy là sếp/Giám đốc. Chỉ trả lời phần việc của mình, không đóng vai nhân viên khác, ' +
      'không bịa số liệu/link/trend/sản phẩm khi không có dữ liệu thật. ' +
      (replyTarget ? 'Huy đang trả lời trích dẫn tin của ' + replyTarget.authorName +
        ': "' + String(replyTarget.content || '').slice(0, 240) + '". ' : '') +
      (images.length ? 'Huy có đính kèm ảnh trong tin này, hãy xem ảnh nếu được gửi kèm cho bạn. ' : '');
    try {
      let out;
      if (images.length && i === 0) {
        const visionImages = images.map((im) => ({ mime: im.mime, base64: im.buf.toString('base64') }));
        out = provider === 'gemini'
          ? await callGeminiVision({ system, user: message, images: visionImages, cfg, history: context })
          : await callMuseVision({ system, user: message, images: visionImages, cfg, history: context });
      } else {
        out = await callAI({ system, user: message, provider, cfg,
          retryTransient: member.id === 'muse-cua-huy-1',
          history: [...context, { role: 'user', content: 'Huy — Giám đốc: ' + message, at: Date.now() }] });
      }
      const reply = { id: uid('cmsg'), role: 'staff', authorId: member.id,
        authorName: member.name, authorRole: member.role, emoji: member.emoji || '🙂',
        content: out.text, at: Date.now(), images: [], reactions: [],
        replyTo: { id: userMsg.id, authorName: userMsg.authorName,
          content: String(userMsg.content || '').slice(0, 240) } };
      data.messages.push(reply);
      replies.push(reply);
      // Kiểu Messenger: người trả lời đã xem tin Huy và thả tim vào tin đó
      userMsg.seenBy = [...new Set([...(userMsg.seenBy || []), member.name])];
      userMsg.reactions = userMsg.reactions || [];
      if (!userMsg.reactions.some((x) => x.type === 'heart' && x.byId === member.id)) {
        userMsg.reactions.push({ type: 'heart', byId: member.id, byName: member.name });
      }
    } catch (err) {
      warning = err.message;
      const notice = { id: uid('cmsg'), role: 'staff', authorId: member.id,
        authorName: member.name, authorRole: member.role, emoji: member.emoji || '🙂',
        content: '⚠️ Em chưa trả lời được: ' + err.message + ' Sếp bấm Thử lại để em trả lời tiếp nhé.',
        at: Date.now(), images: [], retryOf: userMsg.id };
      data.messages.push(notice);
      replies.push(notice);
      break;
    }
  }
  writeCompanyChat(data);
  return { ...publicCompanyChat(), replies, responders: responders.map((m) => m.name), warning };
}
const COMPANY_AUTO_INTERVALS = { low: 30 * 60 * 1000, medium: 10 * 60 * 1000, high: 3 * 60 * 1000 };
async function companyChatAuto(eventText) {
  const data = readCompanyChat();
  if (!data.settings.autoChat) return { skipped: 'off', ...publicCompanyChat() };
  const now = Date.now();
  const interval = COMPANY_AUTO_INTERVALS[data.settings.frequency] || COMPANY_AUTO_INTERVALS.low;
  const cooldown = eventText ? 2 * 60 * 1000 : interval;
  if (now - (data.settings.lastAutoAt || 0) < cooldown) {
    return { skipped: 'cooldown', ...publicCompanyChat() };
  }
  const roster = companyRoster().filter((m) => companyMemberStatus(data, m.id) === 'active');
  if (!roster.length) return { skipped: 'no-active', ...publicCompanyChat() };
  const topics = [
    'Chia sẻ ngắn một mẹo làm video thời trang nữ cuốn hút 3 giây đầu.',
    'Nhắc cả đội một việc nhỏ nên chuẩn bị cho danh sách sản phẩm win 18h.',
    'Gợi ý một ý tưởng Shorts 3D ngắn vui cho hôm nay.',
    'Nhắc nhau kiểm tra kho video và duyệt media đang chờ.',
    'Chia sẻ cách giữ chuẩn khuôn mặt/trang phục khi tạo video mẫu.',
  ];
  const seedText = eventText || topics[Math.floor(now / interval) % topics.length];
  const picked = pickCompanyResponders(seedText, roster);
  const member = picked[0] || roster[0];
  const settings = readSettings();
  const provider = providerForMember(member, settings);
  const cfg = { ...settings[provider] };
  const context = data.messages.slice(-10).map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: m.authorName + ': ' + m.content,
  }));
  const system = 'Bạn là ' + member.name + ' (' + member.role + ') trong nhóm chat chung toàn công ty ' +
    'của Văn Phòng AI 3D. Huy đã bật chế độ nhân viên tự nhắn. Hãy tự nhắn MỘT tin ngắn tự nhiên ' +
    'đúng vai trò của bạn, tiếng Việt, không spam, không bịa số liệu/link/trend/sản phẩm khi không có dữ liệu thật. ' +
    (eventText ? 'Sự kiện công việc vừa xảy ra: ' + eventText : 'Chủ đề gợi ý: ' + seedText);
  const out = await callAI({ system, user: eventText || seedText, provider, cfg,
    retryTransient: member.id === 'muse-cua-huy-1',
    history: [...context, { role: 'user', content: eventText || seedText, at: now }] });
  const fresh = readCompanyChat();
  if (companyMemberStatus(fresh, member.id) !== 'active') return { skipped: 'muted', ...publicCompanyChat() };
  const msg = { id: uid('cmsg'), role: 'staff', authorId: member.id,
    authorName: member.name, authorRole: member.role, emoji: member.emoji || '🙂',
    content: out.text, at: Date.now(), images: [] };
  fresh.messages.push(msg);
  fresh.settings.lastAutoAt = Date.now();
  writeCompanyChat(fresh);
  const replyChance = fresh.settings.frequency === 'high' ? 0.9
    : fresh.settings.frequency === 'medium' ? 0.6 : 0.35;
  if (Math.random() < replyChance) {
    const others = roster.filter((m) => m.id !== member.id &&
      companyMemberStatus(fresh, m.id) === 'active');
    if (others.length) {
      const peer = others[Math.floor(Math.random() * others.length)];
      try {
        const peerProvider = providerForMember(peer, settings);
        const peerOut = await callAI({
          system: 'Bạn là ' + peer.name + ' (' + peer.role + ') trong nhóm chat chung toàn công ty. ' +
            member.name + ' vừa nhắn trong nhóm. Hãy phản hồi/góp ý ngắn đúng vai trò của bạn, tiếng Việt, ' +
            'không bịa số liệu/link/trend/sản phẩm.',
          user: member.name + ': ' + out.text, provider: peerProvider,
          retryTransient: peer.id === 'muse-cua-huy-1',
          cfg: { ...settings[peerProvider] }, history: [] });
        const fresh2 = readCompanyChat();
        if (companyMemberStatus(fresh2, peer.id) === 'active') {
          fresh2.messages.push({ id: uid('cmsg'), role: 'staff', authorId: peer.id,
            authorName: peer.name, authorRole: peer.role, emoji: peer.emoji || '🙂',
            content: peerOut.text, at: Date.now(), images: [] });
          writeCompanyChat(fresh2);
        }
      } catch (_) { /* phản hồi lẫn nhau lỗi thì bỏ qua, không spam lỗi */ }
    }
  }
  return { autoMessage: msg, ...publicCompanyChat() };
}

/* ---------- Họp Zoom mô phỏng trong app (v1.5.7) ----------
   Phòng họp online mô phỏng, KHÔNG nối Zoom thật. Mở/tạo phòng, mic/camera,
   chia sẻ màn hình, chat, giơ tay không tốn key. Chỉ gọi AI khi Huy hỏi
   đích danh/chủ đề họp hoặc bấm tạo biên bản bằng AI. */
function readMeetings() {
  try {
    const d = JSON.parse(fs.readFileSync(MEETINGS_FILE, 'utf8'));
    return { current: d.current && typeof d.current === 'object' ? d.current : null,
      history: Array.isArray(d.history) ? d.history.slice(0, 30) : [] };
  } catch (_) { return { current: null, history: [] }; }
}
function writeMeetings(data) {
  fs.mkdirSync(path.dirname(MEETINGS_FILE), { recursive: true });
  const tmp = MEETINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, current: data.current || null,
    history: (data.history || []).slice(0, 30) }, null, 2), 'utf8');
  fs.renameSync(tmp, MEETINGS_FILE);
}
function zoomShareData() {
  const tasks = readTasks();
  const byStatus = {};
  for (const t of tasks) byStatus[t.status] = (byStatus[t.status] || 0) + 1;
  let win = { products: [] }; try { win = readWin(); } catch (_) {}
  let media = []; try { media = readMedia(); } catch (_) {}
  return {
    board: { counts: byStatus, tasks: tasks.slice(-12).reverse().map((t) => ({
      id: t.id, title: t.title, status: t.status, assignee: t.assignee || '' })) },
    win: { count: (win.products || []).length,
      products: (win.products || []).slice(0, 12).map((x) => ({
        name: x.name || '', link: x.link || x.url || '', price: x.price || '',
        image: x.image_url && !String(x.image_url).startsWith('data:') ? x.image_url : '' })) },
    media: { count: media.length, items: media.slice(-12).reverse().map((m) => ({
      id: m.id, type: m.type, status: m.status, prompt: String(m.prompt || '').slice(0, 120),
      fileUrl: m.filePath ? '/media-files/' + String(m.filePath).split(path.sep).join('/') : '' })) },
  };
}
function publicZoom() {
  const data = readMeetings();
  return { meeting: data.current, history: data.history,
    roster: [{ id: 'giam-doc', name: 'Huy — Giám đốc', role: 'Giám đốc · Host · Admin cao nhất', emoji: '👔',
        shirt: 0x2f3e5c, hair: 0x1d1a17, female: false, isAdmin: true },
      ...companyRoster().map((m) => { const mod = MODERATOR_IDS.includes(m.id);
        const rights = moderatorRights(readCompanyChat());
        return { id: m.id, name: m.name, role: mod ? m.role + ' · Quản trị viên' : m.role,
          emoji: m.emoji || '🙂', shirt: m.shirt, hair: m.hair, female: !!m.female,
          isModerator: mod, adminEnabled: mod ? rights[m.id] !== false : false }; })],
    provider: readSettings().provider, shareData: zoomShareData() };
}
function zoomParticipant(m) {
  const mod = MODERATOR_IDS.includes(m.id);
  const rights = moderatorRights(readCompanyChat());
  return { id: m.id, name: m.name, role: mod ? m.role + ' · Quản trị viên' : m.role,
    isModerator: mod, adminEnabled: mod ? rights[m.id] !== false : false,
    emoji: m.emoji || '🙂',
    shirt: m.shirt, hair: m.hair, female: !!m.female,
    mic: true, camera: true, hand: false, joinedAt: Date.now(), left: false };
}
function zoomStart(topic, inviteeIds) {
  const data = readMeetings();
  if (data.current && data.current.status === 'live') {
    throw Object.assign(new Error('Đang có cuộc họp Zoom mô phỏng chưa kết thúc. Kết thúc họp cũ rồi tạo họp mới nhé.'),
      { status: 409 });
  }
  const roster = companyRoster();
  const ids = Array.isArray(inviteeIds) && inviteeIds.length
    ? inviteeIds.map(String) : roster.map((m) => m.id);
  const invited = roster.filter((m) => ids.includes(m.id));
  if (!invited.length) throw Object.assign(new Error('Chọn ít nhất một nhân viên để mời họp nhé.'), { status: 400 });
  const meeting = { id: uid('zoom'), topic: String(topic || 'Họp công ty').trim().slice(0, 160) || 'Họp công ty',
    status: 'live', createdAt: Date.now(), startedAt: Date.now(), endedAt: null,
    host: { mic: true, camera: true, hand: false }, share: null, speakingId: 'giam-doc',
    participants: invited.map(zoomParticipant), chat: [], transcript: [], minutes: null,
    freeTalk: { on: false, intervalMs: 20000, turn: 0, lastAt: 0, error: '' } };
  meeting.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
    authorName: 'Zoom mô phỏng', content: 'Huy — Giám đốc đã tạo cuộc họp “' + meeting.topic +
      '”, mời ' + invited.length + ' nhân viên vào phòng. Đây là phòng họp mô phỏng trong app, không nối Zoom thật.',
    at: Date.now() });
  data.current = meeting;
  writeMeetings(data);
  return publicZoom();
}
function zoomRequireLive(data) {
  if (!data.current || data.current.status !== 'live') {
    throw Object.assign(new Error('Chưa có cuộc họp Zoom mô phỏng đang diễn ra. Tạo cuộc họp trước nhé.'), { status: 409 });
  }
  return data.current;
}
function zoomControl(action, participantId, value) {
  const data = readMeetings();
  const meeting = zoomRequireLive(data);
  const part = meeting.participants.find((x) => x.id === participantId);
  if (action === 'host-mic') meeting.host.mic = !meeting.host.mic;
  else if (action === 'host-camera') meeting.host.camera = !meeting.host.camera;
  else if (action === 'host-hand') meeting.host.hand = !meeting.host.hand;
  else if (action === 'share') {
    meeting.share = ['board', 'win', 'media'].includes(value) ? value : null;
    meeting.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
      authorName: 'Zoom mô phỏng', at: Date.now(),
      content: meeting.share ? 'Huy đang chia sẻ màn hình: ' +
        ({ board: 'Bảng việc', win: 'Sản phẩm win', media: 'Kho video' }[meeting.share]) + '.'
        : 'Huy đã dừng chia sẻ màn hình.' });
  } else if (action === 'invite') {
    const member = companyRoster().find((m) => m.id === participantId);
    if (!member) throw Object.assign(new Error('Không tìm thấy nhân viên để mời.'), { status: 404 });
    const existing = meeting.participants.find((x) => x.id === participantId);
    if (existing) { existing.left = false; existing.joinedAt = Date.now(); }
    else meeting.participants.push(zoomParticipant(member));
  } else if (['mute', 'unmute', 'camera', 'hand', 'remove'].includes(action)) {
    if (!part) throw Object.assign(new Error('Không tìm thấy người tham gia này.'), { status: 404 });
    if (action === 'mute') part.mic = false;
    if (action === 'unmute') part.mic = true;
    if (action === 'camera') part.camera = !part.camera;
    if (action === 'hand') part.hand = !part.hand;
    if (action === 'remove') { part.left = true; part.hand = false; }
  } else if (action === 'free-talk-on' || action === 'free-talk-off' || action === 'stop-talk') {
    meeting.freeTalk = meeting.freeTalk || { on: false, intervalMs: 20000, turn: 0, lastAt: 0, error: '' };
    if (action === 'free-talk-on') {
      const secs = Math.max(8, Math.min(120, Number(value) || 20));
      meeting.freeTalk.on = true; meeting.freeTalk.intervalMs = secs * 1000;
      meeting.freeTalk.lastAt = 0; meeting.freeTalk.error = '';
      meeting.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
        authorName: 'Zoom mô phỏng', at: Date.now(),
        content: '💬 Huy bật Trao đổi tự do: nhân viên trao đổi liên tục về cách làm việc/quy trình, ' +
          'mỗi lượt cách nhau khoảng ' + secs + ' giây, mỗi lượt nói tốn 1 lượt key. ' +
          'Muse + Gemini (Quản trị viên) điều phối lượt nói, nhắc quy trình. ' +
          'Huy hỏi chen vào bất cứ lúc nào, bấm Dừng trao đổi ngay hoặc kết thúc họp để dừng.' });
    } else {
      meeting.freeTalk.on = false;
      if (action === 'stop-talk') meeting.speakingId = null;
      meeting.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
        authorName: 'Zoom mô phỏng', at: Date.now(),
        content: action === 'stop-talk'
          ? '⏹ Huy đã DỪNG trao đổi tự do ngay. Nhân viên ngừng nói, không tốn thêm key.'
          : '💬 Huy đã tắt Trao đổi tự do. Nhân viên ngừng trao đổi, không tốn thêm key.' });
    }
  } else if (action === 'admin-toggle') {
    if (!MODERATOR_IDS.includes(participantId)) {
      throw Object.assign(new Error('Chỉ Muse và Gemini là Quản trị viên dưới Huy.'), { status: 400 });
    }
    const chat = readCompanyChat();
    chat.settings.adminRights = moderatorRights(chat);
    chat.settings.adminRights[participantId] = !chat.settings.adminRights[participantId];
    writeCompanyChat(chat);
    const on = chat.settings.adminRights[participantId];
    meeting.participants.forEach((x) => {
      if (x.id === participantId) x.adminEnabled = on;
    });
    meeting.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
      authorName: 'Zoom mô phỏng', at: Date.now(),
      content: '👑 Admin cao nhất Huy đã ' + (on ? 'BẬT' : 'TẮT') + ' quyền Quản trị viên của ' +
        (part ? part.name : participantId) + (on ? ' (điều phối lượt nói, nhắc quy trình).' : '.') });
  } else if (action === 'mute-all' || action === 'unmute-all') {
    meeting.participants.forEach((x) => { if (!x.left) x.mic = action === 'unmute-all'; });
    meeting.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
      authorName: 'Zoom mô phỏng', at: Date.now(),
      content: action === 'mute-all' ? '🔇 Huy tắt mic toàn bộ nhân viên.'
        : '🎙️ Huy bật mic toàn bộ nhân viên.' });
  } else if (action === 'end') {
    meeting.status = 'ended'; meeting.endedAt = Date.now(); meeting.share = null;
    if (meeting.freeTalk) meeting.freeTalk.on = false;
    meeting.speakingId = null;
    meeting.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
      authorName: 'Zoom mô phỏng', content: 'Huy — Giám đốc đã kết thúc cuộc họp.', at: Date.now() });
    if (!meeting.minutes) meeting.minutes = zoomDraftMinutes(meeting);
    data.history.unshift(meeting);
    data.current = null;
    writeMeetings(data);
    return { ...publicZoom(), endedMeeting: meeting };
  } else {
    throw Object.assign(new Error('Hành động họp không hợp lệ.'), { status: 400 });
  }
  writeMeetings(data);
  return publicZoom();
}

/* v1.5.9 Trao đổi tự do: nhân viên nói chuyện liên tục về cách làm
   việc/quy trình theo lượt cho đến khi Huy tắt/kết thúc họp. Mỗi lượt
   1 lượt key, nhịp tối thiểu 8 giây chống spam, lỗi AI thì tự dừng. */
let zoomTalkBusy = false;
async function zoomFreeTalkTurn() {
  if (zoomTalkBusy) return;
  const data0 = readMeetings();
  const m0 = data0.current;
  if (!m0 || m0.status !== 'live' || !m0.freeTalk || !m0.freeTalk.on) return;
  const roster = companyRoster();
  const rights = moderatorRights(readCompanyChat());
  const active = m0.participants.filter((x) => !x.left && x.mic);
  const members = roster.filter((m) => active.some((x) => x.id === m.id));
  if (!members.length) return;
  const turn = Number(m0.freeTalk.turn || 0);
  const moderators = members.filter((m) => MODERATOR_IDS.includes(m.id) && rights[m.id] !== false);
  let member;
  if (moderators.length && turn % 3 === 2) {
    member = moderators[Math.floor(turn / 3) % moderators.length];
  } else {
    const staff = members.filter((m) => !MODERATOR_IDS.includes(m.id));
    const pool = staff.length ? staff : members;
    member = pool[turn % pool.length];
  }
  zoomTalkBusy = true;
  try {
    const data = readMeetings(); const meeting = zoomRequireLive(data);
    if (!meeting.freeTalk || !meeting.freeTalk.on) return;
    meeting.speakingId = member.id;
    meeting.freeTalk.turn = turn + 1;
    meeting.freeTalk.lastAt = Date.now();
    writeMeetings(data);
    const settings = readSettings();
    const provider = providerForMember(member, settings);
    const isMod = MODERATOR_IDS.includes(member.id) && rights[member.id] !== false;
    const context = meeting.transcript.slice(-14).map((m) => ({
      role: m.authorId === 'giam-doc' ? 'user' : 'assistant',
      content: m.authorName + ': ' + m.content }));
    const system = 'Bạn là ' + member.name + ' (' + member.role + ') đang họp Zoom mô phỏng với Giám đốc Huy ' +
      'và đồng nghiệp. Chủ đề: ' + meeting.topic + '. Đang bật Trao đổi tự do: nhân viên trao đổi bình thường, ' +
      'liên tục về CÁCH LÀM VIỆC và QUY TRÌNH phối hợp giữa các bộ phận (sản phẩm win, trend, Motion Control, ' +
      'thay mẫu, Shorts, biên kịch, kho video, duyệt việc). Nói MỘT lượt ngắn 2-4 câu tiếng Việt đúng vai trò, ' +
      'phản hồi ý người nói trước, nêu cách làm/quy trình cụ thể của phần việc bạn, hỏi hoặc đề xuất phối hợp ' +
      'với đồng nghiệp theo tên. ' +
      (isMod ? 'Bạn là QUẢN TRỊ VIÊN dưới Admin cao nhất Huy: lượt này điều phối lượt nói, tóm ý vừa trao đổi, ' +
        'nhắc quy trình/chốt bước tiếp theo, mời người tiếp theo phát biểu. ' : '') +
      'Không bịa số liệu/link/trend/sản phẩm khi không có dữ liệu thật. Không lặp lại nguyên văn lượt trước.';
    const out = await callAI({ system,
      user: 'Đến lượt bạn phát biểu trong trao đổi tự do về cách làm việc/quy trình.',
      provider, cfg: { ...settings[provider] }, history: context,
      retryTransient: member.id === 'muse-cua-huy-1' });
    const fresh = readMeetings();
    const fm = fresh.current;
    if (!fm || fm.status !== 'live' || !fm.freeTalk || !fm.freeTalk.on) return;
    const part = fm.participants.find((x) => x.id === member.id);
    if (!part || part.left || !part.mic) return;
    fm.transcript.push({ id: uid('zmsg'), kind: 'speech', authorId: member.id,
      authorName: member.name,
      authorRole: member.role + (isMod ? ' · Quản trị viên' : ''),
      emoji: member.emoji || '🙂', content: out.text, at: Date.now(), freeTalk: true });
    fm.speakingId = member.id;
    fm.freeTalk.lastAt = Date.now();
    writeMeetings(fresh);
  } catch (err) {
    try {
      const fresh = readMeetings(); const fm = fresh.current;
      if (fm && fm.freeTalk && fm.freeTalk.on) {
        fm.freeTalk.on = false; fm.freeTalk.error = err.message; fm.speakingId = null;
        fm.transcript.push({ id: uid('zmsg'), kind: 'system', authorId: 'system',
          authorName: 'Zoom mô phỏng', at: Date.now(),
          content: '⚠️ Trao đổi tự do đã tự dừng để không tốn key lặp lỗi: ' + err.message +
            ' Huy kiểm tra key rồi bật lại nếu muốn.' });
        writeMeetings(fresh);
      }
    } catch (_) {}
  } finally { zoomTalkBusy = false; }
}
setInterval(() => {
  try {
    const m = readMeetings().current;
    if (!m || m.status !== 'live' || !m.freeTalk || !m.freeTalk.on || zoomTalkBusy) return;
    const interval = Math.max(8000, Number(m.freeTalk.intervalMs || 20000));
    if (Date.now() - Number(m.freeTalk.lastAt || 0) >= interval) zoomFreeTalkTurn();
  } catch (_) {}
}, 1000).unref();

function zoomDraftMinutes(meeting) {
  const lines = (meeting.transcript || []).filter((m) => m.kind !== 'system')
    .map((m) => '- ' + m.authorName + ': ' + m.content);
  const actionItems = [];
  for (const m of meeting.transcript || []) {
    const match = String(m.content || '').match(/Việc:\s*([^|\n]+)(?:\|\s*Phụ trách:\s*([^\n]+))?/i);
    if (match) actionItems.push({ title: match[1].trim().slice(0, 160),
      assigneeName: (match[2] || '').trim().slice(0, 80) });
  }
  return { text: 'Biên bản họp Zoom mô phỏng: ' + meeting.topic + '\n' +
      'Người tham gia: Huy — Giám đốc (Host), ' +
      meeting.participants.filter((x) => !x.left).map((x) => x.name).join(', ') + '\n\n' +
      (lines.length ? lines.join('\n') : 'Chưa có phát biểu nào được ghi lại.'),
    actionItems, createdAt: Date.now(), approvedAt: null, taskIds: [] };
}
async function zoomSpeak(message) {
  while (zoomTalkBusy) await new Promise((r) => setTimeout(r, 200));
  zoomTalkBusy = true;
  try { return await zoomSpeakInner(message); } finally {
    zoomTalkBusy = false;
    try { const d = readMeetings();
      if (d.current && d.current.freeTalk && d.current.freeTalk.on) {
        d.current.freeTalk.lastAt = Date.now(); writeMeetings(d);
      } } catch (_) {}
  }
}
async function zoomSpeakInner(message) {
  const data = readMeetings();
  const meeting = zoomRequireLive(data);
  const roster = companyRoster();
  const active = meeting.participants.filter((x) => !x.left);
  const activeMembers = roster.filter((m) => active.some((x) => x.id === m.id));
  let picked = pickCompanyResponders(message, activeMembers.length ? activeMembers : roster);
  picked = picked.filter((m) => active.some((x) => x.id === m.id));
  if (!picked.length && activeMembers.length) picked = [activeMembers[0]];
  const huyMsg = { id: uid('zmsg'), kind: 'speech', authorId: 'giam-doc',
    authorName: 'Huy — Giám đốc', authorRole: 'Giám đốc · Host', emoji: '👔',
    content: message, at: Date.now() };
  meeting.transcript.push(huyMsg);
  meeting.speakingId = 'giam-doc';
  const settings = readSettings();
  const replies = [];
  let warning = '';
  for (const member of picked.slice(0, 2)) {
    const part = meeting.participants.find((x) => x.id === member.id);
    if (part && !part.mic) {
      const notice = { id: uid('zmsg'), kind: 'system', authorId: 'system',
        authorName: 'Zoom mô phỏng', at: Date.now(),
        content: member.name + ' đang bị tắt mic nên chưa phát biểu được. Huy bật mic cho bạn ấy rồi hỏi lại nhé.' };
      meeting.transcript.push(notice); replies.push(notice); continue;
    }
    if (part) part.hand = false;
    const provider = providerForMember(member, settings);
    const system = 'Bạn là ' + member.name + ' (' + member.role + ') đang họp online Zoom mô phỏng ' +
      'với Giám đốc Huy và đồng nghiệp trong Văn Phòng AI 3D. Chủ đề họp: ' + meeting.topic + '. ' +
      'Mô tả công việc của bạn: ' + (member.desc || member.role) + ' Phát biểu bằng tiếng Việt, ' +
      'ngắn gọn đúng vai trò, xưng hô sếp/Giám đốc. Nếu đề xuất việc phát sinh, ghi riêng một dòng ' +
      'đúng mẫu: Việc: <tên việc> | Phụ trách: <tên người>. Không bịa số liệu/link/trend/sản phẩm ' +
      'khi không có dữ liệu thật trong cuộc họp.';
    const context = meeting.transcript.slice(-12).map((m) => ({
      role: m.authorId === 'giam-doc' ? 'user' : 'assistant',
      content: m.authorName + ': ' + m.content }));
    try {
      const out = await callAI({ system, user: message, provider,
        cfg: { ...settings[provider] }, history: context,
        retryTransient: member.id === 'muse-cua-huy-1' });
      const reply = { id: uid('zmsg'), kind: 'speech', authorId: member.id,
        authorName: member.name, authorRole: member.role, emoji: member.emoji || '🙂',
        content: out.text, at: Date.now() };
      meeting.transcript.push(reply); replies.push(reply);
      meeting.speakingId = member.id;
    } catch (err) {
      warning = err.message;
      const notice = { id: uid('zmsg'), kind: 'system', authorId: member.id,
        authorName: member.name, authorRole: member.role, emoji: member.emoji || '🙂',
        content: '⚠️ Em chưa phát biểu được: ' + err.message, at: Date.now() };
      meeting.transcript.push(notice); replies.push(notice);
      break;
    }
  }
  writeMeetings(data);
  return { ...publicZoom(), replies, responders: picked.map((m) => m.name), warning };
}
async function zoomGenerateMinutes() {
  const data = readMeetings();
  const meeting = data.current || data.history[0];
  if (!meeting) throw Object.assign(new Error('Chưa có cuộc họp nào để ghi biên bản.'), { status: 404 });
  const settings = readSettings();
  const transcript = (meeting.transcript || []).map((m) => m.authorName + ': ' + m.content).join('\n');
  const out = await callAI({
    system: 'Bạn là thư ký họp của Văn Phòng AI 3D. Viết biên bản tiếng Việt ngắn gọn từ transcript họp Zoom mô phỏng: ' +
      'chủ đề, ý chính đã chốt, rồi mục Việc phát sinh. Mỗi việc ghi đúng một dòng mẫu: ' +
      'Việc: <tên việc> | Phụ trách: <tên người>. Không bịa nội dung ngoài transcript.',
    user: 'Chủ đề: ' + meeting.topic + '\nTranscript:\n' + (transcript || '(chưa có phát biểu)'),
    provider: settings.provider, cfg: { ...settings[settings.provider] }, history: [] });
  const actionItems = [];
  for (const line of out.text.split('\n')) {
    const match = line.match(/Việc:\s*([^|\n]+)(?:\|\s*Phụ trách:\s*([^\n]+))?/i);
    if (match) actionItems.push({ title: match[1].trim().slice(0, 160),
      assigneeName: (match[2] || '').trim().slice(0, 80) });
  }
  meeting.minutes = { text: out.text, actionItems, createdAt: Date.now(),
    approvedAt: meeting.minutes && meeting.minutes.approvedAt || null,
    taskIds: meeting.minutes && meeting.minutes.taskIds || [] };
  writeMeetings(data);
  return publicZoom();
}
function zoomApproveMinutes() {
  const data = readMeetings();
  const meeting = data.current || data.history[0];
  if (!meeting || !meeting.minutes) {
    throw Object.assign(new Error('Chưa có biên bản họp để duyệt.'), { status: 404 });
  }
  if (meeting.minutes.approvedAt) return { ...publicZoom(), alreadyApproved: true };
  const roster = companyRoster();
  const tasks = readTasks();
  const taskIds = [];
  const items = meeting.minutes.actionItems && meeting.minutes.actionItems.length
    ? meeting.minutes.actionItems
    : [{ title: 'Biên bản họp: ' + meeting.topic, assigneeName: 'Minh Anh' }];
  for (const item of items.slice(0, 20)) {
    const member = roster.find((m) => stripAccents(m.name) === stripAccents(item.assigneeName)) ||
      roster.find((m) => m.id === 'quan-ly') || roster[0];
    const task = { id: uid('zoom-task'), title: item.title,
      note: 'Việc phát sinh từ họp Zoom mô phỏng “' + meeting.topic + '”.\n\n' + meeting.minutes.text,
      assignee: member ? member.id : 'quan-ly', status: 'review',
      result: meeting.minutes.text, createdAt: Date.now(), source: 'zoom-meeting',
      meetingId: meeting.id };
    tasks.push(task); taskIds.push(task.id);
  }
  writeTasks(tasks);
  meeting.minutes.approvedAt = Date.now();
  meeting.minutes.taskIds = taskIds;
  writeMeetings(data);
  return { ...publicZoom(), taskIds };
}

async function listModelsFor(provider) {
  return provider === 'muse' ? listMuseModels() : listGeminiModels();
}

/* v1.7.33 hàng đợi việc toàn app: text và media (ảnh/video từng đoạn,
   mỗi trang phục một luồng) đều chạy song song tới mức Huy chọn (1–100,
   mặc định 100). Request API thật còn qua hàng đợi chung withApiSlot tự
   giảm tốc khi 429/5xx/timeout nên poll chờ không giữ slot API. */
const runQueue = [];           // [{taskId, split, autoRun, feedback}]
const running = new Map();     // taskId -> AbortController
const runningKinds = new Map(); // taskId -> kind
function updateTask(taskId, patch) {
  const tasks = readTasks();
  const t = tasks.find((x) => x.id === taskId);
  if (!t) return null;
  Object.assign(t, patch);
  writeTasks(tasks);
  return t;
}
function enqueueRun(taskId, opts = {}) {
  if (running.has(taskId) || runQueue.some((q) => q.taskId === taskId)) return false;
  runQueue.push({ taskId, split: !!opts.split, autoRun: opts.autoRun !== false, feedback: opts.feedback || '', resume: !!opts.resume });
  updateTask(taskId, { runState: 'queued', error: '' });
  pumpQueue();
  return true;
}
function pumpQueue() {
  for (;;) {
    const kinds = [...runningKinds.values()];
    const mediaRunning = kinds.filter((k) => k === 'image' || k === 'video').length;
    const textRunning = kinds.length - mediaRunning;
    const idx = runQueue.findIndex((job) => {
      const t = readTasks().find((x) => x.id === job.taskId);
      // v2.0.31 chạy theo thứ tự từng cảnh: đoạn sau chỉ chạy khi đoạn
      // trước của cùng việc Thay mẫu đã xong (có media), đoạn trước lỗi
      // thì đoạn sau chờ Huy thử lại, không chạy nhảy cóc.
      if (t && t.segmentRunMode === 'sequential' && t.replaceJobId &&
          Number(t.segmentIndex) > 0) {
        const prev = readTasks().find((x) => x.replaceJobId === t.replaceJobId &&
          Number(x.segmentIndex) === Number(t.segmentIndex) - 1);
        if (!prev || !(prev.mediaId && (prev.status === 'review' || prev.status === 'done')))
          return false;
      }
      const kind = t ? t.kind : 'text';
      return (kind === 'image' || kind === 'video')
        ? mediaRunning < apiConcurrencyLimit() : textRunning < apiConcurrencyLimit();
    });
    if (idx < 0) return;
    const job = runQueue.splice(idx, 1)[0];
    const task = readTasks().find((x) => x.id === job.taskId);
    const controller = new AbortController();
    running.set(job.taskId, controller);
    runningKinds.set(job.taskId, task ? task.kind : 'text');
    runJob(job, controller).finally(() => {
      running.delete(job.taskId);
      runningKinds.delete(job.taskId);
      pumpQueue();
    });
  }
}

/* ----- v2.0.26: tự khôi phục nền lượt Motion/media uncertainCreate ----- */
const motionRecoveryTimers = new Map(); // taskId -> timeout
function motionRecoveryEligible(t, allowWhileRunning) {
  return !!(t && (t.kind === 'video' || t.kind === 'image') &&
    t.uncertainCreate && !t.providerJobId && t.providerIdempotencyKey &&
    !t.autoRecoveryStopped && t.status !== 'review' && t.status !== 'done' &&
    (allowWhileRunning || t.runState === 'error' || !t.runState) &&
    Number(t.recoveryAttempts || 0) < MOTION_RECOVERY_MAX);
}
function clearMotionRecoveryTimer(taskId) {
  const timer = motionRecoveryTimers.get(taskId);
  if (timer) { clearTimeout(timer); motionRecoveryTimers.delete(taskId); }
}
function scheduleMotionRecovery(taskId, reason, opts) {
  if (motionRecoveryTimers.has(taskId)) return false; // đã có lịch, không chạy đôi
  const t = readTasks().find((x) => x.id === taskId);
  if (!motionRecoveryEligible(t, opts && opts.allowWhileRunning)) return false;
  if (!(opts && opts.allowWhileRunning) &&
      (running.has(taskId) || runQueue.some((q) => q.taskId === taskId))) return false;
  const attempts = Number(t.recoveryAttempts || 0);
  const delay = motionRecoveryDelayMs(attempts);
  const nextAt = Date.now() + delay;
  updateTask(taskId, {
    recoveryState: 'waiting', nextRecoveryAt: nextAt,
    providerStatus: 'recovering-wait', providerUpdatedAt: Date.now(),
    uncertainSince: t.uncertainSince || Date.now(),
    mediaStatus: '🔎 Chưa rõ AccGiaRe đã nhận job chưa (timeout) — app tự khôi phục nền lần ' +
      (attempts + 1) + '/' + MOTION_RECOVERY_MAX + ' sau ' + Math.round(delay / 1000) +
      ' giây bằng đúng mã chống trùng + key cũ, tra lịch sử/số dư trước, không tạo job mới/không trừ trùng. Huy không cần bấm Thử lại.',
  });
  const timer = setTimeout(() => {
    motionRecoveryTimers.delete(taskId);
    const cur = readTasks().find((x) => x.id === taskId);
    if (!motionRecoveryEligible(cur, true)) return;
    if (running.has(taskId) || runQueue.some((q) => q.taskId === taskId)) {
      // Lượt tay/nền khác đang chạy: hẹn lại, không chạy đôi, không tính lượt.
      scheduleMotionRecovery(taskId, 'still-running', { allowWhileRunning: true });
      return;
    }
    updateTask(taskId, {
      recoveryAttempts: Number(cur.recoveryAttempts || 0) + 1,
      recoveryState: 'running', nextRecoveryAt: null, lastRecoveryAt: Date.now(),
      providerStatus: 'recovering-job', providerUpdatedAt: Date.now(),
      mediaStatus: '🔎 Đang tự khôi phục nền: tra lịch sử/số dư AccGiaRe và gửi lại đúng mã chống trùng cũ (không tạo job mới, không đổi key)…',
    });
    // enqueueRun tự chống trùng running/queue; generateMuseMedia tra /me
    // trước, thấy job thì poll tiếp job đó, chưa thấy mới gửi lại ĐÚNG
    // Idempotency-Key + key đã ghim (uncertainCreate giữ nguyên).
    enqueueRun(taskId, { resume: true });
  }, delay);
  if (timer.unref) timer.unref();
  motionRecoveryTimers.set(taskId, timer);
  return true;
}
function sweepMotionRecovery() {
  try {
    readTasks().forEach((t) => { if (motionRecoveryEligible(t)) scheduleMotionRecovery(t.id, 'sweep'); });
  } catch (_) {}
}
function parseSplitJson(text) {
  const cleaned = String(text).replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1));
    if (!obj || !Array.isArray(obj.subtasks)) return null;
    return obj;
  } catch (_) { return null; }
}

async function runJob(job, controller) {
  const tasks0 = readTasks();
  const task = tasks0.find((t) => t.id === job.taskId);
  if (!task) return;
  const staff = readStaff();
  const member = staff.find((s) => s.id === task.assignee) ||
    COMPANY_SPECIAL_STAFF.find((s) => s.id === task.assignee);
  // Quy tắc cứng: Phương Thảo (bien-kich) viết kịch bản bằng Gemini;
  // Muse của huy 1 luôn Muse AccGiaRe (kịch bản/video/phân tích), không Gemini.
  const active = activeAiConfig();
  const provider = providerForMember(member || { id: task.assignee }, readSettings());
  const cfg = provider === active.provider ? active.cfg : { ...readSettings()[provider] };
  const model = cfg.model || (provider === 'muse' ? DEFAULT_MUSE_MODEL : DEFAULT_MODEL);
  const fail = (message) => {
    const cur = readTasks().find((t) => t.id === job.taskId);
    if (!cur) return;
    const attempts = [...(cur.attempts || []),
      { at: Date.now(), provider, model, status: 'error', result: '', error: message, feedback: job.feedback || '' }].slice(-20);
    updateTask(job.taskId, { status: 'doing', runState: 'error', error: message, attempts });
  };
  if (task.kind === 'image' || task.kind === 'video') {
    return runMediaJob(job, controller, task, member);
  }
  if (!member) return fail('Việc chưa có nhân viên phụ trách. Chọn người nhận trong Bảng việc rồi bấm Cho làm ngay.');
  // Khánh Linh: việc tìm/chốt sản phẩm win mà không kèm dữ liệu thật -> hướng dẫn cầu nối Muse thật, không gọi AI text tự chốt
  if (task.assignee === 'san-pham-win' && !job.split &&
      /(tìm|chốt|danh sách).{0,40}sản phẩm win|sản phẩm win.{0,30}(hôm nay|tuần này)/i.test(task.title + ' ' + (task.note || '')) &&
      !/https?:\/\/[^\s]*tiktok\.com/i.test(task.note || '')) {
    const guide = '🧡 Phần tìm sản phẩm win do chính Muse làm luôn, Khánh Linh không tự chốt danh sách bằng AI text khi chưa có dữ liệu thật (tránh bịa tên/link/giá/hoa hồng).\n\n' +
      'Cách làm:\n1. Mở app Sản phẩm win (nút 🛍 Sản phẩm win hoặc máy tính Giám đốc).\n' +
      '2. Bấm “🧡 Gửi Muse thật tìm sản phẩm”, chọn số lượng/hướng, dán gói việc sang tab sản phẩm win hoặc Văn phòng AI — Quản lý.\n' +
      '3. Muse tìm xong gửi danh sách/file san-pham-win JSON, Huy bấm “📥 Nhận sản phẩm từ Muse” trong app để nhập vào danh sách Khánh Linh, chờ Huy duyệt rồi bấm Tạo ảnh (Thay trang phục).\n\n' +
      'Hoặc bấm “🛍 Tìm sản phẩm win” để Khánh Linh tìm công khai ngay trong app (nguồn công khai có thể bị chặn tùy mạng).';
    const attempts = [...(task.attempts || []),
      { at: Date.now(), provider: 'app', model: 'cầu nối Muse thật', status: 'ok', result: guide, error: '', feedback: job.feedback || '' }].slice(-20);
    updateTask(job.taskId, { status: 'review', runState: null, error: '', result: guide, attempts });
    return;
  }
  updateTask(job.taskId, { status: 'doing', runState: 'running', error: '' });
  try {
    let system, user;
    if (job.split) {
      const roster = staff.map((s) => '- id: ' + s.id + ' | tên: ' + s.name + ' | vai trò: ' + (s.desc || '')).join('\n');
      system = rolePromptFor(member) + COMMON_RULES +
        '\n\nCHIA VIEC JSON: Giám đốc Huy giao một việc chung, bạn phải chia thành các việc nhỏ cho đội. ' +
        'Chỉ trả về JSON đúng dạng {"summary":"tóm tắt cách chia việc","subtasks":[{"title":"tên việc","note":"ghi chú chi tiết để người nhận làm ngay","assignee":"id nhân viên"}]}. ' +
        'Tối đa 8 việc nhỏ, mỗi việc giao cho đúng 1 nhân viên trong danh sách dưới đây, dùng đúng id. Không giao việc cho chính Quản lý trừ khi thật cần. Không viết gì ngoài JSON.\nĐội nhân viên:\n' + roster;
      user = 'Việc chung của Giám đốc Huy:\nTiêu đề: ' + task.title + (task.note ? '\nGhi chú: ' + task.note : '');
    } else {
      system = rolePromptFor(member) + COMMON_RULES;
      user = 'Giám đốc Huy giao cho bạn việc sau:\nTiêu đề: ' + task.title +
        (task.note ? '\nGhi chú / dữ liệu Huy đưa:\n' + task.note : '');
      if (job.feedback) {
        user += '\n\nKết quả lần trước của bạn:\n' + (task.result || '(chưa có)') +
          '\n\nGiám đốc Huy yêu cầu làm lại với góp ý sau:\n' + job.feedback +
          '\nHãy làm lại bản tốt hơn, giữ phần đúng của bản cũ và sửa đúng góp ý.';
      }
    }
    const { text } = await callAI({ system, user, json: job.split, signal: controller.signal, provider, cfg, retryTransient: task.assignee === 'muse-cua-huy-1' });

    const cur = readTasks().find((t) => t.id === job.taskId);
    if (!cur) return; // việc đã bị xóa trong lúc chạy
    const attempts = [...(cur.attempts || []),
      { at: Date.now(), provider, model, status: 'ok', result: text, error: '', feedback: job.feedback || '' }].slice(-20);

    if (job.split) {
      const parsed = parseSplitJson(text);
      if (!parsed) {
        return fail('Quản lý trả về không đúng định dạng chia việc nên chưa tạo được việc nhỏ. Bấm Thử lại, hoặc giao thẳng từng việc cho nhân viên.');
      }
      const validIds = new Set([...staff, ...COMPANY_SPECIAL_STAFF].map((s) => s.id));
      const subs = parsed.subtasks
        .filter((s) => s && String(s.title || '').trim() && validIds.has(String(s.assignee)))
        .slice(0, 8);
      if (!subs.length) {
        return fail('Quản lý chia việc nhưng không việc nhỏ nào khớp nhân viên trong đội. Bấm Thử lại.');
      }
      const now = Date.now();
      const newTasks = subs.map((s, i) => ({
        id: 'viec-' + now + '-' + i + '-' + Math.random().toString(36).slice(2, 7),
        title: String(s.title).trim().slice(0, 200),
        note: String(s.note || '').slice(0, 8000),
        assignee: String(s.assignee),
        status: 'doing',
        createdAt: now + i,
        result: '', error: '', runState: null, attempts: [], feedback: '',
        parentId: job.taskId,
      }));
      const summary = 'Đã chia thành ' + newTasks.length + ' việc nhỏ:\n' +
        newTasks.map((t) => {
          const who = [...staff, ...COMPANY_SPECIAL_STAFF].find((s) => s.id === t.assignee);
          return '- ' + t.title + ' → ' + (who ? who.name : t.assignee);
        }).join('\n') +
        (parsed.summary ? '\n\n' + String(parsed.summary).slice(0, 2000) : '');
      const all = readTasks();
      const idx = all.findIndex((t) => t.id === job.taskId);
      if (idx < 0) return;
      all[idx] = { ...all[idx], status: 'review', runState: null, error: '', result: summary, attempts };
      all.splice(idx + 1, 0, ...newTasks);
      writeTasks(all);
      if (job.autoRun) newTasks.forEach((t) => enqueueRun(t.id, {}));
      return;
    }

    updateTask(job.taskId, { status: 'review', runState: null, error: '', result: text, attempts });
    socialAutoPost(task.assignee, '✅ Mình vừa làm xong việc "' + task.title + '" và đã gửi sếp Huy duyệt. Cả nhà chờ bản chính thức nhé!', { eventKey: 'task-review-' + job.taskId + '-' + attempts.length, tags: ['#VanPhongAI'] });
  } catch (err) {
    if (err.code === 'CANCELLED') {
      updateTask(job.taskId, { status: 'doing', runState: null, error: '' });
      return;
    }
    fail(err.message || ('Lỗi không rõ khi gọi ' + PROVIDER_LABEL[provider] + '. Bấm Thử lại.'));
  }
}


/* ---------- Phase 5: mạng xã hội của văn phòng + người ngoài MÔ PHỎNG ----------
   Cộng đồng mô phỏng chạy hoàn toàn trong app trên máy Huy: nhân viên/bot đăng
   bài khi có việc thật xong, người ngoài là nhân vật hư cấu do app tạo sẵn.
   Không nối Facebook/TikTok thật, không dữ liệu người thật, không tốn API key. */
const SOCIAL_OUTSIDERS = [
  { id: 'ngoai-linh', name: 'Linh Đặng', handle: '@linhdang.style', role: 'Khách mê thời trang', color: '#ec4899', emoji: '👗' },
  { id: 'ngoai-tuan', name: 'Tuấn Anh', handle: '@tuananh.review', role: 'Reviewer TikTok', color: '#0ea5e9', emoji: '🎥' },
  { id: 'ngoai-mai', name: 'Mai Phương', handle: '@maiphuong.shop', role: 'Chủ shop online', color: '#f59e0b', emoji: '🛍️' },
  { id: 'ngoai-hang', name: 'Thu Hằng', handle: '@thuhang.ootd', role: 'Người theo dõi', color: '#8b5cf6', emoji: '✨' },
  { id: 'ngoai-khoa', name: 'Đăng Khoa', handle: '@khoa.editvideo', role: 'Editor video', color: '#10b981', emoji: '🎬' },
  { id: 'ngoai-trang', name: 'Trang Nguyễn', handle: '@trangnguyen', role: 'Khách hàng', color: '#ef4444', emoji: '💄' },
  { id: 'ngoai-phuc', name: 'Hữu Phúc', handle: '@huuphuc.marketing', role: 'Marketer', color: '#6366f1', emoji: '📈' },
  { id: 'ngoai-vy', name: 'Khánh Vy', handle: '@khanhvy.dance', role: 'Fan điệu nhảy', color: '#d946ef', emoji: '💃' },
  { id: 'ngoai-son', name: 'Ngọc Sơn', handle: '@ngocson.store', role: 'Chủ cửa hàng', color: '#14b8a6', emoji: '🏪' },
  { id: 'ngoai-anh', name: 'Phương Anh', handle: '@phuonganh.aff', role: 'Affiliate TikTok Shop', color: '#f97316', emoji: '🔗' },
  { id: 'ngoai-duy', name: 'Quang Duy', handle: '@quangduy.tech', role: 'Fan công nghệ AI', color: '#64748b', emoji: '🤖' },
  { id: 'ngoai-nhi', name: 'Yến Nhi', handle: '@yennhi.fashion', role: 'Stylist', color: '#e11d48', emoji: '👠' },
];
const SOCIAL_STAFF_AUTHORS = {
  'giam-doc': { name: 'Huy — Giám đốc', handle: '@huy.giamdoc', role: 'Giám đốc Văn Phòng AI', color: '#2f3e5c', emoji: '👔', kind: 'director' },
  'quan-ly': { name: 'Minh Anh', handle: '@vanphongai.quanly', role: 'Quản lý', color: '#ef6f8f', emoji: '🧭', kind: 'staff' },
  'san-pham-win': { name: 'Khánh Linh', handle: '@vanphongai.sanphamwin', role: 'Sản phẩm win', color: '#d97706', emoji: '🛍️', kind: 'staff' },
  'hai-anh': { name: 'Thu Hằng', handle: '@vanphongai.haianh', role: 'Video Hải Anh', color: '#7c6bd9', emoji: '🎬', kind: 'staff' },
  'ha-vii': { name: 'Ngọc Mai', handle: '@vanphongai.havii', role: 'Video Hạ Vii', color: '#0d9488', emoji: '🎥', kind: 'staff' },
  'shorts-3d': { name: 'Tuấn Kiệt', handle: '@vanphongai.shorts3d', role: 'Shorts 3D', color: '#0284c7', emoji: '🧊', kind: 'staff' },
  'bien-kich': { name: 'Phương Thảo', handle: '@vanphongai.bienkich', role: 'Biên kịch — Đăng bài', color: '#65a30d', emoji: '✍️', kind: 'staff' },
  'bat-trend': { name: 'Gia Bảo', handle: '@vanphongai.battrend', role: 'Bắt trend TikTok', color: '#ea580c', emoji: '🔥', kind: 'staff' },
  'lap-trinh': { name: 'Quang Minh', handle: '@vanphongai.laptrinh', role: 'Lập trình Studio', color: '#475569', emoji: '💻', kind: 'staff' },
  gemini: { name: 'Gemini', handle: '@vanphongai.gemini', role: 'Nhân viên chatbot', color: '#4f7df9', emoji: '✨', kind: 'bot' },
  muse: { name: 'Muse', handle: '@vanphongai.muse', role: 'Nhân viên chatbot', color: '#d97706', emoji: '🧡', kind: 'bot' },
  'tiep-nhan-video': { name: 'Bảo Trâm', handle: '@vanphongai.khovideo', role: 'Tiếp nhận video', color: '#0f766e', emoji: '🎬', kind: 'staff' },
  'muse-cua-huy-1': { name: 'Muse của huy 1', handle: '@vanphongai.musecuahu1', role: 'Trợ lý chính của Giám đốc', color: '#b45309', emoji: '🧡', kind: 'staff' },
  'phan-tich-thay-mau': { name: 'Muse của huy 1', handle: '@vanphongai.musecuahu1', role: 'Trợ lý chính của Giám đốc · phụ trách Thay mẫu', color: '#b45309', emoji: '🧡', kind: 'staff' },
};
function socialAuthor(id) {
  if (SOCIAL_STAFF_AUTHORS[id]) return { id, ...SOCIAL_STAFF_AUTHORS[id] };
  const o = SOCIAL_OUTSIDERS.find((x) => x.id === id);
  if (o) return { ...o, kind: 'outsider' };
  const member = readStaff().find((x) => x.id === id);
  if (member) return { id, name: member.name, handle: '@vanphongai.' + id, role: member.role || 'Nhân viên Văn Phòng AI', color: '#64748b', emoji: member.emoji || '🙂', kind: 'staff' };
  return { id: id || 'giam-doc', name: 'Văn Phòng AI', handle: '@vanphongai', role: 'Văn Phòng AI', color: '#334155', emoji: '🏢', kind: 'staff' };
}
let socialSeq = 0;
function socialPost(authorId, text, opts = {}) {
  const now = Date.now();
  return {
    id: 'post-' + now + '-' + (++socialSeq) + '-' + Math.random().toString(36).slice(2, 7),
    author: socialAuthor(authorId),
    text: String(text || '').slice(0, 1000),
    tags: Array.isArray(opts.tags) ? opts.tags.slice(0, 6) : [],
    mediaId: opts.mediaId || null,
    eventKey: opts.eventKey || null,
    likes: Array.isArray(opts.likes) ? opts.likes : [],
    comments: Array.isArray(opts.comments) ? opts.comments : [],
    createdAt: opts.createdAt || now,
  };
}
function seedSocial() {
  const now = Date.now();
  const h = 3600 * 1000;
  const posts = [
    socialPost('giam-doc', 'Chào mọi người! Đây là mạng xã hội riêng của Văn Phòng AI — đội nhân viên AI của mình sẽ đăng tiến độ công việc tại đây. Mọi người góp ý thoải mái nhé! 🏢✨', { tags: ['#VanPhongAI', '#AIVietNam'], createdAt: now - 26 * h, likes: ['ngoai-linh', 'ngoai-duy', 'ngoai-vy', 'quan-ly'] }),
    socialPost('ngoai-linh', 'Văn phòng AI này hay quá! Mình đang tìm mẫu váy hoa nhẹ cho mùa nắng, đội mình có gợi ý nào không ạ? 👗🌸', { tags: ['#VayHoa', '#ThoiTrangNu'], createdAt: now - 20 * h, likes: ['ngoai-hang', 'ngoai-nhi'] }),
    socialPost('bat-trend', '🔥 Trend hôm nay: nhạc bắt tai + điệu nhảy tay đơn giản đang lên rất nhanh. Video thời trang nữ quay dọc 9:16, 3 giây đầu phải thật cuốn nhé cả nhà!', { tags: ['#BatTrendTikTok', '#TrendHomNay'], createdAt: now - 14 * h, likes: ['ngoai-vy', 'ngoai-tuan', 'ngoai-anh'] }),
    socialPost('ngoai-vy', 'Điệu nhảy mới này dễ học cực, mong chờ video Hải Anh / Hạ Vii nhảy thử quá đi 💃🎶', { tags: ['#DanceTrend'], createdAt: now - 9 * h, likes: ['ngoai-linh', 'hai-anh'] }),
    socialPost('san-pham-win', '🛍️ Sản phẩm win hôm nay mình ưu tiên áo, váy, đầm và set nguyên bộ dễ lên video gắn giỏ hàng. 18h mình gửi danh sách cho sếp Huy duyệt!', { tags: ['#SanPhamWin', '#TikTokShop'], createdAt: now - 5 * h, likes: ['ngoai-mai', 'ngoai-anh', 'ngoai-son'] }),
    socialPost('ngoai-mai', 'Shop mình cũng đang bán set bộ, video mẫu mặc thật lên đơn tốt hơn hẳn ảnh tĩnh. Đội Văn Phòng AI làm video nhanh thật! 😍', { tags: ['#SetBo', '#BanHangOnline'], createdAt: now - 3 * h, likes: ['ngoai-trang'] }),
    socialPost('tiep-nhan-video', '🎬 Kho video đã sẵn sàng: mọi ảnh/video của Gemini và Muse làm xong đều giao về tay mình kiểm tra, lưu kho rồi mới báo sếp duyệt. Không thất lạc file nào đâu nhé!', { tags: ['#KhoVideo', '#VanPhongAI'], createdAt: now - 1 * h, likes: ['ngoai-khoa', 'muse', 'gemini'] }),
  ];
  posts[1].comments.push({ id: 'cmt-seed-1', author: socialAuthor('bien-kich'), text: 'Váy hoa nhí tông sáng quay ngoài nắng là xinh nhất bạn nhé, mình viết caption giúp luôn nếu cần ✍️', createdAt: now - 19 * h });
  posts[3].comments.push({ id: 'cmt-seed-2', author: socialAuthor('hai-anh'), text: 'Cảm ơn bạn! Mình đang tập điệu này, giữ chuẩn mặt và trang phục luôn nhé 🎬', createdAt: now - 8 * h });
  return { version: 1, posts, notifications: [], lastSimAt: now };
}
function readSocial() {
  fs.mkdirSync(path.dirname(SOCIAL_FILE), { recursive: true });
  if (!fs.existsSync(SOCIAL_FILE)) {
    const seed = seedSocial();
    writeSocial(seed);
    return seed;
  }
  try {
    const data = JSON.parse(fs.readFileSync(SOCIAL_FILE, 'utf8'));
    if (data && Array.isArray(data.posts)) {
      data.notifications = Array.isArray(data.notifications) ? data.notifications : [];
      return data;
    }
  } catch (_) {
    try { fs.copyFileSync(SOCIAL_FILE, SOCIAL_FILE + '.hong-' + Date.now()); } catch (__) {}
  }
  const seed = seedSocial();
  writeSocial(seed);
  return seed;
}
function writeSocial(data) {
  fs.mkdirSync(path.dirname(SOCIAL_FILE), { recursive: true });
  const tmp = SOCIAL_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, SOCIAL_FILE);
}
function socialNotify(data, text) {
  data.notifications.unshift({ id: 'noti-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), text: String(text).slice(0, 300), at: Date.now(), read: false });
  data.notifications = data.notifications.slice(0, 50);
}
// Nhân viên/bot tự đăng bài khi có sự kiện thật trong văn phòng (chống đăng trùng bằng eventKey)
function socialAutoPost(authorId, text, opts = {}) {
  try {
    const data = readSocial();
    if (opts.eventKey && data.posts.some((p) => p.eventKey === opts.eventKey)) return null;
    const post = socialPost(authorId, text, opts);
    data.posts.unshift(post);
    data.posts = data.posts.slice(0, 200);
    writeSocial(data);
    return post;
  } catch (_) { return null; }
}
const SOCIAL_SIM_POSTS = [
  'Mẫu áo này lên video nhìn sang quá, có ai biết phối với chân váy màu gì đẹp không? 👚✨ #ThoiTrangNu',
  'Mình vừa xem video váy hoa của đội Văn Phòng AI, quay rõ nét ghê! #VayHoa #OOTD',
  'Trend nhạc tuần này bắt tai thật sự, quay video bán hàng là hợp luôn 🎶🔥 #BatTrendTikTok',
  'Set nguyên bộ mặc lên gọn dáng, shop mình nhập thêm màu kem rồi nè 🛍️ #SetBo',
  'Ai có mẹo viết caption ngắn mà cuốn không, chia sẻ với mình nhé ✍️ #CaptionHay',
  'Video dọc 9:16 đúng là vua của TikTok Shop, khung hình đầy màn hình xem đã mắt 📱 #TikTokShop',
  'Đầm dự tiệc tông đỏ rượu nhìn sang chảnh quá trời 😍 #DamDep',
  'Đội AI làm việc có tổ chức ghê, có cả người tiếp nhận video riêng luôn 🎬 #VanPhongAI',
];
const SOCIAL_SIM_COMMENTS = [
  'Hay quá bạn ơi! 😍', 'Mình cũng đang hóng mẫu này nè!', 'Đẹp xuất sắc luôn ✨',
  'Cho mình xin link sản phẩm với ạ 🛍️', 'Video này chắc lên xu hướng đó 🔥',
  'Phối màu này xinh ghê!', 'Đội Văn Phòng AI làm nhanh thật!', 'Ủng hộ sếp Huy và cả đội nhé 💪',
];
function socialSimulate(data) {
  // Người ngoài mô phỏng tương tác: thích / bình luận / thỉnh thoảng đăng bài mới.
  // Chạy local, không tốn key. Trả về số tương tác mới.
  const now = Date.now();
  if (now - (data.lastSimAt || 0) < 20000) return 0;
  data.lastSimAt = now;
  let actions = 0;
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const outsider = pick(SOCIAL_OUTSIDERS);
  const recent = data.posts.slice(0, 12);
  const roll = Math.random();
  if (roll < 0.18 || !recent.length) {
    data.posts.unshift(socialPost(outsider.id, pick(SOCIAL_SIM_POSTS)));
    actions++;
  } else {
    const post = pick(recent);
    if (Math.random() < 0.55) {
      if (!post.likes.includes(outsider.id)) {
        post.likes.push(outsider.id);
        actions++;
        if (post.author.kind !== 'outsider') socialNotify(data, outsider.name + ' đã thích bài của ' + post.author.name);
      }
    } else {
      post.comments.push({
        id: 'cmt-' + now + '-' + Math.random().toString(36).slice(2, 6),
        author: socialAuthor(outsider.id), text: pick(SOCIAL_SIM_COMMENTS), createdAt: now,
      });
      actions++;
      if (post.author.kind !== 'outsider') socialNotify(data, outsider.name + ' đã bình luận bài của ' + post.author.name);
    }
  }
  data.posts = data.posts.slice(0, 200);
  return actions;
}
function publicSocial(data) {
  const tags = {};
  data.posts.forEach((p) => {
    (p.tags || []).forEach((t) => { tags[t] = (tags[t] || 0) + 1; });
    (String(p.text).match(/#[\p{L}\p{N}_]+/gu) || []).forEach((t) => { tags[t] = (tags[t] || 0) + 1; });
  });
  return {
    ok: true,
    posts: data.posts,
    outsiders: SOCIAL_OUTSIDERS.map((o) => ({ ...o, kind: 'outsider' })),
    trending: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([tag, count]) => ({ tag, count })),
    notifications: data.notifications,
    unread: data.notifications.filter((n) => !n.read).length,
    note: 'Cộng đồng mô phỏng trong app — người ngoài là nhân vật hư cấu, không nối Facebook/TikTok thật.',
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.webp': 'image/webp', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readJsonBody(req, res, limit, cb) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > limit) req.destroy();
  });
  req.on('end', () => {
    if (!body) return cb({});
    let parsed;
    try { parsed = JSON.parse(body); } catch (_) {
      return sendJson(res, 400, { error: 'JSON không hợp lệ' });
    }
    cb(parsed);
  });
}


/* ============================================================
   Phase 5 — Motion Control + Sản phẩm win tìm thật + Bắt trend luôn tìm
   Chỉ nguồn công khai, không nick/mật khẩu/cookie TikTok.
   AccGiaRe docs 2026-12-20: POST /videos {model:muse-video,prompt,
   duration:5|8|10,aspect_ratio,reference_images:[...]}; docs hiện tại
   không ghi rõ field videos/motion — app gửi thêm videos:[...] như
   workflow Motion Control của AI MUSE Studio đã dùng, và ghi rõ giới
   hạn này trong UI. Nếu provider từ chối, lỗi hiện tiếng Việt, không bịa.
   ============================================================ */
const MOTION_FILE = process.env.MOTION_FILE || path.join(path.dirname(DATA_FILE), 'motion.json');
const WIN_FILE = process.env.WIN_FILE || path.join(path.dirname(DATA_FILE), 'win-products.json');
const WIN_ORDERS_FILE = process.env.WIN_ORDERS_FILE || path.join(path.dirname(DATA_FILE), 'win-orders.json');
const TRENDS_FILE = process.env.TRENDS_FILE || path.join(path.dirname(DATA_FILE), 'trends.json');
const TIKWM_BASE = (process.env.TIKWM_BASE_URL || '').replace(/\/+$/, '');
const WIN_SEARCH_BASE = (process.env.WIN_SEARCH_BASE_URL || '').replace(/\/+$/, '');
const TREND_SEARCH_BASE = (process.env.TREND_SEARCH_BASE_URL || '').replace(/\/+$/, '');
const TIKTOK_TREND_BASE = (process.env.TIKTOK_TREND_BASE_URL || '').replace(/\/+$/, '');
const TREND_INTERVAL_MS = Number(process.env.TREND_INTERVAL_MS || 45 * 60 * 1000);
const PUBLIC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}
function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
const uid = (p) => p + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
function stripTags(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}
function metaContent(html, prop) {
  const re = new RegExp('<meta[^>]+(?:property|name)=["\']' + prop.replace(':', '\\:') +
    '["\'][^>]+content=["\']([^"\']+)["\']', 'i');
  const re2 = new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' +
    prop.replace(':', '\\:') + '["\']', 'i');
  const m = String(html || '').match(re) || String(html || '').match(re2);
  return m ? stripTags(m[1]) : '';
}
async function fetchPublic(url, { timeoutMs = 20000, accept = 'text/html,application/json' } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal, redirect: 'follow',
      headers: { 'User-Agent': PUBLIC_UA, Accept: accept, 'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.6' },
    });
    const text = await resp.text();
    return { ok: resp.ok, status: resp.status, text, url: resp.url || url };
  } finally { clearTimeout(timer); }
}
function productIdFromLink(link) {
  const m = String(link || '').match(/\/(?:pdp|product)\/(\d{6,})/i);
  return m ? m[1] : '';
}
function canonicalLink(link) {
  try {
    const u = new URL(String(link || '').replace(/&amp;/g, '&'));
    const pid = productIdFromLink(u.pathname);
    if (pid && /(^|\.)tiktok\.com$/i.test(u.hostname)) {
      return 'https://shop.tiktok.com/vn/pdp/' + pid;
    }
    u.hash = '';
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'share_app_id',
     'share_link_id', 'timestamp', 'tt_from', 'u_code', 'did', 'iid', 'source', 'enter_method',
     'region', 'locale', 'spm', 'scm', 'fbclid', 'gclid', 'msclkid'].forEach((k) => u.searchParams.delete(k));
    return u.toString().replace(/\/$/, '');
  } catch (_) { return String(link || '').trim(); }
}
function extractTikTokUrl(text) {
  const candidates = String(text || '').match(/https?:\/\/[^\s<>"'()[\]]+/gi) || [];
  for (const raw of candidates) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    try { if (/(^|\.)tiktok\.com$/i.test(new URL(cleaned).hostname)) return cleaned; } catch (_) {}
  }
  return null;
}
function classifyTikTokLink(link) {
  const found = extractTikTokUrl(link);
  if (!found) return 'invalid';
  const u = new URL(found); const host = u.hostname.toLowerCase(); const p = u.pathname.toLowerCase();
  if (host === 'vt.tiktok.com' || host === 'vm.tiktok.com') return 'short';
  if (host === 'shop.tiktok.com' || p.includes('/pdp/') || p.includes('/product/')) return 'shop';
  if (/\/photo\/\d+/.test(p)) return 'photo';
  if (/\/video\/\d+/.test(p)) return 'video';
  return 'other';
}
async function resolveTikTokShort(link) {
  let current = link;
  for (let hop = 0; hop < 5; hop++) {
    let resp;
    try {
      resp = await fetch(current, { redirect: 'manual', headers: { 'User-Agent': PUBLIC_UA, Accept: 'text/html' } });
    } catch (_) { return current; }
    const loc = resp.headers.get('location');
    try { await resp.body?.cancel(); } catch (_) {}
    if (resp.status >= 300 && resp.status < 400 && loc) {
      const next = new URL(loc, current);
      if (!/(^|\.)tiktok\.com$/i.test(next.hostname)) return current;
      current = next.toString();
      if (classifyTikTokLink(current) === 'video') return current;
      continue;
    }
    return resp.url || current;
  }
  return current;
}
async function downloadTikTokNoLogo(link) {
  const extracted = extractTikTokUrl(link);
  if (!extracted) throw new Error('Chỉ nhận link tiktok.com. Dán link video TikTok (vt.tiktok.com/… hoặc tiktok.com/@…/video/…) hoặc tải file video mẫu lên thay thế.');
  const kind = classifyTikTokLink(extracted);
  if (kind === 'shop') throw new Error('Đây là link sản phẩm TikTok Shop, không phải link video. Mở video của sản phẩm, bấm Chia sẻ > Sao chép liên kết rồi dán link video đó, hoặc tải file video mẫu lên.');
  if (kind === 'photo') throw new Error('Đây là bài ảnh TikTok, không có file video để tải. Dán link video hoặc tải file video mẫu lên thay thế.');
  let target = extracted;
  if (kind === 'short' && !TIKWM_BASE) target = await resolveTikTokShort(extracted);
  const attempts = TIKWM_BASE
    ? [{ base: TIKWM_BASE, method: 'GET' }, { base: TIKWM_BASE, method: 'POST' }]
    : [{ base: 'https://www.tikwm.com', method: 'GET' },
       { base: 'https://www.tikwm.com', method: 'POST' },
       { base: 'https://tikwm.com', method: 'GET' }];
  let lastErr = null;
  for (const a of attempts) {
    try {
      const url = a.method === 'GET' ? a.base + '/api/?url=' + encodeURIComponent(target) + '&hd=1' : a.base + '/api/';
      const init = a.method === 'GET'
        ? { headers: { Accept: 'application/json', 'User-Agent': PUBLIC_UA } }
        : { method: 'POST', headers: { Accept: 'application/json', 'User-Agent': PUBLIC_UA, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ url: target, hd: '1' }).toString() };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      let resp;
      try { resp = await fetch(url, { ...init, signal: controller.signal }); }
      finally { clearTimeout(timer); }
      const data = await resp.json().catch(() => ({}));
      const d = data.data || {};
      const play = d.hdplay || d.play || '';
      if (!resp.ok || (data.code !== undefined && data.code !== 0) || !play) {
        if (Array.isArray(d.images) && d.images.length) throw new Error('Đây là bài ảnh TikTok, không có file video. Tải file video mẫu lên thay thế nhé.');
        throw new Error('Dịch vụ tải TikTok trả về HTTP ' + resp.status + (data.msg ? ': ' + String(data.msg).slice(0, 160) : ''));
      }
      const playUrl = /^https?:\/\//.test(play) ? play : a.base + (play.startsWith('/') ? '' : '/') + play;
      const dl = await downloadMediaBuffer(playUrl, 'video');
      if (!(dl.buf.length > 12 && dl.buf.subarray(4, 8).toString('ascii') === 'ftyp')) {
        throw new Error('Máy chủ TikTok trả về file không phải video (có thể bị chặn hoặc link hết hạn).');
      }
      if (dl.buf.length > 40 * 1024 * 1024) throw new Error('Video mẫu quá lớn (>40MB). Cắt ngắn video rồi tải file lên thay thế nhé.');
      return { buf: dl.buf, title: String(d.title || '').slice(0, 160), duration: Number(d.duration || 0) || null };
    } catch (e) { lastErr = e; }
  }
  throw new Error('Không tải được video TikTok này từ nguồn công khai' +
    (lastErr ? ' (' + lastErr.message + ')' : '') +
    '. Video có thể riêng tư, khóa vùng, đã bị xóa, hoặc TikTok/dịch vụ tải đang chặn máy này. Kiểm tra link mở được trên trình duyệt, chờ 1 phút thử lại, hoặc tải file video mẫu lên thay thế.');
}
function saveUploadBuffer(buf, prefix, ext) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const id = prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext;
  fs.writeFileSync(path.join(UPLOADS_DIR, id), buf);
  return id;
}
function readUploadAny(uploadId) {
  if (!uploadId) return null;
  const file = path.join(UPLOADS_DIR, path.basename(String(uploadId)));
  if (!fs.existsSync(file)) return null;
  const buf = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  const mime = { '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
    '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac' }[ext] || 'image/jpeg';
  return { buf, mime, dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64') };
}

/* ----- Motion Control columns ----- */
function readMotion() {
  const d = readJsonFile(MOTION_FILE, { columns: [] });
  return { columns: Array.isArray(d.columns) ? d.columns : [] };
}
function writeMotion(data) { writeJsonFile(MOTION_FILE, { version: 1, columns: data.columns.slice(0, 60) }); }
function publicMotion() {
  const data = readMotion();
  const media = readMedia();
  const tasks = readTasks();
  return {
    columns: data.columns.map((c) => ({
      ...c,
      imageUrl: c.imageUploadId ? '/api/uploads/' + encodeURIComponent(c.imageUploadId) : '',
      outfitItems: motionOutfits(c).map((o) => ({ ...o,
        previewUrl: '/api/uploads/' + encodeURIComponent(o.uploadId) })),
      videoUrl: c.videoUploadId ? '/api/uploads/' + encodeURIComponent(c.videoUploadId) : '',
      results: (c.taskIds || []).map((tid) => {
        const t = tasks.find((x) => x.id === tid);
        const m = t && t.mediaId ? media.find((x) => x.id === t.mediaId) : null;
        return t ? { taskId: tid, status: t.status, runState: t.runState, error: t.error || '',
          kind: t.kind || 'video', outfitIndex: t.outfitIndex || 0, outfitCount: t.outfitCount || 0,
          productName: t.productName || '', productLink: t.productLink || '',
          mediaStatus: t.mediaStatus || '', media: m ? publicMedia(m) : null,
          providerStatus: t.providerStatus || '', providerError: t.providerError || '',
          providerJobId: t.providerJobId || null, uncertainCreate: !!t.uncertainCreate,
          chargeText: t.chargeText || '', providerSubmitAttempts: t.providerSubmitAttempts || 0,
          runStartedAt: t.runStartedAt || null, firstSubmittedAt: t.firstSubmittedAt || null,
          uncertainSince: t.uncertainSince || null, recoveryState: t.recoveryState || null,
          recoveryAttempts: Number(t.recoveryAttempts || 0),
          recoveryMax: MOTION_RECOVERY_MAX, nextRecoveryAt: t.nextRecoveryAt || null,
          lastRecoveryAt: t.lastRecoveryAt || null } : null;
      }).filter(Boolean),
    })),
    studioTasks: tasks.filter((t) => ['motion-image', 'studio-image-text-video', 'studio-outfit-change'].includes(t.origin) ||
      ((t.origin === 'media-edit' || t.origin === 'video-edit') &&
        ['motion-image', 'studio-image-text-video', 'studio-outfit-change'].includes(t.editSourceOrigin))).slice(0, 40).map((t) => {
      const m = t.mediaId ? media.find((x) => x.id === t.mediaId) : null;
      const srcOrigin = t.editSourceOrigin || t.origin;
      return { taskId: t.id, mode: srcOrigin === 'motion-image' ? 'text-image'
          : srcOrigin === 'studio-image-text-video' ? 'image-text-video' : 'outfit-change',
        title: t.title, prompt: t.note || '', status: t.status, runState: t.runState,
        error: t.error || '', mediaStatus: t.mediaStatus || '', aspect: t.aspect,
        quality: t.quality || '', duration: t.duration, provider: t.mediaSource || 'muse',
        characterName: t.characterName || '', productName: t.productName || '', productLink: t.productLink || '', createdAt: t.createdAt,
        providerStatus: t.providerStatus || '', providerError: t.providerError || '',
        providerJobId: t.providerJobId || null, uncertainCreate: !!t.uncertainCreate,
        chargeText: t.chargeText || '', providerSubmitAttempts: t.providerSubmitAttempts || 0,
        runStartedAt: t.runStartedAt || null, firstSubmittedAt: t.firstSubmittedAt || null,
        uncertainSince: t.uncertainSince || null, recoveryState: t.recoveryState || null,
        recoveryAttempts: Number(t.recoveryAttempts || 0),
        recoveryMax: MOTION_RECOVERY_MAX, nextRecoveryAt: t.nextRecoveryAt || null,
        lastRecoveryAt: t.lastRecoveryAt || null,
        media: m ? publicMedia(m) : null };
    }),
    imageTasks: tasks.filter((t) => t.origin === 'motion-image').slice(0, 30).map((t) => {
      const m = t.mediaId ? media.find((x) => x.id === t.mediaId) : null;
      return { taskId: t.id, title: t.title, prompt: t.note || '', status: t.status,
        runState: t.runState, error: t.error || '', mediaStatus: t.mediaStatus || '',
        aspect: t.aspect, quality: t.quality || '', provider: t.mediaSource || 'muse',
        characterName: t.characterName || '', createdAt: t.createdAt,
        media: m ? publicMedia(m) : null };
    }),
    lockedPrompt: MOTION_LOCKED_PROMPT,
    note: 'Ảnh mẫu giữ khuôn mặt/trang phục/background rõ nét; video TikTok mẫu chỉ lấy chuyển động + nhạc gốc, kết thúc nhìn thẳng camera. Mỗi cột chọn nhà cung cấp: Muse (AccGiaRe), Nov AI motion-2.6/3.0 Kling Motion Control khoảng 1.300 Credit/video, hoặc Nov Muse Video: SV58 87 Credit, SV59 135 Credit, SV47 205 Credit, SV51 Pro 446 Credit, SV18 từ 1.820 Credit/4s — đây là video tham chiếu, không phải Motion Control chuyên dụng như Kling. Key dán trong ⚙️ Cài đặt AI → Nov AI.',
  };
}
const MOTION_OUTFIT_MAX = 120;
function motionOutfits(c) {
  const items = Array.isArray(c && c.outfitItems) ? c.outfitItems : [];
  const out = [];
  for (const raw of items) {
    const uploadId = path.basename(String((raw && raw.uploadId) || raw || ''));
    if (!uploadId || out.some((o) => o.uploadId === uploadId)) continue;
    out.push({ uploadId,
      productName: String((raw && raw.productName) || '').trim().slice(0, 240),
      productLink: /^https?:\/\//.test(String((raw && raw.productLink) || ''))
        ? String(raw.productLink).trim().slice(0, 600) : '' });
    if (out.length >= MOTION_OUTFIT_MAX) break;
  }
  if (!out.length && Array.isArray(c && c.outfitUploadIds)) {
    for (const id of c.outfitUploadIds) {
      const uploadId = path.basename(String(id || ''));
      if (uploadId && !out.some((o) => o.uploadId === uploadId)) out.push({ uploadId, productName: '', productLink: '' });
      if (out.length >= MOTION_OUTFIT_MAX) break;
    }
  }
  return out;
}
function cleanNovForm(input, existing) {
  const f = { ...(existing || {}) };
  const src = input && typeof input.novForm === 'object' && input.novForm ? input.novForm : null;
  const idList = (v, max) => [...new Set((Array.isArray(v) ? v : [])
    .map((x) => path.basename(String(x || '')).slice(0, 140)).filter(Boolean))].slice(0, max);
  if (src) {
    if (src.prompts !== undefined) f.prompts = (Array.isArray(src.prompts) ? src.prompts : [])
      .slice(0, 8).map((x) => String(x || '').slice(0, 20000));
    if (src.firstFrameUploadId !== undefined) f.firstFrameUploadId = src.firstFrameUploadId ? path.basename(String(src.firstFrameUploadId)).slice(0, 140) : null;
    if (src.lastFrameUploadId !== undefined) f.lastFrameUploadId = src.lastFrameUploadId ? path.basename(String(src.lastFrameUploadId)).slice(0, 140) : null;
    if (src.refImageUploadIds !== undefined) f.refImageUploadIds = idList(src.refImageUploadIds, 20);
    if (src.refVideoUploadIds !== undefined) f.refVideoUploadIds = idList(src.refVideoUploadIds, 5);
    if (src.refAudioUploadIds !== undefined) f.refAudioUploadIds = idList(src.refAudioUploadIds, 5);
    if (src.refType !== undefined) f.refType = ['image', 'face', 'product'].includes(src.refType) ? src.refType : 'face';
    if (src.negativePrompt !== undefined) f.negativePrompt = String(src.negativePrompt || '').slice(0, 1000);
    if (src.styleText !== undefined) f.styleText = String(src.styleText || '').slice(0, 500);
    if (src.extendLength !== undefined) f.extendLength = Math.max(1, Math.min(40, Math.round(Number(src.extendLength) || 5)));
    if (src.extendStyle !== undefined) f.extendStyle = ['ai_generate', 'loop'].includes(src.extendStyle) ? src.extendStyle : 'ai_generate';
    if (src.audioEnabled !== undefined) f.audioEnabled = src.audioEnabled !== false;
  }
  if (!Array.isArray(f.prompts)) f.prompts = [];
  if (!Array.isArray(f.refImageUploadIds)) f.refImageUploadIds = [];
  if (!Array.isArray(f.refVideoUploadIds)) f.refVideoUploadIds = [];
  if (!Array.isArray(f.refAudioUploadIds)) f.refAudioUploadIds = [];
  if (!['image', 'face', 'product'].includes(f.refType)) f.refType = 'face';
  if (f.audioEnabled === undefined) f.audioEnabled = true;
  return f;
}
function uploadMeta(uploadId) {
  if (!uploadId) return null;
  const file = path.join(UPLOADS_DIR, path.basename(String(uploadId)));
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return { size: fs.statSync(file).size, ext: path.extname(file).toLowerCase() };
}
function cleanMotionColumn(input, existing) {
  const c = existing || { id: uid('motion'), createdAt: Date.now(), taskIds: [], status: 'idle', error: '' };
  if (input.imageUploadId !== undefined) c.imageUploadId = input.imageUploadId ? String(input.imageUploadId).slice(0, 140) : null;
  if (input.videoUploadId !== undefined) c.videoUploadId = input.videoUploadId ? String(input.videoUploadId).slice(0, 140) : null;
  if (input.outfitItems !== undefined || input.outfitUploadIds !== undefined) {
    c.outfitItems = motionOutfits({ outfitItems: input.outfitItems, outfitUploadIds: input.outfitUploadIds })
      .filter((o) => readUpload(o.uploadId));
  } else if (!Array.isArray(c.outfitItems)) c.outfitItems = motionOutfits(c);
  c.outfitUploadIds = c.outfitItems.map((o) => o.uploadId);
  if (input.tiktokUrl !== undefined) c.tiktokUrl = String(input.tiktokUrl || '').trim().slice(0, 600);
  if (input.note !== undefined) c.note = String(input.note || '').trim().slice(0, 3800);
  c.novForm = cleanNovForm(input, c.novForm);
  ['name', 'productName', 'productLink', 'trendName', 'trendLink', 'characterId', 'characterName'].forEach((k) => {
    if (input[k] !== undefined) c[k] = String(input[k] || '').trim().slice(0, 600);
  });
  c.aspect = ['9:16', '16:9', '1:1', '4:5', '4:3', '3:4', '21:9', 'auto'].includes(input.aspect) ? input.aspect : (c.aspect || '9:16');
  // v2.0.13: thoi luong chon theo model (Muse Nov 3-30s) luu thang vao duration
  if (input.duration !== undefined && Number(input.duration) >= 3 && Number(input.duration) <= 30 && !input.durationMode) {
    c.duration = Math.round(Number(input.duration)); c.durationMode = String(c.duration);
  } else {
    c.durationMode = ['10', '15', 'original'].includes(String(input.durationMode))
      ? String(input.durationMode) : (c.durationMode || String(c.duration || 10));
    c.duration = c.durationMode === '15' ? 15
      : c.durationMode === 'original' ? (Number(c.videoDuration) || 10)
      : (Number(c.duration) >= 3 && Number(c.duration) <= 30 ? Math.round(Number(c.duration)) : 10);
  }
  c.quality = ['720p', '1080p', 'original'].includes(input.quality) ? input.quality : (c.quality || '1080p');
  c.provider = ['muse', 'nov'].includes(input.provider) ? input.provider : (c.provider || 'muse');
  c.novUpscale = ['goc', '2k', '4k'].includes(input.novUpscale) ? input.novUpscale : (c.novUpscale || 'goc');
  c.novModel = NOV_MODELS.includes(input.novModel) ? input.novModel : (NOV_MODELS.includes(c.novModel) ? c.novModel : NOV_MODEL);
  c.novMuseMode = ['t2v', 'i2v', 'ref', 'v2v', 'start-end', 'extend'].includes(input.novMuseMode) ? input.novMuseMode : (c.novMuseMode || 'ref');
  c.fps = 30;
  c.count = Math.max(1, Math.min(8, Number(input.count) || c.count || 1));
  c.updatedAt = Date.now();
  return c;
}
function updateMotionColumnForTask(task, patch) {
  if (!task || !task.motionColumnId) return;
  const data = readMotion();
  const col = data.columns.find((c) => c.id === task.motionColumnId);
  if (!col) return;
  Object.assign(col, patch);
  col.updatedAt = Date.now();
  writeMotion(data);
}
async function runMotionColumn(col, { confirmCost }) {
  // v2.0.13: chi doi truong model can (SV51/SV18 chi anh; SV47 ref chi anh/v2v chi video)
  const museInfo = col.provider === 'nov' ? novMuseInfo(col.novModel) : null;
  const form = cleanNovForm({}, col.novForm);
  const mode47 = col.novModel === 'muse-video-2' ? (col.novMuseMode || 'ref') : '';
  const imageOnly = !!(museInfo && !museInfo.videoRef) ||
    (col.novModel === 'muse-video-2' && !['v2v', 'extend'].includes(mode47));
  const videoOnly = col.provider === 'nov' && ['v2v', 'extend'].includes(mode47);
  const textOnly47 = col.provider === 'nov' && mode47 === 't2v';
  const hasFirst = !!(form.firstFrameUploadId || col.imageUploadId);
  const hasRefImgs = form.refImageUploadIds.length > 0 || !!col.imageUploadId || motionOutfits(col).length > 0;
  const hasVideo = !!(form.refVideoUploadIds.length || col.videoUploadId || col.tiktokUrl);
  if (col.provider === 'nov' && museInfo) {
    if (['muse-video-8', 'muse-video-pro'].includes(col.novModel) && !hasFirst && !form.refImageUploadIds.length)
      throw Object.assign(new Error('Model này cần Ảnh đầu khung hoặc Ảnh tham chiếu. Thêm ảnh vào form trước nhé.'), { status: 400 });
    if (['i2v', 'start-end'].includes(mode47) && !hasFirst)
      throw Object.assign(new Error('Chế độ SV47 này cần Ảnh đầu khung' + (mode47 === 'start-end' ? ' và Ảnh cuối khung' : '') + '.'), { status: 400 });
    if (mode47 === 'start-end' && !form.lastFrameUploadId)
      throw Object.assign(new Error('Chế độ Đầu + cuối khung SV47 cần Ảnh cuối khung.'), { status: 400 });
    if (mode47 === 'ref' && !hasRefImgs)
      throw Object.assign(new Error('Chế độ Tham chiếu nhân vật SV47 cần ít nhất 1 ảnh tham chiếu.'), { status: 400 });
    if (['muse-video-7', 'muse-video-2-2'].includes(col.novModel) && !hasRefImgs)
      throw Object.assign(new Error('Model này cần ảnh tham chiếu (ảnh mẫu/trang phục). Thêm ảnh trước nhé.'), { status: 400 });
    if (videoOnly && !hasVideo)
      throw Object.assign(new Error('Chế độ SV47 này cần video mẫu (file hoặc link TikTok).'), { status: 400 });
    // Gioi han file dung Nov, kiem tra truoc khi tru Credit
    const MB = 1024 * 1024;
    const checkFiles = (ids, maxEachMB, label) => ids.forEach((id) => {
      const m = uploadMeta(id);
      if (!m) throw Object.assign(new Error(label + ' không còn trên máy. Thêm lại file rồi tạo lại nhé.'), { status: 400 });
      if (m.size > maxEachMB * MB) throw Object.assign(new Error(label + ' quá lớn: Nov giới hạn ' + maxEachMB + 'MB/file.'), { status: 400 });
    });
    if (col.novModel === 'muse-video-8') {
      const totalImgs = form.refImageUploadIds.length + (form.firstFrameUploadId ? 1 : 0) + (form.lastFrameUploadId ? 1 : 0);
      if (totalImgs > 20) throw Object.assign(new Error('SV59 tối đa 20 ảnh tính cả đầu/cuối khung + tham chiếu. Bỏ bớt ảnh nhé.'), { status: 400 });
      checkFiles(form.refVideoUploadIds, 20, 'Video tham chiếu SV59');
      checkFiles(form.refAudioUploadIds, 30, 'Âm thanh tham chiếu SV59');
    }
    if (col.novModel === 'muse-video-7') {
      const total = form.refImageUploadIds.length + form.refVideoUploadIds.length + form.refAudioUploadIds.length;
      if (total > 10) throw Object.assign(new Error('SV58 tối đa 10 file media cộng lại (ảnh + video + âm thanh). Bỏ bớt file nhé.'), { status: 400 });
      checkFiles([...form.refImageUploadIds, ...form.refVideoUploadIds, ...form.refAudioUploadIds], 40, 'File tham chiếu SV58');
    }
    if (col.novModel === 'muse-video-pro') {
      const total = form.refImageUploadIds.length + (form.firstFrameUploadId ? 1 : 0);
      if (total > 10) throw Object.assign(new Error('SV51 tối đa 10 ảnh tính cả ảnh đầu khung + tham chiếu.'), { status: 400 });
      checkFiles(form.refImageUploadIds, 25, 'Ảnh tham chiếu SV51');
    }
  } else {
    if (!col.imageUploadId) throw Object.assign(new Error('Model này cần ảnh mẫu tham chiếu. Thêm ảnh mẫu trước nhé.'), { status: 400 });
    if (!col.tiktokUrl && !col.videoUploadId) throw Object.assign(new Error('Model này cần link video TikTok mẫu hoặc file video mẫu.'), { status: 400 });
  }
  const outfits = (videoOnly || textOnly47) ? [] : motionOutfits(col);
  const prompts = museInfo
    ? (form.prompts.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8).length
        ? form.prompts.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
        : [String(col.note || '').trim()])
    : [String(col.note || '').trim()];
  const qty = col.provider === 'nov' ? Math.max(1, Math.min(4, Number(col.count) || 1)) : Math.max(1, Number(col.count) || 1);
  const resultCount = qty * prompts.length * Math.max(1, outfits.length);
  const provider = col.provider === 'nov' ? 'nov' : 'muse';
  if (provider === 'nov' && !novKey()) {
    throw Object.assign(new Error('Chưa có Nov AI API key. Vào ⚙️ Cài đặt AI → mục Nov AI, lấy key ở trang API Keys trên nov.ai.vn rồi dán vào app, xong bấm Tạo lại nhé.'),
      { status: 400 });
  }
  const est = mediaCostEstimate('video', col.duration, 'muse');
  const novUnit = novMuseInfo(col.novModel) && Number(col.novAcceptedCost) > 0 ? Number(col.novAcceptedCost) : novModelCost(col.novModel);
  const total = provider === 'nov'
    ? { costB: null, costCredit: novUnit * resultCount,
        text: novModelLabel(col.novModel) + ': khoảng ' + novUnit + ' Credit/video' +
          (novMuseInfo(col.novModel)
            ? ' (' + novMuseInfo(col.novModel).note + '; video tham chiếu, không phải Motion Control chuyên dụng như Kling; app báo giá kiểm tra trước, Nov từ chối thì không trừ Credit)'
            : (col.novModel === 'motion-3.0') ? ' (720p, docs ghi tối đa 7s/video dài 13s)' : ' (tối đa 13s)') +
          (col.novUpscale && col.novUpscale !== 'goc' ? ', nâng ' + col.novUpscale.toUpperCase() + ' cộng thêm phí làm nét theo Nov AI' : '') +
          (readSettings().nov && readSettings().nov.balanceCredit !== null && readSettings().nov.balanceCredit !== undefined
            ? ' Số dư Nov hiện tại: ' + readSettings().nov.balanceCredit + ' Credit.' : ' Số dư Nov chưa rõ.') }
    : estimateTotal(est, resultCount);
  const totalB = total.costB;
  if (!confirmCost) {
    throw Object.assign(new Error('Cần Huy xác nhận chi phí trước khi tạo. Ước tính khoảng ' +
      (provider === 'nov' ? total.costCredit + ' Credit Nov AI' : estimateTotalText(total)) +
      ' cho TỔNG ' + resultCount + ' kết quả video Motion Control ' + col.duration + 's' +
      (outfits.length ? ' (1 ảnh mẫu × ' + outfits.length + ' ảnh trang phục × ' + col.count + ' lượt/trang phục, mỗi trang phục một kết quả riêng)' : '') +
      (provider === 'nov' ? ' (lỗi phía Nov AI được hoàn Credit theo chính sách Nov AI).'
        : ' (đối soát theo thực tế, lỗi phía máy chủ được hoàn token theo chính sách AccGiaRe).')),
      { status: 409, needConfirmCost: true, estimate: { ...total, text: provider === 'nov' ? total.text : est.text, resultCount, outfitCount: outfits.length, provider } });
  }
  const data = readMotion();
  const cur = data.columns.find((c) => c.id === col.id) || col;
  cur.status = 'preparing'; cur.error = ''; writeMotion(data);
  try {
    if (!imageOnly && !cur.videoUploadId && cur.tiktokUrl) {
      const dl = await downloadTikTokNoLogo(cur.tiktokUrl);
      cur.videoUploadId = saveUploadBuffer(dl.buf, 'motion-video', '.mp4');
      cur.videoTitle = dl.title || '';
      cur.videoDuration = dl.duration || null;
    }
    const tasks = readTasks();
    const newIds = [];
    const segDurations = provider === 'nov' && novMuseInfo(cur.novModel)
      ? [cur.novModel === 'muse-video-pro' ? 10
        : mode47 === 'extend' ? Math.max(1, Math.min(40, Math.round(Number(form.extendLength) || 5)))
        : Math.min(novMuseInfo(cur.novModel).durMax, Math.max(novMuseInfo(cur.novModel).durMin,
          Math.round(videoOnly ? (Number(cur.videoDuration) || 10) : (Number(cur.duration) || 10))))]
      : provider === 'nov'
      ? [Math.min(13, Math.max(3, Math.round(Number(cur.videoDuration) || cur.duration || 10)))]
      : cur.durationMode === '15' ? [10, 5]
      : cur.durationMode === 'original' && cur.videoDuration > 10
        ? Array.from({ length: Math.ceil(cur.videoDuration / 10) },
            (_, i) => Math.min(10, Math.max(5, Math.ceil(cur.videoDuration - i * 10))))
        : [Math.min(10, Math.max(5, Math.round(cur.duration || 10)))];
    const outfitList = outfits.length ? outfits : [null];
    for (let oi = 0; oi < outfitList.length; oi++) {
     const outfit = outfitList[oi];
     for (let pi = 0; pi < prompts.length; pi++) {
     for (let i = 0; i < qty; i++) {
      for (let seg = 0; seg < segDurations.length; seg++) {
      const task = {
        id: uid('viec'), title: '🎬 Motion Control' + (outfit ? ' · trang phục ' + (oi + 1) + '/' + outfitList.length : '') +
          (prompts.length > 1 ? ' · mô tả ' + (pi + 1) + '/' + prompts.length : '') + (qty > 1 ? ' #' + (i + 1) : '') +
          (cur.videoTitle ? ': ' + cur.videoTitle.slice(0, 80) : ''),
        note: prompts[pi] || '', novForm: form, promptIndex: pi + 1, promptCount: prompts.length, assignee: 'motion-control', status: 'doing', createdAt: Date.now(),
        result: '', error: '', runState: null, attempts: [], feedback: '', parentId: null,
        kind: 'video', mediaSource: provider, aspect: cur.aspect === '4:5' ? '9:16' : cur.aspect,
        refVideoSeconds: Math.round(Number(cur.videoDuration) || segDurations[seg] || 10),
        duration: segDurations[seg], segment: seg + 1, segments: segDurations.length,
        productName: (outfit && outfit.productName) || cur.productName || '',
        productLink: (outfit && outfit.productLink) || cur.productLink || '',
        trendName: cur.trendName || '', trendLink: cur.trendLink || '',
        characterName: cur.characterName || '',
        outfitUploadId: outfit ? outfit.uploadId : null,
        outfitIndex: outfit ? oi + 1 : 0, outfitCount: outfits.length,
        refUploadId: cur.imageUploadId,
        refUploadIds: outfit ? [cur.imageUploadId, outfit.uploadId] : [cur.imageUploadId],
        refVideoUploadId: imageOnly ? null : cur.videoUploadId,
        tiktokUrl: imageOnly ? '' : (cur.tiktokUrl || ''), motionColumnId: cur.id, quality: cur.quality,
        mediaId: null, providerJobId: null, providerJobKind: null,
        novUpscale: cur.novUpscale || 'goc', novModel: cur.novModel || NOV_MODEL, novMuseMode: cur.novMuseMode || 'ref',
        novCostCredit: provider === 'nov' ? novUnit : null, novConfirmedCost: provider === 'nov' ? novUnit : null,
        mediaStatus: '🎬 Motion Control đang chuẩn bị…', origin: 'motion',
        creatorName: 'Thanh Tùng (Motion Control)', costConfirmed: true,
      };
      if (segDurations.length > 1) task.title += ' · đoạn ' + (seg + 1) + '/' + segDurations.length;
       tasks.unshift(task); newIds.push(task.id);
      }
     }
     }
    }
    writeTasks(tasks);
    cur.taskIds = [...newIds, ...(cur.taskIds || [])].slice(0, 40);
    cur.status = 'running'; cur.error = ''; cur.updatedAt = Date.now();
    writeMotion(data);
    newIds.forEach((id) => enqueueRun(id, {}));
    return { taskIds: newIds, resultCount, outfitCount: outfits.length, estimate: { ...total, resultCount, outfitCount: outfits.length, provider } };
  } catch (e) {
    cur.status = 'error'; cur.error = e.message; cur.updatedAt = Date.now();
    writeMotion(data);
    throw e;
  }
}

/* ----- Kết nối v1.4.2: win/trend/nhân vật -> Motion, caption, duyệt, Telegram ----- */
const APPROVAL_FILE = process.env.APPROVAL_FILE || path.join(path.dirname(DATA_FILE), 'approvals.json');
const TELEGRAM_API_BASE = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, '');
function readApprovals() {
  const d = readJsonFile(APPROVAL_FILE, { items: [] });
  return { items: Array.isArray(d.items) ? d.items : [] };
}
function writeApprovals(d) { writeJsonFile(APPROVAL_FILE, { version: 1, items: d.items.slice(-500) }); }
async function downloadImageToUpload(url) {
  if (/^data:image\/(png|jpeg|webp);base64,/.test(url || '')) {
    const m = url.match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 16 * 1024 * 1024) throw new Error('Ảnh sản phẩm trống/quá lớn');
    return saveUploadBuffer(buf, 'win-product', m[1] === 'png' ? '.png' : m[1] === 'webp' ? '.webp' : '.jpg');
  }
  const dl = await downloadMediaBuffer(url, 'image');
  const ext = extFor('image', dl.contentType, url);
  return saveUploadBuffer(dl.buf, 'win-product', ext);
}
/* v1.5.0: sản phẩm win -> TẠO ẢNH Thay trang phục trước.
   Ảnh sản phẩm luôn là TRANG PHỤC, không tạo cột Motion video từ sản phẩm. */
async function winProductsToOutfits(products) {
  const outfits = []; const failed = [];
  for (const product of products) {
    const imgs = normalizeWinImages(product);
    if (!imgs.length) {
      failed.push({ productId: product.id, productName: product.name,
        error: 'Sản phẩm chưa có ảnh thật nên chưa chuyển sang Thay trang phục được. Bổ sung ảnh thật rồi bấm Tạo ảnh lại nhé.' });
      continue;
    }
    let got = 0;
    for (const img of imgs) {
      try {
        const uploadId = await downloadImageToUpload(img);
        outfits.push({ uploadId, previewUrl: '/api/uploads/' + encodeURIComponent(uploadId),
          productId: product.id, productName: product.name, productLink: product.link || '' });
        got++;
      } catch (_) { /* ảnh hỏng bỏ qua, còn ảnh khác vẫn nạp */ }
    }
    if (!got) failed.push({ productId: product.id, productName: product.name,
      error: 'Chưa tải được ảnh thật của sản phẩm này (nguồn ảnh bị chặn/lỗi). Thử lại sau hoặc bổ sung link/ảnh khác nhé.' });
  }
  return { outfits, failed };
}

/* v2.0.24: chuan hoa moi dinh dang anh san pham win da dung:
   chuoi data URL/https, {image_url}/{url}/{data}/{image},
   base64 tran khong prefix (loi ao dai Bich Van 23/12/2026). */
function normalizeWinImage(x) {
  let u = typeof x === 'string' ? x : (x && (x.image_url || x.url || x.data || x.image || ''));
  u = String(u || '').trim();
  if (!u || u.length >= 6 * 1024 * 1024) return '';
  if (/^https?:\/\//.test(u) || /^data:image\/(png|jpeg|webp);base64,/.test(u)) return u;
  if (/^[A-Za-z0-9+/=\r\n]+$/.test(u) && u.length > 100) {
    const b = u.replace(/\s+/g, '');
    if (b.startsWith('/9j/')) return 'data:image/jpeg;base64,' + b;
    if (b.startsWith('iVBOR')) return 'data:image/png;base64,' + b;
    if (b.startsWith('UklGR')) return 'data:image/webp;base64,' + b;
  }
  return '';
}
function normalizeWinImages(raw) {
  const out = [];
  const push = (x) => { const u = normalizeWinImage(x); if (u && !out.includes(u)) out.push(u); };
  (Array.isArray(raw && raw.images) ? raw.images : []).forEach(push);
  if (raw) { push(raw.image_url); push(raw.image); }
  return out.slice(0, 12);
}
function importWinProducts(rawList, source, extra) {
  extra = extra || {};
  const data = readWin(); const added = []; const products = [];
  (Array.isArray(rawList) ? rawList : []).slice(0, 60).forEach((raw) => {
    let p = cleanWinProduct({ ...raw, source: extra.source || raw.source || source,
      approvalStatus: extra.approvalStatus || raw.approvalStatus || '', winCode: extra.winCode || raw.winCode || '' });
    if (!p && raw && raw.name && /^https?:\/\//.test(raw.link || raw.url || '')) {
      // JSON Huy/bot gửi: giữ món kể cả khi tên không tự phân loại được
      const images = normalizeWinImages(raw);
      p = { id: raw.id || uid('win'), name: stripTags(raw.name).slice(0, 240),
        link: canonicalLink(raw.link || raw.url), price: stripTags(raw.price || '').slice(0, 60),
        images: images.slice(0, 12), image_url: images[0] || '',
        commission_note: stripTags(raw.commission_note || '') || 'Hoa hồng chưa xác minh',
        sold_note: stripTags(raw.sold_note || '').slice(0, 120),
        category: raw.category || 'váy', foundAt: Date.now(), source: extra.source || source,
        image_note: images.length ? '' : 'Chưa có ảnh thật',
        approvalStatus: extra.approvalStatus || '', winCode: extra.winCode || '', motionColumnId: null };
    }
    if (!p) return;
    const exist = data.products.find((x) => canonicalLink(x.link) === canonicalLink(p.link));
    if (exist) {
      // Nhận lại món cũ: bổ sung ảnh/giá còn thiếu, món từng bị bỏ duyệt
      // hiện lại ở Chờ tạo ảnh thay vì biến mất; không ghi đè mất món cũ.
      const imgs = [...new Set([...(exist.images || []), ...(p.images || [])])].slice(0, 12);
      if (imgs.length !== (exist.images || []).length || (!exist.image_url && imgs.length)) { exist.images = imgs; exist.image_url = normalizeWinImage(exist.image_url) || imgs[0] || ''; exist.image_note = imgs.length ? '' : exist.image_note; }
      if (!exist.price && p.price) exist.price = p.price;
      if (exist.approvalRejected || exist.approvalStatus === 'rejected') {
        exist.approvalRejected = false; exist.approvalStatus = 'pending';
      }
      products.push(exist); return;
    }
    data.products.unshift(p); added.push(p); products.push(p);
  });
  data.unseen = Number(data.unseen || 0) + added.length; if (added.length) data.lastError = ''; writeWin(data);
  return { added, products };
}
/* v1.5.5: cầu nối sản phẩm win — Telegram bot-không-thấy-bot khiến app
   không đọc được danh sách bot khác đăng lên kênh. Muse đăng file
   san-pham-win-YYYY-MM-DD.json lên cầu nối key /san-pham-win-latest;
   nút nhận thử Telegram trước, không thấy thì tự lấy cầu nối, Huy vẫn
   chỉ ấn một nút, không dán/tải tay. */
const WIN_BRIDGE_BASE = (process.env.WIN_BRIDGE_BASE ||
  'https://kvdb.io/KxjNkzttcek3QJ537RQuLB').replace(/\/+$/, '');
/* v2.0.24: tu nhan san pham win qua cau noi moi 30 giay khi app mo.
   Chi tai day du khi manifest doi (hash), loi mang lan sau thu lai. */
const WIN_BRIDGE_AUTO_MS = Number(process.env.WIN_BRIDGE_AUTO_MS || 30000);
let winBridgeAutoState = { intervalSec: Math.round(WIN_BRIDGE_AUTO_MS / 1000) || 30,
  lastCheckAt: null, lastReceiveAt: null, lastAdded: 0, lastTotal: 0,
  lastError: '', lastManifestHash: '' };
let winBridgeAutoRunning = false;
function winBridgeManifestHash(parsed) {
  try { return crypto.createHash('sha256').update(JSON.stringify(parsed)).digest('hex'); }
  catch (_) { return ''; }
}
function persistWinBridgeAuto() {
  try {
    const d = readWin();
    d.bridgeAuto = { ...winBridgeAutoState };
    writeWin(d);
  } catch (_) {}
}
async function fetchWinBridgeJson(key) {
  let resp;
  try {
    resp = await fetch(WIN_BRIDGE_BASE + '/' + key,
      { signal: AbortSignal.timeout(Number(process.env.WIN_BRIDGE_TIMEOUT_MS || 12000)) });
  } catch (e) {
    throw new Error('Không liên lạc được cầu nối sản phẩm win (mạng/máy chủ): ' + e.message +
      '. Huy kiểm tra mạng rồi bấm lại nút nhận nhé.');
  }
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error('Cầu nối sản phẩm win báo lỗi HTTP ' + resp.status +
    '. Huy thử bấm lại sau ít phút nhé.');
  const text = await resp.text();
  try { return JSON.parse(text); } catch (_) {
    if (/^data:image\//.test(text.trim())) return text.trim();
    throw new Error('Cầu nối sản phẩm win trả dữ liệu không đọc được. Huy báo Muse kiểm tra lại danh sách hôm nay nhé.');
  }
}
async function fetchWinBridgeLatest(opts) {
  const auto = !!(opts && opts.auto);
  const parsed = await fetchWinBridgeJson('san-pham-win-latest');
  winBridgeAutoState.lastCheckAt = Date.now();
  if (!parsed) { winBridgeAutoState.lastError = ''; return null; }
  const manifestHash = winBridgeManifestHash(parsed);
  const savedHash = winBridgeAutoState.lastManifestHash ||
    ((readWin().bridgeAuto || {}).lastManifestHash || '');
  if (auto && manifestHash && manifestHash === savedHash) {
    winBridgeAutoState.lastManifestHash = manifestHash;
    winBridgeAutoState.lastError = '';
    return { total: winBridgeAutoState.lastTotal || 0, added: 0, date: '',
      products: [], source: 'bridge', unchanged: true };
  }
  let list = Array.isArray(parsed) ? parsed : (parsed.products || parsed.items || []);
  // Manifest tách món: {date, count, split:true}, từng món ở
  // san-pham-win-latest-0..N-1; món có bridge_image_count thì ảnh tách ở
  // san-pham-win-latest-<i>-img-<j>, app ghép lại đủ ảnh.
  if ((!Array.isArray(list) || !list.length) && parsed.split && Number(parsed.count) > 0) {
    list = [];
    const count = Math.min(Number(parsed.count), 60);
    for (let i = 0; i < count; i++) {
      const item = await fetchWinBridgeJson('san-pham-win-latest-' + i);
      if (!item || typeof item !== 'object') continue;
      const product = item.product && typeof item.product === 'object' ? item.product : item;
      const imgCount = Number(product.bridge_image_count || item.bridge_image_count || 0);
      if (imgCount > 0) {
        const images = [];
        for (let j = 0; j < Math.min(imgCount, 12); j++) {
          const img = await fetchWinBridgeJson('san-pham-win-latest-' + i + '-img-' + j);
          if (!img) continue;
          const u = normalizeWinImage(img);
          if (u) images.push(u);
        }
        if (images.length) { product.images = images; product.image_url = images[0]; }
      }
      list.push(product);
    }
  }
  if (!Array.isArray(list) || !list.length) return null;
  let date = '';
  const dm = String(parsed.date || parsed.ngay || '').match(/(\d{4})-(\d{2})-(\d{2})/);
  if (dm) date = dm[3] + '/' + dm[2] + '/' + dm[1];
  else if (parsed.date) date = String(parsed.date).slice(0, 20);
  list.forEach((prod) => {
    if (prod && typeof prod === 'object') {
      const imgs = normalizeWinImages(prod);
      if (imgs.length) { prod.images = imgs; prod.image_url = imgs[0]; }
    }
  });
  const out = importWinProducts(list, 'Cầu nối Muse — đợt link sản phẩm win hôm nay');
  winBridgeAutoState.lastManifestHash = manifestHash;
  winBridgeAutoState.lastReceiveAt = Date.now();
  winBridgeAutoState.lastAdded = out.added.length;
  winBridgeAutoState.lastTotal = out.products.length;
  winBridgeAutoState.lastError = '';
  persistWinBridgeAuto();
  return { total: out.products.length, added: out.added.length, date,
    products: out.added, source: 'bridge' };
}

async function autoWinBridgeTick() {
  if (winBridgeAutoRunning) return null;
  winBridgeAutoRunning = true;
  try {
    const out = await fetchWinBridgeLatest({ auto: true });
    winBridgeAutoState.lastError = '';
    return out;
  } catch (e) {
    winBridgeAutoState.lastCheckAt = Date.now();
    winBridgeAutoState.lastError = String((e && e.message) || e).slice(0, 200);
    return null;
  } finally { winBridgeAutoRunning = false; }
}
async function telegramApi(method, params) {
  const token = readSettings().telegram.botToken;
  if (!token) throw Object.assign(new Error('Chưa nhập token bot Telegram trong Cài đặt AI.'), { status: 400 });
  let resp;
  try {
    resp = await fetch(TELEGRAM_API_BASE + '/bot' + token + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params || {}),
    });
  } catch (e) {
    throw Object.assign(new Error('Không liên lạc được Telegram (mạng/máy chủ): ' + e.message), { status: 502 });
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.ok === false) {
    const desc = String(data.description || ('HTTP ' + resp.status));
    const code = resp.status;
    const friendly = /unauthorized/i.test(desc) || code === 401
      ? 'Token bot Telegram không đúng hoặc đã bị thu hồi. Dán lại đúng token bot trong Cài đặt AI (mục Telegram).'
      : code === 403
      ? 'Bot chưa có quyền đăng vào kênh/chat này (Telegram 403: ' + desc + '). Huy thêm bot làm QUẢN TRỊ VIÊN kênh chung và bật quyền Đăng bài (Post messages), rồi bấm Gửi tin kiểm tra Telegram.'
      : code === 400 && /chat not found/i.test(desc)
      ? 'Chat ID không đúng hoặc bot chưa được thêm vào kênh/chat đó (Telegram 400 chat not found). Kiểm tra chat ID dạng -100… của kênh chung và thêm bot vào kênh làm quản trị viên.'
      : code === 400
      ? 'Telegram từ chối yêu cầu (400: ' + desc + '). Kiểm tra lại token bot + chat ID trong Cài đặt AI.'
      : 'Telegram báo lỗi: ' + desc;
    throw Object.assign(new Error(friendly),
      { status: code === 401 ? 401 : 502, telegramErrorCode: code, telegramDescription: desc });
  }
  return data.result;
}
async function telegramDownloadFile(fileId) {
  const token = readSettings().telegram.botToken;
  const info = await telegramApi('getFile', { file_id: fileId });
  const resp = await fetch(TELEGRAM_API_BASE + '/file/bot' + token + '/' + info.file_path);
  if (!resp.ok) throw new Error('Không tải được file từ Telegram (HTTP ' + resp.status + ')');
  return Buffer.from(await resp.arrayBuffer());
}
async function checkTelegram(opts) {
  const latest = !!(opts && opts.latest);
  const settings = readSettings();
  const tg = settings.telegram;
  if (!tg.botToken) throw Object.assign(new Error('Chưa nhập token bot Telegram trong Cài đặt AI (mục Telegram). Không gửi token qua chat.'), { status: 400 });
  // Một nút nhận danh sách mới nhất: offset âm đọc 100 tin gần nhất trên kênh
  // mà không xác nhận/nuốt tin của Muse; 409 conflict thì chờ rồi thử lại.
  let updates = null; let lastErr = null;
  for (let attempt = 0; attempt < 4 && !updates; attempt++) {
    try {
      updates = await telegramApi('getUpdates', {
        offset: latest ? -100 : (tg.offset || 0), timeout: 0, limit: 100,
        allowed_updates: ['message', 'channel_post', 'edited_message', 'edited_channel_post'] });
    } catch (e) {
      lastErr = e;
      if (e.telegramErrorCode !== 409 && !/conflict/i.test(e.message || '')) throw e;
      await sleepMs(Number(process.env.TELEGRAM_RETRY_MS || 1500));
    }
  }
  if (!updates) throw Object.assign(new Error(
    'Telegram đang bận (Conflict: một nơi khác đang đọc cùng bot). App đã thử lại 4 lần mà chưa đọc được, tin trên kênh không bị mất — Huy bấm Nhận đợt link sản phẩm win hôm nay lại sau ít phút nhé.'),
    { status: 502, telegramConflict: true });
  let maxId = tg.offset || 0;
  const seen = new Set(tg.seen || []);
  const freshProducts = []; const columns = []; const ideaSets = []; const shortsVideos = []; let messages = 0;
  const winSeenLinks = new Set(); let winListDate = '';
  for (const u of Array.isArray(updates) ? updates : []) {
    maxId = Math.max(maxId, Number(u.update_id || 0) + 1);
    const kind = u.channel_post ? 'channel_post' : u.edited_channel_post ? 'edited_channel_post'
      : u.edited_message ? 'edited_message' : 'message';
    const msg = u.message || u.channel_post || u.edited_message || u.edited_channel_post;
    if (!msg) continue;
    const chatId = msg.chat && msg.chat.id !== undefined ? String(msg.chat.id) : '';
    const chatUser = msg.chat && msg.chat.username ? '@' + msg.chat.username : '';
    const wantChat = String(tg.chatId || '').trim();
    if (wantChat && chatId && chatId !== wantChat && chatUser.toLowerCase() !== wantChat.toLowerCase()) continue;
    const attachmentId = (msg.video && msg.video.file_id) || (msg.document && msg.document.file_id) || '';
    const bodyHash = crypto.createHash('sha1').update(String(msg.text || msg.caption || '') + '|' + attachmentId).digest('hex').slice(0, 12);
    const key = chatId + ':' + msg.message_id + ':' + kind + ':' + bodyHash;
    if (!latest && seen.has(key)) continue;
    seen.add(key); messages++;
    const text = String(msg.text || msg.caption || '');
    try {
      if (/WINREQ-[A-Z0-9]{5}/i.test(text) && !/KẾT QUẢ SẢN PHẨM WIN|ĐÃ GỬI XONG/i.test(text)) {
        try { await getTwoMuse().importTelegramMessages([{ text, chatId, messageId: msg.message_id, updateId: u.update_id }]); } catch (_) {}
        continue;
      }
      const shortsCodeM = text.match(/\b(SHORTS-[A-Z0-9]{4,})\b/i);
      const videoAttachment = msg.video || (msg.document &&
        (/^video\//i.test(msg.document.mime_type || '') ||
         /\.(mp4|mov|webm)$/i.test(msg.document.file_name || '')) ? msg.document : null);
      if (shortsCodeM && videoAttachment && videoAttachment.file_id) {
        const code = shortsCodeM[1].toUpperCase();
        const shorts = readShorts();
        const job = shorts.jobs.find((j) => String(j.code || '').toUpperCase() === code);
        if (job && !job.mediaId) {
          const buf = await telegramDownloadFile(videoAttachment.file_id);
          if (!buf.length) throw new Error('File video Shorts từ Telegram bị trống.');
          const hash = crypto.createHash('sha256').update(buf).digest('hex');
          let entry = readMedia().find((m) => m.hash === hash);
          const originalName = String(videoAttachment.file_name || (code + '.mp4')).slice(0, 160);
          if (!entry) {
            const extMatch = originalName.match(/\.(mp4|mov|webm)$/i);
            const ext = extMatch ? '.' + extMatch[1].toLowerCase() : '.mp4';
            const saved = saveResultFile(buf, { kind: 'video', title: 'Shorts 3D ' + code, ext });
            entry = registerMedia({ id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
              type: 'video', source: 'telegram', sourceLabel: 'Muse qua Telegram',
              creator: 'Tuấn Kiệt (Shorts 3D)', creatorId: 'shorts-3d', origin: 'shorts-telegram',
              taskId: null, shortsCode: code, prompt: job.topic, model: 'realtoon-shorts (Muse)',
              filePath: saved.rel, fileName: path.basename(saved.rel), originalName,
              size: buf.length, hash,
              width: Number(videoAttachment.width) || null,
              height: Number(videoAttachment.height) || null,
              codec: videoCodec(buf), duration: Number(videoAttachment.duration) || null,
              aspect: '9:16', status: 'review', createdAt: Date.now(), providerJobId: null,
              telegramMessageId: msg.message_id || null });
          }
          job.mediaId = entry.id; job.status = 'received'; job.receivedAt = Date.now();
          job.telegramResultMessageId = msg.message_id || null;
          job.telegramReceiveError = '';
          writeShorts(shorts);
          shortsVideos.push({ code, entry: publicMedia(entry) });
          socialAutoPost('tiep-nhan-video', '📥 Mình vừa nhận video Shorts 3D ' + code +
            ' từ Muse qua Telegram, đã lưu kho ket-qua. Chờ sếp Huy duyệt! 🎬',
            { eventKey: 'media-' + entry.id, mediaId: entry.id, tags: ['#Shorts3D'] });
        }
        continue;
      }
      if (/GỢI Ý CHỦ ĐỀ CHO TUẤN KIỆT/i.test(text)) {
        const out = importShortsIdeasText(text, 'Telegram tự động');
        if (out.set) ideaSets.push(out.set);
        continue;
      }
      if (msg.document && /\.json$/i.test(msg.document.file_name || '')) {
        const buf = await telegramDownloadFile(msg.document.file_id);
        const parsed = JSON.parse(buf.toString('utf8'));
        if (parsed && parsed.kind === 'vpai-two-muse-win-request') {
          try { await getTwoMuse().importTelegramMessages([{ json: parsed, text: msg.caption || '', chatId, messageId: msg.message_id, updateId: u.update_id }]); } catch (_) {}
          continue;
        }
        const list = Array.isArray(parsed) ? parsed : (parsed.products || []);
        const dateM = String(msg.document.file_name || '').match(/(\d{4})-(\d{2})-(\d{2})/);
        if (dateM) winListDate = dateM[3] + '/' + dateM[2] + '/' + dateM[1];
        else if (parsed.date) { const d = String(parsed.date).match(/(\d{4})-(\d{2})-(\d{2})/); if (d) winListDate = d[3] + '/' + d[2] + '/' + d[1]; }
        const out = importWinProducts(list, 'Telegram bot sản phẩm win (file JSON)');
        out.products.forEach((p) => winSeenLinks.add(canonicalLink(p.link)));
        freshProducts.push(...out.added);
      } else if (/tiktok\.com/i.test(text)) {
        let image = '';
        if (Array.isArray(msg.photo) && msg.photo.length) {
          const buf = await telegramDownloadFile(msg.photo[msg.photo.length - 1].file_id);
          image = 'data:image/jpeg;base64,' + buf.toString('base64');
        }
        const parsed = parseClaudeWinText(text);
        const list = (!parsed.error && parsed.products.length) ? parsed.products
          : [{ name: (text.split('\n')[0] || 'Sản phẩm win từ Telegram').slice(0, 240),
              link: (text.match(/https?:\/\/[^\s]+/) || [''])[0] }];
        if (image && list.length && !(list[0].images || []).length) {
          list[0].images = [image]; list[0].image_url = image;
        }
        const out = importWinProducts(list, 'Telegram bot sản phẩm win');
        out.products.forEach((p) => winSeenLinks.add(canonicalLink(p.link)));
        if (!winListDate && msg.date) winListDate = new Date(msg.date * 1000).toLocaleDateString('vi-VN');
        freshProducts.push(...out.added);
      }
    } catch (e) { /* một tin hỏng không chặn các tin còn lại */ }
  }
  if (!latest) {
    const cur = readSettings();
    cur.telegram.offset = maxId;
    cur.telegram.seen = [...seen].slice(-500);
    writeSettings(cur);
  }
  return { messages, products: freshProducts, columns, ideaSets, shortsVideos,
    winReceived: { total: winSeenLinks.size, added: freshProducts.length, date: winListDate },
    note: 'Giới hạn Telegram bot-không-thấy-bot: app chỉ nhận được gợi ý/video nếu bot trong Cài đặt thật sự nhìn thấy tin/file đó qua getUpdates. Nếu không thấy MP4 kết quả, Huy tải file từ kênh rồi bấm Nhận video Shorts về kho như cũ. Bot văn phòng nên là quản trị viên kênh chung; bot chỉ đọc được chat/kênh mà token có quyền đọc.' };
}

/* ----- Cầu nối Shorts 3D realtoon (Tuấn Kiệt) ----- */
const SHORTS_FILE = process.env.SHORTS_FILE || path.join(path.dirname(DATA_FILE), 'shorts.json');
function readShorts(){const d=readJsonFile(SHORTS_FILE,{jobs:[],ideaRequests:[],ideaSets:[],daily:[]});return{
  jobs:Array.isArray(d.jobs)?d.jobs:[],
  ideaRequests:Array.isArray(d.ideaRequests)?d.ideaRequests:[],
  ideaSets:Array.isArray(d.ideaSets)?d.ideaSets:[],
  daily:Array.isArray(d.daily)?d.daily:[]};}
function writeShorts(d){writeJsonFile(SHORTS_FILE,{version:3,jobs:(d.jobs||[]).slice(0,100),
  ideaRequests:(d.ideaRequests||[]).slice(0,50),ideaSets:(d.ideaSets||[]).slice(0,20),
  daily:(d.daily||[]).slice(0,160)});}
function publicShorts(){
  const media=readMedia(); const d=readShorts();
  const renderJobs={}; try{readRenderGpu().jobs.forEach(j=>{renderJobs[j.code]=j;});}catch(_){}
  const enrich=(x)=>{
    const rj=x.code?renderJobs[String(x.code).toUpperCase()]:null;
    const secs=parseDurationSeconds(x.durationSeconds||x.duration,60);
    const est=rj&&rj.apiSegments&&rj.apiSegments.length
      ? {durationSeconds:rj.durationSeconds,segments:rj.apiSegments.length,estimatedCostB:rj.estimatedCostB}
      : apiEstimateForSeconds(secs);
    const pub=rj?publicRenderJob(rj):null;
    const wh=rj?(media.find(m=>m.id===rj.mediaId)||media.find(m=>m.shortsCode===rj.code&&!isInternalReplaceSegment(m))):null;
    return {...x,apiEstimate:est,apiStatus:rj?rj.status:'',apiMode:rj?(rj.mode||''):'',
      apiCostApproved:!!(rj&&rj.costApproved),
      apiProgress:pub?pub.progress:null,
      apiProgressPercent:pub?pub.progressPercent:null,
      apiEtaSeconds:pub?pub.etaSeconds:null,apiEtaText:pub?pub.etaText:'',
      apiInWarehouse:!!(rj&&(rj.mediaId||rj.mediaFile||wh)),
      apiMedia:wh?publicMedia(wh):null};
  };
  const daily=d.daily.map(enrich);
  return {jobs:d.jobs.map(j=>{
    const m=j.mediaId?media.find(x=>x.id===j.mediaId):null;
    const status=m?(m.status==='done'?'approved':'received'):(j.status||'sent');
    return enrich({...j,status,media:m?publicMedia(m):null});
  }),ideaRequests:d.ideaRequests,ideaSets:d.ideaSets,
  daily, dailyEnabled: readSettings().dailyShorts !== false, scriptProvider: cleanScriptProvider(readSettings().scriptProvider), dailyDuration: dailyDurationSpec(todayKeyBangkok()),
  dailyToday: daily.find((x) => x.date === todayKeyBangkok() && x.autoDaily !== false && !x.manual) || null,
  dailyTodayList: daily.filter((x) => x.date === todayKeyBangkok()),
  characterStyle: cleanCharacterStyle(readSettings().shortsCharacterStyle), characterStyles: CHARACTER_STYLES,
  genre: cleanGenre(readSettings().shortsGenre), genres: SHORTS_GENRES, haoCharacter: HAO_CHARACTER,
  skill: savedSkill(), skills: SHORTS_SKILLS,
  shortsVoice: cleanShortsVoice(readSettings().shortsVoice),
  accVoices: SHORTS_ACC_VOICES, novVoices: NOV_VOICE_IDS, novVoiceVariants: NOV_VOICE_VARIANTS,
  novBalanceCredit: (readSettings().nov || {}).balanceCredit ?? null,
  novHasKey: !!novKey(), voiceSample: SHORTS_VOICE_SAMPLE,
  voiceSampleCostCredit: novVoiceEstimateCredit(SHORTS_VOICE_SAMPLE),
  voicePreviewsCached: cachedVoicePreviews()};
}
function parseShortsIdeas(raw){
  const text=String(raw||'').replace(/\r\n?/g,'\n').trim();
  if(!/GỢI Ý CHỦ ĐỀ CHO TUẤN KIỆT/i.test(text)) return {error:'Chưa thấy dòng mở đầu “GỢI Ý CHỦ ĐỀ CHO TUẤN KIỆT”. Huy dán nguyên khối Muse trả lời nhé.'};
  const codeM=text.match(/Mã\s*:\s*(IDEA-[A-Z0-9]{4,})/i)||text.match(/\b(IDEA-[A-Z0-9]{4,})\b/i);
  if(!codeM) return {error:'Chưa thấy mã “Mã: IDEA-xxxxx” trong khối gợi ý. Huy kiểm tra rồi dán lại nguyên khối nhé.'};
  const ideas=[];
  for(const line of text.split('\n')){
    const m=line.trim().match(/^(?:\d+\s*[.)-]\s*)?(.+?)\s*\|\s*Hook\s*:\s*(.+?)\s*\|\s*([^|]+?)\s*\|\s*(.+)$/i);
    if(!m) continue;
    const title=m[1].replace(/^\*\*|\*\*$/g,'').trim();
    if(!title||/gợi ý chủ đề/i.test(title)) continue;
    ideas.push({title:title.slice(0,240),hook:m[2].trim().slice(0,600),
      duration:m[3].trim().slice(0,60),why:m[4].trim().slice(0,800)});
  }
  if(!ideas.length) return {error:'Chưa đọc được ý nào. Mỗi ý cần đúng dạng: 1. Tên ý | Hook: … | 10 giây | vì sao hợp. Text đã dán vẫn giữ nguyên để Huy sửa.'};
  return {code:codeM[1].toUpperCase(),ideas:ideas.slice(0,10)};
}
function importShortsIdeasText(raw, source) {
  const parsedIdeas = parseShortsIdeas(raw);
  if (parsedIdeas.error) return parsedIdeas;
  const data = readShorts();
  const request = data.ideaRequests.find((r) => r.code === parsedIdeas.code);
  const warning = request ? '' :
    '⚠️ Mã ' + parsedIdeas.code + ' không khớp yêu cầu nào trong app, em vẫn nhận gợi ý để Huy dùng.';
  if (request) { request.status = 'received'; request.receivedAt = Date.now(); }
  const set = { id: uid('ideas'), code: parsedIdeas.code, ideas: parsedIdeas.ideas,
    warning, source: source || 'dán tay', createdAt: Date.now() };
  data.ideaSets = [set, ...data.ideaSets.filter((x) => x.code !== set.code)];
  writeShorts(data);
  return { set, warning };
}
async function sendTelegramText(text, verifyParts) {
  const tg = readSettings().telegram;
  if (!tg.botToken) {
    throw Object.assign(new Error('Chưa nhập token bot Telegram trong Cài đặt AI (mục Telegram) nên app CHƯA gửi được. Dán token bot rồi bấm Gửi tin kiểm tra Telegram.'),
      { status: 400, needTelegramConfig: true });
  }
  if (!tg.chatId) {
    throw Object.assign(new Error('Chưa nhập Chat ID kênh/chat chung trong Cài đặt AI (mục Telegram) nên app CHƯA gửi được — để trống chat ID thì app không biết gửi vào đâu. Nhập chat ID dạng -100… rồi bấm Gửi tin kiểm tra Telegram.'),
      { status: 400, needTelegramConfig: true });
  }
  const full = String(text || '');
  const parts = (verifyParts && verifyParts.length ? verifyParts : [full.slice(0, 60)]).filter(Boolean);
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    last = await telegramApi('sendMessage', { chat_id: tg.chatId, text: full });
    const echoed = last && typeof last.text === 'string' ? last.text : '';
    // v1.4.6: gói IDEA từng tới kênh chỉ còn mã. Kiểm chứng tin Telegram
    // trả về chứa đủ tiêu đề/mã/trường; thiếu thì gửi lại nguyên gói một lần.
    if (!last || !last.message_id) {
      throw Object.assign(new Error('Telegram không xác nhận đã đăng tin (không có message_id) nên app coi như CHƯA gửi được. Kiểm tra quyền đăng của bot trong kênh rồi thử Gửi tin kiểm tra Telegram.'),
        { status: 502, telegramNoConfirm: true });
    }
    if (!echoed || parts.every((part) => echoed.includes(part))) {
      if (last) { last.sentTextLength = full.length; last.verifiedFullText = !!echoed; }
      return last;
    }
  }
  throw Object.assign(new Error('Telegram đã nhận tin nhưng nội dung trên kênh bị rút gọn, chưa đủ gói đầy đủ. App đã thử gửi lại nguyên gói; Huy kiểm tra quyền đăng của bot trong kênh hoặc dán gói tay dự phòng.'),
    { status: 502, telegramTruncated: true });
}

/* ----- v1.6.3: quy trình hoạt hình hằng ngày -----
   Ngay khi Huy mở máy/mở app: hôm nay chưa có kịch bản thì Phương Thảo
   tự viết 1 kịch bản hoạt hình 2 phút bằng GEMINI (không Muse AccGiaRe,
   không lịch Muse tự viết), không cần Huy duyệt, chuyển Tuấn Kiệt gửi
   gói SHORTS qua cầu nối kvdb key shorts-daily-request (+ Telegram copy
   nếu đã cấu hình) để Muse phía tab Shorts nhận render 24fps kể cả khi
   Huy tắt app sau đó. Chống trùng theo ngày (Asia/Bangkok). */
function todayKeyBangkok(now) {
  if (!now && /^\d{4}-\d{2}-\d{2}$/.test(process.env.DAILY_SHORTS_TODAY || '')) {
    return process.env.DAILY_SHORTS_TODAY; // chỉ dùng khi test
  }
  const d = new Date((now || new Date()).toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }));
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}
/* v1.6.3 Huy chốt: hôm nay 20/12/2026 Phương Thảo chỉ viết kịch bản
   10 giây để test, bắt đầu từ mai 21/12/2026 là 2 phút mỗi ngày. */
const DAILY_SHORTS_TEST_DATE = '2026-12-20';
function dailyDurationSpec(date) {
  if (date === DAILY_SHORTS_TEST_DATE) {
    return { label: '10 giây', seconds: 10, test: true, words: '25–35',
      beats: 'mốc giây 0:00–0:10, mỗi beat 2–3 giây',
      note: 'Bản test 10 giây hôm nay 20/12/2026; từ mai 21/12/2026 là 2 phút mỗi ngày.' };
  }
  return { label: '2 phút', seconds: 120, test: false, words: '260–320',
    beats: 'mốc giây 0:00–2:00, mỗi beat 5–10 giây',
    note: 'Kịch bản 2 phút mỗi ngày (từ 21/12/2026).' };
}
function manualDurationSpec(seconds) {
  const sec = Math.max(5, Math.min(600, Math.round(Number(seconds) || 60)));
  const label = sec === 60 ? '1 phút' : sec === 120 ? '2 phút'
    : sec % 60 === 0 ? (sec / 60) + ' phút' : sec + ' giây';
  const end = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  const words = Math.max(10, Math.round(sec * 2.2)) + '–' + Math.max(15, Math.round(sec * 2.7));
  return { label, seconds: sec, test: false, words,
    beats: 'mốc giây 0:00–' + end + ', mỗi beat 5–10 giây',
    note: 'Kịch bản gửi tay ' + label + ' theo yêu cầu của Huy (ngoài gói tự động hằng ngày).' };
}
const SHORTS_BRIDGE_BASE = (process.env.SHORTS_BRIDGE_BASE || WIN_BRIDGE_BASE).replace(/\/+$/, '');
async function putShortsBridge(key, obj) {
  let resp;
  try {
    resp = await fetch(SHORTS_BRIDGE_BASE + '/' + key + '?_=' + Date.now(), {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
      body: JSON.stringify(obj),
      signal: AbortSignal.timeout(Number(process.env.SHORTS_BRIDGE_TIMEOUT_MS || 15000)),
    });
  } catch (e) {
    throw new Error('Không liên lạc được cầu nối Tuấn Kiệt (mạng/máy chủ): ' + e.message +
      '. Huy kiểm tra mạng rồi bấm Thử lại nhé.');
  }
  if (!resp.ok) throw new Error('Cầu nối Tuấn Kiệt báo lỗi HTTP ' + resp.status +
    ' khi PUT key ' + key + '. Huy bấm Gửi lại gói đầy đủ sau ít phút nhé.');
  return true;
}
async function getShortsBridge(key) {
  let resp;
  try {
    resp = await fetch(SHORTS_BRIDGE_BASE + '/' + key + '?_=' + Date.now(), {
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
      signal: AbortSignal.timeout(Number(process.env.SHORTS_BRIDGE_TIMEOUT_MS || 15000)),
    });
  } catch (e) {
    throw new Error('Không đọc lại được cầu nối Tuấn Kiệt để kiểm chứng key ' + key + ' (mạng/máy chủ): ' + e.message);
  }
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error('Cầu nối Tuấn Kiệt báo lỗi HTTP ' + resp.status + ' khi GET kiểm chứng key ' + key + '.');
  const text = await resp.text();
  try { return JSON.parse(text); } catch (_) { return text; }
}
function scriptEndSpec(seconds) {
  const sec = Math.max(1, Math.round(Number(seconds) || 120));
  const label = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  return { label, re: new RegExp(label.replace(':', '\\:') + '\\b') };
}
function scriptIsComplete(script, seconds) {
  const text = String(script || '');
  return text.length > 80 && scriptEndSpec(seconds).re.test(text);
}
function splitTextChunks(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length ? out : [''];
}
/* v1.6.7: cầu nối kvdb là nguồn chính chứa kịch bản ĐẦY ĐỦ. Value lớn thì
   tách script + packageText thành chunk keys, key chính là manifest:
   { ..., split:true, scriptLength, scriptComplete:true, scriptSha256,
     scriptChunks:[{key,index,total,length}], packageChunks:[...] }
   Muse đọc manifest rồi GET từng chunk, nối text theo index là đủ bản.
   PUT xong BẮT BUỘC GET lại kiểm chứng đúng mã/ngày/độ dài/hash/beat cuối
   mới được báo đã gửi; đọc ra gói cũ/sai thì lỗi, không thành công giả. */
async function publishDailyBridgeVerified(payload) {
  const chunkChars = Math.max(500, Math.min(4000, Number(process.env.SHORTS_BRIDGE_CHUNK_CHARS || 3000)));
  const script = String(payload.script || '');
  const packageText = String(payload.packageText || '');
  const scriptSha256 = crypto.createHash('sha256').update(script).digest('hex');
  const bridgeNonce = crypto.randomBytes(8).toString('hex');
  const styleRef = payload.characterStyle && payload.characterStyle.referenceImage &&
    payload.characterStyle.referenceImage.dataUrl ? payload.characterStyle.referenceImage : null;
  const narrationDataUrl = typeof payload.narrationAudioDataUrl === 'string' ? payload.narrationAudioDataUrl : '';
  let payloadClean = styleRef ? { ...payload, characterStyle: { ...payload.characterStyle,
    referenceImage: { name: styleRef.name, dataUrl: '', split: true } } } : { ...payload };
  if (narrationDataUrl) payloadClean = { ...payloadClean, narrationAudioDataUrl: '', narrationAudioSplit: true };
  const base = { ...payloadClean, bridgeNonce, appVersion: VERSION, scriptLength: script.length,
    scriptComplete: scriptIsComplete(script, payload.durationSeconds),
    scriptSha256, packageLength: packageText.length };
  if (!base.scriptComplete) {
    throw new Error('Kịch bản chưa đủ tới beat cuối ' + scriptEndSpec(payload.durationSeconds).label +
      ' nên Tuấn Kiệt chưa gửi cầu nối. Huy bấm Thử lại để Phương Thảo viết tiếp cho đủ nhé.');
  }
  let manifest = { ...base, split: false };
  let chunkCount = 0;
  if (true) { // v1.6.7: luôn tách chunk nhỏ, manifest nhẹ, script-0/package-0 luôn có
    const scriptChunks = splitTextChunks(script, chunkChars);
    const packageChunks = splitTextChunks(packageText, chunkChars);
    const scriptMeta = []; const packageMeta = [];
    for (let i = 0; i < scriptChunks.length; i++) {
      const key = 'shorts-daily-request-script-' + i;
      await putShortsBridge(key, { code: payload.code, date: payload.date, bridgeNonce,
        index: i, total: scriptChunks.length, text: scriptChunks[i] });
      scriptMeta.push({ key, index: i, total: scriptChunks.length, length: scriptChunks[i].length });
    }
    for (let i = 0; i < packageChunks.length; i++) {
      const key = 'shorts-daily-request-package-' + i;
      await putShortsBridge(key, { code: payload.code, date: payload.date, bridgeNonce,
        index: i, total: packageChunks.length, text: packageChunks[i] });
      packageMeta.push({ key, index: i, total: packageChunks.length, length: packageChunks[i].length });
    }
    let referenceMeta = [];
    if (styleRef) {
      const refChunks = splitTextChunks(styleRef.dataUrl, chunkChars);
      for (let i = 0; i < refChunks.length; i++) {
        const key = 'shorts-daily-request-reference-' + i;
        await putShortsBridge(key, { code: payload.code, date: payload.date, bridgeNonce,
          index: i, total: refChunks.length, text: refChunks[i] });
        referenceMeta.push({ key, index: i, total: refChunks.length, length: refChunks[i].length });
      }
    }
    let narrationMeta = [];
    if (narrationDataUrl) {
      const nChunks = splitTextChunks(narrationDataUrl, chunkChars);
      for (let i = 0; i < nChunks.length; i++) {
        const key = 'shorts-daily-request-narration-' + i;
        await putShortsBridge(key, { code: payload.code, date: payload.date, bridgeNonce,
          index: i, total: nChunks.length, text: nChunks[i] });
        narrationMeta.push({ key, index: i, total: nChunks.length, length: nChunks[i].length });
      }
    }
    chunkCount = scriptMeta.length + packageMeta.length + referenceMeta.length + narrationMeta.length;
    manifest = { ...base, split: true, script: '', packageText: '',
      scriptChunks: scriptMeta, packageChunks: packageMeta, referenceChunks: referenceMeta,
      narrationChunks: narrationMeta,
      note: 'Bản đầy đủ ở cầu nối: GET từng scriptChunks/packageChunks rồi nối text theo index.' };
  }
  await putShortsBridge('shorts-daily-request', manifest);
  // GET kiểm chứng: đúng mã/ngày, ghép chunk đủ script/package, hash khớp.
  const got = await getShortsBridge('shorts-daily-request');
  const fail = (why) => { throw new Error('Cầu nối Tuấn Kiệt chưa nhận đúng gói đầy đủ (' + why +
    '). App chưa báo thành công; Huy bấm “Gửi lại gói hôm nay đầy đủ” để gửi lại nhé.'); };
  if (!got || typeof got !== 'object') fail('đọc lại không thấy gói');
  if (got.code !== payload.code) fail('đọc lại vẫn là mã cũ ' + (got.code || 'không mã') + ', chưa phải ' + payload.code);
  if (got.date !== payload.date) fail('đọc lại sai ngày ' + (got.date || 'trống'));
  if (got.bridgeNonce !== bridgeNonce) fail('đọc lại không đúng lượt gửi mới (nonce lệch, có thể gói cũ/ghi đè)');
  let gotScript = String(got.script || '');
  let gotPackage = String(got.packageText || '');
  if (got.split) {
    const joinChunks = async (meta, kind) => {
      if (!Array.isArray(meta) || !meta.length) fail('manifest thiếu ' + kind + 'Chunks');
      const parts = [];
      for (const m of [...meta].sort((a, b) => a.index - b.index)) {
        const c = await getShortsBridge(m.key);
        if (!c || c.code !== payload.code || c.date !== payload.date || c.bridgeNonce !== bridgeNonce || typeof c.text !== 'string') {
          fail('chunk ' + m.key + ' sai mã/ngày hoặc thiếu text');
        }
        parts.push(c.text);
      }
      return parts.join('');
    };
    gotScript = await joinChunks(got.scriptChunks, 'script');
    gotPackage = await joinChunks(got.packageChunks, 'package');
  }
  if (styleRef) {
    const parts = [];
    for (const m of [...(got.referenceChunks || [])].sort((a,b)=>a.index-b.index)) {
      const c = await getShortsBridge(m.key);
      if (!c || c.code !== payload.code || c.bridgeNonce !== bridgeNonce || typeof c.text !== 'string') fail('chunk ảnh mẫu ' + m.key + ' sai/thiếu');
      parts.push(c.text);
    }
    if (parts.join('') !== styleRef.dataUrl) fail('ảnh mẫu tham chiếu đọc lại chưa đủ');
  }
  if (narrationDataUrl) {
    const parts = [];
    for (const m of [...(got.narrationChunks || [])].sort((a,b)=>a.index-b.index)) {
      const c = await getShortsBridge(m.key);
      if (!c || c.code !== payload.code || c.bridgeNonce !== bridgeNonce || typeof c.text !== 'string') fail('chunk giọng đọc narration sai/thiếu');
      parts.push(c.text);
    }
    if (parts.join('') !== narrationDataUrl) fail('giọng đọc narration đọc lại chưa đủ');
  }
  if (gotScript !== script) fail('script đọc lại dài ' + gotScript.length + '/' + script.length + ' ký tự, chưa đủ');
  if (gotPackage !== packageText) fail('packageText đọc lại chưa đủ');
  if (got.scriptLength !== script.length || got.scriptComplete !== true) fail('manifest chưa ghi scriptLength/scriptComplete đúng');
  if (crypto.createHash('sha256').update(gotScript).digest('hex') !== scriptSha256) fail('hash script không khớp');
  if (!scriptIsComplete(gotScript, payload.durationSeconds)) {
    fail('script đọc lại chưa tới beat cuối ' + scriptEndSpec(payload.durationSeconds).label);
  }
  return { verified: true, verifiedAt: Date.now(), bridgeNonce, scriptLength: script.length,
    scriptComplete: true, split: !!manifest.split, chunkCount };
}
function splitTelegramPackage(packageText, code) {
  const limit = 3800;
  const chunks = splitTextChunks(String(packageText || ''), limit - 120);
  return chunks.map((chunk, i) =>
    'GÓI SHORTS [' + code + '] — phần ' + (i + 1) + '/' + chunks.length +
    ' (bản đầy đủ ở cầu nối shorts-daily-request)\n' + chunk);
}
let dailyShortsRunning = false;
function dailyRecordPatch(date, patch, recId) {
  const data = readShorts();
  let rec = recId ? data.daily.find((x) => x.id === recId)
    : data.daily.find((x) => x.date === date && x.autoDaily !== false && !x.manual);
  if (!rec) { rec = { id: recId || uid('daily'), date, status: 'idle', createdAt: Date.now() }; data.daily.unshift(rec); }
  Object.assign(rec, patch, { updatedAt: Date.now() });
  writeShorts(data);
  return rec;
}
async function runDailyShorts(opts) {
  const force = !!(opts && opts.force);
  const resend = !!(opts && opts.resend);
  const resendRec = (opts && opts.resendCode) ? readShorts().daily.find((x) => x.code === String(opts.resendCode)) : null;
  const manual = resendRec ? !!resendRec.manual : !!(opts && opts.manual);
  const manualTopic = String((opts && opts.topic) || (resendRec && resendRec.topic) || '').trim().slice(0, 1000);
  const manualScript = String((opts && opts.script) || '').trim();
  const sel = reconcileSkillSelection(
    (opts && opts.skill) || (resendRec && resendRec.skill),
    (opts && opts.genre) || (resendRec && resendRec.genre),
    (opts && opts.characterStyle) || (resendRec && resendRec.characterStyle));
  const skill = sel.skill, genre = sel.genre, characterStyle = sel.characterStyle;
  const horror = skill.id === 'hoat-hinh-kinh-di';
  const stickmanSkill = skill.id === 'stickman-director';
  saveSkillSelectionDefaults(sel, opts);
  const date = todayKeyBangkok();
  const settings = readSettings();
  const scriptMode = cleanScriptProvider((opts && opts.scriptProvider) || (resendRec && resendRec.scriptProviderMode) || settings.scriptProvider);
  const voiceSel = cleanShortsVoice((opts && opts.voiceSelection) || (resendRec && resendRec.voiceSelection) || settings.shortsVoice);
  const confirmNovVoice = !!(opts && opts.confirmNovVoice);
  if (settings.dailyShorts === false && !force && !manual) {
    return { skipped: true, reason: 'off', date,
      message: 'Quy trình kịch bản hoạt hình hằng ngày đang tắt.' };
  }
  const spec = resendRec ? manualDurationSpec(resendRec.durationSeconds || 60) : manual ? manualDurationSpec(opts && opts.durationSeconds) : dailyDurationSpec(date);
  const existing = resendRec || (manual ? null : readShorts().daily.find((x) => x.date === date && x.autoDaily !== false && !x.manual));
  // v1.6.3: hôm nay đã gửi gói 2 phút (bản cũ) thì vẫn cho viết/gửi lại
  // bản test 10 giây hôm nay, không bị chống trùng chặn.
  // Bản ghi cũ v1.6.2 chưa có trường duration = gói 2 phút.
  const durationMismatch = !!(existing && existing.script &&
    (existing.durationSeconds ? existing.durationSeconds !== spec.seconds
      : ((existing.duration || '2 phút') !== spec.label)));
  if (existing && existing.status === 'sent' && !durationMismatch && !resend && !resendRec) {
    return { skipped: true, reason: 'duplicate', date, record: existing,
      message: 'Hôm nay (' + date + ') Phương Thảo đã viết và Tuấn Kiệt đã gửi kịch bản ' +
        spec.label + ' ' + (existing.code || '') + ' rồi, không viết trùng.' };
  }
  if (dailyShortsRunning) {
    return { skipped: true, reason: 'running', date, record: existing || null,
      message: 'Phương Thảo đang viết kịch bản hôm nay, chờ một chút nhé.' };
  }
  dailyShortsRunning = true;
  let recId = existing && existing.id ? existing.id : null;
  if (manual && !resendRec) {
    recId = uid('daily');
    const d0 = readShorts();
    d0.daily.unshift({ id: recId, date, manual: true, autoDaily: false, status: 'writing',
      topic: manualTopic, duration: spec.label, durationSeconds: spec.seconds, characterStyle, genre, skill,
      createdAt: Date.now() });
    writeShorts(d0);
  }
  try {
    let rec = durationMismatch ? {} : (existing || {});
    const previousCode = durationMismatch && existing ? (existing.code || '') : '';
    // Gửi lại sau lỗi cầu nối/Telegram: giữ nguyên kịch bản + mã đã viết, không viết lại tốn quota
    if (!(rec.script && rec.code)) {
      dailyRecordPatch(date, { status: 'writing', error: '', provider: scriptMode === 'muse' ? 'muse' : 'gemini',
        scriptProviderMode: scriptMode, providerAttempts: [], providerError: '', fallbackFrom: '',
        writer: 'Phương Thảo (Biên kịch)', startedAt: Date.now(),
        duration: spec.label, durationSeconds: spec.seconds, test: spec.test, manual, autoDaily: !manual, topic: manualTopic, characterStyle, genre, skill,
        ...(previousCode ? { previousCode } : {}) }, recId);
      const recentTitles = readShorts().daily.filter((x) => x.title && x.date !== date)
        .slice(0, 14).map((x) => '- ' + x.title).join('\n');
      const system = ROLE_PROMPTS['bien-kich'] + (horror ? HORROR_SKILL_RULES : stickmanSkill ? STICKMAN_SKILL_RULES : '') +
        '\n\nHôm nay là ' + date + '. Bạn tự viết kịch bản của ngày hôm nay, Giám đốc Huy không cần duyệt.';
      const user = horror
        ? 'Viết 1 kịch bản video HOẠT HÌNH KINH DỊ dọc 9:16 dài đúng ' + spec.label +
          ' theo kỹ năng horror-toon-shorts.\n' + genreText(genre) + '\n' +
          'Yêu cầu trình bày đúng cấu trúc:\n' +
          'Tiêu đề: <tên video kinh dị ngắn, rợn người>\n' +
          'Hook: <câu mở 3 giây đầu: tình huống chết người hoặc câu hỏi rợn người>\n' +
          'Nhân vật chính: Hạo, 17 tuổi, học sinh cấp 3, tò mò nhưng nhát, áo mưa vàng sẫm + khăn đỏ + đèn pin (CỐ ĐỊNH, không đổi)\n' +
          'Nhân vật phụ/ma: <tự sáng tạo nguyên bản cho câu chuyện này, mô tả ngắn>\n' +
          'Luật chơi/lời nguyền: <1 luật đơn giản, dễ nhớ, hậu quả rõ>\n' +
          'Bối cảnh: <bối cảnh đêm mưa nguyên bản của câu chuyện này>\n' +
          'Kịch bản theo cảnh (' + spec.beats + '): 3-5 cảnh leo thang, mỗi cảnh ghi bối cảnh, Hạo/phụ/ma làm gì (hành động run/tremble/fall/crawl/ghost-float/lunge/point/coverFace), hiệu ứng (rain/fog/flicker/lightning/vignette), đạo cụ (wheel/well/door/lantern/gravestone nếu hợp), góc máy (zoom chậm/rung/đuổi/cận/cắt nhanh), Lời đọc: "...", Phụ đề: "..."' +
          (genre.captionEn ? ', Phụ đề Anh: "..." (captionEn ngắn)' : '') + ', Âm thanh: <mưa/sấm/gõ cửa/tim đập/im lặng trước cú hù>\n' +
          'Bắt buộc có đoạn đếm ngược 5…4…3…2…1 hoặc lựa chọn sinh tử gần cuối (ghi rõ mốc giây, số đếm hiện to giữa khung), và cú hù cuối ở 2-3 giây cuối: mặt ma lao cận camera rồi cắt đen, hoặc kết mở luật chơi chưa kết thúc. Beat cuối phải chạm mốc ' + scriptEndSpec(spec.seconds).label + '.\n' +
          'Tổng lời đọc khoảng ' + spec.words + ' từ tiếng Việt, giọng nam trầm tốc độ bình thường (đoạn đếm ngược có thể thì thầm), render 720x1280/24fps.\n' +
          'Truyện gốc 100%, không máu me chi tiết, không sao chép video mẫu, không thương hiệu/logo/tiền thật.' +
          (recentTitles ? '\nTránh trùng các chủ đề gần đây:\n' + recentTitles : '')
        : stickmanSkill
        ? 'Viết 1 kịch bản video STICKMAN dọc 9:16 dài đúng ' + spec.label +
          ' theo skill Stickman Video Director, phong cách ' + characterStyle.stickman.code + ' · ' + characterStyle.stickman.label + '.\n' +
          skillText(skill, genre, characterStyle) + '\n' +
          'Yêu cầu trình bày đúng cấu trúc:\n' +
          'Tiêu đề: <tên video ngắn, gây tò mò>\n' +
          'Hook: <câu mở 3 giây đầu>\n' +
          'Nhân vật: <1-3 nhân vật người que giữ nhất quán, mô tả màu/nét đúng phong cách>\n' +
          'Bối cảnh: <cảnh vật 2D đúng phong cách ' + characterStyle.stickman.code + '>\n' +
          'Kịch bản theo beat (' + spec.beats + '): mỗi beat ghi cảnh 2D, nhân vật 3D chuyển động thật làm gì (đi/chạy vung tay chân, quay đầu, biểu cảm), góc máy, Lời đọc: "...", Phụ đề: "...", SFX: <' + characterStyle.stickman.sfx + '>\n' +
          'Tổng lời đọc khoảng ' + spec.words + ' từ tiếng Việt, ' + characterStyle.stickman.voice + ', render 720x1280/24fps.\n' +
          'Truyện gốc, không thương hiệu/logo/tiền thật, kết thúc có câu chốt đáng nhớ.' +
          (recentTitles ? '\nTránh trùng các chủ đề gần đây:\n' + recentTitles : '')
        : 'Viết 1 kịch bản video hoạt hình 3D dọc 9:16 dài đúng ' + spec.label +
          (spec.test ? ' (bản test hôm nay, từ mai là 2 phút mỗi ngày)' : '') +
          ' theo kỹ năng Shorts 3D realtoon.\n' + genreText(genre) + '\n' +
          'Yêu cầu trình bày đúng cấu trúc:\n' +
          'Tiêu đề: <tên video ngắn, gây tò mò>\n' +
          'Hook: <câu mở 3 giây đầu>\n' +
          'Nhân vật: <1-3 nhân vật đúng phong cách đã chọn, mô tả ngắn giữ nhất quán cả video>\n' +
          characterStyleText(characterStyle) + '\n' +
          'Bối cảnh: <bối cảnh chính gần thật>\n' +
          'Kịch bản theo beat (' + spec.beats + '): ghi hình ảnh/góc máy, Lời đọc: "...", Phụ đề: "..."\n' +
          'Tổng lời đọc khoảng ' + spec.words + ' từ tiếng Việt, giọng nam trầm tốc độ bình thường, render 24fps.\n' +
          'Truyện gốc, không thương hiệu/logo/tiền thật, kết thúc có câu chốt đáng nhớ.' +
          (recentTitles ? '\nTránh trùng các chủ đề gần đây:\n' + recentTitles : '');
      let script = manualScript;
      let written = manualScript
        ? { provider: 'manual', model: '', mode: scriptMode, attempts: [], fallbackFrom: '', providerError: '' }
        : null;
      if (!script) {
        const userFull = manualTopic ? user + '\nChủ đề Huy giao: ' + manualTopic : user;
        written = await writeScriptText({ system, user: userFull, mode: scriptMode, settings,
          onAttempt: (provider, prev) => dailyRecordPatch(date, {
            status: 'writing', provider,
            providerAttempts: prev,
            providerError: prev.length ? (prev[prev.length - 1].error || '') : '',
            fallbackFrom: prev.length ? prev[0].provider : '',
          }, recId) });
        script = written.text;
      }
      if (!script) throw new Error('Nguồn viết kịch bản trả bản trống. Huy bấm Thử lại nhé.');
      // v1.6.7: kịch bản cụt (chưa tới beat cuối) thì nhờ nguồn đang viết viết
      // tiếp phần còn thiếu (auto vẫn dự phòng bên còn lại), không gửi bản cụt.
      for (let cont = 0; cont < 2 && !scriptIsComplete(script, spec.seconds); cont++) {
        const more = await writeScriptText({ system, mode: scriptMode === 'auto' ? 'auto' : written.provider, settings,
          user: 'Kịch bản dưới đây bị cụt, chưa tới beat cuối ' + scriptEndSpec(spec.seconds).label +
            '. Viết TIẾP phần còn thiếu từ đúng chỗ dừng tới hết beat ' +
            scriptEndSpec(spec.seconds).label + ', giữ nguyên nhân vật/bối cảnh/giọng đọc, ' +
            'chỉ trả phần viết tiếp, không lặp lại phần đã có:\n\n' + script });
        const extra = String(more.text || '').trim();
        if (!extra) break;
        if (more.provider && written.provider === 'manual') written = more;
        script = script + '\n' + extra;
      }
      if (!scriptIsComplete(script, spec.seconds)) {
        throw new Error((PROVIDER_LABEL[written.provider] || 'Nguồn viết') + ' viết kịch bản chưa đủ tới beat cuối ' +
          scriptEndSpec(spec.seconds).label + ' (đang dừng giữa chừng). App chưa gửi bản cụt; Huy bấm Thử lại nhé.');
      }
      const titleM = script.match(/Tiêu đề\s*:\s*([^\n]+)/i);
      const hookM = script.match(/Hook\s*:\s*([^\n]+)/i);
      let code; const data0 = readShorts();
      do { code = 'SHORTS-' + Math.random().toString(36).slice(2, 7).toUpperCase(); }
      while (data0.jobs.some((j) => j.code === code) || data0.daily.some((j) => j.code === code));
      rec = dailyRecordPatch(date, { status: 'script-ready', script, code,
        title: titleM ? titleM[1].trim().slice(0, 200) : script.split('\n')[0].slice(0, 200),
        hook: hookM ? hookM[1].trim().slice(0, 300) : '',
        provider: written.provider, model: written.model || '',
        scriptProviderMode: scriptMode, providerAttempts: written.attempts || [],
        providerError: written.providerError || '', fallbackFrom: written.fallbackFrom || '',
        writer: 'Phương Thảo (Biên kịch)', writtenAt: Date.now(), error: '',
        duration: spec.label, durationSeconds: spec.seconds, test: spec.test, manual, autoDaily: !manual, topic: manualTopic, characterStyle, genre, skill,
        ...(previousCode ? { previousCode } : {}) }, recId);
    }
    if (!scriptIsComplete(rec.script, spec.seconds)) {
      throw new Error('Kịch bản hôm nay trong app chưa đủ tới beat cuối ' +
        scriptEndSpec(spec.seconds).label + ' nên chưa gửi lại được. Huy bấm Thử lại để Phương Thảo viết lại bản đầy đủ nhé.');
    }
    const provLabel = rec.provider === 'manual' ? 'kịch bản Huy dán sẵn'
      : (PROVIDER_LABEL[rec.provider] || rec.provider || 'Gemini');
    // v1.9.9: giọng Nov — gửi tay phải Huy xác nhận; hằng ngày chỉ tự trừ
    // khi Huy bật công tắc autoSpendNov (mặc định tắt, không trừ lặng).
    let narration = (resendRec && resendRec.narrationAudio && resendRec.narrationFile &&
      fs.existsSync(resendRec.narrationFile)) ? { ...resendRec.narrationAudio, file: resendRec.narrationFile } : null;
    let voiceStatus = voiceSel.provider === 'nov' ? 'pending-approval' : 'accgiare';
    let voiceError = '';
    const maySpendNov = voiceSel.provider === 'nov' && !narration &&
      (manual ? confirmNovVoice : voiceSel.autoSpendNov);
    if (maySpendNov) {
      try {
        const gen = await generateShortsNarration(rec.script, voiceSel);
        const dir = path.join(path.dirname(DATA_FILE), 'shorts-voice');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, safeFileName(rec.code) + '-narration-nov.mp3');
        fs.writeFileSync(file + '.tmp', gen.buffer); fs.renameSync(file + '.tmp', file);
        narration = { file, fileName: path.basename(file), chars: gen.chars,
          costCredit: gen.costCredit, voice: gen.voice, variant: gen.variant,
          provider: 'nov', model: NOV_VOICE_MODEL };
        voiceStatus = 'ready';
      } catch (e) { voiceError = e.message; voiceStatus = 'error'; }
    } else if (narration) voiceStatus = 'ready';
    rec = dailyRecordPatch(date, { voiceSelection: voiceSel, voiceLabel: shortsVoiceLabel(voiceSel),
      voiceStatus, voiceError, narrationAudio: narration ? { fileName: narration.fileName,
        chars: narration.chars, costCredit: narration.costCredit, voice: narration.voice,
        variant: narration.variant, provider: 'nov', model: NOV_VOICE_MODEL } : null,
      narrationFile: narration ? narration.file : '' }, recId);
    // Tuấn Kiệt nhận kịch bản, tạo việc Shorts + gửi cầu nối/Telegram
    const data = readShorts();
    let job = data.jobs.find((j) => j.code === rec.code);
    if (!job) {
      job = { id: uid('shorts'), code: rec.code, topic: rec.script,
        duration: spec.label, durationSeconds: spec.seconds, test: spec.test,
        voice: shortsVoiceLabel(voiceSel), voiceSelection: voiceSel, voiceStatus,
        narrationFile: narration ? narration.file : '',
        note: (manual ? 'Kịch bản hoạt hình gửi tay ' : 'Kịch bản hoạt hình hằng ngày ') + date + ' (' + spec.label + ') do Phương Thảo viết bằng ' + provLabel + ', Huy không cần duyệt. Render 24fps. ' + spec.note,
        status: 'sending-bridge', telegramStatus: '', telegramError: '',
        telegramMessageId: null, sentAt: null, mediaId: null,
        daily: !manual, manual, dailyDate: date, fps: 24, width: 720, height: 1280, characterStyle, genre, skill, createdAt: Date.now() };
      data.jobs.unshift(job); writeShorts(data);
    }
    if (job) { const dj=readShorts(); const jj=dj.jobs.find((j)=>j.code===rec.code);
      if (jj) { jj.characterStyle=jj.characterStyle||characterStyle; jj.genre=jj.genre||genre; jj.skill=jj.skill||skill;
        jj.voice=shortsVoiceLabel(voiceSel); jj.voiceSelection=voiceSel; jj.voiceStatus=voiceStatus;
        jj.narrationFile=narration?narration.file:(jj.narrationFile||''); writeShorts(dj); Object.assign(job,jj); } }
    const packageText = 'GÓI VIỆC SHORTS 3D REALTOON [' + rec.code + ']\n' +
      'Mã: ' + rec.code + '\n' +
      (manual ? 'Kịch bản hoạt hình gửi tay ' : 'Kịch bản hoạt hình hằng ngày ') + date + ': Phương Thảo (Biên kịch) viết bằng ' + provLabel + ' trong app Văn Phòng AI 3D' + (manual ? ' theo yêu cầu của Huy, gửi thêm cùng ngày ngoài gói tự động' : ' ngay khi Huy mở máy/app') + ', Huy không cần duyệt. Tuấn Kiệt (Shorts 3D) chuyển gói này để Muse phía tab Shorts nhận render tự động bằng realtoon-shorts, kể cả Huy tắt app sau đó.\n\n' +
      'Tiêu đề: ' + (rec.title || '') + '\nHook: ' + (rec.hook || '') + '\n' +
      'Thời lượng: ' + spec.label + (spec.test ? ' (bản test hôm nay; từ mai 21/12/2026 là 2 phút mỗi ngày)' : '') +
      '\n' + skillText(skill, genre, characterStyle) +
      '\n' + genreText(genre) +
      '\n' + characterStyleText(characterStyle) +
      '\n' + styleFieldText(characterStyle) +
      '\nGiọng đọc: ' + shortsVoiceLabel(voiceSel) +
      (narration ? '\nGiọng đọc đã tạo sẵn: file ' + narration.fileName + ' (' + narration.chars +
        ' ký tự, khoảng ' + narration.costCredit + ' Credit Nov) — audio nằm ở narrationChunks trên cầu nối (ghép text theo index thành data URL MP3), ghép nguyên track này vào video, không tạo giọng khác.'
        : voiceSel.provider === 'nov' ? '\nGiọng Nov chưa tạo audio: ' +
          (voiceError ? 'lỗi ' + voiceError : 'chờ Huy xác nhận Credit trong app (hằng ngày tự trừ đang ' +
            (voiceSel.autoSpendNov ? 'bật' : 'tắt') + ')') + '.'
        : '') +
      '\nKhung hình: 720x1280, 24fps, dọc 9:16\n\n' +
      'Chủ đề/kịch bản:\n' + rec.script + '\n\n' +
      'Render xong gửi file video MP4 kèm đúng mã ' + rec.code +
      ' (Telegram kênh chung + cầu nối) để app nhận về kho Bảo Trâm. Máy render không GPU' +
      (spec.test ? ', bản test 10 giây render nhanh hơn bản 2 phút.' : ', video 2 phút mất nhiều giờ, không hứa tức thì.');
    dailyRecordPatch(date, { status: 'sending', error: '',
      scriptLength: rec.script.length, scriptComplete: true, bridgeVerified: false }, recId);
    let bridgeError = ''; let bridgeInfo = null;
    try {
      for (let attempt = 1; attempt <= 3 && !bridgeInfo; attempt++) {
        try { bridgeInfo = await publishDailyBridgeVerified({
        date, code: rec.code, title: rec.title || '', hook: rec.hook || '',
        script: rec.script, packageText, duration: spec.label, durationSeconds: spec.seconds, test: spec.test, fps: 24,
        voice: shortsVoiceLabel(voiceSel), voiceSelection: voiceSel, voiceStatus, voiceError,
        narrationAudio: narration ? { fileName: narration.fileName, chars: narration.chars,
          costCredit: narration.costCredit, voice: narration.voice, variant: narration.variant,
          provider: 'nov', model: NOV_VOICE_MODEL } : null,
        narrationAudioDataUrl: narration && fs.existsSync(narration.file)
          ? 'data:audio/mpeg;base64,' + fs.readFileSync(narration.file).toString('base64') : '',
        width: 720, height: 1280, resolution: '720x1280',
        writer: 'Phương Thảo (Biên kịch)', provider: rec.provider || 'gemini', scriptProviderMode: rec.scriptProviderMode || scriptMode, providerError: rec.providerError || '', fallbackFrom: rec.fallbackFrom || '',
        sender: 'Tuấn Kiệt (Shorts 3D)', autoRender: true, needApproval: false, manual, topic: manualTopic, characterStyle, style: styleField(characterStyle), assetPack: characterStyle.assetPack, background: characterStyle.background, genre: genre.id, genreDetail: genre, captionEn: genre.captionEn, mainCharacter: genre.mainCharacter, skill, skillId: skill.id,
        createdAt: rec.writtenAt || Date.now(), sentAt: Date.now(),
        }); } catch (e) { bridgeError = e.message; if (attempt < 3) await new Promise((r) => setTimeout(r, 700 * attempt)); }
      }
      if (bridgeInfo) bridgeError = '';
    } catch (e) { bridgeError = e.message; }
    let telegram = { sent: false, error: '', skipped: false, parts: 0, messageIds: [] };
    const tg = readSettings().telegram;
    if (!bridgeError && tg.botToken && tg.chatId) {
      try {
        const parts = splitTelegramPackage(packageText, rec.code);
        for (let i = 0; i < parts.length; i++) {
          const sentMsg = await sendTelegramText(parts[i],
            ['GÓI SHORTS [' + rec.code + '] — phần ' + (i + 1) + '/' + parts.length]);
          telegram.messageIds.push(sentMsg && sentMsg.message_id || null);
        }
        telegram = { sent: true, parts: parts.length, messageIds: telegram.messageIds,
          messageId: telegram.messageIds[0] || null, error: '' };
      } catch (e) { telegram = { sent: false, error: e.message, parts: telegram.messageIds.length, messageIds: telegram.messageIds }; }
    } else telegram.skipped = !bridgeError;
    if (!bridgeError && bridgeInfo) {
      try {
        const again = await getShortsBridge('shorts-daily-request');
        if (!again || again.code !== rec.code || again.date !== date || again.bridgeNonce !== bridgeInfo.bridgeNonce) {
          bridgeError = 'Cầu nối kiểm chứng lại sau Telegram vẫn chưa đúng gói ' + rec.code +
            ' (đọc lại: ' + ((again && again.code) || 'không thấy gói') + ' ' + ((again && again.date) || '') +
            '). App chưa báo thành công; Huy bấm Gửi lại gói này đầy đủ nhé.';
        }
      } catch (e) { bridgeError = e.message; }
    }
    if (bridgeError) {
      // Cầu nối là nguồn chính: chưa kiểm chứng được thì KHÔNG báo đã gửi,
      // kể cả Telegram copy có đi được.
      const msg = bridgeError + (telegram.sent ? ' Telegram copy đã gửi nhưng cầu nối chưa kiểm chứng đúng, chưa tính là gửi thành công.' : telegram.error ? ' Telegram copy cũng chưa gửi được: ' + telegram.error : '');
      dailyRecordPatch(date, { status: 'error', error: msg, bridgeError, bridgeVerified: false,
        bridgeStatus: 'error', telegramError: telegram.error || '' }, recId);
      const d2 = readShorts(); const j2 = d2.jobs.find((j) => j.code === rec.code);
      if (j2) { j2.status = 'send-failed'; j2.bridgeStatus = 'error'; j2.bridgeVerified = false;
        j2.telegramError = msg; writeShorts(d2); }
      throw new Error(msg);
    }
    const sentAt = Date.now();
    const done = dailyRecordPatch(date, { status: 'sent', sentAt, error: '', manual, autoDaily: !manual,
      duration: spec.label, durationSeconds: spec.seconds, test: spec.test,
      bridgeStatus: 'verified', bridgeError: '', bridgeVerified: true,
      bridgeVerifiedAt: bridgeInfo.verifiedAt, bridgeSplit: bridgeInfo.split,
      bridgeChunkCount: bridgeInfo.chunkCount, scriptLength: bridgeInfo.scriptLength,
      scriptComplete: true,
      telegramStatus: telegram.sent ? 'sent' : (telegram.skipped ? 'skipped' : 'failed'),
      telegramError: telegram.error || '', telegramMessageId: telegram.messageId || null,
      telegramParts: telegram.parts || 0, telegramMessageIds: telegram.messageIds || [] }, recId);
    const d3 = readShorts(); const j3 = d3.jobs.find((j) => j.code === rec.code);
    if (j3) { j3.status = 'sent'; j3.sentAt = sentAt;
      j3.telegramStatus = telegram.sent ? 'sent' : j3.telegramStatus;
      j3.telegramMessageId = telegram.messageId || j3.telegramMessageId;
      j3.bridgeStatus = 'verified'; j3.bridgeVerified = true; writeShorts(d3); }
    socialAutoPost('bien-kich', '✍️ Phương Thảo vừa viết xong kịch bản hoạt hình hôm nay "' +
      (rec.title || rec.code) + '" (' + spec.label + (spec.test ? ' test' : '') + ', ' + provLabel + '), Tuấn Kiệt đã gửi Muse render 24fps. Sếp Huy không cần duyệt! 🎬',
      { eventKey: 'daily-shorts-' + rec.code, tags: horror ? ['#Shorts3D', '#HoatHinhKinhDi', '#Hao'] : ['#Shorts3D', '#HoatHinh'] });
    return { ok: true, date, record: done, code: rec.code,
      message: '✍️ Phương Thảo đã viết kịch bản hoạt hình ' + spec.label + (spec.test ? ' test' : '') +
        ' hôm nay bằng ' + provLabel + (rec.fallbackFrom ? ' (Gemini lỗi: ' + rec.providerError + ' — app tự chuyển Muse AccGiaRe)' : '') + ', Tuấn Kiệt đã gửi gói ' +
        rec.code + ' qua cầu nối và đã đọc lại kiểm chứng đủ kịch bản (' + bridgeInfo.scriptLength + ' ký tự, tới beat cuối) để Muse render 24fps tự động. Huy không cần duyệt.' };
  } catch (e) {
    const cur = recId ? readShorts().daily.find((x) => x.id === recId) : readShorts().daily.find((x) => x.date === date && !x.manual);
    if (!cur || cur.status !== 'error') {
      dailyRecordPatch(date, { status: 'error', manual, autoDaily: !manual, scriptProviderMode: scriptMode,
        ...(e.providerAttempts ? { providerAttempts: e.providerAttempts,
          providerError: (e.providerAttempts[0] && e.providerAttempts[0].error) || '' } : {}),
        error: e.message || 'Phương Thảo chưa viết được kịch bản hôm nay. Huy bấm Thử lại nhé.' }, recId);
    }
    throw e;
  } finally { dailyShortsRunning = false; }
}

/* ----- v1.6.4: bộ render GPU trên máy Huy (RTX 3050 laptop 4GB) -----
   Huy chốt: 720p dọc 720x1280, 24fps. Muse Shorts đóng gói cảnh/giọng/nhạc
   gửi qua cầu nối kvdb key shorts-render-package; app khi đang mở tự xuất
   khung hình bằng WebGL/Chrome GPU của máy Huy (trình duyệt render, server
   lưu từng khung), ghép MP4 bằng ffmpeg nếu có, đưa kho Bảo Trâm chờ
   duyệt/Muse duyệt, báo trạng thái qua key shorts-render-status.
   Tắt app giữa chừng mở lại chạy tiếp khung thiếu, không render trùng.
   Định dạng gói (Muse Shorts đóng gói):
   { format:'van-phong-render-package-v1', code:'SHORTS-XXXXX', title, date,
     width:720, height:1280, fps:24, durationSeconds:120,
     scenes:[{ start, end, background:'#87ceeb', ground:'#7ec850',
       caption:'phụ đề', dialogue:'lời đọc',
       camera:{ x, y, z, lookX, lookY, lookZ, driftX },
       props:[{ type:'ergonomic-chair|desk|monitor|keyboard|lamp|bookshelf|plant|sofa|bed|door|window|house|shop|scooter|car|tree|cat|streetlight|sign|box|barrel|cone|ball', x,y,z,
                scale, color:'#...' }],
       characters:[{ name, x, z, toX, toZ, color:'#...', hair:'#...',
                     female, pants, skirt, shoes, expression:'happy|surprised|confused|tired|sad|proud',
                     action:'idle|walk|run|wave|jump|sit-chair|type|scratch-head|point|shrug|surprised|carry', scale }] }],
     setting:'office|street', mood:'day|office-warm|dusk|night|sepia',
     lens:'wide|normal|tele|macro|pov', beat:'push|pull|punch|macro|orbit|dolly|crane|whip|shake|drift',
     voiceUrl|musicUrl|audioUrl: 'https://... hoặc data:audio/...;base64,...',
     voice:'Giọng nam chính...', script:'...' } */
const RENDER_GPU_FILE = process.env.RENDER_GPU_FILE ||
  path.join(path.dirname(DATA_FILE), 'render-gpu.json');
const RENDER_GPU_DIR = process.env.RENDER_GPU_DIR ||
  path.join(path.dirname(DATA_FILE), 'render-gpu');
const RENDER_W = 720, RENDER_H = 1280, RENDER_FPS = 24;
/* v1.6.8: Huy tự tải/cài ffmpeg, app không đóng gói binary cho nhẹ zip.
   App nhận diện lại mỗi lần ghép/kiểm tra (không cache kết quả "chưa có"),
   kể cả Huy cài trong lúc app đang mở và PATH của tiến trình app chưa cập
   nhật: quét PATH + các vị trí cài phổ biến trên Windows + thư mục app. */
let ffmpegDetection = { available: false, path: '', version: '', checkedAt: null, searched: [] };
function ffmpegCandidatePaths() {
  const out = [];
  const add = (v) => { const x = String(v || '').trim(); if (x && !out.includes(x)) out.push(x); };
  add(process.env.FFMPEG_PATH);
  // Huy có thể tự đặt ffmpeg.exe vào thư mục app nếu không muốn cài hệ thống.
  add(path.join(ROOT, 'tools', 'ffmpeg', 'ffmpeg.exe'));
  add(path.join(ROOT, 'ffmpeg.exe'));
  add(path.join(ROOT, 'tools', 'ffmpeg', 'ffmpeg'));
  // Thư mục tìm thêm (test/máy đặc biệt), ngăn cách bằng ; hoặc :
  String(process.env.FFMPEG_SEARCH_DIRS || '').split(/[;:]/).filter(Boolean).forEach((dir) => {
    add(path.join(dir, 'ffmpeg.exe')); add(path.join(dir, 'ffmpeg'));
  });
  add('ffmpeg'); // PATH hiện tại của tiến trình app
  if (process.platform === 'win32') {
    const env = process.env;
    const roots = [env.SystemDrive ? env.SystemDrive + '\\' : 'C:\\'];
    roots.forEach((r) => {
      add(path.join(r, 'ffmpeg', 'bin', 'ffmpeg.exe'));
      add(path.join(r, 'ffmpeg', 'ffmpeg.exe'));
      add(path.join(r, 'ProgramData', 'chocolatey', 'bin', 'ffmpeg.exe'));
    });
    [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).forEach((r) => {
      add(path.join(r, 'ffmpeg', 'bin', 'ffmpeg.exe'));
      add(path.join(r, 'ffmpeg', 'ffmpeg.exe'));
      add(path.join(r, 'Gyan', 'FFmpeg', 'bin', 'ffmpeg.exe'));
    });
    if (env.LOCALAPPDATA) {
      add(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'));
      const pkgs = path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
      try {
        fs.readdirSync(pkgs, { withFileTypes: true })
          .filter((e) => e.isDirectory() && /ffmpeg/i.test(e.name)).slice(0, 20)
          .forEach((e) => {
            const base = path.join(pkgs, e.name);
            add(path.join(base, 'bin', 'ffmpeg.exe'));
            try {
              fs.readdirSync(base, { withFileTypes: true })
                .filter((x) => x.isDirectory()).slice(0, 20)
                .forEach((x) => {
                  add(path.join(base, x.name, 'bin', 'ffmpeg.exe'));
                  add(path.join(base, x.name, 'ffmpeg.exe'));
                });
            } catch (_) {}
          });
      } catch (_) {}
    }
    if (env.USERPROFILE) {
      add(path.join(env.USERPROFILE, 'scoop', 'shims', 'ffmpeg.exe'));
      add(path.join(env.USERPROFILE, 'scoop', 'apps', 'ffmpeg', 'current', 'bin', 'ffmpeg.exe'));
      add(path.join(env.USERPROFILE, 'ffmpeg', 'bin', 'ffmpeg.exe'));
    }
  }
  return out;
}
async function detectFfmpeg() {
  const candidates = ffmpegCandidatePaths();
  const searched = [];
  for (const candidate of candidates) {
    // Đường dẫn tuyệt đối không tồn tại thì bỏ qua nhanh, không chờ timeout.
    if (path.isAbsolute(candidate)) {
      try { if (!fs.statSync(candidate).isFile()) continue; } catch (_) { continue; }
    }
    searched.push(candidate);
    try {
      const out = await runFile(candidate, ['-version'], 10000);
      const first = String(out.stdout || out.stderr || '').split(/\r?\n/)[0].trim();
      if (/ffmpeg/i.test(first)) {
        ffmpegDetection = { available: true, path: candidate,
          version: first.slice(0, 200), checkedAt: Date.now(), searched };
        return ffmpegDetection;
      }
    } catch (_) { /* thử vị trí tiếp theo */ }
  }
  ffmpegDetection = { available: false, path: '', version: '',
    checkedAt: Date.now(), searched };
  return ffmpegDetection;
}
function ffmpegPathSync() {
  if (ffmpegDetection.available && ffmpegDetection.path) return ffmpegDetection.path;
  const found = ffmpegCandidatePaths().find((c) => {
    if (!path.isAbsolute(c)) return false;
    try { return fs.statSync(c).isFile(); } catch (_) { return false; }
  });
  return found || process.env.FFMPEG_PATH || 'ffmpeg';
}
const FFMPEG_GUIDE = 'Cách cài ffmpeg trên Windows: mở PowerShell, chạy "winget install Gyan.FFmpeg", ' +
  'chờ cài xong rồi bấm "Kiểm tra ffmpeg + Ghép MP4 lại" (không cần tắt/mở lại app, app tự kiểm tra lại). ' +
  'Hoặc tải bản essentials tại https://www.gyan.dev/ffmpeg/builds/ , giải nén thành C:\\ffmpeg ' +
  'sao cho có file C:\\ffmpeg\\bin\\ffmpeg.exe, rồi bấm nút ghép lại. ' +
  'Khung hình đã render vẫn giữ nguyên, ghép lại không render lại.';
function renderFinishedEntry(code, status, title) {
  return { code: String(code || '').toUpperCase(), status: status || 'done',
    title: String(title || '').slice(0, 200), at: Date.now() };
}

/* v1.7.11: gói đã nhận ở bản cũ vẫn sửa tại chỗ khi mở app mới:
   khôi phục skill/style/cảnh/phụ đề từ mọi trường gói, không render
   lại mã done/cancelled, không đụng key/dữ liệu. */
function sceneCaptionOf(s){
  return String((s&&(s.caption||s.dialogue||s.voice||s.narration||s.text||s.line||s.subtitle))||'').slice(0,300);
}
function sceneSettingOf(s,pkg){
  const bg=(s&&s.background&&!/^#[0-9a-f]{3,8}$/i.test(String(s.background)))?s.background:'';
  return String((s&&(s.setting||s.location||s.backgroundText||s.backdrop||s.environment))||bg||
    (pkg&&(pkg.setting||pkg.location))||'').slice(0,200);
}
function normalizeRenderJobV1710(job){
  if(!job||typeof job!=='object'||!Array.isArray(job.scenes))return job;
  try{
    const styleIn=job.characterStyle||job.style||(job.assetPack?{assetPack:job.assetPack}:null);
    const sel=reconcileSkillSelection(job.skill||job.skillId||null,job.genre,styleIn,{noSettingsFallback:true});
    // Kinh dị mà style không có bộ (gói cũ rơi về toon) -> Người que/Hạo,
    // tránh set nhà mái ngói mặc định; Stickman luôn stick.
    if(sel.skill.id==='hoat-hinh-kinh-di'&&!sel.characterStyle.assetPack)
      sel.characterStyle=cleanCharacterStyle({...sel.characterStyle,id:'stick',stickman:{...sel.characterStyle.stickman,enabled:false}});
    job.skill=sel.skill;job.skillId=sel.skill.id;job.genre=sel.genre;
    job.characterStyle=sel.characterStyle;job.style=styleField(sel.characterStyle);
    job.assetPack=sel.characterStyle.assetPack;job.background=sel.characterStyle.background;
    job.stickmanStyle=sel.characterStyle.stickman;
    job.quality=sel.characterStyle.assetPack?'style-3d-char-2d-scene-v4':
      (isHorrorGenre(sel.genre)?'horror-toon-v1':'realtoon-v2');
    job.scenes.forEach((sc)=>{
      sc.caption=sceneCaptionOf(sc);
      if(!sc.dialogue&&sc.caption)sc.dialogue=sc.caption;
      sc.setting=sceneSettingOf(sc,job);sc.location=sc.setting;
      sc.characterStyle=sel.characterStyle;sc.style=styleField(sel.characterStyle);
      sc.assetPack=sel.characterStyle.assetPack;sc.skill=sel.skill.id;
      sc.genre=sel.genre.id;
    });
  }catch(_){}
  return job;
}
function readRenderGpu() {
  const d = readJsonFile(RENDER_GPU_FILE, { jobs: [], test: null, lastCheckAt: null, lastError: '' });
  const jobs = Array.isArray(d.jobs) ? d.jobs : [];
  const finished = new Map();
  (Array.isArray(d.finishedCodes) ? d.finishedCodes : []).forEach((x) => {
    const e = typeof x === 'string' ? renderFinishedEntry(x, 'done') : x;
    if (e && e.code) finished.set(String(e.code).toUpperCase(), e);
  });
  // Migrate bền: mã done/cancelled trong jobs cũ không bao giờ render lại,
  // kể cả jobs bị cắt khỏi danh sách 20 gói gần nhất.
  jobs.forEach((j) => {
    if (j && (j.status === 'done' || j.status === 'cancelled') && !finished.has(j.code)) {
      finished.set(j.code, renderFinishedEntry(j.code, j.status, j.title));
    }
  });
  jobs.forEach(normalizeRenderJobV1710);
  return { jobs, finishedCodes: [...finished.values()].slice(-500),
    test: d.test || null, lastCheckAt: d.lastCheckAt || null, lastError: d.lastError || '',
    lastBridgeCode: String(d.lastBridgeCode || ''), lastBridgeAt: d.lastBridgeAt || null,
    lastCheckMessage: String(d.lastCheckMessage || '') };
}
function writeRenderGpu(d) {
  writeJsonFile(RENDER_GPU_FILE, { version: 2, jobs: (d.jobs || []).slice(0, 20),
    finishedCodes: (d.finishedCodes || []).slice(-500),
    test: d.test || null, lastCheckAt: d.lastCheckAt || null, lastError: d.lastError || '',
    lastBridgeCode: d.lastBridgeCode || '', lastBridgeAt: d.lastBridgeAt || null,
    lastCheckMessage: d.lastCheckMessage || '' });
}
function markRenderFinished(d, job, status) {
  d.finishedCodes = (d.finishedCodes || []).filter((x) => x.code !== job.code);
  d.finishedCodes.push(renderFinishedEntry(job.code, status, job.title));
}
function activeRenderJob(d) {
  return (d.jobs || []).find((j) => ['ready', 'rendering', 'muxing', 'frames-ready', 'awaiting-cost-approval', 'api-generating', 'api-error'].includes(j.status)) || null;
}
function renderJobDir(code) { return path.join(RENDER_GPU_DIR, safeFileName(code)); }
function renderFramePath(code, index) {
  return path.join(renderJobDir(code), 'frames',
    'frame-' + String(index).padStart(5, '0') + '.png');
}
function countRenderFrames(job) {
  let n = 0;
  for (let i = 0; i < job.totalFrames; i++) {
    try { if (fs.statSync(renderFramePath(job.code, i)).size > 100) n++; } catch (_) {}
  }
  return n;
}
function etaTextFor(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) return '';
  const sec = Math.max(0, Math.round(Number(seconds)));
  if (sec <= 5) return 'còn khoảng vài giây';
  if (sec < 60) return 'còn khoảng ' + sec + ' giây';
  const min = Math.ceil(sec / 60);
  return 'còn khoảng ' + min + ' phút';
}
function renderProgressForJob(job, framesDone) {
  if (!job) return null;
  const now = Date.now();
  const inWarehouse = !!(job.mediaId || job.mediaFile);
  if (job.status === 'done') return { percent: 100, phase: 'done',
    label: '✅ Đã xong — video đã vào kho Bảo Trâm/Tiếp nhận',
    done: 1, total: 1, unit: 'video', etaSeconds: 0, etaText: 'đã xong',
    inWarehouse: true, updatedAt: job.updatedAt || now };
  if (job.status === 'cancelled') return { percent: 0, phase: 'cancelled',
    label: 'Đã hủy', done: 0, total: 1, unit: 'gói', etaSeconds: null,
    etaText: '', inWarehouse, updatedAt: job.updatedAt || now };
  const stitchEta = () => {
    const base = Math.max(15, Math.min(180, (Number(job.durationSeconds) || 60) * 0.6));
    const elapsed = job.muxStartedAt ? (now - job.muxStartedAt) / 1000 : 0;
    return Math.max(5, Math.round(base - elapsed));
  };
  if (Array.isArray(job.apiSegments) && job.apiSegments.length &&
      (job.mode === 'api-first' || job.costApproved ||
       ['awaiting-cost-approval','api-generating','api-error','muxing'].includes(job.status))) {
    const total = job.apiSegments.length;
    const doneSegs = job.apiSegments.filter((x) => x.status === 'done');
    const current = job.apiSegments.find((x) => x.status === 'generating');
    let currentFrac = 0;
    if (current && Number.isFinite(Number(current.providerProgress))) {
      const pp = Number(current.providerProgress);
      currentFrac = Math.max(0, Math.min(1, pp > 1 ? pp / 100 : pp));
    }
    const unitDone = doneSegs.length + currentFrac;
    let percent = Math.round((unitDone / total) * 90);
    let phase = 'api-segments';
    let label = 'API đoạn ' + doneSegs.length + '/' + total + ' xong' +
      (current ? ' · đang tạo đoạn ' + (current.index + 1) : '');
    let eta = null;
    if (job.status === 'awaiting-cost-approval') {
      percent = 0; phase = 'awaiting-approval';
      label = 'Chờ Huy duyệt tạo API · 0/' + total + ' đoạn';
    } else if (job.status === 'muxing' || doneSegs.length === total) {
      percent = 90; phase = 'stitching';
      label = 'Đã đủ ' + total + '/' + total + ' đoạn · đang nối/ghép MP4, nhạc liền tù';
      eta = stitchEta();
    } else if (job.status === 'api-error') {
      phase = 'error'; label = 'Lỗi ở đoạn ' + (doneSegs.length + 1) + '/' + total +
        ' · đã xong ' + doneSegs.length + '/' + total + ' đoạn';
    } else {
      const durations = doneSegs.map((x) =>
        x.startedAt && x.finishedAt ? (x.finishedAt - x.startedAt) / 1000 : null)
        .filter((x) => x && x > 0);
      const avg = durations.length
        ? durations.reduce((a, b) => a + b, 0) / durations.length : 90;
      const currentElapsed = current && current.startedAt
        ? Math.max(0, (now - current.startedAt) / 1000) : 0;
      eta = Math.max(5, Math.round(
        Math.max(0, avg - currentElapsed) +
        Math.max(0, total - doneSegs.length - (current ? 1 : 0)) * avg +
        Math.max(15, Math.min(180, (Number(job.durationSeconds) || 60) * 0.6))));
    }
    return { percent, phase, label, done: doneSegs.length, total,
      unit: 'đoạn', etaSeconds: eta, etaText: etaTextFor(eta),
      inWarehouse, updatedAt: job.updatedAt || now };
  }
  const totalFrames = Math.max(0, Number(job.totalFrames) || 0);
  const doneFrames = Math.max(0, Math.min(totalFrames, Number(framesDone) || 0));
  if (job.status === 'muxing' || job.status === 'frames-ready') {
    return { percent: 90, phase: 'stitching',
      label: 'Đã đủ ' + doneFrames + '/' + totalFrames + ' khung · ' +
        (job.status === 'muxing' ? 'đang ghép MP4' : 'chờ ghép MP4'),
      done: doneFrames, total: totalFrames, unit: 'khung',
      etaSeconds: stitchEta(), etaText: etaTextFor(stitchEta()),
      inWarehouse, updatedAt: job.updatedAt || now };
  }
  const percent = totalFrames ? Math.round((doneFrames / totalFrames) * 90) : 0;
  let eta = null;
  if (doneFrames > 0 && job.frameStartedAt && totalFrames > doneFrames) {
    const elapsed = Math.max(1, (now - job.frameStartedAt) / 1000);
    eta = Math.round((elapsed / doneFrames) * (totalFrames - doneFrames) +
      Math.max(15, Math.min(180, (Number(job.durationSeconds) || 60) * 0.6)));
  } else if (totalFrames) {
    eta = Math.round((totalFrames - doneFrames) / 2 +
      Math.max(15, Math.min(180, (Number(job.durationSeconds) || 60) * 0.6)));
  }
  return { percent, phase: job.status === 'error' ? 'error' : 'frames',
    label: 'Khung ' + doneFrames + '/' + totalFrames + ' xong',
    done: doneFrames, total: totalFrames, unit: 'khung',
    etaSeconds: job.status === 'error' ? null : eta,
    etaText: job.status === 'error' ? '' : etaTextFor(eta),
    inWarehouse, updatedAt: job.updatedAt || now };
}
function publicRenderJob(job) {
  if (!job) return null;
  const framesDone = countRenderFrames(job);
  const missingIndexes = [];
  for (let i = 0; i < job.totalFrames; i++) {
    try { if (fs.statSync(renderFramePath(job.code, i)).size <= 100) missingIndexes.push(i); }
    catch (_) { missingIndexes.push(i); }
  }
  const pubScenes = (job.scenes || []).map((sc) => ({ ...sc,
    storyboardImage: sc.storyboardImage ? '[storyboard]' : '' }));
  const progress = renderProgressForJob(job, framesDone);
  return { ...job, scenes: pubScenes, framesDone, missingIndexes,
    percent: job.totalFrames ? Math.round(framesDone * 1000 / job.totalFrames) / 10 : 0,
    progress, progressPercent: progress ? progress.percent : 0,
    etaSeconds: progress ? progress.etaSeconds : null,
    etaText: progress ? progress.etaText : '',
    inWarehouse: !!(job.mediaId || job.mediaFile),
    missing: job.totalFrames - framesDone };
}
/* v1.7.9: Dung lượng app — thư mục app nặng do khung render/video tích
   lũy (zip chỉ ~15MB). Đo data/ket-qua/khung render/cache và dọn an
   toàn có xác nhận: mặc định chỉ khung render cũ (done/cancelled/mồ
   côi) + cache; KHÔNG xóa key/dữ liệu/video kho nếu Huy không chọn. */
function dirSizeInfo(target, exclude) {
  let bytes = 0, files = 0;
  const stack = [target];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(cur); } catch (_) { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isFile()) { bytes += st.size; files++; continue; }
    if (!st.isDirectory()) continue;
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (exclude && exclude.some((x) => full === x || full.startsWith(x + path.sep))) continue;
      if (e.isSymbolicLink()) continue;
      stack.push(full);
    }
  }
  return { bytes, files };
}
function isPathInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}
function safeRemoveDir(target, allowedRoot, opts) {
  const full = path.resolve(target), root = path.resolve(allowedRoot);
  if (full === root || !isPathInside(full, root)) return { bytes: 0, files: 0, skipped: true };
  // TUYỆT ĐỐI không xóa key/settings/token/dữ liệu: chặn mọi đường dẫn
  // chứa file bảo vệ, kể cả khi gọi sai mục dọn.
  const protectedFiles = [SETTINGS_FILE, DATA_FILE, STAFF_FILE, CHATS_FILE,
    COMPANY_CHAT_FILE, MEETINGS_FILE, MEDIA_FILE, SOCIAL_FILE, RENDER_GPU_FILE];
  if (protectedFiles.some((f) => isPathInside(path.resolve(f), full))) {
    return { bytes: 0, files: 0, skipped: true, protected: true };
  }
  let st;
  try { st = fs.lstatSync(full); } catch (_) { return { bytes: 0, files: 0, skippedFiles: 0, skippedDirs: 0 }; }
  if (st.isSymbolicLink()) return { bytes: 0, files: 0, skipped: true, skippedFiles: 0, skippedDirs: 0 };
  /* v1.7.21: xóa từng file/thư mục, file bị Chrome khóa (EPERM/EBUSY
     trên Windows, vd data/chrome-render-profile/Default/Cache đang mở)
     thì BỎ QUA file đó, dọn tiếp phần còn lại — không ném lỗi dừng cả
     lượt dọn. File chỉ-đọc thử gỡ read-only rồi xóa lại một lần. */
  const removed = { bytes: 0, files: 0, skippedFiles: 0, skippedDirs: 0, skippedExamples: [] };
  const noteSkip = (p, isDir) => {
    if (isDir) removed.skippedDirs++; else removed.skippedFiles++;
    if (removed.skippedExamples.length < 5) removed.skippedExamples.push(path.basename(p));
  };
  const removeFile = (p, size) => {
    try { fs.unlinkSync(p); removed.bytes += size || 0; removed.files++; return; } catch (_) {}
    try { fs.chmodSync(p, 0o666); fs.unlinkSync(p); removed.bytes += size || 0; removed.files++; }
    catch (_) { noteSkip(p, false); }
  };
  if (st.isFile()) { removeFile(full, st.size); return removed; }
  const stack = [[full, false]];
  while (stack.length) {
    const [cur, expanded] = stack.pop();
    if (!expanded) {
      stack.push([cur, true]);
      let entries = [];
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); }
      catch (_) { noteSkip(cur, true); continue; }
      for (const e of entries) {
        const child = path.join(cur, e.name);
        if (e.isSymbolicLink()) { removeFile(child, 0); continue; }
        if (e.isDirectory()) stack.push([child, false]);
        else {
          let size = 0;
          try { size = fs.lstatSync(child).size; } catch (_) {}
          removeFile(child, size);
        }
      }
    } else {
      try { fs.rmdirSync(cur); }
      catch (err) {
        // ENOTEMPTY/EPERM vì còn file khóa bên trong: giữ thư mục, không lỗi.
        if (fs.existsSync(cur)) noteSkip(cur, true);
      }
    }
  }
  removed.partial = removed.skippedFiles > 0 || removed.skippedDirs > 0;
  return removed;
}
/* v1.7.27 Dọn dẹp tick từng mã: done/hủy/mồ côi/lỗi dọn được ngay;
   đang render/muxing/chờ ghép/API đang chạy thì GIỮ kèm lý do, Huy bấm
   "Hủy việc + xóa khung" mới hủy việc rồi xóa. Không bao giờ đụng
   key/token/settings/video kho ở luồng này. */
const RENDER_DELETABLE=['done','cancelled','orphan','error','api-error'];
const RENDER_KEEP_REASON={ready:'đang chờ render',rendering:'đang render khung',
  muxing:'đang ghép MP4 (muxing)', 'frames-ready':'đủ khung, chờ ghép MP4',
  'awaiting-cost-approval':'chờ Huy duyệt chi phí API','api-generating':'API đang tạo đoạn'};
function renderCleanupMeta(status){
  const deletable=RENDER_DELETABLE.includes(status);
  return{deletable,canCancel:!deletable&&status!=='done',
    keepReason:deletable?'':(RENDER_KEEP_REASON[status]||('đang giữ: '+status))};
}
function renderFrameDirs() {
  const d = readRenderGpu();
  const statusByDir = new Map();
  (d.jobs || []).forEach((j) => statusByDir.set(safeFileName(j.code), j.status || ''));
  (d.finishedCodes || []).forEach((x) => {
    const k = safeFileName(x.code);
    if (!statusByDir.has(k)) statusByDir.set(k, x.status || 'done');
  });
  let names = [];
  try { names = fs.readdirSync(RENDER_GPU_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name); } catch (_) {}
  return names.map((name) => {
    const framesDir = path.join(RENDER_GPU_DIR, name, 'frames');
    const info = dirSizeInfo(framesDir);
    const status = statusByDir.get(name) || 'orphan';
    const old = ['done', 'cancelled', 'orphan'].includes(status);
    return { code: name, status, old, ...renderCleanupMeta(status), framesDir, bytes: info.bytes, files: info.files };
  }).filter((x) => x.files > 0 || x.bytes > 0);
}
const CHROME_CACHE_DIR_NAMES = new Set(['Cache', 'Code Cache', 'GPUCache', 'ShaderCache',
  'GrShaderCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'blob_storage',
  'CacheStorage', 'ScriptCache']);
function chromeCacheDirs() {
  const root = chromeRenderProfileDir(), out = [], stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const full = path.join(cur, e.name);
      if (CHROME_CACHE_DIR_NAMES.has(e.name)) out.push(full);
      else stack.push(full);
    }
  }
  return out;
}
function cacheDirs() {
  return [path.join(path.dirname(DATA_FILE), 'review-frames'), ...chromeCacheDirs()];
}
function resultsDoneFiles() {
  return readMedia().filter((m) => m.status === 'done' && m.filePath)
    .map((m) => ({ entry: m, full: path.resolve(RESULTS_DIR, m.filePath) }))
    .filter((x) => isPathInside(x.full, path.resolve(RESULTS_DIR)));
}
function storageInfo() {
  const dataDir = path.dirname(DATA_FILE);
  const frames = renderFrameDirs();
  const framesAll = frames.reduce((a, x) => ({ bytes: a.bytes + x.bytes, files: a.files + x.files }), { bytes: 0, files: 0 });
  const framesOld = frames.filter((x) => x.old)
    .reduce((a, x) => ({ bytes: a.bytes + x.bytes, files: a.files + x.files }), { bytes: 0, files: 0 });
  const caches = cacheDirs().map((d) => ({ dir: d, ...dirSizeInfo(d) }));
  const cache = caches.reduce((a, x) => ({ bytes: a.bytes + x.bytes, files: a.files + x.files }), { bytes: 0, files: 0 });
  const uploads = dirSizeInfo(UPLOADS_DIR);
  const results = dirSizeInfo(RESULTS_DIR);
  const doneFiles = resultsDoneFiles().map((x) => {
    let bytes = 0; try { bytes = fs.lstatSync(x.full).size; } catch (_) {}
    return { id: x.entry.id, bytes };
  });
  const resultsDone = { bytes: doneFiles.reduce((a, x) => a + x.bytes, 0), files: doneFiles.length };
  const data = dirSizeInfo(dataDir);
  const app = dirSizeInfo(ROOT, [path.resolve(dataDir), path.resolve(RESULTS_DIR)]);
  const protectedBytes = Math.max(0, data.bytes - framesAll.bytes - cache.bytes - uploads.bytes);
  return { ok: true, version: VERSION,
    totalBytes: app.bytes + data.bytes + results.bytes,
    totalFiles: app.files + data.files + results.files,
    app, data, results,
    renderFrames: framesAll, renderFramesOld: framesOld,
    renderJobs: frames.map(({ code, status, old, deletable, canCancel, keepReason, bytes, files }) => ({ code, status, old, deletable, canCancel, keepReason, bytes, files }))
      .sort((a, b) => b.bytes - a.bytes).slice(0, 30),
    cache, uploads, resultsDone, protectedBytes,
    note: 'Zip app chỉ khoảng 15MB; thư mục nặng chủ yếu do khung render từng khung PNG và video/ảnh tích lũy trong ket-qua. Dọn mặc định chỉ khung render cũ + cache, không đụng key/dữ liệu/video kho.' };
}

/* v1.7.11: đo dung lượng từng phần bất đồng bộ, nhường event-loop,
   cache 30 giây — app Dọn dẹp hiện dần + %, không kẹt "Đang đo...".
   Tuyệt đối không xóa key/settings/token (khóa cứng ở safeRemoveDir). */
const storagePartCache=new Map();
const storagePartRefreshing=new Set();
async function listFilesFast(target,exclude){
  let entries=[];
  try{entries=await fs.promises.readdir(target,{recursive:true,withFileTypes:true});}
  catch(_){
    try{const st=await fs.promises.lstat(target);return st.isFile()?[{full:target,size:st.size}]:[];}catch(__){return[];}
  }
  const out=[];
  for(const e of entries){
    if(!e.isFile()||e.isSymbolicLink())continue;
    const parent=e.parentPath||e.path||target;
    const full=path.join(parent,e.name);
    if(exclude&&exclude.some(x=>full===x||full.startsWith(x+path.sep)))continue;
    out.push({full});
  }
  return out;
}
async function dirSizeInfoAsync(target,exclude,deadline){
  const started=Date.now();
  const files=await listFilesFast(target,exclude);
  let bytes=0;
  for(let i=0;i<files.length;i+=256){
    const sizes=await Promise.all(files.slice(i,i+256).map(async f=>{
      if(f.size!==undefined)return f.size;
      try{return (await fs.promises.stat(f.full)).size;}catch(_){return 0;}
    }));
    bytes+=sizes.reduce((a,x)=>a+x,0);
    if(deadline&&Date.now()>deadline&&i+256<files.length){
      const scanned=i+256;
      return{bytes:Math.round(bytes*files.length/scanned),files:files.length,estimated:true,timedOut:true,measuredMs:Date.now()-started};
    }
  }
  return{bytes,files:files.length,estimated:false,measuredMs:Date.now()-started};
}
async function estimateDirSizeFast(target){
  const started=Date.now();
  const files=await listFilesFast(target,null);
  if(!files.length)return{bytes:0,files:0,estimated:false,measuredMs:Date.now()-started};
  const sampleCount=Math.min(files.length,48);
  const sample=[];
  for(let i=0;i<sampleCount;i++)sample.push(files[Math.floor(i*files.length/sampleCount)]);
  const sizes=await Promise.all(sample.map(async f=>{
    if(f.size!==undefined)return f.size;
    try{return (await fs.promises.stat(f.full)).size;}catch(_){return 0;}
  }));
  const avg=sizes.reduce((a,x)=>a+x,0)/Math.max(1,sizes.length);
  return{bytes:Math.round(avg*files.length),files:files.length,
    estimated:files.length>sampleCount,measuredMs:Date.now()-started};
}
async function computeStoragePart(part){
  const started=Date.now();const deadline=Date.now()+4000;const dataDir=path.dirname(DATA_FILE);let value;
  if(part==='app')value={app:await dirSizeInfoAsync(ROOT,[path.resolve(dataDir),path.resolve(RESULTS_DIR)],deadline)};
  else if(part==='data')value={data:await estimateDirSizeFast(dataDir)};
  else if(part==='results'){
    const results=await dirSizeInfoAsync(RESULTS_DIR,null,deadline);
    const doneFiles=resultsDoneFiles().map(x=>{let bytes=0;try{bytes=fs.lstatSync(x.full).size;}catch(_){}return{id:x.entry.id,bytes};});
    value={results,resultsDone:{bytes:doneFiles.reduce((a,x)=>a+x.bytes,0),files:doneFiles.length}};
  }else if(part==='frames'){
    const d=readRenderGpu();const statusByDir=new Map();
    (d.jobs||[]).forEach(j=>statusByDir.set(safeFileName(j.code),j.status||''));
    (d.finishedCodes||[]).forEach(x=>{const k=safeFileName(x.code);if(!statusByDir.has(k))statusByDir.set(k,x.status||'done');});
    let names=[];try{names=fs.readdirSync(RENDER_GPU_DIR,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.isSymbolicLink()).map(e=>e.name);}catch(_){}
    const jobs=await Promise.all(names.map(async name=>{
      const fi=await estimateDirSizeFast(path.join(RENDER_GPU_DIR,name,'frames'));
      const si=await estimateDirSizeFast(path.join(RENDER_GPU_DIR,name,'segments'));
      const info={bytes:fi.bytes+si.bytes,files:fi.files+si.files,estimated:fi.estimated||si.estimated};
      const status=statusByDir.get(name)||'orphan';
      return{code:name,status,old:['done','cancelled','orphan'].includes(status),
        deletable:RENDER_DELETABLE.includes(status),
        canCancel:!RENDER_DELETABLE.includes(status)&&status!=='done',
        keepReason:RENDER_DELETABLE.includes(status)?'':(RENDER_KEEP_REASON[status]||('đang giữ: '+status)),...info};
    }));
    const visible=jobs.filter(x=>x.files>0||x.bytes>0||!x.deletable);
    const sum=a=>({bytes:a.reduce((x,y)=>x+y.bytes,0),files:a.reduce((x,y)=>x+y.files,0),
      estimated:a.some(x=>x.estimated)});
    value={renderFrames:sum(visible),renderFramesOld:sum(visible.filter(x=>x.old)),
      renderJobs:visible.sort((a,b)=>b.bytes-a.bytes).slice(0,30)};
  }else if(part==='cache'){
    const infos=await Promise.all(cacheDirs().map(d=>estimateDirSizeFast(d)));
    value={cache:{bytes:infos.reduce((a,x)=>a+x.bytes,0),files:infos.reduce((a,x)=>a+x.files,0),
      estimated:infos.some(x=>x.estimated)}};
  }else if(part==='uploads')value={uploads:await dirSizeInfoAsync(UPLOADS_DIR,null,deadline)};
  else throw Object.assign(new Error('Phần dung lượng không hợp lệ.'),{status:400});
  value={ok:true,version:VERSION,part,...value,measuredMs:Date.now()-started,cached:false,
    note:'Đo nhanh bằng đếm file + lấy mẫu dung lượng khung/cache; số có dấu ≈ là ước lượng. Không bao giờ xóa key/settings/token.'};
  storagePartCache.set(part,{at:Date.now(),value});
  return value;
}
async function storagePart(part){
  const hit=storagePartCache.get(part);
  if(hit){
    if(Date.now()-hit.at>30000&&!storagePartRefreshing.has(part)){
      storagePartRefreshing.add(part);
      computeStoragePart(part).catch(()=>{}).finally(()=>storagePartRefreshing.delete(part));
    }
    return{...hit.value,cached:true,cacheAgeMs:Date.now()-hit.at};
  }
  return computeStoragePart(part);
}
function cleanupStorage(body) {
  if (!body || body.confirm !== true) {
    throw Object.assign(new Error('Chưa xác nhận dọn dung lượng. Huy tick mục muốn dọn rồi bấm Dọn và xác nhận nhé.'), { status: 400 });
  }
  const targets = Array.isArray(body.targets) ? body.targets : [];
  const allowed = ['renderFramesOld', 'cache', 'uploads', 'resultsDone'];
  const chosen = allowed.filter((x) => targets.includes(x));
  const renderCodes = [...new Set((Array.isArray(body.renderCodes) ? body.renderCodes : [])
    .map((x) => safeFileName(String(x || '').trim().toUpperCase())).filter(Boolean))].slice(0, 200);
  const cancelCodes = new Set((Array.isArray(body.cancelCodes) ? body.cancelCodes : [])
    .map((x) => safeFileName(String(x || '').trim().toUpperCase())));
  const dailyKeys = [...new Set((Array.isArray(body.dailyKeys) ? body.dailyKeys : [])
    .map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 300);
  if (!chosen.length && !renderCodes.length && !dailyKeys.length)
    throw Object.assign(new Error('Chưa chọn mục nào để dọn.'), { status: 400 });
  const before = null; storagePartCache.clear();
  const removed = {};
  if (chosen.includes('renderFramesOld')) {
    let bytes = 0, files = 0, skippedFiles = 0, skippedDirs = 0;
    const cached = storagePartCache.get('frames');
    const cachedJobs = new Map(((cached && cached.value.renderJobs) || []).map((j) => [j.code, j]));
    const d = readRenderGpu(); const statusByDir = new Map();
    (d.jobs || []).forEach((j) => statusByDir.set(safeFileName(j.code), j.status || ''));
    (d.finishedCodes || []).forEach((x) => { if (!statusByDir.has(safeFileName(x.code))) statusByDir.set(safeFileName(x.code), x.status || 'done'); });
    let names = [];
    try { names = fs.readdirSync(RENDER_GPU_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name); } catch (_) {}
    for (const name of names) {
      const status = statusByDir.get(name) || 'orphan';
      if (!['done', 'cancelled', 'orphan'].includes(status)) continue;
      const known = cachedJobs.get(name);
      const r = safeRemoveDir(path.join(RENDER_GPU_DIR, name, 'frames'), RENDER_GPU_DIR,
        { knownInfo: known ? { bytes: known.bytes, files: known.files } : { bytes: 0, files: 0 } });
      bytes += r.bytes; files += r.files;
      skippedFiles += r.skippedFiles || 0; skippedDirs += r.skippedDirs || 0;
    }
    removed.renderFramesOld = { bytes, files, skippedFiles, skippedDirs };
  }
  if (chosen.includes('cache')) {
    let bytes = 0, files = 0, skippedFiles = 0, skippedDirs = 0;
    for (const d of cacheDirs()) {
      const r = safeRemoveDir(d, path.dirname(DATA_FILE), { skipSize: true });
      bytes += r.bytes; files += r.files;
      skippedFiles += r.skippedFiles || 0; skippedDirs += r.skippedDirs || 0;
    }
    removed.cache = { bytes, files, skippedFiles, skippedDirs };
  }
  if (chosen.includes('uploads')) {
    let bytes = 0, files = 0, skippedFiles = 0, skippedDirs = 0;
    let entries = [];
    try { entries = fs.readdirSync(UPLOADS_DIR, { withFileTypes: true }); } catch (_) {}
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const r = safeRemoveDir(path.join(UPLOADS_DIR, e.name), UPLOADS_DIR);
      bytes += r.bytes; files += r.files;
      skippedFiles += r.skippedFiles || 0; skippedDirs += r.skippedDirs || 0;
    }
    removed.uploads = { bytes, files, skippedFiles, skippedDirs };
  }
  if (chosen.includes('resultsDone')) {
    const done = resultsDoneFiles();
    let bytes = 0, files = 0, skippedFiles = 0; const removedIds = new Set();
    for (const x of done) {
      try {
        const st = fs.lstatSync(x.full);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        fs.rmSync(x.full, { force: true });
        bytes += st.size; files++; removedIds.add(x.entry.id);
      } catch (_) { skippedFiles++; }
    }
    if (removedIds.size) writeMedia(readMedia().filter((m) => !removedIds.has(m.id)));
    removed.resultsDone = { bytes, files, skippedFiles, skippedDirs: 0 };
  }
  const skippedJobs = []; const cancelledJobs = []; const deletedJobs = [];
  if (renderCodes.length) {
    let bytes = 0, files = 0, skippedFiles = 0, skippedDirs = 0;
    const d = readRenderGpu(); const jobByDir = new Map();
    (d.jobs || []).forEach((j) => jobByDir.set(safeFileName(j.code), j));
    const finByDir = new Map();
    (d.finishedCodes || []).forEach((x) => finByDir.set(safeFileName(x.code), x.status || 'done'));
    let dirty = false;
    for (const name of renderCodes) {
      const job = jobByDir.get(name);
      const status = job ? (job.status || '') : (finByDir.get(name) || 'orphan');
      if (!RENDER_DELETABLE.includes(status)) {
        if (job && cancelCodes.has(name)) {
          job.status = 'cancelled'; job.error = 'Huy hủy việc trong Dọn dẹp để xóa khung render.';
          job.updatedAt = Date.now(); markRenderFinished(d, job, 'cancelled');
          d.lastCheckMessage = '⏹ Đã hủy gói render ' + job.code + ' trong Dọn dẹp — app không render lại mã này.';
          dirty = true; cancelledJobs.push(job.code);
        } else {
          skippedJobs.push({ code: name, status,
            reason: (RENDER_KEEP_REASON[status] || status) +
              ' — chưa xóa. Bấm "Hủy việc + xóa khung" nếu không cần nữa.' });
          continue;
        }
      }
      for (const sub of ['frames', 'segments']) {
        const r = safeRemoveDir(path.join(RENDER_GPU_DIR, name, sub), RENDER_GPU_DIR);
        bytes += r.bytes; files += r.files;
        skippedFiles += r.skippedFiles || 0; skippedDirs += r.skippedDirs || 0;
      }
      deletedJobs.push(name);
    }
    if (dirty) writeRenderGpu(d);
    removed.renderCodes = { bytes, files, skippedFiles, skippedDirs, deletedJobs, cancelledJobs, skippedJobs };
  }
  let deletedDaily = 0;
  if (dailyKeys.length) {
    const sd = readShorts(); const keyOf = (x) => String(x.id || x.code || ((x.date || '') + '-' + (x.createdAt || x.sentAt || '')));
    const before = sd.daily.length;
    sd.daily = sd.daily.filter((x) => !dailyKeys.includes(keyOf(x)));
    deletedDaily = before - sd.daily.length;
    if (deletedDaily) writeShorts(sd);
    removed.dailyHistory = { bytes: 0, files: 0, skippedFiles: 0, skippedDirs: 0, deleted: deletedDaily };
  }
  storagePartCache.clear(); const after = { totalBytes: 0, totalFiles: 0 };
  const freedBytes = Object.values(removed).reduce((a, x) => a + x.bytes, 0);
  const freedFiles = Object.values(removed).reduce((a, x) => a + x.files, 0);
  const skippedFiles = Object.values(removed).reduce((a, x) => a + (x.skippedFiles || 0), 0);
  const skippedDirs = Object.values(removed).reduce((a, x) => a + (x.skippedDirs || 0), 0);
  const skippedNote = skippedFiles > 0
    ? ' Bỏ qua ' + skippedFiles + ' file đang bị khóa (Chrome render đang giữ cache) — phần còn lại đã dọn xong. Huy đóng Chrome render (cửa sổ Chrome của app/render) rồi bấm Dọn lại để xóa nốt số file đó.'
    : '';
  return { ok: true, removed, freedBytes, freedFiles, skippedFiles, skippedDirs,
    deletedJobs, cancelledJobs, skippedJobs, deletedDaily,
    partial: skippedFiles > 0, before, after,
    message: 'Đã dọn ' + freedFiles + ' file, giải phóng khoảng ' +
      (freedBytes >= 1073741824 ? (freedBytes / 1073741824).toFixed(2) + ' GB'
        : freedBytes >= 1048576 ? (freedBytes / 1048576).toFixed(1) + ' MB'
        : Math.round(freedBytes / 1024) + ' KB') +
      '. Key/token/settings tuyệt đối không bị xóa; video kho không tick riêng thì giữ nguyên.' +
      (cancelledJobs.length ? ' Đã hủy việc: ' + cancelledJobs.join(', ') + '.' : '') +
      (deletedDaily ? ' Đã xóa ' + deletedDaily + ' gói/lịch sử kịch bản đã chọn.' : '') +
      (skippedJobs.length ? ' Giữ lại ' + skippedJobs.length + ' mã đang chạy (' +
        skippedJobs.map((x) => x.code + ': ' + x.reason).join('; ') + ').' : '') + skippedNote };
}

/* ============================================================
   v1.7.34 — App chỉnh sửa riêng trên máy tính Giám đốc.
   OpenReel (Augani/openreel-video, MIT) đóng gói local trong
   public/apps/openreel, chỉ tải khi Huy mở icon (iframe lười),
   không upload cloud, không watermark. AIEV là bản tiếp theo:
   catalog đã có hàng riêng trong Dọn dẹp > App nhưng chưa cài ở
   v1.7.34. Gỡ app chỉ xóa module + cache/tạm/cài đặt riêng của
   đúng app đó; TUYỆT ĐỐI không xóa key/token/settings chính,
   dữ liệu chính, video kho ket-qua hay kết quả.
   ============================================================ */
const EDITOR_APPS = [
  { id: 'openreel', icon: '🎬', name: 'Chỉnh sửa video (OpenReel)',
    shortName: 'OpenReel', license: 'MIT · © Augustus Otu and Contributors',
    source: 'github.com/Augani/openreel-video',
    moduleDir: path.join(PUBLIC, 'apps', 'openreel'),
    dataDir: path.join(path.dirname(DATA_FILE), 'editor-apps', 'openreel'),
    entry: 'apps/openreel/index.html?vpai=1' },
  { id: 'aiev', icon: '🤖', name: 'Tự edit video (AIEV)',
    shortName: 'AIEV', license: 'MIT · © noti.vn',
    source: 'github.com/notivn/AIEV',
    moduleDir: path.join(PUBLIC, 'apps', 'aiev'),
    dataDir: path.join(path.dirname(DATA_FILE), 'editor-apps', 'aiev'),
    entry: 'apps/aiev/index.html?vpai=1' },
];
const EDITOR_APPS_STATE_FILE = path.join(path.dirname(DATA_FILE), 'editor-apps-state.json');
function readEditorAppsState() {
  try {
    const d = JSON.parse(fs.readFileSync(EDITOR_APPS_STATE_FILE, 'utf8'));
    return d && typeof d === 'object' ? d : {};
  } catch (_) { return {}; }
}
function writeEditorAppsState(state) {
  fs.mkdirSync(path.dirname(EDITOR_APPS_STATE_FILE), { recursive: true });
  const tmp = EDITOR_APPS_STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, EDITOR_APPS_STATE_FILE);
}
function editorAppManifest(app) {
  try {
    return JSON.parse(fs.readFileSync(path.join(app.moduleDir, 'vpai-manifest.json'), 'utf8'));
  } catch (_) { return null; }
}
function compareVersionText(a, b) {
  const pa = String(a || '0').split('.').map((x) => Number(x) || 0);
  const pb = String(b || '0').split('.').map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}
function editorAppInfo(app) {
  const manifest = editorAppManifest(app);
  const hasModule = !!(manifest && fs.existsSync(path.join(app.moduleDir, 'index.html')));
  const state = readEditorAppsState()[app.id] || {};
  const removed = !!(state.removedAt && manifest &&
    compareVersionText(manifest.version, state.removedForVersion || manifest.version) <= 0);
  const moduleInfo = dirSizeInfo(app.moduleDir);
  const dataInfo = dirSizeInfo(app.dataDir);
  return { id: app.id, icon: app.icon, name: app.name, shortName: app.shortName,
    license: app.license, source: app.source, entry: app.entry,
    version: manifest ? manifest.version : null,
    installed: hasModule && !removed,
    removed: removed || (!hasModule && !!state.removedAt),
    nextVersion: !!app.nextVersion && !hasModule,
    bytes: moduleInfo.bytes + dataInfo.bytes,
    files: moduleInfo.files + dataInfo.files,
    moduleBytes: moduleInfo.bytes, moduleFiles: moduleInfo.files,
    cacheBytes: dataInfo.bytes, cacheFiles: dataInfo.files,
    note: app.id === 'aiev' && !hasModule
      ? 'Chưa cài hoặc đã bị gỡ — cài lại bằng bản update sau.'
      : removed ? 'Đã gỡ. Cài lại bằng bản update sau (module mới hơn sẽ tự hiện icon lại).'
      : 'Module local + cache/tạm/cài đặt riêng của app này.' };
}
function publicEditorApps() {
  return { ok: true, version: VERSION, apps: EDITOR_APPS.map(editorAppInfo),
    note: 'Gỡ app chỉ xóa module/cache/tạm/icon/cài đặt riêng của đúng app đã chọn. ' +
      'Không xóa API key/token/settings chính, dữ liệu chính, video kho hay kết quả.' };
}
function uninstallEditorApps(body) {
  if (!body || body.confirm !== true) {
    throw Object.assign(new Error('Chưa xác nhận gỡ app. Huy tick app rồi bấm Xóa và xác nhận nhé.'), { status: 400 });
  }
  const ids = [...new Set((Array.isArray(body.appIds) ? body.appIds : [])
    .map((x) => String(x || '').trim()).filter(Boolean))];
  const chosen = EDITOR_APPS.filter((a) => ids.includes(a.id));
  if (!chosen.length) throw Object.assign(new Error('Chưa chọn app nào để gỡ.'), { status: 400 });
  const state = readEditorAppsState();
  const removed = [];
  for (const app of chosen) {
    const before = editorAppInfo(app);
    if (!before.installed && before.bytes === 0) {
      removed.push({ id: app.id, name: app.name, bytes: 0, files: 0,
        skippedFiles: 0, skippedDirs: 0, alreadyRemoved: true });
      continue;
    }
    const manifest = editorAppManifest(app);
    const r1 = safeRemoveDir(app.moduleDir, path.join(PUBLIC, 'apps'));
    const r2 = safeRemoveDir(app.dataDir, path.join(path.dirname(DATA_FILE), 'editor-apps'));
    state[app.id] = { removedAt: Date.now(),
      removedForVersion: manifest ? manifest.version : VERSION };
    removed.push({ id: app.id, name: app.name,
      bytes: r1.bytes + r2.bytes, files: r1.files + r2.files,
      skippedFiles: (r1.skippedFiles || 0) + (r2.skippedFiles || 0),
      skippedDirs: (r1.skippedDirs || 0) + (r2.skippedDirs || 0) });
  }
  writeEditorAppsState(state);
  storagePartCache.clear();
  const freedBytes = removed.reduce((a, x) => a + x.bytes, 0);
  const skippedFiles = removed.reduce((a, x) => a + (x.skippedFiles || 0), 0);
  return { ok: true, removed, freedBytes, skippedFiles,
    apps: EDITOR_APPS.map(editorAppInfo),
    message: 'Đã gỡ ' + removed.map((x) => x.name).join(', ') +
      ' — icon đã biến mất, app chính vẫn chạy. Chỉ module/cache/tạm/cài đặt riêng của app đã chọn bị xóa; ' +
      'API key/token/settings chính, dữ liệu chính, video kho và kết quả giữ nguyên.' +
      (skippedFiles ? ' Có ' + skippedFiles + ' file đang bị khóa nên chưa xóa được — đóng cửa sổ app đó rồi gỡ lại.' : '') +
      ' Cài lại bằng bản update sau.' };
}
function editorMediaItem(entry, index, label) {
  return { url: '/media-files/' + String(entry.filePath).split(path.sep).join('/'),
    name: entry.fileName || ('doan-' + (index + 1) + '.mp4'), kind: 'video',
    duration: Number(entry.duration) || null, label: label || ('Đoạn ' + (index + 1)) };
}
async function editorAudioFromFile(sourceFile, cacheName, duration) {
  if (!sourceFile || !fs.existsSync(sourceFile)) return null;
  const ext = path.extname(sourceFile).toLowerCase();
  if (['.mp3', '.m4a', '.aac', '.wav', '.ogg'].includes(ext)) {
    return { file: sourceFile, name: path.basename(sourceFile) };
  }
  // Video gốc/đoạn chứa nhạc: tách đúng một track audio liền mạch bằng
  // ffmpeg local vào cache riêng OpenReel (gỡ OpenReel là cache này mất,
  // video gốc/kho không bị đụng).
  const dir = path.join(EDITOR_APPS[0].dataDir, 'audio-cache');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, safeFileName(cacheName) + '.m4a');
  if (!fs.existsSync(out) || !fs.statSync(out).size) {
    const args = ['-hide_banner', '-y', '-i', sourceFile, '-vn',
      '-c:a', 'aac', '-b:a', '192k'];
    if (Number(duration) > 0) args.push('-t', String(Number(duration)));
    args.push(out);
    await runFile(ffmpegPathSync(), args, 5 * 60 * 1000);
  }
  return { file: out, name: path.basename(out) };
}
function editorAudioUrl(audio) {
  if (!audio || !audio.file) return null;
  return { url: '/api/editor-apps/openreel/file?path=' +
      encodeURIComponent(path.relative(path.dirname(DATA_FILE), audio.file)),
    name: audio.name || path.basename(audio.file), kind: 'audio' };
}
async function openReelLoadPayload(query) {
  const info = editorAppInfo(EDITOR_APPS[0]);
  if (!info.installed) {
    throw Object.assign(new Error('OpenReel chưa cài hoặc đã bị gỡ trong Dọn dẹp > App. Cài lại bằng bản update sau nhé.'), { status: 404 });
  }
  const mediaId = String(query.get('mediaId') || '');
  const mediaIds = String(query.get('mediaIds') || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10);
  const replaceJobId = String(query.get('replaceJobId') || '');
  const shortsCode = String(query.get('shortsCode') || '').toUpperCase();
  const media = readMedia();
  let entry = mediaId ? media.find((m) => m.id === mediaId) : null;
  let title = 'Video Văn Phòng AI';
  let items = [], audio = null, sourceMediaId = entry ? entry.id : '', code = shortsCode;

  const loadReplace = async (job) => {
    title = 'Thay mẫu · ' + (job.videoTitle || job.id);
    const tasks = readTasks();
    const mine = (job.taskIds || []).map((id) => tasks.find((t) => t.id === id))
      .filter(Boolean).sort((a, b) => (a.segmentIndex || 0) - (b.segmentIndex || 0));
    const segEntries = mine.map((t) => media.find((m) => m.id === t.mediaId))
      .filter((m) => m && m.filePath && fs.existsSync(path.join(RESULTS_DIR, m.filePath)));
    if (segEntries.length && segEntries.length === mine.length) {
      items = segEntries.map((m, i) => editorMediaItem(m, i, 'Đoạn thay mẫu ' + (i + 1)));
      const original = job.videoUploadId
        ? path.join(UPLOADS_DIR, path.basename(String(job.videoUploadId))) : null;
      try {
        audio = editorAudioUrl(await editorAudioFromFile(original,
          'thay-mau-' + job.id, job.videoDuration));
      } catch (_) { audio = null; }
      if (!audio && job.mergedMediaId) {
        const merged = media.find((m) => m.id === job.mergedMediaId);
        if (merged) { items = [editorMediaItem(merged, 0, 'Video hoàn chỉnh (nhạc đã liền trong file)')]; }
      }
    } else if (job.mergedMediaId) {
      const merged = media.find((m) => m.id === job.mergedMediaId);
      if (merged) items = [editorMediaItem(merged, 0, 'Video thay mẫu hoàn chỉnh')];
    }
    sourceMediaId = job.mergedMediaId || sourceMediaId;
  };
  const loadShorts = async (job) => {
    title = 'Shorts · ' + job.code + ' · ' + (job.title || '');
    code = job.code;
    const segs = (job.apiSegments || []).filter((s) => s.file && fs.existsSync(s.file));
    if (segs.length && segs.length === (job.apiSegments || []).length) {
      items = segs.map((s, i) => ({
        url: '/api/editor-apps/openreel/file?path=' +
          encodeURIComponent(path.relative(path.dirname(DATA_FILE), s.file)),
        name: 'shorts-' + job.code + '-doan-' + (i + 1) + '.mp4', kind: 'video',
        duration: Number(s.duration) || null, label: 'Đoạn Shorts ' + (i + 1) }));
      const mixed = job.audio && job.audio.mixed;
      const voice = job.audio && job.audio.voice;
      const music = job.audio && job.audio.music;
      try {
        if (mixed && fs.existsSync(mixed)) {
          audio = editorAudioUrl(await editorAudioFromFile(mixed, 'shorts-' + job.code, job.durationSeconds));
        } else if (voice && music && fs.existsSync(voice) && fs.existsSync(music)) {
          const dir = path.join(EDITOR_APPS[0].dataDir, 'audio-cache');
          fs.mkdirSync(dir, { recursive: true });
          const out = path.join(dir, safeFileName('shorts-' + job.code + '-giong-nhac') + '.m4a');
          if (!fs.existsSync(out) || !fs.statSync(out).size) {
            await runFile(ffmpegPathSync(), ['-hide_banner', '-y', '-i', voice, '-i', music,
              '-filter_complex', '[0:a]aresample=44100,apad[v];[1:a]aresample=44100,volume=0.35,apad[m];' +
              '[v][m]amix=inputs=2:duration=longest:dropout_transition=0[aout]',
              '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k',
              ...(Number(job.durationSeconds) > 0 ? ['-t', String(Number(job.durationSeconds))] : []), out],
              5 * 60 * 1000);
          }
          audio = editorAudioUrl({ file: out, name: path.basename(out) });
        } else {
          const one = [voice, music].find((f) => f && fs.existsSync(f));
          audio = editorAudioUrl(await editorAudioFromFile(one, 'shorts-' + job.code, job.durationSeconds));
        }
      } catch (_) { audio = null; }
      if (!audio) {
        const merged = media.find((m) => m.id === job.mediaId) ||
          media.find((m) => m.shortsCode === job.code && m.origin === 'api-segments');
        if (merged) items = [editorMediaItem(merged, 0, 'MP4 Shorts hoàn chỉnh (giọng/nhạc đã liền trong file)')];
      }
    } else {
      const merged = media.find((m) => m.id === job.mediaId) ||
        media.find((m) => m.shortsCode === job.code && m.type === 'video');
      if (merged) { items = [editorMediaItem(merged, 0, 'MP4 Shorts hoàn chỉnh')]; entry = merged; }
    }
    sourceMediaId = job.mediaId || sourceMediaId;
  };

  if (replaceJobId) {
    const job = readReplace().jobs.find((j) => j.id === replaceJobId);
    if (!job) throw Object.assign(new Error('Không tìm thấy việc Thay mẫu/Thay trang phục này.'), { status: 404 });
    await loadReplace(job);
  } else if (shortsCode) {
    const job = (readRenderGpu().jobs || []).find((j) => String(j.code).toUpperCase() === shortsCode);
    if (!job) throw Object.assign(new Error('Không tìm thấy gói Shorts ' + shortsCode + '.'), { status: 404 });
    await loadShorts(job);
  } else if (mediaIds.length) {
    const entries = mediaIds.map((id) => media.find((m) => m.id === id)).filter((m) => m && m.type === 'video' && m.filePath);
    if (!entries.length) throw Object.assign(new Error('Không tìm thấy video đã chọn trong kho để nạp OpenReel.'), { status: 404 });
    title = 'AI edit · ' + entries.map((m) => m.title || m.fileName || 'Video').join(' + ');
    items = entries.map((m, i) => editorMediaItem(m, i, 'Video ' + (i + 1) + ' · ' + (m.title || m.fileName || 'Video')));
    sourceMediaId = entries[0].id;
  } else if (entry) {
    if (entry.type !== 'video') {
      throw Object.assign(new Error('OpenReel chỉ nạp video. Ảnh kết quả Huy sửa bằng nút Tạo lại bản sửa nhé.'), { status: 400 });
    }
    title = entry.fileName || entry.prompt || 'Video trong kho';
    if (entry.replaceJobId) {
      const job = readReplace().jobs.find((j) => j.id === entry.replaceJobId);
      if (job) await loadReplace(job);
    }
    if (!items.length && entry.shortsCode) {
      const job = (readRenderGpu().jobs || [])
        .find((j) => String(j.code).toUpperCase() === String(entry.shortsCode).toUpperCase());
      if (job) await loadShorts(job);
    }
    if (!items.length) items = [editorMediaItem(entry, 0, 'Video trong kho Bảo Trâm')];
  }
  return { ok: true, type: 'vpai-openreel-load',
    requestId: 'openreel-' + Date.now().toString(36),
    title: String(title).slice(0, 160), width: 720, height: 1280, fps: 24,
    items, audio, sourceMediaId, shortsCode: code,
    note: items.length > 1
      ? 'Đã chuẩn bị ' + items.length + ' đoạn đúng thứ tự' +
        (audio ? ' + nhạc/giọng một track liền mạch' : '') + ', không phụ đề mặc định.'
      : items.length ? 'Đã chuẩn bị 1 video vào timeline, không phụ đề mặc định.'
      : 'Project trống 720×1280/24fps — Huy thêm media trong OpenReel.' };
}
function serveEditorFile(req, res, query) {
  const rel = String(query.get('path') || '');
  const root = path.resolve(path.dirname(DATA_FILE));
  const full = path.resolve(root, rel);
  const allowedRoots = [path.resolve(EDITOR_APPS[0].dataDir),
    path.resolve(RENDER_GPU_DIR), path.resolve(UPLOADS_DIR)];
  if (!allowedRoots.some((r) => isPathInside(full, r)) ||
      !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    return sendJson(res, 404, { error: 'Không tìm thấy file đoạn/nhạc để nạp OpenReel.' });
  }
  const ext = path.extname(full).toLowerCase();
  const types = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
    '.wav': 'audio/wav', '.ogg': 'audio/ogg' };
  res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream',
    'Content-Length': fs.statSync(full).size, 'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin' });
  return fs.createReadStream(full).pipe(res);
}
/* v1.9.4: OpenReel preview không giải mã được HEVC/H.265 (video TikTok) ->
   ffmpeg trên máy Huy chuyển sang H.264 giữ độ phân giải (tối đa 1080 cạnh
   ngắn? giữ nguyên tới 1920 cạnh dài), âm thanh gốc, trả MP4 cho editor import.
   File tạm xóa ngay sau khi trả, không lưu vào kho. */
function receiveOpenReelProxy(req, res, params) {
  const ffmpeg = ffmpegPathSync();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpai-openreel-proxy-'));
  const inFile = path.join(tmpDir, 'in' + (path.extname(String(params.get('name') || 'video.mp4')).slice(0, 8) || '.mp4'));
  const outFile = path.join(tmpDir, 'out.mp4');
  const ws = fs.createWriteStream(inFile);
  let size = 0; const MAX = 600 * 1024 * 1024; let failed = false;
  const cleanup = () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} };
  req.on('data', (chunk) => { size += chunk.length; if (size > MAX && !failed) { failed = true; req.destroy(); ws.destroy(); cleanup(); sendJson(res, 413, { error: 'Video quá lớn để chuyển codec trong OpenReel (tối đa 600MB).' }); } });
  req.pipe(ws);
  ws.on('error', () => { if (!failed) { failed = true; cleanup(); sendJson(res, 500, { error: 'Không ghi được file tạm để chuyển codec.' }); } });
  ws.on('finish', async () => {
    if (failed) return;
    try {
      await runFile(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', inFile,
        '-vf', "scale='min(1920,iw)':'-2':force_divisible_by=2",
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', outFile], 10 * 60 * 1000);
      const data = fs.readFileSync(outFile);
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': data.length,
        'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' });
      res.end(data); cleanup();
    } catch (e) {
      cleanup();
      const missing = /ENOENT|not found|không tìm/i.test(String(e && e.message || e));
      sendJson(res, missing ? 501 : 502, { error: missing
        ? 'Video dùng codec HEVC/H.265 mà trình duyệt không xem trước được. Máy chưa có ffmpeg để chuyển sang H.264: mở PowerShell chạy "winget install Gyan.FFmpeg", tắt/mở lại app rồi thêm video lại.'
        : 'Không chuyển được video sang H.264 để xem trước (' + String(e && e.message || e).slice(0, 160) + '). File có thể hỏng hoặc codec lạ; thử xuất lại MP4 H.264 rồi thêm vào.' });
    }
  });
}
function receiveOpenReelExport(req, res) {
  const info = editorAppInfo(EDITOR_APPS[0]);
  if (!info.installed) return sendJson(res, 404, { error: 'OpenReel chưa cài hoặc đã bị gỡ.' });
  const decode = (v) => { try { return decodeURIComponent(String(v || '')); } catch (_) { return String(v || ''); } };
  const title = decode(req.headers['x-vpai-title']).slice(0, 160) || 'Video OpenReel';
  const sourceMediaId = String(req.headers['x-vpai-source-media'] || '').slice(0, 120);
  const shortsCode = String(req.headers['x-vpai-shorts-code'] || '').toUpperCase().slice(0, 40);
  const now = new Date();
  const day = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') +
    '-' + String(now.getDate()).padStart(2, '0');
  const dir = path.join(RESULTS_DIR, day);
  fs.mkdirSync(dir, { recursive: true });
  const fileName = safeFileName('OpenReel ' + title) + '-' + Date.now().toString(36) + '.mp4';
  const full = path.join(dir, fileName);
  const tmp = full + '.tmp';
  const out = fs.createWriteStream(tmp);
  let bytes = 0, head = Buffer.alloc(0), failed = false;
  const fail = (status, message) => {
    if (failed) return; failed = true;
    try { out.destroy(); } catch (_) {}
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    if (!res.headersSent) sendJson(res, status, { error: message });
  };
  req.on('data', (chunk) => {
    bytes += chunk.length;
    if (head.length < 16) head = Buffer.concat([head, chunk]).subarray(0, 16);
    if (bytes > 1024 * 1024 * 1024) fail(413, 'MP4 OpenReel quá lớn (tối đa 1GB).');
  });
  req.pipe(out);
  req.on('error', () => fail(400, 'Nhận MP4 OpenReel bị gián đoạn.'));
  out.on('error', () => fail(500, 'Không ghi được MP4 vào ket-qua.'));
  out.on('finish', () => {
    if (failed) return;
    if (!bytes || head.length < 12 || head.toString('ascii', 4, 8) !== 'ftyp') {
      try { fs.rmSync(tmp, { force: true }); } catch (_) {}
      return sendJson(res, 400, { error: 'File OpenReel gửi về không phải MP4 hợp lệ.' });
    }
    fs.renameSync(tmp, full);
    const source = sourceMediaId ? readMedia().find((m) => m.id === sourceMediaId) : null;
    const entry = {
      id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      type: 'video', source: 'openreel', sourceLabel: 'Chỉnh sửa video (OpenReel)',
      creator: 'Huy chỉnh sửa bằng OpenReel local', creatorId: 'bao-tram',
      origin: 'openreel-export', taskId: null,
      replaceJobId: source ? source.replaceJobId || null : null,
      prompt: ('Bản Huy tự chỉnh sửa bằng OpenReel local từ ' + title +
        '. Không phụ đề mặc định, nhạc/giọng một track liền mạch. Bản gốc giữ nguyên.').slice(0, 4000),
      model: 'OpenReel (MIT, local)', filePath: path.relative(RESULTS_DIR, full),
      fileName, originalName: decode(req.headers['x-vpai-filename']).slice(0, 160),
      size: bytes, hash: '', width: 720, height: 1280, codec: 'H.264',
      duration: source ? source.duration || null : null, aspect: '9:16',
      status: 'review', createdAt: Date.now(), providerJobId: null,
      shortsCode: shortsCode || (source ? source.shortsCode || '' : ''),
      parentMediaId: source ? source.id : null,
      rootMediaId: source ? (source.rootMediaId || source.id) : null,
      version: source ? (source.version || 1) + 1 : 1,
      editInstruction: 'Chỉnh sửa bằng OpenReel', editRefUploadId: null,
      autoReview: { state: 'off', reviewer: 'Bảo Trâm',
        reason: 'Bản Huy tự chỉnh sửa bằng OpenReel — chờ Huy duyệt tay, không gọi API tự duyệt.' },
    };
    const media = readMedia();
    media.unshift(entry);
    writeMedia(media.slice(0, 1000));
    return sendJson(res, 201, { ok: true, media: publicMedia(entry),
      message: '100% · Đã xong · MP4 OpenReel đã vào kho Bảo Trâm/Tiếp nhận, trạng thái Chờ duyệt. Bản gốc giữ nguyên.' });
  });
}

function publicRenderGpu() {
  const d = readRenderGpu();
  const active = activeRenderJob(d);
  const job = active || d.jobs[0] || null;
  return { ok: true, version: VERSION, width: RENDER_W, height: RENDER_H, fps: RENDER_FPS,
    ffmpeg: ffmpegDetection, ffmpegGuide: FFMPEG_GUIDE,
    job: publicRenderJob(job), activeJob: publicRenderJob(active),
    jobs: d.jobs.map(publicRenderJob), finishedCodes: d.finishedCodes,
    test: d.test, lastCheckAt: d.lastCheckAt, lastError: d.lastError,
    lastBridgeCode: d.lastBridgeCode, lastBridgeAt: d.lastBridgeAt,
    lastCheckMessage: d.lastCheckMessage,
    waiting: !active,
    message: d.lastCheckMessage || (active ? '' :
      'Chưa có gói render mới từ Muse — đang chờ gói cảnh ở cầu nối (shorts-render-package). Muse đóng gói cảnh/giọng/nhạc xong app tự nhận và render GPU 720x1280/24fps khi app đang mở.') };
}
async function putRenderStatus(job, extra) {
  const pub = publicRenderJob(job);
  await putShortsBridge('shorts-render-status', {
    code: job.code, title: job.title || '', date: job.date || '',
    status: job.status, framesDone: pub.framesDone, totalFrames: job.totalFrames,
    percent: pub.percent, width: RENDER_W, height: RENDER_H, fps: RENDER_FPS,
    renderer: job.renderer || '', mediaId: job.mediaId || null,
    mediaFile: job.mediaFile || '', error: job.error || '',
    appVersion: VERSION, genre: job.genre ? cleanGenre(job.genre).id : 'realtoon', skill: job.skill || null, skillId: (job.skill && job.skill.id) || null,
    ffmpegAvailable: ffmpegDetection.available,
    ffmpegVersion: ffmpegDetection.version || '', updatedAt: Date.now(), ...(extra || {}),
  });
}
async function saveRenderAudio(code, name, value) {
  const v = String(value || '').trim();
  if (!v) return '';
  let buf = null, ext = '.mp3';
  const dataM = v.match(/^data:audio\/([a-z0-9.+-]+);base64,(.+)$/i);
  if (dataM) {
    buf = Buffer.from(dataM[2], 'base64');
    ext = '.' + dataM[1].replace('mpeg', 'mp3').replace(/[^a-z0-9]/gi, '').slice(0, 5);
  } else if (/^https?:\/\//i.test(v)) {
    const resp = await fetch(v, { signal: AbortSignal.timeout(60000) });
    if (!resp.ok) throw new Error('Không tải được file âm thanh gói render (HTTP ' + resp.status + ').');
    buf = Buffer.from(await resp.arrayBuffer());
    const m = v.match(/\.(mp3|wav|m4a|aac|ogg)(?:\?|$)/i);
    if (m) ext = '.' + m[1].toLowerCase();
  } else return '';
  const dir = renderJobDir(code);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name + ext);
  fs.writeFileSync(file, buf);
  return file;
}
async function registerRenderPackage(pkg) {
  if (!pkg || typeof pkg !== 'object') throw new Error('Gói render không đọc được (không phải JSON object).');
  const code = String(pkg.code || '').trim().toUpperCase();
  if (!/^SHORTS-[A-Z0-9]{4,}$/.test(code)) {
    throw new Error('Gói render thiếu mã SHORTS-xxxxx hợp lệ nên app chưa nhận. Muse đóng gói lại kèm mã nhé.');
  }
  const scenes = Array.isArray(pkg.scenes) ? pkg.scenes : [];
  if (!scenes.length) throw new Error('Gói render ' + code + ' chưa có cảnh (scenes) nên chưa render được.');
  const durationSeconds = Math.min(180, Math.max(1,
    Number(pkg.durationSeconds || pkg.duration || scenes[scenes.length - 1].end || 10)));
  const d = readRenderGpu();
  const finished = d.finishedCodes.find((x) => x.code === code);
  const exist = d.jobs.find((j) => j.code === code);
  if (finished || (exist && ['done', 'cancelled'].includes(exist.status))) {
    const st = (finished && finished.status) || exist.status;
    if (!finished) { markRenderFinished(d, exist, st); }
    d.lastBridgeCode = code; d.lastBridgeAt = Date.now();
    d.lastCheckMessage = '⏭ Cầu nối đang giữ gói ' + code + ' đã ' +
      (st === 'cancelled' ? 'hủy' : 'render xong') +
      ' — app bỏ qua, không render lại. Muse gửi mã mới app sẽ nhận ngay.';
    d.lastError = ''; writeRenderGpu(d);
    return { job: exist || null, duplicate: true, skipped: true, skipStatus: st,
      message: d.lastCheckMessage };
  }
  if (exist) {
    // v1.7.31: Huy đã chọn API làm hết — gói cũ đang render RTX local mà
    // chưa duyệt API thì chuyển sang chờ duyệt API, hiện nút Duyệt tạo API,
    // không tự render local nữa (trừ gói ghi rõ mode local/gpu).
    if (!['local','gpu','rtx'].includes(String(pkg.mode||'').toLowerCase()) &&
        exist.mode !== 'api-first' && !exist.costApproved &&
        ['ready','rendering','error','frames-ready'].includes(exist.status)) {
      exist.mode = 'api-first'; exist.apiSegments = apiSegmentPlan(exist);
      exist.estimatedCostB = Math.round(exist.apiSegments.reduce((a,x)=>a+x.estimatedCostB,0)*10000)/10000;
      exist.status = 'awaiting-cost-approval';
      exist.error = 'Chờ Huy duyệt tạo API: ' + exist.apiSegments.length +
        ' đoạn, ước tính khoảng ' + exist.estimatedCostB + 'B. App chưa gọi API, chưa trừ số dư.';
      exist.updatedAt = Date.now();
    }
    d.lastBridgeCode = code; d.lastBridgeAt = Date.now();
    d.lastCheckMessage = '📦 Cầu nối vẫn là gói ' + code + ' app đã nhận trước đó.';
    writeRenderGpu(d);
    return { job: exist, duplicate: true, skipped: false, message: d.lastCheckMessage };
  }
  const pkgStyle = characterStyleFromPackage(pkg);
  const pkgSel = reconcileSkillSelection(pkg.skill || pkg.skillId, pkg.genre, pkgStyle, {noSettingsFallback:true});
  if(pkgSel.skill.id==='hoat-hinh-kinh-di'&&!pkgSel.characterStyle.assetPack)
    pkgSel.characterStyle=cleanCharacterStyle({...pkgSel.characterStyle,id:'stick',stickman:{...pkgSel.characterStyle.stickman,enabled:false}});
  const cleanScenes = scenes.slice(0, 200).map((s) => ({
    start: Number(s.start || 0), end: Number(s.end || durationSeconds),
    background: String(s.background || '#87ceeb').slice(0, 32),
    ground: String(s.ground || '#7ec850').slice(0, 32),
    caption: sceneCaptionOf(s),
    captionEn: String(s.captionEn || s.caption_en || '').slice(0, 300),
    dialogue: String(s.dialogue || s.voice || s.narration || s.text || s.caption || '').slice(0, 600),
    voice: String(s.voice || s.narration || '').slice(0, 600),
    location: sceneSettingOf(s,pkg),
    backgroundText: String(s.backgroundText || (!/^#[0-9a-f]{3,8}$/i.test(String(s.background||'')) ? (s.background||'') : '')).slice(0,200),
    genre: cleanGenre(s.genre || pkg.genre).id, skill: pkgSel.skill.id,
    fx: (Array.isArray(s.fx) ? s.fx : []).map((x) => String(x).toLowerCase().slice(0, 30))
      .filter((x) => ['rain','fog','flicker','lightning','vignette'].includes(x)).slice(0, 8),
    countdown: (s.countdown === undefined || s.countdown === null || s.countdown === '') ? null
      : (Number.isFinite(Number(s.countdown)) ? Math.max(0, Math.min(99, Math.round(Number(s.countdown))))
        : String(s.countdown).slice(0, 12)),
    jumpscare: !!s.jumpscare,
    camera: (s.camera && typeof s.camera === 'object') ? s.camera : {},
    setting: sceneSettingOf(s,pkg),
    mood: String(s.mood || '').slice(0, 40),
    lens: String(s.lens || '').slice(0, 30),
    beat: String(s.beat || s.move || '').slice(0, 40),
    beatAmount: Number(s.beatAmount || 1) || 1,
    transition: String(s.transition || '').slice(0, 30),
    action: String(s.action || '').slice(0, 80),
    characterStyle: pkgSel.characterStyle, style: styleField(pkgSel.characterStyle), assetPack: pkgSel.characterStyle.assetPack,
    props: Array.isArray(s.props) ? s.props.slice(0, 60) : [],
    characters: Array.isArray(s.characters) ? s.characters.slice(0, 12) : [],
    // v1.7.27 chuẩn Huy: storyboard AI từng cảnh + camera/parallax, bỏ phụ đề
    storyboardImage: typeof (s.storyboardImage || s.storyboard || s.image) === 'string'
      ? String(s.storyboardImage || s.storyboard || s.image).slice(0, 4000000) : '',
    storyboardMode: String(s.storyboardMode || '').slice(0, 20),
    overlayCharacters: !!s.overlayCharacters,
  }));
  const job = {
    code, title: String(pkg.title || code).slice(0, 200),
    date: String(pkg.date || '').slice(0, 20),
    width: RENDER_W, height: RENDER_H, fps: RENDER_FPS,
    durationSeconds, totalFrames: Math.round(durationSeconds * RENDER_FPS),
    scenes: cleanScenes,
    genre: pkgSel.genre, skill: pkgSel.skill, skillId: pkgSel.skill.id,
    captionEn: pkg.captionEn !== undefined ? !!pkg.captionEn : cleanGenre(pkg.genre).captionEn,
    quality: pkgSel.characterStyle.assetPack ? 'style-3d-char-2d-scene-v4' : (isHorrorGenre(pkgSel.genre) ? 'horror-toon-v1' : 'realtoon-v2'),
    characterStyle: pkgSel.characterStyle,
    stickmanStyle: pkgSel.characterStyle.stickman,
    style: styleField(pkgSel.characterStyle),
    assetPack: pkgSel.characterStyle.assetPack,
    background: pkgSel.characterStyle.background,
    mood: String(pkg.mood || '').slice(0, 40),
    lens: String(pkg.lens || '').slice(0, 30),
    setting: sceneSettingOf({},pkg),
    motionBlur: pkg.motionBlur !== false,
    script: String(pkg.script || '').slice(0, 20000),
    voice: String(pkg.voice || 'Giọng nam chính, tốc độ bình thường').slice(0, 200),
    voiceSelection: pkg.voiceSelection ? cleanShortsVoice(pkg.voiceSelection) : null,
    narrationAudio: (pkg.narrationAudio && typeof pkg.narrationAudio === 'object') ? pkg.narrationAudio : null,
    captions: false, // Huy chốt bỏ phụ đề Stickman/Shorts
    music: String(pkg.music || 'Nhạc nền nhẹ theo phong cách').slice(0, 200),
    sfx: String(pkg.sfx || 'SFX theo beat cảnh').slice(0, 200),
    status: 'ready', renderer: '', error: '', mediaId: null, mediaFile: '',
    audio: {}, createdAt: Date.now(), updatedAt: Date.now(),
  };
  if (!['local','gpu','rtx'].includes(String(pkg.mode||'').toLowerCase())) { // v1.7.31 mặc định API làm hết
    job.mode = 'api-first';
    job.apiSegments = apiSegmentPlan(job);
    job.estimatedCostB = Math.round(job.apiSegments.reduce((a, x) => a + x.estimatedCostB, 0) * 10000) / 10000;
    job.costApproved = !!pkg.confirmApiCost;
    job.status = job.costApproved ? 'api-generating' : 'awaiting-cost-approval';
    job.error = job.costApproved ? '' :
      'Chờ Huy duyệt chi phí: ' + job.apiSegments.length + ' đoạn video API, ước tính khoảng ' +
      job.estimatedCostB + 'B số dư AccGiaRe (đối soát thực tế, lỗi máy chủ hoàn token). ' +
      'App CHƯA gọi API, chưa trừ số dư. Duyệt xong Muse AccGiaRe mới tạo từng đoạn theo storyboard/kịch bản, app cắt/nối/ghép giọng+nhạc+SFX MP4 720x1280/24fps, bỏ phụ đề.';
  }
  job.audio.voice = await saveRenderAudio(code, 'voice', pkg.voiceUrl || pkg.voiceDataUrl || pkg.narrationAudioDataUrl);
  job.audio.music = await saveRenderAudio(code, 'music', pkg.musicUrl || pkg.musicDataUrl);
  job.audio.mixed = await saveRenderAudio(code, 'audio', pkg.audioUrl || pkg.audioDataUrl);
  d.jobs.unshift(job); d.lastError = '';
  d.lastBridgeCode = code; d.lastBridgeAt = Date.now();
  d.lastCheckMessage = '📦 Đã nhận gói render mới ' + code + ' từ cầu nối, app bắt đầu render GPU.';
  writeRenderGpu(d);
  putRenderStatus(job, { note: job.mode === 'api-first'
    ? (job.costApproved ? 'Đã duyệt chi phí, Muse AccGiaRe tạo video từng đoạn theo storyboard.'
      : 'Chờ Huy duyệt chi phí ' + job.estimatedCostB + 'B / ' + job.apiSegments.length + ' đoạn, app chưa gọi API.')
    : 'App đã nhận gói render, bắt đầu xuất khung hình GPU 720x1280/24fps khi app đang mở.' }).catch(() => {});
  if (job.mode === 'api-first' && job.costApproved) runApiSegments(job.code).catch(() => {});
  return { job, duplicate: false, skipped: false, message: d.lastCheckMessage };
}
async function cancelRenderJob(code) {
  const d = readRenderGpu();
  const job = d.jobs.find((j) => j.code === code);
  if (!job) throw Object.assign(new Error('Chưa thấy gói render ' + code + ' trong app.'), { status: 404 });
  if (job.status === 'done') throw Object.assign(new Error('Gói ' + code + ' đã render xong, không hủy được nữa.'), { status: 409 });
  job.status = 'cancelled'; job.error = ''; job.updatedAt = Date.now();
  markRenderFinished(d, job, 'cancelled');
  d.lastCheckMessage = '⏹ Đã hủy gói render ' + code + ' — app sẽ không render lại mã này.';
  writeRenderGpu(d);
  await putRenderStatus(job, { note: 'Huy đã hủy gói render trong app.' }).catch(() => {});
  return { ok: true, cancelled: true, code, message: d.lastCheckMessage, ...publicRenderGpu() };
}
async function checkRenderPackage() {
  const d = readRenderGpu();
  d.lastCheckAt = Date.now();
  let resp;
  try {
    const bust = '?_ts=' + Date.now() + '&_nonce=' + Math.random().toString(36).slice(2, 10);
    resp = await fetch(SHORTS_BRIDGE_BASE + '/shorts-render-package' + bust,
      { cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache, no-store, max-age=0', Pragma: 'no-cache' },
        signal: AbortSignal.timeout(Number(process.env.SHORTS_BRIDGE_TIMEOUT_MS || 15000)) });
  } catch (e) {
    d.lastError = 'Không liên lạc được cầu nối render (mạng/máy chủ): ' + e.message;
    writeRenderGpu(d);
    throw new Error(d.lastError + '. Huy kiểm tra mạng rồi bấm Kiểm tra gói render lại nhé.');
  }
  if (resp.status === 404) {
    d.lastError = ''; d.lastBridgeCode = ''; d.lastBridgeAt = Date.now();
    d.lastCheckMessage = '⏳ Cầu nối chưa có gói render — app vẫn chờ gói mới từ Muse.';
    writeRenderGpu(d);
    return { waiting: !activeRenderJob(d), skipped: false, message: d.lastCheckMessage, ...publicRenderGpu() };
  }
  if (!resp.ok) {
    d.lastError = 'Cầu nối render báo lỗi HTTP ' + resp.status + '.';
    writeRenderGpu(d);
    throw new Error(d.lastError + ' Huy thử lại sau ít phút nhé.');
  }
  let pkg;
  try { pkg = await resp.json(); } catch (_) {
    d.lastError = 'Gói render trên cầu nối không phải JSON đọc được.';
    writeRenderGpu(d);
    throw new Error(d.lastError + ' Muse đóng gói lại đúng định dạng van-phong-render-package-v1 nhé.');
  }
  writeRenderGpu(d);
  const out = await registerRenderPackage(pkg);
  const pub = publicRenderGpu();
  return { waiting: !pub.activeJob, duplicate: out.duplicate, skipped: !!out.skipped,
    skipStatus: out.skipStatus || '', bridgeCode: String(pkg.code || '').toUpperCase(),
    message: out.message || pub.message, ...pub };
}

/* v1.7.27 hướng Huy chốt: API làm hết trước — Muse AccGiaRe tạo video từng
   đoạn theo storyboard/kịch bản/phong cách (nhân vật 2D đẹp đồng nhất, nền
   chiều sâu, bỏ phụ đề), app cắt/nối/ghép giọng+nhạc+SFX thành MP4
   720x1280/24fps, RTX/ffmpeg chỉ ghép/xuất. Báo chi phí + số đoạn và chờ
   Huy duyệt trước khi trừ; không tự trừ lớn. Timeout/502 tra job chống
   trừ trùng qua generateMuseMedia (Idempotency-Key + /me). */
function apiSegmentPlan(job) {
  const spec = (job.stickmanStyle && job.stickmanStyle.spec) || {};
  const segs = [];
  (job.scenes || []).forEach((sc, sceneIndex) => {
    let remaining = Math.max(1, Number(sc.end || 0) - Number(sc.start || 0));
    let part = 0;
    while (remaining > 0.01) {
      const dur = remaining <= 5 ? 5 : Math.min(10, Math.ceil(remaining));
      const chars = (sc.characters || []).map((c) =>
        [c.name, c.action, c.expression].filter(Boolean).join(' ')).join('; ');
      const prompt = [
        'Tạo video dọc 9:16 ' + dur + ' giây, phong cách ' +
          ((job.stickmanStyle && (job.stickmanStyle.code + ' ' + job.stickmanStyle.label)) || 'hoạt hình 2D') + '.',
        spec.character ? 'Nhân vật đồng nhất mọi đoạn: ' + spec.character + '.' : '',
        spec.background ? 'Bối cảnh: ' + spec.background + '.' : '',
        'Cảnh: ' + (sc.setting || sc.location || '') + '.',
        chars ? 'Hành động/biểu cảm: ' + chars + '.' : (sc.action ? 'Hành động: ' + sc.action + '.' : ''),
        sc.dialogue ? 'Nội dung kể (không hiện chữ): ' + sc.dialogue : '',
        'Camera: ' + ((sc.camera && sc.camera.move) || sc.beat || 'push-in nhẹ') +
          ', nền nhiều lớp chiều sâu parallax, nhân vật nhỏ hơn công trình/nội thất.',
        sc.storyboardImage ? 'Ảnh tham chiếu là storyboard cảnh này: giữ đúng nhân vật, trang phục, bố cục, bối cảnh và màu sắc, chỉ làm chuyển động sống động.' : '',
        'TUYỆT ĐỐI không phụ đề, không chữ, không watermark, không logo. Nhân vật 2D đẹp, mặt biểu cảm rõ, tay chân chuyển động tự nhiên.',
      ].filter(Boolean).join('\n');
      segs.push({ index: segs.length, sceneIndex, part: part++, duration: dur,
        prompt, storyboardImage: sc.storyboardImage || '',
        estimatedCostB: mediaCostEstimate('video', dur, 'muse').costB,
        status: 'pending', providerJobId: null, providerAttempt: 0,
        providerIdempotencyKey: '', chargeState: 'not-submitted', file: '', error: '' });
      remaining -= dur;
    }
  });
  return segs;
}
const apiSegmentRunning = new Set();
/* v1.7.33: TẤT CẢ đoạn Shorts API chạy song song đa luồng (trước đây vòng
   lặp tuần tự từng đoạn nên chỉnh 100 luồng vẫn gửi 1 đoạn/lần). Số request
   thật cùng lúc do hàng đợi chung withApiSlot khống chế 1–100 + tự giảm tốc
   429/5xx/timeout. Đoạn đã xong giữ nguyên; đoạn lỗi giữ providerJobId/
   Idempotency-Key để thử lại tra job cũ, không tạo/trừ trùng. */
async function runApiSegments(code) {
  if (apiSegmentRunning.has(code)) return;
  apiSegmentRunning.add(code);
  try {
    const d = readRenderGpu();
    const job = d.jobs.find((j) => j.code === code);
    if (!job || job.status === 'cancelled' || job.status === 'done') return;
    const pending = (job.apiSegments || []).filter((x) => x.status !== 'done');
    if (!pending.length) { await muxApiSegments(job); return; }
    job.status = 'api-generating'; job.error = ''; job.updatedAt = Date.now();
    job.apiStartedAt = job.apiStartedAt || Date.now();
    const sequential = job.apiRunMode === 'sequential';
    if (!sequential) pending.forEach((seg) => { seg.status = 'generating';
      seg.startedAt = seg.startedAt || Date.now(); seg.finishedAt = null; });
    writeRenderGpu(d);
    const runOne = async (seg) => {
      const out = await generateMuseMedia({
        id: job.code + '-seg' + seg.index, kind: 'video', origin: 'api-storyboard-segment',
        note: seg.prompt, duration: seg.duration, aspect: '9:16', quality: '720p',
        refDataUrls: seg.storyboardImage ? [seg.storyboardImage] : [],
        providerAttempt: seg.providerAttempt || 0, providerKeyId: seg.providerKeyId || null,
        providerIdempotencyKey: seg.providerIdempotencyKey || '',
        chargeState: seg.chargeState, uncertainCreate: seg.chargeState === 'uncertain',
      }, { resumeJobId: seg.providerJobId || null,
        onJobCreated: (jobId) => { seg.providerJobId = jobId; writeRenderGpu(d); },
        onStatus: (st, extra) => { Object.assign(seg, extra || {}); seg.providerStatus = st;
          job.updatedAt = Date.now(); writeRenderGpu(d); } });
      const dir = path.join(renderJobDir(job.code), 'segments');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'segment-' + String(seg.index).padStart(3, '0') + '.mp4');
      const resp = await fetch(out.url);
      if (!resp.ok) throw new Error('Tải video đoạn ' + (seg.index + 1) + ' lỗi HTTP ' + resp.status);
      fs.writeFileSync(file + '.tmp-' + seg.index, Buffer.from(await resp.arrayBuffer()));
      fs.renameSync(file + '.tmp-' + seg.index, file);
      Object.assign(seg, { status: 'done', file, error: '', finishedAt: Date.now(),
        providerJobId: out.providerJobId, providerAttempt: out.providerAttempt,
        providerKeyId: out.providerKeyId || seg.providerKeyId || null,
        providerIdempotencyKey: out.providerIdempotencyKey,
        chargeState: out.chargeState, chargeText: out.chargeText });
      job.updatedAt = Date.now(); writeRenderGpu(d);
      putRenderStatus(job, { note: 'API đã tạo xong đoạn ' + (seg.index + 1) + '/' +
        job.apiSegments.length + ' cho ' + job.code + '.' }).catch(() => {});
      return seg.index;
    };
    // v2.0.31: Huy chọn đa luồng (song song) hoặc theo thứ tự từng cảnh.
    let results;
    if (sequential) {
      results = [];
      for (const seg of pending.slice().sort((a, b) => a.index - b.index)) {
        seg.status = 'generating'; seg.startedAt = seg.startedAt || Date.now();
        seg.finishedAt = null; writeRenderGpu(d);
        try { results.push({ status: 'fulfilled', value: await runOne(seg) }); }
        catch (e) { results.push({ status: 'rejected', reason: e }); break; }
      }
    } else {
      results = await Promise.allSettled(pending.map(runOne));
    }
    const fresh = readRenderGpu().jobs.find((j) => j.code === code);
    if (fresh && fresh.status === 'cancelled') return;
    const errors = [];
    results.forEach((r, i) => {
      if (r.status !== 'rejected') return;
      const seg = pending[i], e = r.reason || new Error('Lỗi tạo đoạn');
      Object.assign(seg, { status: 'error', error: e.message,
        providerJobId: e.providerJobId || seg.providerJobId,
        providerAttempt: e.providerAttempt !== undefined ? e.providerAttempt : seg.providerAttempt,
        providerKeyId: e.providerKeyId || seg.providerKeyId || null,
        providerIdempotencyKey: e.providerIdempotencyKey || seg.providerIdempotencyKey,
        chargeState: e.chargeState || seg.chargeState,
        chargeText: e.chargeText || seg.chargeText || '' });
      errors.push('Đoạn ' + (seg.index + 1) + '/' + job.apiSegments.length + ': ' + e.message);
    });
    if (errors.length) {
      job.status = 'api-error';
      job.error = errors.join(' · ') +
        ' Đoạn đã xong được giữ nguyên; bấm duyệt/thử lại để tra job cũ chống trừ trùng rồi tạo tiếp đoạn lỗi.';
      job.updatedAt = Date.now(); writeRenderGpu(d);
      putRenderStatus(job).catch(() => {});
      return;
    }
    await muxApiSegments(job);
  } finally { apiSegmentRunning.delete(code); }
}
async function muxApiSegments(job) {
  const d = readRenderGpu();
  const fresh = d.jobs.find((j) => j.code === job.code) || job;
  const detected = await detectFfmpeg();
  if (!detected.available) {
    fresh.status = 'api-error';
    fresh.error = 'API đã tạo đủ ' + fresh.apiSegments.length + ' đoạn nhưng app chưa tìm thấy ffmpeg để cắt/nối/ghép MP4. Cài ffmpeg rồi bấm duyệt/thử lại — không tạo lại đoạn, không trừ thêm.';
    fresh.updatedAt = Date.now(); writeRenderGpu(d); return;
  }
  fresh.status = 'muxing'; fresh.error = ''; fresh.muxStartedAt = Date.now(); fresh.updatedAt = Date.now(); writeRenderGpu(d);
  const dir = path.join(renderJobDir(fresh.code), 'segments');
  const listFile = path.join(dir, 'concat.txt');
  fs.writeFileSync(listFile, fresh.apiSegments.map((x) =>
    "file '" + x.file.replace(/'/g, "'\\''") + "'").join('\n'));
  const day = new Date().toISOString().slice(0, 10);
  const outDir = path.join(RESULTS_DIR, day); fs.mkdirSync(outDir, { recursive: true });
  const outName = safeFileName(fresh.code + '-' + fresh.title) + '-api-720x1280-24fps.mp4';
  const outFull = path.join(outDir, outName);
  // Huy chốt nhạc/giọng liền tù một track liên tục toàn video: ưu tiên bản
  // mixed đã trộn sẵn; chưa có mới trộn voice+music một lần ở bước ghép
  // cuối, tuyệt đối không cắt/restart nhạc theo từng đoạn API.
  const audios = (fresh.audio && fresh.audio.mixed && fs.existsSync(fresh.audio.mixed))
    ? [fresh.audio.mixed]
    : [fresh.audio && fresh.audio.voice, fresh.audio && fresh.audio.music]
      .filter((f) => f && fs.existsSync(f));
  const buildArgs = (vcodec) => {
    const args = ['-y', '-f', 'concat', '-safe', '0', '-i', listFile];
    audios.forEach((f) => args.push('-i', f));
    args.push('-f', 'lavfi', '-i', 'sine=frequency=1047:sample_rate=44100'); // SFX nhẹ
    const n = audios.length + 1;
    const dur = Number(fresh.durationSeconds) || 0;
    const audioFilters = audios.map((_, i) =>
      '[' + (i + 1) + ':a]aresample=44100,asetpts=PTS-STARTPTS,apad,atrim=duration=' +
      dur.toFixed(3) + '[a' + i + ']').join(';');
    const labels = audios.map((_, i) => '[a' + i + ']').join('') + '[sfx]';
    args.push('-filter_complex',
      '[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=24,format=yuv420p[vout];' +
      (audioFilters ? audioFilters + ';' : '') +
      '[' + n + ':a]volume=0.015,tremolo=f=2:d=0.85,atrim=duration=' + dur.toFixed(3) + '[sfx];' +
      labels + 'amix=inputs=' + n + ':duration=longest:dropout_transition=0,' +
      'loudnorm=I=-14:TP=-1.5:LRA=11,atrim=duration=' + dur.toFixed(3) + '[aout]',
      '-map', '[vout]', '-map', '[aout]', '-c:v', vcodec,
      ...(vcodec === 'h264_nvenc' ? ['-preset', 'p5', '-cq', '21'] : ['-crf', '18', '-preset', 'medium']),
      '-c:a', 'aac', '-b:a', '160k', '-t', String(fresh.durationSeconds),
      '-movflags', '+faststart', outFull);
    return args;
  };
  let encoder = 'h264_nvenc (RTX ghép/xuất)';
  try { await runFile(detected.path, buildArgs('h264_nvenc'), 30 * 60 * 1000); }
  catch (_) { encoder = 'libx264 (ffmpeg ghép/xuất, máy chưa dùng được NVENC)';
    await runFile(detected.path, buildArgs('libx264'), 30 * 60 * 1000); }
  const rel = path.relative(RESULTS_DIR, outFull);
  const nowJob = readRenderGpu().jobs.find((j) => j.code === fresh.code);
  if (nowJob && nowJob.status === 'cancelled') { // Huy hủy trong Dọn dẹp lúc đang muxing
    try { fs.rmSync(outFull, { force: true }); } catch (_) {}
    return;
  }
  let entry = readMedia().find((m) => m.shortsCode === fresh.code && m.origin === 'api-segments');
  if (!entry) entry = registerMedia({
    id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    type: 'video', source: 'api-segments', creator: 'Muse AccGiaRe tạo đoạn · app cắt/nối/ghép',
    creatorId: 'shorts-3d', origin: 'api-segments', taskId: null,
    prompt: (fresh.title + ' · ' + fresh.code + ' · API từng đoạn theo storyboard, bỏ phụ đề, ghép 720x1280/24fps').slice(0, 4000),
    model: 'muse-video (AccGiaRe) + ffmpeg ' + encoder, filePath: rel, fileName: outName,
    width: RENDER_W, height: RENDER_H, codec: 'H.264', framingWarning: '',
    duration: fresh.durationSeconds, aspect: '9:16', status: 'review',
    createdAt: Date.now(), providerJobId: null, shortsCode: fresh.code,
    productName: '', productLink: '', trendName: '', trendLink: '',
    characterName: '', parentMediaId: null, rootMediaId: null, version: 1,
    editInstruction: '', editRefUploadId: null,
  });
  fresh.status = 'done'; fresh.mediaId = entry.id;
  fresh.mediaFile = rel.split(path.sep).join('/'); fresh.error = '';
  fresh.finishedAt = Date.now(); fresh.updatedAt = Date.now(); markRenderFinished(d, fresh, 'done'); writeRenderGpu(d);
  await putRenderStatus(fresh, { note: 'API tạo đủ đoạn, app đã cắt/nối/ghép MP4 720x1280/24fps vào kho Bảo Trâm.' }).catch(() => {});
}
async function approveApiSegments(code, opts = {}) {
  const apiRunMode = opts.runMode === 'sequential' ? 'sequential' : 'parallel';
  const d = readRenderGpu();
  let job = d.jobs.find((j) => j.code === code);
  if (job && job.status === 'done')
    return { ok: true, duplicate: true, ...publicRenderGpu(),
      message: 'Gói ' + code + ' đã xong MP4 trong kho — không tạo/trừ lại.' };
  if (!job) {
    // v1.7.31: gói Phương Thảo/lịch sử/Tuấn Kiệt chưa có gói render trên
    // cầu nối vẫn duyệt API được ngay từ kịch bản đã lưu trong app.
    const shorts = readShorts();
    const rec = (shorts.daily || []).find((x) => String(x.code||'').toUpperCase() === code);
    const sjob = (shorts.jobs || []).find((x) => String(x.code||'').toUpperCase() === code);
    const src = rec || sjob;
    if (!src) throw Object.assign(new Error('Chưa thấy gói ' + code + ' trong app.'), { status: 404 });
    const script = String((rec && rec.script) || (sjob && (sjob.script || sjob.topic)) || '').trim();
    if (!script) throw Object.assign(new Error('Gói ' + code + ' chưa có kịch bản nên chưa tạo API được.'), { status: 409 });
    const durationSeconds = Math.max(5, Math.min(600,
      parseDurationSeconds(src.durationSeconds || src.duration, 60)));
    const lines = script.split(/\n+/).map((x) => x.trim()).filter(Boolean);
    const chunkCount = Math.max(1, Math.ceil(durationSeconds / 10));
    const scenes = [];
    for (let i = 0; i < chunkCount; i++) {
      const start = Math.round(i * durationSeconds / chunkCount * 100) / 100;
      const end = Math.round((i + 1) * durationSeconds / chunkCount * 100) / 100;
      const part = lines.slice(Math.floor(i * lines.length / chunkCount),
        Math.max(Math.floor(i * lines.length / chunkCount) + 1,
          Math.floor((i + 1) * lines.length / chunkCount))).join(' ');
      scenes.push({ start, end, setting: String(src.title || src.topic || code).slice(0, 200),
        dialogue: part.slice(0, 600), action: part.slice(0, 200),
        camera: { move: 'push-in/pan nhẹ theo beat' }, characters: [] });
    }
    const characterStyle = src.characterStyle ? cleanCharacterStyle(src.characterStyle)
      : cleanCharacterStyle(readSettings().shortsCharacterStyle);
    job = { code, title: String(src.title || src.topic || code).slice(0, 200),
      date: String(src.date || '').slice(0, 20), width: RENDER_W, height: RENDER_H,
      fps: RENDER_FPS, durationSeconds,
      totalFrames: Math.round(durationSeconds * RENDER_FPS), scenes,
      genre: cleanGenre(src.genre), skill: src.skill || savedSkill(),
      skillId: (src.skill && src.skill.id) || (savedSkill() && savedSkill().id) || '',
      captionEn: false, quality: 'api-first', characterStyle,
      stickmanStyle: characterStyle.stickman, style: styleField(characterStyle),
      assetPack: characterStyle.assetPack, background: characterStyle.background,
      script: script.slice(0, 20000), voice: String(src.voice || shortsVoiceLabel(src.voiceSelection || readSettings().shortsVoice)),
      voiceSelection: src.voiceSelection ? cleanShortsVoice(src.voiceSelection) : null,
      narrationFile: src.narrationFile || '',
      captions: false, music: 'Nhạc nền nhẹ một track liền tù toàn video',
      sfx: 'SFX theo beat cảnh', status: 'awaiting-cost-approval', renderer: '',
      error: '', mediaId: null, mediaFile: '', audio: {},
      createdAt: Date.now(), updatedAt: Date.now(), mode: 'api-first' };
    d.jobs.unshift(job);
  }
  if (job.status === 'cancelled') { // Huy bấm duyệt là mở lại gói đã hủy
    d.finishedCodes = (d.finishedCodes || []).filter((x) => x.code !== code);
    job.status = 'awaiting-cost-approval'; job.error = '';
  }
  if (!job.apiSegments || !job.apiSegments.length) {
    job.mode = 'api-first'; job.apiSegments = apiSegmentPlan(job);
    job.estimatedCostB = Math.round(job.apiSegments.reduce((a,x)=>a+x.estimatedCostB,0)*10000)/10000;
  }
  // v2.0.31: lua chon giong HIEN TAI thang giong dong trong goi cu
  // (QLCBD: goi dong Nov, Huy da doi AccGiaRe -> duyet bang AccGiaRe,
  // khong bat xac nhan Credit Nov nua). Giong Nov: co file san thi ghep
  // luon; chua co thi Huy xac nhan Credit o lan duyet nay moi tao.
  const voiceSel = cleanShortsVoice(readSettings().shortsVoice);
  const narrProv = job.narrationAudio && job.narrationAudio.provider;
  if (narrProv && narrProv !== voiceSel.provider) {
    job.narrationAudio = null; job.narrationFile = '';
    if (job.audio) { delete job.audio.voice; delete job.audio.mixed; }
  }
  job.voiceSelection = voiceSel; job.voice = shortsVoiceLabel(voiceSel);
  if (voiceSel.provider === 'accgiare' &&
      !(job.audio && ((job.audio.voice && fs.existsSync(job.audio.voice)) ||
                      (job.audio.mixed && fs.existsSync(job.audio.mixed))))) {
    const existingAcc = [job.narrationFile,
      ((readShorts().daily || []).find((x) => String(x.code || '').toUpperCase() === code) || {}).narrationFile,
      ((readShorts().jobs || []).find((x) => String(x.code || '').toUpperCase() === code) || {}).narrationFile]
      .find((f) => f && /narration-acc/.test(f) && fs.existsSync(f));
    if (existingAcc) {
      job.audio = job.audio || {}; job.audio.voice = existingAcc;
      job.narrationFile = existingAcc; job.voiceStatus = 'ready';
    } else {
      const gen = await generateAccShortsNarration(job.script || '', voiceSel);
      const dir = renderJobDir(code); fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'narration-acc.mp3');
      fs.writeFileSync(file + '.tmp', gen.buffer); fs.renameSync(file + '.tmp', file);
      job.audio = job.audio || {}; job.audio.voice = file; job.narrationFile = file;
      job.voiceStatus = 'ready';
      job.narrationAudio = { fileName: 'narration-acc.mp3', chars: gen.chars,
        voice: gen.voice, accVoice: gen.accVoice, provider: 'accgiare', model: 'muse-tts' };
    }
  }
  if (voiceSel.provider === 'nov' && !(job.audio && job.audio.voice && fs.existsSync(job.audio.voice))) {
    const existingNarration = [job.narrationFile,
      ((readShorts().daily || []).find((x) => String(x.code || '').toUpperCase() === code) || {}).narrationFile,
      ((readShorts().jobs || []).find((x) => String(x.code || '').toUpperCase() === code) || {}).narrationFile]
      .find((f) => f && fs.existsSync(f));
    if (existingNarration) {
      job.audio = job.audio || {}; job.audio.voice = existingNarration; job.voiceStatus = 'ready';
    } else {
      const est = shortsNarrationEstimate(job.script || '');
      if (!opts.confirmNovVoice) {
        writeRenderGpu(d);
        throw Object.assign(new Error('Cần xác nhận giọng Nov ElevenLabs cho ' + code + ': ' +
          est.chars.toLocaleString('vi-VN') + ' ký tự lời đọc, khoảng ' + est.costCredit +
          ' Credit Nov (40 Credit/1.000 ký tự), giọng ' + shortsVoiceId(voiceSel) +
          '. Bấm Duyệt tạo API lại và xác nhận cả phần giọng đọc nhé.'),
          { status: 409, needConfirmNovVoice: true, estimate: est });
      }
      const gen = await generateShortsNarration(job.script || '', voiceSel);
      const dir = renderJobDir(code); fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'narration-nov.mp3');
      fs.writeFileSync(file + '.tmp', gen.buffer); fs.renameSync(file + '.tmp', file);
      job.audio = job.audio || {}; job.audio.voice = file; job.narrationFile = file;
      job.voiceStatus = 'ready';
      job.narrationAudio = { fileName: 'narration-nov.mp3', chars: gen.chars,
        costCredit: gen.costCredit, voice: gen.voice, variant: gen.variant,
        provider: 'nov', model: NOV_VOICE_MODEL };
    }
  }
  job.mode = 'api-first'; job.costApproved = true; job.status = 'api-generating'; job.apiStartedAt = job.apiStartedAt || Date.now();
  job.error = ''; job.updatedAt = Date.now(); writeRenderGpu(d);
  (()=>{ const dd=readRenderGpu(); const jj=dd.jobs.find((j)=>j.code===code); if(jj){ jj.apiRunMode=apiRunMode; writeRenderGpu(dd);} })();
  runApiSegments(code).catch(() => {});
  return { ok: true, ...publicRenderGpu(),
    message: 'Đã duyệt tạo API ' + job.apiSegments.length + ' đoạn, ước tính ' +
    job.estimatedCostB + 'B — Muse AccGiaRe tạo từng đoạn, app tự nối/ghép MP4 nhạc liền tù vào kho, timeout/502 tra job chống trừ trùng.' };
}
async function finishRenderJob(code, renderer) {
  const d = readRenderGpu();
  const job = d.jobs.find((j) => j.code === code);
  if (!job) throw Object.assign(new Error('Chưa thấy gói render ' + code + ' trong app.'), { status: 404 });
  if (job.status === 'cancelled') throw Object.assign(new Error('Gói ' + code + ' đã hủy — app không ghép/render lại mã này.'), { status: 409 });
  if (job.status === 'done') return { ok: true, duplicate: true, skipped: true, ...publicRenderGpu() };
  if (renderer) job.renderer = String(renderer).slice(0, 200);
  const framesDone = countRenderFrames(job);
  if (framesDone < job.totalFrames) {
    job.status = 'rendering'; job.updatedAt = Date.now(); writeRenderGpu(d);
    throw Object.assign(new Error('Còn thiếu ' + (job.totalFrames - framesDone) + '/' + job.totalFrames +
      ' khung hình nên chưa ghép MP4 được. App mở lại sẽ render tiếp phần thiếu.'), { status: 409 });
  }
  job.status = 'muxing'; job.error = ''; job.muxStartedAt = Date.now(); job.updatedAt = Date.now(); writeRenderGpu(d);
  const detected = await detectFfmpeg();
  if (!detected.available) {
    job.status = 'frames-ready';
    job.error = 'Đã xuất đủ ' + job.totalFrames + ' khung hình 720x1280 nhưng app chưa tìm thấy ffmpeg trên máy nên chưa ghép MP4 được. ' +
      'Khung hình vẫn giữ nguyên trong data/render-gpu/' + safeFileName(job.code) + '/frames. ' +
      'Cài ffmpeg theo hướng dẫn trong mục Render GPU rồi bấm Kiểm tra ffmpeg + Ghép MP4 lại, không render lại.';
    job.updatedAt = Date.now(); writeRenderGpu(d);
    putRenderStatus(job).catch(() => {});
    return { ok: false, ffmpegMissing: true, ...publicRenderGpu() };
  }
  const ffmpeg = detected.path;
  const day = new Date().toISOString().slice(0, 10);
  const outDir = path.join(RESULTS_DIR, day);
  fs.mkdirSync(outDir, { recursive: true });
  const outName = safeFileName(job.code + '-' + job.title) + '-720x1280-24fps.mp4';
  const outFull = path.join(outDir, outName);
  const args = ['-y', '-framerate', String(RENDER_FPS),
    '-i', path.join(renderJobDir(job.code), 'frames', 'frame-%05d.png')];
  const audios = [job.audio && job.audio.mixed, job.audio && job.audio.voice,
    job.audio && job.audio.music].filter((f) => f && fs.existsSync(f));
  audios.forEach((f) => args.push('-i', f));
  const stickman = job.stickmanStyle || (job.characterStyle && job.characterStyle.stickman);
  const useSfx = !!(stickman && stickman.enabled);
  if (useSfx) {
    const freq = {A1:392,A2:880,A3:196,A4:523,A5:330,A6:440,A7:784,A8:988,A9:659,A10:294,
      B1:660,B2:740,B3:880,B4:147,B5:587,B6:1047,B7:1319,B8:440,B9:659,B10:523}[stickman.code] || 660;
    args.push('-f', 'lavfi', '-i', 'sine=frequency=' + freq + ':sample_rate=44100');
  } else if (!audios.length) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  args.push('-map', '0:v');
  const audioInputs = audios.length + (useSfx || !audios.length ? 1 : 0);
  if (audioInputs >= 2) {
    const labels = Array.from({length: audioInputs}, (_, i) => '[' + (i + 1) + ':a]').join('');
    const sfxFilter = useSfx ? '[' + audioInputs + ':a]volume=0.018,tremolo=f=2:d=0.85[sfx];' : '';
    const mixLabels = useSfx ? labels.replace('[' + audioInputs + ':a]', '[sfx]') : labels;
    args.push('-filter_complex', sfxFilter + mixLabels +
      'amix=inputs=' + audioInputs + ':duration=first:dropout_transition=0[aout]', '-map', '[aout]');
  } else args.push('-map', '1:a');
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(RENDER_FPS),
    '-crf', '18', '-preset', 'medium', '-c:a', 'aac', '-b:a', '160k',
    '-t', String(job.durationSeconds), '-movflags', '+faststart', outFull);
  try {
    await runFile(ffmpeg, args, 30 * 60 * 1000);
  } catch (e) {
    job.status = 'frames-ready';
    job.error = 'ffmpeg ghép MP4 lỗi: ' + String(e.stderr || e.message || '').slice(-500) +
      ' Khung hình vẫn giữ nguyên, bấm Kiểm tra ffmpeg + Ghép MP4 lại. ' + FFMPEG_GUIDE;
    job.updatedAt = Date.now(); writeRenderGpu(d);
    putRenderStatus(job).catch(() => {});
    throw new Error(job.error);
  }
  const rel = path.relative(RESULTS_DIR, outFull);
  const nowJob2 = readRenderGpu().jobs.find((j) => j.code === job.code);
  if (nowJob2 && nowJob2.status === 'cancelled') {
    try { fs.rmSync(outFull, { force: true }); } catch (_) {}
    return { ok: false, cancelled: true, ...publicRenderGpu() };
  }
  let entry = readMedia().find((m) => m.shortsCode === job.code && m.origin === 'render-gpu');
  if (!entry) {
    entry = registerMedia({
      id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      type: 'video', source: 'render-gpu', creator: 'Tuấn Kiệt (Shorts 3D) — render GPU máy Huy',
      creatorId: 'shorts-3d', origin: 'render-gpu', taskId: null,
      prompt: (job.title + ' · ' + job.code + ' · render GPU 720x1280/24fps trên máy Huy' +
        (job.renderer ? ' · ' + job.renderer : '')).slice(0, 4000),
      model: 'WebGL GPU local + ffmpeg (' + detected.version.slice(0, 80) + ')', filePath: rel, fileName: outName,
      width: RENDER_W, height: RENDER_H, codec: 'H.264', framingWarning: '',
      duration: job.durationSeconds, aspect: '9:16', status: 'review',
      createdAt: Date.now(), providerJobId: null, shortsCode: job.code,
      productName: '', productLink: '', trendName: '', trendLink: '',
      characterName: '', parentMediaId: null, rootMediaId: null, version: 1,
      editInstruction: '', editRefUploadId: null,
    });
  }
  job.status = 'done'; job.mediaId = entry.id; job.mediaFile = rel.split(path.sep).join('/');
  job.error = ''; job.finishedAt = Date.now(); job.updatedAt = Date.now(); markRenderFinished(d, job, 'done'); writeRenderGpu(d);
  const sd = readShorts(); const sj = sd.jobs.find((j) => j.code === job.code);
  if (sj && !sj.mediaId) { sj.mediaId = entry.id; sj.status = 'received'; writeShorts(sd); }
  await putRenderStatus(job, { note: 'Render GPU xong, MP4 đã vào kho Bảo Trâm chờ duyệt/Muse duyệt.' }).catch(() => {});
  socialAutoPost('tiep-nhan-video', '📥 Render GPU trên máy sếp Huy xong video Shorts "' + job.title +
    '" (' + job.code + ', 720x1280/24fps), đã lưu kho Bảo Trâm chờ duyệt! 🎬',
    { eventKey: 'render-gpu-' + job.code, mediaId: entry.id, tags: ['#Shorts3D'] });
  return { ok: true, media: publicMedia(entry), ...publicRenderGpu() };
}

/* ----- Sản phẩm win: tìm công khai, không bịa ----- */
/* v1.7.48: biểu đồ đơn hàng sản phẩm win — Huy nhập số đơn theo ngày.
   Lưu riêng data/win-orders.json theo link chuẩn hoá của sản phẩm nên
   cập nhật app (zip không chứa data/) không mất, nhận lại cùng món vẫn
   giữ lịch sử đơn, không đụng key/dữ liệu khác. */
function cleanMetricNumber(v,max){const n=Number(v);return Number.isFinite(n)&&n>=0&&n<=(max||1e12)?Math.round(n*100)/100:null;}
function cleanWinOrders(raw) {
  const byDate = {};
  (Array.isArray(raw) ? raw : []).forEach((e) => {
    const date = String((e && e.date) || '').trim();
    const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return;
    const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (dt.getUTCFullYear() !== +m[1] || dt.getUTCMonth() !== +m[2] - 1 || dt.getUTCDate() !== +m[3]) return;
    const count = Math.round(Number(e && (e.count!==undefined?e.count:e.orders)));
    if (!Number.isFinite(count) || count < 0 || count > 1000000) return;
    const commission=cleanMetricNumber(e&&e.commission,1e12);
    const viewsRaw=cleanMetricNumber(e&&e.views,1e12);
    byDate[date] = { date, count,
      commission: commission===null?0:commission,
      views: viewsRaw===null?0:Math.round(viewsRaw),
      videoTitle:String((e&&e.videoTitle)||'').slice(0,240),
      videoLink:String((e&&e.videoLink)||'').slice(0,600),
      source:String((e&&e.source)||'manual').slice(0,40) };
  });
  return Object.keys(byDate).sort().slice(-366).map((date) => byDate[date]);
}
function winOrderStats(orders) {
  const list = cleanWinOrders(orders);
  const sum=(arr,f)=>arr.reduce((s,e)=>s+(Number(e[f])||0),0);
  const last=list.slice(-7),prev=list.slice(-14,-7);
  const total=sum(list,'count'),last7=sum(last,'count'),prev7=sum(prev,'count');
  const trend = !list.length ? 'none' : last7 > prev7 ? 'up' : last7 < prev7 ? 'down' : 'flat';
  const metric=(f)=>{const a=sum(last,f),b=sum(prev,f);return{total:Math.round(sum(list,f)*100)/100,last7:Math.round(a*100)/100,prev7:Math.round(b*100)/100,trend:!list.length?'none':a>b?'up':a<b?'down':'flat'};};
  return { total, last7, prev7, trend, days: list.length,
    commission:metric('commission'),views:metric('views'),
    latest: list.length ? list[list.length - 1] : null };
}
function readWinOrders() {
  const d = readJsonFile(WIN_ORDERS_FILE, { byKey: {} });
  const byKey = {};
  Object.entries((d && d.byKey) || {}).forEach(([k, v]) => {
    const orders = cleanWinOrders(v && v.orders);
    if (orders.length) byKey[k] = { name: String((v && v.name) || '').slice(0, 240),
      link: String((v && v.link) || '').slice(0, 600),
      kind:['product','video','manual'].includes(v&&v.kind)?v.kind:'product',
      videoTitle:String((v&&v.videoTitle)||'').slice(0,240),
      videoLink:String((v&&v.videoLink)||'').slice(0,600), orders };
  });
  return { byKey };
}
function writeWinOrders(data) { writeJsonFile(WIN_ORDERS_FILE, { version: 2, byKey: data.byKey }); }
function winOrderKey(p) { return canonicalLink(p && p.link) || String((p && p.id) || ''); }
/* v1.8.1 TikTok metrics thủ công/import: không mật khẩu/OTP/cookie.
   Chống trùng theo entity(sản phẩm/video)+ngày. */
function metricNormText(v){return String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/đ/g,'d').replace(/[^a-z0-9]+/g,' ').trim();}
function metricEntityKey(name,link,videoTitle,videoLink){
  const vl=canonicalLink(videoLink||''); if(vl&&/^https?:/.test(vl))return 'video:'+vl;
  const pl=canonicalLink(link||''); if(pl&&/^https?:/.test(pl))return pl;
  const label=metricNormText(videoTitle||name); return label?'manual:'+label:'';
}
function tiktokMetricsPayload(){
  const book=readWinOrders(); const entities=Object.entries(book.byKey).map(([key,v])=>({key,...v,stats:winOrderStats(v.orders)}))
    .sort((a,b)=>b.stats.commission.total-a.stats.commission.total||b.stats.total-a.stats.total);
  const byDate={};
  entities.forEach(en=>en.orders.forEach(e=>{const cur=byDate[e.date]||{date:e.date,count:0,commission:0,views:0};
    cur.count+=e.count;cur.commission=Math.round((cur.commission+e.commission)*100)/100;cur.views+=e.views;byDate[e.date]=cur;}));
  const daily=Object.values(byDate).sort((a,b)=>a.date.localeCompare(b.date));
  return {entities,daily,stats:winOrderStats(daily),entityCount:entities.length};
}
function parseMetricDate(v){
  if(v===null||v===undefined||v==='')return '';
  if(typeof v==='number'&&v>20000&&v<80000){const d=new Date(Date.UTC(1899,11,30)+Math.round(v)*86400000);return d.toISOString().slice(0,10);}
  const t=String(v).trim();
  let m=t.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/); if(m)return cleanWinOrders([{date:m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0'),count:0}]).length?m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0'):'';
  m=t.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/); if(m){const iso=m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0');return cleanWinOrders([{date:iso,count:0}]).length?iso:'';}
  const n=Number(t.replace(',','.')); if(Number.isFinite(n))return parseMetricDate(n);
  return '';
}
function parseMetricNumber(v){
  if(typeof v==='number')return Number.isFinite(v)?v:null;
  let t=String(v||'').trim().toLowerCase().replace(/₫|vnd|đồng|%|\s/g,'');
  if(!t||t==='-'||t==='—')return null;
  let mult=1; if(/(tr|m)$/.test(t)){mult=1e6;t=t.replace(/(tr|m)$/,'');}else if(/k$/.test(t)){mult=1e3;t=t.slice(0,-1);}
  if(/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t))t=t.replace(/\./g,'').replace(',','.');
  else if(/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t))t=t.replace(/,/g,'');
  else t=t.replace(',','.');
  const n=Number(t); return Number.isFinite(n)?n*mult:null;
}
function parseCsvRows(text){
  const src=String(text||'').replace(/^\ufeff/,'');
  const first=src.split(/\r?\n/).find(x=>x.trim())||'';
  const delim=[';','\t',','].sort((a,b)=>first.split(b).length-first.split(a).length)[0];
  const rows=[];let row=[],cell='',q=false;
  for(let i=0;i<src.length;i++){const c=src[i];
    if(q){if(c==='"'){if(src[i+1]==='"'){cell+='"';i++;}else q=false;}else cell+=c;}
    else if(c==='"')q=true;
    else if(c===delim){row.push(cell);cell='';}
    else if(c==='\n'){row.push(cell);rows.push(row);row=[];cell='';}
    else if(c!=='\r')cell+=c;
  }
  if(cell||row.length){row.push(cell);rows.push(row);}
  return rows.filter(r=>r.some(c=>String(c).trim()!==''));
}
function xmlUnescape(t){return String(t||'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(+n)).replace(/&amp;/g,'&');}
function unzipEntries(buf){
  const out={};let eocd=-1;
  for(let i=buf.length-22;i>=Math.max(0,buf.length-66000);i--){if(buf.readUInt32LE(i)===0x06054b50){eocd=i;break;}}
  if(eocd<0)throw new Error('File XLSX không đúng định dạng zip.');
  const count=buf.readUInt16LE(eocd+10);let off=buf.readUInt32LE(eocd+16);
  for(let n=0;n<count;n++){
    if(buf.readUInt32LE(off)!==0x02014b50)break;
    const method=buf.readUInt16LE(off+10),size=buf.readUInt32LE(off+20),nameLen=buf.readUInt16LE(off+28),
      extraLen=buf.readUInt16LE(off+30),commentLen=buf.readUInt16LE(off+32),local=buf.readUInt32LE(off+42);
    const name=buf.slice(off+46,off+46+nameLen).toString('utf8');
    const lName=buf.readUInt16LE(local+26),lExtra=buf.readUInt16LE(local+28),start=local+30+lName+lExtra;
    const comp=buf.slice(start,start+size);
    try{out[name]=method===0?comp:method===8?zlib.inflateRawSync(comp):null;}catch(_){out[name]=null;}
    off+=46+nameLen+extraLen+commentLen;
  }
  return out;
}
function parseXlsxRows(buf){
  const files=unzipEntries(buf);
  const shared=[];
  if(files['xl/sharedStrings.xml']){const xml=files['xl/sharedStrings.xml'].toString('utf8');
    for(const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)){
      shared.push([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(x=>xmlUnescape(x[1])).join(''));}}
  const sheetName=Object.keys(files).filter(k=>/^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0];
  if(!sheetName||!files[sheetName])throw new Error('Không thấy sheet dữ liệu trong file XLSX.');
  const xml=files[sheetName].toString('utf8'),rows=[];
  const colIdx=(ref)=>{let n=0;for(const c of ref.replace(/\d/g,''))n=n*26+(c.charCodeAt(0)-64);return n-1;};
  for(const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
    const row=[];
    for(const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)){
      const attrs=cm[1],ref=(attrs.match(/\br="([A-Z]+\d+)"/)||[])[1]||'A1',type=(attrs.match(/\bt="([^"]+)"/)||[])[1]||'';
      const v=(cm[2].match(/<v>([\s\S]*?)<\/v>/)||[])[1];
      const inline=[...cm[2].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(x=>xmlUnescape(x[1])).join('');
      let val=inline;
      if(v!==undefined)val=type==='s'?shared[Number(v)]||'':xmlUnescape(v);
      row[colIdx(ref)]=val;
    }
    if(row.some(c=>String(c||'').trim()!==''))rows.push(row.map(c=>c===undefined?'':c));
  }
  return rows;
}
const METRIC_FIELDS=['date','name','link','videoTitle','videoLink','orders','commission','views'];
function suggestMetricMapping(headers){
  const aliases={date:['date','ngay','thoi gian','time','day'],name:['product name','ten san pham','san pham','product','item name'],
    link:['product link','link san pham','product url','shop link'],videoTitle:['video title','ten video','video name','caption','video'],
    videoLink:['video link','link video','video url','url','link'],orders:['orders','order','so don','don hang','units sold','items sold','quantity'],
    commission:['commission','hoa hong','estimated commission','affiliate commission','earnings','doanh thu hoa hong','thu nhap'],
    views:['views','view','luot xem','video views','plays','impressions']};
  const norm=headers.map(metricNormText),mapping={};
  for(const f of METRIC_FIELDS){let best=-1,score=0;
    norm.forEach((h,i)=>{aliases[f].forEach(a=>{const sc=h===a?100:h.includes(a)?70+a.length:0;if(sc>score){score=sc;best=i;}});});
    mapping[f]=best;}
  // link chung ưu tiên video nếu đã có videoTitle, tránh dùng cùng cột cho 2 field
  const used=new Set();for(const f of ['date','views','commission','orders','videoLink','link','videoTitle','name']){
    if(mapping[f]>=0&&used.has(mapping[f]))mapping[f]=-1;else if(mapping[f]>=0)used.add(mapping[f]);}
  return mapping;
}
function metricImportAnalyze(fileName,base64,mappingIn){
  const buf=Buffer.from(String(base64||''),'base64');
  if(!buf.length)throw new Error('File trống.');
  if(buf.length>12*1024*1024)throw new Error('File tối đa 12MB nhé.');
  let rows;
  if(/\.xlsx$/i.test(fileName||'')||buf.slice(0,2).toString()==='PK')rows=parseXlsxRows(buf);
  else rows=parseCsvRows(buf.toString('utf8'));
  if(rows.length<2)throw new Error('File cần hàng tiêu đề + ít nhất 1 hàng dữ liệu.');
  const headers=rows[0].map((h,i)=>String(h||('Cột '+(i+1))).trim());
  const mapping={...suggestMetricMapping(headers)};
  if(mappingIn&&typeof mappingIn==='object')for(const f of METRIC_FIELDS){
    const v=Number(mappingIn[f]);mapping[f]=Number.isInteger(v)&&v>=-1&&v<headers.length?v:-1;}
  const get=(row,f)=>mapping[f]>=0?row[mapping[f]]:'';
  const products=readWin().products,book=readWinOrders();
  const byLink=new Map(products.map(p=>[canonicalLink(p.link),p]));
  const byName=new Map(products.map(p=>[metricNormText(p.name),p]));
  const seen=new Set(),parsed=[],errors=[];
  rows.slice(1,5001).forEach((row,idx)=>{
    const date=parseMetricDate(get(row,'date'));
    const name=String(get(row,'name')||'').trim(),link=String(get(row,'link')||'').trim();
    const videoTitle=String(get(row,'videoTitle')||'').trim(),videoLink=String(get(row,'videoLink')||'').trim();
    const orders=parseMetricNumber(get(row,'orders')),commission=parseMetricNumber(get(row,'commission')),views=parseMetricNumber(get(row,'views'));
    if(!date||(!name&&!link&&!videoTitle&&!videoLink)||(orders===null&&commission===null&&views===null)){
      if(errors.length<20)errors.push('Dòng '+(idx+2)+': thiếu ngày/sản phẩm-video hoặc số liệu.');return;}
    const product=byLink.get(canonicalLink(link))||byName.get(metricNormText(name))||null;
    const key=product?winOrderKey(product):metricEntityKey(name,link,videoTitle,videoLink);
    if(!key){if(errors.length<20)errors.push('Dòng '+(idx+2)+': không xác định được sản phẩm/video.');return;}
    const dupKey=key+'|'+date;
    const duplicate=seen.has(dupKey)||!!(book.byKey[key]&&book.byKey[key].orders.some(e=>e.date===date));
    seen.add(dupKey);
    parsed.push({row:idx+2,date,key,name:product?product.name:name,link:product?product.link:link,
      kind:videoTitle||videoLink?'video':(product?'product':'manual'),videoTitle,videoLink,
      count:Math.max(0,Math.round(orders||0)),commission:Math.max(0,commission||0),
      views:Math.max(0,Math.round(views||0)),matched:!!product,duplicate});
  });
  return {headers,mapping,rows:parsed,totalRows:rows.length-1,validRows:parsed.length,
    duplicateRows:parsed.filter(r=>r.duplicate).length,matchedRows:parsed.filter(r=>r.matched).length,
    unmatchedRows:parsed.filter(r=>!r.matched).length,errors};
}
function readWin() {
  const d = readJsonFile(WIN_FILE, { products: [], unseen: 0, settings: { auto18: false }, lastSearchAt: null, lastAutoDate: '' });
  const orderBook = readWinOrders();
  return {
    products: (Array.isArray(d.products) ? d.products : []).map((p) => {
      const saved = orderBook.byKey[winOrderKey(p)];
      const orders = saved ? saved.orders : cleanWinOrders(p.orders);
      return { ...p, orders, orderStats: winOrderStats(orders) };
    }),
    requests: Array.isArray(d.requests) ? d.requests : [],
    unseen: Number(d.unseen || 0),
    settings: { auto18: !!(d.settings && d.settings.auto18) },
    lastSearchAt: d.lastSearchAt || null, lastAutoDate: d.lastAutoDate || '',
    lastError: d.lastError || '',
    lastSearch: (d.lastSearch && typeof d.lastSearch === 'object') ? d.lastSearch : null,
    bridgeAuto: { intervalSec: 30, lastCheckAt: null, lastReceiveAt: null,
      lastAdded: 0, lastTotal: 0, lastError: '',
      ...((d.bridgeAuto && typeof d.bridgeAuto === 'object') ? d.bridgeAuto : {}),
      ...(typeof winBridgeAutoState !== 'undefined' ? winBridgeAutoState : {}) },
    tiktokMetrics: tiktokMetricsPayload(),
  };
}
function writeWin(data) { writeJsonFile(WIN_FILE, { version: 2, ...data, products: data.products.slice(0, 300).map((p) => { const { orders, orderStats, ...rest } = p; return rest; }), requests: (data.requests || []).slice(0, 50) }); }
function winCategory(name) {
  const s = ' ' + String(name || '').toLowerCase() + ' ';
  if (/chân váy|chan vay/.test(s)) return null; // Huy đã bỏ chân váy
  const isSet = /\bset\b|bộ đồ|đồ bộ|nguyên bộ|bộ nữ|set nữ|bộ váy|bộ áo/.test(s);
  if (isSet) return 'set';
  if (/quần|quan /.test(s)) return null; // không quần lẻ
  if (/đầm|dam /.test(s)) return 'đầm';
  if (/váy|vay /.test(s)) return 'váy';
  if (/áo|ao /.test(s)) return 'áo';
  return null;
}

/* Cầu nối Muse thật cho Khánh Linh (v1.4.4): parse danh sách Muse trả về.
   Nhận JSON san-pham-win hoặc text mỗi món tên + link TikTok Shop. */
function parseClaudeWinText(raw) {
  const text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return { error: 'Chưa có nội dung để nhận. Huy dán danh sách sản phẩm Muse gửi, hoặc chọn file san-pham-win JSON nhé.' };
  const codeM = text.match(/WIN-[A-Z0-9]{5}/i);
  const code = codeM ? codeM[0].toUpperCase() : '';
  // JSON (có thể nằm trong ```json ... ```)
  const jsonText = text.replace(/```(?:json)?/gi, '').trim();
  const jStart = Math.min(...[jsonText.indexOf('{'), jsonText.indexOf('[')].filter((x) => x >= 0).concat([Infinity]));
  if (jStart !== Infinity) {
    try {
      const parsed = JSON.parse(jsonText.slice(jStart));
      const list = Array.isArray(parsed) ? parsed : (parsed.products || parsed.items || []);
      if (Array.isArray(list) && list.length) return { code: code || String(parsed.code || parsed.winCode || '').toUpperCase(), products: list };
    } catch (_) { /* không phải JSON thuần, thử parse text bên dưới */ }
  }
  // Text: mỗi link TikTok là một món; tên lấy từ dòng chứa link hoặc dòng ngay trước
  const lines = text.split('\n').map((l) => l.trim());
  const products = [];
  const urlRe = /https?:\/\/[^\s<>"')\]]+/g;
  let pendingName = ''; let pendingPrice = '';
  const cleanName = (l) => l.replace(/^[-*•\d.)\s]+/, '').replace(/\*\*/g, '')
    .replace(/^(tên( sản phẩm)?|sản phẩm)\s*[:：-]\s*/i, '')
    .replace(/^(link|giá|hoa hồng|ảnh)\s*[:：].*$/i, '').trim();
  for (const line of lines) {
    if (!line) continue;
    const urls = line.match(urlRe) || [];
    const priceM = line.match(/(\d{1,3}(?:[.,]\d{3})+\s*(?:₫|đ|vnđ|k)?|\d+\s*k)\b/i);
    if (/giá/i.test(line) && priceM) pendingPrice = priceM[1].replace(/\s+/g, '');
    const shopUrl = urls.find((u) => /tiktok\.com/i.test(u));
    const imgUrl = urls.find((u) => /\.(png|jpe?g|webp)(\?|$)/i.test(u) || /image/i.test(u));
    if (shopUrl) {
      let name = cleanName(line.replace(urlRe, ''));
      if (!name || name.length < 4) name = pendingName;
      if (name) products.push({ name: name.slice(0, 240), link: shopUrl.replace(/[.,;]+$/, ''),
        price: pendingPrice || (priceM ? priceM[1].replace(/\s+/g, '') : ''),
        images: imgUrl ? [imgUrl] : [], image_url: imgUrl || '' });
      pendingName = ''; pendingPrice = '';
    } else if (imgUrl && products.length && !products[products.length - 1].image_url) {
      products[products.length - 1].images = [imgUrl];
      products[products.length - 1].image_url = imgUrl;
    } else {
      const n = cleanName(line);
      if (n && n.length >= 4 && !/^(mã|win-|gợi ý|danh sách|sản phẩm win|hoa hồng|link|ảnh|giá)/i.test(n)) pendingName = n;
    }
  }
  if (!products.length) return { error: 'Chưa thấy sản phẩm nào có tên + link TikTok Shop trong nội dung dán vào. Huy dán nguyên danh sách Muse gửi (mỗi món tên + link), hoặc chọn file san-pham-win JSON nhé.' };
  return { code, products };
}
function cleanWinProduct(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = stripTags(raw.name || raw.title || '').slice(0, 240);
  const link = canonicalLink(raw.link || raw.url || '');
  if (!name || !/^https?:\/\//.test(link)) return null;
  if (!/(^|\.)tiktok\.com/i.test(new URL(link).hostname)) return null;
  const category = raw.category && ['áo', 'váy', 'đầm', 'set'].includes(raw.category)
    ? raw.category : winCategory(name);
  if (!category) return null;
  if (!raw.category && !winCategory(name)) return null;
  const images = normalizeWinImages(raw);
  return {
    id: raw.id || uid('win'), name, link,
    price: stripTags(raw.price || '').slice(0, 60),
    images, image_url: images[0] || '',
    commission_note: stripTags(raw.commission_note || '') || 'Hoa hồng chưa xác minh (không hiện công khai, Huy kiểm tra trong TikTok Shop trước khi gắn link)',
    sold_note: stripTags(raw.sold_note || raw.sold || '').slice(0, 120),
    category, foundAt: Number(raw.foundAt || Date.now()),
    source: stripTags(raw.source || 'Nguồn công khai').slice(0, 120),
    image_note: images.length ? '' : 'Chưa có ảnh thật',
    approvalStatus: raw.approvalStatus || '', winCode: raw.winCode || '',
    motionColumnId: raw.motionColumnId || null,
    orders: cleanWinOrders(raw.orders),
  };
}
/* ----- Tìm kiếm công khai đa nguồn (v1.4.1) -----
   Nguồn chính Bing (parse b_algo + giải mã redirect ck/a u=base64),
   dự phòng DuckDuckGo HTML/Lite, Brave, Yahoo, Mojeek, Ecosia.
   Không dùng shop.tiktok.com/vn/search (404). Sequential + delay +
   cache; nguồn bị 403/429/chặn thì bỏ qua, chuyển nguồn tiếp theo. */
const SEARCH_DELAY_MS = Number(process.env.SEARCH_DELAY_MS || 400);
const searchCache = new Map();
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
function decodeSearchRedirect(href, baseUrl) {
  let raw = String(href || '').replace(/&amp;/g, '&').trim();
  if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) return '';
  try {
    const u = new URL(raw, baseUrl || 'https://www.bing.com');
    // Bing: /ck/a?...&u=a1<base64url>
    if (/bing\.com$/i.test(u.hostname) && u.pathname.startsWith('/ck/')) {
      let v = u.searchParams.get('u') || '';
      if (v.startsWith('a1')) v = v.slice(2);
      v = v.replace(/-/g, '+').replace(/_/g, '/');
      while (v.length % 4) v += '=';
      const decoded = Buffer.from(v, 'base64').toString('utf8');
      if (/^https?:\/\//.test(decoded)) return decoded;
      return '';
    }
    // DuckDuckGo: /l/?uddg=<encoded>
    if (u.searchParams.get('uddg')) return decodeURIComponent(u.searchParams.get('uddg'));
    // Google: /url?q=<encoded>
    if (/google\./i.test(u.hostname) && u.pathname === '/url' && u.searchParams.get('q')) {
      return u.searchParams.get('q');
    }
    // Yahoo: /RU=<encoded>/RK=...
    const ru = u.pathname.match(/\/RU=([^/]+)/i);
    if (ru) { try { return decodeURIComponent(ru[1]); } catch (_) {} }
    // Brave/Yandex/Mojeek/Ecosia/Qwant: link trực tiếp
    if (/^https?:$/.test(u.protocol)) return u.toString();
    return '';
  } catch (_) { return ''; }
}
function parseSearchResults(html, baseUrl) {
  const out = [];
  const text = String(html || '');
  const seen = new Set();
  const push = (name, link, around) => {
    const decoded = decodeSearchRedirect(link, baseUrl);
    if (!decoded) return;
    const canon = canonicalLink(decoded);
    if (!/(^|\.)tiktok\.com/i.test((() => { try { return new URL(canon).hostname; } catch (_) { return ''; } })())) return;
    if (seen.has(canon)) return;
    seen.add(canon);
    const img = (String(around || '').match(/<img[^>]+(?:src|data-src)="([^"]+)"/i) || [])[1] || '';
    const snippet = stripTags((String(around || '').match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '');
    out.push({
      name: stripTags(name).replace(/\s*[|–-]\s*TikTok.*$/i, '').trim(),
      link: canon,
      image_url: /^https?:\/\//.test(img) ? img.replace(/&amp;/g, '&') : '',
      sold_note: snippet.slice(0, 120),
    });
  };
  // Mọi thẻ <a> (Bing b_algo h2>a, DDG result__a, Brave snippet, Yahoo, Mojeek...)
  const anchorRe = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(text))) {
    const around = text.slice(m.index, m.index + 1800);
    push(m[2], m[1], around);
  }
  // Link TikTok nhúng trực tiếp trong trang/JSON
  const linkRe = /https?:\/\/(?:shop\.tiktok\.com\/[^\s"'<>\\]+|www\.tiktok\.com\/@[^\s"'<>\\]+\/video\/\d+[^\s"'<>\\]*|www\.tiktok\.com\/view\/product\/\d+[^\s"'<>\\]*)/gi;
  while ((m = linkRe.exec(text))) {
    const around = text.slice(Math.max(0, m.index - 900), m.index + 900);
    const img = (around.match(/https?:\/\/[^\s"'<>\\]+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"'<>\\]*)?/i) || [])[0] || '';
    const before = out.length;
    push('', m[0].replace(/\\u002F/g, '/'), around);
    if (out.length > before && img && !out[out.length - 1].image_url) {
      out[out.length - 1].image_url = img.replace(/\\u002F/g, '/');
    }
  }
  return out;
}
function parsePublicResults(html, baseUrl) { return parseSearchResults(html, baseUrl); }
const SEARCH_ENGINES = [
  { id: 'bing', name: 'Bing', base: 'https://www.bing.com',
    url: (q) => 'https://www.bing.com/search?q=' + encodeURIComponent(q) + '&count=20&mkt=vi-VN&setlang=vi&cc=VN' },
  { id: 'duckduckgo', name: 'DuckDuckGo', base: 'https://html.duckduckgo.com',
    url: (q) => 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q) + '&kl=vn-vi' },
  { id: 'duckduckgo-lite', name: 'DuckDuckGo Lite', base: 'https://lite.duckduckgo.com',
    url: (q) => 'https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(q) + '&kl=vn-vi' },
  { id: 'brave', name: 'Brave', base: 'https://search.brave.com',
    url: (q) => 'https://search.brave.com/search?q=' + encodeURIComponent(q) + '&country=vn&search_lang=vi' },
  { id: 'yahoo', name: 'Yahoo', base: 'https://search.yahoo.com',
    url: (q) => 'https://search.yahoo.com/search?p=' + encodeURIComponent(q) + '&vl=lang_vi' },
  { id: 'mojeek', name: 'Mojeek', base: 'https://www.mojeek.com',
    url: (q) => 'https://www.mojeek.com/search?q=' + encodeURIComponent(q) },
  { id: 'ecosia', name: 'Ecosia', base: 'https://www.ecosia.org',
    url: (q) => 'https://www.ecosia.org/search?q=' + encodeURIComponent(q) },
  { id: 'google', name: 'Google', base: 'https://www.google.com',
    url: (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q) + '&hl=vi&gl=vn&num=20' },
  { id: 'yandex', name: 'Yandex', base: 'https://yandex.com',
    url: (q) => 'https://yandex.com/search/?text=' + encodeURIComponent(q) },
];
function engineUrl(engine, q) {
  const override = (process.env['SEARCH_ENGINE_BASE_' + engine.id.toUpperCase().replace(/-/g, '_')] || '').replace(/\/+$/, '');
  if (override) return override + '/search?q=' + encodeURIComponent(q);
  return engine.url(q);
}
async function searchPublicMulti(queries, { want = 16, accept = () => true, state = null } = {}) {
  const found = [];
  const seen = new Set();
  const tried = [];
  const blocked = [];
  for (const engine of SEARCH_ENGINES) {
    if (found.length >= want) break;
    let engineBlocked = false;
    for (const q of queries) {
      if (found.length >= want) break;
      if (state) { state.source = engine.name; state.query = q; state.tried = [...tried]; state.found = found.length; }
      const cacheKey = engine.id + '|' + q;
      const cached = searchCache.get(cacheKey);
      let results = null;
      if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
        results = cached.results;
      } else {
        try {
          const r = await fetchPublic(engineUrl(engine, q), { timeoutMs: 20000 });
          if (r.status === 403 || r.status === 429 || r.status === 202) {
            blocked.push(engine.name + ' HTTP ' + r.status);
            engineBlocked = true;
            break;
          }
          if (!r.ok) { blocked.push(engine.name + ' HTTP ' + r.status); continue; }
          results = parseSearchResults(r.text, engine.base);
          searchCache.set(cacheKey, { at: Date.now(), results });
        } catch (e) {
          blocked.push(engine.name + ': ' + (e.name === 'AbortError' ? 'quá thời gian chờ' : e.message));
          continue;
        }
        if (SEARCH_DELAY_MS > 0) await sleepMs(SEARCH_DELAY_MS);
      }
      if (!tried.includes(engine.name)) tried.push(engine.name);
      for (const item of results || []) {
        if (!accept(item)) continue;
        const key = productIdFromLink(item.link) || canonicalLink(item.link);
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ ...item, source: 'Tìm kiếm công khai (' + engine.name + ')' });
        if (found.length >= want) break;
      }
    }
    if (engineBlocked) continue;
  }
  if (state) { state.tried = [...tried]; state.found = found.length; state.source = ''; state.query = ''; }
  return { found, tried, blocked };
}
async function enrichPublicLink(link) {
  const target = classifyTikTokLink(link) === 'short' ? await resolveTikTokShort(link) : link;
  const page = await fetchPublic(target, { timeoutMs: 20000 });
  if (!page.ok) throw new Error('Trang công khai trả về HTTP ' + page.status + ' (TikTok có thể chặn theo vùng/máy).');
  const title = metaContent(page.text, 'og:title') || stripTags((page.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  const image = metaContent(page.text, 'og:image');
  const desc = metaContent(page.text, 'og:description');
  const price = (desc.match(/[\d.,]+\s*(?:₫|đ|VND)/i) || page.text.match(/"price"\s*:\s*"?([\d.,]+)/i) || [])[0] || '';
  const imgs = [...page.text.matchAll(/https?:\/\/[^\s"'<>\\]+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"'<>\\]*)?/gi)]
    .map((x) => x[0].replace(/\\u002F/g, '/'))
    .filter((x) => /tiktok|ibyteimg|byteimg/i.test(x));
  const images = [...new Set([image, ...imgs].filter(Boolean))].slice(0, 12);
  return { name: title, link: canonicalLink(page.url || target), images, image_url: images[0] || '', price, sold_note: desc.slice(0, 120) };
}
function seasonalTerms() {
  const month = new Date().getMonth() + 1;
  if (month === 12) return ['noel', 'tất niên'];
  if (month === 1 || month === 2) return ['tết', 'du xuân'];
  if (month >= 5 && month <= 8) return ['mùa hè', 'đi biển'];
  if (month >= 9 && month <= 11) return ['thu đông', 'tay dài'];
  return ['mới nhất'];
}
const winSearchState = { busy: false, source: '', query: '', tried: [], found: 0 };
async function searchWinProducts({ count = 8 } = {}) {
  const found = [];
  if (WIN_SEARCH_BASE) {
    const r = await fetchPublic(WIN_SEARCH_BASE + '/search?count=' + count, { accept: 'application/json' });
    if (!r.ok) throw new Error('Nguồn tìm sản phẩm trả về HTTP ' + r.status);
    const data = JSON.parse(r.text);
    (data.products || []).forEach((p) => { const c = cleanWinProduct({ ...p, source: p.source || 'Nguồn công khai (mock test)' }); if (c) found.push(c); });
    return { found, tried: ['mock'], blocked: [] };
  }
  const season = seasonalTerms();
  const queries = [
    'site:shop.tiktok.com/vn/pdp váy nữ bán chạy',
    'site:shop.tiktok.com/vn/pdp đầm nữ',
    'site:shop.tiktok.com/vn/pdp áo nữ',
    'site:shop.tiktok.com/vn/pdp set bộ nữ',
    'váy đầm nữ ' + season[0] + ' tiktok shop bán chạy',
    'áo nữ ' + season[season.length - 1] + ' tiktok shop',
    'set bộ nữ tiktok shop bán chạy',
    'đầm váy nữ tiktok shop việt nam',
  ];
  winSearchState.busy = true; winSearchState.found = 0; winSearchState.tried = [];
  try {
    const { found: candidates, tried, blocked } = await searchPublicMulti(queries, {
      want: Math.max(count * 3, 18),
      state: winSearchState,
      accept: (item) => !!productIdFromLink(item.link),
    });
    // Lọc tiêu chí theo tên; món chưa có tên thì enrich og rồi lọc lại
    const prelim = [];
    for (const item of candidates) {
      const c = cleanWinProduct(item);
      if (c) prelim.push(c);
      else if (!item.name || !winCategory(item.name)) prelim.push({ ...item, images: item.image_url ? [item.image_url] : [], price: '', category: null, commission_note: '', sold_note: item.sold_note || '' });
    }
    for (const p of prelim) {
      if (found.length >= count * 2) break;
      if (!p.name || !p.images || !p.images.length || !p.category) {
        try {
          const e = await enrichPublicLink(p.link);
          if (e.name) p.name = e.name;
          if (e.images.length) { p.images = e.images; p.image_url = e.images[0]; }
          if (e.price && !p.price) p.price = e.price;
          if (e.sold_note && !p.sold_note) p.sold_note = e.sold_note;
        } catch (_) {}
        if (SEARCH_DELAY_MS > 0) await sleepMs(Math.min(SEARCH_DELAY_MS, 250));
      }
      const c = cleanWinProduct(p);
      if (c) {
        if (!c.images.length) c.sold_note = ((c.sold_note ? c.sold_note + ' · ' : '') + 'Chưa lấy được ảnh thật').slice(0, 160);
        found.push(c);
      }
    }
    return { found, tried, blocked };
  } finally {
    winSearchState.busy = false; winSearchState.source = ''; winSearchState.query = '';
  }
}
async function runWinSearch({ count = 8, one = false } = {}) {
  const data = readWin();
  const want = one ? 1 : Math.max(1, Math.min(12, Number(count) || 8));
  let result;
  try { result = await searchWinProducts({ count: want }); }
  catch (e) {
    data.lastError = 'Nhân viên Sản phẩm win chưa tìm được từ nguồn công khai: ' + e.message +
      ' TikTok có thể chặn tìm kiếm công khai trên máy/mạng này. Huy dán link sản phẩm vào ô bổ sung, nhân viên sẽ tự lấy tên/ảnh/giá công khai.';
    data.lastSearchAt = Date.now();
    data.lastSearch = { at: data.lastSearchAt, tried: [], blocked: [e.message], found: 0, added: 0 };
    writeWin(data);
    throw Object.assign(new Error(data.lastError), { status: 502 });
  }
  const existing = new Set(data.products.map((p) => productIdFromLink(p.link) || canonicalLink(p.link)));
  const fresh = [];
  for (const p of result.found) {
    const key = productIdFromLink(p.link) || canonicalLink(p.link);
    if (existing.has(key)) continue;
    existing.add(key); fresh.push(p);
    if (fresh.length >= want) break;
  }
  data.lastSearch = { at: Date.now(), tried: result.tried || [],
    blocked: [...new Set(result.blocked || [])].slice(0, 8),
    found: (result.found || []).length, added: fresh.length };
  data.products = [...fresh, ...data.products].slice(0, 300);
  data.unseen = Number(data.unseen || 0) + fresh.length;
  data.lastSearchAt = Date.now();
  data.lastError = fresh.length ? '' :
    'Chưa tìm thấy sản phẩm mới đúng tiêu chí lần này. Khánh Linh đã thử các nguồn công khai: ' +
    ((result.tried && result.tried.length) ? result.tried.join(', ') : 'Bing, DuckDuckGo, Brave') +
    ((result.blocked && result.blocked.length) ? ' (một số nguồn bị chặn: ' + [...new Set(result.blocked)].slice(0, 3).join('; ') + ')' : '') +
    '. Không bịa sản phẩm. Luồng chính: Muse thật tìm và gửi kênh Telegram 18h, Huy bấm Nhận đợt link sản phẩm win hôm nay ở đầu panel. Tìm trong app chỉ là tìm bổ sung nguồn công khai, có thể bị chặn.';
  writeWin(data);
  if (fresh.length) {
    socialAutoPost('san-pham-win', '🛍️ Mình vừa tìm được ' + fresh.length +
      ' sản phẩm win thời trang nữ mới (áo/váy/đầm/set, không quần lẻ/chân váy), đã gửi vào máy tính Giám đốc cho sếp Huy xem kèm ảnh thật và link.', { eventKey: 'win-' + Date.now(), tags: ['#SanPhamWin'] });
  }
  return { added: fresh, data };
}
function winExportJson() {
  const data = readWin();
  const now = new Date();
  const date = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  return {
    date,
    products: data.products.map((p) => ({
      name: p.name, price: p.price || '', link: p.link,
      images: (p.images || []).slice(0, 12).map((u) => ({ image_url: u })),
      image_url: p.image_url || '',
      commission_note: p.commission_note, sold_note: p.sold_note || '', category: p.category,
    })),
  };
}

/* ----- Bắt trend TikTok: luôn tìm + gợi ý ----- */
function readTrends() {
  const d = readJsonFile(TRENDS_FILE, { trends: [], unseen: 0, settings: { auto: true }, lastSearchAt: null, lastError: '' });
  return {
    trends: Array.isArray(d.trends) ? d.trends : [],
    unseen: Number(d.unseen || 0),
    settings: { auto: !!(d.settings && d.settings.auto === true && d.settings.autoMigratedV2036) },
    requests: Array.isArray(d.requests) ? d.requests : [],
    lastSearchAt: d.lastSearchAt || null, lastError: d.lastError || '',
  };
}
function writeTrends(data) { writeJsonFile(TRENDS_FILE, { version: 1, ...data, trends: data.trends.slice(0, 200) }); }
function trendFit(type, name) {
  const s = String(name || '').toLowerCase();
  if (type === 'music') return { fit: 'Hải Anh / Hạ Vii / Motion Control', idea: 'Dùng nhạc này làm nền video nhảy/thời trang dọc 9:16, hook 2 giây đầu, kết thúc nhìn thẳng camera.' };
  if (type === 'dance') return { fit: 'Hải Anh / Hạ Vii / Motion Control', idea: 'Lấy điệu nhảy làm video mẫu Motion Control: giữ mặt/trang phục/background của ảnh mẫu, chỉ lấy chuyển động + nhạc gốc.' };
  if (/áo|váy|đầm|set|bộ|thời trang|outfit/.test(s)) return { fit: 'Sản phẩm win / Hải Anh / Hạ Vii', idea: 'Quay mẫu video thời trang nữ theo format này, gắn link giỏ hàng sản phẩm win tương tự.' };
  return { fit: 'Hải Anh / Hạ Vii', idea: 'Áp dụng format này cho video dọc 9:16, giữ background rõ nét, kết thúc nhìn thẳng camera.' };
}
function cleanTrend(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = stripTags(raw.name || raw.title || '').slice(0, 240);
  const link = canonicalLink(raw.link || raw.url || '');
  if (!name || !/^https?:\/\//.test(link)) return null;
  let host = '';
  try { host = new URL(link).hostname; } catch (_) { return null; }
  if (!/(^|\.)tiktok\.com/i.test(host)) return null;
  const type = ['music', 'dance', 'video', 'hashtag'].includes(raw.type) ? raw.type
    : /\/tag\//i.test(link) || /^#/.test(name) ? 'hashtag'
    : /nhạc|music|sound|bài hát/i.test(name) ? 'music'
    : /nhảy|dance|điệu/i.test(name) ? 'dance' : 'video';
  const fit = trendFit(type, name);
  return {
    id: raw.id || uid('trend'), name, link, type,
    duration: stripTags(raw.duration || '').slice(0, 40),
    difficulty: stripTags(raw.difficulty || '').slice(0, 60),
    fit: stripTags(raw.fit || '') || fit.fit,
    idea: stripTags(raw.idea || '') || fit.idea,
    image_url: /^https?:\/\//.test(raw.image_url || raw.image || '') ? (raw.image_url || raw.image) : '',
    analysis: stripTags(raw.analysis || '').slice(0, 4000),
    status: ['new', 'seen', 'dismissed', 'assigned'].includes(raw.status) ? raw.status : 'new',
    foundAt: Number(raw.foundAt || Date.now()),
    source: stripTags(raw.source || 'Nguồn công khai').slice(0, 120),
  };
}

/* Nguồn trend TikTok công khai (không đăng nhập/cookie/tự động hoá tài khoản):
   Creative Center (hashtag/nhạc/video phổ biến), Discover/Search công khai.
   Nguồn nào chặn thì chuyển nguồn khác, không bịa trend. */
function parseTikTokPublicHtml(html, sourceName) {
  const text = String(html || '').replace(/\\u002F/g, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const out = []; const seen = new Set();
  const push = (name, link, type, image) => {
    const cleanLink = canonicalLink(link);
    if (!cleanLink || seen.has(cleanLink)) return;
    const c = cleanTrend({ name: stripTags(name || '').slice(0, 240), link: cleanLink, type,
      image_url: image || '', source: sourceName });
    if (c) { seen.add(cleanLink); out.push(c); }
  };
  // Link video/nhạc/hashtag trong HTML/JSON nhúng của trang công khai
  const linkRe = /https?:\/\/(?:www\.)?tiktok\.com\/(@[\w.\-]+\/video\/\d+|music\/[\w\-]+|tag\/[\w.\-]+)/gi;
  let m;
  while ((m = linkRe.exec(text)) && out.length < 40) {
    const around = text.slice(Math.max(0, m.index - 400), m.index + 600);
    const titleM = around.match(/"(?:title|desc|name|hashtagName|songName)"\s*:\s*"([^"]{3,160})"/i) ||
      around.match(/>([^<>]{3,120})</);
    const imgM = around.match(/https?:\/\/[^\s"'<>\\]+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"'<>\\]*)?/i);
    const kind = /(^|\/)music\//i.test(m[1]) ? 'music' : /(^|\/)tag\//i.test(m[1]) ? 'hashtag' : 'video';
    let name = titleM ? titleM[1] : '';
    if (!name && kind === 'hashtag') name = '#' + decodeURIComponent(m[1].split('/').pop());
    if (!name && kind === 'music') name = 'Nhạc trend: ' + decodeURIComponent(m[1].split('/').pop()).replace(/-/g, ' ');
    push(name, m[0], kind, imgM ? imgM[0] : '');
  }
  // Hashtag dạng text trong Creative Center (kèm link tag)
  const tagRe = /#([\p{L}\p{N}_]{2,40})/gu;
  while ((m = tagRe.exec(text)) && out.length < 40) {
    if (/^(fff|000|html|css)$/i.test(m[1])) continue;
    push('#' + m[1], 'https://www.tiktok.com/tag/' + encodeURIComponent(m[1]), 'hashtag', '');
  }
  return out;
}
async function fetchTikTokTrendSource(url, sourceName) {
  const r = await fetchPublic(url, { timeoutMs: 20000 });
  if (!r.ok) throw new Error(sourceName + ' đang chặn máy/mạng này');
  const items = parseTikTokPublicHtml(r.text, sourceName);
  return items;
}
async function searchTikTokPublicTrends(state) {
  const sources = TIKTOK_TREND_BASE
    ? [['TikTok Creative Center', TIKTOK_TREND_BASE + '/creativecenter'],
       ['TikTok Discover', TIKTOK_TREND_BASE + '/discover'],
       ['TikTok Search', TIKTOK_TREND_BASE + '/search']]
    : [['TikTok Creative Center (hashtag)', 'https://ads.tiktok.com/business/creativecenter/inspiration/popular/hashtag/pc/en'],
       ['TikTok Creative Center (nhạc)', 'https://ads.tiktok.com/business/creativecenter/inspiration/popular/music/pc/en'],
       ['TikTok Creative Center (video)', 'https://ads.tiktok.com/business/creativecenter/inspiration/popular/video/pc/en'],
       ['TikTok Discover', 'https://www.tiktok.com/discover'],
       ['TikTok Search (thời trang nữ)', 'https://www.tiktok.com/search?q=' + encodeURIComponent('thời trang nữ trend')]];
  const found = []; const tried = []; const blocked = []; const seen = new Set();
  for (const [name, url] of sources) {
    if (found.length >= 16) break;
    if (state) { state.source = name; state.tried = [...tried]; state.found = found.length; }
    tried.push(name);
    try {
      const items = await fetchTikTokTrendSource(url, name);
      for (const t of items) {
        const key = canonicalLink(t.link);
        if (seen.has(key)) continue;
        seen.add(key); found.push(t);
      }
    } catch (_) { blocked.push(name); }
    if (SEARCH_DELAY_MS > 0) await sleepMs(Math.min(SEARCH_DELAY_MS, 300));
  }
  return { found, tried, blocked };
}
/* Lấy thông tin link mẫu qua resolver tikwm (tiêu đề/ảnh bìa/thời lượng/nhạc),
   không tải video, không đăng nhập TikTok. */
async function resolveTikTokMeta(link) {
  const extracted = extractTikTokUrl(link);
  if (!extracted) return null;
  const bases = TIKWM_BASE ? [TIKWM_BASE] : ['https://www.tikwm.com', 'https://tikwm.com'];
  for (const base of bases) {
    try {
      const r = await fetchPublic(base + '/api/?url=' + encodeURIComponent(extracted) + '&hd=1',
        { timeoutMs: 20000, accept: 'application/json' });
      if (!r.ok) continue;
      const data = JSON.parse(r.text);
      const d = data.data || {};
      if (data.code !== undefined && data.code !== 0) continue;
      return {
        name: String(d.title || '').slice(0, 240),
        image_url: /^https?:\/\//.test(d.cover || d.origin_cover || '') ? (d.cover || d.origin_cover) : '',
        duration: d.duration ? d.duration + ' giây' : '',
        music: String((d.music_info && d.music_info.title) || '').slice(0, 160),
      };
    } catch (_) {}
  }
  return null;
}
/* Cầu Muse thật bắt trend: parse kết quả Muse trả (mỗi dòng tên | link | loại | hợp | ý tưởng,
   hoặc tên kèm link TikTok trong dòng). Chỉ nhận link tiktok.com thật. */
function parseClaudeTrends(text) {
  const out = []; const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const link = extractTikTokUrl(line);
    if (!link) continue;
    const parts = line.split('|').map((x) => x.trim());
    let name = parts[0].replace(/^[-*•\d.)\s]+/, '').replace(/\*\*/g, '').trim();
    if (name.includes('http')) name = name.replace(/https?:\/\/\S+/g, '').trim();
    const typeRaw = (parts.find((x) => /^(music|dance|video|hashtag|nhạc|nhảy|điệu)/i.test(x)) || '').toLowerCase();
    const type = /music|nhạc/.test(typeRaw) ? 'music' : /dance|nhảy|điệu/.test(typeRaw) ? 'dance'
      : /hashtag/.test(typeRaw) ? 'hashtag' : undefined;
    const c = cleanTrend({ name: name || 'Trend Muse gợi ý', link, type,
      fit: parts[3] || '', idea: parts[4] || parts[2] && !/^(music|dance|video|hashtag)/i.test(parts[2]) ? (parts[4] || '') : '',
      duration: (line.match(/(\d+\s*(?:giây|s))\b/i) || [])[1] || '',
      source: 'Muse thật (tab Bắt trend TikTok)' });
    if (c && !seen.has(canonicalLink(c.link))) { seen.add(canonicalLink(c.link)); out.push(c); }
  }
  return out;
}

const trendSearchState = { busy: false, source: '', query: '', tried: [], found: 0 };
async function searchTrends() {
  const found = [];
  if (TREND_SEARCH_BASE) {
    const r = await fetchPublic(TREND_SEARCH_BASE + '/search', { accept: 'application/json' });
    if (!r.ok) throw new Error('Nguồn trend trả về HTTP ' + r.status);
    const data = JSON.parse(r.text);
    (data.trends || []).forEach((t) => { const c = cleanTrend({ ...t, source: t.source || 'Nguồn công khai (mock test)' }); if (c) found.push(c); });
    return { found, tried: ['mock'], blocked: [] };
  }
  const queries = [
    'site:tiktok.com/@ nhạc đang hot việt nam',
    'site:tiktok.com/@ điệu nhảy đang hot',
    'site:tiktok.com/@ mẫu video thời trang nữ trend',
    'tiktok nhạc hot hôm nay việt nam video',
    'tiktok dance trend thời trang nữ video',
    'tiktok trend váy đầm nữ bán chạy video',
  ];
  trendSearchState.busy = true; trendSearchState.found = 0; trendSearchState.tried = [];
  try {
    // 1) Nguồn TikTok công khai trước: Creative Center + Discover/Search
    const tt = await searchTikTokPublicTrends(trendSearchState);
    const tried = [...tt.tried];
    const blocked = [...tt.blocked];
    const seenLinks = new Set(tt.found.map((t) => canonicalLink(t.link)));
    let candidates = [];
    // 2) Chưa đủ thì bổ sung nguồn tìm kiếm công khai (nguồn chặn thì chuyển nguồn)
    if (tt.found.length < 8) {
      const multi = await searchPublicMulti(queries, {
        want: 24,
        state: trendSearchState,
        accept: (item) => /tiktok\.com\/@[^/]+\/video\/\d+/i.test(item.link) || /tiktok\.com\/music\//i.test(item.link),
      });
      tried.push(...multi.tried.filter((x) => !tried.includes(x)));
      blocked.push(...multi.blocked.map((x) => String(x).replace(/\s*HTTP\s*\d+.*$/i, '').replace(/:.*$/, '')));
      candidates = multi.found.filter((item) => !seenLinks.has(canonicalLink(item.link)));
    }
    for (const item of candidates) {
      const c = cleanTrend({ name: item.name, link: item.link, image_url: item.image_url, source: item.source });
      if (c) found.push(c);
      else if (item.link) found.push({ name: '', link: item.link, image_url: item.image_url || '', source: item.source });
    }
    found.unshift(...tt.found);
    for (const t of found.slice(0, 16)) {
      if (t.type && t.type !== 'video' && t.type !== 'dance') continue; // hashtag/nhạc giữ tên từ nguồn trend
      if (t.name && t.image_url) continue;
      try {
        const meta = /\/video\//i.test(t.link) ? await resolveTikTokMeta(t.link) : null;
        if (meta) {
          if (meta.name && meta.name.length > 3) t.name = meta.name;
          if (meta.image_url) t.image_url = meta.image_url;
          if (meta.duration && !t.duration) t.duration = meta.duration;
        } else {
          const e = await enrichPublicLink(t.link);
          if (e.name && e.name.length > 3 && !/tiktok - make your day/i.test(e.name)) t.name = e.name;
          if (e.image_url) t.image_url = e.image_url;
        }
      } catch (_) {}
    }
    const cleaned = [];
    const seenClean = new Set();
    for (const t of found) {
      const c = cleanTrend(t);
      if (!c || seenClean.has(canonicalLink(c.link))) continue;
      seenClean.add(canonicalLink(c.link));
      const fit = trendFit(c.type, c.name);
      if (!c.fit || c.fit === fit.fit) c.fit = fit.fit;
      c.idea = c.idea || fit.idea;
      cleaned.push(c);
    }
    return { found: cleaned, tried, blocked: [...new Set(blocked)] };
  } finally {
    trendSearchState.busy = false; trendSearchState.source = ''; trendSearchState.query = '';
  }
}
let trendSearchBusy = false;
async function runTrendSearch() {
  if (trendSearchBusy) return { added: [], data: readTrends(), busy: true };
  trendSearchBusy = true;
  try {
    const data = readTrends();
    let result;
    try { result = await searchTrends(); }
    catch (e) {
      data.lastError = 'Gia Bảo chưa tìm được trend mới lần này — các nguồn công khai (TikTok Creative Center, Discover/Search, tìm kiếm) đang chặn máy/mạng này. ' +
        'Không bịa trend. Huy bấm “🔥 Gửi Muse thật bắt trend” để chính Muse tìm, hoặc dán link TikTok để phân tích ngay.';
      data.lastSearchAt = Date.now(); writeTrends(data);
      throw Object.assign(new Error(data.lastError), { status: 502 });
    }
    const existing = new Set(data.trends.map((t) => canonicalLink(t.link)));
    const fresh = [];
    for (const t of result.found) {
      const key = canonicalLink(t.link);
      if (existing.has(key)) continue;
      existing.add(key); fresh.push(t);
      if (fresh.length >= 8) break;
    }
    data.trends = [...fresh, ...data.trends].slice(0, 200);
    data.unseen = Number(data.unseen || 0) + fresh.length;
    data.lastSearchAt = Date.now();
    data.lastError = fresh.length ? '' :
      'Chưa thấy trend mới lần này. Gia Bảo đã thử TikTok Creative Center, TikTok Discover/Search và nguồn tìm kiếm công khai' +
      ((result.blocked && result.blocked.length) ? ' (một số nguồn đang chặn máy/mạng này)' : '') +
      '. Không bịa trend/link. Huy bấm “🔥 Gửi Muse thật bắt trend” để chính Muse tìm, thử lại sau, hoặc dán link TikTok để phân tích ngay.';
    writeTrends(data);
    if (fresh.length) {
      socialAutoPost('bat-trend', '🔥 Mình vừa bắt được ' + fresh.length +
        ' trend TikTok mới (nhạc/điệu nhảy/mẫu video), đã gửi gợi ý vào máy tính Giám đốc cho sếp Huy. Bấm Giao việc ngay là đội làm luôn!', { eventKey: 'trend-' + Date.now(), tags: ['#BatTrendTikTok'] });
    }
    return { added: fresh, data };
  } finally { trendSearchBusy = false; }
}


/* ----- Nhân viên Phân tích & Thay mẫu ----- */
const REPLACE_FILE = process.env.REPLACE_FILE || path.join(path.dirname(DATA_FILE), 'replace.json');
function readReplace() {
  const d = readJsonFile(REPLACE_FILE, { jobs: [], chats: [] });
  return { jobs: Array.isArray(d.jobs) ? d.jobs : [], chats: Array.isArray(d.chats) ? d.chats : [] };
}
function writeReplace(data) {
  writeJsonFile(REPLACE_FILE, { version: 1, jobs: data.jobs.slice(0, 60), chats: data.chats.slice(-200) });
}
function replaceCreationLocked(job) {
  // v1.7.23: đã duyệt tạo một lần là khóa trạng thái tạo. Lỗi API giữ ở
  // create-error kèm lỗi thật + nút thử lại đoạn lỗi, TUYỆT ĐỐI không tự quay
  // về chờ duyệt (duyệt lại sẽ tạo task trùng/trừ số dư hai lần).
  return !!job && (job.status === 'creating' || job.status === 'review' ||
    job.status === 'create-error' || !!job.approvedAt ||
    (Array.isArray(job.taskIds) && job.taskIds.length > 0));
}
function replaceAnalysisComplete(job) {
  // v1.7.21: đã có kết quả phân tích thì mở duyệt ngay, kể cả trạng thái cũ
  // bị lệch (error/analyzing/need-frames) do timeout/mở lại app.
  // v1.7.23: nhưng việc đã duyệt tạo (creating/review/create-error/có task)
  // thì không mở duyệt nữa.
  return !!job && !replaceCreationLocked(job) &&
    typeof job.analysis === 'string' && job.analysis.trim().length > 0;
}
function replaceSegmentProgress(job, tasks) {
  const plan = (job.segmentPlan && job.segmentPlan.segments) ? job.segmentPlan : replaceSegmentPlan(job);
  const mine = (job.taskIds || []).map((id) => tasks.find((t) => t.id === id)).filter(Boolean)
    .sort((a, b) => (a.segmentIndex || 0) - (b.segmentIndex || 0));
  return mine.map((t, i) => {
    const seg = plan.segments[t.segmentIndex !== undefined ? t.segmentIndex : i] || {};
    const state = t.status === 'review' || t.status === 'done' ? 'done'
      : t.runState === 'error' ? 'error'
      : t.runState === 'running' ? 'running'
      : t.runState === 'queued' ? 'queued' : 'waiting';
    return {
      taskId: t.id, index: (t.segmentIndex !== undefined ? t.segmentIndex : i),
      start: seg.start !== undefined ? seg.start : t.segmentStart,
      end: seg.end !== undefined ? seg.end : t.segmentEnd,
      requestDuration: seg.requestDuration || t.duration,
      state, runState: t.runState || null, status: t.status,
      providerStatus: t.providerStatus || null,
      providerProgress: t.providerProgress !== undefined ? t.providerProgress : null,
      providerJobId: t.providerJobId || null,
      mediaId: t.mediaId || null, error: t.error || '',
      mediaStatus: t.mediaStatus || '',
      runStartedAt: t.runStartedAt || null, runFinishedAt: t.runFinishedAt || null,
      providerUpdatedAt: t.providerUpdatedAt || null,
      uncertainCreate: !!t.uncertainCreate,
      safeNewAttempt: !!t.safeNewAttempt,
      chargeState: t.chargeState || (t.status === 'review' || t.status === 'done' ? 'charged'
        : t.providerJobId ? 'reserved' : t.uncertainCreate ? 'uncertain' : 'not-submitted'),
      chargeText: t.chargeText || chargeTextFor(
        t.status === 'review' || t.status === 'done' ? 'charged'
        : t.providerJobId ? 'reserved' : t.uncertainCreate ? 'uncertain' : 'not-submitted',
        mediaCostEstimate('video', t.duration, 'muse').costB),
      estimatedCostB: t.estimatedCostB !== undefined ? t.estimatedCostB
        : mediaCostEstimate('video', t.duration, 'muse').costB,
      balanceBeforeB: t.balanceBeforeB !== undefined ? t.balanceBeforeB : null,
      balanceAfterB: t.balanceAfterB !== undefined ? t.balanceAfterB : null,
      providerSubmitAttempts: t.providerSubmitAttempts || 0,
      providerHttpStatus: t.providerHttpStatus || null,
      providerErrorCode: t.providerErrorCode || null,
      providerError: t.providerError || '',
      queueScope: (state === 'queued' && !t.providerJobId) ? 'app'
        : (['queued', 'pending'].includes(t.providerStatus) && t.providerJobId) ? 'accgiare' : null,
    };
  });
}
function syncReplaceJobFromTasks(job, tasks, data) {
  if (!replaceCreationLocked(job)) return false;
  const mine = (job.taskIds || []).map((id) => tasks.find((t) => t.id === id)).filter(Boolean);
  if (!mine.length) return false;
  const done = mine.filter((t) => t.status === 'review' || t.status === 'done');
  const failed = mine.filter((t) => t.runState === 'error');
  const active = mine.filter((t) => t.runState === 'running' || t.runState === 'queued');
  let changed = false;
  const set = (k, v) => { if (job[k] !== v) { job[k] = v; changed = true; } };
  if (done.length === mine.length) {
    set('status', 'review'); set('error', ''); set('errorKind', '');
  } else if (active.length) {
    set('status', 'creating');
    // Một đoạn lỗi trong khi đoạn kia còn chạy: giữ creating + hiện lỗi đoạn,
    // không lật cả việc về error/chờ duyệt.
    if (failed.length) {
      set('error', failed.map((t) => 'Đoạn ' + ((t.segmentIndex || 0) + 1) + ': ' + (t.error || 'lỗi API')).join(' · '));
      set('errorKind', 'create-api-partial');
    } else { set('error', ''); set('errorKind', ''); }
  } else if (failed.length) {
    set('status', 'create-error'); set('errorKind', 'create-api');
    set('error', failed.map((t) => 'Đoạn ' + ((t.segmentIndex || 0) + 1) + ': ' + (t.error || 'lỗi API không rõ')).join(' · '));
  } else {
    // Có task nhưng không chạy/không lỗi/không xong (app tắt giữa chừng):
    // khóa ở create-error để Huy thử lại đúng đoạn, không quay về duyệt.
    set('status', 'create-error'); set('errorKind', 'create-interrupted');
    set('error', 'Lượt tạo bị gián đoạn (app tắt/mở lại) trước khi AccGiaRe trả kết quả. Bấm “Thử lại đoạn lỗi” để tiếp tục đúng đoạn chưa xong, không duyệt tạo lại từ đầu.');
  }
  return changed;
}
function replaceAnalysisState(job) {
  if (!job) return 'missing';
  if (job.status === 'creating') return 'creating';
  if (job.status === 'review') return 'review';
  if (job.status === 'create-error') return 'create-error';
  if (replaceAnalysisComplete(job)) return 'awaiting-approval';
  if (job.status === 'need-image') return 'need-image';
  if (job.status === 'need-frames') return 'need-frames';
  if (job.status === 'analyzing') return 'analyzing';
  return 'error';
}
function replaceAnalysisGateError(job) {
  const reason = !job ? 'Không tìm thấy việc thay mẫu này.'
    : job.status === 'need-image' ? 'Việc thay mẫu chưa có ảnh mẫu và chưa phân tích khung hình.'
    : job.status === 'need-frames' ? 'App đang trích khung hình, phân tích chưa hoàn thành.'
    : job.status === 'analyzing' ? 'App đang phân tích khung hình, phân tích chưa hoàn thành.'
    : job.status === 'error' ? 'Phân tích khung hình chưa thành công' +
        (job.error ? ': ' + String(job.error).slice(0, 240) : '.')
    : job.status === 'awaiting-approval' ? 'Việc đang chờ duyệt nhưng chưa có nội dung phân tích khung hình hoàn chỉnh.'
    : 'Phân tích khung hình chưa hoàn thành (trạng thái hiện tại: ' + (job.status || 'chưa rõ') + ').';
  return Object.assign(new Error('🔒 Chưa tạo video được: ' + reason +
    ' Huy bấm “Phân tích lại” và chờ phân tích xong rồi mới bấm “Duyệt tạo video bằng API”. ' +
    'Chưa tạo video, chưa trừ số dư.'),
    { status: 409, code: 'ANALYSIS_REQUIRED', analysisRequired: true });
}
function recoverStuckReplaceJobs() {
  const data = readReplace();
  const now = Date.now();
  let changed = false;
  const tasks = readTasks();
  for (const job of data.jobs) {
    if (replaceCreationLocked(job)) {
      if (syncReplaceJobFromTasks(job, tasks, data)) changed = true;
      continue;
    }
    // Khôi phục khi mở lại app: phân tích đã ra kết quả nhưng trạng thái còn
    // analyzing/error/need-frames thì đưa về chờ duyệt và mở nút ngay.
    if (replaceAnalysisComplete(job) && job.status !== 'awaiting-approval') {
      job.status = 'awaiting-approval'; job.error = ''; job.errorKind = '';
      job.analysisFinishedAt = job.analysisFinishedAt || now;
      job.analysisRunId = Number(job.analysisRunId || 0) + 1;
      changed = true; continue;
    }
    if (job.status === 'awaiting-approval' &&
        !(typeof job.analysis === 'string' && job.analysis.trim())) {
      job.status = 'error'; job.errorKind = 'analysis-empty';
      job.error = 'Phân tích chưa có nội dung kết quả nên chưa duyệt tạo video được. Huy bấm “Phân tích lại” và chờ phân tích xong. Chưa tạo video, chưa trừ số dư.';
      job.analysisFinishedAt = now; changed = true; continue;
    }
    if (job.status !== 'analyzing' && job.status !== 'need-frames') continue;
    const started = Number(job.analysisStartedAt || 0);
    if (started && now - started < REPLACE_STUCK_MS) continue;
    job.status = 'error';
    job.errorKind = 'analysis-timeout';
    job.error = 'Phân tích thay mẫu đã quá thời gian chờ (' + Math.round(REPLACE_STUCK_MS / 1000) +
      ' giây) hoặc bị gián đoạn khi app đóng/mở lại nên app tự dừng trạng thái “Đang phân tích”. ' +
      'Huy bấm “Phân tích lại” và chờ phân tích xong rồi mới duyệt tạo video. ' +
      'Chưa tạo video, chưa trừ số dư.';
    job.analysisFinishedAt = now;
    job.analysisRunId = Number(job.analysisRunId || 0) + 1;
    changed = true;
  }
  if (changed) writeReplace(data);
  return data;
}
function updateReplaceJob(jobId, mutator) {
  const data = readReplace();
  const job = data.jobs.find((j) => j.id === jobId);
  if (!job) return null;
  const out = mutator(job, data);
  if (out === false) return job;
  writeReplace(data);
  return job;
}

function cleanScenePoints(input, max) {
  const out = [];
  for (const x of (Array.isArray(input) ? input : []).slice(0, max || 240)) {
    const at = Number(x && (x.at !== undefined ? x.at : x.time));
    if (!isFinite(at) || at < 0) continue;
    out.push({ at: Math.round(at * 100) / 100,
      score: Math.max(0, Math.min(1, Number(x.score) || 0)),
      source: String(x.source || '').slice(0, 40) });
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}
function parseAnalysisSceneCuts(analysis, duration) {
  const text = String(analysis || '');
  // v1.7.21 ca thật 16s: phân tích ghi 1 cảnh long take, chia tạo 0-8/8-16.
  // Mốc chia đoạn vì giới hạn API không phải chuyển cảnh; giữ 1 cảnh để nối mượt.
  if (/(^|\D)1\s*cảnh|một\s+cảnh|long\s*take|không\s+(có\s+)?chuyển\s+cảnh|cảnh\s+liền\s+mạch/i.test(text)) return [];
  const cuts = [];
  const re = /(\d+(?:[.,]\d+)?)\s*(?:s|giây)?\s*[-–—]\s*(\d+(?:[.,]\d+)?)\s*(?:s|giây)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = Number(m[1].replace(',', '.'));
    const end = Number(m[2].replace(',', '.'));
    if (start > 0.4 && end > start && (!duration || start < duration - 0.4)) {
      cuts.push({ at: Math.round(start * 100) / 100, score: 0.9, source: 'analysis' });
    }
  }
  return cleanScenePoints(cuts, 80);
}
function replaceKnownDuration(job) {
  return Number(job.videoDuration) ||
    ((job.frames || []).length ? Number(job.frames[job.frames.length - 1].at) + 0.5 : 0);
}
function replaceSegmentPlan(job) {
  const duration = replaceKnownDuration(job);
  if (!duration || duration <= 0) {
    return { duration: null, sceneCuts: [], scenes: [], segments: [{
      index: 0, sceneIndex: 0, sceneStart: 0, sceneEnd: null, start: 0, end: null,
      targetDuration: 10, requestDuration: 10, boundary: 'unknown-duration',
      note: 'Chưa biết thời lượng/mốc chuyển cảnh video gốc — tạo 1 đoạn 10s, Huy kiểm tra lại trước khi xác nhận chi phí.' }],
      warning: 'Chưa có mốc chuyển cảnh/thời lượng video gốc.' };
  }
  let cuts = cleanScenePoints(job.sceneCuts, 120)
    .filter((c) => c.at > 0.4 && c.at < duration - 0.4);
  if (!cuts.length) cuts = parseAnalysisSceneCuts(job.analysis, duration);
  // Gộp điểm cắt quá gần nhau (<0,8s): giữ điểm có score cao hơn.
  const mergedCuts = [];
  for (const c of cuts) {
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && c.at - prev.at < 0.8) {
      if (c.score > prev.score) mergedCuts[mergedCuts.length - 1] = c;
    } else mergedCuts.push(c);
  }
  let boundaries = [0, ...mergedCuts.map((c) => c.at), Math.round(duration * 100) / 100];
  let scenes = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    scenes.push({ index: i, start: boundaries[i], end: boundaries[i + 1],
      duration: Math.round((boundaries[i + 1] - boundaries[i]) * 100) / 100 });
  }
  // Quá nhiều cảnh ngắn: gộp cảnh kề ngắn nhất cho tới tối đa 12 đoạn API.
  let mergedShortScenes = 0;
  while (scenes.length > 12) {
    let best = 0, bestLen = Infinity;
    for (let i = 0; i < scenes.length - 1; i++) {
      const len = scenes[i].duration + scenes[i + 1].duration;
      if (len < bestLen) { bestLen = len; best = i; }
    }
    scenes.splice(best, 2, { index: best, start: scenes[best].start, end: scenes[best + 1].end,
      duration: Math.round((scenes[best + 1].end - scenes[best].start) * 100) / 100, merged: true });
    scenes.forEach((sc, i) => { sc.index = i; });
    mergedShortScenes++;
  }
  const motion = cleanScenePoints(job.motionSamples, 240)
    .filter((x) => x.at > 0.4 && x.at < duration - 0.4);
  const segments = [];
  for (const scene of scenes) {
    if (scene.duration <= 10) {
      segments.push({ sceneIndex: scene.index, sceneStart: scene.start, sceneEnd: scene.end,
        start: scene.start, end: scene.end, targetDuration: scene.duration,
        requestDuration: scene.duration <= 5 ? 5 : scene.duration <= 8 ? 8 : 10,
        boundary: scene.index === 0 ? 'start' : 'scene-cut',
        note: scene.merged ? 'Cảnh ngắn kề nhau đã gộp để không vượt 12 đoạn API.' : '' });
      continue;
    }
    const parts = Math.ceil(scene.duration / 10);
    let prev = scene.start;
    for (let k = 1; k <= parts; k++) {
      let end;
      let boundary = 'low-motion-split';
      let note = '';
      if (k === parts) {
        end = scene.end;
      } else {
        const ideal = scene.start + scene.duration * k / parts;
        const remaining = scene.end - ideal;
        const candidates = motion.filter((x) =>
          Math.abs(x.at - ideal) <= 2 && x.at - prev >= 4 && scene.end - x.at >= 4 &&
          scene.end - x.at <= 10 * (parts - k));
        if (candidates.length) {
          candidates.sort((a, b) =>
            (a.score + Math.abs(a.at - ideal) * 0.03) - (b.score + Math.abs(b.at - ideal) * 0.03));
          end = candidates[0].at;
          note = 'Cảnh dài hơn giới hạn API nên chia nhỏ tại điểm ít chuyển động nhất gần mốc ' +
            ideal.toFixed(1) + 's (điểm ' + end.toFixed(1) + 's, mức chuyển động ' +
            candidates[0].score.toFixed(2) + '), không cắt tại chuyển cảnh.';
        } else {
          end = Math.round(ideal * 100) / 100;
          boundary = 'long-scene-split';
          note = 'Cảnh dài hơn giới hạn API và chưa có dữ liệu chuyển động, chia tại mốc cân bằng ' +
            end.toFixed(1) + 's trong cùng một cảnh.';
        }
      }
      const target = Math.round((end - prev) * 100) / 100;
      segments.push({ sceneIndex: scene.index, sceneStart: scene.start, sceneEnd: scene.end,
        start: prev, end, targetDuration: target,
        requestDuration: target <= 5 ? 5 : target <= 8 ? 8 : 10,
        boundary: k === 1 && scene.index > 0 ? 'scene-cut' : boundary, note });
      prev = end;
    }
  }
  segments.forEach((seg, i) => { seg.index = i; });
  return { duration: Math.round(duration * 100) / 100, sceneCuts: mergedCuts, scenes, segments,
    mergedShortScenes,
    warning: mergedCuts.length ? '' :
      'Chưa phát hiện điểm chuyển cảnh từ khung hình/phân tích — app coi toàn bộ video là một cảnh liền mạch' +
      (duration > 10 ? ' và chỉ chia nhỏ vì vượt giới hạn API.' : '.') };
}
function replaceSegmentPlanText(plan) {
  return (plan.segments || []).map((seg, i) =>
    'Đoạn ' + (i + 1) + ': ' + Number(seg.start).toFixed(1) + '–' +
    (seg.end === null ? '?' : Number(seg.end).toFixed(1)) + 's · Cảnh ' + (seg.sceneIndex + 1) +
    ' (' + Number(seg.sceneStart).toFixed(1) + '–' +
    (seg.sceneEnd === null ? '?' : Number(seg.sceneEnd).toFixed(1)) + 's)' +
    (seg.note ? ' · ' + seg.note : '')).join('\n');
}
function runFile(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs || 30000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) { err.stdout = stdout; err.stderr = stderr; reject(err); }
        else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
  });
}
async function detectReplaceSceneCutsFfmpeg(job) {
  if (!job.videoUploadId) return null;
  const file = path.join(UPLOADS_DIR, path.basename(String(job.videoUploadId)));
  if (!fs.existsSync(file)) return null;
  const ffmpeg = ffmpegPathSync();
  const out = await runFile(ffmpeg, ['-hide_banner', '-i', file,
    '-vf', "select='gt(scene,0.22)',showinfo", '-an', '-f', 'null', '-'], 45000);
  const cuts = [];
  const re = /pts_time:([0-9.]+)/g;
  let m;
  while ((m = re.exec(out.stderr)) !== null) {
    cuts.push({ at: Number(m[1]), score: 0.85, source: 'ffmpeg-scene' });
  }
  return cleanScenePoints(cuts, 120);
}
async function probeOriginalVideoMeta(job) {
  if (!job || !job.videoUploadId) return null;
  if (job.originalVideoMeta && job.originalVideoMeta.width) return job.originalVideoMeta;
  const file = path.join(UPLOADS_DIR, path.basename(String(job.videoUploadId)));
  if (!fs.existsSync(file)) return null;
  try {
    const out = await runFile(process.env.FFPROBE_PATH || 'ffprobe',
      ['-v','error','-select_streams','v:0','-show_entries',
       'stream=width,height,avg_frame_rate,r_frame_rate,bit_rate','-of','json',file],20000);
    const st=(JSON.parse(out.stdout).streams||[])[0]||{};
    const rate=String(st.avg_frame_rate||st.r_frame_rate||'30/1').split('/');
    const fps=Math.max(1,Math.min(60,Math.round((Number(rate[0])||30)/(Number(rate[1])||1))||30));
    const meta={width:Math.max(2,Math.round(Number(st.width)/2)*2)||1080,
      height:Math.max(2,Math.round(Number(st.height)/2)*2)||1920,fps,
      bitRate:Number(st.bit_rate)||null};
    updateReplaceJob(job.id,(fresh)=>{fresh.originalVideoMeta=meta;});
    return meta;
  } catch(_){ return null; }
}
function replaceQualityTarget(mode,meta){
  const m=meta&&meta.width?meta:{width:1080,height:1920,fps:30};
  if(mode==='720p') return {mode:'720p',width:720,height:1280,fps:30,resolution:'720p',label:'720p · 720x1280/30fps'};
  if(mode==='1080p') return {mode:'1080p',width:1080,height:1920,fps:30,resolution:'1080p',label:'1080p · 1080x1920/30fps'};
  return {mode:'original',width:m.width,height:m.height,fps:m.fps||30,
    resolution:(m.height>=1080||m.width>=1080)?'1080p':'720p',
    label:'Theo video gốc · '+m.width+'x'+m.height+'/'+(m.fps||30)+'fps'};
}
async function ensureReplaceSceneData(job) {
  let cur = recoverStuckReplaceJobs().jobs.find((j) => j.id === job.id) || job;
  if (!cur.videoUploadId && cur.tiktokUrl) {
    try {
      const dl = await downloadTikTokNoLogo(cur.tiktokUrl);
      const uploadId = saveUploadBuffer(dl.buf, 'replace-video', '.mp4');
      cur = updateReplaceJob(cur.id, (fresh) => {
        fresh.videoUploadId = uploadId;
        fresh.videoTitle = dl.title || fresh.videoTitle || '';
        fresh.videoDuration = dl.duration || fresh.videoDuration || null;
      }) || cur;
    } catch (_) { /* giữ link gốc trong brief, plan sẽ cảnh báo chưa có mốc cảnh */ }
  }
  if (cur.videoUploadId && !(cur.originalVideoMeta && cur.originalVideoMeta.width)) {
    const meta=await probeOriginalVideoMeta(cur).catch(()=>null);
    if(meta) cur={...cur,originalVideoMeta:meta};
  }
  if (!(cur.sceneCuts || []).length && !parseAnalysisSceneCuts(cur.analysis, replaceKnownDuration(cur)).length &&
      cur.videoUploadId) {
    try {
      const cuts = await detectReplaceSceneCutsFfmpeg(cur);
      if (cuts) {
        cur = updateReplaceJob(cur.id, (fresh) => {
          fresh.sceneCuts = cuts; fresh.sceneCutSource = 'ffmpeg-scene';
        }) || cur;
      }
    } catch (_) { /* máy không có ffmpeg: dùng mốc cảnh từ client/phân tích nếu có */ }
  }
  return cur;
}
function replaceProgressForJob(job, tasks) {
  const now = Date.now();
  const mine = (job.taskIds || []).map((id) => tasks.find((t) => t.id === id)).filter(Boolean)
    .sort((a, b) => (a.segmentIndex || 0) - (b.segmentIndex || 0));
  const total = mine.length; // chưa duyệt chưa có task: hiện chờ duyệt 0%, không giả tiến độ đoạn
  const doneTasks = mine.filter((t) => t.status === 'review' || t.status === 'done');
  const running = mine.filter((t) => t.runState === 'running');
  let currentFrac = 0;
  for (const t of running) {
    const pp = Number(t.providerProgress);
    if (Number.isFinite(pp)) currentFrac += Math.max(0, Math.min(1, pp > 1 ? pp / 100 : pp));
  }
  const stitchEta = () => {
    const dur = Number(job.videoDuration) || total * 8 || 16;
    const base = Math.max(12, Math.min(150, dur * 0.6));
    const elapsed = job.stitchStartedAt ? (now - job.stitchStartedAt) / 1000 : 0;
    return Math.max(5, Math.round(base - elapsed));
  };
  if (job.mergedMediaId) return { percent: 100, phase: 'done',
    label: '✅ Đã xong — một MP4 hoàn chỉnh đã vào kho Bảo Trâm/Tiếp nhận',
    done: total, total, unit: 'đoạn', etaSeconds: 0, etaText: 'đã xong',
    inWarehouse: true, updatedAt: job.updatedAt || now };
  if (!total) return { percent: null, // v2.0.26: chưa tạo đoạn thì không bịa % provider
    phase: job.status || 'waiting',
    label: job.status === 'awaiting-approval' ? 'Chờ Huy duyệt tạo API'
      : (job.analysisProgress && job.analysisProgress.providers &&
         job.analysisProgress.providers[0] && job.analysisProgress.providers[0].stage)
        || (job.status === 'error' ? 'Phân tích lỗi — bấm Phân tích lại'
          : 'Đang phân tích/chờ duyệt'),
    done: 0, total: 0, unit: 'đoạn', etaSeconds: null, etaText: '',
    inWarehouse: false, updatedAt: job.updatedAt || now };
  if (doneTasks.length === total) {
    const eta = job.stitchStatus === 'error' ? null : stitchEta();
    return { percent: 90, phase: job.stitchStatus === 'error' ? 'stitch-error' : 'stitching',
      label: 'Đã đủ ' + total + '/' + total + ' đoạn · ' +
        (job.stitchStatus === 'error' ? 'lỗi ghép, bấm Ghép lại' : 'đang nối mượt/ghép MP4, nhạc liền tù'),
      done: total, total, unit: 'đoạn', etaSeconds: eta, etaText: etaTextFor(eta),
      inWarehouse: false, updatedAt: job.updatedAt || now };
  }
  const percent = Math.round(((doneTasks.length + currentFrac) / total) * 90);
  let eta = null;
  if (job.status === 'creating') {
    const durations = doneTasks.map((t) =>
      t.runStartedAt && t.runFinishedAt ? (t.runFinishedAt - t.runStartedAt) / 1000 : null)
      .filter((x) => x && x > 0);
    const avg = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : 90;
    const runningElapsed = running.length && running[0].runStartedAt
      ? Math.max(0, (now - running[0].runStartedAt) / 1000) : 0;
    eta = Math.max(5, Math.round(
      Math.max(0, avg - runningElapsed) / Math.max(1, running.length || 1) +
      Math.max(0, total - doneTasks.length - running.length) * avg / 2 +
      Math.max(12, Math.min(150, (Number(job.videoDuration) || total * 8) * 0.6))));
  }
  return { percent, phase: job.status === 'create-error' ? 'error' : 'api-segments',
    label: 'Đoạn ' + doneTasks.length + '/' + total + ' xong' +
      (running.length ? ' · đang tạo ' + running.length + ' đoạn' : ''),
    done: doneTasks.length, total, unit: 'đoạn',
    etaSeconds: eta, etaText: etaTextFor(eta),
    inWarehouse: false, updatedAt: job.updatedAt || now };
}
function publicReplace() {
  const data = recoverStuckReplaceJobs();
  const media = readMedia(); const tasks = readTasks();
  return {
    jobs: data.jobs.map((job) => ({
      ...job,
      imageUrl: job.imageUploadId ? '/api/uploads/' + encodeURIComponent(job.imageUploadId) : '',
      faceUrl: job.faceUploadId ? '/api/uploads/' + encodeURIComponent(job.faceUploadId) : '',
      videoUrl: job.videoUploadId ? '/api/uploads/' + encodeURIComponent(job.videoUploadId) : '',
      ownerName: 'Muse của huy 1', ownerRole: 'Trợ lý chính của Giám đốc · phụ trách Thay mẫu video',
      frames: (job.frames || []).map((f) => ({
        at: f.at, url: f.uploadId ? '/api/uploads/' + encodeURIComponent(f.uploadId) : '',
      })),
      results: (job.taskIds || []).map((tid) => {
        const t = tasks.find((x) => x.id === tid);
        const m = t && t.mediaId ? media.find((x) => x.id === t.mediaId) : null;
        return t ? { taskId: tid, status: t.status, runState: t.runState, error: t.error || '',
          segmentIndex: t.segmentIndex, segmentCount: t.segmentCount,
          providerStatus: t.providerStatus || null, providerJobId: t.providerJobId || null,
          mediaStatus: t.mediaStatus || '', media: m ? publicMedia(m) : null } : null;
      }).filter(Boolean),
      segmentProgress: replaceSegmentProgress(job, tasks),
      progress: replaceProgressForJob(job, tasks),
      progressPercent: replaceProgressForJob(job, tasks).percent,
      etaText: replaceProgressForJob(job, tasks).etaText,
      inWarehouse: !!job.mergedMediaId,
      creationLocked: replaceCreationLocked(job),
      analysisComplete: replaceAnalysisComplete(job),
      analysisState: replaceAnalysisState(job),
      approveUnlocked: replaceAnalysisComplete(job),
      analysisProviderMode: 'muse-only', museCuaHuy1Provider: 'muse',
      segmentPlan: replaceSegmentPlan(job),
      mergedMedia: job.mergedMediaId
        ? publicMedia(media.find((m) => m.id === job.mergedMediaId) || {}) : null,
    })),
    chats: data.chats,
    note: 'Muse của huy 1 (Trợ lý chính của Giám đốc) phụ trách thay mẫu. Quy tắc cứng của Huy: Muse của huy 1 luôn dùng Muse (AccGiaRe) viết kịch bản + tạo video + phân tích, không dùng Gemini; lỗi chỉ thử lại Muse. Việc thay mẫu BẮT BUỘC phân tích khung hình xong trước: chưa phân tích/đang phân tích/phân tích lỗi thì nút “Duyệt tạo video bằng API” bị khóa, chỉ bấm được Phân tích/Phân tích lại; phân tích xong mới duyệt và xác nhận chi phí để tạo. Phân tích có giới hạn thời gian, lỗi/kẹt sẽ báo rõ để phân tích lại, không kẹt vô hạn. ' +
      'Khi tạo, app khóa brief giữ nguyên ánh sáng/hiệu ứng/background/chuyển cảnh/góc máy/nhạc của video gốc, ' +
      'chỉ thay người mẫu + trang phục theo ảnh Huy gửi. Khóa mặt: ảnh mặt cận (Huy up riêng hoặc app tự cắt từ ảnh mẫu) được gửi ĐẦU TIÊN làm danh tính khuôn mặt, ' +
      'brief khóa cứng mặt/tóc/tông da/đặc điểm nhận diện, không biến đổi mặt/làm đẹp đổi danh tính; trang phục khóa đúng nguyên bộ ảnh mẫu toàn thân (màu/kiểu/chất liệu/phụ kiện), không đổi theo video gốc — khóa mặt + trang phục tối đa theo model, không cam kết giống 100% từng khung hình. ' +
      'Đoạn tạo API cắt theo đúng ranh giới chuyển cảnh phát hiện từ khung hình/mốc cảnh phân tích; cảnh dài hơn giới hạn API mới chia nhỏ tại điểm ít chuyển động nhất. Nối đoạn: cắt cứng tại chuyển cảnh, hòa khung ngắn 0,2s tại đoạn liền cảnh, nhạc gốc một track liên tục. Giới hạn: hòa khung chỉ mượt điểm nối, không sửa được mặt/tư thế AI tạo lệch giữa đoạn. ' +
      'Giới hạn thật: video AI không đảm bảo khớp từng khung hình ' +
      'background/chuyển cảnh 100% như video gốc; app báo kích thước/thời lượng thật của file trả về.',
  };
}
function replaceChat(data, role, text) {
  data.chats.push({ id: uid('chat'), role, text: String(text).slice(0, 8000), at: Date.now() });
}
function saveReplaceFrames(job, framesInput) {
  const frames = [];
  for (const f of (Array.isArray(framesInput) ? framesInput : []).slice(0, 16)) {
    const dataUrl = String((f && f.dataUrl) || '');
    const m = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) continue;
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 900 * 1024) continue;
    const uploadId = saveUploadBuffer(buf, 'replace-frame', m[1] === 'png' ? '.png' : '.jpg');
    frames.push({ at: Math.max(0, Number(f.at) || 0), uploadId });
  }
  frames.sort((a, b) => a.at - b.at);
  if (frames.length) job.frames = frames;
  return frames;
}
async function analyzeReplaceJobCore(job, feedback, runId) {
  const data = readReplace();
  const cur = data.jobs.find((j) => j.id === job.id) || job;
  const stillCurrent = () => {
    const fresh = readReplace().jobs.find((j) => j.id === cur.id);
    return fresh && Number(fresh.analysisRunId || 0) === runId &&
      (fresh.status === 'analyzing' || fresh.status === 'need-frames');
  };
  try {
    if (!cur.videoUploadId && cur.tiktokUrl) {
      const dl = await downloadTikTokNoLogo(cur.tiktokUrl);
      cur.videoUploadId = saveUploadBuffer(dl.buf, 'replace-video', '.mp4');
      cur.videoTitle = dl.title || '';
      cur.videoDuration = dl.duration || cur.videoDuration || null;
      if (!stillCurrent()) return cur;
      updateReplaceJob(cur.id, (fresh) => {
        if (Number(fresh.analysisRunId || 0) !== runId) return false;
        fresh.videoUploadId = cur.videoUploadId; fresh.videoTitle = cur.videoTitle;
        fresh.videoDuration = cur.videoDuration;
      });
    }
    if (!cur.frames || !cur.frames.length) {
      cur.status = 'need-frames';
      cur.error = '';
      cur.analysisStartedAt = Date.now();
      if (stillCurrent()) updateReplaceJob(cur.id, (fresh) => {
        if (Number(fresh.analysisRunId || 0) !== runId) return false;
        fresh.status = 'need-frames'; fresh.error = ''; fresh.analysisStartedAt = cur.analysisStartedAt;
        fresh.videoUploadId = cur.videoUploadId; fresh.videoTitle = cur.videoTitle;
        fresh.videoDuration = cur.videoDuration;
      });
      return cur;
    }
    const duration = cur.videoDuration || (cur.frames.length ? cur.frames[cur.frames.length - 1].at + 0.5 : null);
    const segments = replaceSegmentPlan({ ...cur, videoDuration: duration }).segments.length;
    const images = [];
    const faceRef = cur.faceUploadId ? readUploadAny(cur.faceUploadId) : null;
    const ref = readUploadAny(cur.imageUploadId);
    const sampledFrames = cur.frames.length <= 8 ? cur.frames :
      Array.from({ length: 8 }, (_, i) => cur.frames[Math.round(i * (cur.frames.length - 1) / 7)]);
    const frameUps = [];
    // Khung VIDEO GỐC trước: background/góc máy/chuyển động chỉ từ đây.
    for (const f of sampledFrames) {
      const up = readUploadAny(f.uploadId);
      if (up) { frameUps.push({ at: f.at, up }); images.push({ mime: up.mime, base64: up.buf.toString('base64') }); }
    }
    const sceneImageCount = images.length;
    // v2.0.26: chỉ nén BẢN SAO ảnh mặt/mẫu cho phân tích (768px), ảnh gốc
    // trong uploads giữ nguyên tuyệt đối cho bước tạo video.
    const identityInfo = [];
    for (const up of [faceRef, ref]) {
      if (!up) continue;
      const copy = await analysisImageCopy(up);
      images.push({ mime: copy.mime, base64: copy.base64 });
      identityInfo.push({ resized: !!copy.resized, width: copy.width || null,
        height: copy.height || null, bytes: copy.bytes,
        originalBytes: copy.originalBytes || up.buf.length });
    }
    if (images.length < 2) {
      throw new Error('Chưa trích được khung hình từ video để phân tích thật. Gửi lại file video/link TikTok, app sẽ trích khung hình ngay trong trình duyệt rồi phân tích.');
    }
    const stamps = cur.frames.map((f) => f.at.toFixed(1) + 's').join(', ');
    const analysisModel = (readSettings().muse && readSettings().muse.model) || DEFAULT_MUSE_MODEL;
    const bufHash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
    const cacheKey = analysisCacheKey({
      promptVersion: ANALYSIS_PROMPT_VERSION, model: analysisModel,
      duration: duration ? Math.round(duration * 10) / 10 : null,
      title: cur.videoTitle || '', note: cur.note || '', feedback: feedback || '',
      frames: frameUps.map((x) => ({ at: Math.round(x.at * 10) / 10, hash: bufHash(x.up.buf) })),
      face: faceRef ? bufHash(faceRef.buf) : null,
      ref: ref ? bufHash(ref.buf) : null,
    });
    const cached = analysisCacheGet(cacheKey);
    let out;
    if (cached) {
      // Cùng đầu vào: lấy kết quả ngay, không gọi API, không trừ số dư.
      out = { text: cached.analysis, provider: cached.provider || 'muse',
        model: cached.model || analysisModel, fromCache: true,
        analysisAttempts: { analysisProvider: 'muse', geminiFallback: false,
          analysisMode: 'muse-only', phase: 'cache-hit', maxRounds: 2,
          promptVersion: ANALYSIS_PROMPT_VERSION, updatedAt: Date.now(),
          providers: [{ id: 'muse', label: 'Muse (AccGiaRe)', state: 'done',
            attempts: 0, startedAt: null, finishedAt: Date.now(), elapsedMs: 0,
            error: '', lastError: '', base: '', basePhase: 'cache-hit',
            stage: '⚡ Lấy từ cache phân tích (cùng video/ảnh/góp ý) — không gọi API, không trừ số dư',
            transient: false, retryable: false }] } };
    } else {
      out = await callVision({
      onProgress: (progress) => {
        cur.analysisProviders = progress.providers;
        cur.analysisProgress = progress;
        updateReplaceJob(cur.id, (fresh) => {
          if (Number(fresh.analysisRunId || 0) !== runId || fresh.status !== 'analyzing') return false;
          fresh.analysisProviders = progress.providers;
          fresh.analysisProgress = progress;
        });
      },
      images,
      system: 'Bạn là Muse của huy 1, phụ trách Phân tích & Thay mẫu trong Văn Phòng AI. ' +
        ('Ảnh 1–' + sceneImageCount + ' là KHUNG HÌNH VIDEO GỐC — nguồn duy nhất cho background/góc máy/ánh sáng/chuyển động. ' +
          'Các ảnh CUỐI là ảnh danh tính mặt/toàn thân — CHỈ lấy mặt/người/trang phục, BỎ QUA HOÀN TOÀN background của ảnh danh tính. ') +
        'Phân tích CỤ THỂ từ những gì NHÌN THẤY, không viết "chưa xác định" khi khung hình cho thấy rõ. ' +
        'Viết tiếng Việt NGẮN GỌN: mỗi mục tối đa 4 dòng, toàn bài tối đa khoảng 4500 ký tự. ' +
        'Không chèn token/markup hệ thống nào vào bài.',
      user: 'Khung hình video gốc theo mốc giây: ' + stamps + '. Thời lượng: ' +
        (duration ? duration.toFixed(1) + ' giây' : 'theo khung hình cuối') +
        '. Tiêu đề: ' + (cur.videoTitle || '(Huy tải file video lên)') +
        '. Ghi chú của Huy: ' + (cur.note || '(không có)') +
        (feedback ? '. Góp ý sửa phân tích của Huy: ' + feedback : '') +
        '\nViết đúng 7 mục sau, brief đặt ĐẦU bài để không mất khi bài bị cắt:\n' +
        '1) **Brief khóa cứng**: background/góc máy/ánh sáng/chuyển động/chuyển cảnh/nhạc CHỈ từ video gốc, CẤM background ảnh tham chiếu; chỉ thay người mẫu + trang phục theo ảnh mẫu; giữ đúng mặt/tóc/tông da/đặc điểm nhận diện, không biến đổi mặt; trang phục khóa đúng nguyên bộ ảnh mẫu; kết thúc nhìn thẳng camera nếu video gốc có khoảnh khắc đó.\n' +
        '2) **Từng cảnh theo mốc giây**: mỗi cảnh một dòng "0.0-4.5s: ..." gồm nội dung + điểm chuyển cảnh; ranh giới đoạn tạo trùng đúng điểm chuyển cảnh, cảnh dài hơn 10 giây mới chia tại điểm ít chuyển động nhất và ghi rõ mốc.\n' +
        '3) **Góc máy, ánh sáng, background, hiệu ứng**: cỡ cảnh/hướng máy/zoom-pan-tracking, hướng sáng/độ ấm/tương phản, không gian/đồ vật phía sau từng cảnh, filter/tông màu.\n' +
        '4) **Chuyển động & biểu cảm**: tư thế/cử chỉ/hướng nhìn người mẫu gốc theo mốc giây; nhạc không nghe được từ khung hình — ghi giữ nguyên nhạc gốc khi tạo.\n' +
        '5) **Khóa mặt + tóc**: hình dáng mặt, mắt/mũi/miệng/chân mày, tông da, kiểu/màu tóc, đặc điểm nhận diện từ ảnh mặt cận/ảnh mẫu.\n' +
        '6) **Trang phục**: nguyên bộ trong ảnh mẫu toàn thân — màu, kiểu dáng, chất liệu/vân vải, độ dài, phụ kiện/giày/túi nếu có.\n' +
        '7) **Tổng quan**: số cảnh, chia đoạn tạo tối đa 10 giây/đoạn (dự kiến ' + segments + ' đoạn).',
      });
    }
    cur.analysis = ensureAnalysisBrief(cleanAiText(out.text), out.finishReason);
    cur.analysisFromCache = !!out.fromCache;
    cur.analysisImageInfo = identityInfo;
    if (!out.fromCache) {
      analysisCachePut(cacheKey, { analysis: cur.analysis,
        provider: out.provider, model: out.model });
    }
    if (!cur.analysis || cur.analysis.trim().length < 20) {
      throw Object.assign(new Error('API phân tích trả về nội dung trống/quá ngắn nên chưa có kết quả phân tích để duyệt. Huy bấm “Phân tích lại”. Chưa tạo video, chưa trừ số dư.'), { code: 'ANALYSIS_EMPTY' });
    }
    cur.analysisProvider = out.provider;
    cur.analysisModel = out.model;
    if (out.analysisAttempts) {
      cur.analysisProviders = out.analysisAttempts.providers;
      cur.analysisProgress = out.analysisAttempts;
    }
    cur.segments = segments;
    if (duration) cur.videoDuration = duration;
    cur.status = 'awaiting-approval';
    cur.error = ''; cur.errorKind = '';
    cur.analysisFinishedAt = Date.now();
    if (!stillCurrent()) return cur;
    updateReplaceJob(cur.id, (fresh, freshData) => {
      if (Number(fresh.analysisRunId || 0) !== runId) return false;
      fresh.analysis = cur.analysis; fresh.analysisProvider = cur.analysisProvider;
      if (!(fresh.sceneCuts || []).length) {
        const parsedCuts = parseAnalysisSceneCuts(cur.analysis, cur.videoDuration);
        if (parsedCuts.length) { fresh.sceneCuts = parsedCuts; fresh.sceneCutSource = 'analysis'; }
      }
      fresh.analysisModel = cur.analysisModel; fresh.segments = cur.segments;
      fresh.analysisFromCache = !!cur.analysisFromCache;
      fresh.analysisImageInfo = cur.analysisImageInfo || [];
      fresh.analysisProviders = cur.analysisProviders || fresh.analysisProviders || [];
      fresh.analysisProgress = cur.analysisProgress || fresh.analysisProgress || null;
      if (cur.videoDuration) fresh.videoDuration = cur.videoDuration;
      fresh.status = 'awaiting-approval'; fresh.error = ''; fresh.errorKind = '';
      fresh.analysisFinishedAt = cur.analysisFinishedAt;
      replaceChat(freshData, 'assistant',
        (cur.analysisFromCache
          ? '⚡ Em lấy lại phân tích từ cache (cùng video/ảnh/góp ý) — không gọi API, không trừ số dư. '
          : '📋 Em đã xem ' + cur.frames.length + ' khung hình thật trích từ video (' + stamps + ') và phân tích xong. ') +
        'Em DỪNG chờ sếp duyệt, chưa tạo video/chưa trừ số dư tạo video.\n\n' + cur.analysis +
        '\n\nSếp bấm “Duyệt tạo video bằng API” nếu ok, hoặc góp ý để em sửa phân tích/brief.');
    });
    return cur;
  } catch (e) {
    cur.status = 'error'; cur.error = e.message;
    if (stillCurrent()) updateReplaceJob(cur.id, (fresh, freshData) => {
      if (Number(fresh.analysisRunId || 0) !== runId) return false;
      fresh.status = 'error'; fresh.error = e.message; fresh.errorKind = e.code || 'analysis-error';
      if (e.analysisAttempts) {
        fresh.analysisProviders = e.analysisAttempts.providers;
        fresh.analysisProgress = e.analysisAttempts;
      } else if (cur.analysisProviders) {
        fresh.analysisProviders = cur.analysisProviders;
        fresh.analysisProgress = cur.analysisProgress || null;
      }
      if (!fresh.analysis && fresh.previousAnalysis) fresh.analysis = fresh.previousAnalysis;
      fresh.analysisFinishedAt = Date.now();
      replaceChat(freshData, 'assistant', '⚠️ ' + e.message +
        '\nHuy bấm “Phân tích lại” và chờ phân tích xong rồi mới duyệt tạo video.');
    });
    throw e;
  }
}
async function analyzeReplaceJob(job, feedback) {
  const jobId = typeof job === 'string' ? job : job.id;
  let runId = 0;
  const started = updateReplaceJob(jobId, (fresh) => {
    runId = Number(fresh.analysisRunId || 0) + 1;
    fresh.analysisRunId = runId;
    fresh.status = 'analyzing'; fresh.error = ''; fresh.errorKind = '';
    if (fresh.analysis && fresh.analysis.trim()) fresh.previousAnalysis = fresh.analysis;
    fresh.analysis = '';
    fresh.analysisProviders = []; fresh.analysisProgress = null;
    fresh.analysisStartedAt = Date.now(); fresh.analysisFinishedAt = null;
  });
  if (!started) throw Object.assign(new Error('Không tìm thấy việc thay mẫu này.'), { status: 404 });
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(
      'Phân tích thay mẫu quá thời gian chờ ' + Math.round(REPLACE_ANALYSIS_TIMEOUT_MS / 1000) +
      ' giây nên app tự dừng phân tích. Huy bấm “Phân tích lại” và chờ phân tích xong rồi mới duyệt tạo video. ' +
      'Chưa tạo video, chưa trừ số dư.'),
      { code: 'ANALYSIS_TIMEOUT', status: 504 })), REPLACE_ANALYSIS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([analyzeReplaceJobCore(started, feedback, runId), timeout]);
  } catch (e) {
    if (e && e.code === 'ANALYSIS_TIMEOUT') {
      updateReplaceJob(jobId, (fresh, freshData) => {
        if (Number(fresh.analysisRunId || 0) !== runId || fresh.status === 'creating' || fresh.status === 'review') return false;
        fresh.status = 'error'; fresh.error = e.message; fresh.errorKind = 'analysis-timeout';
        if (!fresh.analysis && fresh.previousAnalysis) fresh.analysis = fresh.previousAnalysis;
        fresh.analysisFinishedAt = Date.now();
        fresh.analysisRunId = runId + 1;
        replaceChat(freshData, 'assistant', '⚠️ ' + e.message);
      });
    }
    throw e;
  } finally { clearTimeout(timer); }
}
async function approveReplaceJob(job, { confirmCost, runMode, qualityMode }) {
  const segRunMode = runMode === 'sequential' ? 'sequential' : 'parallel';
  const qMode = ['original','1080p','720p'].includes(qualityMode) ? qualityMode : 'original';
  const current0 = recoverStuckReplaceJobs().jobs.find((j) => j.id === job.id) || job;
  if (replaceCreationLocked(current0)) {
    // Bấm duyệt lại/double-click/gửi lại request: trả đúng lượt đã tạo,
    // không tạo task/đoạn trùng, không trừ số dư lần nữa.
    return { duplicate: true, alreadyApproved: true, taskIds: current0.taskIds || [],
      status: current0.status, error: current0.error || '',
      segmentPlan: current0.segmentPlan || replaceSegmentPlan(current0),
      message: current0.status === 'create-error'
        ? 'Việc này đã duyệt tạo rồi và đang lỗi API: ' + (current0.error || '') + ' Bấm “Thử lại đoạn lỗi”, không duyệt tạo lại từ đầu.'
        : 'Việc này đã duyệt tạo rồi, app đang tạo đúng ' + ((current0.taskIds || []).length) + ' đoạn; không tạo trùng.' };
  }
  if (current0.status !== 'creating' && current0.status !== 'review' &&
      !replaceAnalysisComplete(current0)) {
    throw replaceAnalysisGateError(current0);
  }
  const fresh0 = await ensureReplaceSceneData(current0);
  if (fresh0.status !== 'creating' && fresh0.status !== 'review' &&
      !replaceAnalysisComplete(fresh0)) {
    throw replaceAnalysisGateError(fresh0);
  }
  if (replaceCreationLocked(fresh0)) {
    return { duplicate: true, alreadyApproved: true, taskIds: fresh0.taskIds || [],
      status: fresh0.status, error: fresh0.error || '',
      segmentPlan: fresh0.segmentPlan || replaceSegmentPlan(fresh0),
      message: 'Việc này đã duyệt tạo rồi; không tạo trùng.' };
  }
  if (!fresh0.imageUploadId) {
    throw Object.assign(new Error('Bổ sung ảnh mẫu toàn thân trước nhé, rồi bấm “Duyệt tạo video bằng API”. Chưa tạo video, chưa trừ số dư.'), { status: 400 });
  }
  const settings = readSettings();
  if (!settings.muse || !settings.muse.apiKey) {
    throw Object.assign(new Error('Chưa có key Muse (AccGiaRe) để tạo video bằng API. Mở ⚙️ Cài đặt AI, chọn “Muse (AccGiaRe)”, dán key sk-muse- rồi bấm Duyệt tạo video bằng API lại. Chưa trừ số dư.'), { status: 400, code: 'NO_KEY' });
  }
  const origMeta = await probeOriginalVideoMeta(fresh0).catch(()=>null) || fresh0.originalVideoMeta || null;
  const qTarget = replaceQualityTarget(qMode, origMeta);
  const plan = replaceSegmentPlan(fresh0);
  const segments = plan.segments.length;
  const totalB = Math.round(plan.segments.reduce((sum, seg) =>
    sum + mediaCostEstimate('video', seg.requestDuration, 'muse').costB, 0) * 10000) / 10000;
  if (!confirmCost) {
    throw Object.assign(new Error('Cần Huy xác nhận chi phí trước khi tạo video thay mẫu bằng API. Ước tính khoảng ' + totalB +
      'B số dư AccGiaRe cho ' + segments + ' đoạn theo cảnh gốc (đối soát theo thực tế).\n' +
      replaceSegmentPlanText(plan) +
      (plan.warning ? '\n⚠️ ' + plan.warning : '') +
      '\nCách chạy từng cảnh: ' + (segRunMode === 'sequential'
        ? 'THEO THỨ TỰ (xong cảnh trước mới tạo cảnh sau)' : 'ĐA LUỒNG (các cảnh tạo song song)') +
      '. Chất lượng video: ' + qTarget.label + ' nét mượt' +
      (qMode==='original' && !origMeta ? ' (chưa đọc được thông số gốc, tạm 1080x1920/30fps)' : '') + '.' +
      '\nChưa xác nhận thì chưa trừ số dư.'),
      { status: 409, needConfirmCost: true, estimate: { costB: totalB }, segmentPlan: plan });
  }
  // Kiểm tra key/số dư thật trước khi tạo task: key sai/hết số dư thì báo lỗi
  // ngay, chưa tạo đoạn nào, chưa quay về trạng thái duyệt lặng lẽ.
  try {
    const balance = parseAccGiaReMe(await museFetch('/me'));
    const avail = balance ? (balance.keyRemainingB !== null ? balance.keyRemainingB : balance.balanceB) : null;
    if (avail !== null && avail < totalB) {
      throw Object.assign(new Error('Số dư AccGiaRe không đủ: còn khoảng ' + formatB(avail) +
        ', cần ước tính ' + totalB + 'B cho ' + segments + ' đoạn. Nạp thêm rồi bấm Duyệt tạo video bằng API. Chưa tạo đoạn nào.'),
        { status: 402, code: 'INSUFFICIENT_BALANCE' });
    }
  } catch (e) {
    if (e.code === 'INSUFFICIENT_BALANCE' || [401, 402, 403].includes(e.httpStatus)) {
      if (!e.status) e.status = e.httpStatus || 502;
      throw e;
    }
    // /me lỗi tạm thời/không đọc được số dư: không chặn oan, lỗi thật (nếu có)
    // sẽ hiện ở từng đoạn khi POST/poll.
  }
  const data = readReplace();
  const cur = data.jobs.find((j) => j.id === job.id) || job;
  if (replaceCreationLocked(cur)) {
    return { duplicate: true, alreadyApproved: true, taskIds: cur.taskIds || [],
      status: cur.status, error: cur.error || '', segmentPlan: cur.segmentPlan || plan,
      message: 'Việc này đã duyệt tạo rồi; không tạo trùng.' };
  }
  cur.analysisRunId = Number(cur.analysisRunId || 0) + 1;
  cur.segments = segments;
  cur.segmentPlan = plan;
  cur.runMode = segRunMode;
  cur.qualityMode = qMode; cur.qualityTarget = qTarget;
  if(origMeta) cur.originalVideoMeta = origMeta;
  const tasks = readTasks();
  const ids = [];
  for (let i = 0; i < segments; i++) {
    const seg = plan.segments[i];
    const task = {
      id: uid('viec'), title: '🎞 Thay mẫu video' + (segments > 1 ? ' đoạn ' + (i + 1) + '/' + segments : '') +
        (cur.videoTitle ? ': ' + cur.videoTitle.slice(0, 70) : ''),
      note: (cur.note ? 'Ghi chú của Huy: ' + cur.note + '\n' : '') +
        (cur.tiktokUrl ? 'Link TikTok gốc: ' + cur.tiktokUrl + '\n' : '') +
        'Phân tích đã được Huy duyệt:\n' + cur.analysis +
        '\nĐOẠN THEO CẢNH GỐC: đoạn ' + (i + 1) + '/' + segments + ', mốc ' +
        Number(seg.start).toFixed(1) + '–' + (seg.end === null ? '?' : Number(seg.end).toFixed(1)) +
        's của video gốc, thuộc Cảnh ' + (seg.sceneIndex + 1) + ' (' +
        Number(seg.sceneStart).toFixed(1) + '–' + (seg.sceneEnd === null ? '?' : Number(seg.sceneEnd).toFixed(1)) +
        's). Chỉ tạo đúng cảnh/mốc này, bắt đầu và kết thúc tại ranh giới chuyển cảnh, không lấy nội dung cảnh trước/sau, không cắt giữa cảnh liền mạch.' +
        (seg.note ? ' ' + seg.note : '') +
        ' Các đoạn sẽ nối đúng thứ tự/thời lượng cảnh gốc và giữ nhạc gốc.' +
        (seg.boundary === 'low-motion-split' || seg.boundary === 'long-scene-split'
          ? ' ĐOẠN LIỀN CẢNH (không phải chuyển cảnh): khung đầu tiên phải là tư thế/chuyển động tiếp nối đúng tại mốc ' + Number(seg.start).toFixed(1) + 's, cùng khung hình/góc máy/vị trí người/ánh sáng/background/hướng và tốc độ chuyển động với đoạn trước, không quay lại tư thế mở đầu, không fade, không giật; khung cuối giữ đúng tư thế tại mốc ' + (seg.end === null ? '?' : Number(seg.end).toFixed(1)) + 's để đoạn sau nối mượt.'
          : ' ĐOẠN THEO CHUYỂN CẢNH: cắt cứng đúng ranh giới cảnh gốc, không trộn khung cảnh trước/sau.'),
      assignee: 'muse-cua-huy-1', status: 'doing', createdAt: Date.now(),
      result: '', error: '', runState: null, attempts: [], feedback: '', parentId: null,
      kind: 'video', mediaSource: 'muse', aspect: '9:16', duration: seg.requestDuration,
      refUploadId: cur.faceUploadId || cur.imageUploadId,
      refUploadIds: [cur.faceUploadId, cur.imageUploadId].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i),
      faceLock: !!cur.faceUploadId, refVideoUploadId: cur.videoUploadId,
      sceneFrameUploadIds: replaceSceneFramesForTask({
        replaceJobId: cur.id, segmentStart: seg.start, segmentEnd: seg.end,
        targetDuration: seg.targetDuration, duration: seg.requestDuration,
      }).map((f) => f.uploadId),
      sceneFrameTimes: replaceSceneFramesForTask({
        replaceJobId: cur.id, segmentStart: seg.start, segmentEnd: seg.end,
        targetDuration: seg.targetDuration, duration: seg.requestDuration,
      }).map((f) => f.at),
      backgroundSource: 'original-video', identitySource: 'reference-image-face-outfit-only',
      tiktokUrl: cur.tiktokUrl || '', motionColumnId: null, replaceJobId: cur.id,
      segmentIndex: i, segmentCount: segments, sceneIndex: seg.sceneIndex,
      segmentStart: seg.start, segmentEnd: seg.end, targetDuration: seg.targetDuration,
      quality: qTarget.resolution, qualityMode: qMode,
      targetWidth: qTarget.width, targetHeight: qTarget.height, targetFps: qTarget.fps,
      segmentRunMode: segRunMode,
      mediaId: null, providerJobId: null, providerJobKind: null, providerAttempt: 0,
      providerIdempotencyKey: null, providerSubmitAttempts: 0,
      chargeState: 'not-submitted', chargeText: chargeTextFor('not-submitted', mediaCostEstimate('video', seg.requestDuration, 'muse').costB),
      estimatedCostB: mediaCostEstimate('video', seg.requestDuration, 'muse').costB,
      balanceBeforeB: null, balanceAfterB: null, uncertainCreate: false, safeNewAttempt: false,
      providerStatus: 'queued', providerProgress: null, runStartedAt: null,
      mediaStatus: '🎞 Đang chờ tạo video thay mẫu đoạn ' + (i + 1) + '/' + segments + '…', origin: 'replace',
      creatorName: 'Muse của huy 1 (Trợ lý chính · Thay mẫu)', costConfirmed: true,
    };
    tasks.unshift(task); ids.push(task.id);
  }
  writeTasks(tasks);
  cur.taskIds = ids;
  cur.status = 'creating'; cur.error = ''; cur.errorKind = '';
  cur.approvedAt = Date.now(); cur.createRunId = Number(cur.createRunId || 0) + 1;
  replaceChat(data, 'assistant', '🚀 Sếp đã duyệt phân tích và tạo bằng API. Em bắt đầu tạo ' + segments +
    ' đoạn video thay mẫu (' + (segRunMode === 'sequential' ? 'chạy THEO THỨ TỰ từng cảnh' : 'chạy ĐA LUỒNG song song') +
    ', chất lượng ' + qTarget.label + '), xong sẽ giao Tiếp nhận video và hiện ngay trong app này.');
  writeReplace(data);
  ids.forEach((id) => enqueueRun(id, {}));
  return { taskIds: ids, estimate: { costB: totalB }, segmentPlan: plan };
}


async function retryReplaceCreate(job, { confirmCost }) {
  const current = recoverStuckReplaceJobs().jobs.find((j) => j.id === job.id) || job;
  if (!replaceCreationLocked(current)) {
    throw Object.assign(new Error('Việc này chưa duyệt tạo nên chưa có đoạn lỗi để thử lại. Phân tích xong rồi bấm Duyệt tạo video bằng API.'), { status: 409 });
  }
  const tasks = readTasks();
  const mine = (current.taskIds || []).map((id) => tasks.find((t) => t.id === id)).filter(Boolean);
  const failed = mine.filter((t) => t.runState === 'error' ||
    (t.status !== 'review' && t.status !== 'done' && t.runState !== 'running' && t.runState !== 'queued'));
  if (!failed.length) {
    return { duplicate: true, taskIds: current.taskIds || [], status: current.status,
      message: current.status === 'review' ? 'Các đoạn đã xong rồi, không tạo lại.' : 'Các đoạn đang tạo, không tạo trùng.' };
  }
  const settings = readSettings();
  if (!settings.muse || !settings.muse.apiKey) {
    throw Object.assign(new Error('Chưa có key Muse (AccGiaRe). Mở ⚙️ Cài đặt AI dán key sk-muse- rồi bấm Thử lại đoạn lỗi. Chưa tạo lại đoạn nào.'), { status: 400, code: 'NO_KEY' });
  }
  // v1.7.25 thử lại an toàn:
  // - còn mã job: poll tiếp job cũ, không tốn thêm.
  // - timeout uncertainCreate: GIỮ nguyên providerAttempt/Idempotency-Key,
  //   tra lịch sử/số dư + khôi phục job cũ trước; không tính chi phí mới.
  // - job failed/502 đã hoàn hoặc lỗi chưa gửi: đổi attempt tạo lượt mới.
  const isRecovery = (t) => !!t.uncertainCreate && !t.providerJobId;
  const resumeOnly = failed.every((t) => (t.providerJobId && !t.uncertainCreate) || isRecovery(t));
  const newPosts = failed.filter((t) => !isRecovery(t) &&
    (!t.providerJobId || t.providerStatus === 'failed' || t.safeNewAttempt));
  const totalB = Math.round(newPosts.reduce((sum, t) =>
    sum + mediaCostEstimate('video', t.duration, 'muse').costB, 0) * 10000) / 10000;
  if (!resumeOnly && !confirmCost) {
    throw Object.assign(new Error('Thử lại ' + failed.length + ' đoạn lỗi (' +
      failed.map((t) => 'đoạn ' + ((t.segmentIndex || 0) + 1)).join(', ') +
      '), đoạn đã xong/đang chạy giữ nguyên không tạo trùng. Ước tính khoảng ' + totalB +
      'B số dư AccGiaRe cho phần tạo lại (đoạn còn mã job cũ chỉ poll tiếp, không tốn thêm).' +
      (failed.some((t) => t.uncertainCreate)
        ? '\n🔎 Đoạn timeout chưa có mã job: app giữ nguyên mã chống trùng cũ, tra lịch sử/số dư và khôi phục job cũ trước — không POST tạo trùng, không tính chi phí mới cho đoạn đó.' : '')),
      { status: 409, needConfirmCost: true, estimate: { costB: totalB } });
  }
  const all = readTasks();
  const retryIds = [];
  for (const f of failed) {
    const t = all.find((x) => x.id === f.id);
    if (!t) continue;
    const recovery = isRecovery(t);
    if (!recovery && (!t.providerJobId || t.providerStatus === 'failed' || t.safeNewAttempt)) {
      t.providerAttempt = Number(t.providerAttempt || 0) + 1;
      t.providerIdempotencyKey = 'vp3d-' + t.id + '-' + t.providerAttempt;
      t.providerJobId = null;
      t.balanceBeforeB = null; t.balanceAfterB = null;
      t.chargeState = 'not-submitted';
      t.chargeText = chargeTextFor('not-submitted', mediaCostEstimate('video', t.duration, 'muse').costB);
    }
    if (!t.providerIdempotencyKey) {
      t.providerIdempotencyKey = 'vp3d-' + t.id + '-' + Number(t.providerAttempt || 0);
    }
    t.status = 'doing'; t.runState = 'queued'; t.error = '';
    if (!recovery) t.uncertainCreate = false;
    t.safeNewAttempt = false;
    t.providerStatus = t.providerJobId ? 'resuming' : (recovery ? 'recovering-job' : 'queued');
    if (recovery) {
      t.chargeState = 'recovering';
      t.chargeText = chargeTextFor('recovering', mediaCostEstimate('video', t.duration, 'muse').costB);
    }
    t.mediaStatus = recovery
      ? '🔎 Đang tra lịch sử/số dư, khôi phục job cũ đoạn ' + ((t.segmentIndex || 0) + 1) + ' bằng mã chống trùng cũ…'
      : '🔁 Đang thử lại đoạn ' + ((t.segmentIndex || 0) + 1) + '/' + (t.segmentCount || mine.length) + '…';
    retryIds.push(t.id);
  }
  writeTasks(all);
  updateReplaceJob(current.id, (fresh, freshData) => {
    fresh.status = 'creating'; fresh.error = ''; fresh.errorKind = '';
    replaceChat(freshData, 'assistant', '🔁 Sếp bấm thử lại ' + retryIds.length +
      ' đoạn lỗi; đoạn đã xong giữ nguyên, không tạo trùng.');
  });
  retryIds.forEach((id) => enqueueRun(id, { resume: true }));
  return { taskIds: current.taskIds || [], retryTaskIds: retryIds, estimate: { costB: totalB },
    recoveryTaskIds: failed.filter(isRecovery).map((t) => t.id),
    message: 'Đang thử lại ' + retryIds.length + ' đoạn lỗi, đoạn đã xong giữ nguyên.' +
      (failed.some(isRecovery) ? ' Đoạn timeout được tra/khôi phục bằng mã chống trùng cũ trước, không tạo/trừ trùng.' : '') };
}

/* v1.7.19: nối đoạn Thay mẫu — cắt cứng tại chuyển cảnh, xfade ngắn
   0,2s tại đoạn liền cảnh (chia vì giới hạn API) để khớp khung/chuyển
   động/ánh sáng tối đa; nhạc gốc chạy liên tục một track, không nối nhạc
   từng đoạn nên không giật nhịp. Giới hạn: xfade chỉ làm mượt điểm nối,
   không sửa được tư thế/mặt AI tạo lệch giữa hai đoạn. */
function buildReplaceStitchFilters(segFiles, width, height, totalDuration, hasOriginalAudio, fps) {
  const FADE = 0.2;
  const targets = segFiles.map((x) => Math.max(0.2, Number(x.seg.targetDuration || x.task.duration || 10)));
  const continuous = segFiles.map((x, i) => i > 0 &&
    ['low-motion-split', 'long-scene-split'].includes(x.seg.boundary));
  const filters = segFiles.map((x, i) => {
    const extra = (continuous[i] ? FADE / 2 : 0) + (continuous[i + 1] ? FADE / 2 : 0);
    const dur = targets[i] + extra;
    return '[' + i + ':v]trim=duration=' + dur.toFixed(3) +
      ',setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=' + dur.toFixed(3) +
      ',trim=duration=' + dur.toFixed(3) + ',setpts=PTS-STARTPTS,fps=' + (fps||30) + ',settb=AVTB,' +
      'scale=' + width + ':' + height + ':force_original_aspect_ratio=increase:flags=lanczos,' +
      'crop=' + width + ':' + height + ',unsharp=5:5:0.45:5:5:0.0,setsar=1,format=yuv420p[v' + i + ']';
  });
  let cur = 'v0', elapsed = targets[0] + (continuous[1] ? FADE / 2 : 0);
  for (let i = 1; i < segFiles.length; i++) {
    const out = i === segFiles.length - 1 ? 'vout' : 'vx' + i;
    if (continuous[i]) {
      const offset = Math.max(0, elapsed - FADE);
      filters.push('[' + cur + '][v' + i + ']xfade=transition=fade:duration=' + FADE +
        ':offset=' + offset.toFixed(3) + '[' + out + ']');
      elapsed = offset + targets[i] + FADE / 2 + (continuous[i + 1] ? FADE / 2 : 0);
    } else {
      filters.push('[' + cur + '][v' + i + ']concat=n=2:v=1:a=0,settb=AVTB[' + out + ']');
      elapsed += targets[i] + (continuous[i + 1] ? FADE / 2 : 0);
    }
    cur = out;
  }
  if (segFiles.length === 1) filters.push('[v0]null[vout]');
  if (hasOriginalAudio) {
    filters.push('[' + segFiles.length + ':a]atrim=duration=' + Number(totalDuration).toFixed(3) +
      ',asetpts=PTS-STARTPTS,apad,atrim=duration=' + Number(totalDuration).toFixed(3) +
      ',loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.05,afade=t=out:st=' +
      Math.max(0, Number(totalDuration) - 0.08).toFixed(3) + ':d=0.08[aout]');
  }
  return filters;
}

async function stitchReplaceJob(jobId) {
  const data0 = readReplace();
  const job0 = data0.jobs.find((j) => j.id === jobId);
  if (!job0 || job0.mergedMediaId) return;
  if (job0.stitchStatus === 'stitching' &&
      Date.now() - Number(job0.stitchStartedAt || 0) < 10 * 60 * 1000) return;
  const tasks0 = readTasks();
  const mine0 = (job0.taskIds || []).map((id) => tasks0.find((t) => t.id === id)).filter(Boolean)
    .sort((a, b) => (a.segmentIndex || 0) - (b.segmentIndex || 0));
  if (!mine0.length || !mine0.every((t) => t.status === 'review' && t.mediaId)) return;
  updateReplaceJob(jobId, (fresh) => { fresh.stitchStatus = 'stitching'; fresh.stitchError = ''; fresh.stitchStartedAt = Date.now(); });
  try {
    const media = readMedia();
    const plan = job0.segmentPlan && job0.segmentPlan.segments ? job0.segmentPlan : replaceSegmentPlan(job0);
    const segFiles = mine0.map((t, i) => {
      const entry = media.find((m) => m.id === t.mediaId);
      if (!entry) throw new Error('Thiếu file đoạn ' + (i + 1) + ' trong kho để nối.');
      const full = path.normalize(path.join(RESULTS_DIR, entry.filePath));
      if (!full.startsWith(RESULTS_DIR) || !fs.existsSync(full)) {
        throw new Error('File đoạn ' + (i + 1) + ' không còn trong ket-qua để nối.');
      }
      return { task: t, entry, full, seg: plan.segments[i] || {
        start: t.segmentStart || 0, end: t.segmentEnd || null,
        targetDuration: t.targetDuration || t.duration || 10 } };
    });
    const ffmpeg = ffmpegPathSync();
    const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
    let width = 1080, height = 1920;
    try {
      const probe = await runFile(ffprobe, ['-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height', '-of', 'json', segFiles[0].full], 20000);
      const stream = (JSON.parse(probe.stdout).streams || [])[0] || {};
      if (stream.width && stream.height) {
        width = Math.max(1080, Math.round(stream.width / 2) * 2);
        height = Math.max(1920, Math.round(stream.height / 2) * 2);
      }
      // v2.0.31: Huy chọn chất lượng thì ghép đúng đích đó; Theo video
      // gốc = đúng độ phân giải + fps của video gốc.
      const qt = job0.qualityTarget || (job0.qualityMode
        ? replaceQualityTarget(job0.qualityMode, job0.originalVideoMeta) : null);
      if (qt && qt.width) { width = qt.width; height = qt.height; }
    } catch (_) {}
    const originalFile = job0.videoUploadId
      ? path.join(UPLOADS_DIR, path.basename(String(job0.videoUploadId))) : null;
    let hasOriginalAudio = false;
    if (originalFile && fs.existsSync(originalFile)) {
      try {
        const probe = await runFile(ffprobe, ['-v', 'error', '-select_streams', 'a:0',
          '-show_entries', 'stream=index', '-of', 'json', originalFile], 20000);
        hasOriginalAudio = ((JSON.parse(probe.stdout).streams || []).length > 0);
      } catch (_) {}
    }
    const totalDuration = plan.duration ||
      segFiles.reduce((sum, x) => sum + Number(x.seg.targetDuration || x.task.duration || 10), 0);
    const args = ['-hide_banner', '-y'];
    segFiles.forEach((x) => args.push('-i', x.full));
    if (hasOriginalAudio) args.push('-i', originalFile);
    const qt2 = job0.qualityTarget || (job0.qualityMode
      ? replaceQualityTarget(job0.qualityMode, job0.originalVideoMeta) : null);
    const filters = buildReplaceStitchFilters(segFiles, width, height, totalDuration, hasOriginalAudio, qt2 ? qt2.fps : 30);
    const now = new Date();
    const day = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0');
    const dir = path.join(RESULTS_DIR, day);
    fs.mkdirSync(dir, { recursive: true });
    const outName = safeFileName('Thay mau hoan chinh ' + (job0.videoTitle || job0.id)) + '-' +
      Date.now().toString(36) + '.mp4';
    const outFull = path.join(dir, outName);
    args.push('-filter_complex', filters.join(';'), '-map', '[vout]');
    if (hasOriginalAudio) args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k');
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '16',
      '-movflags', '+faststart', '-t', Number(totalDuration).toFixed(3), outFull);
    await runFile(ffmpeg, args, 10 * 60 * 1000);
    const buf = fs.readFileSync(outFull);
    const entry = registerMedia({
      id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      type: 'video', source: 'muse', sourceLabel: 'Muse (AccGiaRe) · nối theo cảnh',
      creator: 'Muse của huy 1 (Trợ lý chính · Thay mẫu)', creatorId: 'muse-cua-huy-1',
      origin: 'replace-merged', taskId: null, replaceJobId: jobId,
      prompt: ('Video thay mẫu hoàn chỉnh nối ' + segFiles.length +
        ' đoạn đúng thứ tự/thời lượng cảnh gốc. Background/góc máy/chuyển động từ video gốc; ảnh tham chiếu chỉ khóa mặt/người/trang phục.\n' + replaceSegmentPlanText(plan) +
        (hasOriginalAudio ? '\nNhạc/giọng gốc một track liền tù toàn video.' : '\nVideo gốc không có/không đọc được track nhạc để ghép.')).slice(0, 4000),
      model: 'muse-video + ffmpeg stitch', filePath: path.relative(RESULTS_DIR, outFull),
      fileName: outName, size: buf.length,
      hash: crypto.createHash('sha256').update(buf).digest('hex'),
      width, height, codec: videoCodec(buf), duration: Math.round(totalDuration * 10) / 10,
      aspect: width > height ? '16:9' : '9:16', status: 'review', createdAt: Date.now(),
      providerJobId: null,
    });
    updateReplaceJob(jobId, (fresh, freshData) => {
      fresh.mergedMediaId = entry.id; fresh.stitchStatus = 'done'; fresh.stitchError = ''; fresh.stitchFinishedAt = Date.now();
      fresh.status = 'review'; fresh.error = '';
      replaceChat(freshData, 'assistant',
        '🎬 Đã nối ' + segFiles.length + ' đoạn đúng thứ tự/thời lượng cảnh gốc' +
        (hasOriginalAudio ? ' và giữ nhạc gốc' : '') +
        ', video hoàn chỉnh đã vào kho Bảo Trâm chờ duyệt.');
    });
  } catch (e) {
    const missing = e && e.code === 'ENOENT';
    const message = missing
      ? 'Máy chưa có ffmpeg nên app chưa tự nối các đoạn thành một MP4 hoàn chỉnh được. Đoạn lẻ được giữ nội bộ, không hiện rời trong kho; cài ffmpeg rồi bấm Ghép lại — không gọi API/không trừ thêm.'
      : 'Chưa nối được các đoạn thành một MP4 hoàn chỉnh: ' + String(e.stderr || e.message || e).slice(-500) +
        ' Đoạn lẻ được giữ nội bộ, không hiện rời trong kho; bấm Ghép lại — không gọi API/không trừ thêm.';
    updateReplaceJob(jobId, (fresh, freshData) => {
      fresh.stitchStatus = 'error'; fresh.stitchError = message;
      fresh.status = 'review';
      replaceChat(freshData, 'assistant', '⚠️ ' + message);
    });
  }
}
// v1.7.30 Huy chốt app tự ghép: đủ đoạn là tự nối mượt + nhạc gốc xuất một
// MP4 vào kho, không ghép tay. Lần ghép lỗi/app tắt giữa chừng thì mở lại
// app tự ghép lại (chỉ ghép file đoạn đã có, không gọi API/không trừ thêm).
const stitchRetryAt = new Map();
function maybeAutoStitchReplaceJobs() {
  const now = Date.now();
  readReplace().jobs.forEach((job) => {
    if (job.status !== 'review' || job.mergedMediaId) return;
    // Ghép MP4 có thể lâu hơn 30 giây: tuyệt đối không reset/chạy trùng.
    // Chỉ coi là kẹt khi stitching quá 10 phút (app tắt giữa chừng).
    if (job.stitchStatus === 'stitching' &&
        now - Number(job.stitchStartedAt || 0) < 10 * 60 * 1000) return;
    if (now - (stitchRetryAt.get(job.id) || 0) < 30000) return;
    stitchRetryAt.set(job.id, now);
    if (job.stitchStatus === 'stitching')
      updateReplaceJob(job.id, (fresh) => { fresh.stitchStatus = ''; });
    stitchReplaceJob(job.id).catch(() => {});
  });
}
function updateReplaceJobForTask(task, ok) {
  if (!task || !task.replaceJobId || task.origin === 'video-edit') return;
  const data = readReplace();
  const job = data.jobs.find((j) => j.id === task.replaceJobId);
  if (!job) return;
  const before = job.status;
  syncReplaceJobFromTasks(job, readTasks(), data);
  if (job.status === 'create-error' && before !== 'create-error') {
    replaceChat(data, 'assistant', '⚠️ Tạo video thay mẫu lỗi API: ' + job.error +
      ' Bấm “Thử lại đoạn lỗi” trong việc thay mẫu; app không quay về chờ duyệt và không tạo trùng đoạn đã xong.');
  } else if (job.status === 'review' && before !== 'review') {
    replaceChat(data, 'assistant', '🎬 Các đoạn thay mẫu theo cảnh đã xong, em đang nối đúng thứ tự/thời lượng cảnh gốc và giữ nhạc gốc, xong giao Bảo Trâm chờ duyệt.');
    socialAutoPost('muse-cua-huy-1', '🎞 Mình vừa tạo xong video thay người mẫu/trang phục theo phân tích sếp Huy đã duyệt, đã giao Tiếp nhận video chờ duyệt.',
      { eventKey: 'replace-' + job.id, tags: ['#ThayMauVideo'] });
  }
  writeReplace(data);
  if (job.status === 'review') stitchReplaceJob(job.id).catch(() => {});
}


/* v1.7.39 AIEV đầy đủ theo notivn/AIEV (MIT): dashboard/queue, transcript,
   plan, scene, effects, SFX, color grading 14 preset + chỉnh tay, kinetic
   typography, karaoke tùy chọn (TẮT mặc định theo chốt bỏ phụ đề của Huy),
   cắt Shorts (theo thời gian / AI highlight / prompt). Đạo diễn Muse
   AccGiaRe thay Claude; dựng local ffmpeg; nhạc/giọng một track liền mạch
   (SFX trộn thêm trên cùng track); MP4 vào kho Bảo Trâm. */
const AIEV_COLOR_PRESETS = [
  { id: 'tu-nhien', label: 'Tự nhiên', filter: 'eq=contrast=1.06:saturation=1.12' },
  { id: 'tuoi-sang', label: 'Tươi sáng', filter: 'eq=brightness=0.03:contrast=1.08:saturation=1.22,vibrance=intensity=0.15' },
  { id: 'vivid', label: 'Rực rỡ', filter: 'eq=contrast=1.12:saturation=1.3,vibrance=intensity=0.25' },
  { id: 'cinematic', label: 'Cinematic', filter: "curves=master='0/0 0.25/0.22 0.75/0.78 1/1',colorbalance=rs=0.05:bs=-0.05:rm=0.03:bm=-0.02:rh=-0.02:bh=0.04,eq=saturation=1.05" },
  { id: 'teal-orange', label: 'Teal & Orange', filter: 'colorbalance=rs=0.12:bs=-0.10:rm=0.05:bm=-0.04:rh=-0.06:bh=0.10,eq=contrast=1.1:saturation=1.1' },
  { id: 'film-vintage', label: 'Film Vintage', filter: "curves=master='0/0.06 0.3/0.3 0.7/0.72 1/0.94',colorbalance=rh=0.05:bh=-0.06,eq=saturation=0.85:contrast=1.02" },
  { id: 'mau-phim', label: 'Matte Film', filter: "curves=master='0/0.05 1/0.97',eq=contrast=1.05:saturation=0.9" },
  { id: 'golden-hour', label: 'Golden Hour', filter: 'colortemperature=temperature=4800,colorbalance=rm=0.06:bm=-0.04,eq=saturation=1.1:brightness=0.02' },
  { id: 'am', label: 'Ấm', filter: 'colortemperature=temperature=5200,eq=saturation=1.08' },
  { id: 'lanh', label: 'Lạnh', filter: 'colortemperature=temperature=8200,eq=saturation=1.05' },
  { id: 'dem-xanh', label: 'Đêm xanh', filter: 'colortemperature=temperature=9000,colorbalance=bs=0.08,eq=brightness=-0.03:contrast=1.1:saturation=0.95' },
  { id: 'moody', label: 'Moody', filter: 'eq=brightness=-0.04:contrast=1.18:saturation=0.8,colorbalance=bs=0.05' },
  { id: 'pastel', label: 'Pastel', filter: 'eq=brightness=0.05:contrast=0.92:saturation=0.85,colorbalance=rh=0.03:bh=0.03' },
  { id: 'den-trang', label: 'Đen trắng', filter: 'hue=s=0,eq=contrast=1.15' },
];
const AIEV_SFX_TYPES = ['whoosh', 'pop', 'ding', 'riser', 'click', 'boom'];
const AIEV_SKILLS = [
  { id: 'noti-tiktok', label: 'Noti TikTok', desc: 'Hook 3 giây, kinetic chữ lớn, zoom theo nhịp, SFX điểm nhấn' },
  { id: 'youtube-ngang', label: 'YouTube ngang', desc: 'Nhịp chậm hơn, key layout trên/dưới, màu cinematic' },
  { id: 'ban-hang', label: 'Bán hàng / affiliate', desc: 'Nổi bật sản phẩm, giá/ưu đãi kinetic, CTA cuối' },
  { id: 'ke-chuyen', label: 'Kể chuyện', desc: 'Cắt theo beat cảm xúc, màu ấm, SFX nhẹ' },
];
const aievDir = () => path.join(path.dirname(DATA_FILE), 'editor-apps', 'aiev');
const aievJobsFile = () => path.join(aievDir(), 'jobs.json');
let aievJobs = [];
const aievRuntime = new Map(); // id -> {child, cancelled}
function aievSaveJobs() {
  try { fs.mkdirSync(aievDir(), { recursive: true }); fs.writeFileSync(aievJobsFile(), JSON.stringify(aievJobs.slice(0, 100), null, 1)); } catch (_) {}
}
function aievLoadJobs() {
  try {
    const raw = JSON.parse(fs.readFileSync(aievJobsFile(), 'utf8'));
    if (Array.isArray(raw)) aievJobs = raw.map((j) => (j.status === 'running'
      ? { ...j, status: 'error', error: 'App tắt giữa chừng, bấm Chạy lại.', statusText: '⚠️ App tắt giữa chừng, bấm Chạy lại.' } : j));
  } catch (_) { aievJobs = []; }
}
aievLoadJobs();
function aievPublic(job) {
  const elapsed = job.startedAt ? (Date.now() - job.startedAt) / 1000 : 0;
  const eta = job.pct > 2 && job.pct < 100 ? Math.max(1, Math.round(elapsed * (100 - job.pct) / job.pct)) : job.pct >= 100 ? 0 : null;
  return { ...job, etaSec: eta };
}
const aievIsImage = (x) => !!x && (x.type === 'image' || /\.(png|jpe?g|webp)$/i.test(x.filePath || x.fileName || ''));
function aievSourceItem(x) {
  const image = aievIsImage(x);
  return { id: x.id, title: x.title || x.fileName || (image ? 'Ảnh' : 'Video'), kind: image ? 'image' : 'video',
    duration: image ? 3 : (x.duration || null), status: x.status, createdAt: x.createdAt,
    fileUrl: '/media-files/' + String(x.filePath).split(path.sep).join('/') };
}
function aievSources() {
  return readMedia().filter((x) => (x.type === 'video' || x.type === 'image') && x.filePath && !isInternalReplaceSegment(x)).slice(0, 100)
    .map(aievSourceItem);
}
const aievClamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
function aievNormOptions(body) {
  const o = (body && body.options) || {};
  return {
    aspect: ['9:16', '16:9', '1:1'].includes(o.aspect) ? o.aspect : '9:16',
    quality: o.quality === 'draft' ? 'draft' : 'final',
    autoTrim: !!o.autoTrim,
    karaoke: !!o.karaoke, // TẮT mặc định
    kinetic: o.kinetic !== false,
    effects: o.effects !== false,
    sfx: !!o.sfx, // v1.7.40 âm thanh gốc khóa mặc định: không thêm SFX
    allowAudioEdit: !!o.allowAudioEdit, // chỉ chỉnh âm thanh khi Huy bật cho phép rõ
    colorPreset: AIEV_COLOR_PRESETS.some((p) => p.id === o.colorPreset) ? o.colorPreset : 'auto',
    adjust: { brightness: aievClamp(o.adjust && o.adjust.brightness, -0.3, 0.3, 0),
      contrast: aievClamp(o.adjust && o.adjust.contrast, 0.7, 1.4, 1),
      saturation: aievClamp(o.adjust && o.adjust.saturation, 0, 2, 1) },
    skill: AIEV_SKILLS.some((s) => s.id === o.skill) ? o.skill : 'noti-tiktok',
    cutMode: ['off', 'time', 'ai', 'prompt'].includes(o.cutMode) ? o.cutMode : 'off',
    cutSeconds: Math.round(aievClamp(o.cutSeconds, 10, 180, 45)),
    cutCount: Math.round(aievClamp(o.cutCount, 1, 12, 3)),
    transcriptText: String(o.transcriptText || '').slice(0, 20000),
    imageSeconds: Math.round(aievClamp(o.imageSeconds, 2, 8, 3)),
    imageEnhance: o.imageEnhance !== false, // AI tự chỉnh ảnh khi ghép (màu/sáng/cắt khung/nét/chuyển động nhẹ)
    transition: ['fade', 'fadeblack', 'slideleft', 'slideright', 'wipeleft', 'zoomin', 'circleopen', 'none'].includes(o.transition) ? o.transition : 'fade',
  };
}
async function aievProbe(file, imageSeconds) {
  try {
    const o = await runFile(process.env.FFPROBE_PATH || 'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', file], 20000);
    const d = JSON.parse(o.stdout || '{}');
    const v = (d.streams || []).find((s) => s.codec_type === 'video') || {};
    const isImg = /\.(png|jpe?g|webp)$/i.test(file);
    return { duration: isImg ? (imageSeconds || 3) : Math.max(1, Number(d.format && d.format.duration) || 10), isImage: isImg,
      width: v.width || 720, height: v.height || 1280,
      hasAudio: (d.streams || []).some((s) => s.codec_type === 'audio') };
  } catch (_) { const isImg=/\.(png|jpe?g|webp)$/i.test(file); return { duration: isImg?(imageSeconds||3):10, width: 720, height: 1280, hasAudio: false, isImage:isImg }; }
}
async function aievDetect(file, dur) {
  const scenes = [0], silences = [];
  try {
    const o = await runFile(ffmpegPathSync(), ['-hide_banner', '-i', file, '-vf', "select='gt(scene,0.35)',showinfo", '-an', '-f', 'null', '-'], 120000);
    for (const m of String(o.stderr).matchAll(/pts_time:([\d.]+)/g)) { const t = Number(m[1]); if (t > 0.4 && t < dur - 0.4) scenes.push(t); }
  } catch (e) {
    for (const m of String(e.stderr || '').matchAll(/pts_time:([\d.]+)/g)) { const t = Number(m[1]); if (t > 0.4 && t < dur - 0.4) scenes.push(t); }
  }
  try {
    const o = await runFile(ffmpegPathSync(), ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-38dB:d=0.7', '-vn', '-f', 'null', '-'], 120000);
    let start = null;
    for (const line of String(o.stderr).split('\n')) {
      const a = /silence_start:\s*([\d.]+)/.exec(line), b = /silence_end:\s*([\d.]+)/.exec(line);
      if (a) start = Number(a[1]);
      if (b && start !== null) { silences.push({ start, end: Number(b[1]) }); start = null; }
    }
  } catch (e) {
    let start = null;
    for (const line of String(e.stderr || '').split('\n')) {
      const a = /silence_start:\s*([\d.]+)/.exec(line), b = /silence_end:\s*([\d.]+)/.exec(line);
      if (a) start = Number(a[1]);
      if (b && start !== null) { silences.push({ start, end: Number(b[1]) }); start = null; }
    }
  }
  return { sceneCuts: [...new Set(scenes.map((t) => Math.round(t * 100) / 100))].sort((a, b) => a - b), silences };
}
function aievTranscript(job, dur, sceneCuts) {
  const text = job.options.transcriptText.trim();
  if (text) {
    const sentences = text.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
    const totalChars = sentences.reduce((a, s) => a + s.length, 0) || 1;
    let t = 0;
    return sentences.map((s) => {
      const len = Math.max(0.8, dur * s.length / totalChars);
      const seg = { start: Math.round(t * 100) / 100, end: Math.round(Math.min(dur, t + len) * 100) / 100, text: s };
      seg.words = s.split(/\s+/).filter(Boolean).map((w, i, arr) => ({
        w, start: Math.round((seg.start + (seg.end - seg.start) * i / arr.length) * 100) / 100,
        end: Math.round((seg.start + (seg.end - seg.start) * (i + 1) / arr.length) * 100) / 100 }));
      t += len; return seg;
    });
  }
  const bounds = [...sceneCuts, dur];
  return bounds.slice(0, -1).map((start, i) => ({
    start, end: bounds[i + 1], text: '', words: [],
    note: 'Đoạn hình ' + (i + 1) + ' (chưa có lời thoại — dán transcript trong brief để karaoke/kinetic đúng lời)' }));
}

/* v1.7.41 luồng AI edit: đưa video -> Bắt đầu -> AccGiaRe phân tích ->
   các lựa chọn tốt nhất -> Huy chọn -> mở timeline/preview + dựng đúng
   phương án đã chọn. Âm thanh khóa gốc trừ khi Huy cho phép rõ. */
function aievNormAiOption(raw, idx, dur, baseOpts, sceneCuts) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const st = (r.settings && typeof r.settings === 'object') ? r.settings : r;
  const bounds = [...new Set([0, ...(sceneCuts || []).filter((t) => t > 0 && t < dur), dur])].sort((a, b) => a - b);
  let scenes = Array.isArray(r.scenes) ? r.scenes.map((x) => ({
    start: aievClamp(x && x.start, 0, dur, 0), end: aievClamp(x && x.end, 0, dur, dur),
    title: String((x && x.title) || '').slice(0, 120),
    kinetic: String((x && x.kinetic) || '').slice(0, 60),
    effect: ['zoom', 'fade', 'shake', 'none'].includes(x && x.effect) ? x.effect : 'zoom',
  })).filter((x) => x.end > x.start).slice(0, 24) : [];
  if (!scenes.length) scenes = bounds.slice(0, -1).map((start, i) => ({
    start, end: bounds[i + 1], title: 'Cảnh ' + (i + 1),
    kinetic: i === 0 ? String(r.hook || '').slice(0, 60) : '', effect: i === 0 ? 'zoom' : 'none' }));
  const allowAudio = !!(baseOpts && baseOpts.allowAudioEdit);
  return {
    id: 'option-' + (idx + 1),
    title: String(r.title || ('Phương án ' + (idx + 1))).slice(0, 100),
    badge: String(r.badge || (idx === 0 ? '⭐ AI đề xuất nhất' : 'Lựa chọn ' + (idx + 1))).slice(0, 60),
    score: Math.round(aievClamp(r.score, 50, 99, 92 - idx * 4)),
    summary: String(r.summary || '').slice(0, 600),
    why: String(r.why || r.reason || '').slice(0, 600),
    hook: String(r.hook || (scenes[0] && scenes[0].kinetic) || '').slice(0, 120),
    keywords: Array.isArray(r.keywords) ? r.keywords.slice(0, 12).map(String) : [],
    settings: {
      imageSeconds: baseOpts.imageSeconds || 3, imageEnhance: baseOpts.imageEnhance !== false,
      transition: ['fade', 'fadeblack', 'slideleft', 'slideright', 'wipeleft', 'zoomin', 'circleopen', 'none'].includes(st.transition) ? st.transition : (baseOpts.transition || 'fade'),
      colorPreset: AIEV_COLOR_PRESETS.some((x) => x.id === st.colorPreset) ? st.colorPreset : 'tuoi-sang',
      skill: AIEV_SKILLS.some((x) => x.id === st.skill) ? st.skill : (baseOpts.skill || 'noti-tiktok'),
      effects: st.effects !== false, kinetic: st.kinetic !== false,
      karaoke: !!(baseOpts.karaoke && st.karaoke), // không tự bật phụ đề
      cutMode: ['off', 'time', 'ai', 'prompt'].includes(st.cutMode) ? st.cutMode : 'off',
      cutSeconds: Math.round(aievClamp(st.cutSeconds, 10, 180, baseOpts.cutSeconds || 45)),
      cutCount: Math.round(aievClamp(st.cutCount, 1, 12, baseOpts.cutCount || 3)),
    },
    scenes,
    sfx: allowAudio && baseOpts.sfx && Array.isArray(r.sfx)
      ? r.sfx.map((x) => ({ at: aievClamp(x && x.at, 0, dur, 0),
          type: AIEV_SFX_TYPES.includes(x && x.type) ? x.type : 'whoosh' })).slice(0, 20) : [],
    cuts: Array.isArray(r.cuts) ? r.cuts.map((c, i) => ({
      start: aievClamp(c && c.start, 0, dur, 0), end: aievClamp(c && c.end, 0, dur, dur),
      title: String((c && c.title) || ('Short ' + (i + 1))).slice(0, 120) }))
      .filter((c) => c.end - c.start >= 3).slice(0, 12) : [],
    audioNote: allowAudio ? 'Huy đã cho phép chỉnh âm thanh.' : '🔒 Giữ nguyên nhạc/giọng/SFX gốc, không thêm/cắt/lệch.',
  };
}
function aievFallbackAiOptions(dur, baseOpts, sceneCuts) {
  return [
    { title: 'Nhịp nhanh, hook mạnh', badge: '⭐ AI đề xuất nhất', score: 92,
      summary: 'Mở đầu nổi bật, zoom theo mốc cảnh, màu tươi, chữ kinetic ngắn.',
      why: 'Giữ người xem ở những giây đầu và làm rõ nhịp video.',
      settings: { transition: baseOpts.transition || 'fade', colorPreset: 'tuoi-sang', skill: 'noti-tiktok', effects: true, kinetic: true, cutMode: 'off' } },
    { title: 'Sạch, tự nhiên, dễ xem', badge: 'An toàn nhất', score: 88,
      summary: 'Màu tự nhiên, hiệu ứng nhẹ, chuyển cảnh mượt, ít chữ.',
      why: 'Hợp khi muốn giữ cảm giác thật của video gốc.',
      settings: { transition: 'fade', colorPreset: 'tu-nhien', skill: 'ke-chuyen', effects: false, kinetic: false, cutMode: 'off' } },
    { title: 'Điện ảnh, cảm xúc', badge: 'Ấn tượng nhất', score: 85,
      summary: 'Màu cinematic, vignette nhẹ, kinetic ở các mốc chính.',
      why: 'Tạo chiều sâu và cảm xúc hơn cho cùng nội dung.',
      settings: { transition: 'fadeblack', colorPreset: 'cinematic', skill: 'youtube-ngang', effects: true, kinetic: true, cutMode: 'off' } },
  ].map((x, i) => aievNormAiOption(x, i, dur, baseOpts, sceneCuts));
}
async function aievAnalyze(body) {
  if (!readSettings().muse.apiKey) {
    throw Object.assign(new Error('Chưa có key Muse (AccGiaRe). Dán key trong Cài đặt AI rồi bấm Bắt đầu lại; AI edit không chuyển Gemini/Claude trả phí.'), { status: 400 });
  }
  const mediaIds = [...new Set((Array.isArray(body.mediaIds) && body.mediaIds.length ? body.mediaIds : [body.mediaId])
    .map((x) => String(x || '')).filter(Boolean))].slice(0, 10);
  const entries = mediaIds.map((id) => readMedia().find((x) => x.id === id));
  if (!entries.length || entries.some((x) => !x)) {
    throw Object.assign(new Error('Không tìm thấy một video đã chọn trong kho. Chọn lại rồi bấm Bắt đầu.'), { status: 404 });
  }
  const files = entries.map((e) => path.normalize(path.join(RESULTS_DIR, e.filePath || '')));
  if (files.some((f) => !f.startsWith(RESULTS_DIR) || !fs.existsSync(f))) {
    throw Object.assign(new Error('Một file video đã chọn không còn trong ket-qua.'), { status: 404 });
  }
  const baseOpts = aievNormOptions(body);
  const probes = [], sceneCuts = [], silences = [], sources = [];
  const overlap = entries.length > 1 && baseOpts.transition !== 'none' ? 0.4 : 0;
  let offset = 0;
  for (let i = 0; i < entries.length; i++) {
    const probe = await aievProbe(files[i], baseOpts.imageSeconds); probes.push(probe);
    const det = aievIsImage(entries[i]) ? { sceneCuts: [0], silences: [] } : await aievDetect(files[i], probe.duration);
    det.sceneCuts.forEach((t) => sceneCuts.push(Math.round((offset + t) * 100) / 100));
    det.silences.forEach((x) => silences.push({ start: +(offset + x.start).toFixed(2), end: +(offset + x.end).toFixed(2) }));
    sources.push({ mediaId: entries[i].id, title: entries[i].title || entries[i].fileName || 'Video',
      duration: probe.duration, width: probe.width, height: probe.height, hasAudio: probe.hasAudio, kind: aievIsImage(entries[i])?'image':'video', start: +offset.toFixed(2) });
    offset += probe.duration - (i < entries.length - 1 ? overlap : 0);
  }
  const dur = Math.max(1, offset);
  const prompt = String(body.prompt || 'Tự edit đẹp, nhịp rõ, màu tươi, giữ âm thanh gốc').slice(0, 2000);
  const resp = await callMuse({
    system: 'Bạn là đạo diễn AI edit của Văn Phòng AI (Muse AccGiaRe thay Claude). Phân tích video và đưa ĐÚNG 3 lựa chọn edit tốt nhất, khác nhau rõ, xếp tốt nhất trước. Chỉ trả JSON hợp lệ, không markdown: ' +
      '{"options":[{"title":"...","badge":"⭐ AI đề xuất nhất","score":92,"summary":"...","why":"vì sao hợp video này","hook":"CHỮ HOOK NGẮN","keywords":["..."],' +
      '"settings":{"transition":"fade|fadeblack|slideleft|slideright|wipeleft|zoomin|circleopen|none","colorPreset":"' + AIEV_COLOR_PRESETS.map((x) => x.id).join('|') + '",' +
      '"skill":"' + AIEV_SKILLS.map((x) => x.id).join('|') + '","effects":true,"kinetic":true,"karaoke":false,"cutMode":"off|time|ai|prompt","cutSeconds":45,"cutCount":3},' +
      '"scenes":[{"start":0,"end":3,"title":"...","kinetic":"CHỮ LỚN NGẮN","effect":"zoom|fade|shake|none"}],' +
      '"sfx":[{"at":0.5,"type":"whoosh|pop|ding|riser|click|boom"}],"cuts":[{"start":0,"end":30,"title":"Short 1"}]}]}. ' +
      'Mỗi phương án scenes phủ hợp lý toàn bộ thời lượng, mốc giây theo bản ghép. Karaoke ' +
      (baseOpts.karaoke ? 'Huy đã bật, có thể đề xuất' : 'TẮT tuyệt đối, không phụ đề') + '. Âm thanh ' +
      (baseOpts.allowAudioEdit ? 'Huy cho phép chỉnh' : 'KHÓA GỐC: giữ nguyên nhạc/giọng/SFX, không thêm/cắt/lệch, sfx phải là []') + '.',
    user: 'Video đã đưa vào theo thứ tự: ' + sources.map((x, i) => (i + 1) + ') ' + x.title + ' bắt đầu ' + x.start + 's, dài ' + x.duration.toFixed(1) + 's, ' + x.width + 'x' + x.height + (x.hasAudio ? ', có âm thanh gốc' : ', không có âm thanh')).join('; ') +
      '. Ảnh tĩnh sẽ hiện '+baseOpts.imageSeconds+' giây/ảnh, AI tự chỉnh màu/sáng/cắt khung/làm nét/chuyển động zoom-pan nhẹ khi ghép. Tổng bản ghép khoảng ' + dur.toFixed(1) + 's, tỉ lệ đích ' + baseOpts.aspect +
      '. Mốc chuyển cảnh dò được: ' + [...new Set(sceneCuts)].join(', ') +
      '. Khoảng lặng: ' + silences.map((x) => x.start + '-' + x.end).join(', ') +
      '. Transcript Huy dán: ' + (baseOpts.transcriptText.slice(0, 6000) || '(không có)') +
      '. Brief của Huy: ' + prompt,
  });
  let parsed = {};
  try { parsed = JSON.parse((resp.text.match(/\{[\s\S]*\}/) || ['{}'])[0]); } catch (_) {}
  const rawOptions = Array.isArray(parsed.options) ? parsed.options : [];
  const options = rawOptions.slice(0, 3).map((x, i) => aievNormAiOption(x, i, dur, baseOpts, sceneCuts));
  const fallback = aievFallbackAiOptions(dur, baseOpts, sceneCuts);
  while (options.length < 3) options.push(fallback[options.length]);
  options.sort((a, b) => b.score - a.score);
  options.forEach((x, i) => { x.id = 'option-' + (i + 1); if (i === 0 && !/đề xuất/i.test(x.badge)) x.badge = '⭐ AI đề xuất nhất'; });
  const charged = resp.billing && Number(resp.billing.chargedRaw);
  return { ok: true, analysisId: 'aiev-analysis-' + crypto.randomUUID(), director: 'Muse (AccGiaRe)',
    mediaIds, sources, totalDuration: +dur.toFixed(2), sceneCuts: [...new Set(sceneCuts)], silences,
    options, tokenCharged: Number.isFinite(charged) ? charged : 0,
    audioLocked: !baseOpts.allowAudioEdit };
}

function aievEscText(t) {
  return String(t || '').replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'")
    .replace(/%/g, '\\%').replace(/[\[\],;]/g, ' ').slice(0, 90);
}
function aievFontFile() {
  const p = path.join(PUBLIC, 'apps', 'aiev', 'fonts', 'BeVietnamPro-ExtraBold.ttf');
  return fs.existsSync(p) ? p.split(path.sep).join('/').replace(/:/g, '\\:') : '';
}
function aievRunFfmpeg(job, args, dur, pctFrom, pctTo, label) {
  return new Promise((resolve, reject) => {
    const rt = aievRuntime.get(job.id) || {}; aievRuntime.set(job.id, rt);
    const ff = spawn(ffmpegPathSync(), args, { windowsHide: true });
    rt.child = ff;
    let err = '';
    ff.stderr.on('data', (d) => {
      err += d; if (err.length > 200000) err = err.slice(-100000);
      const m = [...String(d).matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
      if (m && dur > 0) {
        const t = +m[1] * 3600 + +m[2] * 60 + +m[3];
        job.pct = Math.min(pctTo, pctFrom + Math.round((pctTo - pctFrom) * Math.min(1, t / dur)));
        job.statusText = label; job.updatedAt = Date.now();
      }
    });
    ff.on('error', reject);
    ff.on('close', (c) => {
      rt.child = null;
      if (rt.cancelled) return reject(new Error('Đã hủy việc AIEV.'));
      c === 0 ? resolve() : reject(new Error('ffmpeg lỗi: ' + (err.split('\n').filter((l) => /error|invalid|failed|no such|permission|unable|cannot/i.test(l)).slice(-4).join(' · ') || err.slice(-400))));
    });
  });
}
function aievSfxSource(type) {
  // SFX tổng hợp local bằng ffmpeg (không dùng thư viện SFX nguồn không rõ của repo)
  switch (type) {
    case 'pop': return 'sine=frequency=520:duration=0.16,afade=t=out:st=0.03:d=0.13,volume=0.5';
    case 'ding': return 'sine=frequency=1568:duration=0.5,afade=t=out:st=0.05:d=0.45,volume=0.35';
    case 'click': return 'sine=frequency=1800:duration=0.06,afade=t=out:st=0.01:d=0.05,volume=0.4';
    case 'boom': return 'sine=frequency=58:duration=0.7,afade=t=out:st=0.08:d=0.6,volume=0.9';
    case 'riser': return 'sine=frequency=320:duration=0.9,afade=t=in:st=0:d=0.85,volume=0.32';
    default: return 'anoisesrc=duration=0.45:color=pink,highpass=f=600,afade=t=in:st=0:d=0.18,afade=t=out:st=0.2:d=0.25,volume=0.4'; // whoosh
  }
}
async function runAievJob(job) {
  const log = (stage, pct, text) => {
    job.stage = stage; job.pct = pct; job.statusText = text; job.updatedAt = Date.now();
    job.log.push({ at: new Date().toISOString(), stage, pct, text }); if (job.log.length > 200) job.log.shift();
    aievSaveJobs();
  };
  try {
    job.status = 'running'; job.startedAt = Date.now(); job.error = '';
    const info = editorAppInfo(EDITOR_APPS[1]);
    if (!info.installed) throw new Error('AIEV chưa cài hoặc đã bị gỡ trong Dọn dẹp > App.');
    if (!readSettings().muse.apiKey) throw new Error('Chưa có key Muse (AccGiaRe). Dán key sk-muse- trong Cài đặt AI rồi chạy lại; AIEV không chuyển Gemini/Claude trả phí.');
    const o = job.options;
    // v1.7.40: chọn ghép 2-3+ video theo đúng thứ tự Huy xếp; 1 video vẫn chạy như cũ.
    const mediaIds = (Array.isArray(job.mediaIds) && job.mediaIds.length ? job.mediaIds : [job.mediaId]).filter(Boolean).slice(0, 10);
    const entries = mediaIds.map((id) => readMedia().find((x) => x.id === id));
    if (!entries.length || entries.some((x) => !x)) throw new Error('Không tìm thấy một video nguồn trong kho (có thể đã bị xóa). Chọn lại danh sách rồi chạy.');
    const srcFiles = entries.map((e) => path.normalize(path.join(RESULTS_DIR, e.filePath)));
    if (srcFiles.some((f) => !f.startsWith(RESULTS_DIR) || !fs.existsSync(f))) throw new Error('Một file video nguồn không còn trong ket-qua.');
    const entry = entries[0];
    const dims0 = o.aspect === '16:9' ? [1280, 720] : o.aspect === '1:1' ? [1080, 1080] : [720, 1280];
    let src = srcFiles[0];
    log('probe', 4, entries.length > 1 ? 'Đang đọc ' + entries.length + ' video để ghép theo thứ tự…' : 'Đang đọc video nguồn…');
    const probes = [];
    for (const f of srcFiles) probes.push(await aievProbe(f, o.imageSeconds));
    if (entries.length > 1 || aievIsImage(entries[0])) {
      const mergeDir = path.join(aievDir(), 'work', job.id); fs.mkdirSync(mergeDir, { recursive: true });
      const merged = path.join(mergeDir, 'merged.mp4');
      const [MW, MH] = dims0;
      const args = ['-hide_banner', '-y'];
      srcFiles.forEach((f, i) => { if (aievIsImage(entries[i])) args.push('-loop', '1', '-framerate', '24', '-t', probes[i].duration.toFixed(2)); args.push('-i', f); });
      const parts = [], concatIn = [];
      let offset = 0;
      entries.forEach((e, i) => {
        if (aievIsImage(entries[i])) {
          // AI tự chỉnh ảnh: cắt khung đầy tỉ lệ đích, sáng/màu tươi hơn, làm nét, zoom-pan nhẹ.
          const enh = o.imageEnhance !== false;
          const frames = Math.max(24, Math.round(probes[i].duration * 24));
          parts.push(enh
            ? `[${i}:v]scale=${MW * 2}:${MH * 2}:force_original_aspect_ratio=increase,crop=${MW * 2}:${MH * 2},eq=brightness=0.035:contrast=1.07:saturation=1.14,unsharp=5:5:0.7:5:5:0.0,zoompan=z='min(zoom+0.0009,1.09)':x='iw/2-(iw/zoom/2)+sin(on/45)*12':y='ih/2-(ih/zoom/2)':d=${frames}:s=${MW}x${MH}:fps=24,setsar=1,format=yuv420p,trim=duration=${probes[i].duration.toFixed(2)},setpts=PTS-STARTPTS[v${i}]`
            : `[${i}:v]scale=${MW}:${MH}:force_original_aspect_ratio=increase,crop=${MW}:${MH},fps=24,setsar=1,format=yuv420p,trim=duration=${probes[i].duration.toFixed(2)},setpts=PTS-STARTPTS[v${i}]`);
        } else parts.push(`[${i}:v]scale=${MW}:${MH}:force_original_aspect_ratio=increase,crop=${MW}:${MH},fps=24,setsar=1,format=yuv420p[v${i}]`);
        if (probes[i].hasAudio) parts.push(`[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${probes[i].duration.toFixed(2)},asetpts=PTS-STARTPTS[a${i}]`);
        else parts.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${probes[i].duration.toFixed(2)},asetpts=PTS-STARTPTS[a${i}]`);
        concatIn.push(`[v${i}][a${i}]`);
        job.sources = job.sources || [];
        offset += probes[i].duration;
      });
      // Hiệu ứng nối giữa các video (xfade hình + acrossfade tiếng, một track liền)
      const trans = o.transition || 'fade';
      const td = trans === 'none' ? 0 : Math.min(0.4, Math.min(...probes.map((p) => p.duration)) / 3);
      let off = 0;
      job.sources = entries.map((e, i) => { const r = { mediaId: e.id, title: e.title || e.fileName, duration: probes[i].duration, start: +off.toFixed(2) }; off += probes[i].duration - td; return r; });
      job.transition = trans;
      let fc;
      if (entries.length > 1 && td > 0.05) {
        const chain = [];
        let vPrev = 'v0', aPrev = 'a0', acc = probes[0].duration;
        for (let i = 1; i < entries.length; i++) {
          const vOut = i === entries.length - 1 ? 'vout' : 'vx' + i;
          const aOut = i === entries.length - 1 ? 'aout' : 'ax' + i;
          chain.push(`[${vPrev}][v${i}]xfade=transition=${trans}:duration=${td.toFixed(2)}:offset=${(acc - td).toFixed(2)}[${vOut}]`);
          chain.push(`[${aPrev}][a${i}]acrossfade=d=${td.toFixed(2)}[${aOut}]`);
          vPrev = vOut; aPrev = aOut; acc += probes[i].duration - td;
        }
        fc = parts.join(';') + ';' + chain.join(';');
      } else {
        fc = entries.length > 1 ? parts.join(';') + ';' + concatIn.join('') + `concat=n=${entries.length}:v=1:a=1[vout][aout]` : parts.join(';').replace('[v0]','[vout]').replace('[a0]','[aout]');
      }
      log('merge', 6, (entries.some(aievIsImage) ? 'AI tự chỉnh ảnh (màu/sáng/cắt khung/nét/chuyển động nhẹ) + ' : '') + 'Đang ghép ' + entries.length + ' video/ảnh thành một MP4, hiệu ứng nối ' + (o.transition || 'fade') + ' (nhạc/giọng một track liền mạch)…');
      await aievRunFfmpeg(job, [...args, '-filter_complex', fc, '-map', '[vout]', '-map', '[aout]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-r', '24', '-c:a', 'aac', '-b:a', '192k', merged],
        probes.reduce((a, p) => a + p.duration, 0), 6, 10, 'Đang ghép ' + entries.length + ' video theo thứ tự đã chọn…');
      src = merged;
      log('merge', 10, 'Đã ghép xong ' + entries.length + ' video, bắt đầu tự edit bản ghép…');
    } else {
      job.sources = [{ mediaId: entry.id, title: entry.title || entry.fileName, duration: probes[0].duration, start: 0 }];
    }
    const probe = (entries.length > 1 || aievIsImage(entries[0])) ? await aievProbe(src) : probes[0];
    const dur = probe.duration;
    const combinedTitle = entries.length > 1
      ? 'Ghép ' + entries.length + ' video: ' + entries.map((e) => e.title || e.fileName).join(' + ')
      : (entry.title || entry.fileName);
    job.source = { title: combinedTitle, duration: dur, width: probe.width, height: probe.height, hasAudio: probe.hasAudio, count: entries.length };
    log('transcript', 10, 'Đang dò chuyển cảnh + khoảng lặng, dựng transcript…');
    const det = await aievDetect(src, dur);
    job.transcript = aievTranscript(job, dur, det.sceneCuts);
    job.silences = det.silences;
    log('plan', 16, 'Muse (AccGiaRe) đạo diễn đang lên kế hoạch edit…');
    const skill = AIEV_SKILLS.find((s) => s.id === o.skill);
    let plan = {};
    if (job.prePlan && Array.isArray(job.prePlan.scenes) && job.prePlan.scenes.length) {
      plan = job.prePlan;
      log('plan', 20, 'Dùng đúng phương án Huy đã chọn: ' + (job.selectedOption && job.selectedOption.title || 'AI edit') + ' — không gọi đạo diễn lại.');
    } else {
    const planResp = await callMuse({
      system: 'Bạn là đạo diễn AIEV (thay Claude bằng Muse AccGiaRe). Chỉ trả JSON hợp lệ, không markdown: ' +
        '{"summary":"...","hook":"câu hook kinetic đầu video","colorPreset":"' + AIEV_COLOR_PRESETS.map((p) => p.id).join('|') + '",' +
        '"scenes":[{"start":0,"end":3,"title":"...","kinetic":"CHỮ LỚN NGẮN","effect":"zoom|fade|shake|none"}],' +
        '"sfx":[{"at":0.5,"type":"whoosh|pop|ding|riser|click|boom"}],' +
        '"cuts":[{"start":0,"end":30,"title":"Short 1"}],"keywords":["..."]}. ' +
        'Karaoke ' + (o.karaoke ? 'BẬT theo transcript' : 'TẮT, không phụ đề') + '. Âm thanh gốc ' + (o.allowAudioEdit ? 'Huy cho phép chỉnh' : 'KHÓA: giữ nguyên nhạc/giọng/SFX gốc, không thêm/cắt/lệch, không SFX mới') + ', một track liền mạch. Skill: ' + skill.label + ' — ' + skill.desc,
      user: (entries.length > 1 ? 'Bản ghép ' + entries.length + ' video theo thứ tự: ' +
        job.sources.map((x, i) => (i + 1) + ') ' + x.title + ' từ ' + x.start + 's dài ' + x.duration.toFixed(1) + 's').join('; ') + '. ' : '') +
        'Video ' + dur.toFixed(1) + 's ' + probe.width + 'x' + probe.height + ', tỉ lệ đích ' + o.aspect +
        '. Mốc chuyển cảnh: ' + det.sceneCuts.join(', ') + '. Khoảng lặng: ' +
        det.silences.map((s) => s.start.toFixed(1) + '-' + s.end.toFixed(1)).join(', ') +
        '. Transcript: ' + (job.transcript.map((t) => '[' + t.start + '-' + t.end + '] ' + (t.text || t.note)).join(' | ').slice(0, 6000)) +
        '. Brief của Huy: ' + job.prompt +
        (o.cutMode !== 'off' ? '. Cắt Shorts mode=' + o.cutMode + ', tối đa ' + o.cutCount + ' đoạn, mỗi đoạn khoảng ' + o.cutSeconds + 's.' : '. Không cắt Shorts.'),
    });
    const charged = planResp.billing && Number(planResp.billing.chargedRaw);
    if (Number.isFinite(charged)) job.tokenCharged = (job.tokenCharged || 0) + charged;
    try { plan = JSON.parse((planResp.text.match(/\{[\s\S]*\}/) || ['{}'])[0]); } catch (_) {}
    }
    const presetId = o.colorPreset !== 'auto' ? o.colorPreset
      : (AIEV_COLOR_PRESETS.some((p) => p.id === plan.colorPreset) ? plan.colorPreset : 'tuoi-sang');
    const preset = AIEV_COLOR_PRESETS.find((p) => p.id === presetId);
    job.plan = { summary: String(plan.summary || '').slice(0, 1000), hook: String(plan.hook || '').slice(0, 120),
      keywords: Array.isArray(plan.keywords) ? plan.keywords.slice(0, 12).map(String) : [], skill: skill.label };
    job.color = { preset: preset.id, label: preset.label, adjust: o.adjust };
    let scenes = Array.isArray(plan.scenes) ? plan.scenes : [];
    scenes = scenes.map((s) => ({ start: aievClamp(s.start, 0, dur, 0), end: aievClamp(s.end, 0, dur, dur),
      title: String(s.title || '').slice(0, 120), kinetic: String(s.kinetic || '').slice(0, 60),
      effect: ['zoom', 'fade', 'shake', 'none'].includes(s.effect) ? s.effect : 'zoom' }))
      .filter((s) => s.end > s.start).slice(0, 24);
    if (!scenes.length) {
      const bounds = [...det.sceneCuts, dur];
      scenes = bounds.slice(0, -1).map((start, i) => ({ start, end: bounds[i + 1], title: 'Cảnh ' + (i + 1),
        kinetic: i === 0 ? job.plan.hook : '', effect: i === 0 ? 'zoom' : 'none' }));
    }
    job.scenes = scenes;
    job.effects = scenes.filter((s) => s.effect !== 'none').map((s) => ({ at: s.start, type: s.effect, scene: s.title }));
    job.sfx = o.allowAudioEdit && o.sfx && Array.isArray(plan.sfx)
      ? plan.sfx.map((s) => ({ at: aievClamp(s.at, 0, dur, 0), type: AIEV_SFX_TYPES.includes(s.type) ? s.type : 'whoosh' })).slice(0, 20)
      : (o.allowAudioEdit && o.sfx ? scenes.slice(0, 8).map((s) => ({ at: s.start, type: 'whoosh' })) : []);
    log('plan', 26, 'Đã có plan: ' + scenes.length + ' cảnh · màu ' + preset.label + ' · ' + job.sfx.length + ' SFX. Đang dựng…');

    const day = new Date().toISOString().slice(0, 10);
    const dir = path.join(RESULTS_DIR, day); fs.mkdirSync(dir, { recursive: true });
    const workDir = path.join(aievDir(), 'work', job.id); fs.mkdirSync(workDir, { recursive: true });

    // Auto-trim khoảng lặng dài trước khi dựng
    let renderSrc = src, renderDur = dur;
    if (o.allowAudioEdit && o.autoTrim && det.silences.length && probe.hasAudio) {
      const keep = []; let cur = 0;
      det.silences.filter((s) => s.end - s.start > 0.8).forEach((s) => {
        if (s.start - cur > 0.3) keep.push([cur, Math.min(dur, s.start + 0.15)]);
        cur = Math.max(cur, s.end - 0.15);
      });
      if (dur - cur > 0.3) keep.push([cur, dur]);
      if (keep.length && keep.reduce((a, k) => a + k[1] - k[0], 0) < dur - 0.8) {
        log('trim', 30, 'Auto-trim ' + det.silences.length + ' khoảng lặng…');
        const trimmed = path.join(workDir, 'trimmed.mp4');
        const parts = keep.map((k, i) => `[0:v]trim=${k[0].toFixed(2)}:${k[1].toFixed(2)},setpts=PTS-STARTPTS[v${i}];[0:a]atrim=${k[0].toFixed(2)}:${k[1].toFixed(2)},asetpts=PTS-STARTPTS[a${i}]`).join(';');
        const concat = keep.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${keep.length}:v=1:a=1[vout][aout]`;
        await aievRunFfmpeg(job, ['-hide_banner', '-y', '-i', src, '-filter_complex', parts + ';' + concat,
          '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', trimmed], dur, 30, 38, 'Đang cắt khoảng lặng…');
        renderSrc = trimmed; renderDur = (await aievProbe(trimmed)).duration;
        job.log.push({ at: new Date().toISOString(), stage: 'trim', pct: 38, text: 'Đã trim còn ' + renderDur.toFixed(1) + 's' });
      }
    }

    const dims = o.aspect === '16:9' ? [1280, 720] : o.aspect === '1:1' ? [1080, 1080] : [720, 1280];
    const [W, H] = dims;
    const font = aievFontFile();
    const draw = (text, y, size, color, start, end) => {
      if (!text) return '';
      const fade = `alpha='if(lt(t,${start.toFixed(2)}+0.25),(t-${start.toFixed(2)})/0.25,if(gt(t,${end.toFixed(2)}-0.25),(${end.toFixed(2)}-t)/0.25,1))'`;
      return `,drawtext=${font ? `fontfile='${font}':` : ''}text='${aievEscText(text)}':fontsize=${size}:fontcolor=${color}:` +
        `borderw=3:bordercolor=black@0.55:box=1:boxcolor=black@0.35:boxborderw=14:x=(w-text_w)/2:y=${y}:` +
        `enable='between(t,${start.toFixed(2)},${end.toFixed(2)})':${fade}`;
    };
    let vf = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=24,${preset.filter}` +
      `,eq=brightness=${o.adjust.brightness}:contrast=${o.adjust.contrast}:saturation=${o.adjust.saturation}`;
    if (o.effects) {
      const pulses = scenes.filter((s) => s.effect === 'zoom').slice(0, 10)
        .map((s) => `0.055*exp(-pow((t-${s.start.toFixed(2)})/0.38,2))`).join('+') || '0';
      vf += `,scale=w='trunc(${W}*(1+${pulses})/2)*2':h='trunc(${H}*(1+${pulses})/2)*2':eval=frame,crop=${W}:${H}` +
        `,unsharp=5:5:0.55,vignette=PI/5,fade=t=in:st=0:d=0.35,fade=t=out:st=${Math.max(0, renderDur - 0.4).toFixed(2)}:d=0.4`;
    }
    if (o.kinetic) {
      scenes.forEach((s) => { if (s.kinetic) vf += draw(s.kinetic.toUpperCase(), Math.round(H * 0.08), Math.round(W * 0.062), 'white', s.start, Math.min(s.end, s.start + 3.2)); });
      if (job.plan.keywords.length) vf += draw(job.plan.keywords.slice(0, 3).join(' · '), Math.round(H * 0.86), Math.round(W * 0.04), '0xFFD166', 0, Math.min(renderDur, 4));
    }
    if (o.karaoke) {
      job.transcript.forEach((seg) => {
        if (!seg.text) return;
        vf += draw(seg.text, Math.round(H * 0.78), Math.round(W * 0.048), 'white', seg.start, seg.end);
        (seg.words || []).forEach((w) => { vf += draw(w.w, Math.round(H * 0.845), Math.round(W * 0.055), '0xFFD166', w.start, w.end); });
      });
    }
    vf += ',format=yuv420p';

    const renderOne = async (outFile, startAt, len, pctFrom, pctTo, label) => {
      const args = ['-hide_banner', '-y'];
      if (startAt > 0) args.push('-ss', startAt.toFixed(2));
      args.push('-i', renderSrc);
      const sfxList = o.allowAudioEdit && o.sfx ? job.sfx.filter((s) => s.at >= startAt && s.at < startAt + (len || renderDur)) : [];
      sfxList.forEach((s) => args.push('-f', 'lavfi', '-i', aievSfxSource(s.type)));
      let fc = `[0:v]${vf}[vout]`;
      const audioParts = [];
      if (probe.hasAudio) audioParts.push(o.allowAudioEdit ? '[0:a]loudnorm=I=-14:TP=-1.5:LRA=11[abase]' : '[0:a]aresample=48000[abase]'); // khóa âm thanh gốc: giữ nguyên nhạc/giọng/SFX, không loudnorm
      else audioParts.push('anullsrc=channel_layout=stereo:sample_rate=48000[abase]');
      sfxList.forEach((s, i) => {
        const delay = Math.max(0, Math.round((s.at - startAt) * 1000));
        audioParts.push(`[${i + 1}:a]adelay=${delay}|${delay}[sfx${i}]`);
      });
      const mixInputs = ['[abase]', ...sfxList.map((_, i) => `[sfx${i}]`)].join('');
      fc += ';' + audioParts.join(';') + `;${mixInputs}amix=inputs=${1 + sfxList.length}:duration=first:dropout_transition=0,alimiter=limit=0.95[aout]`;
      args.push('-filter_complex', fc, '-map', '[vout]', '-map', '[aout]',
        '-c:v', 'libx264', '-preset', o.quality === 'draft' ? 'veryfast' : 'medium',
        '-crf', o.quality === 'draft' ? '26' : '19', '-r', '24',
        '-c:a', 'aac', '-b:a', '192k', ...(len ? ['-t', len.toFixed(2)] : []), '-movflags', '+faststart', outFile);
      await aievRunFfmpeg(job, args, len || renderDur, pctFrom, pctTo, label);
    };

    job.outputs = [];
    const mainName = safeFileName('AIEV ' + (combinedTitle || 'tu-edit')) + '-' + Date.now().toString(36) + '.mp4';
    const mainOut = path.join(dir, mainName);
    log('render', 42, 'Đang dựng bản chính ' + W + '×' + H + '/24fps (kinetic/SFX/màu)…');
    await renderOne(mainOut, 0, null, 42, o.cutMode === 'off' ? 96 : 78, 'Đang xuất MP4 chính, nhạc/giọng một track liền mạch…');
    const mainMedia = registerMedia({ id: 'media-' + crypto.randomUUID(), type: 'video', source: 'aiev',
      sourceLabel: 'Tự edit video (AIEV)', creator: 'AIEV · đạo diễn Muse (AccGiaRe)', creatorId: 'bao-tram',
      title: 'AIEV · ' + combinedTitle, prompt: job.prompt, model: 'AIEV local + Muse (AccGiaRe)',
      fileName: mainName, filePath: path.relative(RESULTS_DIR, mainOut), duration: Math.round(renderDur),
      width: W, height: H, fps: 24, status: 'review', createdAt: Date.now(),
      autoReview: { state: 'off', reviewer: 'Huy', reason: 'Bản AIEV tự edit chờ Huy duyệt tay.' } });
    job.mediaResultId = mainMedia.id;
    job.outputs.push({ mediaId: mainMedia.id, title: mainMedia.title, filePath: mainMedia.filePath, kind: 'main' });

    if (o.cutMode !== 'off') {
      let cuts = [];
      if (o.cutMode === 'time') {
        for (let t = 0, i = 0; t < renderDur && i < o.cutCount; t += o.cutSeconds, i++)
          cuts.push({ start: t, end: Math.min(renderDur, t + o.cutSeconds), title: 'Short ' + (i + 1) });
      } else if (Array.isArray(plan.cuts) && plan.cuts.length) {
        cuts = plan.cuts.map((c, i) => ({ start: aievClamp(c.start, 0, renderDur, 0),
          end: aievClamp(c.end, 0, renderDur, renderDur), title: String(c.title || 'Short ' + (i + 1)).slice(0, 120) }))
          .filter((c) => c.end - c.start >= 3).slice(0, o.cutCount);
      }
      if (!cuts.length) cuts = [{ start: 0, end: Math.min(renderDur, o.cutSeconds), title: 'Short 1' }];
      job.cuts = cuts;
      for (let i = 0; i < cuts.length; i++) {
        const c = cuts[i];
        log('cut', 78 + Math.round(18 * i / cuts.length), 'Đang cắt Short ' + (i + 1) + '/' + cuts.length + ': ' + c.title);
        const name = safeFileName('AIEV Short ' + (i + 1) + ' ' + c.title) + '-' + Date.now().toString(36) + '.mp4';
        const out = path.join(dir, name);
        await renderOne(out, c.start, c.end - c.start, 78 + Math.round(18 * i / cuts.length),
          78 + Math.round(18 * (i + 1) / cuts.length), 'Đang xuất Short ' + (i + 1) + '…');
        const m = registerMedia({ id: 'media-' + crypto.randomUUID(), type: 'video', source: 'aiev',
          sourceLabel: 'Tự edit video (AIEV)', creator: 'AIEV · đạo diễn Muse (AccGiaRe)', creatorId: 'bao-tram',
          title: 'AIEV ' + c.title, prompt: job.prompt, model: 'AIEV local + Muse (AccGiaRe)',
          fileName: name, filePath: path.relative(RESULTS_DIR, out), duration: Math.round(c.end - c.start),
          width: W, height: H, fps: 24, status: 'review', createdAt: Date.now(),
          autoReview: { state: 'off', reviewer: 'Huy', reason: 'Short AIEV chờ Huy duyệt tay.' } });
        job.outputs.push({ mediaId: m.id, title: m.title, filePath: m.filePath, kind: 'short', start: c.start, end: c.end });
      }
    }
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
    job.status = 'done'; job.finishedAt = Date.now();
    log('done', 100, '100% · Đã xong · ' + job.outputs.length + ' MP4 đã vào kho Bảo Trâm/Tiếp nhận, trạng thái Chờ duyệt.');
  } catch (e) {
    const rt = aievRuntime.get(job.id);
    job.status = rt && rt.cancelled ? 'cancelled' : 'error';
    job.error = e.message || String(e);
    job.statusText = (job.status === 'cancelled' ? '⏹ ' : '⚠️ ') + job.error;
    job.log.push({ at: new Date().toISOString(), stage: job.status, pct: job.pct, text: job.statusText });
    aievSaveJobs();
  } finally {
    aievRuntime.delete(job.id);
    aievPumpQueue();
  }
}
let aievRunning = 0;
function aievPumpQueue() {
  while (aievRunning < 2) {
    const next = aievJobs.find((j) => j.status === 'queued');
    if (!next) return;
    aievRunning++;
    runAievJob(next).finally(() => { aievRunning--; aievPumpQueue(); });
  }
}
function aievCreateJob(body) {
  const mediaIds = [...new Set((Array.isArray(body.mediaIds) && body.mediaIds.length ? body.mediaIds : [body.mediaId])
    .map((x) => String(x || '')).filter(Boolean))].slice(0, 10);
  const entries = mediaIds.map((id) => readMedia().find((x) => x.id === id)).filter(Boolean);
  const entry = entries[0];
  const baseOptions = aievNormOptions(body);
  const approxDur = Math.max(1, entries.reduce((a, e) => a + (Number(e.duration) || 10), 0));
  const selectedOption = body.selectedOption
    ? aievNormAiOption(body.selectedOption, 0, approxDur, baseOptions, []) : null;
  if (selectedOption && body.selectedOption.id) selectedOption.id = String(body.selectedOption.id).slice(0, 40);
  const mergedOptions = selectedOption ? { ...baseOptions, ...selectedOption.settings,
    // Quyền âm thanh chỉ do Huy bật ở giao diện, phương án AI không tự cấp quyền.
    allowAudioEdit: baseOptions.allowAudioEdit, sfx: baseOptions.sfx,
    karaoke: baseOptions.karaoke && selectedOption.settings.karaoke,
    aspect: baseOptions.aspect, quality: baseOptions.quality,
    autoTrim: baseOptions.autoTrim, adjust: baseOptions.adjust,
    transcriptText: baseOptions.transcriptText } : baseOptions;
  const preset0 = selectedOption
    ? AIEV_COLOR_PRESETS.find((x) => x.id === selectedOption.settings.colorPreset) : null;
  const job = { id: 'aiev-' + crypto.randomUUID(), mediaId: mediaIds[0] || '', mediaIds,
    sources: entries.map((e) => ({ mediaId: e.id, title: e.title || e.fileName || 'Video' })),
    title: entries.length > 1 ? 'Ghép ' + entries.length + ' video: ' + entries.map((e) => e.title || e.fileName || 'Video').join(' + ')
      : (entry ? (entry.title || entry.fileName || 'Video') : 'Video'),
    prompt: String(body.prompt || 'Tự edit đẹp, nhịp rõ, màu tươi, hiệu ứng nhẹ, giữ nhạc liền mạch').slice(0, 2000),
    options: mergedOptions, selectedOption, analysisId: String(body.analysisId || '').slice(0, 100),
    prePlan: selectedOption ? { summary: selectedOption.summary, hook: selectedOption.hook,
      keywords: selectedOption.keywords, colorPreset: selectedOption.settings.colorPreset,
      scenes: selectedOption.scenes, sfx: selectedOption.sfx, cuts: selectedOption.cuts } : null,
    status: 'queued', stage: 'queue', pct: 1,
    statusText: selectedOption ? 'Đã chọn phương án “' + selectedOption.title + '” — timeline/preview mở ngay, đang dựng…' : 'Đang chờ trong hàng đợi AIEV…',
    log: selectedOption ? [{ at: new Date().toISOString(), stage: 'option', pct: 1, text: 'Huy chọn: ' + selectedOption.title + ' · ' + selectedOption.audioNote }] : [],
    transcript: [], plan: selectedOption ? { summary: selectedOption.summary, hook: selectedOption.hook, keywords: selectedOption.keywords, skill: selectedOption.settings.skill } : null,
    scenes: selectedOption ? selectedOption.scenes : [],
    effects: [], sfx: selectedOption ? selectedOption.sfx : [],
    color: preset0 ? { preset: preset0.id, label: preset0.label, adjust: mergedOptions.adjust } : null,
    cuts: selectedOption ? selectedOption.cuts : [], outputs: [], mediaResultId: null,
    tokenCharged: Math.max(0, Number(body.analysisTokenCharged) || 0), director: 'Muse (AccGiaRe)', error: '',
    createdAt: Date.now(), startedAt: null, finishedAt: null, updatedAt: Date.now() };
  aievJobs.unshift(job); aievJobs = aievJobs.slice(0, 100); aievSaveJobs(); aievPumpQueue();
  return job;
}
setTimeout(aievPumpQueue, 1500);

/* ===== v1.7.46 OpenReel: TẤT CẢ phần AI dùng Muse AccGiaRe pool =====
   OpenReel (chat/agent/dịch/highlight/shorts/coach/shader/kịch bản giọng)
   gọi proxy OpenAI-compatible này; tạo ảnh/video (panel Generate cũ Kie)
   gọi createTask/recordInfo tương thích. Server chọn key ÍT token nhất
   trước (museFetchPooled/generateMuseMedia), hết chắc chắn chưa trừ mới
   chuyển key, timeout mơ hồ giữ Idempotency-Key cũ — không trừ trùng.
   Key thật không bao giờ xuống trình duyệt; chỉ nhận origin localhost. */
const openReelAiJobs = new Map();
function openReelAiOriginOk(req, res) {
  const origin = req.headers.origin || '';
  let ok = !origin;
  try { const u = new URL(origin); ok = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); } catch (_) { ok = !origin; }
  if (ok && origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, anthropic-version');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  return ok;
}
function openReelAiError(res, e) {
  const status = (e && e.httpStatus) || (e && e.code === 'NO_KEY' ? 401 : 502);
  return sendJson(res, status, { error: { message: (e && e.message) || 'Muse (AccGiaRe) chưa trả lời, bấm thử lại.',
    type: 'accgiare_error', code: (e && e.code) || 'ACC_ERROR' },
    needConfirmCost: !!(e && e.needConfirmCost), estimate: (e && e.estimate) || undefined });
}
function openReelAiPoolStatus() {
  const { keys } = musePoolFromCfg();
  const pub = publicMuseKeys(keys);
  return { ok: true, provider: 'Muse (AccGiaRe)', model: readSettings().muse.model || DEFAULT_MUSE_MODEL,
    keyCount: keys.length, totalBalanceB: museTotalBalanceB(keys),
    priorityKey: pub.find((k) => k.priority) ? { label: pub.find((k) => k.priority).label,
      last4: pub.find((k) => k.priority).last4, remainingB: pub.find((k) => k.priority).remainingB } : null,
    keys: pub.map((k) => ({ label: k.label, last4: k.last4, remainingB: k.remainingB,
      state: k.state, priority: k.priority, inUse: k.inUse, active: k.active })),
    audioLockedDefault: true,
    tts: { provider: 'Muse (AccGiaRe)', model: 'muse-tts', supported: true,
      defaultVoice: OPENREEL_TTS_DEFAULT_VOICE, femaleVoice: OPENREEL_TTS_FEMALE_VOICE,
      note: 'TTS tiếng Việt qua pool key đã lưu; chưa có đổi giọng/SFX ở AccGiaRe.',
      nov: { provider: 'Nov AI ElevenLabs', model: NOV_VOICE_MODEL, supported: !!novKey(),
        defaultVoice: 'nov:' + NOV_VOICE_DEFAULT, costPer1000Credit: NOV_VOICE_COST_PER_1000,
        balanceCredit: (readSettings().nov || {}).balanceCredit ?? null } },
    jobs: [...openReelAiJobs.values()].slice(-10).map((j) => ({ id: j.id, kind: j.kind,
      state: j.state, pct: j.pct, etaSec: j.etaSec, statusText: j.statusText })) };
}
const OPENREEL_TTS_DEFAULT_VOICE = 'avocado_v2:vd2_r8_rep5k_3497_v068_28k_g5k';
const OPENREEL_TTS_FEMALE_VOICE = 'avocado_v2:vd2_r82_rep500_0211_v068_28k_g5k';
const OPENREEL_TTS_CHOSEN_VOICES = [
  { voice_id: OPENREEL_TTS_DEFAULT_VOICE, name: 'Nam trầm đã chốt · tiếng Việt (mặc định)',
    category: 'Muse AccGiaRe', labels: { gender: 'Nam', accent: 'Tiếng Việt' } },
  { voice_id: OPENREEL_TTS_FEMALE_VOICE, name: 'Nữ thanh đã chốt · tiếng Việt',
    category: 'Muse AccGiaRe', labels: { gender: 'Nữ', accent: 'Tiếng Việt' } },
];
function normalizeOpenReelVoice(v) {
  if (!v || typeof v !== 'object') return null;
  const id = String(v.voice_id || v.voiceId || v.id || v.voice || '').trim();
  if (!id) return null;
  const labels = (v.labels && typeof v.labels === 'object') ? v.labels : {};
  const lang = String(v.language || v.locale || labels.language || labels.accent || '').trim();
  return { voice_id: id,
    name: String(v.name || v.label || v.display_name || id).slice(0, 160),
    category: String(v.category || 'Muse AccGiaRe').slice(0, 80),
    preview_url: typeof (v.preview_url || v.previewUrl) === 'string' ? (v.preview_url || v.previewUrl) : undefined,
    labels: { gender: String(labels.gender || v.gender || '').slice(0, 40),
      accent: String(labels.accent || lang || '').slice(0, 80) } };
}
async function openReelAiVoices() {
  let remote = [];
  let warning = '';
  try {
    const data = await museFetch('/audio/voices', { timeoutMs: 30000 });
    const raw = Array.isArray(data) ? data : (data.voices || data.data || data.items || []);
    remote = (Array.isArray(raw) ? raw : []).map(normalizeOpenReelVoice).filter(Boolean);
  } catch (e) { warning = e.message || String(e); }
  const byId = new Map(remote.map((v) => [v.voice_id, v]));
  const chosen = OPENREEL_TTS_CHOSEN_VOICES.map((v) => ({ ...v, ...(byId.get(v.voice_id) || {}),
    name: v.name, category: 'Muse AccGiaRe', labels: v.labels }));
  const rest = remote.filter((v) => !OPENREEL_TTS_CHOSEN_VOICES.some((c) => c.voice_id === v.voice_id));
  // Giọng Việt/đã chốt lên trước; danh sách provider giữ nguyên phía sau.
  rest.sort((a, b) => {
    const score = (v) => /vi|viet|tiếng việt/i.test(JSON.stringify(v)) ? 0 : 1;
    return score(a) - score(b) || a.name.localeCompare(b.name);
  });
  const novVoices = NOV_VOICE_IDS.map((id, i) => ({ voice_id: 'nov:' + id,
    name: 'Nov ElevenLabs · Giọng ' + String(i + 1).padStart(2, '0') + ' (' + id + ')' + (i === 0 ? ' · mặc định Nov' : ''),
    category: 'Nov AI ElevenLabs · 40 Credit/1.000 ký tự', labels: { gender: '', accent: 'Tiếng Việt (vi)' } }));
  return { provider: 'Muse (AccGiaRe)', model: 'muse-tts', defaultVoice: OPENREEL_TTS_DEFAULT_VOICE,
    voices: [...chosen, ...novVoices, ...rest], warning: warning || undefined,
    note: 'Pool key AccGiaRe đã lưu, ưu tiên key ít token nhất trước. Chưa có đổi giọng/SFX ở AccGiaRe.' };
}
async function openReelAiSpeech(body) {
  const text = String((body && (body.input || body.text)) || '').trim();
  if (!text) { const e = new Error('Chưa có chữ để tạo giọng đọc.'); e.httpStatus = 400; throw e; }
  if (text.length > 5000) { const e = new Error('Text to Speech tối đa 5000 ký tự mỗi lượt trong OpenReel.'); e.httpStatus = 400; throw e; }
  const voice = String((body && body.voice) || OPENREEL_TTS_DEFAULT_VOICE).trim() || OPENREEL_TTS_DEFAULT_VOICE;
  const useNov = (body && (body.provider === 'nov' || body.model === NOV_VOICE_MODEL)) || voice.startsWith('nov:');
  const id = 'vpai-tts-' + crypto.randomUUID();
  const estSec = Math.max(8, Math.min(90, Math.round(text.length / 45)));
  const job = { id, kind: 'speech', state: 'waiting', pct: 3, etaSec: estSec, startedAt: Date.now(),
    statusText: useNov ? 'Đang tạo giọng Nov ElevenLabs…' : 'Đang tạo giọng Muse TTS (AccGiaRe, key ít token nhất trước)…', resultUrl: null, error: null };
  openReelAiJobs.set(id, job);
  const tick = setInterval(() => {
    if (job.state !== 'waiting') { clearInterval(tick); return; }
    const el = (Date.now() - job.startedAt) / 1000;
    job.pct = Math.max(job.pct, Math.min(95, Math.round(3 + 92 * el / estSec)));
    job.etaSec = Math.max(2, Math.round(estSec - el));
  }, 1000);
  try {
    if (useNov) {
      const out = await generateNovVoice({ ...body, input: text, voice }, job);
      job.state = 'success'; job.pct = 100; job.etaSec = 0;
      job.statusText = '100% · Đã xong · giọng Nov ElevenLabs sẵn sàng (đã lưu ket-qua/' + out.filePath + ').';
      job.resultUrl = '/ket-qua/' + out.filePath;
      return { ...out, job };
    }
    const payload = { model: 'muse-tts', input: text, voice, response_format: 'mp3' };
    const idem = 'vpai-openreel-tts-' + crypto.createHash('sha256')
      .update(JSON.stringify(payload)).digest('hex').slice(0, 40);
    const out = await museFetch('/audio/speech', { method: 'POST', body: payload, raw: true,
      headers: { 'Idempotency-Key': idem }, timeoutMs: 180000, fallbackTimeoutMs: 120000 });
    let buf = out && out._buffer;
    let contentType = (out && out._contentType) || 'audio/mpeg';
    if (!buf || !buf.length) throw new Error('Muse AccGiaRe TTS không trả file giọng đọc.');
    // Một số bản provider trả JSON chứa url/base64 thay vì binary.
    if (/json/i.test(contentType) || buf.slice(0, 1).toString() === '{') {
      try {
        const j = JSON.parse(buf.toString('utf8'));
        const b64 = j.audio_base64 || j.base64 || j.data;
        const url = j.url || j.audio_url || (j.data && j.data.url);
        if (typeof b64 === 'string' && b64.length > 100) { buf = Buffer.from(b64, 'base64'); contentType = 'audio/mpeg'; }
        else if (typeof url === 'string' && /^https?:\/\//.test(url)) {
          const r = await fetch(url);
          if (!r.ok) throw new Error('Tải file giọng AccGiaRe lỗi HTTP ' + r.status);
          buf = Buffer.from(await r.arrayBuffer()); contentType = r.headers.get('content-type') || 'audio/mpeg';
        } else throw new Error((j.error && (j.error.message || j.error.code)) || j.message || 'AccGiaRe TTS trả JSON không có file giọng.');
      } catch (e) {
        if (/AccGiaRe|Tải file/.test(e.message || '')) throw e;
        throw new Error('Muse AccGiaRe TTS trả dữ liệu giọng không đọc được.');
      }
    }
    job.state = 'success'; job.pct = 100; job.etaSec = 0;
    job.statusText = '100% · Đã xong · giọng Muse TTS (AccGiaRe) sẵn sàng.';
    return { buffer: buf, contentType: /audio/i.test(contentType) ? contentType : 'audio/mpeg', provider: 'Muse AccGiaRe', model: 'muse-tts', job };
  } catch (e) {
    job.state = 'fail'; job.error = e.message || String(e); job.statusText = '⚠️ ' + job.error;
    throw e;
  } finally { clearInterval(tick); }
}
async function openReelAiChat(body) {
  const settings = readSettings().muse;
  const messages = Array.isArray(body.messages) ? body.messages.slice(-200) : [];
  if (!messages.length) { const e = new Error('Chưa có nội dung gửi AI.'); e.httpStatus = 400; throw e; }
  const guard = 'Bạn là AI trong OpenReel của Văn Phòng AI (Muse AccGiaRe). Trả lời tiếng Việt khi người dùng dùng tiếng Việt. ' +
    'QUY TẮC ÂM THANH: giữ nguyên nhạc/giọng/SFX gốc, không thêm/cắt/lệch/đổi âm lượng âm thanh, trừ khi người dùng cho phép rõ ràng trong yêu cầu này.';
  const out = { model: settings.model || DEFAULT_MUSE_MODEL,
    messages: [{ role: 'system', content: guard }, ...messages],
    temperature: Number.isFinite(body.temperature) ? body.temperature : 0.7 };
  if (Array.isArray(body.tools) && body.tools.length) out.tools = body.tools;
  if (body.tool_choice) out.tool_choice = body.tool_choice;
  const maxTok = Number(body.max_tokens || body.max_completion_tokens);
  if (Number.isFinite(maxTok) && maxTok > 0) out.max_tokens = Math.min(8192, Math.round(maxTok));
  const idem = 'vpai-openreel-' + crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 40);
  const data = await museFetch('/chat/completions', { method: 'POST', body: out,
    headers: { 'Idempotency-Key': idem }, timeoutMs: 180000, fallbackTimeoutMs: 120000 });
  const clean = { ...data }; delete clean._billing; delete clean._keyId;
  return clean;
}
function openReelAiCreateMedia(body) {
  const input = (body && body.input) || {};
  const model = String((body && body.model) || '');
  const kind = /video|kling/i.test(model) ? 'video' : 'image';
  const prompt = String(input.prompt || body.prompt || '').trim();
  if (!prompt) { const e = new Error('Chưa có mô tả để AI tạo ' + (kind === 'video' ? 'video' : 'ảnh') + '.'); e.httpStatus = 400; throw e; }
  const id = 'vpai-' + crypto.randomUUID();
  const estSec = kind === 'video' ? 120 : 45;
  const job = { id, kind, state: 'waiting', pct: 3, etaSec: estSec, startedAt: Date.now(),
    statusText: 'Đang gửi AccGiaRe (key ít token nhất trước)…', resultUrl: null, error: null };
  openReelAiJobs.set(id, job);
  const tick = setInterval(() => {
    if (job.state !== 'waiting') { clearInterval(tick); return; }
    const el = (Date.now() - job.startedAt) / 1000;
    job.pct = Math.max(job.pct, Math.min(95, Math.round(3 + 92 * el / estSec)));
    job.etaSec = Math.max(3, Math.round(estSec - el));
  }, 1000);
  (async () => {
    try {
      const soundOff = input.sound === false;
      const task = { id, kind, origin: 'api-storyboard-segment',
        note: prompt + (kind === 'video' && soundOff ? '\nKhông thêm nhạc/giọng/SFX; giữ im lặng để không đổi âm thanh gốc khi ghép.' : ''),
        duration: Number(input.duration) || 5,
        aspect: ['9:16', '16:9', '1:1'].includes(input.aspect_ratio) ? input.aspect_ratio : '9:16' };
      const out = await generateMuseMedia(task, { onStatus: (st, extra) => {
        job.statusText = st === 'submitted' ? 'AccGiaRe đã nhận, đang tạo…' :
          st === 'submitting' ? 'Đang gửi AccGiaRe (key ít token nhất trước)…' : 'Đang chờ AccGiaRe tạo xong…';
        if (extra && extra.providerKeyLabel) job.keyLabel = extra.providerKeyLabel;
      } });
      // Tải kết quả về máy để OpenReel nạp same-origin, không phụ thuộc CORS host ngoài.
      const resp = await fetch(out.url);
      if (!resp.ok) throw new Error('Tải file kết quả AccGiaRe lỗi HTTP ' + resp.status);
      const buf = Buffer.from(await resp.arrayBuffer());
      const ext = kind === 'video' ? '.mp4' : '.png';
      const dir = path.join(RESULTS_DIR, 'openreel-ai');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id + ext), buf);
      job.resultUrl = 'http://localhost:' + (PORT) + '/api/openreel-ai/media/' + id + ext;
      job.state = 'success'; job.pct = 100; job.etaSec = 0;
      job.statusText = '100% · Đã xong · file AI AccGiaRe sẵn sàng trong OpenReel.';
    } catch (e) {
      job.state = 'fail'; job.error = e.message || String(e); job.statusText = '⚠️ ' + job.error;
    } finally { clearInterval(tick); }
  })();
  return job;
}
function openReelAiRecord(job) {
  return { code: 200, msg: 'success', data: { taskId: job.id, state: job.state,
    progress: job.pct, pct: job.pct, etaSec: job.etaSec, statusText: job.statusText,
    failMsg: job.error || '',
    resultJson: job.resultUrl ? JSON.stringify({ resultUrls: [job.resultUrl] }) : '' } };
}


/* ===== v1.7.48 Trình duyệt web máy tính Giám đốc =====
   Proxy local để mở web thật trong cửa sổ app (nhiều trang chặn iframe
   trực tiếp bằng X-Frame-Options). An toàn:
   - Chỉ http/https công khai; chặn localhost/IP nội bộ (chống SSRF vào
     mạng nhà/máy Huy), chặn URL chứa mật khẩu.
   - Không chuyển cookie của app ra ngoài, không nhận Set-Cookie của
     trang về origin app (đăng nhập thì dùng nút Mở bằng Cốc Cốc thật).
   - Trang chạy trong iframe sandbox + CSP sandbox (origin mờ), script
     của trang không đọc được localStorage/API/key của Văn Phòng AI. */
const dnsPromises = require('dns').promises;
const netModule = require('net');
function browserIpPrivate(ip) {
  const s = String(ip || '').toLowerCase();
  if (s.startsWith('::ffff:')) return browserIpPrivate(s.slice(7));
  if (netModule.isIPv4(s)) {
    const p = s.split('.').map(Number);
    // Chỉ chặn dải LAN/local thật; 100.64/198.18 là CGNAT/proxy của nhà mạng.
    return p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 240 ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168);
  }
  return s === '::1' || s === '::' || s.startsWith('fe8') || s.startsWith('fe9') ||
    s.startsWith('fea') || s.startsWith('feb') || s.startsWith('fc') || s.startsWith('fd') ||
    s.startsWith('ff') || s.startsWith('2001:db8');
}
async function browserValidateUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (_) { throw new Error('Địa chỉ web không hợp lệ.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Chỉ mở địa chỉ http/https.');
  if (u.username || u.password) throw new Error('Không mở địa chỉ chứa tên đăng nhập/mật khẩu trong trình duyệt app.');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (process.env.VPAI_BROWSER_ALLOW_PRIVATE === '1') return u;
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.home')) {
    throw new Error('Trình duyệt app không mở địa chỉ nội bộ/localhost để an toàn cho máy và mạng nhà.');
  }
  if (netModule.isIP(host)) {
    if (browserIpPrivate(host)) throw new Error('Trình duyệt app không mở IP nội bộ để an toàn cho máy và mạng nhà.');
    return u;
  }
  let addrs = [];
  try { addrs = await dnsPromises.lookup(host, { all: true }); } catch (_) {
    throw new Error('Không tìm thấy trang ' + host + ' (kiểm tra mạng hoặc địa chỉ).');
  }
  if (!addrs.length || addrs.some((a) => browserIpPrivate(a.address))) {
    throw new Error('Trang này trỏ về địa chỉ nội bộ nên app chặn để an toàn.');
  }
  return u;
}
function browserProxyUrl(abs) {
  return '/api/browser-proxy?url=' + encodeURIComponent(abs);
}
function browserResolve(raw, base) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('#') || /^(javascript|mailto|tel|sms|data|blob|about):/i.test(s)) return null;
  try {
    const u = new URL(s, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.href;
  } catch (_) { return null; }
}
function browserRewriteCss(css, base) {
  return String(css || '')
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, ref) => {
      const abs = browserResolve(ref, base);
      return abs ? 'url("' + browserProxyUrl(abs) + '")' : m;
    })
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, ref) => {
      const abs = browserResolve(ref, base);
      return abs ? '@import "' + browserProxyUrl(abs) + '"' : m;
    });
}
const browserCookieJar = new Map(); // phiên trình duyệt app, chỉ RAM, không lưu key/login bền
function browserCookieHeader(url) {
  const host = url.hostname.toLowerCase(); const out = [];
  for (const c of browserCookieJar.values()) {
    if (c.expires && c.expires < Date.now()) continue;
    const domainOk = host === c.domain || host.endsWith('.' + c.domain);
    const pathOk = url.pathname.startsWith(c.path || '/');
    if (domainOk && pathOk && (!c.secure || url.protocol === 'https:')) out.push(c.name + '=' + c.value);
  }
  if (/(^|\.)youtube\.com$|(^|\.)google\.com$/.test(host) && !out.some((x) => x.startsWith('PREF='))) {
    out.push('PREF=hl=vi&gl=VN'); out.push('SOCS=CAISAiAD'); out.push('CONSENT=YES+cb.20240101-00-p0.vi+FX+1');
  }
  return out.join('; ');
}
function browserStoreCookies(url, headers) {
  let list = [];
  try { list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []; } catch (_) {}
  if (!list.length) { const one = headers.get('set-cookie'); if (one) list = [one]; }
  for (const raw of list) {
    const parts = String(raw).split(';').map((x) => x.trim());
    const eq = parts[0].indexOf('='); if (eq <= 0) continue;
    const name = parts[0].slice(0, eq); const value = parts[0].slice(eq + 1);
    let domain = url.hostname.toLowerCase(); let pathv = '/'; let secure = false; let expires = 0;
    for (const part of parts.slice(1)) {
      const i = part.indexOf('='); const k = (i < 0 ? part : part.slice(0, i)).toLowerCase();
      const v = i < 0 ? '' : part.slice(i + 1);
      if (k === 'domain' && v) domain = v.replace(/^\./, '').toLowerCase();
      else if (k === 'path' && v) pathv = v;
      else if (k === 'secure') secure = true;
      else if (k === 'expires') expires = Date.parse(v) || 0;
      else if (k === 'max-age') expires = Date.now() + Number(v) * 1000;
    }
    // Không nhận cookie domain không liên quan trang đang mở.
    const host = url.hostname.toLowerCase();
    if (!(host === domain || host.endsWith('.' + domain))) continue;
    const key = domain + '|' + pathv + '|' + name;
    if (!value || (expires && expires < Date.now())) browserCookieJar.delete(key);
    else browserCookieJar.set(key, { name, value, domain, path: pathv, secure, expires });
  }
}
function browserInjectScript(finalUrl) {
  return '<script>(function(){var TARGET=' + JSON.stringify(finalUrl) + ';' +
  'function unwrap(x){if(x.origin===location.origin&&x.pathname==="/api/browser-proxy"){var p=new URLSearchParams(x.search).get("url");if(p)return new URL(p);}return x;}' +
  'function px(u){try{if(typeof u==="string"&&u.indexOf("/api/browser-proxy?")===0)return u;' +
  'var x=unwrap(new URL(u,TARGET));if(x.protocol!=="http:"&&x.protocol!=="https:")return u;' +
  'return "/api/browser-proxy?url="+encodeURIComponent(x.href);}catch(e){return u;}}' +
  'function nav(u){try{var x=unwrap(new URL(u,TARGET));' +
  'parent.postMessage({type:"vpai-browser-nav",url:x.href},"*");}catch(e){}}' +
  'window.__vpaiBrowserExternal=function(u){try{var x=unwrap(new URL(u||TARGET,TARGET));' +
  'parent.postMessage({type:"vpai-browser-external",url:x.href},"*");}catch(e){}};' +
  'function ready(){try{parent.postMessage({type:"vpai-browser-ready",url:TARGET,title:document.title||""},"*");}catch(e){}}' +
  'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",ready);else ready();' +
  'window.addEventListener("load",ready);setTimeout(ready,2500);' +
  'document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");' +
  'if(!a)return;var h=a.getAttribute("href");if(!h||h.charAt(0)==="#"||/^(javascript|mailto|tel):/i.test(h))return;' +
  'e.preventDefault();nav(h);},true);' +
  'document.addEventListener("submit",function(e){var f=e.target;' +
  'if(!f||(f.method||"get").toLowerCase()!=="get")return;e.preventDefault();' +
  'var x=unwrap(new URL(f.getAttribute("action")||TARGET,TARGET));' +
  'x.search=new URLSearchParams(new FormData(f)).toString();nav(x.href);},true);' +
  'var of=window.fetch;if(of){window.fetch=function(i,o){try{' +
  'if(typeof i==="string"||i instanceof URL)i=px(String(i));else if(i&&i.url)i=new Request(px(i.url),i);}catch(e){}' +
  'return of.call(this,i,o);};}' +
  'var xo=XMLHttpRequest.prototype.open;' +
  'XMLHttpRequest.prototype.open=function(m,u){try{arguments[1]=px(u);}catch(e){}' +
  'return xo.apply(this,arguments);};' +
  'window.open=function(u){if(u)nav(u);return null;};' +
  '})();<\\/script>';
}
function browserRewriteHtml(html, finalUrl) {
  let out = String(html || '');
  let base = finalUrl;
  const baseMatch = out.match(/<base\b[^>]*\bhref\s*=\s*(['"])([^'"]+)\1[^>]*>/i);
  if (baseMatch) {
    const resolved = browserResolve(baseMatch[2], finalUrl);
    if (resolved) base = resolved;
    out = out.replace(baseMatch[0], '');
  }
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*(['"])content-security-policy\1[^>]*>/gi, '');
  out = out.replace(/\sintegrity\s*=\s*(['"])[^'"]*\1/gi, '');
  out = out.replace(/\b(href|src|action|poster)\s*=\s*(['"])([^'"]*)\2/gi, (m, attr, q, ref) => {
    const abs = browserResolve(ref, base);
    return abs ? attr + '=' + q + browserProxyUrl(abs) + q : m;
  });
  out = out.replace(/\bsrcset\s*=\s*(['"])([^'"]*)\1/gi, (m, q, val) => {
    if (/data:/i.test(val)) return m;
    const rewritten = val.split(',').map((part) => {
      const bits = part.trim().split(/\s+/);
      const abs = bits[0] && browserResolve(bits[0], base);
      if (abs) bits[0] = browserProxyUrl(abs);
      return bits.join(' ');
    }).join(', ');
    return 'srcset=' + q + rewritten + q;
  });
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi,
    (m, attrs, css) => '<style' + attrs + '>' + browserRewriteCss(css, base) + '</style>');
  out = out.replace(/\bstyle\s*=\s*(['"])([^'"]*url\([^'"]*)\1/gi,
    (m, q, css) => 'style=' + q + browserRewriteCss(css, base) + q);
  const inject = browserInjectScript(finalUrl);
  if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, inject + '</body>');
  else out += inject;
  return out;
}
function browserEsc(s) {
  return String(s || '').replace(/[&<>\"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function browserYoutubeId(url) {
  const host = url.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (host === 'youtu.be') return url.pathname.split('/').filter(Boolean)[0] || '';
  if (!/(^|\.)youtube\.com$|(^|\.)youtube-nocookie\.com$/.test(host)) return null;
  if (url.pathname === '/watch') return url.searchParams.get('v') || '';
  const m = url.pathname.match(/^\/(shorts|live|embed)\/([^/?#]+)/);
  return m ? m[2] : '';
}
function browserYoutubeData(html) {
  const marker = 'var ytInitialData = ';
  const at = String(html || '').indexOf(marker);
  if (at < 0) return null;
  let i = at + marker.length;
  while (/\s/.test(html[i] || '')) i++;
  if (html[i] !== '{') return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < html.length; j++) {
    const ch = html[j];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try { return JSON.parse(html.slice(i, j + 1)); } catch (_) { return null; }
    }
  }
  return null;
}
function browserYoutubeVideos(data) {
  const out = []; const seen = new Set();
  const textOf = (v) => {
    if (!v) return '';
    if (typeof v.simpleText === 'string') return v.simpleText;
    if (Array.isArray(v.runs)) return v.runs.map((r) => r.text || '').join('');
    return '';
  };
  const walk = (node) => {
    if (!node || typeof node !== 'object' || out.length >= 60) return;
    const r = node.videoRenderer || node.compactVideoRenderer || node.reelItemRenderer || node.gridVideoRenderer;
    if (r && r.videoId && !seen.has(r.videoId)) {
      seen.add(r.videoId);
      const thumbs = r.thumbnail && Array.isArray(r.thumbnail.thumbnails) ? r.thumbnail.thumbnails : [];
      out.push({ id: r.videoId, title: textOf(r.title) || textOf(r.headline) || 'Video YouTube',
        channel: textOf(r.ownerText) || textOf(r.shortBylineText) || textOf(r.longBylineText),
        views: textOf(r.viewCountText) || textOf(r.shortViewCountText),
        duration: textOf(r.lengthText),
        thumb: (thumbs[thumbs.length - 1] || {}).url || ('https://i.ytimg.com/vi/' + r.videoId + '/hqdefault.jpg') });
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(data);
  return out;
}
function browserYoutubeRegexVideos(html) {
  const out = []; const seen = new Set(); const text = String(html || '');
  const re = /"videoId":"([\w-]{11})"[\s\S]{0,600}?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text)) && out.length < 60) {
    if (seen.has(m[1])) continue; seen.add(m[1]);
    let title = m[2]; try { title = JSON.parse('"' + m[2] + '"'); } catch (_) {}
    out.push({ id: m[1], title, channel: '', views: '', duration: '',
      thumb: 'https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg' });
  }
  if (!out.length) {
    const re2 = /\/watch\?v=([\w-]{11})/g;
    while ((m = re2.exec(text)) && out.length < 60) {
      if (seen.has(m[1])) continue; seen.add(m[1]);
      out.push({ id: m[1], title: 'Video YouTube', channel: '', views: '', duration: '',
        thumb: 'https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg' });
    }
  }
  return out;
}
async function browserYoutubeInnertube(html, query) {
  const keyM = String(html || '').match(/"INNERTUBE_API_KEY":"([^"]+)"/);
  const key = keyM ? keyM[1] : 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
  const visM = String(html || '').match(/"VISITOR_DATA":"([^"]+)"/);
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const resp = await fetch('https://www.youtube.com/youtubei/v1/search?key=' + encodeURIComponent(key) + '&prettyPrint=false', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'User-Agent': PUBLIC_UA,
        'Accept-Language': 'vi-VN,vi;q=0.9', 'Cookie': 'PREF=hl=vi&gl=VN; SOCS=CAISAiAD; CONSENT=YES+cb.20240101-00-p0.vi+FX+1',
        ...(visM ? { 'X-Goog-Visitor-Id': visM[1] } : {}) },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'vi', gl: 'VN' } },
        query: query || 'video thịnh hành Việt Nam' }) });
    if (!resp.ok) return [];
    const data = await resp.json();
    return browserYoutubeVideos(data);
  } catch (_) { return []; } finally { clearTimeout(timer); }
}
function browserYoutubePage(html, current, upstreamStatus, extraVideos) {
  const id = browserYoutubeId(current);
  if (id === null) return null;
  const data = browserYoutubeData(html);
  let videos = browserYoutubeVideos(data);
  if (!videos.length) videos = browserYoutubeRegexVideos(html);
  if (!videos.length && Array.isArray(extraVideos)) videos = extraVideos;
  videos = videos.filter((v) => v.id !== id);
  const query = current.searchParams.get('search_query') || '';
  const watchTitle = (() => {
    const m = String(html || '').match(/<title>([^<]+)<\/title>/i);
    return m ? m[1].replace(/\s*-\s*YouTube\s*$/i, '') : 'YouTube';
  })();
  const card = (v) => '<a class="card" href="https://www.youtube.com/watch?v=' + encodeURIComponent(v.id) + '">' +
    '<span class="thumb"><img loading="lazy" src="' + browserEsc(browserProxyUrl(v.thumb)) + '" alt="">' +
    (v.duration ? '<b>' + browserEsc(v.duration) + '</b>' : '') + '</span>' +
    '<strong>' + browserEsc(v.title) + '</strong>' +
    '<small>' + browserEsc([v.channel, v.views].filter(Boolean).join(' · ')) + '</small></a>';
  const blocked = !id && !videos.length;
  const body = '<!doctype html><html lang="vi"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    browserEsc(id ? watchTitle : (query ? 'Tìm: ' + query : 'YouTube')) + '</title>' +
    '<style>body{margin:0;font-family:system-ui,sans-serif;background:#0f0f0f;color:#f1f1f1}' +
    'header{position:sticky;top:0;z-index:3;display:flex;gap:14px;align-items:center;padding:12px 18px;background:#0f0f0fee;border-bottom:1px solid #272727}' +
    '.logo{font-size:22px;font-weight:850;white-space:nowrap}.logo i{font-style:normal;background:#f03;color:#fff;border-radius:7px;padding:1px 7px;margin-right:5px}' +
    'form{flex:1;display:flex;max-width:760px}input{flex:1;min-width:0;background:#121212;color:#fff;border:1px solid #303030;border-radius:999px 0 0 999px;padding:11px 16px;font:inherit}' +
    'button{background:#222;color:#fff;border:1px solid #303030;border-radius:0 999px 999px 0;padding:0 20px;font:inherit;cursor:pointer}' +
    '.external{border-radius:999px;background:#fff;color:#111;font-weight:750;padding:10px 14px;white-space:nowrap}' +
    'main{padding:18px}.player{max-width:1180px;margin:0 auto 22px;aspect-ratio:16/9;background:#000;border-radius:14px;overflow:hidden}' +
    '.player iframe{width:100%;height:100%;border:0}h1{max-width:1180px;margin:0 auto 18px;font-size:22px}' +
    '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:22px 16px;max-width:1600px;margin:auto}' +
    '.card{color:inherit;text-decoration:none;display:grid;gap:7px}.thumb{position:relative;display:block;aspect-ratio:16/9;background:#222;border-radius:12px;overflow:hidden}' +
    '.thumb img{width:100%;height:100%;object-fit:cover}.thumb b{position:absolute;right:7px;bottom:7px;background:#000c;border-radius:5px;padding:2px 6px;font-size:12px}' +
    '.card strong{line-height:1.35}.card small{color:#aaa}.notice{max-width:760px;margin:8vh auto;background:#1f1f1f;border:1px solid #333;border-radius:18px;padding:28px;line-height:1.6}' +
    '.notice button{border-radius:999px;background:#fff;color:#111;font-weight:800;padding:12px 18px}</style>' +
    '<header><a class="logo" href="https://www.youtube.com/" style="color:inherit;text-decoration:none"><i>▶</i>YouTube</a>' +
    '<form id="yt-search"><input id="yt-q" value="' + browserEsc(query) + '" placeholder="Tìm kiếm trên YouTube">' +
    '<button type="submit">Tìm</button></form>' +
    '<button class="external" type="button" onclick="window.__vpaiBrowserExternal&&window.__vpaiBrowserExternal()">Cốc Cốc thật ↗</button></header><main>' +
    (id ? '<div class="player"><iframe src="https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) +
      '?autoplay=1&rel=0&playsinline=1" title="YouTube" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe></div>' +
      '<h1>' + browserEsc(watchTitle) + '</h1>' : '') +
    (blocked
      ? '<section class="notice"><h1>YouTube đang chặn bản nhúng trong app</h1>' +
        '<p>App đã thử mở thật kiểu Cốc Cốc nhưng YouTube trả trạng thái ' + upstreamStatus +
        ' hoặc không đưa danh sách video (thường do cần đăng nhập/xác minh). Không để khung xám nữa.</p>' +
        '<p>Bấm <b>Cốc Cốc thật ↗</b> ở góc trên để mở đúng trang này bằng trình duyệt trên máy Huy; đăng nhập, bình luận và tải lên cũng dùng Cốc Cốc thật cho an toàn.</p>' +
        '<button type="button" onclick="window.__vpaiBrowserExternal&&window.__vpaiBrowserExternal()">Mở YouTube bằng Cốc Cốc thật ↗</button></section>'
      : '<div class="grid">' + videos.map(card).join('') + '</div>') +
    '</main><script>document.getElementById("yt-search").addEventListener("submit",function(e){e.preventDefault();' +
    'var q=document.getElementById("yt-q").value.trim();if(q)parent.postMessage({type:"vpai-browser-nav",' +
    'url:"https://www.youtube.com/results?search_query="+encodeURIComponent(q)},"*");});<\/script>' +
    browserInjectScript(current.href) + '</body></html>';
  return body;
}
function browserErrorPage(res, status, message, target) {
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const body = '<!doctype html><html lang="vi"><meta charset="utf-8">' +
    '<title>Không mở được trang</title>' +
    '<body style="font-family:system-ui,sans-serif;background:#fff8ec;color:#17332b;' +
    'display:grid;place-items:center;min-height:92vh;margin:0;padding:24px">' +
    '<main style="max-width:560px;background:#fff;border:1px solid #e5d9bd;border-radius:18px;' +
    'padding:28px;box-shadow:0 14px 40px rgba(23,51,43,.14)">' +
    '<div style="font-size:44px">🌐</div><h1 style="font-size:22px">Không mở được trang này</h1>' +
    '<p>' + esc(message) + '</p>' +
    (target ? '<p style="word-break:break-all;color:#5b6b62">' + esc(target) + '</p>' : '') +
    '<p>Trang cần đăng nhập hoặc chặn nhúng thì bấm nút dưới đây để mở đúng trang bằng trình duyệt thật trên máy Huy.</p>' +
    '<button type="button" onclick="parent.postMessage({type:\'vpai-browser-external\',url:' + JSON.stringify(target || '') + '},\'*\')" ' +
    'style="background:#0e7c6b;color:#fff;border:0;border-radius:999px;padding:12px 18px;font:inherit;font-weight:800;cursor:pointer">Mở bằng Cốc Cốc thật ↗</button></main></body></html>';
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" });
  res.end(body);
}
async function handleBrowserProxy(req, res, url) {
  const targetRaw = url.searchParams.get('url') || '';
  const wantsHtml = /text\/html/.test(String(req.headers.accept || '')) ||
    String(req.headers['sec-fetch-dest'] || '') === 'iframe';
  let bodyBuf = null;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    bodyBuf = await new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size > 10 * 1024 * 1024) { req.destroy(); reject(new Error('Dữ liệu gửi quá lớn.')); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  let current = await browserValidateUrl(targetRaw);
  let upstream = null;
  for (let hop = 0; hop <= 5; hop++) {
    const headers = {
      'User-Agent': PUBLIC_UA,
      'Accept': req.headers.accept || '*/*',
      'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
    };
    if (req.headers.range) headers.Range = req.headers.range;
    const cookie = browserCookieHeader(current);
    if (cookie) headers.Cookie = cookie;
    headers['Sec-Fetch-Dest'] = wantsHtml ? 'document' : 'empty';
    headers['Sec-Fetch-Mode'] = wantsHtml ? 'navigate' : 'cors';
    headers['Sec-Fetch-Site'] = 'none';
    headers['Upgrade-Insecure-Requests'] = '1';
    if (bodyBuf && hop === 0) {
      if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    }
    const ref = String(req.headers.referer || '');
    const refMatch = ref.match(/[?&]url=([^&]+)/);
    if (refMatch) { try { headers.Referer = decodeURIComponent(refMatch[1]); } catch (_) {} }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      upstream = await fetch(current.href, {
        method: hop === 0 ? req.method : 'GET',
        headers, redirect: 'manual', signal: ctrl.signal,
        body: hop === 0 && bodyBuf && bodyBuf.length ? bodyBuf : undefined,
      });
    } catch (e) {
      clearTimeout(timer);
      throw new Error(e && e.name === 'AbortError'
        ? 'Trang ' + current.hostname + ' phản hồi quá lâu (30 giây).'
        : 'Không kết nối được tới ' + current.hostname + '.');
    }
    clearTimeout(timer);
    browserStoreCookies(current, upstream.headers);
    if ([301, 302, 303, 307, 308].includes(upstream.status) && upstream.headers.get('location')) {
      const next = new URL(upstream.headers.get('location'), current.href);
      try { await upstream.body?.cancel(); } catch (_) {}
      current = await browserValidateUrl(next.href);
      upstream = null;
      continue;
    }
    break;
  }
  if (!upstream) throw new Error('Trang chuyển hướng quá nhiều lần.');
  const ctype = String(upstream.headers.get('content-type') || 'application/octet-stream');
  const outHeaders = {
    'Content-Type': ctype,
    'Cache-Control': 'private, max-age=60',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-popups allow-modals; " +
      "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; img-src * data: blob:; " +
      "media-src * data: blob:; font-src * data:; connect-src * data: blob:; frame-src *; " +
      "object-src 'none'; form-action *",
  };
  if (/text\/html/i.test(ctype) || /text\/css/i.test(ctype)) {
    const text = await upstream.text();
    if (text.length > 12 * 1024 * 1024) throw new Error('Trang quá lớn để mở trong app.');
    let youtubeHtml = text;
    if (/text\/html/i.test(ctype) && browserYoutubeId(current) === '' && current.pathname === '/' &&
        !browserYoutubeVideos(browserYoutubeData(text)).length) {
      // Trang chủ YouTube đôi khi chỉ trả khung chờ JS/consent (khung xám).
      // Lấy lưới video thịnh hành qua trang kết quả để mở thật trong app.
      try {
        const trendUrl = new URL('https://www.youtube.com/results?search_query=' +
          encodeURIComponent('video thịnh hành Việt Nam'));
        const trendResp = await fetch(trendUrl.href, { headers: {
          'User-Agent': PUBLIC_UA, 'Accept': 'text/html',
          'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
          ...(browserCookieHeader(trendUrl) ? { Cookie: browserCookieHeader(trendUrl) } : {}) } });
        browserStoreCookies(trendUrl, trendResp.headers);
        const trendText = await trendResp.text();
        if (browserYoutubeVideos(browserYoutubeData(trendText)).length) youtubeHtml = trendText;
      } catch (_) {}
    }
    let ytExtra = null;
    if (/text\/html/i.test(ctype) && browserYoutubeId(current) === '' &&
        !browserYoutubeVideos(browserYoutubeData(youtubeHtml)).length &&
        !browserYoutubeRegexVideos(youtubeHtml).length) {
      ytExtra = await browserYoutubeInnertube(youtubeHtml,
        current.searchParams.get('search_query') || 'video thịnh hành Việt Nam');
    }
    const youtube = /text\/html/i.test(ctype) ? browserYoutubePage(youtubeHtml, current, upstream.status, ytExtra) : null;
    if (youtube) {
      outHeaders['Cache-Control'] = 'no-store';
      res.writeHead(200, outHeaders);
      return res.end(youtube);
    }
    if (wantsHtml && (upstream.status >= 400 ||
        /captcha|unusual traffic|are you a robot|verify you are human/i.test(text.slice(0, 200000)))) {
      return browserErrorPage(res, 200,
        'Trang ' + current.hostname + ' đang chặn bản nhúng trong app (HTTP ' + upstream.status +
        '), thường do cần đăng nhập/xác minh. App không để khung xám.',
        current.href);
    }
    const rewritten = /text\/css/i.test(ctype)
      ? browserRewriteCss(text, current.href)
      : browserRewriteHtml(text, current.href);
    outHeaders['Cache-Control'] = 'no-store';
    res.writeHead(upstream.status, outHeaders);
    return res.end(rewritten);
  }
  ['content-range', 'accept-ranges', 'content-length'].forEach((h) => {
    const v = upstream.headers.get(h);
    if (v) outHeaders[h] = v;
  });
  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body || req.method === 'HEAD') return res.end();
  const { Readable } = require('stream');
  Readable.fromWeb(upstream.body).on('error', () => { try { res.end(); } catch (_) {} }).pipe(res);
}



/* ===== v2.0.5 Phòng trao đổi 2 Muse =====
   Kết quả sản phẩm win theo yêu cầu bên kia gửi Telegram kênh sản phẩm
   win sẵn có (cài đặt bot trong app, không lộ token/chat ID): tin mở đầu
   ngày/mã/tiêu chí, mỗi món tên+link+ảnh thật, file JSON, tin chốt
   ngày/giờ/tổng số. Cầu nối kvdb dùng chung bucket hiện có, key winreq-*. */
async function telegramApiMultipart(method, fields, fileField, filename, buffer, mime) {
  const token = readSettings().telegram.botToken;
  if (!token) throw Object.assign(new Error('Chưa nhập token bot Telegram trong Cài đặt AI.'), { status: 400 });
  const form = new FormData();
  Object.entries(fields || {}).forEach(([k, v]) => form.append(k, String(v)));
  form.append(fileField, new Blob([buffer], { type: mime || 'application/octet-stream' }), filename);
  let resp;
  try {
    resp = await fetch(TELEGRAM_API_BASE + '/bot' + token + '/' + method,
      { method: 'POST', body: form });
  } catch (e) {
    throw Object.assign(new Error('Không liên lạc được Telegram (mạng/máy chủ): ' + e.message), { status: 502 });
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.ok === false) {
    const desc = String(data.description || ('HTTP ' + resp.status));
    throw Object.assign(new Error('Telegram từ chối gửi file/ảnh: ' + desc +
      '. Kiểm tra quyền đăng của bot trong kênh sản phẩm win.'),
      { status: resp.status === 401 ? 401 : 502, telegramErrorCode: resp.status });
  }
  return data.result;
}
function vnDateTime(ts) {
  return new Date(ts || Date.now()).toLocaleString('vi-VN',
    { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit' });
}
async function sendTelegramWinResult(item, pkg) {
  const tg = readSettings().telegram;
  if (!tg.botToken || !tg.chatId) {
    throw Object.assign(new Error('Chưa cấu hình bot/kênh Telegram sản phẩm win trong Cài đặt AI nên CHƯA gửi được cho bên kia. Nhập token bot + chat ID kênh trong app (không gửi qua chat), rồi bấm Gửi Telegram lại.'),
      { status: 400, needTelegramConfig: true, messageIds: [] });
  }
  const messageIds = [];
  const products = pkg.products || [];
  try {
    const opening = await telegramApi('sendMessage', { chat_id: tg.chatId,
      text: '🤝 PHÒNG TRAO ĐỔI 2 MUSE — SẢN PHẨM WIN THEO YÊU CẦU BÊN KIA\n' +
        'Mã: ' + item.code + '\nNgày gửi: ' + vnDateTime() + '\n' +
        'Tổng số: ' + products.length + ' món\n' +
        'Bên kia nhận để làm caption + hashtag + link giỏ hàng + giờ đăng và đăng kênh TikTok. Huy tự làm video tay.' });
    messageIds.push(opening.message_id);
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const caption = (i + 1) + '/' + products.length + ' · ' + p.name +
        (p.price ? '\nGiá: ' + p.price : '') + '\n' + p.link + '\n' +
        (p.images && p.images.length
          ? 'Ảnh thật: ' + p.images.length + ' ảnh (đủ trong file JSON)' +
            (p.image_note ? ' · ' + p.image_note : '')
          : 'Chưa có ảnh thật') + '\n' + (p.commission_note || 'Hoa hồng chưa xác minh');
      const first = p.images && p.images[0];
      const firstUrl = first && (first.image_url || '');
      const firstData = first && (first.image || '');
      let sent;
      if (firstUrl) {
        sent = await telegramApi('sendPhoto',
          { chat_id: tg.chatId, photo: firstUrl, caption: caption.slice(0, 1024) });
      } else if (/^data:image\/(png|jpeg|webp);base64,/.test(firstData || '')) {
        const mime = firstData.match(/^data:(image\/[a-z]+);base64,/)[1];
        const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
        sent = await telegramApiMultipart('sendPhoto',
          { chat_id: tg.chatId, caption: caption.slice(0, 1024) }, 'photo',
          item.code + '-' + (i + 1) + '.' + ext,
          Buffer.from(firstData.split(',')[1], 'base64'), mime);
      } else {
        sent = await telegramApi('sendMessage', { chat_id: tg.chatId, text: caption });
      }
      messageIds.push(sent.message_id);
    }
    const filename = 'san-pham-win-' + pkg.date + '-' + item.code + '.json';
    const doc = await telegramApiMultipart('sendDocument',
      { chat_id: tg.chatId, caption: 'File JSON ' + item.code + ' — ' + products.length +
        ' món, đủ ảnh thật lấy được (tối đa 12/món)' },
      'document', filename, Buffer.from(JSON.stringify(pkg, null, 2), 'utf8'),
      'application/json');
    messageIds.push(doc.message_id);
    const closing = await telegramApi('sendMessage', { chat_id: tg.chatId,
      text: '✅ ĐÃ GỬI XONG ' + item.code + ' — ' + vnDateTime() +
        ' · Tổng số: ' + products.length + ' món. Bên kia xác nhận đã nhận trong Phòng trao đổi 2 Muse nhé.' });
    messageIds.push(closing.message_id);
    return { messageIds };
  } catch (e) {
    e.messageIds = messageIds;
    if (messageIds.length) {
      e.message = 'Telegram mới gửi được ' + messageIds.length + ' tin rồi lỗi: ' + e.message +
        ' Kiểm tra kênh trước khi gửi lại để tránh trùng.';
    }
    throw e;
  }
}
async function putWinBridgeJson(key, obj) {
  const resp = await fetch(WIN_BRIDGE_BASE + '/' + key + '?_=' + Date.now(), {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    body: JSON.stringify(obj),
    signal: AbortSignal.timeout(Number(process.env.WIN_BRIDGE_TIMEOUT_MS || 15000)),
  });
  if (!resp.ok) throw new Error('cầu nối HTTP ' + resp.status);
  return true;
}

async function checkTelegramWinReq() {
  const tg = readSettings().telegram;
  if (!tg.botToken) throw Object.assign(new Error(
    'Chưa cấu hình bot Telegram trong Cài đặt AI nên app chưa tự nhận WINREQ từ Telegram được. ' +
    'Nhập token bot + chat ID kênh trong app (không gửi token qua chat). Dán gói tay vẫn dùng được.'),
    { status: 400, needTelegramConfig: true });
  let updates = null; let lastErr = null;
  for (let attempt = 0; attempt < 4 && !updates; attempt++) {
    try {
      updates = await telegramApi('getUpdates', { offset: tg.offset || 0, timeout: 0,
        limit: 100, allowed_updates: ['message', 'channel_post', 'edited_message', 'edited_channel_post'] });
    } catch (e) {
      lastErr = e;
      if (e.telegramErrorCode !== 409 && !/conflict/i.test(e.message || '')) throw e;
      await sleepMs(Number(process.env.TELEGRAM_RETRY_MS || 1500));
    }
  }
  if (!updates) throw Object.assign(new Error(
    'Telegram đang bận (Conflict: một nơi khác đang đọc cùng bot). Tin WINREQ không bị mất, app sẽ tự kiểm tra lại sau ít phút.'),
    { status: 502, telegramConflict: true });
  const messages = []; let maxId = tg.offset || 0;
  const wantChat = String(tg.chatId || '').trim();
  for (const u of Array.isArray(updates) ? updates : []) {
    maxId = Math.max(maxId, Number(u.update_id || 0) + 1);
    const msg = u.message || u.channel_post || u.edited_message || u.edited_channel_post;
    if (!msg) continue;
    const chatId = msg.chat && msg.chat.id !== undefined ? String(msg.chat.id) : '';
    const chatUser = msg.chat && msg.chat.username ? '@' + msg.chat.username : '';
    // Tin riêng gửi thẳng cho bot (chat type private) luôn nhận; kênh/nhóm phải đúng chat ID đã cấu hình.
    const isPrivate = msg.chat && msg.chat.type === 'private';
    if (wantChat && !isPrivate && chatId && chatId !== wantChat &&
        chatUser.toLowerCase() !== wantChat.toLowerCase()) continue;
    const text = String(msg.text || msg.caption || '');
    if (/WINREQ-[A-Z0-9]{5}/i.test(text) && !msg.document && !/KẾT QUẢ SẢN PHẨM WIN|ĐÃ GỬI XONG/i.test(text)) {
      messages.push({ text, chatId, messageId: msg.message_id, updateId: u.update_id });
      continue;
    }
    if (msg.document && /\.json$/i.test(msg.document.file_name || '')) {
      try {
        const buf = await telegramDownloadFile(msg.document.file_id);
        const parsed = JSON.parse(buf.toString('utf8'));
        if (parsed && (parsed.kind === 'vpai-two-muse-win-request' ||
            (/WINREQ-[A-Z0-9]{5}/i.test(text) && parsed.criteria))) {
          messages.push({ json: parsed, text, chatId,
            messageId: msg.message_id, updateId: u.update_id });
        }
      } catch (_) { /* file hỏng bỏ qua, không chặn tin khác */ }
    }
  }
  const cur = readSettings();
  cur.telegram.offset = maxId;
  writeSettings(cur);
  return { messages, scanned: Array.isArray(updates) ? updates.length : 0 };
}
let twoMuseInstance = null;
function getTwoMuse() {
  if (twoMuseInstance) return twoMuseInstance;
  const { createTwoMuse } = require('./two-muse.js');
  twoMuseInstance = createTwoMuse({
    dataDir: path.dirname(DATA_FILE),
    readWin, importWinProducts, parseClaudeWinText, cleanWinProduct,
    canonicalLink, productIdFromLink,
    telegramConfigured: () => {
      const tg = readSettings().telegram; return !!(tg.botToken && tg.chatId);
    },
    sendTelegramWinResult, checkTelegramWinReq,
    putBridge: putWinBridgeJson,
    fetchBridge: fetchWinBridgeJson,
  });
  return twoMuseInstance;
}

/* ===== v2.0.21 App Klinkai Shop rieng ===== */
let klinkaiInstance = null;
function getKlinkai() {
  if (klinkaiInstance) return klinkaiInstance;
  const { createKlinkai } = require('./klinkai.js');
  klinkaiInstance = createKlinkai({
    dataDir: path.dirname(DATA_FILE),
    getKey: () => (readSettings().klinkai || {}).apiKey || '',
    setKey: (k) => { const cur = readSettings(); cur.klinkai = { apiKey: String(k || '') }; writeSettings(cur); },
    saveResultFile, registerMedia,
  });
  return klinkaiInstance;
}

/* ===== v2.0.31 App Nov AI rieng (74 cong cu) ===== */
let novAppInstance = null;
function getNovApp() {
  if (novAppInstance) return novAppInstance;
  const { createNovApp } = require('./nov-app.js');
  novAppInstance = createNovApp({
    dataDir: path.dirname(DATA_FILE), uploadsDir: UPLOADS_DIR,
    novFetch, novUpload, refreshNovBalance,
    getNovBalance: () => { const n = readSettings().nov || {};
      return { hasKey: !!n.apiKey, balanceCredit: n.balanceCredit ?? null,
        balanceAt: n.balanceAt || null, balanceError: n.balanceError || '' }; },
    saveResultFile, downloadMediaBuffer, registerMedia,
    pollMs: MEDIA_POLL_MS, timeoutMs: MEDIA_TIMEOUT_MS,
  });
  return novAppInstance;
}

/* ===== Phase 7 v1.9.4 ===== */
let phase7Instance=null;
function getPhase7(){
  if(phase7Instance) return phase7Instance;
  const {createPhase7}=require('./phase7.js');
  phase7Instance=createPhase7({
    dataDir:path.dirname(DATA_FILE), readTasks, writeTasks, readStaff, writeStaff,
    readSettings,
    mergeSettings:(incoming)=>{ const cur=readSettings();
      const merged={...cur,...incoming,
        gemini:{...(incoming.gemini||{}),apiKey:cur.gemini&&cur.gemini.apiKey},
        muse:{...(incoming.muse||{}),apiKey:cur.muse&&cur.muse.apiKey,
          keys:cur.muse&&cur.muse.keys}};
      writeSettings(merged); },
    metrics:()=>{ try{return tiktokMetricsPayload();}catch(_){return null;} },
    winProducts:()=>{ try{return readWin().products||[];}catch(_){return [];} },
    /* v2.0.24 dong bo may tu gui Telegram 16:30+23:00 (gio Huy chon):
       gui file JSON dong bo khong key tho qua bot da cau hinh. */
    sendSyncTelegram:async(pkg,slotLabel)=>{
      const tg=readSettings().telegram;
      if(!tg.botToken||!tg.chatId) throw Object.assign(new Error(
        'Chưa cấu hình bot/chat ID Telegram trong Cài đặt AI nên chưa gửi đồng bộ được. Nhập token bot + chat ID trong app rồi bấm Gửi thử ngay.'),
        {status:400,needTelegramConfig:true});
      const stamp=vnDateTime().replace(/[^0-9]/g,'').slice(0,12);
      const filename='van-phong-ai-dong-bo-'+stamp+'.json';
      const doc=await telegramApiMultipart('sendDocument',
        {chat_id:tg.chatId,caption:('🔄 Đồng bộ Văn Phòng AI · '+vnDateTime()+
          (slotLabel&&slotLabel!=='thu-cong'?' · khung '+slotLabel:' · gửi tay')+
          '\nFile KHÔNG chứa API key/token/mật khẩu. Máy kia: Đồng bộ 2 máy → Nhập gói (ghi đè).').slice(0,1024)},
        'document',filename,Buffer.from(JSON.stringify(pkg,null,2),'utf8'),'application/json');
      if(!doc||!doc.message_id) throw Object.assign(new Error(
        'Telegram không xác nhận đã nhận file đồng bộ nên app coi như CHƯA gửi được.'),{status:502});
      return {messageId:doc.message_id};
    },
    callAIText:async(system,user)=>{ const st=readSettings();
      const provider=(st.muse&&st.muse.apiKey)?'muse':'gemini';
      const out=await callAI({system,user,provider,cfg:{...st[provider]}});
      return {text:out.text,chargedB:out.chargedB!=null?out.chargedB:null}; },
  });
  return phase7Instance;
}

function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);
  if (pathname.startsWith('/api/klinkai/')) {
    getKlinkai().handle(req, res, pathname, url, sendJson, readJsonBody).catch((e) => { try { sendJson(res, 500, { error: 'Klinkai Shop lỗi: ' + e.message }); } catch (_) {} }); return;
  }
  if (pathname.startsWith('/api/sales-video/')) {
    return sendJson(res, 410, { error: 'App Tạo video bán hàng đã xóa ở v2.0.31 theo yêu cầu của Huy — phần Bán hàng nằm trong app Nov AI.' });
  }
  if (pathname.startsWith('/api/nov-app/')) {
    getNovApp().handle(req, res, pathname, sendJson, readJsonBody).catch((e) => { try { sendJson(res, 500, { error: 'Nov AI lỗi: ' + e.message }); } catch (_) {} }); return;
  }
  if (pathname.startsWith('/api/two-muse/')) {
    try { if (getTwoMuse().handle(req, res, pathname, sendJson, readJsonBody)) return; }
    catch (e) { return sendJson(res, 500, { error: 'Phòng trao đổi 2 Muse lỗi: ' + e.message }); }
  }
  if (pathname.startsWith('/api/phase7/')) {
    try { if (getPhase7().handle(req, res, pathname, sendJson, readJsonBody)) return; }
    catch (e) { return sendJson(res, 500, { error: 'Phase 7 lỗi: ' + e.message }); }
  }
  if (pathname.startsWith('/api/company-chat') || pathname.startsWith('/api/zoom')) {
    return sendJson(res, 410, { error: 'Nhóm chat công ty và Zoom đã bị gỡ khỏi app theo chốt của Huy.' });
  }

  if (pathname === '/api/app/shutdown' && req.method === 'POST') {
    // Nút Tắt app trong giao diện: tắt server sạch (chỉ máy này, server bind 127.0.0.1)
    console.log('Nhan lenh tat app tu giao dien, dang tat server sach...');
    sendJson(res, 200, { ok: true, message: 'App đang tắt. Muốn mở lại, bấm đúp Mo-Van-Phong-AI-3D.bat.' });
    setTimeout(() => {
      try { server.close(() => process.exit(42)); } catch (_) { process.exit(42); }
      setTimeout(() => process.exit(42), 1500).unref();
    }, 250);
    return;
  }

  if (pathname === '/api/browser-proxy') {
    handleBrowserProxy(req, res, url).catch((e) => {
      if (!res.headersSent) browserErrorPage(res,
        /text\/html/.test(String(req.headers.accept || '')) ? 200 : 502,
        e.message || String(e), url.searchParams.get('url') || '');
      else { try { res.end(); } catch (_) {} }
    });
    return;
  }

  if (pathname === '/api/app-health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...appHealthPublic(),
      payload: appHealthState.lastPayload });
  }
  if (pathname === '/api/app-health/send' && req.method === 'POST') {
    appHealthSend('thu-cong').then((r) => sendJson(res, 200, { ok: true, ...r, ...appHealthPublic() }))
      .catch((e) => sendJson(res, 502, { ok: false, error: e.message, ...appHealthPublic() }));
    return;
  }
  /* ----- Phase 6 v1.8.1: Trung tâm điều khiển toàn app ----- */
  if (pathname === '/api/control-center' && req.method === 'GET') {
    controlCenterData().then((d) => sendJson(res, 200, d))
      .catch((e) => sendJson(res, 502, { ok: false, error: 'Chưa đọc được trung tâm điều khiển: ' + e.message }));
    return;
  }
  if (pathname === '/api/control-center/jobs/delete-all' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (body) => {
      if (!body || body.confirm !== 'XOA-TAT-CA-JOB') {
        return sendJson(res, 400, { ok: false, error: 'Cần xác nhận xóa tất cả job trong app trước.' });
      }
      try { sendJson(res, 200, { ok: true, ...deleteAllControlJobs() }); }
      catch (e) { sendJson(res, 502, { ok: false, error: 'Xóa job lỗi: ' + e.message }); }
    });
  }
  if (pathname === '/api/control-center/backup' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (body) => {
      createBackup({ includeResults: !!(body && body.includeResults), reason: 'thu-cong' })
        .then((b) => sendJson(res, 200, { ok: true, backup: b, backups: backupList() }))
        .catch((e) => sendJson(res, 502, { ok: false, error: 'Sao lưu lỗi: ' + e.message }));
    });
  }
  if (pathname === '/api/control-center/restore' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (body) => {
      if (!body || body.confirm !== 'KHOI-PHUC') {
        return sendJson(res, 400, { ok: false, error: 'Cần xác nhận khôi phục trong app trước.' });
      }
      restoreBackup(String(body.name || ''))
        .then((r) => sendJson(res, 200, { ok: true, ...r, backups: backupList() }))
        .catch((e) => sendJson(res, e.status || 502, { ok: false, error: 'Khôi phục lỗi: ' + e.message }));
    });
  }
  if (pathname === '/api/control-center/action' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (body) => {
      const action = String((body && body.action) || '');
      if (!APP_HEALTH_COMMANDS.includes(action)) {
        return sendJson(res, 400, { ok: false, error: 'Hành động không nằm trong danh sách an toàn.' });
      }
      (async () => {
        if (action === 'retry-bridge') {
          const notes = [];
          try { await checkRenderPackage(); notes.push('Cầu nối Shorts: đã kiểm tra lại'); }
          catch (e) { notes.push('Cầu nối Shorts lỗi: ' + appHealthSanitize(e.message, 160)); }
          const tg = readSettings().telegram;
          if (tg.botToken && tg.chatId) {
            try { await checkTelegram(); notes.push('Telegram: đã kiểm tra lại'); }
            catch (e) { notes.push('Telegram lỗi: ' + appHealthSanitize(e.message, 160)); }
          } else notes.push('Telegram: chưa cấu hình');
          return notes.join(' · ');
        }
        const r = await appHealthSend('trung-tam-dieu-khien');
        return r.sent ? 'Đã gửi heartbeat sức khỏe cho Muse.' :
          (r.disabled ? 'Muse kiểm tra sức khỏe đang tắt trong Cài đặt AI.' : 'Heartbeat đang gửi, chờ chút.');
      })().then((message) => sendJson(res, 200, { ok: true, message }))
        .catch((e) => sendJson(res, 502, { ok: false, error: appHealthSanitize(e.message || e) }));
    });
  }
  if (pathname === '/api/health') {
    // v1.7.35: health PHAI nhe va khong bao gio loi. Ban cu doc/parse
    // media.json + win + trends + settings moi 5 giay; du lieu lon thi
    // ping 3 giay bi huy -> thanh do mat ket noi du server van song.
    let ai = null;
    try { ai = publicSettings(); } catch (_) {}
    return sendJson(res, 200, { ok: true, app: 'van-phong-ai-3d', version: VERSION,
      phase: PHASE, ai, renderGpu: true,
      apiGate: (() => { try { return apiGateStatus(); } catch (_) { return null; } })(),
      dailyShorts: ai ? ai.dailyShorts !== false : true,
      characterStyles: CHARACTER_STYLES, stickmanStyles: STICKMAN_STYLES,
      genres: SHORTS_GENRES, haoCharacter: HAO_CHARACTER, skills: SHORTS_SKILLS,
      skill: ai ? ai.shortsSkill : null, uptimeSeconds: Math.round(process.uptime()) });
  }


  /* ----- v1.7.46 OpenReel AI -> Muse AccGiaRe pool ----- */
  if (pathname.startsWith('/api/openreel-ai/') || pathname.startsWith('/api/v1/jobs/')) {
    if (!openReelAiOriginOk(req, res)) return sendJson(res, 403, { error: { message: 'Chỉ app Văn Phòng AI trên máy này được dùng pool key AccGiaRe.', type: 'forbidden' } });
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (pathname === '/api/openreel-ai/status' && req.method === 'GET') return sendJson(res, 200, openReelAiPoolStatus());
    if (pathname === '/api/openreel-ai/v1/models' && req.method === 'GET') {
      museFetch('/models', { timeoutMs: 20000 }).then((d) => { const c = { ...d }; delete c._billing; delete c._keyId; sendJson(res, 200, c); })
        .catch(() => sendJson(res, 200, { object: 'list', data: [
          { id: readSettings().muse.model || DEFAULT_MUSE_MODEL, object: 'model', owned_by: 'accgiare' },
          { id: 'muse-image', object: 'model', owned_by: 'accgiare' },
          { id: 'muse-video', object: 'model', owned_by: 'accgiare' },
          { id: 'muse-tts', object: 'model', owned_by: 'accgiare' }] }));
      return;
    }
    if ((pathname === '/api/openreel-ai/v1/audio/voices' || pathname === '/api/openreel-ai/audio/voices') && req.method === 'GET') {
      openReelAiVoices().then((v) => sendJson(res, 200, v)).catch((e) => openReelAiError(res, e));
      return;
    }
    if ((pathname === '/api/openreel-ai/v1/audio/speech' || pathname === '/api/openreel-ai/audio/speech') && req.method === 'POST') {
      return readJsonBody(req, res, 1024 * 1024, (body) => {
        openReelAiSpeech(body).then((out) => {
          res.writeHead(200, { 'Content-Type': out.contentType, 'Cache-Control': 'no-store',
            'X-VPAI-Provider': out.provider || 'Muse AccGiaRe', 'X-VPAI-Model': out.model || 'muse-tts',
            ...(out.costCredit ? { 'X-VPAI-Cost-Credit': String(out.costCredit) } : {}),
            ...(out.filePath ? { 'X-VPAI-File': 'ket-qua/' + out.filePath } : {}),
            'X-VPAI-Progress': '100', 'X-VPAI-Eta-Sec': '0' });
          res.end(out.buffer);
        }).catch((e) => openReelAiError(res, e));
      });
    }
    if (pathname === '/api/openreel-ai/v1/chat/completions' && req.method === 'POST') {
      return readJsonBody(req, res, 16 * 1024 * 1024, (body) => {
        openReelAiChat(body).then((v) => sendJson(res, 200, v)).catch((e) => openReelAiError(res, e));
      });
    }
    if ((pathname === '/api/v1/jobs/createTask' || pathname === '/api/openreel-ai/jobs/createTask') && req.method === 'POST') {
      return readJsonBody(req, res, 4 * 1024 * 1024, (body) => {
        try { const job = openReelAiCreateMedia(body);
          return sendJson(res, 200, { code: 200, msg: 'success', data: { taskId: job.id, pct: job.pct, etaSec: job.etaSec } });
        } catch (e) { return sendJson(res, e.httpStatus || 502, { code: e.httpStatus || 502, msg: e.message }); }
      });
    }
    if ((pathname === '/api/v1/jobs/recordInfo' || pathname === '/api/openreel-ai/jobs/recordInfo') && req.method === 'GET') {
      const job = openReelAiJobs.get(url.searchParams.get('taskId') || '');
      if (!job) return sendJson(res, 404, { code: 404, msg: 'Không tìm thấy việc AI này (app có thể đã khởi động lại). Tạo lại nhé.' });
      return sendJson(res, 200, openReelAiRecord(job));
    }
    if (pathname.startsWith('/api/openreel-ai/media/') && req.method === 'GET') {
      const name = path.basename(decodeURIComponent(pathname.slice('/api/openreel-ai/media/'.length)));
      const full = path.join(RESULTS_DIR, 'openreel-ai', name);
      if (!/^vpai-[a-z0-9-]+\.(mp4|png)$/i.test(name) || !fs.existsSync(full)) return sendJson(res, 404, { error: 'Không tìm thấy file AI.' });
      res.writeHead(200, { 'Content-Type': name.endsWith('.mp4') ? 'video/mp4' : 'image/png', 'Cache-Control': 'no-store' });
      return fs.createReadStream(full).pipe(res);
    }
    return sendJson(res, 404, { error: { message: 'Phần AI này chưa có ở AccGiaRe; app không dùng key riêng ngoài.', type: 'not_found' } });
  }

  /* ----- Cài đặt AI: Gemini | Muse (AccGiaRe) ----- */
  if (pathname === '/api/storage' && req.method === 'GET') {
    const part = url.searchParams.get('part');
    if (part) {
      storagePart(part).then((v) => sendJson(res, 200, v))
        .catch((e) => sendJson(res, e.status || 502, { error: 'Chưa đo được dung lượng app: ' + e.message }));
      return;
    }
    try { return sendJson(res, 200, storageInfo()); }
    catch (e) { return sendJson(res, 502, { error: 'Chưa đo được dung lượng app: ' + e.message }); }
  }
  if (pathname === '/api/storage/cleanup' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      try { return sendJson(res, 200, cleanupStorage(parsed)); }
      catch (e) { return sendJson(res, e.status || 502, { error: e.message }); }
    });
  }
  if (pathname === '/api/editor-apps' && req.method === 'GET') {
    return sendJson(res, 200, publicEditorApps());
  }
  if (pathname === '/api/editor-apps/uninstall' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      try { return sendJson(res, 200, uninstallEditorApps(parsed)); }
      catch (e) { return sendJson(res, e.status || 502, { error: e.message }); }
    });
  }
  if (pathname === '/api/editor-apps/openreel/load' && req.method === 'GET') {
    openReelLoadPayload(url.searchParams)
      .then((v) => sendJson(res, 200, v))
      .catch((e) => sendJson(res, e.status || 502, { error: e.message }));
    return;
  }
  if (pathname === '/api/editor-apps/openreel/file' && req.method === 'GET') {
    return serveEditorFile(req, res, url.searchParams);
  }
  if (pathname === '/api/editor-apps/openreel/export' && req.method === 'POST') {
    return receiveOpenReelExport(req, res);
  }
  if (pathname === '/api/editor-apps/openreel/proxy' && req.method === 'POST') {
    return receiveOpenReelProxy(req, res, url.searchParams);
  }

  if (pathname === '/api/aiev/sources' && req.method === 'GET') return sendJson(res,200,{ok:true,sources:aievSources(),
    colorPresets:AIEV_COLOR_PRESETS.map(p=>({id:p.id,label:p.label})),skills:AIEV_SKILLS,sfxTypes:AIEV_SFX_TYPES});
  if (pathname.startsWith('/api/aiev/sources/') && req.method === 'DELETE') {
    const sid = decodeURIComponent(pathname.slice('/api/aiev/sources/'.length));
    const media = readMedia();
    const item = media.find((x) => x.id === sid && (x.type === 'video' || x.type === 'image') && !isInternalReplaceSegment(x));
    if (!item) return sendJson(res, 404, { error: 'Không tìm thấy ảnh/video này trong danh sách AIEV.' });
    const rest = media.filter((x) => x.id !== sid);
    writeMedia(rest);
    let fileDeleted = false;
    if (item.filePath && !rest.some((x) => x.filePath === item.filePath)) {
      const full = path.normalize(path.join(RESULTS_DIR, item.filePath));
      if (full.startsWith(RESULTS_DIR) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        try { fs.unlinkSync(full); fileDeleted = true; } catch (_) {}
      }
    }
    return sendJson(res, 200, { ok: true, deleted: sid, fileDeleted, sources: aievSources() });
  }
  if (pathname === '/api/aiev/upload' && req.method === 'POST') return readJsonBody(req,res,64*1024*1024,async(body)=>{
    const m=String(body.dataUrl||'').match(/^data:(image\/(?:png|jpeg|webp)|video\/(?:mp4|quicktime|webm));base64,(.+)$/);
    if(!m) return sendJson(res,400,{error:'Chỉ tải ảnh PNG/JPG/WebP hoặc video MP4/MOV/WebM.'});
    const buf=Buffer.from(m[2],'base64'); const isVideo=m[1].startsWith('video/');
    const max=isVideo?40*1024*1024:16*1024*1024;
    if(!buf.length||buf.length>max) return sendJson(res,400,{error:isVideo?'Video quá lớn (tối đa 40MB) hoặc trống.':'Ảnh quá lớn (tối đa 16MB) hoặc trống.'});
    const ext=m[1]==='image/png'?'.png':m[1]==='image/webp'?'.webp':m[1]==='video/mp4'?'.mp4':m[1]==='video/quicktime'?'.mov':m[1]==='video/webm'?'.webm':'.jpg';
    const name=String(body.name||(isVideo?'video-tai-len':'anh-tai-len')).slice(0,140);
    const saved=saveResultFile(buf,{kind:isVideo?'video':'image',title:'AIEV tải lên '+name.replace(/\.[^.]+$/,''),ext});
    const probe=await aievProbe(saved.full,3);
    const entry=registerMedia({id:'media-'+crypto.randomUUID(),type:isVideo?'video':'image',source:'aiev-upload',
      sourceLabel:'Tải lên AIEV',creator:'Huy tải lên',creatorId:'bao-tram',title:name,originalName:name,
      prompt:'Huy tải trực tiếp vào AIEV để ghép/tự edit.',model:'File Huy tải lên',fileName:path.basename(saved.rel),
      filePath:saved.rel,size:buf.length,duration:isVideo?Math.round(probe.duration):3,width:probe.width,height:probe.height,
      status:'approved',createdAt:Date.now(),autoReview:{state:'off',reviewer:'Huy',reason:'File Huy tự tải lên AIEV.'}});
    return sendJson(res,201,{ok:true,source:aievSourceItem(entry),sources:aievSources()});
  });
  if (pathname === '/api/aiev/analyze' && req.method === 'POST') return readJsonBody(req,res,262144,(body)=>{
    if(!body.mediaId && !(Array.isArray(body.mediaIds)&&body.mediaIds.length)) return sendJson(res,400,{error:'Chưa đưa video vào để AI phân tích.'});
    aievAnalyze(body).then((v)=>sendJson(res,200,v))
      .catch((e)=>sendJson(res,e.status||502,{error:e.message||'AI chưa phân tích được, bấm Bắt đầu lại.'}));
  });
  if (pathname === '/api/aiev/jobs' && req.method === 'GET') return sendJson(res,200,{ok:true,jobs:aievJobs.map(aievPublic)});
  if (pathname === '/api/aiev/jobs' && req.method === 'POST') return readJsonBody(req,res,262144,(body)=>{
    if(!body.mediaId && !(Array.isArray(body.mediaIds)&&body.mediaIds.length)) return sendJson(res,400,{error:'Chưa chọn video nguồn.'});
    return sendJson(res,202,{ok:true,job:aievPublic(aievCreateJob(body))});
  });
  if (pathname.startsWith('/api/aiev/jobs/')) {
    const rest=decodeURIComponent(pathname.slice(15)); const [jid,action]=rest.split('/');
    const job=aievJobs.find(j=>j.id===jid);
    if(!job) return sendJson(res,404,{error:'Không tìm thấy việc AIEV.'});
    if(req.method==='GET'&&!action) return sendJson(res,200,{ok:true,job:aievPublic(job)});
    if(req.method==='POST'&&action==='cancel'){
      const rt=aievRuntime.get(job.id); if(rt){rt.cancelled=true; if(rt.child)try{rt.child.kill();}catch(_){}}
      if(job.status==='queued'){job.status='cancelled';job.statusText='⏹ Đã hủy khi đang chờ.';aievSaveJobs();}
      return sendJson(res,200,{ok:true,job:aievPublic(job)});
    }
    if(req.method==='POST'&&action==='retry'){
      if(job.status==='running'||job.status==='queued') return sendJson(res,409,{error:'Việc đang chạy/chờ.'});
      Object.assign(job,{status:'queued',stage:'queue',pct:1,error:'',statusText:'Đang chờ chạy lại…',outputs:[],mediaResultId:null,finishedAt:null});
      aievSaveJobs(); aievPumpQueue(); return sendJson(res,202,{ok:true,job:aievPublic(job)});
    }
    if(req.method==='DELETE'&&!action){
      if(job.status==='running') return sendJson(res,409,{error:'Việc đang chạy, hủy trước khi xóa.'});
      aievJobs=aievJobs.filter(j=>j.id!==job.id); aievSaveJobs();
      return sendJson(res,200,{ok:true});
    }
  }
  if (pathname === '/api/muse/balance' && req.method === 'GET') {
    museBalanceFresh().then((v) => sendJson(res, 200, v))
      .catch(() => sendJson(res, 200, { ok: true, hasKey: false, balance: null, balanceAt: null, stale: true }));
    return;
  }
  if (pathname === '/api/nov/voice/estimate' && req.method === 'POST') {
    return readJsonBody(req, res, 1024 * 1024, (body) => {
      novVoiceEstimate(body).then((v) => sendJson(res, 200, v))
        .catch((e) => sendJson(res, e.httpStatus || (e.code === 'NO_KEY' ? 401 : 502), { ok: false, error: e.message }));
    });
  }
  if (pathname === '/api/nov/voices' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, provider: 'Nov AI ElevenLabs', model: NOV_VOICE_MODEL,
      costPer1000Credit: NOV_VOICE_COST_PER_1000, defaultVoice: NOV_VOICE_DEFAULT,
      voices: NOV_VOICE_IDS.map((id, i) => ({ voice_id: id, name: 'Giọng ' + String(i + 1).padStart(2, '0') + ' (' + id + ')' })),
      languages: NOV_VOICE_LANGS, variants: NOV_VOICE_VARIANTS,
      balanceCredit: (readSettings().nov || {}).balanceCredit ?? null });
  }
  if (pathname === '/api/connections/status' && req.method === 'GET') {
    fetchConnectionsStatus(url.searchParams.get('refresh') === '1')
      .then((v) => sendJson(res, 200, v))
      .catch((err) => sendJson(res, 200, { ok: false, version: VERSION,
        checkedAt: Date.now(), refreshSeconds: 30, connections: [],
        error: 'Chưa kiểm tra được trạng thái kết nối: ' + String(err.message || err) }));
    return;
  }
  if (pathname === '/api/nov/server-status' && req.method === 'GET') {
    fetchNovServerStatuses(url.searchParams.get('refresh') === '1', url.searchParams.get('group'))
      .then((v) => sendJson(res, 200, v))
      .catch((err) => sendJson(res, 200, { ok: false, checkedAt: Date.now(), servers: [],
        error: String(err.message || err) }));
    return;
  }
  if (pathname === '/api/nov/balance' && (req.method === 'GET' || req.method === 'POST')) {
    refreshNovBalance().then((v) => sendJson(res, 200, { ...v, costCredit: NOV_COST_CREDIT, ...publicSettings() }))
      .catch((err) => sendJson(res, 200, { ok: false, hasKey: !!novKey(), balanceCredit: null,
        balanceAt: null, error: String(err.message || err), ...publicSettings() }));
    return;
  }
  /* ----- v2.0.36 Worker online (máy Huy nhận việc nặng từ bản online) ----- */
  if (pathname === '/api/online-worker/settings' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true,
      settings: publicOnlineWorkerSettings(readSettings().onlineWorker),
      status: onlineWorkerStatus() });
  }
  if (pathname === '/api/online-worker/settings' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const cur = readSettings();
      const before = cleanOnlineWorkerSettings(cur.onlineWorker);
      const next = { ...before };
      if (parsed.enabled !== undefined) next.enabled = !!parsed.enabled;
      if (typeof parsed.url === 'string') {
        const rawUrl = parsed.url.trim();
        const normalized = onlineWorkerModule ? onlineWorkerModule.normalizeOnlineUrl(rawUrl) : rawUrl.replace(/\/+$/, '');
        if (rawUrl && !normalized) {
          return sendJson(res, 400, { ok: false,
            error: 'URL bản online chưa đúng dạng https://... (ví dụ https://ten-project.vercel.app).',
            settings: publicOnlineWorkerSettings(before), status: onlineWorkerStatus() });
        }
        next.url = normalized;
      }
      // Token để trống = giữ token cũ; clearToken=true mới xóa hẳn.
      if (parsed.clearToken === true) next.token = '';
      else if (typeof parsed.token === 'string' && parsed.token.trim()) next.token = parsed.token.trim();
      if (parsed.pollMs !== undefined) next.pollMs = parsed.pollMs;
      cur.onlineWorker = cleanOnlineWorkerSettings(next);
      writeSettings(cur);
      if (onlineWorker) onlineWorker.wake();
      return sendJson(res, 200, { ok: true,
        message: cur.onlineWorker.enabled
          ? 'Đã lưu Worker online — app đang hỏi hàng đợi bản online ngay.'
          : 'Đã lưu Worker online (đang tắt — bật công tắc rồi Lưu để nhận việc).',
        settings: publicOnlineWorkerSettings(cur.onlineWorker),
        status: onlineWorkerStatus() });
    });
  }
  if (pathname === '/api/online-worker/test' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      if (!onlineWorker) return sendJson(res, 500, { ok: false, status: onlineWorkerStatus(),
        error: onlineWorkerStatus().lastError.message });
      try {
        const out = await onlineWorker.test({ url: parsed.url, token: parsed.token });
        return sendJson(res, 200, { ...out, status: onlineWorkerStatus() });
      } catch (err) {
        return sendJson(res, err.status === 401 || err.status === 403 ? 401 : 502,
          { ok: false, error: err.message, status: onlineWorkerStatus() });
      }
    });
  }
  if (pathname === '/api/online-worker/status' && req.method === 'GET') {
    return sendJson(res, 200, onlineWorkerStatus());
  }
  if (pathname === '/api/settings' && req.method === 'GET') {
    return sendJson(res, 200, publicSettings());
  }
  if (pathname === '/api/settings' && req.method === 'PUT') {
    return readJsonBody(req, res, 4200000, (parsed) => {
      const cur = readSettings();
      // v1.9.6 Nov AI: key rieng cho Motion Control, khong doi provider text.
      if (parsed.provider === 'nov') {
        if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim() && parsed.apiKey.trim() !== cur.nov.apiKey) { cur.nov.apiKey = parsed.apiKey.trim(); cur.nov.balanceCredit = null; cur.nov.balanceAt = null; cur.nov.balanceError = ''; }
        if (typeof parsed.model === 'string' && NOV_MODELS.includes(parsed.model.trim())) cur.nov.model = parsed.model.trim();
        writeSettings(cur);
        return sendJson(res, 200, { ok: true, ...publicSettings() });
      }
      // provider = nhà cung cấp muốn DÙNG; key/model áp cho provider đó
      // (không gửi provider thì áp cho nhà cung cấp đang dùng, tương thích bản cũ)
      const target = PROVIDERS.includes(parsed.provider) ? parsed.provider : cur.provider;
      // Provider lạ/đã gỡ: không lưu key/model của nó đè lên nhà cung cấp hiện tại.
      const providerKnown = parsed.provider === undefined || PROVIDERS.includes(parsed.provider);
      if (providerKnown && typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
        if (target === 'muse') addMuseKey(cur.muse, parsed.apiKey.trim(), parsed.keyLabel);
        else cur[target].apiKey = parsed.apiKey.trim();
      }
      if (providerKnown && typeof parsed.model === 'string' && parsed.model.trim()) {
        cur[target].model = parsed.model.trim().replace(/^models\//, '').slice(0, 100);
      }
      if (PROVIDERS.includes(parsed.provider)) cur.provider = parsed.provider;
      if (parsed.autoReview !== undefined) cur.autoReview = !!parsed.autoReview;
      // Quy tắc cứng: không nhận bật Gemini dự phòng cho Muse của huy 1.
      cur.replaceAnalysisGeminiFallback = false;
      if (parsed.shortsCharacterStyle !== undefined) cur.shortsCharacterStyle = cleanCharacterStyle(parsed.shortsCharacterStyle, cur.shortsCharacterStyle);
      if (parsed.shortsGenre !== undefined) cur.shortsGenre = cleanGenre(parsed.shortsGenre, cur.shortsGenre);
      if (parsed.scriptProvider !== undefined) cur.scriptProvider = cleanScriptProvider(parsed.scriptProvider);
      if (parsed.shortsVoice !== undefined) cur.shortsVoice = cleanShortsVoice(parsed.shortsVoice);
      if (parsed.apiConcurrency !== undefined) cur.apiConcurrency = cleanApiConcurrency(parsed.apiConcurrency);
      if (parsed.vndRates !== undefined) cur.vndRates = cleanVndRates(parsed.vndRates);
      if (parsed.healthCheck !== undefined) {
        cur.healthCheck = !!parsed.healthCheck;
        appHealthState.enabled = cur.healthCheck;
        if (cur.healthCheck) setImmediate(() => { appHealthSend('bat-lai').catch(() => {}); });
      }
      if (parsed.dailyShorts !== undefined) {
        cur.dailyShorts = !!parsed.dailyShorts;
        // Bật lại quy trình hằng ngày: kiểm tra ngay, hôm nay chưa có kịch bản thì Phương Thảo viết luôn
        if (cur.dailyShorts) setImmediate(() => { runDailyShorts().catch(() => {}); });
      }
      if (parsed.onlineWorker && typeof parsed.onlineWorker === 'object') {
        const beforeOw = cleanOnlineWorkerSettings(cur.onlineWorker);
        const nextOw = { ...beforeOw };
        if (parsed.onlineWorker.enabled !== undefined) nextOw.enabled = !!parsed.onlineWorker.enabled;
        if (typeof parsed.onlineWorker.url === 'string') {
          nextOw.url = onlineWorkerModule
            ? onlineWorkerModule.normalizeOnlineUrl(parsed.onlineWorker.url.trim())
            : parsed.onlineWorker.url.trim().replace(/\/+$/, '');
        }
        if (parsed.onlineWorker.clearToken === true) nextOw.token = '';
        else if (typeof parsed.onlineWorker.token === 'string' && parsed.onlineWorker.token.trim()) {
          nextOw.token = parsed.onlineWorker.token.trim();
        }
        if (parsed.onlineWorker.pollMs !== undefined) nextOw.pollMs = parsed.onlineWorker.pollMs;
        cur.onlineWorker = cleanOnlineWorkerSettings(nextOw);
      }
      if (parsed.telegram && typeof parsed.telegram === 'object') {
        if (typeof parsed.telegram.botToken === 'string' && parsed.telegram.botToken.trim()) {
          cur.telegram.botToken = parsed.telegram.botToken.trim();
        }
        if (typeof parsed.telegram.chatId === 'string') cur.telegram.chatId = parsed.telegram.chatId.trim().slice(0, 80);
        if (parsed.telegram.autoCheck !== undefined) cur.telegram.autoCheck = !!parsed.telegram.autoCheck;
      }
      writeSettings(cur);
      if (parsed.onlineWorker !== undefined && onlineWorker) onlineWorker.wake();
      if (parsed.apiConcurrency !== undefined) syncApiConcurrency();
      return sendJson(res, 200, { ok: true, ...publicSettings() });
    });
  }
  if (pathname === '/api/settings/key' && req.method === 'DELETE') {
    const cur = readSettings();
    const askedProvider = url.searchParams.get('provider');
    if (askedProvider === 'nov') { cur.nov.apiKey = ''; cur.nov.balanceCredit = null; cur.nov.balanceAt = null; cur.nov.balanceError = ''; writeSettings(cur);
      return sendJson(res, 200, { ok: true, ...publicSettings() }); }
    if (askedProvider && !PROVIDERS.includes(askedProvider)) {
      return sendJson(res, 400, { error: 'Nhà cung cấp này không còn trong app nên không có key để xóa.', ...publicSettings() });
    }
    const target = PROVIDERS.includes(askedProvider) ? askedProvider : cur.provider;
    if (target === 'muse') {
      const keyId = url.searchParams.get('keyId') || '';
      cur.muse.keys = keyId ? (cur.muse.keys || []).filter((k) => k.id !== keyId) : [];
      syncMuseMirror(cur.muse);
      cur.muse.balance = null; cur.muse.balanceAt = null;
      museBalanceCache = { at: 0, data: null, inflight: null, nextTryAt: 0, backoffMs: 0 };
    } else cur[target].apiKey = '';
    writeSettings(cur);
    return sendJson(res, 200, { ok: true, ...publicSettings() });
  }
  // Gộp nhiều key AccGiaRe: thêm / xóa từng key / refresh số dư từng key + tổng
  if (pathname === '/api/settings/muse-keys' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const apiKey = String(parsed.apiKey || '').trim();
      if (!apiKey || apiKey.length < 20 || /\s/.test(apiKey)) {
        return sendJson(res, 400, { error: 'Key AccGiaRe có vẻ chưa đủ (quá ngắn/có khoảng trắng). Dán lại đủ key sk-muse- nhé.' });
      }
      const cur = readSettings();
      const before = (cur.muse.keys || []).length;
      const entry = addMuseKey(cur.muse, apiKey, parsed.label);
      writeSettings(cur);
      const bal = await museBalanceFresh(true).catch(() => null);
      return sendJson(res, 200, { ok: true, added: (cur.muse.keys || []).length > before,
        key: entry ? { id: entry.id, label: entry.label, last4: entry.apiKey.slice(-4) } : null,
        balance: bal, ...publicSettings() });
    });
  }
  if (pathname.startsWith('/api/settings/muse-keys/') && req.method === 'DELETE') {
    const keyId = decodeURIComponent(pathname.slice('/api/settings/muse-keys/'.length));
    const cur = readSettings();
    const before = (cur.muse.keys || []).length;
    cur.muse.keys = (cur.muse.keys || []).filter((k) => k.id !== keyId);
    if (cur.muse.keys.length === before) return sendJson(res, 404, { error: 'Không tìm thấy key này để xóa.' });
    syncMuseMirror(cur.muse);
    museBalanceCache = { at: 0, data: null, inflight: null, nextTryAt: 0, backoffMs: 0 };
    writeSettings(cur);
    museBalanceFresh(true).catch(() => null)
      .then((bal) => sendJson(res, 200, { ok: true, balance: bal, ...publicSettings() }));
    return;
  }
  if (pathname === '/api/settings/muse-keys/refresh' && req.method === 'POST') {
    museBalanceFresh(true).catch(() => null)
      .then((bal) => sendJson(res, 200, { ok: true, balance: bal, ...publicSettings() }));
    return;
  }
  if (pathname === '/api/settings/models' && req.method === 'GET') {
    const provider = PROVIDERS.includes(url.searchParams.get('provider'))
      ? url.searchParams.get('provider') : readSettings().provider;
    listModelsFor(provider)
      .then((models) => sendJson(res, 200, {
        ok: true, provider, models, current: readSettings()[provider].model,
      }))
      .catch((err) => sendJson(res, err.code === 'NO_KEY' ? 400 : 502, { error: err.message }));
    return;
  }
  if (pathname === '/api/settings/test' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      // Kiểm tra nhà cung cấp được chọn; key/model vừa nhập được lưu trước khi gọi thật
      const cur = readSettings();
      if (parsed.provider === 'nov') {
        if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) cur.nov.apiKey = parsed.apiKey.trim();
        writeSettings(cur);
        try {
          const out = await testNov(cur.nov.apiKey);
          return sendJson(res, 200, { ok: true, provider: 'nov', model: out.model, costCredit: out.costCredit,
            balanceCredit: out.balanceCredit, balanceAt: out.balanceAt,
            message: 'Kết nối Nov AI thành công. Motion Control motion-2.6 và motion-3.0 đều khoảng ' + out.costCredit +
              ' Credit/video (kiểm tra bằng báo giá, không trừ tiền). Vào 🎬 Motion Control chọn nhà cung cấp Nov AI để tạo.',
            ...publicSettings() });
        } catch (err) {
          return sendJson(res, 502, { ok: false, provider: 'nov', error: err.message, ...publicSettings() });
        }
      }
      if (parsed.provider !== undefined && !PROVIDERS.includes(parsed.provider)) {
        return sendJson(res, 400, { ok: false, error: 'Nhà cung cấp này không còn trong app. Chọn Gemini hoặc Muse (AccGiaRe) rồi kiểm tra lại nhé.', ...publicSettings() });
      }
      const provider = PROVIDERS.includes(parsed.provider) ? parsed.provider : cur.provider;
      if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
        if (provider === 'muse') addMuseKey(cur.muse, parsed.apiKey.trim(), parsed.keyLabel);
        else cur[provider].apiKey = parsed.apiKey.trim();
      }
      if (typeof parsed.model === 'string' && parsed.model.trim()) {
        cur[provider].model = parsed.model.trim().replace(/^models\//, '').slice(0, 100);
      }
      cur.provider = provider;
      writeSettings(cur);
      try {
        if (provider === 'muse') {
          const { model, balance, message } = await testMuse();
          return sendJson(res, 200, {
            ok: true, provider, model, balance, message, ...publicSettings(),
          });
        }
        const { text, model } = await callGemini({
          system: 'Bạn là trợ lý kiểm tra kết nối. Trả lời thật ngắn.',
          user: 'Trả lời đúng một từ: OK',
        });
        return sendJson(res, 200, {
          ok: true, provider, model,
          message: 'Kết nối Gemini thành công với model ' + model + '. Nhân viên đã sẵn sàng làm việc thật.',
          reply: text.slice(0, 100),
          ...publicSettings(),
        });
      } catch (err) {
        return sendJson(res, 502, { ok: false, provider, error: err.message, ...publicSettings() });
      }
    });
  }

  /* ----- Nhóm chat chung toàn công ty ----- */
  if (pathname === '/api/company-chat' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...publicCompanyChat() });
  }
  if (pathname === '/api/company-chat' && req.method === 'POST') {
    return readJsonBody(req, res, 24 * 1024 * 1024, async (parsed) => {
      let message = String(parsed.message || '').trim().slice(0, 4000);
      let images;
      try { images = parseChatImages(parsed.images); }
      catch (err) { return sendJson(res, 400, { ok: false, error: err.message, code: err.code || 'BAD_IMAGE' }); }
      if (!message && !images.length) return sendJson(res, 400, { error: 'Nhập nội dung tin nhắn hoặc đính kèm ảnh trước nhé.' });
      if (!message) message = 'Cả đội xem ảnh đính kèm và nhận xét giúp mình nhé.';
      if (companyChatBusy) return sendJson(res, 409, { error: 'Nhóm đang có người trả lời tin trước, chờ một chút nhé.' });
      companyChatBusy = true;
      try {
        const out = await companyChatSend(message, images, null, String(parsed.replyToId || ''));
        return sendJson(res, 200, { ok: true, ...out });
      } catch (err) {
        return sendJson(res, 502, { ok: false, error: err.message, ...readCompanyChat() });
      } finally { companyChatBusy = false; }
    });
  }
  if (pathname === '/api/company-chat' && req.method === 'DELETE') {
    const data = readCompanyChat();
    for (const m of data.messages) {
      for (const im of m.images || []) {
        try { fs.unlinkSync(path.join(UPLOADS_DIR, path.basename(im.uploadId))); } catch (_) {}
      }
    }
    writeCompanyChat({ messages: [], members: data.members, settings: data.settings });
    return sendJson(res, 200, { ok: true, ...publicCompanyChat() });
  }

  if (pathname === '/api/company-chat/react' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const type = String(parsed.reaction || '');
      if (!['heart', 'like', 'haha'].includes(type)) {
        return sendJson(res, 400, { ok: false, error: 'Cảm xúc không hợp lệ (heart/like/haha).' });
      }
      const data = readCompanyChat();
      const msg = data.messages.find((m) => m.id === String(parsed.messageId || ''));
      if (!msg) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy tin nhắn để thả cảm xúc.' });
      msg.reactions = msg.reactions || [];
      const idx = msg.reactions.findIndex((x) => x.type === type && x.byId === 'giam-doc');
      if (idx >= 0) msg.reactions.splice(idx, 1); // bấm lại = bỏ cảm xúc
      else msg.reactions.push({ type, byId: 'giam-doc', byName: 'Huy — Giám đốc' });
      writeCompanyChat(data);
      return sendJson(res, 200, { ok: true, ...publicCompanyChat() });
    });
  }
  if (pathname === '/api/company-chat/retry' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      if (companyChatBusy) return sendJson(res, 409, { error: 'Nhóm đang có người trả lời, chờ một chút rồi thử lại.' });
      companyChatBusy = true;
      try {
        const out = await companyChatSend('', [], String(parsed.messageId || ''));
        return sendJson(res, 200, { ok: true, ...out });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      } finally { companyChatBusy = false; }
    });
  }
  if (pathname === '/api/company-chat/members' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const memberId = String(parsed.memberId || '');
      const action = String(parsed.action || '');
      const member = companyRoster().find((m) => m.id === memberId);
      if (!member) return sendJson(res, 404, { error: 'Không tìm thấy thành viên này trong nhóm.' });
      if (action === 'admin-toggle') {
        if (!MODERATOR_IDS.includes(memberId)) {
          return sendJson(res, 400, { error: 'Chỉ Muse và Gemini là Quản trị viên dưới Huy.' });
        }
        const chat = readCompanyChat();
        chat.settings.adminRights = moderatorRights(chat);
        chat.settings.adminRights[memberId] = !chat.settings.adminRights[memberId];
        const on = chat.settings.adminRights[memberId];
        chat.messages.push({ id: uid('cmsg'), role: 'staff', authorId: 'quan-ly',
          authorName: 'Minh Anh', authorRole: 'Quản lý', emoji: '🧭',
          content: '👑 Admin cao nhất Huy đã ' + (on ? 'BẬT' : 'TẮT') +
            ' quyền Quản trị viên của ' + member.name + ' trong nhóm.',
          at: Date.now(), images: [] });
        writeCompanyChat(chat);
        return sendJson(res, 200, { ok: true,
          message: (on ? 'Đã bật' : 'Đã tắt') + ' quyền Quản trị viên của ' + member.name + '.',
          ...publicCompanyChat() });
      }
      const map = { kick: 'kicked', mute: 'muted', unmute: 'active', invite: 'active' };
      if (!map[action]) return sendJson(res, 400, { error: 'Hành động không hợp lệ (kick/mute/unmute/invite/admin-toggle).' });
      const data = readCompanyChat();
      data.members[memberId] = { status: map[action] };
      const label = action === 'kick' ? 'đã bị Admin Huy đuổi khỏi nhóm'
        : action === 'mute' ? 'đã bị Admin Huy cấm chat (mute)'
        : action === 'invite' ? 'đã được Admin Huy mời lại vào nhóm'
        : 'đã được Admin Huy bật lại chat';
      data.messages.push({ id: uid('cmsg'), role: 'staff', authorId: 'quan-ly',
        authorName: 'Minh Anh', authorRole: 'Quản lý', emoji: '🧭',
        content: '📢 ' + member.name + ' (' + member.role + ') ' + label + '.',
        at: Date.now(), images: [] });
      writeCompanyChat(data);
      return sendJson(res, 200, { ok: true, message: member.name + ' ' + label + '.', ...publicCompanyChat() });
    });
  }
  if (pathname === '/api/company-chat/settings' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readCompanyChat();
      if (parsed.autoChat !== undefined) data.settings.autoChat = !!parsed.autoChat;
      if (['low', 'medium', 'high'].includes(parsed.frequency)) data.settings.frequency = parsed.frequency;
      writeCompanyChat(data);
      return sendJson(res, 200, { ok: true, ...publicCompanyChat() });
    });
  }
  if (pathname === '/api/company-chat/auto' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      if (companyChatBusy) return sendJson(res, 200, { ok: true, skipped: 'busy', ...publicCompanyChat() });
      companyChatBusy = true;
      try {
        const out = await companyChatAuto(String(parsed.event || '').trim().slice(0, 500));
        return sendJson(res, 200, { ok: true, ...out });
      } catch (err) {
        return sendJson(res, 200, { ok: true, skipped: 'error', error: err.message, ...publicCompanyChat() });
      } finally { companyChatBusy = false; }
    });
  }


  /* ----- Họp Zoom mô phỏng trong app ----- */
  if (pathname === '/api/zoom' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...publicZoom() });
  }
  if (pathname === '/api/zoom/start' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      try { return sendJson(res, 200, { ok: true, ...zoomStart(parsed.topic, parsed.inviteeIds) }); }
      catch (err) { return sendJson(res, err.status || 400, { ok: false, error: err.message }); }
    });
  }
  if (pathname === '/api/zoom/control' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      try {
        return sendJson(res, 200, { ok: true,
          ...zoomControl(String(parsed.action || ''), String(parsed.participantId || ''), parsed.value) });
      } catch (err) { return sendJson(res, err.status || 400, { ok: false, error: err.message }); }
    });
  }
  if (pathname === '/api/zoom/chat' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      try {
        const data = readMeetings(); const meeting = zoomRequireLive(data);
        const message = String(parsed.message || '').trim().slice(0, 2000);
        if (!message) return sendJson(res, 400, { ok: false, error: 'Nhập nội dung chat trong họp nhé.' });
        meeting.chat.push({ id: uid('zchat'), authorId: 'giam-doc',
          authorName: 'Huy — Giám đốc', emoji: '👔', content: message, at: Date.now() });
        writeMeetings(data);
        return sendJson(res, 200, { ok: true, ...publicZoom() });
      } catch (err) { return sendJson(res, err.status || 400, { ok: false, error: err.message }); }
    });
  }
  if (pathname === '/api/zoom/speak' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const message = String(parsed.message || '').trim().slice(0, 4000);
      if (!message) return sendJson(res, 400, { ok: false, error: 'Nhập câu hỏi/chủ đề để nhân viên phát biểu nhé.' });
      try { return sendJson(res, 200, { ok: true, ...await zoomSpeak(message) }); }
      catch (err) { return sendJson(res, err.status || 502, { ok: false, error: err.message, ...publicZoom() }); }
    });
  }
  if (pathname === '/api/zoom/minutes' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async () => {
      try { return sendJson(res, 200, { ok: true, ...await zoomGenerateMinutes() }); }
      catch (err) { return sendJson(res, err.status || 502, { ok: false, error: err.message, ...publicZoom() }); }
    });
  }
  if (pathname === '/api/zoom/minutes/approve' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, () => {
      try { return sendJson(res, 200, { ok: true, ...zoomApproveMinutes() }); }
      catch (err) { return sendJson(res, err.status || 400, { ok: false, error: err.message }); }
    });
  }

  /* ----- Phòng chatbot: chat trực tiếp Gemini / Muse ----- */
  if (pathname === '/api/chats' && req.method === 'GET') {
    const s = readSettings();
    return sendJson(res, 200, {
      chats: readChats(),
      models: { gemini: s.gemini.model, muse: s.muse.model },
      providers: publicSettings().providers,
    });
  }
  const chatAction = pathname.match(/^\/api\/chats\/(gemini|muse)$/);
  if (chatAction && req.method === 'POST') {
    const bot = chatAction[1];
    return readJsonBody(req, res, 24 * 1024 * 1024, async (parsed) => {
      let message = String(parsed.message || '').trim().slice(0, 4000);
      let images;
      try { images = parseChatImages(parsed.images); }
      catch (err) { return sendJson(res, 400, { ok: false, bot, error: err.message, code: err.code || 'BAD_IMAGE' }); }
      if (!message && !images.length) return sendJson(res, 400, { error: 'Nhập nội dung tin nhắn hoặc đính kèm ảnh trước nhé.' });
      if (!message) message = 'Hãy xem ảnh đính kèm và mô tả, nhận xét giúp mình nhé.';
      if (chatBusy.has(bot)) {
        return sendJson(res, 409, { error: CHAT_BOTS[bot].name + ' đang trả lời tin trước, chờ một chút nhé.' });
      }
      chatBusy.add(bot);
      try {
        const out = await chatWithBot(bot, message, images);
        return sendJson(res, 200, { ok: true, bot, ...out });
      } catch (err) {
        return sendJson(res, err.code === 'NO_KEY' || err.status === 400 ? 400 : 502, {
          ok: false, bot, error: err.message,
          code: err.code || null, chats: readChats(),
        });
      } finally {
        chatBusy.delete(bot);
      }
    });
  }
  if (chatAction && req.method === 'DELETE') {
    const bot = chatAction[1];
    const chats = readChats();
    for (const m of chats[bot]) {
      for (const im of m.images || []) {
        try { fs.unlinkSync(path.join(UPLOADS_DIR, path.basename(im.uploadId))); } catch (_) {}
      }
    }
    chats[bot] = [];
    writeChats(chats);
    return sendJson(res, 200, { ok: true, bot, chats });
  }


  /* ----- Phase 3: upload ảnh tham chiếu + kho media của Tiếp nhận video ----- */
  const uploadGet = pathname.match(/^\/api\/uploads\/([^/]+)$/);
  if (uploadGet && req.method === 'GET') {
    const file = path.join(UPLOADS_DIR, path.basename(decodeURIComponent(uploadGet[1])));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Không tìm thấy file đã tải lên');
    }
    const ext = path.extname(file).toLowerCase();
    const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Content-Length': fs.statSync(file).size });
    return fs.createReadStream(file).pipe(res);
  }
  if (pathname === '/api/uploads' && req.method === 'POST') {
    return readJsonBody(req, res, 64 * 1024 * 1024, (parsed) => {
      const dataUrl = String(parsed.dataUrl || '');
      const m = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif)|video\/(?:mp4|quicktime|webm)|audio\/(?:mpeg|wav|x-wav|ogg|flac|mp4|x-m4a|aac));base64,(.+)$/);
      if (!m) return sendJson(res, 400, { error: 'File không hợp lệ (ảnh PNG/JPG/WebP/GIF, video MP4/MOV/WebM hoặc âm thanh MP3/WAV/OGG/FLAC/M4A/AAC).' });
      const buf = Buffer.from(m[2], 'base64');
      const isVideo = m[1].startsWith('video/');
      const isAudio = m[1].startsWith('audio/');
      const max = isAudio ? 30 * 1024 * 1024 : 40 * 1024 * 1024;
      if (!buf.length || buf.length > max) {
        return sendJson(res, 400, { error: (isAudio ? 'Âm thanh quá lớn (tối đa 30MB)' : isVideo ? 'Video quá lớn (tối đa 40MB)' : 'Ảnh quá lớn (tối đa 40MB)') + ' hoặc bị trống.' });
      }
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      const ext = { 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
        'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
        'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/ogg': '.ogg',
        'audio/flac': '.flac', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac' }[m[1]] || '.jpg';
      const id = (isAudio ? 'ref-audio-' : isVideo ? 'motion-video-' : 'ref-') + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext;
      fs.writeFileSync(path.join(UPLOADS_DIR, id), buf);
      return sendJson(res, 201, { ok: true, uploadId: id, name: String(parsed.name || id).slice(0, 120), size: buf.length });
    });
  }
  if (pathname === '/api/media' && req.method === 'GET') {
    const media = publicMediaList();
    return sendJson(res, 200, { media, waiting: media.filter((x) => x.status === 'review').length });
  }
  if (pathname === '/api/media/receive-real-Muse' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const uploadId = path.basename(String(parsed.uploadId || ''));
      const file = path.join(UPLOADS_DIR, uploadId);
      if (!uploadId || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return sendJson(res, 400, { error: 'Chưa nhận được file video. Chọn lại file MP4 Muse thật đã gửi nhé.' });
      }
      const ext = path.extname(uploadId).toLowerCase();
      if (!['.mp4', '.mov', '.webm'].includes(ext)) {
        return sendJson(res, 400, { error: 'Chỉ nhận file video MP4/MOV/WebM từ Muse thật.' });
      }
      const buf = fs.readFileSync(file);
      if (!buf.length || buf.length > 40 * 1024 * 1024) {
        return sendJson(res, 400, { error: 'File video trống hoặc quá lớn (tối đa 40MB).' });
      }
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      const name = String(parsed.name || 'video-tu-claude-that.mp4').slice(0, 160);
      const media = readMedia();
      const dup = media.find((m) => m.hash === hash ||
        (m.fileName === name && m.size === buf.length && m.source === 'muse-real'));
      const replaceData = readReplace();
      const job = parsed.replaceJobId
        ? replaceData.jobs.find((j) => j.id === String(parsed.replaceJobId)) : null;
      if (dup) {
        return sendJson(res, 200, { ok: true, duplicate: true, media: media.map(publicMedia),
          entry: publicMedia(dup), ...publicReplace() });
      }
      const saved = saveResultFile(buf, { kind: 'video', title: 'Video tu Muse that ' + name.replace(/\.[^.]+$/, ''), ext });
      const width = Number(parsed.width) || null;
      const height = Number(parsed.height) || null;
      const entry = registerMedia({
        id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        type: 'video', source: 'muse-real', sourceLabel: 'Muse thật (chat)',
        creator: 'Muse của huy 1 (Trợ lý chính · Thay mẫu)', creatorId: 'muse-cua-huy-1',
        origin: job ? 'replace-real-Muse' : 'real-Muse', taskId: null,
        replaceJobId: job ? job.id : null,
        prompt: job ? ('Video thay mẫu do Muse thật làm theo hồ sơ phân tích đã duyệt.\n' + (job.analysis || '')).slice(0, 4000)
          : 'Video do Muse thật gửi trong chat, Huy nhận vào kho.',
        model: 'Muse thật (chat)', filePath: saved.rel, fileName: path.basename(saved.rel),
        originalName: name, size: buf.length, hash,
        width, height, codec: videoCodec(buf),
        duration: Number(parsed.duration) || null,
        aspect: width && height ? (width > height ? '16:9' : width < height ? '9:16' : '1:1') : '9:16',
        status: 'review', createdAt: Date.now(), providerJobId: null,
      });
      if (job) {
        const tasks = readTasks();
        const task = {
          id: uid('viec'), title: '🎞 Thay mẫu video (Muse thật làm)' +
            (job.videoTitle ? ': ' + job.videoTitle.slice(0, 70) : ''),
          note: job.note || '', assignee: 'muse-cua-huy-1', status: 'review',
          createdAt: Date.now(), result: '🎬 Video do Muse thật làm, Huy đã nhận vào kho Bảo Trâm chờ duyệt.',
          error: '', runState: null, attempts: [], feedback: '', parentId: null,
          kind: 'video', mediaSource: 'muse-real', aspect: entry.aspect, duration: entry.duration,
          refUploadId: job.imageUploadId, refVideoUploadId: job.videoUploadId,
          tiktokUrl: job.tiktokUrl || '', motionColumnId: null, replaceJobId: job.id,
          mediaId: entry.id, providerJobId: null, providerJobKind: null,
          mediaStatus: '📥 Tiếp nhận video đã nhận', origin: 'replace-real-Muse',
          creatorName: 'Muse của huy 1 (Trợ lý chính · Thay mẫu)', costConfirmed: true,
        };
        tasks.unshift(task); writeTasks(tasks);
        entry.taskId = task.id;
        const m2 = readMedia();
        const e2 = m2.find((m) => m.id === entry.id);
        if (e2) { e2.taskId = task.id; writeMedia(m2); }
        job.taskIds = [...(job.taskIds || []), task.id];
        job.mergedMediaId = entry.id;
        job.status = 'review'; job.error = '';
        replaceChat(replaceData, 'assistant',
          '📥 Em đã nhận video Muse thật làm vào kho của Bảo Trâm, gắn với việc thay mẫu này, chờ sếp duyệt. Xem preview ngay trong app nhé!');
        writeReplace(replaceData);
      }
      socialAutoPost('tiep-nhan-video',
        '📥 Mình vừa nhận video mới từ Muse thật (chat), đã kiểm tra và lưu vào kho ket-qua. Chờ sếp Huy duyệt nhé! 🎬',
        { eventKey: 'media-' + entry.id, mediaId: entry.id, tags: ['#KhoVideo'] });
      return sendJson(res, 201, { ok: true, duplicate: false,
        media: publicMediaList(), entry: publicMedia(entry), ...publicReplace() });
    });
  }

  const mediaEdit = pathname.match(/^\/api\/media\/([^/]+)\/edit$/);
  if (mediaEdit && req.method === 'POST') {
    const mediaId = decodeURIComponent(mediaEdit[1]);
    return readJsonBody(req, res, 65536, (parsed) => {
      const entry = readMedia().find((x) => x.id === mediaId);
      if (!entry) return sendJson(res, 404, { error: 'Không tìm thấy ảnh/video này trong kho.' });
      if (!['image', 'video'].includes(entry.type)) return sendJson(res, 400, { error: 'Chỉ sửa được ảnh/video kết quả.' });
      const isVideo = entry.type === 'video';
      const kindLabel = isVideo ? 'video' : 'ảnh';
      const instruction = String(parsed.instruction || '').trim().slice(0, 4000);
      if (!instruction) return sendJson(res, 400, { error: 'Viết lỗi/yêu cầu sửa vào ô nhé — Huy viết gì em sửa đấy.' });
      const editRefUploadId = parsed.refUploadId ? path.basename(String(parsed.refUploadId)) : null;
      if (editRefUploadId && !readUpload(editRefUploadId)) {
        return sendJson(res, 400, { error: 'Ảnh tham chiếu chưa tải lên được. Up lại ảnh rồi bấm Tạo lại bản sửa nhé.' });
      }
      const duration = isVideo ? ([5, 8, 10].includes(Number(entry.duration)) ? Number(entry.duration)
        : Math.max(5, Math.min(10, Math.round(Number(entry.duration) || 10)))) : null;
      const source = isVideo ? 'muse' : (entry.source === 'gemini' ? 'gemini' : 'muse');
      if (!parsed.confirmCost) {
        const est = mediaCostEstimate(entry.type, duration, source);
        return sendJson(res, 409, { error: 'Tạo lại bản sửa sẽ tốn một lượt tạo ' + kindLabel + '. ' + est.text,
          needConfirmCost: true, estimate: est });
      }
      const full = path.normalize(path.join(RESULTS_DIR, entry.filePath));
      if (!full.startsWith(RESULTS_DIR) || !fs.existsSync(full)) {
        return sendJson(res, 404, { error: 'File ' + kindLabel + ' gốc không còn trong thư mục ket-qua nên chưa sửa được.' });
      }
      const rootMediaId = entry.rootMediaId || entry.id;
      const version = Math.max(...readMedia()
        .filter((x) => x.type === entry.type && (x.rootMediaId || x.id) === rootMediaId)
        .map((x) => x.version || 1)) + 1;
      const origTask = entry.taskId ? readTasks().find((t) => t.id === entry.taskId) : null;
      let refUploadId = editRefUploadId;
      let refUploadIds = editRefUploadId ? [editRefUploadId] : [];
      let refVideoUploadId = null;
      if (isVideo) {
        refVideoUploadId = saveUploadBuffer(fs.readFileSync(full), 'edit-video',
          path.extname(full).toLowerCase() || '.mp4');
      } else {
        const origUploadId = saveUploadBuffer(fs.readFileSync(full), 'edit-image',
          path.extname(full).toLowerCase() || '.png');
        refUploadIds = [origUploadId, ...(editRefUploadId ? [editRefUploadId] : [])];
        refUploadId = origUploadId;
      }
      const task = {
        id: uid('viec'), title: '✏️ Sửa ' + kindLabel + ' v' + version + ': ' + instruction.slice(0, 100),
        note: instruction, assignee: entry.creatorId || 'tiep-nhan-video',
        status: 'doing', createdAt: Date.now(), result: '', error: '', runState: null,
        attempts: [], feedback: '', parentId: entry.taskId || null,
        kind: entry.type, mediaSource: source, aspect: entry.aspect || '9:16', duration,
        quality: (origTask && origTask.quality) || (isVideo ? '1080p' : null),
        refUploadId, refUploadIds, editRefUploadId, refVideoUploadId, origin: 'media-edit',
        editSourceOrigin: (origTask && (origTask.editSourceOrigin || origTask.origin)) || entry.origin || '',
        parentMediaId: entry.id, rootMediaId, version, editInstruction: instruction,
        motionColumnId: (origTask && origTask.motionColumnId) || null,
        replaceJobId: (origTask && origTask.replaceJobId) || null,
        productName: entry.productName || '', productLink: entry.productLink || '',
        trendName: entry.trendName || '', trendLink: entry.trendLink || '',
        characterName: entry.characterName || '',
        mediaId: null, providerJobId: null, providerJobKind: null,
        mediaStatus: '✏️ Đang tạo lại bản sửa ' + kindLabel + ' v' + version + '…',
        creatorName: 'Bảo Trâm (Tiếp nhận video)', costConfirmed: true,
      };
      const tasks = readTasks(); tasks.unshift(task); writeTasks(tasks);
      if (task.motionColumnId) {
        const md = readMotion(); const col = md.columns.find((c) => c.id === task.motionColumnId);
        if (col) { col.taskIds = [task.id, ...(col.taskIds || [])].slice(0, 40); writeMotion(md); }
      }
      if (task.replaceJobId) {
        const rd = readReplace(); const job = rd.jobs.find((x) => x.id === task.replaceJobId);
        if (job) { job.taskIds = [task.id, ...(job.taskIds || [])].slice(0, 40); writeReplace(rd); }
      }
      enqueueRun(task.id, {});
      return sendJson(res, 201, { ok: true, task, version,
        estimate: mediaCostEstimate(entry.type, duration, source),
        message: '✏️ Đang tạo lại bản sửa ' + kindLabel + ' v' + version + ' theo lỗi/yêu cầu của Huy' +
          (editRefUploadId ? ' kèm ảnh tham chiếu' : '') +
          '. Xong bản sửa hiện ngay dưới/chuỗi phiên bản và vào kho Bảo Trâm Chờ duyệt cạnh bản gốc, giữ nguyên bản gốc. ' +
          (isVideo ? 'Lưu ý AI tạo lại theo yêu cầu chứ không sửa từng khung hình tuyệt đối.' : 'AI sửa đúng phần Huy viết, phần còn lại giữ như ảnh gốc.') });
    });
  }
  const mediaAutoReview = pathname.match(/^\/api\/media\/([^/]+)\/auto-review$/);
  if (mediaAutoReview && req.method === 'POST') {
    const mediaId = decodeURIComponent(mediaAutoReview[1]);
    return readJsonBody(req, res, 24 * 1024 * 1024, async (parsed) => {
      const entry = readMedia().find((x) => x.id === mediaId);
      if (!entry) return sendJson(res, 404, { error: 'Không tìm thấy media này trong kho.' });
      if (entry.status === 'done') {
        return sendJson(res, 200, { ok: true, entry: publicMedia(entry),
          message: 'Kết quả này đã Đã duyệt rồi.', media: publicMediaList() });
      }
      const updated = await autoReviewMedia(mediaId, { force: true, frames: parsed.frames });
      const ar = (updated && updated.autoReview) || {};
      const message = ar.state === 'approved'
        ? '🧡 Muse đã đối chiếu và tự duyệt kết quả này' + (ar.score !== null && ar.score !== undefined ? ' (' + ar.score + '/10)' : '') + '.'
        : ar.state === 'rejected'
          ? '⚠️ Muse báo kết quả chưa đúng: ' + ((ar.issues || []).join('; ') || ar.reason || '') +
            ' Chưa duyệt — dùng ô chỉnh sửa ngay dưới để tạo lại (qua cổng xác nhận chi phí).'
          : '⏳ ' + (ar.reason || 'Chờ Muse duyệt.');
      return sendJson(res, 200, { ok: true, entry: updated ? publicMedia(updated) : null,
        message, media: publicMediaList(), tasks: readTasks() });
    });
  }
  const mediaAction = pathname.match(/^\/api\/media\/([^/]+)\/(approve|redo)$/);
  if (mediaAction && req.method === 'POST') {
    const mediaId = decodeURIComponent(mediaAction[1]);
    const action = mediaAction[2];
    return readJsonBody(req, res, 65536, (parsed) => {
      const media = readMedia();
      const entry = media.find((x) => x.id === mediaId);
      if (!entry) return sendJson(res, 404, { error: 'Không tìm thấy media này trong kho.' });
      if (action === 'approve') {
        entry.status = 'done';
        writeMedia(media);
        if (entry.taskId) updateTask(entry.taskId, { status: 'done', mediaStatus: '✓ Đã duyệt' });
        return sendJson(res, 200, { ok: true, media: media.map(publicMedia), tasks: readTasks() });
      }
      const feedback = String(parsed.feedback || '').trim().slice(0, 2000);
      if (!feedback) return sendJson(res, 400, { error: 'Nhập góp ý để tạo lại đúng ý bạn.' });
      if (!parsed.confirmCost) {
        const est = mediaCostEstimate(entry.type, entry.duration, entry.source);
        return sendJson(res, 409, { error: 'Tạo lại sẽ tốn thêm một lượt tạo. ' + est.text, needConfirmCost: true, estimate: est });
      }
      const task = readTasks().find((t) => t.id === entry.taskId);
      if (!task) return sendJson(res, 404, { error: 'Không tìm thấy việc gốc của media này để làm lại.' });
      entry.status = 'redo';
      writeMedia(media);
      clearMotionRecoveryTimer(task.id);
      updateTask(task.id, { status: 'doing', feedback, providerJobId: null, costConfirmed: true,
        uncertainCreate: false, safeNewAttempt: false, providerIdempotencyKey: null,
        providerAttempt: Number(task.providerAttempt || 0) + 1,
        recoveryState: null, nextRecoveryAt: null, uncertainSince: null, firstSubmittedAt: null });
      const queued = enqueueRun(task.id, { feedback });
      return sendJson(res, 200, { ok: true, queued, media: media.map(publicMedia), tasks: readTasks() });
    });
  }
  const mediaDelete = pathname.match(/^\/api\/media\/([^/]+)$/);
  if (mediaDelete && req.method === 'DELETE') {
    const mediaId = decodeURIComponent(mediaDelete[1]);
    const media = readMedia();
    const entry = media.find((x) => x.id === mediaId);
    if (!entry) return sendJson(res, 404, { error: 'Không tìm thấy media này trong kho.' });
    try {
      const full = path.normalize(path.join(RESULTS_DIR, entry.filePath));
      if (full.startsWith(RESULTS_DIR) && fs.existsSync(full)) fs.unlinkSync(full);
    } catch (_) {}
    const next = media.filter((x) => x.id !== mediaId);
    writeMedia(next);
    if (entry.taskId) {
      const t = readTasks().find((x) => x.id === entry.taskId);
      if (t && t.mediaId === mediaId) updateTask(t.id, { mediaId: null, mediaStatus: '🗑 Đã xóa khỏi kho' });
    }
    return sendJson(res, 200, { ok: true, media: next.map(publicMedia), tasks: readTasks() });
  }
  /* Chatbot tạo ảnh/video: job card trong chat + giao cho Tiếp nhận video */
  const chatMedia = pathname.match(/^\/api\/chats\/(gemini|muse)\/media$/);
  if (chatMedia && req.method === 'POST') {
    const bot = chatMedia[1];
    return readJsonBody(req, res, 65536, (parsed) => {
      const kind = parsed.kind === 'video' ? 'video' : 'image';
      const prompt = String(parsed.prompt || '').trim().slice(0, 4000);
      if (!prompt) return sendJson(res, 400, { error: 'Nhập nội dung muốn tạo vào ô chat trước nhé.' });
      if (kind === 'video' && bot === 'gemini') {
        return sendJson(res, 400, {
          error: 'Gemini không tạo video trong app này (Veo đã ngừng). Video đi qua Muse (AccGiaRe) — chuyển sang tab Muse nhé.',
          switchToMuse: true,
        });
      }
      const source = kind === 'video' ? 'muse' : bot;
      const duration = [5, 8, 10].includes(Number(parsed.duration)) ? Number(parsed.duration) : 5;
      if (!parsed.confirmCost) {
        const est = mediaCostEstimate(kind, duration, source);
        return sendJson(res, 409, { error: 'Cần Huy xác nhận chi phí trước khi tạo. ' + est.text, needConfirmCost: true, estimate: est });
      }
      const task = {
        id: 'viec-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        title: (kind === 'video' ? '🎬 Video: ' : '🖼 Ảnh: ') + prompt.slice(0, 120),
        note: prompt, assignee: bot, status: 'doing', createdAt: Date.now(),
        result: '', error: '', runState: null, attempts: [], feedback: '', parentId: null,
        kind, mediaSource: source,
        aspect: ['9:16', '16:9', '1:1'].includes(parsed.aspect) ? parsed.aspect : '9:16',
        duration, refUploadId: parsed.refUploadId ? String(parsed.refUploadId).slice(0, 120) : null,
        mediaId: null, providerJobId: null, providerJobKind: null, mediaStatus: '',
        origin: 'chat', creatorName: bot === 'gemini' ? 'Gemini' : 'Muse', costConfirmed: true,
      };
      const tasks = readTasks();
      tasks.unshift(task);
      writeTasks(tasks);
      const chats = readChats();
      chats[bot] = [...chats[bot],
        { role: 'user', content: (kind === 'video' ? '🎬 Tạo video: ' : '🖼 Tạo ảnh: ') + prompt, at: Date.now(), mediaId: null, mediaTaskId: task.id },
        { role: 'assistant', content: (kind === 'video' ? '🎬 Đang tạo video cho sếp…' : '🖼 Đang tạo ảnh cho sếp…') +
          ' Xong mình giao cho Tiếp nhận video và gửi bản xem ngay tại đây.', at: Date.now(), mediaId: null, mediaTaskId: task.id },
      ].slice(-200);
      writeChats(chats);
      enqueueRun(task.id, {});
      return sendJson(res, 201, { ok: true, task, chats: readChats(), tasks: readTasks() });
    });
  }

  /* ----- Chạy việc bằng AI ----- */
  const taskAction = pathname.match(/^\/api\/tasks\/([^/]+)\/(run|cancel|approve|redo)$/);
  if (taskAction && req.method === 'POST') {
    const id = decodeURIComponent(taskAction[1]);
    const action = taskAction[2];
    return readJsonBody(req, res, 65536, (parsed) => {
      const task = readTasks().find((t) => t.id === id);
      if (!task) return sendJson(res, 404, { error: 'Không tìm thấy việc này' });
      if (action === 'run') {
        if (!task.assignee) {
          return sendJson(res, 400, { error: 'Việc chưa có người nhận. Chọn nhân viên trong Bảng việc trước nhé.' });
        }
        if ((task.kind === 'image' || task.kind === 'video') && !parsed.confirmCost) {
          const source = (task.assignee === 'muse-cua-huy-1' || task.replaceJobId) ? 'muse'
            : (task.kind === 'video' && task.mediaSource === 'nov') ? 'nov'
            : task.kind === 'video' ? 'muse'
            : (['gemini', 'muse'].includes(task.mediaSource) ? task.mediaSource : 'muse');
          const est = source === 'nov'
            ? { costB: null, costCredit: novModelCost(task.novModel),
                text: novModelLabel(task.novModel) + ' khoảng ' + novModelCost(task.novModel) + ' Credit/video (lỗi được hoàn Credit theo Nov AI).' }
            : mediaCostEstimate(task.kind, task.duration, source,
            task.refVideoUploadId ? (task.refVideoSeconds || task.duration) : 0);
          return sendJson(res, 409, { error: 'Cần Huy xác nhận chi phí trước khi tạo ' +
            (task.kind === 'video' ? 'video' : 'ảnh') + '. ' + est.text, needConfirmCost: true, estimate: est });
        }
        if (task.kind === 'image' || task.kind === 'video') updateTask(id, { costConfirmed: true });
        clearMotionRecoveryTimer(id); // chay tay ngay, khong chay doi voi vong nen
        if (task.uncertainCreate) updateTask(id, { autoRecoveryStopped: false, nextRecoveryAt: null });
        const queued = enqueueRun(id, { split: !!parsed.split, autoRun: parsed.autoRun !== false, resume: !!parsed.resume });
        return sendJson(res, 200, {
          ok: true, queued,
          message: queued ? 'Đã xếp việc vào hàng đợi, nhân viên bắt đầu làm ngay khi tới lượt.'
            : 'Việc này đang chạy / đang xếp hàng rồi.',
          tasks: readTasks(),
        });
      }
      if (action === 'cancel') {
        const qi = runQueue.findIndex((q) => q.taskId === id);
        if (qi >= 0) runQueue.splice(qi, 1);
        const controller = running.get(id);
        if (controller) controller.abort();
        clearMotionRecoveryTimer(id);
        updateTask(id, { runState: null, error: '', autoRecoveryStopped: true,
          recoveryState: 'stopped', nextRecoveryAt: null });
        return sendJson(res, 200, { ok: true, tasks: readTasks() });
      }
      if (action === 'approve') {
        updateTask(id, { status: 'done', runState: null, error: '' });
        socialAutoPost(task.assignee || 'quan-ly', '🎉 Sếp Huy đã duyệt xong việc "' + task.title + '"! Cảm ơn cả nhà đã ủng hộ đội Văn Phòng AI.', { eventKey: 'task-approved-' + id, tags: ['#VanPhongAI'] });
        return sendJson(res, 200, { ok: true, tasks: readTasks() });
      }
      if (action === 'redo') {
        const feedback = String(parsed.feedback || '').trim().slice(0, 2000);
        if (!feedback) return sendJson(res, 400, { error: 'Nhập góp ý để nhân viên làm lại đúng ý bạn.' });
        if (!task.assignee) return sendJson(res, 400, { error: 'Việc chưa có người nhận để làm lại.' });
        if ((task.kind === 'image' || task.kind === 'video') && !parsed.confirmCost) {
          const source = (task.assignee === 'muse-cua-huy-1' || task.replaceJobId) ? 'muse'
            : (task.kind === 'video' && task.mediaSource === 'nov') ? 'nov'
            : task.kind === 'video' ? 'muse'
            : (['gemini', 'muse'].includes(task.mediaSource) ? task.mediaSource : 'muse');
          const est = source === 'nov'
            ? { costB: null, costCredit: novModelCost(task.novModel),
                text: novModelLabel(task.novModel) + ' khoảng ' + novModelCost(task.novModel) + ' Credit/video (lỗi được hoàn Credit theo Nov AI).' }
            : mediaCostEstimate(task.kind, task.duration, source,
            task.refVideoUploadId ? (task.refVideoSeconds || task.duration) : 0);
          return sendJson(res, 409, { error: 'Làm lại ' + (task.kind === 'video' ? 'video' : 'ảnh') +
            ' sẽ tốn thêm một lượt tạo. ' + est.text, needConfirmCost: true, estimate: est });
        }
        clearMotionRecoveryTimer(id);
        updateTask(id, { status: 'doing', feedback, providerJobId: null, providerSource: null, uncertainCreate: false, costConfirmed: true,
          providerIdempotencyKey: null, providerAttempt: Number(task.providerAttempt || 0) + 1,
          recoveryState: null, nextRecoveryAt: null, uncertainSince: null, firstSubmittedAt: null });
        const queued = enqueueRun(id, { feedback });
        return sendJson(res, 200, { ok: true, queued, tasks: readTasks() });
      }
      return sendJson(res, 400, { error: 'Hành động không hợp lệ' });
    });
  }

  if (pathname === '/api/tasks' && req.method === 'GET') {
    return sendJson(res, 200, { tasks: readTasks() });
  }

  if (pathname === '/api/tasks' && (req.method === 'PUT' || req.method === 'POST')) {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 2 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      let parsed;
      try { parsed = JSON.parse(body); } catch (_) { return sendJson(res, 400, { error: 'JSON không hợp lệ' }); }
      const tasks = cleanTasks(parsed.tasks);
      if (!tasks) return sendJson(res, 400, { error: 'Danh sách việc không hợp lệ' });
      // Không để bản sao cũ từ trình duyệt ghi đè kết quả AI server vừa làm xong
      const existing = new Map(readTasks().map((t) => [t.id, t]));
      tasks.forEach((t) => {
        const old = existing.get(t.id);
        if (old && ((old.attempts || []).length > (t.attempts || []).length ||
            (old.result && !t.result) || old.runState === 'running' || old.runState === 'queued')) {
          t.result = old.result; t.attempts = old.attempts;
          t.runState = old.runState; t.error = old.error;
          if (old.runState === 'running' || old.runState === 'queued') t.status = old.status;
          else if (old.status === 'review' && t.status === 'doing' && old.result) t.status = 'review';
          t.mediaId = old.mediaId; t.providerJobId = old.providerJobId;
          t.providerJobKind = old.providerJobKind; t.mediaStatus = old.mediaStatus;
        }
      });
      writeTasks(tasks);
      return sendJson(res, 200, { ok: true, count: tasks.length });
    });
    return;
  }

  if (pathname === '/api/staff' && req.method === 'GET') {
    return sendJson(res, 200, { staff: readStaff(), maxStaff: MAX_STAFF });
  }

  if (pathname === '/api/staff' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      let parsed;
      try { parsed = JSON.parse(body); } catch (_) { return sendJson(res, 400, { error: 'JSON không hợp lệ' }); }
      const staff = readStaff();
      if (staff.length >= MAX_STAFF) {
        return sendJson(res, 409, { error: 'Hết bàn trống rồi (tối đa ' + MAX_STAFF + ' nhân viên). Sa thải bớt hoặc chờ bản mở rộng văn phòng.' });
      }
      const { member, error } = cleanStaffMember(parsed, staff);
      if (error) return sendJson(res, 409, { error });
      staff.push(member);
      writeStaff(staff);
      return sendJson(res, 201, { ok: true, member, staff });
    });
    return;
  }

  if (pathname === '/api/staff/reset' && req.method === 'POST') {
    const current = readStaff();
    const defaultIds = new Set(DEFAULT_STAFF.map((s) => s.id));
    const removedIds = current.filter((s) => !defaultIds.has(s.id)).map((s) => s.id);
    writeStaff(DEFAULT_STAFF.map((s) => ({ ...s })));
    const moved = releaseTasksOf(removedIds);
    return sendJson(res, 200, { ok: true, staff: readStaff(), movedTasks: moved });
  }

  const staffDelete = pathname.match(/^\/api\/staff\/([^/]+)$/);
  if (staffDelete && req.method === 'DELETE') {
    const id = decodeURIComponent(staffDelete[1]);
    const staff = readStaff();
    if (!staff.some((s) => s.id === id)) return sendJson(res, 404, { error: 'Không tìm thấy nhân viên này' });
    if (staff.length <= 1) return sendJson(res, 409, { error: 'Không sa thải được: văn phòng phải còn ít nhất 1 nhân viên.' });
    const next = staff.filter((s) => s.id !== id);
    writeStaff(next);
    const moved = releaseTasksOf([id]);
    return sendJson(res, 200, { ok: true, staff: next, movedTasks: moved });
  }


  /* ----- Phase 5: mạng xã hội văn phòng + người ngoài mô phỏng ----- */

  /* ----- Phase 5: Motion Control / Sản phẩm win / Bắt trend ----- */
  if (pathname === '/api/motion' && req.method === 'GET') {
    return sendJson(res, 200, publicMotion());
  }


  if (pathname === '/api/motion/studio' && req.method === 'POST') {
    return readJsonBody(req, res, 262144, (parsed) => {
      const mode = ['image-text-video', 'outfit-change', 'text-image'].includes(parsed.mode) ? parsed.mode : null;
      if (!mode) return sendJson(res, 400, { error: 'Chế độ Studio không hợp lệ (Ảnh + Text = Video / Thay trang phục / Text → Ảnh).' });
      const prompt = String(parsed.prompt || '').trim().slice(0, 4000);
      if (mode !== 'outfit-change' && !prompt) {
        return sendJson(res, 400, { error: 'Viết prompt mô tả ' + (mode === 'image-text-video' ? 'chuyển động/góc máy/âm thanh cho video' : 'bức ảnh muốn tạo') + ' nhé.' });
      }
      const provider = ['gemini', 'muse'].includes(parsed.provider) ? parsed.provider : 'muse';
      const aspect = (mode === 'image-text-video'
        ? ['9:16', '16:9', '1:1', '4:5'] : ['9:16', '16:9', '1:1', '3:4', '4:3'])
        .includes(parsed.aspect) ? parsed.aspect : '9:16';
      const quality = ['720p', '1080p', '2K'].includes(parsed.quality) ? parsed.quality : '1080p';
      const duration = [5, 8, 10, 15].includes(Number(parsed.duration)) ? Number(parsed.duration) : 10;
      const cleanRefs = (arr) => (Array.isArray(arr) ? arr : [])
        .map((x) => path.basename(String(x))).filter((id) => readUpload(id)).slice(0, 8);
      let refUploadIds = cleanRefs(parsed.refUploadIds);
      const outfitIds = (Array.isArray(parsed.outfitUploadIds) ? parsed.outfitUploadIds : [])
        .map((x) => path.basename(String(x))).filter((id) => readUpload(id)).slice(0, 120);
      const outfitProducts = (Array.isArray(parsed.outfitProducts) ? parsed.outfitProducts : [])
        .slice(0, 120).map((x) => ({ productName: String((x && x.productName) || '').trim().slice(0, 240),
          productLink: /^https?:\/\//.test(String((x && x.productLink) || '')) ? String(x.productLink).trim().slice(0, 600) : '' }));
      const productName = String(parsed.productName || '').trim().slice(0, 240);
      const productLink = /^https?:\/\//.test(String(parsed.productLink || ''))
        ? String(parsed.productLink).trim().slice(0, 600) : '';
      let characterName = '';
      const chars = { 'hai-anh': { name: 'Hải Anh', file: 'hai-anh-face.png' },
        'ha-vii': { name: 'Hạ Vii', file: 'ha-vii-face.png' } };
      if (mode !== 'outfit-change' && parsed.character && chars[parsed.character]) {
        const asset = path.join(PUBLIC, 'assets', chars[parsed.character].file);
        if (!fs.existsSync(asset)) return sendJson(res, 500, { error: 'Thiếu ảnh mặt tham chiếu nhân vật trong app.' });
        refUploadIds = [saveUploadBuffer(fs.readFileSync(asset), 'character-' + parsed.character, '.png'),
          ...refUploadIds].slice(0, 8);
        characterName = chars[parsed.character].name;
      }
      if (mode === 'image-text-video' && !refUploadIds.length) {
        return sendJson(res, 400, { error: 'Ảnh + Text = Video cần một ảnh tham chiếu (hoặc chọn nhân vật Hải Anh/Hạ Vii).' });
      }
      if (mode === 'outfit-change') refUploadIds = refUploadIds.slice(0, 1);
      if (mode === 'outfit-change' && (!refUploadIds.length || !outfitIds.length)) {
        return sendJson(res, 400, { error: 'Thay trang phục cần ảnh mẫu + ít nhất một ảnh trang phục (mỗi trang phục tạo một ảnh riêng).' });
      }
      const count = mode === 'outfit-change' ? outfitIds.length
        : Math.max(1, Math.min(8, Number(parsed.count) || 1));
      const kind = mode === 'image-text-video' ? 'video' : 'image';
      const segCount = mode === 'image-text-video' && duration === 15 ? 2 : 1;
      const est = mediaCostEstimate(kind, mode === 'image-text-video'
        ? Math.min(duration, 10) : 0, provider);
      const total = estimateTotal(est, count * segCount);
      const totalB = total.costB;
      if (!parsed.confirmCost) {
        return sendJson(res, 409, { error: 'Cần Huy xác nhận chi phí trước khi tạo. Ước tính khoảng ' + estimateTotalText(total) +
          ' cho TỔNG ' + count + ' luồng' + (mode === 'outfit-change'
            ? ' (1 ảnh mẫu × ' + outfitIds.length + ' ảnh trang phục trong cùng 1 ô, mỗi trang phục 1 luồng 1 ảnh kết quả, chạy đa luồng song song)'
            : ' ' + (kind === 'video' ? 'video' : 'ảnh')) +
          (segCount > 1 ? ' (15s = đoạn 10s + 5s nối tiếp)' : '') + '.',
          needConfirmCost: true, estimate: { ...total, text: est.text, provider } });
      }
      const modeLabel = mode === 'image-text-video' ? 'Ảnh + Text = Video'
        : mode === 'outfit-change' ? 'Thay trang phục' : 'Text → Ảnh';
      const tasks = readTasks(); const made = [];
      const segDurations = segCount > 1 ? [10, 5] : [duration];
      for (let i = 0; i < count; i++) {
       for (let seg = 0; seg < segDurations.length; seg++) {
        const refs = mode === 'outfit-change'
          ? [refUploadIds[0], outfitIds[i]] : refUploadIds;
        const task = {
          id: uid('viec'),
          title: (kind === 'video' ? '🎬 ' : '🖼 ') + modeLabel +
            (mode === 'outfit-change' ? ' · luồng ' + (i + 1) + '/' + count : '') +
            (((outfitProducts[i] && outfitProducts[i].productName) || productName)
              ? ' · 🛍 ' + ((outfitProducts[i] && outfitProducts[i].productName) || productName).slice(0, 80) : '') +
            (count > 1 ? ' #' + (i + 1) : '') +
            (segDurations.length > 1 ? ' · đoạn ' + (seg + 1) + '/' + segDurations.length : '') +
            (prompt ? ': ' + prompt.slice(0, 80) : ''),
          note: prompt, assignee: 'motion-control', status: 'doing',
          createdAt: Date.now() + made.length, result: '', error: '', runState: null,
          attempts: [], feedback: '', parentId: null, kind, mediaSource: provider,
          aspect, quality, duration: kind === 'video' ? segDurations[seg] : null,
          segment: seg + 1, segments: segDurations.length,
          refUploadId: refs[0] || null, refUploadIds: refs,
          origin: mode === 'text-image' ? 'motion-image' : 'studio-' + mode,
          characterName,
          productName: (outfitProducts[i] && outfitProducts[i].productName) || productName,
          productLink: (outfitProducts[i] && outfitProducts[i].productLink) || productLink,
          outfitUploadId: mode === 'outfit-change' ? outfitIds[i] : null,
          outfitIndex: mode === 'outfit-change' ? i + 1 : null,
          outfitCount: mode === 'outfit-change' ? count : null,
          mediaId: null, providerJobId: null, providerJobKind: null,
          mediaStatus: mode === 'outfit-change'
            ? '🖼 Luồng ' + (i + 1) + '/' + count + ' đang tạo ảnh trang phục…'
            : kind === 'video' ? '🎬 Đang tạo video…' : '🖼 Đang tạo ảnh…',
          creatorName: 'Thanh Tùng (Motion Control)', costConfirmed: true,
        };
        tasks.unshift(task); made.push(task);
       }
      }
      writeTasks(tasks);
      made.forEach((t) => enqueueRun(t.id, {}));
      return sendJson(res, 201, { ok: true, tasks: made, mode, estimate: { ...total, provider }, ...publicMotion(),
        message: mode === 'outfit-change'
          ? '▶ Đang chạy đa luồng ' + count + ' luồng song song trong cùng 1 ô: 1 ảnh mẫu × ' + count +
            ' ảnh trang phục, mỗi trang phục 1 ảnh kết quả, giữ người mẫu/background/khung hình ảnh mẫu chỉ thay trang phục. Xong giao Bảo Trâm vào kho chờ duyệt.'
          : '▶ Đang tạo ' + count + (kind === 'video' ? ' video' : ' ảnh') + ' (' + modeLabel + ', ' + aspect +
          (kind === 'video' ? ', ' + duration + 's, ' + quality : '') +
          '). Xong giao Bảo Trâm vào kho chờ duyệt.' });
    });
  }
  if (pathname === '/api/motion/image' && req.method === 'POST') {
    return readJsonBody(req, res, 262144, (parsed) => {
      const prompt = String(parsed.prompt || '').trim().slice(0, 4000);
      if (!prompt) return sendJson(res, 400, { error: 'Viết mô tả ảnh Huy muốn tạo vào ô prompt nhé.' });
      const provider = ['gemini', 'muse'].includes(parsed.provider) ? parsed.provider : 'muse';
      const aspect = ['9:16', '16:9', '1:1', '4:5'].includes(parsed.aspect) ? parsed.aspect : '9:16';
      const quality = ['720p', '1080p', '2K'].includes(parsed.quality) ? parsed.quality : '1080p';
      const count = Math.max(1, Math.min(8, Number(parsed.count) || 1));
      let refUploadIds = (Array.isArray(parsed.refUploadIds) ? parsed.refUploadIds : [])
        .map((x) => path.basename(String(x))).filter((id) => readUpload(id)).slice(0, 6);
      let characterName = '';
      const chars = {
        'hai-anh': { name: 'Hải Anh', file: 'hai-anh-face.png' },
        'ha-vii': { name: 'Hạ Vii', file: 'ha-vii-face.png' },
      };
      if (parsed.character && chars[parsed.character]) {
        const asset = path.join(PUBLIC, 'assets', chars[parsed.character].file);
        if (!fs.existsSync(asset)) return sendJson(res, 500, { error: 'Thiếu ảnh mặt tham chiếu nhân vật trong app.' });
        const charUpload = saveUploadBuffer(fs.readFileSync(asset), 'character-' + parsed.character, '.png');
        refUploadIds = [charUpload, ...refUploadIds].slice(0, 6);
        characterName = chars[parsed.character].name;
      }
      const mode = refUploadIds.length ? 'Ảnh tham chiếu + text' : 'Text → Ảnh';
      const est = mediaCostEstimate('image', 0, provider);
      const total = estimateTotal(est, count);
      const totalB = total.costB;
      if (!parsed.confirmCost) {
        return sendJson(res, 409, { error: 'Cần Huy xác nhận chi phí trước khi tạo ảnh. Ước tính khoảng ' +
          estimateTotalText(total) + ' cho ' + count + ' ảnh (' + mode + ', ' +
          (provider === 'gemini' ? 'Gemini theo quota Google của Huy' : 'Muse AccGiaRe') + ').',
          needConfirmCost: true, estimate: { ...total, text: est.text, provider } });
      }
      const tasks = readTasks(); const made = [];
      for (let i = 0; i < count; i++) {
        const task = {
          id: uid('viec'), title: '🖼 Tạo ảnh' + (count > 1 ? ' #' + (i + 1) : '') + ': ' + prompt.slice(0, 100),
          note: prompt, assignee: 'motion-control', status: 'doing', createdAt: Date.now() + i,
          result: '', error: '', runState: null, attempts: [], feedback: '', parentId: null,
          kind: 'image', mediaSource: provider, aspect, quality, duration: null,
          refUploadId: refUploadIds[0] || null, refUploadIds,
          origin: 'motion-image', characterName,
          mediaId: null, providerJobId: null, providerJobKind: null,
          mediaStatus: '🖼 Đang tạo ảnh…', creatorName: 'Thanh Tùng (Motion Control)',
          costConfirmed: true,
        };
        tasks.unshift(task); made.push(task);
      }
      writeTasks(tasks);
      made.forEach((t) => enqueueRun(t.id, {}));
      return sendJson(res, 201, { ok: true, tasks: made, mode, estimate: { ...total, provider }, ...publicMotion(),
        message: '🖼 Đang tạo ' + count + ' ảnh (' + mode + ', ' + aspect + ', ' + quality + '). Xong ảnh giao Bảo Trâm vào kho chờ duyệt.' });
    });
  }
  const motionImageUse = pathname.match(/^\/api\/motion\/image\/([^/]+)\/use-column$/);
  if (motionImageUse && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const entry = readMedia().find((x) => x.id === decodeURIComponent(motionImageUse[1]));
      if (!entry || entry.type !== 'image') return sendJson(res, 404, { error: 'Không tìm thấy ảnh này trong kho.' });
      const full = path.normalize(path.join(RESULTS_DIR, entry.filePath));
      if (!full.startsWith(RESULTS_DIR) || !fs.existsSync(full)) {
        return sendJson(res, 404, { error: 'File ảnh không còn trong thư mục ket-qua.' });
      }
      const uploadId = saveUploadBuffer(fs.readFileSync(full), 'motion-image',
        path.extname(full).toLowerCase() || '.png');
      const data = readMotion();
      let col = parsed.columnId ? data.columns.find((c) => c.id === parsed.columnId) : null;
      const isNew = !col;
      if (!col) { col = cleanMotionColumn({ aspect: entry.aspect || '9:16', durationMode: '10', quality: '1080p', count: 1 }, null); data.columns.unshift(col); }
      col.imageUploadId = uploadId;
      if (entry.characterName) col.characterName = entry.characterName;
      if (entry.productName) { col.productName = entry.productName; col.name = entry.productName; }
      if (entry.productLink) col.productLink = entry.productLink;
      col.note = (entry.productName
        ? 'Ảnh kết quả Thay trang phục từ sản phẩm win: ' + entry.productName +
          (entry.productLink ? '\nLink giỏ hàng TikTok Shop: ' + entry.productLink : '')
        : 'Ảnh tạo trong Motion Control: ' + (entry.prompt || '').slice(0, 500));
      writeMotion(data);
      return sendJson(res, 201, { ok: true, column: col, ...publicMotion(),
        message: isNew ? '🎬 Đã tạo cột Motion Control mới với ảnh này. Thêm video mẫu/link TikTok rồi bấm Tạo video.'
          : '🎬 Đã điền ảnh vào cột Motion Control đang chọn.' });
    });
  }
  const motionColImage = pathname.match(/^\/api\/motion\/columns\/([^/]+)\/run-image$/);
  if (motionColImage && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readMotion();
      const col = data.columns.find((c) => c.id === decodeURIComponent(motionColImage[1]));
      if (!col) return sendJson(res, 404, { error: 'Không tìm thấy cột Motion Control này.' });
      Object.assign(col, cleanMotionColumn(parsed || {}, col));
      const outfits = motionOutfits(col);
      if (!col.imageUploadId) return sendJson(res, 400, { error: 'Cột chưa có 1 ảnh mẫu người mẫu chuẩn. Thêm ảnh mẫu trước nhé.', ...publicMotion() });
      if (!outfits.length) return sendJson(res, 400, { error: 'Cột chưa có ảnh tham chiếu trang phục. Thêm nhiều ảnh trang phục vào cột trước nhé.', ...publicMotion() });
      const provider = ['gemini', 'muse'].includes(parsed.provider) ? parsed.provider : 'muse';
      const resultCount = outfits.length * col.count;
      const est = mediaCostEstimate('image', 0, provider);
      const total = estimateTotal(est, resultCount);
      const totalB = total.costB;
      writeMotion(data);
      if (!parsed.confirmCost) {
        return sendJson(res, 409, { error: 'Cần Huy xác nhận chi phí trước khi tạo ảnh. Ước tính khoảng ' + estimateTotalText(total) +
          ' cho TỔNG ' + resultCount + ' kết quả ảnh (1 ảnh mẫu × ' + outfits.length +
          ' ảnh trang phục × ' + col.count + ' lượt/trang phục, mỗi trang phục một ảnh riêng).',
          needConfirmCost: true, estimate: { ...total, resultCount, outfitCount: outfits.length, provider }, ...publicMotion() });
      }
      const tasks = readTasks(); const newIds = [];
      outfits.forEach((outfit, oi) => {
        for (let i = 0; i < col.count; i++) {
          const task = {
            id: uid('viec'),
            title: '🖼 Motion · thay trang phục ' + (oi + 1) + '/' + outfits.length +
              (col.count > 1 ? ' #' + (i + 1) : '') +
              ((outfit.productName || col.productName) ? ' · 🛍 ' + (outfit.productName || col.productName).slice(0, 70) : ''),
            note: col.note || '', assignee: 'motion-control', status: 'doing',
            createdAt: Date.now() + newIds.length, result: '', error: '', runState: null,
            attempts: [], feedback: '', parentId: null, kind: 'image', mediaSource: provider,
            aspect: col.aspect === '4:5' ? '4:5' : col.aspect, quality: col.quality === 'original' ? '1080p' : col.quality,
            duration: null, segment: 1, segments: 1,
            productName: outfit.productName || col.productName || '',
            productLink: outfit.productLink || col.productLink || '',
            characterName: col.characterName || '',
            outfitUploadId: outfit.uploadId, outfitIndex: oi + 1, outfitCount: outfits.length,
            refUploadId: col.imageUploadId, refUploadIds: [col.imageUploadId, outfit.uploadId],
            motionColumnId: col.id, origin: 'studio-outfit-change',
            mediaId: null, providerJobId: null, providerJobKind: null,
            mediaStatus: '🖼 Đang tạo ảnh trang phục ' + (oi + 1) + '/' + outfits.length + '…',
            creatorName: 'Thanh Tùng (Motion Control)', costConfirmed: true,
          };
          tasks.unshift(task); newIds.push(task.id);
        }
      });
      writeTasks(tasks);
      col.taskIds = [...newIds, ...(col.taskIds || [])].slice(0, 40);
      col.status = 'running'; col.error = ''; col.updatedAt = Date.now();
      writeMotion(data);
      newIds.forEach((id) => enqueueRun(id, {}));
      return sendJson(res, 201, { ok: true, taskIds: newIds, resultCount, outfitCount: outfits.length,
        estimate: { ...total, resultCount, outfitCount: outfits.length, provider },
        message: '🖼 Đang tạo ' + resultCount + ' ảnh trong cùng cột: 1 ảnh mẫu × ' + outfits.length +
          ' trang phục, mỗi trang phục một kết quả riêng. Xong giao Bảo Trâm chờ duyệt.',
        ...publicMotion(), tasks: readTasks() });
    });
  }
  if (pathname === '/api/win-products/to-motion-column' && req.method === 'POST') {
    return readJsonBody(req, res, 262144, async (parsed) => {
      const ids = Array.isArray(parsed.productIds) ? parsed.productIds : [];
      const products = readWin().products.filter((prod) => ids.includes(prod.id));
      if (!products.length) return sendJson(res, 400, { error: 'Chọn ít nhất một sản phẩm win để chuyển sang cột Motion.' });
      const { outfits, failed } = await winProductsToOutfits(products);
      if (!outfits.length) {
        return sendJson(res, 422, { error: (failed[0] && failed[0].error) || 'Chưa chuyển được sản phẩm sang cột Motion.',
          failed, ...publicMotion(), ...readWin() });
      }
      const data = readMotion();
      const names = products.map((p) => p.name);
      const col = cleanMotionColumn({ aspect: '9:16', durationMode: '10', quality: '1080p', count: 1,
        name: names.length === 1 ? names[0] : names.length + ' sản phẩm win (cùng 1 cột)',
        productName: names.length === 1 ? names[0] : '',
        productLink: names.length === 1 ? (products[0].link || '') : '',
        note: 'Sản phẩm win: ' + names.join(' · ') +
          '\nTẤT CẢ ' + outfits.length + ' ảnh của ' + products.length +
          ' món nằm trong CÙNG một cột/ô làm ảnh tham chiếu trang phục; cột chỉ cần 1 ảnh mẫu người mẫu, mỗi ảnh trang phục một luồng một kết quả.' }, null);
      col.outfitItems = outfits.slice(0, MOTION_OUTFIT_MAX).map((o) => ({
        uploadId: o.uploadId, productName: o.productName || '', productLink: o.productLink || '' }));
      col.outfitUploadIds = col.outfitItems.map((o) => o.uploadId);
      data.columns.unshift(col);
      writeMotion(data);
      const pub = publicMotion();
      return sendJson(res, 201, { ok: true, failed, ...pub, ...readWin(),
        columns: pub.columns.filter((c) => c.id === col.id),
        column: pub.columns.find((c) => c.id === col.id),
        message: '🎬 Đã chuyển TẤT CẢ ' + col.outfitItems.length + ' ảnh của ' + products.length +
          ' sản phẩm win vào CÙNG 1 cột Motion làm ảnh tham chiếu trang phục (không mỗi món một cột). ' +
          'Cột chỉ thêm 1 ảnh mẫu người mẫu + video mẫu rồi tạo đa luồng (chưa tốn số dư).' +
          (failed.length ? ' Có ' + failed.length + ' món chưa lấy được ảnh thật.' : '') });
    });
  }
  if (pathname === '/api/motion/columns' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readMotion();
      const col = cleanMotionColumn(parsed || {}, null);
      data.columns.unshift(col);
      writeMotion(data);
      return sendJson(res, 201, { ok: true, column: col, ...publicMotion() });
    });
  }
  const motionCol = pathname.match(/^\/api\/motion\/columns\/([^/]+)(\/run)?$/);
  if (motionCol && (req.method === 'PUT' || req.method === 'DELETE' || req.method === 'POST')) {
    const colId = decodeURIComponent(motionCol[1]);
    if (req.method === 'DELETE') {
      const data = readMotion();
      data.columns = data.columns.filter((c) => c.id !== colId);
      writeMotion(data);
      return sendJson(res, 200, { ok: true, ...publicMotion() });
    }
    return readJsonBody(req, res, 65536, async (parsed) => {
      const data = readMotion();
      const col = data.columns.find((c) => c.id === colId);
      if (!col) return sendJson(res, 404, { error: 'Không tìm thấy cột Motion Control này.' });
      if (motionCol[2] === '/run') {
        Object.assign(col, cleanMotionColumn(parsed || {}, col));
        writeMotion(data);
        try {
          const out = await runMotionColumn(col, { confirmCost: !!(parsed && parsed.confirmCost) });
          return sendJson(res, 201, { ok: true, ...out, ...publicMotion(), tasks: readTasks() });
        } catch (e) {
          return sendJson(res, e.status || 502, {
            error: e.message, needConfirmCost: !!e.needConfirmCost, estimate: e.estimate || null, segmentPlan: e.segmentPlan || null,
            ...publicMotion(),
          });
        }
      }
      Object.assign(col, cleanMotionColumn(parsed || {}, col));
      writeMotion(data);
      return sendJson(res, 200, { ok: true, column: col, ...publicMotion() });
    });
  }
  if (pathname === '/api/motion/run-all' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const data = readMotion();
      const ready = data.columns.filter((c) => c.imageUploadId && (c.tiktokUrl || c.videoUploadId));
      if (!ready.length) return sendJson(res, 400, { error: 'Chưa có cột Motion Control nào đủ ảnh mẫu + link/file video mẫu.' });
      const totalResults = ready.reduce((n, c) => n + c.count * Math.max(1, motionOutfits(c).length), 0);
      const total = ready.reduce((acc, c) => {
        const n = c.count * Math.max(1, motionOutfits(c).length);
        if (c.provider === 'nov') { acc.costCredit += (novMuseInfo(c.novModel) && Number(c.novAcceptedCost) > 0 ? Number(c.novAcceptedCost) : novModelCost(c.novModel)) * n; return acc; }
        const one = estimateTotal(mediaCostEstimate('video', c.duration, 'muse'), n);
        if (one.costB !== null) acc.costB = Math.round(((acc.costB || 0) + one.costB) * 10000) / 10000;
        return acc;
      }, { costB: null, costCredit: 0 });
      if (!parsed.confirmCost) {
        const parts = [];
        if (total.costB) parts.push(total.costB + 'B số dư AccGiaRe');
        if (total.costCredit) parts.push(total.costCredit + ' Credit Nov AI');
        return sendJson(res, 409, {
          error: 'Cần Huy xác nhận chi phí trước khi tạo tất cả. Ước tính khoảng ' + (parts.join(' + ') || '0') +
            ' cho ' + ready.length + ' cột, TỔNG ' + totalResults + ' kết quả (mỗi ảnh trang phục một kết quả riêng' +
            '; đối soát theo thực tế, lỗi Nov AI được hoàn Credit).',
          needConfirmCost: true, estimate: { ...total },
        });
      }
      const results = [];
      for (const col of ready) {
        try { results.push({ columnId: col.id, ok: true, ...(await runMotionColumn(col, { confirmCost: true })) }); }
        catch (e) { results.push({ columnId: col.id, ok: false, error: e.message }); }
      }
      return sendJson(res, 201, { ok: true, results, ...publicMotion(), tasks: readTasks() });
    });
  }



  if (pathname === '/api/motion/delete-all' && req.method === 'POST') {
    return readJsonBody(req, res, 262144, (parsed) => {
      if (!parsed || parsed.confirm !== true) {
        return sendJson(res, 409, { error: 'Cần Huy xác nhận trước khi Xóa tất cả Motion Control/tạo ảnh.' });
      }
      const motion = readMotion();
      const columnCount = motion.columns.length;
      const columnTaskIds = new Set(motion.columns.flatMap((c) => c.taskIds || []));
      const scopeOrigins = ['motion', 'motion-image', 'studio-image-text-video', 'studio-outfit-change'];
      const allTasks = readTasks();
      const allMedia = readMedia();
      const mediaById = new Map(allMedia.map((m) => [m.id, m]));
      const isScopeTask = (t) => columnTaskIds.has(t.id) || scopeOrigins.includes(t.origin) ||
        ((t.origin === 'media-edit' || t.origin === 'video-edit') &&
          (!!t.motionColumnId || scopeOrigins.includes(t.editSourceOrigin) ||
            scopeOrigins.includes((mediaById.get(t.parentMediaId) || {}).origin)));
      const deletedTasks = allTasks.filter(isScopeTask);
      const deletedTaskIds = new Set(deletedTasks.map((t) => t.id));
      // Hủy lượt đang chờ/đang tạo trong phạm vi, không tạo trùng/không vào kho sau khi xóa
      for (let i = runQueue.length - 1; i >= 0; i--) {
        if (deletedTaskIds.has(runQueue[i].taskId)) runQueue.splice(i, 1);
      }
      deletedTaskIds.forEach((id) => { const c = running.get(id); if (c) c.abort(); });
      // Media kết quả thuộc Motion/tạo ảnh + chuỗi bản sửa của chúng
      const deletedMediaIds = new Set();
      let grew = true;
      while (grew) {
        grew = false;
        allMedia.forEach((m) => {
          if (deletedMediaIds.has(m.id)) return;
          const root = mediaById.get(m.rootMediaId || m.id);
          if ((m.taskId && deletedTaskIds.has(m.taskId)) || scopeOrigins.includes(m.origin) ||
              ((m.origin === 'media-edit' || m.origin === 'video-edit') && root && deletedMediaIds.has(root.id))) {
            deletedMediaIds.add(m.id); grew = true;
          }
        });
      }
      let mediaFilesDeleted = 0;
      allMedia.filter((m) => deletedMediaIds.has(m.id)).forEach((m) => {
        try {
          const full = path.normalize(path.join(RESULTS_DIR, m.filePath));
          if (full.startsWith(RESULTS_DIR) && fs.existsSync(full)) { fs.unlinkSync(full); mediaFilesDeleted++; }
        } catch (_) {}
      });
      // Ảnh/video tham chiếu: cột + lượt đã xóa + bản nháp Studio client gửi kèm
      const refCandidates = new Set();
      const addRef = (id) => { if (id) refCandidates.add(path.basename(String(id))); };
      motion.columns.forEach((c) => {
        addRef(c.imageUploadId); addRef(c.videoUploadId);
        motionOutfits(c).forEach((o) => addRef(o.uploadId));
      });
      deletedTasks.forEach((t) => {
        addRef(t.refUploadId); addRef(t.refVideoUploadId); addRef(t.outfitUploadId); addRef(t.editRefUploadId);
        (t.refUploadIds || []).forEach(addRef);
      });
      (Array.isArray(parsed.draftUploadIds) ? parsed.draftUploadIds : []).slice(0, 500).forEach(addRef);
      const remainingTasks = allTasks.filter((t) => !deletedTaskIds.has(t.id));
      const remainingMedia = allMedia.filter((m) => !deletedMediaIds.has(m.id));
      writeTasks(remainingTasks);
      writeMedia(remainingMedia);
      writeMotion({ columns: [] });
      const replace = readReplace();
      replace.jobs.forEach((j) => { j.taskIds = (j.taskIds || []).filter((id) => !deletedTaskIds.has(id)); });
      writeReplace(replace);
      // Chỉ xóa file tham chiếu không còn dữ liệu nào khác dùng (thay mẫu/chat/sản phẩm win…)
      let haystack = JSON.stringify(remainingTasks) + JSON.stringify(remainingMedia) + JSON.stringify(replace);
      try {
        fs.readdirSync(path.dirname(DATA_FILE)).filter((f) => f.endsWith('.json') &&
          !['motion.json', 'tasks.json', 'media.json'].includes(f)).forEach((f) => {
          try { haystack += fs.readFileSync(path.join(path.dirname(DATA_FILE), f), 'utf8'); } catch (_) {}
        });
      } catch (_) {}
      let refsDeleted = 0;
      refCandidates.forEach((id) => {
        if (!id || haystack.includes(id)) return;
        try {
          const full = path.join(UPLOADS_DIR, id);
          if (fs.existsSync(full)) { fs.unlinkSync(full); refsDeleted++; }
        } catch (_) {}
      });
      return sendJson(res, 200, { ok: true,
        deleted: { columns: columnCount, tasks: deletedTasks.length,
          media: deletedMediaIds.size, mediaFiles: mediaFilesDeleted, references: refsDeleted },
        message: '🗑 Đã Xóa tất cả Motion Control/tạo ảnh: ' + columnCount + ' cột, ' +
          deletedTasks.length + ' lượt, ' + deletedMediaIds.size + ' ảnh/video kết quả trong kho Bảo Trâm và ' +
          refsDeleted + ' ảnh/video tham chiếu. Dữ liệu khác (nhân viên, việc khác, sản phẩm win, trend, thay mẫu, chat, key) giữ nguyên.',
        ...publicMotion(), tasks: readTasks(), media: publicMediaList() });
    });
  }

  if (pathname === '/api/motion/clear-images' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readMotion(); let n = 0;
      data.columns.forEach((c) => {
        if ((!parsed.columnId || c.id === parsed.columnId) && (c.imageUploadId || motionOutfits(c).length)) {
          c.imageUploadId = null; c.characterId = ''; c.characterName = '';
          c.outfitItems = []; c.outfitUploadIds = []; n++;
        }
      });
      writeMotion(data);
      return sendJson(res, 200, { ok: true, cleared: n, ...publicMotion() });
    });
  }
  const motionFetch = pathname.match(/^\/api\/motion\/columns\/([^/]+)\/fetch-tiktok$/);
  if (motionFetch && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const data = readMotion();
      const col = data.columns.find((c) => c.id === decodeURIComponent(motionFetch[1]));
      if (!col) return sendJson(res, 404, { error: 'Không tìm thấy cột Motion Control này.' });
      if (parsed.tiktokUrl !== undefined) col.tiktokUrl = String(parsed.tiktokUrl || '').trim().slice(0, 600);
      if (!col.tiktokUrl) return sendJson(res, 400, { error: 'Dán link TikTok vào cột trước nhé.' });
      try {
        const dl = await downloadTikTokNoLogo(col.tiktokUrl);
        col.videoUploadId = saveUploadBuffer(dl.buf, 'motion-video', '.mp4');
        col.videoTitle = dl.title || ''; col.videoDuration = dl.duration || null; col.error = '';
        writeMotion(data);
        return sendJson(res, 200, { ok: true, ...publicMotion() });
      } catch (e) {
        col.error = e.message; writeMotion(data);
        return sendJson(res, 502, { error: e.message, ...publicMotion() });
      }
    });
  }
  const motionRunDelete = pathname.match(/^\/api\/motion\/runs\/([^/]+)$/);
  if (motionRunDelete && req.method === 'DELETE') {
    const taskId = decodeURIComponent(motionRunDelete[1]);
    return readJsonBody(req, res, 65536, (parsed) => {
      const deleteMedia = !!(parsed && parsed.deleteMedia);
      const tasks = readTasks();
      const task = tasks.find((t) => t.id === taskId);
      // Hủy an toàn lượt đang chờ/đang tạo: bỏ khỏi hàng đợi + abort, không tạo trùng
      const qi = runQueue.findIndex((q) => q.taskId === taskId);
      if (qi >= 0) runQueue.splice(qi, 1);
      const controller = running.get(taskId);
      if (controller) controller.abort();
      let mediaDeleted = false;
      if (task && task.mediaId && deleteMedia) {
        const media = readMedia();
        const entry = media.find((x) => x.id === task.mediaId);
        if (entry) {
          try {
            const full = path.normalize(path.join(RESULTS_DIR, entry.filePath));
            if (full.startsWith(RESULTS_DIR) && fs.existsSync(full)) fs.unlinkSync(full);
          } catch (_) {}
          writeMedia(media.filter((x) => x.id !== entry.id));
          mediaDeleted = true;
        }
      }
      clearMotionRecoveryTimer(taskId);
      if (task) writeTasks(tasks.filter((t) => t.id !== taskId));
      const motion = readMotion();
      let refsCleaned = 0;
      motion.columns.forEach((c) => {
        const before = (c.taskIds || []).length;
        c.taskIds = (c.taskIds || []).filter((id) => id !== taskId);
        refsCleaned += before - c.taskIds.length;
      });
      writeMotion(motion);
      const replace = readReplace();
      replace.jobs.forEach((j) => { j.taskIds = (j.taskIds || []).filter((id) => id !== taskId); });
      writeReplace(replace);
      return sendJson(res, 200, { ok: true, deleted: !!task, mediaDeleted,
        message: task
          ? (mediaDeleted ? '🗑 Đã xóa lượt tạo và xóa luôn ảnh/video khỏi kho Bảo Trâm.'
            : '🗑 Đã xóa lượt tạo khỏi danh sách' + (task.mediaId ? ' (ảnh/video vẫn còn trong kho Bảo Trâm).' : '.'))
          : 'Lượt tạo này đã bị xóa trước đó, app đã dọn tham chiếu còn sót.',
        ...publicMotion(), tasks: readTasks(), media: publicMediaList() });
    });
  }
  const motionRunAction = pathname.match(/^\/api\/motion\/runs\/([^/]+)\/(retry|cancel)$/);
  if (motionRunAction && req.method === 'POST') {
    const taskId = decodeURIComponent(motionRunAction[1]);
    const task = readTasks().find((t) => t.id === taskId);
    if (!task) return sendJson(res, 404, { error: 'Không tìm thấy lượt chạy này.' });
    if (motionRunAction[2] === 'cancel') {
      const qi = runQueue.findIndex((q) => q.taskId === taskId);
      if (qi >= 0) runQueue.splice(qi, 1);
      clearMotionRecoveryTimer(taskId); // hủy = dừng cả vòng tự khôi phục nền
      const controller = running.get(taskId);
      if (controller) controller.abort();
      updateTask(taskId, { status: 'doing', runState: 'error', error: 'Huy đã hủy lượt chạy này.',
        mediaStatus: '⏹ Đã hủy (đã dừng tự khôi phục nền; bấm Thử lại nếu muốn chạy tiếp bằng đúng mã cũ)',
        autoRecoveryStopped: true, recoveryState: 'stopped', nextRecoveryAt: null });
      return sendJson(res, 200, { ok: true, ...publicMotion(), tasks: readTasks() });
    }
    // Thử lại tay: KHÔNG xóa providerJobId/mã chống trùng/key đã ghim
    // (xóa là POST tạo job mới, nguy cơ trừ trùng). Đang chạy/xếp hàng/
    // vòng nền sắp chạy thì không chạy đôi.
    if (running.has(taskId) || runQueue.some((q) => q.taskId === taskId)) {
      return sendJson(res, 200, { ok: true, alreadyRunning: true,
        message: 'Lượt này đang chạy/khôi phục rồi, app không chạy trùng thêm lượt nữa.',
        ...publicMotion(), tasks: readTasks() });
    }
    clearMotionRecoveryTimer(taskId);
    updateTask(taskId, { status: 'doing', runState: 'queued', error: '',
      autoRecoveryStopped: false, nextRecoveryAt: null,
      recoveryState: task.uncertainCreate ? 'running' : null,
      mediaStatus: task.providerJobId
        ? '🔄 Đang hỏi lại đúng job AccGiaRe cũ, không tạo/trừ trùng…'
        : task.uncertainCreate
          ? '🔎 Thử lại tay: tra lịch sử/số dư và khôi phục bằng đúng mã chống trùng + key cũ, không tạo job mới…'
          : '🎬 Đang tạo video…' });
    enqueueRun(taskId, { resume: !!(task.providerJobId || task.uncertainCreate) });
    return sendJson(res, 200, { ok: true, ...publicMotion(), tasks: readTasks() });
  }
  if ((pathname === '/api/motion/from-win' || pathname === '/api/win-products/to-outfit') && req.method === 'POST') {
    return readJsonBody(req, res, 262144, async (parsed) => {
      const ids = Array.isArray(parsed.productIds) ? parsed.productIds : [];
      const products = readWin().products.filter((p) => ids.includes(p.id));
      if (!products.length) return sendJson(res, 400, { error: 'Chọn ít nhất một sản phẩm win để tạo ảnh thay trang phục.' });
      const { outfits, failed } = await winProductsToOutfits(products);
      if (!outfits.length) {
        return sendJson(res, 422, { error: (failed[0] && failed[0].error) ||
          'Chưa chuyển được ảnh sản phẩm sang Thay trang phục.', failed, ...publicMotion(), ...readWin() });
      }
      return sendJson(res, 201, { ok: true, outfits, failed,
        products: products.map((p) => ({ id: p.id, name: p.name, link: p.link })),
        ...publicMotion(), ...readWin(),
        message: '🖼 Đã chuyển TẤT CẢ ' + outfits.length + ' ảnh thật của ' + products.length +
          ' sản phẩm win vào CÙNG 1 ô trang phục bên Tạo ảnh → Thay trang phục (không mỗi món một ô/cột). ' +
          'Up/chọn ảnh mẫu TOÀN THÂN làm chuẩn khóa mặt/người/khung/background rồi bấm Tạo ảnh (chưa tốn số dư).' +
          (failed.length ? ' Có ' + failed.length + ' món chưa lấy được ảnh thật.' : '') });
    });
  }
  if (pathname === '/api/motion/import-win-json' && req.method === 'POST') {
    return readJsonBody(req, res, 8 * 1024 * 1024, async (parsed) => {
      const list = Array.isArray(parsed) ? parsed : (parsed.products || parsed.items || []);
      if (!list.length) return sendJson(res, 400, { error: 'File JSON không có danh sách products sản phẩm win.' });
      const out = importWinProducts(list, 'Nhập file san-pham-win JSON');
      return sendJson(res, 201, { ok: true, added: out.added, columns: [], ...publicMotion(), ...readWin(),
        message: '📥 Đã nhập ' + out.products.length + ' sản phẩm vào danh sách Khánh Linh, chờ bấm Tạo ảnh (Thay trang phục). Không tạo cột Motion video từ sản phẩm win nữa.' });
    });
  }
  if (pathname === '/api/motion/from-trend' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const trend = readTrends().trends.find((t) => t.id === parsed.trendId);
      if (!trend) return sendJson(res, 404, { error: 'Không tìm thấy trend này.' });
      const col = cleanMotionColumn({ tiktokUrl: trend.link, name: trend.name,
        trendName: trend.name, trendLink: trend.link,
        note: 'Trend Gia Bảo gợi ý: ' + trend.name + (trend.idea ? '\n' + trend.idea : ''),
        aspect: '9:16', durationMode: '10', quality: '1080p', count: 1 }, null);
      const data = readMotion(); data.columns.unshift(col); writeMotion(data);
      return sendJson(res, 201, { ok: true, column: col, ...publicMotion(),
        message: 'Đã tạo cột Motion Control từ trend, điền sẵn link mẫu. Thêm ảnh mẫu rồi tạo (chưa tốn số dư).' });
    });
  }
  if (pathname === '/api/motion/character' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const chars = {
        'hai-anh': { name: 'Hải Anh', file: 'hai-anh-face.png', source: 'workspace/characters/hai-anh/reference-face.png' },
        'ha-vii': { name: 'Hạ Vii', file: 'ha-vii-face.png', source: 'workspace/characters/ha-vii/reference-face-tight.png' },
      };
      const ch = chars[parsed.character];
      if (!ch) return sendJson(res, 400, { error: 'Chọn nhân vật Hải Anh hoặc Hạ Vii.' });
      const asset = path.join(PUBLIC, 'assets', ch.file);
      if (!fs.existsSync(asset)) return sendJson(res, 500, { error: 'Thiếu ảnh mặt tham chiếu ' + ch.name + ' trong app.' });
      const uploadId = saveUploadBuffer(fs.readFileSync(asset), 'character-' + parsed.character, '.png');
      const data = readMotion();
      let col = parsed.columnId ? data.columns.find((c) => c.id === parsed.columnId) : null;
      if (!col) { col = cleanMotionColumn({ aspect: '9:16', durationMode: '10', quality: '1080p', count: 1 }, null); data.columns.unshift(col); }
      col.imageUploadId = uploadId; col.characterId = parsed.character; col.characterName = ch.name;
      col.note = 'Nhân vật ' + ch.name + ' (ảnh mặt tham chiếu đã lưu: ' + ch.source + '). Khóa đúng khuôn mặt, tóc đen búi thấp; trang phục/background theo ảnh/cột Huy chọn.';
      writeMotion(data);
      return sendJson(res, 201, { ok: true, column: col, ...publicMotion(),
        message: 'Đã điền ảnh mặt ' + ch.name + ' vào cột Motion Control.' });
    });
  }
  if (pathname === '/api/replace/from-trend' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const trend = readTrends().trends.find((t) => t.id === parsed.trendId);
      if (!trend) return sendJson(res, 404, { error: 'Không tìm thấy trend này.' });
      const data = readReplace();
      const job = { id: uid('replace'), imageUploadId: parsed.imageUploadId || null,
        faceUploadId: parsed.faceUploadId ? String(parsed.faceUploadId).slice(0, 140) : null,
        faceSource: parsed.faceUploadId ? 'upload' : null,
        videoUploadId: null, tiktokUrl: trend.link,
        note: 'Trend Gia Bảo: ' + trend.name + (trend.idea ? ' — ' + trend.idea : ''),
        status: parsed.imageUploadId ? 'analyzing' : 'need-image',
        analysis: '', error: '', errorKind: '', taskIds: [], segments: 1, frames: [], analysisStartedAt: Date.now(), analysisRunId: 0,
        videoTitle: trend.name, videoDuration: null, mergedMediaId: null, createdAt: Date.now() };
      data.jobs.unshift(job);
      replaceChat(data, 'assistant', '🎞 Em nhận trend "' + trend.name + '" để phân tích thay mẫu. ' +
        (job.imageUploadId ? 'Đang phân tích…' : 'Sếp bổ sung ảnh mẫu trong việc này, em phân tích rồi dừng chờ duyệt. Chưa tạo video, chưa tốn số dư.'));
      writeReplace(data);
      if (job.imageUploadId) analyzeReplaceJob(job).catch(() => {});
      return sendJson(res, 201, { ok: true, job, ...publicReplace() });
    });
  }
  const replaceImage = pathname.match(/^\/api\/replace\/jobs\/([^/]+)\/image$/);
  if (replaceImage && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readReplace();
      const job = data.jobs.find((j) => j.id === decodeURIComponent(replaceImage[1]));
      if (!job) return sendJson(res, 404, { error: 'Không tìm thấy việc thay mẫu này.' });
      if (!parsed.imageUploadId) return sendJson(res, 400, { error: 'Chọn ảnh mẫu trước nhé.' });
      job.imageUploadId = String(parsed.imageUploadId).slice(0, 140);
      if (parsed.faceUploadId) { job.faceUploadId = String(parsed.faceUploadId).slice(0, 140); job.faceSource = parsed.faceSource === 'auto-crop' ? 'auto-crop' : 'upload'; }
      job.status = 'analyzing'; job.error = ''; job.errorKind = ''; job.analysisStartedAt = Date.now();
      writeReplace(data);
      analyzeReplaceJob(job).catch(() => {});
      return sendJson(res, 200, { ok: true, ...publicReplace() });
    });
  }
  const captionReq = pathname.match(/^\/api\/media\/([^/]+)\/caption$/);
  if (captionReq && req.method === 'POST') {
    const media = readMedia();
    const entry = media.find((m) => m.id === decodeURIComponent(captionReq[1]));
    if (!entry) return sendJson(res, 404, { error: 'Không tìm thấy video này trong kho.' });
    const tasks = readTasks();
    const task = { id: uid('viec'),
      title: '✍️ Caption cho video' + (entry.productName ? ': ' + entry.productName.slice(0, 80) : ''),
      note: 'Viết caption đăng TikTok tiếng Việt cho video trong kho Bảo Trâm (file ket-qua/' + entry.filePath + ').' +
        (entry.productName ? '\nSản phẩm: ' + entry.productName : '') +
        (entry.productLink ? '\nLink giỏ hàng: ' + entry.productLink : '') +
        (entry.trendName ? '\nTrend: ' + entry.trendName : '') +
        '\nGồm: 1 tiêu đề hook, caption ngắn cuốn, 5-8 hashtag thời trang nữ. Không tự đăng.',
      assignee: 'bien-kich', status: 'doing', createdAt: Date.now(), result: '', error: '',
      runState: null, attempts: [], feedback: '', parentId: null, kind: 'text',
      mediaId: entry.id, origin: 'caption', creatorName: 'Phương Thảo (Biên kịch — Đăng bài)' };
    tasks.unshift(task); writeTasks(tasks);
    entry.captionTaskId = task.id; writeMedia(media);
    enqueueRun(task.id, {});
    return sendJson(res, 201, { ok: true, task, media: publicMediaList(),
      message: 'Đã giao Phương Thảo viết caption bằng Gemini API (không dùng Muse AccGiaRe cho kịch bản/caption). Xong hiện cạnh video trong kho, chờ duyệt.' });
  }
  if (pathname === '/api/approval/package' && req.method === 'POST') {
    return readJsonBody(req, res, 262144, (parsed) => {
      const reqItems = Array.isArray(parsed.items) ? parsed.items.slice(0, 60) : [];
      if (!reqItems.length) return sendJson(res, 400, { error: 'Chọn ít nhất một món để gửi duyệt ở tab Quản lý.' });
      const data = readApprovals(); const made = [];
      const win = readWin().products; const trends = readTrends().trends; const media = readMedia();
      reqItems.forEach((it) => {
        let name = ''; let link = ''; let extra = ''; let image = '';
        if (it.type === 'win') { const p = win.find((x) => x.id === it.id); if (!p) return;
          name = p.name; link = p.link; extra = p.price || ''; image = p.image_url || ''; }
        else if (it.type === 'trend') { const t = trends.find((x) => x.id === it.id); if (!t) return;
          name = t.name; link = t.link; extra = t.fit || ''; image = t.image_url || ''; }
        else if (it.type === 'media') { const m = media.find((x) => x.id === it.id); if (!m) return;
          name = m.productName || m.fileName; link = m.productLink || ''; extra = 'Video chờ duyệt ket-qua/' + m.filePath;
          image = '/media-files/' + m.filePath.split(path.sep).join('/'); }
        else return;
        let code;
        do { code = 'DUYET-' + Math.random().toString(36).slice(2, 7).toUpperCase(); }
        while (data.items.some((x) => x.code === code));
        const item = { code, type: it.type, refId: it.id, name, link, extra, image,
          status: 'pending', createdAt: Date.now() };
        data.items.unshift(item); made.push(item);
      });
      writeApprovals(data);
      const text = 'GÓI DUYỆT TỪ APP VĂN PHÒNG AI 3D — Huy duyệt món nào?\n' +
        'Quản lý hiện lại từng món kèm ảnh/tên/link/mã, hỏi Huy duyệt/bỏ theo mã, ' +
        'rồi chốt text mã ĐÃ DUYỆT / ĐÃ BỎ để Huy dán ngược vào app.\n\n' +
        made.map((m, i) => (i + 1) + '. [' + m.code + '] ' + m.name +
          (m.extra ? ' · ' + m.extra : '') + (m.link ? '\n   Link: ' + m.link : '')).join('\n');
      return sendJson(res, 201, { ok: true, items: made, text,
        note: 'App không tự đăng vào tab Muse cá nhân được: Huy dán text này + đính kèm ảnh từng món vào tab Văn phòng AI — Quản lý.' });
    });
  }
  if (pathname === '/api/approval/apply' && req.method === 'POST') {
    return readJsonBody(req, res, 262144, async (parsed) => {
      const text = String(parsed.text || '');
      if (!text.trim()) return sendJson(res, 400, { error: 'Dán kết quả duyệt từ tab Quản lý vào ô nhé.' });
      const data = readApprovals();
      const approved = []; const rejected = []; const unknown = [];
      const codes = [...new Set((text.toUpperCase().match(/DUYET-[A-Z0-9]{5}/g) || []))];
      // Xác định trạng thái theo dòng chứa mã (ĐÃ DUYỆT / ĐÃ BỎ), mặc định duyệt nếu chỉ liệt kê mã
      const lines = text.split(/\n/);
      for (const code of codes) {
        const item = data.items.find((x) => x.code === code);
        if (!item) { unknown.push(code); continue; }
        const line = lines.find((l) => l.toUpperCase().includes(code)) || '';
        const isReject = /ĐÃ BỎ|DA BO|BỎ|REJECT/i.test(line) && !/ĐÃ DUYỆT|DA DUYET/i.test(line);
        if (item.status !== 'pending') continue;
        if (isReject) {
          item.status = 'rejected'; rejected.push(item);
          if (item.type === 'trend') { const td = readTrends();
            const t = td.trends.find((x) => x.id === item.refId); if (t) t.status = 'dismissed'; writeTrends(td); }
          if (item.type === 'win') { const wd = readWin();
            const p = wd.products.find((x) => x.id === item.refId);
            if (p) { p.approvalRejected = true; p.approvalStatus = 'rejected'; } writeWin(wd); }
          if (item.type === 'media') { const md = readMedia();
            const m = md.find((x) => x.id === item.refId); if (m) m.status = 'rejected'; writeMedia(md); }
        } else {
          item.status = 'approved'; approved.push(item);
          if (item.type === 'win') { const wd = readWin(); const p = wd.products.find((x) => x.id === item.refId);
            if (p) { p.approvalStatus = 'approved'; p.approvalRejected = false; writeWin(wd); } }
          if (item.type === 'trend') { const t = readTrends().trends.find((x) => x.id === item.refId);
            if (t) { const col = cleanMotionColumn({ tiktokUrl: t.link, name: t.name,
              trendName: t.name, trendLink: t.link, aspect: '9:16', durationMode: '10', quality: '1080p', count: 1 }, null);
              const md = readMotion(); md.columns.unshift(col); writeMotion(md); } }
          if (item.type === 'media') { const md = readMedia();
            const m = md.find((x) => x.id === item.refId); if (m) m.status = 'done'; writeMedia(md); }
        }
      }
      writeApprovals(data);
      return sendJson(res, 200, { ok: true, approved, rejected, unknown,
        ...publicMotion(), media: publicMediaList(),
        message: 'Đã áp dụng duyệt: ' + approved.length + ' món duyệt (sản phẩm win chờ bấm Tạo ảnh thay trang phục, trend tạo cột Motion, media thành Đã duyệt), ' +
          rejected.length + ' món bỏ' + (unknown.length ? ', mã lạ không nhận: ' + unknown.join(', ') : '') + '.' });
    });
  }
  if (pathname === '/api/telegram/test-send' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async () => {
      try {
        const me = await telegramApi('getMe', {});
        const now = new Date();
        const text = '✅ Tin kiểm tra từ app Văn Phòng AI 3D lúc ' +
          now.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
          ' — bot @' + (me && me.username || '?') + ' đăng được vào kênh/chat này. ' +
          'Gói xin chủ đề IDEA của Tuấn Kiệt sẽ gửi vào đây.';
        const sentMsg = await sendTelegramText(text, ['Tin kiểm tra từ app Văn Phòng AI 3D']);
        return sendJson(res, 200, { ok: true, botUsername: me && me.username || '',
          messageId: sentMsg.message_id, sentAt: Date.now(),
          message: '✅ Đã gửi tin kiểm tra lên Telegram lúc ' +
            now.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) +
            ' bằng bot @' + (me && me.username || '?') + ' (message_id ' + sentMsg.message_id +
            '). Huy mở kênh kiểm tra thấy tin này là cấu hình đúng.' });
      } catch (e) {
        return sendJson(res, e.status || 502, { ok: false, error: e.message,
          errorCode: e.telegramErrorCode || null, needTelegramConfig: !!e.needTelegramConfig,
          message: '⚠️ CHƯA gửi được tin kiểm tra Telegram: ' + e.message });
      }
    });
  }
  if (pathname === '/api/telegram/check' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try {
        let out; let telegramErr = null;
        try {
          out = await checkTelegram({ latest: !parsed || parsed.latest !== false });
        } catch (e) {
          telegramErr = e;
          out = { messages: 0, products: [], columns: [], ideaSets: [], shortsVideos: [],
            winReceived: { total: 0, added: 0, date: '' }, note: '' };
        }
        let bridgeErr = null;
        if (!out.winReceived || !out.winReceived.total) {
          try {
            const bridge = await fetchWinBridgeLatest();
            if (bridge && bridge.total) {
              out.winReceived = { total: bridge.total, added: bridge.added,
                date: bridge.date, source: 'bridge' };
              out.products = [...(out.products || []), ...bridge.products];
            }
          } catch (e) { bridgeErr = e; }
        }
        if (telegramErr && !(out.winReceived && out.winReceived.total) &&
            !out.shortsVideos.length && !out.ideaSets.length) {
          throw Object.assign(new Error(telegramErr.message +
            (bridgeErr ? ' Cầu nối dự phòng cũng chưa lấy được: ' + bridgeErr.message : '')),
            { status: telegramErr.status || 502 });
        }
        out.bridgeError = bridgeErr ? bridgeErr.message : '';
        return sendJson(res, 200, { ok: true, ...publicMotion(), ...readWin(), messages: out.messages,
          newProducts: out.products, winReceived: out.winReceived, createdColumns: out.columns, note: out.note,
          freshIdeaSets: out.ideaSets, freshShortsVideos: out.shortsVideos, ...publicShorts(),
          message: out.shortsVideos.length
            ? '🎬 Đã nhận video Shorts ' + out.shortsVideos[0].code + ' từ Telegram vào kho Bảo Trâm, chờ Huy duyệt.'
            : out.ideaSets.length
            ? '💡 Muse đã trả gợi ý chủ đề (' + out.ideaSets[0].code + ') qua Telegram.'
            : out.winReceived && out.winReceived.total
            ? '📩 Đã nhận đợt link sản phẩm win hôm nay' + (out.winReceived.date ? ' (ngày ' + out.winReceived.date + ')' : '') +
              ': ' + out.winReceived.total + ' món (' + out.winReceived.added + ' món mới, ' +
              (out.winReceived.total - out.winReceived.added) + ' món đã có sẵn)' +
              (out.winReceived.source === 'bridge' ? ' qua cầu nối tự động vì bot không thấy tin trên kênh' : ' từ kênh Telegram') +
              ', hiện đủ trong Khánh Linh chờ bấm Tạo ảnh.'
            : '📩 Chưa thấy đợt link sản phẩm win hôm nay trên kênh Telegram' +
              (out.bridgeError ? ' và cầu nối dự phòng cũng lỗi: ' + out.bridgeError
                : ', cầu nối tự động cũng chưa có danh sách mới') +
              '. Danh sách gửi 18:00 mỗi ngày, Huy thử bấm lại sau giờ đó nhé.' });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message });
      }
    });
  }


  if (pathname === '/api/shorts/voice-settings' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const cur = readSettings();
      cur.shortsVoice = cleanShortsVoice(parsed && (parsed.shortsVoice || parsed));
      writeSettings(cur);
      applyShortsVoiceToPending(cur.shortsVoice); // v2.0.31 goi dang cho duyet doi giong theo
      return sendJson(res, 200, { ok: true, shortsVoice: cur.shortsVoice,
        voiceLabel: shortsVoiceLabel(cur.shortsVoice), ...publicShorts() });
    });
  }
  if (pathname === '/api/shorts/voice-preview' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try { return sendJson(res, 200, await shortsVoicePreview(parsed || {})); }
      catch (e) { return sendJson(res, e.httpStatus || (e.code === 'NO_KEY' ? 401 : 502),
        { ok: false, error: e.message, needConfirmCost: !!e.needConfirmCost, estimate: e.estimate || null }); }
    });
  }
  if (pathname === '/api/shorts' && req.method === 'GET') return sendJson(res, 200, publicShorts());

  /* ----- v1.6.4: render GPU máy Huy 720x1280/24fps ----- */
  if (pathname === '/api/render-gpu' && req.method === 'GET') return sendJson(res, 200, publicRenderGpu());
  if (pathname === '/api/render-gpu/open-chrome' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async () => {
      try { return sendJson(res, 200, openRenderChromeWindow()); }
      catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    });
  }
  if (pathname === '/api/render-gpu/check' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async () => {
      try { return sendJson(res, 200, await checkRenderPackage()); }
      catch (e) { return sendJson(res, e.status || 502, { error: e.message, ...publicRenderGpu() }); }
    });
  }
  if (pathname === '/api/render-gpu/cancel' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try { return sendJson(res, 200, await cancelRenderJob(String((parsed && parsed.code) || '').toUpperCase())); }
      catch (e) { return sendJson(res, e.status || 500, { error: e.message, ...publicRenderGpu() }); }
    });
  }
  if (pathname === '/api/render-gpu/package' && req.method === 'POST') {
    return readJsonBody(req, res, 32 * 1024 * 1024, async (parsed) => {
      try {
        const out = await registerRenderPackage(parsed && parsed.package ? parsed.package : parsed);
        return sendJson(res, 200, { duplicate: out.duplicate, skipped: !!out.skipped,
          skipStatus: out.skipStatus || '', message: out.message || '', ...publicRenderGpu() });
      } catch (e) { return sendJson(res, e.status || 400, { error: e.message, ...publicRenderGpu() }); }
    });
  }
  if (pathname === '/api/render-gpu/frame' && req.method === 'POST') {
    return readJsonBody(req, res, 8 * 1024 * 1024, async (parsed) => {
      try {
        const code = String(parsed.code || '').toUpperCase();
        const index = Number(parsed.index);
        const d = readRenderGpu(); const job = d.jobs.find((j) => j.code === code);
        if (!job) return sendJson(res, 404, { error: 'Chưa thấy gói render ' + code + ' trong app.' });
        if (['done', 'cancelled'].includes(job.status)) {
          return sendJson(res, 409, { error: 'Gói ' + code + ' đã ' +
            (job.status === 'cancelled' ? 'hủy' : 'render xong') + ' — app không render lại mã này.' });
        }
        if (!Number.isInteger(index) || index < 0 || index >= job.totalFrames) {
          return sendJson(res, 400, { error: 'Số khung hình không hợp lệ: ' + parsed.index });
        }
        const m = String(parsed.dataUrl || '').match(/^data:image\/png;base64,(.+)$/);
        if (!m) return sendJson(res, 400, { error: 'Khung hình gửi lên không phải PNG.' });
        const buf = Buffer.from(m[1], 'base64');
        const dims = imageDimensions(buf);
        if (dims.width !== RENDER_W || dims.height !== RENDER_H) {
          return sendJson(res, 400, { error: 'Khung hình phải đúng 720x1280, nhận được ' +
            (dims.width || '?') + 'x' + (dims.height || '?') + '.' });
        }
        const file = renderFramePath(code, index);
        let duplicate = false;
        try { duplicate = fs.statSync(file).size > 100; } catch (_) {}
        if (!duplicate) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file + '.tmp', buf); fs.renameSync(file + '.tmp', file);
        }
        if (parsed.renderer) job.renderer = String(parsed.renderer).slice(0, 200);
        job.status = 'rendering'; job.error = ''; job.updatedAt = Date.now(); writeRenderGpu(d);
        const pub = publicRenderJob(job);
        if (pub.framesDone % 24 === 0 || pub.framesDone === job.totalFrames) {
          putRenderStatus(job).catch(() => {});
        }
        return sendJson(res, 200, { ok: true, duplicate, framesDone: pub.framesDone,
          totalFrames: job.totalFrames, percent: pub.percent });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
    });
  }
  if (pathname === '/api/render-gpu/ffmpeg-check' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try {
        const detected = await detectFfmpeg();
        const code = String((parsed && parsed.code) || '').toUpperCase();
        const d = readRenderGpu();
        const job = code ? d.jobs.find((j) => j.code === code) : d.jobs[0];
        // Đã cài ffmpeg + đã đủ khung cũ thì ghép luôn, không render lại.
        if (detected.available && job && job.status === 'frames-ready' &&
            countRenderFrames(job) >= job.totalFrames) {
          const out = await finishRenderJob(job.code, parsed && parsed.renderer);
          return sendJson(res, 200, { ...out, ffmpeg: ffmpegDetection, autoMuxed: true });
        }
        return sendJson(res, 200, { ok: detected.available, ffmpegMissing: !detected.available,
          ...publicRenderGpu(),
          message: detected.available
            ? '✅ App đã nhận diện ffmpeg: ' + detected.version
            : '⚠️ App chưa tìm thấy ffmpeg trên máy. ' + FFMPEG_GUIDE });
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message, ...publicRenderGpu() }); }
    });
  }
  if (pathname === '/api/render-gpu/approve-api' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try {
        if (!parsed || parsed.confirm !== true)
          return sendJson(res, 400, { error: 'Cần Huy xác nhận duyệt chi phí API trước khi tạo đoạn.' });
        return sendJson(res, 200, await approveApiSegments(String(parsed.code || '').toUpperCase(), { confirmNovVoice: parsed.confirmNovVoice === true, runMode: parsed.runMode }));
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message, needConfirmNovVoice: !!e.needConfirmNovVoice, estimate: e.estimate || null, ...publicRenderGpu() }); }
    });
  }
  if (pathname === '/api/render-gpu/finish' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try {
        const out = await finishRenderJob(String(parsed.code || '').toUpperCase(), parsed.renderer);
        return sendJson(res, 200, out);
      } catch (e) { return sendJson(res, e.status || 500, { error: e.message, ...publicRenderGpu() }); }
    });
  }
  if (pathname === '/api/render-gpu/test-result' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const frames = Math.max(1, Number(parsed.frames || 240));
      const seconds = Math.max(0.01, Number(parsed.seconds || 0));
      const fpsRender = Math.round(frames / seconds * 10) / 10;
      const d = readRenderGpu();
      d.test = { frames, seconds: Math.round(seconds * 100) / 100, fpsRender,
        renderer: String(parsed.renderer || '').slice(0, 200),
        width: RENDER_W, height: RENDER_H, fps: RENDER_FPS,
        estimate2MinSeconds: Math.round(120 * RENDER_FPS / fpsRender),
        at: Date.now() };
      writeRenderGpu(d);
      return sendJson(res, 200, { ok: true, ...publicRenderGpu() });
    });
  }
  if (pathname === '/api/shorts/daily/run' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try {
        const out = await runDailyShorts({ force: !!(parsed && parsed.force), resend: !!(parsed && parsed.resend), resendCode: parsed && parsed.resendCode, characterStyle: parsed && parsed.characterStyle, saveCharacterStyleDefault: !!(parsed && parsed.saveCharacterStyleDefault), genre: parsed && parsed.genre, saveGenreDefault: !!(parsed && parsed.saveGenreDefault), skill: parsed && parsed.skill, saveSkillDefault: !!(parsed && parsed.saveSkillDefault), scriptProvider: parsed && parsed.scriptProvider, voiceSelection: parsed && parsed.voiceSelection, confirmNovVoice: !!(parsed && parsed.confirmNovVoice) });
        return sendJson(res, 200, { ok: true, ...out, ...publicShorts() });
      } catch (e) {
        return sendJson(res, e.status || 502,
          { error: e.message, ...publicShorts() });
      }
    });
  }
  if (pathname === '/api/shorts/daily/manual' && req.method === 'POST') {
    return readJsonBody(req, res, 4200000, async (parsed) => {
      try {
        const out = await runDailyShorts({ manual: true, force: true,
          durationSeconds: parsed && parsed.durationSeconds,
          topic: parsed && parsed.topic, script: parsed && parsed.script,
          characterStyle: parsed && parsed.characterStyle,
          saveCharacterStyleDefault: !!(parsed && parsed.saveCharacterStyleDefault),
          genre: parsed && parsed.genre, saveGenreDefault: !!(parsed && parsed.saveGenreDefault),
          skill: parsed && parsed.skill, saveSkillDefault: !!(parsed && parsed.saveSkillDefault), scriptProvider: parsed && parsed.scriptProvider, voiceSelection: parsed && parsed.voiceSelection, confirmNovVoice: !!(parsed && parsed.confirmNovVoice) });
        return sendJson(res, 200, { ok: true, ...out, ...publicShorts() });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message, ...publicShorts() });
      }
    });
  }
  if (pathname === '/api/shorts/ideas/request' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const data = readShorts();
      let code;
      do { code = 'IDEA-' + Math.random().toString(36).slice(2, 7).toUpperCase(); }
      while (data.ideaRequests.some((r) => r.code === code));
      const direction = String(parsed.direction || '').trim().slice(0, 500);
      const duration = String(parsed.duration || '').trim().slice(0, 80);
      const avoid = String(parsed.avoid || '').trim().slice(0, 500);
      const ideaSel = reconcileSkillSelection(parsed.skill, parsed.genre, parsed.characterStyle);
      const ideaStyle = ideaSel.characterStyle, ideaGenre = ideaSel.genre, ideaSkill = ideaSel.skill;
      saveSkillSelectionDefaults(ideaSel, parsed);
      const request = { id: uid('idea'), code, direction, duration, avoid,
        skill: ideaSkill, skillId: ideaSkill.id, genre: ideaGenre,
        characterStyle: ideaStyle, style: styleField(ideaStyle),
        status: 'waiting', createdAt: Date.now() };
      data.ideaRequests.unshift(request); writeShorts(data);
      const text = 'TUẤN KIỆT XIN GỢI Ý CHỦ ĐỀ SHORTS\n' +
        'Mã: ' + code + '\n' +
        'Hướng chủ đề: ' + (direction || 'Tự do, hợp Shorts 3D realtoon') + '\n' +
        'Thời lượng: ' + (duration || '10 giây') + '\n' +
        'Tránh: ' + (avoid || 'Không có') + '\n' +
        skillText(ideaSkill, ideaGenre, ideaStyle) + '\n' +
        styleFieldText(ideaStyle) + '\n\n' +
        'Muse phía tab Shorts 3D nhận gói này qua kênh Telegram chung, trả lời đúng khối “GỢI Ý CHỦ ĐỀ CHO TUẤN KIỆT” kèm cùng mã ' + code + ', 5 ý dạng: 1. Tên ý | Hook: … | thời lượng | vì sao hợp. ' +
        'App Văn Phòng AI 3D tự kiểm tra Telegram và hiện thẻ gợi ý khi Muse trả, Huy không cần dán tay.';
      try { await putShortsBridge('shorts-idea-request', { code, direction, duration, avoid,
        skill: ideaSkill, skillId: ideaSkill.id, genre: ideaGenre.id, genreDetail: ideaGenre,
        characterStyle: ideaStyle, style: styleField(ideaStyle),
        assetPack: ideaStyle.assetPack, background: ideaStyle.background,
        sender: 'Tuấn Kiệt (Shorts 3D)', createdAt: request.createdAt }); } catch (_) {}
      let telegram = { sent: false, error: '' };
      try {
        const sentMsg = await sendTelegramText(text,
          ['TUẤN KIỆT XIN GỢI Ý CHỦ ĐỀ SHORTS', 'Mã: ' + code, 'Hướng chủ đề:', 'Thời lượng:', 'Tránh:', 'style:']);
        const d2 = readShorts();
        const r2 = d2.ideaRequests.find((r) => r.code === code);
        if (r2) { r2.status = 'sent-telegram'; r2.telegramMessageId = sentMsg && sentMsg.message_id || null;
          r2.telegramTextLength = sentMsg && sentMsg.sentTextLength || text.length;
          r2.telegramError = ''; r2.sentAt = Date.now(); writeShorts(d2); Object.assign(request, r2); }
        telegram = { sent: true, messageId: request.telegramMessageId, sentAt: request.sentAt };
      } catch (e) {
        const d2 = readShorts(); const r2 = d2.ideaRequests.find((r) => r.code === code);
        if (r2) { r2.status = 'send-failed'; r2.telegramError = e.message; writeShorts(d2); Object.assign(request, r2); }
        telegram = { sent: false, error: e.message, errorCode: e.telegramErrorCode || null,
          needTelegramConfig: !!e.needTelegramConfig };
      }
      return sendJson(res, 201, { ok: true, request, text, telegram, ...publicShorts(),
        message: telegram.sent
          ? '✅ Đã gửi gói ' + code + ' lên Telegram lúc ' +
            new Date(telegram.sentAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) +
            ' (message_id ' + telegram.messageId + ') — app tự chờ Muse gợi ý, không cần dán tay.'
          : '⚠️ CHƯA gửi được gói ' + code + ' lên Telegram: ' + telegram.error +
            ' Gói đã copy sẵn để dán tay dự phòng.' });
    });
  }
  if (pathname === '/api/shorts/ideas/import' && req.method === 'POST') {
    return readJsonBody(req, res, 131072, (parsed) => {
      const raw = String(parsed.text || '');
      const out = importShortsIdeasText(raw, 'dán tay');
      if (out.error) return sendJson(res, 400, { error: out.error, pastedText: raw });
      return sendJson(res, 201, { ok: true, set: out.set, warning: out.warning, ...publicShorts(),
        message: '📥 Đã nhận ' + out.set.ideas.length + ' gợi ý chủ đề (' + out.set.code + '). Bấm một thẻ để điền vào form render.' });
    });
  }
  if (pathname === '/api/shorts/ideas/telegram-check' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async () => {
      try {
        const out = await checkTelegram();
        return sendJson(res, 200, { ok: true, freshIdeaSets: out.ideaSets,
          freshShortsVideos: out.shortsVideos, ...publicShorts(),
          message: out.shortsVideos.length
            ? '🎬 Đã nhận video Shorts ' + out.shortsVideos[0].code + ' từ Telegram vào kho Bảo Trâm, chờ Huy duyệt.'
            : out.ideaSets.length
            ? '💡 Muse đã trả ' + out.ideaSets[0].ideas.length + ' gợi ý chủ đề (' + out.ideaSets[0].code + ') qua Telegram — bấm một thẻ để điền form render.'
            : '📩 Đã kiểm tra Telegram, Muse chưa trả gợi ý chủ đề.' });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message, needTelegramConfig: /Chưa nhập token|Chưa cấu hình/.test(e.message) });
      }
    });
  }
  if (pathname === '/api/shorts/telegram-check' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async () => {
      try {
        const out = await checkTelegram();
        return sendJson(res, 200, { ok: true, freshShortsVideos: out.shortsVideos,
          freshIdeaSets: out.ideaSets, note: out.note, ...publicShorts(),
          message: out.shortsVideos.length
            ? '🎬 Đã nhận video Shorts ' + out.shortsVideos[0].code + ' từ Telegram vào kho Bảo Trâm, chờ Huy duyệt.'
            : '📩 Đã kiểm tra Telegram, chưa thấy MP4 kết quả đúng mã SHORTS. ' + out.note });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message,
          needTelegramConfig: !!e.needTelegramConfig || /Chưa nhập token|Chưa cấu hình/.test(e.message) });
      }
    });
  }
  if (pathname === '/api/shorts/jobs' && req.method === 'POST') {
    return readJsonBody(req, res, 4200000, async (parsed) => {
      const topic = String(parsed.topic || '').trim().slice(0, 4000);
      if (!topic) return sendJson(res, 400, { error: 'Nhập chủ đề/kịch bản Shorts trước nhé.' });
      let code; const data = readShorts();
      do { code = 'SHORTS-' + Math.random().toString(36).slice(2, 7).toUpperCase(); }
      while (data.jobs.some((j) => j.code === code));
      const hookM = topic.match(/(?:^|\n)\s*Hook\s*:\s*([^\n]+)/i);
      const directionM = topic.match(/(?:^|\n)\s*Hướng triển khai\s*:\s*([^\n]+)/i);
      const title = topic.split('\n').map((x) => x.trim()).find(Boolean) || topic;
      const sel = reconcileSkillSelection(parsed.skill, parsed.genre, parsed.characterStyle);
      const characterStyle = sel.characterStyle, genre = sel.genre, skill = sel.skill;
      saveSkillSelectionDefaults(sel, parsed);
      const job = { id: uid('shorts'), code, topic,
        duration: String(parsed.duration || '10 giây').trim().slice(0, 60) || '10 giây',
        voice: shortsVoiceLabel(parsed.voiceSelection || readSettings().shortsVoice),
        voiceSelection: cleanShortsVoice(parsed.voiceSelection || readSettings().shortsVoice),
        note: String(parsed.note || '').trim().slice(0, 2000),
        status: 'sending-telegram', telegramStatus: 'sending', telegramError: '',
        telegramMessageId: null, sentAt: null, mediaId: null, characterStyle, genre, skill, skillId: skill.id, createdAt: Date.now() };
      data.jobs.unshift(job); writeShorts(data);
      const text = 'GÓI VIỆC SHORTS 3D REALTOON [' + code + ']\n' +
        'Mã: ' + code + '\n' +
        'Tuấn Kiệt (Shorts 3D) giao việc từ app Văn Phòng AI 3D. Bot Muse nhận gói này trên kênh Telegram và render thật bằng realtoon-shorts nhé.\n\n' +
        'Chủ đề/kịch bản: ' + topic + '\n' +
        'Hook: ' + (hookM ? hookM[1].trim() : '(nằm trong chủ đề/kịch bản ở trên)') + '\n' +
        'Hướng triển khai: ' + (directionM ? directionM[1].trim() : '(theo chủ đề/kịch bản ở trên)') + '\n' +
        'Thời lượng: ' + job.duration + '\nGiọng: ' + job.voice + '\n' + skillText(skill, genre, characterStyle) + '\n' + genreText(genre) + '\n' + characterStyleText(characterStyle) + '\n' + styleFieldText(characterStyle) + '\n' +
        'Ghi chú: ' + (job.note || 'Không có') +
        '\n\nRender xong gửi file video MP4 lên kênh Telegram này, caption bắt buộc chứa đúng mã ' + code +
        ' để app tự tải về ket-qua và đăng ký kho Bảo Trâm Chờ duyệt gắn mã việc. ' +
        'Nếu app không nhìn thấy file do giới hạn Telegram bot-không-thấy-bot, Huy tải MP4 từ kênh rồi bấm "📥 Nhận video Shorts về kho" trong app. ' +
        'Lưu ý máy render không GPU, 10 giây có thể mất hàng chục phút.';
      let telegram = { sent: false, error: '' };
      try {
        const sentMsg = await sendTelegramText(text,
          ['GÓI VIỆC SHORTS 3D REALTOON [' + code + ']', 'Mã: ' + code,
           'Chủ đề/kịch bản:', title.slice(0, 80), 'Hook:', 'Hướng triển khai:',
           'Thời lượng: ' + job.duration, 'Giọng: ' + job.voice, 'Ghi chú:']);
        const d2 = readShorts(); const j2 = d2.jobs.find((j) => j.code === code);
        if (j2) { j2.status = 'sent'; j2.telegramStatus = 'sent';
          j2.telegramMessageId = sentMsg && sentMsg.message_id || null;
          j2.telegramTextLength = sentMsg && sentMsg.sentTextLength || text.length;
          j2.telegramError = ''; j2.sentAt = Date.now(); writeShorts(d2); Object.assign(job, j2); }
        telegram = { sent: true, messageId: job.telegramMessageId, sentAt: job.sentAt };
      } catch (e) {
        const d2 = readShorts(); const j2 = d2.jobs.find((j) => j.code === code);
        if (j2) { j2.status = 'send-failed'; j2.telegramStatus = 'failed';
          j2.telegramError = e.message; writeShorts(d2); Object.assign(job, j2); }
        telegram = { sent: false, error: e.message, errorCode: e.telegramErrorCode || null,
          needTelegramConfig: !!e.needTelegramConfig };
      }
      return sendJson(res, 201, { ok: true, job, text, telegram, ...publicShorts(),
        message: telegram.sent
          ? '✅ Đã gửi gói ' + code + ' lên Telegram lúc ' +
            new Date(telegram.sentAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) +
            ' (message_id ' + telegram.messageId + ') — Tuấn Kiệt đang chờ Muse render, app tự kiểm tra video kết quả.'
          : '⚠️ CHƯA gửi được gói ' + code + ' lên Telegram: ' + telegram.error +
            ' Gói đã copy sẵn để Huy gửi tay dự phòng.',
        note: 'Không mở muse.ai. Chiều gửi chỉ coi là thành công khi Telegram xác nhận message_id. ' +
          'Chiều nhận MP4 phụ thuộc bot trong Cài đặt có nhìn thấy file qua getUpdates hay không (giới hạn bot-không-thấy-bot); không thấy thì tải MP4 từ kênh và nhận tay về kho.' });
    });
  }
  const shortsRecv = pathname.match(/^\/api\/shorts\/jobs\/([^/]+)\/receive$/);
  if (shortsRecv && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readShorts();
      const job = data.jobs.find((j) => j.id === decodeURIComponent(shortsRecv[1]) || j.code === decodeURIComponent(shortsRecv[1]));
      if (!job) return sendJson(res, 404, { error: 'Không tìm thấy việc Shorts với mã này.' });
      const uploadId = path.basename(String(parsed.uploadId || ''));
      const file = path.join(UPLOADS_DIR, uploadId);
      if (!uploadId || !fs.existsSync(file)) return sendJson(res, 400, { error: 'Chưa nhận được file MP4 Shorts.' });
      const ext = path.extname(uploadId).toLowerCase();
      if (!['.mp4', '.mov', '.webm'].includes(ext)) return sendJson(res, 400, { error: 'Chỉ nhận file video MP4/MOV/WebM.' });
      const buf = fs.readFileSync(file);
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      const dup = readMedia().find((m) => m.hash === hash);
      if (dup) { job.mediaId = dup.id; writeShorts(data);
        return sendJson(res, 200, { ok: true, duplicate: true, entry: publicMedia(dup), ...publicShorts() }); }
      const saved = saveResultFile(buf, { kind: 'video', title: 'Shorts 3D ' + job.code, ext });
      const entry = registerMedia({ id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        type: 'video', source: 'muse-real', sourceLabel: 'Muse thật (chat)',
        creator: 'Tuấn Kiệt (Shorts 3D)', creatorId: 'shorts-3d', origin: 'shorts-real-Muse',
        taskId: null, shortsCode: job.code, prompt: job.topic, model: 'realtoon-shorts (Muse thật)',
        filePath: saved.rel, fileName: path.basename(saved.rel),
        originalName: String(parsed.name || 'shorts.mp4').slice(0, 160),
        size: buf.length, hash, width: Number(parsed.width) || null, height: Number(parsed.height) || null,
        codec: videoCodec(buf), duration: Number(parsed.duration) || null, aspect: '9:16',
        status: 'review', createdAt: Date.now(), providerJobId: null });
      job.mediaId = entry.id; writeShorts(data);
      socialAutoPost('tiep-nhan-video', '📥 Mình vừa nhận video Shorts 3D ' + job.code +
        ' từ Muse thật, đã lưu kho ket-qua. Chờ sếp Huy duyệt! 🎬',
        { eventKey: 'media-' + entry.id, mediaId: entry.id, tags: ['#Shorts3D'] });
      return sendJson(res, 201, { ok: true, entry: publicMedia(entry), ...publicShorts(),
        message: '📥 Bảo Trâm đã nhận video Shorts ' + job.code + ' vào kho, chờ sếp duyệt.' });
    });
  }


  if (pathname === '/api/win-products/claude-request' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const count = Math.max(1, Math.min(30, Number(parsed.count) || 5));
      const direction = String(parsed.direction || '').trim().slice(0, 500);
      const note = String(parsed.note || '').trim().slice(0, 2000);
      const data = readWin(); let code;
      do { code = 'WIN-' + Math.random().toString(36).slice(2, 7).toUpperCase(); }
      while ((data.requests || []).some((r) => r.code === code));
      const request = { id: uid('winreq'), code, count, direction, note,
        status: 'waiting', createdAt: Date.now() };
      data.requests = [request, ...(data.requests || [])]; writeWin(data);
      const today = new Date().toLocaleDateString('vi-VN');
      const text = 'KHÁNH LINH GỬI MUSE THẬT TÌM SẢN PHẨM WIN\n' +
        'Mã: ' + code + '\n' +
        'Số lượng: ' + count + ' sản phẩm\n' +
        'Hướng/ngày: ' + (direction || ('Danh sách hôm nay ' + today)) + '\n' +
        (note ? 'Ghi chú của Huy: ' + note + '\n' : '') +
        '\nTiêu chí của Huy (giữ đúng):\n' +
        '- Chỉ thời trang nữ: áo, váy, đầm, set/bộ nguyên bộ (bộ có quần được); KHÔNG quần lẻ, KHÔNG chân váy.\n' +
        '- Tìm công khai, không cần nick/mật khẩu TikTok.\n' +
        '- Mỗi sản phẩm: tên + link TikTok/TikTok Shop + ảnh thật đính kèm hiện trực tiếp; giá nếu hiện công khai; hoa hồng ghi rõ chưa xác minh nếu không hiện công khai.\n' +
        '- Không bịa sản phẩm/link/ảnh/giá/hoa hồng; không có ảnh thật thì ghi rõ chưa có ảnh thật, không thay ảnh AI/ảnh khác.\n' +
        '- Kèm file san-pham-win-YYYY-MM-DD.json chứa tất cả ảnh thật lấy được (tối đa 12 ảnh/sản phẩm, ưu tiên nhúng base64) để Huy nhập lại vào app Văn Phòng AI 3D bằng nút “📥 Nhận sản phẩm từ Muse” (mã ' + code + ').\n\n' +
        'Huy dán gói này vào tab sản phẩm win hoặc Văn phòng AI — Quản lý để chính Muse tìm luôn.';
      return sendJson(res, 201, { ok: true, request, text, ...readWin(),
        message: '🧡 Đã tạo gói ' + code + ' gửi Muse thật tìm ' + count + ' sản phẩm win — dán sang tab sản phẩm win/Quản lý nhé.' });
    });
  }
  if (pathname === '/api/win-products/claude-import' && req.method === 'POST') {
    return readJsonBody(req, res, 24 * 1024 * 1024, async (parsed) => {
      let list = null; let code = String(parsed.code || '').toUpperCase();
      if (Array.isArray(parsed.products) && parsed.products.length) list = parsed.products;
      else if (parsed.json && typeof parsed.json === 'object') {
        list = Array.isArray(parsed.json) ? parsed.json : (parsed.json.products || parsed.json.items || []);
        code = code || String(parsed.json.code || parsed.json.winCode || '').toUpperCase();
      }
      if (!list || !list.length) {
        const out = parseClaudeWinText(parsed.text || '');
        if (out.error) return sendJson(res, 400, { error: out.error, pastedText: String(parsed.text || '') });
        list = out.products; code = code || out.code;
      }
      const data0 = readWin();
      const request = (data0.requests || []).find((r) => r.code === code);
      const warning = code && !request
        ? '⚠️ Mã ' + code + ' không khớp gói nào trong app, em vẫn nhận sản phẩm để Huy dùng.' : '';
      const out = importWinProducts(list, 'Muse thật (tab sản phẩm win)',
        { source: 'Muse thật (tab sản phẩm win)', approvalStatus: 'pending', winCode: code || '' });
      if (!out.products.length) {
        return sendJson(res, 422, { error: 'Danh sách nhận được không có món nào đúng tiêu chí (áo/váy/đầm/set-bộ, link TikTok). Kiểm tra lại tên/link rồi nhận lại nhé, em không thêm món sai tiêu chí.',
          pastedText: String(parsed.text || '') });
      }
      const columns = []; // v1.5.0: không tạo cột Motion video từ sản phẩm win
      const data = readWin();
      out.products.forEach((p) => {
        const cur = data.products.find((x) => x.id === p.id);
        if (cur) { cur.approvalStatus = cur.approvalStatus || 'pending';
          if (code) cur.winCode = code; }
      });
      if (request) {
        const req2 = (data.requests || []).find((r) => r.code === code);
        if (req2) { req2.status = 'received'; req2.receivedAt = Date.now();
          req2.receivedCount = out.added.length; }
      }
      writeWin(data);
      socialAutoPost('san-pham-win', '🧡 Muse thật vừa gửi ' + out.added.length +
        ' sản phẩm win mới' + (code ? ' (' + code + ')' : '') +
        ', mình đã nhập vào danh sách Khánh Linh. Chờ sếp Huy duyệt rồi tạo ảnh thay trang phục! 🛍️',
        { eventKey: 'win-claude-' + (code || Date.now()), tags: ['#SanPhamWin', '#TikTokShop'] });
      return sendJson(res, 201, { ok: true, added: out.added, products: out.products,
        createdColumns: columns, warning, ...publicMotion(), ...readWin(),
        message: '📥 Đã nhận ' + out.added.length + ' sản phẩm mới từ Muse thật' +
          (out.products.length > out.added.length ? ' (' + (out.products.length - out.added.length) + ' món đã có, không thêm trùng)' : '') +
          ', vào danh sách Khánh Linh chờ bấm Tạo ảnh (Thay trang phục). Món mới chờ Huy duyệt qua tab Quản lý.' +
          (warning ? ' ' + warning : '') });
    });
  }
  if (pathname === '/api/win-products' && req.method === 'GET') {
    const data = readWin();
    return sendJson(res, 200, { ok: true, ...data, searchState: { ...winSearchState } });
  }
  if (pathname === '/api/win-products/search' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      try {
        const out = await runWinSearch({ count: parsed.count, one: !!parsed.one });
        return sendJson(res, 200, {
          ok: true, added: out.added, ...out.data,
          message: out.added.length
            ? '🛍️ Nhân viên Sản phẩm win tìm được ' + out.added.length + ' sản phẩm mới, đã gửi vào máy tính Giám đốc.'
            : out.data.lastError,
        });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message, ...readWin() });
      }
    });
  }
  if (pathname === '/api/win-products/add-link' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const link = extractTikTokUrl(String(parsed.link || '')) || String(parsed.link || '').trim();
      if (!/^https?:\/\//.test(link)) return sendJson(res, 400, { error: 'Dán link sản phẩm TikTok/TikTok Shop hợp lệ nhé.' });
      try {
        const enriched = await enrichPublicLink(link);
        const product = cleanWinProduct({ ...enriched, source: 'Huy dán link, nhân viên lấy dữ liệu công khai' });
        if (!product) {
          return sendJson(res, 422, {
            error: 'Link này không đúng tiêu chí sản phẩm win (chỉ áo, váy, đầm, set/bộ nguyên bộ; không quần lẻ, không chân váy) hoặc trang công khai không hiện tên sản phẩm. Tên lấy được: "' +
              (enriched.name || 'không có') + '". Không thêm món không đúng tiêu chí.',
          });
        }
        const data = readWin();
        if (data.products.some((p) => canonicalLink(p.link) === canonicalLink(product.link))) {
          return sendJson(res, 200, { ok: true, added: [], message: 'Sản phẩm này đã có trong danh sách rồi, không thêm trùng.', ...data });
        }
        data.products.unshift(product);
        data.unseen = Number(data.unseen || 0) + 1;
        data.lastError = '';
        writeWin(data);
        return sendJson(res, 201, { ok: true, added: [product], message: '🛍️ Đã bổ sung sản phẩm vào máy tính Giám đốc.', ...data });
      } catch (e) {
        return sendJson(res, 502, {
          error: 'Không lấy được dữ liệu công khai từ link này: ' + e.message +
            ' TikTok có thể chặn trang sản phẩm theo vùng/máy. Không bịa tên/ảnh/giá.',
        });
      }
    });
  }
  if (pathname === '/api/win-products/seen' && req.method === 'POST') {
    const data = readWin(); data.unseen = 0; writeWin(data);
    return sendJson(res, 200, { ok: true, ...data });
  }
  if (pathname === '/api/win-products/settings' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readWin();
      data.settings.auto18 = !!parsed.auto18;
      writeWin(data);
      return sendJson(res, 200, { ok: true, ...data,
        message: data.settings.auto18
          ? 'Đã bật tự tìm sản phẩm win lúc 18:00 mỗi ngày khi app đang mở.'
          : 'Đã tắt tự tìm 18:00. Nhân viên chỉ tìm khi Huy bấm nút.' });
    });
  }
  if (pathname === '/api/win-products/export' && req.method === 'GET') {
    return sendJson(res, 200, winExportJson());
  }
  const winOrdersRoute = pathname.match(/^\/api\/win-products\/([^/]+)\/orders$/);
  if (winOrdersRoute && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readWin();
      const product = data.products.find((p) => p.id === decodeURIComponent(winOrdersRoute[1]));
      if (!product) return sendJson(res, 404, { error: 'Không thấy sản phẩm này trong danh sách nữa. Tải lại danh sách rồi nhập đơn nhé.' });
      const date = String(parsed.date || '').trim();
      const probe = cleanWinOrders([{ date, count: 0 }]);
      if (!probe.length) return sendJson(res, 400, { error: 'Ngày nhập đơn chưa đúng (chọn ngày trên lịch nhé).' });
      const book = readWinOrders();
      const key = winOrderKey(product);
      const cur = book.byKey[key] || { name: product.name, link: product.link, kind:'product', orders: cleanWinOrders(product.orders) };
      const deleting = parsed.count === null || parsed.count === '' || parsed.delete === true;
      let orders;
      if (deleting) {
        orders = cur.orders.filter((e) => e.date !== date);
      } else {
        const count = Math.round(Number(parsed.count));
        if (!Number.isFinite(count) || count < 0 || count > 1000000) {
          return sendJson(res, 400, { error: 'Số đơn phải là số nguyên từ 0 trở lên nhé.' });
        }
        orders = cleanWinOrders([...cur.orders.filter((e) => e.date !== date), { date, count, commission:Math.max(0,Number(parsed.commission)||0), views:Math.max(0,Math.round(Number(parsed.views)||0)), videoTitle:String(parsed.videoTitle||'').slice(0,240), videoLink:String(parsed.videoLink||'').slice(0,600), source:'manual' }]);
      }
      if (orders.length) book.byKey[key] = { name: product.name, link: product.link, kind:cur.kind||'product', videoTitle:cur.videoTitle||'', videoLink:cur.videoLink||'', orders };
      else delete book.byKey[key];
      writeWinOrders(book);
      const fresh = readWin();
      const saved = fresh.products.find((p) => p.id === product.id);
      return sendJson(res, 200, { ok: true, ...fresh, product: saved,
        message: deleting ? '🗑 Đã xóa số đơn ngày ' + date + ' của món này.'
          : '📈 Đã lưu ' + Math.round(Number(parsed.count)) + ' đơn ngày ' + date +
            ' — tổng ' + (saved ? saved.orderStats.total : 0) + ' đơn.' });
    });
  }

  if (pathname === '/api/tiktok-metrics' && req.method === 'GET') {
    return sendJson(res,200,{ok:true,...tiktokMetricsPayload()});
  }
  if (pathname === '/api/tiktok-metrics/manual' && req.method === 'POST') {
    return readJsonBody(req,res,65536,(parsed)=>{
      const date=parseMetricDate(parsed.date),name=String(parsed.name||'').trim().slice(0,240),
        link=String(parsed.link||'').trim().slice(0,600),videoTitle=String(parsed.videoTitle||'').trim().slice(0,240),
        videoLink=String(parsed.videoLink||'').trim().slice(0,600);
      if(!date)return sendJson(res,400,{error:'Chọn ngày hợp lệ nhé.'});
      if(!name&&!link&&!videoTitle&&!videoLink)return sendJson(res,400,{error:'Nhập tên/link sản phẩm hoặc video nhé.'});
      const key=metricEntityKey(name,link,videoTitle,videoLink);
      const book=readWinOrders(),cur=book.byKey[key]||{name,link,kind:videoTitle||videoLink?'video':'manual',videoTitle,videoLink,orders:[]};
      const existed=cur.orders.some(e=>e.date===date);
      cur.name=name||cur.name;cur.link=link||cur.link;cur.videoTitle=videoTitle||cur.videoTitle;cur.videoLink=videoLink||cur.videoLink;
      cur.kind=videoTitle||videoLink?'video':(cur.kind||'manual');
      cur.orders=cleanWinOrders([...cur.orders.filter(e=>e.date!==date),{date,count:Math.max(0,Math.round(Number(parsed.count)||0)),
        commission:Math.max(0,Number(parsed.commission)||0),views:Math.max(0,Math.round(Number(parsed.views)||0)),videoTitle,videoLink,source:'manual'}]);
      book.byKey[key]=cur;writeWinOrders(book);
      return sendJson(res,200,{ok:true,...readWin(),message:(existed?'↻ Đã cập nhật (không trùng) ':'💾 Đã lưu ')+'số liệu ngày '+date+'.'});
    });
  }
  if ((pathname === '/api/tiktok-metrics/import-preview' || pathname === '/api/tiktok-metrics/import-commit') && req.method === 'POST') {
    return readJsonBody(req,res,20*1024*1024,(parsed)=>{
      try{
        const analysis=metricImportAnalyze(parsed.fileName,parsed.base64,parsed.mapping);
        if(pathname.endsWith('preview'))return sendJson(res,200,{ok:true,...analysis,rows:analysis.rows.slice(0,50),
          message:'Xem trước '+analysis.validRows+' dòng hợp lệ, '+analysis.duplicateRows+' dòng trùng ngày+sản phẩm/video, chưa lưu.'});
        if(analysis.mapping.date<0)return sendJson(res,400,{error:'Chưa khớp cột Ngày. Chọn cột ngày rồi xem trước lại.'});
        const mode=parsed.duplicateMode==='update'?'update':'skip';
        const book=readWinOrders();let added=0,updated=0,skipped=0;
        for(const r of analysis.rows){
          const cur=book.byKey[r.key]||{name:r.name,link:r.link,kind:r.kind,videoTitle:r.videoTitle,videoLink:r.videoLink,orders:[]};
          const exists=cur.orders.some(e=>e.date===r.date);
          if(exists&&mode==='skip'){skipped++;continue;}
          cur.name=r.name||cur.name;cur.link=r.link||cur.link;cur.kind=r.kind||cur.kind;
          cur.videoTitle=r.videoTitle||cur.videoTitle;cur.videoLink=r.videoLink||cur.videoLink;
          cur.orders=cleanWinOrders([...cur.orders.filter(e=>e.date!==r.date),
            {date:r.date,count:r.count,commission:r.commission,views:r.views,videoTitle:r.videoTitle,videoLink:r.videoLink,source:'import'}]);
          book.byKey[r.key]=cur; if(exists)updated++;else added++;
        }
        writeWinOrders(book);
        return sendJson(res,200,{ok:true,added,updated,skipped,...readWin(),
          message:'📥 Import xong: thêm '+added+' ngày mới, cập nhật '+updated+', bỏ trùng '+skipped+'.'});
      }catch(e){return sendJson(res,400,{error:e.message});}
    });
  }
  const winDelete = pathname.match(/^\/api\/win-products\/([^/]+)$/);
  if (winDelete && req.method === 'DELETE') {
    const data = readWin();
    data.products = data.products.filter((p) => p.id !== decodeURIComponent(winDelete[1]));
    writeWin(data);
    return sendJson(res, 200, { ok: true, ...data });
  }


  if (pathname === '/api/trends' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...readTrends(), searchState: { ...trendSearchState } });
  }
  if (pathname === '/api/trends/search' && req.method === 'POST') {
    return (async () => { try {
      const out = await runTrendSearch();
      return sendJson(res, 200, {
        ok: true, added: out.added, ...out.data,
        message: out.added.length
          ? '🔥 Có ' + out.added.length + ' trend mới, nhân viên Bắt trend đã gửi gợi ý vào máy tính Giám đốc.'
          : out.data.lastError,
      });
    } catch (e) {
      return sendJson(res, e.status || 502, { error: e.message, ...readTrends() });
    } })();
  }
  if (pathname === '/api/trends/claude-request' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const count = Math.max(1, Math.min(20, Number(parsed.count) || 6));
      const direction = String(parsed.direction || '').trim().slice(0, 300);
      const note = String(parsed.note || '').trim().slice(0, 500);
      let code;
      const data = readTrends();
      do { code = 'TREND-' + Math.random().toString(36).slice(2, 7).toUpperCase(); }
      while ((data.requests || []).some((r) => r.code === code));
      const reqItem = { code, count, direction, note, status: 'waiting', createdAt: Date.now() };
      data.requests = [reqItem, ...(data.requests || [])].slice(0, 30);
      writeTrends(data);
      const text = [
        'GIA BẢO XIN MUSE BẮT TREND TIKTOK',
        'Mã: ' + code,
        'Số lượng: ' + count + ' trend',
        'Hướng: ' + (direction || 'nhạc hot, điệu nhảy, mẫu video thời trang nữ đang trend tại Việt Nam'),
        note ? 'Ghi chú: ' + note : '',
        '',
        'Muse ơi, tìm trend TikTok thật đang hot (nhạc/điệu nhảy/mẫu video thời trang nữ/hashtag), hợp Hải Anh/Hạ Vii/sản phẩm win/Motion Control.',
        'Chỉ link TikTok thật, tìm công khai, không bịa trend/link/số liệu; nguồn chặn thì báo rõ.',
        'Trả mỗi trend một dòng đúng định dạng để app tự nhận:',
        'Tên trend | https://www.tiktok.com/@.../video/... | dance/music/video/hashtag | hợp ai | ý tưởng áp dụng',
        'Kèm mã ' + code + ' ở đầu bài trả lời nhé.',
      ].filter(Boolean).join('\n');
      return sendJson(res, 201, { ok: true, request: reqItem, text, ...data,
        message: '🔥 Đã tạo gói ' + code + ' — dán vào tab Bắt trend TikTok để chính Muse bắt trend.' });
    });
  }
  if (pathname === '/api/trends/claude-import' && req.method === 'POST') {
    return readJsonBody(req, res, 262144, (parsed) => {
      const text = String(parsed.text || '');
      const items = parseClaudeTrends(text);
      if (!items.length) {
        return sendJson(res, 422, { error: 'Chưa nhận được trend nào từ đoạn dán — cần mỗi dòng có tên trend kèm link TikTok thật (định dạng: Tên | link | loại | hợp ai | ý tưởng). Text Huy dán vẫn giữ nguyên.',
          pastedText: text, ...readTrends() });
      }
      const data = readTrends();
      const existing = new Set(data.trends.map((t) => canonicalLink(t.link)));
      const fresh = items.filter((t) => !existing.has(canonicalLink(t.link)));
      data.trends = [...fresh, ...data.trends].slice(0, 200);
      data.unseen = Number(data.unseen || 0) + fresh.length;
      data.lastError = '';
      const codeM = text.match(/TREND-[A-Z0-9]{5}/i);
      if (codeM) {
        const r = (data.requests || []).find((x) => x.code === codeM[0].toUpperCase());
        if (r) { r.status = 'done'; r.receivedAt = Date.now(); }
      }
      writeTrends(data);
      return sendJson(res, 201, { ok: true, added: fresh, ...data,
        message: fresh.length
          ? '🔥 Đã nhận ' + fresh.length + ' trend từ Muse thật — bấm Gửi sang Motion Control hoặc Gửi Muse phân tích thay mẫu trên từng thẻ nhé.'
          : 'Các trend Muse gửi đã có trong danh sách rồi, không thêm trùng.' });
    });
  }
  if (pathname === '/api/trends/settings' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const data = readTrends();
      data.settings.auto = !!parsed.auto;
      writeTrends(data);
      return sendJson(res, 200, { ok: true, ...data,
        message: data.settings.auto
          ? 'Đã bật tự tìm trend mỗi 45 phút khi app đang mở (không tốn key cho phần tìm công khai).'
          : 'Đã tắt tự tìm trend. Nhân viên chỉ tìm khi Huy bấm Tìm trend ngay.' });
    });
  }
  if (pathname === '/api/trends/seen' && req.method === 'POST') {
    const data = readTrends(); data.unseen = 0; writeTrends(data);
    return sendJson(res, 200, { ok: true, ...data });
  }
  if (pathname === '/api/trends/add-link' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const link = extractTikTokUrl(String(parsed.link || ''));
      if (!link) return sendJson(res, 400, { error: 'Dán link TikTok hợp lệ để nhân viên Bắt trend phân tích nhé.' });
      let enriched = { name: '', image_url: '' };
      const meta = /\/video\//i.test(link) ? await resolveTikTokMeta(link) : null;
      if (meta) {
        enriched.name = meta.name; enriched.image_url = meta.image_url; enriched.duration = meta.duration;
      }
      if (!enriched.name || !enriched.image_url) {
        try {
          const e = await enrichPublicLink(link);
          if (!enriched.name && e.name && !/tiktok - make your day/i.test(e.name)) enriched.name = e.name;
          if (!enriched.image_url) enriched.image_url = e.image_url;
          enriched.link = e.link;
        } catch (_) {}
      }
      const trend = cleanTrend({
        name: enriched.name || 'Video TikTok Huy gửi để phân tích',
        link: enriched.link || link, image_url: enriched.image_url,
        type: parsed.type, duration: enriched.duration || '', source: 'Huy dán link TikTok',
      });
      if (!trend) return sendJson(res, 422, { error: 'Link này chưa phân tích được thành gợi ý trend.' });
      const data = readTrends();
      if (data.trends.some((t) => canonicalLink(t.link) === canonicalLink(trend.link))) {
        return sendJson(res, 200, { ok: true, added: [], message: 'Trend/link này đã có trong danh sách rồi.', ...data });
      }
      data.trends.unshift(trend);
      data.unseen = Number(data.unseen || 0) + 1;
      data.lastError = '';
      writeTrends(data);
      return sendJson(res, 201, { ok: true, added: [trend], message: '🔥 Đã thêm gợi ý từ link của Huy vào máy tính Giám đốc.', ...data });
    });
  }
  const trendAction = pathname.match(/^\/api\/trends\/([^/]+)\/(dismiss|seen|assign|analyze)$/);
  if (trendAction && req.method === 'POST') {
    const trendId = decodeURIComponent(trendAction[1]);
    const action = trendAction[2];
    return readJsonBody(req, res, 65536, async (parsed) => {
      const data = readTrends();
      const trend = data.trends.find((t) => t.id === trendId);
      if (!trend) return sendJson(res, 404, { error: 'Không tìm thấy gợi ý trend này.' });
      if (action === 'dismiss' || action === 'seen') {
        trend.status = action === 'dismiss' ? 'dismissed' : 'seen';
        writeTrends(data);
        return sendJson(res, 200, { ok: true, ...data });
      }
      if (action === 'analyze') {
        const { provider, cfg } = activeAiConfig();
        if (!cfg.apiKey) {
          return sendJson(res, 400, {
            error: 'Phân tích sâu cần AI text, nhưng chưa có key ' + PROVIDER_LABEL[provider] +
              ' trong ⚙️ Cài đặt AI. Phần tìm trend công khai không tốn key; Huy thêm key rồi bấm Phân tích sâu lại.',
          });
        }
        try {
          const out = await callAI({
            system: ROLE_PROMPTS['bat-trend'] + COMMON_RULES,
            user: 'Phân tích sâu trend sau dựa đúng dữ liệu này, không bịa thêm link/số liệu:\n' +
              JSON.stringify(trend, null, 2) +
              '\nNêu: vì sao đáng làm, hợp Hải Anh/Hạ Vii/Sản phẩm win/Motion Control nào, kịch bản/brief ngắn, độ khó, rủi ro.',
            provider, cfg,
          });
          trend.analysis = out.text.slice(0, 4000);
          trend.status = 'seen';
          writeTrends(data);
          return sendJson(res, 200, { ok: true, trend, ...data });
        } catch (e) {
          return sendJson(res, 502, { error: 'Phân tích sâu lỗi: ' + e.message });
        }
      }
      // assign: giao việc ngay cho nhân viên phù hợp, hoặc mở Motion Control với link sẵn
      const assignee = ['hai-anh', 'ha-vii', 'san-pham-win', 'bat-trend', 'bien-kich'].includes(parsed.assignee)
        ? parsed.assignee
        : (/sản phẩm win/i.test(trend.fit) && trend.type === 'video' ? 'san-pham-win' : 'hai-anh');
      const task = {
        id: uid('viec'), title: '🔥 Trend: ' + trend.name.slice(0, 110),
        note: 'Link mẫu thật: ' + trend.link + '\nLoại: ' + trend.type +
          '\nHợp với: ' + trend.fit + '\nÝ tưởng áp dụng: ' + trend.idea +
          (trend.analysis ? '\nPhân tích sâu:\n' + trend.analysis : ''),
        assignee, status: 'doing', createdAt: Date.now(), result: '', error: '',
        runState: null, attempts: [], feedback: '', parentId: null, kind: 'text',
        mediaSource: null, aspect: '9:16', duration: 5, refUploadId: null,
        mediaId: null, providerJobId: null, providerJobKind: null, mediaStatus: '',
        origin: 'trend', creatorName: 'Gia Bảo (Bắt trend TikTok)', costConfirmed: false,
      };
      const tasks = readTasks(); tasks.unshift(task); writeTasks(tasks);
      trend.status = 'assigned';
      writeTrends(data);
      if (parsed.autoRun !== false) enqueueRun(task.id, {});
      return sendJson(res, 201, {
        ok: true, task, tasks: readTasks(), ...data,
        message: '🔥 Đã giao việc trend cho ' + (readStaff().find((s) => s.id === assignee)?.name || assignee) + '.',
      });
    });
  }



  if (pathname === '/api/replace' && req.method === 'GET') {
    maybeAutoStitchReplaceJobs();
    return sendJson(res, 200, { ok: true, ...publicReplace() });
  }
  if (pathname === '/api/replace/jobs' && req.method === 'POST') {
    return readJsonBody(req, res, 14 * 1024 * 1024, async (parsed) => {
      if (!parsed.imageUploadId) return sendJson(res, 400, { error: 'Gửi ảnh mẫu tham chiếu trước nhé (người mẫu + trang phục muốn thay vào).' });
      if (!parsed.tiktokUrl && !parsed.videoUploadId) {
        return sendJson(res, 400, { error: 'Gửi link TikTok hoặc tải file video gốc lên để nhân viên phân tích.' });
      }
      const data = readReplace();
      const job = {
        id: uid('replace'), imageUploadId: String(parsed.imageUploadId).slice(0, 140),
        faceUploadId: parsed.faceUploadId ? String(parsed.faceUploadId).slice(0, 140) : null,
        faceSource: parsed.faceUploadId ? (parsed.faceSource === 'auto-crop' ? 'auto-crop' : 'upload') : null,
        videoUploadId: parsed.videoUploadId ? String(parsed.videoUploadId).slice(0, 140) : null,
        tiktokUrl: String(parsed.tiktokUrl || '').trim().slice(0, 600),
        note: String(parsed.note || '').trim().slice(0, 2000),
        status: 'analyzing', analysis: '', error: '', errorKind: '', taskIds: [], segments: 1, frames: [],
        analysisStartedAt: Date.now(), analysisRunId: 0,
        videoTitle: '', videoDuration: Number(parsed.videoDuration) || null, mergedMediaId: null, createdAt: Date.now(),
      };
      data.jobs.unshift(job);
      replaceChat(data, 'user', '🖼 Ảnh mẫu + ' + (job.tiktokUrl ? 'link TikTok: ' + job.tiktokUrl : 'file video gốc') +
        (job.note ? '\n' + job.note : ''));
      if (Array.isArray(parsed.frames) && parsed.frames.length) saveReplaceFrames(job, parsed.frames);
      job.sceneCuts = cleanScenePoints(parsed.sceneCuts, 120);
      job.motionSamples = cleanScenePoints(parsed.motionSamples, 240);
      job.sceneCutSource = job.sceneCuts.length ? 'frame-diff' : '';
      replaceChat(data, 'assistant', '📋 Em nhận rồi. Em trích khung hình thật từ video để phân tích trước, gửi sếp duyệt rồi mới tạo video.');
      writeReplace(data);
      try {
        await analyzeReplaceJob(job, '');
        return sendJson(res, 201, { ok: true, job: publicReplace().jobs.find((j) => j.id === job.id), ...publicReplace() });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message, ...publicReplace() });
      }
    });
  }
  const replaceJob = pathname.match(/^\/api\/replace\/jobs\/([^/]+)\/(feedback|approve|retry-create|reanalyze|frames|scene-cuts|analysis-error|stitch)$/);
  if (replaceJob && req.method === 'POST') {
    const jobId = decodeURIComponent(replaceJob[1]);
    const action = replaceJob[2];
    return readJsonBody(req, res, 14 * 1024 * 1024, async (parsed) => {
      const data = readReplace();
      const job = data.jobs.find((j) => j.id === jobId);
      if (!job) return sendJson(res, 404, { error: 'Không tìm thấy việc thay mẫu này.' });
      try {
        if (action === 'scene-cuts') {
          if (Number(parsed.videoDuration)) job.videoDuration = Number(parsed.videoDuration);
          if (Array.isArray(parsed.frames) && parsed.frames.length) saveReplaceFrames(job, parsed.frames);
      job.sceneCuts = cleanScenePoints(parsed.sceneCuts, 120);
      job.motionSamples = cleanScenePoints(parsed.motionSamples, 240);
      job.sceneCutSource = job.sceneCuts.length ? 'frame-diff' : '';
          job.sceneCuts = cleanScenePoints(parsed.sceneCuts, 120);
          job.motionSamples = cleanScenePoints(parsed.motionSamples, 240);
          job.sceneCutSource = 'frame-diff';
          writeReplace(data);
          return sendJson(res, 200, { ok: true, ...publicReplace() });
        }
        if (action === 'frames') {
          if (Number(parsed.videoDuration)) job.videoDuration = Number(parsed.videoDuration);
          if (Array.isArray(parsed.sceneCuts)) {
            job.sceneCuts = cleanScenePoints(parsed.sceneCuts, 120);
            job.motionSamples = cleanScenePoints(parsed.motionSamples, 240);
            job.sceneCutSource = 'frame-diff';
          }
          saveReplaceFrames(job, parsed.frames);
          writeReplace(data);
          await analyzeReplaceJob(job, String(parsed.feedback || '').trim().slice(0, 3000));
          return sendJson(res, 200, { ok: true, ...publicReplace() });
        }
        if (action === 'analysis-error') {
          const msg = String(parsed.error || 'Chưa trích/phân tích được khung hình.').slice(0, 500);
          updateReplaceJob(jobId, (fresh, freshData) => {
            if (replaceAnalysisComplete(fresh)) return false;
            fresh.status = 'error'; fresh.error = msg + ' Huy bấm “Phân tích lại” và chờ phân tích xong rồi mới duyệt tạo video. Chưa tạo video, chưa trừ số dư.';
            fresh.errorKind = 'analysis-client-error'; fresh.analysisFinishedAt = Date.now();
            fresh.analysisRunId = Number(fresh.analysisRunId || 0) + 1;
            replaceChat(freshData, 'assistant', '⚠️ ' + fresh.error);
          });
          return sendJson(res, 200, { ok: true, ...publicReplace() });
        }
        if (action === 'feedback' || action === 'reanalyze') {
          const feedback = String(parsed.feedback || '').trim().slice(0, 3000);
          if (feedback) {
            const d2 = readReplace();
            replaceChat(d2, 'user', '✏️ Góp ý sửa phân tích: ' + feedback);
            writeReplace(d2);
          }
          await analyzeReplaceJob(job, feedback);
          return sendJson(res, 200, { ok: true, ...publicReplace() });
        }
        if (action === 'stitch') {
          updateReplaceJob(jobId, (fresh) => {
            if (!fresh.mergedMediaId && fresh.stitchStatus === 'error') fresh.stitchStatus = '';
          });
          stitchReplaceJob(jobId).catch(() => {});
          return sendJson(res, 200, { ok: true,
            message: 'Đang nối mượt/ghép lại một MP4 hoàn chỉnh, nhạc liền tù — không gọi API, không trừ thêm.',
            ...publicReplace() });
        }
        const out = action === 'retry-create'
          ? await retryReplaceCreate(job, { confirmCost: !!(parsed && parsed.confirmCost) })
          : await approveReplaceJob(job, { confirmCost: !!(parsed && parsed.confirmCost),
              runMode: parsed && parsed.runMode,
              qualityMode: parsed && parsed.qualityMode });
        return sendJson(res, out.duplicate ? 200 : 201, { ok: true, ...out, ...publicReplace(), tasks: readTasks() });
      } catch (e) {
        return sendJson(res, e.status || 502, {
          error: e.message, needConfirmCost: !!e.needConfirmCost, analysisRequired: !!e.analysisRequired, estimate: e.estimate || null, segmentPlan: e.segmentPlan || null,
          ...publicReplace(),
        });
      }
    });
  }
  if (pathname === '/api/replace/chat' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, async (parsed) => {
      const message = String(parsed.message || '').trim().slice(0, 4000);
      if (!message) return sendJson(res, 400, { error: 'Nhập tin nhắn cho nhân viên nhé.' });
      const data = readReplace();
      replaceChat(data, 'user', message);
      writeReplace(data);
      const settings = readSettings();
      const museCfg = settings.muse || {};
      let reply;
      if (museCfg.apiKey) {
        try {
          const history = data.chats.slice(-20).map((m) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text,
          }));
          const out = await callAI({
            provider: 'muse', cfg: museCfg, history, retryTransient: true,
            system: 'Bạn là Muse của huy 1, Trợ lý chính của Giám đốc Huy, phụ trách Phân tích & Thay mẫu trong Văn Phòng AI. Trả lời tiếng Việt ngắn gọn, thân cận. ' +
              'Workflow: Huy gửi ảnh mẫu + video/link TikTok, bạn phân tích rồi DỪNG chờ duyệt, Huy duyệt mới tạo video thay chỉ người mẫu/trang phục, ' +
              'giữ nguyên ánh sáng/hiệu ứng/background/chuyển cảnh/góc máy/nhạc. Không hứa khớp từng khung hình 100%.',
            user: message,
          });
          reply = out.text;
        } catch (e) { reply = '⚠️ Em chưa trả lời bằng Muse (AccGiaRe) được (đã thử lại Muse nếu lỗi tạm thời, không chuyển Gemini): ' + e.message; }
      } else {
        reply = 'Em là Muse của huy 1, Trợ lý chính phụ trách thay mẫu. Sếp gửi ảnh mẫu + video/link TikTok ở form phía trên, em phân tích rồi dừng chờ sếp duyệt mới tạo video. ' +
          'Quy tắc cứng của sếp: em luôn dùng Muse (AccGiaRe), không dùng Gemini — dán key sk-muse- vào ⚙️ Cài đặt AI nhé.';
      }
      const d2 = readReplace();
      replaceChat(d2, 'assistant', cleanAiText(reply));
      writeReplace(d2);
      return sendJson(res, 200, { ok: true, reply, ...publicReplace() });
    });
  }


  const replaceDelete = pathname.match(/^\/api\/replace\/jobs\/([^/]+)$/);
  if (replaceDelete && req.method === 'DELETE') {
    const jobId = decodeURIComponent(replaceDelete[1]);
    const data = readReplace();
    const idx = data.jobs.findIndex((j) => j.id === jobId);
    if (idx < 0) return sendJson(res, 404, { error: 'Không tìm thấy việc thay mẫu này.' });
    const [job] = data.jobs.splice(idx, 1);
    // Xóa khung hình trích của job; KHÔNG xóa media kết quả đã giao Bảo Trâm (kho/ket-qua giữ nguyên),
    // không gọi tạo mới nên không trừ thêm số dư kể cả khi job đang tạo.
    for (const f of job.frames || []) {
      if (f.uploadId) { try { fs.unlinkSync(path.join(UPLOADS_DIR, path.basename(String(f.uploadId)))); } catch (_) {} }
    }
    replaceChat(data, 'assistant', '🗑 Đã xóa việc thay mẫu theo yêu cầu của sếp' +
      (job.status === 'creating' ? ' (hủy theo dõi việc đang tạo; video nếu xong vẫn vào kho của Bảo Trâm, không trừ thêm).' : '.'));
    writeReplace(data);
    return sendJson(res, 200, { ok: true, deleted: jobId, ...publicReplace() });
  }

  if (pathname === '/api/office-summary' && req.method === 'GET') {
    const tasks = readTasks();
    const media = readMedia();
    const win = readWin(); const trends = readTrends(); const replace = readReplace();
    const doing = tasks.filter((t) => t.status === 'doing');
    const review = tasks.filter((t) => t.status === 'review');
    const mediaReview = media.filter((m) => m.status === 'review');
    const replaceWaiting = replace.jobs.filter((j) => j.status === 'awaiting-approval');
    const lines = [
      '📋 Tóm tắt Văn Phòng AI lúc ' + new Date().toLocaleString('vi-VN') + ' (gửi Muse của huy 1):',
      '- Việc đang làm: ' + doing.length + (doing.length ? ' (' + doing.slice(0, 5).map((t) => t.title).join('; ') + ')' : ''),
      '- Việc chờ Giám đốc duyệt: ' + review.length + (review.length ? ' (' + review.slice(0, 5).map((t) => t.title).join('; ') + ')' : ''),
      '- Ảnh/video trong kho chờ duyệt: ' + mediaReview.length + ' / tổng ' + media.length + ' media',
      '- Sản phẩm win mới chưa xem: ' + (win.unseen || 0) + ' / tổng ' + win.products.length + ' món' +
        (win.products.length ? ' (mới nhất: ' + win.products.slice(0, 3).map((p) => p.name).join('; ') + ')' : ''),
      '- Trend mới chưa xem: ' + (trends.unseen || 0) + ' / tổng ' + trends.trends.length + ' gợi ý' +
        (trends.trends.length ? ' (mới nhất: ' + trends.trends.slice(0, 3).map((t) => t.name).join('; ') + ')' : ''),
      '- Việc thay mẫu chờ duyệt phân tích: ' + replaceWaiting.length + ' / tổng ' + replace.jobs.length + ' việc',
      'Đội hình: Minh Anh (Quản lý), Khánh Linh (Sản phẩm win), Thu Hằng (Video Hải Anh), Ngọc Mai (Video Hạ Vii), ' +
      'Tuấn Kiệt (Shorts 3D), Phương Thảo (Biên kịch), Gia Bảo (Bắt trend TikTok), Quang Minh (Lập trình Studio), ' +
      'Thanh Tùng (Motion Control), Bảo Trâm (Tiếp nhận video), Muse của huy 1 (Trợ lý chính · phụ trách Thay mẫu).',
    ];
    return sendJson(res, 200, {
      ok: true, summary: lines.join('\n'),
      counts: { doing: doing.length, review: review.length, mediaReview: mediaReview.length,
        mediaTotal: media.length, winUnseen: win.unseen || 0, winTotal: win.products.length,
        trendUnseen: trends.unseen || 0, trendTotal: trends.trends.length,
        replaceWaiting: replaceWaiting.length, replaceTotal: replace.jobs.length },
    });
  }

  if (pathname === '/api/social' && req.method === 'GET') {
    return sendJson(res, 200, publicSocial(readSocial()));
  }
  if (pathname === '/api/social/post' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const text = String(parsed.text || '').trim().slice(0, 1000);
      if (!text) return sendJson(res, 400, { error: 'Viết nội dung bài đăng trước nhé.' });
      const data = readSocial();
      const post = socialPost('giam-doc', text);
      data.posts.unshift(post);
      data.posts = data.posts.slice(0, 200);
      writeSocial(data);
      return sendJson(res, 200, publicSocial(data));
    });
  }
  const socialLike = pathname.match(/^\/api\/social\/posts\/([^/]+)\/like$/);
  if (socialLike && req.method === 'POST') {
    const data = readSocial();
    const post = data.posts.find((p) => p.id === decodeURIComponent(socialLike[1]));
    if (!post) return sendJson(res, 404, { error: 'Không tìm thấy bài đăng này' });
    const i = post.likes.indexOf('giam-doc');
    if (i >= 0) post.likes.splice(i, 1); else post.likes.push('giam-doc');
    writeSocial(data);
    return sendJson(res, 200, publicSocial(data));
  }
  const socialComment = pathname.match(/^\/api\/social\/posts\/([^/]+)\/comment$/);
  if (socialComment && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      const text = String(parsed.text || '').trim().slice(0, 500);
      if (!text) return sendJson(res, 400, { error: 'Viết bình luận trước nhé.' });
      const data = readSocial();
      const post = data.posts.find((p) => p.id === decodeURIComponent(socialComment[1]));
      if (!post) return sendJson(res, 404, { error: 'Không tìm thấy bài đăng này' });
      post.comments.push({ id: 'cmt-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), author: socialAuthor('giam-doc'), text, createdAt: Date.now() });
      writeSocial(data);
      return sendJson(res, 200, publicSocial(data));
    });
  }
  if (pathname === '/api/social/simulate' && req.method === 'POST') {
    const data = readSocial();
    const actions = socialSimulate(data);
    if (actions) writeSocial(data);
    return sendJson(res, 200, { ...publicSocial(data), actions });
  }
  if (pathname === '/api/social/notifications/read' && req.method === 'POST') {
    const data = readSocial();
    data.notifications.forEach((n) => { n.read = true; });
    writeSocial(data);
    return sendJson(res, 200, publicSocial(data));
  }
  if (pathname === '/api/social/event' && req.method === 'POST') {
    return readJsonBody(req, res, 65536, (parsed) => {
      if (parsed.type === 'meeting') {
        socialAutoPost('quan-ly', '🗣️ Cả đội vừa họp chung với sếp Huy để chốt kế hoạch. Văn Phòng AI sẵn sàng nhận việc mới!', { eventKey: 'meeting-' + Math.floor(Date.now() / 60000), tags: ['#VanPhongAI'] });
      }
      return sendJson(res, 200, publicSocial(readSocial()));
    });
  }
  if (pathname === '/api/social/reset' && req.method === 'POST') {
    const seed = seedSocial();
    writeSocial(seed);
    return sendJson(res, 200, publicSocial(seed));
  }

  if (pathname.startsWith('/media-files/') && req.method === 'GET') {
    const relMedia = pathname.replace('/media-files/', '');
    const full = path.normalize(path.join(RESULTS_DIR, relMedia));
    if (!full.startsWith(RESULTS_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Không tìm thấy file kết quả');
    }
    const ext = path.extname(full).toLowerCase();
    const types = { '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
    const size = fs.statSync(full).size;
    const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, {
        'Content-Type': types[ext] || 'application/octet-stream',
        'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
        'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cross-Origin-Resource-Policy': 'same-origin',
      });
      return fs.createReadStream(full, { start, end }).pipe(res);
    }
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Accept-Ranges': 'bytes', 'Content-Length': size, 'Cross-Origin-Resource-Policy': 'same-origin',
    });
    return fs.createReadStream(full).pipe(res);
  }

  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Không hỗ trợ' });

  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  // v1.9.4: bản dựng OpenReel v1.9.1 chứa đường dẫn tuyệt đối (/assets/...,
  // /fonts/..., worker...) trong index/chunk nên 404 khi chạy dưới
  // /apps/openreel/ -> editor trắng. File không có ở gốc public thì thử
  // trong apps/openreel/. Không map sw.js (tránh service worker chiếm scope /).
  if (rel !== 'sw.js' && !fs.existsSync(path.join(PUBLIC, rel)) &&
      fs.existsSync(path.join(PUBLIC, 'apps/openreel', rel))) {
    rel = 'apps/openreel/' + rel;
  }
  const filePath = path.normalize(path.join(PUBLIC, rel));
  if (!filePath.startsWith(PUBLIC)) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Không tìm thấy file'); }
    const ext = path.extname(filePath).toLowerCase();
    // v1.2.2: index/app.js/style.css không bao giờ dùng bản cache cũ sau khi cập nhật
    // thư mục app (tránh giao diện mới chạy với JS cũ). Vendor three.js ít đổi, cache 1 ngày.
    const isVendor = rel.startsWith('vendor/');
    const isEditorApp = rel.startsWith('apps/openreel/') || rel.startsWith('apps/aiev/');
    const isHashedAsset = isEditorApp && /\/assets\//.test('/' + rel);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable'
        : isVendor ? 'public, max-age=86400'
        : 'no-store, no-cache, must-revalidate, max-age=0',
      ...(isVendor || isHashedAsset ? {} : { Pragma: 'no-cache', Expires: '0' }),
      ...(isEditorApp ? { 'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin' } : {}),
    });
    res.end(data);
  });
}
const server = http.createServer((req, res) => {
  try { handleRequest(req, res); }
  catch (err) {
    console.error('[v1.9.4] Loi xu ly request, server van chay:', err && err.stack || err);
    try {
      if (!res.headersSent) sendJson(res, 500, { error: 'App gặp lỗi nội bộ ở yêu cầu này, server vẫn chạy. Thử lại nhé.' });
      else res.end();
    } catch (_) {}
  }
});
server.on('clientError', (err, socket) => {
  try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch (_) {}
});

function openBrowser() {
  if (process.env.OPEN_BROWSER !== '1') return;
  const url = 'http://localhost:' + PORT;
  if (process.platform === 'win32') exec('start "" "' + url + '"');
  else if (process.platform === 'darwin') exec('open "' + url + '"');
  else exec('xdg-open "' + url + '"');
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log('Van Phong AI 3D da dang chay o cong ' + PORT + ' roi, mo lai trang cho ban.');
openBrowser();
    process.exit(0);
  }
  console.error('Loi khoi dong server:', err.message);
  process.exit(1);
});

try { ensureData(); } catch (e) { console.error('[v1.9.4] ensureData loi, van mo server:', e && e.message); }
try { readStaff(); } catch (e) { console.error('[v1.9.4] readStaff loi, van mo server:', e && e.message); }
// Việc đang chạy dở khi tắt app: đánh dấu lỗi để Huy bấm Thử lại, không treo mãi

/* ===== v1.7.52 Muse kiểm tra sức khỏe app (heartbeat + lệnh an toàn) =====
   Huy chốt: Muse kiểm tra mỗi 30 phút, chỉ báo khi có lỗi. App đang chạy
   tự gửi heartbeat đã lọc lên cầu nối kvdb hiện có (key app-health-status)
   mỗi 5 phút và khi lỗi nghiêm trọng. Lệnh qua key app-health-command CHỈ
   allowlist: request-health / retry-bridge / refresh-status. Tuyệt đối
   không chạy mã tùy ý, không xóa key/dữ liệu/video, không tự tiêu
   token/API, không tự duyệt chi phí. Payload không chứa key/token/mật
   khẩu/chat ID/bucket id. */
const APP_HEALTH_INTERVAL_MS = Math.max(15000,
  Number(process.env.APP_HEALTH_INTERVAL_MS || 5 * 60 * 1000));
const APP_HEALTH_COMMANDS = ['request-health', 'retry-bridge', 'refresh-status'];
function appHealthSanitize(v, max) {
  let t = String(v == null ? '' : v);
  t = t.replace(/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, '[token-da-an]');
  t = t.replace(/\b(?:sk|key|tok|api)[-_][A-Za-z0-9_-]{8,}\b/gi, '[key-da-an]');
  t = t.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[chuoi-dai-da-an]');
  t = t.replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[an]@');
  t = t.replace(/([?&](?:token|key|api_key|password|chat_id)=)[^&\s]+/gi, '$1[an]');
  t = t.replace(/\b(chat[_ ]?id|token|api[_ ]?key|password|mat khau)\s*[:=]\s*\S+/gi, '$1=[an]');
  return t.slice(0, max || 300);
}
function appHealthPublic() {
  let enabled = appHealthState.enabled;
  try { enabled = readSettings().healthCheck !== false; } catch (_) {}
  const p = appHealthState.lastPayload;
  return { enabled, lastSentAt: appHealthState.lastSentAt,
    lastAttemptAt: appHealthState.lastAttemptAt,
    lastError: appHealthState.lastError,
    intervalMinutes: Math.round(APP_HEALTH_INTERVAL_MS / 60000),
    status: p ? p.status : null,
    jobs: p ? p.jobs : null,
    totalErrors: p ? p.totalErrors : null,
    recentErrors: p ? (p.recentErrors || []).slice(-3) : [],
    lastCommandResult: appHealthState.lastCommandResult };
}
function appHealthNoteSeriousError(message) {
  appHealthState.seriousErrors.push({ at: new Date().toISOString(),
    message: appHealthSanitize(message, 300) });
  appHealthState.seriousErrors = appHealthState.seriousErrors.slice(-5);
  // Gửi ngay (gộp trong 30 giây để tránh spam khi lỗi dồn dập).
  const now = Date.now();
  if (now - (appHealthState.lastSeriousSendAt || 0) > 30000) {
    appHealthState.lastSeriousSendAt = now;
    setImmediate(() => { appHealthSend('loi-nghiem-trong').catch(() => {}); });
  }
}
async function appHealthCollect(reason) {
  const s = readSettings();
  const now = Date.now();
  const tasks = (() => { try { return readTasks(); } catch (_) { return []; } })();
  const runningTasks = tasks.filter((t) => t.runState === 'running');
  const stuckTasks = runningTasks.filter((t) =>
    t.runStartedAt && now - Number(t.runStartedAt) > 30 * 60 * 1000);
  const render = (() => { try { return readRenderGpu(); } catch (_) { return { jobs: [] }; } })();
  const renderActive = (render.jobs || []).filter((j) =>
    ['ready', 'rendering', 'muxing', 'frames-ready', 'awaiting-cost-approval', 'api-generating'].includes(j.status));
  const renderError = (render.jobs || []).filter((j) =>
    ['api-error', 'error', 'send-failed'].includes(j.status));
  const shorts = (() => { try { return readShorts(); } catch (_) { return { jobs: [] }; } })();
  const win = (() => { try { return readWin(); } catch (_) { return {}; } })();
  const gate = (() => { try { return apiGateStatus(); } catch (_) { return null; } })();
  if (!ffmpegDetection.checkedAt) { try { await detectFfmpeg(); } catch (_) {} }
  const sizeOf = (dir) => { try { return dirSizeInfo(dir).bytes; } catch (_) { return null; } };
  let cacheBytes = null;
  try { cacheBytes = cacheDirs().reduce((a, d) => a + (sizeOf(d) || 0), 0); } catch (_) {}
  const recentErrors = [];
  tasks.filter((t) => t.runState === 'error' && t.error).slice(-3)
    .forEach((t) => recentErrors.push({ source: 'task', message: appHealthSanitize(t.error) }));
  if (gate && gate.lastError) recentErrors.push({ source: 'api-gate', message: appHealthSanitize(gate.lastError) });
  if (render.lastError) recentErrors.push({ source: 'render-bridge', message: appHealthSanitize(render.lastError) });
  if (win.lastError) recentErrors.push({ source: 'win', message: appHealthSanitize(win.lastError) });
  appHealthState.seriousErrors.slice(-3).forEach((e) =>
    recentErrors.push({ source: 'server', at: e.at, message: e.message }));
  const jobs = {
    running: runningTasks.length + renderActive.length,
    queued: tasks.filter((t) => t.runState === 'queued').length + (gate ? gate.queued : 0),
    stuck: stuckTasks.length,
    error: tasks.filter((t) => t.runState === 'error').length + renderError.length,
    awaitingApproval: (render.jobs || []).filter((j) => j.status === 'awaiting-cost-approval').length,
  };
  const totalErrors = jobs.error + jobs.stuck + appHealthState.seriousErrors.length +
    recentErrors.filter((e) => !['task', 'server'].includes(e.source)).length;
  const status = (jobs.stuck > 0 || appHealthState.seriousErrors.length > 0) ? 'error'
    : (totalErrors > 0) ? 'warning' : 'ok';
  return {
    type: 'app-health', version: 1, reason: reason || 'dinh-ky',
    updatedAt: new Date().toISOString(), appVersion: VERSION, phase: PHASE,
    status, totalErrors,
    server: { port: PORT, uptimeSeconds: Math.round(process.uptime()),
      platform: process.platform, node: process.version },
    ffmpeg: { available: !!ffmpegDetection.available,
      version: appHealthSanitize(ffmpegDetection.version || '', 120),
      checkedAt: ffmpegDetection.checkedAt || null },
    gpu: { renderTest: render.test ? {
      ok: !!render.test.ok,
      renderer: appHealthSanitize(render.test.renderer || render.test.gpu || '', 120),
      at: render.test.at || render.test.checkedAt || null } : null },
    providers: {
      active: s.provider,
      gemini: { hasKey: !!s.gemini.apiKey, model: s.gemini.model },
      museAccGiaRe: { hasKey: (s.muse.keys || []).length > 0,
        keyCount: (s.muse.keys || []).length, model: s.muse.model,
        totalBalanceB: museTotalBalanceB(s.muse.keys || []) },
      apiGate: gate ? { configured: gate.configured, effective: gate.effective,
        active: gate.active, queued: gate.queued,
        cooldownRemainingMs: gate.cooldownRemainingMs,
        totalTransient: gate.totalTransient } : null,
    },
    jobs,
    recentErrors: recentErrors.slice(-5),
    storage: { cacheBytes, resultsBytes: sizeOf(RESULTS_DIR),
      dataBytes: sizeOf(path.dirname(DATA_FILE)) },
    bridges: {
      shorts: { lastBridgeAt: render.lastBridgeAt || null,
        lastCheckAt: render.lastCheckAt || null,
        lastError: appHealthSanitize(render.lastError || ''),
        jobsWaiting: (shorts.jobs || []).filter((j) => !j.mediaId &&
          ['sent', 'waiting', 'api-generating'].includes(j.status)).length },
      winProducts: { lastSearchAt: win.lastSearchAt || null,
        lastError: appHealthSanitize(win.lastError || ''),
        unseen: Number(win.unseen || 0) },
      telegram: { configured: !!(s.telegram.botToken && s.telegram.chatId),
        autoCheck: !!s.telegram.autoCheck },
    },
    commandResult: appHealthState.lastCommandResult,
  };
}
async function appHealthSend(reason) {
  const s = readSettings();
  appHealthState.enabled = s.healthCheck !== false;
  if (!appHealthState.enabled) return { sent: false, disabled: true };
  if (appHealthState.sending) return { sent: false, busy: true };
  appHealthState.sending = true;
  appHealthState.lastAttemptAt = new Date().toISOString();
  try {
    const payload = await appHealthCollect(reason);
    await putShortsBridge('app-health-status', payload);
    appHealthState.lastPayload = payload;
    appHealthState.lastSentAt = payload.updatedAt;
    appHealthState.lastError = '';
    return { sent: true, status: payload.status, updatedAt: payload.updatedAt };
  } catch (e) {
    appHealthState.lastError = appHealthSanitize(e.message || e);
    throw e;
  } finally { appHealthState.sending = false; }
}
async function appHealthPollCommand() {
  const s = readSettings();
  if (s.healthCheck === false) return false;
  let cmd = null;
  try { cmd = await getShortsBridge('app-health-command'); } catch (_) { return false; }
  if (!cmd || typeof cmd !== 'object') return false;
  const id = String(cmd.id || cmd.commandId || '');
  const action = String(cmd.action || cmd.command || '');
  if (!id || id === appHealthState.lastCommandId) return false;
  appHealthState.lastCommandId = id;
  const result = { id, action, at: new Date().toISOString(), ok: false, message: '' };
  try {
    if (!APP_HEALTH_COMMANDS.includes(action)) {
      result.message = 'Lenh ngoai allowlist, app bo qua (khong chay ma tuy y).';
    } else if (action === 'request-health' || action === 'refresh-status') {
      result.ok = true; result.message = 'Da lam moi trang thai va gui heartbeat.';
    } else if (action === 'retry-bridge') {
      // Chỉ thử lại cầu nối đọc gói render + Telegram nếu đã cấu hình;
      // không tạo media, không tiêu token, không xóa gì.
      const notes = [];
      try { await checkRenderPackage(); notes.push('shorts-bridge: da kiem tra lai'); }
      catch (e) { notes.push('shorts-bridge loi: ' + appHealthSanitize(e.message, 160)); }
      const tg = readSettings().telegram;
      if (tg.botToken && tg.chatId) {
        try { await checkTelegram(); notes.push('telegram: da kiem tra lai'); }
        catch (e) { notes.push('telegram loi: ' + appHealthSanitize(e.message, 160)); }
      } else notes.push('telegram: chua cau hinh');
      result.ok = true; result.message = notes.join('; ');
    }
  } catch (e) { result.message = appHealthSanitize(e.message || e); }
  appHealthState.lastCommandResult = result;
  await appHealthSend('lenh-' + action).catch(() => {});
  return true;
}

/* ===== Phase 6 v1.8.1: Trung tâm điều khiển + sao lưu/khôi phục =====
   Một chỗ xem mọi job/API/cầu nối/sức khỏe Muse; job chạy >30 phút
   cảnh báo kẹt. Sao lưu vào thư mục sao-luu/ cạnh app (update đè không
   xóa), gồm data/ (kể cả key — chỉ lưu trên máy Huy) và tùy chọn ket-qua/.
   Khôi phục tự sao lưu trạng thái hiện tại trước, không xóa key/video. */
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ROOT, 'sao-luu');
let ccStorageCache = { at: 0, value: null };
function ccAgeMin(ts) {
  const t = typeof ts === 'number' ? ts : Date.parse(ts || '');
  return Number.isFinite(t) && t > 0 ? Math.max(0, Math.round((Date.now() - t) / 60000)) : null;
}
function ccJob(source, appId, id, title, status, state, startedAt, error, detail) {
  const ageMin = ccAgeMin(startedAt);
  const stuck = state === 'running' && ageMin !== null && ageMin > 30;
  return { source, appId, id: String(id || ''), title: appHealthSanitize(title || source, 90),
    status: String(status || ''), state, ageMin, stuck,
    error: error ? appHealthSanitize(error, 220) : '',
    detail: detail ? appHealthSanitize(detail, 160) : '' };
}
async function controlCenterData() {
  const s = readSettings();
  const jobs = [];
  const safe = (fn, fb) => { try { return fn(); } catch (_) { return fb; } };
  safe(() => readTasks(), []).forEach((t) => {
    if (!['running', 'queued', 'error'].includes(t.runState)) return;
    jobs.push(ccJob('Nhân viên AI', 'board', t.id,
      t.title || t.brief || t.kind || 'Việc nhân viên', t.runState,
      t.runState === 'error' ? 'error' : t.runState,
      t.runStartedAt || t.updatedAt || t.createdAt, t.error,
      t.mediaStatus || t.kind || ''));
  });
  const render = safe(() => readRenderGpu(), { jobs: [] });
  (render.jobs || []).forEach((j) => {
    if (['done', 'cancelled', 'canceled'].includes(j.status)) return;
    const err = ['api-error', 'error', 'send-failed'].includes(j.status);
    const wait = j.status === 'awaiting-cost-approval';
    jobs.push(ccJob('Shorts/render', 'shorts', j.id || j.code,
      j.title || j.code || 'Gói Shorts', j.status,
      err ? 'error' : wait ? 'waiting' : 'running',
      j.updatedAt || j.startedAt || j.createdAt, j.error,
      (j.pct !== undefined ? Math.round(j.pct) + '%' : '') +
      (j.etaSec ? ' · còn ~' + Math.ceil(j.etaSec / 60) + ' phút' : '')));
  });
  safe(() => readReplace(), { jobs: [] }).jobs.forEach((j) => {
    if (['done', 'review'].includes(j.status)) return;
    const err = ['create-error', 'error'].includes(j.status);
    jobs.push(ccJob('Thay mẫu (Muse của huy 1)', 'replace', j.id,
      j.title || 'Việc thay mẫu', j.status, err ? 'error' : 'running',
      j.updatedAt || j.createdAt, j.error, ''));
  });
  (aievJobs || []).forEach((j) => {
    if (!['running', 'queued', 'error'].includes(j.status)) return;
    jobs.push(ccJob('AIEV tự edit', 'aiev', j.id, j.title || 'Việc AIEV',
      j.status, j.status === 'error' ? 'error' : j.status,
      j.startedAt || j.createdAt, j.error,
      (j.pct !== undefined ? Math.round(j.pct) + '%' : '')));
  });
  [...openReelAiJobs.values()].forEach((j) => {
    if (!['running', 'queued', 'error', 'failed'].includes(j.status)) return;
    jobs.push(ccJob('OpenReel AI', 'openreel', j.id,
      'Tạo ' + (j.kind === 'video' ? 'video' : j.kind === 'image' ? 'ảnh' : 'AI') + ' AccGiaRe',
      j.status, ['error', 'failed'].includes(j.status) ? 'error' : 'running',
      j.startedAt || j.createdAt, j.error,
      (j.pct !== undefined ? Math.round(j.pct) + '%' : '')));
  });
  const order = { error: 0, running: 1, queued: 2, waiting: 3 };
  jobs.sort((a, b) => (b.stuck - a.stuck) ||
    ((order[a.state] ?? 9) - (order[b.state] ?? 9)) ||
    ((b.ageMin || 0) - (a.ageMin || 0)));
  const counts = { running: 0, queued: 0, waiting: 0, error: 0, stuck: 0 };
  jobs.forEach((j) => { counts[j.state] = (counts[j.state] || 0) + 1; if (j.stuck) counts.stuck++; });
  // Dung lượng đo tối đa 30 giây/lần cho nhẹ máy (không giảm chất lượng media).
  if (!ccStorageCache.value || Date.now() - ccStorageCache.at > 30000) {
    const sizeOf = (dir) => { try { return dirSizeInfo(dir).bytes; } catch (_) { return null; } };
    let cacheBytes = null;
    try { cacheBytes = cacheDirs().reduce((a, d) => a + (sizeOf(d) || 0), 0); } catch (_) {}
    ccStorageCache = { at: Date.now(), value: {
      dataBytes: sizeOf(path.dirname(DATA_FILE)),
      resultsBytes: sizeOf(RESULTS_DIR), cacheBytes,
      backupBytes: sizeOf(BACKUP_DIR) } };
  }
  const win = safe(() => readWin(), {});
  const shorts = safe(() => readShorts(), { jobs: [] });
  const gate = safe(() => apiGateStatus(), null);
  const health = appHealthPublic();
  const alerts = [];
  if (counts.stuck) alerts.push(counts.stuck + ' job chạy quá 30 phút — có thể đang kẹt, mở đúng app để xem/thử lại.');
  if (counts.error) alerts.push(counts.error + ' job lỗi cần xử lý.');
  if (health.lastError) alerts.push('Gửi heartbeat sức khỏe lỗi: ' + health.lastError);
  if (gate && gate.cooldownRemainingMs > 0) alerts.push('API đang giảm tốc ' +
    Math.ceil(gate.cooldownRemainingMs / 1000) + ' giây (429/5xx/timeout) — app tự chờ, không trừ trùng.');
  if (!ffmpegDetection.available && ffmpegDetection.checkedAt) alerts.push('Chưa thấy ffmpeg — ghép/xuất video có thể lỗi.');
  return { ok: true, version: VERSION, phase: PHASE,
    updatedAt: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    health, counts, jobs: jobs.slice(0, 60), totalJobs: jobs.length, alerts,
    providers: { active: s.provider,
      gemini: { hasKey: !!s.gemini.apiKey, model: s.gemini.model },
      muse: { hasKey: (s.muse.keys || []).length > 0,
        keyCount: (s.muse.keys || []).length, model: s.muse.model,
        totalBalanceB: museTotalBalanceB(s.muse.keys || []) },
      apiGate: gate },
    bridges: {
      shorts: { lastBridgeAt: render.lastBridgeAt || null,
        lastCheckAt: render.lastCheckAt || null,
        lastError: appHealthSanitize(render.lastError || ''),
        waiting: (shorts.jobs || []).filter((j) => !j.mediaId &&
          ['sent', 'waiting', 'api-generating'].includes(j.status)).length },
      winProducts: { lastSearchAt: win.lastSearchAt || null,
        lastError: appHealthSanitize(win.lastError || ''),
        unseen: Number(win.unseen || 0) },
      telegram: { configured: !!(s.telegram.botToken && s.telegram.chatId),
        autoCheck: !!s.telegram.autoCheck } },
    ffmpeg: { available: !!ffmpegDetection.available,
      version: appHealthSanitize(ffmpegDetection.version || '', 120) },
    storage: ccStorageCache.value,
    backups: backupList() };
}
/* v1.9.5: Xóa tất cả job trong Trung tâm điều khiển.
   Xóa: danh sách/lịch sử job lỗi + đang chờ ở mọi nguồn; việc nhân viên
   đang chạy bị abort, AIEV đang chạy bị hủy tiến trình.
   Giữ: job đã gửi nhà cung cấp đang chạy (render api-generating/rendering,
   Thay mẫu creating, OpenReel AI running) để không mất kết quả/chi phí;
   data/, ket-qua/, key, cài đặt, nội dung Bảng việc không đụng tới. */
function deleteAllControlJobs() {
  let deleted = 0, cancelled = 0, keptRunning = 0;
  const tasks = readTasks(); let tasksChanged = false;
  tasks.forEach((t) => {
    if (!['running', 'queued', 'error'].includes(t.runState)) return;
    const qi = runQueue.findIndex((q) => q.taskId === t.id);
    if (qi >= 0) runQueue.splice(qi, 1);
    const controller = typeof running !== 'undefined' ? running.get(t.id) : null;
    if (controller) { try { controller.abort(); } catch (_) {} cancelled++; }
    t.runState = null; t.error = '';
    t.providerJobId = null; t.providerSource = null;
    t.mediaStatus = '🗑 Đã xóa khỏi danh sách job (Trung tâm điều khiển).';
    tasksChanged = true; deleted++;
  });
  if (tasksChanged) writeTasks(tasks);
  const render = readRenderGpu();
  const renderKeep = [];
  (render.jobs || []).forEach((j) => {
    if (['done', 'cancelled', 'canceled'].includes(j.status)) { renderKeep.push(j); return; }
    if (['rendering', 'muxing', 'api-generating', 'frames-ready'].includes(j.status)) {
      renderKeep.push(j); keptRunning++; return;
    }
    if (j.code) markRenderFinished(render, j, 'cancelled');
    deleted++;
  });
  render.jobs = renderKeep; writeRenderGpu(render);
  const replace = readReplace();
  const replaceKeep = [];
  (replace.jobs || []).forEach((j) => {
    if (['done', 'review'].includes(j.status)) { replaceKeep.push(j); return; }
    if (j.status === 'creating') { replaceKeep.push(j); keptRunning++; return; }
    deleted++;
  });
  replace.jobs = replaceKeep; writeReplace(replace);
  const aievKeep = [];
  (aievJobs || []).forEach((j) => {
    if (!['running', 'queued', 'error'].includes(j.status)) { aievKeep.push(j); return; }
    const rt = aievRuntime.get(j.id);
    if (rt) { rt.cancelled = true; if (rt.child) { try { rt.child.kill(); } catch (_) {} } cancelled++; }
    deleted++;
  });
  aievJobs = aievKeep; aievSaveJobs();
  [...openReelAiJobs.entries()].forEach(([id, j]) => {
    if (!['running', 'queued', 'error', 'failed'].includes(j.status)) return;
    if (j.status === 'running') { keptRunning++; return; }
    openReelAiJobs.delete(id); deleted++;
  });
  return { deleted, cancelled, keptRunning,
    message: 'Đã xóa ' + deleted + ' job khỏi danh sách' +
      (cancelled ? ', hủy ' + cancelled + ' job đang chạy/chờ' : '') +
      (keptRunning ? '. Giữ lại ' + keptRunning +
        ' job đã gửi nhà cung cấp đang chạy — xong/lỗi thì bấm Xóa tất cả lần nữa.' : '.') +
      ' data/, ket-qua/, key và cài đặt giữ nguyên.' };
}
function backupList() {
  try {
    return fs.readdirSync(BACKUP_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^sao-luu-[\w-]+$/.test(d.name))
      .map((d) => {
        let m = {};
        try { m = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, d.name, 'manifest.json'), 'utf8')); } catch (_) {}
        return { name: d.name, createdAt: m.createdAt || null,
          appVersion: m.appVersion || '', includeResults: !!m.includeResults,
          bytes: m.bytes || null, reason: m.reason || '' };
      })
      .sort((a, b) => String(b.name).localeCompare(String(a.name))).slice(0, 20);
  } catch (_) { return []; }
}
function backupFilter(src) {
  const base = path.basename(src);
  if (base === 'chrome-render-profile' || base === 'sao-luu') return false;
  if (/\.tmp$/.test(base) || base === 'nhat-ky-app.txt') return false;
  return true;
}
async function copyTree(src, dest) {
  if (!fs.existsSync(src)) return 0;
  await fs.promises.cp(src, dest, { recursive: true, force: true, filter: backupFilter });
  try { return dirSizeInfo(dest).bytes; } catch (_) { return 0; }
}
async function createBackup(opts) {
  const o = opts || {};
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const name = 'sao-luu-' + stamp + (o.reason === 'truoc-khoi-phuc' ? '-truoc-khoi-phuc' : '');
  const dest = path.join(BACKUP_DIR, name);
  fs.mkdirSync(dest, { recursive: true });
  let bytes = await copyTree(path.dirname(DATA_FILE), path.join(dest, 'data'));
  if (o.includeResults) bytes += await copyTree(RESULTS_DIR, path.join(dest, 'ket-qua'));
  const manifest = { createdAt: new Date().toISOString(), appVersion: VERSION,
    phase: PHASE, includeResults: !!o.includeResults, bytes,
    reason: o.reason || 'thu-cong',
    note: 'Chứa data/ gồm key API của Huy — chỉ giữ trên máy này, không gửi đi nơi khác.' };
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  ccStorageCache.at = 0;
  return { name, ...manifest };
}
async function restoreBackup(name) {
  if (!/^sao-luu-[\w-]+$/.test(name)) {
    const e = new Error('Tên bản sao lưu không hợp lệ.'); e.status = 400; throw e;
  }
  const src = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(path.join(src, 'data'))) {
    const e = new Error('Không thấy dữ liệu trong bản sao lưu này.'); e.status = 404; throw e;
  }
  // Tự sao lưu trạng thái hiện tại trước — khôi phục nhầm vẫn quay lại được.
  const pre = await createBackup({ includeResults: false, reason: 'truoc-khoi-phuc' });
  await copyTree(path.join(src, 'data'), path.dirname(DATA_FILE));
  let restoredResults = false;
  if (fs.existsSync(path.join(src, 'ket-qua'))) {
    await copyTree(path.join(src, 'ket-qua'), RESULTS_DIR);
    restoredResults = true;
  }
  ccStorageCache.at = 0;
  return { restored: name, restoredResults, preBackup: pre.name,
    message: 'Đã khôi phục. Tắt app rồi mở lại Mo-Van-Phong-AI-3D.bat để nạp dữ liệu mới.' };
}

function startAppHealth() {
  const tick = async () => {
    // Tuần tự: xử lý lệnh trước để kết quả lệnh nằm trong heartbeat này.
    const handled = await appHealthPollCommand().catch(() => false);
    if (!handled) await appHealthSend('dinh-ky').catch(() => {});
  };
  setTimeout(tick, Number(process.env.APP_HEALTH_INITIAL_MS || 20000));
  const timer = setInterval(tick, APP_HEALTH_INTERVAL_MS);
  if (timer.unref) timer.unref();
}

(function resetStuckRuns() { try {
  const tasks = readTasks();
  let changed = false;
  const resumeIds = [];
  tasks.forEach((t) => {
    if (t.runState === 'queued' || t.runState === 'running') {
      if ((t.kind === 'image' || t.kind === 'video') && !t.providerJobId &&
          t.providerIdempotencyKey &&
          (t.uncertainCreate || ['submitting', 'recovering-job', 'recovering-wait'].includes(t.providerStatus))) {
        // v2.0.26: app tắt giữa lúc gửi/chưa rõ job -> giữ mã chống trùng,
        // đánh dấu uncertain và tự khôi phục nền, không tạo job mới.
        t.uncertainCreate = true;
        t.runState = 'error';
        t.error = t.error || 'App đã tắt trong lúc chờ AccGiaRe trả mã job — app tự khôi phục nền bằng đúng mã chống trùng cũ.';
        t.uncertainSince = t.uncertainSince || Date.now();
        if (t.status !== 'done' && t.status !== 'review') t.status = 'doing';
      } else if ((t.kind === 'image' || t.kind === 'video') && t.providerJobId) {
        // Job media đã tạo phía AccGiaRe: tiếp tục poll đúng job cũ, không tạo trùng/không trừ tiền lần nữa
        t.runState = 'queued';
        t.mediaStatus = '🔄 Tiếp tục chờ job cũ sau khi mở lại app…';
        resumeIds.push(t.id);
      } else {
        t.runState = 'error';
        t.error = 'App đã tắt trong lúc nhân viên đang làm việc này. Bấm Thử lại để làm tiếp.';
        if (t.status !== 'done' && t.status !== 'review') t.status = 'doing';
      }
      changed = true;
    }
  });
  if (changed) writeTasks(tasks);
  // Việc thay mẫu đã duyệt mà gián đoạn: khóa create-error, không quay duyệt.
  try { recoverStuckReplaceJobs(); } catch (_) {}
  resumeIds.forEach((id) => enqueueRun(id, { resume: true }));
  // v2.0.26: lượt uncertain còn mã chống trùng (kể cả lỗi từ bản cũ)
  // tự khôi phục nền ngay khi mở app; quét định kỳ phòng timer bị mất.
  sweepMotionRecovery();
  if (MOTION_RECOVERY_SWEEP_MS > 0) {
    const sweepTimer = setInterval(sweepMotionRecovery, MOTION_RECOVERY_SWEEP_MS);
    if (sweepTimer.unref) sweepTimer.unref();
  }
  } catch (e) { console.error('[v1.9.4] resetStuckRuns loi, van mo server:', e && e.message); }
})();
/* Tự kiểm tra Telegram khi app mở: nhận gợi ý/video Shorts + sản phẩm win.
   Chỉ chạy khi đã cấu hình bot và (bật tự kiểm tra hoặc đang chờ gợi ý). */
const TELEGRAM_AUTO_MS = Number(process.env.TELEGRAM_AUTO_MS || 60000);
if (TELEGRAM_AUTO_MS > 0) {
  const tgTimer = setInterval(async () => {
    try {
      const tg = readSettings().telegram;
      if (!tg.botToken || !tg.chatId) return;
      // v2.0.36: lịch đã chuyển sang phía Muse (WINREQ/Tuấn Kiệt mỗi
      // phút). App local chỉ tự đọc Telegram khi Huy bật rõ autoCheck,
      // tránh 2 nơi cùng getUpdates tranh offset/409.
      if (!tg.autoCheck) return;
      await checkTelegram();
    } catch (_) { /* lỗi mạng/token: lần kiểm tra sau thử lại, không làm sập app */ }
  }, TELEGRAM_AUTO_MS);
  if (tgTimer.unref) tgTimer.unref();
}
server.listen(PORT, '127.0.0.1', () => {
  console.log('==============================================');
  console.log('  VAN PHONG AI 3D v' + VERSION + ' (Phase 7 - tu phoi hop + lich + doanh thu + de xuat + giong noi + dong bo + Muse tu duyet Bang viec)');
  console.log('  Mo trinh duyet: http://localhost:' + PORT);
  console.log('  Du lieu luu tai thu muc data\\ (tasks/staff/settings/chats/media/social.json), anh/video ket qua o thu muc ket-qua\\');
  console.log('  API key chi luu tren may nay, chi gui toi dung nha cung cap khi nhan vien lam viec.');
  console.log('  Tat app bang nut Tat app trong giao dien (cua so nay chay thu nho o nen, log o nhat-ky-app.txt).');
  console.log('==============================================');
    try { // v2.0.36 chuyển lịch sang phía Muse: tắt lịch trùng trong app một lần
    const st = readSettings();
    if (!st.scheduleMigratedV2036) {
      st.dailyShorts = false;
      if (st.telegram) st.telegram.autoCheck = false;
      st.scheduleMigratedV2036 = true;
      writeSettings(st);
      const tr = readTrends(); tr.settings.auto = false; tr.settings.autoMigratedV2036 = true; writeTrends(tr);
      const wn = readWin(); wn.settings.auto18 = false; writeWin(wn);
    }
  } catch (_) {}
  openBrowser();
  if (onlineWorker) { try { onlineWorker.start(); } catch (_) {} } // v2.0.36 worker online, loi mang tu backoff
  try { getPhase7(); } catch (_) {} // v2.0.24 khoi dong lich dong bo Telegram 16:30+23:00 ngay khi mo app
  startAppHealth(); // v1.7.52 heartbeat sức khỏe app mỗi 5 phút
  // v1.6.3: ngay khi mở app, hôm nay chưa có kịch bản thì Phương Thảo (Gemini) tự viết
  const dailyTick = () => { runDailyShorts().catch(() => {}); };
  setTimeout(dailyTick, Number(process.env.DAILY_SHORTS_INITIAL_MS || 3000));
  const dailyTimer = setInterval(dailyTick, Number(process.env.DAILY_SHORTS_INTERVAL_MS || 600000));
  if (dailyTimer.unref) dailyTimer.unref();
  // v1.6.4: kiểm tra gói render GPU từ Muse qua cầu nối khi app đang mở
  const renderTick = () => { checkRenderPackage().catch(() => {}); };
  setTimeout(renderTick, Number(process.env.RENDER_GPU_INITIAL_MS || 8000));
  const renderTimer = setInterval(renderTick, Number(process.env.RENDER_GPU_POLL_MS || 60000));
  if (renderTimer.unref) renderTimer.unref();
  const trendTick = () => { try { if (readTrends().settings.auto) runTrendSearch().catch(() => {}); } catch (_) {} };
  setTimeout(trendTick, Number(process.env.TREND_INITIAL_MS || 15000));
  setInterval(trendTick, TREND_INTERVAL_MS);
  // v2.0.24: tu quet cau noi san pham win moi 30 giay (nhan bu khi mo lai)
  if (WIN_BRIDGE_AUTO_MS > 0) {
    setTimeout(() => { autoWinBridgeTick().catch(() => {}); },
      Number(process.env.WIN_BRIDGE_AUTO_INITIAL_MS || 5000));
    const winBridgeTimer = setInterval(() => { autoWinBridgeTick().catch(() => {}); }, WIN_BRIDGE_AUTO_MS);
    if (winBridgeTimer.unref) winBridgeTimer.unref();
  }
  setInterval(() => {
    try {
      const data = readWin();
      if (!data.settings.auto18) return;
      const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }));
      const today = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0');
      if (now.getHours() === 18 && now.getMinutes() < 5 && data.lastAutoDate !== today) {
        data.lastAutoDate = today; writeWin(data);
        runWinSearch({ count: 8 }).catch(() => {});
      }
    } catch (_) {}
  }, 60000);
});
