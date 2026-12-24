import { describe, it, expect } from 'vitest';
import {
  resolveCapabilityProfile,
  optionAllowedForCapability,
  deterministicDecline,
  declineVertical,
} from '@conversation-engine/conversation-orchestrator';
import { detectBusinessType, buildStarterOptions } from '../services/scan-brand-adapter';
import {
  bookingKindForBusinessType,
  detectBookingIntent,
  storeBookingBlockedReply,
  mismatchedBookingBlockedReply,
} from '../services/booking';
import {
  classifyBusinessKind,
  intentWordForKind,
  kindMayRecordOrders,
} from '../services/order-feed';
import { deriveWidgetDefaults, BrandExtractor } from '@conversation-engine/saas-core';

// Team C 2026-12-24 17:53 PKT per-vertical eval / cross-type leak
// matrix. One row per business type, judged on every surface a
// visitor or owner sees: capability vertical + starters, chip gate,
// booking-or-order flow kind, dashboard kind + intent word + bought
// gate, scan classification + scan starters, decline wording.
// Trap rows: a product/food/animal/subscription word inside another
// vertical's name or catalogue must never reclassify the tenant.

function docs(content: string): any[] {
  return [{ content, metadata: { sourceUrl: 'https://example.com/' } }];
}

interface Row {
  type: string;
  kb: string;
  vertical: string;
  ordering: boolean;
  booking: boolean;
  bookingKind: string | undefined;
  dash: 'store' | 'booking' | 'saas' | 'unknown';
  scan: string;
  starterMatch: RegExp;
  starterBan: RegExp;
}

const ROWS: Row[] = [
  {
    type: 'pet store',
    kb: 'Dog harness and cat food at our pet store. Add to cart, free shipping, shop now. Size chart and returns.',
    vertical: 'pet', ordering: true, booking: false, bookingKind: 'none',
    dash: 'store', scan: 'pet',
    starterMatch: /size|shipping/i, starterBan: /appointment|demo|menu|viewing|counselling|trial/i,
  },
  {
    type: 'ecommerce',
    kb: 'Online store. Add to cart, buy now, free shipping. /products/shoes returns policy.',
    vertical: 'ecommerce', ordering: true, booking: false, bookingKind: 'none',
    dash: 'store', scan: 'ecommerce',
    starterMatch: /shipping|returns/i, starterBan: /appointment|demo|menu|viewing|counselling/i,
  },
  {
    type: 'clinic',
    kb: 'Medical clinic. Doctors and patients, treatment and healthcare. Book an appointment, insurance accepted.',
    vertical: 'clinic', ordering: false, booking: true, bookingKind: 'appointment',
    dash: 'booking', scan: 'healthcare',
    starterMatch: /appointment/i, starterBan: /shipping|demo|menu|viewing|counselling|cart/i,
  },
  {
    type: 'restaurant',
    kb: 'Restaurant dining with our chef. Our menu: biryani, burger and pizza. Reserve a table.',
    vertical: 'restaurant', ordering: false, booking: true, bookingKind: 'table',
    dash: 'booking', scan: 'restaurant',
    starterMatch: /menu|reservation/i, starterBan: /shipping|demo|viewing|counselling|appointment/i,
  },
  {
    type: 'cafe',
    kb: 'Our cafe serves coffee, brunch and cakes. Opening hours 7am to 3pm, dine in.',
    vertical: 'restaurant', ordering: false, booking: true, bookingKind: 'table',
    dash: 'booking', scan: 'restaurant',
    starterMatch: /menu|reservation/i, starterBan: /shipping|demo|viewing|counselling/i,
  },
  {
    type: 'salon',
    kb: 'Hair salon and spa. Haircut, facial and massage services. Book an appointment.',
    vertical: 'services', ordering: false, booking: true, bookingKind: 'appointment',
    dash: 'booking', scan: 'salon',
    starterMatch: /appointment|services/i, starterBan: /shipping|demo|menu|viewing|counselling|cart/i,
  },
  {
    type: 'education',
    kb: 'University courses and degree programs. Tuition, admission, enrolment and counselling on campus.',
    vertical: 'education', ordering: false, booking: true, bookingKind: 'counselling',
    dash: 'booking', scan: 'education',
    starterMatch: /courses|counselling/i, starterBan: /shipping|trial|demo|menu|viewing|returns/i,
  },
  {
    type: 'saas',
    kb: 'SaaS software platform. Pricing plans per user, dashboard, integrations, API. Book a demo, free trial.',
    vertical: 'saas', ordering: false, booking: false, bookingKind: 'demo',
    dash: 'saas', scan: 'saas',
    starterMatch: /demo|pricing|features/i, starterBan: /shipping|menu|viewing|counselling|appointment|returns/i,
  },
  {
    type: 'real estate',
    kb: 'Real estate listings. Homes for sale and apartments for rent, landlord lease, schedule a viewing, mortgage help.',
    vertical: 'real-estate', ordering: false, booking: true, bookingKind: 'viewing',
    dash: 'booking', scan: 'real_estate',
    starterMatch: /listings|viewing/i, starterBan: /shipping|demo|menu|counselling|appointment/i,
  },
];

