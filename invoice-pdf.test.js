/* THE INVOICE AS A PDF FILE ([[EM-44]], 2026-11-28). `npm run test:invoice-pdf`.
   Its own file per R-018.

   Addie: "we need to make invoices downloadable on the admin invoice page and costumers so we
   can send it to a new email if necessary." The invoice email only ever goes to the address on
   the record; this is the same invoice as a file the office can attach to an email going
   anywhere — a Download PDF on every Invoice List row, on the Send yourself one customer's
   invoice card, above each previewed invoice, and beside Open invoice on Edit Customer.

   ⭐ THE CHECK THAT EARNS THE FILE: the PDF and the emailed invoice are drawn from ONE object,
   assembled once by invoiceEmailValues. This file RUNS that assembly against a two-house bill,
   hands the result to both renderers, and requires every figure the email prints to be on the
   PDF. Two renderers of one bill that can name different numbers is the failure a text match
   cannot see.

   ⚠ AND THE FILE ITSELF IS CHECKED AS A FILE: the cross-reference table's byte offsets really
   point at the objects they name, every stream's declared length is its real length, a long
   bill flows onto a second page with no row lost at the fold, and a name carrying brackets or
   a backslash comes back out of the stream intact. A PDF a reader refuses to open is a bill
   that reaches nobody, and nothing in the browser would say why. */
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/\r\n/g, '\n');
const adminSrc = read('admin.html');
const moneySrc = read('js/money.js');
const pdfSrc = read('js/invoice-pdf.js');

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; return; }
  failed++;
  console.log('  FAIL - ' + name + (detail ? '\n         ' + detail : ''));
}
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start === -1) return null;
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}
function between(src, from, to) {
  const a = src.indexOf(from);
  if (a === -1) return '';
  const b = src.indexOf(to, a + from.length);
  return b === -1 ? '' : src.slice(a, b);
}

/* ---- Reading a PDF back. The streams are deliberately uncompressed, so the text is in
   the file as (string) Tj operators in WinAnsi. ---- */
const UNWIN = { 0x80: '\u20AC', 0x85: '\u2026', 0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201C', 0x94: '\u201D',
  0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014' };
function latin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}
function pdfStrings(bytes) {
  const s = latin1(bytes);
  const out = [];
  const re = /\((?:\\.|[^\\)])*\)\s*Tj/g;
  let m;
  while ((m = re.exec(s))) {
    const lit = m[0].slice(1, m[0].lastIndexOf(')'));
    let t = lit.replace(/\\([\\()])/g, '$1');
    t = t.replace(/[\x80-\x9F]/g, c => UNWIN[c.charCodeAt(0)] || c);
    out.push(t);
  }
  return out;
}
function pageCount(bytes) {
  const m = /\/Count (\d+)/.exec(latin1(bytes));
  return m ? Number(m[1]) : 0;
}
/* The structure a reader checks before it draws anything. */
function structuralFaults(bytes) {
  const s = latin1(bytes);
  const faults = [];
  if (s.slice(0, 8) !== '%PDF-1.4') faults.push('no header');
  if (!/%%EOF\n$/.test(s)) faults.push('no %%EOF');
  const sx = /startxref\n(\d+)\n%%EOF/.exec(s);
  if (!sx) { faults.push('no startxref'); return faults; }
  const xref = Number(sx[1]);
  const head = /^xref\n0 (\d+)\n/.exec(s.slice(xref));
  if (!head) { faults.push('startxref does not point at the xref table'); return faults; }
  const n = Number(head[1]);
  let p = xref + head[0].length;
  for (let i = 0; i < n; i++) {
    const entry = s.slice(p, p + 20);
    if (!/^\d{10} \d{5} [nf] \n$/.test(entry)) { faults.push('xref entry ' + i + ' malformed: ' + JSON.stringify(entry)); break; }
    if (i > 0) {
      const off = Number(entry.slice(0, 10));
      const want = i + ' 0 obj\n';
      if (s.slice(off, off + want.length) !== want) faults.push('xref offset for object ' + i + ' does not point at it');
    }
    p += 20;
  }
  if (!/\/Size (\d+)/.test(s.slice(xref)) || Number(/\/Size (\d+)/.exec(s.slice(xref))[1]) !== n) faults.push('trailer /Size disagrees with the table');
  const re = /<< \/Length (\d+) >>\nstream\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('\nendstream', start);
    if (end - start !== Number(m[1])) faults.push('a stream declares ' + m[1] + ' bytes and holds ' + (end - start));
  }
  return faults;
}

