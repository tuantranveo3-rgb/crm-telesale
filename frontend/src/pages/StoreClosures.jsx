import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import StoreFilters from '../components/StoreFilters';
import StoreContactsModal from '../components/StoreContactsModal';
import Modal from '../components/common/Modal';
import { StoreNotes, OrderHistory } from '../components/StoreOrders';
import { StoreCare } from '../components/StoreCare';
import { ClosureModal, useClosureRefresh } from '../components/StoreClosure';
import { formatDate, formatShortMoney } from '../utils/constants';

const TABS = [['suspects', 'Nghi đã ngừng'], ['pending', 'Chờ duyệt'], ['closed', 'Đang ngừng'], ['history', 'Lịch sử']];
const PAST = { tu_choi: ['Không duyệt', 'badge-red'], rut_lai: ['Đã rút đề xuất', 'badge-gray'], mo_lai: ['Đã mở lại', 'badge-green'], con_ban: ['Còn hoạt động', 'badge-green'] };
const WHY = { don_moi: 'BI có đơn mới', den_ngay: 'tới ngày dự kiến mở lại' };

function Detail({ r, tab }) {
  if (tab === 'suspects') return <span className="badge-gray whitespace-nowrap">{r.status}</span>;
  return (
    <div className="text-sm min-w-[200px] max-w-xs break-words">
      {tab === 'history' && <div><span className={PAST[r.status]?.[1]}>{PAST[r.status]?.[0]}</span></div>}
      {r.reason && <div className="font-medium">{r.reason_label}</div>}
      {r.note && <div>{r.note}</div>}
      {r.reopen_date && <div>Dự kiến mở lại {formatDate(r.reopen_date)}</div>}
      <div className="text-xs text-gray-500">
        {r.requested_name || 'Không rõ'}, {formatDate(r.requested_at)}
        {r.decided_at && r.decided_name !== r.requested_name && <> · {r.status === 'tu_choi' ? 'không duyệt' : 'duyệt'}: {r.decided_name}, {formatDate(r.decided_at)}</>}
      </div>
      {r.decide_note && <div className="text-xs text-gray-600">Quản lý ghi: {r.decide_note}</div>}
      {r.status === 'mo_lai' && <div className="text-xs text-gray-500">Mở lại {formatDate(r.ended_at)}: {WHY[r.ended_why] || r.ended_name || 'Không rõ'}</div>}
    </div>
  );
}

