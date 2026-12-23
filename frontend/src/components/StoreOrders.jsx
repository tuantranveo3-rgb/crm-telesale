import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatDateTime, formatShortMoney, DELIVERY_OUTCOMES } from '../utils/constants';

const int = (v) => Math.round(Number(v) || 0).toLocaleString('vi-VN');
const Title = ({ children }) => <div className="text-sm font-semibold text-gray-800 mb-1">{children}</div>;
const Diff = ({ v }) => (v === null || v === undefined ? <span className="text-gray-400">—</span> : <span className={v < 0 ? 'text-red-600' : 'text-green-700'}>{v > 0 ? '+' : ''}{v}%</span>);

/** "14/27 SKU, thiếu 13" */
export function CoverageText({ c }) {
  if (!c) return null;
  if (c.system === null) return <strong>{c.selling} SKU</strong>;
  return <><strong>{c.selling}/{c.system}</strong> SKU{c.missing > 0 ? <span className="text-red-600">, thiếu {c.missing}</span> : <span className="text-green-700">, đủ</span>}</>;
}

/** Ghi chú của điểm bán, gồm cả kết quả các lần gọi nhắc đơn. */
export function StoreNotes({ code }) {
  const { user, canManage } = useAuth();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const { data, isLoading, error } = useQuery({ queryKey: ['bi-notes', code], queryFn: () => biApi.notes(code) });
  const refresh = () => ['bi-notes', 'bi-tasks', 'bi-stores'].forEach(k => qc.invalidateQueries({ queryKey: [k] }));
  const add = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await biApi.addNote(code, text); setText(''); toast.success('Đã lưu ghi chú'); refresh(); } catch (x) { toast.error(x.message || 'Không lưu được'); } finally { setBusy(false); }
  };
  const remove = async (n) => {
    if (!window.confirm('Xóa ghi chú này?')) return;
    try { await biApi.deleteNote(n.id); refresh(); } catch (x) { toast.error(x.message || 'Không xóa được'); }
  };
  if (error) return <p className="text-xs text-red-600">Không xem được ghi chú: {error.message}</p>;
  const list = data?.data || [], shown = all ? list : list.slice(0, 4);
  return (
    <div>
      <Title>Ghi chú</Title>
      <form onSubmit={add} className="flex gap-2 items-start">
        <textarea className="input" rows={2} maxLength={1000} placeholder="VD: thu mua chỉ nhận đơn thứ 3, hỏi lại D.555 sau Tết..." value={text} onChange={e => setText(e.target.value)} />
        <button className="btn-primary btn-sm whitespace-nowrap" disabled={busy || !text.trim()}>{busy ? 'Đang lưu...' : 'Lưu'}</button>
      </form>
      {isLoading ? <p className="text-xs text-gray-400 mt-2">Đang tải...</p> : list.length === 0 ? <p className="text-xs text-gray-500 mt-2">Chưa có ghi chú.</p> : (
        <ul className="mt-2 divide-y divide-gray-100">
          {shown.map((n, i) => (
            <li key={`${n.kind}${n.id || i}`} className="py-1.5 text-sm">
              <div className="text-gray-800 whitespace-pre-wrap break-words">{n.kind === 'call' && <span className="badge-blue mr-1">Đã gọi: {data.results[n.result] || n.result}</span>}{n.note}</div>
              <div className="text-xs text-gray-500">{n.author || 'Không rõ'}, {formatDateTime(n.created_at)}
                {n.kind === 'note' && (canManage || n.user_id === user?.user_id) && <button className="ml-2 text-red-600 hover:underline" onClick={() => remove(n)}>Xóa</button>}</div>
            </li>
          ))}
        </ul>
      )}
      {list.length > 4 && <button className="text-xs text-primary-700 hover:underline" onClick={() => setAll(!all)}>{all ? 'Thu gọn' : `Xem tất cả ${list.length} ghi chú`}</button>}
    </div>
  );
}

