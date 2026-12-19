import { useState } from 'react'
import { downloadXlsx } from '../lib/excel'
import { db, q, todayISO } from '../lib/supabase'
import { useData } from '../lib/useData'
import { useT, fmtNum, fmtFt } from '../lib/i18n'
import { Loading, ErrorBox, PageHead, Empty, useToast, errText } from '../components/ui'
import { Link } from 'react-router-dom'
import { useAuth } from '../lib/auth'

const monthStart = () => todayISO(0).slice(0, 8) + '01'
const endOfDay = iso => iso + 'T23:59:59.999'

// Simple management reports for a date range; every table can be downloaded as an Excel file.
export default function Reports() {
  const t = useT()
  const { isAdmin } = useAuth()
  const [from, setFrom] = useState(monthStart())
  const [to, setTo] = useState(todayISO())
  const { data, loading, error } = useData(async () => {
    const [products, pcost, materials, customers, suppliers, batches, orders, moves, pos] = await Promise.all([
      q(db.from('products').select('id,name_zh,name_en,name_hu,unit,batch_yield,loss_pct,sort')),
      q(db.from('product_cost').select('product_id,unit_cost')),
      q(db.from('materials').select('id,name_zh,name_en,name_hu,unit,cost_per_unit')),
      q(db.from('customers').select('id,name,type')),
      q(db.from('suppliers').select('id,name')),
      q(db.from('production_batches').select('product_id,batches,actual_qty,done_at').eq('status', 'done')
        .gte('done_at', from).lte('done_at', endOfDay(to))),
      q(db.from('orders').select('customer_id, location_id, store:customer_locations(name), delivery_date, order_lines(product_id, qty, delivered_qty, unit_price, vacuum_fee, portion_fee)')
        .eq('status', 'delivered').gte('delivery_date', from).lte('delivery_date', to)),
      q(db.from('stock_movements').select('material_id,product_id,qty,reason,created_at')
        .in('reason', ['production_use', 'waste']).gte('created_at', from).lte('created_at', endOfDay(to)).limit(10000)),
      q(db.from('purchase_orders').select('supplier_id, received_at, purchase_order_lines(received_qty, qty, unit_price)')
        .eq('status', 'received').gte('received_at', from).lte('received_at', endOfDay(to))),
    ])
    return { products, pcost, materials, customers, suppliers, batches, orders, moves, pos }
  }, [from, to])

  const presets = [
    [t('thisMonth'), monthStart(), todayISO()],
    [t('last30'), todayISO(-29), todayISO()],
    [t('last12w'), todayISO(-83), todayISO()],
    [t('thisYear'), todayISO().slice(0, 4) + '-01-01', todayISO()],
  ]

  return (
    <div className="page">
      <PageHead title={t('nav_reports')}>
        {isAdmin && <Link className="btn" to="/monthly-report">{t('nav_monthReport')} →</Link>}
        <label className="inline-field">{t('from')} <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
        <label className="inline-field">{t('to')} <input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
      </PageHead>
      <div className="date-chips">{presets.map(([label, f, tt]) => (
        <button key={label} type="button" className={from === f && to === tt ? 'chip on' : 'chip'} onClick={() => { setFrom(f); setTo(tt) }}>{label}</button>
      ))}</div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data && <ReportBody data={data} range={`${from}_${to}`} />}
    </div>
  )
}

