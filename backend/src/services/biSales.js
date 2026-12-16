// SKU theo điểm bán (sức mua, SKU chậm, SKU còn thiếu) và doanh thu / chỉ tiêu theo sale — từ Power BI (BI mảng sale).
//
// Gắn doanh thu cho sale: cột `Nhân viên KD` của bảng `sale` chỉ có ở một phần dòng (từ T11 trở đi gần như trống),
// nên KHÔNG cộng theo từng dòng mà gắn theo "sale chủ điểm bán": mỗi điểm bán thuộc sale có doanh thu lớn nhất
// (ưu tiên 6 tháng gần nhất, chỉ tính dòng có tên sale). Toàn bộ doanh thu của điểm bán đó được ghi cho sale này.

const { executeDax } = require('./powerbi');
const { bulk } = require('./dbBulk');

const DAY = 86_400_000;
const SKU_ACTIVE_DAYS = 90;      // SKU có mua trong 90 ngày gần nhất = đang bán
const SLOW_MIN_DATES = 2;        // SKU đã từng mua >= 2 ngày trong 12 tháng mà quá 90 ngày chưa mua lại = "chậm"
const GAP_MIN_PENETRATION = 0.4; // SKU được >= 40% điểm bán cùng chuỗi mua mà điểm này chưa mua = "còn thiếu"
const GAP_MIN_STORES = 3;

const toDay = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fmtDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const todayMs = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };
const addMonths = (ms, k) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, d.getUTCDate()); };
const dateLit = (ms) => { const d = new Date(ms); return `DATE(${d.getUTCFullYear()},${d.getUTCMonth() + 1},${d.getUTCDate()})`; };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]/g, '');
const ym = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const num = (v) => Number(v) || 0;

let ensured = null;
function ensureTables(db) {
  if (ensured) return ensured;
  ensured = (async () => {
    await db.run(`CREATE TABLE IF NOT EXISTS bi_sku_names (sku TEXT PRIMARY KEY, name TEXT, grp TEXT)`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_store_sku (
      store_code TEXT NOT NULL, sku TEXT NOT NULL,
      qty_12m REAL DEFAULT 0, rev_12m REAL DEFAULT 0, n_dates INTEGER DEFAULT 0,
      first_date DATE, last_date DATE,
      qty_90d REAL DEFAULT 0, rev_90d REAL DEFAULT 0, qty_p90d REAL DEFAULT 0,
      PRIMARY KEY (store_code, sku))`);
    await db.run('CREATE INDEX IF NOT EXISTS idx_bi_store_sku_sku ON bi_store_sku(sku)');
    await db.run(`CREATE TABLE IF NOT EXISTS bi_store_month (
      store_code TEXT NOT NULL, ym TEXT NOT NULL, rep TEXT NOT NULL DEFAULT '', revenue REAL DEFAULT 0,
      PRIMARY KEY (store_code, ym, rep))`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_sale_targets (
      rep TEXT NOT NULL, ym TEXT NOT NULL, target REAL DEFAULT 0, PRIMARY KEY (rep, ym))`);
    try { await db.run('ALTER TABLE bi_stores ADD COLUMN owner_rep TEXT'); } catch {}
    try { await db.run('ALTER TABLE users ADD COLUMN bi_rep TEXT'); } catch {}
  })().catch(e => { ensured = null; throw e; });
  return ensured;
}

// ───────────────────────────── đồng bộ ─────────────────────────────

