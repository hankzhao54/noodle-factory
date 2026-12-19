import { useEffect, useState, useCallback, useRef } from 'react'

// tiny data hook: const { data, loading, error, reload } = useData(() => q(db.from('x').select()), [deps])
export function useData(fn, deps = []) {
  const [state, setState] = useState({ data: null, loading: true, error: null })
  const reqId = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const run = useCallback(async () => {
    const id = ++reqId.current
    setState(s => ({ ...s, loading: true }))
    try {
      const data = await fn()
      if (mounted.current && reqId.current === id) setState({ data, loading: false, error: null })
    } catch (error) {
      if (mounted.current && reqId.current === id) setState({ data: null, loading: false, error })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  useEffect(() => {
    run()
    return () => { reqId.current++ }
  }, [run])

  return { ...state, reload: run }
}
