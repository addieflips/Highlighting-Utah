/* ============================================================================
 * CHANGES SAVED FOR NEXT SEASON ([[WH-51]], 2026-12-08).
 *
 * ⭐ Addie: "I need a 2027 place were we will make changes for 2027", then "we
 * should be able to add 2027 when changing light colors, wire, timer etc.", and on
 * the card: changes that APPLY THEMSELVES at Start New Season.
 *
 * ⛔ THE TWO CLAIMS THIS FILE HOLDS:
 *   1. Saving a change for next season moves NOTHING about this season — the save
 *      handler must take the values out of the form BEFORE it reads them.
 *   2. Start New Season applies them through the same warehouse rules the Edit
 *      Customer save uses (build / colour change / timer list), with no fee, and
 *      clears the saved change so a second press cannot apply it twice.
 * Both are RUN, not matched.
 *
 * Its own file per R-018. `npm run test:nextseason`.
 * ========================================================================= */
const fs = require('fs');
const path = require('path');
const scan = require('./connections/scan.js');

const admin = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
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
function liftConst(name) {
  const m = admin.match(new RegExp('const ' + name + ' = [^;]*;'));
  return m ? m[0] + '\n' : '';
}

head('The rules exist');
const NEEDED = ['nextSeasonYear', 'nextSeasonHasChanges', 'nextSeasonFormPick', 'nextSeasonMerge',
  'nextSeasonSummary', 'nextSeasonHouses', 'nextSeasonApplyUpdates', 'warehouseRebuildFields',
  'whTimerCameOff', 'whTimerOnlyQueue', 'whTimerRemovalQueue', 'houseLightsText',
  'renderWarehouseNextSeason', 'editCustTakeNextSeason', 'whWireLabel'];
const src = {};
const missing = [];
NEEDED.forEach(n => { src[n] = lift(n); if (!src[n]) missing.push(n); });
const consts = liftConst('NEXT_SEASON_FIELDS') + liftConst('WAREHOUSE_BUILD_FIELDS');
check('every rule this gate runs is in admin.html', !missing.length && consts.split('\n').length > 2,
  missing.join(', '));
if (missing.length) { failures.forEach(f => console.log('  - ' + f)); process.exit(1); }

const lib = consts + ['nextSeasonYear', 'nextSeasonHasChanges', 'nextSeasonFormPick', 'nextSeasonMerge',
  'nextSeasonSummary', 'nextSeasonHouses', 'nextSeasonApplyUpdates', 'warehouseRebuildFields',
  'whTimerCameOff', 'whTimerOnlyQueue', 'whTimerRemovalQueue', 'houseLightsText', 'whWireLabel'].map(n => src[n]).join('');
const R = new Function(lib + 'return {nextSeasonYear, nextSeasonHasChanges, nextSeasonFormPick, nextSeasonMerge, nextSeasonSummary, nextSeasonHouses, nextSeasonApplyUpdates};')();

head('Which year the tab names');
check('December 2026 names 2027', R.nextSeasonYear(new Date(2026, 11, 8).getTime()) === 2027);
check('March 2027 still names 2027 (the season being prepared)', R.nextSeasonYear(new Date(2027, 2, 1).getTime()) === 2027);
check('October 2027 names 2028', R.nextSeasonYear(new Date(2027, 9, 2).getTime()) === 2028);

head('What the form says that the record does not');
const rec = { lightsDescription: 'Red, Green', lightColors: ['Red', 'Green'], wireColor: 'White', outletTimer: 'No' };
check('nothing changed is nothing saved',
  R.nextSeasonFormPick(rec, { colors: ['Green', 'Red'], lightsDescription: 'Green, Red', wireColor: 'White', outletTimer: '' }, ['Red', 'Green']) === null);
