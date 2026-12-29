import { CoverageText } from './StoreOrders';
import { CareText } from './StoreCare';
import { BI_STATUS_COLORS, formatDate, formatShortMoney } from '../utils/constants';

// Biểu đồ cột mini 12 tháng doanh thu của điểm bán
function Spark({ monthly }) {
  if (!monthly?.length) return <span className="text-gray-300">—</span>;
  const max = Math.max(...monthly.map(m => m.v), 1);
  return (
    <div className="flex items-end gap-px h-6" title={monthly.map(m => `${m.m}: ${formatShortMoney(m.v)}`).join('\n')}>
      {monthly.map(m => (
        <div key={m.m} className="w-1.5 bg-primary-400 rounded-sm" style={{ height: `${Math.max(8, (m.v / max) * 100)}%` }} />
      ))}
    </div>
  );
}

function Trend({ pct }) {
  if (pct === null || pct === undefined) return <span className="text-gray-300">—</span>;
  const up = pct >= 0;
  return <span className={`text-xs font-medium ${up ? 'text-green-600' : 'text-red-600'}`}>{up ? '▲' : '▼'} {Math.abs(pct)}%</span>;
}

// Giao hàng 90 ngày của điểm bán: "x/y trễ" (y = vận đơn đã có kết quả)
function Delivery({ d, onClick }) {
  if (!d) return <span className="text-gray-300" title="Chưa có vận đơn khớp với điểm bán này">—</span>;
  const resolved = d.shipments - d.pending;
  const late = d.late_carrier + d.late_internal;
  const cls = d.late_rate === null ? 'badge-gray' : d.late_rate >= 25 ? 'badge-red' : d.late_rate >= 10 ? 'badge-yellow' : 'badge-green';
  const tip = `${d.shipments} vận đơn: ${d.on_time} đúng hạn, ${d.late_carrier} NT giao trễ, ${d.late_internal} chọn DV chưa phù hợp, ${d.pending} chưa có kết quả`;
  const body = <span className={cls} title={tip}>{resolved > 0 ? `${late}/${resolved} trễ` : `${d.shipments} chưa có KQ`}</span>;
  return onClick ? <button type="button" onClick={onClick} className="hover:opacity-80">{body}</button> : body;
}

// Số SKU đang bán / SKU chậm (90 ngày chưa mua lại)
function SkuCell({ k, onClick }) {
  if (!k) return <span className="text-gray-300">—</span>;
  const body = (
    <span className="text-xs whitespace-nowrap" title="SKU đang bán (có mua trong 90 ngày) / SKU chậm (đã từng mua nhưng quá 90 ngày chưa mua lại)">
      <strong className="text-sm">{k.active}</strong> bán{k.slow > 0 && <span className="text-red-600"> · {k.slow} chậm</span>}
    </span>
  );
  return onClick ? <button type="button" onClick={onClick} className="hover:opacity-80 text-left">{body}</button> : body;
}

const SOURCE_LABEL = { manual: 'Gán tay', kpi: 'Theo bảng chỉ tiêu (BI)', dms: 'Theo DMS (BI)', sales: 'Suy ra từ doanh thu' };

function OwnerCell({ s, reps, onAssign }) {
  if (onAssign && reps) {
    return (
      <select className="input py-1 text-xs w-36" value={s.owner_rep || ''} onChange={e => onAssign(s, e.target.value)} title={SOURCE_LABEL[s.owner_source] || 'Chưa gán'}>
        <option value="">{s.owner_rep ? '↺ Về dữ liệu BI' : '(Chưa gán)'}</option>
        {reps.map(r => <option key={r.code} value={r.code}>{r.name}</option>)}
      </select>
    );
  }
  if (!s.owner_rep) return <span className="text-gray-300">—</span>;
  return <span className="text-xs" title={SOURCE_LABEL[s.owner_source] || ''}>{s.rep_name || s.owner_rep}{s.owner_source === 'manual' && ' ✎'}</span>;
}

function Debt({ d }) {
  if (!d || !d.total) return <span className="text-gray-300">—</span>;
  return <span className={d.overdue > 0 ? 'text-xs font-medium text-red-600' : 'text-xs'} title={`Dư nợ ${formatShortMoney(d.total)}, quá hạn ${formatShortMoney(d.overdue)}`}>{formatShortMoney(d.overdue > 0 ? d.overdue : d.total)}{d.overdue > 0 && ' QH'}</span>;
}

