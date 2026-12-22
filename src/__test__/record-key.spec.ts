import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter } from 'events';
import http from 'http';
import https from 'https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { AddressInfo } from 'net';
import { ca } from '../cert';
import { Proxy, startProxy } from '../proxy';
import { createRecordKeyListener } from '../record-key';

type ReceivedRequest = {
  method?: string;
  url?: string;
  key?: string | string[];
  body: string;
};

describe('Record key header', () => {
  let proxy: Proxy;
  let director: http.Server;
  let received: ReceivedRequest[];

  beforeEach(async () => {
    received = [];
    director = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          key: req.headers['x-currents-key'],
          body: Buffer.concat(chunks).toString(),
        });
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => director.listen(0, resolve));
    proxy = await startProxy({
      target: `http://127.0.0.1:${(director.address() as AddressInfo).port}`,
      upstreamProxy: null,
      envVariables: {},
    });
  });

  afterEach(async () => {
    await proxy.stop();
    await new Promise((resolve) => director.close(resolve));
  });

  // the way Cypress connects: HTTPS to api.cypress.io through our proxy
  const send = (method: string, path: string, body: string) =>
    new Promise<void>((resolve, reject) => {
      const req = https.request(
        {
          host: 'api.cypress.io',
          port: 443,
          method,
          path,
          ca,
          agent: new HttpsProxyAgent(`http://127.0.0.1:${proxy.port}`),
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        (res) => res.resume().on('end', resolve)
      );
      req.on('error', reject);
      req.end(body);
    });

  it('adds the key to every request after create run', async () => {
    await send('POST', '/runs', JSON.stringify({ recordKey: 'some-key' }));
    await send('POST', '/runs/run-id/instances', '{}');
    await send('POST', '/instances/id/tests', '{}');
    await send('POST', '/instances/id/results', '{}');
    await send('PUT', '/instances/id/stdout', '{}');

    expect(received.map(({ method, url, key }) => [method, url, key])).toEqual([
      ['POST', '/runs', undefined],
      ['POST', '/runs/run-id/instances', 'some-key'],
      ['POST', '/instances/id/tests', 'some-key'],
      ['POST', '/instances/id/results', 'some-key'],
      ['PUT', '/instances/id/stdout', 'some-key'],
    ]);
  });

  it('forwards a create run body of several chunks unchanged', async () => {
    const body = JSON.stringify({
      specs: Array.from({ length: 50000 }, (_, i) => `cypress/e2e/${i}.cy.js`),
      recordKey: 'some-key',
    });
    await send('POST', '/runs', body);
    await send('POST', '/runs/run-id/instances', '{}');

    expect(received[0].body === body).toBe(true);
    expect(received[1].key).toBe('some-key');
  });

  it.each([
    ['is not valid in a header', JSON.stringify({ recordKey: 'ключ' })],
    ['is missing', '{}'],
    ['is in a body that is not JSON', 'not json'],
  ])(
    'forwards requests without the header when the key %s',
    async (_, body) => {
      await send('POST', '/runs', body);
      await send('POST', '/runs/run-id/instances', '{}');

      expect(received.map(({ url, key }) => [url, key])).toEqual([
        ['/runs', undefined],
        ['/runs/run-id/instances', undefined],
      ]);
    }
  );
});

describe('Record key listener', () => {
  const request = (method: string, url: string) =>
    Object.assign(new EventEmitter(), {
      method,
      url,
      headers: {},
    }) as unknown as http.IncomingMessage;

  // tested without the proxy, which sends /preflight to api.cypress.io
  it.each(['/preflight', '/', '/exceptions', '/runs-other'])(
    'does not add the key to %s',
    (url) => {
      const onRequest = createRecordKeyListener();
      const createRun = request('POST', '/runs');
      onRequest(createRun);
      createRun.emit('data', Buffer.from('{"recordKey":"some-key"}'));
      createRun.emit('end');

      const claim = request('POST', '/runs/run-id/instances');
      onRequest(claim);
      expect(claim.headers).toEqual({ 'x-currents-key': 'some-key' });

      const other = request('POST', url);
      onRequest(other);
      expect(other.headers).toEqual({});
    }
  );
});
