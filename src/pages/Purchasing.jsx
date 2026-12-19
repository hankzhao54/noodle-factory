import { useState } from 'react'
import { db, q, todayISO } from '../lib/supabase'
import { useData } from '../lib/useData'
import { useT, fmtFt, fmtNum, fmtDate } from '../lib/i18n'
import { Modal, Field, Empty, Loading, ErrorBox, PageHead, Status, Tabs, NumInput, useToast, errText } from '../components/ui'
import ReceiveLabels from '../components/ReceiveLabels'

export default function Purchasing() {
  const t = useT()
  const toast = useToast()
  const [filter, setFilter] = useState('open')
  const [open, setOpen] = useState(null)        // PO being edited / received
  const [labelsFor, setLabelsFor] = useState(null)  // PO id to print goods-in labels for
  const [draftBusy, setDraftBusy] = useState(null)
  const { data, loading, error, reload } = useData(async () => {
    const [pos, suppliers, materials, low] = await Promise.all([
      q(db.from('purchase_orders').select('*, purchase_order_lines(qty, unit_price)').order('created_at', { ascending: false }).limit(200)),
      q(db.from('suppliers').select('id,name').eq('active', true).order('name')),
      q(db.from('materials').select('id,name_zh,name_en,name_hu,unit,cost_per_unit,pack_size,default_supplier_id').eq('active', true).order('name_zh')),
      q(db.from('material_stock').select('*').eq('below_min', true)),
    ])
    return { pos, suppliers, materials, low }
  })

  if (loading && !data) return <div className="page"><Loading /></div>
  if (!data) return <div className="page"><ErrorBox error={error} /></div>
  const supName = id => data.suppliers.find(s => s.id === id)?.name || '–'
  const pos = data.pos.filter(p => filter === 'all' || (filter === 'open' ? ['draft', 'ordered'].includes(p.status) : p.status === filter))

  const packSizeOf = Object.fromEntries((data?.materials || []).map(m => [m.id, m.pack_size]))
  // create a draft PO for one supplier, pre-filled with every low item from that supplier
  async function draftFromLow(supplierId) {
    if (draftBusy) return
    setDraftBusy(supplierId)
    try {
      const po = await q(db.from('purchase_orders').insert({ supplier_id: supplierId }).select().single())
      const lines = data.low.filter(m => m.default_supplier_id === supplierId).map(m => ({
        po_id: po.id, material_id: m.id, unit_price: m.cost_per_unit,
        qty: (() => {      // round up to whole bags when the material comes in bags
          const need = Math.max(Number(m.min_stock) * 2 - Number(m.on_hand), 1)
          const pack = Number(packSizeOf[m.id]) || 0
          return pack ? Math.ceil(need / pack) * pack : need
        })(),
      }))
      if (lines.length) await q(db.from('purchase_order_lines').insert(lines))
      await reload(); setOpen(po)
    } catch (e) { toast(errText(e), 'error') }
    finally { setDraftBusy(null) }
  }

  const lowBySupplier = {}
  data.low.forEach(m => { const k = m.default_supplier_id || ''; (lowBySupplier[k] ||= []).push(m) })

  return (
    <div className="page">
      <PageHead title={t('nav_purchasing')}>
        <button className="btn btn-primary" onClick={() => setOpen({ supplier_id: data.suppliers[0]?.id, order_date: todayISO() })}>{t('newPO')}</button>
      </PageHead>

      {data.low.length > 0 && (
        <section className="notice">
          <h2>{t('suggestReorder')}</h2>
          <ul className="low-list">
            {Object.entries(lowBySupplier).map(([sid, items]) => (
              <li key={sid}>
                <span className="low-sup">{sid ? supName(sid) : '–'}</span>
                <span className="low-items">{items.map(m => `${t.pick(m)} ${fmtNum(m.on_hand, t.lang)}/${fmtNum(m.min_stock, t.lang)} ${m.unit}` + (Number(m.on_order) > 0 ? ` (${t('onOrder')} ${fmtNum(m.on_order, t.lang)})` : '')).join(' · ')}</span>
                {sid && <button className="btn btn-sm" disabled={draftBusy === sid} onClick={() => draftFromLow(sid)}>{t('addToPO')}</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <Tabs value={filter} onChange={setFilter} tabs={[
        ['open', `${t('po_draft')} / ${t('po_ordered')}`], ['received', t('po_received')], ['all', t('all')],
      ]} />
      {pos.length === 0 ? <Empty /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr>
            <th>#</th><th>{t('supplier')}</th><th>{t('date')}</th><th>{t('expected')}</th>
            <th>{t('status')}</th><th className="num">{t('total')}</th><th />
          </tr></thead>
          <tbody>{pos.map(p => (
            <tr key={p.id} className="clickable" onClick={() => setOpen(p)}>
              <td className="mono-num">P{p.no}</td>
              <td><b>{supName(p.supplier_id)}</b></td>
              <td>{fmtDate(p.order_date, t.lang)}</td>
              <td>{fmtDate(p.expected_date, t.lang)}</td>
              <td><Status value={p.status} prefix="po" /></td>
              <td className="num">{fmtFt(p.purchase_order_lines.reduce((s, l) => s + l.qty * l.unit_price, 0), t.lang)}</td>
              <td className="act"><button className="btn btn-quiet">{p.status === 'ordered' ? t('receive') : t('edit')}</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}

      {open && <POEditor po={open} data={data} supName={supName}
        onClose={() => setOpen(null)}
        onDone={async printId => { setOpen(null); await reload(); if (printId) setLabelsFor(printId) }}
        onPrint={id => { setOpen(null); setLabelsFor(id) }} />}
      {labelsFor && <ReceiveLabels poId={labelsFor} onClose={() => setLabelsFor(null)} />}
    </div>
  )
}

// quantities are stored in the material's unit (kg); materials with a pack size are entered in bags
const packOf = m => Number(m?.pack_size) > 0 ? Number(m.pack_size) : null
const r3 = x => Math.round(x * 1000) / 1000

function POEditor({ po, data, supName, onClose, onDone, onPrint }) {
  const t = useT()
  const toast = useToast()
  const [head, setHead] = useState({ supplier_id: po.supplier_id, order_date: po.order_date, expected_date: po.expected_date || '', notes: po.notes || '' })
  const { data: loaded } = useData(() => po.id
    ? q(db.from('purchase_order_lines').select('*').eq('po_id', po.id))
    : Promise.resolve([]), [po.id])
  const [lines, setLines] = useState(null)
  const L = lines ?? loaded?.map(l => ({ ...l, received_qty: l.received_qty ?? l.qty, expiry_date: l.expiry_date || '', lot_no: l.lot_no || '' }))
  const editable = !po.id || po.status === 'draft' || po.status === 'ordered'
  const receiving = po.status === 'ordered'
  const mat = id => data.materials.find(m => m.id === id) || {}
  const setLine = (i, patch) => setLines(L.map((l, j) => j === i ? { ...l, ...patch } : l))
  const [busy, setBusy] = useState(false)
  const [printAfter, setPrintAfter] = useState(true)

  async function persist(status) {
    // "ordered" is set only after the lines are saved: a supplier ordered via Slack gets the full list
    const late = status === 'ordered' && po.status !== 'ordered'
    const payload = { ...head, expected_date: head.expected_date || null, ...(status && !late ? { status } : {}) }
    const saved = po.id
      ? await q(db.from('purchase_orders').update(payload).eq('id', po.id).select().single())
      : await q(db.from('purchase_orders').insert(payload).select().single())
    if (status === 'cancelled' || po.status === 'received') return saved
    const keep = L.filter(l => l.material_id && l.qty > 0)
    // replace lines (simple + safe while the PO is not received yet)
    await q(db.from('purchase_order_lines').delete().eq('po_id', saved.id))
    const inserted = keep.length
      ? await q(db.from('purchase_order_lines').insert(keep.map(l => ({
          po_id: saved.id, material_id: l.material_id, qty: l.qty, unit_price: l.unit_price || 0,
        }))).select('id'))
      : []
    if (late) return { po: await q(db.from('purchase_orders').update({ status }).eq('id', saved.id).select().single()), keep, inserted }
    return { po: saved, keep, inserted }
  }

  async function save(status) {
    setBusy(true)
    try { await persist(status); toast(t('saved')); onDone() }
    catch (e) { toast(errText(e), 'error'); setBusy(false) }
  }

  async function receive() {
    setBusy(true)
    try {
      const { keep, inserted } = await persist()
      // pair by row index so duplicate materials on one PO keep their own lot / qty / expiry
      const payload = inserted.map((row, idx) => {
        const l = keep[idx] || {}
        return { line_id: row.id, received_qty: l.received_qty ?? l.qty, lot_no: l.lot_no || '', expiry_date: l.expiry_date || '' }
      })
      await q(db.rpc('receive_purchase_order', { p_po_id: po.id, p_lines: payload }))
      toast(t('po_received')); onDone(printAfter ? po.id : null)
    } catch (e) { toast(errText(e), 'error'); setBusy(false) }
  }

  if (!L) return <Modal title="…" onClose={onClose}><Loading /></Modal>
  const total = L.reduce((s, l) => s + (l.qty || 0) * (l.unit_price || 0), 0)

  return (
    <Modal wide onClose={onClose} title={po.id ? `P${po.no} · ${supName(po.supplier_id)}` : t('newPO')}>
      <div className="form-grid">
        <Field label={t('supplier')}>
          <select value={head.supplier_id || ''} disabled={!editable} onChange={e => setHead({ ...head, supplier_id: e.target.value })}>
            {data.suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label={t('date')}><input type="date" disabled={!editable} value={head.order_date || ''} onChange={e => setHead({ ...head, order_date: e.target.value })} /></Field>
        <Field label={t('expected')}><input type="date" disabled={!editable} value={head.expected_date} onChange={e => setHead({ ...head, expected_date: e.target.value })} /></Field>
        <Field label={t('notes')}><input disabled={!editable} value={head.notes} onChange={e => setHead({ ...head, notes: e.target.value })} /></Field>
      </div>

      <div className="table-wrap"><table className="table compact">
        <thead><tr>
          <th>{t('nav_materials')}</th><th className="num">{t('qtyBags')}</th><th className="num">{t('priceBag')}</th>
          {(receiving || po.status === 'received') && <><th className="num">{t('received')}</th><th>{t('lot')}</th><th>{t('expiry')}</th></>}
          <th className="num">{t('total')}</th>{editable && !receiving && <th />}
        </tr></thead>
        <tbody>{L.map((l, i) => (
          <tr key={i}>
            <td>{editable && !l.id ? (
              <select value={l.material_id || ''} onChange={e => {
                const m = mat(e.target.value)
                setLine(i, { material_id: e.target.value, unit_price: m.cost_per_unit, qty: l.qty ?? (packOf(m) || null) })
              }} aria-label={t('nav_materials')}>
                <option value="">–</option>
                {data.materials.map(m => <option key={m.id} value={m.id}>{t.pick(m)}{packOf(m) ? ` · ${fmtNum(packOf(m), t.lang)} ${m.unit}/${t('bag')}` : ` (${m.unit})`}</option>)}
              </select>
            ) : <>{t.pick(mat(l.material_id))} <span className="muted">{packOf(mat(l.material_id)) ? `${fmtNum(packOf(mat(l.material_id)), t.lang)} ${mat(l.material_id).unit}/${t('bag')}` : mat(l.material_id).unit}</span></>}</td>
            <QtyCell m={mat(l.material_id)} value={l.qty} editable={editable} onChange={x => setLine(i, { qty: x })} label={t('qty')} />
            <PriceCell m={mat(l.material_id)} value={l.unit_price} editable={editable} onChange={x => setLine(i, { unit_price: x })} />
            {receiving && <>
              <QtyCell m={mat(l.material_id)} value={l.received_qty} editable onChange={x => setLine(i, { received_qty: x })} label={t('received')} />
              <td><input className="input-sm" value={l.lot_no} onChange={e => setLine(i, { lot_no: e.target.value })} aria-label={t('lot')} /></td>
              <td><input type="date" className="input-sm" value={l.expiry_date} onChange={e => setLine(i, { expiry_date: e.target.value })} aria-label={t('expiry')} /></td>
            </>}
            {po.status === 'received' && <>
              <QtyCell m={mat(l.material_id)} value={l.received_qty} /><td>{l.lot_no || '–'}</td><td>{fmtDate(l.expiry_date, t.lang)}</td>
            </>}
            <td className="num">{fmtFt((l.qty || 0) * (l.unit_price || 0), t.lang)}</td>
            {editable && !receiving && <td className="act"><button className="btn-icon" aria-label={t('delete')} onClick={() => setLines(L.filter((_, j) => j !== i))}>×</button></td>}
          </tr>
        ))}</tbody>
        <tfoot><tr><td colSpan={2}>
          {editable && !receiving && <button className="btn btn-sm" onClick={() => setLines([...L, { material_id: '', qty: null, unit_price: 0 }])}>{t('addLine')}</button>}
        </td><td colSpan={receiving || po.status === 'received' ? 4 : 1} /><td className="num"><b>{fmtFt(total, t.lang)}</b></td></tr></tfoot>
      </table></div>

      <div className="modal-foot">
        {po.id && editable && <button className="btn btn-danger-quiet" disabled={busy} onClick={() => save('cancelled')}>{t('cancelOrder')}</button>}
        {po.status === 'received' && <button className="btn" onClick={() => onPrint(po.id)}>{t('printLabels')}</button>}
        {receiving && <label className="check-inline"><input type="checkbox" checked={printAfter} onChange={e => setPrintAfter(e.target.checked)} />{t('printAfterReceive')}</label>}
        <span className="grow" />
        <button className="btn" onClick={onClose}>{t('close')}</button>
        {editable && <button className="btn" disabled={busy} onClick={() => save()}>{t('save')}</button>}
        {(!po.id || po.status === 'draft') && <button className="btn btn-primary" disabled={busy} onClick={() => save('ordered')}>{t('markOrdered')}</button>}
        {receiving && <button className="btn btn-primary" disabled={busy} onClick={receive}>{t('receive')}</button>}
      </div>
    </Modal>
  )
}

// quantity in bags when the material has a pack size (stored in kg), with the kg shown underneath
function QtyCell({ m, value, editable, onChange, label }) {
  const t = useT()
  const pack = packOf(m)
  const unit = m?.unit || ''
  if (!pack) return (
    <td className="num">{editable ? <NumInput className="input-sm" value={value} onChange={onChange} aria-label={label} /> : fmtNum(value, t.lang)} <span className="unit">{unit}</span></td>
  )
  const bags = value == null ? null : r3(Number(value) / pack)
  return (
    <td className="num">
      {editable
        ? <NumInput className="input-sm" value={bags} min={0} onChange={x => onChange(x == null ? null : r3(x * pack))} aria-label={`${label} (${t('bag')})`} />
        : fmtNum(bags, t.lang)} <span className="unit">{t('bag')}</span>
      {value != null && <div className="muted small">= {fmtNum(value, t.lang)} {unit}</div>}
    </td>
  )
}

// price per bag when the material has a pack size (stored per kg)
function PriceCell({ m, value, editable, onChange }) {
  const t = useT()
  const pack = packOf(m)
  if (!pack) return (
    <td className="num">{editable ? <NumInput className="input-sm" value={value} onChange={onChange} aria-label={t('price')} /> : fmtFt(value, t.lang)}
      <div className="muted small">/ {m?.unit || ''}</div></td>
  )
  const perBag = value == null ? null : Math.round(Number(value) * pack)
  return (
    <td className="num">
      {editable
        ? <NumInput className="input-sm" value={perBag} min={0} onChange={x => onChange(x == null ? null : Math.round(x / pack * 100) / 100)} aria-label={`${t('price')} / ${t('bag')}`} />
        : fmtFt(perBag, t.lang)}
      <div className="muted small">/ {t('bag')} · {fmtFt(value, t.lang)}/{m.unit}</div>
    </td>
  )
}
