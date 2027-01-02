import { useState } from 'react';
import { Modal } from '../../ui/Modal';
import { fetchWithAuth } from '../../../lib/api-client';
import { useToast } from '../../ui/Toast';
import { HelpCircle, Loader2, BookPlus } from 'lucide-react';
import type { UnansweredGap } from './types';

interface KbGapConvertModalProps {
  gap: UnansweredGap | null;
  onClose: () => void;
  onConverted: (documentId: string) => void;
}

export function KbGapConvertModal({ gap, onClose, onConverted }: KbGapConvertModalProps) {
  const { addToast } = useToast();
  const [question, setQuestion] = useState(gap?.question || '');
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Keep the editable question in sync when a different gap is opened.
  const [lastGapId, setLastGapId] = useState<string | null>(null);
  if (gap && gap.id !== lastGapId) {
    setLastGapId(gap.id);
    setQuestion(gap.question);
    setAnswer('');
  }

  const handleSubmit = async () => {
    if (!gap) return;
    const trimmedQuestion = question.trim();
    const trimmedAnswer = answer.trim();
    if (!trimmedQuestion) {
      addToast('Enter the visitor question', 'error');
      return;
    }
    if (!trimmedAnswer) {
      addToast('Write an answer to add to the knowledge base', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetchWithAuth(`/api/knowledge/unanswered/${gap.id}/convert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: trimmedQuestion, answer: trimmedAnswer }),
      });
      const data = await res.json();
      if (!res.ok) {
        addToast(data.error || 'Failed to add to knowledge base', 'error');
        return;
      }
      addToast('Added to knowledge base — question marked as answered', 'success');
      onConverted(data.documentId);
      onClose();
    } catch {
      addToast('Network error while saving the answer', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={gap !== null}
      onClose={onClose}
      title="Add to knowledge base"
      description="Save this visitor question with an answer as a new FAQ entry"
      size="lg"
    >
      <div className="space-y-5">
        <div>
          <label htmlFor="kb-gap-question" className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-foreground">
            <HelpCircle className="h-4 w-4 text-muted-foreground" />
            Visitor question
          </label>
          <input
            id="kb-gap-question"
            dir="auto"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="What was the visitor asking?"
            className="w-full min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div>
          <label htmlFor="kb-gap-answer" className="mb-1.5 block text-sm font-medium text-foreground">
            Answer
          </label>
          <textarea
            id="kb-gap-answer"
            dir="auto"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            rows={5}
            placeholder="Write the answer your sales agent should give…"
            className="w-full resize-none min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <p className="mt-1.5 text-xs text-muted-foreground">
            The question and answer are saved as a FAQ document and embedded into your knowledge base.
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 pt-1">
          <button
            onClick={onClose}
            disabled={submitting}
            className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground transition hover:bg-surface-2 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting}
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:brightness-105 disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <BookPlus className="h-4 w-4" />}
            {submitting ? 'Saving…' : 'Add to knowledge base'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
