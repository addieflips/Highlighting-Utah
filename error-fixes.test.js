/* error-fixes.test.js — THE 14 OCTOBER READ OF THE ERRORS FOLDER (2026-10-14).
 *
 * Its own file per R-018. `npm run test:errorfixes`.
 *
 * Addie pasted the Admin Errors badge and asked for each to be checked. Five code changes came out of it, and every
 * claim below is RUN against the code lifted out of admin.html rather than matched in its text — except the two that
 * are wiring and say so.
 *
 *   1. dayDate never answers undefined for a day that has a base or a pin. Both "Fix placement failed … 'getDay'"
 *      (9 Oct) and "[HU] recalculate failed … 'getFullYear'" (13 Oct) were a day read before computeDates dated it.
 *   2. planSaveRunaway names a plan that saves itself over and over, once, and never stops a save — the instrument
 *      for the 1 AM "maximum bandwidth for writes" refusal, whose cause is not proven.
 *   3. A map-key swap forgets EVERY map built on the refused library ("setMap: not an instance of Map").
 *   4. One year of past weather failing is a warning, not an Admin Error; all of them failing still is one.
 *   5. A console.error carrying an Error now names the function and line it came from.
 *
 * THE 9 DECEMBER READ (2026-12-09) added three more:
 *   6. A forecast the browser could not reach is a warning; the weather service answering badly is still an error.
 *   7. Every Firestore write the admin page makes is counted by collection, through wrappers that are RUN here.
 *   8. A tab that was writing files its own write-refusal row even after another computer reported it. The refusal
 *      itself is NOT fixed — its cause is unproven — so there is no FIXED_ERRORS entry, and a check holds that.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const admin = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');

let passed = 0, failed = 0;
const fails = [];
function check(name, ok, why) {
  if (ok) { passed++; console.log('  PASS  ' + name); }
  else { failed++; fails.push(name + (why ? ' — ' + why : '')); console.log('  FAIL  ' + name + (why ? ' — ' + why : '')); }
}
function suite(t) { console.log('\n=== ' + t + ' ==='); }

function extractFrom(src, opener) {
  const i = src.indexOf(opener);
  if (i === -1) throw new Error('could not find ' + opener);
  let depth = 0, started = false;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') { depth++; started = true; }
    else if (src[j] === '}') { depth--; if (started && depth === 0) return src.slice(i, j + 1); }
  }
  throw new Error('could not find the end of ' + opener);
}
const fn = name => extractFrom(admin, 'function ' + name + '(');
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');

/* ---------------------------------------------------------------------------- */
suite('1. A day always has a date');
{
  /* The schedule widget's own addDays, not the one 50,000 lines above it with a different signature. */
  const src = [
    extractFrom(admin, 'function addDays(dt,n){'),
    fn('startFor'), fn('deltaFor'), fn('desired'), fn('dayDate')
  ].join('\n');
  const api = new Function('BASE_START', 'TAKE_BASE_START', 'globalDelta', 'takeDelta',
    src + '\nreturn {dayDate: dayDate};')(new Date(2026, 9, 1), new Date(2027, 0, 4), 0, 0);
  const iso = d => d && (d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));

  const dated = new Date(2026, 9, 7);
  check('a day computeDates has dated keeps that date', api.dayDate({base: 0, cascade: 0, _date: dated}) === dated);
  check('a NEW day with no _date yet is dated from its base, not undefined',
    iso(api.dayDate({id: 'rb0', base: 12, cascade: 0, pin: null, houses: []})) === '2026-10-13',
    'got ' + iso(api.dayDate({id: 'rb0', base: 12, cascade: 0, pin: null, houses: []})));
  check('its cascade counts, exactly as computeDates would start from',
    iso(api.dayDate({base: 12, cascade: 2, pin: null})) === '2026-10-15');
  check('a pinned day with no _date answers its pin',
    iso(api.dayDate({base: 0, cascade: 0, pin: new Date(2026, 10, 3)})) === '2026-11-03');
  check('a takedown is dated off the takedown season, not the install one',
    iso(api.dayDate({base: 1, cascade: 0, pin: null, isTakedown: true})) === '2027-01-05');
  check('the date it works out is not written back — computeDates still settles collisions and days off',
    (function () { const d = {base: 3, cascade: 0, pin: null}; api.dayDate(d); return !('_date' in d); })());
  check('nothing to go on is still undefined, never an invented date',
    api.dayDate({id: 'x'}) === undefined && api.dayDate(null) === undefined);
}

