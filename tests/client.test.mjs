import test from 'node:test';
import assert from 'node:assert/strict';
import { OnlyDNSClient, normalizeDomain, normalizeRecordName, normalizeRecordType, diffRecords } from '../dist/index.js';
import { APIError, AuthenticationError, NotFoundError, ValidationError } from '../dist/errors.js';

test('Normalization utilities enforce trailing dots for DNS record names and strip trailing dots for domains', () => {
  assert.equal(normalizeDomain('EXAMPLE.COM.'), 'example.com');
  assert.equal(normalizeDomain('  sub.example.com.  '), 'sub.example.com');

  // Case 1: Without domain (relative)
  assert.equal(normalizeRecordName('@', 'example.com'), 'example.com.');
  assert.equal(normalizeRecordName('', 'example.com'), 'example.com.');
  assert.equal(normalizeRecordName('testing', 'example.com'), 'testing.example.com.');
  assert.equal(normalizeRecordName('www', 'example.com'), 'www.example.com.');
  assert.equal(normalizeRecordName('api.v1', 'example.com'), 'api.v1.example.com.');

  // Case 2: With domain without trailing dot
  assert.equal(normalizeRecordName('testing.example.com', 'example.com'), 'testing.example.com.');
  assert.equal(normalizeRecordName('example.com', 'example.com'), 'example.com.');
  assert.equal(normalizeRecordName('www.example.com', 'example.com'), 'www.example.com.');

  // Case 3: Full canonical FQDN with trailing dot
  assert.equal(normalizeRecordName('testing.example.com.', 'example.com'), 'testing.example.com.');
  assert.equal(normalizeRecordName('example.com.', 'example.com'), 'example.com.');
  assert.equal(normalizeRecordName('www.example.com.', 'example.com'), 'www.example.com.');

  assert.equal(normalizeRecordType('a'), 'A');
  assert.equal(normalizeRecordType('cname'), 'CNAME');
});

test('OnlyDNSClient constructor throws without token', () => {
  const origEnv = process.env.ONLYDNS_API_TOKEN;
  delete process.env.ONLYDNS_API_TOKEN;

  assert.throws(() => new OnlyDNSClient(), AuthenticationError);

  if (origEnv !== undefined) process.env.ONLYDNS_API_TOKEN = origEnv;
});

test('listDomains parses response correctly', async () => {
  const mockFetch = async (url, opts) => {
    assert.match(url, /\/dns\?offset=0&limit=100/);
    assert.equal(opts.headers.Authorization, 'Bearer test_token');
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify(['example.com', 'example.net']),
    };
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const domains = await client.listDomains({ offset: 0, limit: 100 });
  assert.deepEqual(domains, ['example.com', 'example.net']);
});

test('addRecord helper merges existing values, normalizes names to FQDN with trailing dot, and updates TTL', async () => {
  let payload = null;

  const mockFetch = async (url, opts) => {
    if (opts.method === 'GET') {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { name: 'mail.example.com.', type: 'A', ttl: 300, records: ['192.0.2.10'] },
          ]),
      };
    }
    if (opts.method === 'PATCH') {
      payload = JSON.parse(opts.body);
      return {
        status: 204,
        ok: true,
        text: async () => '',
      };
    }
    throw new Error('Unexpected call: ' + opts.method);
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const updated = await client.addRecord('example.com', 'mail', 'A', '192.0.2.11', 600);

  assert.equal(updated.length, 1);
  assert.equal(updated[0].name, 'mail.example.com.');
  assert.deepEqual(updated[0].records, ['192.0.2.10', '192.0.2.11']);
  assert.equal(updated[0].ttl, 600);
  assert.deepEqual(payload, [{ action: 'modify', ...updated[0] }]);
});

