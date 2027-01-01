import type { SecretBox } from '../crypto.js';
import type { Db } from '../db.js';

export interface RouteContext {
  db: Db;
  box: SecretBox;
  aiTimeoutMs: number;
}
