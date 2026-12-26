'use strict';
/* Phase 7 v1.9.4 — chuỗi phối hợp, lịch tự động, doanh thu/đơn, đề xuất
   video, giọng nói (phía trình duyệt), đồng bộ hai máy.
   Local-first: dữ liệu ở data/phase7.json. Không tự chi API: mọi bước tạo
   việc thật trong Bảng việc và dừng ở cổng duyệt chi phí/duyệt của Huy. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TEMPLATES = [
  { id: 'win-motion', name: 'Sản phẩm win → Ảnh trang phục → Motion Control', steps: [
    { key: 'win', label: 'Khánh Linh nhận/chọn sản phẩm win', assignee: 'san-pham-win', gate: 'Huy duyệt món trước khi tạo ảnh' },
    { key: 'outfit', label: 'Thay trang phục tạo ảnh (chờ duyệt chi phí)', assignee: 'motion-control', gate: 'Cổng duyệt chi phí API như cũ' },
    { key: 'motion', label: 'Motion Control chờ Huy tự tạo video', assignee: 'motion-control', gate: 'Huy tự tạo video sản phẩm' },
    { key: 'review', label: 'Bảo Trâm nhận video vào kho Chờ duyệt', assignee: 'tiep-nhan-video', gate: 'Huy duyệt kết quả' } ] },
  { id: 'trend-caption', name: 'Trend → Caption → Chờ duyệt', steps: [
    { key: 'trend', label: 'Gia Bảo bắt trend/mẫu hot', assignee: 'bat-trend', gate: 'Chỉ nguồn công khai' },
    { key: 'caption', label: 'Phương Thảo viết caption/hashtag', assignee: 'bien-kich', gate: 'Không tự đăng' },
    { key: 'review', label: 'Bảo Trâm/Huy chờ duyệt đăng', assignee: 'tiep-nhan-video', gate: 'Huy duyệt trước khi đăng' } ] },
  { id: 'script-shorts', name: 'Kịch bản → Tuấn Kiệt gói Shorts → Chờ duyệt', steps: [
    { key: 'script', label: 'Phương Thảo viết kịch bản', assignee: 'bien-kich', gate: 'Theo nguồn Gemini/AccGiaRe đã chọn' },
    { key: 'package', label: 'Tuấn Kiệt đóng gói Shorts', assignee: 'shorts-3d', gate: 'Huy tự duyệt Shorts' },
    { key: 'review', label: 'Bảo Trâm nhận MP4 vào kho Chờ duyệt', assignee: 'tiep-nhan-video', gate: 'Huy duyệt kết quả' } ] },
];
const SCHEDULE_KINDS = {
  'win-receive': { label: 'Nhận đợt link sản phẩm win hôm nay', assignee: 'san-pham-win' },
  trend: { label: 'Gia Bảo gợi ý trend', assignee: 'bat-trend' },
  script: { label: 'Phương Thảo viết kịch bản hằng ngày', assignee: 'bien-kich' },
  health: { label: 'Kiểm tra sức khỏe app', assignee: 'quan-ly' },
};
const SECRET_RE = /(api[-_]?key|token|password|passwd|secret|cookie|authorization)/i;
function sanitize(v) {
  if (Array.isArray(v)) return v.map(sanitize);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) if (!SECRET_RE.test(k)) out[k] = sanitize(val);
    return out;
  }
  return v;
}
function nextRun(schedule, now) {
  const d = now ? new Date(now) : new Date();
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(schedule.time || ''));
  if (!m) return null;
  const t = new Date(d); t.setHours(+m[1], +m[2], 0, 0);
  if (t <= d) t.setDate(t.getDate() + 1);
  return t.toISOString();
}

/* v2.0.24 Huy chot: dong bo may tu gui Telegram 16:30 + 23:00 moi ngay,
   gio chon duoc, bat/tat, chong gui trung, lo gio mo app gui bu. */
