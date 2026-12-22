// Vòng khép kín nhắc đơn:  điểm bán đến hạn/trễ đơn → việc nhắc giao đúng sale → gọi theo SĐT của điểm bán
// → ghi kết quả → khi BI ghi nhận đơn mới sau ngày nhắc thì việc tự đóng "Đã ra đơn" (đo hiệu quả).

const biSync = require('./biSync');
const biSales = require('./biSales');
const { bulk } = require('./dbBulk');

const OPEN = ['Mới', 'Đã liên hệ'];
const RESULTS = {
  hen_dat: 'Hẹn sẽ đặt',
  da_dat: 'Đã đặt đơn',
  chua_can: 'Chưa cần đặt (còn hàng)',
  goi_lai: 'Hẹn gọi lại',
  khong_nghe: 'Không liên lạc được',
  tu_choi: 'Từ chối / ngưng nhập',
};
const REMIND_STATUSES = ['Đến hạn', 'Trễ đơn'];
const today = () => new Date().toISOString().slice(0, 10);

let ensured = null;
function ensureTables(db) {
  if (ensured) return ensured;
  ensured = (async () => {
    await biSales.ensureTables(db);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_store_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, store_code TEXT NOT NULL, name TEXT, phone TEXT NOT NULL, role TEXT,
      is_primary INTEGER DEFAULT 0, note TEXT, created_by INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_contacts_store ON bi_store_contacts(store_code)');
    await db.run(`CREATE TABLE IF NOT EXISTS bi_reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, store_code TEXT NOT NULL, rep TEXT,
      created_date DATE NOT NULL, status TEXT NOT NULL DEFAULT 'Mới',
      reason TEXT, days_overdue INTEGER, last_order_at_create DATE,
      contacted_at DATETIME, contacted_by INTEGER, result TEXT, note TEXT, callback_date DATE,
      order_date DATE, closed_at DATETIME)`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_rem_store ON bi_reminders(store_code, status)');
  })().catch(e => { ensured = null; throw e; });
  return ensured;
}

// ───────────────────────────── liên hệ điểm bán ─────────────────────────────

const cleanPhone = (p) => String(p || '').replace(/[^\d+]/g, '');
const validPhone = (p) => /^\+?\d{8,13}$/.test(cleanPhone(p));

async function listContacts(db, code) {
  return db.all('SELECT id, store_code, name, phone, role, is_primary, note FROM bi_store_contacts WHERE store_code = ? ORDER BY is_primary DESC, id', [code]);
}

async function addContact(db, code, c, userId) {
  const store = await db.get('SELECT 1 AS x FROM bi_stores WHERE store_code = ?', [code]);
  if (!store) throw httpErr(404, 'Không tìm thấy điểm bán');
  if (!validPhone(c.phone)) throw httpErr(400, 'Số điện thoại không hợp lệ');
  const phone = cleanPhone(c.phone);
  const dup = await db.get('SELECT id FROM bi_store_contacts WHERE store_code = ? AND phone = ?', [code, phone]);
  if (dup) throw httpErr(409, 'Số này đã có ở điểm bán');
  const has = await db.get('SELECT COUNT(*) AS n FROM bi_store_contacts WHERE store_code = ?', [code]);
  const primary = c.is_primary || !has.n ? 1 : 0;
  if (primary) await db.run('UPDATE bi_store_contacts SET is_primary = 0 WHERE store_code = ?', [code]);
  const r = await db.run('INSERT INTO bi_store_contacts (store_code, name, phone, role, is_primary, note, created_by) VALUES (?,?,?,?,?,?,?)',
    [code, (c.name || '').trim() || null, phone, (c.role || '').trim() || null, primary, (c.note || '').trim() || null, userId || null]);
  return { id: r.lastID };
}

async function updateContact(db, id, c) {
  const cur = await db.get('SELECT * FROM bi_store_contacts WHERE id = ?', [id]);
  if (!cur) throw httpErr(404, 'Không tìm thấy liên hệ');
  const phone = c.phone != null ? cleanPhone(c.phone) : cur.phone;
  if (!validPhone(phone)) throw httpErr(400, 'Số điện thoại không hợp lệ');
  if (c.is_primary) await db.run('UPDATE bi_store_contacts SET is_primary = 0 WHERE store_code = ?', [cur.store_code]);
  await db.run('UPDATE bi_store_contacts SET name=?, phone=?, role=?, note=?, is_primary=? WHERE id=?',
    [c.name != null ? (c.name.trim() || null) : cur.name, phone, c.role != null ? (c.role.trim() || null) : cur.role,
      c.note != null ? (c.note.trim() || null) : cur.note, c.is_primary ? 1 : (c.is_primary === false ? 0 : cur.is_primary), id]);
  return cur.store_code;
}

async function deleteContact(db, id) {
  const cur = await db.get('SELECT store_code, is_primary FROM bi_store_contacts WHERE id = ?', [id]);
  if (!cur) throw httpErr(404, 'Không tìm thấy liên hệ');
  await db.run('DELETE FROM bi_store_contacts WHERE id = ?', [id]);
  if (cur.is_primary) await db.run('UPDATE bi_store_contacts SET is_primary = 1 WHERE id = (SELECT id FROM bi_store_contacts WHERE store_code = ? ORDER BY id LIMIT 1)', [cur.store_code]);
  return cur.store_code;
}

/** Số liên hệ từng điểm bán (để hiện cảnh báo "chưa có SĐT"). */
async function contactCounts(db) {
  await ensureTables(db);
  return new Map((await db.all('SELECT store_code, COUNT(*) AS n FROM bi_store_contacts GROUP BY store_code')).map(r => [r.store_code, r.n]));
}

function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }

