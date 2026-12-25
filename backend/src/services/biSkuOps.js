// SKU cần chào ở từng điểm bán:
//   - "Sắp mất": SKU điểm vẫn mua đều nhưng đã bỏ qua nhiều đơn liền.
//   - "Chào thêm": SKU chuỗi có niêm yết, nhiều điểm cùng chuỗi đang bán mà điểm này chưa có.
// Các tỷ lệ dưới đây đo trên lịch sử đơn MT 06/2025–12/2026 (thử lùi về quá khứ), không phải ước chừng.
const biSales = require('./biSales');
const { bulk } = require('./dbBulk');

const DAY = 86_400_000;
const LOST_ORDERS = 6;       // bỏ qua > 6 đơn liền: chỉ 47% mua lại trong 60 ngày (SKU còn mua đều: 80%)
const REGULAR_DATES = 4;     // mua từ 4 ngày trở lên trong 270 ngày = SKU mua đều
const CHAIN_WIDE = 0.6;      // từ 60% điểm cùng chuỗi cùng bỏ → nhiều khả năng chuỗi ngừng mã, phải làm việc với thu mua
const OFFER_DAYS = 90;
const MIN_SELLING = 3;
const PEER_PENETRATION = 0.4;
// [độ phủ dưới, % điểm chưa từng mua tự nhập trong 90 ngày, % điểm từng mua nhập lại]
const RATES = [[0.25, 0.13, 0.27], [0.5, 0.08, 0.35], [0.75, 0.17, 0.49], [Infinity, 0.23, 0.66]];
const LOST_RETURN = 0.47;

const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const vnToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

