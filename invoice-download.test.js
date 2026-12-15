/* DOWNLOAD EVERYONE'S INVOICES (MON-86, 2026-12-11). `npm run test:invoice-download`.
   Its own file per R-018.

   Addie: "I want a way to download everyones invoice for this year so I can send it to
   them", then "The same thing for houses that share an account I can choose download as
   seperate or download together."

   What this holds, RUN rather than matched:
     - SEPARATE splits one stored bill into per-house pages that add back up to it to the
       cent (invoiceSharesForBill) — the one claim here about money;
     - the printed page for a house's share asks THAT house for its own amount, and never
       says "billed elsewhere" (buildInvoiceDocHtml with a share);
     - who is in the download (invDownloadPlan): the Invoice List's people, archived and
       empty bills out, one page per bill Together, one per house Separate;
     - the button only reads: no Firestore write anywhere in the handler. */
'use strict';
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/\r\n/g, '\n');
const admin = read('admin.html');
const money = read('js/money.js');

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; return; }
  failed++;
  console.log('  FAIL - ' + name + (detail ? '\n         ' + detail : ''));
}
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
function between(src, from, to) {
  const a = src.indexOf(from);
  if (a === -1) return '';
  const b = src.indexOf(to, a + from.length);
  return b === -1 ? '' : src.slice(a, b);
}
function fnOf(src, name) {
  const re = new RegExp('\\n(?:export )?(async )?function ' + name + '\\(');
  const m = re.exec(src);
  if (!m) return '';
  const start = src.indexOf('function', m.index);
  let i = src.indexOf('{', m.index), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(start, j + 1); }
  }
  return '';
}

/* ---- 1. The split, RUN. ---- */
const shareSrc = fnOf(admin, 'invoiceSharesForBill');
check('invoiceSharesForBill was found', shareSrc.length > 300);
const shares = new Function('NEW_MEMBER_FEE', shareSrc + '\nreturn invoiceSharesForBill;')(30);

const H = (id, price, extra) => ({ id, data: Object.assign({ housePrice: price, name: id }, extra || {}) });
const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
function totals(list) {
  return {
    charged: sum(list, s => s.install + s.removal + s.changeFees),
    credits: sum(list, s => s.credits),
    paid: sum(list, s => s.deposit),
    due: sum(list, s => Math.max(0, s.install + s.removal + s.changeFees - s.credits - s.deposit))
  };
}
const houses3 = [H('payer', 400), H('kid', 350), H('cabin', 250)];

check('one house is not split', shares('k', { install: 400 }, [H('a', 400)]) === null);
check('no bill, no split', shares('k', null, houses3) === null);

{
  const inv = { install: 1030, removal: 0, changeFees: 30, credits: 25, deposit: 500,
    changeFeeNotes: [{ reason: 'Light change', amount: 30 }], creditNotes: [{ reason: 'Referral', amount: 25 }] };
  const s = shares('k', inv, houses3);
  const t = totals(s);
  check('Separate pages add back up to the charges on the bill', t.charged === 1060, JSON.stringify(t));
  check('every credit on the bill lands on some page', t.credits === 25, JSON.stringify(t));
  check('every payment on the bill lands on some page', t.paid === 500, JSON.stringify(t));
  check('what the pages ask for equals what the bill asks for', t.due === 1060 - 25 - 500, JSON.stringify(t));
  check('each house carries its own price', s[1].install === 350 && s[2].install === 250 && s[0].housePrice === 400);
  check('the $30 set-up fee rides on the payer\'s page as the fee line', s[0].install === 430 && s[0].feeLine === true && !s[1].feeLine);
  check('light-change fees ride on the payer\'s page only', s[0].changeFees === 30 && s[1].changeFees === 0 && s[0].changeFeeNotes.length === 1 && !s[1].changeFeeNotes.length);
  check('payments are used up payer first', s[0].deposit === 460 - 25 && s[1].deposit === 500 - 435 && s[2].deposit === 0, JSON.stringify(s.map(x => x.deposit)));
  check('the pages are numbered so two invoices never share one number', s.map(x => x.part).join() === '1,2,3');
  check('a credit wholly on the payer keeps its own reason', s[0].creditNotes[0].reason === 'Referral');
}
{
  // Overpaid: the extra stays on the payer's page rather than vanishing.
  const s = shares('k', { install: 1000, deposit: 1100 }, houses3);
  const t = totals(s);
  check('an overpayment is not lost', t.paid === 1100 && s[0].deposit === 500, JSON.stringify(s.map(x => x.deposit)));
  check('an overpaid account asks nobody for money', t.due === 0);
}
{
  // Prices on the houses add to MORE than the bill: the gap becomes a credit, so the pages still match the bill.
  const s = shares('k', { install: 900 }, houses3);
  const t = totals(s);
  check('a bill below its house prices still adds up', t.due === 900, JSON.stringify(t));
  check('that gap is shown as a credit, not hidden', t.credits === 100 && s.some(x => x.creditNotes.length));
}
{
  // An odd amount on the bill that is not the set-up fee is shown as its own line.
  const s = shares('k', { install: 1050 }, houses3);
  check('other charges on the bill are named, not folded into a house price', s[0].otherCharges === 50 && !s[0].feeLine && s[0].housePrice === 400);
}

