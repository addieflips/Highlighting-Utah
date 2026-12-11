/* money.js — the money and sizing rules, in one place.
 *
 * WHY THIS FILE EXISTS
 * These are the calculations that decide what a customer owes and how many
 * bins their house needs. They used to live in the middle of admin.html's
 * one-million-character script, where nothing could test them and every edit
 * risked touching something unrelated.
 *
 * Everything in here is "pure": each function takes numbers in and gives an
 * answer back. Nothing reads the screen, nothing talks to Firebase, nothing
 * remembers anything between calls. That is what makes it safe to move, and
 * what makes it testable on its own.
 *
 * This file is loaded by admin.html as a normal browser module — no build
 * step, no tooling. Netlify serves it as-is.
 *
 * ⚠ IMPORTANT: functions/index.js has its own copy of the invoice maths for
 * the nightly billing run. If you change a rule here, change it there too and
 * ship both in the same push, or the office and the nightly run will disagree
 * about what someone owes.
 */

/* How many feet fit in one bin. A house needs another bin for every 320 feet:
 * up to 320 is 1 bin, 321-640 is 2, 641-960 is 3, and so on. More than one bin
 * also means a 5000-series customer number instead of a regular one.
 *
 * ⭐ 320 SINCE 2026-09-10, Addie: "lets change feet to 320 feet in order to have two
 * bins." It was 260 before that, and 200 in some older training notes and UI text —
 * which is why NOTHING may type this number out for itself. Every screen, every
 * warning and every test reads it from here; the one place that hard-coded 200 sat
 * there contradicting the maths for weeks before anybody noticed.
 *
 * ⚠ THE BIN COUNT ON A RECORD IS STORED, NOT DERIVED. `numberOfBins` is written by
 * `cnBinsForFeet` at the moment a footage is saved, so raising this does NOT re-count
 * the houses already on the books — and it must not, because their bins are physically
 * labelled and their customer numbers are painted on. A house between 261 and 320 feet
 * is stored as 2 bins on a 5000-series number and would now be worked out as 1 on a
 * regular one; it keeps what it has until somebody re-saves its footage deliberately.
 * That is a decision about real boxes on real shelves, so it is the owner's to make.
 *
 * The NAME is historic — it used to be a single over/under cutoff between one bin and
 * two, because two was as high as it went. */
export const CN_DOUBLE_BIN_FEET = 320;

/* How many bins a house needs, from its measured feet. Never fewer than 1 —
 * a house with no feet measured yet still gets somewhere to put its lights. */
export function cnBinsForFeet(feet) {
  const f = Number(feet) || 0;
  if (f <= CN_DOUBLE_BIN_FEET) return 1;
  return Math.ceil(f / CN_DOUBLE_BIN_FEET);
}

/* Format a number as money for display, e.g. 1234.5 -> "$1,234.50".
 *
 * Always two decimal places. Without them a real balance of $1,234.50 printed
 * as "$1,234.5", and the customer's emailed invoice — which has always used
 * toFixed(2) on the server — disagreed with the office screen on the same
 * invoice. */
