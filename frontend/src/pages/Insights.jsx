import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import StoreFilters from '../components/StoreFilters';
import { formatDate, formatShortMoney } from '../utils/constants';

const CLS_BADGE = { A: 'badge-red', B: 'badge-yellow', C: 'badge-gray' };
const delta = (v) => <span className={v < 0 ? 'text-red-600' : 'text-green-600'}>{v < 0 ? '−' : '+'}{formatShortMoney(Math.abs(v))}</span>;

const LINK_LABEL = { '/reminders': 'Mở danh sách gọi', '/order-rhythm': 'Gán sale', '/sku-ops': 'Mở SKU cần chào' };
const OUTLOOK = { dat: ['Đã đạt', 'badge-green'], chac: ['Khả năng cao đạt', 'badge-green'], theo_doi: ['Chưa chắc', 'badge-yellow'], kho: ['Khó đạt', 'badge-red'] };

const STORE_COLS = {
  risk: [['Tiền hàng chưa về', r => <strong>{formatShortMoney(r.at_risk)}</strong>], ['Chưa đặt', r => `${r.days_since} ngày`], ['Nhịp đặt', r => r.cycle_days ? `~${Math.round(r.cycle_days)} ngày` : '—'], ['Nợ quá hạn', r => r.overdue > 0 ? <span className="text-red-600">{formatShortMoney(r.overdue)}</span> : '—']],
  delta: [['3 tháng trước', r => formatShortMoney(r.prev)], ['3 tháng gần nhất', r => formatShortMoney(r.cur)], ['Chênh lệch', r => delta(r.delta)], ['Trạng thái', r => r.status]],
  debt: [['Nợ quá hạn', r => <strong className="text-red-600">{formatShortMoney(r.overdue)}</strong>], ['Doanh thu 3 tháng', r => formatShortMoney(r.cur)], ['Trạng thái đặt hàng', r => r.status]],
  care: [['Doanh thu 3 tháng', r => <strong>{formatShortMoney(r.cur)}</strong>], ['Ghé gần nhất', r => (r.last_visit ? formatDate(r.last_visit) : 'Chưa ghi nhận')], ['Gọi gần nhất', r => (r.last_call ? formatDate(r.last_call) : 'Chưa ghi nhận')], ['Trạng thái', r => r.status]],
  care_delta: [['3 tháng trước', r => formatShortMoney(r.prev)], ['3 tháng gần nhất', r => formatShortMoney(r.cur)], ['Chênh lệch', r => delta(r.delta)], ['Số lần ghé', r => r.visits], ['Ghé gần nhất', r => (r.last_visit ? formatDate(r.last_visit) : '—')]],
  phone: [['Doanh thu 3 tháng', r => formatShortMoney(r.cur)], ['Trạng thái', r => r.status]],
};

