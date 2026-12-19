import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { Search, ArrowRight, ClipboardList, Store, UtensilsCrossed, Hash } from 'lucide-react'
import { db, q } from '../lib/supabase'
import { useT } from '../lib/i18n'

// Global Cmd/Ctrl+K command palette: jump to any page or search orders / customers / products / lots
export default function CommandPalette({ open, onClose, navItems = [] }) {
  const t = useT()
  const navigate = useNavigate()
  const inputRef = useRef(null)
  const [term, setTerm] = useState('')
  const [idx, setIdx] = useState(0)
  const [cache, setCache] = useState(null)

  useEffect(() => {
    if (!open) return
    setTerm(''); setIdx(0)
    setTimeout(() => inputRef.current?.focus(), 10)
    if (cache) return
    let live = true
    Promise.all([
      q(db.from('orders').select('id,no,delivery_date,status,customer:customers(name)').order('created_at', { ascending: false }).limit(80)).catch(() => []),
      q(db.from('customers').select('id,name,type').order('name').limit(100)).catch(() => []),
      q(db.from('products').select('id,name_zh,name_en,name_hu,code').eq('active', true).order('sort')).catch(() => []),
      q(db.from('production_batches').select('id,lot_no,product_id').not('lot_no', 'is', null).order('done_at', { ascending: false }).limit(40)).catch(() => []),
    ]).then(([orders, customers, products, batches]) => {
      if (live) setCache({ orders, customers, products, batches })
    })
    return () => { live = false }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const results = useMemo(() => {
    const s = term.trim().toLowerCase()
    const pages = navItems
      .filter(it => !s || it.label.toLowerCase().includes(s) || it.to.toLowerCase().includes(s))
      .map(it => ({ kind: 'page', id: 'p:' + it.to, label: it.label, sub: it.group, to: it.to, Icon: it.Icon }))
    if (!s || !cache) return pages.slice(0, 12)

    const out = [...pages.slice(0, 5)]
    const numQ = s.replace(/^#/, '')
    cache.orders
      .filter(o => String(o.no).includes(numQ) || (o.customer?.name || '').toLowerCase().includes(s))
      .slice(0, 5)
      .forEach(o => out.push({
        kind: 'order', id: 'o:' + o.id, label: `#${o.no} · ${o.customer?.name || ''}`,
        sub: `${o.delivery_date} · ${t('o_' + o.status)}`, to: '/orders', Icon: ClipboardList,
      }))
    cache.batches
      .filter(b => (b.lot_no || '').toLowerCase().includes(s))
      .slice(0, 4)
      .forEach(b => out.push({
        kind: 'lot', id: 'b:' + b.id, label: b.lot_no,
        sub: t('lot'), to: `/trace/${encodeURIComponent(b.lot_no)}`, Icon: Hash,
      }))
    cache.customers
      .filter(c => (c.name || '').toLowerCase().includes(s))
      .slice(0, 4)
      .forEach(c => out.push({
        kind: 'customer', id: 'c:' + c.id, label: c.name,
        sub: t('nav_customers'), to: '/customers', Icon: Store,
      }))
    cache.products
      .filter(p => [p.name_zh, p.name_en, p.name_hu, p.code].some(x => (x || '').toLowerCase().includes(s)))
      .slice(0, 4)
      .forEach(p => out.push({
        kind: 'product', id: 'pr:' + p.id, label: t.pick(p),
        sub: p.code || t('nav_products'), to: '/products', Icon: UtensilsCrossed,
      }))
    return out.slice(0, 14)
  }, [term, navItems, cache, t])

  useEffect(() => { setIdx(0) }, [term])

  if (!open) return null

  const go = item => {
    if (!item) return
    onClose()
    navigate(item.to)
  }

  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(results.length - 1, i + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)) }
    else if (e.key === 'Enter' && results[idx]) { e.preventDefault(); go(results[idx]) }
  }

  const ph = t.lang === 'zh' ? '跳转页面，或搜订单号 / 客户 / 批号…'
    : t.lang === 'en' ? 'Jump to page, or search #order / customer / lot…'
    : 'Oldal megnyitása, vagy rendelés / ügyfél / tétel keresése…'

  return createPortal(
    <div className="cmdk-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKey}>
        <div className="cmdk-head">
          <Search size={17} strokeWidth={2} className="muted" />
          <input ref={inputRef} value={term} onChange={e => setTerm(e.target.value)} placeholder={ph} />
          <kbd className="kbd">ESC</kbd>
        </div>
        <ul className="cmdk-list">
          {results.length === 0 ? (
            <li className="cmdk-empty">{t('nothingYet')}</li>
          ) : results.map((item, i) => {
            const Ic = item.Icon || ArrowRight
            return (
              <li key={item.id}>
                <button type="button" className={i === idx ? 'cmdk-item on' : 'cmdk-item'}
                  onMouseEnter={() => setIdx(i)} onClick={() => go(item)}>
                  <Ic size={16} strokeWidth={1.9} className="cmdk-ico" />
                  <span className="cmdk-label">{item.label}</span>
                  {item.sub && <span className="cmdk-sub">{item.sub}</span>}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>,
    document.body
  )
}
