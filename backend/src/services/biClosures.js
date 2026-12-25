// Điểm bán ngừng hoạt động: sale đề xuất → Manager/Admin duyệt → không nhắc đơn, không gợi ý SKU nữa.
// Doanh thu cũ và công nợ vẫn giữ. BI có đơn mới hoặc tới ngày dự kiến mở lại thì tự mở lại và giao việc cho sale.
// bi_store_closures là dữ liệu gốc; bi_stores.closed_id chỉ là bản sao để mọi nơi đọc điểm bán đều biết ngay.

const biSales = require('./biSales');

const REASONS = {
  dong_cua: 'Đóng cửa hẳn',
  chuoi_ngung: 'Chuỗi ngừng nhập hàng',
  doi_ma: 'Đổi mã khách hàng',
  tam_ngung: 'Tạm ngưng',
  khac: 'Lý do khác',
};
const CLOSED_STATUS = 'Ngừng hoạt động';
const SUSPECT_DAYS = 90;    // quá 90 ngày không mua = nghi đã ngừng
const KEEP_DAYS = 60;       // đã xác nhận còn hoạt động thì 60 ngày sau mới hỏi lại
const ACTIVE = "('cho_duyet','da_duyet')";
const DAY = 86_400_000;

const httpErr = (status, m) => Object.assign(new Error(m), { status });
const vnDay = (ms = Date.now()) => new Date(ms + 7 * 3600_000).toISOString().slice(0, 10);
const vn = (d) => String(d).slice(0, 10).split('-').reverse().join('/');
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