async function syncSalesAndSku(db) {
  await ensureTables(db);
  const now = todayMs();
  const from12 = addMonths(now, -12);
  const monthStart = Date.UTC(new Date(from12).getUTCFullYear(), new Date(from12).getUTCMonth(), 1);
  const mt = (since) => `FILTER(sale, sale[CustomerGroup_2] = "3. MT" && sale[Ngày chứng từ] >= ${dateLit(since)})`;
  const check = (rows, what) => { if (rows.length >= 99_000) throw new Error(`${what}: kết quả quá lớn (${rows.length} dòng).`); return rows; };

  // 1) Doanh thu điểm bán × sale × tháng
  const monthRows = check(await executeDax(`EVALUATE SUMMARIZE(${mt(monthStart)}, sale[Mã đối tượng], sale[Nhân viên KD], sale[Năm], sale[Tháng], "dt", SUM(sale[Doanh thu]))`), 'Doanh thu theo tháng');
  // 2) SKU: 12 tháng / 90 ngày gần nhất / 90 ngày trước đó
  const skuAll = check(await executeDax(`EVALUATE SUMMARIZE(${mt(from12)}, sale[Mã đối tượng], sale[SKU], "qty", SUM(sale[Số lượng]), "rev", SUM(sale[Doanh thu]), "nd", DISTINCTCOUNT(sale[Ngày chứng từ]), "d1", MIN(sale[Ngày chứng từ]), "d2", MAX(sale[Ngày chứng từ]))`), 'SKU 12 tháng');
  const sku90 = check(await executeDax(`EVALUATE SUMMARIZE(${mt(addMonths(now, 0) - 90 * DAY)}, sale[Mã đối tượng], sale[SKU], "qty", SUM(sale[Số lượng]), "rev", SUM(sale[Doanh thu]))`), 'SKU 90 ngày');
  const skuP90 = check(await executeDax(`EVALUATE SUMMARIZE(FILTER(sale, sale[CustomerGroup_2] = "3. MT" && sale[Ngày chứng từ] >= ${dateLit(now - 180 * DAY)} && sale[Ngày chứng từ] < ${dateLit(now - 90 * DAY)}), sale[Mã đối tượng], sale[SKU], "qty", SUM(sale[Số lượng]))`), 'SKU 90 ngày trước');
  const names = check(await executeDax(`EVALUATE SUMMARIZE(${mt(from12)}, sale[SKU], "ten", MAX(sale[Tên vật tư]), "nhom", MAX(sale[Nhóm SP 1]))`), 'Tên SKU');
  // 3) Chỉ tiêu theo sale
  let targetRows = [];
  try {
    targetRows = await executeDax(`EVALUATE SUMMARIZE('KPI_DS Theo NV', 'KPI_DS Theo NV'[Sale Phụ Trách], 'KPI_DS Theo NV'[Tháng], "ct", SUM('KPI_DS Theo NV'[Chi tieu dang ky]))`);
  } catch (e) { targetRows = []; }

  // ── doanh thu theo tháng + chủ điểm bán
  const monthly = new Map();            // key store|ym|rep
  const repRev6 = new Map(), repRev12 = new Map();   // store → Map(rep → rev)
  const repNames = new Set();
  const sixAgo = ym(new Date(addMonths(now, -6)).getUTCFullYear(), new Date(addMonths(now, -6)).getUTCMonth() + 1);
  for (const r of monthRows) {
    const code = r['sale[Mã đối tượng]'];
    const y = r['sale[Năm]'], m = r['sale[Tháng]'];
    if (!code || !y || !m) continue;
    const rep = String(r['sale[Nhân viên KD]'] || '').trim();
    const k = ym(y, m);
    const dt = num(r['[dt]']);
    const key = `${code}|${k}|${rep}`;
    monthly.set(key, (monthly.get(key) || 0) + dt);
    if (rep) {
      repNames.add(rep);
      for (const [store, target] of [[repRev12, true], [repRev6, k >= sixAgo]]) {
        if (!target) continue;
        if (!store.has(code)) store.set(code, new Map());
        store.get(code).set(rep, (store.get(code).get(rep) || 0) + dt);
      }
    }
  }
  const topRep = (m) => { let best = null, bv = -Infinity; for (const [r, v] of m || []) if (v > bv) { best = r; bv = v; } return best; };

  // ── chỉ tiêu: ghép tên trong bảng KPI (VD "TRẦN THỊ THU HIỀN") với tên sale trong bảng sale (VD "Thu Hiền")
  const repList = [...repNames];
  const matchRep = (name) => {
    const n = norm(name);
    if (!n || n === 'trong') return null;
    return repList.find(r => { const x = norm(r); return x === n || (x.length >= 6 && n.endsWith(x)) || (n.length >= 6 && x.endsWith(n)); }) || null;
  };
  const targets = new Map();
  for (const r of targetRows) {
    const rep = matchRep(r["KPI_DS Theo NV[Sale Phụ Trách]"]);
    const t = r["KPI_DS Theo NV[Tháng]"];
    if (!rep || !t) continue;
    const k = String(t).slice(0, 7);
    targets.set(`${rep}|${k}`, (targets.get(`${rep}|${k}`) || 0) + num(r['[ct]']));
  }

  // ── ghi DB (xóa rồi ghi lại toàn bộ cho nhất quán)
  const stamp = new Date().toISOString();
  const activeStores = new Set((await db.all('SELECT store_code FROM bi_stores')).map(r => r.store_code));
  const monthArgs = [];
  for (const [key, v] of monthly) {
    const [code, k, rep] = key.split('|');
    if (activeStores.has(code)) monthArgs.push([code, k, rep, Math.round(v)]);
  }
  const nMonth = monthArgs.length;
  await db.run('DELETE FROM bi_store_month');
  await bulk(db, 'INSERT INTO bi_store_month (store_code, ym, rep, revenue) VALUES (?,?,?,?)', monthArgs);
  let owners = 0;
  const ownerArgs = [];
  for (const code of activeStores) {
    const owner = topRep(repRev6.get(code)) || topRep(repRev12.get(code)) || null;
    ownerArgs.push([owner, code]);
    if (owner) owners++;
  }
  await bulk(db, 'UPDATE bi_stores SET owner_rep = ? WHERE store_code = ?', ownerArgs);
  await db.run('DELETE FROM bi_sale_targets');
  await bulk(db, 'INSERT INTO bi_sale_targets (rep, ym, target) VALUES (?,?,?)', [...targets].map(([key, v]) => { const [rep, k] = key.split('|'); return [rep, k, Math.round(v)]; }));

  // ── SKU
  const q90 = new Map(), p90 = new Map();
  for (const r of sku90) q90.set(`${r['sale[Mã đối tượng]']}|${r['sale[SKU]']}`, [num(r['[qty]']), num(r['[rev]'])]);
  for (const r of skuP90) p90.set(`${r['sale[Mã đối tượng]']}|${r['sale[SKU]']}`, num(r['[qty]']));
  const skuArgs = [];
  for (const r of skuAll) {
    const code = r['sale[Mã đối tượng]'], sku = r['sale[SKU]'];
    if (!code || !sku || !activeStores.has(code)) continue;
    const key = `${code}|${sku}`;
    const [q9, r9] = q90.get(key) || [0, 0];
    skuArgs.push([code, sku, num(r['[qty]']), Math.round(num(r['[rev]'])), num(r['[nd]']), String(r['[d1]']).slice(0, 10), String(r['[d2]']).slice(0, 10), q9, Math.round(r9), p90.get(key) || 0]);
  }
  const nSku = skuArgs.length;
  await db.run('DELETE FROM bi_store_sku');
  await bulk(db, `INSERT INTO bi_store_sku (store_code, sku, qty_12m, rev_12m, n_dates, first_date, last_date, qty_90d, rev_90d, qty_p90d)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, skuArgs);
  await db.run('DELETE FROM bi_sku_names');
  await bulk(db, 'INSERT OR REPLACE INTO bi_sku_names (sku, name, grp) VALUES (?,?,?)',
    names.filter(r => r['sale[SKU]']).map(r => [r['sale[SKU]'], r['[ten]'] || r['sale[SKU]'], r['[nhom]'] || null]));
  void stamp;
  return { month_rows: nMonth, owners, stores: activeStores.size, sku_rows: nSku, reps: repNames.size, targets: targets.size };
}

// ───────────────────────────── SKU: tính lúc đọc ─────────────────────────────

function skuFlag(r, now = todayMs()) {
  const daysSince = Math.round((now - toDay(r.last_date)) / DAY);
  const daysFirst = Math.round((now - toDay(r.first_date)) / DAY);
  let flag = 'dang_ban';
  if (daysSince >= SKU_ACTIVE_DAYS) flag = r.n_dates >= SLOW_MIN_DATES ? 'cham' : 'it_mua';
  else if (daysFirst < SKU_ACTIVE_DAYS && r.n_dates <= 2) flag = 'moi';
  else if (r.qty_p90d > 0 && r.qty_90d < r.qty_p90d * 0.5) flag = 'giam';
  const months = Math.max(1, Math.min(12, daysFirst / 30.4));
  return { days_since: daysSince, flag, qty_per_month: Math.round((r.qty_12m / months) * 10) / 10 };
}

const FLAG_LABEL = { dang_ban: 'Đang bán', cham: 'Chậm', it_mua: 'Ít mua', moi: 'Mới', giam: 'Giảm' };

/** Chi tiết SKU của 1 điểm bán + SKU chuỗi bán mà điểm này chưa mua. */
async function storeSkus(db, code) {
  await ensureTables(db);
  const store = await db.get('SELECT store_code, store_name, chain FROM bi_stores WHERE store_code = ?', [code]);
  if (!store) return null;
  const now = todayMs();
  const rows = await db.all(`SELECT s.*, n.name, n.grp FROM bi_store_sku s LEFT JOIN bi_sku_names n ON n.sku = s.sku WHERE s.store_code = ?`, [code]);
  const skus = rows.map(r => ({ ...r, name: r.name || r.sku, ...skuFlag(r, now) }));
  skus.sort((a, b) => b.rev_12m - a.rev_12m);
  const count = (f) => skus.filter(s => s.flag === f).length;
  const active = skus.filter(s => s.days_since < SKU_ACTIVE_DAYS);
  const summary = {
    total_12m: skus.length, active: active.length, cham: count('cham'), it_mua: count('it_mua'), moi: count('moi'), giam: count('giam'),
    qty_90d: Math.round(active.reduce((s, x) => s + x.qty_90d, 0)),
    qty_per_sku_month: active.length ? Math.round(active.reduce((s, x) => s + x.qty_per_month, 0) / active.length * 10) / 10 : 0,
  };

  // SKU còn thiếu: tỉ lệ điểm bán cùng chuỗi có mua SKU trong 12 tháng
  let gaps = [];
  if (store.chain) {
    const total = (await db.get('SELECT COUNT(*) AS c FROM bi_stores WHERE chain = ?', [store.chain])).c;
    const have = new Set(skus.map(s => s.sku));
    const pen = await db.all(`SELECT s.sku, COUNT(DISTINCT s.store_code) AS n, SUM(s.qty_12m) AS qty, SUM(s.rev_12m) AS rev, n.name, n.grp
      FROM bi_store_sku s JOIN bi_stores b ON b.store_code = s.store_code AND b.chain = ?
      LEFT JOIN bi_sku_names n ON n.sku = s.sku GROUP BY s.sku`, [store.chain]);
    gaps = pen.filter(p => !have.has(p.sku) && p.n >= GAP_MIN_STORES && p.n / total >= GAP_MIN_PENETRATION)
      .map(p => ({ sku: p.sku, name: p.name || p.sku, grp: p.grp, stores_buying: p.n, chain_stores: total, penetration: Math.round(p.n / total * 100), avg_rev_per_store: Math.round(p.rev / p.n) }))
      .sort((a, b) => b.avg_rev_per_store * b.penetration - a.avg_rev_per_store * a.penetration).slice(0, 15);
  }
  return { store, summary, skus, gaps };
}

/** Số SKU đang bán / chậm của từng điểm bán (để hiển thị trong bảng điểm bán). */
async function skuCountsByStore(db) {
  await ensureTables(db);
  const rows = await db.all('SELECT store_code, last_date, first_date, n_dates, qty_12m, qty_90d, qty_p90d FROM bi_store_sku');
  const now = todayMs();
  const map = new Map();
  for (const r of rows) {
    const f = skuFlag(r, now).flag;
    let c = map.get(r.store_code); if (!c) { c = { active: 0, slow: 0 }; map.set(r.store_code, c); }
    if (f === 'cham') c.slow++;
    else if (f !== 'it_mua') c.active++;
  }
  return map;
}

/** SKU của một nhóm chuỗi: độ phủ, SKU chậm theo số điểm bán. */
async function chainSkus(db, channels) {
  await ensureTables(db);
  if (!channels.length) return { stores: 0, rows: [] };
  const ph = channels.map(() => '?').join(',');
  const stores = (await db.get(`SELECT COUNT(*) AS c FROM bi_stores WHERE chain IN (${ph})`, channels)).c;
  const rows = await db.all(`SELECT s.*, n.name, n.grp FROM bi_store_sku s JOIN bi_stores b ON b.store_code = s.store_code AND b.chain IN (${ph})
    LEFT JOIN bi_sku_names n ON n.sku = s.sku`, channels);
  const now = todayMs();
  const by = new Map();
  for (const r of rows) {
    const f = skuFlag(r, now).flag;
    let a = by.get(r.sku);
    if (!a) { a = { sku: r.sku, name: r.name || r.sku, grp: r.grp, stores_12m: 0, stores_active: 0, stores_slow: 0, qty_12m: 0, rev_12m: 0, qty_90d: 0, qty_p90d: 0 }; by.set(r.sku, a); }
    a.stores_12m++; a.qty_12m += r.qty_12m; a.rev_12m += r.rev_12m; a.qty_90d += r.qty_90d; a.qty_p90d += r.qty_p90d;
    if (f === 'cham') a.stores_slow++; else if (f !== 'it_mua') a.stores_active++;
  }
  const out = [...by.values()].map(a => ({
    ...a, penetration: stores ? Math.round(a.stores_active / stores * 100) : 0,
    trend_pct: a.qty_p90d > 0 ? Math.round((a.qty_90d - a.qty_p90d) / a.qty_p90d * 1000) / 10 : null,
  })).sort((x, y) => y.rev_12m - x.rev_12m);
  return { stores, rows: out };
}

// ───────────────────────────── KPI sale ─────────────────────────────

/** Danh sách tháng có dữ liệu (tăng dần). */
function lastMonths(n = 12, now = todayMs()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(addMonths(now, -i)); out.push(ym(d.getUTCFullYear(), d.getUTCMonth() + 1)); }
  return out;
}

/** Doanh thu / chỉ tiêu theo sale (sale chủ điểm bán) trong 12 tháng gần nhất. */
async function saleKpi(db, month) {
  await ensureTables(db);
  const months = lastMonths(12);
  const cur = month && months.includes(month) ? month : months[months.length - 1];
  const rows = await db.all(`SELECT b.owner_rep AS rep, m.ym, SUM(m.revenue) AS rev
    FROM bi_store_month m JOIN bi_stores b ON b.store_code = m.store_code GROUP BY b.owner_rep, m.ym`);
  const storesBy = new Map((await db.all('SELECT owner_rep AS rep, COUNT(*) AS n FROM bi_stores GROUP BY owner_rep')).map(r => [r.rep, r.n]));
  const targets = await db.all('SELECT rep, ym, target FROM bi_sale_targets ORDER BY ym');
  const tBy = new Map();
  for (const t of targets) { if (!tBy.has(t.rep)) tBy.set(t.rep, new Map()); tBy.get(t.rep).set(t.ym, t.target); }

  const reps = new Map();
  for (const r of rows) {
    const key = r.rep || '';
    if (!reps.has(key)) reps.set(key, { rep: key || null, series: Object.fromEntries(months.map(m => [m, 0])) });
    if (r.ym in reps.get(key).series) reps.get(key).series[r.ym] += r.rev;
  }
  const out = [];
  for (const a of reps.values()) {
    const tm = a.rep ? tBy.get(a.rep) : null;
    let target = tm?.get(cur) ?? null, targetSource = target != null ? 'bi' : null, targetMonth = target != null ? cur : null;
    if (target == null && tm && tm.size) {   // chưa có chỉ tiêu tháng này → tham chiếu tháng gần nhất có chỉ tiêu
      const last = [...tm.keys()].sort().filter(k => k <= cur).pop() || [...tm.keys()].sort().pop();
      target = tm.get(last); targetSource = 'carry'; targetMonth = last;
    }
    const rev = a.series[cur] || 0;
    const vals = months.map(m => a.series[m] || 0);
    const sum = (arr) => arr.reduce((s, x) => s + x, 0);
    out.push({
      rep: a.rep, stores: storesBy.get(a.rep) || 0,
      revenue_month: Math.round(rev), target: target != null ? Math.round(target) : null, target_source: targetSource, target_month: targetMonth,
      pct: target ? Math.round(rev / target * 1000) / 10 : null,
      revenue_3m: Math.round(sum(vals.slice(-3))), revenue_prev_3m: Math.round(sum(vals.slice(-6, -3))),
      revenue_12m: Math.round(sum(vals)), series: months.map((m, i) => ({ m, v: Math.round(vals[i]) })),
    });
  }
  out.sort((x, y) => (x.rep ? 0 : 1) - (y.rep ? 0 : 1) || y.revenue_12m - x.revenue_12m);
  return { month: cur, months, data: out };
}

/** Điểm bán của một sale kèm doanh thu tháng / 3 tháng / 12 tháng. */
async function saleStores(db, rep, month) {
  await ensureTables(db);
  const months = lastMonths(12);
  const cur = month && months.includes(month) ? month : months[months.length - 1];
  const cond = rep ? 'b.owner_rep = ?' : 'b.owner_rep IS NULL';
  const rows = await db.all(`SELECT b.store_code, b.store_name, b.chain, b.last_order, b.cycle_days,
      SUM(CASE WHEN m.ym = ? THEN m.revenue ELSE 0 END) AS rev_month,
      SUM(CASE WHEN m.ym >= ? THEN m.revenue ELSE 0 END) AS rev_3m,
      SUM(m.revenue) AS rev_12m
    FROM bi_stores b LEFT JOIN bi_store_month m ON m.store_code = b.store_code WHERE ${cond} GROUP BY b.store_code ORDER BY rev_12m DESC`,
    rep ? [cur, months[months.length - 3], rep] : [cur, months[months.length - 3]]);
  return { month: cur, data: rows };
}

module.exports = { ensureTables, syncSalesAndSku, storeSkus, skuCountsByStore, chainSkus, saleKpi, saleStores, skuFlag, FLAG_LABEL, norm, SKU_ACTIVE_DAYS };
