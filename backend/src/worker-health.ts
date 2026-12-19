import { readFile, stat } from 'node:fs/promises';
import {
  workerHeartbeatMaxAgeMs,
  workerHeartbeatPath,
} from './infrastructure/worker-heartbeat.js';

try {
  const [file, contents] = await Promise.all([
    stat(workerHeartbeatPath),
    readFile(workerHeartbeatPath, 'utf8'),
  ]);
  if (
    !/^[1-9]\d*$/.test(contents) ||
    Date.now() - file.mtimeMs > workerHeartbeatMaxAgeMs
  ) {
    process.exitCode = 1;
  } else {
    process.kill(Number(contents), 0);
  }
} catch {
  process.exitCode = 1;
}
