import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, BookmarkPlus, Columns3, Download, Filter, LayoutList, Search, Star, Tag, ThumbsDown, Trash2, UserPlus, X } from 'lucide-react';
import { api } from '../api.js';
import { ClassBadge, ConditionBadge, Empty, ErrorNote, ExtLink, Field, Loading, NumInput, Pop, Score, Seg, Socials, StatusSelect, Tri, fmtDate, fmtMoney, fmtNum, useUI } from '../ui.jsx';
import { CLASSES, LEAD_STATUSES, SITE_CONDITIONS, sortLevels } from '../../shared/constants.js';

const COLS = [
  { id: 'name', label: 'Business', sort: 'name', fixed: true },
  { id: 'industry', label: 'Industry', sort: 'industry' },
  { id: 'location', label: 'Location', sort: 'location' },
  { id: 'rating', label: 'Rating', sort: 'rating', num: true },
  { id: 'reviews', label: 'Reviews', sort: 'reviews', num: true },
  { id: 'website', label: 'Website', sort: 'website' },
  { id: 'condition', label: 'Website condition', sort: 'condition' },
  { id: 'social', label: 'Social', sort: 'social' },
  { id: 'phone', label: 'Phone', sort: 'phone' },
  { id: 'email', label: 'Email', sort: 'email' },
  { id: 'score', label: 'Lead score', sort: 'score' },
  { id: 'class', label: 'Opportunity', sort: 'score' },
  { id: 'status', label: 'Lead status', sort: 'status' },
  { id: 'followUp', label: 'Follow-up', sort: 'followUp' },
  { id: 'dealValue', label: 'Deal value', sort: 'dealValue', num: true },
  { id: 'tags', label: 'Tags' },
  { id: 'analyzed', label: 'Last analyzed', sort: 'analyzed' },
  { id: 'match', label: 'Filter result' },
];
const DEFAULT_COLS = {
  results: ['name', 'industry', 'location', 'rating', 'reviews', 'website', 'condition', 'social', 'phone', 'email', 'score', 'class', 'status', 'analyzed'],
  saved: ['name', 'industry', 'location', 'website', 'condition', 'phone', 'email', 'score', 'class', 'status', 'followUp', 'dealValue', 'tags'],
};
const MAX_SORT = 3;
const TEXT_SORTS = ['name', 'industry', 'location', 'website', 'status']; // these start A to Z; numbers and dates start highest first
const defaultSort = (scope) => [{ by: scope === 'saved' ? 'saved' : 'score', dir: 'desc', auto: true }];
const EMPTY = { q: '', qualified: '', classes: [], conditions: [], website: '', email: 'any', phone: 'any', social: '', minScore: null, minRating: null, minReviews: null, statuses: [], tags: [], saved: '', contacted: '', isNew: '' };
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } } };
const toggleIn = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export function exportLeads(ui, body) {
  return ui.attempt(() => api.download('/exports', body), (r) => `Exported ${fmtNum(r.rows)} lead${r.rows === 1 ? '' : 's'} to ${r.name}`);
}

/**
 * Sortable, filterable, paged lead table backed by the server. Used for search results and saved leads.
 * `quick` lets a parent (the summary strip) push extra filters in. They win over the table's own filters, so when
 * the user picks a list (qualified / all found / ...) that `quick` rules out, `onQuickClear` asks the parent to drop them.
 */