// ───────────────────────────── việc nhắc đơn ─────────────────────────────

/** Đóng các việc nhắc mà BI đã ghi nhận đơn mới sau ngày nhắc → "Đã ra đơn". Chạy sau mỗi lần đồng bộ và khi mở danh sách. */
async function reconcile(db) {
  await ensureTables(db);
  const open = await db.all(`SELECT r.id, r.created_date, s.last_order FROM bi_reminders r JOIN bi_stores s ON s.store_code = r.store_code
    WHERE r.status IN ('Mới','Đã liên hệ') AND s.last_order IS NOT NULL AND s.last_order >= r.created_date`);
  const now = new Date().toISOString();
  await bulk(db, "UPDATE bi_reminders SET status='Đã ra đơn', order_date=?, closed_at=? WHERE id=?", open.map(r => [String(r.last_order).slice(0, 10), now, r.id]));
  return open.length;
}

function reasonOf(store, debt, delivery) {
  const parts = [];
  parts.push(`${store.status}${store.days_overdue ? ` ${store.days_overdue} ngày` : ''} (chu kỳ ~${Math.round(store.cycle_days || 0)} ngày, đơn gần nhất ${String(store.last_order).slice(0, 10)})`);
  if (debt && debt.overdue > 0) parts.push(`nợ quá hạn ${Math.round(debt.overdue / 1e6 * 10) / 10}tr`);
  if (delivery && delivery.late > 0) parts.push(`${delivery.late} vận đơn giao trễ gần đây`);
  return parts.join(' · ');
}

/** Sinh việc nhắc cho mọi điểm bán Đến hạn/Trễ đơn chưa có việc đang mở. dry=true chỉ đếm. */
async function generate(db, { dry = false, includeStopped = false } = {}) {
  await ensureTables(db);
  await reconcile(db);
  const wanted = includeStopped ? [...REMIND_STATUSES, 'Ngưng đặt'] : REMIND_STATUSES;
  const stores = (await db.all('SELECT * FROM bi_stores')).map(r => biSync.decorateStore(r)).filter(s => wanted.includes(s.status));
  const openSet = new Set((await db.all("SELECT store_code FROM bi_reminders WHERE status IN ('Mới','Đã liên hệ')")).map(r => r.store_code));
  const debts = await biSales.debtByStore(db);
  const { map: delivery } = await biSync.deliveryByStore(db);
  const fresh = stores.filter(s => !openSet.has(s.store_code));
  const rows = fresh.map(s => {
    const d = delivery.get(s.store_code);
    return [s.store_code, s.owner_rep || null, today(), 'Mới', reasonOf(s, debts.get(s.store_code), d ? { late: (d.late_carrier || 0) + (d.late_internal || 0) } : null), s.days_overdue || 0, s.last_order ? String(s.last_order).slice(0, 10) : null];
  });
  if (!dry) await bulk(db, 'INSERT INTO bi_reminders (store_code, rep, created_date, status, reason, days_overdue, last_order_at_create) VALUES (?,?,?,?,?,?,?)', rows);
  return { dry, candidates: stores.length, created: rows.length, already_open: stores.length - rows.length, no_owner: rows.filter(r => !r[1]).length };
}