function ReportBody({ data, range }) {
  const t = useT()
  const sorted0 = map => [...map.entries()].sort((a, b) => (b[1].theo || 0) - (a[1].theo || 0))
  const byId = (list, id) => list.find(x => x.id === id) || {}
  const add = (map, key, patch) => {
    const cur = map.get(key) || {}
    const next = { ...cur }
    for (const [k, v] of Object.entries(patch)) next[k] = (cur[k] || 0) + v
    map.set(key, next)
  }

  // production
  const prod = new Map()
  data.batches.forEach(b => add(prod, b.product_id, { qty: Number(b.actual_qty || 0), n: 1, batches: Number(b.batches),
    theo: Number(b.batches) * Number(byId(data.products, b.product_id).batch_yield || 0) }))
  // production loss: theoretical output (batches × recipe yield) − actual output
  const lossRows = sorted0(prod).map(([id, x]) => {
    const p = byId(data.products, id), lost = x.theo - x.qty
    const pct = x.theo ? lost / x.theo * 100 : 0
    // value of the lost noodles at material cost per kg of theoretical output
    const perTheo = Number(data.pcost.find(c => c.product_id === id)?.unit_cost || 0) * (1 - Number(p.loss_pct || 0) / 100)
    return { p, x, lost, pct, val: lost * perTheo }
  })
  const lossTotal = lossRows.reduce((s, r) => s + r.lost, 0)
  const lossVal = lossRows.reduce((s, r) => s + r.val, 0)
  const theoTotal = lossRows.reduce((s, r) => s + r.x.theo, 0)
  // sales
  const byCust = new Map(), byProd = new Map()
  let revenue = 0, salesQty = 0
  // every restaurant / store × product (product columns come from the data, so new products appear by themselves)
  const byStore = new Map(), storeProds = new Set()
  data.orders.forEach(o => o.order_lines.forEach(l => {
    const qty = Number(l.delivered_qty ?? l.qty), val = qty * Number(l.unit_price || 0)
    const fee = qty * (Number(l.vacuum_fee || 0) + Number(l.portion_fee || 0))
    revenue += val; salesQty += qty
    add(byCust, o.customer_id, { qty, val })
    add(byProd, l.product_id, { qty, val })
    const k = o.customer_id + '|' + (o.location_id || '')
    const cur = byStore.get(k) || { customer_id: o.customer_id, store: o.store?.name, q: {}, qty: 0, val: 0, fee: 0 }
    cur.q[l.product_id] = (cur.q[l.product_id] || 0) + qty; cur.qty += qty; cur.val += val; cur.fee += fee
    byStore.set(k, cur); storeProds.add(l.product_id)
  }))
  const spCols = [...storeProds].map(id => byId(data.products, id)).sort((a, b) => (a.sort || 0) - (b.sort || 0))
  const storeRows = [...byStore.values()].map(r => ({ ...r, c: byId(data.customers, r.customer_id) }))
    .sort((a, b) => (a.c.name || '').localeCompare(b.c.name || '') || (a.store || '').localeCompare(b.store || ''))
  // raw materials used / waste
  const used = new Map(), waste = new Map()
  let usedCost = 0, wasteCost = 0
  data.moves.forEach(m => {
    if (m.reason === 'production_use' && m.material_id) {
      const qty = -Number(m.qty), cost = qty * Number(byId(data.materials, m.material_id).cost_per_unit || 0)
      usedCost += cost; add(used, m.material_id, { qty, cost })
    } else if (m.reason === 'waste') {
      const key = m.material_id ? 'm:' + m.material_id : 'p:' + m.product_id
      const qty = -Number(m.qty)
      const cost = m.material_id ? qty * Number(byId(data.materials, m.material_id).cost_per_unit || 0) : 0
      wasteCost += cost; add(waste, key, { qty, cost })
    }
  })
  // purchasing
  const bySup = new Map()
  let spend = 0
  data.pos.forEach(p => p.purchase_order_lines.forEach(l => {
    const val = Number(l.received_qty ?? l.qty) * Number(l.unit_price || 0)
    spend += val; add(bySup, p.supplier_id, { val, n: 0 })
  }))
  data.pos.forEach(p => add(bySup, p.supplier_id, { n: 1 }))

  const totalProduced = [...prod.values()].reduce((s, x) => s + x.qty, 0)
  const sorted = (map, key) => [...map.entries()].sort((a, b) => (b[1][key] || 0) - (a[1][key] || 0))
  const itemName = key => key.startsWith('m:') ? byId(data.materials, key.slice(2)) : byId(data.products, key.slice(2))

  return (
    <>
      <div className="kpis">
        <Kpi label={t('kpiProduced')} value={`${fmtNum(totalProduced, t.lang)} kg`} />
        <Kpi label={t('kpiSold')} value={`${fmtNum(salesQty, t.lang)} kg`} />
        <Kpi label={t('kpiRevenue')} value={fmtFt(revenue, t.lang)} sub={t('net')} />
        <Kpi label={t('kpiMaterialCost')} value={fmtFt(usedCost, t.lang)} sub={revenue > 0 ? `${Math.round(usedCost / revenue * 100)}% ${t('ofRevenue')}` : ''} />
        <Kpi label={t('kpiPurchases')} value={fmtFt(spend, t.lang)} />
        <Kpi label={t('kpiWaste')} value={fmtFt(wasteCost, t.lang)} />
        <Kpi label={t('kpiLoss')} value={theoTotal ? `${fmtNum(lossTotal / theoTotal * 100, t.lang, 1)}%` : '–'} sub={`${fmtNum(lossTotal, t.lang)} kg · ${fmtFt(lossVal, t.lang)}`} />
      </div>

      <Section title={t('repProduction')} file={`production_${range}`}
        head={[t('name'), t('batchesDone'), t('batches'), t('actualQty')]}
        rows={sorted(prod, 'qty').map(([id, x]) => { const p = byId(data.products, id); return [t.pick(p), x.n, fmtNum(x.batches, t.lang), `${fmtNum(x.qty, t.lang)} ${p.unit || ''}`] })}
        bars={sorted(prod, 'qty').map(([, x]) => x.qty)} barCol={3} />

      <Section title={t('repLoss')} note={t('repLossNote')} file={`production_loss_${range}`}
        head={[t('name'), t('theoQty'), t('actualQty'), t('lossCol'), t('lossExpected'), t('lossValue')]}
        rows={lossRows.map(r => [t.pick(r.p), `${fmtNum(r.x.theo, t.lang)} ${r.p.unit || ''}`, fmtNum(r.x.qty, t.lang),
          `${fmtNum(r.lost, t.lang)} (${fmtNum(r.pct, t.lang, 1)}%)`, `${fmtNum(r.p.loss_pct || 0, t.lang, 1)}%`, fmtFt(r.val, t.lang)])}
        bars={lossRows.map(r => Math.max(0, r.pct))} barCol={3} />

      <Section title={t('repSalesCustomer')} file={`sales_by_customer_${range}`}
        head={[t('customer'), t('qty'), t('revenueNet'), t('share')]}
        rows={sorted(byCust, 'val').map(([id, x]) => {
          const c = byId(data.customers, id)
          return [c.name + (c.type === 'internal' ? ` (${t('internal')})` : ''), fmtNum(x.qty, t.lang), fmtFt(x.val, t.lang), revenue ? Math.round(x.val / revenue * 100) + '%' : '–']
        })}
        bars={sorted(byCust, 'val').map(([, x]) => x.val)} barCol={2} />

      <Section title={t('rpByStoreProduct')} file={`sales_by_store_product_${range}`}
        head={[t('customer'), ...spCols.map(p => `${t.pick(p)} (${p.unit || 'kg'})`), t('total'), t('revenueNet'), t('packFeeCol'), t('totalNet')]}
        rows={[...storeRows.map(r => [r.c.name + (r.store ? ` · ${r.store}` : '') + (r.c.type === 'internal' ? ` (${t('internal')})` : ''),
            ...spCols.map(p => r.q[p.id] ? fmtNum(r.q[p.id], t.lang) : '–'), fmtNum(r.qty, t.lang), fmtFt(r.val, t.lang), r.fee ? fmtFt(r.fee, t.lang) : '–', fmtFt(r.val + r.fee, t.lang)]),
          ...(storeRows.length ? [[t('total'), ...spCols.map(p => fmtNum(storeRows.reduce((a, r) => a + (r.q[p.id] || 0), 0), t.lang)),
            fmtNum(storeRows.reduce((a, r) => a + r.qty, 0), t.lang), fmtFt(storeRows.reduce((a, r) => a + r.val, 0), t.lang),
            fmtFt(storeRows.reduce((a, r) => a + r.fee, 0), t.lang), fmtFt(storeRows.reduce((a, r) => a + r.val + r.fee, 0), t.lang)]] : [])]} />

      <StoreTrend data={data} range={range} />

      <Section title={t('repSalesProduct')} file={`sales_by_product_${range}`}
        head={[t('name'), t('qty'), t('revenueNet'), t('avgPrice')]}
        rows={sorted(byProd, 'qty').map(([id, x]) => { const p = byId(data.products, id); return [t.pick(p), `${fmtNum(x.qty, t.lang)} ${p.unit || ''}`, fmtFt(x.val, t.lang), x.qty ? fmtFt(x.val / x.qty, t.lang) : '–'] })}
        bars={sorted(byProd, 'qty').map(([, x]) => x.qty)} barCol={1} />

      <Section title={t('repMaterials')} note={t('repMaterialsNote')} file={`materials_used_${range}`}
        head={[t('nav_materials'), t('qty'), t('cost')]}
        rows={sorted(used, 'cost').map(([id, x]) => { const m = byId(data.materials, id); return [t.pick(m), `${fmtNum(x.qty, t.lang)} ${m.unit || ''}`, fmtFt(x.cost, t.lang)] })}
        bars={sorted(used, 'cost').map(([, x]) => x.cost)} barCol={2} />

      <Section title={t('repPurchases')} file={`purchases_${range}`}
        head={[t('supplier'), t('poCount'), t('total')]}
        rows={sorted(bySup, 'val').map(([id, x]) => [byId(data.suppliers, id).name || '–', x.n, fmtFt(x.val, t.lang)])}
        bars={sorted(bySup, 'val').map(([, x]) => x.val)} barCol={2} />

      <Section title={t('repWaste')} file={`waste_${range}`}
        head={[t('item'), t('qty'), t('cost')]}
        rows={sorted(waste, 'qty').map(([key, x]) => { const it = itemName(key); return [t.pick(it), `${fmtNum(x.qty, t.lang)} ${it.unit || ''}`, key.startsWith('m:') ? fmtFt(x.cost, t.lang) : '–'] })} />
    </>
  )
}

