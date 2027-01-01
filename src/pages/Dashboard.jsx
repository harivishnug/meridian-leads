import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, ChevronRight, Circle, ListChecks, ListFilter, Search, SearchCheck, X } from 'lucide-react';
import { api } from '../api.js';
import { CONTACT_FIRST_CONDITIONS } from '../../shared/constants.js';
import { useApp } from '../App.jsx';
import { LeadDrawer } from '../components/LeadDetail.jsx';
import { ChangeList } from '../components/Changes.jsx';
import { ClassBadge, ConditionBadge, Empty, ErrorNote, Graticule, Loading, Pop, SearchStatus, Spinner, fmtMoney, fmtNum, timeAgo, useLoad } from '../ui.jsx';

// "Getting set up" can be dismissed. While dismissed we count dashboard loads and time spent here;
// after REMIND_LOADS loads or REMIND_MS on the page it comes back as a small nudge that expands on click.
const GUIDE_KEY = 'meridian.setupGuide';
const REMIND_LOADS = 10;
const REMIND_MS = 10 * 60 * 1000;
// Pipeline stages run light to dark as a lead gets closer to won; the dead ends are muted.
const STAGE_COLOR = { new: '#cfe0d6', contacted: '#7fb4a1', replied: '#4f9a84', interested: '#2f8470', meeting: '#0b6b52', proposal: '#08503d', won: '#06382b', lost: '#d9b0a3', not_interested: '#c6cdc9' };
const FRESH = { dismissed: false, loads: 0, ms: 0 };
const readGuide = () => { try { return { ...FRESH, ...JSON.parse(localStorage.getItem(GUIDE_KEY)) }; } catch { return { ...FRESH }; } };
const writeGuide = (g) => { try { localStorage.setItem(GUIDE_KEY, JSON.stringify(g)); } catch { /* storage unavailable */ } return g; };

function useSetupGuide() {
  const [g, setG] = useState(readGuide);
  const [ticked, setTicked] = useState(false);
  const counted = useRef(false);
  const dismissed = g.dismissed;

  useEffect(() => {
    if (!dismissed) return undefined;
    if (!counted.current) { counted.current = true; setG(writeGuide({ ...readGuide(), loads: readGuide().loads + 1 })); }
    const start = Date.now();
    const left = REMIND_MS - readGuide().ms;
    const timer = left > 0 ? setTimeout(() => setTicked(true), left) : null;
    let saved = false;
    const saveTime = () => {
      if (saved) return;
      saved = true;
      const cur = readGuide();
      if (cur.dismissed) writeGuide({ ...cur, ms: cur.ms + (Date.now() - start) });
    };
    window.addEventListener('pagehide', saveTime); // a hard reload skips the React cleanup
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('pagehide', saveTime);
      saveTime();
    };
  }, [dismissed]);

  return {
    dismissed,
    remind: dismissed && (ticked || g.loads >= REMIND_LOADS || g.ms >= REMIND_MS),
    dismiss: () => { setTicked(false); counted.current = true; setG(writeGuide({ ...FRESH, dismissed: true })); },
    restore: () => { setTicked(false); setG(writeGuide({ ...FRESH })); },
  };
}

