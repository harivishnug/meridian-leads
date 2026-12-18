import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { LeadDrawer } from '../components/LeadDetail.jsx';
import { Empty, ErrorNote, Field, Loading, Modal, ScoreRing, StatusSelect, fmtDate, fmtMoney, useLoad, useUI } from '../ui.jsx';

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

  const [winning, setWinning] = useState(null); // the lead being marked as won, while its price is asked for

  // Moving a lead to Won asks what it sold for first; every other move saves straight away.
  const move = async (lead, status) => {
    if (!lead || lead.status === status) return;
    if (status === 'won') return setWinning(lead);
    if (await ui.attempt(() => api.patch(`/leads/${lead.leadId}`, { status }))) reload(true);
  };
  const win = async (price) => {
    const ok = await ui.attempt(() => api.patch(`/leads/${winning.leadId}`, { status: 'won', dealValue: price }), `${winning.name} marked as won`);
    if (ok) { setWinning(null); reload(true); }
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
  const open = data.columns.filter((c) => !['won', 'lost', 'not_interested'].includes(c.id)).reduce((n, c) => n + c.value, 0);

  return (
    <div className="page" style={{ maxWidth: 'none' }}>
      <div className="page-head">
        <div><h1>Pipeline</h1><p>Drag a lead to another column, or use the menu on its card, to change its status. {total > 0 && <>Open pipeline value: <b className="num">{fmtMoney(open, currency)}</b>.</>}</p></div>
        <Link className="btn" to="/leads">View as table</Link>
      </div>
      {!total ? <div className="panel"><Empty title="Your pipeline is empty" action={<Link className="btn primary" to="/search/new">Start a search</Link>}>Save leads from a search and they appear here under “New”.</Empty></div> : (
        <div className="board">
          {data.columns.map((col) => (
            <div key={col.id} className={`col ${over === col.id ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(col.id); }} onDragLeave={() => setOver((o) => (o === col.id ? null : o))} onDrop={() => drop(col.id)}>
              <div className="col-head"><div className="row between"><span className="strong">{col.label}</span><span className="muted num">{col.count}</span></div>{col.value > 0 && <div className="muted small num">{fmtMoney(col.value, currency)}</div>}</div>
              <div className="col-body">
                {col.leads.map((l) => (
                  <div key={l.leadId} className={`card ${drag?.leadId === l.leadId ? 'dragging' : ''}`} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(l.leadId)); e.dataTransfer.effectAllowed = 'move'; setDrag(l); }} onDragEnd={() => { setDrag(null); setOver(null); }} onClick={() => setOpenId(l.businessId)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setOpenId(l.businessId)}>
                    <div className="row" style={{ gap: 10 }}>
                      <ScoreRing score={l.score} cls={l.scoreClass} small />
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="strong truncate" title={l.name}>{l.name}</div>
                        <div className="muted small truncate">{[l.industry, l.city || l.foundNear?.split(',')[0]].filter(Boolean).join(', ')}</div>
                      </div>
                      <button type="button" className="btn ghost icon sm card-del" title="Delete lead" aria-label={`Delete ${l.name}`} onClick={(e) => { e.stopPropagation(); remove(l); }}><Trash2 /></button>
                    </div>
                    {l.dealValue != null && <div className="small num strong" style={{ marginTop: 6 }}>{fmtMoney(l.dealValue, l.currency || currency)}</div>}
                    <div style={{ marginTop: 6 }}><StatusSelect value={l.status} onChange={(status) => move(l, status)} /></div>
                    {l.followUpDate && <div className={`small row ${l.followUpDate <= today ? '' : 'muted'}`} style={{ marginTop: 5, gap: 5, color: l.followUpDate <= today ? 'var(--warn)' : undefined }}><CalendarClock size={13} />Follow up {fmtDate(l.followUpDate)}</div>}
                  </div>
                ))}
                {!col.leads.length && <div className="muted small" style={{ padding: '6px 4px' }}>Drop a lead here</div>}
              </div>
            </div>
          ))}
        </div>
      )}
      {winning && <WonDialog lead={winning} currency={winning.currency || currency} onCancel={() => setWinning(null)} onSave={win} />}
      <LeadDrawer businessId={openId} onClose={() => setOpenId(null)} onChanged={() => reload(true)} />
    </div>
  );
}

/** Asks what a deal sold for before the lead moves to Won. Cancelling leaves the lead where it was. */
function WonDialog({ lead, currency, onCancel, onSave }) {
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
    <Modal title={`Mark ${lead.name} as won`} onClose={onCancel}
      footer={<>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary" form="won-form" disabled={!valid || busy}>Mark as won</button>
      </>}>
      <form id="won-form" onSubmit={submit}>
        <Field label={`Price (${currency})`} help="What the deal sold for. It is saved as the lead's deal value.">
          <input type="number" min="0" step="any" className="input" autoFocus value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0" />
        </Field>
      </form>
    </Modal>
  );
}