/* ---------------------------------------------------------------------------- */
suite('2. A plan that saves itself over and over is said once');
{
  const decl = admin.match(/const PLAN_RUNAWAY_SAVES=(\d+), PLAN_RUNAWAY_MS=(\d+);/);
  check('the two limits are declared where the widget reads them', !!decl);
  const N = decl ? Number(decl[1]) : 30, MS = decl ? Number(decl[2]) : 60000;
  check('the limit is well above anybody ticking a list (at least 20 a minute)', N >= 20 && MS === 60000,
    'got ' + N + ' in ' + MS + ' ms');
  const logged = [];
  const make = () => new Function('console',
    'const PLAN_RUNAWAY_SAVES=' + N + ', PLAN_RUNAWAY_MS=' + MS + ';\nlet planSaveTimes=[], planRunawayTold=false;\n' +
    fn('planSaveRunaway') + '\nreturn planSaveRunaway;')({error: function () { logged.push([].join.call(arguments, ' ')); }});

  let run = make(), t = 0, fired = 0;
  for (let i = 0; i < N - 1; i++) { if (run(t, {a: 1})) fired++; t += 1000; }
  check('one short of the limit inside a minute says nothing', fired === 0 && logged.length === 0);
  if (run(t, {a: 1})) fired++;
  check('reaching it inside a minute files one error', fired === 1 && logged.length === 1);
  check('and the line names the count and the size', /saved itself \d+ times in one minute \(\d+ KB each\)/.test(logged[0] || ''),
    logged[0]);
  for (let i = 0; i < 50; i++) { if (run(t += 500, {a: 1})) fired++; }
  check('it is said ONCE a session, however long the bouncing goes on', fired === 1 && logged.length === 1);

  logged.length = 0; run = make(); t = 0; fired = 0;
  for (let i = 0; i < N * 3; i++) { if (run(t, {a: 1})) fired++; t += Math.ceil(MS / (N - 1)) + 100; }
  check('the same number of saves spread over longer than a minute is not a runaway', fired === 0 && logged.length === 0);

  const saveNow = stripComments(extractFrom(admin, 'async function saveNow('));
  /* [[SCH-153]] the write carries the savedBy/savedAt stamp now (planStamped) */
  const ok = saveNow.indexOf('await setDoc(PLAN_REF(),planStamped(data))'), call = saveNow.indexOf('planSaveRunaway(');
  const caught = saveNow.indexOf('catch(e)');
  check('WIRING: it is counted after a save succeeds and before the catch, so a refused save is not a "save"',
    ok !== -1 && call > ok && caught !== -1 && call < caught);
  check('WIRING: it never stands between the plan and the save — no return or throw is built on it',
    !/if\s*\(\s*planSaveRunaway/.test(saveNow) && !/planSaveRunaway\([^)]*\)\s*\)\s*return/.test(saveNow));
}

