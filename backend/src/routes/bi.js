const express = require('express');
const ExcelJS = require('exceljs');
const { getDb } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const { isConfigured, getConfig } = require('../services/powerbi');
const bi = require('../services/biSync');
const biSales = require('../services/biSales');
const biLoop = require('../services/biLoop');
const biInsights = require('../services/biInsights');
const biSkuOps = require('../services/biSkuOps');
const biReports = require('../services/biReports');
const biReportsMore = require('../services/biReportsMore');
const biOrders = require('../services/biOrders');
const biClosures = require('../services/biClosures');
const biCare = require('../services/biCare');

const REPORTS = { ...biReportsMore, sales: biReports.sales, frequency: biReports.frequency, debt: biReports.debt, invoices: biReports.invoices };
const REPORT_TYPES = ['sales', 'targets', 'orders', 'orderlines', 'skucover', 'frequency', 'delivery', 'care', 'debt', 'invoices'];

const router = express.Router();
const FU_PREFIX = '[BI nhắc đơn]';
const isSale = (u) => u.role === 'Sale' || u.role === 'Telesale';
const canManage = (u) => u.role === 'Admin' || u.role === 'Manager';
const fail = (res, err) => res.status(err.status && err.status < 500 ? err.status : 500).json({ message: err.message });

// Trạng thái cấu hình + lần đồng bộ gần nhất
router.get('/status', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const last = await db.get('SELECT * FROM bi_sync_log ORDER BY id DESC LIMIT 1');
    const lastOk = await db.get("SELECT * FROM bi_sync_log WHERE status='ok' ORDER BY id DESC LIMIT 1");
    const cnt = await db.get('SELECT COUNT(*) AS c FROM bi_stores');
    const ship = await db.get('SELECT COUNT(*) AS c FROM bi_shipments');
    res.json({
      shipments: ship.c,
      shipments_as_of: await bi.deliveryAsOf(db),
      configured: isConfigured(),
      missing: getConfig().missing,
      running: bi.isRunning(),
      stores: cnt.c,
      last_sync: last || null,
      last_ok: lastOk || null,
    });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Đồng bộ thủ công (Admin)
router.post('/sync', authenticate, authorize('Admin'), async (req, res) => {
  try {
    if (!isConfigured()) return res.status(400).json({ message: 'Chưa cấu hình Power BI trên server.', missing: getConfig().missing });
    const result = await bi.sync();
    res.json(result);
  } catch (err) { res.status(err.status && err.status < 600 ? 502 : 500).json({ message: err.message, hint: err.hint }); }
});

// Tổng hợp theo chuỗi
router.get('/channels', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const rows = (await db.all('SELECT * FROM bi_stores')).map(r => bi.decorateStore(r));
    const map = new Map();
    for (const s of rows) {
      const k = s.chain || '(không rõ)';
      if (!map.has(k)) map.set(k, { channel: k, stores: 0, revenue_12m: 0, 'Đúng nhịp': 0, 'Đến hạn': 0, 'Trễ đơn': 0, 'Ngưng đặt': 0, 'Ít dữ liệu': 0, 'Ngừng hoạt động': 0 });
      const c = map.get(k);
      c.stores++; c.revenue_12m += s.revenue_12m || 0; c[s.status]++;
    }
    const data = [...map.values()].sort((a, b) => b.revenue_12m - a.revenue_12m);
    res.json({ data });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Danh sách điểm bán + nhịp đặt đơn
router.get('/stores', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const { channel, status, q, rep } = req.query;
    const conds = [], params = [];
    if (channel) { conds.push('chain = ?'); params.push(channel); }
    if (q) { conds.push('(store_name LIKE ? OR store_code LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
    if (rep === '__none') conds.push('owner_rep IS NULL'); else if (rep) { conds.push('owner_rep = ?'); params.push(rep); }
    const rows = await db.all(`SELECT * FROM bi_stores ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}`, params);
    const { map: delivery, asOf } = await bi.deliveryByStore(db);
    const skuCounts = await biSales.skuCountsByStore(db);
    const reps = await biSales.repsMap(db);
    const debts = await biSales.debtByStore(db);
    await biLoop.ensureTables(db);
    const cover = await biOrders.coverageCounts(db), notes = await biOrders.latestNotes(db);
    const contacts = await biLoop.contactCounts(db), closures = await biClosures.activeMap(db), care = await biCare.summaryMap(db);
    // ghi chú và đơn cũ chỉ mở cho người phụ trách điểm bán (cùng quy tắc với canEditStore)
    const mine = canManage(req.user) || req.user.role === 'Telesale' ? null : await repOfUser(db, req.user) || '__nobody__';
    const canOpen = (r) => !mine || r.owner_rep === mine;
    const closureOf = (c, open) => (c ? { ...c, note: open ? c.note : null } : null);
    let data = rows.map(r => ({ ...bi.decorateStore(r), delivery: delivery.get(r.store_code) || null, sku: skuCounts.get(r.store_code) || null,
      rep_name: r.owner_rep ? reps.get(r.owner_rep) || r.owner_rep : null, contacts: contacts.get(r.store_code) || 0,
      coverage: cover.get(r.store_code) || null, can_open: canOpen(r), care: care.get(r.store_code) || null, closure: closureOf(closures.get(r.store_code), canOpen(r)), last_note: canOpen(r) ? notes.get(r.store_code) || null : null,
      debt: debts.get(r.store_code) ? { total: debts.get(r.store_code).total, overdue: debts.get(r.store_code).overdue } : null }));
    const summary = { total: data.length, 'Đúng nhịp': 0, 'Đến hạn': 0, 'Trễ đơn': 0, 'Ngưng đặt': 0, 'Ít dữ liệu': 0, 'Ngừng hoạt động': 0 };
    data.forEach(s => { summary[s.status]++; });
    if (status) data = data.filter(s => s.status === status);
    data.sort(bi.sortStores);
    res.json({ data, summary, close_reasons: biClosures.REASONS, reps: [...reps].map(([code, name]) => ({ code, name })), delivery_as_of: asOf, delivery_window_days: bi.DELIVERY_WINDOW_DAYS });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Điểm bán của chuỗi gắn với một khách CRM
router.get('/customers/:id', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const c = await db.get('SELECT customer_id, customer_name, chain_system, bi_channel FROM customers WHERE customer_id = ?', [req.params.id]);
    if (!c) return res.status(404).json({ message: 'Không tìm thấy khách hàng' });
    const known = await bi.knownChannels();
    const { channels, linked_by } = bi.resolveChannels(c, known);
    let stores = [];
    const { map: delivery, asOf } = await bi.deliveryByStore(db);
    if (channels.length) {
      const rows = await db.all(`SELECT * FROM bi_stores WHERE chain IN (${channels.map(() => '?').join(',')})`, channels);
      const skuCounts = await biSales.skuCountsByStore(db);
      stores = rows.map(r => ({ ...bi.decorateStore(r), delivery: delivery.get(r.store_code) || null, sku: skuCounts.get(r.store_code) || null })).sort(bi.sortStores);
    }
    const summary = { total: stores.length, revenue_12m: 0, 'Đúng nhịp': 0, 'Đến hạn': 0, 'Trễ đơn': 0, 'Ngưng đặt': 0, 'Ít dữ liệu': 0, 'Ngừng hoạt động': 0 };
    stores.forEach(s => { summary[s.status]++; summary.revenue_12m += s.revenue_12m || 0; });
    const { summary: delivery_summary } = await bi.deliveryByChains(db, channels);
    res.json({ chain_system: c.chain_system, bi_channel: c.bi_channel, channels, linked_by, known_channels: known, summary, stores,
      delivery_summary, delivery_as_of: asOf, delivery_window_days: bi.DELIVERY_WINDOW_DAYS });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Danh sách vận đơn: lọc theo chuỗi (channels=A,B), điểm bán (store_code), chỉ giao trễ (only_late=1)
router.get('/shipments', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const { store_code, only_late } = req.query;
    const channels = String(req.query.channels || '').split(',').map(s => s.trim()).filter(Boolean);
    const limit = Math.min(Number(req.query.limit) || 40, 200);
    const conds = [], params = [];
    if (store_code) { conds.push('s.store_code = ?'); params.push(store_code); }
    else if (channels.length) { conds.push(`s.chain IN (${channels.map(() => '?').join(',')})`); params.push(...channels); }
    else return res.status(400).json({ message: 'Cần chỉ định store_code hoặc channels' });
    if (only_late === '1') conds.push("s.outcome IN ('late_carrier','late_internal')");
    const rows = await db.all(`SELECT s.tracking_code, s.po_ref, s.chain, s.store_code, s.match_type, s.recipient, s.province, s.service,
        s.ship_date, s.due_date, s.delivered_date, s.status_raw, s.outcome, s.lead_days, s.fee, b.store_name
      FROM bi_shipments s LEFT JOIN bi_stores b ON b.store_code = s.store_code
      WHERE ${conds.join(' AND ')} ORDER BY s.ship_date DESC, s.tracking_code DESC LIMIT ?`, [...params, limit]);
    res.json({ data: rows, as_of: await bi.deliveryAsOf(db) });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// SKU của một điểm bán: SKU đang bán / chậm / giảm / mới + SKU chuỗi bán mà điểm này chưa mua
router.get('/stores/:code/skus', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const r = await biSales.storeSkus(db, req.params.code);
    if (!r) return res.status(404).json({ message: 'Không tìm thấy điểm bán' });
    res.json(r);
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// SKU theo chuỗi (channels=A,B): độ phủ, SKU chậm theo số điểm bán
router.get('/skus', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const channels = String(req.query.channels || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!channels.length) return res.status(400).json({ message: 'Cần chỉ định channels' });
    res.json(await biSales.chainSkus(db, channels));
  } catch (err) { res.status(500).json({ message: err.message }); }
});

const repOfUser = (db, user) => biSales.repOfUser(db, user);

// Doanh thu & chỉ tiêu theo sale (sale = người phụ trách điểm bán). Sale/Telesale chỉ thấy phần của chính mình.
router.get('/sales/kpi', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const result = await biSales.saleKpi(db, req.query.month);
    const users = await db.all("SELECT user_id, full_name, role, bi_rep FROM users WHERE status = 'Active'");
    const reps = await biSales.repsMap(db);
    const userOf = new Map();
    for (const u of users) {
      const rep = (u.bi_rep && reps.has(u.bi_rep)) ? u.bi_rep : biSales.matchRepByName(reps, u.full_name);
      if (rep && !userOf.has(rep)) userOf.set(rep, { user_id: u.user_id, full_name: u.full_name, linked_by: u.bi_rep ? 'manual' : 'auto' });
    }
    let data = result.data.map(d => ({ ...d, crm_user: d.rep ? userOf.get(d.rep) || null : null }));
    if (isSale(req.user)) {
      const mine = await repOfUser(db, req.user);
      data = data.filter(d => mine && d.rep === mine);
    }
    const total = data.reduce((a, d) => ({ revenue_month: a.revenue_month + d.revenue_month, target: a.target + (d.target || 0) }), { revenue_month: 0, target: 0 });
    res.json({ month: result.month, months: result.months, data, total,
      reps: req.user.role === 'Admin' ? [...reps].map(([code, name]) => ({ code, name })) : undefined, users: req.user.role === 'Admin' ? users : undefined });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Điểm bán của một sale (rep rỗng = chưa gán sale)
router.get('/sales/stores', authenticate, async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    let rep = req.query.rep || null;
    if (isSale(req.user)) { rep = await repOfUser(db, req.user); if (!rep) return res.json({ month: req.query.month, data: [] }); }
    res.json(await biSales.saleStores(db, rep, req.query.month));
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Admin chọn tay sale BI cho user CRM (rep rỗng = quay về tự khớp theo tên)
router.put('/users/:id/rep', authenticate, authorize('Admin'), async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const rep = req.body.rep ? String(req.body.rep).trim() : null;
    if (rep && !(await biSales.repsMap(db)).has(rep)) return res.status(400).json({ message: 'Sale BI không hợp lệ' });
    await db.run('UPDATE users SET bi_rep = ? WHERE user_id = ?', [rep, req.params.id]);
    res.json({ message: 'Đã lưu liên kết sale BI' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Gán / đổi sale phụ trách điểm bán (Admin, Manager). rep rỗng = bỏ gán tay, quay về dữ liệu BI.
router.put('/stores/:code/owner', authenticate, authorize('Admin', 'Manager'), async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const r = await biSales.setStoreOwner(db, req.params.code, req.body.rep ? String(req.body.rep).trim() : null, req.user.user_id);
    res.json({ message: 'Đã lưu sale phụ trách', ...r });
  } catch (err) { fail(res, err); }
});

// Gán hàng loạt: { codes: [...], rep }
router.put('/stores-owner/bulk', authenticate, authorize('Admin', 'Manager'), async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const codes = Array.isArray(req.body.codes) ? req.body.codes.slice(0, 500) : [];
    if (!codes.length) return res.status(400).json({ message: 'Chưa chọn điểm bán' });
    for (const code of codes) await biSales.setStoreOwner(db, String(code), req.body.rep ? String(req.body.rep).trim() : null, req.user.user_id);
    res.json({ message: `Đã gán ${codes.length} điểm bán` });
  } catch (err) { fail(res, err); }
});

// ── SĐT / người liên hệ của điểm bán
const canEditStore = async (db, user, code) => {
  if (canManage(user)) return true;
  const mine = await repOfUser(db, user);
  const s = await db.get('SELECT owner_rep FROM bi_stores WHERE store_code = ?', [code]);
  return !!(s && (user.role === 'Telesale' || (mine && s.owner_rep === mine)));
};
const prep = async () => { await bi.ensureTables(); const db = await getDb(); await biCare.ensureTables(db); return db; };
router.get('/stores/:code/brief', authenticate, async (req, res) => {
  try { const db = await prep(); res.json(await biLoop.storeBrief(db, req.params.code)); } catch (err) { fail(res, err); }
});

// Gợi ý SĐT từ danh mục khách hàng CRM: khớp theo tên/địa chỉ với điểm bán (hoặc tìm theo q). Sale chỉ thấy khách mình phụ trách.
router.get('/stores/:code/customer-suggestions', authenticate, async (req, res) => {
  try {
    const db = await prep();
    const store = await db.get('SELECT store_name, chain FROM bi_stores WHERE store_code = ?', [req.params.code]);
    if (!store) return res.status(404).json({ message: 'Không tìm thấy điểm bán' });
    const conds = ["phone IS NOT NULL AND phone <> ''"], params = [];
    if (req.user.role === 'Sale') { conds.push('assigned_sale_id = ?'); params.push(req.user.user_id); }
    const q = String(req.query.q || '').trim();
    if (q) { conds.push('(customer_name LIKE ? OR phone LIKE ? OR address LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const rows = await db.all(`SELECT customer_id, customer_name, phone, address, chain_system FROM customers WHERE ${conds.join(' AND ')} LIMIT 2000`, params);
    const toks = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
    const st = new Set(toks(store.store_name));
    const known = await bi.knownChannels();
    const scored = rows.map(c => {
      const ct = toks(c.customer_name + ' ' + (c.address || ''));
      let score = ct.filter(w => st.has(w)).length;
      const ch = bi.resolveChannels({ chain_system: c.chain_system, bi_channel: null }, known).channels;
      if (ch.includes(store.chain)) score += 2;
      return { ...c, score };
    }).filter(c => q || c.score >= 2).sort((a, b) => b.score - a.score).slice(0, 8);
    res.json({ data: scored });
  } catch (err) { fail(res, err); }
});

router.get('/stores/:code/contacts', authenticate, async (req, res) => {
  try { const db = await prep(); res.json({ data: await biLoop.listContacts(db, req.params.code) }); }
  catch (err) { fail(res, err); }
});
router.post('/stores/:code/contacts', authenticate, async (req, res) => {
  try {
    const db = await prep();
    if (!(await canEditStore(db, req.user, req.params.code))) return res.status(403).json({ message: 'Bạn không phụ trách điểm bán này' });
    res.status(201).json(await biLoop.addContact(db, req.params.code, req.body || {}, req.user.user_id));
  } catch (err) { fail(res, err); }
});
router.put('/contacts/:id', authenticate, async (req, res) => {
  try {
    const db = await prep();
    const cur = await db.get('SELECT store_code FROM bi_store_contacts WHERE id = ?', [req.params.id]);
    if (cur && !(await canEditStore(db, req.user, cur.store_code))) return res.status(403).json({ message: 'Bạn không phụ trách điểm bán này' });
    await biLoop.updateContact(db, req.params.id, req.body || {}); res.json({ message: 'Đã lưu' });
  } catch (err) { fail(res, err); }
});
router.delete('/contacts/:id', authenticate, async (req, res) => {
  try {
    const db = await prep();
    const cur = await db.get('SELECT store_code FROM bi_store_contacts WHERE id = ?', [req.params.id]);
    if (cur && !(await canEditStore(db, req.user, cur.store_code))) return res.status(403).json({ message: 'Bạn không phụ trách điểm bán này' });
    await biLoop.deleteContact(db, req.params.id); res.json({ message: 'Đã xóa' });
  } catch (err) { fail(res, err); }
});

// Lựa chọn cho bộ lọc sale / hệ thống dùng chung các trang. Sale chỉ thấy hệ thống của điểm mình phụ trách.
router.get('/filters', authenticate, async (req, res) => {
  try {
    const db = await prep();
    const all = canManage(req.user) || req.query.all === '1';   // trang Nhịp đặt đơn cho mọi người xem tất cả điểm bán
    const { rep } = all ? { rep: null } : await scopeRep(db, req);
    const rows = await db.all(`SELECT chain, owner_rep, COUNT(*) AS n FROM bi_stores WHERE chain IS NOT NULL ${rep ? 'AND owner_rep = ?' : ''} GROUP BY chain, owner_rep ORDER BY chain`, rep ? [rep] : []);
    const by = new Map();
    for (const r of rows) { const c = by.get(r.chain) || { chain: r.chain, stores: 0, reps: {} }; c.stores += r.n; c.reps[r.owner_rep || '__none'] = r.n; by.set(r.chain, c); }
    res.json({ chains: [...by.values()], reps: all ? [...await biSales.repsMap(db)].map(([code, name]) => ({ code, name })) : undefined });
  } catch (err) { fail(res, err); }
});

// ── Lịch sử đơn theo PO + ghi chú điểm bán
const storeGuard = (h) => async (req, res) => {
  try {
    const db = await prep();
    if (!(await canEditStore(db, req.user, req.params.code))) return res.status(403).json({ message: 'Bạn không phụ trách điểm bán này' });
    await h(db, req, res);
  } catch (err) { fail(res, err); }
};
router.get('/stores/:code/orders', authenticate, storeGuard(async (db, req, res) => res.json(await biOrders.storeOrders(db, req.params.code))));
router.get('/stores/:code/notes', authenticate, storeGuard(async (db, req, res) => res.json({ data: await biOrders.listNotes(db, req.params.code), results: biLoop.RESULTS })));
router.post('/stores/:code/notes', authenticate, storeGuard(async (db, req, res) => res.status(201).json(await biOrders.addNote(db, req.params.code, req.body?.note, req.user.user_id))));
// Viếng thăm, hình trưng bày (BI) và cuộc gọi (CRM)
router.get('/stores/:code/care', authenticate, storeGuard(async (db, req, res) => res.json(await biCare.storeCare(db, req.params.code))));
router.get('/care/shops/:shop', authenticate, async (req, res) => {
  try {
    const db = await prep(), mine = canManage(req.user) ? null : await repOfUser(db, req.user);
    // Telesale được mở mọi điểm bán nên cũng xem được mọi cửa hàng
    res.json(await biCare.shopCare(db, req.params.shop, canManage(req.user) || req.user.role === 'Telesale' ? null : mine || '__nobody__'));
  } catch (err) { fail(res, err); }
});
router.delete('/notes/:id', authenticate, async (req, res) => {
  try { const db = await prep(); await biOrders.deleteNote(db, req.params.id, req.user, canManage(req.user)); res.json({ message: 'Đã xóa' }); } catch (err) { fail(res, err); }
});

// ── Việc nhắc đơn
// Sale: chỉ việc của điểm bán mình phụ trách. Telesale: của mình nếu đã liên kết sale BI, chưa liên kết thì xem tất cả. Admin/Manager: tất cả, lọc theo rep.
async function scopeRep(db, req) {
  if (canManage(req.user)) return { rep: req.query.rep && req.query.rep !== '__none' ? String(req.query.rep) : null, onlyUnassigned: req.query.rep === '__none' };
  const mine = await repOfUser(db, req.user);
  if (mine) return { rep: mine };
  if (req.user.role === 'Telesale') return { rep: null };
  return { rep: '__nobody__' };
}
router.get('/tasks', authenticate, async (req, res) => {
  try {
    const db = await prep();
    const scope = await scopeRep(db, req);
    const data = await biLoop.listTasks(db, { ...scope, status: req.query.status || 'open', q: req.query.q || null, chain: req.query.chain ? String(req.query.chain) : null });
    res.json({ data, results: biLoop.RESULTS, close_reasons: biClosures.REASONS, mine: scope.rep && scope.rep !== '__nobody__' ? scope.rep : null, quota: biLoop.DAILY_QUOTA });
  } catch (err) { fail(res, err); }
});
// ── Điểm bán ngừng hoạt động: người phụ trách đề xuất, Manager/Admin duyệt
router.get('/closures', authenticate, async (req, res) => {
  try {
    const db = await prep(), scope = await scopeRep(db, req);
    res.json({ unlinked: scope.rep === '__nobody__' || undefined, ...await biClosures.overview(db, { ...scope, chain: req.query.chain ? String(req.query.chain) : null, q: req.query.q ? String(req.query.q) : null }) });
  } catch (err) { fail(res, err); }
});
router.post('/stores/:code/closure', authenticate, storeGuard(async (db, req, res) => res.status(201).json(await biClosures.request(db, req.params.code, req.body || {}, req.user, canManage(req.user)))));
router.post('/stores/:code/keep', authenticate, storeGuard(async (db, req, res) => res.status(201).json(await biClosures.keep(db, req.params.code, req.body?.note, req.user))));
const closureAct = (h) => async (req, res) => { try { res.json(await h(await prep(), req)); } catch (err) { fail(res, err); } };
router.post('/closures/:id/approve', authenticate, authorize('Admin', 'Manager'), closureAct((db, req) => biClosures.decide(db, req.params.id, true, req.body?.note, req.user)));
router.post('/closures/:id/reject', authenticate, authorize('Admin', 'Manager'), closureAct((db, req) => biClosures.decide(db, req.params.id, false, req.body?.note, req.user)));
router.post('/closures/:id/reopen', authenticate, authorize('Admin', 'Manager'), closureAct((db, req) => biClosures.reopen(db, req.params.id, req.user)));
router.post('/closures/:id/cancel', authenticate, closureAct((db, req) => biClosures.cancel(db, req.params.id, req.user, canManage(req.user))));

// Nhận định: Sale/Telesale chỉ thấy điểm bán của mình; tài khoản chưa liên kết sale BI thì không có dữ liệu.
router.get('/insights', authenticate, async (req, res) => {
  try {
    const db = await prep();
    let rep = null;
    if (canManage(req.user)) rep = req.query.rep ? String(req.query.rep) : null;
    else { rep = await repOfUser(db, req.user); if (!rep) return res.json({ unlinked: true, insights: [], kpi: [] }); }
    res.json(await biInsights.build(db, { rep, chain: req.query.chain ? String(req.query.chain) : null }));
  } catch (err) { fail(res, err); }
});
// SKU cần chào: sắp mất + chào thêm. Quyền xem giống Nhận định; ghi "đã chào" theo quyền với từng điểm bán.
router.get('/sku-ops', authenticate, async (req, res) => {
  try {
    const db = await prep();
    let rep = null;
    if (canManage(req.user)) rep = req.query.rep ? String(req.query.rep) : null;
    else { rep = await repOfUser(db, req.user); if (!rep) return res.json({ unlinked: true, risk: [], add: [], chain_wide: [] }); }
    const reps = canManage(req.user) ? [...await biSales.repsMap(db)].map(([code, name]) => ({ code, name })) : undefined;
    res.json({ ...await biSkuOps.list(db, { rep, chain: req.query.chain ? String(req.query.chain) : null }), reps });
  } catch (err) { fail(res, err); }
});
// Báo cáo BI. Sale/Telesale luôn bị giới hạn theo điểm bán của mình, dù gửi rep nào lên.
async function reportQuery(db, req) {
  const s = (k) => (typeof req.query[k] === 'string' && req.query[k] ? req.query[k] : null);
  const rep = canManage(req.user) ? s('rep') : await repOfUser(db, req.user);
  if (!rep && !canManage(req.user)) return null;
  return { rep, month: s('month'), period: s('period'), group: s('group'), chain: s('chain'), store: s('store'), grp: s('grp'), po: s('po'), day: s('day') };
}
router.get('/reports/:type', authenticate, async (req, res) => {
  try {
    const { type } = req.params;
    if (!REPORT_TYPES.includes(type)) return res.status(404).json({ message: 'Không có báo cáo này' });
    const db = await prep();
    const q = await reportQuery(db, req);
    if (!q) return res.json({ unlinked: true, rows: [] });
    const reps = canManage(req.user) ? [...await biSales.repsMap(db)].map(([code, name]) => ({ code, name })) : undefined;
    res.json({ ...await REPORTS[type](db, q), reps });
  } catch (err) { fail(res, err); }
});
router.get('/reports/:type/export', authenticate, async (req, res) => {
  try {
    const db = await prep();
    const q = await reportQuery(db, req);
    if (!q) return res.status(403).json({ message: 'Tài khoản chưa liên kết với sale trong BI' });
    const wb = new ExcelJS.Workbook();
    for (const s of await biReportsMore.sheets(db, req.params.type, q)) {
      const ws = wb.addWorksheet(s.name, { views: [{ state: 'frozen', ySplit: 2 }] });
      ws.addRow([s.note]).font = { italic: true, color: { argb: 'FF6B7280' } };
      const head = ws.addRow(s.cols.map(c => c[0]));
      head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } }; });
      s.cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[1]; if (c[2] === 'n') ws.getColumn(i + 1).numFmt = '#,##0'; });
      ws.addRows(s.rows);
      ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: s.cols.length } };
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=bao_cao_bi.xlsx');
    res.end(Buffer.from(await wb.xlsx.writeBuffer()));
  } catch (err) { fail(res, err); }
});
const offerBody = async (db, req) => {
  const store_code = String(req.body?.store_code || ''), sku = String(req.body?.sku || '');
  if (!store_code || !sku) throw Object.assign(new Error('Thiếu điểm bán hoặc SKU'), { status: 400 });
  if (!(await canEditStore(db, req.user, store_code))) throw Object.assign(new Error('Bạn không phụ trách điểm bán này'), { status: 403 });
  return { store_code, sku, user_id: req.user.user_id };
};
router.post('/sku-ops/offer', authenticate, async (req, res) => {
  try { const db = await prep(); res.status(201).json(await biSkuOps.offer(db, await offerBody(db, req))); } catch (err) { fail(res, err); }
});
router.post('/sku-ops/undo', authenticate, async (req, res) => {
  try { const db = await prep(); await biSkuOps.undoOffer(db, await offerBody(db, req)); res.json({ ok: true }); } catch (err) { fail(res, err); }
});
router.post('/tasks/care', authenticate, authorize('Admin', 'Manager'), async (req, res) => {
  try { const db = await prep(); res.status(201).json(await biLoop.createCareTasks(db, Array.isArray(req.body?.codes) ? req.body.codes : [], req.body?.reason)); }
  catch (err) { fail(res, err); }
});
router.get('/tasks/summary', authenticate, async (req, res) => {
  try {
    const db = await prep();
    const scope = await scopeRep(db, req);
    if (scope.rep === '__nobody__') return res.json({ open: 0, fresh: 0, callback_due: 0, no_phone: 0 });
    res.json(await biLoop.summary(db, { ...scope, withPending: canManage(req.user) && !scope.rep && !scope.onlyUnassigned }));
  } catch (err) { fail(res, err); }
});
router.post('/tasks/generate', authenticate, authorize('Admin', 'Manager'), async (req, res) => {
  try {
    const db = await prep();
    res.json(await biLoop.generate(db, { dry: req.query.dry === '1' || req.body?.dry === true }));
  } catch (err) { fail(res, err); }
});
async function taskGuard(db, req, id) {
  const t = await db.get('SELECT r.id, s.owner_rep FROM bi_reminders r JOIN bi_stores s ON s.store_code = r.store_code WHERE r.id = ?', [id]);
  if (!t) throw Object.assign(new Error('Không tìm thấy việc nhắc'), { status: 404 });
  if (canManage(req.user)) return;
  const mine = await repOfUser(db, req.user);
  if (req.user.role === 'Telesale' && !mine) return;
  if (!mine || t.owner_rep !== mine) throw Object.assign(new Error('Việc này không thuộc điểm bán bạn phụ trách'), { status: 403 });
}
router.post('/tasks/:id/log', authenticate, async (req, res) => {
  try {
    const db = await prep();
    await taskGuard(db, req, req.params.id);
    res.json(await biLoop.logResult(db, req.params.id, req.user, req.body || {}, canManage(req.user)));
  } catch (err) { fail(res, err); }
});
router.post('/tasks/:id/dismiss', authenticate, async (req, res) => {
  try {
    const db = await prep();
    await taskGuard(db, req, req.params.id);
    await biLoop.dismiss(db, req.params.id, req.user.user_id, req.body?.note); res.json({ message: 'Đã bỏ qua' });
  } catch (err) { fail(res, err); }
});
router.get('/loop/stats', authenticate, authorize('Admin', 'Manager'), async (req, res) => {
  try { const db = await prep(); res.json(await biLoop.loopStats(db, { days: Math.min(Number(req.query.days) || 60, 365) })); }
  catch (err) { fail(res, err); }
});

// Chọn tay kênh BI cho khách (để trống = tự khớp theo chain_system)
router.put('/customers/:id/channel', authenticate, async (req, res) => {
  try {
    const db = await getDb();
    const c = await db.get('SELECT customer_id, assigned_sale_id FROM customers WHERE customer_id = ?', [req.params.id]);
    if (!c) return res.status(404).json({ message: 'Không tìm thấy khách hàng' });
    if (isSale(req.user) && c.assigned_sale_id !== req.user.user_id) return res.status(403).json({ message: 'Bạn không có quyền sửa khách hàng này' });
    const known = await bi.knownChannels();
    const list = (Array.isArray(req.body.channels) ? req.body.channels : []).map(s => String(s).trim()).filter(Boolean);
    const bad = list.filter(x => !known.includes(x));
    if (bad.length) return res.status(400).json({ message: `Kênh BI không hợp lệ: ${bad.join(', ')}` });
    await db.run('UPDATE customers SET bi_channel = ?, updated_at = CURRENT_TIMESTAMP WHERE customer_id = ?', [list.length ? list.join(',') : null, req.params.id]);
    res.json({ message: 'Đã lưu liên kết kênh BI' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Sinh follow-up nhắc đơn cho người phụ trách. ?dry=1 chỉ xem trước.
router.post('/generate-followups', authenticate, authorize('Admin', 'Manager'), async (req, res) => {
  try {
    await bi.ensureTables();
    const db = await getDb();
    const dry = req.query.dry === '1' || req.body?.dry === true;
    const known = await bi.knownChannels();
    const customers = await db.all(`SELECT customer_id, customer_name, chain_system, bi_channel, assigned_sale_id, area_id
      FROM customers WHERE (chain_system IS NOT NULL AND chain_system != '') OR (bi_channel IS NOT NULL AND bi_channel != '')`);
    const today = new Date().toISOString().slice(0, 10);
    const created = [], skipped = [];

    for (const c of customers) {
      if (req.user.role === 'Manager' && c.area_id !== req.user.area_id) continue;
      const { channels } = bi.resolveChannels(c, known);
      if (!channels.length) continue;
      if (!c.assigned_sale_id) { skipped.push({ customer_id: c.customer_id, name: c.customer_name, reason: 'Chưa có sale phụ trách' }); continue; }

      const rows = await db.all(`SELECT * FROM bi_stores WHERE chain IN (${channels.map(() => '?').join(',')})`, channels);
      const due = rows.map(r => bi.decorateStore(r)).filter(s => ['Đến hạn', 'Trễ đơn'].includes(s.status)).sort(bi.sortStores);
      if (!due.length) continue;

      const open = await db.get("SELECT followup_id FROM follow_ups WHERE customer_id = ? AND status = 'Chưa xử lý' AND content LIKE ?", [c.customer_id, `${FU_PREFIX}%`]);
      if (open) { skipped.push({ customer_id: c.customer_id, name: c.customer_name, reason: 'Đã có follow-up nhắc đơn chưa xử lý' }); continue; }

      const top = due.slice(0, 5).map(s => `${s.store_name} (${s.status}${s.days_overdue ? ` ${s.days_overdue} ngày` : ''}, chu kỳ ~${Math.round(s.cycle_days)} ngày)`).join('; ');
      // Kèm tình hình giao hàng của chuỗi (để telesale biết có cần xin lỗi/báo lịch trước khi nhắc đặt)
      const { summary: dl } = await bi.deliveryByChains(db, channels);
      const lateNote = dl && (dl.late_carrier + dl.late_internal) > 0
        ? ` Giao hàng ${bi.DELIVERY_WINDOW_DAYS} ngày gần nhất: ${dl.late_carrier + dl.late_internal}/${dl.shipments - dl.pending} vận đơn trễ hạn.` : '';
      const content = `${FU_PREFIX} ${due.length} điểm bán ${channels.join('/')} đến hạn/trễ đơn: ${top}${due.length > 5 ? `; … +${due.length - 5} điểm khác` : ''}.${lateNote}`;
      created.push({ customer_id: c.customer_id, name: c.customer_name, stores: due.length });
      if (!dry) {
        await db.run("INSERT INTO follow_ups (customer_id,sale_id,follow_up_date,follow_up_type,content,status) VALUES (?,?,?,?,?,'Chưa xử lý')",
          [c.customer_id, c.assigned_sale_id, today, 'Gọi điện', content]);
      }
    }
    res.json({ dry, created: created.length, details: created, skipped });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

module.exports = router;
