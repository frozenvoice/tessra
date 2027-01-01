import { defineConfig } from '@playwright/test';
import * as path from 'path';

// V3 홍보 영상에 쓸 실제 VS Code 화면을 녹화한다. E2E 묶음에는 들어가지 않는다.
export default defineConfig({
  testDir: __dirname,
  testMatch: /.*\.capture\.ts$/,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  outputDir: path.join(__dirname, '..', '.capture', 'test-results'),
});
