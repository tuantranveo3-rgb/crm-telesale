import { Fragment, useState } from 'react';
import { PAGE, monthLabel, int, has, Card, Buttons, More, Gate, useReport, ExportButton } from './ReportParts';
import { formatDate, formatShortMoney, DELIVERY_OUTCOMES } from '../utils/constants';

const pctText = (v) => (v === null || v === undefined ? '—' : `${v.toLocaleString('vi-VN')}%`);
const MonthSelect = ({ d, onChange }) => <select className="input w-auto" aria-label="Tháng" value={d.month} onChange={e => onChange(e.target.value)}>{d.months.map(k => <option key={k} value={k}>{monthLabel(k)}</option>)}</select>;
const Empty = ({ span, children = 'Không có dòng nào.' }) => <tr><td colSpan={span} className="text-center text-gray-500">{children}</td></tr>;
const Sub = ({ r, rep }) => <div className="text-xs text-gray-500">{r.chain}{rep === '' && ` · ${r.rep_name || 'Chưa gán sale'}`}</div>;

export function TargetsReport({ rep, chain }) {
  const [f, setF] = useState({ month: '', group: rep === '' ? 'rep' : 'chain' });
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const params = { ...f, rep, chain }, s = q.trim().toLowerCase();
  const groups = [...(rep === '' ? [['rep', 'Theo sale']] : []), ['chain', 'Theo hệ thống'], ['store', 'Theo điểm bán']];
  return (
    <Gate query={useReport('targets', params)}>{(d) => {
      const rows = d.rows.filter(r => has(s, r.name, r.key, r.sub)), t = d.total;
      return (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-center gap-2">
            <MonthSelect d={d} onChange={month => setF({ ...f, month })} />
            <Buttons options={groups} value={d.group} onChange={group => { setF({ ...f, group }); setLimit(PAGE); }} />
            <input className="input w-full sm:w-52" placeholder="Tìm trong bảng..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            <ExportButton type="targets" params={{ ...params, month: d.month, group: d.group }} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card label="Chỉ tiêu tháng" value={t.target ? formatShortMoney(t.target) : '—'}>{monthLabel(d.month)}</Card>
            <Card label="Thực hiện" value={formatShortMoney(t.revenue)}>{d.running ? `đến ngày ${formatDate(d.as_of)}` : 'cả tháng'}</Card>
            <Card label="Đạt" value={t.target ? pctText(t.pct) : '—'}>so với chỉ tiêu</Card>
            <Card label={t.gap < 0 ? 'Còn thiếu' : 'Vượt'} value={t.target ? formatShortMoney(Math.abs(t.gap)) : '—'}>{d.rows.filter(r => r.target && r.gap < 0).length} dòng chưa đạt</Card>
          </div>
          <div className="table-container bg-white"><table className="table">
            <thead><tr><th>{{ rep: 'Sale', chain: 'Hệ thống', store: 'Điểm bán' }[d.group]}</th><th className="text-right">Chỉ tiêu</th><th className="text-right">Thực hiện</th><th className="text-right">Đạt</th><th className="text-right">Hơn/thiếu</th></tr></thead>
            <tbody>
              {rows.slice(0, limit).map(r => (
                <tr key={r.key}><td className="min-w-[160px]"><span className="font-medium">{r.name}</span>{r.sub && <div className="text-xs text-gray-500">{r.key} · {r.sub}</div>}</td>
                  <td className="text-right whitespace-nowrap">{r.target ? formatShortMoney(r.target) : <span className="text-xs text-gray-500">Chưa có chỉ tiêu</span>}</td>
                  <td className="text-right whitespace-nowrap font-medium">{formatShortMoney(r.revenue)}</td>
                  <td className="text-right">{pctText(r.pct)}</td>
                  <td className={`text-right whitespace-nowrap ${!r.target ? '' : r.gap < 0 ? 'text-red-600' : 'text-green-700'}`}>{r.target ? `${r.gap > 0 ? '+' : ''}${formatShortMoney(r.gap)}` : '—'}</td></tr>
              ))}
              {!rows.length && <Empty span={5} />}
            </tbody>
          </table></div>
          <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
          <p className="text-xs text-gray-500">Doanh thu tính cho sale đang phụ trách hiện tại. BI chỉ lưu chỉ tiêu {d.months.length} tháng gần nhất.
            {d.group === 'store' && ' BI không giao chỉ tiêu tới từng điểm cho mọi hệ thống, nên cộng các dòng lại sẽ thấp hơn chỉ tiêu tháng ở trên.'}</p>
        </div>
      );
    }}</Gate>
  );
}