export default function LeadTable({ scope = 'results', searchId, quick = {}, onQuickClear, live = false, onOpen, openId, reloadKey, onChanged }) {
  const ui = useUI();
  const viewScope = scope === 'saved' ? 'saved' : 'results';
  const [filters, setFilters] = useState(() => ({ ...EMPTY, qualified: scope === 'results' && searchId ? 'yes' : '' }));
  // Up to three columns, in the order they were picked: the first decides, each next one breaks the ties before it.
  // `auto` marks the order the table starts with, which the first header click replaces rather than adds to.
  const [sort, setSort] = useState(() => defaultSort(scope));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => store.get('meridian.pageSize', 50));
  const [cols, setCols] = useState(() => store.get(`meridian.cols.${viewScope}`, DEFAULT_COLS[viewScope]));
  const [sel, setSel] = useState(() => new Set());
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [views, setViews] = useState([]);
  const [tags, setTags] = useState([]);
  const [qText, setQText] = useState('');
  const seq = useRef(0);

  const params = useMemo(() => {
    const f = { ...filters, ...quick };
    return {
      scope: scope === 'saved' ? 'saved' : undefined, searchId, q: f.q, qualified: f.qualified, classes: f.classes, conditions: f.conditions, website: f.website,
      email: f.email === 'any' ? '' : f.email, phone: f.phone === 'any' ? '' : f.phone, social: f.social, minScore: f.minScore, minRating: f.minRating, minReviews: f.minReviews,
      statuses: f.statuses, tags: f.tags, saved: f.saved, contacted: f.contacted, isNew: f.isNew, followUp: f.followUp,
      sort: sort.map((s) => s.by).join(','), dir: sort.map((s) => s.dir).join(','),
    };
  }, [filters, quick, scope, searchId, sort]);
  const paramsKey = JSON.stringify(params);

  const load = useCallback((quiet) => {
    const id = ++seq.current;
    if (!quiet) setLoading(true);
    return api.get('/businesses', { ...params, page, pageSize }).then(
      (d) => { if (id === seq.current) { setData(d); setError(null); setLoading(false); } },
      (e) => { if (id === seq.current) { setError(e); setLoading(false); } },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey, page, pageSize]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (reloadKey !== undefined) load(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [reloadKey]);
  useEffect(() => { if (!live) return undefined; const t = setInterval(() => load(true), 3000); return () => clearInterval(t); }, [live, load]);
  useEffect(() => { setPage(1); setSel(new Set()); }, [paramsKey]);
  useEffect(() => { const t = setTimeout(() => setFilters((f) => (f.q === qText ? f : { ...f, q: qText })), 250); return () => clearTimeout(t); }, [qText]);
  useEffect(() => { store.set(`meridian.cols.${viewScope}`, cols); }, [cols, viewScope]);
  useEffect(() => { store.set('meridian.pageSize', pageSize); }, [pageSize]);
  const loadViews = useCallback(() => api.get('/views', { scope: viewScope }).then((r) => setViews(r.views)).catch(() => {}), [viewScope]);
  useEffect(() => { loadViews(); api.get('/businesses/tags').then((r) => setTags(r.tags)).catch(() => {}); }, [loadViews, reloadKey]);

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const changed = () => { load(true); onChanged?.(); };
  const rows = data?.rows || [];
  const ids = [...sel];
  const allOnPage = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const activeFilters = ['classes', 'conditions', 'statuses', 'tags'].reduce((n, k) => n + (filters[k].length ? 1 : 0), 0)
    + ['website', 'social', 'saved', 'contacted', 'isNew'].reduce((n, k) => n + (filters[k] ? 1 : 0), 0) + ['email', 'phone'].reduce((n, k) => n + (filters[k] !== 'any' ? 1 : 0), 0)
    + ['minScore', 'minRating', 'minReviews'].reduce((n, k) => n + (filters[k] != null ? 1 : 0), 0);
  const shown = COLS.filter((c) => c.fixed || cols.includes(c.id)).filter((c) => c.id !== 'match' || (scope === 'results' && searchId));
  const levels = sortLevels(sort.map((s) => s.by));

  // ---- actions ----
  const saveLeads = () => ui.attempt(() => api.post('/leads', { businessIds: ids, searchId }), (r) => `${r.created} saved${r.existing ? `, ${r.existing} already in your leads` : ''}`).then((ok) => ok && changed());
  const setStatus = (businessIds, status) => ui.attempt(() => api.post('/leads/status', { businessIds, status, searchId }), businessIds.length > 1 ? `Status updated for ${businessIds.length} leads` : null).then((ok) => ok && changed());
  const notInterested = () => ui.attempt(() => api.post('/leads/status', { businessIds: ids, status: 'not_interested', searchId }), `${ids.length} marked as not interested`).then((ok) => { if (ok) { setSel(new Set()); changed(); } });
  const addTag = async () => {
    const tag = await ui.prompt({ title: `Tag ${ids.length} business${ids.length === 1 ? '' : 'es'}`, label: 'Tag', placeholder: 'e.g. call first', action: 'Add tag' });
    if (tag && await ui.attempt(() => api.post('/businesses/tags', { ids, add: [tag] }), `Tagged ${ids.length}`)) { changed(); setTags((t) => [...new Set([...t, tag])].sort()); }
  };
  const removeSaved = async () => {
    if (!(await ui.confirm({ title: `Remove ${ids.length} saved lead${ids.length === 1 ? '' : 's'}?`, body: 'Their notes, status and contact history are deleted. The businesses stay in your search results.', action: 'Remove from saved leads', danger: true }))) return;
    if (await ui.attempt(() => api.post('/leads/remove', { businessIds: ids }), 'Removed from saved leads')) { setSel(new Set()); changed(); }
  };
  const doExport = (format) => exportLeads(ui, ids.length ? { format, scope: 'selected', ids, searchId } : { format, scope: scope === 'saved' ? 'saved' : 'custom', searchId, filters: params });
  const saveView = async () => {
    const name = await ui.prompt({ title: 'Save this view', label: 'View name', action: 'Save view', body: 'Saves the current filters, sort order and visible columns.' });
    if (name && await ui.attempt(() => api.post('/views', { scope: viewScope, name, config: { filters, sort: sort.map(({ by, dir }) => ({ by, dir })), cols } }), 'View saved')) loadViews();
  };
  // A view saved before sorting could combine columns holds one { by, dir } rather than a list.
  const applyView = (v) => { setFilters({ ...EMPTY, ...v.config.filters }); setQText(v.config.filters?.q || ''); const s = [v.config.sort].flat().filter((x) => x?.by); if (s.length) setSort(s.slice(0, MAX_SORT)); if (v.config.cols) setCols(v.config.cols); };
  // Clicking a header sorts by it; clicking another adds it as the next level, so two or three can be combined.
  // Clicking a sorted header flips its direction, and once more takes it out of the sort.
  const sortBy = (c) => c.sort && setSort((s) => {
    const first = TEXT_SORTS.includes(c.sort) ? 'asc' : 'desc';
    const picked = s.filter((x) => !x.auto);
    const i = picked.findIndex((x) => x.by === c.sort);
    if (i < 0) {
      // The order the table starts with gives way to the first pick; sorting it the other way is a pick too.
      const auto = s.find((x) => x.auto && x.by === c.sort);
      if (auto) return [{ by: c.sort, dir: auto.dir === 'desc' ? 'asc' : 'desc' }];
      return [...picked.slice(0, MAX_SORT - 1), { by: c.sort, dir: first }];
    }
    if (picked[i].dir === first) return picked.map((x, j) => (j === i ? { ...x, dir: first === 'asc' ? 'desc' : 'asc' } : x));
    const rest = picked.filter((_, j) => j !== i);
    return rest.length ? rest : defaultSort(scope);
  });

  const cell = (c, r) => {
    switch (c.id) {
      case 'name': return <><div className="cell-name truncate" title={r.name}>{r.name}{r.isNew && <span className="badge info" style={{ marginLeft: 6, height: 18 }}>New</span>}</div><div className="cell-sub truncate">{r.category || '—'}</div></>;
      case 'industry': return r.industry || <span className="muted">—</span>;
      case 'location': return <span title={r.address || ''}>{r.city || (r.foundNear ? <span className="muted">near {r.foundNear.split(',')[0]}</span> : '—')}{r.city && r.region && r.region !== r.city ? <span className="muted">, {r.region}</span> : ''}</span>;
      case 'rating': return r.rating != null ? <span className="nowrap"><Star size={12} style={{ verticalAlign: -1, color: '#b9770a', fill: '#b9770a' }} /> {r.rating.toFixed(1)}</span> : <span className="muted" title="Not provided by this data source">—</span>;
      case 'reviews': return r.reviewCount != null ? fmtNum(r.reviewCount) : <span className="muted" title="Not provided by this data source">—</span>;
      case 'website': return r.website ? <ExtLink href={r.website}>{r.websiteDomain}</ExtLink> : <span className="muted">None</span>;
      case 'condition': return <ConditionBadge id={r.siteCondition} running={r.analysisStatus === 'running'} />;
      case 'social': return <Socials social={r.social} />;
      case 'phone': return r.phone ? <span className="nowrap">{r.phone}</span> : <span className="muted">—</span>;
      case 'email': return r.email ? <span className="truncate" style={{ display: 'inline-block', maxWidth: 190, verticalAlign: 'bottom' }} title={r.email}>{r.email}</span> : <span className="muted">—</span>;
      case 'score': return <Score score={r.score} cls={r.scoreClass} />;
      case 'class': return <span title={r.headline || ''}><ClassBadge id={r.scoreClass} short /></span>;
      case 'status': return <StatusSelect value={r.lead?.status} onChange={(st) => setStatus([r.id], st)} />;
      case 'followUp': return r.lead?.followUpDate ? <span className={r.lead.followUpDate <= new Date().toISOString().slice(0, 10) ? 'badge warn' : ''}>{fmtDate(r.lead.followUpDate)}</span> : <span className="muted">—</span>;
      case 'dealValue': return r.lead?.dealValue != null ? fmtMoney(r.lead.dealValue, r.lead.currency) : <span className="muted">—</span>;
      case 'tags': return r.tags.length ? <span className="row wrap" style={{ gap: 4 }}>{r.tags.map((t) => <span className="chip" key={t} style={{ height: 20 }}>{t}</span>)}</span> : <span className="muted">—</span>;
      case 'analyzed': return r.analyzedAt ? <span className="nowrap">{fmtDate(r.analyzedAt)}</span> : <span className="muted">{r.hasWebsite ? 'Not yet' : 'No website'}</span>;
      case 'match': return r.qualified == null ? <span className="badge neutral">Pending</span> : r.qualified ? <span className="badge ok">Qualified</span> : <span className="muted small" title={r.rejectReason}>{r.rejectReason}</span>;
      default: return null;
    }
  };

  return (
    <div className="panel">
      <div className="toolbar">
        <div className="input-icon" style={{ width: 240 }}><Search /><input className="input sm" placeholder="Search name, city, domain, phone" value={qText} onChange={(e) => setQText(e.target.value)} /></div>
        {scope === 'results' && searchId && (
          <Seg value={quick.qualified ?? filters.qualified} onChange={(v) => { if (quick.qualified != null && v !== quick.qualified) onQuickClear?.(); set({ qualified: v }); }} options={[{ value: 'yes', label: 'Qualified' }, { value: '', label: 'All found' }, { value: 'no', label: 'Filtered out' }, { value: 'pending', label: 'Pending' }]} />
        )}
        {scope === 'saved' && <StatusSelect className="select sm" allowEmpty value={filters.statuses[0] || ''} onChange={(v) => set({ statuses: v ? [v] : [] })} />}

        <Pop wide trigger={({ toggle }) => <button className="btn sm" onClick={toggle}><Filter />Filters{activeFilters > 0 && <span className="badge ok" style={{ height: 18 }}>{activeFilters}</span>}</button>}>
          <div className="stack" style={{ padding: 6, width: 340 }}>
            <Field label="Opportunity"><div className="row wrap">{CLASSES.map((c) => <button key={c.id} className="chip pick" aria-pressed={filters.classes.includes(c.id)} onClick={() => set({ classes: toggleIn(filters.classes, c.id) })}>{c.short}</button>)}</div></Field>
            <Field label="Website condition"><div className="row wrap">{Object.entries(SITE_CONDITIONS).map(([id, label]) => <button key={id} className="chip pick" aria-pressed={filters.conditions.includes(id)} onClick={() => set({ conditions: toggleIn(filters.conditions, id) })}>{label}</button>)}</div></Field>
            <div className="grid c2">
              <Field label="Email"><Tri value={filters.email} yes="Has" no="None" onChange={(v) => set({ email: v })} /></Field>
              <Field label="Phone"><Tri value={filters.phone} yes="Has" no="None" onChange={(v) => set({ phone: v })} /></Field>
              <Field label="Social profiles"><Seg value={filters.social} onChange={(v) => set({ social: v })} options={[{ value: '', label: 'Any' }, { value: 'has', label: 'Has' }, { value: 'none', label: 'None' }]} /></Field>
              {scope !== 'saved' && <Field label="In saved leads"><Seg value={filters.saved} onChange={(v) => set({ saved: v })} options={[{ value: '', label: 'Any' }, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} /></Field>}
              <Field label="Contacted leads" help="Contacted means a contact is logged or the status is past New."><Seg value={filters.contacted} onChange={(v) => set({ contacted: v })} options={[{ value: '', label: 'Show' }, { value: 'no', label: 'Hide' }, { value: 'yes', label: 'Only' }]} /></Field>
            </div>
            <div className="grid c3">
              <Field label="Min score"><NumInput className="input sm" max={100} value={filters.minScore} onChange={(v) => set({ minScore: v })} /></Field>
              <Field label="Min rating"><NumInput className="input sm" max={5} step={0.1} value={filters.minRating} onChange={(v) => set({ minRating: v })} /></Field>
              <Field label="Min reviews"><NumInput className="input sm" value={filters.minReviews} onChange={(v) => set({ minReviews: v })} /></Field>
            </div>
            {tags.length > 0 && <Field label="Tags"><div className="row wrap">{tags.map((t) => <button key={t} className="chip pick" aria-pressed={filters.tags.includes(t)} onClick={() => set({ tags: toggleIn(filters.tags, t) })}>{t}</button>)}</div></Field>}
            {scope === 'results' && searchId && <label className="check"><input type="checkbox" checked={filters.isNew === 'yes'} onChange={(e) => set({ isNew: e.target.checked ? 'yes' : '' })} /><span>Only businesses first found by this search</span></label>}
            <div className="row between"><button className="linkbtn" onClick={() => { setFilters((f) => ({ ...EMPTY, qualified: f.qualified })); setQText(''); }}>Clear filters</button></div>
          </div>
        </Pop>

        <Pop trigger={({ toggle }) => <button className="btn sm" onClick={toggle}><Columns3 />Columns</button>}>
          <div className="pop-list">
            {COLS.filter((c) => !c.fixed && (c.id !== 'match' || (scope === 'results' && searchId))).map((c) => (
              <label key={c.id} className="pop-item"><input type="checkbox" checked={cols.includes(c.id)} onChange={() => setCols(toggleIn(cols, c.id))} style={{ accentColor: 'var(--accent)' }} />{c.label}</label>
            ))}
          </div>
          <div className="pop-sep" /><button className="pop-item" onClick={() => setCols(DEFAULT_COLS[viewScope])}>Reset to default columns</button>
        </Pop>

        <Pop trigger={({ toggle }) => <button className="btn sm" onClick={toggle}><LayoutList />Views{views.length > 0 && <span className="muted">{views.length}</span>}</button>}>
          {(close) => (
            <>
              <div className="pop-list">
                {!views.length && <div className="pop-empty">No saved views yet. A view keeps your filters, sort order and columns.</div>}
                {views.map((v) => (
                  <div key={v.id} className="row" style={{ gap: 2 }}>
                    <button className="pop-item grow" onClick={() => { applyView(v); close(); }}>{v.name}</button>
                    <button className="btn ghost icon sm" aria-label={`Delete view ${v.name}`} onClick={() => ui.attempt(() => api.del(`/views/${v.id}`), 'View deleted').then(loadViews)}><Trash2 /></button>
                  </div>
                ))}
              </div>
              <div className="pop-sep" /><button className="pop-item" onClick={() => { close(); saveView(); }}><BookmarkPlus />Save current view</button>
            </>
          )}
        </Pop>

        <div className="grow" />
        <span className="muted small num">{data ? `${fmtNum(data.total)} ${data.total === 1 ? 'business' : 'businesses'}` : ''}</span>
        <ExportMenu onExport={doExport} label={ids.length ? `Export ${ids.length} selected` : 'Export these'} disabled={!data?.total} />
      </div>

      {ids.length > 0 && (
        <div className="bulkbar">
          <span className="strong num">{ids.length} selected</span>
          {scope !== 'saved' && <button className="btn sm" onClick={saveLeads}><UserPlus />Save to leads</button>}
          {scope !== 'saved' && <button className="btn sm" onClick={notInterested}><ThumbsDown />Not interested</button>}
          <select className="status-select" style={{ height: 28, color: 'var(--ink)' }} value="" onChange={(e) => e.target.value && setStatus(ids, e.target.value)} aria-label="Set status for selected">
            <option value="">Set status…</option>{LEAD_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <button className="btn sm" onClick={addTag}><Tag />Add tag</button>
          {scope === 'saved' && <button className="btn sm" onClick={removeSaved}><Trash2 />Remove</button>}
          <div className="grow" />
          <button className="btn sm" onClick={() => setSel(new Set())}><X />Clear selection</button>
        </div>
      )}

      {error ? <div className="panel-body"><ErrorNote error={error} retry={load} /></div> : loading && !data ? <Loading /> : !rows.length ? (
        <Empty title={activeFilters || filters.q || Object.keys(quick).length ? 'Nothing matches these filters' : scope === 'saved' ? 'No saved leads yet' : filters.qualified === 'yes' ? 'No qualified leads yet' : 'No businesses here'}>
          {activeFilters || filters.q ? 'Loosen or clear the table filters to see more.' : scope === 'saved' ? 'Save businesses from a search to track them here.' : filters.qualified === 'yes' ? 'Switch to “All found” to see what was discovered and why each business was filtered out.' : ''}
        </Empty>
      ) : (
        <div className="table-wrap" style={{ opacity: loading ? 0.6 : 1 }}>
          <table className="t">
            <thead><tr>
              <th style={{ width: 34 }}><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={() => setSel((s) => { const n = new Set(s); rows.forEach((r) => (allOnPage ? n.delete(r.id) : n.add(r.id))); return n; })} /></th>
              {shown.map((c) => {
                const on = c.sort ? sort.find((s) => s.by === c.sort) : null;
                // Number columns picked together share a level (they are blended); other columns each take the next.
                const level = on ? levels.findIndex((lv) => lv.names.includes(c.sort)) : -1;
                const blended = on && levels[level].names.length > 1;
                const others = blended ? levels[level].names.filter((n) => n !== c.sort).map((n) => COLS.find((x) => x.sort === n)?.label || n) : [];
                const tip = !c.sort ? undefined
                  : blended ? `Blended with ${others.join(' and ')} into one ranking: a business high on ${others.length > 1 ? 'all of them' : 'both'} comes first. Click to reverse, click again to remove`
                  : on && !on.auto ? 'Click to reverse, click again to stop sorting by this column'
                  : 'Click to sort. Click another column as well to combine them';
                return (
                  <th key={c.id} className={`${c.sort ? 'sortable' : ''} ${c.num ? 'num' : ''}`} onClick={() => sortBy(c)} title={tip}
                    aria-sort={level === 0 ? (on.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                    {c.label}{on && c.id !== 'class' && <span className="sort">{on.dir === 'asc' ? <ArrowUp /> : <ArrowDown />}{blended ? <b className="sort-level">+</b> : levels.length > 1 && <b className="sort-level num">{level + 1}</b>}</span>}
                  </th>
                );
              })}
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={`click ${sel.has(r.id) ? 'sel' : ''} ${openId === r.id ? 'open' : ''}`} onClick={() => onOpen?.(r.id)}>
                  <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${r.name}`} checked={sel.has(r.id)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} /></td>
                  {shown.map((c) => <td key={c.id} className={c.num ? 'num' : ''}>{cell(c, r)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > 0 && (
        <div className="pager">
          <div className="row"><span>Rows per page</span><select className="select sm" style={{ width: 70 }} value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>{[25, 50, 100, 200].map((n) => <option key={n}>{n}</option>)}</select></div>
          <div className="row">
            <span className="num">{fmtNum((page - 1) * pageSize + 1)}–{fmtNum(Math.min(page * pageSize, data.total))} of {fmtNum(data.total)}</span>
            <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <button className="btn sm" disabled={page * pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ExportMenu({ onExport, label = 'Export', disabled, primary }) {
  return (
    <Pop right trigger={({ toggle }) => <button className={`btn sm ${primary ? 'primary' : ''}`} disabled={disabled} onClick={toggle}><Download />{label}</button>}>
      {(close) => [['csv', 'CSV (.csv)'], ['xlsx', 'Excel (.xlsx)'], ['json', 'JSON (.json)']].map(([f, l]) => <button key={f} className="pop-item" onClick={() => { close(); onExport(f); }}>{l}</button>)}
    </Pop>
  );
}
