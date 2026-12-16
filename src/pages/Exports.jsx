import { useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { api } from '../api.js';
import { exportLeads } from '../components/LeadTable.jsx';
import { Empty, ErrorNote, Field, Loading, NumInput, Seg, Select, Tri, fmtDateTime, fmtNum, useLoad, useUI } from '../ui.jsx';
import { CLASSES, SITE_CONDITIONS } from '../../shared/constants.js';

const SCOPES = [
  ['saved', 'Saved leads', 'Everything in your CRM, with status, tags, deal value and follow-up date.'],
  ['search_qualified', 'Qualified leads of a search', 'Businesses that matched every filter of one search.'],
  ['search_high', 'High-potential leads of a search', 'Qualified leads scoring 75 or more.'],
  ['search_all', 'All results of a search', 'Every business the search discovered, including those filtered out.'],
  ['custom', 'Custom filtered results', 'Any businesses you have found, narrowed by the filters you choose here.'],
];
const toggleIn = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export default function Exports() {
  const ui = useUI();
  const history = useLoad(() => api.get('/exports'), []);
  const searches = useLoad(() => api.get('/searches'), []);
  const [scope, setScope] = useState('saved');
  const [format, setFormat] = useState('csv');
  const [searchId, setSearchId] = useState(null);
  const [f, setF] = useState({ classes: [], conditions: [], email: 'any', phone: 'any', minScore: null, saved: '' });
  const [busy, setBusy] = useState(false);
  const needsSearch = scope.startsWith('search_');
  const list = searches.data?.searches || [];

  const run = async (body) => { setBusy(true); await exportLeads(ui, body); setBusy(false); history.reload(true); };
  const submit = () => run({ format, scope, searchId: needsSearch || scope === 'custom' ? searchId : null, filters: scope === 'custom' ? { ...f, email: f.email === 'any' ? '' : f.email, phone: f.phone === 'any' ? '' : f.phone } : {} });

  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <div className="page-head"><div><h1>Export center</h1><p>Download leads as CSV, Excel or JSON. Every file carries the export date, the lead score and the filters of the search it came from. Missing values are left blank, never filled in.</p></div></div>
      <div className="stack loose">
        <div className="panel">
          <div className="panel-head"><h2>New export</h2></div>
          <div className="panel-body stack loose">
            <Field label="What to export">
              <div className="stack tight">
                {SCOPES.map(([id, label, hint]) => (
                  <label key={id} className="check"><input type="radio" name="scope" checked={scope === id} onChange={() => setScope(id)} style={{ accentColor: 'var(--accent)' }} /><span><span className="strong">{label}</span> <span className="muted">{hint}</span></span></label>
                ))}
              </div>
            </Field>
            {(needsSearch || scope === 'custom') && (
              <Field label={needsSearch ? 'Search' : 'Limit to one search (optional)'} style={{ maxWidth: 520 }}>
                <Select value={searchId} placeholder={list.length ? 'Choose a search' : 'No searches yet'} disabled={!list.length}
                  options={[...(scope === 'custom' ? [{ value: null, label: 'All businesses from every search' }] : []), ...list.map((s) => ({ value: s.id, label: s.name, hint: `${fmtNum(s.stats.qualified || 0)} qualified` }))]} onChange={setSearchId} />
              </Field>
            )}
            {scope === 'custom' && (
              <div className="stack">
                <Field label="Opportunity"><div className="row wrap">{CLASSES.map((c) => <button key={c.id} className="chip pick" aria-pressed={f.classes.includes(c.id)} onClick={() => setF({ ...f, classes: toggleIn(f.classes, c.id) })}>{c.label}</button>)}</div></Field>
                <Field label="Website condition"><div className="row wrap">{Object.entries(SITE_CONDITIONS).map(([id, label]) => <button key={id} className="chip pick" aria-pressed={f.conditions.includes(id)} onClick={() => setF({ ...f, conditions: toggleIn(f.conditions, id) })}>{label}</button>)}</div></Field>
                <div className="row wrap" style={{ gap: 20 }}>
                  <Field label="Email"><Tri value={f.email} yes="Has" no="None" onChange={(v) => setF({ ...f, email: v })} /></Field>
                  <Field label="Phone"><Tri value={f.phone} yes="Has" no="None" onChange={(v) => setF({ ...f, phone: v })} /></Field>
                  <Field label="In saved leads"><Seg value={f.saved} onChange={(v) => setF({ ...f, saved: v })} options={[{ value: '', label: 'Any' }, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} /></Field>
                  <Field label="Minimum score"><NumInput style={{ width: 110 }} max={100} value={f.minScore} onChange={(v) => setF({ ...f, minScore: v })} /></Field>
                </div>
              </div>
            )}
            <div className="row wrap" style={{ gap: 16 }}>
              <Field label="Format"><Seg value={format} onChange={setFormat} options={[{ value: 'csv', label: 'CSV' }, { value: 'xlsx', label: 'Excel' }, { value: 'json', label: 'JSON' }]} /></Field>
              <div style={{ alignSelf: 'flex-end' }}><button className="btn primary" disabled={busy || (needsSearch && !searchId)} onClick={submit}><Download />{busy ? 'Preparing file…' : 'Export'}</button></div>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head"><h2>Previous exports</h2></div>
          {history.error ? <div className="panel-body"><ErrorNote error={history.error} retry={history.reload} /></div> : history.loading && !history.data ? <Loading /> : !history.data.exports.length ? (
            <Empty title="No exports yet">Files you export are listed here so you can repeat the same export with current data.</Empty>
          ) : (
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Exported</th><th>What</th><th>Format</th><th className="num">Leads</th><th /></tr></thead>
              <tbody>{history.data.exports.map((e) => (
                <tr key={e.id}><td className="nowrap">{fmtDateTime(e.createdAt)}</td><td>{e.label}</td><td>{{ csv: 'CSV', xlsx: 'Excel', json: 'JSON' }[e.format]}</td><td className="num">{fmtNum(e.rowCount)}</td>
                  <td style={{ textAlign: 'right' }}><button className="btn sm" disabled={busy} onClick={() => run(e.params)}><RefreshCw />Export again</button></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      </div>
    </div>
  );
}
