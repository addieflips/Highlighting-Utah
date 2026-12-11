/*
 * Firebase stub — Highlighting Utah browser tests
 *
 * THE RULE THIS FILE ENFORCES (CLAUDE.md §9.4):
 *   Tests never touch real Firebase. Not ever, not "just to read".
 *   There are ~967 real customers and real money in that project.
 *
 * How it works, and why it needs no change to index.html:
 * index.html imports Firebase as ES modules straight from the CDN —
 *     https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js       (etc.)
 * Playwright intercepts those three URLs and serves fake modules instead. The
 * page's own code is untouched and runs exactly as it does in production; only
 * the thing underneath it is fake.
 *
 * The whole member portal talks to the backend through ONE helper,
 * callPortalFn() → httpsCallable(), across four callables:
 *     portalLookup · portalInvoice · portalRsvp · portalSave
 * So faking those four plus a couple of settings reads covers the portal
 * completely. That is why this file is short.
 *
 * SECOND JOB — the guard. Any request that escapes to a real Firebase,
 * Google API or PayPal endpoint is ABORTED and recorded. assertNoRealCalls()
 * then fails the test loudly. A test that silently reaches production is worse
 * than no test, so this must never be softened into a warning.
 */

const { CUSTOMERS, INVOICES, SETTINGS, QUOTES, FROZEN_NOW,
        customerByToken, customerByContact } = require('./fixtures');

/* Hosts a test must never reach. Matched as substrings against the URL. */
const FORBIDDEN_HOSTS = [
  'firestore.googleapis.com',
  'firebase.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'cloudfunctions.net',
  'run.app',                    // Firebase Functions v2 runs on Cloud Run
  'firebaseio.com',
  'paypal.com',
  'api.emailjs.com'
];

/* ---- the fake ES modules served in place of the CDN files ---------------- */

const FAKE_APP_MODULE = `
  export function initializeApp(config) { return { name: 'stub', options: config }; }
  export function getApp() { return { name: 'stub' }; }
`;

/* Only the named exports index.html actually imports. If the page starts
 * importing something else the import fails LOUDLY with a clear browser error
 * rather than silently yielding undefined — which is what we want. */
const FAKE_FIRESTORE_MODULE = `
  const settings = window.__HU_FIXTURES__.settings;

  export function getFirestore() { return { __stub: true }; }
  export function collection(db, name) { return { __col: name }; }
  export function doc(dbOrCol, a, b) {
    const col = dbOrCol && dbOrCol.__col ? dbOrCol.__col : a;
    const id  = dbOrCol && dbOrCol.__col ? a : b;
    return { __col: col, __id: id };
  }
  export function getDoc(ref) {
    const bucket = settings[ref.__id] || null;
    return Promise.resolve({
      exists: () => bucket !== null,
      data: () => bucket || {},
      id: ref.__id
    });
  }
  export function getDocs() {
    return Promise.resolve({ empty: true, docs: [], forEach: () => {} });
  }
  export function onSnapshot(ref, cb) {
    const bucket = (ref && settings[ref.__id]) || null;
    /* Real onSnapshot NEVER fires its callback synchronously, even for a
     * cached/local read — it always resolves after the current script has
     * finished running. Firing synchronously here made this fake report
     * hoisted-but-not-yet-assigned page variables (e.g. "var currentTipAmount
     * = 0;" declared further down the file) as undefined at snapshot time,
     * when the real SDK would already see the page's top-level script done
     * and the variable initialized. That crashed updateTipBreakdown() before
     * it reached setupPaypalButtonsIfNeeded() — a fake-only bug, not a real
     * one, and it was masking the actual t11 PayPal behaviour. */
    Promise.resolve().then(() => {
      try {
        cb({ exists: () => bucket !== null, data: () => bucket || {},
             empty: true, docs: [], forEach: () => {} });
      } catch (e) {
        /* The page's own snapshot handler threw. Swallowing this silently hid a
         * real cause once already — record it so a test can report it. */
        (window.__HU_SNAPSHOT_ERRORS__ = window.__HU_SNAPSHOT_ERRORS__ || []).push(String(e));
        console.error('snapshot handler threw:', e);
      }
    });
    return () => {};
  }

  // Writes are accepted and recorded, never sent anywhere.
  window.__HU_WRITES__ = [];
  export function addDoc(ref, data)   { window.__HU_WRITES__.push({ op:'add',    ref, data }); return Promise.resolve({ id:'stub-new' }); }
  export function setDoc(ref, data)   { window.__HU_WRITES__.push({ op:'set',    ref, data }); return Promise.resolve(); }
  export function updateDoc(ref,data) { window.__HU_WRITES__.push({ op:'update', ref, data }); return Promise.resolve(); }
  export function deleteDoc(ref)      { window.__HU_WRITES__.push({ op:'delete', ref });       return Promise.resolve(); }

  export function query(...a) { return a[0]; }
  export function orderBy()   { return {}; }
  export function where()     { return {}; }
  export function limit()     { return {}; }
  export function serverTimestamp() { return new Date(window.__HU_FIXTURES__.frozenNow); }
`;

/* ⭐ THE DECLINE REASONS, READ OUT OF THE REAL SERVER ([[RS-60]]) rather than typed
 * here. The fake refuses an off-list reason exactly as the server does, and a hand-typed
 * copy would be a FOURTH list — so a spec could drive a reason the real server throws on
 * and go green. Reading the shipped constant means this fake cannot drift from it.
 * ⚠ IT THROWS RATHER THAN FALLING BACK TO A DEFAULT. An empty list would make the fake
 * refuse every reason, and every spec below would fail with a message about the picker
 * rather than about a renamed constant — the failure this repo keeps re-learning. */
const RSVP_DECLINE_REASONS = (function () {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'functions', 'index.js'), 'utf8');
  const m = /const RSVP_DECLINE_REASONS = \[([\s\S]*?)\];/.exec(src);
  const out = m ? (m[1].match(/'([^']+)'/g) || []).map(x => x.slice(1, -1)) : [];
  if (!out.length) throw new Error('firebase-stub: could not read RSVP_DECLINE_REASONS out of functions/index.js');
  return out;
})();

/* The four portal callables. This mirrors the real return shapes read out of
 * functions/index.js — portalLookup returns {found, id, token, deactivated,
 * invoiceKey, record}, where record is sanitizeRecord() output. */
