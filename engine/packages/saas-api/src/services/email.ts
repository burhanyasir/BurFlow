export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailService {
  send(payload: EmailPayload): Promise<void>;
}

export class ConsoleEmailProvider implements EmailService {
  async send(payload: EmailPayload): Promise<void> {
    // Never log email bodies: auth emails carry live reset/verification
    // links. Metadata only, in every environment.
    console.log('=== Email Service (console provider, body not logged) ===');
    console.log(`To: ${payload.to}`);
    console.log(`Subject: ${payload.subject}`);
    console.log(`Body: ${payload.text.length} chars (redacted)`);
    console.log('=== End Email ===');
  }
}

let _instance: EmailService = new ConsoleEmailProvider();

export function setEmailProvider(provider: EmailService): void {
  _instance = provider;
}

export function getEmailService(): EmailService {
  return _instance;
}
