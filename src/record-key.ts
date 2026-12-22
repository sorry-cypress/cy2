import http from 'http';
import { debugNet } from './debug';

const RECORD_KEY_HEADER = 'x-currents-key';

// Only these reach the orchestration service. `/preflight` goes to
// api.cypress.io, which must not receive the record key.
const orchestrationPath = /^\/(runs|instances)(\/|\?|$)/;
const createRunPath = /^\/runs\/?(\?|$)/;

/**
 * Cypress sends the record key only in the body of the create-run request.
 * Returns a listener for the interceptor's `start` event, which fires before a
 * request is forwarded. It reads the key from that body and adds it as a header
 * to the requests that follow.
 */
export function createRecordKeyListener() {
  let recordKey: string | null = null;

  return function onRequest(req: http.IncomingMessage) {
    const url = req.url ?? '';

    if (recordKey && orchestrationPath.test(url)) {
      req.headers[RECORD_KEY_HEADER] = recordKey;
    }

    if (req.method === 'POST' && createRunPath.test(url)) {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        recordKey = getRecordKey(Buffer.concat(chunks)) ?? recordKey;
      });
    }
  };
}

function getRecordKey(body: Buffer): string | null {
  try {
    const { recordKey } = JSON.parse(body.toString());
    if (typeof recordKey !== 'string' || !recordKey) {
      debugNet('No record key in the create run request');
      return null;
    }
    // Sorry Cypress accepts any value as a key. Forwarding a request with an
    // invalid header value throws and stops the proxy.
    http.validateHeaderValue(RECORD_KEY_HEADER, recordKey);
    return recordKey;
  } catch (error) {
    debugNet(
      'Cannot read the record key from the create run request: %s',
      (error as NodeJS.ErrnoException).code ?? (error as Error).name
    );
    return null;
  }
}
