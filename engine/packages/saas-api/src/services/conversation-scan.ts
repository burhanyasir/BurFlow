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
export function messagesByConversationChunked(
  messageRepo: MessageRepository, conversationIds: string[],
  perConversationLimit = 500,
): Map<string, Message[]> {
  const out = new Map<string, Message[]>();
  for (let i = 0; i < conversationIds.length; i += 500) {
    const chunk = conversationIds.slice(i, i + 500);
    for (const [id, messages] of messageRepo.listByConversations(chunk, perConversationLimit)) {
      out.set(id, messages);
    }
  }
  return out;
}
