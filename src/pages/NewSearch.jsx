import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Building2, ChevronRight, CircleAlert, Factory, Gauge, Globe, Info, Layers, MapPin, MessageSquare, Phone, Play, Plus, RotateCcw, Save, Search, Share2, Star, X } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Field, NumInput, Range, Seg, Select, Spinner, Switch, TagInput, Tri, fmtNum, useUI } from '../ui.jsx';
import { PLATFORMS, SHORTCUTS, WEBSITE_CONDITIONS, defaultSearchConfig, describeConfig, normalizeConfig } from '../../shared/constants.js';

const DRAFT_KEY = 'meridian.searchDraft';
const readDraft = () => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch { return null; } };
const writeDraft = (c) => { try { if (c) localStorage.setItem(DRAFT_KEY, JSON.stringify(c)); else localStorage.removeItem(DRAFT_KEY); } catch { /* storage unavailable */ } };

const GROUPS = ['Where', 'Industry', 'Website', 'Social', 'Reviews', 'Business', 'Contact', 'Extra data', 'Score', 'Scope'];

function Section({ id, icon: Icon, title, hint, count, open, onToggle, children }) {
  return (
    <section className={`section ${open ? 'open' : ''}`}>
      <button type="button" className="section-head" onClick={() => onToggle(id)} aria-expanded={open}>
        <span className="ico"><Icon /></span>
        <span><h2>{title}</h2>{!open && <span className="sum">{hint}</span>}</span>
        {count > 0 && <span className="badge ok n">{count} active</span>}
        <ChevronRight className="chev" style={count > 0 ? {} : { marginLeft: 'auto' }} />
      </button>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

const Row = ({ label, note, children }) => (
  <div className="frow"><div className="lab">{label}{note && <small>{note}</small>}</div><div>{children}</div></div>
);

export default function NewSearch() {
  const app = useApp();
  const ui = useUI();
  const navigate = useNavigate();
  const location = useLocation();
  const incoming = location.state?.config;
  const [config, setConfig] = useState(() => {
    if (incoming) return normalizeConfig(incoming);
    const draft = readDraft();
    if (draft) return normalizeConfig(draft);
    const c = defaultSearchConfig();
    c.geo.radiusKm = app.settings.defaults.radiusKm; c.geo.unit = app.settings.defaults.unit; c.options.maxResults = app.settings.defaults.maxResults;
    return c;
  });
  const [presetRef, setPresetRef] = useState(location.state?.preset || null);
  const [open, setOpen] = useState({ location: true, industry: true });
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [preview, setPreview] = useState({ loading: false, data: null, error: null });
  const [estimate, setEstimate] = useState({ loading: false, data: null, error: null });
  const [running, setRunning] = useState(false);
  const [indQuery, setIndQuery] = useState('');
  const [postal, setPostal] = useState('');
  const [custom, setCustom] = useState('');
  const [locating, setLocating] = useState(null);

  const update = useCallback((fn) => setConfig((c) => { const next = structuredClone(c); fn(next); return next; }), []);
  const toggle = (id) => setOpen((o) => ({ ...o, [id]: !o[id] }));

  useEffect(() => { api.get('/geo/countries').then((r) => setCountries(r.countries)).catch((e) => ui.toast(e.message, 'error')); }, [ui]);
  useEffect(() => {
    if (!config.geo.country) { setStates([]); return; }
    api.get('/geo/states', { country: config.geo.country }).then((r) => setStates(r.states)).catch(() => setStates([]));
  }, [config.geo.country]);
  useEffect(() => { writeDraft(config); }, [config]);

  // ---- data source in effect ----
  const searchProviders = app.providers.filter((p) => p.kind === 'search');
  const provider = config.provider === 'auto' ? searchProviders.find((p) => p.ready) : searchProviders.find((p) => p.id === config.provider);
  // Extra data sources: Google ratings (when the main source has none), web lookup of Instagram, open-data handles.
  const baseCaps = provider?.capabilities || { ratings: true, status: true };
  const ratingsSource = baseCaps.ratings ? null : app.providers.find((x) => x.can?.ratings && x.ready && x.id !== provider?.id) || null;
  const lookupSource = ['tavily', 'serper', 'serpapi'].map((id) => app.providers.find((x) => x.id === id)).find((x) => x?.ready && x.can?.webLookup) || null;
  const handlesSource = app.providers.find((x) => x.id === 'fsq_open' && x.enabled) || null;
  const reviewSource = app.providers.find((x) => x.can?.reviews && x.ready) || null;
  const ratingsLate = Boolean(ratingsSource) && config.enrich.ratings !== 'off';
  const caps = { ...baseCaps, ratings: baseCaps.ratings ? true : ratingsLate ? 'late' : false };
  const noRatings = caps.ratings === false;

  const conditions = useMemo(() => describeConfig(config, { industryLabel: app.industryLabel, caps }), [config, app.industryLabel, caps]);
  const countOf = (...groups) => conditions.filter((c) => groups.includes(c.group) && !c.ignored).length;
  const ready = Boolean(config.geo.country && (config.geo.areas.length || config.geo.wholeCountry) && (config.industries.length || config.keywords.custom.length));
  const missing = !config.geo.country ? 'Choose a country to begin.' : !(config.geo.areas.length || config.geo.wholeCountry) ? 'Add a region, city, postal code or custom area.' : !(config.industries.length || config.keywords.custom.length) ? 'Choose an industry or add a search phrase.' : null;

  // ---- live plan preview (debounced) ----
  const planKey = JSON.stringify([config.provider, config.geo, config.industries, config.keywords.custom, config.options, config.website, config.contact.form, config.reviews, config.business.status, config.enrich]);
  const seq = useRef(0);
  useEffect(() => {
    setEstimate({ loading: false, data: null, error: null });
    if (!ready || !provider) { setPreview({ loading: false, data: null, error: null }); return undefined; }
    const id = ++seq.current;
    setPreview((p) => ({ ...p, loading: true }));
    const t = setTimeout(() => {
      api.post('/searches/preview', { config }).then(
        (data) => id === seq.current && setPreview({ loading: false, data, error: null }),
        (error) => id === seq.current && setPreview({ loading: false, data: null, error }),
      );
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, ready, provider?.id]);

  const runEstimate = async () => {
    setEstimate({ loading: true, data: null, error: null });
    try { setEstimate({ loading: false, data: await api.post('/searches/estimate', { config }), error: null }); } catch (error) { setEstimate({ loading: false, data: null, error }); }
  };
  const run = async () => {
    setRunning(true);
    try { const { id } = await api.post('/searches', { config }); writeDraft(null); navigate(`/searches/${id}`); } catch (err) { ui.toast(err.message, 'error'); setRunning(false); }
  };
  const clearAll = async () => {
    if (conditions.length && !(await ui.confirm({ title: 'Clear all filters?', body: 'This resets every section of the search builder.', action: 'Clear all filters' }))) return;
    const c = defaultSearchConfig();
    c.geo.radiusKm = app.settings.defaults.radiusKm; c.geo.unit = app.settings.defaults.unit; c.options.maxResults = app.settings.defaults.maxResults;
    setConfig(c); setPresetRef(null); setOpen({ location: true, industry: true });
  };
  const savePreset = async () => {
    const name = await ui.prompt({ title: 'Save filter preset', label: 'Preset name', initial: presetRef?.name || config.name || '', action: 'Save preset', body: presetRef ? 'Keep the same name to update the existing preset, or change it to save a new one.' : 'Saves every filter in this builder so you can load or re-run it later.' });
    if (!name) return;
    const ok = await ui.attempt(async () => {
      if (presetRef && name === presetRef.name) await api.put(`/presets/${presetRef.id}`, { name, config });
      else { const r = await api.post('/presets', { name, config }); setPresetRef({ id: r.id, name }); }
    }, 'Preset saved');
    return ok;
  };

  // ---- location helpers ----
  const geo = config.geo;
  const unit = geo.unit;
  const radiusShown = unit === 'mi' ? Math.round(geo.radiusKm / 1.609) : Math.round(geo.radiusKm);
  const areaKey = (a) => (a.kind === 'city' ? `city:${a.name}|${a.stateCode}` : a.kind === 'state' ? `state:${a.code}` : a.kind === 'postal' ? `postal:${a.code}` : `custom:${a.query}`);
  const addArea = (area) => update((c) => { if (!c.geo.areas.some((a) => areaKey(a) === areaKey(area))) c.geo.areas.push(area); c.geo.wholeCountry = false; });
  const removeArea = (key) => update((c) => { c.geo.areas = c.geo.areas.filter((a) => areaKey(a) !== key); });
  const regionFilter = geo.regionFilter || [];
  const searchCities = useCallback((q) => api.get('/geo/cities', { country: geo.country, states: regionFilter, q }).then((r) => r.cities.map((c) => ({ value: `city:${c.name}|${c.stateCode}`, key: `${c.name}|${c.stateCode}|${c.lat}`, label: c.name, hint: c.stateName, city: c }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [geo.country, regionFilter.join(',')]);
  const locate = async (kind) => {
    const value = (kind === 'postal' ? postal : custom).trim();
    if (!value) return;
    if (kind === 'custom' && /^\s*-?\d{1,2}(\.\d+)?\s*,\s*-?\d{1,3}(\.\d+)?\s*$/.test(value)) { addArea({ kind: 'custom', query: value, label: `Coordinates ${value}` }); setCustom(''); return; }
    setLocating(kind);
    try {
      const { place } = await api.get('/geo/locate', kind === 'postal' ? { postal: value, country: geo.country } : { q: value, country: geo.country });
      if (kind === 'postal') { addArea({ kind: 'postal', code: value.toUpperCase(), label: `${value.toUpperCase()} (${place.name})` }); setPostal(''); }
      else { addArea({ kind: 'custom', query: value, label: place.label.split(',').slice(0, 2).join(','), lat: place.lat, lng: place.lng }); setCustom(''); }
    } catch (err) { ui.toast(err.message, 'error'); } finally { setLocating(null); }
  };

  // ---- industry helpers ----
  const selectedInd = new Map(config.industries.map((i) => [i.id, i]));
  const toggleIndustry = (id) => update((c) => { c.industries = c.industries.some((i) => i.id === id) ? c.industries.filter((i) => i.id !== id) : [...c.industries, { id, subs: [] }]; });
  const toggleSub = (id, subId, total) => update((c) => {
    const ind = c.industries.find((i) => i.id === id);
    ind.subs = ind.subs.includes(subId) ? ind.subs.filter((s) => s !== subId) : [...ind.subs, subId];
    if (ind.subs.length === total) ind.subs = [];
  });
  // Picking a subcategory straight from the search box: adds its industry with only that subcategory.
  const pickSub = (id, subId, total) => update((c) => {
    const ind = c.industries.find((i) => i.id === id);
    if (!ind) { c.industries = [...c.industries, { id, subs: [subId] }]; return; }
    ind.subs = ind.subs.includes(subId) ? ind.subs.filter((s) => s !== subId) : [...ind.subs, subId];
    if (ind.subs.length === total) ind.subs = [];
    else if (!ind.subs.length) c.industries = c.industries.filter((i) => i.id !== id);
  });
  const indNeedle = indQuery.trim().toLowerCase();
  const subHit = (s) => s.label.toLowerCase().includes(indNeedle) || (s.phrase || '').toLowerCase().includes(indNeedle);
  const visibleInd = app.taxonomy.filter((c) => !indNeedle || c.label.toLowerCase().includes(indNeedle) || c.subs.some(subHit));
  const matchingSubs = indNeedle.length >= 2 ? app.taxonomy.flatMap((c) => c.subs.filter(subHit).map((sub) => ({ sub, c }))).slice(0, 24) : [];

  const w = config.website, s = config.social, r = config.reviews, b = config.business;
  const siteOff = w.presence === 'none';
  const platformState = (id) => (s.has.includes(id) ? 'yes' : s.missing.includes(id) ? 'no' : 'any');
  const setPlatform = (id, v) => update((c) => {
    c.social.has = c.social.has.filter((x) => x !== id); c.social.missing = c.social.missing.filter((x) => x !== id);
    if (v === 'yes') c.social.has.push(id); if (v === 'no') c.social.missing.push(id);
  });
  const grouped = GROUPS.map((g) => [g, conditions.filter((c) => c.group === g)]).filter(([, list]) => list.length);
  const p = preview.data;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>New search</h1>
          <p>Set every condition first. Only businesses that can still match are enriched and analyzed, so a narrow search is faster and cheaper than a broad one.</p>
        </div>
      </div>

      {!searchProviders.some((x) => x.ready) && (
        <div className="notice warn" style={{ marginBottom: 14 }}><CircleAlert /><div>No data source is switched on. <Link to="/sources">Set up a data source</Link> before running a search.</div></div>
      )}

      <div className="builder">
        <div>
          <div className="panel" style={{ marginBottom: 10 }}>
            <div className="panel-body" style={{ padding: '10px 14px' }}>
              <div className="row wrap">
                <span className="label" style={{ marginRight: 4 }}>Common plays</span>
                {SHORTCUTS.map((sc) => {
                  const off = sc.needs === 'ratings' && noRatings;
                  return <button key={sc.id} type="button" className="chip pick" disabled={off} style={off ? { opacity: 0.45, cursor: 'not-allowed' } : {}} title={off ? `${provider?.name} has no rating data` : 'Adds this combination of filters'} onClick={() => { update(sc.apply); setOpen((o) => ({ ...o, website: true, reviews: true, social: true })); }}><Plus />{sc.label}</button>;
                })}
              </div>
            </div>
          </div>

          <Section id="location" icon={MapPin} title="Location" hint="Country, regions, cities, postal codes, radius" count={countOf('Where')} open={open.location} onToggle={toggle}>
            <div className="grid c2">
              <Field label="Country">
                <Select value={geo.country} placeholder="Choose a country" options={countries.map((c) => ({ value: c.code, label: `${c.flag} ${c.name}`, name: c.name }))}
                  onChange={(code, o) => update((c) => { c.geo = { ...defaultSearchConfig().geo, radiusKm: c.geo.radiusKm, unit: c.geo.unit, country: code, countryName: o.name }; })} />
              </Field>
              <Field label="States, provinces or regions" help={geo.country ? 'Narrows the city list. A whole region can also be a search area.' : 'Choose a country first.'}>
                <Select multiple disabled={!geo.country} values={regionFilter} placeholder={states.length ? 'All regions' : 'No regions listed'} options={states.map((st) => ({ value: st.code, label: st.name }))}
                  onChange={(vals) => update((c) => { c.geo.regionFilter = vals; })} />
              </Field>
            </div>
            {regionFilter.length > 0 && (
              <div className="row wrap">
                {regionFilter.map((code) => {
                  const st = states.find((x) => x.code === code); if (!st) return null;
                  const added = geo.areas.some((a) => areaKey(a) === `state:${code}`);
                  return <button key={code} type="button" className="chip pick" aria-pressed={added} onClick={() => (added ? removeArea(`state:${code}`) : addArea({ kind: 'state', code, name: st.name, label: st.name, lat: st.lat, lng: st.lng }))}>{added ? <X /> : <Plus />}Search all of {st.name}</button>;
                })}
              </div>
            )}
            <div className="grid c3">
              <Field label="Cities" help="Search and pick as many as you need.">
                <Select multiple disabled={!geo.country} placeholder="Add cities" onSearch={geo.country ? searchCities : undefined} values={geo.areas.filter((a) => a.kind === 'city').map(areaKey)} emptyText="No city by that name"
                  renderValue={() => { const n = geo.areas.filter((a) => a.kind === 'city').length; return n ? `${n} ${n === 1 ? 'city' : 'cities'} selected` : 'Add cities'; }}
                  onChange={(vals, o) => (vals.includes(o.value) ? addArea({ kind: 'city', name: o.city.name, stateCode: o.city.stateCode, stateName: o.city.stateName, lat: o.city.lat, lng: o.city.lng, label: `${o.city.name}, ${o.city.stateName}` }) : removeArea(o.value))} />
              </Field>
              <Field label="Postal or ZIP code">
                <form className="row" onSubmit={(e) => { e.preventDefault(); locate('postal'); }}>
                  <input className="input" disabled={!geo.country} placeholder="e.g. 78701" value={postal} onChange={(e) => setPostal(e.target.value)} />
                  <button className="btn" disabled={!geo.country || !postal.trim() || locating === 'postal'}>{locating === 'postal' ? 'Locating…' : 'Add'}</button>
                </form>
              </Field>
              <Field label="Custom area" help="A neighbourhood, district, landmark, or latitude,longitude.">
                <form className="row" onSubmit={(e) => { e.preventDefault(); locate('custom'); }}>
                  <input className="input" disabled={!geo.country} placeholder="e.g. Shoreditch" value={custom} onChange={(e) => setCustom(e.target.value)} />
                  <button className="btn" disabled={!geo.country || !custom.trim() || locating === 'custom'}>{locating === 'custom' ? 'Locating…' : 'Add'}</button>
                </form>
              </Field>
            </div>
            {geo.areas.length > 0 ? (
              <div className="field"><span className="label">Search areas ({geo.areas.length})</span>
                <div className="row wrap">{geo.areas.map((a) => <span className="chip" key={areaKey(a)}><MapPin />{a.label}{a.kind === 'state' ? ' (whole region)' : ''}<button type="button" aria-label={`Remove ${a.label}`} onClick={() => removeArea(areaKey(a))}><X /></button></span>)}</div>
              </div>
            ) : geo.country && (
              <Switch checked={geo.wholeCountry} onChange={(v) => update((c) => { c.geo.wholeCountry = v; })}>Search all of {geo.countryName} <span className="muted">(no specific area; best for small countries or niche trades)</span></Switch>
            )}
            <Row label="Search radius" note="Around each city, postal code and custom area">
              <div className="row">
                <div className="grow"><Range min={1} max={unit === 'mi' ? 60 : 100} value={radiusShown} onChange={(v) => update((c) => { c.geo.radiusKm = unit === 'mi' ? Math.round(v * 1.609 * 10) / 10 : v; })} /></div>
                <span className="strong num" style={{ minWidth: 52, textAlign: 'right' }}>{radiusShown} {unit}</span>
                <Seg value={unit} options={[{ value: 'km', label: 'km' }, { value: 'mi', label: 'miles' }]} onChange={(v) => update((c) => { c.geo.unit = v; })} />
              </div>
            </Row>
            <hr className="rule" />
            <div className="grid c3">
              <Field label="Exclude cities"><TagInput values={geo.exclude.cities} onChange={(v) => update((c) => { c.geo.exclude.cities = v; })} placeholder="Type a city, press Enter" /></Field>
              <Field label="Exclude regions"><TagInput values={geo.exclude.regions} onChange={(v) => update((c) => { c.geo.exclude.regions = v; })} placeholder="Type a region, press Enter" /></Field>
              <Field label="Exclude postal codes" help="Prefixes work: “SW1” excludes SW1A, SW1P…"><TagInput values={geo.exclude.postalCodes} onChange={(v) => update((c) => { c.geo.exclude.postalCodes = v; })} placeholder="Type a code, press Enter" /></Field>
            </div>
          </Section>

          <Section id="industry" icon={Factory} title="Industry" hint="Industries, subcategories, search phrases, keywords" count={countOf('Industry')} open={open.industry} onToggle={toggle}>
            <div className="input-icon" style={{ maxWidth: 320 }}><Search /><input className="input" placeholder="Find an industry or trade, e.g. ceramic coating" value={indQuery} onChange={(e) => setIndQuery(e.target.value)} /></div>
            <div className="ind-grid">
              {visibleInd.map((c) => (
                <label key={c.id} className={`ind ${selectedInd.has(c.id) ? 'on' : ''}`}><input type="checkbox" checked={selectedInd.has(c.id)} onChange={() => toggleIndustry(c.id)} /><span className="truncate">{c.label}</span></label>
              ))}
              {!visibleInd.length && <span className="muted">No industry matches “{indQuery}”. Add it as a search phrase below.</span>}
            </div>
            {matchingSubs.length > 0 && (
              <div className="stack tight">
                <span className="label">Matching subcategories <span className="muted" style={{ fontWeight: 400 }}>(pick one to search only that)</span></span>
                <div className="row wrap">
                  {matchingSubs.map(({ sub, c }) => {
                    const sel = selectedInd.get(c.id);
                    return <button type="button" key={sub.id} className="chip pick" aria-pressed={Boolean(sel && sel.subs.includes(sub.id))} onClick={() => pickSub(c.id, sub.id, c.subs.length)}>{sub.label}<span className="muted" style={{ fontWeight: 400 }}>· {c.label}</span></button>;
                  })}
                </div>
              </div>
            )}
            {config.industries.length > 0 && (
              <div className="stack tight">
                <span className="label">Subcategories <span className="muted" style={{ fontWeight: 400 }}>(all are included unless you pick specific ones)</span></span>
                {config.industries.map((sel) => {
                  const c = app.taxonomy.find((x) => x.id === sel.id); if (!c) return null;
                  return (
                    <div key={c.id} className="row wrap top">
                      <span className="strong" style={{ width: 168, paddingTop: 4, flex: 'none' }}>{c.label}</span>
                      <div className="row wrap grow">
                        {c.subs.map((sub) => <button type="button" key={sub.id} className="chip pick" aria-pressed={sel.subs.length === 0 || sel.subs.includes(sub.id)} style={sel.subs.length === 0 ? { opacity: 0.8 } : {}} onClick={() => toggleSub(c.id, sub.id, c.subs.length)}>{sub.label}</button>)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <hr className="rule" />
            <div className="grid c3">
              <Field label="Extra search phrases" help="Each phrase runs as its own query, e.g. “epoxy flooring”."><TagInput values={config.keywords.custom} onChange={(v) => update((c) => { c.keywords.custom = v; })} placeholder="Type a phrase, press Enter" /></Field>
              <Field label="Must contain" help="Keep only names or categories containing any of these."><TagInput values={config.keywords.include} onChange={(v) => update((c) => { c.keywords.include = v; })} placeholder="e.g. residential" /></Field>
              <Field label="Must not contain" help="Drop names or categories containing any of these."><TagInput values={config.keywords.exclude} onChange={(v) => update((c) => { c.keywords.exclude = v; })} placeholder="e.g. supply, wholesale" /></Field>
            </div>
          </Section>

          <Section id="website" icon={Globe} title="Website" hint="Presence, reachability, HTTPS, mobile, speed, weaknesses" count={countOf('Website')} open={open.website} onToggle={toggle}>
            <Row label="Website on the listing" note="Whether the source lists a website URL">
              <Seg value={w.presence} accent={['has', 'none']} onChange={(v) => update((c) => { c.website.presence = v; })} options={[{ value: 'any', label: 'Any' }, { value: 'has', label: 'Has a website' }, { value: 'none', label: 'No website' }]} />
            </Row>
            {siteOff ? <div className="notice info"><Info />The conditions below describe an existing website, so they are off while you search for businesses without one.</div> : (
              <>
                <div className="notice"><Info /><div>These are answered by fetching each website after the listing filters have run. <span className="method measured">measured</span> results are observed directly (status codes, timings, certificates). <span className="method">heuristic</span> results are inferred from page markup and can be wrong.</div></div>
                <Row label="Reachable"><div className="row"><Tri value={w.reachable} yes="Reachable" no="Unreachable" onChange={(v) => update((c) => { c.website.reachable = v; })} /><span className="method measured">measured</span></div></Row>
                <Row label="Redirects" note="To another address or domain"><div className="row"><Tri value={w.redirects} yes="Redirects" no="No redirect" onChange={(v) => update((c) => { c.website.redirects = v; })} /><span className="method measured">measured</span></div></Row>
                <Row label="HTTPS"><div className="row"><Tri value={w.https} yes="Enabled" no="Missing" onChange={(v) => update((c) => { c.website.https = v; })} /><span className="method measured">measured</span></div></Row>
                <Row label="Mobile-friendly"><div className="row"><Tri value={w.mobile} yes="Mobile-friendly" no="Not mobile-friendly" onChange={(v) => update((c) => { c.website.mobile = v; })} /><span className="method">heuristic</span></div></Row>
                <Row label="Loading performance" note="Pick one or more">
                  <div className="row wrap">
                    {['fast', 'average', 'slow'].map((x) => <button key={x} type="button" className="chip pick" aria-pressed={w.performance.includes(x)} onClick={() => update((c) => { c.website.performance = c.website.performance.includes(x) ? c.website.performance.filter((y) => y !== x) : [...c.website.performance, x]; })}>{x[0].toUpperCase() + x.slice(1)}</button>)}
                    <span className="method measured">measured</span>
                  </div>
                </Row>
                <hr className="rule" />
                <div className="row between wrap">
                  <span className="label">Website weaknesses</span>
                  <div className="row"><span className="muted small">Match</span><Seg value={w.conditionMatch} onChange={(v) => update((c) => { c.website.conditionMatch = v; })} options={[{ value: 'any', label: 'Any selected' }, { value: 'all', label: 'All selected' }]} /></div>
                </div>
                <div className="grid c2">
                  {WEBSITE_CONDITIONS.map((wc) => (
                    <label className="check" key={wc.id}>
                      <input type="checkbox" checked={w.conditions.includes(wc.id)} onChange={() => update((c) => { c.website.conditions = c.website.conditions.includes(wc.id) ? c.website.conditions.filter((x) => x !== wc.id) : [...c.website.conditions, wc.id]; })} />
                      <span>{wc.label} <span className={`method ${wc.method}`}>{wc.method}</span></span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </Section>

          <Section id="social" icon={Share2} title="Social media" hint="Profiles found on the listing or the website" count={countOf('Social')} open={open.social} onToggle={toggle}>
            <div className="notice"><Info />Profiles are found from links on the listing and the business’s own website. “Not found” means no link was found there. The business may still have a profile.</div>
            <Row label="Any social profile">
              <Seg value={s.presence} accent={['has', 'none']} onChange={(v) => update((c) => { c.social.presence = v; })} options={[{ value: 'any', label: 'Any' }, { value: 'has', label: 'Has a profile' }, { value: 'none', label: 'None found' }]} />
            </Row>
            <div className="grid c2">
              {PLATFORMS.map((pl) => <div className="row between" key={pl.id}><span style={{ fontWeight: 500 }}>{pl.label}</span><Tri value={platformState(pl.id)} yes="Has" no="Not found" onChange={(v) => setPlatform(pl.id, v)} /></div>)}
            </div>
            <div className="grid c2">
              <Row label="At least" note="connected platforms"><NumInput className="input" style={{ maxWidth: 110 }} min={0} max={7} value={s.minCount || null} placeholder="0" onChange={(v) => update((c) => { c.social.minCount = v || 0; })} /></Row>
              <Row label="At most" note="connected platforms"><NumInput className="input" style={{ maxWidth: 110 }} min={0} max={7} value={s.maxCount} placeholder="No limit" onChange={(v) => update((c) => { c.social.maxCount = v; })} /></Row>
            </div>
            <Switch checked={false} disabled onChange={() => {}}><span className="muted">Profile appears inactive: unavailable. Posting activity cannot be assessed reliably without each platform’s own API.</span></Switch>
          </Section>

          <Section id="reviews" icon={Star} title="Reviews and reputation" hint="Review count, star rating, recency, growth" count={countOf('Reviews')} open={open.reviews} onToggle={toggle}>
            {noRatings && <div className="notice warn"><CircleAlert /><div>{provider?.name} has no ratings or reviews, so these filters are skipped. <Link to="/sources">Add a free SerpApi or Serper key</Link> to bring in Google ratings.</div></div>}
            {ratingsLate && <div className="notice info"><Info /><div>Google ratings are added through {ratingsSource.name}. When you set a filter here, businesses with no rating found are filtered out.</div></div>}
            <div style={noRatings ? { opacity: 0.5, pointerEvents: 'none' } : {}} className="stack" aria-disabled={noRatings}>
              <Row label="Review count">
                <div className="row"><NumInput style={{ maxWidth: 120 }} value={r.minCount} placeholder="Minimum" onChange={(v) => update((c) => { c.reviews.minCount = v; if (v) c.reviews.noReviews = false; })} /><span className="muted">to</span><NumInput style={{ maxWidth: 120 }} value={r.maxCount} placeholder="Maximum" onChange={(v) => update((c) => { c.reviews.maxCount = v; })} />
                  <div className="row wrap" style={{ marginLeft: 6 }}>{[[1, 20], [20, 100], [100, null]].map(([a, z]) => <button key={a} type="button" className="chip pick" aria-pressed={r.minCount === a && r.maxCount === z} onClick={() => update((c) => { c.reviews.minCount = a; c.reviews.maxCount = z; c.reviews.noReviews = false; })}>{z ? `${a}–${z}` : `${a}+`}</button>)}</div>
                </div>
              </Row>
              <Row label="Star rating">
                <div className="row"><NumInput style={{ maxWidth: 120 }} min={1} max={5} step={0.1} value={r.minRating} placeholder="Minimum" onChange={(v) => update((c) => { c.reviews.minRating = v; })} /><span className="muted">to</span><NumInput style={{ maxWidth: 120 }} min={1} max={5} step={0.1} value={r.maxRating} placeholder="Maximum" onChange={(v) => update((c) => { c.reviews.maxRating = v; })} />
                  <div className="row wrap" style={{ marginLeft: 6 }}>{[[4.5, null, '4.5★ and up'], [4, null, '4★ and up'], [null, 3.5, '3.5★ and below']].map(([a, z, label]) => <button key={label} type="button" className="chip pick" aria-pressed={r.minRating === a && r.maxRating === z} onClick={() => update((c) => { c.reviews.minRating = a; c.reviews.maxRating = z; })}>{label}</button>)}</div>
                </div>
              </Row>
              <Row label="No reviews yet"><Switch checked={r.noReviews} onChange={(v) => update((c) => { c.reviews.noReviews = v; if (v) { c.reviews.minCount = null; c.reviews.minRating = null; } })}>Only businesses with zero reviews</Switch></Row>
              <Row label="Recent reviews" note="Uses review dates from the source">
                <Seg value={r.recentMonths || 0} onChange={(v) => update((c) => { c.reviews.recentMonths = v || null; })} options={[{ value: 0, label: 'Any time' }, { value: 3, label: 'Last 3 months' }, { value: 6, label: '6 months' }, { value: 12, label: '12 months' }]} />
              </Row>
              <Row label="Growing review profile" note="Needs an earlier snapshot of the same business"><Switch checked={r.growing} onChange={(v) => update((c) => { c.reviews.growing = v; })}>Review count is higher than when first seen</Switch></Row>
              {r.growing && <div className="notice info"><Info />Growth is only known for businesses you have found before. Businesses seen for the first time will not match.</div>}
            </div>
          </Section>

          <Section id="business" icon={Building2} title="Business" hint="Name, category, address, status, chains, establishment" count={countOf('Business')} open={open.business} onToggle={toggle}>
            <div className="grid c2">
              <Field label="Business name contains"><input className="input" value={b.nameContains} onChange={(e) => update((c) => { c.business.nameContains = e.target.value; })} /></Field>
              <Field label="Category contains" help="Matches the source’s category, e.g. “painter”."><input className="input" value={b.category} onChange={(e) => update((c) => { c.business.category = e.target.value; })} /></Field>
            </div>
            <Row label="Street address"><Tri value={b.address} yes="Listed" no="Missing" onChange={(v) => update((c) => { c.business.address = v; })} /></Row>
            <Row label="Operating status" note={caps.status === false ? `Not reported by ${provider?.name}` : null}>
              <Seg disabled={caps.status === false} value={b.status} accent={['operational', 'open_now', 'closed']} onChange={(v) => update((c) => { c.business.status = v; })} options={[{ value: 'any', label: 'Any' }, { value: 'operational', label: 'Operating' }, { value: 'open_now', label: 'Open now' }, { value: 'closed', label: 'Closed' }]} />
            </Row>
            <Row label="Ownership" note="Chains are spotted by brand tags and repeated names">
              <Seg value={b.ownership} accent={['independent', 'chain']} onChange={(v) => update((c) => { c.business.ownership = v; })} options={[{ value: 'any', label: 'Any' }, { value: 'independent', label: 'Independent' }, { value: 'chain', label: 'Chain' }]} />
            </Row>
            <Row label="Known locations" note="Listings sharing the same name"><div className="row"><span className="muted">At most</span><NumInput style={{ maxWidth: 110 }} min={1} value={b.maxLocations} placeholder="No limit" onChange={(v) => update((c) => { c.business.maxLocations = v; })} /></div></Row>
            <Row label="Established business" note="Many reviews, old reviews, opening year, or an old site copyright"><Switch checked={b.established} onChange={(v) => update((c) => { c.business.established = v; })}>Must show at least one sign</Switch></Row>
            <Row label="Profile completeness" note="Share of listing fields filled in">
              <div className="row"><div className="grow"><Range min={0} max={100} step={5} value={b.minCompleteness} onChange={(v) => update((c) => { c.business.minCompleteness = v; })} /></div><span className="strong num" style={{ minWidth: 86, textAlign: 'right' }}>{b.minCompleteness ? `${b.minCompleteness}% or more` : 'Any'}</span></div>
            </Row>
          </Section>

          <Section id="contact" icon={Phone} title="Contactability" hint="Phone, email, contact form, Facebook, Instagram" count={countOf('Contact')} open={open.contact} onToggle={toggle}>
            <div className="notice"><Info />Only business contact details published on the listing or the business’s own website are collected. No personal details are looked up.</div>
            <Row label="Phone number"><Tri value={b.phone} yes="Available" no="Missing" onChange={(v) => update((c) => { c.business.phone = v; })} /></Row>
            <Row label="Email address" note="From the listing or the website"><Tri value={b.email} yes="Available" no="Missing" onChange={(v) => update((c) => { c.business.email = v; })} /></Row>
            <Row label="Website contact form"><div className="row"><Tri value={config.contact.form} yes="Available" no="Missing" onChange={(v) => update((c) => { c.contact.form = v; })} /><span className="method">heuristic</span></div></Row>
            <Row label="Facebook page"><Tri value={platformState('facebook')} yes="Available" no="Not found" onChange={(v) => setPlatform('facebook', v)} /></Row>
            <Row label="Instagram profile"><Tri value={platformState('instagram')} yes="Available" no="Not found" onChange={(v) => setPlatform('instagram', v)} /></Row>
            <Row label="Contact methods" note="Phone, email, form, Facebook, Instagram">
              <Seg value={config.contact.minMethods} onChange={(v) => update((c) => { c.contact.minMethods = v; })} options={[{ value: 0, label: 'Any' }, { value: 1, label: '1+' }, { value: 2, label: '2+' }, { value: 3, label: '3+' }, { value: 4, label: '4+' }]} />
            </Row>
          </Section>

          <Section id="extra" icon={Layers} title="Extra data" hint="Google ratings, Instagram lookup, open-data handles" count={countOf('Extra data')} open={open.extra} onToggle={toggle}>
            <div className="notice"><Info /><div>Always on and free: each business’s own website is read for social links, a rating it publishes about itself, and links to its review profiles.</div></div>
            <Row label="Google ratings" note="Star rating and review count">
              {baseCaps.ratings ? <span className="muted">Already included by {provider?.name}.</span> : ratingsSource ? (
                <div className="stack tight">
                  <Switch checked={config.enrich.ratings !== 'off'} onChange={(v) => update((c) => { c.enrich.ratings = v ? 'on' : 'off'; })}>Add ratings through {ratingsSource.name}</Switch>
                  {config.enrich.ratings !== 'off' && (
                    <div className="row wrap"><span className="muted small">Rated businesses per area and search phrase</span>
                      <Seg value={config.enrich.ratingsPages} onChange={(v) => update((c) => { c.enrich.ratingsPages = v; })} options={[{ value: 1, label: 'Up to 20' }, { value: 2, label: '40' }, { value: 3, label: '60' }]} />
                    </div>
                  )}
                </div>
              ) : <span className="muted">Not set up. <Link to="/sources">Add a free SerpApi or Serper key</Link> (no card needed).</span>}
            </Row>
            <Row label="Instagram lookup" note="Web search for leads with no Instagram link">
              {lookupSource ? (
                <div className="row wrap">
                  <Switch checked={config.enrich.social === 'on'} onChange={(v) => update((c) => { c.enrich.social = v ? 'on' : 'off'; })}>Look up through {lookupSource.name}</Switch>
                  {config.enrich.social === 'on' && <><span className="muted small">for up to</span><NumInput style={{ maxWidth: 90 }} min={1} max={500} value={config.enrich.socialMax} onChange={(v) => update((c) => { c.enrich.socialMax = v || 40; })} /><span className="muted small">best-scoring leads (1 request each)</span></>}
                </div>
              ) : <span className="muted">Not set up. <Link to="/sources">Add a free Tavily key</Link> (1,000 lookups a month, no card).</span>}
            </Row>
            <Row label="Review activity" note="Recent reviews and owner replies">
              {reviewSource ? (
                <div className="row wrap">
                  <Switch checked={config.enrich.reviews === 'on'} onChange={(v) => update((c) => { c.enrich.reviews = v ? 'on' : 'off'; })}>Check through {reviewSource.name}</Switch>
                  {config.enrich.reviews === 'on' && <><span className="muted small">for the</span><NumInput style={{ maxWidth: 90 }} min={1} max={200} value={config.enrich.reviewsMax} onChange={(v) => update((c) => { c.enrich.reviewsMax = v || 15; })} /><span className="muted small">best-scoring leads (1 to 2 requests each). Feeds the buying-signals score.</span></>}
                </div>
              ) : <span className="muted">Not set up. <Link to="/sources">Add a free SerpApi or Serper key</Link> (no card needed).</span>}
            </Row>
            <Row label="Open-data handles" note="Foursquare open places, free">
              <Switch checked={Boolean(handlesSource) && config.enrich.handles} disabled={!handlesSource} onChange={(v) => update((c) => { c.enrich.handles = v; })}>
                {handlesSource ? 'Match found businesses for Instagram, X and Facebook handles' : <span className="muted">Switched off under Data sources</span>}
              </Switch>
            </Row>
          </Section>

          <Section id="scope" icon={Gauge} title="Score and scope" hint="Minimum lead score, result limit, website analysis" count={countOf('Score', 'Scope')} open={open.scope} onToggle={toggle}>
            <Row label="Minimum lead score" note="0–100, weights are set in Settings">
              <div className="row"><div className="grow"><Range min={0} max={95} step={5} value={config.score.min} onChange={(v) => update((c) => { c.score.min = v; })} /></div><span className="strong num" style={{ minWidth: 86, textAlign: 'right' }}>{config.score.min ? `${config.score.min} or more` : 'Any score'}</span></div>
            </Row>
            <Row label="Analyze websites" note="Needed for website findings and accurate scores">
              <Switch checked={config.options.analyzeWebsites || p?.analysis === 'required'} disabled={p?.analysis === 'required'} onChange={(v) => update((c) => { c.options.analyzeWebsites = v; })}>{p?.analysis === 'required' ? 'On: your website filters need it' : 'Analyze the website of each business that passes the listing filters'}</Switch>
            </Row>
            <Row label="Stop after" note="Businesses passing the listing filters"><div className="row"><NumInput style={{ maxWidth: 120 }} min={10} max={5000} step={10} value={config.options.maxResults} onChange={(v) => update((c) => { c.options.maxResults = v || 300; })} /><span className="muted">businesses</span></div></Row>
            <Row label="Only new businesses"><Switch checked={config.options.onlyNew} onChange={(v) => update((c) => { c.options.onlyNew = v; })}>Skip businesses already found in earlier searches</Switch></Row>
          </Section>
        </div>

        {/* ---------- search brief ---------- */}
        <aside className="brief" aria-label="Search brief">
          <div className="brief-head">
            <div className="row between"><h2>Search brief</h2><button type="button" className="btn ghost sm" onClick={clearAll}><RotateCcw />Clear all filters</button></div>
            <input className="input" style={{ marginTop: 10 }} placeholder="Name this search (optional)" value={config.name} onChange={(e) => update((c) => { c.name = e.target.value; })} />
          </div>
          <div className="brief-body">
            <Field label="Data source">
              <Select searchable={false} value={config.provider} onChange={(v) => update((c) => { c.provider = v; })}
                options={[{ value: 'auto', label: `Automatic${searchProviders.find((x) => x.ready) ? ` (${searchProviders.find((x) => x.ready).name})` : ''}` }, ...searchProviders.map((sp) => ({ value: sp.id, label: sp.name, hint: sp.ready ? '' : 'Not set up' }))]} />
              {provider && !provider.ready && <span className="help" style={{ color: 'var(--bad)' }}>{provider.name} is not set up. <Link to="/sources">Add its key</Link>.</span>}
            </Field>
            {grouped.length ? (
              <dl>
                {grouped.map(([g, list]) => (
                  <div key={g} style={{ display: 'contents' }}>
                    <dt>{g}</dt>
                    <dd>{list.map((c, i) => <span key={i} className={c.ignored ? 'ign' : ''} title={c.ignored ? 'Skipped: the selected data source cannot evaluate this' : undefined}>{c.text}</span>)}</dd>
                  </div>
                ))}
              </dl>
            ) : <p className="muted">No conditions yet. Start with a country and an industry.</p>}

            {missing && <div className="notice"><Info />{missing}</div>}
            {preview.error && <div className="notice bad"><CircleAlert />{preview.error.message}</div>}
            {preview.loading && !p && <Spinner label="Planning the search…" />}
            {p && (
              <div className="stack tight" style={{ opacity: preview.loading ? 0.55 : 1 }}>
                <span className="label">Search preview</span>
                <dl className="kv">
                  <dt>Source</dt><dd>{p.provider.name}</dd>
                  <dt>Queries to run</dt><dd title={p.queries.join('\n')}>{fmtNum(p.queryCount)}</dd>
                  <dt>Stops after</dt><dd>{fmtNum(p.resultCap)} passing</dd>
                  <dt>Website analysis</dt><dd>{{ required: 'Required by filters', on: 'On', off: 'Off' }[p.analysis]}{p.pagespeed ? ' + PageSpeed' : ''}</dd>
                  {(p.extras || []).map((x) => (
                    <div key={x.kind} style={{ display: 'contents' }}>
                      <dt>{{ ratings: 'Google ratings', social: 'Instagram lookup', reviews: 'Review activity', handles: 'Open-data handles' }[x.kind]}</dt>
                      <dd>{x.kind === 'handles' ? 'Foursquare, free' : `${x.kind === 'social' || x.kind === 'reviews' ? 'up to ' : 'about '}${fmtNum(x.requests)} ${x.name.replace('Google Maps via ', '')} requests${x.budgetLeft != null ? ` (${fmtNum(x.budgetLeft)} left)` : ''}`}</dd>
                    </div>
                  ))}
                  {p.freeAllowance && <><dt>Free allowance</dt><dd>{fmtNum(p.usedThisMonth)} of {fmtNum(p.freeAllowance)} used this month</dd></>}
                </dl>
                {p.warnings.map((wn, i) => <div className="notice warn small" key={i}><CircleAlert />{wn}</div>)}
                {p.canEstimate ? (
                  estimate.data ? (
                    <div className="notice ok small"><MessageSquare /><div><b className="num">{fmtNum(estimate.data.total)}</b> listings match the location and industry{estimate.data.partial ? ' in the first 12 queries' : ''}, before your other filters.</div></div>
                  ) : estimate.error ? <div className="notice bad small"><CircleAlert />{estimate.error.message}</div>
                    : <button type="button" className="btn sm" disabled={estimate.loading} onClick={runEstimate}>{estimate.loading ? 'Counting…' : 'Estimate matching records'}</button>
                ) : <span className="help">{p.provider.name} does not offer record counts before a search, so no estimate is shown.</span>}
              </div>
            )}
          </div>
          <div className="brief-foot">
            <button type="button" className="btn primary lg block" disabled={!ready || !provider?.ready || running || Boolean(preview.error)} onClick={run}><Play />{running ? 'Starting…' : 'Run search'}</button>
            <button type="button" className="btn block" disabled={!conditions.length} onClick={savePreset}><Save />Save filter preset</button>
          </div>
        </aside>
      </div>
    </div>
  );
}
