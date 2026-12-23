import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Input } from '../../../../components/ui/Input';
import { Textarea } from '../../../../components/ui/Textarea';
import { Select } from '../../../../components/ui/Select';
import { Button } from '../../../../components/ui/Button';
import { WIDGET_POSITIONS } from '../onboarding-context';
import { deriveBusinessIntelligenceSnapshot } from '../../../../utils/business-profile';
import { classifyBusinessType, onboardingSteerPhrase } from '../../../../lib/business-kind-core';

interface Props {
  industry?: string;
  data: {
    primaryColor: string;
    position: 'right' | 'left' | 'bottom-right' | 'bottom-left';
    welcomeMessage: string;
    placeholder: string;
    suggestedQuestions: string[];
    logo: string;
  };
  businessProfile: ReturnType<typeof deriveBusinessIntelligenceSnapshot>;
  onChange: (field: string, value: any) => void;
}

const COLOR_PRESETS = ['#6366f1', '#3b82f6', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6'];

export function Step5Customize({ industry, data, businessProfile, onChange }: Props) {
  const [questionInput, setQuestionInput] = useState('');

  const previewGreeting = useMemo(() => data.welcomeMessage?.trim() || businessProfile.welcomeMessage, [businessProfile, data.welcomeMessage]);
  const previewQuestions = useMemo(() => (data.suggestedQuestions?.length ? data.suggestedQuestions : businessProfile.suggestedQuestions), [businessProfile, data.suggestedQuestions]);

  const addQuestion = () => {
    const q = questionInput.trim();
    if (q && !data.suggestedQuestions.includes(q)) {
      onChange('suggestedQuestions', [...data.suggestedQuestions, q]);
      setQuestionInput('');
    }
  };

  const removeQuestion = (i: number) => {
    onChange('suggestedQuestions', data.suggestedQuestions.filter((_, idx) => idx !== i));
  };

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-3xl mx-auto py-4">
      <h2 className="text-2xl font-bold text-foreground mb-2">Make it yours</h2>
      <p className="text-sm text-muted-foreground mb-8">Pick a look and messaging that makes visitors feel confident, and steer them toward {onboardingSteerPhrase(classifyBusinessType(industry))}.</p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        <div className="space-y-5">
          <div>
            <span id="step5-primary-color-label" className="mb-1.5 block text-sm font-medium text-foreground">Primary Color</span>
            <div className="mb-2 flex flex-wrap gap-2" role="group" aria-labelledby="step5-primary-color-label">
              {COLOR_PRESETS.map(c => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Set primary color ${c}`}
                  aria-pressed={data.primaryColor === c}
                  onClick={() => onChange('primaryColor', c)}
                  className={`size-9 rounded-full border-2 transition-all ${data.primaryColor === c ? 'scale-110 border-foreground' : 'border-transparent'}`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
            <Input
              label="Primary color hex"
              placeholder="#6366f1"
              value={data.primaryColor}
              onChange={e => onChange('primaryColor', e.target.value)}
            />
          </div>

          <div>
            <Select
              label="Chat button position"
              options={WIDGET_POSITIONS.map(p => ({ value: p.value, label: p.label }))}
              value={data.position}
              onChange={e => onChange('position', e.target.value)}
            />
          </div>

          <div>
            <Textarea
              label="Welcome Message"
              rows={2}
              value={data.welcomeMessage}
              onChange={e => onChange('welcomeMessage', e.target.value)}
            />
            <p className="text-xs text-muted-foreground mt-1">This is the first message visitors see when they open the chat widget.</p>
          </div>

          <div>
            <Input
              label="Input Placeholder"
              value={data.placeholder}
              onChange={e => onChange('placeholder', e.target.value)}
            />
            <p className="text-xs text-muted-foreground mt-1">Preview only for now — this text is not saved to the live widget yet.</p>
          </div>

          <div>
            <span id="step5-suggested-label" className="mb-1.5 block text-sm font-medium text-foreground">Suggested Questions</span>
            <div className="mb-2 flex items-start gap-2">
              <div className="min-w-0 flex-1">
              <Input
                aria-label="New suggested question"
                placeholder="Type a suggested question"
                value={questionInput}
                onChange={e => setQuestionInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addQuestion(); }}
              />
              </div>
              <Button size="sm" onClick={addQuestion} disabled={!questionInput.trim()}>Add</Button>
            </div>
            {data.suggestedQuestions.length > 0 && (
              <div className="space-y-1">
                {data.suggestedQuestions.map((q, i) => (
                  <div key={i} className="flex items-center justify-between text-sm py-1 px-2 rounded bg-surface-2">
                    <span className="text-foreground truncate">{q}</span>
                    <button onClick={() => removeQuestion(i)} className="ml-2 inline-flex min-h-11 shrink-0 items-center rounded-full px-2 text-xs font-medium text-muted-foreground hover:text-error-500">Remove</button>
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground mt-1">These appear as quick-reply buttons when the widget opens.</p>
          </div>
        </div>

        <div>
          <p className="mb-3 text-sm font-medium text-foreground">Appearance preview</p>
          <div className="relative rounded-xl border border-hairline bg-surface-2 h-[400px] overflow-hidden">
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center">
                <svg className="w-12 h-12 mx-auto text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 17.25v1.007a3 3 0 01-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0115 18.257V17.25m6-12V15a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 15V5.25m18 0A2.25 2.25 0 0018.75 3H5.25A2.25 2.25 0 003 5.25m18 0V12a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 12V5.25" />
                </svg>
                <p className="text-xs text-muted-foreground mt-2">Website Preview</p>
              </div>
            </div>

            <div className={`absolute bottom-4 ${data.position === 'right' || data.position === 'bottom-right' ? 'right-4' : 'left-4'} transition-all`}>
              <div className="w-[240px] overflow-hidden rounded-2xl border border-hairline bg-surface shadow-lift">
                <div className="p-3 flex items-center gap-3" style={{ backgroundColor: data.primaryColor }}>
                  <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center text-white text-sm font-bold">A</div>
                  <div>
                    <p className="text-white text-sm font-semibold">AI Sales Agent</p>
                    <p className="text-white/70 text-xs">Online</p>
                  </div>
                </div>
                <div className="p-3 space-y-3 min-h-[120px]">
                  <div className="bg-surface-2 rounded-lg rounded-tl-none p-2.5 max-w-[80%]">
                    <p className="text-xs text-foreground">{previewGreeting}</p>
                  </div>
                  {previewQuestions.slice(0, 2).map((q, i) => (
                    <div key={i} className="border border-hairline rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground cursor-default">
                      {q}
                    </div>
                  ))}
                </div>
                <div className="p-3 border-t border-hairline">
                  <div className="flex gap-2">
                    <div className="flex-1 h-7 rounded-lg border border-hairline bg-surface-2" />
                    <button disabled title="Preview only — sending is disabled here" aria-label="Send (disabled in preview)" className="w-7 h-7 rounded-lg flex items-center justify-center text-white opacity-60 cursor-not-allowed" style={{ backgroundColor: data.primaryColor }}>
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" /></svg>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-2 text-center">Appearance mock only — it updates as you change settings, but it is not the live widget and cannot send messages. You can load the real widget in the next step.</p>
        </div>
      </div>
    </motion.div>
  );
}
