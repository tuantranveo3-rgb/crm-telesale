import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import StoreContactsModal from '../components/StoreContactsModal';
import StoreFilters from '../components/StoreFilters';
import { StoreNotes, OrderHistory, CoverageText } from '../components/StoreOrders';
import { StoreCare } from '../components/StoreCare';
import { ClosureFields, useClosureRefresh } from '../components/StoreClosure';
import { formatDate, formatShortMoney } from '../utils/constants';

const TABS = [
  { key: 'today', label: 'Hôm nay' },
  { key: 'open', label: 'Tất cả việc đang mở' },
  { key: 'Đã ra đơn', label: 'Đã ra đơn' },
  { key: 'Đã đóng', label: 'Đã đóng' },
  { key: 'all', label: 'Lịch sử' },
];
const CLS_BADGE = { A: 'badge-red', B: 'badge-yellow', C: 'badge-gray' };
const CLS_TIP = 'Hạng theo doanh thu 12 tháng: A = nhóm tạo 80% doanh thu, B = 15% kế tiếp, C = còn lại';
const STATUS_BADGE = { 'Mới': 'badge-red', 'Đã liên hệ': 'badge-yellow', 'Đã ra đơn': 'badge-green', 'Đã đóng': 'badge-gray', 'Bỏ qua': 'badge-gray' };
const today = () => new Date().toISOString().slice(0, 10);

function LogForm({ task, results, reasons, onDone }) {
  const { canManage } = useAuth();
  const refreshClosures = useClosureRefresh();
  const [closure, setClosure] = useState({ reason: '', reopen_date: '' });
  const [result, setResult] = useState('hen_dat');
  const [note, setNote] = useState('');
  const [callback, setCallback] = useState('');
  const [busy, setBusy] = useState(false);
  const closing = result === 'dong_cua' && !task.closure;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await biApi.logTask(task.id, { result, note, callback_date: result === 'goi_lai' ? callback : null, closure: closing ? { reason: closure.reason, reopen_date: closure.reopen_date || null } : undefined });
      toast.success(closing && !canManage ? 'Đã ghi kết quả, chờ quản lý duyệt ngừng' : 'Đã ghi kết quả'); if (closing) refreshClosures(); onDone();
    } catch (x) { toast.error(x.message || 'Không lưu được'); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="mt-3 grid grid-cols-1 md:grid-cols-4 gap-2 bg-gray-50 rounded p-3">
      <select className="input" value={result} onChange={e => setResult(e.target.value)}>
        {Object.entries(results).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      {result === 'goi_lai' ? <input type="date" className="input" min={today()} value={callback} onChange={e => setCallback(e.target.value)} required /> : <div />}
      <input className="input" placeholder={closing && closure.reason === 'khac' ? 'Ghi rõ lý do' : 'Ghi chú (tuỳ chọn)'} required={closing && closure.reason === 'khac'} value={note} onChange={e => setNote(e.target.value)} />
      <button className="btn-primary btn-sm" disabled={busy}>{busy ? 'Đang lưu...' : 'Lưu kết quả'}</button>
      {closing && <div className="md:col-span-4 grid grid-cols-1 md:grid-cols-2 gap-2"><ClosureFields reasons={reasons} value={closure} onChange={setClosure} /></div>}
      <p className="md:col-span-4 text-xs text-gray-500">{result === 'dong_cua' ? (canManage ? 'Điểm bán được đánh dấu ngừng ngay và không bị nhắc nữa. ' : 'Việc này đóng lại và gửi quản lý duyệt. Trong lúc chờ, điểm bán không bị nhắc thêm.') : 'Khi BI ghi nhận đơn mới của điểm bán sau ngày nhắc, việc này tự chuyển sang "Đã ra đơn".'}</p>
    </form>
  );
}

const SHIP_LABEL = { on_time: 'Đúng hạn', late_carrier: 'NT giao trễ', late_internal: 'Trễ (chọn DV chưa phù hợp)', pending: 'Đang giao' };

