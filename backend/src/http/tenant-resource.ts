import { BadRequestException, Inject, Injectable, mixin } from '@nestjs/common';
import type { CanActivate, ExecutionContext, Type } from '@nestjs/common';
import { Type as NumericType } from 'class-transformer';
import { IsInt, IsMongoId, Max, Min, ValidateIf } from 'class-validator';
import { Types } from 'mongoose';
import type { Principal } from '../identity/identity.js';
import { requirePrincipal } from '../identity/identity.guards.js';
import type { PrincipalRequest } from '../identity/identity.guards.js';
import { objectIdPattern } from '../identity/identity.service.js';

export function invalidRequest(
  code = 'VALIDATION_ERROR',
  message = 'Request validation failed',
) {
  return new BadRequestException({ code, message });
}

export function resourceId(value: unknown): Types.ObjectId {
  if (typeof value !== 'string' || !objectIdPattern.test(value))
    throw invalidRequest();
  return new Types.ObjectId(value);
}

interface TenantReader {
  require(principal: Principal, id: Types.ObjectId): Promise<unknown>;
}

/** Run after authentication and before permissions so foreign IDs always look absent. */
export function tenantResourceGuard(
  store: Type<TenantReader>,
): Type<CanActivate> {
  @Injectable()
  class TenantGuard implements CanActivate {
    constructor(@Inject(store) private readonly reader: TenantReader) {}

    async canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<PrincipalRequest>();
      await this.reader.require(
        requirePrincipal(req),
        resourceId(req.params.id),
      );
      return true;
    }
  }
  return mixin(TenantGuard);
}

export class RecordPageDto {
  @NumericType(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @ValidateIf((_, value: unknown) => value !== undefined)
  limit?: number;

  @IsMongoId()
  @ValidateIf((_, value: unknown) => value !== undefined)
  cursor?: string;
}
