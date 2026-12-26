'use strict';
/* v2.0.33 Catalog app Nov AI — 74 cong cu dung thu tu kiem ke 24/12/2026
   (nov-survey/kiem-ke-nov-ai-2026-12-24.md) + map apiModel/apiServer/params
   doc tu https://nov.ai.vn/api-docs ngay 25/12/2026.
   Nguyen tac khong bia: model con kiem ke chua liet ke ten/gia -> placeholder
   price=null, apiModel=null; model khong tim thay trong api-docs -> apiModel=null
   va apiSupport ghi ro, backend chan tao (422) khong tru Credit.
   Gia trong catalog la gia kiem ke 24/12/2026 (fallback); estimate that cua
   Nov AI luon duoc uu tien khi co apiModel. */

const GROUPS = [
  { id: 'tao-anh', name: 'Tạo ảnh', count: 14 },
  { id: 'chinh-sua-anh', name: 'Chỉnh sửa ảnh', count: 6 },
  { id: 'tao-video', name: 'Tạo video', count: 26 },
  { id: 'chinh-sua-video', name: 'Chỉnh sửa Video', count: 3 },
  { id: 'motion', name: 'Motion', count: 2 },
  { id: 'giong-noi', name: 'Giọng nói', count: 5 },
  { id: 'am-nhac', name: 'Âm nhạc', count: 4 },
  { id: 'ban-hang', name: 'Bán hàng', count: 10 },
  { id: 'cong-cu', name: 'Công cụ', count: 4 },
];
const GROK_UNLIMITED = {
  name: 'Grok vô hạn', priceVnd: 69999, priceLabel: '69.999đ / 24 giờ', hot: true,
  note: 'Gói Grok vô hạn hiện trong hộp Đổi model của Grok Image/Grok Video trên web Nov AI (HOT). Mở web Nov AI để mua, app không tự mua gói.',
  webUrl: 'https://nov.ai.vn',
};
const CATALOG_NOTE = '74 công cụ theo menu Nov AI kiểm kê 24/12/2026, giá Credit theo kiểm kê + api-docs Nov. Model nào API Nov chưa trả app ghi rõ mở web Nov, không trừ Credit. Phần Bán hàng nằm ngay trong app Nov AI này (app Tạo video bán hàng riêng đã xóa ở v2.0.33).';

/* ---------- helpers ---------- */
function M(server, name, price, unit, o) {
  o = o || {};
  return {
    server: server || null, name, price: price === undefined ? null : price,
    unit: unit || 'lượt', maintenance: !!o.maint, isNew: !!o.isNew, hot: !!o.hot,
    apiModel: o.api || null,
    apiServer: o.api ? (o.apiServer || String(server || '').toLowerCase() || null) : null,
    params: o.params || [], extraParams: o.extra || undefined, note: o.note || '', desc: o.desc || '',
  };
}
function fill(models, count, label) {
  const out = models.slice();
  while (out.length < count) {
    out.push(M(null, 'Model con ' + (out.length + 1) + ' — kiểm kê chưa liệt kê tên/giá' +
      (label ? ' (' + label + ')' : '') + ', đối chiếu bảng giá/API trên web Nov', null, 'lượt',
      { note: 'Placeholder trung thực: kiểm kê 24/12/2026 chỉ ghi tổng số model, chưa mở liệt kê model này.' }));
  }
  return out.slice(0, count);
}
const opt = (arr) => arr.map((v) => (typeof v === 'object' ? v : { value: v, label: String(v) }));
const P = (maxLength, label) => ({ key: 'prompt', label: label || 'Mô tả (prompt)', type: 'prompt', required: true, maxLength: maxLength || undefined });
const Popt = (maxLength, label) => ({ key: 'prompt', label: label || 'Mô tả (prompt, không bắt buộc)', type: 'prompt', maxLength: maxLength || undefined });
const IMG = (key, label, max, required) => ({ key: key || 'image_urls', label: label || 'Ảnh tham chiếu', type: 'image', max: max || 1, required: !!required });
const VID = (key, label, max, required) => ({ key: key || 'video_urls', label: label || 'Video tham chiếu', type: 'video', max: max || 1, required: !!required });
const AUD = (key, label, max, required) => ({ key: key || 'audio_urls', label: label || 'Âm thanh tham chiếu', type: 'audio', max: max || 1, required: !!required });
const AR = (def, arr) => ({ key: 'aspect_ratio', label: 'Tỉ lệ khung hình', type: 'select', required: true, default: def, options: opt(arr || ['1:1', '9:16', '16:9', '3:4', '4:3', '3:2', '2:3', '21:9']) });
const RES = (def, arr) => ({ key: 'resolution', label: 'Độ phân giải', type: 'select', required: true, default: def, options: opt(arr) });
const DUR = (min, max, def) => ({ key: 'duration', label: 'Thời lượng (giây)', type: 'number', required: true, min, max, default: def });
const N = (max, def) => ({ key: 'n', label: 'Số lượng', type: 'number', required: true, min: 1, max: max || 4, default: def || 1 });
const QUALITY = { key: 'quality', label: 'Chất lượng', type: 'select', default: 'Vừa', options: opt(['Thấp', 'Vừa', 'Cao', 'Tự động']) };
const IMG_STD = 'prompt,image_urls,aspect_ratio'.split(',');
const VID_STD = 'prompt,image_urls,video_urls,audio_urls,aspect_ratio,resolution,duration'.split(',');

/* v2.0.33 (Huy bao 25/12/2026): thoi gian toi da tung model.
   Uu tien so ghi rieng cho model (ten/mo ta rieng/ghi chu), sau do o
   Thoi luong cua form, mo ta cong cu, nhan o video mau. Khong co so
   that thi de null, giao dien ghi ro Nov chua ghi, khong bia. */
function secFromText(s, bare) {
  if (!s) return null;
  s = String(s);
  let m = s.match(/(\d+(?:[.,]\d+)?)\s*[\u2013\u2014-]\s*(\d+(?:[.,]\d+)?)\s*(?:s|giây)\b/i);
  if (m) return parseFloat(m[2].replace(',', '.'));
  m = s.match(/tối đa\s*(\d+(?:[.,]\d+)?)\s*(?:s|giây)/i);
  if (m) return parseFloat(m[1].replace(',', '.'));
  m = s.match(/tới\s*(\d+(?:[.,]\d+)?)\s*(?:s|giây)/i);
  if (m) return parseFloat(m[1].replace(',', '.'));
  if (!bare) return null;
  m = s.match(/(\d+(?:[.,]\d+)?)\s*s\b/);
  if (m) return parseFloat(m[1].replace(',', '.'));
  m = s.match(/(\d+(?:[.,]\d+)?)\s*giây\b/);
  if (m) return parseFloat(m[1].replace(',', '.'));
  return null;
}
function maxSecondsOf(m, desc, fields) {
  const own = secFromText(m.name, true) ?? secFromText(m.desc) ?? secFromText(m.note);
  if (own) return own;
  const dur = (fields || []).find((f) => /duration/.test(f.key) && f.max);
  if (dur) return Number(dur.max);
  const toolSec = secFromText(desc);
  if (toolSec) return toolSec;
  const vid = (fields || []).find((f) => f.type === 'video' && /tối đa\s*\d+\s*giây/.test(f.label || ''));
  if (vid) return secFromText(vid.label);
  return null;
}
function T(no, id, group, name, desc, kind, webPath, modelCount, defaultModelIndex, models, fields, apiSupport, note) {
  const filled = fill(models, modelCount);
  for (const m of filled) m.maxSeconds = maxSecondsOf(m, desc, fields);
  const need = (fields || []).filter((f) => f.required).map((f) => f.label.replace(/ \*$/, '')).join(' + ');
  for (const m of filled) {
    if (!m.desc) m.desc = desc + (need ? ' Cần: ' + need + '.' : '') +
      (m.note && !/api-docs|kiểm kê|placeholder/i.test(m.note) ? ' ' + m.note : '');
  }
  return {
    no, id, group, name, desc, kind,
    webUrl: webPath ? 'https://nov.ai.vn' + webPath : null,
    modelCount, defaultModelIndex, models: filled, fields,
    apiSupport: apiSupport || (models[defaultModelIndex] && models[defaultModelIndex].apiModel
      ? 'api' : 'chua-co-api: model mặc định chưa tìm thấy trong api-docs, mở web Nov AI để tạo'),
    note: note || '',
  };
}
const salesFields = (extra) => [
  { key: 'product_link', label: 'Dán link TikTok / Shopee (không bắt buộc)', type: 'link', maxLength: 500, hint: 'Dán link để lấy tên + ảnh sản phẩm như web Nov' },
  IMG('image_url', 'Ảnh sản phẩm', 1, true),
  { key: 'tbh_product_name', label: 'Tên sản phẩm', type: 'text', required: true, maxLength: 300 },
  { key: 'tbh_product_desc', label: 'Mô tả sản phẩm (không bắt buộc)', type: 'textarea', maxLength: 1500 },
  { key: 'tbh_custom_dialogue', label: 'Lời thoại (không bắt buộc)', type: 'textarea', maxLength: 900, hint: 'Giới hạn thoại theo form Nov khoảng 560–900 ký tự tùy công cụ' },
  RES('720p', ['720p', '1080p', '2k-upscale', '4k-upscale']),
  AR('9:16', ['9:16', '16:9', '1:1']), N(4),
  ...(extra || []),
];
const GENDER = { key: 'tbh_gender', label: 'Nhân vật review', type: 'select', default: 'Nữ', options: opt(['Nữ', 'Nam']) };
const AGE = { key: 'tbh_age', label: 'Tuổi nhân vật', type: 'number', min: 16, max: 70, default: 25 };
const ACCENT = { key: 'tbh_accent', label: 'Giọng nói', type: 'select', default: 'south', options: [{ value: 'north', label: 'Giọng Bắc' }, { value: 'south', label: 'Giọng Nam' }] };
const CONTEXT = { key: 'tbh_context', label: 'Bối cảnh', type: 'select', default: 'Trong nhà', options: opt(['Trong nhà', 'Ngoài trời', 'Ngoài chợ', 'Quán cà phê', 'Bàn làm việc', 'Trang trí nhà']) };
const DISPLAY = { key: 'tbh_display_mode', label: 'Cách bày sản phẩm', type: 'select', default: 'hold', options: [{ value: 'hold', label: 'Cầm lên tay' }, { value: 'wear', label: 'Mặc/dùng thử' }, { value: 'wall', label: 'Treo/gắn tường' }, { value: 'pov', label: 'Góc nhìn người dùng (POV)' }] };
const SALES_PARAMS = 'image_url,image2_url,character_image_url,tbh_outfit,scene_image_url,tbh_product_name,resolution,tbh_gender,tbh_age,tbh_display_mode,tbh_display_custom,tbh_context,tbh_context_text,tbh_style,tbh_audio,tbh_accent,tbh_shot_type,tbh_product_desc,tbh_custom_dialogue'.split(',');
const HAND_PARAMS = 'image_url,tbh_product_name,tbh_gender,tbh_accent,tbh_product_desc,tbh_custom_dialogue,resolution'.split(',');
const HAND_VOICE_PARAMS = 'image_url,tbh_product_name,tbh_voice,tbh_product_desc,tbh_custom_dialogue,resolution'.split(',');
/* 8 model chung hop Doi cua ban hang 63-70 (kiem ke 23:42) */
const SALES8 = [
  M('SV26', 'SV26 Video review sản phẩm tối đa 30s', 450, 'video', { api: 'video-review-h3', params: [...SALES_PARAMS, 'duration', 'tbh_ref_voice_url'], note: 'Giá 720p theo kiểm kê; api-docs: 720p 450, 1080p 550, 2K 685–955, 4K 820–1.360 tùy độ dài.' }),
  M('SV26', 'SV26 Quần áo mặc thử 20–30s', 660, 'video', { api: 'handheld-long-mac', params: HAND_PARAMS, isNew: true, note: 'Kiểm kê ghi 720p 660 / 1080p 1.980; api-docs ghi 720p và 1080p cùng 660 — estimate thật quyết định.' }),
  M('SV26', 'SV26 Ngoài chợ cầm tay 20–30s', 932, 'video', { api: 'handheld-long-cho', params: HAND_VOICE_PARAMS, isNew: true }),
  M('SV26', 'SV26 Đồ nhỏ cận tay 20–30s', 962, 'video', { api: 'handheld-long-cantay', params: HAND_VOICE_PARAMS, isNew: true }),
  M('SV26', 'SV26 Đồ trang trí nhà 20–30s', 1016, 'video', { api: 'handheld-long-decor', params: HAND_PARAMS, isNew: true }),
  M('SV26', 'SV26 Đồ bàn làm việc 20–30s', 1018, 'video', { api: 'handheld-long-ban', params: HAND_PARAMS, isNew: true }),
  M('SV26', 'SV26 Khui hộp 20–30s', 1084, 'video', { api: 'handheld-long-khui', params: HAND_PARAMS, isNew: true }),
  M('SV26', 'SV26 Đồ ăn vặt cận tay 25–30s', 1350, 'video', { api: 'handheld-snack', params: HAND_VOICE_PARAMS, isNew: true }),
];

