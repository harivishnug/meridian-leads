import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import LeadDetail from '../components/LeadDetail.jsx';

export default function LeadPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="btn ghost sm" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/leads'))}><ArrowLeft />Back</button>
        <span className="muted small"><Link to="/leads">Saved leads</Link> / Lead details</span>
      </div>
      <div className="panel" style={{ display: 'flex', flexDirection: 'column' }}><LeadDetail businessId={id} page /></div>
    </div>
  );
}
