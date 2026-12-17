// Outreach drafts built only from facts recorded for the business. Nothing here is sent anywhere:
// the user edits, copies, and sends from their own mail or social account.
import { platformLabel } from '../shared/constants.js';

const lc = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const joinAnd = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

/** Observations phrased for a business owner, strongest first. Each maps to a recorded finding. */
function observations(b) {
  const a = b.analysis, f = a?.flags || {}, out = [];
  const add = (id, text, fix) => out.push({ id, text, fix });
  if (!b.hasWebsite && b.siteCondition === 'social_only') {
    const p = Object.keys(b.social)[0];
    add('social_only', `your ${platformLabel(p)} page is doing the job of a website`, 'a simple site of your own that shows up in Google and that you fully control');
  } else if (!b.hasWebsite) {
    add('no_site', `I couldn’t find a website for ${b.name}`, 'a clean, fast site where customers can see your work and get in touch');
  } else if (b.siteCondition === 'unreachable') {
    add('down', `your website (${b.websiteDomain}) wasn’t loading when I checked`, 'getting a working site back online');
  } else if (a?.ok) {
    if (f.mobileFriendly === false) add('mobile', 'the site isn’t set up for phones, so mobile visitors get a zoomed-out desktop page', 'a mobile-friendly layout');
    if (f.noCta) add('cta', 'there’s no clear button to request a quote or get in touch', 'a clear quote-request section');
    if (f.noForm && !f.noCta) add('form', 'there’s no form for people to send an enquiry', 'a short enquiry form');
    if (f.https === false) add('https', 'browsers flag the site as “Not secure” because it doesn’t use HTTPS', 'a secure (HTTPS) setup');
    if (f.performance === 'slow') add('slow', `the homepage took about ${(a.measured.loadMs / 1000).toFixed(1)} seconds just to respond`, 'faster loading');
    if (f.brokenLinks === true) add('links', `${a.measured.brokenLinks.length === 1 ? 'one link leads' : `${a.measured.brokenLinks.length} links lead`} to an error page`, 'fixing the broken links');
    if (f.oldCopyright === true) add('copyright', `the footer still shows © ${a.extracted.copyrightYear}`, 'a content refresh');
    if (f.outdated && !out.some((o) => o.id === 'mobile')) add('dated', 'the site looks like it was built quite a few years ago', 'a modern redesign');
    if (f.missingServicePages) add('services', 'your services don’t have their own pages, which makes them harder to find on Google', 'a page for each service');
    if (f.missingContact) add('contact', 'the phone number and email are hard to find on the homepage', 'contact details on every page');
  }
  return out;
}

// Sources whose ratings and listings come from Google Maps.
const GOOGLE = new Set(['serpapi', 'serper']);

function hook(b) {
  const src = GOOGLE.has(b.ratingSource || b.provider) ? 'Google' : null;
  if (src && b.reviewCount >= 20 && b.rating >= 4.3) return `You clearly look after your customers: ${b.reviewCount} ${src} reviews at ${b.rating.toFixed(1)} stars says a lot.`;
  if (src && b.reviewCount >= 5 && b.rating >= 4) return `Your ${src} reviews (${b.rating.toFixed(1)} stars from ${b.reviewCount}) are great.`;
  return null;
}