test('patchRecords sends the changes with normalized names and maps errors', async () => {
  let request = null;
  let status = 204;
  const mockFetch = async (url, opts) => {
    request = { url, method: opts.method, body: JSON.parse(opts.body) };
    return {
      status,
      ok: status < 400,
      text: async () => '',
      json: async () => ({ title: 'Error processing request', description: ['Record already exists'] }),
    };
  };
  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const changes = [
    { action: 'create', name: 'api', type: 'a', ttl: 300, records: ['192.0.2.1'] },
    { action: 'modify', name: '@', type: 'A', ttl: 60 },
    { action: 'delete', name: 'old.example.com', type: 'CNAME' },
  ];

  await client.patchRecords('Example.com.', changes);
  assert.equal(request.method, 'PATCH');
  assert.match(request.url, /\/dns\/example\.com\/records$/);
  assert.deepEqual(request.body, [
    { action: 'create', name: 'api.example.com.', type: 'A', ttl: 300, records: ['192.0.2.1'] },
    { action: 'modify', name: 'example.com.', type: 'A', ttl: 60 },
    { action: 'delete', name: 'old.example.com.', type: 'CNAME' },
  ]);

  status = 409;
  await assert.rejects(client.patchRecords('example.com', changes), (e) => e instanceof APIError && e.statusCode === 409);
  status = 404;
  await assert.rejects(client.patchRecords('example.com', changes), NotFoundError);
});

test('removeRecord helper removes specified value with normalized FQDN', async () => {
  let payload = null;

  const mockFetch = async (url, opts) => {
    if (opts.method === 'GET') {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { name: 'api.example.com.', type: 'A', ttl: 300, records: ['1.1.1.1', '2.2.2.2'] },
            { name: 'web.example.com.', type: 'A', ttl: 300, records: ['3.3.3.3'] },
          ]),
      };
    }
    if (opts.method === 'PATCH') {
      payload = JSON.parse(opts.body);
      return {
        status: 204,
        ok: true,
        text: async () => '',
      };
    }
    throw new Error('Unexpected call');
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const updated = await client.removeRecord('example.com', 'api', 'A', '1.1.1.1');

  assert.equal(updated.length, 2);
  assert.equal(updated[0].name, 'api.example.com.');
  assert.deepEqual(updated[0].records, ['2.2.2.2']);
  assert.equal(updated[1].name, 'web.example.com.');
  assert.deepEqual(payload, [{ action: 'modify', name: 'api.example.com.', type: 'A', records: ['2.2.2.2'] }]);
});

test('add, update and remove helpers change only the record sets concerned', async () => {
  let payload;
  const mockFetch = async (url, opts) => {
    if (opts.method === 'PATCH') payload = JSON.parse(opts.body);
    else assert.equal(opts.method, 'GET');
    return {
      status: opts.method === 'PATCH' ? 204 : 200,
      ok: true,
      text: async () => JSON.stringify([
        { name: 'www.example.com.', type: 'A', ttl: 300, records: ['192.0.2.1'] },
        { name: 'www.example.com.', type: 'TXT', ttl: 300, records: ['"x"'] },
        { name: 'other.example.com.', type: 'A', ttl: 300, records: ['192.0.2.9'] },
      ]),
    };
  };
  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const sent = async (promise) => {
    payload = undefined;
    const records = await promise;
    return [payload, records.length];
  };

  assert.deepEqual(await sent(client.addRecord('example.com', 'new', 'A', '192.0.2.5')),
    [[{ action: 'create', name: 'new.example.com.', type: 'A', ttl: 300, records: ['192.0.2.5'] }], 4]);
  assert.deepEqual(await sent(client.updateRecord('example.com', 'www', 'A', '192.0.2.5')),
    [[{ action: 'modify', name: 'www.example.com.', type: 'A', records: ['192.0.2.5'] }], 3]);
  assert.deepEqual(await sent(client.updateRecord('example.com', 'new', 'A', '192.0.2.5', 60)),
    [[{ action: 'create', name: 'new.example.com.', type: 'A', ttl: 60, records: ['192.0.2.5'] }], 4]);
  assert.deepEqual(await sent(client.removeRecord('example.com', 'www')),
    [[{ action: 'delete', name: 'www.example.com.', type: 'A' }, { action: 'delete', name: 'www.example.com.', type: 'TXT' }], 1]);
  assert.deepEqual(await sent(client.removeRecord('example.com', 'www', 'A', '192.0.2.1')),
    [[{ action: 'delete', name: 'www.example.com.', type: 'A' }], 2]);
  // Nothing matches: no request
  assert.deepEqual(await sent(client.removeRecord('example.com', 'www', 'A', '192.0.2.77')), [undefined, 3]);
  assert.deepEqual(await sent(client.removeRecord('example.com', 'none')), [undefined, 3]);
});