function Brief({ code }) {
  const { data, isLoading } = useQuery({ queryKey: ['bi-brief', code], queryFn: () => biApi.storeBrief(code) });
  if (isLoading) return <p className="text-xs text-gray-400 mt-3">Đang tải thông tin đơn...</p>;
  if (!data) return null;
  const { store: s, shipments, debt } = data;
  return (
    <div className="mt-3 rounded border border-primary-100 bg-primary-50/40 p-3 text-sm space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div><div className="text-xs text-gray-500">Đơn gần nhất</div><div className="font-medium">{formatDate(s.last_order)}</div><div className="text-xs text-gray-400">{s.days_since} ngày trước</div></div>
        <div><div className="text-xs text-gray-500">Nhịp đặt</div><div className="font-medium">{s.cycle_days ? `~${Math.round(s.cycle_days)} ngày/đơn` : '—'}</div><div className="text-xs text-gray-400">{s.orders_12m} đơn / 12 tháng</div></div>
        <div><div className="text-xs text-gray-500">Doanh thu TB 6 tháng</div><div className="font-medium">{formatShortMoney(s.avg_month_6m)}/tháng</div><div className="text-xs text-gray-400">{s.trend_pct != null ? `xu hướng 3T ${s.trend_pct >= 0 ? '▲' : '▼'} ${Math.abs(s.trend_pct)}%` : ''}</div></div>
        <div><div className="text-xs text-gray-500">Công nợ</div><div className={`font-medium ${debt?.overdue > 0 ? 'text-red-600' : ''}`}>{debt ? formatShortMoney(debt.total) : 'Không có'}</div>{debt?.overdue > 0 && <div className="text-xs text-red-600">quá hạn {formatShortMoney(debt.overdue)}</div>}</div>
      </div>
      <StoreNotes code={code} />
      <StoreCare code={code} />
      <OrderHistory code={code} />
      <div>
        <div className="text-xs font-medium text-gray-600 mb-1">Vận đơn gần đây</div>
        {shipments.length === 0 ? <p className="text-xs text-gray-400">Chưa có vận đơn khớp với điểm bán này.</p> : (
          <div className="table-container"><table className="table"><thead><tr><th>Ngày gửi</th><th>PO</th><th>Mã vận đơn</th><th>Kết quả</th></tr></thead>
            <tbody>{shipments.map(h => <tr key={h.tracking_code}><td>{formatDate(h.ship_date)}</td><td>{h.po_ref || '—'}</td><td className="font-mono text-xs">{h.tracking_code}</td><td className={h.outcome?.startsWith('late') ? 'text-red-600' : ''}>{SHIP_LABEL[h.outcome] || h.status_raw || '—'}{h.delivered_date ? ` · giao ${formatDate(h.delivered_date)}` : ''}</td></tr>)}</tbody></table></div>
        )}
      </div>
    </div>
  );
}