/** Danh sách việc nhắc kèm điểm bán, SĐT, công nợ, gợi ý SKU. */
async function listTasks(db, { rep, status, onlyUnassigned, q, limit = 300 }) {
  await ensureTables(db);
  await reconcile(db);
  const conds = [], params = [];
  if (status === 'open') conds.push("r.status IN ('Mới','Đã liên hệ')");
  else if (status) { conds.push('r.status = ?'); params.push(status); }
  if (onlyUnassigned) conds.push('s.owner_rep IS NULL');
  else if (rep) { conds.push('s.owner_rep = ?'); params.push(rep); }
  if (q) { conds.push('(s.store_name LIKE ? OR s.store_code LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const rows = await db.all(`SELECT r.*, s.store_name, s.chain, s.owner_rep, s.owner_source, s.last_order, s.cycle_days, s.revenue_12m
    FROM bi_reminders r JOIN bi_stores s ON s.store_code = r.store_code ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}
    ORDER BY CASE r.status WHEN 'Mới' THEN 0 WHEN 'Đã liên hệ' THEN 1 ELSE 2 END, r.days_overdue DESC, s.revenue_12m DESC LIMIT ?`, [...params, limit]);
  const codes = [...new Set(rows.map(r => r.store_code))];
  const debts = await biSales.debtByStore(db);
  const reps = await biSales.repsMap(db);
  const contacts = new Map();
  if (codes.length) {
    for (let i = 0; i < codes.length; i += 500) {
      const part = codes.slice(i, i + 500);
      for (const c of await db.all(`SELECT id, store_code, name, phone, role, is_primary FROM bi_store_contacts WHERE store_code IN (${part.map(() => '?').join(',')}) ORDER BY is_primary DESC, id`, part)) {
        if (!contacts.has(c.store_code)) contacts.set(c.store_code, []);
        contacts.get(c.store_code).push(c);
      }
    }
  }
  const data = [];
  for (const r of rows) {
    const isOpen = OPEN.includes(r.status);
    const hints = isOpen ? await biSales.skuHints(db, { store_code: r.store_code, chain: r.chain }) : null;
    const d = debts.get(r.store_code);
    data.push({
      ...r, rep_name: r.owner_rep ? reps.get(r.owner_rep) || r.owner_rep : null,
      contacts: contacts.get(r.store_code) || [],
      debt: d ? { total: d.total, overdue: d.overdue, max_age: d.max_age } : null,
      hints, overdue_callback: r.callback_date && r.callback_date <= today() && isOpen,
    });
  }
  return data;
}

/** Ghi kết quả gọi cho 1 việc nhắc. */
async function logResult(db, id, userId, { result, note, callback_date }) {
  const r = await db.get('SELECT * FROM bi_reminders WHERE id = ?', [id]);
  if (!r) throw httpErr(404, 'Không tìm thấy việc nhắc');
  if (!RESULTS[result]) throw httpErr(400, 'Kết quả không hợp lệ');
  if (result === 'goi_lai' && !callback_date) throw httpErr(400, 'Cần chọn ngày hẹn gọi lại');
  const closing = ['chua_can', 'tu_choi'].includes(result);
  const status = closing ? 'Đã đóng' : 'Đã liên hệ';
  await db.run('UPDATE bi_reminders SET status=?, result=?, note=?, callback_date=?, contacted_at=?, contacted_by=?, closed_at=? WHERE id=?',
    [status, result, (note || '').trim() || null, callback_date || null, new Date().toISOString(), userId, closing ? new Date().toISOString() : null, id]);
  await reconcile(db);
  return { status };
}

async function dismiss(db, id, userId, note) {
  const r = await db.get('SELECT id FROM bi_reminders WHERE id = ?', [id]);
  if (!r) throw httpErr(404, 'Không tìm thấy việc nhắc');
  await db.run("UPDATE bi_reminders SET status='Bỏ qua', note=?, contacted_by=?, closed_at=? WHERE id=?", [(note || '').trim() || null, userId, new Date().toISOString(), id]);
}

/** Hiệu quả vòng nhắc đơn: số việc → đã liên hệ → ra đơn, theo sale. */
async function loopStats(db, { days = 60 } = {}) {
  await ensureTables(db);
  await reconcile(db);
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const rows = await db.all(`SELECT r.rep, r.status, r.created_date, r.order_date, r.contacted_at FROM bi_reminders r WHERE r.created_date >= ?`, [since]);
  const reps = await biSales.repsMap(db);
  const by = new Map();
  const acc = (key) => { if (!by.has(key)) by.set(key, { rep: key || null, rep_name: key ? reps.get(key) || key : '(Chưa gán sale)', total: 0, open: 0, contacted: 0, ordered: 0, ordered_after_contact: 0, closed: 0, days_to_order_sum: 0 }); return by.get(key); };
  const all = acc('__all__'); all.rep = null; all.rep_name = 'Tất cả';
  for (const r of rows) {
    for (const a of [acc(r.rep || ''), all]) {
      a.total++;
      if (OPEN.includes(r.status)) a.open++;
      if (r.contacted_at) a.contacted++;
      if (r.status === 'Đã ra đơn') {
        a.ordered++;
        if (r.contacted_at) a.ordered_after_contact++;
        a.days_to_order_sum += Math.max(0, Math.round((Date.parse(r.order_date) - Date.parse(r.created_date)) / 86_400_000));
      }
      if (r.status === 'Đã đóng' || r.status === 'Bỏ qua') a.closed++;
    }
  }
  const out = [...by.entries()].filter(([k]) => k !== '__all__').map(([, a]) => a).map(a => ({
    ...a, order_rate: a.total ? Math.round(a.ordered / a.total * 1000) / 10 : 0,
    avg_days_to_order: a.ordered ? Math.round(a.days_to_order_sum / a.ordered * 10) / 10 : null,
  })).sort((x, y) => y.total - x.total);
  return { days, since, total: { ...all, order_rate: all.total ? Math.round(all.ordered / all.total * 1000) / 10 : 0, avg_days_to_order: all.ordered ? Math.round(all.days_to_order_sum / all.ordered * 10) / 10 : null }, by_rep: out };
}

/** Tóm tắt để báo trên menu / đầu trang: việc đang mở, đến hẹn gọi lại, chưa có SĐT, (quản lý) điểm đến hạn chưa có việc. */
async function summary(db, { rep, onlyUnassigned = false, withPending = false } = {}) {
  await ensureTables(db);
  await reconcile(db);
  const conds = ["r.status IN ('Mới','Đã liên hệ')"], params = [];
  if (onlyUnassigned) conds.push('s.owner_rep IS NULL');
  else if (rep) { conds.push('s.owner_rep = ?'); params.push(rep); }
  const rows = await db.all(`SELECT r.status, r.callback_date, r.store_code, (SELECT COUNT(*) FROM bi_store_contacts c WHERE c.store_code = r.store_code) AS ph
    FROM bi_reminders r JOIN bi_stores s ON s.store_code = r.store_code WHERE ${conds.join(' AND ')}`, params);
  const t = today();
  const out = { open: rows.length, fresh: rows.filter(r => r.status === 'Mới').length,
    callback_due: rows.filter(r => r.callback_date && r.callback_date <= t).length, no_phone: rows.filter(r => !r.ph).length };
  if (withPending) out.pending = (await generate(db, { dry: true })).created;
  return out;
}

module.exports = {
  summary,
  ensureTables, RESULTS, OPEN, listContacts, addContact, updateContact, deleteContact, contactCounts,
  reconcile, generate, listTasks, logResult, dismiss, loopStats,
};

// ───────────────────────────── thông tin đơn hàng để sale nắm khi gọi ─────────────────────────────

/** Tóm tắt điểm bán: nhịp đặt, đơn/vận đơn gần đây, SKU mua gần nhất, công nợ. */
async function storeBrief(db, code) {
  await ensureTables(db);
  const raw = await db.get('SELECT * FROM bi_stores WHERE store_code = ?', [code]);
  if (!raw) throw httpErr(404, 'Không tìm thấy điểm bán');
  const store = biSync.decorateStore(raw);
  const shipments = await db.all(`SELECT tracking_code, po_ref, ship_date, due_date, delivered_date, status_raw, outcome
    FROM bi_shipments WHERE store_code = ? ORDER BY ship_date DESC, tracking_code DESC LIMIT 6`, [code]);
  const skuRows = await db.all(`SELECT s.sku, s.last_date, s.qty_90d, s.qty_12m, s.n_dates, n.name FROM bi_store_sku s
    LEFT JOIN bi_sku_names n ON n.sku = s.sku WHERE s.store_code = ? ORDER BY s.last_date DESC, s.rev_12m DESC LIMIT 8`, [code]);
  const debt = (await biSales.debtByStore(db)).get(code) || null;
  const months = (store.monthly || []).slice(-6);
  const avg = months.length ? Math.round(months.reduce((s, m) => s + m.v, 0) / months.length) : 0;
  return {
    store: { store_code: store.store_code, store_name: store.store_name, chain: store.chain, status: store.status, last_order: store.last_order,
      days_since: store.days_since, cycle_days: store.cycle_days, expected_next: store.expected_next, days_overdue: store.days_overdue,
      orders_12m: store.orders_12m, revenue_12m: store.revenue_12m, avg_month_6m: avg, trend_pct: store.trend_pct, months },
    shipments,
    recent_skus: skuRows.map(r => ({ sku: r.sku, name: r.name || r.sku, last_date: String(r.last_date).slice(0, 10), qty_90d: r.qty_90d, qty_12m: r.qty_12m })),
    debt: debt ? { total: debt.total, overdue: debt.overdue, max_age: debt.max_age, due_date: debt.due_date } : null,
  };
}
module.exports.storeBrief = storeBrief;
