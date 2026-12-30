import { Component, useContext, useEffect, useState, lazy, Suspense } from 'react'
import { Routes, Route, Navigate, NavLink, useLocation } from 'react-router-dom'
import {
  LayoutDashboard, Tag, ClipboardList, Factory, Truck, Boxes, ShoppingCart, BarChart3,
  UtensilsCrossed, Wheat, Building2, Store, SlidersHorizontal, Bell, Coins, BadgePercent,
  CalendarClock, FileSpreadsheet, Repeat, Users as UsersIcon, History, Menu, LogOut, Search, Sun, Moon, Eye,
} from 'lucide-react'
import { configured, db, q, todayISO } from './lib/supabase'
import { useData } from './lib/useData'
import { AuthProvider, useAuth } from './lib/auth'
import { LangContext, LANGS, useT, translate } from './lib/i18n'
import { logError } from './lib/errorLog'
import { ToastProvider, Loading } from './components/ui'
import IdleLogout from './components/IdleLogout'
import CommandPalette from './components/CommandPalette'
import Login from './pages/Login'
import RequestAccess from './pages/RequestAccess'
// Pages are loaded on demand (React.lazy) so the heavy libraries they pull in
// (jspdf / exceljs / qrcode / html-to-image) are split into their own chunks
// and only downloaded when the matching page is first opened.
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Materials = lazy(() => import('./pages/Materials'))
const StandingOrders = lazy(() => import('./pages/StandingOrders'))
const Suppliers = lazy(() => import('./pages/Suppliers'))
const Products = lazy(() => import('./pages/Products'))
const Purchasing = lazy(() => import('./pages/Purchasing'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Production = lazy(() => import('./pages/Production'))
const Customers = lazy(() => import('./pages/Customers'))
const Orders = lazy(() => import('./pages/Orders'))
const Deliveries = lazy(() => import('./pages/Deliveries'))
const Users = lazy(() => import('./pages/Users'))
const Portal = lazy(() => import('./portal/Portal'))
const Trace = lazy(() => import('./pages/Trace'))
const LabelSettings = lazy(() => import('./pages/LabelSettings'))
const EmailSettings = lazy(() => import('./pages/EmailSettings'))
const RuleSettings = lazy(() => import('./pages/RuleSettings'))
const Reports = lazy(() => import('./pages/Reports'))
const PriceTiers = lazy(() => import('./pages/PriceTiers'))
const LegalPage = lazy(() => import('./legal/LegalPage'))
const Activity = lazy(() => import('./pages/Activity'))
const MonthlyReport = lazy(() => import('./pages/MonthlyReport'))
const Costs = lazy(() => import('./pages/Costs'))
const Labels = lazy(() => import('./pages/Labels'))
const PortalPreview = lazy(() => import('./pages/PortalPreview'))


const CHUNK_ERR = /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk \d+ failed/i

class ErrorBoundary extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error) {
    const msg = error?.message || String(error)
    logError(msg, { source: 'boundary' })
    // after a new deploy, old tabs can ask for a removed lazy chunk; reload once automatically
    if (CHUNK_ERR.test(msg)) {
      try {
        const key = 'nf-chunk-reload'
        if (Date.now() - Number(sessionStorage.getItem(key) || 0) > 15000) {
          sessionStorage.setItem(key, String(Date.now()))
          window.location.reload()
        }
      } catch { /* ignore */ }
    }
  }
  render() {
    if (!this.state.error) return this.props.children
    const lang = localStorage.getItem('nf-lang') || 'hu'
    const reloadLabel = translate(lang, 'refresh')
    const title = lang === 'zh' ? '页面出错了' : lang === 'en' ? 'Something went wrong' : 'Hiba történt'
    return (
      <div className="center-screen"><div className="card-plain stack">
        <h2>{title}</h2>
        <p className="muted small">{this.state.error?.message || String(this.state.error)}</p>
        <div><button className="btn btn-primary" onClick={() => window.location.reload()}>{reloadLabel}</button></div>
      </div></div>
    )
  }
}

