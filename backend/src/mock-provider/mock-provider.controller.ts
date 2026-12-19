import { timingSafeEqual } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Post,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { IsString, Length, Matches } from 'class-validator';
import type { Request, Response } from 'express';
import { invalidRequest } from '../http/tenant-resource.js';
import { MockProviderService } from './mock-provider.service.js';
import { providerKeyPattern } from './provider-attempt.js';

class SendProviderDto {
  @IsString()
  @Length(1, 254)
  @Matches(/\S/)
  to: string;

  @IsString()
  @Length(1, 20000)
  @Matches(/\S/)
  body: string;
}

@Injectable()
export class InternalProviderGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const token = process.env.MOCK_PROVIDER_TOKEN;
    if (!token || Buffer.byteLength(token) < 32 || /\s/.test(token))
      throw new ServiceUnavailableException();
    const auth = context
      .switchToHttp()
      .getRequest<Request>()
      .get('authorization');
    const supplied = Buffer.from(
      /^Bearer ([^\s,]+)$/i.exec(auth ?? '')?.[1] ?? '',
    );
    const expected = Buffer.from(token);
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      throw new UnauthorizedException();
    return true;
  }
}

@Controller({ path: 'mock-provider', version: VERSION_NEUTRAL })
@UseGuards(InternalProviderGuard)
export class MockProviderController {
  constructor(private readonly provider: MockProviderService) {}

  @Post('send')
  @HttpCode(200)
  async send(
    @Body() message: SendProviderDto,
    @Headers('idempotency-key') key: string | undefined,
    @Headers('x-relay-dispatch-token') dispatchToken: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!key || !providerKeyPattern.test(key)) {
      throw invalidRequest(
        'INVALID_IDEMPOTENCY_KEY',
        'Supply a valid Idempotency-Key header',
      );
    }
    const result = await this.provider.send(key, message, dispatchToken);
    if (
      result === 'global-limit' ||
      result === 'throttled' ||
      result === 'plan-limit'
    ) {
      const code =
        result === 'global-limit'
          ? 'PROVIDER_RATE_LIMITED'
          : result === 'plan-limit'
            ? 'PLAN_RATE_LIMITED'
            : 'PROVIDER_THROTTLED';
      const seconds = result === 'plan-limit' ? 1 : 2;
      response.setHeader('Retry-After', String(seconds));
      throw new HttpException(
        { code, message: `Retry after ${seconds} seconds` },
        429,
      );
    }
    if (result === 'failed') throw new InternalServerErrorException();
    // The initial slow call may time out. Its committed receipt already exists,
    // and a replay returns the same acceptance without repeating the wait.
    if (result === 'delayed') await setTimeout(10_000);
    return { data: { accepted: true } };
  }

  @Get('stats')
  async stats() {
    return { data: await this.provider.stats() };
  }
}
