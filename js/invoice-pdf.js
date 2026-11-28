/* js/invoice-pdf.js — THE INVOICE AS A FILE SOMEBODY CAN ATTACH ([[EM-44]], 2026-11-28).

   Addie: "we need to make invoices downloadable on the admin invoice page and costumers so
   we can send it to a new email if necessary." The invoice email goes to the address on the
   record and nothing else; the only way to get a bill to a different address was to retype
   it. This turns the invoice into a PDF the office can save and attach to any email.

   ⭐ IT DRAWS THE SAME INVOICE THE EMAIL CARRIES, FROM THE SAME FIGURES. `invoicePdfBytes`
   takes the very object `invoiceEmailBlock` takes (rows, totals, status, dates, bill-to,
   business) — assembled once by `invoiceEmailValues` in admin.html — so the PDF cannot
   name a figure the email does not. It is laid out as that document is: the business
   header, the invoice number and dates, Bill to, Description / Amount, the totals, Payment
   status, How to pay. If `invoiceEmailBlock` gains or loses a section, this does too.

   ⚠ NO LIBRARY, ON PURPOSE. A PDF of text and rules is a few hundred lines of plain
   structure, and the one dependency this repo has ever pulled from a CDN at run time is
   Firebase. Helvetica and Helvetica-Bold are the two fonts every PDF reader must carry,
   so nothing is embedded and the file is a few kilobytes.

   ⚠ TEXT IS WinAnsi (Latin-1 plus the curly quotes, dashes and the euro). A character the
   encoding cannot carry becomes "?" rather than a crash or a dropped row — a missing row on
   a bill is the quiet failure; a question mark in a name is one somebody can see and ask
   about. The minus sign the email draws (U+2212) becomes an ordinary hyphen.

   ⚠ PURE. No document, no window, no fetch, no Date read of its own unless the caller
   passes none — so the gate (invoice-pdf.test.js) can run it in Node, and two calls with
   the same figures and the same `generatedAt` produce byte-identical files. */

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const RIGHT = PAGE_W - MARGIN;
const BOTTOM = PAGE_H - MARGIN;

/* The invoice's own colours (#1E3B2C ink, #6E6858 slate, #E3E8DA line, the greens and the
   two status colours), as 0–1 RGB. */
const INK = [0.118, 0.231, 0.173];
const SLATE = [0.431, 0.408, 0.345];
const LINE = [0.890, 0.910, 0.855];
const GREEN = [0.243, 0.478, 0.357];
const GREEN_DARK = [0.180, 0.420, 0.243];
const GOLD = [0.847, 0.624, 0.239];
const EMBER = [0.878, 0.341, 0.294];
const BOX_PAID = [0.902, 0.949, 0.918];
const BOX_OPEN = [0.945, 0.961, 0.922];

/* Glyph widths for the two standard fonts, thousandths of the point size, for
   characters 32–126 in order. Used to right-align money and to wrap long labels. A byte
   outside that range is taken as an average width. */
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,
  556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,
  1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
  278,278,278,469,556,333,
  556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,
  334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,
  556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,
  975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
  333,278,333,584,556,333,
  556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,
  389,280,389,584];

/* Code points WinAnsi carries above 0x7F that are not simply Latin-1. */
const WIN_ANSI = {
  0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86,
  0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C,
  0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
  0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F,
  /* The email draws credits with a true minus sign; a hyphen is what the font has. */
  0x2212: 0x2D, 0x00A0: 0x20
};

/* A JS string to a "binary string" — one character per output byte — in WinAnsi. */
function winAnsi(str) {
  const s = String(str == null ? '' : str).replace(/[\r\n\t]+/g, ' ');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i);
    if (c > 0xFFFF) { i++; out += '?'; continue; }
    if (c >= 0x20 && c < 0x7F) out += s[i];
    /* 0x80–0xFF pass through: Latin-1, and a string this function has ALREADY encoded —
       the rows are encoded once to be wrapped and again when drawn, and a second pass
       that did not recognise its own output turned every dash into "?". */
    else if (c >= 0x80 && c <= 0xFF) out += String.fromCharCode(c);
    else if (WIN_ANSI[c] !== undefined) out += String.fromCharCode(WIN_ANSI[c]);
    else out += '?';
  }
  return out;
}

