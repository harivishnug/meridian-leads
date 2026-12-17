import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Empty, ErrorNote, Loading, NumInput, fmtDate, fmtNum, useLoad, useUI } from '../ui.jsx';

const BASE_ORDER = ['overture', 'google_places', 'serpapi', 'serper', 'tavily', 'fsq_open', 'osm', 'site_audit', 'pagespeed'];
const COLORS = ['var(--accent)', '#7fb4a1', '#c9a14a', '#8aa3c2', '#b0705f', '#6f7fb8', '#9a8c5a', '#5c9aa6', '#a989b5'];

export default function Usage() {
  const ui = useUI();
  const app = useApp();
  const { data, error, loading, reload } = useLoad(() => api.get('/usage'), []);
  const [budgets, setBudgets] = useState({});
  const [costs, setCosts] = useState({});
  useEffect(() => {
    if (!data) return;
    setBudgets(Object.fromEntries(data.sources.map((s) => [s.id, s.budget])));
    setCosts(Object.fromEntries(data.sources.map((s) => [s.id, s.costPer1000])));
  }, [data]);
  if (error) return <div className="page"><ErrorNote error={error} retry={reload} /></div>;
  if (loading && !data) return <div className="page"><Loading /></div>;

  const dirty = data.sources.some((s) => (budgets[s.id] ?? 0) !== s.budget || (costs[s.id] ?? 0) !== s.costPer1000);
  const save = () => ui.attempt(async () => {
    await api.put('/settings', { budgets: Object.fromEntries(Object.entries(budgets).map(([k, v]) => [k, v || 0])), costs: { ...app.settings.costs, google_places: costs.google_places || 0 } });
    await app.reloadSettings(); await reload(true);
  }, 'Budgets saved');

  // Only sources that have actually been used get a column and a colour.
  const ORDER = BASE_ORDER.filter((id) => data.sources.some((x) => x.id === id && x.allTime > 0));
  const days = [...Array(30)].map((_, i) => new Date(Date.now() - (29 - i) * 864e5).toISOString().slice(0, 10));
  const byDay = Object.fromEntries(days.map((d) => [d, {}]));
  data.daily.forEach((r) => { if (byDay[r.day]) byDay[r.day][r.provider] = r.n; });
  const dayTotal = (d) => ORDER.reduce((n, p) => n + (byDay[d][p] || 0), 0);
  const max = Math.max(1, ...days.map(dayTotal));
  const nameOf = (id) => data.sources.find((s) => s.id === id)?.name || id;
  const grouped = {};
  data.bySearch.forEach((r) => { if (!grouped[r.id]) grouped[r.id] = { id: r.id, name: r.name, createdAt: r.createdAt, use: {} }; grouped[r.id].use[r.provider] = r.units; });
  const searches = Object.values(grouped).sort((a, b) => b.id - a.id);
  const anyUse = data.sources.some((s) => s.allTime > 0);

  return (
    <div className="page" style={{ maxWidth: 1200 }}>
      <div className="page-head"><div><h1>Usage and budgets</h1><p>Every request Meridian makes on your behalf is counted here. Set a monthly budget per source and searches stop when it is reached, so a large search cannot run up an unexpected bill.</p></div></div>
      <div className="stack loose">
        <div className="panel">
          <div className="panel-head"><h2>This month</h2><span className="muted small">Since {fmtDate(data.monthStart)}</span></div>
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Source</th><th className="num">Used this month</th><th style={{ width: 220 }}>Against budget</th><th>Monthly budget</th><th>Cost per 1,000</th><th className="num">Estimated cost</th><th className="num">All time</th></tr></thead>
            <tbody>{data.sources.map((s) => {
              const pct = s.budget ? Math.min(100, (s.usedThisMonth / s.budget) * 100) : 0;
              return (
                <tr key={s.id}>
                  <td><span className="strong">{s.name}</span><div className="cell-sub">{s.unit}</div></td>
                  <td className="num">{fmtNum(s.usedThisMonth)}{s.freeAllowance ? <div className="small muted">{fmtNum(s.freeLeft)} free left</div> : null}</td>
                  <td>{s.budget ? <><div className={`progress ${pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : ''}`}><i style={{ width: `${pct}%` }} /></div><div className="small muted num" style={{ marginTop: 3 }}>{fmtNum(s.remaining)} left</div></> : <span className="muted">No limit</span>}</td>
                  <td>{s.id === 'site_audit' ? <span className="muted">Not limited</span> : <NumInput className="input sm" style={{ width: 110 }} step={100} placeholder="No limit" value={budgets[s.id] || null} onChange={(v) => setBudgets({ ...budgets, [s.id]: v || 0 })} />}</td>
                  <td>{s.id === 'google_places' ? <div className="row"><span className="muted">$</span><NumInput className="input sm" style={{ width: 80 }} step={0.5} value={costs[s.id] ?? null} onChange={(v) => setCosts({ ...costs, [s.id]: v || 0 })} /></div> : <span className="muted">Free</span>}</td>
                  <td className="num">{s.costPer1000 ? `$${s.estimatedCost.toFixed(2)}` : '—'}</td>
                  <td className="num">{fmtNum(s.allTime)}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <div className="panel-body row between wrap" style={{ borderTop: '1px solid var(--line)' }}>
            <span className="help" style={{ maxWidth: '80ch' }}>Google gives 1,000 free Places requests a month for the contact and rating data Meridian uses, then bills the rate shown. A budget of 1,000 stops searches before any charge, which is the default. The cost column counts only requests beyond the free 1,000; Google’s own billing page is the exact figure.</span>
            <button className="btn primary" disabled={!dirty} onClick={save}>Save budgets</button>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head"><h2>Requests per day, last 30 days</h2>
            <div className="row small wrap">{ORDER.map((p, i) => <span key={p} className="row" style={{ gap: 5 }}><i style={{ width: 10, height: 10, borderRadius: 2, background: COLORS[i] }} />{nameOf(p)}</span>)}</div>
          </div>
          <div className="panel-body">
            {anyUse ? (
              <>
                <div className="bars" role="img" aria-label="Requests per day for the last 30 days">
                  {days.map((d) => (
                    <div className="b" key={d} title={`${fmtDate(d)}: ${fmtNum(dayTotal(d))} requests`}>
                      {ORDER.map((p, i) => (byDay[d][p] ? <i key={p} style={{ height: `${(byDay[d][p] / max) * 100}%`, background: COLORS[i] }} /> : null))}
                    </div>
                  ))}
                </div>
                <div className="row between small muted" style={{ marginTop: 6 }}><span>{fmtDate(days[0])}</span><span>Busiest day: {fmtNum(max)} requests</span><span>{fmtDate(days[29])}</span></div>
              </>
            ) : <Empty title="No requests yet">Usage appears here after your first search.</Empty>}
          </div>
        </div>

        <div className="panel">
          <div className="panel-head"><h2>Usage by search</h2></div>
          {searches.length ? (
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Search</th><th>Run</th>{ORDER.map((p) => <th key={p} className="num">{nameOf(p)}</th>)}</tr></thead>
              <tbody>{searches.map((s) => <tr key={s.id}><td><Link to={`/searches/${s.id}`} className="strong">{s.name}</Link></td><td className="nowrap">{fmtDate(s.createdAt)}</td>{ORDER.map((p) => <td key={p} className="num">{s.use[p] ? fmtNum(s.use[p]) : <span className="muted">—</span>}</td>)}</tr>)}</tbody>
            </table></div>
          ) : <Empty title="No searches have used a data source yet" />}
        </div>
      </div>
    </div>
  );
}