const SYNC_TG_DEFAULT_TIMES = ['16:30', '23:00'];
function cleanSyncTimes(times) {
  const out = [];
  (Array.isArray(times) ? times : []).forEach((t) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
    if (!m) return;
    const h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return;
    const v = String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
    if (!out.includes(v)) out.push(v);
  });
  return out.sort().slice(0, 6);
}
function cleanSyncTelegram(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const times = cleanSyncTimes(r.times);
  return {
    enabled: r.enabled !== false,
    times: times.length ? times : SYNC_TG_DEFAULT_TIMES.slice(),
    sentSlots: (r.sentSlots && typeof r.sentSlots === 'object' && !Array.isArray(r.sentSlots)) ? r.sentSlots : {},
    lastSentAt: r.lastSentAt || null, lastSentSlot: r.lastSentSlot || '',
    lastError: String(r.lastError || '').slice(0, 500), lastErrorAt: r.lastErrorAt || null,
    lastTryAt: r.lastTryAt || null,
  };
}
function localDateKey(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}
function revenueTotals(entries, metrics) {
  const t = { views: 0, orders: 0, revenue: 0, commission: 0, entries: 0 };
  (entries || []).forEach((e) => { t.views += +e.views || 0; t.orders += +e.orders || 0;
    t.revenue += +e.revenue || 0; t.commission += +e.commission || 0; t.entries++; });
  const byName = {};
  (entries || []).forEach((e) => { const k = e.name || '(chưa tên)';
    byName[k] = byName[k] || { name: k, kind: e.kind || 'video', views: 0, orders: 0, revenue: 0, commission: 0 };
    byName[k].views += +e.views || 0; byName[k].orders += +e.orders || 0;
    byName[k].revenue += +e.revenue || 0; byName[k].commission += +e.commission || 0; });
  if (metrics && Array.isArray(metrics.entities)) metrics.entities.forEach((en) => {
    const s = en.stats || {}; const k = en.videoTitle || en.name || en.key;
    byName[k] = byName[k] || { name: k, kind: en.kind || 'product', views: 0, orders: 0, revenue: 0, commission: 0, fromImport: true };
    byName[k].orders += s.total || 0; byName[k].views += (s.views && s.views.total) || 0;
    byName[k].commission += (s.commission && s.commission.total) || 0; });
  const perVideo = Object.values(byName).map((v) => ({ ...v,
    revenuePer1000Views: v.views ? Math.round(v.revenue / v.views * 1000) : 0,
    orderRate: v.views ? Math.round(v.orders / v.views * 10000) / 100 : 0 }))
    .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
  return { totals: t, perVideo };
}
function ruleSuggestions(state, metrics, winProducts) {
  const out = [];
  const rev = revenueTotals(state.revenue, metrics);
  if (rev.perVideo.length && (rev.perVideo[0].orders > 0 || rev.perVideo[0].revenue > 0))
    out.push({ title: 'Làm tiếp video theo món đang ra đơn: ' + rev.perVideo[0].name,
      reason: 'Dữ liệu thật trong app: ' + rev.perVideo[0].orders + ' đơn, doanh thu ' +
        rev.perVideo[0].revenue.toLocaleString('vi-VN') + 'đ. Đổi góc quay/hook, giữ sản phẩm.',
      source: 'rule' });
  const wins = (winProducts || []).slice(0, 3);
  wins.forEach((p) => out.push({ title: 'Video sản phẩm win: ' + (p.name || p.title || 'món mới'),
    reason: 'Từ danh sách sản phẩm win đã nhận trong app' + (p.price ? ', giá ' + p.price : '') +
      '. Tạo ảnh trang phục trước, Huy tự tạo video.', source: 'rule' }));
  if (!out.length) out.push({ title: 'Nhận sản phẩm win hôm nay rồi chọn 1 món làm video',
    reason: 'Chưa có dữ liệu đơn/doanh thu thật trong app để xếp hạng; không bịa số liệu.', source: 'rule' });
  return out.slice(0, 5);
}

