/* Repeat Baker Pro - one Blockbench plugin (Mobile + Desktop)
   File name MUST stay: repeat_baker_pro.js
   Repeat fix, window options, One Bake, plus Export Doctor checks and MTL colors. */
(function () {
'use strict';
const Doctor = (function () {
'use strict';

const ID = 'bedrock_export_doctor';
const ACTIONS = ['bed_check', 'bed_fixall', 'bed_choose', 'bed_mtl', 'bed_auto', 'bed_help'];
const MAX_TRIS = 20000;
let busy = false;
const errLog = [];
let faults = [];

/* ---------- pacing: work in small slices so no device freezes ---------- */
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const LOW = (() => { try { return /Android|iPhone|iPad/i.test(navigator.userAgent) || (navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4); } catch (e) { return false; } })();
const BUDGET = LOW ? 8 : 18;            // ms of work per frame
const MAX_PIXELS = LOW ? 8e6 : 16e6;    // canvas safety limit
let t0 = 0, ctr = 0;
const nextFrame = () => new Promise(r => (typeof requestAnimationFrame === 'function') ? requestAnimationFrame(() => r()) : setTimeout(r, 0));
async function tick() { if (++ctr % 24) return; if (nowMs() - t0 > BUDGET) { await nextFrame(); t0 = nowMs(); } }
const prog = f => { try { Blockbench.setProgress(f); } catch (e) {} };
async function guard(label, fn) {   // one failing step never stops the rest
  try { return await fn(); }
  catch (e) { faults.push(label + ': ' + (e && e.message || e)); errLog.push(label + '\n' + (e && e.stack || e)); return undefined; }
}

/* ---------- helpers ---------- */
const toast = (m, t) => { try { Blockbench.showQuickMessage(m, t || 2500); } catch (e) {} };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const cubes = () => (window.Cube && Cube.all) ? Cube.all.slice() : [];
const meshes = () => (window.Mesh && Mesh.all) ? Mesh.all.slice() : [];
const els = () => cubes().concat(meshes());
const groups = () => (window.Group && Group.all) ? Group.all.slice() : [];
const texList = () => (window.Texture && Texture.all) ? Texture.all.slice() : [];
const sanitize = s => String(s || '').toLowerCase().replace(/[^a-z0-9_.]+/g, '_').replace(/_+/g, '_').replace(/^[_.]+|[_.]+$/g, '');
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vlen = a => Math.sqrt(dot(a, a));
const r2 = n => Math.round(n * 100) / 100;
const isBedrockProject = () => { try { return !!Project; } catch (e) { return false; } };
const fmtBlocks = n => (Math.round(n / 16 * 10) / 10) + ' blocks';

function copyText(t) {
  const fail = () => toast('Copy failed. Select the text by hand.');
  try { navigator.clipboard.writeText(t).then(() => toast('Copied'), fail); } catch (e) { fail(); }
}
function showText(title, text) {
  new Dialog({ id: 'bed_text_dlg', title, form: { txt: { type: 'textarea', value: text, height: 320 } },
    buttons: ['Copy', 'Close'], onButton(i) { if (i === 0) copyText(text); } }).show();
}
async function safe(name, fn) {
  if (busy) return toast('Another Export Doctor task is running');
  busy = true; faults = []; t0 = nowMs(); ctr = 0;
  try { await fn(); }
  catch (e) {
    console.error(e);
    const entry = ['Time: ' + new Date().toISOString(), 'Action: ' + name, 'Error: ' + (e && e.message || e), 'Stack: ' + (e && e.stack || 'n/a')].join('\n');
    errLog.push(entry); showText('Error in ' + name, entry);
  } finally { busy = false; prog(0); }
}
async function getImage(tex) {
  const im = tex.img;
  if (im && im.complete && (im.naturalWidth || im.width)) return im;
  const src = tex.source || (im && im.src);
  return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Image decode failed: ' + tex.name)); i.src = src; });
}

/* ---------- mesh analysis ---------- */
function faceInfo(m, f) {
  const vs = (f.vertices || []).map(k => m.vertices[k]);
  if (vs.length < 3 || vs.some(v => !v)) return null;
  const n = [0, 0, 0]; let c = [0, 0, 0];
  vs.forEach((cur, i) => {
    const nx = vs[(i + 1) % vs.length];
    n[0] += (cur[1] - nx[1]) * (cur[2] + nx[2]);
    n[1] += (cur[2] - nx[2]) * (cur[0] + nx[0]);
    n[2] += (cur[0] - nx[0]) * (cur[1] + nx[1]);
    c = [c[0] + cur[0], c[1] + cur[1], c[2] + cur[2]];
  });
  const area = vlen(n) / 2;
  return { vs, n, area, center: c.map(x => x / vs.length) };
}
async function analyzeMesh(m) {
  const out = { dups: [], degens: [], ngons: [], unusedV: [], reversedPairs: 0, flipped: false, tris: 0, faces: 0 };
  const seen = new Map(); let valid = 0; const infos = [];
  for (const k in m.faces) {
    await tick();
    const f = m.faces[k]; out.faces++;
    const nv = (f.vertices || []).length; out.tris += Math.max(0, nv - 2);
    const info = faceInfo(m, f);
    if (!info || info.area < 1e-4) { out.degens.push(k); continue; }
    if (nv > 4) out.ngons.push(k);
    const key = info.vs.map(v => v.map(r2).join(',')).sort().join('|');
    const arr = seen.get(key) || [];
    if (arr.some(o => dot(o, info.n) > 0)) out.dups.push(k);
    else { if (arr.some(o => dot(o, info.n) < 0)) out.reversedPairs++; arr.push(info.n); seen.set(key, arr); }
    valid++; infos.push(info);
  }
  const usedV = new Set(); Object.values(m.faces).forEach(f => (f.vertices || []).forEach(v => usedV.add(v)));
  out.unusedV = Object.keys(m.vertices || {}).filter(k => !usedV.has(k));
  // inside-out only for solid-looking meshes: centroid from USED vertices, and thickness in all 3 axes
  let flipped = false;
  if (valid >= 6 && out.reversedPairs === 0) {
    const pts = []; Object.values(m.faces).forEach(f => (f.vertices || []).forEach(k => { if (m.vertices[k]) pts.push(m.vertices[k]); }));
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; let cen = [0, 0, 0];
    pts.forEach(v => { for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], v[i]); mx[i] = Math.max(mx[i], v[i]); cen[i] += v[i] / pts.length; } });
    const d = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    if (Math.min(d[0], d[1], d[2]) >= 0.05 * Math.max(d[0], d[1], d[2], 1e-9)) {
      let inward = 0; infos.forEach(i => { if (dot(i.n, sub(i.center, cen)) < 0) inward++; });
      flipped = inward / valid >= 0.9;
    }
  }
  out.flipped = flipped;
  return out;
}
function extents() {
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; let n = 0;
  const add = p => { if (!p || p.some(x => !isFinite(x))) return; for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], p[i]); mx[i] = Math.max(mx[i], p[i]); } n++; };
  cubes().forEach(c => { add(c.from); add(c.to); });
  meshes().forEach(m => { const o = m.origin || [0, 0, 0]; Object.values(m.vertices || {}).forEach(v => add([o[0] + v[0], o[1] + v[1], o[2] + v[2]])); });
  return n ? { mn, mx } : null;
}
function wantedBox(e) {
  const hx = Math.max(Math.abs(e.mn[0]), Math.abs(e.mx[0])), hz = Math.max(Math.abs(e.mn[2]), Math.abs(e.mx[2]));
  return [Math.ceil(Math.max(hx, hz) * 2 / 16) + 1, Math.ceil((e.mx[1] - e.mn[1]) / 16) + 1, r2((e.mn[1] + e.mx[1]) / 2 / 16)];
}

/* ---------- diagnosis ---------- */
async function diagnose(maxTex) {
  maxTex = maxTex || 2048;
  const res = { checks: [], score: 100, stats: {} };
  const add = (id, title, count, sev, detail, weight) => { res.checks.push({ id, title, count, sev: count ? sev : 'ok', detail: count ? detail : 'No problem found', weight }); if (count) res.score -= weight; };
  let dups = 0, degens = 0, ngons = 0, flips = 0, tris = cubes().length * 12, faces = 0;
  let unusedV = 0; const ms = meshes();
  for (let i = 0; i < ms.length; i++) {
    const a = await guard('analyze ' + (ms[i].name || 'mesh'), () => analyzeMesh(ms[i]));
    if (a) { dups += a.dups.length; degens += a.degens.length; ngons += a.ngons.length; unusedV += a.unusedV.length; if (a.flipped) flips++; tris += a.tris; faces += a.faces; }
    prog((i + 1) / ms.length * 0.9);
  }
  add('dup', 'Duplicate faces (flicker)', dups, 'bad', dups + ' faces sit exactly on top of another face. Two-sided faces are kept.', 12);
  add('degen', 'Zero-area faces', degens, 'warn', degens + ' faces have no surface.', 5);
  add('ngon', 'Faces with more than 4 corners', ngons, 'bad', 'Bedrock meshes only allow triangles and quads. ' + ngons + ' faces will be split into triangles.', 18);
  add('flip', 'Inside-out meshes', flips, 'bad', flips + ' meshes have faces pointing inward (invisible or dark in game).', 15);
  add('verts', 'Unused vertices', unusedV, 'warn', unusedV + ' vertices belong to no face and only bloat the export.', 2);
  let badNum = 0; els().forEach(el => { const chk = a => a && a.some(x => !isFinite(x)); if (chk(el.from) || chk(el.to) || chk(el.origin) || (el.vertices && Object.values(el.vertices).some(chk))) badNum++; });
  add('nan', 'Broken position numbers', badNum, 'bad', badNum + ' elements have invalid (NaN) positions that can crash the export.', 15);
  const seen = new Set(); let badNames = 0;
  groups().forEach(g => { const n = String(g.name || '').trim().toLowerCase(); if (!n || seen.has(n)) badNames++; seen.add(n); });
  add('names', 'Duplicate or empty bone names', badNames, 'bad', badNames + ' bones share a name (not case-sensitive in Bedrock) or have none.', 12);
  let geoBad = 0;
  if (isBedrockProject() && typeof Project.geometry_name === 'string') {
    const g = Project.geometry_name; if (!g.trim() || /[^a-z0-9_.]/.test(g)) geoBad = 1;
  }
  add('geo', 'Geometry identifier', geoBad, 'bad', 'The identifier is empty or has capitals, spaces or symbols.', 12);
  const e = extents(); let boxBad = 0, scaleBad = 0, groundBad = 0;
  if (e) {
    const w = wantedBox(e), vb = isBedrockProject() && Array.isArray(Project.visible_box) ? Project.visible_box : null;
    if (vb && (vb[0] < w[0] - 0.01 || vb[1] < w[1] - 0.01)) boxBad = 1;
    const big = Math.max(e.mx[0] - e.mn[0], e.mx[1] - e.mn[1], e.mx[2] - e.mn[2]);
    if (big > 256 * 16 || big < 0.25 * 16) scaleBad = 1;
    if (Math.abs(e.mn[1]) >= 8) groundBad = 1;
    res.stats.extent = e; res.stats.big = big;
  }
  add('bounds', 'Visible bounds too small', boxBad, 'warn', 'The model can vanish when the camera looks away. Bounds will grow, never shrink.', 10);
  add('scale', 'Model size looks wrong', scaleBad, 'warn', 'Longest side is ' + (e ? fmtBlocks(res.stats.big) : '') + '. Imported models often arrive at the wrong scale.', 8);
  add('ground', 'Model bottom is off the ground', groundBad, 'warn', e ? 'Lowest point is ' + fmtBlocks(e.mn[1]) + ' from the ground line.' : '', 3);
  const huge = texList().filter(t => !/^baked atlas/i.test(t.name) && Math.max(t.width, t.height) > maxTex);
  const odd = texList().filter(t => !/^baked atlas/i.test(t.name) && ((t.width & (t.width - 1)) || (t.height & (t.height - 1))));
  add('npot', 'Odd texture sizes (not power of 2)', odd.length, 'warn', odd.map(t => t.name + ' ' + t.width + 'x' + t.height).join(', '), 6);
  add('huge', 'Textures above ' + maxTex + 'px', huge.length, 'warn', huge.map(t => t.name + ' ' + t.width + 'x' + t.height).join(', '), 8);
  add('tris', 'Triangle count', tris > MAX_TRIS ? 1 : 0, 'warn', tris + ' triangles. Above ' + MAX_TRIS + ' can lag. Delete hidden faces or simplify by hand.', 6);
  const usedT = new Set(); els().forEach(el => { for (const k in el.faces) if (el.faces[k] && el.faces[k].texture) usedT.add(el.faces[k].texture); });
  const unusedT = texList().filter(t => !usedT.has(t.uuid)).length;
  if (unusedT) res.checks.push({ id: 'unusedtex', title: 'Unused textures', count: unusedT, sev: 'info', detail: unusedT + ' textures are not used by any face (kept, never deleted).', weight: 0 });
  if (texList().length > 1) res.checks.push({ id: 'multi', title: 'Several textures', count: texList().length, sev: 'info', detail: texList().length + ' textures. Bedrock entities use one texture per material.', weight: 0 });
  res.stats.tris = tris; res.stats.faces = faces + cubes().length * 6;
  res.score = clamp(Math.round(res.score), 0, 100);
  return res;
}