test('findRecords filters by name, type, and value with substring matching', async () => {
  const mockFetch = async () => ({
    status: 200,
    ok: true,
    text: async () =>
      JSON.stringify([
        { name: 'api.example.com.', type: 'A', ttl: 300, records: ['192.0.2.1'] },
        { name: 'mail.example.com.', type: 'A', ttl: 300, records: ['192.0.2.25'] },
        { name: 'www.example.com.', type: 'CNAME', ttl: 600, records: ['example.com.'] },
      ]),
  });

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });

  const byName = await client.findRecords('example.com', 'api');
  assert.equal(byName.length, 1);
  assert.equal(byName[0].name, 'api.example.com.');

  const byNameSub = await client.findRecords('example.com', 'example.com');
  assert.equal(byNameSub.length, 3);

  const byType = await client.findRecords('example.com', undefined, 'A');
  assert.equal(byType.length, 2);

  const byValue = await client.findRecords('example.com', undefined, undefined, '192.0.2.25');
  assert.equal(byValue.length, 1);
  assert.equal(byValue[0].name, 'mail.example.com.');

  const byValueSub = await client.findRecords('example.com', undefined, undefined, 'example');
  assert.equal(byValueSub.length, 1);
  assert.equal(byValueSub[0].name, 'www.example.com.');
});

test('TSIG operations work as expected', async () => {
  let patchCalls = [];
  let deleteCalls = [];

  const mockFetch = async (url, opts) => {
    if (opts.method === 'POST' && url.endsWith('/dns/tsig')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            name: 'key-123',
            algorithm: 'hmac-sha256',
            key: 'secret==',
          }),
      };
    }
    if (opts.method === 'GET' && url.endsWith('/dns/example.com/tsig')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            'key-123': {
              allowAxfr: false,
              allowDnsUpdate: true,
              subdomains: ['_acme_challenge'],
            },
          }),
      };
    }
    if (opts.method === 'PATCH' && url.includes('/dns/example.com/tsig/')) {
      patchCalls.push({ url, body: JSON.parse(opts.body) });
      return {
        status: 204,
        ok: true,
        text: async () => '',
      };
    }
    if (opts.method === 'DELETE' && url.endsWith('/dns/example.com/tsig')) {
      deleteCalls.push(url);
      return {
        status: 204,
        ok: true,
        text: async () => '',
      };
    }
    throw new Error('Unexpected call: ' + opts.method + ' ' + url);
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const key = await client.createTsigKey({ algorithm: 'hmac-sha256' });
  assert.equal(key.name, 'key-123');
  assert.equal(key.algorithm, 'hmac-sha256');

  // Configure full-zone TSIG
  await client.updateDomainTsig('example.com', 'key-123', true, true);
  assert.equal(patchCalls.length, 1);
  assert.deepEqual(patchCalls[0].body, { allowAxfr: true, allowDnsUpdate: true });

  // Configure subdomain-restricted TSIG
  await client.updateDomainTsig('example.com', 'key-123', false, true, ['_acme_challenge', 'dynamic']);
  assert.equal(patchCalls.length, 2);
  assert.deepEqual(patchCalls[1].body, {
    allowAxfr: false,
    allowDnsUpdate: true,
    subdomains: ['_acme_challenge', 'dynamic'],
  });

  // Get domain TSIG
  const domainTsig = await client.getDomainTsig('example.com');
  assert.deepEqual(domainTsig['key-123'], {
    allowAxfr: false,
    allowDnsUpdate: true,
    subdomains: ['_acme_challenge'],
  });

  // Delete domain TSIG
  await client.deleteDomainTsig('example.com');
  assert.equal(deleteCalls.length, 1);
});

