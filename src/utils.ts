import type { DNSRecord, RecordDiff, RecordType } from './types.js';

/**
 * Normalizes a domain name by trimming whitespace, lowercasing, and stripping trailing dots.
 * Example: "  Example.Com.  " -> "example.com"
 */
export function normalizeDomain(domain: string): string {
  return (domain || '').trim().toLowerCase().replace(/\.+$/, '');
}

/**
 * Normalizes a record name into a fully-qualified domain name (FQDN) ending with a trailing dot.
 * Accepts relative names (e.g. "www", "mail", "@", "") or full names (e.g. "www.example.com", "example.com.")
 * and guarantees a consistent FQDN ending with a dot as required by DNS and PowerDNS APIs.
 *
 * Examples with domain="example.com":
 * - "@" or "" -> "example.com."
 * - "example.com" or "example.com." -> "example.com."
 * - "www" or "www." -> "www.example.com."
 * - "www.example.com" or "www.example.com." -> "www.example.com."
 * - "sub.dev" -> "sub.dev.example.com."
 * - "*.example.com" -> "*.example.com."
 */
export function normalizeRecordName(name: string | undefined | null, domainName: string): string {
  const cleanDomain = normalizeDomain(domainName);
  let cleanName = (name ?? '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');

  if (cleanName === '' || cleanName === '@') {
    return `${cleanDomain}.`;
  }

  if (cleanName.startsWith('@.')) {
    cleanName = cleanName.slice(2).replace(/^\.+/, '');
    if (cleanName === '' || cleanName === cleanDomain) {
      return `${cleanDomain}.`;
    }
  }

  if (cleanName === cleanDomain || cleanName.endsWith(`.${cleanDomain}`)) {
    return `${cleanName}.`;
  }

  return `${cleanName}.${cleanDomain}.`;
}

/**
 * Normalizes a DNS record type string to uppercase.
 */
export function normalizeRecordType(type: string | RecordType): RecordType {
  return (type || '').toString().trim().toUpperCase() as RecordType;
}

function recordSetKey(r: DNSRecord): string {
  const name = String(r.name ?? '').trim().toLowerCase().replace(/\.+$/, '');
  const type = String(r.type ?? '').trim().toUpperCase();
  return `${name}. ${type}`;
}

function sortedValues(r: DNSRecord): string[] {
  return (Array.isArray(r.records) ? r.records.map(String) : []).slice().sort();
}

function sameRecordSet(a: DNSRecord, b: DNSRecord): boolean {
  if (Number(a.ttl) !== Number(b.ttl)) return false;
  const va = sortedValues(a);
  const vb = sortedValues(b);
  return va.length === vb.length && va.every((v, i) => v === vb[i]);
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares two lists of record sets, for example a history version and the
 * current records, to show what a restore would change.
 *
 * Record sets are matched by name (case and trailing dot ignored) and type.
 * A set is "changed" when its TTL or its values differ (value order ignored).
 * Results are sorted by name and type.
 *
 * @param before The records as they are now (or the older version).
 * @param after  The records as they would be (or the newer version).
 */
export function diffRecords(before: DNSRecord[], after: DNSRecord[]): RecordDiff {
  const a = new Map<string, DNSRecord>();
  const b = new Map<string, DNSRecord>();
  for (const r of before ?? []) a.set(recordSetKey(r), r);
  for (const r of after ?? []) b.set(recordSetKey(r), r);

  const diff: RecordDiff = { added: [], removed: [], changed: [] };
  for (const [key, r] of b) {
    const old = a.get(key);
    if (!old) diff.added.push(r);
    else if (!sameRecordSet(old, r)) diff.changed.push({ before: old, after: r });
  }
  for (const [key, r] of a) {
    if (!b.has(key)) diff.removed.push(r);
  }

  const order = (x: DNSRecord, y: DNSRecord) => compareKeys(recordSetKey(x), recordSetKey(y));
  diff.added.sort(order);
  diff.removed.sort(order);
  diff.changed.sort((x, y) => order(x.after, y.after));
  return diff;
}
