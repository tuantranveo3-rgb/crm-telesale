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

export default function BiStoreTable({ stores, showChain = true, onPickStore, onPickSku }) {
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
              <td><span className={BI_STATUS_COLORS[s.status] || 'badge-gray'}>{s.status}</span></td>
              <td><Trend pct={s.trend_pct} /></td>
              <td><Delivery d={s.delivery} onClick={onPickStore && s.delivery ? () => onPickStore(s) : undefined} /></td>
              <td><SkuCell k={s.sku} onClick={onPickSku && s.sku ? () => onPickSku(s) : undefined} /></td>
              <td><Spark monthly={s.monthly} /></td>
              <td className="text-right whitespace-nowrap">{formatShortMoney(s.revenue_12m)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
