// Lịch sử đơn theo PO, ghi chú điểm bán, và số SKU điểm bán đang bán so với hệ thống.
// BI chỉ có số lượng ĐÃ GIAO (đã xuất hóa đơn), không có số lượng khách đặt trên PO → chỉ so số giao giữa các đơn, không tính được tỷ lệ giao đủ.

const crypto = require('crypto');
const { executeDax } = require('./powerbi');
const biSales = require('./biSales');
const { replaceStmts, metaStmt, addYm, nowYm, repCond } = require('./biReports');

const MONTHS = 12;
const COMPARE = 5;                 // so sánh SKU của 5 đơn gần nhất
const MIXED = new Set(['MT-Khác']);   // gộp nhiều khách không liên quan, không có "danh mục hệ thống" chung
const num = (v) => Number(v) || 0;
const httpErr = (status, m) => Object.assign(new Error(m), { status });

let ensured = null;
function ensureTables(db) {
  if (ensured) return ensured;
  ensured = (async () => {
    await biSales.ensureTables(db);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_order_lines (
      store_code TEXT NOT NULL, day DATE NOT NULL, po TEXT NOT NULL DEFAULT '', sku TEXT NOT NULL, qty REAL DEFAULT 0, revenue REAL DEFAULT 0,
      PRIMARY KEY (store_code, day, po, sku)) WITHOUT ROWID`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_store_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, store_code TEXT NOT NULL, note TEXT NOT NULL, user_id INTEGER, created_at DATETIME NOT NULL)`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_store_notes ON bi_store_notes(store_code, id)');
  })().catch(e => { ensured = null; throw e; });
  return ensured;
}

// ───────────────────────────── đồng bộ đơn ─────────────────────────────

async function syncOrders(db) {
  await ensureTables(db);
  const cur = nowYm(), first = addYm(cur, 1 - MONTHS), months = new Map();
  const lit = (k) => { const [y, m] = k.split('-').map(Number); return `DATE(${y},${m},1)`; };
  for (let i = 0; i < MONTHS; i += 4) {   // chia 3 lượt để không chạm giới hạn dung lượng một câu truy vấn
    const a = addYm(first, i), b = addYm(first, i + 4);
    const rows = await executeDax(`EVALUATE SUMMARIZE(FILTER(sale, sale[CustomerGroup_2] = "3. MT" && sale[Ngày chứng từ] >= ${lit(a)} && sale[Ngày chứng từ] < ${lit(b)}), sale[Mã đối tượng], sale[Ngày chứng từ], sale[PONum], sale[SKU], "sl", SUM(sale[Số lượng]), "dt", SUM(sale[Doanh thu]))`);
    if (!rows.length) throw new Error(`BI không trả về đơn hàng từ ${a}`);
    if (rows.length >= 99_000) throw new Error('đơn hàng vượt giới hạn 100.000 dòng của Power BI');
    for (const r of rows) {
      const code = r['sale[Mã đối tượng]'], sku = String(r['sale[SKU]'] || '').trim(), day = String(r['sale[Ngày chứng từ]'] || '').slice(0, 10);
      if (!code || !sku || !day) continue;   // dòng không có SKU là chiết khấu/điều chỉnh tiền, không phải hàng giao
      const k = day.slice(0, 7), po = String(r['sale[PONum]'] || '').trim(), key = `${code}|${day}|${po}|${sku}`;
      if (!months.has(k)) months.set(k, new Map());
      const o = months.get(k).get(key) || [code, day, po, sku, 0, 0];
      o[4] += num(r['[sl]']); o[5] += num(r['[dt]']); months.get(k).set(key, o);
    }
  }
  const old = new Map((await db.all("SELECT k, v FROM bi_report_meta WHERE k LIKE 'o:%'")).map(r => [r.k.slice(2), r.v]));
  let changed = 0, total = 0;
  for (const [k, map] of months) {
    const rows = [...map].filter(([, r]) => r[4] || r[5]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, r]) => [...r.slice(0, 5), Math.round(r[5])]);
    total += rows.length;
    const hash = crypto.createHash('sha1').update(JSON.stringify(rows)).digest('hex');
    if (old.get(k) === hash) continue;
    await db.batch([...replaceStmts('bi_order_lines', ['store_code', 'day', 'po', 'sku', 'qty', 'revenue'], rows, ['DELETE FROM bi_order_lines WHERE day >= ? AND day < ?', [`${k}-01`, `${addYm(k, 1)}-01`]]), metaStmt('o:' + k, hash)], { repeatable: true });
    changed++;
  }
  await db.batch([['DELETE FROM bi_order_lines WHERE day < ?', [`${first}-01`]], ["DELETE FROM bi_report_meta WHERE k LIKE 'o:%' AND k < ?", ['o:' + first]]], { repeatable: true });
  return { rows: total, changed };
}

