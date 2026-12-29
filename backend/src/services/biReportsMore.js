// Báo cáo bổ sung: chỉ tiêu, độ phủ SKU, đơn hàng theo PO, giao hàng.
const { scope, CHAIN_OF_STORE, addYm, isYm, nowYm, vn, bad, sheets: baseSheets } = require('./biReports');
const biOrders = require('./biOrders');
const biSales = require('./biSales');
const biSync = require('./biSync');
const biCare = require('./biCare');

const sum = (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0);
const rate = (a, b) => (b > 0 ? Math.round(a / b * 1000) / 10 : null);
const inScope = (s, rep, chain) => (!rep || (rep === '__none' ? !s.owner_rep : s.owner_rep === rep)) && (!chain || s.chain === chain);

/** Thực hiện so chỉ tiêu theo sale / hệ thống / điểm bán. Chỉ tiêu chỉ có ở những tháng BI đang lưu. */
async function targets(db, { rep, chain, month, group }) {
  await biOrders.ensureTables(db);
  const months = (await db.all('SELECT DISTINCT ym FROM bi_sale_targets WHERE ym <= ? ORDER BY ym DESC LIMIT 12', [nowYm()])).map(r => r.ym);
  if (!months.length) return { empty: true, rows: [], months: [] };
  if (month && !isYm(month)) throw bad('Tháng không hợp lệ');
  const ym = months.includes(month) ? month : months[0];
  const g = ['rep', 'chain', 'store'].includes(group) ? group : 'rep';
  const reps = await biSales.repsMap(db), repName = (c) => (c ? reps.get(c) || c : '(Chưa gán sale)');
  const stores = await db.all('SELECT store_code, store_name, chain, owner_rep FROM bi_stores'), storeOf = new Map(stores.map(s => [s.store_code, s]));
  // BI ghi chỉ tiêu của khách lẻ theo tên khách, còn doanh thu ghi vào kênh "MT-Khác"
  const chainName = new Map(stores.filter(s => s.chain).map(s => [s.chain.toLowerCase(), s.chain]));
  const canon = (c) => chainName.get(String(c || '').toLowerCase()) || 'MT-Khác';
  const by = new Map(), row = (key, name, sub) => { if (!by.has(key)) by.set(key, { key, name, sub: sub || null, target: 0, revenue: 0 }); return by.get(key); };

  const acts = await db.all('SELECT store_code, SUM(revenue) AS v FROM bi_store_month WHERE ym = ? GROUP BY store_code', [ym]);
  for (const a of acts) {
    const s = storeOf.get(a.store_code); if (!s || !inScope(s, rep, chain)) continue;
    const r = g === 'rep' ? row(s.owner_rep || '', repName(s.owner_rep)) : g === 'chain' ? row(s.chain || '(không rõ)', s.chain || '(không rõ)') : row(s.store_code, s.store_name, s.chain);
    r.revenue += a.v;
  }
  if (g === 'store') {
    for (const t of await db.all('SELECT store_code, target FROM bi_store_targets WHERE ym = ?', [ym])) { const s = storeOf.get(t.store_code); if (s && inScope(s, rep, chain)) row(s.store_code, s.store_name, s.chain).target += t.target; }
  }
  // tổng luôn lấy từ chỉ tiêu theo sale: chỉ tiêu theo điểm bán trong BI không phủ hết các hệ thống
  let target = 0;
  for (const t of await db.all('SELECT rep, system, target FROM bi_sale_targets_sys WHERE ym = ?', [ym])) {
    const c = canon(t.system); if (!inScope({ owner_rep: t.rep, chain: c }, rep, chain)) continue;
    target += t.target;
    if (g !== 'store') (g === 'rep' ? row(t.rep || '', repName(t.rep)) : row(c, c)).target += t.target;
  }
  const shape = (r) => ({ ...r, revenue: Math.round(r.revenue), target: Math.round(r.target), pct: rate(r.revenue, r.target), gap: Math.round(r.revenue - r.target) });
  const all = [...by.values()].filter(r => r.target || r.revenue).map(shape);
  const rows = all.sort((a, b) => (b.target > 0) - (a.target > 0) || a.gap - b.gap);
  const last = (await db.get('SELECT MAX(day) AS d FROM bi_store_day'))?.d;
  return { as_of: last ? String(last).slice(0, 10) : null, months, month: ym, group: g, running: ym === nowYm(), total: shape({ target, revenue: sum(rows, r => r.revenue) }), rows };
}