function OrderLines({ o, month, rep }) {
  const { data, isLoading, error } = useReport('orderlines', { rep, store: o.store_code, ...(o.po ? { po: o.po, month } : { day: o.day }) });
  if (isLoading) return <p className="text-xs text-gray-400">Đang tải...</p>;
  if (error) return <p className="text-xs text-red-600">Không tải được chi tiết đơn: {error.message}</p>;
  return (
    <table className="w-full text-xs"><thead><tr className="text-gray-500 text-left"><th className="py-1 pr-3">SKU</th><th className="pr-3">Tên</th><th className="text-right pr-3">SL giao</th><th className="text-right">Doanh thu</th></tr></thead>
      <tbody>{data.rows.map(r => <tr key={r.sku} className="border-t border-gray-200"><td className="py-1 pr-3 font-medium">{r.sku}</td><td className="pr-3">{r.name}</td><td className="text-right pr-3">{int(r.qty)}</td><td className="text-right">{int(r.revenue)}</td></tr>)}</tbody></table>
  );
}

export function OrdersReport({ rep, chain }) {
  const [month, setMonth] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const params = { month, rep, chain }, s = q.trim().toLowerCase();
  return (
    <Gate query={useReport('orders', params)}>{(d) => {
      const rows = d.rows.filter(r => has(s, r.po || '', r.store_name, r.store_code, r.chain, r.rep_name || '')), t = d.total;
      return (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-center gap-2">
            <MonthSelect d={d} onChange={m => { setMonth(m); setOpen(''); setLimit(PAGE); }} />
            <input className="input w-full sm:w-64" placeholder="Tìm số PO, điểm bán..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            <ExportButton type="orders" params={{ ...params, month: d.month }} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card label="Số đơn" value={int(t.orders)}>{t.stores} điểm bán</Card>
            <Card label="SL giao" value={int(t.qty)}>{t.returned ? `đã trừ ${int(t.returned)} hàng trả` : 'không có hàng trả'}</Card>
            <Card label="Doanh thu hàng giao" value={formatShortMoney(t.revenue)}>chưa trừ chiết khấu cuối kỳ</Card>
            <Card label="Trung bình mỗi đơn" value={t.orders ? formatShortMoney(t.revenue / t.orders) : '—'}>{t.orders ? `${int(t.qty / t.orders)} sản phẩm` : ''}</Card>
          </div>
          <div className="table-container bg-white"><table className="table">
            <thead><tr><th>Ngày giao</th><th>PO</th><th>Điểm bán</th><th className="text-right">Số SKU</th><th className="text-right">SL giao</th><th className="text-right">Doanh thu</th></tr></thead>
            <tbody>
              {rows.slice(0, limit).map(r => { const k = `${r.store_code}|${r.po || r.day}`; return (
                <Fragment key={k}>
                  <tr><td className="whitespace-nowrap">{formatDate(r.day)}{r.deliveries > 1 && <div className="text-xs text-gray-500">giao {r.deliveries} lần</div>}</td>
                    <td className="whitespace-nowrap"><button className="text-left font-medium text-primary-700 hover:underline" aria-expanded={open === k} onClick={() => setOpen(open === k ? '' : k)}>{open === k ? '▾' : '▸'} {r.po || 'Không có PO'}</button>{r.is_return && <div><span className="badge-red">Trả hàng</span></div>}</td>
                    <td className="min-w-[180px]">{r.store_name}<Sub r={r} rep={rep} /></td><td className="text-right">{r.skus}</td>
                    <td className="text-right font-medium">{int(r.qty)}{!r.is_return && r.returned > 0 && <div className="text-xs font-normal text-red-600">đã trừ trả {int(r.returned)}</div>}</td><td className="text-right whitespace-nowrap">{formatShortMoney(r.revenue)}</td></tr>
                  {open === k && <tr><td colSpan={6} className="bg-gray-50"><OrderLines o={r} month={d.month} rep={rep} /></td></tr>}
                </Fragment>
              ); })}
              {!rows.length && <Empty span={6}>Không có đơn nào.</Empty>}
            </tbody>
          </table></div>
          <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
          <p className="text-xs text-gray-500">Số liệu BI đến {formatDate(d.as_of)}. Số lượng là số đã giao và xuất hóa đơn; BI không có số lượng khách đặt trên PO nên chưa tính được giao thiếu.</p>
        </div>
      );
    }}</Gate>
  );
}