export default function BiStoreTable({ stores, showChain = true, onPickStore, onPickSku, reps, onAssign, onContacts, onHistory, onClose }) {
  if (!stores?.length) return <p className="text-gray-400 text-sm text-center py-8">Không có điểm bán nào</p>;
  return (
    <div className="table-container">
      <table className="table">
        <thead>
          <tr>
            <th>Điểm bán</th>
            {showChain && <th>Chuỗi</th>}
            <th>Chu kỳ</th>
            <th>Đơn cuối</th>
            <th>Dự kiến đặt tiếp</th>
            <th>Trạng thái</th>
            <th>Sale phụ trách</th>
            <th title="Số người liên hệ (SĐT) đã gắn với điểm bán">SĐT</th>
            <th title="Công nợ quá hạn (hoặc tổng dư nợ nếu chưa quá hạn)">Công nợ</th>
            <th title="Doanh thu 3 tháng gần nhất so với 3 tháng trước đó">Xu hướng 3T</th>
            <th title="Số vận đơn giao trễ / đã có kết quả trong 90 ngày gần nhất của dữ liệu vận đơn">Giao hàng</th>
            <th>SKU</th>
            <th>12 tháng</th>
            <th className="text-right">Doanh thu 12T</th>
          </tr>
        </thead>
        <tbody>
          {stores.map(s => (
            <tr key={s.store_code}>
              <td>
                <div className="font-medium">{s.store_name}</div>
                <div className="text-xs font-mono text-gray-400">{s.store_code}</div>
                {onHistory && s.can_open && <button type="button" className="text-xs text-primary-700 hover:underline whitespace-nowrap" onClick={() => onHistory(s)}>{s.last_note ? `Ghi chú (${s.last_note.n}), đơn cũ, hình` : 'Ghi chú, đơn cũ, hình'}</button>}
                {onHistory && <CareText c={s.care} />}
                {s.last_note && onHistory && <div className="text-xs text-gray-600 max-w-[220px] truncate" title={s.last_note.note}>{s.last_note.note}</div>}
              </td>
              {showChain && <td><span className="badge-teal">{s.chain}</span></td>}
              <td className="whitespace-nowrap">{s.cycle_days ? `~${Math.round(s.cycle_days)} ngày` : <span className="text-gray-300">—</span>}</td>
              <td className="whitespace-nowrap">
                {formatDate(s.last_order)}
                {s.days_since !== null && <div className="text-xs text-gray-400">{s.days_since} ngày trước</div>}
              </td>
              <td className="whitespace-nowrap">
                {s.expected_next ? formatDate(s.expected_next) : <span className="text-gray-300">—</span>}
                {s.days_overdue > 0 && <div className="text-xs text-red-600">trễ {s.days_overdue} ngày</div>}
              </td>
              <td><span className={BI_STATUS_COLORS[s.status] || 'badge-gray'}>{s.status}</span>
                {s.closure && <div className="text-xs text-gray-600 max-w-[160px]" title={s.closure.note || ''}>{s.closure.status === 'cho_duyet' ? 'Chờ duyệt ngừng: ' : ''}{s.closure.reason_label}{s.closure.reopen_date ? `, dự kiến mở ${formatDate(s.closure.reopen_date)}` : ''}</div>}
                {onClose && s.can_open && !s.closure && <button type="button" className="block text-xs text-primary-700 hover:underline whitespace-nowrap" onClick={() => onClose(s)}>Đánh dấu ngừng</button>}
              </td>
              <td><OwnerCell s={s} reps={reps} onAssign={onAssign} /></td>
              <td>
                <button type="button" onClick={onContacts ? () => onContacts(s) : undefined} className={`text-xs ${s.contacts ? 'text-primary-600' : 'text-red-500'}`}>
                  {s.contacts ? `☎ ${s.contacts}` : '＋ thêm'}
                </button>
              </td>
              <td><Debt d={s.debt} /></td>
              <td><Trend pct={s.trend_pct} /></td>
              <td><Delivery d={s.delivery} onClick={onPickStore && s.delivery ? () => onPickStore(s) : undefined} /></td>
              <td><SkuCell k={s.sku} onClick={onPickSku && s.sku ? () => onPickSku(s) : undefined} />{s.coverage && s.coverage.system !== null && <div className="text-xs whitespace-nowrap mt-0.5" title="SKU đang bán / tổng SKU của hệ thống"><CoverageText c={s.coverage} /></div>}</td>
              <td><Spark monthly={s.monthly} /></td>
              <td className="text-right whitespace-nowrap">{formatShortMoney(s.revenue_12m)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