const FAKE_FUNCTIONS_MODULE = `
  const F = window.__HU_FIXTURES__;
  const STUB_DECLINE_REASONS = ${JSON.stringify(RSVP_DECLINE_REASONS)};

  window.__HU_CALLS__ = [];

  function lookup(payload) {
    let cust = null;
    if (payload.token)      cust = F.byToken(payload.token);
    else if (payload.phone) cust = F.byContact(payload.phone, payload.lastName);
    else if (payload.email) cust = F.byContact(payload.email, payload.lastName);
    if (!cust) return { found: false };
    return {
      found: true,
      id: cust.id,
      token: cust.token,
      deactivated: cust.deactivated,
      invoiceKey: cust.invoiceKey,
      record: cust.record
    };
  }

  /* Mirrors the real portalInvoice (functions/index.js): fetch the invoice
   * doc by payload.key, then authorize via a matching token OR a whole-word
   * last-name match against the invoice's own name field — and hand back
   * only { found, record } with record trimmed to INVOICE_READ_FIELDS. This
   * used to return the raw fixture object with no "record" wrapper at all,
   * so #infoName/#infoPhone/#infoEmail always rendered blank (checklist
   * test 9), which in turn made test 14's Save button refuse to submit
   * ("Name, phone, and address are required"). */
  function invoice(payload) {
    const key = payload.key || '';
    const inv = key ? F.invoices[key] : null;
    if (!inv) return { found: false };

    let authorized = false;
    if (payload.token) {
      const cust = F.byToken(payload.token);
      if (cust && cust.invoiceKey === key) authorized = true;
    }
    if (!authorized && payload.lastName) {
      const typed = String(payload.lastName).toLowerCase().trim();
      const stored = String(inv.name || '').toLowerCase().trim();
      if (stored && (stored === typed || stored.split(/[\\s\\-']+/).filter(Boolean).indexOf(typed) !== -1)) {
        authorized = true;
      }
    }
    if (!authorized) return { found: false };

    /* ⚠ Must stay identical to INVOICE_READ_FIELDS in functions/index.js. A
       field missing here is silently stripped, and the page then renders as if
       production never sent it — which is exactly how checklist test 9 looked
       like a page bug for so long. lastPaymentAt / lastPaymentMethod were
       added to the real list on 2026-08-14 so the portal can answer "did you
       get my payment?"; without them here that answer disappears in tests. */
    const READ_FIELDS = ['name', 'phone', 'email', 'install', 'removal',
      'deposit', 'credits', 'creditNotes', 'changeFees', 'changeFeeNotes',
      'lastPaymentAt', 'lastPaymentMethod'];
    const record = {};
    READ_FIELDS.forEach(f => { if (inv[f] !== undefined) record[f] = inv[f]; });
    /* ⚠ DERIVED ON THE SERVER, exactly as the real portalInvoice derives it —
       index.html deliberately does NOT work the carried balance out for itself
       (that would be a third copy of a money rule money-parity holds to two,
       and it would be the copy the customer reads). Without these two fields
       the portal's arrears notice can never appear in a test, and the split
       payment looks unbuilt when it is merely unsent. */
    const total = (Number(inv.install) || 0) + (Number(inv.removal) || 0) + (Number(inv.changeFees) || 0);
    const balanceDue = Math.max(0, total - (Number(inv.credits) || 0) - (Number(inv.deposit) || 0));
    const a = stubArrears(inv);
    /* Capped here and NOT inside stubArrears: portalInvoice returns the raw figure
       and index.html caps it against the balance, so a stub that capped for every
       caller would hide a page that had stopped doing so. */
    record.arrearsOutstanding = Math.min(a.outstanding, balanceDue);
    record.arrearsSeason = a.season;
    /* ⚠ DERIVED, EXACTLY AS THE REAL portalInvoice DERIVES IT — a boolean of the
       invoice's own invoicedAt, which is the stamp the nightly run writes in the
       same pass that sends the bill and Start New Season clears. index.html shows
       "there is nothing to pay yet" only on an explicit false, so a stub that
       omitted this would leave that notice untestable AND make the page behave as
       though we could not tell — the silent half, which is exactly the shape that
       let the arrears notice go unseen for a fortnight.
       ⚠ NO BACKTICKS IN HERE. This whole block is a template literal serving the fake
       ES module, so one backtick in a comment ends the string and every spec in the
       repo dies with "Missing semicolon" pointing at a comment. */
    /* ⚠ A DEPLOY WHERE THE SERVER DOES NOT SEND IT AT ALL is a real state rather
       than a contrivance: the HTML and the Cloud Functions go out on one push but
       land seconds apart, and a page a customer left open is older still. Setting
       __noBillIssued on a fixture reproduces it, and it is the only way to drive
       index.html's "=== false" guard — which is what stops somebody holding a real
       invoice being told they need not pay it. */
    if (!inv.__noBillIssued) record.billIssued = !!inv.invoicedAt;
    /* The houses on a shared account, with what each owes on its own ([[MON-87]]). The
       real portalInvoice works houseDue out with houseBalancesServer, which money-parity
       sweeps; here a fixture supplies the figures under __houses, because this file is
       about what the PAGE does with them. No __houses means none sent, as for every
       single-house customer. */
    /* A house on somebody else's account ([[MON-91]]): the real server answers from the
       payer's bill, cut to this house, and names the bill a payment goes on. A fixture
       supplies that under __attachedTo — the figures on it are already this house's. */
    if (inv.__attachedTo) {
      return { found: true, record, houses: [], separateInvoices: false, attachedTo: inv.__attachedTo };
    }
    if (Array.isArray(inv.__houses) && inv.__houses.length > 1) {
      return { found: true, record, houses: inv.__houses.slice(), separateInvoices: !!inv.__separateInvoices };
    }
    return { found: true, record };
  }

  /* paypalCreateOrder, faked only far enough to hand back an order id. What it was
     ASKED for is the thing a spec reads (stub.calls()); the real amount is decided on
     the server and is never something a browser test can see or should. */
  function paypalCreateOrder(payload) {
    return { orderID: 'TEST-ORDER', houseId: (payload && payload.houseId) || null };
  }

  /* Mirrors the real publicQuoteLookup (functions/index.js): the 'quotes'
   * collection, filtered by phone or email, with NO last-name check — that
   * matching happens client-side in tryShowQuoteReview(). This callable had
   * no fake at all until checklist test 17 needed one; before this, calling
   * it rejected with "no fake for callable" and tryShowQuoteReview()'s own
   * .catch() silently swallowed that into the empty/not-found state, which
   * is why the quote review card could never appear in a test. */
  function publicQuoteLookup(payload) {
    const phone = String(payload.phone || '').replace(/\\D/g, '');
    const email = String(payload.email || '').toLowerCase().trim();
    const quotes = [];
    Object.keys(F.quotes || {}).forEach(function (k) {
      const q = F.quotes[k];
      const d = q.data;
      if (phone) {
        if (String(d.phone || '').replace(/\\D/g, '') !== phone) return;
      } else if (email) {
        if (String(d.email || '').toLowerCase().trim() !== email) return;
      } else {
        return;
      }
      quotes.push({ id: q.id, data: Object.assign({}, d) });
    });
    return { quotes: quotes };
  }

  /* ⭐ ONE ARREARS DERIVATION FOR THE WHOLE STUB, mirroring arrearsOutstandingServer
     in functions/index.js: what the carried line adds up to, less what has been paid
     and credited against it, floored at nought. Two copies in here would drift from
     each other and, worse, could agree with a broken page. */
  function stubArrears(inv) {
    const notes = Array.isArray(inv && inv.changeFeeNotes) ? inv.changeFeeNotes : [];
    const owed = notes.reduce(function (sum, n) {
      return sum + ((n && n.kind === 'arrears') ? (Number(n.amount) || 0) : 0);
    }, 0);
    const paid = (Number((inv && inv.deposit) || 0)) + (Number((inv && inv.credits) || 0));
    const withYear = notes.find(function (n) { return n && n.kind === 'arrears'; });
    return {
      outstanding: owed <= 0 ? 0 : Math.max(0, owed - paid),
      season: (withYear && (withYear.year || (/(\d{4})/.exec(withYear.reason || '') || [])[1])) || ''
    };
  }

  const HANDLERS = {
    portalLookup:      lookup,
    portalInvoice:     invoice,
    paypalCreateOrder: paypalCreateOrder,
    /* ⚠ THROWS FOR AN UNKNOWN TOKEN, BECAUSE THE REAL ONE THROWS. portalRsvp
       does throw new HttpsError of not-found, which REJECTS the callable on the
       client -- it does NOT resolve with ok:false. This used to return ok:true
       for ANY token at all, so every spec exercised a path no real customer
       with a stale link ever reaches, and the failure wording went unchecked.
       Same fix, and the same reasoning, as quoteRespond below.
       ⚠ AND IT READS response, NOT answer. index.html sends {token, response};
       the old stub echoed p.answer, which is always undefined, so nothing here
       could ever have caught a wrong answer being sent.
       ⚠ NO BACKTICKS ANYWHERE IN THIS FILE. Its source is injected into the
       page as a template literal, so one backtick in a comment ends the literal
       and the whole stub fails to parse -- which reads as "no tests found",
       not as a syntax error in a comment. */
    portalRsvp: function (payload) {
      /* let, NOT const -- and no backticks, see the rule directly above: the
         fail-once sentinel below swaps itself for a real customer's token once it
         has thrown its one failure. */
      let token = String((payload && payload.token) || '').trim();
      const response = String((payload && payload.response) || '').trim();
      if (['yes', 'no', 'backnextyear'].indexOf(response) === -1) {
        throw new Error('Unknown RSVP response: ' + response);
      }
      /* The same documented sentinel quoteRespond carries, so a spec can prove
         a genuine outage still reads as one rather than as a stale link. */
      if (token === 'forceinternal') {
        const e = new Error('boom'); e.code = 'functions/internal'; throw e;
      }
      /* ⭐ FAILS ONCE, THEN WORKS — the shape the Errors folder actually showed
         (2026-09-11). portalRsvp writes the answer FIRST and only then does its slow
         work, so a timeout or an internal error means the RESPONSE was lost and the write
         landed. The browser retries for exactly that reason, and a stub that failed
         every time could not tell a working retry from a broken one. */
      if (token === 'failoncethenok') {
        F.__rsvpAttempts = (F.__rsvpAttempts || 0) + 1;
        if (F.__rsvpAttempts === 1) {
          const e = new Error('deadline exceeded'); e.code = 'functions/deadline-exceeded'; throw e;
        }
        token = (F.customers.standard || {}).token;
      }
      let hit = null;
      Object.keys(F.customers || {}).forEach(function (k) {
        if (F.customers[k].token === token) hit = F.customers[k];
      });
      if (!hit) { const e = new Error('Account not found.'); e.code = 'functions/not-found'; throw e; }
      /* ⭐ THE OPTIONAL REASON IS A SECOND CALL ([[RS-60]]), and this fake has to be shaped
         the same way or a spec proves nothing about the half that matters. The real branch
         returns EARLY: it writes the reason and touches rsvpStatus not at all, because a
         retry arriving after somebody changed their mind must not put the old answer back.
         ⚠ SO IT SITS BEFORE THE ANSWER WRITE BELOW, not after it. Written the other way
         round the fake would re-answer the RSVP on every reason, and a spec asserting the
         follow-up leaves the answer alone would be green over a fake that does not. */
      if (payload && Object.prototype.hasOwnProperty.call(payload, 'declineReason')) {
        const reason = String(payload.declineReason || '').trim();
        /* ⚠ REFUSES OFF-LIST, exactly as the server does — a TRIPWIRE FOR A FUTURE SPEC,
           and said plainly rather than claimed as tested. Nothing today can reach it: the
           picker only ever offers what it draws from the shared list, so no spec drives an
           invalid reason and a red-check correctly reported deleting this guard as
           changing nothing. It is here so that the first spec that hand-writes a reason
           fails here rather than going green against a server that would have thrown. */
        if (STUB_DECLINE_REASONS.indexOf(reason) === -1) {
          const e = new Error('Unknown reason.'); e.code = 'functions/invalid-argument'; throw e;
        }
        const note = String((payload.declineNote == null ? '' : payload.declineNote)).trim();
        if (hit.record) {
          hit.record.rsvpDeclineReason = reason;
          hit.record.rsvpDeclineReasonAt = new Date(F.frozenNow).toISOString();
          /* ⚠ ONLY WHEN THERE IS ONE — a blank stored where an answer goes reads as an
             answer, which is the rule the server follows. */
          if (note) hit.record.rsvpDeclineNote = note;
        }
        return { ok: true, reasonSaved: true };
      }
      /* ⚠ AND SO DOES WHAT THEY STILL OWE FROM LAST SEASON, on a yes. The real
         portalRsvp reads the invoice and returns these two so the confirmation can
         stop promising an install to somebody RS-24 holds out of the season. Without
         them here the notice can never appear in a browser test, and a spec asserting
         it would be green over a server that never sent it -- which is the exact way
         this stub has already been caught lying three times.
         ⚠ DERIVED FROM THE FIXTURE INVOICE, never hardcoded, and by the SAME key rule
         the server uses: the bill the house is ON (billToPhone) before the house's own
         key. A stub that returns a constant proves only that the page can render a
         number somebody typed into the stub. */
      /* ⭐ AND IT WRITES THE RECORD, WHICH IT NEVER USED TO (2026-09-02). The real
         portalRsvp's WHOLE JOB is the write; this fake only ever returned. So every
         spec could prove the page SENT "no" and not one could prove the customer ends
         up as a no -- and "it says pending for RSVP, however the last button I pushed
         was no" is precisely a fault in the half nothing looked at.
         ⚠ THE SAME FIELDS THE SERVER WRITES, in the same combinations: a no and a back
         next year are not symmetric (only a no queues the recycle, only a back next
         year raises maybeNextYear), and a fake that blurred them would hide the one
         difference between the two answers. */
      const nowIso = new Date(F.frozenNow).toISOString();
      if (hit.record) {
        hit.record.rsvpStatus = response;
        hit.record.rsvpRespondedAt = nowIso;
        hit.record.askSameAsLastYear = false;
        if (response === 'backnextyear') {
          hit.record.maybeNextYear = true;
          hit.record.maybeNextYearAt = nowIso;
        } else {
          hit.record.maybeNextYear = false;
          hit.record.maybeNextYearAt = null;
        }
        /* ⛔ NEITHER ANSWER TOUCHES THEIR LIGHTS, AND THIS FAKE USED TO ([[RS-51]], and
           confirmed by Addie on 2026-09-11: "they will only be a real no if they cancelled
           member portal"). A line reading   if (response === 'no') hit.record.needsLightRecycle
           = true;   sat here long after the real portalRsvp stopped doing it — so this fake
           was writing a field the server does not write, on the one answer ~960 customers
           will give, and a spec asserting it passed against a rule the app no longer has.
           ⚠ THE REAL DOOR IS portalSave's own cancel section — Cancel My Lights, in the
           member portal — and nothing else. That is the step which takes the bundle apart
           and hands the customer number back to the pool, and Dax's whole argument for
           moving it there was that one tap in an email must not set off a destructive,
           physical act with no confirmation in front of it.
           ⚠ WHAT THE OLD COMMENT WAS RIGHT ABOUT IS KEPT: a back next year must never
           CLEAR a recycle that was already owed (Hole G). Neither answer writing the field
           at all satisfies that too — an owed recycle survives both, which is what the
           server does and what season-state.test.js holds. */
      }
      let arrearsOutstanding = 0;
      let arrearsSeason = '';
      if (response === 'yes') {
        const billKey = String((hit.record && hit.record.billToPhone) || '').replace(/\D/g, '') ||
                        hit.invoiceKey;
        const inv = billKey ? (F.invoices || {})[billKey] : null;
        if (inv) {
          const a = stubArrears(inv);
          arrearsOutstanding = a.outstanding;
          arrearsSeason = a.season;
        }
      }
      /* The gate code rides back on the answer, exactly as the real one does,
         so the step that follows can CONFIRM a code we hold rather than ask a
         customer who already told us. */
      /* ⭐ AND THE REFERRAL TOKEN, FOR BACK NEXT YEAR ONLY ([[REF-43]], 2026-09-21) —
         the same condition the real one applies, for the same reason. That card is the
         one answer that never loads the portal, so it is the only screen that has to be
         handed a link; a yes and a no are given the portal, which mints and draws its
         own. ⚠ MIRRORING THE CONDITION MATTERS AS MUCH AS THE FIELD: a fake that
         returned one for every answer would let a spec prove the offer appears on a
         screen the real server leaves blank — which is the stale-stub trap this file's
         own header records, where a spec went green for eight days against the reverse
         of what the app did. */
      const referralToken = response === 'backnextyear'
        ? String((hit.record && hit.record.referralToken) || '')
        : '';
      return { ok: true, rsvpStatus: response,
               arrearsOutstanding: arrearsOutstanding,
               arrearsSeason: arrearsSeason,
               referralToken: referralToken,
               /* ⚠ AND WHETHER A REASON IS ALREADY ON FILE ([[RS-60]]), exactly as the
                  server returns it — the portal on this route has no other way to know,
                  and a fake that left it out would let a spec prove the picker is not
                  re-offered while the real page re-offers it. */
               declineReason: String((hit.record && hit.record.rsvpDeclineReason) || ''),
               gateCode: String((hit.record && hit.record.gateCode) || '') };
    },

    /* Mirrors portalSetGateCode: token is the credential, one field is written,
       an unknown token THROWS not-found like every other portal callable. The
       write is recorded on the fixture so a spec can assert what was saved
       rather than only that the call happened. */
    portalSetGateCode: function (payload) {
      const token = String((payload && payload.token) || '').trim();
      const gateCode = String((payload && payload.gateCode) || '').trim().slice(0, 60);
      if (token === 'forcegatefail') {
        const e = new Error('boom'); e.code = 'functions/internal'; throw e;
      }
      let hit = null;
      Object.keys(F.customers || {}).forEach(function (k) {
        if (F.customers[k].token === token) hit = F.customers[k];
      });
      if (!hit) { const e = new Error('Account not found.'); e.code = 'functions/not-found'; throw e; }
      if (hit.record) hit.record.gateCode = gateCode;
      return { ok: true, gateCode: gateCode };
    },
    /* Mirrors portalVenmoOpened (2026-09-29): the token is the credential and ONE field
       is written. An unknown token THROWS not-found like every other portal callable.

       ⛔ AND IT MUST STAY AS POOR AS THE REAL ONE. The whole claim about this callable is
       that opening Venmo touches no money — no deposit, no status, no amount — so a stub
       that helpfully marked the invoice, or recorded what we asked for, would let a spec
       prove the opposite of the rule while passing. §9.14 has this both ways round: a fake
       poorer than production fails loudly and looks like a product bug, a fake RICHER or
       staler than production goes green while proving the wrong thing. This one is the
       second kind of risk, so it writes exactly what the server writes and no more.

       ⚠ NO BACKTICK AND NO DOLLAR-BRACE ANYWHERE IN HERE — see the note below; this whole
       block sits inside the FAKE_FUNCTIONS_MODULE template literal. */
    portalVenmoOpened: function (payload) {
      const token = String((payload && payload.token) || '').trim();
      if (token === 'forcevenmofail') {
        const e = new Error('boom'); e.code = 'functions/internal'; throw e;
      }
      let hit = null;
      Object.keys(F.customers || {}).forEach(function (k) {
        if (F.customers[k].token === token) hit = F.customers[k];
      });
      if (!hit) { const e = new Error('Account not found.'); e.code = 'functions/not-found'; throw e; }
      if (hit.record) hit.record.venmoOpenedAt = new Date().toISOString();
      return { ok: true };
    },
    /* Mirrors portalChangeAddress (2026-09-10, QT-35): the token is the credential,
       both the street and the town are required, and an unknown token THROWS
       not-found like every other portal callable.

       ⚠ NOTE THIS WHOLE BLOCK LIVES INSIDE THE FAKE_FUNCTIONS_MODULE TEMPLATE
       LITERAL, so no backtick and no dollar-brace may appear anywhere in it — the
       first backtick closes the template and everything after it becomes code. The
       first draft of this comment quoted a field name in backticks and turned the
       rest of the stub into a syntax error.

       ⚠ IT WRITES THE PENDING FIELDS AND LEAVES the live address ALONE, exactly as
       one does — and that is the half a spec has to be able to see. A stub that
       helpfully applied the new address would make the page look right while proving
       the opposite of the rule: the record keeps the old house until the office
       applies it, which is why the portal shows a banner rather than the new address. */
    portalChangeAddress: function (payload) {
      const token = String((payload && payload.token) || '').trim();
      const street = String((payload && payload.street) || '').trim().slice(0, 200);
      const city = String((payload && payload.city) || '').trim().slice(0, 60);
      const zip = String((payload && payload.zip) || '').trim().slice(0, 20);
      const moveDate = String((payload && payload.moveDate) || '').trim().slice(0, 40);
      if (token === 'forcemovefail') {
        const e = new Error('boom'); e.code = 'functions/internal'; throw e;
      }
      if (!street || !city) {
        const e = new Error('Street and town are both needed.');
        e.code = 'functions/invalid-argument'; throw e;
      }
      let hit = null;
      Object.keys(F.customers || {}).forEach(function (k) {
        if (F.customers[k].token === token) hit = F.customers[k];
      });
      if (!hit) { const e = new Error('Account not found.'); e.code = 'functions/not-found'; throw e; }
      const pendingAddress = street + ', ' + city + (zip ? ' ' + zip : '');
      if (hit.record) {
        hit.record.pendingAddress = pendingAddress;
        hit.record.pendingCity = city;
        hit.record.pendingZip = zip;
        hit.record.pendingMoveDate = moveDate;
        hit.record.seasonStatus = 'address_changed';
      }
      return { ok: true, pendingAddress: pendingAddress };
    },
    portalSave:        () => ({ ok: true, saved: true }),
    publicQuoteLookup: publicQuoteLookup,

    /* The emailed quote buttons and the quote link both answer through this
       one. Mirrors the real quoteRespond (functions/index.js): it looks the
       quote up BY TOKEN — nothing else — and refuses an unknown action, so a
       spec that sends a bad token or a bad action gets the real failure rather
       than a cheerful ok. */
    quoteRespond: function (payload) {
      const token = String((payload && payload.quoteToken) || '').trim();
      const action = String((payload && payload.action) || '').toLowerCase();
      if (['approve', 'decline', 'maybe_next_year'].indexOf(action) === -1) {
        throw new Error('Unknown quote action.');
      }
      let hit = null;
      Object.keys(F.quotes || {}).forEach(function (k) {
        if (F.quotes[k].data.quoteToken === token) hit = F.quotes[k];
      });
      /* ⚠ THROWS, BECAUSE THE REAL ONE THROWS. quoteRespond does
         throw new HttpsError of not-found, which REJECTS the callable on the
         client — it does NOT resolve with ok:false. This stub returned
         ok:false, so index.html's if(!res||!res.ok) branch looked covered while being unreachable in production, and every
         dead quote link showed the customer "Something went wrong" instead.
         A stub that fails more gently than production hides exactly the
         handling that only ever runs in production. */
      /* A documented sentinel so a spec can exercise the OTHER failure — a
         function that actually crashed. Without it there is no way to prove
         the not-found wording is not simply shown for everything, which is the
         opposite error and hides a real outage. */
      if (token === 'qt_forceinternal') {
        const e = new Error('boom'); e.code = 'functions/internal'; throw e;
      }
      if (!hit) { const e = new Error('Quote not found.'); e.code = 'functions/not-found'; throw e; }
      /* ⚠ AND WHAT THAT MEMBER STILL OWES FROM LAST SEASON, on an approve. Approving
         IS a yes for an existing member -- the real quoteRespond writes seasonYesUpdates
         -- so RS-24 holds them out of the season on the money, and all three of this
         page's approval endings used to promise an install anyway. Without this here
         no browser test could see the fix, whether or not the server sends it.
         ⚠ RESOLVED ONLY THROUGH THE EXPLICIT LINK, exactly as the real one is. It must
         NOT fall back to matching a phone: 17 numbers in the real book are shared and 14
         are two genuinely different households, so a phone join would hand one house's
         debt to another family. That join is red-checked against in Suite 69. */
      let qArrears = { outstanding: 0, season: '' };
      if (action === 'approve' && hit.data.existingCustomerId) {
        let cust = null;
        Object.keys(F.customers || {}).forEach(function (k) {
          if (F.customers[k].id === hit.data.existingCustomerId) cust = F.customers[k];
        });
        if (cust) {
          const billKey = String((cust.record && cust.record.billToPhone) || '').replace(/\D/g, '') ||
                          cust.invoiceKey;
          const inv = billKey ? (F.invoices || {})[billKey] : null;
          if (inv) qArrears = stubArrears(inv);
        }
      }
      /* ⚠ alreadyMember IS PART OF THE REAL ANSWER and was missing here, so every
         spec took the new-lead branch and the member path — the one that shows
         "anything changing this year?" instead of the install form — was never driven
         at all. Same shape of divergence as the ok:false one this file already
         carries: a stub answering more simply than production leaves a whole branch
         untested while everything reports green. Production decides this from an
         EXPLICIT link, never a phone match. */
      const isMember = !!(hit.data.existingCustomerId || hit.data.convertedToCustomerAt);
      return { ok: true, quoteId: hit.id, name: hit.data.name,
               arrearsOutstanding: qArrears.outstanding,
               arrearsSeason: qArrears.season,
               alreadyMember: isMember,
               memberContact: isMember ? (hit.data.email || hit.data.phone || '') : '',
               memberDetails: isMember ? { lightColors: hit.data.lightColors || [] } : null,
               formCompleted: !!hit.data.formCompleted };
    },

    /* index.html calls this on load to fetch the three public-safe EmailJS
     * identifiers. It is fire-and-forget with a .catch() that swallows
     * failure, so a missing fake does not break the page — but it DOES send a
     * request to the real backend, which the guard then reports. Faked as
     * not-configured: notification emails simply do not send in a test. */
    /* The QT-21 write: a member saying nothing is changing. Faked so a spec can assert
       the call actually went — an unfaked callable rejects, which would look like the
       button failing rather than the stub being short. */
    quoteMemberKeptDetails: function (payload) {
      const token = String((payload && payload.quoteToken) || '').trim();
      let hit = null;
      Object.keys(F.quotes || {}).forEach(function (k) {
        if (F.quotes[k].data.quoteToken === token) hit = F.quotes[k];
      });
      if (!hit) { const e = new Error('Quote not found.'); e.code = 'functions/not-found'; throw e; }
      return { ok: true };
    },

    /* The install-details form's own write ([[OPT-22]] gave it a wire colour again, and
       test/quote-wire-choice.spec.js reads the payload off the call log). Faked because an
       unfaked callable REJECTS, which on this form surfaces as the customer-facing
       "something went wrong" alert — a stub that is short looks exactly like the form
       being broken.
       ⚠ IT MIRRORS THE REAL WHITELIST ON THE ONE FIELD THE SPEC IS ABOUT: anything that is
       not White or Green is not written at all. This file's own header promises it writes
       "the same fields the server writes, in the same combinations", and the stub going
       STALE against a server rule is recorded in CLAUDE.md as the worst kind of green —
       needsLightRecycle stayed here for eight days after the server stopped writing it and
       a spec happily asserted the reversed rule. */
    quoteSaveDetails: function (payload) {
      const token = String((payload && payload.quoteToken) || '').trim();
      let hit = null;
      Object.keys(F.quotes || {}).forEach(function (k) {
        if (F.quotes[k].data.quoteToken === token) hit = F.quotes[k];
      });
      if (!hit) { const e = new Error('Quote not found.'); e.code = 'functions/not-found'; throw e; }
      const d = (payload && payload.details) || {};
      if (!(Array.isArray(d.lightColors) && d.lightColors.length)) {
        const e = new Error('Please choose at least one light color.');
        e.code = 'functions/invalid-argument'; throw e;
      }
      Object.assign(hit.data, {
        lightColors: d.lightColors, lightsDescription: d.lightsDescription || '',
        outletTimer: d.outletTimer === 'Yes' ? 'Yes' : 'No',
        notes: d.notes || '', gateCode: d.gateCode || '',
        installPreference: d.installPreference || 'Normal Schedule',
        houseSides: Math.min(4, Math.max(1, parseInt(d.houseSides, 10) || 1)),
        wantsMailedInvoice: d.wantsMailedInvoice === true,
        formCompleted: true
      });
      const wire = String(d.wireColor == null ? '' : d.wireColor).trim();
      if (wire === 'White' || wire === 'Green') hit.data.wireColor = wire;
      return { ok: true };
    },

    /* ⚠ NOT-CONFIGURED IS STILL THE DEFAULT, and deliberately: it is what keeps
       notifyBusinessOfMessage returning at its first guard for every spec that has
       not asked for the nudge, so adding the recorder changed no existing spec.
       With { emailAlerts: true } it answers configured and the real alert path runs
       against the fake SDK above. The ids are obvious nonsense so a value of theirs
       can never be mistaken for a real template. */
    /* ⭐ IS THIS REFERRAL LINK ONE SOMEBODY HOLDS? ([[REF-41]], 2026-09-18). The real
       referralWaiverCheck answers ONE boolean and names nobody, and this fake answers the
       same shape — never a name, an id or a house, or a spec could pass against a stub
       that leaks what production refuses to.

       ⚠ FALSE IS THE DEFAULT AND IT IS THE TRUTHFUL ONE: no fixture customer holds a
       referralToken, so there is no token here that a real lookup would find. That also
       means every spec written before this existed behaves exactly as it did — the banner
       stays hidden and nothing is logged, which is what the page does for a made-up token.

       ⚠ A SPEC THAT WANTS THE BANNER SAYS SO, by setting __HU_REFERRAL_WAIVED__ to the
       token it is driving (or true for any). Same opt-in shape as __HU_EMAIL_ALERTS__
       below, and for the same reason: a default that turns a feature on rewrites the
       meaning of every spec that never asked about it.

       ⚠ AND IF THE SERVER RULE EVER CHANGES — if it starts matching a RETIRED token, say —
       THIS FAKE HAS TO MOVE WITH IT. CLAUDE.md §9.14 records a stub that went on writing
       needsLightRecycle for eight days after the server stopped, so a spec asserted the
       reversed rule and passed. A stub staler than production is worse than a poorer one:
       it goes green while proving the opposite of what the app does. */
    referralWaiverCheck: function (payload) {
      const want = window.__HU_REFERRAL_WAIVED__;
      const token = (payload && payload.token) || '';
      return { waived: want === true || (!!want && want === token) };
    },
    publicConfig: () => (window.__HU_EMAIL_ALERTS__
      ? { configured: true, serviceId: 'stub-service',
          notifyTemplateId: 'stub-notify-template', publicKey: 'stub-public-key' }
      : { configured: false })
  };

  export function getFunctions() { return { __stub: true }; }

  export function httpsCallable(fns, name) {
    return function (payload) {
      window.__HU_CALLS__.push({ name, payload: payload || {} });
      const handler = HANDLERS[name];
      if (!handler) {
        // An unfaked callable must fail loudly, not resolve to undefined.
        return Promise.reject(new Error(
          'TEST STUB: no fake for callable "' + name + '". Add it to tests/firebase-stub.js.'
        ));
      }
      /* ⚠ A THROWN HttpsError REJECTS ON THE WIRE, it does not surface as a
         synchronous throw at the call site. Without this try/catch the stub
         threw out of callPortalFn itself, which no .catch would ever see —
         a third failure shape that production does not have. */
      try {
        return Promise.resolve({ data: handler(payload || {}) });
      } catch (e) {
        return Promise.reject(e);
      }
    };
  }
`;