/* ---------- fixes ---------- */
async function fixMeshes(o) {
  const c = { dup: 0, degen: 0, ngon: 0, flip: 0, verts: 0 };
  const ms = meshes();
  for (let mi = 0; mi < ms.length; mi++) {
    const m = ms[mi];
    await guard('fix ' + (m.name || 'mesh'), async () => {
      const a = await analyzeMesh(m); const gone = new Set();
      if (o.degen) a.degens.forEach(k => { delete m.faces[k]; gone.add(k); c.degen++; });
      if (o.dup) a.dups.forEach(k => { if (!gone.has(k)) { delete m.faces[k]; gone.add(k); c.dup++; } });
      if (o.ngon) for (const k of a.ngons) {
        await tick();
        const f = m.faces[k]; if (!f || gone.has(k)) continue;
        const v = f.vertices;
        for (let i = 1; i < v.length - 1; i++) {
          const t = [v[0], v[i], v[i + 1]], uv = {};
          t.forEach(key => { uv[key] = f.uv && f.uv[key] ? f.uv[key].slice() : [0, 0]; });
          m.addFaces(new MeshFace(m, { vertices: t, uv, texture: f.texture }));
        }
        delete m.faces[k]; c.ngon++;
      }
      if (o.flip && a.flipped) { Object.keys(m.faces).forEach(k => m.faces[k].vertices.reverse()); c.flip++; }
      if (o.verts) {
        const used = new Set(); Object.values(m.faces).forEach(f => (f.vertices || []).forEach(v => used.add(v)));
        Object.keys(m.vertices).forEach(k => { if (!used.has(k)) { delete m.vertices[k]; c.verts++; } });
      }
    });
    prog(0.1 + (mi + 1) / ms.length * 0.5);
  }
  return c;
}
function fixNaN() {
  let n = 0; const fix = a => { if (a && a.some(x => !isFinite(x))) { n++; return a.map(x => isFinite(x) ? x : 0); } return a; };
  els().forEach(el => { if (el.from) el.from = fix(el.from); if (el.to) el.to = fix(el.to); if (el.origin) el.origin = fix(el.origin); if (el.vertices) Object.keys(el.vertices).forEach(k => { el.vertices[k] = fix(el.vertices[k]); }); });
  return n;
}
function fixNames() {
  const seen = new Set(); let n = 0;
  groups().forEach(g => {
    let base = String(g.name || '').trim() || 'bone', name = base, i = 2;
    while (seen.has(name.toLowerCase())) name = base + '_' + (i++);
    if (name !== g.name) { g.name = name; n++; }
    seen.add(name.toLowerCase());
  });
  return n;
}
function fixGeo() {
  if (!isBedrockProject() || typeof Project.geometry_name !== 'string') return 0;
  const g = Project.geometry_name; if (g.trim() && !/[^a-z0-9_.]/.test(g)) return 0;
  Project.geometry_name = sanitize(g || Project.name || 'model') || 'model';
  return 1;
}
function fixBounds() {
  const e = extents(); if (!e || !isBedrockProject() || !Array.isArray(Project.visible_box)) return 0;
  const w = wantedBox(e), vb = Project.visible_box; let ch = 0;
  if (vb[0] < w[0]) { vb[0] = w[0]; ch = 1; }
  if (vb[1] < w[1]) { vb[1] = w[1]; ch = 1; }
  if (ch) vb[2] = w[2];
  return ch;
}
function moveAll(d) {
  const mv = a => [a[0] + d[0], a[1] + d[1], a[2] + d[2]];
  cubes().forEach(c => { c.from = mv(c.from); c.to = mv(c.to); if (c.origin) c.origin = mv(c.origin); });
  meshes().forEach(m => { if (m.origin) m.origin = mv(m.origin); });
  groups().forEach(g => { if (g.origin) g.origin = mv(g.origin); });
}
function scaleAll(s) {
  const sc = a => [a[0] * s, a[1] * s, a[2] * s];
  cubes().forEach(c => { c.from = sc(c.from); c.to = sc(c.to); if (c.origin) c.origin = sc(c.origin); });
  meshes().forEach(m => { if (m.origin) m.origin = sc(m.origin); Object.keys(m.vertices || {}).forEach(k => { m.vertices[k] = sc(m.vertices[k]); }); });
  groups().forEach(g => { if (g.origin) g.origin = sc(g.origin); });
}
const potUp = n => Math.pow(2, Math.ceil(Math.log2(Math.max(n, 1))));
async function resizeTextures(o) {
  let n = 0;
  for (const tex of texList()) {
    if (/^baked atlas/i.test(tex.name)) continue;
    let w = tex.width, h = tex.height;
    if (o.huge && Math.max(w, h) > o.maxTex) { const s = o.maxTex / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
    if (o.npot) { w = Math.min(potUp(w), o.maxTex); h = Math.min(potUp(h), o.maxTex); }
    if (w === tex.width && h === tex.height) continue;
    await guard('resize ' + tex.name, async () => {
      if (w * h > MAX_PIXELS) throw new Error('target ' + w + 'x' + h + ' is too large for this device, skipped');
      const img = await getImage(tex);
      const cv = document.createElement('canvas'); cv.width = Math.max(1, w); cv.height = Math.max(1, h);
      const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false; ctx.drawImage(img, 0, 0, cv.width, cv.height);
      const nt = new Texture({ name: tex.name }).fromDataURL(cv.toDataURL('image/png')).add(false);
      els().forEach(el => { for (const k in el.faces) if (el.faces[k] && el.faces[k].texture === tex.uuid) el.faces[k].texture = nt.uuid; });
      tex.remove(true); n++;
    });
    await tick();
  }
  return n;
}
async function applyFixes(o) {
  Undo.initEdit({ elements: els(), outliner: true, textures: texList() });
  const done = [];
  const e0 = extents();
  if (o.scaleTo > 0 && e0) {
    const big = Math.max(e0.mx[0] - e0.mn[0], e0.mx[1] - e0.mn[1], e0.mx[2] - e0.mn[2]);
    if (big > 0) { await guard('scale', () => scaleAll(o.scaleTo * 16 / big)); done.push('Model scaled so the longest side is ' + o.scaleTo + ' blocks'); }
  }
  const e1 = extents();
  if (o.ground && e1 && Math.abs(e1.mn[1]) >= 8) { await guard('ground', () => moveAll([0, -e1.mn[1], 0])); done.push('Model bottom moved to the ground line'); }
  if (o.center && e1) { await guard('center', () => moveAll([-(e1.mn[0] + e1.mx[0]) / 2, 0, -(e1.mn[2] + e1.mx[2]) / 2])); done.push('Model centered horizontally'); }
  if (o.nan) { const n = (await guard('numbers', () => fixNaN())) || 0; if (n) done.push(n + ' elements with broken numbers repaired'); }
  const m = await fixMeshes(o);
  if (m.dup) done.push(m.dup + ' duplicate faces removed');
  if (m.degen) done.push(m.degen + ' zero-area faces removed');
  if (m.ngon) done.push(m.ngon + ' n-gons split into triangles');
  if (m.flip) done.push(m.flip + ' inside-out meshes flipped');
  if (m.verts) done.push(m.verts + ' unused vertices removed');
  if (o.names) { const n = (await guard('names', () => fixNames())) || 0; if (n) done.push(n + ' bone names fixed'); }
  if (o.geo && (await guard('identifier', () => fixGeo()))) done.push('Geometry identifier set to "' + Project.geometry_name + '"');
  if (o.huge || o.npot) { const n = (await resizeTextures(o)) || 0; if (n) done.push(n + ' textures resized (limit ' + o.maxTex + 'px, power of 2)'); }
  if (faults.length) done.push(faults.length + ' steps skipped because of errors (see Error Log)');
  prog(0.95);
  if (o.bounds && (await guard('bounds', () => fixBounds()))) done.push('Visible bounds grown to ' + Project.visible_box.join(' x '));
  try { Canvas.updateAll(); } catch (e) {}
  Undo.finishEdit('Export Doctor fixes', { elements: els(), outliner: true, textures: texList() });
  return done;
}

/* ---------- report look ---------- */
const COL = { ok: '#4ade80', warn: '#fbbf24', bad: '#f87171', info: '#60a5fa' };
function scoreColor(s) { return s >= 90 ? COL.ok : s >= 70 ? COL.warn : COL.bad; }
function reportHTML(after, before, done) {
  const col = scoreColor(after.score);
  const sum = before ? 'Score went from ' + before.score + ' to ' + after.score : (after.score >= 90 ? 'Ready to export' : after.score >= 70 ? 'Fixable issues found' : 'Needs fixing before export');
  const ring = '<div style="width:76px;height:76px;border-radius:50%;flex:none;background:conic-gradient(' + col + ' ' + Math.round(after.score * 3.6) + 'deg,rgba(128,128,128,.25) 0);display:flex;align-items:center;justify-content:center"><div style="width:58px;height:58px;border-radius:50%;background:var(--color-dark,#1b1f27);display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;color:' + col + '">' + after.score + '</div></div>';
  const head = '<div style="display:flex;gap:14px;align-items:center;margin-bottom:10px">' + ring + '<div><div style="font-size:17px;font-weight:700">Export Health</div><div style="opacity:.8">' + sum + '</div><div style="opacity:.6;font-size:.85em">' + after.stats.tris + ' triangles</div></div></div>';
  const rows = after.checks.map(c => '<div style="display:flex;gap:10px;align-items:center;padding:8px 10px;margin:5px 0;border-radius:8px;background:rgba(128,128,128,.12);border-left:4px solid ' + COL[c.sev] + '"><div style="flex:1"><b>' + c.title + '</b><div style="opacity:.75;font-size:.88em">' + c.detail + '</div></div><div style="font-weight:700;color:' + COL[c.sev] + '">' + (c.count ? c.count : 'OK') + '</div></div>').join('');
  const fx = done && done.length ? '<div style="margin:10px 0 4px;font-weight:700">Applied</div>' + done.map(d => '<div style="padding:4px 10px;opacity:.9">✔ ' + d + '</div>').join('') : '';
  return head + fx + '<div style="margin:10px 0 2px;font-weight:700">Checks</div>' + rows;
}
function reportText(after, before, done) {
  return ['EXPORT DOCTOR', 'Score: ' + (before ? before.score + ' -> ' : '') + after.score, ''].concat(done && done.length ? ['Applied:'].concat(done.map(d => '- ' + d), ['']) : [])
    .concat(after.checks.map(c => '[' + (c.count ? c.sev.toUpperCase() : 'OK') + '] ' + c.title + (c.count ? ' (' + c.count + '): ' + c.detail : ''))).join('\n');
}
function showReport(after, before, done) {
  const text = reportText(after, before, done);
  const bad = errLog.length > 0;
  new Dialog({ id: 'bed_report_dlg', title: 'Export Doctor', lines: [reportHTML(after, before, done)], buttons: bad ? ['Copy Text', 'Error Log', 'Close'] : ['Copy Text', 'Close'],
    onButton(i) { if (i === 0) copyText(text); if (i === 1 && bad) setTimeout(() => showText('Error Log', errLog.join('\n\n--------\n\n')), 150); } }).show();
}

/* ---------- actions ---------- */
async function healthCheck() { showReport(await diagnose(2048)); }
function smartOptions(d) {
  const e = d.stats.extent, big = d.stats.big || 0;
  return { dup: true, degen: true, ngon: true, flip: true, names: true, geo: true, bounds: true, huge: true, npot: true, nan: true, verts: true, maxTex: 2048,
    ground: true, center: false, scaleTo: e && (big > 256 * 16 || big < 0.25 * 16) ? 32 : 0 };
}
async function fixAll() {
  const before = await diagnose(2048);
  const done = await applyFixes(smartOptions(before));
  showReport(await diagnose(2048), before, done.length ? done : ['Nothing needed fixing']);
}
async function chooseFixes() {
  const d = await diagnose(2048), cnt = id => (d.checks.find(c => c.id === id) || {}).count || 0, maxOpts = { 1024: '1024 px', 2048: '2048 px', 4096: '4096 px' };
  const dlg = new Dialog({
    id: 'bed_choose_dlg', title: 'Export Doctor: Choose Fixes',
    form: {
      info: { type: 'info', text: 'Pre-ticked items were found in this model. Everything is one undo step.' },
      dup: { label: 'Remove duplicate faces (' + cnt('dup') + ')', type: 'checkbox', value: cnt('dup') > 0 },
      degen: { label: 'Remove zero-area faces (' + cnt('degen') + ')', type: 'checkbox', value: cnt('degen') > 0 },
      ngon: { label: 'Split n-gons into triangles (' + cnt('ngon') + ')', type: 'checkbox', value: cnt('ngon') > 0 },
      flip: { label: 'Flip inside-out meshes (' + cnt('flip') + ')', type: 'checkbox', value: cnt('flip') > 0 },
      names: { label: 'Fix bone names (' + cnt('names') + ')', type: 'checkbox', value: cnt('names') > 0 },
      geo: { label: 'Fix geometry identifier', type: 'checkbox', value: cnt('geo') > 0 },
      bounds: { label: 'Grow visible bounds', type: 'checkbox', value: cnt('bounds') > 0 },
      huge: { label: 'Reduce oversized textures (' + cnt('huge') + ')', type: 'checkbox', value: cnt('huge') > 0 },
      npot: { label: 'Fix odd texture sizes (' + cnt('npot') + ')', type: 'checkbox', value: cnt('npot') > 0 },
      nan: { label: 'Repair broken numbers (' + cnt('nan') + ')', type: 'checkbox', value: cnt('nan') > 0 },
      verts: { label: 'Remove unused vertices (' + cnt('verts') + ')', type: 'checkbox', value: cnt('verts') > 0 },
      maxTex: { label: 'Texture size limit', type: 'select', options: maxOpts, value: '2048' },
      ground: { label: 'Move model bottom to the ground line', type: 'checkbox', value: cnt('ground') > 0 },
      center: { label: 'Center model horizontally', type: 'checkbox', value: false },
      scaleTo: { label: 'Scale longest side to (blocks, 0 = off)', type: 'number', value: cnt('scale') ? 32 : 0, min: 0, max: 256, step: 1 }
    },
    onConfirm(f) {
      safe('Choose Fixes', async () => {
        const before = await diagnose(parseInt(f.maxTex, 10));
        const done = await applyFixes(Object.assign({}, f, { maxTex: parseInt(f.maxTex, 10) || 2048, scaleTo: +f.scaleTo || 0 }));
        showReport(await diagnose(parseInt(f.maxTex, 10)), before, done.length ? done : ['Nothing needed fixing']);
      });
    }
  });
  dlg.show();
}

/* ---------- MTL Scanner: shows what goes in each texture slot, then fills them ----------
   Rules: a face that already has a working texture is never changed; no numbered copies are made. */
let mtlMats = null, mtlFile = '';
function parseMTL(text) {
  const mats = {}; let cur = null;
  const args = { '-blendu': 1, '-blendv': 1, '-bm': 1, '-boost': 1, '-cc': 1, '-clamp': 1, '-imfchan': 1, '-mm': 2, '-o': 3, '-s': 3, '-t': 3, '-texres': 1, '-type': 1 };
  String(text).replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).forEach(line => {
    const t = line.trim(); if (!t || t[0] === '#') return;
    const p = t.split(/\s+/), k = p[0].toLowerCase();
    if (k === 'newmtl') { const n = p.slice(1).join(' ') || 'material'; cur = mats[n] = { name: n, kd: null, d: 1, map: null }; }
    else if (cur) {
      if (k === 'kd' && p.length >= 4) cur.kd = [+p[1], +p[2], +p[3]];
      else if (k === 'd' && p.length > 1) cur.d = +p[p.length - 1];
      else if (k === 'tr' && p.length > 1) cur.d = 1 - (+p[1]);
      else if (k === 'map_kd') {
        let i = 1;
        while (i < p.length - 1 && args[p[i].toLowerCase()]) { let n = args[p[i].toLowerCase()]; i++; while (n-- > 0 && i < p.length - 1 && /^(-?[\d.]+|on|off|[rgbmlz]|cube_\w+|sphere)$/i.test(p[i])) i++; }
        cur.map = p.slice(i).join(' ').split(/[\\/]/).pop() || null;
      }
    }
  });
  return Object.values(mats);
}
const norm = s => String(s || '').split(/[\\/]/).pop().toLowerCase().replace(/\.(png|jpe?g|tga|bmp|webp|dds|tiff?|gif)$/, '').replace(/[^a-z0-9]/g, '');
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rgb255 = m => m.kd && m.kd.every(x => isFinite(x)) ? m.kd.map(c => clamp(Math.round(c * 255), 0, 255)) : null;
/* an empty slot = no readable picture, or a fully see-through one */
function isEmptySlot(t) {
  if (t.error) return true;
  const im = t.img; if (!im) return true;
  if (!im.complete) return false;              // still loading: leave it alone
  if (!im.naturalWidth) return true;
  try {
    const c = document.createElement('canvas'); c.width = c.height = 16; const x = c.getContext('2d'); x.drawImage(im, 0, 0, 16, 16);
    const d = x.getImageData(0, 0, 16, 16).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return false;
    return im.naturalWidth <= 16 && im.naturalHeight <= 16;
  } catch (e) { return false; }
}
function slotsFor(m) {
  const n = norm(m.name), f = m.map ? norm(m.map) : null;
  const all = texList().filter(t => norm(t.name) === n || (f && norm(t.name) === f));
  return { good: all.find(t => !isEmptySlot(t)) || null, empty: all.filter(t => isEmptySlot(t)) };
}
const texOfFace = f => texList().find(t => t.uuid === f.texture || (f.texture && t.id === f.texture)) || null;
/* faces that have NO texture at all, on parts or groups named after the material */
function bareFaces(m) {
  const key = norm(m.name), out = [];
  if (!key) return out;
  els().forEach(el => {
    const names = [norm(el.name), el.parent && el.parent.name ? norm(el.parent.name) : ''];
    if (!names.some(n => n && (n === key || (key.length >= 4 && n.includes(key))))) return;
    for (const k in el.faces) { const f = el.faces[k]; if (!f || (el.faces[k].texture === null && window.Cube && el instanceof Cube)) continue; if (!texOfFace(f)) out.push(f); }
  });
  return out;
}
/* a stand-in is the flat 16x16 color made by the scanner: the real picture file may replace it */
function isStandIn(t) {
  const im = t && t.img; if (!im || !im.complete || im.naturalWidth !== 16 || im.naturalHeight !== 16) return false;
  try {
    const c = document.createElement('canvas'); c.width = c.height = 16; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, 16, 16).data; for (let i = 4; i < d.length; i++) if (d[i] !== d[i % 4]) return false;
    return d[3] > 0;
  } catch (e) { return false; }
}
/* the .obj says which material every face uses: part name -> faces with material and position */
let objParts = null;
function parseOBJ(text) {
  const V = [], parts = new Map(); let name = '', mat = '';
  String(text).split(/\r\n|\r|\n/).forEach(line => {
    const p = line.trim().split(/\s+/), k = p[0];
    if (k === 'v') V.push([+p[1], +p[2], +p[3]]);
    else if (k === 'o' || k === 'g') name = p.slice(1).join(' ');
    else if (k === 'usemtl') mat = p.slice(1).join(' ');
    else if (k === 'f') {
      const pts = p.slice(1).map(w => { const i = parseInt(w, 10); return V[i < 0 ? V.length + i : i - 1]; }).filter(Boolean);
      if (pts.length < 3) return;
      if (!parts.has(name)) parts.set(name, []);
      parts.get(name).push({ mat, pts });
    }
  });
  return parts;
}
/* positions scaled to the part's own box, so import scale and offset do not matter */
function boxed(points) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  points.forEach(p => { for (let i = 0; i < 3; i++) { if (p[i] < lo[i]) lo[i] = p[i]; if (p[i] > hi[i]) hi[i] = p[i]; } });
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  return ps => [0, 1, 2].map(i => (ps.reduce((a, p) => a + p[i], 0) / ps.length - lo[i]) / size);
}
const bare = el => Object.keys(el.faces).map(k => el.faces[k]).filter(f => f && !(f.texture === null && window.Cube && el instanceof Cube) && !texOfFace(f));
function fromOBJ(el, faces, byName, give) {
  const part = objParts && (objParts.get(el.name) || [...objParts].filter(x => norm(x[0]) === norm(el.name)).map(x => x[1])[0]);
  if (!part) return faces;
  const names = [...new Set(part.map(x => x.mat))];
  if (names.length === 1) { const m = byName.get(names[0]); if (!m) return faces; faces.forEach(f => give(m, f)); return []; }
  if (!el.vertices) return faces;
  const cell = 0.01, grid = new Map(), at = boxed(part.flatMap(x => x.pts)), mine = boxed(Object.values(el.vertices));
  part.forEach(x => { const c = at(x.pts), key = c.map(v => Math.floor(v / cell)).join(); if (!grid.has(key)) grid.set(key, []); grid.get(key).push({ c, mat: x.mat }); });
  return faces.filter(f => {
    const c = mine(f.vertices.map(v => el.vertices[v])), g = c.map(v => Math.floor(v / cell));
    let best = null, bd = cell;
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let d = -1; d < 2; d++) (grid.get([g[0] + a, g[1] + b, g[2] + d].join()) || []).forEach(q => {
      const dist = Math.hypot(q.c[0] - c[0], q.c[1] - c[1], q.c[2] - c[2]); if (dist < bd) { bd = dist; best = q; }
    });
    const m = best && byName.get(best.mat); if (!m) return true; give(m, f); return false;
  });
}
const words = s => String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(w => w.length > 2 && !/^(mesh|cube|cylinder|plane|sphere|circle|material|mat|color|png)$/.test(w));
/* decides which material every untextured face gets: .obj first, then part names, then the only one left */
function planFaces() {
  const plan = new Map(), byName = new Map(mtlMats.map(m => [m.name, m]));
  const give = (m, f) => { if (!plan.has(m)) plan.set(m, []); plan.get(m).push(f); };
  let left = [];
  els().forEach(el => {
    let faces = bare(el); if (!faces.length) return;
    faces = fromOBJ(el, faces, byName, give); if (!faces.length) return;
    const names = [el.name, el.parent && el.parent.name ? el.parent.name : ''];
    const full = mtlMats.filter(m => { const key = norm(m.name); return key && names.some(n => { const x = norm(n); return x && (x === key || (key.length >= 4 && x.includes(key))); }); })
      .sort((a, b) => norm(b.name).length - norm(a.name).length)[0];
    const have = words(names.join(' '));
    const hit = full || mtlMats.filter(m => { const w = words(m.name); return w.length && w.every(x => have.includes(x)); })[0];
    if (hit) faces.forEach(f => give(hit, f)); else left = left.concat(faces);
  });
  if (left.length) {
    const open = mtlMats.filter(m => { const s = slotsFor(m); return !s.good && !s.empty.length && !plan.has(m) && rgb255(m); });
    if (open.length === 1) left.forEach(f => give(open[0], f));
  }
  return plan;
}
function slotRows() {
  const plan = planFaces();
  return mtlMats.map(m => {
    const s = slotsFor(m), c = rgb255(m), slot = (s.good || s.empty[0] || {}).name || m.name;
    const file = m.map ? '<b>' + esc(m.map) + '</b>' : '';
    const state = s.good && m.map && isStandIn(s.good) ? ['#60a5fa', 'COLOR FOR NOW', 'Use Add Textures to replace the color with ' + file + '.']
      : s.good ? ['#4ade80', 'DONE', 'Has a picture. It will not be changed.']
      : c && !s.empty.length && !plan.has(m) ? ['#a3a3a3', 'NO SPOT', 'No missing slot or untextured face was found for rgb(' + c.join(', ') + '). Pick the .obj with the .mtl so the scanner can find its faces.']
      : c ? ['#60a5fa', 'COLOR', (m.map ? file + ' is not loaded. ' : '') + 'Apply puts rgb(' + c.join(', ') + ') in this slot.']
      : m.map ? ['#f87171', 'PUT THIS', 'Put the file ' + file + ' in this slot (Add Textures).']
      : ['#fbbf24', 'NOTHING', 'The MTL gives no file and no color.'];
    return { m, slot, state };
  });
}
/* ---------- Place Parts: for parts whose names do not match any color ---------- */
const flatColor = t => {
  const im = t.img; if (!im || !im.complete || !im.naturalWidth || im.naturalWidth > 64) return null;
  try {
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data; for (let i = 4; i < d.length; i++) if (d[i] !== d[i % 4]) return null;
    return [d[0], d[1], d[2]];
  } catch (e) { return null; }
};
/* a suggestion only: it is shown in the list and nothing changes until you confirm */
function suggestSlot(partName, list, taken) {
  const n = String(partName).toLowerCase(), named = re => list.filter(t => re.test(t.name.toLowerCase()));
  let found = [];
  if (/water|liquid|coolant/.test(n)) found = named(/water/);
  else if (/particle|marker|emitter|locator|valve/.test(n)) found = named(/^none/);
  else if (/fire|flame|glow|fullbright|lamp|light/.test(n)) found = list.map(t => ({ t, c: flatColor(t) })).filter(x => x.c && x.c[0] - x.c[2] > 60).sort((a, b) => (b.c[0] - b.c[2]) - (a.c[0] - a.c[2])).map(x => x.t).slice(0, 1);
  else if (/needle|pointer|indicator|gauge|lever|reverser/.test(n)) found = named(/indicator|needle|black/);
  found.sort((a, b) => (taken.get(a) || 0) - (taken.get(b) || 0));   // two copies of a color share the parts
  if (found[0]) taken.set(found[0], (taken.get(found[0]) || 0) + 1);
  return found[0] || null;
}
function placeDialog() {
  const all = els().filter(el => bare(el).length), parts = all.slice(0, 30);
  if (!parts.length) return showText('MTL Scanner', 'Every face already has a texture.');
  const list = texList(), taken = new Map(), options = { skip: 'Leave as it is' }, form = {};
  list.forEach((t, i) => { options['t' + i] = t.name; });
  parts.forEach((el, i) => {
    const hit = suggestSlot(el.name, list, taken), v = hit ? 't' + list.indexOf(hit) : 'skip';
    const label = el.name.length > 28 ? el.name.slice(0, 27) + '\u2026' : el.name;
    form['p' + i] = { label: label + ' (' + bare(el).length + ')', type: 'select', options, value: v, default: v };
  });
  new Dialog({
    id: 'bed_place_dlg', title: 'MTL Scanner: Place Parts',
    lines: ['<div style="padding-bottom:6px">These parts have no texture. Suggested colors are filled in: check them, change any you like, then confirm.' + (all.length > parts.length ? ' (' + (all.length - parts.length) + ' more parts after these.)' : '') + '</div>'],
    form,
    onConfirm(r) {
      setTimeout(() => safe('MTL Scanner', async () => {
        Undo.initEdit({ elements: els(), textures: texList() });
        let placed = 0;
        parts.forEach((el, i) => { const v = r['p' + i], t = v && v !== 'skip' ? list[+v.slice(1)] : null; if (t) bare(el).forEach(f => { f.texture = t.uuid; placed++; }); });
        try { Canvas.updateAll(); } catch (e) {}
        Undo.finishEdit('MTL place parts', { elements: els(), textures: texList() });
        const rest = els().filter(el => bare(el).length).length;
        showText('MTL Scanner', 'Faces given a texture: ' + placed + '\n' + (rest ? 'Parts still without a texture: ' + rest + ' (run Place Parts again for them).' : 'Every face has a texture.'));
      }), 80);
    }
  }).show();
}
/* ---------- Auto Texture: fills broken "File not found" slots in place, any number of PNGs at once ---------- */
const stem = s => norm(String(s || '').split(/[\\/]/).pop().replace(/\.(png|jpe?g|tga|webp|bmp)$/i, ''));
const slotKeys = t => [t.name, t.path, t.relative_path].map(stem).filter(Boolean);
function autoTexture() {
  new Dialog({ id: 'bed_auto_dlg', title: 'Auto Texture',
    lines: ['<div>Fills "File not found" slots by PNG name, without adding new slots. Color materials are left out.' + (mtlMats ? '' : ' Load your MTL in MTL Scanner first so it knows which PNG each slot needs.') + '</div>'],
    buttons: ['Use loaded pictures', 'Pick PNG files', 'Close'],
    onButton(i) {
      if (i === 0) setTimeout(() => safe('Auto Texture', () => fillSlots([])), 80);
      if (i === 1) pickFiles(true, files => safe('Auto Texture', () => fillSlots(files)));
    } }).show();
}
const pictureURL = t => { const c = document.createElement('canvas'); c.width = t.img.naturalWidth; c.height = t.img.naturalHeight; c.getContext('2d').drawImage(t.img, 0, 0); return c.toDataURL('image/png'); };
async function fillSlots(files) {
  const broken = texList().filter(isEmptySlot), good = texList().filter(t => !isEmptySlot(t));
  if (!broken.length) return showText('Auto Texture', 'No broken slots. Every slot already has a picture.');
  const wanted = (mtlMats || []).filter(m => m.map);   // only materials that name a PNG; colors are left out
  // a PNG used by more materials than it has working slots is what a nameless slot is missing
  const count = new Map(), short = [];
  wanted.forEach(m => count.set(stem(m.map), (count.get(stem(m.map)) || 0) + 1));
  count.forEach((n, k) => { for (let i = good.filter(t => slotKeys(t).includes(k)).length; i < n; i++) short.push(k); });
  Undo.initEdit({ elements: els(), textures: texList() });
  const log = [];
  broken.sort((a, b) => slotKeys(b).length - slotKeys(a).length);   // named slots first
  for (const t of broken) {
    let keys = slotKeys(t);
    if (keys.length) {
      const m = wanted.find(x => keys.includes(stem(x.name)) || keys.includes(stem(x.map)));
      if (m) keys = keys.concat(stem(m.map));
      const i = short.findIndex(k => keys.includes(k)); if (i >= 0) short.splice(i, 1);
    } else if (short.length) keys = [short.shift()];
    else if (files.length === 1 && broken.length === 1) keys = [stem(files[0].name)];
    const file = files.find(f => keys.includes(stem(f.name)));
    const twin = file ? null : good.find(g => slotKeys(g).some(k => keys.includes(k)));
    if (!file && !twin) { log.push((t.name || 'Unnamed slot') + ': left out (no PNG with a matching name)'); continue; }
    await putImage(t, file ? await readFile(file, true) : pictureURL(twin));
    if (!t.name) t.name = file ? file.name : twin.name;
    log.push(t.name + ': filled from ' + (file ? file.name : 'the loaded ' + twin.name));
    await tick();
  }
  try { Canvas.updateAll(); } catch (e) {}
  Undo.finishEdit('Auto Texture', { elements: els(), textures: texList() });
  showText('Auto Texture', log.join('\n'));
}
function mtlDialog(note) {
  if (!mtlMats) return new Dialog({ id: 'bed_mtl_dlg', title: 'MTL Scanner', lines: ['<div style="padding:4px 0">Pick the .mtl file. The scanner then lists every texture slot and says what goes in it. Textures that already work are never changed. Tip: pick the .obj file together with the .mtl so every color lands on the right faces.</div>'],
    buttons: ['Choose MTL File', 'Place Parts', 'Auto Texture', 'Close'], onButton(i) { if (i === 0) mtlChoose(); if (i === 1) setTimeout(() => safe('MTL Scanner', placeDialog), 80); if (i === 2) setTimeout(autoTexture, 80); } }).show();
  const rows = slotRows();
  const html = '<div style="margin-bottom:6px;opacity:.8">' + esc(mtlFile) + ' &middot; ' + rows.length + ' materials</div>' + (note ? '<div style="margin-bottom:8px;white-space:pre-line">' + esc(note) + '</div>' : '') +
    '<div style="max-height:45vh;overflow:auto">' + rows.map(r => '<div style="padding:7px 10px;margin:4px 0;border-radius:8px;background:rgba(128,128,128,.12);border-left:4px solid ' + r.state[0] + '"><b>Slot: ' + esc(r.slot) + '</b> <span style="color:' + r.state[0] + '">' + r.state[1] + '</span><div style="font-size:.9em;opacity:.85">' + r.state[2] + '</div></div>').join('') + '</div>';
  const d = new Dialog({
    id: 'bed_mtl_dlg', title: 'MTL Scanner', lines: [html],
    form: { slot: { label: 'Slot for the picture you add', type: 'select', value: 'auto', options: rows.reduce((o, r, i) => { if (r.state[1] !== 'DONE' && r.state[1] !== 'NOTHING') o['m' + i] = r.slot; return o; }, { auto: 'Find it by file name' }) },
      extra: { label: 'Make color textures for NO SPOT materials too', type: 'checkbox', value: false }, dupes: { label: 'Also merge identical duplicate textures', type: 'checkbox', value: true } },
    buttons: ['Apply', 'Add Textures', 'Other MTL', 'Place Parts', 'Auto Texture', 'Close'],
    onButton(i) {
      if (i === 0) { const r = d.getFormResult ? d.getFormResult() : {}; setTimeout(() => safe('MTL Scanner', () => applyMTL(r.dupes !== false, !!r.extra)), 80); }
      if (i === 1) { const pick = (d.getFormResult ? d.getFormResult().slot : '') || 'auto'; pickFiles(true, files => safe('MTL Scanner', () => addTextures(files, pick))); }
      if (i === 2) mtlChoose();
      if (i === 3) setTimeout(() => safe('MTL Scanner', placeDialog), 80);
      if (i === 4) setTimeout(autoTexture, 80);
    }
  });
  d.show();
}
/* phone browsers only report the chosen file when the input is part of the page */
function pickFiles(images, done, many) {
  const inp = document.createElement('input'); inp.type = 'file';
  if (images) { inp.multiple = true; inp.accept = 'image/*'; }
  if (many) inp.multiple = true;
  inp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(inp);
  inp.onchange = () => { const files = Array.from(inp.files || []); inp.remove(); if (files.length) done(files); };
  inp.click();
}
const readFile = (file, asUrl) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read ' + file.name)); if (asUrl) r.readAsDataURL(file); else r.readAsText(file); });
function mtlChoose() {
  pickFiles(false, files => safe('MTL Scanner', async () => {
    const obj = files.find(f => /\.obj$/i.test(f.name)), mtl = files.find(f => /\.mtl$/i.test(f.name)) || files.find(f => f !== obj);
    if (mtl) {
      const mats = parseMTL(await readFile(mtl));
      if (!mats.length) return showText('MTL Scanner', 'No materials were found in "' + mtl.name + '".\nPick the file that ends in .mtl (it sits next to the .obj file).');
      mtlMats = mats; mtlFile = mtl.name; objParts = null;
    }
    if (obj) objParts = parseOBJ(await readFile(obj));
    mtlDialog(obj && !mtlMats ? 'Pick the .mtl file too.' : '');
  }), true);
}
function putImage(tex, url) {
  return new Promise(res => {
    tex.fromDataURL(url); try { tex.error = 0; } catch (e) {}
    const im = tex.img; if (!im || (im.complete && im.naturalWidth)) return res();
    let done = false; const end = () => { if (!done) { done = true; res(); } };
    if (im.addEventListener) { im.addEventListener('load', end, { once: true }); im.addEventListener('error', end, { once: true }); }
    setTimeout(end, 4000);
  });
}
async function newSlot(name, url) { const t = new Texture({ name }); t.add(false); await putImage(t, url); return t; }
async function addTextures(files, pick) {
  Undo.initEdit({ elements: els(), textures: texList() });
  const log = [], plan = planFaces();
  const open = t => isEmptySlot(t) || isStandIn(t);
  const waiting = () => mtlMats.filter(m => { const g = slotsFor(m).good; return m.map && (!g || isStandIn(g)); });
  for (let i = 0; i < files.length; i++) {
    const file = files[i], url = await readFile(file, true);
    const chosen = i === 0 && pick && pick !== 'auto' ? mtlMats[+pick.slice(1)] : null;
    const n = norm(file.name);
    let mats = chosen ? [chosen] : mtlMats.filter(m => (m.map && norm(m.map) === n) || norm(m.name) === n);
    // phone galleries often rename files to numbers: one file and one waiting slot belong together
    if (!mats.length && files.length === 1 && new Set(waiting().map(m => norm(m.map))).size === 1) mats = [waiting()[0]];
    const same = chosen ? [] : texList().filter(t => norm(t.name) === n);
    if (same.some(t => !open(t))) { log.push(file.name + ': already in the project, skipped (no duplicate)'); continue; }
    let slot = same[0];
    if (!slot) for (const m of mats) { const x = slotsFor(m); slot = x.empty[0] || (x.good && open(x.good) ? x.good : null) || (chosen ? x.good : null); if (slot) break; }
    if (slot) await putImage(slot, url);
    else slot = await newSlot(mats[0] && mats[0].map ? mats[0].map : file.name, url);
    mats.forEach(m => (plan.get(m) || []).forEach(f => { if (!texOfFace(f)) f.texture = slot.uuid; }));
    log.push(file.name + ' -> put in slot "' + slot.name + '"' + (mats.length ? '' : ' (the MTL does not mention this name: choose the slot in the list if it belongs to one)'));
    await tick();
  }
  try { Canvas.updateAll(); } catch (e) {}
  Undo.finishEdit('MTL add textures', { elements: els(), textures: texList() });
  mtlDialog(log.join('\n'));
}
function colorURL(rgb, alpha) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 16;
  const ctx = cv.getContext('2d'); ctx.fillStyle = 'rgba(' + rgb.join(',') + ',' + clamp(isFinite(alpha) ? alpha : 1, 0.05, 1) + ')'; ctx.fillRect(0, 0, 16, 16);
  return cv.toDataURL('image/png');
}
/* merge textures that are the same picture under copy names (body, body_2, color_body ...) */
function mergeDuplicates() {
  const base = t => norm(String(t.name).replace(/\.[a-z]+$/i, '').replace(/^color_/i, '').replace(/([ _.]\(?\d+\)?)+$/, ''));
  const seen = new Map(); let n = 0;
  texList().forEach(t => {
    if (isEmptySlot(t) || !t.img || !t.img.complete) return;
    const c = document.createElement('canvas'); c.width = t.img.naturalWidth; c.height = t.img.naturalHeight; c.getContext('2d').drawImage(t.img, 0, 0);
    const key = base(t) + '|' + c.width + 'x' + c.height + '|' + c.toDataURL();
    const keep = seen.get(key); if (!keep) { seen.set(key, t); return; }
    els().forEach(el => { for (const k in el.faces) if (el.faces[k] && texOfFace(el.faces[k]) === t) el.faces[k].texture = keep.uuid; });
    t.remove(true); n++;
  });
  return n;
}
async function applyMTL(dupes, extra) {
  Undo.initEdit({ elements: els(), textures: texList() });
  let filled = 0, placed = 0; const need = [], standing = [];
  const plan = planFaces();
  for (const m of mtlMats) {
    await guard('material ' + m.name, async () => {
      const s = slotsFor(m); let good = s.good; const c = rgb255(m), faces = plan.get(m) || [];
      if (!good && c) {                       // no picture: make a color one and put it in the missing slot
        const base = m.map ? m.map.replace(/\.[a-z0-9]+$/i, '') : m.name;
        if (s.empty[0]) { good = s.empty.shift(); await putImage(good, colorURL(c, m.d)); filled++; }
        else if (faces.length || extra) { good = await newSlot((sanitize(base) || 'material') + '.png', colorURL(c, m.d)); filled++; }
        if (good && m.map) standing.push(m.map);
      }
      if (!good) { if (m.map) need.push(m.map); return; }
      s.empty.forEach(e => {   // faces on an empty copy of this slot move to the working one
        els().forEach(el => { for (const k in el.faces) if (el.faces[k] && texOfFace(el.faces[k]) === e) { el.faces[k].texture = good.uuid; placed++; } });
        e.remove(true);
      });
      faces.forEach(f => { f.texture = good.uuid; placed++; });
    });
    await tick();
  }
  const merged = dupes ? mergeDuplicates() : 0;
  try { Canvas.updateAll(); } catch (e) {}
  Undo.finishEdit('MTL Scanner', { elements: els(), textures: texList() });
  if (els().some(el => bare(el).length)) { toast('Some parts have no texture yet: choose their colors'); return placeDialog(); }
  mtlDialog(['Slots filled with a color: ' + filled, 'Faces given a texture: ' + placed, 'Duplicates merged: ' + merged,
    need.length ? 'Still missing: ' + Array.from(new Set(need)).join(', ') : 'No slots are left empty by the MTL.',
    standing.length ? 'Color for now (add the real file any time): ' + Array.from(new Set(standing)).join(', ') : '',
    (() => { const rest = els().filter(el => bare(el).length); return rest.length ? 'Still no texture on: ' + rest.slice(0, 6).map(el => el.name).join(', ') + (rest.length > 6 ? ' and ' + (rest.length - 6) + ' more' : '') + '. Tap Other MTL and pick the .mtl and .obj together.' : 'Every face has a texture.'; })()].filter(Boolean).concat(faults.length ? [faults.length + ' materials skipped because of errors.'] : []).join('\n'));
}

