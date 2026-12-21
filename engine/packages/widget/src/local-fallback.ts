// Local answers for turns that never need the server. Live
// 2026-12-21: typed "2+2" and "Right" both showed the unavailable
// bubble when the chat request failed, even though both have a
// helpful deterministic answer. Generic core, no tenant facts:
// arithmetic, greetings, acknowledgements and thanks are answered
// in the widget so a network/server failure never turns them into
// "could not get an answer". Anything else returns null and the
// caller shows the honest retry copy with a next step.
export function localFallbackAnswer(message: string): string | null {
  const text = (message || '').trim();
  if (!text) return null;

  const math = arithmeticAnswer(text);
  if (math) return math;

  if (/^(?:assalam(?:u| o)? alaikum|sala+a*m|aoa)[\s.!?]*$/i.test(text)) {
    return 'Wa alaikum assalam! Main yahan hoon — aap kya janna chahte hain?';
  }
  if (/^(?:hello|hi|hey|good (?:morning|afternoon|evening))(?:\s+(?:there|bhai|bro|ji))?[\s.!?]*$/i.test(text)) {
    return 'Hi! Great to meet you. What can I help you with today?';
  }
  if (/^(?:thanks?(?:\s+(?:you|u))?|thank\s?you|thnks|thnx|thanx|thx|ty|shukriya|shukria)[\s.!]*$/i.test(text)) {
    return /shukriya|shukria/i.test(text)
      ? 'Ji bilkul, bohat khushi hui madad karke — aur kuch janna hai to bata dein.'
      : "You're welcome — glad that helped. What else would you like to know?";
  }
  if (/^(?:right|exactly|correct|true|ok(?:ay)?|alright|sure|yes|yeah|yep|cool|great|nice|perfect|got it|understood|sounds good|acha|accha|theek hai|bilkul|sahi hai|samajh (?:aa )?(?:gaya|gayi)|hmm+|wow)[\s.!?]*$/i.test(text)) {
    return /acha|theek|bilkul|sahi|samajh/i.test(text)
      ? 'Ji bilkul — aur kuch janna hai to bata dein, main yahan hoon.'
      : 'Got it — what else would you like to know?';
  }
  return null;
}

function arithmeticAnswer(message: string): string | null {
  let expr = message.trim().toLowerCase()
    .replace(/^(?:what(?:'s| is)|calculate|compute|solve|kitna hota hai|kitne hote hain)\s+/i, '')
    .replace(/[=?]+\s*$/, '')
    .replace(/\b(?:kitna|kitne|hota hai|hote hain|banta hai)\b/g, ' ')
    .replace(/,/g, '')
    .trim();
  if (!expr || expr.length > 60) return null;
  if (/^\d{1,2}[-/](?:0?[1-9]|1[0-2])(?:[-/]\d{2,4})?$/.test(expr)) return null;
  expr = expr.replace(/[x×]/g, '*').replace(/÷/g, '/');
  if (!/^[0-9.+\-*/()\s]+$/.test(expr)) return null;
  if (!/[+\-*/]/.test(expr.replace(/^-/, ''))) return null;
  const tokens = expr.match(/\d+(?:\.\d+)?|[+\-*/()]/g);
  if (!tokens || tokens.join('') !== expr.replace(/\s/g, '')) return null;
  const toks: string[] = tokens;
  let pos = 0;
  const peek = () => toks[pos];
  function parseExpr(): number {
    let v = parseTerm();
    while (peek() === '+' || peek() === '-') { const op = toks[pos++]; const r = parseTerm(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  function parseTerm(): number {
    let v = parseFactor();
    while (peek() === '*' || peek() === '/') {
      const op = toks[pos++]; const r = parseFactor();
      if (op === '/' && r === 0) throw new Error('div0');
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function parseFactor(): number {
    const t = toks[pos++];
    if (t === '(') { const v = parseExpr(); if (toks[pos++] !== ')') throw new Error('paren'); return v; }
    if (t === '-') return -parseFactor();
    if (t === '+') return parseFactor();
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error('num');
    return n;
  }
  try {
    const value = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(value)) return null;
    const shown = Math.round(value * 1e10) / 1e10;
    const pretty = expr.replace(/\s+/g, '').replace(/([+\-*/])/g, ' $1 ').replace(/^\s*-\s*/, '-');
    return `${pretty} = ${shown}. Anything else I can help with?`;
  } catch {
    return "That one doesn't work out — you can't divide by zero. Anything else I can help with?";
  }
}
