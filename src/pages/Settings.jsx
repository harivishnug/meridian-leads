import { useEffect, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { api } from '../api.js';
import { authMessage, changePassword } from '../firebase.js';
import { useApp } from '../App.jsx';
import { ErrorNote, Field, Loading, NumInput, Range, Seg, Switch, fmtDateTime, useLoad, useUI } from '../ui.jsx';
import { CLASSES, DEFAULT_WEIGHTS, DIMENSIONS } from '../../shared/constants.js';

const TABS = [['sender', 'Outreach profile'], ['scoring', 'Lead scoring'], ['analysis', 'Website analysis'], ['defaults', 'Search defaults'], ['account', 'Account'], ['log', 'System log']];
const visibleTabs = (loginRequired) => TABS.filter(([id]) => loginRequired || id !== 'account');

export default function Settings() {
  const app = useApp();
  const ui = useUI();
  const [tab, setTab] = useState('sender');
  const [s, setS] = useState(app.settings);
  useEffect(() => { setS(app.settings); }, [app.settings]);
  const dirty = (key) => JSON.stringify(s[key]) !== JSON.stringify(app.settings[key]);
  const save = (key, message) => ui.attempt(async () => { const r = await api.put('/settings', { [key]: s[key] }); app.setSettings(r.settings); return r; }, (r) => (r.rescored ? `Saved. ${r.rescored} businesses rescored.` : message || 'Saved'));
  const set = (key, patch) => setS((cur) => ({ ...cur, [key]: { ...cur[key], ...patch } }));
  const total = DIMENSIONS.reduce((n, d) => n + (Number(s.weights[d.id]) || 0), 0);

  return (
    <div className="page" style={{ maxWidth: 940 }}>
      <div className="page-head"><div><h1>Settings</h1><p>How leads are scored, how websites are analyzed, and the details used to sign your outreach drafts.</p></div></div>
      <div className="tabs" style={{ marginTop: 0, marginBottom: 16, borderBottom: '1px solid var(--line)' }} role="tablist">
        {visibleTabs(app.loginRequired).map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      </div>

      {tab === 'sender' && (
        <div className="panel"><div className="panel-body stack">
          <p className="muted">These details fill in the outreach drafts on each lead. They stay on this server and are not sent anywhere.</p>
          <div className="grid c2">
            <Field label="Your name"><input className="input" value={s.sender.name} onChange={(e) => set('sender', { name: e.target.value })} placeholder="Alex Morgan" /></Field>
            <Field label="Studio or business name"><input className="input" value={s.sender.studio} onChange={(e) => set('sender', { studio: e.target.value })} placeholder="Northlight Web Studio" /></Field>
            <Field label="Your website"><input className="input" value={s.sender.website} onChange={(e) => set('sender', { website: e.target.value })} placeholder="https://" /></Field>
            <Field label="Phone"><input className="input" value={s.sender.phone} onChange={(e) => set('sender', { phone: e.target.value })} /></Field>
          </div>
          <Field label="What you do, in one sentence" help="Starts the offer in every draft, for example “I design and build websites for local trades”."><input className="input" value={s.sender.pitch} onChange={(e) => set('sender', { pitch: e.target.value })} /></Field>
          <div><button className="btn primary" disabled={!dirty('sender')} onClick={() => save('sender', 'Outreach profile saved')}>Save outreach profile</button></div>
        </div></div>
      )}

      {tab === 'scoring' && (
        <div className="panel"><div className="panel-body stack">
          <p className="muted">Each lead scores 0 to 100 across seven dimensions. Change how much each one counts; weights are scaled to add up to 100. Saving rescores every business you have found.</p>
          <div className="stack tight">
            {DIMENSIONS.map((d) => {
              const w = Number(s.weights[d.id]) || 0;
              return (
                <div key={d.id} className="row" style={{ gap: 14 }}>
                  <span style={{ width: 300, fontWeight: 500 }}>{d.label}</span>
                  <div className="grow"><Range min={0} max={60} value={w} onChange={(v) => set('weights', { [d.id]: v })} /></div>
                  <NumInput className="input sm" style={{ width: 64 }} max={100} value={w} onChange={(v) => set('weights', { [d.id]: v || 0 })} />
                  <span className="muted num small" style={{ width: 92, textAlign: 'right' }}>{total ? `${Math.round((w / total) * 100)}% of score` : ''}</span>
                </div>
              );
            })}
          </div>
          {total === 0 && <div className="notice bad">Give at least one dimension a weight above zero.</div>}
          <div className="row"><button className="btn primary" disabled={!dirty('weights') || total === 0} onClick={() => save('weights')}>Save and rescore</button><button className="btn" onClick={() => set('weights', DEFAULT_WEIGHTS)}><RotateCcw />Restore default weights</button></div>
          <hr className="rule" />
          <div><div className="label" style={{ marginBottom: 6 }}>Classification bands</div>
            <div className="row wrap">{CLASSES.map((c, i) => <span key={c.id} className={`badge cls-${c.id}`}>{c.min}–{i === 0 ? 100 : CLASSES[i - 1].min - 1}: {c.label}</span>)}</div>
          </div>
          <p className="muted small">A business with no website does not score highly on that fact alone: it also needs signs of demand (reviews, social activity, contact details). Permanently closed businesses are capped at 10.</p>
        </div></div>
      )}

      {tab === 'analysis' && (
        <div className="panel"><div className="panel-body stack">
          <Field label="Reuse a website analysis for" help="A site analyzed within this period is not fetched again, which keeps repeat searches fast and polite. Set 0 to always re-analyze." style={{ maxWidth: 420 }}>
            <div className="row"><NumInput style={{ width: 100 }} max={365} value={s.analysis.cacheDays} onChange={(v) => set('analysis', { cacheDays: v ?? 0 })} /><span className="muted">days</span></div>
          </Field>
          <Field label="Websites analyzed at the same time" help="Higher is faster but heavier on your connection." style={{ maxWidth: 420 }}>
            <div className="row"><div className="grow"><Range min={1} max={8} value={s.analysis.concurrency} onChange={(v) => set('analysis', { concurrency: v })} /></div><span className="strong num">{s.analysis.concurrency}</span></div>
          </Field>
          <div><Switch checked={s.analysis.checkBrokenLinks} onChange={(v) => set('analysis', { checkBrokenLinks: v })}>Check a sample of internal links for errors</Switch><div className="help" style={{ marginLeft: 41 }}>Up to 8 extra lightweight requests per website.</div></div>
          <div><Switch checked={s.analysis.respectRobots} onChange={(v) => set('analysis', { respectRobots: v })}>Skip websites whose robots.txt disallows all automated access</Switch><div className="help" style={{ marginLeft: 41 }}>Skipped sites are reported as “Could not be analyzed” rather than guessed at.</div></div>
          <div><button className="btn primary" disabled={!dirty('analysis')} onClick={() => save('analysis', 'Website analysis settings saved')}>Save analysis settings</button></div>
        </div></div>
      )}

      {tab === 'defaults' && (
        <div className="panel"><div className="panel-body stack">
          <p className="muted">Starting values for each new search and for new leads.</p>
          <div className="grid c2">
            <Field label="Default search radius"><div className="row"><NumInput style={{ width: 100 }} min={1} max={200} value={s.defaults.unit === 'mi' ? Math.round(s.defaults.radiusKm / 1.609) : s.defaults.radiusKm} onChange={(v) => set('defaults', { radiusKm: s.defaults.unit === 'mi' ? Math.round((v || 1) * 1.609 * 10) / 10 : v || 1 })} /><Seg value={s.defaults.unit} onChange={(v) => set('defaults', { unit: v })} options={[{ value: 'km', label: 'km' }, { value: 'mi', label: 'miles' }]} /></div></Field>
            <Field label="Stop a search after" help="Businesses passing the listing filters."><div className="row"><NumInput style={{ width: 120 }} min={10} max={5000} step={10} value={s.defaults.maxResults} onChange={(v) => set('defaults', { maxResults: v || 300 })} /><span className="muted">businesses</span></div></Field>
            <Field label="Currency for deal values" help="Three-letter code such as USD, EUR, GBP, INR."><input className="input" style={{ width: 120 }} maxLength={3} value={s.defaults.currency} onChange={(e) => set('defaults', { currency: e.target.value.toUpperCase() })} /></Field>
          </div>
          <div><button className="btn primary" disabled={!dirty('defaults') || s.defaults.currency.length !== 3} onClick={() => save('defaults', 'Defaults saved')}>Save defaults</button></div>
        </div></div>
      )}

      {tab === 'account' && <Account />}
      {tab === 'log' && <SystemLog />}
    </div>
  );
}

function Account() {
  const app = useApp();
  const ui = useUI();
  const [name, setName] = useState(app.user.name || '');
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  return (
    <div className="stack">
      <div className="panel"><div className="panel-body stack">
        <div className="grid c2">
          <Field label="Email"><input className="input" value={app.user.email} disabled /></Field>
          <Field label="Display name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        </div>
        <div><button className="btn primary" disabled={name === (app.user.name || '')} onClick={() => ui.attempt(() => api.patch('/auth/profile', { name }), 'Name updated. It shows after you next sign in.')}>Save name</button></div>
      </div></div>
      <form className="panel" onSubmit={(e) => { e.preventDefault(); ui.attempt(() => changePassword(pw.currentPassword, pw.newPassword).catch((err) => { throw new Error(authMessage(err)); }), 'Password changed').then((ok) => ok && setPw({ currentPassword: '', newPassword: '' })); }}>
        <div className="panel-head"><h2>Change password</h2></div>
        <div className="panel-body stack">
          <div className="grid c2">
            <Field label="Current password"><input className="input" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></Field>
            <Field label="New password" help="At least 8 characters."><input className="input" type="password" autoComplete="new-password" minLength={8} value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field>
          </div>
          <div><button className="btn" disabled={!pw.currentPassword || pw.newPassword.length < 8}>Change password</button></div>
        </div>
      </form>
    </div>
  );
}

function SystemLog() {
  const [level, setLevel] = useState('');
  const { data, error, loading, reload } = useLoad(() => api.get('/logs', { level }), [level]);
  return (
    <div className="panel">
      <div className="panel-head">
        <div className="row"><h2>System log</h2><Seg value={level} onChange={setLevel} options={[{ value: '', label: 'All' }, { value: 'warn', label: 'Warnings' }, { value: 'error', label: 'Errors' }]} /></div>
        <button className="btn sm" onClick={() => reload()}><RefreshCw />Refresh</button>
      </div>
      {error ? <div className="panel-body"><ErrorNote error={error} retry={reload} /></div> : loading && !data ? <Loading /> : !data.logs.length ? <div className="panel-body muted">Nothing logged at this level.</div> : (
        <div className="table-wrap" style={{ maxHeight: 560, overflowY: 'auto' }}><table className="t wraps">
          <thead><tr><th>Time</th><th>Level</th><th>Area</th><th>Message</th></tr></thead>
          <tbody>{data.logs.map((l) => (
            <tr key={l.id}><td className="nowrap">{fmtDateTime(l.createdAt)}</td><td><span className={`badge ${l.level === 'error' ? 'bad' : l.level === 'warn' ? 'warn' : 'neutral'}`}>{l.level}</span></td><td>{l.scope}</td><td style={{ overflowWrap: 'anywhere' }}>{l.message.split('\n')[0]}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      <div className="panel-body muted small" style={{ borderTop: '1px solid var(--line)' }}>The same entries are written to the server’s standard output as JSON lines for your log collector.</div>
    </div>
  );
}
