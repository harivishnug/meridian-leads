import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ArrowRight, Bookmark, ChartNoAxesColumn, CircleAlert, CircleCheck, Database, Download, Eye, EyeOff, Gauge, Globe, History, KanbanSquare, LayoutDashboard, LoaderCircle, Lock, LogOut, Mail, SearchCheck, Share2, ShieldCheck, Target, User, Settings as SettingsIcon, SlidersHorizontal, Users } from 'lucide-react';
import { api } from './api.js';
import { authMessage, firebaseUser, initFirebase, sendReset, signIn, signInWithGoogle, signOutUser, signUp } from './firebase.js';
import { Field, Graticule, Loading, useUI } from './ui.jsx';
import Dashboard from './pages/Dashboard.jsx';
import NewSearch from './pages/NewSearch.jsx';
import SearchResults from './pages/SearchResults.jsx';
import SearchHistory from './pages/SearchHistory.jsx';
import Shared from './pages/Shared.jsx';
import SavedLeads from './pages/SavedLeads.jsx';
import LeadPage from './pages/LeadPage.jsx';
import Pipeline from './pages/Pipeline.jsx';
import Presets from './pages/Presets.jsx';
import Exports from './pages/Exports.jsx';
import Settings from './pages/Settings.jsx';
import DataSources from './pages/DataSources.jsx';
import Usage from './pages/Usage.jsx';

const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

