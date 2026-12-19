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
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsMongoId,
  IsObject,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  ContactValidationError,
  normalizeTag,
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
import type { CampaignState, DraftFields } from './campaign-models.js';
import { campaignStates } from './campaign-models.js';
import { CampaignStore, presentCampaign } from './campaign.store.js';
import { DeliveryStore } from './delivery.store.js';
import { OperatorMetricsStore } from './operator-metrics.store.js';

class OptionalDraftDto {
  @IsString()
  @Length(1, 120)
  @Matches(/\S/)
  @ValidateIf((_, value: unknown) => value !== undefined)
  name?: string;

  @IsMongoId()
  @ValidateIf((_, value: unknown) => value !== undefined)
  templateId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @ValidateIf((_, value: unknown) => value !== undefined)
  tags?: string[];

  @IsObject()
  @ValidateIf((_, value: unknown) => value !== undefined)
  variables?: Record<string, unknown>;
}

class LaunchDto {
  @IsISO8601({ strict: true })
  @Matches(/T.+(?:Z|[+-]\d\d:\d\d)$/i)
  @ValidateIf((_, value: unknown) => value !== undefined)
  scheduledAt?: string;
}

class CampaignPageDto extends RecordPageDto {
  @IsIn(campaignStates)
  @ValidateIf((_, value: unknown) => value !== undefined)
  status?: CampaignState;
}

function draftPatch(body: OptionalDraftDto): Partial<DraftFields> {
  try {
    return {
      ...(body.name !== undefined && { name: body.name.trim() }),
      ...(body.templateId !== undefined && {
        templateId: resourceId(body.templateId),
      }),
      ...(body.tags !== undefined && {
        tags: [...new Set(body.tags.map(normalizeTag))],
      }),
      ...(body.variables !== undefined && {
        variables: variableValues(body.variables),
      }),
    };
  } catch (error) {
    if (error instanceof ContactValidationError)
      throw invalidRequest('INVALID_CAMPAIGN', error.message);
    throw error;
  }
}

export const campaignReadAccess = {
  roles: ['org_admin', 'org_member'],
  scope: 'campaigns:read',
} as const;
const read = RequireAccess(campaignReadAccess);
const write = RequireAccess({
  roles: ['org_admin', 'org_member'],
  scope: 'campaigns:write',
});
const send = RequireAccess({ roles: ['org_admin'], scope: 'campaigns:send' });
const tenantGuard = tenantResourceGuard(CampaignStore);

@Controller('campaigns')
export class CampaignController {
  constructor(private readonly store: CampaignStore) {}

  @Get()
  @UseGuards(IdentityGuard, AccessGuard)
  @read
  list(@Req() req: PrincipalRequest, @Query() q: CampaignPageDto) {
    return this.store.list(
      requirePrincipal(req),
      q.limit ?? 25,
      q.cursor,
      q.status,
    );
  }

  @Post()
  @UseGuards(IdentityGuard, AccessGuard)
  @write
  async create(@Req() req: PrincipalRequest, @Body() body: OptionalDraftDto) {
    const { name, templateId, tags, variables = {} } = draftPatch(body);
    if (!name || !templateId || !tags?.length) throw invalidRequest();
    return {
      data: presentCampaign(
        await this.store.create(requirePrincipal(req), {
          name,
          templateId,
          tags,
          variables,
        }),
      ),
    };
  }

  @Get(':id')
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @read
  async get(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentCampaign(
        await this.store.require(requirePrincipal(req), resourceId(id)),
      ),
    };
  }

  @Patch(':id')
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @write
  async patch(
    @Req() req: PrincipalRequest,
    @Param('id') id: string,
    @Body() body: OptionalDraftDto,
  ) {
    const patch = draftPatch(body);
    if (!Object.keys(patch).length) throw invalidRequest();
    return {
      data: presentCampaign(
        await this.store.patch(requirePrincipal(req), resourceId(id), patch),
      ),
    };
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @write
  delete(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return this.store.delete(requirePrincipal(req), resourceId(id));
  }

  @Post(':id/launch')
  @HttpCode(202)
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @send
  async launch(
    @Req() req: PrincipalRequest,
    @Param('id') id: string,
    @Body() body: LaunchDto,
  ) {
    return {
      data: presentCampaign(
        await this.store.launch(
          requirePrincipal(req),
          resourceId(id),
          body?.scheduledAt ? new Date(body.scheduledAt) : null,
        ),
      ),
    };
  }

  @Post(':id/pause')
  @HttpCode(200)
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @send
  async pause(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentCampaign(
        await this.store.control(
          requirePrincipal(req),
          resourceId(id),
          'pause',
        ),
      ),
    };
  }

  @Post(':id/resume')
  @HttpCode(200)
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @send
  async resume(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentCampaign(
        await this.store.control(
          requirePrincipal(req),
          resourceId(id),
          'resume',
        ),
      ),
    };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @send
  async cancel(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentCampaign(
        await this.store.control(
          requirePrincipal(req),
          resourceId(id),
          'cancel',
        ),
      ),
    };
  }

  @Get(':id/progress')
  @UseGuards(IdentityGuard, tenantGuard, AccessGuard)
  @read
  async progress(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: await this.store.progress(requirePrincipal(req), resourceId(id)),
    };
  }
}

@Controller('operator/organisations')
@UseGuards(IdentityGuard, AccessGuard)
@RequireAccess({ roles: ['platform_operator'] })
export class OrganisationDeliveryController {
  constructor(
    private readonly store: DeliveryStore,
    private readonly metrics: OperatorMetricsStore,
  ) {}

  @Get()
  list(@Query() query: RecordPageDto) {
    return this.metrics.list(query.limit ?? 25, query.cursor);
  }

  @Post(':id/pause')
  @HttpCode(200)
  async pause(@Param('id') id: string) {
    return {
      data: await this.store.setOrganisationPause(resourceId(id), true),
    };
  }

  @Post(':id/resume')
  @HttpCode(200)
  async resume(@Param('id') id: string) {
    return {
      data: await this.store.setOrganisationPause(resourceId(id), false),
    };
  }
}
