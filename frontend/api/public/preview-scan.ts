/**
 * POST /api/public/preview-scan — Vercel serverless proxy.
 *
 * The scan itself lives in the BurFlow API (engine/packages/saas-api
 * routes/public.ts) so there is exactly one scanner implementation. This
 * function forwards the request — including the Accept header — and pipes
 * the response back, so server-sent scan stage events reach the landing
 * page as they happen instead of a duplicate, weaker scan running here.
 */

interface ProxyRequest {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
}

interface ProxyResponse {
  status(code: number): ProxyResponse;
  setHeader(name: string, value: string): void;
  write(chunk: string): void;
  json(data: unknown): void;
  end(): void;
}

const API_ORIGIN = process.env.BURFLOW_API_ORIGIN || 'https://burflow.onrender.com';

export default async function handler(req: ProxyRequest, res: ProxyResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const accept = req.headers?.accept;
  const wantsStream = typeof accept === 'string' && accept.includes('text/event-stream');

  let upstream: Response;
  try {
    upstream = await fetch(`${API_ORIGIN}/api/public/preview-scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: wantsStream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify(req.body || {}),
    });
  } catch {
    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.write(`event: error\ndata: ${JSON.stringify({ code: 'scan_failed', message: 'The scan service could not be reached. Please try again in a moment.' })}\n\n`);
      return res.end();
    }
    return res.status(502).json({ error: 'Failed to scan website' });
  }

  const contentType = upstream.headers.get('content-type') || 'application/json';
  res.setHeader('Content-Type', contentType);
  if (contentType.includes('text/event-stream')) {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
  }
  res.status(upstream.status);

  if (!upstream.body) {
    res.write(await upstream.text());
    return res.end();
  }
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(decoder.decode(value, { stream: true }));
  }
  return res.end();
}
