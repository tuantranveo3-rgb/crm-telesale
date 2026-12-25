// Báo cáo đọc từ BI (BI mảng sale, khách MT) cho người không có tài khoản Power BI:
//   1. Sản lượng – doanh thu so cùng kỳ   2. Tần suất đặt hàng   3. Công nợ theo hóa đơn
// Doanh thu = SUM(sale[Doanh thu]), sản lượng = SUM(sale[Số lượng]): bằng đúng measure dt_thuan_th / sl_th trong file BI.
// KHÔNG lấy giá vốn / lãi gộp: sale xem được trang này.

const crypto = require('crypto');
const { executeDax } = require('./powerbi');
const { deriveStatus } = require('./biSync');

const OTHER = '(chiết khấu, điều chỉnh)';
const pad = (n) => String(n).padStart(2, '0');
const addYm = (k, n) => { const [y, m] = k.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
const lastYear = (k) => addYm(k, -12);
const isYm = (k) => /^\d{4}-(0[1-9]|1[0-2])$/.test(k || '');
const num = (v) => Number(v) || 0;
const pct = (a, b) => (b > 0 ? Math.round((a - b) / b * 1000) / 10 : null);
const nowYm = () => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}`; };
const bad = (m) => Object.assign(new Error(m), { status: 400 });

let ensured = null;
function ensureTables(db) {
  if (ensured) return ensured;
  ensured = (async () => {
    await db.run(`CREATE TABLE IF NOT EXISTS bi_fact (
      ym TEXT NOT NULL, store_code TEXT NOT NULL, sku TEXT NOT NULL, qty REAL DEFAULT 0, revenue REAL DEFAULT 0,
      PRIMARY KEY (ym, store_code, sku))`);
    // cùng kỳ của tháng đang chạy, chỉ tính tới cùng ngày
    await db.run(`CREATE TABLE IF NOT EXISTS bi_fact_cut (store_code TEXT NOT NULL, sku TEXT NOT NULL, qty REAL DEFAULT 0, revenue REAL DEFAULT 0, PRIMARY KEY (store_code, sku))`);
    await db.run('CREATE TABLE IF NOT EXISTS bi_fact_stores (store_code TEXT PRIMARY KEY, name TEXT, chain TEXT)');
    await db.run('CREATE TABLE IF NOT EXISTS bi_fact_skus (sku TEXT PRIMARY KEY, name TEXT, grp TEXT)');
    await db.run(`CREATE TABLE IF NOT EXISTS bi_invoices (
      id INTEGER PRIMARY KEY, store_code TEXT, store_name TEXT, chain TEXT, invoice_no TEXT, po TEXT,
      inv_date DATE, due_date DATE, amount REAL DEFAULT 0, remaining REAL DEFAULT 0, age INTEGER)`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_invoices_store ON bi_invoices(store_code)');
    await db.run('CREATE TABLE IF NOT EXISTS bi_report_meta (k TEXT PRIMARY KEY, v TEXT)');
  })().catch(e => { ensured = null; throw e; });
  return ensured;
}

// ───────────────────────────── đồng bộ ─────────────────────────────

/** Câu lệnh thay toàn bộ một phần bảng. Truyền dữ liệu bằng JSON: 1 lệnh cho 2.000 dòng, tránh hàng trăm lượt gọi mạng tới Turso. */
function replaceStmts(table, cols, rows, del) {
  const out = [del];
  const sel = cols.map((_, i) => `json_extract(value, '$[${i}]')`).join(', ');
  for (let i = 0; i < rows.length; i += 2000) out.push([`INSERT INTO ${table} (${cols.join(', ')}) SELECT ${sel} FROM json_each(?)`, [JSON.stringify(rows.slice(i, i + 2000))]]);
  return out;
}
const metaStmt = (k, v) => ['INSERT INTO bi_report_meta (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [k, v]];
async function meta(db) { return Object.fromEntries((await db.all("SELECT k, v FROM bi_report_meta WHERE k NOT LIKE '_:%'")).map(r => [r.k, r.v])); }

function toRows(rows) {
  // SKU trống (chiết khấu tiền, điều chỉnh…) gom vào một dòng để tổng vẫn bằng BI
  const by = new Map();
  for (const r of rows) {
    const code = r['sale[Mã đối tượng]']; if (!code) continue;
    const sku = String(r['sale[SKU]'] || '').trim() || OTHER;
    const key = `${code}|${sku}`, cur = by.get(key) || [code, sku, 0, 0];
    cur[2] += num(r['[sl]']); cur[3] += num(r['[dt]']); by.set(key, cur);
  }
  return [...by.values()].map(r => [r[0], r[1], r[2], Math.round(r[3])]).filter(r => r[2] || r[3]).sort((a, b) => (a[0] + '|' + a[1] < b[0] + '|' + b[1] ? -1 : 1));
}
const limitCheck = (rows, what) => { if (rows.length >= 99_000) throw new Error(`${what}: vượt giới hạn 100.000 dòng của Power BI.`); return rows; };

async function syncFacts(db) {
  await ensureTables(db);
  const MT = 'sale[CustomerGroup_2] = "3. MT"';
  const asOf = String((await executeDax(`EVALUATE ROW("d", CALCULATE(MAX(sale[Ngày chứng từ]), ${MT}))`))[0]?.['[d]'] || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error('không đọc được ngày số liệu mới nhất');
  const last = asOf.slice(0, 7), firstYear = Number(addYm(last, -11).slice(0, 4)) - 1;   // 12 tháng chọn được đều có đủ cùng kỳ và lũy kế năm

  // Đọc hết rồi mới ghi: lỗi giữa chừng thì số cũ còn nguyên
  const months = new Map();
  for (let y = firstYear; y <= Number(last.slice(0, 4)); y++) {
    const rows = limitCheck(await executeDax(`EVALUATE SUMMARIZE(FILTER(sale, ${MT} && sale[Năm] = ${y}), sale[Mã đối tượng], sale[SKU], sale[Tháng], "sl", SUM(sale[Số lượng]), "dt", SUM(sale[Doanh thu]))`), `Doanh số ${y}`);
    if (!rows.length) throw new Error(`BI không trả về doanh số năm ${y}`);
    const by = new Map();
    for (const r of rows) { const k = `${y}-${pad(r['sale[Tháng]'])}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
    for (const [k, list] of by) months.set(k, toRows(list));
  }
  const partial = last === nowYm();
  const cutYm = lastYear(last), [cy, cm] = cutYm.split('-').map(Number), day = Number(asOf.slice(8, 10));
  const cut = partial ? toRows(await executeDax(`EVALUATE SUMMARIZE(FILTER(sale, ${MT} && sale[Năm] = ${cy} && sale[Tháng] = ${cm} && sale[Ngày] <= ${day}), sale[Mã đối tượng], sale[SKU], "sl", SUM(sale[Số lượng]), "dt", SUM(sale[Doanh thu]))`)) : [];
  const since = `sale[Năm] >= ${firstYear}`;
  const stores = limitCheck(await executeDax(`EVALUATE SUMMARIZE(FILTER(sale, ${MT} && ${since}), sale[Mã đối tượng], "ten", MAX(sale[Tên đối tượng]), "kenh", MAX(sale[Kênh Bán Hàng]))`), 'Tên điểm bán');
  const skus = limitCheck(await executeDax(`EVALUATE SUMMARIZE(FILTER(sale, ${MT} && ${since}), sale[SKU], "ten", MAX(sale[Tên vật tư]), "nhom", MAX(sale[ProductGroup_2]))`), 'Tên SKU');

  // Chỉ ghi lại tháng có số thay đổi (tháng cũ hầu như đứng yên)
  const old = new Map((await db.all("SELECT k, v FROM bi_report_meta WHERE k LIKE 'h:%'")).map(r => [r.k.slice(2), r.v]));
  let changed = 0;
  for (const [k, rows] of months) {
    const hash = crypto.createHash('sha1').update(JSON.stringify(rows)).digest('hex');
    if (old.get(k) === hash) continue;
    await db.batch([...replaceStmts('bi_fact', ['ym', 'store_code', 'sku', 'qty', 'revenue'], rows.map(r => [k, ...r]), ['DELETE FROM bi_fact WHERE ym = ?', [k]]), metaStmt('h:' + k, hash)], { repeatable: true });
    changed++;
  }
  const gone = [...old.keys()].filter(k => !months.has(k));
  if (gone.length) await db.batch(gone.flatMap(k => [['DELETE FROM bi_fact WHERE ym = ?', [k]], ['DELETE FROM bi_report_meta WHERE k = ?', ['h:' + k]]]), { repeatable: true });
  await db.batch([
    ...replaceStmts('bi_fact_cut', ['store_code', 'sku', 'qty', 'revenue'], cut, ['DELETE FROM bi_fact_cut', []]),
    ...replaceStmts('bi_fact_stores', ['store_code', 'name', 'chain'], stores.filter(r => r['sale[Mã đối tượng]']).map(r => [r['sale[Mã đối tượng]'], r['[ten]'], r['[kenh]']]), ['DELETE FROM bi_fact_stores', []]),
    ...replaceStmts('bi_fact_skus', ['sku', 'name', 'grp'], skus.filter(r => String(r['sale[SKU]'] || '').trim()).map(r => [String(r['sale[SKU]']).trim(), r['[ten]'], r['[nhom]'] || null]), ['DELETE FROM bi_fact_skus', []]),
    metaStmt('as_of', asOf), metaStmt('partial', partial ? '1' : ''),
  ], { repeatable: true });
  return { months: months.size, changed, rows: [...months.values()].reduce((s, r) => s + r.length, 0) };
}

