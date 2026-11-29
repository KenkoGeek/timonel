import { request } from 'node:https';
import { types } from 'node:util';
import { TimonelError } from '../../contracts/diagnostics.js';
import { ARCHIVE_LIMITS } from '../../importer/archive.js';

const MAX_HEADERS = 16 * 1024;
const DEADLINE_MS = 30_000;
const MAX_CA_BYTES = 64 * 1024;

/** Credentials are bound to a single explicitly authorized HTTPS origin. */
export type AcquisitionCredentials = Readonly<
  { origin: string } & (
    | { username: string; password: string; token?: never }
    | { token: string; username?: never; password?: never }
  )
>;

/** Trusted transport configuration, separate from chart references and catalog data. */
export interface RemoteTransportOptions {
  readonly allowNetwork: boolean;
  readonly credentials?: AcquisitionCredentials;
  /** Optional explicitly trusted PEM CA bundle, for private HTTPS registries. */
  readonly ca?: string;
  /** Optional shorter absolute deadline per request; cannot exceed 30 seconds. */
  readonly timeoutMs?: number;
}

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

function parseUrl(value: string): URL {
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    !value.startsWith('https://') ||
    /[^\x21-\x7e]/.test(value) ||
    value.includes('\\')
  )
    invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid();
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    invalid();
  return url;
}

function secret(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function authorization(
  origin: string,
  credentials: AcquisitionCredentials | undefined,
): string | undefined {
  if (credentials === undefined) return undefined;
  if (
    typeof credentials !== 'object' ||
    credentials === null ||
    types.isProxy(credentials) ||
    (Object.getPrototypeOf(credentials) !== Object.prototype &&
      Object.getPrototypeOf(credentials) !== null)
  )
    invalid();
  for (const key of Reflect.ownKeys(credentials)) {
    if (typeof key !== 'string' || !['origin', 'username', 'password', 'token'].includes(key))
      invalid();
    const slot = Object.getOwnPropertyDescriptor(credentials, key);
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) invalid();
  }
  if (credentials.origin !== origin) invalid();
  if (credentials.token !== undefined) {
    if (
      !secret(credentials.token) ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(credentials.token) ||
      credentials.username !== undefined ||
      credentials.password !== undefined
    )
      invalid();
    return 'Bearer ' + credentials.token;
  }
  if (
    !secret(credentials.username) ||
    credentials.username.includes(':') ||
    !secret(credentials.password)
  )
    invalid();
  return (
    'Basic ' + Buffer.from(credentials.username + ':' + credentials.password).toString('base64')
  );
}

/**
 * Bounded same-origin HTTPS GET transport.
 * @remarks No redirects, proxy configuration, cookies, credential helpers,
 * response decompression or automatic authentication challenge following.
 * The application authorizes the origin; this is not a network sandbox.
 */
export class ChartTransport {
  readonly #origin: string;
  readonly #authorization: string | undefined;
  readonly #ca: string | undefined;
  readonly #timeoutMs: number;

