import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { jwtVerify, SignJWT } from 'jose';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import { readHttpConfig } from '../infrastructure/runtime-config.js';
import { accessTokenSeconds, planRates } from './identity.js';
import type { Principal, Scope } from './identity.js';
import { IdentityStore } from './identity.store.js';
import { demoAccounts, organisationCanAuthenticate, reservedOrganisationSlugs } from './demo-accounts.js';

const issuer = 'relay';
const audience = 'relay-api';
export const bcryptCost = 12;
export const objectIdPattern = /^[a-fA-F0-9]{24}$/;
const apiKeyPattern = /^relay_([a-f0-9]{24})\.[A-Za-z0-9_-]{43}$/;

const loginLimit = `
  local function add(key)
    local n = redis.call('INCR', key)
    if n == 1 then redis.call('EXPIRE', key, 60) end
    return n
  end
  if add(KEYS[1]) > tonumber(ARGV[1]) then return 0 end
  if add(KEYS[2]) > tonumber(ARGV[2]) then return 0 end
  return 1
`;

function configuredSecret(name: 'JWT_SECRET' | 'API_KEY_PEPPER'): string {
  const secret = process.env[name];
  if (!secret || Buffer.byteLength(secret) < 32)
    throw new ServiceUnavailableException();
  return secret;
}

function digestApiKey(raw: string) {
  return createHmac('sha256', configuredSecret('API_KEY_PEPPER'))
    .update(raw)
    .digest();
}

@Injectable()
export class IdentityService {
  private dummyPassword?: Promise<string>;

  constructor(
    private readonly store: IdentityStore,
    private readonly connections: InfrastructureConnections,
  ) {}

  assertTrustedOrigin(origin: string | undefined): void {
    if (!origin || !readHttpConfig(process.env).corsOrigins.includes(origin))
      throw new ForbiddenException();
  }

  get cookieSecure(): boolean {
    return process.env.AUTH_COOKIE_SECURE !== 'false';
  }

  private async throttle(kind: 'login' | 'register', ip: string, account: string): Promise<void> {
    const hash = (value: string) =>
      createHash('sha256').update(value).digest('hex');
    let allowed: unknown;
    try {
      // Reserve both counters atomically so multiple API replicas share the same budget.
      allowed = await this.connections.redis.eval(
        loginLimit,
        2,
        `relay:${kind}:ip:${hash(ip)}`,
        `relay:${kind}:account:${hash(account)}`,
        kind === 'login' ? 30 : 5,
        kind === 'login' ? 8 : 3,
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    if (allowed !== 1) throw new HttpException('Too many authentication attempts', 429);
  }

  async register(input: { organisationSlug: string; organisationName: string; email: string; password: string }, ip: string) {
    const { password } = input;
    if (!/\S/.test(password) || Buffer.byteLength(password) < 12 || Buffer.byteLength(password) > 72)
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'Password must contain 12–72 UTF-8 bytes' });
    const key = new TextEncoder().encode(configuredSecret('JWT_SECRET'));
    const slug = input.organisationSlug.toLowerCase();
    const emailNormalized = input.email.toLowerCase();
    await this.throttle('register', ip, emailNormalized);
    // Keep seed-only tenants reserved even before the first seed run.
    if (reservedOrganisationSlugs.includes(slug) || demoAccounts.some((entry) => entry.email === emailNormalized))
      throw new ConflictException({ code: 'REGISTRATION_CONFLICT', message: 'Organisation slug or email is unavailable' });
    const { user, organisation } = await this.store.register({
      slug, name: input.organisationName.trim(), emailNormalized,
      passwordHash: await bcrypt.hash(password, bcryptCost),
    });
    return this.startSession(user, organisation, key);
  }