/* Inside a PDF string literal only three characters need a backslash. */
function pdfEscape(bin) {
  return bin.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function widthOf(bin, bold, size) {
  const table = bold ? W_BOLD : W_REG;
  let w = 0;
  for (let i = 0; i < bin.length; i++) {
    const c = bin.charCodeAt(i);
    w += (c >= 32 && c <= 126) ? table[c - 32] : (bold ? 611 : 556);
  }
  return w * size / 1000;
}

/* Greedy word wrap on measured widths. A single word wider than the column is cut by
   characters rather than allowed to run under the amount beside it. */
function wrapText(bin, bold, size, maxW) {
  const words = bin.split(' ').filter(function (w) { return w.length; });
  const lines = [];
  let cur = '';
  words.forEach(function (word) {
    while (widthOf(word, bold, size) > maxW && word.length > 1) {
      let cut = word.length - 1;
      while (cut > 1 && widthOf(word.slice(0, cut), bold, size) > maxW) cut--;
      if (cur) { lines.push(cur); cur = ''; }
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    const trial = cur ? cur + ' ' + word : word;
    if (cur && widthOf(trial, bold, size) > maxW) { lines.push(cur); cur = word; }
    else cur = trial;
  });
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function money(n) {
  const v = Number(n) || 0;
  return '$' + Math.abs(v).toFixed(2);
}

function rgb(c) { return c.map(function (x) { return x.toFixed(3); }).join(' '); }

/* One page's content stream, built op by op. y is measured from the TOP of the page here
   and turned round at the last moment, because an invoice is read top to bottom. */
function Page() {
  this.ops = [];
}
Page.prototype.text = function (x, yTop, str, opts) {
  const o = opts || {};
  const bin = winAnsi(str);
  if (!bin) return;
  const size = o.size || 10;
  const bold = !!o.bold;
  let x0 = x;
  if (o.align === 'right') x0 = x - widthOf(bin, bold, size);
  this.ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + size + ' Tf ' + rgb(o.colour || INK) + ' rg ' +
    x0.toFixed(2) + ' ' + (PAGE_H - yTop).toFixed(2) + ' Td (' + pdfEscape(bin) + ') Tj ET');
};
Page.prototype.rule = function (x1, x2, yTop, colour) {
  this.ops.push(rgb(colour || LINE) + ' RG 0.75 w ' + x1.toFixed(2) + ' ' + (PAGE_H - yTop).toFixed(2) +
    ' m ' + x2.toFixed(2) + ' ' + (PAGE_H - yTop).toFixed(2) + ' l S');
};
Page.prototype.box = function (x, yTop, w, h, colour) {
  this.ops.push(rgb(colour) + ' rg ' + x.toFixed(2) + ' ' + (PAGE_H - yTop - h).toFixed(2) + ' ' +
    w.toFixed(2) + ' ' + h.toFixed(2) + ' re f');
};
Page.prototype.stream = function () { return this.ops.join('\n'); };

/* The PDF file around the pages: catalog, page tree, the two fonts, the info block, then
   a page object and a content stream per page, an xref whose offsets are counted in bytes,
   and the trailer. Nothing is compressed, so a reader (and the gate) can see the text. */
function assemble(pages, title, generatedAt) {
  const objs = [];
  const kids = pages.map(function (_, i) { return (6 + 2 * i) + ' 0 R'; }).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push('<< /Type /Pages /Kids [' + kids + '] /Count ' + pages.length + ' >>');
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const d = generatedAt instanceof Date && !isNaN(generatedAt.getTime()) ? generatedAt : new Date(0);
  const p2 = function (n) { return String(n).padStart(2, '0'); };
  const stamp = d.getUTCFullYear() + p2(d.getUTCMonth() + 1) + p2(d.getUTCDate()) +
    p2(d.getUTCHours()) + p2(d.getUTCMinutes()) + p2(d.getUTCSeconds()) + 'Z';
  objs.push('<< /Title (' + pdfEscape(winAnsi(title)) + ') /Producer (Highlighting Utah) /CreationDate (D:' + stamp + ') >>');
  pages.forEach(function (page, i) {
    const content = page.stream();
    objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PAGE_W + ' ' + PAGE_H + '] ' +
      '/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + (7 + 2 * i) + ' 0 R >>');
    objs.push('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
  });
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objs.forEach(function (o, i) {
    offsets.push(out.length);
    out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n';
  });
  const xref = out.length;
  out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  offsets.forEach(function (off) { out += String(off).padStart(10, '0') + ' 00000 n \n'; });
  out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R /Info 5 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xFF;
  return bytes;
}

/* ---- The document ------------------------------------------------------------------- */

export function invoicePdfBytes(v) {
  v = v || {};
  const rows = Array.isArray(v.rows) ? v.rows : [];
  const biz = v.biz || {};
  const who = v.billTo || {};
  const paid = Number(v.paid) || 0;
  const isPaid = v.status === 'Paid in Full';
  const houses = Number(v.properties) || 0;
  const title = 'Highlighting Utah invoice ' + (v.invoiceNo || '') + (who.name ? ' - ' + who.name : '');

  const pages = [];
  let page = null;
  let y = 0;
  const descW = RIGHT - MARGIN - 120;      // the Description column; Amount takes the rest

  function tableHead() {
    page.text(MARGIN, y, 'DESCRIPTION', { size: 8.5, bold: true, colour: SLATE });
    page.text(RIGHT, y, 'AMOUNT', { size: 8.5, bold: true, colour: SLATE, align: 'right' });
    y += 7;
    page.rule(MARGIN, RIGHT, y);
    y += 16;
  }
  function newPage(continued) {
    page = new Page();
    pages.push(page);
    y = MARGIN;
    if (continued) {
      page.text(MARGIN, y + 10, 'Highlighting Utah', { size: 12, bold: true });
      page.text(RIGHT, y + 10, (v.invoiceNo ? v.invoiceNo + ' ' : '') + '(continued, page ' + pages.length + ')',
        { size: 9.5, colour: SLATE, align: 'right' });
      y += 24;
      page.rule(MARGIN, RIGHT, y);
      y += 22;
      tableHead();
    }
  }
  /* Enough room for what comes next, or a fresh page first. */
  function need(h, continued) {
    if (y + h > BOTTOM) newPage(continued !== false);
  }

  newPage(false);

  /* The business, and which invoice this is. */
  page.text(MARGIN, y + 18, 'Highlighting Utah', { size: 20, bold: true });
  page.text(MARGIN, y + 34, 'Christmas Lights Installation', { size: 10, colour: SLATE });
  let ly = y + 49;
  [biz.phone, biz.email, biz.site].forEach(function (line) {
    if (!line) return;
    page.text(MARGIN, ly, line, { size: 9.5, colour: SLATE });
    ly += 13;
  });
  let ry = y + 12;
  page.text(RIGHT, ry, v.season ? ('Invoice for ' + v.season + ' season') : 'Invoice', { size: 10, colour: SLATE, align: 'right' });
  ry += 15;
  if (v.invoiceNo) { page.text(RIGHT, ry, v.invoiceNo, { size: 11, bold: true, align: 'right' }); ry += 15; }
  if (v.issued) { page.text(RIGHT, ry, 'Issued ' + v.issued, { size: 10, colour: SLATE, align: 'right' }); ry += 14; }
  if (isPaid) { page.text(RIGHT, ry, 'Paid' + (v.paidOn ? ' ' + v.paidOn : ''), { size: 10, bold: true, colour: GREEN, align: 'right' }); ry += 14; }
  else if (v.due) { page.text(RIGHT, ry, 'Due ' + v.due, { size: 10, bold: true, align: 'right' }); ry += 14; }
  if (houses > 1) { page.text(RIGHT, ry, 'Covers ' + houses + ' properties', { size: 9.5, colour: SLATE, align: 'right' }); ry += 14; }
  y = Math.max(ly, ry) + 8;
  page.rule(MARGIN, RIGHT, y);
  y += 24;

  /* Bill to. */
  page.text(MARGIN, y, 'BILL TO', { size: 8.5, bold: true, colour: SLATE });
  y += 15;
  page.text(MARGIN, y, who.name || '', { size: 12, bold: true });
  y += 15;
  wrapText(winAnsi(who.address || ''), false, 10, descW + 60).forEach(function (line) {
    if (!line) return;
    page.text(MARGIN, y, line, { size: 10, colour: SLATE });
    y += 13;
  });
  if (who.phone) { page.text(MARGIN, y, who.phone, { size: 10, colour: SLATE }); y += 13; }
  y += 14;

  /* What it is for. */
  tableHead();
  rows.forEach(function (r) {
    const colour = r.credit ? GREEN : INK;
    const labelLines = wrapText(winAnsi(r.label == null ? '' : r.label), !!r.sub, 10.5, descW);
    const subLines = r.sub ? wrapText(winAnsi(r.sub), false, 9, descW) : [];
    const h = labelLines.length * 13 + subLines.length * 12 + 10;
    need(h);
    let ly2 = y;
    labelLines.forEach(function (line) { page.text(MARGIN, ly2, line, { size: 10.5, bold: !!r.sub, colour: colour }); ly2 += 13; });
    subLines.forEach(function (line) { page.text(MARGIN, ly2, line, { size: 9, colour: SLATE }); ly2 += 12; });
    page.text(RIGHT, y, (r.credit ? '-' : '') + money(r.amount), { size: 10.5, colour: colour, align: 'right' });
    y += h - 4;
    page.rule(MARGIN, RIGHT, y);
    y += 14;
  });

  /* The totals, on the right as the printed invoice has them. */
  const totalsH = 60 + (paid > 0 ? 16 : 0);
  need(totalsH);
  const tx = RIGHT - 250;
  page.text(tx, y, 'Total', { size: 10.5, colour: SLATE });
  page.text(RIGHT, y, money(v.total), { size: 10.5, colour: SLATE, align: 'right' });
  y += 16;
  if (paid > 0) {
    page.text(tx, y, 'Payment received' + (v.paidOn ? ' - ' + v.paidOn : ''), { size: 10.5, colour: SLATE });
    page.text(RIGHT, y, '-' + money(paid), { size: 10.5, colour: SLATE, align: 'right' });
    y += 16;
  }
  page.rule(tx, RIGHT, y - 4);
  y += 14;
  page.text(tx, y, isPaid ? 'Amount paid' : 'Amount due', { size: 14, bold: true });
  page.text(RIGHT, y, money(isPaid ? paid : v.amountDue), { size: 14, bold: true, align: 'right' });
  y += 30;

  /* Payment status. */
  if (v.status) {
    need(48 + 18);
    page.box(MARGIN, y - 14, RIGHT - MARGIN, 48, isPaid ? BOX_PAID : BOX_OPEN);
    page.text(MARGIN + 14, y, 'PAYMENT STATUS', { size: 8.5, bold: true, colour: SLATE });
    y += 17;
    const sc = isPaid ? GREEN_DARK : (v.status === 'Partial Payment' ? GOLD : EMBER);
    page.text(MARGIN + 14, y, String(v.status) + (isPaid && v.paidOn ? ' - ' + v.paidOn : ''), { size: 11, bold: true, colour: sc });
    y += 36;
  }

  /* How to pay — nothing here once the balance is settled. The same two ways as the
     email (EM-30): online and Venmo, no cheque line. */
  if (!isPaid) {
    need(70);
    page.rule(MARGIN, RIGHT, y - 6);
    y += 14;
    page.text(MARGIN, y, 'HOW TO PAY', { size: 8.5, bold: true, colour: SLATE });
    y += 15;
    if (biz.site) { page.text(MARGIN, y, 'Online - ' + biz.site + ', sign in to your member portal', { size: 10 }); y += 14; }
    if (v.venmo) { page.text(MARGIN, y, 'Venmo - @' + v.venmo, { size: 10 }); y += 14; }
  }

  return assemble(pages, title, v.generatedAt);
}

/* The file's name: the business, the invoice number and the payer, with anything a file
   system refuses taken out. "invoice.pdf" alone is the fallback, never an empty name. */
export function invoicePdfFilename(v) {
  v = v || {};
  const who = (v.billTo && v.billTo.name) || '';
  const raw = 'Highlighting Utah invoice ' + (v.invoiceNo || '') + (who ? ' - ' + who : '');
  const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '').replace(/\s+/g, ' ').trim();
  return (clean || 'invoice') + '.pdf';
}
