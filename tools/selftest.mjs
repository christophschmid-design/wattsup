// Selbsttest vor jeder Veröffentlichung.
// 1. Statisch: doppelte Funktionen und widersprüchliche Variablen im selben Gültigkeitsbereich
//    (so ist z. B. der NaN-Fehler bei den Wochenzielen entstanden).
// 2. Im Browser: App mit Testdaten starten, alle Bereiche öffnen und auf Skriptfehler,
//    „NaN“, „undefined“ und „[object Object]“ im sichtbaren Text prüfen.
// Aufruf: node tools/selftest.mjs [pfad/zu/dist/index.html]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = path.join(ROOT, 'src/app.html');
const DIST = path.resolve(process.argv[2] || path.join(ROOT, 'dist/index.html'));
const fails = [];
const fail = (m) => { fails.push(m); console.log('✗ ' + m); };

/* ---------- 1. statische Prüfung ---------- */
function staticCheck(file) {
  const html = fs.readFileSync(file, 'utf8');
  const re = /<script[^>]*>([\s\S]*?)<\/script>/g;
  let m, n = 0;
  while ((m = re.exec(html))) {
    const code = m[1], off = m.index + m[0].indexOf(m[1]);
    const line = (p) => html.slice(0, off + p).split('\n').length;
    const sf = ts.createSourceFile('a.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    if (sf.parseDiagnostics && sf.parseDiagnostics.length) fail('Syntaxfehler in Skript ' + (n + 1) + ': ' + sf.parseDiagnostics[0].messageText + ' (Zeile ' + line(sf.parseDiagnostics[0].start) + ')');
    const scopes = new Map();
    const scopeOf = (x) => { let p = x.parent; while (p && !(ts.isFunctionLike(p) || ts.isSourceFile(p))) p = p.parent; return p; };
    const reg = (sc, k, node) => { if (!scopes.has(sc)) scopes.set(sc, {}); const o = scopes.get(sc); (o[k] = o[k] || []).push(node); };
    (function visit(x) {
      if (ts.isFunctionDeclaration(x) && x.name) reg(scopeOf(x), 'f:' + x.name.text, x);
      if (ts.isVariableDeclaration(x) && ts.isIdentifier(x.name) && x.parent && !(x.parent.flags & ts.NodeFlags.BlockScoped)) reg(scopeOf(x), 'v:' + x.name.text, x);
      ts.forEachChild(x, visit);
    })(sf);
    for (const [, o] of scopes) {
      for (const k of Object.keys(o)) {
        const nm = k.slice(2), L = o[k];
        if (k[0] === 'f' && L.length > 1) fail('Funktion „' + nm + '“ ist mehrfach definiert (Zeilen ' + L.map((x) => line(x.getStart())).join(', ') + '), nur die letzte gilt');
        if (k[0] === 'f' && o['v:' + nm] && o['v:' + nm].some((x) => x.initializer)) fail('„' + nm + '“ ist Funktion und Variable zugleich (Zeilen ' + line(L[0].getStart()) + ', ' + line(o['v:' + nm][0].getStart()) + ')');
        if (k[0] === 'v') {
          const ini = L.filter((x) => x.initializer);
          const kinds = new Set(ini.map((x) => ts.SyntaxKind[x.initializer.kind]));
          if (ini.length > 1 && kinds.size > 1) fail('Variable „' + nm + '“ wird im selben Bereich unterschiedlich belegt (Zeilen ' + ini.map((x) => line(x.getStart()) + ': ' + x.initializer.getText().slice(0, 24)).join(' / ') + ')');
        }
      }
    }
    n++;
  }
  console.log('Statische Prüfung: ' + n + ' Skripte');
}

/* ---------- 2. Laufzeit mit Testdaten ---------- */
function acts() {
  const out = [], base = new Date(Date.UTC(2026, 0, 3));
  for (let i = 0; i < 300; i += 3) {
    const d = new Date(base.getTime() + i * 864e5);
    if (d > new Date(Date.UTC(2026, 10, 15))) break;
    out.push({ id: 1000 + i, name: 'Fahrt ' + i, sport_type: i % 2 ? 'Ride' : 'VirtualRide', type: 'Ride', start_date_local: d.toISOString().slice(0, 10) + 'T17:00:00Z', trainer: i % 2 === 0, distance: 40000, moving_time: 5400, elapsed_time: 5600, total_elevation_gain: 500, average_speed: 7.4, max_speed: 15, suffer_score: 60, kilojoules: 900, average_heartrate: 138.4, average_watts: 180, weighted_average_watts: 195, device_watts: true });
  }
  return out;
}
function streams() {
  const n = 3000, o = { time: [], distance: [], watts: [], heartrate: [], latlng: [], altitude: [], velocity_smooth: [] };
  let d = 0;
  for (let k = 0; k < n; k++) {
    const a = k / n * 2 * Math.PI, la = 47.8 + 0.06 * Math.sin(a), lo = 13.05 + 0.09 * Math.cos(a);
    if (k) { const p = o.latlng[k - 1]; d += Math.hypot((la - p[0]) * 111320, (lo - p[1]) * 74500); }
    o.time.push(k * 2); o.distance.push(d); o.latlng.push([la, lo]); o.altitude.push(420 + 300 * Math.max(0, Math.sin(a * 2)));
    o.watts.push(180 + 40 * Math.sin(k / 50)); o.heartrate.push(135 + 10 * Math.sin(k / 80)); o.velocity_smooth.push(8);
  }
  const r = {}; for (const k in o) r[k] = { data: o[k] }; return r;
}
const MOCK = { rfail: 0, rn: 0, ex401: false, exn: 0 };
async function runtimeCheck() {
  const A = acts(), b = await chromium.launch();
  const pg = await b.newPage({ viewport: { width: 390, height: 844 } });
  const errs = [];
  pg.on('pageerror', (e) => errs.push(String(e && e.message || e)));
  await pg.clock.setFixedTime(new Date('2026-11-17T08:00:00'));
  await pg.route(/https:\/\/(www\.strava\.com|api\.open-meteo\.com|www\.googleapis\.com|oauth2\.googleapis\.com|api\.anthropic\.com|[\w.-]*workers\.dev|intervals\.icu)\/.*/, (route) => {
    const u = route.request().url(), m = route.request().method();
    const J = (o, st) => route.fulfill({ status: st || 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(o) });
    if (u.includes('/athlete/activities')) { const pgN = +(u.match(/[?&]page=(\d+)/) || [0, 1])[1], per = +(u.match(/per_page=(\d+)/) || [0, 100])[1]; return J(A.slice((pgN - 1) * per, pgN * per)); }
    if (u.includes('/athlete/zones')) return J({ heart_rate: { custom_zones: false, zones: [{ min: 0, max: 120 }, { min: 121, max: 150 }, { min: 151, max: 165 }, { min: 166, max: 179 }, { min: 180, max: -1 }] }, power: { zones: [{ min: 0, max: 138 }, { min: 139, max: -1 }] } });
    if (u.includes('/api/v3/athlete')) return J({ id: 1, firstname: 'Test', weight: 78, ftp: 250 });
    if (u.includes('/streams')) return J(streams());
    if (u.includes('open-meteo')) { const days = [...Array(10)].map((_, k) => new Date(Date.UTC(2026, 10, 16 + k)).toISOString().slice(0, 10)); return J({ daily: { time: days, weather_code: days.map(() => 61), temperature_2m_max: days.map(() => 8), temperature_2m_min: days.map(() => 1), precipitation_probability_max: days.map(() => 70), snowfall_sum: days.map(() => 0), rain_sum: days.map(() => 3), wind_gusts_10m_max: days.map(() => 30) } }); }
    if (u.includes('/route?') && MOCK.rfail > 0) { MOCK.rfail--; MOCK.rn++; return route.fulfill({ status: 502, body: 'busy' }); }
    if (u.includes('/route?')) { MOCK.rn++;
      const ll = decodeURIComponent((u.match(/lonlats=([^&]+)/) || [0, ''])[1]).split('|').map((x) => x.split(',').map(Number)), c = [], msg = [['Longitude', 'Latitude', 'Elevation', 'Distance', 'CostPerKm', 'ElevCost', 'TurnCost', 'NodeCost', 'InitialCost', 'WayTags', 'NodeTags', 'Time', 'Energy']];
      let tot = 0;
      for (let i = 1; i < ll.length; i++) { const [a1, b1] = ll[i - 1], [a2, b2] = ll[i], dk = Math.hypot((a2 - a1) * 74500, (b2 - b1) * 111320), n = Math.max(2, Math.round(dk / 80)); for (let k = 0; k < n; k++) { const f = k / n, lo = a1 + (a2 - a1) * f, la = b1 + (b2 - b1) * f; c.push([lo, la, 450 + 250 * Math.max(0, Math.sin(la * 900))]); if (k % 10 === 0) msg.push([lo, la, 0, dk / n * 10, 0, 0, 0, 0, 0, i === 2 ? 'highway=primary surface=asphalt' : 'highway=secondary surface=asphalt', k % 30 === 0 ? 'highway=traffic_signals' : '', 0, 0]); } tot += dk; }
      return J({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { 'track-length': String(Math.round(tot * 1.25)), 'filtered ascend': '320', messages: msg }, geometry: { type: 'LineString', coordinates: c } }] });
    }
    if (u.includes('/roads?')) return J({ elements: [{ type: 'way', tags: { ref: 'L108', highway: 'secondary' }, geometry: [{ lat: 47.80, lon: 13.06 }, { lat: 47.805, lon: 13.065 }, { lat: 47.81, lon: 13.07 }] }, { type: 'way', tags: { ref: 'L108', highway: 'secondary' }, geometry: [{ lat: 47.82, lon: 13.08 }, { lat: 47.815, lon: 13.075 }, { lat: 47.81, lon: 13.07 }] }, { type: 'way', tags: { name: 'Feldweg', highway: 'residential', surface: 'gravel' }, geometry: [{ lat: 47.8, lon: 13.0 }, { lat: 47.82, lon: 13.0 }] }] });
    if (u.includes('/osm?')) return route.fulfill({ status: 200, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' }, body: '47.84\t13.1\t\tyes\t\t\t900\tTestpass\n47.77\t13.0\tpeak\t\t\t\t1100\tTestgipfel\n47.812\t13.041\t\t\tviewpoint\t\t600\tzu nah\n' });
    if (u.includes('/geo?')) return J({ lat: 47.81, lon: 13.04, name: 'Teststraße 1, Salzburg' });
    if (u.includes('/segments/explore') && MOCK.ex401) { MOCK.exn++; return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ message: 'Authorization Error' }) }); }
    if (u.includes('/segments/explore')) return J({ segments: [{ id: 1, name: 'Testanstieg', climb_category: 2, avg_grade: 7, distance: 3200, elev_difference: 220, start_latlng: [47.83, 13.1], end_latlng: [47.84, 13.12], points: '' }] });
    if (u.includes('calendar/v3')) return J(m === 'GET' ? { summary: 'Training', items: [] } : { id: 'x' });
    if (u.includes('drive/v3/files') && m === 'GET' && !u.includes('alt=media')) return J({ files: [] });
    if (u.includes('upload/drive')) return J({ id: 'f1' });
    if (u.includes('api.anthropic.com')) return J({ content: [{ type: 'text', text: '{"antwort":"Test","sessions":[]}' }], usage: { input_tokens: 10, output_tokens: 10 } });
    if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } });
    return J({});
  });
  await pg.addInitScript(() => {
    localStorage.setItem('wu_cfg', JSON.stringify({ stId: '1', stSec: 's', gId: 'g', gSec: 'gs', aKey: 'sk-ant-test', limit: 3, pushUrl: 'https://wattsup-push.test.workers.dev' }));
    localStorage.setItem('wu_strava', JSON.stringify({ a: 'A', r: 'R', x: 4102444800, who: 'Test' }));
    localStorage.setItem('wu_google', JSON.stringify({ a: 'G', r: 'GR', x: 4102444800000 }));
  });
  await pg.goto('file://' + DIST);
  await pg.waitForTimeout(12000);
  if (process.env.DSHOT) { await pg.evaluate(() => { const x = document.getElementById('shx'); if (x && !document.getElementById('sh').hidden) x.click(); document.querySelectorAll('.htoast,.wu-t').forEach((t) => t.remove()); location.hash = '#dash'; }); await pg.waitForTimeout(1500); await pg.screenshot({ path: '/tmp/dash-ph.png', fullPage: true });
    await pg.setViewportSize({ width: 1280, height: 800 }); await pg.evaluate(() => { window.WU_TAB = true; document.body.classList.add('tabdev'); location.hash = '#heute'; }); await pg.waitForTimeout(300); await pg.evaluate(() => { location.hash = '#dash'; }); await pg.waitForTimeout(1800); await pg.screenshot({ path: '/tmp/dash-tab.png' });
    await pg.evaluate(() => { const t = '2026-11-17', s0 = new Date('2026-11-16T22:40:00').getTime(); const seg = []; let m = 0; [[2, 25], [3, 60], [2, 50], [1, 20], [0, 12], [2, 70], [3, 30], [1, 35], [2, 80], [1, 30]].forEach((x) => { seg.push([m, x[1], x[0]]); m += x[1]; }); window.REC = window.REC || {}; window.REC[t] = { sl: m, rhr: 52, hrv: 48, seg, s0, hr: [[0, 60], [60, 52], [200, 49], [400, 51]] };
      const D = WU_DASH.data(); D.L.Test = { q: [{ id: 'k-rdy', w: 2, h: 2 }, { id: 'k-ready', w: 2, h: 1 }, { id: 'k-body', w: 2, h: 1 }], h: [], p: [] }; D.ord.push('Test'); D.cur = 'Test'; location.hash = '#heute'; });
    await pg.waitForTimeout(300); await pg.evaluate(() => { location.hash = '#dash'; }); await pg.waitForTimeout(1800); await pg.screenshot({ path: '/tmp/dash-rdy.png' }); await pg.evaluate(() => { const D = WU_DASH.data(); D.L.Test.q[0] = { id: 'k-rdy', w: 2, h: 1 }; location.hash = '#heute'; }); await pg.waitForTimeout(300); await pg.evaluate(() => { location.hash = '#dash'; }); await pg.waitForTimeout(1800); await pg.screenshot({ path: '/tmp/dash-rdy1.png' });
    await pg.evaluate(() => { window.WU_OPEN('p:19.11.'); }); await pg.waitForTimeout(600); await pg.evaluate(() => { const b = document.querySelector('#sh [data-sci]'); if (b) b.click(); const x = document.querySelector('#sh .scis'); if (x) x.scrollIntoView(); }); await pg.waitForTimeout(300); await pg.screenshot({ path: '/tmp/dash-sci.png' }); await pg.evaluate(() => { const d = document.querySelector('#sh .sged'); if (d) { d.open = true; d.scrollIntoView(); } }); await pg.waitForTimeout(300); await pg.screenshot({ path: '/tmp/seged.png' }); await pg.evaluate(() => { const x = document.getElementById('shx'); if (x) x.click(); location.hash = '#analyse'; }); await pg.waitForTimeout(6000); await pg.evaluate(() => { const c = document.getElementById('a-haus'); if (c) window.scrollTo(0, c.getBoundingClientRect().top + scrollY - 90); }); await pg.waitForTimeout(400); await pg.screenshot({ path: '/tmp/haus.png' }); process.exit(0); }
  const bad = /\bNaN\b|\bundefined\b|\[object Object\]|Infinity/;
  if (process.env.INSHOT) { for (const vp of [['tel', 390, 844], ['tab', 1280, 800]]) { await pg.setViewportSize({ width: vp[1], height: vp[2] }); for (const k of (process.env.INKEYS || 'ftp,ftpc,ftph,ftpx').split(',')) {
      if (k[0] === '#') { const [h, id] = k.slice(1).split(':'); await pg.keyboard.press('Escape'); await pg.evaluate(() => { const x = document.getElementById('shx'); if (x && !document.getElementById('sh').hidden) x.click(); }); await pg.evaluate((h) => { location.hash = '#' + h; }, h); await pg.waitForTimeout(1500); await pg.evaluate((id) => { const e = document.getElementById(id); if (e) { const sub = e.closest('[hidden]'); e.scrollIntoView({ block: 'start' }); } }, id); await pg.waitForTimeout(600); const el = await pg.$('#' + id); if (el) await el.screenshot({ path: process.env.INSHOT + '/el-' + id + '-' + vp[0] + '.png' }); continue; }
      await pg.evaluate((k) => { document.querySelectorAll('.wu-tmpk').forEach((x) => x.remove()); const s = document.createElement('span'); s.className = 'wu-tmpk'; s.setAttribute('data-k', k); document.body.appendChild(s); s.click(); }, k); await pg.waitForTimeout(1200);
      await pg.screenshot({ path: process.env.INSHOT + '/in-' + k + '-' + vp[0] + '.png', fullPage: false }); const full = await pg.evaluate(() => { const o = [...document.querySelectorAll('dialog[open],.ov,.sheet,#info,[role=dialog]')].filter((x) => x.offsetParent || x.open).map((x) => x.id || x.className); return o.join('|'); }); console.log(k, vp[0], full);
      await pg.keyboard.press('Escape'); await pg.waitForTimeout(400); } }
    await b.close(); return; }
  const look = async (where) => {
    const t = await pg.evaluate(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return cs.display !== 'none' && cs.visibility !== 'hidden' && (r.width > 0 || r.height > 0); };
      const out = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n; while ((n = w.nextNode())) { const p = n.parentElement; if (p && !p.closest('script,style,template') && n.nodeValue.trim() && vis(p)) out.push(n.nodeValue.trim()); }
      return out;
    });
    if (process.env.TXTOUT) fs.appendFileSync(process.env.TXTOUT, '### ' + where + '\n' + t.join('\n') + '\n');
    const hits = t.filter((x) => bad.test(x));
    if (hits.length) fail(where + ': ' + hits.slice(0, 3).map((x) => '„' + x.slice(0, 80) + '“').join(', '));
    else console.log('✓ ' + where);
  };
  for (const tab of ['heute', 'plan', 'weg', 'analyse', 'einheiten', 'saison']) {
    await pg.evaluate((t) => { location.hash = '#' + t; }, tab); await pg.waitForTimeout(900);
    await look('Bereich „' + tab + '“');
  }
  const open = async (k, label) => {
    const ok = await pg.evaluate((k) => { if (!window.WU_OPEN) return false; window.WU_OPEN(k); return true; }, k);
    if (!ok) { fail('WU_OPEN fehlt'); return; }
    await pg.waitForTimeout(1200); await look(label);
    await pg.evaluate(() => { const x = document.getElementById('shx'); if (x && !document.getElementById('sh').hidden) x.click(); const c = document.getElementById('co-x'); if (c) c.click(); });
    await pg.waitForTimeout(300);
  };
  await open('w:2026-11-16', 'Woche planen (aktuelle Woche)');
  await open('w:2026-11-23', 'Woche planen (nächste Woche)');
  await open('a:' + A[A.length - 1].id, 'Einheit im Detail');
  await open('coach', 'Coach');
  await open('cfg', 'Einstellungen Training und Ziele');
  await open('jr', 'Jahresrückblick');
  /* Routen (v51): Startpunkt setzen, Outdoor-Einheit anlegen, Routen rechnen und anzeigen */
  const rt = await pg.evaluate(async () => {
    const d = '2026-11-18', d2 = '2026-11-21';
    WU_RTT('47.81000,13.04000', d, [d, 70, 'Rennrad Schwelle 3×12 min', '3×12 min bei 95 % FTP, 5 min Pause, Start 19:00 Uhr']);
    WU_RTT('47.81000,13.04000', d2, [d2, 80, 'Rennrad Zone 2', '2 h Zone 2, Start 10:00 Uhr']);
    await WU_RTLIB(); await WU_RTCALC(d); await WU_RTCALC(d2);
    return { a: (WU_RT.res[d] && WU_RT.res[d].R.length) || 0, b: (WU_RT.res[d2] && WU_RT.res[d2].R.length) || 0, zw: (WU_RT.res[d] && WU_RT.res[d].zw) || [] };
  });
  { const sg = await pg.evaluate(async () => { const d = '2026-11-18', s1 = WU_RTSIG(d); WU_RT.pref.mr = Object.assign({}, WU_RT.pref.mr, { 'f:x': { t: 1, x: 1 } }); WU_RT.pref.ts = Date.now(); const s2 = WU_RTSIG(d); delete WU_RT.pref.mr['f:x']; const h0 = WU_RTQ().hit || 0, t0 = Date.now(); await WU_RTCALC(d); return [s1 === s2, (WU_RTQ().hit || 0) - h0, Date.now() - t0]; });
    if (!sg[0] || !(sg[1] > 0)) fail('Routen: unnötige Neuberechnung / Zwischenspeicher ' + JSON.stringify(sg)); else console.log('✓ Routen: Touren-Speichern rechnet nichts neu, Neuberechnung aus Zwischenspeicher (' + sg[1] + ' Treffer, ' + sg[2] + ' ms)'); }
  if (!rt.a || !rt.b) fail('Routen: zu wenige Vorschläge (' + JSON.stringify(rt) + ')'); else console.log('✓ Routen: ' + rt.a + ' + ' + rt.b + ' Vorschläge, Zwift-Hinweis: ' + rt.zw.join(', '));
  const io = await pg.evaluate(() => { const d = '2026-11-19'; WU_IOSET(d, 'od'); const a = WU_PMGET(d)[2]; WU_IOSET(d, 'zw'); return [a, WU_PMGET(d)[2]]; });
  if (!/Ausfahrt draußen/.test(io[0]) || /draußen/.test(io[1])) fail('Schalter Zwift/Draußen: ' + JSON.stringify(io)); else console.log('✓ Schalter Zwift/Draußen: ' + io[0]);
  /* Routen-Dashboard (v53) */
  await pg.evaluate(() => { location.hash = '#routen'; }); await pg.waitForTimeout(1200);
  const db = await pg.evaluate(async () => {
    const o = {};
    const w = (ms) => new Promise((r) => setTimeout(r, ms)), DK = 'f:draft', dr = () => WU_RT.res[DK];
    WU_RTMOD('plan'); await w(150); document.querySelector('[data-rtnew]').click(); await w(300);
    document.getElementById('rtf-go').click(); for (let i = 0; i < 80 && !(dr() && dr().R && dr().R.length); i++) await w(250);
    await w(1200);
    const fk = dr() ? DK : null; o.free = fk ? WU_RT.res[fk].R.length : 0; o.dirty = WU_DRAFT().dm.dirty === 1 && WU_DRAFT().tours.length === 0;
    WU_RTMOD('cmp'); await w(600); o.cmp = !!document.querySelector('#rt-b .rtcmp table'); o.map = !!document.querySelector('#rt-amap .wm-box');
    const b = document.querySelector('.rtth[data-rts="1"]'); if (b) b.click(); await w(800);
    o.sel = !!document.querySelector('.rtth.on[data-rts="1"]');
    if (fk) { await WU_RTEDIT(fk, [[47.85, 13.1], [47.83, 13.15]], null); o.own = !!(WU_RT.res[fk].R[3] && WU_RT.res[fk].R[3].ed); }
    const sk = WU_SAVE('new', 'Erste Tour'); o.save = !!sk && WU_RT.res[sk].sv === 1 && WU_DRAFT().dm.dirty === 0 && WU_DRAFT().tours.length === 1; { const d = '2026-11-18'; if (!WU_PMGET(d) || !/Rennrad/.test(WU_PMGET(d)[2] || '')) WU_RTT('47.81000,13.04000', d, [d, 70, 'Rennrad Schwelle 3×12 min', '3×12 min bei 95 % FTP']); const h0 = WU_RTHTML(d), ok = WU_RTATT(sk, d), h1 = WU_RTHTML(d); o.att = /data-rttatt/.test(h0) && ok && /Tour: Erste Tour/.test(h1) && /data-rtdetach/.test(h1); o.attDbg = [/data-rttatt/.test(h0), ok, h1.slice(0, 160), JSON.stringify(WU_PMGET(d))].join('|'); }
    WU_NEWTOUR(); await w(200); WU_RTMOD('plan'); await w(200); document.getElementById('rtf-ty').value = 'ftp'; document.getElementById('rtf-go').click();
    for (let i = 0; i < 80 && !(dr() && dr().title === 'FTP-Test' && dr().R && dr().R.length); i++) await w(250);
    const ft = dr() && dr().title === 'FTP-Test' ? DK : null; o.ftp = ft ? WU_RT.res[ft].R.length + ':' + WU_RT.res[ft].R.map((x) => x.k).join(',') : 'fehlt ' + WU_RT.err + ' ' + JSON.stringify(Object.keys(WU_RT.res).map((k) => WU_RT.res[k].title));
    WU_RTV.ps = 'touren'; WU_RTMOD('plan'); await w(200); o.ask = (() => { const c = document.querySelector('.tl [data-rtfk]'); if (!c) return 'keine Liste'; c.click(); return !!document.querySelector('.rt2-dlg [data-rtask="drop"]'); })(); await w(150);
    { const x = document.querySelector('[data-rtask="x"]'); if (x) x.click(); await w(150); }
    WU_RTV.ps = 'touren'; WU_RTR(); await w(200); const ctx = () => { const c = document.querySelector('.tl [data-rtfm]'); if (c) c.click(); }; ctx(); await w(200); const rb = document.querySelector('[data-rtren]'); if (rb) { rb.click(); await w(200); document.getElementById('rt-ren').value = 'Testname'; document.querySelector('[data-rtrens]').click(); await w(200); }
    o.ren = Object.keys(WU_RT.res).some((k) => WU_RT.res[k].title === 'Testname');
    WU_RTV.ps = 'touren'; WU_RTR(); await w(200); const n1 = Object.keys(WU_RT.res).length; ctx(); await w(200); const db1 = document.querySelector('[data-rtdel]'); if (db1) { db1.click(); await w(200); document.querySelector('[data-rtdel]').click(); await w(200); }
    o.del = Object.keys(WU_RT.res).length === n1 - 1 && WU_DRAFT().tours.length === 0;
    await WU_RTHIST(); o.hist = Object.keys(WU_RT.hist).length;
    WU_RTV.rate = Object.keys(WU_RT.hist)[0]; WU_RTR(); await w(500); o.verl = !!document.querySelector('.rt2-dlg .rtrate');
    const t = document.querySelector('[data-rtr$="|1"]'); if (t) { t.click(); await w(400); }
    const w2 = document.querySelector('[data-rtw$="|huegel"]'); if (w2) { w2.click(); await w(400); }
    WU_RTV.rate = null; WU_NEWTOUR(); WU_RTMOD('plan'); await w(300);
    document.getElementById('rtf-mn').value = '120'; document.getElementById('rtf-ty').value = 'int'; document.getElementById('rtf-reps').value = '3'; document.getElementById('rtf-on').value = '8'; document.getElementById('rtf-pw').value = '95';
    document.getElementById('rtf-go').click(); for (let i = 0; i < 120 && !(dr() && /^Intervalle/.test(dr().title || '') && dr().R && dr().R.length); i++) await w(250);
    const ik = Object.keys(WU_RT.res).filter((k) => /^Intervalle/.test(WU_RT.res[k].title || ''))[0]; o.fint = ik ? WU_RT.res[ik].R.map((x) => x.k + (x.iv && x.iv.some((v) => v.turn) ? '↩' : '') + ':' + x.s.ges + '/' + x.est).join(',') : 'fehlt';
    const r18 = WU_RT.res['2026-11-18']; o.int = r18 ? r18.R.map((x) => x.k + (x.iv && x.iv.some((v) => v.turn) ? '↩' : '') + ':' + x.s.ges).join(',') : 'fehlt';
    if (r18) { await WU_RTMORE('2026-11-18'); o.more = (WU_RT.res['2026-11-18'].ex || []).length; }
    location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300));
    WU_RTMOD('anst'); await new Promise((r) => setTimeout(r, 900));
    o.anst = !!document.getElementById('rt-amap') && !!document.querySelector('.rtan') && document.querySelectorAll('.rtan-r').length > 0;
    { const r0 = document.querySelector('.rtan-r'); if (r0) { r0.click(); await new Promise((r) => setTimeout(r, 300)); } o.det = WU_RTAN().det && / Hm/.test(document.getElementById('rt-adet').textContent); }
    o.pop = WU_RT.lib.climbs.map((c) => (WU_RTPOP(c.id) || '').length > 200).join(',');
    const so = document.querySelector('[data-anf="g"]'); if (so) { so.value = '7'; so.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 500)); }
    o.filt = ((document.getElementById('rt-ancnt') || {}).textContent || '').match(/\d+ von \d+ Anstiegen/) ? document.getElementById('rt-ancnt').textContent : 'fehlt';
    o.chip = !!document.querySelector('[data-anfx="g"]');
    if (so) { so.value = '0'; so.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); }
    WU_RTMOD('verl'); await new Promise((r) => setTimeout(r, 300)); { const l = document.querySelector('[data-rtlrn]'); if (l) l.click(); } await new Promise((r) => setTimeout(r, 400)); o.lern = !!document.getElementById('rt-lmap') && !!document.querySelector('.rtpw') && /Gemiedene Stellen/.test(document.getElementById('rt-b').textContent); { const x = document.querySelector('[data-rtdlgx]'); if (x) x.click(); }
    return o;
  });
  if (/false/.test(db.pop || 'false') || db.filt === 'fehlt' || !/climb↩/.test(db.fint || '') || !db.anst || !db.det || !db.chip || !db.ren || !db.del || !db.ftp || db.ftp === 'fehlt' || !db.att || !db.cmp || !db.map || !db.sel || !db.own || !db.free || !db.verl || !db.lern || !db.dirty || !db.save || db.ask !== true) fail('Routen-Dashboard: ' + JSON.stringify(db)); else console.log('✓ Routen-Dashboard: ' + JSON.stringify(db));
  await look('Routen-Dashboard');
  { const hm = await pg.evaluate(async () => { location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300)); WU_RTV.mod = {}; WU_RTV.tab = 'anst'; WU_RTR(); await new Promise((r) => setTimeout(r, 1200));
      const i0 = document.querySelector('[data-anf="hm0"]'); if (!i0) return { ok: false, why: 'kein Schieber' }; const all = WU_RTFILT().l.length; i0.value = 288; i0.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 700));
      const o = { all, now: WU_RTFILT().l.length, chip: !!document.querySelector('[data-anfx="hm"]'), lab: (document.getElementById('rt-hml') || {}).textContent }; document.querySelector('[data-anfx="hm"]').click(); await new Promise((r) => setTimeout(r, 400)); o.back = WU_RTFILT().l.length === all; return o; });
    if (!hm.chip || !(hm.now < hm.all) || !hm.back) fail('Höhenmeter-Schieber: ' + JSON.stringify(hm)); else console.log('✓ Höhenmeter-Schieber: ' + JSON.stringify(hm)); }
  { const se = await pg.evaluate(async () => { const L = WU_RTFILT().l, cl = WU_RT.lib.climbs.filter((c) => L.indexOf(c.id) >= 0); if (cl.length < 2) return { why: 'zu wenig Anstiege' };
      const o = {}; o.one = await WU_RTDE(cl[0]); cl.forEach((c) => { delete c.se }); cl[0].se = 1; cl[1].se = 0;
      const sel = document.querySelector('[data-anf="se"]'); if (!sel) return { why: 'kein Filter' }; const all = WU_RTFILT().l.length;
      sel.value = 'no'; sel.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 600)); const no = WU_RTFILT().l; o.no = no.indexOf(cl[0].id) < 0 && no.indexOf(cl[1].id) >= 0 && no.length === all - 1;
      o.chip = !!document.querySelector('[data-anfx="se"]'); const s2 = document.querySelector('[data-anf="se"]'); WU_RTV.fitReq = 'any'; s2.value = 'only'; s2.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 600)); o.only = WU_RTFILT().l.join() === cl[0].id;
      o.badge = /Sackgasse/.test((document.querySelector('[data-anr="' + cl[0].id + '"]') || {}).textContent || ''); o.chips = (document.getElementById('rt-anchips') || {}).textContent; o.cnt = (document.getElementById('rt-ancnt') || {}).textContent; if (!document.querySelector('[data-anfx="se"]')) return o; document.querySelector('[data-anfx="se"]').click(); await new Promise((r) => setTimeout(r, 400)); o.back = WU_RTFILT().l.length === all;
      WU_RTV.cs = cl[0].id; WU_RTR(); await new Promise((r) => setTimeout(r, 800)); o.det = /Sackgasse/.test((document.getElementById('rt-adet') || {}).textContent || '');
      const st = WU_RTSTORE(); o.store = /Gespeichert: \d+/.test(st.html); cl.forEach((c) => { delete c.se }); WU_RTV.cs = null; return o; });
    if (se.why || !(se.one === 0 || se.one === 1 || se.one === 2) || !se.no || !se.only || !se.chip || !se.badge || !se.back || !se.det || !se.store) fail('Sackgassen: ' + JSON.stringify(se)); else console.log('✓ Sackgassen: ' + JSON.stringify(se)); }
  { const en = await pg.evaluate(async () => { { const t0 = Date.now(); while (WU_RTBG().on && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 300)); } location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300)); WU_RTV.mod = {}; WU_RTV.tab = 'anst'; WU_RTV.cs = null; WU_RTV.selm = false; WU_RTR(); await new Promise((r) => setTimeout(r, 1500));
      const sm0 = document.querySelectorAll('#rt-amap .wm-se').length; const r0 = document.querySelector('.rtan-r'); if (!r0) return { why: 'keine Zeile' }; r0.click(); await new Promise((r) => setTimeout(r, 600)); const o = { on: document.querySelectorAll('#rt-amap .wm-end').length, tx: [...document.querySelectorAll('#rt-amap .wm-end')].map((x) => x.textContent).join('|') };
      const x = document.querySelector('[data-anx]'); if (x) x.click(); await new Promise((r) => setTimeout(r, 400)); { const t1 = Date.now(); while (!document.querySelector('#rt-amap .wm-se') && Date.now() - t1 < 3000) await new Promise((r) => setTimeout(r, 200)); } o.off = document.querySelectorAll('#rt-amap .wm-end').length; o.sm0 = sm0; o.sm1 = document.querySelectorAll('#rt-amap .wm-se').length; return o; });
    if (en.on !== 2 || en.off !== 0 || !(en.sm0 >= 2) || !(en.sm1 >= 2) || !/Start.*Ende/.test(en.tx)) fail('Beginn und Ende auf der Karte: ' + JSON.stringify(en)); else console.log('✓ Beginn und Ende auf der Karte: ' + JSON.stringify(en)); }
  { const mid = async () => pg.evaluate(() => { const ps = [...document.querySelectorAll('#rt-amap path')].filter((p) => p.getAttribute('stroke') && p.getAttribute('stroke') !== '#ffffff' && p.getAttribute('stroke-width') === '4' && !p.getAttribute('stroke-dasharray') && p.getTotalLength() > 20); const p = ps[ps.length - 1]; if (!p) return null; const L = p.getTotalLength(), m = p.getScreenCTM(), r = document.querySelector('#rt-amap .wm-box').getBoundingClientRect(), dc = (document.getElementById('rt-adet') || { getBoundingClientRect: () => ({ top: 1e9, left: 1e9, right: -1, bottom: -1 }) }).getBoundingClientRect(); for (let f = 0.5; f < 1.5; f += 0.05) { const q = p.getPointAtLength(L * (f % 1)), x = q.x * m.a + m.e, y = q.y * m.d + m.f; if (x > r.left + 20 && x < r.right - 20 && y > Math.max(r.top, 70) + 20 && y < Math.min(r.bottom, innerHeight - 110) - 20 && !(x > dc.left && x < dc.right && y > dc.top && y < dc.bottom) && ((document.elementFromPoint(x, y) || { closest: () => null }).closest('#rt-amap'))) return { x, y }; } return null; });
    const vw = () => pg.evaluate(() => { const v = document.getElementById('rt-amap')._wmView(); return [v.z, +v.c.lat.toFixed(5), +v.c.lng.toFixed(5)].join(','); });
    await pg.evaluate(async () => { const t0 = Date.now(); while (WU_RTBG().on && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 300)); WU_RTV.cs = null; WU_RTV.mod = { anst: 1 }; WU_RTV.mt = 'anst'; WU_ST('anst'); WU_RTV.shh = 0; WU_RTV.selm = false; WU_RTR(); await new Promise((r) => setTimeout(r, 1500)); const el = document.getElementById('rt-amap'), map = el._wmMap, ps = [...el.querySelectorAll('path')].filter((p) => p.getAttribute('stroke') && p.getAttribute('stroke') !== '#ffffff' && p.getAttribute('stroke-width') === '4' && !p.getAttribute('stroke-dasharray') && p.getTotalLength() > 20), p = ps[ps.length - 1], q = p.getPointAtLength(p.getTotalLength() / 2), m = p.getScreenCTM(), br = el.querySelector('.wm-box').getBoundingClientRect(); map.setView(map.containerPointToLatLng([q.x * m.a + m.e - br.left, q.y * m.d + m.f - br.top]), map.getZoom() + 3, { animate: false }); el.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 500)); });
    const az = {}; let pt = await mid(); az.pt = pt; az.dbg = await pg.evaluate((pt) => { const r = document.querySelector('#rt-amap .wm-box').getBoundingClientRect(); const e = pt && document.elementFromPoint(pt.x, pt.y); return [Math.round(r.top), Math.round(r.bottom), innerWidth, innerHeight, document.querySelectorAll('#rt-amap path').length, e ? e.tagName + '.' + String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className).slice(0, 40) : '-'].join(','); }, pt); let v0 = await vw(); if (pt) { await pg.mouse.click(pt.x, pt.y); await new Promise((r) => setTimeout(r, 900)); } az.cut = (await vw()) !== v0;
    if (!az.cut) { await pg.evaluate(async () => { const el = document.getElementById('rt-amap'), map = el._wmMap; map.setZoom(map.getZoom() + 2, { animate: false }); await new Promise((r) => setTimeout(r, 600)); }); pt = await mid(); v0 = await vw(); if (pt) { await pg.mouse.click(pt.x, pt.y); await new Promise((r) => setTimeout(r, 900)); } az.cut = (await vw()) !== v0; az.retry = true; }
    await pg.evaluate(async () => { const t0 = Date.now(); while (WU_RTBG().on && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 300)); await new Promise((r) => setTimeout(r, 600)); });
    const v1 = await vw(); pt = await mid(); if (pt) { await pg.mouse.click(pt.x, pt.y); await new Promise((r) => setTimeout(r, 900)); } az.keep = (await vw()).split(',')[0] === v1.split(',')[0]; az.det = await pg.evaluate(() => WU_RTAN().det); az.dd = await pg.evaluate(() => JSON.stringify([WU_ST(), WU_RTV.cs, !!document.getElementById('rt-adet'), (document.getElementById('rt-adet')||{}).className, WU_RTV.ps, WU_RTV.pm, !!document.querySelector('.rt2-pop')]));
    if (process.env.AZSHOT) await pg.screenshot({ path: '/tmp/az.png' }); if (process.env.AZSHOT) console.log('AZP', await pg.evaluate(() => JSON.stringify([...document.querySelectorAll('#rt-amap path')].map((p) => [p.getAttribute('stroke'), p.getAttribute('class'), p.getAttribute('stroke-width'), Math.round(p.getTotalLength())]))));
    if (!az.cut || !az.det) fail('Zoomen beim Antippen in der Karte: ' + JSON.stringify(az)); else console.log('✓ Zoomen beim Antippen in der Karte: ' + JSON.stringify(az)); }
  { const fp = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)), op = (k) => { const s = document.createElement('span'); s.setAttribute('data-k', k); document.body.appendChild(s); s.click(); s.remove(); };
      const o = {}; op('ftpc'); await w(500); const b = document.getElementById('shb'); o.tabs = b.querySelectorAll('.ftpseg [data-k]').length; o.akt = /Geschätzt heute/.test(b.textContent) && !!b.querySelector('details.ftpx:not([open])');
      b.querySelector('.ftpseg [data-k="ftph"]').click(); await w(400); o.ver = /Neuer Eintrag/.test(document.getElementById('shb').textContent);
      document.querySelector('#shb .ftpseg [data-k="ftp"]').click(); await w(400); o.test = /Ablauf/.test(document.getElementById('shb').textContent);
      op('ftpx'); await w(400); o.x = !!document.querySelector('#shb details.ftpx[open]'); o.card = /Alles zur FTP/.test((document.getElementById('a-ftpc') || {}).textContent || ''); document.getElementById('shx').click(); await w(300); return o; });
    if (fp.tabs !== 3 || !fp.akt || !fp.ver || !fp.test || !fp.x || !fp.card) fail('FTP-Seite: ' + JSON.stringify(fp)); else console.log('✓ FTP-Seite: ' + JSON.stringify(fp)); }
  { const r2 = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const o = {}; location.hash = '#heute'; await w(300); location.hash = '#routen'; await w(900);
      o.slim = !!document.getElementById('rt2') && !document.querySelector('.rt2-p') && !!document.querySelector('.rt2-wk'); o.mods = document.querySelectorAll('[data-rtst]').length;
      const fk = Object.keys(WU_RT.res).filter((k) => /^f:/.test(k))[0]; if (fk) { WU_RTV.pm = 'f'; WU_RTV.f = fk; WU_RTMOD('plan'); await w(600); const bb = document.querySelector('[data-rtbig]'); if (bb) { bb.click(); await w(900); o.big = !!document.querySelector('.rt2-big #rt-map .wm-box'); const x = document.querySelector('[data-rtbigx]'); if (x) x.click(); await w(400); o.bigx = !document.querySelector('.rt2-big'); } o.routes = [...document.querySelectorAll('#rt-amap path')].length; }
      WU_RTV.mod = {}; WU_RTR(); await w(300); return o; });
    if (!r2.slim || !(r2.mods >= 3) || r2.big === false || r2.bigx === false) fail('Routen Vollbildkarte: ' + JSON.stringify(r2)); else console.log('✓ Routen Vollbildkarte: ' + JSON.stringify(r2)); }
  if (process.env.RDSHOT) { await pg.setViewportSize({ width: 1280, height: 800 }); await pg.evaluate(async () => { location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300)); WU_RTV.mod = {}; WU_RTMOD('verl'); await new Promise((r) => setTimeout(r, 500)); document.querySelector('[data-rth]').click(); await new Promise((r) => setTimeout(r, 3000)); }); await pg.screenshot({ path: process.env.RDSHOT }); await pg.setViewportSize({ width: 390, height: 844 }); }
  { const rd = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const o = {}; location.hash = '#routen'; await w(300); WU_RTV.mod = {}; WU_RTMOD('verl'); await w(500);
      const b = document.querySelector('[data-rth]'); if (!b) return { why: 'keine Ausfahrt' }; b.click(); for (let i = 0; i < 40 && !document.querySelector('#rt2 .rt2-ride .rt2-rb') ; i++) await w(200); await w(1500);
      o.card = !!document.querySelector('.rt2-ride') && /Einheit ansehen/.test(document.querySelector('.rt2-ride').textContent); if (!document.querySelector('.rt2-pfh')) { WU_RTV.mt = 'prof'; WU_RTR(); await w(400); } o.prof = /Ausfahrt/.test((document.querySelector('.rt2-pfh') || {}).textContent || '');
      o.trk = [...document.querySelectorAll('#rt-amap path')].some((p) => p.getAttribute('stroke') === '#1b6b30');
      WU_RTMOD('verl'); await w(300); document.querySelector('[data-rttk]').click(); await w(400); o.on = WU_RTTK().on; WU_RTMOD('verl'); await w(300); { const sl = document.querySelector('[data-rttkp]'); sl.value = 'y2026'; sl.dispatchEvent(new Event('change', { bubbles: true })); await w(300); const r = WU_RTTK(); o.year = r.range.join('…') + ':' + r.rides; const s2 = document.querySelector('[data-rttkp]'); s2.value = 'c'; s2.dispatchEvent(new Event('change', { bubbles: true })); await w(300); const f = document.querySelector('[data-rttkf]'), t2 = document.querySelector('[data-rttkt]'); f.value = '2026-03-01'; f.dispatchEvent(new Event('change', { bubbles: true })); await w(200); document.querySelector('[data-rttkt]').value = '2026-03-31'; document.querySelector('[data-rttkt]').dispatchEvent(new Event('change', { bubbles: true })); await w(300); const r2 = WU_RTTK(); o.cust = r2.range.join('…') + ':' + r2.rides; const s3 = document.querySelector('[data-rttkp]'); s3.value = 'm3'; s3.dispatchEvent(new Event('change', { bubbles: true })); await w(200); } document.querySelector('[data-rttk]').click(); await w(300); o.off = !WU_RTTK().on;
      const x = document.querySelector('[data-rtridex]'); if (x) x.click(); await w(300); o.closed = !document.querySelector('.rt2-ride'); WU_RTV.mod = {}; WU_RTR(); return o; });
    if (rd.why || !rd.card || !rd.prof || !rd.trk || !rd.on || !rd.off || !rd.closed || !/^2026-01-01…2026-12-31:\d+$/.test(rd.year || '') || !/^2026-03-01…2026-03-31:\d+$/.test(rd.cust || '')) fail('Gefahrene Ausfahrt auf der Karte: ' + JSON.stringify(rd)); else console.log('✓ Gefahrene Ausfahrt auf der Karte: ' + JSON.stringify(rd)); }
  { const ld = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const o = {}; location.hash = '#routen'; await w(300); WU_RTV.mod = {}; WU_RTR(); await w(500);
      const el = document.getElementById('rt-mqst'); o.short = el ? el.textContent : null; WU_RTV.stl = true; WU_RTR(); await w(300); const e2 = document.getElementById('rt-mqst'); o.long = e2 ? e2.textContent.split('\n').length : 0; o.app = /App-Stand/.test(e2 ? e2.textContent : ''); WU_RTV.stl = false; WU_RTR();
      const s = document.createElement('span'); s.setAttribute('data-k', 'menu'); document.body.appendChild(s); s.click(); s.remove(); await w(300); o.menu = /App-Stand \w+/.test(document.getElementById('shb').textContent); document.getElementById('shx').click(); await w(200); return o; });
    if (!ld.short || !/^(⏳|⏸|✓|○)/.test(ld.short) || !(ld.long >= 5) || !ld.app || !ld.menu) fail('Ladeanzeige: ' + JSON.stringify(ld)); else console.log('✓ Ladeanzeige: ' + JSON.stringify(ld)); }
  { const to = await pg.evaluate(async () => { const o = {}; try { o.ok = await WU_RTTO(Promise.resolve(7), 1000); } catch (e) { o.ok = 'x'; } try { await WU_RTTO(new Promise(() => {}), 300); o.hang = 'kein Abbruch'; } catch (e) { o.hang = String(e.message); } return o; });
    if (to.ok !== 7 || !/Zeitüberschreitung/.test(to.hang)) fail('Zeitlimit: ' + JSON.stringify(to)); else console.log('✓ Zeitlimit: ' + JSON.stringify(to)); }
  { const cl = await pg.evaluate(() => { const L = { v: 3, exTs: 1, exDone: [1], gk: { 'x>y': 0, 'a1>a2': 0 }, climbs: [{ id: 'a1', a: [47.1, 13.1], b: [47.2, 13.2], km: 3.1234567, g: 0.0612345, hm: 200.4, pl: 'abc', cat: 2, sid: 5, name: 'A' }, { id: 'a2', a: [47.1, 13.1], b: [47.2, 13.2], mg: 'a1', n: 2, nMg: 2, pl: 'abc', via: [[1, 2]], name: 'B', sf: 0, t: 5 }] };
      const o = WU_RTCLEAN(L), a = o.climbs[0], b = o.climbs[1]; return { ex: !('exTs' in o) && !('exDone' in o), gk: Object.keys(o.gk).join(), a: a.km === 3.123 && a.g === 0.0612 && a.hm === 200 && !('cat' in a) && a.pl === 'abc', b: !b.pl && !b.via && !b.name && b.mg === 'a1' && b.n === 2 && !!b.a }; });
    if (!cl.ex || cl.gk !== 'a1>a2' || !cl.a || !cl.b) fail('Sammlung entrümpeln: ' + JSON.stringify(cl)); else console.log('✓ Sammlung entrümpeln: ' + JSON.stringify(cl)); }
  { const bg = await pg.evaluate(async () => { const t0 = Date.now(); while (WU_RTBG().on && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 500)); const o = { idle: !WU_RTBG().on, waited: Math.round((Date.now() - t0) / 1000) }; return o; });
    if (!bg.idle) fail('Warteschlange Hintergrund: ' + JSON.stringify(bg)); else console.log('✓ Warteschlange Hintergrund: ' + JSON.stringify(bg)); }
  { const gp = await pg.evaluate(async () => { const o = {}, lib = WU_RT.lib; const mk = (id, a0, a1) => { const p = []; for (let la = a0; la <= a1 + 1e-9; la += 0.00045) p.push([la, 13.4, 500 + (la - 47.70) * 111320 * 0.06]); return { id, a: [p[0][0], p[0][1]], b: [p[p.length - 1][0], p[p.length - 1][1]], via: [], km: (a1 - a0) * 111.32, hm: Math.round((a1 - a0) * 111320 * 0.06), g: 0.06, q: 'karte', n: 0, name: id, pl: WU_RTENC(p) }; };
      lib.climbs.push(mk('gS1', 47.70, 47.72), mk('gS2', 47.7201, 47.74)); lib.climbs.filter((c) => c.id === 'gS1')[0].own = 1;
      const t0 = Date.now(); while (WU_RTBUSY && WU_RTBUSY() && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 500)); await WU_RTGP();
      const T = lib.climbs.filter((c) => c.sec && c.sec.join() === 'gS1,gS2' && !c.mg)[0]; o.T = !!T; if (!T) { o.dbg = JSON.stringify(lib.climbs.filter((c) => /^gS/.test(c.id)).map((c) => [c.id, c.gp])); return o; }
      { const seg = (la0, km, dh) => { const c = [], n = Math.round(km * 1000 / 50); for (let k = 0; k <= n; k++) c.push([la0 + k * 50 / 111320, 13.5, 1000 + dh * k / n]); return c; }, A = seg(47.6, 2, 150), B = seg(47.7, 2, 150);
        o.cOk = !!WU_RTGPOK({ c: seg(47.62, 3, -60) }, A, B); o.cLong = !WU_RTGPOK({ c: seg(47.62, 6, 0) }, A, B); o.cDown = !WU_RTGPOK({ c: seg(47.62, 3, -150) }, A, B); }
      o.km = Math.round(T.km * 10) / 10; o.gp = lib.climbs.filter((c) => c.id === 'gS1')[0].gp === T.id; const L = WU_RTFILT().l; o.list = L.indexOf(T.id) >= 0 && L.indexOf('gS1') < 0 && L.indexOf('gS2') < 0;
      o.own0 = T.own === 0 && T.cov >= 40 && T.cov < 75; lib.climbs.filter((c) => c.id === 'gS2')[0].own = 1; WU_RTGPOWN(); o.own1 = T.own === 1;
      WU_RTV.cs = T.id; WU_RTR(); await new Promise((r) => setTimeout(r, 800)); o.det = /2 Abschnitte/.test((document.getElementById('rt-adet') || {}).textContent || '');
      lib.climbs = lib.climbs.filter((c) => !/^gS/.test(c.id) && c !== T); WU_RTV.cs = null; return o; });
    if (!gp.cOk || !gp.cLong || !gp.cDown || !gp.T || !gp.gp || !gp.list || !gp.own0 || !gp.own1 || !gp.det || !(gp.km > 4.3 && gp.km < 4.6)) fail('Gesamtanstieg: ' + JSON.stringify(gp)); else console.log('✓ Gesamtanstieg: ' + JSON.stringify(gp)); }
  { const pt = await pg.evaluate(async () => { location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300)); WU_RTV.mod = { anst: 1 }; WU_RTV.mt = 'anst'; WU_ST('anst'); WU_RTV.shh = 0; WU_RTV.cs = null; WU_RTV.selm = false; WU_RTR(); await new Promise((r) => setTimeout(r, 1500));
      const ps = [...document.querySelectorAll('#rt-amap path')].filter((p) => p.getAttribute('stroke') && p.getAttribute('stroke') !== '#ffffff' && p.getAttribute('stroke-width') === '4' && !p.getAttribute('stroke-dasharray') && p.getTotalLength() > 20); const p = ps[ps.length - 1]; if (!p) return null; const L = p.getTotalLength(), q = p.getPointAtLength(L / 2), m = p.getScreenCTM(); return { x: q.x * m.a + m.e, y: q.y * m.d + m.f }; });
    if (pt) { await pg.mouse.click(pt.x + 11, pt.y + 3); await new Promise((r) => setTimeout(r, 500)); } const hit = await pg.evaluate(() => WU_RTAN().det);
    if (!pt || !hit) fail('Anstieg antippen neben der Linie: ' + JSON.stringify({ pt, hit })); else console.log('✓ Anstieg antippen neben der Linie'); }
  if (process.env.ANSHOT) { for (const [w, h, n] of [[1280, 800, 'tab'], [390, 844, 'tel']]) { await pg.setViewportSize({ width: w, height: h }); await pg.evaluate(async () => { location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300)); WU_RTV.mod = {}; WU_RTV.tab = 'anst'; WU_RTV.cs = null; WU_RTR(); await new Promise((r) => setTimeout(r, 1500)); const r0 = document.querySelector('.rtan-r'); if (r0) r0.click(); await new Promise((r) => setTimeout(r, 800)); }); await pg.screenshot({ path: process.env.ANSHOT + '/an-' + n + '.png' }); await pg.evaluate(async () => { const f = document.querySelector('[data-anfo]'); if (f) f.click(); await new Promise((r) => setTimeout(r, 300)); }); await pg.screenshot({ path: process.env.ANSHOT + '/flt-' + n + '.png' }); await pg.evaluate(() => { const f = document.querySelector('[data-anfo]'); if (f) f.click(); }); await pg.evaluate(async () => { document.querySelector('[data-anx]') && document.querySelector('[data-anx]').click(); document.querySelector('[data-ansm]').click(); await new Promise((r) => setTimeout(r, 400)); [...document.querySelectorAll('.rtan-r')].slice(0, 2).forEach((r) => r.click()); await new Promise((r) => setTimeout(r, 600)); document.querySelector('[data-rsp]') && document.querySelector('[data-rsp]').click(); await new Promise((r) => setTimeout(r, 400)); }); await pg.screenshot({ path: process.env.ANSHOT + '/sel-' + n + '.png' }); await pg.evaluate(() => { document.querySelector('[data-rsclr]') && document.querySelector('[data-rsclr]').click(); document.querySelector('[data-ansm]') && document.querySelector('[data-ansm]').click(); }); await pg.evaluate(async () => { WU_RTV.tab = 'plan'; WU_RTV.pm = 'd'; WU_RTR(); await new Promise((r) => setTimeout(r, 1500)); }); await pg.screenshot({ path: process.env.ANSHOT + '/pl-' + n + '.png' }); await pg.evaluate(async () => { location.hash = '#plan'; await new Promise((r) => setTimeout(r, 800)); }); await pg.screenshot({ path: process.env.ANSHOT + '/wk-' + n + '.png' }); await pg.evaluate(async () => { location.hash = '#routen'; await new Promise((r) => setTimeout(r, 500)); }); } await pg.setViewportSize({ width: 390, height: 844 }); }
  MOCK.rfail = 2;
  const rq = await pg.evaluate(async () => { const d = '2026-11-21'; await WU_RTCALC(d); const q = WU_RTQ(); return { n: WU_RT.res[d].R.length, f: q.f, wr: WU_RT.res[d].R[0].wr || '' }; });
  if (rq.n < 3 || rq.f || rq.wr) fail('Routenplaner-Wiederholung: ' + JSON.stringify(rq)); else console.log('✓ Routenplaner-Wiederholung: ' + JSON.stringify(rq));
  /* v64: zweiter Startort und Zusammenlegen */
  const v64 = await pg.evaluate(async () => {
    const o = {}, h0 = WU_RTST.home().join(','), d = Object.keys(WU_RT.res).filter((k) => /^\d{4}-/.test(k))[0];
    WU_RTV.tab = 'plan'; WU_RTV.ps = 'neu'; WU_RTV.stO = true; WU_RTST.set('47.85500,13.38000', 'Mondsee'); WU_RTST.sw(1); await new Promise((r) => setTimeout(r, 300));
    o.h2 = WU_RTST.home().join(',') === '47.855,13.38'; o.bar = document.querySelectorAll('.rtsts button').length; o.stash = d ? !WU_RT.res[d] || WU_RT.res[d].R[0].st === 'Mondsee' : true;
    WU_RTST.sw(0); await new Promise((r) => setTimeout(r, 300)); o.back = WU_RTST.home().join(',') === h0;
    const line = (a0, a1) => { const p = []; for (let la = a0; la <= a1 + 1e-9; la += 0.00045) p.push([la, 13.25, 500 + (la - a0) * 111320 * 0.06]); return p; };
    const mk = (id, a0, a1) => { const p = line(a0, a1); return { id, a: [p[0][0], p[0][1]], b: [p[p.length - 1][0], p[p.length - 1][1]], via: [], km: (a1 - a0) * 111.32, hm: Math.round((a1 - a0) * 111320 * 0.06), g: 0.06, own: 1, n: 2, name: id, pl: WU_RTENC(p) }; };
    WU_RT.lib.climbs.push(mk('tA', 47.70, 47.73), mk('tB', 47.705, 47.725), mk('tC', 47.705, 47.735));
    WU_RTMERGE(); const by = (i) => WU_RT.lib.climbs.filter((c) => c.id === i)[0];
    o.part = /^t[AC]$/.test(by('tB').mg || '') && by(by('tB').mg).n === 4; o.ask = /tA\|tC|tC\|tA/.test(WU_RTST.clean()); o.notC = !by('tC').mg; o.dbg = JSON.stringify([by('tB').mg, by('tA').n, by('tC').n, WU_RTPAIRS().filter((x) => /^t/.test(x[0]) && /^t/.test(x[1]))]);
    { by('tA').sf = 0.3; const q0 = WU_RTFILT([47.6, 13.0, 47.69, 13.1]); o.q0 = JSON.stringify(q0).slice(0, 200); o.bel = q0.g.indexOf('tA') >= 0 && q0.l.indexOf('tA') < 0 && q0.l.indexOf('tC') >= 0 && q0.v.indexOf('tC') < 0; by('tA').sf = 0; const q1 = WU_RTFILT([47.70, 13.2, 47.74, 13.3]); o.vis = q1.v.indexOf('tA') >= 0; }
    { const ids = ['tA', 'tC']; const before = Object.keys(WU_RT.res).length; await WU_RTROUND({ rnd: ids, ty: 'int', reps: 3, on: 2, pw: 95, auto: true, mn: 0 });
      const k = Object.keys(WU_RT.res).filter((x) => WU_RT.res[x].f && WU_RT.res[x].f.rnd).pop(), r = k && WU_RT.res[k];
      o.rnd = !!r && r.R.length >= 1 && r.R[0].k === 'round' && (r.R[0].iv || []).length === 3 && (Object.keys(WU_RT.res).length === before + 1 || !!WU_RT.res['f:draft']);
      o.rndDbg = r ? [r.R.length, r.R[0].k, (r.R[0].iv || []).length, r.R[0].km, r.R[0].s.ges].join('|') : String(WU_RT.err || 'kein Ergebnis');
      const C = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ a: [47.7 + i * 0.02, 13.0], b: [47.705 + i * 0.02, 13.01] })), ord = WU_RSORD(C, [47.69, 13.0], 3);
      o.ord = ord.length === 3 && ord[0].c <= ord[1].c && ord[0].o.length === 7;
      if (k) delete WU_RT.res[k]; }
    { /* Etappe 2: Baukasten und Intervalle ab dem Fuß */
      const idle = async () => { for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 100)); const x = WU_BK(); if (!x.busy && x.key && WU_RT.res[x.key] && JSON.stringify(WU_RT.res[x.key].f.rnd) === JSON.stringify(x.f.rnd) && JSON.stringify(WU_RT.res[x.key].f.ivs) === JSON.stringify(x.f.ivs) && (WU_RT.res[x.key].f.end || '') === (x.f.end || '')) return x; } return WU_BK(); };
      WU_RTV.pm = 'new'; WU_RTV.bkd = null; WU_RTMOD('plan'); WU_BKADD('tA'); let x = await idle(), r = WU_RT.res[x.key];
      o.bk1 = !!r && r.R.length === 1 && r.R[0].k === 'round' && (r.R[0].cs || []).length === 1 && x.on;
      WU_BKADD('tC'); x = await idle(); r = WU_RT.res[x.key]; o.bk2 = x.f.rnd.length === 2 && (r.R[0].cs || []).length === 2 && !!document.querySelector('.bk-i [data-bkdel="tC"]');
      Object.assign(WU_RTV.ivc, { reps: 3, on: 2, lo: 95, hi: 105, pz: 2, end: 'w' }); o.bkiv0 = WU_BKIV('tA'); x = await idle(); r = WU_RT.res[x.key];
      const R = r.R[0], iv = R.iv || [], c = WU_BKPTS(x.key), d = (p, q) => Math.hypot((p[0] - q[0]) * 111320, (p[1] - q[1]) * 74500);
      o.bkiv = iv.length === 3 && iv[0].turn === 1 && iv[1].turn === 1 && iv[2].turn === 0 && iv[1].s > iv[0].e && d(c[iv[0].s], c[iv[1].s]) < 120 && d(c[iv[0].e], c[iv[1].e]) < 40 && (R.ib || []).length === 1 && R.ib[0].n === 3;
      o.bkivDbg = JSON.stringify([iv.map((v) => [v.s, v.e, v.turn, v.cb]), R.ib, c.length, iv.length ? [d(c[iv[0].s], c[iv[1].s]), d(c[iv[0].e], c[iv[1].e])] : 0]);
      WU_RTMOD('prof', 1); WU_RTV.mt = 'prof'; WU_RTV.shh = 2; WU_RTMOD('prof', 1); await new Promise((r) => setTimeout(r, 200)); o.bkprofDbg = [document.body.getAttribute('data-tab'), document.querySelectorAll('.bk-band').length, document.querySelectorAll('.bk-turn').length, !!document.querySelector('.bk-blk')].join('|'); o.bkprof = document.querySelectorAll('.bk-band[data-bkdrop]').length === 2 && !!document.querySelector('.bk-blk') && document.querySelectorAll('.bk-turn').length >= 2;
      { const pc = WU_PFCUR(0.5); o.pfcur = !!pc && pc.cur && pc.map && / km · \d+ m · nach ca\. \d+:\d\d h$/.test(pc.tx || ''); o.pfcurDbg = JSON.stringify(pc); }
      { const rc = document.querySelector('.pfs rect[data-rthl]'); o.strips = !!rc; if (rc) { rc.dispatchEvent(new MouseEvent('click', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); o.strips = !!WU_RTV.hl; WU_RTV.hl = null; } }
      WU_RTV.ivc.on = 40; o.bkshort = WU_BKIV('tC') === false; WU_RTV.ivc.on = 2; { const ok = WU_BKIV('tC'), y = WU_BK(); o.bkmulti = ok !== false && y.f.ivs.length === 2 && y.f.ivs.some((b) => b.c === 'tA') && y.f.ivs.some((b) => b.c === 'tC'); o.bkmultiDbg = JSON.stringify([ok, y.f.ivs]); } { const u1 = WU_UNDO(), y1 = WU_BK(), u2 = WU_UNDO(true), y2 = WU_BK(); o.undo = u1 && y1.f.ivs.length === 1 && u2 && y2.f.ivs.length === 2; o.undoDbg = JSON.stringify([u1, y1.f.ivs.length, u2, y2.f.ivs.length]); } { const e = WU_ETA('f:draft'); o.eta = !!e && e.hi <= e.plan && e.plan <= e.lo && e.plan > 5; o.etaDbg = e ? [e.plan, e.lo, e.hi].map(Math.round).join('/') : 'null'; } { const r0 = WU_BK().f.rnd.slice(); WU_BKMOVE(0, r0.length - 1); const r1 = WU_BK().f.rnd.slice(); WU_BKREV(); const r2 = WU_BK().f.rnd.slice(); WU_UNDO(); WU_UNDO(); const r3 = WU_BK().f.rnd.slice(); o.mv = r0.length >= 2 && r1[r1.length - 1] === r0[0] && r2[0] === r1[r1.length - 1] && JSON.stringify(r3) === JSON.stringify(r0) && !!document.querySelector('[data-bkh]'); o.mvDbg = JSON.stringify([r0, r1, r2, r3]); }
      WU_BKADD('tC'); delete WU_RT.res[x.key]; WU_RTV.pm = 'new'; WU_RTV.bkd = null;
      /* Etappe 3: Zeichnen, schließen/enden, Zurück, Wieder fahren (Punkte), Meine Runden abgleichen */
      const home = WU_RTST.home(), dd = (p, q) => Math.hypot((p[0] - q[0]) * 111320, (p[1] - q[1]) * 74500);
      WU_RTV.mt = 'plan'; WU_RTV.mod.plan = 1; WU_BKDRAW('d'); WU_BKPT(47.80, 13.10); x = await idle(); WU_BKPT(47.82, 13.14); x = await idle(); WU_BKPT(47.84, 13.10); x = await idle(); r = WU_RT.res[x.key];
      let c3 = WU_BKPTS(x.key); o.dr1Dbg = [x.f.dr, x.f.rnd.length, (r.R[0].it || []).length, Math.round(dd(c3[c3.length - 1], [47.84, 13.10])), !!document.querySelector('[data-bkend="c"]'), WU_RTV.mt, WU_RTV.shh].join('|'); o.dr1 = x.f.dr === 1 && x.f.rnd.length === 3 && (r.R[0].it || []).length === 3 && dd(c3[c3.length - 1], [47.84, 13.10]) < 300 && !!document.querySelector('[data-bkend="c"]');
      WU_BKEND('c'); x = await idle(); c3 = WU_BKPTS(x.key); o.dr2 = x.f.end === 'c' && dd(c3[c3.length - 1], home) < 300;
      WU_BKUNDO(); x = await idle(); o.dr3 = !x.f.end && x.f.rnd.length === 3; WU_BKUNDO(); x = await idle(); o.dr4 = x.f.rnd.length === 2;
      o.drDbg = JSON.stringify([x.f, (WU_RT.res[x.key] || {}).R && WU_RT.res[x.key].R[0].it]);
      { const m0 = WU_MR().mr; const sk = WU_SAVE('new', 'Gezeichnet Test'); const mr = WU_MR().mr; o.mr1 = !m0['f:draft'] && !!sk && !!mr[sk] && mr[sk].f.rnd.length === 2 && mr[sk].f.dr === 1 && mr[sk].sv === 1; if (sk) delete WU_RT.res[sk]; }
      WU_RTPM({ pref: { mr: { 'f:fern1': { t: Date.now() + 1000, ti: 'Vom Handy', sv: 1, f: { bk: 1, rnd: ['tA'], ivs: [], auto: false, ty: 'ga', mn: 0 } } } }, hist: {} }); await new Promise((r) => setTimeout(r, 100));
      o.mr2 = !!WU_RT.res['f:fern1'] && WU_RT.res['f:fern1'].pend === 1 && WU_RT.res['f:fern1'].title === 'Vom Handy';
      WU_RTPM({ pref: { mr: { 'f:fern1': { t: Date.now() + 2000, x: 1 } } }, hist: {} }); await new Promise((r) => setTimeout(r, 100)); o.mr3 = !WU_RT.res['f:fern1'];
      { const T = []; for (let i = 0; i <= 200; i++) T.push([47.7 + i * 0.0005, 13.0, 500]); const W = WU_TRKWPS(T); o.wps = W.length >= 3 && W.length <= 6 && W[W.length - 1][0] === T[200][0]; }
      delete WU_RT.res[x.key]; WU_RTV.bkm = 'a'; WU_RTV.pm = 'new'; WU_RTV.bkd = null; }
    { const c = WU_RT.lib.climbs.find((x) => x.id === 'tA'); const loc = [], D = [], T = [], W = [], H = []; let d = 0; for (let la = c.a[0] - 0.004; la <= c.b[0] + 0.004; la += 0.0002) { if (loc.length) d += 22.2; loc.push([la, c.a[1]]); D.push(d); T.push(d / 4); W.push(250); H.push(150); }
      const em = WU_EFMATCH({ location: loc, distance: D, time: T, watts: W, heart_rate: H }, [c]); o.efm = em.length === 1 && em[0].w === 250 && em[0].hr === 150 && Math.abs(em[0].sec - c.km * 1000 / 4) < 30; o.efmDbg = JSON.stringify(em);
      WU_RT.lib.ef = WU_RT.lib.ef || {}; WU_RT.lib.ef.tA = [['2026-09-01', 900, 250, 150, 75, '1'], ['2026-11-20', 840, 262, 148, 74, '2']]; const eh = WU_EFHTML(c); o.efh = /2 Fahrten/.test(eh) && /Bestzeit 14:00/.test(eh) && /schneller/.test(eh); delete WU_RT.lib.ef.tA; }
    { const m = Object.assign(mk('tM', 47.70, 47.73), { id: 'tM', own: 2, name: 'Händisch' }); WU_RT.pref.mcl = (WU_RT.pref.mcl || []).concat([m]); const wy = await WU_WHY('tM'); o.why = !!wy && !wy.run && wy.it.length >= 3 && !!wy.sum; o.whyDbg = JSON.stringify(wy).slice(0, 400); WU_RT.pref.mcl = WU_RT.pref.mcl.filter((c) => c.id !== 'tM'); }
    WU_RT.lib.climbs = WU_RT.lib.climbs.filter((c) => !/^t[ABC]$/.test(c.id));
    const L1 = { v: 3, seen: { a: 1 }, cells: ['x'], climbs: [{ id: 'k1', a: [47.7, 13.2], b: [47.72, 13.2], n: 1, own: 1, name: 'Anstieg 2 km, 6 %' }] }, R1 = { v: 3, seen: { b: 1 }, cells: ['y'], climbs: [{ id: 'k1', a: [47.7, 13.2], b: [47.72, 13.2], n: 3, own: 1, name: 'Gaisberg', nmD: 1, nmS: 'ki' }, { id: 'k2', a: [47.8, 13.1], b: [47.81, 13.1], n: 1, own: 1 }] };
    { const P = WU_RT.pref, cf0 = JSON.stringify(P.cf || {}), m0 = JSON.stringify(P.mcl || []); P.cf = { z1: { f: 1, t: 5 }, z2: { h: 1, t: 50 } }; P.mcl = [{ id: 'm1', t: 5 }, { id: 'm2', t: 5 }];
      const r = WU_RTPM({ pref: { cf: { z1: { f: 0, t: 10 }, z2: { h: 0, t: 20 } }, mcl: [{ id: 'm3', t: 9 }], mdel: { m2: 7 }, ts: 1 }, hist: {} });
      o.pm = r.pref.cf.z1.f === 0 && r.pref.cf.z2.h === 1 && r.pref.mcl.map((c) => c.id).sort().join() === 'm1,m3'; P.cf = JSON.parse(cf0); P.mcl = JSON.parse(m0); }
    WU_RTLM(L1, R1); o.lm = Object.keys(L1.seen).length === 2 && L1.climbs.length === 2 && L1.climbs[0].n === 3 && L1.climbs[0].name === 'Gaisberg';
    return o;
  });
  if (!v64.h2 || v64.bar !== 2 || !v64.back || !v64.part || !v64.ask || !v64.notC || !v64.stash || !v64.lm || !v64.pm || !v64.rnd || !v64.ord || !v64.bel || !v64.vis || !v64.bk1 || !v64.bk2 || !v64.bkmulti || !v64.undo || !v64.mv || !v64.eta || !v64.bkiv0 || !v64.bkiv || !v64.bkprof || !v64.bkshort || !v64.pfcur || !v64.dr1 || !v64.dr2 || !v64.dr3 || !v64.dr4 || !v64.mr1 || !v64.mr2 || !v64.mr3 || !v64.wps || !v64.why || !v64.strips || !v64.efm || !v64.efh) fail('Startort/Zusammenlegen: ' + JSON.stringify(v64)); else console.log('✓ Startort/Zusammenlegen: ' + JSON.stringify(v64));
  if (process.env.BKSHOT) { for (const [w, h, n] of [[1280, 800, 'tab'], [390, 844, 'tel']]) { await pg.setViewportSize({ width: w, height: h });
    await pg.evaluate(async () => { const line = (a0, a1) => { const p = []; for (let la = a0; la <= a1 + 1e-9; la += 0.00045) p.push([la, 13.25, 500 + (la - a0) * 111320 * 0.06]); return p; };
      const mk = (id, a0, a1, nm) => { const p = line(a0, a1); return { id, a: [p[0][0], p[0][1]], b: [p[p.length - 1][0], p[p.length - 1][1]], via: [], km: (a1 - a0) * 111.32, hm: Math.round((a1 - a0) * 111320 * 0.06), g: 0.06, own: 1, n: 2, name: nm, pl: WU_RTENC(p) }; };
      WU_RT.lib.climbs.push(mk('sA', 47.70, 47.73, 'Gaisberg Nord'), mk('sC', 47.74, 47.78, 'Zistelalm'));
      location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300)); WU_RTV.mod = { plan: 1 }; WU_RTV.mt = 'plan'; WU_RTV.shh = 1; WU_RTV.pm = 'new'; WU_RTV.bkd = null; WU_RTR();
      const idle = async () => { for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 100)); const x = WU_BK(); if (!x.busy && x.key && WU_RT.res[x.key] && JSON.stringify(WU_RT.res[x.key].f.ivs) === JSON.stringify(x.f.ivs) && JSON.stringify(WU_RT.res[x.key].f.rnd) === JSON.stringify(x.f.rnd)) return; } };
      WU_BKADD('sA'); await idle(); WU_BKADD('sC'); await idle(); Object.assign(WU_RTV.ivc, { reps: 3, on: 3, lo: 95, hi: 105, pz: 4, end: 'w' }); WU_BKIV('sA'); await idle(); WU_RTV.mod.prof = 1; if (innerWidth < 600) { WU_RTV.mt = 'plan'; WU_RTV.shh = 1; } WU_RTR(); await new Promise((r) => setTimeout(r, 2500)); });
    await pg.screenshot({ path: process.env.BKSHOT + '/bk-' + n + '.png' });
    const shot = async (nm, fn) => { await pg.evaluate(fn); await pg.waitForTimeout(1300); await pg.screenshot({ path: process.env.BKSHOT + '/' + nm + '-' + n + '.png' }); };
    console.log('overlap', n, await pg.evaluate(() => { const els = [...document.querySelectorAll('#rt2 .rt2-side,#rt2 .rt2-pfb,#rt2 .rt2-sh')].map((e) => e.getBoundingClientRect()), m = document.getElementById('rt-amap').getBoundingClientRect(); return els.map((r) => Math.round(Math.max(0, Math.min(r.right, m.right) - Math.max(r.left, m.left)) * Math.max(0, Math.min(r.bottom, m.bottom) - Math.max(r.top, m.top)))).join(','); }));
    await shot('pop', async () => { const el = document.getElementById('rt-amap'), M = el._wmMap, c = WU_RT.lib.climbs.filter((x) => x.id === 'sC')[0]; WU_POP('sC', [(c.a[0] + c.b[0]) / 2, c.a[1]]); });
    await shot('anst', async () => { WU_ST('anst'); WU_RTV.cs = 'sC'; WU_RTV.shh = 2; WU_RTR(); });
    await shot('meine', async () => { WU_ST('meine'); WU_RTV.cs = null; WU_RTR(); });
    if (n === 'tab') { await shot('pfc', async () => { WU_ST('tour'); WU_RTL({ pc: 1, sc: 1 }); WU_RTR(); }); await pg.evaluate(() => { WU_RTL({ pc: 0, sc: 0 }); WU_RTR(); }); }
    if (n === 'tel') { await shot('peek', async () => { WU_ST('tour'); WU_RTV.shh = 0; WU_RTR(); }); await pg.evaluate(() => { WU_RTV.shh = 1; WU_RTR(); }); }
    await pg.evaluate(async () => { const x = WU_BK(); if (x.key) delete WU_RT.res[x.key]; WU_RTV.pm = 'new'; WU_RTV.bkd = null; WU_RTV.mt = 'plan'; WU_RTV.mod = { plan: 1 }; WU_RTV.shh = 1; WU_BKDRAW('d');
      const idle = async () => { for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 100)); const y = WU_BK(); if (!y.busy && y.key && WU_RT.res[y.key] && WU_RT.res[y.key].f.rnd.length === y.f.rnd.length && (WU_RT.res[y.key].f.end || '') === (y.f.end || '')) return; } };
      WU_BKPT(47.80, 13.30); await idle(); WU_BKPT(47.72, 13.25); await idle(); WU_BKADD('sC'); await idle(); WU_BKPT(47.80, 13.20); await idle(); WU_RTR(); await new Promise((r) => setTimeout(r, 2000)); });
    await pg.screenshot({ path: process.env.BKSHOT + '/draw-' + n + '.png' });
    await pg.evaluate(async () => { WU_RTV.mod.anst = 1; WU_RTV.cs = 'sC'; WU_RTR(); await new Promise((r) => setTimeout(r, 1500)); }); await pg.screenshot({ path: process.env.BKSHOT + '/det-' + n + '.png' });
    await pg.evaluate(() => { const x = WU_BK(); if (x.key) delete WU_RT.res[x.key]; WU_RTV.bkm = 'a'; WU_RT.lib.climbs = WU_RT.lib.climbs.filter((c) => !/^s[AC]$/.test(c.id)); }); } }
  { const rd = await pg.evaluate(async () => { const ch = WU_RTCHAINS([{ type: 'way', tags: { ref: 'L108' }, geometry: [{ lat: 47.80, lon: 13.06 }, { lat: 47.81, lon: 13.07 }] }, { type: 'way', tags: { ref: 'L108' }, geometry: [{ lat: 47.82, lon: 13.08 }, { lat: 47.81, lon: 13.07 }] }, { type: 'way', tags: { name: 'X', surface: 'gravel' }, geometry: [{ lat: 47.8, lon: 13.0 }, { lat: 47.82, lon: 13.0 }] }]);
    await WU_RTROADS(); for (let k = 0; k < 40 && !(WU_RT.lib.rq && WU_RT.lib.rq.t.filter((t) => t.done).length > 5); k++) await new Promise((r) => setTimeout(r, 1000));
    const q = WU_RT.lib.rq || { t: [] }; return { ch: ch.length === 1 && ch[0].k === 'L108' && ch[0].p.length === 3, tiles: q.t.length, inner: q.t.filter((t) => t.c === 'all').length, done: q.t.filter((t) => t.done).length }; });
    if (!rd.ch || rd.tiles < 40 || !rd.inner || !rd.done) fail('Straßensuche: ' + JSON.stringify(rd)); else console.log('✓ Straßensuche: ' + JSON.stringify(rd)); }
  { const bc = await pg.evaluate(async () => { const f = (n) => { const x = new Date(); x.setDate(x.getDate() - n); return x.toISOString().slice(0, 10); }; await WU_WT([[f(50), 76, 21], [f(30), 75.4, 20.2], [f(9), 74.8, 19.5]]); const P = WU_BODYC(), r = WU_WKREV(); return [P ? P.length : 0, typeof r.pl === 'number', !!document.querySelector('.bcp') || 'n']; });
    if (!(bc[0] >= 3) || !bc[1]) fail('Körper-Verlauf/Wochenrückblick: ' + JSON.stringify(bc)); else console.log('✓ Körper-Verlauf (' + bc[0] + ' Punkte) und Wochenrückblick'); }
  { const tp = await pg.evaluate(async () => { const d = '2026-11-20'; WU_RTT('47.81000,13.04000', d, [d, 120, 'Rennrad Tempo 120 min', '2×20 min Tempo']); await WU_RTCALC(d); const r = WU_RT.res[d]; return r && r.R ? r.R.map((x) => x.s.ges) : []; });
    if (!tp.length || tp.some((x) => !Number.isFinite(x))) fail('Tempo-Vorschläge Bewertung: ' + JSON.stringify(tp)); else console.log('✓ Tempo-Vorschläge mit gültiger Bewertung: ' + tp.join(', ')); }
  { const sr = await pg.evaluate(() => { const ln = (lo, id) => { const P = []; for (let i = 0; i <= 20; i++) P.push([47.70 + i * 0.001, lo + (id === 'c' && i > 10 ? 0.0008 : 0), 500 + i * 10]); return { id, a: P[0], b: P[20], pl: WU_ENC(P) }; }; const A = ln(13.0, 'a'), B = ln(13.0027, 'b'), C = ln(13.0, 'a2'); return [WU_SAMEROAD(A, B), WU_SAMEROAD(A, C)]; });
    if (sr[0] !== false || sr[1] !== true) fail('Parallele Straßen getrennt: ' + JSON.stringify(sr)); else console.log('✓ Parallele Straßen (200 m) = eigene Anstiege, gleiche Straße = derselbe'); }
  { const ad = await pg.evaluate(async () => { const A = await WU_ADDT([47.80, 13.05], [47.82, 13.08], [47.815, 13.06]); return [!!(A && A.r), A && A.v ? A.v.length : 0]; });
    if (!ad[0] || ad[1] !== 1) fail('Eigener Anstieg mit Wegpunkt: ' + JSON.stringify(ad)); else console.log('✓ Eigener Anstieg mit Wegpunkt'); }
  { const zt = await pg.evaluate(() => [WU_ZWOT('Zwift 60 min locker', 'Statt der 30/30 VO2max heute nur locker.'), WU_ZWOT('Zwift 30/30 VO2max', ''), WU_ZWOT('Zwift VO2max', '5×4 min VO2max'), WU_ZWOT('Zwift GLA 60 min', 'Sweet Spot morgen'), WU_SVNAME(19), WU_SVNAME(9)].join('|'));
    if (zt !== 'ss|iv|iv|ss|Gewichtstraining am Abend|Gewichtstraining am Morgen') fail('Zwift-Workout aus dem Titel: ' + zt); else console.log('✓ Zwift-Workout aus dem Titel: ' + zt); }
  { const nt = await pg.evaluate(() => WU_SRCTEST()); if (!(nt[0] === nt[1] + 1)) fail('Glocke Datenquelle: ' + JSON.stringify(nt)); else console.log('✓ Glocke Datenquelle: ' + JSON.stringify(nt)); }
  /* v62: Anstiege aus der Karte */
  const mp = await pg.evaluate(async () => {
    const c = []; for (let i = 0; i <= 120; i++) { const d = i * 50; c.push([47.7 + d / 111320, 13.2, d < 1000 ? 500 : d < 4000 ? 500 + (d - 1000) * 0.06 : 680]); }
    const f = WU_RTFIND(c, 'a'.repeat(c.length)), g = WU_RTFIND(c, 'g'.repeat(c.length)), tr = WU_RTFIND(c, 'a'.repeat(c.length), 'o'.repeat(60) + 'x'.repeat(61)), tw = WU_RTFIND(c, 'a'.repeat(c.length), 'x'.repeat(c.length));
    await WU_RTMAP(); for (let k = 0; k < 60 && !((WU_RT.lib.mq || {}).st >= 3); k++) { await new Promise((r) => setTimeout(r, 1000)); await WU_RTMAP(); } const q = WU_RT.lib.mq || {};
    const tg = WU_RTOSM('47.84\t13.1\t\tyes\t\t\t900\tTestpass\n47.77\t13.0\tpeak\t\t\t\t1100,5\t\n');
    return { trim: tr.length === 1 && tr[0].km < 2.6, tw: tw.length, tgp: tg.length === 2 && tg[0][2] === 'p' && tg[1][3] === 1101 && tg[1][4] === '', f: f.length, km: f[0] ? Math.round(f[0].km * 10) / 10 : 0, hm: f[0] ? f[0].hm : 0, g: g.length, st: q.st, osm: (q.tg ? -1 : 0), tx: (document.getElementById('rt-mqst') || {}).textContent || '' };
  });
  if (!mp.trim || mp.tw || !mp.tgp || mp.f !== 1 || mp.km < 2.5 || mp.hm < 150 || mp.g !== 0 || mp.st !== 3) fail('Kartensuche: ' + JSON.stringify(mp)); else console.log('✓ Kartensuche: ' + JSON.stringify(mp));
  await open('p:18.11.', 'Routen Intervalle');
  await open('p:21.11.', 'Routen Grundlage');
  await open('rb1', 'Rennblatt Mondsee');
  await open('rb2', 'Rennblatt Ötztaler');
  for (const k of ['leist', 'trn', 'koerp', 'abz', 'einh']) {
    await pg.evaluate((k) => { location.hash = '#analyse'; const b = document.querySelector('#analyse [data-atop="' + k + '"]'); if (b) b.click(); }, k); await pg.waitForTimeout(600);
    await look('Fortschritt „' + k + '“');
  }
  await pg.evaluate(() => { location.hash = '#weg'; }); await pg.waitForTimeout(500);
  await pg.evaluate(() => { const b = document.querySelector('[data-s1p]'); if (b) b.click(); }); await pg.waitForTimeout(600);
  await look('Saison → Phase');
  // Tablet-Dashboard
  await pg.setViewportSize({ width: 1280, height: 800 });
  await pg.evaluate(() => { location.hash = '#dash'; }); await pg.waitForTimeout(1500);
  await look('Tablet-Dashboard');
  if (process.env.ELOGOUT) { const el = await pg.evaluate(() => (window.ELOG || []).map((x) => x.src + ': ' + x.act + ' | ' + (x.msg || ''))); console.log('ELOG ' + el.length + '\n' + el.join('\n')); }
  if (errs.length) for (const e of [...new Set(errs)].slice(0, 5)) fail('Skriptfehler: ' + e.slice(0, 200));
  if (process.env.SHOTS) { await pg.setViewportSize({ width: 390, height: 844 }); for (const [h, f, k] of [['weg', 'saison'], ['saison', 'phasen'], ['analyse', 'f_leist', 'leist'], ['analyse', 'f_trn', 'trn'], ['analyse', 'f_koerp', 'koerp'], ['analyse', 'f_abz', 'abz'], ['einheiten', 'f_einh']]) { await pg.evaluate(([h, k]) => { location.hash = '#' + h; if (k) { const b = document.querySelector('#analyse [data-atop="' + k + '"]'); if (b) b.click(); } }, [h, k]); await pg.waitForTimeout(900); await pg.evaluate(() => window.scrollTo(0, 0)); await pg.screenshot({ path: process.env.SHOTS + '/' + f + '.png' }); } for (const k of ['rb1', 'rb2']) { await pg.setViewportSize({ width: 390, height: 3400 }); await pg.evaluate((k) => window.WU_OPEN(k), k); await pg.waitForTimeout(1000); await pg.evaluate(() => document.querySelectorAll('#sh details').forEach((d) => d.open = true)); await pg.waitForTimeout(300); await pg.screenshot({ path: process.env.SHOTS + '/' + k + '.png' }); await pg.evaluate(() => document.getElementById('shx').click()); } }
  { const lv = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#routen'; await w(800); WU_RTV.tab = null; WU_NEWTOUR(); const cid = (WU_RT.lib.climbs.filter((c) => !c.mg && !c.gp)[0] || {}).id; WU_BKADD(cid); for (let i = 0; i < 40 && !WU_RT.res['f:draft']; i++) await w(250);
      const dirty = [WU_DRAFT().dm.dirty, document.body.getAttribute('data-tab'), !!WU_RT.res['f:draft'], !!document.querySelector('nav a[data-t="heute"]')].join('|'); const a = document.querySelector('nav a[data-t="heute"]') || document.querySelector('a[href="#heute"]'); if (a) a.click(); await w(400);
      const asked = !!(WU_RTV.ask && WU_RTV.ask.nav === 'heute') && document.body.getAttribute('data-tab') === 'routen'; const d = document.querySelector('[data-rtask="drop"]'); if (d) d.click(); await w(800);
      const left = document.body.getAttribute('data-tab') === 'heute'; location.hash = '#routen'; const r = document.querySelector('nav a[data-t="routen"]'); if (r) r.click(); await w(1200);
      return { dirty, asked, left, clean: WU_RTV.pm === 'new' && !WU_DRAFT().dm.dirty && !WU_RTV.hs }; });
    if (!lv.asked || !lv.left || !lv.clean) fail('Routen verlassen/leer starten: ' + JSON.stringify(lv)); else console.log('✓ Routen: Rückfrage beim Verlassen, Neustart leer'); }
  { const st = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#heute'; await w(400); WU_RTV.left = true; WU_RTV.pm = null; WU_RTV.d = null; WU_RTV.tab = null; WU_RTV.dm = { of: null, dirty: 1 }; delete WU_RT.res['f:draft']; location.hash = '#routen'; await w(900); return { pm: WU_RTV.pm, d: WU_RTV.d }; });
    if (st.pm !== 'new' || st.d) fail('Routen-Start mit Tagesplänen nicht leer: ' + JSON.stringify(st)); else console.log('✓ Routen: Start leer trotz Tagesplänen'); }
  { const sh = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#routen'; await w(800); WU_RTV.tab = null; WU_NEWTOUR(); const cid = (WU_RT.lib.climbs.filter((c) => !c.mg && !c.gp)[0] || {}).id; WU_BKADD(cid); for (let i = 0; i < 40 && !WU_RT.res['f:draft']; i++) await w(250);
      const had = !!WU_RT.res['f:draft']; WU_RTV.ask = null; try { history.replaceState(null, '', '#heute'); } catch (e) { } WU_RTV.left = true; location.hash = '#heute'; await w(300); location.hash = '#routen'; await w(900);
      const clean = WU_RTV.pm === 'new' && !WU_RT.res['f:draft']; const b = document.querySelector('[data-rtstash="open"]'); if (b) b.click(); await w(600);
      const back = WU_RTV.pm === 'f' && !!WU_RT.res['f:draft']; const r = { had, clean, banner: !!b, back }; WU_RT.res['f:draft'] && delete WU_RT.res['f:draft']; WU_RTV.dm = { of: null, dirty: 0 }; return r; });
    if (!sh.had || !sh.clean || !sh.banner || !sh.back) fail('Routen: alte Tour beim Start ' + JSON.stringify(sh)); else console.log('✓ Routen: alte Tour weggeräumt, wiederherstellbar'); }
  { const mc = await pg.evaluate(() => { const L = WU_RT.lib.climbs, a = { id: 'cyA', a: [47.9, 13.1], b: [47.91, 13.11], km: 2, hm: 150, n: 3, mg: 'cyB' }, b = { id: 'cyB', a: [47.9, 13.1], b: [47.91, 13.11], km: 2, hm: 150, n: 1, mg: 'cyA' }; L.push(a, b); const t = performance.now(); WU_RTMERGE(); const r = { ms: Math.round(performance.now() - t), a: a.mg || '', b: b.mg || '' }; WU_RT.lib.climbs = L.filter((c) => c !== a && c !== b); return r; });
    if (!(!!mc.a !== !!mc.b)) fail('Zusammenlegen: Kreis nicht aufgelöst ' + JSON.stringify(mc)); else console.log('✓ Zusammenlegen: Kreis A→B→A aufgelöst (' + mc.ms + ' ms)'); }
  { const io = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#plan'; await w(500);
      const days = Array.from(document.querySelectorAll('[data-io]')).map((x) => x.getAttribute('data-io').split('|')[0]); let d = days[0]; if (!d) return { skip: 1 };
      const pm = WU_PMGET(d); const k = Array.from(document.querySelectorAll('[data-k^="p:"]')).map((x) => x.getAttribute('data-open'))[0];
      const lab = (s) => s; let key = null; for (const el of document.querySelectorAll('[data-k^="p:"]')) { WU_OPEN(el.getAttribute('data-k')); await w(200); if (document.querySelector('#shb [data-io]')) { key = el.getAttribute('data-k'); break; } }
      if (!key) return { skip: 2 }; const b0 = document.querySelector('#shb [data-io][aria-pressed="false"]'); const want = b0.getAttribute('data-io'); b0.click(); await w(400);
      const b1 = document.querySelector('#shb [data-io="' + want + '"]'); const r = { ok: !!b1 && b1.getAttribute('aria-pressed') === 'true', open: !document.getElementById('sh').hidden }; const back = document.querySelector('#shb [data-io][aria-pressed="false"]'); if (back) back.click(); await w(300); try { document.getElementById('shx').click(); } catch (e) { } return r; });
    if (io.skip) console.log('– Drinnen/Draußen: kein Tag zum Prüfen (' + io.skip + ')'); else if (!io.ok || !io.open) fail('Drinnen/Draußen-Knopf schaltet im Dialog nicht um ' + JSON.stringify(io)); else console.log('✓ Drinnen/Draußen: Knopf schaltet im offenen Dialog sofort um'); }
  { const sv = await pg.evaluate(() => { const now = Date.now(), D = WU_RTWKDEC;
      const wk = [D(null, 'me', false, now), D({ id: 'me', t: now }, 'me', false, now), D({ id: 'x', t: now, tab: true }, 'me', true, now), D({ id: 'x', t: now, tab: false }, 'me', true, now), D({ id: 'x', t: now, tab: false, fix: true }, 'me', true, now), D({ id: 'x', t: now - 50 * 36e5, tab: true }, 'me', false, now), D({ id: 'x', t: now, tab: false }, 'me', false, now)].map((x) => x ? 1 : 0).join('');
      const L = WU_RT.lib.climbs, n0 = L.length, line = (la0, n, dl) => { const P = []; for (let k = 0; k <= n; k++) P.push([la0 + k * dl, 13.333, 600 + k * 8]); return P; };
      const mk = (P) => ({ a: [P[0][0], P[0][1]], b: [P[P.length - 1][0], P[P.length - 1][1]], km: (P.length - 1) * 0.08, hm: (P.length - 1) * 8, g: 0.1, pl: WU_RTENC(P) });
      const A = mk(line(47.95, 30, 0.00072)), r1 = WU_RTADDMAP(A, 'road', null), r2 = WU_RTADDMAP(mk(line(47.95, 30, 0.00072)), 'road', null), r3 = WU_RTADDMAP(mk(line(47.95 + 5 * 0.00072, 20, 0.00072)), 'road', null);
      const Bg = mk(line(47.95 - 10 * 0.00072, 45, 0.00072)), r4 = WU_RTADDMAP(Bg, 'road', null), merged = A.mg === Bg.id;
      WU_RT.lib.climbs = L.filter((c) => c !== A && c !== Bg); const sum = WU_RTSUM();
      return { wk, r: [r1, r2, r3, r4].join(''), merged, n: WU_RT.lib.climbs.length === n0, sum }; });
    if (sv.wk !== '1101010' || sv.r !== '1001' || !sv.merged || !/^Anstiege: \d+ bekannt · /.test(sv.sum)) fail('Hintergrund vereinfacht: ' + JSON.stringify(sv)); else console.log('✓ Hintergrund: ein Gerät rechnet, keine Doppelten, eine Statuszeile: ' + sv.sum); }
  { const ut = await pg.evaluate(() => { const c = []; for (let i = 0; i <= 50; i++) c.push([47.9, 13.0 + i * 0.0004]); for (let i = 1; i <= 10; i++) c.push([47.9 + i * 0.0003, 13.02]); for (let i = 9; i >= 0; i--) c.push([47.9 + i * 0.0003, 13.02]); for (let i = 51; i <= 90; i++) c.push([47.9, 13.0 + i * 0.0004]);
      const h = []; for (let i = 0; i <= 40; i++) h.push([47.9, 13.0 + i * 0.0004]); for (let i = 40; i >= 0; i--) h.push([47.9003, 13.0 + i * 0.0004]);
      const A = WU_UTURN(c), B = WU_UTURN(c.slice(0, 51).concat(c.slice(71))), H = WU_UTURN(h); return { n: A.length, len: A[0] ? A[0].len : 0, j: A[0] ? Math.round(Math.abs(A[0].j[0] - 47.9) * 111320) : -1, clean: B.length, hair: H.length }; });
    if (ut.n !== 1 || ut.len < 250 || ut.j > 40 || ut.clean || ut.hair) fail('Stichstraße erkennen: ' + JSON.stringify(ut)); else console.log('✓ Stichstraße durch Hilfspunkt erkannt, Abzweigung gefunden: ' + JSON.stringify(ut)); }
  { const rl = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#routen'; await w(600); WU_ST('meine'); WU_RTV.ps = 'fahrten'; const cnt = async (p) => { const s = document.querySelector('[data-rttkp]'); if (!s) return -1; s.value = p; s.dispatchEvent(new Event('change', { bubbles: true })); await w(400); return document.querySelectorAll('.rthl [data-rth]').length; };
      document.querySelector('[data-rtst="meine"]') && document.querySelector('[data-rtst="meine"]').click(); await w(500); const r = { m1: await cnt('m1'), all: await cnt('all') }; await cnt('m3'); return r; });
    if (!(rl.all > rl.m1 && rl.m1 >= 0)) fail('Ausfahrten-Zeitraum wirkt nicht: ' + JSON.stringify(rl)); else console.log('✓ Ausfahrten folgen dem Zeitraum: ' + JSON.stringify(rl)); }
  { const rp = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#routen'; await w(600); WU_ST('meine'); WU_RTV.ps = 'fahrten'; WU_RTV.hs = null; const sel = document.querySelector('[data-rttkp]'); if (sel) { sel.value = 'all'; sel.dispatchEvent(new Event('change', { bubbles: true })); } await w(500);
      const b = document.querySelector('.rthl [data-rth]'); if (!b) return { skip: 1 }; b.click(); let ok = false; for (let i = 0; i < 60 && !ok; i++) { await w(300); ok = !!document.querySelector('.rt2-pfb .pfst .pfs, .rt2-pfw ~ .pfst .pfs'); }
      const tx = (document.querySelector('.rt2-pfb') || document.body).textContent; WU_RTV.hs = null; return { ok, belag: /Belag/.test(tx) }; });
    if (rp.skip) console.log('– Ausfahrt-Profil: keine Ausfahrt'); else if (!rp.ok || !rp.belag) fail('Ausfahrt-Profil ohne Straße/Belag: ' + JSON.stringify(rp)); else console.log('✓ Ausfahrt-Profil zeigt Straße und Belag'); }
  { const nv = await pg.evaluate(() => { const d = (s) => getComputedStyle(document.querySelector(s)).display; return { dash: d('nav a.dnav'), rt: d('nav a.rnav') }; });
    if (nv.dash !== 'none' || nv.rt === 'none') fail('Handy-Leiste: ' + JSON.stringify(nv)); else console.log('✓ Handy: Reiter Routen, kein Dashboard'); }
  { const oq = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#heute'; await w(300); const t = H.iso(new Date()), d0 = new Date(t + 'T12:00:00'); d0.setDate(d0.getDate() - ((d0.getDay() + 6) % 7)); const mo = H.iso(d0); const { PM, PW8, rall } = WU_OPTX();
      if (!PM[t]) return { skip: 'kein Plan heute' }; PW8[mo] = PW8[mo] || {}; const q = PW8[mo]; let hit = false; if (q.acc && q.acc.sessions) q.acc.sessions.forEach((x) => { if (x.date === t) { x.opt = 1; x.cond = 'nur bei grüner Ampel'; hit = true; } }); if (!hit) { window.POPT = window.POPT || {}; POPT[t] = { c: 'nur bei grüner Ampel', w: mo }; }
      rall(); await w(400); const box = document.querySelector('#heute .optb2'); const b = box && box.querySelector('[data-opt$="|skip"]'); if (b) b.click(); await w(400); const r = { box: !!box, dec: (PW8[mo].od || {})[t], txt: (document.querySelector('#heute .optb2') || {}).textContent || '' };
      if (q.od) delete q.od[t]; if (q.acc && q.acc.sessions) q.acc.sessions.forEach((x) => { if (x.date === t) { delete x.opt; delete x.cond; } }); if (window.POPT) delete POPT[t]; rall(); return r; });
    if (oq.skip) console.log('– Optionale Einheit: ' + oq.skip); else if (!oq.box || oq.dec !== 'skip' || oq.txt.indexOf('ausgelassen') < 0) fail('Optionale Einheit: ' + JSON.stringify(oq)); else console.log('✓ Optionale Einheit: auslassen ohne Verpasst-Wertung'); }
  { const hb = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#analyse'; await w(600); const b = document.getElementById('a-hausb'); return { ok: !!b, txt: b ? b.textContent.slice(0, 80) : '', fn: typeof window.WU_HBHTML }; });
    if (process.env.HBSHOT) { await pg.setViewportSize({ width: 800, height: 900 }); await pg.evaluate(() => { [...document.querySelectorAll('#analyse button, #analyse [role=tab], #analyse [role=button]')].filter((b) => b.textContent.trim() === 'Leistung').forEach((b) => b.click()); }); await pg.waitForTimeout(500); await pg.evaluate(() => { const c = document.getElementById('a-haus'); if (c) window.scrollTo(0, c.getBoundingClientRect().top + scrollY - 90); }); await pg.waitForTimeout(400); await pg.screenshot({ path: '/tmp/haus2.png' }); process.exit(0); }
    if (!hb.ok || hb.fn !== 'function' || !hb.txt) fail('Hausberge-Karte fehlt: ' + JSON.stringify(hb)); else console.log('✓ Hausberge: ' + hb.txt); }
  { const tq = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#heute'; await w(400); const h = document.querySelector('#heute'); return { leg: !!h.querySelector('.wbl'), ziel: /Ziel ~\d+ TSS|~\d+ TSS/.test(h.textContent) }; });
    if (!tq.leg || !tq.ziel) fail('Ziel-TSS fehlen: ' + JSON.stringify(tq)); else console.log('✓ Ziel-TSS je Einheit und im Wochenbalken'); }
  { const sq = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const v = WU_VSN([{ date: '2026-11-19', title: 'Zwift Zone 2 mit 4×8 min', desc: '60 min bei 150 bis 165 W, 4×8 min mit 95 U/min', tss: 40, struktur: [{ min: 10, von: 0.5, bis: 0.63 }, { wdh: 4, an_min: 8, an: 0.63, an_kad: 95, ab_min: 3, ab: 0.63 }, { min: 3, von: 0.63, bis: 0.63 }, { min: 3, von: 0.6, bis: 0.45 }] }], '2026-11-16', []);
      const x = v && v[0]; const bad = segCheck(Object.assign({}, x, { desc: '60 min bei 200 bis 210 W' }), 250); let ed = false; for (const k of ['p:19.11.', 'p:18.11.', 'p:21.11.']) { window.WU_OPEN(k); await w(400); if (document.querySelector('#sh .sged')) { ed = true; break; } } const xc = document.getElementById('shx'); if (xc) xc.click();
      return { seg: !!(x && x.seg && x.seg.length === 4), min: x && segMin(x.seg), tss: x && segTss(x.seg), ok: x ? segCheck(x, 250).length : -1, bad: bad.length, ed }; });
    if (!sq.seg || sq.min !== 60 || sq.ok !== 0 || sq.bad < 1 || !sq.ed) fail('Struktur-Einheiten: ' + JSON.stringify(sq)); else console.log('✓ Struktur-Einheiten: ' + JSON.stringify(sq)); }
  { const rh = await pg.evaluate(() => window.WU_RUNHR ? WU_RUNHR() : null);
    if (!rh || !rh.est || !(rh.lt > 150) || !(rh.mx > rh.lt)) fail('Lauf-Pulswerte: ' + JSON.stringify(rh)); else console.log('✓ Lauf-Pulswerte: ' + JSON.stringify(rh)); }
  { const cq = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#heute'; await w(300); const { PM, rall } = WU_OPTX(); const t = H.iso(new Date()); if (!PM[t]) return { skip: 1 };
      const C = WU_CCX(); const old = JSON.stringify(C); const st = document.querySelector('#heute .hses .hcl'); const hm = (st && /(\d{2}:\d{2})/.exec(st.textContent) || [0, '19:00'])[1]; const s0 = +new Date(t + 'T' + hm + ':00');
      C.ts = Date.now(); C.ev = [{ id: 'x1', t: 'Elternabend', s: s0 - 30 * 60000, e: s0 + 45 * 60000 }]; C.ig = {}; rall(); await w(400); const box = document.querySelector('#heute .ccb'); const r = { box: !!box, btn: box ? box.querySelectorAll('button').length : 0, txt: box ? box.textContent.slice(0, 80) : '' };
      const k = WU_KRHINT('Testübung', '8–12', '2099-01-01'); r.kr = k && k.t; C.ev = []; rall(); return r; });
    if (cq.skip) console.log('– Terminkonflikt: kein Plan heute'); else if (!cq.box || cq.btn < 2 || !/Elternabend/.test(cq.txt) || !cq.kr) fail('Terminkonflikt/Kraft: ' + JSON.stringify(cq)); else console.log('✓ Terminkonflikt und Kraft-Fortschritt: ' + JSON.stringify(cq)); }
  { const mq = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const M = WU_MDX(); const r = { miss: M.mdMiss().length, open: M.mdOpen().length };
      window.WU_OPEN('mood'); await w(400); const sh = document.getElementById('sh'); r.chips = sh.querySelectorAll('[data-omm]').length; r.rpe = sh.querySelectorAll('[data-mr]').length; const sv = document.getElementById('md-sv');
      const g = sh.querySelector('.mq[data-q="g"] button[data-v="4"]'); if (g) g.click(); await w(50); r.dis1 = sv && sv.disabled;
      const groups = {}; sh.querySelectorAll('[data-omm]').forEach((b) => { const d = b.getAttribute('data-omm').split('|')[0]; if (!groups[d]) { groups[d] = 1; b.click(); const b2 = b.parentNode.children[1]; b2.click(); } }); await w(50); r.dis2 = sv && sv.disabled;
      const xc = document.getElementById('shx'); if (xc) xc.click(); return r; });
    if (mq.miss && (mq.chips < 9 || !mq.dis1 || mq.dis2)) fail('Morgengefühl-Pflichtgrund: ' + JSON.stringify(mq)); else console.log('✓ Morgengefühl mit Pflichtgrund und offenen Bewertungen: ' + JSON.stringify(mq)); }
  { const pq = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const X = WU_PDX(); const r = {};
      r.det = X.pdIs({ sp: 'Ride', day: '2026-11-18', st: '06:40', km: 55200, sec: 7600, el: 36000, name: 'Morgenausfahrt' }) && !X.pdIs({ sp: 'Ride', day: '2026-11-21', st: '06:40', km: 55200, sec: 7600, name: 'x' }) && !X.pdIs({ sp: 'Ride', day: '2026-11-18', st: '17:40', km: 55200, sec: 7600, name: 'x' });
      r.var = [55, 76, 101].map((k) => X.pdVar({ km: k * 1000 })).join(',');
      r.pr = /Pendeln mit dem Rad/.test(X.pdPrompt('2027-04-05')) && /nicht planen/.test(X.pdPrompt('2026-12-07'));
      const d = X.addD(X.monOf(X.addD(X.tod(), 7)), 1), m = X.monOf(d);
      X.pdApply(d, 'F'); await w(200); r.t1 = X.PM[d] && X.PM[d][2]; X.pdApply(d, 'S2'); await w(200); r.t2 = X.PM[d] && X.PM[d][2];
      const q = X.PW8[m]; r.log = (q.log || []).length; r.hist = (q.hist || []).length; r.st = q.st && q.st[d];
      const h = (q.hist || []).slice(-1)[0]; r.undo = h ? WU_PHUNDO(m, h.ts) : false; await w(200); r.t3 = X.PM[d] && X.PM[d][2]; r.html = /Änderungen/.test(X.phHtml(m)) && /Rückgängig/.test(X.phHtml(m)) || /Änderungen/.test(X.phHtml(m));
      return r; });
    if (!pq.det || pq.var !== 'F,S15,S2' || !pq.pr || !/Feldkirchen/.test(pq.t1) || !/Salzburg hin/.test(pq.t2) || pq.log < 2 || !pq.hist || pq.st !== '06:30' || !pq.undo || pq.t3 !== pq.t1 || !pq.html) fail('Pendeln/Änderungen: ' + JSON.stringify(pq)); else console.log('✓ Pendeln und Änderungen mit Rückgängig: ' + JSON.stringify(pq)); }
  { const sc = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); let b = null; for (const k of ['p:19.11.', 'p:18.11.', 'p:21.11.']) { window.WU_OPEN(k); await w(500); b = document.querySelector('#sh [data-sci]'); if (b) break; } if (!b) return { b: false }; b.click(); await w(100); const bx = document.querySelector('#sh .scibox'); const o = { b: true, open: !!bx && !bx.hidden, q: bx ? bx.querySelectorAll('.sci-q li').length : 0, n: WU_SCI && Object.keys(WU_SCI()).length };
      const v = window.WU_VSN ? WU_VSN([{ date: '2026-11-19', title: 'GLA 60', tss: 40, why: 'Weil locker.' }], '2026-11-16', []) : null; o.why = v && v[0] && v[0].why; return o; });
    if (!sc.b || !sc.open || sc.q < 1 || sc.n < 6 || sc.why !== 'Weil locker.') fail('Warum-Erklärungen fehlen: ' + JSON.stringify(sc)); else console.log('✓ Warum-Erklärungen und Planer-Begründung: ' + JSON.stringify(sc)); }
  { const cs = await pg.evaluate(() => { const p = []; for (let i = 0; i < 60; i++) p.push([47.8 + i * 0.0002, 13.1 + (i % 2 ? 0.003 : 0)]); const S = WU_CHSEGS({ p }); let road = 0; for (let i = 1; i < p.length; i++) { const a = p[i - 1], b = p[i], R = 6371000, t = Math.PI / 180; road += 2 * R * Math.asin(Math.sqrt(Math.sin((b[0] - a[0]) * t / 2) ** 2 + Math.cos(a[0] * t) * Math.cos(b[0] * t) * Math.sin((b[1] - a[1]) * t / 2) ** 2)); }
      let chord = 0; S[0].forEach((q, i) => { if (i) { const a = S[0][i - 1], R = 6371000, t = Math.PI / 180; chord += 2 * R * Math.asin(Math.sqrt(Math.sin((q[0] - a[0]) * t / 2) ** 2 + Math.cos(a[0] * t) * Math.cos(q[0] * t) * Math.sin((q[1] - a[1]) * t / 2) ** 2)); } }); return { L: Math.round(S[0].L), road: Math.round(road), chord: Math.round(chord) }; });
    if (Math.abs(cs.L - cs.road) > 50 || cs.chord > cs.L / 2) fail('Kurvige Straße: Länge entlang der Straße falsch ' + JSON.stringify(cs)); else console.log('✓ Kurvige Bergstraßen: Umweg-Prüfung nutzt Straßenlänge ' + JSON.stringify(cs)); }
  { const rs = await pg.evaluate(() => ({ res: WU_RTRESUME(), off: WU_OFFL('Keine Verbindung (Failed to fetch)'), on: WU_OFFL('HTTP 429') }));
    if (rs.res === false || !rs.off || rs.on) fail('Pause der Anstiegssuche: ' + JSON.stringify(rs)); else console.log('✓ Anstiegssuche: Pause lässt sich sofort beenden, Netzfehler erkannt'); }
  { const sp = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const q = WU_RTRQ(); if (!q) return { skip: 1 }; const keep = window.WU_ROADS, T0 = q.t.length;
      q.t.forEach((t) => { t.done = 1; }); const T = q.t[0]; delete T.done; q.i = 0; delete q.wait; window.WU_ROADS = async () => { throw new Error('Straßenabfrage: unlesbare Antwort'); };
      WU_RTRESUME(); for (let i = 0; i < 80 && !(T.done && q.t.slice(1, 5).every((x) => x.done)); i++) await w(500); window.WU_ROADS = keep;
      const r = { split: q.t.length - T0, sub: q.t.slice(1, 5).filter((x) => x.sub).length, skipped: q.t.filter((x) => x.skip).length, waitOff: !q.wait || q.wait < Date.now() + 70000 }; q.t = q.t.filter((x) => !x.sub); q.t.forEach((t) => { delete t.skip; delete t.nf; }); return r; });
    if (sp.skip) console.log('– Kachel teilen: keine Kacheln'); else if (sp.split !== 4 || sp.sub !== 4 || sp.skipped < 4) fail('Kachel mit Fehlern hält Suche auf: ' + JSON.stringify(sp)); else console.log('✓ Kachel mit Kartenserver-Fehlern wird geteilt und übersprungen: ' + JSON.stringify(sp)); }
  { const er = await pg.evaluate(() => { const l = 'Zwift Zone 2 und Kraft Oberkörper/Brust'; return [WU_ERA({ sp: 'VirtualRide' }, l), WU_ERA({ sp: 'WeightTraining' }, l), WU_ERA({ sp: 'VirtualRide' }, 'Zwift Schwelle 3×12 min')]; });
    if (er[0].p !== 'Zwift Zone 2' || er[0].e.join() !== '2,4' || er[1].e.join() !== '7,8' || !/^Kraft Oberkörper/.test(er[1].p) || er[2].e.join() !== '7,8') fail('Gefühlte Belastung an Rad+Kraft-Tagen: ' + JSON.stringify(er)); else console.log('✓ Rad+Kraft-Tag: jede Einheit mit eigenem Erwartungswert ' + JSON.stringify(er)); }
  { const lp = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); location.hash = '#routen'; await w(1200); let n = 0;
      for (let i = 0; i < 6; i++) { const z = document.querySelector('#rt-amap .leaflet-control-zoom-in, .rt2-map .leaflet-control-zoom-in'); if (z) { z.click(); n++; } await w(60); WU_ST(i % 2 ? 'tour' : 'anst'); await w(40); } await w(1200); WU_ST('tour'); return n; });
    console.log('✓ Karte: Zoomen während Neuaufbau (' + lp + '×), Skriptfehler prüft der Abschluss'); }
  { const zc = await pg.evaluate(() => { const gla = WU_ZWOX(['x', 150, 'Lange Zone 2 Zwift mit Kadenzblöcken', 'Ruhig in Zone 2. 150 min Zone 2 bei 150 bis 175 W. Darin 5×8 min mit 90 bis 100 U/min, dazwischen locker.'], '2026-12-05');
      const vo2 = WU_ZWOX(['x', 70, 'Zwift VO2max 5×4 min', '5×4 min bei 110 %'], '2026-12-08'), loc = WU_ZWOX(['x', 60, 'Zwift Zone 2 locker', '60 min locker'], '2026-12-09');
      const dur = (x) => { let s = 0; x.replace(/<(Warmup|Cooldown|SteadyState) Duration="(\d+)"/g, (m, k, d) => { s += +d; }); x.replace(/<IntervalsT Repeat="(\d+)" OnDuration="(\d+)" OffDuration="(\d+)"/g, (m, r, on, off) => { s += r * (+on + +off); }); return s; };
      return { blk: /<IntervalsT Repeat="5" OnDuration="480" OffDuration="240"[^>]*Cadence="95" CadenceResting="88"/.test(gla), glaDur: dur(gla), desc: /Trittfrequenz: 5×8 min mit 90–100 U\/min/.test(gla), vo2: /OnPower="1\.\d+"[^>]*Cadence="100" CadenceResting="85"/.test(vo2), loc: /<SteadyState [^>]*Cadence="88"/.test(loc) }; });
    if (!zc.blk || zc.glaDur !== 150 * 60 || !zc.desc || !zc.vo2 || !zc.loc) fail('Kadenz in der Zwift-Datei: ' + JSON.stringify(zc)); else console.log('✓ Zwift-Datei mit Ziel-Trittfrequenz (Kadenzblöcke, Intervalle, Grundlage) ' + JSON.stringify(zc)); }
  { const kd = await pg.evaluate(() => [WU_IVAKAD([{ soll_kad: 95, kadenz: 93, dauer_s: 480 }, { soll_kad: 95, kadenz: 80, dauer_s: 480 }, { soll_kad: 88, kadenz: 86, dauer_s: 600 }]), WU_IVAKAD([{ soll_kad: 100, kadenz: 99, dauer_s: 240 }]), WU_IVAKAD([{ kadenz: 90, dauer_s: 240 }])]);
    if (kd[0].im_ziel !== 2 || kd[0].ok !== true || kd[1].ok !== true || kd[2] !== null) fail('Trittfrequenz-Bewertung: ' + JSON.stringify(kd)); else console.log('✓ Trittfrequenz fließt in die Bewertung: ' + JSON.stringify(kd[0])); }
  { const ps = await pg.evaluate(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); const box = document.querySelector('[data-pfd]'); if (!box) return { skip: 1 }; const segs = box.querySelectorAll('[data-pfi]'); const g = segs[Math.min(2, segs.length - 1)]; g.click(); await w(200);
      const inf = box.nextElementSibling, tx = inf && inf.classList.contains('hprof-i') ? inf.textContent : ''; const open = !!document.getElementById('sh') && !document.getElementById('sh').hidden; g.click(); await w(100); const gone = !(box.nextElementSibling && box.nextElementSibling.classList.contains('hprof-i')); return { tx, gone, n: segs.length }; });
    if (ps.skip) console.log('– Zeitstrahl: keine Zwift-Einheit sichtbar'); else if (!/% FTP/.test(ps.tx) || !/Kadenz/.test(ps.tx) || !/Puls/.test(ps.tx) || !ps.gone) fail('Zeitstrahl-Abschnitt: ' + JSON.stringify(ps)); else console.log('✓ Zeitstrahl: Abschnitt antippen zeigt Details: ' + ps.tx.slice(0, 120)); }
  { const pi = await pg.evaluate(() => { const p = ['x', 60, 'Zwift Sweet Spot 3×12 min', '3×12 min bei 90 %'], d = '2026-11-20', S = WU_ZWSEGS(p, d), ftp = WU_FTP ? WU_FTP() : 250;
      const bl = S.map((q, i) => ({ dauer_s: q[0], watt: Math.round(q[1] * ftp * (i === 3 ? 0.85 : 1)), kadenz: q[2] ? q[2] + (i === 5 ? 14 : 1) : 85, hf: 130 }));
      window.ACT.push({ id: 'tz1', day: d, sp: 'VirtualRide', sec: 3600, np: 200, name: 'Zwift' }); WU_IVASET('tz1', { quelle: 'Zwift-Plan', bl });
      const I = WU_PROFIST(p, d); window.ACT.splice(window.ACT.findIndex((a) => a.id === 'tz1'), 1); WU_IVASET('tz1', null);
      const x = WU_ZWTXT('<workout><SteadyState Duration="3000" Power="0.65" Cadence="88"/><IntervalsT Repeat="3" OnDuration="720" OffDuration="240" OnPower="0.9" OffPower="0.55" Cadence="90" CadenceResting="85"/></workout>');
      return { n: I.length, segs: S.length, st: I.map((q) => q && q.st).join(','), ev: (x.match(/<textevent /g) || []).length, puls: /Puls bis ca\. \d+/.test(x), closed: /<\/IntervalsT>/.test(x) && /<\/SteadyState>/.test(x) }; });
    if (pi.n !== pi.segs || !/ba/.test(pi.st) || !/ok/.test(pi.st) || !pi.puls || !pi.closed || pi.ev < 5) fail('Soll/Ist im Zeitstrahl bzw. Zwift-Texte: ' + JSON.stringify(pi)); else console.log('✓ Zeitstrahl Soll/Ist + Zwift-Texte mit Puls: ' + JSON.stringify(pi)); }
  { const ca = await pg.evaluate(() => ['Plan die nächste Woche neu', 'Kannst du meinen Wochenplan anpassen?', 'Was hältst du von einem Alternativplan fürs Wochenende: Samstag Lauf', 'Wie war meine letzte Einheit?'].map((x) => WU_COPLANASK(x) ? 1 : 0).join(''));
    if (ca !== '1100') fail('Wochenplan nur auf ausdrückliche Anweisung: ' + ca); else console.log('✓ Coach: Wochenplan nur auf ausdrückliche Anweisung'); }
  if (process.env.SLPSHOT) {
    await pg.setViewportSize({ width: 412, height: 915 }); await pg.emulateMedia({ colorScheme: 'dark' }); await pg.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await pg.evaluate(async () => { const t = new Date(); t.setHours(0, 41, 0, 0); const P = [[0,14,2],[14,22,3],[36,9,2],[45,18,3],[63,21,2],[84,12,1],[96,4,0],[100,26,2],[126,15,3],[141,23,2],[164,16,1],[180,14,0],[194,27,2],[221,9,3],[230,24,2],[254,18,1],[272,5,0],[277,31,2],[308,22,1],[330,13,2],[343,0,2]].filter((x) => x[1] > 0);
      const hr = []; for (let m = 0; m < 343; m += 5) hr.push([m, Math.round(58 - 6 * Math.sin(Math.min(1, m / 120) * 1.4) + (m > 170 && m < 200 ? 9 : 0) + (m > 300 ? 4 : 0) + (m % 15 === 0 ? 1 : 0))]);
      const d = t.toISOString().slice(0, 10), loc = t.getFullYear() + '-' + ('0' + (t.getMonth() + 1)).slice(-2) + '-' + ('0' + t.getDate()).slice(-2);
      await WU_REC([{ d: loc, sl: 343, deep: 75, rem: 89, light: 179, awake: 23, st: true, rhr: 62, hrv: 35, s0: t.getTime(), seg: P, hr }]); location.hash = '#heute'; });
    await pg.waitForTimeout(2500);
    await pg.evaluate(() => { const w0 = [...document.querySelectorAll('button,a,[role=button]')].filter((x) => /Warum\?/.test(x.textContent))[0]; if (w0) w0.click(); }); await pg.waitForTimeout(800);
    await pg.evaluate(() => { const b = [...document.querySelectorAll('[data-whyi]')][0]; if (b) b.click(); const w = document.querySelector('.why'); if (w) w.scrollIntoView(); window.scrollBy(0, -90); });
    await pg.waitForTimeout(600); await pg.screenshot({ path: process.env.SLPSHOT + '/schlaf.png' });
    await pg.evaluate(() => { const b = [...document.querySelectorAll('[data-whyi]')]; b.forEach((x, i) => { if (i) x.click(); }); });
    await pg.waitForTimeout(400); await pg.evaluate(() => { const w = document.querySelectorAll('.whyxw:not([hidden])'); if (w[1]) w[1].scrollIntoView({ block: 'center' }); });
    await pg.waitForTimeout(400); await pg.screenshot({ path: process.env.SLPSHOT + '/belastung.png' });
  }
  if (process.env.QSHOT) {
    await pg.setViewportSize({ width: 390, height: 844 });
    await pg.evaluate(() => { location.hash = '#analyse'; }); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { const b = document.querySelector('[data-atop="koerp"]'); if (b) b.click(); }); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { const e = document.querySelector('.bcp'); if (e) e.scrollIntoView(); }); await pg.waitForTimeout(400);
    await pg.screenshot({ path: process.env.QSHOT + '/koerp.png' });
    await pg.evaluate(() => { location.hash = '#plan'; }); await pg.waitForTimeout(1500);
    await pg.screenshot({ path: process.env.QSHOT + '/woche.png' });
    await pg.evaluate(() => { document.querySelectorAll('.wu-tmpk').forEach((x) => x.remove()); const s = document.createElement('span'); s.className = 'wu-tmpk'; s.setAttribute('data-k', 'p:' + (() => { const d = new Date('2026-11-21T12:00:00'); return ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][d.getDay()] + ' ' + d.getDate() + '.' + (d.getMonth() + 1) + '.'; })()); document.body.appendChild(s); s.click(); }); await pg.waitForTimeout(1500);
    await pg.screenshot({ path: process.env.QSHOT + '/tag.png' });
  }
  if (process.env.SWEEP) { const OUT = process.env.SWEEP, cerr = []; pg.on('console', (m) => { if (m.type() === 'error') cerr.push(m.text().slice(0, 200)); });
    const audit = () => pg.evaluate(() => { const W = innerWidth, H = innerHeight, vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < H * 3; }, nm = (e) => (e.id ? '#' + e.id : '') + '.' + String(e.className && e.className.baseVal != null ? e.className.baseVal : e.className || '').split(' ').filter(Boolean).slice(0, 2).join('.') + ' "' + (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30) + '"';
      const inScroll = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) || p.classList.contains('leaflet-container')) return true; } return false; };
      const all = [...document.querySelectorAll('body *')].filter((e) => !e.closest('.leaflet-container,svg,script,style,[hidden]') && vis(e));
      const over = all.filter((e) => { const r = e.getBoundingClientRect(); return (r.right > W + 2 || r.left < -2) && !inScroll(e); }).slice(0, 8).map(nm);
      const clip = all.filter((e) => { if (e.children.length) return false; const s = getComputedStyle(e); return e.scrollWidth > e.clientWidth + 2 && s.overflow !== 'visible' && s.textOverflow !== 'ellipsis' && !/(auto|scroll)/.test(s.overflowX) && (e.textContent || '').trim().length > 2; }).slice(0, 8).map(nm);
      const taps = all.filter((e) => e.matches('button,a[href],[role=button],select,input:not([type=hidden])') && !e.closest('.leaflet-container')).filter((e) => { const r = e.getBoundingClientRect(); return r.width < 28 || r.height < 28; }).slice(0, 10).map((e) => { const r = e.getBoundingClientRect(); return nm(e) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); });
      const fl = all.filter((e) => { const s = getComputedStyle(e); return (s.position === 'absolute' || s.position === 'fixed') && e.closest('#rt2') && e.parentElement && (e.parentElement.id === 'rt2' || e.parentElement.classList.contains('rt2-map')) && !e.classList.contains('rt2-map') && !e.classList.contains('rt2-dlg'); });
      const ovl = []; for (let i = 0; i < fl.length; i++) for (let j = i + 1; j < fl.length; j++) { const a = fl[i].getBoundingClientRect(), b = fl[j].getBoundingClientRect(), ix = Math.min(a.right, b.right) - Math.max(a.left, b.left), iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (ix > 6 && iy > 6) ovl.push(nm(fl[i]) + ' ⟷ ' + nm(fl[j])); }
      const txt = document.body.innerText, badt = (txt.match(/[^\n]{0,30}(\bNaN\b|\bundefined\b|\[object Object\]|Infinity|null km|null min)[^\n]{0,30}/g) || []).slice(0, 5);
      return { over, clip, taps, ovl: ovl.slice(0, 8), badt }; });
    const rep = []; const shot = async (n) => { await pg.screenshot({ path: OUT + '/' + n + '.png', fullPage: !/routen/.test(n) }); const a = await audit(); rep.push({ n, ...a }); };
    for (const [vn, w, h] of [['tel', 390, 844], ['tab', 1280, 800], ['surf', 1368, 912]]) for (const th of ['light', 'dark']) {
      await pg.setViewportSize({ width: w, height: h }); await pg.emulateMedia({ colorScheme: th }); await pg.evaluate((t) => document.documentElement.setAttribute('data-theme', t), th);
      for (const sec of ['dash', 'heute', 'plan', 'weg', 'saison', 'einheiten', 'analyse']) { await pg.keyboard.press('Escape'); await pg.evaluate((s) => { location.hash = '#' + s; }, sec); await pg.waitForTimeout(1300); await shot(vn + '-' + th + '-' + sec); }
      /* Routen: Module einzeln und zusammen */
      for (const [nm2, mods, ps, mt] of [['leer', {}, 'neu', 'plan'], ['planen', { plan: 1 }, 'neu', 'plan'], ['touren', { plan: 1 }, 'touren', 'plan'], ['fahrten', { plan: 1 }, 'fahrten', 'plan'], ['anst', { anst: 1 }, 'neu', 'anst'], ['alle', { plan: 1, prof: 1, anst: 1, cmp: 1 }, 'neu', 'prof']]) {
        await pg.evaluate(async ([mods, ps, mt]) => { location.hash = '#routen'; await new Promise((r) => setTimeout(r, 300)); WU_RTV.mod = Object.assign({}, mods); WU_RTV.ps = ps; WU_RTV.mt = mt; WU_RTV.tab = mt; WU_RTV.shh = Object.keys(mods).length ? 1 : 0; WU_RTV.layO = 0; WU_RTR(); await new Promise((r) => setTimeout(r, 1800)); }, [mods, ps, mt]); await shot(vn + '-' + th + '-routen-' + nm2); }
      await pg.evaluate(async () => { WU_RTV.layO = 1; WU_RTR(); await new Promise((r) => setTimeout(r, 600)); }); await shot(vn + '-' + th + '-routen-ebenen'); await pg.evaluate(() => { WU_RTV.layO = 0; });
      if (th === 'light') for (const k of ['menu', 'src', 'cfg', 'ftp', 'wt', 'mood', 'i:rdy', 'i:zones', 'i:goals', 'coach', 'io']) { await pg.evaluate((k) => { document.querySelectorAll('.wu-tmpk').forEach((x) => x.remove()); const s = document.createElement('span'); s.className = 'wu-tmpk'; s.setAttribute('data-k', k); document.body.appendChild(s); s.click(); }, k); await pg.waitForTimeout(1000); await shot(vn + '-in-' + k.replace(':', '_')); await pg.keyboard.press('Escape'); await pg.waitForTimeout(300); }
    }
    fs.writeFileSync(OUT + '/report.json', JSON.stringify({ rep, cerr: [...new Set(cerr)].slice(0, 30), errs: [...new Set(errs)].slice(0, 30) }, null, 1)); console.log('SWEEP fertig: ' + rep.length + ' Ansichten');
  }
  await pg.route('https://wd.test/block', async (r) => { await new Promise((ok) => setTimeout(ok, 6500)); await r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'x' }); });
  { await pg.evaluate(() => { setTimeout(() => { WU_WDSET('Routen: Kartensuche'); window.__wdStop = 1; const x = new XMLHttpRequest(); x.open('GET', 'https://wd.test/block', false); try { x.send(); } catch (e) { } location.reload(); }, 50); });
    await pg.waitForTimeout(9000);
    const wd = await Promise.race([new Promise((r) => setTimeout(() => r({ to: 1 }), 15000)), pg.evaluate(() => ({ h: WU_WD().hang, sk: WU_WDSKIP('Routen: Kartensuche'), other: WU_WDSKIP('Routen: Belag') }))]);
    if (!wd.h || wd.h.c !== 'Routen: Kartensuche' || !wd.sk || wd.other) fail('Wächter: Hänger nicht erkannt ' + JSON.stringify(wd)); else console.log('✓ Wächter: Hänger erkannt, Arbeit pausiert'); }
  await b.close();
}

setTimeout(() => { console.log('✗ Selbsttest: Zeitüberschreitung (25 min)'); process.exit(1); }, 25 * 60000).unref();
staticCheck(SRC);
await runtimeCheck();
if (fails.length) { console.log('\nSelbsttest fehlgeschlagen: ' + fails.length + ' Problem(e)'); process.exit(1); }
console.log('\nSelbsttest bestanden');