(async function main() {
  /* ---- 1. The module: pure, and it loads. ---- */
  const pure = stripComments(pdfSrc);
  check('js/invoice-pdf.js exists and exports both functions',
    /export function invoicePdfBytes\(/.test(pdfSrc) && /export function invoicePdfFilename\(/.test(pdfSrc));
  check('the module touches no browser and no network (document, window, fetch, storage)',
    !/\b(document|window|fetch|localStorage|sessionStorage|XMLHttpRequest)\b/.test(pure),
    'it has to run in Node for this gate and be the same file in the page');
  check('the module pulls in nothing (no import, no require)', !/\bimport\b|\brequire\(/.test(pure),
    'a library here is a CDN dependency on the office page; the file is written by hand on purpose');
  let mod = null;
  try { mod = await import(pathToFileURL(path.join(__dirname, 'js', 'invoice-pdf.js')).href); }
  catch (err) { check('the module loads as an ES module', false, String(err)); }
  if (!mod) return finish();
  const { invoicePdfBytes, invoicePdfFilename } = mod;

  /* ---- 2. A bill, as the email block takes it. ---- */
  const bill = {
    rows: [
      { label: '1 Elm St', sub: 'Installation service \u2014 160 ft @ $2.50/ft', amount: 400 },
      { label: '2 Oak Ave & Co', sub: 'Installation service', amount: 350 },
      { label: 'Installation fee', amount: 30 },
      { label: 'Light change', amount: 30 },
      { label: 'Referral \u2014 thank you', amount: 25, credit: true }
    ],
    total: 785, paid: 100, amountDue: 685, status: 'Partial Payment',
    issued: 'Oct 12, 2026', due: 'Feb 28, 2027', season: 2026, invoiceNo: 'HU-2026-0111',
    properties: 2, venmo: 'HighLightingUtah', paidOn: 'Nov 2, 2026',
    billTo: { name: 'Test (Person) \\ Co', address: '209 S 850 W, Lehi, UT 84043', phone: '(385) 391-2235' },
    biz: { phone: '(801) 901-0011', email: 'office@example.com', site: 'highlightingutah.com' },
    generatedAt: new Date('2026-11-28T18:00:00Z')
  };
  let bytes = null;
  try { bytes = invoicePdfBytes(bill); } catch (err) { check('invoicePdfBytes runs', false, String(err)); }
  if (!bytes) return finish();
  check('it returns bytes (a Uint8Array), not a string', bytes instanceof Uint8Array && bytes.length > 1000);
  const faults = structuralFaults(bytes);
  check('the file is structurally sound: header, xref offsets, stream lengths, trailer, %%EOF',
    faults.length === 0, faults.join('; '));
  const text = pdfStrings(bytes);
  const all = text.join('\n');
  const has = t => all.indexOf(t) !== -1;

  /* ⭐ THE DOCUMENT, SECTION FOR SECTION — the same sections invoice-email.test.js names on
     the email block. If one gains or loses a section the other does too. */
  check('header: the business, its phone, email and site',
    ['Highlighting Utah', 'Christmas Lights Installation', '(801) 901-0011', 'office@example.com', 'highlightingutah.com'].every(has));
  check('header: the season, the invoice number, the issue date and the due date',
    has('Invoice for 2026 season') && has('HU-2026-0111') && has('Issued Oct 12, 2026') && has('Due Feb 28, 2027'));
  check('header: says how many properties it covers', has('Covers 2 properties'));
  check('Bill to: name, address and phone, and the brackets and backslash in the name survive the stream',
    has('BILL TO') && has('Test (Person) \\ Co') && has('209 S 850 W, Lehi, UT 84043') && has('(385) 391-2235'));
  check('the table: Description / Amount headings and every row label and amount',
    has('DESCRIPTION') && has('AMOUNT') && ['1 Elm St', '2 Oak Ave & Co', 'Installation fee', 'Light change', 'Referral'].every(has) &&
    ['$400.00', '$350.00', '$30.00', '$25.00'].every(has));
  check('a row\'s sub-line (the footage) is printed, dash and all',
    has('Installation service \u2014 160 ft @ $2.50/ft'));
  check('the credit is drawn with a minus; the fees are not', has('-$25.00') && !has('-$30.00'));
  check('the totals: Total, Payment received and Amount due',
    has('Total') && has('$785.00') && has('Payment received - Nov 2, 2026') && has('-$100.00') && has('Amount due') && has('$685.00'));
  check('Payment status names the status', has('PAYMENT STATUS') && has('Partial Payment'));
  check('How to pay: online and Venmo, and no cheque line (EM-30)',
    has('HOW TO PAY') && has('Online - highlightingutah.com, sign in to your member portal') && has('Venmo - @HighLightingUtah') && !/cheque/i.test(all));
  check('one page is enough for an ordinary bill', pageCount(bytes) === 1);
  check('the same figures twice give the same bytes', latin1(invoicePdfBytes(bill)) === latin1(bytes),
    'a file that differs on every save cannot be compared to the one that was sent');

  /* ---- 3. Paid in full: a receipt, not a demand. ---- */
  const paid = Object.assign({}, bill, { status: 'Paid in Full', paid: 785, amountDue: 0, paidOn: 'Oct 20, 2026' });
  const paidText = pdfStrings(invoicePdfBytes(paid)).join('\n');
  check('paid: says Paid and Amount paid, never Amount due or a due date',
    paidText.indexOf('Paid Oct 20, 2026') !== -1 && paidText.indexOf('Amount paid') !== -1 &&
    paidText.indexOf('Amount due') === -1 && paidText.indexOf('Due Feb') === -1);
  check('paid: never tells a settled customer how to pay', paidText.indexOf('HOW TO PAY') === -1 && paidText.indexOf('Venmo') === -1);
  check('paid: Payment status reads Paid in Full', paidText.indexOf('Paid in Full') !== -1);

  /* ---- 4. A long bill flows onto a second page and loses no row at the fold. ---- */
  const many = Object.assign({}, bill, {
    rows: bill.rows.concat(Array.from({ length: 60 }, (_, i) => ({ label: 'Credit line number ' + (i + 1), amount: 1, credit: true })))
  });
  const longBytes = invoicePdfBytes(many);
  const longText = pdfStrings(longBytes);
  check('a long bill is more than one page', pageCount(longBytes) >= 2);
  check('a long bill is still structurally sound', structuralFaults(longBytes).length === 0, structuralFaults(longBytes).join('; '));
  const missing = many.rows.map(r => r.label).filter(l => longText.indexOf(l) === -1);
  check('every row is on some page — nothing falls into the fold', missing.length === 0, 'missing: ' + missing.slice(0, 5).join(', '));
  check('the second page says it continues the same invoice',
    longText.some(t => t.indexOf('continued, page 2') !== -1) && longText.some(t => t === 'HU-2026-0111 (continued, page 2)'));
  check('the totals come after the last row, not before it',
    longText.lastIndexOf('Amount due') > longText.indexOf('Credit line number 60'));
  /* ⚠ THE RED-CHECK FOUND THIS GAP: with the page break before each row deleted, every row was
     still "on some page" — drawn below the bottom edge, where no reader shows it, with its text
     still in the stream. So the position of every piece of text is read back and held inside
     the page. */
  function offPage(b) {
    const s = latin1(b);
    const re = /(-?\d+\.\d\d) (-?\d+\.\d\d) Td/g;
    let m, bad = 0;
    while ((m = re.exec(s))) { const x = Number(m[1]), y = Number(m[2]); if (x < 0 || x > 612 || y < 30 || y > 792) bad++; }
    return bad;
  }
  check('nothing on a long bill is drawn off the page (below the bottom edge or past the right)',
    offPage(longBytes) === 0, offPage(longBytes) + ' pieces of text land outside the page');
  check('nor on an ordinary one', offPage(bytes) === 0);

  /* ---- 5. Characters the font cannot carry. ---- */
  const odd = Object.assign({}, bill, { rows: [{ label: '\u2713 Done \u2014 caf\u00E9 \u4F60\u597D', amount: 5 }] });
  const oddText = pdfStrings(invoicePdfBytes(odd)).join('\n');
  check('a character WinAnsi cannot carry becomes "?" and the row is still drawn; Latin-1 and the dash survive',
    oddText.indexOf('? Done \u2014 caf\u00E9 ??') !== -1, JSON.stringify(oddText.split('\n').find(t => t.indexOf('Done') !== -1)));
  check('an empty bill still produces a file rather than throwing',
    structuralFaults(invoicePdfBytes({ rows: [] })).length === 0);
  check('a very long single word is cut rather than run under the amount',
    pdfStrings(invoicePdfBytes(Object.assign({}, bill, { rows: [{ label: 'X'.repeat(400), amount: 1 }] }))).filter(t => /^X+$/.test(t)).length > 1);

  /* ---- 6. The file's name. ---- */
  check('the filename names the business, the invoice number and the payer, and ends .pdf',
    invoicePdfFilename(bill) === 'Highlighting Utah invoice HU-2026-0111 - Test (Person) Co.pdf', invoicePdfFilename(bill));
  check('characters a file system refuses are taken out of the name',
    !/[\\/:*?"<>|]/.test(invoicePdfFilename({ invoiceNo: 'HU/1:2', billTo: { name: 'A*B?C"<D>|E' } })));
  check('a bill with nothing to name it is still a file', invoicePdfFilename({}) === 'Highlighting Utah invoice.pdf');

  /* ---- 7. admin.html: one assembly, read by the email and the PDF alike — RUN. ---- */
  const admin = stripComments(adminSrc);
  check('admin.html imports the two functions from js/invoice-pdf.js',
    /import \{ invoicePdfBytes, invoicePdfFilename \} from '\.\/js\/invoice-pdf\.js';/.test(adminSrc));
  const START = '/* invoice-email-block:start', END = '/* invoice-email-block:end */';
  const block = between(adminSrc, START, END);
  const valuesSrc = extractFn(adminSrc, 'invoiceEmailValues');
  check('invoiceEmailValues exists and sits OUTSIDE the paired block',
    !!valuesSrc && adminSrc.indexOf('function invoiceEmailValues(') > adminSrc.indexOf(END) && block.indexOf('invoiceEmailValues') === -1,
    'inside the markers it would have to be copied to functions/index.js word for word, and the server has none of the caches it reads');
  const targetSrc = extractFn(adminSrc, 'invoicePdfTarget');
  const dlSrc = extractFn(adminSrc, 'downloadInvoicePdf');
  const keySrc = extractFn(adminSrc, 'invoicePdfKeyFor');
  check('the download, the target resolver and the key rule exist', !!targetSrc && !!dlSrc && !!keySrc);
  check('downloadInvoicePdf reads the one assembly and hands it to the PDF module',
    !!dlSrc && dlSrc.indexOf('invoiceEmailValues(') !== -1 && dlSrc.indexOf('invoicePdfBytes(') !== -1 &&
    dlSrc.indexOf('invoicePdfFilename(') !== -1 && dlSrc.indexOf('downloadFileBytes(') !== -1);
  check('a download writes nothing to Firestore',
    !!dlSrc && !/\b(updateDoc|setDoc|addDoc|deleteDoc|writeBatch)\(/.test(dlSrc + (targetSrc || '') + (valuesSrc || '')));
  check('the target is the PAYER\'s record, by the rule the money list names rows by',
    !!targetSrc && targetSrc.indexOf('payerHouseOf(') !== -1 && targetSrc.indexOf('billedHousesFor(') !== -1 && targetSrc.indexOf('invoiceById.get(') !== -1);
  check('the key rule prefers the bill they are on (billToPhone) to their own key',
    !!keySrc && keySrc.indexOf('billToPhone') !== -1 && keySrc.indexOf('custInvoiceKey(') !== -1 &&
    keySrc.indexOf('billToPhone') < keySrc.indexOf('custInvoiceKey('));

  /* RUN invoiceEmailValues against a two-house bill and feed both renderers. Everything it
     stands on is lifted real — the status rule, the issue-date and due-date rules, the
     rows and number builders out of the shared block — never stubbed. */
  const lift = (src, name) => { const f = extractFn(src, name); if (!f) throw new Error(name + ' not found'); return f; };
  const constOf = (src, name) => { const m = src.match(new RegExp('(?:export )?const ' + name + ' = [^;\\n]+;')); if (!m) throw new Error(name + ' not found'); return m[0].replace(/^export /, ''); };
  const BOOK = [
    { id: 'dana', data: { name: 'Dana Pratt', phone: '(801) 555-0111', address: '1 Elm St, Lehi', housePrice: 400, measuredFeet: 160, customerNumber: '14' } },
    { id: 'kyle', data: { name: 'Kyle Pratt', phone: '8015552222', address: '2 Oak Ave, Lehi', billToPhone: '8015550111', housePrice: 350, measuredFeet: 0, customerNumber: '20' } }
  ];
  const INV = { id: '8015550111', data: { name: 'Dana Pratt', phone: '8015550111', install: 750, removal: 0, deposit: 100, credits: 25,
    changeFees: 0, newMemberFeeApplied: false, billedHouseIds: ['dana', 'kyle'],
    creditNotes: [{ reason: 'Referral', amount: 25 }], changeFeeNotes: [], invoicedAt: new Date('2026-10-12T12:00:00'), lastPaymentAt: new Date('2026-11-02T12:00:00') } };
  const ARCHIVED = { id: '8015559999', data: { name: 'Gone Customer', phone: '8015559999', install: 230, deposit: 230, credits: 0, changeFees: 0, newMemberFeeApplied: true,
    billedHouseIds: ['nobody'], invoicedAt: new Date('2026-10-12T12:00:00') } };
  let harness = null;
  try {
    const pre = [
      lift(moneySrc, 'centsOf'), lift(moneySrc, 'computeInvoiceStatus'), lift(moneySrc, 'fmtMoney'), lift(moneySrc, 'custInvoiceKey'),
      lift(moneySrc, 'invoiceSeasonYear'), lift(moneySrc, 'endOfFebruary'), lift(moneySrc, 'invoiceDueDate'),
      constOf(moneySrc, 'NEW_MEMBER_FEE'),
      lift(adminSrc, 'toJsDate'), lift(adminSrc, 'invoiceIssuedAt'), lift(adminSrc, 'niceDate'),
      constOf(adminSrc, 'VENMO_HANDLE'), constOf(adminSrc, 'PORTAL_ADDRESS'),
      lift(block, 'invoiceEmailRows'), lift(block, 'invoiceEmailNumber'), lift(block, 'invoiceEmailBlock'),
      lift(adminSrc, 'payerHouseOf'),
      'const perFootRate = 2.5; const siteContentCache = { phoneDisplay: "(801) 901-0011", email: "office@example.com" };',
      'const jobAddresses = BOOK; const invoiceById = new Map([[INV.id, INV], [ARCHIVED.id, ARCHIVED]]);',
      /* Stubbed on purpose: the claim is which record is handed on, not how a bill's houses are found. */
      'function billedHousesFor(key){ return key === INV.id ? BOOK : []; }',
      valuesSrc, targetSrc, keySrc
    ].join('\n');
    harness = new Function('BOOK', 'INV', 'ARCHIVED',
      pre + '\nreturn { values: invoiceEmailValues, target: invoicePdfTarget, keyFor: invoicePdfKeyFor, block: invoiceEmailBlock };')(BOOK, INV, ARCHIVED);
  } catch (err) { check('the admin harness assembles (lift, never stub)', false, String(err)); }
  if (harness) {
    const t = harness.target(INV.id);
    check('the target of a live bill is the payer\'s own record (Dana, not Kyle who is billed to her)',
      !!t && t.d && t.d.name === 'Dana Pratt' && t.key === INV.id);
    check('a house billed elsewhere resolves to the bill it is on', harness.keyFor(BOOK[1].data) === INV.id && harness.keyFor(BOOK[0].data) === INV.id);
    check('an unknown key is refused, not drawn as an empty bill', harness.target('0000000000') === null);
    const a = harness.target(ARCHIVED.id);
    check('an archived bill with no customer left still has a target, built off the invoice itself',
      !!a && a.d.name === 'Gone Customer' && a.d.phone === ARCHIVED.id && a.d.housePrice === 200,
      a && JSON.stringify(a.d));
    const v = harness.values(t.d, t.inv, t.key);
    check('the assembly: two house rows and the credit, the totals, the status, the number and the dates',
      v.rows.length === 3 && v.rows[0].label === '1 Elm St, Lehi' && v.rows[1].label === '2 Oak Ave, Lehi' && v.rows[2].credit === true &&
      v.total === 725 && v.paid === 100 && v.amountDue === 625 && v.status === 'Partial Payment' && v.properties === 2 &&
      v.invoiceNo === 'HU-2026-0111' && v.issued === 'Oct 12, 2026' && v.paidOn === 'Nov 2, 2026' && v.issuedOn instanceof Date,
      JSON.stringify({ rows: v.rows.length, total: v.total, paid: v.paid, due: v.amountDue, status: v.status, no: v.invoiceNo, issued: v.issued }));
    const html = harness.block(v);
    const pdfText = pdfStrings(invoicePdfBytes(v)).join('\n');
    const amounts = Array.from(new Set((html.match(/\$\d+\.\d\d/g) || [])));
    const lost = amounts.filter(m => pdfText.indexOf(m) === -1);
    check('every figure the emailed invoice prints is on the PDF (' + amounts.length + ' amounts)', amounts.length >= 5 && lost.length === 0, 'missing: ' + lost.join(', '));
    check('and the PDF names the payer, both houses, the number and the season the email names',
      ['Dana Pratt', '1 Elm St, Lehi', '2 Oak Ave, Lehi', 'HU-2026-0111', 'Invoice for 2026 season', 'Covers 2 properties', 'Partial Payment'].every(s => pdfText.indexOf(s) !== -1));
    const av = harness.values(a.d, a.inv, a.key);
    check('the archived bill draws its one row at the install total less the fee, and the fee as its own row',
      av.rows.length === 2 && av.rows[0].amount === 200 && av.rows[1].label === 'Installation fee' && av.rows[1].amount === 30 && av.status === 'Paid in Full');
  }

  /* ---- 8. The four doors, each wired, none a bare render. ---- */
  const listSrc = stripComments(extractFn(adminSrc, 'renderInvoicesList') || '');
  check('Invoice List: every row carries Download PDF and the rows are wired after the draw',
    listSrc.indexOf('data-invpdf="') !== -1 && listSrc.indexOf("querySelectorAll('[data-invpdf]')") !== -1 &&
    listSrc.indexOf('downloadInvoicePdf(btn.dataset.invpdf)') !== -1 &&
    listSrc.indexOf("querySelectorAll('[data-invpdf]')") > listSrc.indexOf('list.innerHTML = html'));
  const previewSrc = stripComments(extractFn(adminSrc, 'invUpdatePreview') || '');
  check('the preview: a Download PDF above each invoice, keyed to the bill the house is on',
    previewSrc.indexOf('data-invpdf="') !== -1 && previewSrc.indexOf('invoicePdfKeyFor(member.data)') !== -1 && previewSrc.indexOf('buildInvoiceDocHtml(member)') !== -1);
  const previewWire = between(admin, "getElementById('invPreviewDoc')?.addEventListener('click'", '});');
  check('the preview button is listened for by delegation (the box is rebuilt by innerHTML on every tick)',
    previewWire.indexOf("closest('[data-invpdf]')") !== -1 && previewWire.indexOf('downloadInvoicePdf(btn.dataset.invpdf)') !== -1);
  check('the send-yourself card has a Download PDF button', /id="invDownloadBtn"/.test(adminSrc));
  const cardWire = between(admin, "getElementById('invDownloadBtn').addEventListener('click'", '\n});');
  check('and it downloads the chosen customer\'s bill through the bill\'s key, saying so under the buttons',
    cardWire.indexOf('downloadInvoicePdf(invoicePdfKeyFor(member.data))') !== -1 && cardWire.indexOf("getElementById('invTestWho')") !== -1 &&
    cardWire.indexOf('Choose a customer first') !== -1);
  const billLine = between(admin, "data-ectinvoice=\"' + esc(key)", "line.style.display = 'flex'");
  check('Edit Customer: Download PDF sits beside Open invoice, only when there is an invoice',
    billLine.indexOf("data-ectinvpdf=\"' + esc(key)") !== -1 && /if\(inv\)\{\s*bits\.push\('<button[^']*data-ectinvpdf/.test(billLine));
  const tabsClick = stripComments(extractFn(adminSrc, 'editCustTabsClick') || '');
  const pdfAt = tabsClick.indexOf("closest('[data-ectinvpdf]')"), openAt = tabsClick.indexOf("closest('[data-ectinvoice]')");
  const pdfBranch = pdfAt !== -1 && openAt !== -1 ? tabsClick.slice(pdfAt, openAt) : '';
  check('Edit Customer: the download is handled before Open invoice, downloads, and RETURNS with the form still open',
    pdfAt !== -1 && openAt !== -1 && pdfAt < openAt && pdfBranch.indexOf('downloadInvoicePdf(pdfBtn.dataset.ectinvpdf)') !== -1 &&
    /return;/.test(pdfBranch) && pdfBranch.indexOf('editCustCancelBtn') === -1,
    'Open invoice closes the form on purpose (two editors on one customer); a download must not');

  finish();
})().catch(err => { check('the gate itself ran to the end', false, String(err && err.stack || err)); finish(); });

function finish() {
  console.log('\ninvoice-pdf: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