function help() {
  showText('How To Use', ['BEDROCK EXPORT DOCTOR', '',
    'WHERE: Tools tab (hammer icon at the top).', '',
    '1. Export Doctor: Health Check - scores the model and lists problems. Changes nothing.',
    '2. Export Doctor: Fix All (Smart) - fixes everything safe in one step, then shows the new score.',
    '3. Export Doctor: Choose Fixes - same, with a tick list. Also offers centering and scaling.',
    '4. MTL Scanner - reads an .mtl file, shows what goes in each texture slot, adds the files and fills color slots. Working textures are never changed.', '',
    'WHAT IT FIXES',
    '- duplicate faces that flicker, zero-area faces',
    '- faces with more than 4 corners (split into triangles)',
    '- inside-out meshes (only when nearly all faces point inward)',
    '- duplicate or empty bone names, empty or invalid geometry identifier',
    '- visible bounds too small (grows only, never shrinks)',
    '- textures above the size limit and odd texture sizes (not power of 2)',
    '- broken (NaN) positions and unused vertices',
    '- wrong model scale and model floating or sunk (smart mode only when clearly wrong)', '',
    'SAFE WITH THE REPEAT PLUGIN',
    '- two-sided repeat faces are kept; "baked atlas" textures are never shrunk.', '',
    'NOT AUTOMATIC: triangle counts above ' + MAX_TRIS + ', several textures on one model. These are reported only.',
    'RUNS IN SMALL SLICES: work is split into short steps with a progress bar, so phones and slow devices stay responsive. A step that fails is skipped and logged; the rest continues.',
    'Every fix is one undo step.'].join('\n'));
}