test('createDomain sends correct payload', async () => {
  let postPayload = null;
  const mockFetch = async (url, opts) => {
    assert.match(url, /\/dns$/);
    assert.equal(opts.method, 'POST');
    postPayload = JSON.parse(opts.body);
    return {
      status: 201,
      ok: true,
      text: async () => '',
    };
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  await client.createDomain('newexample.com');
  assert.deepEqual(postPayload, { domain: 'newexample.com' });
});

test('DNSSEC operations work as expected', async () => {
  const mockFetch = async (url, opts) => {
    if (opts.method === 'GET' && url.endsWith('/dnssec')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            enabled: true,
            nsec3param: '1 0 10 12345678',
            keys: [
              {
                keyTag: 2371,
                algorithm: 13,
                digestType: 2,
                digest: 'abc123def456',
              },
            ],
          }),
      };
    }
    if (opts.method === 'POST' && url.endsWith('/dnssec')) {
      return {
        status: 201,
        ok: true,
        text: async () => '',
      };
    }
    if (opts.method === 'DELETE' && url.endsWith('/dnssec')) {
      return {
        status: 204,
        ok: true,
        text: async () => '',
      };
    }
    throw new Error('Unexpected call: ' + opts.method + ' ' + url);
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const status = await client.getDnssecStatus('example.com');
  assert.equal(status.enabled, true);
  assert.equal(status.nsec3param, '1 0 10 12345678');
  assert.equal(status.keys?.length, 1);
  assert.equal(status.keys?.[0].keyTag, 2371);

  await client.enableDnssec('example.com');
  await client.disableDnssec('example.com');
});

test('Account and custom OIDC SSO operations work as expected', async () => {
  const requests = [];
  const mockFetch = async (url, opts) => {
    requests.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });

    if (opts.method === 'GET' && url.endsWith('/account')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            accountId: '018f1234-5678-7000-8000-000000000001',
            activeAt: '2024-01-01T00:00:00+00:00',
            companyName: 'Acme Corporation',
            firstName: 'Jane',
            lastName: 'Doe',
            address: {
              street1: '123 Innovation Way',
              city: 'Austin',
              state: 'TX',
              countryId: 'US',
              postalCode: '78701',
            },
            package: {
              id: '018f1234-5678-7000-8000-000000000002',
              description: 'Enterprise Tier',
              amount: 49.99,
              features: {
                domains: 50,
                records: 5000,
                queries: 1000000,
                dnssec: true,
                tsig: true,
                proxy: true,
                customSSO: true,
              },
            },
          }),
      };
    }

    if (opts.method === 'GET' && url.endsWith('/account/billing')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            accountId: '018f1234-5678-7000-8000-000000000001',
            currency: 'USD',
            amountDue: { value: '49.00', currency: 'USD' },
            pastDueAmount: { value: '0.00', currency: 'USD' },
            pastDue: false,
            suspended: false,
            suspendedForNonPayment: false,
            paymentRequired: true,
            payable: true,
          }),
      };
    }

    if (opts.method === 'GET' && url.endsWith('/account/metrics')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            accountId: '018f1234-5678-7000-8000-000000000001',
            package: { id: 'pro', description: 'Professional DNS' },
            usage: {
              domains: { current: 5, limit: 25 },
              records: { current: 42, limit: 500 },
              queries: { current: 1500, limit: 100000 },
              dnssec: { current: 2, enabled: true },
              tsigKeys: { current: 1, limit: 10 },
              changesLast24Hours: { current: 3, limit: 100 },
              apiRequestsPerMinute: { current: 8, limit: 60 },
              apiTokens: { current: 2, limit: 5 },
            },
          }),
      };
    }

    if (opts.method === 'GET' && url.endsWith('/account/oidc')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            configured: true,
            accountId: '018f1234-5678-7000-8000-000000000001',
            discoveryUrl: 'https://idp.example.com/.well-known/openid-configuration',
            clientId: 'client-123',
            clientSecretMasked: 'secr*****',
            enforceSso: false,
            breakGlassAdminsCount: 1,
            canEnforceSso: true,
            nonCompliantUsers: [],
          }),
      };
    }

    if (opts.method === 'POST' && url.endsWith('/account/oidc')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            configured: true,
            accountId: '018f1234-5678-7000-8000-000000000001',
            discoveryUrl: 'https://idp.example.com/.well-known/openid-configuration',
            clientId: 'client-123',
            clientSecretMasked: 'secr*****',
            enforceSso: true,
          }),
      };
    }

    if (opts.method === 'DELETE' && url.endsWith('/account/oidc')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            success: true,
            message: 'OIDC configuration removed successfully',
          }),
      };
    }

    if (opts.method === 'POST' && url.endsWith('/account/oidc/test')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            success: true,
            issuer: 'https://idp.example.com',
            authorizationEndpoint: 'https://idp.example.com/oauth2/v1/authorize',
            tokenEndpoint: 'https://idp.example.com/oauth2/v1/token',
            jwksUri: 'https://idp.example.com/oauth2/v1/keys',
            userinfoEndpoint: 'https://idp.example.com/oauth2/v1/userinfo',
          }),
      };
    }

    throw new Error('Unexpected call: ' + opts.method + ' ' + url);
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });

  // 1. getAccount
  const acc = await client.getAccount();
  assert.equal(acc.accountId, '018f1234-5678-7000-8000-000000000001');
  assert.equal(acc.companyName, 'Acme Corporation');
  assert.equal(acc.package?.features.customSSO, true);

  // 1b. getAccountBilling
  const bill = await client.getAccountBilling();
  assert.equal(bill.accountId, '018f1234-5678-7000-8000-000000000001');
  assert.equal(bill.amountDue.value, '49.00');
  assert.equal(bill.paymentRequired, true);

  // 1c. getAccountMetrics
  const met = await client.getAccountMetrics();
  assert.equal(met.accountId, '018f1234-5678-7000-8000-000000000001');
  assert.equal(met.package?.id, 'pro');
  assert.equal(met.usage.domains.current, 5);
  assert.equal(met.usage.records.current, 42);
  assert.equal(met.usage.dnssec.enabled, true);
  assert.equal(met.usage.tsigKeys.current, 1);

  // 2. getAccountOidc
  const oidc = await client.getAccountOidc();
  assert.equal(oidc.configured, true);
  assert.equal(oidc.clientId, 'client-123');

  // 3. saveAccountOidc
  const saved = await client.saveAccountOidc({
    discoveryUrl: 'https://idp.example.com/.well-known/openid-configuration',
    clientId: 'client-123',
    clientSecret: 'secret123',
    enforceSso: true,
  });
  assert.equal(saved.enforceSso, true);

  // 4. testAccountOidc
  const testRes = await client.testAccountOidc('https://idp.example.com/.well-known/openid-configuration');
  assert.equal(testRes.success, true);
  assert.equal(testRes.issuer, 'https://idp.example.com');

  // 5. deleteAccountOidc
  const delRes = await client.deleteAccountOidc();
  assert.equal(delRes.success, true);
});

