// @ts-check
const { test, expect, request } = require('@playwright/test');

const DOSSIER_ID = 'd880626b-c1fc-47dc-8fda-70f1fc1b935e';

test('GET / redirige vers /dashboard-frontend.html (302)', async ({ request }) => {
  const res = await request.get('/', { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers()['location']).toContain('dashboard-frontend.html');
});

test('/dashboard-frontend.html charge sans erreur JS console', async ({ page }) => {
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(err.message));

  const res = await page.goto('/dashboard-frontend.html');
  expect(res.status()).toBe(200);
  await page.waitForLoadState('domcontentloaded');

  expect(errors).toEqual([]);
});

test(`/api/mvp2/dossier/${DOSSIER_ID}/timeline retourne { events: [...] } avec au moins 1 event`, async ({ request }) => {
  const res = await request.get(`/api/mvp2/dossier/${DOSSIER_ID}/timeline`);
  expect(res.status()).toBe(200);

  const body = await res.json();
  expect(body).toHaveProperty('events');
  expect(Array.isArray(body.events)).toBe(true);
  expect(body.events.length).toBeGreaterThanOrEqual(1);
});

test('/landing charge sans erreur JS console', async ({ page }) => {
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(err.message));

  const res = await page.goto('/landing');
  expect(res.status()).toBe(200);
  await page.waitForLoadState('domcontentloaded');

  expect(errors).toEqual([]);
});
