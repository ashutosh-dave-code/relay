import { NestFactory } from '@nestjs/core';
import { ApiModule } from './api.module.js';
import { configureHttp } from './http/configure-http.js';
import { readHttpConfig } from './infrastructure/runtime-config.js';

async function bootstrap() {
  const config = readHttpConfig(process.env);
  const app = await NestFactory.create(ApiModule);
  configureHttp(app, config.corsOrigins);
  app.enableShutdownHooks();
  await app.listen(config.port, '0.0.0.0');
}
await bootstrap();