test('Statistics endpoints route correctly, normalize domains, format query parameters, and deserialize responses', async () => {
  const calls = [];

  const mockFetch = async (url, opts) => {
    calls.push({ url, opts });

    if (url.includes('/stats/traffic')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            {
              time: '2026-12-03T14:00:00Z',
              queries: 61234,
              noerror: 57012,
              nxdomain: 3981,
              otherRcode: 241,
              responseBytes: 8712233,
            },
          ]),
      };
    }

    if (url.includes('/stats/qtypes')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { qtype: 1, queries: 40000 },
            { qtype: 28, queries: 20000 },
          ]),
      };
    }

    if (url.includes('/stats/rcodes')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { rcode: 0, queries: 57012 },
            { rcode: 3, queries: 3981 },
          ]),
      };
    }

    if (url.includes('/stats/subdomains/series')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { time: '2026-12-03T14:00:00Z', subdomain: 'www', queries: 25000 },
            { time: '2026-12-03T14:00:00Z', subdomain: '@', queries: 15000 },
          ]),
      };
    }

    if (url.includes('/stats/subdomains')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { subdomain: 'www', queries: 25000, nxdomain: 0 },
            { subdomain: '@', queries: 15000, nxdomain: 10 },
          ]),
      };
    }

    if (url.includes('/stats/nxdomain')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { name: 'rand123.example.com', queries: 500 },
          ]),
      };
    }

    if (url.includes('/stats/countries/series')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { time: '2026-12-03T14:00:00Z', country: 'US', queries: 30000 },
            { time: '2026-12-03T14:00:00Z', country: 'DE', queries: 10000 },
          ]),
      };
    }

    if (url.includes('/stats/countries')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            { country: 'US', queries: 30000, nxdomain: 1200 },
            { country: 'DE', queries: 10000, nxdomain: 300 },
          ]),
      };
    }

    if (url.endsWith('/dns/spikeStats')) {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify([
            {
              zone: 'attacked-domain.com',
              recentQueries: 150000,
              baselineQueries: 5000,
              ratio: 30.0,
            },
          ]),
      };
    }

    throw new Error('Unexpected call: ' + opts.method + ' ' + url);
  };

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });

  // 1. getStatsTraffic
  const traffic = await client.getStatsTraffic('EXAMPLE.COM.', {
    from: '2026-12-03T00:00:00Z',
    to: '2026-12-03T23:59:59Z',
    step: '1h',
    includeReferrals: false,
  });
  assert.equal(traffic.length, 1);
  assert.equal(traffic[0].queries, 61234);
  assert.equal(traffic[0].responseBytes, 8712233);
  assert.match(calls[0].url, /\/dns\/example\.com\/stats\/traffic\?from=2026-12-03T00%3A00%3A00Z&to=2026-12-03T23%3A59%3A59Z&step=1h&includeReferrals=false/);

  // 2. getStatsQtypes
  const qtypes = await client.getStatsQtypes('example.com', { includeReferrals: true });
  assert.equal(qtypes.length, 2);
  assert.equal(qtypes[0].qtype, 1);
  assert.equal(qtypes[0].queries, 40000);
  assert.match(calls[1].url, /\/dns\/example\.com\/stats\/qtypes\?includeReferrals=true/);

  // 3. getStatsRcodes
  const rcodes = await client.getStatsRcodes('example.com');
  assert.equal(rcodes.length, 2);
  assert.equal(rcodes[0].rcode, 0);
  assert.equal(rcodes[0].queries, 57012);
  assert.match(calls[2].url, /\/dns\/example\.com\/stats\/rcodes$/);

  // 4. getStatsSubdomains
  const subdomains = await client.getStatsSubdomains('example.com', { limit: 10 });
  assert.equal(subdomains.length, 2);
  assert.equal(subdomains[0].subdomain, 'www');
  assert.match(calls[3].url, /\/dns\/example\.com\/stats\/subdomains\?limit=10/);

  // 5. getStatsSubdomainSeries (with array)
  const subSeries = await client.getStatsSubdomainSeries('EXAMPLE.COM.', {
    subdomains: ['www', '@', 'shop'],
    step: '5m',
  });
  assert.equal(subSeries.length, 2);
  assert.equal(subSeries[0].subdomain, 'www');
  assert.match(calls[4].url, /\/dns\/example\.com\/stats\/subdomains\/series\?subdomains=www%2C%40%2Cshop&step=5m/);

  // 6. getStatsNxdomain
  const nxdomains = await client.getStatsNxdomain('example.com', { limit: 5 });
  assert.equal(nxdomains.length, 1);
  assert.equal(nxdomains[0].name, 'rand123.example.com');
  assert.match(calls[5].url, /\/dns\/example\.com\/stats\/nxdomain\?limit=5/);

  // 7. getStatsCountries
  const countries = await client.getStatsCountries('example.com', { limit: 20 });
  assert.equal(countries.length, 2);
  assert.equal(countries[0].country, 'US');
  assert.match(calls[6].url, /\/dns\/example\.com\/stats\/countries\?limit=20/);

  // 8. getStatsCountrySeries
  const countrySeries = await client.getStatsCountrySeries('example.com', { top: 3, step: '15m' });
  assert.equal(countrySeries.length, 2);
  assert.equal(countrySeries[0].country, 'US');
  assert.match(calls[7].url, /\/dns\/example\.com\/stats\/countries\/series\?step=15m&top=3/);

  // 9. getTrafficSpikes
  const spikes = await client.getTrafficSpikes();
  assert.equal(spikes.length, 1);
  assert.equal(spikes[0].zone, 'attacked-domain.com');
  assert.equal(spikes[0].ratio, 30.0);
  assert.match(calls[8].url, /\/dns\/spikeStats$/);
});