export default function App() {
  const [lang, setLangState] = useState(() => localStorage.getItem('nf-lang') || 'hu')
  const setLang = l => { setLangState(l); localStorage.setItem('nf-lang', l); document.documentElement.lang = l }
  useEffect(() => { document.documentElement.lang = lang }, [lang])

  // dark / light mode toggle (persisted per browser)
  const [theme, setTheme] = useState(() => localStorage.getItem('nf-theme') || 'light')
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('nf-theme', theme) } catch { /* ignore */ }
  }, [theme])
  const toggleTheme = () => setTheme(x => x === 'dark' ? 'light' : 'dark')

  if (!configured) return (
    <div className="center-screen"><div className="card-plain">
      <h1>Setup needed</h1>
      <p>Create a <code>.env</code> file with <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> (see <code>.env.example</code>), then restart.</p>
    </div></div>
  )
  return (
    <LangContext.Provider value={{ lang, setLang, theme, toggleTheme }}>
      <ToastProvider>
        <ErrorBoundary>
          <Suspense fallback={<div className="center-screen"><Loading /></div>}>
            <Routes>
              {/* legal pages are public: no sign-in needed */}
              <Route path="/legal/:doc" element={<LegalPage />} />
              <Route path="*" element={<AuthProvider><Gate /></AuthProvider>} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </ToastProvider>
    </LangContext.Provider>
  )
}

function Gate() {
  const { session, profile } = useAuth()
  const { setLang } = useLang()
  // adopt the language saved on the profile once
  useEffect(() => { if (profile?.lang && !localStorage.getItem('nf-lang')) setLang(profile.lang) }, [profile]) // eslint-disable-line
  if (session === undefined || (session && profile === undefined)) return <div className="center-screen"><Loading /></div>
  if (!session) return <Login />
  if (!profile || profile.role === 'pending') return <RequestAccess profile={profile} />
  if (profile.role === 'customer' || profile.role === 'restaurant') return <Portal />
  return <StaffShell />
}

export const useLang = () => useContext(LangContext)

export function LangSwitch({ dark }) {
  const { lang, setLang } = useLang()
  const auth = useAuth()
  return (
    <div className={`lang-switch ${dark ? 'on-dark' : ''}`} role="group" aria-label="Language">
      {LANGS.map(l => (
        <button key={l.code} aria-pressed={lang === l.code} className={lang === l.code ? 'on' : ''}
          onClick={() => {
            setLang(l.code)
            if (auth?.session) db.rpc('set_my_lang', { p_lang: l.code }).then(() => {}, () => {})
          }}>{l.label}</button>
      ))}
    </div>
  )
}

