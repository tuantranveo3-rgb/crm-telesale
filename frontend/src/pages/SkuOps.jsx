import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatShortMoney } from '../utils/constants';

const PAGE = 20;
const ease = (r) => r >= 0.45 ? ['Dễ', 'badge-green'] : r >= 0.2 ? ['Vừa', 'badge-yellow'] : ['Khó', 'badge-gray'];

function SkuLine({ store, k, tab }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [label, badge] = ease(k.rate);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  const run = async (fn, ok) => {
    setBusy(true);
    try { await fn(store.store_code, k.sku); toast.success(ok); await qc.invalidateQueries({ queryKey: ['bi-sku-ops'] }); }
    catch (e) { toast.error(e.message || 'Không lưu được'); } finally { setBusy(false); }
  };
  const action = k.offered_date
    ? <span className="text-xs text-green-700">✓ Đã chào {formatDate(k.offered_date)}{String(k.offered_date).slice(0, 10) === today && <button className="ml-2 text-gray-500 underline" disabled={busy} onClick={() => run(biApi.undoOfferSku, 'Đã bỏ ghi nhận')}>Bỏ</button>}</span>
    : <button className="btn-secondary btn-sm" disabled={busy} onClick={() => run(biApi.offerSku, `Đã ghi nhận chào ${k.sku}`)}>Đã chào</button>;
  return (
    <tr>
      <td><span className="font-medium">{k.sku}</span><div className="text-xs text-gray-400">{k.name}</div></td>
      <td className="text-sm">{tab === 'risk' ? <>Bỏ qua <strong>{k.skipped}</strong> đơn liền, mua lần cuối {formatDate(k.last_date)}</> : <>{k.selling}/{k.total} điểm cùng chuỗi đang bán{k.bought_before ? ', điểm này từng mua' : ''}</>}<div className="sm:hidden mt-1">{action}</div></td>
      {tab === 'add' && <td><span className={badge} title={`Trước đây khoảng ${Math.round(k.rate * 100)}% điểm tương tự tự nhập trong 90 ngày`}>{label}</span></td>}
      <td className="text-right whitespace-nowrap font-medium">{formatShortMoney(k.value)}</td>
      <td className="hidden sm:table-cell text-right whitespace-nowrap">{action}</td>
    </tr>
  );
}

export default function SkuOps() {
  const { canManage } = useAuth();
  const [tab, setTab] = useState('risk');
  const [rep, setRep] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const { data: d, isLoading, error } = useQuery({ queryKey: ['bi-sku-ops', rep], queryFn: () => biApi.skuOps(rep || undefined), placeholderData: p => p });
  const pick = (f) => { f(); setLimit(PAGE); };
  const s = q.trim().toLowerCase();
  const rows = (d?.[tab] || []).filter(r => !s || `${r.store_name} ${r.store_code} ${r.chain} ${r.skus.map(k => k.sku).join(' ')}`.toLowerCase().includes(s));
  const st = d?.stats;

  return (
    <div className="space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title">🧩 SKU cần chào</h1>
          {d?.as_of && <p className="text-xs text-gray-500 mt-1">Số liệu BI đến ngày {formatDate(d.as_of)}. Giá trị là doanh thu ước tính mỗi quý.</p>}
        </div>
        {canManage && <select className="input w-auto" value={rep} onChange={e => pick(() => setRep(e.target.value))}>
          <option value="">Tất cả sale</option>{(d?.reps || []).map(r => <option key={r.code} value={r.code}>{r.name}</option>)}
        </select>}
      </div>

      {isLoading ? <p className="text-sm text-gray-400">Đang tải...</p>
        : error ? <div className="card p-6 text-sm text-red-600">Không tải được danh sách: {error.message}</div>
        : d.unlinked ? <div className="card p-6 text-sm text-gray-600">Tài khoản của bạn chưa liên kết với sale trong BI. Nhờ Admin gắn ở trang KPI Sale.</div>
        : (
          <>
            {st && st.offered > 0 && (
              <div className="card p-4 text-sm">
                Đã chào <strong>{st.offered}</strong> SKU, khách đã nhập <strong>{st.bought}</strong>.{' '}
                <span className="text-gray-500">{st.mature >= 30 ? `Tính trên ${st.mature} lượt đã đủ 90 ngày: ${st.mature_rate}% được nhập, trong khi điểm tương tự tự nhập khoảng ${st.base_rate}%.` : `Cần ít nhất 30 lượt chào đã đủ 90 ngày để biết chào có tác dụng không (hiện có ${st.mature}).`}</span>
              </div>
            )}
            <div className="card p-4 flex flex-wrap items-center gap-2">
              {[['risk', 'Sắp mất'], ['add', 'Chào thêm']].map(([k, l]) => <button key={k} className={tab === k ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => pick(() => setTab(k))}>{l} ({d[k].length} điểm bán)</button>)}
              <input className="input w-56" placeholder="Tìm điểm bán, chuỗi, SKU..." value={q} onChange={e => pick(() => setQ(e.target.value))} />
            </div>
            <p className="text-xs text-gray-500">{tab === 'risk'
              ? 'Điểm vẫn đặt hàng nhưng bỏ qua SKU quen mua hơn 6 đơn liền. Trước đây chỉ 47% trường hợp như vậy mua lại trong 60 ngày, SKU vẫn mua đều là 80%.'
              : 'SKU chuỗi có niêm yết (hoặc nhiều điểm cùng chuỗi bán) mà điểm này chưa có. Xếp theo giá trị và độ dễ; mỗi điểm tối đa 8 SKU.'}</p>
            {tab === 'risk' && d.chain_wide.length > 0 && (
              <div className="card border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
                <strong>Hỏi thu mua chuỗi:</strong> phần lớn điểm trong chuỗi cùng bỏ các mã này, có thể chuỗi đã ngừng. {d.chain_wide.map(w => `${w.sku} ở ${w.chain} (${w.stores} điểm, ${formatShortMoney(w.value)})`).join('; ')}.
              </div>
            )}
            {rows.length === 0 && <div className="card p-6 text-sm text-gray-500">{s ? 'Không tìm thấy điểm bán hoặc SKU phù hợp.' : 'Không có SKU nào cần chào.'}</div>}
            {rows.slice(0, limit).map(r => (
              <div key={r.store_code} className="card p-4">
                <div className="flex justify-between gap-3">
                  <div><div className="font-semibold">{r.store_name}</div><div className="text-xs text-gray-500">{r.store_code} · {r.chain} · {r.rep_name || <span className="text-red-500">Chưa gán sale</span>}</div></div>
                  <div className="text-right text-xs text-gray-500">{tab === 'risk' ? 'Có thể mất' : 'Tiềm năng'}<div className={`text-base font-semibold ${tab === 'risk' ? 'text-red-600' : 'text-green-700'}`}>{formatShortMoney(r.value)}/quý</div></div>
                </div>
                <div className="table-container mt-2"><table className="table">
                  <thead><tr><th>SKU</th><th>Tình trạng</th>{tab === 'add' && <th>Độ dễ</th>}<th className="text-right">Giá trị/quý</th><th className="hidden sm:table-cell"></th></tr></thead>
                  <tbody>{r.skus.map(k => <SkuLine key={k.sku} store={r} k={k} tab={tab} />)}</tbody>
                </table></div>
              </div>
            ))}
            {rows.length > limit && <button className="btn-secondary w-full" onClick={() => setLimit(limit + PAGE)}>Xem thêm ({rows.length - limit} điểm bán)</button>}
          </>
        )}
    </div>
  );
}