async function syncInvoices(db) {
  await ensureTables(db);
  const asOf = String((await executeDax(`EVALUATE ROW("d", MAX('Hóa đơn'[Ngày chứng từ]))`))[0]?.['[d]'] || '').slice(0, 10);
  if (!asOf) throw new Error('bảng hóa đơn trống');
  const t = "'Hóa đơn'";
  const rows = limitCheck(await executeDax(`EVALUATE SELECTCOLUMNS(FILTER(${t}, ${t}[Du_No_FIFO] > 0), "code", ${t}[Mã đối tượng], "ten", ${t}[Tên đối tượng], "kenh", ${t}[Kênh Bán Hàng], "so", ${t}[Số chứng từ], "po", ${t}[PONum],
    "ngay", ${t}[Ngày chứng từ], "han", ${t}[Payment deadline], "tien", ${t}[Tong_tien], "con", ${t}[Du_No_FIFO], "tuoi", ${t}[Tuoi_No_FIFO])`), 'Hóa đơn');
  const d = (v) => (v ? String(v).slice(0, 10) : null);
  await db.batch([
    ...replaceStmts('bi_invoices', ['store_code', 'store_name', 'chain', 'invoice_no', 'po', 'inv_date', 'due_date', 'amount', 'remaining', 'age'],
      rows.map(r => [r['[code]'], r['[ten]'], r['[kenh]'], r['[so]'], r['[po]'], d(r['[ngay]']), d(r['[han]']), Math.round(num(r['[tien]'])), Math.round(num(r['[con]'])), num(r['[tuoi]'])]), ['DELETE FROM bi_invoices', []]),
    metaStmt('debt_as_of', asOf),
  ], { repeatable: true });
  return rows.length;
}