function StaffShell() {
  const t = useT()
  const { theme, toggleTheme } = useLang()
  const { isAdmin, signOut, profile } = useAuth()
  const [open, setOpen] = useState(false)
  const [cmdk, setCmdk] = useState(false)
  // the Costs page is only for the people in noodle.cost_viewers (not every admin)
  const costViewer = useData(() => q(db.rpc('is_cost_viewer')).catch(() => false), [profile?.user_id]).data === true
  const loc = useLocation()
  useEffect(() => setOpen(false), [loc.pathname])

  // global Cmd/Ctrl+K shortcut for command palette
  useEffect(() => {
    const onKey = e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); setCmdk(v => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // live sidebar badges (new orders, today's open deliveries, low stock materials)
  const badges = useData(async () => {
    const today = todayISO()
    const [o, d, low] = await Promise.all([
      q(db.from('orders').select('id').eq('status', 'submitted')).catch(() => []),
      q(db.from('orders').select('id').eq('delivery_date', today).in('status', ['submitted', 'confirmed', 'ready'])).catch(() => []),
      q(db.from('material_stock').select('id').eq('below_min', true)).catch(() => []),
    ])
    return { '/orders': o.length, '/deliveries': d.length, '/inventory': low.length }
  }, [loc.pathname]).data || {}

  const work = [
    ['/', 'nav_dashboard', LayoutDashboard],
    ['/labels', 'nav_labels', Tag],
    ['/orders', 'nav_orders', ClipboardList],
    ['/production', 'nav_production', Factory],
    ['/deliveries', 'nav_deliveries', Truck],
    ['/inventory', 'nav_inventory', Boxes],
    ['/purchasing', 'nav_purchasing', ShoppingCart],
    ['/reports', 'nav_reports', BarChart3],
  ]
  const setup = [
    ['/products', 'nav_products', UtensilsCrossed],
    ['/materials', 'nav_materials', Wheat],
    ['/suppliers', 'nav_suppliers', Building2],
    ['/customers', 'nav_customers', Store],
    ['/standing-orders', 'nav_standingOrders', Repeat],
    ['/label-settings', 'nav_labelSettings', SlidersHorizontal],
    ['/email-settings', 'nav_emailSettings', Bell],
    ...(costViewer ? [['/costs', 'nav_costs', Coins]] : []),
    ...(isAdmin ? [
      ['/price-tiers', 'nav_priceTiers', BadgePercent],
      ['/rules', 'nav_ruleSettings', CalendarClock],
      ['/monthly-report', 'nav_monthReport', FileSpreadsheet],
      ['/users', 'nav_users', UsersIcon],
      ['/activity', 'nav_activity', History],
      ['/portal-preview', 'nav_portalPreview', Eye],
    ] : []),
  ]
  const allNav = [
    ...work.map(([to, k, Icon]) => ({ to, label: t(k), group: t('nav_group_work'), Icon })),
    ...setup.map(([to, k, Icon]) => ({ to, label: t(k), group: t('nav_group_setup'), Icon })),
  ]
  const activeNav = allNav.find(n => n.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(n.to))
  const searchPh = t.lang === 'zh' ? '快捷搜索…' : t.lang === 'en' ? 'Quick search…' : 'Gyorskeresés…'

  return (
    <div className={`shell ${open ? 'nav-open' : ''}`}>
      <aside className="side">
        <div className="brand">
          <img src="/icon.svg" alt="" width="30" height="30" />
          <div className="brand-text">
            <span>{t('appName')}</span>
            <small>101 Pastafactory</small>
          </div>
        </div>
        <button type="button" className="side-search" onClick={() => setCmdk(true)}>
          <Search size={14} strokeWidth={2} />
          <span>{searchPh}</span>
          <kbd className="kbd">⌘K</kbd>
        </button>
        <nav aria-label="Main">
          <p className="nav-group">{t('nav_group_work')}</p>
          {work.map(([to, k, NavIcon]) => (
            <NavLink key={to} to={to} end={to === '/'}>
              <NavIcon size={17} strokeWidth={1.85} aria-hidden="true" />
              <span className="nav-lbl">{t(k)}</span>
              {badges[to] > 0 && <span className={`nav-badge ${to === '/inventory' ? 'is-warn' : ''}`}>{badges[to]}</span>}
            </NavLink>
          ))}
          <p className="nav-group">{t('nav_group_setup')}</p>
          {setup.map(([to, k, NavIcon]) => (
            <NavLink key={to} to={to}>
              <NavIcon size={17} strokeWidth={1.85} aria-hidden="true" />
              <span className="nav-lbl">{t(k)}</span>
            </NavLink>
          ))}
        </nav>
        <div className="side-foot">
          <div className="side-controls">
            <LangSwitch dark />
            <button type="button" className="theme-btn" onClick={toggleTheme} aria-label="Toggle theme" title="Light / Dark">
              {theme === 'dark' ? <Sun size={15} strokeWidth={2} /> : <Moon size={15} strokeWidth={2} />}
            </button>
          </div>
          <div className="side-user">
            <div className="who">{profile?.display_name || ''}</div>
            <button className="btn-link on-dark row-gap" onClick={signOut} title={t('signOut')}>
              <LogOut size={14} strokeWidth={2} aria-hidden="true" />
              <span>{t('signOut')}</span>
            </button>
          </div>
        </div>
      </aside>
      <div className="topbar">
        <button className="btn-icon" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <Menu size={20} strokeWidth={2} />
        </button>
        <span className="topbar-title">{activeNav?.label || t('appName')}</span>
        <span className="grow" />
        <button type="button" className="btn-icon" aria-label="Search" onClick={() => setCmdk(true)}>
          <Search size={18} strokeWidth={2} />
        </button>
        <button type="button" className="btn-icon" aria-label="Theme" onClick={toggleTheme}>
          {theme === 'dark' ? <Sun size={18} strokeWidth={2} /> : <Moon size={18} strokeWidth={2} />}
        </button>
      </div>
      <div className="scrim" onClick={() => setOpen(false)} />
      <IdleLogout />
      <CommandPalette open={cmdk} onClose={() => setCmdk(false)} navItems={allNav} />
      {/* phone: app-style tab bar; "More" opens the full menu */}
      <nav className="tabbar" aria-label="Tabs">
        <NavLink to="/" end><LayoutDashboard size={22} strokeWidth={1.85} /><span>{t('tab_today')}</span></NavLink>
        <NavLink to="/orders" className="tab-rel">
          <ClipboardList size={22} strokeWidth={1.85} /><span>{t('tab_orders')}</span>
          {badges['/orders'] > 0 && <i className="tab-dot">{badges['/orders']}</i>}
        </NavLink>
        <NavLink to="/labels" className="tab-main"><Tag size={22} strokeWidth={2} /><span>{t('tab_labels')}</span></NavLink>
        <NavLink to="/deliveries" className="tab-rel">
          <Truck size={22} strokeWidth={1.85} /><span>{t('tab_deliveries')}</span>
          {badges['/deliveries'] > 0 && <i className="tab-dot">{badges['/deliveries']}</i>}
        </NavLink>
        <button type="button" className={open ? 'active' : ''} onClick={() => setOpen(o => !o)}><Menu size={22} strokeWidth={1.85} /><span>{t('tab_more')}</span></button>
      </nav>
      <main className="main">
        <header className="desk-bar">
          <div className="desk-crumb">
            {activeNav?.group && <span className="muted">{activeNav.group}</span>}
            {activeNav?.group && <span className="muted">/</span>}
            <b>{activeNav?.label || t('appName')}</b>
          </div>
          <div className="desk-actions">
            <button type="button" className="desk-search" onClick={() => setCmdk(true)}>
              <Search size={14} strokeWidth={2} />
              <span>{searchPh}</span>
              <kbd className="kbd">⌘K</kbd>
            </button>
            <button type="button" className="btn-icon" onClick={toggleTheme} aria-label="Toggle theme" title="Light / Dark">
              {theme === 'dark' ? <Sun size={17} strokeWidth={2} /> : <Moon size={17} strokeWidth={2} />}
            </button>
          </div>
        </header>
        <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/production" element={<Production />} />
          <Route path="/labels" element={<Labels />} />
          <Route path="/pack-labels" element={<Navigate to="/labels" replace />} />
          <Route path="/driver" element={<Navigate to="/deliveries?driver=1" replace />} />
          <Route path="/deliveries" element={<Deliveries />} />
          <Route path="/inventory" element={<Inventory />} />
          <Route path="/purchasing" element={<Purchasing />} />
          <Route path="/products" element={<Products />} />
          <Route path="/materials" element={<Materials />} />
          <Route path="/suppliers" element={<Suppliers />} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/standing-orders" element={<StandingOrders />} />
          <Route path="/trace/:lot" element={<Trace />} />
          <Route path="/label-settings" element={<LabelSettings />} />
          <Route path="/email-settings" element={<EmailSettings />} />
          {isAdmin && <Route path="/rules" element={<RuleSettings />} />}
          <Route path="/reports" element={<Reports />} />
          {isAdmin && <Route path="/price-tiers" element={<PriceTiers />} />}
          {isAdmin && <Route path="/users" element={<Users />} />}
          {isAdmin && <Route path="/activity" element={<Activity />} />}
          {isAdmin && <Route path="/monthly-report" element={<MonthlyReport />} />}
          {isAdmin && <Route path="/portal-preview" element={<PortalPreview />} />}
          <Route path="/costs" element={<Costs />} />{/* the page itself checks cost_viewers */}
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
        </Suspense>
      </main>
    </div>
  )
}

