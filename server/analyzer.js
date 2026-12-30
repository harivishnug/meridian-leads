// Website intelligence: fetches a business homepage (and, if needed, its contact page) and
// produces findings. Every finding is labelled `measured` (observed directly: status codes,
// timings, TLS, tags present) or `heuristic` (an inference from page markup).
import * as cheerio from 'cheerio';
import { AUDIT_USER_AGENT, AUDIT_USER_AGENT_PLAIN } from './config.js';
import { assertPublicUrl, pool, ProviderError } from './http.js';
import { normalizeUrl, socialFromUrl, cleanEmail } from './normalize.js';
import { detectMarketing, readStructuredData, reviewLinkFrom, REVIEW_SITE_LABELS } from './sitedata.js';

const MAX_BYTES = 1_500_000;
const HEADERS = { 'User-Agent': AUDIT_USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'Accept-Language': 'en,*;q=0.5' };
// Some hosts' bot protection resets the connection or answers 5xx when a client says it is a browser
// ("Mozilla/5.0 …") but is not one, yet serves a plainly named agent normally. A refused request is
// therefore tried once more under the plain name, so a live site is not reported as unreachable.
const PLAIN_HEADERS = { ...HEADERS, 'User-Agent': AUDIT_USER_AGENT_PLAIN };
const plainHosts = new Set(); // hosts that only answered the plain agent
const refusedStatus = (status) => status >= 500 || [401, 403, 406, 429].includes(status);
const refusedError = (err) => err.name !== 'TimeoutError' && err.name !== 'AbortError' && /UND_ERR_SOCKET|ECONNRESET|EPIPE/.test(err.cause?.code || err.code || '');

/** One request. Returns the response and the time spent on a refused first attempt (kept out of timings). */
async function request(url, { method, timeoutMs, signal }) {
  const send = (headers) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    return fetch(url, { method, headers, redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  };
  const host = new URL(url).host;
  if (plainHosts.has(host)) return { res: await send(PLAIN_HEADERS), wastedMs: 0 };
  const t0 = performance.now();
  let res = null, error = null;
  try { res = await send(HEADERS); } catch (err) { error = err; }
  if (res && !refusedStatus(res.status)) return { res, wastedMs: 0 };
  if (error && (signal?.aborted || !refusedError(error))) throw error;
  const wastedMs = performance.now() - t0;
  try {
    const again = await send(PLAIN_HEADERS);
    if (!refusedStatus(again.status)) {
      await res?.arrayBuffer().catch(() => {});
      if (plainHosts.size > 5000) plainHosts.clear();
      plainHosts.add(host);
      return { res: again, wastedMs };
    }
    await again.arrayBuffer().catch(() => {});
  } catch { /* the first answer stands */ }
  if (res) return { res, wastedMs: 0 };
  throw error;
}

const CTA_RE = /\b(get|request|free|instant|online)\b.{0,14}\b(quote|estimate|consultation|consult|appointment|callback|call back|inspection|demo)\b|\b(book|schedule|reserve|order)\b.{0,10}\b(now|online|today|appointment|a table|a call|consultation|service|visit)\b|\b(contact us|call us|call now|call today|get in touch|get started|enquire now|enquire|inquire|make an enquiry|request a call|speak to|talk to us|hire us|book now|order now|buy now|shop now|apply now|join now|sign up|start today)\b|\b(angebot anfordern|kontakt aufnehmen|jetzt anfragen|termin (buchen|vereinbaren)|devis gratuit|demander un devis|contactez[- ]nous|prendre rendez[- ]vous|solicitar presupuesto|pedir presupuesto|cont[aá]ctanos|reservar|pe[cç]a (um )?or[cç]amento|fale conosco|richiedi (un )?preventivo|contattaci|prenota|offerte aanvragen|neem contact op)\b/i;
const CONTACT_LINK_RE = /contact|kontakt|contacto|contato|contatti|get-in-touch|reach-us|enquir|inquir|quote|estimate|book|appointment|devis|angebot|presupuesto/i;
const SERVICE_RE = /service|what-we-do|what we do|our-work|our work|solutions|treatments|practice-areas|practice areas|specialt|menu|rooms|products|portfolio|projects|gallery|pricing|leistungen|servicios|prestations|servizi|diensten|servi[cç]os/i;
const PARKED_RE = /(domain (is )?(for sale|parked)|buy this domain|this domain (name )?(is|may be) for sale|parked free|sedoparking|hugedomains|domain has expired|website coming soon|site is under construction|account (has been )?suspended)/i;
const FORM_VENDORS_RE = /jotform|typeform|hsforms|hubspot.*forms|wufoo|docs\.google\.com\/forms|calendly|formstack|cognitoforms|formspree|acuityscheduling|squareup\.com\/appointments|booksy|fresha|setmore|housecallpro|jobber|servicetitan/i;
const FORM_CLASS_RE = /wpcf7|gform_wrapper|elementor-form|wpforms|ninja-forms|formidable|hs-form|contact-form|quote-form|w-form/i;

const BUILDERS = [
  [/wixstatic\.com|static\.parastorage\.com|wix\.com/i, 'Wix'],
  [/squarespace(-cdn)?\.com|static1\.squarespace/i, 'Squarespace'],
  [/cdn\.shopify\.com/i, 'Shopify'],
  [/weebly\.com|editmysite\.com/i, 'Weebly'],
  [/img1\.wsimg\.com|godaddy/i, 'GoDaddy Website Builder'],
  [/webflow\.(com|io)|assets\.website-files\.com/i, 'Webflow'],
  [/dudaone|multiscreensite|cdn-website\.com/i, 'Duda'],
  [/jimdo|jimstatic/i, 'Jimdo'],
  [/wp-content|wp-includes/i, 'WordPress'],
  [/\/sites\/default\/files|drupal/i, 'Drupal'],
  [/\/media\/jui\/|joomla/i, 'Joomla'],
];

async function readCapped(res) {
  const reader = res.body?.getReader();
  if (!reader) return { buf: Buffer.alloc(0), bytes: 0 };
  const chunks = []; let bytes = 0;
  while (bytes < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); bytes += value.length;
  }
  reader.cancel().catch(() => {});
  return { buf: Buffer.concat(chunks), bytes };
}
function decode(buf, contentType) {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'))?.[1] || 'utf-8';
  try { return new TextDecoder(charset).decode(buf); } catch { return buf.toString('utf8'); }
}

