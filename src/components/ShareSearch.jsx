import { useState } from 'react';
import { Search, Share2 } from 'lucide-react';
import { api } from '../api.js';
import { ErrorNote, Loading, Modal, fmtDate, useLoad, useUI } from '../ui.jsx';

const nameOf = (u) => u.name || u.email.split('@')[0];
const initials = (u) => nameOf(u).split(/[\s._-]+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';

/** “Shared by …” tag for a search that arrived from another account. */
export const SharedBy = ({ search }) => (search.sharedBy
  ? <span className="badge info" title={`${search.sharedBy.email} sent you this search on ${fmtDate(search.sharedAt)}`}><Share2 size={12} />Shared by {nameOf(search.sharedBy)}</span>
  : null);

/** Pick other accounts and send them a copy of a search. */
export default function ShareSearch({ search, onClose, onShared }) {
  const ui = useUI();
  const { data, error, loading, reload } = useLoad(() => api.get('/users'), []);
  const [picked, setPicked] = useState([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const users = data?.users || [];
  const sentAt = new Map((search.sharedWith || []).map((p) => [p.id, p.at]));
  const needle = q.trim().toLowerCase();
  const shown = needle ? users.filter((u) => `${u.name || ''} ${u.email}`.toLowerCase().includes(needle)) : users;
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const send = async () => {
    setBusy(true);
    const chosen = users.filter((u) => picked.includes(u.id));
    const r = await ui.attempt(() => api.post(`/searches/${search.id}/share`, { userIds: picked }), `Sent to ${chosen.length === 1 ? nameOf(chosen[0]) : `${chosen.length} people`}`);
    setBusy(false);
    if (r) { onShared?.(r); onClose(); }
  };

  return (
    <Modal title="Share search" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!picked.length || busy} onClick={send}><Share2 />{busy ? 'Sending…' : picked.length > 1 ? `Share with ${picked.length} people` : 'Share'}</button>
      </>}>
      <div className="stack">
        <p>Send a copy of <b>{search.name}</b> to other people on this workspace. They get the results and the businesses it found in their own account; your saved leads, notes and tags stay private.</p>
        {error ? <ErrorNote error={error} retry={reload} /> : loading && !data ? <Loading /> : !users.length ? (
          <div className="notice info"><Share2 /><div>Nobody else has an account here yet. People appear in this list once they have signed in.</div></div>
        ) : (
          <>
            {users.length > 6 && <div className="input-icon"><Search /><input className="input" autoFocus placeholder="Find by name or email" value={q} onChange={(e) => setQ(e.target.value)} /></div>}
            <div className="people" role="group" aria-label="People to share with">
              {shown.map((u) => (
                <label key={u.id} className={`person ${picked.includes(u.id) ? 'on' : ''}`}>
                  <input type="checkbox" checked={picked.includes(u.id)} onChange={() => toggle(u.id)} />
                  <span className="avatar" aria-hidden="true">{initials(u)}</span>
                  <span className="grow who"><span className="strong truncate">{nameOf(u)}</span><span className="muted small truncate">{u.email}</span></span>
                  {sentAt.has(u.id) && <span className="muted small nowrap">Sent {fmtDate(sentAt.get(u.id))}</span>}
                </label>
              ))}
              {!shown.length && <p className="muted" style={{ padding: 12 }}>No one matches “{q}”.</p>}
            </div>
            <p className="muted small">It is a copy as the search stands now. If you run it again later, share it again to send the newer results.</p>
          </>
        )}
      </div>
    </Modal>
  );
}
