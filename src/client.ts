import {
  APIError,
  AuthenticationError,
  NotFoundError,
  OnlyDNSError,
  ValidationError,
} from './errors.js';
import {
  normalizeDomain,
  normalizeRecordName,
  normalizeRecordType,
} from './utils.js';
import type {
  AccountInfo,
  AccountMetricsResponse,
  AccountOidcConfig,
  AccountOidcDeleteResponse,
  AccountOidcTestResponse,
  AddRecordOptions,
  APIErrorResponse,
  APIToken,
  AuthLoginOptions,
  AuthResponse,
  BillingStatusResponse,
  CreateTokenOptions,
  CreateTsigKeyOptions,
  CreateUserOptions,
  DNSHistoryPoint,
  DNSRecord,
  DNSRecordChange,
  DNSSECStatus,
  DNSTsigKeysResponse,
  DomainTsigPermissions,
  ListDomainsOptions,
  ListHistoryOptions,
  OnlyDNSClientOptions,
  RecordType,
  RemoveRecordOptions,
  SaveAccountOidcOptions,
  StatsCountriesOptions,
  StatsCountryPoint,
  StatsCountryRow,
  StatsCountrySeriesOptions,
  StatsNxdomainOptions,
  StatsNxdomainRow,
  StatsQtypeRow,
  StatsQtypesOptions,
  StatsRcodeRow,
  StatsRcodesOptions,
  StatsSpikeRow,
  StatsSubdomainPoint,
  StatsSubdomainRow,
  StatsSubdomainSeriesOptions,
  StatsSubdomainsOptions,
  StatsTrafficOptions,
  StatsTrafficPoint,
  TestAccountOidcOptions,
  TsigAlgorithm,
  TsigKey,
  UpdateUserOptions,
  User,
} from './types.js';

/**
 * Main client for interacting with the OnlyDNS API.
 */
export class OnlyDNSClient {
  private readonly apiToken: string;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly fetchFn: typeof fetch;

  public static readonly DEFAULT_BASE_URL = 'https://api.onlydns.com/v1';