/* ---------- registration ---------- */
function cleanup() {
  ACTIONS.forEach(id => { try { if (window.BarItems && BarItems[id]) BarItems[id].delete(); } catch (e) {} });
  try { const m = MenuBar.menus.tools; if (m && Array.isArray(m.structure)) m.structure = m.structure.filter(x => !ACTIONS.includes(typeof x === 'string' ? x : (x && x.id))); } catch (e) {}
  busy = false;
}
return {
  title: 'Bedrock Export Doctor', author: 'Creator', icon: 'health_and_safety', version: '3.0.0', variant: 'both',
  description: 'Checks and fixes Bedrock export problems: flicker, n-gons, inside-out meshes, bone names, bounds, scale, texture sizes and broken numbers. Also builds flat color textures from MTL files. Works in small steps so any device stays responsive.',
  onload() {
    cleanup();
    [['bed_check', 'Export Doctor: Health Check', 'health_and_safety', () => safe('Health Check', healthCheck)],
     ['bed_fixall', 'Export Doctor: Fix All (Smart)', 'auto_fix_high', () => safe('Fix All', fixAll)],
     ['bed_choose', 'Export Doctor: Choose Fixes', 'checklist', () => safe('Choose Fixes', chooseFixes)],
     ['bed_mtl', 'MTL Scanner', 'palette', () => mtlDialog()],
     ['bed_auto', 'Auto Texture', 'auto_fix_high', () => autoTexture()],
     ['bed_help', 'Export Doctor: How To Use', 'help', () => help()]
    ].forEach(([id, name, icon, click]) => MenuBar.addAction(new Action(id, { name, icon, description: name, click }), 'tools'));
  },
  onunload() { cleanup(); }
};

})();
const Baker = (function () {
'use strict';
/* ---- Repeat fix + One Bake ----
   Repeating UVs are fixed by CUTTING mesh faces along the tile lines, so textures are never repainted.
   Textures are only copied/changed when tint, opacity, faint-pixel lift, cubes or One Bake need it.
   Every operation snapshots first and rolls itself back if anything fails. */
const ACTIONS = ['rbp_ultimate', 'rbp_all', 'rbp_fix', 'rbp_onebake', 'rbp_scan', 'rbp_undo', 'rbp_help'];
const WORDS = 'glass,window,pane,canopy,windshield,glaz,repeat';
const LOW = (() => { try { return /Android|iPhone|iPad/i.test(navigator.userAgent) || (navigator.deviceMemory && navigator.deviceMemory <= 4); } catch (e) { return false; } })();
const MAX_PIXELS = LOW ? 24e6 : 48e6, MAX_SIDE = 8192, MAX_NEW = LOW ? 40000 : 120000, MAX_CELLS = 4096, EPS = 1e-6;
let busy = false; const history = [];

const toast = (m, t) => { try { Blockbench.showQuickMessage(m, t || 3000); } catch (e) {} };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isCube = el => !!(window.Cube && el instanceof Cube);
const isMesh = el => !!(window.Mesh && el instanceof Mesh);
const meshList = () => (window.Mesh && Mesh.all) ? Mesh.all.slice() : [];
const cubeList = () => (window.Cube && Cube.all) ? Cube.all.slice() : [];
const allEls = () => cubeList().concat(meshList());
const texList = () => (window.Texture && Texture.all) ? Texture.all.slice() : [];
const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
const dimsUV = () => [Project.texture_width || 16, Project.texture_height || 16];
const setDims = (w, h) => { Project.texture_width = w; Project.texture_height = h; texList().forEach(t => { try { if ('uv_width' in t) { t.uv_width = w; t.uv_height = h; } } catch (e) {} }); };
const potUp = n => Math.pow(2, Math.ceil(Math.log2(Math.max(n, 1))));
const rgbOf = c => { const s = typeof c === 'string' ? c : (c && c.toHexString ? c.toHexString() : '#ffffff'); const m = /^#?([0-9a-f]{6})$/i.exec(s); return m ? [0, 2, 4].map(i => parseInt(m[1].substr(i, 2), 16)) : [255, 255, 255]; };
const nameHas = n => WORDS.split(',').some(w => String(n || '').toLowerCase().includes(w));
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
let t0 = 0, ctr = 0;
const nextFrame = () => new Promise(r => (typeof requestAnimationFrame === 'function') ? requestAnimationFrame(() => r()) : setTimeout(r, 0));
async function tick() { if (++ctr % 24) return; if (nowMs() - t0 > (LOW ? 8 : 18)) { await nextFrame(); t0 = nowMs(); } }
function copyText(t) { try { navigator.clipboard.writeText(t).then(() => toast('Copied'), () => toast('Copy failed')); } catch (e) { toast('Copy failed'); } }
function showText(title, text) {
  new Dialog({ id: 'rbp_text_dlg', title, form: { txt: { type: 'textarea', value: text, height: 300 } }, buttons: ['Copy', 'Close'], onButton(i) { if (i === 0) copyText(text); } }).show();
}

/* ---------- textures ---------- */
function resolveTex(f) {
  try { const t = f.getTexture && f.getTexture(); if (t) return t; } catch (e) {}
  const ref = f.texture; if (!ref && ref !== 0) return null;
  const all = texList();
  return all.find(t => t.uuid === ref) || all.find(t => t.id === ref) || all.find(t => t.name === ref) || null;
}
function loadImage(src, name) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read the image of "' + name + '"')); i.src = src; });
}
async function getImage(tex) {
  const im = tex.img;
  if (im && im.complete && im.naturalWidth) return im;
  if (tex.canvas && tex.canvas.width > 1) return tex.canvas;
  const src = tex.source || (im && im.src);
  if (!src) throw new Error('Texture "' + tex.name + '" has no image data');
  return await loadImage(src, tex.name);
}
const sizeOf = img => [img.naturalWidth || img.width, img.naturalHeight || img.height];
async function urlOf(tex) {
  if (typeof tex.source === 'string' && tex.source.indexOf('data:') === 0) return tex.source;
  const img = await getImage(tex), [w, h] = sizeOf(img), c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(img, 0, 0); return c.toDataURL('image/png');
}
const newTexture = (name, url) => new Texture({ name }).fromDataURL(url).add(false);
function atlasName() {
  const names = texList().map(t => t.name); let n = 1, name = 'baked atlas.png';
  while (names.includes(name)) { n++; name = 'baked atlas ' + n + '.png'; }
  return name;
}

/* ---------- snapshot / restore (our own undo) ---------- */
async function snapshot(label) {
  const [w, h] = dimsUV(), s = { label, w, h, meshes: [], cubes: [], textures: [] };
  for (const m of meshList()) {
    const faces = {};
    for (const k in m.faces) { const f = m.faces[k]; faces[k] = { vertices: f.vertices.slice(), uv: clone(f.uv), texture: f.texture }; }
    s.meshes.push({ id: m.uuid, vertices: clone(m.vertices), faces }); await tick();
  }
  cubeList().forEach(c => { const faces = {}; for (const k in c.faces) faces[k] = { uv: clone(c.faces[k].uv), texture: c.faces[k].texture }; s.cubes.push({ id: c.uuid, faces }); });
  for (const t of texList()) s.textures.push({ id: t.uuid, name: t.name, url: await urlOf(t) });
  return s;
}
function restore(s) {
  const map = {}, keep = new Set(s.textures.map(t => t.id)), have = new Set(texList().map(t => t.uuid));
  texList().forEach(t => { if (!keep.has(t.uuid)) t.remove(true); });
  s.textures.forEach(t => { if (!have.has(t.id)) { map[t.id] = newTexture(t.name, t.url).uuid; t.id = map[t.id]; } });
  const tx = id => map[id] || id, byId = new Map(allEls().map(e => [e.uuid, e]));
  s.meshes.forEach(r => {
    const m = byId.get(r.id); if (!m) return;
    Object.keys(m.faces).forEach(k => delete m.faces[k]);
    Object.keys(m.vertices).forEach(k => delete m.vertices[k]);
    Object.assign(m.vertices, clone(r.vertices));
    for (const k in r.faces) { const d = r.faces[k]; m.faces[k] = new MeshFace(m, { vertices: d.vertices.slice(), uv: clone(d.uv), texture: tx(d.texture) }); }
  });
  s.cubes.forEach(r => { const c = byId.get(r.id); if (!c) return; for (const k in r.faces) if (c.faces[k]) { c.faces[k].uv = clone(r.faces[k].uv); c.faces[k].texture = tx(r.faces[k].texture); } });
  setDims(s.w, s.h);
  try { Canvas.updateAll(); } catch (e) {}
}
/* run one operation: if anything throws, the model is put back exactly as it was */
async function run(name, fn) {
  if (busy) return toast('Repeat Baker is already working');
  busy = true; t0 = nowMs(); ctr = 0;
  let snap = null;
  try {
    await fn(async () => { snap = await snapshot(name); });
    if (snap) { history.push(snap); if (history.length > 3) history.shift(); }
  } catch (e) {
    console.error(e);
    let back = 'Nothing was changed.';
    if (snap) { try { restore(snap); back = 'The model was put back exactly as it was.'; } catch (e2) { back = 'Automatic restore failed: ' + e2.message + '. Use Ctrl+Z / undo.'; } }
    showText('Repeat Baker: ' + name + ' failed', 'What happened: ' + (e && e.message || e) + '\n\n' + back + '\n\nDetails:\n' + (e && e.stack || 'n/a'));
  } finally { busy = false; }
}
async function undo() {
  if (!history.length) return toast('Nothing to undo');
  const s = history.pop(); restore(s); toast('Undone: ' + s.label);
}

/* ---------- geometry: cut faces along tile lines ---------- */
const sortedVerts = f => { try { if (f.getSortedVertices) { const v = f.getSortedVertices(); if (v && v.length === f.vertices.length) return v.slice(); } } catch (e) {} return f.vertices.slice(); };
function area3(pts) {
  let x = 0, y = 0, z = 0; const o = pts[0].p;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i].p, b = pts[i + 1].p, u = [a[0] - o[0], a[1] - o[1], a[2] - o[2]], v = [b[0] - o[0], b[1] - o[1], b[2] - o[2]];
    x += u[1] * v[2] - u[2] * v[1]; y += u[2] * v[0] - u[0] * v[2]; z += u[0] * v[1] - u[1] * v[0];
  }
  return Math.sqrt(x * x + y * y + z * z) / 2;
}
function clip(poly, key, limit, keepAbove) {
  const out = [], inside = q => keepAbove ? q[key] >= limit - EPS : q[key] <= limit + EPS;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], ia = inside(a), ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) {
      const r = clamp((limit - a[key]) / (b[key] - a[key]), 0, 1);
      out.push({ p: [0, 1, 2].map(j => a.p[j] + (b.p[j] - a.p[j]) * r), s: a.s + (b.s - a.s) * r, t: a.t + (b.t - a.t) * r });
    }
  }
  return out;
}
function cellRange(vals) {
  const lo = Math.floor(Math.min(...vals) + 1e-5); let hi = Math.ceil(Math.max(...vals) - 1e-5) - 1; if (hi < lo) hi = lo;
  return [lo, hi];
}
/* value inside its cell -> 0..1 according to wrap mode */
function local(v, cell, wrap) {
  if (wrap === 'clamp_to_edge') return clamp(v, 0, 1);
  let a = clamp(v - cell, 0, 1); if (wrap === 'mirrored_repeat' && ((cell % 2) + 2) % 2 === 1) a = 1 - a;
  return a;
}
/* face points in tile space (1 unit = one tile). opt.mode 'set' makes the face show exactly rx by ry tiles. */
function tilePoints(m, f, rect, opt) {
  const order = sortedVerts(f);
  const pts = order.map(k => ({ k, p: m.vertices[k], s: (f.uv[k][0] - rect.x) / rect.w, t: (f.uv[k][1] - rect.y) / rect.h }));
  if (pts.some(q => !q.p || !isFinite(q.s) || !isFinite(q.t))) return null;
  if (opt.mul && opt.mul !== 1) pts.forEach(q => { q.s *= opt.mul; q.t *= opt.mul; });
  if (opt.mode === 'set') {
    const a = pts.map(q => q.s), b = pts.map(q => q.t), a0 = Math.min(...a), b0 = Math.min(...b), sa = Math.max(...a) - a0, sb = Math.max(...b) - b0;
    pts.forEach(q => { q.s = sa > EPS ? (q.s - a0) / sa * opt.rx : 0; q.t = sb > EPS ? (q.t - b0) / sb * opt.ry : 0; });
  }
  return pts;
}
const needsFix = pts => pts.some(q => q.s < -1e-4 || q.s > 1.0001 || q.t < -1e-4 || q.t > 1.0001);
const toUV = (rect, a, b) => [rect.x + a * rect.w, rect.y + b * rect.h];

