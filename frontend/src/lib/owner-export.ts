import { fetchWithAuth } from './api-client';
import { exportResultMessage } from './owner-powers-core';

/**
 * Authenticated bulk export download. The export routes are
 * admin/owner-only and answer with an attachment plus X-Export-*
 * truncation headers, so this fetches with the dashboard token,
 * saves the blob, and returns the honest completion message
 * (a capped export never claims to be complete).
 */
export async function downloadDashboardExport(
  kind: 'leads' | 'conversations',
): Promise<string> {
  const path = kind === 'leads'
    ? '/api/leads/export?format=csv'
    : '/api/conversations/export';
  const filename = kind === 'leads' ? 'leads-export.csv' : 'conversations-export.json';
  // Bulk download: body legitimately streams in after headers, so
  // opt out of the one-shot read bound (lat0653).
  const res = await fetchWithAuth(path, undefined, { timeoutMs: null });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error || `Export failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return exportResultMessage(kind, {
    total: res.headers.get('x-export-total'),
    returned: res.headers.get('x-export-returned'),
    truncated: res.headers.get('x-export-truncated'),
    messagesTruncated: res.headers.get('x-export-messages-truncated'),
    messagesPerConversationLimit: res.headers.get('x-export-messages-per-conversation-limit'),
  });
}
