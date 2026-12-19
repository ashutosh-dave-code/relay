function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function connectionUrl(
  env: NodeJS.ProcessEnv,
  name: string,
  protocols: readonly string[],
): string {
  const value = required(env, name);
  if (!protocols.some((protocol) => value.startsWith(protocol))) {
    throw new Error(`${name} has an invalid connection scheme`);
  }
  return value;
}

function parseOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('CORS_ORIGINS must contain exact HTTP(S) origins');
  }
  if (!['http:', 'https:'].includes(url.protocol) || value !== url.origin) {
    throw new Error('CORS_ORIGINS must contain exact HTTP(S) origins');
  }
  return url.origin;
}

export class RuntimeConfig {
  readonly mongoUri: string;
  readonly redisUrl: string;
  readonly queuePrefix: string;

  constructor(env: NodeJS.ProcessEnv) {
    this.mongoUri = connectionUrl(env, 'MONGODB_URI', [
      'mongodb://',
      'mongodb+srv://',
    ]);
    this.redisUrl = connectionUrl(env, 'REDIS_URL', ['redis://', 'rediss://']);
    this.queuePrefix = env.BULLMQ_PREFIX?.trim() ?? 'relay';
    if (!/^[a-zA-Z0-9_-]+$/.test(this.queuePrefix)) {
      throw new Error(
        'BULLMQ_PREFIX must contain only letters, digits, underscores, or hyphens',
      );
    }
  }
}

export function readHttpConfig(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  const corsOrigins = (env.CORS_ORIGINS ?? 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map(parseOrigin);
  return { port, corsOrigins };
}