// ───────────────────────────── đọc báo cáo ─────────────────────────────

/** Điều kiện theo sale phụ trách. b = bi_stores. rep null = tất cả, '__none' = điểm đang mua mà chưa gán sale. */
function repCond(rep) {
  if (!rep) return { sql: '1=1', args: [] };
  if (rep === '__none') return { sql: 'b.store_code IS NOT NULL AND b.owner_rep IS NULL', args: [] };
  return { sql: 'b.owner_rep = ?', args: [rep] };
}
const CHAIN_OF_STORE = 'b.chain';
/** Điều kiện theo sale và hệ thống. chainExpr = biểu thức tên hệ thống trong câu truy vấn. */
function scope(rep, chain, chainExpr) {
  const rc = repCond(rep);
  return chain ? { sql: `${rc.sql} AND ${chainExpr} = ?`, args: [...rc.args, chain] } : rc;
}
const CHAIN = "COALESCE(b.chain, fs.chain, '(không rõ)')";
const GRP = `COALESCE(k.grp, '${OTHER}')`;
const GROUPS = {
  chain: { key: CHAIN, name: CHAIN, sub: 'NULL' },
  store: { key: 'f.store_code', name: 'MAX(COALESCE(b.store_name, fs.name, f.store_code))', sub: `MAX(${CHAIN})` },
  grp: { key: GRP, name: GRP, sub: 'NULL' },
  sku: { key: 'f.sku', name: 'MAX(COALESCE(k.name, f.sku))', sub: `MAX(${GRP})` },
};
const JOINS = 'LEFT JOIN bi_stores b ON b.store_code = f.store_code LEFT JOIN bi_fact_stores fs ON fs.store_code = f.store_code LEFT JOIN bi_fact_skus k ON k.sku = f.sku';