const TOOLS = [
  /* ===== Tao anh 1-14 ===== */
  T(1, 'grok-image', 'tao-anh', 'Grok Image', 'Tạo ảnh Grok Imagine, ảnh tham chiếu tùy chọn.', 'image', '/tools/grok-imagine-image-7fd3', 5, 0, [
    M('SV54', 'SV54 Grok Imagine 2.0', 41, 'ảnh', { api: 'grok-imagine-2.0', params: [...IMG_STD, 'resolution'], isNew: true, note: 'api-docs: 1K 41, 2K 81 Credit/ảnh.' }),
    M('SV9', 'SV9 Grok Image', 49, 'ảnh'), M('SV22', 'SV22 Grok Image', 49, 'ảnh'),
    M('SV55', 'SV55 Grok Image 2.2', 61, 'ảnh', { api: 'grok-image-2.2', params: [...IMG_STD, 'resolution', 'quality'], isNew: true }),
    M('SV53', 'SV53 Grok Image', 67, 'ảnh'),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 5)', 5), AR('1:1'), N(4), RES('1K', ['1K', '2K'])]),
  T(2, 'kling-o1-image', 'tao-anh', 'SV21 Kling O1 Image', 'Tạo ảnh Kling O1 (đang bảo trì theo kiểm kê).', 'image', '/tools/kling-o1-image', 1, 0, [
    M('SV21', 'SV21 Kling O1 Image', 600, 'ảnh', { api: 'kling-o1-image', params: ['prompt', 'p_aspect_ratio', 'p_image_reference_urls', 'p_resolution'], maint: true, note: 'api-docs: 1k 600, 2k 840 Credit.' }),
  ], [P(2500), IMG('p_image_reference_urls', 'Ảnh tham chiếu (tối đa 10)', 10),
    { key: 'p_aspect_ratio', label: 'Tỉ lệ khung hình', type: 'select', default: '1:1', options: opt(['1:1', '9:16', '16:9', '3:4', '4:3']) },
    { key: 'p_resolution', label: 'Độ phân giải', type: 'select', default: '1k', options: opt(['1k', '2k']) }, N(4)]),
  T(3, 'seedream-image', 'tao-anh', 'Seedream Image', 'Tạo ảnh Seedream 5.0/5.5 nhiều kênh.', 'image', '/tools/tao-anh-ai-seedream-5-0', 17, 0, [
    M('SV1', 'SV1 Seedream 5.0', 195, 'ảnh', { api: 'seedream-5.0', params: ['prompt', 'reference_image_urls', 'aspect_ratio'] }),
    M('SV1', 'SV1 Seedream 5.0 (kênh 2)', 195, 'ảnh', { api: 'seedream-5.0', params: ['prompt', 'reference_image_urls', 'aspect_ratio'], note: 'Kiểm kê ghi SV1 5.0 ×3 cùng giá; api-docs chỉ có một mã seedream-5.0 sv1.' }),
    M('SV1', 'SV1 Seedream 5.0 (kênh 3)', 195, 'ảnh', { api: 'seedream-5.0', params: ['prompt', 'reference_image_urls', 'aspect_ratio'] }),
    M('SV1', 'SV1 Seedream Thay đồ', 195, 'ảnh', { api: 'seedream-5.0/edit', params: ['image_url', 'garment_url', 'outfit_part', 'background', 'prompt', 'aspect_ratio'] }),
    M('SV21', 'SV21 Seedream 5.0 Lite', 450, 'ảnh', { api: 'seedream-5.0-lite', params: ['prompt', 'p_aspect_ratio', 'p_image_reference_urls', 'p_quality'] }),
    M('SV63', 'SV63 Seedream 5.5', 498, 'ảnh', { api: 'seedream-55', params: [...IMG_STD, 'resolution'], isNew: true }),
    M('SV48', 'SV48 Seedream 5.5', 514, 'ảnh', { api: 'seedream-5.5', params: IMG_STD }),
    M('SV39', 'SV39 Seedream 5.5 Flash', 533, 'ảnh', { api: 'seedream-5.0-flash', params: [...IMG_STD, 'n'], isNew: true, note: 'Tên api-docs là seedream-5.0-flash, giá 533 khớp kiểm kê.' }),
    M('SV39', 'SV39 Seedream 5.5 Lite', 533, 'ảnh', { isNew: true }),
    M('SV63', 'SV63 Seedream 5.5 quốc tế', 438, 'ảnh', { api: 'seedream-55-qt', params: ['prompt', 'image_urls', 'resolution'], isNew: true }),
    M('SV56', 'SV56 Seedream 5.5', 602, 'ảnh', { api: 'seedream-5.5-8-anh', params: [...IMG_STD, 'resolution'], isNew: true, maint: true }),
    M('SV63', 'SV63 Seedream 5.5 Pro chính hãng', 1149, 'ảnh', { api: 'seedream-50-pro-goc', params: [...IMG_STD, 'resolution'], isNew: true }),
    M('SV60', 'SV60 Seedream nền trong suốt', 1258, 'ảnh', { isNew: true }),
    M('SV39', 'SV39 Seedream 5.5 Pro', 1481, 'ảnh', { api: 'seedream-5.0-pro', params: [...IMG_STD, 'n'], note: 'api-docs tên seedream-5.0-pro, giá 1.481 khớp kiểm kê.' }),
    M('SV39', 'SV39 Seedream 5.5', 1481, 'ảnh', { maint: true }),
    M('SV39', 'SV39 Seedream 5.5 Special', 1563, 'ảnh', { api: 'seedream-5.5-special', params: [...IMG_STD, 'n'] }),
    M('SV63', 'SV63 Seedream 5.5 Pro', 3144, 'ảnh', { api: 'seedream-50-pro', params: [...IMG_STD, 'resolution'], isNew: true }),
  ], [P(0), IMG('reference_image_urls', 'Ảnh tham chiếu (tối đa 4)', 4), AR('1:1'), RES('2K', ['1K', '2K', '4K']), N(4)]),
  T(4, 'gemini-image-4k', 'tao-anh', 'SV3 Gemini Image 4K Siêu rẻ', 'Nano Banana 2.1/Pro/Lite tới 4K.', 'image', '/tools/tao-anh-da-model-nano-banana-2-1-4k', 3, 1, [
    M('SV3', 'SV3 Nano Banana Pro', 195, 'ảnh', { maint: true }),
    M('SV3', 'SV3 Nano Banana 2.1', 195, 'ảnh'),
    M('SV3', 'SV3 Nano Banana 2 Lite', 195, 'ảnh'),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 12 tùy model)', 12), AR('9:16'), RES('2K', ['1K', '2K', '4K']), N(1),
    { key: 'remove_logo', label: 'Xoá logo', type: 'toggle', default: false }],
  'chua-co-api: 3 model SV3 giá 195 không tìm thấy mã tương ứng trong api-docs, mở web Nov AI để tạo (Check prompt miễn phí trên web)'),
  T(5, 'gemini-image', 'tao-anh', 'Gemini Image', 'Tạo ảnh Gemini 2K, không ô ảnh tham chiếu.', 'image', '/tools/tao-anh-ai-gemini-image-2k', 8, 0, [
    M('SV7', 'SV7 Gemini Image 2K', 81, 'ảnh', { api: 'gemini-image', params: ['prompt', 'size', 'n'] }),
    M('SV7', 'SV7 Nano Banana 2 2K', 81, 'ảnh', { api: 'nano-banana-2', params: ['prompt', 'size', 'n'] }),
    M('SV7', 'SV7 Nano Banana Pro 2K', 81, 'ảnh', { api: 'nano-banana-pro', params: ['prompt', 'size', 'n'] }),
    M('SV7', 'SV7 Gemini Image 2K (kênh 4)', 81, 'ảnh'),
    M('SV57', 'SV57 Gemini Flash', 493, 'ảnh', { api: 'gemini-3.1-flash-image-preview', params: IMG_STD, maint: true, isNew: true }),
    M('SV57', 'SV57 Gemini Flash Preview', 493, 'ảnh', { maint: true, isNew: true }),
    M('SV57', 'SV57 Gemini Pro', 711, 'ảnh', { api: 'gemini-3-pro-image-preview', params: IMG_STD, maint: true, isNew: true }),
    M('SV57', 'SV57 Gemini Pro Preview', 711, 'ảnh', { maint: true, isNew: true }),
  ], [P(0), { key: 'size', label: 'Tỉ lệ khung hình', type: 'select', default: '1:1', options: opt(['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9']) },
    RES('2K', ['2K']), N(1)]),
  T(6, 'nano-banana-image', 'tao-anh', 'Nano Banana Image', 'Tạo/sửa ảnh Nano Banana 2 Lite và các kênh.', 'image', '/tools/nano-banana-2-lite-4b03', 6, 0, [
    M('SV59', 'SV59 Nano Banana 2 Lite', 68, 'ảnh', { api: 'nano-banana-2-lite', params: IMG_STD, isNew: true }),
    M('SV59', 'SV59 Nano Banana 2 Pro', 68, 'ảnh', { maint: true, isNew: true }),
    M('SV7', 'SV7 Nano Banana 2.1 2K', 81, 'ảnh', { api: 'nano-banana-2.1/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV49', 'SV49 Nano Banana 2', 192, 'ảnh', { api: 'nano-banana-2.7', params: IMG_STD, note: 'api-docs mã nano-banana-2.7 sv49 giá 192 khớp kiểm kê.' }),
    M('SV49', 'SV49 Nano Banana 2.1', 192, 'ảnh'),
    M('SV56', 'SV56 Nano Banana 2', 411, 'ảnh', { api: 'nano-banana-2.5-anh', params: [...IMG_STD, 'resolution'], isNew: true }),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 5)', 5), AR('1:1'), N(4)]),
  T(7, 'nano-banana-3', 'tao-anh', 'Nano Banana 3', 'Tạo/sửa/ghép ảnh Nano Banana 3.', 'image', '/tools/nano-banana-3-ee08', 8, 0, [
    M('SV59', 'SV59 Nano Banana 3', 68, 'ảnh', { api: 'nano-banana-3', params: IMG_STD, isNew: true }),
    M('SV7', 'SV7 Nano Banana 3 Edit 2K', 81, 'ảnh', { api: 'nano-banana-3/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 Nano Banana 3 (kênh 2)', 81, 'ảnh'),
    M('SV15', 'SV15 Google Flow Banana', 135, 'ảnh', { api: 'google-flow-banana', params: ['prompt', 'reference_image_urls', 'aspect_ratio'], isNew: true }),
    M('SV49', 'SV49 Nano Banana 3', 247, 'ảnh', { api: 'nano-banana-3.6', params: IMG_STD }),
    M('SV63', 'SV63 Nano Banana 3', 657, 'ảnh', { api: 'nano-banana-3-10', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio', 'thinking', 'background'], isNew: true }),
    M('SV14', 'SV14 Nano Banana 3', 955, 'ảnh', { api: 'nano-banana-3.2', params: ['image_urls', 'prompt', 'aspect_ratio', 'resolution'] }),
    M('SV39', 'SV39 Nano Banana 3', 1421, 'ảnh', { api: 'nano-banana-3.4', params: [...IMG_STD, 'n'] }),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 5)', 5), AR('1:1'), N(4)]),
  T(8, 'muse-image', 'tao-anh', 'Muse Image', 'Tạo/sửa ảnh Muse Image 2.', 'image', '/tools/muse-image-2-9ddb', 7, 0, [
    M('SV58', 'SV58 Muse Image 2', 34, 'ảnh', { api: 'muse-image', params: IMG_STD, isNew: true, note: 'api-docs: model muse-image sv58, route_id muse-image-5.' }),
    M('SV59', 'SV59 Muse Image', 68, 'ảnh', { isNew: true }),
    M('SV51', 'SV51 Muse Image', 69, 'ảnh'),
    M('SV62', 'SV62 Muse Image trọn gói', 120, 'ảnh', { isNew: true }),
    M('SV15', 'SV15 Muse Image', 135, 'ảnh', { maint: true, isNew: true }),
    M('SV47', 'SV47 Muse Image', 154, 'ảnh'),
    M('SV18', 'SV18 Muse Image 2', 247, 'ảnh', { api: 'muse-image-2', params: [...IMG_STD, 'n'], isNew: true }),
  ], [P(20000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 10)', 10), AR('1:1'), N(4)]),
  T(9, 'gpt-image', 'tao-anh', 'GPT Image', 'Tạo/sửa/ghép ảnh GPT Image 2.6 1K và nhiều kênh.', 'image', '/tools/gpt-image-2-6-1k-984c', 22, 0, [
    M('SV54', 'SV54 GPT Image 2.6 1K', 10, 'ảnh', { api: 'gpt-image-1k', params: [...IMG_STD, 'quality'], isNew: true, note: 'Giá theo chất lượng: Thấp 10, Vừa 33, Cao/Tự động 127 (chi phí form kiểm kê 33).' }),
    M('SV49', 'SV49 GPT Image 2.3', 44, 'ảnh', { api: 'gpt-image-2.3', params: IMG_STD }),
    M('SV49', 'SV49 GPT Image 2.5 Flare', 44, 'ảnh', { api: 'gpt-image-2.5-flare', params: IMG_STD }),
    M('SV49', 'SV49 GPT Image 2.5 Sunburst', 44, 'ảnh', { api: 'gpt-image-2.5-sunburst', params: IMG_STD }),
    M('SV48', 'SV48 GPT Image 2.5', 55, 'ảnh', { api: 'gpt-image-2.5', params: IMG_STD }),
    M('SV48', 'SV48 GPT Image 2.6', 55, 'ảnh', { api: 'gpt-image-2.6', params: IMG_STD }),
    M('SV48', 'SV48 GPT Image 2.6 Flare', 55, 'ảnh', { api: 'gpt-image-2.6-flare', params: IMG_STD }),
    M('SV48', 'SV48 GPT Image 2.6 Sunburst', 55, 'ảnh', { api: 'gpt-image-2.6-sunburst', params: IMG_STD }),
    M('SV49', 'SV49 GPT Image', 55, 'ảnh'),
    M('SV3', 'SV3 GPT Image 2 Pro 1K', 65, 'ảnh', { api: 'gpt-image-2-pro', params: ['prompt', 'reference_image_urls', 'aspect_ratio', 'n'] }),
    M('SV3', 'SV3 GPT Image 2.5 Pro 1K', 65, 'ảnh', { api: 'gpt-image-2.5-pro', params: ['prompt', 'reference_image_urls', 'aspect_ratio', 'n'] }),
    M('SV3', 'SV3 GPT Image 2.6 Pro 1K', 65, 'ảnh', { api: 'gpt-image-2.6-pro', params: ['prompt', 'reference_image_urls', 'aspect_ratio', 'n'] }),
    M('SV3', 'SV3 GPT Image (kênh 4)', 65, 'ảnh'), M('SV3', 'SV3 GPT Image (kênh 5)', 65, 'ảnh'),
    M('SV3', 'SV3 GPT Image (kênh 6)', 65, 'ảnh'), M('SV3', 'SV3 GPT Image (kênh 7)', 65, 'ảnh'),
    M('SV49', 'SV49 GPT Image Kênh 2', 66, 'ảnh', { api: 'gpt-image-2.5-kenh', params: IMG_STD }),
    M('SV7', 'SV7 GPT Image 2', 81, 'ảnh', { api: 'gpt-image-2', params: ['prompt', 'size', 'n'] }),
    M('SV7', 'SV7 GPT Image (kênh 2)', 81, 'ảnh'), M('SV7', 'SV7 GPT Image (kênh 3)', 81, 'ảnh'),
    M('SV7', 'SV7 GPT Image (kênh 4)', 81, 'ảnh'), M('SV7', 'SV7 GPT Image (kênh 5)', 81, 'ảnh'),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 5)', 5), AR('1:1', ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4']), N(4), QUALITY]),
  T(10, 'gpt-image-4k', 'tao-anh', 'GPT Image 4K Siêu rẻ', 'GPT Image 4K giá rẻ.', 'image', '/tools/gpt-image-2-5-sunburst-7114', 2, 1, [
    M('SV48', 'SV48 GPT Image 2.5 Sunburst', 55, 'ảnh', { note: 'api-docs không có mã Sunburst sv48 giá 55 khớp tên này (sv48 là 2.6 Sunburst ở công cụ 9).' }),
    M('SV54', 'SV54 GPT Image 2.6 4K', 67, 'ảnh', { api: 'gpt-image-4k', params: [...IMG_STD, 'quality'], isNew: true, note: 'Giá theo chất lượng: Thấp 67, Vừa 254, Cao/Tự động 1.001.' }),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 9)', 9), AR('1:1'), N(4), QUALITY],
  'api', 'Form kiểm kê ghi SV48/SV49 55; hộp Đổi ghi SV48 + SV54 4K 67 — mặc định chọn SV54 có API thật.'),
  T(11, 'tao-anh-da-model', 'tao-anh', 'Tạo ảnh đa model', 'Z Image và Tạo KOL trước gương.', 'image', '/tools/z-image', 2, 0, [
    M('SV21', 'SV21 Z Image', 120, 'ảnh', { api: 'z-image', params: ['prompt', 'p_aspect_ratio'] }),
    M('SV1', 'SV1 Tạo KOL trước gương', 390, 'ảnh', { api: 'mirror-kol', params: ['mk_gender', 'mk_gender_text', 'mk_age', 'mk_age_text', 'mk_hair', 'mk_hair_text', 'mk_outfit', 'mk_outfit_text', 'mk_scene', 'mk_scene_text', 'mk_phone', 'mk_phone_text', 'mk_face', 'image_url', 'prompt'] }),
  ], [P(2500), AR('1:1'), N(4), IMG('image_url', 'Ảnh gương mặt KOL (khi chọn Tạo KOL trước gương)', 1),
    { key: 'mk_gender_text', label: 'Giới tính KOL (model gương)', type: 'text', maxLength: 60 },
    { key: 'mk_age_text', label: 'Tuổi KOL (model gương)', type: 'text', maxLength: 60 },
    { key: 'mk_hair_text', label: 'Tóc KOL (model gương)', type: 'text', maxLength: 120 },
    { key: 'mk_outfit_text', label: 'Trang phục KOL (model gương)', type: 'text', maxLength: 200 },
    { key: 'mk_scene_text', label: 'Bối cảnh KOL (model gương)', type: 'text', maxLength: 200 }]),
  T(12, 'midjourney-image', 'tao-anh', 'Midjourney Image', 'Ảnh nghệ thuật Midjourney V8.2/V9.', 'image', '/tools/midjourney-7a5e', 11, 2, [
    M('SV3', 'SV3 Midjourney', 723, 'ảnh', { maint: true }),
    M('SV18', 'SV18 Midjourney V9', 2106, 'ảnh', { api: 'midjourney-v9', params: [...IMG_STD, 'n'] }),
    M('SV63', 'SV63 Midjourney', 2461, 'lượt', { api: 'midjourney', params: [...IMG_STD, 'version', 'speed', 'quality'], isNew: true, note: 'Tiêu chuẩn 2.461, Cao 2K 4.921/lượt.' }),
    M('SV63', 'Midjourney V9 kênh X', 2461, 'lượt', { api: 'midjourney-v9-x', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio'], maint: true, isNew: true }),
    M('SV63', 'Midjourney V8.2 bộ 4 ảnh', 2887, 'lượt', { api: 'midjourney-v82', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio'], isNew: true }),
    M('SV63', 'Midjourney V9', 3281, 'lượt', { maint: true, isNew: true }),
    M('SV63', 'Midjourney V9 kênh P', 3281, 'lượt', { api: 'midjourney-v9-p', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio'], maint: true, isNew: true }),
    M('SV63', 'Midjourney nhanh', 4101, 'lượt', { api: 'midjourney-fast', params: [...IMG_STD, 'version', 'quality'], isNew: true }),
    M('SV21', 'SV21 Midjourney v9', 4320, 'lượt', { api: 'midjourney-image-v9', params: ['prompt', 'p_reference_image_urls', 'p_aspect_ratio', 'p_resolution', 'p_mode', 'p_stylize', 'p_weird', 'p_chaos', 'p_raw', 'p_negative'] }),
    M('SV63', 'Midjourney V9 4K kênh P', 4921, 'lượt', { api: 'midjourney-v9-4k-p', params: IMG_STD, maint: true, isNew: true }),
    M('SV63', 'Midjourney siêu nhanh', 5468, 'lượt', { api: 'midjourney-turbo', params: [...IMG_STD, 'version'], isNew: true }),
  ], [P(6000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 4)', 4), AR('1:1'), N(4),
    { key: 'version', label: 'Phiên bản', type: 'select', default: 'V8.2', options: opt(['V8.2', 'V9']) },
    { key: 'speed', label: 'Tốc độ', type: 'select', default: 'Thường', options: opt(['Thường', 'Nhanh', 'Siêu nhanh']) },
    { key: 'quality', label: 'Chất lượng', type: 'select', default: 'Tiêu chuẩn', options: opt(['Tiêu chuẩn', 'Cao 2K']) }]),
  T(13, 'topaz-upscale', 'tao-anh', 'Topaz Upscale', 'Phục hồi/nâng nét ảnh Topaz Wonder/Bloom.', 'image', '/tools/topaz-wonder-4-phuc-hoi-nang-net-anh-pro', 3, 0, [
    M('SV21', 'SV21 Topaz Wonder 4', 660, 'lượt', { api: 'topaz-wonder-4', params: ['prompt', 'p_input_image_url', 'p_scale', 'p_select_model'] }),
    M('SV21', 'SV21 Topaz Bloom 2', 792, 'lượt', { api: 'topaz-bloom-2', params: ['prompt', 'p_input_image_url', 'p_scale', 'p_color_preservation', 'p_creativity_strength', 'p_face_preservation'], isNew: true }),
    M('SV60', 'SV60 Nâng nét video 4K', 657, 'lượt', { api: 'nang-net-video', params: ['video_url', 'resolution'], isNew: true, note: 'Model này nâng nét VIDEO (720p 657, 1080p 821, 2k 1.149, 4k 1.477), nằm trong hộp Đổi của Topaz theo kiểm kê.' }),
  ], [IMG('p_input_image_url', 'Ảnh cần nâng nét', 1, true), Popt(5000),
    { key: 'p_scale', label: 'Phóng to', type: 'select', default: '1x', options: opt(['1x', '2x', '4x']) }, N(4),
    VID('video_url', 'Video cần nâng nét (chỉ model SV60)', 1)]),
  T(14, 'flux-image', 'tao-anh', 'Flux Image', 'Tạo/sửa ảnh Flux 3/Flux 2 Pro 1K.', 'image', '/tools/tao-sua-anh-flux-3-1k', 3, 0, [
    M('SV18', 'SV18 FLUX 3 1K', 1612, 'ảnh', { api: 'flux-3-1k', params: [...IMG_STD, 'n'], isNew: true }),
    M('SV18', 'SV18 Flux 2 Pro 1K', 2834, 'ảnh', { api: 'flux-2-pro-1k', params: [...IMG_STD, 'n'], isNew: true }),
    M('SV18', 'SV18 Flux 2 Pro', 4082, 'ảnh', { api: 'flux-2-pro', params: [...IMG_STD, 'n'], isNew: true }),
  ], [P(5000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 6)', 6), AR('1:1'), N(1)],
  'api', 'Kiểm kê đầu ghi bảo trì, hộp Đổi cuối ghi nay hoạt động — catalog theo trạng thái mới nhất.'),
  /* ===== Chinh sua anh 15-20 ===== */
  T(15, 'gemini-editing', 'chinh-sua-anh', 'Gemini Editing', 'Chỉnh sửa/ghép ảnh Gemini/Nano Banana.', 'image', '/tools/nano-banana-2-1-bc0a', 8, 0, [
    M('SV59', 'SV59 Nano Banana 2.1', 68, 'ảnh', { api: 'nano-banana-2.1', params: IMG_STD, isNew: true }),
    M('SV7', 'SV7 Gemini Image Edit', 81, 'ảnh', { api: 'gemini-image/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 Nano Banana 2 Edit', 81, 'ảnh', { api: 'nano-banana-2/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 Nano Banana Pro Edit', 81, 'ảnh', { api: 'nano-banana-pro/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 Nano Banana 2.1 Edit', 81, 'ảnh', { api: 'nano-banana-2.1/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 Nano Banana 3 Edit', 81, 'ảnh', { api: 'nano-banana-3/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV15', 'SV15 Google Flow Banana', 135, 'ảnh', { api: 'google-flow-banana', params: ['prompt', 'reference_image_urls', 'aspect_ratio'], isNew: true }),
    M('SV49', 'SV49 Gemini Editing', 356, 'ảnh'),
  ], [P(10000), IMG('image_urls', 'Ảnh gốc (tối đa 5)', 5, true), AR('1:1'), N(4)]),
  T(16, 'gpt-editing', 'chinh-sua-anh', 'GPT Editing', 'Chỉnh sửa ảnh GPT Image Sunburst.', 'image', '/tools/gpt-image-2-6-sunburst-1k-c884', 8, 0, [
    M('SV54', 'SV54 GPT Image Sunburst 1K', 10, 'ảnh', { api: 'gpt-image-sunburst-1k', params: [...IMG_STD, 'quality'], isNew: true, note: 'Giá theo chất lượng Thấp 10/Vừa 33/Cao 127; chi phí form kiểm kê 33.' }),
    M('SV48', 'SV48 GPT Image 2.6 Sunburst', 55, 'ảnh', { api: 'gpt-image-2.6-sunburst', params: IMG_STD }),
    M('SV49', 'SV49 GPT Editing', 55, 'ảnh'),
    M('SV7', 'SV7 GPT Image 2 Edit', 81, 'ảnh', { api: 'gpt-image-2/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 GPT Image 2.5 Flare Edit', 81, 'ảnh', { api: 'gpt-image-2.5-flare/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 GPT Image 2.5 Sunburst Edit', 81, 'ảnh', { api: 'gpt-image-2.5-sunburst/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 GPT Image 2.6 Flare Edit', 81, 'ảnh', { api: 'gpt-image-2.6-flare/edit', params: ['image_urls', 'prompt', 'size'] }),
    M('SV7', 'SV7 GPT Image 2.6 Sunburst Edit', 81, 'ảnh', { api: 'gpt-image-2.6-sunburst/edit', params: ['image_urls', 'prompt', 'size'] }),
  ], [P(10000), IMG('image_urls', 'Ảnh gốc (tối đa 5)', 5, true), AR('1:1'), N(4), QUALITY,
    { key: 'private', label: 'Hiển thị Riêng tư', type: 'toggle', default: true }]),
  T(17, 'grok-editing', 'chinh-sua-anh', 'SV9 Grok Editing', 'Sửa/ghép ảnh Grok Imagine 2K.', 'image', '/tools/sua-ghep-anh-grok-imagine-2k-grok-imagine-2-0-anh-2k-sac-net', 1, 0, [
    M('SV9', 'SV9 Grok Imagine 2.0 Edit', 49, 'lượt', { api: 'grok-imagine-2.0/edit', params: ['image_urls', 'prompt', 'aspect_ratio', 'resolution'] }),
  ], [P(0), IMG('image_urls', 'Ảnh gốc (tối đa 5)', 5, true),
    AR('auto', [{ value: 'auto', label: 'Tự động' }, '1:1', '9:16', '16:9', '3:4', '4:3']), N(4), RES('1K', ['1K', '2K'])]),
  T(18, 'thay-do-anh', 'chinh-sua-anh', 'SV1 Thay Đồ Ảnh Nano Pro', 'Thay trang phục cho ảnh người mẫu.', 'image', '/tools/thay-do-anh-nano-pro', 3, 0, [
    M('SV1', 'SV1 Nano Pro Thay đồ', 195, 'ảnh', { api: 'nano-pro/edit', params: ['image_url', 'garment_url', 'outfit_part', 'background', 'prompt', 'aspect_ratio', 'resolution'] }),
    M('SV1', 'SV1 Nano 2 Thay đồ', 195, 'ảnh', { api: 'nano-2/edit', params: ['image_url', 'garment_url', 'outfit_part', 'background', 'prompt', 'aspect_ratio', 'resolution'] }),
    M('SV1', 'SV1 Thay trang phục hàng loạt', 195, 'lượt', { api: 'batch-outfit', params: ['image_url', 'garment_url', 'note'] }),
  ], [IMG('image_url', 'Ảnh người mẫu', 1, true), IMG('garment_url', 'Ảnh trang phục', 1, true),
    { key: 'outfit_part', label: 'Bộ phận thay đồ', type: 'select', default: 'Nguyên bộ', options: opt(['Nguyên bộ', 'Áo', 'Quần', 'Váy/Đầm', 'Áo khoác']) },
    { key: 'background', label: 'Bối cảnh', type: 'select', default: 'Giữ nguyên', options: opt(['Giữ nguyên', 'Thay bối cảnh mới']) },
    Popt(2000), { key: 'note', label: 'Ghi chú (model hàng loạt)', type: 'textarea', maxLength: 1000 },
    AR('9:16'), RES('1K', ['1K', '2K', '4K'])]),
  T(19, 'lam-net-anh-4k', 'chinh-sua-anh', 'Làm nét ảnh 4K', 'Làm nét/nâng cấp ảnh 4K siêu tốc.', 'image', '/tools/lam-net-anh-4k-ai-fast-sieu-toc-tiet-kiem', 8, 0, [
    M('SV3', 'SV3 Fast', 65, 'ảnh', { api: 'fast', params: ['image_url', 'resolution'] }),
    M('SV1', 'SV1 Nano Pro Upscale', 195, 'ảnh', { api: 'nano-pro/upscale', params: ['image_url', 'prompt', 'resolution'] }),
    M('SV1', 'SV1 Seedream Upscale', 195, 'ảnh', { api: 'seedream-5.0/upscale', params: ['image_url', 'prompt'] }),
    M('SV3', 'SV3 Fidelity', 195, 'ảnh', { api: 'fidelity', params: ['image_url', 'resolution'] }),
    M('SV3', 'SV3 Standard', 195, 'ảnh', { api: 'standard', params: ['image_url', 'resolution'] }),
    M('SV3', 'SV3 Ultra Sharp', 195, 'ảnh', { api: 'ultra-sharp', params: ['image_url', 'resolution'] }),
    M('SV3', 'SV3 Digital Art', 195, 'ảnh', { api: 'digital-art', params: ['image_url', 'resolution'] }),
    M('SV1', 'SV1 Ultra Fast', 585, 'lượt', { api: 'image-upscale-4k', params: ['image_url'] }),
  ], [IMG('image_url', 'Ảnh cần làm nét', 1, true), Popt(5000), RES('4K', ['2K', '4K'])]),
  T(20, 'nang-cap-anh-basic', 'chinh-sua-anh', 'SV21 Nâng cấp ảnh AI Basic', 'Nâng cấp ảnh, phục hồi khuôn mặt.', 'image', null, 1, 0, [
    M('SV21', 'SV21 Nâng cấp ảnh AI Basic', 600, 'lượt', { api: 'nang-cap-anh-ai-basic', params: ['prompt', 'p_input_image_url', 'p_scale', 'p_upscale_model', 'p_face_enhance'] }),
  ], [IMG('p_input_image_url', 'Ảnh cần nâng cấp', 1, true), Popt(5000),
    { key: 'p_scale', label: 'Phóng to', type: 'select', default: '2x', options: opt(['2x', '4x']) },
    { key: 'p_upscale_model', label: 'Chế độ nâng cấp', type: 'select', default: 'High Fidelity', options: opt(['High Fidelity', 'Standard']) },
    { key: 'p_face_enhance', label: 'Phục hồi khuôn mặt', type: 'toggle', default: true }]),

  /* ===== Tao video 21-46 ===== */
  T(21, 'grok-video', 'tao-video', 'Grok Video', 'Video Grok Imagine 1.5 Lite/1.0/1.5, Text/Image to Video.', 'video', '/tools/grok-imagine-video-1-5-lite-d27d', 11, 0, [
    M('SV55', 'SV55 Grok Video 1.5 Lite', 32, 'giây', { api: 'grok-video-lite', apiServer: 'sv54', params: ['prompt', 'image_url', 'resolution', 'aspect_ratio', 'duration'], isNew: true, note: 'Kiểm kê ghi SV55 Lite 480p 20/720p 32/1080p 142; api-docs mã grok-video-lite sv54 giá 480p 21/720p 32/1080p 142 — lệch server, estimate thật quyết định.' }),
    M('SV55', 'SV55 Grok Video 1.0', 51, 'giây', { api: 'grok-imagine', apiServer: 'sv54', params: ['prompt', 'image_url', 'image_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV55', 'SV55 Grok Video 1.5', 81, 'giây', { api: 'grok-video', apiServer: 'sv54', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV22', 'SV22 Grok Video 1.0 (theo video)', 99, 'video', { api: 'grok-video-10', params: ['mode', 'image_url', 'prompt', 'seconds', 'resolution', 'aspect_ratio'] }),
    M('SV22', 'SV22 Grok Video 1.5 (theo video)', 99, 'video', { api: 'grok-video-15', params: ['mode', 'image_url', 'last_image_url', 'image_urls', 'prompt', 'seconds', 'resolution', 'aspect_ratio'] }),
    M('SV22', 'SV22 Grok Video 1.5 Lite (theo video)', 99, 'video', { api: 'grok-video-15-lite', params: ['mode', 'image_url', 'prompt', 'seconds', 'resolution', 'aspect_ratio'] }),
    M('SV53', 'SV53 Grok Video (theo video)', 99, 'video'), M('SV53', 'SV53 Grok Video (kênh 2)', 99, 'video'),
    M('SV9', 'SV9 Grok Video', 199, 'video', { api: 'grok-imagine-video-1.0', params: ['mode', 'image_urls', 'image_url', 'last_frame_url', 'prompt', 'aspect_ratio', 'duration', 'resolution'], note: 'api-docs giá từ 99/video, kiểm kê ghi 199.' }),
    M('SV9', 'SV9 Grok Video 1.5', 249, 'video', { api: 'grok-video-1.5', params: ['mode', 'image_urls', 'image_url', 'last_frame_url', 'prompt', 'aspect_ratio', 'duration', 'resolution'] }),
    M('SV9', 'SV9 Grok Video 1.5 Lite', 249, 'video', { api: 'grok-imagine-video-1.5-lite', params: ['mode', 'image_url', 'last_frame_url', 'prompt', 'aspect_ratio', 'duration', 'resolution'] }),
  ], [P(32000), { key: 'mode', label: 'Chế độ', type: 'select', default: 'text', options: [{ value: 'text', label: 'Text → Video' }, { value: 'image', label: 'Image → Video' }] },
    IMG('image_urls', 'Ảnh tham chiếu (tối đa 5)', 5), AR('16:9'), DUR(1, 15, 5), RES('720p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(22, 'grok-video-luong-rieng', 'tao-video', 'Grok video luồng riêng', 'Grok Video luồng riêng, chi phí 102/5 giây ở 480p.', 'video', null, 7, 0, [
    M('SV54', 'SV54 Grok Video Lite', 20, 'giây', { api: 'grok-video-lite', params: ['prompt', 'image_url', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV55', 'SV55 Grok Video Lite', 20, 'giây', { isNew: true }),
    M('SV54', 'SV54 Grok Video 1.0', 51, 'giây', { api: 'grok-imagine', params: ['prompt', 'image_url', 'image_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV55', 'SV55 Grok Video 1.0', 51, 'giây', { isNew: true }),
    M('SV54', 'SV54 Grok Video 1.5', 81, 'giây', { api: 'grok-video', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV55', 'SV55 Grok Video 1.5', 81, 'giây', { isNew: true }),
    M('SV62', 'SV62 Grok 1.5 trọn gói', 540, 'video', { isNew: true }),
  ], [P(32000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 5)', 5), AR('16:9'), DUR(1, 15, 5), RES('480p', ['480p', '720p', '1080p']), N(4)]),
  T(23, 'kling-video', 'tao-video', 'Kling Video', 'Kling 2.5 Turbo HD từ ảnh đầu.', 'video', '/tools/kling-2-5-turbo-hd', 5, 0, [
    M('SV21', 'SV21 Kling 2.5 Turbo HD 720p', 1021, 'video', { api: 'kling-2.5-turbo-hd', params: ['prompt', 'p_input_image_url', 'p_enhance_prompt', 'resolution'] }),
    M('SV21', 'SV21 Kling 2.5 Turbo FHD 1080p', 1800, 'video', { api: 'kling-2.5-turbo-fhd', params: ['prompt', 'p_size', 'p_start_image_url', 'upscale4k'] }),
    M('SV29', 'SV29 Kling 2.1 Pro', 2700, 'video', { api: 'kling-2.1-pro', params: ['prompt', 'image_url', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV29', 'SV29 Kling 2.5 Turbo', 2700, 'video', { api: 'kling-2.5-turbo', params: ['prompt', 'image_url', 'duration', 'upscale4k'] }),
    M('SV33', 'SV33 Kling Pro 1080p', 270, 'giây', { api: 'kling-pro-1080p', params: ['prompt', 'image_url', 'end_image_url', 'aspect_ratio', 'duration', 'upscale4k'], maint: true, isNew: true }),
  ], [P(5000), IMG('image_url', 'Ảnh đầu', 1, true),
    { key: 'p_enhance_prompt', label: 'Tối ưu mô tả', type: 'toggle', default: true },
    AR('16:9'), DUR(5, 10, 5), RES('720p', ['720p', '1080p', '2K', '4K'])]),
  T(24, 'kling-3-video', 'tao-video', 'Kling 3.0 Video', 'Kling 3.0 1080p 8 giây từ ảnh khung đầu.', 'video', null, 7, 0, [
    M('SV1', 'SV1 Kling 3.0 1080p', 1300, 'video', { api: 'kling-3.0/kling-i2v', params: ['image_url', 'prompt', 'upscale4k'] }),
    M('SV1', 'SV1 Kling 3.0 Start & End', 1300, 'video', { api: 'start-end-3.0', params: ['option', 'image_url', 'end_image_url', 'prompt'] }),
    M('SV1', 'SV1 Kling 3.0 Siêu Nét', 1560, 'video'),
    M('SV29', 'SV29 Kling 3.0', 2700, 'video'),
    M('SV21', 'SV21 Kling 3.0 Omni', 6300, 'video', { api: 'kling-3.0-omni', params: ['prompt', 'p_size', 'p_duration', 'p_audio', 'p_start_image_url', 'p_end_image_url', 'upscale4k'] }),
    M('SV33', 'SV33 Kling 3.0 720p', 3375, 'video', { api: 'kling-3.0-720p', params: ['prompt', 'image_url', 'end_image_url', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'], maint: true, isNew: true }),
    M('SV18', 'SV18 Kling 3.0', 6370, 'video', { isNew: true }),
  ], [IMG('image_url', 'Ảnh khung đầu', 1, true), IMG('end_image_url', 'Ảnh khung cuối (không bắt buộc)', 1),
    P(0), AR('16:9'), DUR(3, 15, 8), RES('Gốc', ['Gốc', '720p', '1080p', '2K', '4K']), N(4)]),
  T(25, 'kling-4-video', 'tao-video', 'Kling 4.0 Video', 'Kling 4.0 1080p 4 giây và các kênh Flash/Omni.', 'video', null, 14, 0, [
    M('SV1', 'SV1 Kling 4.0 1080p 4s', 1300, 'video', { api: 'kling-4.0', params: ['image_url', 'prompt', 'upscale4k'] }),
    M('SV1', 'SV1 Kling 4.0 Start & End', 1300, 'video', { api: 'start-end-4.0', params: ['option', 'image_url', 'end_image_url', 'prompt'] }),
    M('SV57', 'SV57 Kling 4.0 Flash 720p', 1312, 'giây', { api: 'kling-4.0-flash', params: ['prompt', 'image_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'sound', 'upscale4k'], isNew: true }),
    M('SV18', 'SV18 Kling 4.0 720p', 1430, 'giây', { isNew: true }),
    M('SV21', 'SV21 Kling 4.0 Omni Flash', 1800, 'giây', { api: 'kling-4.0-omni-flash', params: ['prompt', 'p_aspect_ratio', 'p_duration', 'p_image_reference_urls', 'p_input_video_urls', 'resolution'] }),
    M('SV21', 'SV21 Kling 4.0 Flash', 1800, 'giây'),
    M('SV57', 'SV57 Kling 4.0', 2132, 'giây', { isNew: true }),
    M('SV21', 'SV21 Kling 4.0 Omni', 3000, 'giây', { api: 'kling-4.0-omni', params: ['prompt', 'p_resolution', 'p_aspect_ratio', 'p_duration', 'p_media_references__image_urls', 'p_media_references__video_url'] }),
    M('SV56', 'SV56 Kling 4.0 Omni', 3445, 'video', { isNew: true }),
    M('SV18', 'SV18 Kling 4.0 Frames', 5330, 'video', { api: 'kling-4.0-frames', params: ['prompt', 'image_urls', 'image_mode', 'resolution', 'aspect_ratio', 'audio'], isNew: true }),
    M('SV29', 'SV29 Kling 4.0', 5400, 'video', { maint: true }),
    M('SV18', 'SV18 Kling 4.0 Flash', 7150, 'video'),
    M('SV39', 'SV39 Kling 4.0 Per Request 30s', 20593, 'video', { api: 'kling-4.0-per-request', params: ['prompt', 'image_url', 'end_image_url', 'image_urls', 'videos_url', 'aspect_ratio', 'duration', 'upscale4k'], isNew: true }),
    M('SV39', 'SV39 Kling 4.0 1080p', 20593, 'video', { isNew: true }),
  ], [IMG('image_url', 'Ảnh khung đầu', 1, true), IMG('end_image_url', 'Ảnh khung cuối (không bắt buộc)', 1),
    P(0), AR('16:9'), DUR(3, 30, 4), RES('1080p', ['720p', '1080p', '2K', '4K']), N(4)]),
  T(26, 'kling-4-5-video', 'tao-video', 'Kling 4.5 Video', 'Kling 4.5 dài 3–45 giây, ảnh đầu/cuối tùy chọn.', 'video', '/tools/kling-4-5-4-45-giay', 13, 0, [
    M('SV57', 'SV57 Kling 4.5 480p', 875, 'giây', { api: 'kling-4.5', params: ['prompt', 'image_url', 'last_frame_url', 'aspect_ratio', 'resolution', 'duration'], isNew: true, note: 'Kiểm kê đầu ghi bảo trì, hộp Đổi ghi hết bảo trì 875/giây.' }),
    M('SV63', 'SV63 Kling 4.5 kênh A 480p', 875, 'giây', { api: 'kling45-a', params: ['prompt', 'image_url', 'last_frame_url', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV21', 'SV21 Kling 4.5 Preview EVENT', 979, 'giây', { api: 'kling-4.5-preview-2', params: ['prompt', 'p_start_image_url', 'p_end_image_url', 'p_aspect_ratio', 'p_resolution', 'p_duration', 'p_reference_image_urls'], isNew: true }),
    M('SV57', 'SV57 Kling 4.5 Nhiều ảnh', 1039, 'giây', { api: 'kling-4.5-nhieu-anh', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'duration'], isNew: true }),
    M('SV56', 'SV56 Kling 4.5 4–45s', 1094, 'giây', { api: 'kling-4.5-45s', params: ['prompt', 'image_url', 'last_frame_url', 'aspect_ratio', 'resolution', 'duration'], isNew: true }),
    M('SV21', 'SV21 Kling 4.5 Preview 10 Ref', 1200, 'giây', { isNew: true }),
    M('SV49', 'SV49 Kling 4.5 Preview', 1203, 'giây', { api: 'kling-4.5-tron-goi', params: ['prompt', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'], note: 'api-docs giá trọn gói 9.842/video.' }),
    M('SV60', 'SV60 Kling 4.5', 1203, 'giây', { api: 'kling-45', params: ['prompt', 'image_url', 'last_frame_url', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV49', 'SV49 Kling 4.5 Preview 29s', 9842, 'video', { maint: true }),
    M('SV19', 'SV19 Kling 4.5 CC-T 480p', 17445, 'video', { api: 'kling-4.5-cc-t-480p', params: ['prompt', 'input_mode', 'image_urls', 'aspect_ratio', 'resolution'] }),
    M('SV19', 'SV19 Kling 4.5 CC 480p', 28875, 'video', { api: 'kling-4.5-cc-480p', params: ['prompt', 'input_mode', 'image_urls', 'aspect_ratio', 'resolution'] }),
    M('SV19', 'SV19 Kling 4.5 CC 1080p', 81211, 'video', { api: 'kling-4.5-cc-1080p', params: ['prompt', 'input_mode', 'image_urls', 'aspect_ratio', 'resolution'] }),
  ], [P(16000), IMG('image_url', 'Ảnh đầu (không bắt buộc)', 1), IMG('last_frame_url', 'Ảnh cuối (không bắt buộc)', 1),
    IMG('image_urls', 'Ảnh tham chiếu thêm', 10), AR('16:9'), DUR(3, 45, 5), RES('480p', ['480p', '720p', '1080p']), N(4)]),
  T(27, 'seedance-2-mini', 'tao-video', 'Seedance 2.0 Mini', 'Seedance 2.0 Mini Speed, ảnh/video/audio tham chiếu.', 'video', '/tools/seedance-2-0-mini-speed-720p-1080p-goc-tiet-kiem', 19, 0, [
    M('SV14', 'SV14 Seedance 2.0 Mini Speed 720p', 239, 'giây', { api: 'seedance-2.0-mini-speed', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'resolution'] }),
    M('SV63', 'SV63 Seedance 2.0 Mini 480p theo lượt', 2734, 'video', { api: 'sd20-mini-480', params: VID_STD, isNew: true }),
    M('SV63', 'SV63 Seedance 2.0 Mini 720p theo lượt', 3828, 'video', { api: 'sd20-mini-720', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV63', 'SV63 Seedance 2.0 Mini L', 328, 'giây', { api: 'sd20-mini-l', params: VID_STD, note: 'Giá kiểm kê giây 480p SV63 L 328.' }),
    M('SV63', 'SV63 Seedance 2.0 Mini giá rẻ', 328, 'giây', { api: 'sd20-mini-re', params: VID_STD }),
    M('SV49', 'SV49 Seedance 2.0 Mini', 382, 'giây', { api: 'seedance-2.0-mini', params: VID_STD }),
    M('SV49', 'SV49 Seedance 2.0 Mini 480p', 382, 'giây', { api: 'seedance-2.0-mini-480p', params: VID_STD }),
    M('SV49', 'SV49 Seedance 2.0 Mini 720p', 656, 'giây', { api: 'seedance-2.0-mini-720p', params: VID_STD }),
    M('SV49', 'SV49 Seedance 2.0 Mini Kênh 2', 656, 'giây', { api: 'seedance-2.0-mini-kenh', params: VID_STD }),
    M('SV29', 'SV29 Seedance 2.0 Mini Omni', 2700, 'video', { api: 'seedance-2.0-mini-omni', params: ['prompt', 'image_urls', 'video_url', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV33', 'SV33 Seedance 2.0 Mini S8 15s', 2700, 'video', { api: 'seedance-2.0-mini-s8-720p', params: ['prompt', 'image_url', 'image_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'], maint: true, isNew: true }),
    M('SV19', 'SV19 Seedance 2.0 Mini CC 480p 15s', 4813, 'video', { api: 'seedance-2.0-mini-cc-480p', params: ['prompt', 'input_mode', 'image_urls', 'aspect_ratio', 'duration', 'resolution'] }),
    M('SV19', 'SV19 Seedance 2.0 Mini CC 720p 15s', 7219, 'video', { api: 'seedance-2.0-mini-cc-720p', params: ['prompt', 'input_mode', 'image_urls', 'aspect_ratio', 'duration', 'resolution'] }),
    M('SV60', 'SV60 Seedance 2.0 Mini', 382, 'giây', { api: 'seedance-20-mini', params: VID_STD }),
    M('SV60', 'SV60 Seedance 2.0 Mini Plus', 656, 'giây', { api: 'seedance-20-mini-plus', params: VID_STD }),
    M('SV18', 'SV18 Seedance 2.0 Mini', 3380, 'video'),
    M('SV3', 'SV3 Seedance 2.0 Mini 720p', 452, 'giây'),
    M('SV48', 'SV48 Seedance 2.0 Mini 720p', 547, 'giây', { maint: true }),
  ], [P(4000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 9)', 9), VID('video_urls', 'Video tham chiếu (tối đa 3)', 3),
    AUD('audio_urls', 'Audio tham chiếu (tối đa 3)', 3), AR('9:16'), DUR(4, 30, 5), RES('720p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(28, 'seedance-2', 'tao-video', 'Seedance 2.0', 'Seedance 2.0 Fast Speed tạo nhanh.', 'video', '/tools/seedance-2-0-fast-speed-720p-1080p-goc-tao-nhanh', 28, 0, [
    M('SV14', 'SV14 Seedance 2.0 Fast Speed 720p', 382, 'giây', { api: 'seedance-2.0-fast-speed', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'resolution'], note: 'Chi phí form kiểm kê 1.910/5 giây.' }),
    M('SV49', 'SV49 Seedance 2.0', 328, 'giây', { api: 'seedance-2.0', params: VID_STD }),
    M('SV57', 'SV57 Seedance 2.0 Fast', 519, 'giây', { api: 'seedance-2.0-fast-10', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV56', 'SV56 Seedance 2.0 Fast 15s', null, 'video', { api: 'seedance-2.0-fast-15s', params: [] }),
    M('SV39', 'SV39 Seedance 2.0 Fast', null, 'video', { api: 'seedance-2.0-fast', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV49', 'SV49 Seedance 2.0 Fast 480p', 328, 'giây', { api: 'seedance-2.0-fast-480p', params: VID_STD }),
    M('SV36', 'SV36 Seedance 2.0 Fast', null, 'video', { api: 'seedance-2.0-fast-g87c5', params: ['prompt', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV44', 'SV44 Seedance 2.0 Kênh 1', null, 'video', { api: 'seedance-2.0-kenh-1', params: [] }),
    M('SV20', 'SV20 Seedance 2.0 Lite', null, 'video', { api: 'seedance-2.0-lite', params: [] }),
    M('SV29', 'SV29 Seedance 2.0 Multi', 2700, 'video', { api: 'seedance-2.0-multi', params: ['prompt', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV49', 'SV49 Seedance 2.0 Official 1080p', 6098, 'giây', { api: 'seedance-2.0-official', params: [], isNew: true }),
    M('SV29', 'SV29 Seedance 2.0 Omni', 2700, 'video', { api: 'seedance-2.0-omni', params: ['prompt', 'image_urls', 'video_url', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV29', 'SV29 Seedance 2.0 Omni âm thanh', 2700, 'video', { api: 'seedance-2.0-omni-am-thanh', params: ['prompt', 'image_urls', 'video_url', 'audio_url', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV44', 'SV44 Seedance 2.0 theo video', null, 'video', { api: 'seedance-2.0-theo-video', params: ['prompt', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV63', 'SV63 Seedance 2.0 Fast L', 601, 'giây', { api: 'sd20-fast-l', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV18', 'SV18 Seedance 2.0 Ultra', 2437, 'giây', { api: 'seedance-2.0-ultra', params: ['prompt', 'image_urls', 'image_mode', 'audio_file_urls', 'resolution', 'duration', 'aspect_ratio', 'audio'] }),
    M('SV60', 'SV60 Seedance 2.0', 656, 'giây', { api: 'seedance-20', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV60', 'SV60 Seedance 2.0 Fast', 547, 'giây', { api: 'seedance-20-fast', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV60', 'SV60 Seedance 2.0 Fast trọn gói ref', 2734, 'video', { api: 'seedance-20-fast-tron-goi-ref', params: VID_STD }),
    M('SV60', 'SV60 Seedance 2.0 Plus', 984, 'giây', { api: 'seedance-20-plus', params: VID_STD }),
    M('SV14', 'SV14 Seedance 2.0 1080p', 764, 'giây'), M('SV18', 'SV18 Seedance 2.0 1080p', 1031, 'giây'),
    M('SV49', 'SV49 Seedance 2.0 1080p', 1531, 'giây'), M('SV60', 'SV60 Seedance 2.0 1080p', 3937, 'giây', { isNew: true }),
    M('SV46', 'SV46 Seedance 2.0 1080p', 5785, 'giây'), M('SV60', 'SV60 Seedance 2.0 Plus 1080p', 7873, 'giây', { isNew: true }),
    M('SV33', 'SV33 Seedance 2.0 S8 15s', 2700, 'video', { maint: true, isNew: true }),
  ], [P(4000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 9)', 9), VID('video_urls', 'Video tham chiếu (tối đa 3)', 3),
    AUD('audio_urls', 'Audio tham chiếu (tối đa 3)', 3), AR('9:16'), DUR(4, 30, 5), RES('720p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(29, 'seedance-2-5', 'tao-video', 'Seedance 2.5', 'Seedance 2.5 tới 30 giây, tối đa 30 ảnh/10 video/10 audio.', 'video', '/tools/seedance-2-5-video-720p-toi-30s-sieu-re', 41, 0, [
    M('SV14', 'SV14 Seedance 2.5 720p', 795, 'giây', { api: 'seedance-2.5-720p', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'resolution'] }),
    M('SV20', 'SV20 Seedance 2.5 12s', 3750, 'video', { api: 'seedance-2.5-12s', params: ['prompt', 'mode', 'image_urls', 'aspect_ratio', 'resolution', 'audio'], maint: true, note: 'Kiểm kê: video 720p SV20 12s 3.750 BẢO TRÌ.' }),
    M('SV44', 'SV44 Seedance 2.5 Kênh 8 15s', 5468, 'video', { api: 'seedance-2.5-kenh-2.2', params: VID_STD, note: 'api-docs 480p 5s 5.468; kiểm kê ghi Kênh 8 15s 5.468.' }),
    M('SV44', 'SV44 Seedance 2.5 Kênh 1', 1257, 'giây', { api: 'seedance-2.5-kenh-1', params: VID_STD }),
    M('SV46', 'SV46 Seedance 2.5 Kênh 3 30s', 18043, 'video', { api: 'seedance-2.5-kenh', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV46', 'SV46 Seedance 2.5 Kênh 4/5', 19137, 'video', { api: 'seedance-2.5-kenh-4.2', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV60', 'SV60 Seedance 2.5 trọn gói', 19137, 'video', { api: 'seedance-25-tron-goi-720', params: [], isNew: true }),
    M('SV49', 'SV49 Seedance 2.5 Kênh 2', 20777, 'video', { api: 'seedance-2.5-tron-goi-kenh', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'], isNew: true }),
    M('SV49', 'SV49 Seedance 2.5 Kênh 3', 23511, 'video', { api: 'seedance-2.5-tron-goi-kenh-2.2', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'], isNew: true }),
    M('SV48', 'SV48 Seedance 2.5 Kênh 2', 23642, 'video', { isNew: true }),
    M('SV60', 'SV60 Seedance 2.5 Pro trọn gói', 26244, 'video', { api: 'seedance-25-pro-tron-goi', params: [], isNew: true }),
    M('SV39', 'SV39 Seedance 2.5 v2', 26629, 'video', { api: 'seedance-2.5-v2', params: ['prompt', 'image_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'], maint: true, isNew: true }),
    M('SV19', 'SV19 Seedance 2.5 CC-T 720p', 27071, 'video', { api: 'seedance-2.5-cc-t-720p', params: ['prompt', 'input_mode', 'image_urls', 'aspect_ratio', 'resolution'] }),
    M('SV60', 'SV60 Seedance 2.5 trọn gói nhiều tệp', 27338, 'video', { api: 'seedance-25-tron-goi-ref', params: [], isNew: true }),
    M('SV63', 'SV63 Seedance 2.5 kênh A', 28432, 'video', { api: 'sd25-luot-a', params: VID_STD, isNew: true }),
    M('SV36', 'SV36 Seedance 2.5 Cao cấp 5', 34925, 'video', { api: 'seedance-2.5-g8f7d', params: ['prompt', 'aspect_ratio', 'duration', 'upscale4k'], isNew: true }),
    M('SV60', 'SV60 Seedance 2.5 nâng cao', 35539, 'video', { isNew: true }),
    M('SV36', 'SV36 Seedance 2.5 Cao cấp 5 (kênh 2)', 51044, 'video', { api: 'seedance-2.5-gcc72', params: ['prompt', 'aspect_ratio', 'duration', 'upscale4k'], isNew: true }),
    M('SV18', 'SV18 Seedance 2.5 Ultra HD', 7800, 'video', { api: 'seedance-2.5-ultra', params: ['prompt', 'image_urls', 'image_mode', 'audio_file_urls', 'resolution', 'duration', 'aspect_ratio', 'audio'] }),
    M('SV18', 'SV18 Seedance 2.5 Real Face', 16900, 'video', { api: 'seedance-2.5-real-face', params: ['prompt', 'image_urls', 'image_mode', 'video_urls', 'audio_file_urls', 'resolution', 'duration', 'aspect_ratio', 'audio'] }),
    M('SV14', 'SV14 Seedance 2.5 720p Server', 954, 'giây', { api: 'seedance-2.5-720p-server', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'resolution'] }),
    M('SV14', 'SV14 Seedance 2.5 1080p Server', 1591, 'giây', { api: 'seedance-2.5-1080p-server', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV14', 'SV14 Seedance 2.5 1080p Budget', 11932, 'video', { api: 'seedance-2.5-1080p-budget', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV54', 'SV54 Seedance 2.5', null, 'video', { api: 'seedance-25', params: [] }),
    M('SV60', 'SV60 Seedance 2.5 trọn gói HD', null, 'video', { api: 'seedance-25-tron-goi-hd', params: [] }),
    M('SV44', 'SV44 Seedance 2.5 theo video 1080p', null, 'video', { api: 'seedance-2.5-theo-video-1080p', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV44', 'SV44 Seedance 2.5 theo video', null, 'video', { api: 'seedance-2-5-theo-video-8', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV18', 'SV18 Seedance 2.5 Edit', 507, 'giây', { api: 'seedance-2.5-edit', params: ['prompt', 'video_url', 'image_urls', 'resolution'] }),
    M('SV20', 'SV20 Seedance 2.5 Noel', 1312, 'giây', { api: 'seedance-2.5-noel', params: ['prompt', 'mode', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration', 'audio'] }),
  ], [P(15000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 30)', 30), VID('video_urls', 'Video tham chiếu (tối đa 10)', 10),
    AUD('audio_urls', 'Audio tham chiếu (tối đa 10)', 10), AR('16:9'), DUR(4, 30, 5), RES('720p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(30, 'seedance-2-5-flash', 'tao-video', 'Seedance 2.5 Flash', 'Seedance 2.5 Flash nhanh.', 'video', '/tools/seedance-2-5-flash-b7b8', 18, 0, [
    M('SV49', 'SV49 Seedance 2.5 Flash', 328, 'giây', { api: 'seedance-2.5-flash', params: VID_STD, note: 'Form kiểm kê ghi SV49 752/giây, hộp Đổi ghi mặc định 328/giây (480p) — catalog theo hộp Đổi.' }),
    M('SV49', 'SV49 Seedance 2.5 Flash 720p', 601, 'giây', { api: 'seedance-2.5-flash', params: VID_STD }),
    M('SV49', 'SV49 Seedance 2.5 Flash Kênh 2 720p', 1531, 'giây', { api: 'seedance-2.5-flash-kenh-2.2', params: VID_STD, isNew: true }),
    M('SV49', 'SV49 Seedance 2.5 Flash Official 720p', 2445, 'giây', { api: 'seedance-2.5-flash-official', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'], isNew: true }),
    M('SV57', 'SV57 Seedance 2.5 Flash 720p', 2460, 'giây', { api: 'seedance-2.5-flash-10', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'], isNew: true }),
    M('SV49', 'SV49 Seedance 2.5 Flash Official 1080p', 6098, 'giây', { api: 'seedance-2.5-flash-official', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'], isNew: true }),
    M('SV57', 'SV57 Seedance 2.5 Flash 1080p', 9404, 'giây', { isNew: true }),
    M('SV18', 'SV18 Seedance 2.5 Flash Ultra', 3640, 'video', { api: 'seedance-2.5-flash-ultra', params: ['prompt', 'image_urls', 'image_mode', 'audio_file_urls', 'resolution', 'duration', 'aspect_ratio', 'audio'] }),
    M('SV20', 'SV20 Seedance 2.5 Noel Flash', 5250, 'video', { api: 'seedance-2.5-noel-flash', params: ['prompt', 'mode', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration', 'audio'] }),
    M('SV33', 'SV33 Seedance 2.5 Flash', 9450, 'video', { maint: true, isNew: true }),
    M('SV49', 'SV49 Seedance 2.5 Flash trọn gói', 13669, 'video', { api: 'seedance-2.5-flash-tron-goi', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV49', 'SV49 Seedance 2.5 Flash trọn gói kênh', 14216, 'video', { api: 'seedance-2.5-flash-tron-goi-kenh', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV60', 'SV60 Seedance 2.5 Flash', null, 'video', { api: 'seedance-25-flash', params: [] }),
    M('SV60', 'SV60 Seedance 2.5 Flash trọn gói', null, 'video', { api: 'seedance-25-flash-tron-goi', params: [] }),
    M('SV60', 'SV60 Seedance 2.5 Flash trọn gói tiết kiệm', null, 'video', { api: 'seedance-25-flash-tron-goi-tiet-kiem', params: [] }),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 10)', 10), VID('video_urls', 'Video tham chiếu (tối đa 5)', 5),
    AUD('audio_urls', 'Audio tham chiếu (tối đa 5)', 5), AR('16:9'), DUR(4, 30, 4), RES('480p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(31, 'seedance-2-6', 'tao-video', 'Seedance 2.6', 'Seedance 2.6 Flash theo giây.', 'video', '/tools/seedance-2-6-flash-theo-giay', 20, 0, [
    M('SV60', 'SV60 Seedance 2.6 Flash', 765, 'giây', { api: 'seedance-26-flash', params: [], isNew: true, note: 'Chi phí form kiểm kê 3.062/4 giây. Params chưa đọc chi tiết trong api-docs, backend gửi field form.' }),
    M('SV63', 'SV63 Seedance 2.6 Flash J 480p', 355, 'giây', { api: 'sd26-flash-j', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV63', 'SV63 Seedance 2.6 Flash V 480p', 410, 'giây', { api: 'sd26-flash-v', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'sound', 'duration'], isNew: true }),
    M('SV63', 'SV63 Seedance 2.6 Flash L', 1039, 'giây', { api: 'sd26-flash-l', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV18', 'SV18 Seedance 2.6', null, 'video', { api: 'seedance-2.6', params: [] }),
    M('SV18', 'SV18 Seedance 2.6 Flash', null, 'video', { api: 'seedance-2.6-flash', params: [] }),
    M('SV57', 'SV57 Seedance 2.6 Flash theo video', null, 'video', { api: 'seedance-2.6-flash-theo-video', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV39', 'SV39 Seedance 2.6 V2', null, 'video', { api: 'seedance-2.6-v2', params: [], maint: true }),
    M('SV14', 'SV14 Seedance 2.6 720p', 835, 'giây', { api: 'seedance-2.6-720p', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV14', 'SV14 Seedance 2.6 1080p', 1790, 'giây', { api: 'seedance-2.6-1080p', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV60', 'SV60 Seedance 2.6', null, 'video', { api: 'seedance-26', params: [] }),
    M('SV60', 'SV60 Seedance 2.6 Flash theo giây', null, 'video', { api: 'seedance-26-flash-giay', params: [] }),
    M('SV60', 'SV60 Seedance 2.6 Flash Plus', null, 'video', { api: 'seedance-26-flash-plus', params: [] }),
    M('SV60', 'SV60 Seedance 2.6 Flash Plus trọn gói', null, 'video', { api: 'seedance-26-flash-plus-tron-goi', params: [] }),
    M('SV60', 'SV60 Seedance 2.6 Plus', null, 'video', { api: 'seedance-26-plus', params: [] }),
    M('SV60', 'SV60 Seedance 2.6 trọn gói', null, 'video', { api: 'seedance-26-tron-goi', params: [] }),
    M('SV60', 'SV60 Seedance 2.6 trọn gói tiết kiệm', null, 'video', { api: 'seedance-26-tron-goi-tiet-kiem', params: [] }),
    M('SV60', 'SV60 Seedance 2.6 tới 4K', 12575, 'giây', { isNew: true }),
    M('SV60', 'SV60 Seedance 2.6 Plus 4K', 15746, 'giây', { isNew: true }),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 10)', 10), VID('video_urls', 'Video tham chiếu (tối đa 5)', 5),
    AUD('audio_urls', 'Audio tham chiếu (tối đa 5)', 5), AR('16:9'), DUR(4, 30, 4), RES('720p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(32, 'minimax-h3-video', 'tao-video', 'Minimax H3 Video', 'MiniMax H3 Fast 10 giây 720p và nhiều kênh H3.', 'video', '/tools/h3-minimax-fast-10s-720p-hd-2-phut-sieu-re', 31, 0, [
    M('SV20', 'SV20 MiniMax H3 Fast 10s 720p', 250, 'video', { api: 'minimax-h3-fast', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'audio'] }),
    M('SV21', 'SV21 Hailuo 2.3 1080p', 1080, 'video', { api: 'minimax-hailuo-2.3-6s', params: ['prompt', 'p_input_image_url', 'p_enhance_prompt', 'resolution'] }),
    M('SV49', 'SV49 MiniMax H3 trọn gói 30s', 1641, 'video', { api: 'minimax-h3-tron-goi-30s', params: [] }),
    M('SV63', 'SV63 MiniMax H3 nâng chất lượng', 1641, 'video', { api: 'h3-enhance', params: ['video_urls', 'upscale4k'], isNew: true }),
    M('SV63', 'SV63 MiniMax H3', 146, 'giây', { api: 'h3', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio', 'sound', 'duration'] }),
    M('SV63', 'SV63 MiniMax H3 Flex', 244, 'giây', { api: 'h3-flex', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'sound', 'duration'] }),
    M('SV63', 'SV63 MiniMax H3 bản đầy đủ', 285, 'giây', { api: 'h3-full', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'sound', 'duration'] }),
    M('SV63', 'SV63 MiniMax H3 hai khung hình', 1641, 'video', { api: 'h3-keyframes', params: ['prompt', 'image_url', 'last_frame_url', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV63', 'SV63 MiniMax H3 khớp môi', 1641, 'video', { api: 'h3-lip-sync', params: ['prompt', 'image_urls', 'audio_urls', 'resolution'] }),
    M('SV63', 'SV63 MiniMax H3 Prism', 137, 'giây', { api: 'h3-prism', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'sound', 'duration'] }),
    M('SV63', 'SV63 MiniMax H3 tham chiếu', 1641, 'video', { api: 'h3-reference', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV63', 'SV63 MiniMax H3 hội thoại', 1641, 'video', { api: 'h3-dialogue', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'duration'] }),
    M('SV48', 'SV48 MiniMax H3', 328, 'giây', { api: 'minimax-h3', params: ['prompt', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV48', 'SV48 MiniMax H3 Kênh 2', 328, 'giây', { api: 'minimax-h3-kenh-2.2', params: ['prompt', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV57', 'SV57 MiniMax H3', 383, 'giây', { api: 'minimax-h3-10', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV57', 'SV57 MiniMax H3 30s', 383, 'giây', { api: 'minimax-h3-30s', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV21', 'SV21 MiniMax H3 30s EVENT', 360, 'giây', { api: 'minimax-h3-30s-event', params: ['prompt', 'p_duration', 'p_aspect_ratio', 'p_resolution', 'p_start_image_url', 'p_end_image_url', 'p_media_references__image_urls', 'p_media_references__audio_url', 'upscale4k'] }),
    M('SV18', 'SV18 MiniMax H3 2K Frames', 325, 'giây', { api: 'minimax-h3-2k-frames', params: ['prompt', 'image_urls', 'resolution', 'duration', 'audio'] }),
    M('SV56', 'SV56 MiniMax H3 Max', 355, 'giây', { api: 'minimax-h3-max', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV39', 'SV39 MiniMax H3 Max Turbo', 568, 'giây', { api: 'minimax-h3-max-turbo', params: ['prompt', 'image_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV39', 'SV39 MiniMax H3 Pro', 568, 'giây', { api: 'minimax-h3-pro', params: ['prompt', 'image_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV21', 'SV21 MiniMax H3 RH Enhanced', 330, 'giây', { api: 'minimax-h3-rh-enhanced', params: ['prompt', 'p_duration', 'p_resolution', 'p_media_references__image_urls', 'p_aspect_ratio'] }),
    M('SV33', 'SV33 MiniMax H3 S8 720p', 1620, 'video', { api: 'minimax-h3-s8-720p', params: ['prompt', 'image_url', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV49', 'SV49 MiniMax H3 trọn gói', 1641, 'video', { api: 'minimax-h3-tron-goi', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'duration', 'upscale4k'] }),
    M('SV3', 'SV3 MiniMax H3 VIP 3', 495, 'giây', { api: 'minimax-h3-vip-3', params: [] }),
    M('SV3', 'SV3 MiniMax H3 VIP 4', null, 'video', { api: 'minimax-h3-vip-4', params: [] }),
    M('SV3', 'SV3 MiniMax H3 VIP 5', 338, 'giây', { api: 'minimax-h3-vip-5', params: [] }),
  ], [P(50000), IMG('image_urls', 'Ảnh đầu/cuối tham chiếu (tối đa 2)', 2), AR('9:16'), DUR(4, 30, 10),
    RES('720p', ['480p', '720p', '1080p', '2K', '4K']), { key: 'audio', label: 'Có âm thanh', type: 'toggle', default: true }, N(4)]),
  T(33, 'minimax-h3-max-turbo', 'tao-video', 'MiniMax H3 Max Turbo', 'MiniMax H3 Max Turbo 3–15 giây.', 'video', '/tools/minimax-h3-9184', 5, 0, [
    M('SV57', 'SV57 MiniMax H3 Max Turbo', 383, 'giây', { api: 'minimax-h3-10', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'], note: 'Kiểm kê: SV57 383/giây, 720p 728, 2K 547, 30s 601/giây; hết nhãn bảo trì.' }),
    M('SV39', 'SV39 MiniMax H3 Max Turbo', 568, 'giây', { api: 'minimax-h3-max-turbo', params: ['prompt', 'image_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV56', 'SV56 MiniMax H3 Max', 355, 'giây', { api: 'minimax-h3-max', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV63', 'SV63 MiniMax H3', 146, 'giây', { api: 'h3', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio', 'sound', 'duration'] }),
    M('SV18', 'SV18 MiniMax H3 2K Frames', 325, 'giây', { api: 'minimax-h3-2k-frames', params: ['prompt', 'image_urls', 'resolution', 'duration', 'audio'] }),
  ], [P(0), IMG('image_urls', 'Ảnh tham chiếu (tối đa 9)', 9), AUD('audio_urls', 'Audio tham chiếu (tối đa 3)', 3),
    AR('16:9'), DUR(3, 15, 5), RES('720p', ['480p', '720p', '1080p', '2K']), N(4)]),
  T(34, 'omni-flash-video', 'tao-video', 'Omni Flash Video', 'Gemini Omni 1.2 Flash, không upload ảnh mặt người thật.', 'video', '/tools/tao-video-gemini-omni-flash-gemini-omni-1-2-flash-toi-15-giay', 6, 0, [
    M('SV7', 'SV7 Gemini Omni 1.2 Flash', 473, 'video', { api: 'gemini-omni-1.2-flash', params: ['prompt', 'image_urls', 'duration', 'size', 'resolution'], note: '4K tới 837/video tùy độ dài.' }),
    M('SV25', 'SV25 Google Omni 1.2 Flash', 650, 'video', { api: 'google-omni-1.2-flash', params: ['prompt', 'mode', 'image_url', 'image_urls', 'video_url', 'ref_image_url', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV56', 'SV56 Gemini Omni 1.2 720p 15s', 3008, 'video', { api: 'omni-1.2-15s', params: ['prompt', 'image_urls', 'video_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV56', 'SV56 Omni 720p 10s', 3445, 'video', { api: 'omni-720p-10s', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'aspect_ratio', 'upscale4k'] }),
    M('SV3', 'SV3 Google Omni 1.2 Flash 4K', 2299, 'giây'),
  ], [P(0), IMG('image_urls', 'Ảnh tham chiếu (tối đa 3) — không dùng ảnh mặt người thật', 3), AR('16:9'), DUR(3, 15, 3),
    RES('720p', ['360p', '480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(35, 'veo-3-video', 'tao-video', 'Veo 3 Video', 'Google Veo 3.1 Lite/Fast, giọng nói 1/2.', 'video', '/tools/veo-3-1-lite-tiet-kiem', 14, 0, [
    M('SV59', 'SV59 Veo 3.1 Lite', 270, 'video', { api: 'veo-31-lite-cho', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'voice', 'voice_2', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV62', 'SV62 Veo 3.1 Lite', 540, 'video', { api: 'veo-31-lite', params: ['prompt', 'image_url', 'last_frame_url', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV56', 'SV56 Veo 3.1 Lite 720p', 1504, 'video', { api: 'veo-3.1-lite-720p', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'aspect_ratio', 'upscale4k'], isNew: true }),
    M('SV56', 'SV56 Veo 3.1 Lite 1080p', 2051, 'video', { api: 'veo-3.1-lite-1080p', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'aspect_ratio', 'upscale4k'], isNew: true }),
    M('SV63', 'SV63 Veo 3.1 Lite 1080p', 3281, 'video', { api: 'veo31-lite', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'resolution', 'aspect_ratio'], isNew: true }),
    M('SV20', 'SV20 Google Veo 3.1 Lite', 90, 'video', { api: 'google-veo-3.1', params: ['prompt', 'mode', 'image_urls', 'aspect_ratio', 'resolution', 'duration', 'audio'] }),
    M('SV20', 'SV20 Veo 3.1 Fast', 90, 'video', { api: 'veo-3.1-fast', params: ['prompt', 'mode', 'image_urls', 'aspect_ratio', 'resolution', 'duration', 'audio'] }),
    M('SV20', 'SV20 Veo 3.2 Fast', 90, 'video', { api: 'veo-3.2-fast', params: ['prompt', 'mode', 'image_urls', 'aspect_ratio', 'resolution', 'duration', 'audio'] }),
    M('SV3', 'SV3 Google Veo 3.1 Lite 1080p', 1315, 'video', { maint: true }),
    M('SV3', 'SV3 Google Veo 3.1 Fast 1080p', 1315, 'video', { maint: true }),
    M('SV3', 'SV3 Google Veo 3.1 4K', 6569, 'video', { maint: true }),
  ], [P(10000), IMG('image_url', 'Ảnh đầu (không bắt buộc)', 1), IMG('last_frame_url', 'Ảnh cuối (không bắt buộc)', 1),
    IMG('image_urls', 'Ảnh tham chiếu (tối đa 3)', 3),
    { key: 'voice', label: 'Giọng nói 1', type: 'text', maxLength: 200 }, { key: 'voice_2', label: 'Giọng nói 2', type: 'text', maxLength: 200 },
    AR('9:16'), DUR(4, 8, 4), RES('720p', ['720p', '1080p', '2K', '4K']), N(4)]),
  T(36, 'wan-3-video', 'tao-video', 'Wan 3.0 Video', 'Wan 3.0 đa cảnh, ảnh/video/audio tham chiếu.', 'video', '/tools/wan-3-0-ba12', 10, 0, [
    M('SV49', 'SV49 Wan 3.0', 492, 'giây', { api: 'wan-3.0', params: VID_STD, note: 'Chi phí form kiểm kê 1.477/3 giây ở 480p.' }),
    M('SV49', 'SV49 Wan 3.0 720p', 711, 'giây', { api: 'wan-3.0', params: VID_STD }),
    M('SV46', 'SV46 Wan 3.0 720p', 827, 'giây'),
    M('SV18', 'SV18 Wan 3.0 Omni', 927, 'giây', { isNew: true }),
    M('SV60', 'SV60 Wan 3.0', 3281, 'giây', { api: 'wan-30', params: ['prompt', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV29', 'SV29 Wan 3.0 Omni 1080p', 2700, 'video', { api: 'wan-3.0-omni', params: ['prompt', 'image_urls', 'video_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV29', 'SV29 Wan 3.0 Ảnh + âm thanh', 5400, 'video', { api: 'wan-3.0-am-thanh', params: ['prompt', 'image_url', 'audio_url', 'duration', 'upscale4k'], isNew: true }),
    M('SV19', 'SV19 Wan 3.0 Pro 1080p', 24063, 'video', { api: 'wan-3.0-pro-1080p', params: ['prompt', 'input_mode', 'image_urls', 'aspect_ratio', 'resolution'] }),
    M('SV63', 'SV63 Wan 3 720p theo lượt', 19137, 'video', { api: 'wan3-720p', params: VID_STD }),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 10)', 10), VID('video_urls', 'Video tham chiếu (tối đa 5)', 5),
    AUD('audio_urls', 'Âm thanh tham chiếu (tối đa 5)', 5), AR('16:9'), DUR(3, 15, 3), RES('480p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(37, 'wan-3-prime', 'tao-video', 'Wan 3.0 Prime', 'Wan 3.0 Prime ảnh/video/audio tham chiếu.', 'video', null, 3, 0, [
    M('SV46', 'SV46 Wan 3.0 Prime', 620, 'giây', { api: 'wan-3.0-prime', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'duration'], note: 'Chi phí form kiểm kê 3.101 (480p 5 giây).' }),
    M('SV21', 'SV21 Wan 3.0 Prime EVENT', 2160, 'giây'),
    M('SV29', 'SV29 Wan 3.0 Prime', 5400, 'video'),
  ], [P(4000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 9)', 9), VID('video_urls', 'Video tham chiếu', 5),
    AUD('audio_urls', 'Audio tham chiếu', 5), AR('16:9'), DUR(5, 30, 5), RES('480p', ['480p', '720p', '1080p']), N(4)]),
  T(38, 'happy-wan-prime', 'tao-video', 'Happy Wan Prime', 'HappyWan Prime video dài 4–45 giây.', 'video', null, 10, 0, [
    M('SV49', 'SV49 HappyWan Prime', 1025, 'giây', { api: 'happywan-prime', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV49', 'SV49 HappyWan Prime video dài 1080p', 1258, 'giây', { api: 'happywan-prime-dai', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV44', 'SV44 HappyWan Prime 1080p', 1476, 'giây'),
    M('SV18', 'SV18 HappyWan Prime Edit', 2132, 'giây', { api: 'happywan-prime-edit', params: ['prompt', 'video_url', 'resolution'] }),
    M('SV18', 'SV18 HappyWan Prime Extend', 15990, 'video', { api: 'happywan-prime-extend', params: ['prompt', 'video_url', 'resolution', 'duration'] }),
    M('SV49', 'SV49 HappyWan', 547, 'giây', { api: 'happywan', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV49', 'SV49 HappyWan trọn gói', 9842, 'video', { api: 'happywan-tron-goi', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV39', 'SV39 HappyWan Prime', 18463, 'video', { api: 'happywan-4.0', params: ['prompt', 'image_url', 'end_image_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'], maint: true, isNew: true }),
    M('SV36', 'SV36 HappyWan Prime', 29552, 'video'),
  ], [P(20000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 30)', 30), AUD('audio_urls', 'Âm thanh tham chiếu (tối đa 10)', 10),
    VID('video_urls', 'Video tham chiếu', 5), AR('16:9'), DUR(4, 45, 4), RES('480p', ['480p', '720p', '1080p']), N(4)]),
  T(39, 'happy-wan', 'tao-video', 'Happy Wan', 'HappyWan 720p video dài 4–45 giây.', 'video', null, 27, 0, [
    M('SV46', 'SV46 HappyWan Kênh 3', 726, 'giây', { api: 'happywan-kenh-2', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'duration'], note: 'api-docs mã happywan-kenh-2 sv46; kiểm kê gọi Kênh 3 726/giây.' }),
    M('SV14', 'SV14 HappyWan Giá Rẻ 720p', 477, 'giây', { api: 'happywan-1080p', params: ['image_urls', 'video_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV56', 'SV56 HappyWan 20–45s 720p', 875, 'giây', { isNew: true }),
    M('SV49', 'SV49 HappyWan Video dài 720p', 875, 'giây', { maint: true }),
    M('SV49', 'SV49 HappyWan 720p', 1017, 'giây', { api: 'happywan', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV60', 'SV60 HappyWan tiết kiệm 720p', 1148, 'giây', { api: 'happywan-tiet-kiem', params: ['prompt', 'image_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV48', 'SV48 HappyWan 720p', 1182, 'giây'), M('SV36', 'SV36 HappyWan 720p', 1209, 'giây'),
    M('SV46', 'SV46 HappyWan Kênh 2 720p', 1312, 'giây', { api: 'happywan-kenh-2', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV60', 'SV60 HappyWan 720p', 1640, 'giây', { isNew: true }),
    M('SV21', 'SV21 HappyWan 480p EVENT', 1080, 'giây', { api: 'happy-wan-480p-event', params: ['prompt', 'p_start_image_url', 'p_end_image_url', 'p_aspect_ratio', 'p_duration', 'p_media_references__image_urls', 'p_media_references__audio_urls', 'upscale4k'] }),
    M('SV63', 'SV63 HappyWan theo lượt', 15310, 'video', { api: 'happywan-luot', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV60', 'SV60 HappyWan trọn gói tiết kiệm', 14216, 'video', { api: 'happywan-tron-goi-tiet-kiem', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV18', 'SV18 HappyWan Extend', 7150, 'video', { api: 'happywan-extend', params: ['prompt', 'video_url', 'resolution', 'duration'] }),
    M('SV36', 'SV36 HappyWan (kênh g2016)', 26865, 'video', { api: 'happywan-g2016', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV36', 'SV36 HappyWan (kênh g443e)', 940, 'giây', { api: 'happywan-g443e', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV36', 'SV36 HappyWan (kênh g6a6f)', 29552, 'video', { api: 'happywan-g6a6f', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV36', 'SV36 HappyWan (kênh gabd3)', 10746, 'video', { api: 'happywan-gabd3', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV36', 'SV36 HappyWan (kênh gb57e)', 30895, 'video', { api: 'happywan-gb57e', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV63', 'SV63 HappyWan 480p', 17606, 'video', { api: 'tj-happywan-480p', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
    M('SV63', 'SV63 HappyWan 720p', 30619, 'video', { api: 'tj-happywan-720p', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'] }),
  ], [P(4000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 9)', 9), VID('video_urls', 'Video tham chiếu', 5),
    AUD('audio_urls', 'Audio tham chiếu', 5), AR('16:9'), DUR(4, 45, 5), RES('720p', ['480p', '720p', '1080p']), N(4)]),
  T(40, 'muse-video', 'tao-video', 'Muse Video', 'Muse Video 5–60 giây.', 'video', null, 3, 0, [
    M('SV49', 'SV49 Muse Video', 164, 'giây'),
    M('SV48', 'SV48 Muse Video', 547, 'giây', { isNew: true }),
    M('SV62', 'SV62 Muse Video trọn gói', 2734, 'video', { isNew: true }),
  ], [P(4000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 8)', 8), VID('video_urls', 'Video tham chiếu (tối đa 1)', 1),
    AUD('audio_urls', 'Âm thanh tham chiếu (tối đa 1)', 1), AR('16:9'), DUR(5, 60, 5), RES('Gốc', ['Gốc', '720p', '1080p']), N(4)],
  'chua-co-api: 3 model SV49/SV48/SV62 của Muse Video không tìm thấy trong api-docs, mở web Nov AI để tạo'),
  T(41, 'muse-video-2', 'tao-video', 'Muse Video 2.0', 'Muse Video 2 khung đầu/cuối + tham chiếu, điều cần tránh, phong cách.', 'video', null, 15, 0, [
    M('SV59', 'SV59 Muse Video 2', 135, 'video', { api: 'muse-video-8', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'], note: 'Từ 135 Credit/video 3 giây. Mã muse-video-8 sv59 theo app hiện tại; api-docs không liệt kê mã này.' }),
    M('SV58', 'SV58 Muse Video 2', 23, 'giây', { api: 'muse-video-7', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'duration', 'upscale4k'], isNew: true, note: 'api-docs payload muse-video sv58 route_id muse-video-7, 91 Credit/4 giây.' }),
    M('SV56', 'SV56 Muse Video 2 5–60s', 219, 'giây', { api: 'muse-video-2-60s', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'], isNew: true }),
    M('SV33', 'SV33 Muse 2 S8 720p', 270, 'giây', { api: 'muse-2-s8-720p', params: ['prompt', 'image_url', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'], maint: true, isNew: true }),
    M('SV63', 'SV63 Muse V2 720p', 328, 'giây', { api: 'muse-v2-720p', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV57', 'SV57 Muse Video 2.3', 437, 'giây', { api: 'muse-video-2.3', params: ['prompt', 'image_urls', 'video_urls', 'audio_urls', 'video_mode', 'aspect_ratio', 'duration', 'upscale4k'], isNew: true }),
    M('SV63', 'SV63 Muse V2 1080p', 437, 'giây', { api: 'muse-v2-1080p', params: ['prompt', 'image_url', 'last_frame_url', 'image_urls', 'video_urls', 'audio_urls', 'resolution', 'aspect_ratio', 'duration'], isNew: true }),
    M('SV14', 'SV14 Muse Video 2.4 20 ảnh + 10 âm thanh', 1193, 'giây', { api: 'muse-video-2.4', params: ['image_urls', 'audio_urls', 'prompt', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV47', 'SV47 Muse Video 2', 205, 'video', { api: 'muse-video-2', params: ['mode', 'prompt', 'image_url', 'last_frame_url', 'image_urls', 'audio_url', 'video_url', 'length', 'style', 'aspect_ratio', 'duration', 'upscale4k'], maint: true }),
    M('SV51', 'SV51 Muse Video Pro', 446, 'video', { api: 'muse-video-pro', params: ['prompt', 'image_url', 'image_urls', 'aspect_ratio', 'upscale4k'] }),
    M('SV18', 'SV18 Muse Video 2.2', 1820, 'video', { api: 'muse-video-2.2', params: ['prompt', 'image_urls', 'resolution', 'duration', 'aspect_ratio', 'audio'], note: 'Từ 1.820 Credit/4 giây.' }),
    M('SV63', 'SV63 Muse 2.2', 437, 'giây', { api: 'muse-2.2', params: VID_STD }),
    M('SV60', 'SV60 Muse trọn gói', 1641, 'video', { api: 'muse-tron-goi', params: VID_STD }),
    M('SV18', 'SV18 Muse 60s', 10270, 'video', { api: 'muse-60s', params: ['prompt', 'image_urls', 'resolution', 'aspect_ratio', 'audio'] }),
  ], [P(8000), IMG('image_url', 'Ảnh khung đầu (không bắt buộc)', 1), IMG('last_frame_url', 'Ảnh khung cuối (không bắt buộc)', 1),
    IMG('image_urls', 'Ảnh tham chiếu (tối đa 20)', 20), VID('video_urls', 'Video tham chiếu (tối đa 5)', 5),
    AUD('audio_urls', 'Âm thanh tham chiếu (tối đa 5)', 5),
    { key: 'negative_prompt', label: 'Điều cần tránh', type: 'textarea', maxLength: 1000 },
    { key: 'style', label: 'Phong cách', type: 'text', maxLength: 200 },
    AR('9:16'), DUR(3, 60, 3), RES('720p', ['480p', '720p', '1080p']), N(4)]),
  T(42, 'video-doc-quyen', 'tao-video', 'Video độc quyền', 'Video độc quyền tốc độ nhanh tối đa 20 giây.', 'video', null, 6, 0, [
    M('SV4', 'SV4 Video độc quyền', 11, 'giây', { api: 'cinema-video-5-20s', params: ['prompt', 'duration', 'resolution', 'aspect_ratio', 'image_urls', 'end_image_url'], isNew: true, note: 'api-docs cinema-video-5-20s sv4: 720p/1080p 108 Credit/10 giây ≈ 11/giây khớp kiểm kê.' }),
  ], [P(6000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 4)', 4), IMG('end_image_url', 'Ảnh khung cuối (không bắt buộc)', 1),
    AR('16:9'), DUR(5, 20, 10), RES('720p', ['720p', '1080p', '2K', '4K']), N(4)]),
  T(43, 'magi-video', 'tao-video', 'Magi Video', 'MAGI-2 video 1080p.', 'video', null, 7, 0, [
    M('SV60', 'SV60 MAGI-2 trọn gói', 11482, 'video', { api: 'magi-2.3', params: VID_STD, isNew: true }),
    M('SV21', 'SV21 MAGI-2 EVENT', 1500, 'giây', { api: 'magi-2-fhd', params: ['prompt', 'p_start_image_url', 'p_end_image_url', 'p_duration', 'p_media_references__image_urls', 'p_media_references__video_urls', 'p_media_references__audio_urls', 'p_aspect_ratio', 'upscale4k'], isNew: true }),
    M('SV21', 'SV21 MAGI-2', 3000, 'giây', { api: 'magi-2', params: ['prompt', 'p_aspect_ratio', 'p_duration', 'p_generate_audio', 'p_start_image_url', 'p_end_image_url', 'p_media_references__image_urls', 'p_media_references__video_urls', 'p_media_references__audio_urls', 'p_resolution', 'upscale4k'] }),
    M('SV39', 'SV39 MAGI-2 1080p', 799, 'giây', { api: 'magi-2.2', params: ['prompt', 'image_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV33', 'SV33 MAGI-2 1080p', 22950, 'video', { api: 'magi-2-1080p', params: ['prompt', 'image_url', 'end_image_url', 'image_urls', 'video_urls', 'audios_url', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV33', 'SV33 MAGI-2 S8 1080p', 17415, 'video', { api: 'magi-2-s8-1080p', params: ['prompt', 'image_url', 'image_urls', 'aspect_ratio', 'duration', 'upscale4k'] }),
    M('SV63', 'SV63 MAGI-2.5', 16403, 'video', { api: 'magi-2.5', params: VID_STD }),
  ], [P(15000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 10)', 10), VID('video_urls', 'Video tham chiếu', 5),
    AUD('audio_urls', 'Audio tham chiếu', 5), AR('16:9'), DUR(4, 18, 5), RES('1080p', ['720p', '1080p', '2K', '4K']), N(4)],
  'api', 'Form kiểm kê đầu ghi SV39 799/giây bảo trì, hộp Đổi ghi SV60 trọn gói 11.482 hoạt động — mặc định SV60.'),
  T(44, 'pixverse-video', 'tao-video', 'PixVerse Video', 'PixVerse V7 video 4–60 giây.', 'video', null, 6, 0, [
    M('SV60', 'SV60 PixVerse V7', 601, 'giây', { api: 'pixverse-v7', apiServer: 'sv49', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'], isNew: true, note: 'Kiểm kê ghi SV60 V7 601/giây, chi phí 2.406; api-docs pixverse-v7 sv49 480p 601/giây — lệch server.' }),
    M('SV63', 'SV63 PixVerse 720p', 984, 'giây', { isNew: true }),
    M('SV20', 'SV20 PixVerse 720p', 1063, 'giây'),
    M('SV49', 'SV49 PixVerse 720p', 1203, 'giây', { api: 'pixverse-v7', params: ['prompt', 'image_urls', 'audio_urls', 'aspect_ratio', 'resolution', 'duration'] }),
    M('SV21', 'SV21 PixVerse EVENT', 1920, 'giây'),
    M('SV18', 'SV18 PixVerse', 4290, 'video'),
  ], [P(10000), IMG('image_urls', 'Ảnh tham chiếu (tối đa 30)', 30), VID('video_urls', 'Video tham chiếu (tối đa 5)', 5),
    AUD('audio_urls', 'Audio tham chiếu (tối đa 5)', 5), AR('16:9'), DUR(4, 60, 4), RES('480p', ['480p', '720p', '1080p', '2K']), N(4)]),
  T(45, 'van-ban-thanh-video', 'tao-video', 'Văn bản thành video', 'Tạo video từ văn bản, không file tham chiếu.', 'video', null, 2, 0, [
    M('SV26', 'SV26 Văn bản thành video dài 15s', 199, 'video', { api: 'grok-video-van-ban', params: ['prompt', 'aspect_ratio', 'duration', 'resolution'], note: 'Kiểm kê ghi 199/video; api-docs 720p 99, 1080p 149, 2K/4K cao hơn — estimate thật quyết định.' }),
    M('SV47', 'SV47 Muse Video 2', 205, 'video', { api: 'muse-video-2', params: ['mode', 'prompt', 'image_url', 'last_frame_url', 'image_urls', 'audio_url', 'video_url', 'length', 'style', 'aspect_ratio', 'duration', 'upscale4k'], maint: true }),
  ], [P(0), AR('9:16', ['9:16', '16:9', '1:1']), DUR(6, 15, 6), RES('720p', ['720p', '1080p', '2K', '4K']), N(4)]),
  T(46, 'tao-video-da-model', 'tao-video', 'Tạo video đa model', 'Runway Gen-4.5 và MiniMax H3 VIP.', 'video', null, 5, 0, [
    M('SV21', 'SV21 Runway Gen-4.5', 120, 'giây', { api: 'runway-gen-4.5', params: ['prompt', 'p_size', 'p_duration', 'p_input_image_url', 'upscale4k'], note: 'Chi phí form kiểm kê 720 (5 giây 1280×720).' }),
    M('SV3', 'SV3 MiniMax H3 VIP 5', 338, 'giây', { api: 'minimax-h3-vip-5', params: [], isNew: true }),
    M('SV3', 'SV3 MiniMax H3 VIP 3', 495, 'giây', { api: 'minimax-h3-vip-3', params: [], isNew: true }),
  ], [P(1000), IMG('image_url', 'Ảnh khung đầu (không bắt buộc)', 1),
    { key: 'p_size', label: 'Kích thước', type: 'select', default: '1280×720', options: opt(['1280×720', '720×1280']) },
    AR('16:9'), DUR(5, 10, 5), N(4)]),

  /* ===== Chinh sua Video 47-49 + Motion 50-51 ===== */
  T(47, 'upscale-video-4k', 'chinh-sua-video', 'SV10 Upscale Video 4K', 'Nâng nét video 4K, MP4/MOV/WEBM/MKV tối đa 182 giây/2GB.', 'video', null, 1, 0, [
    M('SV10', 'SV10 Làm nét video 4K', 270, 'video', { api: 'video-upscale-4k', params: ['video_url'], note: 'Kiểm kê ghi 270; api-docs đơn giá 27 Credit/giây — estimate thật theo độ dài video.' }),
  ], [VID('video_url', 'Video cần nâng nét 4K (tối đa 182 giây)', 1, true), N(4)]),
  T(48, 'upscale-video-2k', 'chinh-sua-video', 'SV10 Upscale Video 2K', 'Nâng nét video 2K, tối đa 320 giây/2GB.', 'video', null, 1, 0, [
    M('SV10', 'SV10 Làm nét video 2K', 135, 'video', { api: 'video-upscale-2k', params: ['video_url'], note: 'Kiểm kê ghi 135; api-docs đơn giá 14 Credit/giây.' }),
  ], [VID('video_url', 'Video cần nâng nét 2K (tối đa 320 giây)', 1, true), N(4)]),
  T(49, 'minimax-h3-nang-chat-luong', 'chinh-sua-video', 'SV63 MiniMax H3 nâng chất lượng nhanh', 'Nâng chất lượng video tối đa 15 giây bằng MiniMax H3.', 'video', null, 1, 0, [
    M('SV63', 'SV63 MiniMax H3 nâng chất lượng nhanh', 1641, 'video', { api: 'h3-enhance-fast', params: ['video_urls', 'upscale4k'] }),
  ], [VID('video_urls', 'Video cần nâng chất lượng (tối đa 15 giây)', 1, true),
    RES('Gốc', ['Gốc', '720p', '1080p', '2K', '4K']), N(4)]),
  T(50, 'motion-control', 'motion', 'Motion Control', 'Thay nhân vật theo video mẫu tối đa 25 giây.', 'video', null, 9, 0, [
    M('SV57', 'SV57 Motion Thay nhân vật', 27, 'giây', { api: 'motion-thay-nguoi', params: ['image_url', 'video_url', 'prompt', 'aspect_ratio', 'resolution'], note: 'Chi phí form kiểm kê 1.149 (480p/video theo api-docs).' }),
    M('SV57', 'SV57 Motion Thay người và nền', 27, 'giây', { api: 'motion-thay-nguoi-va-nen', params: ['image_url', 'video_url', 'prompt', 'aspect_ratio', 'resolution'] }),
    M('SV57', 'SV57 Motion H3 thủ công', 1313, 'video', { api: 'motion-h3-thu-cong', params: ['video_url', 'image_urls', 'prompt', 'aspect_ratio', 'resolution'] }),
    M('SV57', 'SV57 Motion H3 tự động', 1477, 'video', { api: 'motion-h3-tu-dong', params: ['video_url', 'image_urls', 'prompt', 'aspect_ratio', 'resolution'] }),
    M('SV29', 'SV29 Motion Control V3 720p', 27, 'giây', { api: 'motion-control-v3', params: ['image_url', 'video_url', 'resolution'], desc: 'Sao chép chuẩn xác chuyển động cơ thể, vũ đạo & biểu cảm từ video mẫu sang nhân vật ảnh bằng Motion Control V3. Ảnh + video mẫu tối đa 15 giây — chống nhòe nền, giữ khung hình mượt mà, chuyển đổi trực tiếp từ ảnh gốc, nhận video tham chiếu để thay nhân vật theo đúng chuyển động.', note: 'api-docs: 720p 2.700/video, 2K 14/giây, 4K 27/giây.' }),
    M('SV29', 'SV29 Motion Control V3 30s', 5400, 'video', { api: 'motion-control-v3-30s', params: ['image_url', 'video_url', 'upscale4k'] }),
    M('SV1', 'SV1 VAE Motion Control', 1950, 'video', { api: 'vae-motion-control', params: ['option', 'image_url', 'video_url', 'prompt'], desc: 'Thay nhân vật theo video mẫu tối đa 25 giây. Cần ảnh nhân vật + video mẫu; nhân vật trong ảnh sẽ diễn lại chuyển động, biểu cảm và góc máy của video mẫu.' }),
    M('SV1', 'SV1 VAE Motion Control 1080p', 1950, 'video', { api: 'vae-motion-control-1080p', params: ['option', 'image_url', 'video_url', 'prompt'], desc: 'Thay nhân vật theo video mẫu tối đa 25 giây, xuất 1080p. Cần ảnh nhân vật + video mẫu; nhân vật trong ảnh sẽ diễn lại chuyển động, biểu cảm và góc máy của video mẫu.' }),
    M('SV18', 'SV18 Motion Control', 3380, 'video', { api: 'motion-control', params: ['prompt', 'image_urls', 'image_mode', 'resolution', 'duration', 'aspect_ratio', 'audio'] }),
  ], [IMG('image_url', 'Ảnh nhân vật', 1, true), VID('video_url', 'Video mẫu (tối đa 25 giây)', 1, true),
    Popt(2000), AR('9:16'), RES('480p', ['480p', '720p', '1080p', '2K', '4K']), N(4)]),
  T(51, 'kling-motion-control', 'motion', 'Kling Motion Control', 'Sao chép chuyển động Kling 2.6/3.0, cặp ảnh + video hoặc link TikTok/Douyin/MP4.', 'video', null, 6, 0, [
    M('SV1', 'SV1 Kling 2.6 Motion Control 1080p', 1300, 'video', { api: 'motion-2.6', params: ['image_url', 'video_url', 'prompt', 'upscale4k'], note: 'Tối đa 8 giây, video mẫu dài 13 giây theo kiểm kê; có thể chờ lâu không hủy được.' }),
    M('SV1', 'SV1 Kling 3.0 Motion Control', 1300, 'video', { api: 'motion-3.0', params: ['image_url', 'video_url', 'prompt', 'upscale4k'] }),
    M('SV21', 'SV21 Kling 2.6 Motion Control', 1320, 'giây', { api: 'kling-2.6-motion-control', params: ['prompt', 'p_mode', 'p_character_orientation', 'p_image_references_url', 'p_input_video_url', 'p_background_source', 'upscale4k'] }),
    M('SV21', 'SV21 Kling 3.0 Motion Control', 1890, 'giây', { api: 'kling-3.0-motion-control', params: ['p_mode', 'p_character_orientation', 'p_image_references_url', 'p_input_video_url', 'upscale4k'] }),
    M('SV1', 'SV1 VAE Motion Control 13s', 1950, 'video', { api: 'vae-motion-control', params: ['option', 'image_url', 'video_url', 'prompt'] }),
    M('SV1', 'SV1 VAE Motion Control 1080p 8s', 1950, 'video', { api: 'vae-motion-control-1080p', params: ['option', 'image_url', 'video_url', 'prompt'] }),
  ], [IMG('image_url', 'Ảnh nhân vật', 1, true), VID('video_url', 'Video chuyển động mẫu', 1, true),
    { key: 'video_link', label: 'Hoặc link TikTok/Douyin/MP4 (không bắt buộc)', type: 'link', maxLength: 500 },
    Popt(2000), RES('Gốc', ['Gốc', '720p', '1080p', '2K', '4K']), N(4)],
  'api', 'Form web nhận nhiều cặp ảnh+video; app gửi một cặp mỗi lượt.'),
  /* ===== Giong noi 52-56 + Am nhac 57-60 ===== */
  T(52, 'van-ban-thanh-giong-noi', 'giong-noi', 'Văn bản thành giọng nói', 'Giọng đọc CapCut 145 giọng, văn bản tối đa 5.000 ký tự.', 'audio', null, 8, 0, [
    M('SV3', 'SV3 CapCut Giọng đọc', 150, '1000 ký tự', { api: 'tts', params: ['voice', 'text', 'voice_2', 'speed'], note: 'Form kiểm kê 150/1.000 ký tự tối thiểu 100; api-docs tts sv3 ghi 100/1.000 ký tự.' }),
    M('SV22', 'SV22 CapCut Đa ngôn ngữ', 17, '1000 ký tự', { api: 'tts-2-sv22', params: ['voice', 'text', 'speed', 'emotion', 'format', 'srt', 'pause_custom', 'pause_dot', 'pause_comma', 'pause_semi', 'pause_newline'], note: 'Hộp Đổi kiểm kê ghi 17/1.000 ký tự; api-docs ghi 135–270/1.000 ký tự.' }),
    M('SV21', 'SV21 CapCut Voice', 120, 'lượt', { api: 'capcut-voice', params: ['prompt', 'p_voice_id', 'p_language_code', 'p_speed', 'p_pitch', 'p_export_transcript'] }),
    M('SV25', 'SV25 Voice Over', 296, 'lượt', { api: 'voice-over', params: ['voice', 'text'] }),
    M('SV25', 'SV25 ElevenLabs Voice', 40, '1000 ký tự', { api: 'elevenlabs-voice', params: ['voice', 'text', 'language', 'model_variant', 'speed', 'advanced', 'stability', 'similarity', 'style'] }),
  ], [{ key: 'text', label: 'Văn bản cần đọc', type: 'textarea', required: true, maxLength: 5000 },
    { key: 'voice', label: 'Giọng đọc (145 giọng, mặc định Nhỏ Ngọt Ngào)', type: 'text', required: true, default: 'Nhỏ Ngọt Ngào', maxLength: 120 },
    { key: 'voice_2', label: 'Mã giọng thứ hai (không bắt buộc)', type: 'text', maxLength: 120 },
    { key: 'speed', label: 'Tốc độ đọc', type: 'number', min: 0.5, max: 2, default: 1, decimal: true }]),
  T(53, 'elevenlabs-voice-tool', 'giong-noi', 'Elevenlabs Voice', 'Nhân bản/đọc giọng ElevenLabs, văn bản tối đa 40.000 ký tự.', 'audio', null, 6, 0, [
    M('SV21', 'SV21 ElevenLabs TTS Backup', 3, '1000 ký tự', { api: 'elevenlabs', params: ['prompt', 'p_voice_id', 'p_model_id', 'p_stability', 'p_similarity_boost', 'p_style', 'p_speed', 'p_language_code'], note: 'api-docs ghi 3 Credit/lượt.' }),
    M('SV21', 'SV21 ElevenLabs v3', 108, 'lượt', { api: 'elevenlabs-v3', params: ['prompt', 'p_voice_id', 'p_language_code', 'p_stability', 'p_speed', 'p_export_transcript'] }),
    M('SV21', 'SV21 ElevenLabs v3 Conversational', 60, 'lượt', { api: 'elevenlabs-v3-conversational', params: ['prompt', 'p_voice_id', 'p_language_code', 'p_stability', 'p_similarity_boost', 'p_use_speaker_boost', 'p_speed', 'p_export_transcript'] }),
    M('SV21', 'SV21 ElevenLabs v4', 144, 'lượt', { api: 'elevenlabs-v4', params: ['prompt', 'p_voice_id', 'p_language_code', 'p_stability', 'p_similarity_boost', 'p_speed', 'p_export_transcript'] }),
    M('SV21', 'SV21 ElevenLabs v4 Turbo', 120, 'lượt', { api: 'elevenlabs-v4-turbo', params: ['prompt', 'p_voice_id', 'p_language_code', 'p_stability', 'p_similarity_boost', 'p_speed', 'p_export_transcript'] }),
    M('SV25', 'SV25 ElevenLabs Voice', 40, '1000 ký tự', { api: 'elevenlabs-voice', params: ['voice', 'text', 'language', 'model_variant', 'speed', 'advanced', 'stability', 'similarity', 'style'] }),
  ], [{ key: 'prompt', label: 'Văn bản cần đọc', type: 'textarea', required: true, maxLength: 40000 },
    { key: 'p_voice_id', label: 'Giọng đọc', type: 'text', required: true, default: 'Bella', maxLength: 120 },
    { key: 'p_model_id', label: 'Phiên bản model', type: 'select', default: 'v4', options: opt(['v3', 'v4', 'v4-turbo']) },
    { key: 'p_stability', label: 'Độ ổn định (stability)', type: 'number', min: 0, max: 100, default: 50 },
    { key: 'p_similarity_boost', label: 'Độ giống giọng (similarity)', type: 'number', min: 0, max: 100, default: 75 },
    { key: 'p_style', label: 'Phong cách (style)', type: 'number', min: 0, max: 100, default: 0 },
    { key: 'p_speed', label: 'Tốc độ', type: 'number', min: 0.7, max: 1.2, default: 1, decimal: true },
    { key: 'p_language_code', label: 'Mã ngôn ngữ', type: 'text', default: 'vi', maxLength: 20 }]),
  T(54, 'minimax-hoi-thoai', 'giong-noi', 'SV21 MiniMax Hội thoại nhiều giọng', 'Hội thoại nhiều người nói A/B bằng MiniMax Speech 2.8 HD.', 'audio', null, 1, 0, [
    M('SV21', 'SV21 MiniMax Hội thoại nhiều giọng', 6, 'lượt', { api: 'minimax-hoi-thoai-nhieu-giong', params: ['prompt', 'p_speaker_1_name', 'p_speaker_1_voice', 'p_speaker_2_name', 'p_speaker_2_voice', 'p_speaker_3_name', 'p_speaker_3_voice', 'p_speaker_4_name', 'p_speaker_4_voice', 'p_model_id', 'p_language_code', 'p_pause_between_turns', 'p_speed', 'p_pitch', 'p_vol'] }),
  ], [{ key: 'prompt', label: 'Kịch bản hội thoại', type: 'textarea', required: true, maxLength: 20000 },
    { key: 'p_speaker_1_name', label: 'Tên người nói 1 (A)', type: 'text', default: 'A', maxLength: 60 },
    { key: 'p_speaker_1_voice', label: 'Giọng người nói 1', type: 'text', default: 'Deep Storyteller', maxLength: 120 },
    { key: 'p_speaker_2_name', label: 'Tên người nói 2 (B)', type: 'text', default: 'B', maxLength: 60 },
    { key: 'p_speaker_2_voice', label: 'Giọng người nói 2', type: 'text', maxLength: 120 },
    { key: 'p_speaker_3_voice', label: 'Giọng người nói 3 (không bắt buộc)', type: 'text', maxLength: 120 },
    { key: 'p_speaker_4_voice', label: 'Giọng người nói 4 (không bắt buộc)', type: 'text', maxLength: 120 },
    { key: 'p_model_id', label: 'Model giọng', type: 'select', default: 'Speech 2.8 HD', options: opt(['Speech 2.8 HD', 'Speech 2.8 Turbo']) },
    { key: 'p_language_code', label: 'Ngôn ngữ', type: 'text', default: 'Vietnamese', maxLength: 40 },
    { key: 'p_speed', label: 'Tốc độ', type: 'number', min: 0.5, max: 2, default: 1, decimal: true },
    { key: 'p_pitch', label: 'Cao độ', type: 'number', min: -12, max: 12, default: 0 },
    { key: 'p_vol', label: 'Âm lượng', type: 'number', min: 0.01, max: 10, default: 1, decimal: true }]),
  T(55, 'seed-audio-giong-doc', 'giong-noi', 'SV14 Giọng đọc Seed Audio 1.5', 'Giọng đọc Seed Audio 1.5 (Queen).', 'audio', null, 1, 0, [
    M('SV14', 'SV14 Seed Audio 1.5 Voiceover', 1000, 'lượt', { api: 'seed-audio-voiceover', params: ['voice', 'text'], note: 'Kiểm kê ghi chi phí theo lựa chọn; api-docs ghi 1.000/lượt.' }),
  ], [{ key: 'text', label: 'Văn bản cần đọc', type: 'textarea', required: true, maxLength: 4000 },
    { key: 'voice', label: 'Giọng đọc', type: 'text', required: true, default: 'Queen', maxLength: 120 }]),
  T(56, 'seed-audio-mo-ta', 'giong-noi', 'SV14 Tạo âm thanh Seed Audio 1.5', 'Tạo âm thanh theo mô tả Seed Audio 1.5.', 'audio', null, 1, 0, [
    M('SV14', 'SV14 Seed Audio 1.5 Omni', 1000, 'lượt', { api: 'seed-audio-omni', params: ['text', 'output_seconds', 'omni_voice'], note: 'Kiểm kê ghi chi phí sau khi nhập; api-docs ghi 1.000/lượt.' }),
  ], [{ key: 'text', label: 'Mô tả âm thanh', type: 'textarea', required: true, maxLength: 4000 },
    { key: 'output_seconds', label: 'Độ dài (giây)', type: 'number', min: 1, max: 60, default: 15 },
    { key: 'omni_voice', label: 'Giọng', type: 'text', default: 'Tự chọn', maxLength: 120 }]),
  T(57, 'sang-tac-nhac-sv1', 'am-nhac', 'SV1 Sáng tác nhạc AI', 'Sáng tác nhạc Suno V1/MiniMax Music 2.6/Lyria 2, bài khoảng 3 phút có lời.', 'music', null, 3, 0, [
    M('SV1', 'SV1 Suno V1', 1950, 'bài', { api: 'text-to-music', params: ['model_variant', 'prompt', 'instrumental'], extra: { model_variant: 'Suno V1' } }),
    M('SV1', 'SV1 MiniMax Music 2.6', 1950, 'bài', { api: 'text-to-music', params: ['model_variant', 'prompt', 'instrumental'], extra: { model_variant: 'MiniMax Music 2.6' }, note: 'Giá từng lựa chọn không hiện trong kiểm kê; dùng giá Suno V1 mặc định, estimate thật quyết định.' }),
    M('SV1', 'SV1 Lyria 2', 1950, 'bài', { api: 'text-to-music', params: ['model_variant', 'prompt', 'instrumental'], extra: { model_variant: 'Lyria 2' } }),
  ], [P(0, 'Mô tả bài hát'),
    { key: 'genre', label: 'Thể loại', type: 'select', default: 'Ballad', options: opt(['Ballad', 'Pop', 'Acoustic', 'Rap', 'EDM', 'Lo-fi', 'Bolero']) },
    { key: 'lyrics', label: 'Lời bài hát (không bắt buộc)', type: 'textarea', maxLength: 5000 },
    { key: 'instrumental', label: 'Chỉ nhạc nền (không lời)', type: 'toggle', default: false }]),
  T(58, 'sang-tac-nhac-ngan', 'am-nhac', 'Sáng tác nhạc AI', 'Tạo nhạc ngắn 30 giây.', 'music', null, 4, 0, [
    M('SV7', 'SV7 Nhạc ngắn 30s', 405, 'bản', { api: 'jingle-30s', params: ['prompt', 'lyrics_mode', 'lyrics', 'n', 'title'] }),
    M('SV7', 'SV7 Bài hát AI Pro', 608, 'bản', { api: 'song-pro', params: ['prompt', 'lyrics_mode', 'lyrics', 'n', 'title'] }),
    M('SV7', 'SV7 Bài hát AI 3.5', 608, 'bản', { api: 'song-v3.5', params: ['prompt', 'lyrics_mode', 'lyrics', 'n', 'title'] }),
  ], [P(2000, 'Mô tả bài nhạc'),
    { key: 'lyrics_mode', label: 'Lời bài hát', type: 'select', default: 'Tự chọn', options: opt(['Tự chọn', 'Tự nhập lời', 'Chỉ nhạc nền']) },
    { key: 'lyrics', label: 'Lời tự nhập (không bắt buộc)', type: 'textarea', maxLength: 5000 },
    N(4, 1), { key: 'title', label: 'Tên bài (không bắt buộc)', type: 'text', maxLength: 120 }]),
  T(59, 'elevenlabs-sfx', 'am-nhac', 'SV21 ElevenLabs SFX', 'Tạo hiệu ứng âm thanh ElevenLabs.', 'music', null, 1, 0, [
    M('SV21', 'SV21 ElevenLabs Sound Effects', 315, 'lượt', { api: 'elevenlabs-sound-effects', params: ['prompt', 'p_duration_seconds', 'p_prompt_influence'] }),
  ], [P(450, 'Mô tả hiệu ứng âm thanh'),
    { key: 'p_duration_seconds', label: 'Độ dài (giây)', type: 'number', min: 1, max: 30, default: 5 },
    { key: 'p_prompt_influence', label: 'Mức bám mô tả', type: 'number', min: 0, max: 1, default: 0.3, decimal: true }]),
  T(60, 'tao-nhac-sv25', 'am-nhac', 'SV25 Tạo nhạc AI', 'Tạo nhạc theo mô tả/lời không giới hạn.', 'music', null, 1, 0, [
    M('SV25', 'SV25 Tạo nhạc AI', 296, 'lượt', { api: 'music', params: ['prompt'] }),
  ], [P(0, 'Mô tả bài nhạc (gồm lời nếu có)')]),

  /* ===== Ban hang 61-70 ===== */
  T(61, 'video-review-15s', 'ban-hang', 'SV26 Video Review tối đa 15s', 'Video review sản phẩm tối đa 15 giây, dọc 9:16.', 'sales', null, 2, 0, [
    M('SV26', 'SV26 Video Review tối đa 15s', 99, 'video', { api: 'grok-video-van-ban', params: ['prompt', 'aspect_ratio', 'duration', 'resolution'], note: 'Kiểm kê: SV26 99/video, chung form với công cụ 45. Model video-review-grok của app bán hàng cũ giá 350–804, không khớp giá 99 này.' }),
    M('SV47', 'SV47 Muse Video 2', 205, 'video', { api: 'muse-video-2', params: ['mode', 'prompt', 'image_url', 'last_frame_url', 'image_urls', 'audio_url', 'video_url', 'length', 'style', 'aspect_ratio', 'duration', 'upscale4k'], maint: true }),
  ], salesFields([DUR(6, 15, 10), GENDER, AGE, ACCENT]),
  'api', 'Phần Bán hàng nằm ngay trong app Nov AI này (app Tạo video bán hàng riêng đã xóa ở v2.0.33).'),
  T(62, 'video-review-san-pham-sv1', 'ban-hang', 'SV1 Video review sản phẩm', 'Người Việt review sản phẩm 15 giây 1080p, bối cảnh trong nhà.', 'sales', null, 1, 0, [
    M('SV1', 'SV1 Video review sản phẩm', 1300, 'video', { api: 'tool-ban-hang', params: ['image_url', 'character_image_url', 'tbh_product_name', 'tbh_gender', 'tbh_age', 'tbh_context', 'tbh_context_text', 'tbh_style', 'tbh_accent', 'tbh_shot_type', 'tbh_display_mode', 'tbh_product_desc', 'tbh_custom_dialogue', 'upscale4k'] }),
  ], salesFields([IMG('character_image_url', 'Ảnh nhân vật (không bắt buộc)', 1), GENDER, AGE, CONTEXT,
    { key: 'tbh_accent', label: 'Giọng nói', type: 'select', default: 'north', options: [{ value: 'north', label: 'Giọng Bắc' }, { value: 'south', label: 'Giọng Nam' }] },
    { key: 'tbh_shot_type', label: 'Kiểu quay', type: 'select', default: 'oneshot', options: [{ value: 'oneshot', label: 'One shot' }, { value: 'broll', label: 'Trám cảnh B-roll' }] },
    DISPLAY, DUR(15, 15, 15)])),
  T(63, 'video-review-30s', 'ban-hang', 'SV26 Video Review tối đa 30s', 'Video review sản phẩm tối đa 30 giây, giữ trang phục, giọng tham chiếu.', 'sales', null, 8, 0, SALES8,
    salesFields([IMG('image2_url', 'Ảnh sản phẩm thứ hai (không bắt buộc)', 1),
      IMG('character_image_url', 'Ảnh nhân vật (không bắt buộc)', 1), IMG('scene_image_url', 'Ảnh bối cảnh (không bắt buộc)', 1),
      { key: 'tbh_outfit', label: 'Trang phục', type: 'select', default: 'keep', options: [{ value: 'keep', label: 'Giữ trang phục' }, { value: 'occasion', label: 'Đổi theo dịp' }] },
      DUR(10, 30, 10), GENDER, AGE, DISPLAY, CONTEXT, ACCENT,
      AUD('tbh_ref_voice_url', 'Giọng tham chiếu 5–25 giây (không bắt buộc)', 1),
      { key: 'tbh_shot_type', label: 'Kiểu quay', type: 'select', default: 'oneshot', options: [{ value: 'oneshot', label: 'One shot' }, { value: 'broll', label: 'Trám cảnh B-roll' }] }])),
  T(64, 'do-an-vat-can-tay', 'ban-hang', 'SV26 Đồ ăn vặt cận tay 25–30s', 'Review đồ ăn vặt cận tay, 41 giọng đọc.', 'sales', null, 8, 7, SALES8,
    salesFields([{ key: 'tbh_voice', label: 'Giọng đọc (41 giọng, mặc định Thùy Duyên Miền Nam)', type: 'text', default: 'Thùy Duyên Miền Nam', maxLength: 120 }, DUR(25, 30, 25)])),
  T(65, 'quan-ao-mac-thu', 'ban-hang', 'SV26 Quần áo mặc thử 20–30s', 'Mặc thử quần áo review 20–30 giây.', 'sales', null, 8, 1, SALES8,
    salesFields([GENDER, AGE, { key: 'tbh_accent', label: 'Giọng nói', type: 'select', default: 'south', options: [{ value: 'north', label: 'Giọng Bắc' }, { value: 'south', label: 'Giọng Nam' }] }, DUR(20, 30, 20)])),
  T(66, 'do-nho-can-tay', 'ban-hang', 'SV26 Đồ nhỏ cận tay 20–30s', 'Review đồ nhỏ cận tay, 41 giọng đọc.', 'sales', null, 8, 3, SALES8,
    salesFields([{ key: 'tbh_voice', label: 'Giọng đọc (41 giọng, mặc định Thùy Duyên)', type: 'text', default: 'Thùy Duyên', maxLength: 120 }, DUR(20, 30, 20)])),
  T(67, 'khui-hop', 'ban-hang', 'SV26 Khui hộp 20–30s', 'Video khui hộp sản phẩm 20–30 giây.', 'sales', null, 8, 6, SALES8,
    salesFields([GENDER, AGE, ACCENT, DUR(20, 30, 20)])),
  T(68, 'ngoai-cho-cam-tay', 'ban-hang', 'SV26 Ngoài chợ cầm tay 20–30s', 'Review cầm tay ngoài chợ (menu ghi Video Review tối đa 30s, form là ngoài chợ).', 'sales', null, 8, 2, SALES8,
    salesFields([{ key: 'tbh_voice', label: 'Giọng đọc (41 giọng, mặc định Thùy Duyên)', type: 'text', default: 'Thùy Duyên', maxLength: 120 }, DUR(20, 30, 20)])),
  T(69, 'do-trang-tri-nha', 'ban-hang', 'SV26 Đồ trang trí nhà 20–30s', 'Review đồ trang trí nhà 20–30 giây.', 'sales', null, 8, 4, SALES8,
    salesFields([GENDER, AGE, ACCENT, DUR(20, 30, 20)])),
  T(70, 'do-ban-lam-viec', 'ban-hang', 'SV26 Đồ bàn làm việc 20–30s', 'Review đồ bàn làm việc 20–30 giây.', 'sales', null, 8, 5, SALES8,
    salesFields([GENDER, AGE, ACCENT, DUR(20, 30, 20)])),

  /* ===== Cong cu 71-74 ===== */
  T(71, 'ghep-video', 'cong-cu', 'SV26 Ghép Video AI Liền Mạch', 'Ghép ít nhất 2 video, chọn chuyển cảnh và nhạc/giọng. Miễn phí.', 'tool', null, 1, 0, [
    M('SV26', 'SV26 Ghép Video AI Liền Mạch', 0, 'miễn phí', { api: 'video-stitch', params: ['video_urls', 'transition', 'aspect_ratio', 'audio_url', 'audio_mode', 'result_url'], note: 'api-docs có model video-stitch sv26, không ghi giá (miễn phí 0 Credit theo kiểm kê).' }),
  ], [{ key: 'video_urls', label: 'Video cần ghép (ít nhất 2, theo thứ tự)', type: 'video', required: true, min: 2, max: 20 },
    { key: 'transition', label: 'Chuyển cảnh', type: 'select', default: 'Nối thẳng', options: opt(['Nối thẳng', 'Mờ dần', 'Hoà tan', 'Trượt ngang']) },
    { key: 'aspect_ratio', label: 'Tỉ lệ khung hình', type: 'select', default: 'Theo video đầu', options: opt(['Theo video đầu', '9:16', '16:9', '1:1']) },
    AUD('audio_url', 'Nhạc/giọng nền (tệp âm thanh, không bắt buộc)', 1),
    { key: 'audio_mode', label: 'Âm thanh ghép', type: 'select', default: 'music', options: [{ value: 'music', label: 'Nhạc nền' }, { value: 'voice', label: 'Giọng đọc' }, { value: 'keep', label: 'Giữ âm thanh gốc' }] },
    { key: 'merge_mode', label: 'Cách ghép', type: 'select', default: 'server', options: [{ value: 'server', label: 'Ghép trên máy chủ Nov' }, { value: 'local', label: 'Ghép trên máy bạn (web Nov)' }] }],
  'api-mien-phi'),
  T(72, 'tai-tiktok-khong-logo', 'cong-cu', 'SV4 Tải Video TikTok Không Logo', 'Tải video TikTok không logo + nhạc MP3 gốc. Miễn phí.', 'tool', null, 1, 0, [
    M('SV4', 'SV4 Tải Video TikTok Không Logo', 0, 'miễn phí', { api: 'tiktok-download', params: ['url', 'upscale4k'], note: 'api-docs có model tiktok-download sv4, không ghi giá (miễn phí 0 Credit theo kiểm kê).' }),
  ], [{ key: 'url', label: 'Link TikTok (vt.tiktok.com / tiktok.com)', type: 'link', required: true, maxLength: 500 },
    { key: 'upscale4k', label: 'Nâng nét 4K kèm theo', type: 'toggle', default: false }],
  'api-mien-phi'),
  T(73, 'video-to-prompt', 'cong-cu', 'SV7 Video → Prompt', 'Phân tích video tối đa 90 giây thành prompt.', 'tool', null, 1, 0, [
    M('SV7', 'SV7 Video → Prompt', 62, 'video', { api: 'video-to-prompt', params: ['video_url', 'target', 'lang', 'notes'] }),
  ], [VID('video_url', 'Video cần phân tích (tối đa 90 giây)', 1, true),
    { key: 'target', label: 'Model đích của prompt', type: 'select', default: 'Seedance 2.0', options: opt(['Seedance 2.0', 'Seedance 2.5', 'Chung']) },
    { key: 'lang', label: 'Ngôn ngữ prompt', type: 'select', default: 'Tiếng Anh', options: opt(['Tiếng Anh', 'Tiếng Việt']) },
    { key: 'notes', label: 'Yêu cầu thêm (không bắt buộc)', type: 'textarea', maxLength: 1000 }]),
  T(74, 'image-to-prompt', 'cong-cu', 'SV7 Ảnh → Prompt', 'Phân tích ảnh thành prompt.', 'tool', null, 1, 0, [
    M('SV7', 'SV7 Ảnh → Prompt', 12, 'ảnh', { api: 'image-to-prompt', params: ['image_url', 'target', 'lang', 'notes'] }),
  ], [IMG('image_url', 'Ảnh cần phân tích', 1, true),
    { key: 'target', label: 'Model đích của prompt', type: 'select', default: 'Chung', options: opt(['Chung', 'Seedance 2.0', 'Seedance 2.5', 'Midjourney', 'GPT Image']) },
    { key: 'lang', label: 'Ngôn ngữ prompt', type: 'select', default: 'Tiếng Anh', options: opt(['Tiếng Anh', 'Tiếng Việt']) },
    { key: 'notes', label: 'Yêu cầu thêm (không bắt buộc)', type: 'textarea', maxLength: 1000 }]),
];

module.exports = { GROUPS, GROK_UNLIMITED, CATALOG_NOTE, TOOLS };
