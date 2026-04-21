// @ts-check
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.js',
  timeout: 15000,
  use: {
    baseURL: 'http://localhost:3000',
  },
  reporter: 'list',
});