describe('vertical1753 matrix: core types agree on every surface', () => {
  for (const row of ROWS) {
    it(row.type, () => {
      const cap = resolveCapabilityProfile({ business_type: row.type }, row.kb);
      expect(cap.vertical).toBe(row.vertical);
      expect(cap.ordering).toBe(row.ordering);
      expect(cap.booking).toBe(row.booking);
      expect(cap.starters.join(' ')).toMatch(row.starterMatch);
      expect(cap.starters.join(' ')).not.toMatch(row.starterBan);
      expect(bookingKindForBusinessType(row.type)).toBe(row.bookingKind);
      expect(classifyBusinessKind(row.type)).toBe(row.dash);
      expect(detectBusinessType(docs(row.kb))).toBe(row.scan);
      // Dashboard signals: bought only for stores, intent word per kind.
      expect(kindMayRecordOrders(row.dash)).toBe(row.dash === 'store');
      expect(intentWordForKind(row.dash)).toBe(
        row.dash === 'booking' ? 'booking' : row.dash === 'saas' ? 'demo' : 'buying');
      // Every starter this vertical shows passes its own chip gate.
      for (const starter of cap.starters) {
        expect(optionAllowedForCapability(cap, starter), starter).toBe(true);
      }
    });
  }
});

describe('vertical1753 matrix: cross-type chip gate', () => {
  const caps = Object.fromEntries(ROWS.map((r) => [
    r.type, resolveCapabilityProfile({ business_type: r.type }, r.kb),
  ]));
  const banned: Array<[string, string[]]> = [
    // label, types that must never show it
    ['Shipping & delivery', ['clinic', 'restaurant', 'cafe', 'salon', 'education', 'saas', 'real estate']],
    ['Returns & exchange', ['clinic', 'restaurant', 'salon', 'education', 'saas', 'real estate']],
    ['Book a demo', ['pet store', 'ecommerce', 'clinic', 'restaurant', 'salon', 'education', 'real estate']],
    ['Start free trial', ['pet store', 'clinic', 'restaurant', 'salon', 'education']],
    ['Make a reservation', ['pet store', 'clinic', 'salon', 'education', 'saas', 'real estate']],
    ['View the menu', ['pet store', 'clinic', 'salon', 'education', 'saas']],
    ['Schedule a viewing', ['pet store', 'clinic', 'restaurant', 'salon', 'education', 'saas']],
    ['Book counselling', ['pet store', 'clinic', 'restaurant', 'salon', 'saas']],
    ['Book an appointment', ['pet store', 'ecommerce', 'restaurant', 'real estate', 'education']],
    ['Delivery options', ['clinic', 'salon', 'education', 'saas', 'real estate']],
    ['Delivery & assembly', ['clinic', 'restaurant', 'salon', 'education', 'saas']],
    ['Shade & skin help', ['pet store', 'clinic', 'restaurant', 'education', 'saas']],
    ['Dimensions & materials', ['pet store', 'clinic', 'restaurant', 'education', 'saas']],
    ['Class timings', ['pet store', 'clinic', 'restaurant', 'salon', 'saas']],
    ['See Features', ['pet store', 'clinic', 'restaurant', 'salon', 'education']],
    ['Areas covered', ['pet store', 'clinic', 'restaurant', 'education', 'saas']],
    ['Get a quote', ['pet store', 'clinic', 'restaurant', 'education', 'saas']],
  ];
  for (const [label, types] of banned) {
    it(`"${label}" stays out of ${types.join('/')}`, () => {
      for (const t of types) {
        expect(optionAllowedForCapability(caps[t], label), `${label} on ${t}`).toBe(false);
      }
    });
  }
});

