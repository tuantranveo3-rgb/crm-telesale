import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';

export const PAGE = 50;
export const monthLabel = (k) => { const [y, m] = k.split('-'); return `T${Number(m)}/${y}`; };
export const int = (v) => Math.round(Number(v) || 0).toLocaleString('vi-VN');
export const has = (q, ...parts) => !q || parts.join(' ').toLowerCase().includes(q);

export const Pct = ({ v }) => (v === null || v === undefined ? <span className="text-xs text-gray-400">chưa có cùng kỳ</span>
  : <span className={`text-sm font-medium whitespace-nowrap ${v >= 0 ? 'text-green-700' : 'text-red-600'}`}>{v >= 0 ? '+' : ''}{v.toLocaleString('vi-VN')}%</span>);
export const Card = ({ label, value, children }) => (
  <div className="card"><div className="text-xs text-gray-500">{label}</div><div className="text-xl font-bold text-gray-900 mt-0.5">{value}</div><div className="text-xs text-gray-500 mt-0.5">{children}</div></div>
);
export const Buttons = ({ options, value, onChange }) => options.map(([k, l]) => (
  <button key={k} className={value === k ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => onChange(k)}>{l}</button>
));
export const More = ({ total, limit, onMore }) => total > limit && <button className="btn-secondary w-full justify-center" onClick={onMore}>Xem thêm ({total - limit} dòng)</button>;

/** Trạng thái chung: đang tải, lỗi, chưa liên kết sale, chưa đồng bộ. */
export function Gate({ query, children }) {
  const { data: d, isLoading, error } = query;
  if (isLoading) return <p className="text-sm text-gray-400">Đang tải...</p>;
  if (error) return <div className="card p-6 text-sm text-red-600">Không tải được báo cáo: {error.message}</div>;
  if (d.unlinked) return <div className="card p-6 text-sm text-gray-600">Tài khoản của bạn chưa liên kết với sale trong BI. Nhờ Admin gắn ở trang KPI Sale.</div>;
  if (d.empty) return <div className="card p-6 text-sm text-gray-600">Chưa có số liệu báo cáo. Admin vào trang Nhịp đặt đơn, bấm "Đồng bộ từ BI" một lần.</div>;
  return children(d);
}
export const useReport = (type, params) => useQuery({ queryKey: ['bi-report', type, params], queryFn: () => biApi.report(type, params), placeholderData: (p, prev) => (prev?.queryKey[1] === type ? p : undefined) });

export function ExportButton({ type, params }) {
  const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); try { await biApi.exportReport(type, params); } catch (e) { toast.error(e.message || 'Không tải được file'); } finally { setBusy(false); } };
  return <button className="btn-secondary btn-sm ml-auto" disabled={busy} onClick={run}>{busy ? 'Đang tạo file...' : 'Tải Excel'}</button>;
}
