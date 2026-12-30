import { CircleOff, Globe, Sparkles, TrendingUp, WifiOff } from 'lucide-react';
import { statusLabel } from '../../shared/constants.js';
import { timeAgo } from '../ui.jsx';

const ICON = { site_down: WifiOff, site_back: Globe, new_business: Sparkles, reviews_up: TrendingUp, website_changed: Globe, closed: CircleOff };
const TONE = { site_down: 'bad', site_back: 'ok', new_business: 'info', reviews_up: 'ok', website_changed: 'neutral', closed: 'warn' };

/** A list of recorded changes (see server/watch.js). Clicking one opens the business. */
export function ChangeList({ events, onOpen }) {
  return (
    <ul className="changes">
      {events.map((e) => {
        const Icon = ICON[e.type] || Globe;
        return (
          <li key={e.id}>
            <button onClick={() => onOpen(e.businessId)}>
              <span className={`badge ${TONE[e.type] || 'neutral'}`}><Icon size={12} />{e.label}</span>
              <span className="grow">
                <b><span className="truncate">{e.name}</span>{e.leadStatus && <span className="chip" style={{ marginLeft: 8, height: 20, flex: 'none' }} title={`In your leads, status: ${statusLabel(e.leadStatus)}`}>Your lead</span>}</b>
                <small className="truncate">{[e.detail, e.city || e.foundNear?.split(',')[0]].filter(Boolean).join(' · ')}</small>
              </span>
              <small className="nowrap">{timeAgo(e.at)}</small>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