/* The PayPal SDK, faked.
 *
 * setupPaypalButtonsIfNeeded() injects a <script> from www.paypal.com/sdk/js.
 * paypal.com is on FORBIDDEN_HOSTS (correctly — no test may touch real
 * payments), which meant the t11 button could never render: the test was
 * blocking the very thing it asserted. Serving a fake SDK lets the page's own
 * PayPal setup code run for real, while nothing leaves the machine.
 *
 * Only the surface index.html actually uses: Buttons(), isEligible(), render().
 * onApprove is never invoked — capturing a payment is out of scope for a
 * browser test and always will be (CLAUDE.md §9.11). */
const FAKE_PAYPAL_SDK = `
  window.__HU_PAYPAL_LOADED__ = true;
  window.paypal = {
    /* The real SDK always exports these funding-source constants; index.html
     * reads window.paypal.FUNDING.CARD and .PAYPAL unconditionally when
     * wiring up the buttons. Omitting this crashed renderPaypalButtons() with
     * "Cannot read properties of undefined (reading 'PAYPAL')" — a fake-only
     * gap, not a real app bug. */
    FUNDING: { CARD: 'card', PAYPAL: 'paypal', VENMO: 'venmo' },
    Buttons: function (opts) {
      window.__HU_PAYPAL_OPTS__ = opts || {};
      return {
        isEligible: function () { return true; },
        render: function (target) {
          const el = typeof target === 'string'
            ? document.querySelector(target) : target;
          if (el) {
            el.innerHTML =
              '<button type="button" data-testid="paypal-fake-button">' +
              'PayPal (test double)</button>';
          }
          return Promise.resolve();
        }
      };
    }
  };
`;