  constructor(origin: string, options: RemoteTransportOptions) {
    if (options.allowNetwork !== true) throw new TimonelError('CHART_NETWORK_NOT_AUTHORIZED');
    const url = parseUrl(origin);
    if (url.origin !== origin || url.pathname !== '/') invalid();
    this.#origin = origin;
    this.#authorization = authorization(origin, options.credentials);
    if (
      options.ca !== undefined &&
      (typeof options.ca !== 'string' ||
        !options.ca ||
        Buffer.byteLength(options.ca) > MAX_CA_BYTES)
    )
      invalid();
    this.#ca = options.ca;
    const timeoutMs = options.timeoutMs ?? DEADLINE_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > DEADLINE_MS) invalid();
    this.#timeoutMs = timeoutMs;
    Object.freeze(this);
  }

  /** Download bytes without exceeding the supplied response-body budget. */
  async get(
    value: string,
    maximum: number,
    accept: string,
    requireComplete = false,
  ): Promise<Buffer> {
    const url = parseUrl(value);
    if (
      url.origin !== this.#origin ||
      !Number.isSafeInteger(maximum) ||
      maximum < 1 ||
      maximum > ARCHIVE_LIMITS.compressedBytes
    )
      invalid();
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (error?: TimonelError, body?: Buffer) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (error) reject(error);
        else if (body !== undefined) resolve(body);
        else reject(new TimonelError('CHART_ACQUISITION_FAILED'));
      };
      try {
        const req = request(
          url,
          {
            method: 'GET',
            agent: false,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.2',
            maxHeaderSize: MAX_HEADERS,
            ...(this.#ca === undefined ? {} : { ca: this.#ca }),
            headers: {
              accept,
              'accept-encoding': 'identity',
              'user-agent': 'Timonel/4',
              ...(this.#authorization === undefined ? {} : { authorization: this.#authorization }),
            },
          },
          (res) => {
            const fail = (code: 'CHART_ARCHIVE_LIMIT' | 'CHART_ACQUISITION_FAILED') => {
              finish(new TimonelError(code));
              res.destroy();
              req.destroy();
            };
            // Never follow even same-origin redirects; no remote URL can broaden
            // the authorized destination or receive credentials indirectly.
            if (
              res.statusCode !== 200 ||
              (requireComplete && res.headers.link !== undefined) ||
              (res.headers['content-encoding'] !== undefined &&
                res.headers['content-encoding'] !== 'identity')
            ) {
              fail('CHART_ACQUISITION_FAILED');
              return;
            }
            const declared = res.headers['content-length'];
            let expected: number | undefined;
            if (declared !== undefined) {
              if (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared))) {
                fail('CHART_ACQUISITION_FAILED');
                return;
              }
              expected = Number(declared);
              if (expected > maximum) {
                fail('CHART_ARCHIVE_LIMIT');
                return;
              }
            }
            // Bound retained memory independently of the number of HTTP chunks.
            // An attacker can otherwise create one retained Buffer per byte.
            let body = Buffer.alloc(0);
            let total = 0;
            res.on('data', (chunk: unknown) => {
              if (settled) return;
              if (!Buffer.isBuffer(chunk)) {
                fail('CHART_ACQUISITION_FAILED');
                return;
              }
              const next = total + chunk.length;
              if (next > maximum || (expected !== undefined && next > expected)) {
                fail('CHART_ARCHIVE_LIMIT');
                return;
              }
              if (next > body.length) {
                const capacity = Math.min(maximum, Math.max(next, body.length * 2, 4096));
                const grown = Buffer.allocUnsafe(capacity);
                body.copy(grown, 0, 0, total);
                body = grown;
              }
              chunk.copy(body, total);
              total = next;
            });
            res.on('error', () => fail('CHART_ACQUISITION_FAILED'));
            res.on('aborted', () => fail('CHART_ACQUISITION_FAILED'));
            res.on('close', () => {
              if (!settled) fail('CHART_ACQUISITION_FAILED');
            });
            res.on('end', () => {
              if (settled) return;
              if (!res.complete || (expected !== undefined && total !== expected)) {
                fail('CHART_ACQUISITION_FAILED');
                return;
              }
              finish(undefined, Buffer.from(body.subarray(0, total)));
            });
          },
        );
        req.on('error', () => finish(new TimonelError('CHART_ACQUISITION_FAILED')));
        req.on('upgrade', (_response, socket) => {
          socket.destroy();
          finish(new TimonelError('CHART_ACQUISITION_FAILED'));
        });
        timer = setTimeout(() => {
          finish(new TimonelError('CHART_ACQUISITION_FAILED'));
          req.destroy();
        }, this.#timeoutMs);
        req.end();
      } catch {
        finish(new TimonelError('CHART_ACQUISITION_FAILED'));
      }
    });
  }
}