async function sales(db, { rep, month, period, group, chain, store, grp }) {
  await ensureTables(db);
  const m = await meta(db);
  if (!m.as_of) return { empty: true, rows: [], months: [] };
  const last = m.as_of.slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => addYm(last, -i));
  if (month && !isYm(month)) throw bad('Tháng không hợp lệ');
  const to = months.includes(month) ? month : last;
  const ytd = period === 'ytd', from = ytd ? `${to.slice(0, 4)}-01` : to;
  const g = GROUPS[group] || GROUPS.chain;
  const isCut = !!m.partial && to === last;   // tháng đang chạy: cùng kỳ chỉ tính tới cùng ngày
  const lyFrom = lastYear(from), lyTo = isCut ? addYm(lastYear(to), -1) : lastYear(to);

  const rc = scope(rep, chain, CHAIN), conds = [rc.sql], args = [...rc.args];
  if (store) { conds.push('f.store_code = ?'); args.push(store); }
  if (grp) { conds.push(`${GRP} = ?`); args.push(grp); }
  const where = conds.join(' AND ');

  const raw = await db.all(`WITH f AS (
      SELECT store_code, sku, qty, revenue, 0 AS qty_ly, 0 AS rev_ly FROM bi_fact WHERE ym BETWEEN ? AND ?
      UNION ALL SELECT store_code, sku, 0, 0, qty, revenue FROM bi_fact WHERE ym BETWEEN ? AND ?
      ${isCut ? 'UNION ALL SELECT store_code, sku, 0, 0, qty, revenue FROM bi_fact_cut' : ''})
    SELECT ${g.key} AS key, ${g.name} AS name, ${g.sub} AS sub, SUM(f.revenue) AS revenue, SUM(f.rev_ly) AS revenue_ly, SUM(f.qty) AS qty, SUM(f.qty_ly) AS qty_ly,
      COUNT(DISTINCT CASE WHEN f.revenue > 0 THEN f.store_code END) AS stores
    FROM f ${JOINS} WHERE ${where} GROUP BY ${g.key}`, [from, to, lyFrom, lyTo, ...args]);
  const total = raw.reduce((t, r) => ({ revenue: t.revenue + r.revenue, revenue_ly: t.revenue_ly + r.revenue_ly, qty: t.qty + r.qty, qty_ly: t.qty_ly + r.qty_ly }), { revenue: 0, revenue_ly: 0, qty: 0, qty_ly: 0 });
  const shape = (r) => ({ ...r, rev_pct: pct(r.revenue, r.revenue_ly), qty_pct: pct(r.qty, r.qty_ly), diff: r.revenue - r.revenue_ly });
  const rows = raw.filter(r => r.revenue || r.revenue_ly || r.qty || r.qty_ly).map(r => ({ ...shape(r), share: total.revenue > 0 ? Math.round(r.revenue / total.revenue * 1000) / 10 : null }))
    .sort((a, b) => b.revenue - a.revenue || b.revenue_ly - a.revenue_ly);

  // biểu đồ: 12 tháng của năm đang xem và năm trước
  const y = Number(to.slice(0, 4));
  const by = new Map((await db.all(`SELECT f.ym, SUM(f.revenue) AS revenue, SUM(f.qty) AS qty FROM bi_fact f ${JOINS} WHERE f.ym BETWEEN ? AND ? AND ${where} GROUP BY f.ym`, [`${y - 1}-01`, `${y}-12`, ...args])).map(r => [r.ym, r]));
  const chart = Array.from({ length: 12 }, (_, i) => {
    const k = `${y}-${pad(i + 1)}`, c = by.get(k), p = by.get(lastYear(k));
    return { month: i + 1, revenue: k > last ? null : c?.revenue || 0, revenue_ly: p?.revenue || 0, qty: k > last ? null : c?.qty || 0, qty_ly: p?.qty || 0 };
  });

  let target = null;
  if (!ytd && !chain && !store && !grp) {
    const t = await db.get(`SELECT SUM(target) AS t FROM bi_sale_targets WHERE ym = ? ${rep ? 'AND rep = ?' : ''}`, rep ? [to, rep === '__none' ? '' : rep] : [to]);
    target = t?.t || null;
  }
  return { as_of: m.as_of, months, month: to, period: ytd ? 'ytd' : 'month', cut_day: isCut ? Number(m.as_of.slice(8, 10)) : null, year: y, total: { ...shape(total), target }, chart, rows };
}

