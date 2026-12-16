import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { biApi } from '../api';
import { SKU_FLAGS, formatShortMoney, formatDate } from '../utils/constants';

const fmt = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('vi-VN'));

function Card({ label, value, sub, tone }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-3 py-2">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`text-lg font-semibold ${tone || 'text-gray-800'}`}>{value}</div>
      {sub && <div className="text-xs text-gray-400">{sub}</div>}
    </div>
  );
}

/** SKU của một điểm bán: đang bán / chậm / giảm + SKU chuỗi bán mà điểm này chưa mua. */
export function StoreSkuPanel({ store, onClose }) {
  const [filter, setFilter] = useState('all');
  const { data, isLoading, isError } = useQuery({ queryKey: ['bi-store-skus', store.store_code], queryFn: () => biApi.storeSkus(store.store_code) });
  const title = <>SKU của <span className="text-primary-600">{store.store_name}</span> <button onClick={onClose} className="text-xs text-gray-400 hover:text-gray-600 ml-1">✕ đóng</button></>;
  if (isLoading) return <p className="text-xs text-gray-400">Đang tải SKU...</p>;
  if (isError || !data) return <p className="text-xs text-red-500">Không tải được SKU của điểm bán này.</p>;
  const { summary: s, skus, gaps } = data;
  const rows = filter === 'all' ? skus : skus.filter(x => x.flag === filter);
  const chips = [['all', `Tất cả ${skus.length}`], ['dang_ban', `Đang bán ${skus.filter(x => x.flag === 'dang_ban').length}`], ['giam', `Giảm ${s.giam}`], ['cham', `Chậm ${s.cham}`], ['it_mua', `Ít mua ${s.it_mua}`], ['moi', `Mới ${s.moi}`]];
  return (
    <div className="space-y-3">
      <h4 className="text-sm font-semibold text-gray-700">🧩 {title}</h4>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <Card label="SKU đang bán (90 ngày)" value={s.active} sub={`${s.total_12m} SKU trong 12 tháng`} />
        <Card label="SKU chậm" value={s.cham} tone={s.cham ? 'text-red-600' : undefined} sub="quá 90 ngày chưa mua lại" />
        <Card label="Sức mua TB / SKU" value={`${fmt(s.qty_per_sku_month)}/tháng`} sub="số lượng mỗi SKU đang bán" />
        <Card label="SL 90 ngày gần nhất" value={fmt(s.qty_90d)} sub={`${s.giam} SKU đang giảm mạnh`} />
      </div>
      <div className="flex gap-1 flex-wrap">
        {chips.map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={`px-2 py-1 rounded text-xs border ${filter === k ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}>{l}</button>
        ))}
      </div>
      <div className="table-container" style={{ maxHeight: 380, overflowY: 'auto' }}>
        <table className="table">
          <thead><tr><th>SKU</th><th>Tên</th><th className="text-right">SL TB/tháng</th><th className="text-right">SL 90 ngày</th><th className="text-right">90 ngày trước</th><th>Mua cuối</th><th>Trạng thái</th><th className="text-right">DT 12T</th></tr></thead>
          <tbody>
            {rows.map(r => {
              const f = SKU_FLAGS[r.flag];
              return (
                <tr key={r.sku}>
                  <td className="font-mono text-xs whitespace-nowrap">{r.sku}</td>
                  <td>{r.name}{r.grp && <div className="text-xs text-gray-400">{r.grp}</div>}</td>
                  <td className="text-right">{fmt(r.qty_per_month)}</td>
                  <td className="text-right">{fmt(r.qty_90d)}</td>
                  <td className="text-right text-gray-500">{fmt(r.qty_p90d)}</td>
                  <td className="whitespace-nowrap">{formatDate(r.last_date)}<div className="text-xs text-gray-400">{r.days_since} ngày trước</div></td>
                  <td><span className={f.cls}>{f.label}</span></td>
                  <td className="text-right whitespace-nowrap">{formatShortMoney(r.rev_12m)}</td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={8} className="text-center text-gray-400 py-4">Không có SKU nào</td></tr>}
          </tbody>
        </table>
      </div>
      {gaps?.length > 0 && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-200">
          <div className="text-sm font-medium text-amber-800 mb-1">💡 Cơ hội: SKU nhiều điểm cùng chuỗi đang bán mà điểm này chưa mua trong 12 tháng</div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {gaps.map(g => (
              <span key={g.sku} title={`${g.stores_buying}/${g.chain_stores} điểm bán trong chuỗi · DT TB ${formatShortMoney(g.avg_rev_per_store)}/điểm`}>
                <span className="font-mono text-xs">{g.sku}</span> {g.name} <span className="text-gray-500">({g.penetration}% điểm)</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** SKU theo chuỗi: độ phủ (% điểm bán đang bán SKU), SKU chậm theo số điểm bán, xu hướng 90 ngày. */
export function ChainSkuPanel({ channels }) {
  const [only, setOnly] = useState('all');
  const { data, isLoading } = useQuery({ queryKey: ['bi-chain-skus', channels.join(',')], queryFn: () => biApi.chainSkus(channels.join(',')) });
  if (isLoading) return <p className="text-xs text-gray-400">Đang tải SKU...</p>;
  if (!data?.rows?.length) return <p className="text-gray-400 text-sm text-center py-4">Chưa có dữ liệu SKU (cần đồng bộ từ BI)</p>;
  let rows = data.rows;
  if (only === 'slow') rows = rows.filter(r => r.stores_slow > 0).sort((a, b) => b.stores_slow - a.stores_slow);
  if (only === 'falling') rows = rows.filter(r => r.trend_pct !== null && r.trend_pct <= -30).sort((a, b) => a.trend_pct - b.trend_pct);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h4 className="text-sm font-semibold text-gray-700">🧩 SKU của chuỗi <span className="text-gray-400 font-normal">({data.stores} điểm bán, {data.rows.length} SKU)</span></h4>
        <div className="flex gap-1">
          {[['all', 'Tất cả'], ['slow', 'Có điểm bán chậm'], ['falling', 'Đang giảm ≥30%']].map(([k, l]) => (
            <button key={k} onClick={() => setOnly(k)} className={`px-2 py-1 rounded text-xs border ${only === k ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}>{l}</button>
          ))}
        </div>
      </div>
      <div className="table-container" style={{ maxHeight: 380, overflowY: 'auto' }}>
        <table className="table">
          <thead><tr><th>SKU</th><th>Tên</th><th title="% điểm bán của chuỗi đang bán SKU này (có mua trong 90 ngày)">Độ phủ</th><th>Điểm bán chậm</th><th className="text-right">SL 90 ngày</th><th>So 90 ngày trước</th><th className="text-right">DT 12T</th></tr></thead>
          <tbody>
            {rows.slice(0, 60).map(r => (
              <tr key={r.sku}>
                <td className="font-mono text-xs whitespace-nowrap">{r.sku}</td>
                <td>{r.name}{r.grp && <div className="text-xs text-gray-400">{r.grp}</div>}</td>
                <td className="whitespace-nowrap">{r.penetration}% <span className="text-xs text-gray-400">({r.stores_active}/{data.stores})</span></td>
                <td>{r.stores_slow > 0 ? <span className="badge-red">{r.stores_slow} điểm</span> : <span className="text-gray-300">—</span>}</td>
                <td className="text-right">{fmt(r.qty_90d)}</td>
                <td>{r.trend_pct === null ? <span className="text-gray-300">—</span> : <span className={`text-xs font-medium ${r.trend_pct >= 0 ? 'text-green-600' : 'text-red-600'}`}>{r.trend_pct >= 0 ? '▲' : '▼'} {Math.abs(r.trend_pct)}%</span>}</td>
                <td className="text-right whitespace-nowrap">{formatShortMoney(r.rev_12m)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="text-center text-gray-400 py-4">Không có SKU nào</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
