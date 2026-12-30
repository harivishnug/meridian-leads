import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, CircleAlert, CircleCheck, CircleDot, CircleHelp, CircleX, Copy, ExternalLink, Info, Mail, MapPin, MessageSquare, NotebookPen, PhoneCall, RefreshCw, RotateCcw, Save, Star, ThumbsDown, TriangleAlert, UserPlus, X } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { ClassBadge, ConditionBadge, ErrorNote, ExtLink, Field, Loading, StatusSelect, TagInput, fmtDate, fmtDateTime, fmtNum, timeAgo, useLoad, useUI } from '../ui.jsx';
import { PLATFORMS, SITE_CONDITIONS, classLabel, platformLabel } from '../../shared/constants.js';

const VERDICT = { good: [CircleCheck, 'v-good'], warn: [TriangleAlert, 'v-warn'], bad: [CircleX, 'v-bad'], unknown: [CircleHelp, 'v-unknown'] };
const SOURCE = { osm: 'OpenStreetMap', overture: 'Overture Maps', serpapi: 'Google Maps (via SerpApi)', serper: 'Google Maps (via Serper)' };
const RATING_FROM = { serpapi: 'from Google Maps, via SerpApi', serper: 'from Google Maps, via Serper', website: 'published on the business’s own website, not independently checked' };
const VIA = { listing: 'from the listing', website: 'linked on the website', foursquare: 'from Foursquare open data, Dec 2024', web_search: 'found by web search, name matches', web_search_likely: 'found by web search, check it is the right business' };
const REVIEW_SITES = { google: 'Google', yelp: 'Yelp', trustpilot: 'Trustpilot', tripadvisor: 'Tripadvisor', bbb: 'Better Business Bureau', houzz: 'Houzz', angi: 'Angi', homeadvisor: 'HomeAdvisor', thumbtack: 'Thumbtack', nextdoor: 'Nextdoor', checkatrade: 'Checkatrade', trustatrader: 'TrustATrader' };
const STATUS_TEXT = { OPERATIONAL: 'Operating', CLOSED_TEMPORARILY: 'Temporarily closed', CLOSED_PERMANENTLY: 'Permanently closed' };
const FIELD_LABEL = { name: 'Name', phone: 'Phone', website: 'Website', address: 'Address', category: 'Category', rating: 'Rating', review_count: 'Review count', business_status: 'Status' };
const ACT_ICON = { note: NotebookPen, contact: PhoneCall, status: CircleDot, follow_up: CalendarClock, created: UserPlus, deal: CircleDot };
const TABS = [['overview', 'Overview'], ['website', 'Website'], ['score', 'Opportunity'], ['outreach', 'Outreach'], ['crm', 'Notes and history']];

