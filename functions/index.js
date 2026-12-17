/**
 * Highlighting Utah — Cloud Functions
 *
 * PayPal integration: creates an order for a customer's balance + tip,
 * captures it when they approve, and records the payment on their invoice
 * in Firestore automatically. No card numbers or secrets ever touch the
 * website itself — this file is the only place that talks to PayPal.
 *
 * Setup (run once from the project root, after `firebase login`):
 *   firebase functions:secrets:set PAYPAL_CLIENT_ID
 *   firebase functions:secrets:set PAYPAL_CLIENT_SECRET
 *   firebase functions:secrets:set PAYPAL_WEBHOOK_ID
 *   firebase functions:secrets:set PAYPAL_ENV        (type: sandbox  or  live)
 *
 * Then deploy with:
 *   firebase deploy --only functions
 *
 * After the first deploy, copy the URL it prints for `paypalWebhook` and
 * paste it into your PayPal Developer app's Webhooks section, subscribed
 * to the "Payment capture completed" event.
 */

const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const crypto = require('crypto');

admin.initializeApp();
const db = admin.firestore();

const PAYPAL_CLIENT_ID = defineSecret('PAYPAL_CLIENT_ID');
const PAYPAL_CLIENT_SECRET = defineSecret('PAYPAL_CLIENT_SECRET');
const PAYPAL_WEBHOOK_ID = defineSecret('PAYPAL_WEBHOOK_ID');
const PAYPAL_ENV = defineSecret('PAYPAL_ENV'); // "sandbox" or "live"

// Same Cloudinary account admin.html already uploads to (CLOUDINARY_CLOUD
// there), signed here so the public quote form never sees an upload preset
// name it could reuse to post arbitrary files into the account.
//   firebase functions:secrets:set CLOUDINARY_API_KEY
//   firebase functions:secrets:set CLOUDINARY_API_SECRET
const CLOUDINARY_CLOUD_NAME = 'highlighting-utah';
const CLOUDINARY_API_KEY = defineSecret('CLOUDINARY_API_KEY');
const CLOUDINARY_API_SECRET = defineSecret('CLOUDINARY_API_SECRET');

function paypalApiBase(env) {
  return env === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
}

async function getPaypalAccessToken(clientId, secret, env) {
  const base = paypalApiBase(env);
  const auth = Buffer.from(clientId + ':' + secret).toString('base64');
  const res = await fetch(base + '/v1/oauth2/token', {
    method: 'POST',
    headers: {
      'Authorization': 'Basic ' + auth,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error('PayPal auth failed: ' + text);
  }
  const data = await res.json();
  return data.access_token;
}


/**
 * Emails a payment receipt. Called after a payment has been recorded.
 *
 * Which template depends on whether the payment cleared the balance:
 *   balance now zero -> "Nightly Auto-Invoice - Paid Receipt" (existing wording)
 *   balance remaining -> "Payment Received - Balance Remaining" (new)
 *
 * Deliberately quiet in three cases, all agreed with Addie 2026-08-11:
 *   - payments under RECEIPT_MIN_AMOUNT, so a token payment doesn't send mail
 *   - corrections, where the deposit went DOWN or didn't move
 *   - a receipt already sent for this same deposit figure, which is what stops
 *     a PayPal capture and its webhook both emailing the same payment
 *
 * Never throws. A failed receipt must not roll back a recorded payment - the
 * money landing is what matters, the email is a courtesy.
 */
const RECEIPT_MIN_AMOUNT = 10;

async function sendPaymentReceipt(invoiceId, { paidNow }) {
  const invRef = db.collection('invoices').doc(invoiceId);
  // Records why a receipt did not go out, on the invoice itself, so a failure
  // that happened at 2am with nobody watching still shows up in admin later.
  // Nothing here is ever allowed to fail silently.
  const fail = async (why) => {
    console.error('Payment receipt not sent for ' + invoiceId + ': ' + why);
    try {
      await invRef.update({
        receiptError: why,
        receiptErrorAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (e) { /* invoice vanished; the console line above is the record */ }
  };
  try {
    if (!(paidNow >= RECEIPT_MIN_AMOUNT)) return;   // by design, not a failure

    const snap = await invRef.get();
    if (!snap.exists) { console.error('Payment receipt: no invoice ' + invoiceId); return; }
    const inv = snap.data();

    const deposit = Number(inv.deposit) || 0;
    if (inv.receiptSentForDeposit === deposit) return;   // by design: already sent for this figure

    const total = (Number(inv.install) || 0) + (Number(inv.removal) || 0) + (Number(inv.changeFees) || 0);
    const credits = Number(inv.credits) || 0;
    const amountDue = Math.max(0, total - credits - deposit);
    const email = (inv.email || '').trim();
    if (!email) return fail('This customer has no email address on their record, so no payment receipt could be sent. The payment itself was recorded correctly.');

    const emailSettingsSnap = await db.collection('settings').doc('emailjs').get();
    const emailSettings = emailSettingsSnap.exists ? emailSettingsSnap.data() : {};
    const { serviceId, templateId, privateKey, publicKey } = emailSettings;
    if (!serviceId || !templateId || !privateKey) return fail('The EmailJS keys are missing or incomplete under Automation Emails > EmailJS Setup, so no payment receipt could be sent. The payment itself was recorded correctly.');

    const paidInFull = amountDue <= 0;
    const templateName = paidInFull
      ? 'Nightly Auto-Invoice \u2014 Paid Receipt'
      : 'Payment Received \u2014 Balance Remaining';
    const tplSnap = await findTemplateSnapByName(templateName);

    let body;
    let tplData = null;
    if (tplSnap.empty) {
      // A renamed or deleted template must not silently swallow the receipt: the
      // email still goes out from a built-in body, and the gap is recorded on the
      // invoice so the missing template gets noticed and restored.
      await fail('There is no email template named "' + templateName + '", so a plain built-in version was sent instead. Create it under Automation Emails > Templates > Billing, spelled exactly that way.');
      body = paidInFull
        ? 'Hi {{name}},<br><br>Thank you \u2014 your Christmas lights invoice is paid in full.<br><br>Amount paid: {{amount_paid}}<br><br>{{view_portal_button}}<br><br>\u2014 Highlighting Utah'
        : 'Hi {{name}},<br><br>Thanks \u2014 we have received your payment of {{payment_amount}}.<br><br>Invoice total: {{amount_total}}<br>Paid so far: {{amount_paid}}<br>Amount still due: {{amount_due}}<br><br>You can finish paying any time using the button below.<br><br>{{pay_button}} {{venmo_button}}<br><br>\u2014 Highlighting Utah';
    } else {
      tplData = tplSnap.docs[0].data();
      body = tplData.body || '';
    }
    /* Named after what the customer is being told, not after the template that
       happened to supply it — a paid receipt and a part-payment are different
       sentences in an inbox. */
    const receiptSubject = templateSubjectOr(tplData, paidInFull
      ? 'Your Highlighting Utah invoice \u2014 paid in full'
      : 'We received your payment \u2014 Highlighting Utah');

    const portalUrl = 'https://highlightingutah.com/#/payment'
      + (inv.portalToken ? ('?token=' + inv.portalToken) : '');
    const venmoUrl = 'https://venmo.com/HighLightingUtah?txn=pay&amount='
      + amountDue.toFixed(2) + '&note=' + encodeURIComponent('Christmas Lights');
    const messagesUrl = 'https://highlightingutah.com/#/contact';
    const btnStyleGold = 'display:inline-block; padding:12px 28px; border-radius:8px; text-decoration:none; font-weight:bold; font-family:Arial,sans-serif; font-size:15px; margin:6px 8px 6px 0; background:#D89F3D; color:#1E3B2C;';

    body = body.split('{{name}}').join(inv.name || 'there');
    body = body.split('{{payment_amount}}').join('$' + paidNow.toFixed(2));
    body = body.split('{{amount_total}}').join('$' + Math.max(0, total - credits).toFixed(2));
    body = body.split('{{amount_paid}}').join('$' + deposit.toFixed(2));
    body = body.split('{{amount_due}}').join('$' + amountDue.toFixed(2));
    body = body.split('{{feet_line}}').join('');
    body = body.split('{{new_member_fee_line}}').join('');
    body = body.split('{{credit_lines}}').join('');
    body = body.split('{{fee_lines}}').join('');
    body = body.split('{{portal_link}}').join(portalUrl);
    body = body.split('{{portal_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">Log Into Your Portal</a>');
    body = body.split('{{pay_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">Pay Your Invoice</a>');
    body = body.split('{{view_portal_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">View Your Portal</a>');
    body = body.split('{{venmo_link}}').join(venmoUrl);
    body = body.split('{{venmo_button}}').join('<a href="' + venmoUrl + '" style="' + btnStyleGold + '">Pay with Venmo</a>');
    body = body.split('{{message_link}}').join(messagesUrl);
    body = body.replace(/\n/g, '<br>');

    const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: serviceId,
        template_id: templateId,
        user_id: publicKey || '',
        accessToken: privateKey,
        template_params: { to_email: email, to_name: inv.name || '', subject: receiptSubject, body: body, message: body }
      })
    });
    if (!res.ok) {
      const text = await res.text();
      return fail('The email service rejected the payment receipt: ' + text + ' The payment itself was recorded correctly.');
    }

    await invRef.update({
      receiptSentForDeposit: deposit,
      receiptSentAt: admin.firestore.FieldValue.serverTimestamp(),
      receiptError: '',
      receiptErrorAt: null
    });
  } catch (err) {
    await fail('Payment receipt failed to send: ' + ((err && err.message) || err) + ' The payment itself was recorded correctly.');
  }
}


/**
 * Finds an email template by name, ignoring dash style, spacing and case.
 * Exact-character matching quietly failed whenever a template was typed with
 * a hyphen instead of an em dash, which sent the built-in fallback wording
 * instead of the real template - with nothing to say it had happened.
 */
function tplNameKey(n) {
  return String(n || '')
    .replace(/[\u2010-\u2015\u2212-]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
/* ⭐ THE SERVER'S HALF OF "EVERY EMAIL SAYS WHAT IT IS" (added 2026-08-31).
 * The browser copy is `emailSubjectFor` / `defaultEmailSubject` in admin.html.
 * These two are deliberately SIMPLER than that pair and must stay so: the
 * server only ever sends the two billing emails, so it needs the billing
 * fallback and nothing else — no RSVP, no quote, no token resolution.
 *
 * ⚠ THE TEMPLATE'S OWN SUBJECT WINS, exactly as it does in the browser, so the
 * office sets it once under Automation Emails > Templates and both surfaces
 * obey it. A blank one falls back rather than sending an empty subject line.
 *
 * ⚠ AND THE FALLBACK MATTERS MORE HERE THAN ANYWHERE. This is the nightly run:
 * nobody is watching it, and no template saved before today has the field.
 */
function templateSubjectOr(tplData, fallback) {
  const s = String((tplData && tplData.subject) || '').trim();
  return s || fallback;
}

/* ⭐ WHICH TEMPLATE THE NIGHTLY INVOICE SENDS IS PICKED IN THE ADMIN PORTAL
   (added 2026-10-07, [[EM-25]]). Asked in chat: "Is there a way in nightly automation
   that I can pick what template sends with the invoice as well?" — "Yeah lets build that".
   Two dropdowns beside the nightly switch save `unpaidTemplateName` and
   `paidTemplateName` on settings/nightlyInvoiceAutomation. Blank means the name this run
   has always used, so nothing changes for anybody until a different one is picked.
   ⚠ A PICK THAT CANNOT BE FOUND FALLS BACK, IN ORDER: the picked name, then the standard
   name, then the built-in wording — a deleted or renamed template must never stop a bill
   going out. Each step down is written to the run log so the office can see it.
   ⚠ BY NAME, NOT BY ID, the same as every other template picker in admin.html
   (quoteTemplateNames), so a template can be deleted and remade under its name. */
const NIGHTLY_UNPAID_TEMPLATE = 'Nightly Auto-Invoice \u2014 Unpaid';
const NIGHTLY_PAID_TEMPLATE = 'Nightly Auto-Invoice \u2014 Paid Receipt';
function nightlyInvoiceTemplateNameServer(settings, paidInFull) {
  const s = settings || {};
  const picked = String((paidInFull ? s.paidTemplateName : s.unpaidTemplateName) || '').trim();
  return picked || (paidInFull ? NIGHTLY_PAID_TEMPLATE : NIGHTLY_UNPAID_TEMPLATE);
}

/* ⭐ THE ONE SHE EDITED LAST IS THE ONE THAT SENDS (2026-10-15, [[EM-35]]).
 * Addie, told she had two templates under one name and should delete the spare:
 * *"Why do I need to delete the old copy and make a new one. Can you make it so that
 * it will register changes?"*
 *
 * ⛔ TWO TEMPLATES CAN SHARE A NAME AND EVERY SENDER LOOKS ONE UP BY NAME, so before
 * this the winner was whichever Firestore handed back first — `where(…).limit(1)` here
 * and `.find()` in admin.html, both arbitrary and neither stable. Editing "the"
 * template could therefore leave the other copy, with the old wording, as the one that
 * reaches customers; an edit that does not register reads as the editor being broken.
 * ⚠ A BLANK ONE CAN NEVER BE THE RIGHT ANSWER and is ranked below any copy that has a
 * body — the shipped-template filler patches an empty shell by itself, so a shell could
 * otherwise be the most recently touched copy and win with nothing in it.
 * ⚠ AND THE LAST TIEBREAK IS THE DOCUMENT ID, not arrival order: two undated copies
 * must pick the same one on every run, or the wording changes between sends with
 * nothing on the record to explain it.
 * ⚠ The browser's copy is `pickNewestTemplate` in admin.html. Change one, change the
 * other, in the same push — `template-pick.test.js` runs both over the same templates
 * and fails if they disagree about the winner. */
function tplEditedMillisServer(d) {
  const v = (d && typeof d.data === 'function' ? (d.data() || {}) : (d || {}));
  const stamp = v.updatedAt || v.createdAt;
  if (!stamp) return 0;
  if (typeof stamp.toMillis === 'function') return Number(stamp.toMillis()) || 0;
  if (typeof stamp._seconds === 'number') return stamp._seconds * 1000;
  if (typeof stamp.seconds === 'number') return stamp.seconds * 1000;
  const ms = Date.parse(stamp);
  return isNaN(ms) ? 0 : ms;
}
function pickNewestTemplateServer(docs) {
  const rank = (d) => (String(((d.data && d.data()) || {}).body || '').trim() ? 1 : 0);
  return (docs || []).slice().sort((a, b) =>
    (rank(b) - rank(a)) ||
    (tplEditedMillisServer(b) - tplEditedMillisServer(a)) ||
    String(a.id).localeCompare(String(b.id))
  )[0];
}

async function findTemplateSnapByName(name) {
  /* ONE path, deliberately: the exact-name query that used to short-circuit here
     returned an arbitrary one of the duplicates, so the picker below could never see
     the copy she had just edited. `emailTemplates` is a couple of dozen documents. */
  const all = await db.collection('emailTemplates').get();
  const want = tplNameKey(name);
  const hits = all.docs.filter((d) => tplNameKey((d.data() || {}).name) === want);
  if (!hits.length) return { empty: true, docs: [] };
  return { empty: false, docs: [pickNewestTemplateServer(hits)] };
}

/**
 * Records a captured PayPal payment on the matching invoice.
 * Safe to call more than once for the same captureId — it only
 * applies each real-world payment to the invoice a single time.
 */
async function recordPaypalPayment(phone, { captureId, tip, serviceAmount, houseId }) {
  const invRef = db.collection('invoices').doc(phone);
  let recorded = false;
  let orphaned = false;
  await db.runTransaction(async (t) => {
    // Reset per attempt: Firestore retries a contended transaction, and a flag
    // left set by an abandoned attempt would file a payment that did land.
    recorded = false;
    orphaned = false;
    const snap = await t.get(invRef);
    /* The card has already been charged by the time we get here. If there is no
       invoice under this key the money is real and the record is missing — this
       used to `return` silently, leaving no log, no alert, and a customer whose
       screen still said "Paid in Full". It is reachable in normal use: portalSave
       moves the invoice doc when a customer changes their phone or email, so
       anyone who updates their number between opening the pay screen and
       approving the payment lands here. File it and raise the alarm instead. */
    if (!snap.exists) { orphaned = true; return; }
    const inv = snap.data();
    const existingPayments = inv.paypalPayments || [];
    if (existingPayments.some((p) => p.captureId === captureId)) return; // already recorded
    recorded = true;
    const upd = {
      deposit: admin.firestore.FieldValue.increment(serviceAmount),
      tipTotal: admin.firestore.FieldValue.increment(tip),
      lastPaymentMethod: 'paypal',
      lastPaymentAt: admin.firestore.FieldValue.serverTimestamp(),
      paypalPayments: admin.firestore.FieldValue.arrayUnion({
        captureId,
        tip,
        serviceAmount,
        houseId: houseId || '',
        capturedAt: new Date().toISOString()
      })
    };
    /* ⭐ PAID FOR ONE HOUSE ([[MON-87]]). The money still lands on the account's one
       deposit, so every balance on every screen is unchanged; this records WHICH house
       it was for, so that house reads paid and the other still shows what it owes.
       Only a house that is on this bill — anything else stays untagged money. */
    if (houseId && Array.isArray(inv.billedHouseIds) && inv.billedHouseIds.indexOf(houseId) !== -1) {
      upd['housePayments.' + houseId] = admin.firestore.FieldValue.increment(serviceAmount);
    }
    t.update(invRef, upd);
  });
  // Outside the transaction on purpose: the payment is already safely written,
  // and a slow or failed email must never roll it back. Both paypalCaptureOrder
  // and the webhook come through here, and the receiptSentForDeposit guard
  // inside sendPaymentReceipt stops them emailing the same payment twice.
  /* The payment ledger (payments collection). Only when this call is the one
     that actually recorded the money — `recorded` is false for a duplicate
     capture, and BOTH the browser and the webhook come through here for the
     same payment, so writing unconditionally would double every card payment
     in the ledger. Appended after the money is safely on the invoice, and
     wrapped, because losing the audit row must never cost the payment. */
  if (recorded) {
    try {
      await db.collection('payments').add({
        invoiceKey: phone,
        name: '',
        amount: Number(serviceAmount) || 0,
        houseId: houseId || '',
        method: 'paypal',
        paidAt: admin.firestore.FieldValue.serverTimestamp(),
        enteredBy: 'paypal',
        ref: String(captureId || ''),
        note: (Number(tip) || 0) > 0
          ? 'Card payment, plus a $' + (Number(tip) || 0).toFixed(2) + ' tip'
          : 'Card payment',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (e) {
      console.error('[HU] payment ledger write failed for capture', captureId, e);
    }
  }

  if (recorded) await sendPaymentReceipt(phone, { paidNow: Number(serviceAmount) || 0 });

  if (orphaned) await recordUnmatchedPayment(phone, { captureId, tip, serviceAmount });
}

/* A captured payment with no invoice to put it on. Filed so the money is never
 * just lost, and texted to the office so somebody actually goes and looks.
 * The doc ID is the captureId, so the webhook and the browser both landing here
 * for the same payment write one record, not two. */
async function recordUnmatchedPayment(phone, { captureId, tip, serviceAmount }) {
  try {
    await db.collection('unmatchedPayments').doc(String(captureId)).set({
      phone: phone,
      captureId: captureId,
      tip: Number(tip) || 0,
      serviceAmount: Number(serviceAmount) || 0,
      reason: 'No invoice document exists for this key — it may have moved when the customer changed their phone or email.',
      resolved: false,
      capturedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
  } catch (e) {
    // Nothing else can be done here, but it must be loud in the logs.
    console.error('[HU] FAILED to file an unmatched PayPal payment', captureId, phone, e);
  }
  /* ⭐ AND IT GOES IN THE SYSTEM INBOX (added 2026-08-30). Addie: "we need unmatched
     invoice to come up in system inbox before we send it out."

     ⚠ THE TEXT WAS THE ONLY THING THAT EVER SAID SO, and a text is gone the moment you
     look away. The money is real, it is ours, and the customer it came from still reads as
     owing — so somebody chases a bill that has already been paid. A note keeps until
     somebody deals with it, which is the whole difference.

     ⚠ BEST-EFFORT, LIKE THE TEXT BESIDE IT. This runs inside the payment path: the card
     has already been charged, and nothing here may throw back into it. A note that fails
     is logged and the money is still filed.

     ⚠ ONE NOTE PER CAPTURE, not per attempt. The document id above is the captureId
     precisely so the webhook and the browser both landing here write one record; this
     guard is the same idea for the Inbox, so a retried webhook cannot post twice. */
  try {
    const already = await db.collection('messages')
      .where('topic', '==', 'Payment With No Bill')
      .where('ref', '==', String(captureId)).limit(1).get();
    if (already.empty) {
      await db.collection('messages').add({
        topic: 'Payment With No Bill', folder: 'System',
        name: '', phone: phone || '', email: '', contactMethod: '',
        ref: String(captureId),
        message: 'A card payment of $' + (Number(serviceAmount) || 0).toFixed(2) +
                 ' from ' + (phone || 'an unknown number') + ' went through, but no invoice ' +
                 'could be found to put it against — usually because the phone or email the ' +
                 'bill is filed under changed after the invoice was written. The money is ' +
                 'ours and is safe, but that customer still reads as owing, so they may be ' +
                 'chased for a bill they have already paid. It is on the Invoices tab beside ' +
                 'them, and in Health Check under "A card payment that found no bill".',
        autoQueuedToWarehouse: false, needsReassign: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
  } catch (e) {
    console.error('[HU] unmatched-payment inbox note failed:', e);
  }
  /* ⛔ THE TEXT THAT USED TO SIT HERE IS GONE (2026-09-11), AND NOTHING REPLACES IT.
     It read alertPhone off settings/nightlyInvoiceAutomation and handed it to
     twilioSendRaw, on credentials that never worked — so it has never arrived, and
     the note above is what has actually been telling the office all along. The note is
     raised BEFORE this point on purpose and is the alert; see the comment on it. */
}

/* ⭐ LAST SEASON'S CARRIED BALANCE — SERVER COPY (added 2026-09-01).
 *
 * ⚠ js/money.js has its own copy (ARREARS_KIND, arrearsOnInvoice,
 * arrearsOutstanding). Change both, in the same push — money-parity.test.js
 * feeds the two identical invoices and fails the build if they disagree. This
 * one decides what a CARD IS ACTUALLY CHARGED, so a drift here is the office
 * screen and the payment button asking a customer for two different amounts.
 *
 * The full reasoning is written out once, over the browser copy. In short: the
 * debt rides in the fee ledger as a note tagged `arrears`, payments are read
 * oldest-debt-first, and a customer is not scheduled until the whole carried
 * amount is covered by payment or credit.
 */
const ARREARS_KIND_SERVER = 'arrears';
function arrearsOnInvoiceServer(inv) {
  const notes = (inv && Array.isArray(inv.changeFeeNotes)) ? inv.changeFeeNotes : [];
  return notes.reduce(function (sum, n) {
    return sum + ((n && n.kind === ARREARS_KIND_SERVER) ? (Number(n.amount) || 0) : 0);
  }, 0);
}
/* Which season a carried debt is FROM — the year they fell behind, not today's.
 * ⚠ admin.html has arrearsYearOnInvoice, which is the same two steps: the note's own
 * `year`, else the four-digit year out of its reason text so a line written before the
 * field existed still names itself. Kept in step by arrears-hold.test.js, which runs
 * both over the same notes — the portal and the office screen naming different years
 * for one debt is exactly what "charged twice" looks like to a customer. */
function arrearsYearServer(inv) {
  const notes = (inv && Array.isArray(inv.changeFeeNotes)) ? inv.changeFeeNotes : [];
  const note = notes.filter(function (n) { return n && n.kind === ARREARS_KIND_SERVER; })[0];
  if (!note) return null;
  if (note.year) return String(note.year);
  const m = /(\d{4})/.exec(note.reason || '');
  return m ? m[1] : null;
}
function arrearsOutstandingServer(inv) {
  const owed = centsOf(arrearsOnInvoiceServer(inv));
  if (owed <= 0) return 0;
  const paid = centsOf((inv && inv.deposit) || 0) + centsOf((inv && inv.credits) || 0);
  return Math.max(0, owed - paid) / 100;
}

// Called from the Member Portal right before showing the PayPal button.
// Figures out what's actually owed and creates a matching PayPal order.
exports.paypalCreateOrder = onCall(
  { secrets: [PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_ENV] },
  async (request) => {
    const { phone, tipAmount, payAll, houseId } = request.data || {};
    if (!phone) throw new HttpsError('invalid-argument', 'Missing phone.');

    const invSnap = await db.collection('invoices').doc(phone).get();
    if (!invSnap.exists) throw new HttpsError('not-found', 'No invoice found for this phone.');
    const inv = invSnap.data();
    const total = (Number(inv.install) || 0) + (Number(inv.removal) || 0) + (Number(inv.changeFees) || 0);
    const credits = Number(inv.credits) || 0;
    const paid = Number(inv.deposit) || 0;
    const balanceDue = Math.max(0, total - credits - paid);
    const tip = Math.max(0, Number(tipAmount) || 0);
    /* ⭐ ONE SEASON AT A TIME (2026-09-01). Addie: "I don't want them to type there
       amount because then we can't trust if someone paid in full. Can we do a one year
       payment than next years payment will show up after they paid that year?"

       So the customer is never asked to choose a figure. While last season's carried
       balance is outstanding, THAT is what the button charges — nothing else. Once it is
       paid the same button comes back offering this year's, because this recalculates
       from the invoice every time the panel is opened.

       ⚠ IT MAKES A PART PAYMENT POSSIBLE AT ALL. Before this the button charged the
       whole balance, so somebody who owed $400 from last season on an $850 bill could
       not pay the $400 that would get their lights hung — they had to pay all of it or
       use Venmo.

       ⚠ CAPPED AT THE BALANCE. A carried figure larger than what is left on the bill
       (a credit applied since, say) must never charge more than they owe. */
    const arrearsLeft = Math.min(arrearsOutstandingServer(inv), balanceDue);
    /* ⭐ AND SINCE 2026-08-31 THEY CAN CHOOSE THE OTHER ONE. Addie: "2 button options
       for last year and full payment." The default is unchanged — last season, chosen
       for them — but somebody who would rather clear the whole account in one go no
       longer has to ring the office or fall back to Venmo to do it.

       ⚠ A FLAG, NOT AN AMOUNT. `payAll` only picks between two figures this function
       has just worked out from the invoice itself. A caller cannot name a number, so
       the worst a forged request can do is pay MORE of their own bill than the page
       offered — which is why this needs no further guard. */
    const payingLastSeason = arrearsLeft > 0 && !payAll && !houseId;
    let chargeAmount = (payingLastSeason ? arrearsLeft : balanceDue) + tip;
    /* ⭐ PAY FOR ONE HOUSE ([[MON-87]]). Addie: "some people share an account but
       sometimes they pay for both houses and sometimes they pay seperatley." Still a
       choice, never an amount: the house's share is worked out here from the bill
       (houseBalancesServer), exactly as the whole balance is above.
       ⚠ NOT WHILE LAST SEASON IS OWING. One season at a time (MON-37) is about the
       account, and last season is the paying house's — so the house buttons wait until
       it is cleared, and the portal does not offer them. */
    let payHouse = '';
    if (houseId) {
      if (arrearsLeft > 0) throw new HttpsError('failed-precondition', 'Last season has to be paid first.');
      const records = await billedHouseRecordsServer(inv);
      const row = houseBalancesForBillServer(phone, inv, records)
        .find(function (r) { return r.id === String(houseId); });
      if (!row) throw new HttpsError('invalid-argument', 'That house is not on this bill.');
      payHouse = row.id;
      chargeAmount = Math.min(row.due, balanceDue) + tip;
    }

    if (chargeAmount <= 0) throw new HttpsError('failed-precondition', 'Nothing due to charge.');

    const env = PAYPAL_ENV.value() || 'sandbox';
    const token = await getPaypalAccessToken(PAYPAL_CLIENT_ID.value(), PAYPAL_CLIENT_SECRET.value(), env);
    const base = paypalApiBase(env);

    const orderRes = await fetch(base + '/v2/checkout/orders', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{
          custom_id: payHouse ? (phone + PAY_HOUSE_TAG + payHouse) : phone,
          description: 'Christmas Lights' + (tip > 0 ? ' + Tip' : ''),
          amount: { currency_code: 'USD', value: chargeAmount.toFixed(2) }
        }]
      })
    });
    if (!orderRes.ok) {
      const text = await orderRes.text();
      throw new HttpsError('internal', 'PayPal order creation failed: ' + text);
    }
    const order = await orderRes.json();
    /* ⚠ THE PORTAL HAS TO BE ABLE TO SAY WHICH YEAR THIS IS FOR. Addie: "we need to
       emphasize that is last years payment so someone doesn't get mad and think they are
       charged twice." A button showing a number smaller than the balance, with nothing
       saying why, reads as a mistake or a double charge. */
    return { orderID: order.id, balanceDue, tip, total: chargeAmount,
             payingLastSeason, arrearsLeft, houseId: payHouse,
             arrearsSeason: arrearsYearServer(inv) || '' };
  }
);

// Called right after the customer approves payment in the PayPal popup.
// Actually captures the money, then records it on their invoice.
exports.paypalCaptureOrder = onCall(
  { secrets: [PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_ENV] },
  async (request) => {
    const { orderID, phone, tipAmount } = request.data || {};
    if (!orderID || !phone) throw new HttpsError('invalid-argument', 'Missing orderID or phone.');

    const env = PAYPAL_ENV.value() || 'sandbox';
    const token = await getPaypalAccessToken(PAYPAL_CLIENT_ID.value(), PAYPAL_CLIENT_SECRET.value(), env);
    const base = paypalApiBase(env);

    const captureRes = await fetch(base + '/v2/checkout/orders/' + orderID + '/capture', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }
    });
    const captureData = await captureRes.json();
    if (!captureRes.ok || captureData.status !== 'COMPLETED') {
      throw new HttpsError('internal', 'PayPal capture failed: ' + JSON.stringify(captureData));
    }

    const capture = captureData.purchase_units?.[0]?.payments?.captures?.[0];
    const capturedAmount = Number(capture?.amount?.value) || 0;
    const captureId = capture?.id || orderID;

    /* Everything below is derived from PayPal's own response and the invoice on
       file. Nothing the browser sent is trusted, for two reasons:

       1. custom_id was stamped onto the order server-side when it was created,
          so it is the authoritative invoice key. Taking `phone` from the request
          would let a caller post a payment against somebody else's invoice.
       2. The tip/service split is recomputed from the live balance. A caller
          supplying tipAmount could otherwise book a genuine payment as 100% tip,
          leaving a customer who really paid still showing as owing money.

       Money owed is always settled first; only the surplus counts as a tip. */
    const tagged = splitPayCustomIdServer(captureData.purchase_units?.[0]?.custom_id || phone);
    const invoiceKey = tagged.key || phone;
    const payHouse = tagged.houseId;
    const invSnap = await db.collection('invoices').doc(invoiceKey).get();
    let serviceAmount = capturedAmount;
    let tip = 0;
    if (invSnap.exists) {
      const inv = invSnap.data();
      /* Read before the split below, so that split stays plain arithmetic a test can run. */
      let houseRow = null;
      if (payHouse) {
        const records = await billedHouseRecordsServer(inv);
        houseRow = houseBalancesForBillServer(invoiceKey, inv, records)
          .find(function (r) { return r.id === payHouse; }) || null;
      }
      const owed = (Number(inv.install) || 0) + (Number(inv.removal) || 0) + (Number(inv.changeFees) || 0);
      const balanceDue = Math.max(0, owed - (Number(inv.credits) || 0) - (Number(inv.deposit) || 0));
      /* ⭐ A PART PAYMENT'S TIP IS A TIP (fixed 2026-08-31). This read
         `serviceAmount = min(captured, balanceDue)` and called only the surplus a
         tip — right while the button always charged the whole bill, and wrong from
         the moment it started charging last season alone. A customer paying $200 of
         a $1,146 bill and adding $30 for the crew sent $230, which is under the
         balance, so the whole $230 was booked against the bill and the tip was
         recorded as $0. The crew's tip quietly became bill payment, on every arrears
         payment since 2026-09-01.

         ⚠ STILL DERIVED, NEVER TAKEN FROM THE BROWSER. The reason the old line
         existed is unchanged: a caller supplying tipAmount could book a real payment
         as 100% tip and leave a customer who paid still showing as owing. So the
         split is inferred from the invoice instead — createOrder only ever charges
         one of two figures plus a tip, so a capture landing on or above either of
         them settles that figure and the remainder is the tip.

         ⚠ WHOLE CENTS, because $230 against a $230 debt must not miss by 2.8e-14
         and book a customer's whole payment as a tip. */
      const arrearsLeft = Math.min(arrearsOutstandingServer(inv), balanceDue);
      const cap = centsOf(capturedAmount);
      /* A pay-for-one-house order charged that house's share plus any tip, so a
         capture at or above the share settles it and the rest is the tip. */
      const houseDue = houseRow ? Math.min(houseRow.due, balanceDue) : -1;
      if (houseDue >= 0) {
        serviceAmount = cap >= centsOf(houseDue) ? houseDue : capturedAmount;
      } else if (cap >= centsOf(balanceDue)) {
        serviceAmount = balanceDue;
      } else if (arrearsLeft > 0 && cap >= centsOf(arrearsLeft)) {
        serviceAmount = arrearsLeft;
      } else {
        serviceAmount = capturedAmount;
      }
      tip = Math.max(0, (cap - centsOf(serviceAmount)) / 100);
    }

    await recordPaypalPayment(invoiceKey, { captureId, tip, serviceAmount, houseId: payHouse });

    return { success: true, capturedAmount, tip };
  }
);

/* ⛔ THERE IS NO SMS ON THIS SERVER, AND ADDING ONE BACK IS NOT A SMALL CHANGE.
 *
 * A `sendSms` callable and a `twilioSendRaw` helper used to live here, both posting
 * to api.twilio.com against TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_PHONE_NUMBER.
 * The Twilio secrets never held working credentials, so every call came back 20003
 * "Authentication Error - invalid username" — the customer-facing one loudly, in front
 * of the office, and the two owner alerts silently, because the helper swallowed it.
 * Removed from main 2026-09-18 ([[QT-48]]). Dax, first on 2026-09-11: "we dont want twillo we
 * want to use google voice", and again on 2026-09-18: "we dont use twillo at all thats a bug".
 *
 * ⚠ GOOGLE VOICE HAS NO SEND API. This is not a missing integration to be filled in
 * later: there is no supported way for a Cloud Function to put a text on the wire
 * through it. The office texts from a real signed-in Google Voice session, and the
 * admin panel hands messages to it rather than sending them (see showQuoteTextBox).
 *
 * ⚠ SO AN ALERT FROM THE SERVER IS A NOTE, NOT A TEXT. Both owner alerts now raise a
 * System note in `messages`, which recordUnmatchedPayment had already chosen on its
 * own reasoning: "a text is gone the moment you look away; a note keeps until somebody
 * deals with it". Anything that needs to reach a phone has to be sent by a person.
 */

// capture (e.g. the customer closed the tab right after paying). Verifies the
// signature before trusting anything, and never double-counts a payment that
// the browser-side call already recorded.
exports.paypalWebhook = onRequest(
  { secrets: [PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID, PAYPAL_ENV] },
  async (req, res) => {
    try {
      const env = PAYPAL_ENV.value() || 'sandbox';
      const token = await getPaypalAccessToken(PAYPAL_CLIENT_ID.value(), PAYPAL_CLIENT_SECRET.value(), env);
      const base = paypalApiBase(env);

      const verifyRes = await fetch(base + '/v1/notifications/verify-webhook-signature', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          auth_algo: req.headers['paypal-auth-algo'],
          cert_url: req.headers['paypal-cert-url'],
          transmission_id: req.headers['paypal-transmission-id'],
          transmission_sig: req.headers['paypal-transmission-sig'],
          transmission_time: req.headers['paypal-transmission-time'],
          webhook_id: PAYPAL_WEBHOOK_ID.value(),
          webhook_event: req.body
        })
      });
      const verifyData = await verifyRes.json();
      if (verifyData.verification_status !== 'SUCCESS') {
        res.status(400).send('Signature verification failed');
        return;
      }

      const event = req.body;
      if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
        const resource = event.resource;
        const tagged = splitPayCustomIdServer(resource.custom_id);
        const phone = tagged.key;
        const capturedAmount = Number(resource.amount?.value) || 0;
        const captureId = resource.id;
        if (phone) {
          // The webhook has no idea what portion (if any) was a tip, so if this
          // capture wasn't already recorded by the browser-side call, it's
          // recorded here as 100% service — better an accurate total with a
          // slightly-off tip split than a payment that never gets marked paid.
          await recordPaypalPayment(phone, { captureId, tip: 0, serviceAmount: capturedAmount, houseId: tagged.houseId });
        }
      }
      res.status(200).send('OK');
    } catch (err) {
      console.error('paypalWebhook error', err);
      res.status(500).send('Error');
    }
  }
);

/* ============================================================================
 * MEMBER PORTAL — server-side lookup and save
 * ----------------------------------------------------------------------------
 * The public site (index.html) has no Firebase Auth, so it cannot read or write
 * jobAddresses directly without opening that collection to the whole internet.
 * These functions do that work here instead. They run with Admin privileges,
 * which bypass Firestore rules, so jobAddresses can stay locked to staff.
 *
 * Every function takes the customer's portalToken as its credential — the same
 * 20-character token already embedded in {{portal_link}} and the RSVP buttons.
 *
 * Deploy:  firebase deploy --only functions
 * ==========================================================================*/

// Fields the portal is allowed to change, grouped by which Save button sends
// them. Anything not listed here can never be written from the public site.
const PORTAL_WRITE_FIELDS = {
  info:        ['name', 'phone', 'email', 'address', 'phone2', 'email2', 'gateCode'],
  /* ⛔ wireColor WAS HERE AND IS DELIBERATELY GONE (2026-09-17). Addie: "keep what lights
     they want but don't add what wire color they want but push check lights then warehouse
     chooses what wire they have on file and will make it based on what wire they have."
     The control is off the portal, and taking the field off this list is what makes that
     TRUE rather than merely unwired — this object is the whole of what the public site can
     ever write, so a field left here is a door nothing uses and anybody can still push on.
     ⚠ Removing it cannot erase anything: portalSave only copies a field when it ARRIVES
     (`incoming[f] !== undefined`), so a wire colour already on a record is untouched, and
     the office keeps its own box on Add and Edit Customer. */
  preferences: ['installPreference', 'outletTimer', 'specificOutlet',
                'specificOutletNotes', 'notes'],
  /* ⭐ wireColor IS BACK ON THIS LIST ([[OPT-21]], 2026-09-18), AND THE 2026-09-17 NOTE
     ABOVE IS KEPT BECAUSE IT IS STILL RIGHT ABOUT WHAT IT REFUSED. Addie: "we instruct them
     to pick based on gutter color however this is completley optional and they can choose
     Any. Which will mean we choose."
     ⛔ WHAT WAS WRONG WAS NEVER THE QUESTION, IT WAS THE INVENTED ANSWER. The old select
     defaulted to 'Any' and STORED it, so a customer who never read the box came out holding
     a wire colour nobody chose — the fault [[WH-35]] exists to stop the warehouse acting on.
     Any is not written now: it is the absence of an answer, which is what leaves the house
     on Dax's system-messages card to be read off a photo of the gutter.
     ⚠ AND IT CAN ONLY EVER SET A COLOUR, NEVER CLEAR ONE — see the guard in portalSave. */
  lights:      ['lightsDescription', 'wireColor'],
  /* ⭐ Which sides they want lit. Its own section, not folded into
     'preferences', because changing it changes the PRICE — see the requote
     flag below — and a section is what decides whether that runs.
     ⚠ houseSidesList ADDED 2026-09-06. It never drives the re-quote flag or
     price — houseSides (the count) still does, unchanged — it is the specific
     names (Front/Left/Right/Back), sanitized server-side below the same way
     houseSides itself is. */
  sides:       ['houseSides', 'houseSidesList'],
  cancel:      ['cancellationReason']
};

// Fields the portal is allowed to READ. Everything else on the record —
// pricing, customer number, bin assignments, difficulty rating, test-account
// flag, don't-install-before date, crew notes — never leaves the server.
/* ⭐ THE FOUR SIDES THIS APP KNOWS, IN ONE FIXED ORDER, AND THE ONE RULE THAT CLEANS A
   LIST OF THEM. Extracted 2026-09-18 ([[OPT-23]]) when the Install Details form began
   asking the same question the Member Portal's Sides tab asks — it was inline in
   portalSave until then, and a second copy in quoteSaveDetails would be a second answer to
   "what did they tick, in what order".
   ⚠ THE ORDER IS NOT COSMETIC. Every reader compares lists as sequences — a swap of Left
   for Right is a re-quote ([[OPT-06]]) — so two sanitizers ordering differently means a
   real swap reads as no change, silently.
   ⚠ ANYTHING ELSE IS DROPPED rather than stored: a stray value, a duplicate, more than
   four. Returns [] for a list with nothing usable in it, and the caller decides what that
   means — the portal leaves the record alone, the quote form refuses the submit. */
const SIDE_NAMES = ['Front', 'Left', 'Right', 'Back'];
function sanitizeSideNames(v) {
  const picked = {};
  (Array.isArray(v) ? v : []).forEach((s) => { if (SIDE_NAMES.indexOf(s) !== -1) picked[s] = true; });
  return SIDE_NAMES.filter((s) => picked[s]);
}

const PORTAL_READ_FIELDS = [
  'name', 'phone', 'email', 'address', 'phone2', 'email2', 'gateCode',
  /* ⛔ wireColor LEFT THIS LIST 2026-09-17, with the control that read it. Nothing in
     index.html looks at it any more, and a field sent to every customer's browser and
     never read is exactly what portal-fields.test.js exists to refuse — the office keeps
     it, the warehouse prints it, and the customer has no use for it. */
  /* ⭐ AND READABLE AGAIN ([[OPT-21]]). It left this list with the control on 2026-09-17;
     a picker that cannot show what is already on file is one that silently offers to
     overwrite it, which is how the invented White got there in the first place. */
  'lightsDescription', 'wireColor', 'installPreference', 'outletTimer',
  'specificOutlet', 'specificOutletNotes', 'notes', 'rsvpStatus', 'houseSides', 'houseSidesList',
  /* ⚠ THE WORD ON ITS OWN IS NOT AN ANSWER, so the portal needs the stamp too
     (added 2026-09-02). A stored yes with nothing behind it is an import or the
     assumed yes written at conversion (RS-19) — the office already refuses that
     through effectiveRsvpStatus, and until now the portal COULD NOT make the same
     distinction: this field was written by three server paths and sent to nobody,
     so it read as undefined for everybody. The RSVP question raised after a payment
     would therefore have been put to customers who had already answered it.
     Caught by portal-fields.test.js, which exists for exactly this shape. */
  'rsvpRespondedAt',
  /* ⭐ THE PENDING MOVE (2026-09-10). A whitelist is the whole of what reaches
     the browser, so without these the portal cannot tell a customer who has
     already sent a new address that it is with the office — they would open
     the tab, see the old address still on file and send it again. The live
     `address` above is deliberately still the OLD one until the office
     applies the move.
     ⚠ TWO OF THE FIVE, NOT ALL FIVE. `pendingCity` and `pendingZip` are already
     inside the one-line `pendingAddress` the banner prints, and nothing shows
     the customer WHEN they asked — so sending pendingAddressAt as well would be
     three more fields in every customer's browser that no line of the page ever
     looks at. portal-fields.test.js is what said so, which is the whole reason
     that census exists. The office reads all five; only the portal is narrowed. */
  'pendingAddress', 'pendingMoveDate',
  /* ⭐ WHETHER THEY HAVE ALREADY SAID WHY ([[RS-60]], 2026-09-11). The picker is drawn
     only for somebody who has NOT answered it, and a whitelist is the whole of what
     reaches the browser — so without this the field reads undefined for everybody and
     the question is put again to every customer who has already answered it, on every
     visit. That is the complaint half this file's history is about.
     ⚠ THE NOTE ITSELF IS NOT SENT. `rsvpDeclineNote` is what they typed and nothing on
     the page ever draws it back; sending it would be a field in every browser that no
     line of the page reads, which is what portal-fields.test.js exists to catch. */
  'rsvpDeclineReason',
  /* ⭐ REFER A FRIEND (2026-09-03). Two fields, and the portal cannot draw that tab
     without either of them — a whitelist is the whole of what reaches the browser, so a
     field left out here is simply undefined on the customer's screen with nothing
     anywhere saying why. portal-fields.test.js exists for exactly this shape.
     ⚠ referralCount IS THE LIVE FIGURE, rebuilt from referralCredits[] by the office
     whenever one is given or taken back. The entries themselves are NOT sent: they name
     the friends who joined, and one customer does not get to read another's name off
     their own portal. The number is all the customer needs and all they are told. */
  'referralToken', 'referralCount',
  'seasonStatus', 'seasonStatusAt', 'cancellationReason', 'housePhotoUrl', 'houseHighlights',
  /* Set when they decline a re-quote: somebody has to ask whether last year's
     job will do. In the read list so the portal cannot contradict the office
     about a question that is still open. */
  'askSameAsLastYear',
  /* Set by the nightly run when there is no email anywhere on their bill. In
     the read list so the portal cannot show a customer as settled while the
     office is chasing them for an address. */
  'cannotBillNoEmail',
  'quoteDetailQuoteId',
  /* The end of their current free-change window, which is also the window in
     which they are deliberately not put on a route. The portal needs it BEFORE
     a save so its confirm dialog can tell them whether this change costs $30 —
     it used to warn about a fee even on a change that was still free, then
     contradict itself in the note straight afterwards.

     ⚠ THIS IS WHY IT COMES FROM THE CUSTOMER AND NOT THE INVOICE. portalInvoice
     derives lightChangeFreeUntil from the invoice's lastLightChangeFeeAt, which
     only exists once a fee has actually been charged — so a NEW customer, whose
     window is opened by joining rather than by paying, looked to the portal like
     somebody with no window at all and was warned about a fee they did not owe. */
  'lightsLockedUntil',
  /* "When are you coming?" is the most-asked question of the season and the
     answer was already on the record, just never sent. The DATE only — never
     assignedCrew and never the stop order, which are internal and would turn
     into "why am I last?" calls. */
  'scheduledDate', 'completed', 'removalDone',
  /* [[SCH-158]] / [[SCH-160]] (2026-11-23) THE WINDOW, NOT THE DAY. The owner's 2027 blueprint: customers see an
     estimated one-week window, and the exact day only once it is confirmed the evening before, so a Recalculate that
     moves a house two days inside its week is not a change they ever see. The window and when it was set, why it last
     moved (weather / missed / booked), and the day the office texted as confirmed. The crew and the stop order stay
     internal, as above. */
  'installWindowStart', 'installWindowEnd', 'installWindowSetAt', 'installWindowReason', 'installConfirmedFor'
];

function generatePortalToken() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 20; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

function digitsOnly(raw) {
  return String(raw || '').replace(/\D/g, '');
}

// Strip a Firestore record down to only what the portal needs to render.
function sanitizeRecord(data) {
  const out = {};
  PORTAL_READ_FIELDS.forEach(function (f) {
    if (data[f] !== undefined) out[f] = data[f];
  });
  return out;
}

/* The last-name half of the portal sign-in.
 *
 * ⚠ This used to end with `stored.indexOf(typed) !== -1` — a plain substring
 * test. Typing the single letter "a" therefore matched "Sarah Adams", "Frome"
 * and "Cosby": nearly every name in the book. Five attempts are allowed per
 * phone per 15 minutes and one was enough, so anyone who knew a customer's
 * phone number could open their account. Fixed 2026-08-14.
 *
 * Now the typed name must be a WHOLE WORD of the stored name, or the stored
 * name in full. Word-order independent on purpose — names are stored
 * "First Last" but customers type either part.
 *
 * Deliberately NO minimum length: the whole-word rule closes the hole by
 * itself, and Le, Ho, Ng and Vu are real surnames that a 3-character floor
 * would lock out of their own accounts permanently.
 *
 * Split on hyphens and apostrophes as well as spaces, so "Adams" still signs
 * in "Sarah Adams-Brown" and "Brien" still signs in "Sarah O'Brien". */
/* ⭐ ANY SURNAME IN THE HOUSEHOLD, NOT ONLY THE PAYER'S.
 * Owner, 2026-08-18: "the child can log in they just need to put their parents
 * phone number or email in, but their name should still work for it, so they
 * can sign in with their last name or their parents".
 *
 * A student whose parents pay signs in with the PARENT'S phone or email,
 * because that is the account. findByPhone then returns the parent's record and
 * nameMatches tested the parent's surname alone — so a child with a different
 * surname could not reach the account that is paying for their house.
 *
 * The set this widens to is not arbitrary: it is exactly the houses billed to
 * this payer, which is the same group portalLookup already returns as `houses`
 * and the same group the invoice already bills as one. If a house is on the
 * parent's bill, the person living in it can sign in.
 *
 * ⚠ IT DOES WIDEN THE DOOR. The sign-in is phone-or-email plus a surname, and
 * this makes several surnames valid for one account instead of one. For a
 * family they are usually the same surname anyway, so the real widening is
 * small — but it is real, and the rate limiter on this path is what keeps it
 * from being guessable. Do not remove that limiter thinking this is harmless.
 *
 * Falls back to the payer alone if the query fails: nobody is locked out of
 * their own account by a lookup that did not answer. */
async function nameMatchesHousehold(payerData, payerId, typedName) {
  if (nameMatches(payerData && payerData.name, typedName)) return true;
  if (!typedName) return false;
  try {
    const billKey = digitsOnly(payerData.billToPhone) || invoiceKeyFor(payerData);
    if (!billKey) return false;
    const snap = await db.collection('jobAddresses')
      .where('billToPhone', '==', billKey).get();
    let ok = false;
    snap.forEach(function (d) {
      if (d.id === payerId) return;
      if (nameMatches(d.data().name, typedName)) ok = true;
    });
    return ok;
  } catch (err) {
    console.error('[HU] household name check failed', err);
    return false;
  }
}
function nameMatches(storedName, typedName) {
  const stored = String(storedName || '').toLowerCase().trim();
  const typed = String(typedName || '').toLowerCase().trim();
  if (!typed || !stored) return false;
  if (stored === typed) return true;                       // they typed their full name
  const words = stored.split(/[\s\-'’]+/).filter(Boolean);
  return words.indexOf(typed) !== -1;
}

/* --- Rate limiting --------------------------------------------------------
 * Only applies to the phone/email + last name sign-in, which is guessable.
 * Token links are not rate limited — a 20-character random token can't be
 * brute forced, and rate limiting those would break legitimate email clicks.
 * 5 attempts per identifier per 15 minutes.
 */
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
/* The referral banner check (see referralWaiverCheck). Far looser than sign-in because a
 * legitimate visitor triggers one per visit and a household or an office can share an
 * address, and far tighter than nothing because the token behind it is 2^40. */
const REFERRAL_CHECK_MAX = 30;
const REFERRAL_CHECK_WINDOW_MS = 15 * 60 * 1000;

/* ⚠ ONE LIMITER, NOT TWO (2026-09-18, [[REF-41]]). The referral check below needs the
 * same transaction with different numbers and a different sentence, and a second copy of
 * a counter is how the two quietly stop agreeing about what a window is. The defaults are
 * exactly what this function did when it only served sign-in, so every existing caller is
 * unchanged — referral-banner.test.js asserts that rather than trusting it. */
async function checkRateLimit(identifier, opts) {
  const o = opts || {};
  const max = (typeof o.max === 'number') ? o.max : RATE_LIMIT_MAX;
  const windowMs = (typeof o.windowMs === 'number') ? o.windowMs : RATE_LIMIT_WINDOW_MS;
  const message = o.message ||
    "Too many sign-in attempts. Please wait 15 minutes, or call or text us at (801) 901-0011 and we'll help you out.";
  const key = String(identifier || '').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 120);
  if (!key) return;
  const ref = db.collection('portalRateLimits').doc(key);
  const now = Date.now();
  await db.runTransaction(async function (tx) {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : null;
    if (!data || (now - (data.windowStart || 0)) > windowMs) {
      tx.set(ref, { windowStart: now, count: 1 });
      return;
    }
    if ((data.count || 0) >= max) {
      throw new HttpsError('resource-exhausted', message);
    }
    tx.update(ref, { count: (data.count || 0) + 1 });
  });
}

/* --- Record finders ------------------------------------------------------- */

async function findByToken(token) {
  if (!token) return null;
  const snap = await db.collection('jobAddresses')
    .where('portalToken', '==', token).limit(1).get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, data: snap.docs[0].data() };
}

/* ---- finding a customer, without downloading all of them -----------------
 *
 * ⚠ These used to read the ENTIRE jobAddresses collection on an ordinary
 * sign-in — findByEmail did it unconditionally, findByPhone whenever the
 * stored phone had a bracket or a dash in it. That is ~967 document reads to
 * answer "is this one person a customer?", on every visit, and it is most of
 * what the portal's "this can take a few seconds" spinner was apologising for.
 *
 * A phone or email is stored as the customer typed it — "(801) 555-0142",
 * "Dana@Example.com" — so it cannot be matched with an equality query. The fix
 * is to keep NORMALISED copies alongside (phoneDigits, emailLower,
 * email2Lower) and query those.
 *
 * The full scan stays as a LAST resort, because a record written before those
 * fields existed has none of them and must still be findable — a customer
 * locked out of their own account would be a far worse bug than a slow read.
 * It logs when it happens, so a persistently slow sign-in points at the
 * backfill rather than staying a mystery. Admin's "Fill in the sign-in
 * shortcuts" tool writes the fields for existing records.
 */
async function findByIndexedField(field, value) {
  if (!value) return null;
  try {
    const snap = await db.collection('jobAddresses').where(field, '==', value).limit(1).get();
    if (!snap.empty) return { id: snap.docs[0].id, data: snap.docs[0].data() };
  } catch (err) {
    // A missing index must not break sign-in — fall through to the scan.
    console.error('[HU] indexed lookup failed on ' + field, err);
  }
  return null;
}

async function findByPhone(phoneDigits) {
  if (!phoneDigits) return null;
  // 1. The normalised field — one read.
  const indexed = await findByIndexedField('phoneDigits', phoneDigits);
  if (indexed) return indexed;
  // 2. The raw field, for a customer who typed a bare number — one read.
  const snap = await db.collection('jobAddresses')
    .where('phone', '==', phoneDigits).limit(1).get();
  if (!snap.empty) return { id: snap.docs[0].id, data: snap.docs[0].data() };
  // 3. Last resort: everyone. Only reachable for records that predate
  //    phoneDigits, and loud about it so the backfill gets run.
  console.warn('[HU] full-collection scan for phone ' + phoneDigits + ' — run the sign-in shortcut backfill');
  const all = await db.collection('jobAddresses').get();
  let found = null;
  all.forEach(function (d) {
    if (found) return;
    if (digitsOnly(d.data().phone) === phoneDigits) found = { id: d.id, data: d.data() };
  });
  return found;
}

async function findByEmail(emailLower) {
  if (!emailLower) return null;
  // Primary first, then the second address a spouse might sign in with.
  const byPrimary = await findByIndexedField('emailLower', emailLower);
  if (byPrimary) return byPrimary;
  const bySecondary = await findByIndexedField('email2Lower', emailLower);
  if (bySecondary) return bySecondary;

  console.warn('[HU] full-collection scan for email ' + emailLower + ' — run the sign-in shortcut backfill');
  const all = await db.collection('jobAddresses').get();
  let found = null;
  // Primary email matches win over secondary matches if both exist somewhere.
  all.forEach(function (d) {
    if (found) return;
    const e = d.data().email;
    if (e && String(e).toLowerCase().trim() === emailLower) found = { id: d.id, data: d.data() };
  });
  if (found) return found;
  all.forEach(function (d) {
    if (found) return;
    const e2 = d.data().email2;
    if (e2 && String(e2).toLowerCase().trim() === emailLower) found = { id: d.id, data: d.data() };
  });
  return found;
}

/* Keep the normalised copies in step whenever contact details change. Returns
   the fields to merge into a jobAddresses write — used by portalSave, and
   mirrored by admin's own customer saves. */
function contactIndexFields(data) {
  const out = {};
  if (data.phone !== undefined) out.phoneDigits = digitsOnly(data.phone);
  if (data.email !== undefined) out.emailLower = String(data.email || '').toLowerCase().trim();
  if (data.email2 !== undefined) out.email2Lower = String(data.email2 || '').toLowerCase().trim();
  return out;
}

/* --- Invoice key ----------------------------------------------------------
 * Invoices are stored with the customer's phone digits as the doc ID. For
 * customers with no phone, the lowercase primary email is the ID instead.
 * A customer's key can change (e.g. a phone gets added later) — portalSave
 * below moves the invoice doc when that happens.
 */
function invoiceKeyFor(data) {
  const phone = digitsOnly(data && data.phone);
  if (phone) return phone;
  const email = String((data && data.email) || '').toLowerCase().trim();
  return email || '';
}

/* ⭐ WHAT A CUSTOMER STILL OWES FROM LAST SEASON, for the screens that have to
 * say so (2026-09-01). RS-24 holds a debtor out of the season EVEN WHEN THEY
 * ANSWER YES, and there are two doors into a yes — the RSVP link (portalRsvp)
 * and approving a quote as an existing member (quoteRespond). Both used to end
 * on a promise to get them scheduled, which is the one thing that was never
 * going to happen for them.
 *
 * ⚠ ONE HELPER, BECAUSE THE SECOND DOOR WOULD HAVE BEEN A SECOND COPY. Fixing
 * the RSVP and leaving the quote path is half a fix by this repo's own name for
 * it, and two copies of "does this customer owe" is how two screens start making
 * different claims about one rule.
 *
 * ⚠ THE BILL THE HOUSE IS ON, NEVER THE HOUSE'S OWN KEY — RS-24 verbatim: if
 * Dana pays for Kyle and Dana did not pay, Kyle's lights were not paid for
 * either, and reading Kyle's own key finds no invoice and tells him he is clear.
 *
 * ⚠ AND IT FAILS TOWARDS SILENCE, deliberately the opposite direction to the
 * season hold. An unreadable invoice answers nought, which leaves the original
 * wording in place. Holding somebody who paid costs them their lights; telling
 * somebody they owe money we cannot prove they owe is worse than not warning
 * them about a real debt, and the office still has Schedule > Owes from last
 * year either way. */
async function arrearsForCustomer(custData) {
  const none = { outstanding: 0, season: '' };
  try {
    const d = custData || {};
    const billKey = digitsOnly(d.billToPhone) || invoiceKeyFor(d);
    if (!billKey) return none;
    const invSnap = await db.collection('invoices').doc(billKey).get();
    if (!invSnap.exists) return none;
    const inv = invSnap.data();
    return { outstanding: arrearsOutstandingServer(inv), season: arrearsYearServer(inv) || '' };
  } catch (e) {
    /* Logged rather than swallowed (Addie, 2026-08-25: "nothing should fail
       quietly"). The caller's own write is already done by this point and must
       never be lost to an invoice read. */
    console.error('[HU] arrearsForCustomer failed:', e);
    return none;
  }
}

/* --- Nothing changes hands until last season is settled ---------------------
 *
 * Dax, 2026-09-02: "make sure it forces them to pay for their last year lights
 * before they can do anything and before anything goes into the system."
 *
 * ⭐ THE SECOND HALF IS WHY THIS IS HERE AND NOT ONLY IN THE PORTAL. A screen
 * that hides its own tabs is a suggestion — the callable is public, and anyone
 * who can open a browser console can call it with a token. "Before anything goes
 * into the system" is a claim about the DATABASE, so it has to be refused at the
 * write.
 *
 * ⚠ AN ANSWER IS NOT A CHANGE, and the two are deliberately not treated alike.
 * portalRsvp is never held: RS-33 turns on the answer being recorded whatever
 * else happens, and a customer who owes money is exactly the one whose yes or no
 * the office most needs. Cancelling is not held either — somebody trying to LEAVE
 * must never be told to pay first, or they simply stop replying and Addie never
 * learns why. Both were Dax's own call when the scope was put to him.
 *
 * ⚠ AND IT FAILS OPEN, which is the opposite of the season hold and is chosen for
 * the same reason arrearsForCustomer answers nought on an unreadable invoice:
 * refusing a save because we could not READ a bill would block a customer who may
 * owe nothing at all, and the office still holds them out of the season either
 * way. A change slipping through costs a form field; a customer locked out of
 * their own account by a failed read costs a phone call and their trust. */
async function arrearsHoldBlocks(custData) {
  const owed = await arrearsForCustomer(custData);
  return (owed.outstanding || 0) > 0 ? owed : null;
}
function arrearsHoldError(owed) {
  const season = owed && owed.season ? String(owed.season) : '';
  return new HttpsError('failed-precondition',
    'There is still a balance owing from ' + (season ? 'the ' + season + ' season' : 'last season') +
    '. Once that is paid you can make changes here again.');
}

// Make sure a record has a portalToken, minting one if it predates the system.
/* ⭐ THE REFERRAL TOKEN, MINTED THE FIRST TIME THEY OPEN THE PORTAL (2026-09-03).
 *
 * ⚠ IT IS NOT THE PORTAL TOKEN AND MUST NEVER BE. A portal token signs somebody in;
 * this one is pasted into a group chat, printed on a card, forwarded to a neighbour.
 * Reusing the login token as the referral link would hand the customer's own account —
 * their address, their balance, their ability to cancel — to everyone they shared it
 * with. Two tokens, two jobs, and they are generated by the same function only because
 * twenty random characters is the right shape for both.
 *
 * ⚠ LAZILY, NOT ON EVERY RECORD, for the same reason ensureToken below is lazy: writing
 * one onto ~960 customers is a mass write for a feature most of them will never open,
 * and the office creates customers through six different paths that would each have to
 * remember to do it. The first look creates it; every look after that returns it.
 *
 * ⚠ AND A FAILED WRITE STILL RETURNS THE TOKEN, matching ensureToken exactly. The cost
 * is a link that stops working when they next sign in and gets replaced by a fresh one
 * — annoying. The alternative is a Refer a Friend tab that is empty because a write
 * failed, which reads as the feature being broken. */
/* ⭐ TAKING A REFERRAL CREDIT BACK, SERVER SIDE (2026-09-03).
 *
 * ⚠ THE OFFICE'S COPY IS clawBackReferralIfAny IN admin.html AND THIS IS THE SECOND
 * DOOR, not a duplicate of it: a customer declining in their own portal never touches
 * the office screen, so without this the referrer keeps $25 for somebody who cancelled
 * — silently, and only ever discoverable by comparing two records by hand. Same shape as
 * the recycle flag, which portalRsvp writes for exactly the same reason.
 *
 * ⚠ THE TWO RULES IT OBEYS ARE THE SAME TWO, and they are Addie's:
 *   • a referral that reached an INSTALL is earned, so completed === true stops it;
 *   • a bill already PAID IN FULL is never charged back, because taking $25 of credit
 *     off a settled invoice turns it into money owed and sends a bill to somebody who
 *     has paid.
 * They are spelled out here rather than imported because js/money.js is a browser ES
 * module and this file is Node — the same split that gives computeInvoiceStatus two
 * copies. If a third rule is ever added, it goes in BOTH and in the same push.
 *
 * ⚠ IT NEVER THROWS INTO portalRsvp. The customer's answer is the thing that must be
 * recorded; a credit that could not be taken back is a discrepancy the office can fix,
 * whereas a failed RSVP is a crew sent to a house that said no. */
async function clawBackReferralServer(customerId, customerData) {
  try {
    const d = customerData || {};
    if (d.completed === true) return false;   // the referral did its job
    const referrerId = String(d.referredByCustomerId || '');
    if (!referrerId) return false;
    const snap = await db.collection('jobAddresses').doc(referrerId).get();
    if (!snap.exists) return false;
    const rd = snap.data() || {};
    const entries = Array.isArray(rd.referralCredits) ? rd.referralCredits.slice() : [];
    const idx = entries.findIndex(function (e) {
      return e && !e.revoked && e.referredCustomerId === customerId;
    });
    if (idx === -1) return false;
    /* ⚠ THE REFERRER'S OWN BILL DECIDES, NOT THE PERSON CANCELLING. invoiceKeyFor is
       the one rule for which invoice somebody is filed under; comparing phone fields
       here is the mistake this file already records by name. */
    const key = invoiceKeyFor(rd);
    if (key) {
      const invSnap = await db.collection('invoices').doc(key).get();
      if (invSnap.exists) {
        const inv = invSnap.data() || {};
        const status = computeInvoiceStatusServer(
          inv.install, inv.removal, inv.deposit, inv.credits, inv.changeFees);
        if (status === 'Paid in Full') return false;
      }
    }
    entries[idx] = Object.assign({}, entries[idx],
      { revoked: true, revokedAt: new Date().toISOString() });
    /* ⚠ `waived` COUNTS AS NOT COUNTED HERE TOO, and it must match referralLiveCount in
       admin.html exactly: that is the office crossing the discount off with the × (MON-56),
       and a server copy that ignores it would put every waived referral back on the bill
       the first time a customer declines. Change one, change the other.
       ⚠ AND THE SEASON TEST IS THE THIRD RULE, added with REF-14 the same day it went
       into admin.html: a referral is $25 off the season it was earned in. Without it
       here, one customer declining in their own portal recomputes the count over ALL
       seasons and puts every expired credit back on the referrer's bill — the exact
       shape the `waived` note above is warning about, one rule further on. */
    const thisSeason = new Date().getFullYear();
    const live = entries.filter(function (e) {
      if (!e || e.revoked || e.waived) return false;
      let y = (e.season != null && Number.isFinite(Number(e.season))) ? Number(e.season) : null;
      if (y === null) {
        const t = Date.parse(String(e.creditedAt || ''));
        y = Number.isNaN(t) ? null : new Date(t).getFullYear();
      }
      return y === null || y === thisSeason;
    }).length;
    await db.collection('jobAddresses').doc(referrerId).update({
      referralCredits: entries, referralCount: live,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    /* ⚠ THE INVOICE LINE IS LEFT TO THE OFFICE, DELIBERATELY. syncPayerInvoice is the
       authoritative money writer and it lives in the browser; a second writer here
       would be the copy that falls behind. The note below is what makes that safe —
       it names the customer, so the credit is corrected by somebody who can see the
       whole bill rather than by a callable that can see one field. */
    await db.collection('messages').add({
      topic: 'Referral Taken Back', folder: 'System',
      name: rd.name || '', phone: rd.phone || '', email: rd.email || '',
      contactMethod: '',
      message: (d.name || 'A customer') + ' said no in their own portal before their lights ' +
               'went up, so the $25 referral credit ' + (rd.name || 'the person who referred them') +
               ' was given for them no longer counts \u2014 they are down to ' + live + ' referral' +
               (live === 1 ? '' : 's') + '. Open their record and press Save to put the ' +
               'credit line on their bill right.',
      autoQueuedToWarehouse: false, needsReassign: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return true;
  } catch (err) {
    console.error('Could not take a referral credit back:', err);
    return false;
  }
}
/* ⚠ SHORT, AND NOT THE LOGIN TOKEN'S GENERATOR (2026-09-04, REF-11). generatePortalToken
 * stays 20 characters because it signs somebody into their account. This one only says
 * which customer sent a friend, so eight characters is plenty — and it is what makes the
 * link short enough to sit in a text message. The alphabet drops l/1/0/o, which are the
 * pairs people get wrong reading a link aloud. Must match admin.html's copy. */
const REFERRAL_TOKEN_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
function generateReferralToken() {
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += REFERRAL_TOKEN_ALPHABET.charAt(Math.floor(Math.random() * REFERRAL_TOKEN_ALPHABET.length));
  }
  return out;
}
/* ⭐ THE SEASON'S REFERRAL LINK — MINTED HERE, ROTATED ONLY BY THE BUTTON (REF-28,
   2026-09-07). Addie: "Can we just have a button we can push that says start new season
   and it will update everything?"

   ⚠ SO THIS FUNCTION NEVER REPLACES A LIVE TOKEN. It mints one for a customer who has
   none and returns whatever is already there otherwise. Start New Season in admin.html
   is the only thing that rotates, and it does every customer in one press.

   ⚠ AN EARLIER VERSION ROTATED HERE TOO, on the calendar year, and that had to go rather
   than be kept alongside: two things rotating on two different triggers means the button
   she presses would rarely be the one that actually did it, and the pair could take turns
   replacing each other's token so a customer's link changed every time anybody looked at
   it. One rule, one trigger.

   ⚠ THE SEASON STAMP IS WRITTEN AT MINT AND IS DESCRIPTIVE ONLY. Nothing about money
   reads it — the fee waiver asks whether a token is the one on the record right now,
   which is a fact rather than a date comparison. It is allowed to be missing: every link
   minted before 2026-09-07 has none. */
function referralSeasonNow() { return new Date().getFullYear(); }
async function ensureReferralToken(id, data) {
  if (data && data.referralToken) return data.referralToken;
  const token = generateReferralToken();
  const updates = { referralToken: token, referralTokenSeason: referralSeasonNow() };
  try {
    await db.collection('jobAddresses').doc(id).update(updates);
  } catch (err) {
    // Use it anyway — worst case their link is replaced on the next visit.
  }
  /* Mirrored onto the record we were handed, so a later read in the same request sees
     the token that was actually written rather than minting a second one. */
  if (data && typeof data === 'object') Object.assign(data, updates);
  return token;
}
/* ⚠ THE MIRROR OF admin.html's SHARE_ICON_BUTTON_STYLE, character for character.
   A second spelling is the same square rendered two different sizes depending on
   which of the two renderers happened to send that customer's email. */
const SHARE_ICON_BUTTON_STYLE_SERVER = 'display:inline-block; padding:9px 11px; border-radius:8px; text-decoration:none; font-size:17px; font-weight:bold; line-height:1; margin:0 0 0 4px; background:#D89F3D; color:#1E3B2C; vertical-align:middle;';
/* ⭐ THE LINK ITSELF, IN A BOX, WITH THE SHARE ICON BESIDE IT (2026-09-07, REF-19).
   Addie, sent the two-button version and shown a picture of what she meant instead:
   *"Okay i was thinking it would look like the second picture"* — a bordered box
   holding the link she can read, one small gold share square beside it, and no gold
   call-to-action button at all.

   ⚠ IT REPLACES THE BUTTON, IT DOES NOT SIT UNDER IT. Three tappable things in one
   paragraph is exactly the clutter the picture was drawn to remove. And it is
   [[REF-17]] finished rather than undone: Dax asked for "a share icon right next to
   link", and with the link only ever rendered AS a button there was no link for the
   icon to sit next to.

   ⚠ THE TWO ADDRESSES STAY TWO ADDRESSES ([[REF-13]]). The words are the FRIEND's
   /r/<token>, because that is the thing being copied out and forwarded — and what it
   says is where it goes, so a box reading /r/ that quietly opened /s/ would hand the
   wrong address to anybody who long-pressed it. The ICON carries the customer's own
   share page, the same /s/<token> the button carried, so the tap Dax asked about still
   lands on the share sheet.

   ⚠ A TABLE, NOT A FLEX ROW, AND INLINE STYLES ONLY. Outlook has no flexbox and no
   border-radius; a table degrades to a square box with the link and the icon still side
   by side, which is the whole of the design.

   ⚠ AND THE SCHEME IS STRIPPED FROM THE WORDS ONLY, never from the href. */
function referralShareBoxHtmlServer(friendUrl, shareUrl){
  const link = String(friendUrl || '');
  const share = String(shareUrl || '');
  /* No link means no box at all — never an empty box, and never an <a href=""> a
     customer taps and lands nowhere. The same rule the button this replaces stated. */
  if(!link || !share) return '';
  const shown = link.replace(/^https?:\/\//, '');
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate; border:1px solid #E3D9C2; border-radius:12px; background:#FFFDF7; margin:8px 0;">'
    + '<tr><td style="padding:8px 4px 8px 12px; font-family:Arial,sans-serif; font-size:14px;">'
    + '<a href="' + link + '" style="color:#1E3B2C; text-decoration:underline; word-break:break-all;">' + shown + '</a>'
    + '</td><td valign="middle" style="padding:4px 8px 4px 4px;">'
    + '<a href="' + share + '" style="' + SHARE_ICON_BUTTON_STYLE_SERVER + '" title="Share">\u2191</a>'
    + '</td></tr></table>';
}
/* ⚠ A TOKEN THAT WAS NOT SAVED MUST NOT GO OUT IN AN EMAIL (2026-09-11).

   This used to swallow the write failure and return the freshly minted token anyway, under
   the comment "worst case they get a fresh one next visit". That is not the worst case and
   there is no next visit. The token is the whole of the link in the email — findByToken
   looks for exactly this string in jobAddresses — so a token that never reached Firestore
   is a link that can NEVER work, for as long as that email sits in their inbox. The
   customer taps Yes, gets "we couldn't find your account", and their answer is lost.

   ⚠ AND IT WAS INVISIBLE BY CONSTRUCTION. The catch logged nothing at all, so the one
   failure that silently poisons an outgoing email left no trace anywhere to find it by.
   That is why the logging below is an error and not a warning.

   ⚠ THE RE-READ IS NOT BELT AND BRACES. The commonest reason this write loses is a race:
   the nightly batch and a portalLookup can both reach a token-less record within a second
   of each other, and the loser of that race must send the WINNER's token, not its own. A
   re-read answers that exactly, and it is also the only way to tell a genuinely failed
   write from one that landed under a different value.

   ⚠ EMPTY IS A REAL ANSWER AND EVERY CALLER ALREADY HANDLES IT. All three spell their
   link `(token ? ('?token=' + token) : '')`, so nothing here throws into the middle of the
   nightly invoice run or the RSVP batch — the customer gets an email whose button lands on
   the ordinary sign-in page instead of one that lands on an apology. A link that asks them
   to sign in is a worse email; a link that cannot work is a lost customer answer. */
async function ensureToken(id, data) {
  if (data.portalToken) return data.portalToken;
  const token = generatePortalToken();
  try {
    await db.collection('jobAddresses').doc(id).update({ portalToken: token });
    return token;
  } catch (err) {
    console.error('[HU] could not save a portal token for ' + id, err);
  }
  /* Somebody else may have minted one in the meantime — theirs is the one that is stored,
     so theirs is the one the email has to carry. */
  try {
    const fresh = await db.collection('jobAddresses').doc(id).get();
    const saved = fresh.exists ? (fresh.data() || {}).portalToken : '';
    if (saved) return String(saved);
  } catch (err) {
    console.error('[HU] could not re-read the portal token for ' + id, err);
  }
  console.error('[HU] sending ' + id + ' a link with NO token rather than one that cannot work');
  return '';
}

/* --- Who a bill is actually for -------------------------------------------
 *
 * One invoice can cover several houses — a parent paying for a child's house, a
 * landlord paying for tenants, somebody with a cabin as well as a house. The
 * office set that up deliberately and the nightly run bills it as ONE amount.
 * The portal showed that one amount beside ONE address, so the number simply
 * looked too big for the house on the screen, and it never said WHOSE houses
 * were on it. Naming them is the whole point of these two helpers.
 *
 * ⚠ THE GROUP HAS TWO HALVES and naming only one half is worse than naming
 * none — the list would then disagree with the total printed under it:
 *   - a house with billToPhone === key, joined to this bill by the office
 *   - a house with NO billToPhone whose own invoice key IS key, which is two
 *     records under one phone sharing an invoice without any field being set
 * runInvoiceBatch below and syncPayerInvoice in admin.html both sum exactly
 * that group. Keep all three in step or the names and the money disagree.
 *
 * ⚠ WHICH HELPER TO USE MATTERS. billedHousesByIds reads the invoice's own
 * billedHouseIds — the list the total was summed from — so the rows and the
 * amount beside them can never drift apart, and it needs no query at all.
 * billedHousesByKey is the fallback for a record with no invoice yet (that is
 * portalLookup's case) and covers only the billToPhone half, because the other
 * half would need a `where('phone','==',digits)` query and stored phones are
 * NOT all digits-only — the office types "(801) 555-0123" and the import keeps
 * it. That query is the same mistake that quietly duplicated the whole book
 * once; do not add it here.
 *
 * A house that RSVP'd 'no' is not billed this season and is in neither list,
 * exactly as it is left out of the total.
 */
function houseBillingRow(id, d) {
  return {
    id: id,
    name: d.name || '',
    address: d.address || '',
    propertyLabel: d.propertyLabel || '',
    /* Both colour fields (2026-10-13): an ordinary house has an EMPTY description and its
       colours in lightColors, so the houses-on-this-bill list showed no lights for it. */
    lightsDescription: houseLightsTextServer(d),
    housePrice: Number(d.housePrice) || 0,
    scheduledDate: d.scheduledDate || null,
    completed: !!d.completed,
    removalDone: !!d.removalDone
  };
}
/* ⭐ IS THIS HOUSE ON THE BILL — ONE RULE (added 2026-08-26, Q-012).
 * Addie, 2026-08-26: "After the last persons house is done if there are multiple
 * people on one bill is when they will be charged."
 *
 * ⚠ THE TIMING RULE WAS ALREADY RIGHT; WHO COUNTS WAS NOT. runInvoiceBatch holds a
 * multi-house bill until every house on it is `completed`, which is exactly what she
 * describes. But the group it waited on dropped only a flat "no" — so a house that
 * had said BACK NEXT YEAR was still counted as one of the houses to wait for, and it
 * is pulled off every upcoming route the moment they answer, so no crew ever visits
 * and `completed` can never become true. The whole household's bill was therefore
 * held open for the season and nobody was charged for the work that WAS done.
 * "The last person's house is done" has to mean the last house actually getting
 * lights, or her rule can never fire for that household at all.
 *
 * ⚠ A FLAT "NO" WAS LEFT ALONE HERE, AND Q-013 THEN CLOSED IT (2026-08-26). This
 * paragraph used to say the asymmetry stood — a house completed and THEN answering
 * "no" was still dropped — and that was true when Q-012 shipped, because widening a
 * money ruling nobody had asked about is not on. Addie was asked and answered: "Any
 * house hung no matter what should be charged." The body below tests `completed`
 * ahead of every status, so there is no asymmetry left. Corrected on the merge with
 * the billing-groups branch, which reached the same ruling in parallel — the comment
 * had been left describing behaviour its own function no longer had.
 *
 * ⚠ AND WORK THAT WAS DONE IS OWED FOR, whatever they have said since:
 * pullCustomerFromSeason's own comment is the settled rule — "not coming back next
 * year is not the same as not owing for last year." So `completed` is tested BEFORE
 * the sitting-out branch, never after. Filtering on the RSVP alone would drop a house
 * that genuinely owes, which is that rule pointing the other way.
 *
 * Mirrored by houseIsOnTheBill in admin.html. Change one, change the other, in the
 * same push — money-parity runs the two side by side. */
/* ⭐ WHOSE BILL IT IS, AND IT IS ONE RULE NOW (extracted 2026-09-28).
 *
 * When several houses answer to one phone — four Anderson houses share 8013721805
 * in the live book — THE LOWEST CUSTOMER NUMBER WINS: the longest-standing account,
 * and so the likeliest bill payer. Mirrors `payerHouseOf` in admin.html, because
 * this decides the name the CUSTOMER reads on their invoice email and that one
 * decides the name the OFFICE reads on screen; the two disagreeing about the same
 * four houses is a bug this repo has already shipped once.
 *
 * ⚠ IT WAS INLINE IN runInvoiceBatch AND HAD TO COME OUT. The held-bill report
 * below needs the same answer — a tag landing on a different house than the bill's
 * own name is that same disagreement in a new place — and a second copy of a rule
 * about who gets billed is the copy that falls behind. Lifted verbatim, so every
 * group answers exactly as it did before.
 *
 * ⚠ AND IT FALLS BACK TO THE GROUP, unlike admin's copy, which answers null. That
 * difference is deliberate and predates this: the office can bill three houses to a
 * phone that is nobody's own record, and the nightly run still has to address an
 * email to somebody. Sorted the same way rather than taken in arrival order, so the
 * greeting cannot change from one night to the next.
 *
 * ⚠ NOT A `.find()`, WHICH IS WHAT IT USED TO BE. The bill went to whichever house
 * came back first, so editing any sibling silently changed the name on the invoice. */
function payerHouseOfServer(invoiceKey, active) {
  const houses = Array.isArray(active) ? active : [];
  const payerSort = function (a, b) {
    const na = Number(a.data.customerNumber) || Infinity;
    const nb = Number(b.data.customerNumber) || Infinity;
    if (na !== nb) return na - nb;
    /* Neither has a number: fall back on the id, so it is still the same answer
       every time rather than whatever order Firestore handed them over in. */
    return String(a.id).localeCompare(String(b.id));
  };
  const payerOwn = houses.filter(function (h) {
    return !digitsOnly(h.data.billToPhone) && invoiceKeyFor(h.data) === invoiceKey;
  });
  return (payerOwn.length ? payerOwn : houses).slice().sort(payerSort)[0];
}
/* ⭐ A BILL HELD BY AN UNFINISHED HOUSE IS NAMED, NOT JUST COUNTED (2026-09-28).
 *
 * The nightly run holds a whole bill until every house on it is finished, which is
 * Addie's own rule — "After the last persons house is done if there are multiple
 * people on one bill is when they will be charged" — and it is right. What was wrong
 * is that a held bill was a bare `skippedNotDone++` / `skippedNeedsFix++`: a number
 * in the nightly text, naming nobody, flagging nothing, raising no note. So one house
 * that never gets marked done, or one fix flag nobody clears, quietly stops that
 * payer being billed for the whole season — and the only trace is a figure that looks
 * the same every night.
 *
 * ⚠ THIS IS THE SHAPE THE NO-EMAIL CASE ALREADY FIXED, and its note is the argument:
 * counting them stopped the run reporting "0 sent, 0 errors" over unbilled work, and
 * it still did not make the work findable. So this mirrors that one exactly — a flag
 * on the payer's record, a System note once, a filter in All Customers and a Health
 * Check row — rather than inventing a second way of reporting the same kind of thing.
 *
 * ⛔ AND IT IS TWO SPEEDS, BECAUSE MOST HELD BILLS ARE CORRECT. Between the crew
 * doing the Andersons' first house and their fourth, that bill is held every night
 * and nothing is wrong. Naming it in the run log immediately is free and honest;
 * putting a tag on the record and a note in the Inbox has to wait until the hold has
 * outlived any ordinary schedule, or the office learns to click past both.
 *   named in the run log  — as soon as any house on the bill is completed
 *   flagged and noted     — once that completion is BILL_HELD_DAYS old
 *
 * ⚠ THE CLOCK IS `completedAt` ON THE EARLIEST FINISHED HOUSE, and it is measured
 * from that rather than from "how long the hold has run" on purpose: a counter would
 * have to be stored and would climb every night the run fires, so re-running the
 * batch twice in one evening would age the hold by two days. `completedAt` is written
 * once by `hlxMarkJobDone` and cannot drift.
 *
 * ⚠ AND IT IS DELIBERATELY NOT BUILT ON `scheduled` / `scheduledDate`. "Is a crew
 * still coming for the blocking house" is the question this would most like to ask,
 * and those two stamps are the ones [[SCH-73]]/[[SCH-74]] record as outliving the
 * booking they describe — a customer reading "scheduled for Oct 16" with no Oct 16 on
 * the schedule. A billing warning inherits that unreliability the moment it reads
 * them, so it asks a question those fields cannot get wrong instead.
 */
const BILL_HELD_DAYS = 10;
function heldBillReason(o) {
  const fix = (o.blockedByFix || []).map(function (h) {
    return (h.data.address || h.data.name || 'a house') + ' still needs a fix';
  });
  const notDone = (o.notDoneYet || []).map(function (h) {
    return (h.data.address || h.data.name || 'a house') + ' is not marked done';
  });
  /* ⚠ THE HOUSES ARE NAMED, NOT COUNTED. "1 house is holding this bill" sends
     somebody back to the screen to work out which; the address is the whole of what
     they need to go and act on it. Capped so a payer with a dozen houses cannot
     write a paragraph into a note that is itself size-capped. */
  const all = fix.concat(notDone);
  if (!all.length) return '';
  return all.slice(0, 4).join('; ') + (all.length > 4 ? '; and ' + (all.length - 4) + ' more' : '');
}
/* The oldest completion on this bill, in millis, or 0 when nothing is finished yet. */
function heldBillWorkDoneAt(active) {
  let oldest = 0;
  (active || []).forEach(function (h) {
    if (h.data.completed !== true) return;
    const ms = toMillis(h.data.completedAt);
    if (!ms) return;
    if (!oldest || ms < oldest) oldest = ms;
  });
  return oldest;
}
async function reportHeldBill(o) {
  const payer = o.payer;
  if (!payer) return;
  const why = heldBillReason(o);
  const doneAt = heldBillWorkDoneAt(o.active);
  /* Nothing on this bill has been finished, so nothing has been earned and there is
     nothing to report — the crew simply has not been yet. Any flag already standing
     is cleared, because the bill is no longer holding money. */
  if (!doneAt) { await clearHeldBill(payer); return; }

  if (o.heldNames.length < 20) {
    o.heldNames.push((payer.data.name || payer.data.address || payer.id) + ' — ' + why);
  }

  const heldDays = Math.floor((Date.now() - doneAt) / 86400000);
  if (heldDays < BILL_HELD_DAYS) {
    /* Still inside the window where a held bill is ordinary. Clear any flag from an
       earlier season or an earlier hold rather than leaving a stale tag standing. */
    await clearHeldBill(payer);
    return;
  }

  /* ⚠ THE NOTE GOES UP ONCE, not nightly — guarded on the flag not already being
     set, exactly as the no-email note is. A note every night about the same house is
     how somebody learns to ignore the folder. The `why` is re-written every run
     though, because the blocking house can change while the hold stands. */
  const first = !payer.data.billHeld;
  await tryFirestore('held-bill flag', () =>
    db.collection('jobAddresses').doc(payer.id).update({
      billHeld: true,
      billHeldAt: admin.firestore.FieldValue.serverTimestamp(),
      billHeldWhy: why
    }));
  if (first) {
    await tryFirestore('held-bill note', () =>
      db.collection('messages').add({
        topic: 'Bill Held', folder: 'System',
        name: payer.data.name || '', phone: payer.data.phone || '',
        email: payer.data.email || '', contactMethod: '',
        message: (payer.data.name || 'A customer') + ' has had work done — the oldest ' +
                 'finished house on their bill was completed ' + heldDays + ' days ago — but ' +
                 'their invoice is being held because ' + why + '. Nothing has been billed ' +
                 'and nothing will be until every house on that bill is finished, which is ' +
                 'the rule. They are in All Customers under the "Bill Held" filter. Marking ' +
                 'the last house done, or clearing the fix, releases the bill on the next ' +
                 'nightly run by itself.',
        autoQueuedToWarehouse: false, needsReassign: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      }));
  }
}
async function clearHeldBill(payer) {
  /* Written only when it is actually set, so an ordinary night writes nothing extra
     to ~960 records — the same economy the no-email clear makes. */
  if (!payer || !payer.data.billHeld) return;
  await tryFirestore('held-bill flag clear', () =>
    db.collection('jobAddresses').doc(payer.id).update({
      billHeld: false, billHeldAt: null, billHeldWhy: ''
    }));
}
function houseIsOnTheBillServer(d) {
  if (!d) return false;
  /* ⭐ HUNG IS HUNG (2026-08-26, Q-013). Addie: "Any house hung no matter what should
     be charged. This will only be overuled if it is our fault... if we hung the lights
     and there is no reason to not charge them than we will charge them still."
     So `completed` is tested FIRST, ahead of every status — a flat "no" included.
     ⚠ THIS IS WHY IT IS FIRST AND NOT LAST. Until this ruling a house that had been
     hung and afterwards answered "no" was dropped from the bill outright, so the work
     was never charged for and nothing said so. Q-012 had already settled the same
     thing for back-next-year; this finishes it for the one case left over.
     ⚠ "OVERRULED IF IT IS OUR FAULT" IS A HUMAN DECISION, NOT A FIELD. The office
     writes it off on the invoice — credits already exist for exactly that. Inventing
     an automatic our-fault test would be the app guessing at fault, which is the one
     thing it must not do with money.
     ⚠ AND IT IS SAFE ONLY BECAUSE Start New Season CLEARS `completed` on every
     customer — verified in the season reset write before this shipped. If that ever
     stops, this line bills people for LAST season's work every season, for ever.
     Folded in from the billing-groups branch, which reached this ruling in parallel. */
  if (d.completed === true) return true;
  const said = String(d.rsvpStatus || '').trim().toLowerCase();
  if (said === 'no') return false;
  if (said === 'backnextyear' || d.maybeNextYear === true) return false;
  return true;
}
async function billedHousesByIds(ids) {
  const wanted = (Array.isArray(ids) ? ids : []).filter(Boolean);
  if (!wanted.length) return [];
  const refs = wanted.map(function (id) { return db.collection('jobAddresses').doc(id); });
  const snaps = await db.getAll.apply(db, refs);
  const out = [];
  snaps.forEach(function (s) {
    if (!s.exists) return;                       // deleted since the bill was built
    const d = s.data() || {};
    if (!houseIsOnTheBillServer(d)) return;
    out.push(houseBillingRow(s.id, d));
  });
  return out;
}
async function billedHousesByKey(key, selfId, selfData) {
  const out = [];
  const seen = {};
  const add = function (id, d) {
    if (seen[id] || !houseIsOnTheBillServer(d)) return;
    seen[id] = true;
    out.push(houseBillingRow(id, d));
  };
  if (selfId) add(selfId, selfData || {});
  if (!key) return out;
  const snap = await db.collection('jobAddresses').where('billToPhone', '==', key).get();
  snap.forEach(function (d) { add(d.id, d.data() || {}); });
  return out;
}

/* --- portalLookup ---------------------------------------------------------
 * Replaces every direct jobAddresses read the public site used to do,
 * including the three full-collection downloads that made every portal
 * visitor pull down the entire customer list.
 *
 * Input:  { token }  or  { phone, lastName }  or  { email, lastName }
 * Output: { found, id, token, record, deactivated }
 */
exports.portalLookup = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const token = body.token ? String(body.token).trim() : '';
  const phone = digitsOnly(body.phone);
  const email = body.email ? String(body.email).toLowerCase().trim() : '';
  const lastName = body.lastName ? String(body.lastName) : '';
  const quoteToken = body.quoteToken ? String(body.quoteToken).trim() : '';

  let match = null;

  if (token) {
    match = await findByToken(token);
    // Quote emails carry a quoteToken instead of a portalToken. If the token
    // didn't match a customer, try it as a quote token before giving up.
    if (!match && quoteToken) {
      const qSnap = await db.collection('quotes')
        .where('quoteToken', '==', quoteToken).limit(1).get();
      if (!qSnap.empty) {
        const qData = qSnap.docs[0].data();
        const qPhone = digitsOnly(qData.phone);
        if (qPhone) {
          /* ⚠ A quote token is NOT a customer credential and must never be
             upgraded into one. The public quote form generates quoteToken in
             the visitor's own browser (index.html) and saves it on the quote,
             so whoever submitted the form already knows it. This branch used
             to look the quote's phone up in jobAddresses and, on a hit, return
             that customer's real portalToken, invoiceKey and record — which
             includes their home address and gate code. Anyone who knew a
             customer's phone number could submit a quote against it and take
             over the account, then edit it through portalSave. Token lookups
             are deliberately not rate limited, so there was nothing slowing it
             down either. Fixed 2026-08-14.

             A quote token now only ever returns the quote. A returning
             customer who wants their account signs in with phone/email + last
             name, which is rate limited and name checked. */
          return {
            found: true,
            id: qSnap.docs[0].id,
            token: quoteToken,
            deactivated: false,
            isQuote: true,
            record: { name: qData.name || '', phone: qPhone, email: qData.email || '' }
          };
        }
      }
    }
  } else if (phone) {
    await checkRateLimit('phone_' + phone);
    match = await findByPhone(phone);
    /* The payer's surname, or any surname in the household they are billing —
       see nameMatchesHousehold. */
    if (match && !(await nameMatchesHousehold(match.data, match.id, lastName))) match = null;
  } else if (email) {
    await checkRateLimit('email_' + email);
    match = await findByEmail(email);
    if (match && !(await nameMatchesHousehold(match.data, match.id, lastName))) match = null;
  } else {
    throw new HttpsError('invalid-argument', 'No lookup information provided.');
  }

  if (!match) return { found: false };

  const activeToken = await ensureToken(match.id, match.data);
  /* ⚠ MUTATED ONTO match.data BEFORE THE RECORD IS BUILT BELOW. PORTAL_READ_FIELDS is
     copied off that object, so a token minted after the copy reaches the browser as
     undefined and the tab the customer just opened is blank — on their FIRST visit,
     which is the one visit where it is guaranteed to be new. */
  match.data.referralToken = await ensureReferralToken(match.id, match.data);

  /* ---- every house this person has, not just the first one --------------
   *
   * The back end has supported multi-property billing all along: houses are
   * grouped by billToPhone and billed as ONE invoice with a line per address.
   * The portal stopped at the first match, so a customer with a cabin as well
   * as a house saw ONE address and a combined balance covering both, with
   * nothing on screen to explain why the number was bigger than the house
   * they were looking at.
   *
   * Returns the sibling addresses so the portal can name them. Deliberately
   * cheap: one query on the billing key, and only the fields needed to tell
   * the houses apart — nothing here is a second full customer record.
   *
   * ⚠ NAMES, not just addresses. "Who exactly am I paying for this year" is
   * the question, and an address alone does not answer it for a parent paying
   * for two children — see houseBillingRow.
   */
  let houses = [];
  try {
    const billKey = digitsOnly(match.data.billToPhone) || invoiceKeyFor(match.data);
    // The payer's own house first, then anything billed to them.
    houses = await billedHousesByKey(billKey, match.id, match.data);
  } catch (err) {
    // A failed sibling lookup must never stop somebody reaching their account.
    console.error('[HU] multi-house lookup failed', err);
    houses = [];
  }

  return {
    found: true,
    id: match.id,
    token: activeToken,
    deactivated: match.data.rsvpStatus === 'no',
    invoiceKey: invoiceKeyFor(match.data),
    record: sanitizeRecord(match.data),
    // Only sent when there is genuinely more than one — the ordinary
    // single-house customer sees no change at all.
    houses: houses.length > 1 ? houses : []
  };
});

/* ⭐ WHAT THE WAREHOUSE ACTUALLY BUILDS FROM — ONE ANSWER (added 2026-08-21,
   known holes C and D). Owner: "Can you make sure it hits the warehouse that is
   very important."

 * ⚠ THE HOLE: only a COLOUR change ever reached the build queue. A member could
 * change their WIRE COLOUR or their TIMER in their own portal, the record
 * updated, an inbox message went up — and needsLightBuild was never set, so they
 * never appeared in Needs Building. The office side was no better: Edit
 * Customer computed needsLightBuild from lightsDescription alone.
 *
 * ⚠ AND BOTH GENUINELY CHANGE WHAT GETS MADE, which is why this is not cosmetic:
 *   - WIRE IS PART OF THE GROUP KEY. whGroupKey(lightsDescription, wireColor) —
 *     the same pattern on white wire and on green wire are two different
 *     bundles on two different shelves. A bundle already made on the old wire
 *     is simply the wrong bundle.
 *   - THE TIMERS LIST IS DERIVED FROM THE BUILD. whBuildQueueGroups collects
 *     timerHouses while walking the queue, so somebody not IN the queue is not
 *     on the timer list — add a timer after their bundle is finished and no
 *     timer is ever put in it.
 *
 * ⚠ hasOwnProperty ON THE INCOMING OBJECT IS LOAD-BEARING. Every caller here
 * sends a PARTIAL update — the portal's preferences section carries no
 * lightsDescription at all — and reading an absent field as "" would report a
 * cleared pattern on every single save, re-queueing the whole book.
 *
 * ⚠ A BLANK TIMER IS "NO", not a third state. index.html has always compared it
 * as (outletTimer || 'No'), so treating blank and No as different would make an
 * untouched record look changed for ever.
 *
 * ⚠ ONE RULE, TWO COPIES, ASSERTED IDENTICAL — the browser cannot run the
 * server's. run-all.js runs both over the same table of cases and fails if they
 * ever disagree, the money-parity pattern. */
/* ⭐ WHAT COLOURS A HOUSE ACTUALLY HAS — BOTH FIELDS ([[WH-28]], 2026-09-10).
 * The twin of `houseLightsText` in admin.html; run-all.js compares the two.
 *
 * ⚠ AN ORDINARY HOUSE KEEPS ITS COLOURS IN `lightColors` AND ITS DESCRIPTION IS EMPTY.
 * `rbDetectColorsAndPattern`, which the master-sheet sync writes through, only fills
 * lightsDescription when a colour REPEATS — a repeat is an alternating pattern where the
 * order matters. Reading the description alone therefore reports every ordinary house as
 * having no colours, which is what let a member change theirs for free: applyLightChange's
 * own rule is that filling colours in for the FIRST time is not a change and is not charged.
 *
 * ⚠ THE DESCRIPTION WINS WHERE THERE IS ONE, because it carries the ORDER and the list
 * does not. Same precedence as the admin copy, and the tests hold them together. */
function houseLightsTextServer(d) {
  const c = d || {};
  const desc = String(c.lightsDescription || '').trim();
  if (desc) return desc;
  return (Array.isArray(c.lightColors) ? c.lightColors.filter(Boolean).join(', ') : '');
}
const WAREHOUSE_BUILD_FIELDS = ['lightsDescription', 'wireColor', 'outletTimer'];
/* ⭐ THE SERVER HALF OF "WHEN WAS THIS SENT TO THE WAREHOUSE" (added 2026-08-28).
   Change this and change `stampBuildQueued` in admin.html, in the same push — the
   portal is where a CUSTOMER re-queues their own house by changing colours or coming
   back after a recycle, so a stamp that existed only in the office would leave exactly
   those houses with a queue date of nothing while the office's had one.
   ⚠ ON THE TRANSITION ONLY, for the same reason as the browser copy: portalSave writes
   this flag on saves that change nothing about the build, and re-stamping there would
   reset the wait on a house nobody has touched. */
/* The server half of "when was their old set asked for back". Change this and change
   `stampRecycleRequested` in admin.html in the same push — the portal is where a
   customer cancels or clears their own colours, which is two of the six ways a recycle
   is queued. */
function stampRecycleRequestedServer(updates, wasQueued) {
  if (updates && updates.needsLightRecycle === true && !wasQueued) {
    updates.lightsRecycleRequestedAt = admin.firestore.FieldValue.serverTimestamp();
  }
  return updates;
}

/* ⭐ WHEN THEIR SEASON STATUS CHANGED (added 2026-08-29). Four values are written to
 * `seasonStatus` — a cancellation asked for, an address changed, changes needed, and
 * confirmed — and NOTHING recorded when any of them happened. A search for a date on it
 * across admin.html, functions/index.js and index.html returned nothing at all.
 *
 * ⚠ THE ONE THAT COSTS IS THE CANCELLATION. A customer asking through their own portal to
 * be let out of the season sits in `cancellation_requested` with a crew still notionally
 * coming, and the office queue had no way to sort by how long anybody had waited — a
 * request made in October looked exactly like one made this morning.
 *
 * ⚠ ON THE TRANSITION ONLY, like every other stamp here. portalSave writes this status on
 * saves that did not change it, so re-stamping would reset the clock every time a customer
 * opened their portal and pressed save.
 *
 * ⚠ AND IT KEEPS WHAT IT CHANGED FROM. "Changed on the 4th" cannot say whether they were
 * cancelling or correcting their address, and those two need opposite actions from the
 * office — so the previous value travels with the date.
 */
function stampSeasonStatusServer(updates, wasStatus) {
  if (updates && typeof updates.seasonStatus === 'string' &&
      updates.seasonStatus !== String(wasStatus || '')) {
    updates.seasonStatusAt = admin.firestore.FieldValue.serverTimestamp();
    updates.seasonStatusWas = String(wasStatus || '');
  }
  return updates;
}

function stampBuildQueuedServer(updates, wasQueued) {
  if (updates && updates.needsLightBuild === true && !wasQueued) {
    updates.lightsQueuedAt = admin.firestore.FieldValue.serverTimestamp();
  }
  return updates;
}

function warehouseRebuildFields(oldData, newData) {
  const o = oldData || {}, n = newData || {};
  const norm = function (field, d) {
    const raw = String(d[field] == null ? '' : d[field]).trim().toLowerCase();
    /* Blank means no timer; see above. */
    if (field === 'outletTimer') return raw === 'yes' ? 'yes' : 'no';
    return raw;
  };
  /* SAME RULE AS admin.html.  ⭐⭐ FILLING IN A BLANK IS NOT A CHANGE (2026-10-05). Dax: "i dont think we actually need to
     rebuild the ones that say rebuild so if there is nothing that makes it seem like its supposed
     to be a rebuild then just delete it from the build list." The activity log showed where
     they came from: from 2026-09-01 the office and the portal filled in returning customers'
     blank colours and wire, and every blank-to-value counted as a change here — 81 houses on the
     build list with nothing behind them. A record learning what a house already has is not the
     house getting different lights.
     ⚠ EXCEPT once this season's bundle is made (lightsMarkedBuiltAt): a set built while the
     wire read "Check lights" really does have to be remade once the wire is known.
     ⚠ outletTimer is not touched — a timer has its own routing (timer-only / removal). */
  return WAREHOUSE_BUILD_FIELDS.filter(function (f) {
    if (!Object.prototype.hasOwnProperty.call(n, f)) return false;
    /* ⚠ A BLANK WIRE BECOMING A NON-WHITE ONE STILL COUNTS (S133): the bundle was made on the
       default white wire, so Green is a real change. Blank → White is the record catching up. */
    if (f !== 'outletTimer' && norm(f, o) === '' && !o.lightsMarkedBuiltAt &&
        (f !== 'wireColor' || norm(f, n) === 'white')) return false;
    return norm(f, n) !== norm(f, o);
  });
}

/* ⭐ DID THIS SAVE TURN A TIMER OFF? ([[WH-34]], 2026-09-11). Addie: "For people who don't
 * want a timer anymore we need to put that in warehouse as Remove Timer."
 *
 * ⛔ THE PORTAL IS THE COMMONEST WAY THIS HAPPENS, which is why the rule cannot live only in
 * admin.html. `outletTimer` is one of PORTAL_WRITE_FIELDS' preferences, so a customer turns
 * their own timer off from their own phone — and if this file does not write the flag, the
 * warehouse is never told and the timer stays in their bin however good the office screen is.
 *
 * ⚠ ONE RULE, TWO COPIES, ASSERTED IDENTICAL — `whTimerCameOff` in admin.html is the other,
 * and run-all.js runs both over the same table of cases. The browser cannot run this one.
 *
 * ⚠ WHAT IS DELIBERATELY *NOT* MIRRORED IS THE ROUTING. admin.html can also route a
 * timer-only save AWAY from the build queue ([[WH-27]]/[[WH-34]]); this file has never had
 * `needsTimerOnly` at all and still sets `needsLightBuild` for any warehouse change, in both
 * directions. That asymmetry pre-dates this and is left exactly as it was rather than widened
 * by half: what is added here is the flag, which is the part that cannot be re-derived later. */
function whTimerCameOffServer(oldData, updates, changedFields) {
  const u = updates || {}, o = oldData || {};
  if (!Array.isArray(changedFields) || changedFields.indexOf('outletTimer') === -1) return false;
  /* A blank timer is "No" everywhere, so only a stored Yes can come off. */
  if (String(o.outletTimer == null ? '' : o.outletTimer).trim() !== 'Yes') return false;
  const now = Object.prototype.hasOwnProperty.call(u, 'outletTimer') ? u.outletTimer : o.outletTimer;
  return String(now == null ? '' : now).trim() !== 'Yes';
}

/* ---- WHAT A CUSTOMER CHANGED IN THEIR OWN PORTAL -------------------------
 *
 * ⭐ THE LAST OF ADDIE'S SIX, AND THE OFFICE HALF WAS ALREADY DONE (added 2026-08-29).
 * Her list ended "or changed timer settings this date. Changed address this date." Both
 * are EDITS rather than stages, and the answer to an edit is a log line rather than a
 * stamp — "Address changed on 3 Oct" is a worse answer than none, because the question is
 * always what it changed FROM. `describeCustomerChanges` in admin.html does exactly that
 * for the office.
 *
 * ⚠ AND IT DID NOTHING AT ALL FOR THE CUSTOMER. The activity log is written only from
 * admin.html, so a timer switched on in Edit Customer produced "Timer: no → yes" and the
 * same switch flicked by the customer in their own portal produced NOTHING — not a stamp,
 * not a line, nothing. The office half looked complete, which is why nobody noticed the
 * other half was missing. Exactly the asymmetry `lightsChangedVia` exists to close one
 * level up, in a new place.
 *
 * ⚠ TWO COPIES, AND THE SCOPE IS WHAT MAKES THEM SAFE. This is the same two-copies
 * problem as the invoice maths, and it gets the same answer: a parity test. What keeps it
 * small is that the portal can only ever write PORTAL_WRITE_FIELDS — sixteen fields — so
 * this table is deliberately that set and no more, and `change-log.test.js` runs both
 * copies over every one of them and fails the moment they disagree about a sentence.
 *
 * ⚠ IT DECIDES NOTHING, like the log it writes into. Nothing anywhere reads these rows
 * back into business logic; they are a record for a person, which is what makes it safe
 * to write from a path that also moves money.
 */
const PORTAL_CHANGE_LABELS = {
  name: 'Name', phone: 'Phone', phone2: 'Second phone',
  email: 'Email', email2: 'Second email', address: 'Address',
  gateCode: 'Gate code', installPreference: 'When they want it hung',
  wireColor: 'Wire colour', outletTimer: 'Timer',
  specificOutlet: { label: 'Specific outlet', kind: 'yesno' },
  specificOutletNotes: 'Which outlet', notes: { label: 'Notes', kind: 'text' },
  lightsDescription: 'Light colours',
  houseSides: { label: 'Sides of the house', kind: 'number' },
  /* ⭐ ADDED 2026-09-06 with houseSidesList itself. A portal-writable field with no
     label here is SILENCE: the customer ticks Front and Back, the record changes, and
     their history says nothing — which reads exactly like the save never happening.
     change-log.test.js is what caught it missing, and it requires the office copy in
     admin.html (CUSTOMER_FIELD_LABELS) to say the same words with the same kind. */
  houseSidesList: { label: 'Which sides', kind: 'list' },
  cancellationReason: { label: 'Why they are cancelling', kind: 'text' }
};
/* ⚠ THE ORDER OF THESE FIRST TWO LINES IS THE RULE, and it is written out in the browser
   copy too because it was found by running the diff rather than reading it: an unticked
   box reaches a save as '' while the record stores false — the same answer spelt two ways
   — so with the blank test first, every save of every customer reported a row of tick
   boxes changing. */
function portalChangeValueText(v, kind) {
  if (kind === 'present') return v ? 'saved' : 'none';
  if (kind === 'yesno' || typeof v === 'boolean') {
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    /* ⛔ A TICK BOX HAS THREE SPELLINGS, NOT TWO, and this line used to read
       `v ? 'yes' : 'no'` — which answers 'yes' for the STRING 'No', because a non-empty
       string is truthy. The portal's own radios post 'Yes'/'No' (index.html, the
       changes_specific_outlet pair), so `specificOutlet` was wrong in BOTH directions at
       once and had been all along: switching it from No to Yes produced NO history row,
       while a record storing boolean `false` saved against a posted 'No' — nobody
       touching anything — reported "no → yes" every single time. Measured by running the
       diff, not by reading it, the same way the blank-versus-false trap below was found.
       ⚠ THE ORIGINAL TRAP STAYS CLOSED, which is the whole difficulty: '' and false must
       still both mean no, or every save of every customer reports its tick boxes
       changing. So blank, 'no', 'false' and '0' are all no, and anything else is yes. */
    const s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
    return (s === '' || s === 'no' || s === 'false' || s === '0') ? 'no' : 'yes';
  }
  if (v === null || v === undefined || v === '') return '(blank)';
  if (kind === 'money') return '$' + (Number(v) || 0).toFixed(2);
  if (kind === 'list') return Array.isArray(v) ? (v.join(', ') || '(blank)') : String(v);
  const s = String(v).replace(/\s+/g, ' ').trim();
  if (!s) return '(blank)';
  return s.length > 60 ? s.slice(0, 60) + '\u2026' : s;
}
const PORTAL_CHANGE_EMPTY_TEXTS = ['(blank)', 'no', 'none', '0', '$0.00'];
/* ⭐ WHICH FIELDS A PORTAL SAVE ACTUALLY CHANGED — ONE ANSWER (split out 2026-09-16,
   [[EM-18]]). This was the first half of describePortalChanges and is now its own function
   because the member's auto-reply has to ask the identical question: the office history and
   the email we send the customer cannot disagree about whether somebody changed their wire
   colour. Two copies of this test is how the activity log records a change the confirmation
   email never mentions.
   ⚠ AND THE TWO SUBTLETIES BELOW ARE WHY A SECOND COPY WOULD BE WRONG RATHER THAN MERELY
   DUPLICATED. A hand-rolled `String(a) !== String(b)` gets both of them backwards: an
   unticked box arrives as '' while the record stores `false`, so every save of every
   customer would report the tick boxes changing — which, on the auto-reply, is an email to
   the whole book saying they changed something they never touched. */
function portalChangedFieldNames(before, updates) {
  const out = [];
  if (!updates) return out;
  const was = before || {};
  Object.keys(PORTAL_CHANGE_LABELS).forEach(function (f) {
    if (!Object.prototype.hasOwnProperty.call(updates, f)) return;
    const spec = PORTAL_CHANGE_LABELS[f];
    const kind = typeof spec === 'string' ? '' : spec.kind;
    const a = portalChangeValueText(was[f], kind);
    const b = portalChangeValueText(updates[f], kind);
    if (a === b) return;
    /* ⚠ A FIELD THE RECORD NEVER HELD, arriving at its own default, is not an edit. Every
       record written before a field existed reports "(blank) → no" on the first save that
       touches it, which would put a row of noise on the history of the whole book. */
    if (!Object.prototype.hasOwnProperty.call(was, f) &&
        PORTAL_CHANGE_EMPTY_TEXTS.indexOf(b) !== -1) return;
    out.push(f);
  });
  return out;
}
function describePortalChanges(before, updates) {
  const was = before || {};
  return portalChangedFieldNames(was, updates).map(function (f) {
    const spec = PORTAL_CHANGE_LABELS[f];
    const label = typeof spec === 'string' ? spec : spec.label;
    const kind = typeof spec === 'string' ? '' : spec.kind;
    return label + ': ' + portalChangeValueText(was[f], kind) +
      ' \u2192 ' + portalChangeValueText(updates[f], kind);
  });
}
/* ⚠ ONE ROW PER SAVE, capped, and SAYING it is capped — the same rule and the same number
   as the office copy, for the same reason: a save is one event, and a row per field turns
   one visit to the portal into a wall nobody scrolls. */
const PORTAL_CHANGE_MAX_FIELDS = 12;
function portalChangeSentence(changes) {
  if (!changes || !changes.length) return '';
  const shown = changes.slice(0, PORTAL_CHANGE_MAX_FIELDS);
  const rest = changes.length - shown.length;
  return 'They changed it themselves in their portal \u2014 ' + shown.join('; ') +
    (rest > 0 ? ' (and ' + rest + ' more)' : '');
}
/* ⚠ IT MUST NEVER BREAK THE SAVE. A note about a change is worth less than the change,
   and this runs on a path that also queues builds and charges a $30 fee. The office copy
   carries the identical guarantee in the identical words. */
async function logPortalChange(custId, changes) {
  const what = portalChangeSentence(changes);
  if (!custId || !what) return null;
  try {
    return await db.collection('activity').add({
      what: what,
      area: 'customers',
      refId: String(custId),
      /* ⚠ NAMED AS THEM, NOT AS A USER. Four people share the dashboard and every other
         row in this log is one of them; a portal edit signed with a staff name would be
         the log actively answering "who changed this" wrongly. */
      who: 'member portal',
      at: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (err) {
    console.error('[HU] portal activity log write failed', what, err);
    return null;
  }
}

/* ⭐ AN AUTO-REPLY WHEN A MEMBER CHANGES SOMETHING ABOUT THEIR HOUSE (2026-09-16, [[EM-18]]).
 * Addie: "can we get an automation email set up for someone who makes a change in the member
 * portal. Like saying something like we'll make sure to make this change on your house."
 *
 * ⚠ THE OFFICE WAS ALREADY TOLD AND THE CUSTOMER WAS NOT. Every one of these changes has
 * raised an Inbox note and a Gmail nudge since [[MSG-17]] — so WE knew, and the person who
 * made the change got a grey "Saved!" that vanishes after 1.5 seconds and nothing else. This
 * is the other direction, and it is the only email in this file that goes to the member
 * because of something the member did.
 *
 * ⛔ THE DIFF IS COMPUTED AGAINST THE RECORD, NEVER FROM WHICH KEYS ARRIVED. The preferences
 * form posts all six of its fields on every save whether they were touched or not, so
 * `updates` is NOT a list of changes — reading it as one would email every customer
 * "you changed your wire colour" every time they corrected a note. `portalChangeLabels`
 * compares each field with what the record already held, and an empty list sends nothing,
 * which is also what makes a re-save of an untouched form silent for free.
 *
 * ⛔ THREE SECTIONS, AND THE OTHER TWO ARE EXCLUDED ON PURPOSE. 'info' is name, phone, email
 * and gate code — not a change to the house, and [[MSG-18]] already settled that an ordinary
 * My Info save is deliberately quiet ("changing gate code or phone number should not notify
 * us"); a customer correcting a typo does not need "we'll make this change on your house".
 * 'cancel' is somebody leaving, and thanking them for a change we are going to make is the
 * wrong thing to send to the one person who just said no.
 *
 * ⚠ SIDES DO NOT PROMISE A PRICE. Changing which sides are lit raises a re-quote, so its
 * line says an updated price is coming rather than letting the template's closing sentence
 * promise work at the old figure.
 */
const PORTAL_CHANGE_EMAIL_SECTIONS = ['lights', 'preferences', 'sides'];
const PORTAL_CHANGE_EMAIL_QUIET_MINUTES = 30;

/* ⭐ THE SAME CHANGES, IN WORDS THE MEMBER WOULD RECOGNISE. The office history says
   "Wire colour: white → green" because the office wants the before as well as the after;
   the customer already knows what they just picked and wants to read that we got it. Two
   renderings of one detection — the same shape as the build badge's chip and its printed
   label, and for the same reason: a coloured pill and a line in an email cannot share a
   renderer but must never make different claims.
   ⚠ IT NAMES ONLY THE HOUSE. Every field portalChangedFieldNames can return is listed
   below or deliberately absent: name, phone, email, address and gate code belong to the
   'info' section this never runs for, and cancellationReason belongs to 'cancel'. A field
   added to PORTAL_CHANGE_LABELS later and not added here is SILENT rather than wrong — the
   email simply will not mention it, which is why the gate in run-all.js counts them. */
function portalChangeLabels(oldData, updates) {
  const fields = portalChangedFieldNames(oldData, updates);
  const has = function (f) { return fields.indexOf(f) !== -1; };
  /* Their own words go into an email they will read, so a long value is cut rather than
     pasted whole — and `notes` is not echoed at all, for the same reason. */
  const shown = function (f, blank) {
    const v = updates && updates[f];
    const s = Array.isArray(v) ? v.filter(Boolean).join(', ') : String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!s) return blank;
    return s.length > 80 ? s.slice(0, 77) + '\u2026' : s;
  };
  const out = [];
  if (has('lightsDescription')) {
    out.push('The light colours on your house \u2014 now ' + shown('lightsDescription', 'not set'));
  }
  if (has('wireColor')) {
    out.push('Your wire colour \u2014 now ' + shown('wireColor', 'not set'));
  }
  if (has('outletTimer')) {
    out.push('Whether we fit an outlet timer \u2014 now ' + shown('outletTimer', 'not set'));
  }
  /* ⚠ ONE LINE FOR THE PAIR. specificOutlet and specificOutletNotes are one answer stored
     in two fields, and ticking the box while typing the note changes both — two lines would
     tell the member they made two changes when they made one. The sides pair below is the
     same shape, for the same reason. */
  if (has('specificOutlet') || has('specificOutletNotes')) {
    out.push('Which outlet we plug into');
  }
  if (has('installPreference')) {
    out.push('When you would like your lights hung \u2014 now ' + shown('installPreference', 'no preference'));
  }
  if (has('notes')) {
    out.push('The note you have left us');
  }
  /* ⚠ SIDES PROMISE NOTHING ABOUT THE PRICE. Changing which sides are lit raises a
     re-quote, so this line says an updated price is coming rather than letting the
     template's closing sentence promise the work at the old figure. */
  if (has('houseSides') || has('houseSidesList')) {
    out.push('Which sides of your house we light \u2014 we will send you an updated price before anything changes');
  }
  return out;
}

/* ⭐ THE SERVER TELLS THE OFFICE THE SAME WAY THE BROWSER DOES ([[MSG-31]], 2026-09-21).
 * Addie: "No messages coming from members or member portal changes should be going to
 * admin inbox. There shouldn't even be duplicated emails in the admin inbox."
 *
 * ⛔ [[MSG-30]] ONLY EVER TOUCHED THE BROWSER, WHICH IS WHY SHE WAS STILL READING THEM.
 * `tellOffice` in index.html made the Gmail the destination and the Inbox the fallback
 * for the twelve member-MESSAGE paths two days ago. This file went on writing its own
 * rows unconditionally from five member PORTAL ACTIONS — a colour change made after the
 * route was built, a rejoin after recycling, an RSVP no or back-next-year, a declined
 * re-quote and a declined add-on — none of which that change could reach. The rule was
 * half-applied and the half nobody could see from index.html was the half still filling
 * her Inbox.
 * ⛔ AND THE COLOUR CHANGE WROTE BOTH SIDES. The browser emails and writes a row only
 * when that send fails; the server wrote one every time. One member action, two rows,
 * different wording — which is the duplication she is describing, and why deleting
 * either side on its own would have been the wrong fix.
 *
 * ⚠ THIS SUPERSEDES PART OF [[RS-59]] (R-024) AND THAT ROW IS MARKED, NOT DELETED. Ten
 * days ago she asked for the RSVP declines to have "there own section" in the Inbox and
 * to land "in the folder with the response they choose". Today she has asked for member
 * portal changes to stay out of the Inbox altogether. The newer answer wins, and the
 * older one is still why the FOLDER machinery is kept rather than ripped out: it is what
 * files a decline the day the Gmail is down, which is the one day those rows exist.
 *
 * ⚠ EACH NOTICE REPORTS ITSELF AND NEVER GUESSES ABOUT THE OTHER SIDE. The server cannot
 * know whether the browser's email went, so it sends its own and writes its own row only
 * if its OWN send did not go. Two notices about one event are two emails in the Gmail,
 * which is where she asked for them; what she asked to stop is rows appearing in the
 * Inbox that nobody chose.
 *
 * ⚠ IT READS `settings/emailjs` DIRECTLY, which only the server can. The public page has
 * to go through `publicConfig` because that document is staff-only — the very read
 * that was denied for weeks and silently switched off every alert.
 * ⚠ AND IT NEEDS THE PRIVATE KEY. EmailJS refuses a non-browser origin without
 * `accessToken`, while the browser sends with the public key alone. A send that 200s in a
 * browser and 403s here is exactly the shape of that mistake, and it would fall back to
 * the Inbox for ever while looking like the feature working. Every other send in this
 * file already passes it; this one is held to the same three keys they are.
 *
 * ⛔ THE ROW IS WRITTEN ON EVERY FAILURE PATH, A THROW INCLUDED. These notices are the
 * only record that a member did something — a lost decline is a customer who told us and
 * was never heard. Silence is the one outcome that must be impossible here, which is why
 * the catch FILES rather than logs, and why the last resort logs both reasons together:
 * the mail failure and the write failure are different faults, and the second one alone
 * sends somebody hunting for the wrong problem.
 * ⚠ AND `alertFailed` / `alertFailReason` RIDE ON THE ROW, exactly as the browser's do.
 * `msgAlertFailedNoteHtml` already prints them on both row renderers, and a row with no
 * marker is indistinguishable from the double-post she asked to have removed — the first
 * thing she would conclude is that this change did not work.
 * ⚠ `createdAt` IS SET HERE, never by the caller, for the same reason `tellOffice` does
 * it: a row whose time came from the caller is a row that arrives undated the day
 * somebody forgets it.
 * ⚠ AND IT NEVER THROWS. Every caller has already written the thing the member did, and
 * an alert that rejects must not turn a recorded answer into an error on their screen. */
/* ⭐ A COPY OF THE CUSTOMER IS KEPT WHEN THEY SAY NO ([[ARCH-01]], 2026-09-23).
 * Addie: "any person who gets deleted by the trash bin or delete costumer or say no
 * through quotes or RSVP should be archived."
 *
 * ⛔ SHE CHOSE TO KEEP THEM AND ADD A COPY, not to remove them — so nothing here
 * deletes anything. They stay a customer, their money is untouched, their place on the
 * books is untouched, and a snapshot of what they looked like on the day they answered
 * goes to the Archive.
 *
 * ⚠ TWO DOORS, ONE ANSWER, AND THIS IS THE ONE THAT MATTERS MOST. The office's own
 * dropdown writes its copy in admin.html's Edit Customer save; this is the RSVP LINK,
 * which is how nearly every no actually arrives. A browser-only rule would take a copy
 * of the handful the office types in and none of the several hundred who answer their
 * email, which is the shape [[WH-34]] already records going wrong.
 *
 * ⛔ IT WRITES NO `recycled` FIELD, AND THE ABSENCE IS DELIBERATE. The warehouse recycle
 * queue asks `where('recycled','==',false)`, and Firestore cannot match an absent field
 * — so this row is not in that queue. The live customer record already carries
 * `needsLightRecycle`, and a second row would send somebody to the same house twice.
 * ⛔ AND `stillACustomer` IS TRUE. The Archive row says "Removed" otherwise, which about
 * this customer is simply false — a screen somebody searches for a lost record is the
 * last place that may lie about what it holds.
 *
 * ⚠ THE SHAPE IS `archiveCustomerSnapshot`'s IN admin.html AND THE TWO ARE COMPARED.
 * One collection read by one screen and one queue, written from two files: the row
 * built here and the row built there must carry the same keys or the Archive starts
 * showing two shapes. `archive-customer.test.js` runs both and requires the same keys
 * out.
 * ⚠ AND IT NEVER THROWS. Their answer is already written by the time this runs, and a
 * failed copy must not turn a recorded decision into an error on their screen. */
async function archiveCustomerSnapshotServer(id, d, opts) {
  const o = opts || {};
  const row = {
    customer: d || {},
    archivedAt: admin.firestore.FieldValue.serverTimestamp(),
    archivedBy: 'the RSVP link',
    reason: o.reason || 'archived',
    stillACustomer: !!o.stillACustomer
  };
  if (o.recycled !== undefined) row.recycled = !!o.recycled;
  if (o.customerNumberWas !== undefined) row.customerNumberWas = o.customerNumberWas || '';
  try {
    await db.collection('archivedCustomers').doc(id).set(row);
    return { archived: true, row: row };
  } catch (err) {
    console.error('[HU] could not archive a copy of the customer who said no:', err);
    return { archived: false, row: row };
  }
}
async function tellOfficeServer(emailParams, row) {
  let why = '';
  try {
    const snap = await db.collection('settings').doc('emailjs').get();
    const cfg = snap.exists ? (snap.data() || {}) : {};
    if (!cfg.serviceId || !cfg.notifyTemplateId || !cfg.privateKey) {
      why = 'EmailJS is not set up for the server yet';
    } else {
      const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: cfg.serviceId,
          template_id: cfg.notifyTemplateId,
          user_id: cfg.publicKey || '',
          accessToken: cfg.privateKey,
          template_params: emailParams
        })
      });
      if (res.ok) return { sent: true, why: '' };
      why = 'the email service refused it: ' + String(await res.text()).slice(0, 200);
    }
  } catch (err) {
    why = (err && err.message) || 'the email service could not be reached';
  }
  try {
    await db.collection('messages').add(Object.assign({}, row, {
      alertFailed: true,
      alertFailReason: why,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    }));
    return { sent: false, filed: true, why: why };
  } catch (err) {
    console.error('[HU] office notice could not be emailed OR filed. mail:', why, 'write:', err);
    return { sent: false, filed: false, why: why };
  }
}

/* ⚠ BEST EFFORT, AND IT NEVER THROWS. Every caller has already written the change; an email
   that cannot be sent must not turn a save that worked into an error on the member's screen.
   The reason is returned rather than swallowed so the log says which of the seven quiet exits
   it took — "nothing was sent" and "nothing was sent because the template was deleted" need
   different actions, and a bare silence needs somebody to guess. */
async function sendPortalChangeEmail(custId, d, labels) {
  if (!labels || !labels.length) return { sent: false, why: 'nothing actually changed' };

  const to = String((d && d.email) || '').trim();
  if (!to) return { sent: false, why: 'no email address on file' };

  const cfgSnap = await db.collection('settings').doc('portalChangeEmail').get();
  const cfg = cfgSnap.exists ? (cfgSnap.data() || {}) : {};
  /* ⚠ OFF UNTIL SHE TURNS IT ON. This mails real customers the moment it works, so it must
     not start doing that on the deploy that adds it. */
  if (cfg.enabled !== true) return { sent: false, why: 'the auto-reply is switched off' };
  if (!cfg.templateId) {
    return { sent: false, why: 'no template is picked under Automation Emails > Templates' };
  }

  /* ⚠ THE SAME CHANGE TWICE IN HALF AN HOUR IS ONE EMAIL, and it is fingerprinted on the
     WORDING rather than on which fields moved. Fingerprinting the fields would suppress a
     real red-then-blue correction and leave the member holding an email that names the
     colour they backed out of — a stale confirmation is worse than a second one. This way
     only a genuinely identical re-save is quiet, and every different outcome is confirmed.
     Same dedupe shape as the error folders' repeat window. */
  const fingerprint = labels.join(' | ');
  const lastAt = d && d.portalChangeEmailAt;
  if (d && d.portalChangeEmailKey === fingerprint && lastAt && typeof lastAt.toMillis === 'function') {
    const mins = (Date.now() - lastAt.toMillis()) / 60000;
    if (mins >= 0 && mins < PORTAL_CHANGE_EMAIL_QUIET_MINUTES) {
      return { sent: false, why: 'the same change was already confirmed a few minutes ago' };
    }
  }

  /* ⚠ BY ID, AND A DELETED TEMPLATE SENDS NOTHING RATHER THAN INVENTED WORDING. [[EM-16]]'s
     lesson: a name lookup is a second opinion about which of her emails this is, and a
     built-in fallback body is wording she never wrote going out over her name with nothing
     on any screen saying it happened. */
  const tplSnap = await db.collection('emailTemplates').doc(String(cfg.templateId)).get();
  if (!tplSnap.exists) {
    return { sent: false, why: 'the picked template has been deleted — pick one again' };
  }
  const tpl = tplSnap.data() || {};

  const mailSnap = await db.collection('settings').doc('emailjs').get();
  const mail = mailSnap.exists ? (mailSnap.data() || {}) : {};
  if (!mail.serviceId || !mail.templateId || !mail.privateKey) {
    return { sent: false, why: 'EmailJS is not set up on the server (Automation Emails > EmailJS Setup)' };
  }

  const token = await ensureToken(custId, d);
  const portalUrl = 'https://highlightingutah.com/#/payment' + (token ? ('?token=' + token) : '');
  const btn = 'display:inline-block; padding:11px 18px; border-radius:8px; text-decoration:none;'
    + ' font-weight:bold; font-family:Arial,sans-serif; font-size:14px; margin:6px 4px;';
  const list = '<ul style="margin:10px 0 0; padding-left:20px;">'
    + labels.map(function (l) { return '<li style="margin:4px 0;">' + escServer(l) + '</li>'; }).join('')
    + '</ul>';

  let body = String(tpl.body || '');
  body = body.split('{{name}}').join(properNameServer(d.name) || 'there');
  body = body.split('{{portal_link}}').join(portalUrl);
  body = body.split('{{portal_button}}').join(
    '<a href="' + portalUrl + '" style="' + btn + ' background:#D89F3D; color:#1E3B2C;">See my account</a>');
  /* ⭐ THE LIST IS APPENDED WHEN THE TOKEN IS NOT THERE, which is [[MSG-28]]'s rule applied to
     a template SHE edits. The whole point of this email is saying WHICH change we have got
     down; a body edited later that happens to drop {{change}} would send "we'll make sure to
     make this change on your house" naming no change at all — this same bug re-armed, with
     nothing anywhere going red. So the token positions it, and its absence cannot lose it. */
  if (body.indexOf('{{change}}') !== -1) {
    body = body.split('{{change}}').join(list);
  } else {
    body = body + list;
  }

  const subject = templateSubjectOr(tpl, 'We have got your change')
    .split('{{name}}').join(properNameServer(d.name) || 'there');

  const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_id: mail.serviceId,
      template_id: mail.templateId,
      user_id: mail.publicKey || '',
      accessToken: mail.privateKey,
      template_params: {
        to_email: to, to_name: d.name || '',
        subject: subject, body: body, message: body
      }
    })
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    return { sent: false, why: 'the mail service refused it: ' + text };
  }

  /* ⚠ STAMPED ONLY AFTER THE SEND SUCCEEDS, so a refusal does not start a quiet window that
     suppresses the retry as well as the send that never happened. */
  await db.collection('jobAddresses').doc(custId).update({
    portalChangeEmailAt: admin.firestore.FieldValue.serverTimestamp(),
    portalChangeEmailKey: fingerprint
  });
  return { sent: true, why: '' };
}

/* --- portalSave -----------------------------------------------------------
 * Input: { token, section, data }
 *   section = 'info' | 'preferences' | 'lights' | 'cancel'
 * Only the fields listed in PORTAL_WRITE_FIELDS for that section are written.
 */
exports.portalSave = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const token = body.token ? String(body.token).trim() : '';
  const section = String(body.section || '');
  const incoming = body.data || {};

  if (!token) throw new HttpsError('invalid-argument', 'Missing portal token.');
  const allowed = PORTAL_WRITE_FIELDS[section];
  if (!allowed) throw new HttpsError('invalid-argument', 'Unknown save section.');

  const match = await findByToken(token);
  if (!match) throw new HttpsError('not-found', 'Account not found.');

  /* ⚠ BEFORE A SINGLE FIELD IS READ OFF THE REQUEST. Checked here rather than
     after the updates are assembled so there is no version of this function in
     which a held customer's data has been touched at all.
     ⚠ 'cancel' IS EXEMPT BY NAME, not by accident — see arrearsHoldBlocks. */
  if (section !== 'cancel') {
    const held = await arrearsHoldBlocks(match.data);
    if (held) throw arrearsHoldError(held);
  }

  const updates = {};
  allowed.forEach(function (f) {
    if (incoming[f] !== undefined) updates[f] = incoming[f];
  });
  if (Object.keys(updates).length === 0) {
    throw new HttpsError('invalid-argument', 'Nothing to save.');
  }

  /* ⛔ THE ONLY TWO WIRE COLOURS THERE ARE, AND 'Any' IS NOT ONE OF THEM ([[OPT-21]]).
     Addie: "they can choose Any. Which will mean we choose." So Any is the ABSENCE of an
     answer and must never reach the record — storing it is exactly the invented colour
     [[WH-35]] was written about, and wire-pick.test.js already names "'Any' read as an
     answer" as one of the silent ways this goes wrong.
     ⛔ AND IT NEVER CLEARS WHAT IS ON FILE. A blank arriving here is deleted from the
     update rather than written, so somebody picking Any cannot wipe a colour the warehouse
     read off a photo of their gutter, and cannot wipe one the office typed. The portal may
     set this field and may change it between the two real values; it may not empty it.
     ⚠ CHECKED AGAINST THE LIST, NOT MERELY FOR TRUTHINESS — the client already sends only
     a real choice, and this is the half a client cannot be trusted for. */
  if (updates.wireColor !== undefined) {
    const wire = String(updates.wireColor || '').trim();
    if (wire !== 'White' && wire !== 'Green') delete updates.wireColor;
    else updates.wireColor = wire;
    if (Object.keys(updates).length === 0) {
      throw new HttpsError('invalid-argument', 'Nothing to save.');
    }
  }

  // Normalise phone fields so lookups keep working.
  if (updates.phone !== undefined) updates.phone = digitsOnly(updates.phone);
  if (updates.phone2 !== undefined) updates.phone2 = digitsOnly(updates.phone2);

  const oldData = match.data;
  const oldPhone = digitsOnly(oldData.phone);
  const oldKey = invoiceKeyFor(oldData);
  let addressChanged = false;

  if (section === 'info') {
    addressChanged = !!(oldData.address && updates.address &&
                        updates.address !== oldData.address);
    /* ⭐ AN INFO SAVE NO LONGER WRITES seasonStatus AT ALL (Addie, 2026-09-10:
       "changing gate code or phone number should not notify us").

       This line used to write the re-quote state on EVERY save of this tab:
       'address_changed' when the address string differed, 'needs_changes'
       otherwise. Both are states resolved by answering a quote, and no quote
       exists for a corrected phone number or a gate code — so fixing a typo
       parked a customer in Needs Changes for ever. That is the same trap
       portalSetGateCode was split out of portalSave to avoid (see the note
       above it); this closes it for the tab itself.

       ⚠ MOVING HOUSE IS NOT THIS PATH ANY MORE. It has its own door —
       portalChangeAddress below — because the two are not the same event and
       the string differing cannot tell them apart: adding an apartment number
       and moving to Springville both just change the text. A move now writes
       PENDING fields and leaves the live address alone until the office
       applies it, so the pin, the town and any frozen route stop can never
       disagree with the address on the screen.

       addressChanged is still computed: it is returned to the browser below
       and read by nothing that writes. */
  }

  /* ⭐ CHANGING WHICH SIDES CHANGES THE PRICE.
     Owner, 2026-08-18: "if it says how many sides it should say you will be
     requoted and have them okay or cancel".

     The customer is warned in the portal before they save, but a warning
     nobody acts on is theatre — so the record is FLAGGED here, which is what
     puts them in front of the office. Same shape as the other portal signals:
     a field on the record that a list in admin reads.

     ⚠ VALIDATED, not trusted. This arrives from a browser, so it is reduced to
     the four keys the app knows; anything else is dropped rather than stored.
     A free-text array here would end up on a crew card. */
  if (section === 'sides') {
    /* ⭐ A COUNT, NOT FOUR NAMES. Owner, 2026-08-19: "we need it to say 1, 2, 3, or 4
       sides of the house so then it can just be connected and we dont have to guess if
       its the left or right side." Her sheet has said "2 sides" for years; asking the
       member WHICH two invented a fact nobody ever recorded.

       ⚠ STILL VALIDATED SERVER-SIDE, and for the same reason as before: this arrives
       from a browser. A count is narrower than a list of keys, not looser — anything
       that is not 1 to 4 becomes 0, which reads as "not recorded".

       ⚠ THE OLD SHAPE STILL COUNTS. Members saved before today hold an array of side
       names, and three names is three sides. Rejecting it would tell a member with a
       full record that nothing is on file. */
    /* ⭐ ONE SIDE IS THE DEFAULT. The same floor as houseSideCount in admin.html
       and portalSideCount in index.html, and it MUST match them: this value is one
       half of `updates.houseSides !== before`, which raises a re-quote. A default on
       one side of that and a zero on the other sends a re-quote to every customer
       whose sides were never written down, for a change nobody made. */
    const asCount = function (v) {
      if (Array.isArray(v)) {
        const listed = Math.min(4, v.filter(Boolean).length);
        return listed || 1;
      }
      const n = Number(String(v == null ? '' : v).replace(/[^0-9]/g, ''));
      return (n >= 1 && n <= 4) ? n : 1;
    };
    updates.houseSides = asCount(updates.houseSides);
    /* ⭐ WHICH SIDES, BY NAME (2026-09-06). Addie: "how are we supposed to know
       which sides they want if it just says how many ... that's why we need
       them to say which side of the house they want done from where their
       front door stands." Additive, never a replacement — houseSides above is
       still what raises the re-quote flag below, unchanged.

       ⚠ VALIDATED SERVER-SIDE, same as the count: reduced to the four names the
       app knows, in one fixed order, deduped and capped at four — anything else
       (a stray value, a duplicate, more than four) is dropped rather than
       stored, the same discipline as the four-key reduction just above it.

       ⚠ THE LIST WINS THE COUNT WHEN BOTH ARRIVE. A client that sends three
       names and a count of two disagreeing with each other is either a stale
       page or a tampered request; the list is the one a person actually ticked
       box by box, so it is the one trusted to say how many. */
    /* ⚠ THE RULE MOVED TO sanitizeSideNames ([[OPT-23]], 2026-09-18) so the quote form
       can ask it too. Nothing about what survives changed — same four names, same order,
       same dropping of anything else. */
    if (updates.houseSidesList !== undefined) {
      const sanitized = sanitizeSideNames(updates.houseSidesList);
      if (sanitized.length) {
        updates.houseSidesList = sanitized;
        updates.houseSides = sanitized.length;
      } else {
        delete updates.houseSidesList;
      }
    }
    /* ⚠ NO "needs re-quote" FLAG. Owner, 2026-08-18: "we shouldnt need a flag
       that says needs requote the customer should just appear in the requote
       section." The quote the portal opens IS the record of it — a second flag
       saying the same thing is a second thing to keep in step, and the one that
       goes stale is the one nobody is looking at. */
    /* ⭐ A SWAP IS A RE-QUOTE TOO (2026-09-10, [[OPT-06]]). Addie: "A swap will be a
       requote cause we need to remark it." This reverses [[OPT-04]] — "For left and
       right side of the house on quoting those should usually be the same" — and R-024
       applies. That reasoning was about the PRICE and is still true; she is answering a
       different question with the same words. A swap changes which roofline the crew
       hangs, so somebody has to be told, and this flag is what tells them.

       ⚠ FILLING IN A BLANK IS STILL NOT A CHANGE. A house with a count and no names on
       file is most of the book, and the first save from this tab is an answer arriving
       where there was none. Without that clause every customer opening the Sides tab
       once would be flagged Needs Changes for a change nobody made — and the office
       auto-fill in Edit Customer would do the same on every save.

       ⚠ ONE RULE, THREE COPIES: this, `houseSidesChanged` in admin.html and
       `portalSidesChanged` in index.html. Swept against each other in run-all.js Suite
       313, because they decide whether somebody is re-quoted. Change one and change the
       other two, in the same push.
       ⚠ BOTH LISTS MUST ALREADY BE CANONICAL — it compares them as joined strings, and
       both sides here have been through SIDE_NAMES. */
    const houseSidesChangedServer = function (beforeList, beforeCount, afterList, afterCount) {
      if (Number(beforeCount) !== Number(afterCount)) return true;
      const was = (beforeList || []).join(',');
      const now = (afterList || []).join(',');
      if (!was || !now) return false;
      return was !== now;
    };
    /* ⚠ THIS WAS A SECOND COPY OF THE SAME RULE and is now the shared one ([[OPT-23]],
       2026-09-18). It predates the extraction — it sat beside the inline SIDE_NAMES doing
       the identical job — and it is the drift the extraction exists to end: this function
       decides whether somebody is RE-QUOTED by comparing two lists as sequences, so a
       canonical order here that disagreed with the one the list was STORED in would make a
       real swap of Left for Right read as no change at all, silently.
       ⚠ A red-check is what surfaced it: two sabotage anchors matched twice, which is this
       file's own signal for "there is another copy of this". */
    const canonical = sanitizeSideNames;
    const before = asCount(oldData.houseSides);
    if (houseSidesChangedServer(canonical(oldData.houseSidesList), before,
      canonical(updates.houseSidesList !== undefined ? updates.houseSidesList : oldData.houseSidesList),
      updates.houseSides)) {
      updates.seasonStatus = 'needs_changes';
    }
  }

  if (section === 'cancel') {
    updates.seasonStatus = 'cancellation_requested';
    /* Without this, a customer who cancels through this dedicated Cancel tab
       never appears in the Warehouse Recycle queue (which keys strictly off
       needsLightRecycle) — their bin/customer number stays locked to an
       inactive account until someone separately notices the
       "Cancellation Requested" pill and flips RSVP to No by hand in Edit
       Customer. RSVP "no" already sets this; a full cancellation request is
       at least as strong a signal and had fallen through the same gap. */
    updates.needsLightRecycle = true;
  }

  /* A colour change means a new pattern to build. Flagging it here sends the
     customer straight to the Warehouse queue, the same way an admin-side change
     does. The queue is a live view of this flag, so changing colours twice just
     moves them between patterns — it can never queue the same house twice. */
  /* ⭐ WIRE AND TIMER REACH THE WAREHOUSE TOO (holes C and D). Deliberately
     ABOVE the lights block and written with |=, never =: it may only ever turn
     the queue flag ON. The lights block below has its own careful rule about
     when a build is owed — including that blank colours mean the build cannot
     be DONE yet, not that it is not owed — and this must not overwrite it. */
  {
    const rebuild = warehouseRebuildFields(oldData, updates);
    if (rebuild.length) updates.needsLightBuild = true;
    /* ⭐ AND A TIMER SWITCHED OFF IS ITS OWN JOB ([[WH-34]]). The line above already queues
       the rebuild; this is the half a rebuild cannot say, because by the time anybody reads
       the record `outletTimer` is No and the house looks like the ~900 that never had one.
       ⚠ AND IT IS TAKEN BACK IF THEY SWITCH IT ON AGAIN before the warehouse has been —
       nothing has been pulled while the flag is still up, the same shape as a pending
       recycle being cancelled. Only ever written when it CHANGES something, so an ordinary
       preferences save never touches the field. */
    if (whTimerCameOffServer(oldData, updates, rebuild)) updates.needsTimerRemoved = true;
    else if (rebuild.indexOf('outletTimer') !== -1 && oldData.needsTimerRemoved) updates.needsTimerRemoved = false;
  }
  if (section === 'lights' && updates.lightsDescription !== undefined) {
    const changed = updates.lightsDescription !== (oldData.lightsDescription || '');
    if (!updates.lightsDescription) {
      updates.needsLightBuild = false;      // colours cleared — nothing to build
    } else if (changed) {
      updates.needsLightBuild = true;       // genuinely different pattern
      /* ⭐ AND IT IS A COLOUR CHANGE, which is not the same fact. needsLightBuild is
         the WAREHOUSE queue and a brand-new customer sets it too, so the Color Changes
         sheet cannot read it - it swept up twelve ordinary new customers. This marks
         the people who HAD colours and picked different ones. Colours recorded for the
         first time are not a change. */
      if (oldData.lightsDescription) {
        updates.lightsChangedAt = admin.firestore.FieldValue.serverTimestamp();
        /* ⭐ WHO CHANGED IT (added 2026-08-24). Addie wants the warehouse queue to say
           WHY a bundle is being built, and two of her four answers — "Member Portal"
           and "Request" — are the same event with a different origin: the customer
           doing it themselves, or the office typing it in after a call, email or text.
           Nothing recorded which, so the two could not be told apart. This is the
           portal; admin.html stamps 'office' on its own save. */
        updates.lightsChangedVia = 'portal';
        /* ⭐ AND ONTO THE WAREHOUSE COLOUR-CHANGE LIST (added 2026-09-10). Dax:
           "also make sure anyone who gets a color change is directed there." Beside
           the stamp, inside the same `oldData.lightsDescription` guard, so a
           first-time colour still does not count as a change here either.
           ⚠ admin.html sets these three on its own save and functions/index.js sets
           them at BOTH portal writes. Three doors, one list: miss one and a customer
           who changed their colours is simply absent from the warehouse's list, which
           looks exactly like nobody having asked. */
        updates.needsColorChange = true;
        updates.colorChangeColors = updates.lightsDescription;
        updates.colorChangeRequestedAt = admin.firestore.FieldValue.serverTimestamp();
      }
    }
    // Unchanged? Leave the flag alone. Opening the Lights tab and pressing Save
    // must not re-queue a house Dad has already built.
  }
  /* ⚠ ONE CALL, AFTER BOTH BRANCHES ABOVE — the wire/timer re-queue and the colour
     change. The lights block can also set the flag FALSE (colours cleared), and this
     only ever stamps a true, so it is safe below both. */
  stampBuildQueuedServer(updates, !!oldData.needsLightBuild);
  /* Clearing your own colours in the portal queues a recycle — one of the six ways. */
  stampRecycleRequestedServer(updates, !!oldData.needsLightRecycle);
  /* ⚠ AFTER every branch that can set the status — the info save, the sides change and
     the cancel section all write it, so a stamp beside any one of them would miss the
     other two. That is the placement lesson the build stamp already cost: it shipped
     inside one branch and recorded nothing for every other way in. */
  stampSeasonStatusServer(updates, oldData.seasonStatus);

  // Keep the normalised sign-in fields in step with whatever just changed —
  // see contactIndexFields. Without this a customer who edits their own phone
  // or email through the portal drops back to the full-collection scan.
  /* ⚠ TAKEN BEFORE THE WRITE, LOGGED AFTER IT. The diff needs the record as it was, and
     `oldData` is exactly that — but a line saying what changed, written before a save
     that then fails, is the log claiming something happened that did not. So the
     sentence is built here and posted below, once the write has actually landed. */
  const portalChanges = describePortalChanges(oldData, updates);
  Object.assign(updates, contactIndexFields(updates));
  await db.collection('jobAddresses').doc(match.id).update(updates);
  /* ⚠ IT CANNOT BREAK THE SAVE — logPortalChange swallows its own failure, because a
     note about a change is worth less than the change, and this path also queues
     builds and charges a $30 fee. */
  await logPortalChange(match.id, portalChanges);

  /* A cancellation request means this customer is sitting out, same as an
     RSVP "no" or "back next year" — so it has to pull them off any route a
     crew has already been handed, or the crew still turns up. */
  if (section === 'cancel') {
    await removeCustomerFromUpcomingRoutes(match.id);
  }

  /* ⭐ THE LIGHTS TAB — one rule, and the $30 that now actually lands.
     Rewritten 2026-08-21. Read applyLightChange in js/money.js for the rule
     itself and the owner's words; this is only the plumbing around it.

     ⚠ THE FEE WAS NEVER BEING CHARGED AT ALL, and that is what this rewrite
     fixes first. Since 2026-08-19 this block ended with
     `updates.chargeNewMemberFee = true` — but `updates` is written to Firestore
     SIXTY-THREE LINES EARLIER, so the flag was set on an object nobody saved
     again. It is not in PORTAL_READ_FIELDS either, so it never even reached the
     browser. The only customer write left in this block set the lock and the
     reassign flags and no fee. So every colour change a member made in their
     own portal charged NOTHING, while the portal told them in red that "$30 was
     added to your balance". Everything is written inside the transaction now,
     which is the only place a decision and its write cannot drift apart.

     ⚠ THE WINDOW IS READ FROM THE CUSTOMER, not from the invoice's
     lastLightChangeFeeAt. A brand new customer's window has to exist before any
     invoice does. Existing records carry lightsLockedUntil already — the old
     code set it at the same moment it stamped lastLightChangeFeeAt — so nobody
     mid-window loses it in the changeover. lastLightChangeFeeAt is still
     stamped, because portalInvoice hands it to the portal as
     lightChangeFreeUntil, but it no longer decides anything. */
  let lightFeeInfo = null;
  if (section === 'lights' && updates.lightsDescription !== undefined) {
    const nowMs = Date.now();
    let decision = null;
    try {
      const custRef = db.collection('jobAddresses').doc(match.id);
      const invRef = oldKey ? db.collection('invoices').doc(oldKey) : null;
      /* Read-decide-write, all inside one transaction. Two near-simultaneous
         portalSave('lights', ...) calls (a client-side retry, or a double
         form-submit before the Save button's disabled state takes effect) could
         otherwise both read the same pre-charge changeFees and each add $30,
         double-charging one intended change. recordPaypalPayment guards the
         same class of race for payments.

         ⚠ A customer with no phone AND no email has no invoice document, so
         there is nothing to charge — but they must still be LOCKED off the
         routes while their pattern may move. That is why the invoice is
         optional here and the customer write is not. */
      await db.runTransaction(async (t) => {
        /* Reset per attempt. Firestore retries a contended transaction, and a
           decision carried over from an abandoned attempt would be charged
           against a balance that has since moved. */
        decision = null;
        const custSnap = await t.get(custRef);
        const invSnap = invRef ? await t.get(invRef) : null;
        const cust = (custSnap.exists ? custSnap.data() : null) || oldData;
        const inv = (invSnap && invSnap.exists) ? invSnap.data() : {};

        const d = applyLightChangeServer({
          /* ⚠ BOTH FIELDS ([[WH-28]]). The description alone reads as "no colours on file" for
             every ordinary house, and a first-time fill is deliberately free — so the fee was
             never charged for exactly the customers the sync had imported. */
          oldLights: houseLightsTextServer(oldData),
          newLights: updates.lightsDescription,
          lockedUntil: toMillis(cust.lightsLockedUntil),
          invoiceSent: !!cust.invoiceEmailSent,
          scheduled: !!oldData.scheduled,
          nowMs: nowMs
        });
        decision = d;

        const custWrite = {};
        if (d.lightsLockedUntil) {
          custWrite.lightsLockedUntil = admin.firestore.Timestamp.fromMillis(d.lightsLockedUntil);
        }
        if (d.setLightsChangedAt) {
          custWrite.lightsChangedAt = admin.firestore.FieldValue.serverTimestamp();
          /* Same stamp, the other portal write path — see the note above. Both have to
             set it or a change made through one door is unattributable. */
          custWrite.lightsChangedVia = 'portal';
          /* ⭐ The other half of the same rule — see path A above. Both portal
             writes set it or a change made through one door is invisible to the
             warehouse. */
          custWrite.needsColorChange = true;
          custWrite.colorChangeColors = updates.lightsDescription;
          custWrite.colorChangeRequestedAt = admin.firestore.FieldValue.serverTimestamp();
        }
        if (d.feeAmount > 0 && d.feeDestination === 'nextSeason') {
          /* ⭐ THE BILL HAS ALREADY GONE, SO THIS RIDES TO NEXT SEASON. Owner:
             "if invoice has already been sent out but they change there lights
             after invoice is sent out than the 30 dollars will be charged for
             next season."

             ⚠ IT HAS TO LIVE ON THE CUSTOMER, NOT THE INVOICE. Start New Season
             wipes changeFees, changeFeeNotes and lastLightChangeFeeAt on every
             invoice, so a charge parked there is deleted rather than carried.
             It touches only completed / invoiceEmailSent / scheduled /
             scheduledDate / assignedCrew on the customer, which is exactly why
             carryoverCredit already lives there and survives. This is that same
             mechanism pointing the other way, and runInvoiceBatch folds it into
             next season's invoice the night their lights go back up. */
          custWrite.carryoverCharge = (Number(cust.carryoverCharge) || 0) + d.feeAmount;
          custWrite.carryoverChargeNotes =
            (Array.isArray(cust.carryoverChargeNotes) ? cust.carryoverChargeNotes : [])
              .concat([{ amount: d.feeAmount, reason: d.feeReason,
                         date: new Date(nowMs).toISOString() }]);
        }
        if (Object.keys(custWrite).length) t.set(custRef, custWrite, { merge: true });

        if (invRef) {
          const invWrite = { lightsDescription: updates.lightsDescription };
          if (d.feeAmount > 0 && d.feeDestination === 'invoice') {
            /* Its own line on the invoice, which is what changeFees has always
               been for — and it is SEPARATE from the $30 new-member fee, which
               the nightly run folds into `install`. A new member who changes
               colours outside their window pays both. Owner: "new member fee and
               change light fees are seperate ... which would put them at 6[0]
               dollars." */
            invWrite.changeFees = (Number(inv.changeFees) || 0) + d.feeAmount;
            invWrite.changeFeeNotes =
              (Array.isArray(inv.changeFeeNotes) ? inv.changeFeeNotes : [])
                .concat([{ amount: d.feeAmount, reason: d.feeReason,
                           date: new Date(nowMs).toISOString() }]);
          }
          if (d.feeAmount > 0) {
            invWrite.lastLightChangeFeeAt = admin.firestore.Timestamp.fromMillis(nowMs);
            invWrite.updatedAt = admin.firestore.FieldValue.serverTimestamp();
          }
          t.set(invRef, invWrite, { merge: true });
        }
      });

      if (decision && decision.isChange) {
        lightFeeInfo = {
          feeCharged: decision.feeAmount > 0,
          amount: decision.feeAmount,
          /* The portal must not say "added to your balance" for a charge that
             is going onto next year's bill — see showLightsFeeNote. */
          chargedToNextSeason: decision.feeDestination === 'nextSeason',
          freeWindowEndsAt: decision.windowEndsAt
        };
      }

      /* They are already on a route, so the crew is holding a card that no
         longer matches the house. Outside the transaction on purpose: the money
         is already safely written, and a failed note must never roll it back. */
      if (decision && decision.raiseReassignNote) {
        try {
          await db.collection('jobAddresses').doc(match.id).update({
            lightsChangedAfterAssign: true,
            lightsChangedAfterAssignAt: admin.firestore.FieldValue.serverTimestamp()
          });
        } catch (e) { console.error('[HU] reassign flag failed:', e); }
        /* ⛔ THIS ONE WROTE A ROW WHILE THE BROWSER WAS ALREADY WRITING ITS OWN, and it
           is the duplicate [[MSG-31]] was reported over: index.html's colour-change path
           goes through `tellOffice`, so on a failed send there were two rows about one
           save, in different words. Through the shared rule both sides now fall back
           only when their own send did not go. */
        const reassignWords = (oldData.name || 'A customer') + ' changed their lights to "' +
          updates.lightsDescription + '" after being assigned to an install route. Remove ' +
          'them from that route and add them back once their 48-hour change window closes.';
        try {
          await tellOfficeServer({
            customer_name: oldData.name || '', customer_phone: oldData.phone || '',
            customer_email: oldData.email || '',
            topic: 'Lights Changed After Assignment', message: reassignWords
          }, {
            topic: 'Lights Changed After Assignment', folder: 'System',
            name: oldData.name || '', phone: oldData.phone || '', email: oldData.email || '',
            contactMethod: '', message: reassignWords,
            autoQueuedToWarehouse: false,
            needsReassign: true
          });
        } catch (e) {
          /* The helper is written not to throw — both of its own failure paths are
             caught inside it — so this can only fire if that ever stops being true.
             The money and the flag above are already written and must not roll back
             over a notice. */
          console.error('[HU] reassign flag message failed:', e);
        }
      }
    } catch (err) {
      console.error('[HU] invoice lights/fee sync failed:', err);
    }
  }

  // The Info tab also keeps the customer's invoice record in sync. This write
  // used to fail silently from the browser because invoices are staff-only.
  // Invoices are keyed by phone digits, or by lowercase email when the
  // customer has no phone. If this save changes the key (phone added/changed,
  // or an email-only customer changes their email) the invoice doc moves.
  if (section === 'info' && oldKey) {
    const invoiceUpdates = {
      name: updates.name !== undefined ? updates.name : oldData.name,
      phone: updates.phone !== undefined ? updates.phone : oldPhone,
      email: updates.email !== undefined ? updates.email : oldData.email
    };
    /* Both writes below can CREATE an invoice document, and they only carry
       name/phone/email. A document with no amounts on it is not harmless: the
       portal read the fields straight back and printed the customer's balance
       as the literal text "$NaN", because `undefined + undefined` is NaN. Any
       document this function brings into existence gets numeric zeros.
       Applied ONLY when the destination does not already exist — merging these
       over a real invoice would zero somebody's balance, which is far worse
       than the bug being fixed. */
    const BLANK_AMOUNTS = { install: 0, removal: 0, deposit: 0, credits: 0, changeFees: 0 };
    try {
      const newKey = invoiceKeyFor(Object.assign({}, oldData, updates));
      if (newKey && newKey !== oldKey) {
        const oldInvSnap = await db.collection('invoices').doc(oldKey).get();
        const carried = oldInvSnap.exists ? oldInvSnap.data() : {};
        const destRef = db.collection('invoices').doc(newKey);
        const destExists = (await destRef.get()).exists;
        await destRef.set(
          destExists
            ? Object.assign({}, carried, invoiceUpdates)
            : Object.assign({}, BLANK_AMOUNTS, carried, invoiceUpdates),
          { merge: true }
        );
        await db.collection('invoices').doc(oldKey).delete();
      } else if (oldKey) {
        const ref = db.collection('invoices').doc(oldKey);
        const exists = (await ref.get()).exists;
        await ref.set(
          exists ? invoiceUpdates : Object.assign({}, BLANK_AMOUNTS, invoiceUpdates),
          { merge: true }
        );
      }
    } catch (err) {
      console.error('[HU] invoice sync failed:', err);
    }
  }

  // Push the corrected details into any UPCOMING saved route this customer is on.
  // The browser-only resyncSavedRouteStops can't run here, so without this a
  // customer's portal gate-code or address fix never reaches a crew that's
  // already been scheduled. Past routes are left alone as history.
  if (section === 'info') {
    try {
      const fields = {};
      ['name', 'phone', 'address', 'gateCode'].forEach(function (f) {
        if (updates[f] !== undefined) fields[f] = updates[f];
      });
      if (Object.keys(fields).length) {
        const todayStr = todayStrInDenver();
        const routesSnap = await db.collection('scheduledRoutes').get();
        for (const rDoc of routesSnap.docs) {
          const rd = rDoc.data();
          if ((rd.date || '') < todayStr) continue;          // leave past routes as-is
          const stops = Array.isArray(rd.stops) ? rd.stops : [];
          let touched = false;
          const newStops = stops.map(function (s) {
            if (s && s.id === match.id) { touched = true; return Object.assign({}, s, fields); }
            return s;
          });
          if (touched) await rDoc.ref.update({ stops: newStops });
        }
      }
    } catch (err) {
      console.error('[HU] portal route resync failed:', err);
    }
  }

  /* ⭐ AND THE MEMBER IS TOLD WE HAVE GOT IT ([[EM-18]]). Last thing in the handler, after
     every write above has landed, so the email can never describe a change that did not
     save. ⚠ WRAPPED, BECAUSE A REFUSED EMAIL MUST NOT BECOME A FAILED SAVE — the record is
     already correct by this line and the office already has its Inbox note, so the worst a
     throw here could do is tell the member their change did not work when it did. */
  if (PORTAL_CHANGE_EMAIL_SECTIONS.indexOf(section) !== -1) {
    try {
      const changeLabels = portalChangeLabels(oldData, updates);
      const outcome = await sendPortalChangeEmail(match.id, Object.assign({}, oldData, updates), changeLabels);
      if (!outcome.sent && changeLabels.length) {
        console.log('[HU] no portal-change auto-reply sent: ' + outcome.why);
      }
    } catch (err) {
      console.error('[HU] portal-change auto-reply failed:', err);
    }
  }

  return {
    ok: true,
    addressChanged: addressChanged,
    lightFee: lightFeeInfo,
    record: sanitizeRecord(Object.assign({}, oldData, updates))
  };
});

/* --- portalRsvp -----------------------------------------------------------
 * Input: { token, response }  where response = 'yes' | 'no' | 'backnextyear'
 *
 * The recycle flag is decided here, on the server, so it can't drift:
 * ONLY a flat "no" marks lights for recycling. "backnextyear" never does.
 *
 * Saying no and needing lights pulled back into stock are two different
 * things: the first is a lasting fact, the second is a job that gets finished.
 * The warehouse clears needsLightRecycle as it takes a bundle apart and hands
 * the customer number back to the available pool, so a record still reading
 * "no" with the flag already false is the ONE signal that the recycle actually
 * happened. Someone rejoining at that point has no lights and no number, and
 * without the branch below they would look like an ordinary yes, get routed,
 * and the crew would arrive to nothing.
 */
/* ⭐ WHAT CHANGES WHEN SOMEBODY SAYS YES TO THIS SEASON, wherever the yes came from
   (2026-08-22). Three routes now produce one: the RSVP link, the office dropdown, and
   approving a quote. A yes that only sets the status is not a yes — it leaves the
   warehouse still queued to take their bundle apart and the planner with no reason to
   give them a day.

   ⚠ CANCELLING THE RECYCLE IS THE HALF THAT IS EASY TO FORGET, and this file's own
   history says so: the note against the old quote-approval guard warned that flipping
   somebody to yes "leaves needsLightRecycle set behind them — the record then says two
   opposite things at once." That is why it is here rather than at each call site.

   ⚠ AND A REBUILD ONLY WHEN THE RECYCLE ACTUALLY HAPPENED. `needsLightRecycle` still
   standing means the warehouse has not been near their bin — the set is where they
   left it, and queueing a build makes a SECOND one for a house that already has one.
   Cleared means it is gone, and putting them on a route without rebuilding sends a
   crew to an empty bin. Owner, 2026-08-22: "we won't recycle till end of year so
   shouldn't be taken apart."

   ⭐ AND IT CLEARS maybeNextYear (changed 2026-08-22). Owner: "we shouldn't have to
   clear a badge to get someone updated. That badge should update once they approve it."

   ⚠ THIS REVERSES THE LINE THAT WAS HERE, which said the badge was the office's alone
   and clearing it from a customer's click overruled an office decision silently. The
   argument was not wrong — it was answering the wrong question. The badge does not
   record an opinion the office holds ABOUT them; it records what they said, and the
   office set it because that is what they had been told at the time. A newer answer
   from the customer themselves supersedes an older one taken on their behalf, and
   leaving it standing meant a customer who had actively re-committed sat out of the
   season until somebody noticed and clicked something.

   ⚠ maybeNextYearAt GOES WITH IT. It is the date the badge was raised; left behind, a
   customer reads as not-sitting-out with a date stamped for when they were. Same rule
   as the office's own un-toggle, which clears it in the same write. */
/* ⭐ DID THEIR OLD SET ACTUALLY COME BACK (added 2026-09-03).
 * Addie: "it should only be sent to warehouse if there is any sort of change from last
 * year. If nothing changes than nothing is affected."
 *
 * ⚠ THE RULE INFERRED A RECYCLE FROM THE ABSENCE OF A FLAG. The comment above this
 * function said a record still reading no with needsLightRecycle already false "is the
 * ONE signal that the recycle actually happened" — and it is not. The flag is equally
 * clear when nobody ever queued one, which is the ordinary case for somebody marked no
 * by hand or by an import; confirming them then built a second bundle for a house whose
 * first is still on the shelf.
 *
 * ⭐ `lightsRecycledAt` IS THE POSITIVE SIGNAL and did not exist when this was written.
 * Every path that COMPLETES a recycle stamps it; a plain no removes the record entirely,
 * so nobody rejoins down that road.
 *
 * ⚠ ONE RULE, TWO FILES. `rejoinNeedsBuild` in admin.html is the twin, and
 * rejoin-build.test.js runs both over the same states and fails the build the moment
 * they disagree. Whether somebody said yes is the CALLER's question — this answers only
 * whether their glass is gone. The strict direction and its cost are argued in full
 * beside the browser copy; do not soften one without the other. */
function rejoinNeedsBuildServer(oldData) {
  const d = oldData || {};
  if (String(d.rsvpStatus || '').trim().toLowerCase() !== 'no') return false;
  /* Still queued: the warehouse has not been near their bin. */
  if (d.needsLightRecycle) return false;
  return !!d.lightsRecycledAt;
}
function seasonYesUpdates(oldData, ts) {
  const d = oldData || {};
  const was = String(d.rsvpStatus || '').trim().toLowerCase();
  const wasOut = was === 'no' || was === 'backnextyear' || d.maybeNextYear === true;
  const updates = {
    rsvpStatus: 'yes',
    rsvpRespondedAt: ts(),
    /* A yes CANCELS the collection their no created — see hole G in portalRsvp for why
       back next year must not, and why this is spelled out per answer. */
    needsLightRecycle: false,
    /* An RSVP answer is them telling us what they want, so the "ask them" flag closes. */
    askSameAsLastYear: false,
    /* ⚠ UNCONDITIONALLY, and that reverses a narrower version of this written an hour
       earlier which only wrote it when a badge was already set. A parallel session
       proved the narrow one wrong from the other end: the RSVP reset sweep leaves
       maybeNextYear standing while moving everyone to 'unanswered', so the flag and
       the status drift apart and "is there a badge to clear" stops being answerable
       from this record alone. Two fields describing one fact are written together,
       everywhere, on every answer. */
    maybeNextYear: false,
    maybeNextYearAt: null
  };
  if (rejoinNeedsBuildServer(d)) updates.needsLightBuild = true;
  stampBuildQueuedServer(updates, !!d.needsLightBuild);
  if (wasOut) {
    /* Two fields, two jobs. The first is an instruction the planner consumes — put
       this person on the next day going — and the second is the record the office
       reads, which has to outlive it or the badge disappears the moment it does any
       good. See cameBackThisSeason in admin.html. */
    updates.needsDayAssignedAt = ts();
    updates.cameBackThisSeasonAt = ts();
  }
  return updates;
}
/* ⭐ THE TWO DECLINE TOPICS AND THE REASONS SOMEBODY MAY GIVE ([[RS-59]]/[[RS-60]]).
 * ⚠ THE TOPICS ARE THE FOLDER NAMES the Inbox files on, and the REASONS become folder
 * names too — so all three are spelled identically in admin.html and run-all.js Suite
 * 323 compares them character for character. One character apart and a note lands in a
 * section that shows nothing, silently.
 * ⭐ THE WORDING IS HERS, NOT A PLACEHOLDER. Addie named them: "Should be Moved,
 * Finances, etc." and "There should also be an option for other". Every one is read by
 * a customer AND names a folder, so changing a word here means changing it in
 * admin.html and index.html in the SAME push. */
const RSVP_NO_TOPIC = 'RSVP \u2014 Not This Year';
const RSVP_BNY_TOPIC = 'RSVP \u2014 Back Next Year';
const RSVP_DECLINE_REASONS = [
  'Moved',
  'Finances',
  'Doing it ourselves',
  'Another company',
  'Not decorating',
  'Other'
];

exports.portalRsvp = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const token = body.token ? String(body.token).trim() : '';
  const response = String(body.response || '').toLowerCase();

  if (!token) throw new HttpsError('invalid-argument', 'Missing portal token.');
  if (['yes', 'no', 'backnextyear'].indexOf(response) === -1) {
    throw new HttpsError('invalid-argument', 'Unknown RSVP response.');
  }

  const match = await findByToken(token);
  if (!match) throw new HttpsError('not-found', 'Account not found.');

  /* ⭐ AND WHY, IF THEY WANT TO SAY ([[RS-60]], 2026-09-11). Addie: "okay i need it to
     be optional choice", after being told a decline had no reason picker at all.

     ⛔ THE ANSWER IS RECORDED FIRST AND THE REASON ASKED AFTERWARDS, which is the whole
     shape of this and the reason it is a SECOND call rather than one. A customer who
     closes the tab on the reason screen has still declined, and their no is already
     written — asking first would trade a recorded answer for an optional one, on the
     send that decides who gets a crew.
     ⚠ SO THIS BRANCH SITS BEFORE EVERYTHING ELSE AND RETURNS. The transition work — the
     routes pull, the referral clawback, the recycle flag, the note — has already run on
     the first call and every part of it is guarded on the status actually changing, so
     falling through would be a second no-op pass at best.
     ⚠ AND IT NEVER CHANGES THE ANSWER. `response` is still required and validated above
     so the shape of the call is unchanged, but nothing here writes `rsvpStatus`: a
     follow-up that could re-answer would let a stale retry overwrite a newer decision.
     ⚠ THE NOTE IS FOUND BY `custId`, NEVER BY AN ID FROM THE CALLER. This is a public
     callable, so a message id supplied by the browser is a message id anybody can
     supply — and moving an arbitrary message into a folder is not something a customer
     should be able to do. The token proves who they are; the topic keeps it to one of
     the two decline notes. */
  if (Object.prototype.hasOwnProperty.call(body, 'declineReason')) {
    const reason = String(body.declineReason || '').trim().slice(0, 60);
    /* ⚠ FROM THE LIST, OR NOTHING AT ALL. A free-text reason would become a folder
       name, and a folder named by whatever a stranger typed is both a mess and a way
       to write arbitrary strings into the office's sidebar. */
    if (RSVP_DECLINE_REASONS.indexOf(reason) === -1) {
      throw new HttpsError('invalid-argument', 'Unknown reason.');
    }
    /* ⭐ AND `Other` CARRIES THEIR OWN WORDS ([[RS-60]]). Addie: "There should also be
       an option for other and if they put other than a note section will show up that
       they can put in there reason."
       ⛔ THE NOTE IS NEVER A FOLDER NAME. The reason picked names the folder and is held
       to the list above; this is free text and is stored as words beside it. Letting it
       name a folder would let anybody who can reach a public callable write whatever
       they liked into the office's own sidebar. */
    const note = String(body.declineNote || '').trim().slice(0, 500);
    const reasonUpdates = {
      rsvpDeclineReason: reason,
      rsvpDeclineReasonAt: admin.firestore.FieldValue.serverTimestamp()
    };
    /* ⚠ ONLY WRITTEN WHEN THERE IS ONE. A blank stored where an answer goes reads as an
       answer — the same rule `requoteKind` already follows. */
    if (note) reasonUpdates.rsvpDeclineNote = note;
    await db.collection('jobAddresses').doc(match.id).update(reasonUpdates);
    /* ⭐ AND THE NOTE MOVES INTO THE FOLDER OF THAT REASON — Addie's own words from the
       day before, "it will go in the folder with the response they choose". The Inbox
       files on `folder`, so this string IS the folder.
       ⚠ BEST EFFORT. The reason is already on the customer by this line, which is the
       part the office can filter and report on; a failed move must not fail the call
       and lose it. */
    let filed = 0;
    try {
      const notes = await db.collection('messages')
        .where('custId', '==', match.id)
        .where('topic', 'in', [RSVP_NO_TOPIC, RSVP_BNY_TOPIC])
        .get();
      for (const n of notes.docs) {
        const patch = { folder: reason, rsvpDeclineReason: reason };
        /* ⚠ APPENDED TO THE NOTE'S OWN WORDS rather than replacing them: the sentence
           already there says what happens next to this customer, which is what the
           office acts on. */
        if (note) patch.message = String(n.data().message || '') + '\n\nThey said why: ' + note;
        await n.ref.update(patch);
        filed++;
      }
    } catch (e) { console.error('[HU] could not file the decline note under its reason:', e); }
    /* ⭐ AND WHEN THERE IS NOTHING TO FILE, THE REASON IS EMAILED ON ITS OWN ([[MSG-31]]).
       ⛔ THIS IS THE HALF THAT WOULD HAVE GONE MISSING IN SILENCE. [[RS-60]] carries the
       reason by PATCHING the decline row, and under [[MSG-31]] that row only exists on
       the day the Gmail refused the send — so on an ordinary day the loop above finds
       nothing, does nothing, and the one thing she asked to be told ("why") never
       reaches her. The loop cannot notice: an empty result set is a successful query.
       ⚠ IT IS A SECOND EMAIL AND NOT A SECOND INBOX ROW, which is the point. The reason
       arrives in a SECOND call a moment after the answer, so it cannot ride in the first
       email — there is nothing to wait for and nothing to hold back. Two emails in the
       Gmail carrying different facts is not the duplication she reported; two rows in
       the Inbox saying the same thing was.
       ⚠ AND ONLY WHEN NOTHING WAS FILED. With a row present the patch above already
       carries the reason and the words, so mailing as well would be the double-up.
       ⚠ THE REASON IS ALREADY ON THE CUSTOMER by this line (`rsvpDeclineReason`), which
       is what the audience filters and the reports read. This is the telling, not the
       recording, so it is best effort and never fails the call. */
    /* ⚠ AND ONLY FOR AN ANSWER THAT IS ACTUALLY A DECLINE. `response` is validated to
       one of three words and a reason is meaningless against a yes; without this a call
       carrying `response: 'yes'` plus a reason would mail the office about a customer
       who said yes. The patch loop above could never do that — its query is scoped to
       the two decline topics — so the guard has to be restated here. */
    if (!filed && (response === 'no' || response === 'backnextyear')) {
      const d = match.data || {};
      const topic = response === 'no' ? RSVP_NO_TOPIC : RSVP_BNY_TOPIC;
      try {
        await tellOfficeServer({
          customer_name: d.name || '', customer_phone: d.phone || '',
          customer_email: d.email || '',
          topic: topic,
          message: (d.name || 'A customer') + ' said why they answered: ' + reason +
                   (note ? '.\n\nIn their words: ' + note : '.')
        }, {
          topic: topic,
          /* ⚠ THE FOLDER IS THE REASON, exactly as the patch above would have set it.
             This row only exists when the Gmail is down, and that is precisely the day
             [[RS-59]]'s sections are the only place a decline can be read. */
          folder: reason,
          custId: match.id,
          rsvpDeclineReason: reason,
          name: d.name || '', phone: d.phone || '', email: d.email || '',
          contactMethod: '',
          message: (d.name || 'A customer') + ' said why they answered: ' + reason +
                   (note ? '.\n\nIn their words: ' + note : '.'),
          autoQueuedToWarehouse: false,
          needsReassign: false
        });
      } catch (e) { console.error('[HU] could not pass on the decline reason:', e); }
    }
    return { ok: true, reasonSaved: true };
  }

  const oldData = match.data || {};
  /* ⚠ THROUGH THE SHARED RULE (2026-09-03). A clear flag is not proof the bundle was
     pulled apart — it is equally clear when no recycle was ever queued. See
     rejoinNeedsBuildServer, which asks the status itself, so the `wasNo` that used to
     sit here went with the inference it existed for. */
  const rejoinedAfterRecycle = response === 'yes' && rejoinNeedsBuildServer(oldData);

  /* ⭐ ONE ANSWER FOR A YES, THREE DOORS (2026-08-22). See seasonYesUpdates: the RSVP
     link, the office dropdown and approving a quote all mean the same thing. A no or a
     back next year is still answered here, because those two are only ever said
     through this door — and they are NOT symmetrical with a yes, which is why the
     branch below is spelled out answer by answer rather than shared. */
  const updates = (response === 'yes')
    ? seasonYesUpdates(oldData, () => admin.firestore.FieldValue.serverTimestamp())
    : {
        rsvpStatus: response,
        /* ⚠ THE QUESTION HAS A WAY OUT. askSameAsLastYear is set when somebody
           declines a re-quote and means "ask them what they want"; an RSVP answer IS
           them telling us, so it closes. Without this they stay on the list for ever
           and the office mails them again after they have already replied. */
        askSameAsLastYear: false,
        rsvpRespondedAt: admin.firestore.FieldValue.serverTimestamp()
      };
  if (response !== 'yes') {
    /* ⭐ maybeNextYear MUST NOT OUTLIVE THE ANSWER THAT SET IT. Owner, tracing it
       herself: "so if they click back next year then no than that person will be put
       in recycle and in 2027?" Yes, and worse — the flag was sticky. Exactly one thing
       in the codebase ever cleared it (the office badge toggle) while rsvpStatus moved
       freely. Two fields describing one fact, so they are written together. */
    if (response === 'backnextyear') {
      updates.maybeNextYear = true;
      updates.maybeNextYearAt = admin.firestore.FieldValue.serverTimestamp();
    } else {
      updates.maybeNextYear = false;
      updates.maybeNextYearAt = null;
    }
    /* ⛔ NEITHER ANSWER QUEUES A RECYCLE ANY MORE (Dax, 2026-09-03: "in all the rsvp
       templates no matter which one when they click no they move to maybe next year and
       only go to archive if they actually go through the process of canceling their
       lights in member portal, which it already takes them to when they click the
       button").

       ⚠ WHAT THE LINE HERE USED TO DO, because it is the whole reason it is gone:
       `if (response === 'no') updates.needsLightRecycle = true` put the house in the
       Warehouse Recycle queue the instant somebody tapped No in an email. That is the
       step that takes their bundle apart and hands their customer number back to the
       pool — a destructive, physical act, set off by one tap with no confirmation in
       front of it. A misread email or a wrong thumb cost a rebuild.

       ⭐ NOTHING DESTRUCTIVE HAPPENS INSTEAD, and nothing else had to be added: the
       answer is still recorded, they are still taken off upcoming routes below, and
       seasonBadgeKey already reads a bare `no` as **Maybe Next Year**. That is the
       state Dax described, and it was already what the office saw.

       ⭐ THE RECYCLE STILL HAPPENS, from the one place that means it: portalSave's
       `cancel` section, which is exactly where the No button lands them (RS-33).
       Somebody who genuinely wants out goes through that screen and presses Cancel My
       Lights, and that sets needsLightRecycle. A deliberate act on a page that says
       what it does, rather than a side effect of answering a question.

       ⚠ THE OLD REASONING IS KEPT BECAUSE HALF OF IT STILL BINDS. This used to be
       `needsLightRecycle: response === 'no'`, which reads as harmless and quietly wrote
       FALSE for backnextyear — wiping a collection that was already owed, so the bin
       stayed on the shelf and nobody was ever told to fetch it. Whatever is written
       here in future must still never write false for an answer that did not ask for
       one. Today nothing is written at all, which is the safest version of that rule.
       A yes CANCELS a recycle, and that lives in seasonYesUpdates with the rest of what
       a yes means. */
  }
  if (rejoinedAfterRecycle) updates.needsLightBuild = true;
  /* ⚠ `oldData` HERE, NOT `d` — this is portalRsvp, not seasonYesUpdates, and the two
     name the same record differently. Written as `d` it parses perfectly and throws a
     ReferenceError on the first customer who answers their RSVP. */
  stampBuildQueuedServer(updates, !!oldData.needsLightBuild);
  stampRecycleRequestedServer(updates, !!oldData.needsLightRecycle);

  // Keep the normalised sign-in fields in step with whatever just changed —
  // see contactIndexFields. Without this a customer who edits their own phone
  // or email through the portal drops back to the full-collection scan.
  Object.assign(updates, contactIndexFields(updates));
  await db.collection('jobAddresses').doc(match.id).update(updates);

  /* ⭐ AND A NO TAKES BACK THE REFERRAL THAT BROUGHT THEM IN (2026-09-03). See
     clawBackReferralServer, which holds both of Addie's rules about when it may not.
     ⚠ 'no' ONLY, NEVER 'backnextyear': coming back next season is not a cancellation,
     and the referral stands. ⚠ AND ON THE TRANSITION, the same shape the recycle flag
     above uses — re-answering no would otherwise raise the Inbox note again every time,
     even though the entry is already revoked and cannot be taken twice.
     ⚠ IT IS PASSED THE RECORD AS IT NOW IS: `completed` decides whether the credit was
     earned, and oldData on its own is one write out of date by this line. */
  if (response === 'no' && String(oldData.rsvpStatus || '') !== 'no') {
    await clawBackReferralServer(match.id, Object.assign({}, oldData, updates));
    /* ⭐ AND A COPY OF THEM IS KEPT ([[ARCH-01]], 2026-09-23) — see
       archiveCustomerSnapshotServer for why it keeps them rather than removing them,
       and why it writes no `recycled` field.
       ⚠ ON THE TRANSITION ONLY, sharing the exact condition the clawback above uses:
       re-opening the link would otherwise overwrite the snapshot with a later one every
       time, and the whole value of a snapshot is that it is what they looked like when
       they answered.
       ⚠ AND ONLY FOR A FLAT NO, never Back Next Year. That customer has not cancelled —
       they are still on the books for the season after — so filing a copy of them under
       "said no" would put a decision in the Archive that nobody made.
       ⚠ IT IS PASSED THE RECORD AS IT NOW IS, like the clawback: oldData on its own is
       one write out of date by this line. */
    await archiveCustomerSnapshotServer(match.id, Object.assign({}, oldData, updates),
      { reason: 'said no to this season', stillACustomer: true });
  }

  /* No customer number is assigned here on purpose. Taking one from the pool
     programmatically could collide with one the office has just written on a
     bin by hand, so the office decides — this note is how they find out. */
  if (rejoinedAfterRecycle) {
    const rejoinWords = (oldData.name || 'A customer') + ' said no earlier this season, so their ' +
      'lights were recycled and their customer number went back to the available pool. They have ' +
      'now said yes again. Their lights need building again — they are in the Warehouse build ' +
      'queue — and they need a customer number assigned before they go on a route.';
    try {
      await tellOfficeServer({
        customer_name: oldData.name || '', customer_phone: oldData.phone || '',
        customer_email: oldData.email || '',
        topic: 'Rejoined After Recycling', message: rejoinWords
      }, {
        topic: 'Rejoined After Recycling', folder: 'System',
        name: oldData.name || '', phone: oldData.phone || '', email: oldData.email || '',
        contactMethod: '', message: rejoinWords,
        autoQueuedToWarehouse: false,
        needsReassign: false
      });
    } catch (e) { console.error('[HU] rejoin-after-recycle message failed:', e); }
  }

  /* A "no" or "back next year" answered through the portal means this
     customer is sitting the season out, exactly like the office's own Maybe
     Next Year toggle (setCustomerSeason in admin.html) - so it has to pull
     them off any route a crew has already been handed the same way that
     toggle does. Without this, someone who declines by email after their
     route is built still gets a crew show up to install lights they said no
     to. This used to only happen for the admin-triggered "maybe next year"
     path (pullCustomerFromSeason); a self-service "no"/"back next year"
     through the RSVP link fell through the gap entirely. */
  let removedFrom = 0;
  if (response === 'no' || response === 'backnextyear') {
    removedFrom = await removeCustomerFromUpcomingRoutes(match.id);
  }

  /* ⭐ AND SOMEBODY IS TOLD ([[RS-59]], 2026-09-11). Addie: "can we have no emails be there
     own section and it will go in the folder with the response they choose", then "I mean No
     RSVPs."
     ⛔ NOTHING WAS WRITTEN TO THE INBOX AT ALL when somebody declined. The record changed,
     they came off every upcoming route, their lights were queued for recycling and their
     referral was taken back — and the one list the office reads every morning said nothing.
     A customer saying no is the single most consequential answer in the season and it was the
     quietest thing that could happen.
     ⚠ THE TOPIC IS THE ANSWER THEY CHOSE, because the Inbox files it into the folder of that
     name — her "it will go in the folder with the response they choose". Not This Year and
     Back Next Year are different decisions with different consequences (a recycle and a
     number back in the pool, against staying on the books for the season after), so one
     folder for both would hide the difference on the screen where it is acted on.
     ⚠ ON THE TRANSITION ONLY, the same shape as the recycle flag and the referral clawback
     above: re-answering the same way must not raise the note again every time somebody
     re-opens their link, which is how a folder fills with duplicates of one decision.
     ⚠ AND IT IS BEST EFFORT, guarded on its own. A failed note must never undo an answer
     that has already been recorded — their RSVP is the thing that matters and it is already
     written by this line. */
  if ((response === 'no' || response === 'backnextyear') &&
      String(oldData.rsvpStatus || '') !== response) {
    const declineTopic = response === 'no' ? RSVP_NO_TOPIC : RSVP_BNY_TOPIC;
    const declineWords = (oldData.name || 'A customer') +
      (response === 'no'
        ? ' answered NO to this season\'s RSVP. They are off every upcoming route' +
          (removedFrom ? ' (' + removedFrom + ' removed)' : '') +
          ', their lights are queued to be recycled, and their customer number goes back ' +
          'to the pool once the warehouse has them.'
        : ' answered BACK NEXT YEAR. They are off every upcoming route' +
          (removedFrom ? ' (' + removedFrom + ' removed)' : '') +
          ' and nothing is being built for them this season, but they are still on the ' +
          'books — they have not cancelled.' +
          /* [[RS-86]] (2026-12-17). Owner: "Anyone that marks back next year after there lights
             have been installed means we will Mark them yes for 2027." The office page derives
             it from the dates (yesNextSeasonYearOf in admin.html); this only says so in the note. */
          (oldData.completed === true
            ? ' Their lights were already installed this season, so they count as a YES for next ' +
              'season: they are marked Yes, not asked again, when the next RSVP round is started.'
            : ''));
    try {
      await tellOfficeServer({
        customer_name: oldData.name || '', customer_phone: oldData.phone || '',
        customer_email: oldData.email || '',
        topic: declineTopic, message: declineWords
      }, {
        topic: declineTopic,
        folder: 'System',
        /* ⭐ WHOSE NOTE THIS IS ([[RS-60]]). The reason arrives in a SECOND call a moment
           later and has to find this row to file it under the reason chosen — by the
           customer the token proves, never by an id the browser supplies.
           ⚠ IT IS ON THE FALLBACK ROW AND NOT ONLY ON THE EMAIL, because the row is the
           only one of the two that can be moved into a folder afterwards. Under
           [[MSG-31]] that row exists only when the Gmail refused the send, so the
           reason's own follow-up carries the words when there is nothing to file. */
        custId: match.id,
        name: oldData.name || '', phone: oldData.phone || '', email: oldData.email || '',
        contactMethod: '', message: declineWords,
        autoQueuedToWarehouse: false,
        needsReassign: false
      });
    } catch (e) { console.error('[HU] RSVP decline note failed:', e); }
  }

  /* ⚠ THE GATE CODE RIDES BACK ON THE RSVP ANSWER, and only here. It is in
     PORTAL_READ_FIELDS already, but this screen is reached with no sign-in —
     so it is returned as the value for THIS token, which the write above has
     just proved belongs to this one record. Nothing else about the customer
     comes back. It is what lets the next step say "we have 4417 on file, is
     that still right?" instead of asking a customer who already told us. */
  /* ⭐ A YES IS NOT A PAYMENT, AND THE PAGE HAS TO BE ABLE TO SAY SO (2026-09-01).
     RS-24 holds a customer who owes for last season out of the season even when they
     answer Yes — but the RSVP confirmation told them "We'll get you scheduled!", which
     is a promise this app will not keep for exactly the people it is not keeping it
     for. They would have found out in December, looking at a dark house.

     ⚠ THIS IS NOT MON-34's AUTOMATIC CHASE, and the line matters. Nothing is SENT:
     no email, no text, no note. It is one honest sentence on a screen the customer is
     already looking at, in answer to a button they just pressed — and MON-34's own
     reasoning already rests on them being able to "see and pay it in their portal".

     ⚠ THE BILL THE HOUSE IS ON, NEVER THE HOUSE'S OWN KEY, which is RS-24's rule
     verbatim: if Dana pays for Kyle and Dana did not pay, Kyle's lights were not paid
     for either. Reading Kyle's own key finds no invoice and tells him he is clear.

     ⚠ AND IT FAILS TOWARDS SILENCE, which is the opposite direction to the season
     hold and is deliberate. An unreadable invoice there keeps somebody IN the season;
     here it must not tell a customer they owe money we cannot prove they owe. Being
     wrongly accused of a debt is worse than not being warned about a real one, and the
     office still has Schedule › Owes from last year either way. */
  const owed = response === 'yes' ? await arrearsForCustomer(oldData) : { outstanding: 0, season: '' };

  /* ⭐ AND WHETHER THEY HAVE ALREADY SAID WHY ([[RS-60]]). The portal opened from an RSVP
     email link renders from the INVOICE record, which carries no RSVP fields at all — so
     without this the reason picker is offered again on every visit to somebody who has
     already used it, which reads as their answer not having saved. The server is the only
     thing on this path that knows. */
  /* ⭐ AND THEIR REFERRAL LINK, FOR BACK NEXT YEAR ONLY (2026-09-21, [[REF-43]]).
     The text-message RSVP ([[RS-63]]) carries no referral offer — it cannot, because the
     whole message is held to one 160-character segment and a second link takes it to
     ~200. So the offer has to live on the page instead, and this is the token it needs.

     ⛔ BACK NEXT YEAR IS THE ONLY ANSWER WHOSE SCREEN IS THE END OF THE JOURNEY, which
     is the whole reason this is conditional rather than always. A yes and a no are both
     handed straight to the portal (openPortalAfterYes / loadPortalByToken), which loads
     the customer through portalLookup and draws the Refer a Friend tab from the token IT
     mints — so returning one here for those two is a field nobody reads. Back Next Year
     stays on #backNextYearConfirm and never loads the portal at all, so before this that
     customer had no route to their own link from a texted RSVP.

     ⭐ AND [[REF-23]] IS WHY THE OFFER BELONGS THERE AT ALL rather than being tactless:
     Addie settled that somebody who shares while sitting the season out still earns the
     $25, against NEXT season's bill. They are earning something real, and until now the
     one answer that earns it next season was the one answer that could not see the link.

     ⚠ THE TOKEN, NEVER THE ADDRESS. index.html builds it with portalReferralLink, the
     same builder the Refer a Friend tab uses; a URL assembled here would be a THIRD
     spelling of an address whose own comment says two that differ by a slash are one
     referral that credits nobody.
     ⚠ AND THE SEASON RULE IS ensureReferralToken's, not re-decided here — it hands back
     whatever is on the record and mints only when there is none, exactly as portalLookup
     already does. [[REF-25]] and [[REF-42]] govern what an old link is worth.

     ⛔ AND IT IS WRAPPED, BECAUSE IT RUNS AFTER THE ANSWER IS ALREADY WRITTEN. run-all's
     own census caught this: a throw here rejects the whole callable, so the customer is
     told their RSVP failed for an answer we have saved, and the Errors folder is told it
     was lost — over a share link. `ensureReferralToken` already catches its own write,
     which is not the same as the call being safe, and naming it in AFTER_THE_WRITE is
     not the guard either. Failing to '' degrades to exactly the right thing: the offer
     is not drawn (showBackReferral returns on a blank token) and the answer still lands. */
  let referralToken = '';
  if (response === 'backnextyear') {
    try {
      referralToken = await ensureReferralToken(match.id, match.data);
    } catch (err) {
      console.error('[HU] could not mint a referral token for the Back Next Year card', err);
      referralToken = '';
    }
  }

  return { ok: true, rsvpStatus: response,
           rejoinedAfterRecycle: rejoinedAfterRecycle,
           removedFromRoutes: removedFrom,
           arrearsOutstanding: owed.outstanding,
           arrearsSeason: owed.season,
           declineReason: String(oldData.rsvpDeclineReason || ''),
           referralToken: String(referralToken || ''),
           gateCode: String(oldData.gateCode || '') };
});

/* ⭐ ONE FIELD, WRITTEN FROM THE RSVP CONFIRMATION (added 2026-08-31).
 * Addie: "Lets do gate code before changes." The RSVP is the one email every
 * customer opens and acts on, so it is the cheapest chance each season to
 * catch a wrong gate code before a crew is standing at a locked gate.
 *
 * ⚠ WHY THIS IS NOT portalSave. `gateCode` is already in PORTAL_WRITE_FIELDS
 * under the `info` section, so reusing it looks like the obvious move. The
 * reason it was wrong is now HISTORY and is kept because it is what this
 * function is for: that section used to end with
 *     updates.seasonStatus = addressChanged ? 'address_changed' : 'needs_changes';
 * which is the RE-QUOTE state, resolved by answering a quote. No quote exists
 * here, so every customer who typed a gate code during their RSVP would have
 * been parked in Needs Changes for ever, waiting on a question nobody asked.
 *
 * ⭐ THAT LINE IS GONE (2026-09-10) — an info save no longer writes seasonStatus
 * at all, for exactly the reason this function was carved out, applied to the
 * whole tab. So the trap is closed on both sides now. This callable is STILL
 * the right shape and must not be folded back in: it is reached from the RSVP
 * confirmation with no sign-in, it writes exactly one field so the whitelist
 * IS the update call (gate-code.test.js holds that), and a gate code is a
 * different moment from somebody editing their contact details. Folding it
 * into portalSave would widen an unauthenticated write for no gain.
 *
 * ⚠ SAME TRUST MODEL AS portalRsvp: a valid portalToken IS the credential,
 * there is no separate login, and the token is looked up the same way. It
 * writes exactly one field and returns nothing about the customer.
 *
 * ⚠ AND IT IS DELIBERATELY NOT FOLDED INTO portalRsvp. They are two questions
 * asked at two different moments — the answer is saved the instant it is
 * given, and somebody who says "no gate code" never calls this at all, so a
 * combined write would have to invent a value for them.
 */
exports.portalSetGateCode = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const token = body.token ? String(body.token).trim() : '';
  /* 60 characters, the same ceiling the office form uses (see the details
     writer above), so the two cannot disagree about what fits. */
  const gateCode = String(body.gateCode || '').trim().slice(0, 60);

  if (!token) throw new HttpsError('invalid-argument', 'Missing portal token.');

  const match = await findByToken(token);
  /* Throws, like every other portal callable, so index.html's shared
     portalCallFailedText tells them the link may be out of date rather than
     that something went wrong. */
  if (!match) throw new HttpsError('not-found', 'Account not found.');

  await db.collection('jobAddresses').doc(match.id).update({
    gateCode: gateCode,
    gateCodeUpdatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return { ok: true, gateCode: gateCode };
});

/* --- portalVenmoOpened ----------------------------------------------------
 * Input: { token }
 *
 * ⭐ SOMEBODY OPENED VENMO TO PAY, AND THAT IS ALL THIS RECORDS (2026-09-29).
 * Addie, asked how a Venmo payment should reach the app: *"We can't even login to
 * venmo we just see it if it comes to email so I think it will be easiest if this
 * was manual"*, and on recording the press: *"We can do this one so people are
 * marked as venmo and we can just check on venmo."*
 *
 * ⛔ IT IS AN INTENTION, NEVER A PAYMENT, and every line of this is that sentence.
 * Venmo is a deep link — `venmo.com/HighLightingUtah?txn=pay&amount=…` — with no
 * webhook, no callback and no receipt coming back to us. So nothing here may touch
 * the invoice: no `deposit`, no `status`, no `lastPaymentAt`. It writes one field on
 * one customer record and returns.
 *
 * ⚠ THE WHOLE REASON IT EXISTS IS THAT A VENMO PAYMENT WAS INVISIBLE. PayPal records
 * itself through `paypalWebhook`; Venmo records nothing, so a customer who paid by
 * Venmo stayed Unpaid on every screen, went on the 1 February text list and would
 * have collected an April late fee. The office now has a list of who to go looking
 * for in their Venmo email, which is the half a machine can do.
 *
 * ⛔ AND IT STORES NO AMOUNT, DELIBERATELY. Addie's worry, in her own words: *"you
 * can change the amount so if someone changes the amount it can be problamatic"* —
 * and she is right, the `amount` in that link is a PRE-FILL the payer confirms and
 * can edit in the Venmo app. So a number recorded here could only ever be what we
 * ASKED for, which is already on the bill, live and correct, and derived by one rule
 * in four places on this server. A snapshot of it here would be a fifth copy and a
 * second opinion about a balance, and the gap she is worried about is visible
 * without it: she types in what the Venmo email actually says, the invoice comes out
 * Partial Payment, and they stay on the chase list with the shortfall showing.
 *
 * ⚠ AND NOTHING CLEARS IT. Opening Venmo is a historical fact about that customer.
 * The office-side reader (`custWaitingOnVenmo` in admin.html) asks whether they are
 * still unsettled, so the mark disappears by itself the moment the payment is
 * recorded — stored fact, derived display, the same shape as `derivedDoneFor`. A
 * clearing path would be a second writer and one more thing to get wrong.
 *
 * ⚠ IT IS NOT IN `PORTAL_READ_FIELDS`, on purpose. This is an office to-do, not
 * something to tell the customer: "we have not seen your payment" is a thing we
 * cannot honestly say when nobody has checked yet, and saying it to somebody who
 * has genuinely paid is worse than saying nothing.
 * ------------------------------------------------------------------------- */
exports.portalVenmoOpened = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const token = body.token ? String(body.token).trim() : '';

  if (!token) throw new HttpsError('invalid-argument', 'Missing portal token.');

  /* The token IS the credential, the same trust model as every other portal
     callable — and nothing here reads anything the caller sent beyond it. */
  const match = await findByToken(token);
  if (!match) throw new HttpsError('not-found', 'Account not found.');

  await db.collection('jobAddresses').doc(match.id).update({
    venmoOpenedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return { ok: true };
});

/* --- portalChangeAddress --------------------------------------------------
 * Input: { token, street, city, zip, moveDate }
 *
 * ⭐ MOVING HOUSE HAS ITS OWN DOOR (2026-09-10). A customer who has moved
 * inside Utah does not need to cancel — they need re-quoting, and until now
 * the only way to tell us was to edit the address on My Info, which could not
 * tell a move from a corrected typo.
 *
 * ⚠ IT DOES NOT WRITE `address`, `city`, `lat` OR `lng`. That is the whole
 * point of it. There is no geocoder on this server — the Maps key lives in
 * admin.html and index.html only — and the town is what the season plan groups
 * a crew-day by, so writing the new address here would leave the customer
 * sitting at their new address with the old house's pin, on the old town's
 * day, and with the new address already pushed onto a frozen route stop the
 * crew is holding. The office APPLYING the move is what commits it, through
 * the ordinary Edit Customer save, which re-geocodes and re-syncs upcoming
 * stops in the same press.
 *
 * ⚠ IT RAISES NO QUOTE EITHER (Addie, 2026-09-10: "you should have to apply
 * changes in order for it to go to requote"). The re-quote is raised by that
 * same admin save, so there is exactly one path that creates one and it is the
 * one that already carries the old address and the recycle-and-build default
 * for a mover. What this writes is a REQUEST, not a change.
 *
 * ⚠ SAME TRUST MODEL AS portalRsvp AND portalSetGateCode: a valid portalToken
 * IS the credential, there is no separate login, and every value is bounded
 * server-side before it reaches the record.
 */
exports.portalChangeAddress = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const token = body.token ? String(body.token).trim() : '';
  /* The same 200/60 ceilings the office form and quoteSaveDetails use, so the
     two cannot disagree about what fits. */
  const street = String(body.street || '').trim().slice(0, 200);
  const city = String(body.city || '').trim().slice(0, 60);
  const zip = String(body.zip || '').trim().slice(0, 20);
  const moveDate = String(body.moveDate || '').trim().slice(0, 40);

  if (!token) throw new HttpsError('invalid-argument', 'Missing portal token.');
  /* ⚠ BOTH, NOT EITHER. The town is what a crew-day is grouped by, so a street
     with no town is a move the season planner cannot place; and a town with no
     street is not an address at all. Refusing here is what stops a half-filled
     form becoming a pending move nobody can act on. */
  if (!street || !city) {
    throw new HttpsError('invalid-argument', 'Street and town are both needed.');
  }

  const match = await findByToken(token);
  if (!match) throw new HttpsError('not-found', 'Account not found.');

  /* ⭐ DELIBERATELY NOT BEHIND THE ARREARS HOLD — RULED ON, NOT LEFT OPEN (2026-09-10,
     QT-36). Addie, answering Q-033 directly: "Yes anyone can report a move but when we
     requote the person that didn't pay for last year still can't be scheduled until
     they pay there balance." So do not "fix" this to match portalSave, which refuses
     every section but `cancel` while last season is unpaid (Dax: "before anything goes
     into the system"). A move is the exception, and it is hers.

     ⚠ WHAT MAKES IT SAFE IS THE SECOND HALF OF HER SENTENCE, and it is enforced
     somewhere else entirely: `houseOwesFromLastSeason` inside `isOutForSeason`, tested
     AHEAD of the rsvpStatus and Confirmed branches. So a debtor may tell us they moved,
     the office may apply it and re-quote them, and they may APPROVE that re-quote — and
     they are still off the routes, out of the build queue and off the schedule until
     the balance is paid. arrears-hold.test.js §4d runs the real `seasonYesUpdates` into
     the real `isOutForSeason` to prove exactly that, and pins the placer's own guard.

     ⚠ AND THE ASYMMETRY IS WHY SHE RULED THIS WAY. Where somebody lives is a FACT we
     need whether or not they have paid: refused, the record keeps an address they have
     left, and the one thing nobody can undo is a crew standing at the wrong house.
     Accepting it grants nothing — the hold still bars every other change, and the badge
     only asks the office to look.
     ⚠ CANCELLING IS EXEMPT FOR THE SAME SHAPE OF REASON: somebody trying to leave must
     not be told to pay first, or they stop replying and Addie never learns why. */
  const oldData = match.data || {};
  const oldAddress = oldData.address || '';
  const pendingAddress = street + ', ' + city + (zip ? ' ' + zip : '');

  const updates = {
    pendingAddress: pendingAddress,
    pendingCity: city,
    pendingZip: zip,
    pendingMoveDate: moveDate,
    pendingAddressAt: admin.firestore.FieldValue.serverTimestamp(),
    /* The one status this path does write, and the reason it is safe to: it is
       a real re-quote state, it is the badge on the customer row and the filter
       the office works from, and it clears when the re-quote raised on Apply is
       answered (QUOTE_RAISED_STATUSES_SERVER). An info save no longer writes
       it, so this is now the only way it arrives from the portal. */
    seasonStatus: 'address_changed'
  };
  /* ⭐ A MOVE REPORTED FROM THE DECLINE PICKER PUTS THEM BACK IN ([[RS-60]], 2026-09-11).
     Addie: "Moved should also give option change address which will keep them and confrim
     them for that year along with send them to requotes." The re-quote half was already
     true — `seasonStatus: 'address_changed'` above is what raises one when the office
     applies it — so what is added here is the keeping and the confirming.

     ⛔ BOTH CONDITIONS, AND THE RECORD IS THE ONE THAT MATTERS. The browser says this came
     from the decline picker; the RECORD has to actually say they declined. A flag from a
     public callable cannot confirm anybody on its own, and an ordinary move by somebody who
     has never answered must not invent a yes for them — inventing an answer nobody gave is
     the one thing this file refuses everywhere else.

     ⛔ AND IT GOES THROUGH `seasonYesUpdates`, THE ONE RULE FOR WHAT A YES MEANS. A no sets
     `needsLightRecycle`, so writing `rsvpStatus: 'yes'` by hand here would leave somebody
     confirmed for the season AND queued to have their lights pulled apart. That rule cancels
     the recycle, re-queues the build only where the recycle actually happened, clears
     `maybeNextYear` and stamps the reply — all of which this needs and none of which is
     worth a second copy. */
  const declinedNow = ['no', 'backnextyear'].indexOf(String(oldData.rsvpStatus || '').trim().toLowerCase()) !== -1;
  const seasonConfirmed = !!body.fromDecline && declinedNow;
  if (seasonConfirmed) {
    Object.assign(updates, seasonYesUpdates(oldData, () => admin.firestore.FieldValue.serverTimestamp()));
    /* ⚠ RE-APPLIED AFTER the yes rule, and it is BELT-AND-BRACES TODAY rather than
       load-bearing: `seasonYesUpdates` writes no `seasonStatus` of its own, so the value
       set above already survives. Said plainly because the red-check proved it — deleting
       this line changed no outcome and was correctly reported as a no-op. It is kept
       because `address_changed` is the whole point of this call (the re-quote she asked
       for), and the day that rule learns to write a season status it would silently take
       this one with it. */
    updates.seasonStatus = 'address_changed';
  }
  /* ⚠ THE FOURTH WRITER OF seasonStatus, AND THE STAMP IS WHY THAT HELPER EXISTS.
     Its own note says a stamp beside any ONE branch would miss the others — so a
     new writer that sets the status by hand and skips this is the exact hole it
     was built to close. It is also what puts this on the customer's history:
     `seasonStatusAt` is a step on the journey and historySeasonWords already
     reads address_changed as "They told us their address changed", so going
     through here means the move shows up with no new wording anywhere. */
  stampSeasonStatusServer(updates, oldData.seasonStatus);
  await db.collection('jobAddresses').doc(match.id).update(updates);

  /* ⛔ THE INBOX NOTE THAT USED TO BE WRITTEN HERE IS GONE ([[MSG-30]], 2026-09-19).
     Addie: "messages are getting sent to gmail and admin. I only want them sent to gmail
     and if they fail to send to gmail they will send to admin inbox but that is the only
     reason." A move was the clearest case of the double-post she is describing — this
     function wrote the Inbox note every time while the browser emailed the Gmail every
     time, so one event reliably produced two records in two places.
     ⛔ IT MOVED RATHER THAN BEING DELETED. index.html's move handler now calls
     `tellOffice`, which emails first and writes this same note ONLY if that email did not
     go. The decision has to live there because the outcome of the send is knowable only
     in the browser that made it; nothing on this side can tell a delivered alert from a
     refused one, so a note written here can only ever be unconditional.
     ⚠ WHAT IS LOST, SAID PLAINLY: a browser that dies between the write above and that
     call tells nobody. The window is a moment, and the MOVE survives it regardless — the
     pending fields and the Moved badge are what the office works from, and this note
     always described itself as the nudge that gets them looking rather than the record.
     ⚠ AND THE WORDING WENT WITH IT, including [[MSG-28]]'s `folder: 'Inbox'` — Addie's
     "I need everything to go into inbox than be able to add my own filters and sub
     folders". Do not re-add a folder of our choosing at either end. */

  /* ⚠ `seasonConfirmed` IS REPORTED BACK so the portal can redraw as confirmed rather
     than going on offering the reason picker to somebody it has just put back in. The
     browser is told what happened; it never decides it. */
  return { ok: true, pendingAddress: pendingAddress, seasonConfirmed: seasonConfirmed };
});

/* The one place that strips a customer out of any route a crew has already
   been handed for today or later. Past routes stay exactly as they are -
   they are history, and rewriting them would change what the crew actually
   did. Shared by every path that can put a customer on "not this season":
   the admin Maybe Next Year toggle, the portal's own RSVP no/back-next-year
   answer, and quoteRespond's maybe-next-year handling for an existing
   customer. */
async function removeCustomerFromUpcomingRoutes(customerId) {
  let removedFrom = 0;
  try {
    const todayStr = todayStrInDenver();
    /* ⚠ ONLY THE DAYS STILL TO COME (2026-09-11). This read EVERY route document ever
       written and threw most of them away on the next line — a whole season of days to
       answer a question about the days ahead. It runs inside portalRsvp, AFTER the
       customer's answer is written but BEFORE the reply reaches them, so the time it
       takes is time the customer spends looking at "One moment…" — and when it overran,
       they were told their answer had failed for an answer we already had.
       ⚠ THE `continue` BELOW IS KEPT, NOT REPLACED. A document with no `date` at all is
       excluded by this query and was skipped by that line, so the two agree — but the
       line is what holds if the query is ever widened again, and it costs nothing. */
    const routesSnap = await db.collection('scheduledRoutes').where('date', '>=', todayStr).get();
    for (const rDoc of routesSnap.docs) {
      const rd = rDoc.data();
      if ((rd.date || '') < todayStr) continue;
      const stops = Array.isArray(rd.stops) ? rd.stops : [];
      const kept = stops.filter(function (s) { return !s || s.id !== customerId; });
      if (kept.length !== stops.length) {
        await rDoc.ref.update({ stops: kept });
        removedFrom++;
      }
    }
  } catch (err) {
    console.error('[HU] upcoming-route removal failed:', err);
  }
  return removedFrom;
}

/* Sitting a customer out for a season via the admin-triggered Maybe Next Year
   path (quoteRespond's maybe_next_year handling for an existing customer).
   Deliberately touches no money: not coming back next year is not the same as
   not owing for last year. */
async function pullCustomerFromSeason(customerId) {
  await db.collection('jobAddresses').doc(customerId).update({
    maybeNextYear: true,
    maybeNextYearAt: admin.firestore.FieldValue.serverTimestamp(),
    rsvpStatus: 'backnextyear',
    rsvpRespondedAt: admin.firestore.FieldValue.serverTimestamp(),
    /* ⭐ BACK NEXT YEAR NEITHER CREATES A RECYCLE NOR DESTROYS ONE (hole G,
     fixed 2026-08-21). Owner, asked what happens to their bin: keep it made up.

     ⚠ SO THIS MUST NOT WRITE needsLightRecycle AT ALL. It used to write FALSE
     unconditionally, which is not the same thing as "do not create one" — it
     silently CANCELLED a recycle that was already owed. The way in: somebody
     answers no (the recycle is set, the warehouse is queued to collect their
     bin), then changes to Back Next Year. The flag is wiped, the bin stays on
     the shelf, and nobody is ever told to collect it — a set of lights lost for
     a year with nothing on any screen to say why.

     Leaving the field alone gets both cases right: an owed collection still
     happens, and a customer whose bin is intact keeps it made up for next
     season, which is what was asked for. needsLightBuild IS still cleared —
     you do not build a set for somebody sitting the season out. */
    needsLightBuild: false,
    scheduled: false,
    scheduledDate: null,
    assignedCrew: null
  });

  return await removeCustomerFromUpcomingRoutes(customerId);
}

/* Same normalisation as quoteMatchAddress in admin.html. Kept deliberately
   trivial and asserted identical by run-all.js, because this is a second copy
   of a rule that lives in two places and those drift (see money-parity). */
function quoteMatchAddressServer(a){
  /* ⭐ ONE HOUSE, HOWEVER IT WAS TYPED (2026-12-09, [[QT-71]]). Lowercase, punctuation out,
     the compass words to one letter (south / so / s are all "s"), and the state dropped —
     so "2112 w 12190 so, Riverton, UT 84065" and "2112 W 12190 S, Riverton 84065" are the
     same house. Before this they were not, and a member asking again about the house they
     already have was read as a member who MOVED ("It's them — address change").
     ⚠ It only ever makes two spellings of one house agree; the house number, the street
     numbers, the town and the zip still have to match. ⚠ Kept identical in admin.html and
     functions/index.js; run-all.js S70 compares them. */
  var words = String(a == null ? '' : a).toLowerCase().replace(/[.,#]/g, ' ').split(/\s+/).filter(Boolean);
  var dir = {north: 'n', no: 'n', south: 's', so: 's', east: 'e', west: 'w'};
  return words.filter(function(w, i){
    if(w === 'ut') return false;
    if(w === 'utah' && (i === words.length - 1 || /^\d{5}(-\d{4})?$/.test(words[i + 1] || ''))) return false;
    return true;
  }).map(function(w){ return Object.prototype.hasOwnProperty.call(dir, w) ? dir[w] : w; }).join(' ');
}

/* Does this quote's address AND contact already belong to a customer?
   Mirrors quoteAlreadyACustomer in admin.html so the office's card and the
   customer's page cannot disagree about who is already a member.

   Candidates come from the INDEXED contact fields, then the address is
   compared - rather than scanning jobAddresses, which would be a full read of
   the whole book on every approval. */
async function quoteMatchesExistingCustomer(quoteData) {
  const wanted = quoteMatchAddressServer(quoteData.address);
  /* Record-or-null throughout: a stray `false` reads as "definitely not a
     member", and callers now test the RECORD. */
  if (!wanted) return null;
  const phone = digitsOnly(quoteData.phone);
  const email = String(quoteData.email || '').trim().toLowerCase();

  const queries = [];
  /* NOT limit(1): a shared phone has several records behind it and the one we
     want may not be first. Taking only the first is how the parent gets
     returned for the child's quote and the address check then wrongly fails. */
  if (phone) queries.push(db.collection('jobAddresses').where('phoneDigits', '==', phone).limit(20).get());
  if (email) {
    queries.push(db.collection('jobAddresses').where('emailLower', '==', email).limit(20).get());
    queries.push(db.collection('jobAddresses').where('email2Lower', '==', email).limit(20).get());
  }
  if (!queries.length) return null;

  const snaps = await Promise.all(queries.map(q => q.catch(err => {
    /* A missing index must never decide that somebody is not a member - that
       silently sends a real member back to the details form. Skip the query,
       keep the others. */
    console.error('[HU] existing-customer lookup failed:', err);
    return { docs: [] };
  })));
  for (const snap of snaps) {
    for (const doc of snap.docs) {
      /* Returns the RECORD, not a bare true: the caller also needs to know
         WHICH customer, so it can mark them as in for the season. */
      if (quoteMatchAddressServer(doc.data().address) === wanted) {
        return { id: doc.id, data: doc.data() };
      }
    }
  }
  return null;
}

/* ⭐ NOTHING A CUSTOMER'S ANSWER SETS OFF MAY FAIL SILENTLY (added 2026-08-21).
 *
 * Owner: "for server call is there a way we can't have that fail silently?"
 *
 * Every write after a customer answers their quote is deliberately best-effort
 * — the ANSWER is already recorded and must not be lost because a follow-on
 * write failed. That is right, and it was also the whole problem: best-effort
 * meant console.error, which goes to Cloud Logging, which nobody in the office
 * reads. A recycle that never got flagged, or a house left on a route after a
 * "no", was invisible until somebody physically noticed.
 *
 * Three layers, cheapest first:
 *   1. tryFirestore   — retry once. A transient blip is the common failure and
 *                       this clears most of them before anyone hears about it.
 *   2. a lookup that FAILS instead of shrugging — see quoteCustomerRef.
 *   3. flagQuoteFollowUp — write what did not happen onto the QUOTE, which is
 *                       the one document known to be writable (it was written
 *                       at the top of quoteRespond, and a failure THERE throws
 *                       back to the customer, who sees an error and rings).
 *                       The office sees it on the card and in the sidebar count.
 *
 * ⚠ WHAT THIS STILL CANNOT COVER, said plainly rather than pretended away: if
 * Firestore is entirely unavailable the flag write fails too. Nothing
 * server-side reaches the office in that case — but the customer's own page
 * errors and tells them to call. */
const HU_RETRY_PAUSE_MS = 400;
async function tryFirestore(label, fn) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const value = await fn();
      return { ok: true, value: value };
    } catch (err) {
      /* ⚠ A PERMISSION REFUSAL IS NOT WORTH RETRYING and never becomes
         allowed on a second go — that includes the messages 5000-character cap,
         which Firestore reports as permission-denied (CLAUDE.md). Retrying it
         doubles the wait for an answer that will not change. */
      const code = String((err && err.code) || '');
      const fatal = code.indexOf('permission-denied') !== -1 ||
                    code.indexOf('invalid-argument') !== -1 ||
                    code.indexOf('not-found') !== -1;
      if (attempt === 2 || fatal) {
        console.error('[HU] ' + label + ' failed' + (fatal ? ' (not retried)' : ' twice') + ':', err);
        return { ok: false, error: err, label: label };
      }
      await new Promise(r => setTimeout(r, HU_RETRY_PAUSE_MS));
    }
  }
  return { ok: false, label: label };
}

/* ⭐ WHAT DID NOT HAPPEN IS WRITTEN WHERE THE OFFICE LOOKS.
 *
 * ⚠ ON THE QUOTE, not in a log and not in a new collection. The quote document
 * was written successfully seconds earlier, so it is the write most likely to
 * work when something else has not; and the Quotes tab is somewhere the office
 * already opens every day, so this needs no new habit.
 *
 * ⚠ IT NEVER THROWS. This is the thing that reports failures — it cannot
 * become a new way for the whole call to fail. */
async function flagQuoteFollowUp(quoteId, problems) {
  const list = (problems || []).filter(Boolean);
  if (!quoteId || !list.length) return false;
  try {
    await db.collection('quotes').doc(String(quoteId)).update({
      followUpNeeded: true,
      followUpReason: list.join('; ').slice(0, 900),
      followUpAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return true;
  } catch (err) {
    console.error('[HU] could not flag quote follow-up:', err);
    return false;
  }
}

/* ⭐ WHICH CUSTOMER A QUOTE IS ABOUT — one answer, for every action (added
   2026-08-21, hole A).
 *
 * ⚠ NEVER BY PHONE ALONE. This is the trap this codebase has written down more
 * than once: 17 numbers in the real book are shared, and 14 of those are two
 * GENUINELY DIFFERENT houses — a parent paying for a child's place. Resolving a
 * quote to a customer by phone can therefore land on the wrong household, and
 * for a decline that means recycling somebody else's lights and pulling THEM off
 * the crew's route.
 *
 * The approve path already resolved this carefully; declining and "maybe next
 * year" did not — maybe_next_year used findByPhone, which is exactly the unsafe
 * shortcut above. This is that careful version, lifted out so all three actions
 * ask the same question and get the same answer.
 *
 * In order:
 *   1. an explicit link — convertedToCustomerId or existingCustomerId, on a
 *      record that still exists. Exact; nothing to guess.
 *   2. ADDRESS plus phone-or-email, via quoteMatchesExistingCustomer. The
 *      address half is the whole safety argument — it is what keeps a parent and
 *      a child on one phone apart.
 *
 * ⚠ AND ONLY ON A QUOTE THE OFFICE HAS PRICED. firestore.rules stops a public
 * create from setting quotedPrice, so a price is proof staff touched it. Without
 * that gate this is a free "is this address one of your customers?" oracle for
 * anyone who can submit the public quote form.
 *
 * Returns the record, or null. Never throws: the customer's answer to their own
 * quote must never fail because a lookup did. */
async function quoteCustomerRef(quoteData) {
  const q = quoteData || {};
  const linkedId = q.convertedToCustomerId || q.existingCustomerId || '';
  if (linkedId) {
    const snap = await db.collection('jobAddresses').doc(String(linkedId)).get();
    if (snap.exists) return { id: snap.id, data: snap.data() };
    /* The link points at somebody who has since been removed. That is an
       ANSWER — there is no such customer — not a failure. */
    return null;
  }
  if (typeof q.quotedPrice === 'number') {
    return await quoteMatchesExistingCustomer(q);
  }
  return null;
}

/* ⭐ A DECLINE ASKS A QUESTION, IT DOES NOT CANCEL THEIR SEASON (hole A, fixed
   2026-08-21; rewritten the same day when the owner read the first version).
 *
 * ⚠ WHAT THE HOLE WAS: declining set quoteArchived and NOTHING else, so an
 * existing member who declined kept rsvpStatus 'yes' and stayed on any route
 * already built — a crew drove to a house that had said no.
 *
 * ⚠ AND WHAT THE FIRST FIX GOT WRONG: it treated a decline as an RSVP "no" —
 * out for the season, lights flagged to come back, off the routes. Owner:
 * "if an existing costumer denies a requote, than can we mark them as email or
 * something like that were we can ask them if they just want us to do what we
 * did last year of there house." She is right, and it is obvious once said:
 * somebody turning down a NEW price or a NEW scope has not said they want no
 * lights. Most of them want exactly what they had last year. Recycling their
 * set and cancelling their season is the one answer nobody asked for, and it is
 * expensive to undo — the bin is broken back into stock and their route is gone.
 *
 * ⚠ SO NO DECLINE ANYWHERE RECYCLES ANY MORE, and that is deliberate rather
 * than an omission. Leaving the season is said through the RSVP — portalRsvp
 * ('no') still flags the recycle, still pulls them off the routes, and is the
 * one place that decides somebody is out. A quote answer and a season answer
 * are different questions and only one of them was ever asked here.
 *
 * ⚠ AND IT NEVER TOUCHES A NEW LEAD. Somebody who is not a customer has no last
 * year to be asked about; quoteCustomerRef returns null and this does nothing
 * but leave the quote archived — which is all the owner wanted for them
 * ("we won't have an info for them yet"). */
async function declineAsksAboutLastYear(quoteData, quoteId) {
  const problems = [];
  /* ⚠ "COULD NOT TELL" IS NOT "NOT A CUSTOMER". The resolver used to catch its
     own read errors and return null — the same answer it gives for a first-time
     lead — so a Firestore blip made a real member look like a stranger and this
     did nothing at all, silently. */
  const look = await tryFirestore('decline customer lookup', () => quoteCustomerRef(quoteData));
  if (!look.ok) {
    await flagQuoteFollowUp(quoteId, ['could not look up the customer, so nobody ' +
      'has been marked to ask whether they want the same as last year — check ' +
      'this quote by hand']);
    return { reached: false, followUpFlagged: true };
  }
  const cust = look.value;
  if (!cust) return { reached: false };

  const updates = {
    /* The one new fact: somebody has to ask them whether last year's job will
       do. Read by the Automation Emails audience picker, so the office can mail
       the whole group at once, and shown on their row in All Customers. */
    askSameAsLastYear: true,
    askSameAsLastYearAt: admin.firestore.FieldValue.serverTimestamp()
  };
  /* The portal sets seasonStatus to needs_changes (or address_changed) when it
     raises a re-quote, and only an ANSWER clears it — "no thanks" is an answer.
     Left set they sit in Needs Changes for ever with nothing anywhere to clear
     it, which is the same hole deleting a re-quote had.
     ⚠ ONLY THOSE TWO VALUES: a cancellation request was put there by something
     that is not this quote, and clearing it would un-cancel somebody. */
  const was = String((cust.data || {}).seasonStatus || '');
  if (QUOTE_RAISED_STATUSES_SERVER.indexOf(was) !== -1 &&
      quoteAnswerMayClearStatusServer(cust.data)) updates.seasonStatus = 'confirmed';
  /* ⚠ THE THIRD WRITER, and it was missed until a census went looking. Settling a
     customer's changes is as much a status change as asking for them, and undated the
     history can say a re-quote was owed and never that it was answered. `was` is the
     value read from the record above, which is exactly what the stamp needs. */
  stampSeasonStatusServer(updates, was);

  const wrote = await tryFirestore('decline customer update', () =>
    db.collection('jobAddresses').doc(cust.id).update(updates));
  if (!wrote.ok) {
    /* ⚠ NOTHING IS CLAIMED THAT DID NOT HAPPEN — no note here, only the flag. */
    await flagQuoteFollowUp(quoteId, [(cust.data && cust.data.name ? cust.data.name : 'A customer') +
      ' declined their re-quote but their record could NOT be updated — nobody ' +
      'is marked to ask them whether last year\'s job will do']);
    return { reached: false, followUpFlagged: true };
  }

  /* ⚠ AND SOMEBODY IS TOLD. Nothing else about this customer moved — they are
     still in for the season, still on their route — so without a note there is
     no trace at all that a question is outstanding. Best-effort: the answer is
     recorded and must not be lost because a note could not be written. */
  const who = (cust.data && cust.data.name) || quoteData.name || 'A customer';
  /* ⚠ IN HER OWN WORDS. Owner: "we can email them asking them if they want
     to do there normal lights with there normal bill instead." A note that
     says "declined" and stops is one somebody acts on as a cancellation. */
  const declinedWords = who + ' turned down their re-quote. This is NOT a cancellation — ' +
    'they are still in for the season, their lights are unchanged and they stay on their ' +
    'route. Email them and ask whether they just want their normal lights at their normal ' +
    'bill instead: pick "Declined a re-quote" in the Automation Emails audience list to ' +
    'reach everyone waiting on that question.';
  /* ⛔ THE BROWSER'S OWN "Quote Declined" REPORT IS DELIBERATELY LEFT ALONE, and it is
     not a duplicate of this one. `declineAsksAboutLastYear` returns before it ever
     reaches this line when the decliner is not a customer of ours, so for a plain quote
     — somebody who was never converted — the browser's note is the only report there is.
     Removing it to stop a double-up for members would silence every non-member decline. */
  /* ⚠ NOT THROUGH `tryFirestore`, AND THAT IS NOT AN OVERSIGHT. That helper reports a
     failure by catching a THROW, and `tellOfficeServer` is written never to throw — so
     wrapped in it `noted.ok` would come back true on every single call and the warning
     below could never fire again. It returns its own verdict instead, and the warning
     asks the question that actually matters: did BOTH channels fail. */
  const noted = await tellOfficeServer({
      customer_name: (cust.data && cust.data.name) || quoteData.name || '',
      customer_phone: (cust.data && cust.data.phone) || quoteData.phone || '',
      customer_email: (cust.data && cust.data.email) || quoteData.email || '',
      topic: 'Re-quote Declined', message: declinedWords
    }, {
      topic: 'Re-quote Declined', folder: 'System',
      name: (cust.data && cust.data.name) || quoteData.name || '',
      phone: (cust.data && cust.data.phone) || quoteData.phone || '',
      email: (cust.data && cust.data.email) || quoteData.email || '',
      contactMethod: '',
      message: declinedWords,
      autoQueuedToWarehouse: false,
      needsReassign: false
    });
  if (!noted.sent && !noted.filed) problems.push(who + ' declined their re-quote and the office ' +
    'could not be sent a note, so nobody has been told to ask them about last year');
  await flagQuoteFollowUp(quoteId, problems);

  return { reached: true, askedAboutLastYear: true, followUpFlagged: !!problems.length };
}

/* ⭐ WHAT KIND OF RE-QUOTE IS THIS — ONE ANSWER (added 2026-08-21).
 *
 * Owner: "in requote I should have the option to have requote for addition to
 * house, or for change address", and later "you can also get a requote because
 * you just changed the price". askRequoteKind in admin.html stores which, as
 * requoteKind, when the re-quote is raised.
 *
 * An ADDITION is the one that changes what "no" means. Owner, 2026-08-21:
 * "I don't want a decline on a garage to decline full quote just garage."
 * Somebody being quoted for a back garage on a house that is already lit is
 * answering a question about the GARAGE. The other two kinds are about the
 * whole job — a move, or the price of the lot — so a no there is a no to the
 * season, exactly as it has always been.
 *
 * ⚠ EXACTLY 'addition', NOT "anything with a linked customer". Every re-quote
 * has a linked customer, so a looser test would quietly turn every decline into
 * an add-on decline and nobody would ever leave the season again. */
function quoteIsAddOn(quoteData) {
  return String((quoteData || {}).requoteKind || '').trim().toLowerCase() === 'addition';
}

/* ⭐ THE THREE BUTTONS SAY WHAT THEY DO (added 2026-08-21).
 *
 * "Decline Quote" on an add-on reads as declining the whole thing, which is the
 * very confusion this job exists to remove — the words have to match the
 * behaviour or the behaviour may as well not have changed.
 *
 * ⚠ TWO COPIES, ASSERTED IDENTICAL. This one renders the nightly nudge; the
 * browser copy (quoteButtonLabels in admin.html) renders the quote card, the
 * bulk nudge and Automation Emails — the same four-senders/two-renderers split
 * CLAUDE.md warns about for the photo block. Change one, change the other, in
 * the same push; run-all.js runs both over every kind and fails if they ever
 * disagree. */
function quoteButtonLabelsServer(quoteData) {
  return quoteIsAddOn(quoteData)
    ? { approve: 'Yes, add it', maybe: 'Maybe Next Year', decline: 'No thanks — just my usual lights' }
    : { approve: 'Approve Quote', maybe: 'Maybe Next Year', decline: 'Decline Quote' };
}

/* ⭐ DECLINING AN ADD-ON REFUSES THE ADD-ON, AND NOTHING ELSE (added
   2026-08-21). Owner: "they can choose to say no to peice of there house or
   keep all of it... I don't want a decline on a garage to decline full quote
   just garage."
 *
 * ⚠ SO IT MUST NOT CALL declineAsksAboutLastYear. That one marks them to be
 * asked whether last year's job will do — a sensible question after a move or a
 * price change, and a baffling one to somebody who has just told us plainly
 * that they do not want the garage. They have answered; do not ask again.
 *
 * What it DOES do is close the question. The portal sets seasonStatus to
 * needs_changes (or address_changed) when it raises a re-quote, and that is
 * resolved by ANSWERING the quote — "no thanks" is an answer. Without this they
 * sit in Needs Changes for ever with nothing left anywhere to clear it, which
 * is the same hole deleting a re-quote had.
 *
 * ⚠ ONLY THOSE TWO VALUES, exactly as QUOTE_RAISED_STATUSES says in
 * admin.html. Anything else in seasonStatus was put there by something that is
 * not this quote — a cancellation request in particular — and clearing it
 * would be this reaching well past what it was pressed to do.
 *
 * ⚠ AND IT WRITES NOTHING TO THE WAREHOUSE. needsLightBuild and
 * buildTopUpFromFeet are set when the office APPLIES a re-quote, which by
 * definition has not happened to one that is being declined. Clearing them
 * "to be safe" would cancel a build the customer never asked to cancel. */
const QUOTE_RAISED_STATUSES_SERVER = ['needs_changes', 'address_changed'];
/* ⭐ A QUOTE'S ANSWER MAY NOT CLEAR A MOVE NOBODY HAS APPLIED (2026-09-11, QT-37).
 * Addie, shown the drift and asked whether to tighten it: "go ahead."
 *
 * ⚠ THE LIST'S PREMISE STOPPED BEING TRUE, AND THE OLD REASONING ABOVE IS KEPT
 * BECAUSE IT IS STILL RIGHT ABOUT WHAT IT REFUSED. It says anything sitting in
 * seasonStatus was put there by THIS quote, so clearing it is withdrawing this
 * quote's own question — true of both values when it was written, and still true
 * of needs_changes. Then portalChangeAddress (QT-35) became a SECOND writer of
 * address_changed, raised by the customer reporting a move and answered only when
 * the office APPLIES it. An add-on refusal, a "same as last year" refusal or a
 * deleted price re-quote does not answer that, and all three were clearing it.
 *
 * ⚠ WHAT IT ACTUALLY COST, said accurately so nobody looks for a worse bug:
 * nothing routed or billed. seasonStatus is read for DISPLAY only — the pill on
 * the customer row, the history line — and the pending move itself survives
 * either way, because the office banner reads pendingAddress rather than the
 * status. What went was the one signal on that row saying a house we have not
 * re-quoted is not settled.
 *
 * ⚠ pendingAddress IS THE SIGNAL, NOT A SECOND OPINION — the same field the Edit
 * Customer banner reads and the same field that save clears once the address has
 * moved. Asking "is the status address_changed" instead would be a guess about
 * which writer put it there, and there is only one seasonStatus field: a move can
 * be outstanding while the pill shows needs_changes because something else wrote
 * last. So it holds on the PENDING MOVE, whichever of the two is showing.
 *
 * ⭐ AND THE HOLD IS BOUNDED, WHICH IS THE WHOLE ARGUMENT FOR IT. The hole the
 * clearing was written to close is a customer sitting in Needs Changes "for ever
 * with nothing left anywhere to clear it". Here there IS something left — the
 * move, which the office applies, and that save clears pendingAddress and raises
 * the re-quote that answers the status properly. Not clearing is a wait, not a
 * dead end, so failing towards the wait is safe in a way it would not otherwise be.
 *
 * ⚠ IT IS NOT A FAILURE AND MUST NOT BE REPORTED AS ONE. The status still reading
 * Needs Changes is the honest answer while a move is outstanding, so this adds no
 * problem, no follow-up flag and no note — a follow-up raised for correct
 * behaviour is how the office learns to click past the ones that matter. */
function quoteAnswerMayClearStatusServer(custData) {
  return !String((custData && custData.pendingAddress) || '').trim();
}
async function declineAddOnOnly(quoteData, quoteId) {
  const problems = [];
  /* ⚠ SAME RULE AS THE SEASON DECLINE: a lookup that could not run is not the
     same answer as "they are not a customer". See declineAsksAboutLastYear. */
  const look = await tryFirestore('add-on decline customer lookup', () => quoteCustomerRef(quoteData));
  if (!look.ok) {
    await flagQuoteFollowUp(quoteId, ['could not look up the customer, so their ' +
      'add-on refusal has NOT been recorded — they may still be sitting in ' +
      'Needs Changes, and nobody has been told the extra is off']);
    return { addOnOnly: true, reached: false, followUpFlagged: true };
  }
  const cust = look.value;
  if (!cust) return { addOnOnly: true, reached: false };

  let cleared = false;
  const was = String((cust.data || {}).seasonStatus || '');
  if (QUOTE_RAISED_STATUSES_SERVER.indexOf(was) !== -1 &&
      quoteAnswerMayClearStatusServer(cust.data)) {
    const wrote = await tryFirestore('add-on decline seasonStatus clear', () =>
      db.collection('jobAddresses').doc(cust.id).update({ seasonStatus: 'confirmed' }));
    cleared = wrote.ok;
    if (!wrote.ok) problems.push((cust.data && cust.data.name ? cust.data.name : 'A customer') +
      ' turned down their add-on but their record still says Needs Changes — ' +
      'set them back to Confirmed by hand');
  }

  /* ⚠ AND SOMEBODY IS TOLD, because nothing else about this customer moved.
     A season decline is loud — they drop off routes, they appear on the recycle
     list. This one leaves no trace anywhere, so without a note the office would
     go on expecting a garage that is not coming. Best-effort: the answer is
     already recorded and must not fail because a note could not be written. */
  const who = (cust.data && cust.data.name) || quoteData.name || 'A customer';
  const addOnWords = who + ' said no to the extra lights they were re-quoted for' +
    (quoteData.requoteKindNote ? ' (' + quoteData.requoteKindNote + ')' : '') +
    '. This is NOT a cancellation — they are still in for the season, their existing ' +
    'lights are unchanged, and they stay on their route. Nothing needs doing unless you ' +
    'had already started building the extra.';
  /* ⚠ NOT THROUGH `tryFirestore` — see the re-quote decline above. It catches throws,
     and this helper does not throw, so `ok` would be permanently true and the warning
     below — the one this file calls the more important of the two — would be dead. */
  const noted = await tellOfficeServer({
      customer_name: (cust.data && cust.data.name) || quoteData.name || '',
      customer_phone: (cust.data && cust.data.phone) || quoteData.phone || '',
      customer_email: (cust.data && cust.data.email) || quoteData.email || '',
      topic: 'Add-On Declined', message: addOnWords
    }, {
      topic: 'Add-On Declined', folder: 'System',
      name: (cust.data && cust.data.name) || quoteData.name || '',
      phone: (cust.data && cust.data.phone) || quoteData.phone || '',
      email: (cust.data && cust.data.email) || quoteData.email || '',
      contactMethod: '',
      message: addOnWords,
      autoQueuedToWarehouse: false,
      needsReassign: false
    });
  /* ⚠ THIS ONE MATTERS MORE THAN THE SEASON DECLINE'S NOTE. An add-on refusal
     leaves NO other trace anywhere — nothing drops off a route, nobody appears
     on the recycle list — so if the note does not land there is genuinely
     nothing for the office to notice. */
  if (!noted.sent && !noted.filed) problems.push(who + ' turned down their add-on and the office ' +
    'could not be sent a note, so nobody has been told the extra is off');
  await flagQuoteFollowUp(quoteId, problems);

  return { addOnOnly: true, reached: true, seasonStatusCleared: cleared,
           followUpFlagged: !!problems.length };
}

/* ⭐ "MAYBE NEXT YEAR" FROM A QUOTE EMAIL NOW MAKES THE RECORD IT NEEDS
 * (added 2026-09-04). Owner: "when they click maybe next year nothing happens
 * because we dont have their customer data … we want them to be in the exact
 * same situation as a maybe next year off of the rsvp."
 *
 * ⚠ WHAT WAS ACTUALLY BROKEN. Maybe Next Year is recorded on the CUSTOMER
 * (maybeNextYear + rsvpStatus 'backnextyear'), and every screen that shows the
 * group reads jobAddresses — the All Customers badge and its filter, the
 * Contact 2027 sheet, the RSVP audience picker. A lead answering from a quote
 * email has no jobAddresses record at all, so quoteRespond set approvalStatus on
 * the QUOTE and stopped. The quote slid into Closed, and the person who took the
 * trouble to answer appeared on none of those lists. Next August nobody knows
 * they asked to be asked again, which is the one thing they told us.
 *
 * So the answer builds the record, in exactly the state an RSVP "back next year"
 * leaves a customer in. From then on they ARE any other maybe next year: same
 * badge, same filter, same sheet, same audience, and the office's Confirmed
 * toggle brings them back in one click when the season comes round.
 *
 * ⚠ IT IS A LEAD SITTING OUT, NOT A CONVERSION, and every field below turns on
 * that distinction. Convert to Customer takes a number out of the pool, opens an
 * invoice, queues the warehouse, starts the 48-hour lights window and puts them
 * on a day. NONE of that may happen for somebody whose answer was "not this
 * year": it would bill a person who bought nothing and build a set nobody is
 * hanging. What is created is a record with their details on it and the season
 * flag set — no customerNumber, no invoice, no needsLightBuild, no
 * lightsLockedUntil, no needsDayAssignedAt, no chargeNewMemberFee.
 *
 * ⚠ AND ONLY ON A QUOTE THE OFFICE HAS PRICED. firestore.rules stops a public
 * create from setting quotedPrice, so a price is proof staff touched this quote
 * and sent it. Without that gate anyone who can submit the public quote form
 * could type a stranger's address, press Maybe Next Year and put a record into
 * the customer book. A real quote EMAIL only ever goes out after pricing, so the
 * gate costs the owner's case nothing — it is the same proof-of-staff test
 * quoteCustomerRef already uses.
 */

/* ⭐ MAY THIS QUOTE HAVE A RECORD MADE FOR IT? Four ways the answer is no, and
   each of them is a way the naive version creates a duplicate or a stranger.

   ⚠ 1. NOT WITHOUT A PRICE. firestore.rules stops a public create from setting
   quotedPrice, so a price is proof staff touched this quote and sent it. Without
   this gate anyone who can submit the public quote form could type a stranger's
   address, press Maybe Next Year and put a row into the customer book — and
   quoteCustomerRef would not even have looked for an existing customer first,
   because it carries the same gate, so a real member could be duplicated too.
   A quote EMAIL is only ever sent after pricing, so this costs nothing real.

   ⚠ 2. NOT ON A QUOTE THAT ALREADY POINTS AT A CUSTOMER. existingCustomerId is a
   re-quote raised against a live customer and convertedToCustomerId/At is a quote
   already made into one. When quoteCustomerRef returns null on one of those the
   answer is "that customer has since been deleted", which it says in as many
   words — an ANSWER, not a gap to fill. Filling it would resurrect somebody the
   office removed on purpose.

   ⚠ 3. NOT WITHOUT AN ADDRESS. It is the only thing that distinguishes one house
   from another here — quoteMatchesExistingCustomer refuses to match without one —
   so a record made without one can never afterwards be recognised as the same
   house, and the next quote from them makes a second.

   ⚠ 4. NOT WITHOUT A PHONE OR AN EMAIL. Same reason from the other side: with no
   contact of any kind there is nothing to find them by, nothing to reach them on
   next August, and the record is a row nobody can ever act on. */
function quoteLeadNeedsRecord(quoteData) {
  const q = quoteData || {};
  if (typeof q.quotedPrice !== 'number') return false;
  if (q.existingCustomerId || q.convertedToCustomerId || q.convertedToCustomerAt) return false;
  if (!quoteMatchAddressServer(q.address) && !String(q.street || '').trim()) return false;
  if (!digitsOnly(q.phone) && !String(q.email || '').trim()) return false;
  return true;
}

/* The count of lit sides, from either shape a quote can hold it in. ⚠ THE FLOOR
   OF 1 MUST MATCH houseSideCount in admin.html, portalSideCount in index.html and
   portalSave's own asCount above: this value is compared against the customer's
   stored sides to decide whether a re-quote is owed, and a default on one side of
   that comparison with a zero on the other raises a re-quote for every house
   whose sides were never written down, for a change nobody made. */
function houseSideCountServer(v) {
  if (Array.isArray(v)) {
    const listed = Math.min(4, v.filter(Boolean).length);
    return listed || 1;
  }
  const n = Number(String(v == null ? '' : v).replace(/[^0-9]/g, ''));
  return (n >= 1 && n <= 4) ? n : 1;
}

/* The quote's photos as a customer's photo list. Mirrors quotePhotoList +
   customerPhotoUpdates in admin.html — including the older single-photo shape,
   because a quote raised before quotePhotos existed still has a picture and the
   route card next season has nothing else to show. */
function quotePhotosAsCustomerServer(q) {
  const str = (v, max) => String(v == null ? '' : v).slice(0, max || 500);
  let list = [];
  if (Array.isArray(q.quotePhotos) && q.quotePhotos.length) {
    list = q.quotePhotos;
  } else if (q.frontPhotoUrl) {
    list = [{ url: q.frontPhotoUrl, original: q.frontPhotoOriginal || q.frontPhotoUrl,
              markup: Array.isArray(q.frontPhotoMarkup) ? q.frontPhotoMarkup : [], label: '' }];
  }
  const clean = list.filter(p => p && p.url).slice(0, 20).map(p => ({
    url: str(p.url, 700),
    original: str(p.original || p.url, 700),
    markup: Array.isArray(p.markup) ? p.markup : [],
    label: str(p.label, 60)
  }));
  const main = clean[0];
  return {
    housePhotos: clean,
    housePhotoUrl: main ? main.url : '',
    housePhotoOriginal: main ? main.original : '',
    housePhotoMarkup: main ? main.markup : []
  };
}

/* Everything a quote knows, in the shape jobAddresses stores it. Deliberately
   PURE — no db, no admin.firestore, the timestamp is passed in — so run-all can
   lift it and EXECUTE it rather than grep it. That matters more here than
   anywhere else in this file: the field list is the whole behaviour, and a text
   check on a field list is exactly the check that stays green while the value
   beside the name is wrong. */
function quoteLeadCustomerFields(quoteData, ts) {
  const q = quoteData || {};
  const str = (v, max) => String(v == null ? '' : v).slice(0, max || 500);
  const num = v => (typeof v === 'number' && isFinite(v) ? v : 0);
  /* A quote raised from the portal or by hand carries only the one-line address;
     the public form carries the parts as well. Take the parts when they are
     there and fall back to the line, rather than trying to split it — a wrong
     split writes a wrong city onto a customer for ever. */
  const street = str(q.street, 200);
  const city = str(q.city, 100);
  const zip = str(q.zip, 20);
  const address = str(q.address, 300) ||
    [street, [city, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  const fields = {
    name: str(q.name, 200),
    phone: str(q.phone, 40),
    email: str(q.email, 200),
    street: street, city: city, state: 'UT', zip: zip,
    address: address,
    /* ⚠ NO PIN, AND IT SAYS SO. There is no geocoder on the server — the Maps
       key lives in admin.html and index.html only — so writing a lat/lng here is
       not possible and guessing one is worse than none. needsGeocode is the flag
       Add a Customer and the bulk import already set for exactly this, and All
       Customers has a "Needs Pin" filter that finds them. It costs nothing this
       season: somebody sitting out is not routed, so the pin is only wanted the
       day the office brings them back, and saving them then re-runs the lookup. */
    lat: null, lng: null, needsGeocode: true,
    houseSides: houseSideCountServer(q.houseSides),
    lightColors: Array.isArray(q.lightColors) ? q.lightColors.slice(0, 20).map(c => str(c, 40)) : [],
    lightsDescription: str(q.lightsDescription, 400),
    wireColor: str(q.wireColor, 40),
    outletTimer: str(q.outletTimer, 10),
    specificOutlet: str(q.specificOutlet, 10),
    specificOutletNotes: str(q.specificOutletNotes, 500),
    installPreference: str(q.installPreference, 60),
    wantsMailedInvoice: q.wantsMailedInvoice === true,
    notes: str(q.notes, 1500),
    gateCode: str(q.gateCode, 60),
    contactMethod: str(q.contactMethod, 40),
    /* The price and the footage they were quoted travel with them so next
       season starts from a number rather than a re-measure. ⚠ A PRICE ON THE
       RECORD IS NOT A BILL: the nightly run invoices houses marked completed,
       and syncPayerInvoice runs when the office saves a customer. Neither
       happens to somebody sitting out, and no invoice is created here. */
    housePrice: num(q.quotedPrice),
    measuredFeet: num(q.estimatedFeet) || num(q.measuredFeet),
    /* ⭐ THE SEASON ANSWER ITSELF — the same pair portalRsvp writes for
       'backnextyear' and setCustomerSeason writes for the office toggle. The two
       fields are one fact and are always written together; isOutForSeason reads
       the flag, the Contact 2027 sheet reads either, and the All Customers badge
       reads the flag. */
    maybeNextYear: true,
    maybeNextYearAt: ts,
    rsvpStatus: 'backnextyear',
    rsvpRespondedAt: ts,
    /* ⚠ THEY HAVE ANSWERED, so the "ask them what they want" list must not also
       claim them. portalRsvp closes it on every answer for the same reason. */
    askSameAsLastYear: false,
    /* ⚠ NOT A BUILD AND NOT A NUMBER. Both are what Convert to Customer does,
       and doing either here would put a set of lights in the warehouse queue and
       a number out of the pool for a house nobody is hanging this year. */
    needsLightBuild: false,
    customerNumber: '',
    scheduled: false,
    scheduledDate: null,
    assignedCrew: null,
    /* Their own way back in. Every customer has one; without it they cannot
       sign into the portal next season to change their mind. */
    portalToken: generatePortalToken(),
    createdAt: ts
  };
  /* The normalised sign-in copies, so this record is findable by phone or email
     without the full-collection scan — and so quoteCustomerRef matches THEM,
     not a second new record, if they answer twice or are re-quoted later. */
  Object.assign(fields, contactIndexFields(fields));
  Object.assign(fields, quotePhotosAsCustomerServer(q));
  return fields;
}

/* Writes the record above and links the quote to it. Returns the new id, or
   null when nothing was created — never throws: the customer's answer is
   already recorded by the time this runs and must not fail because a write did.

   ⚠ THE LINK IS ITS OWN FIELD, NOT existingCustomerId. Putting the new id in
   existingCustomerId or convertedToCustomerId would make quoteCustomerRef and
   the approve path call this a MEMBER — so if they changed their mind and
   approved, they would be shown "anything changing this year?" prefilled from a
   record that holds no colours, and would never be asked for their install
   details at all. nextYearCustomerId says the one thing that is true (this quote
   produced a sitting-out record) and is read by nothing that decides membership.
   It is also the idempotency key: a second press of the same emailed button
   finds it and updates that record instead of creating a second one. */
async function createNextYearCustomerFromQuote(quoteId, quoteData) {
  const ts = admin.firestore.FieldValue.serverTimestamp();
  const fields = quoteLeadCustomerFields(quoteData, ts);
  const made = await tryFirestore('maybe-next-year lead create', () =>
    db.collection('jobAddresses').add(fields));
  if (!made.ok) return null;
  const newId = made.value.id;

  /* Best-effort from here down: the record exists and holds the answer, which is
     the whole point. A failed link is a quote the office has to close by hand. */
  await tryFirestore('maybe-next-year quote link', () =>
    db.collection('quotes').doc(quoteId).update({
      nextYearCustomerId: newId,
      nextYearCustomerAt: ts
    }));

  /* ⚠ AND SOMEBODY IS TOLD A RECORD APPEARED. This is the only path in the app
     that creates a customer without a person pressing a button, so without a note
     a row with no customer number simply materialises in All Customers and looks
     like a bug. It also carries the one thing the office has to decide — the
     number — in the same words the rejoin-after-recycle note uses, because it is
     the same decision and taking one from the pool programmatically could collide
     with one already written on a bin by hand. */
  await tryFirestore('maybe-next-year lead note', () =>
    db.collection('messages').add({
      topic: 'Maybe Next Year — New Record', folder: 'System',
      name: fields.name, phone: fields.phone, email: fields.email,
      contactMethod: fields.contactMethod || '',
      message: (fields.name || 'Someone') + ' answered Maybe Next Year on their quote' +
               (fields.housePrice ? ' of $' + fields.housePrice : '') +
               ', so they have been added to All Customers as sitting this season out — ' +
               'that is what puts them on the Contact 2027 list to be asked again next year. ' +
               'They are NOT booked for anything: no customer number, no invoice, nothing in ' +
               'the warehouse, and they are on no route. Their address has no map pin yet ' +
               '(there is no lookup on this path) — opening them and pressing Save finds it. ' +
               'If they change their mind, switch their badge to Confirmed.',
      autoQueuedToWarehouse: false,
      needsReassign: false,
      createdAt: ts
    }));

  return newId;
}

/* --- quoteRespond ---------------------------------------------------------
 * Input: { quoteToken, action }  where action = 'approve' | 'decline' | 'maybe_next_year'
 *
 * Quote approval links have been failing silently from the public site because
 * the quotes collection is read/update restricted to staff. This runs the whole
 * flow server-side instead.
 */
const QUOTE_ACTION_TO_STATUS = { approve: 'approved', decline: 'declined', maybe_next_year: 'maybe_next_year', maybe: 'maybe_next_year' };
exports.quoteRespond = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const quoteToken = body.quoteToken ? String(body.quoteToken).trim() : '';
  const action = String(body.action || '').toLowerCase();

  if (!quoteToken) throw new HttpsError('invalid-argument', 'Missing quote token.');
  if (!QUOTE_ACTION_TO_STATUS[action]) {
    throw new HttpsError('invalid-argument', 'Unknown quote action.');
  }

  const snap = await db.collection('quotes')
    .where('quoteToken', '==', quoteToken).limit(1).get();
  if (snap.empty) throw new HttpsError('not-found', 'Quote not found.');

  const quoteId = snap.docs[0].id;
  const quoteData = snap.docs[0].data();

  const quoteUpdates = {
    approvalStatus: QUOTE_ACTION_TO_STATUS[action],
    approvalRespondedAt: admin.firestore.FieldValue.serverTimestamp()
  };
  /* A decline archives the card rather than leaving it sitting in the office's
     working list. Archived, not deleted - the address keeps its history, and
     there is a Restore button in admin if someone changes their mind. */
  if (action === 'decline') {
    quoteUpdates.quoteArchived = true;
    quoteUpdates.quoteArchivedAt = admin.firestore.FieldValue.serverTimestamp();
    quoteUpdates.quoteArchivedReason = 'Customer declined from their quote email';
  } else {
    /* Approving or choosing "maybe next year" un-archives. Without this, a
       customer who declined and then changed their mind stayed archived
       forever - the status said approved but the card still sat in
       Closed -> Archived instead of Ready to Convert. */
    quoteUpdates.quoteArchived = false;
    quoteUpdates.quoteArchivedReason = '';
    /* ⚠ AND THE DATE GOES WITH THEM (added 2026-08-29). Clearing the flag and the reason
       while leaving `quoteArchivedAt` standing left a restored quote reading as archived
       on a date AND not archived at the same time — two fields describing one state and
       disagreeing. Anything reading the date to decide how long a quote has been closed
       gets an answer about an archiving that was undone.
       ⚠ THE THREE ARE ONE FACT, so they are written together. That is the whole reason
       this was easy to miss: two of the three were cleared, which looks complete. */
    quoteUpdates.quoteArchivedAt = null;
  }
  await db.collection('quotes').doc(quoteId).update(quoteUpdates);

  /* A "maybe next year" from someone who is already a customer has to reach
     their customer record, not just the quote - otherwise they stay on the
     routes and the schedule for a season they already said no to. Quotes carry
     no link to jobAddresses, so the phone number is the only join available,
     and it is the same one the rest of the app matches on. */
  let pulledFromSeason = false;
  /* ⭐ A DECLINE REACHES THE CUSTOMER TOO (hole A, fixed 2026-08-21). It used to
     archive the quote and stop, so an existing member who declined kept
     rsvpStatus 'yes', was never recycled, stayed on the Yes sheet and stayed on
     any route already built — a crew drove to a house that had said no. */
  let declinedCustomer = false;
  /* ⭐ UNLESS IT IS AN ADD-ON, IN WHICH CASE THE SEASON IS NOT THE QUESTION
     (added 2026-08-21). Owner: "I don't want a decline on a garage to decline
     full quote just garage." See declineAddOnOnly. */
  let declinedAddOnOnly = false;
  if (action === 'decline') {
    if (quoteIsAddOn(quoteData)) {
      await declineAddOnOnly(quoteData, quoteId);
      declinedAddOnOnly = true;
    } else {
      const res = await declineAsksAboutLastYear(quoteData, quoteId);
      declinedCustomer = !!res.reached;
    }
  }

  /* ⭐ AND WHEN THERE IS NO RECORD TO PULL, ONE IS MADE — see
     createNextYearCustomerFromQuote. This is the half the owner was looking at:
     a lead answering from a quote email left no trace anywhere a maybe next year
     is looked for. */
  let createdCustomerId = null;
  if (action === 'maybe_next_year' || action === 'maybe') {
    try {
      /* ⚠ NOT findByPhone. This used to resolve the customer by phone alone —
         the shared-number trap: 17 numbers in the real book are shared and 14 of
         those are two different households, so it could pull the WRONG customer
         out of the season. quoteCustomerRef uses the explicit link first and
         ADDRESS plus contact as the fallback, which is what keeps a parent and a
         child apart. Same answer the approve and decline paths get. */
      const cust = await quoteCustomerRef(quoteData);
      if (cust) {
        await pullCustomerFromSeason(cust.id);
        pulledFromSeason = true;
      } else if (quoteLeadNeedsRecord(quoteData)) {
        /* ⚠ THE SAME PRESS TWICE MUST NOT MAKE TWO PEOPLE. The emailed button is
           one tap on a phone and it is tapped twice; the link also stays live in
           the inbox for months. nextYearCustomerId is the mark this path leaves,
           so a repeat finds the record it made last time and answers into it. */
        const already = String(quoteData.nextYearCustomerId || '');
        const existing = already
          ? await db.collection('jobAddresses').doc(already).get()
          : null;
        if (existing && existing.exists) {
          /* Still theirs, still sitting out — but re-answer it rather than doing
             nothing, so a record the office had toggled back to Confirmed
             honours the answer the customer has just given again. */
          await pullCustomerFromSeason(existing.id);
          pulledFromSeason = true;
          createdCustomerId = existing.id;
        } else {
          createdCustomerId = await createNextYearCustomerFromQuote(quoteId, quoteData);
          /* ⚠ CREATED IS NOT PULLED. It is written into the sitting-out state at
             birth and is on no route to be swept off, so claiming the pull would be
             claiming something that did not happen. But a create that FAILED must
             not pass silently either — tryFirestore has already logged it, and this
             is what puts it in front of the office. */
          if (!createdCustomerId) {
            await flagQuoteFollowUp(quoteId, ['they chose Maybe Next Year and are ' +
              'not one of our customers yet, so a record was going to be made for ' +
              'them \u2014 it could NOT be written. Nobody will be asked again next ' +
              'year unless you add them by hand']);
          }
        }
      }
    } catch (err) {
      /* Never let this sink the customer's answer - the quote is already
         recorded, and the office can pull them off by hand. ⚠ BUT SAY SO: until
         2026-08-21 this was the console line and nothing else, so a member who
         chose "maybe next year" could stay on the routes for a season they had
         declined with nobody any the wiser. */
      console.error('[HU] maybe-next-year customer update failed:', err);
      await flagQuoteFollowUp(quoteId, ['they chose Maybe Next Year but their ' +
        'record could NOT be updated — they may still be scheduled and on a ' +
        'route for a season they have said no to']);
    }
  }

  if (action === 'approve' && quoteData.jobAddressId) {
    try {
      await db.collection('jobAddresses').doc(quoteData.jobAddressId)
        .update({ quoteDetailQuoteId: quoteId });
    } catch (err) {
      console.error('[HU] quoteDetailQuoteId write failed:', err);
    }
  }

  /* --- Is this quote for somebody who is ALREADY one of our members? -------
   * A member who approves does NOT want the new-customer install-details form:
   * we already hold their colours, their wire, their timer and their notes,
   * and re-collecting it invites a second build of a house that already has
   * lights. They get "anything changing this year?" instead (index.html).
   *
   * ⚠ THE LINK MUST BE AN EXPLICIT ONE, NEVER A PHONE MATCH. The obvious
   * implementation looks up quoteData.phone in jobAddresses -- and it is
   * wrong, because a phone number is not one household here. 17 numbers in
   * the real book are shared and 14 of those are genuinely two houses (a
   * parent paying for a child's place). A brand-new house quoted against a
   * parent's phone would be told it is already a member and would never be
   * asked for its install details at all. So only two things count:
   *   convertedToCustomerAt -- this very quote has already been made into a
   *     customer. Staff-only: firestore.rules forbids a public create from
   *     setting it. This is the owner's "once they are created" case.
   *   existingCustomerId    -- a re-quote raised against a live customer, by
   *     the portal or the office, and the record still has to exist.
   *
   * ⚠ AND IT NEVER RETURNS A portalToken. A quoteToken is generated in the
   * visitor's own browser, so anyone able to submit the public quote form
   * knows one; upgrading it into a customer credential is the exact account
   * takeover that was closed in portalLookup on 2026-08-14. All that goes
   * back is a yes/no and the contact the quote itself already carries, so the
   * page can fill in the sign-in box. Signing in is still last-name checked
   * and still rate limited.
   * ---------------------------------------------------------------------- */
  /* --- What the "fill it out fresh" form is allowed to start from ----------
   * Owner, 2026-08-21: a re-quoted member should be able to choose between
   * keeping what we hold and going through the form again. Going through it
   * again is only worth anything if it starts from their current answers -
   * otherwise it is a re-typing exercise and half of it comes back blank.
   *
   * ⚠ THE GATE CODE AND THE HOUSE NOTES ARE DELIBERATELY NOT IN HERE.
   * A quoteToken is generated in the visitor's own browser when the public quote
   * form is submitted, so possessing one proves nothing about who you are - the
   * same reason this function has never returned a portalToken. A gate code is
   * the one field on the record that opens a physical gate, and the house notes
   * routinely carry one in free text ("gate code 1234, dog in back"). Neither
   * travels. index.html leaves both boxes empty and says an empty box keeps what
   * we already have; admin.html will not overwrite a field the customer left
   * blank. Nothing here is worth more to a stranger than the colour of somebody's
   * Christmas lights.
   * ---------------------------------------------------------------------- */
  const memberPrefill = (data) => {
    const m = data || {};
    const str = (v, max) => String(v == null ? '' : v).slice(0, max || 200);
    return {
      lightColors: Array.isArray(m.lightColors) ? m.lightColors.slice(0, 20).map(c => str(c, 40)) : [],
      lightsDescription: str(m.lightsDescription, 400),
      wireColor: str(m.wireColor, 40),
      outletTimer: str(m.outletTimer, 10),
      specificOutlet: str(m.specificOutlet, 10),
      specificOutletNotes: str(m.specificOutletNotes, 500),
      installPreference: str(m.installPreference, 60),
      wantsMailedInvoice: m.wantsMailedInvoice === true
    };
  };
  let alreadyMember = false;
  /* The record itself when we know WHICH customer — needed to mark them in for
     the season below. Null is normal: a converted quote can say "this became a
     customer" without saying who. */
  let memberRef = null;
  if (action === 'approve') {
    try {
      /* ⭐ THE SAME "which customer is this quote about" ANSWER the decline and
         maybe-next-year paths use — see quoteCustomerRef. It is the explicit link
         first, then ADDRESS plus contact on a priced quote, and never phone alone.
         This used to be written out here in full; three copies of one rule about
         which household a decision lands on is how one of them starts recycling
         the wrong person's lights.

         ⚠ alreadyMember IS STILL WIDER THAN memberRef, deliberately.
         convertedToCustomerAt says "this quote HAS been made into a customer"
         without saying which one, and that is enough to stop showing somebody the
         new-customer form even when the record cannot be named. So the flag reads
         from both; only the RECORD comes from the shared rule. */
      memberRef = await quoteCustomerRef(quoteData);
      alreadyMember = !!memberRef || !!quoteData.convertedToCustomerAt;
    } catch (err) {
      /* Never let this sink the approval - it is already recorded above. A
         member who wrongly gets the details form can still fill it in; a
         customer whose approval failed has to ring the office. */
      console.error('[HU] existing-member check failed:', err);
      alreadyMember = false;
    }
  }

  /* ⭐ APPROVING IS SAYING YES TO THE SEASON. A returning member who approved
     their re-quote had agreed to the price, but rsvpStatus stayed blank — so
     they still read as "pending" and got chased by an RSVP email asking them to
     confirm a season they had just confirmed. Owner asked for that to stop.

     ⚠ ONLY WHEN NOBODY HAS ANSWERED. A recorded “no” or “back next year” is a
     deliberate answer, and quietly flipping it to yes would put somebody back
     on a route they had cancelled — and leave needsLightRecycle set behind
     them, so the record would say two opposite things at once. An explicit
     answer always outranks one inferred from a price.

     ⭐ “UNANSWERED” COUNTS AS NOBODY HAVING ANSWERED (added 2026-08-20, when that
     status arrived). It is not a reply — it means we asked and they have not got
     back to us, and right before an RSVP round every single customer is moved to
     it. A blank-only test would therefore have stopped marking ANYONE from the
     first reset onwards, and the symptom would be the exact complaint this code
     was written to fix: members chased for a season they had just paid to join.

     ⚠ AND ONLY FOR SOMEBODY WHO IS ALREADY A CUSTOMER. A new lead has no
     season to be in yet; they become one when the office converts them.

     ⚠ Best-effort, like every other write in this function: the approval is
     already recorded, and failing it here would make the customer ring up
     about a price they successfully accepted. */
  /* ⭐ APPROVING A QUOTE IS A YES, EVEN OVER A RECORDED NO (changed 2026-08-22).
     Owner, asked which way she wanted it and told the trade: "go with option 2."

     ⚠ THIS REVERSES THE 2026-08-19 RULE and the old reasoning is kept so nobody
     restores it by accident: a recorded "no" was treated as a DELIBERATE answer that
     outranked one inferred from a price, because a re-quote can be sent to somebody
     who has already said no — to correct a figure, or to price them for next year —
     and reading that approval as "I am back in" puts them on a crew day when all they
     agreed to was the number. That is still the cost. It was put to her in those terms
     and she chose it, because in practice a re-quote goes to somebody she is trying to
     bring back, and the alternative is her flipping every one of them by hand.

     ⚠ THE LATEST ANSWER STILL WINS. This is one more way to say yes, not a lock: a no
     that arrives afterwards, through the link or the office, is a later answer and
     overrides it. She asked that specifically.

     ⚠ AND IT DOES THE WHOLE JOB. seasonYesUpdates cancels a queued recycle and
     re-queues a build if the recycle already happened — the old blank-only branch set
     the status alone, which was safe only BECAUSE it never ran for somebody who had
     said no. Now that it does, writing the status by itself would leave them in the
     season and queued to have their lights pulled apart at the same time, which is
     exactly what the 2026-08-19 note warned about. */
  if (action === 'approve' && memberRef) {
    /* ⚠ AND THE RSVP RESET SWEEP IS WHY THE BADGE HAS TO BE CLEARED HERE TOO, not
       only for a blank status: that sweep deliberately leaves maybeNextYear standing
       while setting everyone to 'unanswered', so somebody who sat last season out can
       reach this line still carrying it — and would be kept off the Yes sheet by the
       very approval that put them back in. seasonYesUpdates clears it. */
    try {
      await db.collection('jobAddresses').doc(memberRef.id)
        .update(seasonYesUpdates(memberRef.data || {}, () => admin.firestore.FieldValue.serverTimestamp()));
    } catch (err) {
      console.error('[HU] marking approver as in for the season failed:', err);
    }
  }

  /* ⭐ THE SECOND DOOR INTO A YES, AND IT MADE THE SAME PROMISE (2026-09-01).
     Approving IS a yes for an existing member — the block just above writes
     seasonYesUpdates — so RS-24 holds them out of the season on the money exactly
     as it does an RSVP yes, while all three of this page's confirmations ended on
     some form of "we'll be in touch to get you scheduled".
     ⚠ ONLY WHEN WE KNOW WHICH MEMBER. `alreadyMember` is deliberately wider than
     `memberRef` — a quote can say "this became a customer" without saying who — and
     a debt cannot be looked up for somebody we cannot identify. That case reports
     nought and keeps the original wording, which is this helper's fail-safe anyway.
     ⚠ AND ONLY ON AN APPROVE. A decline is not being scheduled either way, and
     telling somebody who just said no that they owe money is a chase. */
  const approverOwes = (action === 'approve' && memberRef)
    ? await arrearsForCustomer(memberRef.data || {})
    : { outstanding: 0, season: '' };

  return {
    ok: true,
    action: action,
    quotedPrice: quoteData.quotedPrice || 0,
    /* See arrearsForCustomer. Nought for anybody clear, and for anybody we cannot
       identify — so the page's existing wording is what a reader sees unless there
       is a debt we can actually prove. */
    arrearsOutstanding: approverOwes.outstanding,
    arrearsSeason: approverOwes.season,
    /* The page needs to know WHICH quote it just approved so it can open the
       detail form against it. Without this the approval was recorded and the
       customer was left looking at an empty page. Nothing sensitive: the id
       is useless without the token they already hold. */
    quoteId: quoteId,
    name: quoteData.name || '',
    formCompleted: !!quoteData.formCompleted,
    /* See the block above. A boolean, plus the contact already written on this
       quote so the portal sign-in box can be filled in - never a token. */
    alreadyMember: alreadyMember,
    memberContact: alreadyMember
      ? (quoteData.email || quoteData.phone || '')
      : '',
    /* Null when we know they are a member but not WHICH member - the
       convertedToCustomerAt path can say one without the other. The form still
       opens in that case, just empty, which is no worse than before it existed. */
    memberDetails: (alreadyMember && memberRef) ? memberPrefill(memberRef.data) : null,
    /* ⭐ SO THE PAGE CAN SAY THE RIGHT THING. The stock decline message is a
       warm goodbye — "no hard feelings, merry Christmas" — which is exactly
       wrong for somebody who has just turned down a garage and is still having
       their house lit next week. The page reads this to pick its wording; the
       DECISION was made above, from the quote's own requoteKind. */
    addOnOnly: declinedAddOnOnly
  };
});

/* --- quoteSaveDetails -----------------------------------------------------
 * The detail form used to write straight to Firestore from the customer's
 * browser. The rules only allow an UPDATE to a quote when request.auth is set,
 * and a customer holding a quote token is not signed in - so every submission
 * was denied. This does the write server-side after checking the token, the
 * same way quoteRespond does.
 *
 * Input:  { quoteToken, details:{...} }
 * Output: { ok: true }
 * ------------------------------------------------------------------------- */
/* ⭐ A MEMBER WHO SAYS NOTHING IS CHANGING (added 2026-08-31, QT-21). Addie:
 * "as long as they kept details the same that should just be put in schedule after
 * we price them".
 *
 * ⚠ THE CARD USED TO STICK IN AWAITING RESPONSE FOR EVER. An existing member is
 * deliberately never shown the install-details form — they get "anything changing
 * this year?" and then "Perfect, you're all set" — so formCompleted was never set,
 * and quoteStage only leaves Awaiting Response on approved AND (formCompleted OR
 * approvedByOffice). Nothing marked them done, so the office had to press Mark
 * Approved by hand on every re-quote a member approved.
 *
 * ⚠ IT IS ITS OWN FIELD, NOT A FAKED formCompleted. That field means the customer
 * filled the form in, and writing it when they did not would make Ready to Convert
 * lie about where the details came from — the office reads that folder expecting
 * answers a customer typed. This says exactly what happened: they were asked, and
 * they said nothing is changing.
 *
 * ⚠ AND IT NEVER TOUCHES THE HOUSE. Nothing is changing is the whole claim, so it
 * writes no colours, no wire, no timer, and queues no build. A member who DOES want
 * a change takes the other button and goes to their portal, which raises its own
 * re-quote and its own warehouse work. */
exports.quoteMemberKeptDetails = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const quoteToken = body.quoteToken ? String(body.quoteToken).trim() : '';
  if (!quoteToken) throw new HttpsError('invalid-argument', 'Missing quote token.');

  const snap = await db.collection('quotes')
    .where('quoteToken', '==', quoteToken).limit(1).get();
  if (snap.empty) throw new HttpsError('not-found', 'Quote not found.');

  const quoteId = snap.docs[0].id;
  const quoteData = snap.docs[0].data();
  /* ⚠ ONLY ON AN APPROVED QUOTE. This is reached from the screen that follows an
     approval, but the token is generated in the visitor's own browser, so it proves
     nothing on its own — the same reasoning that keeps a portalToken out of
     quoteRespond. Without an approval there is nothing to settle. */
  if ((quoteData.approvalStatus || 'pending') !== 'approved') {
    throw new HttpsError('failed-precondition', 'That quote has not been approved.');
  }

  await db.collection('quotes').doc(quoteId).update({
    memberKeptDetails: true,
    memberKeptDetailsAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true };
});

/* ⛔ ONLY THE TWO REAL COLOURS, AND NEVER ON TRUST ([[OPT-22]], 2026-09-18). The browser
   has its own copy of this rule (`qdWireChoice` in index.html) so the radio it posts is
   already one of three values — but this is a PUBLIC callable reached with nothing but a
   quote token, so the browser's answer is a suggestion and this is the decision. Anything
   that is not White or Green, the word 'Any' included, comes back empty and the caller
   writes no field at all.
   ⚠ PAIRED WITH `qdWireChoice`, and wire-pick.test.js compares the two: two copies of one
   rule is how a colour the office cannot save reaches a quote. */
function quoteWireChoiceServer(v) {
  const w = String(v == null ? '' : v).trim();
  return (w === 'White' || w === 'Green') ? w : '';
}

exports.quoteSaveDetails = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const quoteToken = body.quoteToken ? String(body.quoteToken).trim() : '';
  const details = body.details || {};
  if (!quoteToken) throw new HttpsError('invalid-argument', 'Missing quote token.');

  const snap = await db.collection('quotes')
    .where('quoteToken', '==', quoteToken).limit(1).get();
  if (snap.empty) throw new HttpsError('not-found', 'Quote not found.');

  const quoteId = snap.docs[0].id;
  const str = (v, max) => String(v == null ? '' : v).slice(0, max || 500);
  const yesNo = v => (String(v) === 'Yes' ? 'Yes' : 'No');

  /* Only the fields the form is allowed to set, each trimmed to a sane length.
     Nothing here can touch price, status or approval. */
  const colors = Array.isArray(details.lightColors)
    ? details.lightColors.slice(0, 20).map(c => str(c, 40))
    : [];
  if (!colors.length) throw new HttpsError('invalid-argument', 'Please choose at least one light color.');

  const specific = yesNo(details.specificOutlet);
  /* ⚠ SANITIZED ONCE, ABOVE THE WRITE, because the count is its LENGTH — reading it twice
     could hand the two fields different answers. Same rule the portal applies. */
  const qdSides = sanitizeSideNames(details.houseSidesList);
  /* ⚠ BUILT AS AN OBJECT AND WRITTEN BELOW, which is the wire colour's doing ([[OPT-22]],
     the parallel one): "Any" has to add NO KEY AT ALL rather than a blank, and a key can
     only be left out of an object that exists before the write. The sides above are
     unaffected either way — they are always written, because the form refuses a submit
     with nothing ticked. */
  const quoteUpdate = {
    lightColors: colors,
    lightsDescription: str(details.lightsDescription, 400),
    /* ⭐ THE WIRE COLOUR IS WRITTEN HERE AGAIN ([[OPT-22]], 2026-09-18), and this is the
       path that matters: the emailed-link route is the common one, so a field left off
       this whitelist is dropped in silence and the answer is lost with nothing wrong on
       screen — which is what happened to houseSides once already.
       ⛔ BUT NOT AS A DEFAULT, AND NOT AS A BLANK. See quoteWireChoiceServer below: "Any"
       adds no key at all, so it can neither invent a colour (the [[OPT-12]] fault) nor
       erase one a re-quote prefilled off the member's own record (memberPrefill copies
       `wireColor` onto the quote). Added after this object, only when picked. */
    outletTimer: yesNo(details.outletTimer),
    specificOutlet: specific,
    specificOutletNotes: specific === 'Yes' ? str(details.specificOutletNotes, 500) : '',
    notes: str(details.notes, 1500),
    gateCode: str(details.gateCode, 60),
    installPreference: str(details.installPreference, 60) || 'Normal Schedule',
    /* ⭐ THE SIDE COUNT MOVED ONTO THIS FORM (2026-09-03), so it has to be on the
       whitelist or the emailed-link path — which is the common one — silently drops it
       and the answer is lost with nothing going wrong on screen.
       ⚠ CLAMPED HERE TOO, never trusted from the browser. Same 1-4 as portalSideCount,
       and anything unreadable becomes 1 rather than 0 or NaN: a side count of zero
       would price a house with no roofline. */
    houseSides: qdSides.length || Math.min(4, Math.max(1, parseInt(details.houseSides, 10) || 1)),
    /* ⭐ AND WHICH SIDES, BY NAME ([[OPT-23]], 2026-09-18). Addie: "on quotes/Requotes can
       we make front, left, right, back multiple optional choose."
       ⛔ IT HAD TO JOIN THIS WHITELIST OR IT WOULD BE LOST IN SILENCE — the warning three
       lines up is the same one, and the emailed-link path that goes through this function
       is the COMMON one. The browser would have sent the names, this update would have
       dropped them, and nothing on any screen would have said so.
       ⚠ THE LIST WINS THE COUNT when it has anything in it, exactly as portalSave decides
       it: the names are what a person ticked box by box, so they are what says how many.
       The old clamp stays as the fall-back for a quote raised before this change and for a
       request that sends a count and no names — never 0, because a house with no roofline
       cannot be priced. */
    houseSidesList: qdSides.length ? qdSides : admin.firestore.FieldValue.delete(),
    wantsMailedInvoice: details.wantsMailedInvoice === true,
    formCompleted: true,
    formCompletedAt: admin.firestore.FieldValue.serverTimestamp(),
    /* Somebody who has just filled in their colours is plainly not archived,
       whatever happened earlier. */
    quoteArchived: false,
    quoteArchivedReason: ''
  };
  /* ⛔ THE KEY IS ABSENT UNLESS THEY PICKED A COLOUR ([[OPT-22]]). Two different harms,
     one line: writing 'Any' invents a cord nobody chose ([[OPT-12]]'s fault), and writing
     '' erases one a re-quote prefilled off the member's own record. Absent does neither,
     and a quote that carries none is exactly what "Check lights" reads. */
  const quoteWire = quoteWireChoiceServer(details.wireColor);
  if (quoteWire) quoteUpdate.wireColor = quoteWire;
  await db.collection('quotes').doc(quoteId).update(quoteUpdate);

  return { ok: true };
});

/* --- publicQuoteLookup ----------------------------------------------------
 * The quotes collection is create-only for the public site: anyone may submit
 * a quote request, but reads require auth. index.html was still reading it
 * directly in two places, and both reads were failing with permission-denied.
 * Because those reads sat behind .catch() blocks that showed the generic
 * "we couldn't find your account" message, the failure was invisible — the
 * email sign-in path and the quote review card had simply stopped working.
 *
 * This returns ONLY the quotes matching the phone or email supplied. The old
 * client code downloaded the entire collection and filtered in the browser.
 *
 * Deliberately NOT rate limited. Every caller has already passed through
 * portalLookup's limiter on the guessable phone/email + last name path, and
 * tryShowQuoteReview re-runs on every portal load for customers who have a
 * quote but no invoice yet — limiting here would lock those customers out of
 * their own portal after a few refreshes.
 *
 * Input:  { phone } or { email }
 * Output: { quotes: [ { id, data } ] }
 * ------------------------------------------------------------------------- */

// Fields the public quote card needs. Anything else on a quote — internal
// pricing notes, staff comments, measurements — stays on the server.
const QUOTE_READ_FIELDS = [
  'name', 'phone', 'email', 'address', 'houseAreas', 'lightColors',
  'installPreference', 'quotedPrice', 'approvalStatus', 'formCompleted',
  'quoteToken'
];

function sanitizeQuote(data) {
  const out = {};
  QUOTE_READ_FIELDS.forEach(function (f) {
    if (data[f] !== undefined) out[f] = data[f];
  });
  return out;
}

exports.publicQuoteLookup = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const phone = digitsOnly(body.phone);
  const email = body.email ? String(body.email).toLowerCase().trim() : '';

  if (!phone && !email) {
    throw new HttpsError('invalid-argument', 'No lookup information provided.');
  }

  const all = await db.collection('quotes').get();
  const out = [];
  all.forEach(function (d) {
    const data = d.data();
    if (phone) {
      if (digitsOnly(data.phone) !== phone) return;
    } else {
      const e = data.email;
      if (!e || String(e).toLowerCase().trim() !== email) return;
    }
    out.push({ id: d.id, data: sanitizeQuote(data), _raw: data, _ref: d.ref });
  });

  /* A quote made before tokens existed has none to hand back, and the detail
     form needs one to save through - without it the customer's write goes
     straight to Firestore and is refused. Mint one here so every route into
     the form has something to prove who they are. */
  for (const entry of out) {
    if (!entry.data.quoteToken) {
      const fresh = generatePortalToken();
      try {
        await entry._ref.update({ quoteToken: fresh });
        entry.data.quoteToken = fresh;
      } catch (err) {
        // Leave it; the form will report a clear error rather than failing oddly.
      }
    }
    delete entry._raw;
    delete entry._ref;
  }
  return { quotes: out };
});

/* --- publicConfig ---------------------------------------------------------
 * settings/emailjs is staff-only, so the public site's read of it was being
 * denied. emailjsSettings stayed null, notifyBusinessOfMessage returned early
 * every time, and no notification email was ever sent when a customer used
 * the contact form or requested a quote. The messages themselves always saved
 * correctly — only the heads-up email was lost.
 *
 * Returns only the three public-safe EmailJS identifiers. The privateKey
 * (EmailJS "Access Token") is what sendNightlyInvoices uses to send mail
 * unattended, and it is never included here.
 *
 * Output: { serviceId, notifyTemplateId, publicKey }
 * ------------------------------------------------------------------------- */
/* ⭐ IS THIS REFERRAL LINK ONE SOMEBODY ACTUALLY HOLDS? ([[REF-41]], Q-032 option 2).
 *
 * Addie, 2026-09-12: "we need to make sure referals are getting there 30 dollar
 * installation fee waived since that is what we promised them." The waiver itself has
 * worked since REF-25 and is guarded by Suite 312. What was missing is the BANNER on the
 * page the friend lands on — one line, "Your $30 installation fee is waived" — and it was
 * deliberately not built, because nothing in a browser can tell a real token from an
 * invented one. `/r/anything` typed into the address bar reaches the quote form exactly
 * like a real link, and a link Start New Season has rotated away is DELIBERATELY still
 * charged ([[REF-25]], her own ruling). Either way the page would promise a waiver the
 * office then charges — a written promise broken, at the moment a stranger is deciding
 * whether to become a customer.
 *
 * ⛔ IT ANSWERS ONE BOOLEAN AND NAMES NOBODY. `referralHolderFor` in admin.html resolves a
 * token against the loaded customer book, which the public site does not have and must
 * never have. Returning the referrer — a name, an id, even a house — would turn this into
 * a way to read the customer book one token at a time. `{ waived }` is the whole answer.
 *
 * ⛔ AND IT ASKS THE SAME QUESTION THE MONEY ASKS, which is the only reason the banner can
 * be trusted. `quoteChargesSetupFee` waives on `holder.current` — the token IS the one on
 * that customer's record right now. A rotated token lives in `referralTokensPast` and is
 * NOT queried here, so last season's link answers false on both sides. If those two ever
 * disagree the banner becomes the broken promise it was written to prevent.
 *
 * ⚠ RATE LIMITED, AND NOT FOR THE REASON THE SIGN-IN ONE IS. The note above checkRateLimit
 * says token links are not limited because "a 20-character random token can't be brute
 * forced" — true of `generatePortalToken` (20 chars of 36, ~2^103). A REFERRAL token is
 * `generateReferralToken`: EIGHT characters of 32, about 2^40. Guessing one of ~960 live
 * tokens is still a one-in-a-billion shot per try and wins only $30 off a quote the office
 * reviews by hand — but an unauthenticated endpoint that answers yes/no about a secret
 * should not be free to ask at machine speed, and 2^40 is not 2^103. Keyed on the CALLER,
 * never on the token: keyed on the token an attacker simply tries a different one and every
 * guess gets a fresh counter, which is a limiter that limits nothing.
 *
 * ⚠ IT NEVER THROWS AT THE PAGE. Every failure — a missing token, a refused read, the limit
 * reached — answers `{ waived: false }`, which draws no banner. Q-032 settled that the two
 * errors are not symmetric: a banner that fails to appear for a genuine referral costs
 * nothing, because the quote card waives the fee either way. An error on screen, on the
 * page whose whole job is turning a stranger into a customer, costs real money.
 *
 * ⚠ AND THE TOKENS ARE MINTED WITH Math.random(), WHICH IS NOT A CSPRNG. Said here rather
 * than fixed: changing how they are generated is its own change, it cannot help the ~960
 * already issued, and this endpoint does not make it worse. */
exports.referralWaiverCheck = onCall({ cors: true }, async (request) => {
  const token = String((request.data || {}).token || '').trim().slice(0, 64);
  if (!token) return { waived: false };
  try {
    /* request.rawRequest is the underlying express request; its ip is what the caller
       looks like from here. No ip (a shape we have not seen) shares one bucket rather
       than skipping the limit — the safe direction for a public endpoint. */
    const who = (request.rawRequest && request.rawRequest.ip) || 'noip';
    await checkRateLimit('refcheck_' + who, {
      max: REFERRAL_CHECK_MAX,
      windowMs: REFERRAL_CHECK_WINDOW_MS,
      message: 'Too many checks. Please wait a few minutes.'
    });
    const snap = await db.collection('jobAddresses')
      .where('referralToken', '==', token).limit(1).get();
    return { waived: !snap.empty };
  } catch (err) {
    /* Logged, never surfaced — "nothing should fail quietly" pointing inward. The caller
       gets the same no-banner answer a made-up token gets, which is what it should see. */
    console.error('[HU] referral waiver check failed', err);
    return { waived: false };
  }
});

exports.publicConfig = onCall({ cors: true }, async (request) => {
  const snap = await db.collection('settings').doc('emailjs').get();
  if (!snap.exists) return { configured: false };
  const data = snap.data() || {};
  return {
    configured: !!(data.serviceId && data.notifyTemplateId && data.publicKey),
    serviceId: data.serviceId || '',
    notifyTemplateId: data.notifyTemplateId || '',
    publicKey: data.publicKey || ''
  };
});

/* --- cloudinarySignature ---------------------------------------------------
 * The public quote form has no Cloudinary code at all today — photos are
 * added by hand on the admin quote card. admin.html's own upload uses an
 * UNSIGNED preset (CLOUDINARY_PRESET), which is fine there because the preset
 * name only ever ships inside the staff-only admin bundle. Putting that same
 * preset in index.html's public source would let anyone POST arbitrary files
 * into the account forever, from outside this app entirely.
 *
 * So the public form uses a SIGNED upload instead: the browser asks this
 * function for a one-time timestamp + signature, then uploads straight to
 * Cloudinary with them. The API secret never leaves the server; only a
 * signature (a SHA-1 hash) does, and it's only valid for this one upload.
 *
 * Deliberately un-gated by any quote token: a customer picks photos WHILE
 * filling out the form, before any `quotes` document (and so any token)
 * exists. Nothing sensitive is returned here — the signature is worthless
 * without also knowing which timestamp it was issued for, which travels
 * with it, and Cloudinary itself is what actually enforces it.
 *
 * Output: { timestamp, signature, apiKey, cloudName }
 * ------------------------------------------------------------------------- */
exports.cloudinarySignature = onCall(
  { cors: true, secrets: [CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET] },
  async (request) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const secret = CLOUDINARY_API_SECRET.value();
    // Cloudinary's signing rule: sort every param except file/api_key/
    // cloud_name/resource_type, join as key=value&key=value, append the API
    // secret, SHA-1 the result. We only send `timestamp`, so there's exactly
    // one param to sign.
    const signature = crypto
      .createHash('sha1')
      .update('timestamp=' + timestamp + secret)
      .digest('hex');
    return {
      timestamp,
      signature,
      apiKey: CLOUDINARY_API_KEY.value(),
      cloudName: CLOUDINARY_CLOUD_NAME
    };
  }
);

/* ⭐ THE FIX PHOTO IS DESTROYED WHEN THE FIX IS DONE (Job 4, 2026-08-21).
 * Owner: "we want the picture destroyed on the spot. There is no need for it
 * after we fix the house."
 *
 * ⚠ CLEARING fixPhotoUrl WAS NEVER DELETING ANYTHING. Two paths already blanked
 * the field, which only forgets the address — the image stays on Cloudinary for
 * ever, and Cloudinary URLs are public and unguessable-but-permanent. A photo
 * of somebody's house, with nothing left in the app pointing at it, is the
 * worst of both: still out there, and no longer visible to the office.
 *
 * ⚠ IT HAS TO BE SERVER-SIDE. Destroying needs the API secret in the signature,
 * and a secret in admin.html is a secret published to anybody who opens the
 * page. That is why this is a callable and not four lines in the browser.
 *
 * ⚠ AND IT ONLY EVER DESTROYS OUR OWN. cloudinaryPublicId refuses any URL that
 * is not res.cloudinary.com/<our cloud>/image/upload/, so a caller cannot hand
 * it somebody else's asset — and the caller never names a public_id directly,
 * only a URL we then parse. */
function cloudinaryPublicId(rawUrl) {
  const url = String(rawUrl == null ? '' : rawUrl).trim();
  const marker = 'res.cloudinary.com/' + CLOUDINARY_CLOUD_NAME + '/image/upload/';
  const at = url.indexOf(marker);
  if (at === -1) return '';
  let rest = url.slice(at + marker.length);
  /* Strip the transformation segment cloudThumb inserts (w_440,c_limit,...) and
     the version segment (v1712345678). Both are optional and neither is part of
     the public_id. */
  const parts = rest.split('/').filter(Boolean);
  while (parts.length > 1 && (/^[a-z]+_[^/]*$/.test(parts[0]) || /^v\d+$/.test(parts[0]))) {
    parts.shift();
  }
  rest = parts.join('/');
  if (!rest) return '';
  /* The public_id keeps its folder but loses the file extension. A query string
     or fragment is not part of it either. */
  rest = rest.split('?')[0].split('#')[0];
  const dot = rest.lastIndexOf('.');
  if (dot > 0) rest = rest.slice(0, dot);
  /* ⚠ A public_id with a .. in it could reach outside the folder it names.
     Nothing we upload produces one; refuse it rather than reason about it. */
  if (!rest || rest.indexOf('..') !== -1) return '';
  /* ⚠ AND A LEFTOVER VERSION OR TRANSFORMATION SEGMENT IS NOT A FILENAME. The
     loop above only strips while something follows, so a URL ending at
     .../upload/v1/ comes out as the public_id "v1" — which would destroy a real
     asset if one were ever named that. There is no filename here; refuse.
     Caught by Suite 140, not by reasoning. */
  if (/^v\d+$/.test(rest) || /^[a-z]+_[^/]*$/.test(rest)) return '';
  return rest;
}

exports.destroyFixPhoto = onCall(
  { cors: true, secrets: [CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET] },
  async (request) => {
    /* ⚠ STAFF ONLY. Every other Cloudinary-touching callable here is a signing
       helper that hands out an upload token; this one DESTROYS, so it is the
       one that must never be reachable without a login. */
    if (!request.auth) {
      throw new HttpsError('permission-denied', 'Sign in first.');
    }
    const publicId = cloudinaryPublicId((request.data || {}).url);
    /* Not one of ours, or not a Cloudinary URL at all. Not an error — the
       caller passes whatever was on the record, and a blank or an external
       link simply means there is nothing of ours to delete. */
    if (!publicId) return { ok: true, destroyed: false, reason: 'not-ours' };

    const timestamp = Math.floor(Date.now() / 1000);
    const secret = CLOUDINARY_API_SECRET.value();
    /* Cloudinary's signing rule, same as cloudinarySignature above: every
       param except file/api_key/cloud_name/resource_type, sorted, joined as
       key=value&key=value, then the secret, then SHA-1. Here that is
       public_id then timestamp — alphabetical. */
    const signature = crypto.createHash('sha1')
      .update('public_id=' + publicId + '&timestamp=' + timestamp + secret)
      .digest('hex');

    const form = new URLSearchParams();
    form.set('public_id', publicId);
    form.set('timestamp', String(timestamp));
    form.set('api_key', CLOUDINARY_API_KEY.value());
    form.set('signature', signature);

    try {
      const res = await fetch(
        'https://api.cloudinary.com/v1_1/' + CLOUDINARY_CLOUD_NAME + '/image/destroy',
        { method: 'POST', body: form });
      const body = await res.json().catch(() => ({}));
      /* ⚠ "not found" IS SUCCESS. The asset is gone, which is all the caller
         wanted; treating it as a failure would leave the URL on the record for
         ever, pointing at nothing. */
      const result = String(body && body.result || '');
      const gone = result === 'ok' || result === 'not found';
      if (!gone) console.error('[HU] cloudinary destroy refused:', result, body);
      return { ok: gone, destroyed: result === 'ok', result: result || 'no-answer' };
    } catch (err) {
      console.error('[HU] cloudinary destroy failed:', err);
      return { ok: false, destroyed: false, result: 'error' };
    }
  }
);

/* --- portalInvoice --------------------------------------------------------
 * The last direct Firestore read the public site did. invoices carried
 * `allow read: if true` purely to support it, which meant every invoice in
 * the business — names, addresses, amounts owed, payment status — was
 * readable by anyone. Invoice doc IDs are phone numbers, so they were
 * guessable too, and the collection-level read allowed listing them all.
 *
 * Authorization mirrors portalLookup exactly, so customer-facing behaviour
 * is unchanged:
 *   - a portalToken proves identity outright (came from their own email)
 *   - otherwise the typed last name must match the invoice's stored name,
 *     rate limited the same way the sign-in form is
 *
 * Returns { found: false } for a missing invoice AND for a failed
 * authorization. The caller already falls through to the quote card when no
 * invoice exists, so this keeps that path working — and it avoids confirming
 * to a guesser that a given phone number has an invoice at all.
 *
 * Input:  { key, token }  or  { key, lastName }
 * Output: { found, record }
 * ------------------------------------------------------------------------- */

// Only the fields the invoice card renders. Internal costing, crew notes and
// anything else on the invoice document stay on the server.
/* ⚠ Anything added here is sent to the customer's browser. Keep it to what the
   invoice card actually renders — internal costing, crew notes and everything
   else on the invoice document stay on the server.

   lastPaymentAt / lastPaymentMethod were written by the payment paths from the
   start and never whitelisted, so "did you get my payment?" could not be
   answered on screen even though the answer was sitting on the record. They
   are only ever a date and one of a few words ('paypal', 'venmo', 'manual') —
   nothing about how the payment was taken. */
const INVOICE_READ_FIELDS = ['name', 'phone', 'email', 'install', 'removal', 'deposit', 'credits', 'creditNotes', 'changeFees', 'changeFeeNotes',
  'lastPaymentAt', 'lastPaymentMethod'];

function sanitizeInvoice(data) {
  const out = {};
  INVOICE_READ_FIELDS.forEach(function (f) {
    if (data[f] !== undefined) out[f] = data[f];
  });
  return out;
}

/* ⭐ A HOUSE ON SOMEBODY ELSE'S ACCOUNT SEES ITS OWN HOUSE, AND ONLY THAT (2026-12-11,
   [[MON-91]]). Addie: "if there account is attached to another account they can get in to
   just pay for there house but not see everyone elses info".

   Until now a house joined to a payer by Bill To signed in under its own phone, found its
   own invoice zeroed (the money moved to the payer's bill), and had nothing to pay. This
   answers that sign-in from the PAYER'S bill, cut down to the one house:
   - its own price and fees, what has been paid for it and what it still owes — the same
     houseBalancesServer split the per-house invoices and the "Just this house" button use;
   - its own name, phone and email on the record, never the payer's;
   - no list of the other houses and no account total.
   `attachedTo` tells the portal which bill and which house a payment is for, so the card
   payment is the existing one-house order ([[MON-87]]) and nothing new can be charged.

   ⚠ WHO IS ASKING IS DECIDED EXACTLY AS BEFORE: the portal token must belong to this house,
   or the typed last name must match the house's own name. A failed name match falls through
   to the ordinary path, which keeps its rate limit.
   ⚠ ONLY FOR A HOUSE THE PAYER'S BILL ACTUALLY COVERS. A Bill To pointing at a bill that
   does not list this house (said no, or not synced yet) gets the ordinary answer. */
function attachedHouseRecordServer(me, inv, row) {
  const mine = (Array.isArray(inv.changeFeeNotes) ? inv.changeFeeNotes : [])
    .filter(function (f) { return f && f.houseId != null && String(f.houseId) === String(row.id); });
  const fees = Math.round(mine.reduce(function (a, f) { return a + (Number(f.amount) || 0); }, 0) * 100) / 100;
  return {
    name: me.name || '', phone: me.phone || '', email: me.email || '',
    install: Math.round((row.charge - fees) * 100) / 100, removal: 0,
    changeFees: fees, changeFeeNotes: mine,
    credits: 0, creditNotes: [], deposit: row.paid,
    lastPaymentAt: inv.lastPaymentAt || null, lastPaymentMethod: inv.lastPaymentMethod || ''
  };
}
async function attachedHouseViewServer(key, token, lastName) {
  let me = null;
  if (token) {
    const m = await findByToken(token);
    if (m && invoiceKeyFor(m.data) === key) me = m;
  }
  if (!me && lastName) {
    const s = await db.collection('jobAddresses').where('phone', '==', key).limit(5).get();
    s.forEach(function (d) { if (!me && nameMatches(d.data().name, lastName)) me = { id: d.id, data: d.data() }; });
  }
  if (!me) return null;
  const payKey = digitsOnly(me.data.billToPhone);
  if (!payKey || payKey === key) return null;
  const paySnap = await db.collection('invoices').doc(payKey).get();
  if (!paySnap.exists) return null;
  const inv = paySnap.data() || {};
  const records = await billedHouseRecordsServer(inv);
  if (!records.some(function (r) { return r.id === me.id; })) return null;
  const row = houseBalancesForBillServer(payKey, inv, records).find(function (r) { return r.id === me.id; });
  if (!row) return null;
  const record = attachedHouseRecordServer(me.data, inv, row);
  record.lightChangeFreeUntil = null;
  record.arrearsOutstanding = 0;
  record.arrearsSeason = '';
  record.billIssued = !!inv.invoicedAt;
  return { found: true, record, houses: [], separateInvoices: billWantsSeparateServer(records),
           attachedTo: { key: payKey, houseId: me.id } };
}

exports.portalInvoice = onCall({ cors: true }, async (request) => {
  const body = request.data || {};
  const key = String(body.key || '').trim();
  const token = body.token ? String(body.token).trim() : '';
  const lastName = body.lastName ? String(body.lastName) : '';

  if (!key) throw new HttpsError('invalid-argument', 'No invoice key provided.');

  /* A house on somebody else's account is answered from that account, its own house only. */
  try {
    const attached = await attachedHouseViewServer(key, token, lastName);
    if (attached) return attached;
  } catch (err) {
    console.error('[HU] attached-house view failed', err);
  }

  const snap = await db.collection('invoices').doc(key).get();
  if (!snap.exists) return { found: false };
  const data = snap.data() || {};

  let authorized = false;

  if (token) {
    const match = await findByToken(token);
    // The token must belong to the customer this invoice is for — holding
    // any valid token must not grant access to somebody else's invoice.
    if (match && invoiceKeyFor(match.data) === key) authorized = true;
  }

  if (!authorized && lastName) {
    /* Rate limited on FAILURE ONLY, and only on this branch.
     *
     * The original comment here said this path must not be limited at all,
     * because portalInvoice re-runs on every portal render and a naive counter
     * would lock a customer out of their own invoice after a few page loads.
     * That reasoning is right, and it is preserved: a successful match spends
     * nothing. But invoice doc IDs are phone digits, so with no limit at all
     * this was a freely enumerable balance lookup — and it is the second door
     * the weak nameMatches opened. Counting only misses closes it without
     * touching anyone signing in correctly. */
    /* Mirrors portalLookup exactly, household and all — if the two disagree a
       customer signs in and then cannot see the invoice they just reached.
       ⚠ `data` here is the INVOICE, not a customer record, so it carries no
       billToPhone of its own. The invoice's id IS the billing key, which is
       precisely what the household query needs. */
    if (await nameMatchesHousehold({ name: data.name, billToPhone: key }, '', lastName)) {
      authorized = true;
    } else {
      await checkRateLimit('invoice_' + key);
    }
  }

  if (!authorized) return { found: false };

  const record = sanitizeInvoice(data);
  /* Computed, not copied via INVOICE_READ_FIELDS — lastLightChangeFeeAt
     itself stays server-only; only the free-window END TIME needs to reach
     the browser, and only so the portal can decide BEFORE a save whether to
     warn about a $30 charge that, this same 48h window, portalSave's
     'lights' section would refuse to actually apply. Without this the
     browser has no way to know it's still in the free window until AFTER
     saving, so the confirm dialog warned about a fee even on a genuinely
     free change. */
  const lastFeeAt = data.lastLightChangeFeeAt && data.lastLightChangeFeeAt.toMillis
    ? data.lastLightChangeFeeAt.toMillis() : 0;
  record.lightChangeFreeUntil = lastFeeAt > 0 ? lastFeeAt + (48 * 60 * 60 * 1000) : null;

  /* ⭐ WHAT IS STILL OWED FROM LAST SEASON, computed here rather than worked out
   * again in the browser. Addie, 2026-09-01: "we need to emphasize that is last
   * years payment so someone doesn't get mad and think they are charged twice."
   *
   * The portal has to be able to say, in words, that the amount on the button is
   * last season's and not a second charge for this year — and to do that it needs
   * the figure and the year.
   *
   * ⚠ COMPUTED, NOT A THIRD COPY OF THE RULE. js/money.js and this file already
   * carry the carried-balance maths and money-parity.test.js holds them together;
   * a third implementation inside index.html would be outside that guard entirely,
   * and it would be the one telling the customer what they are paying. The same
   * argument as lightChangeFreeUntil above: derive it on the server, send the
   * answer. */
  record.arrearsOutstanding = arrearsOutstandingServer(data);
  record.arrearsSeason = arrearsYearServer(data) || '';

  /* ⭐ HAS THEIR BILL ACTUALLY GONE OUT YET (added 2026-09-02). Addie: "I want to make
   * it clear to the member that this is their payment however they do not need to pay
   * until after they get an invoice from us."
   *
   * ⚠ THE PORTAL HAD NO WAY TO KNOW. It shows "Current Balance" and a pay button the
   * moment a house is priced, which is months before the nightly run bills anybody —
   * so a customer signing in to check their colours in September was being shown a
   * number that reads as due now, with nothing on the page saying otherwise.
   *
   * ⭐ `invoicedAt` IS THE ANSWER AND IT IS ALREADY THE ONE SOURCE OF TRUTH for when a
   * bill starts counting: runInvoiceBatch stamps it in the same pass that sends the
   * email, the due date and the Overdue flag are both measured from it, and Start New
   * Season clears it, so it means THIS season's bill. Deriving a second "have we
   * billed them" answer from invoiceEmailSent on the houses would be a third opinion
   * about one fact, and the two would eventually disagree on a multi-house bill.
   *
   * ⚠ COMPUTED, NOT WHITELISTED. Only the yes/no crosses the wire; the timestamp
   * itself stays server-side, exactly as lightChangeFreeUntil does two blocks above.
   * ⚠ AND IT IS A BOOLEAN OF A STAMP, so an invoice written by the office before any
   * nightly run correctly answers false — that customer has genuinely not been billed. */
  record.billIssued = !!data.invoicedAt;

  /* ⭐ WHO THIS BILL IS FOR, sent from HERE and not only from portalLookup.
   *
   * portalLookup already returned `houses`, but only the token link and the
   * email sign-in go through it — the ordinary phone-and-surname sign-in calls
   * renderCustomerInvoicePage straight away, so for most customers the list was
   * never fetched at all and the "this bill covers N properties" box could not
   * appear. The BILL is the right place for it anyway: it is authorised by the
   * same check that just authorised the balance, and reading the invoice's own
   * billedHouseIds means the rows and the total can never disagree.
   *
   * Falls back to the billing-key query for an invoice written before
   * billedHouseIds existed. A failure here never denies anybody their invoice:
   * an empty list just hides one box. */
  let houses = [];
  try {
    houses = Array.isArray(data.billedHouseIds) && data.billedHouseIds.length
      ? await billedHousesByIds(data.billedHouseIds)
      : await billedHousesByKey(key, '', null);
  } catch (err) {
    console.error('[HU] billed-house lookup failed', err);
    houses = [];
  }

  /* ⭐ WHAT EACH HOUSE OWES, so a shared account can pay for one house ([[MON-87]]).
     Worked out here from the bill, never in the browser. A failure only hides the
     per-house buttons; the account balance and its own button are untouched. */
  let separateInvoices = false;
  if (houses.length > 1) {
    try {
      const records = await billedHouseRecordsServer(data);
      separateInvoices = billWantsSeparateServer(records);
      const dues = {};
      houseBalancesForBillServer(key, data, records).forEach(function (r) { dues[r.id] = r; });
      houses = houses.map(function (h) {
        const r = dues[h.id];
        return r ? Object.assign({}, h, { houseCharge: r.charge, houseDue: r.due }) : h;
      });
    } catch (err) {
      console.error('[HU] per-house balance failed', err);
    }
  }

  // Only sent when there is genuinely more than one — a single-house customer
  // sees no change at all.
  return { found: true, record, houses: houses.length > 1 ? houses : [], separateInvoices };
});

/* ---------------------------------------------------------------------------
 * sendNightlyInvoices — runs every night at 7:00 PM Mountain Time.
 *
 * Checks every house marked "Done" by the crew that hasn't been billed yet
 * (regardless of which day it was actually completed — so a house marked
 * Done late, after 7pm or the next morning, still gets caught on the very
 * next run instead of being missed) and sends an automatic invoice email:
 *   - already paid in full  -> "Nightly Auto-Invoice — Paid Receipt" template
 *   - still owes money      -> "Nightly Auto-Invoice — Unpaid" template
 * Houses flagged "needs fix" or marked "Didn't Get To" by the crew are
 * skipped entirely and never billed. Each house is only ever billed once
 * (guarded by invoiceEmailSent on the jobAddresses doc) — there's no
 * "today vs yesterday" distinction at all, which is what keeps this from
 * ever double-billing or silently skipping a late completion.
 *
 * Turn this on/off anytime from Admin > Automation > EmailJS Setup >
 * "Send nightly invoice emails automatically" — no redeploy needed.
 *
 * Requires, saved in Firestore under settings/emailjs (same place the
 * other EmailJS fields already live, set from the Admin UI):
 *   serviceId, templateId, publicKey, privateKey
 * The privateKey (EmailJS "Access Token") is what lets this function send
 * mail on its own overnight, without a browser open.
 * ------------------------------------------------------------------------- */
function todayStrInDenver() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return get('year') + '-' + get('month') + '-' + get('day');
}

async function logNightlyInvoiceRun(data) {
  await db.collection('nightlyInvoiceLog').add(Object.assign(
    { runAt: admin.firestore.FieldValue.serverTimestamp() },
    data
  ));
  /* ⛔ THIS USED TO TEXT THE OWNER A SUMMARY AND NEVER ONCE DID (fixed 2026-09-11).
     twilioSendRaw returned {ok:false} and never threw, so a run that failed reported
     itself to nobody — and the screen said the text was the channel that survives
     email breaking. Nothing on this server can text; see the header comment.

     ⚠ AND IT ONLY SPEAKS UP WHEN A PERSON IS NEEDED. The old text went out after every
     run, including "23 sent, 0 errors" — a note on a clean run trains the eye to clear
     the Inbox without reading it, which is how the one that matters gets cleared too.
     A clean run is already on the "Last 10 nightly runs" card, and Health Check raises
     a run that has not fired for 36 hours, which is the failure the text was for.

     ⚠ BEST-EFFORT, LIKE THE TEXT IT REPLACES. A note that fails must never break the
     billing run it is reporting on. */
  try {
    /* ⭐ A HELD BILL WITH WORK ALREADY DONE COUNTS AS NEEDING SOMEBODY (added
       2026-09-28), and `heldNames` rather than `skippedNotDone` is what asks the
       question. That count is most of October and almost always correct — the crew has
       not been yet — so gating on it would put this note up nightly for the whole
       season, which is the trained-to-ignore failure the paragraph above describes.
       `heldNames` only holds payers who have had a house finished and are still not
       billed, so every entry is money sitting still. */
    const heldSomeMoney = Array.isArray(data.heldNames) && data.heldNames.length > 0;
    const needsSomebody = (data.errorCount || 0) > 0 || (data.skippedNoEmail || 0) > 0 ||
      (data.skippedNeedsFix || 0) > 0 || heldSomeMoney;
    if (needsSomebody) {
      const parts = [(data.sentCount || 0) + ' sent'];
      if (data.skippedNeedsFix) parts.push(data.skippedNeedsFix + ' need fix');
      if (data.skippedNotDone) parts.push(data.skippedNotDone + ' skipped');
      /* Called out by name, not folded into the generic skip count — an uninvoiceable
         customer is a bill that will never be sent, not a bill that is waiting.
         ⚠ THE WORDING CHANGED WITH THE BEHAVIOUR (2026-08-30). It read "cannot be
         billed", which was true while a payer with no email got no invoice document at
         all. They are billed now — the invoice is raised and waiting in their member
         portal, which they reach with their phone — and the only thing missing is
         somebody sending it. Addie: "I'll send invoices that only have phone number on
         file myself." A summary that still said "cannot be billed" would read as work
         that is impossible rather than work that is hers. */
      if (data.skippedNoEmail) parts.push(data.skippedNoEmail + ' BILLED, SEND BY HAND (no email)');
      parts.push((data.errorCount || 0) + ' error' + (data.errorCount === 1 ? '' : 's'));
      let body = 'The 7pm billing run (' + (data.triggeredBy || 'run') + ') needs somebody: ' +
        parts.join(', ') + '.';
      if (data.skippedNoEmail && data.noEmailNames && data.noEmailNames.length) {
        body += ' Send by hand: ' + data.noEmailNames.slice(0, 3).join(', ') +
          (data.noEmailNames.length > 3 ? ' +' + (data.noEmailNames.length - 3) + ' more' : '') + '.';
      }
      /* ⚠ NAMED, NOT COUNTED — the whole point of this half. "2 skipped" sends nobody
         anywhere; a name and the house holding the bill is something to act on. */
      if (heldSomeMoney) {
        body += ' Work done but the bill is held: ' + data.heldNames.slice(0, 3).join(', ') +
          (data.heldNames.length > 3 ? ' +' + (data.heldNames.length - 3) + ' more' : '') + '.';
      }
      if (data.errorCount && data.errors && data.errors.length) {
        body += ' First issue: ' + String(data.errors[0]).slice(0, 90);
      }
      body += ' The full run is under Automation → Last 10 nightly runs.';
      await db.collection('messages').add({
        topic: 'Nightly Billing Needs You', folder: 'System',
        name: '', phone: '', email: '', contactMethod: '',
        ref: 'nightly-' + new Date().toISOString().slice(0, 10),
        message: body,
        autoQueuedToWarehouse: false, needsReassign: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
  } catch (e) {
    console.error('[HU] nightly billing note failed:', e);
  }
}

/* Round to whole cents. Money arithmetic in floating point leaves crumbs:
 * 0.1 + 0.2 is 0.30000000000000004, so a customer who has paid every cent can
 * come out a fraction short and be billed as "Partial Payment" against a
 * balance that prints as $0.00.
 *
 * ⚠ js/money.js has its own copy of this (centsOf). Change both, same push. */
function centsOf(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100);
}

function computeInvoiceStatusServer(install, removal, deposit, credits, changeFees) {
  // Compared in whole cents — see centsOf.
  const gross = centsOf(install) + centsOf(removal) + centsOf(changeFees);   // the real charge (incl. light-change fees)
  const total = gross - centsOf(credits);                          // owed after credits
  const paid = centsOf(deposit);
  if (gross <= 0 && paid <= 0) return 'Unpaid';                    // a truly blank invoice
  if (total <= 0) return 'Paid in Full';                         // credits (and/or payments) cover it all
  if (paid <= 0) return 'Unpaid';
  if (paid >= total) return 'Paid in Full';
  return 'Partial Payment';
}

/* ⭐ THE ONE LIGHT-CHANGE RULE — server copy (added 2026-08-21).
 *
 * ⚠ js/money.js has its own copy of this (applyLightChange). Change both, in
 * the same push. money-parity.test.js feeds both the same inputs and fails the
 * build if they disagree — the same protection computeInvoiceStatus gets, and
 * for the same reason: the office screen and the customer's own portal must
 * never charge two different amounts for one change.
 *
 * The full reasoning, the owner's words and the traps are written out once,
 * over the browser copy in js/money.js. Read that before touching this. In
 * short: the two $30 fees are separate and stack; the free window and the
 * route lock are the same 48 hours; the window lives on the CUSTOMER, opened
 * by becoming a customer and by a charged change; a first-time colour is not a
 * change; and a fee lands on the current invoice unless it has already been
 * sent, in which case it goes to next season. */
/* ⚠ THE SERVER'S COPY OF THE SET-UP FEE. js/money.js is the other one and
   money-parity.test.js runs them side by side — this file cannot import a browser
   module, which is the whole reason there are two. Change one, change the other, in
   the same push. */
/* ⚠ $30 FROM 2026-09-07 (was 25) — the browser's copy is in js/money.js and the two
   move together, in the same push. See the note there. */
const NEW_MEMBER_FEE = 30;

/* ⭐ WHAT EACH HOUSE ON ONE ACCOUNT OWES (added 2026-12-11, [[MON-87]]).
 * Addie: "if someone has two houses on there account we can send one invoice or
 * send two seperate invoices based on what they want", then "some people share an
 * account but sometimes they pay for both houses and sometimes they pay seperatley.
 * How do we get this to work with pay pal?"
 *
 * ⭐ THE ACCOUNT STILL HAS ONE BILL, and that is the design. The nightly run, the
 * portal, PayPal capture and the payer groups all assume one invoice per payer
 * (MON-32 says so), so nothing is split in the database. This works out, from that
 * one bill, how much of it is each house's — so a house can be invoiced on its own
 * and paid for on its own, while "pay for both" still settles the lot.
 *
 *   charge  = the house's price, + any fee note carrying its `houseId`, + the join
 *             fee if it is the house that joined. Anything else on the account
 *             (last season, a late fee, an untagged fee) is the paying house's.
 *   paid    = money paid FOR that house (`housePayments[houseId]`, written by a
 *             pay-for-one-house card payment) and credits carrying its `houseId`,
 *             plus whatever is left of every other payment and credit, which
 *             pays the owner's house first and then each other house ([[MON-93]]).
 *
 * ⚠ THE HOUSES ALWAYS ADD UP TO THE BILL: the dues sum to the account balance
 * (whole cents, leftovers to the paying house), so the two invoices of a Separate
 * account can never ask for more, or less, than the account owes.
 * ⚠ functions/index.js holds this function's twin is `houseBalances` in js/money.js, the same text; money-parity
 * runs the two side by side. Change one, change the other, one push. */
function houseBalancesServer(houses, inv, newMemberFee) {
  const list = Array.isArray(houses) ? houses.filter(function (h) { return h && h.id; }) : [];
  if (!list.length) return [];
  const bill = inv || {};
  const payer = list.find(function (h) { return h.isPayer; }) || list[0];
  const byId = {};
  list.forEach(function (h) { byId[String(h.id)] = { id: String(h.id), charge: centsOf(h.price), tagged: 0 }; });
  /* 1. Each house's own price, then any fee written down against that house. */
  const fees = Array.isArray(bill.changeFeeNotes) ? bill.changeFeeNotes : [];
  let feesTagged = 0;
  fees.forEach(function (f) {
    const id = f && f.houseId != null ? String(f.houseId) : '';
    if (id && byId[id]) { const c = centsOf(f.amount); byId[id].charge += c; feesTagged += c; }
  });
  /* 2. The one-time join fee belongs to the house that joined. */
  let joinFee = 0;
  if (bill.newMemberFeeApplied) {
    joinFee = centsOf(newMemberFee);
    const joiner = list.find(function (h) { return h.newMember; }) || payer;
    byId[String(joiner.id)].charge += joinFee;
  }
  /* 3. Whatever is left of the account's charges (last season, a late fee, an
        untagged fee, a hand-edited amount) is the paying house's. */
  const accountCharges = centsOf(bill.install) + centsOf(bill.removal) + centsOf(bill.changeFees);
  let assigned = 0;
  list.forEach(function (h) { assigned += byId[String(h.id)].charge; });
  const rest = accountCharges - assigned;
  if (rest >= 0) {
    byId[String(payer.id)].charge += rest;
  } else {
    /* The bill says less than the houses add up to: take it off each house in
       proportion, so the houses still add up to the bill. */
    let cut = -rest;
    const base = assigned;
    list.forEach(function (h, i) {
      const row = byId[String(h.id)];
      const share = i === list.length - 1 ? cut : Math.min(cut, Math.round(-rest * row.charge / (base || 1)));
      row.charge -= share; cut -= share;
    });
  }
  /* 4. Money paid FOR a house (a pay-for-one-house card payment) and credits
        written against a house go to that house. */
  const hp = bill.housePayments && typeof bill.housePayments === 'object' ? bill.housePayments : {};
  Object.keys(hp).forEach(function (id) { if (byId[id]) byId[id].tagged += centsOf(hp[id]); });
  const credits = Array.isArray(bill.creditNotes) ? bill.creditNotes : [];
  credits.forEach(function (c) {
    const id = c && c.houseId != null ? String(c.houseId) : '';
    if (id && byId[id]) byId[id].tagged += centsOf(c.amount);
  });
  let taggedTotal = 0;
  list.forEach(function (h) { taggedTotal += byId[String(h.id)].tagged; });
  /* 5. Everything else that has been paid or credited is NOT split ([[MON-93]]).
        Addie: "A payment should split by not splitting completley owner gets full
        payment of all houses but the person that wants seperate invoices also gets an
        invoice just for there house", then "if owner pays it disapears from the
        seperate accounts payment too." A payment that names no house is the owner's:
        it pays the OWNER'S house first, then each other house in turn. So the owner
        paying everything clears every house, while a house on the account still owes
        its full share until it, or the owner, pays it. */
  let loose = Math.max(0, centsOf(bill.deposit) + centsOf(bill.credits) - taggedTotal);
  const owing = list.map(function (h) { const r = byId[String(h.id)]; return Math.max(0, r.charge - r.tagged); });
  const share = list.map(function () { return 0; });
  const order = list.map(function (h, i) { return i; })
    .sort(function (a, b) { return ((list[b] === payer) - (list[a] === payer)) || (a - b); });
  order.forEach(function (i) {
    const take = Math.min(loose, owing[i]);
    share[i] = take; loose -= take;
  });
  return list.map(function (h, i) {
    const r = byId[String(h.id)];
    const due = Math.max(0, owing[i] - share[i]);
    return { id: r.id, charge: r.charge / 100, paid: (r.charge - due) / 100, due: due / 100 };
  });
}

/* The houses on a bill, as full records, read off the invoice's own billedHouseIds —
   the list its total was summed from. Houses sitting the season out are not on it. */
async function billedHouseRecordsServer(inv) {
  const ids = (inv && Array.isArray(inv.billedHouseIds) ? inv.billedHouseIds : []).filter(Boolean);
  if (!ids.length) return [];
  const snaps = await db.getAll.apply(db, ids.map(function (id) { return db.collection('jobAddresses').doc(id); }));
  const out = [];
  snaps.forEach(function (sn) {
    if (!sn.exists) return;
    const d = sn.data() || {};
    if (!houseIsOnTheBillServer(d)) return;
    out.push({ id: sn.id, ref: sn.ref, data: d });
  });
  return out;
}
/* Each house's share of one bill, from the records. The paying house is the same
   one every other part of the run names (payerHouseOfServer); the house that joined
   carries the join fee. */
function houseBalancesForBillServer(invoiceKey, inv, records) {
  const list = Array.isArray(records) ? records : [];
  if (!list.length) return [];
  const payer = payerHouseOfServer(invoiceKey, list);
  return houseBalancesServer(list.map(function (h) {
    return {
      id: h.id,
      price: Number(h.data.housePrice) || 0,
      isPayer: !!payer && h.id === payer.id,
      newMember: h.data.chargeNewMemberFee === true && !h.data.referredByCustomerId
    };
  }), inv, NEW_MEMBER_FEE);
}
/* Does this account want an invoice per house? A tick written on EVERY house of the
   bill by the office ([[MON-87]]); any one of them is enough, so a house added to the
   bill later cannot quietly turn a Separate account back into a combined one. */
function billWantsSeparateServer(records) {
  const list = Array.isArray(records) ? records : [];
  return list.length > 1 && list.some(function (h) { return h && h.data && h.data.separateInvoices === true; });
}
/* A card payment made for ONE house carries that house in PayPal's custom_id, after
   the invoice key: "<key>|house:<houseId>". Older orders carry the key alone. */
const PAY_HOUSE_TAG = '|house:';
function splitPayCustomIdServer(customId) {
  const raw = String(customId || '');
  const at = raw.indexOf(PAY_HOUSE_TAG);
  if (at < 0) return { key: raw, houseId: '' };
  return { key: raw.slice(0, at), houseId: raw.slice(at + PAY_HOUSE_TAG.length) };
}
const LIGHT_CHANGE_FEE = 30;
const LIGHT_WINDOW_MS = 48 * 60 * 60 * 1000;

/* ⭐ THE INVOICE CALENDAR — THE SERVER'S COPY (2026-09-11). js/money.js holds the
   other one and money-parity.test.js sweeps the two over a range of issue dates.
   Addie moved payment terms off a rolling 30-day clock and onto fixed dates:
   due the last day of February, the office texts on 1 February, the late-fee
   email sends itself on 1 April.

   ⚠ THE SERVER NEEDS ALL THREE, not just the due date. The nightly run stamps
   the {{due_date}} the customer actually reads, and the April batch has to decide
   who is late with no browser anywhere near it — so a browser-only rule would
   leave the one send that CHARGES money guessing. The full argument for each
   date, and for why July splits the seasons, is in js/money.js; it is not
   repeated here, because two copies of the reasoning drift exactly the way two
   copies of the rule would. */
/* invoice-email-block:start
   ⭐ THE INVOICE ITSELF, INSIDE THE INVOICE EMAIL (2026-10-12, [[EM-27]]). Addie, reading
   a test copy that held two sentences and two buttons: "On invoice it didn't send the
   real invoice", then "attached invoice isnt showing when it sends." Nothing had ever
   been attached — the email was the template's wording and nothing else, and the boxed
   invoice on the Invoices tab was a preview that went nowhere. Asked how it should
   travel, she chose: inside the email, under her wording.
   ⛔ THIS BLOCK IS WRITTEN TWICE, WORD FOR WORD — here and in the other file (admin.html
   draws the test copy, functions/index.js the 7 PM run) — and invoice-email.test.js
   compares the two and RUNS both over the same bills. Change one, change the other.
   ⚠ SELF-CONTAINED ON PURPOSE: its own escaping and its own money formatting, because
   esc/escServer and fmtMoney/toFixed do not agree with each other across the two files.
   ⚠ NO NEWLINES IN WHAT IT RETURNS — both senders turn every newline into a <br> after
   this has been placed, which would tear a table apart.
   ⚠ TABLES AND HEX COLOURS ONLY. Outlook ignores flex and CSS variables. */
function invoiceEmailRowsServer(v){
  v = v || {};
  var rate = Number(v.rate) || 0;
  var houses = Array.isArray(v.houses) ? v.houses : [];
  var multi = houses.length > 1;
  var rows = [];
  houses.forEach(function(h){
    var feet = Number(h.feet) || 0;
    var what = (feet && rate)
      ? ('Installation service — ' + feet + ' ft @ $' + rate.toFixed(2) + '/ft')
      : 'Installation service';
    if(multi) rows.push({ label: h.address || 'Property', sub: what, amount: Number(h.price) || 0 });
    else rows.push({ label: what, amount: Number(h.price) || 0 });
  });
  if((Number(v.removal) || 0) > 0) rows.push({ label: 'Removal service', amount: Number(v.removal) });
  if((Number(v.newMemberFee) || 0) > 0) rows.push({ label: 'Installation fee', amount: Number(v.newMemberFee) });
  (Array.isArray(v.feeNotes) ? v.feeNotes : []).forEach(function(f){
    rows.push({ label: (f && f.reason) || 'Light change fee', amount: Number(f && f.amount) || 0 });
  });
  (Array.isArray(v.creditNotes) ? v.creditNotes : []).forEach(function(c){
    rows.push({ label: (c && c.reason) || 'Credit', amount: Number(c && c.amount) || 0, credit: true });
  });
  return rows;
}
/* The invoice number, worked out the way the printed invoice works it out
   (`invoiceNumberFor` in admin.html) — written here so the 7 PM run can print the SAME
   number the office sees. invoice-email.test.js runs the two side by side. */
function invoiceEmailNumberServer(key, year){
  var k = String(key || '');
  var tail = k.replace(/\D/g, '').slice(-4);
  if(tail.length < 4){
    var h = 0;
    for(var i = 0; i < k.length; i++){ h = ((h << 5) - h + k.charCodeAt(i)) | 0; }
    tail = Math.abs(h).toString(36).toUpperCase().slice(0, 4);
    while(tail.length < 4) tail = '0' + tail;
  }
  return 'HU-' + year + '-' + tail;
}
/* ⛔ THIS IS THE INVOICE DOCUMENT, NOT A SUMMARY OF IT (2026-10-12, the same day). The
   first version drew a small box of line items; Addie put it beside the invoice on the
   Invoices tab: "This is not the invoice we agreed on. Its supposed to be the right one
   that sends." So it is laid out as that document is — the business header, the invoice
   number and dates, Bill to, Description / Amount, the totals, Payment status, How to
   pay — section for section. If `buildInvoiceDocHtml` gains or loses a section, this
   does too. */
function invoiceEmailBlockServer(v){
  v = v || {};
  function e(s){ return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function m(n){ return '$' + (Number(n) || 0).toFixed(2); }
  var rows = Array.isArray(v.rows) ? v.rows : [];
  /* Nothing to itemise is nothing to draw: an empty invoice reads as a bill for nothing. */
  if(!rows.length) return '';
  var biz = v.biz || {};
  var who = v.billTo || {};
  var paid = Number(v.paid) || 0;
  var isPaid = v.status === 'Paid in Full';
  var houses = Number(v.properties) || 0;
  var font = 'font-family:Arial,Helvetica,sans-serif;';
  var ink = '#1E3B2C', slate = '#6E6858', line = '#E3E8DA';
  var small = 'font-size:12.5px; color:' + slate + '; ' + font;
  var cap = 'font-size:11.5px; font-weight:bold; letter-spacing:0.5px; text-transform:uppercase; color:' + slate + '; ' + font;
  var cell = 'padding:12px 0; border-bottom:1px solid ' + line + '; font-size:14px; color:' + ink + '; ' + font;
  var tot = 'padding:6px 0; font-size:14px; color:' + slate + '; ' + font;
  var big = 'padding:10px 0 0; border-top:1px solid ' + line + '; font-size:18px; font-weight:bold; color:' + ink + '; ' + font;
  var open = '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"';
  function p(style, text){ return text ? '<div style="' + style + '">' + text + '</div>' : ''; }
  var html = open + ' style="margin:14px 0 18px; border:1px solid ' + line + '; border-radius:14px; background:#FFFBF3;"><tr><td style="padding:26px 24px;">';
  /* The business, and which invoice this is. */
  html += open + '><tr>' +
    '<td valign="top">' +
      p('font-family:Georgia,serif; font-size:22px; font-weight:bold; color:' + ink + ';', 'Highlighting Utah') +
      p('font-size:13px; color:' + slate + '; padding:2px 0 6px; ' + font, 'Christmas Lights Installation') +
      p(small, e(biz.phone)) + p(small, e(biz.email)) + p(small, e(biz.site)) +
    '</td>' +
    '<td valign="top" align="right">' +
      p('font-size:13px; color:' + slate + '; ' + font, v.season ? ('Invoice for ' + e(v.season) + ' season') : 'Invoice') +
      p('font-size:13px; font-weight:bold; color:' + ink + '; padding:3px 0; ' + font, e(v.invoiceNo)) +
      p('font-size:13px; color:' + slate + '; ' + font, v.issued ? ('Issued ' + e(v.issued)) : '') +
      (isPaid
        ? p('font-size:13px; font-weight:bold; color:#3E7A5B; padding-top:2px; ' + font, 'Paid' + (v.paidOn ? (' ' + e(v.paidOn)) : ''))
        : p('font-size:13px; font-weight:bold; color:' + ink + '; padding-top:2px; ' + font, v.due ? ('Due ' + e(v.due)) : '')) +
      p(small + ' padding-top:4px;', houses > 1 ? ('Covers ' + houses + ' properties') : '') +
    '</td></tr></table>';
  html += '<div style="border-top:1px solid ' + line + '; margin:20px 0; font-size:0; line-height:0;">&nbsp;</div>';
  /* Bill to. */
  html += p(cap + ' padding-bottom:8px;', 'Bill to') +
    p('font-size:15px; font-weight:bold; color:' + ink + '; padding-bottom:4px; ' + font, e(who.name || '')) +
    p('font-size:13px; color:' + slate + '; ' + font, e(who.address)) +
    p('font-size:13px; color:' + slate + '; padding-top:4px; ' + font, e(who.phone));
  /* What it is for. */
  html += open + ' style="margin-top:22px;"><tr>' +
    '<td style="padding:8px 0; border-bottom:1px solid ' + line + '; ' + cap + '">Description</td>' +
    '<td align="right" style="padding:8px 0; border-bottom:1px solid ' + line + '; ' + cap + '">Amount</td></tr>';
  rows.forEach(function(r){
    var colour = r.credit ? ' color:#3E7A5B;' : '';
    html += '<tr><td style="' + cell + colour + '">' +
      (r.sub ? '<div style="font-weight:bold;">' + e(r.label) + '</div><div style="font-size:12.5px; color:' + slate + ';">' + e(r.sub) + '</div>' : e(r.label)) + '</td>' +
      '<td align="right" valign="top" style="' + cell + colour + ' white-space:nowrap;">' + (r.credit ? '−' : '') + m(r.amount) + '</td></tr>';
  });
  html += '</table>';
  /* The totals, on the right as the printed invoice has them. */
  html += open + ' style="margin-top:14px;"><tr><td width="45%">&nbsp;</td><td>' + open + '>' +
    '<tr><td style="' + tot + '">Total</td><td align="right" style="' + tot + '">' + m(v.total) + '</td></tr>' +
    (paid > 0 ? '<tr><td style="' + tot + '">Payment received' + (v.paidOn ? (' — ' + e(v.paidOn)) : '') + '</td><td align="right" style="' + tot + ' white-space:nowrap;">−' + m(paid) + '</td></tr>' : '') +
    '<tr><td style="' + big + '">' + (isPaid ? 'Amount paid' : 'Amount due') + '</td>' +
    '<td align="right" style="' + big + '">' + m(isPaid ? paid : v.amountDue) + '</td></tr>' +
    '</table></td></tr></table>';
  /* Payment status. */
  if(v.status){
    html += open + ' style="margin-top:20px;"><tr><td style="background:' + (isPaid ? '#E6F2EA' : '#F1F5EB') + '; border-radius:10px; padding:14px 16px;">' +
      p(cap + ' padding-bottom:6px;', 'Payment status') +
      p('font-size:14px; font-weight:bold; color:' + (isPaid ? '#2E6B3E' : (v.status === 'Partial Payment' ? '#D89F3D' : '#E0574B')) + '; ' + font,
        e(v.status) + (isPaid && v.paidOn ? (' — ' + e(v.paidOn)) : '')) +
      '</td></tr></table>';
  }
  /* How to pay — nothing here once the balance is settled. */
  if(!isPaid){
    var how = 'font-size:13px; color:' + ink + '; padding-bottom:4px; ' + font;
    html += '<div style="border-top:1px solid ' + line + '; margin:20px 0 16px; font-size:0; line-height:0;">&nbsp;</div>' +
      p(cap + ' padding-bottom:8px;', 'How to pay') +
      p(how, biz.site ? ('Online — ' + e(biz.site) + ', sign in to your member portal') : '') +
      /* ⛔ NO CHEQUE LINE (EM-30, 2026-10-12). Addie: "Should not show this on invoice.
         Cheque — payable to Highlighting Utah". Online and Venmo are the two ways. */
      p(how, v.venmo ? ('Venmo — @' + e(v.venmo)) : '');
  }
  html += '</td></tr></table>';
  return html;
}
/* WHERE IT GOES, AND THAT IT ALWAYS GOES (EM-31, 2026-10-12).
   ⛔ EVERY INVOICE EMAIL CARRIES THE INVOICE — paid receipts included. The first rule
   here left a template alone when it already listed its own lines ({{feet_line}}), and
   the standard Paid Receipt is such a template; Addie, reading one: "Invoice isn't
   showing I know its paid but invoice needs to be sent to everyone."
   Where: in place of {{feet_line}} when the wording has one (that is where the template
   itself put the breakdown); otherwise above the first pay button, so the bill is read
   before it is paid; otherwise at the end.
   ⛔ AND THE TEMPLATE'S OWN LINE CODES ARE THEN LEFT OUT. The invoice lists the houses,
   the fee, the light-change fees and the credits, and the same lines twice on one bill
   reads as being charged twice. {{amount_due}} / {{amount_paid}} / {{due_date}} stay —
   those are sentences, not line items.
   ⚠ SO IT MUST RUN BEFORE ANY CODE IS FILLED IN — it reads the codes to decide.
   ⚠ The blank lines the removed codes leave behind are closed up, in both spellings a
   template can use (a real newline, or <br>). */
function invoiceEmailPlaceServer(body, block){
  body = String(body == null ? '' : body);
  if(!block) return body;
  var out;
  var feet = body.indexOf('{{feet_line}}');
  if(feet !== -1){
    out = body.slice(0, feet) + block + body.slice(feet + '{{feet_line}}'.length);
  } else {
    var at = -1;
    ['{{pay_button}}', '{{venmo_button}}', '{{view_portal_button}}'].forEach(function(code){
      var i = body.indexOf(code);
      if(i !== -1 && (at === -1 || i < at)) at = i;
    });
    out = at === -1 ? (body + block) : (body.slice(0, at) + block + body.slice(at));
  }
  ['{{feet_line}}', '{{new_member_fee_line}}', '{{setup_fee_line}}', '{{fee_lines}}', '{{credit_lines}}'].forEach(function(code){
    out = out.split(code).join('');
  });
  out = out.replace(/(?:[ \t]*\r?\n){3,}/g, '\n\n').replace(/(?:\s*<br\s*\/?>\s*){3,}/gi, '<br><br>');
  return out;
}
/* invoice-email-block:end */
function invoiceSeasonYearServer(issued) {
  if (!issued) return null;
  const y = issued.getFullYear();
  return issued.getMonth() >= 6 ? y : y - 1;
}
function endOfFebruaryServer(year) {
  return new Date(year, 2, 0, 23, 59, 59, 999);
}
function invoiceDueDateServer(issued) {
  if (!issued) return null;
  const season = invoiceSeasonYearServer(issued);
  if (season === null) return null;
  let due = endOfFebruaryServer(season + 1);
  if (due.getTime() < issued.getTime()) due = endOfFebruaryServer(season + 2);
  return due;
}
function invoiceTextChaseDateServer(issued) {
  const due = invoiceDueDateServer(issued);
  return due ? new Date(due.getFullYear(), 1, 1, 0, 0, 0, 0) : null;
}
function invoiceFeeChaseDateServer(issued) {
  const due = invoiceDueDateServer(issued);
  return due ? new Date(due.getFullYear(), 3, 1, 0, 0, 0, 0) : null;
}

/* ⭐ THE LATE FEE (PROC-32). $25 if they have paid something, $40 if nothing.
   ⚠ `deposit` ALONE IS "PAID SOMETHING" — a credit is the office deciding money
   is not owed rather than the customer sending any, so counting one here would
   let an office discount buy somebody the cheaper fee. The browser's copy in
   js/money.js makes the same choice and parity holds them to it. */
const LATE_FEE_KIND = 'late';
const LATE_FEE_PAID_SOMETHING = 25;
const LATE_FEE_PAID_NOTHING = 40;
function lateFeeAmountServer(inv) {
  /* ⚠ centsOf, not a third copy of its expression. This file already has the helper
     and js/money.js has the matching one; spelling the arithmetic out here would have
     been a rounding rule in three places, two of them invisible to the parity sweep. */
  const paid = centsOf((inv && inv.deposit) || 0);
  return paid > 0 ? LATE_FEE_PAID_SOMETHING : LATE_FEE_PAID_NOTHING;
}

function applyLightChangeServer(o) {
  const opts = o || {};
  const now = Number(opts.nowMs) || 0;
  const oldLights = String(opts.oldLights == null ? '' : opts.oldLights);
  const newLights = String(opts.newLights == null ? '' : opts.newLights);
  const lockedUntil = Number(opts.lockedUntil) || 0;

  const differs = newLights !== oldLights;
  const isChange = differs && !!oldLights && !!newLights;
  const withinFreeWindow = lockedUntil > now;
  const charge = isChange && !withinFreeWindow;

  return {
    isChange: isChange,
    withinFreeWindow: withinFreeWindow,
    feeAmount: charge ? LIGHT_CHANGE_FEE : 0,
    feeDestination: !charge ? 'none' : (opts.invoiceSent ? 'nextSeason' : 'invoice'),
    feeReason: charge ? 'Light change' : '',
    opensNewWindow: charge,
    lightsLockedUntil: charge ? (now + LIGHT_WINDOW_MS) : 0,
    windowEndsAt: charge ? (now + LIGHT_WINDOW_MS) : lockedUntil,
    raiseReassignNote: differs && !!newLights && !!opts.scheduled,
    setLightsChangedAt: isChange
  };
}

/* One EmailJS send that reports rather than throws — for the owner's copies ([[MON-92]]),
   which must never undo a house's own invoice that has already gone. */
async function sendEmailJsServer(serviceId, templateId, publicKey, privateKey, to, toName, subject, body) {
  try {
    const r = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: serviceId, template_id: templateId, user_id: publicKey || '', accessToken: privateKey,
        template_params: { to_email: to, to_name: toName, subject: subject, body: body, message: body }
      })
    });
    if (!r.ok) return { ok: false, why: await r.text() };
    return { ok: true, why: '' };
  } catch (err) {
    return { ok: false, why: String((err && err.message) || err) };
  }
}
/* The owner's paid / not paid list for an account sent one invoice per house ([[MON-92]]).
   Tables and inline colours only, for Outlook. */
function ownerHouseSummaryServer(ownerName, houses, rows) {
  const esc = function (v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  const money = function (n) { return '$' + (Number(n) || 0).toFixed(2); };
  let owing = 0;
  const lines = (houses || []).map(function (h) {
    const r = (rows || []).find(function (x) { return x.id === h.id; }) || { charge: 0, paid: 0, due: 0 };
    owing += r.due;
    const state = r.due <= 0 ? '<span style="color:#2E6B3E;font-weight:700;">Paid</span>'
      : (r.paid > 0 ? '<span style="color:#B7791F;font-weight:700;">' + money(r.due) + ' left</span>'
      : '<span style="color:#E0574B;font-weight:700;">Not paid</span>');
    return '<tr><td style="padding:6px 10px;border-bottom:1px solid #E3E8DA;">' + esc(h.data.name || '') +
      '<br><span style="color:#6E6858;font-size:12px;">' + esc(h.data.address || '') + '</span></td>' +
      '<td style="padding:6px 10px;border-bottom:1px solid #E3E8DA;text-align:right;">' + money(r.charge) + '</td>' +
      '<td style="padding:6px 10px;border-bottom:1px solid #E3E8DA;text-align:right;">' + money(r.paid) + '</td>' +
      '<td style="padding:6px 10px;border-bottom:1px solid #E3E8DA;text-align:right;">' + state + '</td></tr>';
  }).join('');
  const first = String(ownerName || '').trim().split(/\s+/)[0] || 'there';
  return '<p>Hi ' + esc(first) + ',</p><p>Each house on your account has been sent its own invoice, and you have a copy of each. Here is where every house stands:</p>' +
    '<table style="border-collapse:collapse;width:100%;max-width:560px;font-size:14px;">' +
    '<tr style="background:#F1F5EB;"><th style="padding:6px 10px;text-align:left;">House</th><th style="padding:6px 10px;text-align:right;">Price</th><th style="padding:6px 10px;text-align:right;">Paid</th><th style="padding:6px 10px;text-align:right;">Status</th></tr>' +
    lines + '</table>' +
    '<p><strong>Still owing on the account: ' + money(owing) + '</strong></p>' +
    '<p>You can pay for any house that is not paid from your member portal.</p>';
}
async function runInvoiceBatch(triggeredBy) {
  const todayStr = todayStrInDenver();
  let sentCount = 0, skippedNeedsFix = 0, skippedNotDone = 0, errorCount = 0, resentCount = 0;
  let sentByHandCount = 0;
  const sentByHandNames = [];
  // Payers with an installed house and no email address anywhere in their
  // group. They cannot be invoiced at all, so they are named in the run log
  // rather than silently passed over.
  let skippedNoEmail = 0;
  const noEmailNames = [];
  /* ⭐ WHOSE BILL IS BEING HELD, BY NAME (added 2026-09-28). `skippedNeedsFix` and
     `skippedNotDone` were counts and nothing else — and a number in a nightly summary
     is the same number every night, so it reads as background noise while a payer who
     HAS had work done goes unbilled all season. The no-email case learned this a month
     earlier and its own note says so: counting them fixed the "0 sent, 0 errors" lie
     and did not make the work findable.
     ⚠ ONLY THE ONES WITH WORK ALREADY DONE ARE NAMED. A payer whose houses are simply
     not built yet is the ordinary state of most of October, and listing all of them
     would bury the handful where money is genuinely sitting still — the cries-wolf
     failure this file names in four other places. */
  const heldNames = [];
  const errors = [];

  try {
    const emailSettingsSnap = await db.collection('settings').doc('emailjs').get();
    const emailSettings = emailSettingsSnap.exists ? emailSettingsSnap.data() : {};
    const { serviceId, templateId, privateKey, publicKey } = emailSettings;
    if (!serviceId || !templateId || !privateKey) {
      const result = {
        dateStr: todayStr, sentCount: 0, skippedNeedsFix: 0, skippedNotDone: 0,
        skippedNoEmail: 0, noEmailNames: [], heldNames: [],
        errorCount: 1, errors: ['EmailJS not fully set up yet \u2014 need Service ID, Template ID, and Private Key under Automation > EmailJS Setup.'],
        triggeredBy
      };
      await logNightlyInvoiceRun(result);
      return result;
    }

    const pricingSnap = await db.collection('pricing').doc('config').get();
    const perFootRate = pricingSnap.exists ? (pricingSnap.data().perFootRate || 0) : 0;

    /* The templates picked beside the nightly switch — see nightlyInvoiceTemplateNameServer.
       Read once per run. A failed read leaves the standard names, never stops the run. */
    let nightlyTplSettings = {};
    try {
      const ntSnap = await db.collection('settings').doc('nightlyInvoiceAutomation').get();
      nightlyTplSettings = ntSnap.exists ? (ntSnap.data() || {}) : {};
    } catch (e) { console.error('Nightly invoice: could not read the picked templates, using the standard ones', e); }
    /* The business details printed at the top of the invoice inside the email (EM-27) —
       the same siteContent the office's printed invoice reads, with the same defaults.
       Read once per run; a failed read leaves the defaults and never stops a bill. */
    const invoiceBiz = { phone: '(801) 901-0011', email: 'service@highlightingutah.com', site: 'highlightingutah.com' };
    try {
      const scSnap = await db.collection('siteContent').doc('main').get();
      const sc = scSnap.exists ? (scSnap.data() || {}) : {};
      if (sc.phoneDisplay) invoiceBiz.phone = sc.phoneDisplay;
      if (sc.email) invoiceBiz.email = sc.email;
    } catch (e) { console.error('Nightly invoice: could not read the business contact details, using the defaults', e); }

    // Bills any house marked Done that hasn't been invoiced yet — no matter
    // which calendar day it was actually completed on. This avoids ever missing
    // a house that gets marked Done late (after 7pm, or the next morning): it
    // simply gets caught on the very next nightly run instead of being skipped.
    // invoiceEmailSent is the only guard that matters, so each house is only
    // ever billed once, exactly once, whenever it first becomes eligible.
    /* --- Billing runs per PAYER, not per house ---------------------------
       A customer can own more than one address (a second home, a cabin). Each
       address stays its own jobAddresses record with its own price, customer
       number, bins and route stop - but they share ONE invoice, keyed by the
       payer's phone (see invoiceKeyFor here and syncPayerInvoice in admin).

       Running house-by-house broke that in two ways: when an invoice already
       existed the second house's price was never added to it, and the customer
       got a separate email for every house. So the run now groups every house
       by its payer key first, and bills a payer only once EVERY one of their
       houses is installed - one invoice covering them all, sent the night the
       last one goes up.

       A house that has RSVP'd 'no' is not coming this season, so it is left
       out of the "are they all finished" test - otherwise one cancelled
       address would hold up that payer's bill forever.

       Single-house customers are completely unaffected: same total, same
       wording, same one email, same timing as before. -------------------- */
    const allCustsSnap = await db.collection('jobAddresses').get();

    const payerGroups = new Map();
    allCustsSnap.forEach(function (d) {
      const data = d.data() || {};
      // A house billed to somebody else joins THAT payer's group instead.
      const billTo = digitsOnly(data.billToPhone);
      const key = billTo || invoiceKeyFor(data);
      if (!key) return;                    // no phone and no email: nothing to bill to
      if (!payerGroups.has(key)) payerGroups.set(key, []);
      payerGroups.get(key).push({ id: d.id, ref: d.ref, data: data });
    });

    /* The $30 join fee is a decision about the CUSTOMER, so it is asked of each
       of their houses and charged once if any of them qualifies. Unchanged
       logic, just lifted out of the loop so a group can ask it per house. */
    function looksLikeNewMember(cust) {
      // chargeNewMemberFee (set on the Add Customer form, and carried over
      // automatically from the quote's set-up fee checkbox) is the real
      // decision the office made about this specific customer, and it is now
      // the ONLY thing that charges the $30 join fee. Anything else - unset,
      // false, or a record predating the field - is treated as "not new" and
      // is never charged.
      //
      // There used to be a fallback for undefined: guess from the enrollment
      // year, charging anyone whose createdAt fell in the current year. That
      // turned into a real money risk once the customer list was bulk
      // imported, because the import stamped all ~945 records with the same
      // createdAt in the current year and none of them has the checkbox set -
      // so the guess said "new member" for essentially the whole book, and
      // every one of them would have picked up a $30 fee the night their
      // install was marked complete. Charging nobody by mistake is a bad day;
      // charging 945 people by mistake is a much worse one, so an unset box
      // now means no fee and the office ticks it for anyone who owes it.
      /* ⛔ AND NEVER SOMEBODY WHO JOINED THROUGH A REFERRAL ([[REF-46]], 2026-10-14). Addie: "No one
         that was refered should have a 30 dollar set up fee. Get rid of those." A credited referral
         stamps `referredByCustomerId` on the friend; one converted while the quote card's box was
         ticked (customer #1044, 25 September) still carried the fee box, and this run would have
         added the $30 the night their lights were marked done. The office's box cannot overrule her. */
      if (cust.referredByCustomerId) return false;
      return cust.chargeNewMemberFee === true;
    }

    /* ⭐ "EMAIL THEM THEIR UPDATED INVOICE AT 7 PM" ([[MON-95]]). Addie: "even if it already went
       out with updated price if the price got changed". The office ticks it on the Invoice List;
       it is `resendInvoiceTonight` on the INVOICE. Read once, by one single-field query (no
       composite index), so an ordinary night costs one read rather than one per bill.
       ⛔ A FAILED READ RESENDS NOBODY and never stops the run: the bills that are due still go. */
    const resendKeys = new Set();
    try {
      const rsSnap = await db.collection('invoices').where('resendInvoiceTonight', '==', true).get();
      rsSnap.forEach(function (d) { resendKeys.add(d.id); });
    } catch (e) { console.error('Nightly invoice: could not read the resend ticks, so none were resent tonight', e); }

    for (const [invoiceKey, houses] of payerGroups) {
      try {
        /* Who is on this bill at all — see houseIsOnTheBillServer. A house sitting
           the season out is not one of the houses the hold below waits for, because
           no crew is ever sent to it. */
        const active = houses.filter(function (h) { return houseIsOnTheBillServer(h.data); });
        if (!active.length) continue;

        // Nothing to do unless at least one of them is waiting on its first bill.
        let unbilled = active.filter(function (h) { return !h.data.invoiceEmailSent; });
        /* ⭐ A RESEND TREATS EVERY HOUSE AS WAITING ([[MON-95]]), so it walks the ordinary path:
           the same hold, the same billing writes (each is guarded, so a second pass charges
           nothing twice — the join fee by newMemberFeeApplied, carried charges and credits by
           being zeroed when drawn), and the same email, built from the bill as it stands now. */
        const resend = resendKeys.has(invoiceKey);
        if (resend) unbilled = active;
        if (!unbilled.length) continue;      // this payer was billed on an earlier run

        /* Whose bill this is — see payerHouseOfServer. Resolved BEFORE the hold
           below, because a held bill has to be reported against the same house the
           bill would have been addressed to. */
        const payer = payerHouseOfServer(invoiceKey, active);
        /* ⭐ AN INVOICE PER HOUSE, WHEN THE ACCOUNT ASKS FOR IT ([[MON-87]]). Addie: "if
           someone has two houses on there account we can send one invoice or send two
           seperate invoices based on what they want." Ticked, each house is emailed its
           own share the night THAT house is finished, instead of the whole bill waiting
           for the last one. The billing writes below are the account's, exactly as
           before: one invoice, one join fee, one carried charge, one credit drawn. */
        const separate = billWantsSeparateServer(active);

        // HOLD until every active house is finished. A house still needing a
        // fix counts as unfinished - the whole bill waits for the fix.
        const blockedByFix = active.filter(function (h) { return h.data.completed === true && h.data.needsFix; });
        const notDoneYet = active.filter(function (h) { return h.data.completed !== true; });
        const readySeparate = separate
          ? unbilled.filter(function (h) { return h.data.completed === true && !h.data.needsFix; })
          : [];
        if ((blockedByFix.length || notDoneYet.length) && !readySeparate.length) {
          if (blockedByFix.length) skippedNeedsFix++; else skippedNotDone++;
          await reportHeldBill({
            payer: payer, active: active,
            blockedByFix: blockedByFix, notDoneYet: notDoneYet,
            heldNames: heldNames
          });
          continue;
        }
        /* ⚠ AND THE SAME RUN CLEARS IT, for the reason the no-email flag clear a few
           lines below spells out: a flag with only one way in is the sticky bug this
           file has already been bitten by. Reached only once nothing is holding the
           bill, so the tag goes the night the last house is finished. */
        /* A Separate account with one house still waiting is still held for that
           house, so the tag only comes off once nothing is waiting. */
        if (!blockedByFix.length && !notDoneYet.length) await clearHeldBill(payer);

        const withEmail = active.find(function (h) { return !!h.data.email; });
        const email = payer.data.email || (withEmail ? withEmail.data.email : '');
        /* ⚠ THE SAME RUN CLEARS IT. A flag with only one way in is the sticky
           bug this file has already been bitten by; the writer that sets it is
           the only thing that should decide it is over. Written only when it is
           actually set, so an ordinary night writes nothing extra to ~960
           records. */
        if (payer.data.cannotBillNoEmail) {
          await tryFirestore('no-email flag clear', () =>
            db.collection('jobAddresses').doc(payer.id).update({
              cannotBillNoEmail: false, cannotBillNoEmailAt: null
            }));
        }

        const phone = digitsOnly(payer.data.phone);
        const groupSum = active.reduce(function (s, h) { return s + (Number(h.data.housePrice) || 0); }, 0);

        const invRef = db.collection('invoices').doc(invoiceKey);
        const invSnap = await invRef.get();
        const inv = invSnap.exists
          ? invSnap.data()
          : { install: groupSum, removal: 0, deposit: 0, name: payer.data.name, phone: phone, email: email };

        /* An existing single-house invoice keeps whatever total the office put
           on it - exactly how this has always behaved. A payer with more than
           one house is re-summed from their house prices, because that is the
           bug being fixed here: house two's price was never being added. */
        /* Re-add the $30 join fee when re-summing. groupSum is house prices
           only, so overwriting install with it dropped a fee an earlier run had
           already folded in — and the isNewMember block below won't put it back,
           because newMemberFeeApplied is already true. syncPayerInvoice in
           admin.html does exactly this; the two must agree. */
        if (invSnap.exists && active.length > 1) {
          inv.install = groupSum + (inv.newMemberFeeApplied ? NEW_MEMBER_FEE : 0);
        }

        const isNewMember = active.some(function (h) { return looksLikeNewMember(h.data); });
        if (isNewMember && !inv.newMemberFeeApplied) {
          inv.install = (Number(inv.install) || 0) + NEW_MEMBER_FEE;
          inv.newMemberFeeApplied = true;
          /* ⭐ WHEN THE $30 JOIN FEE WAS CHARGED (added 2026-08-28). Addie: "Everything
             that can be changed for members or added to members account including 30
             dollars fees ... should be dated." The flag said IF, never WHEN — and this
             is the one fee with no note of its own to carry a date, because it is folded
             straight into `install` rather than listed like the change fee.
             ⚠ Start New Season sets the flag back to false, so this is stamped afresh
             each season and answers "when were they charged it THIS year", which is the
             question asked when a customer queries their bill.

             ⛔ AND IT USED TO SAY `Timestamp.fromMillis(nowMs)`, WHICH BILLED NOBODY
             (live 2026-09-18 to 2026-10-02). There is no `nowMs` in this function and
             never was — the only declarations of that name in the file are a `const`
             inside portalSave's lights branch and a parameter of runLateFeeBatch, neither
             of them in scope here. Reading an undeclared identifier throws.
             ⚠ WHAT THAT COST, and the order is the whole of it: the throw landed in the
             per-payer catch a few hundred lines below, so the payer was counted as an
             error and skipped — BEFORE `invRef.set`. So no invoice document was written at
             all, nothing reached their member portal, no record existed anywhere of what
             was owed, `invoiceEmailSent` was never set, and the same failure repeated
             every night for a fortnight.
             ⚠ SO IT WAS EXACTLY THE NEW MEMBERS, AND ONLY THEM. `chargeNewMemberFee ===
             true` is the one thing that reaches this branch, so a returning customer
             billed perfectly throughout and nothing looked wrong on any screen. One
             fixture with that single field flipped proves it both ways — see
             new-member-billed.test.js, and nightly-invoice.test.js, which runs the same
             pair alongside the held-bill report.
             ⚠ AND EVERY CHECK ON THIS FUNCTION PASSED THE WHOLE TIME, because they all
             read the source as TEXT and the source looks right. A regex cannot see scope.
             That is the lesson Suite 10 wrote down for syncPayerInvoice — "a regex cannot
             catch an undefined variable" — arriving a second time in the same family of
             code, and the reason the new gate RUNS this function against a fake Firestore
             rather than matching it.
             ⚠ `Timestamp.now()`, the same call `invoicedAt` makes eleven lines below — a
             real Timestamp rather than a server sentinel, because the {{due_date}} maths
             further down reads this invoice back inside the same run. */
          inv.newMemberFeeAppliedAt = admin.firestore.Timestamp.now();
        }
        if (inv.install == null) inv.install = groupSum;

        /* ⭐ A LIGHT CHANGE MADE AFTER LAST SEASON'S BILL HAD ALREADY GONE OUT,
           now falling due. Owner: "if invoice has already been sent out but they
           change there lights after invoice is sent out than the 30 dollars will
           be charged for next season."

           Nothing re-opens a sent invoice — invoiceEmailSent is only cleared by
           Start New Season — so portalSave parks the charge on the CUSTOMER as
           carryoverCharge, which Start New Season does not touch, and it lands
           here on the night their lights go back up. The exact mirror of
           carryoverCredit below, and it is applied FIRST so a credit can be
           drawn against the higher balance rather than against a total that is
           about to grow.

           ⚠ SUMMED ACROSS THE WHOLE GROUP, not read off the payer alone. The
           person who changed their colours is not always the person who pays —
           a child on a parent's bill is the ordinary case here — so a charge
           read only from payer.data would silently never be collected. */
        let chargesApplied = 0;
        const chargeHouses = active.filter(function (h) {
          return (Number(h.data.carryoverCharge) || 0) > 0;
        });
        if (chargeHouses.length) {
          const carriedNotes = [];
          chargeHouses.forEach(function (h) {
            const amt = Number(h.data.carryoverCharge) || 0;
            chargesApplied += amt;
            /* Name the house on a multi-property bill, or the customer sees a
               $30 line and no way to tell which of their houses it is for. */
            const where = active.length > 1 ? (' — ' + (h.data.address || h.data.name || '')) : '';
            const own = Array.isArray(h.data.carryoverChargeNotes) ? h.data.carryoverChargeNotes : [];
            if (own.length) {
              own.forEach(function (n) {
                carriedNotes.push({
                  amount: Number(n.amount) || 0,
                  reason: (n.reason || 'Light change') + ' (carried from last season)' + where,
                  date: n.date || new Date().toISOString(),
                  /* Whose house it is, so an account sent an invoice per house puts the
                     charge on THAT house's invoice ([[MON-87]]). */
                  houseId: h.id
                });
              });
            } else {
              carriedNotes.push({ amount: amt,
                reason: 'Light change (carried from last season)' + where,
                date: new Date().toISOString(), houseId: h.id });
            }
          });
          if (chargesApplied > 0) {
            inv.changeFees = (Number(inv.changeFees) || 0) + chargesApplied;
            inv.changeFeeNotes = (Array.isArray(inv.changeFeeNotes) ? inv.changeFeeNotes : [])
              .concat(carriedNotes);
          }
        }

        // Draw down any credit the customer carried over (e.g. a referral earned
        // while already paid up). Credit only reduces the balance to $0; whatever
        // is left keeps waiting on the customer for the next invoice. Carryover
        // lives on the payer's own record, since the invoice is theirs.
        let carryoverApplied = 0;
        const carryAvail = Number(payer.data.carryoverCredit) || 0;
        if (carryAvail > 0) {
          const grossNow = (Number(inv.install) || 0) + (Number(inv.removal) || 0) + (Number(inv.changeFees) || 0);
          const preBalance = Math.max(0, grossNow - (Number(inv.credits) || 0) - (Number(inv.deposit) || 0));
          carryoverApplied = Math.min(carryAvail, preBalance);
          if (carryoverApplied > 0) {
            inv.credits = (Number(inv.credits) || 0) + carryoverApplied;
            inv.creditNotes = (Array.isArray(inv.creditNotes) ? inv.creditNotes : [])
              .concat([{ amount: carryoverApplied, reason: 'Carryover credit', date: new Date().toISOString() }]);
          }
        }

        /* Record which houses this bill covers, exactly as syncPayerInvoice does
           in admin. Three things downstream read it and behave wrongly without
           it: the printed invoice drops back to one summary line instead of a
           row per property, the invoice list shows no addresses, and - worst -
           the "multi-house invoice, prices left unchanged" guard stops firing,
           so editing the Amount would write the whole combined total back as a
           single house's price. */
        inv.billedHouseIds = active.map(function (h) { return h.id; });

        const status = computeInvoiceStatusServer(inv.install, inv.removal || 0, inv.deposit || 0, inv.credits || 0, inv.changeFees || 0);
        inv.status = status;
        inv.name = inv.name || payer.data.name || '';
        inv.email = inv.email || email;
        inv.phone = inv.phone || phone;
        /* The date this invoice was ISSUED, stamped once and never moved after.
           It was read in four places — the {{due_date}} on the email below, the
           printed invoice's date, the Overdue flag, and the office copy of the
           due-date maths — and written in none of them, so all four silently
           ran off updatedAt instead. updatedAt moves every time anybody touches
           the record, so correcting a spelling in someone's name pushed their
           due date another 30 days out and un-flagged a genuinely overdue bill.
           A real Timestamp (not a server sentinel) so the {{due_date}} maths a
           few lines below reads it back on this very first run. */
        if (!inv.invoicedAt) inv.invoicedAt = admin.firestore.Timestamp.now();
        inv.updatedAt = admin.firestore.FieldValue.serverTimestamp();
        await invRef.set(inv, { merge: true });

        /* Clear the carried light-change charges off the houses that owed them,
           immediately after the invoice write and for exactly the reason given
           for the credit below: if this waited for a successful send and the
           email failed, the invoice would keep the $30 while carryoverCharge
           stayed set, and the next run would charge it a second time.

           ⚠ Each house is cleared on its OWN record, because that is where the
           charge was raised — clearing only the payer would leave a sibling
           house owing it forever and billing it again every season. */
        if (chargesApplied > 0) {
          for (const h of chargeHouses) {
            try {
              await h.ref.update({ carryoverCharge: 0, carryoverChargeNotes: [] });
            } catch (e) {
              console.error('[HU] clearing a carried light-change charge failed for ' + h.id, e);
            }
          }
        }

        // Draw the used carryover off the customer NOW, right after the invoice
        // write - NOT after the email. If it waited for a successful send and the
        // email failed, the invoice would keep the applied credit while
        // carryoverCredit stayed full, and the next run would apply it a second
        // time (double credit = under-charge). Writing it here makes the two
        // docs consistent even if the email later fails.
        if (carryoverApplied > 0) {
          const carryLeft = Math.max(0, carryAvail - carryoverApplied);
          await payer.ref.update({
            carryoverCredit: carryLeft,
            carryoverNotes: carryLeft > 0
              ? [{ amount: carryLeft, reason: 'Carryover credit remaining', date: new Date().toISOString() }]
              : []
          });
        }

        /* ⭐ THE BILL IS RAISED EVEN WHEN THERE IS NOWHERE TO SEND IT (moved 2026-08-30).
           Addie: "How invoice bills. So if no email on file than invoice by phone for
           member portal. I'll send invoices that only have phone number on file myself."

           ⚠ THIS BLOCK USED TO SIT ABOVE THE INVOICE WRITE, so a payer with no email got
           no invoice DOCUMENT at all — not merely no email. Their member portal, which
           they sign into with their phone, had nothing to show them, and the work stayed
           unbilled with no record anywhere of what was owed. Moving it here is the whole
           change: everything above has already run, so the invoice exists, the join fee is
           on it, a carried charge has landed and a carryover credit has been drawn.

           ⚠ IT MUST STAY BELOW THE CARRYOVER DRAWDOWN, and that ordering is the reason the
           block moved HERE rather than a few lines earlier. Both the charge-clearing and
           the credit drawdown are written immediately after the invoice so the two
           documents agree even if what follows fails; skipping out above them would leave
           the invoice holding a credit the customer still has in full, and the next run
           would apply it a second time.

           ⚠ AND `invoiceEmailSent` IS DELIBERATELY NOT SET. It means the bill has gone
           out, and it has not — so they stay on tomorrow night's list and in the nightly
           summary until somebody deals with them, which is what "I'll send those myself"
           needs. Re-running is safe: the fee is guarded by `newMemberFeeApplied`, the
           carried charge was cleared off each house, the credit was drawn off the payer,
           and the note below only posts once.

           ⚠ AND IT IS STILL COUNTED AND NAMED in the nightly text. The count now means
           "billed, but you must send it" rather than "skipped entirely"; the summary
           wording says so. */
        /* No email address anywhere in this payer's group, so there is nothing
           to send an invoice to. This used to be a bare `continue`: not counted
           as sent, skipped or errored, so the nightly text read "0 sent, 0
           errors" and looked healthy while an installed house went unbilled all
           season. A phone-only signup is the ordinary case for a phone enquiry,
           so this is not rare. Counted and named now, and Health Check has a
           matching "Customer with no email address" row. */
        /* ⭐ THE OFFICE ALREADY GAVE THEM THIS INVOICE BY HAND (EM-28, 2026-10-12).
           Addie: "can we make a place in invoice were we can check mark if someone got
           there invoice manually as well in case we did that seperate from the report".
           The tick on the Invoices list (and a by-hand send from the Invoices tab) writes
           invoiceSentByHand on every house on the bill, and this is the one place the run
           reads it: NO EMAIL GOES OUT, and the bill is marked as having gone, so it is
           not counted or chased again.
           ⛔ IT SITS HERE, BELOW EVERY BILLING WRITE, AND MUST STAY THERE. The tick means
           "do not email them", never "do not bill them": the invoice, the join fee, a
           carried charge and a carryover credit have all landed above. Skipping out
           earlier would waive real money because of a checkbox about paper.
           ⚠ ABOVE the no-email branch on purpose — a phone-only customer handed their
           invoice is exactly who this is for, and they must stop being named nightly.
           ⚠ invoiceEmailSentAt IS NOT STAMPED: nothing was emailed by this run, and the
           history line built from that date says "Invoice emailed to them". */
        /* ⚠ A RESEND TICK OVERRULES IT FOR TONIGHT ([[MON-95]]): ticking both is asking for the email. */
        if (!resend && active.some(function (h) { return h.data.invoiceSentByHand === true; })) {
          for (const h of (separate ? readySeparate : active)) {
            await h.ref.update({ invoiceEmailSent: true });
          }
          if (payer.data.cannotBillNoEmail) {
            await tryFirestore('by-hand clears the no-email flag', () =>
              db.collection('jobAddresses').doc(payer.id).update({
                cannotBillNoEmail: false, cannotBillNoEmailAt: null
              }));
          }
          sentByHandCount++;
          sentByHandNames.push(payer.data.name || payer.data.address || payer.id);
          continue;
        }

        if (!email) {
          /* A resend with nowhere to go is over: it is named below as no-email, like any bill. */
          if (resend) await tryFirestore('resend flag clear (no email)', () => invRef.update({ resendInvoiceTonight: false }));
          skippedNoEmail++;
          noEmailNames.push(payer.data.name || payer.data.address || payer.id);
          /* ⭐ AND IT LANDS ON THE CUSTOMER, NOT ONLY IN LAST NIGHT'S TEXT
             (hole H, 2026-08-21). Counting them fixed the "0 sent, 0 errors"
             lie; it did not make the work findable. A number in a nightly
             summary is the same number every night, so it reads as background
             noise while an installed house — materials, a crew's day, a bundle
             made — goes unbilled all season.

             With the flag on the record the office can filter All Customers,
             see who they are and go and get an email address.

             ⚠ SET AND CLEARED BY THE SAME RUN, so it cannot go stale the way
             maybeNextYear did — one writer, one rule. A customer who gains an
             email is cleared on the next nightly pass, and the office screen
             does not even wait for that: the tag also checks live that they
             still have no email, so it disappears the moment one is typed.
             Stored flag, derived display — the same shape as derivedDoneFor.

             ⚠ AND THE NOTE GOES UP ONCE, not nightly. Guarded on the flag not
             already being set: a note every night for the same house is how
             somebody learns to ignore the folder. */
          if (!payer.data.cannotBillNoEmail) {
            await tryFirestore('no-email flag', () =>
              db.collection('jobAddresses').doc(payer.id).update({
                cannotBillNoEmail: true,
                cannotBillNoEmailAt: admin.firestore.FieldValue.serverTimestamp()
              }));
            await tryFirestore('no-email note', () =>
              db.collection('messages').add({
                topic: 'Cannot Be Billed', folder: 'System',
                name: payer.data.name || '', phone: payer.data.phone || '', email: '',
                contactMethod: '',
                /* ⚠ THE NOTE SAID THEY HAD NOT BEEN CHARGED, and since 2026-08-30 that is
                   no longer true — the invoice is raised and waiting in their portal, and
                   only the sending is manual. Left as it was, this note described the one
                   customer whose bill DOES exist as one who had been missed entirely. */
                message: (payer.data.name || 'A customer') + ' has no email address ' +
                         'anywhere on their bill. Their invoice has been raised and is ' +
                         'waiting in their member portal, which they sign into with their ' +
                         'phone \u2014 but nothing could be emailed, so it needs sending by ' +
                         'hand. They are in All Customers under the "Cannot Be Billed" ' +
                         'filter. Adding an email address clears this by itself.',
                autoQueuedToWarehouse: false, needsReassign: false,
                createdAt: admin.firestore.FieldValue.serverTimestamp()
              }));
          }
          continue;
        }


        /* ⭐ ONE EMAIL, OR ONE PER FINISHED HOUSE ([[MON-87]]). A combined account is a
           single pass over the whole bill, exactly as it always was. A Separate account is
           one pass per house that is finished and not yet emailed: that house's own share
           (houseBalancesServer), its own name, its own portal link, and its OWN email
           address where it has one ([[MON-89]], "add an email option on for the seperate
           account"), falling back to the payer's. */
        const accountStatus = status;
        const separateBals = separate ? houseBalancesForBillServer(invoiceKey, inv, active) : [];
        const joinerId = (active.find(function (h) { return h.data.chargeNewMemberFee === true && !h.data.referredByCustomerId; }) || payer).id;
        const units = separate ? readySeparate : [null];
        const unitsSent = [];
        for (let unitIndex = 0; unitIndex < units.length; unitIndex++) {
        const unitHouse = units[unitIndex];
        const uBal = unitHouse ? (separateBals.find(function (r) { return r.id === unitHouse.id; }) || null) : null;
        if (unitHouse && !uBal) throw new Error('No share of the bill found for ' + (unitHouse.data.name || unitHouse.id));
        /* ⭐ A HOUSE ALREADY PAID FOR GETS NO INVOICE ([[MON-93]]). Addie: "if they already
           paid there invoice or once they pay there invoice that invoice disapears", and "if
           owner pays it disapears from the seperate accounts payment too." Marked sent so a
           later run does not pick it up again; the owner's summary still lists it as Paid. */
        if (uBal && uBal.due <= 0) {
          /* ⚠ NO invoiceEmailSentAt: the history prints that date as "Invoice emailed to them". */
          await unitHouse.ref.update({ invoiceEmailSent: true });
          continue;
        }
        const uHouses = unitHouse ? [unitHouse] : active;
        const uWho = unitHouse || payer;
        const uEmail = (unitHouse && unitHouse.data.email) || email;
        const uNewMember = unitHouse ? (isNewMember && !!inv.newMemberFeeApplied && unitHouse.id === joinerId) : isNewMember;
        /* One house reads exactly as it always has. Two or more get a line per
           address so the customer can see what each one cost - the whole point
           of a combined bill is that it still itemises. */
        function feetLineFor(c) {
          const feet = Number(c.measuredFeet) || 0;
          const basePrice = Number(c.housePrice) || 0;
          return (feet && perFootRate)
            ? ('Installation service \u2014 ' + feet + ' ft @ $' + perFootRate.toFixed(2) + '/ft = $' + basePrice.toFixed(2))
            : ('Installation service = $' + basePrice.toFixed(2));
        }
        const feetLine = uHouses.length === 1
          ? feetLineFor(uHouses[0].data)
          : uHouses.map(function (h) {
              const where = h.data.address || h.data.street || 'This address';
              return '<b>' + where + '</b><br>' + feetLineFor(h.data);
            }).join('<br><br>');
        /* ⚠ THE FIGURE COMES FROM THE CONSTANT, NEVER TYPED OUT (fixed 2026-09-07).
           This line read 'Installation fee = $30.00' as a literal while the fee itself
           was NEW_MEMBER_FEE = 25 and admin.html's copy of the same email rendered
           fmtMoney(NEW_MEMBER_FEE) — so the NIGHTLY invoice told every new member $30.00
           and charged them $25, and its own line items did not add up to its own total,
           while a hand-sent invoice for the same customer said $25.00. Two renderers,
           one email, one of them holding a number by hand: the {{photo}} shape, in the
           one place where it is money on a customer's bill. */
        const newMemberLine = uNewMember ? ('Installation fee = $' + NEW_MEMBER_FEE.toFixed(2)) : '';

        const changeFeesTotal = Number(inv.changeFees) || 0;
        /* A house's own invoice carries that house's share and nothing else; what has
           been paid or credited towards it is folded into "paid", which is why its
           credit lines are left off — they are the account's, spread over the houses. */
        const total = uBal ? uBal.charge : (Number(inv.install) || 0) + (Number(inv.removal) || 0) + changeFeesTotal;
        const credits = uBal ? 0 : (Number(inv.credits) || 0);
        const paid = uBal ? uBal.paid : (Number(inv.deposit) || 0);
        const amountDue = uBal ? uBal.due : Math.max(0, total - credits - paid);
        const status = uBal ? computeInvoiceStatusServer(total, 0, paid, 0, 0) : accountStatus;
        const uCreditNotes = uBal ? [] : (Array.isArray(inv.creditNotes) ? inv.creditNotes : []);
        const uFeeNotes = (Array.isArray(inv.changeFeeNotes) ? inv.changeFeeNotes : []).filter(function (f) {
          if (!uBal) return true;
          const tag = f && f.houseId != null ? String(f.houseId) : '';
          return tag ? tag === uWho.id : uWho.id === payer.id;
        });
        const creditLines = uCreditNotes
          .map(function (c) { return (c.reason || 'Credit') + ' = -$' + (Number(c.amount) || 0).toFixed(2); })
          .join('<br>');
        // Light-change fees show as their own positive line(s) on the invoice.
        const feeLines = uFeeNotes
          .map(function (f) { return (f.reason || 'Light change fee') + ' = $' + (Number(f.amount) || 0).toFixed(2); })
          .join('<br>');

        const isPaidTpl = status === 'Paid in Full';
        const standardName = isPaidTpl ? NIGHTLY_PAID_TEMPLATE : NIGHTLY_UNPAID_TEMPLATE;
        let templateName = nightlyInvoiceTemplateNameServer(nightlyTplSettings, isPaidTpl);
        // Match on a flattened name (dashes, spacing and case ignored) rather
        // than the exact characters: an em dash, en dash and hyphen are
        // indistinguishable in a text box, and an invoice must not fall back to
        // the built-in wording just because someone typed a hyphen.
        let tplSnap = await findTemplateSnapByName(templateName);
        /* A picked template that has since been deleted or renamed: drop back to the
           standard one rather than straight to the built-in wording, and say so. */
        if (tplSnap.empty && templateName !== standardName) {
          if (errors.length < 10) errors.push('Picked template not found, used the standard one instead: ' + templateName);
          templateName = standardName;
          tplSnap = await findTemplateSnapByName(templateName);
        }
        let body;
        let tplData = null;
        if (tplSnap.empty) {
          // A missing or renamed template must NOT silently stop billing. Fall
          // back to a built-in body (with all the tokens) so the invoice still
          // goes out; note it in the run log so staff can restore the template.
          body = status === 'Paid in Full'
            ? 'Hi {{name}},<br><br>Thank you — your Christmas lights invoice is paid in full.<br><br>{{feet_line}}<br>{{new_member_fee_line}}<br>{{fee_lines}}<br>{{credit_lines}}<br><br>Amount paid: {{amount_paid}}<br><br>{{view_portal_button}}<br><br>— Highlighting Utah'
            : 'Hi {{name}},<br><br>Here is your Christmas lights invoice.<br><br>{{feet_line}}<br>{{new_member_fee_line}}<br>{{fee_lines}}<br>{{credit_lines}}<br><br>Amount due: {{amount_due}}<br>Please pay by {{due_date}}.<br><br>Pay your invoice here:<br><br>{{pay_button}} {{venmo_button}}<br><br>Questions? {{message_link}}<br><br>— Highlighting Utah';
          if (errors.length < 10) errors.push('Template missing, used built-in fallback: ' + templateName);
        } else {
          tplData = tplSnap.docs[0].data();
          body = tplData.body || '';
        }
        /* ⚠ THE ONE EMAIL EVERY CUSTOMER GETS, sent by a run nobody is watching.
           A blank subject line on a bill is what makes it look like spam. */
        const invoiceSubject = templateSubjectOr(tplData, status === 'Paid in Full'
          ? 'Your Highlighting Utah invoice \u2014 paid in full'
          : 'Your Highlighting Utah invoice');

        const token = await ensureToken(uWho.id, uWho.data);
        const portalUrl = 'https://highlightingutah.com/#/payment' + (token ? ('?token=' + token) : '');
        const messagesUrl = 'https://highlightingutah.com/#/contact';
        const venmoUrl = 'https://venmo.com/HighLightingUtah?txn=pay&amount=' + amountDue.toFixed(2) + '&note=' + encodeURIComponent('Christmas Lights');
        const btnStyleGold = 'display:inline-block; padding:12px 28px; border-radius:8px; text-decoration:none; font-weight:bold; font-family:Arial,sans-serif; font-size:15px; margin:6px 8px 6px 0; background:#D89F3D; color:#1E3B2C;';

        // The same calendar the printed invoice and the Overdue flag read, worked
        // out from the invoice's own timestamp so all three always agree. This is
        // the date the CUSTOMER is told, so it is the one that matters most.
        const issuedOn = (inv.invoicedAt && inv.invoicedAt.toDate) ? inv.invoicedAt.toDate()
                       : ((inv.updatedAt && inv.updatedAt.toDate) ? inv.updatedAt.toDate() : new Date());
        const dueOn = invoiceDueDateServer(issuedOn);
        /* ⛔ IN UTAH TIME (2026-10-14). The server runs in UTC, and the 7 PM run is after 6 PM
           Mountain, so a date formatted without a zone was TOMORROW's: SuAnne's invoice, emailed
           Oct 12 at 7:36 PM, read "Issued Oct 13". Every date this file prints says the zone. */
        const niceDay = function (dt) { return dt.toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' }); };
        /* The invoice itself, under the wording (EM-27) — the block admin.html's test
           copy draws, from the figures this run just billed. ⚠ BEFORE any code is
           filled in: the placing rule reads the codes. `active` is the list the total
           was summed from, so the rows and the amount cannot drift. */
        body = invoiceEmailPlaceServer(body, invoiceEmailBlockServer({
          rows: invoiceEmailRowsServer({
            rate: perFootRate,
            houses: uHouses.map(function (h) {
              return { address: h.data.address || h.data.street || '', feet: h.data.measuredFeet, price: h.data.housePrice };
            }),
            removal: inv.removal,
            newMemberFee: uNewMember ? NEW_MEMBER_FEE : 0,
            feeNotes: uFeeNotes,
            creditNotes: uCreditNotes
          }),
          total: Math.max(0, total - credits), paid: paid, amountDue: amountDue, status: status,
          issued: niceDay(issuedOn), due: niceDay(dueOn),
          season: issuedOn.getFullYear(),
          invoiceNo: invoiceEmailNumberServer(invoiceKey, issuedOn.getFullYear()) + (uBal ? ('-' + (uWho.data.customerNumber || (unitIndex + 1))) : ''),
          properties: uHouses.length,
          billTo: { name: uWho.data.name, address: uWho.data.address, phone: uWho.data.phone },
          biz: invoiceBiz, venmo: 'HighLightingUtah',
          paidOn: (inv.lastPaymentAt && inv.lastPaymentAt.toDate) ? niceDay(inv.lastPaymentAt.toDate()) : ''
        }));

        body = body.split('{{name}}').join(uWho.data.name || 'there');
        body = body.split('{{feet_line}}').join(feetLine);
        body = body.split('{{new_member_fee_line}}').join(newMemberLine);
        body = body.split('{{credit_lines}}').join(creditLines);
        body = body.split('{{fee_lines}}').join(feeLines);
        body = body.split('{{due_date}}').join(dueOn.toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' }));
        body = body.split('{{amount_due}}').join('$' + amountDue.toFixed(2));
        body = body.split('{{amount_paid}}').join('$' + paid.toFixed(2));
        body = body.split('{{portal_link}}').join(portalUrl);
        body = body.split('{{portal_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">Log Into Your Portal</a>');
        // Same destination as portal_button; separate wording so a bill can say
        // "Pay Your Invoice" and a receipt can say "View Your Portal".
        body = body.split('{{pay_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">Pay Your Invoice</a>');
        body = body.split('{{view_portal_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">View Your Portal</a>');
        body = body.split('{{venmo_link}}').join(venmoUrl);
        body = body.split('{{venmo_button}}').join('<a href="' + venmoUrl + '" style="' + btnStyleGold + '">Pay with Venmo</a>');
        body = body.split('{{message_link}}').join(messagesUrl);
        /* ⚠ THE PLURAL SPELLINGS ARE WHAT THE TEMPLATE EDITOR OFFERS, and this send only
           ever resolved the singular — a one-character trap that mails a bill with
           `{{messages_link}}` printed in it. Aliased rather than renamed: templates
           already written against either spelling must both keep working. */
        body = body.split('{{messages_link}}').join(messagesUrl);
        body = body.split('{{messages_button}}').join('<a href="' + messagesUrl + '" style="' + btnStyleGold + '">Send Us A Message</a>');
        /* ⭐ {{houses_block}} / {{houses_list}} NAME THE HOUSES ON A SHARED BILL, and
           until 2026-10-06 this send resolved NEITHER — so the one token an office would
           reach for on a multi-house invoice was mailed to the customer as its own
           characters. admin.html's `resolveLinkTokens` handles both and its own comment
           says "Any template can use it", which is exactly the invitation that makes this
           bite. The {{photo}} failure of 2026-08-17, in the email that asks for money.
           ⛔ ALIASED TO THE PER-HOUSE BLOCK THIS RUN ALREADY BUILT, never a second
           renderer. `feetLine` already names every address on the bill with its own
           footage, summed into the one total printed below it — so the two can never
           disagree about who is on the bill or what it comes to. A server copy of
           `billedHousesEmailBlock` would be a parity pair to keep in step for ever, and
           this repo has been bitten four times by two renderers of one claim.
           ⚠ RESOLVES TO NOTHING for an ordinary one-house customer, matching the office
           renderer: a heading reading "who you are paying for" above a single address is
           a question nobody asked. */
        const housesBlock = uHouses.length > 1 ? feetLine : '';
        body = body.split('{{houses_block}}').join(housesBlock);
        body = body.split('{{houses_list}}').join(housesBlock);
        /* The invoice total before payments — the same expression the payment-received
           email uses, so the two agree. */
        body = body.split('{{amount_total}}').join('$' + Math.max(0, total - credits).toFixed(2));
        body = body.split('{{setup_fee_line}}').join(newMemberLine);
        body = body.replace(/\n/g, '<br>');
        /* ⛔ AND NOTHING UNRESOLVED EVER REACHES A CUSTOMER'S BILL (2026-10-06).
           The template editor offers ~52 codes; this send resolves the ones that mean
           something on an invoice. Every other one — {{photo}}, {{rsvp_yes_button}},
           {{gate_code}}, a plain typo — used to be mailed out as literal characters,
           because a `split().join()` chain simply leaves alone what it does not know.
           ⚠ STRIPPED **AND COUNTED**, which is the whole of it. `rsvp-text-wording`'s own
           lesson from the literal {{photo}} this app once mailed: "the lesson was not that
           the token was wrong — it was that nothing was counting what it could not
           render." A bill with a code printed in it looks broken to the customer and is
           invisible to us; a bill missing a line is a template the run NAMES in its log,
           so the office can fix the template rather than the customer ringing up.
           ⚠ The customer's own text is never touched — only `{{...}}` shapes. */
        const leftover = [...new Set(body.match(/\{\{[a-zA-Z_]+\}\}/g) || [])];
        if (leftover.length) {
          body = body.replace(/\{\{[a-zA-Z_]+\}\}/g, '');
          if (errors.length < 10) {
            errors.push('Invoice template has codes this send cannot fill, so they were '
              + 'left out of ' + (payer.data.name || payer.id) + "'s bill: "
              + leftover.join(' ') + ' — fix the template (' + templateName + ').');
          }
        }

        const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            service_id: serviceId,
            template_id: templateId,
            user_id: publicKey || '',
            accessToken: privateKey,
            template_params: { to_email: uEmail, to_name: uWho.data.name || '', subject: invoiceSubject, body: body, message: body }
          })
        });
        if (!res.ok) {
          const text = await res.text();
          throw new Error('EmailJS send failed: ' + text);
        }

        /* ⭐ THE ACCOUNT OWNER GETS A COPY OF EVERY HOUSE'S INVOICE ([[MON-92]]). Addie:
           "both invoices will go out to the owner as well as one with which houses are paid
           and which houses aren't paid." A house on the account with its own email is sent
           its invoice above; the owner is sent the same invoice here. ⚠ A FAILED COPY IS
           NAMED IN THE RUN LOG AND NEVER UNDOES THE HOUSE'S OWN SEND, which has gone. */
        if (unitHouse && unitHouse.id !== payer.id && email &&
            String(uEmail).toLowerCase().trim() !== String(email).toLowerCase().trim()) {
          const copy = await sendEmailJsServer(serviceId, templateId, publicKey, privateKey, email,
            payer.data.name || '', 'Copy for you: ' + invoiceSubject, body);
          if (!copy.ok && errors.length < 10) {
            errors.push('The owner\'s copy of ' + (uWho.data.name || uWho.id) + '\'s invoice did not send: ' + copy.why);
          }
        }
        unitsSent.push(uWho.id);

        // Carryover was already drawn down with the invoice write above, so here
        // we only mark the email sent - on EVERY house the bill covered, so no
        // house in the group can trigger a second invoice on a later run.
        for (const h of uHouses) {
          await h.ref.update({
            invoiceEmailSent: true,
            invoiceEmailSentAt: admin.firestore.FieldValue.serverTimestamp()
          });
        }
        sentCount++;
        }
        /* ⭐ AND ONE SUMMARY TO THE OWNER: which houses are paid and which are not ([[MON-92]]).
           Sent once per run, only when this run sent one or more of the account's per-house
           invoices, and only to an owner with an email. Figures are houseBalancesServer's,
           the same as each house's own invoice. */
        if (separate && unitsSent.length && email) {
          const summary = ownerHouseSummaryServer(payer.data.name || '', active, separateBals);
          const sres = await sendEmailJsServer(serviceId, templateId, publicKey, privateKey, email,
            payer.data.name || '', 'Your account: which houses are paid', summary);
          if (!sres.ok && errors.length < 10) {
            errors.push('The paid / not paid summary for ' + (payer.data.name || payer.id) + ' did not send: ' + sres.why);
          }
        }
        /* The resend is done: cleared only here, after the send, so a send that throws leaves
           the tick on and tomorrow's run tries again. */
        if (resend) {
          resentCount++;
          await tryFirestore('resend flag clear', () => invRef.update({
            resendInvoiceTonight: false,
            resendInvoiceSentAt: admin.firestore.FieldValue.serverTimestamp()
          }));
        }
      } catch (err) {
        errorCount++;
        errors.push(String((err && err.message) || err));
      }
    }

    const result = {
      dateStr: todayStr, sentCount, skippedNeedsFix, skippedNotDone,
      skippedNoEmail, noEmailNames: noEmailNames.slice(0, 20), heldNames: heldNames,
      sentByHandCount, sentByHandNames: sentByHandNames.slice(0, 20), resentCount,
      errorCount, errors: errors.slice(0, 10), triggeredBy
    };
    await logNightlyInvoiceRun(result);
    return result;
  } catch (err) {
    const result = {
      dateStr: todayStr, sentCount, skippedNeedsFix, skippedNotDone,
      skippedNoEmail, noEmailNames: noEmailNames.slice(0, 20), heldNames: heldNames,
      sentByHandCount, sentByHandNames: sentByHandNames.slice(0, 20),
      errorCount: errorCount + 1, errors: errors.concat([String((err && err.message) || err)]).slice(0, 10),
      triggeredBy
    };
    await logNightlyInvoiceRun(result);
    return result;
  }
}

// Runs automatically every night at 7:00 PM Mountain Time — but only if the
// "Send nightly invoice emails automatically" toggle is on in Admin > Automation.
/* ---------------------------------------------------------------------------
   listAdminUsers - who can sign in to the admin dashboard.

   A browser cannot read the Firebase Auth user list; only the Admin SDK can.
   Without this, the "Assigned to" pickers on the Project page have nobody to
   offer. Returns just uid/email/name - no tokens, no claims - and only to
   someone already signed in.
--------------------------------------------------------------------------- */
exports.listAdminUsers = onCall({ cors: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Must be signed in.');
  const users = [];
  let pageToken;
  do {
    const page = await admin.auth().listUsers(1000, pageToken);
    page.users.forEach((u) => {
      if (!u.email) return;
      users.push({
        uid: u.uid,
        email: u.email.toLowerCase(),
        name: u.displayName || '',
        disabled: !!u.disabled,
      });
    });
    pageToken = page.pageToken;
  } while (pageToken);
  users.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
  return { users };
});

/* --- runQuoteNudgeBatch / sendQuoteNudges ---------------------------------
 * Chases quotes nobody has answered.
 *
 * The rules, all deliberate:
 *   - 10 clear days since the quote (or since the last nudge) before we chase.
 *   - Two nudges maximum, ever. If someone has ignored two, they have answered.
 *   - Nothing goes out on or after 1 November. Chasing people once the season
 *     has started is not a sale, it is a nuisance.
 *   - Anyone who asked to be contacted by phone or text is skipped entirely.
 *     We have no automated texting, so those people need a human - they are
 *     counted and reported rather than silently ignored.
 *   - Approved, declined, maybe-next-year and archived quotes are all left be.
 * ------------------------------------------------------------------------- */
const QUOTE_NUDGE_WAIT_DAYS = 10;
const QUOTE_NUDGE_MAX = 2;
/* ⭐ THE LADDER ([[QT-49]], 2026-09-18). Addie: "On awaiting responses we should get a
   notification to nudge them through text after 10 days than after 10 more days if they
   still haven't responded then they should be sent an automatic email. After 10 more days
   after the email if they did not respond then they should be put in archived."

   ⛔ THE FIRST RUNG IS A NOTIFICATION TO US, NOT A TEXT TO THEM. Her sentence is "we should
   get a notification to nudge them through text" — the office is told to text, a person
   sends it. Nothing here sends an SMS, and that is the ruling rather than caution: an
   automatic text is a charge per message to somebody who has not replied, and it cannot be
   taken back. The second rung IS automatic, because she said so in as many words.

   ⛔ EACH RUNG IS TEN DAYS AFTER THE ONE BEFORE IT, NOT TEN DAYS AFTER THE QUOTE. That is
   what "after 10 more days" means, and it is why every rung has its own stamp: measuring
   all three from quoteSentAt would fire the email and the archive on the same run for any
   quote already three weeks old when this shipped.

   ⚠ AND NOTHING RESETS quoteSentAt ANY MORE. The old single-rung nudge reset it so the
   second email was another ten days out; with a stamp per rung that reset would re-open the
   first rung for ever and nobody would ever be archived.

   ⚠ A MANUAL NUDGE DOES NOT RESTART THE LADDER. The office pressing Nudge is the office
   doing what rung one asked for — restarting on it means a quote that is chased by hand can
   never reach the archive, which is the one rung that ends the chase. */
const QUOTE_LADDER_RUNGS = ['text', 'email', 'archive'];
/* Which rung, if any, this quote is due for. Its own function so a test can RUN it rather
   than match its source — every claim about it is arithmetic on dates, which a regex cannot
   see. Returns null for a quote that is not due for anything.
   ⚠ IT DECIDES ONLY THE RUNG. Whether this quote should be chased at all — archived,
   closed, answered, unpriced, never sent — is the caller's, and stays where it was. */
function quoteLadderRungDue(q, nowMs, waitDays) {
  const gap = (Number(waitDays) || QUOTE_NUDGE_WAIT_DAYS) * 24 * 60 * 60 * 1000;
  const due = (t) => { const ms = toMillis(t); return ms ? (nowMs - ms) >= gap : false; };
  /* ⚠ ORDER IS THE WHOLE RULE, and it reads DOWN the ladder: the last rung already reached
     decides what comes next. Written the other way round — earliest rung first — a quote
     that had been emailed would match the text rung again on the next run, because the text
     stamp is what gates it and nothing above ever clears. */
  if (q.quoteNudgeEmailedAt) return due(q.quoteNudgeEmailedAt) ? 'archive' : null;
  /* ⭐ THE EMAIL GOES TEN DAYS AFTER THE TEXT ([[QT-54]]). Addie: "It will send nudge email
     10 days after text." When the office has marked it texted on the Quotes tab, that is
     the clock; otherwise the day the run asked them to text, as before. */
  const textMark = q.quoteNudgeTextedAt || q.quoteNudgeTextAskedAt;
  if (textMark) return due(textMark) ? 'email' : null;
  /* ⭐ TEN DAYS FROM WHEN THE QUOTE EMAIL WAS SENT ([[QT-53]], 2026-10-13). Addie, asked
     when the first nudge comes: "10 days from when quote email is sent". This read
     quoteSentAt, which the office's own Nudge button and every re-send overwrite, so a
     re-send quietly pushed the first nudge back another ten days. It reads the FIRST send
     now — the same stamp the 30-day archive counts from ([[QT-52]]), through the same
     helper, so the two clocks cannot disagree about when a quote went out.
     A quote never sent answers 0 here and is not due, never "due since the epoch". */
  const first = quoteFirstSentMs(q);
  return (first && (nowMs - first) >= gap) ? 'text' : null;
}
/* When a quote FIRST went out. `quoteFirstSentAt` is stamped once by every door that sends
   ([[QT-52]]); a quote sent before that stamp existed falls back to the EARLIER of its two
   send dates — both can be rewritten by a later send, so the fallback can only be late. */
function quoteFirstSentMs(q) {
  const stamped = toMillis(q && q.quoteFirstSentAt);
  if (stamped) return stamped;
  const stamps = [toMillis(q && q.quoteSentAt), toMillis(q && q.quoteManuallySentAt)].filter(Boolean);
  return stamps.length ? Math.min.apply(null, stamps) : 0;
}

/* ⭐ THIRTY DAYS FROM THE FIRST EMAIL, THEN THE ARCHIVE ([[QT-52]], 2026-10-13). Addie:
   "Awaiting responses in quotes should go in archive after 30 days of sending first email."
   ⚠ IT SITS BESIDE THE LADDER ([[QT-49]]), NOT INSTEAD OF IT. The ladder still asks the
   office to text at ten days and emails at twenty; its own archive rung only ever fired
   for a quote that reached rung two, so a quote whose automatic email FAILED (the EmailJS
   non-browser block, 9 Sep to 12 Oct 2026), or that went to somebody who asked for a phone
   call, or that has no email address, was never stamped and never archived — it sat in
   Awaiting Response for ever. This is a clock, not a rung: thirty days from the first send,
   whatever the chase did or did not manage.
   ⚠ AWAITING MEANS NOBODY HAS ANSWERED. An APPROVED quote waiting on its detail form also
   sits in Awaiting Response, but that customer said yes — archiving it would drop a sale.
   Approved, declined and maybe-next-year are all left alone, as is anything unpriced or
   never sent.
   ⚠ THE FIRST SEND IS `quoteFirstSentAt`. Quotes sent before that stamp existed fall back to
   the EARLIER of quoteSentAt and quoteManuallySentAt — both can be rewritten by a later
   send or nudge, so the fallback can only ever be LATE, never early: an old quote is
   archived a little after thirty days rather than before.
   ⚠ ITS OWN FUNCTION SO A TEST CAN RUN IT — every claim here is date arithmetic. */
const QUOTE_ARCHIVE_DAYS = 30;
function quoteArchiveDueServer(q, nowMs) {
  if (!q || q.quoteArchived) return false;
  if ((q.status || 'new') === 'closed') return false;
  if ((q.approvalStatus || 'pending') !== 'pending') return false;
  if (typeof q.quotedPrice !== 'number') return false;
  const first = quoteFirstSentMs(q);
  if (!first) return false;
  return (nowMs - first) >= QUOTE_ARCHIVE_DAYS * 24 * 60 * 60 * 1000;
}
/* The archive pass on its own, run FIRST in the nudge batch and ahead of its gates: the
   November stop and the on/off switch are about CHASING people, and archiving chases
   nobody — her rule has no season and no switch in it. */
async function archiveStaleQuotes(nowMs) {
  const snap = await db.collection('quotes').get();
  let archived = 0;
  const errors = [];
  for (const docSnap of snap.docs) {
    if (!quoteArchiveDueServer(docSnap.data(), nowMs)) continue;
    try {
      await docSnap.ref.update({
        quoteArchived: true,
        quoteArchivedAt: admin.firestore.FieldValue.serverTimestamp(),
        quoteArchivedReason: 'No reply ' + QUOTE_ARCHIVE_DAYS + ' days after the quote was first sent'
      });
      archived++;
    } catch (err) {
      errors.push(docSnap.id + ': ' + String((err && err.message) || err));
    }
  }
  try {
    await db.collection('settings').doc('quoteNudgeAutomation').set({
      lastArchiveRunAt: admin.firestore.FieldValue.serverTimestamp(),
      lastArchiveRunArchived: archived,
      lastArchiveRunErrors: errors.slice(0, 10)
    }, { merge: true });
  } catch (err) { console.error('[HU] could not record the quote archive run', err); }
  return { archived: archived, errors: errors };
}

function prefersNotEmail(contactMethod) {
  return /phone|call|text|sms/i.test(String(contactMethod || ''));
}
function toMillis(v) {
  if (!v) return 0;
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  if (v.seconds) return v.seconds * 1000;
  const d = new Date(v);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}

/* ---------------- QUOTE PHOTOS (server side) ----------------
   A quote holds a list of photos in `quotePhotos`, and photo #1 is mirrored
   onto the old `frontPhotoUrl` field by the admin screen. Reading the list
   first and falling back to that field means both new and old quotes work,
   and nothing here has to know which is which.

   The layout matches admin.html deliberately: one photo per row, each the
   full width of the email, its label (which side of the house it is)
   underneath. Stacked is the only arrangement where every picture is whole
   AND every picture is the same size - side by side forces you to either crop
   the edges off or pad them out. Do not "improve" this into a grid. */
function quotePhotosServer(q) {
  if (q && Array.isArray(q.quotePhotos) && q.quotePhotos.length) {
    return q.quotePhotos
      .filter(function (p) { return p && p.url; })
      .map(function (p) { return { url: p.url, label: p.label || '' }; });
  }
  if (q && q.frontPhotoUrl) return [{ url: q.frontPhotoUrl, label: '' }];
  return [];
}
/* c_limit only ever shrinks, and never crops or stretches. Asked for at 2x
   the display width so it stays sharp on a phone. */
function cloudEmailPhotoServer(url) {
  if (!url || typeof url !== 'string') return url || '';
  if (url.indexOf('res.cloudinary.com/') === -1 || url.indexOf('/image/upload/') === -1) return url;
  if (/\/image\/upload\/[a-z]_[^/]*\//.test(url)) return url;   // already has transforms
  return url.replace('/image/upload/', '/image/upload/w_1120,c_limit,q_auto,f_auto/');
}
/* ⭐ THE SERVER HALF OF {{link:her own words}} (added 2026-08-26).
 *
 * Paired with applyQuoteLinkLabel in admin.html and asserted identical by
 * Suite 279 of run-all.js, the same way the photo block and the button labels
 * are: the Nudge template is rendered in the browser when the office sends it
 * and HERE when the nightly batch does, so a token one of them understands and
 * the other does not mails a customer the raw "{{link:See your home and approve
 * here}}" the moment nobody is watching.
 *
 * ⚠ THE ESCAPING IS WRITTEN OUT RATHER THAN CALLING escServer, and the browser
 * copy does the same rather than calling esc(). esc() escapes the apostrophe
 * and escServer does not, so borrowing each file's general helper would make
 * the two copies disagree about "Here's" — the one word most likely to be in a
 * label. Four characters, spelled out, in both.
 */
const QUOTE_LINK_LABEL_STYLE_SERVER = 'color:#1E3B2C; font-weight:bold; text-decoration:underline;';
function applyQuoteLinkLabelServer(text, url) {
  return String(text == null ? '' : text).replace(/\{\{link:([^{}]*)\}\}/g, function (_m, words) {
    const label = String(words).trim() || 'here';
    const safe = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    return '<a href="' + url + '" style="' + QUOTE_LINK_LABEL_STYLE_SERVER + '">' + safe + '</a>';
  });
}
/* ⭐ AND THE BUTTON, WHICH THIS RENDERER HAD NEVER HEARD OF (added 2026-08-26).
 *
 * Until today the nightly nudge understood {{name}}, {{price}}, {{price_block}},
 * {{photo}}, the three quote buttons and {{link}}. NOT {{link_button}}. So a
 * Nudge template carrying a button rendered a gold block when the office pressed
 * Send and mailed the customer the literal text "{{link_button}}" when the 7 PM
 * batch sent the very same template — the one send nobody is watching. That is
 * the {{photo}} bug of 2026-08-17 exactly, in the token nobody thought to check.
 *
 * ⚠ THE STYLE STRING IS THE BROWSER'S, CHARACTER FOR CHARACTER. It is hoisted
 * out of resolveLinkTokens there (QUOTE_LINK_BUTTON_STYLE) for no other reason
 * than that this copy can be held to it, and Suite 279 compares the bytes.
 */
const QUOTE_LINK_BUTTON_STYLE_SERVER = 'display:inline-block; padding:12px 28px; border-radius:8px; text-decoration:none; font-weight:bold; font-family:Arial,sans-serif; font-size:15px; margin:6px 8px 6px 0; background:#D89F3D; color:#1E3B2C;';
const QUOTE_LINK_BUTTON_DEFAULT_SERVER = 'View & Respond';
function applyQuoteLinkButtonServer(text, url, defaultLabel) {
  const fallback = String(defaultLabel || QUOTE_LINK_BUTTON_DEFAULT_SERVER);
  return String(text == null ? '' : text).replace(/\{\{link_button(?::([^{}]*))?\}\}/g, function (_m, words) {
    const label = (words == null ? '' : String(words)).trim() || fallback;
    const safe = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    return '<a href="' + url + '" style="' + QUOTE_LINK_BUTTON_STYLE_SERVER + '">' + safe + '</a>';
  });
}
function escServer(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function quotePhotoEmailHtmlServer(photos) {
  if (!photos || !photos.length) return '';
  const rows = photos.map(function (p, i) {
    const last = i === photos.length - 1;
    const label = (p.label || '').trim();
    return '<tr><td style="font-family:Arial,sans-serif; padding:0 0 ' + (label ? '4' : (last ? '0' : '10')) + 'px;">' +
        '<img src="' + escServer(cloudEmailPhotoServer(p.url)) + '" alt="' + escServer(label || 'Your home') + '" width="560" style="width:100%; max-width:560px; height:auto; border-radius:8px; display:block; border:0;">' +
      '</td></tr>' +
      (label
        ? '<tr><td style="font-family:Arial,sans-serif; padding:0 0 ' + (last ? '0' : '12') + 'px;">' +
            '<p style="margin:0; font-size:12.5px; color:#6E6858; font-weight:bold;">' + escServer(label) + '</p></td></tr>'
        : '');
  }).join('');
  /* Most mail apps hide remote images until they are tapped, so there is a
     plain link to each one - otherwise it reads as photos we forgot. */
  const links = photos.length === 1
    ? '<a href="' + escServer(photos[0].url) + '" style="color:#3E7A5B;">View the photo here</a>'
    : 'View the photos here: ' + photos.map(function (p, i) {
        return '<a href="' + escServer(p.url) + '" style="color:#3E7A5B;">' + (i + 1) + '</a>';
      }).join(', ');
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 14px; max-width:560px;">' +
    rows +
    '<tr><td style="font-family:Arial,sans-serif;"><p style="margin:8px 0 0; font-size:12px; color:#6E6858;">Not showing? ' + links + '.</p></td></tr>' +
    '</table>';
}
/* ⭐ ONE SET OF BUTTONS - the owner's decision, 2026-08-17: "just one approved,
   Maybe later, Decline". There used to be a repeatQuoteButtonsServer here that
   copied the approve/maybe/decline buttons onto the far side of a stack of two
   or more photos, so "Approve" was never far down a phone, and admin.html did
   the same in the browser. It read as a mistake, so it is gone from both. Do
   not reintroduce it as a "fix" for a long email - it was deliberate once and
   was deliberately removed. Suite 33 of run-all.js runs this renderer and the
   browser one side by side and fails if either grows a second set. */

async function runQuoteNudgeBatch(source) {
  const now = new Date();
  /* ⭐ QT-52 first, ahead of every gate below — see archiveStaleQuotes. */
  const archivePass = await archiveStaleQuotes(now.getTime());
  const denverMonth = Number(now.toLocaleString('en-US', { timeZone: 'America/Denver', month: 'numeric' }));
  /* November onward the season is underway - stop chasing. */
  if (denverMonth >= 11 || denverMonth <= 1) {
    return { sent: 0, skipped: 0, needsHuman: 0, stopped: 'outside the quoting season (November to January)' };
  }

  const setSnap = await db.collection('settings').doc('quoteNudgeAutomation').get();
  if (source === 'schedule' && (!setSnap.exists || !setSnap.data().enabled)) {
    return { sent: 0, skipped: 0, needsHuman: 0, stopped: 'automation is switched off' };
  }
  const waitDays = Number((setSnap.exists && setSnap.data().waitDays) || QUOTE_NUDGE_WAIT_DAYS) || QUOTE_NUDGE_WAIT_DAYS;
  /* ⛔ maxNudges IS NO LONGER READ ([[QT-49]]). The ladder sends exactly ONE automatic
     email — rung two — so "nudge at most N times" has nothing left to mean, and the box that
     set it is gone from the automation card in the same change. A setting still being stored
     while nothing reads it is the quiet half of this repo's own worst bug shape: somebody
     sets it to 5, expects five emails, and gets one. QUOTE_NUDGE_MAX is kept as the record
     of what the old behaviour was. */

  const cfgSnap = await db.collection('settings').doc('emailjs').get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : {};
  if (!cfg.serviceId || !cfg.templateId || !cfg.privateKey) {
    return { sent: 0, skipped: 0, needsHuman: 0, stopped: 'EmailJS is not set up on the server' };
  }

  const tplNameSnap = await db.collection('settings').doc('quoteTemplates').get();
  const nudgeName = (tplNameSnap.exists && tplNameSnap.data().nudge) || 'Nudge';
  const tplSnap = await db.collection('emailTemplates').where('name', '==', nudgeName).limit(1).get();
  if (tplSnap.empty) {
    return { sent: 0, skipped: 0, needsHuman: 0, stopped: 'no template called "' + nudgeName + '"' };
  }
  const templateBody = tplSnap.docs[0].data().body || '';

  /* ⛔ THE SINGLE CUTOFF IS GONE TOO. Each rung is measured from the rung before it, inside
     quoteLadderRungDue, so one cutoff computed up here could only ever answer for the first. */
  const snap = await db.collection('quotes').get();

  let sent = 0, skipped = 0, needsHuman = 0, askedToText = 0, archived = 0;
  const errors = [];
  const humanFollowUp = [];
  /* The people a person has to text, collected the same way humanFollowUp is — the office
     works this list off the automation card. */
  const textThese = [];

  for (const docSnap of snap.docs) {
    const q = docSnap.data();
    if (q.quoteArchived) { skipped++; continue; }
    if ((q.status || 'new') === 'closed') { skipped++; continue; }
    if (['approved', 'declined', 'maybe_next_year'].indexOf(q.approvalStatus) !== -1) { skipped++; continue; }
    if (typeof q.quotedPrice !== 'number') { skipped++; continue; }
    /* ⭐ WHICH RUNG ([[QT-49]]). The ladder replaces the old single "has it been ten days"
       test AND the max-nudge count: how far somebody has been chased is now said by which
       stamps they carry, not by a tally. quoteNudgeCount is still written so the card's
       "Nudged 2×" pill keeps working. */
    const rung = quoteLadderRungDue(q, now.getTime(), waitDays);
    if (!rung) { skipped++; continue; }

    /* ⭐ RUNG ONE IS A JOB FOR A PERSON. Addie: "we should get a notification to nudge them
       through text" — so this stamps the quote and puts them on a list the office works
       down. Nothing is sent to the customer here. */
    if (rung === 'text') {
      await docSnap.ref.update({ quoteNudgeTextAskedAt: admin.firestore.FieldValue.serverTimestamp() });
      textThese.push({ id: docSnap.id, name: q.name || '', phone: q.phone || '',
                       email: q.email || '' });
      askedToText++;
      continue;
    }

    /* ⭐ RUNG THREE ENDS THE CHASE. Archived is where a closed quote already lives, so a
       customer who answers on day 31 is still found under Closed → Archived rather than
       being gone. Addie, asked exactly that: "They should be in archived in completed."
       ⚠ IT SAYS WHY, because quoteArchivedReason is already rendered on the card — an
       archived quote with no reason reads as somebody having closed it by hand. */
    if (rung === 'archive') {
      await docSnap.ref.update({
        quoteArchived: true,
        quoteArchivedAt: admin.firestore.FieldValue.serverTimestamp(),
        quoteArchivedReason: 'No reply after ' + (waitDays * 3) + ' days'
      });
      archived++;
      continue;
    }

    /* Rung two, the automatic email. They asked for a phone call or a text, or we have no
       address for them — we cannot do either automatically, so flag them for a person
       rather than emailing them anyway.
       ⚠ THE STAMP IS NOT WRITTEN HERE. Without an email address this rung can never be
       completed, and stamping it would march them on to the archive ten days later having
       been sent nothing at all. They stay on the human list until somebody acts. */
    if (prefersNotEmail(q.contactMethod) || !q.email) {
      needsHuman++;
      humanFollowUp.push({
        id: docSnap.id, name: q.name || '', phone: q.phone || '',
        prefers: q.contactMethod || (q.email ? '' : 'no email address')
      });
      continue;
    }

    try {
      /* ⭐ AN EXISTING MEMBER'S LINK CARRIES THEIR OWN PORTAL TOKEN, the same
         &p= admin.html puts on the quote emails it sends (quotePortalParam).
         Without it a member who follows this link and asks to change something
         lands on a page that cannot let them in: the token in the URL is a
         QUOTE token, and portalLookup refuses to upgrade one into a session
         (the account takeover closed 2026-08-14). This is their real portal
         token, mailed to the address already on their record — a login they
         hold, not one minted from the link.

         ⚠ IT IS COMPUTED HERE, ABOVE the body-building block below, because
         run-all.js S33 lifts that block out of this file and runs it
         SYNCHRONOUSLY to prove the office nudge and this one send the same
         email. An await inside it stops that test from running at all. */
      let portalParam = '';
      try {
        const memberRef = await quoteCustomerRef(q);
        const memberToken = memberRef && memberRef.data ? memberRef.data.portalToken : '';
        if (memberToken) portalParam = '&p=' + encodeURIComponent(memberToken);
      } catch (err) {
        /* A nudge with no &p= still works for everyone; it just costs a member
           a sign-in. Never worth losing the email over. */
        console.error('[HU] nudge portal-token lookup failed:', err);
      }
      const quoteToken = q.quoteToken || '';
      const btn = 'display:inline-block; padding:11px 18px; border-radius:8px; text-decoration:none; font-weight:bold; font-family:Arial,sans-serif; font-size:14px; margin:6px 4px;';
      /* typeof, not a bare read: S33 evaluates the lines below on their own,
         where portalParam does not exist. A member still gets their &p=. */
      const base = 'https://highlightingutah.com/#/quote-details?token=' + quoteToken +
        (typeof portalParam === 'string' ? portalParam : '');
      const price = '$' + Number(q.quotedPrice).toFixed(2).replace(/\.00$/, '');

      let body = templateBody;
      body = body.split('{{name}}').join(properNameServer(q.name) || 'there');
      body = body.split('{{price}}').join(price);
      body = body.split('{{price_block}}').join(
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 14px;">' +
          '<tr><td align="center" style="background:#F1F5EB; border-radius:10px; padding:18px 20px; font-family:Arial,sans-serif;">' +
            '<div style="font-size:11px; letter-spacing:1.2px; text-transform:uppercase; color:#6E6858; font-weight:bold;">Your quote</div>' +
            '<div style="font-size:32px; font-weight:bold; color:#1E3B2C; padding:4px 0 2px;">' + price + '</div>' +
            '<div style="font-size:12.5px; color:#6E6858;">installed, maintained all season, and taken down in January</div>' +
          '</td></tr></table>');
      /* Every photo on the quote, not just the first - the same stacked
         layout the admin screen sends, so a chasing email looks exactly like
         the quote it is chasing. */
      const quotePhotos = quotePhotosServer(q);
      const photoHtml = quotePhotoEmailHtmlServer(quotePhotos);
      body = body.replace(/(?:\s|<br\s*\/?>)*\{\{photo\}\}(?:\s|<br\s*\/?>)*/gi, photoHtml || '<br>');
      /* ⚠ THE WORDS DEPEND ON THE QUOTE, and the add-on decline carries
         &addon=1 so the page can word its confirmation to match. That parameter
         is COSMETIC ONLY — quoteRespond decides what a decline means from the
         quote's own requoteKind, never from the link — so a forged one changes
         nothing but the sentence a forger reads on their own screen. */
      const qLabels = quoteButtonLabelsServer(q);
      const qAddOn = quoteIsAddOn(q) ? '&addon=1' : '';
      body = body.split('{{quote_yes_button}}').join('<a href="' + base + '&action=approve" style="' + btn + ' background:#2E6B3E; color:#ffffff;">' + qLabels.approve + '</a>');
      body = body.split('{{quote_maybe_button}}').join('<a href="' + base + '&action=maybe_next_year" style="' + btn + ' background:#D89F3D; color:#1E3B2C;">' + qLabels.maybe + '</a>');
      body = body.split('{{quote_decline_button}}').join('<a href="' + base + '&action=decline' + qAddOn + '" style="' + btn + ' background:#8A8F9C; color:#ffffff;">' + qLabels.decline + '</a>');
      body = applyQuoteLinkLabelServer(body, base);
      body = body.split('{{link}}').join(base);
      body = applyQuoteLinkButtonServer(body, base);
      body = body.replace(/\n/g, '<br>');

      const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: cfg.serviceId,
          template_id: cfg.templateId,
          user_id: cfg.publicKey || '',
          accessToken: cfg.privateKey,
          /* Both names, because the browser sends "message" and the nightly
             invoice job sends "body" - whichever the EmailJS template uses,
             one of these fills it. */
          template_params: { to_email: q.email, to_name: q.name || '', subject: 'Just checking in on your quote', message: body, body: body }
        })
      });
      if (!res.ok) throw new Error(await res.text());

      await docSnap.ref.update({
        quoteNudgeCount: Number(q.quoteNudgeCount || 0) + 1,
        quoteLastNudgedAt: admin.firestore.FieldValue.serverTimestamp(),
        /* ⭐ THE RUNG'S OWN STAMP ([[QT-49]]), and what the archive rung measures from.
           ⛔ quoteSentAt IS NO LONGER RESET HERE. It used to be, so the second nudge was
           another ten days out — with a stamp per rung that reset re-opens the text rung
           for ever and nobody is ever archived. */
        quoteNudgeEmailedAt: admin.firestore.FieldValue.serverTimestamp(),
        quoteNudgedAutomatically: true
      });
      sent++;
    } catch (err) {
      errors.push((q.name || q.email || docSnap.id) + ': ' + String((err && err.message) || err));
    }
  }

  await db.collection('settings').doc('quoteNudgeAutomation').set({
    lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
    lastRunSource: source,
    lastRunSent: sent,
    lastRunAskedToText: askedToText,
    lastRunArchived: archived,
    lastRunNeedsHuman: needsHuman,
    /* ⚠ THE LIST IS REPLACED, NEVER APPENDED TO. A quote reaches the text rung once, so an
       accumulating list would go on naming people the office texted a fortnight ago. */
    textNudgeList: textThese.slice(0, 50),
    lastRunErrors: errors.slice(0, 10),
    /* The list of people who wanted a call or a text - shown in admin so they
       do not quietly fall through the cracks. */
    needsHumanList: humanFollowUp.slice(0, 50)
  }, { merge: true });

  return { sent: sent, skipped: skipped, needsHuman: needsHuman,
           askedToText: askedToText, archived: archived, errors: errors,
           archivedAfter30Days: archivePass.archived };
}

function properNameServer(raw) {
  const str = String(raw == null ? '' : raw).trim();
  if (!str) return '';
  if (str !== str.toUpperCase() && str !== str.toLowerCase()) return str.split(/\s+/)[0];
  const tidied = str.toLowerCase().replace(/[a-z]+(?:['\u2019-][a-z]+)*/g, function (word) {
    return word.replace(/(^|['\u2019-])([a-z])/g, function (m, sep, ch) { return sep + ch.toUpperCase(); })
      .replace(/^Mc([a-z])/, function (m, ch) { return 'Mc' + ch.toUpperCase(); });
  });
  const first = tidied.split(/\s+/)[0].replace(/[,;]+$/, '');
  if (/^(the|mr|mrs|ms|miss|dr|rev|pastor)\.?$/i.test(first)) return tidied;
  return first;
}

/* --- The unpaid-last-season chase ------------------------------------------
 *
 * Dax, 2026-09-02: "i dont have the automated email set up i told you to do
 * that for the unpaid."
 *
 * ⛔ IT SHIPS OFF, AND THAT IS NOT TIMIDITY — IT IS HER STANDING RULING.
 * MON-34, Addie, 2026-09-01: "I'll send those emails/text myself", recorded with
 * "SO DO NOT BUILD AN AUTOMATIC CHASE without asking again". This is the asking:
 * the machinery is built and wired, and it does nothing at all until somebody
 * ticks the box in Admin > Invoices > Unpaid Last Season. Flipping that switch is
 * a person deciding to override her, in front of her own words, which is exactly
 * the shape the nightly invoice automation already has. Do NOT default it on.
 *
 * ⚠ WHO IT WRITES TO, AND THE TWO NEIGHBOURS IT DELIBERATELY LEAVES ALONE.
 * Somebody who owes for a previous season AND has not answered the RSVP at all.
 *   - Not somebody who said NO or BACK NEXT YEAR. RS-30 settles this shape: "if
 *     they said back next year or no we don't need a system email." They have
 *     answered; an email asking whether they want lights argues with a decision
 *     already given. They may still owe money, but that is a DEBT chase, which is
 *     a different email and a different decision.
 *   - Not somebody who has already said YES. The template's own first line asks
 *     "will you be getting lights hung again this year?", which reads as though we
 *     lost their answer. They are held out of the season by the money either way,
 *     and the portal tells them so the moment they open it (RS-36).
 *
 * ⚠ ONCE PER CUSTOMER PER SEASON, EVER. `arrearsRsvpEmailAt` is stamped on the
 * record and Start New Season clears it, the same shape as arrearsPaidNoticeAt.
 * A daily schedule with no stamp is a daily email to somebody who owes money,
 * which is how a chase becomes harassment.
 *
 * ⚠ AND IT NEVER GUESSES AT THE FIGURE. The email names no amount — there is no
 * token for the carried balance and {{amount_due}} means this year's install
 * price (RS-37) — so the buttons carry their portal token and the portal shows
 * the one figure we computed. Nothing here recomputes any money.
 * ------------------------------------------------------------------------- */
async function runArrearsRsvpBatch(source) {
  const out = { sent: 0, skipped: 0, errors: [], source: source, stopped: '' };

  const cfgSnap = await db.collection('settings').doc('emailjs').get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : {};
  if (!cfg.serviceId || !cfg.templateId || !cfg.privateKey) {
    out.stopped = 'EmailJS is not set up on the server (Automation Emails > EmailJS Setup).';
    return out;
  }

  const tplSnap = await findTemplateSnapByName('Not Paid RSVP');
  if (tplSnap.empty) {
    out.stopped = 'There is no email template called "Not Paid RSVP". It lives under Automation Emails > Templates > RSVP.';
    return out;
  }
  const tpl = tplSnap.docs[0].data();
  const templateBody = tpl.body || '';
  const subject = templateSubjectOr(tpl, 'Your Christmas lights this year — and last season’s balance');

  const snap = await db.collection('jobAddresses').get();
  for (const docSnap of snap.docs) {
    const d = docSnap.data() || {};
    /* Every skip is silent and counted, never logged per customer: this runs over
       the whole book and a line each would bury the errors that matter. */
    /* ⚠ THE TEST RECORD CARRIES ADDIE'S OWN PHONE, so "skip the test account" is
       not housekeeping here — it is the difference between a dry run and mailing
       the owner a chase for a debt she does not have. Same two conditions
       admin.html's isTestRecordData uses. */
    if (d.isTestRecord === true) { out.skipped++; continue; }
    if (digitsOnly(d.phone) === '3853912235' && String(d.name || '').trim().toLowerCase() === 'test') { out.skipped++; continue; }
    /* ⚠ EITHER STAMP, NOT JUST THIS BATCH'S OWN (2026-09-10, EM-16). This read
       `arrearsRsvpEmailAt` alone, so anybody the office's own send or the daily RSVP
       drip had already asked would get the Not Paid email on top of the one they had
       — a second, differently-worded message about the same season, to the people
       carrying a balance. That is the harassment this block's own header warns about,
       arriving from the one direction it was not guarding. `rsvpWholePlan` in
       admin.html has always read both stamps for exactly this reason. */
    /* ⛔ THE ONE RULE FOR "DO THEY STILL NEED ASKING" ([[RS-77]]'s one answer, applied 2026-10-13). This loop
       decided it for itself — `if (rsvpStatus) skip` — and so differed from the daily
       drip in three ways, all silent: everybody on Unanswered (the state the whole book is
       put in before the RSVP goes out) was SKIPPED, because the word is truthy; somebody the
       office had badged Maybe Next Year with no status of their own was WRITTEN TO; and the
       "no automation emails" opt-out was never read at all, so a customer who asked not to be
       emailed got a chase about their balance. rsvpStillOwedServer is the drip's rule and
       covers the test record, an answer, the opt-out, no email and either send stamp. */
    if (d.arrearsRsvpEmailAt || d.rsvpEmailedAt) { out.skipped++; continue; }
    if (rsvpStillOwedServer(d)) { out.skipped++; continue; }
    const email = String(d.email || '').trim();

    const owed = await arrearsForCustomer(d);
    if (!(owed.outstanding > 0)) { out.skipped++; continue; }

    try {
      const body = await rsvpEmailBodyServer(docSnap.id, d, templateBody);
      const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: cfg.serviceId,
          template_id: cfg.templateId,
          user_id: cfg.publicKey || '',
          accessToken: cfg.privateKey,
          template_params: {
            to_email: email, to_name: d.name || '',
            subject: String(subject).split('{{name}}').join(properNameServer(d.name) || 'there'),
            body: body, message: body
          }
        })
      });
      if (!res.ok) {
        out.errors.push((d.name || docSnap.id) + ': ' + (await res.text()).slice(0, 120));
        continue;
      }
      /* ⚠ STAMPED ONLY AFTER THE SEND SUCCEEDS. Stamping first would lose the
         customer for the whole season on one bad response from the mail service. */
      await docSnap.ref.update({ arrearsRsvpEmailAt: admin.firestore.FieldValue.serverTimestamp() });
      out.sent++;
    } catch (err) {
      out.errors.push((d.name || docSnap.id) + ': ' + ((err && err.message) || err));
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * ⭐ THE RSVP EMAIL BODY, BUILT ONCE (2026-09-10, EM-16)
 *
 * Lifted out of runArrearsRsvpBatch unchanged, so the daily drip below does not
 * become a THIRD copy of it. The repo already records what two copies of one
 * renderer cost — the {{photo}} block and {{link:her own words}} each had to be
 * paired across this file and admin.html, and Suites 33 and 279 exist because of
 * it. A third would be a third.
 *
 * ⚠ IT IS CHARACTER FOR CHARACTER admin.html's resolveLinkTokens for these
 * tokens: the same /#/payment base, the same three button colours, the same
 * words. That was already true of the arrears renderer; extracting it keeps the
 * claim checkable in one place instead of two.
 *
 * ⚠ THE TEMPLATE DECIDES THE WORDS, NEVER THIS. It takes the stored body and
 * fills tokens; it does not know whether it is building the ordinary RSVP or the
 * Not Paid one, which is exactly why it can be shared.
 * ------------------------------------------------------------------------- */
/* ⭐ A CODE TYPED WITHOUT ITS UNDERSCORES IS STILL THE CODE (2026-10-14) — the server copy of canonicalEmailCodes in admin.html,
   same text; run-all compares the two. The live RSVP template carried {{rsvpyesbutton}} and friends, and every renderer matches
   the exact spelling, so the codes went out as text. RSVP and referral codes only; anything else is left exactly as typed. */
const EMAIL_CANONICAL_CODES_SERVER = ['rsvp_yes_button', 'rsvp_no_button', 'rsvp_back_button', 'rsvp_yes_link', 'rsvp_no_link',
  'rsvp_back_link', 'rsvp_link', 'rsvp_button', 'referral_button', 'referral_link'];
function canonicalEmailCodesServer(text){
  const squash = function(s){ return String(s).toLowerCase().replace(/[\s_\-]+/g, ''); };
  const byKey = {};
  EMAIL_CANONICAL_CODES_SERVER.forEach(function(c){ byKey[squash(c)] = c; });
  return String(text == null ? '' : text).replace(/\{\{\s*([A-Za-z][A-Za-z _\-]*?)\s*\}\}/g, function(m, inner){
    const hit = byKey[squash(inner)];
    return hit ? '{{' + hit + '}}' : m;
  });
}
async function rsvpEmailBodyServer(custId, d, templateBody) {
  const token = await ensureToken(custId, d);
  const base = 'https://highlightingutah.com/#/payment' + (token ? ('?token=' + token) : '');
  const yesUrl = base + (token ? '&rsvp=yes' : '');
  const noUrl = base + (token ? '&rsvp=no' : '');
  const backUrl = 'https://highlightingutah.com/#/' + (token ? ('?token=' + token + '&rsvp=back') : '');
  /* ⚠ THE SAME THREE BUTTONS admin.html builds, in the same colours and the
     same order. A chase that looked different from the RSVP email it follows
     would read as a different question. */
  const btn = 'display:inline-block; padding:11px 18px; border-radius:8px; text-decoration:none; font-weight:bold; font-family:Arial,sans-serif; font-size:14px; margin:6px 4px;';
  let body = canonicalEmailCodesServer(templateBody);
  body = body.split('{{name}}').join(properNameServer(d.name) || 'there');
  body = body.split('{{rsvp_yes_link}}').join(yesUrl);
  body = body.split('{{rsvp_no_link}}').join(noUrl);
  body = body.split('{{rsvp_back_link}}').join(backUrl);
  body = body.split('{{rsvp_yes_button}}').join('<a href="' + yesUrl + '" style="' + btn + ' background:#2E6B3E; color:#ffffff;">Yes</a>');
  body = body.split('{{rsvp_no_button}}').join('<a href="' + noUrl + '" style="' + btn + ' background:#8A8F9C; color:#ffffff;">No</a>');
  body = body.split('{{rsvp_back_button}}').join('<a href="' + backUrl + '" style="' + btn + ' background:#D89F3D; color:#1E3B2C;">Back Next Year</a>');
  /* ⭐ THE ONE-ADDRESS ANSWER PAGE, THE OTHER HALF OF [[RS-66]]. This is the renderer
     that actually SENDS the 9 AM batch, so a token resolved only in admin.html puts a
     literal "{{rsvp_link}}" in a real customer's inbox — the {{photo}} failure this
     file already records by name, and the reason the referral token above says the
     same thing. resolveLinkTokens in admin.html is the other copy: change both in the
     same push.
     ⚠ THE PATH IS WRITTEN OUT HERE because functions/index.js cannot import from
     admin.html, which is the same split {{referral_button}} and the three buttons above
     already live with. run-all.js Suite 291 compares the two spellings and fails if
     they ever disagree, so this is a checked duplicate rather than a silent one. */
  const askUrl = token ? ('https://highlightingutah.com/a/' + token) : '';
  body = body.split('{{rsvp_link}}').join(askUrl);
  body = body.split('{{rsvp_button}}').join(askUrl
    ? '<a href="' + askUrl + '" style="' + btn + ' background:#1E3B2C; color:#ffffff;">Answer here</a>'
    : '');
  /* ⭐ [[EM-37]] A PAY-YOUR-BILL WORDING CAN BE THE RSVP (2026-11-06). Addie: "On RSVP I
     cannot choose the template. Can we make that possible." The daily pickers in admin.html
     (rsvpDripTemplatePickable) now offer any wording that opens the customer's portal —
     the portal asks the season question itself, and somebody who owes is asked the moment
     their payment lands ([[RS-40]]) — so THIS renderer, the one that actually sends the
     9 AM batch, has to fill the portal, pay, Venmo and message codes those wordings carry.
     Left out, a real customer gets "{{pay_button}}" as typed: the {{photo}} failure this
     file names three times above. `base` is the same #/payment address the office's
     resolveLinkTokens builds for these four codes, carrying the same token.
     ⚠ VENMO CARRIES NO AMOUNT HERE. The nightly invoice pre-fills what is due because it
     has the bill in hand; this batch does not, and a pre-filled $0.00 is worse than none.
     The portal shows what they owe. ⚠ rsvpDripUnfillableCodes in admin.html lists the codes
     this renderer knows and names any other on the card — widen one, widen the other. */
  const btnGold = btn + ' background:#D89F3D; color:#1E3B2C;';
  body = body.split('{{portal_link}}').join(base);
  body = body.split('{{portal_button}}').join('<a href="' + base + '" style="' + btnGold + '">Log Into Your Portal</a>');
  body = body.split('{{pay_button}}').join('<a href="' + base + '" style="' + btnGold + '">Pay Your Invoice</a>');
  body = body.split('{{view_portal_button}}').join('<a href="' + base + '" style="' + btnGold + '">View Your Portal</a>');
  const venmoUrl = 'https://venmo.com/HighLightingUtah?txn=pay&note=' + encodeURIComponent('Christmas Lights');
  body = body.split('{{venmo_link}}').join(venmoUrl);
  body = body.split('{{venmo_button}}').join('<a href="' + venmoUrl + '" style="' + btnGold + '">Pay with Venmo</a>');
  body = body.split('{{message_link}}').join('https://highlightingutah.com/#/contact');
  /* ⭐ AND THEIR REFERRAL LINK, RENDERED HERE TOO (2026-09-04, REF-07). Both RSVP
     templates carry {{referral_button}}, and THIS is the renderer that sends them —
     so a token resolved only in admin.html would put a literal "{{referral_button}}"
     in a real customer's inbox. That is the {{photo}} failure this repo already
     records by name: two renderers, one template, change both in the same push.
     resolveLinkTokens in admin.html is the other copy.
     ⚠ THE SAME ADDRESS, CHARACTER FOR CHARACTER, as referralLinkForCustomer and the
     portal's own portalReferralLink. Two spellings is two ways for a referral to
     arrive uncounted, and the only symptom would be somebody's $25 never appearing.
     ⚠ AND $25 OFF IS WORTH MOST TO EXACTLY THE PEOPLE THE NOT PAID HALF WRITES TO —
     they are the ones carrying a balance. */
  /* ⭐ THE BUTTON GOES TO THE SHARE PAGE, THE BARE LINK STAYS THE FRIEND'S
     (2026-09-05, REF-13). Dax tapped this button in an RSVP and landed on the free
     quote form: /r/<token> is the address the FRIEND opens, and sending the customer
     there puts them on the one screen their own link is not for. /s/<token> is their
     share page, where the phone's share sheet hands the /r/ link to whoever they pick.
     ⚠ BOTH SPELLINGS MATCH admin.html's referralLinkFromToken and
     referralShareLinkFromToken character for character. This is the {{photo}} pairing
     again: two renderers, one template, changed in the same push. */
  const referToken = await ensureReferralToken(custId, d);
  const referUrl = 'https://highlightingutah.com/r/' + encodeURIComponent(referToken);
  const hadReferralToken =
    body.indexOf('{{referral_button}}') !== -1 || body.indexOf('{{referral_link}}') !== -1;
  const referShareUrl = 'https://highlightingutah.com/s/' + encodeURIComponent(referToken);
  body = body.split('{{referral_link}}').join(referUrl);
  /* ⚠ THE SAME BOX admin.html's resolveLinkTokens sends, byte for byte — the two
     builders are handed the same pair of addresses and a test RUNS both and compares
     what comes out. Until 2026-09-05 the two spelled one button's words differently
     ("$25 Off" here, "$25 off your bill" there), so which words a customer read
     depended on which renderer happened to send; a shared shape removes the question
     rather than policing it. REF-19 is why it is a box and no longer a button. */
  body = body.split('{{referral_button}}').join(
    referralShareBoxHtmlServer(referUrl, referShareUrl));
  body = body.replace(/\n/g, '<br>');
  /* ⚠ AND IF THE SAVED TEMPLATE PLACES NEITHER TOKEN, THE OFFER IS APPENDED
     (2026-09-07, REF-15). MON-24 means a template already written in Firestore is
     never rewritten, so the built-in body's {{referral_button}} does not reach the
     one that is actually stored — and the send silently carries no offer at all.
     ⚠ THE MIRROR OF referralEmailBlock IN admin.html, and it appends on the SAME
     test: token present, nothing added; token absent, the block goes on the end.
     Two renderers, one template — the rule this whole comment block already states.
     ⚠ AFTER the newline replacement on purpose: this block is already HTML, and
     running it through that replace would double the breaks it writes itself. */
  /* ⚠ AND IT POINTS AT THE SHARE PAGE, NOT THE /r/ LINK. Merged 2026-09-07 with the
     refer-share-sheet work: /r/ is the address the FRIEND opens, so a button carrying
     it lands the referrer on the free quote form — the bug Dax reported. The appended
     block is the one path that only appears when the saved template places no token,
     so it is also the path least likely to be noticed pointing at the wrong page.
     Same URL and same words as the {{referral_button}} above it, character for
     character: two spellings of one button is one of them going wrong for whichever
     half of the book this renderer happens to send. */
  if (!hadReferralToken) {
    body += '<br><br>—<br><br>Know somebody who wants lights? Send them your own link '
      + 'and we take $25 off this season’s bill when they sign up — as many times as '
      + 'you like.<br><br>'
      + referralShareBoxHtmlServer(referUrl, referShareUrl);
  }
  return body;
}

/* ---------------------------------------------------------------------------
 * ⭐ THE RSVP GOES OUT 200 A DAY UNTIL IT IS ALL SENT (2026-09-10, EM-16)
 *
 * Addie, after a send of ~950 that Gmail cut off partway and that took a pasted
 * spreadsheet of 673 names to reconcile: "we need to make sure we don't run into
 * this situation in the future. Can we make a calendar for RSVP emails that will
 * only send 200 emails a day until we send them all out?"
 *
 * ⛔ THIS DOES NOT DECIDE WHO GETS ASKED, AND THAT IS THE WHOLE DESIGN.
 * `rsvpSendSkipReason` in admin.html is the one rule, and the seven answers it
 * gives rest on `audienceNeverAsked`, `audienceQuoteJoinYear`, `isRequote`,
 * `enrollmentYearOf` and `effectiveRsvpStatus` — none of which exist here. Copying
 * five rules onto the server to make a drip autonomous would put five new drift
 * surfaces on the one send that has to reach everybody exactly once, and the
 * server's copy is always the one nobody looks at. So the browser decides ONCE,
 * writes the decided queue to `settings/rsvpSendPlan`, and this is a pipe that
 * sends the names it was handed, in the order it was handed them.
 *
 * ⚠ THE QUEUE NAMES THE TEMPLATE PER PERSON, because the ordinary RSVP and the Not
 * Paid one are chosen by who owes from last season — and that needs the invoices,
 * which the browser holds in a cache and this would have to read one document at a
 * time. Deciding it up there is also what lets her SEE the split before a single
 * email goes, which is what "Check first" already exists for.
 *
 * ⚠ NOTHING RECORDS WHICH NAMES ARE DONE. `rsvpEmailedAt` on the customer is the
 * one record, exactly as it is for the office's own send — a second list in the plan
 * document would be the derivedDoneFor argument all over again, and the copy that
 * went stale would either re-mail somebody or skip them for the season.
 *
 * ⚠ SO A QUEUE THAT IS ALREADY STAMPED COSTS NOTHING. The plan is walked in order
 * and stamped names are passed over, which means the same plan can sit there all
 * season: every morning it skips yesterday's and sends the next 200.
 *
 * ⚠ IT SHIPS OFF. `settings/rsvpSendPlan` has no `enabled` until somebody builds a
 * plan and turns it on, and an absent document sends nothing — the same shape as
 * the nightly invoice run and the unpaid chase beside it.
 *
 * ⚠ AND IT RUNS AT 9 AM, NOT 10. The unpaid chase and the quote nudges are both on
 * 10:00, and three batches hitting one Gmail account at the same minute is the rate
 * limit this whole feature exists to stay under.
 * ------------------------------------------------------------------------- */
/* ⚠ ONE CONSTANT. Nothing anywhere types 200 out for itself — the cap, the plan
   document's default, the admin card's arithmetic and the finish date all come from
   here, which is the rule CN_DOUBLE_BIN_FEET earned the hard way when two screens
   each held their own copy of a number and one of them moved. */
const RSVP_DAILY_CAP = 200;

/* ⭐ THE SECOND GATE, APPLIED JUST BEFORE EACH SEND — AND IT CAN ONLY EVER REMOVE.
 *
 * A plan can be days old. Somebody on it may have answered since, been marked asked
 * by hand, had their email removed, or been put on the do-not-send list, and every
 * one of those means this email must not go. So the queue is a list of CANDIDATES
 * and this is the refusal.
 *
 * ⚠ IT IS NOT A COPY OF `rsvpSendSkipReason`, and must never be read as one. It
 * tests only plain stored fields — no quote history, no enrolment year — so the one
 * reason it cannot see is `new`, and it does not need to: somebody who joined after
 * the plan was built is not on the plan at all. rsvp-daily-send.test.js asserts the
 * DIRECTION (everything the browser rule refuses for a reason visible here is refused
 * here too, and nothing the browser rule would send to is refused here) rather than
 * claiming the two are equal.
 *
 * ⚠ THE BARE-YES RULE IS MIRRORED, and it is the one subtle line. `rsvpStatus: 'yes'`
 * with no `rsvpRespondedAt` is what an imported or hand-edited record looks like, and
 * admin.html's `effectiveRsvpStatus` deliberately reads it as NOT an answer. Testing
 * the status alone here would refuse every one of those people — put on the plan and
 * then silently never sent, which is the exact silence this feature was built to end.
 *
 * ⚠ AND THE ORDER MATCHES THE BROWSER'S, so the reason written into the run record is
 * the same word the office reads on screen for the same customer.
 */
function rsvpStillOwedServer(d, remind) {
  const rec = d || {};
  /* ⚠ THE TEST RECORD CARRIES ADDIE'S OWN PHONE, so this is not housekeeping — it is
     the difference between a drip and mailing the owner her own RSVP every morning.
     The same two conditions admin.html's isTestRecordData uses. */
  if (rec.isTestRecord === true) return 'test';
  if (digitsOnly(rec.phone) === '3853912235' && String(rec.name || '').trim().toLowerCase() === 'test') return 'test';
  let said = String(rec.rsvpStatus || '').trim().toLowerCase();
  if (said === 'yes' && !rec.rsvpRespondedAt) said = '';
  /* 'unanswered' means asked and no reply yet — not an answer (admin.html rsvpHasAnswered). */
  if ((said && said !== 'unanswered') || rec.maybeNextYear === true) return 'answered';
  if (rec.noAutomationEmails === true) return 'optedout';
  /* ⭐ [[EM-39]] AN ADDRESS THAT CANNOT BE SENT TO IS "NO EMAIL" (2026-11-09). On 9 November the
     9 AM run reached one customer whose address EmailJS called corrupted, and because a refusal
     stops the run (below), nobody got their RSVP that morning — or the next, since he was still
     first. The shape test is the SAME regex rsvpSendSkipReason uses in admin.html, so the card's
     No-email list and this skip name the same people; the gate compares the two spellings. */
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(rec.email || '').trim())) return 'noemail';
  if (rec.rsvpEmailedAt || rec.arrearsRsvpEmailAt) {
    /* ⭐ [[EM-40]] ASK AGAIN (2026-11-09). Without `remind` this is the first-wave rule and
       somebody already emailed is never emailed again. With it — `{ afterDays }` read off the
       plan by runRsvpDailyBatch — they are owed a reminder once their LAST ask (the latest of
       rsvpEmailedAt, arrearsRsvpEmailAt and rsvpRemindedAt) is that many days old. The same
       reading as admin.html's rsvpLastAskMillis, spelled out here because the gate lifts this
       function alone. A send stamps rsvpRemindedAt, so the same rule spaces the next one. */
    if (!remind || !(Number(remind.afterDays) > 0)) return 'emailed';
    const ms = function (v) {
      if (!v) return 0;
      if (typeof v.toDate === 'function') { const t = v.toDate(); return isNaN(t.getTime()) ? 0 : t.getTime(); }
      if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
      const t = new Date(v); return isNaN(t.getTime()) ? 0 : t.getTime();
    };
    const last = Math.max(ms(rec.rsvpEmailedAt), ms(rec.arrearsRsvpEmailAt), ms(rec.rsvpRemindedAt));
    if (!(last > 0)) return 'emailed';
    const now = (typeof remind.now === 'number') ? remind.now : Date.now();
    return (now - last) >= Number(remind.afterDays) * 86400000 ? '' : 'emailed';
  }
  return '';
}

async function runRsvpDailyBatch(source) {
  const out = { sent: 0, skipped: 0, errors: [], source: source, stopped: '',
                cap: RSVP_DAILY_CAP, remaining: 0, standard: 0, arrears: 0, badAddress: 0, reminded: 0,
                doneThisRound: 0, finished: false };

  const planSnap = await db.collection('settings').doc('rsvpSendPlan').get();
  const plan = planSnap.exists ? (planSnap.data() || {}) : null;
  if (!plan || !Array.isArray(plan.queue) || !plan.queue.length) {
    out.stopped = 'There is no RSVP send plan. Build one from Automation Emails > Send the RSVP 200 a day.';
    return out;
  }
  /* ⚠ A PLAN FROM LAST SEASON SENDS NOTHING. Start New Season clears every
     `rsvpEmailedAt`, so a plan left behind would read the whole book as unstamped and
     re-send last year's RSVP to everybody on it, using last year's split between who
     owed money and who did not. The year is written when the plan is built and must
     match; a plan with no year at all is refused rather than assumed to be current. */
  const thisYear = new Date().getFullYear();
  if (Number(plan.season) !== thisYear) {
    out.stopped = 'The saved RSVP plan is for ' + (plan.season || 'an unknown season')
      + ' and this is ' + thisYear + '. Build it again so it uses this season’s customers.';
    return out;
  }

  const cfgSnap = await db.collection('settings').doc('emailjs').get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : {};
  if (!cfg.serviceId || !cfg.templateId || !cfg.privateKey) {
    out.stopped = 'EmailJS is not set up on the server (Automation Emails > EmailJS Setup). '
      + 'The private key is the one the server needs and the browser does not, so a send that '
      + 'works from the Send the whole RSVP button can still leave this empty.';
    return out;
  }

  /* ⭐ THE PLAN NAMES THE TEMPLATES BY ID, AND THAT IS NOT A CONVENIENCE (2026-09-10).
     The first version looked them up here by the names "RSVP Email" and "Not Paid RSVP" —
     a SECOND opinion about which of her emails is which, and one that disagrees with the
     screen. admin.html's `rsvpWholeTemplates` finds an RSVP template by its CONTENT (any
     {{rsvp_yes_button}} / {{rsvp_no_link}} token) or by sitting in a folder called RSVP,
     and then picks the ordinary one by name with an explicit fallback to "any RSVP that is
     not the Not Paid one". So a template the office has renamed is still found up there and
     was NOT found down here: the card would show a plan of several hundred and this would
     refuse every single morning with "missing a template". A calendar that is switched on
     and silently sends nothing is the exact failure the whole feature exists to prevent.
     ⚠ SO THE IDS ARE RESOLVED ONCE, ON THE SCREEN THAT CAN SHOW HER WHICH TWO IT PICKED,
     and stored on the plan. This loads them and nothing else.
     ⚠ A PLAN FROM BEFORE THE IDS EXISTED IS REFUSED RATHER THAN GUESSED AT. Falling back
     to the old name lookup here would quietly restore the disagreement for exactly the
     plans most likely to have it, and the fix is one press of Build the plan. */
  const tplIds = { standard: String(plan.standardTemplateId || ''), arrears: String(plan.arrearsTemplateId || '') };
  if (!tplIds.standard || !tplIds.arrears) {
    out.stopped = 'This plan does not say which of your RSVP emails to send. Press Build '
      + 'the plan again — it records the two templates by name and id so this run sends '
      + 'exactly the ones the card shows you.';
    return out;
  }
  const tpls = {};
  for (const kind of ['standard', 'arrears']) {
    const snap = await db.collection('emailTemplates').doc(tplIds[kind]).get();
    /* ⚠ BOTH TEMPLATES OR NEITHER — the same rule the office's own button has, and the
       argument is stronger here: that button at least leaves a line on screen saying half
       the book was not asked, whereas nobody is watching a 9 AM schedule. */
    if (!snap.exists) {
      out.stopped = 'The ' + (kind === 'arrears' ? '"Not Paid"' : 'ordinary')
        + ' RSVP email on this plan has been deleted or renamed since the plan was built, '
        + 'so nothing was sent. Press Build the plan again.';
      return out;
    }
    tpls[kind] = snap.data() || {};
  }
  const subjects = {
    standard: templateSubjectOr(tpls.standard, 'Your Christmas lights this year'),
    arrears: templateSubjectOr(tpls.arrears, 'Your Christmas lights this year — and last season’s balance')
  };

  const perDay = Math.max(1, Number(plan.perDay) || RSVP_DAILY_CAP);
  out.cap = perDay;
  /* [[EM-39]] recipient-shaped refusals in a row; reset by a successful send. */
  let refusedInARow = 0;
  const RSVP_DRIP_REFUSALS_IN_A_ROW = 3;
  /* [[EM-40]] Ask again, read off the plan: off unless Build the plan saved it on. */
  const remind = plan.remind === true ? { afterDays: Math.max(1, Math.min(60, Math.round(Number(plan.remindAfterDays) || 7))) } : null;
  /* ⭐ [[EM-42]] ONE ROUND PER BUILD (2026-11-10). Addie: "can we make it so after all are sent it
     automatically unticks until we tick it again". A plan is one round: anybody already asked
     SINCE THE PLAN WAS BUILT is done for this round, whatever the Ask-again days say — without
     this, days = 1 re-reaches the first rows of a multi-morning queue before the last rows are
     ever sent. A plan saved before builtAt existed has no floor and behaves as it always did. */
  const askMs = function (v) {
    if (!v) return 0;
    if (typeof v.toDate === 'function') { const t = v.toDate(); return isNaN(t.getTime()) ? 0 : t.getTime(); }
    if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
    const t = new Date(v); return isNaN(t.getTime()) ? 0 : t.getTime();
  };
  const builtAtMs = askMs(plan.builtAt);

  for (const row of plan.queue) {
    const id = row && row.id;
    if (!id) { out.skipped++; continue; }
    /* ⚠ THE CAP IS COUNTED IN SENDS, NEVER IN ROWS WALKED. Counting rows would make a
       plan whose first 200 names are already stamped send NOTHING on day two, and the
       drip would stall with no error anywhere — it would simply report 0 sent, which
       reads as "everybody has been asked". */
    if (out.sent >= perDay) { out.remaining++; continue; }

    let snap;
    try {
      snap = await db.collection('jobAddresses').doc(id).get();
    } catch (err) {
      out.errors.push(id + ': could not be read — ' + ((err && err.message) || err));
      continue;
    }
    /* A customer deleted since the plan was built is a skip, not an error: the plan is
       a list of candidates and somebody leaving the book is an ordinary answer to it. */
    if (!snap.exists) { out.skipped++; continue; }
    const d = snap.data() || {};
    if (builtAtMs > 0 && Math.max(askMs(d.rsvpEmailedAt), askMs(d.arrearsRsvpEmailAt), askMs(d.rsvpRemindedAt)) >= builtAtMs) {
      out.skipped++; out.doneThisRound++; continue;
    }
    const why = rsvpStillOwedServer(d, remind);
    /* ⭐ [[EM-39]] A PRESENT-BUT-UNSENDABLE ADDRESS IS NAMED, NEVER A QUIET SKIP. "No email" is an
       ordinary skip; an address somebody TYPED that cannot be delivered is a record the office has to
       fix, and the only place it can learn that is this list. Not stamped, so once the address is
       corrected the next morning sends to them. */
    if (why === 'noemail' && String(d.email || '').trim()) {
      out.badAddress++;
      out.errors.push((d.name || id) + ': their email address “' + String(d.email).trim() + '” cannot be sent to'
        + ' — fix it in All Customers. They were skipped; nobody else was held back.');
      continue;
    }
    if (why) { out.skipped++; continue; }

    const kind = (row.t === 'arrears') ? 'arrears' : 'standard';
    try {
      const body = await rsvpEmailBodyServer(id, d, tpls[kind].body || '');
      const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: cfg.serviceId,
          template_id: cfg.templateId,
          user_id: cfg.publicKey || '',
          accessToken: cfg.privateKey,
          template_params: {
            to_email: String(d.email || '').trim(), to_name: d.name || '',
            subject: String(subjects[kind]).split('{{name}}').join(properNameServer(d.name) || 'there'),
            body: body, message: body
          }
        })
      });
      if (!res.ok) {
        const text = (await res.text()).slice(0, 200);
        /* ⭐ A REFUSAL STOPS THE RUN RATHER THAN BURNING THE CAP (EM-02's lesson, on a
           schedule this time). Gmail's limit is on the ACCOUNT, so once it says no the
           next 199 attempts fail too — and every one of them is a real customer on a
           real error list somebody then has to read. Nothing is stamped, so tomorrow
           picks up exactly where this stopped.
           ⛔ NARROWED 2026-11-09 ([[EM-39]]) — the line below used to read "IT STOPS ON ANY
           REFUSAL, not only on one that names a rate limit", on the argument that matching
           somebody else's error wording costs 200 failures when it is wrong. On 9 November
           that rule met its own cost the other way: EmailJS refused ONE customer with "The
           recipients address is corrupted", the run stopped at sent 0, and it would have
           stopped at the same person every morning until somebody read the card. A refusal
           that names the RECIPIENT is about that one address, so that person is skipped
           (unstamped, named) and the run carries on. ⚠ THE OLD ARGUMENT STILL HOLDS FOR THE
           WORDING WE CANNOT CLASSIFY, so anything else still stops the run — AND a recipient
           refusal three times in a row stops it too, because three in a row is the account
           talking whatever words it uses. That cap is what bounds the cost of a wrong guess
           to three failures rather than two hundred. */
        if (/recipient|corrupt|invalid (e-?mail|address)|(e-?mail|address)[^.]{0,30}(invalid|not valid|malformed)/i.test(text)) {
          out.badAddress++;
          refusedInARow++;
          out.errors.push((d.name || id) + ': the mail service refused their email address “' + String(d.email || '').trim()
            + '” (' + text + ') — fix it in All Customers. They were skipped; nobody else was held back.');
          if (refusedInARow < RSVP_DRIP_REFUSALS_IN_A_ROW) continue;
          out.stopped = 'The mail service refused ' + refusedInARow + ' people in a row, which is the account '
            + 'saying no rather than one bad address — the rest of today’s batch was held back, nobody was '
            + 'stamped, and tomorrow carries on from here. Last reason: ' + text;
          break;
        }
        out.errors.push((d.name || id) + ': ' + text);
        out.stopped = 'The mail service refused a send, so the rest of today’s batch was '
          + 'held back — nobody was stamped, and tomorrow carries on from here. Reason: ' + text;
        break;
      }
      refusedInARow = 0;
      /* ⚠ STAMPED ONLY AFTER THE SEND SUCCEEDS. Stamping first loses the customer for
         the whole season on one bad response from the mail service. */
      /* ⭐ [[EM-40]] A REMINDER STAMPS rsvpRemindedAt AND LEAVES THE FIRST-ASK STAMPS ALONE.
         rsvpEmailedAt is the record that they were asked this season (Schedule › Waiting on
         RSVP, the No-email list, the first-wave skip all read it) and must keep its first
         date; the reminder's own stamp is what the `days` rule spaces the next one from, and
         rsvpRemindCount says how many times they have been asked again. */
      const again = !!(d.rsvpEmailedAt || d.arrearsRsvpEmailAt);
      const stamp = again
        ? { rsvpRemindedAt: admin.firestore.FieldValue.serverTimestamp(), rsvpRemindCount: admin.firestore.FieldValue.increment(1) }
        : { rsvpEmailedAt: admin.firestore.FieldValue.serverTimestamp() };
      /* ⚠ THE ARREARS HALF IS STAMPED TWICE, ON PURPOSE. `runArrearsRsvpBatch` is a
         separate schedule reading `arrearsRsvpEmailAt`, and somebody who has just had
         the Not Paid RSVP from here must not get the identical email from there an hour
         later. Writing both stamps says "this person has had the Not Paid email" in the
         one field that chase reads. */
      if (kind === 'arrears') stamp.arrearsRsvpEmailAt = admin.firestore.FieldValue.serverTimestamp();
      await snap.ref.update(stamp);
      out.sent++;
      out[kind]++;
      if (again) out.reminded++;
    } catch (err) {
      out.errors.push((d.name || id) + ': ' + ((err && err.message) || err));
    }
  }

  /* ⭐ WHAT THE RUN DID, WRITTEN WHERE THE CARD READS IT. A schedule nobody watches has
     to leave a record, or the only way to know whether it ran is that emails arrived —
     and the failure worth catching is the one where it ran and sent nothing. */
  /* ⭐ [[EM-42]] THE ROUND IS FINISHED WHEN THE RUN WALKED THE WHOLE LIST — nobody left over for
     tomorrow, the run did not stop early, and no send failed for a reason other than a named bad
     address (those stay on the card to fix and must not keep the drip running for ever). Then the
     9 AM switch turns ITSELF off and stays off until somebody ticks it again. */
  out.finished = !out.stopped && out.remaining === 0 && (out.errors.length - out.badAddress) <= 0;
  try {
    await planSnap.ref.set({
      ...(out.finished ? { enabled: false, autoOffAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
      lastFinished: out.finished,
      lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
      lastRunSource: source,
      lastSent: out.sent,
      lastSkipped: out.skipped,
      lastErrors: out.errors.slice(0, 5),
      lastBadAddress: out.badAddress,
      lastReminded: out.reminded,
      lastStopped: out.stopped || ''
    }, { merge: true });
  } catch (err) {
    /* Logged rather than swallowed (Addie, 2026-08-25: "nothing should fail quietly").
       The emails have gone; a failure to write a note about them must never be reported
       as the send failing. */
    console.error('[HU] could not record the RSVP drip run:', err);
  }

  /* ⭐ AND THE SEASON IS MARKED THE FIRST TIME ANYTHING ACTUALLY GOES OUT. `rsvpSentAt`
     is the difference between "they have not replied" and "we have not asked them",
     which is what makes Schedule > Waiting on RSVP a list of calls rather than a screen
     full of nothing. The per-customer truth is `rsvpEmailedAt` and always was; this is
     the season-level fact, and the drip starting IS the RSVP having gone out.
     ⚠ ONLY WHEN IT IS ABSENT, and only when at least one email left. A send that failed
     for everybody has asked nobody, and overwriting an existing mark would move the date
     every morning for however many days the drip runs. */
  if (out.sent > 0) {
    try {
      const seasonRef = db.collection('settings').doc('season');
      const seasonSnap = await seasonRef.get();
      if (!seasonSnap.exists || !seasonSnap.data().rsvpSentAt) {
        await seasonRef.set({
          rsvpSentAt: admin.firestore.FieldValue.serverTimestamp(),
          rsvpSentCount: out.sent,
          rsvpSentBy: 'the daily RSVP drip'
        }, { merge: true });
      }
    } catch (err) {
      console.error('[HU] could not record that the RSVP has gone out:', err);
    }
  }
  return out;
}

/* ⭐ THE LATE-FEE EMAIL — 1 APRIL, BY ITSELF (added 2026-09-11) --------------
 * Addie, setting the new invoice terms: "they have until february to get them
 * paid. We will give them one text reminder at the end of February than if they
 * don't respond by end of March than they will get a fee email at beginning of
 * April", and on 2026-08-29, on this send specifically: "The last email with a
 * fee should automatically send with new invoice."
 *
 * ⭐ THIS IS THE ONLY THING IN THE APP THAT CHARGES A CUSTOMER WITHOUT A PERSON
 * PRESSING ANYTHING, which is why nearly every line below is a refusal. The $30
 * fees both have a human or a customer's own action behind them; this one fires
 * on a date, over the whole book, with nobody watching. Every guard here is
 * about the same failure: charging somebody twice, or charging somebody who
 * should not have been charged at all.
 *
 * ⚠ "IF THEY DON'T RESPOND" MEANS THEY HAVE NOT PAID IN FULL. Asked directly
 * whether a customer who replies to the February text but sends no money should
 * escape the fee, Addie chose "They haven't PAID in full" — the same reading as
 * her 2026-08-29 wording, "they didn't pay or only partial pay". So there is no
 * "they answered" flag anywhere in this and there must not be one: a reply is
 * not a payment, and the only thing this reads is the balance.
 *
 * ⚠ STAMPED ONCE, AND THE STAMP IS CHECKED BEFORE THE MONEY MOVES. `lateFeeAt`
 * on the invoice is what makes this safe to re-run — by hand, or because the
 * scheduler retried, or because somebody presses Run It Now in April and again
 * in May. A batch that charged on every pass would quietly add $40 a month to
 * the customers least able to pay it, and nothing on any screen would say why
 * their balance kept climbing.
 *
 * ⚠ AND THE FEE IS WRITTEN BEFORE THE EMAIL IS SENT, DELIBERATELY, which is the
 * opposite order to every other send in this file. Those stamp after a
 * successful send so a bad response from the mail service cannot lose a customer
 * for the season. Here the stamp guards MONEY: send-then-write means a send that
 * succeeds and a write that fails leaves the customer told about a fee that is
 * not on their bill, and the next run charges it again. Write-then-send fails
 * the other way — the fee is on the bill and the email did not arrive — which is
 * visible on the invoice, fixable with the × the office already has, and does
 * not double-charge anybody. The failed send is counted and reported.
 *
 * ⚠ THE ARREARS LINE IS NOT A LATE FEE AND MUST NOT BE ONE. Last season's
 * carried debt already sits in this same ledger, and it reached this bill by
 * being unpaid — so a rule that charged for an unpaid balance without looking at
 * WHY would fine somebody in April for a debt this bill was created to carry,
 * every year, for ever. This charges against THIS season's bill only: an invoice
 * whose whole outstanding amount is carried arrears is skipped.
 *
 * ⚠ IT NEVER RUNS BEFORE ITS OWN DATE. The gate is each invoice's own
 * `invoiceFeeChaseDateServer`, not "is it April" — a bill issued late enough to
 * roll into the following February (see js/money.js) has its own later April,
 * and a calendar check would charge it eleven months early.
 * ------------------------------------------------------------------------- */
/* ⛔ NO LATE FEE ON A BILL NOBODY SENT THEM ([[EM-33]], 2026-10-13). Addie: "if invoice was
 * never sent than they should not get a fee however we need something to tell us whos
 * invoice did not get sent."
 * ⚠ `invoicedAt` CANNOT ANSWER IT. The 7 PM run stamps it when the bill is WORKED OUT, above
 * the send — so a bill whose email failed (the EmailJS block, 9 Sep to 12 Oct 2026), or that
 * went to somebody with no email address, carries an invoicedAt and was never sent. What
 * records a real send is on the HOUSES: `invoiceEmailSent`, set by the run after a send that
 * worked and on a by-hand bill, and `invoiceSentByHand`, the office's own tick ([[EM-28]]).
 * Start New Season clears both, in step with the invoice it resets.
 * ⚠ ANY HOUSE ON THE BILL — the same question the run itself asks, because one email goes to
 * the payer for the whole bill. The houses are the bill's own `billedHouseIds` where it has
 * them, else every house filed under the invoice's key (bill-to first, then their own).
 * ⚠ ITS OWN FUNCTION, AND THE OFFICE'S `invoiceWasSent` IS ITS TWIN, so the list of who was
 * not sent and the houses the April run refuses to fine are the same people. */
function invoiceWasSentServer(houses) {
  return (Array.isArray(houses) ? houses : []).some(function (h) {
    return !!h && (h.invoiceEmailSent === true || h.invoiceSentByHand === true);
  });
}
function invoiceHousesServer(inv, key, book) {
  const ids = (inv && Array.isArray(inv.billedHouseIds)) ? inv.billedHouseIds : [];
  if (ids.length) return ids.map(function (id) { return book.byId[id]; }).filter(Boolean);
  return (book.byKey[key] || []).slice();
}
function invoiceBookServer(docs) {
  const book = { byId: {}, byKey: {} };
  (docs || []).forEach(function (d) {
    const data = d.data() || {};
    book.byId[d.id] = data;
    const key = digitsOnly(data.billToPhone) || invoiceKeyFor(data);
    if (!key) return;
    (book.byKey[key] = book.byKey[key] || []).push(data);
  });
  return book;
}

async function runLateFeeBatch(source, opts) {
  const o = opts || {};
  const dryRun = o.dryRun === true;
  const nowMs = Number(o.nowMs) || Date.now();
  const out = { charged: 0, wouldCharge: 0, skipped: 0, amount: 0, errors: [],
                names: [], notSent: [], source: source, dryRun: dryRun, stopped: '' };

  const cfgSnap = await db.collection('settings').doc('emailjs').get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : {};
  if (!dryRun && (!cfg.serviceId || !cfg.templateId || !cfg.privateKey)) {
    out.stopped = 'EmailJS is not set up on the server (Automation Emails > EmailJS Setup).';
    return out;
  }

  const tplSnap = await findTemplateSnapByName('Late Fee Notice');
  const tplData = tplSnap.empty ? null : tplSnap.docs[0].data();
  /* ⚠ A MISSING TEMPLATE DOES NOT STOP THE RUN, and does not go quiet either.
     The arrears batch stops dead without its template because nothing is lost by
     waiting — nobody has been charged. Here the fee is a decision that is due
     today, so the email goes out from a built-in body and the missing template
     is reported, rather than the whole book silently going uncharged for a year
     because somebody renamed a row under Templates. */
  if (tplSnap.empty) {
    out.errors.push('There is no email template called "Late Fee Notice" (Automation Emails > Templates > Billing), so a plain built-in wording was used.');
  }
  const templateBody = (tplData && tplData.body)
    || 'Hi {{name}},<br><br>Your Christmas lights invoice was due on {{due_date}} and we have not received payment.<br><br>A late fee of {{late_fee}} has been added to your account, so the amount now due is {{amount_due}}.<br><br>{{pay_button}} {{venmo_button}}<br><br>If you have already paid, or if something is wrong here, please let us know: {{message_link}}<br><br>&mdash; Highlighting Utah';
  const subject = templateSubjectOr(tplData, 'Your Highlighting Utah invoice is past due');

  const snap = await db.collection('invoices').get();
  /* The whole book once, so "was this bill ever sent?" is one lookup per invoice. */
  const book = invoiceBookServer((await db.collection('jobAddresses').get()).docs);
  for (const docSnap of snap.docs) {
    const inv = docSnap.data() || {};

    /* Already charged this season. The one guard that makes a re-run safe. */
    if (inv.lateFeeAt) { out.skipped++; continue; }

    /* Nothing owing. computeInvoiceStatusServer is the one rule for this — a
       hand-rolled `total > paid` here is how a screen and a charge start
       disagreeing about who is settled. */
    const status = computeInvoiceStatusServer(
      inv.install, inv.removal || 0, inv.deposit || 0, inv.credits || 0, inv.changeFees || 0);
    if (status === 'Paid in Full') { out.skipped++; continue; }

    /* Never billed at all — there is no due date to be past. */
    const issued = (inv.invoicedAt && inv.invoicedAt.toDate) ? inv.invoicedAt.toDate()
                 : ((inv.updatedAt && inv.updatedAt.toDate) ? inv.updatedAt.toDate() : null);
    if (!issued) { out.skipped++; continue; }
    const feeDay = invoiceFeeChaseDateServer(issued);
    if (!feeDay || nowMs < feeDay.getTime()) { out.skipped++; continue; }

    /* ⚠ AN INVOICE THAT IS ONLY LAST SEASON'S DEBT IS NOT LATE FOR THIS ONE.
       See the header: charging here would fine the same customer every April for
       the same carried balance. */
    const owedNow = Math.max(0,
      (Number(inv.install) || 0) + (Number(inv.removal) || 0) + (Number(inv.changeFees) || 0)
      - (Number(inv.credits) || 0) - (Number(inv.deposit) || 0));
    const carried = arrearsOutstandingServer(inv);
    /* ⚠ WHOLE CENTS, the same discipline computeInvoiceStatus and arrearsSettled use.
       Compared as floats, a customer whose only remaining balance is carried debt can
       come out a fraction above zero and be charged a $40 late fee for last season —
       exactly what the line below is here to prevent. */
    if (centsOf(owedNow) - centsOf(carried) <= 0) { out.skipped++; continue; }

    /* ⚠ THE TEST RECORD CARRIES ADDIE'S OWN DETAILS, so skipping it is not
       housekeeping — it is the difference between a dry run and charging the
       owner a late fee on a debt she does not have. */
    if (inv.isTestRecord === true) { out.skipped++; continue; }
    if (digitsOnly(inv.phone) === '3853912235' && String(inv.name || '').trim().toLowerCase() === 'test') { out.skipped++; continue; }

    /* ⛔ NEVER SENT, NEVER FINED ([[EM-33]]). Last of the refusals, so a bill that owes
       nothing or is already charged is not reported here as one that was missed — this list
       is only the people who WOULD have been fined, which is who the office must chase. */
    if (!invoiceWasSentServer(invoiceHousesServer(inv, docSnap.id, book))) {
      out.skipped++;
      if (out.notSent.length < 60) out.notSent.push(inv.name || docSnap.id);
      continue;
    }

    const fee = lateFeeAmountServer(inv);
    const newDue = owedNow + fee;

    if (dryRun) {
      out.wouldCharge++;
      out.amount += fee;
      if (out.names.length < 40) out.names.push((inv.name || docSnap.id) + ' — $' + fee.toFixed(2));
      continue;
    }

    try {
      /* ⚠ THE LEDGER IS THE TOTAL. `changeFees` is a stored sum of
         `changeFeeNotes`, and the × in Edit Customer rebuilds one from the other
         — so a fee added to the total without its note cannot be waived, and a
         note without the total does not reach the bill. Both, in one write. */
      const notes = Array.isArray(inv.changeFeeNotes) ? inv.changeFeeNotes.slice() : [];
      notes.push({
        amount: fee,
        kind: LATE_FEE_KIND,
        reason: 'Late fee — invoice unpaid after ' +
          invoiceDueDateServer(issued).toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'long', day: 'numeric', year: 'numeric' }),
        date: new Date().toISOString()
      });
      await docSnap.ref.update({
        changeFeeNotes: notes,
        changeFees: (Number(inv.changeFees) || 0) + fee,
        lateFeeAt: admin.firestore.FieldValue.serverTimestamp(),
        lateFeeAmount: fee,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      out.charged++;
      out.amount += fee;
      if (out.names.length < 40) out.names.push((inv.name || docSnap.id) + ' — $' + fee.toFixed(2));
    } catch (err) {
      out.errors.push('Could not add the fee for ' + (inv.name || docSnap.id) + ': ' + ((err && err.message) || err));
      continue;
    }

    /* The email. A failure here leaves the fee on the bill and is REPORTED —
       see the header for why that is the right way round. */
    const email = String(inv.email || '').trim();
    if (!email) {
      out.errors.push((inv.name || docSnap.id) + ': the fee was added but there is no email address to tell them about it.');
      continue;
    }
    try {
      const portalUrl = 'https://highlightingutah.com/#/payment'
        + (inv.portalToken ? ('?token=' + inv.portalToken) : '');
      const venmoUrl = 'https://venmo.com/HighLightingUtah?txn=pay&amount='
        + newDue.toFixed(2) + '&note=' + encodeURIComponent('Christmas Lights');
      const messagesUrl = 'https://highlightingutah.com/#/contact';
      const btnStyleGold = 'display:inline-block; padding:12px 28px; border-radius:8px; text-decoration:none; font-weight:bold; font-family:Arial,sans-serif; font-size:15px; margin:6px 8px 6px 0; background:#D89F3D; color:#1E3B2C;';

      let body = templateBody;
      body = body.split('{{name}}').join(properNameServer(inv.name) || 'there');
      body = body.split('{{late_fee}}').join('$' + fee.toFixed(2));
      body = body.split('{{amount_due}}').join('$' + newDue.toFixed(2));
      body = body.split('{{amount_paid}}').join('$' + (Number(inv.deposit) || 0).toFixed(2));
      body = body.split('{{due_date}}').join(
        invoiceDueDateServer(issued).toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' }));
      body = body.split('{{portal_link}}').join(portalUrl);
      body = body.split('{{portal_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">Log Into Your Portal</a>');
      body = body.split('{{pay_button}}').join('<a href="' + portalUrl + '" style="' + btnStyleGold + '">Pay Your Invoice</a>');
      body = body.split('{{venmo_link}}').join(venmoUrl);
      body = body.split('{{venmo_button}}').join('<a href="' + venmoUrl + '" style="' + btnStyleGold + '">Pay with Venmo</a>');
      body = body.split('{{message_link}}').join(messagesUrl);
      body = body.split('{{messages_link}}').join(messagesUrl);
      body = body.replace(/\n/g, '<br>');

      const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: cfg.serviceId,
          template_id: cfg.templateId,
          user_id: cfg.publicKey || '',
          accessToken: cfg.privateKey,
          template_params: {
            to_email: email, to_name: inv.name || '',
            subject: String(subject).split('{{name}}').join(properNameServer(inv.name) || 'there'),
            body: body, message: body
          }
        })
      });
      if (!res.ok) {
        out.errors.push((inv.name || docSnap.id) + ': the fee was added but the email failed — ' + (await res.text()).slice(0, 120));
      }
    } catch (err) {
      out.errors.push((inv.name || docSnap.id) + ': the fee was added but the email failed — ' + ((err && err.message) || err));
    }
  }
  return out;
}

/* 1 April, 10 AM Mountain. ⚠ AN HOUR CLEAR OF NOTHING ELSE THAT DAY — the RSVP
   drip is 9 AM and the arrears/nudge batches are 10 AM, but those only run in
   the autumn, so April has this hour to itself on one Gmail account. */
exports.sendLateFeeEmails = onSchedule(
  { schedule: '0 10 1 4 *', timeZone: 'America/Denver', memory: '512MiB', timeoutSeconds: 540 },
  async () => {
    const autoSnap = await db.collection('settings').doc('lateFeeAutomation').get();
    /* ⚠ DEFAULTS TO OFF, AND THAT IS DELIBERATE FOR THE FIRST SEASON. This is
       the only automatic charge in the app and it first fires in April 2027;
       Addie turns it on from Invoices > Nightly Automation once she has seen the
       dry run. Defaulting ON would mean the first anybody knew of a bug in it was
       a few hundred customers being charged. */
    if (!autoSnap.exists || !autoSnap.data().enabled) return;
    await runLateFeeBatch('schedule');
  }
);

/* Preview and manual run, from Invoices. The preview writes nothing. */
exports.previewLateFees = onCall({ memory: '512MiB', timeoutSeconds: 300 }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  return await runLateFeeBatch('preview', { dryRun: true });
});
exports.runLateFeesNow = onCall({ memory: '512MiB', timeoutSeconds: 540 }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  return await runLateFeeBatch('manual');
});

exports.sendRsvpDaily = onSchedule(
  /* 9 AM, an hour clear of the unpaid chase and the quote nudges — see the note above. */
  { schedule: '0 9 * * *', timeZone: 'America/Denver', memory: '512MiB', timeoutSeconds: 540 },
  async () => {
    const planSnap = await db.collection('settings').doc('rsvpSendPlan').get();
    if (!planSnap.exists || !planSnap.data().enabled) {
      return; // off — and off is the shipped state. See the block above.
    }
    const res = await runRsvpDailyBatch('schedule');
    if (res.stopped) console.warn('[HU] RSVP drip stopped: ' + res.stopped);
  }
);

/* The same run, on demand, whether the switch is on or off — so the office can send
   today's batch by hand without turning the schedule on, and so the very first batch
   can be watched rather than waited for. */
exports.runRsvpDailyNow = onCall({ memory: '512MiB', timeoutSeconds: 540 }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  return await runRsvpDailyBatch('manual');
});

exports.sendArrearsRsvpEmails = onSchedule(
  { schedule: '0 10 * * *', timeZone: 'America/Denver', memory: '512MiB' },
  async () => {
    const autoSnap = await db.collection('settings').doc('arrearsRsvpAutomation').get();
    if (!autoSnap.exists || !autoSnap.data().enabled) {
      return; // off — and off is the shipped state. See the block above.
    }
    await runArrearsRsvpBatch('schedule');
  }
);

/* The same run, on demand, whether the switch is on or off — so the office can
   send one batch by hand without ever turning the automation on. That is the
   closest thing to what Addie said she wanted to do herself. */
exports.runArrearsRsvpNow = onCall({ memory: '512MiB', timeoutSeconds: 300 }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  return await runArrearsRsvpBatch('manual');
});

/* ⭐ CLOUDINARY IS WATCHED BEFORE IT RUNS OUT (2026-09-18, [[PROC-34]]). Dax: "we do use
 * cloudinary". Every quote photo, crew-sheet photo and fix photo lives there. On 2026-09-09 an
 * upload failed with "Cloudinary 401: cloud_name is disabled": Cloudinary had switched the
 * whole account off, and nothing had warned anybody first. It is on the Plus plan now, at 15%
 * of its monthly credits on 2026-09-18. What was missing is somebody being told BEFORE the
 * limit, not only when an upload fails.
 *
 * ⭐ ONE NOTE PER THRESHOLD PER MONTH, and one a day while the account is switched off. The
 * note's document id IS its ref, written with create(), so a second run finds it already
 * there and writes nothing. A daily note saying the same thing is how the Inbox teaches the
 * office to stop reading it.
 * ⚠ ANY OTHER FAILURE STAYS QUIET — a network blip or a changed API answer is not news
 * about the account, and crying wolf here buries the one note that matters. It is logged.
 * ⚠ cloudinaryUsageNote IS PURE, so run-all.js RUNS it rather than reading it. */
const CLOUDINARY_WARN_PERCENTS = [95, 80];
function cloudinaryUsageNote(usage, now) {
  const u = usage || {};
  const day = new Date(now || Date.now()).toISOString().slice(0, 10);
  if (u.error) {
    const why = String((u.error && u.error.message) || u.error);
    if (!/disabled/i.test(why)) return null;
    return {
      ref: 'cloudinary-off-' + day,
      message: 'Cloudinary, where every quote and crew photo is stored, has switched the account off ("' +
        why.slice(0, 120) + '"). Photos on quotes, crew sheets and the website will not show, and nothing new ' +
        'can be uploaded, until it is back on. This is usually the monthly credits running out: log in at ' +
        'cloudinary.com and check the plan and billing.'
    };
  }
  const credits = u.credits || {};
  const pct = Number(credits.used_percent);
  if (!isFinite(pct)) return null;
  const hit = CLOUDINARY_WARN_PERCENTS.find(t => pct >= t);
  if (!hit) return null;
  const month = String(u.last_updated || day).slice(0, 7);
  return {
    ref: 'cloudinary-usage-' + month + '-' + hit,
    message: 'Cloudinary, where every quote and crew photo is stored, has used ' + pct.toFixed(0) +
      '% of this month\'s credits (' + (Number(credits.usage) || 0) + ' of ' + (Number(credits.limit) || 0) +
      (u.plan ? ', ' + u.plan + ' plan' : '') + '). At 100% Cloudinary switches the account off, which is what ' +
      'happened on 9/9 when uploads failed with "cloud_name is disabled". Raise the plan at cloudinary.com, ' +
      'or clear out old images, before it runs out.'
  };
}
async function runCloudinaryUsageWatch() {
  let usage;
  try {
    const basic = Buffer.from(CLOUDINARY_API_KEY.value() + ':' + CLOUDINARY_API_SECRET.value()).toString('base64');
    const res = await fetch('https://api.cloudinary.com/v1_1/' + CLOUDINARY_CLOUD_NAME + '/usage',
      { headers: { Authorization: 'Basic ' + basic } });
    usage = await res.json().catch(() => ({}));
  } catch (err) {
    console.error('[HU] cloudinary usage read failed:', err);
    return { ok: false, noted: false };
  }
  const note = cloudinaryUsageNote(usage, Date.now());
  if (!note) return { ok: true, noted: false };
  try {
    await db.collection('messages').doc(note.ref).create({
      topic: 'Photo Storage Needs You', folder: 'System',
      name: '', phone: '', email: '', contactMethod: '',
      ref: note.ref, message: note.message,
      autoQueuedToWarehouse: false, needsReassign: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { ok: true, noted: true };
  } catch (err) {
    /* ALREADY_EXISTS is the dedupe working, not a failure. */
    if (err && (err.code === 6 || /already exists/i.test(String(err.message)))) return { ok: true, noted: false, already: true };
    console.error('[HU] cloudinary usage note failed:', err);
    return { ok: false, noted: false };
  }
}
exports.cloudinaryUsageWatch = onSchedule(
  { schedule: '0 8 * * *', timeZone: 'America/Denver', secrets: [CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET] },
  async () => { await runCloudinaryUsageWatch(); }
);

exports.sendQuoteNudges = onSchedule(
  { schedule: '0 10 * * *', timeZone: 'America/Denver', memory: '512MiB' },
  async () => { await runQuoteNudgeBatch('schedule'); }
);

/* Manual "run it now" for testing, from admin. */
exports.runQuoteNudgesNow = onCall({ memory: '512MiB', timeoutSeconds: 300 }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  return await runQuoteNudgeBatch('manual');
});

exports.sendNightlyInvoices = onSchedule(
  { schedule: '0 19 * * *', timeZone: 'America/Denver', memory: '512MiB' },
  async () => {
    const autoSnap = await db.collection('settings').doc('nightlyInvoiceAutomation').get();
    if (!autoSnap.exists || !autoSnap.data().enabled) {
      return; // automation turned off — do nothing, don't even log
    }
    await runInvoiceBatch('schedule');
  }
);

/* --- sendInvoicesNow -------------------------------------------------------
 * Manual "Send Invoices Now" button in Admin > Automation > EmailJS Setup.
 * Runs the exact same billing logic as the 7:00 PM automation, on demand —
 * works whether the automatic toggle is on or off, so this is the way to send
 * invoices out on a night the automation is turned off. Requires the caller
 * to be signed in (same Firebase Auth already used across admin.html).
 * ------------------------------------------------------------------------- */
exports.sendInvoicesNow = onCall({ memory: '512MiB', timeoutSeconds: 300 }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  return await runInvoiceBatch('manual');
});
