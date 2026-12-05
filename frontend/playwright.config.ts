import { defineConfig } from '@playwright/test';
const preview = process.env.INDEXROOM_TEST_URL;
export default defineConfig({
  testDir:'./e2e',
  use:{baseURL:preview || 'http://localhost:5173',channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL},
  webServer:preview ? undefined : {command:'npm run dev -- --host localhost',url:'http://localhost:5173',reuseExistingServer:true},
});
