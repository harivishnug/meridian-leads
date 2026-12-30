import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Check, ChevronDown, ChevronRight, CircleAlert, CircleStop, Pencil, Play, RefreshCw, Repeat, Share2, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import ShareSearch, { SharedBy } from '../components/ShareSearch.jsx';
import LeadTable, { ExportMenu, exportLeads } from '../components/LeadTable.jsx';
import { LeadDrawer } from '../components/LeadDetail.jsx';
import { ChangeList } from '../components/Changes.jsx';
import { ErrorNote, Loading, Pop, SearchStatus, fmtDate, fmtDateTime, fmtNum, useUI } from '../ui.jsx';

const STAGE = { listing: 'Retrieving business listings', analysis: 'Analyzing websites', enrich: 'Adding extra data', scoring: 'Scoring and qualifying leads', done: 'Finishing up' };
const REPEAT = [['', 'Off'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month']];
// Summary figures that filter the table. Each switches on and off by itself and several can be on together:
// figures about different things narrow the list (high potential AND no social profiles), while the two about
// the website widen it (no website OR an outdated one), since no business can be both.
const QUICK = {
  high: { label: 'High potential', minScore: 75 },
  nosite: { label: 'Without a website', conditions: ['no_website'] },
  outdated: { label: 'Outdated website', conditions: ['outdated'] },
  nosocial: { label: 'No social profiles found', social: 'none' },
};
const quickFilters = (keys) => {
  if (!keys.length) return undefined;
  const out = { qualified: 'yes' };
  for (const k of keys) { const { label, conditions, ...rest } = QUICK[k]; Object.assign(out, rest); if (conditions) out.conditions = [...(out.conditions || []), ...conditions]; }
  return out;
};

export default function SearchResults() {
  const { id } = useParams();
  const searchId = id; // ids are Firestore document ids (strings)
  const ui = useUI();
  const app = useApp();
  const navigate = useNavigate();
  const [search, setSearch] = useState(null);
  const [error, setError] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [picked, setPicked] = useState([]);
  const [showFilters, setShowFilters] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [bump, setBump] = useState(0);
  const [changes, setChanges] = useState([]);
  const prevStatus = useRef(null);
  const quick = useMemo(() => quickFilters(picked), [picked]);
  const toggleQuick = (key) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));

  const load = () => api.get(`/searches/${searchId}`).then((r) => { setSearch(r.search); setError(null); return r.search; }, (e) => setError(e));
  useEffect(() => { setSearch(null); setPicked([]); setOpenId(null); load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [searchId]);
  const active = search && ['running', 'queued'].includes(search.status);
  useEffect(() => {
    if (!active) return undefined;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, searchId]);
  useEffect(() => {
    if (search && prevStatus.current && prevStatus.current !== search.status && !active) setBump((b) => b + 1);
    prevStatus.current = search?.status;
  }, [search, active]);

  // What this run noticed about businesses already on record (only a re-run has anything to compare with).
  const isRerun = Boolean(search?.rerunOf);
  useEffect(() => {
    if (!isRerun) { setChanges([]); return; }
    api.get('/events', { searchId, limit: 100 }).then((r) => setChanges(r.events), () => {});
  }, [searchId, isRerun, bump, search?.status]);

  if (error && !search) return <div className="page"><ErrorNote error={error} retry={load} /><p style={{ marginTop: 12 }}>{app.searchEnabled ? <Link to="/searches">Back to search history</Link> : <Link to="/shared">Back to shared searches</Link>}</p></div>;
  if (!search) return <div className="page"><Loading /></div>;

  const st = search.stats, pr = search.progress || {};
  const act = (fn, msg) => ui.attempt(fn, msg).then((ok) => { if (ok) load(); return ok; });
  const rename = async () => { const name = await ui.prompt({ title: 'Rename search', label: 'Name', initial: search.name, action: 'Rename' }); if (name) act(() => api.patch(`/searches/${searchId}`, { name }), 'Renamed'); };
  const remove = async () => {
    if (!(await ui.confirm({ title: 'Delete this search?', body: 'The search and its result list are removed. Businesses it found stay in your database, and saved leads are not affected.', action: 'Delete search', danger: true }))) return;
    if (await ui.attempt(() => api.del(`/searches/${searchId}`), 'Search deleted')) navigate(app.searchEnabled ? '/searches' : '/shared');
  };
  const rerun = () => ui.attempt(() => api.post(`/searches/${searchId}/rerun`)).then((r) => r && navigate(`/searches/${r.id}`));
  const sched = search.schedule;
  const repeat = (every) => act(() => api.put(`/searches/${searchId}/schedule`, { every: every || null }), every ? `This search now runs again ${REPEAT.find(([id]) => id === every)[1].toLowerCase()}` : 'This search no longer repeats');
  const failed = search.tasks.filter((t) => t.status === 'failed');
  const used = search.conditions.filter((c) => !c.ignored);
  const tasksPct = pr.tasksTotal ? Math.round(((pr.tasksDone || 0) + (pr.tasksFailed || 0)) / pr.tasksTotal * 100) : 0;
  const anPct = pr.analysisQueued ? Math.round((pr.analysisDone || 0) / pr.analysisQueued * 100) : 0;

  const stat = (key, value, label, sub) => (
    QUICK[key] ? <button className="stat" key={key} aria-pressed={picked.includes(key)} onClick={() => toggleQuick(key)} title={picked.includes(key) ? 'Stop filtering the table by this' : 'Filter the table by this'}><div className="v">{fmtNum(value || 0)}</div><div className="k">{label}</div>{sub && <div className="s">{sub}</div>}</button>
      : <div className="stat" key={key}><div className="v">{fmtNum(value || 0)}</div><div className="k">{label}</div>{sub && <div className="s">{sub}</div>}</div>
  );

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <div className="row wrap"><h1>{search.name}</h1><button className="btn ghost icon sm" onClick={rename} aria-label="Rename search"><Pencil /></button><SearchStatus status={search.status} /><SharedBy search={search} /></div>
          <p>{search.providerName}, started {fmtDateTime(search.startedAt || search.createdAt)}{search.finishedAt && !active ? `, finished ${fmtDateTime(search.finishedAt)}` : ''}{search.sharedWith.length ? `. Shared with ${search.sharedWith.map((p) => p.name || p.email).join(', ')}` : ''}</p>
          {(isRerun || sched) && <p className="small">{isRerun && <>{search.scheduled ? 'Scheduled re-run' : 'Re-run'} of <Link to={`/searches/${search.rerunOf}`}>{sched?.searchName || 'an earlier search'}</Link>. </>}{sched && <>Repeats {REPEAT.find(([id]) => id === sched.every)?.[1].toLowerCase()}; next run {fmtDate(sched.nextAt)}.{sched.lastError ? <span style={{ color: 'var(--warn)' }}> The last scheduled run did not start: {sched.lastError}</span> : ''}</>}</p>}
        </div>
        <div className="row wrap">
          {active && <button className="btn danger" onClick={() => act(() => api.post(`/searches/${searchId}/cancel`), 'Cancelling: work in progress is saved')}><CircleStop />Cancel search</button>}
          {app.searchEnabled && search.resumable && <button className="btn primary" onClick={() => act(() => api.post(`/searches/${searchId}/resume`), 'Search resumed')}><Play />Resume</button>}
          {app.searchEnabled && !active && <button className="btn" onClick={rerun}><RefreshCw />Run again</button>}
          {app.searchEnabled && !active && (
            <Pop right fixed trigger={({ toggle }) => <button className="btn" onClick={toggle}><Repeat />{sched ? `Repeats ${REPEAT.find(([id]) => id === sched.every)?.[1].toLowerCase()}` : 'Repeat'}</button>}>
              {(close) => (
                <>
                  <div className="pop-list">{REPEAT.map(([id, label]) => <button key={id} className="pop-item" aria-selected={(sched?.every || '') === id} onClick={() => { close(); repeat(id); }}>{(sched?.every || '') === id ? <Check /> : <span style={{ width: 15 }} />}{label}</button>)}</div>
                  <div className="pop-sep" /><div className="pop-empty" style={{ maxWidth: 260 }}>Each run is saved as a new search and uses the same data-source requests as running it by hand. Runs only start while Meridian is running.</div>
                </>
              )}
            </Pop>
          )}
          {app.searchEnabled && <button className="btn" onClick={() => navigate('/search/new', { state: { config: { ...search.config, name: '' } } })}><SlidersHorizontal />Edit filters as new search</button>}
          {app.loginRequired && !active && <button className="btn" onClick={() => setSharing(true)}><Share2 />Share</button>}
          <ExportMenu label="Export qualified" disabled={!st.qualified} onExport={(format) => exportLeads(ui, { format, scope: 'search_qualified', searchId })} />
          {!active && <button className="btn ghost icon" onClick={remove} aria-label="Delete search"><Trash2 /></button>}
        </div>
      </div>

      <div className="stack">
        {active && (
          <div className="panel"><div className="panel-body stack">
            <div className="row between wrap"><h2>{STAGE[pr.stage] || 'Starting'}</h2>{pr.current && <span className="muted small truncate" style={{ maxWidth: '60%' }}>Now: {pr.current}</span>}</div>
            <div className="grid c2">
              <div><div className="row between small"><span>Queries</span><span className="num">{pr.tasksDone || 0} of {pr.tasksTotal || 0}{pr.tasksFailed ? `, ${pr.tasksFailed} failed` : ''}</span></div><div className="progress" style={{ marginTop: 5 }}><i style={{ width: `${tasksPct}%` }} /></div></div>
              <div><div className="row between small"><span>Websites analyzed</span><span className="num">{pr.analysisDone || 0} of {pr.analysisQueued || 0}</span></div><div className="progress" style={{ marginTop: 5 }}><i style={{ width: `${anPct}%` }} /></div></div>
            </div>
            <p className="muted small">{fmtNum(pr.discovered || 0)} businesses discovered, {fmtNum(pr.passed || 0)} passed the listing filters. Results appear below as they arrive; website analysis runs alongside.</p>
            {pr.note && <div className="notice warn"><CircleAlert /><div><b>The data source is not answering.</b> {search.providerName}’s free public servers are shared and often busy; Meridian keeps retrying and waits between attempts. Last problem: {pr.note.replace(/^.*?: OpenStreetMap/, 'OpenStreetMap')}. This can take several minutes. You can cancel and resume later, or try a smaller area.</div></div>}
          </div></div>
        )}

        {!active && search.error && (
          <div className={`notice ${search.status === 'failed' ? 'bad' : 'warn'}`}><CircleAlert />
            <div className="grow"><b>{search.status === 'failed' ? 'The search stopped.' : search.status === 'interrupted' ? 'The search was interrupted.' : 'Some queries did not finish.'}</b> {search.error}
              {failed.length > 0 && <ul className="plain">{failed.slice(0, 5).map((t, i) => <li key={i}>{t.label}: {t.error}</li>)}{failed.length > 5 && <li>and {failed.length - 5} more</li>}</ul>}
            </div>
            {search.resumable && <button className="btn sm" onClick={() => act(() => api.post(`/searches/${searchId}/resume`), 'Search resumed')}>Resume</button>}
          </div>
        )}
        {search.plan?.warnings?.map((w, i) => <div className="notice warn" key={i}><CircleAlert />{w}</div>)}

        {isRerun && !active && (
          <div className="panel">
            <div className="panel-head"><h2>What changed since the last run</h2><span className="muted small">{changes.length ? `${changes.length} change${changes.length === 1 ? '' : 's'}` : ''}</span></div>
            {changes.length ? <ChangeList events={changes} onOpen={setOpenId} /> : <div className="panel-body muted">Nothing notable: no website went down, no review jump, no new business and no closure among the businesses this search found.</div>}
          </div>
        )}

        <div className="stats">
          {stat('discovered', st.discovered, 'Businesses discovered', st.newlyFound ? `${fmtNum(st.newlyFound)} new to you` : null)}
          {stat('qualified', st.qualified, 'Qualified leads', st.pending ? `${fmtNum(st.pending)} still being analyzed` : 'match every filter')}
          {stat('high', st.highPotential, QUICK.high.label, 'score 75 or more')}
          {stat('nosite', st.noWebsite, QUICK.nosite.label, 'of qualified')}
          {stat('outdated', st.outdated, QUICK.outdated.label, st.needsWork ? `${fmtNum(st.needsWork)} more need work` : 'of qualified')}
          {stat('nosocial', st.noSocial, QUICK.nosocial.label, 'of qualified')}
          {stat('contact', st.contactable, 'With contact details', `${fmtNum(st.withEmail || 0)} have an email`)}
        </div>
        {picked.length > 0 && (
          <div className="row wrap small" aria-live="polite">
            <span className="muted">Table filtered to qualified leads:</span>
            {picked.map((k) => <button key={k} className="chip pick" aria-pressed="true" onClick={() => toggleQuick(k)} title="Remove this filter">{QUICK[k].label}<X size={12} /></button>)}
            {picked.length > 1 && <button className="linkbtn" onClick={() => setPicked([])}>Clear all</button>}
          </div>
        )}

        <div className="panel">
          <button className="section-head" onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters}>{showFilters ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<span className="strong">Filters used</span><span className="muted">{used.length} conditions</span></button>
          {showFilters && <div className="panel-body row wrap" style={{ paddingTop: 0 }}>{search.conditions.map((c, i) => <span key={i} className={`chip ${c.ignored ? 'struck' : ''}`} title={c.ignored ? 'Skipped: this data source cannot evaluate it' : c.group}><span className="muted">{c.group}</span>{c.text}</span>)}</div>}
          {search.rejections.length > 0 && (
            <>
              <button className="section-head" style={{ borderTop: '1px solid var(--line)', borderRadius: 0 }} onClick={() => setShowWhy(!showWhy)} aria-expanded={showWhy}>{showWhy ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<span className="strong">Why businesses were filtered out</span><span className="muted">{fmtNum((st.discovered || 0) - (st.qualified || 0) - (st.pending || 0))} did not qualify</span></button>
              {showWhy && <div className="panel-body" style={{ paddingTop: 0 }}><table className="t wraps" style={{ maxWidth: 560 }}><tbody>{search.rejections.map((r, i) => <tr key={i}><td>{r.reason}</td><td className="num">{fmtNum(r.n)}</td></tr>)}</tbody></table></div>}
            </>
          )}
        </div>

        <LeadTable scope="results" searchId={searchId} live={active} quick={quick} onQuickClear={() => setPicked([])} onOpen={setOpenId} openId={openId} reloadKey={bump} onChanged={load} />
      </div>
      {sharing && <ShareSearch search={search} onClose={() => setSharing(false)} onShared={load} />}
      <LeadDrawer businessId={openId} searchId={searchId} onClose={() => setOpenId(null)} onChanged={() => { setBump((b) => b + 1); load(); }} />
    </div>
  );
}
