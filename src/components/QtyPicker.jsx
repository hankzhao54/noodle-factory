import { Package } from 'lucide-react'
import { useT, fmtFt, fmtNum } from '../lib/i18n'
import ImageThumb from './ImageThumb'
import { NumInput } from './ui'
import { allergenName } from './LabelPrint'

// product rows with − / + steppers. items: [{id, name_*, unit, price, min_order_qty, pack_size_g}]
// info: product_info() map (portal) → each row gets a "Product information" section
// pack / setPack / packInfo (optional): per product packing choice, shown once a quantity is entered
export default function QtyPicker({ items, qty, setQty, info, producer, pack, setPack, packInfo, portionG }) {
  // only show the photo column when at least one product has a photo
  const withPhotos = items.some(p => p.image_path)
  const t = useT()
  const set = (id, v) => setQty(s => {
    const n = { ...s }
    if (!v || v <= 0) delete n[id]; else n[id] = Math.round(v * 1000) / 1000
    return n
  })
  return (
    <ul className="qty-list">
      {items.map(p => {
        const v = qty[p.id] || 0
        const step = p.unit === 'kg' ? 1 : 1
        const min = Number(p.min_order_qty) || 0
        const k = pack?.[p.id] || packInfo?.def || {}
        const fee = packInfo?.fees && !packInfo?.internal ? (k.vacuum ? packInfo.fees.vacuum : 0) + (k.portion_g ? packInfo.fees.portion : 0) : 0
        const lineSub = v > 0 && p.price != null ? v * (Number(p.price) + fee) : 0
        return (
          <li key={p.id} className={v ? 'has-qty' : ''}>
            {withPhotos && <ImageThumb path={p.image_path} size={68} />}
            <div className="qty-info">
              <div className="qty-title-row">
                <span className="qty-name">{t.pick(p)}</span>
                {lineSub > 0 && <span className="qty-sub">{fmtFt(lineSub, t.lang)}</span>}
              </div>
              <span className="qty-meta">
                {p.price != null ? (portionG > 0 && p.unit === 'kg'
                  ? <b className="qty-price">{fmtFt(Math.round((Number(p.price) + fee) * portionG / 10) / 100, t.lang)} / {t('portionOne')}</b>
                  : <b className="qty-price">{fmtFt(p.price, t.lang)} / {p.unit}</b>) : p.unit}
                {p.pack_size_g ? ` · ${p.pack_size_g} g` : ''}
                {min > 0 ? ` · ${t('minOrderNote')} ${fmtNum(min, t.lang)}${portionG ? ` kg (${Math.round(min * 1000 / portionG)} ${t('soPortions')})` : ''}` : ''}
              </span>
              {p.unit === 'kg' && (
                <div className="qty-quick">
                  {[5, 10, 20].map(q => (
                    <button key={q} type="button" className="qty-pill" onClick={() => set(p.id, Math.max(v + q, min))}>+{q}</button>
                  ))}
                  {v > 0 && <button type="button" className="qty-pill is-clear" onClick={() => set(p.id, 0)}>0</button>}
                </div>
              )}
            </div>
            <div className="stepper">
              <button type="button" aria-label="−" disabled={!v} onClick={() => set(p.id, v - step < min ? 0 : v - step)}>−</button>
              <NumInput min={0} aria-label={`${t.pick(p)} ${t('qty')}`}
                value={v || null} placeholder="0" onChange={n => set(p.id, n || 0)} />
              <button type="button" aria-label="+" onClick={() => set(p.id, Math.max(v + step, min))}>+</button>
              <span className="unit">{p.unit}</span>
            </div>
            {portionG > 0 && p.unit === 'kg' && (
              <div className="portion-qty">
                <NumInput min={0} step={1} aria-label={`${t.pick(p)} ${t('soPortions')}`} placeholder="0"
                  value={v ? Math.round(v * 1000 / portionG) : null}
                  onChange={n => set(p.id, n ? n * portionG / 1000 : 0)} />
                <span className="unit">{t('soPortions')} × {portionG} g</span>
              </div>)}
            {v > 0 && setPack && <PackPicker value={pack?.[p.id] || packInfo?.def || {}} fees={packInfo?.fees} internal={packInfo?.internal}
              defaultG={p.pack_size_g} onChange={x => setPack(s => ({ ...s, [p.id]: x }))} />}
            {info?.[p.id] && <ProductInfo pi={info[p.id]} producer={producer} />}
          </li>
        )
      })}
    </ul>
  )
}