let ensured = null;
function ensureTables(db) {
  if (!ensured) ensured = (async () => {
    await biSales.ensureTables(db);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_sku_offers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, store_code TEXT NOT NULL, sku TEXT NOT NULL, kind TEXT NOT NULL, rep TEXT,
      offered_date DATE NOT NULL, offered_by INTEGER, base_rate REAL, bought_date DATE)`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_sku_offers_store ON bi_sku_offers(store_code, sku)');
  })().catch(e => { ensured = null; throw e; });
  return ensured;
}

/** Map(store_code → { risk: [], add: [] }) cho mọi điểm bán còn mua trong 90 ngày. Đọc một lần, không truy vấn từng điểm. */
async function compute(db) {
  await ensureTables(db);
  const stores = await db.all('SELECT store_code, store_name, chain, last_order, owner_rep, closed_id FROM bi_stores');
  const rows = await db.all('SELECT store_code, sku, last_date, rev_90d, n_270, rev_270, skipped FROM bi_store_sku');
  const names = new Map((await db.all('SELECT sku, name FROM bi_sku_names')).map(r => [r.sku, r.name]));
  const asOf = stores.reduce((m, s) => String(s.last_order || '') > m ? String(s.last_order).slice(0, 10) : m, '');
  const activeFrom = asOf ? new Date(Date.parse(asOf) - 90 * DAY).toISOString().slice(0, 10) : '';
  const active = new Map(stores.filter(s => !s.closed_id && String(s.last_order || '') > activeFrom).map(s => [s.store_code, s]));
  const listed = new Map();
  for (const l of await db.all('SELECT chain, sku FROM bi_chain_listing')) { if (!listed.has(l.chain)) listed.set(l.chain, new Set()); listed.get(l.chain).add(l.sku); }
  const chainN = new Map(), sell = new Map(), reg = new Map(), own = new Map();
  for (const s of active.values()) chainN.set(s.chain, (chainN.get(s.chain) || 0) + 1);
  const size = new Map();   // doanh thu 90 ngày của điểm, để ước theo cỡ điểm bán
  for (const r of rows) if (r.rev_90d > 0) size.set(r.store_code, (size.get(r.store_code) || 0) + r.rev_90d);
  for (const r of rows) {
    const s = active.get(r.store_code); if (!s) continue;
    if (!own.has(r.store_code)) own.set(r.store_code, new Map());
    own.get(r.store_code).set(r.sku, r);
    if (r.rev_90d > 0) { if (!sell.has(s.chain)) sell.set(s.chain, new Map()); const m = sell.get(s.chain); if (!m.has(r.sku)) m.set(r.sku, []); m.get(r.sku).push([r.rev_90d, r.rev_90d / size.get(r.store_code)]); }
    if (r.n_270 >= REGULAR_DATES) { const k = `${s.chain}|${r.sku}`, o = reg.get(k) || { n: 0, lost: 0 }; o.n++; if (r.skipped > LOST_ORDERS) o.lost++; reg.set(k, o); }
  }
  const out = new Map();
  for (const s of active.values()) {
    const mine = own.get(s.store_code) || new Map(), risk = [], add = [];
    for (const r of mine.values()) {
      if (!(r.n_270 >= REGULAR_DATES && r.skipped > LOST_ORDERS)) continue;
      const c = reg.get(`${s.chain}|${r.sku}`);
      risk.push({ sku: r.sku, name: names.get(r.sku) || r.sku, last_date: r.last_date, days_since: Math.round((Date.parse(asOf) - Date.parse(String(r.last_date).slice(0, 10))) / DAY),
        skipped: r.skipped, value: Math.max(0, Math.round(r.rev_270 / 3)), chain_wide: c.n >= 3 && c.lost / c.n >= CHAIN_WIDE, rate: LOST_RETURN });
    }
    const total = chainN.get(s.chain) || 0, sc = (s.chain && sell.get(s.chain)) || new Map(), lst = listed.get(s.chain);
    for (const [sku, vals] of sc) {
      if (vals.length < MIN_SELLING) continue;
      const pen = vals.length / total;
      if (lst ? !lst.has(sku) : pen < PEER_PENETRATION) continue;
      const m = mine.get(sku);
      if (m && (m.rev_90d > 0 || String(m.last_date) > activeFrom || (m.n_270 >= REGULAR_DATES && m.skipped > LOST_ORDERS))) continue;
      const [, fresh, again] = RATES.find(x => pen < x[0]), rate = m ? again : fresh;
      // lấy số thấp hơn giữa mức bán giữa của chuỗi và mức theo cỡ điểm này: lệch ít nhất khi thử trên lịch sử, và thiên về thấp
      const value = Math.round(Math.min(median(vals.map(v => v[0])), median(vals.map(v => v[1])) * (size.get(s.store_code) || 0)));
      if (value > 0) add.push({ sku, name: names.get(sku) || sku, selling: vals.length, total, penetration: Math.round(pen * 100), bought_before: !!m, rate, value });
    }
    risk.sort((a, b) => b.value - a.value); add.sort((a, b) => b.value * b.rate - a.value * a.rate);
    out.set(s.store_code, { store: s, risk, add });
  }
  return { as_of: asOf, stores: out };
}

/** Gợi ý ngắn trong việc nhắc đơn: Map(code → {slow, missing}). */
async function hints(db, stores) {
  if (!stores.length) return new Map();
  const { stores: all } = await compute(db);
  return new Map(stores.map(s => { const o = all.get(s.store_code); return [s.store_code, {
    slow: o ? o.risk.filter(r => !r.chain_wide).slice(0, 3).map(r => ({ sku: r.sku, name: r.name, days_since: r.days_since, skipped: r.skipped })) : [],
    missing: o ? o.add.slice(0, 3).map(r => ({ sku: r.sku, name: r.name, penetration: r.penetration })) : [] }]; }));
}

async function list(db, { rep = null, chain = null } = {}) {
  const { as_of, stores } = await compute(db), reps = await biSales.repsMap(db);
  const offers = new Map((await db.all('SELECT store_code, sku, MAX(offered_date) AS d FROM bi_sku_offers WHERE offered_date >= ? AND bought_date IS NULL GROUP BY store_code, sku',
    [new Date(Date.parse(vnToday()) - OFFER_DAYS * DAY).toISOString().slice(0, 10)])).map(r => [`${r.store_code}|${r.sku}`, r.d]));
  const mark = (code) => (x) => ({ ...x, offered_date: offers.get(`${code}|${x.sku}`) || null });
  const sum = (a) => a.reduce((s, x) => s + x.value, 0);
  const risk = [], add = [], wide = new Map();
  for (const [code, o] of stores) {
    if (rep && (rep === '__none' ? o.store.owner_rep : o.store.owner_rep !== rep)) continue;
    if (chain && o.store.chain !== chain) continue;
    const head = { store_code: code, store_name: o.store.store_name, chain: o.store.chain, rep_name: o.store.owner_rep ? reps.get(o.store.owner_rep) || o.store.owner_rep : null };
    const r = o.risk.filter(x => !x.chain_wide && x.value > 0), a = o.add.slice(0, 8);
    if (r.length) risk.push({ ...head, value: sum(r), skus: r.map(mark(code)) });
    if (a.length) add.push({ ...head, value: sum(a), score: a.reduce((s, x) => s + x.value * x.rate, 0), skus: a.map(mark(code)) });
    for (const x of o.risk) if (x.chain_wide && x.value > 0) { const k = `${head.chain}|${x.sku}`, w = wide.get(k) || { chain: head.chain, sku: x.sku, name: x.name, stores: 0, value: 0 }; w.stores++; w.value += x.value; wide.set(k, w); }
  }
  risk.sort((a, b) => b.value - a.value); add.sort((a, b) => b.score - a.score);
  return { as_of, risk, add, chain_wide: [...wide.values()].sort((a, b) => b.value - a.value), stats: await offerStats(db, rep) };
}

/** Ghi nhận đã chào SKU. base_rate = tỷ lệ tự nhập khi không chào, để sau này so sánh. */
async function offer(db, { store_code, sku, user_id }) {
  const o = (await compute(db)).stores.get(store_code);
  const r = o && o.risk.find(x => x.sku === sku), a = o && o.add.find(x => x.sku === sku), hit = r || a;
  if (!hit) throw Object.assign(new Error('SKU này không còn trong danh sách cần chào'), { status: 400 });
  const since = new Date(Date.parse(vnToday()) - OFFER_DAYS * DAY).toISOString().slice(0, 10);
  if (await db.get('SELECT id FROM bi_sku_offers WHERE store_code = ? AND sku = ? AND bought_date IS NULL AND offered_date >= ?', [store_code, sku, since])) return { already: true };
  await db.run('INSERT INTO bi_sku_offers (store_code, sku, kind, rep, offered_date, offered_by, base_rate) VALUES (?,?,?,?,?,?,?)',
    [store_code, sku, r ? 'lay_lai' : 'chao_them', o.store.owner_rep || null, vnToday(), user_id || null, hit.rate]);
  return { ok: true };
}
async function undoOffer(db, { store_code, sku }) {
  await ensureTables(db);
  await db.run('DELETE FROM bi_sku_offers WHERE store_code = ? AND sku = ? AND offered_date = ? AND bought_date IS NULL', [store_code, sku, vnToday()]);
}

/** Sau mỗi lần đồng bộ: SKU đã chào mà điểm có mua từ ngày chào trở đi (trong 90 ngày) → ghi nhận đã nhập. */
async function reconcileOffers(db) {
  await ensureTables(db);
  const rows = await db.all(`SELECT f.id, f.offered_date, k.last_date FROM bi_sku_offers f JOIN bi_store_sku k ON k.store_code = f.store_code AND k.sku = f.sku
    WHERE f.bought_date IS NULL AND k.last_date >= f.offered_date AND k.last_date <= date(f.offered_date, '+${OFFER_DAYS} days')`);
  await bulk(db, 'UPDATE bi_sku_offers SET bought_date = ? WHERE id = ?', rows.map(r => [String(r.last_date).slice(0, 10), r.id]));
  return rows.length;
}
async function offerStats(db, rep) {
  const r = await db.get(`SELECT COUNT(*) AS n, COUNT(bought_date) AS bought, AVG(base_rate) AS base FROM bi_sku_offers ${rep ? 'WHERE rep = ?' : ''}`, rep ? [rep] : []);
  // chỉ so sánh trên lượt chào đã đủ 90 ngày, vì tỷ lệ nền cũng đo trong 90 ngày
  const full = new Date(Date.parse(vnToday()) - OFFER_DAYS * DAY).toISOString().slice(0, 10);
  const m = await db.get(`SELECT COUNT(*) AS n, COUNT(bought_date) AS bought, AVG(base_rate) AS base FROM bi_sku_offers WHERE offered_date <= ? ${rep ? 'AND rep = ?' : ''}`, rep ? [full, rep] : [full]);
  return { offered: r.n, bought: r.bought, mature: m.n, mature_rate: m.n ? Math.round(m.bought / m.n * 100) : null, base_rate: m.n ? Math.round(m.base * 100) : null };
}

module.exports = { ensureTables, compute, hints, list, offer, undoOffer, reconcileOffers, LOST_ORDERS };