  /** Give nonexistent and inactive accounts the same bcrypt work as a bad password. */
  async login(slug: string, email: string, password: string, ip: string) {
    if (Buffer.byteLength(password) > 72) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
      });
    }
    const key = new TextEncoder().encode(configuredSecret('JWT_SECRET'));
    const normalizedSlug = slug.toLowerCase();
    const normalizedEmail = email.toLowerCase();
    await this.throttle('login', ip, `${normalizedSlug}:${normalizedEmail}`);
    const org = await this.store.organisationBySlug(normalizedSlug);
    const user = org && organisationCanAuthenticate(org.slug)
      ? await this.store.loginUser(org._id, normalizedEmail)
      : null;
    this.dummyPassword ??= bcrypt.hash(
      randomBytes(32).toString('hex'),
      bcryptCost,
    );
    const valid = await bcrypt.compare(
      password,
      user?.passwordHash ?? (await this.dummyPassword),
    );
    if (!valid || !user || !org) throw new UnauthorizedException();
    return this.startSession(user, org, key);
  }

  private async startSession(
    user: Pick<NonNullable<Awaited<ReturnType<IdentityStore['activeUser']>>>, '_id' | 'role'>,
    org: Pick<NonNullable<Awaited<ReturnType<IdentityStore['organisationById']>>>, '_id' | 'slug' | 'name' | 'plan'>,
    key: Uint8Array,
  ) {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(user._id.toHexString())
      .setIssuedAt()
      .setExpirationTime(`${accessTokenSeconds}s`)
      .sign(key);
    return { token, profile: this.profile(user, org) };
  }

  private profile(
    user: Pick<NonNullable<Awaited<ReturnType<IdentityStore['activeUser']>>>, '_id' | 'role'>,
    org: Pick<NonNullable<Awaited<ReturnType<IdentityStore['organisationById']>>>, '_id' | 'slug' | 'name' | 'plan'>,
  ) {
    return {
      userId: user._id.toHexString(),
      role: user.role,
      organisation: {
        id: org._id.toHexString(),
        slug: org.slug,
        name: org.name,
        plan: org.plan,
        messagesPerSecond: planRates[org.plan],
      },
    };
  }

  async me(principal: Principal) {
    if (principal.kind !== 'user') throw new ForbiddenException();
    const [user, org] = await Promise.all([
      this.store.activeUser(principal.userId.toHexString()),
      this.store.organisationById(principal.organisationId),
    ]);
    if (!user || !org || !user.organisationId.equals(org._id))
      throw new UnauthorizedException();
    return this.profile(user, org);
  }

  /** Only the subject comes from the token; role and tenant are read fresh from MongoDB. */
  async authenticateJwt(token: string): Promise<Principal> {
    const key = new TextEncoder().encode(configuredSecret('JWT_SECRET'));
    let sub: string | undefined;
    try {
      const result = await jwtVerify(token, key, {
        algorithms: ['HS256'],
        issuer,
        audience,
        typ: 'JWT',
        requiredClaims: ['sub', 'exp', 'iat'],
        maxTokenAge: accessTokenSeconds,
      });
      sub = result.payload.sub;
    } catch {
      throw new UnauthorizedException();
    }
    if (!sub || !objectIdPattern.test(sub)) throw new UnauthorizedException();
    const user = await this.store.activeUser(sub);
    const org = user && await this.store.organisationById(user.organisationId);
    if (!user || !org || !organisationCanAuthenticate(org.slug))
      throw new UnauthorizedException();
    return {
      kind: 'user',
      userId: user._id,
      role: user.role,
      organisationId: user.organisationId,
    };
  }

  async authenticateKey(raw: string): Promise<Principal> {
    const publicKeyId = apiKeyPattern.exec(raw)?.[1];
    if (!publicKeyId) throw new UnauthorizedException();
    const presented = digestApiKey(raw);
    const key = await this.store.activeKey(publicKeyId);
    if (!key) throw new UnauthorizedException();
    const stored = Buffer.from(key.keyDigest, 'hex');
    if (
      stored.length !== presented.length ||
      !timingSafeEqual(stored, presented)
    )
      throw new UnauthorizedException();
    const org = await this.store.organisationById(key.organisationId);
    if (!org || !organisationCanAuthenticate(org.slug)) throw new UnauthorizedException();
    return {
      kind: 'api_key',
      keyId: key._id,
      organisationId: key.organisationId,
      scopes: key.scopes,
    };
  }

  /** The only place that returns a raw API key. Persistence receives only its digest and public ID. */
  async issueKey(principal: Principal, label: string, scopes: Scope[]) {
    if (principal.kind !== 'user' || principal.role !== 'org_admin')
      throw new ForbiddenException();
    const publicKeyId = randomBytes(12).toString('hex');
    const secret = `relay_${publicKeyId}.${randomBytes(32).toString('base64url')}`;
    const key = await this.store.addKey(principal, {
      publicKeyId,
      keyDigest: digestApiKey(secret).toString('hex'),
      label,
      scopes,
    });
    return { ...key, secret };
  }
}
