import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import Modal from './common/Modal';

const tomorrow = () => new Date(Date.now() + 31 * 3600_000).toISOString().slice(0, 10);   // ngày mai theo giờ Việt Nam

/** Mọi trang có số liệu đổi theo trạng thái ngừng. */
export function useClosureRefresh() {
  const qc = useQueryClient();
  return () => ['bi-closures', 'bi-stores', 'bi-tasks', 'bi-tasks-summary', 'bi-insights', 'bi-sku-ops', 'bi-report', 'bi-notes'].forEach(k => qc.invalidateQueries({ queryKey: [k] }));
}

/** Lý do + ngày dự kiến mở lại; dùng chung cho hộp đánh dấu và form ghi kết quả gọi. */
export function ClosureFields({ reasons, value, onChange }) {
  return (
    <>
      <label className="block text-sm"><span className="text-gray-700">Lý do ngừng</span>
        <select className="input mt-1" value={value.reason} required onChange={e => onChange({ ...value, reason: e.target.value })}>
          <option value="">Chọn lý do...</option>
          {Object.entries(reasons || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label className="block text-sm"><span className="text-gray-700">Ngày dự kiến mở lại (nếu có)</span>
        <input type="date" className="input mt-1" min={tomorrow()} value={value.reopen_date} onChange={e => onChange({ ...value, reopen_date: e.target.value })} />
      </label>
    </>
  );
}

export function ClosureModal({ store, reasons, onClose }) {
  const { canManage } = useAuth();
  const refresh = useClosureRefresh();
  const [v, setV] = useState({ reason: '', reopen_date: '' });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const r = await biApi.closeStore(store.store_code, { reason: v.reason, reopen_date: v.reopen_date || null, note });
      toast.success(r.status === 'da_duyet' ? 'Đã đánh dấu ngừng hoạt động' : 'Đã gửi, chờ quản lý duyệt'); refresh(); onClose();
    } catch (x) { toast.error(x.message || 'Không lưu được'); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Đánh dấu ngừng: ${store.store_name}`}>
      <form onSubmit={submit} className="space-y-3">
        <ClosureFields reasons={reasons} value={v} onChange={setV} />
        <label className="block text-sm"><span className="text-gray-700">Ghi chú{v.reason === 'khac' ? '' : ' (nếu có)'}</span>
          <textarea className="input mt-1" rows={2} maxLength={500} required={v.reason === 'khac'} placeholder={v.reason === 'doi_ma' ? 'Ghi mã khách hàng mới' : 'VD: siêu thị trả mặt bằng cuối tháng 11'} value={note} onChange={e => setNote(e.target.value)} />
        </label>
        {store.debt?.total > 0 && <p className="text-sm text-red-600">Điểm này còn công nợ. Công nợ vẫn hiện trong báo cáo để đi thu.</p>}
        <p className="text-xs text-gray-500">{canManage ? 'Có hiệu lực ngay: đóng việc nhắc đang mở, không nhắc đơn và không gợi ý SKU nữa.' : 'Quản lý duyệt thì điểm này mới thôi được nhắc đơn và gợi ý SKU.'} Khi BI có đơn mới, điểm tự mở lại.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary btn-sm" onClick={onClose}>Hủy</button>
          <button className="btn-primary btn-sm" disabled={busy}>{busy ? 'Đang lưu...' : canManage ? 'Đánh dấu ngừng' : 'Gửi duyệt'}</button>
        </div>
      </form>
    </Modal>
  );
}