function makeWelder(m) {
  const key = p => p.map(v => Math.round(v * 1e4)).join(','), map = new Map();
  for (const k in m.vertices) map.set(key(m.vertices[k]), k);
  return p => {
    const id = key(p); if (map.has(id)) return map.get(id);
    let k; do { k = 'r' + Math.random().toString(36).slice(2, 8); } while (m.vertices[k]);
    m.vertices[k] = p.slice(); map.set(id, k); return k;
  };
}
/* returns the faces that replace (or are) the fixed face, or null if it is over budget */
function fixFace(m, fk, rect, opt, weld, budget) {
  const f = m.faces[fk], pts = tilePoints(m, f, rect, opt); if (!pts || pts.length < 3) return [];
  if (opt.mode !== 'set' && !needsFix(pts)) return [];
  const range = vals => { const r = cellRange(vals); return opt.wrap === 'clamp_to_edge' ? [clamp(r[0], -1, 1), clamp(r[1], -1, 1)] : r; };
  const lo = (i) => (opt.wrap === 'clamp_to_edge' && i === -1) ? -1e9 : i, hi = (i) => (opt.wrap === 'clamp_to_edge' && i === 1) ? 1e9 : i + 1;
  const su = range(pts.map(q => q.s)), sv = range(pts.map(q => q.t));
  if (su[0] === su[1] && sv[0] === sv[1]) {           // one tile only: just move the UVs, keep the face
    pts.forEach(q => { f.uv[q.k] = toUV(rect, local(q.s, su[0], opt.wrap), local(q.t, sv[0], opt.wrap)); });
    return [fk];
  }
  const cells = (su[1] - su[0] + 1) * (sv[1] - sv[0] + 1);
  if (cells > MAX_CELLS || budget.used + cells * 2 > MAX_NEW) return null;
  const pieces = [];
  // a flat parallelogram with straight UVs can be cut whole (fewer pieces); anything else goes triangle by triangle
  const even = g => Math.abs(g(pts[0]) + g(pts[2]) - g(pts[1]) - g(pts[3])) < 1e-5;
  const whole = pts.length === 4 && [q => q.p[0], q => q.p[1], q => q.p[2], q => q.s, q => q.t].every(even);
  const parts = whole ? [pts] : pts.slice(1, -1).map((q, n) => [pts[0], q, pts[n + 2]]);
  for (const tri of parts) {
    const ru = range(tri.map(q => q.s)), rv = range(tri.map(q => q.t));
    for (let i = ru[0]; i <= ru[1]; i++) for (let j = rv[0]; j <= rv[1]; j++) {
      let poly = tri;
      if (ru[0] !== ru[1]) { if (lo(i) > -1e8) poly = clip(poly, 's', i, true); if (hi(i) < 1e8) poly = clip(poly, 's', hi(i), false); }
      if (rv[0] !== rv[1]) { if (lo(j) > -1e8) poly = clip(poly, 't', j, true); if (hi(j) < 1e8) poly = clip(poly, 't', hi(j), false); }
      if (poly.length >= 3 && area3(poly) > 1e-7) pieces.push({ poly, i, j });
    }
  }
  const made = [];
  pieces.forEach(({ poly, i, j }) => {
    const v = [];
    poly.forEach(q => { const k = weld(q.p); if (!v.some(x => x.k === k)) v.push({ k, p: m.vertices[k], uv: toUV(rect, local(q.s, i, opt.wrap), local(q.t, j, opt.wrap)) }); });
    if (v.length < 3) return;
    const quad = v.length === 4 && [0, 1, 2, 3].every(x => area3([v[x], v[(x + 1) % 4], v[(x + 2) % 4]]) > 1e-7);
    const groups = quad ? [v] : v.slice(1, -1).map((q, x) => [v[0], q, v[x + 2]]).filter(g => area3(g) > 1e-7);
    groups.forEach(g => {
      const uv = {}; g.forEach(q => { uv[q.k] = q.uv; });
      let key; do { key = 'r' + Math.random().toString(36).slice(2, 9); } while (m.faces[key]);
      m.faces[key] = new MeshFace(m, { vertices: g.map(q => q.k), uv, texture: f.texture }); made.push(key);
    });
  });
  if (!made.length) return [];
  delete m.faces[fk]; budget.used += made.length;
  return made;
}

