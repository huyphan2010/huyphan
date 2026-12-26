'use strict';
/* v2.0.31: doc link TikTok/Shopee cho app Nov AI (tach tu app ban hang cu
   da xoa theo yeu cau Huy 25/12/2026). Khong ton Credit, chi domain
   TikTok/Shopee + CDN anh cua chung (chong SSRF). */
const LINK_FAIL = 'Chưa đọc được link, bạn tải ảnh sản phẩm lên nhé';
const LINK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
function linkHostOk(host) {
  host = String(host || '').toLowerCase();
  return host === 'tiktok.com' || host.endsWith('.tiktok.com') ||
    host === 'shopee.vn' || /\.shopee\.[a-z.]+$/.test(host) ||
    host === 'shopee.com' || host.endsWith('.shopee.com') ||
    host === 'shp.ee' || host.endsWith('.shp.ee');
}
function imageHostOk(host) {
  host = String(host || '').toLowerCase();
  return linkHostOk(host) || host.endsWith('.ttcdn-us.com') || host.endsWith('.ttcdn.com') ||
    host.includes('tiktokcdn') || host === 'cf.shopee.vn' || host.endsWith('.shopee.vn') ||
    host.includes('susercontent.com');
}
function cleanProductName(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  s = s.replace(/\s*[|·-]\s*(TikTok Shop|TikTok|Shopee( Việt Nam| Vietnam)?).*$/i, '').trim();
  s = s.replace(/^TikTok Shop\s*:\s*/i, '').trim();
  if (!s || s.length < 4) return '';
  if (/^(tiktok shop|tiktok|shopee|log ?in|đăng nhập|free shipping)/i.test(s)) return '';
  if (/free shipping on|sign in|verify|captcha/i.test(s)) return '';
  return s.slice(0, 300);
}
function decodeEntities(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function metaContent(html, keys) {
  for (const key of keys) {
    const re1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + key + '["\'][^>]*content=["\']([^"\']+)["\']', 'i');
    const re2 = new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]*(?:property|name)=["\']' + key + '["\']', 'i');
    const m = html.match(re1) || html.match(re2);
    if (m) return decodeEntities(m[1]);
  }
  return '';
}
function parseProductHtml(html, pageUrl) {
  html = String(html || '');
  let name = cleanProductName(metaContent(html, ['og:title', 'twitter:title']));
  let desc = metaContent(html, ['og:description', 'description', 'twitter:description']);
  const images = [];
  const pushImg = (u) => {
    u = decodeEntities(String(u || '')).replace(/\\\//g, '/').replace(/\\u002F/gi, '/').trim();
    if (!/^https:\/\//i.test(u)) return;
    let host; try { host = new URL(u).hostname; } catch (_) { return; }
    if (!imageHostOk(host)) return;
    if (/avatar|logo|icon|store_blue|flash_fill|sprite/i.test(u)) return;
    if (/resize-(?:png|jpeg|webp):(?:36|60|100):(?:36|60|100)\b/.test(u)) return;
    const base = u.split('?')[0].replace(/~tplv-[^/]*$/, '');
    if (images.some((x) => x.base === base)) return;
    images.push({ url: u, base });
  };
  pushImg(metaContent(html, ['og:image', 'twitter:image', 'twitter:image:src']));
  // JSON-LD Product
  const ldRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let lm;
  while ((lm = ldRe.exec(html))) {
    try {
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (!name && typeof o.name === 'string') name = cleanProductName(o.name);
        if (!desc && typeof o.description === 'string') desc = o.description;
        const im = o.image;
        if (typeof im === 'string') pushImg(im);
        else if (Array.isArray(im)) im.forEach((x) => pushImg(typeof x === 'string' ? x : x && x.url));
        else if (im && typeof im === 'object') pushImg(im.url);
        Object.values(o).forEach(walk);
      };
      walk(JSON.parse(lm[1]));
    } catch (_) {}
  }
  // Du lieu nhung TikTok/Shopee + regex CDN anh san pham
  const cdnRe = /https:(?:\\\/|\/){2}[^"'\\\s<>]+?(?:ttcdn|tiktokcdn|cf\.shopee\.vn|susercontent)[^"'\\\s<>]*/gi;
  let cm;
  while ((cm = cdnRe.exec(html)) && images.length < 12) {
    const u = cm[0];
    if (!/oec|omjb5zjo8w|aphluv4xwc|cf\.shopee\.vn\/file|susercontent/i.test(u)) continue;
    pushImg(u);
  }
  if (!name) {
    const tm = html.match(/"productName"\s*:\s*"([^"]{4,300})"/) ||
      html.match(/"title"\s*:\s*"([^"]{4,300})"/);
    if (tm) { try { name = cleanProductName(JSON.parse('"' + tm[1] + '"')); } catch (_) { name = cleanProductName(tm[1]); } }
  }
  if (!name) {
    const t = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (t) name = cleanProductName(decodeEntities(t[1]));
  }
  desc = String(desc || '').replace(/\s+/g, ' ').trim();
  if (/free shipping on|sign in|đăng nhập/i.test(desc)) desc = '';
  return { name, description: desc.slice(0, 1200),
    images: images.slice(0, 6).map((x) => x.url), pageUrl: pageUrl || '' };
}
async function fetchAllowed(url, opts) {
  opts = opts || {};
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    const u = new URL(current);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(LINK_FAIL);
    const ok = opts.image ? imageHostOk(u.hostname) : linkHostOk(u.hostname);
    if (!ok) throw new Error(LINK_FAIL);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs || 12000);
    let res;
    try {
      res = await fetch(current, { redirect: 'manual', signal: ctl.signal,
        headers: { 'User-Agent': LINK_UA, 'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.6',
          Accept: opts.image ? 'image/*' : 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
          ...(opts.headers || {}) } });
    } finally { clearTimeout(timer); }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(LINK_FAIL);
      current = new URL(loc, current).toString();
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error(LINK_FAIL);
}
async function shopeeApiProduct(url) {
  const m = String(url).match(/i\.(\d+)\.(\d+)/) ||
    String(url).match(/\/product\/(\d+)\/(\d+)/) ||
    String(url).match(/[?&](?:shopid|shop_id)=(\d+)[^#]*[?&](?:itemid|item_id)=(\d+)/);
  if (!m) return null;
  const api = 'https://shopee.vn/api/v4/item/get?itemid=' + m[2] + '&shopid=' + m[1];
  const { res } = await fetchAllowed(api, { timeoutMs: 10000,
    headers: { Referer: 'https://shopee.vn/', 'x-api-source': 'pc' } });
  if (!res.ok) return null;
  const d = await res.json().catch(() => null);
  const item = d && d.data;
  if (!item || !item.name) return null;
  const images = (item.images || []).slice(0, 6)
    .map((h) => 'https://cf.shopee.vn/file/' + h);
  return { name: cleanProductName(item.name),
    description: String(item.description || '').replace(/\s+/g, ' ').trim().slice(0, 1200),
    images, pageUrl: url };
}
async function downloadProductImage(url) {
  const { res } = await fetchAllowed(url, { image: true, timeoutMs: 10000 });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length || buf.length > 6 * 1024 * 1024) return null;
  let mime = '';
  if (buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
  else if (buf[0] === 0x89 && buf[1] === 0x50) mime = 'image/png';
  else if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') mime = 'image/webp';
  if (!mime) return null;
  return { dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64'),
    name: 'anh-tu-link.' + (mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'),
    sourceUrl: url };
}
async function fetchProductLink(rawLink) {
  let link = String(rawLink || '').trim();
  const found = link.match(/https?:\/\/[^\s"'<>]+/);
  if (found) link = found[0];
  let u;
  try { u = new URL(link); } catch (_) { const e = new Error(LINK_FAIL); e.httpStatus = 400; throw e; }
  if (!linkHostOk(u.hostname)) {
    const e = new Error('Link này không phải TikTok/Shopee — dán link video TikTok, sản phẩm TikTok Shop hoặc Shopee nhé.');
    e.httpStatus = 400; throw e;
  }
  let product = null;
  try {
    const { res, finalUrl } = await fetchAllowed(link, { timeoutMs: 14000 });
    if (res.ok) {
      const ct = String(res.headers.get('content-type') || '');
      if (/html|json|text/.test(ct)) {
        const html = (await res.text()).slice(0, 3 * 1024 * 1024);
        product = parseProductHtml(html, finalUrl);
        if (!product.name && !product.images.length && /shopee/i.test(finalUrl)) {
          product = await shopeeApiProduct(finalUrl).catch(() => null) || product;
        }
      }
    } else if (/shopee/i.test(link)) {
      product = await shopeeApiProduct(link).catch(() => null);
    }
  } catch (_) { product = null; }
  if ((!product || (!product.name && !product.images.length)) && /shopee/i.test(link)) {
    product = await shopeeApiProduct(link).catch(() => null) || product;
  }
  if (!product || (!product.name && !product.images.length)) {
    const e = new Error(LINK_FAIL); e.httpStatus = 422; throw e;
  }
  const images = [];
  for (const imgUrl of product.images.slice(0, 4)) {
    const img = await downloadProductImage(imgUrl).catch(() => null);
    if (img) images.push(img);
    if (images.length >= 2 && product.name) break;
  }
  if (!product.name && !images.length) {
    const e = new Error(LINK_FAIL); e.httpStatus = 422; throw e;
  }
  return { ok: true, link, finalUrl: product.pageUrl || link,
    productName: product.name || '', description: product.description || '',
    images, imageCount: images.length,
    note: 'Tự điền tên + ảnh sản phẩm. Không mất phí.' };
}


module.exports = { fetchProductLink, _parseProductHtml: parseProductHtml,
  _cleanProductName: cleanProductName, _linkHostOk: linkHostOk };
