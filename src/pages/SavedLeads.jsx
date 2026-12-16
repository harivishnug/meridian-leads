import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { KanbanSquare, X } from 'lucide-react';
import LeadTable from '../components/LeadTable.jsx';
import { LeadDrawer } from '../components/LeadDetail.jsx';

export default function SavedLeads() {
  const [openId, setOpenId] = useState(null);
  const [bump, setBump] = useState(0);
  const [params, setParams] = useSearchParams();
  const due = params.get('followUp') === 'due';
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Saved leads</h1><p>Businesses you chose to pursue. Status, tags, notes and deal value live here; each business can only be saved once.</p></div>
        <Link className="btn" to="/pipeline"><KanbanSquare />Open pipeline board</Link>
      </div>
      {due && <div className="notice info" style={{ marginBottom: 12 }}><div className="grow">Showing leads with a follow-up date of today or earlier.</div><button className="btn sm" onClick={() => setParams({})}><X />Show all saved leads</button></div>}
      <LeadTable scope="saved" quick={due ? { followUp: 'due' } : undefined} onOpen={setOpenId} openId={openId} reloadKey={bump} />
      <LeadDrawer businessId={openId} onClose={() => setOpenId(null)} onChanged={() => setBump((b) => b + 1)} />
    </div>
  );
}