/* fallback for cube faces and huge repeats: bake a grid copy of the texture */
async function gridBake(tex, items, opt, report) {
  const [UW, UH] = dimsUV(), img = await getImage(tex), [tw, th] = sizeOf(img);
  let gx = 1, gy = 1;
  const info = items.map(it => {
    const uv = it.f.uv, raw = isCube(it.el) ? [[uv[0], uv[1]], [uv[2], uv[3]]] : it.f.vertices.map(v => uv[v]);
    const s = raw.map(p => p[0] / UW), t = raw.map(p => p[1] / UH), ou = Math.floor(Math.min(...s) + 1e-5), ov = Math.floor(Math.min(...t) + 1e-5);
    gx = Math.max(gx, Math.ceil(Math.max(...s) - ou - 1e-5)); gy = Math.max(gy, Math.ceil(Math.max(...t) - ov - 1e-5));
    return { it, ou, ov, eu: Math.max(...s) - ou, ev: Math.max(...t) - ov };
  });
  gx = clamp(gx, 1, Math.max(1, Math.floor(4096 / tw))); gy = clamp(gy, 1, Math.max(1, Math.floor(4096 / th)));
  const cv = document.createElement('canvas'); cv.width = tw * gx; cv.height = th * gy;
  const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false;
  for (let x = 0; x < gx; x++) for (let y = 0; y < gy; y++) {
    const mx = opt.wrap === 'mirrored_repeat' && x % 2 === 1, my = opt.wrap === 'mirrored_repeat' && y % 2 === 1;
    ctx.save(); ctx.translate((x + (mx ? 1 : 0)) * tw, (y + (my ? 1 : 0)) * th); ctx.scale(mx ? -1 : 1, my ? -1 : 1); ctx.drawImage(img, 0, 0); ctx.restore(); await tick();
  }
  const nt = newTexture(atlasName(), cv.toDataURL('image/png'));
  info.forEach(({ it, ou, ov, eu, ev }) => {
    const sc = Math.min(1, gx / Math.max(eu, EPS), gy / Math.max(ev, EPS)); if (sc < 0.999) report.scaled++;
    const conv = (u, v) => [clamp((u / UW - ou) * sc / gx, 0, 1) * UW, clamp((v / UH - ov) * sc / gy, 0, 1) * UH];
    if (isCube(it.el)) { const u = it.f.uv; it.f.uv = conv(u[0], u[1]).concat(conv(u[2], u[3])); }
    else it.f.vertices.forEach(k => { it.f.uv[k] = conv(it.f.uv[k][0], it.f.uv[k][1]); });
    it.f.texture = nt.uuid; report.gridFaces++;
  });
}