// "Contact these first" can be narrowed to one or more searches. The choice is remembered on this device.
const PICK_KEY = 'meridian.dashSearches';
const readPick = () => { try { const v = JSON.parse(localStorage.getItem(PICK_KEY)); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
const writePick = (ids) => { try { localStorage.setItem(PICK_KEY, JSON.stringify(ids)); } catch { /* storage unavailable */ } };

/** Small menu in the panel head: all searches, or tick one or more. */
function SearchFilter({ options, picked, onChange }) {
  const [q, setQ] = useState('');
  const shown = q ? options.filter((o) => o.name.toLowerCase().includes(q.toLowerCase())) : options;
  const label = !picked.length ? 'All searches' : picked.length === 1 ? options.find((o) => o.id === picked[0])?.name || '1 search' : `${picked.length} searches`;
  const toggle = (id) => onChange(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  return (
    <Pop right wide className="dash-filter" trigger={({ open, toggle: flip }) => (
      <button type="button" className={`btn sm ${picked.length ? 'on' : ''}`} onClick={flip} aria-haspopup="listbox" aria-expanded={open} title="Choose which searches these prospects come from">
        <ListFilter size={14} /><span className="truncate">{label}</span><ChevronDown size={14} />
      </button>
    )}>
      {(close) => (
        <>
          <button type="button" className="pop-item" role="option" aria-selected={!picked.length} onClick={() => { onChange([]); close(); }}>
            <span className="tick">{!picked.length && <Check />}</span><span className="grow">All searches</span>
          </button>
          <div className="pop-sep" />
          {options.length > 7 && (
            <div className="input-icon" style={{ marginBottom: 6 }}>
              <Search /><input className="input sm" placeholder="Find a search" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          )}
          <div className="pop-list" role="listbox" aria-multiselectable="true">
            {!shown.length && <div className="pop-empty">No search by that name</div>}
            {shown.map((o) => (
              <button type="button" key={o.id} className="pop-item" role="option" aria-selected={picked.includes(o.id)} onClick={() => toggle(o.id)}>
                <span className="tick">{picked.includes(o.id) && <Check />}</span>
                <span className="grow truncate">{o.name}</span>
                <span className="muted small nowrap">{timeAgo(o.createdAt)}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Pop>
  );
}

export default function Dashboard() {
  const { data, error, loading, reload } = useLoad(() => api.get('/dashboard'), []);
  const [openId, setOpenId] = useState(null);
  const [pick, setPick] = useState(readPick);
  // Searches that were deleted since the choice was saved drop out of it.
  const options = data?.searchOptions || [];
  const picked = pick.filter((id) => options.some((o) => o.id === id));
  const pickKey = picked.join(',');
  const narrowed = useLoad(
    () => (pickKey ? api.get(`/businesses?saved=no&minScore=60&sort=score&dir=desc&pageSize=8&conditions=${CONTACT_FIRST_CONDITIONS.join(',')}&searchIds=${encodeURIComponent(pickKey)}`) : Promise.resolve(null)),
    [pickKey],
  );
  const choose = (ids) => { setPick(ids); writePick(ids); };
  const guide = useSetupGuide();
  const canSearch = useApp().searchEnabled; // off on the hosted copy, where leads come from shared searches
  if (error) return <div className="page"><ErrorNote error={error} retry={reload} /></div>;
  if (loading && !data) return <div className="page"><Loading /></div>;
  const t = data.totals, s = data.setup;
  const steps = [
    { done: s.anySourceReady, label: 'A data source is switched on', hint: 'Overture Maps works without a key.', to: '/sources', cta: 'Data sources' },
    { done: s.ratingsReady, label: 'Add a free key for Google ratings and reviews', hint: 'Optional. SerpApi or Serper, no card needed.', to: '/sources', cta: 'Add key' },
    { done: s.senderSet, label: 'Add your name and studio for outreach drafts', hint: 'Used to sign generated messages.', to: '/settings', cta: 'Settings' },
    canSearch && { done: t.searches > 0, label: 'Run your first search', hint: 'Pick a country, an area and an industry.', to: '/search/new', cta: 'New search' },
    { done: t.savedLeads > 0, label: 'Save a lead to your pipeline', hint: 'From any search result.', to: !canSearch ? '/shared' : t.searches ? '/searches' : '/search/new', cta: 'Find leads' },
  ].filter(Boolean);
  const setupOpen = steps.some((x) => !x.done && x.label !== steps[1].label);
  const doneCount = steps.filter((x) => x.done).length;
  const pipeStages = data.pipeline.filter((p) => p.count > 0);
  const pipeTotal = pipeStages.reduce((n, p) => n + p.count, 0);
  const hp = t.highPotential;
  const plural = (n, one, many) => (n === 1 ? one : many);
  const headline = hp > 0 ? `${fmtNum(hp)} ${plural(hp, 'prospect is', 'prospects are')} worth contacting now.`
    : t.businesses > 0 ? 'No prospect scores 75 or higher yet.' : canSearch ? 'Run a search to find your first prospects.' : 'Open a shared search to find your first prospects.';
  const sub = t.businesses > 0
    ? `Scored from ${fmtNum(t.websitesAnalyzed)} analyzed ${plural(t.websitesAnalyzed, 'website', 'websites')} across ${fmtNum(t.searches)} ${plural(t.searches, 'search', 'searches')}. A score of 75 or more means the site has problems worth fixing.`
    : canSearch ? 'Pick a country, an area and an industry. Every business found gets its website checked and scored.'
    : 'Searches other people send you are listed under Shared, with every business already checked and scored.';
  const prospects = pickKey ? narrowed.data?.rows : data.topProspects;
  const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric' });
  const mon = (iso) => new Date(iso).toLocaleDateString('en-GB', { month: 'short' });

  return (
    <div className="page dash">
      <div className="page-head">
        <div><h1>Dashboard</h1></div>
        {canSearch && <Link className="btn primary" to="/search/new"><SearchCheck />New search</Link>}
      </div>
      <div className="stack loose">
        <section className="dash-brief" aria-label="Summary">
          <Graticule className="dash-globe" />
          <div className="dash-brief-copy">
            <h2>{headline}</h2>
            <p>{sub}</p>
          </div>
          <dl className="dash-ledger">
            <div><dt>Businesses found</dt><dd>{fmtNum(t.businesses)}</dd></div>
            <div><dt>Websites analyzed</dt><dd>{fmtNum(t.websitesAnalyzed)}</dd></div>
            <Link to="/leads"><dt>Saved leads</dt><dd>{fmtNum(t.savedLeads)}</dd></Link>
            <Link to="/pipeline"><dt>Open pipeline</dt><dd>{fmtMoney(t.openValue, t.currency)}</dd><dd className="sub">{fmtMoney(t.wonValue, t.currency)} won</dd></Link>
          </dl>
        </section>

        {setupOpen && guide.dismissed && guide.remind && (
          <button className="setup-nudge" onClick={guide.restore} title="Show the setup steps">
            <ListChecks size={15} />Finish setting up<span className="muted">{doneCount} of {steps.length} done</span><ChevronRight size={14} />
          </button>
        )}
        {setupOpen && !guide.dismissed && (
          <div className="panel setup-panel">
            <div className="panel-head">
              <h2>Getting set up</h2>
              <span className="row"><span className="setup-seg" aria-hidden="true">{steps.map((st) => <i key={st.label} className={st.done ? 'on' : ''} />)}</span><span className="muted small">{doneCount} of {steps.length} done</span>
                <button className="icon-x" onClick={guide.dismiss} aria-label="Dismiss setup guide" title="Dismiss"><X size={15} /></button></span>
            </div>
            <div className="divide">
              {steps.map((st) => (
                <div key={st.label} className="row" style={{ padding: '10px 16px' }}>
                  {st.done ? <Check size={17} style={{ color: 'var(--accent)' }} /> : <Circle size={17} style={{ color: 'var(--line-2)' }} />}
                  <div className="grow"><span className={st.done ? 'muted' : 'strong'}>{st.label}</span> <span className="muted small">{st.hint}</span></div>
                  {!st.done && <Link className="btn sm" to={st.to}>{st.cta}</Link>}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="dash-cols">
          <div className="panel">
            <div className="panel-head">
              <h2>Contact these first</h2>
              {options.length > 0 && <SearchFilter options={options} picked={picked} onChange={choose} />}
            </div>
            {narrowed.error ? <ErrorNote error={narrowed.error} retry={narrowed.reload} />
            : !prospects ? <div className="empty"><Spinner label="Loading prospects…" /></div>
            : prospects.length ? (
              <ol className={`prospects ${narrowed.loading ? 'dim' : ''}`}>
                {prospects.map((b, i) => (
                  <li key={b.id}>
                    <button onClick={() => setOpenId(b.id)}>
                      <span className={`ring c-${b.scoreClass}`} style={{ '--p': b.score, '--d': `${i * 70}ms` }} title={`Lead score ${b.score} of 100`}><b>{b.score}</b></span>
                      <span className="who grow"><b className="truncate">{b.name}</b><small className="truncate">{[b.industry, b.city || b.foundNear?.split(',')[0]].filter(Boolean).join(', ')}</small></span>
                      <ConditionBadge id={b.siteCondition} />
                      <span className="hide-sm"><ClassBadge id={b.scoreClass} short /></span>
                      <ChevronRight className="go" size={16} />
                    </button>
                  </li>
                ))}
              </ol>
            ) : pickKey ? <Empty title="No unsaved prospects scoring 60 or more here" action={<button className="btn" onClick={() => choose([])}>Show all searches</button>}>{picked.length === 1 ? 'This search has none left to contact.' : 'These searches have none left to contact.'}</Empty>
            : <Empty title={t.businesses ? 'No unsaved prospects scoring 60 or more' : 'No prospects yet'} action={canSearch ? <Link className="btn" to="/search/new">Start a search</Link> : <Link className="btn" to="/shared">Open shared searches</Link>}>{!canSearch ? 'Prospects from searches shared with you appear here.' : t.businesses ? 'Run another search, or loosen the filters.' : 'Run a search to see your strongest prospects here.'}</Empty>}
          </div>

          <div className="stack loose">
            <div className="panel">
              <div className="panel-head"><h2>What changed</h2>{canSearch && <Link to="/searches" className="small">Set a search to repeat</Link>}</div>
              {data.changes?.length ? <ChangeList events={data.changes.slice(0, 6)} onOpen={setOpenId} />
                : <div className="panel-body muted">Nothing yet. When a search runs again, websites that went down, review jumps and new businesses are listed here.</div>}
            </div>

            <div className="panel">
              <div className="panel-head"><h2>Follow-ups due</h2><Link to="/leads?followUp=due" className="small">Open in saved leads</Link></div>
              {data.followUps.length ? (
                <ul className="followups">
                  {data.followUps.map((f) => (
                    <li key={f.leadId} className={f.overdue ? 'late' : ''}>
                      <button onClick={() => setOpenId(f.businessId)}>
                        <span className="date"><b>{day(f.followUpDate)}</b><small>{mon(f.followUpDate)}</small></span>
                        <span className="grow truncate"><b className="truncate">{f.name}</b><small className="truncate">{f.city || f.foundNear?.split(',')[0]}</small></span>
                        {f.overdue && <span className="late-tag">Overdue</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <div className="panel-body muted">Nothing due in the next 7 days. Set a follow-up date on a saved lead to see it here.</div>}
            </div>

            <div className="panel">
              <div className="panel-head"><h2>Pipeline</h2><Link to="/pipeline" className="small">Open board</Link></div>
              <div className="panel-body">
                {t.savedLeads && pipeTotal ? (
                  <>
                    <div className="strip" role="img" aria-label={pipeStages.map((p) => `${p.label} ${p.count}`).join(', ')}>
                      {pipeStages.map((p, i) => <i key={p.id} title={`${p.label}: ${p.count}`} style={{ flexGrow: p.count, background: STAGE_COLOR[p.id] || '#9db5a8', '--i': i }} />)}
                    </div>
                    <ul className="strip-legend">
                      {pipeStages.map((p) => <li key={p.id}><i style={{ background: STAGE_COLOR[p.id] || '#9db5a8' }} />{p.label}<b className="num">{p.count}</b></li>)}
                    </ul>
                  </>
                ) : <span className="muted">No saved leads yet. Save a prospect to start your pipeline.</span>}
              </div>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head"><h2>Recent searches</h2>{canSearch ? <Link to="/searches" className="small">Search history</Link> : <Link to="/shared" className="small">Shared</Link>}</div>
          {data.recentSearches.length ? (
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Search</th><th>Status</th><th className="num">Discovered</th><th className="num">Qualified</th><th className="num">High potential</th><th>Run</th></tr></thead>
              <tbody>{data.recentSearches.map((r) => (
                <tr key={r.id}><td><Link to={`/searches/${r.id}`} className="strong">{r.name}</Link><div className="cell-sub">{r.providerName}</div></td><td><SearchStatus status={r.status} /></td>
                  <td className="num">{fmtNum(r.stats.discovered)}</td><td className="num">{fmtNum(r.stats.qualified || 0)}</td><td className="num">{fmtNum(r.stats.highPotential || 0)}</td><td className="nowrap">{timeAgo(r.createdAt)}</td></tr>
              ))}</tbody>
            </table></div>
          ) : canSearch ? <Empty title="No searches yet" action={<Link className="btn primary" to="/search/new">Build your first search</Link>}>Choose where to look and what kind of business you want, set your filters, and run it.</Empty>
            : <Empty title="No searches yet" action={<Link className="btn primary" to="/shared">Open shared searches</Link>}>Searches that other people share with you appear here.</Empty>}
        </div>
      </div>
      <LeadDrawer businessId={openId} onClose={() => setOpenId(null)} onChanged={() => { reload(true); narrowed.reload(true); }} />
    </div>
  );
}
