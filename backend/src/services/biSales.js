// SKU theo điểm bán (sức mua, SKU chậm, SKU còn thiếu), sale phụ trách điểm bán, doanh thu / chỉ tiêu theo sale, công nợ — từ Power BI (BI mảng sale).
//
// SALE PHỤ TRÁCH ĐIỂM BÁN (theo thứ tự ưu tiên):
//   1. Gán tay trong CRM (bảng bi_store_assign) — không bị đồng bộ ghi đè
//   2. Bảng điểm bán DMS của BI (dm_diem ban_DMS[Sale_bh]) — nguồn chính thức
//   3. Sale chiếm doanh thu lớn nhất ở điểm đó, theo mã EE_code trên dòng bán hàng (ưu tiên 6 tháng gần nhất)
// Sale được nhận diện bằng MÃ (KD2…KD9, TrangNT), không dùng tên vì tên viết khác nhau giữa các bảng.
// Doanh thu của điểm bán được ghi cho sale phụ trách điểm đó (không cộng theo từng dòng).

const { executeDax } = require('./powerbi');
const { bulk } = require('./dbBulk');

const DAY = 86_400_000;
const SKU_ACTIVE_DAYS = 90;      // SKU có mua trong 90 ngày gần nhất = đang bán
const SLOW_MIN_DATES = 2;        // SKU đã từng mua >= 2 ngày trong 12 tháng mà quá 90 ngày chưa mua lại = "chậm"
const GAP_MIN_PENETRATION = 0.4; // (chuỗi chưa có danh sách niêm yết) SKU được >= 40% điểm bán cùng chuỗi mua mà điểm này chưa mua
const GAP_MIN_STORES = 3;