describe('vertical1753 leaks: shop-suffix trades are not stores', () => {
  // Brain73 fixed the capability side (barber shop = services) but
  // the booking-kind map and dashboard classifier still read the
  // bare "shop" as a store: booking flow blocked, bought row shown.
  it('barber shop books appointments on every surface', () => {
    const kb = 'Barber shop. Haircuts, beard trims and skin fades. Book an appointment.';
    const cap = resolveCapabilityProfile({ business_type: 'barber shop' }, kb);
    expect(cap.vertical).toBe('services');
    expect(cap.booking).toBe(true);
    expect(bookingKindForBusinessType('barber shop')).toBe('appointment');
    expect(classifyBusinessKind('barber shop')).toBe('booking');
    expect(detectBookingIntent('I want to book an appointment', 'barber shop')?.kind)
      .toBe('appointment');
    expect(storeBookingBlockedReply('I want to book an appointment', 'barber shop')).toBeNull();
  });

  it('repair shop books appointments on every surface', () => {
    const kb = 'Phone repair shop. Screen repair and battery replacement. Get a quote.';
    const cap = resolveCapabilityProfile({ business_type: 'phone repair shop' }, kb);
    expect(cap.vertical).toBe('services');
    expect(bookingKindForBusinessType('phone repair shop')).toBe('appointment');
    expect(bookingKindForBusinessType('repair shop')).toBe('appointment');
    expect(classifyBusinessKind('phone repair shop')).toBe('booking');
    expect(classifyBusinessKind('repair shop')).toBe('booking');
  });

  it('coffee shop is a cafe (table), not a shipping store', () => {
    const kb = 'Coffee shop serving espresso, lattes and pastries. Dine in or takeaway.';
    const cap = resolveCapabilityProfile({ business_type: 'coffee shop' }, kb);
    expect(cap.vertical).toBe('restaurant');
    expect(cap.starters.join(' ')).not.toMatch(/shipping|returns|best sellers/i);
    expect(bookingKindForBusinessType('coffee shop')).toBe('table');
    expect(classifyBusinessKind('coffee shop')).toBe('booking');
    expect(detectBusinessType(docs(kb))).toBe('restaurant');
  });

  it('bakery and home & living have a booking-kind answer', () => {
    expect(bookingKindForBusinessType('bakery')).toBe('table');
    expect(classifyBusinessKind('bakery')).toBe('booking');
    expect(bookingKindForBusinessType('home & living')).toBe('none');
    expect(bookingKindForBusinessType('home goods store')).toBe('none');
  });
});

describe('vertical1753 leaks: clinic noun beats beauty/pet adjectives', () => {
  it('skincare clinic is a clinic, not a beauty store', () => {
    const kb = 'Skincare clinic offering facials and laser treatment. Book an appointment with our doctor.';
    const cap = resolveCapabilityProfile({ business_type: 'skincare clinic' }, kb);
    expect(cap.vertical).toBe('clinic');
    expect(cap.ordering).toBe(false);
    expect(cap.booking).toBe(true);
    expect(cap.starters.join(' ')).toMatch(/appointment/i);
    expect(cap.starters.join(' ')).not.toMatch(/shipping|shade/i);
    expect(classifyBusinessKind('skincare clinic')).toBe('booking');
    expect(detectBusinessType(docs(kb))).toBe('healthcare');
  });

  it('beauty clinic is a clinic, not a beauty store', () => {
    const cap = resolveCapabilityProfile({ business_type: 'beauty clinic' }, '');
    expect(cap.vertical).toBe('clinic');
    expect(cap.ordering).toBe(false);
  });

  it('pet clinic / vet clinic take appointments, not orders', () => {
    for (const type of ['pet clinic', 'vet clinic', 'dog clinic']) {
      const cap = resolveCapabilityProfile({ business_type: type }, '');
      expect(cap.booking, type).toBe(true);
      expect(cap.ordering, type).toBe(false);
      expect(cap.starters.join(' '), type).toMatch(/appointment/i);
      expect(cap.starters.join(' '), type).not.toMatch(/shipping|size help/i);
      expect(bookingKindForBusinessType(type), type).toBe('appointment');
      expect(classifyBusinessKind(type), type).toBe('booking');
    }
  });

  it('beauty store stays a store (clinic fix does not flip retail)', () => {
    const cap = resolveCapabilityProfile(
      { business_type: 'beauty products store' },
      'Serum, lipstick and skincare shades. Add to cart, free shipping.');
    expect(cap.vertical).toBe('beauty');
    expect(cap.ordering).toBe(true);
    expect(bookingKindForBusinessType('beauty products store')).toBe('none');
  });
});

