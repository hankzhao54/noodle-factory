import { useState } from 'react'
import { db, q, todayISO } from '../lib/supabase'
import { useData } from '../lib/useData'
import { useT, pickName, fmtFt, fmtNum } from '../lib/i18n'
import { dayName } from '../lib/orderRules'
import { Loading, ErrorBox, PageHead, Empty, Modal, Field, NumInput, useToast, errText } from '../components/ui'

// Standing orders: the same order on fixed weekdays. The database creates the real orders
// every morning for the next `lead_days` days (generate_standing_orders); they then show up
// in Orders / Production like any other order and can be changed or cancelled one by one.
export default function StandingOrders() {
  const t = useT()
  const toast = useToast()
  const [edit, setEdit] = useState(null)
  const { data, error, reload } = useData(async () => {
    const [rows, customers, products, prices, upcoming] = await Promise.all([
      q(db.from('standing_orders').select('*').order('created_at')),
      q(db.from('customers').select('id,name,portion_g,active').eq('active', true).order('name')),
      q(db.from('products').select('id,code,name_zh,name_en,name_hu,unit,sort,active').eq('active', true).order('sort')),
      q(db.from('customer_prices').select('*')),
      q(db.from('orders').select('id,no,delivery_date,status,standing_id').not('standing_id', 'is', null).gte('delivery_date', todayISO()).order('delivery_date')),
    ])
    return { rows, customers, products, prices, upcoming }
  })
  if (error) return <div className="page"><ErrorBox error={error} /></div>
  if (!data) return <div className="page"><Loading /></div>

  const cust = id => data.customers.find(c => c.id === id)
  const prod = id => data.products.find(p => p.id === id)
  const lineText = (s, l) => {
    const c = cust(s.customer_id), p = prod(l.product_id)
    const portions = c?.portion_g ? ` · ${Math.round(l.qty * 1000 / c.portion_g)} × ${c.portion_g} g` : ''
    return `${pickName(t.lang, p)} ${fmtNum(l.qty, t.lang)} ${p?.unit || 'kg'}${portions}`
  }
  const run = async (p) => { try { await q(p); toast(t('saved')); await reload(); return true } catch (e) { toast(errText(e), 'error'); return false } }
  const generate = async () => {
    try { const n = await q(db.rpc('generate_standing_orders')); toast(t('soGenerated', { n })); await reload() }
    catch (e) { toast(errText(e), 'error') }
  }

  return (
    <div className="page">
      <PageHead title={t('nav_standingOrders')}>
        <button className="btn" onClick={generate}>{t('soGenerateNow')}</button>
        <button className="btn btn-primary" onClick={() => setEdit({ weekdays: [], lines: [{ product_id: '', qty: '' }], start_date: todayISO(), lead_days: 14, active: true })}>{t('soAdd')}</button>
      </PageHead>
      <p className="muted lead">{t('soIntro')}</p>
      {data.rows.length === 0 ? <Empty>{t('soNone')}</Empty> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('customer')}</th><th>{t('soDays')}</th><th>{t('lines')}</th><th>{t('soPeriod')}</th><th>{t('soNext')}</th><th></th></tr></thead>
          <tbody>{data.rows.map(s => {
            const next = data.upcoming.filter(o => o.standing_id === s.id && o.status !== 'cancelled').slice(0, 3)
            return (
              <tr key={s.id} className={s.active ? '' : 'row-muted'}>
                <td><b>{cust(s.customer_id)?.name || '—'}</b>{!s.active && <span className="tag"> {t('soPaused')}</span>}{s.notes && <div className="small muted">{s.notes}</div>}</td>
                <td>{s.weekdays.map(d => dayName(t.lang, d)).join(', ')}</td>
                <td className="small">{s.lines.map((l, i) => <div key={i}>{lineText(s, l)}</div>)}</td>
                <td className="small nowrap">{s.start_date} → {s.end_date || '∞'}</td>
                <td className="small nowrap">{next.length ? next.map(o => <div key={o.id}>#{o.no} · {o.delivery_date}</div>) : <span className="muted">—</span>}</td>
                <td className="act">
                  <button className="btn btn-sm" onClick={() => setEdit(s)}>{t('edit')}</button>
                  <button className="btn btn-sm btn-quiet" onClick={() => run(db.from('standing_orders').update({ active: !s.active }).eq('id', s.id))}>{s.active ? t('soPause') : t('soResume')}</button>
                </td>
              </tr>)
          })}</tbody>
        </table></div>)}
      {edit && <EditStanding row={edit} data={data} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await generate() }} />}
    </div>
  )
}

