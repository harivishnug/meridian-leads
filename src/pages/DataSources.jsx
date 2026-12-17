import { useState } from 'react';
import { CircleAlert, CircleCheck, ExternalLink, KeyRound, ShieldCheck } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { ExtLink, Field, Switch, fmtDateTime, useUI } from '../ui.jsx';

const CAPS = [['ratings', 'Ratings and review counts'], ['reviewDates', 'Review dates and excerpts'], ['status', 'Operating status'], ['openNow', 'Open-now filter'], ['estimate', 'Record estimates before a search']];

function SourceCard({ p }) {
  const ui = useUI();
  const app = useApp();
  const [key, setKey] = useState('');
  const [options, setOptions] = useState(p.options);
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  const tone = p.status === 'ok' ? 'ok' : p.status === 'error' ? 'bad' : p.ready ? 'info' : 'neutral';
  const statusText = p.status === 'ok' ? 'Connected' : p.status === 'error' ? 'Connection failed' : p.requiresKey && !p.hasSecret ? 'Needs an API key' : !p.enabled ? 'Switched off' : 'Not tested yet';

  const save = async (patch, test) => {
    setBusy(test ? 'test' : 'save'); setResult(null);
    const ok = await ui.attempt(async () => {
      await api.put(`/providers/${p.id}`, { options, ...(key.trim() ? { secret: key.trim() } : {}), ...patch });
      if (test) { const r = await api.post(`/providers/${p.id}/validate`); setResult(r.result); }
      await app.reloadProviders();
    }, test ? null : 'Saved');
    if (ok) setKey('');
    setBusy(null);
  };
  const removeKey = async () => {
    if (!(await ui.confirm({ title: `Remove the ${p.name} key?`, body: 'The stored key is deleted from this server. Searches using this source will stop working until you add a key again.', action: 'Remove key', danger: true }))) return;
    save({ clearSecret: true });
  };
  const shown = result || (p.statusMessage ? { status: p.status, message: p.statusMessage } : null);

  return (
    <div className="panel">
      <div className="panel-head">
        <div className="row wrap"><h2>{p.name}</h2><span className={`badge ${tone}`}><span className="dot" />{statusText}</span><span className="badge neutral">{p.kind === 'search' ? 'Business search' : p.id === 'pagespeed' ? 'Website enrichment' : 'Lead enrichment'}</span></div>
        <Switch checked={p.enabled} disabled={busy != null || (p.requiresKey && !p.hasSecret)} onChange={(v) => save({ enabled: v })}>{p.enabled ? 'On' : 'Off'}</Switch>
      </div>
      <div className="panel-body grid c2" style={{ alignItems: 'start', gap: 24 }}>
        <div className="stack">
          <p>{p.summary}</p>
          <div><div className="label" style={{ marginBottom: 4 }}>Set-up</div>{p.requiresKey ? <ol className="steps">{p.setup.map((s, i) => <li key={i}>{s}</li>)}</ol> : <ul className="steps">{p.setup.map((s, i) => <li key={i}>{s}</li>)}</ul>}</div>
          <p className="muted small">{p.limits} <ExtLink href={p.docsUrl}>Provider documentation <ExternalLink size={12} style={{ verticalAlign: -1 }} /></ExtLink></p>
          {p.kind === 'search' && <div className="row wrap">{CAPS.map(([k, label]) => <span key={k} className={`chip ${p.capabilities[k] ? '' : 'struck'}`} title={p.capabilities[k] ? 'Supported' : 'Not available from this source'}>{label}</span>)}</div>}
        </div>
        <div className="stack">
          {(p.requiresKey || p.keyOptional) && (
            <Field label={`API key${p.keyOptional ? ' (optional)' : ''}`} help={p.hasSecret ? `A key is stored${p.secretSource === 'env' ? ` from the ${p.envKey} environment variable` : ', encrypted on this server'}. It is never shown again; enter a new one to replace it.` : 'Stored encrypted (AES-256-GCM) on this server and only sent to the provider.'}>
              <div className="row">
                <div className="input-icon grow"><KeyRound /><input className="input" type="password" autoComplete="off" spellCheck={false} placeholder={p.hasSecret ? p.secretMasked : 'Paste your API key'} value={key} onChange={(e) => setKey(e.target.value)} /></div>
                {p.hasSecret && p.secretSource === 'app' && <button className="btn danger" onClick={removeKey} disabled={busy != null}>Remove key</button>}
              </div>
            </Field>
          )}
          {p.optionFields.map((o) => (o.type === 'boolean'
            ? <div key={o.key}><Switch checked={options[o.key]} onChange={(v) => setOptions({ ...options, [o.key]: v })}>{o.label}</Switch><div className="help" style={{ marginLeft: 41 }}>{o.help}</div></div>
            : <Field key={o.key} label={o.label} help={o.help} style={{ maxWidth: 220 }}><input className="input" value={options[o.key] || ''} onChange={(e) => setOptions({ ...options, [o.key]: e.target.value })} /></Field>))}
          <div className="row wrap">
            <button className="btn primary" disabled={busy != null || (p.requiresKey && !p.hasSecret && !key.trim())} onClick={() => save(p.requiresKey && !p.hasSecret ? { enabled: true } : {}, true)}><ShieldCheck />{busy === 'test' ? 'Testing…' : (p.requiresKey || p.keyOptional || p.optionFields.length) ? 'Save and test' : 'Test connection'}</button>
            {(p.optionFields.length > 0 || key.trim()) && <button className="btn" disabled={busy != null} onClick={() => save({})}>Save without testing</button>}
          </div>
          {shown && (
            <div className={`notice ${shown.status === 'ok' ? 'ok' : 'bad'}`}>{shown.status === 'ok' ? <CircleCheck /> : <CircleAlert />}<div>{shown.message}{!result && p.validatedAt && <div className="small" style={{ opacity: 0.8 }}>Last tested {fmtDateTime(p.validatedAt)}</div>}</div></div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function DataSources() {
  const app = useApp();
  return (
    <div className="page" style={{ maxWidth: 1200 }}>
      <div className="page-head"><div><h1>Data sources</h1><p>Every source here is free and none needs a payment card. Out of the box Meridian uses open data with no key: Overture Maps for listings, each business’s own website for social links and published ratings, and Foursquare open data for handles. Google ratings are optional: add a free SerpApi or Serper key for them. Those two are third-party services that collect Google’s public results, so they stay off until you choose to add a key.</p></div></div>
      <div className="stack loose">{app.providers.map((p) => <SourceCard key={p.id} p={p} />)}</div>
    </div>
  );
}