export function generateOutreach(b, sender = {}) {
  const obs = observations(b);
  const where = b.city || (b.foundNear ? b.foundNear.split(',')[0].replace(/\s*\(.*\)$/, '') : null);
  const who = `${b.name}${where ? ` in ${where}` : ''}`;
  const me = sender.name || '[Your name]';
  const studio = sender.studio || '[Your studio]';
  const pitch = (sender.pitch || 'I design and build websites for local businesses').replace(/\.$/, '');
  const sign = [me, sender.studio, sender.website, sender.phone].filter(Boolean).join('\n');
  const praise = hook(b);
  const top = obs.slice(0, 2);
  const fixes = joinAnd(top.map((o) => o.fix));
  const noticed = top.length ? `I noticed ${joinAnd(top.map((o) => o.text))}.` : null;
  const generic = !obs.length;

  const angle = generic
    ? b.hasWebsite && b.siteCondition === 'good' ? 'The website is in good shape, so a redesign pitch is weak. Consider offering upkeep, SEO or a specific addition instead, or skip this lead.'
      : 'The website has not been analyzed, so there are no specific findings to mention yet. Analyze the website before reaching out.'
    : `${praise ? 'Open with their reputation, then contrast it with ' : 'Lead with '}${top[0].id === 'no_site' ? 'the missing website' : top[0].id === 'social_only' ? 'relying on a social page instead of a website' : top[0].id === 'down' ? 'the website being down (open it in your own browser first to confirm; the check ran from this server)' : `what the website is missing (${joinAnd(top.map((o) => o.fix))})`}. Offer a few concrete ideas rather than a sales call.`;

  const opening = 'Hi there,';
  const intro = `I came across ${who}${GOOGLE.has(b.provider) ? ' on Google Maps' : ''}.`;
  const offer = generic ? `${pitch}, and I’d be glad to share a few ideas for your site if that’s useful.` : `${pitch}, and I’d be happy to put together a few ideas for ${fixes}, with no obligation.`;

  const coldEmail = {
    subject: generic ? `A quick idea for ${b.name}` : top[0].id === 'no_site' ? `A website for ${b.name}?` : top[0].id === 'down' ? `${b.websiteDomain} isn’t loading` : `A couple of ideas for ${b.websiteDomain || b.name}`,
    body: [opening, [intro, praise].filter(Boolean).join(' '), noticed, offer, 'Would it be worth a quick reply to see them?', `Best,\n${sign || me}`].filter(Boolean).join('\n\n'),
  };
  const followUp = {
    subject: `Re: ${coldEmail.subject}`,
    body: [opening, `Following up on my note from last week${top.length ? ` about ${top[0].id === 'no_site' ? 'a website for the business' : top[0].id === 'down' ? 'the website not loading' : lc(top[0].fix)}` : ''}.`,
      top[1] ? `One more thing I spotted: ${top[1].text}.` : obs[2] ? `One more thing I spotted: ${obs[2].text}.` : null,
      'If now isn’t the right time, no problem at all. If it is, I can send over a short mock-up so you can see what I mean.', `Best,\n${sign || me}`].filter(Boolean).join('\n\n'),
  };
  const dm = (platform) => ({
    body: [`Hi! ${intro.replace('I came across', 'Came across')}${praise && b.reviewCount ? ` Love the reviews (${b.rating.toFixed(1)}★).` : ''}`,
      top[0] ? `I noticed ${top[0].text}.` : null,
      `I run ${studio === '[Your studio]' ? 'a small web design studio' : studio} and would be happy to share ${top[0] ? `a quick idea for ${top[0].fix}` : 'a couple of ideas for your site'}. OK if I send it over${platform === 'instagram' ? ' here' : ''}?`].filter(Boolean).join(' '),
  });
  const audit = {
    body: [`Quick website check for ${b.name}${b.websiteDomain ? ` (${b.websiteDomain})` : ''}`, '',
      ...(obs.length ? obs.slice(0, 5).map((o) => `• ${o.text.charAt(0).toUpperCase() + o.text.slice(1)}.`) : ['• No specific issues recorded yet.']), '',
      obs.length ? `What I’d suggest: ${joinAnd(obs.slice(0, 3).map((o) => o.fix))}.` : null,
      `Happy to walk you through it. ${me}${sender.studio ? `, ${sender.studio}` : ''}`].filter((l) => l !== null).join('\n'),
  };

  return {
    angle,
    findings: obs.map((o) => o.text),
    senderIncomplete: !sender.name,
    channels: {
      email: b.email || null, facebook: b.social?.facebook || null, instagram: b.social?.instagram || null, phone: b.phone || null,
    },
    messages: {
      cold_email: { label: 'Cold email', ...coldEmail },
      follow_up: { label: 'Follow-up email', ...followUp },
      instagram_dm: { label: 'Instagram DM', ...dm('instagram') },
      facebook_message: { label: 'Facebook message', ...dm('facebook') },
      audit: { label: 'Short website audit', ...audit },
    },
  };
}
