import { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { Toaster, toast as sonnerToast } from 'sonner'
import { X } from 'lucide-react'
import { useT, fmtNum, translate } from '../lib/i18n'
import { logError } from '../lib/errorLog'

/* ---------- toast (powered by Sonner) ---------- */
const ToastCtx = createContext(() => {})
export const useToast = () => useContext(ToastCtx)
export function ToastProvider({ children }) {
  const show = useCallback((text, kind = 'ok') => {
    if (!text) return
    if (kind === 'error') sonnerToast.error(String(text), { duration: 6000 })
    else sonnerToast.success(String(text), { duration: 2800 })
  }, [])
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <Toaster
        position="bottom-center"
        richColors
        closeButton
        toastOptions={{
          style: { fontFamily: 'var(--font)', borderRadius: '12px' },
        }}
      />
    </ToastCtx.Provider>
  )
}

// turn Postgres / Supabase errors into readable text (pure; does not log)
export function formatErr(e) {
  if (!e) return ''
  const m = e.message || String(e)
  if (/row-level security/i.test(m)) return 'No permission for this action.'
  if (/store required/i.test(m)) return translate(localStorage.getItem('nf-lang') || 'hu', 'pickStore')
  if (/store not available/i.test(m)) return translate(localStorage.getItem('nf-lang') || 'hu', 'storeNotAvailable')
  if (/terms not accepted/i.test(m)) return translate(localStorage.getItem('nf-lang') || 'hu', 'termsNeeded')
  if (/duplicate key/i.test(m)) return 'That code already exists.'
  if (/foreign key/i.test(m)) return 'It is still used elsewhere, so it cannot be deleted. Mark it inactive instead.'
  return m
}

export function errText(e) {
  if (!e) return ''
  const m = e.message || String(e)
  logError(m, e.code ? { code: e.code, details: e.details || undefined, hint: e.hint || undefined } : undefined)
  return formatErr(e)
}

/* ---------- modal / side drawer ---------- */
export function Modal({ title, onClose, children, wide, drawer, footer }) {
  const t = useT()
  const ref = useRef()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onCloseRef.current?.()
    document.addEventListener('keydown', onKey)
    ref.current?.querySelector('input,select,textarea,button')?.focus()
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  // rendered straight into <body>: on iPhone a fixed dialog inside the scrolled page (wide tables,
  // sticky top bar) could show up blank or off-screen
  return createPortal(
    <div className={`modal-back ${drawer ? 'is-drawer' : ''}`} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''} ${drawer ? 'modal-drawer' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="btn-icon" onClick={onClose} aria-label={t('close')}><X size={18} strokeWidth={2} /></button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>, document.body)
}

