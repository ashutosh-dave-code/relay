import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { authCookie } from './identity.js';
import type { Principal, Role, Scope } from './identity.js';
import { IdentityService, objectIdPattern } from './identity.service.js';
import { IdentityStore } from './identity.store.js';

export type PrincipalRequest = Request & { principal?: Principal };

export function requirePrincipal(request: PrincipalRequest): Principal {
  if (!request.principal) throw new UnauthorizedException();
  return request.principal;
}

@Injectable()
export class IdentityGuard implements CanActivate {
  constructor(private readonly identity: IdentityService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PrincipalRequest>();
    request.principal = await this.authenticate(request);
    return true;
  }

  /** Streams call the same verifier before delivering another frame. */
  async authenticate(request: Request): Promise<Principal> {
    const authorization = request.get('authorization');
    const apiKey = request.get('x-api-key');
    const cookies = (request.get('cookie') ?? '')
      .split(';')
      .map((value) => value.trim())
      .filter((value) => value.startsWith(`${authCookie}=`));
    const sources =
      Number(authorization !== undefined) +
      Number(apiKey !== undefined) +
      cookies.length;
    if (sources !== 1) throw new UnauthorizedException();

    if (apiKey !== undefined) {
      return this.identity.authenticateKey(apiKey);
    } else if (authorization !== undefined) {
      const bearer = /^Bearer ([\w.-]+)$/i.exec(authorization)?.[1];
      if (!bearer) throw new UnauthorizedException();
      return this.identity.authenticateJwt(bearer);
    } else {
      const principal = await this.identity.authenticateJwt(
        cookies[0].slice(authCookie.length + 1),
      );
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        this.identity.assertTrustedOrigin(request.get('origin'));
      }
      return principal;
    }
  }
}

interface AccessRule {
  roles?: readonly Role[];
  scope?: Scope;
}

const accessRule = Symbol('relayAccessRule');
export const RequireAccess = (rule: AccessRule) =>
  SetMetadata(accessRule, rule);

export function assertAccess(principal: Principal, rule: AccessRule) {
  const allowed =
    principal.kind === 'user'
      ? (rule.roles?.includes(principal.role) ?? rule.scope === undefined)
      : rule.scope !== undefined && principal.scopes.includes(rule.scope);
  if (!allowed) throw new ForbiddenException();
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const principal = requirePrincipal(
      context.switchToHttp().getRequest<PrincipalRequest>(),
    );
    const rule = this.reflector.getAllAndOverride<AccessRule>(accessRule, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!rule) throw new ForbiddenException();
    assertAccess(principal, rule);
    return true;
  }
}

@Injectable()
export class TenantApiKeyGuard implements CanActivate {
  constructor(private readonly store: IdentityStore) {}

  /** Run before RBAC on object routes so a foreign ID cannot become a permissions oracle. */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PrincipalRequest>();
    const id = request.params.id;
    if (typeof id !== 'string' || !objectIdPattern.test(id)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
      });
    }
    await this.store.requireKey(requirePrincipal(request), id);
    return true;
  }
}