export function SkuCoverReport({ rep, chain, onChain }) {
  const [view, setView] = useState('chain');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const s = q.trim().toLowerCase();
  return (
    <Gate query={useReport('skucover', { rep, chain })}>{(d) => {
      const rows = d.rows.filter(r => has(s, r.store_name, r.store_code, r.chain, r.rep_name || '')), chains = d.chains.filter(c => has(s, c.chain));
      return (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-center gap-2">
            <Buttons options={[['chain', `Theo hệ thống (${d.chains.length})`], ['store', `Theo điểm bán (${d.rows.length})`]]} value={view} onChange={k => { setView(k); setLimit(PAGE); }} />
            <input className="input w-full sm:w-56" placeholder="Tìm trong bảng..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            <ExportButton type="skucover" params={{ rep, chain }} />
          </div>
          {view === 'chain' ? (
            <div className="table-container bg-white"><table className="table">
              <thead><tr><th>Hệ thống</th><th className="text-right">SKU hệ thống</th><th className="text-right">Đang bán TB/điểm</th><th className="text-right">Thiếu TB/điểm</th><th className="text-right">Độ phủ</th><th className="text-right">Điểm bán nhiều nhất</th></tr></thead>
              <tbody>{chains.map(c => (
                <tr key={c.chain}><td className="min-w-[150px]"><button className="text-left font-medium text-primary-700 hover:underline" onClick={() => { onChain(c.chain); setView('store'); setQ(''); }}>{c.chain}</button><div className="text-xs text-gray-500">{c.stores} điểm đang mua</div></td>
                  <td className="text-right">{c.system === null ? <span className="text-xs text-gray-500">Không có danh mục chung</span> : <>{c.system}{c.source === 'chain' && ' *'}</>}</td><td className="text-right">{c.avg_selling.toLocaleString('vi-VN')}</td>
                  <td className="text-right text-red-600">{c.avg_missing === null ? '—' : c.avg_missing.toLocaleString('vi-VN')}</td><td className="text-right">{pctText(c.pct)}</td><td className="text-right">{c.best} SKU</td></tr>
              ))}{!chains.length && <Empty span={6} />}</tbody>
            </table></div>
          ) : (
            <>
              <div className="table-container bg-white"><table className="table">
                <thead><tr><th>Điểm bán</th><th className="text-right">SKU hệ thống</th><th className="text-right">Đang bán</th><th className="text-right">Còn thiếu</th><th className="text-right">Độ phủ</th></tr></thead>
                <tbody>{rows.slice(0, limit).map(r => (
                  <Fragment key={r.store_code}>
                    <tr><td className="min-w-[180px]">{r.missing ? <button className="text-left font-medium text-primary-700 hover:underline" aria-expanded={open === r.store_code} onClick={() => setOpen(open === r.store_code ? '' : r.store_code)}>{open === r.store_code ? '▾' : '▸'} {r.store_name}</button> : <span className="font-medium">{r.store_name}</span>}<Sub r={r} rep={rep} /></td>
                      <td className="text-right">{r.system === null ? '—' : <>{r.system}{r.source === 'chain' && ' *'}</>}</td><td className="text-right">{r.selling}{r.extra > 0 && <div className="text-xs text-gray-500">+{r.extra} ngoài danh mục</div>}</td>
                      <td className="text-right font-medium text-red-600">{r.system === null ? '—' : r.missing}</td><td className="text-right">{pctText(r.pct)}</td></tr>
                    {open === r.store_code && <tr><td colSpan={5} className="bg-gray-50"><table className="w-full text-xs"><thead><tr className="text-left text-gray-500"><th className="py-1 pr-3">SKU còn thiếu</th><th className="pr-3">Tên</th><th className="text-right pr-3">Điểm cùng hệ thống đang bán</th><th>Mua lần cuối</th></tr></thead>
                      <tbody>{r.missing_skus.map(k => <tr key={k.sku} className="border-t border-gray-200"><td className="py-1 pr-3 font-medium">{k.sku}</td><td className="pr-3">{d.names[k.sku] !== k.sku ? d.names[k.sku] : ''}</td><td className="text-right pr-3">{k.selling}</td><td>{k.last_date ? formatDate(k.last_date) : 'Chưa mua trong 12 tháng'}</td></tr>)}</tbody></table></td></tr>}
                  </Fragment>
                ))}{!rows.length && <Empty span={5} />}</tbody>
              </table></div>
              <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
            </>
          )}
          <p className="text-xs text-gray-500">Đang bán = có mua trong 90 ngày tính đến {formatDate(d.as_of)}. SKU hệ thống lấy từ danh mục của chuỗi trong BI{d.chains.some(c => c.source === 'chain') && '; dấu * là hệ thống BI chưa có danh mục, tính theo các SKU hệ thống đã mua trong 90 ngày'}. Chỉ gồm điểm có mua trong 90 ngày.</p>
        </div>
      );
    }}</Gate>
  );
}