describe('vertical1753 leaks: rental is not automatically real estate', () => {
  it('car rental gets service starters, never listings/viewing', () => {
    const kb = 'Car rental from $49 per day. Book your rental car online, airport pickup.';
    const cap = resolveCapabilityProfile({ business_type: 'car rental' }, kb);
    expect(cap.vertical).not.toBe('real-estate');
    expect(cap.starters.join(' ')).not.toMatch(/listings|viewing/i);
    expect(bookingKindForBusinessType('car rental')).toBe('appointment');
    expect(classifyBusinessKind('car rental')).toBe('booking');
    expect(detectBusinessType(docs(kb))).not.toBe('real_estate');
  });

  it('equipment rental is not real estate either', () => {
    const cap = resolveCapabilityProfile({ business_type: 'equipment rental' }, '');
    expect(cap.vertical).not.toBe('real-estate');
    expect(classifyBusinessKind('equipment rental')).toBe('booking');
  });

  it('property rental stays real estate', () => {
    const cap = resolveCapabilityProfile({ business_type: 'property rental' }, '');
    expect(cap.vertical).toBe('real-estate');
    expect(bookingKindForBusinessType('real estate')).toBe('viewing');
  });
});

describe('vertical1753 leaks: unclassified trades get their real kind', () => {
  const bookingTrades: Array<[string, string, string]> = [
    // type, expected vertical, expected booking kind
    ['yoga studio', 'services', 'appointment'],
    ['pilates studio', 'services', 'appointment'],
    ['dance studio', 'services', 'appointment'],
    ['tattoo studio', 'services', 'appointment'],
    ['mortgage broker', 'services', 'appointment'],
    ['insurance broker', 'services', 'appointment'],
    ['hotel', 'services', 'appointment'],
    ['badminton academy', 'education', 'counselling'],
    ['music lessons', 'education', 'counselling'],
    ['language tutor', 'education', 'counselling'],
    ['accounting firm', 'services', 'appointment'],
  ];
  for (const [type, vertical, kind] of bookingTrades) {
    it(`${type} -> ${vertical}/${kind}/booking dashboard`, () => {
      const cap = resolveCapabilityProfile({ business_type: type }, '');
      expect(cap.vertical).toBe(vertical);
      expect(cap.booking).toBe(true);
      expect(cap.starters.join(' ')).not.toMatch(/shipping|best sellers/i);
      expect(bookingKindForBusinessType(type)).toBe(kind);
      expect(classifyBusinessKind(type)).toBe('booking');
      expect(kindMayRecordOrders(classifyBusinessKind(type))).toBe(false);
    });
  }

  const stores = ['pharmacy', 'supermarket', 'bookstore', 'florist', 'grocery store', 'clothing brand'];
  for (const type of stores) {
    it(`${type} is an ordering store, no booking flow`, () => {
      const cap = resolveCapabilityProfile({ business_type: type }, '');
      expect(cap.ordering, type).toBe(true);
      expect(cap.booking, type).toBe(false);
      expect(bookingKindForBusinessType(type), type).toBe('none');
      expect(classifyBusinessKind(type), type).toBe('store');
      expect(detectBookingIntent('I want to book a demo', type), type).toBeNull();
    });
  }

  it('meal kit subscription is ordering, never SaaS trial/demo', () => {
    const kb = 'Meal kit subscription box. Weekly recipes and ingredients delivered. Pause or cancel anytime.';
    const cap = resolveCapabilityProfile({ business_type: 'meal kit subscription' }, kb);
    expect(cap.vertical).not.toBe('saas');
    expect(cap.trialDemo).toBe(false);
    expect(cap.ordering).toBe(true);
    expect(cap.starters.join(' ')).not.toMatch(/demo|trial/i);
  });

  it('hotel scan is hospitality, not restaurant menu starters', () => {
    const kb = 'Hotel with 40 rooms, restaurant and pool. Book a room, check-in from 2pm, breakfast included.';
    const scan = detectBusinessType(docs(kb));
    expect(scan).toBe('hospitality');
    const starters = buildStarterOptions(scan, docs(kb)).join(' ');
    expect(starters).toMatch(/room|availability|stay/i);
    expect(starters).not.toMatch(/menu|shipping/i);
  });
});

