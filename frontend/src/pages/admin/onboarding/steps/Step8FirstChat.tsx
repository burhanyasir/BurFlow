import { useMemo, useState, useRef, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Button } from '../../../../components/ui/Button';
import { Badge } from '../../../../components/ui/Badge';
import type { ChatMessage } from '../onboarding-context';
import type { BusinessIntelligenceSnapshot } from '../../../../utils/business-profile';
import { classifyBusinessType, firstChatFallbackSuggestions, personNoun } from '../../../../lib/business-kind-core';

interface Props {
  industry?: string;
  agentId: string;
  messages: ChatMessage[];
  businessProfile?: BusinessIntelligenceSnapshot;
  onSend: (message: string) => Promise<ChatMessage>;
}

export function Step8FirstChat({ industry, agentId, messages, businessProfile, onSend }: Props) {
  const kind = classifyBusinessType(industry);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(() => {
    if (businessProfile?.suggestedQuestions?.length) {
      return businessProfile.suggestedQuestions;
    }
    return firstChatFallbackSuggestions(kind);
  }, [businessProfile, kind]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = async (text?: string) => {
    const msg = (text || input).trim();
    if (!msg || sending) return;
    setInput('');
    setSending(true);
    setChatError(null);
    try {
      await onSend(msg);
    } catch (err: any) {
      setChatError(err?.message || 'Failed to send message. Please try again.');
    }
    setSending(false);
  };

  if (!agentId) {
    return (
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-xl mx-auto py-4">
        <h2 className="text-2xl font-bold text-foreground mb-2">Try it out</h2>
        <p className="text-sm text-muted-foreground mb-8">Complete the earlier steps first to enable the chat test.</p>
        <div className="bg-warning-300/20 border border-warning-500/30 rounded-2xl p-6 text-center">
          <p className="text-sm text-warning-600">Please set up your business and install the chat first, then return here to try it.</p>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-xl mx-auto py-4">
      <h2 className="text-2xl font-bold text-foreground mb-2">Try it: ask like a {personNoun(kind)}</h2>
      <p className="text-sm text-muted-foreground mb-6">Send a test message and see how the agent recommends what you offer, answers pricing questions, and helps visitors take the next step.</p>

      {messages.length === 0 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {suggestions.map(s => (
            <button
              key={s}
              onClick={() => handleSend(s)}
              disabled={sending}
              className="inline-flex min-h-11 items-center rounded-full border border-hairline px-3.5 py-1.5 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:bg-ember-soft hover:text-primary"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-hairline bg-surface shadow-soft">
        <div className="p-4 space-y-4 min-h-[340px] max-h-[420px] overflow-y-auto">
          {messages.length === 0 && (
            <div className="h-[300px] flex items-center justify-center">
              <div className="text-center">
                <svg className="w-10 h-10 mx-auto text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.625 9.75a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H8.25m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H12m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0h-.375m-13.5 3.01c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.184-4.183a1.14 1.14 0 01.778-.332 48.294 48.294 0 005.83-.498c1.585-.233 2.708-1.626 2.708-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" />
                </svg>
                <p dir="auto" className="text-sm text-muted-foreground mt-3">{businessProfile ? businessProfile.welcomeMessage : `Try asking about what you offer, pricing, or ${kind === 'saas' ? 'how to book a demo' : kind === 'booking' ? 'how to book an appointment' : kind === 'store' ? 'shipping and returns' : 'how to get started'}.`}</p>
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`flex items-start gap-3 ${m.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${m.role === 'user' ? 'bg-ember-soft text-primary' : 'bg-surface-2 text-muted-foreground'}`}>
                {m.role === 'user' ? 'You' : 'AI'}
              </div>
              <div className={`max-w-[80%] ${m.role === 'user' ? 'bg-primary text-white rounded-2xl rounded-se-sm px-4 py-2.5' : 'rounded-2xl rounded-ss-sm bg-surface-2 border border-hairline p-3'}`}>
                {m.role === 'assistant' && (
                  <div className="flex items-center gap-2 mb-1">
                    <Badge size="sm" variant="primary">Live</Badge>
                  </div>
                )}
                <p dir="auto" className="text-sm">{m.content}</p>
              </div>
            </div>
          ))}
          {sending && (
            <div className="flex items-start gap-3">
              <div className="w-7 h-7 rounded-full bg-surface-2 flex items-center justify-center text-xs text-muted-foreground">AI</div>
              <div className="bg-surface-2 rounded-2xl rounded-ss-sm border border-hairline p-3">
                <div className="flex gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: '0ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: '150ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/50 animate-bounce" style={{ animationDelay: '300ms' }} />
                </div>
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="p-3 border-t border-hairline">
          {chatError && (
            <div className="mb-2 p-2 rounded-2xl bg-error-300/20 border border-error-500/30 text-xs text-error-500">
              {chatError}
            </div>
          )}
          <div className="flex gap-2">
            <label htmlFor="step8-test-message" className="sr-only">Test message for your AI sales agent</label>
            <input
              id="step8-test-message"
              dir="auto"
              className="min-h-11 min-w-0 flex-1 rounded-full border border-hairline bg-surface px-4 py-2.5 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              placeholder="Type a message…"
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
              disabled={sending}
            />
            <Button size="sm" onClick={() => handleSend()} disabled={!input.trim() || sending}>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" /></svg>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground mt-2 text-center">Answers come from your live agent using your business info.</p>
        </div>
      </div>
    </motion.div>
  );
}