export function fmtMoney(n) {
  return '$' + (Number(n) || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/* Round to whole cents. Money arithmetic in floating point leaves crumbs:
 * 0.1 + 0.2 is 0.30000000000000004, so a customer who has paid every cent can
 * come out a fraction short and get filed as "Partial Payment" against a
 * balance that displays as $0.00 — stuck on the unpaid list forever with
 * nothing on screen to explain why. Comparing rounded cents fixes that.
 *
 * ⚠ functions/index.js has its own copy of this (centsOf). Change both. */
export function centsOf(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100);
}

/* THE ONE INVOICE RULE.
 *
 *   owed = (install + removal + changeFees) - credits - deposit, floored at $0
 *
 * changeFees is the $30 late light-change fee. It is NOT the $30 new-member
 * join fee — that one is folded into `install` by the nightly function and is
 * never a separate line. Leaving changeFees out of a balance calculation is
 * the bug that once caused PayPal to undercharge, so it is included here and
 * must stay included everywhere. */
export function computeInvoiceStatus(install, removal, deposit, credits, changeFees) {
  // Compared in whole cents — see centsOf. A fraction of a cent left over by
  // floating-point arithmetic must never be the difference between "Paid in
  // Full" and "Partial Payment".
  const gross = centsOf(install) + centsOf(removal) + centsOf(changeFees);   // the real charge (incl. light-change fees)
  const total = gross - centsOf(credits);                           // what's owed after credits
  const paid = centsOf(deposit);
  if (gross <= 0 && paid <= 0) return 'Unpaid';                    // a truly blank invoice
  if (total <= 0) return 'Paid in Full';                          // credits (and/or payments) cover it all
  if (paid <= 0) return 'Unpaid';
  if (paid >= total) return 'Paid in Full';
  return 'Partial Payment';
}

/* ⭐ THE ONE LIGHT-CHANGE RULE (added 2026-08-21).
 *
 * Owner, asked whether a colour change is a new-member fee or its own line:
 * "new member fee and change light fees are seperate but should get charged
 * seperetly for this so if new member changes lights again after 48 hours of
 * being a new member than they should get charged for light change and new
 * member fee which would put them at 6[0] dollars. So new member should not be
 * assigned on routes within 48 hours."
 *
 * ⚠ THIS REVERSES THE 2026-08-19 DECISION, deliberately and on her instruction.
 * That day the separate colour-change fee was removed and portalSave was changed
 * to set chargeNewMemberFee instead. The two fees are separate again, and they
 * STACK: a new member who changes colours outside their window pays both, $60.
 *
 * ⭐ AND THE FREE WINDOW AND THE ROUTE LOCK ARE THE SAME 48 HOURS. Owner: "48
 * hours will be from when they become a costumer and we won't schedule them
 * within that 48 hours so they can change there lights again if they choose",
 * and "if an old costumer or a new costumer outside the 48 hour window changes
 * lights than they should not be scheduled for another 48 hours."
 *
 * So there is ONE field — lightsLockedUntil on the customer — and it answers
 * both questions: are they still free to change, and may they be routed. They
 * are the same fact said twice, and keeping two fields for it is how they end
 * up disagreeing. Two events open a window: becoming a customer, and a charged
 * colour change.
 *
 * ⚠ THE WINDOW LIVES ON THE CUSTOMER, NOT THE INVOICE. It used to be
 * lastLightChangeFeeAt on the invoice document, which cannot work now: a brand
 * new customer's window has to exist before any invoice does. It is also the
 * more correct home — lights belong to a house, and a payer with two houses
 * should not have one house's colour change close the other's window.
 *
 * ⚠ A FIRST-TIME COLOUR IS NOT A CHANGE. Both `oldLights` and `newLights` must
 * be non-empty. Getting this wrong charges $30 to somebody filling their
 * colours in for the first time, and sweeps every new customer onto the Color
 * Changes sheet — which has happened once already, with twelve people.
 *
 * Pure on purpose: no clock, no Firestore, no document. Everything it needs is
 * passed in, so both copies can be fed identical inputs and compared.
 *
 * ⚠ functions/index.js has its own copy (applyLightChangeServer). Change both,
 * in the same push — money-parity.test.js runs them side by side and fails if
 * they ever disagree. */
/* ⭐ THE SET-UP FEE, AND IT IS ONE NUMBER IN ONE PLACE (2026-09-03). Addie: "make
 * the set up fee $25." It was 30, written out as a bare literal in EIGHT places
 * across two files — six in admin.html, two in functions/index.js — plus a dozen
 * sentences on screen that said "$30" in words. Changing a price meant finding all
 * of them, and missing one meant the office screen and the nightly billing run
 * disagreeing about what somebody owes.
 *
 * ⚠ THE SERVER CARRIES ITS OWN COPY, as it must — functions/index.js cannot import
 * a browser module — and money-parity.test.js fails the build the moment the two
 * numbers differ. Change it here and change it there, in the same push.
 *
 * ⚠ IT IS THE JOIN FEE, NOT THE LIGHT-CHANGE FEE. Both were $30 and they are
 * separate charges: a new member who changes their colours late pays both. Moving
 * one must never move the other, which is most of what this constant is for.
 *
 * ⚠ AND IT IS NOT HISTORY. An invoice that already carries the old fee is
 * recomputed against this number the next time it syncs, so a customer charged $30
 * before today comes out at $25 — one price for the season, which is the answer
 * that does not need explaining to whoever rings up. */
/* ⚠ $30 FROM 2026-09-07 (was 25). Dax: "we need to change the instalation fee to $30."
   The customer-facing name for this is the INSTALLATION FEE — that is what the invoice
   document, the invoice email and the quote all call it; "new member fee" is only the
   field name. Change it here and in functions/index.js in the SAME push: two copies of
   a money constant is what money-parity.test.js exists to catch. */
export const NEW_MEMBER_FEE = 30;
export const LIGHT_CHANGE_FEE = 30;
export const LIGHT_WINDOW_MS = 48 * 60 * 60 * 1000;

export function applyLightChange(o) {
  const opts = o || {};
  const now = Number(opts.nowMs) || 0;
  const oldLights = String(opts.oldLights == null ? '' : opts.oldLights);
  const newLights = String(opts.newLights == null ? '' : opts.newLights);
  const lockedUntil = Number(opts.lockedUntil) || 0;

  const differs = newLights !== oldLights;
  /* Both halves non-empty: filling colours in for the first time is not a
     change, and clearing them is not one either. */
  const isChange = differs && !!oldLights && !!newLights;
  /* One window, both meanings — see above. No window at all (0) reads as
     "not inside one", which is right for an old customer who has never had one. */
  const withinFreeWindow = lockedUntil > now;
  const charge = isChange && !withinFreeWindow;

  return {
    isChange: isChange,
    withinFreeWindow: withinFreeWindow,
    feeAmount: charge ? LIGHT_CHANGE_FEE : 0,
    /* Owner: "if invoice has already been sent out but they change there lights
       after invoice is sent out than the 30 dollars will be charged for next
       season but if invoice hasn't been sent out than it will be charged on
       there current invoice."

       ⚠ THIS IS WHY NOTHING HAS TO RE-OPEN A SENT BILL. invoiceEmailSent is
       only ever cleared by Start New Season, so a fee added to an already-sent
       invoice would sit there and never be posted to anybody. Sending it to
       next season is the answer that reaches the customer. */
    feeDestination: !charge ? 'none' : (opts.invoiceSent ? 'nextSeason' : 'invoice'),
    feeReason: charge ? 'Light change' : '',
    /* A change INSIDE the window is free and does NOT extend the window — the
       customer is still inside the one they already had. Only a charged change
       opens a new one. 0 means "leave lightsLockedUntil exactly as it is";
       writing the old value back would be the same thing said less clearly. */
    opensNewWindow: charge,
    lightsLockedUntil: charge ? (now + LIGHT_WINDOW_MS) : 0,
    /* What to TELL them — the end of whichever window they are now in. Never
       written to a document; the UI says "you can keep changing until X". */
    windowEndsAt: charge ? (now + LIGHT_WINDOW_MS) : lockedUntil,
    /* ⚠ DELIBERATELY WIDER THAN isChange, to preserve what the server already
       does. Colours recorded for the FIRST time on a customer a crew has
       already been given is still a card that changed under them, and narrowing
       this to isChange would lose that notification. It is a note, not a
       charge, so the cost of being wide is an extra line in the Inbox. */
    raiseReassignNote: differs && !!newLights && !!opts.scheduled,
    setLightsChangedAt: isChange
  };
}

/* The CSS class that colours a status pill on screen. */
export function statusClass(status) {
  if (status === 'Paid in Full') return 'status-paid';
  if (status === 'Partial Payment') return 'status-partial';
  return 'status-due';
}

/* Read the enrollment year however createdAt was stored (Firestore Timestamp,
 * {seconds}, Date, epoch number, or ISO string) so the $30 new-member fee is
 * detected the same way here as in the nightly Cloud Function. */
export function enrollmentYearOf(createdAt) {
  if (!createdAt) return null;
  try {
    if (typeof createdAt.toDate === 'function') return createdAt.toDate().getFullYear();
    if (createdAt instanceof Date) return createdAt.getFullYear();
    if (typeof createdAt.seconds === 'number') return new Date(createdAt.seconds * 1000).getFullYear();
    if (typeof createdAt === 'number') return new Date(createdAt).getFullYear();
    if (typeof createdAt === 'string') { const _d = new Date(createdAt); return isNaN(_d.getTime()) ? null : _d.getFullYear(); }
  } catch (e) { }
  return null;
}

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
 * ⚠ functions/index.js holds `houseBalancesServer`, the same text; money-parity
 * runs the two side by side. Change one, change the other, one push. */
export function houseBalances(houses, inv, newMemberFee) {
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

/* Which invoice document a customer belongs to. Phone digits if they have a
 * phone, otherwise their lowercased email.
 *
 * ⚠ KNOWN SHARP EDGE: two customers who share a phone number resolve to the
 * SAME invoice. A household with one phone can therefore end up sharing a
 * bill. This is existing behaviour, unchanged by this refactor — see the
 * duplicate-phone test in the QA workbook. */
export function custInvoiceKey(d) {
  const phone = String((d && d.phone) || '').replace(/\D/g, '');
  if (phone) return phone;
  return String((d && d.email) || '').toLowerCase().trim();
}


/* ⭐ LAST SEASON'S UNPAID BILL, CARRIED ONTO THIS ONE (added 2026-08-31).
 *
 * Addie, asked whether the debt should keep being written off at the reset:
 * "Carry it onto this year's bill." And on how a payment is read afterwards:
 * "If they were billed 400 last year and paid 400 last year than it is cleared
 * but if they needed to pay 800 and paid only 400 than bill is not cleared and
 * we cannot schedule them."
 *
 * ⚠ START NEW SEASON USED TO ERASE IT. The reset writes `install: newInstall,
 * deposit: 0` over every invoice, so a customer who never paid started the new
 * season owing this year's charge and nothing else — their debt written off in
 * silence, for all ~967 customers, with the only surviving record buried in
 * yearlySnapshots. That is the behaviour this replaces.
 *
 * ⭐ IT IS A LINE IN THE FEE LEDGER, NOT A NEW TERM IN THE FORMULA, and that is
 * the whole reason this change is small. `changeFeeNotes` is already a
 * kind-tagged ledger of additive charges: syncPayerInvoice leaves it alone and
 * still counts it (`existing.changeFees`), the Edit Customer save rebuilds only
 * the `manual` kind and keeps every other, the printed and emailed invoice
 * renders one row per note using that note's own `reason`, and the portal
 * already receives it — `changeFees` and `changeFeeNotes` are both in
 * INVOICE_READ_FIELDS. So the carried debt reaches the customer, the PayPal
 * total, the {{amount_due}} token and every balance in the app for free.
 * Adding a sixth term to computeInvoiceStatus would have meant 47 call sites in
 * admin.html, a second copy on the server and a rewritten parity sweep, to buy
 * exactly what the ledger already does.
 *
 * ⚠ SO THE LEDGER IS THE ONE SOURCE OF TRUTH FOR THE AMOUNT. Nothing stores the
 * carried figure a second time as a marker field. Two copies of one number is
 * how a bill and the rule that reads it start disagreeing, and here the two
 * would disagree about whether somebody may be sent a crew.
 *
 * ⚠ AND `kind` IS WHAT MAKES IT SURVIVE. A note with no kind reads as a
 * light-change fee to every existing reader; `arrears` is what lets the Edit
 * Customer rebuild keep it, the history name it correctly, and this rule find
 * it again. Do not write one without the kind.
 */
export const ARREARS_KIND = 'arrears';

/* How much of this invoice is last season's unpaid bill. Summed from the
 * ledger rather than read from a stored total, so an office hand-edit to the
 * line moves the rule with it instead of leaving the two out of step. */
export function arrearsOnInvoice(inv) {
  const notes = (inv && Array.isArray(inv.changeFeeNotes)) ? inv.changeFeeNotes : [];
  return notes.reduce(function (sum, n) {
    return sum + ((n && n.kind === ARREARS_KIND) ? (Number(n.amount) || 0) : 0);
  }, 0);
}

/* ⭐ OLDEST DEBT FIRST, WHICH IS WHAT MAKES THE QUESTION ANSWERABLE. Once last
 * year's amount sits on this year's bill there is one balance and two debts in
 * it, and a payment is just `deposit` going up — PayPal, Venmo, cash and the
 * payment importer all look identical by the time they reach here. So money is
 * read as paying off the carried amount before it touches this year's charge,
 * and "have they paid for last year?" becomes one subtraction that never has to
 * know where the money came from.
 *
 * ⚠ PART-PAYMENT IS NOT PAYMENT — Addie's own example: billed 800, paid 400,
 * "bill is not cleared and we cannot schedule them". The comparison is against
 * the WHOLE carried amount, never a proportion of it.
 *
 * ⚠ CREDITS COUNT, AND THAT IS THE ONE WAY A HOLD LIFTS WITHOUT CASH. A credit
 * is the office deciding the money is not owed — the same mechanism Q-013 names
 * for an "our fault" write-off — so once one covers the carried amount the debt
 * genuinely is not outstanding. It is deliberately NOT a hidden override flag:
 * it is money, on the invoice, visible to the customer and countable in the
 * books. Addie asked for no "hang them anyway" button and there is none.
 *
 * ⚠ WHOLE CENTS, via centsOf, for the same reason computeInvoiceStatus uses it:
 * a customer who has paid every cent must never come out a fraction short and
 * be held out of the season against a balance that displays as $0.00. */
export function arrearsSettled(inv) {
  const owed = centsOf(arrearsOnInvoice(inv));
  if (owed <= 0) return true;
  const paid = centsOf((inv && inv.deposit) || 0) + centsOf((inv && inv.credits) || 0);
  return paid >= owed;
}

/* The question the season rule asks: is last season's bill still outstanding?
 *
 * ⚠ NO INVOICE IS NOT A DEBT. A missing or unloaded invoice answers false —
 * "they do not owe" — and that direction is deliberate and matches every other
 * fail-safe in the season rule: holding somebody who paid costs a customer
 * their lights, while carrying somebody who did not costs one bundle. Anything
 * this cannot answer must keep them IN. */
export function owesFromLastSeason(inv) {
  if (!inv) return false;
  return arrearsOnInvoice(inv) > 0 && !arrearsSettled(inv);
}

/* How much of last season's carried balance is STILL outstanding.
 *
 * Payments are read oldest-debt-first (see arrearsSettled), so this is what a
 * customer has to pay before they can be scheduled — and, since 2026-09-01, it
 * is also exactly what PayPal charges them first.
 *
 * ⚠ Addie, 2026-09-01, on why they pay it as its own step rather than typing an
 * amount: "I don't want them to type there amount because then we can't trust
 * if someone paid in full. Can we do a one year payment than next years payment
 * will show up after they paid that year?" So the customer is only ever shown
 * ONE figure to pay, and it is one we chose.
 *
 * ⚠ functions/index.js carries its own copy (arrearsOutstandingServer) because
 * paypalCreateOrder needs it to decide what to charge. money-parity.test.js
 * runs the two side by side — this decides what a card is actually charged, so
 * the office screen and the payment button must never disagree. */
export function arrearsOutstanding(inv) {
  const owed = centsOf(arrearsOnInvoice(inv));
  if (owed <= 0) return 0;
  const paid = centsOf((inv && inv.deposit) || 0) + centsOf((inv && inv.credits) || 0);
  return Math.max(0, owed - paid) / 100;
}

/* ⭐ THE INVOICE CALENDAR — ONE ANSWER FOR EVERY DATE ON A BILL (2026-09-11).
 * Addie: "everyone still receives there invoice after they get installed but now
 * they have until february to get them paid. We will give them one text reminder
 * at the end of February than if they don't respond by end of March than they
 * will get a fee email at beginning of April", and then, on the text: "Feb 1 is
 * when we will send out Text messages and need to be reminded on Feb 1st to send
 * those out to everyone that hasn't paid as a pop up on admin portal on feb 1st."
 *
 * ⭐ THIS REPLACES A ROLLING 30/60-DAY CLOCK WITH A FIXED CALENDAR, and that is
 * the whole of the change. Payment terms used to run 30 days from the invoice
 * DATE, so every house had its own private due date and its own private chase
 * days — a house done on 3 October was chased in November while its neighbour
 * done on 20 December was chased in January. Four dates now belong to the SEASON
 * rather than to the house, so the entire book moves together and the office has
 * two days in the year to think about rather than nine hundred.
 *
 *   due       last day of February   what the customer is told on paper
 *   text      1 February             the office texts everyone still unpaid
 *   fee       1 April                the late fee email sends by itself
 *
 * ⚠ THE TEXT COMES BEFORE THE DUE DATE, ON PURPOSE, AND IT IS HERS. Asked
 * directly whether the paper should say Feb 1 to match the text, she chose "Feb
 * 28 on paper, text Feb 1" — so the text is a reminder that the month to pay has
 * started, not a chase for a bill that is already late. Do not "fix" the gap by
 * moving one onto the other: they are answering different questions and she was
 * shown both readings.
 *
 * ⚠ WHICH FEBRUARY IS DECIDED BY THE SEASON, NOT BY THE CALENDAR YEAR. A bill
 * issued in October 2026 and a bill issued in January 2027 are the same season
 * and are due the same day — 28 February 2027. Reading the issue year alone
 * would give the January house until February 2028, fourteen months, because its
 * invoice happens to carry a different year on it. July is the split: the season
 * starts hanging in the autumn, so anything from July onwards belongs to the
 * season now beginning and anything before it to the season just gone.
 *
 * ⚠ AND IT CAN NEVER PRINT A DATE THAT HAS ALREADY GONE BY. A bill issued after
 * its own season's February — a house finished absurdly late, or a record billed
 * long after the fact — rolls forward to the next one rather than handing the
 * customer a due date in the past, which is the one output here that is not a
 * business oddity but a straightforward lie. It buys them an unusually long time
 * to pay; that is visible on the invoice and is the safe direction.
 *
 * ⚠ LAST DAY OF FEBRUARY, NOT "THE 28th". `new Date(y, 2, 0)` is day zero of
 * March, which is the last day of February and is 29 in a leap year without
 * anybody having to remember that 2028 is one. Writing 28 out would quietly
 * shorten one season in four by a day.
 *
 * ⚠ functions/index.js carries a twin of every one of these, because the nightly
 * run stamps the {{due_date}} on the email the customer actually receives and
 * the April send has to decide who is late without a browser. money-parity.test.js
 * runs both copies side by side over a sweep of issue dates — this decides what
 * a customer is told and what they are charged, so the office screen, the paper
 * and the server must never disagree about one bill. */

/* The season a bill belongs to, from the day it was issued. */
export function invoiceSeasonYear(issued) {
  if (!issued) return null;
  const y = issued.getFullYear();
  return issued.getMonth() >= 6 ? y : y - 1;
}

/* The last day of February following the given season — the date printed on the
 * invoice as "Due", and the day after which a bill is Overdue. */
export function invoiceDueDate(issued) {
  if (!issued) return null;
  const season = invoiceSeasonYear(issued);
  if (season === null) return null;
  let due = endOfFebruary(season + 1);
  /* Never a date already gone by — see the note above. */
  if (due.getTime() < issued.getTime()) due = endOfFebruary(season + 2);
  return due;
}

/* 1 February of the same season — the morning the office is reminded to text
 * everybody who has not paid. */
export function invoiceTextChaseDate(issued) {
  const due = invoiceDueDate(issued);
  return due ? new Date(due.getFullYear(), 1, 1, 0, 0, 0, 0) : null;
}

/* 1 April of the same season — the morning the late-fee email sends itself to
 * anybody who has still not paid by the end of March. */
export function invoiceFeeChaseDate(issued) {
  const due = invoiceDueDate(issued);
  return due ? new Date(due.getFullYear(), 3, 1, 0, 0, 0, 0) : null;
}

function endOfFebruary(year) {
  /* Day 0 of March is the last day of February — 29 in a leap year, free. */
  return new Date(year, 2, 0, 23, 59, 59, 999);
}

/* ⭐ THE LATE FEE ITSELF (PROC-32, decided 2026-08-29, built 2026-09-11).
 * $25 if they have paid something, $40 if they have paid nothing. Addie settled
 * the two numbers before either chase existed — they sat in admin.html as a
 * "preview only, not built" card for a fortnight — and she has not moved them
 * since, so this reads them rather than asking her again.
 *
 * ⚠ PART PAID IS NOT UNPAID, and the difference is fifteen dollars. Somebody who
 * has sent something is trying; the smaller fee is the rule saying so. A copy
 * that tested the BALANCE instead of the payment would charge $40 to a customer
 * who had paid nearly all of it, which is the opposite of what the split is for.
 *
 * ⚠ CREDITS ARE NOT A PAYMENT HERE. A credit is the office deciding money is not
 * owed, not the customer sending any — reading one as "they paid something"
 * would let an office discount buy somebody the cheaper fee. `deposit` alone is
 * money that actually came in. */
export const LATE_FEE_KIND = 'late';
export const LATE_FEE_PAID_SOMETHING = 25;
export const LATE_FEE_PAID_NOTHING = 40;
export function lateFeeAmount(inv) {
  const paid = centsOf((inv && inv.deposit) || 0);
  return paid > 0 ? LATE_FEE_PAID_SOMETHING : LATE_FEE_PAID_NOTHING;
}
