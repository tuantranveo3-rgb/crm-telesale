// Đồng bộ lịch sử đơn MT từ Power BI (BI mảng sale) và tính nhịp đặt đơn theo điểm bán.
// Dữ liệu `sale` là theo NGÀY CHỨNG TỪ (xuất hàng/hóa đơn), nên "nhịp đặt đơn" thực chất là nhịp xuất hàng.

const { getDb } = require('../config/database');
const { executeDax } = require('./powerbi');
const biSales = require('./biSales');
const { bulk } = require('./dbBulk');

const WINDOW_MONTHS = 18;   // lấy 18 tháng để so sánh xu hướng 3 tháng gần nhất vs 3 tháng trước đó
const MIN_ORDERS_FOR_CYCLE = 4;   // cần >= 4 ngày có đơn (3 khoảng cách) mới tính chu kỳ
const MAX_GAPS = 12;              // chu kỳ = trung vị của tối đa 12 khoảng cách gần nhất

// ───────────────────────────── bảng ─────────────────────────────

let ensured = null;
function ensureTables() {
  if (ensured) return ensured;
  ensured = (async () => {
    const db = await getDb();
    await db.run(`CREATE TABLE IF NOT EXISTS bi_stores (
      store_code TEXT PRIMARY KEY,
      store_name TEXT,
      chain TEXT,
      first_order DATE,
      last_order DATE,
      orders_12m INTEGER DEFAULT 0,
      revenue_12m REAL DEFAULT 0,
      cycle_days REAL,
      rev_3m REAL DEFAULT 0,
      rev_prev_3m REAL DEFAULT 0,
      monthly_json TEXT,
      synced_at DATETIME
    )`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_stores_chain ON bi_stores(chain)');
    await db.run(`CREATE TABLE IF NOT EXISTS bi_sync_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at DATETIME,
      finished_at DATETIME,
      status TEXT,
      stores INTEGER DEFAULT 0,
      message TEXT
    )`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_shipments (
      tracking_code TEXT PRIMARY KEY,
      do_code TEXT,
      po_ref TEXT,
      chain TEXT,
      store_code TEXT,
      match_type TEXT,
      recipient TEXT,
      province TEXT,
      service TEXT,
      ship_date DATE,
      due_date DATE,
      delivered_date DATE,
      status_raw TEXT,
      outcome TEXT,
      lead_days INTEGER,
      fee REAL,
      synced_at DATETIME
    )`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_ship_store ON bi_shipments(store_code)');
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_ship_chain ON bi_shipments(chain, ship_date)');
    try { await db.run('ALTER TABLE customers ADD COLUMN bi_channel TEXT'); } catch {}
    await biSales.ensureTables(db);
    await require('./biReports').ensureTables(db);
    await require('./biOrders').ensureTables(db);
    await require('./biClosures').ensureTables(db);
  })().catch(err => { ensured = null; throw err; });
  return ensured;
}

// ───────────────────────────── ngày ─────────────────────────────

const DAY = 86_400_000;
const toDay = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fmtDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const todayMs = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };
const addMonths = (ms, k) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, d.getUTCDate()); };

function median(arr) {
  const a = [...arr].sort((x, y) => x - y);
  const n = a.length;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}

// ───────────────────────────── trạng thái nhắc đơn ─────────────────────────────

/**
 * Suy ra trạng thái từ ngày đơn cuối + chu kỳ. Tính lúc đọc (không lưu) để luôn đúng theo ngày hôm nay.
 * ratio = số ngày kể từ đơn cuối / chu kỳ.
 */
function deriveStatus(lastOrder, cycleDays, now = todayMs()) {
  if (!lastOrder) return { days_since: null, expected_next: null, overdue_ratio: null, status: 'Ít dữ liệu', days_overdue: 0 };
  const last = toDay(lastOrder);
  const daysSince = Math.max(0, Math.round((now - last) / DAY));
  if (!cycleDays) {
    // Chưa đủ lịch sử để biết nhịp đặt → không kết luận "ngưng đặt" (điểm chỉ mua 1–3 lần là mua lẻ/thử hàng)
    return { days_since: daysSince, expected_next: null, overdue_ratio: null, days_overdue: 0, status: 'Ít dữ liệu' };
  }
  const cycle = Math.max(1, cycleDays);
  const ratio = daysSince / cycle;
  const expected = last + Math.round(cycle) * DAY;
  let status;
  if (daysSince >= Math.max(cycle * 4, 90)) status = 'Ngưng đặt';
  else if (ratio > 1.5) status = 'Trễ đơn';
  else if (ratio >= 0.9) status = 'Đến hạn';
  else status = 'Đúng nhịp';
  return {
    days_since: daysSince,
    expected_next: fmtDay(expected),
    overdue_ratio: Math.round(ratio * 100) / 100,
    days_overdue: Math.max(0, Math.round((now - expected) / DAY)),
    status,
  };
}

// ───────────────────────────── tính chỉ số cho 1 điểm bán ─────────────────────────────

function computeStoreStats(entry, now = todayMs()) {
  // entry.byDate: Map<'YYYY-MM-DD', doanh thu>
  const dates = [...entry.byDate.keys()].sort();
  const last = dates[dates.length - 1];
  const first = dates[0];

  const y1 = addMonths(now, -12);
  const m3 = addMonths(now, -3);
  const m6 = addMonths(now, -6);

  let orders12 = 0, rev12 = 0, rev3 = 0, revPrev3 = 0;
  const monthly = {};
  for (const [d, v] of entry.byDate) {
    const t = toDay(d);
    if (t >= y1) { orders12++; rev12 += v; }
    if (t >= m3) rev3 += v;
    else if (t >= m6) revPrev3 += v;
    if (t >= y1) { const k = d.slice(0, 7); monthly[k] = (monthly[k] || 0) + v; }
  }

  let cycle = null;
  if (dates.length >= MIN_ORDERS_FOR_CYCLE) {
    const recent = dates.slice(-(MAX_GAPS + 1)).map(toDay);
    const gaps = [];
    for (let i = 1; i < recent.length; i++) gaps.push((recent[i] - recent[i - 1]) / DAY);
    cycle = Math.round(median(gaps) * 10) / 10;
  }

  return {
    first_order: first, last_order: last, orders_12m: orders12, revenue_12m: Math.round(rev12),
    cycle_days: cycle, rev_3m: Math.round(rev3), rev_prev_3m: Math.round(revPrev3),
    monthly_json: JSON.stringify(Object.keys(monthly).sort().map(k => ({ m: k, v: Math.round(monthly[k]) }))),
  };
}

// ───────────────────────────── đồng bộ ─────────────────────────────

let running = false;
const isRunning = () => running;

async function sync() {
  if (running) throw new Error('Đang có một lần đồng bộ khác chạy, vui lòng đợi.');
  running = true;
  const db = await getDb();
  await ensureTables();
  // Không có lần chạy nào khác trong tiến trình này → các dòng 'running' còn sót là của lần bị ngắt (khởi động lại / timeout)
  await db.run("UPDATE bi_sync_log SET status='error', finished_at=?, message='Bị ngắt giữa chừng (server khởi động lại hoặc quá thời gian)' WHERE status='running'", [new Date().toISOString()]);
  const startedAt = new Date().toISOString();
  const log = await db.run('INSERT INTO bi_sync_log (started_at, status) VALUES (?,?)', [startedAt, 'running']);
  try {
    const now = todayMs();
    const from = addMonths(now, -WINDOW_MONTHS);
    const d = new Date(from);
    const dax = `EVALUATE
SUMMARIZE(
  FILTER(sale, sale[CustomerGroup_2] = "3. MT" && sale[Ngày chứng từ] >= DATE(${d.getUTCFullYear()},${d.getUTCMonth() + 1},${d.getUTCDate()})),
  sale[Mã đối tượng], sale[Tên đối tượng], sale[Kênh Bán Hàng], sale[Ngày chứng từ],
  "dt", SUM(sale[Doanh thu])
)`;
    const rows = await executeDax(dax);
    if (rows.length >= 99_000) throw new Error(`Kết quả quá lớn (${rows.length} dòng) — vượt giới hạn 100.000 dòng của Power BI, cần thu hẹp phạm vi.`);

    const stores = new Map();
    for (const r of rows) {
      const code = r['sale[Mã đối tượng]'];
      const date = r['sale[Ngày chứng từ]'];
      if (!code || !date) continue;
      const day = String(date).slice(0, 10);
      let e = stores.get(code);
      if (!e) { e = { code, name: r['sale[Tên đối tượng]'] || code, chain: r['sale[Kênh Bán Hàng]'] || null, byDate: new Map(), nameDate: '' }; stores.set(code, e); }
      // tên/chuỗi lấy theo dòng mới nhất
      if (day >= e.nameDate) { e.nameDate = day; e.name = r['sale[Tên đối tượng]'] || e.name; e.chain = r['sale[Kênh Bán Hàng]'] || e.chain; }
      e.byDate.set(day, (e.byDate.get(day) || 0) + (Number(r['[dt]']) || 0));
    }

    const stamp = new Date().toISOString();
    let n = 0;
    const storeRows = [];
    const activeSince = fmtDay(addMonths(now, -12));
    for (const e of stores.values()) {
      const s = computeStoreStats(e, now);
      // Điểm đã dừng từ hơn 12 tháng trước không còn là việc cần nhắc → không lưu (dữ liệu 18 tháng chỉ để tính xu hướng/chu kỳ)
      if (s.last_order < activeSince) continue;
      storeRows.push([e.code, e.name, e.chain, s.first_order, s.last_order, s.orders_12m, s.revenue_12m, s.cycle_days, s.rev_3m, s.rev_prev_3m, s.monthly_json, stamp]);
      n++;
    }
    await bulk(db, `INSERT INTO bi_stores (store_code,store_name,chain,first_order,last_order,orders_12m,revenue_12m,cycle_days,rev_3m,rev_prev_3m,monthly_json,synced_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(store_code) DO UPDATE SET store_name=excluded.store_name, chain=excluded.chain, first_order=excluded.first_order,
          last_order=excluded.last_order, orders_12m=excluded.orders_12m, revenue_12m=excluded.revenue_12m, cycle_days=excluded.cycle_days,
          rev_3m=excluded.rev_3m, rev_prev_3m=excluded.rev_prev_3m, monthly_json=excluded.monthly_json, synced_at=excluded.synced_at`, storeRows);
    // điểm bán không còn trong cửa sổ dữ liệu → xóa
    await db.run('DELETE FROM bi_stores WHERE synced_at IS NULL OR synced_at < ?', [stamp]);

    // doanh thu từng ngày của từng điểm bán, đủ cho ước tính cuối tháng (tháng này + 6 tháng trước)
    const dayFrom = fmtDay(addMonths(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1), -7));
    const dayRows = [];
    for (const e of stores.values()) for (const [day, v] of e.byDate) if (day >= dayFrom && Math.round(v)) dayRows.push([e.code, day, Math.round(v)]);
    await db.run('DELETE FROM bi_store_day');
    await bulk(db, 'INSERT INTO bi_store_day (store_code, day, revenue) VALUES (?,?,?)', dayRows);

    let message = `Đồng bộ ${n} điểm bán từ ${rows.length} dòng chứng từ.`;
    try {
      const closures = require('./biClosures');
      await require('./biLoop').ensureTables(db);
      await closures.applyFlags(db);   // điểm bị xóa rồi thêm lại từ BI chưa có dấu ngừng
      const back = await closures.refresh(db);
      if (back) message += ` ${back} điểm bán đã ngừng được mở lại.`;
    } catch (e) { message += ` Cảnh báo — chưa cập nhật được điểm bán ngừng hoạt động: ${e.message}`; }
    // Vận đơn giao hàng: lỗi ở đây không làm hỏng phần điểm bán đã đồng bộ
    try {
      const sh = await syncShipments(db);
      message += ` Vận đơn: ${sh.total} (khớp điểm bán ${sh.matched}: ${sh.byPo} theo PO, ${sh.byName} theo tên, ${sh.byFuzzy} tên gần đúng).`;
    } catch (e) {
      message += ` Cảnh báo — chưa đồng bộ được vận đơn: ${e.message}`;
    }
    // SKU + doanh thu theo sale: cũng tách lỗi riêng
    try {
      const sk = await biSales.syncSalesAndSku(db);
      const o = sk.owner_sources;
      message += ` SKU: ${sk.sku_rows} cặp điểm bán×SKU; gắn ${sk.owners}/${sk.stores} điểm bán cho ${sk.reps} sale (theo chỉ tiêu ${o.kpi}, DMS ${o.dms}, theo doanh thu ${o.sales}, gán tay ${o.manual}); ${sk.targets} mốc chỉ tiêu; công nợ ${sk.debt_stores} điểm.`;
      if (sk.missing.length) message += ` Cảnh báo — BI không còn đọc được: ${sk.missing.join(', ')}; CRM đang giữ số liệu lần trước.`;
    } catch (e) {
      message += ` Cảnh báo — chưa đồng bộ được SKU/doanh thu sale: ${e.message}`;
    }
    // Số liệu cho trang Báo cáo BI: lỗi thì giữ số lần trước
    const reports = require('./biReports');
    try {
      const f = await reports.syncFacts(db);
      message += ` Báo cáo: ${f.rows} dòng, cập nhật ${f.changed}/${f.months} tháng.`;
    } catch (e) { message += ` Cảnh báo — chưa cập nhật được báo cáo doanh số (giữ số lần trước): ${e.message}`; }
    try { message += ` ${await reports.syncInvoices(db)} hóa đơn còn nợ.`; }
    catch (e) { message += ` Cảnh báo — chưa cập nhật được báo cáo công nợ (giữ số lần trước): ${e.message}`; }
    try { const o = await require('./biOrders').syncOrders(db); message += ` Đơn theo PO: ${o.rows} dòng.`; }
    catch (e) { message += ` Cảnh báo — chưa cập nhật được lịch sử đơn (giữ số lần trước): ${e.message}`; }
    try { const c = await require('./biCare').sync(db); message += ` Viếng thăm: ${c.visits} lượt ở ${c.shops} cửa hàng, ${c.photo_days} lượt có hình.`; if (c.plan_missing) message += ' Cảnh báo — BI không đọc được kế hoạch viếng thăm (giữ số lần trước).'; }
    catch (e) { message += ` Cảnh báo — chưa cập nhật được viếng thăm và hình trưng bày (giữ số lần trước): ${e.message}`; }
    // Đóng các việc nhắc đơn đã có đơn mới
    try {
      const closed = await require('./biLoop').reconcile(db);
      if (closed) message += ` ${closed} việc nhắc đơn đã ra đơn.`;
      const sold = await require('./biSkuOps').reconcileOffers(db);
      if (sold) message += ` ${sold} SKU đã chào được nhập.`;
    } catch (e) {
      message += ` Cảnh báo — chưa đối chiếu việc nhắc đơn: ${e.message}`;
    }
    await db.run('UPDATE bi_sync_log SET finished_at=?, status=?, stores=?, message=? WHERE id=?', [new Date().toISOString(), 'ok', n, message, log.lastID]);
    return { stores: n, rows: rows.length, message };
  } catch (err) {
    const msg = (err.hint ? `${err.message} (${err.hint})` : err.message).slice(0, 500);
    await db.run('UPDATE bi_sync_log SET finished_at=?, status=?, message=? WHERE id=?', [new Date().toISOString(), 'error', msg, log.lastID]);
    throw err;
  } finally {
    running = false;
  }
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]/g, '');

// ───────────────────────────── vận đơn giao hàng ─────────────────────────────
// Nguồn: bảng `van_chuyen` trong BI (import từ Nhất Tín). Liên kết tới điểm bán:
//   1) chính xác: "Số Tham Chiếu" của vận đơn = sale[PONum] → Mã đối tượng
//   2) dự phòng: tên điểm nhận chuẩn hóa trùng tên điểm bán trong cùng chuỗi

const DELIVERY_WINDOW_DAYS = 90;

/** 'YYYY-MM-DD' từ ISO hoặc chuỗi M/D/YYYY (BI xuất dạng 12/1/2026 = 1 tháng 12). */
function parseDay(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    let [, a, b, y] = m; a = Number(a); b = Number(b);
    const [mo, d] = a > 12 ? [b, a] : [a, b];
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  return null;
}

/** Kết quả giao từ cột "Trạng thái giao hàng" của BI. */
function outcomeOf(statusRaw, deliveredDate) {
  const s = norm(statusRaw);
  if (s === 'dunghan') return 'on_time';
  if (s === 'ntgiaotre') return 'late_carrier';        // Nhất Tín giao trễ
  if (s.startsWith('knchondv')) return 'late_internal'; // Kềm Nghĩa chọn dịch vụ chưa phù hợp
  return 'pending';                                      // chưa có kết quả / chưa cập nhật
}

const nameKey = (s) => norm(s).replace(/^wincom/, 'vincom');

async function syncShipments(db) {
  const rows = await executeDax(`EVALUATE
SELECTCOLUMNS(van_chuyen,
  "code", van_chuyen[Số vận đơn], "do", van_chuyen[Số DO], "po", van_chuyen[Số Tham Chiếu],
  "chain", van_chuyen[Kênh Bán Hàng], "to", van_chuyen[Địa chỉ nhận], "prov", van_chuyen[Đến Tỉnh],
  "svc", van_chuyen[Dịch vụ], "sent", van_chuyen[Ngày gửi], "due", van_chuyen[bc_Hạn PO],
  "done", van_chuyen[bc_NGÀY GIAO], "tt", van_chuyen[Trạng thái giao hàng], "fee", van_chuyen[Tổng tiền])`);
  if (rows.length >= 99_000) throw new Error('Bảng vận đơn quá lớn, vượt giới hạn 100.000 dòng của Power BI.');

  // PO → điểm bán (chỉ những PO có trong vận đơn)
  const poRows = await executeDax(`EVALUATE
SUMMARIZE(FILTER(sale, sale[PONum] IN VALUES(van_chuyen[Số Tham Chiếu])), sale[PONum], sale[Mã đối tượng])`);
  const poToStore = new Map();
  for (const r of poRows) {
    const po = r['sale[PONum]'], code = r['sale[Mã đối tượng]'];
    if (po && code && !poToStore.has(String(po))) poToStore.set(String(po), code);
  }

  // Chuỗi chuẩn (theo tên kênh trong bi_stores) và bảng tên điểm bán theo chuỗi để khớp dự phòng
  const storeRows = await db.all('SELECT store_code, store_name, chain FROM bi_stores');
  const canon = new Map();       // norm(chain) → tên chuỗi chuẩn
  const byChainName = new Map(); // chuỗi chuẩn → Map(nameKey → store_code)
  for (const s of storeRows) {
    if (!s.chain) continue;
    canon.set(norm(s.chain), s.chain);
    if (!byChainName.has(s.chain)) byChainName.set(s.chain, new Map());
    byChainName.get(s.chain).set(nameKey(s.store_name), s.store_code);
  }
  const storeChain = new Map(storeRows.map(s => [s.store_code, s.chain]));

  const stamp = new Date().toISOString();
  let total = 0, byPo = 0, byName = 0, byFuzzy = 0;
  const shipRows = [];
  for (const r of rows) {
    const code = r['[code]'];
    if (!code) continue;
    const po = r['[po]'] != null ? String(r['[po]']) : null;
    let chain = r['[chain]'] ? (canon.get(norm(r['[chain]'])) || String(r['[chain]'])) : null;
    let storeCode = null, matchType = null;
    if (po && poToStore.has(po)) { storeCode = poToStore.get(po); matchType = 'po'; byPo++; }
    else if (chain && byChainName.has(chain)) {
      const names = byChainName.get(chain);
      const key = nameKey(r['[to]']);
      const hit = names.get(key);
      if (hit) { storeCode = hit; matchType = 'name'; byName++; }
      else if (key.length >= 8) {
        // Gần đúng: tên này nằm trọn trong tên kia (VD "Aeon Midori Park" ⊃ "Aeon-Midori"), chỉ nhận khi duy nhất trong chuỗi
        const cands = [];
        for (const [k, code2] of names) if (k.length >= 8 && (k.includes(key) || key.includes(k))) cands.push(code2);
        if (cands.length === 1) { storeCode = cands[0]; matchType = 'fuzzy'; byFuzzy++; }
      }
    }
    if (!chain && storeCode) chain = storeChain.get(storeCode) || null;

    const sent = parseDay(r['[sent]']), due = parseDay(r['[due]']), done = parseDay(r['[done]']);
    const lead = sent && done ? Math.round((toDay(done) - toDay(sent)) / DAY) : null;
    shipRows.push([String(code), r['[do]'] != null ? String(r['[do]']) : null, po, chain, storeCode, matchType, r['[to]'] || null, r['[prov]'] || null, r['[svc]'] || null,
       sent, due, done, r['[tt]'] || null, outcomeOf(r['[tt]'], done), lead, Number(r['[fee]']) || 0, stamp]);
    total++;
  }
  await bulk(db, `INSERT INTO bi_shipments (tracking_code,do_code,po_ref,chain,store_code,match_type,recipient,province,service,ship_date,due_date,delivered_date,status_raw,outcome,lead_days,fee,synced_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(tracking_code) DO UPDATE SET do_code=excluded.do_code, po_ref=excluded.po_ref, chain=excluded.chain, store_code=excluded.store_code,
        match_type=excluded.match_type, recipient=excluded.recipient, province=excluded.province, service=excluded.service, ship_date=excluded.ship_date,
        due_date=excluded.due_date, delivered_date=excluded.delivered_date, status_raw=excluded.status_raw, outcome=excluded.outcome,
        lead_days=excluded.lead_days, fee=excluded.fee, synced_at=excluded.synced_at`, shipRows);
  await db.run('DELETE FROM bi_shipments WHERE synced_at IS NULL OR synced_at < ?', [stamp]);
  return { total, matched: byPo + byName + byFuzzy, byPo, byName, byFuzzy };
}

/** Ngày gửi mới nhất trong dữ liệu vận đơn — mốc để tính "90 ngày gần nhất" (dữ liệu vận đơn không cập nhật theo ngày). */
async function deliveryAsOf(db) {
  const r = await db.get('SELECT MAX(ship_date) AS d FROM bi_shipments');
  return r?.d || null;
}

function deliveryWindowStart(asOf) {
  return asOf ? fmtDay(toDay(asOf) - DELIVERY_WINDOW_DAYS * DAY) : null;
}

function packDelivery(row) {
  const resolved = row.n - row.pending;
  const late = row.late_carrier + row.late_internal;
  return {
    shipments: row.n, on_time: row.on_time, late_carrier: row.late_carrier, late_internal: row.late_internal, pending: row.pending,
    late_rate: resolved > 0 ? Math.round((late / resolved) * 1000) / 10 : null,
    last_ship: row.last_ship || null,
  };
}

const DELIVERY_AGG = `COUNT(*) AS n,
  SUM(CASE WHEN outcome='on_time' THEN 1 ELSE 0 END) AS on_time,
  SUM(CASE WHEN outcome='late_carrier' THEN 1 ELSE 0 END) AS late_carrier,
  SUM(CASE WHEN outcome='late_internal' THEN 1 ELSE 0 END) AS late_internal,
  SUM(CASE WHEN outcome='pending' THEN 1 ELSE 0 END) AS pending,
  MAX(ship_date) AS last_ship`;

/** Thống kê giao hàng 90 ngày theo từng điểm bán: Map(store_code → delivery). */
async function deliveryByStore(db) {
  const asOf = await deliveryAsOf(db);
  const map = new Map();
  if (!asOf) return { asOf, map };
  const rows = await db.all(`SELECT store_code, ${DELIVERY_AGG} FROM bi_shipments WHERE store_code IS NOT NULL AND ship_date >= ? GROUP BY store_code`, [deliveryWindowStart(asOf)]);
  rows.forEach(r => map.set(r.store_code, packDelivery(r)));
  return { asOf, map };
}

/** Thống kê giao hàng 90 ngày gộp theo một danh sách chuỗi. */
async function deliveryByChains(db, channels) {
  const asOf = await deliveryAsOf(db);
  if (!asOf || !channels.length) return { asOf, summary: null };
  const row = await db.get(`SELECT ${DELIVERY_AGG} FROM bi_shipments WHERE chain IN (${channels.map(() => '?').join(',')}) AND ship_date >= ?`, [...channels, deliveryWindowStart(asOf)]);
  return { asOf, summary: row && row.n ? packDelivery(row) : null };
}

// ───────────────────────────── ghép chuỗi CRM ↔ BI ─────────────────────────────

// Tên chuỗi trong CRM (lookup chain_system) → kênh trong BI. Khớp tên chuẩn hóa tự động xử lý phần còn lại.
const CHAIN_ALIASES = {
  [norm('Big C / GO!')]: ['GO'],
  [norm('Co.opmart')]: ['COOPMART', 'COOPXTRA', 'COOPFOOD'],
  [norm('WinMart / WinMart+')]: ['WINMART'],
};

/** Trả về danh sách kênh BI ứng với giá trị chain_system của CRM. `known` = các kênh BI đang có. */
function autoChannels(chainSystem, known) {
  if (!chainSystem) return [];
  const key = norm(chainSystem);
  if (CHAIN_ALIASES[key]) return CHAIN_ALIASES[key].filter(c => known.includes(c));
  const exact = known.filter(c => norm(c) === key);
  if (exact.length) return exact;
  return known.filter(c => norm(c).length >= 5 && (key.includes(norm(c)) || norm(c).includes(key)) && key.length >= 5);
}

/** Kênh BI của một khách CRM: ưu tiên chọn tay (bi_channel), sau đó tự khớp theo chain_system. */
function resolveChannels(customer, known) {
  if (customer.bi_channel) {
    const list = String(customer.bi_channel).split(',').map(s => s.trim()).filter(Boolean);
    return { channels: list, linked_by: 'manual' };
  }
  const auto = autoChannels(customer.chain_system, known);
  return { channels: auto, linked_by: auto.length ? 'auto' : null };
}

async function knownChannels() {
  const db = await getDb();
  const rows = await db.all('SELECT DISTINCT chain FROM bi_stores WHERE chain IS NOT NULL ORDER BY chain');
  return rows.map(r => r.chain);
}

function decorateStore(row, now = todayMs()) {
  const d = deriveStatus(row.last_order, row.cycle_days, now);
  const trend = row.rev_prev_3m > 0 ? Math.round(((row.rev_3m - row.rev_prev_3m) / row.rev_prev_3m) * 1000) / 10 : null;
  let monthly = [];
  try { monthly = JSON.parse(row.monthly_json || '[]'); } catch {}
  const { monthly_json, ...rest } = row;
  // điểm đã duyệt ngừng: không còn nhịp để nói đến hạn hay trễ
  const closed = row.closed_id ? { status: 'Ngừng hoạt động', expected_next: null, overdue_ratio: null, days_overdue: 0 } : null;
  return { ...rest, ...d, ...closed, trend_pct: trend, monthly };
}

const STATUS_ORDER = { 'Ngưng đặt': 0, 'Trễ đơn': 1, 'Đến hạn': 2, 'Ít dữ liệu': 3, 'Đúng nhịp': 4, 'Ngừng hoạt động': 5 };
// Cùng trạng thái → điểm doanh thu lớn lên trước (nhắc điểm quan trọng trước), rồi tới số ngày trễ
const sortStores = (a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || (b.revenue_12m - a.revenue_12m) || ((b.days_overdue || 0) - (a.days_overdue || 0));

module.exports = {
  ensureTables, sync, isRunning, deriveStatus, computeStoreStats,
  autoChannels, resolveChannels, knownChannels, decorateStore, sortStores,
  deliveryByStore, deliveryByChains, deliveryAsOf, outcomeOf, parseDay, DELIVERY_WINDOW_DAYS,
};