function Kpi({ label, value, sub }) {
  return <div className="kpi"><span className="kpi-label">{label}</span><b className="kpi-value">{value}</b>{sub && <span className="kpi-sub">{sub}</span>}</div>
}

function Section({ title, note, head, rows, bars, barCol, file }) {
  const t = useT()
  const toast = useToast()
  const max = bars?.length ? Math.max(...bars, 0) : 0
  const toExcel = () => downloadXlsx(file, [{ name: title, title, head, rows }], t.lang).catch(e => toast(errText(e), 'error'))
  return (
    <section className="panel">
      <div className="panel-head"><h2>{title}</h2>{rows.length > 0 && <button type="button" className="btn btn-sm btn-quiet" onClick={toExcel}>Excel ↓</button>}</div>
      {note && <p className="muted small pad-x">{note}</p>}
      {rows.length === 0 ? <Empty>{t('noDataRange')}</Empty> : (
        <div className="table-wrap"><table className="table">
          <thead><tr>{head.map((h, i) => <th key={i} className={i ? 'num' : ''}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => (
              <td key={j} className={j ? 'num' : ''}>
                {j === 0 ? <b>{c}</b> : c}
                {bars && j === barCol && max > 0 && <div className="bar"><span style={{ width: `${Math.max(2, bars[i] / max * 100)}%` }} /></div>}
              </td>))}</tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  )
}

/* ---------------- how each restaurant / store's use changes: kg per week (or per day for short ranges) ---------------- */
const TREND_COLORS = ['#2F6FDE', '#D9480F', '#2B8A3E', '#AE3EC9', '#E8A400', '#1098AD', '#C2255C', '#5C7CFA', '#868E96', '#74B816']
function isoMonday(d) { const x = new Date(d + 'T12:00:00'); const wd = (x.getDay() + 6) % 7; x.setDate(x.getDate() - wd); return x.toISOString().slice(0, 10) }
function addDays(d, n) { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10) }

function StoreTrend({ data, range }) {
  const t = useT()
  const [from, to] = range.split('_')
  const days = Math.round((new Date(to) - new Date(from)) / 864e5) + 1
  const daily = days <= 14
  const [prod, setProd] = useState('all')
  const [hidden, setHidden] = useState({})
  const byId = (list, id) => list.find(x => x.id === id) || {}

  // periods
  const periods = []
  for (let d = daily ? from : isoMonday(from); d <= to; d = addDays(d, daily ? 1 : 7)) periods.push(d)
  const periodOf = d => (daily ? d : isoMonday(d))
  const prods = [...new Set(data.orders.flatMap(o => o.order_lines.map(l => l.product_id)))]
    .map(id => byId(data.products, id)).sort((a, b) => (a.sort || 0) - (b.sort || 0))

  // series per store: { key, name, q: { period: kg } }
  const series = new Map()
  for (const o of data.orders) for (const l of o.order_lines) {
    if (prod !== 'all' && l.product_id !== prod) continue
    const k = o.customer_id + '|' + (o.location_id || '')
    const c = byId(data.customers, o.customer_id)
    const s = series.get(k) || { key: k, name: c.name + (o.store?.name ? ` · ${o.store.name}` : ''), q: {}, total: 0 }
    const per = periodOf(o.delivery_date); const qty = Number(l.delivered_qty ?? l.qty)
    s.q[per] = (s.q[per] || 0) + qty; s.total += qty
    series.set(k, s)
  }
  const list = [...series.values()].sort((a, b) => b.total - a.total)
  list.forEach((s, i) => { s.color = TREND_COLORS[i % TREND_COLORS.length] })
  const shown = list.filter(s => !hidden[s.key])
  const max = Math.max(1, ...shown.flatMap(s => periods.map(p => s.q[p] || 0)))
  // a week is shown by its Monday
  const label = p => new Date(p + 'T12:00:00').toLocaleDateString(t.lang === 'hu' ? 'hu-HU' : t.lang === 'zh' ? 'zh-CN' : 'en-GB', { month: 'numeric', day: 'numeric' })

  // simple SVG line chart
  const W = 760, H = 240, L = 44, R = 12, T = 12, B = 28
  const x = i => L + (periods.length <= 1 ? (W - L - R) / 2 : i * (W - L - R) / (periods.length - 1))
  const y = v => T + (H - T - B) * (1 - v / max)
  const ticks = [0, max / 2, max]
  const every = Math.max(1, Math.ceil(periods.length / 10))

  if (!list.length) return null
  return (
    <section className="panel">
      <div className="panel-head"><h2>{t('trendTitle')}</h2>
        <span className="muted small">{daily ? t('trendPerDay') : t('trendPerWeek')}</span></div>
      <div className="date-chips">
        <button type="button" className={prod === 'all' ? 'chip on' : 'chip'} onClick={() => setProd('all')}>{t('allProducts')}</button>
        {prods.map(p => <button key={p.id} type="button" className={prod === p.id ? 'chip on' : 'chip'} onClick={() => setProd(p.id)}>{t.pick(p)}</button>)}
      </div>
      <div className="trend-chart">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('trendTitle')}>
          {ticks.map((v, i) => <g key={i}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".12" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="currentColor" opacity=".6">{fmtNum(Math.round(v), t.lang)}</text>
          </g>)}
          {periods.map((p, i) => i % every === 0 && <text key={p} x={x(i)} y={H - 8} textAnchor="middle" fontSize="11" fill="currentColor" opacity=".6">{label(p)}</text>)}
          {shown.map(s => <g key={s.key}>
            <polyline fill="none" stroke={s.color} strokeWidth="2.2" strokeLinejoin="round"
              points={periods.map((p, i) => `${x(i)},${y(s.q[p] || 0)}`).join(' ')} />
            {periods.map((p, i) => <circle key={p} cx={x(i)} cy={y(s.q[p] || 0)} r="3" fill={s.color}>
              <title>{`${s.name} · ${label(p)} · ${fmtNum(s.q[p] || 0, t.lang)} kg`}</title></circle>)}
          </g>)}
        </svg>
      </div>
      <div className="trend-legend">{list.map(s => (
        <button key={s.key} type="button" className={hidden[s.key] ? 'off' : ''} onClick={() => setHidden(h => ({ ...h, [s.key]: !h[s.key] }))}>
          <i style={{ background: s.color }} />{s.name} <span className="muted">{fmtNum(s.total, t.lang)} kg</span>
        </button>))}</div>
      <Section title={t('trendTable')} file={`store_trend_${prod}_${range}`}
        head={[t('customer'), ...periods.map(label), t('total')]}
        rows={list.map(s => [s.name, ...periods.map(p => s.q[p] ? fmtNum(s.q[p], t.lang) : '–'), fmtNum(s.total, t.lang)])} />
    </section>
  )
}
