import { Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';

const codes: Partial<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};

export function errorBody(exception: unknown, status: number) {
  let code = codes[status] ?? HttpStatus[status] ?? 'HTTP_ERROR';
  let message = code.replaceAll('_', ' ').toLowerCase();
  message = message.charAt(0).toUpperCase() + message.slice(1);

  // 5xx exception details may contain credentials, database errors or request data.
  if (status === 503) message = 'Service temporarily unavailable';
  if (status >= 500 && status !== 503) message = 'Internal server error';
  if (status < 500 && exception instanceof HttpException) {
    const response = exception.getResponse();
    if (
      typeof response !== 'string' &&
      'code' in response &&
      typeof response.code === 'string'
    ) {
      code = response.code;
      if ('message' in response && typeof response.message === 'string')
        message = response.message;
    }
  }
  return { error: { code, message } };
}

@Catch()
export class ApiExceptionFilter extends BaseExceptionFilter<unknown> {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const adapter = this.adapterHost.httpAdapter;
    const response = host.switchToHttp().getResponse<unknown>();
    if (adapter.isHeadersSent(response)) {
      adapter.end(response);
      return;
    }
    let status = 500;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
    } else if (this.isHttpError(exception)) {
      status = exception.statusCode;
    }
    if (status >= 500)
      this.logger.error(`HTTP request failed with status ${status}`);
    adapter.reply(response, errorBody(exception, status), status);
  }
}