export default function LeadDetail({ businessId, searchId, onClose, onChanged, page }) {
  const ui = useUI();
  const app = useApp();
  const [tab, setTab] = useState('overview');
  const { data, error, loading, reload } = useLoad(() => api.get(`/businesses/${businessId}`), [businessId]);
  const [busy, setBusy] = useState(null);
  useEffect(() => { setTab('overview'); }, [businessId]);

  if (error) return <div style={{ padding: 20 }}><ErrorNote error={error} retry={reload} />{onClose && <button className="btn" style={{ marginTop: 12 }} onClick={onClose}>Close</button>}</div>;
  if (loading && !data) return <Loading />;
  const { business: b, lead, outreach } = data;
  const refresh = async () => { await reload(true); onChanged?.(); };
  const mapsSearch = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([b.name, b.address || b.city || b.foundNear].filter(Boolean).join(', '))}`;
  // One Google Maps link only: the listing itself when it is known, otherwise a search for the business.
  const onGoogle = /^https:\/\/(www\.|maps\.)?google\.[a-z.]+\//.test(b.mapsUrl || '');

  const save = () => ui.attempt(() => api.post('/leads', { businessIds: [b.id], searchId }), 'Saved to your leads').then((ok) => ok && refresh());
  const setStatus = (status) => ui.attempt(() => api.post('/leads/status', { businessIds: [b.id], status, searchId })).then((ok) => ok && refresh());
  // One click to rule a business out: it is saved with the status Not interested, so it stops showing up as a prospect.
  const notInterested = () => ui.attempt(() => api.post('/leads/status', { businessIds: [b.id], status: 'not_interested', searchId }), `${b.name} marked as not interested`).then((ok) => ok && refresh());
  const reviewSource = app.providers.find((x) => x.can?.reviews && x.ready) || null;
  const loadReviews = async () => {
    setBusy('reviews');
    await ui.attempt(() => api.post(`/businesses/${b.id}/reviews`), (r) => `${r.reviews ? `Loaded ${r.reviews} recent Google reviews` : 'Google rating updated; this listing has no written reviews'}${r.website ? '. Website updated from the Google listing' : ''}`);
    setBusy(null); refresh();
  };
  const reanalyze = async () => { setBusy('analyze'); await ui.attempt(() => api.post(`/businesses/${b.id}/analyze`), 'Website analyzed'); setBusy(null); refresh(); };
  const ensureLead = async () => { if (lead) return lead.id; await api.post('/leads', { businessIds: [b.id], searchId }); const d = await reload(true); onChanged?.(); return d.lead.id; };

  return (
    <>
      <div className="ld-head">
        <div className="row between top">
          <div className="grow">
            <div className="muted small">{[b.category, b.city || b.foundNear].filter(Boolean).join(' in ')}</div>
            <h1 style={{ fontSize: 21 }}>{b.name}</h1>
          </div>
          <div className="row">
            {!page && <Link className="btn sm" to={`/leads/${b.id}`} title="Open as a full page"><ExternalLink />Full page</Link>}
            {onClose && <button className="btn ghost icon sm" onClick={onClose} aria-label="Close"><X /></button>}
          </div>
        </div>
        <div className="row wrap" style={{ marginTop: 12, gap: 14 }}>
          <div className="row" style={{ gap: 10 }}><span className="score-big">{b.score ?? '—'}</span><div><ClassBadge id={b.scoreClass} /><div className="muted small" style={{ marginTop: 2 }}>Lead score of 100</div></div></div>
          <div className="grow" />
          {lead ? <div className="row"><span className="muted small">Status</span><StatusSelect value={lead.status} onChange={setStatus} className="select sm" /></div> : <div className="row"><button className="btn" onClick={notInterested}><ThumbsDown />Not interested</button><button className="btn primary" onClick={save}><UserPlus />Save to leads</button></div>}
        </div>
        {b.scoreDetail?.headline && <p style={{ marginTop: 10, color: 'var(--ink-2)' }}>{b.scoreDetail.headline}</p>}
        <div className="tabs" role="tablist">{TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}{id === 'crm' && lead?.activity.length ? ` (${lead.activity.length})` : ''}</button>)}</div>
      </div>

      <div className="ld-body">
        {tab === 'overview' && (
          <div className="stack loose">
            <section>
              <h3 style={{ marginBottom: 10 }}>Business information</h3>
              <dl className="facts">
                <dt>Category</dt><dd>{b.category || '—'}{b.industry && b.industry !== b.category ? <span className="muted"> (searched as {b.industry})</span> : ''}</dd>
                <dt>Address</dt><dd>{b.address || <span className="muted">Not on the listing{b.foundNear ? ` (found near ${b.foundNear})` : ''}</span>}</dd>
                <dt>Phone</dt><dd>{b.phone ? <a href={`tel:${b.phoneE164 || b.phone}`}>{b.phone}</a> : <span className="muted">Not available</span>}</dd>
                <dt>Email</dt><dd>{b.email ? <><a href={`mailto:${b.email}`}>{b.email}</a> <span className="muted small">(from the {b.emailSource === 'website' ? 'business website' : 'listing'})</span></> : <span className="muted">No public email found</span>}</dd>
                <dt>Website</dt><dd>{b.website ? <ExtLink href={b.website}>{b.website}</ExtLink> : <span className="muted">{b.siteCondition === 'social_only' ? 'Uses a social page instead of a website' : 'None on the listing'}</span>}</dd>
                <dt>Listing</dt><dd className="row wrap">{onGoogle ? <ExtLink href={b.mapsUrl}>View on Google Maps</ExtLink> : <>{b.mapsUrl && <ExtLink href={b.mapsUrl}>View on OpenStreetMap</ExtLink>}<ExtLink href={mapsSearch}>Find on Google Maps</ExtLink></>}</dd>
                <dt>Operating status</dt><dd>{b.businessStatus ? STATUS_TEXT[b.businessStatus] || b.businessStatus : <span className="muted">Not reported by {SOURCE[b.provider]}</span>}{b.openNow != null && <span className="muted"> ({b.openNow ? 'open now' : 'closed right now'})</span>}</dd>
                {b.hours && <><dt>Opening hours</dt><dd className="small">{b.hours.map((h, i) => <div key={i}>{h}</div>)}</dd></>}
                <dt>Ownership</dt><dd>{b.isChain ? <>Likely a chain <span className="muted">({b.chainEvidence})</span></> : 'No sign of a chain'}</dd>
                {b.established?.length > 0 && <><dt>Established</dt><dd>{b.established.join('; ')}</dd></>}
                <dt>Profile completeness</dt><dd>{b.completeness != null ? `${b.completeness}% of listing fields filled in` : '—'}</dd>
              </dl>
            </section>

            <section>
              <h3 style={{ marginBottom: 10 }}>Online presence</h3>
              <dl className="facts">
                <dt>Rating</dt><dd>{b.rating != null ? <><Star size={13} style={{ verticalAlign: -1, color: '#b9770a', fill: '#b9770a' }} /> <b>{b.rating.toFixed(1)}</b>{b.reviewCount != null ? <> from {fmtNum(b.reviewCount)} review{b.reviewCount === 1 ? '' : 's'}</> : null} <span className="muted small">({RATING_FROM[b.ratingSource || b.provider] || 'from the source'})</span></> : b.reviewCount === 0 ? 'No reviews yet' : <span className="muted">No rating found. {SOURCE[b.provider]} does not provide ratings.</span>}
                  {reviewSource && <div style={{ marginTop: 6 }}><button className="btn sm" onClick={loadReviews} disabled={busy === 'reviews'}><RefreshCw className={busy === 'reviews' ? 'spin' : ''} />{busy === 'reviews' ? 'Checking Google…' : b.reviews?.length ? 'Refresh Google reviews' : 'Get Google rating and reviews'}</button> <span className="muted small">uses {b.hasGoogleRef ? 1 : 2} {reviewSource.name.replace('Google Maps via ', '')} request{b.hasGoogleRef ? '' : 's'}</span></div>}
                </dd>
                {Object.keys(b.reviewLinks || {}).length > 0 && <><dt>Review profiles</dt><dd>{Object.entries(b.reviewLinks).map(([site, url]) => <span key={site} style={{ marginRight: 12 }}><ExtLink href={url}>{REVIEW_SITES[site] || site}</ExtLink></span>)}<span className="muted small">linked on the website</span></dd></>}
                <dt>Website</dt><dd><ConditionBadge id={b.siteCondition} /> {b.analyzedAt && <span className="muted small">analyzed {timeAgo(b.analyzedAt)}</span>}</dd>
                <dt>Social profiles</dt>
                <dd>{Object.keys(b.social).length ? PLATFORMS.filter((p) => b.social[p.id]).map((p) => <div key={p.id}><span className="strong">{p.label}</span> <ExtLink href={b.social[p.id]}>{b.social[p.id].replace(/^https:\/\/(www\.)?/, '')}</ExtLink> <span className="muted small">({VIA[b.socialVia?.[p.id]] || (b.sourceSocial[p.id] ? 'from the listing' : 'linked on the website')})</span></div>) : <span className="muted">None found on the listing{b.analysis?.ok ? ' or the website' : ''}. The business may still have profiles.</span>}</dd>
              </dl>
              {b.reviews?.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <div className="label" style={{ marginBottom: 6 }}>Newest Google reviews ({b.reviews.length}{b.reviewCount != null ? ` of ${fmtNum(b.reviewCount)}` : ''})</div>
                  <div className="stack tight">{b.reviews.map((r, i) => <div key={i} className="notice"><div><span className="strong">{r.rating}★</span> <span className="muted small">{r.when || fmtDate(r.publishedAt)}</span>{r.replied && <span className="badge ok" style={{ marginLeft: 8, height: 18 }}>Owner replied</span>}<div className="small">{r.text || <span className="muted">No text</span>}</div></div></div>)}</div>
                </div>
              )}
            </section>

            <ActivitySection b={b} canFetch={Boolean(reviewSource)} />

            <section>
              <h3 style={{ marginBottom: 8 }}>Tags</h3>
              <TagInput values={b.tags} placeholder="Add a tag, press Enter" onChange={(next) => {
                const add = next.filter((t) => !b.tags.includes(t)), remove = b.tags.filter((t) => !next.includes(t));
                ui.attempt(() => api.post('/businesses/tags', { ids: [b.id], add, remove })).then((ok) => ok && refresh());
              }} />
            </section>

            <section>
              <h3 style={{ marginBottom: 10 }}>Data history</h3>
              <dl className="facts">
                <dt>Source</dt><dd>{SOURCE[b.provider]} <span className="muted small">(listing data is from the source; website findings are Meridian’s own analysis)</span></dd>
                <dt>First seen</dt><dd>{fmtDateTime(b.firstSeenAt)}</dd>
                <dt>Listing retrieved</dt><dd>{fmtDateTime(b.sourceFetchedAt)}{b.seenCount > 1 ? ` (seen ${b.seenCount} times)` : ''}</dd>
                <dt>Found by</dt><dd>{b.searches.length ? b.searches.map((s) => <div key={s.id}><Link to={`/searches/${s.id}`}>{s.name}</Link> <span className="muted small">{fmtDate(s.createdAt)}, {s.qualified == null ? 'pending' : s.qualified ? 'qualified' : `filtered out: ${s.rejectReason}`}</span></div>) : '—'}</dd>
              </dl>
              {b.changes.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <div className="label" style={{ marginBottom: 6 }}>Changes since first seen</div>
                  <table className="t wraps"><thead><tr><th>Field</th><th>Was</th><th>Now</th><th>Detected</th></tr></thead>
                    <tbody>{b.changes.map((c, i) => <tr key={i}><td>{FIELD_LABEL[c.field] || c.field}</td><td className="muted">{c.oldValue}</td><td>{c.newValue}</td><td className="nowrap">{fmtDate(c.detectedAt)}</td></tr>)}</tbody></table>
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'website' && <WebsiteTab b={b} busy={busy === 'analyze'} reanalyze={reanalyze} />}

        {tab === 'score' && (
          <div className="stack loose">
            <section>
              <h3 style={{ marginBottom: 4 }}>Why this score</h3>
              <p className="muted small" style={{ marginBottom: 6 }}>Weights can be changed in <Link to="/settings">Settings</Link>. Each line shows the evidence used.</p>
              {(b.scoreDetail?.breakdown || []).map((d) => (
                <div className="dim" key={d.id}>
                  <div><span className="strong">{d.label}</span><ul>{d.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></div>
                  <div style={{ textAlign: 'right' }}><span className="strong num">{d.points}</span><span className="muted num"> / {d.max}</span><div className="progress" style={{ marginTop: 6 }}><i style={{ width: `${d.max ? (d.points / d.max) * 100 : 0}%` }} /></div></div>
                </div>
              ))}
            </section>
            {b.scoreDetail?.positives?.length > 0 && <section><h3 style={{ marginBottom: 4 }}>Why this business might need a redesign</h3><ul className="plain">{b.scoreDetail.positives.map((p, i) => <li key={i}>{p}</li>)}</ul></section>}
            {b.scoreDetail?.cautions?.length > 0 && <section><h3 style={{ marginBottom: 4 }}>Reasons for caution</h3><ul className="plain">{b.scoreDetail.cautions.map((p, i) => <li key={i}>{p}</li>)}</ul></section>}
            {b.analysis?.recommendations?.length > 0 && <section><h3 style={{ marginBottom: 4 }}>Recommended improvements</h3><ul className="plain">{b.analysis.recommendations.map((p, i) => <li key={i}>{p}</li>)}</ul></section>}
            <section>
              <h3 style={{ marginBottom: 4 }}>Missing online presence</h3>
              <ul className="plain">
                {!b.hasWebsite && <li>No website of its own</li>}
                {PLATFORMS.filter((p) => !b.social[p.id]).length > 0 && <li>No link found to: {PLATFORMS.filter((p) => !b.social[p.id]).map((p) => p.label).join(', ')}</li>}
                {!b.email && <li>No public email address</li>}
                {b.reviewCount === 0 && <li>No reviews</li>}
                {b.hasWebsite && b.analysis?.ok && !b.analysis.extracted.hasContactForm && <li>No contact form on the website</li>}
              </ul>
            </section>
          </div>
        )}

        {tab === 'outreach' && <OutreachTab b={b} lead={lead} outreach={outreach} ensureLead={ensureLead} refresh={refresh} senderSet={Boolean(app.settings.sender.name)} />}
        {tab === 'crm' && <CrmTab b={b} lead={lead} save={save} refresh={refresh} currencyDefault={app.settings.defaults.currency} />}
      </div>
    </>
  );
}

const CHANNEL_HREF = { email: (t) => `mailto:${t}`, phone: (t) => `tel:${t}`, whatsapp: (t) => t, instagram: (t) => t, facebook: (t) => t, form: (t) => t };
const channelLink = (c) => (c.id === 'email' || c.id === 'phone' ? <a href={CHANNEL_HREF[c.id](c.target)}>{c.target}</a> : <ExtLink href={c.target}>{c.target.replace(/^https?:\/\/(www\.)?/, '').slice(0, 48)}</ExtLink>);

/** Is the owner active and already marketing, and how and when is this business best approached? */
function ActivitySection({ b, canFetch }) {
  const { marketing, reviews, replies } = b.activity;
  const ap = b.approach;
  const tags = marketing ? [...marketing.ads, ...marketing.analytics, ...marketing.tools] : [];
  const unknown = (text) => <span className="muted">{text}</span>;
  return (
    <section>
      <h3 style={{ marginBottom: 10 }}>Activity and best approach</h3>
      <dl className="facts">
        <dt>Marketing spend</dt>
        <dd>{!marketing ? unknown(b.hasWebsite ? 'Not checked yet. Analyze the website again to read its marketing tags.' : 'No website to read tags from')
          : !tags.length ? unknown('No advertising or analytics tags in the website source')
          : <>{marketing.ads.length > 0 && <div><span className="badge ok">Pays for ads</span> {marketing.ads.join(', ')}</div>}{marketing.analytics.length > 0 && <div>Tracks visitors with {marketing.analytics.join(', ')}</div>}{marketing.tools.length > 0 && <div>Also uses {marketing.tools.join(', ').toLowerCase()}</div>}</>}</dd>
        <dt>Recent reviews</dt>
        <dd>{!reviews ? unknown(canFetch ? 'Not checked yet. Use “Get Google rating and reviews” above.' : 'Needs a ratings source (SerpApi or Serper) under Data sources')
          : reviews.sample === 0 ? unknown('This listing has no written reviews')
          : <><b>{reviews.recent}{reviews.atLeast ? ' or more' : ''}</b> in the last 90 days{reviews.latestAt ? <span className="muted">, latest {fmtDate(reviews.latestAt)}</span> : ''}</>}</dd>
        <dt>Owner replies</dt>
        <dd>{!replies ? unknown(reviews?.sample ? 'Not recorded for these reviews. Refresh the Google reviews to see replies.' : 'Not checked yet')
          : <>{replies.of === 1 ? (replies.replied ? 'Answered the newest review' : 'Has not answered the newest review') : replies.replied ? <>Answered <b>{replies.replied} of the {replies.of}</b> newest reviews</> : `Has not answered any of the ${replies.of} newest reviews`}{replies.lastAt ? <span className="muted">, last reply {fmtDate(replies.lastAt)}</span> : ''}</>}</dd>
        <dt>Best channel</dt>
        <dd>{ap.channel ? <><b>{ap.channel.label}</b> {channelLink(ap.channel)}<ul className="plain">{ap.channel.why.map((w, i) => <li key={i}>{w}</li>)}</ul>{ap.alternatives.length > 0 && <div className="muted small" style={{ marginTop: 4 }}>Otherwise: {ap.alternatives.map((c) => c.label.toLowerCase()).join(', ')}</div>}</> : unknown('No phone, email or social profile is on record')}</dd>
        <dt>Best time</dt>
        <dd>{ap.bestTime.text}<div className="muted small">{ap.bestTime.basis}</div></dd>
      </dl>
      <p className="muted small" style={{ marginTop: 8 }}>Channel and timing are rules of thumb from the trade, the opening hours and how this business shows up online. Posting activity on Instagram and Facebook cannot be read without signing in to them, so it is not tracked.</p>
    </section>
  );
}

function WebsiteTab({ b, busy, reanalyze }) {
  const a = b.analysis;
  if (!b.website) return <div className="notice info"><Info /><div>{b.siteCondition === 'social_only' ? `This business lists a ${Object.keys(b.social).map(platformLabel).join(' / ')} page as its website. There is no site to analyze, which is itself the opportunity.` : 'The listing has no website, so there is nothing to analyze. Check the Opportunity tab for whether that makes this a good prospect.'}</div></div>;
  return (
    <div className="stack loose">
      <div className="row between wrap">
        <div><ExtLink href={b.website} className="strong">{b.website}</ExtLink><div className="muted small">{a ? `Analyzed ${fmtDateTime(a.fetchedAt)} in ${(a.durationMs / 1000).toFixed(1)} s${a.extracted?.platform ? `. Built with ${a.extracted.platform}.` : ''}` : 'Not analyzed yet'}</div></div>
        <button className="btn sm" onClick={reanalyze} disabled={busy}><RefreshCw className={busy ? 'spin' : ''} />{busy ? 'Analyzing…' : a ? 'Analyze again' : 'Analyze website'}</button>
      </div>
      {!a ? <div className="notice"><Info />{b.siteCondition === 'not_analyzed' ? 'Website analysis was switched off for the search that found this business.' : 'This website has not been analyzed yet.'}</div> : (
        <>
          {!a.ok && <div className={`notice ${a.condition === 'blocked' ? '' : 'bad'}`}><CircleAlert /><div><b>{SITE_CONDITIONS[a.condition]}.</b> {a.error}.{a.condition === 'unreachable' && ' This was checked from the Meridian server; open the site in your own browser to confirm before you mention it to the business.'}</div></div>}
          {a.ok && (
            <section>
              <h3 style={{ marginBottom: 8 }}>Website assessment</h3>
              <div className="assess">
                {[['Design', a.summary.design], ['Mobile experience', a.summary.mobile], ['Contact CTA', a.summary.cta], ['Quote / contact form', a.summary.form], ['Service pages', a.summary.servicePages], ['SSL', a.summary.ssl], ['Performance', a.summary.performance]].map(([k, v]) => (
                  <div key={k}><div className="k">{k}</div><div className="v" style={{ color: /Outdated|Poor|Missing|Needs/.test(v) ? 'var(--bad)' : /Dated|Average/.test(v) ? 'var(--warn)' : 'var(--accent-ink)' }}>{v}</div></div>
                ))}
              </div>
            </section>
          )}
          <section>
            <h3 style={{ marginBottom: 2 }}>Findings</h3>
            <p className="muted small" style={{ marginBottom: 6 }}><span className="method measured">measured</span> was observed directly. <span className="method">heuristic</span> is inferred from the page’s markup and may be wrong; no screenshot is rendered.</p>
            {a.findings.map((f) => { const [Icon, cls] = VERDICT[f.verdict]; return (
              <div className="finding" key={f.key}><Icon className={cls} /><span className="strong">{f.label}</span><span>{f.detail}</span><span className={`method ${f.method}`}>{f.method}</span></div>
            ); })}
          </section>
          {a.recommendations?.length > 0 && <section><h3 style={{ marginBottom: 4 }}>Recommended improvements</h3><ul className="plain">{a.recommendations.map((r, i) => <li key={i}>{r}</li>)}</ul></section>}
          {a.ok && (
            <section>
              <h3 style={{ marginBottom: 8 }}>Page facts</h3>
              <dl className="facts">
                <dt>Page title</dt><dd>{a.extracted.title || <span className="muted">None</span>}</dd>
                <dt>Meta description</dt><dd>{a.extracted.description || <span className="muted">None</span>}</dd>
                <dt>Final address</dt><dd>{a.finalUrl}</dd>
                <dt>Response</dt><dd className="num">HTTP {a.measured.statusCode}, first byte {a.measured.ttfbMs} ms, HTML {Math.round(a.measured.htmlBytes / 1024)} KB in {a.measured.loadMs} ms</dd>
                {a.measured.psi && <><dt>PageSpeed (mobile)</dt><dd className="num">{a.measured.psi.score}/100{a.measured.psi.lcpMs ? `, LCP ${(a.measured.psi.lcpMs / 1000).toFixed(1)} s` : ''}{a.measured.psi.cls != null ? `, CLS ${a.measured.psi.cls.toFixed(2)}` : ''}</dd></>}
                <dt>Emails on site</dt><dd>{a.extracted.emails.length ? a.extracted.emails.join(', ') : <span className="muted">None found</span>}</dd>
              </dl>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function OutreachTab({ b, lead, outreach, ensureLead, refresh, senderSet }) {
  const ui = useUI();
  const kinds = Object.entries(outreach.messages);
  // Open on the draft for the suggested channel, when there is one.
  const suggested = { email: 'cold_email', instagram: 'instagram_dm', facebook: 'facebook_message' }[b.approach?.channel?.id];
  const [kind, setKind] = useState(suggested && outreach.messages[suggested] ? suggested : kinds[0][0]);
  const gen = outreach.messages[kind];
  const draft = lead?.drafts?.[kind];
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  useEffect(() => { setSubject(draft?.subject ?? gen.subject ?? ''); setBody(draft?.body ?? gen.body); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [kind, b.id, lead?.drafts]);
  const edited = body !== gen.body || (gen.subject !== undefined && subject !== gen.subject);
  const isEmail = gen.subject !== undefined;
  const channel = { cold_email: 'email', follow_up: 'email', instagram_dm: 'Instagram', facebook_message: 'Facebook', audit: 'message' }[kind];
  const target = kind === 'instagram_dm' ? outreach.channels.instagram : kind === 'facebook_message' ? outreach.channels.facebook : null;

  const copy = async () => {
    const text = isEmail ? `Subject: ${subject}\n\n${body}` : body;
    try { await navigator.clipboard.writeText(text); ui.toast('Copied to clipboard'); } catch { ui.toast('Copying is blocked by the browser. Select the text and copy it manually.', 'error'); }
  };
  const saveDraft = () => ui.attempt(async () => { const id = await ensureLead(); await api.put(`/leads/${id}/drafts/${kind}`, { text: { subject: isEmail ? subject : undefined, body } }); await refresh(); }, 'Draft saved');
  const reset = () => { setSubject(gen.subject ?? ''); setBody(gen.body); if (draft && lead) ui.attempt(() => api.put(`/leads/${lead.id}/drafts/${kind}`, { text: null })).then(refresh); };
  const logContact = () => ui.attempt(async () => { const id = await ensureLead(); await api.post(`/leads/${id}/contact`, { channel, summary: `${gen.label} sent by ${channel}${isEmail && subject ? `: “${subject}”` : ''}` }); await refresh(); }, 'Logged as contacted');

  return (
    <div className="stack loose">
      <div className="notice info"><MessageSquare /><div><b>Suggested angle.</b> {outreach.angle}</div></div>
      {b.approach?.channel && <div className="notice"><CalendarClock /><div><b>Best approach.</b> {b.approach.channel.label}{b.approach.channel.id === 'phone' ? ` (${b.approach.channel.target})` : ''}: {b.approach.channel.why[0].charAt(0).toLowerCase() + b.approach.channel.why[0].slice(1)}. Best time: {b.approach.bestTime.text}.</div></div>}
      {!senderSet && <div className="notice warn"><CircleAlert /><div>Your name and studio are not set, so drafts show placeholders. Add them under <Link to="/settings">Settings</Link>.</div></div>}
      {outreach.findings.length > 0 && <div><div className="label" style={{ marginBottom: 4 }}>Findings these drafts draw on</div><ul className="plain">{outreach.findings.map((f, i) => <li key={i}>{f.charAt(0).toUpperCase() + f.slice(1)}</li>)}</ul></div>}
      <div>
        <div className="row wrap" style={{ marginBottom: 10 }}>{kinds.map(([id, m]) => <button key={id} className="chip pick" aria-pressed={kind === id} onClick={() => setKind(id)}>{m.label}{lead?.drafts?.[id] ? ' (edited)' : ''}</button>)}</div>
        <div className="stack tight">
          {isEmail && <Field label="Subject"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>}
          <Field label="Message"><textarea className="textarea" rows={kind.includes('email') || kind === 'follow_up' || kind === 'audit' ? 13 : 6} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          <div className="row wrap">
            <button className="btn primary" onClick={copy}><Copy />Copy</button>
            <button className="btn" onClick={saveDraft} disabled={!edited && !draft}><Save />Save draft</button>
            <button className="btn" onClick={reset} disabled={!edited && !draft}><RotateCcw />Reset to generated</button>
            {isEmail && (outreach.channels.email ? <a className="btn" href={`mailto:${outreach.channels.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}><Mail />Open in email app</a> : <span className="muted small">No public email found for this business</span>)}
            {target && <ExtLink className="btn" href={target}><ExternalLink />Open {channel} profile</ExtLink>}
            {(kind === 'instagram_dm' || kind === 'facebook_message') && !target && <span className="muted small">No {channel} profile found for this business</span>}
          </div>
          <div className="row between wrap" style={{ marginTop: 6 }}>
            <span className="help">Meridian never sends messages. Copy the text, send it yourself, then record it here.</span>
            <button className="btn sm" onClick={logContact}><PhoneCall />Mark as sent</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CrmTab({ b, lead, save, refresh, currencyDefault }) {
  const ui = useUI();
  const [note, setNote] = useState('');
  const [deal, setDeal] = useState('');
  useEffect(() => { setDeal(lead?.dealValue ?? ''); }, [lead?.dealValue, lead?.id]);
  if (!lead) return <div className="empty"><h3>Not in your leads yet</h3><p>Save {b.name} to track its status, notes, follow-ups and deal value.</p><button className="btn primary" onClick={save}><UserPlus />Save to leads</button></div>;
  const patch = (body, msg) => ui.attempt(() => api.patch(`/leads/${lead.id}`, body), msg).then((ok) => ok && refresh());
  const addNote = (e) => { e.preventDefault(); ui.attempt(() => api.post(`/leads/${lead.id}/notes`, { content: note }), 'Note added').then((ok) => { if (ok) { setNote(''); refresh(); } }); };
  return (
    <div className="stack loose">
      <div className="grid c3">
        <Field label="Follow-up date"><input type="date" className="input" value={lead.followUpDate || ''} onChange={(e) => patch({ followUpDate: e.target.value || null }, e.target.value ? 'Follow-up date set' : 'Follow-up date cleared')} /></Field>
        <Field label={`Deal value (${lead.currency || currencyDefault})`}>
          <form className="row" onSubmit={(e) => { e.preventDefault(); patch({ dealValue: deal === '' ? null : Number(deal) }, 'Deal value saved'); }}>
            <input type="number" min="0" className="input" value={deal} onChange={(e) => setDeal(e.target.value)} placeholder="0" /><button className="btn" disabled={String(deal) === String(lead.dealValue ?? '')}>Save</button>
          </form>
        </Field>
        <Field label="Lead source"><div style={{ paddingTop: 6 }}>{lead.sourceSearch ? <Link to={`/searches/${lead.sourceSearch.id}`}>{lead.sourceSearch.name}</Link> : 'Saved manually'}<div className="muted small">Saved {fmtDate(lead.createdAt)}{lead.lastContactedAt ? `, last contacted ${fmtDate(lead.lastContactedAt)}` : ''}</div></div></Field>
      </div>
      <form onSubmit={addNote} className="stack tight">
        <Field label="Add a note"><textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did you learn? What happens next?" /></Field>
        <div className="row"><button className="btn primary" disabled={!note.trim()}><NotebookPen />Add note</button>
          <button type="button" className="btn" onClick={() => ui.prompt({ title: 'Record a contact', label: 'What happened?', placeholder: 'e.g. Called, left a voicemail', action: 'Record contact' }).then((summary) => summary && ui.attempt(() => api.post(`/leads/${lead.id}/contact`, { channel: 'manual', summary }), 'Contact recorded').then((ok) => ok && refresh()))}><PhoneCall />Record a contact</button>
        </div>
      </form>
      <section>
        <h3 style={{ marginBottom: 4 }}>Activity</h3>
        <ul className="timeline">
          {lead.activity.map((a) => { const Icon = ACT_ICON[a.type] || CircleDot; return (
            <li key={a.id}><Icon /><div><div className="pre">{a.content}</div><div className="when">{fmtDateTime(a.createdAt)}{a.type === 'note' ? ', note' : a.type === 'contact' ? ', contact' : ''}</div></div></li>
          ); })}
        </ul>
      </section>
    </div>
  );
}

export function LeadDrawer({ businessId, searchId, onClose, onChanged }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !document.querySelector('.modal') && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (!businessId) return null;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Lead details"><LeadDetail businessId={businessId} searchId={searchId} onClose={onClose} onChanged={onChanged} /></aside>
    </>
  );
}