/** GET a page following redirects manually so every hop is recorded and checked against SSRF rules. */
async function fetchPage(startUrl, { timeoutMs = 15000, signal = null, method = 'GET' } = {}) {
  const chain = [];
  let url = startUrl;
  let started = performance.now();
  for (let hop = 0; hop < 7; hop++) {
    await assertPublicUrl(url);
    const { res, wastedMs } = await request(url, { method, timeoutMs, signal });
    started += wastedMs;
    const ttfbMs = Math.round(performance.now() - started);
    chain.push({ url, status: res.status });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.arrayBuffer().catch(() => {});
      url = new URL(loc, url).href;
      continue;
    }
    if (method === 'HEAD') { await res.arrayBuffer().catch(() => {}); return { chain, finalUrl: url, status: res.status, headers: res.headers, html: '', ttfbMs, loadMs: ttfbMs, bytes: 0 }; }
    const { buf, bytes } = await readCapped(res);
    const contentType = res.headers.get('content-type') || '';
    return { chain, finalUrl: url, status: res.status, headers: res.headers, contentType, html: /html|xml|text\/plain|^$/i.test(contentType) ? decode(buf, contentType) : '', ttfbMs, loadMs: Math.round(performance.now() - started), bytes };
  }
  throw new ProviderError('Too many redirects', { code: 'redirect_loop' });
}

const robotsCache = new Map();
/** True when robots.txt disallows the whole site for all agents (or for this audit agent). */
async function disallowedByRobots(origin, signal) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  let blocked = false;
  try {
    const r = await fetchPage(`${origin}/robots.txt`, { timeoutMs: 6000, signal });
    if (r.status === 200 && r.html && !/<html/i.test(r.html.slice(0, 500))) {
      let applies = false;
      for (const raw of r.html.split('\n')) {
        const line = raw.split('#')[0].trim();
        const m = /^(user-agent|disallow|allow)\s*:\s*(.*)$/i.exec(line);
        if (!m) continue;
        const [, k, v] = m;
        if (/user-agent/i.test(k)) applies = v === '*' || /meridiansiteaudit/i.test(v);
        else if (applies && /^disallow$/i.test(k) && v.trim() === '/') blocked = true;
        else if (applies && /^allow$/i.test(k) && v.trim() === '/') blocked = false;
      }
    }
  } catch { /* no robots.txt, or unreachable: the main fetch decides */ }
  if (robotsCache.size > 2000) robotsCache.clear();
  robotsCache.set(origin, blocked);
  return blocked;
}