function TaskCard({ t, results, reasons, onChanged, onContacts }) {
  const [logging, setLogging] = useState(false);
  const [brief, setBrief] = useState(false);
  const isOpen = t.status === 'Mới' || t.status === 'Đã liên hệ';
  const dismiss = async () => {
    if (!window.confirm('Bỏ qua việc nhắc này?')) return;
    try { await biApi.dismissTask(t.id); onChanged(); } catch (x) { toast.error(x.message || 'Không lưu được'); }
  };
  return (
    <div className="card p-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold">{t.store_name}</span>
            <span className={CLS_BADGE[t.cls]} title={CLS_TIP}>Hạng {t.cls}</span>
            <span className="badge-teal">{t.chain}</span>
            {t.kind === 'cham_soc' && <span className="badge-blue">Chăm sóc</span>}
            <span className={STATUS_BADGE[t.status] || 'badge-gray'}>{t.status}</span>
            {t.closure && <span className="badge-gray" title={t.closure.reason_label}>{t.closure.status === 'cho_duyet' ? 'Chờ duyệt ngừng' : 'Ngừng hoạt động'}</span>}
            {t.overdue_callback && <span className="badge-red">Đến hẹn gọi lại</span>}
          </div>
          <div className="text-xs text-gray-500 mt-1">
            <span className="font-mono">{t.store_code}</span> · Sale: <strong>{t.rep_name || '(Chưa gán)'}</strong> · Nhắc từ {formatDate(t.created_date)}
          </div>
        </div>
        <div className="text-right text-xs text-gray-500" title="Đơn trung bình × số kỳ đặt đã lỡ (tối đa 3 kỳ)">
          {t.kind !== 'cham_soc' && isOpen && <div>Có thể mất <strong className="text-base text-red-600">{formatShortMoney(t.at_risk)}</strong></div>}
          <div>Đơn TB {formatShortMoney(t.avg_order)} · DT 12T {formatShortMoney(t.revenue_12m)}</div>
        </div>
      </div>

      <p className="text-sm mt-2">{t.reason}</p>
      {t.debt && t.debt.overdue > 0 && <p className="text-xs text-red-600 mt-1">⚠ Nợ quá hạn {formatShortMoney(t.debt.overdue)} (tổng nợ {formatShortMoney(t.debt.total)}){t.debt_first ? ' — lớn hơn một đơn trung bình, nên hỏi kế toán về công nợ trước khi chốt đơn.' : '.'}</p>}
      {t.hints && (t.hints.slow.length > 0 || t.hints.missing.length > 0) && (
        <div className="text-xs text-gray-600 mt-2 space-y-0.5">
          {t.hints.slow.length > 0 && <div>🐢 SKU sắp mất: {t.hints.slow.map(s => `${s.sku} (bỏ qua ${s.skipped} đơn)`).join(', ')}</div>}
          {t.hints.missing.length > 0 && <div>➕ SKU nên chào thêm: {t.hints.missing.map(s => s.sku).join(', ')}</div>}
        </div>
      )}

      {t.coverage && <p className="text-sm mt-2">Đang bán <CoverageText c={t.coverage} />{t.coverage.system !== null && ' so với hệ thống'}</p>}
      {t.last_note && <p className="text-sm mt-2 rounded bg-amber-50 px-2 py-1 break-words">Ghi chú: {t.last_note.note} <span className="text-xs text-gray-500">({t.last_note.author || 'Không rõ'}, {formatDate(t.last_note.created_at)}{t.last_note.n > 1 ? `, còn ${t.last_note.n - 1} ghi chú khác` : ''})</span></p>}

      <div className="mt-3 flex items-center gap-2 flex-wrap">
        {t.contacts.length ? t.contacts.map(c => (
          <a key={c.id} href={`tel:${c.phone}`} onClick={() => setBrief(true)} className="inline-flex items-center gap-1 rounded-full border border-primary-200 bg-primary-50 px-3 py-1 text-sm text-primary-700 hover:bg-primary-100">
            📞 {c.phone}{c.name ? ` · ${c.name}` : ''}{c.is_primary ? ' ★' : ''}
          </a>
        )) : <span className="text-xs text-red-500">Chưa có SĐT của điểm bán này</span>}
        <button className="text-xs text-primary-600" onClick={() => onContacts(t)}>{t.contacts.length ? 'Sửa SĐT' : '＋ Thêm SĐT'}</button>
      </div>

      <div className="mt-2"><button className="text-xs text-primary-600" onClick={() => setBrief(!brief)}>{brief ? '▾ Ẩn ghi chú, viếng thăm và lịch sử đơn' : '▸ Ghi chú, viếng thăm, hình và lịch sử đơn'}</button></div>
      {brief && <Brief code={t.store_code} />}

      {t.result && (
        <p className="text-xs text-gray-500 mt-2">
          Kết quả gần nhất: <strong>{results[t.result] || t.result}</strong>{t.note ? ` — ${t.note}` : ''}{t.callback_date ? ` · hẹn gọi lại ${formatDate(t.callback_date)}` : ''}
        </p>
      )}
      {t.status === 'Đã ra đơn' && <p className="text-xs text-green-700 mt-2">✅ BI ghi nhận đơn ngày {formatDate(t.order_date)}.</p>}

      {isOpen && (
        <div className="mt-3 flex gap-2">
          <button className="btn-primary btn-sm" onClick={() => setLogging(!logging)}>{logging ? 'Đóng' : '📝 Ghi kết quả cuộc gọi'}</button>
          <button className="btn-secondary btn-sm" onClick={dismiss}>Bỏ qua</button>
        </div>
      )}
      {logging && <LogForm task={t} results={results} reasons={reasons} onDone={() => { setLogging(false); onChanged(); }} />}
    </div>
  );
}