const pickWire = R.nextSeasonFormPick(rec, { colors: ['Red', 'Green'], lightsDescription: 'x', wireColor: 'Green', outletTimer: 'No' }, ['Red', 'Green']);
check('a wire change alone holds only the wire', pickWire && pickWire.wireColor === 'Green' && !('lightsDescription' in pickWire) && !('outletTimer' in pickWire),
  JSON.stringify(pickWire));
const pickLights = R.nextSeasonFormPick(rec, { colors: ['Warm White'], lightsDescription: 'Warm White', wireColor: 'White', outletTimer: 'Yes' }, ['Red', 'Green']);
check('new colours and a timer are both held', pickLights && pickLights.lightsDescription === 'Warm White' &&
  pickLights.lightColors.join() === 'Warm White' && pickLights.outletTimer === 'Yes', JSON.stringify(pickLights));

head('A later save adds to an earlier one');
const merged = R.nextSeasonMerge({ lightsDescription: 'Warm White', lightColors: ['Warm White'], savedAt: 'old' }, { wireColor: 'Green' }, 'new');
check('the colours picked earlier survive a wire picked later', merged.lightsDescription === 'Warm White' && merged.wireColor === 'Green' && merged.savedAt === 'new');
check('the summary names all of it', R.nextSeasonSummary(merged) === 'Lights: Warm White · Wire: Green');

head('Start New Season applies it through the warehouse rules');
const now = Date.UTC(2027, 7, 20);
const a1 = R.nextSeasonApplyUpdates(Object.assign({}, rec, { nextSeasonChanges: { lightsDescription: 'Warm White', lightColors: ['Warm White'], savedAt: 'x' } }), now);
check('new colours go on the record', a1 && a1.lightsDescription === 'Warm White' && a1.lightColors.join() === 'Warm White');
check('new colours queue a build AND a colour change', a1.needsLightBuild === true && a1.needsColorChange === true && a1.colorChangeColors === 'Warm White' && a1.lightsChangedVia === 'office');
check('the build is dated when it is newly queued', a1.lightsQueuedAt instanceof Date);
check('the saved change is cleared so a second press does nothing', a1.nextSeasonChanges === null &&
  R.nextSeasonApplyUpdates(Object.assign({}, rec, a1), now) === null);
check('no fee is ever written', !('changeFees' in a1) && !('carryoverCharge' in a1) && !('lightsLockedUntil' in a1));

const first = R.nextSeasonApplyUpdates({ nextSeasonChanges: { lightsDescription: 'Red', lightColors: ['Red'] } }, now);
check('a first-time colour is a build, not a colour change', first.needsLightBuild === true && !first.needsColorChange);

const wire = R.nextSeasonApplyUpdates(Object.assign({}, rec, { nextSeasonChanges: { wireColor: 'Green' } }), now);
check('a wire change is a build', wire.wireColor === 'Green' && wire.needsLightBuild === true && !wire.needsColorChange);

const timerOnly = R.nextSeasonApplyUpdates({ outletTimer: 'No', nextSeasonChanges: { outletTimer: 'Yes' } }, now);
check('a timer on a colourless house goes to the timer list, not a build (WH-27)', timerOnly.needsTimerOnly === true && !timerOnly.needsLightBuild);
const timerOff = R.nextSeasonApplyUpdates({ outletTimer: 'Yes', nextSeasonChanges: { outletTimer: 'No' } }, now);
check('a timer coming out goes to Remove Timer (WH-34)', timerOff.needsTimerRemoved === true && !timerOff.needsLightBuild);
check('an empty saved change applies nothing', R.nextSeasonApplyUpdates({ nextSeasonChanges: { savedAt: 'x' } }, now) === null &&
  R.nextSeasonApplyUpdates({}, now) === null);
check('the list holds only houses with a real change, by name',
  R.nextSeasonHouses([{ id: 'b', data: { name: 'Bo', nextSeasonChanges: { wireColor: 'Green' } } },
    { id: 'c', data: { name: 'Cy', nextSeasonChanges: null } },
    { id: 'a', data: { name: 'Al', nextSeasonChanges: { outletTimer: 'Yes' } } }]).map(x => x.id).join() === 'a,b');

