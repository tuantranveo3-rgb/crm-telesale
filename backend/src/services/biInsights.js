// Nhận định tự động từ dữ liệu BI: chuyện gì đang xảy ra, do đâu, đáng bao nhiêu tiền, nên làm gì.
// Quy tắc tính cố định, không dùng AI, để số nào cũng tra lại được.
//   - So sánh 3 THÁNG ĐỦ gần nhất với 3 tháng đủ trước đó (không lấy tháng đang chạy, vì chưa đủ ngày).
//   - Tháng đủ tính theo ngày chứng từ mới nhất trong dữ liệu, để BI cập nhật trễ không bị hiểu nhầm là doanh thu giảm.

const biSync = require('./biSync');
const biSales = require('./biSales');
const biLoop = require('./biLoop');
const biSkuOps = require('./biSkuOps');
const biCare = require('./biCare');

const SHRINK = 0.7;             // doanh thu 3 tháng còn dưới 70% kỳ trước = giảm mạnh
const SHRINK_MIN = 10_000_000;  // bỏ qua điểm có doanh thu kỳ trước quá nhỏ
const CHAIN_WARN = 0.85;        // chuỗi giảm trên 15%: 45% vẫn dưới mức đó sau 3 tháng, so với 25% ở chuỗi ổn định (đo trên lịch sử)
const ROWS = 30;
const CARE_DAYS = 60;           // điểm hạng A quá 60 ngày không ai ghé, không ai gọi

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

/**
 * Ước tính cả tháng = đã đạt + doanh thu thường có thêm từ sau ngày này tới cuối tháng (6 tháng gần nhất, theo điểm bán đang phụ trách).
 * Thử trên 12 tháng cũ: đứng ở ngày 10 lệch ~22%, ngày 21 lệch ~8%; cách nhân tỷ lệ trước đây lệch 33% và 10%.
 * Khoảng thấp–cao là tháng thấp nhất và cao nhất trong 6 tháng đó; thực tế rơi vào khoảng này ~72% số lần.
 */
async function restOfMonth(db, curYm, day) {
  const months = [1, 2, 3, 4, 5, 6].map(i => addYm(curYm, -i));
  const rows = await db.all('SELECT d.day, d.revenue, s.owner_rep FROM bi_store_day d LEFT JOIN bi_stores s ON s.store_code = d.store_code WHERE d.day >= ? AND d.day < ?', [`${months[5]}-01`, `${curYm}-01`]);
  const seen = new Set(rows.map(r => r.day.slice(0, 7)));
  if (months.some(k => !seen.has(k))) return null;
  const by = new Map();
  for (const r of rows) {
    if (Number(r.day.slice(8)) <= day) continue;
    for (const k of [r.owner_rep || '', '*']) { if (!by.has(k)) by.set(k, new Map(months.map(m => [m, 0]))); const o = by.get(k), m = r.day.slice(0, 7); o.set(m, o.get(m) + r.revenue); }
  }
  return (rep) => { const v = [...(by.get(rep) || new Map([['', 0]])).values()]; return { avg: v.reduce((a, b) => a + b, 0) / v.length, low: Math.min(...v), high: Math.max(...v) }; };
}

