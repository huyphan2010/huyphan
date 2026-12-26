'use strict';
/* v2.0.33 App Nov AI (May tinh Giam doc) — backend rieng, o link dung product-link.js.
   Catalog 74 cong cu o nov-catalog.js (kiem ke 24/12/2026 + api-docs 25/12/2026).
   Luong: estimate (khong tru) -> xac nhan Credit (409 neu chua xac nhan/khac gia)
   -> upload file -> POST /v1/generations + Idempotency-Key -> poll -> tai ket qua
   vao kho + registerMedia. Model bao tri / chua co apiModel: chan ro, khong tru.
   Thu lai hoi tiep dung job cu, khong tao/tru trung. Key Nov khong lo ra response.
   deps: dataDir, uploadsDir, novFetch, novUpload, refreshNovBalance,
         getNovBalance, saveResultFile, downloadMediaBuffer, registerMedia,
         pollMs, timeoutMs. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { GROUPS, GROK_UNLIMITED, CATALOG_NOTE, TOOLS } = require('./nov-catalog');
const { fetchProductLink } = require('./product-link');

const FILE_TYPES = ['image', 'video', 'audio'];
const PLACEHOLDER = { image: 'https://example.com/image.jpg', video: 'https://example.com/video.mp4', audio: 'https://example.com/audio.mp3' };
const MIME_OK = {
  image: /^image\/(png|jpe?g|webp|gif)$/,
  video: /^video\/(mp4|quicktime|webm|x-matroska)$/,
  audio: /^audio\/(mpeg|mp3|wav|x-wav|ogg|mp4|aac|flac)$/,
};
const SIZE_MAX = { image: 15 * 1024 * 1024, video: 60 * 1024 * 1024, audio: 30 * 1024 * 1024 };
/* Ten param tuong duong giua form chung va tung model con */
const ALIASES = {
  aspect_ratio: ['p_aspect_ratio', 'size'], p_aspect_ratio: ['aspect_ratio', 'size'],
  size: ['aspect_ratio', 'p_aspect_ratio'],
  duration: ['p_duration', 'seconds', 'output_seconds', 'p_duration_seconds'],
  p_duration: ['duration'], seconds: ['duration'],
  resolution: ['p_resolution'], p_resolution: ['resolution'],
  prompt: ['text'], text: ['prompt'],
  image_urls: ['reference_image_urls', 'p_image_reference_urls', 'p_media_references__image_urls'],
  reference_image_urls: ['image_urls'],
  image_url: ['p_input_image_url', 'p_start_image_url'],
  video_url: ['p_input_video_url'], video_urls: ['p_media_references__video_urls'],
  audio_urls: ['p_media_references__audio_urls', 'audio_file_urls'],
  last_frame_url: ['end_image_url', 'last_image_url', 'p_end_image_url'],
  end_image_url: ['last_frame_url'],
  voice: ['p_voice_id', 'tbh_voice'], speed: ['p_speed'], p_speed: ['speed'],
};

function err(msg, status, extra) {
  const e = new Error(msg); e.httpStatus = status || 400;
  if (extra) Object.assign(e, extra);
  return e;
}
function findTool(toolId) { return TOOLS.find((t) => t.id === toolId) || null; }
function findModel(tool, modelIndex) {
  const i = modelIndex === undefined || modelIndex === null ? tool.defaultModelIndex : Number(modelIndex);
  if (!Number.isInteger(i) || i < 0 || i >= tool.models.length) throw err('Model không hợp lệ cho công cụ ' + tool.name + '.');
  return { model: tool.models[i], modelIndex: i };
}

/* Gia catalog fallback theo don vi kiem ke 24/12/2026 */
function catalogCost(tool, model, params) {
  if (model.price === null || model.price === undefined) return null;
  const unit = model.unit || 'lượt';
  if (unit === 'miễn phí' || model.price === 0) return 0;
  if (unit === 'giây') return Math.round(model.price * (Number(params.duration) || Number(params.output_seconds) || 5));
  if (unit === '1000 ký tự') {
    const text = String(params.text || params.prompt || '');
    return Math.max(1, Math.ceil((text.length / 1000) * model.price));
  }
  const n = Number(params.n) || 1;
  return Math.round(model.price * n);
}

/* ---- v2.0.33: bang gia/lua chon truc tiep tu Nov /v1/models/sync ----
   Gia tung lua chon (do phan giai/thoi luong/chat luong/che do/ky tu)
   tinh ngay tai app nhu web Nov; estimate that xac nhan lai sau. */
