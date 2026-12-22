/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Built-in decoy personas: topic graphs with semantic query templates.
 *
 * Template syntax (see queryEngine.js):
 *   {slot}        a value from the slot (topic -> persona -> global lookup)
 *   {slot2}       a second, distinct value of the same slot (comparisons)
 *   {slot.attr}   an attribute of the bound entity ({model.caliber})
 *   {slot.attr2}  a second, distinct attribute value ({city.area2})
 *   [words]       optional, included about half the time
 *   (a|b|c)       alternatives
 * Global slots: {year} {month} {season} {quarter}.
 *
 * Entities bind for the whole session, which makes sessions coherent: once
 * "Niche Zero" is chosen, later queries keep talking about the Niche Zero.
 *
 * Personas deliberately avoid sensitive categories (health, finances in
 * distress, politics, religion, sexuality, legal trouble): decoys should
 * dilute a profile, never attach something harmful to it.
 */

export const BUILTIN_PERSONAS = Object.freeze([
  {
    id: 'cre-analyst',
    name: 'Commercial real-estate analyst',
    icon: '🏢',
    description: 'Tracks cap rates and absorption across Sun Belt markets, underwrites deals, compares debt quotes.',
    slots: {
      propertyType: [
        'multifamily', 'industrial', 'office', 'retail', 'self storage', 'medical office', 'data center',
        'cold storage', 'flex industrial', 'net lease retail', 'student housing', 'life science',
      ],
      market: [
        'Dallas-Fort Worth', 'Phoenix', 'Atlanta', 'Charlotte', 'Nashville', 'Austin', 'Tampa', 'Denver',
        'Columbus', 'Raleigh-Durham', 'Salt Lake City', 'Inland Empire', 'Indianapolis', 'Kansas City',
        'Jacksonville', 'Boise',
      ],
      broker: ['CBRE', 'JLL', 'Cushman & Wakefield', 'Colliers', 'Marcus & Millichap', 'Newmark', 'Avison Young'],
    },
    topics: [
      {
        id: 'market-research',
        label: 'Market research',
        weight: 3,
        related: { underwriting: 2, financing: 1, 'deal-structures': 1 },
        templates: {
          discover: [
            '{propertyType} cap rates {year}',
            '{market} {propertyType} market outlook [{year}]',
            'commercial real estate outlook {year}',
            '{propertyType} vacancy rate (trends|forecast) [{year}]',
            'best markets for {propertyType} investment [{year}]',
          ],
          compare: [
            '{market} vs {market2} {propertyType} rent growth',
            '{propertyType} vs {propertyType2} cap rate spread',
            '{broker} vs {broker2} {propertyType} market report',
            '{market} {propertyType} cap rate vs national average',
          ],
          specific: [
            '{market} {propertyType} cap rate {quarter} {year}',
            '{broker} {market} {propertyType} report {quarter} {year}',
            '{market} {propertyType} net absorption {quarter}',
            '{market} {propertyType} construction pipeline [{year}]',
            '{market} {propertyType} sublease availability',
          ],
        },
      },
      {
        id: 'underwriting',
        label: 'Underwriting & modeling',
        weight: 2,
        related: { 'market-research': 2, financing: 2 },
        slots: {
          metric: [
            'cap rate', 'NOI', 'DSCR', 'debt yield', 'cash on cash return', 'levered IRR', 'equity multiple',
            'loss to lease', 'yield on cost', 'breakeven occupancy',
          ],
          software: [
            { name: 'ARGUS Enterprise', task: ['import rent roll', 'lease by lease cash flow', 'market leasing assumptions', 'export to excel'] },
            { name: 'Rockport VAL', task: ['rent roll import', 'sensitivity analysis'] },
            { name: 'CoStar', task: ['sale comps export', 'lease comps search', 'submarket report'] },
            { name: 'Yardi Matrix', task: ['rent comps', 'supply pipeline data'] },
            { name: 'Dealpath', task: ['pipeline tracking', 'deal screening'] },
            { name: 'CompStak', task: ['lease comps', 'sales comps'] },
          ],
          modelTask: [
            'rent escalations', 'a lease up period', 'tenant improvements and leasing commissions',
            'a waterfall with irr hurdles', 'refinance proceeds', 'renovation premiums', 'free rent concessions',
            'a construction draw schedule',
          ],
        },
        templates: {
          discover: [
            'how to calculate {metric}',
            'what is a good {metric} for {propertyType}',
            '{metric} explained [commercial real estate]',
            'real estate financial modeling course',
          ],
          compare: ['{metric} vs {metric2}', '{software} vs {software2}', '{software} alternatives', '{metric} vs {metric2} which matters more'],
          specific: [
            '{metric} formula excel',
            '{software} {software.task}',
            'how to model {modelTask} in excel',
            '{metric} sensitivity table excel',
            '{software} {software.task} tutorial',
          ],
        },
      },
      {
        id: 'financing',
        label: 'Debt & financing',
        weight: 2,
        related: { underwriting: 2, 'deal-structures': 1, 'market-research': 1 },
        slots: {
          loan: [
            { name: 'CMBS loan', term: ['defeasance', 'yield maintenance', 'cash management trigger', 'special servicer'] },
            { name: 'bridge loan', term: ['interest rate cap', 'extension options', 'exit fee', 'interest reserve'] },
            { name: 'Fannie Mae DUS loan', term: ['yield maintenance', 'supplemental loan', 'rate lock'] },
            { name: 'Freddie Mac SBL loan', term: ['step down prepayment', 'rate lock', 'loan sizing'] },
            { name: 'life company loan', term: ['rate lock', 'prepayment penalty', 'recourse'] },
            { name: 'SBA 504 loan', term: ['owner occupancy requirement', 'down payment', 'prepayment penalty'] },
            { name: 'construction loan', term: ['completion guarantee', 'interest reserve', 'draw schedule'] },
            { name: 'HUD 221(d)(4) loan', term: ['davis bacon wages', 'processing timeline', 'mortgage insurance premium'] },
          ],
          loanTerm: [
            'loan to value', 'debt service coverage ratio', 'interest only period', 'recourse carve outs',
            'prepayment penalty', 'yield maintenance', 'defeasance',
          ],
        },
        templates: {
          discover: [
            '{loan} rates [{year}]',
            'how does a {loan} work',
            'commercial real estate refinancing [options] {year}',
            'current {loan} spreads',
          ],
          compare: ['{loan} vs {loan2}', '{loanTerm} vs {loanTerm2}', 'fixed vs floating rate {loan}', '{loan} vs {loan2} for {propertyType}'],
          specific: [
            '{loan} {loan.term} explained',
            '{loan.term} calculation example',
            '{loan} minimum dscr',
            '{loan} max ltv {propertyType}',
            'interest rate cap cost {year}',
          ],
        },
      },
      {
        id: 'deal-structures',
        label: 'Deal structures & leasing',
        weight: 1.5,
        related: { financing: 2, 'market-research': 1 },
        slots: {
          deal: [
            { name: '1031 exchange', detail: ['45 day identification rule', 'boot taxation', 'qualified intermediary fees', 'reverse exchange rules'] },
            { name: 'sale leaseback', detail: ['accounting treatment', 'cap rate pricing', 'master lease terms'] },
            { name: 'ground lease', detail: ['subordinated vs unsubordinated', 'valuation', 'rent reset clause'] },
            { name: 'triple net lease', detail: ['cam charges', 'tenant credit rating', 'rent bumps'] },
            { name: 'delaware statutory trust', detail: ['minimum investment', 'sponsor fees', 'exit options'] },
            { name: 'opportunity zone fund', detail: ['10 year hold rules', 'substantial improvement test'] },
          ],
          leaseTerm: [
            'tenant improvement allowance', 'free rent concession', 'cam reconciliation', 'gross up provision',
            'estoppel certificate', 'snda agreement', 'percentage rent',
          ],
        },
        templates: {
          discover: ['what is a {deal}', '{deal} pros and cons', '{deal} rules [{year}]', 'how {leaseTerm} works'],
          compare: ['{deal} vs {deal2}', '{leaseTerm} vs {leaseTerm2}', '{deal} for {propertyType} investors'],
          specific: ['{deal} {deal.detail}', '{leaseTerm} per square foot {market}', '{leaseTerm} template', '{deal} {deal.detail} example'],
        },
      },
    ],
  },

  {
    id: 'espresso',
    name: 'Home espresso enthusiast',
    icon: '☕',
    description: 'Upgrading a home bar: grinders, machine maintenance, dialing in light roasts.',
    slots: {
      machine: [
        { name: 'Breville Bambino Plus', issue: ['not heating', 'low pressure', 'steam wand not working', 'leaking water'], part: ['steam tip', 'portafilter basket', 'drip tray'] },
        { name: 'Breville Barista Express', issue: ['grinder not grinding', 'low pressure', 'clean me light on', 'leaking from group head'], part: ['upper burr', 'dual wall filter basket', 'steam wand tip'] },
        { name: 'Gaggia Classic Pro', issue: ['temperature surfing', 'leaking from group head', 'not steaming'], part: ['group gasket', 'shower screen', 'pid kit', 'opv spring'] },
        { name: 'Rancilio Silvia', issue: ['temperature surfing', 'low steam pressure', 'gasket leak'], part: ['pid kit', 'group gasket', 'steam knob'] },
        { name: 'Lelit Bianca', issue: ['flow paddle stiff', 'low brew pressure'], part: ['flow control paddle', 'wood kit', 'group gasket'] },
        { name: 'Profitec Go', issue: ['pid settings', 'low steam pressure'], part: ['group gasket', 'shower screen'] },
        { name: 'La Marzocco Linea Micra', issue: ['app not connecting', 'steam boiler settings'], part: ['portafilter', 'precision basket'] },
        { name: 'Rocket Appartamento', issue: ['brew temperature too hot', 'cooling flush'], part: ['group gasket', 'steam tip'] },
        { name: 'Decent DE1', issue: ['profile recommendations', 'firmware update'], part: ['steam wand', 'portafilter'] },
      ],
      grinder: [
        { name: 'Niche Zero', issue: ['retention', 'popcorning', 'grind too coarse'], task: ['burr alignment', 'cleaning', 'zero point calibration'] },
        { name: 'DF64 Gen 2', issue: ['retention', 'static', 'burr rub'], task: ['burr upgrade', 'alignment', 'zero point calibration'] },
        { name: 'Eureka Mignon Specialita', issue: ['retention', 'clumping'], task: ['single dosing mod', 'burr cleaning'] },
        { name: 'Baratza Sette 270', issue: ['loud grinding', 'inconsistent dose'], task: ['calibration', 'burr replacement'] },
        { name: 'Fellow Opus', issue: ['static', 'retention'], task: ['calibration', 'cleaning'] },
        { name: 'Timemore Sculptor 078S', issue: ['retention', 'static'], task: ['alignment', 'cleaning'] },
        { name: '1Zpresso J-Ultra', issue: ['grind setting for espresso', 'stiff adjustment'], task: ['disassembly cleaning', 'zero point'] },
        { name: 'Comandante C40', issue: ['espresso grind size', 'too slow to grind'], task: ['red clix install', 'cleaning'] },
        { name: 'Lagom P64', issue: ['burr choice', 'retention'], task: ['burr swap', 'alignment'] },
      ],
      budget: ['under $500', 'under $1000', 'under $1500', 'under $2000'],
    },
    topics: [
      {
        id: 'machines',
        label: 'Espresso machines',
        weight: 3,
        related: { grinders: 3, 'milk-maintenance': 2, technique: 1 },
        slots: {
          category: [
            'espresso machine', 'single boiler espresso machine', 'dual boiler espresso machine',
            'heat exchanger espresso machine', 'lever espresso machine', 'espresso machine with pid',
          ],
        },
        templates: {
          discover: [
            'best {category} {budget}',
            'best espresso machine for beginners [{year}]',
            'is a {category} worth it',
            'best home espresso setup {budget}',
            '{category} buying guide',
          ],
          compare: [
            '{machine} vs {machine2}',
            '{machine} review [{year}]',
            '{machine} or {machine2} for beginners',
            '{machine} vs {machine2} (steaming|temperature stability)',
          ],
          specific: [
            '{machine} {machine.issue}',
            '{machine} {machine.part} replacement',
            'how to descale {machine}',
            '{machine} {machine.part} size',
            '{machine} temperature for light roast',
          ],
        },
      },
      {
        id: 'grinders',
        label: 'Grinders',
        weight: 3,
        related: { machines: 2, technique: 2 },
        templates: {
          discover: [
            'best espresso grinder {budget}',
            'best grinder for single dosing [{year}]',
            '(best|good) hand grinder for espresso',
            'flat burr grinder for light roast',
          ],
          compare: ['{grinder} vs {grinder2}', '{grinder} vs {grinder2} for espresso', 'flat vs conical burrs [for] espresso', '{grinder} review'],
          specific: ['{grinder} {grinder.issue} fix', '{grinder} {grinder.task}', '{grinder} grind setting for espresso', '{grinder} {grinder.task} guide'],
        },
      },
      {
        id: 'technique',
        label: 'Dialing in & beans',
        weight: 2.5,
        related: { grinders: 2, machines: 1, 'milk-maintenance': 1 },
        slots: {
          roaster: [
            { name: 'Onyx Coffee Lab', blend: ['Monarch', 'Southern Weather'] },
            { name: 'Counter Culture', blend: ['Big Trouble', 'Hologram'] },
            { name: 'Stumptown', blend: ['Hair Bender', 'Holler Mountain'] },
            { name: 'Intelligentsia', blend: ['Black Cat'] },
            { name: 'Lavazza', blend: ['Super Crema', 'Gran Crema'] },
            { name: 'Verve', blend: ['Streetlevel', 'Sermon'] },
            { name: 'Black & White Coffee', blend: ['The Classic'] },
          ],
          flavor: ['sour', 'bitter', 'watery', 'astringent', 'salty'],
          roast: ['light roast', 'medium roast', 'dark roast'],
          prep: ['wdt tool', 'puck screen', 'distribution tool', 'tamping pressure', 'pre infusion'],
          basket: ['ims precision basket', 'vst ridgeless basket', 'bottomless portafilter'],
          ratio: ['1:2', '1:2.5', '1:3'],
        },
        templates: {
          discover: ['how to dial in espresso', 'espresso brew ratio [explained]', 'best espresso beans [{year}]', '{roast} espresso tips', 'espresso puck prep guide'],
          compare: [
            '{roaster} vs {roaster2} espresso',
            'wdt vs rdt espresso',
            '{basket} vs stock basket',
            '{roast} vs {roast2} for espresso',
            'pressurized vs non pressurized basket',
          ],
          specific: [
            'espresso tastes {flavor} how to fix',
            '{roaster} {roaster.blend} espresso recipe',
            'how long to rest {roast} beans for espresso',
            'espresso channeling {prep}',
            '{ratio} ratio espresso shot time',
          ],
        },
      },
      {
        id: 'milk-maintenance',
        label: 'Milk & maintenance',
        weight: 1.5,
        related: { machines: 2, technique: 1 },
        slots: {
          milk: ['oatly barista', 'minor figures oat milk', 'whole milk', 'califia barista blend'],
          cleaner: ['cafiza', 'puly caff', 'urnex dezcal'],
          water: ['third wave water', 'filtered tap water', 'distilled water', 'bottled spring water'],
          pattern: ['heart', 'tulip', 'rosetta', 'swan'],
          drink: ['flat white', 'cortado', 'cappuccino', 'latte'],
        },
        templates: {
          discover: [
            'how to steam milk for latte art',
            'best oat milk for latte art',
            'how often to backflush an espresso machine',
            'espresso machine cleaning routine',
          ],
          compare: ['{milk} vs {milk2} for latte art', '{cleaner} vs {cleaner2}', '{water} vs {water2} for espresso', '{drink} vs {drink2}'],
          specific: [
            'latte art {pattern} tutorial',
            'milk temperature for {drink}',
            'how to clean steam wand [on] {machine}',
            'espresso machine water hardness ppm',
            'how to backflush {machine}',
          ],
        },
      },
    ],
  },

  {
    id: 'botanist',
    name: 'Amateur botanist',
    icon: '🌿',
    description: 'Keys out native wildflowers, cold-stratifies seed, keeps a small herbarium.',
    slots: {
      species: [
        { name: 'Asclepias tuberosa', common: 'butterfly milkweed', lookalike: ['common milkweed', 'swamp milkweed'] },
        { name: 'Monarda fistulosa', common: 'wild bergamot', lookalike: ['bee balm', 'spotted bee balm'] },
        { name: 'Echinacea purpurea', common: 'purple coneflower', lookalike: ['pale purple coneflower', 'narrow leaf coneflower'] },
        { name: 'Rudbeckia hirta', common: 'black eyed susan', lookalike: ['brown eyed susan', 'sweet coneflower'] },
        { name: 'Sanguinaria canadensis', common: 'bloodroot', lookalike: ['twinleaf'] },
        { name: 'Podophyllum peltatum', common: 'mayapple', lookalike: ['umbrella leaf'] },
        { name: 'Arisaema triphyllum', common: 'jack in the pulpit', lookalike: ['green dragon'] },
        { name: 'Erythronium americanum', common: 'trout lily', lookalike: ['white trout lily'] },
        { name: 'Lobelia cardinalis', common: 'cardinal flower', lookalike: ['great blue lobelia'] },
        { name: 'Trillium grandiflorum', common: 'white trillium', lookalike: ['nodding trillium', 'painted trillium'] },
        { name: 'Aquilegia canadensis', common: 'wild columbine', lookalike: ['garden columbine'] },
        { name: 'Liatris spicata', common: 'dense blazing star', lookalike: ['rough blazing star', 'prairie blazing star'] },
        { name: 'Quercus alba', common: 'white oak', lookalike: ['bur oak', 'swamp white oak'] },
        { name: 'Acer rubrum', common: 'red maple', lookalike: ['silver maple', 'sugar maple'] },
      ],
      region: [
        'New England', 'the Pacific Northwest', 'the Upper Midwest', 'Appalachia', 'the Ozarks', 'Ontario',
        'Minnesota', 'Wisconsin', 'Pennsylvania', 'Michigan', 'the Great Lakes region', 'Vermont',
      ],
    },
    topics: [
      {
        id: 'identification',
        label: 'Identification',
        weight: 3,
        related: { propagation: 2, 'field-kit': 2, ferns: 1 },
        slots: {
          plantGroup: ['spring ephemerals', 'oaks', 'maples', 'ferns', 'sedges', 'asters', 'goldenrods', 'milkweeds', 'violets', 'native orchids'],
          leafType: ['alternate', 'opposite', 'whorled', 'compound', 'pinnate', 'palmate'],
          app: ['iNaturalist', 'PlantNet', 'Seek', 'PictureThis', 'Google Lens'],
        },
        templates: {
          discover: [
            'how to identify {plantGroup}',
            '{season} wildflowers [in] {region}',
            'native {plantGroup} of {region}',
            'plant identification tips for beginners',
            'how to use a dichotomous key [for plants]',
          ],
          compare: [
            '{species.common} vs {species.lookalike}',
            '{species} vs {species.lookalike} identification',
            '{app} vs {app2} [plant identification]',
            '{leafType} vs {leafType2} leaves',
          ],
          specific: [
            '{species} identification',
            '{species.common} leaf shape',
            '{species.common} bloom time [in] {region}',
            'is {species.common} native to {region}',
            '{species.common} look alikes',
            '{species} habitat',
          ],
        },
      },
      {
        id: 'propagation',
        label: 'Propagation',
        weight: 2,
        related: { identification: 2, 'field-kit': 1 },
        templates: {
          discover: [
            'how to propagate native plants from seed',
            'native plant seed starting [{season}]',
            'how to collect wildflower seeds',
            'winter sowing native plants',
          ],
          compare: [
            'cold stratification vs scarification',
            '{species.common} seeds vs plugs',
            'winter sowing vs fridge stratification',
            'native plant nursery vs growing from seed',
          ],
          specific: [
            '{species.common} cold stratification [days]',
            '{species.common} germination temperature',
            'when to plant {species.common} seeds [in] {region}',
            'how to winter sow {species.common}',
            '{species.common} seed collection timing',
          ],
        },
      },
      {
        id: 'field-kit',
        label: 'Field guides & herbarium',
        weight: 1.5,
        related: { identification: 2 },
        slots: {
          guide: [
            "Newcomb's Wildflower Guide", 'Peterson Field Guide to Wildflowers',
            'National Audubon Society Field Guide to Wildflowers', 'Sibley Guide to Trees', 'Botany in a Day',
          ],
          latinTerm: ['tuberosa', 'canadensis', 'americanum', 'grandiflorum', 'hirta', 'fistulosa', 'cardinalis', 'rubrum', 'triphyllum'],
          lens: ['10x hand lens', '20x hand lens', 'triplet loupe'],
        },
        templates: {
          discover: [
            'how to press plants for a herbarium',
            'best wildflower field guide [for] {region}',
            'best hand lens for botany',
            'how to start a herbarium',
          ],
          compare: ['{guide} vs {guide2}', '{lens} vs {lens2} [for botany]', 'plant press vs book pressing'],
          specific: [
            'herbarium specimen label format',
            'how to mount herbarium specimens',
            'botanical latin {latinTerm} meaning',
            '{guide} [{region}] edition',
            'how to dry thick stems for a herbarium',
          ],
        },
      },
      {
        id: 'ferns',
        label: 'Ferns & mosses',
        weight: 1,
        related: { identification: 2, 'field-kit': 1 },
        slots: {
          fern: [
            'cinnamon fern', 'interrupted fern', 'ostrich fern', 'sensitive fern', 'lady fern', 'christmas fern',
            'maidenhair fern', 'bracken fern', 'royal fern',
          ],
        },
        templates: {
          discover: ['fern identification guide', 'common mosses of {region}', 'how to identify ferns by sori', 'native ferns for shade gardens'],
          compare: ['{fern} vs {fern2}', 'liverwort vs moss', '{fern} vs {fern2} fiddleheads'],
          specific: ['{fern} sori', '{fern} identification', '{fern} growing conditions', 'is {fern} native to {region}'],
        },
      },
    ],
  },

  {
    id: 'watch-collector',
    name: 'Vintage watch collector',
    icon: '⌚',
    description: 'Hunts honest-condition references, checks dials and movements, follows auction results.',
    slots: {
      model: [
        { name: 'Omega Speedmaster 145.022', brand: 'Omega', caliber: 'caliber 861' },
        { name: 'Omega Speedmaster 105.012', brand: 'Omega', caliber: 'caliber 321' },
        { name: 'Omega Seamaster 300 165.024', brand: 'Omega', caliber: 'caliber 552' },
        { name: 'Rolex Datejust 1601', brand: 'Rolex', caliber: 'caliber 1570' },
        { name: 'Rolex Submariner 5513', brand: 'Rolex', caliber: 'caliber 1520' },
        { name: 'Rolex Explorer 1016', brand: 'Rolex', caliber: 'caliber 1570' },
        { name: 'Seiko 6105-8110', brand: 'Seiko', caliber: 'caliber 6105' },
        { name: 'Seiko 62MAS', brand: 'Seiko', caliber: 'caliber 6217' },
        { name: 'Grand Seiko 44GS', brand: 'Grand Seiko', caliber: 'caliber 4420' },
        { name: 'Heuer Carrera 2447', brand: 'Heuer', caliber: 'Valjoux 72' },
        { name: 'Universal Geneve Polerouter', brand: 'Universal Geneve', caliber: 'microtor caliber 215' },
        { name: 'Zenith El Primero A386', brand: 'Zenith', caliber: 'caliber 3019 PHC' },
        { name: 'IWC Ingenieur 666', brand: 'IWC', caliber: 'caliber 852' },
        { name: 'Longines Conquest', brand: 'Longines', caliber: 'caliber 19AS' },
      ],
      brand: ['Omega', 'Rolex', 'Seiko', 'Heuer', 'Universal Geneve', 'Longines', 'Zenith', 'IWC', 'Grand Seiko', 'Jaeger-LeCoultre', 'Tudor'],
      budget: ['under $2000', 'under $5000', 'under $10000'],
    },
    topics: [
      {
        id: 'references',
        label: 'References & dials',
        weight: 3,
        related: { movements: 2, market: 2, straps: 1 },
        templates: {
          discover: [
            'vintage {brand} watches [for beginners]',
            'best vintage chronograph {budget}',
            'vintage dive watches worth buying',
            'how to start collecting vintage watches',
            'most underrated vintage watches [{year}]',
          ],
          compare: ['{model} vs {model2}', '{brand} vs {brand2} vintage', 'tritium vs radium lume', '{model} vs modern reissue'],
          specific: [
            '{model} reference guide',
            '{model} dial variations',
            '{model} fake dial how to tell',
            '{model} correct bracelet',
            '{model} serial numbers by year',
            '{model} {model.caliber} service',
          ],
        },
      },
      {
        id: 'movements',
        label: 'Movements & servicing',
        weight: 2,
        related: { references: 2 },
        slots: {
          caliber: [
            'Omega caliber 861', 'Omega caliber 321', 'Rolex caliber 1570', 'Valjoux 72', 'Seiko 6105',
            'Zenith 3019 PHC', 'ETA 2824-2', 'Unitas 6497', 'Lemania 1873',
          ],
          tool: ['Weishi 1900 timegrapher', 'Weishi 1000 timegrapher', 'Witschi chronoscope'],
        },
        templates: {
          discover: [
            'how often to service a vintage watch',
            'vintage watch service cost [{year}]',
            'how to regulate a mechanical watch',
            'how to use a timegrapher',
          ],
          compare: ['{caliber} vs {caliber2}', 'hesalite vs sapphire crystal', 'independent watchmaker vs brand service', '{tool} vs {tool2}'],
          specific: [
            '{caliber} service interval',
            '{caliber} amplitude [on timegrapher]',
            'beat error acceptable range',
            '{caliber} parts availability',
            '{tool} lift angle setting',
            '{model.caliber} common problems',
          ],
        },
      },
      {
        id: 'market',
        label: 'Buying & market',
        weight: 2,
        related: { references: 2, straps: 1 },
        slots: {
          venue: ['Chrono24', 'eBay', 'Phillips', "Christie's", 'Bonhams', 'Omega Forums', 'WatchUSeek', 'Bring a Loupe'],
          condition: ['tropical dial', 'ghost bezel', 'patina', 'unpolished case', 'service dial'],
        },
        templates: {
          discover: [
            'where to buy vintage watches online',
            'vintage watch market {year}',
            'vintage watch auction results {year}',
            'how to avoid fake vintage watches',
          ],
          compare: [
            '{venue} vs {venue2} for vintage watches',
            'service dial vs original dial value',
            'box and papers vs watch only value',
            '{venue} vs {venue2} fees',
          ],
          specific: ['{model} price history', '{model} {condition} value', 'how to spot a redial', '{venue} buyer premium', '{model} auction results [{year}]'],
        },
      },
      {
        id: 'straps',
        label: 'Straps & bracelets',
        weight: 1,
        related: { references: 2, market: 1 },
        slots: {
          strap: ['nato strap', 'tropic strap', 'bund strap', 'perlon strap', 'shell cordovan strap', 'beads of rice bracelet', 'flat link bracelet'],
          lugWidth: ['18mm', '19mm', '20mm', '22mm'],
        },
        templates: {
          discover: ['best straps for vintage watches', 'how to change a watch strap', 'spring bar tool recommendations'],
          compare: ['{strap} vs {strap2}', 'nato vs leather strap [for vintage watch]', 'tropic strap vs rubber dive strap'],
          specific: ['{model} lug width', '{strap} {lugWidth}', '{model} bracelet end links', '{model} best strap'],
        },
      },
    ],
  },

  {
    id: 'astronomer',
    name: 'Amateur astronomer',
    icon: '🔭',
    description: 'Backyard observer with a Dobsonian, dabbling in smart-telescope astrophotography.',
    slots: {
      telescope: [
        { name: 'Apertura AD8', part: ['focuser upgrade', 'finder scope', 'coma corrector'] },
        { name: 'Sky-Watcher Classic 200P', part: ['focuser upgrade', 'telrad mount', 'cooling fan'] },
        { name: 'Celestron NexStar 8SE', part: ['dew shield', 'wedge', 'power tank'] },
        { name: 'Celestron StarSense Explorer DX 130AZ', part: ['eyepiece upgrade', 'phone dock'] },
        { name: 'Sky-Watcher EvoStar 80ED', part: ['field flattener', 'focal reducer'] },
        { name: 'Orion SkyQuest XT8', part: ['right angle finder', 'focuser upgrade'] },
        { name: 'Zhumell Z10', part: ['light shroud', 'finder scope'] },
        { name: 'Explore Scientific AR102', part: ['star diagonal', 'mount upgrade'] },
      ],
      target: [
        'Andromeda Galaxy', 'Orion Nebula', 'Ring Nebula', 'Pleiades', 'Hercules Cluster', 'Whirlpool Galaxy',
        'Double Cluster', 'Lagoon Nebula', "Jupiter's moons", "Saturn's rings", 'Crab Nebula', 'Owl Cluster',
      ],
      budget: ['under $300', 'under $500', 'under $1000'],
    },
    topics: [
      {
        id: 'telescopes',
        label: 'Telescopes & eyepieces',
        weight: 3,
        related: { observing: 2, astrophotography: 1 },
        slots: {
          scopeType: ['dobsonian', 'refractor', 'schmidt cassegrain', 'reflector'],
          eyepiece: ['Baader Hyperion zoom', 'Televue Delos', 'Explore Scientific 82 degree', 'Celestron Luminos', 'SVBONY 68 degree'],
        },
        templates: {
          discover: [
            'best beginner telescope [{year}]',
            'best telescope {budget}',
            'what can you see with an 8 inch dobsonian',
            'best telescope for planets',
            '{scopeType} telescope buying guide',
          ],
          compare: ['{telescope} vs {telescope2}', '{scopeType} vs {scopeType2} [for beginners]', '{eyepiece} vs {eyepiece2}', 'goto vs manual telescope'],
          specific: [
            'how to collimate {telescope}',
            '{telescope} {telescope.part}',
            '{telescope} best eyepieces',
            '{telescope} {eyepiece} focal length',
            '{telescope} cool down time',
          ],
        },
      },
      {
        id: 'observing',
        label: 'Observing targets',
        weight: 2.5,
        related: { telescopes: 2, 'dark-skies': 2 },
        templates: {
          discover: [
            'what to see in the night sky [in] {month}',
            'best deep sky objects for beginners',
            'planets visible tonight',
            'messier objects for small telescopes',
            'meteor shower {month} {year}',
          ],
          compare: ['{target} vs {target2} through a telescope', 'oiii filter vs uhc filter', 'binoculars vs telescope for beginners'],
          specific: [
            'how to find {target}',
            '{target} best time to view [in] {month}',
            '{target} magnification needed',
            'can you see {target} with binoculars',
            '{target} star hopping',
          ],
        },
      },
      {
        id: 'astrophotography',
        label: 'Astrophotography',
        weight: 2,
        related: { telescopes: 1, observing: 1 },
        slots: {
          camera: ['ZWO ASI533MC Pro', 'ZWO ASI585MC', 'ZWO Seestar S50', 'Dwarf 3', 'Vaonis Vespera II', 'Canon EOS R6'],
          stacker: ['Siril', 'DeepSkyStacker', 'PixInsight', 'Astro Pixel Processor', 'GraXpert'],
          capture: ['N.I.N.A.', 'ASIAIR', 'KStars Ekos'],
        },
        templates: {
          discover: [
            'astrophotography for beginners [{year}]',
            'is a smart telescope worth it',
            'how to photograph the milky way',
            'astrophotography setup {budget}',
          ],
          compare: ['{camera} vs {camera2}', '{stacker} vs {stacker2}', '{capture} vs {capture2}'],
          specific: [
            '{stacker} stacking tutorial',
            '{camera} gain settings',
            'how to plate solve in {capture}',
            '{camera} {target} exposure time',
            '{stacker} background extraction',
          ],
        },
      },
      {
        id: 'dark-skies',
        label: 'Dark skies',
        weight: 1,
        related: { observing: 2 },
        slots: {
          park: [
            'Cherry Springs State Park', 'Big Bend National Park', 'Great Basin National Park', 'Death Valley National Park',
            'Headlands International Dark Sky Park', 'Acadia National Park', 'Natural Bridges National Monument',
          ],
          bortle: ['bortle 3', 'bortle 4', 'bortle 5', 'bortle 7'],
        },
        templates: {
          discover: ['dark sky parks near me', 'bortle scale explained', 'light pollution map', 'best stargazing spots [in the us]'],
          compare: ['{park} vs {park2} stargazing', '{bortle} vs {bortle2}', 'new moon vs full moon stargazing'],
          specific: ['{park} stargazing [{month}]', '{park} bortle class', 'new moon dates {month} {year}', '{park} campground astronomy'],
        },
      },
    ],
  },

  {
    id: 'trail-runner',
    name: 'Weekend trail runner',
    icon: '🏃',
    description: 'Training for a first 50K: shoes, vests, fueling and vertical gain.',
    slots: {
      shoe: [
        { name: 'Hoka Speedgoat 6', spec: ['drop', 'stack height', 'weight'], issue: ['sizing', 'heel slip', 'durability'] },
        { name: 'Salomon Speedcross 6', spec: ['drop', 'lug depth', 'weight'], issue: ['sizing', 'narrow fit'] },
        { name: 'Altra Lone Peak 9', spec: ['stack height', 'toe box width'], issue: ['sizing', 'durability'] },
        { name: 'La Sportiva Bushido III', spec: ['drop', 'weight'], issue: ['break in period', 'sizing'] },
        { name: 'Brooks Cascadia 18', spec: ['drop', 'stack height'], issue: ['sizing', 'heel slip'] },
        { name: 'Saucony Peregrine 15', spec: ['drop', 'lug depth'], issue: ['sizing', 'durability'] },
        { name: 'Nike Pegasus Trail 5', spec: ['drop', 'weight'], issue: ['sizing', 'grip on wet rock'] },
        { name: 'Hoka Mafate Speed 4', spec: ['stack height', 'weight'], issue: ['sizing', 'durability'] },
      ],
      distance: ['50k', '50 mile', '100k', 'trail half marathon', '100 mile'],
    },
    topics: [
      {
        id: 'shoes',
        label: 'Shoes',
        weight: 3,
        related: { training: 2, gear: 1 },
        slots: { terrain: ['technical terrain', 'mud', 'rocky trails', 'ultramarathons', 'wet rock', 'groomed trails'] },
        templates: {
          discover: [
            'best trail running shoes [{year}]',
            'best trail shoes for {terrain}',
            'zero drop trail running shoes',
            'trail running shoes for wide feet',
            'when to replace trail running shoes',
          ],
          compare: ['{shoe} vs {shoe2}', '{shoe} vs {shoe2} for {terrain}', '{shoe} review [{year}]', 'trail shoes vs road shoes'],
          specific: ['{shoe} {shoe.spec}', '{shoe} {shoe.issue}', '{shoe} vs road shoe sizing', 'heel lock lacing {shoe}', '{shoe} mileage before replacing'],
        },
      },
      {
        id: 'training',
        label: 'Training',
        weight: 3,
        related: { nutrition: 2, gear: 1, shoes: 1 },
        slots: {
          weeks: ['12', '16', '20', '24'],
          race: ['Western States', 'UTMB', 'Leadville 100', 'Black Canyon 100k', 'Lake Sonoma 50', 'Broken Arrow Skyrace', 'Javelina Jundred'],
        },
        templates: {
          discover: [
            'how to train for a {distance}',
            'trail running for beginners',
            '{distance} training plan [for beginners]',
            'how to run uphill efficiently',
            'strength training for trail runners',
          ],
          compare: ['zone 2 vs tempo runs', 'hill repeats vs stair climbing', '{distance} vs {distance2} training', 'time on feet vs mileage training'],
          specific: [
            '{distance} training plan {weeks} weeks',
            'how much vertical gain per week for a {distance}',
            'back to back long runs {distance}',
            'how long to taper for a {distance}',
            '{race} qualifying races [{year}]',
          ],
        },
      },
      {
        id: 'gear',
        label: 'Gear',
        weight: 2,
        related: { shoes: 1, training: 1 },
        slots: {
          vest: ['Salomon ADV Skin 12', 'Nathan VaporKrar', 'Ultimate Direction Mountain Vest', 'Black Diamond Distance 8', 'Patagonia Slope Runner'],
          watch: [
            { name: 'Coros Apex 2 Pro', feature: ['breadcrumb navigation', 'battery life', 'track back'] },
            { name: 'Garmin Fenix 8', feature: ['climbpro', 'battery life', 'training readiness'] },
            { name: 'Garmin Forerunner 965', feature: ['course navigation', 'battery life', 'training load'] },
            { name: 'Suunto Race S', feature: ['route navigation', 'battery life'] },
            { name: 'Coros Vertix 2S', feature: ['offline maps', 'battery life'] },
          ],
          headlamp: ['Petzl Nao RL', 'Black Diamond Spot 400', 'Nitecore NU25', 'Petzl Swift RL'],
        },
        templates: {
          discover: [
            'best hydration vest [{year}]',
            'best gps watch for trail running',
            'trail running gear checklist',
            'best headlamp for night trail running',
          ],
          compare: ['{vest} vs {vest2}', '{watch} vs {watch2}', 'running poles vs no poles ultramarathon', '{headlamp} vs {headlamp2}'],
          specific: ['{watch} {watch.feature}', '{vest} sizing', '{watch} ultra mode battery', '{headlamp} lumens [and] burn time', '{vest} soft flask size'],
        },
      },
      {
        id: 'nutrition',
        label: 'Fueling',
        weight: 1.5,
        related: { training: 2 },
        slots: {
          gel: ['Maurten Gel 100', 'GU Energy Gel', 'SIS Beta Fuel', 'Spring Energy Awesome Sauce', 'Precision Fuel PF 30'],
          drink: ['Tailwind Endurance Fuel', 'Skratch Labs Hydration', 'Precision Hydration PH 1500', 'LMNT'],
        },
        templates: {
          discover: [
            'trail running nutrition [for beginners]',
            'how many calories per hour ultramarathon',
            'electrolytes for long runs',
            'how to train your gut for ultras',
          ],
          compare: ['{gel} vs {gel2}', 'gels vs real food ultramarathon', '{drink} vs {drink2}'],
          specific: [
            'how many carbs per hour for a {distance}',
            '{gel} carbs per serving',
            'how many salt tabs per hour',
            '{drink} mixing ratio',
            '{gel} caffeine content',
          ],
        },
      },
    ],
  },

  {
    id: 'sourdough',
    name: 'Sourdough home baker',
    icon: '🍞',
    description: 'Keeps a starter alive, chases open crumb, experiments with whole grains.',
    slots: {
      bread: [
        'sourdough boule', 'sourdough batard', 'sourdough baguette', 'sourdough focaccia', 'sourdough bagels',
        'ciabatta', 'pan de mie', 'rye bread', 'sourdough sandwich loaf', 'english muffins',
      ],
      flour: [
        'King Arthur bread flour', 'King Arthur all purpose flour', "Central Milling Artisan Baker's Craft",
        "Bob's Red Mill whole wheat", 'spelt flour', 'einkorn flour', 'dark rye flour', 'T65 flour',
      ],
      temp: ['68', '72', '75', '78', '80'],
    },
    topics: [
      {
        id: 'starter',
        label: 'Starter',
        weight: 2,
        related: { technique: 2, tools: 1 },
        slots: {
          starterIssue: ['not rising', 'smells like acetone', 'hooch on top', 'too runny', 'mold on top', 'not doubling'],
          ratio: ['1:1:1', '1:2:2', '1:5:5', '1:10:10'],
        },
        templates: {
          discover: [
            'how to make a sourdough starter [from scratch]',
            'sourdough starter feeding schedule',
            'sourdough discard recipes',
            'how to revive a sourdough starter',
          ],
          compare: ['{flour} vs {flour2} for starter', 'stiff starter vs liquid starter', '100% hydration vs 50% hydration starter', 'levain vs starter'],
          specific: [
            'sourdough starter {starterIssue}',
            'starter feeding ratio {ratio}',
            'how to store sourdough starter in the fridge',
            'starter peak time at {temp} degrees',
            'how to dry sourdough starter',
          ],
        },
      },
      {
        id: 'technique',
        label: 'Technique',
        weight: 3,
        related: { starter: 1, tools: 2 },
        slots: {
          breadIssue: ['flat loaf', 'gummy crumb', 'too sour', 'no oven spring', 'tearing when shaping', 'big holes under crust', 'sticky dough'],
          fold: ['stretch and fold', 'coil fold', 'lamination', 'slap and fold'],
        },
        templates: {
          discover: [
            'sourdough bread recipe for beginners',
            'how to shape a {bread}',
            'how to get an open crumb sourdough',
            'sourdough baking schedule [for working people]',
          ],
          compare: ['{fold} vs {fold2}', 'cold retard vs same day bake', 'autolyse vs fermentolyse', '{bread} vs {bread2}'],
          specific: [
            'bulk fermentation time at {temp} degrees',
            'sourdough {breadIssue}',
            'how to score a {bread}',
            '{bread} hydration percentage',
            '{bread} baking temperature and time',
          ],
        },
      },
      {
        id: 'tools',
        label: 'Flour & tools',
        weight: 1.5,
        related: { technique: 2, starter: 1 },
        slots: {
          tool: ['banneton', 'bread lame', 'bench scraper', 'danish dough whisk', 'Brød & Taylor proofer', 'Challenger bread pan', 'Lodge combo cooker', 'baking steel'],
        },
        templates: {
          discover: ['best flour for sourdough bread', 'best banneton for beginners', 'bread baking tools [for beginners]', 'best dutch oven for sourdough'],
          compare: ['{flour} vs {flour2}', '{tool} vs {tool2}', 'rattan vs wood pulp banneton', 'Challenger bread pan vs dutch oven'],
          specific: [
            '{flour} protein content',
            '{flour} hydration',
            'how to clean a {tool}',
            'Brød & Taylor proofer settings for sourdough',
            '{flour} sourdough recipe',
          ],
        },
      },
    ],
  },

  {
    id: 'slow-traveler',
    name: 'Slow traveler',
    icon: '🧳',
    description: 'Plans long, carry-on-only trips: neighborhoods, rail links, food markets.',
    slots: {
      city: [
        { name: 'Kyoto', country: 'Japan', area: ['Gion', 'Higashiyama', 'Arashiyama', 'Kyoto Station'], sight: ['Fushimi Inari', 'Kinkaku-ji', 'Arashiyama bamboo grove', 'Nishiki Market'], food: ['kaiseki', 'yudofu', 'matcha'], next: ['Osaka', 'Nara', 'Kanazawa', 'Tokyo'] },
        { name: 'Osaka', country: 'Japan', area: ['Namba', 'Umeda', 'Shinsekai'], sight: ['Osaka Castle', 'Dotonbori', 'Kuromon Market'], food: ['takoyaki', 'okonomiyaki', 'kushikatsu'], next: ['Kyoto', 'Hiroshima', 'Kobe'] },
        { name: 'Lisbon', country: 'Portugal', area: ['Alfama', 'Baixa', 'Principe Real', 'Chiado'], sight: ['Belem Tower', 'Jeronimos Monastery', 'Tram 28', 'LX Factory'], food: ['pastel de nata', 'bifana', 'ginjinha'], next: ['Porto', 'Sintra', 'Lagos'] },
        { name: 'Porto', country: 'Portugal', area: ['Ribeira', 'Cedofeita', 'Vila Nova de Gaia'], sight: ['Livraria Lello', 'Dom Luis I Bridge', 'port wine cellars'], food: ['francesinha', 'port wine', 'bolinhos de bacalhau'], next: ['Lisbon', 'Braga', 'Coimbra'] },
        { name: 'Ljubljana', country: 'Slovenia', area: ['Old Town', 'Trnovo'], sight: ['Ljubljana Castle', 'Triple Bridge', 'Central Market'], food: ['struklji', 'kranjska klobasa', 'potica'], next: ['Lake Bled', 'Zagreb', 'Trieste'] },
        { name: 'Oaxaca', country: 'Mexico', area: ['Centro', 'Jalatlaco', 'Xochimilco'], sight: ['Monte Alban', 'Hierve el Agua', 'Mercado 20 de Noviembre'], food: ['mole negro', 'tlayudas', 'mezcal'], next: ['Mexico City', 'Puerto Escondido'] },
        { name: 'Tbilisi', country: 'Georgia', area: ['Old Tbilisi', 'Vake', 'Sololaki'], sight: ['Narikala Fortress', 'sulfur baths', 'Fabrika'], food: ['khachapuri', 'khinkali', 'churchkhela'], next: ['Kazbegi', 'Kutaisi', 'Batumi'] },
        { name: 'Hoi An', country: 'Vietnam', area: ['Ancient Town', 'An Bang Beach', 'Cam Thanh'], sight: ['Japanese Covered Bridge', 'My Son Sanctuary', 'lantern night market'], food: ['cao lau', 'banh mi', 'white rose dumplings'], next: ['Da Nang', 'Hue'] },
        { name: 'Seville', country: 'Spain', area: ['Santa Cruz', 'Triana', 'Alameda'], sight: ['Real Alcazar', 'Plaza de Espana', 'Seville Cathedral'], food: ['tapas', 'salmorejo', 'espinacas con garbanzos'], next: ['Cordoba', 'Granada', 'Cadiz', 'Madrid'] },
        { name: 'Krakow', country: 'Poland', area: ['Old Town', 'Kazimierz', 'Podgorze'], sight: ['Wawel Castle', 'Wieliczka Salt Mine', 'Main Market Square'], food: ['pierogi', 'obwarzanek', 'zapiekanka'], next: ['Warsaw', 'Zakopane', 'Wroclaw'] },
      ],
      days: ['3', '4', '5', '7', '10'],
    },
    topics: [
      {
        id: 'destinations',
        label: 'Destinations & itineraries',
        weight: 3,
        related: { logistics: 2, food: 2 },
        templates: {
          discover: [
            '{city} itinerary {days} days',
            'best time to visit {city}',
            '{city.country} travel tips [for] first time',
            'is {city} worth visiting',
            '{city} on a budget',
          ],
          compare: ['{city} vs {city2} [for first timers]', '{city.area} vs {city.area2} where to stay', '{city} or {city2} in {month}'],
          specific: [
            '{city.sight} tickets [how far in advance]',
            '{city.sight} opening hours',
            '{city.sight} best time to avoid crowds',
            'where to stay in {city} {city.area}',
            '{city} in {month} weather',
            'things to do in {city.area} {city}',
          ],
        },
      },
      {
        id: 'logistics',
        label: 'Logistics & packing',
        weight: 2,
        related: { destinations: 2 },
        slots: {
          bag: ['Osprey Farpoint 40', 'Tortuga Travel Backpack', 'Peak Design Travel Backpack 45L', 'Patagonia Black Hole MLC', 'Aer Travel Pack 3'],
        },
        templates: {
          discover: ['best esim for {city.country}', 'carry on only packing list {days} days', 'best travel backpack [carry on]', '{city.country} train travel guide'],
          compare: ['{bag} vs {bag2}', 'esim vs local sim [in] {city.country}', '{city} to {city.next} train vs bus'],
          specific: [
            '{city} public transport card',
            '{city} airport to {city.area}',
            '{bag} packing list',
            '{city} to {city.next} train time',
            '{city.country} rail pass worth it [{year}]',
          ],
        },
      },
      {
        id: 'food',
        label: 'Food & markets',
        weight: 1.5,
        related: { destinations: 2 },
        templates: {
          discover: ['what to eat in {city}', '{city} food guide', 'best cooking class in {city}', '{city} food markets'],
          compare: ['{city.food} vs {city.food2}', '{city} food tour vs cooking class', 'best {city.food} {city.area} vs {city.area2}'],
          specific: ['best {city.food} in {city}', '{city.food} near {city.sight}', 'where to eat {city.food} [in] {city.area}', '{city.food} recipe'],
        },
      },
    ],
  },
]);
