import { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react'
import { supabase, db } from './supabase'

const AuthContext = createContext(null)
export const useAuth = () => useContext(AuthContext)

export function AuthProvider({ children }) {
  const [session, setSession] = useState(undefined) // undefined = still loading
  const [profile, setProfile] = useState(undefined)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  const userId = session?.user?.id ?? null

  const loadProfile = useCallback(async () => {
    if (!userId) { setProfile(null); return }
    const { data, error } = await db.from('profiles').select('*').eq('user_id', userId).maybeSingle()
    // transient network errors (e.g. token refresh on the road) must not drop a loaded profile
    if (error) { setProfile(prev => prev === undefined ? null : prev); return }
    setProfile(data || null)
  }, [userId])

  useEffect(() => {
    if (session === undefined) return
    loadProfile()
  }, [session === undefined, loadProfile]) // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo(() => ({
    session, profile, reloadProfile: loadProfile,
    isStaff: profile?.role === 'admin' || profile?.role === 'staff',
    isAdmin: profile?.role === 'admin',
    isRestaurant: profile?.role === 'restaurant',
    signOut: () => supabase.auth.signOut(),
  }), [session, profile, loadProfile])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
