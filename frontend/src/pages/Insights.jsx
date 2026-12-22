import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatShortMoney } from '../utils/constants';

const CLS_BADGE = { A: 'badge-red', B: 'badge-yellow', C: 'badge-gray' };
const delta = (v) => <span className={v < 0 ? 'text-red-600' : 'text-green-600'}>{v < 0 ? '−' : '+'}{formatShortMoney(Math.abs(v))}</span>;

const STORE_COLS = {
  risk: [['Tiền hàng chưa về', r => <strong>{formatShortMoney(r.at_risk)}</strong>], ['Chưa đặt', r => `${r.days_since} ngày`], ['Nhịp đặt', r => r.cycle_days ? `~${Math.round(r.cycle_days)} ngày` : '—'], ['Nợ quá hạn', r => r.overdue > 0 ? <span className="text-red-600">{formatShortMoney(r.overdue)}</span> : '—']],
  delta: [['3 tháng trước', r => formatShortMoney(r.prev)], ['3 tháng gần nhất', r => formatShortMoney(r.cur)], ['Chênh lệch', r => delta(r.delta)], ['Trạng thái', r => r.status]],
  debt: [['Nợ quá hạn', r => <strong className="text-red-600">{formatShortMoney(r.overdue)}</strong>], ['Doanh thu 3 tháng', r => formatShortMoney(r.cur)], ['Trạng thái đặt hàng', r => r.status]],
  phone: [['Doanh thu 3 tháng', r => formatShortMoney(r.cur)], ['Trạng thái', r => r.status]],
};