/** Số ngày có xuất hàng của từng điểm bán trong 6 tháng gần nhất. */
async function frequency(db, { rep, chain }) {
  await ensureTables(db);
  const lastDay = (await db.get('SELECT MAX(day) AS d FROM bi_store_day'))?.d;
  if (!lastDay) return { empty: true, rows: [], months: [] };
  const last = String(lastDay).slice(0, 7), months = Array.from({ length: 6 }, (_, i) => addYm(last, i - 5));
  const rc = scope(rep, chain, CHAIN_OF_STORE);
  const stores = await db.all(`SELECT b.store_code, b.store_name, b.chain, b.last_order, b.cycle_days, b.revenue_12m, b.owner_rep, b.closed_id, r.name AS rep_name
    FROM bi_stores b LEFT JOIN bi_reps r ON r.code = b.owner_rep WHERE ${rc.sql}`, rc.args);
  const cnt = await db.all(`SELECT d.store_code, substr(d.day, 1, 7) AS ym, COUNT(*) AS n, SUM(d.revenue) AS rev FROM bi_store_day d JOIN bi_stores b ON b.store_code = d.store_code
    WHERE d.revenue > 0 AND d.day >= ? AND ${rc.sql} GROUP BY d.store_code, substr(d.day, 1, 7)`, [`${months[0]}-01`, ...rc.args]);
  const by = new Map();
  for (const c of cnt) { if (!by.has(c.store_code)) by.set(c.store_code, new Map()); by.get(c.store_code).set(c.ym, c); }
  const rows = stores.map(s => {
    const c = by.get(s.store_code) || new Map(), counts = months.map(k => c.get(k)?.n || 0);
    const total = counts.reduce((a, b) => a + b, 0), rev = [...c.values()].reduce((a, x) => a + x.rev, 0);
    const full = counts.slice(0, 5);   // tháng đang chạy chưa đủ ngày nên không tính vào trung bình
    return { ...s, status: s.closed_id ? 'Ngừng hoạt động' : deriveStatus(s.last_order, s.cycle_days).status, counts, total, avg_month: Math.round(full.reduce((a, b) => a + b, 0) / 5 * 10) / 10, avg_value: total ? Math.round(rev / total) : null };
  }).sort((a, b) => b.revenue_12m - a.revenue_12m);
  return {
    as_of: String(lastDay).slice(0, 10), months, rows,
    totals: months.map((_, i) => ({ orders: rows.reduce((s, r) => s + r.counts[i], 0), stores: rows.filter(r => r.counts[i]).length })),
  };
}

