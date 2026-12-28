import type {
  Conversation, ConversationRepository, Message, MessageRepository,
} from '@conversation-engine/saas-core';

/**
 * Paged bounded conversation scan for dashboard aggregates
 * (analytics / insights). These surfaces used to read only page 1
 * at 500 newest-first, so past 500 chats every count was silently
 * capped — and the insights trend's previous period vanished
 * entirely once 500 newer chats existed. Scan in 500-row pages to
 * a 5,000 bound (same bound autopilot uses for conversations,
 * which also carry messages); past it, `sampled`/`truncated` say
 * so instead of posing as exact.
 */
export const CONVERSATION_SCAN_BOUND = 5000;
const CONVERSATION_SCAN_PAGE = 500;

export interface ConversationScan {
  conversations: Conversation[];
  total: number;
  sampled: boolean;
  truncated: boolean;
}

export function scanTenantConversations(
  repo: ConversationRepository, tenantId: string,
): ConversationScan {
  const conversations: Conversation[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let page = 1; conversations.length < CONVERSATION_SCAN_BOUND; page += 1) {
    // security91: aggregate consumers never read lastMessage.
    const result = repo.listByTenant(
      tenantId, page, CONVERSATION_SCAN_PAGE, undefined, undefined,
      { includeLastMessage: false },
    );
    total = result.total;
    let added = 0;
    for (const conv of result.conversations) {
      if (seen.has(conv.id)) continue;
      seen.add(conv.id);
      conversations.push(conv);
      added += 1;
      if (conversations.length >= CONVERSATION_SCAN_BOUND) break;
    }
    // Short page = end of data; zero new rows = a repo that does
    // not page (structural fake) — never loop on it.
    if (result.conversations.length < CONVERSATION_SCAN_PAGE || added === 0) break;
    if (conversations.length >= total) break;
  }
  const truncated = total > conversations.length;
  return { conversations, total, sampled: truncated, truncated };
}

/**
 * Messages for a scanned conversation set. The repo batch method
 * slices its id list to 500, so chunk — otherwise conversations
 * past the first 500 would silently lose their messages.
 */
export interface MessageLoadCoverage {
  messages: Map<string, Message[]>;
  /** Scanned chats longer than the per-conversation window —
   *  their later messages count for nothing in the aggregates. */
  messageCappedConversations: number;
  perConversationMessageLimit: number;
}

/**
 * dash1232: same load, with cap honesty. Probes limit+1 per chat
 * and trims back, so aggregates see exactly the window they saw
 * before while `messageCappedConversations` proves how many
 * scanned chats were cut (exactly-at-limit is complete, not
 * capped). Payloads ship both fields so the dashboard note can
 * name the cut instead of posing as a full total.
 */
export function messagesByConversationChunkedWithCoverage(
  messageRepo: MessageRepository, conversationIds: string[],
  perConversationLimit = 500, tenantId?: string,
): MessageLoadCoverage {
  const out = new Map<string, Message[]>();
  let messageCappedConversations = 0;
  for (let i = 0; i < conversationIds.length; i += 500) {
    const chunk = conversationIds.slice(i, i + 500);
    // security95: tenant-scoped batch load — a planted
    // cross-tenant row inside this tenant's conversation must
    // not feed its analytics/insights (security92 pattern).
    for (const [id, messages] of messageRepo.listByConversations(chunk, perConversationLimit + 1, tenantId)) {
      if (messages.length > perConversationLimit) {
        messageCappedConversations += 1;
        out.set(id, messages.slice(0, perConversationLimit));
      } else {
        out.set(id, messages);
      }
    }
  }
  return {
    messages: out,
    messageCappedConversations,
    perConversationMessageLimit: perConversationLimit,
  };
}

export function messagesByConversationChunked(
  messageRepo: MessageRepository, conversationIds: string[],
  perConversationLimit = 500, tenantId?: string,
): Map<string, Message[]> {
  return messagesByConversationChunkedWithCoverage(
    messageRepo, conversationIds, perConversationLimit, tenantId,
  ).messages;
}
