// Word-boundary stem match: "vest" must not hit "investment",
// shipping/ship, pricing/price and sizes/size must meet.
function stemWord(word) {
  let w = String(word || "").toLowerCase();
  if (w.length < 4) return w;
  if (w.endsWith("ies") && w.length > 4) w = w.slice(0, -3) + "y";
  else if (/sses$/.test(w)) w = w.slice(0, -2);
  else if (/(sh|ch|x)es$/.test(w) && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  const undouble = (base) => /(pp|tt|nn|mm|gg|bb|dd|rr)$/.test(base) ? base.slice(0, -1) : base;
  if (w.endsWith("ing") && w.length > 4) {
    const base = w.slice(0, -3);
    const un = undouble(base);
    w = un !== base ? un
      : (/[cgzv]$/.test(base) || (/s$/.test(base) && !/ss$/.test(base))
        || (base.length <= 3 && /[kv]$/.test(base))) ? base + "e" : base;
  } else if (w.endsWith("ed") && w.length > 3) {
    const base = w.slice(0, -2);
    const un = undouble(base);
    w = un !== base ? un : /[cgzvsd]$/.test(base) && !/ss$/.test(base) ? base + "e" : base;
  }
  return w;
}

function termInText(term, text) {
  const stem = stemWord(term);
  if (!stem) return false;
  return String(text || "").toLowerCase().split(/[^a-z0-9]+/)
    .some((token) => token && stemWord(token) === stem);
}

function createKnowledgeBase(clinic, services, faqs) {
  const serviceIndex = services.map(s => ({
    ...s,
    keywords: s.name.toLowerCase().split(/[&\s,]+/).filter(k => k.length > 2)
  }));

  const faqIndex = faqs.map(f => {
    const tokens = (f.question + " " + f.answer).toLowerCase().split(/\s+/).filter(t => t.length > 3);
    const wordSet = new Set(tokens);
    return { ...f, wordSet, tokens };
  });

  function findService(query) {
    const q = query.toLowerCase();
    const scores = serviceIndex.map(s => {
      let score = 0;
      for (const kw of s.keywords) {
        if (termInText(kw, q)) score += 10;
      }
      const nameWords = s.name.toLowerCase().split(/\s+/);
      for (const w of nameWords) {
        if (w.length > 2 && termInText(w, q)) score += 5;
      }
      const exact = s.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const qNorm = " " + q.replace(/[^a-z0-9]+/g, " ").trim() + " ";
      if (exact && qNorm.includes(" " + exact + " ")) score += 15;
      return { service: s, score };
    });
    scores.sort((a, b) => b.score - a.score || a.service.name.localeCompare(b.service.name));
    return scores[0] && scores[0].score > 0 ? scores[0].service : null;
  }

  function findFaq(query) {
    const q = query.toLowerCase();
    const qTokens = new Set(q.split(/\s+/).filter(t => t.length > 3));
    const scores = faqIndex.map(f => {
      let overlap = 0;
      for (const t of qTokens) {
        if (f.wordSet.has(t)) overlap++;
      }
      const questionOverlap = f.question.toLowerCase().split(/\s+/).filter(t => t.length > 3)
        .filter(t => termInText(t, q)).length;
      return { faq: f, overlap, questionOverlap };
    });
    scores.sort((a, b) => (b.overlap + b.questionOverlap * 3) - (a.overlap + a.questionOverlap * 3));
    const best = scores[0];
    if (best && (best.overlap + best.questionOverlap * 3) >= 6) return best.faq;
    return null;
  }

  function findInsurance(text) {
    const providers = [
      { name: "Delta Dental", keywords: ["delta dental", "delta"] },
      { name: "MetLife", keywords: ["metlife", "met life"] },
      { name: "Cigna", keywords: ["cigna"] },
      { name: "Aetna", keywords: ["aetna"] },
      { name: "Blue Cross Blue Shield", keywords: ["blue cross", "bcbs"] },
      { name: "United Healthcare", keywords: ["united healthcare", "united"] },
      { name: "Guardian", keywords: ["guardian"] },
      { name: "Humana", keywords: ["humana"] }
    ];
    const lower = text.toLowerCase();
    for (const p of providers) {
      for (const kw of p.keywords) {
        const kwNorm = kw.replace(/[^a-z0-9]+/g, " ").trim();
        const lowerNorm = " " + lower.replace(/[^a-z0-9]+/g, " ").trim() + " ";
        if (lowerNorm.includes(" " + kwNorm + " ")) return p.name;
      }
    }
    return null;
  }

  function getClinicInfo() {
    return clinic;
  }

  function getServiceList() {
    return services;
  }

  function getPricing(serviceName) {
    const s = findService(serviceName);
    return s || null;
  }

  function getHours() {
    return clinic.hours;
  }

  function getLocation() {
    return { address: clinic.address, phone: clinic.phone, email: clinic.email };
  }

  return { findService, findFaq, findInsurance, getClinicInfo, getServiceList, getPricing, getHours, getLocation };
}

module.exports = { createKnowledgeBase };