/** Độ phủ SKU: điểm bán đang bán bao nhiêu SKU trong số SKU của hệ thống. */
async function skucover(db, { rep, chain }) {
  const c = await biOrders.coverage(db);
  if (!c.as_of) return { empty: true, rows: [], chains: [] };
  const reps = await biSales.repsMap(db);
  const list = [...c.stores.values()].filter(x => inScope(x.store, rep, chain));
  const rows = list.map(x => ({ store_code: x.store.store_code, store_name: x.store.store_name, chain: x.store.chain, rep_name: x.store.owner_rep ? reps.get(x.store.owner_rep) || x.store.owner_rep : null,
    system: x.system, selling: x.selling, extra: x.extra, missing: x.missing.length, best: x.best, source: x.source, pct: x.system ? rate(x.selling, x.system) : null, missing_skus: x.missing.map(({ name, ...k }) => k) }))
    .sort((a, b) => (b.system !== null) - (a.system !== null) || b.missing - a.missing);
  const by = new Map();
  for (const r of rows) { const o = by.get(r.chain) || { chain: r.chain, stores: 0, system: r.system, source: r.source, selling: 0, missing: 0, best: r.best, full: 0 }; o.stores++; o.selling += r.selling; o.missing += r.missing; if (r.system && !r.missing) o.full++; by.set(r.chain, o); }
  const chains = [...by.values()].map(o => ({ ...o, avg_selling: Math.round(o.selling / o.stores * 10) / 10, avg_missing: o.system === null ? null : Math.round(o.missing / o.stores * 10) / 10, pct: o.system ? rate(o.selling, o.system * o.stores) : null }))
    .sort((a, b) => (b.system !== null) - (a.system !== null) || b.missing - a.missing);
  const names = Object.fromEntries(list.flatMap(x => x.missing.map(k => [k.sku, k.name])));
  return { as_of: c.as_of, rows, chains, names };
}

