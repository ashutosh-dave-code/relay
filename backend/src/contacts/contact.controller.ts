import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  IsArray,
  IsObject,
  IsString,
  Length,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  invalidRequest,
  RecordPageDto,
  resourceId,
  tenantResourceGuard,
} from '../http/tenant-resource.js';
import {
  AccessGuard,
  IdentityGuard,
  RequireAccess,
  requirePrincipal,
} from '../identity/identity.guards.js';
import type { PrincipalRequest } from '../identity/identity.guards.js';
import {
  ContactValidationError,
  normalizeContact,
  normalizeTag,
} from './contact-data.js';
import { ContactStore, presentContact } from './contact.store.js';

class ContactFieldsDto {
  @IsString()
  @MaxLength(254)
  @ValidateIf((_, value: unknown) => value !== undefined && value !== null)
  email?: string | null;

  @IsString()
  @MaxLength(40)
  @ValidateIf((_, value: unknown) => value !== undefined && value !== null)
  phone?: string | null;

  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @ValidateIf((_, value: unknown) => value !== undefined)
  tags?: string[];

  @IsObject()
  @ValidateIf((_, value: unknown) => value !== undefined)
  attributes?: Record<string, unknown>;
}

class CreateContactDto extends ContactFieldsDto {
  @IsString()
  @Length(1, 120)
  name: string;
}

class UpdateContactDto extends ContactFieldsDto {
  @IsString()
  @Length(1, 120)
  @ValidateIf((_, value: unknown) => value !== undefined)
  name?: string;
}

class ContactPageDto extends RecordPageDto {
  @IsString()
  @Length(1, 64)
  @ValidateIf((_, value: unknown) => value !== undefined)
  tag?: string;
}

const contactGuard = tenantResourceGuard(ContactStore);
const read = RequireAccess({
  roles: ['org_admin', 'org_member'],
  scope: 'contacts:read',
});
const write = RequireAccess({
  roles: ['org_admin', 'org_member'],
  scope: 'contacts:write',
});

function check<T>(validate: () => T): T {
  try {
    return validate();
  } catch (error) {
    if (error instanceof ContactValidationError)
      throw invalidRequest('INVALID_CONTACT', error.message);
    throw error;
  }
}

@Controller('contacts')
export class ContactController {
  constructor(private readonly store: ContactStore) {}

  @Get()
  @UseGuards(IdentityGuard, AccessGuard)
  @read
  list(@Req() req: PrincipalRequest, @Query() query: ContactPageDto) {
    const tag =
      query.tag === undefined
        ? undefined
        : check(() => normalizeTag(query.tag ?? ''));
    return this.store.list(
      requirePrincipal(req),
      query.limit ?? 25,
      query.cursor,
      tag,
    );
  }

  @Post()
  @UseGuards(IdentityGuard, AccessGuard)
  @write
  async create(@Req() req: PrincipalRequest, @Body() data: CreateContactDto) {
    return {
      data: presentContact(
        await this.store.create(
          requirePrincipal(req),
          check(() => normalizeContact(data)),
        ),
      ),
    };
  }

  @Get(':id')
  @UseGuards(IdentityGuard, contactGuard, AccessGuard)
  @read
  async get(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentContact(
        await this.store.require(requirePrincipal(req), resourceId(id)),
      ),
    };
  }

  @Patch(':id')
  @UseGuards(IdentityGuard, contactGuard, AccessGuard)
  @write
  async update(
    @Req() req: PrincipalRequest,
    @Param('id') id: string,
    @Body() data: UpdateContactDto,
  ) {
    if (!Object.values(data).some((value) => value !== undefined))
      throw invalidRequest();
    const principal = requirePrincipal(req);
    const objectId = resourceId(id);
    const current = await this.store.require(principal, objectId);
    const normalized = check(() =>
      normalizeContact({
        name: data.name ?? current.name,
        email: data.email === undefined ? current.emailNormalized : data.email,
        phone: data.phone === undefined ? current.phoneE164 : data.phone,
        tags: data.tags ?? current.tags,
        attributes: data.attributes ?? current.attributes,
      }),
    );
    return {
      data: presentContact(
        await this.store.update(
          principal,
          objectId,
          current.admissionVersion,
          normalized,
        ),
      ),
    };
  }

  @Post(':id/opt-out')
  @HttpCode(200)
  @UseGuards(IdentityGuard, contactGuard, AccessGuard)
  @write
  async optOut(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentContact(
        await this.store.optOut(requirePrincipal(req), resourceId(id)),
      ),
    };
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(IdentityGuard, contactGuard, AccessGuard)
  @write
  delete(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return this.store.delete(requirePrincipal(req), resourceId(id));
  }
}