let ensured = null;
function ensureTables(db) {
  if (ensured) return ensured;
  ensured = (async () => {
    // status: cho_duyet, da_duyet, tu_choi, rut_lai, mo_lai, con_ban (đã hỏi, điểm vẫn hoạt động)
    // ended_why: tay (người mở), don_moi (BI có đơn), den_ngay (tới ngày dự kiến)
    await db.run(`CREATE TABLE IF NOT EXISTS bi_store_closures (
      id INTEGER PRIMARY KEY AUTOINCREMENT, store_code TEXT NOT NULL, store_name TEXT, chain TEXT, rep TEXT, last_order DATE,
      status TEXT NOT NULL, reason TEXT, note TEXT, reopen_date DATE,
      requested_by INTEGER, requested_at DATETIME NOT NULL, requested_day DATE NOT NULL,
      decided_by INTEGER, decided_at DATETIME, decide_note TEXT,
      ended_by INTEGER, ended_at DATETIME, ended_why TEXT)`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_closures_store ON bi_store_closures(store_code, status)');
    // mỗi điểm bán chỉ có một đề xuất/đánh dấu đang hiệu lực
    await db.run(`CREATE UNIQUE INDEX IF NOT EXISTS uq_bi_closures_active ON bi_store_closures(store_code) WHERE status IN ${ACTIVE}`);
    try { await db.run('ALTER TABLE bi_stores ADD COLUMN closed_id INTEGER'); } catch {}
  })().catch(e => { ensured = null; throw e; });
  return ensured;
}

/** Chép trạng thái "đã duyệt ngừng" sang bi_stores. code rỗng = tất cả (sau mỗi lần đồng bộ, vì điểm mới thêm lại chưa có dấu). */
async function applyFlags(db, code) {
  const sub = "(SELECT c.id FROM bi_store_closures c WHERE c.store_code = bi_stores.store_code AND c.status = 'da_duyet')";
  await db.run(`UPDATE bi_stores SET closed_id = ${sub} WHERE ${code ? 'store_code = ?' : `COALESCE(closed_id, 0) <> COALESCE(${sub}, 0)`}`, code ? [code] : []);
}

const active = (db, code) => db.get(`SELECT * FROM bi_store_closures WHERE store_code = ? AND status IN ${ACTIVE}`, [code]);

/** Đóng các việc nhắc đang mở của điểm đã duyệt ngừng; giữ ghi chú sale đã viết. */
const closeTasks = (db, code) => db.run("UPDATE bi_reminders SET status = 'Đã đóng', note = COALESCE(note, 'Điểm bán đã ngừng hoạt động'), closed_at = ? WHERE store_code = ? AND status IN ('Mới','Đã liên hệ')", [new Date().toISOString(), code]);

/** Tự mở lại điểm có đơn mới hoặc tới ngày dự kiến. Gọi sau đồng bộ và khi mở danh sách việc. */
async function refresh(db) {
  await ensureTables(db);
  const rows = await db.all(`SELECT * FROM bi_store_closures WHERE status IN ${ACTIVE}`);
  if (!rows.length) return 0;
  const today = vnDay();
  // chỉ tính ngày có doanh thu dương sau ngày đánh dấu: điểm đóng cửa thường còn phiếu trả hàng
  const bought = new Map((await db.all(`SELECT c.id, MIN(d.day) AS day FROM bi_store_closures c JOIN bi_store_day d ON d.store_code = c.store_code
    WHERE c.status IN ${ACTIVE} AND d.revenue > 0 AND d.day > c.requested_day GROUP BY c.id`)).map(r => [r.id, String(r.day).slice(0, 10)]));
  let n = 0;
  for (const c of rows) {
    const day = bought.get(c.id), due = !day && c.status === 'da_duyet' && c.reopen_date && c.reopen_date <= today;
    if (!day && !due) continue;
    // điều kiện status trong câu UPDATE: hai lượt chạy cùng lúc thì chỉ một lượt tạo việc
    const u = await db.run("UPDATE bi_store_closures SET status = 'mo_lai', ended_at = ?, ended_why = ? WHERE id = ? AND status = ?", [new Date().toISOString(), day ? 'don_moi' : 'den_ngay', c.id, c.status]);
    if (!u.changes) continue;
    n++;
    if (c.status !== 'da_duyet') continue;   // mới là đề xuất: điểm vẫn được nhắc bình thường, không cần việc riêng
    await applyFlags(db, c.store_code);
    const s = await db.get('SELECT owner_rep, last_order FROM bi_stores WHERE store_code = ?', [c.store_code]);
    if (!s || await db.get("SELECT id FROM bi_reminders WHERE store_code = ? AND status IN ('Mới','Đã liên hệ')", [c.store_code])) continue;
    const why = day ? `Điểm bán có đơn lại ngày ${vn(day)} sau khi đánh dấu ngừng (${REASONS[c.reason] || c.reason}). Gọi xác nhận điểm đã hoạt động lại.`
      : `Tới ngày dự kiến mở lại ${vn(c.reopen_date)}. Gọi hỏi điểm bán đã hoạt động chưa.`;
    await db.run("INSERT INTO bi_reminders (store_code, rep, created_date, status, reason, days_overdue, last_order_at_create, kind) VALUES (?,?,?,'Mới',?,0,?,'cham_soc')",
      [c.store_code, s.owner_rep || null, today, why, s.last_order ? String(s.last_order).slice(0, 10) : null]);
  }
  return n;
}

/** Đề xuất ngừng. approve = người gửi là Manager/Admin nên có hiệu lực ngay. */
async function request(db, code, { reason, note, reopen_date }, user, approve) {
  await refresh(db);
  if (!Object.hasOwn(REASONS, String(reason))) throw httpErr(400, 'Chưa chọn lý do ngừng');
  const text = String(note || '').trim();
  if (text.length > 500) throw httpErr(400, 'Ghi chú tối đa 500 ký tự');
  if (reason === 'khac' && !text) throw httpErr(400, 'Chọn "Lý do khác" thì cần ghi rõ lý do');
  if (reopen_date && (!isDay(String(reopen_date)) || reopen_date <= vnDay())) throw httpErr(400, 'Ngày dự kiến mở lại phải sau hôm nay');
  const s = await db.get('SELECT store_code, store_name, chain, owner_rep, last_order FROM bi_stores WHERE store_code = ?', [code]);
  if (!s) throw httpErr(404, 'Không tìm thấy điểm bán');
  const cur = await active(db, code);
  if (cur && cur.status === 'cho_duyet' && approve) return decide(db, cur.id, true, null, user);   // quản lý đánh dấu điểm đã có đề xuất = duyệt đề xuất đó
  if (cur) throw httpErr(409, cur.status === 'da_duyet' ? 'Điểm bán này đã được đánh dấu ngừng' : 'Điểm bán này đang chờ duyệt ngừng');
  const now = new Date().toISOString(), status = approve ? 'da_duyet' : 'cho_duyet';
  try {
    await db.run(`INSERT INTO bi_store_closures (store_code, store_name, chain, rep, last_order, status, reason, note, reopen_date, requested_by, requested_at, requested_day, decided_by, decided_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [code, s.store_name, s.chain, s.owner_rep || null, s.last_order ? String(s.last_order).slice(0, 10) : null, status, reason, text || null, reopen_date || null,
      user.user_id, now, vnDay(), approve ? user.user_id : null, approve ? now : null]);
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) throw httpErr(409, 'Điểm bán này vừa được người khác đánh dấu');
    throw e;
  }
  if (approve) { await applyFlags(db, code); await closeTasks(db, code); }
  return { status };
}

async function find(db, id) {
  await refresh(db);
  const c = await db.get('SELECT * FROM bi_store_closures WHERE id = ?', [id]);
  if (!c) throw httpErr(404, 'Không tìm thấy đề xuất');
  return c;
}
const GONE = 'Đề xuất này đã được xử lý hoặc điểm bán vừa có đơn mới. Tải lại trang để xem.';

async function decide(db, id, ok, note, user) {
  const c = await find(db, id);
  const u = await db.run("UPDATE bi_store_closures SET status = ?, decided_by = ?, decided_at = ?, decide_note = ? WHERE id = ? AND status = 'cho_duyet'",
    [ok ? 'da_duyet' : 'tu_choi', user.user_id, new Date().toISOString(), String(note || '').trim().slice(0, 500) || null, id]);
  if (!u.changes) throw httpErr(409, GONE);
  if (ok) { await applyFlags(db, c.store_code); await closeTasks(db, c.store_code); }
  return { status: ok ? 'da_duyet' : 'tu_choi' };
}
async function cancel(db, id, user, canManage) {
  const c = await find(db, id);
  if (!canManage && c.requested_by !== user.user_id) throw httpErr(403, 'Chỉ rút được đề xuất của mình');
  const u = await db.run("UPDATE bi_store_closures SET status = 'rut_lai', ended_by = ?, ended_at = ?, ended_why = 'tay' WHERE id = ? AND status = 'cho_duyet'", [user.user_id, new Date().toISOString(), id]);
  if (!u.changes) throw httpErr(409, GONE);
  return { status: 'rut_lai' };
}
async function reopen(db, id, user) {
  const c = await find(db, id);
  const u = await db.run("UPDATE bi_store_closures SET status = 'mo_lai', ended_by = ?, ended_at = ?, ended_why = 'tay' WHERE id = ? AND status = 'da_duyet'", [user.user_id, new Date().toISOString(), id]);
  if (!u.changes) throw httpErr(409, 'Điểm bán này không còn ở trạng thái ngừng');
  await applyFlags(db, c.store_code);
  return { status: 'mo_lai' };
}
/** Đã hỏi, điểm vẫn hoạt động → bỏ khỏi danh sách nghi ngừng trong KEEP_DAYS ngày. */
async function keep(db, code, note, user) {
  await refresh(db);
  const s = await db.get('SELECT store_code, store_name, chain, owner_rep, last_order FROM bi_stores WHERE store_code = ?', [code]);
  if (!s) throw httpErr(404, 'Không tìm thấy điểm bán');
  if (await active(db, code)) throw httpErr(409, 'Điểm bán này đang chờ duyệt hoặc đã ngừng');
  await db.run(`INSERT INTO bi_store_closures (store_code, store_name, chain, rep, last_order, status, note, requested_by, requested_at, requested_day) VALUES (?,?,?,?,?,'con_ban',?,?,?,?)`,
    [code, s.store_name, s.chain, s.owner_rep || null, s.last_order ? String(s.last_order).slice(0, 10) : null, String(note || '').trim().slice(0, 500) || null, user.user_id, new Date().toISOString(), vnDay()]);
  return { status: 'con_ban', days: KEEP_DAYS };
}

/** Map(điểm bán → đề xuất/đánh dấu đang hiệu lực) để gắn vào danh sách. */
async function activeMap(db) {
  await ensureTables(db);
  return new Map((await db.all(`SELECT id, store_code, status, reason, note, reopen_date, requested_at FROM bi_store_closures WHERE status IN ${ACTIVE}`)).map(c => [c.store_code, { ...c, reason_label: REASONS[c.reason] || c.reason }]));
}
async function pendingCount(db) {
  await ensureTables(db);
  return (await db.get("SELECT COUNT(*) AS n FROM bi_store_closures WHERE status = 'cho_duyet'")).n;
}

/** Bốn danh sách của trang "Điểm bán ngừng". scope giống việc nhắc đơn: { rep, onlyUnassigned }. */
async function overview(db, { rep, onlyUnassigned, chain, q }) {
  await refresh(db);
  const biSync = require('./biSync'), biLoop = require('./biLoop');
  const stores = (await db.all('SELECT * FROM bi_stores')).map(r => biSync.decorateStore(r)), storeOf = new Map(stores.map(s => [s.store_code, s]));
  const reps = await biSales.repsMap(db), debts = await biSales.debtByStore(db), phones = await biLoop.contactCounts(db);
  const asOf = stores.reduce((m, s) => (String(s.last_order || '') > m ? String(s.last_order).slice(0, 10) : m), '');
  const needle = String(q || '').trim().toLowerCase();
  const inScope = (r) => (onlyUnassigned ? !r.rep : !rep || r.rep === rep) && (!chain || r.chain === chain) && (!needle || `${r.store_name} ${r.store_code}`.toLowerCase().includes(needle));
  const shape = (code, snap) => {
    const s = storeOf.get(code), d = debts.get(code), owner = s ? s.owner_rep : snap.rep, last = s ? s.last_order : snap.last_order;
    return { store_code: code, store_name: s ? s.store_name : snap.store_name, chain: s ? s.chain : snap.chain, rep: owner || null, rep_name: owner ? reps.get(owner) || owner : null,
      last_order: last ? String(last).slice(0, 10) : null, days_since: last && asOf ? Math.max(0, Math.round((Date.parse(asOf) - Date.parse(String(last).slice(0, 10))) / DAY)) : null,
      orders_12m: s ? s.orders_12m : null, revenue_12m: s ? s.revenue_12m : null, contacts: phones.get(code) || 0, debt: d ? { total: d.total, overdue: d.overdue } : null };
  };
  const all = (await db.all(`SELECT c.*, u.full_name AS requested_name, v.full_name AS decided_name, e.full_name AS ended_name FROM bi_store_closures c
    LEFT JOIN users u ON u.user_id = c.requested_by LEFT JOIN users v ON v.user_id = c.decided_by LEFT JOIN users e ON e.user_id = c.ended_by ORDER BY c.id DESC`))
    .map(c => ({ ...shape(c.store_code, c), id: c.id, status: c.status, reason: c.reason, reason_label: REASONS[c.reason] || c.reason, note: c.note, reopen_date: c.reopen_date,
      requested_by: c.requested_by, requested_name: c.requested_name, requested_at: c.requested_at, decided_name: c.decided_name, decided_at: c.decided_at, decide_note: c.decide_note,
      ended_name: c.ended_name, ended_at: c.ended_at, ended_why: c.ended_why }));
  const busy = new Set(all.filter(c => c.status === 'cho_duyet' || c.status === 'da_duyet').map(c => c.store_code));
  const since = new Date(Date.now() - KEEP_DAYS * DAY).toISOString();
  // quản lý từ chối đề xuất cũng nghĩa là điểm còn hoạt động
  const kept = new Set(all.filter(c => (c.status === 'con_ban' ? c.requested_at : c.status === 'tu_choi' ? c.decided_at : '') > since).map(c => c.store_code));
  const suspects = stores.filter(s => !busy.has(s.store_code) && !kept.has(s.store_code) && ['Ngưng đặt', 'Ít dữ liệu'].includes(s.status)).map(s => ({ ...shape(s.store_code), status: s.status }))
    .filter(s => s.days_since > SUSPECT_DAYS && inScope(s)).sort((a, b) => b.revenue_12m - a.revenue_12m);
  const mine = all.filter(inScope), pick = (...st) => mine.filter(c => st.includes(c.status));
  return { as_of: asOf || null, reasons: REASONS, suspect_days: SUSPECT_DAYS, keep_days: KEEP_DAYS, suspects, pending: pick('cho_duyet'), closed: pick('da_duyet'),
    history: pick('tu_choi', 'rut_lai', 'mo_lai', 'con_ban').slice(0, 200) };
}

module.exports = { ensureTables, REASONS, CLOSED_STATUS, applyFlags, refresh, request, decide, cancel, reopen, keep, activeMap, pendingCount, overview };
