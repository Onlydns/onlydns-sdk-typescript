# OnlyDNS TypeScript / JavaScript SDK

Official TypeScript & JavaScript SDK for [OnlyDNS](https://www.onlydns.com) to programmatically manage authoritative Anycast DNS zones, records, 1-click DNSSEC, and RFC 2136 TSIG keys. Learn more in the [OnlyDNS Technical How-To Guides](https://www.onlydns.com/howto/).

```bash
npm install @onlydns/sdk
```

**Authentication Environment Variable:** `ONLYDNS_API_TOKEN`.

## Features

- **Universal Runtime Support**: Built on standard `fetch` — works in Node.js 18+, Bun, Deno, and Edge environments.
- **First-Class TypeScript Support**: Full type definitions for all DNS records, TSIG keys, and API operations.
- **High-Level Atomic Helpers**: Convenient methods (`addRecord`, `removeRecord`, `updateRecord`, `findRecords`) that eliminate repetitive read-modify-write boilerplate.
- **Zero Heavy Runtime Dependencies**: Minimal footprint and instant installation.
- **AI Agent & MCP Ready**: Designed for direct use in tool definitions and agent function calls.

## Installation

```bash
npm install @onlydns/sdk
```

Or using Yarn / pnpm / Bun:

```bash
pnpm add @onlydns/sdk
bun add @onlydns/sdk
```

## Quick Start

```typescript
import { OnlyDNSClient } from '@onlydns/sdk';

// Initialize client (falls back to process.env.ONLYDNS_API_TOKEN)
const client = new OnlyDNSClient({
  apiToken: 'your_api_token_here',
});

// 1. List Domains
const domains = await client.listDomains();
console.log('Domains:', domains);

// 2. Fetch DNS Records
const records = await client.getRecords('example.com');
console.log('Records:', records);

// 3. High-Level Helper: Add an A record
await client.addRecord('example.com', 'api', 'A', ['192.0.2.1'], 300);

// 4. High-Level Helper: Update / Upsert CNAME record
await client.updateRecord('example.com', 'www', 'CNAME', ['example.com'], 600);

// 5. High-Level Helper: Remove a specific record value
await client.removeRecord('example.com', 'api', 'A', '192.0.2.1');
```

## Changing Individual Records

`patchRecords()` creates, modifies and deletes record sets in one request. All changes are
applied, or none. Record sets you don't name are left alone. The add, update
and remove helpers above use the same request for the record sets they change.

```typescript
await client.patchRecords('example.com', [
  { action: 'create', name: 'api', type: 'A', ttl: 300, records: ['192.0.2.1'] },
  { action: 'modify', name: 'www', type: 'A', ttl: 60 },
  { action: 'delete', name: 'old', type: 'CNAME' },
]);
```

- **create** needs a TTL and records; the record set must not exist yet.
- **modify** takes a TTL, records or both; what you leave out keeps its value.
  Records replace *all* values of the record set.
- **delete** removes the whole record set and takes no TTL or records. To remove
  one value, use modify with the values to keep.
- Deletes are applied first, so a `CNAME` can be replaced by an `A` record in
  one call. Each name and type can be used once per call.

| Status | Error | Meaning |
|---|---|---|
| 400 | `ValidationError` | Invalid change, for example a name outside the zone, or the record contents were refused |
| 403 | `APIError` | The token lacks the `records:write` scope, the account is suspended, or the package's record limit would be exceeded |
| 404 | `NotFoundError` | Domain not found, or a record set to modify or delete does not exist |
| 409 | `APIError` | A record set to create already exists, or conflicts with an `A`, `URL` or `PROXY` record of the same name |

## TSIG Key Management

```typescript
// List TSIG keys
const tsigKeys = await client.getTsigKeys();

// Create new TSIG key
const newKey = await client.createTsigKey({ algorithm: 'hmac-sha256' });
console.log('Created TSIG key:', newKey.name);

// Update Domain TSIG permissions (full zone access)
await client.updateDomainTsig('example.com', newKey.name, true, true);

// Or restrict dynamic DNS updates to specific subdomains (e.g. ACME challenge)
await client.updateDomainTsig('example.com', newKey.name, false, true, ['_acme_challenge']);

// Fetch domain TSIG permissions
const domainTsig = await client.getDomainTsig('example.com');
console.log('Domain TSIG Permissions:', domainTsig);

// Delete all TSIG keys on a domain
await client.deleteDomainTsig('example.com');
```

## DNSSEC & Domain Creation

```typescript
// Create a new domain
await client.createDomain('my-new-domain.com');

// Get DNSSEC status & DS keys
const dnssec = await client.getDnssecStatus('my-new-domain.com');
console.log('DNSSEC Enabled:', dnssec.enabled);
for (const key of dnssec.keys || []) {
  console.log(`KeyTag: ${key.keyTag}, Digest: ${key.digest}`);
}

// Enable DNSSEC
await client.enableDnssec('my-new-domain.com');

// Disable DNSSEC
await client.disableDnssec('my-new-domain.com');
```

## DNS Statistics & Traffic Spikes

```typescript
// 1. Fetch traffic time series by response code bucket
const traffic = await client.getStatsTraffic('example.com', {
  from: '2026-12-03T00:00:00Z',
  to: '2026-12-03T23:59:59Z',
  step: '1h',
  includeReferrals: false,
});
console.log('Traffic Points:', traffic);

// 2. Query distribution by record type and response code
const qtypes = await client.getStatsQtypes('example.com');
const rcodes = await client.getStatsRcodes('example.com');

// 3. Top queried subdomains and subdomain time series
const topSubdomains = await client.getStatsSubdomains('example.com', { limit: 10 });
const subdomainSeries = await client.getStatsSubdomainSeries('example.com', {
  subdomains: ['www', '@', 'api'],
  step: '5m',
});

// 4. Investigate NXDOMAIN floods
const nxdomains = await client.getStatsNxdomain('example.com', { limit: 20 });

// 5. Geographical query distribution and top country series
const countries = await client.getStatsCountries('example.com', { limit: 10 });
const countrySeries = await client.getStatsCountrySeries('example.com', { top: 5, step: '1h' });

// 6. Monitor account-wide traffic spikes (>= 3x 7-day median baseline)
const spikes = await client.getTrafficSpikes();
for (const spike of spikes) {
  console.log(`Alert: Zone ${spike.zone} spike ratio: ${spike.ratio}x (recent: ${spike.recentQueries}, baseline: ${spike.baselineQueries})`);
}
```

## Zone History

A version of a zone is saved each time its SOA serial changes. You can list
the versions, read the records of one, compare it with the current records
and restore it.

```typescript
import { OnlyDNSClient, diffRecords } from '@onlydns/sdk';

// 1. Versions, newest first (offset/limit; default limit 200, maximum 1000)
const versions = await client.listHistory('example.com', { limit: 20 });
// [{ historyId: '0193a1b2-...', serial: 2026121001, createdAt: '2026-12-10T08:00:00.000Z' }, ...]

// 2. Records of one version, in the same form as getRecords()
const old = await client.getHistoryRecords('example.com', versions[1].historyId);

// 3. What changed since that version (restoring it undoes these changes)
const current = await client.getRecords('example.com');
const diff = diffRecords(old, current);
// diff.added: added since (a restore deletes them)
// diff.removed: deleted since (a restore adds them back)
// diff.changed: [{ before (in the version), after (now) }]

// 4. Restore it (needs the records:write scope). The restore is saved as a
//    new version, so it can be undone the same way.
await client.restoreHistory('example.com', versions[1].historyId);
```

`diffRecords(before, after)` matches record sets by name (case and trailing
dot ignored) and type; a set is changed when its TTL or its values differ
(value order ignored).

How many versions and how many days are kept depends on the billing package
(`features.zoneHistoryChanges` and `features.zoneHistoryRetentionDays`;
`-1` means unlimited). A restore is never blocked by the daily change limit,
so a broken zone can always be put back.

Errors, raised as `APIError` with `statusCode`:

| Status | Meaning |
|---|---|
| 403 | Zone history is not in the package, the version is outside the package limits, the token lacks the scope, or the account is suspended |
| 404 | Domain or version not found (`NotFoundError`) |
| 409 | The version has no records, so it cannot be restored |

## AI Agent / Tool Calling Integration

```typescript
// Example Vercel AI SDK / Model Context Protocol (MCP) tool definition
import { z } from 'zod';
import { OnlyDNSClient } from '@onlydns/sdk';

const onlydns = new OnlyDNSClient();

export const setDnsRecordTool = {
  description: 'Create or update a DNS record for a domain',
  parameters: z.object({
    domain: z.string().describe('Domain name e.g. example.com'),
    name: z.string().describe('Hostname / subdomain e.g. "www" or "@"'),
    type: z.enum(['A', 'AAAA', 'CNAME', 'TXT', 'MX']).describe('Record type'),
    value: z.string().describe('Target value or IP address'),
    ttl: z.number().default(300),
  }),
  execute: async ({ domain, name, type, value, ttl }) => {
    await onlydns.addRecord(domain, name, type, [value], ttl);
    return { success: true, message: `Configured ${name}.${domain} (${type}) -> ${value}` };
  },
};
```

## License

MIT License.

## Links

- [Source code](https://github.com/Onlydns/onlydns-sdk-typescript)
- [Report a problem](https://github.com/Onlydns/onlydns-sdk-typescript/issues)
- [Website](https://www.onlydns.com)