const errText = (err) => {
  const code = err.cause?.code || err.code || '';
  if (err.name === 'TimeoutError' || /timeout/i.test(code)) return 'The server did not respond within 15 seconds';
  if (code === 'dns' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'The domain does not resolve (DNS lookup failed)';
  if (code === 'ECONNREFUSED') return 'The server refused the connection';
  if (/CERT|SSL|TLS|ERR_TLS|UNABLE_TO_VERIFY|DEPTH_ZERO|ALTNAME/i.test(code + err.message)) return `TLS certificate problem (${code || err.message})`;
  if (code === 'blocked_url') return 'The address points to a private or invalid host';
  if (code === 'redirect_loop') return 'The site redirects in a loop';
  return `Connection failed (${code || err.message})`;
};

function failed(url, started, error, extra = {}) {
  return {
    url, finalUrl: null, fetchedAt: new Date().toISOString(), ok: false, error, durationMs: Math.round(performance.now() - started),
    condition: extra.condition || 'unreachable',
    flags: { reachable: extra.condition === 'blocked' ? null : false, redirects: null, https: null, mobileFriendly: null, performance: null, outdated: null, brokenLinks: null, missingContact: null, noCta: null, noForm: null, poorVisual: null, missingServicePages: null, oldCopyright: null },
    summary: {}, measured: extra.measured || {},
    findings: [{ key: 'availability', label: 'Availability', verdict: extra.condition === 'blocked' ? 'unknown' : 'bad', method: 'measured', detail: error }],
    extracted: { emails: [], social: {}, hasContactForm: null },
    weaknesses: extra.condition === 'blocked' ? [] : ['The website does not load'],
    recommendations: extra.condition === 'blocked' ? [] : ['Restore or replace the website: visitors currently get an error instead of the business'],
  };
}

function detectForm($) {
  let found = null;
  $('form').each((_, el) => {
    const f = $(el);
    if (f.attr('role') === 'search' || f.find('input[type=search]').length || /search/i.test(`${f.attr('action') || ''} ${f.attr('class') || ''} ${f.attr('id') || ''}`)) return;
    const fields = f.find('input[type=text], input[type=email], input[type=tel], input:not([type]), textarea, select').length;
    if (f.find('input[type=password]').length) return;
    if (f.find('textarea').length || fields >= 2 || (fields >= 1 && f.find('input[type=email], input[type=tel]').length)) found = found || 'an HTML form with contact fields';
  });
  if (!found) {
    const vendor = $('iframe[src], script[src], a[href]').toArray().map((el) => $(el).attr('src') || $(el).attr('href') || '').find((s) => FORM_VENDORS_RE.test(s));
    if (vendor) found = `an embedded form or booking tool (${new URL(vendor, 'https://x').hostname})`;
  }
  if (!found && $('[class]').toArray().some((el) => FORM_CLASS_RE.test($(el).attr('class')))) found = 'a form component rendered by the site builder';
  return found;
}

/**
 * Analyse a business website.
 * @param {string} rawUrl
 * @param {{checkBrokenLinks?: boolean, respectRobots?: boolean, psi?: ((url:string)=>Promise<object>)|null, signal?: AbortSignal}} opts
 */
export async function analyzeWebsite(rawUrl, { checkBrokenLinks = true, respectRobots = true, psi = null, signal = null } = {}) {
  const started = performance.now();
  const norm = normalizeUrl(rawUrl);
  if (!norm) return failed(rawUrl, started, 'The listing’s website address is not a valid URL');
  const year = new Date().getFullYear();

  let page;
  try {
    const origin = new URL(norm.url).origin;
    if (respectRobots && await disallowedByRobots(origin, signal)) return failed(norm.url, started, 'robots.txt asks automated tools not to read this site, so it was not analyzed', { condition: 'blocked' });
    try { page = await fetchPage(norm.url, { signal }); } catch (err) {
      if (signal?.aborted) throw err;
      // An https listing whose TLS is broken may still serve http; that is itself a finding.
      if (norm.url.startsWith('https://')) page = await fetchPage(norm.url.replace(/^https:/, 'http:'), { signal }).then((p) => ({ ...p, tlsError: errText(err) }));
      else throw err;
    }
  } catch (err) {
    if (signal?.aborted) throw new ProviderError('Cancelled', { code: 'cancelled' });
    return failed(norm.url, started, errText(err));
  }

  const measured = { statusCode: page.status, redirectChain: page.chain, ttfbMs: page.ttfbMs, loadMs: page.loadMs, htmlBytes: page.bytes };
  if ([401, 403, 406, 429, 503].includes(page.status)) return failed(norm.url, started, `The site refused automated access (HTTP ${page.status}), so it could not be assessed`, { condition: 'blocked', measured });
  if (page.status >= 400) return failed(norm.url, started, `The homepage returns HTTP ${page.status}`, { measured });
  const finalSocial = socialFromUrl(page.finalUrl);
  if (finalSocial) return { ...failed(norm.url, started, `The address redirects to a ${finalSocial.platform} page rather than a website`, { condition: 'social_only', measured }), socialOnly: finalSocial, extracted: { emails: [], social: { [finalSocial.platform]: finalSocial.url }, hasContactForm: null }, weaknesses: [], recommendations: [] };
  if (!page.html || page.html.length < 40) return failed(norm.url, started, page.contentType && !/html/i.test(page.contentType) ? `The address serves ${page.contentType.split(';')[0]}, not a web page` : 'The homepage is empty', { measured });

  const $ = cheerio.load(page.html);
  const final = new URL(page.finalUrl);
  const siteDomain = final.hostname.replace(/^www\./, '');
  const html = page.html;
  const text = $('body').clone().find('script, style, noscript, template').remove().end().text().replace(/\s+/g, ' ').trim();
  const findings = [];
  const add = (key, label, verdict, method, detail) => findings.push({ key, label, verdict, method, detail });

  if (PARKED_RE.test(text.slice(0, 3000)) && text.length < 2500) {
    return failed(norm.url, started, 'The domain shows a parked, suspended or “coming soon” page instead of a business website', { measured });
  }

  // ---- availability, redirects, TLS (measured) ----
  add('availability', 'Availability', 'good', 'measured', `Homepage responded HTTP ${page.status} in ${page.loadMs} ms`);
  const hops = page.chain.length - 1;
  const offsite = normalizeUrl(page.finalUrl)?.domain !== norm.domain;
  const trivialRedirect = hops > 0 && !offsite && page.chain.every((h) => new URL(h.url).hostname.replace(/^www\./, '') === norm.domain);
  add('redirects', 'Redirects', hops === 0 || trivialRedirect ? 'good' : offsite ? 'warn' : 'good', 'measured',
    hops === 0 ? 'No redirects' : `${hops} redirect${hops > 1 ? 's' : ''}: ${page.chain.map((h) => new URL(h.url).host).filter((h, i, a) => a.indexOf(h) === i).join(' → ')}${offsite ? ' (ends on a different domain)' : ''}`);
  const https = final.protocol === 'https:' && !page.tlsError;
  let httpsAvailable = https;
  if (!https && !page.tlsError) {
    try { const probe = await fetchPage(`https://${final.host}/`, { timeoutMs: 7000, signal, method: 'HEAD' }); httpsAvailable = probe.status < 500; } catch { httpsAvailable = false; }
  }
  add('ssl', 'SSL / HTTPS', https ? 'good' : 'bad', 'measured', https ? 'Served over HTTPS with a valid certificate' : page.tlsError ? `HTTPS fails: ${page.tlsError}; the site only loads over insecure HTTP` : httpsAvailable ? 'HTTPS works but visitors are not redirected to it; the site loads over insecure HTTP' : 'No HTTPS: browsers mark the site “Not secure”');

  // ---- metadata (measured) ----
  const title = $('head title').first().text().trim();
  const description = $('meta[name="description"]').attr('content')?.trim() || '';
  const viewport = $('meta[name="viewport"]').attr('content') || '';
  const generator = $('meta[name="generator"]').attr('content') || '';
  const h1s = $('h1').length;
  const assets = $('script[src], link[href], img[src]').toArray().map((el) => $(el).attr('src') || $(el).attr('href') || '').join(' ');
  const platform = BUILDERS.find(([re]) => re.test(assets) || re.test(generator))?.[1] || (generator ? generator.split(/[ ,;]/)[0] : null);
  const ldTypes = $('script[type="application/ld+json"]').toArray().map((el) => /"@type"\s*:\s*"([^"]+)"/.exec($(el).html() || '')?.[1]).filter(Boolean);
  const imgs = $('img').length;
  const imgsNoAlt = $('img').filter((_, el) => !($(el).attr('alt') || '').trim()).length;

  // ---- mobile (heuristic on measured markup) ----
  const hasViewport = /width\s*=\s*device-width/i.test(viewport);
  const responsiveHints = /@media[^{]*\((max|min)-width/i.test(html) || /bootstrap|tailwind|foundation|elementor|wp-block|w-nav|sqs-|wixui/i.test(html.slice(0, 200000));
  const mobileFriendly = hasViewport;
  add('mobile', 'Mobile experience', mobileFriendly ? 'good' : 'bad', 'heuristic', hasViewport
    ? `Declares a responsive viewport (${viewport.slice(0, 60)})${responsiveHints ? ' and uses responsive styles' : ''}`
    : 'No responsive viewport tag: phones render the desktop layout zoomed out');

  // ---- outdated design signals (heuristic) ----
  const strong = [], weak = [];
  if (!hasViewport) strong.push('no mobile viewport tag');
  if ($('frameset, frame').length) strong.push('built with HTML frames');
  if ($('object[classid], embed[src$=".swf"], object[data$=".swf"]').length) strong.push('embeds Flash content');
  const tables = $('table').length, nested = $('table table').length, divs = $('div').length;
  const tableLayout = (tables >= 3 && nested > 0) || (tables >= 2 && divs < 10);
  if (tableLayout) strong.push(`table-based page layout (${tables} tables${nested ? ', nested' : ''})`);
  if (/frontpage|golive|netobjects|pagemill|iweb|publisher/i.test(generator)) strong.push(`made with ${generator}`);
  const deprecated = $('font, center, marquee, blink').length;
  if (deprecated) weak.push(`${deprecated} deprecated tag${deprecated > 1 ? 's' : ''} (font/center/marquee)`);
  if (/<!DOCTYPE[^>]+(XHTML 1\.0 Transitional|HTML 4\.0|HTML 4\.01|HTML 3)/i.test(html.slice(0, 500))) weak.push('pre-HTML5 doctype');
  else if (!/<!DOCTYPE/i.test(html.slice(0, 500))) weak.push('no doctype declaration');
  const jq = /jquery[-./]?(?:v)?(1\.\d+(?:\.\d+)?|2\.\d+(?:\.\d+)?)(?:\.min)?\.js/i.exec(assets);
  if (jq) weak.push(`jQuery ${jq[1]} (released before 2017)`);
  const wpVer = /WordPress (\d+)\.(\d+)/i.exec(generator);
  if (wpVer && Number(wpVer[1]) < 6) weak.push(`WordPress ${wpVer[1]}.${wpVer[2]} (several major versions behind)`);
  if ($('[bgcolor], [background], td[align], table[cellpadding]').length > 3) weak.push('presentational HTML attributes (bgcolor, cellpadding)');
  if (!https) weak.push('no HTTPS');
  const lastMod = Date.parse(page.headers.get('last-modified') || '');
  if (lastMod && Date.now() - lastMod > 3 * 365 * 864e5) weak.push(`homepage file last modified ${new Date(lastMod).getFullYear()}`);

  const years = [...text.matchAll(/(?:©|\(c\)|copyright)\s*(?:by\s+)?[^\d]{0,40}?((?:19|20)\d{2})(?:\s*[-–—]\s*((?:19|20)\d{2}))?/gi)]
    .flatMap((m) => [Number(m[1]), m[2] ? Number(m[2]) : null]).filter((y) => y && y >= 1995 && y <= year + 1);
  const copyrightYear = years.length ? Math.max(...years) : null;
  const copyrightSince = years.length ? Math.min(...years) : null;
  const oldCopyright = copyrightYear == null ? null : copyrightYear <= year - 2;
  if (oldCopyright) weak.push(`footer copyright says ${copyrightYear}`);
  const outdatedPts = strong.length * 2 + weak.length;
  const outdated = outdatedPts >= 3;
  add('design', 'Design currency', outdated ? 'bad' : outdatedPts > 0 ? 'warn' : 'good', 'heuristic', outdatedPts
    ? `${outdated ? 'Appears outdated' : 'Some dated signs'}: ${[...strong, ...weak].join('; ')}`
    : 'No dated markup signals found (modern doctype, responsive viewport, current libraries). Visual taste is not judged.');
  add('copyright', 'Copyright year', oldCopyright == null ? 'unknown' : oldCopyright ? 'warn' : 'good', 'measured', copyrightYear ? `Footer shows © ${copyrightSince !== copyrightYear ? `${copyrightSince}–` : ''}${copyrightYear}` : 'No copyright year found on the homepage');

  // ---- links ----
  const links = $('a[href]').toArray().map((el) => ({ href: ($(el).attr('href') || '').trim(), text: $(el).text().replace(/\s+/g, ' ').trim() || $(el).find('img').attr('alt') || $(el).attr('aria-label') || $(el).attr('title') || '' }));
  const internal = new Map();
  const social = {};
  const reviewLinks = {};
  const emails = new Set();
  let telLink = null;
  for (const l of links) {
    if (/^mailto:/i.test(l.href)) { const e = cleanEmail(l.href); if (e) emails.add(e); continue; }
    if (/^tel:/i.test(l.href)) { telLink = telLink || l.href.slice(4).trim(); continue; }
    if (/^(javascript:|#|sms:|whatsapp:|data:)/i.test(l.href) || !l.href) continue;
    let u; try { u = new URL(l.href, page.finalUrl); } catch { continue; }
    const s = socialFromUrl(u.href);
    if (s) { if (!social[s.platform]) social[s.platform] = s.url; continue; }
    const rl = reviewLinkFrom(u.href);
    if (rl) { if (!reviewLinks[rl.site]) reviewLinks[rl.site] = rl.url; continue; }
    if (u.hostname.replace(/^www\./, '') === siteDomain && /^https?:$/.test(u.protocol)) {
      u.hash = '';
      const key = u.pathname.replace(/\/+$/, '') + u.search;
      if (key && key !== final.pathname.replace(/\/+$/, '') && !internal.has(key)) internal.set(key, { url: u.href, text: l.text });
    }
  }
  const structured = readStructuredData($);
  for (const href of structured.sameAs) {
    const s = socialFromUrl(href);
    if (s) { if (!social[s.platform]) social[s.platform] = s.url; continue; }
    const rl = reviewLinkFrom(href);
    if (rl && !reviewLinks[rl.site]) reviewLinks[rl.site] = rl.url;
  }
  for (const m of text.matchAll(/[a-z0-9._%+-]{2,40}@[a-z0-9.-]{2,60}\.[a-z]{2,10}/gi)) { const e = cleanEmail(m[0]); if (e && emails.size < 6) emails.add(e); }
  const emailList = [...emails].sort((a, b) => Number(b.endsWith(siteDomain)) - Number(a.endsWith(siteDomain))).slice(0, 3);
  const phoneInText = /(?:\+|\b00)?\d[\d\s().\-]{8,16}\d\b/.exec(text.replace(/\b(19|20)\d{2}\s*[-–]\s*(19|20)\d{2}\b/g, ''));
  const hasPhone = Boolean(telLink || (phoneInText && phoneInText[0].replace(/\D/g, '').length >= 8));
  const missingContact = !hasPhone && emailList.length === 0;
  add('contact', 'Contact details', missingContact ? 'bad' : hasPhone && emailList.length ? 'good' : 'warn', 'heuristic', missingContact
    ? 'No phone number or email address is visible on the homepage'
    : [telLink ? `tap-to-call link (${telLink})` : hasPhone ? 'phone number in page text (not tap-to-call)' : 'no phone number visible', emailList.length ? `email ${emailList[0]}` : 'no email address visible'].join('; '));

  // ---- call to action (heuristic) ----
  const ctaCandidates = [...links.map((l) => l.text), ...$('button, input[type=submit], input[type=button], [role=button]').toArray().map((el) => $(el).text().trim() || $(el).attr('value') || '')].filter((t) => t && t.length < 60);
  const cta = ctaCandidates.find((t) => CTA_RE.test(t));
  add('cta', 'Call to action', cta ? 'good' : 'bad', 'heuristic', cta ? `Found “${cta.slice(0, 50)}”` : 'No quote, booking or contact prompt found among the homepage’s buttons and links');

  // ---- forms (heuristic; may fetch the contact page) ----
  let form = detectForm($), formWhere = 'homepage';
  const contactLink = [...internal.values()].find((l) => CONTACT_LINK_RE.test(l.text) || CONTACT_LINK_RE.test(new URL(l.url).pathname));
  if (!form && contactLink) {
    try {
      const cp = await fetchPage(contactLink.url, { timeoutMs: 10000, signal });
      if (cp.status < 400 && cp.html) {
        const $c = cheerio.load(cp.html);
        form = detectForm($c); formWhere = `contact page (${new URL(contactLink.url).pathname})`;
        $c('a[href^="mailto:"]').each((_, el) => { const e = cleanEmail($c(el).attr('href')); if (e && !emailList.includes(e) && emailList.length < 3) emailList.push(e); });
        $c('a[href]').each((_, el) => {
          const href = $c(el).attr('href');
          const s = socialFromUrl(href);
          if (s) { if (!social[s.platform]) social[s.platform] = s.url; return; }
          const rl = reviewLinkFrom(href);
          if (rl && !reviewLinks[rl.site]) reviewLinks[rl.site] = rl.url;
        });
      }
    } catch { /* contact page unavailable: treated as no form found */ }
  }
  add('form', 'Quote / contact form', form ? 'good' : 'bad', 'heuristic', form ? `Found ${form} on the ${formWhere}` : `No enquiry form found on the homepage${contactLink ? ' or contact page' : ''} (forms injected purely by scripts can be missed)`);

  // ---- service pages & navigation (heuristic) ----
  const servicePages = [...internal.entries()].filter(([path, l]) => SERVICE_RE.test(l.text) || SERVICE_RE.test(path));
  const missingServicePages = servicePages.length === 0 && internal.size < 5;
  add('services', 'Service pages', servicePages.length ? 'good' : missingServicePages ? 'bad' : 'warn', 'heuristic', servicePages.length
    ? `${servicePages.length} service-related page${servicePages.length > 1 ? 's' : ''} linked (e.g. ${servicePages.slice(0, 3).map(([p]) => p).join(', ')})`
    : missingServicePages ? `Only ${internal.size} internal page${internal.size === 1 ? '' : 's'} linked and none describe services` : `${internal.size} internal pages linked, none clearly about services`);
  const navLinks = $('nav a, header a, [role=navigation] a, [class*=menu] a, [class*=nav] a, [id*=menu] a, [id*=nav] a').length;
  add('navigation', 'Navigation', navLinks >= 3 && navLinks <= 60 ? 'good' : 'warn', 'heuristic', navLinks === 0 ? 'No navigation menu detected in the markup' : navLinks < 3 ? `Minimal navigation (${navLinks} links)` : navLinks > 60 ? `Very large navigation (${navLinks} links)` : `${navLinks} navigation links, ${internal.size} distinct internal pages`);

  // ---- visual presentation (heuristic) ----
  const visual = [];
  const sheets = $('link[rel~="stylesheet"]').length + $('style').length;
  if (!sheets) visual.push('no stylesheet at all', 'unstyled page');
  if (imgs === 0 && !/background(-image)?\s*:\s*url/i.test(html)) visual.push('no images');
  if (text.length < 400) visual.push(`very little text (${text.length} characters)`);
  if (tableLayout) visual.push('table-based layout');
  if (!$('link[rel~="icon"], link[rel="shortcut icon"]').length && !$('meta[property="og:image"]').length) visual.push('no favicon or share image');
  if (deprecated > 2) visual.push('inline font and centering tags');
  if (outdated) visual.push('dated markup overall');
  const poorVisual = visual.length >= 3;
  add('visual', 'Visual presentation', poorVisual ? 'bad' : visual.length ? 'warn' : 'good', 'heuristic', visual.length ? `${poorVisual ? 'Likely poor' : 'Minor gaps'}: ${visual.join('; ')}` : `Styled page with ${imgs} image${imgs === 1 ? '' : 's'} and ${sheets} stylesheet${sheets === 1 ? '' : 's'}. Inferred from markup, not from a rendered screenshot.`);

  // ---- reputation published on the site (measured) ----
  const published = structured.rating;
  const reviewSites = Object.keys(reviewLinks).map((k) => REVIEW_SITE_LABELS[k]);
  if (published || reviewSites.length) {
    add('reputation', 'Reviews shown on the site', 'good', 'measured', [
      published ? `Page markup states a ${published.value}-star rating${published.count != null ? ` from ${published.count} reviews` : ''} (the business’s own claim)` : null,
      reviewSites.length ? `links to its ${reviewSites.join(', ')} profile${reviewSites.length > 1 ? 's' : ''}` : null,
    ].filter(Boolean).join('; '));
  }

  // ---- marketing and tracking tags (measured) ----
  const marketing = detectMarketing(html);
  const tagNames = [...marketing.ads, ...marketing.analytics, ...marketing.tools];
  add('marketing', 'Marketing and tracking tags', tagNames.length ? 'good' : 'unknown', 'measured', tagNames.length
    ? `${marketing.ads.length ? `Advertising: ${marketing.ads.join(', ')}. ` : ''}${marketing.analytics.length ? `Analytics: ${marketing.analytics.join(', ')}. ` : ''}${marketing.tools.length ? `Lead tools: ${marketing.tools.join(', ')}. ` : ''}${marketing.ads.length ? 'The business is paying to bring visitors to this site.' : 'No advertising tag is in the page source.'}`
    : 'None in the homepage source. Tags loaded through a tag manager cannot be seen this way.');
  const whatsapp = links.map((l) => l.href).find((h) => /^whatsapp:|^https?:\/\/(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com)\//i.test(h)) || null;

  // ---- SEO basics (measured) ----
  const seoIssues = [];
  if (!title) seoIssues.push('no page title'); else if (title.length < 15) seoIssues.push(`short title (“${title}”)`);
  if (!description) seoIssues.push('no meta description');
  if (h1s === 0) seoIssues.push('no H1 heading'); else if (h1s > 2) seoIssues.push(`${h1s} H1 headings`);
  if (!$('html').attr('lang')) seoIssues.push('no language attribute');
  if (imgs > 3 && imgsNoAlt / imgs > 0.5) seoIssues.push(`${imgsNoAlt} of ${imgs} images lack alt text`);
  if (!ldTypes.length) seoIssues.push('no structured data (schema.org)');
  add('seo', 'SEO basics', seoIssues.length >= 3 ? 'bad' : seoIssues.length ? 'warn' : 'good', 'measured', seoIssues.length ? `Gaps: ${seoIssues.join('; ')}` : `Title, description, H1, language and structured data (${ldTypes[0]}) are present`);

  // ---- broken links (measured, sampled) ----
  let brokenLinks = null;
  if (checkBrokenLinks && internal.size) {
    const sample = [...internal.values()].filter((l) => !/\.(pdf|jpe?g|png|gif|zip|docx?|xlsx?|mp4)$/i.test(l.url)).slice(0, 8);
    const broken = [];
    await pool(sample, 4, async (l) => {
      try {
        let r = await fetchPage(l.url, { timeoutMs: 8000, signal, method: 'HEAD' });
        if ([405, 501, 400, 403].includes(r.status)) r = await fetchPage(l.url, { timeoutMs: 8000, signal });
        if (r.status === 404 || r.status === 410 || r.status >= 500) broken.push({ url: l.url, status: r.status });
      } catch (err) { if (!signal?.aborted && /ENOTFOUND|ECONNREFUSED/.test(err.cause?.code || '')) broken.push({ url: l.url, status: 'no response' }); }
    });
    measured.linksChecked = sample.length; measured.brokenLinks = broken;
    brokenLinks = broken.length > 0;
    add('links', 'Broken links', brokenLinks ? 'bad' : 'good', 'measured', brokenLinks ? `${broken.length} of ${sample.length} sampled internal links fail: ${broken.slice(0, 3).map((b) => `${new URL(b.url).pathname} (${b.status})`).join(', ')}` : `${sample.length} sampled internal links all load`);
  } else add('links', 'Broken links', 'unknown', 'measured', checkBrokenLinks ? 'No internal links to check' : 'Link checking is switched off in Settings');

  // ---- performance (measured) ----
  let performanceBand, perfDetail, psiResult = null;
  if (psi) { try { psiResult = await psi(page.finalUrl); } catch (err) { measured.psiError = err.message; } }
  if (psiResult?.score != null) {
    measured.psi = psiResult;
    performanceBand = psiResult.score >= 75 ? 'fast' : psiResult.score >= 50 ? 'average' : 'slow';
    perfDetail = `PageSpeed Insights mobile score ${psiResult.score}/100${psiResult.lcpMs ? `, largest contentful paint ${(psiResult.lcpMs / 1000).toFixed(1)} s` : ''}`;
  } else {
    performanceBand = page.loadMs < 1200 ? 'fast' : page.loadMs < 3000 ? 'average' : 'slow';
    perfDetail = `HTML delivered in ${page.loadMs} ms (first byte ${page.ttfbMs} ms, ${Math.round(page.bytes / 1024)} KB), measured from the server. Images and scripts are not included${measured.psiError ? `; PageSpeed Insights failed: ${measured.psiError}` : ''}.`;
  }
  add('performance', 'Loading performance', performanceBand === 'fast' ? 'good' : performanceBand === 'average' ? 'warn' : 'bad', 'measured', perfDetail);

  // ---- roll-up ----
  const flags = { reachable: true, redirects: hops > 0 && !trivialRedirect, https, mobileFriendly, performance: performanceBand, outdated, brokenLinks, missingContact, noCta: !cta, noForm: !form, poorVisual, missingServicePages, oldCopyright };
  const issues = [!mobileFriendly, !cta, !form, performanceBand === 'slow', !https, brokenLinks === true, missingContact, missingServicePages, oldCopyright === true, poorVisual].filter(Boolean).length;
  const condition = outdated ? 'outdated' : (issues >= 2 || !mobileFriendly || !https) ? 'needs_work' : 'good';

  const weaknesses = [], recommendations = [];
  const weak2 = (cond, w, r) => { if (cond) { weaknesses.push(w); recommendations.push(r); } };
  weak2(outdated, `Dated build (${[...strong, ...weak].slice(0, 3).join(', ')})`, 'Redesign on a modern, responsive foundation');
  weak2(!mobileFriendly, 'Not mobile-friendly', 'Make the site responsive so it works on phones, where most local searches happen');
  weak2(!https, 'No working HTTPS', 'Install an SSL certificate and redirect all traffic to HTTPS');
  weak2(!cta, 'No clear call to action', 'Add a prominent primary action such as “Request a quote” at the top of the homepage');
  weak2(!form, 'No quote or contact form', 'Add a short enquiry form so visitors can ask for a quote without phoning');
  weak2(performanceBand === 'slow', 'Slow to load', 'Speed up loading: compress images, enable caching, trim heavy scripts');
  weak2(brokenLinks === true, `${measured.brokenLinks?.length || ''} broken internal link${measured.brokenLinks?.length === 1 ? '' : 's'}`.trim(), 'Fix or remove the links that lead to error pages');
  weak2(missingContact, 'Contact details hard to find', 'Show the phone number and email in the header and footer of every page');
  weak2(missingServicePages, 'No dedicated service pages', 'Add a page per service to explain the offer and rank for local searches');
  weak2(oldCopyright === true, `Footer still says © ${copyrightYear}`, 'Refresh the content so the site looks actively maintained');
  weak2(poorVisual && !outdated, 'Weak visual presentation', 'Introduce consistent styling, photography and branding');
  weak2(seoIssues.length >= 3, `SEO basics missing (${seoIssues.slice(0, 2).join(', ')})`, 'Add page titles, meta descriptions and structured data for local search');

  return {
    url: norm.url, finalUrl: page.finalUrl, fetchedAt: new Date().toISOString(), ok: true, error: null, durationMs: Math.round(performance.now() - started),
    condition, flags, measured, findings,
    summary: {
      design: outdated ? 'Outdated' : outdatedPts ? 'Dated signs' : 'Current',
      mobile: mobileFriendly ? 'Good' : 'Poor',
      cta: cta ? 'Present' : 'Missing',
      form: form ? 'Present' : 'Missing',
      servicePages: servicePages.length ? 'Available' : 'Missing',
      ssl: https ? 'Enabled' : 'Missing',
      performance: { fast: 'Fast', average: 'Average', slow: 'Needs improvement' }[performanceBand],
    },
    extracted: { title: title.slice(0, 200), description: description.slice(0, 300), platform, emails: emailList, social, reviewLinks, rating: published, hasContactForm: Boolean(form), hasPhone, copyrightYear, copyrightSince, internalPages: internal.size, marketing, whatsapp },
    weaknesses, recommendations,
  };
}