async function build(db, { rep = null, chain = null } = {}) {
  const none = rep === '__none', repIs = (code) => !rep || (none ? !code : code === rep);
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
  const stores = allStores.filter(s => repIs(s.owner_rep) && (!chain || s.chain === chain)).map(s => {
    const r = rev.get(s.store_code) || { cur: 0, prev: 0 }, d = debts.get(s.store_code);
    return { ...s, ...biLoop.moneyAtRisk(s), cur: Math.round(r.cur), prev: Math.round(r.prev), delta: Math.round(r.cur - r.prev), cls: cls.get(s.store_code) || 'C',
      overdue: d ? d.overdue : 0, phones: contacts.get(s.store_code) || 0, rep_name: s.owner_rep ? reps.get(s.owner_rep) || s.owner_rep : null };
  });
  const cur = sum(stores, s => s.cur), prev = sum(stores, s => s.prev);
  const row = (s) => ({ store_code: s.store_code, store_name: s.store_name, chain: s.chain, cls: s.cls, rep_name: s.rep_name, status: s.status, cur: s.cur, prev: s.prev, delta: s.delta,
    at_risk: s.at_risk, days_since: s.days_since, cycle_days: s.cycle_days, overdue: s.overdue, phones: s.phones });
  const care = await biCare.forInsights(db, curM);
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
      causes: [`Nhắc đơn theo nhịp không bắt được nhóm này. Giảm nhiều nhất: ${quiet.slice(0, 3).map(s => `${s.store_name} (−${money(s.delta)})`).join('; ')}.`,
        'Trước đây, 77% điểm giảm kiểu này mua tăng lại trong 3 tháng sau, nhưng chỉ 31% về gần mức cũ. Ưu tiên hỏi vài điểm giảm nhiều nhất, không cần gọi hết.'],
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
    const gone = down.filter(s => s.closed_id);
    const sk = new Map();
    for (const r of skuRows) {
      if (inScope.get(r.store_code).chain !== c.chain || !(r.qty_12m > 0)) continue;
      sk.set(r.sku, (sk.get(r.sku) || 0) + (r.qty_90d - r.qty_p90d) * (r.rev_12m / r.qty_12m));
    }
    const skDown = [...sk].filter(([, v]) => v < -1e6).sort((a, b) => a[1] - b[1]).slice(0, 3);
    add({ id: `chain_${c.chain}`, type: 'risk', impact: -c.delta, title: `Chuỗi ${c.chain} giảm ${money(c.delta)} (${pct(c.cur, c.prev)}%)`,
      causes: [
        `${down.length}/${c.list.length} điểm bán giảm. Nhiều nhất: ${down.slice(0, 3).map(s => `${s.store_name} (−${money(s.delta)})`).join('; ')}.`,
        ...(care && care.chains.has(c.chain) ? [`Trong ${span(curM)} vẫn có ${care.chains.get(c.chain).visits} lượt ghé ở ${care.chains.get(c.chain).shops.size} cửa hàng của chuỗi, nên hỏi người đi trưng bày về tình trạng kệ và tồn kho.`] : []),
        ...(gone.length ? [`${gone.length} điểm trong số này đã ngừng hoạt động, chiếm ${money(sum(gone, s => s.delta))} phần giảm.`] : []),
        ...(c.cur < c.prev * CHAIN_WARN ? ['Cảnh báo sớm: trước đây 45% chuỗi giảm trên 15% vẫn chưa hồi sau 3 tháng (chuỗi ổn định: 25%).'] : []),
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
  if (!rep || none) {
    const un = stores.filter(s => !s.closed_id && !s.owner_rep && s.cur > 0).sort((a, b) => b.cur - a.cur);
    if (un.length) add({ id: 'unassigned', type: 'risk', impact: sum(un, s => s.cur), title: `${un.length} điểm bán chưa có sale phụ trách, doanh thu ${span(curM)} là ${money(sum(un, s => s.cur))}`,
      causes: [`Lớn nhất: ${un.slice(0, 3).map(s => `${s.store_name} (${money(s.cur)})`).join('; ')}.`], action: 'Gán sale ở trang Nhịp đặt đơn (lọc "Chưa gán sale").', formula: `Doanh thu ${span(curM)}.`,
      columns: 'delta', rows: un.slice(0, ROWS).map(row), link: '/order-rhythm', care: false });
  }

  // ── 6) SKU sắp mất và SKU nên chào thêm (chi tiết ở trang SKU cần chào)
  const ops = await biSkuOps.list(db, { rep, chain });
  const flat = (l) => l.flatMap(s => s.skus.map(k => ({ ...k, store_code: s.store_code, store_name: s.store_name, chain: s.chain, rep_name: s.rep_name })));
  const lost = flat(ops.risk).sort((a, b) => b.value - a.value);
  if (lost.length) add({ id: 'sku_lost', type: 'risk', impact: sum(lost, x => x.value), title: `${ops.risk.length} điểm bán đang bỏ dần SKU quen mua, trị giá ${money(sum(lost, x => x.value))} mỗi quý`,
    causes: [`Các điểm này vẫn đặt hàng nhưng đã bỏ qua SKU hơn ${biSkuOps.LOST_ORDERS} đơn liền. Lớn nhất: ${lost.slice(0, 3).map(x => `${x.sku} ở ${x.store_name} (${money(x.value)})`).join('; ')}.`,
      'Cảnh báo sớm: trước đây chỉ 47% SKU như vậy được mua lại trong 60 ngày, còn SKU vẫn mua đều là 80%.',
      ...(ops.chain_wide.length ? [`Chưa tính ${ops.chain_wide.length} mã bị phần lớn điểm trong chuỗi cùng bỏ, cần hỏi thu mua xem chuỗi có ngừng mã không.`] : [])],
    action: 'Hỏi điểm bán vì sao bỏ mã: hết hàng, tồn cũ hay bị gỡ khỏi kệ.', formula: 'Doanh thu trung bình mỗi quý của SKU tại điểm đó trong 270 ngày.', columns: 'sku_store', rows: lost.slice(0, ROWS), link: '/sku-ops', care: false });
  const more = flat(ops.add).sort((a, b) => b.value * b.rate - a.value * a.rate);
  const easy = more.filter(x => x.rate >= 0.45);
  if (easy.length) add({ id: 'sku_gap', type: 'opportunity', impact: sum(easy, x => x.value), title: `${new Set(easy.map(x => x.store_code)).size} điểm bán có thể lấy lại SKU từng mua, tổng ${money(sum(easy, x => x.value))} mỗi quý nếu nhập hết`,
    causes: [`Đáng chào nhất: ${easy.slice(0, 3).map(x => `${x.sku} ở ${x.store_name} (${x.selling}/${x.total} điểm cùng chuỗi đang bán)`).join('; ')}.`,
      'Đây là nhóm dễ nhất: từng mua, và trên nửa số điểm cùng chuỗi đang bán. Khoảng một nửa thường tự nhập lại trong 90 ngày, chào hàng để không bỏ sót nửa còn lại.'],
    action: 'Chào các SKU này khi gọi nhắc đơn, rồi bấm "Đã chào" để CRM theo dõi kết quả.', formula: 'Theo mức bán giữa của các điểm cùng chuỗi và cỡ của điểm này, lấy số thấp hơn. Trước đây số thật thường cao hơn ước tính.', columns: 'sku_store', rows: easy.slice(0, ROWS), link: '/sku-ops', care: false });

  // ── 6b) Chăm sóc: chỉ xét được điểm có viếng thăm theo từng cửa hàng; hệ thống mua tập trung không biết ghé cho mã nào
  if (care) {
    const lastCare = (s) => [care.last.get(s.store_code), care.called.get(s.store_code)].filter(Boolean).sort().pop() || null;
    const limit = new Date(Date.parse(care.as_of) - CARE_DAYS * 86_400_000).toISOString().slice(0, 10);
    const cared = (s) => ({ ...row(s), last_visit: care.last.get(s.store_code) || null, last_call: care.called.get(s.store_code) || null });
    const cold = stores.filter(s => s.cls === 'A' && !s.closed_id && !care.central.has(s.chain) && s.cur > 0 && (lastCare(s) || '') < limit).sort((a, b) => b.cur - a.cur);
    if (cold.length) add({ id: 'no_care', type: 'risk', last: true, impact: sum(cold, s => s.cur), title: `${cold.length} điểm bán hạng A chưa ghi nhận ai ghé hoặc gọi trong ${CARE_DAYS} ngày`,
      causes: [`Lớn nhất: ${cold.slice(0, 3).map(s => `${s.store_name} (doanh thu ${span(curM)} ${money(s.cur)})`).join('; ')}.`, 'Có thể đã có người gọi hoặc ghé mà chưa ghi lại. Không tính các hệ thống mua tập trung, vì BI ghi lượt ghé theo cửa hàng.'],
      action: 'Gọi hoặc xếp lịch ghé, bắt đầu từ điểm doanh thu lớn. Gọi xong nhớ ghi kết quả ở trang Nhắc đơn.', formula: `Viếng thăm trong BI đến ${care.as_of.split('-').reverse().join('/')}, cuộc gọi ghi ở trang Nhắc đơn.`,
      columns: 'care', rows: cold.slice(0, ROWS).map(cared), care: true, care_reason: `Điểm hạng A chưa ghi nhận ai ghé hoặc gọi trong ${CARE_DAYS} ngày — gọi hỏi thăm` });
    const futile = stores.filter(s => !s.closed_id && (care.store.get(s.store_code) || 0) >= 3 && s.prev >= SHRINK_MIN && s.cur < s.prev * SHRINK).sort((a, b) => a.delta - b.delta);
    if (futile.length) add({ id: 'visited_falling', type: 'risk', impact: -sum(futile, s => s.delta), title: `${futile.length} điểm bán được ghé đều nhưng doanh thu vẫn giảm trên 30%, mất ${money(sum(futile, s => s.delta))}`,
      causes: [`Giảm nhiều nhất: ${futile.slice(0, 3).map(s => `${s.store_name} (−${money(s.delta)}, ghé ${care.store.get(s.store_code)} lần)`).join('; ')}.`, 'Nguyên nhân có thể không nằm ở việc chăm sóc. Xem hình trưng bày và tồn kho trước khi xếp thêm lịch ghé.'],
      action: 'Hỏi người đi trưng bày: còn hàng trên kệ không, có đứt mã nào, đối thủ có thêm kệ không.', formula: `Ghé từ 3 lần trong ${span(curM)}; doanh thu ${periods}, điểm từng mua từ 10 triệu trở lên.`,
      columns: 'care_delta', rows: futile.slice(0, ROWS).map(s => ({ ...cared(s), visits: care.store.get(s.store_code) })), care: true, care_reason: 'Điểm được ghé đều nhưng doanh thu giảm trên 30% — hỏi tình trạng kệ và tồn kho' });
  }

  // ── 7) Thiếu SĐT ở điểm lớn: chặn cả vòng nhắc đơn
  const big = stores.filter(s => !s.closed_id && s.cls === 'A'), noPhone = big.filter(s => !s.phones).sort((a, b) => b.revenue_12m - a.revenue_12m);
  const blockers = noPhone.length ? [{ id: 'no_phone', title: `${noPhone.length}/${big.length} điểm bán hạng A chưa có SĐT, sale chưa gọi được từ CRM`, rows: noPhone.slice(0, ROWS).map(row), columns: 'phone' }] : [];

  // ── KPI: dự báo cuối tháng theo nhịp doanh thu thật trong tháng (đơn MT dồn về đầu tháng nên không chia đều theo ngày)
  const [y, m] = curYm.split('-').map(Number), days = new Date(Date.UTC(y, m, 0)).getUTCDate(), day = Number(asOf.slice(8));
  const restOf = day >= days ? () => ({ avg: 0, low: 0, high: 0 }) : await restOfMonth(db, curYm, day);
  const estimate = (revenue, target, who) => {
    if (!restOf) return { forecast: null, forecast_low: null, forecast_high: null, outlook: null };
    const r = restOf(who), lo = Math.round(revenue + r.low), hi = Math.round(revenue + r.high);
    const outlook = !target ? null : revenue >= target ? 'dat' : lo >= target ? 'chac' : hi < target ? 'kho' : 'theo_doi';
    return { forecast: Math.round(revenue + r.avg), forecast_low: lo, forecast_high: hi, outlook };
  };
  // đơn còn có thể về trong tháng: điểm chưa ngưng, tới nhịp đặt trước cuối tháng
  const monthEnd = `${curYm}-${String(days).padStart(2, '0')}`;
  const due = stores.filter(s => s.cycle_days && s.avg_order > 0 && ['Đúng nhịp', 'Đến hạn', 'Trễ đơn'].includes(s.status))
    .map(s => ({ s, next: new Date(Math.max(Date.parse(String(s.last_order).slice(0, 10)) + Math.round(s.cycle_days) * 86_400_000, Date.parse(asOf))).toISOString().slice(0, 10) }))
    .filter(x => x.next <= monthEnd).sort((a, b) => b.s.avg_order - a.s.avg_order);
  // điểm bán còn thiếu nhiều nhất so với chỉ tiêu tháng này
  const tgt = new Map((await db.all('SELECT store_code, target FROM bi_store_targets WHERE ym = ?', [curYm])).map(r => [r.store_code, r.target]));
  const mtd = new Map((await db.all('SELECT store_code, SUM(revenue) AS v FROM bi_store_month WHERE ym = ? GROUP BY store_code', [curYm])).map(r => [r.store_code, r.v]));
  const short = stores.filter(s => !s.closed_id && tgt.get(s.store_code) > 0).map(s => ({ s, gap: Math.round(tgt.get(s.store_code) - (mtd.get(s.store_code) || 0)) })).filter(x => x.gap > 0).sort((a, b) => b.gap - a.gap);
  // chỉ tiêu và ước tính tính theo sale, không tách được theo hệ thống
  const kpi = chain ? [] : (await biSales.saleKpi(db, curYm)).data.filter(k => repIs(k.rep) && (k.revenue_month || k.target)).map(k => {
    const real = k.target_source === 'bi' ? k.target : null;
    const est = estimate(k.revenue_month, real, k.rep || ''), mine = due.filter(x => (x.s.owner_rep || null) === (k.rep || null));
    return { rep: k.rep, rep_name: k.rep_name || '(Chưa gán sale)', revenue: k.revenue_month, target: real, pct: real ? Math.round(k.revenue_month / real * 1000) / 10 : null,
      ...est, forecast_pct: real && est.forecast ? Math.round(est.forecast / real * 1000) / 10 : null, gap: real ? Math.max(0, real - k.revenue_month) : null,
      due_count: mine.length, due_value: Math.round(sum(mine, x => x.s.avg_order)), due_stores: mine.slice(0, 5).map(x => ({ store_code: x.s.store_code, store_name: x.s.store_name, value: Math.round(x.s.avg_order), next: x.next, status: x.s.status })),
      short_stores: short.filter(x => (x.s.owner_rep || null) === (k.rep || null)).slice(0, 5).map(x => ({ store_code: x.s.store_code, store_name: x.s.store_name, gap: x.gap, status: x.s.status })) };
  });
  const kRev = sum(kpi, k => k.revenue), kTgt = sum(kpi, k => k.target || 0);
  const kpiTotal = kpi.length > 1 && !rep ? { revenue: kRev, target: kTgt || null, ...estimate(kRev, kTgt || null, '*') } : null;
  const weak = kpi.filter(k => k.rep && k.target && k.forecast && k.forecast < k.target && k.outlook !== 'dat');
  if (weak.length) add({ id: 'kpi_risk', type: 'risk', impact: sum(weak, k => k.target - k.forecast), title: `${weak.length} sale có thể hụt chỉ tiêu tháng ${m}, khoảng ${money(sum(weak, k => k.target - k.forecast))}`,
    causes: weak.map(k => `${k.rep_name}: ước đạt ${money(k.forecast)}/${money(k.target)}. Còn ${k.due_count} điểm tới nhịp đặt trong tháng, khoảng ${money(k.due_value)}.`),
    action: 'Gọi trước các điểm tới nhịp đặt trong tháng, xem ở bảng ước tính cuối tháng.', formula: 'Đã đạt cộng doanh thu thường có thêm từ ngày này tới cuối tháng, trung bình 6 tháng.', columns: 'delta', rows: [], care: false });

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
  insights.sort((a, b) => rank[a.type] - rank[b.type] || !!a.last - !!b.last || b.impact - a.impact);   // last: impact là doanh thu của điểm, không phải tiền đang mất
  const staleDays = Math.round((Date.parse(today) - Date.parse(asOf)) / 86_400_000);
  return {
    as_of: asOf, stale_days: staleDays, periods, headline, totals: { cur, prev, delta: cur - prev, pct: pct(cur, prev), parts },
    classes: ['A', 'B', 'C'].map(c => { const l = stores.filter(s => s.cls === c); return { cls: c, stores: l.length, revenue_12m: sum(l, s => s.revenue_12m) }; }),
    insights, blockers, kpi, kpi_month: curYm, kpi_day: day, kpi_days: days, kpi_total: kpiTotal,
    reps: rep ? undefined : [...reps].map(([code, name]) => ({ code, name })),
  };
}

module.exports = { build };
