/*
 * PAYING FOR ONE HOUSE ON A SHARED ACCOUNT ([[MON-87]])
 *
 * Addie, 2026-12-11: "some people share an account but sometimes they pay for both
 * houses and sometimes they pay seperatley. How do we get this to work with pay pal?"
 *
 * The account keeps one bill. The portal offers "Everything owing" and one button per
 * house, and a one-house payment sends the HOUSE to paypalCreateOrder — never an
 * amount. The server works the house's share out (houseBalancesServer, held identical
 * to the office copy by money-parity.test.js). This spec drives the page: that the
 * buttons appear, that picking one changes what the page says it will charge, and that
 * the order asks for that house and nothing else.
 */

const { test, expect } = require('@playwright/test');
const { installFirebaseStub } = require('./firebase-stub');
const { CUSTOMERS, INVOICES } = require('./fixtures');

const CUST = CUSTOMERS.standard;
const PAYPAL = { settings: { main: { paymentProvider: 'both', paypalClientId: 'test-client-id-not-a-real-one' } } };

/* Dana's own bill ($450, $200 paid) shared with a second house. The two dues add up to
   the $250 left on the account, as houseBalances always makes them. */
function twoHouses(extra) {
  const inv = JSON.parse(JSON.stringify(INVOICES[CUST.invoiceKey]));
  inv.__houses = [
    { id: 'cust-standard', name: 'Dana Petersen', address: '742 Evergreen Ln', housePrice: 300, houseCharge: 300, houseDue: 150 },
    { id: 'cust-second', name: 'Lacey Petersen', address: '9 Oak Ave', housePrice: 150, houseCharge: 150, houseDue: 100 }
  ];
  Object.assign(inv, extra || {});
  return Object.assign({ invoices: { [CUST.invoiceKey]: inv } }, PAYPAL);
}

async function openPortal(page, overrides) {
  const stub = await installFirebaseStub(page, overrides);
  await page.goto(`/index.html#/payment?token=${CUST.token}`);
  await expect(page.locator('#portalTabsLayout')).toBeVisible({ timeout: 8000 });
  return stub;
}

test.describe('Paying for one house on a shared account', () => {
  test('a two-house account offers the whole account and each house on its own', async ({ page }) => {
    const stub = await openPortal(page, twoHouses());
    const choice = page.locator('#invPayChoice');
    await expect(choice).toBeVisible();
    await expect(page.locator('#payChoiceAllAmt')).toHaveText('$250.00');
    await expect(choice.locator('[data-scope="house:cust-standard"]')).toContainText('$150.00');
    await expect(choice.locator('[data-scope="house:cust-second"]')).toContainText('Lacey Petersen');
    await expect(choice.locator('[data-scope="house:cust-second"]')).toContainText('$100.00');
    /* With nothing carried from last season, that button is not offered. */
    await expect(page.locator('#payChoiceArrearsBtn')).toBeHidden();
    /* The whole account is still the one picked to begin with. */
    await expect(choice.locator('[data-scope="all"]')).toHaveAttribute('aria-pressed', 'true');
    stub.assertNoRealCalls();
  });

  test('picking one house sends that house to the order — and no amount', async ({ page }) => {
    const stub = await openPortal(page, twoHouses());
    await page.locator('[data-scope="house:cust-second"]').click();
    await expect(page.locator('[data-scope="house:cust-second"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#tipBreakdownService')).toHaveText('$100.00');

    await page.waitForFunction(() => window.__HU_PAYPAL_OPTS__ && window.__HU_PAYPAL_OPTS__.createOrder);
    await page.evaluate(() => window.__HU_PAYPAL_OPTS__.createOrder());
    const calls = await stub.calls();
    const order = calls.filter(c => c.name === 'paypalCreateOrder').pop();
    expect(order).toBeTruthy();
    expect(order.payload.houseId).toBe('cust-second');
    expect(order.payload.payAll).toBe(false);
    /* ⛔ Never a figure — the server decides what a card is charged. */
    expect(Object.keys(order.payload).sort()).toEqual(['houseId', 'payAll', 'phone', 'tipAmount']);
    stub.assertNoRealCalls();
  });

  test('the whole account sends no house at all', async ({ page }) => {
    const stub = await openPortal(page, twoHouses());
    await page.waitForFunction(() => window.__HU_PAYPAL_OPTS__ && window.__HU_PAYPAL_OPTS__.createOrder);
    await page.evaluate(() => window.__HU_PAYPAL_OPTS__.createOrder());
    const order = (await stub.calls()).filter(c => c.name === 'paypalCreateOrder').pop();
    expect(order.payload.houseId).toBeUndefined();
    expect(order.payload.payAll).toBe(true);
    stub.assertNoRealCalls();
  });

  test('a house already paid gets no button of its own', async ({ page }) => {
    const over = twoHouses();
    const inv = over.invoices[CUST.invoiceKey];
    inv.__houses[1].houseDue = 0;
    inv.__houses[0].houseDue = 250;
    const stub = await openPortal(page, over);
    /* One house left owing is the whole account — nothing to choose between. */
    await expect(page.locator('#payChoiceHouses [data-scope^="house:"]')).toHaveCount(0);
    stub.assertNoRealCalls();
  });
});

/* ---- A HOUSE ON SOMEBODY ELSE'S ACCOUNT ([[MON-91]]) ----
   Addie: "if there account is attached to another account they can get in to just pay for
   there house but not see everyone elses info". The server sends this house alone, with
   attachedTo naming the payer's bill; the page must say so, show no other house, and pay
   that house's share of THAT bill. */
test.describe('A house on somebody else\'s account', () => {
  function attached() {
    const inv = JSON.parse(JSON.stringify(INVOICES[CUST.invoiceKey]));
    Object.assign(inv, { install: 315, removal: 0, changeFees: 0, credits: 0, deposit: 0,
      __attachedTo: { key: '8015559999', houseId: 'cust-standard' } });
    return Object.assign({ invoices: { [CUST.invoiceKey]: inv } }, PAYPAL);
  }
  test('it says the house is on a shared account and lists nobody else', async ({ page }) => {
    const stub = await openPortal(page, attached());
    await expect(page.locator('#invHouses')).toContainText('Your house is on a shared account');
    await expect(page.locator('#invHouses')).not.toContainText('Who this bill covers');
    await expect(page.locator('#invAmount')).toHaveText('$315.00');
    await expect(page.locator('#payChoiceHouses [data-scope^="house:"]')).toHaveCount(0);
    stub.assertNoRealCalls();
  });
  test('paying pays this house on the payer\'s bill, never the whole account', async ({ page }) => {
    const stub = await openPortal(page, attached());
    await page.waitForFunction(() => window.__HU_PAYPAL_OPTS__ && window.__HU_PAYPAL_OPTS__.createOrder);
    await page.evaluate(() => window.__HU_PAYPAL_OPTS__.createOrder());
    const order = (await stub.calls()).filter(c => c.name === 'paypalCreateOrder').pop();
    expect(order).toBeTruthy();
    expect(order.payload.phone).toBe('8015559999');
    expect(order.payload.houseId).toBe('cust-standard');
    expect(order.payload.payAll).toBe(false);
    stub.assertNoRealCalls();
  });
});