/* texture copy with tint / opacity / faint-pixel lift. The original is never edited. */
async function styledCopy(tex, opt) {
  const img = await getImage(tex), [w, h] = sizeOf(img), cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, w, h), d = id.data, s = clamp(opt.tintS / 100, 0, 1), op = clamp(opt.opacity / 100, 0, 1), col = rgbOf(opt.tintC);
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * (1 - s) + col[c] * s;
    d[i + 3] = d[i + 3] * op;
    if (opt.lift && d[i + 3] > 0 && d[i + 3] < 155) d[i + 3] = 155;
  }
  ctx.putImageData(id, 0, 0);
  return newTexture(atlasName(), cv.toDataURL('image/png'));
}

function targets(opt) {
  if (opt.scope === 'all') return allEls();
  const sel = (window.Outliner && Outliner.selected ? Outliner.selected : []).filter(e => isCube(e) || isMesh(e));
  if (sel.length) return sel;
  return allEls().filter(el => { let n = el.name || '', p = el.parent, g = 0; while (p && p.name && g++ < 20) { n += ' ' + p.name; p = p.parent; } return nameHas(n); });
}
/* ---------- fix repeating (+ window options) ---------- */
async function fixRepeats(opt) {
  const [UW, UH] = dimsUV(), report = { fixed: 0, made: 0, gridFaces: 0, scaled: 0, backs: 0, skipped: [] };
  const rect = opt.stitched ? { x: +opt.ox, y: +opt.oy, w: Math.max(1, +opt.tw), h: Math.max(1, +opt.th) } : { x: 0, y: 0, w: UW, h: UH };
  if (opt.stitched && opt.scope === 'all') throw new Error('For an already stitched texture choose "Only selected / window elements" so the rest of the model is not touched.');
  const list = targets(opt);
  if (!list.length) throw new Error('No elements found. Select the window meshes in the Outliner, or choose "All elements".');
  const budget = { used: 0 }, grid = new Map(), touched = [];
  const wanted = t => t && (opt.tex === '*' || t.uuid === opt.tex);
  const optFor = t => Object.assign({}, opt, opt.per && opt.per[t.uuid]);
  const toGrid = (tex, el, f) => { if (opt.stitched) { report.skipped.push(el.name + ': too large or a cube face, not changed'); return; } if (!grid.has(tex)) grid.set(tex, []); grid.get(tex).push({ el, f }); };
  for (const el of list) {
    if (isCube(el)) {
      if (el.box_uv) continue;
      for (const k in el.faces) {
        const f = el.faces[k], t = f.texture === null ? null : resolveTex(f); if (!wanted(t)) continue;
        if (needsFix([{ s: (f.uv[0] - rect.x) / rect.w, t: (f.uv[1] - rect.y) / rect.h }, { s: (f.uv[2] - rect.x) / rect.w, t: (f.uv[3] - rect.y) / rect.h }])) {
          if (optFor(t).wrap === 'clamp_to_edge') f.uv = f.uv.map((v, i) => i % 2 ? clamp(v, rect.y, rect.y + rect.h) : clamp(v, rect.x, rect.x + rect.w));
          else toGrid(t, el, f);
        }
      }
      continue;
    }
    let welder = null; const weld = p => (welder || (welder = makeWelder(el)))(p);
    for (const k of Object.keys(el.faces)) {
      const f = el.faces[k], t = resolveTex(f); if (!wanted(t) || f.vertices.length < 3) continue;
      const res = fixFace(el, k, rect, optFor(t), weld, budget);
      if (res === null) toGrid(t, el, f);
      else if (res.length) { report.fixed++; if (res.length > 1) report.made += res.length; }
      touched.push({ el, t, keys: res && res.length ? res : [k] });
      await tick();
    }
  }
  for (const [tex, items] of grid) await gridBake(tex, items, opt, report);
  // window options: only for window-like textures / elements, or the one texture picked
  const isWindow = (el, t) => nameHas(t.name) || nameHas(el.name) || opt.tex === t.uuid;
  const styled = o => o.tintS > 0 || o.opacity < 100 || o.lift, copies = new Map();
  for (const x of touched) {
    const o = optFor(x.t), own = !!(opt.per && opt.per[x.t.uuid]);
    if (opt.stitched || !styled(o) || (!own && !isWindow(x.el, x.t))) continue;
    if (!copies.has(x.t)) copies.set(x.t, await styledCopy(x.t, o));
    x.keys.forEach(k => { const f = x.el.faces[k]; if (f && resolveTex(f) === x.t) f.texture = copies.get(x.t).uuid; });
  }
  if (opt.two) {
    const done = new Map();
    for (const x of touched) {
      if (!isWindow(x.el, x.t)) continue;
      const m = x.el;
      if (!done.has(m)) { const once = new Set(), twice = new Set(); Object.values(m.faces).forEach(f => { const g = f.vertices.slice().sort().join('|'); if (once.has(g)) twice.add(g); else once.add(g); }); done.set(m, twice); }
      const all = done.get(m);
      for (const k of x.keys) {
        const f = m.faces[k]; if (!f) continue;
        const sig = f.vertices.slice().sort().join('|'); if (all.has(sig)) continue; all.add(sig);
        let key; do { key = 'b' + Math.random().toString(36).slice(2, 9); } while (m.faces[key]);
        m.faces[key] = new MeshFace(m, { vertices: sortedVerts(f).reverse(), uv: clone(f.uv), texture: f.texture }); report.backs++;
      }
      await tick();
    }
  }
  return report;
}

/* ---------- One Bake: every used texture into one "baked atlas" ---------- */
function shelf(sizes, width) {
  let x = 0, y = 0, row = 0; const pos = [];
  for (const s of sizes) {
    // a texture as wide as the atlas needs no side padding: the atlas border is its own edge
    const full = s.w > width && s.iw <= width, w = full ? width : s.w;
    if (w > width) return null;
    if (x + w > width) { x = 0; y += row; row = 0; }
    pos.push([x, y, full ? 0 : 2]); x += w; row = Math.max(row, s.h);
  }
  return { pos, height: y + row };
}
async function oneBake(opt) {
  const [UW, UH] = dimsUV(), P = 2;
  if (cubeList().some(c => c.box_uv)) throw new Error('One Bake needs per-face UV. Some cubes use Box UV: switch them to per-face UV first.');
  const faces = []; allEls().forEach(el => { for (const k in el.faces) { const f = el.faces[k]; if (!f || (isCube(el) && f.texture === null)) continue; const t = resolveTex(f); if (t) faces.push({ el, f, t }); } });
  const used = [...new Set(faces.map(x => x.t))];
  if (!used.length) throw new Error('No face uses a texture');
  const items = [];
  const same = new Map();
  for (const t of used) {
    const key = await urlOf(t); if (same.has(key)) { same.get(key).also.push(t); continue; }
    const img = await getImage(t), [w, h] = sizeOf(img), it = { t, also: [], img, iw: w, ih: h, w: w + P * 2, h: h + P * 2 }; same.set(key, it); items.push(it);
  }
  items.sort((a, b) => b.h - a.h || b.w - a.w);
  let best = null;
  for (let W = potUp(Math.max(...items.map(i => i.iw))); W <= MAX_SIDE; W *= 2) {
    const r = shelf(items, W); if (!r) continue;
    const H = potUp(r.height); if (H <= MAX_SIDE && W * H <= MAX_PIXELS && (!best || W * H < best.W * best.H)) best = { W, H, pos: r.pos };
  }
  if (!best) throw new Error('All textures together are too big for one atlas on this device. Shrink the largest texture first.');
  const cv = document.createElement('canvas'); cv.width = best.W; cv.height = best.H;
  const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false;
  const where = new Map();
  for (let i = 0; i < items.length; i++) {
    const it = items[i], x = best.pos[i][0] + best.pos[i][2], y = best.pos[i][1] + P, w = it.iw, h = it.ih, g = it.img;
    ctx.drawImage(g, x, y);
    // repeat the border pixels outward so neighbours never bleed in
    ctx.drawImage(g, 0, 0, w, 1, x, y - P, w, P); ctx.drawImage(g, 0, h - 1, w, 1, x, y + h, w, P);
    ctx.drawImage(g, 0, 0, 1, h, x - P, y, P, h); ctx.drawImage(g, w - 1, 0, 1, h, x + w, y, P, h);
    ctx.drawImage(g, 0, 0, 1, 1, x - P, y - P, P, P); ctx.drawImage(g, w - 1, 0, 1, 1, x + w, y - P, P, P);
    ctx.drawImage(g, 0, h - 1, 1, 1, x - P, y + h, P, P); ctx.drawImage(g, w - 1, h - 1, 1, 1, x + w, y + h, P, P);
    [it.t].concat(it.also).forEach(t => where.set(t, { x, y, w, h })); await tick();
  }
  const url = cv.toDataURL('image/png'); cv.width = cv.height = 0;
  const nt = newTexture(atlasName(), url);
  let outside = 0;
  for (const { el, f, t } of faces) {
    const r = where.get(t); let bad = false;
    const conv = (u, v) => { const a = u / UW, b = v / UH; if (a < -0.001 || a > 1.001 || b < -0.001 || b > 1.001) bad = true; return [r.x + clamp(a, 0, 1) * r.w, r.y + clamp(b, 0, 1) * r.h]; };
    if (isCube(el)) f.uv = conv(f.uv[0], f.uv[1]).concat(conv(f.uv[2], f.uv[3]));
    else f.vertices.forEach(k => { if (f.uv[k]) f.uv[k] = conv(f.uv[k][0], f.uv[k][1]); });
    f.texture = nt.uuid; if (bad) outside++; await tick();
  }
  if (opt.del) used.forEach(t => t.remove(true));
  setDims(best.W, best.H);
  return { name: nt.name, W: best.W, H: best.H, count: items.length, merged: used.length - items.length, faces: faces.length, outside };
}

/* ---------- actions ---------- */
function repeatStats() {
  const [UW, UH] = dimsUV(), map = new Map();
  allEls().forEach(el => { for (const k in el.faces) {
    const f = el.faces[k]; if (!f || (isCube(el) && f.texture === null)) continue; const t = resolveTex(f); if (!t) continue;
    const s = map.get(t) || { faces: 0, rep: 0, mu: 1, mv: 1 }; s.faces++;
    const raw = isCube(el) ? [[f.uv[0], f.uv[1]], [f.uv[2], f.uv[3]]] : f.vertices.map(v => f.uv[v]).filter(Boolean);
    const p = raw.map(q => ({ s: q[0] / UW, t: q[1] / UH }));
    if (p.length && needsFix(p)) { s.rep++; s.mu = Math.max(s.mu, Math.max(...p.map(q => q.s)) - Math.min(...p.map(q => q.s))); s.mv = Math.max(s.mv, Math.max(...p.map(q => q.t)) - Math.min(...p.map(q => q.t))); }
    map.set(t, s);
  } });
  return map;
}
function scan() {
  const st = repeatStats(), [UW, UH] = dimsUV();
  showText('Repeat Baker: Scan', ['SCAN (nothing is changed)', 'UV size: ' + UW + ' x ' + UH, ''].concat(texList().map(t => {
    const s = st.get(t) || { faces: 0, rep: 0, mu: 0, mv: 0 };
    return '• ' + t.name + ' (' + t.width + 'x' + t.height + '): ' + s.faces + ' faces, ' + (s.rep ? s.rep + ' repeating (up to ' + s.mu.toFixed(1) + ' x ' + s.mv.toFixed(1) + ')' : 'no repeating faces');
  })).join('\n'));
}
const fixLines = r => ['Repeating faces fixed: ' + r.fixed, 'New pieces cut: ' + r.made, 'Back faces added: ' + r.backs]
  .concat(r.gridFaces ? ['Faces fixed with a grid copy (cubes / very large repeats): ' + r.gridFaces] : [], r.scaled ? ['Scaled down to fit: ' + r.scaled] : [], r.skipped.slice(0, 8));