test('getTrafficSpikes returns empty array when no spikes found', async () => {
  const mockFetch = async () => ({
    status: 200,
    ok: true,
    text: async () => JSON.stringify([]),
  });

  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });
  const spikes = await client.getTrafficSpikes();
  assert.deepEqual(spikes, []);
});

test('Zone history endpoints route correctly, encode ids, and normalize records', async () => {
  const calls = [];
  const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  const mockFetch = async (url, opts) => {
    calls.push({ url, method: opts.method, body: opts.body, headers: opts.headers });
    if (url.includes('/restore')) return { status: 204, ok: true, text: async () => '' };
    if (url.includes('/records')) {
      return {
        status: 200,
        ok: true,
        text: async () => JSON.stringify([{ name: 'WWW.example.com.', type: 'a', ttl: 300, records: ['192.0.2.1'] }]),
      };
    }
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify([{ historyId: id, serial: 2026121001, createdAt: '2026-12-10T08:00:00.000Z' }]),
    };
  };
  const client = new OnlyDNSClient({ apiToken: 'test_token', fetch: mockFetch });

  const points = await client.listHistory('Example.COM.', { offset: 10, limit: 5 });
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /\/dns\/example\.com\/history\?offset=10&limit=5$/);
  assert.equal(points[0].serial, 2026121001);

  await client.listHistory('example.com');
  assert.match(calls[1].url, /\/dns\/example\.com\/history$/);

  const records = await client.getHistoryRecords('example.com', id);
  assert.match(calls[2].url, new RegExp(`/dns/example\\.com/history/${id}/records$`));
  assert.deepEqual(records, [{ name: 'www.example.com.', type: 'A', ttl: 300, records: ['192.0.2.1'] }]);

  await client.getHistoryRecords('example.com', 'a/b');
  assert.match(calls[3].url, /\/history\/a%2Fb\/records$/);

  const result = await client.restoreHistory('example.com.', id);
  assert.equal(result, undefined);
  assert.equal(calls[4].method, 'POST');
  assert.match(calls[4].url, new RegExp(`/dns/example\\.com/history/${id}/restore$`));
  assert.equal(calls[4].body, undefined);
  assert.equal(calls[4].headers['Content-Type'], undefined);
});