  constructor(options: OnlyDNSClientOptions = {}) {
    const globalProcess = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process;
    const token =
      options.apiToken ||
      globalProcess?.env?.ONLYDNS_API_TOKEN;

    if (!token) {
      throw new AuthenticationError(
        'API token is required. Pass apiToken or set the ONLYDNS_API_TOKEN environment variable.'
      );
    }

    this.apiToken = token;
    this.baseUrl = (options.baseUrl || OnlyDNSClient.DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeout = options.timeout ?? 30000;
    this.fetchFn = options.fetch || (globalThis.fetch ? globalThis.fetch.bind(globalThis) : fetch);
  }

  private async request<T>(
    method: string,
    path: string,
    params?: Record<string, string | number | boolean | undefined>,
    body?: unknown
  ): Promise<T> {
    let url = `${this.baseUrl}/${path.replace(/^\/+/, '')}`;
    if (params) {
      const query = new URLSearchParams();
      for (const [key, val] of Object.entries(params)) {
        if (val !== undefined && val !== null) {
          query.set(key, String(val));
        }
      }
      const qs = query.toString();
      if (qs) {
        url += `?${qs}`;
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiToken}`,
      Accept: 'application/json',
      'User-Agent': 'OnlyDNS-TypeScript-SDK/1.3.0',
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await this.fetchFn(url, {
        method: method.toUpperCase(),
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      if (response.status === 204) {
        return undefined as unknown as T;
      }

      if (!response.ok) {
        let errorTitle = '';
        let errorDetails: string[] = [];
        try {
          const errData = (await response.json()) as APIErrorResponse;
          if (errData && typeof errData === 'object') {
            errorTitle = errData.title || '';
            if (Array.isArray(errData.description)) {
              errorDetails = errData.description;
            } else if (typeof errData.description === 'string') {
              errorDetails = [errData.description];
            }
          }
        } catch {
          // If non-JSON error body
        }

        const msg = errorTitle || `HTTP ${response.status} ${response.statusText}`;
        if (response.status === 400) {
          throw new ValidationError(msg, response.status, errorDetails);
        } else if (response.status === 401) {
          throw new AuthenticationError(
            msg || 'Access token is missing or invalid',
            response.status,
            errorDetails
          );
        } else if (response.status === 404) {
          throw new NotFoundError(msg || 'Resource not found', response.status, errorDetails);
        } else {
          throw new APIError(msg, response.status, errorDetails);
        }
      }

      const text = await response.text();
      if (!text) {
        return undefined as unknown as T;
      }
      return JSON.parse(text) as T;
    } catch (err: unknown) {
      if (err instanceof OnlyDNSError) {
        throw err;
      }
      if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
        throw new OnlyDNSError(`Request timed out after ${this.timeout}ms`);
      }
      throw new OnlyDNSError(`Network error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // ---------------------------------------------------------------------------
  // Domains & DNS Records API
  // ---------------------------------------------------------------------------

  /**
   * Create a new DNS domain.
   */
  async createDomain(domain: string): Promise<void> {
    const cleanDomain = normalizeDomain(domain);
    await this.request<void>('POST', '/dns', undefined, { domain: cleanDomain });
  }

  /**
   * List domain names configured in the OnlyDNS account.
   */
  async listDomains(options: ListDomainsOptions = {}): Promise<string[]> {
    const res = await this.request<string[]>('GET', '/dns', {
      offset: options.offset,
      limit: options.limit,
    });
    return Array.isArray(res) ? res.map(normalizeDomain) : [];
  }

  /**
   * Get all DNS records for a specific domain name.
   */
  async getRecords(domainName: string): Promise<DNSRecord[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<DNSRecord[]>('GET', `/dns/${encoded}/records`);
    if (!Array.isArray(res)) return [];
    return res.map((r) => ({
      ...r,
      name: normalizeRecordName(r.name, cleanDomain),
      type: normalizeRecordType(r.type),
    }));
  }

  /**
   * Replace all DNS records on a domain (atomic bulk replace).
   * Ensures all record names end with a trailing dot as required by the API.
   */
  async replaceRecords(domainName: string, records: DNSRecord[]): Promise<void> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const normalizedRecords = records.map((r) => ({
      ...r,
      name: normalizeRecordName(r.name, cleanDomain),
      type: normalizeRecordType(r.type),
    }));
    await this.request<void>('PUT', `/dns/${encoded}/records`, undefined, normalizedRecords);
  }

  /**
   * Create, modify and delete individual record sets. All changes are applied, or none;
   * record sets that are not named are left alone. Requires the records:write scope.
   *
   * Throws NotFoundError when a record set to modify or delete does not exist, and APIError
   * with status 409 when a record set to create already exists.
   */
  async patchRecords(domainName: string, changes: DNSRecordChange[]): Promise<void> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const normalizedChanges = changes.map((c) => ({
      ...c,
      name: normalizeRecordName(c.name, cleanDomain),
      type: normalizeRecordType(c.type),
    }));
    await this.request<void>('PATCH', `/dns/${encoded}/records`, undefined, normalizedChanges);
  }

  // ---------------------------------------------------------------------------
  // Zone History
  // ---------------------------------------------------------------------------

  /**
   * List the saved versions of a zone, newest first. A version is saved each
   * time the zone's SOA serial changes. How many versions and how many days
   * are available depends on the billing package.
   *
   * Throws APIError with status 403 when the package includes no zone history.
   */
  async listHistory(domainName: string, options: ListHistoryOptions = {}): Promise<DNSHistoryPoint[]> {
    const encoded = encodeURIComponent(normalizeDomain(domainName));
    const res = await this.request<DNSHistoryPoint[]>('GET', `/dns/${encoded}/history`, {
      offset: options.offset,
      limit: options.limit,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Get the records of a saved zone version, in the same form as getRecords()
   * so the two can be compared with diffRecords().
   */
  async getHistoryRecords(domainName: string, historyId: string): Promise<DNSRecord[]> {
    const cleanDomain = normalizeDomain(domainName);
    const path = `/dns/${encodeURIComponent(cleanDomain)}/history/${encodeURIComponent(historyId)}/records`;
    const res = await this.request<DNSRecord[]>('GET', path);
    if (!Array.isArray(res)) return [];
    return res.map((r) => ({
      ...r,
      name: normalizeRecordName(r.name, cleanDomain),
      type: normalizeRecordType(r.type),
    }));
  }

  /**
   * Replace the zone's current records with those of a saved version.
   * The restore itself is saved as a new version, so it can be undone.
   * Never blocked by the daily change limit. Requires the records:write scope.
   *
   * Throws APIError with status 403 (outside the package limits, suspended
   * account or missing scope) or 409 (the version has no records).
   */
  async restoreHistory(domainName: string, historyId: string): Promise<void> {
    const path = `/dns/${encodeURIComponent(normalizeDomain(domainName))}/history/${encodeURIComponent(historyId)}/restore`;
    await this.request<void>('POST', path);
  }

  // ---------------------------------------------------------------------------
  // High-Level Atomic DNS Record Helpers
  // ---------------------------------------------------------------------------

  /**
   * Add or merge DNS record(s) on a domain.
   * If a record for the specified name and type exists, new values are merged without duplicate entries.
   * Otherwise, a new record is created.
   */
  async addRecord(
    domainNameOrOptions: string | AddRecordOptions,
    name?: string,
    type?: RecordType | string,
    records?: string | string[],
    ttl: number = 300
  ): Promise<DNSRecord[]> {
    let domain: string;
    let rawName: string;
    let recType: RecordType;
    let recValues: string[];
    let recTtl: number;

    if (typeof domainNameOrOptions === 'object') {
      domain = domainNameOrOptions.domainName;
      rawName = domainNameOrOptions.name;
      recType = normalizeRecordType(domainNameOrOptions.type);
      recValues = Array.isArray(domainNameOrOptions.records)
        ? domainNameOrOptions.records
        : [domainNameOrOptions.records];
      recTtl = domainNameOrOptions.ttl ?? 300;
    } else {
      domain = domainNameOrOptions;
      rawName = name || '';
      recType = normalizeRecordType(type || 'A');
      recValues = Array.isArray(records) ? records : [records || ''];
      recTtl = ttl;
    }

    const cleanDomain = normalizeDomain(domain);
    const targetFqdn = normalizeRecordName(rawName, cleanDomain);
    const currentRecords = await this.getRecords(cleanDomain);
    let found = false;

    for (const r of currentRecords) {
      const rFqdn = normalizeRecordName(r.name, cleanDomain);
      if (rFqdn === targetFqdn && normalizeRecordType(r.type) === recType) {
        for (const v of recValues) {
          if (!r.records.includes(v)) {
            r.records.push(v);
          }
        }
        r.ttl = recTtl;
        r.name = targetFqdn;
        found = true;
        break;
      }
    }

    if (!found) {
      currentRecords.push({
        name: targetFqdn,
        type: recType,
        ttl: recTtl,
        records: recValues,
      });
    }

    await this.replaceRecords(cleanDomain, currentRecords);
    return currentRecords;
  }

  /**
   * Remove a DNS record or a specific record value from a domain.
   */
  async removeRecord(
    domainNameOrOptions: string | RemoveRecordOptions,
    name?: string,
    type?: RecordType | string,
    value?: string
  ): Promise<DNSRecord[]> {
    let domain: string;
    let rawName: string;
    let recType: RecordType | undefined;
    let recValue: string | undefined;

    if (typeof domainNameOrOptions === 'object') {
      domain = domainNameOrOptions.domainName;
      rawName = domainNameOrOptions.name;
      recType = domainNameOrOptions.type ? normalizeRecordType(domainNameOrOptions.type) : undefined;
      recValue = domainNameOrOptions.value;
    } else {
      domain = domainNameOrOptions;
      rawName = name || '';
      recType = type ? normalizeRecordType(type) : undefined;
      recValue = value;
    }

    const cleanDomain = normalizeDomain(domain);
    const targetFqdn = normalizeRecordName(rawName, cleanDomain);
    const currentRecords = await this.getRecords(cleanDomain);
    const updatedRecords: DNSRecord[] = [];

    for (const r of currentRecords) {
      const rFqdn = normalizeRecordName(r.name, cleanDomain);
      const nameMatch = rFqdn === targetFqdn;
      const typeMatch = !recType || normalizeRecordType(r.type) === recType;

      if (nameMatch && typeMatch) {
        if (recValue !== undefined) {
          r.records = r.records.filter((v) => v !== recValue);
          if (r.records.length > 0) {
            r.name = rFqdn;
            updatedRecords.push(r);
          }
        }
        // If recValue is not provided, record is omitted entirely (deleted)
      } else {
        r.name = rFqdn;
        updatedRecords.push(r);
      }
    }

    await this.replaceRecords(cleanDomain, updatedRecords);
    return updatedRecords;
  }

  /**
   * Update/overwrite values and TTL for a specific hostname and type combination.
   */
  async updateRecord(
    domainName: string,
    name: string,
    type: RecordType | string,
    records: string | string[],
    ttl?: number
  ): Promise<DNSRecord[]> {
    const cleanDomain = normalizeDomain(domainName);
    const targetFqdn = normalizeRecordName(name, cleanDomain);
    const recType = normalizeRecordType(type);
    const recValues = Array.isArray(records) ? records : [records];
    const currentRecords = await this.getRecords(cleanDomain);
    let found = false;

    for (const r of currentRecords) {
      const rFqdn = normalizeRecordName(r.name, cleanDomain);
      if (rFqdn === targetFqdn && normalizeRecordType(r.type) === recType) {
        r.records = recValues;
        r.name = targetFqdn;
        if (ttl !== undefined) {
          r.ttl = ttl;
        }
        found = true;
        break;
      }
    }

    if (!found) {
      currentRecords.push({
        name: targetFqdn,
        type: recType,
        ttl: ttl ?? 300,
        records: recValues,
      });
    }

    await this.replaceRecords(cleanDomain, currentRecords);
    return currentRecords;
  }

  /**
   * Search and filter DNS records without modifying zone records.
   */
  async findRecords(
    domainName: string,
    name?: string,
    type?: RecordType | string,
    value?: string
  ): Promise<DNSRecord[]> {
    const cleanDomain = normalizeDomain(domainName);
    const records = await this.getRecords(cleanDomain);
    const rType = type ? normalizeRecordType(type) : undefined;
    const rName = name ? name.trim().toLowerCase().replace(/\.+$/, '') : undefined;
    const rVal = value ? value.trim().toLowerCase() : undefined;

    return records.filter((r) => {
      if (rName !== undefined) {
        const cleanRName = r.name.toLowerCase().replace(/\.+$/, '');
        const targetFqdn = normalizeRecordName(rName, cleanDomain).replace(/\.+$/, '');
        if (cleanRName !== targetFqdn && !cleanRName.includes(rName)) {
          return false;
        }
      }
      if (rType !== undefined && normalizeRecordType(r.type) !== rType) {
        return false;
      }
      if (rVal !== undefined) {
        const hasMatch = r.records.some((v) => v.toLowerCase().includes(rVal));
        if (!hasMatch) return false;
      }
      return true;
    });
  }

  // ---------------------------------------------------------------------------
  // TSIG Key Management API
  // ---------------------------------------------------------------------------

  /**
   * List all TSIG keys configured in the account.
   */
  async getTsigKeys(): Promise<TsigKey[]> {
    const res = await this.request<DNSTsigKeysResponse>('GET', '/dns/tsig');
    return res && Array.isArray(res.tsigKeys) ? res.tsigKeys : [];
  }

  /**
   * Create a new TSIG key for the account.
   */
  async createTsigKey(options?: CreateTsigKeyOptions | TsigAlgorithm | string): Promise<TsigKey> {
    let body: CreateTsigKeyOptions | undefined;
    if (typeof options === 'string') {
      body = { algorithm: options };
    } else if (options && typeof options === 'object') {
      body = options;
    }
    return this.request<TsigKey>('POST', '/dns/tsig', undefined, body);
  }

  /**
   * Get details for a specific TSIG key.
   */
  async getTsigKey(keyName: string): Promise<TsigKey> {
    const encoded = encodeURIComponent(keyName);
    return this.request<TsigKey>('GET', `/dns/tsig/${encoded}`);
  }

  /**
   * Get TSIG keys and permissions configured on a domain.
   */
  async getDomainTsig(domainName: string): Promise<Record<string, DomainTsigPermissions>> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<Record<string, DomainTsigPermissions>>('GET', `/dns/${encoded}/tsig`);
    return res || {};
  }

  /**
   * Delete all TSIG keys associated with a domain.
   */
  async deleteDomainTsig(domainName: string): Promise<void> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    await this.request<void>('DELETE', `/dns/${encoded}/tsig`);
  }

  /**
   * Update TSIG key permissions (AXFR, DNS updates, and optional subdomain restrictions) on a domain.
   */
  async updateDomainTsig(
    domainName: string,
    keyName: string,
    allowAxfr: boolean,
    allowDnsUpdate: boolean,
    subdomains?: string[]
  ): Promise<void> {
    const cleanDomain = normalizeDomain(domainName);
    const encodedDomain = encodeURIComponent(cleanDomain);
    const encodedKey = encodeURIComponent(keyName);
    const body: Record<string, unknown> = {
      allowAxfr: Boolean(allowAxfr),
      allowDnsUpdate: Boolean(allowDnsUpdate),
    };
    if (subdomains !== undefined && subdomains !== null) {
      body.subdomains = subdomains;
    }
    await this.request<void>('PATCH', `/dns/${encodedDomain}/tsig/${encodedKey}`, undefined, body);
  }

  // ---------------------------------------------------------------------------
  // DNSSEC Management API
  // ---------------------------------------------------------------------------

  /**
   * Get DNSSEC status and DS keys for a domain.
   */
  async getDnssecStatus(domainName: string): Promise<DNSSECStatus> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<DNSSECStatus>('GET', `/dns/${encoded}/dnssec`);
    return res || { enabled: false, keys: [] };
  }

  /**
   * Enable DNSSEC for a domain.
   */
  async enableDnssec(domainName: string): Promise<void> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    await this.request<void>('POST', `/dns/${encoded}/dnssec`);
  }

