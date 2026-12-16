// Overture Maps places: an open dataset of ~70 million businesses (Meta, Microsoft, Foursquare and
// others, released monthly under CDLA-Permissive-2.0). It is published as Parquet files on public
// cloud storage, so there is no account, no key, no card and no shared server to be "at capacity".
// Queried in-process with DuckDB, which reads only the parts of the files that match a bounding box.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { ProviderError } from '../http.js';
import { selectedSubs } from '../../shared/taxonomy.js';
import { boxAround, haversineKm, socialFromUrl } from '../normalize.js';

const BUCKET = 'overturemaps-us-west-2';
const FALLBACK_RELEASE = '2026-11-18.0';
const STATUS = { open: 'OPERATIONAL', temporarily_closed: 'CLOSED_TEMPORARILY', permanently_closed: 'CLOSED_PERMANENTLY' };

// Overture category ("taxonomy.primary") names for each subcategory. A value containing % is a pattern.
// `names` match the business name, for trades that have no category of their own.
const CATS = {
  'home_improvement.remodeling': ['altering_and_remodeling_contractor', 'building_contractor', 'home_improvement_store'],
  'home_improvement.handyman': ['handyman'],
  'home_improvement.kitchen_bath': ['kitchen_and_bath_store', 'cabinet_sales_service', 'countertop_installation'],
  'home_improvement.flooring': ['flooring_contractor', 'flooring_store', 'carpet_store'],
  'home_improvement.windows_doors': ['windows_installation', 'door_sales_service', 'glass_and_mirror_sales_service', 'garage_door_service'],
  'home_improvement.carpentry': ['carpenter'],
  'home_improvement.tiling': ['tiling'],
  'home_improvement.fencing': ['fence_and_gate_sales_service'],
  'painting.residential': ['painting'], 'painting.commercial': ['painting'], 'painting.decorators': ['painting'],
  'roofing.roofers': ['roofing'], 'roofing.gutters': ['gutter_service'],
  'hvac.hvac': ['hvac_service'], 'hvac.chimney': ['chimney_sweep'],
  'plumbing.plumbers': ['plumbing', 'water_heater_installation_repair'], 'plumbing.drain': [],
  'electrical.electricians': ['electrician'], 'electrical.solar': ['solar_installation'],
  'landscaping.landscapers': ['landscaping', 'gardener'], 'landscaping.tree': ['tree_service'], 'landscaping.lawn': ['lawn_service'],
  'landscaping.pools': ['swimming_pool', 'pool_and_hot_tub_service', 'pool_cleaning', 'hot_tub_and_pool_store'],
  'cleaning.house': ['home_cleaning', 'cleaning_service'], 'cleaning.commercial': ['janitorial_service', 'office_cleaning'],
  'cleaning.carpet': ['carpet_cleaning'], 'cleaning.laundry': ['dry_cleaning', 'laundromat', 'laundry_service'], 'cleaning.pest': ['pest_control_service'],
  'pressure_washing.pressure': ['pressure_washing'], 'pressure_washing.window_cleaning': [],
  'construction.builders': ['building_contractor', 'builder', 'contractor', 'building_or_construction_service'],
  'construction.masonry': ['masonry_concrete'], 'construction.metal': ['welder', 'steel_fabricator', 'metal_fabricator', 'sheet_metal_fabricator'], 'construction.scaffolding': [],
  'interior_design.designers': ['interior_design'], 'interior_design.furnishing': ['window_treatment_store', 'furniture_reupholstery'],
  'architecture.architects': ['architect', 'architectural_designer'], 'architecture.surveyors': ['land_surveying', 'civil_engineer', 'structural_engineer'],
  'real_estate.agents': ['real_estate_agent', 'real_estate_service'], 'real_estate.property_mgmt': ['property_management'],
  'dental.dentists': ['dental_clinic', 'general_dentistry', 'cosmetic_dentistry', 'pediatric_dentistry', 'endodontics', 'periodontics'], 'dental.orthodontists': ['orthodontics'],
  'medical.clinics': ['doctors_office', 'family_practice', 'primary_care_or_general_clinic', 'urgent_care_clinic', 'internal_medicine'],
  'medical.physio': ['physical_therapy', 'sports_medicine'], 'medical.chiro': ['chiropractic'],
  'medical.optical': ['optometry', 'eyewear_store', 'vision_or_eye_care_clinic'],
  'medical.mental': ['counseling', 'psychology', 'psychotherapy', 'psychiatry', 'behavioral_or_mental_health_clinic', 'marriage_or_relationship_counseling'],
  'medical.vets': ['veterinarian'],
  'med_spa.medspa': ['medical_spa', 'laser_hair_removal'], 'med_spa.spa': ['spa', 'day_spa', 'massage_therapy', 'health_spa'],
  'med_spa.hair': ['hair_salon', 'barber', 'hair_stylist'], 'med_spa.beauty': ['beauty_salon', 'nail_salon', 'eyelash_service', 'waxing', 'tanning_salon'],
  'med_spa.tattoo': ['tattoo_and_piercing', 'tattoo'],
  'fitness.gyms': ['gym', 'sport_or_fitness_facility'], 'fitness.yoga': ['yoga_studio', 'pilates_studio'],
  'fitness.martial': ['martial_arts_club', 'boxing_class'], 'fitness.dance': ['dance_studio'],
  'restaurants.restaurants': ['%restaurant'], 'restaurants.cafes': ['cafe', 'coffee_shop'],
  'restaurants.bars': ['bar', 'pub', 'sports_bar', 'cocktail_bar', 'dive_bar', 'wine_bar'], 'restaurants.bakeries': ['bakery'], 'restaurants.catering': ['caterer'],
  'hotels.hotels': ['hotel', 'lodging', 'resort'], 'hotels.bnb': ['bed_and_breakfast'], 'hotels.motels': ['motel'], 'hotels.rentals': ['holiday_rental_home', 'rv_park'],
  'automotive.repair': ['automotive_repair', 'automotive_service', 'auto_body_shop', 'transmission_repair', 'truck_repair'],
  'automotive.dealers': ['auto_dealer', 'used_auto_dealer'], 'automotive.tyres': ['tire_dealer_and_repair', 'tire_shop', 'auto_parts_store'],
  'automotive.wash': ['car_wash', 'auto_detailing'], 'automotive.motorcycle': ['motorcycle_repair', 'motorcycle_dealer'],
  'legal.lawyers': ['attorney_or_law_firm', 'legal_service', 'personal_injury_law', 'criminal_defense_law', 'divorce_and_family_law', 'immigration_law', 'business_law', 'employment_law', 'bankruptcy_law', 'estate_planning_law', 'general_litigation', 'wills_trusts_and_probate'],
  'legal.notaries': ['notary_public'],
  'accounting.accountants': ['accountant', 'bookkeeper'], 'accounting.tax': ['tax_service'], 'accounting.financial': ['financial_advising', 'financial_service', 'investment_management_company'],
  'education.driving': ['driving_school'], 'education.language': ['language_school'], 'education.music': ['music_school'],
  'education.tutoring': ['tutoring_service', 'test_preparation', 'vocational_and_technical_school'], 'education.childcare': ['preschool', 'child_care_and_day_care', 'day_care_preschool'],
  'professional.consulting': ['business_consulting'], 'professional.insurance': ['insurance_agency', 'auto_insurance', 'home_and_rental_insurance', 'life_insurance'],
  'professional.it': ['it_service_and_computer_repair', 'it_consultant'], 'professional.marketing': ['marketing_agency', 'advertising_agency', 'internet_marketing_service'],
  'professional.photo': ['photography_service', 'event_photography_service', 'session_photography_service'], 'professional.recruitment': ['employment_agency', 'temp_agency'],
  'professional.travel': ['travel_agent', 'travel_service'], 'professional.funeral': ['funeral_service'],
  'moving.movers': ['mover'], 'moving.storage': ['self_storage_facility', 'storage_facility'], 'moving.locksmiths': ['key_and_locksmith'],
  'pets.grooming': ['pet_groomer'], 'pets.boarding': ['pet_boarding', 'pet_sitting'], 'pets.stores': ['pet_store'],
  'events.florists': ['florist', 'flowers_and_gifts_store'], 'events.venues': ['event_venue'], 'events.bridal': ['bridal_shop', 'wedding_planning', 'sewing_and_alterations'],
};
// Trades with no category of their own are found by name.
const NAMES = {
  'plumbing.drain': ['drain', 'sewer', 'septic'], 'pressure_washing.pressure': ['pressure wash', 'power wash', 'soft wash'],
  'pressure_washing.window_cleaning': ['window clean'], 'construction.scaffolding': ['scaffold'], 'home_improvement.fencing': ['fence', 'fencing'],
};
export const CATEGORY_MAP = CATS;

