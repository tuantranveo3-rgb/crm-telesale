import { useQuery } from '@tanstack/react-query';
import { biApi } from '../api';
import { useAuth } from '../context/AuthContext';

/** Bộ lọc sale + hệ thống dùng chung. value = { rep, chain }. Sale chỉ thấy hệ thống của điểm mình phụ trách;
 *  all = trang cho mọi người xem tất cả điểm bán, nên ai cũng lọc được theo sale. */
export default function StoreFilters({ value, onChange, all = false }) {
  const { canManage } = useAuth();
  const full = all || canManage;
  const { data } = useQuery({ queryKey: ['bi-filters', full], queryFn: () => biApi.filters(full), staleTime: 300000 });
  const { rep, chain } = value;
  const count = (c, r = rep) => (r ? c.reps[r] || 0 : c.stores);
  const chains = (data?.chains || []).filter(c => count(c) > 0);
  const setRep = (r) => {
    const cur = (data?.chains || []).find(c => c.chain === chain);
    onChange({ rep: r, chain: cur && count(cur, r) ? chain : '' });   // sale mới không có hệ thống đang chọn thì bỏ chọn
  };
  return (
    <>
      {full && (
        <select className="input w-auto max-w-full" aria-label="Lọc theo sale" value={rep} onChange={e => setRep(e.target.value)}>
          <option value="">Tất cả sale</option>
          {(data?.reps || []).map(r => <option key={r.code} value={r.code}>{r.name}</option>)}
          <option value="__none">(Chưa gán sale)</option>
        </select>
      )}
      <select className="input w-auto max-w-full" aria-label="Lọc theo hệ thống" value={chain} onChange={e => onChange({ rep, chain: e.target.value })}>
        <option value="">Tất cả hệ thống ({chains.length})</option>
        {chains.map(c => <option key={c.chain} value={c.chain}>{c.chain} ({count(c)} điểm)</option>)}
      </select>
    </>
  );
}
