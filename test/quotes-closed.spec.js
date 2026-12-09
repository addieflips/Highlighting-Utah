/*
 * THE PUBLIC QUOTE FORM IS CLOSED UNTIL 1 OCTOBER 2027 ([[QT-66]], 2026-12-07)
 * ===========================================================================
 * Addie: "Can you cancel quoting on highlightingutah main website as well. And we'll
 * open it again on October 1".
 *
 * It is a DATE, not a switch, so these run the real page on both sides of it with the
 * browser clock frozen: the day it was closed, the last closed day, and the day it opens.
 * What is asserted is what a visitor SEES and what the page tries to SAVE — a source
 * match cannot tell a hidden form from one that only looks hidden.
 */

const { test, expect } = require('@playwright/test');
const { installFirebaseStub } = require('./firebase-stub');

async function openAt(page, when) {
  await page.clock.setFixedTime(new Date(when));
  const stub = await installFirebaseStub(page);
  return stub;
}

const quoteAdds = async stub =>
  (await stub.writes()).filter(w => w.op === 'add' && w.ref && /quotes/.test(JSON.stringify(w.ref))).length;

test.describe('The public quote form while quotes are closed', () => {
  test.describe.configure({ timeout: 60000 });

  test('on the day it was closed: the notice instead of the form, and the lead says so', async ({ page }) => {
    const stub = await openAt(page, '2026-12-07T10:00:00');
    await page.goto('/index.html#/quote');
    await expect(page.locator('#quoteClosedNote')).toBeVisible();
    await expect(page.locator('#quoteClosedNote')).toContainText('October 1');
    await expect(page.locator('#quoteForm')).toBeHidden();
    await expect(page.locator('#quotePageLead')).toContainText('October 1');
    /* A visitor already holding an account still has a way in. */
    await expect(page.locator('#quoteClosedNote a[href="#/payment"]')).toBeVisible();
    await stub.assertNoRealCalls();
  });

  test('every Get a Free Quote button says when quotes open instead', async ({ page }) => {
    const stub = await openAt(page, '2026-12-07T10:00:00');
    await page.goto('/index.html#/');
    const labels = await page.locator('a.btn[href="#/quote"]').allTextContents();
    expect(labels.length).toBeGreaterThan(0);
    for (const t of labels) expect(t.trim()).toBe('Quotes open Oct 1');
    await stub.assertNoRealCalls();
  });

  test('a form somebody un-hides still saves nothing', async ({ page }) => {
    const stub = await openAt(page, '2026-12-07T10:00:00');
    await page.goto('/index.html#/quote');
    await page.evaluate(() => { window.__HU_WRITES__ = []; document.getElementById('quoteForm').style.display = ''; });
    await page.locator('#quoteForm [name="name"]').fill('Closed Test');
    await page.locator('#quoteForm [name="phone"]').fill('8015559999');
    await page.locator('#quoteForm [name="email"]').fill('closed.test@example.com');
    await page.locator('#quoteForm [name="street"]').fill('1 Elm St');
    await page.locator('#quoteForm [name="city"]').fill('Lehi');
    await page.locator('#quoteForm [name="zip"]').fill('84043');
    await page.locator('#quoteForm button[type="submit"]').click();
    /* The guard puts the notice back over the form it refused. */
    await expect(page.locator('#quoteForm')).toBeHidden();
    await page.waitForTimeout(1500);
    expect(await quoteAdds(stub)).toBe(0);
    await stub.assertNoRealCalls();
  });

  test('30 September 2027 is still closed', async ({ page }) => {
    const stub = await openAt(page, '2027-09-30T23:30:00');
    await page.goto('/index.html#/quote');
    await expect(page.locator('#quoteForm')).toBeHidden();
    await expect(page.locator('#quoteClosedNote')).toBeVisible();
    await stub.assertNoRealCalls();
  });

  test('1 October 2027 it is open again by itself, buttons and all', async ({ page }) => {
    const stub = await openAt(page, '2027-10-01T00:30:00');
    await page.goto('/index.html#/');
    const labels = await page.locator('a.btn[href="#/quote"]').allTextContents();
    for (const t of labels) expect(t.trim()).toBe('Get a Free Quote');
    await page.goto('/index.html#/quote');
    await expect(page.locator('#quoteForm')).toBeVisible();
    await expect(page.locator('#quoteClosedNote')).toBeHidden();
    await expect(page.locator('#quotePageLead')).toContainText('custom quote');
    await stub.assertNoRealCalls();
  });
});

/* QT-67: the office switch, written to siteContent/main.quotesOpen, wins over the date both ways. */
test.describe('The office quote switch (QT-67)', () => {
  test.describe.configure({ timeout: 60000 });
  const { SETTINGS } = require('./fixtures');
  const withSwitch = v => ({ settings: { main: Object.assign({}, SETTINGS.main, { quotesOpen: v }) } });

  test('switched ON during the closed months: the form is back and the buttons say Get a Free Quote', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-08T10:00:00'));
    const stub = await installFirebaseStub(page, withSwitch(true));
    await page.goto('/index.html#/quote');
    await expect(page.locator('#quoteForm')).toBeVisible();
    await expect(page.locator('#quoteClosedNote')).toBeHidden();
    const labels = await page.locator('a.btn[href="#/quote"]').allTextContents();
    for (const t of labels) expect(t.trim()).toBe('Get a Free Quote');
    await stub.assertNoRealCalls();
  });

  test('switched OFF after 1 October: closed, and no reopening date is promised', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-10-05T10:00:00'));
    const stub = await installFirebaseStub(page, withSwitch(false));
    await page.goto('/index.html#/quote');
    await expect(page.locator('#quoteClosedNote')).toBeVisible();
    await expect(page.locator('#quoteForm')).toBeHidden();
    await expect(page.locator('#quoteClosedNote')).not.toContainText('October 1');
    await expect(page.locator('#quotePageLead')).toContainText('check back soon');
    const labels = await page.locator('a.btn[href="#/quote"]').allTextContents();
    for (const t of labels) expect(t.trim()).toBe('Quotes closed');
    await stub.assertNoRealCalls();
  });
});