const ALIAS_OF = {};
for (const [k, alts] of Object.entries(ALIASES)) { ALIAS_OF[k] = [k, ...alts]; }
function paramNamesFor(key) { return ALIAS_OF[key] || [key]; }
function liveParamOf(model, key) {
  const ps = (model && model.liveParams) || [];
  for (const name of paramNamesFor(key)) {
    const p = ps.find((x) => x.name === name);
    if (p) return p;
  }
  return null;
}
function selectedLabels(model, params) {
  const out = [];
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '' || typeof v === 'boolean') continue;
    out.push(String(v).toLowerCase());
    const p = liveParamOf(model, k);
    const o = p && (p.options || []).find((x) => String(x.value) === String(v));
    if (o && o.label) out.push(String(o.label).toLowerCase());
  }
  return out;
}
function interpPrice(cols, prices, secs) {
  const xs = cols.map((c) => parseFloat(String(c).replace(/[^0-9.]/g, '')));
  if (!xs.length || xs.some((x) => !Number.isFinite(x))) return null;
  if (secs === null || secs === undefined) return prices[0];
  if (secs <= xs[0]) return Math.round(prices[0] * secs / xs[0]);
  for (let i = 1; i < xs.length; i++) {
    if (secs <= xs[i]) {
      const t = (secs - xs[i - 1]) / (xs[i] - xs[i - 1]);
      return Math.round(prices[i - 1] + t * (prices[i] - prices[i - 1]));
    }
  }
  const i = xs.length - 1;
  const slope = i > 0 ? (prices[i] - prices[i - 1]) / (xs[i] - xs[i - 1]) : prices[i] / xs[i];
  return Math.round(prices[i] + slope * (secs - xs[i]));
}
function liveCost(model, params, fileSecs) {
  const p = model && model.livePricing;
  if (!p) return null;
  params = params || {};
  const secs = Number(params.duration ?? params.p_duration ?? params.output_seconds ??
    params.p_duration_seconds) || Number(fileSecs) || null;
  const n = Math.max(1, Number(params.n) || 1);
  const chars = String(params.text || params.prompt || '').length;
  const sel = selectedLabels(model, params);
  for (const tb of p.tables || []) {
    const row = (tb.rows || []).find((r) => sel.includes(String(r.label).toLowerCase()));
    if (row && Array.isArray(row.prices) && row.prices.length) {
      const v = interpPrice(tb.columns || [], row.prices, secs);
      if (v !== null) return Math.round(v * n);
    }
  }
  let best = null;
  for (const it of p.items || []) {
    const label = String(it.label || '').toLowerCase();
    const parts = label.split('·').map((x) => x.trim()).filter(Boolean);
    let score = 0; let ok = parts.length > 0;
    for (const part of parts) {
      const dur = part.match(/^(\d+(?:\.\d+)?)s$/);
      const cnt = part.match(/^(\d+)\s*(ảnh|video|lượt|giây|ký tự)$/);
      if (dur) { if (secs && Math.abs(secs - Number(dur[1])) < 0.01) score += 2; else if (secs) { ok = false; break; } else score += 0; }
      else if (cnt) score += 1;
      else if (sel.some((s) => s === part || part.includes(s) || s.includes(part))) score += 2;
      else { ok = false; break; }
    }
    if (ok && (!best || score > best.score)) best = { it, score };
  }
  const calc = (price, unit, label) => {
    const u = String(unit || p.unit || '').toLowerCase();
    if (/1000\s*ký tự|ký tự/.test(u)) return Math.max(1, Math.ceil(chars / 1000) * price);
    if (u === 'giây') {
      const per = price * (secs || model.maxSeconds || 5);
      /* 2K/4K nang net: cong them tren gia goc mac dinh (hint Nov ghi ro) */
      const base = /^(2k|4k)$/i.test(String(label || '').trim()) && p.default_price > price
        ? Number(p.default_price) : 0;
      return Math.round(base + per);
    }
    return Math.round(price * n);
  };
  if (best) return calc(Number(best.it.price), best.it.unit, best.it.label);
  if (p.default_price !== undefined && p.default_price !== null)
    return calc(Number(p.default_price), p.unit, '');
  return null;
}