export default function StoreClosures() {
  const { user, canManage } = useAuth();
  const refresh = useClosureRefresh();
  const [tab, setTab] = useState('suspects');
  const [f, setF] = useState({ rep: '', chain: '' });
  const [q, setQ] = useState('');
  const [closing, setClosing] = useState(null);
  const [hist, setHist] = useState(null);
  const [contact, setContact] = useState(null);
  const [busy, setBusy] = useState(null);
  const { data, isLoading, error } = useQuery({ queryKey: ['bi-closures', f, q], queryFn: () => biApi.closures({ rep: f.rep || undefined, chain: f.chain || undefined, q: q || undefined }) });
  const rows = data?.[tab] || [];

  const act = async (key, fn, done) => {
    setBusy(key);
    try { await fn(); toast.success(done); } catch (x) { toast.error(x.message || 'Không lưu được'); } finally { setBusy(null); refresh(); }
  };
  const keep = (r) => act(r.store_code, () => biApi.keepStore(r.store_code), `Đã ghi nhận còn hoạt động, ${data.keep_days} ngày sau mới hỏi lại`);
  const reject = (r) => {
    const note = window.prompt('Lý do không duyệt (gửi lại cho sale):', '');
    if (note !== null) act(r.id, () => biApi.closureAction(r.id, 'reject', note), 'Đã từ chối đề xuất');
  };
  const hint = {
    suspects: `Quá ${data?.suspect_days || 90} ngày không mua, tính đến ${formatDate(data?.as_of)}. Gọi hỏi một lần rồi chọn "Đánh dấu ngừng" hoặc "Còn hoạt động".`,
    pending: canManage ? 'Duyệt thì điểm bán thôi được nhắc đơn và gợi ý SKU. Không duyệt thì vẫn nhắc như thường.' : 'Quản lý sẽ duyệt các đề xuất này.',
    closed: 'Không nhắc đơn, không gợi ý SKU. Khi BI có đơn mới hoặc tới ngày dự kiến, điểm tự mở lại và sale nhận một việc gọi.',
    history: '200 lần xử lý gần nhất.',
  }[tab];
  const empty = { suspects: 'Không có điểm bán nào nghi đã ngừng.', pending: 'Không có đề xuất nào chờ duyệt.', closed: 'Chưa có điểm bán nào được đánh dấu ngừng.', history: 'Chưa có lịch sử.' }[tab];

  return (
    <div className="space-y-4">
      <div className="page-header"><div>
        <h1 className="page-title">⛔ Điểm bán ngừng</h1>
        <p className="text-xs text-gray-500 mt-1">Đánh dấu điểm bán đã ngừng hoạt động để sale không bị nhắc gọi nữa. Doanh thu cũ và công nợ vẫn giữ.</p>
      </div></div>

      <div className="card"><div className="flex flex-wrap gap-2 items-center">
        {TABS.map(([k, label]) => <button key={k} onClick={() => setTab(k)} className={`btn-sm ${tab === k ? 'btn-primary' : 'btn-secondary'}`}>{label}{data && k !== 'history' ? ` (${data[k].length})` : ''}</button>)}
        <StoreFilters value={f} onChange={setF} />
        <input className="input w-auto" placeholder="Tìm điểm bán..." value={q} onChange={e => setQ(e.target.value)} />
      </div></div>

      {error ? <p className="text-sm text-red-600">Không tải được: {error.message}</p> : isLoading ? <p className="text-sm text-gray-400">Đang tải...</p> : data.unlinked ? (
        <div className="card p-8 text-center text-gray-500 text-sm">Tài khoản chưa liên kết với sale trong BI. Nhờ Admin liên kết ở trang KPI Sale.</div>
      ) : (
        <>
          <p className="text-sm text-gray-600">{hint}</p>
          {rows.length === 0 ? <div className="card p-8 text-center text-gray-500 text-sm">{empty}</div> : (
            <div className="table-container bg-white rounded-xl border border-gray-200">
              <table className="table">
                <thead><tr><th>Điểm bán</th><th>Hệ thống</th><th>Sale</th><th>Đơn cuối</th><th className="text-right">Doanh thu 12T</th><th className="text-right">Công nợ</th><th>{tab === 'suspects' ? 'Trạng thái' : 'Lý do'}</th>{tab !== 'history' && <th>Thao tác</th>}</tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id || r.store_code}>
                      <td><div className="font-medium">{r.store_name}</div><div className="text-xs font-mono text-gray-500">{r.store_code}</div>
                        <div className="flex gap-3 text-xs whitespace-nowrap">
                          <button className="text-primary-700 hover:underline" onClick={() => setHist(r)}>Ghi chú, đơn cũ</button>
                          <button className={r.contacts ? 'text-primary-700 hover:underline' : 'text-red-600 hover:underline'} onClick={() => setContact(r)}>{r.contacts ? `SĐT (${r.contacts})` : 'Thêm SĐT'}</button>
                        </div></td>
                      <td><span className="badge-teal">{r.chain || '—'}</span></td>
                      <td className="text-sm">{r.rep_name || '(Chưa gán)'}</td>
                      <td className="whitespace-nowrap">{formatDate(r.last_order)}{r.days_since !== null && <div className="text-xs text-gray-500">{r.days_since} ngày</div>}</td>
                      <td className="text-right whitespace-nowrap">{r.revenue_12m === null ? '—' : formatShortMoney(r.revenue_12m)}</td>
                      <td className={`text-right whitespace-nowrap ${r.debt?.overdue > 0 ? 'text-red-600' : ''}`}>{r.debt?.total ? <>{formatShortMoney(r.debt.total)}{r.debt.overdue > 0 && <div className="text-xs">quá hạn {formatShortMoney(r.debt.overdue)}</div>}</> : '—'}</td>
                      <td><Detail r={r} tab={tab} /></td>
                      {tab !== 'history' && <td><div className="flex flex-wrap gap-2 min-w-[150px]">
                        {tab === 'suspects' && <><button className="btn-primary btn-sm" onClick={() => setClosing(r)}>Đánh dấu ngừng</button><button className="btn-secondary btn-sm" disabled={busy === r.store_code} onClick={() => keep(r)}>Còn hoạt động</button></>}
                        {tab === 'pending' && canManage && <><button className="btn-primary btn-sm" disabled={busy === r.id} onClick={() => act(r.id, () => biApi.closureAction(r.id, 'approve'), 'Đã duyệt ngừng')}>Duyệt</button><button className="btn-secondary btn-sm" disabled={busy === r.id} onClick={() => reject(r)}>Không duyệt</button></>}
                        {tab === 'pending' && !canManage && r.requested_by === user?.user_id && <button className="btn-secondary btn-sm" disabled={busy === r.id} onClick={() => act(r.id, () => biApi.closureAction(r.id, 'cancel'), 'Đã rút đề xuất')}>Rút đề xuất</button>}
                        {tab === 'closed' && (canManage ? <button className="btn-secondary btn-sm" disabled={busy === r.id} onClick={() => act(r.id, () => biApi.closureAction(r.id, 'reopen'), 'Đã mở lại điểm bán')}>Mở lại</button> : <span className="text-xs text-gray-500">Nhờ quản lý nếu cần mở lại</span>)}
                      </div></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {closing && <ClosureModal store={closing} reasons={data?.reasons} onClose={() => setClosing(null)} />}
      <Modal open={!!hist} onClose={() => setHist(null)} title={hist ? `Ghi chú và đơn cũ: ${hist.store_name}` : ''} size="xl">
        {hist && <div className="space-y-4"><StoreNotes code={hist.store_code} /><StoreCare code={hist.store_code} /><OrderHistory code={hist.store_code} /></div>}
      </Modal>
      {contact && <StoreContactsModal store={contact} onClose={() => { setContact(null); refresh(); }} />}
    </div>
  );
}
