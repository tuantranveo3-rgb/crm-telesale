import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { biApi } from '../api';
import { PAGE, monthLabel, int, has, Card, Buttons, More, Gate, useReport, ExportButton } from './ReportParts';
import { formatDate } from '../utils/constants';

const thang = (ym) => `tháng ${Number(ym.slice(5))}`;

/** Một đợt hình. Hình không mở được thì bỏ khỏi hàng và báo một dòng, không để ô trống. */
function PhotoSet({ p }) {
  const [broken, setBroken] = useState([]);
  const ok = p.urls.filter(u => !broken.includes(u));
  return (
    <div>
      <div className="text-xs text-gray-500 mb-1">Hình ngày {formatDate(p.day)}{p.rep_name && `, ${p.rep_name}`}</div>
      {ok.length > 0 && <div className="flex flex-wrap gap-2">{ok.map((u, k) => (
        <a key={u} href={u} target="_blank" rel="noreferrer" title="Mở hình lớn"><img src={u} alt={`Hình trưng bày ${k + 1}, ${p.shop_name}, ngày ${formatDate(p.day)}`} loading="lazy" referrerPolicy="no-referrer" className="w-24 h-24 rounded border border-gray-200 bg-gray-50 object-cover" onError={() => setBroken(b => (b.includes(u) ? b : [...b, u]))} /></a>
      ))}</div>}
      {broken.length > 0 && <p className="text-xs text-amber-700">Không mở được {broken.length} hình: máy chủ lưu hình không phản hồi.</p>}
    </div>
  );
}

/** Các đợt hình trưng bày, mới nhất trước. */
function Photos({ list }) {
  const [all, setAll] = useState(false);
  if (!list.length) return <p className="text-xs text-gray-500">Chưa có hình trưng bày trong 12 tháng.</p>;
  return (
    <div className="space-y-2">
      {(all ? list : list.slice(0, 1)).map((p, i) => (
        <PhotoSet key={`${p.shop}|${p.day}|${i}`} p={p} />
      ))}
      {list.length > 1 && <button className="text-xs text-primary-700 hover:underline" onClick={() => setAll(!all)}>{all ? 'Chỉ xem đợt mới nhất' : `Xem ${list.length - 1} đợt trước`}</button>}
    </div>
  );
}

const VisitDays = ({ list }) => list.length > 0 && <p className="text-xs text-gray-600">Các lần ghé: {list.map(v => `${formatDate(v.day)}${v.rep_name ? ` (${v.rep_name})` : ''}`).join(', ')}</p>;

/** Lần ghé và hình của một cửa hàng DMS. */
function ShopCare({ shop }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['bi-shop-care', shop], queryFn: () => biApi.shopCare(shop) });
  if (isLoading) return <p className="text-xs text-gray-400">Đang tải...</p>;
  if (error) return <p className="text-xs text-red-600">Không xem được cửa hàng: {error.message}</p>;
  return <div className="space-y-2"><VisitDays list={data.visits} /><Photos list={data.photos} /></div>;
}

const planText = (n, plan) => (plan === null || plan === undefined ? `${n} lần` : `${n}/${plan} lần`);
const Box = ({ label, value, sub }) => <div><div className="text-xs text-gray-500">{label}</div><div className="font-medium text-sm">{value}</div>{sub && <div className="text-xs text-gray-500">{sub}</div>}</div>;

function ChainShops({ shops, month }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const [limit, setLimit] = useState(20);
  const s = q.trim().toLowerCase(), rows = shops.filter(r => has(s, r.name, r.shop, r.rep_name || ''));
  return (
    <div className="space-y-2">
      <input className="input w-full sm:w-64" placeholder="Tìm cửa hàng..." value={q} onChange={e => { setQ(e.target.value); setLimit(20); }} />
      <div className="table-container bg-white" style={{ maxHeight: 360, overflowY: 'auto' }}><table className="table">
        <thead><tr><th>Cửa hàng</th><th>Ghé gần nhất</th><th className="text-right">Trong {thang(month)}</th><th>Hình mới nhất</th></tr></thead>
        <tbody>
          {rows.slice(0, limit).map(r => (
            <Fragment key={r.shop}>
              <tr><td className="min-w-[160px]"><button className="text-left font-medium text-primary-700 hover:underline" aria-expanded={open === r.shop} onClick={() => setOpen(open === r.shop ? '' : r.shop)}>{open === r.shop ? '▾' : '▸'} {r.name}</button>{r.rep_name && <div className="text-xs text-gray-500">{r.rep_name}</div>}</td>
                <td className="whitespace-nowrap">{r.last_visit ? formatDate(r.last_visit) : 'Chưa ghé'}</td><td className="text-right whitespace-nowrap">{planText(r.month_visits, r.plan)}</td><td className="whitespace-nowrap">{r.last_photo ? formatDate(r.last_photo) : '—'}</td></tr>
              {open === r.shop && <tr><td colSpan={4} className="bg-gray-50"><ShopCare shop={r.shop} /></td></tr>}
            </Fragment>
          ))}
          {!rows.length && <tr><td colSpan={4} className="text-center text-gray-500">Không có cửa hàng nào.</td></tr>}
        </tbody>
      </table></div>
      {rows.length > limit && <button className="btn-secondary btn-sm" onClick={() => setLimit(limit + 50)}>Xem thêm ({rows.length - limit} cửa hàng)</button>}
    </div>
  );
}

