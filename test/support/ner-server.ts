import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface NerRequest {
  method: string | undefined;
  path: string | undefined;
  authorization: string | undefined;
  body: { text: string; labels: string[]; threshold: number };
}

export interface NerHit {
  /** Code point offsets in the received text, as the real service reports them. */
  start: number;
  end: number;
  label: string;
  score: number;
}

export interface MockNer {
  url: string;
  requests: NerRequest[];
  close(): Promise<void>;
}

/**
 * A stand-in for the GLiNER sidecar (no model): `reply` decides the answer for each request. Synthetic
 * data only.
 */
export async function mockNer(
  reply: (request: NerRequest, response: ServerResponse) => NerHit[] | 'handled',
): Promise<MockNer> {
  const requests: NerRequest[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      if (req.url === '/v1/health') {
        res.setHeader('content-type', 'application/json').end('{"status":"ok"}');

        return;
      }
      const request: NerRequest = {
        method: req.method,
        path: req.url,
        authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(parts).toString('utf8')) as NerRequest['body'],
      };
      requests.push(request);
      const hits = reply(request, res);
      if (hits !== 'handled') {
        res.setHeader('content-type', 'application/json').end(JSON.stringify(hits));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${String(port)}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** Hits for every occurrence of each word in the text, as code point offsets. */
export function findWords(text: string, words: Record<string, string>, score = 0.9): NerHit[] {
  const hits: NerHit[] = [];
  for (const [word, label] of Object.entries(words)) {
    for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
      const start = Array.from(text.slice(0, at)).length;
      hits.push({ start, end: start + Array.from(word).length, label, score });
    }
  }

  return hits;
}
