import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import BiStoreTable from '../components/BiStoreTable';
import StoreContactsModal from '../components/StoreContactsModal';
import Modal from '../components/common/Modal';
import { StoreSkuPanel } from '../components/SkuPanels';
import StoreFilters from '../components/StoreFilters';
import { StoreNotes, OrderHistory } from '../components/StoreOrders';
import { StoreCare } from '../components/StoreCare';
import { ClosureModal } from '../components/StoreClosure';
import { BI_STATUSES, BI_STATUS_COLORS, formatDate, formatDateTime } from '../utils/constants';

const PAGE_SIZE = 50;

export default function OrderRhythm() {
  const { isAdmin, canManage } = useAuth();
  const qc = useQueryClient();
  const [channel, setChannel] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [rep, setRep] = useState('');
  const [contactStore, setContactStore] = useState(null);
  const [skuStore, setSkuStore] = useState(null);
  const [histStore, setHistStore] = useState(null);
  const [closeStore, setCloseStore] = useState(null);

  const { data: st } = useQuery({ queryKey: ['bi-status'], queryFn: biApi.status, refetchInterval: (query) => (query.state.data?.running ? 3000 : false) });
  const { data: rem } = useQuery({ queryKey: ['bi-tasks-summary'], queryFn: biApi.tasksSummary, retry: false });
  const { data, isLoading } = useQuery({
    queryKey: ['bi-stores', channel, q, rep],
    queryFn: () => biApi.stores({ channel: channel || undefined, q: q || undefined, rep: rep || undefined }),
  });

  const refreshAll = () => { qc.invalidateQueries({ queryKey: ['bi-status'] }); ['bi-filters', 'bi-closures', 'bi-tasks', 'bi-orders', 'bi-report', 'bi-insights', 'bi-sku-ops'].forEach(k => qc.invalidateQueries({ queryKey: [k] })); qc.invalidateQueries({ queryKey: ['bi-stores'] }); };

  const mutSync = useMutation({
    mutationFn: biApi.sync,
    onSuccess: (r) => { toast.success(r.message); refreshAll(); },
    onError: (e) => toast.error([e.message, e.hint].filter(Boolean).join(' — ')),
  });

  const mutFollow = useMutation({
    mutationFn: biApi.generateFollowups,
    onError: (e) => toast.error(e.message || 'Lỗi'),
  });

  const handleAssign = async (s, value) => {
    try { await biApi.setStoreOwner(s.store_code, value || null); toast.success(value ? 'Đã gán sale phụ trách' : 'Đã trả về dữ liệu BI'); qc.invalidateQueries({ queryKey: ['bi-stores'] }); qc.invalidateQueries({ queryKey: ['bi-sales-kpi'] }); }
    catch (e) { toast.error(e.message || 'Không lưu được'); }
  };

  const handleGenerate = async () => {
    try {
      const preview = await mutFollow.mutateAsync(true);
      if (!preview.created) {
        toast(`Không có follow-up mới cần tạo${preview.skipped?.length ? ` (${preview.skipped.length} khách bị bỏ qua: đã có việc chưa xử lý hoặc chưa có sale)` : ''}.`);
        return;
      }
      const names = preview.details.slice(0, 8).map(d => `• ${d.name} — ${d.stores} điểm`).join('\n');
      if (!window.confirm(`Sẽ tạo ${preview.created} follow-up nhắc đơn cho sale phụ trách:\n\n${names}${preview.created > 8 ? '\n…' : ''}\n\nTiếp tục?`)) return;
      const r = await mutFollow.mutateAsync(false);
      toast.success(`Đã tạo ${r.created} follow-up nhắc đơn`);
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      qc.invalidateQueries({ queryKey: ['follow-badge'] });
    } catch { /* đã báo lỗi ở onError */ }
  };

  const summary = data?.summary;
  const all = data?.data || [];
  const filtered = status ? all.filter(s => s.status === status) : all;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const lastOk = st?.last_ok;

  return (
    <div className="space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title">📦 Nhịp đặt đơn MT</h1>
          <p className="text-xs text-gray-500 mt-1">
            Số liệu từ BI mảng sale (theo ngày chứng từ). {lastOk ? <>Cập nhật lúc <strong>{formatDateTime(lastOk.finished_at)}</strong> — {st.stores} điểm bán{st.shipments ? <>, {st.shipments} vận đơn (giao hàng đến <strong>{formatDate(st.shipments_as_of)}</strong>)</> : ''}.</> : 'Chưa đồng bộ lần nào.'}
          </p>
        </div>
        <div className="flex gap-2">
          {canManage && (
            <button onClick={handleGenerate} disabled={mutFollow.isPending || !st?.stores} className="btn-secondary btn-sm">
              {mutFollow.isPending ? 'Đang xử lý...' : '🔔 Sinh follow-up nhắc đơn'}
            </button>
          )}
          {isAdmin && (
            <button onClick={() => mutSync.mutate()} disabled={mutSync.isPending || st?.running || st?.configured === false} className="btn-primary btn-sm">
              {mutSync.isPending || st?.running ? 'Đang đồng bộ...' : '🔄 Đồng bộ từ BI'}
            </button>
          )}
        </div>
      </div>

      {st && !st.configured && (
        <div className="card border-yellow-300 bg-yellow-50 text-sm text-yellow-800">
          Server chưa cấu hình Power BI (thiếu: {st.missing?.join(', ')}). Xem hướng dẫn trong <code>backend/.env.example</code>.
        </div>
      )}
      {st?.last_sync?.status === 'error' && (
        <div className="card border-red-300 bg-red-50 text-sm text-red-700">Lần đồng bộ gần nhất bị lỗi: {st.last_sync.message}</div>
      )}

      {rem && (rem.open > 0 || rem.pending > 0) && (
        <div className="card border-red-200 bg-red-50 flex items-center justify-between gap-3 flex-wrap">
          <div className="text-sm text-red-800">
            🔔 <strong>Cảnh báo nhắc đơn:</strong>{' '}
            {rem.open > 0 && <>{rem.open} điểm bán đang cần gọi nhắc{rem.callback_due ? ` (${rem.callback_due} đến hẹn gọi lại)` : ''}{rem.no_phone ? `, ${rem.no_phone} chưa có SĐT` : ''}. </>}
            {rem.pending > 0 && <>{rem.pending} điểm Đến hạn/Trễ đơn chưa có việc nhắc. </>}
          </div>
          <Link to="/reminders" className="btn-primary btn-sm">Mở trang Nhắc đơn →</Link>
        </div>
      )}

      {lastOk?.message?.includes('Cảnh báo') && (
        <div className="card border-amber-300 bg-amber-50 text-sm text-amber-800">{lastOk.message.slice(lastOk.message.indexOf('Cảnh báo'))}</div>
      )}

      {/* Thẻ tóm tắt theo trạng thái — bấm để lọc */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {BI_STATUSES.map(s => (
          <button key={s} onClick={() => { setStatus(status === s ? '' : s); setPage(1); }}
            className={`card text-left transition ${status === s ? 'ring-2 ring-primary-500' : 'hover:shadow'}`}>
            <div className="text-2xl font-bold text-gray-900">{summary?.[s] ?? '—'}</div>
            <span className={`${BI_STATUS_COLORS[s]} mt-1`}>{s}</span>
          </button>
        ))}
      </div>

      <div className="card">
        <div className="flex flex-wrap items-center gap-2">
          <StoreFilters all value={{ rep, chain: channel }} onChange={v => { setRep(v.rep); setChannel(v.chain); setPage(1); }} />
          <input className="input w-full sm:w-56" placeholder="Tìm tên / mã điểm bán..." value={q} onChange={e => { setQ(e.target.value); setPage(1); }} />
          <div className="text-xs text-gray-500 flex items-center">
            Đến hạn = đã qua ≥90% chu kỳ · Trễ đơn = quá 1,5 chu kỳ · Ngưng đặt = quá 4 chu kỳ (tối thiểu 90 ngày) · Ngừng hoạt động = quản lý đã duyệt
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-primary-600 border-t-transparent rounded-full animate-spin" /></div>
      ) : (
        <>
          <BiStoreTable stores={pageRows} reps={canManage ? data?.reps : undefined} onAssign={canManage ? handleAssign : undefined} onContacts={setContactStore} onPickSku={setSkuStore} onHistory={setHistStore} onClose={setCloseStore} />
          {totalPages > 1 && (
            <div className="flex items-center justify-between text-sm text-gray-600">
              <span>{filtered.length} điểm bán · trang {page}/{totalPages}</span>
              <div className="flex gap-2">
                <button className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>← Trước</button>
                <button className="btn-secondary btn-sm" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>Sau →</button>
              </div>
            </div>
          )}
        </>
      )}
      <Modal open={!!histStore} onClose={() => setHistStore(null)} title={histStore ? `Ghi chú và đơn cũ: ${histStore.store_name}` : ''} size="xl">
        {histStore && <div className="space-y-4"><StoreNotes code={histStore.store_code} /><StoreCare code={histStore.store_code} /><OrderHistory code={histStore.store_code} /></div>}
      </Modal>
      <Modal open={!!skuStore} onClose={() => setSkuStore(null)} title={skuStore ? `SKU — ${skuStore.store_name}` : ""} size="xl">
        {skuStore && <StoreSkuPanel store={skuStore} onClose={() => setSkuStore(null)} />}
      </Modal>
      {closeStore && <ClosureModal store={closeStore} reasons={data?.close_reasons} onClose={() => setCloseStore(null)} />}
      {contactStore && <StoreContactsModal store={contactStore} onClose={() => { setContactStore(null); qc.invalidateQueries({ queryKey: ['bi-stores'] }); }} />}
    </div>
  );
}
