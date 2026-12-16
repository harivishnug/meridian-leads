import { Link, useNavigate } from 'react-router-dom';
import { Copy, Pencil, Play, SlidersHorizontal, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Empty, ErrorNote, Loading, fmtDate, useLoad, useUI } from '../ui.jsx';
import { describeConfig } from '../../shared/constants.js';

export default function Presets() {
  const ui = useUI();
  const app = useApp();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useLoad(() => api.get('/presets'), []);
  const presets = data?.presets || [];
  const act = (fn, msg) => ui.attempt(fn, msg).then((ok) => { if (ok) reload(true); return ok; });
  const rename = async (p) => { const name = await ui.prompt({ title: 'Rename preset', label: 'Name', initial: p.name, action: 'Rename' }); if (name) act(() => api.put(`/presets/${p.id}`, { name }), 'Preset renamed'); };
  const remove = async (p) => { if (await ui.confirm({ title: `Delete “${p.name}”?`, body: 'Searches already run from this preset are not affected.', action: 'Delete preset', danger: true })) act(() => api.del(`/presets/${p.id}`), 'Preset deleted'); };
  const run = (p) => ui.attempt(() => api.post('/searches', { config: { ...p.config, name: p.name } })).then((r) => r && navigate(`/searches/${r.id}`));

  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <div className="page-head">
        <div><h1>Saved presets</h1><p>Filter combinations you saved from the search builder. Open one to adjust it, or run it straight away for fresh results.</p></div>
        <Link className="btn primary" to="/search/new"><SlidersHorizontal />Build a new search</Link>
      </div>
      {error ? <ErrorNote error={error} retry={reload} /> : loading && !data ? <Loading /> : !presets.length ? (
        <div className="panel"><Empty title="No presets yet" action={<Link className="btn" to="/search/new">Open the search builder</Link>}>In the search builder, choose “Save filter preset” to keep a set of filters for later.</Empty></div>
      ) : (
        <div className="stack">
          {presets.map((p) => {
            const conditions = describeConfig(p.config, { industryLabel: app.industryLabel });
            return (
              <div className="panel" key={p.id}>
                <div className="panel-head">
                  <div><h2>{p.name}</h2><span className="muted small">Updated {fmtDate(p.updatedAt)}, {conditions.length} conditions</span></div>
                  <div className="row wrap">
                    <button className="btn primary sm" onClick={() => run(p)}><Play />Run now</button>
                    <button className="btn sm" onClick={() => navigate('/search/new', { state: { config: p.config, preset: { id: p.id, name: p.name } } })}><SlidersHorizontal />Open in builder</button>
                    <button className="btn ghost icon sm" onClick={() => rename(p)} aria-label="Rename preset"><Pencil /></button>
                    <button className="btn ghost icon sm" onClick={() => act(() => api.post('/presets', { name: `${p.name} (copy)`, config: p.config }), 'Preset duplicated')} aria-label="Duplicate preset"><Copy /></button>
                    <button className="btn ghost icon sm" onClick={() => remove(p)} aria-label="Delete preset"><Trash2 /></button>
                  </div>
                </div>
                <div className="panel-body row wrap">{conditions.length ? conditions.map((c, i) => <span className="chip" key={i}><span className="muted">{c.group}</span>{c.text}</span>) : <span className="muted">This preset has no conditions.</span>}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