  /**
   * Disable DNSSEC for a domain.
   */
  async disableDnssec(domainName: string): Promise<void> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    await this.request<void>('DELETE', `/dns/${encoded}/dnssec`);
  }

  // ---------------------------------------------------------------------------
  // Portal User Management API
  // ---------------------------------------------------------------------------

  /**
   * List all portal users for the authenticated account.
   */
  async listUsers(): Promise<User[]> {
    const res = await this.request<User[]>('GET', '/users');
    return Array.isArray(res) ? res : [];
  }

  /**
   * Get details for a specific portal user.
   */
  async getUser(userId: string): Promise<User> {
    const encoded = encodeURIComponent(userId);
    return this.request<User>('GET', `/users/${encoded}`);
  }

  /**
   * Invite / create a new portal user with specific scopes and zone restrictions.
   */
  async createUser(options: CreateUserOptions): Promise<User> {
    return this.request<User>('POST', '/users', undefined, options);
  }

  /**
   * Update an existing portal user's assigned scopes, zone restrictions, or permissions.
   */
  async updateUser(userId: string, options: UpdateUserOptions): Promise<User> {
    const encoded = encodeURIComponent(userId);
    return this.request<User>('PATCH', `/users/${encoded}`, undefined, options);
  }

  /**
   * Deactivate a portal user.
   */
  async deleteUser(userId: string): Promise<void> {
    const encoded = encodeURIComponent(userId);
    await this.request<void>('DELETE', `/users/${encoded}`);
  }

  // ---------------------------------------------------------------------------
  // API Token Management API
  // ---------------------------------------------------------------------------

  /**
   * List all API access tokens for the authenticated account.
   */
  async listTokens(): Promise<APIToken[]> {
    const res = await this.request<APIToken[]>('GET', '/tokens');
    return Array.isArray(res) ? res : [];
  }

  /**
   * Get metadata for a specific API token.
   */
  async getToken(tokenId: string): Promise<APIToken> {
    const encoded = encodeURIComponent(tokenId);
    return this.request<APIToken>('GET', `/tokens/${encoded}`);
  }

  /**
   * Provision a new API access token with scopes, allowed networks, and optional expiration.
   */
  async createToken(options: CreateTokenOptions = {}): Promise<APIToken> {
    return this.request<APIToken>('POST', '/tokens', undefined, options);
  }

  /**
   * Revoke / deactivate an API access token.
   */
  async deleteToken(tokenId: string): Promise<void> {
    const encoded = encodeURIComponent(tokenId);
    await this.request<void>('DELETE', `/tokens/${encoded}`);
  }

  // ---------------------------------------------------------------------------
  // Account & Custom OIDC SSO API
  // ---------------------------------------------------------------------------

  /**
   * Retrieve account metadata, contact details, and billing package feature entitlements.
   */
  async getAccount(): Promise<AccountInfo> {
    return this.request<AccountInfo>('GET', '/account');
  }

  /**
   * Retrieve the account billing status, balances, and non-payment suspension state.
   */
  async getAccountBilling(): Promise<BillingStatusResponse> {
    return this.request<BillingStatusResponse>('GET', '/account/billing');
  }

  /**
   * Retrieve real-time account resource usage and plan feature limits.
   */
  async getAccountMetrics(): Promise<AccountMetricsResponse> {
    return this.request<AccountMetricsResponse>('GET', '/account/metrics');
  }

  /**
   * Retrieve custom OIDC Single Sign-On configuration, enforcement policy, and non-compliant users.
   */
  async getAccountOidc(): Promise<AccountOidcConfig> {
    return this.request<AccountOidcConfig>('GET', '/account/oidc');
  }

  /**
   * Create or update custom OIDC Single Sign-On configuration and enforcement settings.
   */
  async saveAccountOidc(options: SaveAccountOidcOptions): Promise<AccountOidcConfig> {
    return this.request<AccountOidcConfig>('POST', '/account/oidc', undefined, options);
  }

  /**
   * Remove custom OIDC Single Sign-On configuration from the account.
   */
  async deleteAccountOidc(): Promise<AccountOidcDeleteResponse> {
    return this.request<AccountOidcDeleteResponse>('DELETE', '/account/oidc');
  }

  /**
   * Test OIDC discovery URL reachability and retrieve identity provider endpoint metadata.
   */
  async testAccountOidc(options?: TestAccountOidcOptions | string): Promise<AccountOidcTestResponse> {
    let body: TestAccountOidcOptions | undefined;
    if (typeof options === 'string') {
      body = { discoveryUrl: options };
    } else if (options && typeof options === 'object') {
      body = options;
    }
    return this.request<AccountOidcTestResponse>('POST', '/account/oidc/test', undefined, body);
  }

  // ---------------------------------------------------------------------------
  // DNS Statistics & Traffic Spikes API
  // ---------------------------------------------------------------------------

  /**
   * Retrieve traffic time series for a zone, split by response code bucket.
   */
  async getStatsTraffic(
    domainName: string,
    options: StatsTrafficOptions = {}
  ): Promise<StatsTrafficPoint[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<StatsTrafficPoint[]>('GET', `/dns/${encoded}/stats/traffic`, {
      from: options.from,
      to: options.to,
      step: options.step,
      includeReferrals: options.includeReferrals,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve query distribution by DNS query type (RR type) for a zone.
   */
  async getStatsQtypes(
    domainName: string,
    options: StatsQtypesOptions = {}
  ): Promise<StatsQtypeRow[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<StatsQtypeRow[]>('GET', `/dns/${encoded}/stats/qtypes`, {
      from: options.from,
      to: options.to,
      includeReferrals: options.includeReferrals,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve query distribution by DNS response code (RCODE) for a zone.
   */
  async getStatsRcodes(
    domainName: string,
    options: StatsRcodesOptions = {}
  ): Promise<StatsRcodeRow[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<StatsRcodeRow[]>('GET', `/dns/${encoded}/stats/rcodes`, {
      from: options.from,
      to: options.to,
      includeReferrals: options.includeReferrals,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve top queried subdomains with NXDOMAIN counts for a zone.
   */
  async getStatsSubdomains(
    domainName: string,
    options: StatsSubdomainsOptions = {}
  ): Promise<StatsSubdomainRow[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<StatsSubdomainRow[]>('GET', `/dns/${encoded}/stats/subdomains`, {
      from: options.from,
      to: options.to,
      limit: options.limit,
      includeReferrals: options.includeReferrals,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve traffic time series for selected subdomains of a zone.
   */
  async getStatsSubdomainSeries(
    domainName: string,
    options: StatsSubdomainSeriesOptions
  ): Promise<StatsSubdomainPoint[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const subdomainsParam = Array.isArray(options.subdomains)
      ? options.subdomains.join(',')
      : options.subdomains;
    const res = await this.request<StatsSubdomainPoint[]>('GET', `/dns/${encoded}/stats/subdomains/series`, {
      subdomains: subdomainsParam,
      from: options.from,
      to: options.to,
      step: options.step,
      includeReferrals: options.includeReferrals,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve top queried non-existent domain names (NXDOMAIN flood investigation).
   */
  async getStatsNxdomain(
    domainName: string,
    options: StatsNxdomainOptions = {}
  ): Promise<StatsNxdomainRow[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<StatsNxdomainRow[]>('GET', `/dns/${encoded}/stats/nxdomain`, {
      from: options.from,
      to: options.to,
      limit: options.limit,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve query distribution by client/resolver country for a zone.
   */
  async getStatsCountries(
    domainName: string,
    options: StatsCountriesOptions = {}
  ): Promise<StatsCountryRow[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<StatsCountryRow[]>('GET', `/dns/${encoded}/stats/countries`, {
      from: options.from,
      to: options.to,
      limit: options.limit,
      includeReferrals: options.includeReferrals,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve traffic time series for top countries for a zone.
   */
  async getStatsCountrySeries(
    domainName: string,
    options: StatsCountrySeriesOptions = {}
  ): Promise<StatsCountryPoint[]> {
    const cleanDomain = normalizeDomain(domainName);
    const encoded = encodeURIComponent(cleanDomain);
    const res = await this.request<StatsCountryPoint[]>('GET', `/dns/${encoded}/stats/countries/series`, {
      from: options.from,
      to: options.to,
      step: options.step,
      top: options.top,
      includeReferrals: options.includeReferrals,
    });
    return Array.isArray(res) ? res : [];
  }

  /**
   * Retrieve zones exhibiting unusual traffic surges across all zones in the account.
   */
  async getTrafficSpikes(): Promise<StatsSpikeRow[]> {
    const res = await this.request<StatsSpikeRow[]>('GET', '/dns/spikeStats');
    return Array.isArray(res) ? res : [];
  }

  // ---------------------------------------------------------------------------
  // Authentication & Login API
  // ---------------------------------------------------------------------------

  /**
   * Authenticate user credentials and receive a short-lived signed JWT API token.
   */
  static async login(
    options: AuthLoginOptions,
    clientOptions: Partial<OnlyDNSClientOptions> = {}
  ): Promise<AuthResponse> {
    const baseUrl = (clientOptions.baseUrl || OnlyDNSClient.DEFAULT_BASE_URL).replace(/\/+$/, '');
    const fetchFn = clientOptions.fetch || (globalThis.fetch ? globalThis.fetch.bind(globalThis) : fetch);

    const res = await fetchFn(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(options),
    });

    if (!res.ok) {
      throw new AuthenticationError('Login failed: Invalid credentials or disabled user account');
    }

    return (await res.json()) as AuthResponse;
  }
}
