// Overture Maps places: an open dataset of ~70 million businesses (Meta, Microsoft, Foursquare and
// others, released monthly under CDLA-Permissive-2.0). It is published as Parquet files on public
// cloud storage, so there is no account, no key, no card and no shared server to be "at capacity".
// Queried in-process with DuckDB, which reads only the parts of the files that match a bounding box.
import { ProviderError } from '../http.js';
import { query as duckQuery, sqlStr } from '../duck.js';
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
  'home_improvement.kitchen_bath': ['kitchen_and_bath_store', 'kitchen_remodeling', 'bathroom_remodeling', 'cabinet_sales_service', 'countertop_installation'],
  'home_improvement.flooring': ['flooring_contractor', 'flooring_store', 'carpet_store'],
  'home_improvement.windows_doors': ['windows_installation', 'door_sales_service', 'glass_and_mirror_sales_service'],
  'home_improvement.carpentry': ['carpenter'],
  'home_improvement.tiling': ['tiling'],
  'home_improvement.fencing': ['fence_and_gate_sales_service'],
  'painting.residential': ['painting'], 'painting.commercial': ['painting'], 'painting.decorators': ['painting'],
  'roofing.roofers': ['roofing'], 'roofing.gutters': ['gutter_service', 'siding'],
  'hvac.hvac': ['hvac_service'], 'hvac.chimney': ['chimney_sweep', 'chimney_service', 'fireplace_service'], 'hvac.ducts': ['air_duct_cleaning_service'],
  'plumbing.plumbers': ['plumbing', 'water_heater_installation_repair'], 'plumbing.drain': ['septic_service'],
  'plumbing.water': ['water_purification_service', 'well_drilling', 'water_softening_equipment_supplier'],
  'electrical.electricians': ['electrician'], 'electrical.solar': ['solar_installation'],
  'landscaping.landscapers': ['landscaping', 'gardener'], 'landscaping.tree': ['tree_service'], 'landscaping.lawn': ['lawn_service'],
  'landscaping.pools': ['swimming_pool', 'pool_and_hot_tub_service', 'pool_cleaning', 'hot_tub_and_pool_store'],
  'cleaning.house': ['home_cleaning', 'cleaning_service'], 'cleaning.commercial': ['janitorial_service', 'office_cleaning'],
  'cleaning.carpet': ['carpet_cleaning'], 'cleaning.laundry': ['dry_cleaning', 'laundromat', 'laundry_service'], 'cleaning.pest': ['pest_control_service'],
  'pressure_washing.pressure': ['pressure_washing'], 'pressure_washing.window_cleaning': [],
  'construction.builders': ['building_contractor', 'builder', 'contractor', 'building_or_construction_service'],
  'construction.masonry': ['masonry_concrete'], 'construction.metal': ['welder', 'steel_fabricator', 'metal_fabricator', 'sheet_metal_fabricator'], 'construction.scaffolding': [],
  'interior_design.designers': ['interior_design'], 'interior_design.furnishing': ['window_treatment_store', 'furniture_reupholstery', 'shades_and_blinds', 'shutters'],
  'architecture.architects': ['architect', 'architectural_designer'], 'architecture.surveyors': ['land_surveying', 'civil_engineer', 'structural_engineer'],
  'real_estate.agents': ['real_estate_agent', 'real_estate_service'], 'real_estate.property_mgmt': ['property_management'],
  'dental.dentists': ['dental_clinic', 'general_dentistry', 'cosmetic_dentistry', 'pediatric_dentistry', 'endodontics', 'periodontics'], 'dental.orthodontists': ['orthodontics'],
  'medical.clinics': ['doctors_office', 'family_practice', 'primary_care_or_general_clinic', 'urgent_care_clinic', 'internal_medicine'],
  'medical.physio': ['physical_therapy', 'sports_medicine'], 'medical.chiro': ['chiropractic'],
  'medical.optical': ['optometry', 'eyewear_store', 'vision_or_eye_care_clinic'],
  'medical.mental': ['counseling', 'psychology', 'psychotherapy', 'psychiatry', 'behavioral_or_mental_health_clinic', 'marriage_or_relationship_counseling'],
  'medical.vets': ['veterinarian'],
  'med_spa.medspa': ['medical_spa', 'laser_hair_removal'], 'med_spa.spa': ['spa', 'day_spa', 'massage_therapy', 'health_spa'],
  'med_spa.hair': ['hair_salon', 'hair_stylist', 'hair_extensions'], 'med_spa.beauty': ['beauty_salon', 'personal_or_beauty_service'],
  'med_spa.barbers': ['barber'], 'med_spa.nails': ['nail_salon'], 'med_spa.lashes': ['eyelash_service', 'eyebrow_service', 'permanent_makeup'],
  'med_spa.waxing': ['waxing', 'hair_removal', 'laser_hair_removal'], 'med_spa.tanning': ['tanning_salon'], 'med_spa.skincare': ['skin_care_and_makeup'], 'med_spa.makeup': ['makeup_artist'],
  'med_spa.tattoo': ['tattoo_and_piercing', 'tattoo'],
  'fitness.gyms': ['gym', 'sport_or_fitness_facility'], 'fitness.yoga': ['yoga_studio', 'pilates_studio'],
  'fitness.martial': ['martial_arts_club', 'boxing_class'], 'fitness.dance': ['dance_studio'],
  'restaurants.restaurants': ['%restaurant'], 'restaurants.cafes': ['cafe', 'coffee_shop'],
  'restaurants.bars': ['bar', 'pub', 'sports_bar', 'cocktail_bar', 'dive_bar', 'wine_bar'], 'restaurants.bakeries': ['bakery'], 'restaurants.catering': ['caterer'],
  'hotels.hotels': ['hotel', 'lodging', 'resort'], 'hotels.bnb': ['bed_and_breakfast'], 'hotels.motels': ['motel'], 'hotels.rentals': ['holiday_rental_home', 'rv_park'],
  'automotive.repair': ['automotive_repair', 'automotive_service', 'auto_electrical_repair', 'engine_repair_service'],
  'automotive.dealers': ['auto_dealer', 'used_auto_dealer'], 'automotive.tyres': ['tire_dealer_and_repair', 'tire_shop', 'auto_parts_store'],
  'automotive.wash': ['car_wash'], 'automotive.motorcycle': ['motorcycle_repair', 'motorcycle_dealer'],
  'automotive.body': ['auto_body_shop'], 'automotive.glass': ['auto_glass_service', 'windshield_installation_and_repair'], 'automotive.towing': ['towing_service'],
  'automotive.oil': ['oil_change_station'], 'automotive.transmission': ['transmission_repair', 'brake_service_and_repair', 'exhaust_and_muffler_repair'],
  'automotive.truck': ['truck_repair', 'truck_and_industrial_vehicle_services', 'trailer_repair'], 'automotive.inspection': ['car_inspection', 'emissions_inspection'],
  'automotive.rv': ['recreational_vehicle_dealer', 'recreation_vehicle_repair', 'trailer_dealer'], 'automotive.boats': ['boat_dealer', 'boat_service'],
  'automotive.restoration': ['auto_restoration_service'],
  'auto_detailing.detailing': ['auto_detailing'], 'auto_detailing.mobile': [], 'auto_detailing.ceramic': [], 'auto_detailing.ppf': [],
  'auto_detailing.wraps': ['vehicle_wrap'], 'auto_detailing.tint': ['car_window_tinting', 'home_window_tinting'], 'auto_detailing.dent': ['mobile_dent_repair'],
  'auto_detailing.wheels': ['wheel_and_rim_repair'], 'auto_detailing.audio': ['car_stereo_store', 'car_stereo_installation', 'auto_security'],
  'auto_detailing.customization': ['auto_customization', 'truck_parts_and_accessories'], 'auto_detailing.upholstery': ['auto_upholstery'], 'auto_detailing.powder': ['powder_coating_service'],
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
  'pets.grooming': ['pet_groomer'], 'pets.boarding': ['pet_boarding', 'pet_sitting', 'dog_walker'], 'pets.stores': ['pet_store'], 'pets.training': ['dog_trainer'],
  'events.florists': ['florist', 'flowers_and_gifts_store'], 'events.venues': ['event_venue'], 'events.bridal': ['bridal_shop', 'sewing_and_alterations', 'tailor', 'clothing_rental'],
  'events.planners': ['wedding_planning', 'party_and_event_planning', 'event_or_party_service'], 'events.rentals': ['party_equipment_rental', 'bounce_house_rental', 'audiovisual_equipment_rental'],
  'events.djs': ['dj_service', 'photo_booth_rental'], 'events.limo': ['limo_service', 'party_bus_rental', 'town_car_service'],
  'home_improvement.countertops': ['countertop_installation', 'cabinet_sales_service', 'granite_supplier', 'marble_and_granite_professional'],
  'home_improvement.drywall': ['drywall_service', 'stucco_service'], 'home_improvement.insulation': ['insulation_installation'],
  'home_improvement.decks': ['deck_and_railing_sales_service', 'patio_covers'], 'home_improvement.epoxy': [], 'home_improvement.closets': ['home_organization'],
  'home_specialty.garage_doors': ['garage_door_service'], 'home_specialty.appliance': ['appliance_repair_service'],
  'home_specialty.restoration': ['damage_restoration', 'fire_and_water_damage_restoration'], 'home_specialty.foundation': ['foundation_repair', 'waterproofing'],
  'home_specialty.junk': ['junk_removal_and_hauling', 'dumpster_rental'], 'home_specialty.security': ['security_systems', 'home_automation', 'home_theater_systems_stores'],
  'landscaping.irrigation': ['irrigation_service'], 'landscaping.hardscape': ['artificial_turf'],
  'construction.paving': ['paving_contractor', 'road_contractor'], 'construction.excavation': ['excavation_service', 'demolition_service'],
  'real_estate.inspectors': ['home_inspector'], 'real_estate.mortgage': ['mortgage_broker', 'mortgage_lender'], 'real_estate.appraisers': ['appraisal_service'],
  'medical.dermatology': ['dermatology'], 'medical.plastic': ['plastic_and_reconstructive_surgery', 'cosmetic_surgery'], 'medical.podiatry': ['podiatry'],
  'medical.acupuncture': ['acupuncture', 'naturopathic_medicine', 'complementary_and_alternative_medicine'], 'medical.hearing': ['audiology', 'hearing_aid_store'],
  'medical.weight': ['weight_loss_center', 'nutrition_service'], 'medical.homecare': ['home_health_care', 'assisted_living_facility', 'retirement_home', 'hospice'],
  'medical.iv': ['iv_hydration', 'wellness_service'],
  'fitness.trainers': ['fitness_trainer', 'boot_camp'], 'fitness.swim': ['swimming_instructor'], 'fitness.gymnastics': ['gymnastics_center'],
  'fitness.golf': ['golf_course', 'golf_instructor', 'golf_club'],
  'legal.injury': ['personal_injury_law'], 'legal.family': ['divorce_and_family_law'], 'legal.immigration': ['immigration_law'], 'legal.criminal': ['criminal_defense_law'],
  'legal.estate': ['estate_planning_law', 'wills_trusts_and_probate'], 'legal.bail': ['bail_bonds_service'],
  'professional.signs': ['sign_making'], 'professional.printing': ['printing_service', 'commercial_printer', 'screen_printing_service', 't_shirt_printing_service'],
  'professional.web': ['web_designer', 'graphic_designer'], 'professional.video': ['video_film_production', 'videographer'],
  'retail.jewelry': ['jewelry_store', 'jewelry_repair_service', 'watch_store'], 'retail.furniture': ['furniture_store', 'mattress_store'],
  'retail.boutiques': ['fashion_boutique', 'womens_clothing_store', 'mens_clothing_store'], 'retail.bikes': ['bike_store', 'bike_repair_maintenance'],
  'retail.gifts': ['gift_shop', 'home_decor_store'], 'retail.garden': ['nursery_and_gardening_store'], 'retail.music': ['musical_instrument_store'],
};
// Trades with no category of their own are found by name.
const NAMES = {
  'plumbing.drain': ['drain', 'sewer', 'septic'], 'pressure_washing.pressure': ['pressure wash', 'power wash', 'soft wash'],
  'pressure_washing.window_cleaning': ['window clean'], 'construction.scaffolding': ['scaffold'], 'home_improvement.fencing': ['fence', 'fencing'],
  'home_improvement.epoxy': ['epoxy', 'floor coating', 'concrete coating'], 'home_improvement.closets': ['closets', 'custom closet', 'closet design'],
  'home_improvement.decks': ['deck builder', 'pergola', 'patio cover'], 'home_specialty.restoration': ['water damage', 'mold remediation', 'mold removal'],
  'home_specialty.junk': ['junk removal', 'dumpster'], 'landscaping.hardscape': ['hardscape', 'pavers', 'artificial turf', 'artificial grass'],
  'landscaping.irrigation': ['irrigation', 'sprinkler'], 'hvac.ducts': ['duct cleaning', 'dryer vent'],
  'automotive.towing': ['towing', 'wrecker'], 'automotive.glass': ['auto glass', 'windshield'],
  'auto_detailing.detailing': ['auto detail', 'car detail', 'detailing'], 'auto_detailing.mobile': ['mobile detail', 'mobile auto detail', 'mobile car wash'],
  'auto_detailing.ceramic': ['ceramic coat', 'ceramic pro'], 'auto_detailing.ppf': ['paint protection', 'clear bra'],
  'auto_detailing.wraps': ['vehicle wrap', 'car wrap', 'auto wrap', 'vinyl wrap', 'fleet wrap'], 'auto_detailing.tint': ['window tint', 'tinting'],
  'auto_detailing.dent': ['dent repair', 'dent removal', 'paintless'], 'auto_detailing.wheels': ['wheel repair', 'rim repair'],
  'auto_detailing.audio': ['car audio', 'car stereo'], 'auto_detailing.customization': ['truck accessories', 'lift kit', 'off road', 'offroad'],
  'auto_detailing.upholstery': ['auto upholstery', 'auto interior'], 'auto_detailing.powder': ['powder coat'],
  'legal.bail': ['bail bond'], 'events.djs': ['photo booth'], 'pets.training': ['dog training'],
};
// Short words that are only meaningful for certain kinds of business ("wrap" is a sandwich unless the business is a
// car or sign shop). They match the name only when the Overture category starts with one of the `within` prefixes.
const AUTO = ['auto', 'car_', 'vehicle', 'truck', 'motorcycle', 'tire', 'home_window_tinting'];
const AUTO_SIGN = [...AUTO, 'sign_making', 'printing_service', 'professional_service'];
const SCOPED = {
  'auto_detailing.detailing': { names: ['detail', 'auto spa'], within: AUTO },
  'auto_detailing.ceramic': { names: ['ceramic'], within: AUTO },
  'auto_detailing.ppf': { names: ['ppf', 'protection film'], within: AUTO_SIGN },
  'auto_detailing.wraps': { names: ['wrap'], within: AUTO_SIGN },
  'auto_detailing.tint': { names: ['tint'], within: AUTO_SIGN },
};
export const CATEGORY_MAP = CATS;

