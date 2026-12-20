import { useEffect, useState } from 'react'
import { Eye, MapPin, Clock, ShoppingBag, Sparkles } from 'lucide-react'
import { db, q, todayISO } from '../lib/supabase'
import { useData } from '../lib/useData'
import { useT, fmtFt, fmtNum, fmtDate } from '../lib/i18n'
import { Loading, ErrorBox, Empty, PageHead, useToast } from '../components/ui'
import QtyPicker, { cartTotal, packOk } from '../components/QtyPicker'
import { packFees } from '../lib/packing'
import { dateProblem, nextDates, deliveryDays, dayName, holidayOf, minOrderDate } from '../lib/orderRules'
import { usePublicInfo } from '../lib/publicInfo'

// Admin-only preview of the customer ordering portal (read-only: never places a real order).
export default function PortalPreview() {
  const t = useT()
  const toast = useToast()
  const info = usePublicInfo()
  const [customerId, setCustomerId] = useState('')
  const [storeId, setStoreId] = useState('')
  const [qty, setQty] = useState({})
  const [pack, setPack] = useState({})
  const [date, setDate] = useState('')
  const [urgent, setUrgent] = useState(false)
  const [notes, setNotes] = useState('')

  const base = useData(async () => {
    const [customers, products, locations, pinfo, rules, urgentRow] = await Promise.all([
      q(db.from('customers').select('id,name,type,address,pack_vacuum,portion_g,delivery_weekdays,active').eq('active', true).order('type').order('name')),
      q(db.from('products').select('id,name_zh,name_en,name_hu,unit,base_price,min_order_qty,pack_size_g,sort,image_path,active').eq('active', true).eq('visible_to_customers', true).order('sort')),
      q(db.from('customer_locations').select('id,customer_id,name,address,delivery_weekdays,active').eq('active', true).order('sort').order('name')),
      q(db.rpc('product_info')).catch(() => null),
      q(db.rpc('order_rules')).catch(() => null),
      q(db.from('settings').select('value').eq('key', 'urgent_orders').maybeSingle()).catch(() => null),
    ])
    return { customers, products, locations, pinfo, rules, urgentMode: urgentRow?.value || 'all' }
  }, [])

  // default to the first wholesale (external) customer so prices & storefront cards show immediately
  useEffect(() => {
    if (!base.data || customerId) return
    const list = base.data.customers
    const ext = list.find(c => c.type === 'wholesale') || list[0]
    if (ext) setCustomerId(ext.id)
  }, [base.data, customerId])

  const prices = useData(() => customerId
    ? q(db.rpc('prices_for_customer', { p_customer: customerId })).catch(() => [])
    : Promise.resolve([]), [customerId])

  if (base.error) return <div className="page"><ErrorBox error={base.error} /></div>
  if (!base.data) return <div className="page"><Loading /></div>

  const { customers, products, locations, pinfo, rules: baseRules, urgentMode } = base.data
  const me = customers.find(c => c.id === customerId) || customers[0]
  if (!me) return <div className="page"><Empty /></div>

  const stores = locations.filter(l => l.customer_id === me.id)
  const store = stores.find(l => l.id === storeId) || (stores.length === 1 ? stores[0] : null)
  const internal = me.type === 'internal'
  const canUrgent = urgentMode === 'all' || (urgentMode === 'internal' && internal)
  const priceMap = Object.fromEntries((prices.data || []).map(x => [x.product_id, x.price]))
  const catalog = products.map(p => ({
    ...p,
    price: internal ? null : (priceMap[p.id] ?? p.base_price),
  }))

  const myWeekdays = store?.delivery_weekdays?.length ? store.delivery_weekdays : (me.delivery_weekdays || [])
  const rules = baseRules ? { ...baseRules, my_weekdays: myWeekdays, urgent: canUrgent } : null
  const urgentRules = rules && { ...rules, earliest: todayISO(), weekdays: '', my_weekdays: [], closed_dates: '' }
  const isUrgent = canUrgent && urgent
  const options = nextDates(isUrgent ? urgentRules : rules, 6)
  const pickedDate = date || options[0] || todayISO(1)
  const rawProblem = dateProblem(rules, pickedDate)
  const problem = isUrgent ? (pickedDate < todayISO() ? 'too_late' : dateProblem(urgentRules, pickedDate)) : rawProblem
  const holiday = holidayOf(rules, pickedDate)
  const days = rules ? deliveryDays(rules).map(d => dayName(t.lang, d)).join(', ') : ''

  function toggleUrgent() {
    const on = !isUrgent
    setUrgent(on)
    if (on) setDate(nextDates(urgentRules, 1)[0] || todayISO())
    else if (dateProblem(rules, pickedDate)) setDate(nextDates(rules, 1)[0] || '')
  }

  const fees = packFees(info)
  const packDef = { vacuum: !!me.pack_vacuum, portion_g: me.portion_g ?? null }
  const packOf = id => pack[id] || packDef
  const total = cartTotal(catalog, qty, pack, packDef, internal ? null : fees)
  const count = Object.keys(qty).length
  const totalKg = Math.round(Object.entries(qty).reduce((s, [, v]) => s + Number(v || 0), 0) * 10) / 10
  const packBad = Object.keys(qty).some(id => !packOk(packOf(id)))

  const previewNote = t.lang === 'zh'
    ? '仅预览模式：体验客户看到的下单页面，不会真的提交订单'
    : t.lang === 'en'
    ? 'Preview mode: simulates the customer ordering portal without placing real orders'
    : 'Előnézeti mód: a vevői rendelési felület megtekintése valódi rendelés leadása nélkül'
  const demoPlaced = t.lang === 'zh'
    ? '预览模式：未实际下单'
    : t.lang === 'en'
    ? 'Preview mode: no real order placed'
    : 'Előnézeti mód: nem történt valódi rendelés'

  return (
    <div className="page">
      <PageHead title={<><Eye size={22} strokeWidth={2} />{t('nav_portalPreview')}</>}>
        <select style={{ width: 'auto', minWidth: 220 }} value={me.id} aria-label={t('customer')}
          onChange={e => { setCustomerId(e.target.value); setStoreId(''); setDate(''); setUrgent(false); setQty({}); setPack({}) }}>
          {customers.map(c => (
            <option key={c.id} value={c.id}>
              {c.name} ({t(c.type)})
            </option>
          ))}
        </select>
      </PageHead>
      <p className="note-box small" style={{ marginTop: 0, marginBottom: 18 }}>
        <Eye size={14} strokeWidth={2} className="ico" /> {previewNote}
      </p>

      <div className="portal-preview-wrap">
        <div className="portal">
          <header className="portal-head">
            <div className="portal-brand">
              <img src="/icon.svg" alt="" width="28" height="28" />
              <span>{me.name}{store ? ` · ${store.name}` : ''}</span>
            </div>
            <span className={`tag tag-${me.type}`}>{t(me.type)}</span>
          </header>

          <div className="order-sheet">
            <div className="portal-hero">
              <div className="portal-hero-top">
                <span className="portal-hero-badge"><Sparkles size={13} strokeWidth={2.2} />{t('appName')}</span>
                {rules?.cutoff && <span className="portal-hero-pill"><Clock size={13} strokeWidth={2} />{rules.cutoff}</span>}
              </div>
              <h2>{me.name}{store ? ` · ${store.name}` : ''}</h2>
              {(store ? store.address : me.address) && (
                <p className="portal-hero-addr"><MapPin size={14} strokeWidth={2} />{store ? store.address : me.address}</p>
              )}
            </div>

            <div className="sheet-head">
              {stores.length > 1 && <>
                <span className="field-label">{t('deliverTo')}</span>
                <div className="date-chips">
                  {stores.map(l => (
                    <button key={l.id} type="button" className={l.id === (store?.id || '') ? 'chip on' : 'chip'}
                      onClick={() => setStoreId(l.id)}>{l.name}</button>
                  ))}
                </div>
              </>}
              <span className="field-label">{t('deliveryDate')}</span>
              {options.length > 0 && (
                <div className="date-chips">
                  {options.map(d => {
                    const h = holidayOf(rules, d)
                    return (
                    <button key={d} type="button" title={h?.name || ''} className={d === pickedDate ? 'chip on' : 'chip'}
                      onClick={() => setDate(d)}>{fmtDate(d, t.lang)}{h ? ' · ✦' : ''}</button>)
                  })}
                </div>
              )}
              <label className="field date-other"><span className="muted small">{t('otherDate')}</span>
                <input type="date" min={isUrgent ? todayISO() : minOrderDate(rules) || todayISO()} value={pickedDate} onChange={e => setDate(e.target.value)} /></label>
              {canUrgent && (
                <button type="button" className={isUrgent ? 'chip chip-urgent on' : 'chip chip-urgent'} aria-pressed={isUrgent} onClick={toggleUrgent}>
                  🚨 {t('urgentOrder')}
                </button>
              )}
              {isUrgent && <p className="urgent-note small">{t('urgentNote')}</p>}
              {holiday && !problem && <p className="note-box small" style={{ marginTop: 4 }}>{t('holidayNotice', { name: holiday.name })}</p>}
              {problem && <p className="error-box small">{t('dp_' + problem)}{canUrgent && !isUrgent && ['no_delivery_day', 'not_your_day'].includes(problem) ? ' ' + t('urgentHint') : ''}</p>}
              {rules && <p className="muted small">{t('rulesNote', { cutoff: rules.cutoff || '–', days })}</p>}
            </div>

            {catalog.length === 0 ? <Empty /> : (
              <QtyPicker items={catalog} qty={qty} setQty={setQty} info={pinfo}
                pack={pack} setPack={setPack} packInfo={{ def: packDef, fees, internal }}
                producer={info ? [info.company_name, info.company_address].filter(Boolean).join(', ') : null} />
            )}

            <label className="field"><span className="field-label">{t('notes')}</span>
              <textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></label>

            <div className={`cart-bar ${count > 0 ? 'has-items' : ''}`}>
              <div className="cart-summary">
                <div className="cart-main">
                  <ShoppingBag size={18} strokeWidth={2} />
                  <b>{internal ? `${fmtNum(totalKg, t.lang)} kg` : fmtFt(total, t.lang)}</b>
                  {!internal && <span className="cart-net">{t('netPrice')}</span>}
                </div>
                <span className="cart-sub">
                  {count ? `${t('itemsN', { n: count })} · ${fmtNum(totalKg, t.lang)} kg` : t('emptyCart')}
                  {!internal && count > 0 ? ` · ${t('noPayment')}` : ''}
                </span>
              </div>
              <button type="button" className="btn btn-primary cart-cta" disabled={!count || !!problem || packBad}
                onClick={() => toast(demoPlaced)}>
                {isUrgent ? '🚨 ' + t('placeUrgent') : t('placeOrder')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
