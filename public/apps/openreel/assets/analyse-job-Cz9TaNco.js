import{cv as C,cw as Lt,cx as $t,cy as Ot,cz as ht,cA as Pt,cB as pt,cC as j,cD as St,cE as B,cF as qt,cG as Ht,cH as ft,P as ut,cI as yt,cJ as Nt,cK as Wt}from"./index-D4iIiTLy.js";const P=t=>Number.isInteger(t)?`${t}.0`:String(t),G=`
fn clf(v: f32, lo: f32, hi: f32) -> f32 { return min(max(v, lo), hi); }
fn cli(v: i32, lo: i32, hi: i32) -> i32 { return min(max(v, lo), hi); }
`,W=(t,e)=>`
fn ${e}at(w: i32, h: i32, x: i32, y: i32) -> f32 { return ${t}[u32(cli(y, 0, h - 1) * w + cli(x, 0, w - 1))]; }
fn ${e}bil(w: i32, h: i32, x: f32, y: f32) -> f32 {
  let xc = clf(x, 0.0, f32(w - 1));
  let yc = clf(y, 0.0, f32(h - 1));
  let x0 = i32(floor(xc));
  let y0 = i32(floor(yc));
  let x1 = min(w - 1, x0 + 1);
  let y1 = min(h - 1, y0 + 1);
  let fx = xc - f32(x0);
  let fy = yc - f32(y0);
  let top = ${t}[u32(y0 * w + x0)] * (1.0 - fx) + ${t}[u32(y0 * w + x1)] * fx;
  let bot = ${t}[u32(y1 * w + x0)] * (1.0 - fx) + ${t}[u32(y1 * w + x1)] * fx;
  return top * (1.0 - fy) + bot * fy;
}
`,Z=(t,e)=>`
fn ${e}field(w: i32, h: i32, u: f32, v: f32) -> vec2<f32> {
  let uc = clf(u, 0.0, f32(w - 1));
  let vc = clf(v, 0.0, f32(h - 1));
  let x0 = i32(floor(uc));
  let y0 = i32(floor(vc));
  let x1 = min(w - 1, x0 + 1);
  let y1 = min(h - 1, y0 + 1);
  let fx = uc - f32(x0);
  let fy = vc - f32(y0);
  let a = vec2<f32>(${t}[u32((y0 * w + x0) * 2)], ${t}[u32((y0 * w + x0) * 2 + 1)]);
  let b = vec2<f32>(${t}[u32((y0 * w + x1) * 2)], ${t}[u32((y0 * w + x1) * 2 + 1)]);
  let c = vec2<f32>(${t}[u32((y1 * w + x0) * 2)], ${t}[u32((y1 * w + x0) * 2 + 1)]);
  let d = vec2<f32>(${t}[u32((y1 * w + x1) * 2)], ${t}[u32((y1 * w + x1) * 2 + 1)]);
  return (a * (1.0 - fx) + b * fx) * (1.0 - fy) + (c * (1.0 - fx) + d * fx) * fy;
}
`,Kt=`
struct P { w: u32, h: u32, factor: u32, srcW: u32, srcH: u32, pad0: u32, pad1: u32, pad2: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= p.w || g.y >= p.h) { return; }
  var sum = 0.0;
  var count = 0.0;
  let y1 = min(p.srcH, (g.y + 1u) * p.factor);
  let x1 = min(p.srcW, (g.x + 1u) * p.factor);
  for (var yy = g.y * p.factor; yy < y1; yy++) {
    for (var xx = g.x * p.factor; xx < x1; xx++) {
      let c = textureLoad(src, vec2<i32>(i32(xx), i32(yy)), 0) * 255.0;
      sum += 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
      count += 1.0;
    }
  }
  dst[g.y * p.w + g.x] = sum / (count * 255.0);
}
`,Yt=`
struct P { sw: u32, sh: u32, w: u32, h: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= p.w || g.y >= p.h) { return; }
  let x0 = min(p.sw - 1u, g.x * 2u);
  let x1 = min(p.sw - 1u, g.x * 2u + 1u);
  let y0 = min(p.sh - 1u, g.y * 2u);
  let y1 = min(p.sh - 1u, g.y * 2u + 1u);
  dst[g.y * p.w + g.x] = (src[y0 * p.sw + x0] + src[y0 * p.sw + x1] + src[y1 * p.sw + x0] + src[y1 * p.sw + x1]) * 0.25;
}
`,Vt=`
${G}
struct P { w: i32, h: i32, r: i32, pad: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  var s = 0.0;
  var q = 0.0;
  for (var dy = -p.r; dy <= p.r; dy++) {
    for (var dx = -p.r; dx <= p.r; dx++) {
      let v = src[u32(cli(y + dy, 0, p.h - 1) * p.w + cli(x + dx, 0, p.w - 1))];
      s += v;
      q += v * v;
    }
  }
  let taps = f32((2 * p.r + 1) * (2 * p.r + 1));
  let mean = s / taps;
  let variance = max(0.0, q / taps - mean * mean);
  dst[u32(y * p.w + x)] = (src[u32(y * p.w + x)] - mean) / sqrt(variance + ${P(C.normEps*C.normEps)});
}
`,Zt=`
${G}
struct P { cw: i32, ch: i32, w: i32, h: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> coarse: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
${Z("coarse","c_")}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  let v = c_field(p.cw, p.ch, (f32(x) + 0.5) / 2.0 - 0.5, (f32(y) + 0.5) / 2.0 - 0.5) * 2.0;
  dst[u32((y * p.w + x) * 2)] = v.x;
  dst[u32((y * p.w + x) * 2 + 1)] = v.y;
}
`,Jt=`
${G}
struct P { w: i32, h: i32, pad0: i32, pad1: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> planeA: array<f32>;
@group(0) @binding(2) var<storage, read> planeB: array<f32>;
@group(0) @binding(3) var<storage, read> flow: array<f32>;
@group(0) @binding(4) var<storage, read_write> prod: array<f32>;
${W("planeA","a_")}
${W("planeB","b_")}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  let i = y * p.w + x;
  let bx = f32(x) + flow[u32(i * 2)];
  let by = f32(y) + flow[u32(i * 2 + 1)];
  let gAx = (a_at(p.w, p.h, x + 1, y) - a_at(p.w, p.h, x - 1, y)) * 0.5;
  let gAy = (a_at(p.w, p.h, x, y + 1) - a_at(p.w, p.h, x, y - 1)) * 0.5;
  let gBx = (b_bil(p.w, p.h, bx + 1.0, by) - b_bil(p.w, p.h, bx - 1.0, by)) * 0.5;
  let gBy = (b_bil(p.w, p.h, bx, by + 1.0) - b_bil(p.w, p.h, bx, by - 1.0)) * 0.5;
  let ix = 0.5 * (gAx + gBx);
  let iy = 0.5 * (gAy + gBy);
  let it = b_bil(p.w, p.h, bx, by) - planeA[u32(i)];
  let o = u32(i * 5);
  prod[o] = ix * ix;
  prod[o + 1u] = ix * iy;
  prod[o + 2u] = iy * iy;
  prod[o + 3u] = ix * it;
  prod[o + 4u] = iy * it;
}
`,Xt=`
${G}
struct P { w: i32, h: i32, r: i32, pad: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> prod: array<f32>;
@group(0) @binding(2) var<storage, read_write> flow: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  var s0 = 0.0; var s1 = 0.0; var s2 = 0.0; var s3 = 0.0; var s4 = 0.0;
  for (var dy = -p.r; dy <= p.r; dy++) {
    for (var dx = -p.r; dx <= p.r; dx++) {
      let o = u32((cli(y + dy, 0, p.h - 1) * p.w + cli(x + dx, 0, p.w - 1)) * 5);
      s0 += prod[o]; s1 += prod[o + 1u]; s2 += prod[o + 2u]; s3 += prod[o + 3u]; s4 += prod[o + 4u];
    }
  }
  let taps = f32((2 * p.r + 1) * (2 * p.r + 1));
  let lambda = ${P(C.lambdaPerTap)} * taps;
  let sxx = s0 + lambda;
  let sxy = s1;
  let syy = s2 + lambda;
  let det = sxx * syy - sxy * sxy;
  let dxv = -(syy * s3 - sxy * s4) / det;
  let dyv = -(sxx * s4 - sxy * s3) / det;
  let i = u32((y * p.w + x) * 2);
  flow[i] = flow[i] + clf(dxv, -${P(C.maxStep)}, ${P(C.maxStep)});
  flow[i + 1u] = flow[i + 1u] + clf(dyv, -${P(C.maxStep)}, ${P(C.maxStep)});
}
`,Qt=`
${G}
struct P { w: i32, h: i32, pad0: i32, pad1: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  for (var c = 0; c < 2; c++) {
    var win: array<f32, 9>;
    var k = 0;
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        win[k] = src[u32((cli(y + dy, 0, p.h - 1) * p.w + cli(x + dx, 0, p.w - 1)) * 2 + c)];
        k++;
      }
    }
    for (var i = 1; i < 9; i++) {
      let v = win[i];
      var j = i - 1;
      loop {
        if (j < 0 || win[j] <= v) { break; }
        win[j + 1] = win[j];
        j--;
      }
      win[j + 1] = v;
    }
    dst[u32((y * p.w + x) * 2 + c)] = win[4];
  }
}
`,jt=`
${G}
struct P { w: i32, h: i32, pad0: i32, pad1: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> planeA: array<f32>;
@group(0) @binding(2) var<storage, read> planeB: array<f32>;
@group(0) @binding(3) var<storage, read> flow: array<f32>;
@group(0) @binding(4) var<storage, read_write> err: array<f32>;
${W("planeB","b_")}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  let i = u32(y * p.w + x);
  err[i] = abs(planeA[i] - b_bil(p.w, p.h, f32(x) + flow[i * 2u], f32(y) + flow[i * 2u + 1u]));
}
`,te=`
${G}
struct P { w: i32, h: i32, r: i32, pad: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> err: array<f32>;
@group(0) @binding(2) var<storage, read_write> matchOut: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  var s = 0.0;
  for (var dy = -p.r; dy <= p.r; dy++) {
    for (var dx = -p.r; dx <= p.r; dx++) {
      s += err[u32(cli(y + dy, 0, p.h - 1) * p.w + cli(x + dx, 0, p.w - 1))];
    }
  }
  let taps = f32((2 * p.r + 1) * (2 * p.r + 1));
  matchOut[u32(y * p.w + x)] = clf((${P(C.matchHi)} - s / taps) / (${P(C.matchHi-C.matchLo)}), 0.0, 1.0);
}
`,ee=`
${G}
struct P { w: i32, h: i32, pad0: i32, pad1: i32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> flowA: array<f32>;
@group(0) @binding(2) var<storage, read> flowB: array<f32>;
@group(0) @binding(3) var<storage, read> matchIn: array<f32>;
@group(0) @binding(4) var<storage, read_write> conf: array<f32>;
${Z("flowB","b_")}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.w || y >= p.h) { return; }
  let i = u32(y * p.w + x);
  let f = vec2<f32>(flowA[i * 2u], flowA[i * 2u + 1u]);
  let gg = b_field(p.w, p.h, f32(x) + f.x, f32(y) + f.y);
  let e = f + gg;
  let e2 = dot(e, e);
  let thr = ${P(C.consistencyBase)} + ${P(C.consistencyRel)} * (dot(f, f) + dot(gg, gg));
  conf[i] = clf(2.0 - e2 / thr, 0.0, 1.0) * matchIn[i];
}
`,gt=`
${G}
struct P { W: i32, H: i32, fw: i32, fh: i32, factor: f32, t: f32, pad0: f32, pad1: f32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var texA: texture_2d<f32>;
@group(0) @binding(2) var texB: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> flowAB: array<f32>;
@group(0) @binding(4) var<storage, read> flowBA: array<f32>;
@group(0) @binding(5) var<storage, read> confAB: array<f32>;
@group(0) @binding(6) var<storage, read> confBA: array<f32>;
@group(0) @binding(7) var<storage, read_write> outPx: array<u32>;
${Z("flowAB","ab_")}
${Z("flowBA","ba_")}
${W("confAB","cab_")}
${W("confBA","cba_")}

fn texAt(tex: texture_2d<f32>, x: i32, y: i32) -> vec4<f32> {
  return textureLoad(tex, vec2<i32>(cli(x, 0, p.W - 1), cli(y, 0, p.H - 1)), 0) * 255.0;
}
fn texBil(tex: texture_2d<f32>, x: f32, y: f32) -> vec4<f32> {
  let xc = clf(x, 0.0, f32(p.W - 1));
  let yc = clf(y, 0.0, f32(p.H - 1));
  let x0 = i32(floor(xc));
  let y0 = i32(floor(yc));
  let x1 = min(p.W - 1, x0 + 1);
  let y1 = min(p.H - 1, y0 + 1);
  let fx = xc - f32(x0);
  let fy = yc - f32(y0);
  let top = texAt(tex, x0, y0) * (1.0 - fx) + texAt(tex, x1, y0) * fx;
  let bot = texAt(tex, x0, y1) * (1.0 - fx) + texAt(tex, x1, y1) * fx;
  return top * (1.0 - fy) + bot * fy;
}
fn diff3(a: vec4<f32>, b: vec4<f32>) -> f32 {
  return (abs(a.x - b.x) + abs(a.y - b.y) + abs(a.z - b.z)) / (3.0 * 255.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = i32(g.x);
  let y = i32(g.y);
  if (x >= p.W || y >= p.H) { return; }
  let t = p.t;
  let f = p.factor;
  let pos = vec2<f32>(f32(x), f32(y));
  let sigma2 = ${P(C.photometricSigma*C.photometricSigma)};

  let z0 = texBil(texA, pos.x, pos.y);
  let z1 = texBil(texB, pos.x, pos.y);
  let dZero = diff3(z0, z1);
  let colZ = z0 * (1.0 - t) + z1 * t;

  var q = pos;
  for (var it = 0; it < ${C.fixedPointIterations}; it++) {
    let v = ab_field(p.fw, p.fh, (q.x + 0.5) / f - 0.5, (q.y + 0.5) / f - 0.5);
    q = pos - t * v * f;
  }
  let uvf = (q + vec2<f32>(0.5, 0.5)) / f - vec2<f32>(0.5, 0.5);
  let fd = ab_field(p.fw, p.fh, uvf.x, uvf.y) * f;
  let cf = cab_bil(p.fw, p.fh, uvf.x, uvf.y);
  let c0 = texBil(texA, pos.x - t * fd.x, pos.y - t * fd.y);
  let c1 = texBil(texB, pos.x + (1.0 - t) * fd.x, pos.y + (1.0 - t) * fd.y);
  let df = diff3(c0, c1);
  let gf = clf((${P(C.gateRatio)} - df / (dZero + 0.02)) / ${P(C.gateSoftness)}, 0.0, 1.0);
  let wf = cf * exp(-(df * df) / sigma2) * gf;
  let colF = c0 * (1.0 - t) + c1 * t;

  q = pos;
  for (var it = 0; it < ${C.fixedPointIterations}; it++) {
    let v = ba_field(p.fw, p.fh, (q.x + 0.5) / f - 0.5, (q.y + 0.5) / f - 0.5);
    q = pos - (1.0 - t) * v * f;
  }
  let uvb = (q + vec2<f32>(0.5, 0.5)) / f - vec2<f32>(0.5, 0.5);
  let bd = ba_field(p.fw, p.fh, uvb.x, uvb.y) * f;
  let cb = cba_bil(p.fw, p.fh, uvb.x, uvb.y);
  let c2 = texBil(texB, pos.x - (1.0 - t) * bd.x, pos.y - (1.0 - t) * bd.y);
  let c3 = texBil(texA, pos.x + t * bd.x, pos.y + t * bd.y);
  let db = diff3(c3, c2);
  let gb = clf((${P(C.gateRatio)} - db / (dZero + 0.02)) / ${P(C.gateSoftness)}, 0.0, 1.0);
  let wb = cb * exp(-(db * db) / sigma2) * gb;
  let colB = c3 * (1.0 - t) + c2 * t;

  let wz = ${P(C.blendFloor)};
  let v = (wf * colF + wb * colB + wz * colZ) / (wf + wb + wz);
  let r = vec4<u32>(vec4<f32>(clamp(floor(v + vec4<f32>(0.5)), vec4<f32>(0.0), vec4<f32>(255.0))));
  outPx[u32(y * p.W + x)] = r.x | (r.y << 8u) | (r.z << 16u) | (r.w << 24u);
}
`;function ne(t){return typeof t.data>"u"}class J{constructor(e){this.device=e,e.lost.then(()=>{this.lost=!0})}pipelines=new Map;lost=!1;static async create(){try{if(typeof navigator>"u"||!navigator.gpu)return null;const e=await Lt();if(!e)return null;const n=await e.requestDevice();return new J(n)}catch{return null}}get isLost(){return this.lost}dispose(){this.lost=!0,this.pipelines.clear(),this.device.destroy()}buffer(e){return this.device.createBuffer({size:Math.max(16,e),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST})}pipeline(e,n){let r=this.pipelines.get(e);return r||(r=this.device.createComputePipeline({layout:"auto",compute:{module:this.device.createShaderModule({code:n}),entryPoint:"main"}}),this.pipelines.set(e,r)),r}uniform(e,n,r){const i=new ArrayBuffer(Math.max(16,e.length*4)),s=new DataView(i);for(let o=0;o<e.length;o++){const a=n[o]??0;e[o]==="f"?s.setFloat32(o*4,a,!0):e[o]==="u"?s.setUint32(o*4,a>>>0,!0):s.setInt32(o*4,a,!0)}const c=this.device.createBuffer({size:i.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});return this.device.queue.writeBuffer(c,0,i),r.push(c),c}dispatch(e,n,r,i,s,c,o,a,h){const f=this.pipeline(n,r),d=[{binding:0,resource:{buffer:this.uniform(i,s,h)}}];c.forEach((l,g)=>{d.push({binding:g+1,resource:"createView"in l?l.createView():{buffer:l}})});const u=this.device.createBindGroup({layout:f.getBindGroupLayout(0),entries:d}),p=e.beginComputePass();p.setPipeline(f),p.setBindGroup(0,u),p.dispatchWorkgroups(Math.ceil(o/8),Math.ceil(a/8)),p.end()}upload(e,n,r){const i=this.device.createTexture({size:{width:n,height:r},format:"rgba8unorm",usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT});if(ne(e))this.device.queue.copyExternalImageToTexture({source:e},{texture:i},{width:n,height:r});else{const s=new Uint8Array(e.data.buffer,e.data.byteOffset,e.data.byteLength);this.device.queue.writeTexture({texture:i},s,{bytesPerRow:n*4,rowsPerImage:r},{width:n,height:r})}return i}prepare(e,n,r,i,s){const c=$t(r,i,s),o=Math.ceil(r/c),a=Math.ceil(i/c),h=Ot(o,a,s.levels),f=this.upload(e,r,i),d=this.upload(n,r,i),u=[],p=[],l=this.device.createCommandEncoder(),g=[[o,a]];for(let M=1;M<h;M++)g.push([Math.max(1,Math.ceil(g[M-1][0]/2)),Math.max(1,Math.ceil(g[M-1][1]/2))]);const y=M=>{const _=this.buffer(g[M][0]*g[M][1]*4);return p.push(_),_},x=M=>{const _=[y(0)];this.dispatch(l,"luma",Kt,"uuuuuuuu",[o,a,c,r,i],[M,_[0]],o,a,u);for(let $=1;$<h;$++)_.push(y($)),this.dispatch(l,"halve",Yt,"uuuu",[g[$-1][0],g[$-1][1],g[$][0],g[$][1]],[_[$-1],_[$]],g[$][0],g[$][1],u);return _.map(($,z)=>{const E=y(z);return this.dispatch(l,"norm",Vt,"iiii",[g[z][0],g[z][1],C.normRadius],[$,E],g[z][0],g[z][1],u),E})},m=x(f),b=x(d),w=(M,_)=>{const[$,z]=g[h-1];let E=this.buffer($*z*8);p.push(E);for(let I=h-1;I>=0;I--){const[U,T]=g[I];if(I<h-1){const O=this.buffer(U*T*8);p.push(O);const[zt,Gt]=g[I+1];this.dispatch(l,"up",Zt,"iiii",[zt,Gt,U,T],[E,O],U,T,u),E=O}const X=this.buffer(U*T*20);p.push(X);for(let O=0;O<s.iterations;O++)this.dispatch(l,"prod",Jt,"iiii",[U,T],[M[I],_[I],E,X],U,T,u),this.dispatch(l,"solve",Xt,"iiii",[U,T,s.radius],[X,E],U,T,u);const Q=this.buffer(U*T*8);p.push(Q),this.dispatch(l,"median",Qt,"iiii",[U,T],[E,Q],U,T,u),E=Q}return E},v=w(m,b),k=w(b,m),S=(M,_,$,z)=>{const E=this.buffer(o*a*4),I=this.buffer(o*a*4);p.push(E,I),this.dispatch(l,"merr",jt,"iiii",[o,a],[M,_,$,E],o,a,u),this.dispatch(l,"mconf",te,"iiii",[o,a,C.matchRadius],[E,I],o,a,u);const U=this.buffer(o*a*4);return this.dispatch(l,"cons",ee,"iiii",[o,a],[$,z,I,U],o,a,u),U},F=S(m[0],b[0],v,k),A=S(b[0],m[0],k,v);this.device.queue.submit([l.finish()]);for(const M of[...p.filter(_=>_!==v&&_!==k),...u])M.destroy();return{width:r,height:i,fw:o,fh:a,factor:c,texA:f,texB:d,flowAB:v,flowBA:k,confAB:F,confBA:A,destroy:()=>{f.destroy(),d.destroy(),v.destroy(),k.destroy(),F.destroy(),A.destroy()}}}async readFlow(e){const n=e,r=n.fw*n.fh,i=[[n.flowAB,r*8],[n.flowBA,r*8],[n.confAB,r*4],[n.confBA,r*4]],s=i.map(([,a])=>this.device.createBuffer({size:Math.max(16,a),usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})),c=this.device.createCommandEncoder();i.forEach(([a,h],f)=>c.copyBufferToBuffer(a,0,s[f],0,h)),this.device.queue.submit([c.finish()]);const o=[];for(let a=0;a<s.length;a++)await s[a].mapAsync(GPUMapMode.READ),o.push(new Float32Array(s[a].getMappedRange().slice(0,i[a][1]))),s[a].unmap(),s[a].destroy();return{width:n.fw,height:n.fh,ab:o[0],ba:o[1],confAB:o[2],confBA:o[3]}}uploadFields(e,n,r,i){const s=f=>{const d=this.buffer(f.byteLength);return this.device.queue.writeBuffer(d,0,f.buffer,f.byteOffset,f.byteLength),d},c=s(i.ab),o=s(i.ba),a=s(i.confAB),h=s(i.confBA);return{fw:e,fh:n,factor:r,flowAB:c,flowBA:o,confAB:a,confBA:h,destroy:()=>{c.destroy(),o.destroy(),a.destroy(),h.destroy()}}}async synthesizeWith(e,n,r,i,s,c){const o=e,a=this.upload(n,i,s),h=this.upload(r,i,s),f=i*s*4,d=this.buffer(f),u=this.device.createBuffer({size:f,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST}),p=[],l=this.device.createCommandEncoder();this.dispatch(l,"synth",gt,"iiiiffff",[i,s,o.fw,o.fh,o.factor,c],[a,h,o.flowAB,o.flowBA,o.confAB,o.confBA,d],i,s,p),l.copyBufferToBuffer(d,0,u,0,f),this.device.queue.submit([l.finish()]),await u.mapAsync(GPUMapMode.READ);const g=new Uint8ClampedArray(f);g.set(new Uint8Array(u.getMappedRange())),u.unmap(),u.destroy(),d.destroy(),a.destroy(),h.destroy();for(const y of p)y.destroy();return g}async synthesize(e,n){const r=e,i=r.width*r.height*4,s=this.buffer(i),c=this.device.createBuffer({size:i,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST}),o=[],a=this.device.createCommandEncoder();this.dispatch(a,"synth",gt,"iiiiffff",[r.width,r.height,r.fw,r.fh,r.factor,n],[r.texA,r.texB,r.flowAB,r.flowBA,r.confAB,r.confBA,s],r.width,r.height,o),a.copyBufferToBuffer(s,0,c,0,i),this.device.queue.submit([a.finish()]),await c.mapAsync(GPUMapMode.READ);const h=new Uint8ClampedArray(i);h.set(new Uint8Array(c.getMappedRange())),c.unmap(),c.destroy(),s.destroy();for(const f of o)f.destroy();return h}}function re(t,e,n,r){if(t.width!==e.width||t.height!==e.height)throw new Error("Frame Blending needs frames of the same size");const i=t.width*t.height*4,s=r??new Uint8ClampedArray(i),c=Math.min(1,Math.max(0,n)),o=1-c,a=t.data,h=e.data;for(let f=0;f<i;f++)s[f]=Math.round(a[f]*o+h[f]*c);return s}class tt{constructor(e,n){this.budgetBytes=e,this.onEvict=n}map=new Map;total=0;hits=0;misses=0;get size(){return this.map.size}get bytes(){return this.total}get(e){const n=this.map.get(e);if(!n){this.misses++;return}return this.hits++,this.map.delete(e),this.map.set(e,n),n.value}has(e){return this.map.has(e)}set(e,n,r){const i=this.map.get(e);for(i&&(this.total-=i.bytes,i.value!==n&&this.onEvict?.(i.value),this.map.delete(e)),this.map.set(e,{value:n,bytes:r}),this.total+=r;this.total>this.budgetBytes&&this.map.size>1;){const s=this.map.keys().next().value,c=this.map.get(s);this.map.delete(s),this.total-=c.bytes,this.onEvict?.(c.value)}}clear(){for(const e of this.map.values())this.onEvict?.(e.value);this.map.clear(),this.total=0}}const xt={maxDim:128,levels:4,iterations:3,radius:3},ie={correlation:.6,confidence:.45,warpedError:.05,histogram:.25,strongCorrelation:.25,strongConfidence:.3,minContrast:.008},H=32,se=64,mt=.375,Y=1e-6;function wt(t){let e=t;for(;Math.max(e.width,e.height)>se;){const n=Math.ceil(e.width/2),r=Math.ceil(e.height/2),i=new Float32Array(n*r);for(let s=0;s<r;s++)for(let c=0;c<n;c++){const o=Math.min(e.width-1,2*c+1),a=Math.min(e.height-1,2*s+1);i[s*n+c]=(e.data[2*s*e.width+2*c]+e.data[2*s*e.width+o]+e.data[a*e.width+2*c]+e.data[a*e.width+o])/4}e={data:i,width:n,height:r}}return e}function ae(t,e){const n=wt(t),r=wt(e),i=n.width,s=n.height,c=Math.max(1,Math.floor(i*mt)),o=Math.max(1,Math.floor(s*mt));let a=-1,h=!1;for(let f=-o;f<=o;f++)for(let d=-c;d<=c;d++){const u=Math.max(0,-d),p=Math.min(i,i-d),l=Math.max(0,-f),g=Math.min(s,s-f),y=(p-u)*(g-l);if(y<=0)continue;let x=0,m=0,b=0,w=0,v=0;for(let A=l;A<g;A++)for(let R=u;R<p;R++){const M=n.data[A*i+R],_=r.data[(A+f)*i+R+d];x+=M,m+=_,b+=M*M,w+=_*_,v+=M*_}const k=b/y-x/y*(x/y),S=w/y-m/y*(m/y);(k>Y||S>Y)&&(h=!0);const F=k>Y&&S>Y?(v/y-x/y*(m/y))/Math.sqrt(k*S):0;F>a&&(a=F)}return h?a:1}function bt(t){let e=0,n=0;for(let i=0;i<t.length;i++)e+=t[i],n+=t[i]*t[i];const r=t.length||1;return Math.sqrt(Math.max(0,n/r-e/r*(e/r)))}function vt(t){const e=new Float64Array(H);for(let r=0;r<t.length;r++)e[Math.min(H-1,Math.max(0,Math.floor(t[r]*H)))]++;const n=t.length||1;for(let r=0;r<H;r++)e[r]/=n;return e}function oe(t,e,n){const r=Math.min(t.width-1,Math.max(0,e)),i=Math.min(t.height-1,Math.max(0,n)),s=Math.floor(r),c=Math.floor(i),o=Math.min(t.width-1,s+1),a=Math.min(t.height-1,c+1),h=r-s,f=i-c,d=t.data,u=t.width,p=d[c*u+s]*(1-h)+d[c*u+o]*h,l=d[a*u+s]*(1-h)+d[a*u+o]*h;return p*(1-f)+l*f}function ce(t,e){const n=$t(t.width,t.height,xt),r=ht(t,n),i=ht(e,n),s=vt(r.data),c=vt(i.data);let o=0;for(let u=0;u<H;u++)o+=Math.abs(s[u]-c[u]);const a=Pt(t,e,xt),h=a.width*a.height;let f=0,d=0;for(let u=0;u<h;u++){f+=a.confAB[u]+a.confBA[u];const p=u%a.width,l=(u-p)/a.width;d+=Math.abs(r.data[u]-oe(i,p+a.ab[u*2],l+a.ab[u*2+1]))}return{correlation:ae(r,i),histogramDistance:o/2,meanConfidence:f/(2*h),warpedError:d/h,contrast:Math.min(bt(r.data),bt(i.data))}}function le(t){const e=ie;if(t.contrast<e.minContrast)return!1;const n=t.correlation<=e.strongCorrelation&&t.meanConfidence<=e.strongConfidence;return t.correlation<=e.correlation&&t.meanConfidence<=e.confidence&&(t.warpedError>=e.warpedError||t.histogramDistance>=e.histogram||n)}function fe(t,e){if(t.width!==e.width||t.height!==e.height)return{isCut:!0,correlation:0,histogramDistance:1,meanConfidence:0,warpedError:1,contrast:1};const n=ce(t,e);return{...n,isCut:le(n)}}const ue=192*1024*1024,de=96*1024*1024,he=t=>typeof t.data<"u";function Ft(t){const n=new OffscreenCanvas(t.width,t.height).getContext("2d",{willReadFrequently:!0});if(!n)throw new Error("2D canvas unavailable");n.drawImage(t,0,0);const r=n.getImageData(0,0,t.width,t.height);return{width:t.width,height:t.height,data:r.data}}async function pe(t){const e=new ImageData(new Uint8ClampedArray(t.data),t.width,t.height);return createImageBitmap(e)}class ye{frames=new tt(ue);sources=new tt(de);flows=new tt(48*1024*1024,e=>{e.kind==="gpu"&&e.pair.destroy()});cuts=new Map;gpu=null;gpuProbe=null;backend="auto";stats={frameHits:0,frameMisses:0,flowHits:0,flowMisses:0,gpuFrames:0,cpuFrames:0,blendFrames:0,cutFrames:0,cutChecks:0,lastComputeMs:0};inflight=new Map;setBackend(e){e!==this.backend&&(this.backend=e,this.flows.clear(),this.frames.clear())}getBackend(){return this.backend}clear(){this.frames.clear(),this.sources.clear(),this.flows.clear(),this.cuts.clear()}isCached(e,n,r){return this.frames.has(this.frameKey(e,n,r))}frameKey(e,n,r){const i=e.mode==="opticalFlow"?pt(j(e.quality)):"-",s=Math.round(e.plan.t*1e3);return`${e.sourceKey}|${e.plan.frameBefore}|${e.plan.frameAfter}|${s}|${e.mode}|${i}|${n}x${r}`}pairKey(e,n,r,i){return`${e.sourceKey}|${e.plan.frameBefore}|${e.plan.frameAfter}|${pt(j(e.quality))}|${n}x${r}|${i}`}async gpuInstance(){return this.backend==="cpu"?null:(this.gpu?.isLost&&(this.gpu=null,this.gpuProbe=null,this.flows.clear()),this.gpuProbe||(this.gpuProbe=J.create().then(e=>{this.gpu=e})),await this.gpuProbe,this.gpu)}async source(e,n,r){const i=`${e.sourceKey}|${r}`,s=this.sources.get(i);if(s)return{rgba:s,raw:s};const c=await e.loadFrame(n);if(!c)return{rgba:null,raw:null};const o=he(c)?c:Ft(c);return this.sources.set(i,o,o.data.byteLength),{rgba:o,raw:c}}async render(e){if(!e.plan.needsInterpolation)return null;const n=`${e.sourceKey}|${e.plan.frameBefore}|${e.plan.frameAfter}|${Math.round(e.plan.t*1e3)}|${e.mode}|${e.quality??"medium"}`,r=this.inflight.get(n);if(r)return r;const i=this.renderUncached(e).finally(()=>this.inflight.delete(n));return this.inflight.set(n,i),i}async renderUncached(e){const{plan:n}=e,r=await this.source(e,n.timeBefore,n.frameBefore);if(!r.rgba)return null;const i=r.rgba.width,s=r.rgba.height,c=this.frameKey(e,i,s),o=this.frames.get(c);if(o)return this.stats.frameHits++,{...o,path:e.mode==="frameBlending"?"blend":"cpu",cacheHit:!0};this.stats.frameMisses++;const a=await this.source(e,n.timeAfter,n.frameAfter);if(!a.rgba||a.rgba.width!==i||a.rgba.height!==s)return null;const h=typeof performance<"u"?performance.now():Date.now();let f;if(this.isCut(e,r.rgba,a.rgba)){const u=n.t<.5?r.rgba:a.rgba;f={data:new Uint8ClampedArray(u.data),path:"cut"},this.stats.cutFrames++}else e.mode==="frameBlending"?(f={data:re(r.rgba,a.rgba,n.t),path:"blend"},this.stats.blendFrames++):f=await this.opticalFlow(e,r,a,i,s);this.stats.lastComputeMs=(typeof performance<"u"?performance.now():Date.now())-h;const d={width:i,height:s,data:f.data};return this.frames.set(c,d,f.data.byteLength),{...d,path:f.path,cacheHit:!1}}isCut(e,n,r){const i=`${e.sourceKey}|${e.plan.frameBefore}|${e.plan.frameAfter}|${n.width}x${n.height}`;let s=this.cuts.get(i);return s===void 0&&(s=fe(n,r).isCut,this.stats.cutChecks++,this.cuts.size>=4096&&this.cuts.clear(),this.cuts.set(i,s)),s}async opticalFlow(e,n,r,i,s){const c=j(e.quality),o=n.rgba,a=r.rgba,h=await this.gpuInstance();if(h&&this.backend!=="cpu")try{const p=this.pairKey(e,i,s,"gpu");let l=this.flows.get(p);if(l?.kind!=="gpu"){this.stats.flowMisses++;const y=h.prepare(o,a,i,s,c);l={kind:"gpu",width:i,height:s,pair:y},this.flows.set(p,l,i*s*8)}else this.stats.flowHits++;const g=await h.synthesize(l.pair,e.plan.t);return this.stats.gpuFrames++,{data:g,path:"gpu"}}catch(p){if(this.backend==="gpu")throw p;this.gpu?.dispose(),this.gpu=null,this.gpuProbe=Promise.resolve(),this.flows.clear()}if(this.backend==="gpu")throw new Error("WebGPU compute is not available");const f=this.pairKey(e,i,s,"cpu");let d=this.flows.get(f);d?.kind!=="cpu"?(this.stats.flowMisses++,d={kind:"cpu",a:o,b:a,flow:Pt(o,a,c)},this.flows.set(f,d,d.flow.ab.byteLength*3)):this.stats.flowHits++;const u=St(d.a,d.b,d.flow,e.plan.t);return this.stats.cpuFrames++,{data:u,path:"cpu"}}}let et=null;function Et(){return et||(et=new ye),et}const ge={a:1,b:0,tx:0,ty:0};function K(t,e,n){return[t.a*e-t.b*n+t.tx,t.b*e+t.a*n+t.ty]}function xe(t){const e=t.a*t.a+t.b*t.b,n=t.a/e,r=-t.b/e;return{a:n,b:r,tx:-(n*t.tx-r*t.ty),ty:-(r*t.tx+n*t.ty)}}function at(t){return Math.hypot(t.a,t.b)}function Rt(t){return Math.atan2(t.b,t.a)*180/Math.PI}function Mt(t,e){if(e<=1)return t;const n=Math.ceil(t.width/e),r=Math.ceil(t.height/e),i=new Uint8ClampedArray(n*r*4),s=t.data;for(let c=0;c<r;c++){const o=Math.min(t.height,(c+1)*e);for(let a=0;a<n;a++){const h=Math.min(t.width,(a+1)*e);let f=0,d=0,u=0,p=0,l=0;for(let y=c*e;y<o;y++)for(let x=a*e;x<h;x++){const m=(y*t.width+x)*4;f+=s[m],d+=s[m+1],u+=s[m+2],p+=s[m+3],l++}const g=(c*n+a)*4;i[g]=Math.round(f/l),i[g+1]=Math.round(d/l),i[g+2]=Math.round(u/l),i[g+3]=Math.round(p/l)}}return{width:n,height:r,data:i}}function At(t){const e=t.width*t.height,n=new Float32Array(e),r=t.data;for(let i=0;i<e;i++)n[i]=(.299*r[i*4]+.587*r[i*4+1]+.114*r[i*4+2])/255;return n}function _t(t,e,n,r=B.maxFeatures){const i=e*n,s=new Float32Array(i),c=new Float32Array(i),o=new Float32Array(i);for(let y=1;y<n-1;y++)for(let x=1;x<e-1;x++){const m=y*e+x,b=(t[m+1]-t[m-1])*.5,w=(t[m+e]-t[m-e])*.5;s[m]=b*b,c[m]=b*w,o[m]=w*w}const a=2,h=new Float32Array(i),f=Math.max(B.featureMargin,B.patchRadius+2);for(let y=f;y<n-f;y++)for(let x=f;x<e-f;x++){let m=0,b=0,w=0;for(let S=-a;S<=a;S++){const F=(y+S)*e+x;for(let A=-a;A<=a;A++)m+=s[F+A],b+=c[F+A],w+=o[F+A]}const v=m+w,k=m*w-b*b;h[y*e+x]=v/2-Math.sqrt(Math.max(0,v*v/4-k))}let d=0;for(let y=0;y<i;y++)h[y]>d&&(d=h[y]);if(d<=0)return[];const u=d*.02,p=[];for(let y=f;y<n-f;y++)for(let x=f;x<e-f;x++){const m=h[y*e+x];if(m<u)continue;let b=!0;for(let w=-1;w<=1&&b;w++)for(let v=-1;v<=1;v++)if((v||w)&&h[(y+w)*e+x+v]>m){b=!1;break}b&&p.push({x,y,s:m})}p.sort((y,x)=>x.s-y.s||y.y-x.y||y.x-x.x);const l=[],g=B.featureSpacing*B.featureSpacing;for(const y of p){let x=!0;for(const m of l){const b=m.x-y.x,w=m.y-y.y;if(b*b+w*w<g){x=!1;break}}if(x&&(l.push({x:y.x,y:y.y}),l.length>=r))break}return l}function Bt(t,e,n){const r=B.patchRadius,i=(2*r+1)*(2*r+1);return n.map(s=>{const c=new Float32Array(i);let o=0,a=0;for(let d=-r;d<=r;d++)for(let u=-r;u<=r;u++){const p=t[(s.y+d)*e+s.x+u];c[a++]=p,o+=p}o/=i;let h=0;for(let d=0;d<i;d++)c[d]-=o,h+=c[d]*c[d];if(h<1e-6)return null;const f=1/Math.sqrt(h);for(let d=0;d<i;d++)c[d]*=f;return c})}function me(t,e,n,r){const i=_t(t,n,r),s=_t(e,n,r);if(i.length===0||s.length===0)return[];const c=Bt(t,n,i),o=Bt(e,n,s),a=(2*B.patchRadius+1)**2,h=(p,l)=>p.map(g=>{let y=-1,x=-2,m=-2;if(g)for(let b=0;b<l.length;b++){const w=l[b];if(!w)continue;let v=0;for(let k=0;k<a;k++)v+=g[k]*w[k];v>x?(m=x,x=v,y=b):v>m&&(m=v)}return{j:y,ncc:x,second:m}}),f=h(c,o),d=h(o,c),u=[];for(let p=0;p<i.length;p++){const l=f[p];l.j<0||l.ncc<B.minNcc||d[l.j].j===p&&(1-l.ncc>B.ratio*(1-l.second)&&l.second>0||u.push({a:i[p],b:s[l.j],ncc:l.ncc}))}return u}function we(t){let e=t>>>0;return()=>{e=e+1831565813>>>0;let n=e;return n=Math.imul(n^n>>>15,n|1),n^=n+Math.imul(n^n>>>7,n|61),((n^n>>>14)>>>0)/4294967296}}function Ct(t){const e=t.length;if(e<2)return null;let n=0,r=0,i=0,s=0;for(const d of t)n+=d.a.x,r+=d.a.y,i+=d.b.x,s+=d.b.y;n/=e,r/=e,i/=e,s/=e;let c=0,o=0,a=0;for(const d of t){const u=d.a.x-n,p=d.a.y-r,l=d.b.x-i,g=d.b.y-s;c+=u*l+p*g,o+=u*g-p*l,a+=u*u+p*p}if(a<1e-9)return null;const h=c/a,f=o/a;return{a:h,b:f,tx:i-(h*n-f*r),ty:s-(f*n+h*r)}}function be(t){const e={similarity:ge,accepted:!1,matches:t.length,inliers:0};if(t.length<2)return e;const n=we(B.seed),r=B.inlierDistance*B.inlierDistance,i=u=>{let p=0;for(const l of t){const[g,y]=K(u,l.a.x,l.a.y),x=g-l.b.x,m=y-l.b.y;x*x+m*m<=r&&p++}return p};let s=-1,c=null;for(let u=0;u<B.ransacIterations;u++){const p=Math.floor(n()*t.length);let l=Math.floor(n()*t.length);l===p&&(l=(l+1)%t.length);const g=Ct([t[p],t[l]]);if(!g)continue;const y=at(g);if(y<B.minScale||y>B.maxScale)continue;const x=i(g);x>s&&(s=x,c=g)}if(!c)return e;let o=c;for(let u=0;u<3;u++){const p=t.filter(g=>{const[y,x]=K(o,g.a.x,g.a.y);return(y-g.b.x)**2+(x-g.b.y)**2<=r}),l=Ct(p);if(!l)break;o=l}const a=i(o),h=at(o),f=Math.abs(Rt(o)),d=a>=B.minInliers&&h>=B.minScale&&h<=B.maxScale&&f<=B.maxRotationDeg;return d?{similarity:o,accepted:d,matches:t.length,inliers:a}:{...e,inliers:a}}function ve(t,e){return be(me(At(t),At(e),t.width,t.height))}function Me(t,e){const{width:n,height:r}=t,i=new Uint8ClampedArray(n*r*4),s=new Uint8Array(n*r),c=t.data;for(let o=0;o<r;o++)for(let a=0;a<n;a++){const[h,f]=K(e,a,o),d=h>=0&&h<=n-1&&f>=0&&f<=r-1,u=h<0?0:h>n-1?n-1:h,p=f<0?0:f>r-1?r-1:f,l=Math.floor(u),g=Math.floor(p),y=Math.min(n-1,l+1),x=Math.min(r-1,g+1),m=u-l,b=p-g,w=(g*n+l)*4,v=(g*n+y)*4,k=(x*n+l)*4,S=(x*n+y)*4,F=(o*n+a)*4;for(let A=0;A<4;A++){const R=c[w+A]*(1-m)+c[v+A]*m,M=c[k+A]*(1-m)+c[S+A]*m;i[F+A]=Math.round(R*(1-b)+M*b)}s[o*n+a]=d?1:0}return{frame:{width:n,height:r,data:i},valid:s}}const Ae=t=>({width:t.width,height:t.height,ab:t.ab,ba:t.ba,confAB:t.confAB,confBA:t.confBA}),ot={name:"cpu",async compute(t,e,n,r){return Ae(await Ht(t,e,n,r))}};class ct extends Error{constructor(){super("Morph Cut analysis cancelled"),this.name="MorphCutCancelled"}}const nt=()=>typeof performance<"u"?performance.now():Date.now();function _e(t,e,n){return Math.max(1,Math.ceil(Math.max(t,e)/n))}const L=(t,e,n)=>t<e?e:t>n?n:t;function Be(t,e,n,r,i,s){const c=L(r,0,e-1),o=L(i,0,n-1),a=Math.floor(c),h=Math.floor(o),f=Math.min(e-1,a+1),d=Math.min(n-1,h+1),u=c-a,p=o-h;for(let l=0;l<2;l++){const g=t[(h*e+a)*2+l]*(1-u)+t[(h*e+f)*2+l]*u,y=t[(d*e+a)*2+l]*(1-u)+t[(d*e+f)*2+l]*u;s[l]=g*(1-p)+y*p}}function Ce(t,e,n,r,i){const s=L(r,0,e-1),c=L(i,0,n-1),o=Math.floor(s),a=Math.floor(c),h=Math.min(e-1,o+1),f=Math.min(n-1,a+1),d=s-o,u=c-a,p=t[a*e+o]*(1-d)+t[a*e+h]*d,l=t[f*e+o]*(1-d)+t[f*e+h]*d;return p*(1-u)+l*u}function ke(t,e,n){const{width:r,height:i}=t,s=xe(e),c=new Float32Array(r*i*2),o=new Float32Array(r*i*2),a=new Float32Array(r*i),h=new Float32Array(r*i),f=[0,0],d=(u,p)=>u>=0&&u<=r-1&&p>=0&&p<=i-1;for(let u=0;u<i;u++)for(let p=0;p<r;p++){const l=u*r+p,g=t.ab[l*2],y=t.ab[l*2+1],[x,m]=K(e,p+g,u+y);c[l*2]=x-p,c[l*2+1]=m-u,a[l]=d(x,m)?t.confAB[l]:0;const[b,w]=K(s,p,u);if(d(b,w)){Be(t.ba,r,i,b,w,f),o[l*2]=b+f[0]-p,o[l*2+1]=w+f[1]-u;const v=n[L(Math.round(w),0,i-1)*r+L(Math.round(b),0,r-1)];h[l]=v?Ce(t.confBA,r,i,b,w):0}else o[l*2]=0,o[l*2+1]=0,h[l]=0}return{width:r,height:i,ab:c,ba:o,confAB:a,confBA:h}}function rt(t,e,n){const r=L(e,0,t.width-1),i=L(n,0,t.height-1),s=Math.floor(r),c=Math.floor(i),o=Math.min(t.width-1,s+1),a=Math.min(t.height-1,c+1),h=r-s,f=i-c,d=t.data,u=[0,0,0];for(let p=0;p<3;p++){const l=d[(c*t.width+s)*4+p]*(1-h)+d[(c*t.width+o)*4+p]*h,g=d[(a*t.width+s)*4+p]*(1-h)+d[(a*t.width+o)*4+p]*h;u[p]=l*(1-f)+g*f}return u}function $e(t,e,n,r){const{width:i,height:s}=n,c=i*s;let o=0,a=0,h=0,f=0,d=0,u=0;for(let w=0;w<c;w++){const v=(n.confAB[w]+n.confBA[w])*.5;a+=v,v>.5&&o++;const k=n.ab[w*2],S=n.ab[w*2+1];if(h=Math.max(h,Math.hypot(k,S)),n.confAB[w]>.5){const F=w%i,A=w/i|0,R=rt(t,F,A),M=rt(e,F+k,A+S),_=rt(e,F,A);f+=Math.abs(R[0]-M[0])+Math.abs(R[1]-M[1])+Math.abs(R[2]-M[2]),d+=Math.abs(R[0]-_[0])+Math.abs(R[1]-_[1])+Math.abs(R[2]-_[2]),u++}}const p=o/c,l=a/c,g=u===0?1:d<1e-6?0:f/d,y=h/Math.hypot(i,s),m={confidence:Math.max(0,Math.min(1,.5*l+.5*Math.min(1,p/.7))),confidentFraction:p,meanConfidence:l,alignedErrorRatio:g,inliers:r.inliers,matches:r.matches,maxDisplacementFraction:y,similarity:{scale:at(r.similarity),rotationDeg:Rt(r.similarity),tx:r.similarity.tx,ty:r.similarity.ty}};let b;return p<B.minConfidentFraction?b="too little of the picture could be matched":l<B.minMeanConfidence?b="the match confidence is too low":g>B.maxAlignedErrorRatio?b="aligning the shots does not make them agree":y>B.maxDisplacementFraction&&(b="the shots are too far apart"),{metrics:m,ok:b===void 0,reason:b}}const Pe=t=>({confidence:0,confidentFraction:0,meanConfidence:0,alignedErrorRatio:1,inliers:0,matches:0,maxDisplacementFraction:0,similarity:{scale:1,rotationDeg:0,tx:0,ty:0}});async function Se(t,e,n){const r=nt(),i=n.backend??ot,s=n.quality??"medium",c=qt[s],o=n.onProgress??(()=>{}),a=w=>{if(n.signal?.aborted)throw new ct;o(w)};if(a(0),t.width!==e.width||t.height!==e.height)return{key:n.key,ok:!1,reason:"the two frames differ in size",field:null,metrics:Pe(),backend:i.name,analysisMs:nt()-r};const h=_e(t.width,t.height,c.maxDim),f=Mt(t,h),d=Mt(e,h);a(.05);const u=ve(f,d);a(.15),await new Promise(w=>setTimeout(w,0));const{frame:p,valid:l}=Me(d,u.similarity),g={maxDim:Math.max(f.width,f.height),levels:c.levels,iterations:c.iterations,radius:c.radius},y=await i.compute(f,p,g,(w,v)=>a(.15+.75*(w/v))),x=ke(y,u.similarity,l),m=$e(f,d,x,u);a(1);const b=nt()-r;return m.ok?{key:n.key,ok:!0,field:x,metrics:m.metrics,backend:i.name,analysisMs:b}:{key:n.key,ok:!1,reason:m.reason??ft,field:null,metrics:m.metrics,backend:i.name,analysisMs:b}}let q=null,N=null;const D=new Map;async function dt(){if(Et().getBackend()==="cpu")return null;if(N?.isLost){N=null,q=null;for(const t of D.values())t.destroy();D.clear()}return q||(q=J.create().then(t=>(N=t,t))),q}function Ut(){for(const t of D.values())t.destroy();D.clear(),N?.dispose(),N=null,q=null}async function It(){const t=await dt();return t?{name:"gpu",async compute(e,n,r,i){const s=t.prepare(e,n,e.width,e.height,r);try{const c=await t.readFlow(s);return i?.(1,1),c}finally{s.destroy()}}}:null}async function Tt(){try{return await It()??ot}catch{return ot}}function Dt(t,e){return{width:t.width,height:t.height,factor:e/t.width,ab:t.ab,ba:t.ba,confAB:t.confAB,confBA:t.confBA}}function Fe(t,e,n){const r=t.width/t.height,i=e/n;return Math.abs(r-i)/i<.02}const lt={gpuFrames:0,cpuFrames:0,lastRenderMs:0};async function Ee(t,e,n,r){const i=typeof performance<"u"?performance.now():Date.now(),s=await Re(t,e,n,r);return lt[s.path==="gpu"?"gpuFrames":"cpuFrames"]++,lt.lastRenderMs=(typeof performance<"u"?performance.now():Date.now())-i,s}async function Re(t,e,n,r){const i=t.field;if(!i)throw new Error("Morph Cut analysis has no field");const s=e.width,c=e.height,o=await dt();if(o)try{const a=`${t.key}|${s}`;let h=D.get(a);if(!h)for(h=o.uploadFields(i.width,i.height,s/i.width,i),D.set(a,h);D.size>6;){const f=D.keys().next().value;D.get(f)?.destroy(),D.delete(f)}return{data:await o.synthesizeWith(h,e,n,s,c,r),path:"gpu"}}catch{Ut(),q=Promise.resolve(null)}return{data:St(e,n,Dt(i,s),r),path:"cpu"}}const Ge=Object.freeze(Object.defineProperty({__proto__:null,createGpuDenseBackend:It,disposeMorphGpu:Ut,fieldFitsFrame:Fe,fieldToFlowPair:Dt,getMorphGpu:dt,morphRenderStats:lt,pickDenseBackend:Tt,renderMorphFrame:Ee},Symbol.toStringTag,{value:"Module"})),Le=Object.freeze(Object.defineProperty({__proto__:null,bitmapToRGBA:Ft,getTimeInterpolator:Et,rgbaToBitmap:pe},Symbol.toStringTag,{value:"Module"})),it=new Map,st=new Map,V=new Map;function Ue(t){const e=V.get(t);return e?(e.abort(),!0):!1}function Ie(t){const e=ut();e.getState(t).status==="cancelled"&&e.clearState(t)}function Te(t){return`morph${Wt}|${t.sourceKeyA}@${t.timeA.toFixed(4)}|${t.sourceKeyB}@${t.timeB.toFixed(4)}|${t.width}x${t.height}|${t.quality}`}function kt(t,e){const n=ut();n.activate(t.transitionId,t.key);const r=n.getState(t.transitionId);r.key===t.key&&(r.status==="ready"||r.status==="failed")||n.setState(t.transitionId,{status:e.ok?"ready":"failed",progress:1,message:e.ok?"":ft,key:t.key,analysisMs:e.analysisMs,backend:e.backend,confidence:e.metrics.confidence})}function De(t){const e=ut(),n=e.getResult(t.key);if(n)return st.set(t.transitionId,t.key),kt(t,n),Promise.resolve(n);const r=e.getState(t.transitionId);if(r.status==="cancelled"&&r.key===t.key)return Promise.resolve(null);const i=it.get(`${t.transitionId}|${t.key}`);if(i)return i;st.set(t.transitionId,t.key),e.deactivate(t.transitionId),e.setState(t.transitionId,{status:"analysing",progress:0,message:yt,key:t.key});const s=new AbortController;V.set(t.transitionId,s);const c=(async()=>{try{const o=await t.loadFrames();if(s.signal.aborted)throw new ct;if(!o)return e.setState(t.transitionId,{status:"failed",progress:1,message:"Morph Cut could not read the frames at this cut",key:t.key}),null;const a=await Tt(),h=await Se(o.a,o.b,{key:t.key,quality:t.quality,backend:a,signal:s.signal,onProgress:f=>e.setState(t.transitionId,{status:"analysing",progress:f,message:yt,key:t.key})});return e.putResult(t.key,h),st.get(t.transitionId)===t.key&&kt(t,h),h}catch(o){return o instanceof ct?(e.setState(t.transitionId,{status:"cancelled",progress:0,message:Nt,key:t.key}),null):(console.warn("[MorphCut] analysis failed:",o),e.setState(t.transitionId,{status:"failed",progress:1,message:ft,key:t.key}),null)}})().finally(()=>{it.delete(`${t.transitionId}|${t.key}`),V.get(t.transitionId)===s&&V.delete(t.transitionId)});return it.set(`${t.transitionId}|${t.key}`,c),c}const Oe=Object.freeze(Object.defineProperty({__proto__:null,cancelMorphCutAnalysis:Ue,morphCutCacheKey:Te,restartMorphCutAnalysis:Ie,runMorphCutAnalysis:De},Symbol.toStringTag,{value:"Module"}));export{Oe as a,Ge as m,Le as r};