const SAME_PO_DAYS = 30;
/**
 * Gom dòng hàng thành đơn: cùng PO là một đơn dù giao nhiều ngày; không có PO thì mỗi ngày một đơn.
 * Có khách dùng lại số PO (hoặc ghi địa chỉ vào ô PO): giao thêm hàng cách lần trước quá 30 ngày thì tính là đơn mới, còn hàng trả luôn trừ vào đơn của PO đó.
 */
function groupOrders(lines) {
  const by = new Map(), out = [], net = new Map(), dayKey = (l) => `${l.store_code}|${l.po}|${l.day}`;
  for (const l of lines) net.set(dayKey(l), (net.get(dayKey(l)) || 0) + l.qty);
  for (const l of [...lines].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
    const key = `${l.store_code}|${l.po || '@' + l.day}`;
    let o = by.get(key);
    if (o && net.get(dayKey(l)) > 0 && Date.parse(l.day) - Date.parse(o.day) > SAME_PO_DAYS * 86_400_000) o = null;
    if (!o) {
      by.set(key, o = { store_code: l.store_code, po: l.po || null, day: l.day, days: new Set(), qty: 0, revenue: 0, returned: 0, lines: new Map() });
      out.push(o);
    }
    if (l.day > o.day && net.get(dayKey(l)) > 0) o.day = l.day;   // ngày trả hàng không phải ngày giao
    o.days.add(l.day); o.qty += l.qty; o.revenue += l.revenue;
    if (l.qty < 0) o.returned -= l.qty;
    o.lines.set(l.sku, (o.lines.get(l.sku) || 0) + l.qty);
  }
  return out.map(o => ({ ...o, days: [...o.days].sort(), skus: [...o.lines.values()].filter(q => q > 0).length, is_return: o.qty <= 0 }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : String(b.po).localeCompare(String(a.po))));
}

/** Đơn gần đây của một điểm bán, so số lượng giao từng SKU giữa các đơn, và SKU còn thiếu so với hệ thống. */
async function storeOrders(db, code) {
  await ensureTables(db);
  const store = await db.get('SELECT store_code, store_name, chain FROM bi_stores WHERE store_code = ?', [code]);
  if (!store) throw httpErr(404, 'Không tìm thấy điểm bán');
  const all = groupOrders(await db.all('SELECT * FROM bi_order_lines WHERE store_code = ?', [code]));
  const ship = new Map();
  for (const s of await db.all("SELECT po_ref, tracking_code, outcome, status_raw, delivered_date FROM bi_shipments WHERE store_code = ? AND po_ref IS NOT NULL AND po_ref <> '' ORDER BY ship_date", [code])) ship.set(s.po_ref, s);
  const names = new Map((await db.all('SELECT sku, name FROM bi_sku_names')).map(r => [r.sku, r.name]));
  const real = all.filter(o => !o.is_return), cmp = real.slice(0, COMPARE);
  const orders = all.slice(0, 12).map(o => {
    const prev = o.is_return ? null : real[real.indexOf(o) + 1], sh = o.po ? ship.get(o.po) : null;
    return { po: o.po, day: o.day, days: o.days, qty: o.qty, revenue: o.revenue, skus: o.skus, returned: o.returned, is_return: o.is_return,
      gap_days: prev ? Math.round((Date.parse(o.day) - Date.parse(prev.day)) / 86_400_000) : null,
      qty_pct: prev && prev.qty > 0 ? Math.round((o.qty - prev.qty) / prev.qty * 100) : null,
      shipment: sh ? { code: sh.tracking_code, outcome: sh.outcome, delivered_date: sh.delivered_date } : null };
  });
  const skus = new Map();
  cmp.forEach((o, i) => { for (const [sku, q] of o.lines) { if (!skus.has(sku)) skus.set(sku, Array(cmp.length).fill(0)); skus.get(sku)[i] += q; } });
  const rows = [...skus].map(([sku, qty]) => ({ sku, name: names.get(sku) || sku, qty })).sort((a, b) => b.qty.reduce((x, y) => x + y, 0) - a.qty.reduce((x, y) => x + y, 0));
  const before = cmp.slice(1), avg = before.length ? before.reduce((s, o) => s + o.qty, 0) / before.length : null;
  const cov = (await coverage(db)).stores.get(code) || null;
  return { store, orders, total_orders: real.length, months: MONTHS,
    compare: { orders: cmp.map(o => ({ po: o.po, day: o.day, qty: o.qty })), rows, latest: cmp[0]?.qty ?? null, avg_prev: avg === null ? null : Math.round(avg), n_prev: before.length, pct: avg > 0 ? Math.round((cmp[0].qty - avg) / avg * 100) : null },
    coverage: cov };
}