/** Viếng thăm, hình trưng bày và cuộc gọi của một điểm bán. */
export function StoreCare({ code }) {
  const [open, setOpen] = useState(false);
  const { data: d, isLoading, error } = useQuery({ queryKey: ['bi-care', code], queryFn: () => biApi.storeCare(code) });
  if (isLoading) return <p className="text-xs text-gray-400">Đang tải viếng thăm và hình...</p>;
  if (error) return <p className="text-xs text-red-600">Không xem được viếng thăm và hình: {error.message}</p>;
  const call = (c) => (c.last ? `gần nhất ${formatDate(c.last.day)}${c.last.result ? `: ${c.last.result}` : ''}` : 'chưa ghi cuộc gọi nào');
  return (
    <div className="space-y-2">
      <div className="text-sm font-semibold text-gray-800">Viếng thăm, hình trưng bày, cuộc gọi</div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {d.mode === 'store' && <>
          <Box label="Ghé gần nhất" value={d.last_visit ? formatDate(d.last_visit) : 'Chưa ghé'} sub={!d.last_visit && 'trong 12 tháng'} />
          <Box label={`Ghé trong ${thang(d.month)}`} value={planText(d.month_visits, d.plan)} sub={d.plan === null ? 'BI chưa có kế hoạch' : 'so với kế hoạch'} />
        </>}
        {d.mode === 'chain' && <>
          <Box label={`Hệ thống ${d.chain}, ${thang(d.month)}`} value={`${d.month_shops}/${d.shops.length} cửa hàng đã ghé`} sub={`${d.month_visits} lượt`} />
          <Box label="Ghé gần nhất" value={d.last_visit ? formatDate(d.last_visit) : 'Chưa ghé'} sub="ở một cửa hàng của hệ thống" />
        </>}
        <Box label={`Gọi điểm này, ${d.call_days} ngày`} value={`${d.calls.n} cuộc${d.calls.n ? `, gặp ${d.calls.ok}` : ''}`} sub={call(d.calls)} />
        {d.chain_calls.n > 0 && <Box label={`Gọi người phụ trách ${d.chain}, ${d.call_days} ngày`} value={`${d.chain_calls.n} cuộc, gặp ${d.chain_calls.ok}`} sub={call(d.chain_calls)} />}
      </div>
      {d.mode === 'none' && <p className="text-xs text-gray-500">{d.as_of ? 'BI chưa ghi nhận lần ghé hay hình trưng bày nào cho điểm bán này.' : 'Chưa có dữ liệu viếng thăm. Admin bấm "Đồng bộ từ BI" một lần ở trang Nhịp đặt đơn.'}</p>}
      {d.mode === 'store' && <><VisitDays list={d.visits} /><Photos list={d.photos} /></>}
      {d.mode === 'chain' && <>
        <p className="text-xs text-gray-500">{d.chain} xuất hóa đơn tập trung, còn BI ghi lượt ghé theo từng cửa hàng, nên chỉ xem được theo hệ thống.</p>
        <button className="btn-secondary btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Ẩn danh sách cửa hàng' : `Xem ${d.shops.length} cửa hàng và hình`}</button>
        {open && <ChainShops shops={d.shops} month={d.month} />}
      </>}
      {d.as_of && <p className="text-xs text-gray-500">Viếng thăm trong BI đến {formatDate(d.as_of)}{d.photo_as_of && `, hình đến ${formatDate(d.photo_as_of)}`}. Cuộc gọi lấy từ CRM.</p>}
    </div>
  );
}

/** Một dòng tóm tắt trong bảng điểm bán. */
export function CareText({ c }) {
  if (!c) return null;
  const visit = c.mode === 'store' ? `Ghé ${formatDate(c.last_visit)}` : c.mode === 'chain' ? `Hệ thống: ghé ${c.month_shops} cửa hàng ${thang(c.month)}` : null;
  const parts = [visit, c.calls_30d > 0 && `gọi ${c.calls_30d} lần/30 ngày`].filter(Boolean);
  return parts.length ? <div className="text-xs text-gray-500">{parts.join(', ')}</div> : null;
}

const GROUP_LABEL = { rep: 'Người thực hiện', chain: 'Hệ thống', shop: 'Cửa hàng' };