/** Danh sách đơn (PO) đã giao trong tháng. */
async function orders(db, { rep, chain, month }) {
  await biOrders.ensureTables(db);
  const last = (await db.get('SELECT MAX(day) AS d FROM bi_order_lines'))?.d;
  if (!last) return { empty: true, rows: [], months: [] };
  const top = String(last).slice(0, 7), months = Array.from({ length: 12 }, (_, i) => addYm(top, -i));
  if (month && !isYm(month)) throw bad('Tháng không hợp lệ');
  const ym = months.includes(month) ? month : top, sc = scope(rep, chain, CHAIN_OF_STORE);
  const lines = await db.all(`SELECT l.*, b.store_name, b.chain, r.name AS rep_name FROM bi_order_lines l JOIN bi_stores b ON b.store_code = l.store_code LEFT JOIN bi_reps r ON r.code = b.owner_rep
    WHERE l.day >= ? AND l.day < ? AND ${sc.sql}`, [`${ym}-01`, `${addYm(ym, 1)}-01`, ...sc.args]);
  const info = new Map(lines.map(l => [l.store_code, l]));
  const rows = biOrders.groupOrders(lines).map(o => { const s = info.get(o.store_code); return { store_code: o.store_code, store_name: s.store_name, chain: s.chain, rep_name: s.rep_name, po: o.po, day: o.day, deliveries: o.days.length, skus: o.skus, qty: o.qty, revenue: o.revenue, returned: o.returned, is_return: o.is_return }; });
  const real = rows.filter(r => !r.is_return);
  return { as_of: String(last).slice(0, 10), months, month: ym, rows, total: { orders: real.length, stores: new Set(real.map(r => r.store_code)).size, qty: sum(rows, r => r.qty), revenue: sum(rows, r => r.revenue), returned: sum(rows, r => r.returned) } };
}
/** Dòng hàng của một đơn trong tháng đang xem. */
async function orderlines(db, { rep, store, po, month, day }) {
  await biOrders.ensureTables(db);
  if (!store || (!po && !day)) throw bad('Thiếu điểm bán hoặc đơn hàng');
  if (po && !isYm(month)) throw bad('Tháng không hợp lệ');
  const sc = scope(rep, null, CHAIN_OF_STORE);
  const rows = await db.all(`SELECT l.sku, MAX(n.name) AS name, SUM(l.qty) AS qty, SUM(l.revenue) AS revenue FROM bi_order_lines l JOIN bi_stores b ON b.store_code = l.store_code LEFT JOIN bi_sku_names n ON n.sku = l.sku
    WHERE l.store_code = ? AND ${po ? 'l.po = ? AND l.day >= ? AND l.day < ?' : "l.po = '' AND l.day = ?"} AND ${sc.sql} GROUP BY l.sku ORDER BY revenue DESC`, [store, ...(po ? [po, `${month}-01`, `${addYm(month, 1)}-01`] : [day]), ...sc.args]);
  return { rows };
}

