import { Fragment, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useAuth } from '../context/AuthContext';
import StoreFilters from '../components/StoreFilters';
import { PAGE, monthLabel, int, has, Pct, Card, Buttons, More, Gate, useReport, ExportButton } from '../components/ReportParts';
import { TargetsReport, OrdersReport, SkuCoverReport, DeliveryReport } from '../components/MoreReports';
import { CareReport } from '../components/StoreCare';
import { formatDate, formatShortMoney, BI_STATUS_COLORS } from '../utils/constants';

const TABS = [
  ['sales', 'Sản lượng – doanh thu', 'Bán được bao nhiêu so với năm trước'],
  ['targets', 'Chỉ tiêu', 'Sale, hệ thống, điểm bán nào đang thiếu so với chỉ tiêu tháng'],
  ['orders', 'Đơn hàng (PO)', 'Từng đơn đã giao trong tháng, số lượng và SKU trong đơn'],
  ['skucover', 'Độ phủ SKU', 'Mỗi điểm đang bán bao nhiêu SKU trên tổng SKU của hệ thống, còn thiếu mã nào'],
  ['frequency', 'Tần suất đặt hàng', 'Số lần đặt mỗi tháng của từng điểm bán'],
  ['care', 'Chăm sóc điểm bán', 'Số lượt ghé so với kế hoạch, cửa hàng có hình trưng bày và số cuộc gọi'],
  ['delivery', 'Giao hàng', 'Tỷ lệ giao trễ và danh sách vận đơn trễ'],
  ['debt', 'Công nợ', 'Hóa đơn còn nợ và quá hạn'],
];
const GROUPS = [['chain', 'Chuỗi'], ['store', 'Điểm bán'], ['grp', 'Nhóm sản phẩm'], ['sku', 'SKU']];

