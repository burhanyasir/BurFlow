// Canonical pattern definitions — single source of truth
// All modules MUST import from here; no inline regex duplicates allowed.

// Elongated spellings (hiii, heyyy, helloo, yooo) and common variants
// (hiya, hallo, hola, salaam, assalamualaikum, wassup) are greetings
// too — live 2026-12-18 typed variants fell through to retrieval and
// dumped catalogue chunks or showed 'temporarily unavailable' while
// chip questions worked. Free-text must have chip parity.
export const GREETING_PATTERNS = /^(?:hi+|hello+|hey+|howdy|greetings|welcome|sala+a*m|assalamu?\s?alaikum|aoa|good morning|good afternoon|good evening|good day|yo+|sup|heya|hiya|hallo|hola|wassup|what'?s up|nice to meet you)\b/i;

// Whole-message discourse markers / fillers ("Well", "hmm", "ok").
// These carry no question: routing them to retrieval matched words
// inside catalogue copy ("pairs well") and dumped product chunks at
// the visitor (live WagBreeze 2026-12-18). Anchored to the whole
// message so "well, what is the price?" still answers the question.
// Brain169: laughter + connector acks ("lol", "haha nice",
// "okay then") are the same whole-message filler class — they
// canned-declined live-probe style on both tenant shapes.
export const FILLER_PATTERNS = /^(?:well|hmm+|um+|uh+|erm|so|right|ok(?:ay)?(?:\s+then)?|alright|yeah|yep|yes|nope|no|sure|cool|great|nice|wow|oh|ah|huh|lol+|lmao|ha(?:ha)+(?:\s+(?:nice|great|cool))?|he(?:he)+|test|testing|hello\?|anyone there|are you there)[\s.!?]*$/i;

// Extended greeting patterns used by rapport-repair's isPureGreeting
// to also classify "how are you" variants as greetings (for pass-through routing).
// These are excluded from canonical GREETING_PATTERNS because the planner
// needs them in SMALL_TALK_PATTERNS for correct intent classification.
export const RAPPORT_GREETING_EXTRA = /^(?:how are you|how's it going|what's up|how do you do)\b/i;

export const FAREWELL_PATTERNS = /\b(bye|goodbye|see you|talk (?:later|to you (?:later|soon|tomorrow))|catch you|take care|have a (?:good|nice)|cya|farewell|adios|(?:good)?night|g ?night|gn)\b/i;

export const SMALL_TALK_PATTERNS = /\b(?:how are you|how('?s| is) (?:it going|everything|things|life|work)|(?:how'?s|how is) your (?:day|week|morning|afternoon)|what('?s| is) (?:up|new|going on)|how do you do|(?:nice|great|lovely|beautiful)\s+(?:weather|day|afternoon)|(?:long time|been a while)|(?:hope you'?re|you doing) (?:well|okay|good)|(?:have a|had a) (?:great|good|nice|lovely) (?:day|weekend|evening)|tell me (?:new|up|going on))\b/i;

export const GRATITUDE_PATTERNS = /^(?:thanks|thank you|thankyou|ty|thx|thnx|thnks|thanx|shukriya|shukria|appreciate)\b|\b(?:that'?s|that is|that was) (?:helpful|great|awesome|perfect|excellent)\b|\b(?:great|awesome|fantastic) (?:answer|response|explanation)\b|\b(?:this is|that is) (?:exactly what|just what) (?:i|we) (?:needed|wanted|were looking)\b|\b(?:makes sense|got it|i see|understood|clear now)\b|\b(?:boht|bohat|bahut)\s+(?:help|madad)\s+(?:ho\s+)?(?:gayi|gai)\b|\bsamajh\s+(?:aa\s+)?(?:gaya|gayi)\b/i;

export const OBJECTION_PATTERNS = /\b(?:expensive|too (?:high|much|early|expensive)|overpriced|pricey|steep|why pay|hallucinat|make ?up|wrong answers|false info|guessing|security|privacy|train on data|used to train|public models|data leak|safe|competitor|alternative(?!\s*\/)|already (?:use|have)|happy with|current (?:tool|solution|provider|system)|another (?:tool|platform|solution)|(?:already use|happy with)\s+(?:current|our|my)?\s*(?:tool|solution|provider|system)|not interested|not for us|not ready|not now|hard to|difficult|don'?t (?:need|think|know)|not sure|worried|concerned about|waste|not worth|overkill|switching|migrating|moving.*(?:hard|difficult|complex)|implementation|setup|deploy.*(?:time|cost|effort))\b/i;