/* ---- 1b. An account ticked "Send each house its own invoice" ([[MON-87]]) is split by
   houseBalances — the rule the 7 PM run emails each house — so the downloaded page and the
   emailed invoice never disagree. Both lifted from the real files, never re-typed. ---- */
{
  const hbSrc = fnOf(money, 'centsOf') + '\n' + fnOf(money, 'houseBalances').replace(/^export\s+/, '');
  const hb = new Function(hbSrc + '\nreturn houseBalances;')();
  const sharesHB = new Function('NEW_MEMBER_FEE', 'houseBalances', shareSrc + '\nreturn invoiceSharesForBill;')(30, hb);
  const pay = H('paul', 490, { separateInvoices: true }), lacey = H('lacey', 315, { separateInvoices: true });
  // Lacey paid her own house by card ($315); $100 more came in untagged.
  const inv = { install: 805, deposit: 415, housePayments: { lacey: 315 },
    changeFees: 30, changeFeeNotes: [{ reason: 'Light change', amount: 30, houseId: 'lacey' }] };
  const s = sharesHB('k', inv, [pay, lacey]);
  const rows = hb([{ id: 'paul', price: 490, isPayer: true }, { id: 'lacey', price: 315 }], inv, 30);
  const t = totals(s);
  check('a ticked account: the pages still add back up to the bill',
    t.charged === 835 && t.paid === 415 && t.due === 835 - 415, JSON.stringify(t));
  check('a ticked account: each page asks for exactly what houseBalances says that house owes',
    s.every((sh, i) => Math.round(Math.max(0, sh.install + sh.removal + sh.changeFees - sh.credits - sh.deposit) * 100) === Math.round(rows[i].due * 100)),
    JSON.stringify({ pages: s.map(x => x.install + x.changeFees - x.deposit), rows }));
  check('a ticked account: a fee written against Lacey\'s house is on Lacey\'s page, not the payer\'s',
    s[1].changeFees === 30 && s[0].changeFees === 0 && s[1].changeFeeNotes.length === 1);
  check('a ticked account: the $315 Lacey paid by card for her own house is on her page, not spread over the account',
    s[1].deposit === 315, JSON.stringify(s[1]));
  /* [[MON-93]]: the untagged $100 is the owner's and pays Paul's house — it is not split,
     so Lacey still owes her own $30 fee until she (or the owner) pays it. */
  check('a ticked account: money that names no house pays the owner\'s house, not Lacey\'s',
    rows[0].due === 390 && rows[1].due === 30 && s[0].deposit === 100, JSON.stringify(rows));
  const plain = sharesHB('k', { install: 805, deposit: 415 }, [H('paul', 490), H('lacey', 315)]);
  check('an unticked account keeps the payer-first split', plain[0].deposit === 415 && plain[1].deposit === 0);
  const plan = between(admin, 'function invDownloadPlan(separate, everyone, onlyKey){', 'function invDownloadFileName(');
  check('the download splits a ticked account one page per house even when Together is picked',
    /const ownInvoices = ordered\.some\(function\(h\)\{ return \(h\.data \|\| \{\}\)\.separateInvoices === true; \}\);/.test(plan)
      && /if\(\(separate \|\| ownInvoices\) && ordered\.length > 1\)\{/.test(plan));
}

/* ---- 1c. The All Customers row on a bill covering several houses ([[MON-90]]). Addie read
   "UNPAID $805.00" on Paul/Jill's row as their price; it was both houses. RUN, not matched. ---- */
{
  const hbSrc = fnOf(money, 'centsOf') + '\n' + fnOf(money, 'houseBalances').replace(/^export\s+/, '');
  const src = hbSrc + '\n' + fnOf(money, 'fmtMoney') + '\n' + fnOf(admin, 'billTotalAmount') + '\n' +
    fnOf(admin, 'editCustHouseShares') + '\n' + fnOf(admin, 'allCustMultiHouseAmount');
  const paul = { id: 'paul', data: { name: 'Paul', housePrice: 490 } };
  const lacey = { id: 'lacey', data: { name: 'Lacey', housePrice: 315, billToPhone: '1' } };
  const groups = { k: [paul, lacey], solo: [paul] };
  const fn = new Function('billedHousesFor', 'payerHouseOf', 'NEW_MEMBER_FEE', src + '\nreturn allCustMultiHouseAmount;')(
    k => groups[k] || [], (k, hs) => hs[0], 30);
  const inv = { id: 'k', data: { install: 805 } };
  const out = fn({ inv, item: lacey });
  check('a two-house bill shows this house\'s own price', /This house \$315\.00/.test(out), out);
  check('and says it covers two houses, with the total', /2 houses: \$805\.00 total/.test(out), out);
  check('the payer\'s row shows the payer\'s price, not the total', /This house \$490\.00/.test(fn({ inv, item: paul })));
  check('a one-house bill is drawn exactly as before', fn({ inv: { id: 'solo', data: { install: 490 } }, item: paul }) === '');
  const paid = fn({ inv: { id: 'k', data: { install: 805, deposit: 315, housePayments: { lacey: 315 } } }, item: lacey });
  check('a house paid for on its own says so', /\(paid\)/.test(paid), paid);
  const cell = between(admin, 'const invCell = r.inv', ': (r.d.billToPhone ?');
  check('the All Customers invoice cell asks it', /allCustMultiHouseAmount\(r\) \|\|/.test(cell));
}

/* ---- 2. The printed page for one house's share, RUN through the real document. ---- */
const biSrc = between(admin, 'function buildInvoiceDocHtml(member, share){', '\nlet invRecipientSearchTerm');
check('buildInvoiceDocHtml takes a share', biSrc.length > 2000);
const fmtMoneySrc = fnOf(money, 'fmtMoney');
const contactPrefsSrc = ((admin.match(/const CONTACT_PREFS = \[[\s\S]*?\n\];/) || [''])[0]) + '\n' +
  fnOf(admin, 'contactPrefsFor') + '\n' + fnOf(admin, 'contactPrefsNote');
function docBuilder(invoices, book) {
  const ctx = {
    allInvoicesCache: invoices, jobAddresses: book, perFootRate: 4, siteContentCache: {},
    computeInvoiceStatus: new Function(fnOf(money, 'centsOf') + '\n' + fnOf(money, 'computeInvoiceStatus') + '\nreturn computeInvoiceStatus;')(),
    custInvoiceKey: d => String(d.phone || '').replace(/\D/g, '') || String(d.email || '').toLowerCase(),
    esc: s => String(s == null ? '' : s), toJsDate: () => null, invoiceIssuedAt: () => new Date(2026, 10, 20),
    invoiceDueDate: () => new Date(2027, 1, 28), niceDate: () => 'Nov 20, 2026',
    invoiceNumberFor: k => 'INV-' + k.slice(-4), PORTAL_ADDRESS: 'highlightingutah.com', VENMO_HANDLE: 'HU',
    NEW_MEMBER_FEE: 30
  };
  const names = Object.keys(ctx);
  return new Function(...names, fmtMoneySrc + '\n' + contactPrefsSrc + '\n' + biSrc + '\nreturn buildInvoiceDocHtml;')(...names.map(n => ctx[n]));
}
{
  const payer = { id: 'p', data: { name: 'Dana Payer', phone: '8015550111', housePrice: 400, measuredFeet: 100, address: '1 Elm' } };
  const kid = { id: 'k', data: { name: 'Kyle Kid', phone: '8015550222', billToPhone: '8015550111', housePrice: 350, measuredFeet: 80, address: '2 Oak' } };
  const inv = { install: 750, deposit: 0, credits: 0, billedHouseIds: ['p', 'k'] };
  const build = docBuilder([{ id: '8015550111', data: inv }], [payer, kid]);
  const together = build(payer);
  check('Together: the payer\'s invoice still lists both houses', /Covers 2 properties/.test(together) && together.includes('$750.00'));
  const s = shares('8015550111', inv, [payer, kid]);
  const kidPage = build(kid, s[1]);
  check('Separate: the kid\'s page asks the kid for their own house', kidPage.includes('Amount due') && kidPage.includes('$350.00') && !/Due from you/.test(kidPage) && !/Who pays this/.test(kidPage), kidPage.slice(0, 300));
  check('Separate: one house per page, never the whole list', !/Covers 2 properties/.test(kidPage));
  check('Separate: the second page carries its own invoice number', /INV-0111-2/.test(kidPage));
  const payerPage = build(payer, s[0]);
  check('Separate: the payer\'s page is for their own house', payerPage.includes('$400.00') && !payerPage.includes('$750.00'));
  check('without a share the kid still reads as billed elsewhere (nothing else changed)', /Due from you/.test(build(kid)));
}

/* ---- 3. Who is in the download, RUN. ---- */
const planSrc = fnOf(admin, 'invDownloadPlan');
const orderSrc = fnOf(admin, 'invDownloadOrder');
check('the plan and its ordering were found', planSrc.length > 300 && orderSrc.length > 100);
function plan(invoices, groups, payers, rsvpd, separate, everyone, onlyKey) {
  return new Function('allInvoicesCache', 'billedHousesFor', 'payerHouseOf', 'invoiceCountsThisSeason', 'invoiceDisplayName', 'invoiceSharesForBill',
    orderSrc + '\n' + planSrc + '\nreturn invDownloadPlan;')(
    invoices, k => groups[k] || [], k => payers[k] || null, item => rsvpd.indexOf(item.id) !== -1, (k, n) => n || k, shares)(separate, everyone, onlyKey);
}
{
  const a = H('a', 400), b = H('b', 350), c = H('c', 300), d = H('d', 200);
  const invoices = [
    { id: 'A', data: { install: 750, name: 'Dana' } },
    { id: 'C', data: { install: 300, name: 'Carl' } },
    { id: 'D', data: { install: 200, name: 'Dee' } },
    { id: 'X', data: { install: 500, archived: true } },
    { id: 'Z', data: { install: 0, name: 'Zero' } },
    { id: 'N', data: { install: 100, name: 'Nobody' } }
  ];
  const groups = { A: [b, a], C: [c], D: [d], X: [H('x', 500)], Z: [H('z', 0)], N: [H('n1', 50), H('n2', 50)] };
  const payers = { A: a, C: c, D: d, X: groups.X[0], Z: groups.Z[0] };
  const rsvpd = ['A', 'C', 'X', 'Z', 'N'];
  const t = plan(invoices, groups, payers, rsvpd, false, false);
  check('Together: one page per bill, for the payer', t.pages.length === 2 && t.pages[0].member === a && t.pages[0].share === null && t.pages[1].member === c, JSON.stringify(t.pages.map(p => p.member.id)));
  check('archived and empty bills are left out', !t.pages.some(p => p.key === 'X' || p.key === 'Z'));
  check('somebody who has not RSVP\'d is left out by default', !t.pages.some(p => p.key === 'D'));
  check('a bill whose phone is nobody\'s record is named, not silently dropped', t.skipped.indexOf('Nobody') !== -1);
  const e = plan(invoices, groups, payers, rsvpd, false, true);
  check('Everyone brings them back', e.pages.some(p => p.key === 'D'));
  const s = plan(invoices, groups, payers, rsvpd, true, false);
  const aPages = s.pages.filter(p => p.key === 'A');
  check('Separate: one page per house, payer first, each with its share', aPages.length === 2 && aPages[0].member === a && aPages[1].member === b && aPages[0].share && aPages[1].share.part === 2, JSON.stringify(aPages.map(p => p.member.id)));
  check('Separate: a one-house bill is unchanged', s.pages.some(p => p.key === 'C' && p.share === null));
}

/* ---- 4. Wiring, and that it only reads. ---- */
const handler = stripComments(fnOf(admin, 'invDownloadAll'));
check('the handler was found', handler.length > 500);
check('the button is on the Invoices › Import / Export tab',
  between(admin, 'id="invtab-importexport"', 'id="invtab-feecheck"').indexOf('id="invDownloadAllBtn"') !== -1);
check('both choices for shared accounts are offered, Together by default',
  /name="invDownloadShared" value="together" checked/.test(admin) && /name="invDownloadShared" value="separate"/.test(admin));
check('the button is wired to the handler', /getElementById\('invDownloadAllBtn'\)\?\.addEventListener\('click', invDownloadAll\)/.test(admin));
check('the handler builds every page through the real invoice document', /buildInvoiceDocHtml\(pg\.member, pg\.share\)/.test(handler));
check('the handler reads the Separate choice', /value === 'separate'/.test(handler) && /invDownloadPlan\(separate, everyone\)/.test(handler));
check('the handler zips the files', /hlxZip\(entries\)/.test(handler));
check('the download writes nothing to Firestore',
  !/\b(updateDoc|setDoc|addDoc|deleteDoc|writeBatch|runTransaction)\b/.test(handler + stripComments(planSrc) + stripComments(shareSrc)));
check('the handler sends no email', !/emailjs/.test(handler));


/* ---- 4b. One person's invoice from their Invoice List row ([[MON-94]]). Addie: "I need to
   just download 1 persons invoice because I changed his price." RUN, then wired. ---- */
{
  const a = H('a', 400), b = H('b', 350), c = H('c', 300);
  const invoices = [{ id: 'A', data: { install: 750, name: 'Dana' } }, { id: 'C', data: { install: 300, name: 'Carl' } }];
  const groups = { A: [b, a], C: [c] };
  const payers = { A: a, C: c };
  const one = plan(invoices, groups, payers, [], false, true, 'C');
  check('one bill: only that bill, even with nobody RSVP\'d', one.pages.length === 1 && one.pages[0].key === 'C' && one.pages[0].member === c, JSON.stringify(one.pages.map(p => p.key)));
  const shared = plan(invoices, groups, payers, [], false, true, 'A');
  check('one shared bill downloads as billed: the payer\'s one page', shared.pages.length === 1 && shared.pages[0].member === a && shared.pages[0].share === null);
  const ticked = { A: [Object.assign({}, b, { data: Object.assign({}, b.data, { separateInvoices: true }) }), a], C: [c] };
  const split = plan(invoices, ticked, payers, [], false, true, 'A');
  check('a ticked account downloads one page per house, payer first', split.pages.length === 2 && split.pages[0].member === a && split.pages.every(p => p.key === 'A'));
  check('no key: every bill, exactly as before', plan(invoices, groups, payers, [], false, true).pages.length === 2);
  const oneSrc = stripComments(fnOf(admin, 'invDownloadOne'));
  check('invDownloadOne was found', oneSrc.length > 300);
  check('it narrows the real plan to that bill, everyone on', /invDownloadPlan\(false, true, key\)/.test(oneSrc));
  check('it builds every page through the real invoice document', /buildInvoiceDocHtml\(pg\.member, pg\.share\)/.test(oneSrc));
  check('it writes nothing and emails nobody',
    !/\b(updateDoc|setDoc|addDoc|deleteDoc|writeBatch|runTransaction)\b/.test(oneSrc) && !/emailjs/.test(oneSrc));
  const row = between(admin, 'function renderInvoicesList(){', 'list.querySelectorAll(\'.copy-field-btn\')');
  check('every Invoice List row carries a Download button for its own bill', /data-invdownload="'\+esc\(item\.id\)\+'"/.test(row), row.length);
  check('the button is wired to invDownloadOne', admin.indexOf("btn.addEventListener('click', function(){ invDownloadOne(btn.dataset.invdownload, btn); });") > admin.indexOf("list.querySelectorAll('[data-invdownload]')") && admin.indexOf("list.querySelectorAll('[data-invdownload]')") !== -1);
}

/* ---- 4c. "Email them their updated invoice at 7 PM" ([[MON-95]]), the office half. The 7 PM
   half is RUN in nightly-invoice.test.js. ---- */
{
  const rowSrc = between(admin, 'function renderInvoicesList(){', "list.querySelectorAll('.copy-field-btn')");
  check('every Invoice List row carries the 7 PM resend tick', /invoiceResendRowHtml\(item\.id, d\)/.test(rowSrc));
  const setSrc = stripComments(fnOf(admin, 'setInvoiceResend'));
  check('the tick writes resendInvoiceTonight on the invoice, and only there',
    /updateDoc\(doc\(db,'invoices', invoiceKey\), fields\)/.test(setSrc) && /resendInvoiceTonight: true/.test(setSrc) && !/jobAddresses/.test(setSrc));
  check('the tick sends nothing itself — the 7 PM run does', !/emailjs|fetch\(/.test(setSrc));
  check('the tick is wired', admin.indexOf("setInvoiceResend(cb.dataset.invresend, cb.checked, cb)") !== -1);
  const fns = fs.readFileSync(path.join(__dirname, 'functions', 'index.js'), 'utf8');
  check('the 7 PM run reads the ticks', /where\('resendInvoiceTonight', '==', true\)/.test(fns));
}

/* ---- 4d. The same two controls beside Open invoice on Edit Customer ([[MON-94]], [[MON-95]]).
   Addie: "in costumers at the top we can push open invoice can we make it so we can download and
   mark email for 7 PM as well". ---- */
{
  check('Edit Customer offers Download beside Open invoice', /data-ectdownload="' \+ esc\(key\)/.test(admin));
  check('and the 7 PM tick, shown ticked when the bill already is', /data-ectresend="' \+ esc\(key\) \+ '"' \+ \(\(inv\.data \|\| \{\}\)\.resendInvoiceTonight === true/.test(admin));
  const clk = stripComments(fnOf(admin, 'editCustTabsClick'));
  check('the buttons call the same functions as the Invoice List row',
    /invDownloadOne\(dl\.dataset\.ectdownload, dl\)/.test(clk) && /setInvoiceResend\(rs\.dataset\.ectresend, rs\.checked, rs\)/.test(clk));
  check('the tick is not read as an unsaved change to the form', /el\.dataset\.ectresend !== undefined\) return '';/.test(fnOf(admin, 'editCustSnapshot')));
}

/* ---- 5. Open invoice on Edit Customer lands on the Invoice List, RUN. After a visit to
   Import / Export the Invoices panel used to reopen there, so the bill searched for sat on
   a tab nobody was looking at. ---- */
{
  const src = fnOf(admin, 'editCustTabsClick');
  check('editCustTabsClick was found', src.length > 200);
  const calls = [];
  const box = { value: '' };
  const btn = { dataset: { ectinvoice: '8015550111' } };
  const target = { closest: sel => (sel === '[data-ectinvoice]' ? btn : null) };
  const env = {
    editCustSwitchHouse: () => calls.push('house'),
    switchToAdminPanel: p => calls.push('panel:' + p),
    switchInvTab: t => calls.push('tab:' + t),
    invoiceDisplayName: () => 'Dana Payer',
    renderInvoicesList: () => calls.push('render'),
    document: { getElementById: id => (id === 'invoiceSearchInput' ? box : (id === 'editCustCancelBtn' ? { click: () => calls.push('cancel') } : null)) }
  };
  const names = Object.keys(env);
  const run = new Function(...names, 'let invoiceSearchTerm = "";\n' + src + '\nreturn editCustTabsClick;')(...names.map(n => env[n]));
  run({ target });
  check('Open invoice goes to the Invoice List tab, not the last tab used',
    calls.indexOf('tab:list') !== -1 && calls.indexOf('tab:list') > calls.indexOf('panel:invoices'), calls.join(','));
  check('and searches for that customer\'s bill', box.value === 'Dana Payer' && calls.indexOf('render') > calls.indexOf('tab:list'), calls.join(','));
}

console.log('invoice-download: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