/* The EmailJS SDK, faked — and OPT-IN, which is the part to read first.
 *
 * ⭐ WHY IT EXISTS. notifyBusinessOfMessage is the "you have a new message" nudge, and
 * twelve portal actions call it. Until now NO spec could see one: publicConfig is faked
 * as not-configured, so every call returned at its first guard. That was a deliberate
 * decision and the comment on that fake records it — but its premise was that there was
 * no safe way to fake a send. A recorder is that way, so the premise changed rather than
 * the decision being overruled.
 *
 * ⚠ IT RECORDS, IT NEVER SENDS. api.emailjs.com stays on FORBIDDEN_HOSTS and is never
 * reached, because this fake is served in its place and resolves locally. A spec asserting
 * an alert went must never be the spec that emails the office.
 *
 * ⚠ SERVED ALWAYS, ANNOUNCED ONLY WHEN ASKED FOR. The script tag is unconditional in
 * index.html, so faking it always is strictly better than letting the request reach
 * jsdelivr — deterministic, and nothing leaves the machine. What is opt-in is
 * publicConfig saying "configured": without that flag every caller still returns at its
 * first guard exactly as before, so the other specs are untouched. Pass
 * { emailAlerts: true } to installFirebaseStub to turn the nudge on.
 *
 * Only the surface index.html uses: init() and send(). */