function Rows({ item }) {
  if (item.columns === 'sku') {
    return (
      <div className="table-container"><table className="table">
        <thead><tr><th>SKU</th><th>Chuỗi</th><th className="text-right">Đang bán</th><th className="text-right">Còn thiếu</th><th className="text-right">Ước tính thêm/quý</th></tr></thead>
        <tbody>{item.rows.map(r => <tr key={r.chain + r.sku}><td><span className="font-medium">{r.sku}</span> <span className="text-xs text-gray-400">{r.name}</span></td><td>{r.chain}</td><td className="text-right">{r.active}/{r.total}</td><td className="text-right">{r.total - r.active}</td><td className="text-right font-medium">{formatShortMoney(r.value)}</td></tr>)}</tbody>
      </table></div>
    );
  }
  const cols = STORE_COLS[item.columns] || STORE_COLS.delta;
  return (
    <div className="table-container" style={{ maxHeight: 380, overflowY: 'auto' }}><table className="table">
      <thead><tr><th>Điểm bán</th><th>Hạng</th><th>Sale</th>{cols.map(([h]) => <th key={h} className="text-right">{h}</th>)}</tr></thead>
      <tbody>{item.rows.map(r => (
        <tr key={r.store_code}>
          <td><div className="font-medium">{r.store_name}</div><div className="text-xs text-gray-400">{r.store_code} · {r.chain}</div></td>
          <td><span className={CLS_BADGE[r.cls]}>{r.cls}</span></td>
          <td>{r.rep_name || <span className="text-red-500">Chưa gán</span>}</td>
          {cols.map(([h, f]) => <td key={h} className="text-right whitespace-nowrap">{f(r)}</td>)}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

function InsightCard({ item, index, canManage }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const opp = item.type === 'opportunity';
  const assign = async () => {
    if (!window.confirm(`Tạo việc chăm sóc cho ${item.rows.length} điểm bán và giao cho sale phụ trách từng điểm?`)) return;
    setBusy(true);
    try {
      const r = await biApi.createCareTasks(item.rows.map(x => x.store_code), item.care_reason);
      toast.success(`Đã giao ${r.created} việc${r.already_open ? `, bỏ qua ${r.already_open} điểm đang có việc mở` : ''}${r.no_owner ? `, ${r.no_owner} điểm chưa có sale` : ''}`);
      ['bi-tasks', 'bi-tasks-summary'].forEach(k => qc.invalidateQueries({ queryKey: [k] }));
    } catch (x) { toast.error(x.message || 'Không tạo được việc'); } finally { setBusy(false); }
  };
  return (
    <div className="card p-4">
      <div className="flex gap-3">
        <div className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold ${opp ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>{index}</div>
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-gray-900">{item.title}</div>
          <ul className="mt-1.5 space-y-1 text-sm text-gray-600">{item.causes.map((c, i) => <li key={i}>{c}</li>)}</ul>
          <p className="mt-2 text-sm"><strong>Nên làm:</strong> {item.action}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button className="btn-secondary btn-sm" onClick={() => setOpen(!open)}>{open ? 'Ẩn danh sách' : `Xem ${item.rows.length} ${item.columns === 'sku' ? 'SKU' : 'điểm bán'}`}</button>
            {item.link && <Link to={item.link} className="btn-primary btn-sm">{item.link === '/reminders' ? 'Mở danh sách gọi' : 'Gán sale'}</Link>}
            {item.care && canManage && <button className="btn-primary btn-sm" disabled={busy} onClick={assign}>{busy ? 'Đang giao...' : 'Giao việc cho sale'}</button>}
            <span className="text-xs text-gray-400">{item.formula}</span>
          </div>
          {open && <div className="mt-3"><Rows item={item} /></div>}
        </div>
      </div>
    </div>
  );
}

function Kpi({ d }) {
  const [open, setOpen] = useState(null);
  if (!d.kpi.length) return null;
  const tone = (p) => p == null ? '' : p >= 100 ? 'text-green-600' : p >= 90 ? 'text-amber-600' : 'text-red-600';
  return (
    <div className="card p-4">
      <div className="font-semibold">Dự báo chỉ tiêu tháng {Number(d.kpi_month.slice(5))}</div>
      <p className="text-xs text-gray-500 mt-0.5 mb-3">
        {d.pace ? <>Số liệu đến ngày {d.kpi_day}/{d.kpi_days}. {d.pace.months > 0 && <>Theo {d.pace.months} tháng gần nhất, đến ngày này thường đạt khoảng {d.pace.pct}% doanh thu cả tháng. Khoảng trong ngoặc là mức thấp và cao nhất từng xảy ra.</>}</> : 'Chưa đủ dữ liệu để dự báo. Hãy đồng bộ lại từ BI, hoặc chờ qua vài ngày đầu tháng.'}
      </p>
      <div className="table-container"><table className="table">
        <thead><tr><th>Sale</th><th className="text-right">Đã đạt</th><th className="text-right">Chỉ tiêu</th><th className="text-right">% hiện tại</th><th className="text-right">Dự báo cuối tháng</th><th className="text-right">% dự báo</th><th className="text-right">Còn thiếu</th><th className="text-right" title="Tổng giá trị đơn trung bình của các điểm đang đến hạn/trễ đơn">Đơn đang chờ nhắc</th></tr></thead>
        <tbody>{d.kpi.map(k => { const key = k.rep || '-'; return (
          <Fragment key={key}>
            <tr className="cursor-pointer hover:bg-gray-50" onClick={() => setOpen(open === key ? null : key)}>
              <td className="font-medium">{open === key ? '▾' : '▸'} {k.rep_name}</td>
              <td className="text-right whitespace-nowrap">{formatShortMoney(k.revenue)}</td>
              <td className="text-right whitespace-nowrap">{k.target ? formatShortMoney(k.target) : '—'}</td>
              <td className="text-right">{k.pct != null ? `${k.pct}%` : '—'}</td>
              <td className="text-right whitespace-nowrap">{k.forecast ? <>{formatShortMoney(k.forecast)} <span className="text-xs text-gray-400">({formatShortMoney(k.forecast_low)}–{formatShortMoney(k.forecast_high)})</span></> : '—'}</td>
              <td className={`text-right font-semibold ${tone(k.forecast_pct)}`}>{k.forecast_pct != null ? `${k.forecast_pct}%` : '—'}</td>
              <td className="text-right whitespace-nowrap">{k.gap ? formatShortMoney(k.gap) : k.gap === 0 ? 'Đã đủ' : '—'}</td>
              <td className="text-right whitespace-nowrap">{formatShortMoney(k.recoverable)}</td>
            </tr>
            {open === key && <tr><td colSpan={8} className="bg-gray-50 text-sm">
              {k.short_stores.length ? <><strong>Điểm bán còn thiếu nhiều nhất so với chỉ tiêu:</strong> {k.short_stores.map(s => `${s.store_name} (thiếu ${formatShortMoney(s.gap)}, ${s.status.toLowerCase()})`).join('; ')}</> : 'Không có chỉ tiêu theo điểm bán, hoặc các điểm đều đã đạt.'}
            </td></tr>}
          </Fragment>
        ); })}</tbody>
      </table></div>
    </div>
  );
}

export default function Insights() {
  const { canManage } = useAuth();
  const [rep, setRep] = useState('');
  const { data: d, isLoading, error } = useQuery({ queryKey: ['bi-insights', rep], queryFn: () => biApi.insights(rep || undefined) });
  const { data: all } = useQuery({ queryKey: ['bi-insights', ''], queryFn: () => biApi.insights(), enabled: canManage });

  return (
    <div className="space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title">💡 Nhận định</h1>
          {d?.as_of && <p className="text-xs text-gray-500 mt-1">Số liệu BI đến ngày {formatDate(d.as_of)}. So sánh {d.periods} (chỉ dùng tháng đã đủ ngày).</p>}
        </div>
        {canManage && <select className="input w-auto" value={rep} onChange={e => setRep(e.target.value)}>
          <option value="">Tất cả sale</option>{(all?.reps || []).map(r => <option key={r.code} value={r.code}>{r.name}</option>)}
        </select>}
      </div>

      {isLoading ? <p className="text-sm text-gray-400">Đang phân tích...</p>
        : error ? <div className="card p-6 text-sm text-red-600">Không tải được nhận định: {error.message}</div>
        : d.unlinked ? <div className="card p-6 text-sm text-gray-600">Tài khoản của bạn chưa liên kết với sale trong BI. Nhờ Admin gắn ở trang KPI Sale.</div>
        : d.empty ? <div className="card p-6 text-sm text-gray-600">Chưa có dữ liệu BI. Admin vào trang Nhịp đặt đơn và bấm "Đồng bộ từ BI".</div>
        : (
          <>
            {d.stale_days > 4 && <div className="card border-amber-300 bg-amber-50 text-sm text-amber-800">Dữ liệu BI đã cũ {d.stale_days} ngày. Hãy đồng bộ lại trước khi ra quyết định.</div>}
            <div className="card p-4">
              <div className="space-y-1 text-gray-800">{d.headline.map((h, i) => <p key={i} className={i === 0 ? 'text-lg font-semibold' : 'text-sm'}>{h}</p>)}</div>
              <div className="mt-3 text-xs text-gray-500">
                {d.classes.map(c => <span key={c.cls} className="mr-4">Hạng {c.cls}: {c.stores} điểm bán, {formatShortMoney(c.revenue_12m)}/năm</span>)}
              </div>
            </div>
            {d.blockers.map(b => (
              <div key={b.id} className="card border-amber-300 bg-amber-50 flex items-center justify-between gap-3 flex-wrap text-sm text-amber-900">
                <span>{b.title}. Nhập số cho nhóm này trước.</span><Link to="/order-rhythm" className="btn-secondary btn-sm">Nhập SĐT</Link>
              </div>
            ))}
            {d.insights.length === 0 && <div className="card p-6 text-sm text-gray-500">Không có vấn đề nào đủ lớn để nêu.</div>}
            {d.insights.map((it, i) => <InsightCard key={it.id} item={it} index={i + 1} canManage={canManage} />)}
            <Kpi d={d} />
          </>
        )}
    </div>
  );
}