describe('vertical1753 traps: false-friend words never reclassify', () => {
  const traps: Array<[string, string, string]> = [
    // declared type, knowledge, expected vertical
    ['beauty', 'Cat-eye eyeliner, mascara and serum shades. Skincare and makeup, add to cart.', 'beauty'],
    ['restaurant', 'Our menu: hot dog, burger and pizza. Doggy bag for leftovers. Restaurant dining, chef specials.', 'restaurant'],
    ['home & living', 'Pet-friendly sofa, rug and cushion. Furniture, lamp and home decor, delivery and assembly.', 'home'],
    ['beauty', 'Beauty subscription box: serum, lipstick and skincare shades monthly. Free shipping.', 'beauty'],
    ['education', 'Book a demo class for our coding course. Tuition, admission and counselling.', 'education'],
    ['ecommerce', 'Catwalk fashion collection. Dresses and shirts, add to cart, free shipping, returns.', 'ecommerce'],
    ['ecommerce', 'Tiger balm pain relief ointment and chicken-flavoured snacks. Add to cart, free shipping.', 'ecommerce'],
    ['cafe', 'Cat cafe: coffee, brunch and cakes with resident cats. Dine in, opening hours.', 'restaurant'],
  ];
  for (const [type, kb, vertical] of traps) {
    it(`${type} stays ${vertical}: ${kb.slice(0, 40)}…`, () => {
      const cap = resolveCapabilityProfile({ business_type: type }, kb);
      expect(cap.vertical).toBe(vertical);
    });
  }

  it('scan traps hold too', () => {
    expect(detectBusinessType(docs(
      'Cat-eye eyeliner, mascara and serum shades. Skincare and makeup range.'))).toBe('beauty');
    expect(detectBusinessType(docs(
      'Our menu: hot dog, burger and pizza. Restaurant dining with our chef.'))).toBe('restaurant');
    expect(detectBusinessType(docs(
      'Beauty subscription box: serum, lipstick and skincare shades monthly.'))).toBe('beauty');
    expect(detectBusinessType(docs(
      'Book a demo class for our coding course. Tuition, admission and counselling.'))).toBe('education');
  });
});

describe('vertical1753 flow: booking noun remaps or blocks per type', () => {
  it('store blocks every booking noun with store options', () => {
    for (const msg of ['I want to book an appointment', 'book a demo please', 'reserve a table for two']) {
      expect(detectBookingIntent(msg, 'pet'), msg).toBeNull();
      expect(storeBookingBlockedReply(msg, 'pet'), msg).toMatch(/store/i);
    }
  });

  it('clinic remaps demo/table nouns to appointment; table ask is blocked honestly', () => {
    expect(detectBookingIntent('I want to book a demo', 'clinic')?.kind).toBe('appointment');
    expect(mismatchedBookingBlockedReply('reserve a table for two', 'clinic'))
      .toMatch(/appointment/i);
  });

  it('restaurant remaps appointment noun to table', () => {
    expect(detectBookingIntent('I want to book an appointment', 'restaurant')?.kind).toBe('table');
  });

  it('education demo class is counselling, never SaaS demo', () => {
    expect(detectBookingIntent('I want to book a demo class', 'education')?.kind)
      .toBe('counselling');
    expect(detectBookingIntent('demo class chahiye', 'education')?.kind).toBe('counselling');
  });

  it('saas table ask blocked with demo offer', () => {
    expect(mismatchedBookingBlockedReply('book a table for two', 'saas')).toMatch(/demo/i);
  });
});