head('The save takes the change out BEFORE it reads the form');
const hs = code.indexOf("document.getElementById('editCustSaveBtn').addEventListener('click'");
const takeAt = code.indexOf('editCustTakeNextSeason(d)', hs);
const readWire = code.indexOf("const newWireColor = document.getElementById('editCustWireColor').value", hs);
const readColors = code.indexOf("const newColors = Array.from(document.querySelectorAll('.editcust-color-check:checked'))", hs);
const readTimer = code.indexOf("const newOutletTimer = document.getElementById('editCustOutletTimer').value", hs);
check('the form is taken and put back before colours, wire and timer are read',
  hs > 0 && takeAt > hs && readWire > takeAt && readColors > takeAt && readTimer > takeAt);
const writeAt = code.indexOf("await updateDoc(doc(db,'jobAddresses', savingCustomerId), addrUpdates)", hs);
const mergeAt = code.indexOf('addrUpdates.nextSeasonChanges = nextSeasonMerge(', hs);
check('the saved change rides in the same write as the rest of the customer', mergeAt > hs && writeAt > mergeAt);

/* Run the form half against a tiny fake DOM: the boxes must come back to how the form opened. */
const boxes = [{ value: 'Red', checked: false }, { value: 'Green', checked: false }, { value: 'Warm White', checked: true }];
const els = { editCustWireColor: { value: 'Green' }, editCustOutletTimer: { value: 'Yes' } };
const fakeDoc = {
  querySelectorAll: sel => sel.indexOf(':checked') !== -1 ? boxes.filter(b => b.checked) : boxes,
  getElementById: id => els[id] || null
};
const take = new Function('document', 'editCustLightsTicked', 'compileLightsDescription',
  lib + src.editCustTakeNextSeason + 'return editCustTakeNextSeason;')(fakeDoc, ['Red', 'Green'], c => c);
const taken = take(rec);
check('the form half returns what changed', taken.pick && taken.pick.lightsDescription === 'Warm White' &&
  taken.pick.wireColor === 'Green' && taken.pick.outletTimer === 'Yes', JSON.stringify(taken));
check('…and puts every box back the way the form opened', boxes.map(b => b.checked).join() === 'true,true,false' &&
  els.editCustWireColor.value === 'White' && els.editCustOutletTimer.value === 'No');
const takeNull = new Function('document', 'editCustLightsTicked', 'compileLightsDescription',
  lib + src.editCustTakeNextSeason + 'return editCustTakeNextSeason;')(fakeDoc, null, c => c);
check('with no record of what the form opened on, it refuses rather than guesses', takeNull(rec).refused === true);

head('Start New Season wires it in, after the customer reset');
const ssn = code.indexOf("document.getElementById('ssnRunBtn')?.addEventListener('click'");
const resetAt = code.indexOf('seasonResetAt: serverTimestamp()', ssn);
const applyAt = code.indexOf('nextSeasonApplyUpdates(a.data', ssn);
const refAt = code.indexOf('referralRotationUpdates(', ssn);
check('the changes are applied after the customer reset and before the referral links', ssn > 0 && resetAt > ssn && applyAt > resetAt && refAt > applyAt);
check('the finish line says how many were applied', /New season started — ' \+ nsLine/.test(code));
check('the dry run names them before anything is written', code.indexOf("' changes saved for next season (Warehouse") > 0);


head('[[SCH-172]] Start New Season clears last season\'s "closest to" dates, except 30 Oct – 1 Nov');
const cdSrc = ['ssnKeepClosestDate', 'ssnClosestDateUpdate', 'ssnClosestDateHouses', 'ssnClosestDateCountsText'].map(lift).join('');
check('the closest-to rules are in admin.html', /ssnClosestDateHouses/.test(cdSrc) && /ssnClosestDateCountsText/.test(cdSrc));
const CD = new Function(cdSrc + 'return {ssnKeepClosestDate, ssnClosestDateUpdate, ssnClosestDateHouses, ssnClosestDateCountsText};')();
const pressDec = new Date(2026, 11, 15);   // pressed in December, after the season
const pressAug = new Date(2027, 7, 20);    // pressed the summer before the next one
const ts = (y, m, d) => ({ toDate: () => new Date(y, m, d) });
const day = (u) => u && u.earliestInstallDate ? [u.earliestInstallDate.getFullYear(), u.earliestInstallDate.getMonth() + 1, u.earliestInstallDate.getDate()].join('-') : String(u && u.earliestInstallDate);
check('a date outside 30 Oct – 1 Nov is cleared to null', JSON.stringify(CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2026, 9, 12) }, pressDec)) === '{"earliestInstallDate":null}');
check('the day before and the day after the range are cleared too',
  CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2026, 9, 29) }, pressDec).earliestInstallDate === null &&
  CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2026, 10, 2) }, pressDec).earliestInstallDate === null);