const FAKE_EMAILJS_SDK = `
  window.__HU_ALERTS__ = window.__HU_ALERTS__ || [];
  window.emailjs = {
    init: function (key) { window.__HU_EMAILJS_KEY__ = key; },
    send: function (serviceId, templateId, params) {
      window.__HU_ALERTS__.push({
        serviceId: serviceId, templateId: templateId, params: params || {}
      });
      return Promise.resolve({ status: 200, text: 'OK (test double)' });
    }
  };
`;

const MODULE_BY_URL = [
  ['firebase-app.js', FAKE_APP_MODULE],
  ['firebase-firestore.js', FAKE_FIRESTORE_MODULE],
  ['firebase-functions.js', FAKE_FUNCTIONS_MODULE],
  /* Checked BEFORE the forbidden-host list, so the fake is served rather than
   * the request being blocked. Order inside the handler matters here. */
  ['paypal.com/sdk/js', FAKE_PAYPAL_SDK],
  /* jsdelivr is not on the forbidden list, so without this the request would go
     out to the real CDN — slow, and different depending on what the network
     allows. The fake makes it deterministic. */
  ['@emailjs/browser', FAKE_EMAILJS_SDK]
];

/* ---- installation -------------------------------------------------------- */

/**
 * Wire the stub onto a Playwright page. Call this BEFORE page.goto().
 * Returns a handle with assertNoRealCalls() and helpers to read what the page
 * tried to do.
 */
