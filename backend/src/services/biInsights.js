// Nhận định tự động từ dữ liệu BI: chuyện gì đang xảy ra, do đâu, đáng bao nhiêu tiền, nên làm gì.
// Quy tắc tính cố định, không dùng AI, để số nào cũng tra lại được.
//   - So sánh 3 THÁNG ĐỦ gần nhất với 3 tháng đủ trước đó (không lấy tháng đang chạy, vì chưa đủ ngày).
//   - Tháng đủ tính theo ngày chứng từ mới nhất trong dữ liệu, để BI cập nhật trễ không bị hiểu nhầm là doanh thu giảm.

const biSync = require('./biSync');
const biSales = require('./biSales');
const biLoop = require('./biLoop');

const SHRINK = 0.7;             // doanh thu 3 tháng còn dưới 70% kỳ trước = giảm mạnh
const SHRINK_MIN = 10_000_000;  // bỏ qua điểm có doanh thu kỳ trước quá nhỏ
const SKU_ADOPT = 0.3;          // giả định 30% điểm còn thiếu sẽ nhập thêm
const ROWS = 30;

const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const pct = (cur, prev) => prev > 0 ? Math.round((cur - prev) / prev * 1000) / 10 : null;
const money = (v) => {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(a / 1e9).toFixed(1).replace('.', ',')} tỷ`;
  return `${Math.round(a / 1e6).toLocaleString('vi-VN')} triệu`;
};
const addYm = (k, n) => { const [y, m] = k.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
const label = (k) => `T${Number(k.slice(5))}`;
const span = (a) => `${label(a[0])}–${label(a[a.length - 1])}`;
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

/** Đến ngày `day` trong tháng thường đã đạt bao nhiêu % doanh thu cả tháng — theo 6 tháng đủ gần nhất. null nếu chưa đủ dữ liệu. */
async function monthPace(db, curYm, day) {
  const from = addYm(curYm, -6);
  const rows = await db.all('SELECT day, revenue FROM bi_daily WHERE day >= ? AND day < ?', [`${from}-01`, `${curYm}-01`]);
  const by = new Map();
  for (const r of rows) { const k = r.day.slice(0, 7), o = by.get(k) || { all: 0, upto: 0 }; o.all += r.revenue; if (Number(r.day.slice(8)) <= day) o.upto += r.revenue; by.set(k, o); }
  const shares = [...by.values()].filter(o => o.all > 0).map(o => o.upto / o.all);
  if (shares.length < 3) return null;
  const avg = shares.reduce((a, b) => a + b, 0) / shares.length;
  if (avg < 0.2) return null;   // mới đầu tháng, dự báo chưa có ý nghĩa
  return { avg, min: Math.max(0.05, Math.min(...shares)), max: Math.max(...shares), months: shares.length };
}

async function build(db, { rep = null } = {}) {
  await biLoop.ensureTables(db);
  const today = biLoop.today();
  const raw = await db.all('SELECT * FROM bi_stores');
  if (!raw.length) return { empty: true, insights: [], kpi: [] };
  // Tính trễ đơn theo ngày mới nhất có dữ liệu, không theo hôm nay: BI chưa cập nhật thì không thể nói khách trễ thêm
  const maxOrder = raw.reduce((m, s) => (s.last_order && String(s.last_order) > m ? String(s.last_order) : m), '').slice(0, 10);
  const asOf = maxOrder && maxOrder < today ? maxOrder : today;
  const allStores = raw.map(r => biSync.decorateStore(r, Date.parse(asOf)));
  const cls = biLoop.classify(allStores);
  const reps = await biSales.repsMap(db);
  const debts = await biSales.debtByStore(db);
  const contacts = await biLoop.contactCounts(db);

  const curYm = asOf.slice(0, 7);
  const curM = [-3, -2, -1].map(n => addYm(curYm, n)), prevM = [-6, -5, -4].map(n => addYm(curYm, n));
  const periods = `${span(curM)} so với ${span(prevM)}`;

  const rev = new Map();
  for (const r of await db.all('SELECT store_code, ym, SUM(revenue) AS v FROM bi_store_month GROUP BY store_code, ym')) {
    const o = rev.get(r.store_code) || { cur: 0, prev: 0 };
    if (curM.includes(r.ym)) o.cur += r.v; else if (prevM.includes(r.ym)) o.prev += r.v;
    rev.set(r.store_code, o);
  }
  const stores = allStores.filter(s => !rep || s.owner_rep === rep).map(s => {
    const r = rev.get(s.store_code) || { cur: 0, prev: 0 }, d = debts.get(s.store_code);
    return { ...s, ...biLoop.moneyAtRisk(s), cur: Math.round(r.cur), prev: Math.round(r.prev), delta: Math.round(r.cur - r.prev), cls: cls.get(s.store_code) || 'C',
      overdue: d ? d.overdue : 0, phones: contacts.get(s.store_code) || 0, rep_name: s.owner_rep ? reps.get(s.owner_rep) || s.owner_rep : null };
  });
  const cur = sum(stores, s => s.cur), prev = sum(stores, s => s.prev);
  const row = (s) => ({ store_code: s.store_code, store_name: s.store_name, chain: s.chain, cls: s.cls, rep_name: s.rep_name, status: s.status, cur: s.cur, prev: s.prev, delta: s.delta,
    at_risk: s.at_risk, days_since: s.days_since, cycle_days: s.cycle_days, overdue: s.overdue, phones: s.phones });
  const minImpact = Math.max(5_000_000, cur * 0.002);   // dưới 0,2% doanh thu 3 tháng thì không đáng nêu
  const insights = [];
  const add = (x) => { if (x.impact >= minImpact) insights.push(x); };

  // ── 1) Điểm lớn (A/B) trễ đơn
  const late = stores.filter(s => ['Trễ đơn', 'Ngưng đặt'].includes(s.status) && s.cls !== 'C').sort((a, b) => b.at_risk - a.at_risk);
  if (late.length) {
    const amt = sum(late, s => s.at_risk), top = late.slice(0, 3);
    add({ id: 'late_big', type: 'risk', impact: amt, title: `${late.length} điểm bán hạng A/B đang trễ đơn, khoảng ${money(amt)} tiền hàng chưa về`,
      causes: [`Lớn nhất: ${top.map(s => `${s.store_name} (${money(s.at_risk)}, ${s.days_since} ngày chưa đặt, nhịp ~${Math.round(s.cycle_days || 0)} ngày)`).join('; ')}.`,
        ...(late.some(s => s.overdue > 0) ? [`${late.filter(s => s.overdue > 0).length} điểm trong số này đang nợ quá hạn, có thể là lý do chưa đặt được đơn.`] : [])],
      action: 'Gọi theo thứ tự trong danh sách, bắt đầu từ điểm có tiền hàng lớn nhất.', formula: 'Đơn trung bình × số kỳ đặt đã lỡ (tối đa 3 kỳ).',
      columns: 'risk', rows: late.slice(0, ROWS).map(row), link: '/reminders', care: false });
  }

  // ── 2) Vẫn đặt đều nhưng mua ít dần
  const quiet = stores.filter(s => ['Đúng nhịp', 'Đến hạn'].includes(s.status) && s.prev >= SHRINK_MIN && s.cur < s.prev * SHRINK).sort((a, b) => a.delta - b.delta);
  if (quiet.length) {
    const amt = -sum(quiet, s => s.delta);
    add({ id: 'quiet_shrink', type: 'risk', impact: amt, title: `${quiet.length} điểm bán vẫn đặt đều nhưng mua ít đi trên 30%, mất ${money(amt)}`,
      causes: [`Nhắc đơn theo nhịp không bắt được nhóm này. Giảm nhiều nhất: ${quiet.slice(0, 3).map(s => `${s.store_name} (−${money(s.delta)})`).join('; ')}.`],
      action: 'Hỏi lý do đơn nhỏ lại: tồn kho cao, bỏ bớt mã hàng, hay đối thủ vào kệ.', formula: `Doanh thu ${periods}, chỉ tính điểm từng mua từ 10 triệu trở lên.`,
      columns: 'delta', rows: quiet.slice(0, ROWS).map(row), care: true, care_reason: `Doanh thu ${periods} giảm trên 30% dù vẫn đặt đều — hỏi lý do đơn nhỏ lại` });
  }

  // ── 3) Chuỗi giảm: do điểm nào, SKU nào
  const chains = new Map();
  for (const s of stores) { const k = s.chain || '(không rõ)'; if (!chains.has(k)) chains.set(k, []); chains.get(k).push(s); }
  const chainRows = [...chains].map(([chain, l]) => ({ chain, list: l, cur: sum(l, s => s.cur), prev: sum(l, s => s.prev) })).map(c => ({ ...c, delta: c.cur - c.prev }));
  const inScope = new Map(stores.map(s => [s.store_code, s]));
  const skuRows = (await db.all('SELECT store_code, sku, qty_12m, rev_12m, qty_90d, rev_90d, qty_p90d FROM bi_store_sku')).filter(r => inScope.has(r.store_code));
  const falling = chainRows.filter(c => c.delta < 0 && c.prev > 0 && c.cur < c.prev * 0.95).sort((a, b) => a.delta - b.delta).slice(0, 3);
  for (const c of falling) {
    const down = c.list.filter(s => s.delta < 0).sort((a, b) => a.delta - b.delta);
    const sk = new Map();
    for (const r of skuRows) {
      if (inScope.get(r.store_code).chain !== c.chain || !(r.qty_12m > 0)) continue;
      sk.set(r.sku, (sk.get(r.sku) || 0) + (r.qty_90d - r.qty_p90d) * (r.rev_12m / r.qty_12m));
    }
    const skDown = [...sk].filter(([, v]) => v < -1e6).sort((a, b) => a[1] - b[1]).slice(0, 3);
    add({ id: `chain_${c.chain}`, type: 'risk', impact: -c.delta, title: `Chuỗi ${c.chain} giảm ${money(c.delta)} (${pct(c.cur, c.prev)}%)`,
      causes: [
        `${down.length}/${c.list.length} điểm bán giảm. Nhiều nhất: ${down.slice(0, 3).map(s => `${s.store_name} (−${money(s.delta)})`).join('; ')}.`,
        ...(skDown.length ? [`SKU giảm nhiều nhất 90 ngày qua (ước tính): ${skDown.map(([k, v]) => `${k} (−${money(v)})`).join(', ')}.`] : []),
      ],
      action: 'Làm việc với thu mua của chuỗi về các điểm và SKU này.', formula: `Doanh thu ${periods}.`,
      columns: 'delta', rows: down.slice(0, ROWS).map(row), care: true, care_reason: `Chuỗi ${c.chain} giảm doanh thu ${periods} — điểm này nằm trong nhóm giảm` });
  }

  // ── 4) Nợ quá hạn
  const owing = stores.filter(s => s.overdue > 0).sort((a, b) => b.overdue - a.overdue);
  if (owing.length) {
    const amt = sum(owing, s => s.overdue), top = owing.slice(0, 10);
    const dAsOf = (debts.get(owing[0].store_code) || {}).as_of;
    add({ id: 'debt', type: 'risk', impact: amt, title: `Nợ quá hạn ${money(amt)}${owing.length > 10 ? `, 10 điểm lớn nhất chiếm ${Math.round(sum(top, s => s.overdue) / amt * 100)}%` : ` ở ${owing.length} điểm`}`,
      causes: [`Lớn nhất: ${owing.slice(0, 3).map(s => `${s.store_name} (${money(s.overdue)})`).join('; ')}.`, ...(dAsOf ? [`Số liệu công nợ trong BI đến ngày ${dAsOf.split('-').reverse().join('/')}, khoản đã thu sau ngày này chưa được trừ.`] : [])],
      action: 'Đối chiếu với kế toán rồi thu các điểm lớn trước.', formula: 'Dư nợ của các hóa đơn đã quá hạn thanh toán.',
      columns: 'debt', rows: owing.slice(0, ROWS).map(row), care: false });
  }

  // ── 5) Điểm bán chưa có sale (chỉ quản lý xem toàn bộ)
  if (!rep) {
    const un = stores.filter(s => !s.owner_rep && s.cur > 0).sort((a, b) => b.cur - a.cur);
    if (un.length) add({ id: 'unassigned', type: 'risk', impact: sum(un, s => s.cur), title: `${un.length} điểm bán chưa có sale phụ trách, doanh thu ${span(curM)} là ${money(sum(un, s => s.cur))}`,
      causes: [`Lớn nhất: ${un.slice(0, 3).map(s => `${s.store_name} (${money(s.cur)})`).join('; ')}.`], action: 'Gán sale ở trang Nhịp đặt đơn (lọc "Chưa gán sale").', formula: `Doanh thu ${span(curM)}.`,
      columns: 'delta', rows: un.slice(0, ROWS).map(row), link: '/order-rhythm', care: false });
  }

  // ── 6) Cơ hội: SKU đã niêm yết nhưng ít điểm bán
  const names = new Map((await db.all('SELECT sku, name FROM bi_sku_names')).map(r => [r.sku, r.name]));
  const active = new Map();
  for (const r of skuRows) if (r.qty_90d > 0) { const k = `${inScope.get(r.store_code).chain}|${r.sku}`; if (!active.has(k)) active.set(k, []); active.get(k).push(r.rev_90d); }
  const opp = [];
  for (const l of await db.all('SELECT chain, sku FROM bi_chain_listing')) {
    const list = (chains.get(l.chain) || []).filter(s => s.cur > 0), a = active.get(`${l.chain}|${l.sku}`) || [];
    if (a.length < 3 || list.length <= a.length) continue;
    const missing = list.length - a.length;
    opp.push({ chain: l.chain, sku: l.sku, name: names.get(l.sku) || l.sku, active: a.length, total: list.length, value: Math.round(missing * SKU_ADOPT * Math.max(0, median(a))) });
  }
  opp.sort((a, b) => b.value - a.value);
  const topOpp = opp.slice(0, 15);
  if (topOpp.length) {
    const amt = sum(topOpp, o => o.value);
    add({ id: 'sku_gap', type: 'opportunity', impact: amt, title: `Phủ thêm ${topOpp.length} SKU đã niêm yết có thể thêm khoảng ${money(amt)} mỗi quý`,
      causes: [`Đáng làm nhất: ${topOpp.slice(0, 3).map(o => `${o.sku} ở ${o.chain} (mới ${o.active}/${o.total} điểm bán)`).join('; ')}.`],
      action: 'Khi gọi nhắc đơn, chào thêm các SKU này.', formula: 'Ước tính: 30% số điểm còn thiếu nhập thêm, mỗi điểm bán bằng mức trung vị của các điểm đang bán.', columns: 'sku', rows: topOpp, care: false });
  }

  // ── 7) Thiếu SĐT ở điểm lớn: chặn cả vòng nhắc đơn
  const big = stores.filter(s => s.cls === 'A'), noPhone = big.filter(s => !s.phones).sort((a, b) => b.revenue_12m - a.revenue_12m);
  const blockers = noPhone.length ? [{ id: 'no_phone', title: `${noPhone.length}/${big.length} điểm bán hạng A chưa có SĐT, sale chưa gọi được từ CRM`, rows: noPhone.slice(0, ROWS).map(row), columns: 'phone' }] : [];

  // ── KPI: dự báo cuối tháng theo nhịp doanh thu thật trong tháng (đơn MT dồn về đầu tháng nên không chia đều theo ngày)
  const [y, m] = curYm.split('-').map(Number), days = new Date(Date.UTC(y, m, 0)).getUTCDate(), day = Number(asOf.slice(8));
  const pace = day >= days ? { avg: 1, min: 1, max: 1, months: 0 } : await monthPace(db, curYm, day);
  // điểm bán còn thiếu nhiều nhất so với chỉ tiêu tháng này
  const tgt = new Map((await db.all('SELECT store_code, target FROM bi_store_targets WHERE ym = ?', [curYm])).map(r => [r.store_code, r.target]));
  const mtd = new Map((await db.all('SELECT store_code, SUM(revenue) AS v FROM bi_store_month WHERE ym = ? GROUP BY store_code', [curYm])).map(r => [r.store_code, r.v]));
  const short = stores.filter(s => tgt.get(s.store_code) > 0).map(s => ({ s, gap: Math.round(tgt.get(s.store_code) - (mtd.get(s.store_code) || 0)) })).filter(x => x.gap > 0).sort((a, b) => b.gap - a.gap);
  const kpi = (await biSales.saleKpi(db, curYm)).data.filter(k => (!rep || k.rep === rep) && (k.revenue_month || k.target)).map(k => {
    const real = k.target_source === 'bi' ? k.target : null;
    const at = (s) => pace && k.revenue_month > 0 ? Math.round(k.revenue_month / s) : null;
    const forecast = at(pace?.avg);
    return { rep: k.rep, rep_name: k.rep_name || '(Chưa gán sale)', revenue: k.revenue_month, target: real, pct: real ? Math.round(k.revenue_month / real * 1000) / 10 : null,
      forecast, forecast_low: at(pace?.max), forecast_high: at(pace?.min), forecast_pct: real && forecast ? Math.round(forecast / real * 1000) / 10 : null, gap: real ? Math.max(0, real - k.revenue_month) : null,
      short_stores: short.filter(x => (x.s.owner_rep || null) === (k.rep || null)).slice(0, 5).map(x => ({ store_code: x.s.store_code, store_name: x.s.store_name, gap: x.gap, status: x.s.status })),
      recoverable: Math.round(sum(stores.filter(s => (s.owner_rep || null) === (k.rep || null) && ['Đến hạn', 'Trễ đơn'].includes(s.status)), s => s.avg_order)) };
  });

  // ── tóm tắt chung
  const g = (f) => { const l = stores.filter(f); return { n: l.length, v: sum(l, s => s.delta) }; };
  const parts = { lost: g(s => s.prev > 0 && s.cur <= 0), fresh: g(s => s.prev <= 0 && s.cur > 0), down: g(s => s.prev > 0 && s.cur > 0 && s.cur < s.prev), up: g(s => s.prev > 0 && s.cur >= s.prev) };
  const best = [...chainRows].sort((a, b) => b.delta - a.delta)[0], worst = falling[0];
  const headline = [
    prev > 0 ? `Doanh thu ${span(curM)} đạt ${money(cur)}, ${cur >= prev ? 'tăng' : 'giảm'} ${money(cur - prev)} (${pct(cur, prev)}%) so với ${span(prevM)}.` : `Doanh thu ${span(curM)} đạt ${money(cur)}.`,
    best && best.delta > 0 ? `Tăng nhiều nhất là ${best.chain} (+${money(best.delta)})${worst ? `, giảm nhiều nhất là ${worst.chain} (−${money(worst.delta)})` : ''}.` : null,
    parts.down.n ? `${parts.down.n} điểm bán giảm lấy đi ${money(parts.down.v)}, ${parts.lost.n} điểm không mua nữa lấy đi thêm ${money(parts.lost.v)}.` : null,
  ].filter(Boolean);

  const rank = { risk: 0, opportunity: 1 };
  insights.sort((a, b) => rank[a.type] - rank[b.type] || b.impact - a.impact);
  const staleDays = Math.round((Date.parse(today) - Date.parse(asOf)) / 86_400_000);
  return {
    as_of: asOf, stale_days: staleDays, periods, headline, totals: { cur, prev, delta: cur - prev, pct: pct(cur, prev), parts },
    classes: ['A', 'B', 'C'].map(c => { const l = stores.filter(s => s.cls === c); return { cls: c, stores: l.length, revenue_12m: sum(l, s => s.revenue_12m) }; }),
    insights, blockers, kpi, kpi_month: curYm, kpi_day: day, kpi_days: days, pace: pace ? { pct: Math.round(pace.avg * 100), months: pace.months } : null,
    reps: rep ? undefined : [...reps].map(([code, name]) => ({ code, name })),
  };
}

module.exports = { build };
