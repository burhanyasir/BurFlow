import { Strategy, ConversationMood, OrchestratorState } from './types';
import {
  GREETING_PATTERNS,
  FAREWELL_PATTERNS,
  SMALL_TALK_PATTERNS,
  GRATITUDE_PATTERNS,
  RAPPORT_GREETING_EXTRA,
  FILLER_PATTERNS,
} from '@conversation-engine/conversation-orchestrator';

interface RapportResult {
  handled: boolean;
  strategy: Strategy;
  mood: ConversationMood;
  response: string;
}

const CONFUSION_PATTERNS = [
  /^(hmm|huh|wait|hold on)/i,
  /^what\??$/i,
  /i don'?t (understand|get|follow)/i,
  /(?:that|this) (doesn'?t|does not) make sense/i,
  /(?:can you|could you) (explain|clarify|elaborate)/i,
  /what do you mean/i,
  /(?:not|don'?t) (sure|clear|understand)/i,
  /(?:rephrase|repeat|again)/i,
  /sorry[,.].*(?:what|confus|understand)/i,
];

const FRUSTRATION_PATTERNS = [
  /\b(ridiculous|useless|terrible|horrible|awful)\b/i,
  /\b(this is|that is) (not|never|doesn'?t)\b/i,
  /\b(waste of time|fed up|sick of|tired of)\b/i,
  /\b(frustrat|annoying|infuriat|exasperat)\b/i,
  /\b(you'?re not|you are not|aren'?t) (helping|listening|understanding)\b/i,
  /\bjust (tell|give|show) me (what|the|a)\b.*?(?:already|now)/i,
];

const SKEPTICISM_PATTERNS = [
  /^really\??$/i,
  /^seriously\??$/i,
  /i doubt (it|that)/i,
  /(?:prove|show) it/i,
  /(?:is that|that'?s) (true|real|accurate)/i,
  /(?:too good|sounds like) to be true/i,
  /i'?ll believe it when/i,
  /\b(skeptic|suspicious|unconvinced)\b/i,
];

const HUMOR_PATTERNS = [
  /^(lol|lmao|rofl|😂|🤣)$/i,
  /\b(just kidding|jk|kidding|joking)\b/i,
  /\b(funny|hilarious|that'?s a good one)\b/i,
  /^(haha|hahaha|hehe)/i,
];

const BUSINESS_WORDS = new Set([
  'help', 'need', 'question', 'issue', 'problem', 'support', 'ticket',
  'pricing', 'cost', 'price', 'plan', 'buy', 'trial', 'sign up',
  'reduce', 'improve', 'automate', 'integrate', 'demo',
  'account', 'billing', 'error', 'bug', 'feature', 'subscription',
  'upgrade', 'cancel', 'refund', 'invoice', 'payment',
]);

function hasBusinessIntent(message: string): boolean {
  const words = message.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  let businessWordCount = 0;
  for (const w of words) {
    // Plurals count too: "compare your prices" carried zero business
    // words ('prices' !== 'price') and was swallowed as small talk.
    if (BUSINESS_WORDS.has(w) || BUSINESS_WORDS.has(w.replace(/s$/, ''))) businessWordCount++;
    if (businessWordCount >= 2) return true;
  }
  return false;
}

// A substantive question that merely CONTAINS a small-talk substring
// ("How are you better than your competitors? Name them and compare
// your prices with theirs." -> "That's great to hear!" live on both
// tenants) is not small talk. Comparison/identity/shipping/feature
// content always reaches the brain, however the message opens.
const SUBSTANTIVE_QUESTION = /\b(competitors?|competition|compare|comparison|better than|different from|why choose|prices?|pricing|costs?|ship|shipping|deliver\w*|features?|plans?|human or|ai or|robot|refund|returns?|warranty|discount|size|sizes|demo|walkthrough|book|booking|appointment|trial)\b|\bhow are you\s+(better|different)\b/i;

// Brain177 (live retest 11:38 PKT 2026-12-25): "haha nice, demo
// for my bakery?" got only the laughter ack. HUMOR_PATTERNS
// prefix-matches "haha" and hasBusinessIntent needs >=2 business
// words, so a single-intent compound ("demo" alone, "vest
// price") was swallowed here and the brain's demo capture never
// saw it. Laughter/filler carrying any substantive intent — or a
// closing signal, which the brain's closing ack owns — passes to
// the brain; pure laughter ("haha nice", "just kidding") stays
// an ack in this layer.
const HUMOR_SUBSTANTIVE = /\b(demo|walkthrough|guided tour|book|booking|appointment|reservation|trial|price|pricing|cost|plans?|shipping|delivery|order|buy|refund|returns?|exchange|features?|sign ?up|register|contact|need|want|chahiye|kitna|kitne|qeemat|batao|mil sakta|de sakte|available|stock|sizes?|discount|install|setup|account|billing|cancel|support)\b|\b(how much|how do|how can|what is|what does|what about|tell me)\b|\bthats (?:all|it)\b|\bthat'?s (?:all|it)\b|\baur kuch nahi\b|\bbas itna hi\b/i;

function matchesAny(message: string, patterns: RegExp[]): boolean {
  const lower = message.trim().toLowerCase();
  return patterns.some(p => p.test(lower));
}

function isPureGreeting(message: string): boolean {
  const lower = message.trim().toLowerCase();
  // "How are you better?" opens like a greeting but asks a real
  // comparison question — never a pure greeting.
  if (SUBSTANTIVE_QUESTION.test(message)) return false;
  if (GREETING_PATTERNS.test(lower) || RAPPORT_GREETING_EXTRA.test(lower)) {
    // A greeting carrying a real question ("hi, vest price?") must
    // reach the brain — only short, question-free greetings are pure.
    if (hasBusinessIntent(message)) return false;
    if (/\b(price|cost|shipping|delivery|size|order|buy|book|demo|trial|plan|product|vest|refund|return)\b/i.test(lower)) return false;
    // A greeting carrying a real question ("salam, BurFlow short
    // mein kya karta hai?" answered with a generic EN greeting
    // live, brain22) must reach the brain.
    if (/\b(kya|kia|what|how|kaise|kese|kyun|kyon|when|where|which|kitna|kitne|kitni|batao|bata dein)\b/i.test(lower)) return false;
    // Greeting + info ask ("salam, fountain ki info chahiye",
    // brain23) is substantive, never a pure greeting.
    if (/\b(info|information|details?|chahiye|chaiye|baray|baare|about)\b/i.test(lower)) return false;
    if (message.split(/\s+/).length > 8) return false;
    return true;
  }
  return false;
}

function detectMood(message: string): ConversationMood | null {
  if (matchesAny(message, FRUSTRATION_PATTERNS)) return 'frustrated';
  if (matchesAny(message, CONFUSION_PATTERNS)) return 'confused';
  if (matchesAny(message, SKEPTICISM_PATTERNS)) return 'skeptical';
  if (matchesAny(message, HUMOR_PATTERNS)) return 'humorous';
  if (GRATITUDE_PATTERNS.test(message.trim().toLowerCase())) return 'appreciative';
  if (/\b(angry|mad|furious|livid|pissed)\b/i.test(message)) return 'angry';
  if (/\b(maybe|perhaps|i guess|not sure if|possibly|might)\b/i.test(message)) return 'hesitant';
  if (GREETING_PATTERNS.test(message.trim().toLowerCase()) || SMALL_TALK_PATTERNS.test(message.trim().toLowerCase())) return 'positive';
  return null;
}

function getGreetingResponse(message: string): string {
  const lower = message.trim().toLowerCase();
  if (/^how (are you|are things|is it going)\b/i.test(lower)) {
    return "I'm doing well, thanks! What can I help you with today?";
  }
  if (GRATITUDE_PATTERNS.test(lower)) {
    return "You're welcome! Is there anything else I can help you with?";
  }
  if (FAREWELL_PATTERNS.test(lower)) {
    return "Take care! Feel free to reach out anytime.";
  }
  const timeOfDay = lower.match(/^good (morning|afternoon|evening|day)\b/i);
  if (timeOfDay) {
    // Echo the visitor's own time-of-day — the server clock is
    // not the visitor's ("Good morning!" at 18:57 PKT live).
    const part = timeOfDay[1].toLowerCase();
    return `Good ${part}! How can I help you today?`;
  }
  return "Hi! Great to meet you. What can I help you with today?";
}

function getSmallTalkResponse(message: string): string {
  const lower = message.toLowerCase();
  if (/(?:how'?s|how is) your (day|week)/i.test(lower)) {
    return "It's going well, thanks for asking! How can I help you today?";
  }
  if (/(?:nice|great|lovely)\s+(weather|day)/i.test(lower)) {
    return "It is a nice day! How can I assist you today?";
  }
  return "That's great to hear! What can I help you with?";
}

function getConfusionResponse(): string {
  return "Let me try to clarify. What part would you like me to explain differently?";
}

function getFrustrationResponse(): string {
  return "I understand your frustration. Let me try a different approach — what specific concern can I address?";
}

function getSkepticismResponse(): string {
  return "That's a fair question. Let me share some specifics that might help. What would you like to know more about?";
}

function getHumorResponse(): string {
  return "Glad I could bring a smile! What can I help you with?";
}

function getAngryResponse(): string {
  return "I hear how frustrated you are. Let me focus on what you need — tell me the issue and I will work on fixing it.";
}

function getHesitantResponse(): string {
  return "No pressure at all. Take your time — what questions can I answer to help you decide?";
}

export function processRapportRepair(message: string, state: OrchestratorState): RapportResult {
  const mood = detectMood(message);
  if (mood) state.mood = mood;

  if (FAREWELL_PATTERNS.test(message.trim().toLowerCase()) && !hasBusinessIntent(message)) {
    return {
      handled: true,
      strategy: 'close_conversation',
      mood: mood || 'neutral',
      response: "Take care! Feel free to reach out anytime.",
    };
  }

  if (matchesAny(message, FRUSTRATION_PATTERNS)) {
    return {
      handled: true,
      strategy: 'repair_confusion',
      mood: 'frustrated',
      response: getFrustrationResponse(),
    };
  }

  if (matchesAny(message, SKEPTICISM_PATTERNS)) {
    return {
      handled: true,
      strategy: 'trust_building',
      mood: 'skeptical',
      response: getSkepticismResponse(),
    };
  }

  // Pure greeting on ANY turn: passing later-turn greetings to the
  // brain sent them into retrieval/LLM, where a bare "hi"/"yo" could
  // dump catalogue chunks or time out into 'temporarily unavailable'
  // (live 2026-12-18) while chips answered instantly.
  if (isPureGreeting(message)) {
    return {
      handled: true,
      strategy: 'greeting',
      mood: 'positive',
      response: getGreetingResponse(message),
    };
  }


  if (matchesAny(message, CONFUSION_PATTERNS) && state.turnCount > 0) {
    return {
      handled: true,
      strategy: 'repair_confusion',
      mood: 'confused',
      response: getConfusionResponse(),
    };
  }

  // Ack class on EVERY turn, fresh session included (brain43
  // live: fresh "right" on WagBreeze got "Great to meet you" from
  // the filler branch below — brain20's ack list only covered
  // ok/alright/cool/great/nice, and the Roman Urdu acks were not
  // filler at all). Whole-message ack phrases only, combos
  // included ("theek hai, samajh gaya"); a substantive remainder
  // never matches. Affirmations (yeah/yes/sure) ack only as an
  // opener — mid-conversation they can confirm a booking/order
  // step in the brain, so they pass through there.
  const ACK_PHRASE = '(?:right|exactly|correct|true|ok(?:ay)?|alright|cool|great|nice|perfect|got it|understood|sounds good|acha|accha|theek (?:hai|ha|he)|bilkul|sahi hai|samajh (?:aa )?(?:gaya|gayi|gya|gyi))';
  const pureAck = new RegExp(`^${ACK_PHRASE}(?:[\\s,!.]+${ACK_PHRASE})*[\\s.!?]*$`, 'i')
    .test(message.trim());
  const freshAffirmation = state.turnCount === 0
    && /^(?:yeah|yep|yes|sure)[\s.!?]*$/i.test(message.trim());
  if (pureAck || freshAffirmation) {
    const romanUrdu = /\b(?:acha|accha|theek|bilkul|sahi hai|samajh)\b/i.test(message);
    return {
      handled: true,
      strategy: 'greeting',
      mood: 'positive',
      response: romanUrdu
        ? 'Ji bilkul — aur kuch janna hai to bata dein, main yahan hoon.'
        : 'Got it — what else would you like to know?',
    };
  }

  // Whole-message filler ("Well", "hmm", "ok"): no question to
  // answer, so never retrieval — "well" matched "pairs well" inside
  // catalogue copy and dumped product chunks (live WagBreeze).
  // Affirmations (yes/ok/sure) mid-conversation can confirm a
  // booking/order step in the brain, so those only short-circuit
  // as an opener; pure discourse markers short-circuit any turn.
  if (FILLER_PATTERNS.test(message.trim())) {
    // Ack words are acknowledgements on every turn, fresh
    // session included (brain20 live: "ok" opener on the
    // homepage got "Great to meet you" from here, pre-empting
    // the brain's ack — the widget greeting was already shown).
    // Greeting words still greet; yes/no/sure mid-conversation
    // can confirm a booking/order step in the brain.
    if (/^(?:ok(?:ay)?|alright|cool|great|nice)[\s.!?]*$/i.test(message.trim())) {
      return {
        handled: true,
        strategy: 'greeting',
        mood: 'positive',
        response: "Got it — what else would you like to know?",
      };
    }
    const affirmation = /^(?:yeah|yep|yes|nope|no|sure)[\s.!?]*$/i.test(message.trim());
    if (!affirmation || state.turnCount === 0) {
      return {
        handled: true,
        strategy: 'greeting',
        mood: 'positive',
        response: state.turnCount === 0
          ? "Hi! Great to meet you. What can I help you with today?"
          : "I'm here — what would you like to know? Ask me about a product, its price, or shipping and I'll get you the details.",
      };
    }
  }

  if (matchesAny(message, HUMOR_PATTERNS) && !hasBusinessIntent(message)
    && !HUMOR_SUBSTANTIVE.test(message)) {
    return {
      handled: true,
      strategy: 'greeting',
      mood: 'humorous',
      response: getHumorResponse(),
    };
  }

  if (/\b(angry|mad|furious|livid|pissed)\b/i.test(message)) {
    return {
      handled: true,
      strategy: 'repair_confusion',
      mood: 'angry',
      response: getAngryResponse(),
    };
  }

  if (/\b(maybe|perhaps|i guess|not sure if)\b/i.test(message) && state.turnCount > 1) {
    return {
      handled: true,
      strategy: 'clarify',
      mood: 'hesitant',
      response: getHesitantResponse(),
    };
  }

  if (SMALL_TALK_PATTERNS.test(message.trim().toLowerCase()) && !hasBusinessIntent(message)
    && !SUBSTANTIVE_QUESTION.test(message)
    && message.trim().split(/\s+/).length <= 8
    && state.turnCount === 0) {
    return {
      handled: true,
      strategy: 'greeting',
      mood: 'positive',
      response: getSmallTalkResponse(message),
    };
  }

  return { handled: false, strategy: 'answer', mood: mood || 'neutral', response: '' };
}