function createPhase7(deps) {
  const dataDir = deps.dataDir;
  const FILE = path.join(dataDir, 'phase7.json');
  /* v2.0.5 Huy chốt: 4 lịch lõi LUÔN BẬT (Muse-side cron chạy cả khi tắt app;
     app local chạy khi mở + chạy bù). Không tắt/xóa được 4 lịch này. */
  const CORE_SCHEDULES = [
    { id: 'sch-win', kind: 'win-receive', time: '18:00' },
    { id: 'sch-trend', kind: 'trend', time: '09:00' },
    { id: 'sch-script', kind: 'script', time: '08:00' },
    { id: 'sch-health', kind: 'health', time: '07:30' } ];
  const empty = () => ({ version: 1, chains: [], schedules:
    CORE_SCHEDULES.map((c) => ({ ...c, core: true, enabled: true, lastRunAt: null, lastRunDate: '' })),
    revenue: [], suggestions: [], notices: [], syncTelegram: cleanSyncTelegram(null), taskAutoReview: { enabled: true }, reviewLog: [], budget: { dailyLimitB: 0.02, usageByDate: {} } });
  function ensureCore(s) {
    let changed = false;
    if (!Array.isArray(s.schedules)) { s.schedules = []; changed = true; }
    CORE_SCHEDULES.forEach((c) => {
      let cur = s.schedules.find((x) => x.id === c.id) || s.schedules.find((x) => x.kind === c.kind);
      if (!cur) { cur = { ...c, lastRunAt: null, lastRunDate: '' }; s.schedules.push(cur); changed = true; }
      // migration: bản cũ lưu disabled -> bật lại; giờ/loại đúng lịch lõi Huy chốt
      if (cur.id !== c.id || cur.kind !== c.kind || cur.time !== c.time || cur.enabled !== true || cur.core !== true) {
        Object.assign(cur, { id: c.id, kind: c.kind, time: c.time, enabled: true, core: true }); changed = true;
      }
    });
    // lịch lõi đứng đầu đúng thứ tự Huy xem
    s.schedules.sort((a, b) => {
      const ia = CORE_SCHEDULES.findIndex((c) => c.id === a.id);
      const ib = CORE_SCHEDULES.findIndex((c) => c.id === b.id);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return changed;
  }
  function read() {
    let s;
    try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      s = { ...empty(), ...d }; } catch (_) { s = empty(); }
    s.syncTelegram = cleanSyncTelegram(s.syncTelegram);
    if (ensureCore(s)) { try { write(s); } catch (_) {} }
    return s;
  }
  function write(s) { fs.mkdirSync(dataDir, { recursive: true });
    const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE); }
  const id = (p) => p + '-' + crypto.randomBytes(4).toString('hex');
  function addTask(title, note, assignee, status) {
    const tasks = deps.readTasks();
    const task = { id: id('p7'), title, note, assignee: assignee || 'quan-ly',
      status: status || 'doing', createdAt: Date.now(), phase7: true };
    tasks.unshift(task); deps.writeTasks(tasks); return task;
  }

  const RESERVED_RE = /(shorts|motion control|video sản phẩm|sản phẩm win.*video|tạo video|duyệt chi phí|chi phí api|approve-api|thay mẫu)/i;
  function isReservedTask(t) {
    return t.assignee === 'shorts-3d' || RESERVED_RE.test((t.title||'')+' '+(t.note||''));
  }
  let reviewing=false;
  async function processTaskReviews() {
    const s0=read(); if(!s0.taskAutoReview || s0.taskAutoReview.enabled===false || reviewing) return {skipped:true};
    if(!deps.callAIText) return {skipped:true,reason:'no-ai'};
    reviewing=true; const decisions=[];
    try{
      const tasks=deps.readTasks(); let changed=false;
      for(const t of tasks){
        if(t.status!=='review') continue;
        const version=crypto.createHash('sha256').update(String(t.title||'')+'\n'+String(t.note||'')+'\n'+String(t.result||'')).digest('hex').slice(0,16);
        t.autoReview=t.autoReview||{};
        if(isReservedTask(t)){
          if(t.autoReview.state!=='reserved'){t.autoReview={state:'reserved',version,reason:'Việc Huy tự duyệt (Shorts/video sản phẩm/chi phí) — Muse không tự duyệt.',at:Date.now()};changed=true;}
          continue;
        }
        if(t.autoReview.version===version && ['approved','rejected'].includes(t.autoReview.state)) continue;
        if((t.autoReview.retries||0)>=2 && t.autoReview.version===version) continue;
        if(!String(t.result||'').trim()){
          if(t.autoReview.state!=='waiting-result'){t.autoReview={state:'waiting-result',version,reason:'Chưa có kết quả để Muse duyệt.',at:Date.now()};changed=true;}
          continue;
        }
        let verdict;
        try{
          const text=await autonomousAI('auto-review',
            'Bạn là Muse quản trị viên tự duyệt việc trong Bảng việc của Huy. Đối chiếu yêu cầu với kết quả. Chỉ trả JSON: {"ok":true/false,"reason":"lý do ngắn","fix":"gợi ý sửa cụ thể nếu sai"}. Đúng yêu cầu mới ok=true.',
            'Việc: '+t.title+'\nYêu cầu/ghi chú: '+(t.note||'')+'\nKết quả:\n'+String(t.result).slice(0,12000));
          const m=String(text||'').match(/\{[\s\S]*\}/); verdict=JSON.parse(m?m[0]:text);
        }catch(e){ if(e.code==='BUDGET_EXCEEDED'){
            t.autoReview={state:'waiting-budget',version,reason:e.message,at:Date.now()}; changed=true; break; }
          verdict={ok:false,reason:'Muse duyệt lỗi: '+e.message,fix:'Kiểm tra key Muse AccGiaRe rồi bấm Muse duyệt lại.'}; }
        const retries=(t.autoReview.version===version?(t.autoReview.retries||0):0)+1;
        if(verdict.ok){ t.status='done';
          t.autoReview={state:'approved',version,retries,reason:String(verdict.reason||'Đúng yêu cầu.'),at:Date.now(),reviewer:'Muse (AccGiaRe)'};
        } else { t.status='doing'; t.feedback=String(verdict.fix||verdict.reason||'Sửa lại theo góp ý Muse.');
          t.autoReview={state:'rejected',version,retries,reason:String(verdict.reason||'Chưa đúng yêu cầu.'),fix:t.feedback,at:Date.now(),reviewer:'Muse (AccGiaRe)'}; }
        decisions.push({taskId:t.id,title:t.title,ok:!!verdict.ok,reason:t.autoReview.reason,at:Date.now()});
        changed=true;
      }
      if(changed) deps.writeTasks(tasks);
      if(decisions.length){ const s=read(); s.reviewLog=(s.reviewLog||[]).concat(decisions).slice(-200); write(s); }
      return {decisions};
    } finally { reviewing=false; }
  }

  function budgetToday(s, now) {
    const date=(now?new Date(now):new Date()).toLocaleDateString('en-CA');
    const b=s.budget||{dailyLimitB:0.02,usageByDate:{}};
    const u=(b.usageByDate||{})[date]||{usedB:0,estimatedB:0,calls:[]};
    const limit=Number(b.dailyLimitB??0.02);
    return {date,limitB:limit,usedB:u.usedB||0,estimatedB:u.estimatedB||0,
      remainingB:Math.max(0,Math.round((limit-(u.usedB||0))*1e6)/1e6),calls:u.calls||[]};
  }
  function budgetCharge(kind, chargedB, estimatedB, note) {
    const s=read(); s.budget=s.budget||{dailyLimitB:0.02,usageByDate:{}};
    const date=new Date().toLocaleDateString('en-CA');
    const u=s.budget.usageByDate[date]=s.budget.usageByDate[date]||{usedB:0,estimatedB:0,calls:[]};
    const amt=chargedB!=null?Number(chargedB):Number(estimatedB||0);
    u.usedB=Math.round(((u.usedB||0)+amt)*1e6)/1e6;
    if(chargedB==null) u.estimatedB=Math.round(((u.estimatedB||0)+amt)*1e6)/1e6;
    u.calls.push({at:Date.now(),kind,chargedB:chargedB!=null?amt:null,
      estimatedB:chargedB==null?amt:null,note:String(note||'').slice(0,200)});
    u.calls=u.calls.slice(-200);
    // giữ 31 ngày gần nhất
    Object.keys(s.budget.usageByDate).sort().slice(0,-31).forEach(k=>delete s.budget.usageByDate[k]);
    write(s); return budgetToday(s);
  }
  async function autonomousAI(kind, system, user) {
    const s=read(); const today=budgetToday(s);
    if(today.usedB>=today.limitB){
      const e=new Error('Đã hết hạn mức tự dùng '+today.limitB+'B hôm nay (đã dùng '+today.usedB+
        'B). Việc tự động xếp hàng chờ mai hoặc Huy tăng hạn mức trong Phase 7. Không tự chi thêm.');
      e.code='BUDGET_EXCEEDED'; throw e;
    }
    const out=await deps.callAIText(system,user);
    const text=typeof out==='string'?out:(out&&out.text)||'';
    const chargedB=out&&typeof out==='object'&&out.chargedB!=null?Number(out.chargedB):null;
    const estimatedB=Math.max(0.00005,Math.round((String(system).length+String(user).length+String(text).length)/100000*1e6)/1e6);
    budgetCharge(kind,chargedB,estimatedB,kind);
    return text;
  }

  function buildSyncPackage() {
    const settings = sanitize(deps.readSettings ? deps.readSettings() : {});
    if (settings.telegram) { delete settings.telegram.chatId; delete settings.telegram.offset; delete settings.telegram.seen; }
    return { kind: 'van-phong-ai-sync', version: '2.0.38', exportedAt: new Date().toISOString(),
      tasks: deps.readTasks(), staff: deps.readStaff ? deps.readStaff() : undefined,
      phase7: read(), settings,
      note: 'Gói KHÔNG chứa API key/token/mật khẩu. Sang máy mới nhập lại key. Chỉ mở app một máy tại một thời điểm.' };
  }
  let syncSending = false;
  async function sendSyncTelegramNow(slotLabel, now) {
    if (syncSending) return { skipped: 'dang-gui' };
    if (!deps.sendSyncTelegram) throw new Error('Chưa nối được Telegram trong app.');
    syncSending = true;
    const s0 = read(); s0.syncTelegram.lastTryAt = (now ? new Date(now) : new Date()).toISOString(); write(s0);
    try {
      const pkg = buildSyncPackage();
      const out = await deps.sendSyncTelegram(pkg, slotLabel || 'thu-cong');
      const s = read();
      s.syncTelegram.lastSentAt = new Date().toISOString();
      s.syncTelegram.lastSentSlot = slotLabel || 'thu-cong';
      s.syncTelegram.lastError = ''; s.syncTelegram.lastErrorAt = null;
      write(s);
      return { ok: true, messageId: out && out.messageId || null };
    } catch (e) {
      const s = read();
      s.syncTelegram.lastError = String(e.message || e).slice(0, 500);
      s.syncTelegram.lastErrorAt = new Date().toISOString();
      write(s);
      throw e;
    } finally { syncSending = false; }
  }
  /* Gui bu: moi khung gio hom nay da qua ma chua gui -> gui 1 file duy nhat
     cho tat ca khung bi lo (chong trung), thanh cong moi danh dau da gui.
     Loi thi ghi loi + thu lai sau 5 phut, khong danh dau da gui. */
  async function tickSyncTelegram(now) {
    const s = read(); const cfg = s.syncTelegram;
    if (!cfg.enabled || syncSending) return { skipped: true };
    const d = now ? new Date(now) : new Date();
    const today = localDateKey(d);
    const due = cfg.times.filter((t) => {
      const [h, mi] = t.split(':').map(Number);
      const at = new Date(d); at.setHours(h, mi, 0, 0);
      return d >= at && !cfg.sentSlots[today + ' ' + t];
    });
    if (!due.length) return { skipped: true };
    if (cfg.lastTryAt && cfg.lastError &&
        d - new Date(cfg.lastTryAt) < 5 * 60 * 1000) return { skipped: 'cho-thu-lai' };
    const slotLabel = today + ' ' + due.join('+');
    try {
      const out = await sendSyncTelegramNow(slotLabel, d);
      const s2 = read();
      due.forEach((t) => { s2.syncTelegram.sentSlots[today + ' ' + t] = s2.syncTelegram.lastSentAt; });
      // giu toi da 60 khung gan nhat
      const keys = Object.keys(s2.syncTelegram.sentSlots).sort();
      keys.slice(0, Math.max(0, keys.length - 60)).forEach((k) => delete s2.syncTelegram.sentSlots[k]);
      if (due.length && d - new Date(today + 'T' + due[due.length - 1] + ':00') > 30 * 60 * 1000)
        s2.notices.push({ at: new Date().toISOString(),
          text: 'Đồng bộ Telegram khung ' + due.join(', ') + ' bị lỡ lúc app đóng, đã gửi bù khi mở app.' });
      write(s2);
      return { ok: true, slots: due, ...out };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  function statePayload() {
    const s = read(); const metrics = deps.metrics ? deps.metrics() : null;
    return { version: '2.0.38', phase: 7, syncTelegram: read().syncTelegram, templates: TEMPLATES,
      scheduleKinds: SCHEDULE_KINDS, chains: s.chains,
      schedules: s.schedules.map((x) => ({ ...x, nextRunAt: x.enabled ? nextRun(x) : null })),
      revenue: s.revenue, revenueSummary: revenueTotals(s.revenue, metrics),
      metrics, suggestions: s.suggestions, notices: s.notices.slice(-10), taskAutoReview: s.taskAutoReview||{enabled:true}, budget: budgetToday(s), reviewLog:(s.reviewLog||[]).slice(-30),
      note: '4 lịch lõi luôn bật: Muse chạy cả khi tắt app; app local chạy khi mở + chạy bù nếu lỡ. Không tự chi API ngoài cổng duyệt hiện có.' };
  }
  function tick(now) {
    const s = read(); const d = now ? new Date(now) : new Date();
    const today = d.toISOString().slice(0, 10); let changed = false; const fired = [];
    s.schedules.forEach((sch) => {
      if (!sch.enabled || sch.lastRunDate === today) return;
      const m = /^(\d{1,2}):(\d{2})$/.exec(sch.time || ''); if (!m) return;
      const due = new Date(d); due.setHours(+m[1], +m[2], 0, 0);
      if (d < due) return;
      const missed = d - due > 30 * 60 * 1000;
      const kind = SCHEDULE_KINDS[sch.kind] || SCHEDULE_KINDS.health;
      addTask('[Lịch Phase 7] ' + kind.label,
        (missed ? 'Lịch bị lỡ lúc app đóng/tắt, nay chạy bù khi mở app. ' : '') +
        'Việc tạo tự động theo lịch ' + sch.time + '; cổng duyệt chi phí/duyệt của Huy vẫn giữ nguyên.',
        kind.assignee, 'doing');
      sch.lastRunAt = d.toISOString(); sch.lastRunDate = today; changed = true; fired.push(sch.id);
      if (missed) s.notices.push({ at: d.toISOString(),
        text: 'Lịch ' + kind.label + ' ' + sch.time + ' bị lỡ, đã chạy bù khi mở app.' });
    });
    if (changed) write(s);
    return fired;
  }
  const timer = setInterval(() => { try { tick(); } catch (_) {} tickSyncTelegram().catch(() => {}); setTimeout(()=>{processTaskReviews().catch(()=>{});},3000); }, 30000);
  if (timer.unref) timer.unref();
  try { tick(); } catch (_) {} tickSyncTelegram().catch(() => {}); setTimeout(()=>{processTaskReviews().catch(()=>{});},3000);

  function handle(req, res, pathname, sendJson, readJsonBody) {
    if (!pathname.startsWith('/api/phase7/')) return false;
    const body = (cb) => readJsonBody(req, res, 5 * 1024 * 1024, cb);
    if (pathname === '/api/phase7/state' && req.method === 'GET')
      return sendJson(res, 200, statePayload()), true;
    if (pathname === '/api/phase7/chains' && req.method === 'POST') return body((b) => {
      const tpl = TEMPLATES.find((t) => t.id === b.templateId) || TEMPLATES[0];
      const s = read();
      const chain = { id: id('chain'), templateId: tpl.id,
        title: String(b.title || tpl.name).slice(0, 200), note: String(b.note || '').slice(0, 1000),
        status: 'running', stepIndex: 0, createdAt: Date.now(),
        steps: tpl.steps.map((st) => ({ ...st, status: 'pending', taskId: null })) };
      const first = chain.steps[0]; first.status = 'doing';
      first.taskId = addTask('[Chuỗi] ' + chain.title + ' — ' + first.label,
        chain.note + '\nCổng: ' + first.gate, first.assignee, 'doing').id;
      s.chains.unshift(chain); write(s); sendJson(res, 200, { ok: true, chain, state: statePayload() });
    }), true;
    const chainAct = /^\/api\/phase7\/chains\/([^/]+)\/action$/.exec(pathname);
    if (chainAct && req.method === 'POST') return body((b) => {
      const s = read(); const chain = s.chains.find((c) => c.id === chainAct[1]);
      if (!chain) return sendJson(res, 404, { error: 'Không thấy chuỗi' });
      const act = b.action;
      if (act === 'pause' && chain.status === 'running') chain.status = 'paused';
      else if (act === 'resume' && chain.status === 'paused') chain.status = 'running';
      else if (act === 'cancel') { chain.status = 'cancelled';
        chain.steps.forEach((st) => { if (st.status === 'pending' || st.status === 'doing') st.status = 'cancelled'; }); }
      else if (act === 'complete' && chain.status === 'running') {
        const cur = chain.steps[chain.stepIndex]; if (cur) cur.status = 'done';
        chain.stepIndex++;
        if (chain.stepIndex >= chain.steps.length) chain.status = 'done';
        else { const nx = chain.steps[chain.stepIndex]; nx.status = 'doing';
          nx.taskId = addTask('[Chuỗi] ' + chain.title + ' — ' + nx.label,
            chain.note + '\nCổng: ' + nx.gate, nx.assignee,
            nx.key === 'review' ? 'review' : 'doing').id; }
      } else return sendJson(res, 400, { error: 'Hành động không hợp lệ với trạng thái chuỗi' });
      write(s); sendJson(res, 200, { ok: true, chain, state: statePayload() });
    }), true;
    if (pathname === '/api/phase7/schedules' && req.method === 'POST') return body((b) => {
      const s = read();
      const core = CORE_SCHEDULES.find((c) => c.id === b.id);
      if (b.action === 'delete') {
        if (!core) s.schedules = s.schedules.filter((x) => x.id !== b.id);
        // lịch lõi luôn bật: không xóa được
      } else if (core) {
        const cur = s.schedules.find((x) => x.id === core.id);
        if (cur) Object.assign(cur, { kind: core.kind, time: core.time, enabled: true, core: true });
      } else { const kind = SCHEDULE_KINDS[b.kind] ? b.kind : 'health';
        const time = /^\d{1,2}:\d{2}$/.test(b.time || '') ? b.time : '09:00';
        const cur = s.schedules.find((x) => x.id === b.id);
        if (cur) Object.assign(cur, { kind, time, enabled: !!b.enabled });
        else s.schedules.push({ id: id('sch'), kind, time, enabled: !!b.enabled, lastRunAt: null, lastRunDate: '' }); }
      ensureCore(s);
      write(s); sendJson(res, 200, { ok: true, state: statePayload() });
    }), true;
    if (pathname === '/api/phase7/revenue' && req.method === 'POST') return body((b) => {
      const s = read();
      if (b.action === 'delete') s.revenue = s.revenue.filter((x) => x.id !== b.id);
      else s.revenue.unshift({ id: id('rev'), date: String(b.date || new Date().toISOString().slice(0, 10)),
        name: String(b.name || '').slice(0, 240), kind: b.kind === 'product' ? 'product' : 'video',
        views: Math.max(0, +b.views || 0), orders: Math.max(0, +b.orders || 0),
        revenue: Math.max(0, +b.revenue || 0), commission: Math.max(0, +b.commission || 0),
        note: String(b.note || '').slice(0, 500), createdAt: Date.now() });
      write(s); sendJson(res, 200, { ok: true, state: statePayload() });
    }), true;
    if (pathname === '/api/phase7/suggestions/generate' && req.method === 'POST') return body(async (b) => {
      const s = read(); const metrics = deps.metrics ? deps.metrics() : null;
      const wins = deps.winProducts ? deps.winProducts() : [];
      let list = ruleSuggestions(s, metrics, wins);
      if (b.useAI && deps.callAIText) {
        try { const text = await autonomousAI('suggestion',
          'Bạn đề xuất video TikTok thời trang nữ cho Huy. Chỉ dựa dữ liệu thật được đưa, không bịa số. Trả tối đa 3 dòng, mỗi dòng: Tiêu đề | Lý do.',
          JSON.stringify({ rule: list, revenue: revenueTotals(s.revenue, metrics).perVideo.slice(0, 5),
            win: wins.slice(0, 5).map((p) => p.name || p.title) }));
          const ai = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 3)
            .map((l) => { const [t, ...r] = l.split('|');
              return { title: t.trim(), reason: r.join('|').trim() || 'AI đề xuất từ dữ liệu trong app', source: 'ai' }; });
          if (ai.length) list = ai.concat(list).slice(0, 5);
        } catch (e) { list[0] = { ...list[0], reason: list[0].reason + ' (AI lỗi: ' + e.message + ', dùng đề xuất theo dữ liệu)' }; }
      }
      s.suggestions = list.map((x) => ({ id: id('sug'), ...x, createdAt: Date.now(), status: 'draft' }));
      write(s); sendJson(res, 200, { ok: true, state: statePayload() });
    }), true;
    const sugTask = /^\/api\/phase7\/suggestions\/([^/]+)\/task$/.exec(pathname);
    if (sugTask && req.method === 'POST') return body(() => {
      const s = read(); const sug = s.suggestions.find((x) => x.id === sugTask[1]);
      if (!sug) return sendJson(res, 404, { error: 'Không thấy đề xuất' });
      const task = addTask('[Đề xuất Phase 7] ' + sug.title,
        sug.reason + '\nNháp chờ Huy duyệt, chưa tự tạo video/chi API.', 'quan-ly', 'review');
      sug.status = 'task-created'; sug.taskId = task.id; write(s);
      sendJson(res, 200, { ok: true, task, state: statePayload() });
    }), true;

    if (pathname === '/api/phase7/task-review/toggle' && req.method === 'POST') return body(async (b) => {
      const s=read(); s.taskAutoReview={enabled:!!b.enabled}; write(s);
      const r=b.enabled?await processTaskReviews():{skipped:true};
      sendJson(res,200,{ok:true,decisions:r.decisions||[],state:statePayload()});
    }), true;
    if (pathname === '/api/phase7/task-review/run' && req.method === 'POST') return body(async () => {
      const r=await processTaskReviews();
      sendJson(res,200,{ok:true,decisions:r.decisions||[],state:statePayload()});
    }), true;

    if (pathname === '/api/phase7/budget' && req.method === 'POST') return body((b) => {
      const s=read(); s.budget=s.budget||{dailyLimitB:0.02,usageByDate:{}};
      const v=Number(b.dailyLimitB);
      if(!Number.isFinite(v)||v<0||v>10) return sendJson(res,400,{error:'Hạn mức phải từ 0 đến 10B/ngày'});
      s.budget.dailyLimitB=v; write(s);
      sendJson(res,200,{ok:true,state:statePayload()});
    }), true;
    if (pathname === '/api/phase7/sync/telegram/config' && req.method === 'POST') return body((b) => {
      const times = cleanSyncTimes(b.times);
      if (!times.length) return sendJson(res, 400, { error: 'Chọn ít nhất 1 khung giờ dạng HH:MM (ví dụ 16:30).' });
      const s = read();
      s.syncTelegram = { ...s.syncTelegram, enabled: !!b.enabled, times };
      write(s); sendJson(res, 200, { ok: true, state: statePayload() });
    }), true;
    if (pathname === '/api/phase7/sync/telegram/send-now' && req.method === 'POST') return body(async () => {
      try { const out = await sendSyncTelegramNow('thu-cong');
        sendJson(res, 200, { ok: true, ...out, state: statePayload() }); }
      catch (e) { sendJson(res, e.status || 502, { error: e.message, state: statePayload() }); }
    }), true;
    if (pathname === '/api/phase7/sync/export' && req.method === 'GET') {
      return sendJson(res, 200, buildSyncPackage()), true;
    }
    if (pathname === '/api/phase7/sync/import' && req.method === 'POST') return body((b) => {
      const pkg = b.package || b;
      if (!pkg || pkg.kind !== 'van-phong-ai-sync')
        return sendJson(res, 400, { error: 'File đồng bộ không đúng định dạng' });
      if (b.confirm !== true)
        return sendJson(res, 400, { error: 'Nhập đồng bộ sẽ GHI ĐÈ việc/lịch/doanh thu hiện tại (không gộp). Cần xác nhận.' });
      const backupDir = path.join(dataDir, 'sao-luu', 'phase7-import-' + Date.now());
      fs.mkdirSync(backupDir, { recursive: true });
      ['tasks.json', 'staff.json', 'phase7.json', 'settings.json'].forEach((f) => {
        const src = path.join(dataDir, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(backupDir, f)); });
      if (Array.isArray(pkg.tasks)) deps.writeTasks(pkg.tasks);
      if (Array.isArray(pkg.staff) && deps.writeStaff) deps.writeStaff(pkg.staff);
      if (pkg.phase7) write({ ...empty(), ...sanitize(pkg.phase7) });
      if (pkg.settings && deps.mergeSettings) deps.mergeSettings(sanitize(pkg.settings));
      sendJson(res, 200, { ok: true, backupDir, state: statePayload(),
        note: 'Đã nhập, bản cũ sao lưu tại ' + backupDir + '. Key không đi theo gói, nhập lại trên máy này.' });
    }), true;
    return sendJson(res, 404, { error: 'Không thấy API Phase 7' }), true;
  }
  return { handle, tick, tickSyncTelegram, sendSyncTelegramNow, buildSyncPackage, read, write, statePayload, processTaskReviews, isReservedTask, budgetToday, budgetCharge, autonomousAI, FILE };
}
module.exports = { createPhase7, TEMPLATES, SCHEDULE_KINDS, sanitize, nextRun, revenueTotals, ruleSuggestions, cleanSyncTimes, cleanSyncTelegram, SYNC_TG_DEFAULT_TIMES };