/** Công nợ theo điểm bán, chia theo tuổi nợ (số ngày từ ngày hóa đơn, như BI). */
const DEBT_CHAIN = 'COALESCE(b.chain, i.chain)';
async function debt(db, { rep, chain }) {
  await ensureTables(db);
  const asOf = (await meta(db)).debt_as_of;
  if (!asOf) return { empty: true, rows: [] };
  const rc = scope(rep, chain, DEBT_CHAIN);
  const rows = await db.all(`SELECT i.store_code, MAX(i.store_name) AS store_name, MAX(i.chain) AS chain, MAX(r.name) AS rep_name, COUNT(*) AS invoices, SUM(i.remaining) AS total,
      SUM(CASE WHEN i.due_date < ? THEN i.remaining ELSE 0 END) AS overdue,
      SUM(CASE WHEN i.age <= 30 THEN i.remaining ELSE 0 END) AS a30, SUM(CASE WHEN i.age BETWEEN 31 AND 60 THEN i.remaining ELSE 0 END) AS a60,
      SUM(CASE WHEN i.age BETWEEN 61 AND 90 THEN i.remaining ELSE 0 END) AS a90, SUM(CASE WHEN i.age > 90 THEN i.remaining ELSE 0 END) AS a90p
    FROM bi_invoices i LEFT JOIN bi_stores b ON b.store_code = i.store_code LEFT JOIN bi_reps r ON r.code = b.owner_rep
    WHERE ${rc.sql} GROUP BY i.store_code ORDER BY overdue DESC, total DESC`, [asOf, ...rc.args]);
  const total = {};
  for (const k of ['total', 'overdue', 'a30', 'a60', 'a90', 'a90p', 'invoices']) total[k] = rows.reduce((s, r) => s + r[k], 0);
  return { as_of: asOf, total, rows };
}

async function invoices(db, { rep, chain, store }) {
  await ensureTables(db);
  const asOf = (await meta(db)).debt_as_of || '', rc = scope(rep, chain, DEBT_CHAIN);
  const rows = await db.all(`SELECT i.store_code, i.store_name, i.chain, i.invoice_no, i.po, i.inv_date, i.due_date, i.amount, i.remaining, i.age, CASE WHEN i.due_date < ? THEN 1 ELSE 0 END AS overdue
    FROM bi_invoices i LEFT JOIN bi_stores b ON b.store_code = i.store_code WHERE ${rc.sql} ${store ? 'AND i.store_code = ?' : ''} ORDER BY i.due_date, i.store_code`, [asOf, ...rc.args, ...(store ? [store] : [])]);
  return { as_of: asOf, rows };
}

// ───────────────────────────── Excel ─────────────────────────────

const GROUP_LABEL = { chain: 'Chuỗi', store: 'Điểm bán', grp: 'Nhóm sản phẩm', sku: 'SKU' };
const vn = (d) => String(d || '').slice(0, 10).split('-').reverse().join('/');

