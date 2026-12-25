export interface WhatsAppClientConfig {
  phoneNumberId?: string;
  token?: string;
  apiVersion?: string;
}

export interface WhatsAppSendResult {
  ok: boolean;
  status: number;
  error?: string;
}

const DEFAULT_API_VERSION = 'v18.0';

function envOrDefault(value: string | undefined, key: string, fallback: string): string {
  return (value || process.env[key] || fallback).trim();
}

export class WhatsAppNotConfiguredError extends Error {
  constructor(missing: string) {
    super(`WhatsApp ${missing} is not configured. Set WHATSAPP_${missing.toUpperCase()} or provide it to WhatsAppClient.`);
    this.name = 'WhatsAppNotConfiguredError';
  }
}

/**
 * Thin client for the Meta WhatsApp Business Cloud API.
 *
 * Sends outbound text messages to a WhatsApp phone number. Credentials are
 * resolved from WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TOKEN when not provided
 * explicitly (useful for tests and multi-instance deployments).
 */
export class WhatsAppClient {
  private readonly apiVersion: string;

  constructor(private config: WhatsAppClientConfig = {}) {
    this.apiVersion = config.apiVersion || DEFAULT_API_VERSION;
  }

  private resolvePhoneNumberId(): string {
    const id = envOrDefault(this.config.phoneNumberId, 'WHATSAPP_PHONE_NUMBER_ID', '');
    if (!id) throw new WhatsAppNotConfiguredError('PHONE_NUMBER_ID');
    return id;
  }

  private resolveToken(): string {
    const token = envOrDefault(this.config.token, 'WHATSAPP_TOKEN', '');
    if (!token) throw new WhatsAppNotConfiguredError('TOKEN');
    return token;
  }

  async sendWhatsAppMessage(toPhoneNumber: string, text: string): Promise<WhatsAppSendResult> {
    // Config resolution inside the result contract: callers check
    // result.ok, so a missing token/phone id must return ok:false,
    // not throw past them (the inbound route turned it into a 500 and
    // Meta retried, re-running the whole pipeline each time).
    let phoneNumberId: string;
    let token: string;
    try {
      phoneNumberId = this.resolvePhoneNumberId();
      token = this.resolveToken();
    } catch (err: any) {
      return { ok: false, status: 0, error: err?.message || String(err) };
    }
    if (!text || !text.trim()) {
      return { ok: false, status: 0, error: 'WhatsApp message text is empty' };
    }
    // Meta rejects text bodies over 4096 characters; a long agent
    // reply failed wholesale (and the inbound retry duplicated the
    // turn). Send sequential chunks, preferring newline/space breaks;
    // ok only when every chunk was accepted.
    const chunks = chunkWhatsAppText(text);
    let lastStatus = 0;
    for (let i = 0; i < chunks.length; i++) {
      const result = await this.sendChunk(phoneNumberId, token, toPhoneNumber, chunks[i]);
      lastStatus = result.status;
      if (!result.ok) {
        return {
          ok: false,
          status: result.status,
          error: chunks.length > 1
            ? `Chunk ${i + 1}/${chunks.length} failed (${i} already delivered): ${result.error}`
            : result.error,
        };
      }
    }
    return { ok: true, status: lastStatus };
  }

  private async sendChunk(
    phoneNumberId: string,
    token: string,
    toPhoneNumber: string,
    text: string,
  ): Promise<WhatsAppSendResult> {
    const url = `https://graph.facebook.com/${this.apiVersion}/${phoneNumberId}/messages`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: toPhoneNumber,
          type: 'text',
          text: { body: text },
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        // Cap the excerpt: it is logged by callers.
        return { ok: false, status: response.status, error: detail.slice(0, 500) || `Meta API responded with ${response.status}` };
      }
      return { ok: true, status: response.status };
    } catch (err: any) {
      return { ok: false, status: 0, error: err?.message || String(err) };
    }
  }
}

/** Meta's per-message text limit. */
export const WHATSAPP_TEXT_MAX = 4096;

export function chunkWhatsAppText(text: string, max = WHATSAPP_TEXT_MAX): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max);
    if (cut < max / 2) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