export function CareReport({ rep, chain, onChain }) {
  const [f, setF] = useState({ month: '', group: rep === '' ? 'rep' : 'chain' });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const params = { ...f, rep, chain }, s = q.trim().toLowerCase();
  const set = (p) => { setF(o => ({ ...o, ...p })); setLimit(PAGE); setOpen(''); };
  return (
    <Gate query={useReport('care', params)}>{(d) => {
      const rows = d.rows.filter(r => has(s, r.name, r.key, r.chain || '', r.rep_name || '')), t = d.total, shop = d.group === 'shop';
      const planCell = (r) => (d.has_plan && r.plan_shops ? `${r.plan_done}/${r.plan_shops}` : '—');
      return (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-center gap-2">
            <select className="input w-auto" aria-label="Tháng" value={d.month} onChange={e => set({ month: e.target.value })}>{d.months.map(k => <option key={k} value={k}>{monthLabel(k)}</option>)}</select>
            <Buttons options={[['rep', 'Theo người thực hiện'], ['chain', 'Theo hệ thống'], ['shop', 'Theo cửa hàng']]} value={d.group} onChange={group => { setQ(''); set({ group }); }} />
            <input className="input w-full sm:w-52" placeholder="Tìm trong bảng..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            <ExportButton type="care" params={{ ...params, month: d.month, group: d.group }} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card label="Lượt ghé" value={int(t.visits)}>{int(t.shops)} cửa hàng{d.running && `, đến ngày ${formatDate(d.as_of)}`}</Card>
            <Card label="Cửa hàng ghé đủ kế hoạch" value={d.has_plan ? `${int(t.plan_done)}/${int(t.plan_shops)}` : '—'}>{d.has_plan ? `${int(t.plan_none)} cửa hàng chưa ghé lần nào` : 'BI chưa có kế hoạch tháng này'}</Card>
            <Card label="Cửa hàng có hình" value={int(t.photo_shops)}>{d.photo_as_of && `hình trong BI đến ${formatDate(d.photo_as_of)}`}</Card>
            <Card label="Cuộc gọi ghi trong CRM" value={int(t.calls)}>{t.calls ? `gặp được ${int(t.calls_ok)}` : 'chưa ghi cuộc nào trong tháng'}</Card>
          </div>
          <div className="table-container bg-white"><table className="table">
            <thead><tr><th>{GROUP_LABEL[d.group]}</th><th className="text-right">Lượt ghé</th>{shop ? <><th className="text-right">Kế hoạch</th><th>Ghé gần nhất</th><th className="text-center">Có hình</th></> : <><th className="text-right">Cửa hàng đã ghé</th><th className="text-right">Ghé đủ kế hoạch</th><th className="text-right">Chưa ghé</th><th className="text-right">Cửa hàng có hình</th></>}<th className="text-right">Cuộc gọi</th></tr></thead>
            <tbody>
              {rows.slice(0, limit).map(r => (
                <Fragment key={r.key}>
                  <tr>
                    <td className="min-w-[170px]">{d.group === 'rep' ? <span className="font-medium">{r.name}</span>
                      : <button className="text-left font-medium text-primary-700 hover:underline" aria-expanded={shop ? open === r.key : undefined} onClick={() => { if (shop) setOpen(open === r.key ? '' : r.key); else { onChain(r.key); setQ(''); set({ group: 'shop' }); } }}>{shop && (open === r.key ? '▾ ' : '▸ ')}{r.name}</button>}
                      {shop && <div className="text-xs text-gray-500">{r.chain}{r.rep_name && `, ${r.rep_name}`}</div>}</td>
                    <td className="text-right font-medium">{int(r.visits)}</td>
                    {shop ? <><td className={`text-right ${d.has_plan && r.visits < r.plan_visits ? 'text-red-600' : ''}`}>{d.has_plan && r.plan_shops ? int(r.plan_visits) : '—'}</td><td className="whitespace-nowrap">{r.last_visit ? formatDate(r.last_visit) : 'Chưa ghé'}</td><td className="text-center">{r.photo_shops ? 'Có' : '—'}</td></>
                      : <><td className="text-right">{int(r.shops)}</td><td className="text-right">{planCell(r)}</td><td className={`text-right ${d.has_plan && r.plan_none ? 'text-red-600' : ''}`}>{d.has_plan && r.plan_shops ? int(r.plan_none) : '—'}</td><td className="text-right">{int(r.photo_shops)}</td></>}
                    <td className="text-right whitespace-nowrap">{r.calls ? <>{int(r.calls)}<div className="text-xs text-gray-500">gặp {int(r.calls_ok)}</div></> : 0}</td>
                  </tr>
                  {shop && open === r.key && <tr><td colSpan={6} className="bg-gray-50"><ShopCare shop={r.key} /></td></tr>}
                </Fragment>
              ))}
              {!rows.length && <tr><td colSpan={7} className="text-center text-gray-500">Không có dòng nào.</td></tr>}
            </tbody>
          </table></div>
          <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
          <p className="text-xs text-gray-500">Lượt ghé tính theo cửa hàng và ngày, một cửa hàng ghé hai lần trong ngày tính một lượt. Cuộc gọi gồm kết quả ghi ở trang Nhắc đơn và trang Cuộc gọi, không tính tin nhắn Zalo.
            {shop && ' Cuộc gọi chỉ gắn được với cửa hàng có mã điểm bán trong CRM.'}{rep !== '' && ' Gồm cửa hàng sale phụ trách và các lượt chính sale đó đi.'}</p>
        </div>
      );
    }}</Gate>
  );
}