export function DeliveryReport({ rep, chain }) {
  const [group, setGroup] = useState('chain');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const params = { rep, chain, group: group === 'store' ? 'store' : 'chain' }, s = q.trim().toLowerCase();
  return (
    <Gate query={useReport('delivery', params)}>{(d) => {
      const t = d.total, late = group === 'late';
      const rows = late ? d.late.filter(r => has(s, r.tracking_code, r.po_ref || '', r.store_name || r.recipient || '', r.chain)) : d.rows.filter(r => has(s, r.name, r.chain));
      return (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-center gap-2">
            <Buttons options={[['chain', 'Theo hệ thống'], ['store', 'Theo điểm bán'], ['late', `Vận đơn trễ (${d.late.length})`]]} value={group} onChange={k => { setGroup(k); setLimit(PAGE); }} />
            <input className="input w-full sm:w-56" placeholder="Tìm trong bảng..." value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
            <ExportButton type="delivery" params={params} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card label="Vận đơn" value={int(t.shipments)}>{t.pending} chưa có kết quả</Card>
            <Card label="Tỷ lệ trễ" value={pctText(t.late_rate)}>{t.late} vận đơn trễ</Card>
            <Card label="Nhất Tín giao trễ" value={int(t.late_carrier)}>{t.late_internal} do chọn dịch vụ chưa phù hợp</Card>
            <Card label="Thời gian giao TB" value={t.lead === null ? '—' : `${t.lead.toLocaleString('vi-VN')} ngày`}>từ lúc gửi tới lúc giao</Card>
          </div>
          {late ? (
            <div className="table-container bg-white"><table className="table">
              <thead><tr><th>Vận đơn</th><th>Nơi nhận</th><th>Ngày gửi</th><th>Hạn giao</th><th>Đã giao</th><th>Nguyên nhân</th></tr></thead>
              <tbody>{rows.slice(0, limit).map(r => <tr key={r.tracking_code}><td className="whitespace-nowrap font-medium">{r.tracking_code}{r.po_ref && <div className="text-xs font-normal text-gray-500">PO {r.po_ref}</div>}</td><td className="min-w-[180px]">{r.store_name || r.recipient}<div className="text-xs text-gray-500">{r.chain}{r.province && ` · ${r.province}`}</div></td>
                <td className="whitespace-nowrap">{formatDate(r.ship_date)}</td><td className="whitespace-nowrap">{formatDate(r.due_date)}</td><td className="whitespace-nowrap">{r.delivered_date ? formatDate(r.delivered_date) : 'Chưa giao'}</td><td><span className={DELIVERY_OUTCOMES[r.outcome].cls}>{DELIVERY_OUTCOMES[r.outcome].label}</span></td></tr>)}
              {!rows.length && <Empty span={6}>Không có vận đơn trễ.</Empty>}</tbody>
            </table></div>
          ) : (
            <div className="table-container bg-white"><table className="table">
              <thead><tr><th>{group === 'store' ? 'Điểm bán' : 'Hệ thống'}</th><th className="text-right">Vận đơn</th><th className="text-right">Đúng hạn</th><th className="text-right">Trễ</th><th className="text-right">Tỷ lệ trễ</th><th className="text-right">Số ngày giao TB</th></tr></thead>
              <tbody>{rows.slice(0, limit).map(r => <tr key={r.key}><td className="min-w-[160px]"><span className="font-medium">{r.name}</span>{group === 'store' && <div className="text-xs text-gray-500">{r.chain}</div>}</td><td className="text-right">{int(r.shipments)}</td><td className="text-right">{int(r.on_time)}</td><td className={`text-right ${r.late ? 'text-red-600 font-medium' : ''}`}>{r.late}</td><td className="text-right">{pctText(r.late_rate)}</td><td className="text-right">{r.lead === null ? '—' : r.lead.toLocaleString('vi-VN')}</td></tr>)}
              {!rows.length && <Empty span={6} />}</tbody>
            </table></div>
          )}
          <More total={rows.length} limit={limit} onMore={() => setLimit(limit + PAGE)} />
          <p className="text-xs text-gray-500">Vận đơn Nhất Tín gửi từ {formatDate(d.from)} đến {formatDate(d.as_of)}. {group === 'store' ? 'Chỉ gồm vận đơn khớp được với một điểm bán.' : rep ? 'Chỉ gồm vận đơn khớp được với điểm bán của sale.' : ''}</p>
        </div>
      );
    }}</Gate>
  );
}