function EditStanding({ row, data, onClose, onSaved }) {
  const t = useT()
  const toast = useToast()
  const [v, setV] = useState({ ...row, lines: row.lines.map(l => ({ ...l })) })
  const [busy, setBusy] = useState(false)
  const set = (k, x) => setV(o => ({ ...o, [k]: x }))
  const setLine = (i, k, x) => setV(o => ({ ...o, lines: o.lines.map((l, j) => j === i ? { ...l, [k]: x } : l) }))
  const c = data.customers.find(x => x.id === v.customer_id)
  const ok = v.customer_id && v.weekdays.length && v.lines.some(l => l.product_id && Number(l.qty) > 0)

  async function save() {
    setBusy(true)
    const body = {
      customer_id: v.customer_id, weekdays: [...v.weekdays].sort(), notes: v.notes || null,
      lines: v.lines.filter(l => l.product_id && Number(l.qty) > 0).map(l => ({ product_id: l.product_id, qty: Number(l.qty) })),
      start_date: v.start_date, end_date: v.end_date || null, lead_days: Number(v.lead_days) || 14, active: v.active,
    }
    try {
      await q(row.id ? db.from('standing_orders').update(body).eq('id', row.id) : db.from('standing_orders').insert(body))
      toast(t('saved')); await onSaved()
    } catch (e) { toast(errText(e), 'error') } finally { setBusy(false) }
  }
  async function remove() {
    if (!confirm(t('soDeleteConfirm'))) return
    try { await q(db.from('standing_orders').delete().eq('id', row.id)); toast(t('saved')); await onSaved() } catch (e) { toast(errText(e), 'error') }
  }

  return (
    <Modal title={row.id ? t('soEdit') : t('soAdd')} onClose={onClose} footer={<>
      {row.id && <button className="btn btn-danger-quiet" onClick={remove}>{t('delete')}</button>}
      <span className="grow" />
      <button className="btn" onClick={onClose}>{t('cancel')}</button>
      <button className="btn btn-primary" disabled={!ok || busy} onClick={save}>{t('save')}</button>
    </>}>
      <div className="form-grid">
        <Field label={t('customer')} span={2}>
          <select value={v.customer_id || ''} onChange={e => set('customer_id', e.target.value)}>
            <option value="">—</option>
            {data.customers.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <Field label={t('soDays')} span={2}>
          <div className="row-gap">{[1, 2, 3, 4, 5, 6, 7].map(d => (
            <label key={d} className="check"><input type="checkbox" checked={v.weekdays.includes(d)}
              onChange={e => set('weekdays', e.target.checked ? [...v.weekdays, d] : v.weekdays.filter(x => x !== d))} />{dayName(t.lang, d)}</label>))}</div>
        </Field>
        {v.lines.map((l, i) => {
          const portions = c?.portion_g && Number(l.qty) > 0 ? Math.round(l.qty * 1000 / c.portion_g) : null
          return (
            <Field key={i} label={`${t('product')} ${i + 1}`} span={2}
              hint={portions ? t('soPortionsHint', { n: portions, g: c.portion_g }) : null}>
              <div className="row-gap nowrap">
                <select value={l.product_id} onChange={e => setLine(i, 'product_id', e.target.value)}>
                  <option value="">—</option>
                  {data.products.map(p => <option key={p.id} value={p.id}>{pickName(t.lang, p)}</option>)}
                </select>
                <NumInput value={l.qty} min={0} step={0.1} onChange={x => setLine(i, 'qty', x)} style={{ width: 100 }} /> kg
                {c?.portion_g && <><NumInput value={l.qty ? Math.round(l.qty * 1000 / c.portion_g) : ''} min={0} step={1}
                  onChange={x => setLine(i, 'qty', x == null ? '' : Math.round(x * c.portion_g) / 1000)} style={{ width: 90 }} /> {t('soPortions')}</>}
              </div>
            </Field>)
        })}
        <div style={{ gridColumn: '1 / -1' }}><button className="btn btn-sm" onClick={() => set('lines', [...v.lines, { product_id: '', qty: '' }])}>＋ {t('product')}</button></div>
        <Field label={t('soStart')}><input type="date" value={v.start_date || ''} onChange={e => set('start_date', e.target.value)} /></Field>
        <Field label={t('soEnd')} hint={t('soEndHint')}><input type="date" value={v.end_date || ''} onChange={e => set('end_date', e.target.value)} /></Field>
        <Field label={t('soLead')} hint={t('soLeadHint')}><NumInput value={v.lead_days} min={1} max={60} step={1} onChange={x => set('lead_days', x)} /></Field>
        <Field label={t('notes')} span={2}><input value={v.notes || ''} onChange={e => set('notes', e.target.value)} /></Field>
      </div>
    </Modal>
  )
}