test('Zone history errors map to the SDK error classes', async () => {
  const respond = (status, title) => async () => ({
    status,
    ok: false,
    statusText: 'Error',
    json: async () => ({ title, description: [title] }),
  });
  const forbidden = new OnlyDNSClient({ apiToken: 't', fetch: respond(403, 'Zone history is not included in your package') });
  await assert.rejects(forbidden.listHistory('example.com'), (e) => e instanceof APIError && e.statusCode === 403);
  const missing = new OnlyDNSClient({ apiToken: 't', fetch: respond(404, 'History point not found') });
  await assert.rejects(missing.getHistoryRecords('example.com', 'x'), NotFoundError);
  const empty = new OnlyDNSClient({ apiToken: 't', fetch: respond(409, 'History point has no records') });
  await assert.rejects(empty.restoreHistory('example.com', 'x'), (e) => e instanceof APIError && e.statusCode === 409);
});

test('diffRecords finds added, removed and changed record sets', () => {
  const before = [
    { name: 'example.com.', type: 'MX', ttl: 3600, records: ['10 a.example.com.', '20 b.example.com.'] },
    { name: 'www.example.com.', type: 'A', ttl: 300, records: ['192.0.2.1'] },
    { name: 'old.example.com.', type: 'A', ttl: 300, records: ['192.0.2.9'] },
    { name: 'ttl.example.com.', type: 'TXT', ttl: 300, records: ['"x"'] },
  ];
  const after = [
    { name: 'EXAMPLE.COM', type: 'mx', ttl: 3600, records: ['20 b.example.com.', '10 a.example.com.'] },
    { name: 'www.example.com.', type: 'A', ttl: 300, records: ['192.0.2.2'] },
    { name: 'new.example.com.', type: 'AAAA', ttl: 300, records: ['2001:db8::1'] },
    { name: 'ttl.example.com.', type: 'TXT', ttl: 600, records: ['"x"'] },
  ];
  const diff = diffRecords(before, after);
  assert.deepEqual(diff.added.map((r) => r.name), ['new.example.com.']);
  assert.deepEqual(diff.removed.map((r) => r.name), ['old.example.com.']);
  assert.deepEqual(diff.changed.map((c) => c.after.name), ['ttl.example.com.', 'www.example.com.']);
  assert.deepEqual(diff.changed[1].before.records, ['192.0.2.1']);
  assert.deepEqual(diffRecords([], []), { added: [], removed: [], changed: [] });
});
