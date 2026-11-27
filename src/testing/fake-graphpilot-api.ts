import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedPurge {
  serviceId: string;
  keys: string[];
  soft: boolean;
  authorization?: string;
}

export interface FakeGraphPilotApi {
  /** Base URL to pass as `apiBaseUrl` (no trailing slash). */
  url: string;
  purges: RecordedPurge[];
  /** Answer every following request with this status (default 200). */
  respondWith(status: number): void;
  close(): Promise<void>;
}

/** Starts a local HTTP server that records `POST /purge` calls, for tests. */
export async function createFakeGraphPilotApi(): Promise<FakeGraphPilotApi> {
  const purges: RecordedPurge[] = [];
  let status = 200;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let body: { serviceId?: string; keys?: string[]; soft?: boolean } = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        // an unparsable body is recorded as empty
      }
      const keys = body.keys ?? [];
      purges.push({
        serviceId: body.serviceId ?? '',
        keys,
        soft: body.soft === true,
        authorization: req.headers.authorization,
      });
      res.setHeader('content-type', 'application/json');
      if (status >= 200 && status < 300) {
        res.statusCode = status;
        res.end(JSON.stringify({ success: true, purgedKeyCount: keys.length, purgedKeys: keys }));
      } else {
        res.statusCode = status;
        res.end(JSON.stringify({ success: false, error: `fake status ${status}` }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    purges,
    respondWith(s: number) {
      status = s;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