function LoopStats() {
  const { data } = useQuery({ queryKey: ['bi-loop-stats'], queryFn: () => biApi.loopStats(60) });
  if (!data || !data.total.total) return null;
  const T = data.total;
  return (
    <div className="card p-4">
      <div className="font-semibold text-sm mb-2">Hiệu quả vòng nhắc đơn — {data.days} ngày gần nhất</div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-3">
        <div><div className="text-xs text-gray-500">Việc nhắc</div><div className="text-xl font-semibold">{T.total}</div></div>
        <div><div className="text-xs text-gray-500">Đã gọi</div><div className="text-xl font-semibold">{T.contacted}</div></div>
        <div><div className="text-xs text-gray-500">Ra đơn</div><div className="text-xl font-semibold text-green-700">{T.ordered}</div></div>
        <div><div className="text-xs text-gray-500">Ra đơn khi có gọi</div><div className="text-xl font-semibold">{T.contacted >= 30 ? `${T.rate_contacted}%` : '—'}</div></div>
        <div><div className="text-xs text-gray-500">Ra đơn khi không gọi</div><div className="text-xl font-semibold">{T.rate_not_contacted != null ? `${T.rate_not_contacted}%` : '—'}</div></div>
      </div>
      <p className="text-xs text-gray-500 mb-3">{T.contacted < 30 ? `Mới có ${T.contacted} việc được gọi, cần ít nhất 30 để so sánh có ý nghĩa.` : 'Chênh lệch giữa hai tỷ lệ cho biết việc gọi có tác dụng hay không. Sale thường gọi điểm lớn trước, nên hai nhóm không hoàn toàn giống nhau.'}</p>
      <div className="table-container">
        <table className="table">
          <thead><tr><th>Sale</th><th className="text-right">Việc nhắc</th><th className="text-right">Còn mở</th><th className="text-right">Đã gọi</th><th className="text-right">Ra đơn</th><th className="text-right">Tỷ lệ</th></tr></thead>
          <tbody>
            {data.by_rep.map(r => (
              <tr key={r.rep || 'none'}><td>{r.rep_name}</td><td className="text-right">{r.total}</td><td className="text-right">{r.open}</td><td className="text-right">{r.contacted}</td><td className="text-right">{r.ordered}</td><td className="text-right">{r.order_rate}%</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function Reminders() {
  const { canManage } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState('today');
  const [f, setF] = useState({ rep: '', chain: '' });
  const [q, setQ] = useState('');
  const [contactTask, setContactTask] = useState(null);
  const [generating, setGenerating] = useState(false);

  const { data, isLoading } = useQuery({ queryKey: ['bi-tasks', tab, f, q], queryFn: () => biApi.tasks({ status: tab, rep: f.rep || undefined, chain: f.chain || undefined, q: q || undefined }) });
  const tasks = data?.data || [];
  const results = data?.results || {};
  const refresh = () => { qc.invalidateQueries({ queryKey: ['bi-tasks'] }); qc.invalidateQueries({ queryKey: ['bi-tasks-summary'] }); qc.invalidateQueries({ queryKey: ['bi-loop-stats'] }); qc.invalidateQueries({ queryKey: ['bi-care'] }); qc.invalidateQueries({ queryKey: ['bi-notes'] }); };

  const generate = async () => {
    setGenerating(true);
    try {
      const p = await biApi.generateTasks(true);
      if (!p.created) { toast(`Không có việc mới (${p.already_open} điểm đã có việc đang mở).`); return; }
      const msg = `Sẽ tạo ${p.created} việc nhắc đơn cho điểm bán Đến hạn/Trễ đơn${p.no_owner ? ` (${p.no_owner} điểm chưa có sale phụ trách)` : ''}. Tiếp tục?`;
      if (!window.confirm(msg)) return;
      const r = await biApi.generateTasks(false);
      toast.success(`Đã tạo ${r.created} việc nhắc đơn`); refresh();
    } catch (x) { toast.error(x.message || 'Lỗi'); } finally { setGenerating(false); }
  };

  const callbackDue = tasks.filter(t => t.overdue_callback).length;
  const noPhone = tasks.filter(t => (t.status === 'Mới' || t.status === 'Đã liên hệ') && !t.contacts.length).length;

  return (
    <div className="space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title">☎️ Nhắc đơn điểm bán MT</h1>
          <p className="text-xs text-gray-500 mt-1">Điểm bán đến hạn / trễ đơn theo nhịp đặt → giao đúng sale phụ trách → gọi theo SĐT điểm bán → ghi kết quả → hệ thống đo xem đã ra đơn chưa.</p>
        </div>
        {canManage && <button onClick={generate} disabled={generating} className="btn-primary btn-sm">{generating ? 'Đang xử lý...' : '🔔 Sinh việc nhắc đơn'}</button>}
      </div>

      <div className="card">
        <div className="flex flex-wrap gap-2 items-center">
          {TABS.map(t => <button key={t.key} onClick={() => setTab(t.key)} className={`btn-sm ${tab === t.key ? 'btn-primary' : 'btn-secondary'}`}>{t.label}</button>)}
          <StoreFilters value={f} onChange={setF} />
          <input className="input w-auto" placeholder="Tìm điểm bán..." value={q} onChange={e => setQ(e.target.value)} />
          <span className="text-xs text-gray-500 ml-auto">{tasks.length} việc{callbackDue ? ` · ${callbackDue} đến hẹn gọi lại` : ''}{(tab === 'open' || tab === 'today') && noPhone ? ` · ${noPhone} chưa có SĐT` : ''}</span>
        </div>
      </div>

      {tab === 'today' && tasks.length > 0 && <p className="text-xs text-gray-500">Mỗi sale tối đa {data?.quota} việc một ngày. Đến hẹn gọi lại xếp trước, sau đó theo số tiền có thể mất.</p>}

      {isLoading ? <p className="text-sm text-gray-400">Đang tải...</p> : tasks.length === 0 ? (
        <div className="card p-8 text-center text-gray-400 text-sm">
          {tab === 'today' && canManage ? 'Hôm nay không còn việc cần gọi. Bấm "Sinh việc nhắc đơn" để kiểm tra điểm bán mới đến hạn.' : tab === 'open' || tab === 'today' ? (canManage ? 'Chưa có việc nhắc nào. Bấm "Sinh việc nhắc đơn" để tạo từ điểm bán đến hạn/trễ đơn.' : 'Hiện không có việc nhắc nào cho bạn. (Nếu bạn là sale, nhờ Admin liên kết tài khoản với sale trong BI ở trang KPI Sale.)') : 'Không có dữ liệu'}
        </div>
      ) : (
        <div className="space-y-3">
          {tasks.map(t => <TaskCard key={t.id} t={t} results={results} reasons={data?.close_reasons} onChanged={refresh} onContacts={setContactTask} />)}
        </div>
      )}
      {canManage && <LoopStats />}
      {contactTask && <StoreContactsModal store={{ store_code: contactTask.store_code, store_name: contactTask.store_name }} onClose={() => { setContactTask(null); refresh(); }} />}
    </div>
  );
}
