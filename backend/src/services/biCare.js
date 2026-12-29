// Chăm sóc điểm bán: viếng thăm + hình trưng bày (BI) và cuộc gọi (CRM).
// BI ghi viếng thăm theo TỪNG CỬA HÀNG (mã DMS, HCM...), còn đơn hàng theo MÃ XUẤT HÓA ĐƠN (CES...).
//   - Cửa hàng tự xuất hóa đơn: dm_diem ban_DMS[CES_id] nối thẳng với bi_stores.
//   - Hệ thống mua tập trung (WinMart, Circle K...): chỉ nối được theo tên hệ thống.
// Đếm số LẦN ghé (cửa hàng × ngày), không dùng số phút: nhiều lượt quên check-out nên số phút không tin được.

const crypto = require('crypto');
const { executeDax } = require('./powerbi');
const biSales = require('./biSales');
const biLoop = require('./biLoop');
const { replaceStmts, metaStmt, addYm, isYm, nowYm, bad } = require('./biReports');

const MONTHS = 12;
const CALL_DAYS = 30;
const OFFICE = /^VP /i;            // văn phòng công ty, không phải điểm bán
const UNKNOWN = '(chưa rõ hệ thống)';
const DAY = 86_400_000;
const num = (v) => Number(v) || 0;
const day10 = (v) => String(v || '').slice(0, 10);
const txt = (v) => { const s = String(v ?? '').trim(); return !s || /^(0|null|trống)$/i.test(s) ? null : s; };
const up = (v) => String(v || '').trim().toUpperCase();
const vnToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const back = (day, n) => new Date(Date.parse(day) - n * DAY).toISOString().slice(0, 10);

let ensured = null;
function ensureTables(db) {
  if (ensured) return ensured;
  ensured = (async () => {
    await biLoop.ensureTables(db);
    await require('./biReports').ensureTables(db);
    await db.run('CREATE TABLE IF NOT EXISTS bi_shops (shop TEXT PRIMARY KEY, name TEXT, chain TEXT, store_code TEXT, rep TEXT)');
    await db.run('CREATE TABLE IF NOT EXISTS bi_visits (shop TEXT NOT NULL, day DATE NOT NULL, rep TEXT NOT NULL DEFAULT \'\', PRIMARY KEY (shop, day, rep)) WITHOUT ROWID');
    await db.run('CREATE TABLE IF NOT EXISTS bi_visit_plan (shop TEXT NOT NULL, ym TEXT NOT NULL, rep TEXT, freq INTEGER DEFAULT 0, PRIMARY KEY (shop, ym)) WITHOUT ROWID');
    await db.run('CREATE TABLE IF NOT EXISTS bi_shop_photos (shop TEXT NOT NULL, day DATE NOT NULL, rep TEXT NOT NULL DEFAULT \'\', n INTEGER DEFAULT 0, urls TEXT, PRIMARY KEY (shop, day, rep)) WITHOUT ROWID');
  })().catch(e => { ensured = null; throw e; });
  return ensured;
}

// ───────────────────────────── đồng bộ từ BI ─────────────────────────────