export const Logo = ({ size = 26 }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="7" fill="#0B6B52" /><circle cx="16" cy="16" r="9" fill="none" stroke="#fff" strokeWidth="2" /><path d="M16 5v22M7.5 13h17" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

const NAV = [
  { group: 'Prospecting', items: [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
    // `search: true` pages run or set up searches. They are left out where the server has searching switched off
    // (the copy hosted on Vercel): switched off, not removed.
    { to: '/search/new', label: 'New search', icon: SearchCheck, search: true },
    { to: '/searches', label: 'Search history', icon: History, search: true },
    { to: '/shared', label: 'Shared', icon: Share2 },
    { to: '/presets', label: 'Saved presets', icon: Bookmark, search: true },
  ] },
  { group: 'Leads', items: [
    { to: '/leads', label: 'Saved leads', icon: Users },
    { to: '/pipeline', label: 'Pipeline', icon: KanbanSquare },
    { to: '/exports', label: 'Export center', icon: Download },
  ] },
  { group: 'Workspace', items: [
    { to: '/sources', label: 'Data sources', icon: Database },
    { to: '/usage', label: 'Usage and budgets', icon: ChartNoAxesColumn },
    { to: '/settings', label: 'Settings', icon: SettingsIcon },
  ] },
];

export default function App() {
  const [auth, setAuth] = useState({ loading: true, user: null, loginRequired: false, registrationOpen: true, notice: null });
  const [providers, setProviders] = useState([]);
  const [taxonomy, setTaxonomy] = useState([]);
  const [settings, setSettings] = useState(null);
  const ui = useUI();

  // 1) Ask the server how it is set up. 2) If sign-in is required, start Firebase (which restores a remembered
  // session) and ask again, now carrying the ID token, to get our profile.
  const loadAuth = useCallback(async () => {
    try {
      let r = await api.get('/auth/me');
      if (r.loginRequired) {
        if (!r.firebase) return setAuth({ loading: false, user: null, loginRequired: true, registrationOpen: false, notice: 'Sign-in is required here but Firebase is not configured on the server (FIREBASE_WEB_API_KEY is missing).' });
        await initFirebase(r.firebase);
        if (firebaseUser()) r = { ...r, ...(await api.get('/auth/me')) };
      }
      setAuth({ loading: false, notice: null, ...r });
    } catch (err) {
      if (err.status === 403) await signOutUser().catch(() => {}); // e.g. registration is closed for this new account
      setAuth((a) => ({ ...a, loading: false, user: null, loginRequired: true, notice: err.message }));
    }
  }, []);
  useEffect(() => { loadAuth(); }, [loadAuth]);
  useEffect(() => {
    const out = () => setAuth((a) => ({ ...a, user: null }));
    window.addEventListener('meridian:signed-out', out);
    return () => window.removeEventListener('meridian:signed-out', out);
  }, []);

  const reloadProviders = useCallback(() => api.get('/providers').then((r) => { setProviders(r.providers); return r.providers; }), []);
  const reloadSettings = useCallback(() => api.get('/settings').then((r) => { setSettings(r.settings); return r.settings; }), []);
  useEffect(() => {
    if (!auth.user) return;
    Promise.all([reloadProviders(), reloadSettings(), api.get('/taxonomy').then((r) => setTaxonomy(r.taxonomy))]).catch((err) => ui.toast(err.message, 'error'));
  }, [auth.user, reloadProviders, reloadSettings, ui]);

  const ctx = useMemo(() => {
    const labels = new Map();
    taxonomy.forEach((c) => { labels.set(c.id, c.label); c.subs.forEach((s) => labels.set(s.id, s.label)); });
    return { user: auth.user, loginRequired: auth.loginRequired, searchEnabled: auth.searchEnabled !== false, providers, reloadProviders, taxonomy, industryLabel: (id) => labels.get(id) || id, settings, reloadSettings, setSettings };
  }, [auth.user, auth.loginRequired, auth.searchEnabled, providers, reloadProviders, taxonomy, settings, reloadSettings]);

  if (auth.loading) return <Loading />;
  if (!auth.user) return <AuthScreen registrationOpen={auth.registrationOpen} notice={auth.notice} onDone={loadAuth} />;
  if (!settings || !taxonomy.length) return <Loading label="Loading your workspace…" />;

  const displayName = auth.user.name || (auth.loginRequired ? auth.user.email.split('@')[0] : 'Local user');
  const initials = displayName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  const signOut = async () => { await signOutUser().catch(() => {}); setAuth((a) => ({ ...a, user: null, notice: null })); };

  return (
    <AppCtx.Provider value={ctx}>
      <div className="app">
        <aside className="side">
          <div className="brand"><Logo /><span>Meridian</span></div>
          <nav className="nav" aria-label="Main">
            {NAV.map((g) => (
              <div key={g.group} style={{ display: 'contents' }}>
                <div className="nav-group">{g.group}</div>
                {g.items.filter((it) => ctx.searchEnabled || !it.search).map((it) => <NavLink key={it.to} to={it.to} end={it.end} title={it.label} className={({ isActive }) => (isActive ? 'active' : '')}><it.icon /><span>{it.label}</span></NavLink>)}
              </div>
            ))}
          </nav>
          <div className="side-foot">
            <NavLink to="/settings" className="profile" title="Profile and account settings">
              <span className="avatar" aria-hidden="true">{initials}</span>
              <span className="who">
                <span className="strong truncate">{displayName}</span>
                <span className="muted small truncate">{auth.user.email}</span>
              </span>
            </NavLink>
            <button className="btn logout" onClick={signOut} disabled={!auth.loginRequired}
              title={auth.loginRequired ? 'Log out' : 'Sign-in is turned off (REQUIRE_LOGIN=false), so there is nothing to log out of'}>
              <LogOut /><span>Log out</span>
            </button>
          </div>
        </aside>
        <main className="main">
          <ScrollTop />
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/search/new" element={ctx.searchEnabled ? <NewSearch /> : <Navigate to="/shared" replace />} />
            <Route path="/searches" element={ctx.searchEnabled ? <SearchHistory /> : <Navigate to="/shared" replace />} />
            <Route path="/shared" element={<Shared />} />
            <Route path="/searches/:id" element={<SearchResults />} />
            <Route path="/leads" element={<SavedLeads />} />
            <Route path="/leads/:id" element={<LeadPage />} />
            <Route path="/pipeline" element={<Pipeline />} />
            <Route path="/presets" element={ctx.searchEnabled ? <Presets /> : <Navigate to="/shared" replace />} />
            <Route path="/exports" element={<Exports />} />
            <Route path="/sources" element={<DataSources />} />
            <Route path="/usage" element={<Usage />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </AppCtx.Provider>
  );
}

function ScrollTop() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

const GoogleMark = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.5 17.7 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z" />
    <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-2.9-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C.9 16.3 0 20 0 24s.9 7.7 2.6 10.8l7.9-6.1z" />
    <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.9 2.3-8.5 2.3-6.3 0-11.6-4-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
  </svg>
);

function AuthScreen({ registrationOpen, notice, onDone }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(notice);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setError(notice); }, [notice]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError(null); setInfo(null);
    try {
      if (mode === 'login') await signIn(form.email.trim(), form.password); else await signUp({ ...form, email: form.email.trim() });
      await onDone();
    } catch (err) { setError(err.code ? authMessage(err) : err.message); } finally { setBusy(false); }
  };
  const google = async () => {
    setBusy(true); setError(null); setInfo(null);
    try { await signInWithGoogle(); await onDone(); } catch (err) { setError(err.code ? authMessage(err) : err.message); } finally { setBusy(false); }
  };
  const forgot = async () => {
    if (!form.email.trim()) return setError('Enter your email above first, then choose “Forgot password?”.');
    setError(null);
    try { await sendReset(form.email.trim()); setInfo('If an account exists for that email, a reset link is on its way.'); } catch (err) { setError(authMessage(err)); }
  };
  const isLogin = mode === 'login';
  const [showPw, setShowPw] = useState(false);
  const [cycle, setCycle] = useState(0); // bumping the key replays the audit animation
  useEffect(() => { const t = setInterval(() => setCycle((c) => c + 1), 14000); return () => clearInterval(t); }, []);
  const switchMode = () => { setMode(isLogin ? 'register' : 'login'); setError(null); setInfo(null); setShowPw(false); };
  return (
    <div className="auth">
      <aside className="auth-side">
        <Graticule className="auth-globe" />
        <div className="auth-brand"><Logo size={30} /> Meridian</div>
        <div className="auth-pitch">
          <h1>Find the businesses whose websites are costing them customers.</h1>
          <figure className="spec" key={cycle} aria-label="Example audit: a dental practice website scored 92 out of 100, with four problems found">
            <div className="spec-stage">
              <div className="spec-frame" aria-hidden="true">
                <div className="spec-bar"><i /><i /><i /><span className="hit" style={{ '--t': '0.8s' }}>harborpinedental.com</span></div>
                <div className="spec-page">
                  <div className="sp-nav"><b /><s /><s /><s className="hit" style={{ '--t': '1.6s' }} /></div>
                  <div className="sp-hero">
                    <div className="sp-copy"><u /><u /><u /><p /><p /><em className="hit" style={{ '--t': '2.5s' }} /></div>
                    <div className="sp-img hit" style={{ '--t': '3.3s' }} />
                  </div>
                  <div className="sp-cols"><p /><p /><p /></div>
                  <span className="scan" />
                </div>
              </div>
              <ul className="spec-flags" aria-hidden="true">
                <li style={{ '--y': '5%', '--t': '0.8s' }}>Not secure: no HTTPS</li>
                <li style={{ '--y': '25%', '--t': '1.6s' }}>Menu breaks on phones</li>
                <li style={{ '--y': '56%', '--t': '2.5s' }}>No booking button</li>
                <li style={{ '--y': '81%', '--t': '3.3s' }}>Hero photo takes 6 s to load</li>
              </ul>
            </div>
            <figcaption className="spec-score">
              <span className="spec-n" aria-hidden="true" />
              <span><b>Priority score</b>Four fixable problems. Contact this one first.</span>
            </figcaption>
          </figure>
        </div>
        <div className="auth-foot"><ShieldCheck /> Open data and official APIs by default. Optional third-party sources stay off until you add a key.</div>
      </aside>
      <main className="auth-main">
        <form className="auth-form" onSubmit={submit}>
          <div className="auth-mobile-brand"><Logo size={28} /> Meridian</div>
          <header>
            <h1>{isLogin ? 'Welcome back' : 'Create your account'}</h1>
            <p>{isLogin ? 'Sign in to pick up your searches, leads and pipeline.' : 'Each account keeps its own leads and API keys.'}</p>
          </header>
          <button type="button" className="agoogle" onClick={google} disabled={busy}><GoogleMark /> Continue with Google</button>
          <div className="adivider"><span>or use your email</span></div>
          <div className="auth-fields">
            {!isLogin && (
              <div className="afield"><label htmlFor="auth-name">Your name</label>
                <div className="ainput"><User /><input id="auth-name" value={form.name} onChange={set('name')} autoComplete="name" placeholder="Alex Morgan" /></div>
              </div>
            )}
            <div className="afield"><label htmlFor="auth-email">Email</label>
              <div className="ainput"><Mail /><input id="auth-email" type="email" required value={form.email} onChange={set('email')} autoComplete="email" placeholder="you@company.com" /></div>
            </div>
            <div className="afield">
              <div className="row between"><label htmlFor="auth-password">Password</label>
                {isLogin && <button type="button" className="linkbtn small" onClick={forgot}>Forgot password?</button>}
              </div>
              <div className="ainput"><Lock />
                <input id="auth-password" type={showPw ? 'text' : 'password'} required minLength={isLogin ? 1 : 8} value={form.password} onChange={set('password')} autoComplete={isLogin ? 'current-password' : 'new-password'} placeholder={isLogin ? 'Enter your password' : 'At least 8 characters'} />
                <button type="button" className="ainput-toggle" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'} aria-pressed={showPw}>{showPw ? <EyeOff /> : <Eye />}</button>
              </div>
            </div>
          </div>
          {error && <div className="anotice bad" role="alert"><CircleAlert /><span>{error}</span></div>}
          {info && <div className="anotice ok" role="status"><CircleCheck /><span>{info}</span></div>}
          <button className="abtn" disabled={busy}>
            {busy ? <><LoaderCircle className="spin" /> One moment…</> : <>{isLogin ? 'Sign in' : 'Create account'} <ArrowRight /></>}
          </button>
          {(registrationOpen || mode === 'register') && (
            <p className="auth-switch">
              {isLogin ? 'New to Meridian? ' : 'Already have an account? '}
              <button type="button" className="linkbtn" onClick={switchMode}>{isLogin ? 'Create an account' : 'Sign in'}</button>
            </p>
          )}
        </form>
      </main>
    </div>
  );
}