/** Trả về [{ name, note, cols: [[tiêu đề, độ rộng, 'n' nếu là số]], rows }] để ghi ra file Excel. */
async function sheets(db, type, q) {
  if (type === 'sales') {
    const d = await sales(db, q), group = GROUPS[q.group] ? q.group : 'chain', coded = group === 'store' || group === 'sku';
    if (d.empty) throw bad('Chưa có số liệu, cần đồng bộ từ BI trước');
    const when = `${d.period === 'ytd' ? 'Lũy kế từ đầu năm đến' : 'Tháng'} ${d.month.split('-').reverse().join('/')}`;
    const filter = [q.chain, q.store, q.grp].filter(Boolean).join(', ');
    return [{
      name: 'San luong - doanh thu', note: `${when}. Số liệu BI đến ${vn(d.as_of)}${d.cut_day ? `, tháng này năm trước chỉ tính tới ngày ${d.cut_day}` : ''}.${filter ? ` Lọc: ${filter}.` : ''}`,
      cols: [...(coded ? [['Mã', 14]] : []), [GROUP_LABEL[group], 40], ...(coded ? [[group === 'store' ? 'Chuỗi' : 'Nhóm sản phẩm', 18]] : []), ['Doanh thu', 16, 'n'], ['Cùng kỳ', 16, 'n'], ['Chênh lệch', 16, 'n'], ['% doanh thu', 12], ['Sản lượng', 12, 'n'], ['SL cùng kỳ', 12, 'n'], ['% sản lượng', 12], ['Tỷ trọng %', 12]],
      rows: d.rows.map(r => [...(coded ? [r.key] : []), r.name, ...(coded ? [r.sub] : []), r.revenue, r.revenue_ly, r.diff, r.rev_pct, r.qty, r.qty_ly, r.qty_pct, r.share]),
    }];
  }
  if (type === 'frequency') {
    const d = await frequency(db, q);
    return [{
      name: 'Tan suat dat hang', note: `Số ngày có xuất hàng trong tháng. Số liệu BI đến ${vn(d.as_of)}.`,
      cols: [['Mã', 14], ['Điểm bán', 40], ['Chuỗi', 16], ['Sale', 20], ...d.months.map(k => [k.split('-').reverse().join('/'), 10, 'n']), ['TB/tháng', 10], ['Chu kỳ (ngày)', 13], ['Đơn cuối', 12], ['Trạng thái', 14], ['Giá trị TB/đơn', 16, 'n']],
      rows: d.rows.map(r => [r.store_code, r.store_name, r.chain, r.rep_name, ...r.counts, r.avg_month, r.cycle_days, vn(r.last_order), r.status, r.avg_value]),
    }];
  }
  if (type === 'debt') {
    const d = await debt(db, q), inv = await invoices(db, q), note = `Theo file công nợ trong BI, hóa đơn đến ${vn(d.as_of)}. Khoản khách trả sau ngày này chưa được trừ.`;
    return [
      { name: 'Theo diem ban', note, cols: [['Mã', 14], ['Điểm bán', 40], ['Chuỗi', 16], ['Sale', 20], ['Còn nợ', 16, 'n'], ['Quá hạn', 16, 'n'], ['≤30 ngày', 16, 'n'], ['31-60 ngày', 16, 'n'], ['61-90 ngày', 16, 'n'], ['>90 ngày', 16, 'n'], ['Số hóa đơn', 12, 'n']],
        rows: d.rows.map(r => [r.store_code, r.store_name, r.chain, r.rep_name, r.total, r.overdue, r.a30, r.a60, r.a90, r.a90p, r.invoices]) },
      { name: 'Hoa don', note, cols: [['Mã', 14], ['Điểm bán', 40], ['Chuỗi', 16], ['Số hóa đơn', 18], ['PO', 20], ['Ngày hóa đơn', 14], ['Hạn thanh toán', 14], ['Giá trị', 16, 'n'], ['Còn nợ', 16, 'n'], ['Tuổi nợ (ngày)', 14, 'n'], ['Quá hạn', 10]],
        rows: inv.rows.map(r => [r.store_code, r.store_name, r.chain, r.invoice_no, r.po, vn(r.inv_date), vn(r.due_date), r.amount, r.remaining, r.age, r.overdue ? 'Có' : '']) },
    ];
  }
  throw bad('Loại báo cáo không hợp lệ');
}

module.exports = { ensureTables, syncFacts, syncInvoices, sales, frequency, debt, invoices, sheets, replaceStmts, metaStmt, addYm, isYm, nowYm, vn, bad, repCond, scope, CHAIN_OF_STORE };