function createNovApp(deps) {
  const file = path.join(deps.dataDir, 'nov-app.json');
  const running = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function read() {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { version: 1, jobs: Array.isArray(d.jobs) ? d.jobs : [] };
    } catch (_) { return { version: 1, jobs: [] }; }
  }
  function write(d) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, jobs: d.jobs.slice(0, 300) }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }
  function patchJob(id, patch) {
    const d = read(); const j = d.jobs.find((x) => x.id === id);
    if (!j) return null; Object.assign(j, patch); write(d); return j;
  }
  function publicJob(j) {
    const { payload, ...rest } = j;
    return {
      ...rest,
      elapsedSec: j.startedAt && ['queued', 'processing', 'submitting', 'uploading'].includes(j.status)
        ? Math.round((Date.now() - j.startedAt) / 1000) : (j.elapsedSec || 0),
    };
  }

  /* ---- dong bo bang gia/lua chon truc tiep tu Nov (khong can key) ---- */
  const syncFile = path.join(deps.dataDir, 'nov-sync.json');
  let syncAt = 0, syncByKey = new Map(), syncInflight = null, syncError = '';
  const uploadCache = new Map(); /* fileId -> url da upload len Nov (estimate/create dung chung) */
  function indexSync(models) {
    const map = new Map();
    for (const m of models || []) {
      if (!m || typeof m !== 'object') continue;
      const entry = {
        id: m.id, canonical: m.canonical_model, server: String(m.server_id || '').toLowerCase(),
        status: m.status, maintenance: !!m.maintenance || m.status === 'maintenance',
        pricing: m.pricing || null,
        params: (m.params || []).map((x) => ({
          name: x.name, type: x.type, required: !!x.required, default: x.default,
          options: x.options, max: x.max, min: x.min, maxSeconds: x.max_seconds,
          maxFiles: x.max_files, multiple: !!x.multiple,
        })),
      };
      for (const id of [m.id, m.canonical_model]) {
        if (id) map.set(String(id).toLowerCase() + '|' + entry.server, entry);
      }
    }
    return map;
  }
  try {
    const cached = JSON.parse(fs.readFileSync(syncFile, 'utf8'));
    if (cached && Array.isArray(cached.models)) { syncByKey = indexSync(cached.models); syncAt = cached.at || 0; }
  } catch (_) {}
  async function ensureSync(maxWaitMs) {
    if (Date.now() - syncAt < 10 * 60 * 1000 && syncByKey.size) return true;
    if (!syncInflight) {
      syncInflight = (async () => {
        try {
          const data = await deps.novFetch('/v1/models/sync?include_disabled=true', { allowNoKey: true, timeoutMs: 20000 });
          const models = [];
          for (const v of Object.values(data || {})) if (Array.isArray(v)) models.push(...v);
          if (!models.length) throw new Error('Nov sync khong tra model nao');
          syncByKey = indexSync(models);
          /* Model catalog chua co trong sync: hoi chi tiet tung model (gia/lua chon) */
          const missing = [];
          const seen = new Set();
          for (const t of TOOLS) for (const m of t.models) {
            if (!m.apiModel) continue;
            const k = String(m.apiModel).toLowerCase() + '|' + String(m.apiServer || '').toLowerCase();
            if (!syncByKey.has(k) && !seen.has(k)) { seen.add(k); missing.push(m); }
          }
          const details = await Promise.all(missing.map(async (m) => {
            try {
              return await deps.novFetch('/v1/models/' + encodeURIComponent(m.apiModel),
                { allowNoKey: true, timeoutMs: 8000 });
            } catch (_) { return null; }
          }));
          for (const d of details) {
            if (d && d.id) { models.push(d); }
          }
          if (details.some(Boolean)) syncByKey = indexSync(models);
          syncAt = Date.now(); syncError = '';
          try {
            fs.mkdirSync(path.dirname(syncFile), { recursive: true });
            const slim = models.map((m) => ({ id: m.id, canonical_model: m.canonical_model,
              server_id: m.server_id, status: m.status, maintenance: m.maintenance,
              pricing: m.pricing, params: m.params }));
            fs.writeFileSync(syncFile, JSON.stringify({ at: syncAt, models: slim }), 'utf8');
          } catch (_) {}
          return true;
        } catch (e) { syncError = String((e && e.message) || e).slice(0, 200); return false; }
        finally { syncInflight = null; }
      })();
    }
    if (!maxWaitMs) return syncByKey.size > 0;
    return Promise.race([syncInflight, sleep(maxWaitMs).then(() => syncByKey.size > 0)]);
  }
  function liveOf(model) {
    if (!model || !model.apiModel) return null;
    return syncByKey.get(String(model.apiModel).toLowerCase() + '|' +
      String(model.apiServer || '').toLowerCase()) || null;
  }
  function enrichModel(model) {
    const live = liveOf(model);
    if (!live) return model;
    const out = { ...model, liveParams: live.params, livePricing: live.pricing, liveStatus: live.status };
    if (live.pricing) {
      if (live.pricing.default_price !== undefined && live.pricing.default_price !== null)
        out.price = Number(live.pricing.default_price);
      if (live.pricing.unit) out.unit = live.pricing.unit;
    }
    out.maintenance = live.maintenance;
    return out;
  }
  function enrichedTools() {
    return TOOLS.map((t) => ({ ...t, models: t.models.map(enrichModel) }));
  }
  function enrichedModel(tool, modelIndex) {
    const { model, modelIndex: i } = findModel(tool, modelIndex);
    return { model: enrichModel(model), modelIndex: i };
  }

  /* Validate fields cua tool; files: [{key,kind,name,mime,dataUrl}] */
  function cleanInput(tool, model, rawParams, rawFiles, opts) {
    rawParams = rawParams && typeof rawParams === 'object' ? rawParams : {};
    const files = Array.isArray(rawFiles) ? rawFiles : [];
    const params = {}; const fileGroups = {};
    for (const f of tool.fields) {
      if (FILE_TYPES.includes(f.type)) {
        const group = files.filter((x) => x && x.key === f.key);
        for (const g of group) {
          if (!g.dataUrl && !(opts && opts.estimateOnly)) throw err('File "' + (g.name || f.label) + '" thiếu dữ liệu.');
          if (g.kind && g.kind !== f.type) throw err(f.label + ': file gửi lên không phải ' + f.type + '.');
        }
        if (f.max && group.length > f.max) throw err(f.label + ': tối đa ' + f.max + ' file, bạn gửi ' + group.length + '.');
        if (f.min && group.length > 0 && group.length < f.min) throw err(f.label + ': cần ít nhất ' + f.min + ' file.');
        if (f.required && group.length < (f.min || 1) && !(opts && opts.estimateOnly))
          throw err('Thiếu ' + f.label.toLowerCase() + ' — thêm file rồi tạo nhé.');
        if (group.length) fileGroups[f.key] = group;
        continue;
      }
      const lp = liveParamOf(model, f.key);
      let v = rawParams[f.key];
      if (v === undefined || v === null || v === '') {
        if (lp && lp.default !== undefined) v = lp.default;
        else if (f.default !== undefined) v = f.default;
        else if (f.required && !(opts && opts.estimateOnly)) throw err('Thiếu ' + f.label.toLowerCase() + '.');
        else continue;
      }
      if (f.type === 'select' || (lp && Array.isArray(lp.options) && lp.options.length)) {
        const opts2 = (lp && lp.options && lp.options.length) ? lp.options : (f.options || []);
        const o = opts2.find((x) => String(x.value) === String(v));
        if (!o) {
          if (opts && opts.estimateOnly) {
            const d = opts2.find((x) => String(x.value) === String(lp && lp.default)) || opts2[0];
            if (d) { params[f.key] = d.value; continue; }
          }
          throw err(f.label + ' "' + v + '" không hợp lệ với model này. Chọn: ' +
            opts2.map((x) => x.label || x.value).join(', ') + '.');
        }
        params[f.key] = o.value;
      } else if (f.type === 'number') {
        const n = f.decimal ? Number(v) : Math.round(Number(v));
        const lo = lp && lp.min !== undefined ? lp.min : f.min;
        const hi = lp && lp.max !== undefined ? lp.max : f.max;
        if (!Number.isFinite(n) || (lo !== undefined && lo !== null && n < lo) || (hi !== undefined && hi !== null && n > hi)) {
          throw err(f.label + ' phải từ ' + lo + ' đến ' + hi + '.');
        }
        params[f.key] = n;
      } else if (f.type === 'toggle') {
        params[f.key] = v === true || v === 'true' || v === 1;
      } else { /* prompt|textarea|text|link */
        const s = String(v).trim();
        if (f.maxLength && s.length > f.maxLength) {
          throw err(f.label + ' dài ' + s.length + ' ký tự, tối đa ' + f.maxLength + ' ký tự.');
        }
        if (f.required && !s) throw err('Thiếu ' + f.label.toLowerCase() + '.');
        if (s) params[f.key] = s;
      }
    }
    return { params, fileGroups };
  }

  /* Dung payload API: chi gui param model biet (neu da doc params), doi ten
     tuong duong khi can; file 1 -> chuoi (tru key _urls), nhieu -> mang. */
  function buildPayload(tool, model, params, fileUrls) {
    const liveNames = (model.liveParams || []).map((x) => x.name).filter(Boolean);
    const known = liveNames.length ? liveNames
      : (Array.isArray(model.params) && model.params.length ? model.params : null);
    const payload = { model: model.apiModel, server: model.apiServer };
    const dropped = [];
    const put = (key, value) => {
      if (!known || known.includes(key)) { payload[key] = value; return true; }
      for (const alt of ALIASES[key] || []) {
        if (known.includes(alt) && payload[alt] === undefined) { payload[alt] = value; return true; }
      }
      dropped.push(key); return false;
    };
    for (const [k, v] of Object.entries(params)) {
      const lp = liveParamOf(model, k);
      const val = lp && typeof lp.default === 'string' && typeof v === 'number' ? String(v) : v;
      put(k, val);
    }
    for (const [k, urls] of Object.entries(fileUrls || {})) {
      const value = urls.length === 1 && !k.endsWith('_urls') ? urls[0] : urls;
      if (!put(k, value) && known) {
        /* Tim param file cung loai chua dung trong params cua model */
        const kind = k.includes('video') ? 'video' : k.includes('audio') ? 'audio' : 'image';
        const target = known.find((p) => p.includes(kind) && payload[p] === undefined);
        if (target) { payload[target] = target.endsWith('_urls') ? urls : urls[0]; dropped.pop(); }
      }
    }
    if (model.extraParams) Object.assign(payload, model.extraParams);
    return { payload, dropped };
  }
  function placeholderUrls(tool, fileGroups) {
    const out = {};
    for (const f of tool.fields) {
      if (!FILE_TYPES.includes(f.type)) continue;
      const count = fileGroups && fileGroups[f.key] ? fileGroups[f.key].length : (f.required ? (f.min || 1) : 0);
      if (count) out[f.key] = Array.from({ length: count }, () => PLACEHOLDER[f.type]);
    }
    return out;
  }

  async function uploadForEstimate(tool, fileGroups) {
    const urls = {}; const uploadedIds = []; let needFileData = false;
    for (const [key, group] of Object.entries(fileGroups || {})) {
      urls[key] = [];
      for (const f of group) {
        const cacheKey = f.fileId || (f.dataUrl
          ? 'hash-' + crypto.createHash('sha256').update(f.dataUrl).digest('hex') : null);
        if (cacheKey && uploadCache.has(cacheKey)) { urls[key].push(uploadCache.get(cacheKey)); continue; }
        if (!f.dataUrl) { needFileData = true; continue; }
        const up = saveUpload('estimate', key, urls[key].length, f);
        const url = await deps.novUpload(up.buf, up.name, up.mime);
        if (cacheKey) uploadCache.set(cacheKey, url);
        if (f.fileId) uploadedIds.push(f.fileId);
        urls[key].push(url);
      }
    }
    return { urls, uploadedIds, needFileData };
  }
  function fileSecsOf(fileGroups) {
    for (const group of Object.values(fileGroups || {}))
      for (const f of group) if (Number(f.durationSec) > 0) return Number(f.durationSec);
    return null;
  }
  async function estimate(tool, model, modelIndex, params, fileGroups, opts) {
    await ensureSync(1500);
    model = enrichModel(model);
    const local = liveCost(model, params, fileSecsOf(fileGroups)) ?? catalogCost(tool, model, params);
    const base = {
      toolId: tool.id, toolName: tool.name, modelIndex, modelName: model.name,
      server: model.server, apiModel: model.apiModel, maintenance: !!model.maintenance,
      apiSupport: tool.apiSupport, webUrl: tool.webUrl, localPrice: local,
      balanceCredit: deps.getNovBalance().balanceCredit,
    };
    if (model.price === 0 || model.unit === 'miễn phí') {
      return { ...base, costCredit: 0, source: 'mien-phi', note: 'Công cụ miễn phí 0 Credit.' };
    }
    if (!model.apiModel) {
      return { ...base, costCredit: local, source: 'kiem-ke-24-12-2026',
        note: 'API Nov chưa trả model này — giá tham khảo, mở web Nov AI để tạo, app không trừ Credit.' };
    }
    const missingFile = (tool.fields || []).some((f) => FILE_TYPES.includes(f.type) && f.required &&
      !(fileGroups && fileGroups[f.key] && fileGroups[f.key].length));
    if (missingFile) {
      return { ...base, costCredit: local, source: model.livePricing ? 'bang-gia-nov' : 'kiem-ke-24-12-2026',
        note: 'Giá theo bảng giá Nov hiện tại; thêm đủ file để lấy estimate thật.' };
    }
    try {
      const { urls, uploadedIds, needFileData } = await uploadForEstimate(tool, fileGroups);
      if (needFileData) return { ...base, costCredit: local, source: 'bang-gia-nov', needFileData: true };
      const { payload, dropped } = buildPayload(tool, model, params, urls);
      const data = await deps.novFetch('/v1/generations/estimate',
        { method: 'POST', json: payload, timeoutMs: (opts && opts.timeoutMs) || 2500 });
      const cost = Number(data && data.cost);
      if (Number.isFinite(cost) && cost >= 0) {
        return { ...base, costCredit: cost, source: 'nov-estimate', droppedParams: dropped,
          uploadedFileIds: uploadedIds, _fileUrls: urls };
      }
      throw new Error('Nov AI không trả giá estimate.');
    } catch (e) {
      if (e && e.code === 'NO_KEY') throw e;
      return { ...base, costCredit: local,
        source: model.livePricing ? 'bang-gia-nov' : 'kiem-ke-24-12-2026',
        estimateError: String((e && e.message) || e).slice(0, 300),
        note: 'Giá theo bảng giá Nov hiện tại; estimate thật chưa lấy được.' };
    }
  }
  async function estimatePayload(job) {
    const data = await deps.novFetch('/v1/generations/estimate',
      { method: 'POST', json: job.payload, timeoutMs: 10000 });
    const cost = Number(data && data.cost);
    if (!Number.isFinite(cost) || cost < 0) throw new Error('Nov AI không trả giá estimate.');
    return { toolId: job.toolId, modelIndex: job.modelIndex, modelName: job.modelName,
      costCredit: cost, localPrice: cost, source: 'nov-estimate',
      balanceCredit: deps.getNovBalance().balanceCredit };
  }

  function saveUpload(jobId, key, idx, f) {
    const m = String(f.dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!m) throw err('File "' + (f.name || key) + '" không hợp lệ.');
    const mime = m[1].toLowerCase();
    const kind = f.kind || (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'audio');
    if (!MIME_OK[kind] || !MIME_OK[kind].test(mime)) throw err('File "' + (f.name || key) + '" định dạng ' + mime + ' chưa hỗ trợ.');
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length) throw err('File "' + (f.name || key) + '" rỗng.');
    if (buf.length > SIZE_MAX[kind]) throw err('File "' + (f.name || key) + '" quá lớn (tối đa ' + Math.round(SIZE_MAX[kind] / 1048576) + 'MB).');
    const ext = mime.includes('png') ? '.png' : mime.includes('webp') ? '.webp' : mime.includes('gif') ? '.gif'
      : mime.includes('quicktime') ? '.mov' : mime.includes('webm') ? '.webm' : mime.includes('matroska') ? '.mkv'
        : mime.startsWith('video/') ? '.mp4' : mime.includes('wav') ? '.wav' : mime.includes('ogg') ? '.ogg'
          : mime.startsWith('audio/') ? '.mp3' : '.jpg';
    const name = 'nov-' + jobId + '-' + key.replace(/[^a-z0-9_]/gi, '') + '-' + idx + ext;
    fs.mkdirSync(deps.uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(deps.uploadsDir, name), buf);
    return { name, buf, mime, kind };
  }

  function outputKind(tool, url, text) {
    if (text) return 'text';
    const u = String(url || '').toLowerCase().split('?')[0];
    if (/\.(png|jpe?g|webp|gif)$/.test(u)) return 'image';
    if (/\.(mp3|wav|ogg|m4a|aac|flac)$/.test(u)) return 'audio';
    if (/\.(mp4|mov|webm|mkv)$/.test(u)) return 'video';
    if (tool.kind === 'image') return 'image';
    if (tool.kind === 'audio' || tool.kind === 'music') return 'audio';
    return 'video';
  }

  async function runJob(jobId) {
    if (running.has(jobId)) return;
    const ctl = { cancelled: false }; running.set(jobId, ctl);
    try {
      let job = read().jobs.find((x) => x.id === jobId);
      if (!job) return;
      const tool = findTool(job.toolId) || { id: job.toolId, name: job.toolName, kind: job.kind };
      if (!job.providerJobId) {
        patchJob(jobId, { status: 'submitting', error: '' });
        const gen = await deps.novFetch('/v1/generations', {
          method: 'POST', idempotencyKey: job.idempotencyKey, json: job.payload,
        });
        const genId = gen && (gen.id || (gen.data && gen.data.id));
        if (!genId) throw new Error('Nov AI không trả mã job. Bấm Thử lại để gửi lại an toàn bằng mã chống trùng cũ.');
        job = patchJob(jobId, {
          providerJobId: String(genId), status: 'processing',
          costCredit: Number(gen.cost) > 0 ? Number(gen.cost) : job.costCredit,
        });
      }
      const started = job.startedAt || Date.now();
      for (;;) {
        if (ctl.cancelled) {
          patchJob(jobId, {
            status: 'cancelled', finishedAt: Date.now(),
            chargeText: 'Đã dừng chờ trong app. Nov AI không có nút hủy qua API nên job có thể vẫn chạy và trừ Credit — kiểm tra ví Nov AI xem đã hoàn chưa.',
            error: 'Huy đã hủy chờ kết quả trong app.',
          });
          return;
        }
        const gen = await deps.novFetch('/v1/generations/' + encodeURIComponent(job.providerJobId));
        const st = String((gen && gen.status) || '').toLowerCase();
        const patch = {
          status: st === 'queued' ? 'queued' : 'processing',
          progress: Number(gen.progress) >= 0 ? Math.min(99, Number(gen.progress)) : (job.progress || 5),
          elapsedSec: Math.round((Date.now() - started) / 1000),
        };
        if (Number(gen.cost) > 0) patch.costCredit = Number(gen.cost);
        job = patchJob(jobId, patch) || job;
        if (st === 'succeeded') {
          const out = (gen.output && typeof gen.output === 'object') ? gen.output : {};
          const files = Array.isArray(out.files) ? out.files : [];
          const url = files[0] && (files[0].url || files[0].download_url);
          const text = out.text || out.prompt || gen.text || (files[0] && files[0].text) || '';
          if (!url && !text) throw new Error('Nov AI báo xong nhưng không có file/text kết quả. Bấm Thử lại để hỏi lại đúng job.');
          const kind = outputKind(tool, url, text && !url ? text : '');
          let saved; let entry = null;
          if (url) {
            const dl = await deps.downloadMediaBuffer(url, kind);
            const ct = String(dl.contentType || ''); const ext = kind === 'image' ? (ct.includes('jpeg') ? '.jpg' : ct.includes('webp') ? '.webp' : '.png') : kind === 'audio' ? (ct.includes('wav') ? '.wav' : '.mp3') : kind === 'text' ? '.txt' : '.mp4';
            saved = deps.saveResultFile(dl.buf, { kind, title: 'nov-' + tool.id, ext });
          } else {
            saved = deps.saveResultFile(Buffer.from(String(text), 'utf8'), { kind: 'text', title: 'nov-' + tool.id, ext: '.txt' });
          }
          const rel = saved.rel.split(path.sep).join('/');
          entry = kind === 'text' ? null : deps.registerMedia({
            id: 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            type: kind, source: 'nov', creator: 'Nov AI · ' + job.toolName,
            creatorId: 'nov-app', origin: 'nov-app', taskId: null,
            prompt: String(job.params.prompt || job.params.text || job.params.tbh_product_name || job.toolName).slice(0, 4000),
            model: job.apiModel, filePath: saved.rel, fileName: path.basename(saved.rel),
            width: null, height: null, codec: null, framingWarning: '',
            duration: Number(job.params.duration) || null,
            aspect: job.params.aspect_ratio || null, status: 'review', createdAt: Date.now(),
            providerJobId: job.providerJobId, productName: job.params.tbh_product_name || '',
            productLink: job.params.product_link || job.params.url || '', trendName: '', trendLink: '', characterName: '',
            parentMediaId: null, rootMediaId: null, version: 1, editInstruction: '', reviewRefs: [],
          });
          patchJob(jobId, {
            status: 'succeeded', progress: 100, finishedAt: Date.now(),
            mediaId: entry && entry.id, filePath: rel, refunded: false,
            outputText: text && !url ? String(text).slice(0, 20000) : (job.outputText || ''),
            chargeText: job.costCredit ? 'Đã trừ ' + job.costCredit + ' Credit Nov AI cho lượt này.' : 'Lượt miễn phí, không trừ Credit.',
            error: '',
          });
          deps.refreshNovBalance().catch(() => {});
          return;
        }
        if (st === 'failed' || st === 'cancelled') {
          patchJob(jobId, {
            status: st, finishedAt: Date.now(), refunded: !!gen.refunded,
            error: 'Nov AI tạo ' + (st === 'cancelled' ? 'bị hủy' : 'thất bại') +
              (gen.error ? ': ' + String(gen.error).slice(0, 400) : '') +
              (gen.error_detail ? ' (' + String(gen.error_detail).slice(0, 300) + ')' : ''),
            chargeText: gen.refunded ? 'Nov AI đã hoàn Credit cho lượt lỗi này.'
              : 'Chưa rõ Nov AI đã hoàn Credit chưa — kiểm tra ví trên nov.ai.vn.',
          });
          deps.refreshNovBalance().catch(() => {});
          return;
        }
        if (Date.now() - started > deps.timeoutMs) {
          patchJob(jobId, {
            status: 'error', finishedAt: Date.now(),
            error: 'Nov AI xử lý quá lâu (>' + Math.round(deps.timeoutMs / 60000) +
              ' phút). Bấm Thử lại để hỏi tiếp đúng job cũ, không tạo/trừ trùng.',
            chargeText: 'Job vẫn có thể đang chạy phía Nov AI — Thử lại chỉ hỏi tiếp, không trừ thêm.',
          });
          return;
        }
        await sleep(Math.max(1000, deps.pollMs));
      }
    } catch (e) {
      patchJob(jobId, {
        status: 'error', finishedAt: Date.now(),
        error: String((e && e.message) || e).slice(0, 600),
        chargeText: 'Chưa rõ đã trừ Credit chưa — bấm Thử lại: app gửi lại đúng mã chống trùng/job cũ nên không trừ trùng.',
      });
    } finally { running.delete(jobId); }
  }

  function confirmGate(body, est, tool, model) {
    const expected = body.expectedCost === undefined ? null : body.expectedCost;
    const match = (expected === null && est.costCredit === null) ||
      (expected !== null && est.costCredit !== null && Number(expected) === Number(est.costCredit));
    if (!body.confirmCost || !match) {
      const costText = est.costCredit === null ? 'chưa rõ giá (kiểm kê chưa liệt kê)' : est.costCredit + ' Credit';
      const { _fileUrls, ...pubEst } = est;
      throw err('Cần xác nhận chi phí: ' + costText + ' Nov AI cho ' + tool.name + ' · ' + model.name + '.', 409, {
        needConfirmCost: true, estimate: pubEst,
      });
    }
  }

  async function createJob(body) {
    const tool = findTool(body && body.toolId);
    if (!tool) throw err('Công cụ Nov AI không hợp lệ.');
    await ensureSync(2000);
    const { model, modelIndex } = enrichedModel(tool, body.modelIndex);
    if (model.maintenance) {
      throw err('Model ' + model.name + ' đang bảo trì theo kiểm kê 24/12/2026 — chọn model khác hoặc mở web Nov AI. Chưa trừ Credit.', 422,
        { webUrl: tool.webUrl, apiSupport: tool.apiSupport });
    }
    if (!model.apiModel) {
      throw err('API Nov chưa trả model ' + model.name + ' trong api-docs nên app chưa tạo được lượt này. Mở web Nov AI để tạo; chưa trừ Credit.', 422,
        { webUrl: tool.webUrl, apiSupport: tool.apiSupport });
    }
    const { params, fileGroups } = cleanInput(tool, model, body.params, body.files);
    const est = await estimate(tool, model, modelIndex, params, fileGroups, { timeoutMs: 10000 });
    confirmGate(body, est, tool, model);
    const id = 'nov-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const fileUrls = {}; const uploadedFiles = {};
    for (const [key, group] of Object.entries(fileGroups)) {
      fileUrls[key] = []; uploadedFiles[key] = [];
      for (let i = 0; i < group.length; i++) {
        const up = saveUpload(id, key, i, group[i]);
        uploadedFiles[key].push(up.name);
        const cachedUrl = (est._fileUrls && est._fileUrls[key] && est._fileUrls[key][i]) ||
          (group[i].fileId && uploadCache.get(group[i].fileId)) ||
          (group[i].dataUrl && uploadCache.get('hash-' +
            crypto.createHash('sha256').update(group[i].dataUrl).digest('hex')));
        fileUrls[key].push(cachedUrl || await deps.novUpload(up.buf, up.name, up.mime));
      }
    }
    const { payload } = buildPayload(tool, model, params, fileUrls);
    const job = {
      id, toolId: tool.id, toolNo: tool.no, toolName: tool.name, kind: tool.kind,
      modelIndex, modelName: model.name, server: model.server, apiModel: model.apiModel,
      params, uploadedFiles, payload, status: 'submitting', progress: 3, providerJobId: null,
      idempotencyKey: 'vpai-nov-' + id, attempt: 1,
      costCredit: est.costCredit, estimateSource: est.source,
      refunded: null, error: '', chargeText: '', mediaId: null, filePath: '', outputText: '',
      createdAt: Date.now(), startedAt: Date.now(), finishedAt: null, elapsedSec: 0,
    };
    const d = read(); d.jobs.unshift(job); write(d);
    runJob(id).catch(() => {});
    return publicJob(job);
  }

  async function retryJob(id, body) {
    const job = read().jobs.find((x) => x.id === id);
    if (!job) throw err('Không thấy job Nov AI này.', 404);
    if (running.has(id) || ['queued', 'processing', 'submitting', 'uploading'].includes(job.status)) return publicJob(job);
    if (job.status === 'succeeded') return publicJob(job);
    if (job.providerJobId && job.status !== 'failed' && job.status !== 'cancelled') {
      patchJob(id, { status: 'processing', error: '', startedAt: Date.now(), finishedAt: null });
      runJob(id).catch(() => {});
      return publicJob(read().jobs.find((x) => x.id === id));
    }
    if (!job.providerJobId && job.payload) {
      patchJob(id, { status: 'submitting', error: '', startedAt: Date.now(), finishedAt: null });
      runJob(id).catch(() => {});
      return publicJob(read().jobs.find((x) => x.id === id));
    }
    /* Job da failed/cancelled phia Nov: luot moi ton Credit -> xac nhan lai */
    const tool = findTool(job.toolId);
    if (!tool) throw err('Công cụ của job này không còn trong catalog.', 422);
    await ensureSync(2000);
    const { model, modelIndex } = enrichedModel(tool, job.modelIndex);
    if (model.maintenance || !model.apiModel) {
      throw err('Model ' + model.name + ' hiện ' + (model.maintenance ? 'đang bảo trì' : 'chưa có API') + ' — chưa tạo lại, không trừ Credit.', 422, { webUrl: tool.webUrl });
    }
    const est = job.payload ? await estimatePayload(job)
      : await estimate(tool, model, modelIndex, job.params, null, { timeoutMs: 10000 });
    confirmGate(body || {}, est, tool, model);
    patchJob(id, {
      status: 'submitting', error: '', providerJobId: null,
      idempotencyKey: 'vpai-nov-' + id + '-a' + ((job.attempt || 1) + 1),
      attempt: (job.attempt || 1) + 1, costCredit: est.costCredit, estimateSource: est.source,
      startedAt: Date.now(), finishedAt: null, progress: 3, refunded: null, chargeText: '',
    });
    runJob(id).catch(() => {});
    return publicJob(read().jobs.find((x) => x.id === id));
  }

  async function state() {
    await ensureSync(2500);
    const bal = deps.getNovBalance();
    return {
      ok: true, version: '2.0.38', groups: GROUPS, tools: enrichedTools(), grokUnlimited: GROK_UNLIMITED,
      syncAt, syncError,
      balanceCredit: bal.balanceCredit, balanceAt: bal.balanceAt, balanceError: bal.balanceError || '',
      hasKey: !!bal.hasKey, jobs: read().jobs.map(publicJob), catalogNote: CATALOG_NOTE,
    };
  }

  async function handle(req, res, pathname, sendJson, readJsonBody) {
    const fail = (e) => sendJson(res, e.httpStatus || 500, {
      error: String((e && e.message) || e), needConfirmCost: !!e.needConfirmCost,
      estimate: e.estimate || null, webUrl: e.webUrl || null, apiSupport: e.apiSupport || null,
    });
    try {
      if (pathname === '/api/nov-app/state' && req.method === 'GET') { sendJson(res, 200, await state()); return true; }
      if (pathname === '/api/nov-app/fetch-link' && req.method === 'POST') {
        const body = await new Promise((resolve) => readJsonBody(req, res, 65536, resolve));
        try { sendJson(res, 200, await fetchProductLink(body && body.link)); }
        catch (e) { sendJson(res, e.httpStatus || 422, { ok: false, error: e.message }); }
        return true;
      }
      if (pathname === '/api/nov-app/balance' && req.method === 'POST') {
        readJsonBody(req, res, 64 * 1024, async () => {
          try {
            const out = await deps.refreshNovBalance();
            sendJson(res, 200, { ...(await state()), balanceOk: !out || out.ok !== false });
          } catch (e) { fail(e); }
        });
        return true;
      }
      if (pathname === '/api/nov-app/estimate' && req.method === 'POST') {
        readJsonBody(req, res, 2 * 1024 * 1024, async (body) => {
          try {
            const tool = findTool(body && body.toolId);
            if (!tool) return sendJson(res, 400, { error: 'Công cụ Nov AI không hợp lệ.' });
            const { model, modelIndex } = enrichedModel(tool, body.modelIndex);
            const { params, fileGroups } = cleanInput(tool, model, body.params, body.files, { estimateOnly: true });
            const est = await estimate(tool, model, modelIndex, params, fileGroups);
            const { _fileUrls, ...pubEst } = est;
            sendJson(res, 200, { ok: true, ...pubEst });
          } catch (e) { fail(e); }
        });
        return true;
      }
      if (pathname === '/api/nov-app/create' && req.method === 'POST') {
        readJsonBody(req, res, 80 * 1024 * 1024, async (body) => {
          try { sendJson(res, 200, { ok: true, job: await createJob(body || {}) }); }
          catch (e) { fail(e); }
        });
        return true;
      }
      const m = pathname.match(/^\/api\/nov-app\/jobs\/([^/]+)\/(retry|cancel)$/);
      if (m && req.method === 'POST') {
        readJsonBody(req, res, 1024 * 1024, async (body) => {
          try {
            if (m[2] === 'cancel') {
              const ctl = running.get(m[1]);
              if (ctl) ctl.cancelled = true;
              else if (read().jobs.some((x) => x.id === m[1])) {
                patchJob(m[1], {
                  status: 'cancelled', finishedAt: Date.now(), error: 'Huy đã hủy job trong app.',
                  chargeText: 'Đã hủy trong app — kiểm tra ví Nov AI xem Credit đã hoàn chưa.',
                });
              } else return sendJson(res, 404, { error: 'Không thấy job Nov AI này.' });
              return sendJson(res, 200, { ok: true, jobs: read().jobs.map(publicJob) });
            }
            sendJson(res, 200, { ok: true, job: await retryJob(m[1], body || {}) });
          } catch (e) { fail(e); }
        });
        return true;
      }
      return false;
    } catch (e) { fail(e); return true; }
  }

  /* Mo lai app: job dang chay phia Nov thi hoi tiep dung job cu */
  for (const j of read().jobs) {
    if (['queued', 'processing', 'submitting'].includes(j.status) && (j.providerJobId || j.payload)) {
      runJob(j.id).catch(() => {});
    }
  }
  return { handle, state, TOOLS, _runJob: runJob, _catalogCost: catalogCost };
}
module.exports = { createNovApp, catalogCost };
