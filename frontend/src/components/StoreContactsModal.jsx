import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import Modal from './common/Modal';

// Người liên hệ / SĐT của một điểm bán — nền để nhắc đơn gọi đúng người.
export default function StoreContactsModal({ store, onClose }) {
  const qc = useQueryClient();
  const key = ['bi-contacts', store.store_code];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => biApi.contacts(store.store_code) });
  const [form, setForm] = useState({ name: '', phone: '', role: '' });
  const [saving, setSaving] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['bi-tasks'] }); };
  const err = (e) => toast.error(e.response?.data?.message || 'Không lưu được');

  const add = async (e) => {
    e.preventDefault();
    setSaving(true);
    try { await biApi.addContact(store.store_code, form); setForm({ name: '', phone: '', role: '' }); refresh(); toast.success('Đã thêm SĐT'); }
    catch (x) { err(x); } finally { setSaving(false); }
  };
  const makePrimary = async (c) => { try { await biApi.updateContact(c.id, { is_primary: true }); refresh(); } catch (x) { err(x); } };
  const remove = async (c) => {
    if (!window.confirm(`Xóa ${c.name || c.phone}?`)) return;
    try { await biApi.deleteContact(c.id); refresh(); } catch (x) { err(x); }
  };

  const [q, setQ] = useState('');
  const { data: sug } = useQuery({ queryKey: ['bi-cust-sug', store.store_code, q], queryFn: () => biApi.customerSuggestions(store.store_code, q || undefined) });
  const useCustomer = async (c) => {
    try { await biApi.addContact(store.store_code, { phone: c.phone, name: c.customer_name, note: 'Từ khách hàng CRM #' + c.customer_id }); refresh(); toast.success('Đã thêm SĐT'); }
    catch (x) { err(x); }
  };
  const digits = (p) => String(p).replace(/\D/g, '');
  const have = new Set((data?.data || []).map(c => digits(c.phone)));
  const cands = (sug?.data || []).filter(c => !have.has(digits(c.phone)));
  const list = data?.data || [];
  return (
    <Modal open onClose={onClose} title={`SĐT điểm bán — ${store.store_name}`} size="md">
      <p className="text-xs text-gray-500 mb-3">Gắn người liên hệ của điểm bán để việc nhắc đơn hiện đúng số cần gọi. Số đầu tiên (★) là số gọi chính.</p>
      {isLoading ? <p className="text-sm text-gray-400">Đang tải...</p> : list.length === 0 ? (
        <p className="text-sm text-gray-400 mb-3">Chưa có số nào.</p>
      ) : (
        <ul className="divide-y divide-gray-100 mb-4">
          {list.map(c => (
            <li key={c.id} className="py-2 flex items-center gap-2 text-sm">
              <button onClick={() => !c.is_primary && makePrimary(c)} title={c.is_primary ? 'Số chính' : 'Đặt làm số chính'} className={c.is_primary ? 'text-amber-500' : 'text-gray-300 hover:text-amber-400'}>★</button>
              <div className="flex-1">
                <a href={`tel:${c.phone}`} className="font-medium text-primary-600">{c.phone}</a>
                <span className="text-gray-500"> {c.name}{c.role ? ` · ${c.role}` : ''}</span>
              </div>
              <button onClick={() => remove(c)} className="text-xs text-red-500">Xóa</button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-5 border-t border-gray-100 pt-3">
        <div className="text-sm font-medium mb-1">Lấy từ danh mục khách hàng CRM</div>
        <input className="input mb-2" placeholder="Tìm theo tên / SĐT / địa chỉ khách hàng..." value={q} onChange={e => setQ(e.target.value)} />
        {cands.length === 0 ? <p className="text-xs text-gray-400">{q ? 'Không thấy khách nào.' : 'Chưa có gợi ý tự động — gõ tên hoặc SĐT để tìm.'}</p> : (
          <ul className="divide-y divide-gray-100 max-h-48 overflow-y-auto">
            {cands.map(c => (
              <li key={c.customer_id} className="py-1.5 flex items-center gap-2 text-sm">
                <div className="flex-1 min-w-0"><div className="truncate">{c.customer_name} <span className="text-primary-600">{c.phone}</span></div>{c.address && <div className="text-xs text-gray-400 truncate">{c.address}</div>}</div>
                <button className="btn-secondary btn-sm" onClick={() => useCustomer(c)}>Dùng số này</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <form onSubmit={add} className="mt-4 grid grid-cols-6 gap-2">
        <input className="input col-span-3" placeholder="Số điện thoại *" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} required />
        <input className="input col-span-3" placeholder="Tên người liên hệ" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
        <input className="input col-span-4" placeholder="Chức vụ (VD: thu mua, cửa hàng trưởng)" value={form.role} onChange={e => setForm({ ...form, role: e.target.value })} />
        <button className="btn-primary btn-sm col-span-2" disabled={saving}>{saving ? 'Đang lưu...' : 'Thêm số'}</button>
      </form>
    </Modal>
  );
}
