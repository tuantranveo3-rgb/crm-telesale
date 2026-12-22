import { Fragment, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import { formatShortMoney } from '../utils/constants';

const monthLabel = (m) => { const [y, mm] = m.split('-'); return `T${Number(mm)}/${y}`; };

function Spark({ series, current }) {
  const max = Math.max(...series.map(s => s.v), 1);
  return (
    <div className="flex items-end gap-px h-6" title={series.map(s => `${monthLabel(s.m)}: ${formatShortMoney(s.v)}`).join('\n')}>
      {series.map(s => <div key={s.m} className={`w-1.5 rounded-sm ${s.m === current ? 'bg-amber-400' : 'bg-primary-400'}`} style={{ height: `${Math.max(8, (s.v / max) * 100)}%` }} />)}
    </div>
  );
}

function Progress({ pct }) {
  if (pct === null || pct === undefined) return <span className="text-gray-300">—</span>;
  const color = pct >= 100 ? 'bg-green-500' : pct >= 70 ? 'bg-yellow-400' : 'bg-red-400';
  return (
    <div className="min-w-[110px]">
      <div className="text-sm font-semibold">{pct}%</div>
      <div className="h-1.5 bg-gray-100 rounded"><div className={`h-1.5 rounded ${color}`} style={{ width: `${Math.min(100, pct)}%` }} /></div>
    </div>
  );
}

function Trend({ cur, prev }) {
  if (!prev) return <span className="text-gray-300">—</span>;
  const pct = Math.round((cur - prev) / prev * 1000) / 10;
  return <span className={`text-xs font-medium ${pct >= 0 ? 'text-green-600' : 'text-red-600'}`}>{pct >= 0 ? '▲' : '▼'} {Math.abs(pct)}%</span>;
}

function RepStores({ rep, month }) {
  const { data, isLoading } = useQuery({ queryKey: ['bi-sale-stores', rep, month], queryFn: () => biApi.salesStores(rep || '', month) });
  if (isLoading) return <p className="text-xs text-gray-400 p-3">Đang tải...</p>;
  const rows = data?.data || [];
  if (!rows.length) return <p className="text-xs text-gray-400 p-3">Không có điểm bán</p>;
  return (
    <div className="table-container" style={{ maxHeight: 320, overflowY: 'auto' }}>
      <table className="table">
        <thead><tr><th>Điểm bán</th><th>Chuỗi</th><th className="text-right">DT {monthLabel(month)}</th><th className="text-right">DT 3 tháng</th><th className="text-right">DT 12 tháng</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.store_code}>
              <td><div className="font-medium">{r.store_name}</div><div className="text-xs font-mono text-gray-400">{r.store_code}</div></td>
              <td><span className="badge-teal">{r.chain}</span></td>
              <td className="text-right whitespace-nowrap">{r.rev_month ? formatShortMoney(r.rev_month) : <span className="text-gray-300">—</span>}</td>
              <td className="text-right whitespace-nowrap">{formatShortMoney(r.rev_3m)}</td>
              <td className="text-right whitespace-nowrap">{formatShortMoney(r.rev_12m)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function SaleKpi() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const [month, setMonth] = useState(null);
  const [open, setOpen] = useState(null);
  const [showLink, setShowLink] = useState(false);
  const { data, isLoading } = useQuery({ queryKey: ['bi-sales-kpi', month], queryFn: () => biApi.salesKpi(month) });

  const cur = data?.month;
  const rows = data?.data || [];
  const refTargets = rows.filter(r => r.target_source === 'carry');

  const link = async (userId, rep) => {
    try { await biApi.setUserRep(userId, rep || null); toast.success('Đã lưu'); qc.invalidateQueries({ queryKey: ['bi-sales-kpi'] }); }
    catch (e) { toast.error(e.message || 'Không lưu được'); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-xl font-bold">🎯 KPI Sale — doanh thu MT</h1>
          <p className="text-xs text-gray-500 mt-1">
            Doanh thu từ BI mảng sale, tính cho <strong>sale phụ trách điểm bán</strong>: lấy từ bảng chỉ tiêu theo điểm bán và DMS của BI, Admin/Manager có thể gán lại tay ở trang Nhịp đặt đơn. Toàn bộ doanh thu của điểm bán được ghi cho sale phụ trách điểm đó.
          </p>
        </div>
        {data && (
          <select className="input w-auto" value={cur} onChange={e => { setMonth(e.target.value); setOpen(null); }}>
            {[...data.months].reverse().map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        )}
      </div>

      {isLoading ? <p className="text-gray-400 text-sm">Đang tải...</p> : !rows.length ? (
        <div className="card p-8 text-center text-gray-400 text-sm">Chưa có dữ liệu. Admin vào "Nhịp đặt đơn" bấm "Đồng bộ từ BI" trước.</div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="card p-3"><div className="text-xs text-gray-500">Doanh thu {monthLabel(cur)}</div><div className="text-xl font-semibold">{formatShortMoney(data.total.revenue_month)}</div></div>
            <div className="card p-3"><div className="text-xs text-gray-500">Chỉ tiêu {data.total.target ? '' : '(chưa có)'}</div><div className="text-xl font-semibold">{data.total.target ? formatShortMoney(data.total.target) : '—'}</div></div>
            <div className="card p-3"><div className="text-xs text-gray-500">Đạt</div><div className="text-xl font-semibold">{data.total.target ? `${Math.round(rows.filter(r => r.target).reduce((s, r) => s + r.revenue_month, 0) / data.total.target * 1000) / 10}%` : '—'}</div></div>
            <div className="card p-3"><div className="text-xs text-gray-500">Số sale</div><div className="text-xl font-semibold">{rows.filter(r => r.rep).length}</div></div>
          </div>

          {refTargets.length > 0 && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              Bảng chỉ tiêu trong BI mới có đến {monthLabel(refTargets[0].target_month)}. Với các tháng sau, cột chỉ tiêu đang <strong>tham chiếu chỉ tiêu {monthLabel(refTargets[0].target_month)}</strong> (có dấu *) — cần BI cập nhật chỉ tiêu mới để % đạt chính xác.
              {cur === data.months[data.months.length - 1] && ' Tháng hiện tại chưa kết thúc nên doanh thu còn thấp hơn thực tế cả tháng.'}
            </p>
          )}

          <div className="card overflow-hidden">
            <div className="table-container">
              <table className="table">
                <thead><tr>
                  <th>Sale (BI)</th><th>Tài khoản CRM</th><th className="text-right">Điểm bán</th>
                  <th className="text-right">DT {monthLabel(cur)}</th><th className="text-right">Chỉ tiêu</th><th>Đạt</th>
                  <th title="3 tháng gần nhất so với 3 tháng trước đó">Xu hướng 3T</th><th>12 tháng</th><th className="text-right">DT 12T</th>
                </tr></thead>
                <tbody>
                  {rows.map(r => {
                    const key = r.rep || '__none';
                    return (
                      <Fragment key={key}>
                        <tr className="cursor-pointer hover:bg-gray-50" onClick={() => setOpen(open === key ? null : key)}>
                          <td className="font-medium">{open === key ? '▾' : '▸'} {r.rep ? <>{r.rep_name} <span className="text-xs text-gray-400 font-mono">{r.rep}</span></> : <span className="text-gray-400">(Chưa gán sale)</span>}</td>
                          <td>{r.crm_user ? <span title={r.crm_user.linked_by === 'manual' ? 'Gắn tay' : 'Tự khớp theo tên'}>{r.crm_user.full_name}</span> : <span className="text-gray-300">—</span>}</td>
                          <td className="text-right">{r.stores}</td>
                          <td className="text-right whitespace-nowrap font-medium">{formatShortMoney(r.revenue_month)}</td>
                          <td className="text-right whitespace-nowrap">
                            {r.target ? <span title={r.target_source === 'carry' ? `Tham chiếu chỉ tiêu ${monthLabel(r.target_month)}` : undefined}>{formatShortMoney(r.target)}{r.target_source === 'carry' && '*'}</span> : <span className="text-gray-300">—</span>}
                          </td>
                          <td><Progress pct={r.pct} /></td>
                          <td><Trend cur={r.revenue_3m} prev={r.revenue_prev_3m} /></td>
                          <td><Spark series={r.series} current={cur} /></td>
                          <td className="text-right whitespace-nowrap">{formatShortMoney(r.revenue_12m)}</td>
                        </tr>
                        {open === key && <tr><td colSpan={9} className="bg-gray-50 p-3"><RepStores rep={r.rep} month={cur} /></td></tr>}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {isAdmin && data.users && (
            <div className="card p-4">
              <button className="text-sm font-medium text-primary-600" onClick={() => setShowLink(!showLink)}>{showLink ? '▾' : '▸'} Gắn tài khoản CRM với sale trong BI</button>
              {showLink && (
                <div className="mt-3 space-y-2">
                  <p className="text-xs text-gray-500">Mặc định CRM tự khớp theo họ tên. Nếu tên CRM khác tên trong BI, chọn tay ở đây để Sale/Telesale đăng nhập thấy đúng doanh thu của mình.</p>
                  {data.users.filter(u => ['Sale', 'Telesale', 'Manager'].includes(u.role)).map(u => {
                    const auto = rows.find(r => r.crm_user?.user_id === u.user_id && r.crm_user.linked_by === 'auto');
                    return (
                      <div key={u.user_id} className="flex items-center gap-3 text-sm">
                        <span className="w-48">{u.full_name} <span className="text-xs text-gray-400">({u.role})</span></span>
                        <select className="input w-auto" value={u.bi_rep || ''} onChange={e => link(u.user_id, e.target.value)}>
                          <option value="">{auto ? `Tự khớp: ${auto.rep_name}` : 'Tự khớp theo tên (chưa khớp)'}</option>
                          {(data.reps || []).map(r => <option key={r.code} value={r.code}>{r.name} ({r.code})</option>)}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