describe('vertical1753 decline wording per type', () => {
  it('discount-code decline carries no store template outside stores', () => {
    for (const vertical of ['clinic', 'restaurant', 'education', 'services', 'saas', 'real-estate']) {
      const reply = deterministicDecline('Do you have a discount code?', '', 'en', vertical);
      expect(reply, vertical).toBeTruthy();
      expect(reply!, vertical).not.toMatch(/product page|this store|sale price/i);
    }
  });

  it('declineVertical: pet service is services, pet store stays pet', () => {
    const service = resolveCapabilityProfile({ business_type: 'pet grooming' }, '');
    expect(declineVertical(service)).toBe('services');
    const store = resolveCapabilityProfile({ business_type: 'pet store' },
      'Dog harness, cat food, add to cart, free shipping.');
    expect(declineVertical(store)).toBe('pet');
  });
});

describe('vertical1753 scan starters stay in vertical', () => {
  const scanRows: Array<[string, RegExp, RegExp]> = [
    ['pet', /size|shipping/i, /appointment|demo|menu/i],
    ['beauty', /shade|skin/i, /appointment|demo|menu/i],
    ['home', /dimensions|assembly/i, /appointment|demo|menu/i],
    ['education', /courses|counselling/i, /shipping|trial|demo|return/i],
    ['services', /appointment|services/i, /shipping|demo|menu/i],
    ['dental', /appointment/i, /shipping|demo|menu/i],
    ['restaurant', /menu|reservation/i, /shipping|demo|viewing/i],
    ['fitness', /membership|class/i, /shipping|menu|viewing/i],
    ['salon', /appointment|services/i, /shipping|demo|menu/i],
    ['real_estate', /listings|viewing/i, /shipping|demo|menu/i],
    ['ecommerce', /order|return|shipping/i, /appointment|demo|menu/i],
    ['saas', /demo|integrations/i, /shipping|menu|appointment/i],
    ['healthcare', /appointment/i, /shipping|demo|menu/i],
  ];
  for (const [type, match, ban] of scanRows) {
    it(`scan starters: ${type}`, () => {
      const starters = buildStarterOptions(type, docs('x')).join(' ');
      expect(starters).toMatch(match);
      expect(starters).not.toMatch(ban);
    });
  }
});

describe('vertical1753 widget-defaults + brand extractor surfaces', () => {
  const derived: Array<[string, string, RegExp]> = [
    // knowledge, expected derived type, starter ban
    ['Barber shop. Haircuts, beard trims and skin fades. Book an appointment.', 'services', /shipping|best-selling/i],
    ['Coffee shop serving espresso, lattes and pastries. Dine in or takeaway, brunch menu.', 'restaurant', /shipping|best-selling/i],
    ['Skincare clinic offering facials and laser treatment. Book an appointment with our doctor, medical treatment.', 'healthcare', /shipping|shade/i],
    ['Car rental from $49 per day. Book your rental car online, airport pickup, hire car rates.', 'services', /listings|showing/i],
    ['Mortgage broker. Home loan advice and pre-approval. Book a consultation.', 'services', /listings|showing/i],
    ['Yoga studio with daily classes. Membership, book a trial session, pilates and yoga.', 'services', /shipping|listings/i],
    ['Pharmacy. Prescriptions, vitamins and health products. Order online, delivery.', 'ecommerce', /appointment|menu/i],
    ['Hotel with 40 rooms and pool. Book a room, check-in from 2pm, accommodation and stay.', 'services', /menu|shipping/i],
  ];
  for (const [kb, type, ban] of derived) {
    it(`derive: ${kb.slice(0, 36)}… -> ${type}`, () => {
      const out = deriveWidgetDefaults([{ content: kb }]);
      expect(out.businessType).toBe(type);
      expect(out.starterOptions.join(' ')).not.toMatch(ban);
    });
  }

  it('brand extractor: shop-suffix trades and clinic noun win over store words', () => {
    const ex = new BrandExtractor();
    expect(ex.detectBusinessType('Barber shop. Haircuts and beard trims, book an appointment.'))
      .not.toBe('ecommerce');
    expect(ex.detectBusinessType('Coffee shop. Espresso, brunch and cakes, dine in.'))
      .toBe('restaurant');
    expect(ex.detectBusinessType('Skincare clinic. Facials, laser treatment, products and doctor appointments.'))
      .toBe('clinic');
    expect(ex.detectBusinessType('Hair salon and spa. Haircut, massage, book an appointment.'))
      .not.toBe('clinic');
    expect(ex.detectBusinessType('Car rental. Hire car per day, book online.'))
      .not.toBe('marketplace');
  });
});