// ───────────────────────────── SKU so với hệ thống ─────────────────────────────

/**
 * Hệ thống = danh mục SKU niêm yết của chuỗi trong BI; chuỗi chưa có danh mục thì lấy mọi SKU chuỗi có mua trong 90 ngày.
 * Đang bán = SKU điểm có mua trong 90 ngày. Thiếu = SKU của hệ thống mà điểm không mua trong 90 ngày.
 */
async function coverage(db) {
  await ensureTables(db);
  const stores = await db.all('SELECT store_code, store_name, chain, owner_rep, last_order, closed_id FROM bi_stores');
  const asOf = stores.reduce((m, s) => (String(s.last_order || '') > m ? String(s.last_order).slice(0, 10) : m), '');
  if (!asOf) return { as_of: null, stores: new Map(), chains: new Map() };
  const from = new Date(Date.parse(asOf) - 90 * 86_400_000).toISOString().slice(0, 10);
  const names = new Map((await db.all('SELECT sku, name FROM bi_sku_names')).map(r => [r.sku, r.name]));
  const listed = new Map(), mine = new Map(), chains = new Map();
  for (const l of await db.all('SELECT chain, sku FROM bi_chain_listing')) { if (!listed.has(l.chain)) listed.set(l.chain, new Set()); listed.get(l.chain).add(l.sku); }
  for (const r of await db.all('SELECT store_code, sku, last_date, qty_90d FROM bi_store_sku')) { if (!mine.has(r.store_code)) mine.set(r.store_code, new Map()); mine.get(r.store_code).set(r.sku, r); }
  const sells = (r) => r.qty_90d > 0;
  const active = stores.filter(s => s.chain && !s.closed_id && String(s.last_order) > from);
  for (const s of active) {
    if (!chains.has(s.chain)) chains.set(s.chain, { chain: s.chain, stores: 0, selling: new Map(), best: 0 });
    const c = chains.get(s.chain), have = [...(mine.get(s.store_code) || new Map()).values()].filter(sells);
    c.stores++;
    for (const r of have) c.selling.set(r.sku, (c.selling.get(r.sku) || 0) + 1);
  }
  for (const c of chains.values()) {
    c.source = MIXED.has(c.chain) ? null : listed.has(c.chain) ? 'listing' : 'chain';
    c.set = c.source === 'listing' ? listed.get(c.chain) : c.source ? new Set(c.selling.keys()) : null;
  }
  const out = new Map();
  for (const s of active) {
    const c = chains.get(s.chain), own = mine.get(s.store_code) || new Map(), have = [...own.values()].filter(sells).map(r => r.sku);
    const inside = c.set ? have.filter(k => c.set.has(k)).length : have.length;
    const missing = c.set ? [...c.set].filter(k => !(own.has(k) && sells(own.get(k)))).map(k => ({ sku: k, name: names.get(k) || k, selling: c.selling.get(k) || 0, last_date: own.get(k)?.last_date || null })).sort((a, b) => b.selling - a.selling) : [];
    c.best = Math.max(c.best, inside);
    out.set(s.store_code, { store: s, source: c.source, system: c.set ? c.set.size : null, selling: inside, extra: have.length - inside, missing, chain_stores: c.stores });
  }
  for (const x of out.values()) x.best = chains.get(x.store.chain).best;   // điểm bán nhiều SKU của hệ thống nhất
  return { as_of: asOf, stores: out, chains };
}
/** Bản gọn để gắn vào danh sách điểm bán. */
async function coverageCounts(db) {
  return new Map([...(await coverage(db)).stores].map(([k, c]) => [k, { system: c.system, selling: c.selling, extra: c.extra, missing: c.missing.length, source: c.source, best: c.best }]));
}