async function sync(db) {
  await ensureTables(db);
  const V = "'Bao cao vieng tham'", M = "'dm_diem ban_DMS'", P = "'KPI_Diemban_Vtham'", I = "'rawdata_hinhanh_POSM'";
  const first = `${addYm(nowYm(), 1 - MONTHS)}-01`, [y, m] = first.split('-').map(Number), lit = `DATE(${y},${m},1)`;
  const q = async (what, dax, optional) => {
    let rows;
    try { rows = await executeDax(`EVALUATE ${dax}`); } catch (e) { if (optional) return null; throw new Error(`${what}: ${e.message}`); }
    if (rows.length >= 99_000) throw new Error(`${what} vượt giới hạn 100.000 dòng của Power BI`);
    if (!rows.length && !optional) throw new Error(`${what}: BI không trả về dòng nào`);
    return rows;
  };
  const [map, vis, img, plan, alias, stores] = await Promise.all([
    q('danh mục điểm bán DMS', `SELECTCOLUMNS(${M}, "m", ${M}[Mã Khách Hàng], "ten", ${M}[Tên Khách Hàng], "h", ${M}[Hệ thống], "c", ${M}[CES_id], "s", ${M}[Sale_tb])`),
    q('viếng thăm', `SELECTCOLUMNS(FILTER(${V}, ${V}[Ngày viếng thăm] >= ${lit}), "m", ${V}[Ma khach hang], "ten", ${V}[Tên Khách Hàng], "h", ${V}[Hệ thống], "d", ${V}[Ngày viếng thăm], "s", ${V}[Esale_code], "ee", ${V}[EE_code])`),
    q('hình trưng bày', `SELECTCOLUMNS(FILTER(${I}, ${I}[Ngày Trưng Bày] >= ${lit}), "m", ${I}[Mã Khách Hàng], "ten", ${I}[Tên Khách Hàng], "h", ${I}[Khách Hàng], "d", ${I}[Ngày Trưng Bày], "s", ${I}[Mã Nhân Viên], "u", ${I}[Value])`),
    q('kế hoạch viếng thăm', `SELECTCOLUMNS(${P}, "m", ${P}[Mã Khách Hàng], "f", ${P}[No. Tần Suất], "th", ${P}[Tháng TH], "s", ${P}[Mã NV])`, true),
    db.all('SELECT code, ee FROM bi_reps'), db.all('SELECT DISTINCT chain FROM bi_stores WHERE chain IS NOT NULL'),
  ]);
  const codes = new Set(alias.map(r => r.code)), byEe = new Map(alias.filter(r => r.ee).map(r => [r.ee, r.code]));
  const rep = (s, ee) => { const c = txt(s); return (codes.has(c) ? c : byEe.get(txt(ee)) || byEe.get(c)) || c || ''; };
  const canon = new Map(stores.map(s => [up(s.chain), s.chain])), chainOf = (h) => canon.get(up(h)) || up(h) || null;

  const visits = new Map(), photos = new Map(), plans = new Map(), used = new Map();
  const use = (r) => { const code = txt(r['[m]']); if (!code || OFFICE.test(r['[h]'] || '')) return null; if (!used.has(code)) used.set(code, r); return code; };
  for (const r of vis) { const c = use(r), d = day10(r['[d]']); if (!c || !d) continue; const s = rep(r['[s]'], r['[ee]']); visits.set(`${c}|${d}|${s}`, [c, d, s]); }
  for (const r of img) {
    const u = String(r['[u]'] || '').trim(), c = use(r), d = day10(r['[d]']); if (!c || !d || !/^https:\/\/[^\s"'<>]+$/i.test(u)) continue;
    const s = rep(r['[s]']), k = `${c}|${d}|${s}`; if (!photos.has(k)) photos.set(k, [c, d, s, new Set()]); photos.get(k)[3].add(u);
  }
  for (const r of plan || []) { const c = txt(r['[m]']), ym = day10(r['[th]']).slice(0, 7), f = num(r['[f]']); if (!c || !isYm(ym) || !(f > 0)) continue; if (!used.has(c)) used.set(c, r); plans.set(`${c}|${ym}`, [c, ym, rep(r['[s]']) || null, f]); }
  const dms = new Map(map.map(r => [r['[m]'], r])), shops = [];
  for (const [c, r] of used) { const g = dms.get(c) || {}, h = g['[h]'] || r['[h]']; if (OFFICE.test(h || '')) continue; shops.push([c, txt(g['[ten]']) || txt(r['[ten]']) || c, chainOf(h), txt(g['[c]']), rep(g['[s]']) || null]); }

  // thay cả bảng trong một giao dịch, chỉ khi nội dung đổi; BI trả về ít hẳn so với lần trước thì giữ số cũ
  const old = new Map((await db.all("SELECT k, v FROM bi_report_meta WHERE k LIKE 'c:%'")).map(r => [r.k, r.v]));
  const parts = [['bi_shops', ['shop', 'name', 'chain', 'store_code', 'rep'], shops], ['bi_visits', ['shop', 'day', 'rep'], [...visits.values()]],
    ['bi_shop_photos', ['shop', 'day', 'rep', 'n', 'urls'], [...photos.values()].map(p => [p[0], p[1], p[2], p[3].size, JSON.stringify([...p[3]])])],
    ...(plans.size ? [['bi_visit_plan', ['shop', 'ym', 'rep', 'freq'], [...plans.values()]]] : [])];
  for (const [t, , rows] of parts) { const n = (await db.get(`SELECT COUNT(*) AS n FROM ${t}`)).n; if (n > 200 && rows.length < n / 2) throw new Error(`BI chỉ trả về ${rows.length} dòng cho ${t}, lần trước có ${n}`); }
  const stmts = [];
  for (const [t, cols, rows] of parts) {
    rows.sort((a, b) => (`${a[0]}|${a[1]}|${a[2]}` < `${b[0]}|${b[1]}|${b[2]}` ? -1 : 1));
    const hash = crypto.createHash('sha1').update(JSON.stringify(rows)).digest('hex');
    if (old.get(`c:${t}`) !== hash) stmts.push(...replaceStmts(t, cols, rows, [`DELETE FROM ${t}`, []]), metaStmt(`c:${t}`, hash));
  }
  if (stmts.length) await db.batch(stmts, { repeatable: true });
  return { shops: shops.length, visits: visits.size, photo_days: photos.size, plan_missing: !plans.size };
}

// ───────────────────────────── đọc ─────────────────────────────

/** Tất cả dữ liệu nền: cửa hàng, điểm bán, hệ thống nào mua tập trung. */
async function base(db) {
  await ensureTables(db);
  const stores = new Map((await db.all('SELECT store_code, store_name, chain, owner_rep, closed_id FROM bi_stores')).map(s => [s.store_code, s]));
  const shops = new Map((await db.all('SELECT * FROM bi_shops')).map(s => [s.shop, { ...s, store: stores.get(s.store_code) || null }]));
  const nStores = new Map(), loose = new Map();
  for (const s of stores.values()) nStores.set(s.chain, (nStores.get(s.chain) || 0) + 1);
  for (const s of shops.values()) if (!s.store) loose.set(s.chain, (loose.get(s.chain) || 0) + 1);
  // cửa hàng chưa có mã xuất hóa đơn nhiều hơn số điểm trong CRM = hệ thống mua tập trung
  const central = new Set([...loose].filter(([c, n]) => nStores.has(c) && n > nStores.get(c)).map(([c]) => c));
  const as_of = (await db.get('SELECT MAX(day) AS d FROM bi_visits')).d || null, photo_as_of = (await db.get('SELECT MAX(day) AS d FROM bi_shop_photos')).d || null;
  return { stores, shops, central, as_of, photo_as_of, reps: await biSales.repsMap(db) };
}
/** Sale được xem cửa hàng: mình đi trưng bày, mình phụ trách điểm bán, hoặc cửa hàng chưa nối thuộc hệ thống mình có phụ trách. */
function shopScope(b, rep) {
  if (!rep) return () => true;
  if (rep === '__none') return (s) => !s.rep && !(s.store && s.store.owner_rep);
  const chains = new Set([...b.stores.values()].filter(s => s.owner_rep === rep).map(s => s.chain));
  return (s) => s.rep === rep || (s.store ? s.store.owner_rep === rep : chains.has(s.chain));
}

/**
 * Cuộc gọi ghi trong CRM từ một ngày: kết quả gọi nhắc đơn (theo điểm bán) + trang Cuộc gọi (theo khách, nối ra hệ thống).
 * Trang Cuộc gọi chỉ tính hình thức "Gọi điện", không tính nhắn Zalo, email, gặp trực tiếp.
 */
async function calls(db, from, to = '9999-12-31') {
  const biSync = require('./biSync'), reps = await biSales.repsMap(db), known = await biSync.knownChannels();
  const users = new Map((await db.all('SELECT user_id, full_name, bi_rep FROM users')).map(u => [u.user_id, { name: u.full_name, rep: u.bi_rep && reps.has(u.bi_rep) ? u.bi_rep : biSales.matchRepByName(reps, u.full_name) }]));
  const who = (id) => users.get(id) || { name: null, rep: null };
  const a = (await db.all('SELECT c.day, c.user_id, c.result, c.store_code, s.chain FROM bi_store_calls c LEFT JOIN bi_stores s ON s.store_code = c.store_code WHERE c.day >= ? AND c.day <= ?', [from, to]))
    .map(r => ({ day: day10(r.day), user_id: r.user_id, ...who(r.user_id), store_code: r.store_code, chains: r.chain ? [r.chain] : [], ok: r.result !== 'khong_nghe', result: biLoop.RESULTS[r.result] || r.result }));
  const c = (await db.all("SELECT l.call_date AS day, l.sale_id AS user_id, l.call_result, k.chain_system, k.bi_channel FROM call_logs l JOIN customers k ON k.customer_id = l.customer_id WHERE l.call_date >= ? AND l.call_date <= ? AND COALESCE(l.call_method, 'Gọi điện') = 'Gọi điện'", [from, to]))
    .map(r => ({ day: day10(r.day), user_id: r.user_id, ...who(r.user_id), store_code: null, chains: biSync.resolveChannels(r, known).channels, ok: !['Không nghe', 'Máy bận'].includes(r.call_result), result: r.call_result }));
  return [...a, ...c];
}
const callSum = (l) => ({ n: l.length, ok: l.filter(x => x.ok).length });

/** Lần ghé, kế hoạch, ảnh của mỗi cửa hàng trong tháng. */
async function monthFacts(db, ym) {
  const a = [`${ym}-01`, `${addYm(ym, 1)}-01`];
  const [visits, photos, plan] = await Promise.all([
    db.all(`SELECT shop, day, rep FROM bi_visits WHERE day >= ? AND day < ?`, a), db.all('SELECT shop, day, rep, n FROM bi_shop_photos WHERE day >= ? AND day < ?', a),
    db.all('SELECT shop, rep, freq FROM bi_visit_plan WHERE ym = ?', [ym]),
  ]);
  return { visits, photos, plan };
}

/**
 * Báo cáo chăm sóc theo người thực hiện / hệ thống / cửa hàng.
 * Lọc một sale = cửa hàng sale đó phụ trách (dù ai ghé) + những lượt chính sale đó đi: người phụ trách bán hàng và người đi trưng bày thường là hai người.
 */
async function report(db, { rep, chain, month, group }) {
  const b = await base(db);
  if (!b.as_of) return { empty: true, rows: [], months: [] };
  const top = b.as_of.slice(0, 7) > nowYm() ? nowYm() : b.as_of.slice(0, 7), months = Array.from({ length: MONTHS }, (_, i) => addYm(top, -i));
  if (month && !isYm(month)) throw bad('Tháng không hợp lệ');
  const ym = months.includes(month) ? month : top, g = ['rep', 'chain', 'shop'].includes(group) ? group : 'rep';
  const one = rep && rep !== '__none' ? rep : null, allowed = shopScope(b, rep);
  const f = await monthFacts(db, ym), ok = (code, by) => { const s = b.shops.get(code); return s && (!chain || s.chain === chain) && (allowed(s) || (one && by === one)); };
  const visits = f.visits.filter(v => ok(v.shop, v.rep)), photos = f.photos.filter(v => ok(v.shop, v.rep)), plan = f.plan.filter(v => ok(v.shop, v.rep));
  const phone = (await calls(db, `${ym}-01`, `${ym}-31`)).filter(c => (!rep || (one ? c.rep === one || b.stores.get(c.store_code)?.owner_rep === one : !c.rep)) && (!chain || c.chains.includes(chain)));
  const by = new Map();
  const row = (key, name, extra) => { if (!by.has(key)) by.set(key, { key, name, ...extra, v: new Set(), shops: new Set(), ph: new Set(), plan: [], calls: [] }); return by.get(key); };
  const repRow = (code, name) => row(code || `u:${name || ''}`, code ? b.reps.get(code) || code : name ? `${name} (chưa liên kết BI)` : '(không rõ)');
  const of = (shop, who) => { const s = b.shops.get(shop); return g === 'rep' ? repRow(who) : g === 'chain' ? row(s.chain || UNKNOWN, s.chain || UNKNOWN) : row(shop, s.name, { chain: s.chain, store_code: s.store ? s.store_code : null, rep_name: s.rep ? b.reps.get(s.rep) || s.rep : null }); };
  for (const v of visits) { const r = of(v.shop, v.rep); r.v.add(`${v.shop}|${v.day}`); r.shops.add(v.shop); }
  for (const p of photos) of(p.shop, p.rep).ph.add(p.shop);
  for (const p of plan) of(p.shop, p.rep).plan.push(p);
  if (g === 'rep') for (const c of phone) repRow(c.rep, c.name).calls.push(c);
  else if (g === 'chain') for (const c of phone) for (const k of c.chains.length ? c.chains : [UNKNOWN]) { if (!chain || k === chain) row(k, k).calls.push(c); }
  else for (const c of phone) if (c.store_code) for (const s of b.shops.values()) if (s.store_code === c.store_code && by.has(s.shop)) by.get(s.shop).calls.push(c);
  const last = new Map((await db.all('SELECT shop, MAX(day) AS d FROM bi_visits GROUP BY shop')).map(r => [r.shop, r.d]));
  const did = new Map(); for (const v of visits) { const k = g === 'rep' ? `${v.shop}|${v.rep}` : v.shop; if (!did.has(k)) did.set(k, new Set()); did.get(k).add(v.day); }
  const planned = (list) => { let done = 0, none = 0; for (const p of list) { const n = did.get(g === 'rep' ? `${p.shop}|${p.rep || ''}` : p.shop)?.size || 0; if (n >= p.freq) done++; if (!n) none++; } return { plan_shops: list.length, plan_visits: list.reduce((s, p) => s + p.freq, 0), plan_done: done, plan_none: none }; };
  const shape = (r) => { const c = callSum(r.calls); return { key: r.key, name: r.name, chain: r.chain, store_code: r.store_code, rep_name: r.rep_name, visits: r.v.size, shops: r.shops.size, photo_shops: r.ph.size, calls: c.n, calls_ok: c.ok, ...planned(r.plan), last_visit: g === 'shop' ? last.get(r.key) || null : undefined }; };
  const rows = [...by.values()].map(shape).sort((x, y) => (g === 'shop' ? y.plan_visits - y.visits - (x.plan_visits - x.visits) || y.visits - x.visits : y.visits - x.visits || y.calls - x.calls) || (x.name < y.name ? -1 : 1));
  const total = shape({ v: new Set(visits.map(v => `${v.shop}|${v.day}`)), shops: new Set(visits.map(v => v.shop)), ph: new Set(photos.map(p => p.shop)), plan, calls: phone });
  return { as_of: b.as_of, photo_as_of: b.photo_as_of, months, month: ym, group: g, has_plan: f.plan.length > 0 || !!(await db.get('SELECT 1 AS x FROM bi_visit_plan WHERE ym = ? LIMIT 1', [ym])), running: ym === nowYm(), total, rows };
}

/** Map(điểm bán → tóm tắt chăm sóc) cho danh sách. mode: store = ghé thẳng điểm này, chain = chỉ có số theo hệ thống, none = chưa ghi nhận. */
async function summaryMap(db) {
  const b = await base(db), out = new Map();
  if (!b.as_of) return out;
  const ym = b.as_of.slice(0, 7);
  const vis = new Map((await db.all(`SELECT shop, MAX(day) AS last, COUNT(DISTINCT CASE WHEN day >= ? THEN day END) AS n FROM bi_visits GROUP BY shop`, [`${ym}-01`])).map(r => [r.shop, r]));
  const byStore = new Map(), byChain = new Map();
  for (const s of b.shops.values()) {
    const v = vis.get(s.shop); if (!v) continue;
    if (s.store) { const o = byStore.get(s.store_code) || { mode: 'store', last_visit: null, month_visits: 0 }; if (!o.last_visit || v.last > o.last_visit) o.last_visit = v.last; o.month_visits += v.n; byStore.set(s.store_code, o); }
    const c = byChain.get(s.chain) || { mode: 'chain', shops: 0, month_shops: 0, last_visit: null }; c.shops++; if (v.n) c.month_shops++; if (!c.last_visit || v.last > c.last_visit) c.last_visit = v.last; byChain.set(s.chain, c);
  }
  const phone = new Map(); for (const c of await calls(db, back(vnToday(), CALL_DAYS))) if (c.store_code) phone.set(c.store_code, (phone.get(c.store_code) || 0) + 1);
  for (const s of b.stores.values()) out.set(s.store_code, { ...(byStore.get(s.store_code) || (b.central.has(s.chain) && byChain.get(s.chain)) || { mode: 'none' }), month: ym, calls_30d: phone.get(s.store_code) || 0 });
  return out;
}

const shopDetail = async (db, codes, reps, { visits = 12, photoDays = 4 } = {}) => {
  if (!codes.length) return { visits: [], photos: [] };
  const ph = codes.map(() => '?').join(','), name = (r) => (r ? reps.get(r) || r : null);
  const v = await db.all(`SELECT v.day, v.rep, v.shop, s.name FROM bi_visits v JOIN bi_shops s ON s.shop = v.shop WHERE v.shop IN (${ph}) ORDER BY v.day DESC LIMIT ?`, [...codes, visits]);
  const p = await db.all(`SELECT p.day, p.rep, p.shop, p.urls, s.name FROM bi_shop_photos p JOIN bi_shops s ON s.shop = p.shop WHERE p.shop IN (${ph}) ORDER BY p.day DESC LIMIT ?`, [...codes, photoDays]);
  return { visits: v.map(r => ({ day: r.day, shop: r.shop, shop_name: r.name, rep_name: name(r.rep) })), photos: p.map(r => ({ day: r.day, shop: r.shop, shop_name: r.name, rep_name: name(r.rep), urls: JSON.parse(r.urls || '[]') })) };
};

/** Chi tiết chăm sóc của một điểm bán: lần ghé, kế hoạch, ảnh, cuộc gọi 30 ngày. */
async function storeCare(db, code) {
  const b = await base(db), store = b.stores.get(code);
  if (!store) throw Object.assign(new Error('Không tìm thấy điểm bán'), { status: 404 });
  const own = [...b.shops.values()].filter(s => s.store_code === code);
  const today = vnToday(), all = await calls(db, back(today, CALL_DAYS)), mine = all.filter(c => c.store_code === code), contact = all.filter(c => !c.store_code && c.chains.includes(store.chain));
  const pick = (l) => { const s = [...l].sort((x, y) => (x.day < y.day ? 1 : -1))[0]; return { ...callSum(l), last: s ? { day: s.day, result: s.result, by: s.name } : null }; };
  const out = { as_of: b.as_of, photo_as_of: b.photo_as_of, chain: store.chain, call_days: CALL_DAYS, calls: pick(mine), chain_calls: pick(contact), mode: 'none' };
  if (!b.as_of) return out;
  const ym = b.as_of.slice(0, 7); out.month = ym;
  const count = async (codes) => {
    const ph = codes.map(() => '?').join(',');
    return { v: new Map((await db.all(`SELECT shop, MAX(day) AS last, COUNT(DISTINCT CASE WHEN day >= ? THEN day END) AS n FROM bi_visits WHERE shop IN (${ph}) GROUP BY shop`, [`${ym}-01`, ...codes])).map(r => [r.shop, r])),
      p: new Map((await db.all(`SELECT shop, freq FROM bi_visit_plan WHERE ym = ? AND shop IN (${ph})`, [ym, ...codes])).map(r => [r.shop, r.freq])),
      i: new Map((await db.all(`SELECT shop, MAX(day) AS last FROM bi_shop_photos WHERE shop IN (${ph}) GROUP BY shop`, codes)).map(r => [r.shop, r.last])) };
  };
  if (own.length) {
    const codes = own.map(s => s.shop), c = await count(codes), last = [...c.v.values()].map(x => x.last).sort().pop() || null;
    return { ...out, mode: 'store', last_visit: last, month_visits: [...c.v.values()].reduce((s, x) => s + x.n, 0), plan: c.p.size ? [...c.p.values()].reduce((s, x) => s + x, 0) : null, ...await shopDetail(db, codes, b.reps) };
  }
  if (!b.central.has(store.chain)) return out;
  const list = [...b.shops.values()].filter(s => s.chain === store.chain), codes = list.map(s => s.shop), c = { v: new Map(), p: new Map(), i: new Map() };
  for (let i = 0; i < codes.length; i += 400) { const x = await count(codes.slice(i, i + 400)); for (const k of ['v', 'p', 'i']) for (const [a, z] of x[k]) c[k].set(a, z); }
  const shops = list.map(s => ({ shop: s.shop, name: s.name, rep_name: s.rep ? b.reps.get(s.rep) || s.rep : null, last_visit: c.v.get(s.shop)?.last || null, month_visits: c.v.get(s.shop)?.n || 0, plan: c.p.get(s.shop) ?? null, last_photo: c.i.get(s.shop) || null }))
    .sort((x, y) => ((x.last_visit || '') < (y.last_visit || '') ? 1 : -1));
  return { ...out, mode: 'chain', shops, month_shops: shops.filter(s => s.month_visits).length, month_visits: shops.reduce((s, x) => s + x.month_visits, 0), last_visit: shops[0]?.last_visit || null };
}

/** Một cửa hàng DMS. rep = giới hạn theo sale (null = xem hết). */
async function shopCare(db, shop, rep) {
  const b = await base(db), s = b.shops.get(shop);
  if (!s) throw Object.assign(new Error('Không tìm thấy cửa hàng'), { status: 404 });
  const visited = rep && await db.get('SELECT 1 AS x FROM bi_visits WHERE shop = ? AND rep = ? LIMIT 1', [shop, rep]);
  if (!visited && !shopScope(b, rep)(s)) throw Object.assign(new Error('Bạn không phụ trách cửa hàng này'), { status: 403 });
  return { shop: s.shop, name: s.name, chain: s.chain, ...await shopDetail(db, [shop], b.reps) };
}

/** Số liệu cho trang Nhận định: lần ghé/gọi cuối của điểm bán, lượt ghé theo hệ thống trong 3 tháng so sánh. */
async function forInsights(db, months) {
  const b = await base(db);
  if (!b.as_of) return null;
  const from = `${months[0]}-01`, to = `${addYm(months[months.length - 1], 1)}-01`;
  const last = new Map(), store = new Map(), chains = new Map();
  const set = (m, k, d) => { if (!m.has(k) || m.get(k) < d) m.set(k, d); };
  for (const v of await db.all('SELECT DISTINCT shop, day FROM bi_visits')) {
    const s = b.shops.get(v.shop); if (!s) continue;
    if (s.store) set(last, s.store_code, v.day);
    if (v.day < from || v.day >= to) continue;
    if (s.store) store.set(s.store_code, (store.get(s.store_code) || 0) + 1);
    const c = chains.get(s.chain) || { visits: 0, shops: new Set() }; c.visits++; c.shops.add(v.shop); chains.set(s.chain, c);
  }
  const called = new Map(); for (const c of await calls(db, back(vnToday(), 365))) if (c.store_code) set(called, c.store_code, c.day);
  return { as_of: b.as_of, central: b.central, last, called, store, chains };
}

module.exports = { ensureTables, sync, report, summaryMap, storeCare, shopCare, calls, forInsights };