async function installFirebaseStub(page, overrides = {}) {
  const escapes = [];

  const fixtures = {
    settings: Object.assign({}, SETTINGS, overrides.settings || {}),
    invoices: Object.assign({}, INVOICES, overrides.invoices || {}),
    quotes:   Object.assign({}, QUOTES,   overrides.quotes   || {}),
    frozenNow: FROZEN_NOW.toISOString()
  };

  /* Whether the "you have a new message" nudge is switched on for this spec. Set
     before any page script so publicConfig can read it on first call. */
  await page.addInitScript(on => {
    window.__HU_EMAIL_ALERTS__ = !!on;
    window.__HU_ALERTS__ = [];
  }, !!overrides.emailAlerts);

  // Fixture data + the two lookup helpers, injected before any page script runs.
  await page.addInitScript(
    ({ fx, customers, quotes }) => {
      window.__HU_FIXTURES__ = Object.assign({}, fx, {
        customers,
        quotes,
        byToken(token) {
          return Object.values(customers).find(c => c.token === token) || null;
        },
        byContact(contact, lastName) {
          const digits = String(contact || '').replace(/\D/g, '');
          const email = String(contact || '').toLowerCase().trim();
          const typed = String(lastName || '').toLowerCase().trim();
          return Object.values(customers).find(c => {
            const cPhone = String(c.record.phone || '').replace(/\D/g, '');
            const cEmail = String(c.record.email || '').toLowerCase().trim();
            const hit = (digits && cPhone && cPhone === digits) ||
                        (!digits && cEmail && cEmail === email);
            if (!hit || !typed) return false;
            const stored = String(c.record.name || '').toLowerCase().trim();
            return stored.split(/\s+/).includes(typed) || stored.includes(typed);
          }) || null;
        }
      });
    },
    {
      fx: fixtures,
      customers: Object.assign({}, CUSTOMERS, overrides.customers || {}),
      quotes: Object.assign({}, QUOTES, overrides.quotes || {})
    }
  );

  /* ONE handler for everything, deliberately.
   *
   * This was originally four separate page.route() calls: three serving the
   * fake Firebase modules, then a catch-all guard. That was BROKEN, and
   * silently so. Playwright matches routes LAST-REGISTERED-FIRST, so the
   * catch-all won for every URL including the gstatic ones, called
   * continue() on them, and the page loaded the REAL Firebase SDK. Every
   * portal call then went to the live project. The guard caught it — which is
   * the only reason it was noticed — but the fakes never ran at all.
   *
   * A single handler has no ordering to get wrong. Order INSIDE it is
   * explicit and readable: fake the modules first, then block anything real,
   * then let ordinary page assets (HTML, CSS, fonts) through. */
  await page.route('**/*', route => {
    const url = route.request().url();

    for (const [needle, body] of MODULE_BY_URL) {
      if (url.includes(needle)) {
        return route.fulfill({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body
        });
      }
    }

    if (FORBIDDEN_HOSTS.some(h => url.includes(h))) {
      escapes.push(url);
      return route.abort();
    }

    return route.continue();
  });

  return {
    /** Fails the test if the page reached, or tried to reach, anything real. */
    assertNoRealCalls() {
      if (escapes.length) {
        throw new Error(
          'A test tried to reach a REAL backend — this must never happen.\n' +
          escapes.map(u => '  → ' + u).join('\n') +
          '\nSee CLAUDE.md §9.4. Fix the stub; do not relax the guard.'
        );
      }
    },
    /** Which callables the page invoked, in order, with their payloads. */
    calls: () => page.evaluate(() => window.__HU_CALLS__ || []),
    /** Firestore writes the page attempted (none are sent anywhere). */
    writes: () => page.evaluate(() => window.__HU_WRITES__ || []),
    /** The "new message" alerts the page sent, in order. Empty unless the spec
     *  passed { emailAlerts: true } — see FAKE_EMAILJS_SDK. */
    alerts: () => page.evaluate(() => window.__HU_ALERTS__ || [])
  };
}