function SalesReport({ rep, chain, onChain }) {
  const [f, setF] = useState({ month: '', period: 'month', group: 'chain', store: '', grp: '' });
  const [storeName, setStoreName] = useState('');
  const [metric, setMetric] = useState('revenue');
  const [sort, setSort] = useState('top');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const set = (p) => { setF(o => ({ ...o, ...p })); setLimit(PAGE); };
  const params = { ...f, rep, chain };
  const query = useReport('sales', params);
  const drill = (r) => {
    setQ('');
    if (f.group === 'chain') { onChain(r.key); set({ group: 'store' }); }
    else if (f.group === 'store') { setStoreName(r.name); set({ store: r.key, group: 'sku' }); }
    else if (f.group === 'grp') set({ grp: r.key, group: 'sku' });
  };
  const s = q.trim().toLowerCase(), money = metric === 'revenue';
  return (
    <Gate query={query}>{(d) => {
      const rows = d.rows.filter(r => has(s, r.name, r.key, r.sub));
      if (sort === 'down') rows.sort((a, b) => a.diff - b.diff);
      const t = d.total;
      const ly = d.cut_day ? `cùng kỳ đến ngày ${d.cut_day}` : 'cùng kỳ';
      return (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-center gap-2">
            <select className="input w-auto" aria-label="Tháng" value={d.month} onChange={e => set({ month: e.target.value })}>{d.months.map(k => <option key={k} value={k}>{monthLabel(k)}</option>)}</select>
            <Buttons options={[['month', 'Trong tháng'], ['ytd', 'Lũy kế từ đầu năm']]} value={f.period} onChange={k => set({ period: k })} />
            <ExportButton type="sales" params={{ ...params, month: d.month }} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card label="Doanh thu" value={formatShortMoney(t.revenue)}><Pct v={t.rev_pct} /></Card>
            <Card label={`Doanh thu năm trước, ${ly}`} value={formatShortMoney(t.revenue_ly)}>Chênh {t.diff >= 0 ? '+' : ''}{formatShortMoney(t.diff)}</Card>
            <Card label="Sản lượng" value={int(t.qty)}><Pct v={t.qty_pct} /> <span className="whitespace-nowrap">(năm trước {int(t.qty_ly)})</span></Card>
            {t.target ? <Card label="Chỉ tiêu tháng" value={formatShortMoney(t.target)}>Đạt {Math.round(t.revenue / t.target * 100)}%</Card>
              : <Card label="Chỉ tiêu tháng" value="—">{f.period === 'ytd' ? 'Chỉ xem được theo từng tháng' : chain || f.store || f.grp ? 'Bỏ lọc để xem chỉ tiêu' : 'BI chưa có chỉ tiêu tháng này'}</Card>}
          </div>
          <div className="card">
            <div className="flex flex-wrap items-center gap-2 mb-2"><h2 className="font-semibold text-sm mr-auto">Từng tháng, {d.year} so với {d.year - 1}</h2><Buttons options={[['revenue', 'Doanh thu'], ['qty', 'Sản lượng']]} value={metric} onChange={setMetric} /></div>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={d.chart} margin={{ left: 0, right: 0, top: 4 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e5e7eb" />
                <XAxis dataKey="month" tickFormatter={m => `T${m}`} tick={{ fontSize: 11 }} interval={0} />
                <YAxis width={56} tick={{ fontSize: 11 }} tickFormatter={v => (money ? formatShortMoney(v) : int(v))} />
                <Tooltip formatter={v => (money ? formatShortMoney(v) : int(v))} labelFormatter={m => `Tháng ${m}`} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar isAnimationActive={false} dataKey={money ? 'revenue_ly' : 'qty_ly'} name={`Năm ${d.year - 1}`} fill="#cbd5e1" radius={[3, 3, 0, 0]} />
                <Bar isAnimationActive={false} dataKey={money ? 'revenue' : 'qty'} name={`Năm ${d.year}`} fill="#0d9488" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            {d.cut_day && <p className="text-xs text-gray-500">Tháng đang chạy mới có số đến ngày {d.cut_day}; cột năm trước trong biểu đồ là cả tháng.</p>}
          </div>
          <div className="card flex flex-wrap items-center gap-2">
            <Buttons options={GROUPS} value={f.group} onChange={k => { setQ(''); set({ group: k }); }} />
            <select className="input w-auto" aria-label="Sắp xếp" value={sort} onChange={e => setSort(e.target.value)}><option value="top">Doanh thu cao nhất</option><option value="down">Giảm nhiều nhất</option></select>
            <input className="input w-full sm:w-52" placeholder="Tìm trong bảng..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            {[['chain', 'Chuỗi', chain], ['store', 'Điểm bán', f.store && storeName], ['grp', 'Nhóm', f.grp]].filter(x => x[2]).map(([k, l, v]) => (
              <button key={k} className="badge-teal" title="Bỏ lọc" onClick={() => (k === 'chain' ? onChain('') : set({ [k]: '' }))}>{l}: {v} ×</button>
            ))}
          </div>
          <div className="table-container bg-white"><table className="table">
            <thead><tr><th>{GROUPS.find(g => g[0] === f.group)[1]}</th><th className="text-right">Doanh thu</th><th className="text-right">Năm trước</th><th className="text-right">So cùng kỳ</th><th className="text-right">Sản lượng</th><th className="text-right">SL năm trước</th><th className="text-right">So cùng kỳ</th><th className="text-right">Tỷ trọng</th></tr></thead>
            <tbody>
              {rows.slice(0, limit).map(r => (
                <tr key={r.key}>
                  <td className="min-w-[160px]">{f.group === 'sku' ? <span className="font-medium">{r.key}</span> : <button className="text-left font-medium text-primary-700 hover:underline" onClick={() => drill(r)}>{r.name}</button>}
                    {f.group === 'sku' && r.name !== r.key && <div className="text-xs text-gray-500">{r.name}</div>}{f.group === 'store' && <div className="text-xs text-gray-500">{r.key} · {r.sub}</div>}{f.group === 'chain' && <div className="text-xs text-gray-500">{r.stores} điểm có mua</div>}</td>
                  <td className="text-right whitespace-nowrap font-medium">{formatShortMoney(r.revenue)}</td><td className="text-right whitespace-nowrap text-gray-500">{formatShortMoney(r.revenue_ly)}</td><td className="text-right"><Pct v={r.rev_pct} /></td>
                  <td className="text-right">{int(r.qty)}</td><td className="text-right text-gray-500">{int(r.qty_ly)}</td><td className="text-right"><Pct v={r.qty_pct} /></td><td className="text-right">{r.share === null ? '—' : `${r.share.toLocaleString('vi-VN')}%`}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={8} className="text-center text-gray-500">Không có dòng nào.</td></tr>}
            </tbody>
          </table></div>
          <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
          <p className="text-xs text-gray-500">Số liệu BI đến {formatDate(d.as_of)}, doanh thu thuần đã trừ hàng trả. {f.group !== 'sku' && 'Bấm vào tên để xem chi tiết bên trong. '}{rep !== '' && 'Điểm bán tính theo sale đang phụ trách hiện tại, kể cả doanh thu năm trước; điểm đã ngưng mua hơn 12 tháng không nằm trong số này.'}</p>
        </div>
      );
    }}</Gate>
  );
}

function FrequencyReport({ rep, chain }) {
  const [q, setQ] = useState('');
  const [only, setOnly] = useState('all');
  const [limit, setLimit] = useState(PAGE);
  const s = q.trim().toLowerCase();
  return (
    <Gate query={useReport('frequency', { rep, chain })}>{(d) => {
      const none = d.rows.filter(r => !r.counts[5] && r.avg_month >= 1);
      const rows = (only === 'none' ? none : d.rows).filter(r => has(s, r.store_name, r.store_code, r.chain, r.rep_name));
      return (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-center gap-2">
            <Buttons options={[['all', `Tất cả (${d.rows.length})`], ['none', `Tháng này chưa đặt (${none.length})`]]} value={only} onChange={k => { setOnly(k); setLimit(PAGE); }} />
            <input className="input w-full sm:w-56" placeholder="Tìm điểm bán, chuỗi..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            <ExportButton type="frequency" params={{ rep, chain }} />
          </div>
          <p className="text-xs text-gray-500">Mỗi ô là số ngày có xuất hàng trong tháng. Số liệu BI đến {formatDate(d.as_of)}.{only === 'none' && ' Chỉ gồm điểm bình thường đặt ít nhất 1 lần mỗi tháng.'}</p>
          <div className="table-container bg-white"><table className="table">
            <thead><tr><th>Điểm bán</th>{d.months.map(k => <th key={k} className="text-center">{monthLabel(k).split('/')[0]}</th>)}<th className="text-right">TB/tháng</th><th className="text-right">Chu kỳ</th><th>Đơn cuối</th><th className="text-right">Giá trị TB/đơn</th></tr></thead>
            <tbody>
              {only === 'all' && !s && <tr className="font-semibold"><td>Tổng số lần đặt<div className="text-xs font-normal text-gray-500">Số điểm có đặt</div></td>{d.totals.map((t, i) => <td key={i} className="text-center">{int(t.orders)}<div className="text-xs font-normal text-gray-500">{t.stores}</div></td>)}<td colSpan={4} /></tr>}
              {rows.slice(0, limit).map(r => (
                <tr key={r.store_code}>
                  <td className="min-w-[180px]"><span className="font-medium">{r.store_name}</span><div className="text-xs text-gray-500">{r.chain}{rep === '' && ` · ${r.rep_name || 'Chưa gán sale'}`}</div></td>
                  {r.counts.map((n, i) => <td key={i} className={`text-center ${n ? 'font-medium' : 'text-gray-300'}`}>{n}</td>)}
                  <td className="text-right">{r.avg_month.toLocaleString('vi-VN')}</td><td className="text-right whitespace-nowrap">{r.cycle_days ? `${Math.round(r.cycle_days)} ngày` : '—'}</td>
                  <td className="whitespace-nowrap">{formatDate(r.last_order)}<div><span className={BI_STATUS_COLORS[r.status]}>{r.status}</span></div></td><td className="text-right whitespace-nowrap">{r.avg_value ? formatShortMoney(r.avg_value) : '—'}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={11} className="text-center text-gray-500">Không có điểm bán nào.</td></tr>}
            </tbody>
          </table></div>
          <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
          <p className="text-xs text-gray-500">TB/tháng tính trên 5 tháng đã đủ ngày, không gồm tháng đang chạy.</p>
        </div>
      );
    }}</Gate>
  );
}

function Invoices({ rep, store }) {
  const { data, isLoading, error } = useReport('invoices', { rep, store });
  if (isLoading) return <p className="text-xs text-gray-400">Đang tải...</p>;
  if (error) return <p className="text-xs text-red-600">Không tải được hóa đơn: {error.message}</p>;
  return (
    <table className="w-full text-xs">
      <thead><tr className="text-gray-500 text-left"><th className="py-1 pr-3">Số hóa đơn</th><th className="pr-3">PO</th><th className="pr-3">Ngày</th><th className="pr-3">Hạn trả</th><th className="text-right pr-3">Giá trị</th><th className="text-right">Còn nợ</th></tr></thead>
      <tbody>{data.rows.map((r, i) => (
        <tr key={i} className="border-t border-gray-200"><td className="py-1 pr-3">{r.invoice_no || '—'}</td><td className="pr-3">{r.po || '—'}</td><td className="pr-3">{formatDate(r.inv_date)}</td><td className={`pr-3 ${r.overdue ? 'text-red-600 font-medium' : ''}`}>{formatDate(r.due_date)}</td><td className="text-right pr-3">{int(r.amount)}</td><td className="text-right font-medium">{int(r.remaining)}</td></tr>
      ))}</tbody>
    </table>
  );
}

function DebtReport({ rep, chain }) {
  const [q, setQ] = useState('');
  const [only, setOnly] = useState('overdue');
  const [open, setOpen] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const s = q.trim().toLowerCase();
  return (
    <Gate query={useReport('debt', { rep, chain })}>{(d) => {
      const over = d.rows.filter(r => r.overdue > 0);
      const rows = (only === 'overdue' ? over : d.rows).filter(r => has(s, r.store_name, r.store_code, r.chain, r.rep_name));
      const t = d.total;
      return (
        <div className="space-y-4">
          <div className="card border-amber-300 bg-amber-50 text-sm text-amber-900">Công nợ trong BI mới có hóa đơn đến <strong>{formatDate(d.as_of)}</strong>. Khoản khách trả sau ngày này chưa được trừ, nên hỏi kế toán trước khi nhắc nợ.</div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card label="Còn nợ" value={formatShortMoney(t.total)}>{int(t.invoices)} hóa đơn, {d.rows.length} điểm bán</Card>
            <Card label="Quá hạn" value={<span className={t.overdue ? 'text-red-600' : ''}>{formatShortMoney(t.overdue)}</span>}>{over.length} điểm bán</Card>
            <Card label="Tuổi nợ 61–90 ngày" value={formatShortMoney(t.a90)}>tính từ ngày hóa đơn</Card>
            <Card label="Tuổi nợ trên 90 ngày" value={formatShortMoney(t.a90p)}>tính từ ngày hóa đơn</Card>
          </div>
          <div className="card flex flex-wrap items-center gap-2">
            <Buttons options={[['overdue', `Quá hạn (${over.length})`], ['all', `Tất cả (${d.rows.length})`]]} value={only} onChange={k => { setOnly(k); setLimit(PAGE); }} />
            <input className="input w-full sm:w-56" placeholder="Tìm điểm bán, chuỗi..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            <ExportButton type="debt" params={{ rep, chain }} />
          </div>
          <div className="table-container bg-white"><table className="table">
            <thead><tr><th>Điểm bán</th><th className="text-right">Còn nợ</th><th className="text-right">Quá hạn</th><th className="text-right">≤ 30 ngày</th><th className="text-right">31–60</th><th className="text-right">61–90</th><th className="text-right">&gt; 90</th></tr></thead>
            <tbody>
              {rows.slice(0, limit).map(r => (
                <Fragment key={r.store_code}>
                  <tr>
                    <td className="min-w-[180px]"><button className="text-left font-medium text-primary-700 hover:underline" aria-expanded={open === r.store_code} onClick={() => setOpen(open === r.store_code ? '' : r.store_code)}>{open === r.store_code ? '▾' : '▸'} {r.store_name}</button><div className="text-xs text-gray-500">{r.chain}{rep === '' && ` · ${r.rep_name || 'Chưa gán sale'}`} · {r.invoices} hóa đơn</div></td>
                    <td className="text-right whitespace-nowrap font-medium">{formatShortMoney(r.total)}</td><td className="text-right whitespace-nowrap text-red-600 font-medium">{r.overdue ? formatShortMoney(r.overdue) : '—'}</td>
                    {['a30', 'a60', 'a90', 'a90p'].map(k => <td key={k} className="text-right whitespace-nowrap text-gray-600">{r[k] ? formatShortMoney(r[k]) : '—'}</td>)}
                  </tr>
                  {open === r.store_code && <tr><td colSpan={7} className="bg-gray-50"><Invoices rep={rep} store={r.store_code} /></td></tr>}
                </Fragment>
              ))}
              {!rows.length && <tr><td colSpan={7} className="text-center text-gray-500">{only === 'overdue' && !s ? 'Không có điểm nào quá hạn.' : 'Không có điểm bán nào.'}</td></tr>}
            </tbody>
          </table></div>
          <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
        </div>
      );
    }}</Gate>
  );
}

const REPORTS = { sales: SalesReport, targets: TargetsReport, orders: OrdersReport, skucover: SkuCoverReport, frequency: FrequencyReport, care: CareReport, delivery: DeliveryReport, debt: DebtReport };

export default function BiReports() {
  const { canManage } = useAuth();
  const [tab, setTab] = useState('sales');
  const [f, setF] = useState({ rep: '', chain: '' });
  const Report = REPORTS[tab];
  return (
    <div className="space-y-4">
      <div className="page-header flex-wrap gap-2">
        <div><h1 className="page-title">📑 Báo cáo BI</h1><p className="text-xs text-gray-500 mt-1">{canManage ? 'Khách MT, lấy từ Power BI.' : 'Các điểm bán MT bạn phụ trách, lấy từ Power BI.'}</p></div>
        <div className="flex flex-wrap gap-2"><StoreFilters value={f} onChange={setF} /></div>
      </div>
      <div>
        <div className="flex flex-wrap gap-2"><Buttons options={TABS} value={tab} onChange={setTab} /></div>
        <p className="text-sm text-gray-600 mt-2">{TABS.find(t => t[0] === tab)[2]}.</p>
      </div>
      {/* đổi sale thì làm mới báo cáo, tránh giữ lại điểm bán đang xem của sale trước */}
      <Report key={`${tab}|${f.rep}`} rep={canManage ? f.rep : undefined} chain={f.chain || undefined} onChain={(chain) => setF(o => ({ ...o, chain }))} />
    </div>
  );
}
