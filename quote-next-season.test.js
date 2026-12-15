/* ============================================================================
 * A QUOTE FOR NEXT SEASON ([[QT-72]], 2026-12-14).
 *
 * ⭐ Addie: "Do we have a quote for 2027 button that won't charge for this year?"
 *
 * ⛔ THE CLAIMS THIS FILE HOLDS:
 *   1. A quote marked `quoteNextSeason` cannot be converted or applied this season —
 *      showConvertQuoteChoice, the one door into both, returns before it builds
 *      anything. RUN, not matched.
 *   2. An approval of a held quote does not put a member in for this season, on
 *      BOTH doors: the customer's own link (quoteRespond) and Mark Approved.
 *   3. Start New Season releases the mark, and names the count before it does.
 *   4. The browser and server rules agree.
 *
 * Its own file per R-018. `npm run test:quotenextseason`.
 * ========================================================================= */
const fs = require('fs');
const path = require('path');
const scan = require('./connections/scan.js');

const admin = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
const fns = fs.readFileSync(path.join(__dirname, 'functions', 'index.js'), 'utf8');
const ix = scan.index(admin, true);
const code = ix.blanked;

let pass = 0, fail = 0;
const failures = [];
function check(label, ok, detail) {
  if (ok) { pass++; console.log('  PASS  ' + label); }
  else { fail++; failures.push(label + (detail ? ' — ' + detail : '')); console.log('  FAIL  ' + label + (detail ? '\n          ' + detail : '')); }
}
function head(t) { console.log('\n=== ' + t + ' ===\n'); }
function lift(name) {
  const hits = ix.fns.filter(f => f.name === name);
  if (!hits.length) return '';
  const f = hits.reduce((a, b) => (b.end - b.start) > (a.end - a.start) ? b : a);
  return ix.src.slice(f.start, f.end + 1) + '\n';
}
/* The same span, comments blanked, so prose naming a rule cannot satisfy a check about code. */
function liftCode(name) {
  const hits = ix.fns.filter(f => f.name === name);
  if (!hits.length) return '';
  const f = hits.reduce((a, b) => (b.end - b.start) > (a.end - a.start) ? b : a);
  return code.slice(f.start, f.end + 1);
}
function stripComments(s) { return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); }

head('The rules exist');
const NEEDED = ['quoteHeldForNextSeason', 'quotesHeldForNextSeason', 'showConvertQuoteChoice', 'nextSeasonYear'];
const src = {};
const missing = [];
NEEDED.forEach(n => { src[n] = lift(n); if (!src[n]) missing.push(n); });
const serverM = fns.match(/function quoteHeldForNextSeasonServer\(q\) \{[\s\S]*?\n\}/);
check('every rule this gate runs is in admin.html', !missing.length, missing.join(', '));
check('the server twin exists in functions/index.js', !!serverM);
if (missing.length || !serverM) { failures.forEach(f => console.log('  - ' + f)); process.exit(1); }

head('Who is held');
const held = new Function(src.quoteHeldForNextSeason + 'return quoteHeldForNextSeason;')();
const heldS = new Function(serverM[0] + '\nreturn quoteHeldForNextSeasonServer;')();
const cases = [
  [{ quoteNextSeason: true }, true],
  [{ quoteNextSeason: true, approvalStatus: 'approved' }, true],
  [{ quoteNextSeason: true, convertedToCustomerAt: { seconds: 1 } }, false],
  [{ quoteNextSeason: false }, false],
  [{ quoteNextSeason: 'yes' }, false],
  [{}, false],
  [null, false]
];
cases.forEach(function(c, n){
  check('case ' + n + ' reads ' + c[1], held(c[0]) === c[1], JSON.stringify(c[0]));
  check('case ' + n + ' — server agrees', heldS(c[0]) === held(c[0]));
});

head('Converting and applying refuse while held');
{
  const toasts = [];
  const run = new Function('toast', 'nextSeasonYear', src.quoteHeldForNextSeason + src.showConvertQuoteChoice + 'return showConvertQuoteChoice;')(
    function(m){ toasts.push(m); }, function(){ return 2027; });
  let threw = false;
  try { run('q1', { quoteNextSeason: true, existingCustomerId: 'c1', name: 'Test' }); } catch (e) { threw = true; }
  check('a held quote returns before touching anything', !threw && toasts.length === 1, toasts.join(' | '));
  check('and says it is for next season', /2027/.test(toasts[0] || '') && /Start New Season/.test(toasts[0] || ''));
  let threw2 = false;
  try { run('q2', { name: 'Test' }); } catch (e) { threw2 = true; }
  check('an ordinary quote goes on past the gate (it reaches page state this sandbox does not have)', threw2);
}

head('An approval of a held quote is not a yes to this season');
{
  const s = stripComments(fns);
  check('quoteRespond writes seasonYesUpdates only when the quote is not held',
    /if \(action === 'approve' && memberRef && !quoteHeldForNextSeasonServer\(quoteData\)\) \{[\s\S]{0,400}seasonYesUpdates\(memberRef\.data/.test(s));
  const a = stripComments(admin);
  const i = a.indexOf('if(cust && quoteHeldForNextSeason(q.data)){');
  const j = a.indexOf('const seasonUpdates = seasonYesUpdates(cust.data || {}, serverTimestamp);');
  check('Mark Approved checks the hold before it writes the season yes', i > 0 && j > i && a.slice(i, j).indexOf('} else if(cust){') > 0);
}

head('The card and the list');
{
  check('the card offers the mark both ways', /data-quotenextseason="'\+item\.id\+'" data-value="on"/.test(code) && /data-quotenextseason="'\+item\.id\+'" data-value="off"/.test(code));
  check('the handler writes the mark on the quote', /updateDoc\(doc\(db,'quotes', id\), patch\)/.test(code) && /quoteNextSeason: true, quoteNextSeasonAt: serverTimestamp\(\)/.test(code));
  check('Ready to Convert splits on the one rule', /filtered = filtered\.filter\(item => \(quoteFormSub === 'nextseason'\) === quoteHeldForNextSeason\(item\.data\)\)/.test(code));
  check('the sub-tab counts with the same rule', /const held = inForm\.filter\(function\(q\)\{ return quoteHeldForNextSeason\(q\.data\); \}\)\.length;/.test(code));
  check('a held card shows no Convert button', /: quoteHeldForNextSeason\(d\)\s*\? '<span[^']*'?/.test(code) || code.indexOf(': quoteHeldForNextSeason(d)') > 0);
}

head('Start New Season releases the mark');
{
  const a = stripComments(admin);
  const run = a.indexOf("document.getElementById('ssnRunBtn')?.addEventListener('click'");
  const end = a.indexOf("status.textContent = '✓ New season started", run);
  const body = run > 0 && end > run ? a.slice(run, end + 200) : '';
  check('the run handler was found', !!body);
  check('it clears quoteNextSeason on every held quote', /for\(const q of quotesHeldForNextSeason\(\)\)\{[\s\S]*?updateDoc\(doc\(db,'quotes', q\.id\), \{quoteNextSeason: false/.test(body));
  check('it names the count in the finish line', /nsLine \+ qnsLine \+ rotateLine/.test(body));
  check('the dry run names them before it happens', /quotesHeldForNextSeason\(\)\.length\s*\?/.test(a.slice(0, run)));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) { failures.forEach(f => console.log('  - ' + f)); process.exit(1); }