/* ⭐ THE TAP EVERY RSVP LINK NOW NEEDS (2026-09-11). Opening an RSVP link no longer
   records the answer — a mail-security scanner can open a URL and that used to BE the
   answer, which is how a confirmed customer nearly got moved to Maybe Next Year (see
   rsvpAwaitConfirmTap in index.html). A person taps once; a scanner cannot.

   ⚠ SO EVERY SPEC THAT OPENS AN RSVP LINK HAS TO TAP, and they call this rather than
   each rolling their own — eleven copies of a selector is how one of them keeps passing
   against a button that has been renamed.

   ⚠ IT WAITS FOR THE BUTTON RATHER THAN ASSUMING IT. The card is drawn by navigate(),
   which runs on hashchange, so a bare click with no wait is a race that passes on a fast
   machine and fails in CI.

   ⚠ AND IT IS DELIBERATELY NOT FOLDED INTO installFirebaseStub. That runs BEFORE
   page.goto; this has to run after. Two steps, because they happen at two times. */
async function tapRsvpConfirm(page, url) {
  /* ⚠ IT READS THE URL AND NO-OPS ON ANYTHING THAT IS NOT AN RSVP LINK, so it can be
     called after every goto in a file without the caller having to know which is which.
     A helper that had to be applied selectively is one that gets missed. */
  const m = /[?&]rsvp=([a-z]+)/i.exec(String(url || ''));
  if (!m) return false;
  /* ⚠ `rsvp=ask` IS THE TEXT-MESSAGE LINK, AND THERE IS NOTHING HERE TO CONFIRM
     (2026-09-21). /a/<token> opens a page carrying all three answers, so the tap that
     records one is a CHOICE — Yes, Back Next Year or No — which this helper cannot make
     on the caller's behalf. It answers false and leaves the page alone.
     ⚠ WITHOUT THIS IT WOULD HANG. The pattern above matches "ask" perfectly well, so
     the old body waited fifteen seconds for #rsvpTapRow, which that page never shows,
     and every spec that opened an /a/ link would fail on a timeout that had nothing to
     do with the thing under test. Specs for that page click the button they mean —
     see test/rsvp-text-link.spec.js. */
  if (m[1].toLowerCase() === 'ask') return false;
  const back = m[1].toLowerCase() === 'back';
  const row = back ? '#backTapRow' : '#rsvpTapRow';
  const btn = back ? '#backTapConfirmBtn' : '#rsvpTapConfirmBtn';
  await page.waitForSelector(row, { state: 'visible', timeout: 15000 });
  await page.locator(btn).click();
  return true;
}

module.exports = { installFirebaseStub, FORBIDDEN_HOSTS, tapRsvpConfirm };
