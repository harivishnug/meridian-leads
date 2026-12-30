import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { api } from '../api.js';
import { Empty, ErrorNote, Loading, fmtDate, fmtDateTime, fmtNum, useLoad } from '../ui.jsx';

const nameOf = (u) => u.name || u.email.split('@')[0];
const initials = (u) => nameOf(u).split(/[\s._-]+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
const Person = ({ who }) => (
  <span className="shared-who">
    <span className="avatar" aria-hidden="true">{initials(who)}</span>
    <span className="who"><span className="strong truncate">{nameOf(who)}</span><span className="muted small truncate">{who.email}</span></span>
  </span>
);

/** Searches other accounts sent to this one, each with who sent it, and the searches this account sent out. */
export default function Shared() {
  const { data, error, loading, reload } = useLoad(() => api.get('/searches'), []);
  const searches = data?.searches || [];
  const received = searches.filter((s) => s.sharedBy).sort((a, b) => ((a.sharedAt || '') < (b.sharedAt || '') ? 1 : -1));
  const sent = searches.filter((s) => s.sharedWith?.length);

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Shared</h1><p>Searches other people sent you, with who sent each one. Open one to see the businesses it found. Each is your own copy, so saving leads from it changes nothing for the sender.</p></div>
      </div>
      {error ? <ErrorNote error={error} retry={reload} /> : loading && !data ? <Loading /> : (
        <div className="stack loose">
          <div className="panel">
            <div className="panel-head"><h2>Shared with you</h2>{received.length > 0 && <span className="muted small num">{fmtNum(received.length)} {received.length === 1 ? 'search' : 'searches'}</span>}</div>
            {!received.length ? <Empty title="Nothing has been shared with you yet">When someone sends you a search, it appears here with their name and the date.</Empty> : (
              <div className="table-wrap"><table className="t">
                <thead><tr><th>Search</th><th>Shared by</th><th>Received</th><th className="num">Discovered</th><th className="num">Qualified</th><th className="num">High potential</th><th /></tr></thead>
                <tbody>{received.map((s) => (
                  <tr key={s.id}>
                    <td><Link to={`/searches/${s.id}`} className="strong">{s.name}</Link><div className="cell-sub">{s.providerName}</div></td>
                    <td><Person who={s.sharedBy} /></td>
                    <td className="nowrap">{fmtDateTime(s.sharedAt)}</td>
                    <td className="num">{fmtNum(s.stats.discovered)}</td><td className="num">{fmtNum(s.stats.qualified || 0)}</td><td className="num">{fmtNum(s.stats.highPotential || 0)}</td>
                    <td style={{ textAlign: 'right' }}><Link className="btn sm" to={`/searches/${s.id}`}>Open<ArrowRight /></Link></td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </div>

          {sent.length > 0 && (
            <div className="panel">
              <div className="panel-head"><h2>Shared by you</h2><span className="muted small num">{fmtNum(sent.length)} {sent.length === 1 ? 'search' : 'searches'}</span></div>
              <div className="table-wrap"><table className="t">
                <thead><tr><th>Search</th><th>Sent to</th><th className="num">Discovered</th><th className="num">Qualified</th><th /></tr></thead>
                <tbody>{sent.map((s) => (
                  <tr key={s.id}>
                    <td><Link to={`/searches/${s.id}`} className="strong">{s.name}</Link><div className="cell-sub">{s.providerName}</div></td>
                    <td><div className="shared-to">{s.sharedWith.map((p) => <span key={p.id} title={p.email}>{nameOf(p)}<span className="muted small"> · {fmtDate(p.at)}</span></span>)}</div></td>
                    <td className="num">{fmtNum(s.stats.discovered)}</td><td className="num">{fmtNum(s.stats.qualified || 0)}</td>
                    <td style={{ textAlign: 'right' }}><Link className="btn sm" to={`/searches/${s.id}`}>Open<ArrowRight /></Link></td>
                  </tr>
                ))}</tbody>
              </table></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
