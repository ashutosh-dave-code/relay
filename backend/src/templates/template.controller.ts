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
  IsObject,
  IsString,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';
import {
  ContactValidationError,
  variableValues,
} from '../contacts/contact-data.js';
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
import { renderTemplate, templateVariables } from './template-render.js';
import { presentTemplate, TemplateStore } from './template.store.js';

class CreateTemplateDto {
  @IsString()
  @Length(1, 120)
  @Matches(/\S/)
  name: string;

  @IsString()
  @Length(1, 5000)
  body: string;
}

class UpdateTemplateDto {
  @IsString()
  @Length(1, 120)
  @Matches(/\S/)
  @ValidateIf((_, value: unknown) => value !== undefined)
  name?: string;

  @IsString()
  @Length(1, 5000)
  @ValidateIf((_, value: unknown) => value !== undefined)
  body?: string;
}

class PreviewDto {
  @IsString()
  @Length(1, 5000)
  body: string;

  @IsObject()
  variables: Record<string, unknown>;
}

const guard = tenantResourceGuard(TemplateStore);
const read = RequireAccess({
  roles: ['org_admin', 'org_member'],
  scope: 'templates:read',
});
const write = RequireAccess({
  roles: ['org_admin', 'org_member'],
  scope: 'templates:write',
});

function check<T>(validate: () => T): T {
  try {
    return validate();
  } catch (error) {
    if (error instanceof ContactValidationError)
      throw invalidRequest('INVALID_TEMPLATE', error.message);
    throw error;
  }
}

@Controller('templates')
export class TemplateController {
  constructor(private readonly store: TemplateStore) {}

  @Get()
  @UseGuards(IdentityGuard, AccessGuard)
  @read
  list(@Req() req: PrincipalRequest, @Query() query: RecordPageDto) {
    return this.store.list(
      requirePrincipal(req),
      query.limit ?? 25,
      query.cursor,
    );
  }

  @Post()
  @UseGuards(IdentityGuard, AccessGuard)
  @write
  async create(@Req() req: PrincipalRequest, @Body() data: CreateTemplateDto) {
    check(() => templateVariables(data.body));
    const template = await this.store.create(requirePrincipal(req), {
      name: data.name.trim(),
      body: data.body,
    });
    return { data: presentTemplate(template) };
  }

  @Post('preview')
  @HttpCode(200)
  @UseGuards(IdentityGuard, AccessGuard)
  @write
  preview(@Body() data: PreviewDto) {
    return {
      data: check(() =>
        renderTemplate(data.body, variableValues(data.variables)),
      ),
    };
  }

  @Get(':id')
  @UseGuards(IdentityGuard, guard, AccessGuard)
  @read
  async get(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentTemplate(
        await this.store.require(requirePrincipal(req), resourceId(id)),
      ),
    };
  }

  @Patch(':id')
  @UseGuards(IdentityGuard, guard, AccessGuard)
  @write
  async update(
    @Req() req: PrincipalRequest,
    @Param('id') id: string,
    @Body() data: UpdateTemplateDto,
  ) {
    const { name, body } = data;
    if (name === undefined && body === undefined) throw invalidRequest();
    if (body !== undefined) check(() => templateVariables(body));
    const template = await this.store.update(
      requirePrincipal(req),
      resourceId(id),
      {
        ...(name !== undefined && { name: name.trim() }),
        ...(body !== undefined && { body }),
      },
    );
    return { data: presentTemplate(template) };
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(IdentityGuard, guard, AccessGuard)
  @write
  delete(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return this.store.delete(requirePrincipal(req), resourceId(id));
  }
}