/* ---------- form bits ---------- */
export function Field({ label, children, hint, span }) {
  return (
    <label className={`field ${span ? 'span-' + span : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

export function Empty({ children, action }) {
  const t = useT()
  return <div className="empty"><p>{children || t('nothingYet')}</p>{action}</div>
}

export function Loading() {
  const t = useT()
  return (
    <div className="skeleton-wrap" role="status" aria-label={t('loading')}>
      <div className="skeleton-bar lg" />
      <div className="skeleton-card" />
      <div className="skeleton-bar md" />
      <div className="skeleton-bar sm" />
    </div>
  )
}

export function ErrorBox({ error }) {
  useEffect(() => {
    if (!error) return
    const m = error.message || String(error)
    logError(m, error.code ? { code: error.code, details: error.details || undefined, hint: error.hint || undefined } : undefined)
  }, [error])
  if (!error) return null
  return <div className="error-box">{formatErr(error)}</div>
}

export function Status({ value, prefix }) {
  const t = useT()
  return <span className={`status st-${value}`}>{t(`${prefix}_${value}`)}</span>
}

/* stock "strand": dual-segment bar (on-hand + on-order incoming) with minimum marker */
export function Strand({ value, min, onOrder = 0, unit }) {
  const t = useT()
  const v = Math.max(0, Number(value) || 0)
  const ord = Math.max(0, Number(onOrder) || 0)
  const m = Number(min) || 0
  const scale = Math.max(m * 2, v + ord, 1)
  const low = m > 0 && v < m
  const fillPct = Math.min(100, (v / scale) * 100)
  const ordPct = Math.min(100 - fillPct, (ord / scale) * 100)
  return (
    <div className={`strand ${low ? 'is-low' : ''}`} title={`${fmtNum(v, t.lang)} ${unit || ''}${ord > 0 ? ` (+${fmtNum(ord, t.lang)})` : ''}`}>
      <div className="strand-track">
        {ord > 0 && <div className="strand-order" style={{ left: `${fillPct}%`, width: `${ordPct}%` }} />}
        <div className="strand-fill" style={{ width: `${fillPct}%` }} />
        {m > 0 && <div className="strand-min" style={{ left: `${(m / scale) * 100}%` }} />}
      </div>
    </div>
  )
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k}
          className={value === k ? 'tab on' : 'tab'} onClick={() => onChange(k)}>{label}</button>
      ))}
    </div>
  )
}

export function PageHead({ title, children }) {
  return (
    <div className="page-head">
      <h1>{title}</h1>
      <div className="page-actions">{children}</div>
    </div>
  )
}

// controlled number input that allows empty while typing
export function NumInput({ value, onChange, onBlur, min, max, step, ...rest }) {
  // Text field with a decimal keyboard instead of type="number": a controlled number input loses the
  // "." while typing "9." (and iPhones with a Hungarian keyboard type "," which a number input rejects).
  // Accepts both "," and "."; the parent always gets a number (or null when empty).
  const show = v => (v === null || v === undefined || Number.isNaN(v) ? '' : String(v))
  const [text, setText] = useState(show(value))
  const last = useRef(value)
  const focused = useRef(false)
  useEffect(() => {
    // only an outside change resets the text (null and 0 count as the same, e.g. an empty quantity).
    // While the field is being edited and was just cleared, a parent that puts its default back
    // (value ?? default) must not refill it: typing "4" → clear → "1" has to be possible.
    if (focused.current && last.current == null) return
    if (Number(value ?? 0) !== Number(last.current ?? 0)) {
      last.current = value; setText(show(value))
    }
  }, [value])
  const neg = min === undefined || Number(min) < 0
  function change(e) {
    let raw = e.target.value.replace(/\s/g, '').replace(',', '.')
    raw = raw.replace(neg ? /[^\d.-]/g : /[^\d.]/g, '')
    if (!/^-?\d*\.?\d*$/.test(raw)) return          // ignore a second separator etc.
    setText(e.target.value.replace(/[^\d.,-]/g, ''))
    const n = raw === '' || raw === '-' || raw === '.' || raw === '-.' ? null : Number(raw)
    last.current = n
    onChange(n)
  }
  return (
    <input type="text" inputMode="decimal" autoComplete="off" {...rest}
      value={text} onChange={change}
      onFocus={e => { focused.current = true; rest.onFocus?.(e) }}
      onBlur={e => {
        focused.current = false
        // left empty: show whatever the parent holds now (its default), not an empty box
        if (last.current == null && value != null) { last.current = value; setText(show(value)); onBlur?.(e); return }
        // keep within min / max (a text field has no built-in range check)
        let n = last.current
        if (n != null && min !== undefined && n < Number(min)) n = Number(min)
        if (n != null && max !== undefined && n > Number(max)) n = Number(max)
        if (n !== last.current) { last.current = n; onChange(n) }
        setText(show(n)); onBlur?.(e)
      }} />
  )
}

// number input that keeps local state and only commits on blur / Enter
export function BlurNum({ value, onCommit, ...rest }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = () => { if (v !== value && !(v === null && (value === null || value === undefined))) onCommit(v) }
  return (
    <NumInput {...rest} value={v} onChange={setV} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }} />
  )
}