check('30 Oct, 31 Oct and 1 Nov are kept and moved to the coming season, pressed in December',
  day(CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2026, 9, 30) }, pressDec)) === '2027-10-30' &&
  day(CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2026, 9, 31) }, pressDec)) === '2027-10-31' &&
  day(CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2026, 10, 1) }, pressDec)) === '2027-11-1');
check('…and to the same season when pressed the summer before it',
  day(CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2026, 9, 31) }, pressAug)) === '2027-10-31');
check('a kept date already in the coming season needs nothing, so a second press writes nothing',
  CD.ssnClosestDateUpdate({ earliestInstallDate: ts(2027, 9, 31) }, pressDec) === null &&
  CD.ssnClosestDateUpdate({ earliestInstallDate: new Date(2027, 9, 31) }, pressDec) === null);
check('a customer with no date is left alone', CD.ssnClosestDateUpdate({}, pressDec) === null &&
  CD.ssnClosestDateUpdate({ earliestInstallDate: null }, pressDec) === null);
const cdBook = [
  { id: 'a', data: { earliestInstallDate: ts(2026, 9, 12) } },
  { id: 'b', data: { earliestInstallDate: ts(2026, 9, 31) } },
  { id: 'c', data: {} },
  { id: 'd', data: { earliestInstallDate: ts(2026, 10, 20), rsvpStatus: 'no' } }];
check('every customer with a date is in the list, whatever their answer', CD.ssnClosestDateHouses(cdBook, pressDec).map(a => a.id).join() === 'a,b,d');
const cdText = CD.ssnClosestDateCountsText(CD.ssnClosestDateHouses(cdBook, new Date()));
check('the dry-run line counts the cleared and the kept apart', /2 customers have/.test(cdText) && /1 on 30 Oct/.test(cdText), cdText);
const cdAt = code.indexOf('ssnClosestDateUpdate(a.data, cdNow)', ssn);
check('the press clears them after the customer reset and before the referral links', cdAt > resetAt && refAt > cdAt);
check('the finish line names them', /New season started — ' \+ nsLine \+ cdLine/.test(code));
check('the dry run and the confirm both name them before anything is written',
  (code.match(/ssnClosestDateCountsText\(ssnClosestDateHouses\(null, new Date\(\)\)\)/g) || []).length === 2);

head('The tab');
check('Warehouse has the tab and its list', /data-whtab="nextseason"/.test(admin) && /id="whtab-nextseason"/.test(admin) && /id="warehouseNextSeasonList"/.test(admin));
check('the tab is drawn with the rest of the warehouse', /safeRender\('warehouseNextSeason', typeof renderWarehouseNextSeason/.test(code));
check('Remove clears only the saved change', /updateDoc\(doc\(db,'jobAddresses', custId\), \{nextSeasonChanges: null\}\)/.test(src.renderWarehouseNextSeason));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) { console.log(''); failures.forEach(f => console.log('  - ' + f)); process.exit(1); }