export const cartTotal = (items, qty, pack, def, fees) =>
  items.reduce((s, p) => {
    const k = pack?.[p.id] || def || {}
    const fee = fees ? (k.vacuum ? fees.vacuum : 0) + (k.portion_g ? fees.portion : 0) : 0
    return s + (qty[p.id] || 0) * (Number(p.price || 0) + fee)
  }, 0)

// packing choice for one line: none / vacuum bags / portions of N g / portions + vacuum
export function PackPicker({ value, onChange, fees, internal, defaultG, compact }) {
  const t = useT()
  const mode = value.portion_g != null ? (value.vacuum ? 'both' : 'portion') : value.vacuum ? 'vacuum' : 'none'
  const fee = n => internal || !fees ? '' : ` (+${fmtFt(n, t.lang)}/kg)`
  const setMode = m => onChange({
    vacuum: m === 'vacuum' || m === 'both',
    portion_g: m === 'portion' || m === 'both' ? (value.portion_g ?? (defaultG || 0)) : null,
  })
  return (
    <div className={'pack-pick' + (compact ? ' compact' : '')}>
      <span className="pack-ico" aria-hidden><Package size={15} strokeWidth={2} /></span>
      <select aria-label={t('packing')} value={mode} onChange={e => setMode(e.target.value)}>
        <option value="none">{t('packNone')}</option>
        <option value="vacuum">{t('packVacuum', { bag: fees?.bag || '2–3 kg' })}{fee(fees?.vacuum)}</option>
        <option value="portion">{t('packPortion')}{fee(fees?.portion)}</option>
        <option value="both">{t('packPortionVacuum')}{fee((fees?.vacuum || 0) + (fees?.portion || 0))}</option>
      </select>
      {(mode === 'portion' || mode === 'both') && <label className="pack-g">
        <NumInput className="input-sm" min={10} max={10000} value={value.portion_g || null} placeholder="120"
          aria-label={t('portionSize')} onChange={n => onChange({ ...value, portion_g: n ? Math.round(n) : 0 })} /> g / {t('portionUnit')}</label>}
      {(mode === 'portion' || mode === 'both') && !(value.portion_g >= 10) && <span className="text-short small">{t('portionNeeded')}</span>}
    </div>
  )
}
export const packOk = k => !k || k.portion_g == null || k.portion_g >= 10

function ProductInfo({ pi, producer }) {
  const t = useT()
  const lang = ['hu', 'en', 'zh'].includes(t.lang) ? t.lang : 'hu'
  const net = pi.label_qty_kg ? `${fmtNum(pi.label_qty_kg, t.lang, 3)} kg` : pi.pack_size_g ? `${pi.pack_size_g} g` : null
  return (
    <details className="prod-info">
      <summary>{t('productInfo')}</summary>
      <dl>
        <dt>{t('ingredientsL')}</dt>
        <dd>{pi.ingredients.length ? pi.ingredients.map((x, i) => (
          <span key={i}>{i ? ', ' : ''}{x.allergen ? <b>{x[lang] || x.hu}</b> : (x[lang] || x.hu)}</span>)) : '–'}</dd>
        <dt>{t('allergens')}</dt>
        <dd>{pi.allergens.length ? <b>{pi.allergens.map(a => allergenName(a, lang)).join(', ')}</b> : '–'}</dd>
        {net && <><dt>{t('netQty')}</dt><dd>{net}</dd></>}
        <dt>{t('storage')}</dt><dd>{pi.storage || '–'}</dd>
        {pi.shelf_life_days != null && <><dt>{t('shelfLifeL')}</dt><dd>{t('daysFromProduction', { n: pi.shelf_life_days })}</dd></>}
        {producer && <><dt>{t('producerL')}</dt><dd>{producer}</dd></>}
      </dl>
      {pi.description && <p className="muted small">{pi.description}</p>}
    </details>
  )
}
