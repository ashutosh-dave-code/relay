import {
  Controller,
  Get,
  HttpCode,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { IsIn, IsInt, Max, Min, ValidateIf } from 'class-validator';
import type { Response } from 'express';
import {
  invalidRequest,
  resourceId,
  tenantResourceGuard,
} from '../../http/tenant-resource.js';
import {
  AccessGuard,
  IdentityGuard,
  RequireAccess,
  requirePrincipal,
} from '../../identity/identity.guards.js';
import type { PrincipalRequest } from '../../identity/identity.guards.js';
import { maxCsvBytes, maxCsvRows } from './contact-csv.js';
import { ContactImportQueue } from './contact-import.queue.js';
import {
  ContactImportStore,
  importOutcomes,
  presentImport,
} from './contact-import.store.js';

class ImportReportDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @ValidateIf((_, value: unknown) => value !== undefined)
  limit?: number;

  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(maxCsvRows + 1)
  @ValidateIf((_, value: unknown) => value !== undefined)
  cursor?: number;

  @IsIn(importOutcomes)
  @ValidateIf((_, value: unknown) => value !== undefined)
  outcome?: (typeof importOutcomes)[number];
}

const read = RequireAccess({
  roles: ['org_admin', 'org_member'],
  scope: 'contacts:read',
});
const write = RequireAccess({
  roles: ['org_admin', 'org_member'],
  scope: 'contacts:write',
});
const guard = tenantResourceGuard(ContactImportStore);

@Controller('contact-imports')
export class ContactImportController {
  constructor(
    private readonly store: ContactImportStore,
    private readonly queue: ContactImportQueue,
  ) {}

  @Post()
  @HttpCode(202)
  @UseGuards(IdentityGuard, AccessGuard)
  @write
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: maxCsvBytes + 1, files: 1, fields: 0 },
    }),
  )
  async upload(
    @Req() req: PrincipalRequest,
    @UploadedFile()
    file: { originalname: string; buffer: Buffer; size: number } | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!file || !/\.csv$/i.test(file.originalname) || !file.size) {
      throw invalidRequest(
        'INVALID_CSV',
        'Upload one nonempty .csv file using the file field',
      );
    }
    if (file.size > maxCsvBytes) throw new PayloadTooLargeException();
    let csv: string;
    try {
      csv = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
    } catch {
      throw invalidRequest('INVALID_CSV', 'CSV must be UTF-8');
    }
    const job = await this.store.stage(requirePrincipal(req), csv);
    const id = job._id.toHexString();
    // The durable record is also the outbox. A worker republishes it if Redis is temporarily unavailable.
    void this.queue.publish(id).catch(() => undefined);
    response.setHeader('Location', `/api/v1/contact-imports/${id}`);
    return { data: presentImport(job) };
  }

  @Get(':id')
  @UseGuards(IdentityGuard, guard, AccessGuard)
  @read
  async status(@Req() req: PrincipalRequest, @Param('id') id: string) {
    return {
      data: presentImport(
        await this.store.require(requirePrincipal(req), resourceId(id)),
      ),
    };
  }

  @Get(':id/report')
  @UseGuards(IdentityGuard, guard, AccessGuard)
  @read
  report(
    @Req() req: PrincipalRequest,
    @Param('id') id: string,
    @Query() query: ImportReportDto,
  ) {
    return this.store.report(
      requirePrincipal(req),
      resourceId(id),
      query.limit ?? 25,
      query.cursor ?? 0,
      query.outcome,
    );
  }
}