/** Giao hàng 90 ngày gần nhất theo hệ thống hoặc điểm bán, kèm danh sách vận đơn trễ. */
async function delivery(db, { rep, chain, group }) {
  await biOrders.ensureTables(db);
  const asOf = await biSync.deliveryAsOf(db);
  if (!asOf) return { empty: true, rows: [], late: [] };
  const from = new Date(Date.parse(asOf) - biSync.DELIVERY_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const CH = "COALESCE(b.chain, s.chain, '(không rõ)')", sc = scope(rep, chain, CH), byStore = group === 'store';
  const args = [from, ...sc.args], where = `s.ship_date >= ? AND ${sc.sql}${byStore ? ' AND b.store_code IS NOT NULL' : ''}`;
  const agg = await db.all(`SELECT ${byStore ? 's.store_code' : CH} AS key, ${byStore ? 'MAX(b.store_name)' : CH} AS name, MAX(${CH}) AS chain, COUNT(*) AS shipments,
      SUM(s.outcome = 'on_time') AS on_time, SUM(s.outcome = 'late_carrier') AS late_carrier, SUM(s.outcome = 'late_internal') AS late_internal, SUM(s.outcome = 'pending') AS pending, AVG(s.lead_days) AS lead
    FROM bi_shipments s LEFT JOIN bi_stores b ON b.store_code = s.store_code WHERE ${where} GROUP BY ${byStore ? 's.store_code' : CH}`, args);
  const shape = (r) => { const late = r.late_carrier + r.late_internal, done = r.shipments - r.pending; return { ...r, late, late_rate: rate(late, done), lead: r.lead === null || r.lead === undefined ? null : Math.round(r.lead * 10) / 10 }; };
  const rows = agg.map(shape).sort((a, b) => b.late - a.late || b.shipments - a.shipments);
  const late = await db.all(`SELECT s.tracking_code, s.po_ref, s.recipient, ${CH} AS chain, b.store_name, s.province, s.ship_date, s.due_date, s.delivered_date, s.outcome, s.lead_days
    FROM bi_shipments s LEFT JOIN bi_stores b ON b.store_code = s.store_code WHERE s.ship_date >= ? AND ${sc.sql} AND s.outcome IN ('late_carrier','late_internal') ORDER BY s.ship_date DESC, s.tracking_code`, args);
  const t = shape({ shipments: sum(rows, r => r.shipments), on_time: sum(rows, r => r.on_time), late_carrier: sum(rows, r => r.late_carrier), late_internal: sum(rows, r => r.late_internal), pending: sum(rows, r => r.pending),
    lead: (await db.get(`SELECT AVG(s.lead_days) AS v FROM bi_shipments s LEFT JOIN bi_stores b ON b.store_code = s.store_code WHERE ${where}`, args)).v });
  return { as_of: asOf, from, group: byStore ? 'store' : 'chain', total: t, rows, late };
}

const care = (db, q) => biCare.report(db, q);

// ───────────────────────────── Excel ─────────────────────────────

const my = (k) => k.split('-').reverse().join('/');
async function sheets(db, type, q) {
  if (type === 'targets') {
    const d = await targets(db, q); if (d.empty) throw bad('BI chưa có chỉ tiêu');
    return [{ name: 'Chi tieu', note: `Tháng ${my(d.month)}. Số liệu BI đến ${vn(d.as_of)}. Doanh thu tính cho sale đang phụ trách hiện tại.`,
      cols: [...(d.group === 'store' ? [['Mã', 14]] : []), [{ rep: 'Sale', chain: 'Hệ thống', store: 'Điểm bán' }[d.group], 40], ...(d.group === 'store' ? [['Hệ thống', 16]] : []), ['Chỉ tiêu', 16, 'n'], ['Thực hiện', 16, 'n'], ['% đạt', 10], ['Hơn/thiếu', 16, 'n']],
      rows: d.rows.map(r => [...(d.group === 'store' ? [r.key] : []), r.name, ...(d.group === 'store' ? [r.sub] : []), r.target || null, r.revenue, r.pct, r.target ? r.gap : null]) }];
  }
  if (type === 'skucover') {
    const d = await skucover(db, q), note = `Đang bán = có mua trong 90 ngày tính đến ${vn(d.as_of)}. Hệ thống = danh mục SKU của chuỗi trong BI.`;
    return [
      { name: 'Diem ban', note, cols: [['Mã', 14], ['Điểm bán', 40], ['Hệ thống', 16], ['Sale', 20], ['SKU hệ thống', 13, 'n'], ['Đang bán', 11, 'n'], ['Còn thiếu', 11, 'n'], ['% phủ', 10], ['Bán ngoài danh mục', 18, 'n']],
        rows: d.rows.map(r => [r.store_code, r.store_name, r.chain, r.rep_name, r.system, r.selling, r.system === null ? null : r.missing, r.pct, r.extra]) },
      { name: 'SKU con thieu', note, cols: [['Mã', 14], ['Điểm bán', 40], ['Hệ thống', 16], ['Sale', 20], ['SKU', 14], ['Tên SKU', 44], ['Số điểm cùng hệ thống đang bán', 28, 'n'], ['Mua lần cuối', 14]],
        rows: d.rows.flatMap(r => r.missing_skus.map(k => [r.store_code, r.store_name, r.chain, r.rep_name, k.sku, d.names[k.sku], k.selling, k.last_date ? vn(k.last_date) : 'Chưa mua trong 12 tháng'])) },
    ];
  }
  if (type === 'orders') {
    const d = await orders(db, q); if (d.empty) throw bad('Chưa có số liệu, cần đồng bộ từ BI trước');
    return [{ name: 'Don hang', note: `Đơn đã giao trong tháng ${my(d.month)}. Số liệu BI đến ${vn(d.as_of)}. Số lượng là số đã giao, BI không có số khách đặt.`,
      cols: [['Ngày', 12], ['PO', 24], ['Mã', 14], ['Điểm bán', 40], ['Hệ thống', 16], ['Sale', 20], ['Số SKU', 10, 'n'], ['SL giao', 12, 'n'], ['Trong đó trả lại', 14, 'n'], ['Doanh thu', 16, 'n'], ['Số lần giao', 12, 'n']],
      rows: d.rows.map(r => [vn(r.day), r.po, r.store_code, r.store_name, r.chain, r.rep_name, r.skus, r.qty, r.returned || null, r.revenue, r.deliveries]) }];
  }
  if (type === 'delivery') {
    const d = await delivery(db, q); if (d.empty) throw bad('Chưa có dữ liệu vận đơn');
    const L = { late_carrier: 'Nhất Tín giao trễ', late_internal: 'Chọn dịch vụ chưa phù hợp' }, note = `Vận đơn gửi từ ${vn(d.from)} đến ${vn(d.as_of)}.`;
    return [
      { name: 'Tong hop', note, cols: [[d.group === 'store' ? 'Điểm bán' : 'Hệ thống', 40], ['Vận đơn', 10, 'n'], ['Đúng hạn', 10, 'n'], ['Nhất Tín trễ', 13, 'n'], ['Chọn DV chưa phù hợp', 20, 'n'], ['Chưa có kết quả', 15, 'n'], ['% trễ', 10], ['Số ngày giao TB', 15]], rows: d.rows.map(r => [r.name, r.shipments, r.on_time, r.late_carrier, r.late_internal, r.pending, r.late_rate, r.lead]) },
      { name: 'Van don tre', note, cols: [['Mã vận đơn', 18], ['PO', 22], ['Nơi nhận', 40], ['Hệ thống', 16], ['Tỉnh', 18], ['Ngày gửi', 12], ['Hạn', 12], ['Ngày giao', 12], ['Nguyên nhân', 26]], rows: d.late.map(r => [r.tracking_code, r.po_ref, r.store_name || r.recipient, r.chain, r.province, vn(r.ship_date), vn(r.due_date), vn(r.delivered_date), L[r.outcome]]) },
    ];
  }
  if (type === 'care') {
    const d = await care(db, q); if (d.empty) throw bad('Chưa có dữ liệu viếng thăm, cần đồng bộ từ BI trước');
    const shop = d.group === 'shop';
    return [{ name: 'Cham soc', note: `Tháng ${my(d.month)}. Viếng thăm trong BI đến ${vn(d.as_of)}, hình đến ${vn(d.photo_as_of)}. Cuộc gọi lấy từ CRM.${d.has_plan ? '' : ' BI chưa có kế hoạch viếng thăm tháng này.'}`,
      cols: [...(shop ? [['Mã cửa hàng', 14]] : []), [{ rep: 'Người thực hiện', chain: 'Hệ thống', shop: 'Cửa hàng' }[d.group], 40], ...(shop ? [['Hệ thống', 16], ['Người trưng bày', 22], ['Mã CRM', 14], ['Ghé gần nhất', 13]] : [['Cửa hàng đã ghé', 16, 'n']]),
        ['Lượt ghé', 10, 'n'], ['Kế hoạch (lượt)', 15, 'n'], ...(shop ? [] : [['Cửa hàng có kế hoạch', 20, 'n'], ['Đã ghé đủ', 11, 'n'], ['Chưa ghé lần nào', 16, 'n'], ['Cửa hàng có hình', 16, 'n']]), ['Cuộc gọi', 10, 'n'], ['Gọi gặp được', 13, 'n']],
      rows: d.rows.map(r => [...(shop ? [r.key] : []), r.name, ...(shop ? [r.chain, r.rep_name, r.store_code, r.last_visit ? vn(r.last_visit) : 'Chưa ghé'] : [r.shops]), r.visits, d.has_plan ? r.plan_visits : null, ...(shop ? [] : [...(d.has_plan ? [r.plan_shops, r.plan_done, r.plan_none] : [null, null, null]), r.photo_shops]), r.calls, r.calls_ok]) }];
  }
  return baseSheets(db, type, q);
}

module.exports = { care, targets, skucover, orders, orderlines, delivery, sheets };