const toDay = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fmtDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const todayMs = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };
const addMonths = (ms, k) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, d.getUTCDate()); };
const dateLit = (ms) => { const d = new Date(ms); return `DATE(${d.getUTCFullYear()},${d.getUTCMonth() + 1},${d.getUTCDate()})`; };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]/g, '');
const ym = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const num = (v) => Number(v) || 0;
const cleanCode = (v) => { const s = String(v == null ? '' : v).trim(); return !s || /^(0|trống|trong|null)$/i.test(s) ? '' : s; };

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
    // chỉ tiêu theo sale × hệ thống × tháng (rep = mã sale, '' = chưa gán sale)
    await db.run(`CREATE TABLE IF NOT EXISTS bi_sale_targets (
      rep TEXT NOT NULL, ym TEXT NOT NULL, target REAL DEFAULT 0, PRIMARY KEY (rep, ym))`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_sale_targets_sys (
      rep TEXT NOT NULL, system TEXT NOT NULL, ym TEXT NOT NULL, target REAL DEFAULT 0, PRIMARY KEY (rep, system, ym))`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_reps (code TEXT PRIMARY KEY, name TEXT)`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_store_assign (store_code TEXT PRIMARY KEY, rep TEXT NOT NULL, set_by INTEGER, set_at DATETIME)`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_chain_listing (chain TEXT NOT NULL, sku TEXT NOT NULL, PRIMARY KEY (chain, sku))`);
    await db.run(`CREATE TABLE IF NOT EXISTS bi_store_debt (
      store_code TEXT PRIMARY KEY, total REAL DEFAULT 0, overdue REAL DEFAULT 0, max_age INTEGER, due_date DATE, as_of DATE)`);
    try { await db.run('ALTER TABLE bi_stores ADD COLUMN owner_rep TEXT'); } catch {}
    try { await db.run('ALTER TABLE bi_stores ADD COLUMN owner_source TEXT'); } catch {}
    try { await db.run('ALTER TABLE bi_stores ADD COLUMN merch_rep TEXT'); } catch {}
    try { await db.run('ALTER TABLE bi_stores ADD COLUMN dms_rep TEXT'); } catch {}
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
  const optional = async (dax) => { try { return await executeDax(dax); } catch { return null; } };   // nguồn phụ: lỗi thì bỏ qua, không làm hỏng cả lần đồng bộ

  // 1) Danh sách sale (mã → tên)
  const repRows = await executeDax(`EVALUATE SUMMARIZE('dm_KPI nhan vien', 'dm_KPI nhan vien'[Sale], 'dm_KPI nhan vien'[EE_code])`);
  const reps = new Map();
  for (const r of repRows) {
    const code = cleanCode(r["dm_KPI nhan vien[EE_code]"]); const name = String(r["dm_KPI nhan vien[Sale]"] || '').trim();
    if (code && name && !/^tr[ốo]ng$/i.test(name)) reps.set(code, name);
  }
  // 2) Doanh thu điểm bán × sale(mã) × tháng
  const monthRows = check(await executeDax(`EVALUATE SUMMARIZE(${mt(monthStart)}, sale[Mã đối tượng], sale[EE_code], sale[Năm], sale[Tháng], "dt", SUM(sale[Doanh thu]))`), 'Doanh thu theo tháng');
  // 3) SKU: 12 tháng / 90 ngày gần nhất / 90 ngày trước đó
  const skuAll = check(await executeDax(`EVALUATE SUMMARIZE(${mt(from12)}, sale[Mã đối tượng], sale[SKU], "qty", SUM(sale[Số lượng]), "rev", SUM(sale[Doanh thu]), "nd", DISTINCTCOUNT(sale[Ngày chứng từ]), "d1", MIN(sale[Ngày chứng từ]), "d2", MAX(sale[Ngày chứng từ]))`), 'SKU 12 tháng');
  const sku90 = check(await executeDax(`EVALUATE SUMMARIZE(${mt(now - 90 * DAY)}, sale[Mã đối tượng], sale[SKU], "qty", SUM(sale[Số lượng]), "rev", SUM(sale[Doanh thu]))`), 'SKU 90 ngày');
  const skuP90 = check(await executeDax(`EVALUATE SUMMARIZE(FILTER(sale, sale[CustomerGroup_2] = "3. MT" && sale[Ngày chứng từ] >= ${dateLit(now - 180 * DAY)} && sale[Ngày chứng từ] < ${dateLit(now - 90 * DAY)}), sale[Mã đối tượng], sale[SKU], "qty", SUM(sale[Số lượng]))`), 'SKU 90 ngày trước');
  const names = check(await executeDax(`EVALUATE SUMMARIZE(${mt(from12)}, sale[SKU], "ten", MAX(sale[Tên vật tư]), "nhom", MAX(sale[Nhóm SP 1]))`), 'Tên SKU');
  // 4) Nguồn phụ
  const dmsRows = await optional(`EVALUATE SELECTCOLUMNS(FILTER('dm_diem ban_DMS', NOT ISBLANK('dm_diem ban_DMS'[CES_id])), "ces", 'dm_diem ban_DMS'[CES_id], "bh", 'dm_diem ban_DMS'[Sale_bh], "tb", 'dm_diem ban_DMS'[Sale_tb])`);
  const targetRows = await optional(`EVALUATE SUMMARIZE('KPI_Doanhso', 'KPI_Doanhso'[EE_code], 'KPI_Doanhso'[Hệ thống], 'KPI_Doanhso'[KPI_Month], "ct", SUM('KPI_Doanhso'[KPI]))`);
  const listingRows = await optional(`EVALUATE SUMMARIZE('SKU_hethong', 'SKU_hethong'[Kênh Bán Hàng], 'SKU_hethong'[SKUs])`);
  const asOfRows = await optional(`EVALUATE ROW("d", MAX('Hóa đơn'[Ngày chứng từ]))`);
  const debtAsOf = asOfRows && asOfRows[0] && asOfRows[0]['[d]'] ? String(asOfRows[0]['[d]']).slice(0, 10) : null;
  const debtRows = debtAsOf ? await optional(`EVALUATE SUMMARIZE(FILTER('Hóa đơn', 'Hóa đơn'[Du_No_FIFO] > 0), 'Hóa đơn'[Mã đối tượng], "no", SUM('Hóa đơn'[Du_No_FIFO]), "age", MAX('Hóa đơn'[Tuoi_No_FIFO]), "due", MIN('Hóa đơn'[Payment deadline]))`) : null;
  const overdueRows = debtAsOf ? await optional(`EVALUATE SUMMARIZE(FILTER('Hóa đơn', 'Hóa đơn'[Du_No_FIFO] > 0 && 'Hóa đơn'[Payment deadline] < ${dateLit(toDay(debtAsOf))}), 'Hóa đơn'[Mã đối tượng], "qh", SUM('Hóa đơn'[Du_No_FIFO]))`) : null;

  // ── doanh thu theo tháng + sale chiếm doanh thu lớn nhất ở mỗi điểm
  const monthly = new Map();            // key store|ym|rep
  const repRev6 = new Map(), repRev12 = new Map();   // store → Map(rep → rev)
  const sixAgoD = new Date(addMonths(now, -6));
  const sixAgo = ym(sixAgoD.getUTCFullYear(), sixAgoD.getUTCMonth() + 1);
  for (const r of monthRows) {
    const code = r['sale[Mã đối tượng]'];
    const y = r['sale[Năm]'], m = r['sale[Tháng]'];
    if (!code || !y || !m) continue;
    let rep = cleanCode(r['sale[EE_code]']);
    if (rep && !reps.has(rep)) rep = '';
    const k = ym(y, m);
    const dt = num(r['[dt]']);
    const key = `${code}|${k}|${rep}`;
    monthly.set(key, (monthly.get(key) || 0) + dt);
    if (rep) {
      for (const [bucket, ok] of [[repRev12, true], [repRev6, k >= sixAgo]]) {
        if (!ok) continue;
        if (!bucket.has(code)) bucket.set(code, new Map());
        bucket.get(code).set(rep, (bucket.get(code).get(rep) || 0) + dt);
      }
    }
  }
  const topRep = (m) => { let best = null, bv = -Infinity; for (const [r, v] of m || []) if (v > bv) { best = r; bv = v; } return best; };

  // ── sale chính thức theo bảng điểm bán DMS
  const dms = new Map();   // ces → { bh, tb }
  for (const r of dmsRows || []) {
    const ces = r['[ces]']; if (!ces) continue;
    const bh = cleanCode(r['[bh]']), tb = cleanCode(r['[tb]']);
    dms.set(ces, { bh: reps.has(bh) ? bh : '', tb: reps.has(tb) ? tb : '' });
  }

  // ── ghi DB (xóa rồi ghi lại toàn bộ cho nhất quán)
  const activeStores = new Set((await db.all('SELECT store_code FROM bi_stores')).map(r => r.store_code));
  const manual = new Map((await db.all('SELECT store_code, rep FROM bi_store_assign')).map(r => [r.store_code, r.rep]));

  await db.run('DELETE FROM bi_reps');
  await bulk(db, 'INSERT INTO bi_reps (code, name) VALUES (?,?)', [...reps].map(([c, n]) => [c, n]));

  const monthArgs = [];
  for (const [key, v] of monthly) {
    const [code, k, rep] = key.split('|');
    if (activeStores.has(code)) monthArgs.push([code, k, rep, Math.round(v)]);
  }
  await db.run('DELETE FROM bi_store_month');
  await bulk(db, 'INSERT INTO bi_store_month (store_code, ym, rep, revenue) VALUES (?,?,?,?)', monthArgs);

  const ownerArgs = [];
  const src = { manual: 0, dms: 0, sales: 0, none: 0 };
  let dmsAgree = 0, dmsCompared = 0;
  for (const code of activeStores) {
    const inferred = topRep(repRev6.get(code)) || topRep(repRev12.get(code)) || null;
    const d = dms.get(code);
    let owner = null, source = null;
    if (manual.has(code) && reps.has(manual.get(code))) { owner = manual.get(code); source = 'manual'; }
    else if (d && d.bh) { owner = d.bh; source = 'dms'; }
    else if (inferred) { owner = inferred; source = 'sales'; }
    if (d && d.bh && inferred) { dmsCompared++; if (d.bh === inferred) dmsAgree++; }
    src[source || 'none']++;
    ownerArgs.push([owner, source, d && d.tb ? d.tb : null, d && d.bh ? d.bh : null, code]);
  }
  await bulk(db, 'UPDATE bi_stores SET owner_rep = ?, owner_source = ?, merch_rep = ?, dms_rep = ? WHERE store_code = ?', ownerArgs);

  // ── chỉ tiêu
  await db.run('DELETE FROM bi_sale_targets_sys');
  await db.run('DELETE FROM bi_sale_targets');
  const tSys = new Map(), tRep = new Map();
  for (const r of targetRows || []) {
    const t = r["KPI_Doanhso[KPI_Month]"]; if (!t) continue;
    const code = cleanCode(r["KPI_Doanhso[EE_code]"]); const rep = reps.has(code) ? code : '';
    const system = String(r["KPI_Doanhso[Hệ thống]"] || '').trim(); const k = String(t).slice(0, 7);
    const v = num(r['[ct]']); if (!v) continue;
    tSys.set(`${rep}|${system}|${k}`, (tSys.get(`${rep}|${system}|${k}`) || 0) + v);
    tRep.set(`${rep}|${k}`, (tRep.get(`${rep}|${k}`) || 0) + v);
  }
  await bulk(db, 'INSERT INTO bi_sale_targets_sys (rep, system, ym, target) VALUES (?,?,?,?)', [...tSys].map(([key, v]) => { const [rep, system, k] = key.split('|'); return [rep, system, k, Math.round(v)]; }));
  await bulk(db, 'INSERT INTO bi_sale_targets (rep, ym, target) VALUES (?,?,?)', [...tRep].map(([key, v]) => { const [rep, k] = key.split('|'); return [rep, k, Math.round(v)]; }));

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
  await db.run('DELETE FROM bi_store_sku');
  await bulk(db, `INSERT INTO bi_store_sku (store_code, sku, qty_12m, rev_12m, n_dates, first_date, last_date, qty_90d, rev_90d, qty_p90d)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, skuArgs);
  await db.run('DELETE FROM bi_sku_names');
  await bulk(db, 'INSERT OR REPLACE INTO bi_sku_names (sku, name, grp) VALUES (?,?,?)',
    names.filter(r => r['sale[SKU]']).map(r => [r['sale[SKU]'], r['[ten]'] || r['sale[SKU]'], r['[nhom]'] || null]));

  // ── danh sách SKU niêm yết theo chuỗi
  if (listingRows) {
    await db.run('DELETE FROM bi_chain_listing');
    const seen = new Set(), args = [];
    for (const r of listingRows) {
      const chain = r["SKU_hethong[Kênh Bán Hàng]"], sku = r["SKU_hethong[SKUs]"];
      if (!chain || !sku || seen.has(chain + '|' + sku)) continue;
      seen.add(chain + '|' + sku); args.push([chain, String(sku)]);
    }
    await bulk(db, 'INSERT INTO bi_chain_listing (chain, sku) VALUES (?,?)', args);
  }

  // ── công nợ theo điểm bán
  let nDebt = 0;
  if (debtRows) {
    const qh = new Map((overdueRows || []).map(r => [r["Hóa đơn[Mã đối tượng]"], num(r['[qh]'])]));
    await db.run('DELETE FROM bi_store_debt');
    const args = [];
    for (const r of debtRows) {
      const code = r["Hóa đơn[Mã đối tượng]"]; if (!code || !activeStores.has(code)) continue;
      args.push([code, Math.round(num(r['[no]'])), Math.round(qh.get(code) || 0), r['[age]'] == null ? null : num(r['[age]']), r['[due]'] ? String(r['[due]']).slice(0, 10) : null, debtAsOf]);
    }
    await bulk(db, 'INSERT INTO bi_store_debt (store_code, total, overdue, max_age, due_date, as_of) VALUES (?,?,?,?,?,?)', args);
    nDebt = args.length;
  }
  return {
    month_rows: monthArgs.length, stores: activeStores.size, sku_rows: skuArgs.length, reps: reps.size,
    owners: src.manual + src.dms + src.sales, owner_sources: src, dms_agree: dmsAgree, dms_compared: dmsCompared,
    targets: tRep.size, listing: listingRows ? listingRows.length : 0, debt_stores: nDebt,
  };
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

/**
 * SKU còn thiếu của 1 điểm bán: ưu tiên danh sách SKU được niêm yết ở chuỗi (bi_chain_listing);
 * chuỗi chưa có danh sách thì dùng độ phủ của các điểm cùng chuỗi.
 */
async function missingSkus(db, store, haveSet) {
  if (!store.chain) return { source: null, gaps: [] };
  const total = (await db.get('SELECT COUNT(*) AS c FROM bi_stores WHERE chain = ?', [store.chain])).c;
  const pen = await db.all(`SELECT s.sku, COUNT(DISTINCT s.store_code) AS n, SUM(s.rev_12m) AS rev, n.name, n.grp
    FROM bi_store_sku s JOIN bi_stores b ON b.store_code = s.store_code AND b.chain = ?
    LEFT JOIN bi_sku_names n ON n.sku = s.sku GROUP BY s.sku`, [store.chain]);
  const penBy = new Map(pen.map(p => [p.sku, p]));
  const listed = (await db.all('SELECT sku FROM bi_chain_listing WHERE chain = ?', [store.chain])).map(r => r.sku);
  const shape = (sku) => {
    const p = penBy.get(sku);
    return { sku, name: p?.name || sku, grp: p?.grp || null, stores_buying: p?.n || 0, chain_stores: total,
      penetration: p ? Math.round(p.n / total * 100) : 0, avg_rev_per_store: p ? Math.round(p.rev / p.n) : 0 };
  };
  if (listed.length) {
    const names = await db.all('SELECT sku, name, grp FROM bi_sku_names');
    const nameBy = new Map(names.map(n => [n.sku, n]));
    const gaps = listed.filter(s => !haveSet.has(s)).map(s => { const g = shape(s); const nm = nameBy.get(s); return { ...g, name: g.name === s && nm ? nm.name : g.name, grp: g.grp || nm?.grp || null }; })
      .sort((a, b) => b.avg_rev_per_store * b.penetration - a.avg_rev_per_store * a.penetration);
    return { source: 'listing', gaps: gaps.slice(0, 15) };
  }
  const gaps = pen.filter(p => !haveSet.has(p.sku) && p.n >= GAP_MIN_STORES && p.n / total >= GAP_MIN_PENETRATION).map(p => shape(p.sku))
    .sort((a, b) => b.avg_rev_per_store * b.penetration - a.avg_rev_per_store * a.penetration);
  return { source: 'peers', gaps: gaps.slice(0, 15) };
}

/** Chi tiết SKU của 1 điểm bán + SKU niêm yết/chuỗi bán mà điểm này chưa mua. */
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
  const { source, gaps } = await missingSkus(db, store, new Set(skus.map(s => s.sku)));
  return { store, summary, skus, gaps, gaps_source: source };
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

/** Gợi ý SKU cho việc nhắc đơn: vài SKU chậm nhiều doanh thu nhất + vài SKU niêm yết còn thiếu. */
async function skuHints(db, store) {
  const now = todayMs();
  const rows = await db.all(`SELECT s.*, n.name FROM bi_store_sku s LEFT JOIN bi_sku_names n ON n.sku = s.sku WHERE s.store_code = ?`, [store.store_code]);
  const flagged = rows.map(r => ({ ...r, ...skuFlag(r, now) }));
  const slow = flagged.filter(s => s.flag === 'cham').sort((a, b) => b.rev_12m - a.rev_12m).slice(0, 3).map(s => ({ sku: s.sku, name: s.name || s.sku, days_since: s.days_since }));
  const { gaps } = await missingSkus(db, store, new Set(rows.map(r => r.sku)));
  return { slow, missing: gaps.slice(0, 3).map(g => ({ sku: g.sku, name: g.name, penetration: g.penetration })) };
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

// ───────────────────────────── sale, công nợ ─────────────────────────────

async function repsMap(db) {
  await ensureTables(db);
  return new Map((await db.all('SELECT code, name FROM bi_reps')).map(r => [r.code, r.name]));
}

async function debtByStore(db) {
  await ensureTables(db);
  return new Map((await db.all('SELECT * FROM bi_store_debt')).map(r => [r.store_code, r]));
}

/** Sale BI (mã) ứng với user CRM: chọn tay (users.bi_rep) hoặc tự khớp theo tên. */
async function repOfUser(db, user) {
  await ensureTables(db);
  const u = await db.get('SELECT full_name, bi_rep FROM users WHERE user_id = ?', [user.user_id]);
  const reps = await repsMap(db);
  if (u?.bi_rep && reps.has(u.bi_rep)) return u.bi_rep;
  return matchRepByName(reps, u?.full_name);
}
function matchRepByName(reps, fullName) {
  const n = norm(fullName);
  if (!n) return null;
  for (const [code, name] of reps) { const x = norm(name); if (x === n || (x.length >= 6 && n.endsWith(x)) || (n.length >= 6 && x.endsWith(n))) return code; }
  return null;
}

/** Đổi sale phụ trách một điểm bán (rep rỗng = bỏ gán tay, quay về nguồn BI). */
async function setStoreOwner(db, storeCode, rep, userId) {
  await ensureTables(db);
  const store = await db.get('SELECT store_code FROM bi_stores WHERE store_code = ?', [storeCode]);
  if (!store) { const e = new Error('Không tìm thấy điểm bán'); e.status = 404; throw e; }
  if (rep) {
    const reps = await repsMap(db);
    if (!reps.has(rep)) { const e = new Error('Sale không hợp lệ'); e.status = 400; throw e; }
    await db.run(`INSERT INTO bi_store_assign (store_code, rep, set_by, set_at) VALUES (?,?,?,?)
      ON CONFLICT(store_code) DO UPDATE SET rep=excluded.rep, set_by=excluded.set_by, set_at=excluded.set_at`, [storeCode, rep, userId || null, new Date().toISOString()]);
    await db.run("UPDATE bi_stores SET owner_rep = ?, owner_source = 'manual' WHERE store_code = ?", [rep, storeCode]);
    return { owner_rep: rep, owner_source: 'manual' };
  }
  await db.run('DELETE FROM bi_store_assign WHERE store_code = ?', [storeCode]);
  // quay về nguồn BI: ưu tiên bảng DMS, rồi tới sale chiếm doanh thu lớn nhất
  const dmsRow = await db.get('SELECT dms_rep FROM bi_stores WHERE store_code = ?', [storeCode]);
  if (dmsRow && dmsRow.dms_rep) { await db.run("UPDATE bi_stores SET owner_rep = ?, owner_source = 'dms' WHERE store_code = ?", [dmsRow.dms_rep, storeCode]); return { owner_rep: dmsRow.dms_rep, owner_source: 'dms' }; }
  const row = await db.get(`SELECT rep, SUM(revenue) AS v FROM bi_store_month WHERE store_code = ? AND rep <> '' GROUP BY rep ORDER BY v DESC LIMIT 1`, [storeCode]);
  await db.run("UPDATE bi_stores SET owner_rep = ?, owner_source = ? WHERE store_code = ?", [row ? row.rep : null, row ? 'sales' : null, storeCode]);
  return { owner_rep: row ? row.rep : null, owner_source: row ? 'sales' : null };
}

/** Danh sách tháng (tăng dần). */
function lastMonths(n = 12, now = todayMs()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(addMonths(now, -i)); out.push(ym(d.getUTCFullYear(), d.getUTCMonth() + 1)); }
  return out;
}

/** Doanh thu / chỉ tiêu theo sale (sale phụ trách điểm bán) trong 12 tháng gần nhất. */
async function saleKpi(db, month) {
  await ensureTables(db);
  const months = lastMonths(12);
  const cur = month && months.includes(month) ? month : months[months.length - 1];
  const reps = await repsMap(db);
  const rows = await db.all(`SELECT b.owner_rep AS rep, m.ym, SUM(m.revenue) AS rev
    FROM bi_store_month m JOIN bi_stores b ON b.store_code = m.store_code GROUP BY b.owner_rep, m.ym`);
  const storesBy = new Map((await db.all('SELECT owner_rep AS rep, COUNT(*) AS n FROM bi_stores GROUP BY owner_rep')).map(r => [r.rep, r.n]));
  const targets = await db.all('SELECT rep, ym, target FROM bi_sale_targets ORDER BY ym');
  const tBy = new Map();
  for (const t of targets) { if (!tBy.has(t.rep)) tBy.set(t.rep, new Map()); tBy.get(t.rep).set(t.ym, t.target); }

  const acc = new Map();
  for (const r of rows) {
    const key = r.rep || '';
    if (!acc.has(key)) acc.set(key, { rep: key || null, series: Object.fromEntries(months.map(m => [m, 0])) });
    if (r.ym in acc.get(key).series) acc.get(key).series[r.ym] += r.rev;
  }
  for (const code of reps.keys()) if (!acc.has(code)) acc.set(code, { rep: code, series: Object.fromEntries(months.map(m => [m, 0])) });
  const out = [];
  for (const a of acc.values()) {
    const tm = tBy.get(a.rep || '');
    let target = tm?.get(cur) ?? null, targetSource = target != null ? 'bi' : null, targetMonth = target != null ? cur : null;
    if (target == null && tm && tm.size) {   // chưa có chỉ tiêu tháng này → tham chiếu tháng gần nhất có chỉ tiêu
      const last = [...tm.keys()].sort().filter(k => k <= cur).pop() || [...tm.keys()].sort().pop();
      target = tm.get(last); targetSource = 'carry'; targetMonth = last;
    }
    const rev = a.series[cur] || 0;
    const vals = months.map(m => a.series[m] || 0);
    const sum = (arr) => arr.reduce((s, x) => s + x, 0);
    out.push({
      rep: a.rep, rep_name: a.rep ? reps.get(a.rep) || a.rep : null, stores: storesBy.get(a.rep) || 0,
      revenue_month: Math.round(rev), target: target ? Math.round(target) : null, target_source: target ? targetSource : null, target_month: target ? targetMonth : null,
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
  const rows = await db.all(`SELECT b.store_code, b.store_name, b.chain, b.last_order, b.cycle_days, b.owner_source,
      SUM(CASE WHEN m.ym = ? THEN m.revenue ELSE 0 END) AS rev_month,
      SUM(CASE WHEN m.ym >= ? THEN m.revenue ELSE 0 END) AS rev_3m,
      SUM(m.revenue) AS rev_12m
    FROM bi_stores b LEFT JOIN bi_store_month m ON m.store_code = b.store_code WHERE ${cond} GROUP BY b.store_code ORDER BY rev_12m DESC`,
    rep ? [cur, months[months.length - 3], rep] : [cur, months[months.length - 3]]);
  return { month: cur, data: rows };
}

module.exports = {
  ensureTables, syncSalesAndSku, storeSkus, skuCountsByStore, skuHints, chainSkus, saleKpi, saleStores,
  repsMap, debtByStore, setStoreOwner, repOfUser, matchRepByName, skuFlag, FLAG_LABEL, norm, SKU_ACTIVE_DAYS,
};
