import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const workerHeartbeatPath = join(tmpdir(), 'relay-worker.health');
export const workerHeartbeatIntervalMs = 4000;
export const workerHeartbeatMaxAgeMs = 15000;