/** Đơn đã giao theo PO, so số lượng giao giữa các đơn, và SKU còn thiếu so với hệ thống. */
export function OrderHistory({ code }) {
  const [tab, setTab] = useState('orders');
  const { data: d, isLoading, error } = useQuery({ queryKey: ['bi-orders', code], queryFn: () => biApi.storeOrders(code) });
  if (isLoading) return <p className="text-xs text-gray-400">Đang tải lịch sử đơn...</p>;
  if (error) return <p className="text-xs text-red-600">Không xem được lịch sử đơn: {error.message}</p>;
  const c = d.compare, cov = d.coverage;
  const tabs = [['orders', 'Đơn cũ theo PO'], ['compare', 'So SL giao từng SKU'], ...(cov ? [['missing', cov.system === null ? 'SKU đang bán' : `SKU còn thiếu (${cov.missing.length})`]] : [])];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setTab(k)}>{l}</button>)}</div>
      {d.orders.length === 0 && tab !== 'missing' && <p className="text-sm text-gray-500">Chưa có đơn nào trong {d.months} tháng gần nhất.</p>}

      {tab === 'orders' && d.orders.length > 0 && (
        <>
          {c.pct !== null && <p className="text-sm">Đơn gần nhất giao <strong>{int(c.latest)}</strong>, {c.pct < 0 ? 'ít hơn' : 'nhiều hơn'} trung bình {c.n_prev} đơn trước ({int(c.avg_prev)}): <strong><Diff v={c.pct} /></strong></p>}
          <div className="table-container bg-white"><table className="table">
            <thead><tr><th>Ngày giao</th><th>PO</th><th className="text-right">SL giao</th><th className="text-right">So đơn trước</th><th className="text-right">Số SKU</th><th className="text-right">Doanh thu</th><th>Vận đơn</th></tr></thead>
            <tbody>{d.orders.map((o, i) => (
              <tr key={i}>
                <td className="whitespace-nowrap">{formatDate(o.day)}{o.gap_days !== null && <div className="text-xs text-gray-500">cách {o.gap_days} ngày</div>}</td>
                <td className="whitespace-nowrap">{o.po || <span className="text-gray-400">Không có PO</span>}{o.is_return && <div><span className="badge-red">Trả hàng</span></div>}{o.days.length > 1 && <div className="text-xs text-gray-500">giao {o.days.length} lần</div>}</td>
                <td className="text-right font-medium">{int(o.qty)}{!o.is_return && o.returned > 0 && <div className="text-xs font-normal text-red-600">đã trừ trả {int(o.returned)}</div>}</td>
                <td className="text-right"><Diff v={o.qty_pct} /></td><td className="text-right">{o.skus}</td><td className="text-right whitespace-nowrap">{formatShortMoney(o.revenue)}</td>
                <td className="whitespace-nowrap">{o.shipment ? <><span className={DELIVERY_OUTCOMES[o.shipment.outcome]?.cls}>{DELIVERY_OUTCOMES[o.shipment.outcome]?.label}</span><div className="text-xs text-gray-500">{o.shipment.code}{o.shipment.delivered_date && `, giao ${formatDate(o.shipment.delivered_date)}`}</div></> : <span className="text-gray-400">—</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
          <p className="text-xs text-gray-500">{d.orders.length < d.total_orders ? `12 dòng gần nhất, tổng ${d.total_orders} đơn trong ${d.months} tháng. ` : ''}Số lượng là số đã giao và xuất hóa đơn; BI không có số lượng khách đặt trên PO.</p>
        </>
      )}

      {tab === 'compare' && d.orders.length > 0 && (
        <>
          <div className="table-container bg-white" style={{ maxHeight: 420, overflowY: 'auto' }}><table className="table">
            <thead><tr><th>SKU</th>{c.orders.map((o, i) => <th key={i} className="text-right">{formatDate(o.day)}<div className="text-xs font-normal text-gray-500">{o.po || 'Không có PO'}</div></th>)}</tr></thead>
            <tbody>
              <tr className="font-semibold"><td>Tổng</td>{c.orders.map((o, i) => <td key={i} className="text-right">{int(o.qty)}</td>)}</tr>
              {c.rows.map(r => (
                <tr key={r.sku}><td className="min-w-[150px]"><span className="font-medium">{r.sku}</span><div className="text-xs text-gray-500">{r.name}</div></td>
                  {r.qty.map((q, i) => <td key={i} className={`text-right ${q ? '' : i === 0 ? 'text-red-600 font-medium' : 'text-gray-300'}`}>{int(q)}</td>)}</tr>
              ))}
            </tbody>
          </table></div>
          <p className="text-xs text-gray-500">Cột đầu là đơn mới nhất. Số 0 màu đỏ là SKU có trong các đơn trước nhưng đơn mới nhất không có.</p>
        </>
      )}

      {tab === 'missing' && cov && (
        <>
          <p className="text-sm">{cov.system === null
            ? <>Điểm này đang bán <strong>{cov.selling}</strong> SKU. Nhóm "{d.store.chain}" gồm nhiều khách khác nhau nên không so được với danh mục hệ thống.</>
            : <>Hệ thống {d.store.chain} có <strong>{cov.system}</strong> SKU, điểm này đang bán <strong>{cov.selling}</strong>, còn thiếu <strong className={cov.missing.length ? 'text-red-600' : ''}>{cov.missing.length}</strong>. Điểm bán nhiều nhất trong hệ thống có {cov.best} SKU{cov.extra > 0 && `; điểm này bán thêm ${cov.extra} SKU ngoài danh mục`}.</>}</p>
          {cov.missing.length > 0 && <div className="table-container bg-white" style={{ maxHeight: 420, overflowY: 'auto' }}><table className="table">
            <thead><tr><th>SKU còn thiếu</th><th className="text-right">Điểm cùng hệ thống đang bán</th><th>Điểm này mua lần cuối</th></tr></thead>
            <tbody>{cov.missing.map(k => <tr key={k.sku}><td><span className="font-medium">{k.sku}</span>{k.name !== k.sku && <div className="text-xs text-gray-500">{k.name}</div>}</td><td className="text-right">{k.selling}/{cov.chain_stores}</td><td>{k.last_date ? formatDate(k.last_date) : 'Chưa mua trong 12 tháng'}</td></tr>)}</tbody>
          </table></div>}
          <p className="text-xs text-gray-500">Đang bán = có mua trong 90 ngày gần nhất. {cov.source === 'chain' ? 'BI chưa có danh mục của hệ thống này, nên tính theo các SKU hệ thống đã mua trong 90 ngày.' : cov.source === 'listing' ? 'Danh mục hệ thống lấy từ BI.' : ''}</p>
        </>
      )}
    </div>
  );
}