function Rows({ item }) {
  if (item.columns === 'sku_store') {
    return (
      <div className="table-container" style={{ maxHeight: 380, overflowY: 'auto' }}><table className="table">
        <thead><tr><th>SKU</th><th>Điểm bán</th><th>Sale</th><th>Tình trạng</th><th className="text-right">Giá trị/quý</th></tr></thead>
        <tbody>{item.rows.map(r => <tr key={r.store_code + r.sku}><td><span className="font-medium">{r.sku}</span><div className="text-xs text-gray-400">{r.name}</div></td><td>{r.store_name}<div className="text-xs text-gray-400">{r.chain}</div></td><td>{r.rep_name || <span className="text-red-500">Chưa gán</span>}</td>
          <td className="text-sm">{r.skipped ? `Bỏ qua ${r.skipped} đơn, mua lần cuối ${formatDate(r.last_date)}` : `${r.selling}/${r.total} điểm cùng chuỗi đang bán`}</td><td className="text-right font-medium">{formatShortMoney(r.value)}</td></tr>)}</tbody>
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
            {item.rows.length > 0 && <button className="btn-secondary btn-sm" onClick={() => setOpen(!open)}>{open ? 'Ẩn danh sách' : `Xem ${item.rows.length} ${item.columns === 'sku_store' ? 'SKU' : 'điểm bán'}`}</button>}
            {item.link && <Link to={item.link} className="btn-primary btn-sm">{LINK_LABEL[item.link] || 'Mở'}</Link>}
            {item.care && canManage && <button className="btn-primary btn-sm" disabled={busy} onClick={assign}>{busy ? 'Đang giao...' : 'Giao việc cho sale'}</button>}
            <span className="text-xs text-gray-400">{item.formula}</span>
          </div>
          {open && <div className="mt-3"><Rows item={item} /></div>}
        </div>
      </div>
    </div>
  );
}

function KpiRow({ k, onClick, mark, bold }) {
  const o = OUTLOOK[k.outlook];
  return (
    <tr className={onClick ? 'cursor-pointer hover:bg-gray-50' : 'bg-gray-50'} onClick={onClick}>
      <td className={bold ? 'font-semibold' : 'font-medium'}>{mark} {k.rep_name}</td>
      <td className="text-right whitespace-nowrap">{formatShortMoney(k.revenue)}</td>
      <td className="text-right whitespace-nowrap">{k.target ? formatShortMoney(k.target) : '—'}</td>
      <td className="text-right whitespace-nowrap">{k.forecast != null ? <><strong>{formatShortMoney(k.forecast)}</strong><div className="text-xs text-gray-400">{formatShortMoney(k.forecast_low)} – {formatShortMoney(k.forecast_high)}</div></> : '—'}</td>
      <td>{o ? <span className={o[1]}>{o[0]}</span> : '—'}</td>
      <td className="text-right whitespace-nowrap">{k.due_count != null ? <>{k.due_count} điểm<div className="text-xs text-gray-400">~{formatShortMoney(k.due_value)}</div></> : ''}</td>
    </tr>
  );
}

function Kpi({ d }) {
  const [open, setOpen] = useState(null);
  if (!d.kpi.length) return null;
  const has = d.kpi.some(k => k.forecast != null);
  return (
    <div className="card p-4">
      <div className="font-semibold">Ước tính cuối tháng {Number(d.kpi_month.slice(5))}</div>
      <p className="text-xs text-gray-500 mt-0.5 mb-3">
        {has ? <>Số liệu đến ngày {d.kpi_day}/{d.kpi_days}. Ước tính = đã đạt + doanh thu thường có thêm từ ngày này tới cuối tháng (trung bình 6 tháng). Dòng nhỏ là mức thấp và cao nhất nếu tháng này giống một trong 6 tháng đó; thử trên năm qua, kết quả thật nằm trong khoảng này khoảng 72% số lần.</>
          : 'Chưa đủ dữ liệu để ước tính. Hãy bấm "Đồng bộ từ BI" ở trang Nhịp đặt đơn.'}
      </p>
      <div className="table-container"><table className="table">
        <thead><tr><th>Sale</th><th className="text-right">Đã đạt</th><th className="text-right">Chỉ tiêu</th><th className="text-right">Ước cả tháng</th><th>Khả năng</th><th className="text-right" title="Điểm bán tới nhịp đặt trước cuối tháng và tổng đơn trung bình của họ">Còn có thể đặt</th></tr></thead>
        <tbody>
          {d.kpi_total && <KpiRow k={{ ...d.kpi_total, rep_name: 'Toàn mảng MT' }} bold />}
          {d.kpi.map(k => { const key = k.rep || '-', on = open === key; return (
            <Fragment key={key}>
              <KpiRow k={k} mark={on ? '▾' : '▸'} onClick={() => setOpen(on ? null : key)} />
              {on && <tr><td colSpan={6} className="bg-gray-50 text-sm space-y-1">
                {k.due_stores.length > 0 && <div><strong>Gọi để lấy đơn trong tháng:</strong> {k.due_stores.map(s => `${s.store_name} (~${formatShortMoney(s.value)}, ${s.status === 'Đúng nhịp' ? `dự kiến ${formatDate(s.next)}` : s.status.toLowerCase()})`).join('; ')}</div>}
                <div>{k.short_stores.length ? <><strong>Còn thiếu nhiều nhất so với chỉ tiêu điểm bán:</strong> {k.short_stores.map(s => `${s.store_name} (thiếu ${formatShortMoney(s.gap)})`).join('; ')}</> : 'Không có chỉ tiêu theo điểm bán, hoặc các điểm đều đã đạt.'}</div>
              </td></tr>}
            </Fragment>
          ); })}
        </tbody>
      </table></div>
    </div>
  );
}

export default function Insights() {
  const { canManage } = useAuth();
  const [f, setF] = useState({ rep: '', chain: '' });
  const { data: d, isLoading, error } = useQuery({ queryKey: ['bi-insights', f], queryFn: () => biApi.insights({ rep: f.rep || undefined, chain: f.chain || undefined }) });

  return (
    <div className="space-y-4">
      <div className="page-header flex-wrap gap-2">
        <div>
          <h1 className="page-title">💡 Nhận định</h1>
          {d?.as_of && <p className="text-xs text-gray-500 mt-1">Số liệu BI đến ngày {formatDate(d.as_of)}. So sánh {d.periods} (chỉ dùng tháng đã đủ ngày).</p>}
        </div>
        <div className="flex flex-wrap gap-2"><StoreFilters value={f} onChange={setF} /></div>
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
            {f.chain ? <p className="text-xs text-gray-500">Ước tính cuối tháng tính theo sale nên không hiện khi đang lọc một hệ thống. Chỉ tiêu theo hệ thống xem ở Báo cáo BI, mục Chỉ tiêu.</p> : <Kpi d={d} />}
            {d.insights.length === 0 && <div className="card p-6 text-sm text-gray-500">Không có vấn đề nào đủ lớn để nêu.</div>}
            {d.insights.map((it, i) => <InsightCard key={it.id} item={it} index={i + 1} canManage={canManage} />)}
          </>
        )}
    </div>
  );
}
