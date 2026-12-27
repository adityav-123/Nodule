import { useEffect, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { navigate } from './lib/navigation'
import { isConfigured, supabase } from './lib/supabase'

type AuthMode = 'signin' | 'signup' | 'magic' | 'forgot'

function authErrorMessage(cause: unknown) {
  if (!(cause instanceof Error)) return 'Something went wrong. Please try again.'

  const code = 'code' in cause ? cause.code : undefined
  if (code === 'over_email_send_rate_limit' || /email rate limit exceeded/i.test(cause.message)) {
    return 'Email sending is temporarily limited. Sign in with your password or try the email link later.'
  }
  if (code === 'over_request_rate_limit') {
    return 'Too many attempts. Please wait a few minutes before trying again.'
  }
  return cause.message
}

function usePathname() {
  const [path, setPath] = useState(window.location.pathname)

  useEffect(() => {
    const update = () => setPath(window.location.pathname)
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])

  return path
}

function useAuth() {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!isConfigured) {
      setLoading(false)
      return
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession)
      setLoading(false)
      if (event === 'PASSWORD_RECOVERY') navigate('/reset-password')
      if (event === 'SIGNED_OUT') navigate('/auth')
    })

    void supabase.auth.getSession().then(({ data, error }) => {
      if (error) console.error('Could not restore session:', error)
      setSession(data.session)
      setLoading(false)
    })

    return () => subscription.unsubscribe()
  }, [])

  return { session, loading }
}

function Brand() {
  return <div className="brand" aria-label="Nodule"><span className="brand-mark" />nodule<span className="brand-period">.</span></div>
}

function SetupScreen() {
  return (
    <main className="screen auth-screen">
      <div className="auth-shell">
        <Brand />
        <div className="auth-card">
          <p className="eyebrow">Setup needed</p>
          <h1>Connect Supabase</h1>
          <p className="muted">Copy <code>.env.example</code> to <code>.env</code>, add your project URL and publishable key, then restart the development server.</p>
        </div>
      </div>
    </main>
  )
}

function AuthScreen() {
  const [mode, setMode] = useState<AuthMode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const switchMode = (next: AuthMode) => {
    setMode(next)
    setMessage('')
    setError('')
    setPassword('')
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    setError('')

    try {
      if (mode === 'signin') {
        const { error: authError } = await supabase.auth.signInWithPassword({ email, password })
        if (authError) throw authError
        navigate('/app')
      } else if (mode === 'signup') {
        const { data, error: authError } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: `${window.location.origin}/app` },
        })
        if (authError) throw authError
        if (data.session) navigate('/app')
        else setMessage('Check your email to confirm your account, then sign in.')
      } else if (mode === 'magic') {
        const { error: authError } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: `${window.location.origin}/app` },
        })
        if (authError) throw authError
        setMessage('Check your email for a sign-in link.')
      } else {
        const { error: authError } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        })
        if (authError) throw authError
        setMessage('If an account exists for that email, you’ll receive a reset link.')
      }
    } catch (cause) {
      setError(authErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const title = {
    signin: 'Welcome back',
    signup: 'Make space for ideas',
    magic: 'Sign in with a link',
    forgot: 'Reset your password',
  }[mode]

  return (
    <main className="screen auth-screen">
      <div className="auth-shell">
        <Brand />
        <section className="auth-card" aria-labelledby="auth-heading">
          <p className="eyebrow">Your project playground</p>
          <h1 id="auth-heading">{title}</h1>
          <p className="muted intro">A quiet place to collect everything behind an idea.</p>

          <form onSubmit={submit} className="auth-form">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required />
            {(mode === 'signin' || mode === 'signup') && <>
              <label htmlFor="password">Password</label>
              <input id="password" type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} minLength={6} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 6 characters" required />
            </>}
            {error && <p className="form-message error" role="alert">{error}</p>}
            {message && <p className="form-message" role="status">{message}</p>}
            <button className="primary-button" type="submit" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : mode === 'magic' ? 'Send sign-in link' : 'Send reset link'}
            </button>
          </form>

          <div className="auth-options">
            {mode !== 'signin' && <button type="button" onClick={() => switchMode('signin')}>Back to sign in</button>}
            {mode === 'signin' && <>
              <button type="button" onClick={() => switchMode('magic')}>Email me a sign-in link</button>
              <button type="button" onClick={() => switchMode('forgot')}>Forgot password?</button>
              <span className="option-divider" />
              <button type="button" onClick={() => switchMode('signup')}>Create an account</button>
            </>}
          </div>
        </section>
        <p className="quiet-note">Everything starts with a thought.</p>
      </div>
    </main>
  )
}

function ResetPasswordScreen({ session }: { session: Session | null }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    const { error: updateError } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (updateError) setError(updateError.message)
    else navigate('/app')
  }

  return (
    <main className="screen auth-screen">
      <div className="auth-shell">
        <Brand />
        <section className="auth-card">
          <p className="eyebrow">Account recovery</p>
          <h1>Choose a new password</h1>
          {session ? <form className="auth-form" onSubmit={submit}>
            <label htmlFor="new-password">New password</label>
            <input id="new-password" type="password" autoComplete="new-password" minLength={6} required value={password} onChange={(event) => setPassword(event.target.value)} />
            {error && <p className="form-message error" role="alert">{error}</p>}
            <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
          </form> : <p className="muted intro">This link has expired or has already been used. Request another from the sign-in page.</p>}
          <div className="auth-options"><button type="button" onClick={() => navigate(session ? '/app' : '/auth')}>{session ? 'Back to Nodule' : 'Back to sign in'}</button></div>
        </section>
      </div>
    </main>
  )
}

function WorkspacePlaceholder({ session }: { session: Session }) {
  const [signingOut, setSigningOut] = useState(false)
  const [error, setError] = useState('')

  const signOut = async () => {
    setSigningOut(true)
    setError('')
    const { error: signOutError } = await supabase.auth.signOut()
    setSigningOut(false)
    if (signOutError) setError(signOutError.message)
  }

  return (
    <main className="workspace-shell">
      <header className="workspace-header">
        <Brand />
        <div className="account-area">
          <span className="account-email">{session.user.email}</span>
          <button className="subtle-button" type="button" onClick={signOut} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
        </div>
      </header>
      {error && <p className="signout-error" role="alert">{error}</p>}
      <div className="phase-placeholder">
        <div className="empty-icon" aria-hidden="true"><span /></div>
        <p className="eyebrow">Phase 1 complete</p>
        <h1>Your space is ready.</h1>
        <p className="muted">Projects and the canvas arrive in the next phases.</p>
      </div>
    </main>
  )
}

export default function App() {
  const path = usePathname()
  const { session, loading } = useAuth()

  useEffect(() => {
    if (!isConfigured || loading || path === '/reset-password') return
    if (session && (path === '/' || path === '/auth')) navigate('/app')
    if (!session && path !== '/auth') navigate('/auth')
  }, [loading, path, session])

  if (!isConfigured) return <SetupScreen />
  if (loading) return <main className="screen loading-screen"><Brand /><p className="muted">Opening your space…</p></main>
  if (path === '/reset-password') return <ResetPasswordScreen session={session} />
  if (!session) return <AuthScreen />
  return <WorkspacePlaceholder session={session} />
}
