// Industry taxonomy. Each subcategory carries:
//   phrase – the text query used with keyword-based providers (Google Maps via SerpApi or Serper)
//   osm    – OpenStreetMap tag filters ("key=value", or "name~regex" where no tag exists)
//   gtype  – Google's place type, where one maps cleanly (kept for reference; no current source uses it)
// `fit` (0–1) is how well the industry suits custom website work; it feeds the suitability score.

const cat = (id, label, fit, subs) => ({
  id, label, fit,
  subs: subs.map(([sid, slabel, phrase, osm = [], gtype = null]) => ({ id: `${id}.${sid}`, label: slabel, phrase, osm, gtype })),
});

export const TAXONOMY = [
  cat('home_improvement', 'Home improvement', 1, [
    ['remodeling', 'Remodeling and renovation', 'home remodeling contractor', ['craft=builder', 'name~remodel|renovation'], 'general_contractor'],
    ['handyman', 'Handyman services', 'handyman', ['craft=handyman', 'name~handyman']],
    ['kitchen_bath', 'Kitchen and bathroom', 'kitchen and bathroom remodeling', ['shop=kitchen', 'shop=bathroom_furnishing', 'craft=cabinet_maker']],
    ['flooring', 'Flooring', 'flooring contractor', ['craft=floorer', 'shop=flooring', 'craft=parquet_layer']],
    ['windows_doors', 'Windows and doors', 'window and door installation', ['craft=window_construction', 'craft=glaziery', 'shop=doors']],
    ['carpentry', 'Carpentry and joinery', 'carpenter', ['craft=carpenter', 'craft=joiner']],
    ['tiling', 'Tiling', 'tile contractor', ['craft=tiler', 'shop=tiles']],
    ['fencing', 'Fencing and decking', 'fence contractor', ['name~fenc(e|ing)|decking']],
    ['countertops', 'Countertops and cabinets', 'countertop installer', ['craft=cabinet_maker', 'name~countertop|granite|cabinet']],
    ['drywall', 'Drywall, plaster and stucco', 'drywall contractor', ['craft=plasterer', 'name~drywall|stucco']],
    ['insulation', 'Insulation', 'insulation contractor', ['craft=insulation', 'name~insulation']],
    ['decks', 'Decks, patios and pergolas', 'deck builder', ['name~deck builder|decks|patio|pergola']],
    ['epoxy', 'Epoxy and garage floor coatings', 'epoxy flooring', ['name~epoxy|floor coating']],
    ['closets', 'Closets and home organization', 'custom closets', ['name~closets|closet design']],
  ]),
  cat('home_specialty', 'Home repair specialists', 0.95, [
    ['garage_doors', 'Garage doors', 'garage door repair', ['name~garage door']],
    ['appliance', 'Appliance repair', 'appliance repair service', ['craft=electronics_repair', 'name~appliance']],
    ['restoration', 'Water, fire and mold restoration', 'water damage restoration', ['name~restoration|water damage|mold']],
    ['foundation', 'Foundation repair and waterproofing', 'foundation repair', ['name~foundation|waterproof']],
    ['junk', 'Junk removal and dumpster rental', 'junk removal', ['name~junk|dumpster|skip hire|rubbish']],
    ['security', 'Security systems and smart home', 'home security system installer', ['shop=security', 'name~security system|alarm|smart home']],
  ]),
  cat('painting', 'Painting contractors', 1, [
    ['residential', 'House painters', 'house painter', ['craft=painter'], 'painter'],
    ['commercial', 'Commercial painting', 'commercial painting contractor', ['craft=painter'], 'painter'],
    ['decorators', 'Painters and decorators', 'painter and decorator', ['craft=painter', 'craft=plasterer'], 'painter'],
  ]),
  cat('roofing', 'Roofing contractors', 1, [
    ['roofers', 'Roofers', 'roofing contractor', ['craft=roofer'], 'roofing_contractor'],
    ['gutters', 'Gutters and siding', 'gutter and siding contractor', ['name~gutter|siding', 'craft=tinsmith']],
  ]),
  cat('hvac', 'HVAC services', 1, [
    ['hvac', 'Heating and air conditioning', 'HVAC contractor', ['craft=hvac', 'craft=heating_engineer']],
    ['chimney', 'Chimney and fireplace', 'chimney sweep', ['craft=chimney_sweeper', 'shop=fireplace']],
    ['ducts', 'Air duct and dryer vent cleaning', 'air duct cleaning', ['name~duct clean|dryer vent']],
  ]),
  cat('plumbing', 'Plumbing', 1, [
    ['plumbers', 'Plumbers', 'plumber', ['craft=plumber'], 'plumber'],
    ['drain', 'Drain and sewer services', 'drain cleaning service', ['name~drain|sewer|septic']],
    ['water', 'Water treatment and well drilling', 'water softener installation', ['name~water (treatment|soften|filtration|purif)|well drilling']],
  ]),
  cat('electrical', 'Electrical contractors', 1, [
    ['electricians', 'Electricians', 'electrician', ['craft=electrician'], 'electrician'],
    ['solar', 'Solar installers', 'solar panel installer', ['craft=solar_installer', 'name~solar']],
  ]),
  cat('landscaping', 'Landscaping', 0.95, [
    ['landscapers', 'Landscapers and gardeners', 'landscaping company', ['craft=gardener', 'craft=landscaper']],
    ['tree', 'Tree services', 'tree service', ['craft=arborist', 'name~tree (service|surg|care)']],
    ['lawn', 'Lawn care', 'lawn care service', ['name~lawn']],
    ['pools', 'Pool builders and services', 'swimming pool contractor', ['shop=swimming_pool', 'craft=pool_builder']],
    ['irrigation', 'Irrigation and sprinklers', 'sprinkler system installer', ['name~irrigation|sprinkler']],
    ['hardscape', 'Hardscaping, pavers and artificial turf', 'hardscape contractor', ['name~hardscape|pavers|artificial (turf|grass)']],
  ]),
  cat('cleaning', 'Cleaning services', 0.9, [
    ['house', 'House cleaning', 'house cleaning service', ['craft=cleaning', 'office=cleaning']],
    ['commercial', 'Commercial cleaning', 'commercial cleaning service', ['craft=cleaning', 'office=cleaning']],
    ['carpet', 'Carpet and upholstery cleaning', 'carpet cleaning service', ['name~carpet clean|upholstery clean']],
    ['laundry', 'Dry cleaning and laundry', 'dry cleaner', ['shop=dry_cleaning', 'shop=laundry'], 'laundry'],
    ['pest', 'Pest control', 'pest control service', ['craft=pest_control', 'name~pest control|exterminat']],
  ]),
  cat('pressure_washing', 'Pressure washing', 0.95, [
    ['pressure', 'Pressure and power washing', 'pressure washing service', ['name~pressure wash|power wash|jet wash']],
    ['window_cleaning', 'Window cleaning', 'window cleaning service', ['craft=window_cleaning', 'name~window clean']],
  ]),
  cat('construction', 'Construction', 0.95, [
    ['builders', 'Builders and general contractors', 'general contractor', ['craft=builder', 'office=construction_company'], 'general_contractor'],
    ['masonry', 'Masonry and concrete', 'masonry contractor', ['craft=stonemason', 'craft=bricklayer', 'name~concrete|masonry']],
    ['metal', 'Metalwork and welding', 'welding and metal fabrication', ['craft=metal_construction', 'craft=blacksmith', 'craft=welder']],
    ['scaffolding', 'Scaffolding and site services', 'scaffolding company', ['craft=scaffolder']],
    ['paving', 'Paving and asphalt', 'paving contractor', ['name~paving|asphalt|driveway']],
    ['excavation', 'Excavation and demolition', 'excavation contractor', ['name~excavat|demolition']],
  ]),
  cat('interior_design', 'Interior design', 0.95, [
    ['designers', 'Interior designers', 'interior designer', ['office=interior_design', 'craft=interior_decorator', 'shop=interior_decoration']],
    ['furnishing', 'Curtains, blinds and upholstery', 'curtains and blinds shop', ['shop=curtain', 'craft=upholsterer', 'shop=window_blind']],
  ]),
  cat('architecture', 'Architecture', 0.9, [
    ['architects', 'Architects', 'architect', ['office=architect']],
    ['surveyors', 'Surveyors and engineers', 'land surveyor', ['office=surveyor', 'office=engineer']],
  ]),
  cat('real_estate', 'Real estate', 0.8, [
    ['agents', 'Estate agents and brokers', 'real estate agency', ['office=estate_agent'], 'real_estate_agency'],
    ['property_mgmt', 'Property management', 'property management company', ['office=property_management']],
    ['inspectors', 'Home inspectors', 'home inspector', ['name~home inspect|property inspect']],
    ['mortgage', 'Mortgage brokers and lenders', 'mortgage broker', ['office=mortgage', 'name~mortgage']],
    ['appraisers', 'Appraisers', 'real estate appraiser', ['name~apprais']],
  ]),
  cat('dental', 'Dental clinics', 0.95, [
    ['dentists', 'Dentists', 'dentist', ['amenity=dentist', 'healthcare=dentist'], 'dentist'],
    ['orthodontists', 'Orthodontists', 'orthodontist', ['healthcare:speciality=orthodontics', 'name~orthodont']],
  ]),
  cat('medical', 'Medical clinics', 0.85, [
    ['clinics', 'Clinics and doctors', 'medical clinic', ['amenity=clinic', 'amenity=doctors', 'healthcare=doctor'], 'doctor'],
    ['physio', 'Physiotherapy', 'physiotherapist', ['healthcare=physiotherapist'], 'physiotherapist'],
    ['chiro', 'Chiropractors', 'chiropractor', ['healthcare=chiropractor', 'name~chiropract']],
    ['optical', 'Opticians and optometrists', 'optician', ['shop=optician', 'healthcare=optometrist']],
    ['mental', 'Counselling and psychology', 'psychologist', ['healthcare=psychotherapist', 'healthcare=counselling']],
    ['vets', 'Veterinary clinics', 'veterinarian', ['amenity=veterinary'], 'veterinary_care'],
    ['dermatology', 'Dermatologists', 'dermatologist', ['healthcare:speciality=dermatology', 'name~dermatolog']],
    ['plastic', 'Plastic and cosmetic surgery', 'plastic surgeon', ['healthcare:speciality=plastic_surgery', 'name~plastic surg|cosmetic surg']],
    ['podiatry', 'Podiatrists', 'podiatrist', ['healthcare=podiatrist', 'name~podiatr|foot (clinic|care)']],
    ['acupuncture', 'Acupuncture and alternative medicine', 'acupuncture clinic', ['healthcare=alternative', 'name~acupunctur|naturopath']],
    ['hearing', 'Audiology and hearing aids', 'hearing aid center', ['shop=hearing_aids', 'healthcare=audiologist']],
    ['weight', 'Weight loss and nutrition', 'weight loss clinic', ['name~weight loss|nutrition']],
    ['homecare', 'Home care and senior living', 'home care agency', ['social_facility=assisted_living', 'name~home care|senior living']],
    ['iv', 'IV therapy and wellness clinics', 'IV therapy', ['name~iv (therapy|hydration|lounge|bar)|wellness (clinic|center)']],
  ]),
  cat('med_spa', 'Med spas and beauty', 0.95, [
    ['medspa', 'Med spas and aesthetics', 'med spa', ['name~med ?spa|aesthetic|laser clinic', 'shop=beauty']],
    ['spa', 'Day spas and massage', 'day spa', ['leisure=spa', 'shop=massage', 'amenity=spa'], 'spa'],
    ['hair', 'Hair salons', 'hair salon', ['shop=hairdresser'], 'hair_salon'],
    ['beauty', 'Beauty salons', 'beauty salon', ['shop=beauty', 'shop=cosmetics'], 'beauty_salon'],
    ['tattoo', 'Tattoo and piercing', 'tattoo studio', ['shop=tattoo']],
    ['barbers', 'Barber shops', 'barber shop', ['shop=hairdresser', 'name~barber']],
    ['nails', 'Nail salons', 'nail salon', ['shop=beauty', 'name~nail']],
    ['lashes', 'Lashes, brows and permanent makeup', 'lash extensions', ['name~lash|brow|microblad|permanent makeup']],
    ['waxing', 'Waxing and laser hair removal', 'waxing salon', ['name~wax|laser hair|hair removal']],
    ['tanning', 'Tanning salons', 'tanning salon', ['leisure=tanning_salon', 'name~tanning|spray tan']],
    ['skincare', 'Skin care and facials', 'facial spa', ['name~skin ?care|facial|esthetic']],
    ['makeup', 'Makeup artists', 'makeup artist', ['name~makeup|make-up']],
  ]),
  cat('fitness', 'Fitness centers', 0.85, [
    ['gyms', 'Gyms and fitness clubs', 'gym', ['leisure=fitness_centre'], 'gym'],
    ['yoga', 'Yoga and pilates studios', 'yoga studio', ['sport=yoga', 'sport=pilates', 'name~yoga|pilates']],
    ['martial', 'Martial arts and boxing', 'martial arts school', ['amenity=dojo', 'sport=martial_arts', 'sport=boxing']],
    ['dance', 'Dance studios', 'dance studio', ['leisure=dance', 'amenity=dancing_school']],
    ['trainers', 'Personal trainers and boot camps', 'personal trainer', ['name~personal train|boot ?camp|fitness coach']],
    ['swim', 'Swim schools', 'swim school', ['name~swim (school|lesson|academy)|swimming lesson']],
    ['gymnastics', 'Gymnastics and cheer', 'gymnastics center', ['sport=gymnastics', 'name~gymnastic|cheer']],
    ['golf', 'Golf courses and instruction', 'golf course', ['leisure=golf_course', 'name~golf']],
  ]),
  cat('restaurants', 'Restaurants and food', 0.6, [
    ['restaurants', 'Restaurants', 'restaurant', ['amenity=restaurant'], 'restaurant'],
    ['cafes', 'Cafes and coffee shops', 'cafe', ['amenity=cafe'], 'cafe'],
    ['bars', 'Bars and pubs', 'bar', ['amenity=bar', 'amenity=pub'], 'bar'],
    ['bakeries', 'Bakeries', 'bakery', ['shop=bakery', 'shop=pastry'], 'bakery'],
    ['catering', 'Catering', 'catering service', ['craft=caterer']],
  ]),
  cat('hotels', 'Hotels and lodging', 0.7, [
    ['hotels', 'Hotels', 'hotel', ['tourism=hotel'], 'hotel'],
    ['bnb', 'Guest houses and B&Bs', 'bed and breakfast', ['tourism=guest_house']],
    ['motels', 'Motels and hostels', 'motel', ['tourism=motel', 'tourism=hostel']],
    ['rentals', 'Holiday rentals and campsites', 'vacation rental', ['tourism=chalet', 'tourism=apartment', 'tourism=camp_site']],
  ]),
  cat('automotive', 'Automotive services', 0.85, [
    ['repair', 'Auto repair', 'auto repair shop', ['shop=car_repair'], 'car_repair'],
    ['dealers', 'Car dealers', 'car dealer', ['shop=car'], 'car_dealer'],
    ['tyres', 'Tyres and parts', 'tire shop', ['shop=tyres', 'shop=car_parts']],
    ['wash', 'Car wash', 'car wash', ['amenity=car_wash'], 'car_wash'],
    ['motorcycle', 'Motorcycle shops', 'motorcycle repair', ['shop=motorcycle', 'shop=motorcycle_repair']],
    ['body', 'Body shops and collision repair', 'auto body shop', ['name~collision|body ?shop|panel beat']],
    ['glass', 'Auto glass and windshields', 'auto glass repair', ['name~auto glass|windshield|windscreen']],
    ['towing', 'Towing and roadside assistance', 'towing service', ['name~towing|tow truck|wrecker|roadside']],
    ['oil', 'Oil change and lube', 'oil change', ['name~oil change|lube']],
    ['transmission', 'Transmission, brakes and exhaust', 'transmission repair', ['name~transmission|brake|muffler|exhaust']],
    ['truck', 'Truck, diesel and trailer repair', 'diesel truck repair', ['name~diesel|truck repair|trailer repair']],
    ['inspection', 'Inspection and emissions testing', 'vehicle inspection station', ['name~inspection|emission|smog|mot ']],
    ['rv', 'RV and trailer dealers and repair', 'RV dealer', ['shop=caravan', 'shop=trailer']],
    ['boats', 'Boat dealers and marine services', 'boat repair', ['shop=boat', 'craft=boatbuilder']],
    ['restoration', 'Classic car restoration', 'classic car restoration', ['name~restoration|classic car']],
  ]),
  cat('auto_detailing', 'Auto detailing, wraps and tint', 0.95, [
    ['detailing', 'Auto detailing', 'auto detailing', ['name~detailing|valeting|auto detail|car detail']],
    ['mobile', 'Mobile detailing', 'mobile car detailing', ['name~mobile (detail|valet|car wash)']],
    ['ceramic', 'Ceramic coating', 'ceramic coating', ['name~ceramic coat|ceramic pro']],
    ['ppf', 'Paint protection film (PPF)', 'paint protection film', ['name~paint protection|ppf|clear bra']],
    ['wraps', 'Vehicle wraps', 'vehicle wrap shop', ['name~(vehicle|car|auto|vinyl|fleet) wrap|wraps']],
    ['tint', 'Window tinting', 'window tinting', ['name~tint']],
    ['dent', 'Paintless dent repair', 'paintless dent repair', ['name~dent repair|dent removal|paintless']],
    ['wheels', 'Wheel and rim repair', 'wheel repair', ['name~wheel repair|rim repair|alloy wheel']],
    ['audio', 'Car audio and alarms', 'car audio installation', ['shop=car_stereo', 'name~car audio|car stereo']],
    ['customization', 'Custom shops and truck accessories', 'truck accessories shop', ['name~custom|truck accessor|lift kit|off.?road|4x4']],
    ['upholstery', 'Auto upholstery and interiors', 'auto upholstery', ['name~auto upholster|car upholster|auto interior|auto trim']],
    ['powder', 'Powder coating', 'powder coating', ['name~powder coat']],
  ]),
  cat('legal', 'Legal services', 0.85, [
    ['lawyers', 'Lawyers and law firms', 'law firm', ['office=lawyer'], 'lawyer'],
    ['notaries', 'Notaries', 'notary', ['office=notary']],
    ['injury', 'Personal injury lawyers', 'personal injury lawyer', ['office=lawyer']],
    ['family', 'Family and divorce lawyers', 'divorce lawyer', ['office=lawyer']],
    ['immigration', 'Immigration lawyers', 'immigration lawyer', ['office=lawyer']],
    ['criminal', 'Criminal defense lawyers', 'criminal defense lawyer', ['office=lawyer']],
    ['estate', 'Estate planning and probate', 'estate planning attorney', ['office=lawyer']],
    ['bail', 'Bail bonds', 'bail bonds', ['name~bail bond']],
  ]),
  cat('accounting', 'Accounting firms', 0.85, [
    ['accountants', 'Accountants', 'accounting firm', ['office=accountant'], 'accounting'],
    ['tax', 'Tax advisors', 'tax preparation service', ['office=tax_advisor']],
    ['financial', 'Financial advisors', 'financial advisor', ['office=financial_advisor', 'office=financial']],
  ]),
  cat('education', 'Education and training', 0.75, [
    ['driving', 'Driving schools', 'driving school', ['amenity=driving_school']],
    ['language', 'Language schools', 'language school', ['amenity=language_school']],
    ['music', 'Music schools', 'music school', ['amenity=music_school']],
    ['tutoring', 'Tutoring and training centers', 'tutoring center', ['office=tutoring', 'amenity=training', 'amenity=prep_school']],
    ['childcare', 'Childcare and preschools', 'preschool', ['amenity=kindergarten', 'amenity=childcare']],
  ]),
  cat('professional', 'Professional services', 0.8, [
    ['consulting', 'Consultants', 'consulting firm', ['office=consulting']],
    ['insurance', 'Insurance agencies', 'insurance agency', ['office=insurance'], 'insurance_agency'],
    ['it', 'IT services', 'IT services company', ['office=it', 'shop=computer']],
    ['marketing', 'Marketing and advertising', 'marketing agency', ['office=advertising_agency']],
    ['photo', 'Photographers', 'photographer', ['craft=photographer', 'shop=photo']],
    ['recruitment', 'Recruitment agencies', 'recruitment agency', ['office=employment_agency']],
    ['travel', 'Travel agencies', 'travel agency', ['shop=travel_agency', 'office=travel_agent']],
    ['funeral', 'Funeral homes', 'funeral home', ['shop=funeral_directors']],
    ['signs', 'Sign shops', 'sign shop', ['craft=signmaker', 'name~signs|signage']],
    ['printing', 'Printing and screen printing', 'print shop', ['shop=copyshop', 'craft=printer', 'name~printing|screen print|embroider']],
    ['web', 'Web and graphic design', 'web design agency', ['office=web_design', 'office=graphic_design', 'name~web design|graphic design']],
    ['video', 'Video production', 'video production company', ['name~video production|videograph|film production']],
  ]),
  cat('moving', 'Moving and storage', 0.9, [
    ['movers', 'Movers', 'moving company', ['office=moving_company', 'name~removals|movers'], 'moving_company'],
    ['storage', 'Self storage', 'self storage', ['shop=storage_rental', 'amenity=storage_rental']],
    ['locksmiths', 'Locksmiths', 'locksmith', ['craft=locksmith', 'shop=locksmith'], 'locksmith'],
  ]),
  cat('pets', 'Pet services', 0.85, [
    ['grooming', 'Pet grooming', 'pet groomer', ['shop=pet_grooming']],
    ['boarding', 'Boarding and daycare', 'dog boarding', ['amenity=animal_boarding']],
    ['stores', 'Pet stores', 'pet store', ['shop=pet']],
    ['training', 'Dog trainers', 'dog trainer', ['name~dog train|k9|obedience']],
  ]),
  cat('events', 'Events and weddings', 0.85, [
    ['florists', 'Florists', 'florist', ['shop=florist'], 'florist'],
    ['venues', 'Event venues', 'event venue', ['amenity=events_venue', 'amenity=conference_centre']],
    ['bridal', 'Bridal and formalwear', 'bridal shop', ['shop=wedding', 'craft=tailor', 'craft=dressmaker']],
    ['planners', 'Wedding and event planners', 'wedding planner', ['name~wedding plan|event plan|events']],
    ['rentals', 'Party and event rentals', 'party rental', ['shop=party', 'name~party rental|event rental|bounce house|tent rental']],
    ['djs', 'DJs and photo booths', 'wedding DJ', ['name~dj |disc jockey|photo ?booth']],
    ['limo', 'Limo and party bus', 'limo service', ['name~limo|party bus|chauffeur']],
  ]),
  cat('retail', 'Local shops', 0.7, [
    ['jewelry', 'Jewelry and watches', 'jewelry store', ['shop=jewelry', 'shop=watches']],
    ['furniture', 'Furniture and mattresses', 'furniture store', ['shop=furniture', 'shop=bed']],
    ['boutiques', 'Clothing boutiques', 'clothing boutique', ['shop=boutique', 'shop=clothes']],
    ['bikes', 'Bike shops', 'bike shop', ['shop=bicycle']],
    ['gifts', 'Gift and home decor shops', 'gift shop', ['shop=gift', 'shop=interior_decoration']],
    ['garden', 'Garden centers and nurseries', 'garden center', ['shop=garden_centre']],
    ['music', 'Musical instrument shops', 'music store', ['shop=musical_instrument']],
  ]),
];

const index = new Map();
for (const c of TAXONOMY) { index.set(c.id, c); for (const s of c.subs) index.set(s.id, { ...s, parent: c }); }

export const taxonomyLabel = (id) => index.get(id)?.label || id;
export const industryFit = (id) => { const e = index.get(id); return e ? (e.parent ? e.parent.fit : e.fit) : 0.75; };
export const getCategory = (id) => { const e = index.get(id); return e?.parent || e || null; };

/** Subcategories selected by a config's `industries` list (empty subs = every subcategory). */
export function selectedSubs(industries = []) {
  const out = [];
  for (const sel of industries) {
    const c = index.get(sel.id);
    if (!c || c.parent) continue;
    const subs = sel.subs?.length ? c.subs.filter((s) => sel.subs.includes(s.id)) : c.subs;
    for (const s of subs) out.push({ ...s, category: c });
  }
  return out;
}