const query = (sql, signal) => duckQuery(sql, signal, 'the Overture Maps files');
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
  for (const sc of payload.scoped || []) {
    const name = sc.names.map((n) => `names.primary ILIKE ${sqlStr(`%${likeEsc(n)}%`)} ESCAPE '\\'`).join(' OR ');
    const kind = sc.within.map((pre) => `starts_with(taxonomy.primary, ${sqlStr(pre)})`).join(' OR ');
    cond.push(`((${name}) AND (${kind}))`);
  }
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
    const add = (key, industryId, industryLabel) => groups.get(key) || groups.set(key, { industryId, industryLabel, categories: new Set(), names: new Set(), scoped: [] }).get(key);
    for (const s of selectedSubs(config.industries)) {
      const g = add(s.category.id, s.category.id, s.category.label);
      (CATS[s.id] || []).forEach((c) => g.categories.add(c));
      (NAMES[s.id] || []).forEach((n) => g.names.add(n));
      if (SCOPED[s.id]) g.scoped.push(SCOPED[s.id]);
    }
    for (const k of config.keywords.custom) add(`kw:${k}`, null, k).names.add(k);
    const tasks = [];
    for (const area of areas) for (const g of groups.values()) {
      if (!g.categories.size && !g.names.size && !g.scoped.length) continue;
      tasks.push({ label: `${g.industryLabel} in ${area.label}`, payload: { area, industryId: g.industryId, industryLabel: g.industryLabel, categories: [...g.categories], names: [...g.names], scoped: g.scoped } });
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
