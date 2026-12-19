import { Body, Controller, Post } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IsString } from 'class-validator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ApiModule } from '../src/api.module.js';
import { configureHttp } from '../src/http/configure-http.js';
import { InfrastructureConnections } from '../src/infrastructure/connections.js';
import { RuntimeConfig } from '../src/infrastructure/runtime-config.js';

class ProbeDto {
  @IsString()
  label: string;
}

@Controller('probe')
class ProbeController {
  @Post()
  probe(@Body() body: ProbeDto) {
    return body;
  }

  @Post('failure')
  fail() {
    throw new Error('Internal fixture detail');
  }
}

describe('HTTP infrastructure', () => {
  let app: INestApplication<App>;
  const isReady = vi.fn<() => Promise<boolean>>();

  beforeEach(async () => {
    isReady.mockResolvedValue(true);
    const module = await Test.createTestingModule({
      imports: [ApiModule],
      controllers: [ProbeController],
    })
      .overrideProvider(RuntimeConfig)
      .useValue({})
      .overrideProvider(InfrastructureConnections)
      .useValue({ isReady })
      .compile();
    app = module.createNestApplication();
    configureHttp(app, ['http://localhost:3000']);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('keeps the scaffold and probes on unversioned URLs and defaults API routes to v1', async () => {
    const http = request(app.getHttpServer());
    await http.get('/').expect(200, 'Hello World!');
    await http.get('/health').expect(200, { status: 'ok' });
    await http.get('/ready').expect(200, { status: 'ready' });
    await http
      .post('/api/v1/probe')
      .send({ label: 'ok' })
      .expect(201, { label: 'ok' });
    await http
      .post('/api/v2/probe')
      .send({ label: 'ok' })
      .expect(404, {
        error: { code: 'NOT_FOUND', message: 'Not found' },
      });
  });

  it('enforces DTO fields and maps parser failures into the same error contract', async () => {
    const http = request(app.getHttpServer());
    const validation = {
      error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
    };
    await http
      .post('/api/v1/probe')
      .send({ label: 'ok', extra: true })
      .expect(400, validation);
    await http.post('/api/v1/probe').send({ label: 1 }).expect(400, validation);
    await http
      .post('/api/v1/probe')
      .type('json')
      .send('{"label":')
      .expect(400, {
        error: { code: 'BAD_REQUEST', message: 'Bad request' },
      });
    await http
      .post('/api/v1/probe')
      .send({ label: 'x'.repeat(110_000) })
      .expect(413, {
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' },
      });
    await http.post('/api/v1/probe/failure').expect(500, {
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  });

  it('allows credentialed CORS only for explicit origins', async () => {
    const http = request(app.getHttpServer());
    await http
      .options('/api/v1/probe')
      .set('Origin', 'http://localhost:3000')
      .set('Access-Control-Request-Method', 'POST')
      .expect('Access-Control-Allow-Origin', 'http://localhost:3000')
      .expect('Access-Control-Allow-Credentials', 'true')
      .expect(204);
    const rejected = await http
      .get('/health')
      .set('Origin', 'https://example.invalid');
    expect(rejected.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('reports failed readiness without failing liveness', async () => {
    isReady.mockResolvedValue(false);
    const http = request(app.getHttpServer());
    await http.get('/health').expect(200);
    await http.get('/ready').expect(503, {
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service temporarily unavailable',
      },
    });
  });
});
