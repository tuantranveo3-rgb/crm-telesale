import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import BiStoreTable from './BiStoreTable';
import { StoreSkuPanel, ChainSkuPanel } from './SkuPanels';
import { BI_STATUSES, BI_STATUS_COLORS, DELIVERY_OUTCOMES, formatShortMoney, formatDate } from '../utils/constants';

// Danh sách vận đơn gần đây của chuỗi (hoặc của một điểm bán được chọn)
function ShipmentsPanel({ channels, store, onClearStore }) {
  const [onlyLate, setOnlyLate] = useState(false);
  const params = store ? { store_code: store.store_code } : { channels: channels.join(',') };
  const { data, isLoading } = useQuery({
    queryKey: ['bi-shipments', store?.store_code || channels.join(','), onlyLate],
    queryFn: () => biApi.shipments({ ...params, only_late: onlyLate ? 1 : undefined, limit: 40 }),
  });
  const rows = data?.data || [];
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h4 className="text-sm font-semibold text-gray-700">
          🚚 Vận đơn gần đây {store ? <>của <span className="text-primary-600">{store.store_name}</span> <button onClick={onClearStore} className="text-xs text-gray-400 hover:text-gray-600 ml-1">✕ bỏ lọc</button></> : 'của chuỗi'}
        </h4>
        <label className="text-xs text-gray-600 flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={onlyLate} onChange={e => setOnlyLate(e.target.checked)} /> Chỉ giao trễ
        </label>
      </div>
      {isLoading ? <p className="text-xs text-gray-400">Đang tải...</p> : !rows.length ? (
        <p className="text-gray-400 text-sm text-center py-4">Không có vận đơn nào</p>
      ) : (
        <div className="table-container">
          <table className="table">
            <thead><tr><th>Ngày gửi</th><th>Điểm nhận</th><th>Mã vận đơn</th><th>Dịch vụ</th><th>Hạn PO</th><th>Ngày giao</th><th>Kết quả</th><th className="text-right">Cước</th></tr></thead>
            <tbody>
              {rows.map(s => {
                const o = DELIVERY_OUTCOMES[s.outcome] || DELIVERY_OUTCOMES.pending;
                return (
                  <tr key={s.tracking_code}>
                    <td className="whitespace-nowrap">{formatDate(s.ship_date)}</td>
                    <td>
                      <div>{s.store_name || s.recipient || '—'}</div>
                      {!s.store_name && s.province && <div className="text-xs text-gray-400">{s.province}</div>}
                      {s.match_type === 'fuzzy' && <div className="text-xs text-gray-400" title="Ghép với điểm bán theo tên gần đúng">≈ khớp tên</div>}
                    </td>
                    <td className="font-mono text-xs">{s.tracking_code}</td>
                    <td className="whitespace-nowrap">{s.service || '—'}</td>
                    <td className="whitespace-nowrap">{formatDate(s.due_date)}</td>
                    <td className="whitespace-nowrap">{formatDate(s.delivered_date)}{s.lead_days !== null && <div className="text-xs text-gray-400">{s.lead_days} ngày</div>}</td>
                    <td><span className={o.cls}>{o.label}</span></td>
                    <td className="text-right whitespace-nowrap">{formatShortMoney(s.fee)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Tab "Nhịp đặt đơn" trong hồ sơ khách: điểm bán của chuỗi mà người phụ trách này đang chăm.
export default function CustomerBiTab({ customerId }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState([]);
  const [shipStore, setShipStore] = useState(null);
  const [skuStore, setSkuStore] = useState(null);

  const { data, isLoading } = useQuery({ queryKey: ['bi-customer', customerId], queryFn: () => biApi.customer(customerId) });
  const mut = useMutation({
    mutationFn: (channels) => biApi.setCustomerChannels(customerId, channels),
    onSuccess: () => { toast.success('Đã lưu liên kết'); setEditing(false); qc.invalidateQueries({ queryKey: ['bi-customer', customerId] }); },
    onError: (e) => toast.error(e.message || 'Lỗi'),
  });

  if (isLoading) return <div className="py-8 text-center text-gray-400 text-sm">Đang tải...</div>;
  if (!data) return null;

  const { channels, linked_by, known_channels, summary, stores, chain_system, delivery_summary: ds, delivery_as_of, delivery_window_days } = data;
  const dsLate = ds ? ds.late_carrier + ds.late_internal : 0;
  const startEdit = () => { setPicked(channels); setEditing(true); };
  const toggle = (c) => setPicked(p => (p.includes(c) ? p.filter(x => x !== c) : [...p, c]));

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="text-sm">
          {channels.length ? (
            <>
              Đang liên kết với chuỗi: {channels.map(c => <span key={c} className="badge-teal mr-1">{c}</span>)}
              <span className="text-xs text-gray-400 ml-1">({linked_by === 'manual' ? 'chọn tay' : `tự khớp theo hệ thống "${chain_system}"`})</span>
            </>
          ) : (
            <span className="text-gray-500">
              Chưa liên kết với chuỗi nào trong BI{chain_system ? <> (hệ thống "<strong>{chain_system}</strong>" không có trong dữ liệu BI)</> : <> — khách chưa có "Hệ thống/chuỗi"</>}. Chọn tay bên cạnh.
            </span>
          )}
        </div>
        {!editing && <button onClick={startEdit} className="btn-secondary btn-sm">🔗 Chọn chuỗi BI</button>}
      </div>

      {editing && (
        <div className="p-3 bg-gray-50 rounded-lg border border-gray-200">
          <p className="text-xs text-gray-500 mb-2">Chọn một hoặc nhiều chuỗi trong BI. Bỏ chọn hết để quay lại tự khớp theo "Hệ thống/chuỗi".</p>
          <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto">
            {known_channels.map(c => (
              <label key={c} className={`px-2 py-1 rounded border text-xs cursor-pointer ${picked.includes(c) ? 'bg-primary-600 text-white border-primary-600' : 'bg-white border-gray-300'}`}>
                <input type="checkbox" className="hidden" checked={picked.includes(c)} onChange={() => toggle(c)} />{c}
              </label>
            ))}
          </div>
          <div className="flex gap-2 justify-end mt-3">
            <button onClick={() => setEditing(false)} className="btn-secondary btn-sm">Hủy</button>
            <button onClick={() => mut.mutate(picked)} disabled={mut.isPending} className="btn-primary btn-sm">{mut.isPending ? 'Đang lưu...' : '💾 Lưu'}</button>
          </div>
        </div>
      )}

      {stores.length > 0 && (
        <>
          <div className="flex items-center gap-2 flex-wrap text-sm">
            <span className="text-gray-500">{summary.total} điểm bán · DT 12 tháng <strong>{formatShortMoney(summary.revenue_12m)}</strong></span>
            {BI_STATUSES.filter(s => summary[s] > 0).map(s => <span key={s} className={BI_STATUS_COLORS[s]}>{summary[s]} {s}</span>)}
          </div>
          {ds && (
            <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 text-sm flex items-center gap-x-4 gap-y-1 flex-wrap">
              <span className="font-medium text-gray-700">🚚 Giao hàng {delivery_window_days} ngày (đến {formatDate(delivery_as_of)}):</span>
              <span>{ds.shipments} vận đơn</span>
              <span className="text-green-700">{ds.on_time} đúng hạn</span>
              <span className={dsLate ? 'text-red-600 font-medium' : 'text-gray-500'}>
                {dsLate} trễ{ds.late_rate !== null ? ` (${ds.late_rate}%)` : ''}
                {dsLate > 0 && <span className="text-xs text-gray-500 font-normal"> — NT giao trễ {ds.late_carrier}, chọn DV chưa phù hợp {ds.late_internal}</span>}
              </span>
              {ds.pending > 0 && <span className="text-gray-400">{ds.pending} chưa có kết quả</span>}
            </div>
          )}
          <BiStoreTable stores={stores} showChain={channels.length > 1} onPickStore={setShipStore} onPickSku={setSkuStore} />
          {skuStore ? <StoreSkuPanel store={skuStore} onClose={() => setSkuStore(null)} /> : <ChainSkuPanel channels={channels} />}
          <ShipmentsPanel channels={channels} store={shipStore} onClearStore={() => setShipStore(null)} />
        </>
      )}
    </div>
  );
}