/* ---------------------------------------------------------------------------- */
suite('3. A map-key swap forgets every map on the refused library');
{
  /* WIRING, and said so: the swap reloads Google's library, which nothing here can do. What can be held is that
     every map the page builds on demand is let go in the onload that follows it. */
  const swap = stripComments(fn('rmTryOtherMapsKey'));
  const onload = swap.slice(swap.indexOf('next.onload'), swap.indexOf('next.onerror'));
  /* Bare variables only: `pane.map = new …` is the Schedule's own panes, rebuilt by scheduleMapsRebuild (checked below). */
  /* A `const` declared INSIDE a function (an indented line) is a fresh map made on one press - Manual's
     Move around view (MR-75) builds one each time it opens, from whatever library is loaded then - so no
     key swap can leave it on the refused library, and a const could not be let go of anyway. Every
     long-lived map is a module-level `let`, which is what the swap must forget; those all still count. */
  const builders = [];
  admin.replace(/(^|[^.\w])(\w+)\s*=\s*new google\.maps\.(?:Map|StreetViewPanorama)\(/g, function (m, pre, name, at) {
    const lineStart = admin.lastIndexOf('\n', at) + 1;
    if (/^[ \t]+const\s+$/.test(admin.slice(lineStart, at + pre.length))) return m;
    builders.push(name); return m;
  });
  check('the page still builds its maps into named variables (vacuity guard)', builders.length >= 5, builders.join(', '));
  builders.forEach(function (name) {
    check('the swap lets go of ' + name, new RegExp('\\b' + name + '\\s*=\\s*null').test(onload));
  });
  check('and the Schedule\'s route-map panes are redrawn on the new library', /window\.scheduleMapsRebuild\(\)/.test(onload));
  check('and the address previews, which are kept in a table rather than one variable',
    /mapPreviewInstances\s*=\s*\{\s*\}/.test(onload));
  ['overviewMapMarkers', 'routeMapMarkers', 'rmCornerMarkers', 'rmModelLines'].forEach(function (name) {
    check('and the markers or lines in ' + name, new RegExp('\\b' + name + '\\s*=\\s*\\[\\s*\\]').test(onload));
  });
  ['let overviewMapInstance', 'let routeMapInstance', 'let mapPreviewInstances', 'let rmHomeMarker',
   'let rmCornerMarkers', 'let rmModelLines', 'let overviewMapMarkers', 'let routeMapMarkers'].forEach(function (d) {
    check('each is a let the swap may reassign: ' + d.slice(4),
      admin.indexOf(d) !== -1 || admin.indexOf(d.replace('let ', 'let rmMap = null, rmPano = null, ')) !== -1 ||
      (d === 'let rmHomeMarker' && /let rmMap = null, rmPano = null, rmHomeMarker = null;/.test(admin)));
  });
}

/* ---------------------------------------------------------------------------- */
suite('4. One year of past weather failing is a warning');
{
  const load = stripComments(fn('loadSeasonNormals'));
  check('a single year failing goes to console.warn', /console\.warn\(\s*"\[HU\] no normals for "/.test(load));
  check('and not to console.error, which files an Admin Error', !/console\.error\(\s*"\[HU\] no normals for "/.test(load));
  check('every year failing IS still an error', /if\s*\(\s*!got\s*\)\s*console\.error\(/.test(load));
}

/* ---------------------------------------------------------------------------- */
suite('5. A reported Error names where it came from');
{
  const head = admin.slice(0, admin.indexOf('<!-- LOGIN -->'));
  const wrap = head.slice(head.indexOf('console.error = function(){'), head.indexOf('window.errCatchToggle'));
  const where = extractFrom(head, 'function rejectionWhere(');
  const filed = [];
  const origError = function () {};
  const install = new Function('add', 'origError', 'console',
    where + '\n' + wrap.replace('console.error = function(){', 'return function(){'));
  const fake = install(function (t) { filed.push(t); }, origError, {});
  const err = new Error("Cannot read properties of undefined (reading 'getFullYear')");
  err.stack = "TypeError: Cannot read properties of undefined (reading 'getFullYear')\n" +
    '    at isoOf (https://www.gstatic.com/firebasejs/x.js:1:2)\n' +
    '    at rebuildSeasonDays (https://highlighting-utah.netlify.app/admin.html:79101:9)\n' +
    '    at runRecalculateEverything (https://highlighting-utah.netlify.app/admin.html:83010:3)';
  fake('[HU] recalculate failed', err);
  check('the filed line still carries the message', /recalculate failed Cannot read properties/.test(filed[0] || ''), filed[0]);
  check('and names our first frame, skipping Firebase\'s own', /at rebuildSeasonDays admin\.html:79101/.test(filed[0] || ''), filed[0]);
  fake('[HU] plain words only');
  check('a line with no Error in it is filed exactly as before', filed[1] === '[HU] plain words only', filed[1]);
}

/* ---------------------------------------------------------------------------- */
/* THE 9 DECEMBER READ (2026-12-09). Three more, from the same folder. */
suite('6. A forecast the browser could not reach is a warning; a bad answer is still an error');
{
  const isNet = new Function(fn('forecastFailIsNetwork') + '\nreturn forecastFailIsNetwork;')();
  /* The real wordings, one per engine, as the Errors folder and the browsers spell them. */
  check('Chrome: Failed to fetch', isNet(new TypeError('Failed to fetch')) === true);
  check('Safari: Load failed', isNet(new TypeError('Load failed')) === true);
  check('Firefox: NetworkError…', isNet(new TypeError('NetworkError when attempting to fetch resource.')) === true);
  check('an HTTP refusal from the service is NOT a network failure', isNet(new Error('forecast HTTP 400')) === false);
  check('nor is a body that would not parse', isNet(new SyntaxError('Unexpected token < in JSON at position 0')) === false);
  check('nor a crash of our own that merely mentions fetch',
    isNet(new TypeError("Cannot read properties of undefined (reading 'Failed to fetch')")) === false);
  check('nothing at all is not a network failure', isNet(null) === false && isNet(undefined) === false);
  const load = stripComments(fn('loadSeasonForecast'));
  check('the catch warns on a network failure and errors on anything else',
    /if\s*\(forecastFailIsNetwork\(err\)\)\s*console\.warn\([^;]*;\s*else console\.error\('\[HU\] could not load the forecast', err\);/.test(load));
  check('and the plan is still told it was laid out without the weather', /could not be reached, so the plan was laid out without it/.test(load));
}

/* ---------------------------------------------------------------------------- */
suite('7. Every write this tab makes is counted, by collection');
{
  const ms = (admin.match(/const HU_WRITE_CENSUS_MS = [^;]+;/) || [''])[0];
  const busy = (admin.match(/const HU_WRITE_BUSY_DOCS = [^;]+;/) || [''])[0];
  const counted = (admin.match(/const addDoc = huCounted\(addDocRaw\), setDoc = huCounted\(setDocRaw\),\s*updateDoc = huCounted\(updateDocRaw\), deleteDoc = huCounted\(deleteDocRaw\);/) || [''])[0];
  check('the constants and the four counted calls are findable', !!ms && !!busy && !!counted);
  /* The wrappers are RUN, against fake raw calls, exactly as the import hands them over. */
  const calls = [];
  const batchObj = {
    set: function (ref, data) { calls.push(['bset', ref.path, data]); return batchObj; },
    update: function (ref, data) { calls.push(['bupdate', ref.path, data]); return batchObj; },
    delete: function (ref) { calls.push(['bdelete', ref.path]); return batchObj; },
    commit: function () { calls.push(['commit']); return Promise.resolve('committed'); }
  };
  const mk = new Function('addDocRaw', 'setDocRaw', 'updateDocRaw', 'deleteDocRaw', 'writeBatchRaw',
    ms + busy + 'const HU_WRITE_TALLY = {};\n' +
    [fn('huTallyWrite'), fn('huCounted'), counted, extractFrom(admin, 'const writeBatch = function(){') + ';', fn('huWriteTallyFrom')].join('\n') +
    '\nreturn {addDoc, setDoc, updateDoc, deleteDoc, writeBatch, huWriteTallyFrom, HU_WRITE_TALLY, HU_WRITE_BUSY_DOCS};');
  const api = mk(
    function (ref, data) { calls.push(['add', ref && ref.path, data]); return 'added'; },
    function (ref, data, opts) { calls.push(['set', ref.path, data, opts]); return 'set'; },
    function (ref, data) { calls.push(['update', ref && ref.path, data]); return 'updated'; },
    function (ref) { calls.push(['delete', ref.path]); return 'deleted'; },
    function (db) { calls.push(['batch', db]); return batchObj; });
  const merge = {merge: true};
  check('addDoc hands on its arguments and returns what the real one returns',
    api.addDoc({path: 'messages'}, {a: 1}) === 'added' && calls[0][0] === 'add' && calls[0][2].a === 1);
  check('setDoc keeps its THIRD argument (merge) — dropping it would overwrite whole records',
    api.setDoc({path: 'settings/season'}, {b: 2}, merge) === 'set' && calls[1][3] === merge);
  check('updateDoc and deleteDoc pass straight through',
    api.updateDoc({path: 'jobAddresses/x1'}, {c: 3}) === 'updated' && api.deleteDoc({path: 'messages/m1'}) === 'deleted' &&
    calls[2][1] === 'jobAddresses/x1' && calls[3][1] === 'messages/m1');
  const b = api.writeBatch('DB');
  const chained = b.update({path: 'jobAddresses/a'}, {d: 1}).set({path: 'jobAddresses/b'}, {d: 2}).delete({path: 'invoices/z'});
  check('a batch still chains, still reaches the real batch, and is the same object', chained === b &&
    calls.filter(function (c) { return /^b/.test(c[0]); }).length === 4 /* batch + 3 ops */ &&
    calls.some(function (c) { return c[0] === 'bupdate' && c[1] === 'jobAddresses/a' && c[2].d === 1; }));
  const now = Date.now();
  const t = api.huWriteTallyFrom(api.HU_WRITE_TALLY, now);
  check('seven writes were counted, by collection, biggest first', t.total === 7 &&
    t.text === 'jobAddresses 3, messages 2, invoices 1, settings 1', JSON.stringify(t));
  check('a write with no path cannot throw into the save', api.updateDoc(null, {}) === 'updated' && api.addDoc(undefined, {}) === 'added');
  /* The window, over a fixture tally keyed the way the counter keys it. */
  const m = Math.floor(now / 60000);
  const fixture = {}; fixture['jobAddresses|' + (m - 2)] = 400; fixture['routeSchedule|' + m] = 3; fixture['jobAddresses|' + (m - 30)] = 999;
  const w = api.huWriteTallyFrom(fixture, now);
  check('only the last five minutes count', w.total === 403 && w.text === 'jobAddresses 400, routeSchedule 3', JSON.stringify(w));
  check('an idle tab reads as nothing', api.huWriteTallyFrom({}, now).total === 0 && api.huWriteTallyFrom({}, now).text === '');
  /* Wiring: the import really is aliased, so there is no un-counted door left. */
  const imp = (admin.match(/import \{[^}]*\} from "https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/firebase-firestore\.js"/) || [''])[0];
  check('all five write calls are aliased at the import',
    ['addDoc as addDocRaw', 'setDoc as setDocRaw', 'updateDoc as updateDocRaw', 'deleteDoc as deleteDocRaw', 'writeBatch as writeBatchRaw']
      .every(function (x) { return imp.indexOf(x) !== -1; }), imp);
  const body = stripComments(admin);
  check('and nothing but the five wrappers reaches a raw call',
    (body.match(/\b(addDocRaw|setDocRaw|updateDocRaw|deleteDocRaw|writeBatchRaw)\b/g) || []).length === 10,
    'expected 5 in the import + 5 in the wrappers, found ' + (body.match(/\b(addDocRaw|setDocRaw|updateDocRaw|deleteDocRaw|writeBatchRaw)\b/g) || []).length);
  check('the counter writes nothing itself', !/addDoc|setDoc|updateDoc|writeBatch|localStorage/.test(stripComments(fn('huTallyWrite'))));
}

/* ---------------------------------------------------------------------------- */
suite('8. The tab that was writing is heard, even after another computer reported the refusal');
{
  const rep = stripComments(fn('reportAdminError'));
  check('a write refusal from a busy tab skips the already-reported check',
    /const writerSpeaking = adminErrorIsWriteRefusal\(text\) && huTabIsWritingHeavily\(Date\.now\(\)\);\s*if\(!writerSpeaking && errorAlreadyReported\(ADMIN_ERROR_TOPIC, key\)\) return;/.test(rep));
  const iSent = rep.indexOf('adminErrorKeysSent.has(key)'), iCap = rep.indexOf('ADMIN_ERROR_MAX_PER_SESSION'), iW = rep.indexOf('writerSpeaking');
  check('but still only once a session, and still under the session cap', iSent !== -1 && iCap !== -1 && iSent < iW && iCap < iW);
  check('every OTHER error is deduped exactly as before — the bypass needs a refusal AND a busy tab',
    !/if\(errorAlreadyReported\(/.test(rep) && /adminErrorIsWriteRefusal\(text\) &&/.test(rep));
  check('the census names every collection when there is anything to name',
    /'Every write, by collection: ' \+ all\.text/.test(stripComments(fn('huWriteCensusText'))) &&
    /if\(!all\.total\) return named;/.test(stripComments(fn('huWriteCensusText'))));
  check('nothing claims this fault is fixed — no FIXED_ERRORS entry for the write refusal',
    !/match:\s*'[^']*(resource-exhausted|maximum bandwidth|maximum backoff)/i.test(admin));
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) { console.log('\nFAILURES:\n- ' + fails.join('\n- ')); process.exit(1); }
