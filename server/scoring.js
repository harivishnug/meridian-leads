// Lead qualification: a 0–100 score built from six weighted dimensions, with the reasons behind it.
import { DEFAULT_WEIGHTS, DIMENSIONS, classify, platformLabel } from '../shared/constants.js';
import { industryFit } from '../shared/taxonomy.js';
import { activitySignals, RECENT_DAYS } from './signals.js';

const clamp = (v) => Math.max(0, Math.min(1, v));
// Lower-case a sentence start for use mid-sentence, leaving proper nouns and acronyms alone.
const lc = (s) => (/^(Facebook|Instagram|LinkedIn|YouTube|TikTok|X |Pinterest|Google|OpenStreetMap|[A-Z]{2,})/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
const SOURCE = { osm: 'OpenStreetMap', overture: 'Overture Maps', serpapi: 'Google', serper: 'Google' };
// Where a rating came from, as it should read in a sentence.
const RATING_FROM = { serpapi: 'Google', serper: 'Google', website: 'self-published' };

/** Signals that a business has been around for a while. Each is tied to observed data. */
export function establishedSignals(b, analysis) {
  const out = [];
  if ((b.review_count || 0) >= 50) out.push(`${b.review_count} reviews accumulated`);
  const oldest = (b.reviews || []).map((r) => Date.parse(r.publishedAt)).filter(Boolean).sort((x, y) => x - y)[0];
  if (oldest && Date.now() - oldest > 2 * 365 * 864e5) out.push(`reviewed as far back as ${new Date(oldest).getFullYear()}`);
  if (b.start_date && /^\d{4}/.test(b.start_date) && new Date().getFullYear() - Number(b.start_date.slice(0, 4)) >= 3) out.push(`operating since ${b.start_date.slice(0, 4)}`);
  const since = analysis?.extracted?.copyrightSince;
  if (since && new Date().getFullYear() - since >= 4) out.push(`website copyright dates from ${since}`);
  return out;
}

/**
 * @param b  business row with JSON columns parsed (social, reviews, analysis)
 * @returns {{score:number, class:string, breakdown:Array, positives:string[], cautions:string[], headline:string, established:string[]}}
 */
export function scoreLead(b, weights = DEFAULT_WEIGHTS) {
  const a = b.analysis || null;
  const f = a?.flags || {};
  const cond = b.site_condition;
  const social = b.social || {};
  const platforms = Object.keys(social);
  const provided = b.rating != null || b.review_count != null;
  const ratingFrom = b.rating_source || (provided ? b.provider : null);
  const selfPublished = ratingFrom === 'website';
  const src = provided ? RATING_FROM[ratingFrom] || 'source' : SOURCE[b.provider] || 'This source';
  const positives = [], cautions = [];
  const dims = {};
  const established = establishedSignals(b, a);

  // 1. Website quality / redesign opportunity
  {
    let v, notes = [];
    if (!b.has_website) {
      v = cond === 'social_only' ? 0.7 : 0.55;
      notes.push(cond === 'social_only' ? 'Uses a social page in place of a website' : 'No website on the listing');
      if (b.review_count == null) { v += 0.1; notes.push('Demand cannot be judged: the source has no review data'); }
      else if (b.review_count >= 50 && (b.rating || 0) >= 4) { v += 0.35; notes.push(`Proven demand (${b.review_count} reviews) with no website to capture it`); }
      else if (b.review_count >= 15) { v += 0.2; notes.push(`Steady customer base (${b.review_count} reviews) without a website`); }
      else if (b.review_count >= 1) v += 0.05;
      else { v -= 0.2; notes.push('No reviews and no website: may have little interest in buying web services'); }
      if (platforms.length) { v += 0.1; notes.push(`Markets online through ${platforms.map(platformLabel).join(', ')}`); }
      if (!b.phone && !platforms.length && !b.review_count) { v -= 0.15; notes.push('Very thin online footprint'); }
      (v >= 0.75 ? positives : cautions).push(notes[0]);
    } else if (cond === 'pending' || cond === 'not_analyzed') { v = 0.4; notes.push('Website not analyzed, so the redesign opportunity is unknown'); }
    else if (cond === 'blocked') { v = 0.35; notes.push('Website could not be analyzed'); }
    // A listed address that does not load is usually an out-of-date listing (lapsed domain, moved site), not a
    // broken website the business would pay to fix. It scores below a site that could not be read: nothing about
    // the business's real website is known, and the rest of the listing may be stale too.
    else if (cond === 'unreachable') {
      v = 0.2;
      notes.push(`The listed website address does not load (${a?.error || 'unreachable'})`, 'Not counted as a redesign opportunity: the listing may be out of date, or the business may have moved to another address');
      cautions.push('Listed website address does not load, so the listing may be out of date');
    }
    else {
      const w = [
        [f.outdated, 0.28, 'Existing website appears outdated'],
        [f.mobileFriendly === false, 0.25, 'Poor mobile usability'],
        [f.https === false, 0.1, 'No working HTTPS'],
        [f.noCta, 0.1, 'No visible quote or contact call to action'],
        [f.noForm, 0.1, 'No quote or contact form'],
        [f.performance === 'slow', 0.1, 'Slow loading'],
        [f.performance === 'average', 0.03, null],
        [f.poorVisual, 0.1, 'Weak visual presentation'],
        [f.brokenLinks === true, 0.07, 'Broken internal links'],
        [f.missingContact, 0.05, 'Contact details hard to find on the site'],
        [f.missingServicePages, 0.05, 'No dedicated service pages'],
        [f.oldCopyright === true, 0.05, `Copyright year is ${a?.extracted?.copyrightYear}`],
      ].filter(([on]) => on);
      v = w.reduce((s, [, pts]) => s + pts, 0);
      for (const [, , label] of w) if (label) { notes.push(label); positives.push(label); }
      if (v < 0.1) { v = 0.08; notes.push('Website is in good shape, so there is little redesign work to sell'); cautions.push('Website is already in good shape'); }
    }
    dims.website = { value: clamp(v), notes };
  }

  // 2. Reputation and review presence
  {
    let v, notes = [];
    if (b.rating == null && b.review_count == null) { v = 0.5; notes.push(`${src} does not provide ratings, so reputation is scored as neutral`); }
    else if (b.review_count === 0) { v = 0.15; notes.push(`No ${src} reviews yet`); cautions.push('No reviews yet'); }
    else {
      const n = b.review_count; // null when a rating is published without a count
      const countF = n == null ? 0.5 : Math.min(1, Math.log10(n + 1) / Math.log10(151));
      const r = b.rating || 0;
      const ratingF = r >= 4.5 ? 1 : r >= 4 ? 0.85 : r >= 3.5 ? 0.6 : r >= 3 ? 0.35 : 0.15;
      v = 0.6 * countF + 0.4 * ratingF;
      const what = selfPublished ? 'reviews shown on its own website' : `${src} reviews`;
      if (n != null) notes.push(`${n} ${n === 1 ? what.replace('reviews', 'review') : what}`);
      notes.push(`${r.toFixed(1)}-star rating`);
      if (selfPublished) { v *= 0.85; notes.push('This rating is the business’s own claim from its website and was not independently checked'); }
      if (n != null && n >= 20) positives.push(`${n} ${what}`);
      if (r >= 4.3) positives.push(`${r.toFixed(1)}-star rating`);
      if (r < 3.5) cautions.push(`Low rating (${r.toFixed(1)}★)`);
      if (n != null && n < 5) cautions.push('Very few reviews');
    }
    dims.reputation = { value: clamp(v), notes };
  }

  // 3. Credibility and establishment
  {
    let v = 0, notes = [];
    if (b.address) { v += 0.2; notes.push('Physical address listed'); } else notes.push('No address listed');
    if (b.phone) v += 0.2;
    if (b.business_status === 'OPERATIONAL') { v += 0.15; notes.push('Listed as operating'); } else if (!b.business_status) v += 0.1;
    if (b.hours) { v += 0.1; notes.push('Opening hours published'); }
    if (established.length) { v += 0.2; notes.push(`Established: ${established.join('; ')}`); positives.push(`Established business (${established[0]})`); }
    v += ((b.completeness || 0) / 100) * 0.15;
    if (b.is_chain) { v *= 0.45; notes.push(`Appears to be part of a chain (${b.chain_evidence || 'brand listing'}): website decisions are usually made centrally`); cautions.push('Likely a chain or franchise location'); }
    dims.credibility = { value: clamp(v), notes };
  }

  // 4. Social media presence and gaps
  {
    let v, notes = [];
    const weakSite = !b.has_website || ['outdated', 'needs_work', 'social_only'].includes(cond);
    if (platforms.length && weakSite) { v = 1; notes.push(`Active on ${platforms.map(platformLabel).join(', ')} while the website lags behind`); if (b.has_website) positives.push(`${platforms.map(platformLabel).join(' and ')} profile available`); }
    else if (platforms.length) { v = cond === 'good' ? 0.5 : 0.7; notes.push(`Profiles found: ${platforms.map(platformLabel).join(', ')}`); }
    else { v = a?.ok ? 0.45 : 0.35; notes.push(a?.ok ? 'No social profiles linked from the website or listing (they may still exist)' : 'No social profiles found on the listing (they may still exist)'); }
    dims.social = { value: clamp(v), notes };
  }

  // 5. Contactability
  {
    let v = 0, notes = [];
    if (b.phone) { v += 0.35; notes.push('Business phone number available'); positives.push('Business phone number available'); } else cautions.push('No phone number found');
    if (b.email) { v += 0.35; notes.push(`Public email address (${b.email_source === 'website' ? 'from the website' : 'from the listing'})`); positives.push('Public email address available'); }
    if (a?.extracted?.hasContactForm) { v += 0.1; notes.push('Website contact form'); }
    const dm = ['facebook', 'instagram'].filter((p) => social[p]);
    if (dm.length) { v += dm.length === 2 ? 0.2 : 0.15; notes.push(`Reachable by ${dm.map(platformLabel).join(' and ')} message`); }
    if (!v) notes.push('No public contact method found');
    dims.contact = { value: clamp(v), notes };
  }

  // 6. Industry and market suitability
  {
    const fit = industryFit(b.industry_id);
    dims.industry = { value: fit, notes: [b.industry_id ? `${b.industry_label || 'Industry'}: ${fit >= 0.9 ? 'strong' : fit >= 0.75 ? 'good' : 'moderate'} fit for custom website work` : 'Found by custom keyword; default suitability applied'] };
  }

  // 7. Marketing activity and buying signals: is the owner active, and already paying for marketing?
  {
    const s = activitySignals(b);
    let v = 0.3;
    const notes = [];
    if (s.marketing) {
      const { ads, analytics, tools } = s.marketing;
      if (ads.length) { v += 0.35; notes.push(`Pays for advertising: ${ads.join(', ')} found on the website`); positives.push(`Already spends on marketing (${ads.join(', ')})`); }
      else if (analytics.length) { v += 0.12; notes.push(`Measures its website traffic (${analytics.join(', ')}); no advertising tag found`); }
      else notes.push('No advertising or analytics tags in the website source');
      if (tools.length) { v += 0.08; notes.push(`Lead tools on the website: ${tools.join(', ').toLowerCase()}`); }
    }
    if (s.reviews) {
      const { recent, atLeast, sample, latestAt } = s.reviews;
      const n = `${recent}${atLeast ? ' or more' : ''} review${recent === 1 && !atLeast ? '' : 's'} in the last ${RECENT_DAYS} days`;
      if (recent >= 3) { v += 0.25; notes.push(`Busy right now: ${n}`); positives.push(`Customers are active now (${n})`); }
      else if (recent >= 1) { v += 0.15; notes.push(`Some recent activity: ${n}`); }
      else if (sample) { v -= 0.1; notes.push(`No reviews in the last ${RECENT_DAYS} days${latestAt ? ` (latest in ${String(latestAt).slice(0, 7)})` : ''}`); cautions.push('No recent reviews: the business may be quiet'); }
    }
    if (s.replies) {
      const { replied, of } = s.replies;
      if (replied / of >= 0.5) { v += 0.2; notes.push(of === 1 ? 'Owner answered the newest review' : `Owner answered ${replied} of the ${of} newest reviews`); positives.push('Owner replies to reviews'); }
      else if (replied) { v += 0.1; notes.push(of === 1 ? 'Owner answered the newest review' : `Owner answered ${replied} of the ${of} newest reviews`); }
      else notes.push(of === 1 ? 'Owner has not answered the newest review' : `Owner has not answered any of the ${of} newest reviews`);
    }
    if (!s.marketing && !s.reviews) { v = 0.4; notes.push(`Not known yet: ${b.has_website ? 'marketing tags are read when the website is analyzed, and ' : ''}recent reviews and owner replies appear once the Google reviews are fetched`); }
    dims.activity = { value: clamp(v), notes };
  }

  const totalWeight = DIMENSIONS.reduce((s, d) => s + (Number(weights[d.id]) || 0), 0) || 1;
  const breakdown = DIMENSIONS.map((d) => {
    const weight = Number(weights[d.id]) || 0;
    const max = Math.round((weight / totalWeight) * 1000) / 10;
    return { id: d.id, label: d.label, max, points: Math.round(dims[d.id].value * max * 10) / 10, notes: dims[d.id].notes };
  });
  let score = Math.round(breakdown.reduce((s, d) => s + d.points, 0));
  if (b.business_status === 'CLOSED_PERMANENTLY') { score = Math.min(score, 10); cautions.unshift('Permanently closed'); }
  else if (b.business_status === 'CLOSED_TEMPORARILY') { score = Math.round(score * 0.7); cautions.unshift('Temporarily closed'); }
  score = Math.max(0, Math.min(100, score));

  const cls = classify(score);
  const lead = positives.slice(0, 3).map(lc);
  const headline = lead.length
    ? `${{ exceptional: 'Exceptional opportunity', high: 'High-potential lead', good: 'Good prospect', moderate: 'Moderate prospect', low: 'Low priority' }[cls]}: ${lead.join(', ')}${cautions.length && score < 60 ? `; but ${lc(cautions[0])}` : ''}.`
    : `Low priority: ${cautions[0] ? lc(cautions[0]) : 'few signals of an opportunity'}.`;
  return { score, class: cls, breakdown, positives: [...new Set(positives)], cautions: [...new Set(cautions)], headline, established };
}
