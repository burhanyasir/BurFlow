import { useState, useRef, useEffect } from 'react';
import { X, Minimize2, Maximize2, MessagesSquare, Send, FileText, ShieldCheck, Lock, Globe, Sparkles } from 'lucide-react';

interface WidgetMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  meta?: { cite?: string; conf?: number };
}

const WIDGET_INTRO: WidgetMessage[] = [
  { id: 'w1', role: 'assistant', text: 'Hi there. I\'m BurFlow, your AI website sales agent. I can help visitors discover the right offer and next step.' },
  { id: 'w2', role: 'user', text: 'Which plan fits my team?' },
  { id: 'w3', role: 'assistant', text: 'That depends on your traffic and qualification needs. Starter is a strong fit for getting started, while Pro and Advanced are better for higher-volume teams.', meta: { cite: 'Pricing Overview', conf: 96 } },
];

const WIDGET_REPLIES: Record<string, string> = {
  default: 'I can help with that. I can explain your offers, guide visitors toward the best plan, or hand off to a human when the conversation is ready.',
  shipping: 'I can help explain your delivery and fulfillment flow, then guide visitors toward the right offer or next step.',
  price: 'Plans start free. Starter is $29/month, Pro is $49/month, and Advanced is $99/month, with annual billing saving 20%.',
  human: 'No problem. I\'m handing this off to a sales teammate now with the context from this conversation.',
};

export function ChatWidgetDemo() {
  const [open, setOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [messages, setMessages] = useState<WidgetMessage[]>(WIDGET_INTRO);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, typing, open]);

  const handleSend = () => {
    const text = input.trim();
    if (!text || typing) return;
    const userMsg: WidgetMessage = { id: `u${Date.now()}`, role: 'user', text };
    setMessages((m) => [...m, userMsg]);
    setInput('');
    setTyping(true);
    const lower = text.toLowerCase();
    let key: keyof typeof WIDGET_REPLIES = 'default';
    if (lower.includes('ship') || lower.includes('deliver')) key = 'shipping';
    else if (lower.includes('price') || lower.includes('cost') || lower.includes('plan')) key = 'price';
    else if (lower.includes('human') || lower.includes('agent') || lower.includes('person')) key = 'human';
    setTimeout(() => {
      setMessages((m) => [...m, { id: `a${Date.now()}`, role: 'assistant', text: WIDGET_REPLIES[key], meta: key === 'default' ? undefined : { cite: 'Help Center', conf: 96 } }]);
      setTyping(false);
    }, 1400);
  };

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end sm:bottom-6 sm:right-6">
      <div
        className={`mb-3 flex origin-bottom-right flex-col overflow-hidden transition-all duration-300 ease-out ${
          open ? 'scale-100 opacity-100 translate-y-0 pointer-events-auto' : 'scale-90 opacity-0 translate-y-4 pointer-events-none'
        }`}
        style={{ width: 'clamp(340px, calc(100vw - 2rem), 400px)', height: minimized ? '64px' : 'clamp(520px, 70vh, 620px)', borderRadius: '24px' }}
      >
        <div className="glass-strong flex h-full flex-col overflow-hidden" style={{ boxShadow: 'var(--shadow-glass), var(--shadow-wine)' }}>
          <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="relative flex h-9 w-9 items-center justify-center rounded-xl wine-gradient" style={{ boxShadow: 'var(--shadow-wine)' }}>
                <div className="absolute inset-0.5 rounded-[11px] border border-white/15" />
                <Sparkles className="h-4 w-4 text-white" />
              </div>
              <div>
                <div className="text-sm font-medium">BurFlow</div>
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
                  AI sales agent · Website aware
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button onClick={() => setMinimized((m) => !m)} className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-white/[0.06] hover:text-foreground" aria-label={minimized ? 'Expand' : 'Minimize'}>
                {minimized ? <Maximize2 className="h-3.5 w-3.5" /> : <Minimize2 className="h-3.5 w-3.5" />}
              </button>
              <button onClick={() => setOpen(false)} className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-white/[0.06] hover:text-foreground" aria-label="Close">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          {!minimized && (
            <>
              <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto p-4">
                {messages.map((m) => (
                  <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    {m.role === 'assistant' && (
                      <div className="mr-2.5 mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg wine-gradient">
                        <Sparkles className="h-3.5 w-3.5 text-white" />
                      </div>
                    )}
                    <div className={`max-w-[82%] space-y-2 ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                      <div className={`rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed ${m.role === 'user' ? 'rounded-tr-sm bg-white/[0.06] text-foreground/90 hairline' : 'rounded-tl-sm glass text-foreground/90'}`}>
                        {m.text}
                      </div>
                      {m.meta && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="glass inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] text-muted-foreground">
                            <FileText className="h-3 w-3 text-gold" /> {m.meta.cite}
                          </span>
                          <span className="glass inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] text-muted-foreground">
                            <ShieldCheck className="h-3 w-3 text-emerald-400" /> {m.meta.conf}% confidence
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {typing && (
                  <div className="flex justify-start">
                    <div className="mr-2.5 mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg wine-gradient">
                      <Sparkles className="h-3.5 w-3.5 text-white" />
                    </div>
                    <div className="glass inline-flex items-center gap-1.5 rounded-2xl rounded-tl-sm px-3.5 py-2.5">
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: '0ms' }} />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: '120ms' }} />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: '240ms' }} />
                    </div>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between border-t border-hairline px-4 py-2.5 text-[10px] text-muted-foreground">
                <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" /> Encrypted</span>
                <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" /> 40+ languages</span>
              </div>
              <div className="border-t border-hairline p-3">
                <div className="flex items-center gap-2 rounded-full border border-hairline bg-white/[0.03] px-3 py-2 focus-within:ring-1 focus-within:ring-ring">
                  <input dir="auto" aria-label="Ask anything" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }} placeholder="Ask anything…" className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none" />
                  <button onClick={handleSend} disabled={!input.trim() || typing} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition disabled:opacity-40 disabled:hover:scale-100 hover:scale-105 wine-gradient" aria-label="Send">
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="mt-2 text-center text-[10px] text-muted-foreground/70">Powered by BurFlow · Guided by your website content</div>
              </div>
            </>
          )}
        </div>
      </div>
      <button onClick={() => setOpen((o) => !o)} className="group relative flex h-14 w-14 items-center justify-center rounded-full transition duration-300 hover:scale-105 active:scale-95 wine-gradient" style={{ boxShadow: 'var(--shadow-wine)' }} aria-label={open ? 'Close chat' : 'Open chat'}>
        <div className="absolute inset-0 rounded-full border border-white/15" />
        <div className="relative">{open ? <X className="h-5 w-5 text-white" /> : <MessagesSquare className="h-5 w-5 text-white" />}</div>
        {!open && <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-gold text-[9px] font-semibold text-obsidian">1</span>}
      </button>
    </div>
  );
}
