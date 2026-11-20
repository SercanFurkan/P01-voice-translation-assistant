import { afterAll } from 'vitest';
import { cleanupTmpDirs } from './helpers/tmp';

afterAll(() => cleanupTmpDirs());