const DEF = { tex: '*', mode: 'keep', rx: 4, ry: 4, wrap: 'repeat', scope: 'all', two: true, lift: false, tintC: '#88ccff', tintS: 0, opacity: 100, stitched: false, ox: 0, oy: 0, tw: 16, th: 16 };
function withUndo(label, body) {
  return run(label, async take => {
    await take();
    const lines = await body();
    try { Project.saved = false; } catch (e) {}
    try { Canvas.updateAll(); } catch (e) {}
    showText('Repeat Baker: Done', [label.toUpperCase() + ' DONE', ''].concat(lines, ['', 'Undo: Tools > Repeat Baker: Undo.']).join('\n'));
  });
}
const bakeLines = b => ['One texture: ' + b.name + ' (' + b.W + ' x ' + b.H + ')', 'Textures packed: ' + b.count + (b.merged ? ' (' + b.merged + ' identical copies merged)' : '') + ', faces moved: ' + b.faces]
  .concat(b.outside ? ['Warning: ' + b.outside + ' faces still had UVs outside their texture and were clamped.'] : []);
/* Auto: window textures really repeat; everything else keeps the look Blockbench shows now */
async function autoLook(t) {
  if (nameHas(t.name)) return 'repeat';
  try { const img = await getImage(t), c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 32, 32);
    const d = x.getImageData(0, 0, 32, 32).data; let clear = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 250) clear++; if (clear > 100) return 'repeat'; } catch (e) {}
  return 'keep';
}
async function perTexture(choices) {
  const per = {};
  for (const t of texList()) {
    const c = choices[t.uuid] || {}; let look = c.look || 'auto'; if (look === 'auto') look = await autoLook(t);
    per[t.uuid] = { wrap: look === 'keep' ? 'clamp_to_edge' : look === 'mirror' ? 'mirrored_repeat' : 'repeat',
      mul: look === 'keep' ? 1 : clamp(+c.mul || 1, 0.1, 16), tintS: clamp(+c.tintS || 0, 0, 100), tintC: c.tintC || '#ffffff', opacity: 100, lift: false };
  }
  return per;
}
async function ultimate(choices, o) {
  const lines = fixLines(await fixRepeats(Object.assign({}, DEF, { per: await perTexture(choices), two: o.two })));
  return o.bake ? lines.concat([''], bakeLines(await oneBake({ del: o.del }))) : lines;
}
function everything() { return withUndo('Auto Bake', () => ultimate({}, { two: true, bake: true, del: true })); }
function ultimateDialog() {
  const texs = texList(); if (!texs.length) return toast('No textures in the project');
  const st = repeatStats(), list = texs.filter(t => st.get(t)).slice(0, 16);
  const form = { info: { type: 'info', text: 'Choose a look for each texture. "Keep current look" matches what Blockbench shows now (edge stretched). "Repeat" tiles the texture: amount 1 = the model\'s own, 2 = twice as many, 0.5 = twice as big.' } };
  list.forEach((t, i) => {
    const s = st.get(t);
    form['look' + i] = { label: t.name + (s.rep ? ' (' + s.rep + ' repeating faces)' : ''), type: 'select', value: 'auto', options: { auto: 'Auto (recommended)', keep: 'Keep current look', repeat: 'Repeat', mirror: 'Mirrored repeat' } };
    form['mul' + i] = { label: '   repeat amount', type: 'number', value: 1, min: 0.1, max: 16, step: 0.25 };
    form['col' + i] = { label: '   tint color', type: 'color', value: '#ffffff' };
    form['str' + i] = { label: '   tint strength %', type: 'range', min: 0, max: 100, step: 1, value: 0 };
  });
  form.two = { label: 'Windows: two-sided', type: 'checkbox', value: true };
  form.bake = { label: 'One Bake into "baked atlas"', type: 'checkbox', value: true };
  form.del = { label: 'Delete original textures', type: 'checkbox', value: true };
  new Dialog({ id: 'rbp_ult_dlg', title: 'Ultimate Baker', form, onConfirm(f) {
    const choices = {}; list.forEach((t, i) => { choices[t.uuid] = { look: f['look' + i], mul: f['mul' + i], tintC: f['col' + i], tintS: f['str' + i] }; });
    withUndo('Ultimate Baker', () => ultimate(choices, f));
  } }).show();
}
function fixDialog() {
  const st = repeatStats(), opts = { '*': 'ALL textures (every repeating face)' };
  texList().forEach(t => { const s = st.get(t) || { faces: 0, rep: 0 }; opts[t.uuid] = t.name + ' (' + t.width + 'x' + t.height + ', ' + s.faces + ' faces, ' + s.rep + ' repeating)'; });
  new Dialog({
    id: 'rbp_fix_dlg', title: 'Fix Repeating Textures',
    form: {
      info: { type: 'info', text: 'Cuts faces along the tile lines. Textures are not repainted unless tint, opacity or lift are used.' },
      tex: { label: 'Texture', type: 'select', options: opts, value: '*' },
      mode: { label: 'Repeat amount', type: 'select', options: { keep: 'Keep the model\'s own repeat', set: 'Every face shows Repeat X x Y' }, value: 'keep' },
      rx: { label: 'Repeat X', type: 'number', value: 4, min: 1, max: 64, step: 1 },
      ry: { label: 'Repeat Y', type: 'number', value: 4, min: 1, max: 64, step: 1 },
      wrap: { label: 'Wrap mode', type: 'select', options: { repeat: 'Repeat', mirrored_repeat: 'Mirrored repeat', clamp_to_edge: 'Clamp to edge' }, value: 'repeat' },
      scope: { label: 'Elements', type: 'select', options: { all: 'All elements', selected: 'Only selected / window elements' }, value: 'all' },
      two: { label: 'Windows: two-sided', type: 'checkbox', value: true },
      lift: { label: 'Windows: lift faint pixels', type: 'checkbox', value: false },
      tintC: { label: 'Windows: tint color', type: 'color', value: '#88ccff' },
      tintS: { label: 'Tint strength %', type: 'range', min: 0, max: 100, step: 1, value: 0 },
      opacity: { label: 'Opacity %', type: 'range', min: 0, max: 100, step: 1, value: 100 },
      stitched: { label: 'Tile is inside a stitched texture', type: 'checkbox', value: false },
      ox: { label: 'Stitched: tile start X (px)', type: 'number', value: 0, step: 1 },
      oy: { label: 'Stitched: tile start Y (px)', type: 'number', value: 0, step: 1 },
      tw: { label: 'Stitched: tile width (px)', type: 'number', value: 16, min: 1, step: 1 },
      th: { label: 'Stitched: tile height (px)', type: 'number', value: 16, min: 1, step: 1 }
    },
    onConfirm(f) {
      const o = Object.assign({}, DEF, f); o.rx = clamp(Math.round(+o.rx || 1), 1, 64); o.ry = clamp(Math.round(+o.ry || 1), 1, 64);
      withUndo('Fix Repeating', async () => fixLines(await fixRepeats(o)));
    }
  }).show();
}
function oneBakeDialog() {
  new Dialog({
    id: 'rbp_one_dlg', title: 'One Bake',
    form: { info: { type: 'info', text: 'Packs every used texture into one "baked atlas" and moves all UVs onto it. Run Fix Repeating first if any face repeats.' }, del: { label: 'Delete the original textures', type: 'checkbox', value: true } },
    onConfirm(f) {
      withUndo('One Bake', async () => {
        const reps = [...repeatStats().values()].reduce((a, s) => a + s.rep, 0), lines = [];
        if (reps) lines.push(...fixLines(await fixRepeats(Object.assign({}, DEF, { two: false }))), '');
        return lines.concat(bakeLines(await oneBake(f)));
      });
    }
  }).show();
}
function help() {
  showText('Repeat Baker: How To Use', ['REPEAT BAKER', 'WHERE: main menu (top left) > Tools.', '',
    'ULTIMATE BAKER: pick a look, repeat amount and tint for each texture, then bake.', '', 'AUTO BAKE: windows repeat, everything else keeps the look Blockbench shows now, then one "baked atlas".', '',
    'STEP BY STEP', '1. Scan: see which textures repeat.', '2. Fix Repeating: pick ALL or one texture, repeat amount, wrap mode, window options.', '3. One Bake: one texture for Bedrock.', '',
    'ALREADY STITCHED TEXTURE: select the window meshes, open Fix Repeating, choose "Only selected / window elements", tick "Tile is inside a stitched texture" and enter the tile start and size in pixels.', '',
    'UNDO: "Repeat Baker: Undo" (last 3 steps). If a step fails, the model is put back automatically.'].join('\n'));
}
function cleanup() {
  ACTIONS.forEach(id => { try { if (window.BarItems && BarItems[id]) BarItems[id].delete(); } catch (e) {} });
  try { const m = MenuBar.menus.tools; if (m && Array.isArray(m.structure)) m.structure = m.structure.filter(x => !ACTIONS.includes(typeof x === 'string' ? x : (x && x.id))); } catch (e) {}
  busy = false;
}
return {
  onload() {
    cleanup();
    [['rbp_ultimate', 'Repeat Baker: Ultimate Baker', 'tune', () => ultimateDialog()],
     ['rbp_all', 'Repeat Baker: Auto Bake (best settings)', 'auto_fix_high', () => everything()],
     ['rbp_fix', 'Repeat Baker: Fix Repeating', 'grid_on', () => fixDialog()],
     ['rbp_onebake', 'Repeat Baker: One Bake', 'layers', () => oneBakeDialog()],
     ['rbp_scan', 'Repeat Baker: Scan', 'search', () => scan()],
     ['rbp_undo', 'Repeat Baker: Undo', 'undo', () => run('Undo', () => undo())],
     ['rbp_help', 'Repeat Baker: How To Use', 'help', () => help()]
    ].forEach(([id, name, icon, click]) => MenuBar.addAction(new Action(id, { name, icon, description: name, click }), 'tools'));
  },
  onunload() { cleanup(); }
};
})();
Plugin.register('repeat_baker_pro', {
  title: 'Repeat Baker Pro', author: 'AerZez', icon: 'texture', version: '3.2.0', variant: 'both', creation_date: '2026-12-25',
  description: 'Made by AerZez',
  about: 'So I wanted to bring OBJ and realistic models into Minecraft, but we keep running into problems—so I made this (not literally) with the help of Gemini and Claude.\n\nWe built a texture fixer. We already have Meshy by shadowkitten47 and Texture Stitcher by McHorse.\n\nIf you want to fix broken textures and bake repeating ones, you can use mine—download Texture Stitcher for models too (it can break sometimes, so still use it carefully), use mine, and use Meshy to import OBJ and MTL files.\n\n**IMPORT THE MTL.**\n\nYouTube: https://youtube.com/@aerzez1921?si=FI3Wqwyp0D6DoSMp\n\n---\n\nPublished: December 25, 2026',
  changelog: 'v3.0.0\\n- Published: December 25, 2026 (Local plugins still show N/A for Published and Last updated in Blockbench unless hosted on the official plugin store).\\n- Repeat Baker (Tools): Scan, Fix Repeating (cuts faces along tile lines, grid-bake fallback for cubes/huge repeats, window options: two-sided, tint, opacity, faint-pixel lift, stitched tile offset), One Bake into \\\'baked atlas\\\', Auto Bake, Ultimate Baker, and Undo (last 3 snapshots with auto-rollback).\\n- Export Doctor (Tools): Health Check, Fix All (Smart), Choose Fixes (runs in small slices), and Colors From MTL (builds flat RGB textures from .mtl Kd values).\\n- Troubleshooting: Switch Box UV cubes to per-face UV before One Bake; import .mtl and match mesh/group/texture names to material names; \\\'baked atlas\\\' textures are kept safe from shrinking.\\n- YouTube: https://youtube.com/@aerzez1921?si=FI3Wqwyp0D6DoSMp',
  onload() { Baker.onload(); Doctor.onload(); },
  onunload() { try { Baker.onunload(); } catch (e) {} try { Doctor.onunload(); } catch (e) {} }
});
})();
