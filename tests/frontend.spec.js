// Frontend behaviour tests with static files and a mocked API (no running stack required).
const { test, expect } = require('@playwright/test');
const path = require('path');

const ORIGIN = 'http://tel.test';
const FRONTEND = path.join(__dirname, '..', 'frontend');
const OPERATION = { id: 1, number: '2026-001', title: 'Unwetter', status: 'active' };

async function serve(page, handleApi) {
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort();
        if (url.pathname.startsWith('/api/')) return handleApi(route, url);
        return route.fulfill({ path: path.join(FRONTEND, url.pathname) });
    });
}

function mockWriteApi(state) {
    return (route, url) => {
        const request = route.request();
        if (request.method() === 'POST') {
            const key = request.headers()['x-internal-api-key'];
            state.keys.push(key);
            if (key !== state.validKey) {
                return route.fulfill({ status: 401, json: { error: { code: 'unauthorized', message: 'Invalid or missing internal API key' } } });
            }
            state.bodies.push(request.postDataJSON());
            return route.fulfill({ status: 201, json: OPERATION });
        }
        return route.fulfill({ contentType: 'application/json', body: url.pathname.endsWith('/active') ? 'null' : '[]' });
    };
}

async function submitOperation(page) {
    await page.goto(`${ORIGIN}/index.html`);
    await page.getByTestId('new-operation').click();
    await page.locator('#operationTitle').fill('Unwetter');
    await page.locator('#operationForm button[type="submit"]').click();
}

test('asks for the internal API key on the first write and retries', async ({ page }) => {
    const state = { validKey: 'secret', keys: [], bodies: [] };
    await serve(page, mockWriteApi(state));
    await submitOperation(page);

    const dialog = page.locator('#internalApiKeyDialog');
    await dialog.locator('input').fill('wrong');
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await dialog.locator('input').fill('secret');
    await dialog.getByRole('button', { name: 'Speichern' }).click();

    await expect(dialog).toHaveCount(0);
    await expect.poll(() => state.bodies.length).toBe(1);
    expect(state.bodies[0].title).toBe('Unwetter');
    expect(state.keys).toEqual([undefined, 'wrong', 'secret']);
    expect(await page.evaluate(() => localStorage.getItem('TEL_INTERNAL_API_KEY'))).toBe('secret');
});

test('cancelling the key dialog reports the error and stores nothing', async ({ page }) => {
    const state = { validKey: 'secret', keys: [], bodies: [] };
    await serve(page, mockWriteApi(state));
    await submitOperation(page);

    await page.locator('#internalApiKeyDialog').getByRole('button', { name: 'Abbrechen' }).click();
    await expect(page.locator('#globalError')).toContainText('Invalid or missing internal API key');
    expect(state.keys).toEqual([undefined]);
    expect(await page.evaluate(() => localStorage.getItem('TEL_INTERNAL_API_KEY'))).toBeNull();
});

for (const view of [
    { file: 'map.html', target: '#deployedVehicles' },
    { file: 'dashboard.html', target: '.dashboard-content' },
]) {
    test(`${view.file} refreshes when assigned vehicles are swapped`, async ({ page }) => {
        const vehicle = (id) => ({ id, callsign: `Florian ${id}`, vehicle_type: 'LF', crew_count: 6, status: 'available', location_id: 1, location_name: 'Wache' });
        const assignment = {
            id: 1, number: '2026-001-001', title: 'Baum auf Straße', status: 'assigned', latitude: 50.8, longitude: 9.2,
            vehicles: ['Florian 1'], vehicle_ids: [1], vehicle_count: 1,
        };
        await serve(page, (route, url) => {
            if (url.pathname.endsWith('/active')) return route.fulfill({ json: OPERATION });
            if (url.pathname.includes('/assignments')) return route.fulfill({ json: [assignment] });
            return route.fulfill({ json: [vehicle(1), vehicle(2)] });
        });
        await page.goto(`${ORIGIN}/${view.file}`);
        const target = page.locator(view.target);
        await expect(target).toContainText('Florian 1');
        const before = await target.innerText();

        Object.assign(assignment, { vehicles: ['Florian 2'], vehicle_ids: [2] });
        await expect.poll(() => target.innerText(), { timeout: 10000 }).not.toBe(before);
        await expect(target).toContainText('Florian 2');
    });
}
