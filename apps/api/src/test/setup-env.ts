import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRootEnv } from '../config/env';

loadRootEnv();
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set. Run `pnpm db:setup`.');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.OTP_DEV_ECHO = 'true';
process.env.OTP_MAX_PER_IP_PER_HOUR = '100000';
process.env.RATE_LIMIT_PER_MINUTE = '100000';
process.env.SMS_DRIVER = 'console';
process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_DIR = mkdtempSync(join(tmpdir(), 'td-storage-'));
