import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { GitCompareArrows, MoreHorizontal, Play, RefreshCw, SearchCheck, Share2, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import ShareSearch, { SharedBy } from '../components/ShareSearch.jsx';
import { ClassBadge, Empty, ErrorNote, Loading, Modal, Pop, Score, SearchStatus, fmtDateTime, fmtNum, useLoad, useUI } from '../ui.jsx';

export default function SearchHistory() {
  const ui = useUI();
  const app = useApp();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useLoad(() => api.get('/searches'), []);
  const [picked, setPicked] = useState([]);
  const [compare, setCompare] = useState(null);
  const [sharing, setSharing] = useState(null);
  const searches = data?.searches || [];
  const anyActive = searches.some((s) => ['running', 'queued'].includes(s.status));
  useEffect(() => { if (!anyActive) return undefined; const t = setInterval(() => reload(true), 3000); return () => clearInterval(t); }, [anyActive, reload]);

  const pick = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  // Drop selections for searches that no longer exist (deleted, or list reloaded).
  useEffect(() => { setPicked((p) => { const ids = new Set(searches.map((s) => s.id)); const next = p.filter((x) => ids.has(x)); return next.length === p.length ? p : next; }); }, [searches]);
  const allPicked = searches.length > 0 && picked.length === searches.length;
  const somePicked = picked.length > 0 && !allPicked;
  const allBox = useRef(null);
  useEffect(() => { if (allBox.current) allBox.current.indeterminate = somePicked; }, [somePicked]);
  const toggleAll = () => setPicked(allPicked ? [] : searches.map((s) => s.id));
  const act = (fn, msg) => ui.attempt(fn, msg).then((ok) => { if (ok) reload(true); return ok; });
  const rerun = (id) => ui.attempt(() => api.post(`/searches/${id}/rerun`)).then((r) => r && navigate(`/searches/${r.id}`));
  const editAsNew = (id) => ui.attempt(() => api.get(`/searches/${id}`)).then((r) => r && navigate('/search/new', { state: { config: { ...r.search.config, name: '' } } }));
  const remove = async (s) => {
    if (!(await ui.confirm({ title: `Delete “${s.name}”?`, body: 'The search and its result list are removed. Businesses it found and your saved leads are kept.', action: 'Delete search', danger: true }))) return;
    act(() => api.del(`/searches/${s.id}`), 'Search deleted'); setPicked((p) => p.filter((x) => x !== s.id));
  };
  const removeMany = async () => {
    const chosen = searches.filter((s) => picked.includes(s.id));
    const active = chosen.filter((s) => ['running', 'queued'].includes(s.status));
    const doomed = chosen.filter((s) => !active.includes(s));
    if (!doomed.length) { ui.toast('Cancel the running searches before deleting them.', 'error'); return; }
    const skipNote = active.length ? ` ${active.length} running ${active.length === 1 ? 'search is' : 'searches are'} selected and will be skipped.` : '';
    if (!(await ui.confirm({ title: `Delete ${doomed.length} ${doomed.length === 1 ? 'search' : 'searches'}?`, body: `The searches and their result lists are removed. Businesses they found and your saved leads are kept.${skipNote}`, action: `Delete ${doomed.length}`, danger: true }))) return;
    const results = await Promise.allSettled(doomed.map((s) => api.del(`/searches/${s.id}`)));
    const failed = results.filter((r) => r.status === 'rejected').length;
    const done = doomed.length - failed;
    if (done) ui.toast(`${done} ${done === 1 ? 'search' : 'searches'} deleted`);
    if (failed) ui.toast(`${failed} could not be deleted`, 'error');
    setPicked(active.map((s) => s.id).concat(results.flatMap((r, i) => (r.status === 'rejected' ? [doomed[i].id] : []))));
    reload(true);
  };
  const openCompare = () => ui.attempt(() => api.get('/searches/compare', { a: picked[0], b: picked[1] })).then((r) => r && setCompare(r));

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Search history</h1><p>Every search you have run, with its results kept as they were. Tick searches to delete them in bulk, or tick exactly two to compare what each one found.</p></div>
        <div className="row"><button className="btn" disabled={picked.length !== 2} onClick={openCompare} title={picked.length === 2 ? undefined : 'Select exactly two searches to compare'}><GitCompareArrows />Compare selected{picked.length ? ` (${picked.length} of 2)` : ''}</button><Link className="btn primary" to="/search/new"><SearchCheck />New search</Link></div>
      </div>
      {error ? <ErrorNote error={error} retry={reload} /> : loading && !data ? <Loading /> : !searches.length ? (
        <div className="panel"><Empty title="No searches yet" action={<Link className="btn primary" to="/search/new">Build a search</Link>}>Searches you run are listed here so you can reopen, resume, re-run or compare them.</Empty></div>
      ) : (
        <div className="panel">
          {picked.length > 0 && (
            <div className="bulkbar">
              <span className="strong num">{picked.length} selected</span>
              <button className="btn sm" disabled={picked.length !== 2} onClick={openCompare}><GitCompareArrows />Compare</button>
              <button className="btn sm" onClick={removeMany}><Trash2 />Delete</button>
              <div className="grow" />
              <button className="btn sm" onClick={() => setPicked([])}><X />Clear selection</button>
            </div>
          )}
          <div className="table-wrap"><table className="t">
          <thead><tr><th style={{ width: 34 }}><input ref={allBox} type="checkbox" aria-label="Select all searches" checked={allPicked} onChange={toggleAll} /></th><th>Search</th><th>Status</th><th className="num">Discovered</th><th className="num">New to you</th><th className="num">Qualified</th><th className="num">High potential</th><th>Started</th><th /></tr></thead>
          <tbody>{searches.map((s) => (
            <tr key={s.id} className={picked.includes(s.id) ? 'sel' : ''}>
              <td><input type="checkbox" aria-label={`Select ${s.name}`} checked={picked.includes(s.id)} onChange={() => pick(s.id)} /></td>
              <td><div className="row"><Link to={`/searches/${s.id}`} className="strong">{s.name}</Link><SharedBy search={s} />{s.schedule?.searchId === s.id && <span className="chip" style={{ height: 20 }} title={`Next run ${new Date(s.schedule.nextAt).toLocaleDateString('en-GB')}`}>Repeats {s.schedule.every}</span>}</div><div className="cell-sub">{s.providerName}{s.error ? <span style={{ color: 'var(--warn)' }}>: {s.error.slice(0, 80)}</span> : ''}</div></td>
              <td><SearchStatus status={s.status} /></td>
              <td className="num">{fmtNum(s.stats.discovered)}</td><td className="num">{fmtNum(s.stats.newlyFound || 0)}</td><td className="num">{fmtNum(s.stats.qualified || 0)}</td><td className="num">{fmtNum(s.stats.highPotential || 0)}</td>
              <td className="nowrap">{fmtDateTime(s.startedAt || s.createdAt)}</td>
              <td style={{ textAlign: 'right' }}>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  {s.resumable && <button className="btn sm" onClick={() => act(() => api.post(`/searches/${s.id}/resume`), 'Search resumed')}><Play />Resume</button>}
                  <Pop right fixed trigger={({ toggle }) => <button className="btn ghost icon sm" onClick={toggle} aria-label={`Actions for ${s.name}`}><MoreHorizontal /></button>}>
                    {(close) => (<>
                      <button className="pop-item" onClick={() => { close(); navigate(`/searches/${s.id}`); }}>Open results</button>
                      <button className="pop-item" onClick={() => { close(); rerun(s.id); }}><RefreshCw />Run again with the same filters</button>
                      <button className="pop-item" onClick={() => { close(); editAsNew(s.id); }}><SlidersHorizontal />Edit filters as a new search</button>
                      {app.loginRequired && !['running', 'queued'].includes(s.status) && <button className="pop-item" onClick={() => { close(); setSharing(s); }}><Share2 />Share with someone{s.sharedWith.length ? ` (sent to ${s.sharedWith.length})` : ''}</button>}
                      {['running', 'queued'].includes(s.status) && <button className="pop-item" onClick={() => { close(); act(() => api.post(`/searches/${s.id}/cancel`), 'Search cancelled'); }}>Cancel search</button>}
                      <div className="pop-sep" /><button className="pop-item danger" onClick={() => { close(); remove(s); }}><Trash2 />Delete</button>
                    </>)}
                  </Pop>
                </div>
              </td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}
      {compare && <CompareModal c={compare} onClose={() => setCompare(null)} />}
      {sharing && <ShareSearch search={sharing} onClose={() => setSharing(null)} onShared={() => reload(true)} />}
    </div>
  );
}

function CompareModal({ c, onClose }) {
  const [tab, setTab] = useState('onlyA');
  const lists = { onlyA: c.qualified.onlyA, onlyB: c.qualified.onlyB, both: c.qualified.both };
  const col = (s) => (
    <div className="panel"><div className="panel-body stack tight">
      <Link to={`/searches/${s.id}`} className="strong" onClick={onClose}>{s.name}</Link><span className="muted small">{fmtDateTime(s.createdAt)}</span>
      <dl className="kv"><dt>Discovered</dt><dd>{fmtNum(s.stats.discovered)}</dd><dt>Qualified</dt><dd>{fmtNum(s.stats.qualified || 0)}</dd><dt>High potential</dt><dd>{fmtNum(s.stats.highPotential || 0)}</dd><dt>Without a website</dt><dd>{fmtNum(s.stats.noWebsite || 0)}</dd><dt>Outdated website</dt><dd>{fmtNum(s.stats.outdated || 0)}</dd></dl>
      <div className="small muted">{s.conditions.filter((x) => !x.ignored).map((x) => x.text).join('; ')}</div>
    </div></div>
  );
  return (
    <Modal wide title="Compare searches" onClose={onClose}>
      <div className="stack">
        <div className="grid c2">{col(c.a)}{col(c.b)}</div>
        <div className="stats">
          <div className="stat"><div className="v">{fmtNum(c.discovered.onlyA)}</div><div className="k">Found only by the first</div></div>
          <div className="stat"><div className="v">{fmtNum(c.discovered.both)}</div><div className="k">Found by both</div></div>
          <div className="stat"><div className="v">{fmtNum(c.discovered.onlyB)}</div><div className="k">Found only by the second</div></div>
        </div>
        <div>
          <div className="tabs" style={{ marginTop: 0, borderBottom: '1px solid var(--line)' }}>
            {[['onlyA', `Qualified only in the first (${lists.onlyA.length})`], ['both', `Qualified in both (${lists.both.length})`], ['onlyB', `Qualified only in the second (${lists.onlyB.length})`]].map(([id, label]) => <button key={id} aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
          </div>
          {lists[tab].length ? (
            <div className="table-wrap" style={{ maxHeight: 300, overflowY: 'auto' }}><table className="t"><tbody>
              {lists[tab].map((b) => <tr key={b.id}><td><Link to={`/leads/${b.id}`} className="strong" onClick={onClose}>{b.name}</Link></td><td className="muted">{b.city || b.foundNear?.split(',')[0]}</td><td><Score score={b.score} cls={b.scoreClass} /></td><td><ClassBadge id={b.scoreClass} short /></td></tr>)}
            </tbody></table></div>
          ) : <p className="muted" style={{ padding: 14 }}>No businesses in this group.</p>}
        </div>
      </div>
    </Modal>
  );
}
