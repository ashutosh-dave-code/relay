import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { CookieOptions, Response } from 'express';
import { authCookie, accessTokenSeconds, scopes } from './identity.js';
import type { Scope } from './identity.js';
import {
  AccessGuard,
  IdentityGuard,
  RequireAccess,
  requirePrincipal,
  TenantApiKeyGuard,
} from './identity.guards.js';
import type { PrincipalRequest } from './identity.guards.js';
import { IdentityService } from './identity.service.js';
import { IdentityStore } from './identity.store.js';
import { demoAccounts, demoEnabled, demoOrganisation } from './demo-accounts.js';

class CredentialsDto {
  @IsString()
  @Length(1, 80)
  @Matches(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/)
  organisationSlug: string;

  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsString()
  @Length(1, 72)
  password: string;
}

class LoginDto extends CredentialsDto {
  @IsIn(['cookie', 'bearer'])
  @ValidateIf((_, value: unknown) => value !== undefined)
  mode?: 'cookie' | 'bearer';
}

class RegisterDto extends CredentialsDto {
  @IsString()
  @Length(1, 120)
  @Matches(/\S/)
  organisationName: string;
}

class IssueKeyDto {
  @IsString()
  @Length(1, 80)
  @Matches(/\S/)
  label: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(scopes.length)
  @ArrayUnique()
  @IsIn(scopes, { each: true })
  scopes: Scope[];
}

class KeyPageDto {
  @Matches(/^[A-Za-z0-9_-]{16}$/)
  @ValidateIf((_, value: unknown) => value !== undefined)
  cursor?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @ValidateIf((_, value: unknown) => value !== undefined)
  limit?: number;
}

@Controller('auth')
export class IdentityController {
  constructor(private readonly identity: IdentityService) {}

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.identity.cookieSecure,
      sameSite: 'lax',
      path: '/api/v1',
    };
  }

  private setSessionCookie(response: Response, token: string) {
    response.cookie(authCookie, token, {
      ...this.cookieOptions(),
      maxAge: accessTokenSeconds * 1000,
    });
  }

  @Get('demo')
  @Header('Cache-Control', 'no-store')
  demo() {
    return { data: demoEnabled() ? demoAccounts.map(account => ({
      ...account, organisationSlug: demoOrganisation.slug,
    })) : [] };
  }

  @Post('register')
  @Header('Cache-Control', 'no-store')
  async register(
    @Body() body: RegisterDto,
    @Req() req: PrincipalRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.identity.assertTrustedOrigin(req.get('origin'));
    try {
      const { token, profile } = await this.identity.register(body, req.ip ?? 'unknown');
      this.setSessionCookie(response, token);
      return { data: profile };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429)
        response.setHeader('Retry-After', '60');
      throw error;
    }
  }

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body() body: LoginDto,
    @Req() req: PrincipalRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (body.mode !== 'bearer')
      this.identity.assertTrustedOrigin(req.get('origin'));
    try {
      const { token, profile } = await this.identity.login(
        body.organisationSlug,
        body.email,
        body.password,
        req.ip ?? 'unknown',
      );
      if (body.mode === 'bearer')
        return { data: { ...profile, token, expiresIn: accessTokenSeconds } };
      this.setSessionCookie(response, token);
      return { data: profile };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) {
        response.setHeader('Retry-After', '60');
      }
      throw error;
    }
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  logout(
    @Req() req: PrincipalRequest,
    @Res({ passthrough: true }) response: Response,
  ): void {
    // Allow an expired cookie to be cleared, but never accept cross-origin logout.
    this.identity.assertTrustedOrigin(req.get('origin'));
    response.clearCookie(authCookie, this.cookieOptions());
  }

  @Get('me')
  @UseGuards(IdentityGuard, AccessGuard)
  @RequireAccess({})
  @Header('Cache-Control', 'no-store')
  async me(@Req() req: PrincipalRequest) {
    return { data: await this.identity.me(requirePrincipal(req)) };
  }
}

@Controller('api-keys')
@RequireAccess({ roles: ['org_admin'] })
export class ApiKeysController {
  constructor(
    private readonly identity: IdentityService,
    private readonly store: IdentityStore,
  ) {}

  @Post()
  @UseGuards(IdentityGuard, AccessGuard)
  @Header('Cache-Control', 'no-store')
  async issue(@Req() req: PrincipalRequest, @Body() body: IssueKeyDto) {
    return {
      data: await this.identity.issueKey(
        requirePrincipal(req),
        body.label.trim(),
        body.scopes,
      ),
    };
  }

  @Get()
  @UseGuards(IdentityGuard, AccessGuard)
  @Header('Cache-Control', 'no-store')
  list(@Req() req: PrincipalRequest, @Query() query: KeyPageDto) {
    return this.store.listKeys(
      requirePrincipal(req),
      query.limit ?? 25,
      query.cursor,
    );
  }

  @Delete(':id')
  @UseGuards(IdentityGuard, TenantApiKeyGuard, AccessGuard)
  @HttpCode(204)
  async revoke(
    @Req() req: PrincipalRequest,
    @Param('id') id: string,
  ): Promise<void> {
    await this.store.revokeKey(requirePrincipal(req), id);
  }
}
