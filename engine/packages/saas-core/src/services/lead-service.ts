import { LeadRepository } from '../db/repositories';
import { Lead, LeadSource, BuyingIntentLevel } from '../types';
import { ContactDetails, determineQualificationStatus, mapScoreToBuyingIntent } from './lead-extraction';

export interface UpsertLeadInput {
  tenantId: string;
  sessionId: string;
  conversationId?: string;
  email?: string;
  phone?: string;
  name?: string;
  company?: string;
  leadScore: number;
  buyingIntent?: BuyingIntentLevel;
  source?: LeadSource;
  metadata?: Record<string, unknown>;
}

export interface LeadUpsertResult {
  lead: Lead;
  isNew: boolean;
  qualificationChanged: boolean;
}

export interface LeadServiceHooks {
  onLeadCaptured?: (lead: Lead, context: { sessionId: string; tenantId: string }) => void;
  onLeadQualified?: (lead: Lead, context: { sessionId: string; tenantId: string }) => void;
}

export class LeadService {
  private hooks: LeadServiceHooks;

  constructor(
    private leadRepo: LeadRepository,
    hooks?: LeadServiceHooks,
  ) {
    this.hooks = hooks || {};
  }

  setHooks(hooks: LeadServiceHooks): void {
    this.hooks = hooks;
  }

  upsertLead(rawInput: UpsertLeadInput): LeadUpsertResult | null {
    // Sanitize at the service boundary so every caller (chat,
    // WhatsApp, webhook, booking) shares it: LLM-extracted or
    // caller-supplied contact values that do not validate are
    // dropped, never stored/notified as a real lead contact.
    const email = typeof rawInput.email === 'string'
      && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawInput.email.trim())
      ? rawInput.email.trim().toLowerCase() : undefined;
    const phoneDigits = typeof rawInput.phone === 'string' ? rawInput.phone.replace(/\D/g, '') : '';
    const phone = typeof rawInput.phone === 'string'
      && /^[+\d][\d\s().-]*$/.test(rawInput.phone.trim())
      && phoneDigits.length >= 7 && phoneDigits.length <= 15
      ? rawInput.phone.trim() : undefined;
    const input: UpsertLeadInput = {
      ...rawInput,
      email,
      phone,
      name: typeof rawInput.name === 'string' && rawInput.name.trim()
        ? rawInput.name.trim().slice(0, 120) : undefined,
      company: typeof rawInput.company === 'string' && rawInput.company.trim()
        ? rawInput.company.trim().slice(0, 200) : undefined,
      leadScore: Number.isFinite(rawInput.leadScore)
        ? Math.min(100, Math.max(0, rawInput.leadScore)) : 0,
    };
    const hasContact = Boolean(input.email || input.phone || input.name || input.company);
    const highIntent = input.leadScore >= 60;
    if (!hasContact && !highIntent) return null;

    const status = determineQualificationStatus(input.leadScore, input.buyingIntent || mapScoreToBuyingIntent(input.leadScore));
    const intent = input.buyingIntent || mapScoreToBuyingIntent(input.leadScore);

    const result = this.leadRepo.upsertBySession({
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      conversationId: input.conversationId,
      email: input.email,
      phone: input.phone,
      name: input.name,
      company: input.company,
      qualificationStatus: status,
      leadScore: Math.round(input.leadScore),
      buyingIntent: intent,
      source: input.source || 'chat',
      metadata: input.metadata || {},
    });

    const context = { sessionId: input.sessionId, tenantId: input.tenantId };
    if (result.isNew && this.hooks.onLeadCaptured) {
      this.hooks.onLeadCaptured(result.lead, context);
    }
    if (result.qualificationChanged && result.lead.qualificationStatus === 'sales_qualified' && this.hooks.onLeadQualified) {
      this.hooks.onLeadQualified(result.lead, context);
    }

    return result;
  }

  captureFromMessage(input: UpsertLeadInput & { extracted?: ContactDetails | null }): LeadUpsertResult | null {
    const extracted = input.extracted || {};
    return this.upsertLead({
      ...input,
      email: input.email ?? extracted.email,
      phone: input.phone ?? extracted.phone,
      name: input.name ?? extracted.name,
      company: input.company ?? extracted.company,
    });
  }
}