// ───────────────────────────── ghi chú điểm bán ─────────────────────────────

/** Ghi chú tự nhập + ghi chú kèm kết quả các lần gọi nhắc đơn, mới nhất trước. */
async function listNotes(db, code) {
  await ensureTables(db);
  const own = await db.all(`SELECT n.id, n.note, n.user_id, n.created_at, u.full_name AS author FROM bi_store_notes n LEFT JOIN users u ON u.user_id = n.user_id WHERE n.store_code = ? ORDER BY n.id DESC LIMIT 100`, [code]);
  const calls = await db.all(`SELECT r.note, r.result, r.contacted_at AS created_at, u.full_name AS author FROM bi_reminders r LEFT JOIN users u ON u.user_id = r.contacted_by
    WHERE r.store_code = ? AND r.contacted_at IS NOT NULL AND r.result IS NOT NULL ORDER BY r.contacted_at DESC LIMIT 50`, [code]);
  return [...own.map(n => ({ ...n, kind: 'note' })), ...calls.map(c => ({ ...c, kind: 'call' }))].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}
async function addNote(db, code, text, userId) {
  await ensureTables(db);
  const note = String(text || '').trim();
  if (!note) throw httpErr(400, 'Chưa nhập nội dung ghi chú');
  if (note.length > 1000) throw httpErr(400, 'Ghi chú tối đa 1.000 ký tự');
  if (!(await db.get('SELECT 1 AS x FROM bi_stores WHERE store_code = ?', [code]))) throw httpErr(404, 'Không tìm thấy điểm bán');
  const r = await db.run('INSERT INTO bi_store_notes (store_code, note, user_id, created_at) VALUES (?,?,?,?)', [code, note, userId, new Date().toISOString()]);
  return { id: r.lastID };
}
async function deleteNote(db, id, user, canManage) {
  await ensureTables(db);
  const n = await db.get('SELECT user_id FROM bi_store_notes WHERE id = ?', [id]);
  if (!n) throw httpErr(404, 'Không tìm thấy ghi chú');
  if (!canManage && n.user_id !== user.user_id) throw httpErr(403, 'Chỉ xóa được ghi chú của mình');
  await db.run('DELETE FROM bi_store_notes WHERE id = ?', [id]);
}
/** Map(điểm bán → { n, note, created_at, author } của ghi chú mới nhất). */
async function latestNotes(db) {
  await ensureTables(db);
  return new Map((await db.all(`SELECT n.store_code, n.note, n.created_at, u.full_name AS author, x.n FROM bi_store_notes n
    JOIN (SELECT store_code, MAX(id) AS id, COUNT(*) AS n FROM bi_store_notes GROUP BY store_code) x ON x.id = n.id LEFT JOIN users u ON u.user_id = n.user_id`)).map(r => [r.store_code, r]));
}

module.exports = { ensureTables, syncOrders, groupOrders, storeOrders, coverage, coverageCounts, listNotes, addNote, deleteNote, latestNotes, repCond };