const sqlStr = (v) => `'${String(v).replace(/'/g, "''")}'`;
const likeEsc = (v) => String(v).replace(/[\\%_]/g, (m) => `\\${m}`);
const prettyCat = (t) => (t ? t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : null);

// ---- release discovery ----
let releaseCache = { value: null, at: 0 };
export async function latestRelease() {
  if (releaseCache.value && Date.now() - releaseCache.at < 6 * 3600e3) return releaseCache.value;
  try {
    const res = await fetch(`https://${BUCKET}.s3.amazonaws.com/?prefix=release/&delimiter=/`, { signal: AbortSignal.timeout(15000) });
    const xml = await res.text();
    const found = [...xml.matchAll(/<Prefix>release\/([0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+)\/<\/Prefix>/g)].map((m) => m[1]).sort();
    if (found.length) releaseCache = { value: found[found.length - 1], at: Date.now() };
  } catch { /* offline listing: fall back below */ }
  return releaseCache.value || FALLBACK_RELEASE;
}

// ---- DuckDB (one shared in-process connection, one query at a time) ----
let connPromise = null;
let chain = Promise.resolve();
async function connect() {
  if (!connPromise) {
    connPromise = (async () => {
      let duck;
      try { duck = await import('@duckdb/node-api'); } catch (err) { connPromise = null; throw new ProviderError(`The DuckDB engine could not be loaded (${err.message}). Run "npm install" again.`, { code: 'engine_missing' }); }
      const instance = await duck.DuckDBInstance.create(':memory:');
      const conn = await instance.connect();
      const extDir = path.join(DATA_DIR, 'duckdb');
      fs.mkdirSync(extDir, { recursive: true });
      await conn.run(`SET extension_directory=${sqlStr(extDir)}`);
      await conn.run("SET memory_limit='1500MB'; SET threads=4;");
      try { await conn.run('LOAD httpfs'); } catch { await conn.run('INSTALL httpfs'); await conn.run('LOAD httpfs'); }
      await conn.run("SET s3_region='us-west-2'; SET s3_url_style='path';");
      const proxy = (process.env.https_proxy || process.env.HTTPS_PROXY || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
      if (proxy) await conn.run(`SET http_proxy=${sqlStr(proxy)}`);
      return conn;
    })().catch((err) => { connPromise = null; throw err; });
  }
  return connPromise;
}
async function query(sql, signal) {
  const run = async () => {
    if (signal?.aborted) throw new ProviderError('Cancelled', { code: 'cancelled' });
    const conn = await connect();
    const onAbort = () => { try { conn.interrupt(); } catch { /* nothing running */ } };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const reader = await conn.runAndReadAll(sql);
      return reader.getRowObjectsJson();
    } catch (err) {
      if (signal?.aborted) throw new ProviderError('Cancelled', { code: 'cancelled' });
      const msg = String(err.message || err);
      if (/HTTP|IO Error|Could not (establish|resolve)|Connection|timeout|S3|curl/i.test(msg)) throw new ProviderError(`Could not read the Overture Maps files (${msg.split('\n')[0].slice(0, 160)}). Check your internet connection and try again.`, { code: 'network', retryable: true });
      throw new ProviderError(`Overture query failed: ${msg.split('\n')[0].slice(0, 200)}`, { code: 'overture_error' });
    } finally { signal?.removeEventListener('abort', onAbort); }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

// ---- SQL ----
function where(payload, minConfidence) {
  const a = payload.area;
  let box;
  if (a.radiusKm && a.lat != null) box = boxAround(a.lat, a.lng, a.radiusKm);
  else if (a.bbox) box = a.bbox;
  else throw new ProviderError(`No searchable boundary for ${a.label}`, { code: 'no_boundary' });
  const parts = [
    `bbox.xmin BETWEEN ${box.west} AND ${box.east}`, `bbox.ymin BETWEEN ${box.south} AND ${box.north}`,
    "(operating_status IS NULL OR operating_status <> 'permanently_closed')", `confidence >= ${minConfidence}`, 'names.primary IS NOT NULL',
  ];
  const cond = [];
  const exact = payload.categories.filter((c) => !c.includes('%'));
  if (exact.length) {
    cond.push(`taxonomy.primary IN (${exact.map(sqlStr).join(',')})`);
    cond.push(`list_has_any(taxonomy.alternates, [${exact.map(sqlStr).join(',')}])`);
  }
  for (const c of payload.categories.filter((x) => x.includes('%'))) cond.push(`taxonomy.primary ILIKE ${sqlStr(c)}`);
  for (const n of payload.names) cond.push(`names.primary ILIKE ${sqlStr(`%${likeEsc(n)}%`)} ESCAPE '\\'`);
  if (!cond.length) throw new ProviderError('Nothing to search for in this query', { code: 'empty_query' });
  parts.push(`(${cond.join(' OR ')})`);
  if (a.kind === 'state' && a.regionCode) parts.push(`addresses[1].region = ${sqlStr(`${a.countryCode}-${a.regionCode}`)}`);
  if (a.kind === 'country') parts.push(`addresses[1].country = ${sqlStr(a.countryCode)}`);
  return parts.join('\n  AND ');
}
const source = (release) => `read_parquet('s3://${BUCKET}/release/${release}/theme=places/type=place/*', filename=false, hive_partitioning=1)`;

/** Convert a result row into the common listing shape. Exported for tests. */
export function toListing(r, area) {
  const social = {};
  for (const s of Array.isArray(r.socials) ? r.socials : []) { const x = socialFromUrl(s); if (x && !social[x.platform]) social[x.platform] = x.url; }
  const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const region = clean(r.region)?.replace(/^[A-Z]{2}-/, '') || null;
  const lat = Number(r.lat), lng = Number(r.lng);
  return {
    providerId: r.id, name: clean(r.name), category: prettyCat(r.tax),
    types: [r.tax, ...(Array.isArray(r.alts) ? r.alts : [])].filter(Boolean),
    address: [clean(r.street), clean(r.city), region, clean(r.zip)].filter(Boolean).join(', ') || null, hasStreet: Boolean(clean(r.street)),
    city: clean(r.city), region, postalCode: clean(r.zip), countryCode: clean(r.country),
    lat: Number.isFinite(lat) ? lat : null, lng: Number.isFinite(lng) ? lng : null,
    phone: clean(r.phone), website: clean(r.website), email: clean(r.email), mapsUrl: null,
    rating: null, reviewCount: null, reviews: null,
    businessStatus: STATUS[r.status] || null, openNow: null, hours: null,
    social, brand: clean(r.brand), startDate: null, confidence: typeof r.confidence === 'number' ? r.confidence : null,
  };
}

export const overture = {
  id: 'overture',
  name: 'Overture Maps',
  kind: 'search',
  summary: 'Open business data (Meta, Microsoft, Foursquare and others, about 70 million places worldwide) with phone numbers, websites, emails, social links and open/closed status. No account, key or card, and no shared server to be busy. Strongest in the US and Europe. No ratings or reviews.',
  requiresKey: false,
  needsBoundary: true,
  capabilities: { ratings: false, reviewDates: false, status: true, openNow: false, estimate: true, perQueryCap: 5000 },
  options: [
    { key: 'minConfidence', type: 'text', label: 'Minimum record confidence (0 to 1)', help: 'Overture scores how likely each place is real and current. 0.5 drops most stale or doubtful entries; lower it to see more.', default: '0.5' },
  ],
  setup: [
    'Nothing to configure: Overture Maps works as soon as the app is running.',
    'The first search downloads a small database extension (a few MB) and then reads only the parts of the data it needs from public cloud storage.',
    'A city search usually takes 15 to 60 seconds. A whole state takes a few minutes.',
  ],
  docsUrl: 'https://docs.overturemaps.org/guides/places/',
  limits: 'Data © Overture Maps Foundation, released monthly under CDLA-Permissive-2.0. Review and rating filters cannot be applied to this source. Coverage varies by country and trade.',

  async validate() {
    const release = await latestRelease();
    const rows = await query(`SELECT count(*) AS n FROM ${source(release)} WHERE bbox.xmin BETWEEN -95.40 AND -95.39 AND bbox.ymin BETWEEN 29.75 AND 29.76`, AbortSignal.timeout(120000));
    return `Overture Maps reachable (release ${release}, ${rows[0].n} places in the test area).`;
  },

  plan(config, areas) {
    const groups = new Map();
    const add = (key, industryId, industryLabel) => groups.get(key) || groups.set(key, { industryId, industryLabel, categories: new Set(), names: new Set() }).get(key);
    for (const s of selectedSubs(config.industries)) {
      const g = add(s.category.id, s.category.id, s.category.label);
      (CATS[s.id] || []).forEach((c) => g.categories.add(c));
      (NAMES[s.id] || []).forEach((n) => g.names.add(n));
    }
    for (const k of config.keywords.custom) add(`kw:${k}`, null, k).names.add(k);
    const tasks = [];
    for (const area of areas) for (const g of groups.values()) {
      if (!g.categories.size && !g.names.size) continue;
      tasks.push({ label: `${g.industryLabel} in ${area.label}`, payload: { area, industryId: g.industryId, industryLabel: g.industryLabel, categories: [...g.categories], names: [...g.names] } });
    }
    return tasks;
  },

  async estimate(payload, ctx) {
    const release = await latestRelease();
    const min = Math.min(1, Math.max(0, parseFloat(ctx.options.minConfidence) || 0.5));
    const rows = await query(`SELECT count(*) AS n FROM ${source(release)}\nWHERE ${where(payload, min)}`, ctx.signal);
    ctx.usage('count_query', 1);
    return Number(rows[0].n) || 0;
  },

  async *search(payload, ctx) {
    const release = await latestRelease();
    const min = Math.min(1, Math.max(0, parseFloat(ctx.options.minConfidence) || 0.5));
    const sql = `SELECT id, names.primary AS name, taxonomy.primary AS tax, taxonomy.alternates AS alts, operating_status AS status, confidence,
  addresses[1].freeform AS street, addresses[1].locality AS city, addresses[1].region AS region, addresses[1].postcode AS zip, addresses[1].country AS country,
  phones[1] AS phone, websites[1] AS website, emails[1] AS email, socials AS socials, brand.names.primary AS brand, bbox.xmin AS lng, bbox.ymin AS lat
FROM ${source(release)}
WHERE ${where(payload, min)}
ORDER BY confidence DESC LIMIT 5000`;
    ctx.log('info', `Reading Overture Maps release ${release}`);
    const rows = await query(sql, ctx.signal);
    ctx.usage('overture_query', 1);
    const a = payload.area;
    let items = rows.map((r) => toListing(r, a));
    if (a.radiusKm && a.lat != null) items = items.filter((it) => it.lat == null || haversineKm(a.lat, a.lng, it.lat, it.lng) <= a.radiusKm);
    for (let i = 0; i < items.length || i === 0; i += 250) yield { items: items.slice(i, i + 250), cursor: null };
  },
};
