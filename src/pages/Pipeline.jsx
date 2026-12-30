import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarClock, CircleHelp, Pencil, Search, Trash2, X } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { LeadDrawer } from '../components/LeadDetail.jsx';
import { Empty, ErrorNote, Field, Loading, Modal, Pop, ScoreRing, Spinner, StatusSelect, fmtDate, fmtMoney, useLoad, useUI } from '../ui.jsx';
import { highlight, indexLead, matchLead, needles, parseQuery } from '../../shared/leadSearch.js';
import { bothTimes, stayed } from '../../shared/leadTime.js';
import { statusLabel } from '../../shared/constants.js';

/** A text with the searched words marked. `max` trims a long text (a note) around its first match. */
function Marked({ text, words, max }) {
  if (!words.length) return text;
  return highlight(text, words, max).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text));
}

export default function Pipeline() {
  const ui = useUI();
  const app = useApp();
  const { data, error, loading, reload } = useLoad(() => api.get('/leads/pipeline'), []);
  const [drag, setDragState] = useState(null);
  const dragRef = useRef(null); // the ref is read on drop, so a fast drop never sees stale state
  const setDrag = (lead) => { dragRef.current = lead; setDragState(lead); };
  const [over, setOver] = useState(null);
  const [openId, setOpenId] = useState(null);
  const currency = app.settings.defaults.currency;
  const today = new Date().toISOString().slice(0, 10);

  // The lead whose amount is being asked for: `toStatus` when it is on its way to Quoted or Won, `editing` when
  // only the amount on its card is being changed.
  const [winning, setWinning] = useState(null);

  // ---------- search ----------
  // The board already holds every lead, so matching happens here as the user types (see shared/leadSearch.js).
  // Notes and contact entries are not part of the board: they are read once, the first time the search is used.
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') || '');
  const query = useDeferredValue(q);
  const inputRef = useRef(null);
  const [hist, setHist] = useState({ map: null, loading: false, error: null });
  const histAsked = useRef(false);
  const loadHistory = useCallback((ids) => {
    histAsked.current = true;
    if (!ids) setHist((h) => ({ ...h, loading: true, error: null }));
    return api.get('/leads/pipeline/history', ids ? { ids } : undefined).then(
      ({ history }) => setHist((h) => ({ map: { ...(ids ? h.map : null), ...history }, loading: false, error: null })),
      (err) => setHist((h) => (ids ? h : { ...h, loading: false, error: err })),
    );
  }, []);
  const needHistory = () => { if (!histAsked.current) loadHistory(); };
  useEffect(() => { if (q.trim()) needHistory(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [q]);
  // Keep the search in the address bar, so a reload or a shared link opens the same view.
  useEffect(() => {
    const t = setTimeout(() => { if ((params.get('q') || '') !== q.trim()) setParams(q.trim() ? { q: q.trim() } : {}, { replace: true }); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  // "/" jumps to the search box from anywhere on the page, unless something is being typed or a dialog is open.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || !inputRef.current) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('.scrim')) return;
      e.preventDefault();
      inputRef.current.focus();
      inputRef.current.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const leads = useMemo(() => (data ? data.columns.flatMap((c) => c.leads) : []), [data]);
  const index = useMemo(() => leads.map((l) => indexLead(l, { history: hist.map?.[l.leadId] || [], currency, today })), [leads, hist.map, currency, today]);
  const terms = useMemo(() => parseQuery(query), [query]);
  const words = useMemo(() => needles(terms), [terms]);
  const matches = useMemo(() => {
    if (!terms.length) return null; // not searching: every lead shows
    const found = new Map();
    for (const entry of index) { const m = matchLead(entry, terms); if (m) found.set(entry.lead.leadId, m); }
    return found;
  }, [index, terms]);
  const clear = () => { setQ(''); inputRef.current?.focus(); };
  // The board scrolls sideways, so matches can sit in a stage that is out of view: bring the first one in.
  const boardRef = useRef(null);
  const showStage = (id) => {
    const board = boardRef.current, el = board?.querySelector(`[data-stage="${id}"]`);
    if (el) board.scrollTo({ left: el.offsetLeft - board.offsetLeft, behavior: 'smooth' });
  };
  useEffect(() => {
    const board = boardRef.current;
    if (!board || !matches?.size) return;
    const box = board.getBoundingClientRect();
    const withMatches = [...board.querySelectorAll('.col:not(.none)')];
    const inView = (el) => { const r = el.getBoundingClientRect(); return r.left < box.right - 60 && r.right > box.left + 60; };
    if (withMatches.length && !withMatches.some(inView)) showStage(withMatches[0].dataset.stage);
  }, [matches]);
  // A change made in the lead panel (a new note, a logged contact) has to reach the search too.
  const leadChanged = () => {
    reload(true);
    if (hist.map && openId) loadHistory([openId]); else if (histAsked.current && !hist.loading) loadHistory();
  };

  // Moving a lead to Quoted or Won asks for the amount first, so the pipeline value is always filled in;
  // every other move saves straight away.
  const move = async (lead, status) => {
    if (!lead || lead.status === status) return;
    if (PRICED[status]) return setWinning({ ...lead, toStatus: status });
    if (await ui.attempt(() => api.patch(`/leads/${lead.leadId}`, { status }))) reload(true);
  };
  const win = async (price) => {
    const ok = winning.editing
      ? await ui.attempt(() => api.patch(`/leads/${winning.leadId}`, { dealValue: price }), 'Amount saved')
      : await ui.attempt(() => api.patch(`/leads/${winning.leadId}`, { status: winning.toStatus, dealValue: price }), `${winning.name} ${PRICED[winning.toStatus].done}`);
    if (ok) { setWinning(null); reload(true); }
  };
  // The amount on a card can be changed or taken off without moving the lead.
  const editAmount = (lead) => setWinning({ ...lead, editing: true });
  const removeAmount = async (lead) => {
    if (!(await ui.confirm({ title: `Remove the amount from ${lead.name}?`, body: `${fmtMoney(lead.dealValue, lead.currency || currency)} will no longer count towards the pipeline value. The lead stays in its stage.`, action: 'Remove amount', danger: true }))) return;
    if (await ui.attempt(() => api.patch(`/leads/${lead.leadId}`, { dealValue: null }), 'Amount removed')) reload(true);
  };
  const drop = (status) => {
    setOver(null);
    const lead = dragRef.current;
    setDrag(null);
    move(lead, status);
  };
  const remove = async (lead) => {
    if (!(await ui.confirm({ title: `Delete ${lead.name} from your pipeline?`, body: 'Its notes, status and contact history are deleted. The business stays in your search results.', action: 'Delete lead', danger: true }))) return;
    if (await ui.attempt(() => api.post('/leads/remove', { businessIds: [lead.businessId] }), 'Lead deleted')) reload(true);
  };
  if (error) return <div className="page"><ErrorNote error={error} retry={reload} /></div>;
  if (loading && !data) return <div className="page"><Loading /></div>;
  const total = data.columns.reduce((n, c) => n + c.count, 0);
  const searching = matches != null;
  const waiting = hist.loading && !hist.map; // notes and contact history are still on their way
  const open = data.columns.filter((c) => !['won', 'lost', 'not_interested'].includes(c.id)).reduce((n, c) => n + c.value, 0);

  return (
    <div className="page" style={{ maxWidth: 'none' }}>
      <div className="page-head">
        <div><h1>Pipeline</h1><p>Drag a lead to another column, or use the menu on its card, to change its status. {total > 0 && <>Open pipeline value: <b className="num">{fmtMoney(open, currency)}</b>.</>}</p></div>
        <Link className="btn" to="/leads">View as table</Link>
      </div>
      {!total ? <div className="panel"><Empty title="Your pipeline is empty" action={app.searchEnabled ? <Link className="btn primary" to="/search/new">Start a search</Link> : <Link className="btn primary" to="/shared">Open shared searches</Link>}>Save leads from a search and they appear here under “New”.</Empty></div> : (
        <>
        <div className="board-search" role="search">
          <div className="input-icon board-search-box">
            <Search />
            <input ref={inputRef} className="input" type="text" value={q} onChange={(e) => setQ(e.target.value)} onFocus={needHistory}
              onKeyDown={(e) => { if (e.key === 'Escape') { if (q) setQ(''); else e.currentTarget.blur(); } }}
              placeholder="Search any detail: name, phone, email, tag, note…" aria-label="Search your pipeline" aria-keyshortcuts="/" autoComplete="off" spellCheck={false} />
            {q ? <button type="button" className="icon-x" onClick={clear} title="Clear search (Esc)" aria-label="Clear search"><X /></button> : <kbd title="Press / to search">/</kbd>}
          </div>
          <div className="small grow board-search-found" role="status" aria-live="polite">
            {searching && <span><b className="num">{matches.size}</b> of <span className="num">{total}</span> {total === 1 ? 'lead matches' : 'leads match'}</span>}
            {searching && data.columns.map((col) => { const n = col.leads.filter((l) => matches.has(l.leadId)).length; return n > 0 && (
              <button type="button" key={col.id} className="chip pick" title={`Show ${col.label}`} onClick={() => showStage(col.id)}>{col.label}<b className="num">{n}</b></button>
            ); })}
            {searching && waiting && <span className="board-search-note"><Spinner label="Reading notes and contact history…" /></span>}
            {searching && hist.error && <span className="board-search-note">Notes and contact history could not be read, so they are not searched. <button type="button" className="linkbtn" onClick={() => loadHistory()}>Try again</button></span>}
          </div>
          <SearchTips leads={leads} columns={data.columns} onPick={(text) => { setQ((cur) => (cur.trim() ? `${cur.trim()} ${text}` : text)); inputRef.current?.focus(); }} />
        </div>
        {searching && !matches.size ? (
          <div className="panel">
            {waiting ? <Empty title="Still looking…">Nothing on the cards matches “{query.trim()}”. Notes and contact history are being read now.</Empty> : (
              <Empty title={`No leads match “${query.trim()}”`} action={<button type="button" className="btn" onClick={clear}><X />Clear search</button>}>
                Every word has to match something about the lead: its name, industry, address, phone, email, website, tags, stage, deal value, follow-up date, notes or contact history. Check the spelling or try fewer words.
              </Empty>
            )}
          </div>
        ) : (
        <div className="board" ref={boardRef}>
          {data.columns.map((col) => { const shown = searching ? col.leads.filter((l) => matches.has(l.leadId)) : col.leads; const value = searching ? shown.reduce((n, l) => n + (l.dealValue || 0), 0) : col.value; return (
            <div key={col.id} data-stage={col.id} className={`col ${over === col.id ? 'over' : ''} ${searching && !shown.length ? 'none' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(col.id); }} onDragLeave={() => setOver((o) => (o === col.id ? null : o))} onDrop={() => drop(col.id)}>
              <div className="col-head"><div className="row between"><span className="strong">{col.label}</span><span className="muted num" title={searching ? `${shown.length} of ${col.count} leads in this stage match` : undefined}>{searching ? `${shown.length} of ${col.count}` : col.count}</span></div>{value > 0 && <div className="muted small num">{fmtMoney(value, currency)}</div>}</div>
              <div className="col-body">
                {shown.map((l) => (
                  <div key={l.leadId} className={`card ${drag?.leadId === l.leadId ? 'dragging' : ''}`} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(l.leadId)); e.dataTransfer.effectAllowed = 'move'; setDrag(l); }} onDragEnd={() => { setDrag(null); setOver(null); }} onClick={() => setOpenId(l.businessId)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setOpenId(l.businessId)}>
                    <div className="row" style={{ gap: 10 }}>
                      <ScoreRing score={l.score} cls={l.scoreClass} small />
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="strong truncate" title={l.name}><Marked text={l.name} words={words} /></div>
                        <div className="muted small truncate"><Marked text={[l.industry, l.city || l.foundNear?.split(',')[0]].filter(Boolean).join(', ')} words={words} /></div>
                      </div>
                      <button type="button" className="btn ghost icon sm card-del" title="Delete lead" aria-label={`Delete ${l.name}`} onClick={(e) => { e.stopPropagation(); remove(l); }}><Trash2 /></button>
                    </div>
                    {l.dealValue != null ? (
                      <div className="card-amount row" onClick={(e) => e.stopPropagation()}>
                        <span className="small num strong">{fmtMoney(l.dealValue, l.currency || currency)}</span>
                        <button type="button" className="btn ghost icon sm" title="Edit amount" aria-label={`Edit the amount for ${l.name}`} onClick={() => editAmount(l)}><Pencil /></button>
                        <button type="button" className="btn ghost icon sm card-amount-del" title="Remove amount" aria-label={`Remove the amount from ${l.name}`} onClick={() => removeAmount(l)}><X /></button>
                      </div>
                    ) : PRICED[l.status] && (
                      <div className="card-amount row" onClick={(e) => e.stopPropagation()}>
                        <button type="button" className="btn ghost sm card-amount-add" onClick={() => editAmount(l)}>Add amount</button>
                      </div>
                    )}
                    <div style={{ marginTop: 6 }}><StatusSelect value={l.status} onChange={(status) => move(l, status)} /></div>
                    <StatusTime lead={l} />
                    {l.followUpDate && <div className={`small row ${l.followUpDate <= today ? '' : 'muted'}`} style={{ marginTop: 5, gap: 5, color: l.followUpDate <= today ? 'var(--warn)' : undefined }}><CalendarClock size={13} />Follow up {fmtDate(l.followUpDate)}</div>}
                    {/* What matched, when the card does not already show it: a line of a note, the email, a tag. */}
                    {searching && matches.get(l.leadId).hits.map((hit, i) => (
                      <div key={i} className="card-hit small"><span className="card-hit-label">{hit.label}</span><Marked text={hit.text} words={words} max={90} /></div>
                    ))}
                  </div>
                ))}
                {!shown.length && <div className="muted small" style={{ padding: '6px 4px' }}>{searching && col.count ? 'No matching leads' : 'Drop a lead here'}</div>}
              </div>
            </div>
          ); })}
        </div>
        )}
        </>
      )}
      {winning && <PriceDialog lead={winning} currency={winning.currency || currency} onCancel={() => setWinning(null)} onSave={win} />}
      <LeadDrawer businessId={openId} onClose={() => setOpenId(null)} onChanged={leadChanged} />
    </div>
  );
}

/**
 * When the lead entered its current stage: in Indian time, and in the lead's own time when its clock differs.
 * It changes with every status change. Clicking it opens the log of every stage the lead has been in.
 */
function StatusTime({ lead }) {
  const t = bothTimes(lead.statusAt, lead.timeZone);
  if (!t.ist) return null;
  return (
    <div className="card-time" onClick={(e) => e.stopPropagation()}>
      <Pop fixed wide trigger={({ open, toggle }) => (
        <button type="button" className="card-time-btn num" aria-expanded={open} aria-label={`Status of ${lead.name} changed ${t.ist} IST. Show every status change.`} title="Status last changed. Click to see every change." onClick={toggle}>
          <span className="card-time-at">{t.ist}<span className="zone">IST</span></span>
          {t.local && <span className="card-time-at">{t.local}<span className="zone">{t.zone}</span></span>}
        </button>
      )}>
        <StatusLog lead={lead} />
      </Pop>
    </div>
  );
}

/** Every stage a lead has been in, newest first, with the moment it entered each one and how long it stayed. */
function StatusLog({ lead }) {
  const log = lead.statusLog || [];
  const changes = log.length - 1;
  const zoned = bothTimes(lead.statusAt, lead.timeZone).local != null;
  return (
    <div className="status-log">
      <div className="status-log-head"><span className="strong truncate" title={lead.name}>{lead.name}</span><span className="muted small">{changes === 0 ? 'No status change yet' : changes === 1 ? '1 status change' : `${changes} status changes`}</span></div>
      <ol>
        {log.map((entry, i) => {
          const t = bothTimes(entry.at, lead.timeZone), next = log[i + 1];
          const spent = stayed(entry.at, next ? next.at : new Date().toISOString());
          return (
            <li key={`${entry.at}-${i}`} className={next ? '' : 'now'}>
              <span className="pin" />
              <div>
                <div className="row between" style={{ gap: 10 }}>
                  <span className="strong">{statusLabel(entry.status)}{i === 0 && <span className="muted small" style={{ fontWeight: 400 }}> · saved</span>}</span>
                  {spent && <span className="muted small">{next ? `for ${spent}` : `${spent} so far`}</span>}
                </div>
                <div className="small num">{t.ist}<span className="zone">IST</span></div>
                {t.local && <div className="small num muted">{t.local}<span className="zone">{t.zone}</span></div>}
              </div>
            </li>
          );
        }).reverse()}
      </ol>
      <div className="status-log-foot">{zoned ? `Lead’s time zone: ${lead.timeZone.replace(/_/g, ' ')}` : lead.timeZone ? 'The lead’s clock reads the same as Indian time.' : 'The lead’s time zone is not known, so only Indian time is shown.'}</div>
    </div>
  );
}

/** What the search understands, shown with examples taken from the leads on the board. Picking one adds it to the search. */
function SearchTips({ leads, columns, onPick }) {
  const quote = (v) => (/\s/.test(v) ? `"${v}"` : v);
  const tag = leads.flatMap((l) => l.tags || [])[0];
  const city = leads.find((l) => l.city)?.city;
  const stage = columns.find((c) => c.count > 0 && c.id !== 'new') || columns.find((c) => c.count > 0);
  const tips = [
    stage && [`stage:${quote(stage.label.toLowerCase())}`, 'Leads in one stage'],
    city && [`city:${quote(city.toLowerCase())}`, 'Look in one detail only (also name:, phone:, email:, note:, site:)'],
    tag && [`tag:${quote(tag.toLowerCase())}`, 'Leads with a tag'],
    ['has:email', 'Leads that have something (phone, website, note, tag, value, followup)'],
    ['no:phone', 'Leads that are missing it'],
    ['overdue', 'Follow-up date has passed (also today, tomorrow, upcoming)'],
    ['value>1000', 'Quoted amount or won price (also score>=75, rating<4)'],
  ].filter(Boolean);
  return (
    <Pop right wide trigger={({ toggle }) => <button type="button" className="btn sm ghost" onClick={toggle}><CircleHelp />Search tips</button>}>
      {(close) => (
        <div className="tips">
          <p className="small">Type any words: each one must match some detail of the lead, in any order. Capitals, accents and the way a phone number is spaced do not matter.</p>
          <p className="small">Use <code>"quotes"</code> for an exact phrase and <code>-word</code> to leave leads out.</p>
          <div className="pop-sep" />
          {tips.map(([text, what]) => (
            <button type="button" key={text} className="pop-item" onClick={() => { onPick(text); close(); }}><code>{text}</code><span className="muted small grow">{what}</span></button>
          ))}
        </div>
      )}
    </Pop>
  );
}

// The stages a lead cannot enter without an amount, and the words the dialog uses for each.
const PRICED = {
  proposal: { title: (name) => `Quote for ${name}`, field: 'Quoted amount', help: 'What you quoted. It is saved as the lead’s deal value and counts towards the open pipeline value.', action: 'Mark as quoted', done: 'marked as quoted' },
  won: { title: (name) => `Mark ${name} as won`, field: 'Price', help: 'What the deal sold for. It is saved as the lead’s deal value.', action: 'Mark as won', done: 'marked as won' },
};

/**
 * Asks for the amount before a lead moves to Quoted or Won, or changes the amount already on a card.
 * Cancelling leaves the lead as it was.
 */
function PriceDialog({ lead, currency, onCancel, onSave }) {
  const words = lead.editing
    ? { title: (name) => `Amount for ${name}`, field: PRICED[lead.status]?.field || 'Amount', help: 'Saved as the lead’s deal value. It counts towards the pipeline value of its stage.', action: 'Save amount' }
    : PRICED[lead.toStatus];
  const [price, setPrice] = useState(lead.dealValue ?? '');
  const [busy, setBusy] = useState(false);
  const valid = price !== '' && Number.isFinite(Number(price)) && Number(price) >= 0;
  const submit = async (e) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    await onSave(Number(price));
    setBusy(false);
  };
  return (
    <Modal title={words.title(lead.name)} onClose={onCancel}
      footer={<>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary" form="price-form" disabled={!valid || busy}>{words.action}</button>
      </>}>
      <form id="price-form" onSubmit={submit}>
        <Field label={`${words.field} (${currency})`} help={words.help}>
          <input type="number" min="0" step="any" className="input" autoFocus value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0" />
        </Field>
      </form>
    </Modal>
  );
}
