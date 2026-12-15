# Highlighting Utah — System Map

Written for Addie (non-coder) by Claude Code from a full read-through of the real code. This explains how the app actually works today, not how it used to work — where this disagrees with old notes or your own memory of a feature, trust this document and flag it if something seems off.

**Kept current with every change, not regenerated occasionally** (Addie, 2026-08-26: "system map should be every time"). First written 2026-08-08; last brought up to date **2026-08-26**. ⚠ It is UPDATED rather than rewritten from scratch — a wholesale regenerate loses the hard-won detail in it and risks introducing errors into the one document written to be trusted. If a section here contradicts the code, the code is right and this is a bug in the map.

---

## 1. The lifecycle, start to finish

1. **Public quote** — a visitor fills out the quote form on the public site. It's saved to `quotes` with `status: 'new'`. No photo is attached automatically anymore (see §9).
2. **Office prices it, then sends it** — a staff member opens the quote card in Admin, fills in estimated feet and a quoted price, and sends it one of two ways. Both save a `quoteToken`, and that token is the whole of how the customer is later recognised.
   - **Send quote email** (the gold button) saves `quotedPrice` and the token, then emails the long link, `https://highlightingutah.com/#/quote-details?token=...`.
   - **Send as text instead** sends the short one, `highlightingutah.com/q/<token>` — the same page by a different address, about 40 characters shorter, which is what keeps a quote text inside one billed message. Netlify rewrites `/q/*` to the app and the app turns the path back into the same route the long link uses, so both spellings work for ever and every quote ever created already works at both.
   - ⚠ **index.html is served at THREE paths** — `/`, `/home` and `/q/<token>` — so every import in it must be **root-absolute**. `"./js/money.js"` resolved to `/q/js/money.js` under the short link, 404'd, and killed the whole module: every script on the page dead, header and footer still drawn because they are static HTML. That blank page is what a quote text delivered from 2026-08-26 until 2026-08-31, and nothing went red — the checks proved the redirect rule and the path pattern, neither of which requires the page to boot.
   - ⚠ **A quote reaches the text button without ever having been emailed**, so the text path mints the token itself (`ensureQuoteToken`) rather than assuming the email path already did. It did assume that until 2026-08-30, and the result was a link ending in a bare `/q/` — well-formed, accepted by the phone, and refused by the router, so the customer landed on the homepage instead of the quote and the office was told the text had sent, because it had. If the token cannot be saved, nothing is sent at all.
2b. **Held off the schedule while the warehouse builds (72 working hours).** Anything that newly queues a build — a re-quote topping up, a re-quote recycling and rebuilding, or a colour/wire/timer change — stamps `scheduleHoldUntil` 72 hours ahead, counting **only working days**: weekends and Thanksgiving do not tick. A Friday afternoon re-quote is schedulable Wednesday afternoon. Nothing puts that house on a crew day until the hold expires (`isHeldFromRoutes`, asked by the route builder, the leftover check and the schedule adder alike).
   - ⚠ **This is NOT the free-colour-change window.** `lightsLockedUntil` decides whether a colour change is free, and it is still 48 hours — widening it would charge the $30 less often, which is a money change nobody asked for. Two fields, two reasons: the old one is "so they can change their lights again", this one is "so the bundle exists before a crew is sent".
   - ⚠ It is set only when the build is **newly** queued. Re-saving an already-queued house must not push the hold out again, or a built house stays off the routes for ever.
   - ⭐ **A hold is a later first day now, not a disappearance** (2026-09-04, SCH-48). The schedule used to honour this by leaving the customer **off the plan altogether** — and absent-from-the-plan is how that screen says *out for the season*, so a customer waiting three days for a bundle looked exactly like one who had said no. `houseHoldFrom` turns the hold into the first **working** day after it expires and feeds that into the same `from` the install preferences already use, later-of-the-two wins. They are on the plan, counted and visible, and still cannot land on a day inside the window. The day after, not the day itself: a hold ending at two in the afternoon still covers that morning, and the crew leaves in the morning.
   - ⭐ **And the rule now reaches the six paths that never stamped it.** Only the Edit Customer save ever wrote `scheduleHoldUntil` — Add Customer, a converted quote, the portal colour change, the server re-quote, Send to warehouse and a rejoin after recycle all set `needsLightBuild` on its own, so *"isnt scheduled until 72 hours after sent to warehouse"* was true for one route in of seven. `scheduleHoldEndsMillis` derives the same 72 working hours from `lightsQueuedAt` where nothing was stamped, and **`isHeldFromRoutes` is now derived from it** rather than reading the two fields itself — one place knows about the holds, the route side asks whether it is non-zero and the schedule asks what day it lands on. ⚠ This is a real **widening** of who is held off crew routes and it is deliberate, and
**a brand-new customer is in it** — asked as its own question because it is the widening's
loudest consequence (somebody added today waits about three working days for a crew), and
answered *"keep the 72 hour hold for new customers too"* (SCH-48). ⛔ Do not add a
new-customer exemption: it is the obvious-looking kindness, and it is the case where the
bundle is least likely to exist. ⚠ An **undated** `needsLightBuild` holds nobody: treating "unknown" as "now" restarts the clock on every rebuild, which is a for-ever hold wearing a timestamp.
   - ⛔ **The gate that had no clock in it at all, removed 2026-09-04.** `customersMissingFromSeason` also carried a bare `needsLightBuild === true`. That flag is cleared by the warehouse marking a bundle made and by nothing else, so a bundle nobody got round to kept a paid-up, **confirmed** customer off the schedule for the whole season, silently. It was superseded two days after it shipped by the timed hold above and nobody removed it — two rules for one fact, and the one without a clock won. This is the bug behind SCH-48.

3. **Customer approves** — the customer opens that link (no login needed) and approves or declines. This calls the `quoteRespond` Cloud Function, which is how an unauthenticated visitor is allowed to touch the `quotes` collection at all.
   - **A link that no longer matches a quote says so.** `quoteRespond` and `portalRsvp` report a miss by *throwing*, which makes the call **reject** on the customer's end — so until 2026-08-31 every such link showed "Something went wrong", the wording meant for a server fault, and the accurate "we couldn't find your quote" line could never appear. An out-of-date link is ordinary (the quote was deleted, or re-sent), so it now says the link may be out of date and to ask for a fresh one. `portalCallFailedText` is the one place that wording lives, and all six branches ask it.
   - ⚠ **A genuine outage still reads as one.** Anything that is not a not-found keeps the generic message, and the real error is logged to the console — calling every failure a stale link would hide a real fault behind a reassuring sentence.
   - ⚠ **Approved is not the same as Ready to Convert.** That folder means approved **and** the install-details form completed, so nothing lands there half-filled. A new customer approving gets that form. An **existing member does not** — they are asked "anything changing this year?" instead — so an approved re-quote stays in **Awaiting Response** until the office presses Mark Approved. Known gap, not yet decided.
   - ⭐ **A SENT RE-QUOTE SITS ON Awaiting Response, NOT ON Re-quotes** (2026-09-17, [[QT-43]]). Addie: *"Everything on requotes that is awaiting response should go under awaiting response."* Awaiting Response is the tab the office works down — it carries the quiet-days filter, the bulk nudge and the nudge ladder — and a re-quote that has been priced and sent is in exactly that state. ⚠ **Still in exactly one folder**, which is the half of the old rule that was load-bearing: a card in two places is a job each of two people assumes the other has done. What changed is *which* folder. ⚠ **And only once it has actually gone out** — a re-quote still being written stays in **Re-quotes**, which is what that tab is for now: the ones with something left to do before they go.
   - ⛔ **AND THERE IS NO RE-QUOTES TAB AT ALL** (2026-10-16, [[QT-59]]). Addie: *"can we put requtes with regualr quotes and get rid of the requote tab?"* A re-quote files wherever its stage says, like a first quote: unpriced or unsent under **Quotes**, sent under **Awaiting Response** (QT-43 above still holds), approved under **Ready to Convert**, finished under **Closed**. The card still says which it is — the do-not-build-again box, the On file strip and the **Apply re-quote** button come from the record, not the tab. QT-01's folder is superseded; its other half, that converting a re-quote *updates* the customer, is untouched. ⚠ Build Test Customer can no longer build a test re-quote, since the tab that chose it is gone.
   - ⭐ **WAITING FOR PICTURES IS A SUB-SECTION OF QUOTES** (2026-10-15/16, [[QT-57]] → [[QT-58]]). ⛔ It shipped as a tab of its own on 2026-10-15 and Addie asked the next day for *"a sub section somewere right here"*, pointing at the strip below the stats row — so it sits there now, two sub-tabs under Quotes (**Quotes** / **Waiting for pictures**) exactly where Awaiting Response keeps **Send text**. The rest of the first ruling is unchanged and is kept below. Addie: *"in quotes can we make a section that says waiting for pictures with a place to push waiting for pictures or something shorter than that for new quotes. This is when we email for pictures of there house."* A quote card still in **Quotes** carries a **Waiting for pictures** button; pressing it stamps `waitingForPhotosAt` on the quote and the card moves under the **Waiting for pictures** sub-tab (`quoteWaitingForPictures` is the one rule the strip, the list and the card ask). **Pictures arrived — back to Quotes** clears it. ⚠ **A hand-set mark, never worked out from the record.** Nothing on a quote says an email asking for pictures went out, and most quotes arrive with no photo, so deriving it would file nearly every new quote there. The app sends no email here — the office sends it, then presses the button. ⚠ **Only while the quote is still ours to price and send.** Once it is priced and sent it is waiting on an *answer* and joins Awaiting Response; the mark stays on the record and stops deciding anything. A re-quote is never under it (she asked for this for new quotes), and Closed is still one folder. Build Test Customer builds a marked card when that sub-tab is open. Suite 65 runs the rule; Suite 113 the round trip.
   - ⭐ **QUOTES › NOT URGENT** (2026-12-07, [[QT-65]]). Addie: *"anyone who is already installed or said back next year on quotes for someone who wants to be requoted can you put them in there own subtab for now. Those are not urgent."* A third sub-tab beside **Waiting for pictures**: a re-quote still under Quotes whose customer is already installed this season (`completed`) or said Back Next Year files there, worked out each time (`quoteNotUrgent`), so it comes back to the main list by itself if that changes. Nothing is written to the quote. Once it is priced and sent it is under Awaiting Response like any other.
   - ⭐ **SENDING A QUOTE MOVES THE CARD, NOT THE OFFICE** (2026-12-08, [[QT-68]]). Addie: *"instead of going to awaiting response everytime we send email can the person we quoted move to awaiting response and not us"*. The Send button, the email box and Mark as sent used to switch the whole Quotes tab to Awaiting Response after every send. Now the card files itself there straight away and the office stays on the tab it was working in; the toast ends *Moved to Awaiting Response.* (`followQuoteToItsStage(…, {stayOnTab:true})`). Pricing, approving and archiving still follow the card, as before.
   - ⭐ **A NEW QUOTE FROM A MEMBER WHO MOVED IS FLAGGED** (2026-10-13, [[QT-51]]). The address-and-contact match cannot see somebody who moved, because the address is always new, so the card used to read *First time quote* and Convert made a second customer. A quote whose phone or email matches a customer now shows **Possible existing customer — did they move?** with each match; **It's them — address change** turns it into an address-change re-quote on that record (`existingCustomerId`, old number, feet, bins, lights), which Convert then applies to the one customer; **Not them** writes `notExistingCustomerIds` on the quote and stops asking. ⚠ It never links by itself — a shared phone lists both households.
   - ⭐ **THE SAME HOUSE TYPED TWO WAYS IS NOT A MOVE** (2026-12-09, [[QT-71]]). `quoteMatchAddress` (and its server twin) reads south/so/s as one word, likewise n/e/w, and ignores the state, so "2112 w 12190 so, Riverton, UT 84065" and "2112 W 12190 S, Riverton 84065" match and the did-they-move prompt never appears for it. A card already linked that way (`requoteSameHouse`) reads **Existing customer**, says they have not moved, starts the price box on the price on their record (`quoteLastPrice`), and applying it pre-picks Nothing for the warehouse. Edit Customer raises an address re-quote only when `addressMoved` (a different house), not for a retyped spelling.
4. **Convert to customer** — a staff member clicks "Convert to Customer" on the approved quote and is asked which way:
   - ⭐ **A QUOTE FROM OUTSIDE WHERE WE WORK IS SAID ON THE CARD** (2026-11-23, [[QT-60]]). Addie: *"can we have a boundary with a warning outside our boundary? We don't do toole, north salt lake, salem ... if it has a low percentage of houses then we probably don't do those on the regular."* Every quote card reads its town (the quote's own `city`, else off the one-line address) and compares it with the book: a town holding fewer than one in a hundred of our customers (`SERVICE_AREA_MIN_SHARE`, about ten houses) gets a red **⚠ Outside our area · Tooele** pill in the badge line and a note under the address saying how many houses we have there — *"We have no houses in Tooele"*, *"Only 5 of our 964 houses are in Salem (0.5%)"*. **It warns, it never refuses**: pricing, sending and converting all still work, because a one-off house just past the line is the office's call. The boundary is **never typed** — it is counted off `jobAddresses` on every draw, so it moves as the book does and nobody keeps a list. Nothing is said for a quote with no readable town, and nothing before the customers have loaded. ⚠ Measured on the live book the day it was built: Lehi 175 … Vineyard 10 are in; Lindon 8, West Jordan 7, Cottonwood Heights 6, Murray 5, Salem 5, Spanish Fork 4, Payson 2, Santaquin 2 and five one-house towns are out. ⚠ The public site's **Areas We Serve** list still names Salem, Payson and Santaquin — the website and this rule disagree about those three, and the website was left alone for Addie to rule on. ⭐ **AND COTTONWOOD HEIGHTS IS ALWAYS INSIDE** (2026-12-09, [[QT-70]]): Addie, *"we do cottonwood heights houses and thats not outside our area"*. It held 6 houses, under the line, so every quote from there was flagged. `serviceAreaAlwaysIn` lists towns she has named as ours and they skip the count; every other town still goes by the book. `serviceAreaKey` reads "Cottonwood Hts" (how the book spells it) and "Cottonwood Heights" as one town. Nothing is stored on a quote, so the quotes already flagged clear by themselves. Suite 436 runs the rule; Suite 5 renders the card with it.
   - **Convert automatically** — saves them there and then, using everything the quote already holds, without leaving the Quotes tab. The popup lists anything the quote is missing *before* it runs, and the result is reported in a toast (customer number, bin count, whether they reached the Warehouse, whether the $30 fee was charged, and anything still missing).
   - **Fill in manually** — opens the Add a Customer form already filled in, so the gaps can be typed in first. This is what the button used to do on its own.
   - ⭐ **THE MAP PIN IS THE HOUSE THE OFFICE MEASURED** (2026-12-07, [[QT-61]]). Addie, shown four customers whose pins were off (one 32 km away in Salt Lake): *"just keep as is. But all future quotes should be right."* Either way of converting, a quote that was measured in Measure Roof pins the new customer on the middle of the lines the office traced, instead of looking the address up a second time; a re-quote applied for somebody who moved does the same. Only when the street being saved is the quote's own street (Lane/Ln and the like count as the same); a quote nobody measured is looked up by its address as before. ⚠ The pins already on the books were deliberately **left as they are**. `quoteMeasuredSpot`; run-all Suite 443.
   - ⭐ **AN EMPTIED QUOTED PRICE BOX CLEARS THE PRICE** (2026-12-07, [[QT-62]]). Addie, on a $119 saved too early: *"How do you clear this?"* Emptying the box on the quote card now asks, then sets `quotedPrice` to null, so the quote goes back to needing a price. ⚠ Refused, with the old number put back, once the quote has been sent (by email or marked sent by hand), answered, or converted — the customer is holding that number; type a new one instead. `quotePriceClearRefusal`; run-all Suite 444.

   Both copy the same details (name, phone, colors, wire color, install timing, gate code, outlet timer, specific outlet, notes, wants-mailed-invoice, photo, contact method, the $30 set-up fee decision, and the *approved* price — never a recalculated one) and both create the `jobAddresses` document through the **same** Add Customer submit handler: automatic fills the form and submits it rather than writing its own record, so the customer number, invoice, warehouse build flag and auto-scheduling cannot drift apart from the manual path. The quote is marked `status: 'closed'` with `convertedToCustomerAt` set.

   *The light colours decide WHICH build group a house lands in, not whether it is queued at all.* Conversion still falls back to the quote's own wording when no colour boxes were ticked, so a pattern typed as free text is not lost. ⚠ **Corrected 2026-08-26:** this used to say `needsLightBuild` was set FROM `lightsDescription`. It is not, and has not been since 2026-08-21 — every new house is flagged, colours or no colours (questions map WH-17, WH-20). A house with no colours goes to the warehouse's own **Check lights** group ([[WH-41]], 2026-09-18 — it was a "Waiting on light colours" block until then); leaving it unflagged made those houses invisible instead, which was the bug. ⛔ **And its TIMER is not waiting on any of that** (2026-09-09, [[WH-26]]). Changing a timer alone queues a build — `outletTimer` is one of the three `WAREHOUSE_BUILD_FIELDS` — so a house with no colours that asked only for a timer landed in this block. The damage was that `whBuildQueueGroups` collected timers AFTER the blocked branch returned, so such a house never reached the timer list at all: the one thing it actually needed was the one thing no sheet asked for. Timers are collected first now, and the house is built like any other under a Check lights heading ([[WH-41]]; until that day it stayed blocked for the BUILD and the row said the timer could go in today). ⭐ **And then the house stopped being parked at all** (2026-09-09, [[WH-27]]) — Addie, shown the cause: *"can you fix those."* A timer change on its own now sets **`needsTimerOnly`**, the timer's own queue, instead of `needsLightBuild`. Those houses appear on the **Timers** list badged *Timer only*, with a **Timer in the bin** button to finish them, and they are in **no build group at all** — because nothing is being made up for them, so there is nothing to walk over and look up and nothing for the office to chase. ⚠ It never switches the build flag off: a real build queued for any other reason wins on its own, which is why it is a separate flag rather than a marker on the existing one. ⭐ **And turning a timer OFF is now its own job too** (2026-09-11, [[WH-34]]) — Addie: *"For people who don't want a timer anymore we need to put that in warehouse as Remove Timer."* That sentence used to read *"turning a timer off still queues a rebuild, deliberately — the timer list only ever collects Yes, so a removal routed there would vanish off every screen"*, which was true while there was nowhere for a removal to go. There is now: **`needsTimerRemoved`** and a **Remove Timer** block directly under Timers, with a **Timer taken out** button on every row. ⛔ It has to be a stored flag, and that is the one thing to protect here: *wants a timer* can be read off the record for ever (`outletTimer === 'Yes'`), so the Timers list is derived and a missed flag heals itself — but *used to want one* is readable off **nothing** the moment the save lands, because that house then looks exactly like the ~900 that never had one. If the save does not write it down, nobody is ever told and the timer stays in their bin all season. So it is written at **both** doors: the Edit Customer save and `portalSave`, since a customer switching their own timer off from their phone is the commonest way this happens. ⚠ It is taken back if they switch it on again before anybody has been to the shelf — nothing has been pulled while the flag is up — and once the warehouse presses Timer taken out the flag is already down. ⚠ The Remove Timer block is never folded into Timers: they are one walk round the same shelves and opposite instructions at the end of it. ⚠ Its Done clears the removal and **nothing else**, so a house also having a set made stays in its colour group and is still built. ⚠ A wire change, or a timer change on a house that **has** colours, is still a build exactly as before — only the colourless case is routed away. ⭐ And both timer jobs reach **paper** for the first time: a timer-only house was in no group and not blocked, so it fell through both loops of `whSheetRowsForBuild` and was on the screen but on no sheet at all. The removal row's Timer column reads **TAKE OUT**, never YES. ⚠ And a wire change, or a timer change on a house that **has** colours, is still a build exactly as before. **The five houses already sitting on that list carry no flag**, so a build row with no colours and a timer on file offers **Only needed a timer** — one press moves that house across, and *Build Them A New Set* on their record undoes it. (That button lived on the blocked row until [[WH-41]] and moved onto the build row with the houses it is for.) Only a person can make that call: nothing on the record can tell a house queued by a timer change from one converted with its colours still to come. ⚠ Do not "fix" this by dropping `outletTimer` from that field list — the timer list is derived from the build queue, so a house that stopped being queued would stop getting a timer at all.
5. **Measured Feet drives everything** — see §2, it's the single highest-leverage field in the app.
6. **Warehouse builds it** — `needsLightBuild: true` queues the house into the warehouse build list (grouped by colour pattern, bundle count from feet). It is set for **every** newly created house, by all six routes that create one — Add a Customer, quote conversion, the sheet sync, both bulk importers and the test-record builders. A house with no colours yet is queued too, and since 2026-09-18 ([[WH-41]]) it heads an ORDINARY pile named **Check lights** — with its wire beside it where the record knows one — rather than a "Waiting on light colours" block of its own. Addie: *"There should not be a Waiting on light colours section though."* Nobody is dropped either way; what went is the claim that nothing could be made until the office filled something in.

   **Light colours are REQUIRED, on both forms.** Owner's rule, 2026-08-15. The customer's own detail form has always refused to submit without one; Add a Customer now refuses too. It is the single field on that form that cannot be waved through with "add them without these" — everything else genuinely can wait (the photo gets taken next week, the price is still being agreed), but a customer with no colours is invisible to the Warehouse, because the build queue is keyed off the light description. They never reach Dad and no screen says so. Knock-on: **Convert automatically is disabled** for a quote with no colours, and says why, rather than letting you click it and get an error back — that quote has to go through **Fill in manually**, which has the colour picker on it.

   **Light colours are never free text.** Owner's rule, 2026-08-15: *"it should never have to guess because it should never be in typed format."* Every way a light description can be written is a picker — the customer's own detail form on the public site, the colour boxes on Add a Customer and Edit Customer, the colour change in the Member Portal, and **the Warehouse's own "Add to Queue" form**, whose Pattern field is a row of colour buttons: clicking a colour appends it, clicking it twice repeats it (that is how `Warm White, Red, Red, Warm White` is built), and each chip has an × to remove that position. `#whExtraPattern` survives as a *hidden* input because the rest of that form reads and writes it — everything now goes through `whSetExtraPattern()` so the chips and the saved value cannot drift apart. Two free-text boxes used to exist and both are gone: `.quoteLightsInput` on the admin quote card, and the Warehouse Pattern box. run-all.js fails if either comes back. The bulk importer is the one remaining way typed text can arrive, because it pastes a spreadsheet column. ⭐ **And on the public site the picker is tick boxes, not a hold-Ctrl list** (2026-09-12, [[OPT-10]]): both colour pickers in `index.html` — the quick quote box and Get In Touch — are nine `.color-check` pills with a swatch each. Nothing about what is submitted changed; `fd.getAll('colors')` gathers checkboxes exactly as it gathered the old `<select multiple>`, which is why Suite 329 guards the control itself.

   Records that still contain words are OLD data, from before that was true. Health Check lists them under **"Customer whose light colours are written as words"**, naming the exact part it could not read, so they get re-picked once instead of interpreted forever. That row deliberately has **no Fix button**: guessing what "red with tinsel" meant would change what the crew physically builds. The list should only ever shrink — a recently-added customer appearing on it means something has started writing free text again.

   *Grouping is deliberately forgiving about how the colours were written* (`whNormalizeLights` / `whColorsFromWords`, and an identical copy in employee.html). "Red, Green", "Green, Red", "red, green", "Red and Green", "Red & Green", "Red/Green" and "red green" are all ONE group — order, case, and the separator do not matter, and colours typed as words group with colours ticked in the boxes. Two things it will *not* do: it never merges a repeated-colour pattern into the plain set ("Red, Green, Red" stays its own build), and it never guesses at text it cannot fully read — "Red with tinsel" is left exactly as typed and keeps its own group rather than being folded in with plain Red. Wire colour is always part of the key.
7. **Route** — an install route is generated from unscheduled, geocoded customers who are IN the season, clustered geographically, and saved as a **frozen snapshot** (see §5). This flips `scheduled: true` on the customer.

   ⭐ **Who is "in the season" changed on 2026-08-26, and it is the single biggest switch in the app.** Addie: *"can we just make RSVP hardcoded to only people that RSVP either through the email, member portal or we put it in on costumer tab are they able to be scheduled for this year and invoiced."* Only somebody who has actually ANSWERED yes is routed, scheduled, built for and invoiced. **It is the rule, not a setting** — she confirmed that on 2026-08-27, and the Dashboard control that used to be able to turn it off is gone (RS-17). **It applies always**: it does not wait for the RSVP to be marked sent (RS-22). Everybody who has not answered is off the routes today, and they are listed by town with phone numbers under **Schedule › Waiting on RSVP** so an empty season is a stack of calls rather than a screen full of nothing. There used to be a third — a 14-day reply window — and she removed it: *"a house won't be a yes or no because of how long they haven't responded for. They are just unresponsive and we won't do there house unless we get a yes from them"* (questions map RS-15).

   ⚠ **What this looks like today.** The season is near-empty and refills as replies arrive. That is the rule working, not a fault. Marking the RSVP sent **moves nobody** — it changes what the waiting list SAYS about them, from *nobody has asked them* to *they have not replied*, which is a completely different phone call. The Dashboard names them too, and points at the list. It fails towards keeping people IN: anything unknown — no marker, a read that has not landed — leaves everybody in the season, because dropping somebody who wanted lights is the expensive mistake and carrying somebody who did not costs one bundle.
8. **Crew installs** — the crew works Today's Route in the Crew Portal and marks each stop Done (or Flag Issue / Didn't Get To).
9. **Nightly invoice** — every night at 7 PM Mountain, any completed-but-not-yet-invoiced house gets billed automatically (§8).
10. **Payment** — the customer pays via PayPal (in-portal) or Venmo (deep link) from the Member Portal.
    ⭐ **A card that keeps failing is said out loud** (2026-10-14). A card PayPal declines is answered inside PayPal's own card form and never reaches our server, so on 13 October a customer tried four times and the office heard about it from her email. The portal now counts payments started this visit without one going through (`paypalNoteRetry` in index.html): the second start tells them Venmo is there, the third files a Member Error naming them. One unfinished try says nothing, because about half of all orders are started and abandoned on an ordinary day. ⚠ PayPal was not down: card payments went through at 10:52 PM on the 13th and 7:54 AM on the 14th.
    ⭐ **A member's error row clears itself once their record says it went through** (2026-10-15, [[MSG-34]]). `errorSettledBy` runs in the same sweep as the fixed-fault rule: an RSVP row clears when that customer's saved answer is the one they were giving, a card-payment row when their bill shows a payment after it. Nothing else is touched.
    ⭐ **A map survives the key swap** (2026-10-14). When Google refuses the map key, `rmTryOtherMapsKey` loads Maps a second time; a map made by the first copy is not a map to the second, and adding a pin to it threw "setMap: not an instance of Map". `mapsInstanceIsCurrent` is asked before the Routes map, the overview map, the address previews and the schedule's day maps are reused, and any map from the discarded copy is built again.
    ⭐ **And an admin error carries its line** (2026-10-14). `console.error` with an Error now appends the first `admin.html:NNN` frame, the same rule unhandled promises already used, because "[HU] recalculate failed … getFullYear" reached Admin Errors with nothing saying where.
11. **RSVP "no"** — records the answer and takes them off any upcoming route. **It does NOT touch their lights** (changed 2026-09-03, RS-51). Dax: *"when they click no they move to maybe next year and only go to archive if they actually go through the process of canceling their lights in member portal."* `seasonBadgeKey` already reads a bare `no` as **Maybe Next Year**, so that is what the office sees.

    ⛔ **`needsLightRecycle` now has exactly one door: `portalSave`'s `cancel` section** — the Cancel tab a No lands them on (RS-33), where they press *Cancel My Lights*. That is the step which takes the bundle apart and returns the customer number to the pool, and it used to fire off a single tap in an email with no confirmation anywhere in front of it. A misread email cost a rebuild.

    ⚠ **THE COST, TAKEN KNOWINGLY:** a customer who says no and never cancels keeps their bin and their customer number for the season. Under the old rule that number came back to `availableCustomerNumbers` on the answer alone. Fewer numbers recycle; nothing is destroyed by mistake.

    ⚠ **AND HALF AN OWNER RULING IS REVERSED HERE, out loud.** Addie asked for the back-next-year-then-no sequence and was answered *"they belong on the recycle list, and NOT on Contact 2027 as well"*. The Contact 2027 half stands — a no still clears `maybeNextYear`. The recycle half is Dax's later call (R-024).

    ⭐ **AND IT IS ADDIE'S RULE NOW TOO** (2026-09-11, [[RS-61]]). She said it in her own words: *"they will only be a real no if they cancelled member portal."* Nothing about the rule changes — what changes is that it no longer rests on one person's call, which [[RS-55]] had flagged as unsettled. ⚠ **WHAT PROMPTED IT WAS A TEST FAKE THAT AGREED WITH THE OLD RULE:** `test/firebase-stub.js` went on writing `needsLightRecycle` on a No for eight days after the server stopped, so a browser spec asserted the reversed rule and passed. A stub that has drifted from the server is a spec proving the opposite of what the app does, and nothing goes red. ⚠ **AND AN OWED RECYCLE STILL SURVIVES A No** — somebody who cancelled properly and then answers the RSVP again keeps the collection the warehouse is queued for. Both halves now have a browser test.

    ⭐ **AND SOMEBODY IS TOLD, AND THEN ASKED WHY** (2026-09-11, RS-59 and RS-60). A decline used to write **nothing to the Inbox at all** — the record changed, they came off every route and their referral was clawed back, in silence, on the most consequential answer in the season. `portalRsvp` now raises a note under **RSVP — Not This Year** or **RSVP — Back Next Year**, and those two strings are the folders the Inbox files them into, under a **No RSVPs** section of its own. On the TRANSITION only, and best-effort: their answer is already written by that line.

    ⭐ **THE REASON IS OPTIONAL AND IT PICKS THE FOLDER.** Addie: *"okay i need it to be optional choice"*, then *"Should be Moved, Finances, etc."* The portal offers **Moved · Finances · Doing it ourselves · Another company · Not decorating · Other** — one list (`RSVP_DECLINE_REASONS`) held identically in `index.html`, `functions/index.js` and `admin.html`, because these strings are **folder names** and one character apart files a real answer where nobody is looking.
    - ⛔ **The answer is recorded FIRST and the reason asked afterwards.** It is a second call for exactly that reason and it writes no `rsvpStatus` of its own — somebody who closes the tab on the picker has still declined, and a stale retry cannot overwrite a newer decision.
    - ⛔ **`Other` carries their own words, and those words never name a folder.** The reason picked is held to the list and names the folder; the typed note is stored beside it and appended to the note the office reads. This is a public callable: a folder named by whatever a stranger typed is both a mess and a way in.
    - ⭐ **`Moved` can undo the no.** Addie: *"Moved should also give option change address which will keep them and confrim them for that year along with send them to requotes."* The button opens the existing move form (QT-35); the move it sends is marked `fromDecline`, and the server puts them back in the season through `seasonYesUpdates` — never a hand-written yes, which would leave them confirmed AND queued for recycling. ⛔ **Both conditions**: the browser says where the request came from, but the RECORD has to say they actually declined, or a flag from a public callable would confirm anybody.
    - ⚠ **Where it appears.** One block, MOVED into whichever panel is open — a decline from the email link lands on **Cancel** (RS-33) while the in-portal Yes/No buttons are on **Changes**. Built on one of them it was invisible to half the people it is for, and a browser is the only thing that found that.
    - ⚠ **And the block above it had been lying.** The portal opened from an RSVP link renders from the **invoice** record, which carries no `rsvpStatus`, so *"Are you having lights this season?"* answered *"You haven't told us yet."* to somebody who had answered a second earlier. The answer this visit recorded is remembered and wins; `portalRsvp` also returns any reason already on file, so a later visit is not asked again.

   ⭐ **WHERE THE THREE RSVP EMAIL BUTTONS LAND** (corrected 2026-08-31). The buttons are built by `applyEmailTokens` in `admin.html` — `{{rsvp_yes_button}}`, `{{rsvp_no_button}}`, `{{rsvp_back_button}}` — and each one carries the customer's own portal token:

   | Button | Link | Answer saved | What the customer sees |
   |---|---|---|---|
   | **Yes** | `#/payment?token=…&rsvp=yes` | `yes` | **Their member portal opens by itself**, with the gate-code question as a pop-up over it — no confirmation screen, no button to press (RS-33, RS-35) |
   | **No** | `#/payment?token=…&rsvp=no` | `no` | recorded, then **straight into the member portal** on the Cancel tab (RS-33) |
   | **Back Next Year** | `#/?token=…&rsvp=back` | `backnextyear` | a **pop-up card** — "We look forward to seeing you next year!" (RS-34) |

   ⭐ **PAYING THIS SEASON IS A YES** (2026-09-24, [[RS-77]]). Addie: *"if they paid this season it should approve there quote"*. Every time an invoice changes, `approvePaidThisSeason` finds anybody who has paid money toward this season (deposit beyond any carried debt) and has not answered, and records a dated **Yes** for them, noted in the activity log. They then read Confirmed, drop off the pending lists and RSVP sends, and go on the schedule. A payment that only clears **last season's** debt is not a yes and still raises the *Paid Last Season — Still Needs to RSVP* note. An answer already given — Yes, No, Back Next Year — is never overruled. This replaces [[RS-40]]'s "money is not consent" for this season's money. Nobody already emailed the RSVP is sent it again ([[EM-04]]). ⚠ **And Unanswered is pending, not answered** — it had been read as an answer in five places, which dropped those customers from the RSVP plan, the text list, the link sheet and the pending phone numbers; `rsvpHasAnswered` fixes all five, and the server's gate matches.

   ⭐ **BACK IN WHICH YEAR** (2026-09-24, [[RS-76]]). Edit Customer shows a **Back in which year?** box whenever the RSVP dropdown says Back Next Year, for missionaries and anybody away more than one season. It is stored as `backInYear`, and the badge on All Customers reads **Back in 2028** instead of Back Next Year. Nothing else reads it until that year: they stay out of the season, off the bill and unasked, exactly as Back Next Year always has. When that year comes, **Move everyone to Unanswered** clears their Back Next Year badge along with the answer, so they are pending like everybody else and get the RSVP; its confirm names them first. ⭐ **The default is the next year** (2026-09-25, [[RS-79]]): with no year picked, they are back the year after they said Back Next Year (from `maybeNextYearAt`, else `rsvpRespondedAt`), and the box opens on next year. Only a record with no date at all has no year.

   ⭐ **AND BY TEXT IT IS ONE LINK, NOT THREE** (2026-09-21, [[RS-63]]). Addie: *"We need to send
   out a text message RSVP which means we need one link which will take people to a page that says
   Yes, Back Next year and No."* A text message is plain characters — it cannot hide an address
   behind a word — so the three buttons above have nowhere to go. The text carries **one** address
   and the **page** carries the three answers.

   | | Link | What opens |
   |---|---|---|
   | **The text** | `highlightingutah.com/a/<token>` | one page asking *"Are you having lights this season?"* with **Yes**, **Back Next Year** and **No** on it |

   - **It answers nothing itself.** Each button hands straight to the function the matching email
     button already uses — `handleRsvpLink` for yes and no, `handleBackNextYear` for back — so a
     texted answer and an emailed one are the same write, the same gate-code pop-up, the same
     decline-reason picker and the same failure message. There is no second opinion about what a
     no does.
   - **`/a/` is a Netlify rewrite**, exactly like `/q/` and `/r/`: the bit after it IS the portal
     token, so there is no lookup table. It is in `_redirects`, `_headers` (no-cache) and
     robots.txt (Disallow) — the token is the whole of the credential in that customer's text.
   - **The link names no answer**, and that is what makes it safe to send. `rsvp=yes` is something
     a mail scanner can submit — it did, for two customers on work addresses at 3:42am. `rsvp=ask`
     names nothing, so opening the page leaves no answer behind. The tap on one of the three
     buttons is the human action, so there is no second "are you sure?" step on this route.
   - **The referral offer is NOT in the text, and that is deliberate** ([[REF-43]]). The
     message runs 129–143 characters and a second address takes it past 160, so the text
     would arrive as two — and two links in front of somebody with one question to answer
     is what the one-link design exists to avoid. They still get the offer:
     **Back Next Year** is shown their own link on the answer page, and **Yes** or **No**
     lands them in the member portal where Refer a Friend is a tab. The $25 comes off
     **next** season for anybody sitting this one out — [[REF-23]] — which is why the
     card says "next season" where the email says "this season".
     ⚠ The card draws nothing at all when there is no token: a share box holding half an
     address is worse than no offer ([[REF-21]]).
   - **Where the office gets it:** Automation Emails › RSVP › *Text the RSVP*, then
     **Find who still has to answer**.
   - **It lists everyone who has not responded** ([[RS-64]]), not only the people with
     no email. Those are badged **No email** and sorted to the top, because for them
     the RSVP email cannot reach them at all and this list is the only thing that will
     ever ask; tick the box to narrow to just those. Anyone who has already answered,
     anyone in their first year, and anyone with no phone number is left out.
   - ⚠ **Each link is that customer's own.** It carries their token, which is what signs
     them in and records the answer against them — so there is no single address that
     works for everybody, and one press of **Copy all … for texting** gives one line per
     person, phone first, tab-separated for a spreadsheet.
   - **And it can go in an email too** ([[RS-66]]). In Automation Emails → Templates the
     insert list now offers **All three answers on one page** as a plain URL
     (`{{rsvp_link}}`) or a button (`{{rsvp_button}}`) — one *Answer here* instead of the
     three separate Yes / No / Back Next Year buttons. It opens the same page the text
     link does.
     ⚠ Unlike the three buttons, this address names no answer, so a mail scanner that
     opens every link in a message cannot answer on the customer's behalf.
   - **Each row has two buttons** ([[RS-65]]): **Copy link** gives you just the address,
     shown in a box on the row so you can read it out or check it; **Copy their text**
     gives the whole message ready to paste into Google Voice.
     ⚠ The link does not exist until you press — that press is what creates and saves
     that customer's token, which is why the address cannot simply be printed against
     every name on the list.
   - ⚠ Somebody who replied **STOP** is still shown, with a warning in place of the
     button, and is never included in the bulk copy.
   - **What the text SAYS is a template she edits** ([[EM-23]]). The card has a
     **What the text says** picker listing the real email templates, and **Make one I
     can edit** creates *RSVP Text* in the Text Messages folder holding the wording
     that has been going out — so the first thing she opens is the message itself,
     and an edit is an edit rather than a rewrite. The preview under it is the real
     message, built by the same rule the Copy buttons use.
     ⚠ A text can carry only **their name** and **the one link**. Every other token an
     email template holds — the three answer buttons, the referral button, the photo —
     is a thing on a page, so it is removed and the card says how many were dropped.
     ⚠ The grey line counts characters for the **longest name on the list**, because
     that is the person the send breaks for, and warns in red past 160 — a template
     she can edit is how a message quietly starts being billed as two.
     ⚠ If the template is renamed or deleted the built-in wording goes out and the
     card SAYS so; it never refuses. But if the template list simply has not loaded
     yet, the Copy buttons **wait** rather than falling back — that is the one case
     where falling back would send the wrong wording to several hundred people with
     nothing anywhere saying so.
     **If the text says the wrong thing:** Automation Emails › Templates › the
     template named in the grey note under the picker.

     Who is on that list has not changed: customers with no email, who have not really answered,
     and not in their first year. **There is no Twilio** — the office copies the number and the
     message and sends it from Google Voice ([[QT-48]]).
   - **It replaced a portal link**, and the old reasoning was right rather than wrong:
     `#/payment?token=…` signs them in and the first block on the portal does ask the question. But
     the portal draws the whole account first, so on a phone the thing we texted them about is
     below the fold. It is also 14 characters shorter, which matters when the whole message is held
     to one 160-character segment.

   ⚠ **AND THE TOKEN IN THOSE LINKS MUST HAVE BEEN SAVED FIRST** (2026-09-11). `ensureToken` mints one for a record that has none and writes it to `jobAddresses`. It used to swallow a failed write and return the fresh token anyway, commented *"worst case they get a fresh one next visit"* — but the token **is** the link, `findByToken` looks for exactly that string, and there is no next visit: one lost write is a link that can NEVER work for as long as that email sits in their inbox, and the customer is told we cannot find their account. The catch logged **nothing**, so the one failure that silently poisons an outgoing email left no trace to find it by. It now logs an error, **re-reads** the record in case another writer won the race (the nightly batch and a `portalLookup` can both reach a token-less record within a second of each other, and the loser must send the WINNER's token), and returns **empty** rather than a token that cannot resolve — which all three callers already spell for, so the button lands on the ordinary sign-in page instead of on an apology.

   ⭐ **A YES ENDS IN THE PORTAL, NOT ON A QUESTION** (changed 2026-09-01, RS-33). Dax: the RSVP buttons
   *"dont do anythng we need but it needs to change the customers badge and it should also automatically
   send the customer to their member portal."* The badge half was already working and was checked before
   anything was built — all three buttons call `portalRsvp`, `seasonBadgeKey` derives the badge from
   `rsvpStatus`, and two live customers read *RSVP: Yes — CONFIRMED*. What changed is the routing:
   `showChangesQuestion` ("You're confirmed! Do you want to make any changes?", with the portal behind a
   button) is replaced by `openPortalAfterYes`, which tears the card down and calls `loadPortalByToken`.

   - ⛔ **THE ARREARS HOLD IS RAISED BY THE RENDER AND IS NOBODY ELSE'S JOB** (2026-09-03). It used to be the
     gate-code dialog's `thenFn`, and the render only raised it when no caller had supplied an `onPortalReady`
     — a **payment rule behind a cosmetic dialog**. Narrowing the gate question (RS-44) came within one line of
     switching it off, and the `else` had already left the post-payment re-render with no hold at all, so a
     customer who paid part of what they owed landed in a locked portal with nothing saying why.
     `renderCustomerInvoicePage` now calls `showArrearsLockIfHeld()` unconditionally, and that function **waits
     for the gate question to close** rather than being called back by it — same ordering, no chain. Do not pass
     it in as anybody's callback again; run-all Suite 291 fails if you do.
   - ⚠ **Only a customer who ALREADY has a gate code is asked** (2026-09-02, RS-44). Dax: *"only applys to
     people that already have a gate code in the system so not everyone is seeing it."* The value is catching a
     code that went stale over the summer before a crew is stood at a locked gate; asking the majority, who have
     no gate at all, was a toll on the way into their own portal. `showRsvpGateCodeStep` returns before drawing
     anything when there is no code on file — **and still calls `thenFn`**, because that is what raises the
     arrears pop-up behind it. The entry box is now reached only by *It has changed*, which makes RS-32's
     contrast fix load-bearing rather than cosmetic.
   - ⚠ **The gate-code question stays, and since 2026-09-02 it is not in between at all** (RS-35). Dax:
     *"gate codes change so make sure it asks if theres a gate code"* — RS-29 reaffirmed, not reversed, and
     since narrowed to customers who already have one (RS-44) —
     then *"after they answer the gate code question it should just put them into their member portal"*
     and *"make it so the gate code question is just a pop up in the member portal but keep the buttons
     exactly as is instead of an entire page."* So the portal loads first and the question arrives **on
     top of it**, in `#rsvpGateCodeModal`. The buttons, their ids and their wording did not change; the
     frame around them did. `renderCustomerInvoicePage` calls `opts.onPortalReady` as the last line of a
     successful render, and that is the only thing that opens the dialog — every early return (deactivated,
     wrong last name, no invoice) is somebody who did not get in, so the question can never float over an
     error message. Escape and the backdrop close it and write nothing.
   - ⚠ **Yes only.** No still gets its message before the Cancel tab — Addie's 2026-08-19 ruling, *"put a
     message in front of it first so they know why they've landed there"* — and Back Next Year is untouched.
   - ⚠ **The debt sentence moved rather than being dropped.** The removed screen told a debtor we could not
     book them; that line is now on the portal's own *"<year> season — still owing"* card, where it is true
     whenever they open the page instead of only just after an RSVP.
   - ⚠ **The second answer used to be invisible, and that hid a dead end** (fixed
     2026-09-01, RS-32). `.btn-outline` is the DARK hero's button — white text on a
     35%-white border — so on these light cards it rendered white-on-white. On a
     customer who already has a gate code the answers are *Yes, that's right* and
     ***It has changed***, and that second one is the only route to the entry box, so
     while it could not be seen a changed gate code could not be reported at all. The
     No path's *That's all, thanks* was the same. The three cards now override the
     class by id; `test/rsvp-gate-code.spec.js` measures the real computed contrast,
     because jsdom applies no stylesheet and cannot see a colour.
   - ⚠ **And minimal mode ends there by design.** `openPortalAfterYes` removes `rsvp-minimal`/`rsvp-back`,
     exactly as the old *Take Me to My Portal* button did — a receipt is right for a card, wrong for an
     account page. The no and back-next-year paths still end on the receipt.
   - ⭐ **AND A NO IS ASKED WHY, ONCE IT IS IN** (2026-09-11, [[RS-60]]). The optional reason picker is
     drawn only for a record that already says no or back next year and has not answered it — which is
     what makes it optional rather than a step. ⚠ **It follows them between tabs**: a decline from the
     email link lands on **Cancel**, the in-portal Yes/No buttons are on **Changes**, and there is ONE
     block moved into whichever panel is open rather than a copy on each. ⚠ **And the RSVP block reads
     the answer this visit recorded** (`portalRsvpStatusOf`), because on the link route the page renders
     from the INVOICE record — thirteen fields, no RSVP among them — so it had been saying *"You haven't
     told us yet."* to somebody who had answered a second earlier, and the picker keyed off the same
     blank. Every source check passed the whole time; a browser is what found it.
     ⚠ **AND IT NOW SITS BEHIND THE TAP** ([[RS-57]], the same day and from another branch).
     The link no longer answers on open, so the answer this visit recorded is the one the
     TAP recorded — which is exactly where the picker should appear, and it is why every
     browser spec that opens an RSVP link taps through `tapRsvpConfirm` first.

   ⭐ **AND SOMEBODY WHO OWES FOR LAST SEASON IS HELD BEFORE ANY OF IT** (2026-09-02, RS-36). Dax:
   *"make sure it forces them to pay for their last year lights before they can do anything and before
   anything goes into the system."* Three things hold it, and the screen is the weakest:

   | | What it does | Why it is that one |
   |---|---|---|
   | **The pop-up** | `#arrearsLockModal` — the amount, *"we can't put you on this season's schedule until it is paid in full"*, and one button that lands them on the pay buttons | No close, no Escape, no backdrop click, unlike every other dialog here. It comes **after** the gate code, and back on every visit until it clears |
   | **The tabs** | Information, Sides, Light Colors and Changes are disabled | Payment, **Contact** and **Cancel** stay open — see below |
   | **`portalSave`** | refuses the write, before it reads a single field | The callable is public; a hidden tab is not a lock. This is the half that makes *"before anything goes into the system"* true |

   - ⚠ **The RSVP answer is never held.** It is recorded before the portal loads (RS-33), and a customer who
     owes is exactly the one whose yes or no the office most needs.
   - ⚠ **Cancelling is never held.** Somebody trying to leave must not be told to pay first, or they stop
     replying and Addie never learns why. `portalSave` exempts `section === 'cancel'` by name.
   - ⚠ **Contact stays open** because the card itself says to ring if the figure looks wrong; a locked dispute
     route turns a disagreement into silence.
   - ⚠ **The gate code still saves** for anybody it is asked of, because it is asked first — and since 2026-09-02 (RS-44) it is asked only of somebody who already has one on file.
   - ⚠ **It fails open** — an unreadable invoice answers nought and nobody is held, the opposite direction to
     the season hold. A change slipping through costs a form field; a customer locked out of their own account
     costs a phone call.
   - ⚠ **A carried line that has been PAID does not hold anybody.** The note stays on the invoice for ever;
     what decides it is `arrearsOutstanding`, the server's figure, never a fourth copy of the maths.

   ⛔ **AND THE CHASE FOR THAT MONEY IS BUILT BUT SWITCHED OFF** (2026-09-02, RS-39). Dax asked for the
   unpaid-last-season email to send itself. `sendArrearsRsvpEmails` runs daily at 10:00 AM and returns
   immediately unless `settings/arrearsRsvpAutomation.enabled` is true — an absent document is **off**, which
   is the shipped state, because MON-34 is Addie's standing ruling that she would send these herself. Her
   sentence is printed on the card beside the switch. **Admin › Invoices › Unpaid Last Season** holds the
   switch and a *Send Once, Now* button that runs the same batch without turning anything on.

   ⚠ **AND ON 2026-09-07 IT WAS SWITCHED ON** (RS-55). Dax: *"turn the first one on."* The shipped state is
   still off — this is a value in Firestore, not a code change — but `settings/arrearsRsvpAutomation.enabled`
   now reads `true` in production, so the 10:00 America/Denver run sends for real, daily. **It reverses
   MON-34, which is Addie's and is deliberately left Standing**; the card beside the switch says as much
   ("worth a word with her first"). At the moment it was turned on the batch resolved to **19 customers,
   $7,487.04, all 2025 arrears** — the rest skipping as owing nothing (929), already answered (5), no email
   (2), or the test record (1). ⚠ Anyone reading this because a customer was chased twice wants
   `arrearsRsvpEmailAt`, not the schedule: the switch decides whether it runs, that stamp decides who it
   reaches. And a one-time send never needed the switch at all — *Send Once, Now* was always there.

   - **Who it writes to:** owes for a previous season **and has never answered the RSVP**. Not a no, not a
     back-next-year (RS-30 — they have answered), and not a yes (the template asks whether they want lights,
     which to somebody who already said so reads as us losing their answer).
   - **Once per customer per season**, via `arrearsRsvpEmailAt`, cleared by Start New Season — and stamped
     only *after* the send succeeds, so a refused send does not silently drop them for the year.
   - **No figure in the email.** There is no token for the carried balance and `{{amount_due}}` means this
     year's install price (RS-37), so the buttons carry their portal token and the portal shows the figure.
     ⚠ **What that forbids is an INVENTED figure, not the `$` sign.** The shipped body carries the referral
     offer, which is a fixed $25 on every email and cannot be mistaken for a balance; the check asserts that
     every dollar figure in the body IS that constant. It used to assert no `$` at all, which was true of the
     test fixture and never of the real template — a check that held for the harness and not for production.
   - The **test record carries Addie's own phone**, so it is skipped by flag and by name-and-number both.

   ⭐ **THE TWO RSVP EMAILS SPLIT THE BOOK BETWEEN THEM** (2026-09-07, REF-16). Dax: *"both emails will be
   sent seperately but at the same time."* ⚠ **The overlap was real and silent.** This batch writes to
   somebody who owes AND has not answered; the standard RSVP's audience is returning customers who have not
   answered — the same people plus everybody else. Sent on different days the stagger hid it; sent together,
   every customer carrying a balance gets two emails within a minute, one of which says nothing about the
   balance and hands them a Yes button that cannot put them on the schedule.
   - **Choosing the template now picks its half.** The Not Paid RSVP sets the *Paid last year* filter to
     Unpaid; any other RSVP template sets it to Paid. Together they are the whole book exactly once.
   - ⚠ **A default, not a lock** — the same standing the *New vs returning* filter beside it has (RS-07).
     She can set it back to All; what she cannot do is arrive at the overlap without choosing it.
   - ⚠ It leans on `etFilterPaidLast`, repointed on 2026-09-05 to read the **live** arrears rather than a
     snapshot nobody writes. That fix is the only reason this filter can be trusted to carry the split.
   - **And it drops anyone who has already answered** (2026-09-07, RS-54). Dax: *"exclude people who are
     confrmed."* Choosing either RSVP template also sets the *RSVP* filter to **Not answered yet**.
     ⚠ **This was the last of the three send paths to do it**, which is why it survived so long: the nightly
     chase skips on `if (answered) continue;` in `runArrearsRsvpBatch`, and *Send the whole RSVP* skips on
     `effectiveRsvpStatus(d)` in `rsvpWholePlan`, so only Preview & Send — the one path driven by hand —
     re-asked the people who had already replied. Three paths asking one question of different books is the
     same failure shape as two senders over one book, and it reads to a customer as the office losing their
     answer. ⚠ **`pending` is not `blank`**: `etRsvpAnswered` counts the literal status `unanswered` as
     still unanswered, so that customer stays in the audience — they have not answered, they have only been
     asked. A default, not a lock, like the two filters beside it, and the count line names itself.

   ⭐ **AND WHEN THEY PAY, EVERYTHING MOVES — INCLUDING THE OFFICE SCREEN** (2026-09-02, RS-40). Every
   figure on an All Customers row is derived live from the invoice, so a portal payment already cleared the
   *Unpaid 2025* tag, moved the bill Unpaid → Partial → Paid in Full, and moved a yes-sayer from **On hold**
   to **Confirmed**. What was missing was the repaint: the invoices listener drew the invoice list, the
   routes, the takedowns and the dashboard, and not All Customers — so the row stayed stale until somebody
   navigated away and back. It repaints now.

   - ⚠ **Money is not consent.** Somebody who pays and has never answered stays **Pending**, whether they
     paid last season's carry or this year's bill in full. A bare stored `yes` with no `rsvpRespondedAt`
     behind it does not count either (RS-19). Confirmed would send a crew to a house nobody asked for.
   - ⭐ **So the question is asked the moment the payment lands** — `#rsvpAskModal` over their own portal,
     three answers, wired through the page's existing `data-portalrsvp` handler rather than a second copy.
     It closes, unlike the arrears lock: that one withholds something until they pay, this is asked of
     somebody who just did.
   - ⭐ **The backstop is the System note**, widened past RS-30: any customer with money in and no answer
     raises one, not only somebody who cleared an old debt. A no or a back next year still raises nothing.
   - ⚠ **`rsvpRespondedAt` is now sent to the portal.** Three server paths wrote it and nobody sent it, so
     the browser could not tell a real yes from an imported one — the new question would have been put to
     customers who had already answered. `portal-fields.test.js` caught it.

   ⚠ **A PREBUILT TEMPLATE THAT EXISTS BUT IS EMPTY IS FILLED IN** (2026-09-02, RS-41). The one-time top-up
   skipped any template whose NAME was already there — so a shell somebody had made by hand stayed blank and
   would have sent an empty email, with the seed record saying the job was done. It now patches blank fields
   (body, subject, linkedTokens) on any prebuilt-named template, never replaces written words, and is
   deliberately not gated on that seed record: the fault is only visible after the name has been recorded as
   handled.

   ⚠ **THE SIDES TAB HAD NEVER OPENED** (fixed 2026-09-02, RS-38). `sides` was missing from `PORTAL_TAB_NAMES`,
   so clicking it hid the other six panels and showed none — a blank card under the tab strip. Found while
   building the hold above; nobody had reported it. Every `data-tab` on the page must now appear in that list.

   All three are a **receipt, not the website**: the header, footer and hero come off, and nothing else is reachable from the page. That is `body.rsvp-minimal`, which force-shows `#page-payment` (holding `#rsvpConfirmCard`) for the first two, plus the modifier `body.rsvp-minimal.rsvp-back`, which force-shows `#page-home` (holding `#backNextYearConfirm`) for the third.

   ⚠ **AND THAT IS WHY THE GATE-CODE DIALOG IS NOT INSIDE `#rsvpConfirmCard`.** Both answers now leave that
   card within a moment, so a dialog nested in it would be torn down by the very step that opens it. It sits
   at the top level of the payment page instead, `position:fixed` with a dimmed backdrop over everything —
   including the portal's `position:fixed` phone tab bar, which is the one thing on the page that could
   otherwise be tapped straight through it.

   ⚠ **ONE CLASS USED TO SERVE BOTH CARDS AND SHOWED BOTH PAGES** (fixed 2026-09-01). Addie, over a screenshot of a bare *"One moment…"*: *"this is what happens when I open up Yes or No, but back next year seems to be working"* — and that sentence is the whole diagnosis. The two answers land on **different cards in different pages**, and `body.rsvp-minimal` force-showed *both*. So a Yes or a No opened with the Back Next Year card sitting above it, still holding the **static `One moment…` from the markup** that only `handleBackNextYear` ever rewrites. The real confirmation rendered perfectly, below the fold, under a dead card.
   - ⚠ **It looked like a hang and was not.** The answer was recorded, the message was built, and the customer stared at *"One moment…"* for ever — the same shape as the bug this class was *introduced* to fix, which is how it hid inside the fix.
   - ⚠ **Back Next Year was leaking too**, and it was only invisible because the right message happened to be on top: that route left `#page-payment` open underneath, so the **sign-in form sat below the goodbye**.
   - ⚠ **The specs asserted what the right card said, and never that no other card was on screen.** That is the gap; `test/rsvp-link.spec.js` now checks each route shows exactly one card and leaves no visible *"One moment"* anywhere. Four sabotages red-checked, including the original bug put back verbatim.

   ⚠ **AND THE OFFICE'S OWN DROPDOWN WAS BEING OVERRULED** (fixed 2026-09-02). Addie: *"RSVP still says yes even though I just tried to update it."* Two controls described one state — a *This Season* **Back Next Year radio** and the **RSVP dropdown** — and the save read an unticked radio as *"the office is bringing them back in"*, so it cleared `rsvpStatus` to blank. Her customer already carried the flag from earlier testing, so choosing Back Next Year blanked the answer — and a blank on a quote-converted customer reads as **Yes** (`audienceNeverAsked`). She set an answer and the save stored its opposite.

   ⭐ **AND THE SECOND CONTROL IS NOW GONE, WHICH IS THE REAL FIX** (RS-43). Addie, the next day: *"I don't understand why this is seperate. It should not have two seperate RSVP spots in costumer."* The radio pair is removed and **`#editCustRsvp` is the only control for this state**; `seasonMaybeChosen` is derived from it alone.
   - ⚠ **Nothing went with it.** The dropdown carries five states against the radio's two, and picking Back Next Year there already did everything the radio did — the flag, the timestamp, off the build queue, off the schedule, off any upcoming route. The radio could not express **No**, **Unanswered** or **Pending** at all.
   - ⚠ **The first fix went with it too, on purpose.** That one compared the dropdown against the **stored** value so a fresh choice could be told from a stale one — needed only while a second control could contradict it. Kept, it would now be **actively wrong**: an ordinary re-save of a Back Next Year customer changes nothing, so it computes false and strips the flag off somebody nobody touched.
   - ⚠ **The stale-dropdown rescue is deleted, not left standing.** It could only fire while two controls could disagree, so it had become dead code that still read as a live rule — and restoring it beside a single control would blank the RSVP of everybody the office brings back in.
   - ⚠ **The check that proved the radio pair existed now proves no second control has returned.** Repointed, never deleted: the state still has to be settable by hand and still has to be loaded when the form opens — only the control changed. `setCustomerSeason` and this save now write the flag and the status together, so they cannot drift.

   ⚠ **THE OFFICE SPOKE THREE VOCABULARIES FOR THREE ANSWERS** (RS-42). The customer presses **Yes / Back Next Year / No**. The office row said *Maybe Next Year* (the **quote's** word), the season chip said *Pending*, and the dropdown said *"No — Skip This Year"* — which is why Addie read it and said *"I noticed there isn't a no"*. All three now match the email. ⚠ **The quote flow keeps Maybe Next Year** — its `approvalStatus`, its response buttons and the Quote Maybe Next Year Follow-up template are untouched. ⚠ **Pending and Unanswered keep their tails** because they are not answers and have no button: they say who has been *asked*.

   ⚠ **TWO PILLS ON ONE ROW WERE USING ONE WORD FOR TWO QUESTIONS** (renamed 2026-09-02). Addie: *"Says yes in one spot but pending in the other."* Both were correct. The **RSVP pill** answers *have they approved* — Yes, because converting from a quote **is** the approval (the *Approved — new this year* badge). The **season pill** answers *are they in the season* — no, because they were blocked by owing $200 from 2025, which the same row spells out underneath. But that pill said **"Pending"**, which is the RSVP vocabulary for *nobody has answered*, so a customer who had approved sat under a chip stating in the other column's own language that they had not. It says **On hold** now.
   - ⚠ **The key is still `pending`.** Only the word changed: `r.badge` is what the season filter matches on and the dropdown's option values are `confirmed`/`pending`/`maybe`, so renaming the key would silently break that filter. The filter's own label already read *"blocked by a rule"* — the chip now agrees with it.
   - ⚠ **A guard stops the collision coming back**: the season cell's chips are read out of the row builder and compared against every word `rsvpStatusLabel` can produce. *Maybe Next Year* is the one deliberate overlap and is excluded by name — it is the same state in both columns, said the same way on purpose.

   ⭐ **AND ON 2026-09-03 THE SECOND PILL WENT ENTIRELY.** Addie, highlighting *"RSVP: Pending"* and *"ON HOLD"* on one row: *"we have two badges or stamps for RSVP we only need the yellow one."* Renaming one of them (above) had not been enough — two pills answering the same question in two vocabularies is unreadable whatever they are called. **The RSVP pill is gone from the All Customers row.** The season badge (Confirmed / On hold / Back Next Year) carries the answer and the hold line under it says *why* — "they said no", "no RSVP yet", "owes $X from 2025" — so a customer who declined still reads **On hold + they said no**.
   - ⭐ **AND ON 2026-11-01 THE REASON WENT UNDER THE BADGE TOO** (`onHoldReason`). Dax: *"there are people who are confirmed not on schedule or warehouse."* Checked live that day: every Confirmed customer was on a day or already hung; what he was reading were the ~290 **On hold** rows held only for not replying, whose tooltip claimed a reason "beside it" that was not there. The badge now carries **No RSVP reply yet** or **Set on Recycle** (the Unpaid pill already covers money), and the tooltip names the Schedule tab that lists them. Display only — `seasonBadgeKey` still decides the badge.
   - ⚠ **The Unpaid 2025 pill stays.** It was removed in a first pass and put back: it answers *what do they owe*, not *have they replied*, and the two RSVP stamps were what she pointed at.
   - ⭐ **AND THE ROW'S SEASON TOGGLE WENT WITH IT.** Addie: *"I don't know why it shows maybe next year underneath. We can just switch this inside there costumer."* Changing an RSVP now happens in **one place** — Edit Customer's RSVP control — so the list and the form cannot write different answers.
     - ⚠ **Checked before removing it**, because the button did more than set a flag: it called `setCustomerSeason`, which also takes them off upcoming routes. The Edit Customer save does the same on the same transition (`seasonMaybeChosen && !item.data.maybeNextYear`, then `removeCustomerFromUpcomingRoutes`), so **nothing is stranded on a route** by it going.
     - ⚠ **The `maybe` branch lost its Confirm button too**, deliberately — it is the same switch pointing the other way, and leaving one direction on the row would mean somebody can be put out of the season from the list but must be brought back through the form.
     - ⚠ **Confirming still does NOT put anyone back on a route.** That rule survives the button: rebuilding a route behind the office is a worse surprise than re-adding one stop by hand.

   ⚠ **AND THE OFFICE'S OWN BADGE READ AS PENDING** (fixed 2026-09-02). Addie: *"it says pending for RSVP"*, over a card carrying the Maybe Next Year badge. `effectiveRsvpStatus` had `|| dd.maybeNextYear` inside its test and then `return said` — so for a badged customer with no reply of their own it handed back `''`, the very value the line existed to overrule. The office had recorded an answer and every screen called them Pending.
   - ⚠ **It changed no season behaviour, which is why it survived so long.** `isOutForSeason` and `seasonHold` read `maybeNextYear` **directly**, so those customers were correctly off every route the whole time. Only the words were wrong — on the card, the Dashboard counts, and *Owes from last year*.
   - ⚠ **It does not touch who gets the RSVP email.** That audience is `etRsvpAnswered`, which reads the stored `rsvpStatus` and never this function. Checked before changing it, because the RSVP is the one send that has to reach everybody.
   - ⚠ **An existing check asserted the broken behaviour** (`=== ''`) while its own sentence said the real rule — that a bare yes must never come out as an *approval*. Repointed to that intent rather than deleted, and the ordering it was named for is now asserted separately.

   ⚠ **AND NOTHING CHECKED WHAT A BUTTON LEAVES ON THE RECORD.** Every RSVP spec asserted the *call* (`response: 'no'`); the stub's `portalRsvp` never wrote anything, so the half the office actually reads had no coverage on any answer. The stub now writes the same fields the server writes — in the same combinations, because a no and a back next year are deliberately not symmetric — and `test/rsvp-record.spec.js` presses each button and then runs **the office's own badge rule** over whatever the record became.

   ⭐ **A NO GOES STRAIGHT INTO THE PORTAL** (RS-33, 2026-09-01). Addie: *"can no go straight to member portal but will track it even if they don't get to member portal."* ⚠ **This reverses her 2026-08-19 ruling** (*"put a message in front of it first so they know why they've landed there"*), which is kept as the argument against and lived only in a code comment — never a map row, which is the gap R-023 exists to close.
   - ⚠ **The tracking half is not new and must not be broken.** `portalRsvp` runs **before** any navigation, so closing the tab, a portal that will not load, or a dead network cannot cost the answer. The **order** is the whole guarantee, and it is asserted as an order — `portalRsvp` must be the first call — not as "both happened".
   - ⚠ **It fails back, never blank.** If the portal cannot be opened they get the old confirmation and the offer to say why, which is exactly the flow this replaced.

   ⭐ **AND BACK NEXT YEAR IS A POP-UP, NOT A LOADING SCREEN** (RS-34). Addie: *"it looks like a loading page so if they don't read it they might be a little confused."* A tree over one centred line on the page background is what a spinner looks like. It is a white card on a dimmed backdrop now, with a heading saying the answer was recorded — ⚠ **and that heading waits for the write**, because "that's recorded" is a claim: shown early it promises what we do not yet know, shown after a failure it contradicts the error beneath it.

   ⚠ **AND THE BUTTONS ON THESE CARDS WERE WHITE ON WHITE** (fixed 2026-09-01). Addie: *"on computer the do you have gate code comes up far left and it doesn't give you an option you can only choose yes I have one."* `.btn-outline` is `color:#fff` with a translucent white border, built for the dark hero at the top of the site; on the white cards these screens are made of it renders as **nothing at all** — present, sized, laid out, clickable, invisible. It was never one button: the same class sat on *No, I'm All Set*, on both colour-pattern **Clear** buttons, and on **Pay with Venmo** inside the payment dropdown, so the fallback Addie asked to keep as a last resort could not be seen. `.btn-outline-dark` already existed for exactly this.
   - ⚠ **No existing check could have caught it.** Every spec asks whether an element is *visible*, and Playwright's answer is about layout — a white-on-white button is `visible: true`, has a bounding box and takes a click. Colour was the one thing nothing looked at. `test/button-contrast.spec.js` now compares each button's text colour against what is actually painted behind it.
   - ⚠ **And the card sat at the far left**, because `rsvp-minimal` makes `#page-payment` a flex container and its only visible child had no width, so it shrank to its content and settled at flex-start. Measured at 1440px: `x=65, w=584`. The centring is asserted by measurement, not by eye.

   ⚠ **NONE OF THE THREE SHOWS THE INSTALL-DETAILS FORM, and until 2026-08-31 all three did.** The router added `body.quote-minimal` instead — a different class, for the *quote* screens, which force-shows `#page-quote-details` with `!important`. So an existing member pressing Approve was handed the form a brand-new customer fills in (colours, wire, timer), asking again for everything already on their record. ⚠ **The answer was being saved correctly the whole time** — `portalRsvp` ran before any of the UI, and both confirmation messages were built correctly — so nothing anywhere went red and no data was lost or wrong. Only the screen was. That is why it is proved by `test/rsvp-link.spec.js`, which **drives all three links in a real browser**: a source check over `index.html` passes on the broken version, because every message and every handler was present and correct.

   ⭐ **THE TWO TEST BUTTONS MAKE THE TWO KINDS OF CUSTOMER** (2026-09-03, RS-45). Addie:
   *"need to be able to make test person for new person in quotes and costumer for old
   person."* **Quotes → Build Test Customer** makes the **new** one (it comes through a
   quote, so it carries the join); **Customers → Create Test Person** makes the **old**
   one — a returning customer who has not replied, which is what the RSVP can be tried on.

   ⚠ **The stored `rsvpStatus: 'yes'` was what made the test account untestable, and the
   badge hid it.** A bare yes with no `rsvpRespondedAt` is normalised away by
   `effectiveRsvpStatus`, so the row read **Pending** — while `etRsvpAnswered`, which
   decides the send audience, reads the **raw** field and counted it as answered. The one
   record made to test the RSVP was the one record the send would skip, and a send that
   skips somebody looks exactly like a send that worked. It is `'unanswered'` now.

   ⚠ **`'unanswered'`, not blank** — blank means nobody ever asked them, unanswered means
   we asked this season and they have not replied. ⚠ **And they are still routable**: it
   sets no flag and is not `no`, so `isOutForSeason` keeps them in the season.

   ⚠ **A folder a topic is filed into cannot be deleted** (MSG-08). Deleting one files
   what is in it into Inbox, but the topic map goes on naming it — so the next
   cancellation would land in a folder with no row and be in no list at all. It refuses
   before asking, and names the topics that arrive there.

   ⭐ **Customers → Reset Test for RSVP** puts every test record back to that state —
   answer, reply date, Back Next Year badge and new-member tick cleared, nothing else
   touched. Testing the RSVP means testing it three times and watching the badge each
   time, and a reset done by hand between answers is one that gets skipped.

   ⚠ **WAIVING A CARRIED CHARGE WROTE INVOICE FIELDS ONTO THE CUSTOMER** (fixed
   2026-09-03, MON-58). `ledgerWaiveUpdates` had two separate `if`s, so the `else` bound
   to the second and the **carried** ledger fell into it too — writing `creditNotes` and
   `credits` from the carried notes, plus a `status` computed from three undefineds. That
   object goes to `jobAddresses`, so it landed on the customer record. It is an else-if
   chain now and `status` is written only when an invoice is what changed.

   ⚠ **A referral credit is derived, not stored**, which is why it survives: it is a
   `kind:'referral'` line rebuilt on the referrer's invoice, and when there is no invoice
   yet the count stays on the customer and the next save writes it.

   ⭐ **WHO THEY REFERRED, AS A LIST** (2026-10-14, [[REF-45]]). Under Discounts in Edit
   Customer, `referralPeopleHtml` draws one row per friend from `referralPeopleRows`: name,
   the day they used the link, whether they are a customer yet, and **$25 off** /
   **Pending $25** / held / crossed off / taken back / refused. A pending row is a quote
   from their link still waiting on Convert — the $25 lands when it is converted.

   ⛔ **AND A REFERRED FRIEND NEVER PAYS THE $30** (2026-10-14, [[REF-46]]). The quote card's
   set-up-fee box used to win over the referral; seven referred quotes had it ticked.
   `quoteChargesSetupFee` asks a current referral link first now, so the box is ignored for
   them and Convert pre-fills the customer's fee box unticked. A retired or invented link
   still pays.
   ⭐ **AS MANY MANUAL DISCOUNTS AS NEEDED** (2026-10-14, [[MON-83]]). Edit Customer's box is
   **Add a discount**: Save appends a `kind:'manual'` credit line and empties the box; lines
   already on the bill stay and come off with their ×. Only referral lines are rebuilt on save.
   And the nightly invoice run (`looksLikeNewMember` in functions/index.js) never
   charges the $30 to a customer carrying `referredByCustomerId`, whatever their fee box says.

   ⭐ **"ON HOLD AFTER I APPROVED" IS THE CONFIRMED-ONLY RULE WANTING A DATE** (2026-09-03,
   RS-47). Addie approved a Test customer through the emailed link and the badge stayed
   **On hold**, with *"Not scheduled — no RSVP yet"* under it.

   ⚠ **The hold was right.** `isOutForSeason` asks for a **dated** reply — `rsvpStatus`
   of `'yes'` with no `rsvpRespondedAt` is the *assumed* yes written when a quote is
   converted, or carried in by an import, and nobody actually answered. A dated yes
   reads **Confirmed**; an undated one reads **On hold**.

   ⚠ **The unpaid bill was not the cause.** The portal's hold reads
   `arrearsOutstanding` — *last* season's debt — so a current bill never touches the
   season badge. Her $946 was this year's.

   ⭐ **AND MONEY IS NOW AN ANSWER IN ITS OWN RIGHT** (2026-09-17, [[SCH-79]]). Addie:
   *"If they already paid for there lights they should be marked as confirmed and
   scheduled."* `housePaidThisSeason` reads the **deposit** off the bill this house is
   on — the payer's where they bill elsewhere — and a customer with money against their
   name is Confirmed and scheduled without ever pressing a button. A part payment counts.

   ⛔ **The deposit, never the status.** `computeInvoiceStatus` answers *Paid in Full* for
   a bill cleared entirely by **credits** as well as one cleared by money, and a referral
   or goodwill credit is not somebody paying. Read off the status, that customer would be
   sent a crew having neither replied nor paid a penny.

   ⚠ **An answer still outranks money.** Said no, Back Next Year, Maybe Next Year, a
   queued recycle and last season's unpaid bill are all tested **above** it, so paying can
   only ever override *"has not replied"* — somebody who pays and then cancels is still
   out.

   ⭐ **AND IT HAS TO BE THIS YEAR'S MONEY** (2026-09-18, [[SCH-82]]). Addie, narrowing
   her own ruling of the day before: *"Paid for this year means confirmed and scheduled.
   If they paid last year than they should still have to confirm to be scheduled."*

   ⛔ **This is the bug SCH-79's own note predicted, arriving a day later.** That note
   warned the rule held "only because Start New Season writes `deposit: 0` on every
   invoice; if that ever stops, last season's payment confirms the whole book for ever."
   The write never stopped — it had simply not been **run** yet for this season. Until it
   is, every invoice still carries last season's deposit, so the whole paid-up half of the
   book read as Confirmed and went to a crew having answered nothing. A scheduling rule
   must not depend on an annual button having been pressed.

   ⭐ `paymentSeasonYear` is the one answer: it reads **`lastPaymentAt`** and nothing
   else, against the calendar year — the same way `enrollmentYearOf` and
   `audienceNeverAsked` already decide what a season is. Both office payment boxes stamp
   that field now, **on a real payment only** — each already computes the delta to tell
   money coming in from a correction, and a correction must not re-date a payment made
   weeks ago.

   ⛔ **No fallback to the bill date, and the first draft had one.** It read `invoicedAt`
   where no payment date existed, which is inferring when money *arrived* from when we
   *asked* for it. That is a guess, and the repo's own issue-date guard refused it. Never
   `invoiceIssuedAt` either: it falls back to `updatedAt`, which moves on a corrected
   spelling or a sheet re-sync and would re-date last year's payment to this year.

   ⚠ **The cost, stated rather than hidden:** a deposit typed into an office box before
   this change carries no date, so that customer reads as unreplied until they answer or
   it is re-recorded. That is the safe direction — the other way sends a crew to somebody
   who never answered — and **Schedule › why this customer is not being scheduled**
   already says which reason is holding them.

   ⭐ **THE WIRE COLOUR IS ASKED AGAIN, AND ANY IS NOT AN ANSWER** (2026-09-18,
   [[OPT-21]]). Addie: *"we instruct them to pick based on gutter color however this is
   completley optional and they can choose Any. Which will mean we choose."* The Lights tab
   of the member portal carries a wire select again, with the instruction to match it to the
   gutter so the cord disappears against it.

   ⛔ **This narrows [[OPT-12]]'s removal rather than undoing it.** What 2026-09-17 refused
   was never the question — it was the invented answer: the old box *defaulted* to Any and
   then stored it, giving a house a wire colour nobody chose. Any is the default again and
   writes **nothing at all**, which is what leaves the house on the system-messages card to
   be read off a photo. It also puts back what [[OPT-11]] always said — *"if they want to
   change it they can change it in member portal"* — and what [[OPT-20]] assumed.

   ⛔ **The portal may set a colour and may never clear one.** A blank is deleted from the
   update server-side, so picking Any cannot wipe a colour the warehouse read off a photo or
   one the office typed. Only `White` and `Green` survive the guard — this is a public
   callable, so the list is checked rather than the value merely being truthy.

   ⚠ **A wire change is not a colour change.** The $30 is gated on `lightsDescription`
   having moved, so touching only the wire charges nobody. It does queue a rebuild, which is
   right: a different cord is a different bundle.

   ⭐ **AND THE QUESTION STOPS ASKING ONCE IT IS ANSWERED** (2026-09-18, [[RS-62]]).
   Addie: *"In member portal at the top Are you having lights this season it should update
   and go away once someone has answered."* The three buttons fold away, the heading changes
   from a question to **Your answer for this season**, the answer stays on screen, and a
   quiet **Change my answer** re-opens them.

   ⛔ **Collapsed, never removed.** [[RS-31]] lands an emailed "no" in this portal and
   [[RS-60]] mounts the decline-reason picker inside this same block, so deleting it takes
   the way back with it — and somebody who said no and changed their mind is back to
   telephoning, which is what the block was added to stop.

   ⛔ **It asks `portalHasRealRsvpAnswer`**, the rule that already gates the after-payment
   question, rather than deciding again. That one refuses a bare `yes` with no
   `rsvpRespondedAt` behind it — an import, or the assumed yes written at conversion — which
   is precisely the customer this question exists for. The answer given *this visit* counts
   too: on the emailed-link route the record on screen is the invoice record and carries no
   `rsvpStatus` at all.

   ⚠ **And the emailed Yes does work**, bill outstanding or not:
   `test/rsvp-unpaid-this-year.spec.js` drives it in a real browser and the badge goes
   Confirmed. A record still on **On hold** never received that write.

   ⭐ **What was wrong was the sentence.** The line said *"no RSVP yet"* for both states.
   They need different things — nothing on file means chase them, a yes nobody dated
   means confirm it on the record, which stamps the date — so the second now says so.
   It reads the **raw** field, because `effectiveRsvpStatus` normalises a bare yes away
   and that is exactly why the line could not tell them apart.

   ⭐ **THE GATE CODE IS ASKED ON THE WAY PAST A YES** (added 2026-08-31). Addie: *"Lets do gate code before changes."* After the yes is recorded and before *"do you want to make any changes?"*, the customer is asked about their gate code — the RSVP is the one email everybody opens and acts on, so it is the cheapest chance each season to catch a wrong code before a crew is standing at a locked gate.
   - **It confirms a code we already hold, and asks nobody else** (narrowed 2026-09-02, RS-44). A code on file is quoted back (*"We have 4417 as your gate code. Is that still right?"*) with **Yes, that's right** / **It has changed**; confirming writes nothing, so `gateCodeUpdatedAt` marks a real change rather than every RSVP.
   - ⚠ **This line used to say it also ASKED anybody without a code, and that half is gone.** Dax: *"make it so the gate code question after they accept gate code only applys to people that already have a gate code in the system so not everyone is seeing it."* It narrows RS-29 rather than reversing it — the value was always in catching a code that went stale over the summer, and asking the majority, who have no gate at all, a question whose honest answer is *no* was a toll on the way into their own portal. ⚠ **Nothing is lost for the people who now skip it**: gate code is on My Info and on the office record, so somebody who fits a gate later can still tell us. ⚠ **And the early return still hands on to `thenFn`** — that is what raises the arrears pop-up behind it, so skipping the question must never skip what follows it.
   - ⚠ **Only on a yes.** Somebody sitting the season out is never asked — no crew is coming, so it is a question with nothing behind it.
   - ⚠ **It fails open, every way out.** Missing markup, a refused save, a thrown call: all of them move on to the portal (the changes question until 2026-09-01 — see RS-33). The RSVP answer is already recorded by then, so nothing here can cost them their reply, and the same field is reachable any time under My Info.
   - ⚠ **It is NOT `portalSave`, and that WAS the trap.** `gateCode` is in `portalSave`'s `info` whitelist, so reusing it looks clean — and that section used to end `updates.seasonStatus = 'needs_changes'`, the **re-quote state**, resolved by answering a quote. No quote exists here, so every customer who typed a gate code would have sat in Needs Changes for ever. `portalSetGateCode` writes one field and nothing else.
   - ⭐ **That line is gone as of 2026-09-10 (QT-35)** — an info save writes no `seasonStatus` at all now, which is this same argument applied to the whole tab rather than carved around. So the trap is closed on both sides. **The separate callable still stands and must not be folded back in**: it is reached with no sign-in, and it writes exactly one field, so the update call IS the whitelist (`gate-code.test.js` holds that). Folding it into `portalSave` would widen an unauthenticated write for nothing.
   - ⚠ **The browser specs cannot see the server half.** `test/rsvp-gate-code.spec.js` drives the page against a fake Firebase; `gate-code.test.js` holds `functions/index.js`. A red-check proved the split was needed — breaking the real server's return left all ten browser specs green.

   ⚠ **A member is never re-asked for details they already gave.** That rule is the same one behind "an existing member does not get the form" in step 3 above; this was that rule leaking through a different door.

   ⚠ **AND A REMEMBERED SIGN-IN USED TO SWALLOW BACK NEXT YEAR ENTIRELY** (fixed 2026-08-31, the same day and a *separate* bug from the one above). index.html remembers a portal login in `localStorage`, and the block at the top of the file sends anybody who has one straight to `#/payment`. Its test for "are they at the root" was `!initialHash || initialHash === '/'` **with no query test at all**, while `onBarePaymentPage` one line up had always had one. Back Next Year is `#/?token=…&rsvp=back` — its hash *is* `/` — so it was redirected to the member portal.

   ⚠ **The answer was LOST, not just mis-displayed.** The redirect happens before `navigate()` reaches the `rsvp=back` branch, so `handleBackNextYear` never ran and `portalRsvp` was never called. The customer pressed Back Next Year and nothing anywhere recorded it — they stay Unanswered, which under the confirmed-only rule means no crew is wrongly sent, but their intention to return is gone and they sit on the **Waiting on RSVP** call list.

   ⚠ **`handleRsvpLink` calls `savePortalLogin` itself**, so pressing Yes or No on an earlier link *creates* the remembered sign-in that then swallows this one. Testing all three buttons in one browser hits it every time — which is why it survived a fix verified with empty storage. `test/signed-in-links.spec.js` opens every one of these links with a login already saved, because that is the ordinary case and not an edge one.
12. **Recycle** — marking a house recycled in the warehouse clears its `customerNumber` and drops that number back into `availableCustomerNumbers` for reuse (lowest number first).
13. **Colour change** — a house that already has lights up and asks for different ones is neither a build nor a recycle, and since 2026-09-10 it has its own warehouse queue (**Warehouse → Color Change**, [[WH-30]]). `needsColorChange` puts them on it, `colorChangeColors` is a COPY of the colours taken at the moment the change was recognised, and **Mark Done** clears the flag while keeping the colours — they are the only record of what was actually made up.

    ⭐ **Four doors, one list** ([[WH-31]], [[WH-32]]). Dax: *"also make sure anyone who gets a color change is directed there"*, then *"also make sure that if someone manually does their own color change they go there."* The flag is set beside the `lightsChangedVia` stamp at all three sites that already recognise a colour change — the Edit Customer save (`office`) and both portal write paths in functions/index.js (`portal`) — at the **All Customers row panel**, which has its own lights picker and no stamp of any kind, and by a **Color Change** button at the bottom of the customer's record for sending a set over again when nothing about the record is changing. Hung on the button alone it would only ever have been right when somebody remembered to press it, and a customer missing from the list looks exactly like nobody having asked.

    ⚠ **The All Customers panel is the writer that keeps getting left behind.** [[WH-22]] records it being missed once already, when the build-flag rule was fixed in the Edit Customer save and not copied here for five days — one rule, two writers, one repaired. It happened again with this rule. It asks `applyLightChange` what counts as a change rather than comparing the two strings itself, and reads only `isChange`: that rule already refuses a first-time colour and a cleared one, and getting it wrong queues a colour change for somebody filling their colours in for the first time. No fee is written there — that panel has never charged, and the $30 belongs to the Edit Customer save, which asks the office first. The bulk importer and the sheet sync stay excluded ([[WH-21]]): they write hundreds of records a press.

    ⭐ **Print Color Change Sheet** ([[WH-33]]) — numbered from 1, then **#CU**, the name, the colours they want, and a blank column to tick. The number and the tick column come from `whSheetTable`, which puts them on every warehouse sheet, so this one declares neither; #CU is the number on the RECORD rather than `whBinNumberFor`, because nobody is fetching a bin here — a new set is being made up.

    ⚠ **The colours are snapshotted, not read live**, and that is the one way this queue differs from the other two. Build and Recycle both call `houseLightsText(d)` every time they draw, which is right for them — they describe what the house HAS. This is a work order for a set somebody asked to have made up, so a second change must not silently rewrite a job the warehouse had already started.

    ⚠ **`needsColorChange` is not `lightsChangedAt`, though they are set side by side.** `lightsChangedAt` is the FEE and the Excel sheet — it is what sweeps somebody onto the workbook's Color Changes tab and what `applyLightChange` scores a $30 charge from, and it is never cleared because it is history. `needsColorChange` is the shop floor's own list and is cleared by Mark Done. Reading one for the other is how twelve ordinary new customers reached the Color Changes sheet once already.

    ⚠ **The button charges nothing and changes no colours.** The $30 is reached by editing the colour boxes and pressing Save Changes; this only tells the warehouse to make the set up. It also reads the SAVED record rather than the ticked boxes — the boxes may be half-edited and unsaved, and handing the warehouse a set the customer's own record does not agree with is how two screens start disagreeing about one house.

    ⛔ **The save finishes on the customer it started on** (2026-09-12). Two admin errors on 2026-09-09, an hour apart, to two different users: *"Edit Customer save failed: null is not an object (evaluating 's.indexOf')"* in Safari and *"Cannot read properties of null (reading 'indexOf')"* in Chrome. Neither message named a line of ours, because the throw is inside Firestore: `doc()` checks its **second** argument and passes every trailing path segment straight into `ResourcePath.fromString`, whose loop opens `n.indexOf("//")` — so `doc(db,'jobAddresses', null)` produces exactly those two sentences, one per browser engine.

    The null came from us. `editCustomerId` is a module-level variable, this handler is **async**, and its `if(!editCustomerId) return;` guard runs **once** — while twelve later reads all sat downstream of an await (the freshness read, the geocode, the number-pool reads, `syncPayerInvoice`). The popup stays on screen for all of it, so **Cancel, the ✕ and Remove are live the whole time** and every one of them sets that variable to `null` underneath a save that is already running.

    ⛔ **And the house-tab strip was the worse half, because it is silent.** A tab click calls `openEditCustomerModal`, which **repoints** that variable at the sibling house rather than clearing it — so `updateDoc` would write **this** house's form values onto **that** house's record. A well-formed write, landing on a customer nobody had open, with no error anywhere. The crash is the half that reported itself.

    The id is **captured once, before the first await**, and every write below uses the captured one. This is the same fix the photo handler got in August, for the same variable, in the same form — that one was fixed and this one, eleven times over in the same handler, was not. ⚠ **The save still finishes**, deliberately: pressing Cancel half way through does not abort a write already in flight, because a half-saved customer is worse than either fault above. The handler's closing line still clears the **module** variable, which is global state being reset rather than a document being addressed. ⚠ Suite 108 **runs** this rather than reading it — it moves the id underneath a real save through a per-run proxy and asserts every `jobAddresses` write still lands on the customer Save was pressed for, because a source check that the capture exists passes happily while one read underneath still says `editCustomerId`, and that one read is the whole bug.

    ⭐ **Fixed in passing:** the three buttons at the bottom of Edit Customer each disable themselves when pressed so they cannot be double-pressed, and **nothing ever re-enabled them** — so queueing a build for one customer left *Build Them A New Set* greyed out for every customer opened afterwards, until the page was reloaded. `openEditCustomerModal` puts all three back. Found while adding the third button, which would have inherited the same bug.

---

## 2. Fields that drive more than one thing

**Measured Feet** (`measuredFeet` on `jobAddresses`) is the single highest-leverage field in the app. One number drives:
- **Bin count**: a house needs another bin for every **320 ft** (⭐ **320 since 2026-09-10** — Addie: *"lets change feet to 320 feet in order to have two bins"*; it was 260 before that). Up to 320 → 1 bin; 321–640 → 2; 641–960 → 3; and so on. More than one bin means a **5000-series** customer number instead of a regular one — there are only two series, so a 3-bin and a 4-bin house both get a 5000 number, while the bin count saved on the customer is the real 3 or 4 so the warehouse builds the right amount. *(Note: older docs call this "the 200 ft rule" and it was 260 until 2026-09-10 — the cutoff in code is `cnBinsForFeet` / `CN_DOUBLE_BIN_FEET` in js/money.js, and nothing anywhere should type the number out for itself.)* ⛔ **Raising it does NOT re-count the houses already on the books, and must not.** `numberOfBins` is **stored**, worked out at the moment a footage is saved. A house between **261 and 320 ft** is stored as 2 bins on a 5000-series number and would now work out as 1 bin on a regular one — it keeps what it has until somebody re-saves its footage on purpose. Their bins are labelled and their numbers painted on, so changing them silently would send the warehouse to shelves that do not match the screen.
- **Warehouse bundle count**: `ceil(feet / 40)`.
  - ⭐ **Both printed build sheets carry Added ft and Total bundles (2026-10-05).** Dax: *"in the warehouse on builds it says what to build but not how many feet"*, then *"it should print total bundles and added feet"*. Added ft is the footage being built today (the whole house, or `+extra` on an add-on); **Total ft** (added the same day: *"it needs to give the details like total feet and added feet"*) and Total bundles are the whole house once done; Bundles stays as what to make now. One helper, `whBuildSizeCells`, fills both sheets. And the Warehouse tab's Print Build Sheet no longer spends a page on a one-house colour: `whPackBuildSheets` puts small colour groups together on one page (each keeps its own heading and table, in tab order), a big group still gets its own, and "sheet X of Y" counts paper. Dax: *"some colors only have like one house on it for those we want to mush multiple colors onto one page"*. ⭐ **Later the same day the paper went to one plain sentence per row** (`whBuildTodo`) — Dax: *"it should just be set up the easiest way for the workers"*. Both build sheets print Customer · Address · **What to do** · Bins · Notes (the Printing tab keeps Light/Wire colour, since it is not split by colour): *NEW HANG — build the whole house: 232 ft, 6 bundles*, *EXTENSION — we already have their house. Build only the extra 80 ft (2 bundles) and put it in their bin: …*, *REBUILD — existing customer, new set: …*, *ADD A TIMER — nothing to build*, and "Add a timer." on the end of any row that wants one. The row objects still carry every number (Added ft, Total ft, Total bundles) for the page totals and the screen. ⭐ **Filling in a blank is not a rebuild** (`warehouseRebuildFields`, admin and server, same evening): a blank light colour, or a blank wire becoming White, no longer queues a build — from 2026-09-01 the office and portal filling in returning customers' records had put 81 houses on the build list with nothing behind them. Dax: *"if there is nothing that makes it seem like its supposed to be a rebuild then just delete it from the build list."* Blank → a non-white wire still counts (the bundle was made on the default white), and so does anything once this season's set is built (`lightsMarkedBuiltAt`). The "check lights only" filter added earlier that day was removed: it also hid a real move (Laura Hightower). ⭐ **And three print polishes, the same evening:** an extra the office added FOR a customer (a warehouse request with a customer on it) prints **EXTRA FOR THIS CUSTOMER — build N bundles and put them in their bin** instead of "Spare stock"; a bundle count the office TYPED prints as **BUILD N bundle(s) (set by the office — see notes)** without the house's footage beside it; and a shared page holds 24 rows (re-measured for the one-sentence sheet: 26 fit, 28 spilled). ⭐ **A colour change is not also a build.** Every colour-change door sets `needsColorChange` AND `needsLightBuild`, so 10 of 11 colour changes sat on both lists. Dax: *"if theyre on color change they dont need to be on build."* The build list and both build sheets skip `needsColorChange` houses, and **Mark Done on the Color Change list applies `whBuiltUpdates`** when the build flag is set — otherwise a finished colour change falls straight back onto the build list. ⭐ **And a sides re-quote holds a customer off the schedule** ([[SCH-125]], 2026-10-09). Addie: *"if I changes sides for someone ... that should send person to requote and unschedule that person"*. While a quote with `changed.what: 'sides'` is open against them (raised from Edit Customer or the portal), `isWaitingOnSidesRequote` makes their badge **Re-quote** and `isOffTheSchedule` true, so the sync drops them from open days; answering, declining or deleting the re-quote releases them. Sides only. ⚠ **And the status line under a customer on the Warehouse tab says so** (`whHouseBuildStatus` → `colorchange`, 2026-10-09). It was never told about this rule, so every colour change read *"queued to build but is not showing in any group. That should not happen — tell somebody"* (Robert Smith #780). It now says they are on the Color Change list. This reverses the 2026-08-21 "bundles only" trim. The same change makes the warehouse badge read **NEW HANG** and follow the Schedule's new-hang rule (`customerIsNewHangData`), so a converted quote without the fee box ticked is badged too — *"if they are a new hang it should say somewhere that they are a new hang"*.
- **Auto-priced estimate**: `price ≈ feet × perFootRate`, padded ~5% upward, never down.

Changing feet on an existing numbered customer warns before renumbering, rather than silently changing their bin/number out from under them.

⭐ **New feet do NOT re-quote a customer who already has a price** ([[QT-69]], 2026-12-09). Addie: *"Lets not do that anymore. Everyone keeps there price as is if already has a price."* Editing Measured Feet in Edit Customer used to raise a "Feet changed" re-quote card in Quotes every time. Now the footage is saved (bins, number series and warehouse still follow it) and the price on the record stands; only a customer with no price at all still gets the card, because it is the only thing that gets them priced. Address and sides changes still raise one, and a price typed on its own still asks. `feetRaisesRequote` in the Edit Customer save. The 14 open feet-changed cards were deleted from Quotes the same day at her request (quotes only; customers untouched).

**Where Measured Feet comes from — the Measure Roof tool (rewritten 2026-08-27/28).**
You trace the roofline on the **sky view** and nowhere else. Each dot is lettered
A, B, C… and the footage is the distance between them on that one overhead
picture. Street View is for the customer's photograph and for reading a roof's
grade — it does not place a dot and never draws the sky view's.

⭐ **AND IT READS AS THREE STEPS NOW** (2026-12-06). Asked, with a screenshot of
the six rows of controls stacked over a small picture: *"I don't understand this at
all? Can we simplify it?"*, then *"Yes, build it."* The bar above the pictures is one
fixed-height ribbon laid out as three numbered columns, left to right: **1 Trace the
roofline** (Start Measuring, Undo, Clear, End this strand, Recentre, the status
line), **2 Peaks and grade** (what was measured, Measure the grade, Add a peak,
Difficulty), **3 Attach to the quote** (the feet and price it will write, the
bins / number series / bundles those feet decide, and the gold **Attach to Quote**
beside Attach & Mark Up and Close). *Save to this quote*, *Save the feet only* and
*Save the price only* are small links under step 3 — Attach does all of that and
more, so it is the one gold button. The tools a house needs once a season — Roof
Facts, Measure on a photo they sent, Capture Street View and its crop screen, Add a
side by hand, the eave line and look speed, Reload the imagery — sit behind one
**More tools** link on the row underneath, shut until asked for and folded away
again on the next house. With four fixed rows gone the pictures are roughly twice
as tall. Nothing about what any button does changed; every id and handler is where
it was. Questions map [[MR-42]].

⭐ **AND ONLY ONE STEP IS ON SCREEN AT A TIME** (2026-12-06, later the same day). Shown
the three columns side by side: *"I still don't understand this. How can we simplify
this more?"*, and asked which part lost them: *"All of it, one step at a time."* So the
bar is now three **step pills** across the top (1 Trace the roofline · 2 Peaks and
grade · 3 Attach to the quote) with **Back** and **Next** on the right, and underneath
them only the current step, at full width, headed by one plain sentence saying what to
do. Next disappears on step 3 because Attach is the finish there. Every house opens on
step 1; a pill jumps straight to any step. **The pricing is unchanged** — the rate per
foot, the difficulty tilt and the peak arithmetic are the same functions; only what is
on screen moved. Questions map [[MR-43]].

⭐ **AND GOOGLE CAN DRAFT THE OUTLINE** (2026-12-06, the same day). Asked *"is there a
way it can outline it by itself based on front view then quote?"* and *"make it
adjustable in case I need to add anything on or expand a line"*, step 1 gained
**Draft it from Google's roof model**. Pressed, it draws the gutters and the sloping
edges from Google's roof model of the house. When there is a street photo, the side
facing the road is switched on and the rest are grey; when there is none, every side
is on and the note under the button says so. The drafted lines show on the sky view
only. (For one evening they were drawn on the street photo too, and one landed in the
sky: the photo and Google's model have to be lined up first, so they came off it,
[[MR-45]].) Click a line to switch it on or off, use the side buttons for a whole
side, drag an end to move or extend it, and click corners as usual for anything it
missed. A drafted line nobody has touched counts as **Google's guess** in the total
until you touch it, and saving asks first, exactly as offered lines always have.
Pressing it again asks before putting back lines you changed. **What it does not do:**
it never reads the picture itself, and it never draws anything unless pressed. A photo
alone cannot give feet (it has no scale or depth), so the photo is where you check a
line and the model is where the feet come from. A house Google has no roof model for
(new builds, some rural houses) gets a sentence saying to click the corners by hand.
**The pricing is unchanged.** Questions map [[MR-44]].

⭐ **AND THE DRAFT NOW COMES FROM GOOGLE'S DETAILED ROOF SCAN** (2026-12-06, the same
day). Asked *"I need this to be accurate"*, then *"Yes, do both"*, the Draft button
reads Google's detailed scan of the house first: a height map and a rooftop outline
at 10 cm a pixel, the same scan Google's solar tool uses. It traces the roof's real
edge off that outline (not the rough boxes the first version used), drops any edge a
tree is standing over, finds where an upper roof stands over a lower one, and gives
every line its height from the scan, so a sloped gable edge counts at its true length
rather than its width across. The note under the button names the scan and the month
it was photographed. A house Google has not scanned in detail falls back to the
rougher boxes, and the note says so first. The roof's outline is straightened on the plan first and only then split where its height climbs, so a
side of the house comes out as one line even where Google's mask edge is ragged (on Tanner
Squires' roof it had come out as 46 short zig-zag pieces), and a line inside the roof
shorter than 1.5 m (a vent, a pergola slat) is not drafted at all. Each side is then squared to the house
(2026-12-07, after Addie: "the lines are not on roofline tight"): a side within 15 degrees of square is laid exactly
square through the middle of its own edge, and corners go where two sides meet, never more than a metre from where
they were; a wall genuinely on the slant keeps its slant. A house turned on its plot used to come back with no outline
at all (the walk round the roof set off the wrong way); it does not now. And a line running front-to-back in the middle
of the house at the BACK (a back wing, a covered patio) is called back, not front. ⭐ **THE WHOLE HOUSE FIRST, THEN ITS FRONT**
(2026-12-07, [[MR-47]], after Addie: "How can we make it do the front of the house and make it more accurate?" and "sketch
out the house first and then sketch it out"): every scanned line now knows which way it FACES (away from the roof, or down
off an upper roof onto a lower one), and the front is every edge that faces the street and is not hidden behind a taller
part of the house — the garage gable, the porch, the main roof's eave seen over the garage — plus a short return that joins
two pieces of the front. A line running back into the house is a side whoever's middle it sits in, so the inward spurs on
Tanner Squires' draft come off by default. `rmEdgeSeenFromRoad`, `rmEdgeJoinsTheFront`; run-all Suite 445. Lines from
Google's rougher box model have no facing and go by the old rules. Checked against the lines the office
itself traced on 19 members: of the drafted front, 69% is something the office drew, up from 56% (67% before MR-47), and it
finds 70% of the office's front lines on the right side (68% before); the draft still finds
only about two thirds of what the office draws, so **it is still a draft:** an untouched
drafted line counts as Google's guess until you touch it, exactly as before, and it
has not yet been checked against houses whose hung feet are known. Cost: Google
charges for this scan past 1,000 houses a month (about 7½ cents a house after that);
a second press on the same house reuses the first read. The scan files are never
saved. **The pricing is unchanged.** Questions map [[MR-46]].
⭐ **PEAKS STAY IN VIEW, AND THE WHEEL SCROLLS THE PAGE** (2026-12-07, [[MR-48]], [[MR-49]], after Addie: "why can I only add
one peak?" and "when I scroll up and down it makes the houses smaller or bigger"). Every peak was always being added;
step 2 is a short box that scrolls inside itself and the new ones landed out of sight. The Add a peak row now leads step 2,
the list sits under it, and the newest peak is scrolled into view. A plain mouse wheel over either picture now scrolls the
page; to zoom, hold Ctrl (⌘ on a Mac) while scrolling, pinch on a trackpad, or press + / −. run-all Suite 447.

⭐ **AND THE WINDOW FITS THE SCREEN IT IS ON** (2026-12-06). Asked *"It wont let me clear
it completley cause I cant slide up and down on the page"*. Two things were hiding controls.
The **Front / Left / Right / Back / All** switches for drafted lines sat at the bottom of
step 1, below the edge of its fixed-height box once a draft note appeared; they sit right
under Undo, Clear and the Draft button now. And the pictures were sized as the window minus a
fixed allowance, which was wrong whenever the heading wrapped to two lines, so the whole card
overflowed and could only be scrolled over two maps that zoom instead. The pictures are now
sized from the space actually left (`rmFitPanes`), and refit when the window, the heading or
**More tools** changes size, never on a click, so the map does not move while dots go down.
**Clear** still removes every line, drafted ones included. If the side switches ever vanish again, check
that `rmSidesBar` still sits above `rmDraftNote` inside step 1 (run-all Suite 439 asserts it).

⭐ **MEMBER EXPORT CARRIES THE PRICE, THE FEET AND THE PHOTOS** (2026-12-07). Asked so
hung footage can be sent back to check the roof draft against: each row now has **House
Price**, **Measured Feet** and up to three **photo links** (House Photo, Photo 2, Photo 3),
main photo first. The photos are clickable "Open photo" links, not pictures inside the
cells, because the spreadsheet library the page uses cannot embed images. A price or feet
nobody recorded is left blank, never 0. Questions map [[EXP-01]].

⭐ **AND YOU CAN FILTER BY IT** (2026-09-01). All Customers → Filters has a
**Season Badge** row — Any / Confirmed / Pending / Back Next Year / **No** — next to
Route Status, because Confirmed *is* the route answer now. The badge is worked
out once per row and the filter and the pill read that same answer, so a filtered
list can never disagree with the badges in it.

⭐ **AND A RECORD STOPS CLAIMING A DAY IT NO LONGER HAS** (2026-09-01). A row was
showing *"Scheduled — Hang Tue, Oct 20"* and *"Not scheduled — no RSVP yet"* one
above the other. The booking fields are stamped when somebody is put on a crew's
sheet and cleared when they are taken off it — but a customer who simply stops
being in the season is never taken off anything, so the stamp outlives the
booking. **Recalculate everything** now clears them and takes the customer off
any upcoming route in the same pass.

⚠ **Install flags only.** A takedown or a fix is work on lights that are already
up, and somebody sitting the season out still needs theirs taking down. ⚠ And
only where there is something to clear — writing false over false on ~950 records
says nothing and stamps `updatedAt` on every one.

⭐ **AND THE SCHEDULE NO LONGER WAITS FOR THAT BUTTON** (2026-09-17, [[SCH-78]]).
Addie: *"Linda Hunley still shows as scheduled even though I switched her to
pending... a lot of people are scheduled but say no on the schedule like Miko
Johnson."* Dropping an out-of-season house lived **only** in Recalculate
everything; the five-minute customer sync had only ever added people
(`placeUnscheduledOnNextDay`) and corrected the ones already there
(`syncHousesFromCustomers`, `enforceInstallTiming`). So from the moment somebody
answered no, or the office switched them to pending, they stayed on a crew's day
until a button nobody should have to know about was pressed.
`dropHousesWhoLeftSeason` now runs on every sync, **before** the three sweeps that
move or place anybody.

⚠ **It asks `isOutForSeason` and does not re-decide** — the same rule the route
generator and the build queue read. ⚠ **No record, no opinion:** an imported CSV
row need not match a customer, and reading "not found" as "not coming" would empty
an imported plan on the first tick. ⚠ **A day inside the 48-hour lock is reported,
never emptied** — the sheet is printed and the truck is loaded, so that is a phone
call, not a silent edit. ⚠ And the office is told by name when it is one person.

⭐ **AND A PLAN ROW THAT IS NOT A CUSTOMER COMES OFF THE SEASON** (2026-09-01).
Measured on the real plan: one customer badged Confirmed, sixteen houses on the
schedule — and the sixteen were rows left over from an imported schedule file,
matching nothing in a book of 956. `customerForHouse` answered null, the *no
record, no opinion* guard kept them, and no Recalculate could shift them. The
season rule was working perfectly; those rows never reached it.

⚠ It is **gated on the customer book having loaded**, which is the half of that
old guard that still holds: `jobAddresses` is empty for a moment after login and
empty again if the listener fails, and an ungated version would wipe the whole
season on a slow morning. ⚠ They are reported separately from the people who
left the season — "somebody said back next year" and "this row is not a person"
need different things from the office.

⭐ **AN RSVP LINK TO TEXT, FOR EVERYONE WITH NO EMAIL** (2026-09-02). The RSVP goes
out by email, so customers with no address on file were never asked at all.
**Automation Emails → Text the RSVP** lists them and hands over a ready message
each — *"Copy their text"* per person, or *"Copy them all for texting"*, one line
per person with the phone first.

⚠ **One short link is the whole RSVP.** `#/payment?token=…` with no rsvp
parameter signs them in, and the first block on that page is *"Are you having
lights this season?"* with all three answers. Nothing new was needed on the
customer's side — the emailed version needs three links only because it *is* the
buttons.

⚠ **The token is keyed to the record, not the phone.** The older
`getOrCreatePortalToken` finds a customer by phone, and seventeen numbers in the
book are shared by two households — through that door the second household's
link would open the first one's portal. ⚠ Who is listed mirrors the email's own
audience, so the two cannot drift about one person; somebody who replied STOP is
shown but has no button, and drawing the list mints no tokens.

⭐ **THE CONFIRMED BADGE IS THE GATE** (2026-08-31). Addie: *"it should look for
anyone who is confirmed and put them in schedule … make sure they cant have the
confirmed tag if they are breaking a rule so if you break one of the rules they
automatically change the badge to pending mainly just the havent paid for last
year"*, and *"you shouldnt have to manually add them to pending"*.

The badge in All Customers has **four** states now — Confirmed, **Pending**,
Back Next Year and **No** — and `seasonBadgeKey` works it out by asking `isOutForSeason`
rather than deciding for itself. So **Confirmed and in-the-season are one fact**:
no row can read Confirmed while every scheduler in the app has already dropped
that customer.

⭐ **AND FROM 2026-09-04 THE PLAN ACTUALLY KEEPS THAT PROMISE** (SCH-48). Addie:
*"in schedule some people are confirmed but still arent in schedule and I dont know why
… if anyone has a confirmed tag they should be scheduled somehow no exceptions."* The
sentence above was written as a design intent and the schedule broke it three ways, every
one of them silent: a `needsLightBuild` gate with no clock in it (§2b), a hold spelled as
absence rather than as a later first day (§2b), and `seasonCustomerIds` resolving a plan
house by **customer number** — which is recycled and reissued, and first-match-wins — so a
house carrying a stale number resolved to its new holder, who then read as *already on a
day* and was never added. The schedule resolves through `planCustomerFor` now: the
`cust-<docId>` id first, `customerForHouse` only as the fall-back for imported CSV rows.
⚠ **That fall-back still resolves an imported row by its stale number**, and always will
— those rows carry no id to read. Said out loud rather than left as a silent gap.
⚠ **And the promise is checked out loud.** `confirmedNotOnAnyDay` asks `seasonBadgeKey`
— the badge the office actually reads, not the rule behind it — and *Recalculate
everything* **names** anybody it finds. The checker itself still reports rather than
repairs: a checker that quietly added whoever it found would hide the rule that dropped
them, which is how this went unnoticed for a fortnight.
⭐⭐ **AND SINCE 2026-09-21 THE PRESS ALSO PLACES THEM — A HEADLINE RULE ([[SCH-85]]).**
Dax: *"every confirmed = scheduled when recaclulate everything."* `placeConfirmedLeftOff`
runs last in `rebuildSeasonDays` and puts every Confirmed customer who is still off onto an
open day — their own town first, never before their month, office date or hold, never on a
day inside the 48-hour lock. The button says who it had to place, so the rule that dropped
them is still named. *If you press Recalculate everything and a Confirmed customer is not on
a day, that is a bug — the button's message will name them.*
⭐⭐ **AND ALL CUSTOMERS SHOWS THAT SAME DAY, EVERY TIME IT IS PRESSED ([[SCH-86]],
2026-09-21).** The hang day on each row is read from the Schedule on every press. It used to
show the right day with a red "⚠ … not on the schedule" beside it, because a check asked the
crew-routes system (which builds its own days) about the Schedule's day. A Schedule day is
never checked that way now; only the old crew-routes date, shown for a moment before the
Schedule has loaded, still is.
⛔ **BOTH RULES ARE LOCKED** (Dax, 2026-09-21: *"make sure that that is permanent and no code can
change this system"*). `headline-rules.test.js` fails the build — and so blocks any merge — if either
rule, its tests, its headline or the wiring that runs them is removed or weakened. Pending is derived and never stored, so paying the bill moves the
badge on its own the next time the row is drawn. ⚠ Back Next Year stays its own
answer rather than folding into Pending — that one the office sets by hand.

⭐ **AND "NO" IS ITS OWN BADGE TOO** (2026-09-04, RS-49). Addie: *"when they click no
they go to maybe next year but actually we want them to just go to no for the badge in
case we want to send two different emails for each."* The two answers were always stored
apart — `portalRsvp` writes `no` or `backnextyear`, and the Email Tool's RSVP filter has
always offered them as separate audiences — but `seasonBadgeKey` folded them together, so
one yellow chip covered two different decisions and the badge could not be used to pick
between them. ⚠ **Nothing about the season moved**: `isOutForSeason` is untouched, so
somebody who said no is out exactly as before, off the routes, the schedule and the build
queue. Only the word on the chip and the value the Season Badge filter matches changed.
⚠ **The customer's own latest word wins over the office flag** — `maybeNextYear` is only
ever written alongside `backnextyear`, so holding the flag while reading `no` means they
answered no afterwards, and that is the rule `isOutForSeason` already states.

⚠ **And an unanswered RSVP decides again — Pending is what carries it.** For a few
hours it did not: the rule was turned off, which made the badge honest by scheduling
everybody. Addie, looking at the result: *"anyone who is confirmed is scheduled but
if one person is confirmed there should be one person on the schedule."* The
complaint was never "schedule everybody" — it was that a row said Confirmed while
every scheduler had dropped that customer. With the badge able to say **Pending**,
the rule can stay on and the badge still tells the truth: today one customer has
actually replied Yes, so **one** is Confirmed and **one** is scheduled, and the ~951
who have not replied read *Pending — no RSVP yet*.

⚠ Worth knowing, because it caused the confusion: **a test send stamps `rsvpSentAt`**
exactly as a real one does, and that marker is what arms the rule. Measured before
any of this: 956 customers, 951 held out for no RSVP, 2 for owing from 2025, 1 back
next year, 1 scheduled.

⭐ **ALL CUSTOMERS TAGS WHO STILL OWES FOR AN EARLIER SEASON** (2026-08-31).
Owner: *"we need a seperate tag for people who havent paid for 2025 can you just
add another one under the same badge that says unpaid 2025."* Under the
Confirmed / Maybe Next Year badge there is now a red **Unpaid 2025** tag on
anybody whose last-season balance is still outstanding.

⚠ **The year is ASSUMED to be 2025, everywhere** (changed the same day, at her
instruction: *"assume if they havent paid for a previous season its always
2025"*, then *"so it assumes 2025 season and adjust everything youve done to be
centered around that"*). One constant, `ARREARS_ASSUMED_SEASON`, governs the
badge, the **Which season** box in Edit Customer — which now opens on 2025
rather than blank — and what a blank box saves, so the debt itself carries the
year rather than the badge guessing over it. A season somebody typed is never
overwritten. ⚠ The cost, taken knowingly: a debt carried out of THIS season is a
2026 debt and will still read 2025 until that one line is moved.

⚠ **The amount is suggested, not filled in.** *"by default assume they owe the
same for this season as last season"* — so the box shows this season's price in
grey with a **Same as this season** button beside it. It is deliberately not a
real value: a filled-in amount would mean every ordinary save of any customer,
opened to fix a phone number, wrote a debt of their whole year's price onto them
and held them off the schedule until it was paid.

⛔ **What this replaced,** kept because it is the argument for MOVING the
constant rather than for reinstating the derivation: the tag used to read the
year off the debt, so it stayed right when a season turned, and a debt with no
year recorded read “Unpaid last season”. That last wording was the ambiguity
she was objecting to.

⚠ It is judged by **the bill the house is actually on**, so a tenant billed to a
landlord is tagged from the landlord's bill — the tag and the "owes $X from
2025" line in the Route column read the same helper and cannot disagree. It
shows on the Maybe Next Year rows as well: somebody sitting the season out who
still owes for the last one is exactly who has to be rung.

⭐ **AND OPENING THE TOOL FORGETS THE LAST HOUSE** (2026-08-31). Owner, on a
quote she had not started measuring: *"A – B 0 ft across … E – F 0 ft across …
I – J 0 ft across … this is there before i even start measuring."*

⚠ **On a page left open from before the fix above, that is the fix not being
loaded** — the dots and peaks now clear together, so "peaks present, dots gone"
cannot happen on the current file. A hard refresh (Ctrl+Shift+R) is the answer.

⚠ **But there was a second path, and it is closed.** `rmReset` — what runs when
the tool opens on a quote — resets a dozen per-house things by hand, and the
dots and the peaks were not among them. The only thing emptying them was the
address load, which happens a tick later and only when the quote HAS an
address. So the previous house's marks sat on screen while the map loaded, and
on an address-less quote they stayed, putting that house's footage into this
one's price. `rmReset` now calls **`rmForgetLastHouse`**, which is the one
function that knows what belongs to a house.

⭐ **A PEAK SURVIVES THE PAGE BEING LEFT** (2026-08-30). Owner: *"the peaks are
not adding anything because i left the page then came back, but the dots are
still there so it should've included the peak addition into the price but it
didnt."* A peak is a pair of corner NUMBERS, and the corners were never saved —
only the traced runs were. So reopening a quote put the lines back on the map,
which made the dots look present, while the corner list came back empty and
every peak measured a span of nought. The pitch she had taken was still on the
row, so each peak showed its angle beside no span and added nothing to the
price.

⚠ **The peaks were cleared nowhere at all**, which is the worse half: a gable
measured on one roof stayed in the list when the tool opened on the next one,
pointing at corner numbers that by then meant somebody else's dots.

What is true now: the dots and the peaks are written into the saved drawing and
put back before anything reads a total; a peak whose corners did not come back
is **dropped** rather than listed spanning nothing; the peaks are emptied
everywhere the dots are; and taking a dot back off drops the peak on it and
shifts the rest down, instead of silently re-hanging a gable between two
different corners. ⚠ A run built from the corners is **rebuilt** from them on
the way back in rather than restored beside them — restoring both puts the same
footage on the price twice.

⭐ **THE PICTURE ON THE QUOTE IS THE STREET VIEW** (2026-08-30). Owner: *"when you
dot the sky view the picture of that gets uploaded as well but we just want the
street view to be uploaded."* Attach used to work out which pane she meant from
where the marks were — and since the roofline is traced overhead and nowhere
else, that answered *the aerial* for every house measured properly. ⚠ The sky
view is where the house is MEASURED; the street view is the PICTURE, which is
the same line she drew on 2026-08-28 when she said the street picture must not
show the sky view's dots.

⚠ **Capture Sky View is gone.** Its only job was to put a picture on a quote.
The sky view itself is untouched — it simply is not a picture source. ⚠ An
aerial still reaches a quote in one case only, where Google has no street
photograph of the address at all, and then the picture's own label says so.

⭐ **BOTH PICTURES AT ONCE, HALF AND HALF** (2026-08-30). A third button in the
sky view's top corner — ◫, beside Recentre and Full screen — gives the whole
screen to the PAIR: the map on one side, the photograph on the other, 50/50.
Placing a corner needs both, big; full-screening one pane takes the other away,
and leaving full screen gives them back at a couple of hundred pixels each.
⚠ Pressed while one pane is already full screen it swaps straight over; pressed
again it comes back out. On a tall narrow screen the two stack rather than
squeeze into 200px columns.

⭐ **AND A PITCH IS SAID IN DEGREES FIRST** (2026-08-30). Owner, on a peak the
tool reported at 49%: *"does this math add up to you because it doesnt to me"*,
then *"i think it did the math as if its a 4 degree angle not 49 or something"*.
⚠ THE SUM WAS RIGHT AND WAS NOT CHANGED. 49% grade IS 26.1°, and 26.1° across a
24.7 ft span really does add 2.81 ft — but a bare "49" beside a roof reads as
forty-nine DEGREES, which would have added 12.95 ft. So every figure that could
be mistaken for an angle now leads with the actual angle, the percentage is
called a *grade* where it still appears, and the note after **Yes, use it** shows
its working: the slope runs 27.6 ft across a 24.7 ft span, so +2.9 ft. A number
that sets a price has to be checkable by the person reading it.

⭐ **A peak's pitch is measured in the WORLD, or simply typed** (2026-08-30). A
24 ft gable at 45° adds 9.94 ft — two rakes of 12 / cos 45 instead of a flat 24 —
and that is what the tool now gives. It was giving less, and the formula was never
the problem: the drag measured rise over run **in screen pixels**, and the grade
panorama is aimed UP at the roof, which compresses the apparent slope of anything
above the camera. Always too shallow, so a true 45° rake read back as 87–94%.

Each dragged pixel is now a ray intersected with the **gable's own vertical plane**
— the two dots that name the peak already define it — so the answer stops
depending on where the camera stood or which way it was pointing. ⚠ The old pixel
reading is kept as the fallback for a gable seen end-on, and the tool SAYS when
that is what you are looking at.

⭐ **Or type it.** Each peak row has a pitch box: **45** (degrees), **12/12**, or
**100%**. A typed angle carries no projection error at all. ⚠ A peak with no pitch
of its own says **(roof average)** beside its figure rather than showing Google's
whole-house average as though it were this gable's.

Overhead cannot see HEIGHT, and height only lengthens a line where the roof
*climbs*. That is what **peaks** answer: you press **Add a peak** and click the edge under the
gable on the sky picture (since 2026-12-07, [[MR-52]] - before that you typed the letters of the
two dots it sits between; the tool now finds those two dots from the click), the tool takes you to a street view aimed at that gable, you drag
along the sloping edge, and it **asks** whether that reading was right before
adding anything. Saying yes adds the extra feet — Pythagoras on that grade, both
sides of the gable assumed the same. Saying try again changes nothing.

⭐ **TURN THE FRONT PICTURE WHILE MARKING IT (2026-12-08, [[MR-69]]).** While marking the Street View picture, dragging turns the view and Ctrl + wheel zooms; a click places a mark. Marks are directions from the camera, so they stay on the house as the view moves. They are now saved with the drawing (`streetMarks`, each tagged with its photo) alongside the photo and angle (`pano`), and a reopened quote returns to that photo when Google still has it. Marks measure nothing. `rmDragTurnPov`; run-all Suites 459 and 257.

⭐ **THE FEET WHILE YOU STRETCH THE LINE (2026-12-08, [[MR-62]]).** While tracing dots on the sky picture, a dashed yellow line runs from the strand's last dot to the pointer, and a tag beside the pointer reads that piece's feet and what the house totals if you click there. Same ruler as the total (`rmFeetBetween`); nothing is saved until you click. `rmStretchShow`; run-all Suite 455.

⭐ **MEASURE ROOF ASKS AUTOMATIC OR MANUAL (2026-12-08, [[MR-65]]–[[MR-67]]).** Pressing Measure Roof on a quote card now asks first. **Automatic** is the tracing tool exactly as before. **Manual** (no tracing; since [[MR-70]] it shows the house pictures beside the boxes): type the feet (one number or the pieces), pick Easy/Medium/Hard, type the peaks, and the price is worked out on screen ($/ft x feet, the $170 minimum, then +$5 a peak) and saved onto the quote with the feet, grade and peaks in one write. Since 2026-12-09 ([[MR-71]], superseding the old "Save, then trace it too") Manual has **Outline the house** instead: a still picture of the house (from the street, or from above with zoom) where you click to draw its outline for the customer. The picture cannot move, so the lines stay on the house; it measures nothing and never changes the feet or price, and it is saved on the quote as `manualOutline` with the picture it was drawn on. The quote card also has a Peaks box beside Difficulty. Since 2026-12-09 ([[MR-68]]) Feet, Difficulty and Peaks and the Estimated Price sit on the face of the card, above the Pricing & Approval bar, so they show without opening it. Since 2026-12-09 ([[MR-70]]) Manual shows the house too: a satellite picture (with Zoom out) and a street picture beside the boxes, plus Open in Google Maps, fetched by the quote's address. Since 2026-12-09 ([[MR-72]], narrowing MR-71's "measures nothing") each outline line has a feet box: feet she types teach the tool, and a new line within 3 ft of typed lines (same kind of picture, on any quote) is filled in for her, scaled to its length from the closest three and marked auto; on save the line feet go into Manual's Feet box and the price follows from there. Since 2026-12-09 ([[MR-73]]) the same tool also sits on every quote card as a **House picture — trace & feet** dropdown, so no popups are needed: saving there writes the outline and, when every line has feet, sets Estimated Feet to their total in the same write (never the price). Since 2026-12-09 ([[MR-74]]) the main rule is the picture's own scale: type the feet of one line you are sure of (a garage door, the front edge) and the other lines on that picture are worked out from its feet per pixel; matching earlier quotes is only the fallback when nothing is typed on the picture. When trees block the street picture, **Move around** opens the live Street View and **Freeze this view** keeps that camera on the outline (`cam`), so the still picture to trace on is taken from where she stopped ([[MR-75]]). Enter finishes a line and Backspace takes the last point off ([[MR-76]]). Each finished line has **Edit** to open it again and add or take off points; it keeps its place and any feet she typed ([[MR-77]]). Feet the tool works out, and the outline total, go to the nearest 5 (never below 5); feet she types stay exact ([[MR-78]]). The popups scroll inside themselves when taller than the screen, so Save is always reachable ([[MR-79]]). A finished outline (every line has feet) is her eye for Automatic too: it fills Automatic's by-eye box on that quote and counts in Automatic's eye-to-trace learning once that house has a trace ([[MR-80]]). A saved outline is drawn over Manual's matching house picture, numbers only, and the drawing never prints the feet ([[MR-81]]). Saving an outline also puts a picture of it (the red outline only: no numbers, no feet, [[MR-83]]) on the quote's photos as **House outline**, replacing the last one, so the customer gets it in their quote email ([[MR-82]]). ⚠ The portal and the quote link page still show no drawing; the quote email is how it reaches the customer. **Her own photo can be traced instead of Google's** ([[MR-84]]): **Use my own photo** uploads a picture or takes one on her phone, fits it whole into the tracing frame (never stretched), keeps it with the outline (`photo`, a Cloudinary address), and everything else works the same: one sure line sets the feet, the nearest 5, and the red customer picture drawn on her photo. Feet on another quote's photo are never borrowed. **Google's pictures now carry their own scale** ([[MR-85]]): from above from the map zoom, from the street from how far Google's camera stands from the front of the house, so lines fill in feet with nothing typed (a typed line still wins; her own photo still needs one). ⚠ Sides of the house turned away from the camera read short. **Measuring tape** drags across the picture and shows feet from the same scale; it is never saved. **Her photo is added on top, never in place** ([[MR-86]]): a quote keeps the Google outline (`manualOutline`) and the photo outline (`manualOutlinePhoto`) side by side, each goes to the customer as its own picture (**House outline** and **House outline (your photo)**), and their feet add up into Estimated Feet. The price follows those feet in the same save ([[MR-87]]): a priced quote moves by the change in the estimate (anything added on top is kept), an unpriced one is priced at the estimate, and a sent or answered quote keeps its price.

⭐ **FEET BY EYE, NO TRACE NEEDED (2026-12-08, [[MR-64]]).** The "Your feet by eye" box is the first thing in Measure Roof step 1. Type the pieces (5, 40, 40, 10, 20), press Save trace, and step 2 shows the Difficulty picker and the price from those feet; nothing has to be traced.

⭐ **EASY / MEDIUM / HARD ON THE QUOTE CARD (2026-12-08, [[MR-63]]).** Each quote card has a Difficulty picker under Estimated Feet; it saves `measurement.difficulty`, and on a priced quote not yet sent or answered it moves `quotedPrice` by the change in the estimate. Measure Roof's price panel (with its own Difficulty picker) is always shown in step 2 now.

⭐ **$5 A PEAK, AND A CORNER IS NOT A DUPLICATE (2026-12-08, [[MR-58]], [[MR-59]]).** Measure Roof adds $5 for every peak on top of feet × rate (after the minimum); the Peaks box in the price panel starts at the peaks added in step 2 and can be changed. Two lines that only meet at a corner no longer have feet taken off as "drawn twice"; only overlap along a line's middle counts.

⭐ **REAL FEET × THE RATE, NO ×1.15 (2026-12-08, [[MR-57]]).** `RM_FEET_MULTIPLIER` is 1: the footage saved is the footage traced, and Easy / Medium / Hard are $2.00 / $2.25 / $2.50 a real foot ($170 minimum). A 140 ft easy house is $280. The MR-56 paragraph that follows says "shown foot (traced × 1.15)"; the ×1.15 is gone, its rates stand.

⭐ **EASY $2.00, MEDIUM $2.25, HARD $2.50 A FOOT (2026-12-08, [[MR-56]]).** On the feet Measure Roof shows (traced × 1.15). The grade rates are 1 / 1.125 / 1.25 on the $2 Per Foot Pricing, so a traced foot is $2.30 / $2.59 / $2.88. The $170 minimum is unchanged. This replaces the $1.85 / $2.00 / $2.20 grades described further down.

⭐ **MARKS ON THE STREET PICTURE ARE NOT A TRACE, AND THE TOOL SAYS SO (2026-12-08, [[MR-55]]).** Dots placed on the Street View photo are directions only, with no depth, so they never measure feet. Save trace with only street marks says that and points to the sky picture or Draft outline, instead of "Nothing is traced yet", and the mark count on the photo reads "on the picture only, no feet".
⭐ **YOUR FEET BY EYE (2026-12-08, [[MR-60]]).** The Save block in Measure Roof has a box, **Your feet by eye — each piece**. Type each piece of roofline as you see it (5, 40, 40, 10, 20); the total **is the feet saved and the feet priced**, and the trace's own figure is kept beside it on the quote (`measurement.eyePieces`, `eyeFeet`, `tracedFeet` — the raw trace, before any pricing multiplier). Once three quotes have both, the box (when empty) says how far the trace usually runs from your eye — the median of eye ÷ trace, pairs outside ⅓×–3× ignored — and offers **Use N ft**; it never applies that by itself. The quote open now never counts towards its own correction. `rmFeetToSave` is the one answer every save path and the price panel ask. Run-all Suite 453.
⭐ **MOVE THE PICTURE FIRST, THEN TRACE (2026-12-08, [[MR-61]]).** Addie: *"At the begining when I
trace it out the picture says frozen however I need to adjust it first then trace."* A new house
opens with both pictures free to pan and zoom, and each carries a gold **✓ Start tracing** button.
Pressing it freezes both for placing dots (the old "Frozen while measuring" state); the button then
reads **✥ Move picture**, which frees them again without touching any dot. Pressing Enter to start a
run counts as Start tracing. A house reopened with a saved drawing opens frozen. The locks are
decided in one place, `rmApplyPaneLocks`, which the Space key now calls too — before, Space changed
the PLACING/PICKING label and left the pictures exactly as locked as they were. run-all Suite 454.

⭐ **SAVE TRACE, SAVE PEAKS, SUBMIT TO QUOTE (2026-12-08, [[MR-54]]).** The gold button in the Measure Roof step bar names the step it finishes: **Save trace →** on step 1, **Save peaks →** on step 2, and step 3's button is **Submit to Quote** (it was Attach to Quote; it does the same thing). Save trace refuses when nothing is traced and says why in the step bar: no dots and no switched-on lines, or Google's drafted lines all switched off. **Add a peak no longer says "Trace the roofline in step 1 first" to an outline from Draft outline.** Peaks sit between dots you clicked yourself; a drafted outline is Google's lines, and their sloped sides already count at full length, so the tool says there is no peak to add and to press Save peaks. Peaks are still optional, so Save peaks never refuses.

⭐ **AND THE PRICE IS BACK TO $2.30 A TRACED FOOT, WITH THE GRADES (2026-12-07, later the same day, [[MR-53]]).** Prices came out low; told the paragraph below had cut a medium house by 13% and a hard one by 21%, Addie chose *"Put back $2.30 and grades"*. `RM_FEET_MULTIPLIER` is **1.15** again and `RM_DIFFICULTY_RATE` is **0.925 / 1 / 1.10**, so a traced foot is $2.13 easy, $2.30 medium, $2.53 hard (200 ft medium is $460), the invoice still says $2/ft, and the saved footage is the traced feet x 1.15 again. The $170 minimum and everything about drafted lines and edges counted once below still stand. The paragraph below is the state for that one afternoon, kept for its reasoning.

⭐ **ONE FOOTAGE, PRICED AT FEET x $2 (2026-12-07, [[MR-50]], [[QT-64]], [[MR-51]]).** Addie sent a spec
asking for exactly this - *"Total linear footage x $2 = quoted price"* - and, asked, chose *"Drop the
x 1.15"*, *"Remove it from price"* (Easy / Medium / Hard), *"Keep $170 minimum"* and *"Drafted lines start
off"*. So: `RM_FEET_MULTIPLIER` is **1** and every grade in `RM_DIFFICULTY_RATE` is **1**; the feet on the
panel are the feet traced, the feet saved, and the feet x Per Foot Pricing is the price (100 ft $200, 150 ft
$300), never under the $170 minimum. Lines drafted from Google's roof model start **off** and count only once
somebody switches them on (Front does the whole front in one press); two switched-on lines lying on top of each
other are counted once, and the panel says how much it took off; Google's "nothing traced near it" figure says
it is not in the total. Quotes and customers saved before keep the feet and prices they have. The four
paragraphs below are the state before that day, kept for their reasoning. run-all Suite 448.

⚠ **(Before 2026-12-07) The price was not worked out from the measured feet directly.** It uses
`feet × RM_FEET_MULTIPLIER`, which is **1.15** as of
2026-08-28 — read it off that constant, never off prose about it. It began life
compensating for the tool measuring short; it is now where the MINIMUM JOB COST
lives ($2/ft is the advertised rate and a 60 ft house cannot be done for $120),
and its size is the owner's dial — 2.9 → 1.45 → 1.3 → 1.15. Both numbers are
shown on the panel as separate lines. See Q-024.

⭐ **She sets it by naming the rate, not the dial** (2026-08-28): *"change it to
$2.30 a real foot on medium and adjust accordingly for hard and easy"*, with
*"the length of a foot is the only variable so still label it as $2 a foot"*. So
the rate box stays $2.00, the invoice keeps saying $2.00/ft, and this constant is
what moves. **What a house is actually charged, per REAL foot: easy $2.13,
medium $2.30, hard $2.53.** To change that again, move this constant — raising
the rate box instead would change the figure printed on the customer's invoice,
which is the one thing she has fixed.

⚠ **And it is not only a price — it is saved as the customer's footage.** That
same inflated figure sizes the bins, picks the number series and counts the
bundles at 40 ft, so a 285 ft house is filed as 328 and can be given a second bin
and a 5000-series number it does not need. (The bin cutoff is `CN_DOUBLE_BIN_FEET`
— 320 since 2026-09-10, 260 before that — so the pair of numbers that lands a
house the wrong side of it moves whenever the constant does.) Dropping the dial from 1.3 to 1.15
narrowed that; it did not remove it. The clean fix is to store the true footage
and apply the multiplier to the MONEY only — offered, not yet decided.

⭐ **Recentre is reachable in full screen** (2026-08-30). It already existed in the
toolbar and already worked — but full screen is requested on the PANE, so the
toolbar is simply not on the glass, and losing the house is exactly what happens
when somebody is zoomed in and full screen. There is a second Recentre inside the
sky pane's own head, beside the full-screen button. ⚠ **One function, two doors**:
`rmRecentre` is at module level and both buttons call it, because a second copy of
"put the camera back" is the copy that stops matching. It frames what has been
traced when there are dots down, falls back to the house otherwise, re-aims Street
View, and takes the covers off — so it is also the way out of a stuck pane. ⚠ It
changes **no measurement at all**, which is what makes it safe to sit where a thumb
can find it by accident.

⭐ **How big a mark is, and what happens on a dormer** (2026-08-30). Every mark
size is one named constant — `RM_DOT_R`, `RM_SKY_DOT`, `RM_LINE_W` and their
neighbours near `rmCornerMarkers` — because FOUR things draw these marks (the
street overlay, the sky markers, a traced run's handles, and the fallback
picture) and separately tuned numbers are how two views start disagreeing about
how big a dot is. They are deliberately small: a dormer's edges are a few feet
long, so a dot comfortable on a long eave is wider than the edge it is marking.

⚠ **The labels thin themselves out; the dots never do.** Where marks are packed
closer than `RM_LABEL_GAP` on screen, the ones whose number or letter would land
on top of another are drawn without it — every dot still shows. **Zoom in and the
letters come back**, because it is the picture that is crowded, not the roof. A
letter is hidden at that magnification, never taken away. If the map cannot say
how far apart things are, every label is drawn — the safe direction.

**Street View has its own dots.** Click the picture and it takes a mark of its
own, numbered 1, 2, 3… and visible only there — the sky view's lettered dots
never appear on it. A mark is a *direction* from the camera rather than a place,
so it needs no depth and sticks to the photograph as you pan and zoom; it belongs
to the one panorama it was placed in, and it reaches no footage and no price.
Backspace takes back a dot from whichever picture you were last working in.

**Enter ends a strand, in whichever picture you are working in.** Up in the sky
view that has always split the top of the house from the bottom. Street View
marks now do the same: without it every mark joined to the one before it, so
marking the top of a house and then the bottom drew a line straight across the
photograph. Enter with nothing marked does nothing, and a strand can only be
finished from the camera it was marked in.

**Hold the right button to look around, and to move the sky view.** While you
are measuring, a left drag places and drags dots and the sheet covers the whole
picture — so there was no way to look anywhere else without coming out of
measuring first. The right button does it instead, on all three pictures
including the grade screen. Street View **follows your mouse**: drag right, look
right; drag down, look down — the way Roblox Studio does it, which is the
opposite of Google's own left drag. The sky view **grabs the world**, so what is
under the pointer stays under it, exactly as its own left drag behaves.

⭐ **EVERY STREET VIEW PHOTO OF THE HOUSE, BY SEASON AND YEAR** ([[MR-41]], 2026-10-07). Dax: *"sometimes leaves are in the way and i need a pic from a different season"*, then *"it should show all the options of seasons/years that house was on google maps"*. The Street View pane's head carries a **photo date** dropdown (e.g. *Spring · Apr 2016*, *Summer · Jul 2026*) listing every photo Google has ever taken of that spot, newest first, and a **🍂 Fewest leaves** button that jumps to the barest month on offer (Nov–Mar, then Apr, then Oct). Picking one moves the panorama the way the arrow keys do, so the photo you capture is the season you picked. ⚠ It cannot ask Google for a NEW photo — only the ones its cars already took. The list comes from the Maps library's `time` field, which Google does not document; if it is ever missing the picker simply stays hidden (`rmRefreshPhotoDates`, `rmPhotoDatesFrom`, `rmFewestLeavesPano`).

⚠ **It turns at exactly the speed of your hand.** That is not the obvious sum:
spreading the field of view evenly across the width of the picture under-turns
by about a fifth, because a perspective picture gives the middle of the frame
more angle per pixel than the edges. It uses the camera's own focal length
instead — the same one that decides where a mark is drawn — so a drag near the
edge turns slightly less than the same drag through the middle, which is what a
real camera does. Zoomed in it turns less, because the picture is magnified.

⭐ **And it follows your hand, not the cursor.** Windows has *Enhance pointer
precision* switched on for this machine, which is mouse acceleration: the cursor
is not a fixed multiple of your hand, it travels proportionally **less** on a
slow drag and more on a fast one. Driving the camera from the cursor inherited
that, and measuring a roof is exactly the slow careful drag where it under-runs —
so the picture kept falling behind. No multiplier fixes it, because the error
depends on how fast you happen to be moving.

While you hold the right button on a picture the pointer is **locked** and the
raw mouse movement is read instead, the way a game does it — Windows sensitivity
and acceleration are both bypassed. The cursor disappears for the duration and
comes back exactly where it was, and the drag no longer stops at the edge of the
screen. `RM_LOOK_SENSITIVITY` is the dial if the rate ever needs adjusting to
taste. If a browser refuses the lock, the drag still works off the cursor as
before — worse on a slow movement, but never broken.

⭐ **How fast it turns is yours to set — Look speed, under More options.** It
starts at 2.5× your hand and is saved on that computer only, never synced: a
comfortable look speed belongs to a person and a mouse, not to the business, and
pushing one desk's setting onto every other would be worse than no setting at
all. Tracking the hand exactly (1.0) is the honest baseline, but it is slower
than any game feels — which is why the default is well above it.

⚠ **The sky view is deliberately not locked.** There you are grabbing a real
point on a map and want the real cursor; hiding the pointer to pan would be both
disorienting and wrong about what is being dragged.

⚠ **The right-click menu still works — unless you held and dragged.** A plain
click on a picture opens it as usual; only a drag takes it away, and only that
one time. A few pixels of hand jitter still counts as a click.

**The smallest price a house is quoted at: $170** (2026-12-07, [[QT-63]]). Addie, shown that her two smallest houses
(65 and 70 ft) were both $170 while feet × $2 says $130–140: *"Yes, $170 minimum"*. A price worked out from feet —
Measure Roof, the quote card's estimate, a re-quote, Add Customer and Edit Customer, the Quick Calculator — is never
below it, and Measure Roof says so in its working when it lifts one. It is a second box on Per Foot Pricing, saved
beside the rate as `minimumPrice` in `pricing/config`; never saved reads as 170, and 0 means no minimum. Prices typed by
hand, and every price already saved on a quote or customer, are left alone (*"but keep everyone that already
has a price"*). `housePriceFromFeet`; run-all Suite 446.

**What Easy, Medium and Hard cost.** ⭐ **$1.85, $2.00 and $2.20 a foot again (x1.15 on the traced feet), since later on 2026-12-07 ([[MR-53]]).** For one afternoon: ⛔ **Nothing different, since 2026-12-07 ([[QT-64]]): "Remove it from
price".** Every grade is $2.00 a foot; the grade is still scored, shown and saved for the crew. Until then it was
$1.85, $2.00 and $2.20 a foot — set as
multipliers of whatever Per Foot Pricing says, so that box stays the one number
to change. **The grade is scored on three things and size is not one of them:**
steepness (the pitch, and whether a real share of the roof is steeper still),
walkability (a two-storey or three-storey eave, and how many separate roof
sections there are) and how many strands. A big house already costs more for
being big — it is feet times a rate — so grading it up as well would charge
twice for one fact. Steepness counts most: a roof steep enough to rope onto is
Hard on its own, whatever else is true. One awkward thing on its own is *noted
and not charged for*; it takes two before the price moves.

**And the grade re-cuts itself as you measure.** Google's roof model gives the
first answer; every peak grade read off the street photo replaces it, so the
difficulty can change while you work. ⚠ Once you pick a difficulty yourself,
nothing overrides it — the tool stops re-cutting and leaves your answer alone.


**One press of Attach to Quote finishes the job** (2026-08-29). It takes the
picture, puts it on the quote, writes the footage and the price onto that quote
and onto the customer behind it where there is one, and closes the tool.

⚠ **It used to be able to do nothing at all.** Attach could only upload what
*Add to Quote List* had already staged, so it sat DISABLED under a house that
had just been measured — and a greyed-out button reading "Attach to Quote" is
indistinguishable from a broken one. Nothing staged is now a reason to TAKE the
picture: it captures whichever view you were last working in and attaches that.

**Your dots go on the picture, and the box is TICKED to start with** (2026-08-30 —
the first version drew them and left the box unticked, so the clean copy is what
got attached and the dots were still missing). The marks are drawn onto a capture — the street
view's numbered marks and the sky view's lettered corners, joined per strand,
with any run you switched off left out because nobody is going to hang it.
⚠ The photograph underneath is still kept CLEAN. Two copies are attached: the
marked one is what shows, the untouched one is the photo's `original`, and the
marks also ride along as ordinary markup shapes. So Mark Up This Photo → Clear
→ Save gives the clean house back, which is what keeps the 2026-08-25 rule
(*"I don't want red lines showing here after I'm done measuring"*) true at the
same time as the dots travelling with the picture.

**And the numbers reach the customer.** The same press writes `estimatedFeet`
and `quotedPrice` onto the quote — the *Save to this quote* block still exists
and still does only that — and then, when the quote carries a
`convertedToCustomerId` or `existingCustomerId`, it writes `measuredFeet`,
`housePrice` and `numberOfBins` onto that customer and re-sums their bill
through `syncPayerInvoice` (the payer's bill, if the house bills to somebody
else). ⚠ A quote that is not yet a customer writes to no customer at all: its
feet and price already carry across on conversion, and guessing a customer by
name or phone is how a book gets duplicates in it. ⚠ And the customer NUMBER is
never rewritten — a number already given out is on a bin in the warehouse, so
the tool says the series no longer matches the footage and leaves it to a
person. Suite 282.

⭐ **The picture is a PHOTOGRAPH OF THE SCREEN** (2026-08-30). Press Capture, or
press Attach with nothing captured, and Chrome asks **once a session** whether this
tab may be photographed; from then on every capture is a frame of the pane
exactly as it appears — the dots, their numbers, the joined strands, the letters,
all of it. Nothing is downloaded: the frame goes onto a canvas and straight to
Cloudinary.

⚠ **There is no way to allow that question permanently, and it is not an
oversight.** Chrome has no site permission for screen capture, because a page
that could photograph itself unasked could photograph whatever else is in the
tab. So the answer is kept for as long as the admin page is open — one ask covers
a morning of quotes — and Chrome's own **Stop sharing** button is the way out of
it: pressing it means the next capture simply asks again. Nothing is ever shared
until a capture is actually pressed.

⭐ **There is now a way to skip the question entirely, and it is a separate
browser** (2026-08-30, at her request after the trade was spelled out). **Highlighting
Utah Admin.bat** on the Desktop opens Chrome with its own profile
(`C:\Users\lanil\HLU-Admin-Chrome`) and the `--auto-accept-this-tab-capture`
flag, so captures happen with no prompt at all. ⚠ **That browser can photograph
its own tab without asking, whatever site is open in it** — the flag belongs to
the whole browser and cannot be limited to one address, which is exactly why it
lives in a profile that only ever opens the admin. Her everyday Chrome is
untouched and still asks. ⚠ It also HAD to be its own profile to work at all:
one Chrome process serves every profile on this machine, so flags on a shortcut
are ignored whenever Chrome is already running. Nothing in the page changed —
the admin works the same in either browser, one just stops asking.

⚠ **This is why three earlier fixes did not land the dots on the house.** Every
version before it FETCHED A FRESH PHOTOGRAPH from Google and re-drew the marks
onto it from the directions they are stored as, so the dots were only ever as
right as the arithmetic lining that new photograph up with the one on screen.
Panorama, heading, pitch, field of view, aspect — any one of them off by a little
and the marks sit beside the house. There is nothing to line up if the picture is
the screen.

⚠ **A screenshot has no clean twin, and that is the trade.** A fetched photograph
could be uploaded twice, clean and marked, because we drew the marks. The marks
in a screenshot were on the glass. So the marked picture IS the picture, the
markup shapes are not offered (they would draw every line a second time), and
Replace This One is how it is undone.

⚠ **The fetched path is still there**, for a browser that will not share — and it
says so, and says the dots on that one are worth checking. What follows describes
that fallback.

**And the fallback picture is the same photograph the dots were placed on.** The street
capture is asked for by **panorama id**, not by position: `location=` makes the
static service go and find the nearest panorama, and the arrow keys walk between
panoramas — a mark is a *direction from one camera* and means nothing from the
next one down the street. It also asks for a field of view the service can
actually give (it caps at 120° and does not say so, so a zoomed-out pane used to
get a 120° photograph with every mark laid out for 180°), and the crop carries the
zoom that MEANS that fov, so the drawing and the photograph cannot be told two
different things.

⚠ **And a picture with none of your marks on it says so.** The crop screen counts
them the moment the picture appears — *"2 of 3 dots on this picture"*, or *"None of
your 3 dots landed on this picture — it is aimed somewhere else"*. A capture with
the marks switched off and a capture whose marks all fell outside the frame look
identical, and neither said a word; that silence is what let the missing dots
survive a fix. Attach names it in its toast too.

⚠ **Attach captures the view the marks are IN**, not merely the one last touched —
`rmLastPane` moves on a plain mousedown on the satellite map, so nudging it after
dotting a front elevation was enough to attach a picture of the roof from above
and none of the dots.

**Every control is at the top, in its own bar; the pictures are last.** Attach
to Quote and Close ride above the heading row, then the capture buttons, the
tools, the Save block and Roof Facts — and nothing below the pictures is a
button any more. ⚠ This reverses the earlier arrangement that put the pictures in
the MIDDLE, and the reason that one existed still matters: the pictures twice
fell through to an unnumbered catch-all and ended up below everything, off the
screen. Every row is now numbered by hand and the pictures carry the highest
number, so a row somebody adds later lands above them rather than under them.

⚠ Two of those rows are hoisted by CSS rather than moved in the page: the capture
bar sits inside the picture area in the markup, and the Attach row is a child of
the card. `display:contents` and a negative order lift them without cutting any
markup — which is why this was safe to do without disturbing the measuring code.

⚠ **The height budget had to be re-cut when they moved.** Six fixed rows above the
pictures came to 488px of a 666px card, and the map was left **39 pixels tall** on
the live page. Three things had been sized for the old arrangement, where the
toolbar was the only thing above the house: the toolbar's fixed height (now 118),
Roof Facts (capped and scrolled — it is reference rather than a control, but it is
where Google's own footage appears, so it is not hidden), and the pictures' floor
(now 190). **A floor that does not fit is its own bug** — it pushes the pictures
off the bottom instead of shrinking them, which is precisely what happened.

The pictures are the one row that **grows**, so every pixel the ribbon does not use
goes to the house.

⚠ **And making the wrapper `display:contents` promoted ALL of its children**, one
of which carries no id or class — so it defaulted to the catch-all order and
jumped 25px to the very top of the tool. That is the same failure the numbering
exists to prevent, caused by the fix for it. Every child of that wrapper is
numbered now, not just the pictures.

⚠ **And the row holding it all had to be allowed to shrink.** It could grow but
not shrink, so it could never settle back down to its own minimum — the pictures
grew to fill a stage taller than the card and hung off the bottom, 770 of content
in a 666 card. The floor is what stops rows painting over each other; being able
to *reach* that floor is what makes everything fit.

⚠ **And the floor itself had to move onto the pictures.** Putting it on the whole
stage (`min-content`) stopped the overflow, but that value computes *larger* than
the rows it is made of — so the stage could never come down and the pictures hung
off the bottom anyway. The pictures carry a real pixel floor now and every other
row up there is a fixed height, so the pictures shrink to that floor and no
further, nothing collapses to nothing, and the card scrolls only if even that
will not fit. Measured with every row present: no scrolling, both pictures whole.

⚠ **In the end the picture height is worked out from the window, not negotiated.**
Three deploys were spent trimming rows on the belief that the pictures would
shrink into whatever was left over — they never did, and the card went on
scrolling. Everything above the pictures is a known fixed height, so the pictures
simply take what is left of the window after it. **The cost of that is a number
that has to be kept in step:** add a row to the ribbon, or change one's height,
and the subtraction in `.rm-panes` has to change with it.

**The whole tool sits on one screen and nothing on it moves.** The card is one
viewport tall and never scrolls; the two pictures take whatever height the bars
above and below them do not. That is what makes it fit whatever the window size —
but it also means anything that GROWS above the pictures moves them, and measuring
is exactly when things grow. So the bar holding the tools has a **fixed** height
rather than a minimum, every line that changes as you work (the dot count, the
notes) is held to one line with the full text in a tooltip, and the Save block is
on screen from the start showing "—" with its button disabled rather than
appearing once there is footage. The map's top does not move from the moment the
tool opens.

⚠ The one-screen rule has a floor, and it was learnt the hard way twice on the
live page. The stage holding the tools and the pictures GROWS to fill the card, but
it may never be squeezed below the rows inside it: a flex item that is too small
does not scroll, it OVERFLOWS and paints over whatever comes next — which drew the
Save bar and the Attach to Quote row on top of each other. If everything genuinely
will not fit, the CARD scrolls; nothing is ever hidden underneath something else.

**Recentre puts the camera back**, and it is also the way out of a pane that has
got stuck: it frames what you have already traced (falling back to the house when
nothing is down), re-aims Street View at the house, and clears the "finding the
house" cover. **Each picture has its own full-screen button** in its title bar —
Google draws one inside the map, but the sheet that catches measuring clicks
covers it, so it is visible and unreachable.

⚠ **The order on that column is load-bearing: tools, house, price, Save.** It is
set explicitly on each one, because a catch-all sends anything unnumbered to the
bottom — and when an edit dropped the pictures' number they went last, below the
Save bar and Roof Facts, off the bottom of the window. The tool looked like it had
no house.

⚠ **The pictures have a floor, and the card can scroll as a last resort.** Letting
them shrink is what makes the tool fit any window — and unchecked it let them
shrink to NOTHING: on the live site, where the Roof Facts panel renders (Google's
Solar API answers there and refuses on localhost), the last of the height went to
that panel and the tool opened with a toolbar, a Save bar and **no house at all**.
A picture that is smaller than you would like is a compromise; a picture that is
not there is a broken tool.

⚠ **The map is told when its pane changes size** (a `ResizeObserver`). A
flex-sized pane reaches its real height after the map is built, and Google answers
`getBounds()` with `undefined` until it has idled at that size — without those
bounds a click cannot become a place and **no dot can be placed at all**, with
tiles on screen and nothing appearing to be wrong.

⚠ **A dot cannot be edited once placed.** No clicking it, no dragging it;
backspace takes the last one back. Two dots may sit on top of each other, which
is what a roofline doubling back on itself needs.

**Light colors / pattern** (`lightsDescription`, `lightColors`) drives: the warehouse build queue membership and grouping, the $30 late-change fee (if changed outside the first 48 hours or after route assignment), and a "Lights Changed After Assignment" System inbox message if they were already on a saved route.

---

## 3. The money model

⭐ **WHEN A BILL IS DUE, AND WHAT HAPPENS IF IT IS NOT PAID** (changed 2026-09-11).
Addie: *"everyone still receives there invoice after they get installed but now they have
until february to get them paid. We will give them one text reminder at the end of
February than if they don't respond by end of March than they will get a fee email at
beginning of April"*, and on the text: *"Feb 1 is when we will send out Text messages and
need to be reminded on Feb 1st to send those out to everyone that hasn't paid as a pop up
on admin portal on feb 1st."*

Four dates, and they belong to the **season**, not to the house:

| | When | What happens | Who does it |
|---|---|---|---|
| **Invoice** | the night their lights go up | emailed automatically, 7 PM | the system |
| **Due** | **last day of February** | printed on the invoice and on the email | — |
| **Text** | **1 February** | a pop-up lists everybody who has not paid, with their phone numbers | **the office texts them** |
| **Fee** | **1 April** | $25 if they have paid something, $40 if nothing, added to the bill and emailed with it | the system, *if switched on* |

⭐ **THIS REPLACED A ROLLING 30-DAY CLOCK, and that is the whole of the change.** Terms
used to run 30 days from the invoice date, so every house had its own private due date and
its own private chase days: a house done on 3 October was chased in November while its
neighbour done on 20 December was chased in January. The office now has two days in the
year to think about rather than nine hundred.

- ⚠ **The text comes BEFORE the due date, on purpose.** Asked whether the paper should say
  1 February to match the text, Addie chose *Feb 28 on paper, text Feb 1* — so the text is
  a reminder that the month to pay has started, not a chase for a bill already late.
- ⚠ **"If they don't respond" means they have not PAID.** Asked directly, she chose *they
  haven't paid in full* over *they never replied*. There is no "they answered" flag
  anywhere in it and there must not be one: a reply is not a payment.
- ⚠ **Which February is decided by the SEASON, not the year on the invoice.** A bill issued
  in January belongs to the autumn just gone and is due weeks later — reading the issue
  year alone would give that house fourteen months. July is the split.
- ⚠ **Overdue now means past the date on their own invoice**, and the red card waits until
  1 April. Both used to count days from the invoice, which under February terms would have
  flagged the whole book in November and reddened it in December while nobody was late.
- ⚠ **One rule, two copies**, `invoiceDueDate` in `js/money.js` and `invoiceDueDateServer`
  in `functions/index.js`, swept by `money-parity.test.js` over 144 issue dates — the
  server's is what stamps the date the customer actually reads.
- ⛔ **The April send is the only thing in the app that charges a customer with nobody
  pressing anything, and it ships switched OFF.** `settings/lateFeeAutomation`, with a
  *Check first* dry run beside the switch in Invoices > Nightly Automation, and checklist
  row 222 to read that list against the real book before it is ever turned on. It skips
  anybody already charged, anybody paid in full, and anybody whose only outstanding amount
  is a balance carried from an earlier season (**Q-034**, open — that last one is a default
  rather than her ruling).
- ⚠ **"Anybody already charged" means already charged THIS season, and Start New Season is
  what makes that true.** The marker (`lateFeeAt`) lives on the invoice, and invoices are
  reused season to season rather than recreated — so the season reset clears it along with
  the deposit, the credits and the issue date. Left standing it would stop being a
  once-a-season guard and become a once-for-ever one: charged in April 2027, then silently
  skipped every April after that, for that customer, permanently. That is the
  `chargeNewMemberFee` failure with its sign flipped, and the quiet direction of it —
  nobody ever rings up to say they were *not* charged. Suite 325 holds it.

**The one correct formula, everywhere:**
```
owed = (install + removal + changeFees) − credits − deposit, floored at 0
```
This lives as `computeInvoiceStatus(install, removal, deposit, credits, changeFees)` in admin.html and is mirrored server-side in `functions/index.js`. As of this pass, every place in the app that computes a balance or status uses the full formula — that was **not** true before this pass (see the P0 fix in git history: `changeFees` had been left out of roughly 15 different call sites, including the actual PayPal charge amount).

⭐ **AND THE FIGURE THE OFFICE SCREENS PRINT IS ITS OWN NAMED RULE** (2026-09-08). Dax:
*"it said $956.00 before and after i added a discount so i dont know if its just not
working but it should say $950 after the discount everywhere"*, and *"if its a fee the
other way where it adds to everything"*.

```
billTotalAmount(d) = (install + removal + changeFees) − credits, floored at 0
balanceDueAmount(d) = billTotalAmount(d) − deposit, floored at 0
```

The discount **had** saved — the invoice held `credits: 6` and the balance really was
$950 — and every figure the CUSTOMER ever sees was right: PayPal charged $950, the
emailed invoice showed the discount as its own line, the portal balance was $950. What
was wrong was four **office** screens, each of which built a total by hand out of
`install + removal` (and sometimes `+ changeFees`) and never subtracted `credits`:
the Invoices row's *Amount*, the customer row's *Price*, the All Customers table's
invoice cell, and the *Invoice Total* column of the All Customers export.

⚠ **They all drifted the same way because nothing could see them.** money-parity.test.js
sweeps every site that works out an amount and compares it against `balanceDueAmount`,
but it lifts each one by slicing a **named statement** out of the source — and all four
of these were written inline inside an HTML template string, which cannot be sliced. So
the four screens that printed money to the office were the four the guard was blind to.
Giving the figure a NAME is the fix; the check is a consequence of it.

⚠ **The deposit is deliberately not in `billTotalAmount`.** The Invoices row prints
*Amount*, *Paid so far* and *Balance* on one line; a deposit inside the first of those
takes the payment off twice and the three figures stop adding up.

⚠ **The two are written out in full rather than one calling the other**, because both are
lifted BY NAME and compiled ALONE by money-parity and arrears-hold — a call to a sibling
there is a ReferenceError inside the harness that guards them. They are held together by
a check that RUNS both over the same 13,068 records instead.

⭐ **EVERY FEE AND DISCOUNT IS ON THEIR ACCOUNT, AND EVERY ONE CAN BE WAIVED**
(2026-09-03). Edit Customer lists them as lines with a ✕ each: the fees on the
invoice, the discounts, and — new — **charges carried to next season**.

⚠ **That last one is where a portal colour change was disappearing.** Where the
fee goes depends on whether the bill has already been sent: unsent, it is a line
on the invoice; already sent, it becomes `carryoverCharge` on the CUSTOMER, to be
collected next season. Edit Customer's fee lines only ever read the invoice, so
the second kind was invisible on the one screen anybody would waive it from.

⚠ It is the only ledger whose money lives on the customer rather than the invoice,
so its ✕ writes to `jobAddresses` — but the plan is built by the same shared rule
as the other two, because a second copy of "drop this line and re-total" is how
one ledger starts disagreeing about what a ✕ does. ⚠ And it is never refused for
want of an invoice: it exists precisely because the bill had already gone out.

⛔ **AND FOR FOUR DAYS THE LINES WERE NOT LISTED AT ALL** (found and fixed 2026-09-07,
MON-66). Dax: *"disounts and fees should be listed in a customers account but right now
the fees and discounts arent being listed and when it is listed we should also have a
way to delete it."* Three faults, and the first one hit every customer in the book.

- ⛔ **`editCustInvoiceNow` ANSWERED `null` FOR EVERYBODY.** It handed the customer
  RECORD to `allCustInvoiceFor`, which wants the address ITEM and asks
  `custInvoiceKey(item.data)` — so it keyed on the empty string, every time. Every
  caller therefore drew an EMPTY ledger: cross one fee off and the redraw blanked the
  fee list **and** the discount list, so a ✕ that had genuinely worked looked like it
  had deleted everything. Nothing threw. Every check on it read the code as text and
  passed; only calling it can see this, which is why suite 309 now RUNS it.
- ⚠ **THE LIST AND THE ✕ DISAGREED ABOUT WHICH BILL.** The ✕ was taught on 2026-09-07
  to resolve `billToPhone` first; the LIST was left on the house's own key. A house
  billed to somebody else has no invoice of its own, so it listed nothing while the ✕
  pointed at the group's bill. One resolver now — `editCustInvoiceNow` — read by the
  lines, the ✕, its redraw and the carried-debt summary.
- ⛔ **A FEE TYPED ONTO A CUSTOMER WITH NO BILL WAS THROWN AWAY SILENTLY.** Every
  ledger line lives on the invoice, and both no-invoice branches of the save write it
  nowhere: no throw, no toast, a green *Saved*, and an empty Fees box on reopening.
  **It now makes the bill** (MON-67, same day — Dax: *"minting the invoice feel free to
  do that"*). The seed is built in memory and handed to the SAME rebuild the
  existing-invoice branch runs, so the typed lines are placed by one rule and the whole
  document lands in **one `setDoc`** — two awaited writes can half-succeed, and the half
  that survives would be an empty bill with the fee still lost. ⚠ Only when a ledger line
  was actually typed: minting on every save of an un-invoiced customer would put a $0
  bill on people nobody has priced yet, and the price-only path still owns that case.
  One live customer is affected today (956 customers, 935 invoices), so this is a guard
  against a silent loss rather than a fix for a backlog.

⭐ **AND THE CARRIED DEBT HAS AN ✕ NOW TOO** (2026-09-07, MON-67 — Dax: *"make the arrear
line have an x"*). ⚠ **THIS REVERSES MON-55, WHICH CAME FROM ADDIE'S OWN MON-38**, and the
old reasoning is kept because it is exactly what the new prompt carries: `arrearsOutstanding`
is the **only** thing holding an unpaid customer off the schedule, so crossing that line off
IS the *"hang them anyway"* button she was offered and turned down. There is no version of
it that isn't — the hold is derived from the debt and nothing else.

⭐ **What changed is that it can no longer happen silently**, which is the harm MON-55
actually recorded: the button it was written against wrote off a real debt *and* released
the hold, from a control labelled "remove light-change fee". ⚠ It lives in the shared
write, **not** in either click handler — the Invoices panel and Edit Customer both come
through it, and a copy in one of them is an ✕ that asks on one screen and not the other
about the same money.

⭐ **IT IS ONE PRESS, THE SAME AS EVERY OTHER LINE** (MON-69). It briefly asked the office
to type the amount (MON-68, superseded the same day); Dax: *"Make it one press like the
others — I'd keep the Inbox note either way, so a wrong one is still findable and
reversible"*, and, on what the ✕ is for at all, *"the x is if we want to get rid of a fee
or discount on someones profile"*. ⚠ **The risk MON-68 named has not gone away** — there is
**$7,487.04** across the 19 rows carrying a carried debt, and crossing one off releases the
schedule hold with it. What changed is which side of the trade is paid for: a row that
argues back is a row the office learns to work around, on a control pressed in the ordinary
run of tidying a bill.

⭐ **And a written-off debt leaves a record — which is now the WHOLE of the protection**,
and is what makes a bad press survivable.
Waiving DELETES the line from `changeFeeNotes`, so without this there is no trace anywhere
that the money was ever owed — the same asymmetry this file already names, a charge leaving
a dated line and a waiver leaving nothing. A **Carried Debt Written Off** notice lands in
the Inbox's *money* section carrying the amount, the season and the reason: everything
needed to type it back into *Owed from a previous season*. ⚠ Only the carried debt gets
one — a light-change fee or a discount coming off is ordinary office work, and a note for
each would bury this one. ⚠ A failed note never undoes the write-off; the money is off the
bill by then, so it is logged rather than thrown.

⭐ **AND THE ✕ HAD TO EMPTY THE BOX THAT REBUILDS THE LINE** (fixed 2026-09-08). Dax:
*"the x in arrears in discount and fees doesnt work."* It did work — for about as long as
it took to press Save. In **Edit Customer** the ✕ on a manual fee, a manual discount and a
referral credit each empties the box above that would otherwise write that line back on
save; the carried debt is rebuilt exactly the same way, from *Owed from a previous
season*, and it was the one never added to that list. So the sequence was: press ✕, the
line comes off the invoice, the row says *“Took $400 off — saved.”*, then press Save —
which is why somebody is in that form at all — and the debt is written straight back
**with the schedule hold on it**, from a screen that had just said it was gone.
  - ⚠ **Keyed on the KIND, not on `source`.** The automatic line Start New Season writes
    needs no clearing, because no box holds it — but keying the ✕ on `source` would be a
    second place that has to agree with the save's filter about which lines that box owns.
  - ⚠ **The season box goes back to the assumed season**, not to whatever named the debt
    that just went: a box left reading 2024 is the next debt typed there silently landing
    in 2024.
  - ⚠ **The figure under the box is redrawn from the invoice** after any waive. It went
    stale for the automatic line too — still reading *“$400 carried by the app”* over a
    bill that no longer carried it — and no box branch could ever have fixed that one.

⚠ `ledgerLineIsWaivable` is a blanket yes now rather than a whitelist — a whitelist fails
silently, leaving whatever is invented next with no ✕ and a screen that looks like nobody
was charged. It is still the write-side guard, and **fee-waive.test.js §6 runs the renderer
and the write over every kind and fails if they disagree**, so a protection reintroduced
later cannot draw an ✕ the write refuses.

⚠ **`allCustInvoiceFor` IS UNTOUCHED AND MUST STAY NARROW** — it answers "the invoice
filed under this HOUSE'S OWN key", and the Edit Customer save calls it directly to find
and zero a leftover when somebody starts billing elsewhere. The guard written for that
on 2026-09-07 named `editCustInvoiceNow` instead, which the save has never called; it is
repointed to the function that actually carries the rule. ⚠ And the boxes above the
lines still read `ecInv`, the house's own invoice, because the save rebuilds the manual
fee and discount FROM those boxes — filling them from a group's bill would copy one
household's fee onto another on the next press.

**Two separate fees, easy to conflate — the set-up fee is $30, the light-change fee
is $30.** The set-up one moved to $25 on 2026-09-03 (*"make the set up fee $25"*) and
back to **$30 on 2026-09-07** — Dax: *"we need to change the instalation fee to $30."*
They are separate charges: a new member who changes their colours late pays both.

⭐ **AND THE CUSTOMER-FACING NAME IS THE INSTALLATION FEE.** That is what the invoice
document, the invoice email and the quote all call it; "new member fee" is only the
field name (`newMemberFeeApplied`, `NEW_MEMBER_FEE`). Worth knowing before searching
for it — asking the code for "installation fee" finds the wording, not the constant.

⛔ **THE NIGHTLY INVOICE HAD THE FIGURE TYPED INTO IT, AND IT DISAGREED WITH THE
CHARGE** (found and fixed 2026-09-07, while making the change above). `functions/index.js`
built the line as the literal string `'Installation fee = $30.00'` while the fee itself
was `NEW_MEMBER_FEE = 25` and admin.html's copy of the same email rendered
`fmtMoney(NEW_MEMBER_FEE)`. So for every new member the **automatic** invoice email said
$30.00 and the bill charged $25 — its own line items did not add up to its own total —
while a **hand-sent** invoice for the same customer said $25.00. Two renderers, one
email, one of them holding a number by hand: the `{{photo}}` shape, in the one place
where it is money on a customer's bill. It reads the constant now. ⚠ Nothing went red
for this, because no check compared the two renderers' wording — only the two copies of
the *constant*, which agreed with each other the whole time.
is also $30, and that is a coincidence, not one shared number.** She moved the set-up
one to $25 on 2026-09-03 (*"make the set up fee $25"*), then reversed that on
2026-09-06 (*"That should be 30 dollars not 25 for insalation"*) — back to where it
started. They remain separate charges with separate names: a new member who changes
their colours late pays both, and a future change to one must not touch the other
just because they currently print the same number.

⚠ **The set-up fee is one number in one place now** — `NEW_MEMBER_FEE`, in
`js/money.js` and mirrored in `functions/index.js` because the server cannot import
a browser module. `money-parity.test.js` fails the build the moment the two differ,
which is the thing that matters: the office quoting one figure while the nightly run
charges another. Every sentence that prints it reads it, the invoice line and the
emailed one included. It used to be a bare `30` in twelve places.

⚠ **An invoice already carrying the old fee is recomputed to the new one** the next
time it syncs — one price for the season. The exception is Start New Season, which
*strips* the fee rather than recomputing, so an invoice written under the previous
figure is out by the difference in whichever direction the fee last moved — it has now
moved twice ($30 → $25 → $30), so this is not a one-off. That is written down at the
line rather than fixed, because the fix is storing the amount on the invoice when it is
charged, and until that exists every change to this number leaves a tail behind it.

⭐ **WHAT THE INVOICE EMAIL ACTUALLY SAYS — THE FOUR CASES** (verified by running them,
2026-10-06, [[MON-82]]). Addie: *"for invoices we need to make sure they will send right for
regular invoice, unpaid, paid, multiple houses."* All four are right, and each is now a check
that RUNS the real send and reads the bytes rather than matching source:

| case | what the customer gets |
|---|---|
| **regular / unpaid** | "Here is your Christmas lights invoice", the footage the price came from, **Amount due**, a due date, Pay Your Invoice + Pay with Venmo |
| **part paid** | the **remainder**, not the total — $400 billed less $150 paid reads "Amount due: $250.00" |
| **paid in full** | a receipt: "paid in full", **Amount paid**, View Your Portal — and **no** Pay button, no Venmo, no "Amount due". It also fetches the *Paid Receipt* template, not the Unpaid one |
| **multiple houses** | **one** email to the payer only, every address named with its own footage, and the total is those houses added up ($400 + $350 + $250 → "Amount due: $1000.00") |

⛔ **AND NOTHING IN THIS REPO HAD EVER READ AN INVOICE EMAIL IT PRODUCED.** Every check on the
nightly run proved the invoice **document** — the install total, the fee, the flags. The body
went to a fake that answered ok and threw it away, so the wording, the amounts inside the
sentence, which template was chosen, and whether a receipt still said "Pay Your Invoice" were
all unexamined. Same shape as the crash of 18 September: the document was right and the thing
the customer received did not exist.

⛔ **THE HOLE THAT RUNNING IT FOUND: 37 CODES WERE MAILED AS LITERAL CHARACTERS.** Insert Code
offers ~52 tokens; the nightly send resolved 15 and **left the rest alone**, because a
`split().join()` chain passes over what it does not know. So an office that put
`{{houses_block}}` in the invoice template — which `resolveLinkTokens`' own comment invites
("Any template can use it") — mailed every shared-bill customer those characters. That is the
literal `{{photo}}` of 2026-08-17, in the email that asks for money, and the **built-in body
hid it completely** because it only ever uses resolved tokens.
- ⭐ The ones that mean something on a bill now **resolve**: `{{houses_block}}`/`{{houses_list}}`
  (aliased to the per-house block the run already builds — never a second renderer),
  `{{amount_total}}`, `{{setup_fee_line}}`, and the **plural** `{{messages_link}}` /
  `{{messages_button}}`, which the editor offers and the send had only ever matched singular: a
  one-character trap that printed a code on a bill.
- ⭐ Everything else is **stripped and counted**. The bill still goes out (refusing over a bad
  template would bill nobody — [[QT-42]]'s rule in the one place it costs money), and the run
  log names the codes and the template to fix. A missing line is something the office can
  repair; a printed code is the customer ringing up.
- ⚠ `{{houses_block}}` resolves to **nothing** for a one-house customer, matching the office
  renderer: a heading reading "who you are paying for this year" over a single address is a
  question nobody asked.

**The two, in detail:**
- **New-member fee** — added once by the nightly Cloud Function for a customer's first season, flagged `newMemberFeeApplied` so it's never double-charged. It's folded directly into `install`, not tracked as a separate line.

  ⛔ **AND FOR A FORTNIGHT IT BILLED NOBODY AT ALL — the new members, and only them**
  (live 2026-09-18 to 2026-10-02, fixed 2026-10-02). ⚠ **READ THIS BEFORE CHANGING ANYTHING
  IN `runInvoiceBatch`.** The branch that folds the fee in ended with
  `inv.newMemberFeeAppliedAt = admin.firestore.Timestamp.fromMillis(nowMs)`, and **there is
  no `nowMs` in that function.** The only two declarations of that name in
  `functions/index.js` are a `const` inside `portalSave`'s lights branch and a parameter of
  `runLateFeeBatch` — neither of them in scope. Reading an identifier that was never
  declared throws.

  ⛔ **THE ORDER IS WHAT MADE IT EXPENSIVE, not the throw.** It landed in the per-payer
  `catch`, so the payer was counted as an error and skipped — **before `invRef.set`**. So
  there was no invoice document at all: nothing in that customer's member portal, no record
  anywhere of what they owed, no email, and `invoiceEmailSent` never set, so the identical
  failure repeated every night. **A re-send cannot fix this; a RUN has to build the bills.**
  That is why the fix is followed by somebody pressing **Send Invoices Now**.

  ⚠ **AND IT WAS INVISIBLE FROM EVERY SCREEN.** `chargeNewMemberFee === true` is the one
  thing that reaches that branch, so every returning customer billed perfectly throughout
  and nothing looked wrong anywhere. The only trace was a row in *Last 10 nightly runs*
  counting an error — which reads exactly like a customer with no email on file.

  ⚠ **EVERY CHECK ON THAT FUNCTION PASSED THE WHOLE TIME.** `run-all.js` reads
  `runInvoiceBatch` with `sectionFrom` and regexes in nine places and the source *looks*
  right, because it is right apart from one name that does not exist. **A regex cannot see
  scope.** That is the lesson Suite 10 already wrote down for `syncPayerInvoice` — *"a regex
  cannot catch an undefined variable and a text-only check is exactly what let the `forTotal`
  crash ship for a day"* — arriving a second time in the same family of code.

  ⭐ **SO THERE IS A GATE THAT RUNS IT NOW.** `new-member-billed.test.js`
  (`npm run test:newmember`, its own named CI step) executes the shipped `runInvoiceBatch`
  against a fake Firestore. **The pair of checks is the whole file:** one fixture, with
  `chargeNewMemberFee` flipped. Either row alone proves nothing — a suite that only ever
  billed a returning customer is what passed through the fortnight. It lifts
  `houseIsOnTheBillServer`, `computeInvoiceStatusServer`, `invoiceKeyFor` and the invoice
  calendar rather than stubbing any of them, and fakes only the genuinely external edges
  (EmailJS, the template lookup, the token mint, Firestore). 6 of 6 sabotages red-checked.

  ⚠ **AND CHECKLIST ROW 114 HAD ONLY EVER TESTED A RETURNING CUSTOMER**, which is how the
  one manual test of the nightly run could pass through this too. It is v3 now and says to
  tick the Installation Fee box, with a no-fee customer beside it as the control.
- **Light-change fee** (`changeFees`, with itemized `changeFeeNotes`) — added by `portalSave` when a member changes their light colors outside a 48-hour grace window. Tracked as its own field, separate from `install`, so it can be waived independently — see the × below.

⭐ **THE × TAKES A LINE OFF THE BILL THE CUSTOMER IS ACTUALLY ON** (fixed 2026-09-07, MON-64).
Dax: *"when i try to delete a discount or fee it says they dont have a invoice, and everyone
should have a invoice and it should delete."* The × resolved the invoice through
`allCustInvoiceFor`, which answers *"the invoice filed under this house's own key"* — so a
house **billed to somebody else** has none, and the × drew its line from the group's bill and
then refused to remove it for want of a bill it never had. Seventeen numbers in the real book
are shared by two households, so this is not a rare shape. It resolves `billToPhone` first and
the house's own key second — the expression `billingGroupsByPayer` builds its map from.
- ⚠ **`allCustInvoiceFor` IS NOT WIDENED, DELIBERATELY.** The Edit Customer save needs exactly
  its narrow answer to find and zero a leftover invoice when somebody starts billing
  elsewhere, so widening it would fix the × and quietly break the save. Both halves are
  asserted, because the second is the one a tidy-up would lose.
- ⚠ **And a genuinely missing invoice names the tool that makes one** (Invoices → *Fix Missing
  Invoices*) rather than stopping at a fact the office can do nothing with. A refusal with no
  next step is what sends somebody looking for a bug that is not there.

⭐ **ANY FEE OR DISCOUNT CAN BE CROSSED OFF WITH AN ×** (added 2026-09-02, MON-53/54/55).
Addie: *"right now we don't have a way to waive a late invoice fee"*, and then *"to be
honest we should have an x next to all discounts and fees to get rid of those if
necessary."* Every line on either ledger — `changeFeeNotes` (fees) and `creditNotes`
(discounts) — is drawn with an × beside it, in **two** places: the Invoices panel, and
the Fees / Discounts boxes in **Edit Customer**. Pressing one saves straight away and is
written into that customer's history.
  - ⚠ **The carried debt was the one line with no ×, and since MON-67 it has one** — see
    *AND THE CARRIED DEBT HAS AN ✕ NOW TOO* above, which carries this bullet's reasoning
    forward rather than dropping it. It rides in the same fee ledger, and
    `arrearsOutstanding` is what holds an unpaid customer off the schedule, so removing it
    lifts the hold — that IS the "hang them anyway" button Addie was offered and turned
    down in MON-38, and what changed is that it can no longer happen silently. **Nothing
    on the discount side is protected**: a credit can only ever be money coming off.
  - ⚠ **This replaced a button that cleared the lot.** "Remove light-change fee(s)" wrote
    `changeFeeNotes: []`, and by then that array held manual fees and the carried debt as
    well — so a control labelled as removing a colour-change fee also wrote off a real
    debt and released the hold, silently, in one press.
  - ⚠ **A referral discount also clears the referral count, AND marks the entries behind
    it** (widened 2026-09-03). That credit is *derived*, so taking the line off without
    zeroing the count is an × that visibly works and is undone by the next save. Since the
    referral link shipped the count is derived from `referralCredits[]` rather than being
    the record itself, so zeroing the count alone was no longer enough either: the next
    referral through a link recomputed it from the entries and put the whole discount back.
    Each live entry is marked `waived` in the **same write** as the count — `waived` kept
    apart from `revoked`, because one means the office crossed it off and the other means
    the friend cancelled, and a season later that difference is what explains the bill.
    ⭐ **AND SINCE 2026-09-08 (REF-24) IT IS ONE LINE PER REFERRAL, NAMING THE FRIEND,
    WITH A × EACH.** Addie: *"in discount I cannot currently see who got what discount.
    That should show with an x at the right side."* The × was already there; **who** was
    missing — every referral collapsed into a single "Referral — 3 people" line, so the
    office could see $75 had come off and never which three friends earned it, and one ×
    took all three off at once. `referralCreditNotes` builds a `{amount, reason, kind,
    ref, date}` line per live entry, `ref` being the referred customer's id, and the ×
    marks **that entry alone** `waived`.
    ⚠ **The count is RECOMPUTED, never zeroed**, now that one × need not mean all of
    them — writing `referralCount: 0` would wipe the discount for referrals nobody
    crossed off.
    ⚠ **An old collapsed line still means all of them.** Every invoice raised before this
    holds one line with no `ref`; a × that matched nothing there would take the money off
    and leave the count standing to put it straight back on the next save.
    ⚠ **A typed count with no entries behind it is unchanged.** The People They Referred
    box writes a number nobody linked to a person, so anything it claims beyond the
    entries stays one collapsed line — which is also the whole of the Add Customer path,
    where no entry can exist yet.
  - ⭐ **WHICH SEASON THE $25 COMES OFF** (2026-09-08, REF-23). Addie: *"if someone shares
    there referal link but denied for this year than they will get discount for next year
    however if they approved for this year they will get discount for this year."*
    ⚠ **Without it the $25 was simply lost.** A customer who has said no or Back Next Year
    has no bill this season, so `applyReferralCreditLine` found no invoice and returned
    false — and REF-14 then stopped the entry counting in any LATER season, because it was
    stamped with the year it was earned. Somebody who brought us a customer while sitting
    out earned nothing at all, silently.
    ⚠ **`referralCreditSeason` asks `houseIsOnTheBill`, not `isOutForSeason`.** This is a
    question about a BILL — is there one this season for the discount to come off — and
    that rule already answers it and is swept against the server copy by money-parity.
    `isOutForSeason` would be wrong twice: it also returns true for `needsLightRecycle`, a
    warehouse state that says nothing about money, and once `SEASON_ELIGIBILITY` is live it
    returns true for everybody who has not replied, which would push almost every referral
    in the book to next season on the day the RSVP goes out. A house that was **hung** is
    billed (Q-013), so a flat "no" on a completed house still earns it this season.
    ⚠ **Held credits are shown, never put on the invoice.** `referralHeldCount` feeds the
    Refer a friend row in Edit Customer — "+1 held for next season" — because adding them
    to this season's credits would take money off a bill they are not for, and leaving them
    invisible makes a referral earned while sitting out look exactly like one that never
    counted.
    ⭐ **THAT LAST CASE IS ANSWERED — the credit moves to next season** (2026-09-12,
    [[REF-38]]). Addie: *"For someone who doesn't book for this year but refered someone
    should have that referal discount added for next year."* Somebody who earns a credit
    while they are IN the season and answers Back Next Year afterwards no longer loses it:
    `referralSeasonForBill` rolls it forward, so it comes off next season's bill instead.
    ⚠ **It is DERIVED, not migrated.** The stamp stays exactly as it was earned — that is
    REF-14's rule — and only the season it comes OFF is decided. So a customer who answers
    Yes again is billed for it this season with no second write and nothing to reverse, and
    no entry can be lost by a roll-forward that half ran. It cannot take a credit off a bill
    somebody has already been shown either, because off the bill there is no invoice.
    ⭐ **AND THE CREDIT NOW FOLLOWS THE MONEY** (2026-09-12, [[REF-39]]). Addie: *"It should
    follow the money to the payer."* A referral earned by a house that bills elsewhere used
    to land on that house's own key — a zeroed leftover no screen reads — so it came off
    nothing. `referralBillKey` sends it to the payer's bill. ⚠ **The cost, taken knowingly:**
    the bill that drops is the payer's, not the referrer's. ⛔ **And the rebuild had to learn
    about shared bills:** it drops every referral line and writes them back, so from one
    house's entries it would have DELETED a sibling's credits — `referralNotesForBill`
    gathers every house on that bill.
    ⭐ **AND TWO PEOPLE AT ONE ADDRESS ARE ONE DISCOUNT** (2026-09-12, [[REF-40]]). Addie:
    *"we should not allow two address's to exist on the costumers at the same time. So they
    would only get a $25 dollar discount."* This narrows REF-31, whose wording always had
    both halves in it. ⚠ **It matches through `custAddrKey`, which does not expand Ln to
    Lane** — so it only matches where two typed addresses genuinely agree, and it fails in
    the recoverable direction: $25 too much has an × beside it on the bill, whereas refusing
    a real referral is silent and lands on your best advocate.
    ⚠ **The $30 fee waiver itself was checked, not assumed** ([[REF-41]]): `quoteChargesSetupFee`
    waives it for a link the referrer holds now, and Suite 312 runs that path. The banner on
    the quote page the link LANDS on is still not built — the page cannot tell a real token
    from an invented one. `docs/open-questions.md` Q-032.
  - ⚠ **No late fee is charged today.** The rule is decided and unbuilt ($25 if they have
    paid something, $40 if they have not — PROC-32). The × is built against the ledger
    rather than against a named fee, so a late fee written later is waivable the day
    something writes one, with nothing here to change.

⭐ **A REFERRAL LINK, AND THE $25 THAT FOLLOWS IT** (added 2026-09-03, REF-01 to REF-06).
Addie: a member gets their own link, and when somebody joins through it $25 comes off the
member's bill — with nobody in the office typing anything.

- **Where the customer gets it.** A **Refer a Friend** tab in their own portal: the link, a
  **Share My Link** button, and how many people have joined through it. The address is
  `.../?ref=<referralToken>#/quote`.
  - ⭐ **AND THE FRIEND IS TOLD, ON THE PAGE, THAT THE FEE IS WAIVED** (2026-09-18,
    [[REF-41]] / [[REF-37]], closing Q-032). One line above the quote form — *"Your $30
    installation fee is waived."* — and nothing under it, which is her own wording.
    - ⛔ **IT IS DRAWN ONLY WHEN THE SERVER SAYS THE LINK IS LIVE**, and that is the whole
      reason it took six days rather than ten minutes. Nothing in a browser can tell a real
      token from one typed into the address bar, and a link Start New Season has rotated
      away is *deliberately* still charged ([[REF-25]]). Drawn on the token alone, `/r/`
      followed by anything at all would read a promise the office then breaks — on the page
      whose entire job is turning a stranger into a customer.
    - **`referralWaiverCheck`** (functions/index.js) is the answer: a public callable that
      takes a token and returns `{ waived }` and **nothing else**. ⛔ It names nobody — the
      referrer's name, id or house would turn it into a way to read the customer book one
      token at a time. ⛔ And it matches `referralToken`, the CURRENT one, never
      `referralTokensPast`, so it asks exactly the question `quoteChargesSetupFee` asks
      (`holder.current`). If those two ever diverge the banner becomes the broken promise
      it was built to prevent.
    - ⚠ **IT IS RATE LIMITED, AND NOT FOR THE REASON SIGN-IN IS.** The note above
      `checkRateLimit` says token links are not limited because a 20-character token cannot
      be brute forced — true of `generatePortalToken`. A referral token is
      `generateReferralToken`: **eight** characters of a 32-letter alphabet, about 2^40.
      Still a one-in-a-billion guess for $30 off a quote a person reviews by hand, but an
      unauthenticated endpoint answering yes/no about a secret should not be free to ask at
      machine speed. Keyed on the CALLER — keyed on the token, every guess gets its own
      counter and the limiter limits nothing.
    - ⚠ **NOTHING EVER REACHES THE VISITOR AS AN ERROR.** A missing token, a refused read
      and the limit reached all answer `{ waived: false }`, which draws no banner. Q-032:
      the two errors are not symmetric — a banner that fails to appear costs nothing,
      because the quote card waives the fee either way.
    - ⚠ **THE AMOUNT IS READ FROM `NEW_MEMBER_FEE`** and the markup ships empty. S312 fails
      any page that types the set-up fee, and an empty slot is also what the page should
      show if the script never runs.
    - ⚠ **`refreshReferralBanner` RUNS ON EVERY ROUTE, NOT FROM A `/quote` BRANCH.** S308
      counts the router's `hash === '…'` tests and fails on a repeat, and the line has to be
      hidden again on the way OUT — the site is one document answering seven addresses, so a
      banner left showing follows the visitor to the gallery. A late reply is dropped by a
      counter held on the function itself rather than in a `var` beside it ([[MEM-01]]).
  - ⛔ **TWO SESSIONS BUILT THIS BUTTON TWO DIFFERENT WAYS, AND ONE OF THEM IS NOT IN THE
    TREE** (reconciled 2026-09-07). Both answered the same complaint — the Refer a Friend
    button landing the CUSTOMER on the friend's quote form — and both worked. The one that
    ships is the **`/s/<token>` share page** below. The other pointed the button at
    **`/r/<token>?share=1`** and had the `/r/` reader branch on the flag. `/s/` shipped
    first, was merged, is deployed, and carries its own Netlify rewrite in `_redirects`
    plus `referralShareLinkFromToken` in admin.html and the server; adopting `?share=1`
    would have re-pointed all of that at a query flag.
    - ⚠ **The deciding argument is not which is nicer — it is that one is already live.**
      Half of each is the only genuinely bad outcome: a button pointing at a page that does
      not exist, which from the customer's side is indistinguishable from the referral
      scheme being broken.
    - ⚠ **The RULING behind both is unchanged** and is REF-12/REF-13: the button opens the
      customer's own share sheet, the bare link stays the friend's. Only the mechanism was
      contested, which is why this is written here and not in the questions map — that file
      is for decisions a person made, and this one was a merge call.
    - ⚠ **The dropped side's tests went with it.** A suite asserting `?share=1` against a
      tree that does not implement it fails for the right reason and would have been
      "fixed" by somebody re-adding the flag; its duplicate `page-share` markup went too,
      because two elements with one id is a page where the wrong one wins silently.
    - ⚠ **AND THE DROPPED HALF WAS STILL IN THE TREE UNTIL 2026-09-08.** The two sides
      never touched the same lines, so the merge kept BOTH — and the result was two
      `else if(hash === '/share')` branches in `index.html`'s router. The first always
      matched, it read `?t=` while the second's producer wrote `?token=`, and the second
      could never run: every surviving `?share=1` link landed on the share page with no
      token and drew *"that link is missing its code"*. A dead door that read as live in
      the source, and **nothing went red** — every share-page check drives `/s/`, which is
      the branch that won, so a duplicate branch is invisible to any test that only
      exercises the winner. The `?share=1` flag, the unreachable branch, its
      `share-minimal` CSS and a comment claiming the email buttons pointed at it are all
      gone; `/s/` is the one door. Suite 308 now counts the hashes the router tests and
      fails on a repeat, which is the general form of this.
      ⚠ **One thing went with it that was not a mistake**: their `share-minimal` styling
    gave the share page the whole screen, with the site header and footer hidden. That
    is a design change nobody asked for, so it was not smuggled in on a merge — the page
    looks exactly as it has since 2026-09-05. It is four CSS lines if it is ever wanted.
  - ⭐ **ONE TOKEN, TWO ADDRESSES, FOR TWO DIFFERENT PEOPLE** (2026-09-05, REF-13).
    `/r/<token>` is what the **friend** opens — it stores the token and goes to the free
    quote form, which is what credits the referral. `/s/<token>` is what the **customer**
    opens: their own share page, `#/share`, with the link and the share sheet on it.
    Dax tapped the Refer a Friend button in an RSVP and landed on the quote form, because
    that button carried `/r/`. It carries `/s/` now, in `referralShareLinkFromToken`
    (admin.html) and character-for-character the same in `runArrearsRsvpBatch`
    (functions/index.js). **`{{referral_link}}`, the bare token, still resolves to `/r/`**
    — that one is pasted into an email as text for the customer to forward, so it is the
    friend's address by design.
  - ⭐ **WHAT THE OFFER LOOKS LIKE IN THE EMAIL: THE LINK, IN A BOX, WITH THE SHARE
    SQUARE BESIDE IT** (2026-09-07, REF-19). Addie, sent the version built the day before
    and shown a picture of what she meant instead: *"Okay i was thinking it would look
    like the second picture"*. A bordered box holding `highlightingutah.com/r/<token>`
    where she can read it, and one small gold share square next to it. **No gold
    call-to-action button.** That finishes REF-17 rather than undoing it — Dax asked for
    *"a share icon right next to link"*, and while the link only ever rendered AS a button
    there was no link for the icon to sit beside.
    ⚠ **The words and the `href` in the box are both the FRIEND's `/r/` link** — that is
    the thing being copied out and forwarded, and what it says has to be where it goes or
    a long-press copies the wrong address. **The ICON carries `/s/`**, the customer's own
    share page, so the tap Dax complained about still lands on the share sheet.
    ⚠ **This is the one place an earlier answer was reversed rather than refined.** Dax,
    2026-09-05: *"that button that says share my link should be the same button we send in
    their email"* — the words **Share My Link — $25 Off** were to match the share page's
    own button, and they said "$25 Off" here and "$25 off your bill" there until that was
    fixed. **The page still says them; the email now shows the address instead**, on her
    newer answer. The paragraph above the box still says $25.
    ⚠ **One builder per file, not four inline copies.** `referralShareBoxHtml` in
    admin.html (used by `referralEmailBlock` and `resolveLinkTokens`) and
    `referralShareBoxHtmlServer` in functions/index.js (used at both spots in
    `runArrearsRsvpBatch`). Suite 308 RUNS both on one pair of addresses and compares the
    bytes, rather than policing four regions and counting icons against buttons — which is
    what it did before, and a red-check had already shown two of the four could be dropped
    and sail through.
    ⚠ **A table, not a flex row**, and inline styles only: Outlook has neither flexbox nor
    `border-radius`, so it degrades to a square box with the link and the icon still side
    by side, which is the whole of the design.
    ⚠ **AND IT IS THINNER SINCE 2026-09-08** (REF-20). Addie: *"can we make this box a
    little thinner just is thick."* Padding only — the shape is unchanged, so REF-19 is
    refined rather than superseded: the icon lost its 6px top-and-bottom margin and went
    from 11px to 9px of vertical padding at 15px rather than 16px, and the two cells went
    from 10px/6px to 8px/4px. About 62px tall to about 41px. It did not go thinner still
    because the icon is a **tap target on a phone** — it is what reaches the share sheet,
    and a 20px gold square in an email is a miss as often as a hit. Both renderers moved
    in the same push, which suite 308's byte-for-byte comparison enforces.
    ⚠ **AND THE SQUARE HOLDS AN ARROW, NOT A TRAY** (2026-09-08, REF-22). Addie sent a
    picture of the macOS share button: *"can we cahnge the share button to this instead."*
    The exact glyph is an Apple **private-use** SF Symbol — it renders on Apple devices
    and as an empty box everywhere else — and REF-17's no-`<svg>`-no-`<img>` rule stands
    (a hosted PNG is worse: most clients block remote images, so the icon would simply be
    absent, which is the REF-21 complaint all over again). So **the gold rounded square is
    the box**, and a plain `\u2191` (U+2191) on it is the arrow coming out of the top.
    `\u2191` is a text arrow, not an emoji: monochrome everywhere, inheriting the button's
    own dark green. `\u2b06` was rejected for the opposite reason — many clients draw it as
    a blue emoji arrow, which fights the gold. 17px bold so it reads as the thick arrow in
    her picture rather than a stray character.
  - ⭐ **AND THE OFFICE CAN OPEN THAT PAGE** (2026-09-07, REF-18). Addie, after the share
    icon shipped: *"where do I find the page that comes up after pushing the share link
    icon cause I thought it would just go to there member portal refer a friend section."*
    It is not the portal's Refer a Friend tab and deliberately never was — that tab needs
    a sign-in, and an email button that signs somebody in hands the account to whoever the
    email was forwarded to (the rule above). But **both** surfaces that showed a referral
    link showed `/r/`, the friend's address, so the customer's own `/s/` page was reachable
    only from an email and looking at it meant copying a link and editing the URL by hand.
    A **See their share page** anchor now sits beside **Copy link** on the Refer a friend
    row in Edit Customer, built from the same `d.referralToken` as the box next to it.
    ⚠ **The box still holds `/r/`** and that is the half that costs money: `/s/` handed to
    a friend is a page about sharing that credits nobody, so the $25 is never earned and
    the only symptom is a referral that quietly did not count. Suite 308 asserts both
    directions, and that the two addresses come from the one token on the record.
    ⚠ **An anchor, not a button** — it navigates rather than doing anything, so there is
    no handler to wire, and a control whose listener silently did not apply is a failure
    this repo has already shipped once.
    ⚠ **Suite 276 RUNS `editCustRenderReferLine`**, so `referralShareLinkFromToken` had to
    join its lift list in the same change. The new call sits inside `if(url)`, so a
    tokenless fixture hides the gap and the suite stays green while one fixture away from
    a bare ReferenceError that takes the whole run down. A red-check is what found it.
  - ⭐ **AND THE SEND SAYS WHEN SOMEBODY GOT NO LINK** (2026-09-08, REF-21). Addie:
    *"why is the referal share button/link not working anymore… its not even showing up
    anymore."* The rendering was right; **the silence was the bug.** Every path here emits
    an empty string rather than a dead link — correct for the customer, invisible to the
    office — so a whole-book RSVP carrying no offer at all produced the same green
    *"Done — sent 312"* as one where everybody got theirs.
    ⚠ **`referralOfferFor` is now the one resolver**, and it returns the REASON beside the
    html. `referralEmailBlock` and the send both read it, so the email and the report on it
    cannot disagree about whether a customer has a link. `referralOfferProse` holds the $25
    sentence once, for the same reason.
    ⚠ **The send counts and names.** `etSendTemplateRun` returns `noReferral` and up to
    five names with reasons; `referralMissingNote` writes the one sentence both senders
    print. Empty when nobody was missed — a warning on every ordinary send is one the
    office learns to scroll past.
    ⚠ **AND `Check first` SAYS WHERE THE OFFER WILL APPEAR, BEFORE ANYTHING GOES.**
    `referralOfferPlacement` answers `code` (her template places `{{referral_button}}`, so
    the box lands where she put it), `appended` (it does not, so REF-15 puts the offer on
    the END) or `none`. **This is the line that answers her question without sending
    anything**: her own RSVP body carries no code, so the offer was going to the bottom
    rather than beside the sentence she had written about it, and nothing anywhere said so.
    ⚠ **The customer's email is unchanged** — `html` is '' in exactly the same cases as
    before — and the offer is counted whether the template places the code or not, because
    the token behind both paths is the same one.
    ⚠ **And the rendering is RUN now, not read** (suite 311). It never had been: suite 305
    matched a regex over a slice of the file and suite 308 ran the box builder on addresses
    it supplied itself, so nothing had ever asked *given a real customer record, does a
    link come out*. ⚠ `resolveLinkTokens` **cannot be lifted by `extractFn` at all** — it
    contains the string `'{{custom_'`, two opening braces with no closers, which runs the
    brace counter off the end of the file and makes the function read as MISSING — so a
    suite written the ordinary way would have skipped, silently, for ever. It is sliced
    between its own signature and the next declaration, and the slice is asserted whole
    before anything runs on it.
  - ⚠ **The share page stores NOTHING as a referral.** The `/r/` reader writes the token
    into `sessionStorage` so the quote that follows is credited; doing the same on `/s/`
    would mark the customer as referred by themselves and their next quote would be
    refused as a self-referral — over a link we sent them. It is public, signs nobody in
    and shows nothing but the link: an email button that signed somebody in would hand
    the account to whoever the email was forwarded to. A forwarded email still works —
    the page carries a quiet "Somebody send you this? Get a free quote" whose href **is**
    the `/r/` link being shared.
  - ⭐ **The button opens the phone's own share sheet** (2026-09-05). Dax: *"we would
    rather have it as a share link so it opens share options where they can copy it or
    send it to contact"*. `navigator.share`, so the customer picks a contact, Messages,
    Mail — or Copy — from the list their phone already gives them, instead of landing
    the link on a clipboard and having to go and find somebody to paste it to. Nothing
    is sent by us and this page never learns who they sent it to, so it is still not
    the "enter your friend's email" feature and carries none of its problems.
  - ⚠ **Copying is the fallback, and the label says which one you are getting.**
    `navigator.share` is absent in desktop Firefox, on a plain http origin and in
    several in-app browsers, so where it is missing the button reads **Copy My Link**
    and copies exactly as it did before. A button reading Share that silently copies
    leaves a customer waiting for a sheet that is never coming. Backing out of the
    sheet (`AbortError`) says nothing at all — changing your mind is not a failure —
    while any other rejection falls through to the copy rather than dead-ending.
  - ⚠ **The link carries a referral token, never the portal login token.** A portal token
    signs somebody in; this one is pasted into a group chat. The customer number is not used
    either — it is printed on invoices and bins, so it is guessable.
  - ⭐ **Every customer has one, without anybody pressing anything** (REF-10). All four
    places a customer record is created mint a `referralToken` in the same write as the
    portal token; opening a customer in Edit Customer makes one if they have none (once
    per customer, ever — `referralTokenFor` returns early when one exists); and
    **Bulk Updates → Make referral links for everyone** covers the book as it stood. That
    backfill only ever ADDS, so it is safe to press twice and needs no typed confirmation.
  - ⭐ **The address is `/r/<token>`, 39 characters** (REF-11) — a Netlify 200-rewrite,
    exactly like the `/q/` quote link and for the same reason: a text is billed in
    160-character segments. The token is **8 characters from its own generator**;
    `generatePortalToken` stays 20 because it signs somebody into their account. The old
    `?ref=…#/quote` spelling still works for ever, so links already shared keep counting.
  - ⭐ **The tab is OPEN to somebody who owes for last season** (reversed 2026-09-04,
    REF-07). It was locked for one day and Addie reported the result — *"its not showing
    up anywhere"* — because most of the book carries an unpaid 2025 balance, so the tab
    she had just asked for was greyed out on nearly every record she opened. The held
    tabs are the ones that make work for us; referring a friend puts **nothing** into the
    system and can only take $25 **off** this customer's bill.
- **What the visitor's quote carries.** The public page reads `?ref=` and stores
  `referredByToken` on the new quote. It is remembered for the SESSION, not read at submit
  time: somebody who lands on the home page and reaches the quote form ten minutes later
  still counts. Nothing is validated in the browser — a public page must not be able to look
  up customers, so an unknown token is refused later, and silently, because a link can
  outlive the customer who made it.
- **When the $25 lands.** `creditReferralIfAny` is called at BOTH doors into a customer —
  the Add Customer conversion and an applied re-quote — and written once rather than inlined
  twice.
  - ⚠ **It writes the credit line itself and does not wait for a Save.** The existing
    People They Referred box rebuilds that line only when somebody opens the record and
    presses Save, so bumping a count from a background write changes the record and nothing
    on the bill. `applyReferralCreditLine` owns the `referral` kind and keeps every other —
    the same discipline that stops `carried` and `manual` colliding.
  - ⚠ **The total is rebuilt from the lines, never incremented.**
  - ⭐ **ONE LINE PER FRIEND, NAMED, EACH WITH ITS OWN ×** (REF-24, 2026-09-08). ⚠ This
    entry read *"two referrals are ONE $50 line rather than two saying Referral"* until
    2026-09-08, which was true when it was written and had stopped being true the same
    day. Two referrals now draw **two** lines — *Referral — Kyle New −$25* and
    *Referral — Maria Lopez −$25* — and crossing one off leaves the other standing.
    Each carries `ref`, the referred customer's id, which is what lets one × mark that
    one entry `waived` rather than all of them. A count TYPED into the People They
    Referred box beyond the linked entries still adds one collapsed *"Referral — N
    people"* line, because nobody linked those to a person.
  - ⭐ **AND THE INBOX NOTE ONLY CLAIMS A BILL WHEN THERE IS ONE** (REF-30, 2026-09-08).
    `applyReferralCreditLine` gives up when the referrer has no invoice document — a real
    state, which is why *Invoices → Fix Missing Invoices* exists — and its answer used to
    be thrown away, so the note said the $25 *"has been taken off their bill"* when nothing
    had been. The referral is still counted either way; what changed is that the note now
    says it is **not on a bill yet** and names the tool that makes one. The clawback note
    had the identical hole and moved in the same push.
  - ⚠ **The credit goes to the referrer's OWN invoice key**, not to the bill they are on
    when they bill elsewhere — so a tenant's $25 can land on a leftover invoice nobody
    reads. Both writers agree on that today, so it is a settled shape rather than drift,
    but where it SHOULD land is undecided: `docs/open-questions.md` Q-030.
- ⭐ **THE LINK IS NOT SINGLE-USE, BUT ONE FRIEND EARNS IT ONCE** (REF-31, 2026-09-08).
  Addie: *"If the link is used twice for two separate people and addresses then we can
  give the costumer to referral discounts but discount only takes affect after they are
  converted to costumer."* Two friends through one link is two $25 discounts on two named
  lines — that already worked, because the idempotency guard is `referralCredited` on the
  QUOTE. What did not work is the other half of her sentence: one friend who submits the
  public form twice is two quotes, so the referrer was paid **$50 for one house**, and
  nothing said so. `referralAlreadyCreditedFor` refuses the second, matching on phone or
  email — never the address, and never the name.
  - ⚠ **The refusal goes through `referralBlocked` like the other two**, so it is stamped
    on the quote, recorded on the referrer's own record and named in the Inbox. The office
    can still put it right by typing the count up.
  - ⚠ **Revoked does not block; waived does.** Revoked means that friend cancelled, so a
    genuine re-join earns it properly. Waived means the office crossed the $25 off on
    purpose, and re-crediting it would undo that decision silently.
  - ⚠ **Two different people at ONE address currently earn two discounts** (they differ by
    phone and email). That reads right — two customers, two bills — but her wording could
    be read the other way, so it is asked rather than assumed: `docs/open-questions.md`
    Q-031.
- ⭐ **THE TOKEN HAS TO SURVIVE THE TRIP FROM THE LINK TO THE FORM** (REF-33,
  2026-09-08). Addie shared her link with two people through the phone share sheet; both
  filled the form in, neither counted, and the one she converted was still charged the
  $30. One fact behind both: `referredByToken` never reached the quote — the fee waiver
  and the $25 both hang off that single field.
  - ⚠ **It rode in `sessionStorage`, which is per TAB.** A link tapped in Messages opens
    in that app's in-app browser; closing it and coming back through the front door, or
    tapping "Open in Safari", loses it. On a phone that is the ordinary path, not an edge
    case. It is now in `localStorage` too, and **the token stays in the address bar** as
    `?ref=` — the `/r/` reader used to strip it, and the URL is the only thing that
    survives a change of browser.
  - ⚠ **It expires after `REFERRAL_REMEMBER_DAYS` (90)**, and an undated stored token is
    treated as too old rather than kept for ever. A newer link always beats a remembered
    one.
  - ⚠ **`test/referral-token.spec.js` reproduces her flow** and reads the real quote
    write, because everything here is about what a browser still has after a navigation.
- ⭐ **AND THE ROW COUNTS THE FRIENDS STILL WAITING ON THE OFFICE** (REF-32). The $25
  lands on conversion, so a friend who has only submitted a quote has earned nothing yet
  — and this row used to call that "nobody has joined through it yet", the same sentence
  it gives a link nobody has ever opened. Those two need opposite actions.
  `referralPendingQuotes` counts quotes carrying the customer's token (current or past)
  that are not yet credited, refused, archived or converted, and the row names the next
  step. ⚠ It counts QUOTES, not people — deduping here would be a second copy of the
  REF-31 rule that decides who gets paid.
- **Nothing is credited until they are a customer.** `creditReferralIfAny` is called only
  at the two conversion doors, so a quote that merely carries the token has moved no
  money — her *"only takes affect after they are converted"*, now asserted rather than
  left as a property nobody checked.
- ⭐ **THE ROW HOLDS THE LINK; THE DISCOUNTS BOX HOLDS THE MONEY** (REF-34, 2026-09-09).
  Addie: *"It looks like you put it here. It should be under here."* The joined, waiting,
  refused and held counts render in `editCustReferStatusLine` inside the Discounts box,
  beside the discount they explain. One function still writes both halves, so the two
  panels cannot disagree about the count; the Copy feedback stays with its button.
- ⭐ **AND THE FRIEND'S MESSAGE PROMISES THE $30 WAIVER** (REF-35, 2026-09-09). It did
  not until now: `referralShareLine` holds that promise and **nothing called it** —
  `navigator.share` was handed a hardcoded sentence about a free quote, while the comment
  above the function claimed otherwise. The fee is read from `NEW_MEMBER_FEE`, never
  typed. ⚠ The Copy fallback still copies the link alone, deliberately — the button says
  *Copy My Link* and it is the desktop path where the customer writes their own message.
- **Who is refused.** Either the phone or the email matching the referrer's is a hard
  refusal, and their own record is refused first by document id. **Nothing verifies either
  field** — no OTP exists here and building one was turned down — so a determined person can
  still use a real friend's details. That is an accepted, documented gap; this rule and the
  Inbox note are the only defences. A refusal is marked on the quote so it is not retried
  for ever, and it raises its own note, because a refusal nobody can see is indistinguishable
  from the link not working.
  - ⭐ **AND THE REFUSAL IS ON THE REFERRER'S OWN RECORD** (2026-09-08). Dax: *"someone
    joined and accepted a quote under this referral link but you cant see him get the
    discount here."* Nothing was wrong — the referral was refused, correctly, because the
    friend's quote carried the **same phone number** as the link's owner. But the refusal
    was written to the QUOTE and to the Inbox and never to the customer, so **Refer a
    friend**, the one row on their own screen about their own link, still read *“nobody has
    joined through it yet”* after somebody had joined through it. That row now says how
    many uses earned nothing **and why**, and reads *“nobody has joined through it and been
    credited”* rather than claiming nobody came.
  - ⚠ **It is its own field, `referralBlocks`, never `referralCredits`.** Every count,
    every line on a bill and the clawback read the credit array; a $0 refusal parked in it
    would have to be excluded by each of them separately.
  - ⚠ **Best effort, and it cannot cost the two traces that already worked.** The write
    has its own catch, so a failure still leaves the quote stamped and the Inbox note
    raised. It is keyed on the quote id, so a re-run refusal is still one refusal.
- ⭐ **HOW LONG A REFERRAL IS WORTH $25** (2026-09-07, REF-14). Dax: *"a referral is $25
  off for the current season per refferral."* It comes off **the season it was earned in**
  and no season after it. ⚠ **Before this it was a discount for life, and nobody had
  decided that**: entries are deliberately never deleted (they are the audit trail), and
  `referralLiveCount` counted every one of them for ever — so a friend referred in 2026
  took $25 off the 2027 bill, the 2028 bill and every bill after. Three referrals in one
  good season quietly became a standing $75 discount off a list nobody re-reads.
  - ⚠ **Per referral, not per friend per season.** The friend coming back next year is not
    a second referral and earns nothing; a NEW person referred next year does.
  - ⚠ **The season is `new Date().getFullYear()`** — the definition this app already uses
    (`audienceNeverAsked` compares the quote-join year against it; Start New Season files
    its snapshot under it). A second idea of when a season starts is the shape this repo
    keeps finding in its own history.
  - ⚠ **Old entries are read, not migrated.** Anything written before this has no `season`,
    so the year of `creditedAt` stands in for one — a pure read-side rule, no pass over the
    book, nothing rewritten. An **undateable entry still counts**: wrongly dropping $25
    somebody earned is the expensive mistake, wrongly keeping one costs $25.
  - ⚠ **`revoked` and `waived` are unchanged** and still beat the season test.
  - ⚠ **The server copy moved in the same push.** `clawBackReferralServer` recomputes the
    live count, so without the same filter one customer declining in their own portal puts
    every expired credit back on the referrer's bill — the `waived` failure, one rule on.
- **When it is taken back.** The referred customer cancelling BEFORE their install revokes
  the entry and takes the $25 off. After the install it stands — the referral did its job.
  And never off a bill already Paid in Full: that turns credit into money owed, which is a
  bill arriving after somebody has paid.
  - ⚠ **Both doors out of the season do it**: the office dropdown (`clawBackReferralIfAny`)
    and the customer's own portal (`clawBackReferralServer` in `portalRsvp`). A decline
    through the RSVP link never reaches the office screen, so one alone leaves the credit
    sitting there.
  - ⚠ **The entry is kept, marked revoked, never deleted.** A list that quietly shortens is
    one nobody can audit.
- **What it writes.** On the referrer: `referralToken`, `referralCredits[]` (the source of
  truth) and `referralCount` (derived from it, and what the existing box shows). On the
  referred customer: `referredByCustomerId`, set once — it is what the clawback finds its
  way back by. On the quote: `referredByToken` and `referralCredited`.
- **And it goes in the RSVP email** (REF-08, REF-09). `{{referral_link}}` and
  `{{referral_button}}` are ordinary email tokens, offered in the token picker, and both
  BUILT-IN RSVP bodies carry the offer under the three answer buttons.
  - ⚠ **A template she has already written is never rewritten** (MON-24): the built-in
    bodies only fill a blank one.
  - ⭐ **AND THAT NO LONGER MEANS A HAND EDIT** (2026-09-07, REF-15). This used to say an
    RSVP template already saved in Firestore needed `{{referral_button}}` adding by hand,
    once. It does not: the send **appends the offer** when the body places neither token,
    and skips it when the body places one, so the offer cannot appear twice and her saved
    words are untouched on disk. MON-24 is intact — nothing is rewritten; the block is
    added at render time. Same shape as `addOnEmailBlock`, deliberately, because a second
    mechanism for "the saved template is missing a thing" would drift from the first.
    ⚠ **Both renderers, one push** — `referralEmailBlock` (admin.html, all three RSVP
    render sites: preview, send and test) and the `hadReferralToken` append in
    `runArrearsRsvpBatch` (functions/index.js). ⚠ And it emits **nothing** when the
    customer cannot be resolved, never a dead link.
  - ⚠ **Two renderers, one template — the `{{photo}}` shape again.** `resolveLinkTokens`
    in admin.html renders a hand-send; `runArrearsRsvpBatch` in functions/index.js
    renders the automatic Not Paid RSVP chase with no browser involved. A token resolved
    in only one of them puts a literal `{{referral_button}}` in a real customer's inbox.
    Change one, change the other, in the same push.
  - ⚠ **Resolved by document id, never by a guessed phone.** `hlxEmailCustomerItem` takes
    `opts.customerId` when the send has one and, falling back to a phone, returns nobody
    unless exactly one customer holds that number. Seventeen numbers in the real book are
    shared by two households, so picking the first hit mails one household the other's
    link — and every friend they then send it to credits the wrong customer.
  - ⚠ **No link means no button**, never a button pointing nowhere: a customer tapping
    something we sent them and landing nowhere cannot tell that from the scheme being
    broken.
  - ⭐ **A SHARE ICON, RIGHT NEXT TO THE BUTTON** (2026-09-07, REF-17). Addie: *"a share
    icon right next to link on automation email."* A second, small anchor sits beside
    the existing **Share My Link — $25 Off** button — same `refShareUrl`/`referShareUrl`
    as the button next to it, never an independently-built address that could drift from
    it — showing a plain 📤 emoji, never `<svg>` or `<img>`: inline SVG renders
    inconsistently across email clients (Outlook especially), and this repo has no
    hosted icon image for an email to reference, so the emoji is the same trick the RSVP
    body already uses for 🎄. It is a decoration on the existing button, not a second
    button — clicking either lands on the same share page.
    ⚠ **All four spots that build this HTML got it**: `referralEmailBlock` and
    `resolveLinkTokens` in admin.html (mirroring `QUOTE_LINK_BUTTON_STYLE` with a new
    `SHARE_ICON_BUTTON_STYLE`), and both copies inside `runArrearsRsvpBatch` in
    functions/index.js (a matching `SHARE_ICON_BUTTON_STYLE_SERVER`). The **$25 Off** button text
    itself was not touched anywhere, so every existing test pinned to it — including the
    cross-file "both renderers send it character for character" check — still passes
    unmodified.
    ⚠ **The icon is checked the same way the button is**: Suite 308 confirms the icon
    exists, that admin.html's and the server's copies read identically once the
    `resolveLinkTokens` copy's `📤` source escape is unwound the same way
    `emailLabel` already unwinds `—`, that the icon's href is built from the same
    URL variable as the button beside it rather than a second copy, and that the style
    is defined once in admin.html rather than once per call site.
- **Where to look when it is wrong.** The Inbox, System folder, money section: **Referral
  Credit Given**, **Referral Taken Back**, **Referral Blocked**. Proved by run-all.js suite
  299, which runs the rules against a fake Firestore; 19 sabotages red-checked.

⭐ **AND THE OFFICE CAN SEE IT AND SEND IT** (added 2026-09-04, REF-07/REF-08). Addie:
put the link at the top of Edit Customer, in Customers, and let it go out through the
RSVP. Both were impossible for the same reason: `ensureReferralToken` lives inside
`portalLookup`, so a customer got a token on their **first portal sign-in** and never
before it — and most of the book has never signed in.

- **In Customers.** A **Refer a friend** row at the top of Edit Customer, beside the bill
  line: the link, a Copy button, and how many people have joined. It shows
  `referralLiveCount`, not `referralCount` and not the raw array — a referral the friend
  cancelled is revoked and one the office crossed off with the × is waived, and neither is
  money off anybody's bill.
  - ⚠ **Opening the form mints nothing.** The button mints it, once, when somebody
    actually asks for the link. Minting on render would write to Firestore every time
    anybody opened the most-opened form in the app, for a link most of those opens will
    never use. When there is no link yet the row says so and offers **Make their link** —
    an empty field beside a Copy button reads as the feature being broken.
- **In an email.** `{{referral_link}}` and `{{referral_button}}`, in the token picker
  beside the portal and Venmo ones. ⚠ **Her own RSVP template is not rewritten** — the
  top-up only ever fills a blank body, never replaces words somebody has written — so the
  tokens exist and putting one in the email is her edit to make.
- ⚠ **The customer is resolved by `hlxEmailCustomerItem`**, which refuses a phone matching
  two customers rather than picking the first. Seventeen numbers in the real book are
  shared and fourteen are two households, so through a `.find()` a parent is emailed the
  **child's** link and every $25 that friend earns lands on the child's bill for the whole
  season. That resolver is now two functions on one rule — the item form is the rule,
  `hlxEmailCustomer` is one line on top of it — because a caller that WRITES to the
  customer needs the id, and a second resolver written beside it is how one of them
  quietly stops refusing a shared phone.
- ⚠ **An unresolved customer emits nothing at all**, not an empty `<a href="">`. A dead
  button in a bulk send is a customer tapping something we sent them and landing nowhere,
  which they cannot tell from the scheme being broken.
- ⚠ **One place builds the address**, and it must stay byte-identical to
  `portalReferralLink` in `index.html` — the customer copies one out of their portal and
  the office sends the other, and two links differing by a slash are one referral that
  credits nobody. Suite 305 runs both and requires the same string out.

⭐ **THE RSVP BUTTON SHARES, IT DOES NOT JUST LINK** (added 2026-09-06, REF-12). Addie: the
`{{referral_button}}` in the RSVP email used to point straight at the customer's own
`/r/<token>` — which is the **friend's** quote form, so a customer who tapped their own
"Refer a Friend" button landed on a page with nothing for them to do. She asked for one
button that brings up the phone's real share menu — contacts and every app — rather than
a link, and rather than two separate hardcoded Text/Email buttons (which is what this
briefly became first).

- **Email cannot pop a share sheet itself.** The button now points at
  `/r/<token>?share=1` — the same token, a second door. The `/r/` reader in `index.html`
  (right where it stores the token for the quote form) checks for `?share=1` first: if
  present, it routes to the new `#/share?token=<token>` page instead and returns before
  touching `REFERRAL_LINK_KEY` at all. **Every `/r/<token>` link already out in the
  wild, without the flag, still lands on the quote form exactly as before** — same
  discipline as the old `?ref=` spelling still working forever.
- **The share page (`#page-share`) has one job.** One `navigator.share()` button, prefilled
  with the customer's own link and a company-voice line — *"You've been recommended for
  Christmas lights. Light your house with Highlighting Utah!"* — deliberately not
  mentioning the $25, which stays in the RSVP copy that explains the program to the
  referrer, not in the message that goes out to a friend. Choosing Messages sends it as a
  text, choosing Mail sends it as an email — the OS decides, not this code.
- ⚠ **Two taps from the email, not one, and that is a platform limit, not a choice.**
  `navigator.share()` requires an actual user gesture; a page cannot pop it on load. Tap
  the email button to open the page, tap Share on the page for the real picker.
- **No share sheet, no dead end.** A browser without `navigator.share` (most desktop) gets
  Copy Link plus the same Text-a-Friend / Email-a-Friend links as a fallback, built from
  `referralSmsHref` / `referralMailtoHref` — the sms: link doubles the body under both
  `?body=` and `&body=` since Android and iOS read different separators and no
  user-agent sniff is worth betting a referral on.
- **The Member Portal got the same Share button**, right in the Refer a Friend tab beside
  the existing Copy My Link, feature-detected the same way — never removed, never hidden
  behind it.
- ⭐ **AND THE TEXT/EMAIL PAIR IS GONE, NOT HIDDEN** (2026-09-07, REF-12). Addie: *"I
  don't want a text and email button I want to do a share link kind of thing than
  depending on if they choose to send it through email or text or whatsapp it will
  change how its sent. Whatsapp and text should be the same."* `navigator.share` is
  handed ONE line and ONE link, and whichever app is picked does its own formatting —
  which is what makes Messages and WhatsApp identical **by construction**, rather than
  by two builders in this file happening to agree. `referralSmsHref` and
  `referralMailtoHref` (the hand-rolled `sms:` / `mailto:` bodies, and the only place
  those two could ever have diverged) are deleted; a browser with no share sheet gets
  **Copy My Link** and a line saying to paste it wherever they like.
- Proved by Suite 308: the share flag is read and never leaks into the friend-facing
  session store, the router knows the route, `referralShareLine` is *run*, not regexed,
  both share buttons hand over the same line and link separately, no hand-rolled sms:
  or mailto: builder is left in the page, and both email renderers carry `?share=1` on
  the button while `{{referral_link}}` stays the untouched plain URL.

⭐ **A FRIEND WHO COMES IN THROUGH A REFERRAL LINK PAYS NO SETUP FEE** (added
2026-09-07, REF-29). Addie: *"Anyone that is enrolled by refer a friend will NOT be
getting charged for the 30 dollar installation fee. Can we also add that in the
text/email."*

- **The money.** `quoteChargesSetupFee` in admin.html — already the single shared
  function behind the quote-card checkbox, Add Customer from Quote, and the automatic
  conversion path (see "THIS WAS FOUR COPIES OF ONE MONEY RULE" a few sections up) —
  gained one more default: a quote carrying `referredByToken` is not charged the
  $30 setup fee, right beside the existing "a re-quote is never a join" rule and
  checked the same way. `referredByToken` is written on the quote itself the moment
  a friend submits the public form through a `/r/<token>` link (index.html), which
  is well before a referral is "earned" at install — this waiver does not wait on
  that.
- ⚠ **The office's own explicit answer still wins, in both directions**, exactly
  like the re-quote rule beside it: `chargeSetupFee !== undefined` is checked
  first and returns before the referral default ever runs. This is a default for
  when nobody has answered, not a hard block — if the office deliberately ticks the
  fee on for a specific referred quote, that tick wins. (Addie confirmed this is
  the behaviour she wants, rather than a rule with no override.)
- **The copy.** The friend-facing share message (`referralShareLine`, index.html)
  now says so directly — *"You've been recommended for Christmas lights. Light your
  house with Highlighting Utah! Sign up through this link and your $30 installation
  fee will be waived."* This is new: the message was deliberately built with no
  dollar amounts (see REF-12 above), on the reasoning that naming the referrer's own
  $25 credit there would read as self-serving. The $30 waiver is different — it
  benefits the FRIEND, not the referrer — so it stays out of self-serving territory
  and Addie asked for it by name. The RSVP email's own explainer to the referrer
  (the "$25 off your bill" line, and the share page's matching note) is unchanged.
  - ⚠ **The wording was NEGATIVE until 2026-09-09 and is now positive** (REF-36).
    It read *"you will not have to pay the $30 installation fee"*; Addie: *"lets
    reword the you will not have to pay 30 dollars installation fee cause not can
    be overlooked"*. Nothing about the waiver changed. The figure is still read
    from `NEW_MEMBER_FEE`, never typed, because it moved $30 → $25 → $30 in four
    days (MON-63/MON-64).
  - ⛔ **It was not being sent at all until 2026-09-09** — `portalShareLink` handed
    `navigator.share` a hardcoded sentence and `referralShareLine` was called by
    nothing. The account of that is the REF-35 bullet a few sections up; it is not
    repeated here. What this section adds is the check that now answers *"is the
    referral message actually going out"*: suite 308 RUNS `portalShareLink` with a
    fake share sheet and reads the `text` it was handed. Reading `referralShareLine`
    alone proves the sentence and nothing about who sends it, which is why two green
    suites missed it.
  - **The quote page the link lands on says nothing yet.** Addie asked for one line
    there too — *"Your $30 installation fee is waived"*, nothing under it — and it
    is **decided and not built** (REF-37): the public page cannot tell a real token
    from an invented one, and a link from a rotated season is deliberately still
    charged (REF-25), so the banner would promise a waiver the office then refuses.
    `docs/open-questions.md` **Q-032** carries the three ways out.
⭐ **AND THE LINK EXPIRES AT THE END OF THE SEASON** (added 2026-09-07, REF-25). Addie:
*"If referal link is from last year and they are using it than it should still charge 30
dollar fee. They should use there new referal link every year which should give new
referal links every year."* This narrows the rule directly above it.

⛔ **AND AN EXPIRED LINK NOW DOES NOTHING AT ALL** (2026-09-12, REF-42). Addie, asked
whether the person who SHARED a retired link should still earn their $25: *"No an old
link should not work but there should be a button to start new season which will update
everyones payments again and update new referall links for everyone."*

- ⭐ **The button she names already existed and already did both halves.** Start New
  Season resets the invoices and rotates every link (REF-28, directly below). Nothing was
  built for that half; what was missing was the credit.
- ⛔ **REF-25 settled the FEE and was silent about the $25**, so a retired link
  half-worked: the friend was charged the $30 and the referrer went on collecting the $25
  for the same link. One link, two answers. `creditReferralIfAny` refuses it now, through
  the same door as the other three refusals — recorded on the referrer's own record,
  stamped on the quote, and named in the Inbox.
- ⚠ **The Inbox note does NOT say "nothing is wrong with the link".** That sentence is
  true of the other three refusals and false of this one: the link is dead and the fix is
  to send the current one. Saying nothing is wrong is what would stop the one action that
  works, so the closing line is the caller's.
- ⚠ **It asks `holder.current`, never a year** — REF-28's own argument, one function
  along. Rotation stamps a past entry with whatever the customer had, so every link minted
  before the season stamp existed becomes a past entry carrying NO year; a year comparison
  reads that as "not old" and pays out on a dead link. A red-check caught exactly that
  sabotage passing, and the fixture for it was added rather than the check weakened.
- ⚠ **It is last of the four refusals, and the order only decides the wording** — all four
  end in no credit. Most-specific wins: somebody using their own retired link is told they
  used their own link, which is the fact still true after they share the new one.
- ⚠ **It reaches back over nobody.** REF-27 records that no customer holds a retired link
  yet, and `referralTokensPast` is filled only by that button, so this is forward-looking
  by construction rather than a rule applied to referrals already earned.
- ⚠ **A dormant bug was fixed with it.** `referralRotationUpdates` stores a retired
  entry's year as `season`; `referralHolderFor` read it back through
  `referralTokenSeasonOf`, which asks for `referralTokenSeason` — a field a past entry has
  never had. So every retired link reported its year as **null**, and the one sentence
  that names it could only ever give the vague wording. Invisible today because nobody
  holds a retired link; it would have shipped broken the first time the button ran.

- ⭐ **Start New Season is what hands out the new links** (REF-28). Addie: *"Can we just
  have a button we can push that says start new season and it will update everything?"*
  One press rotates every customer's referral link, stamps it with the season, and keeps
  the retired token so the $25 credit can still resolve it. **The season is the button,
  not the calendar** — the lazy year-turnover rotation this shipped with is REMOVED, not
  kept alongside: it fired on 1 January, weeks after somebody might have shared a link in
  December while that friend was still deciding, and it meant the button would rarely be
  the thing that actually rotated anything. Two triggers for one rule also let the browser
  and server copies take turns replacing each other's token, so a customer's link would
  change every time anybody looked at it.
- ⚠ **Every customer, not the ones in scope.** The rest of that handler is scoped to
  everyone-except-No because it resets SEASON state. A referral link belongs to the
  person, not to their answer — leaving the out-of-scope ones alone would let somebody
  who said No keep a link that waives the set-up fee for ever.
- ⚠ **It runs last, after the money, and a failure is reported rather than swallowed.**
  If the links fail the season is already correctly reset and pressing again finishes
  them; the other order risks the reverse. The count is named in the finish line so nought
  links is visible.
- ⚠ **And the confirmation says so.** That is the last screen before an irreversible
  write, and every customer's link being replaced is not something to find out afterwards.
- ⚠ **The cost, accepted knowingly: nothing rotates if the button is never pressed.** That
  same button resets every invoice, so a season nobody starts is broken long before a
  stale referral link matters.
- ⚠ **`referralTokenFor` and `ensureReferralToken` only ever MINT.** A record with no
  token gets one; a record with one keeps it, whatever year it is. `referralRotationUpdates`
  is the only thing that replaces a live token and Start New Season is its only caller.
- ⚠ **The season stamp is descriptive, not decisive.** Nothing about money reads it — the
  waiver asks whether a token is the one on the record right now (`holder.current`), which
  is a fact rather than a date comparison, and does not go wrong on the links minted before
  stamping existed which carry no stamp at all. The stamp is there so the office can be
  told WHICH season a retired link came from, and "an earlier season" is what it says when
  it does not know.
- ⚠ **Old tokens are kept, not discarded** (`referralTokensPast`, last five). The $25
  credit resolves a link back to whoever made it; throwing the retired token away would
  have quietly ended that credit for every link already out in the world. Addie ruled on
  the **fee**, not the credit, so a retired link still earns the $25. **That half is not a
  live question yet** (REF-27): no such link exists, so there is nothing to decide until
  next season.
- ⭐ **AND IT CLOSED A HOLE NOBODY HAD ASKED ABOUT.** The first version waived the fee for
  any non-empty token, so `/r/anything` typed into the address bar bought $30 off — the
  browser cannot tell a real token from an invented one by looking at it. The waiver now
  asks whether this is the link that customer holds right now, so an invented token and a
  retired one are both charged.

⭐ **AND THE CARD SAYS WHY THE BOX IS UNTICKED** (added 2026-09-07, REF-26). Addie: *"For
referals for not tickig the box the reason is refferal."* `quoteChargesSetupFee` answers
false for three quite different reasons — a re-quote, a referral, or the office having
unticked it themselves — and only the first had ever said so on the card.
`quoteSetupFeeReason` names the referrer where we know them, says *last season's referral
link — fee still applies* for a stale one, and *not recognised* for a token that matches
nobody rather than calling it a referral. It **describes, it never decides**: every branch
reads what `quoteChargesSetupFee` already worked out.

- Proved by Suite 310: `quoteChargesSetupFee` is *run*, not regexed, against a fixture
  book holding a live link, a stale one and an undated one — the office's-answer-wins
  ordering, the referred-quote default, the stale and unknown tokens both being charged,
  both override directions, and the re-quote rule's independence from the referral one
  all checked as separate cases; `quoteSetupFeeReason` is run for each of those; and the
  friend-facing message is built with the real `NEW_MEMBER_FEE` rather than matched for
  a literal, so it cannot freeze at an old figure.

⭐ **THE PORTAL ASKS WHICH SIDES, NOT JUST HOW MANY** (added 2026-09-06, OPT-02). This
reverses part of a decision made the day before the count-only design shipped —
worth reading both halves in order, because the second is not "the first one was
wrong," it is a second, narrower question the first one never claimed to answer.

- **2026-08-19, count only.** Addie: *"we need it to say 1, 2, 3, or 4 sides of the
  house ... so we dont have to guess if its the left or right side."* Her sheet had
  said "2 sides" for years; asking a member WHICH two would have invented a fact
  nobody had ever recorded, so `houseSides` became a plain count (1–4), read
  identically by `portalSideCount` (index.html), `houseSideCount` (admin.html), and
  `asCount` (functions/index.js) — all three tested against each other in Suite 63.
- **2026-09-06, named sides too.** Addie, asked directly how the crew is supposed to
  find the right side of the house from a bare count: *"how are we supposed to know
  which sides they want if it just says how many sides they want ... that's why we
  need them to say which side of the house they want done from were there front
  door stands."* This did not reopen the first decision — a count nobody ever
  recorded is still not manufactured for the ~956 existing records, so Edit and Add
  Customer still ask for nothing more than the count, unchanged. It answers the
  narrower question the count was never meant to: for a customer standing in their
  own portal, right now, which sides.
- ⭐ **2026-09-18, the quote flow asks WHICH too** ([[OPT-23]]). Addie: *"on quotes/ Requotes can we make front, left, right, back multiple optional choose"*, and *"is there a place on the quotes form that allows them to choose front, left, right, back with instructions that this is from the street view?"* The answer to the second was **no** — the free quote form has not asked about sides since 2026-09-03 (deliberately; it is in front of a stranger deciding whether to ask for a price, and that has not changed), and the **Install Details** form they fill in after approving asked only *how many*, as four radios. The Member Portal's Sides tab was the only place asking by name, so a customer who never opened the portal was never asked and the crew sheet printed a number.
  - ⛔ **The count is derived from the ticks, never asked separately.** `houseSides` still drives the price and the re-quote flag exactly as before; what changed is that the two can no longer disagree, because there is one read of the ticks and the count is its length. Asking both questions is how a record reaches the state `printSidesCell` refuses — a list of two under a count of three.
  - ⭐ **The street sentence is the portal's, word for word** ([[OPT-03]]). The two viewpoints are mirror images, so a named side with no viewpoint lights the wrong half of a roof on a coin toss — and one question asked two ways is how the two start meaning different things.
  - ⛔ **The names had to join the server whitelist.** `quoteSaveDetails` keeps one, and the emailed-link path that goes through it is the common one — the browser would have sent the names and the update would have dropped them, with nothing on any screen saying so. The same warning was already written above `houseSides` there.
  - ⭐ **One sanitizer** (`sanitizeSideNames`), lifted out of `portalSave`. A red-check then found a **third** copy already living in the re-quote comparison, which decides whether somebody is re-quoted by comparing two lists as *sequences* — its own ordering would have made a real swap of Left for Right read as no change, silently.
  - ⚠ **At least one side is refused, not defaulted**, and **Front is pre-ticked** — her *"1 side should be default"*, said by name. The office forms are untouched: Add and Edit Customer still ask a count and a list separately, with the fits-the-count guard between them.
- ⚠ **Additive, not a replacement.** `houseSidesList` (an array of `Front`/`Left`/
  `Right`/`Back`, oriented "as you stand at the street looking at your house") is a
  second field beside `houseSides`. The count alone still drives price and the
  re-quote flag exactly as it did before this shipped — nothing about that mechanism
  or its Suite 63 tests changed. A customer with a count on file but no list yet
  simply has "which ones is not on file" instead of a blank, never a claim that
  nothing is set.
- ⭐ **AND LEFT/RIGHT ARE READ FROM THE STREET** (2026-09-07, OPT-03). Addie: *"we should
  be calculating left or right from the street not the front door."* **The two viewpoints
  are mirror images**, so this decides which half of a roof is lit — standing at the door
  looking out, your left is the other side of the house. Street-facing is also the only
  reading the crew can act on, since they arrive at the kerb. The first version of the
  copy named no viewpoint at all for the two words that need one ("as you stand at the
  street" and then "Left/Right follow from there"). Nothing needed migrating: no house
  had been asked before the day it shipped. The Edit Customer note repeats the convention
  whenever a side that has a hand is named, or Left there and Left in the portal are
  opposite sides of one house.
- ⛔ **SWAPPING LEFT FOR RIGHT WAS NOT A RE-QUOTE, AND NOW IT IS** (OPT-04 on 2026-09-07,
  reversed by OPT-06 on 2026-09-10). Both are Addie's. The old ruling — *"For left and
  right side of the house on quoting those should usually be the same"* — is kept here
  because it is still right about what it was asked: the PRICE does not move, two sides
  of one house being near enough the same length. The new one answers a different
  question with the same words: *"A swap will be a requote cause we need to remark it."*
  A swap changes which roofline the crew hangs, somebody has to be told, and a re-quote
  is the only thing in this system that tells them. The *usually* in the old ruling was
  carrying the whole exception, and the exception turned out to be the common case.
- **The portal's Sides tab is checkboxes, not radios.** `tabPanel-sides` now shows
  four ticks (`class="portal-side-pick"`, `value="Front"` etc.) instead of the old
  four-radio count picker. `portalSidesPickedList()` reads the ticks and
  `portalSidesListFromValue()` sanitizes to `PORTAL_SIDE_NAMES`'s fixed order —
  dedup'd, capped at four, and stable regardless of tick order — so a record always
  compares and displays the same way it was saved, whichever order that was.
- ⭐ **2026-09-19, the Sides tab says what we already hold** ([[OPT-24]]). Addie:
  *"can we backfill the sides for existing customers"*. Nearly the whole book has a
  COUNT and no names, and this tab drew those customers **four empty boxes** — the
  same screen a record we hold nothing at all for gets. So the one number that
  decides their price was invisible on the one screen where they can change it.
  `portalSidesOnFileText()` fills `#sidesOnFileNote` with one of three sentences:
  the names, where a list is on file; *"We have 3 sides on file for you, but not
  which ones … as long as you still tick 3, your price does not change"*, where only
  a count is; and nothing at all where neither is.
  - ⛔ **THE ANSWER TO HER QUESTION IS A SENTENCE, NOT A WRITE, and the stored
    backfill is refused.** Filling `houseSidesList` from the count for ~956 houses
    would mean nothing anywhere could tell a name somebody GAVE from one we worked
    out — on the field [[OPT-03]] says decides which half of a roof gets lit.
    `printSidesCell` is built on exactly that distinction (`named.length === n`), so
    the crew sheet would start printing derived names as instructions. Same answer
    `whWireLabel` already gives for the wire, for the same reason: where the record
    does not know, say so. Asserted as a refusal in run-all Suite 63, so a later
    session has to meet the argument rather than find nothing in its way.
  - ⭐ **AND SHE CLOSED IT THE NEXT DAY** (2026-09-19, [[OPT-25]]): *"If they says 234
    sides leave them as it is just from here on it we want to make sure all future
    houses will be marked by the sides we click."* So: **no backfill, ever**, and the
    houses already down for 2, 3 or 4 sides are untouched — setting those to Front
    alone would have cut them to one side, changed their price and re-quoted them.
    ⭐ **What she asked for instead was already true at all three doors a new house
    comes in by**: the Install Details form opens with Front ticked and stores the
    names ([[OPT-23]]), Add Customer opens on Front through
    `houseSidesAutoFill(HOUSE_SIDES_DEFAULT)` and stores them, and the portal's Sides
    tab stores them. ⚠ **The one gap was the COUNT.** Add Customer kept a radio that
    could disagree with its own tick boxes — tick Front and Back while the radio still
    says 3 and the house is stored as three sides named twice, and `printSidesCell`
    then refuses the list and prints the bare number, telling the crew nothing about a
    house somebody had just answered for. `selectedSides` is the ticked names now when
    there are any, the same rule the other two doors already follow. ⛔ **Edit Customer
    is deliberately not changed** — that is her *leave them as it is*. ⚠ **And the
    radio still answers when no box is ticked**, because nought names is "nobody has
    said" rather than a house with no lit sides.
  - ⚠ **The office half was already done and is NOT this.** [[OPT-07]] fills the Edit
    Customer boxes from the count, front first, labelled — and a record opened and
    saved there does store that fill. That is the cost she took, one house at a time,
    with the boxes and the *"nobody has said which sides"* line in front of whoever
    pressed Save. What has no such person behind it is a sweep over the book, so the
    invariant Suite 63 holds is narrow and exact: `houseSidesAutoFill` only ever
    reaches `houseSidesShowList` — it paints boxes and is never handed to a write.
  - ⛔ **And the portal deliberately does NOT pre-tick.** The person ticking here is
    the customer, so a pre-ticked box saved without reading becomes THEIR answer.
    A sentence tells them what we hold and leaves the answer theirs.
  - ⚠ **Re-drawn after the save mirrors the record**, not before: the boxes are
    already right, so what has to move is the sentence above them, which otherwise
    still reads *"we have 3 on file but not which ones"* under the word **Saved.**
- ⚠ **The confirm dialog fires on a COUNT change, never on naming alone.** The common
  first save, for every one of the ~956 existing customers, is filling in WHICH
  sides for a count that was already accurate — that must not trip the same
  "you will be re-quoted, price may change" warning as an actual count change nobody
  asked for. The save handler compares both `pickedList`/`beforeList` (did the names
  change) and `pickedCount`/`beforeCount` (did the count change) for the "nothing to
  change" case, but only opens the confirm — and only creates a new `quotes`
  re-quote doc — when `pickedCount !== beforeCount`. This mirrors, on purpose, the
  server's own re-quote condition (`asCount(updates.houseSides) !== before`) rather
  than inventing a friendlier rule that could disagree with it.
- ⚠ **Validated server-side, same discipline as the count.** `portalSave`'s `sides`
  section reduces whatever array a browser sends to the four known names, in
  canonical order, dropping duplicates and anything unrecognized — a stray value or
  a doubled tick must not reach a crew card. **The list wins the count when both
  arrive**: `updates.houseSides = sanitized.length` after the list is cleaned, so a
  stale page or a tampered request sending a mismatched count and list is resolved
  in favor of the list, which is the one a person actually ticked box by box. An
  empty list after sanitizing deletes `houseSidesList` rather than storing an empty
  array, and falls back to the count the request carried.
- **Scoped to the Member Portal only, on purpose.** Add Customer, Edit Customer, and
  the quote-conversion side-picker are untouched — Addie's request was framed as "in
  member portal," and those three sit over records nobody has been asked, where a
  default or an invented list is exactly the mistake 2026-08-19 was written to
  avoid.
- ⭐ **AND THEN THE OFFICE GOT THE SAME FOUR BOXES** (2026-09-10, OPT-05). Addie: *"in
  costumers it says sides of house 1234 which we can keep but can we also choose which
  sides like front,left side, right side, back in costumers?"*, then *"Then sides will
  automatically choose based on how many sides we chose"*, then *"if I choose a new side
  on someones house which should be multiple choose then it will send the house to
  requote indicating New Side."* **This supersedes the bullet above** — Add Customer and
  Edit Customer now write `houseSidesList`, and Edit Customer's read-only "From their
  Member Portal" line is gone, replaced by four tick boxes. The old reasoning is kept
  because it is still the guard: nothing is filled in by OPENING a record, so a phone
  number corrected on a house nobody has been asked about still saves with no list.
  - **The count and the four names are one answer.** Picking a count ticks the sides
    that count means; ticking boxes moves the count to match. The count is what drives
    the price and the re-quote flag, so it can never be left saying something the ticks
    contradict — the state that shows a customer an identical Now/New line in their own
    portal and then files a re-quote nobody asked for. Unticking everything leaves the
    count alone: nought is not a house, and an empty list is the form saying *which*
    sides are not on file, not how many there are.
  - **The fill order is Addie's own, from 2026-08-18**: *"3 sides then front of house,
    right side of house and left side of house is all checked."* Front, then right, then
    left, then back — the same order `rbSidesFromNote` already reads her sheet in
    (`RB_SIDE_ORDER`). ⚠ The boxes are DRAWN in that order rather than in the canonical
    storage order, because a fill that visibly skips the second box reads as a bug. What
    is STORED is still canonical `Front/Left/Right/Back`, the order the portal and the
    server both sanitize to.
  - ⚠ **An auto-fill is not the guess 2026-08-19 refused, and the difference is that a
    person can see it.** A count picked in the office moves four boxes on screen in front
    of whoever picked it, and they can change any of them before saving. What that
    ruling refused was a list invented for records nobody had been asked about — which
    is why opening a record still fills in nothing.
  - **Adding or removing a side raises a re-quote from the office**, labelled **New
    side** (or **Fewer sides**) on the quote card, and the card says *the office changed
    this — they have not been told*, because Edit Customer tells the customer nothing
    while the portal warns them. ⚠ **A same-count swap does not** — OPT-04 stands, and
    the office condition is the count, exactly the condition the server applies to the
    portal's own sides save, so the two routes into a re-quote cannot disagree about
    which changes cost money.
  - ⚠ **A stored list that does not fit the count is not shown and is cleared on save.**
    That state was reachable before this form could write the list. The count wins here
    and the list wins on the server, and both are right: each defers to whichever answer
    was given most recently.
  - ⭐ **AND THE BOXES OPEN FILLED IN** (2026-09-10, OPT-07). Addie: *"can you fix record
    fills nothing in?"* A house with no names on file opens showing the sides its count
    means, front first. **This reverses what shipped hours earlier**, and the reversed
    reasoning is kept because it names the real cost: this form is opened dozens of times
    a day for reasons that have nothing to do with lights, so a saved record now carries
    a front-first guess unless somebody corrects it. Two things make that affordable and
    **neither is optional** — filling in a blank does not count as a change (so none of
    it raises a re-quote; without that clause it would post a quote card for the whole
    book), and the line under the boxes says *nobody has said which sides — these follow
    the number above*, so a guess never wears the words of an answer. A stored list that
    fits the count is shown as-is and the note then says it is what is on file.
  - ⭐ **WHAT COUNTS AS A CHANGE IS ONE RULE IN THREE FILES** — `houseSidesChanged`
    (admin.html), `portalSidesChanged` (index.html), `houseSidesChangedServer`
    (functions/index.js). A count change is a change; a swap at the same count is a
    change (OPT-06); filling in a blank, or losing a list, is not. ⚠ It decides whether
    somebody is re-quoted, so the three copies are **swept against each other over 576
    combinations** in Suite 313, the way money-parity sweeps the invoice maths, and the
    sweep asserts they are RIGHT as well as equal. Change one, change the other two, in
    the same push. ⚠ All three compare the lists as joined strings, so every caller
    sanitizes to canonical order first.
  - ⭐ **AND IT IS ONE FIELD BOTH WAYS** (2026-09-10, OPT-08). Addie: *"any changes to
    what side on member portal should go to requote and update in costumer. And vice
    versa any changes in costumer should show in member portal."* This was already true
    and is now asserted: `portalSave` writes `houseSidesList` onto the customer record
    and Edit Customer reads it straight back, and the field is in `PORTAL_READ_FIELDS`
    so the office's own answer ticks the customer's boxes. ⚠ **That whitelist fails
    silently** — drop the field and the Sides tab opens blank for everybody, which reads
    exactly like a customer who has never answered, so the office would set the sides,
    the customer would see none, and each would think the other was wrong. Checked by
    name for that reason.
  - Proved by Suite 313 (the four boxes, the fill order, the wiring, the open-modal read
    AND its note, the three-way sweep and the two-way field, all *run* against jsdom
    holding the page's own markup) and Suite 108 (the save handler, *run*: the list is
    written, a new side raises a re-quote carrying both counts and `by: 'office'`, a swap
    raises one too but is not labelled *New side*, naming a blank house raises none, and
    an untouched form writes nothing).
- Proved by Suite 63 (repointed for the checkbox UI and the count-vs-list save
  logic) and the new Suite 309 (the server-side sanitize step, *run*, not regexed:
  canonical ordering, dedup, the list overriding a mismatched count, and the
  empty-list fallback).

⭐ **AND THE CREW IS FINALLY TOLD WHICH ONES** (2026-09-11, [[OPT-09]]). Addie: *"for
sides can you mention which side they want looking from there street? so is it left side
from looking at your house from the street kind of thing."*

- **What was wrong.** Every screen above learned the names and the printed sheet never
  did. Its Sides column called `printSideCount`, which returns the COUNT — so a house
  that had said Front, Left and Back reached the kerb as the number **3**, and this is
  the season the crew works off paper alone. That is [[OPT-02]]'s own question — *"how
  are we supposed to know which sides they want if it just says how many"* — still
  unanswered in the one place it is asked.
- **`printSidesCell`** (renamed from `printSideCount`, because the old name no longer
  described what it returns) prints the names when `houseSidesList` holds exactly as
  many as the count, and the number otherwise. ⛔ **It never prints a list that does not
  fit the count** — two names under a count of three is a claim that cannot be true, and
  records really can be in that state because the count is far older than the list. The
  count wins, the same way round as [[OPT-07]]; a list trimmed to fit would be an answer
  nobody gave.
- **The viewpoint is on the column and on the labels**, not in a note beside them. The
  heading reads **Sides (from street)**, and Add and Edit Customer's tick boxes read
  *Left side (from the street)* / *Right side (from the street)*. [[OPT-03]] settled that
  left and right are read from the street and the portal says so in a sentence; the
  office's boxes said it only in grey text underneath, and paper carries no note at all.
  The two readings are mirror images, so the word alone decides which half of a roof gets
  lit by a coin toss.
- ⚠ **Nothing about the stored values changed** — the four names, the count, the
  re-quote rules and every gate on them are untouched. This is what is SAID, not what is
  kept.
- Proved by Suite 104, *run* against the real helpers (the names on the sheet, the
  fallback to the number, a mismatched list, a value nobody offers, and the heading), with
  the crew-sheet fixture given a list so the check cannot pass on the old behaviour.

⭐ **THE PORTAL SAYS WHEN A BALANCE IS ACTUALLY DUE** (added 2026-09-02, MON-57). Addie:
*"I want to make it clear to the member that this is there payment however they do not need
to pay until after they get an invoice from us."* The payment card said **Current Balance**
from the moment a house was priced — months before the nightly run bills anybody — so a
customer signing in during October read a figure that looks due today, above a pay button.
Until the bill goes out the label reads **Your Price This Season**, and the customer is told
in as many words what the number is and when it is due.
  - ⭐ **IT IS A POP-UP, AND ONLY ON RSVP APPROVE** (changed 2026-09-03, MON-59 then
    MON-60). It shipped as an inline box under the amount; Addie asked for it to be louder
    — *"make it more obvious... like a popup"* — and then, having seen it fire on every
    ordinary sign-in, *"This should only pull up when they push RSVP Approve. It should not
    pop up every time they open there member portal."* It is `#portalPriceModal`, raised
    only by `openPortalAfterYes` — the RSVP email's yes branch, which is "RSVP Approve" in
    the one sense this codebase names. One dismiss button, never a second **Pay now**: the
    real pay buttons are already on the same screen.
  - ⚠ **THE LABEL IS NOT GATED BY THAT.** "Your Price This Season" still replaces "Current
    Balance" on an ordinary sign-in — only the interrupting dialog is scoped. Somebody
    signing in normally reads the right figure under the right heading; they are simply not
    stopped to be told it.
  - ⚠ **THE DEFAULT IS SILENCE.** Every other way into the portal — a phone-and-name
    sign-in, a saved-token auto-login, the post-payment RSVP ask, the in-portal Changes tab
    — passes nothing, so forgetting the flag means *never shows* rather than *shows every
    time*. That is the cheap direction to be wrong in.
  - ⚠ **It sits BELOW the gate-code dialog and the arrears lock** (z-index 399 against 400
    and 401). All three can be raised on one portal load; the other two outrank it — one is
    a question they must answer, the other blocks the season.
  - Driven by `billIssued`, a boolean `portalInvoice` derives from the invoice's own
    `invoicedAt` — the same stamp the due date and the Overdue flag are measured from, and
    the one Start New Season clears, so it answers about *this* season.
  - ⚠ **It never hides the pay buttons.** Paying early is real and allowed.
  - ⚠ **It is silent when they owe for last season.** A carried debt is on this year's bill
    before this year's bill is issued, so the flag is honestly false while the money is
    payable *now* — and that customer is being held off the schedule until they pay it.
  - ⚠ **Read as `=== false`, never `!billIssued`.** A field that never arrived means *we do
    not know*, and telling somebody holding a real invoice that they need not pay it is the
    expensive way to be wrong.

⭐ **A RETURNING CUSTOMER IS ONLY BUILT FOR IF THEIR SET ACTUALLY CAME BACK**
(2026-09-03, WH-24). Addie, after confirming one customer for the season and finding him
on the warehouse list: *"it should only be sent to warehouse if there is any sort of
change from last year. If nothing changes than nothing is affected."*
  - **What was wrong.** Four places — the office RSVP dropdown, quote approval, the RSVP
    link, and the shared season rule on both sides of the wire — asked
    `was 'no' && !needsLightRecycle` and read the **cleared** flag as proof the warehouse
    had pulled the bundle apart. It is equally clear when **nobody ever queued a
    recycle**, which is the ordinary state of somebody marked no by hand or by an import.
    Confirming them then built a second bundle for a house whose first was on the shelf.
  - **What decides it now.** `rejoinNeedsBuild` (admin.html) and `rejoinNeedsBuildServer`
    (functions/index.js) require `lightsRecycledAt` — the stamp every completing recycle
    writes. A queued recycle still means "the warehouse owns that bin, leave it alone".
  - ⚠ **The strict direction has a cost, taken knowingly.** A recycle completed before
    that stamp existed leaves no evidence, so that customer returns with no build queued
    — a crew at an empty bin, which is the worse failure. Accepted because the population
    is empty in practice: a plain no **deletes** the record, the keep-them path has always
    stamped, and the crew portal is unused this season. If a house is ever hung with
    nothing built, this is the line to look at — do not go back to reading the flag.
  - ⚠ **The badge was never broken.** No badge on a warehouse row means `lightsChangedAt`
    is unset — nobody has changed those colours, through any door. That is how this was
    diagnosed.

⭐ **AND A HOUSE CAN BE TAKEN OFF THE BUILD LIST WITHOUT CLAIMING A BUILD** (WH-25).
**Not needed**, beside Mark Done on the warehouse row. Mark Done stamps
`lightsMarkedBuiltAt`, so it was the only way off and using it dated a bundle nobody
made. This clears the flag and the queue date, stamps nothing, asks first, and writes the
reason to the activity log. It leaves `buildTopUpFromFeet` and `binLabelNumber` alone —
those describe a bundle actually made or a bin actually labelled.


⭐ **AN ADD-ON IS NOT A REBUILD, AND NEITHER ANSWER IS PRE-PICKED NOW** (2026-09-11,
[[QT-46]]). Dax: *"if they approve also, it should go into build for just how many feet
the system measured dont build the entire house again because we only need the added on
part to be build then just thrown into the bin"*, and *"it should be set up the same as
the other quotes"* — so a re-quote the customer raised still travels the ordinary quote
path (they approve, the office applies it), and what changes is only what the warehouse
is told to make at the end of it.
  - ⚠ **THE PORTAL NEVER SAID WHICH KIND IT WAS.** `requoteKind` was written only by
    the office’s own `askRequoteKind`, so a re-quote raised from the portal’s own sides
    picker arrived carrying no kind at all — and the apply popup pre-selects **recycle
    their old set and build a new one** for anything whose kind it does not know. Approve
    one added side and the warehouse was told to rebuild the whole house, which is the
    sentence above written as code.
  - ⭐ **`requoteKind: 'addition'` IS WRITTEN AT THE PORTAL’S OWN CREATE, AND ONLY WHEN
    THE COUNT WENT UP.** Sides can come DOWN, and that is not an add-on: nothing extra is
    made and their old set genuinely does come back. A blind `addition` would put the
    wrong answer in front of the office for exactly the customers having lights REMOVED,
    which is this fix pointing the other way. A reduction leaves the kind unset and the
    office decides, which is what happens today.
  - ⛔ **AND AN ADDITION PRE-PICKS NOTHING AT ALL.** [[QT-07]] is NOT reversed — the
    add-on’s footage is still TYPED rather than calculated, so pre-selecting the add-on
    would tick a radio whose box is empty and then refuse the button, which is a worse
    start than no answer. What changed is that the REBUILD is no longer pre-picked
    either, and the note beside it says why: *"Raised as an addition, so this is NOT
    pre-picked — it would rebuild the whole house."* It stays one click away for the
    office that knows their old set is coming back too.
  - ⛔ **PRESSING APPLY WITH NO ANSWER CHOSEN IS REFUSED, NEVER SILENTLY RECYCLED.** With
    neither radio pre-picked, the old fall-through would have recycled and rebuilt by
    default — the one outcome this change exists to stop, reached by nobody deciding
    anything. It names the three answers and puts the cursor in the add-on box.
  - ⚠ **NOTHING ELSE MOVED.** A price-only re-quote still pre-picks Nothing, a move still
    pre-picks recycle-and-rebuild, and `askRequoteKind` is untouched. Suite S107 RUNS the
    popup against a fake DOM rather than matching its source, because every claim here is
    about which radio is ticked on screen; S114 was REPOINTED, not weakened — it was
    pinned to the exact sentence *"Raised as an addition to the same house"*, which this
    change rewrites, so it reads `/Raised as an addition/` now. The §7 slow-fuse shape
    again. 2 sabotages red-checked, each proving admin.html came back byte-for-byte.
**Last season's unpaid bill is carried, not written off** (2026-08-31, MON-31/MON-32).
Start New Season used to write `install: newInstall, deposit: 0` over every invoice, so a
customer who never paid opened the new season owing this year's charge and nothing else —
the debt gone from the books for all ~967 customers, surviving only inside a
`yearlySnapshot` nothing bills from. It is now carried onto the new invoice as **its own
line in the fee ledger**: a `changeFeeNotes` entry with `kind: 'arrears'`, reading
*"Unpaid balance carried from the 2026 season"*, worth whatever `balanceDueAmount` said
was left. Nothing about the formula above changed — the ledger was already counted
everywhere, already survives both invoice rebuilds, already prints as its own row on the
invoice, and already reaches the customer's portal.

⭐ **A DEBT CAN ALSO BE TYPED IN BY HAND** (added 2026-09-01). Both automatic routes read a **saved snapshot** — Start New Season carries the balance it sees at reset, and the Arrears Backfill repairs seasons reset before 31 August. A debt from a season with no snapshot behind it could be recorded nowhere. **Edit Customer → "Owed from a previous season"** fills that gap: amount + which season, saved with the rest of the form.
  - ⚠ **It is tagged `source: 'office'`**, and that tag is what lets a typed-in debt and an automatically carried one coexist on the same invoice. The Edit Customer rebuild drops only `manual` fees and only `arrears` lines the office typed, so a balance Start New Season worked out from the books **survives an ordinary save**.
  - ⚠ **The Fees box beside it cannot do this job.** A manual fee raises what they owe and does **not** hold them out of the season — so a crew would still be sent.

⭐ **A CARD GOES RED WHEN SOMEBODY IS SERIOUSLY BEHIND** (added 2026-09-01). Addie: *"turn everyone that hasn't paid from last year or is 60 days over there payment as red for there card."* In **All Customers**, a row gets a red left bar and a pink tint when either is true:
  - they **owe from an earlier season** (`houseOwesFromLastSeason` — the same rule that holds them out of the season, so the card and the hold can never name different people), or
  - their bill is **past 1 April** and is still not settled — the morning the late fee lands. (⚠ **Changed 2026-09-11 with the payment terms.** It used to be 60 days after the invoice, which under 30-day terms meant "a month past due" — the shape she asked for when she said *"no 60 days after invoice goes out"*. Moving payment to February kept the shape and broke the arithmetic: sixty days after an October invoice is December, so the whole book would have gone red over Christmas while nobody was late at all.)
  - ⚠ **It is not the Overdue flag.** That one turns on the day after the invoice's own due date at the end of February; this one waits the further month Addie gives them before a fee. Reddening everybody on 1 March would say nothing the Overdue column does not already say.
  - ⚠ **Paid in full is never red**, whatever the dates say, and neither is a bill that was **never issued** — that has not gone out, so there is nothing to be late for.
  - ⚠ **A bar and a tint, not red text.** The row already uses colour for the RSVP and invoice pills; recolouring those makes an overdue customer's answers unreadable.

⚠ **"CARRY" IS NOT A STEP THE OFFICE TAKES.** Addie, questioning it: *"I still don't see the use for carry I just think that should just stay on there account until they pay."* That is exactly what happens — carrying is the *mechanism* by which the debt stays on the account, run automatically inside Start New Season's invoice reset. Without it the reset zeroes the debt along with everything else. The one-off **Carry** button in the Invoices tab is not an ongoing tool: it repairs only seasons reset before 31 August, when the reset wrote debts off. Once used, or once it reports nothing to repair, it is finished.

⭐ **THE YEAR ON THAT LINE IS PINNED TO THE DEBT, NOT TO THE CALENDAR** (added 2026-08-31). Addie: *"if it is 2028 but they haven't paid in 2025 than that does not change every year."* The arrears note carries its own `year`, stamped the first time the debt is carried and **preserved on every reset after that** while it stands. Relabelling it each season would erase how old the debt is — which is the one thing that tells the office whether to chase it or write it off.
  - **Earliest year only, for the whole lump sum.** A customer unpaid across several seasons shows the year they *first* fell behind. That falls out for free from there being exactly ONE arrears note per invoice — Start New Season **replaces** it rather than appending — so "the note's year" and "the earliest unpaid year" are the same fact, as long as it is preserved rather than rewritten.
  - **A note written before the field existed reads its year out of its own sentence** ("Unpaid balance carried from the 2025 season"), rather than showing blank on an invoice nobody has touched since.
  - **It shows in four places**, all from `arrearsYearOnInvoice` / `houseArrearsYear` so they cannot name different years: the reason a customer is held out of the season, the Unpaid badge on their row, the invoice status cell, and the held-customers list.

**After they pay last season**, the invoice is re-read and the chooser rebuilds from it:
the last-season option disappears and the payable figure becomes what is left of this
year. ⚠ `portalPayableNow` falls back to the whole balance when the carried amount is
gone — the scope is still `arrears` at that moment, so a naive read returns 0 and shows
the customer nothing to pay. A part payment leaves the option up for the remainder
(MON-52).

⚠ **Changing the amount takes the PayPal buttons down and puts them back** — because the
card button creates its order when the inline form OPENS, not when it is submitted. Once
that form is up it is bound to the amount chosen before it, and nothing in the browser can
revise an order PayPal has already created. Every control that changes what will be
charged (the choice, the tip buttons, a typed tip on leaving the box) calls
`resetPaypalButtons` (MON-50).

**Paying it: one season at a time.** While last season's carried balance is outstanding,
the portal's payment button charges **exactly that** and says so in words — the season it
is for, that it is *not* a second charge for this year, and what this year's amount will
be next. Once it is paid the same button comes back offering this year's. The customer is
never asked to type an amount, so "did they pay in full" is never a judgement call
(MON-37). `arrearsOutstanding` in js/money.js and `arrearsOutstandingServer` in
functions/index.js are swept against each other by money-parity — this one decides what a
card is actually charged.

**Entering a debt from before the app tracked it:** Edit Customer → *Owed from a previous
season*. It writes the same kind of carried line, so it holds them out of the season too.
The Fees box cannot do this — a manual fee raises the bill and does not hold anybody
(MON-36).

⚠ **The backfill button is NOT a pending task** (MON-51, 2026-09-01). Addie: *"I'm not
going to do carry cause we did not have this website last year there is nothing to
carry."* The book only started on this site, so no invoice carried a 2025 balance for the
snapshot to hold. **Nothing is carried today** — the hold releases everybody, Owes from
last year is empty, and the two-button payment choice never appears. It all begins working
by itself at the END of this season, when Start New Season carries anyone who has not paid
for 2026. Do not chase her to press the button.

⚠ **The 2026 season was reset before this shipped**, so those balances were written off
and survive only in the snapshot. **Invoices → Start New Season → Carry last season's
unpaid bills** is the one-off repair: it reads the snapshot, shows what it would do, and
on a typed CARRY writes the same `kind: 'arrears'` lines the reset now writes itself. It
skips anyone already carrying a line — re-checked against a fresh read at write time — so
running it twice cannot double a debt (MON-33).

**And they are not scheduled until it is paid** (RS-24/RS-25). Addie: *"If they didn't pay
last year they should not be scheduled to be hung."* `isOutForSeason` asks
`houseOwesFromLastSeason`, so a debtor gets no crew, no bundle and no route **even if they
RSVP yes** — a yes is not a payment. Money is read oldest-debt-first, so "have they paid
for last year?" is one subtraction: paid plus credits against the carried amount. A
part-payment releases nobody (*"needed to pay 800 and paid only 400... we cannot schedule
them"*). There is **no override button**; the hold lifts when they pay, or when the office
credits the amount off, which is money on the invoice rather than a hidden flag.
Everybody held is named, with the amount and a phone number, under
**Schedule → Owes from last year**.

⭐ **AND THE CUSTOMER IS TOLD, ON THE RSVP, RATHER THAN PROMISED A CREW** (added
2026-09-01). This is the half that was missing. The RSVP confirmation ended on *"We'll
get you scheduled!"* — so the one group guaranteed **not** to be scheduled was the one
being promised an install. Nothing on either side said otherwise: the office saw them
under Owes from last year, the customer saw a tick and a thank-you, and the two only met
in December in front of a dark house. A yes from somebody carrying a debt now reads
*"we've got your yes"*, then the amount, the season it is from, and that we cannot book
the install until it is settled; the button offers the balance instead of a generic
portal link. **Both** screens changed — the follow-on *"That's all, thanks"* message was
where the promise actually lived, and fixing only the first would have left it as the
last thing they read.
  - ⚠ **Their yes is still recorded.** `portalRsvp` writes the answer before this screen
    is drawn. RS-24 holds them on the money, never on the answer.
  - ⚠ **This is not MON-34's automatic chase**, and the distinction is the whole of why
    it was safe to build. Nothing is *sent* — no email, no text, no note. It is one
    sentence on a page the customer opened themselves, and MON-34's own reasoning
    already rests on them being able to *"see and pay it in their portal"*.
  - ⚠ **Silence is the fail-safe here**, deliberately the opposite direction to the
    season hold. `portalRsvp` returns `arrearsOutstanding` from the shared rule and
    reports nought if the invoice cannot be read, which leaves the original wording
    untouched. Holding somebody who paid costs them their lights; **telling somebody
    they owe money we cannot prove they owe is worse than not warning them at all**.
  - ⚠ **It reads the bill the house is ON** (`billToPhone` before the house's own key),
    which is RS-24's rule verbatim: if Dana pays for Kyle and Dana did not pay, Kyle's
    lights were not paid for either.
  - ⭐ **And the same is true of the second door: approving a quote.** For an existing
    member `quoteRespond` writes `seasonYesUpdates`, so approving **is** a yes and RS-24
    holds them exactly as it does an RSVP yes — while all three approval endings promised
    an install. Fixing one door and leaving the other is half a fix, and would leave two
    screens making opposite claims about one rule. `arrearsForCustomer` on the server is
    the one lookup both doors call; `quoteScheduleSub` in index.html is the one wording
    rule all three endings call. It reports nought — so the original wording stands — for
    a decline, and for an approver we cannot identify (`alreadyMember` is deliberately
    wider than `memberRef`: a quote can say "this became a customer" without saying who).
  - Proved by `test/rsvp-arrears.spec.js` (twelve browser checks — every claim is words
    on a screen) and the `portalRsvp`/`arrearsForCustomer` sections of
    `arrears-hold.test.js` (the server half, which no browser spec can reach).
    19 sabotages red-checked.
    - ⚠ **Two of the three quote endings are only covered structurally**, and that is
      stated rather than glossed: the member "keep everything the same" ending and the
      portal's own `quoteApprovedMsg` need stub shapes the suite does not build, so all
      that is asserted is that they still route through `quoteScheduleSub`. That catches
      a revert; it does not prove what renders.

⚠ **`houseArrearsOutstanding` asks `arrearsOutstanding` from js/money.js** rather than
subtracting for itself. It hand-rolled `owed - (deposit + credits)` in plain floats while
the shared rule works in whole cents — the guard above it meant the two could not yet
disagree, but a second copy of a money rule is what this repo forbids, and the next change
to the rule would have moved only one of them.

⚠ This is **not** `houseIsOnTheBill`, which decides who is *charged* — and for these
customers that answer is emphatically yes. Folding the two together would write the debt
off again by the back door.

⭐ **ONE TAB PER HOUSE ON THE BILL, IN EDIT CUSTOMER.** A payer can be billed for several
houses — a parent paying for a child, a landlord paying for tenants, a cabin as well as a
house — and until 2026-08-26 the only way to edit the second one was to close the form,
find them in All Customers and open it again. A strip of tabs across the top of Edit
Customer does it in one click, and a **bill line** underneath names the balance, whose
bill it is, and how many houses the money covers. Both are hidden for a single-house
customer, because *"this bill covers 1 property"* is a row of chrome and no information —
the bill line still shows, because *what do they owe* is asked of them just as often.

- ⛔ **THE STRIP AND THE BILL ARE TWO DIFFERENT LISTS, DELIBERATELY.** The tabs are the
  HOUSEHOLD (`editCustHouseholdHouses`); who is charged is `houseIsOnTheBill`, the same
  rule the invoice and the nightly run read. They key off the same bill
  (`editCustBillKey` — `billToPhone` first, the house's own `custInvoiceKey` second), so
  they can never disagree about WHICH bill a house is on, only about who inside it pays.
  Reading the tabs off `billedHousesFor` was tried and was wrong: on the owner's own
  four-Anderson household the strip came back with three tabs and Ryan simply gone —
  right for the invoice, wrong for a screen the office has to be able to open him from.
- **A house that answered a flat No is off the strip entirely** — they are out of the
  season. **A Back next year house stays, struck through, reading `Not billed`** in place
  of its price. ⚠ Not *beside* its price: a house nobody is charging, wearing a figure, is
  the strip contradicting the invoice under it. ⚠ And a house that was **hung** and then
  said Back next year is `completed`, so it IS billed and is NOT struck through — Addie:
  *"if they were already hung and then pushed back next year than they should still be
  charged."* That clause is why `editCustTabNotBilled` calls the shared rule instead of
  re-testing the RSVP itself.
- **The payer is starred, tinted, sorted first and says *Pays the bill* in words** — a star
  alone is a symbol somebody has to have been told the meaning of, on the one fact here
  that decides where money lands. It is `payerHouseOf` (lowest customer number), picked
  from the BILLED houses rather than the household: letting a house that is not paying win
  that sort would put the bill in the name of the one person not on it.
- ⚠ **The count in the bill line counts BILLED houses, not tabs.** *"Covering 4 houses"*
  over a figure for three is the rows-not-adding-up problem, in office clothes; it reads
  *"covering 3 houses, 1 not billed"*.
- ⚠ **The strip is hidden entirely while a re-quote is being applied.**
  `showApplyRequoteChoice` opens this form and then writes the new price, footage, address
  and colours into it — a tab click refills every field from the record, throwing the new
  price away, while four module-level re-quote values ride across onto the sibling house.
- ⚠ **It is one form repointed, never a second editor.** A tab click is
  `openEditCustomerModal` again, which already refills all forty controls, re-reads the
  invoice, clears both file inputs and re-captures the stale guard. Anything bound inside
  it must be bound **once** — that function runs on every tab click, and re-binding is the
  accumulating-listener bug that put 2815 writes behind one drag in the Inbox.

**Credits** (`credits`/`creditNotes`) never push the balance below $0 — anything left over becomes `carryoverCredit` on the customer, applied to their *next* invoice, not refunded.

### A dollar figure somebody typed is read or refused, never guessed (break-test fixes, 2026-10-29)

Every money box used to keep the digits and dots and call what was left a number, so "abc"
wiped a deposit, "-100" became 100 and "(50.00)" became +$50. `parseTypedMoney` is the one
reader now: it strips only `$`, spaces and thousands commas, rounds to whole cents through
`centsOf`, reports a negative as a negative, and refuses everything else (including "2,50"
and anything over $1,000,000 — which is how a phone number in an amount box arrives).

- **Import Payments** (Invoices › Import / Export): the Phone and Amount boxes are chosen by
  their **headings** (`paymentImportGuessColumns`), never column 0; an unrecognised heading
  leaves the box on "choose" and Import refuses until it is chosen, and refuses outright
  when both boxes name the same column. Every row is checked before anything is written: a
  refund ("(50.00)", "-25") or an unreadable amount is **listed by sheet row and not
  imported**, and a payment far above that customer's balance (more than double it and over
  $100 past it) is asked about first — Cancel imports nothing. The "already imported" tag is
  built from the **row's own contents** (`paymentImportRowKey`), so the same export saved as
  "venmo (1).csv" is recognised; two identical rows in one file are still two payments. Tags
  saved before this change are still recognised. Suite 391.
- **Invoice Bulk Update** (Customers › Bulk Updates) no longer overwrites an EXISTING invoice
  with blanks (`invoiceBulkRowPlan`): a blank Amount leaves `install` alone, a blank Name or
  Email leaves the invoice's, and an Amount that is not a dollar figure or is negative LEAVES
  THE ROW ALONE and names it in the status line. A phone that pays for more than one house
  is left alone too — change the price on each house instead. A brand-new invoice is still
  created as before. Suite 392.

### The rest of the break-test fixes (2026-10-29)

The admin portal was driven with ordinary mistakes (double presses, half-typed numbers, the
wrong customer open) and every hole that let a mistake corrupt data was closed. None of these
changes a rule; each makes an existing rule hold when somebody slips.

- **Customers** (Add / Edit Customer): a changed phone must be ten digits (or eleven with a
  leading 1). A Bill To of the customer's own phone is saved as none; a Bill To that loops back
  to the customer is refused; an unknown payer number is asked about first. Deleting or merging
  a customer rebuilds every bill the house was on (`syncPayerInvoice` with `removedIds`), and the
  fee rebuild on Edit Customer only rebuilds lines belonging to the house being saved. Suites 431, 432.
- **Quotes**: converting a second quote while the first is saving closes the right one; nothing
  left on the hidden Add a Customer form rides onto a conversion; a refused automatic conversion
  says why; a new house on a phone that already has an invoice is added to it, never written
  over it; a re-quote put down on one customer is never applied to the next; a quote is marked
  sent only when the email went; two presses on Convert open one popup; the Feet box and the
  Measure tool refuse nonsense feet. Suites 421–430.
- **Customer Numbers**: the pool refuses "7abc", "1e3", "-5", a number in the wrong series and a
  number somebody holds; Assign Next Available is one press at a time. Suite 394.
- **Warehouse**: Add to Queue is one press at a time and says when the house will not appear;
  Mark Completed takes whole numbers only; Mark Done keeps the bin number while the old set is
  still to be recycled (`whBuiltUpdates(record)`); Mark Recycled runs once
  (`hlxRemoveCustomerToRecycle` refuses a second removal in flight).
- **Inbox**: Move to lists folders again; folders under a built-in section show their mail; a
  section folder name used elsewhere is refused; Send to Warehouse links the right customer or
  nobody (`msgSendToWhCustomer`).
- **Schedule**: the leftover flow refuses a day the crew has not reached (so "Nobody was missed"
  can no longer mark a future day complete and bill it), and a missed house moved by hand stays
  inside its customer's dates (`houseMayGoOn`). `MAX_CREWS` lives at module scope, so a third
  crew and the typed nearby-towns list survive a reload. Suite 397.
- **Payment-status dropdowns** read a partial amount strictly (`statusDropdownDeposit`) and Cancel
  puts the row's real status back. Suite 393.

---

### What this season is shaping up to bring in (Financial Overview, added 2026-10-20, [[MON-84]])

Dashboard › Financial Overview carries a **This Season, As It Stands** card under the five money tiles. It is a rough figure for the year, and it says so: everybody who has RSVP'd yes, plus every new quote converted to a customer this year, at the **House Price on their record**. Four tiles — **Expected this season** (the total), **RSVP'd yes** (returning customers), **New this year**, and **Set-up fees** — each with a count underneath.

- **Who counts is decided by the rules the rest of the page already uses**, never a copy. `effectiveRsvpStatus` says who has actually said yes: a bare yes with no reply on record is nothing (that is what an imported record looks like), a no or Back Next Year always wins, the office's Maybe Next Year badge wins, and a first-year customer reads as yes. `audienceNeverAsked` says who is new this year — the $30 set-up box, or a quote that CREATED them this year (a last year's quote makes them a returning customer, MON-07). So this card can never disagree with the RSVP cards on the Dashboard tab beside it.
- **The set-up fee is counted only where the box is ticked.** That box is what the nightly run bills the $30 off; counting it for every new customer would promise money a waived fee never collects. It is the same `NEW_MEMBER_FEE` constant the run uses.
- **The price is the record's, never the invoice's.** The invoice is what has been billed, and before the 7 PM run has reached somebody it is empty or last season's. The whole point of this card is to count the people the run has not reached yet.
- **A house with no price counts as $0 and is named under the tiles** ("3 houses count as $0 because there is no House Price on the record — Ann, Bea, Cal. Put a price on them for a truer number."). Dropping them would round the season down silently.
- **Test records are left out.** A Build Test Customer row carries a real price and is deleted a minute later.
- **It moves as answers come in.** It redraws when a payment lands (with the rest of the Financial Overview), and also when a customer record changes or a quote closes — an RSVP answer touches no invoice, so without those two doors the card would show the numbers from whenever a payment last landed.

**If the figure looks wrong, check:** whether the customer's reply is actually on the record (a yes typed into the dropdown with no reply date counts for nothing — the Dashboard tab's RSVP cards will show them as Pending too); whether the House Price box on their record is filled in (the note under the tiles names anybody it is not); and, for a new customer, whether the quote that created them is dated this year.

`fovSeasonProjection` / `fovRenderProjection` in admin.html; run-all.js Suite 386 runs the rule and the renderer.

### The Invoice List counts only people who have RSVP'd (added 2026-10-20, [[MON-85]])

Addie: *"look at invoice I'm pretty sure its showing how much we get if everyone RSVP but I only want to see for people who did RSVP."* She was right. An invoice outlives the season — Start New Season zeroes what was paid and keeps the bill — so on 1 October every one of ~960 customers has an Unpaid invoice carrying their house price, and the **Not Paid** card on Dashboard › Invoices › Invoice List summed the whole book.

- **The three status cards and the list now count only bills with somebody on them who has RSVP'd yes for this season, or paid this season.** "RSVP'd yes" is the same `effectiveRsvpStatus` rule as everywhere else (a bare yes with no reply behind it is nothing; a no, Back Next Year or the office's Maybe Next Year badge wins; a first-year customer reads as yes). "Paid this season" is `housePaidThisSeason` — this year's money confirms them whatever they answered, so a prepayment never disappears off the Paid in Full card. Every house on the bill is asked, because a parent paying for a child's house has RSVP'd for the child.
- **Everyone (RSVP'd or not)** — a box beside Show archived — puts the whole book back on the cards and in the list. **Typing a name in the search box also finds anybody**, whatever they answered.
- **Archived bills** (the customer is gone) are still governed by the Show archived box alone.
- **Nothing is written.** This decides what is drawn and counted, nothing more; the 7 PM run bills on `completed` exactly as before.

**If somebody is missing from the Invoice List:** they have not RSVP'd yes and have not paid this season. Search their name, or tick Everyone.

`invoiceCountsThisSeason` / `invShowingEveryone` in admin.html; run-all.js Suite 387.

### One invoice, or one per house — on one account (added 2026-12-11, [[MON-87]], [[MON-88]], [[MON-89]])

Addie: *"if someone has two houses on there account we can send one invoice or send two seperate invoices based on what they want"*, and *"sometimes they pay for both houses and sometimes they pay seperatley. How do we get this to work with pay pal?"*

**The account keeps ONE bill.** Nothing about which invoice a house is filed under changed — `billToPhone` and the phone/email key still group houses exactly as before. What is new is that each house's **share** of that bill can be worked out, and the office can ask for each house to be invoiced for its share.

- **The tick:** Edit Customer › the bill line under the house tabs › **Send each house its own invoice**. Shown only when the bill covers more than one house. It writes `separateInvoices: true` on EVERY house of the bill (any one being true is enough for the 7 PM run), saves the moment it is pressed, and lists each house's balance underneath — naming any house with no email of its own.
- **Each house's share** is `houseBalances` (js/money.js) and its server twin `houseBalancesServer` (functions/index.js); money-parity.test.js runs both side by side and checks the houses always add up to what the account owes. A house's charge is its House Price, plus any fee line tagged with its `houseId`, plus the $30 join fee if it is the house that joined; anything untagged (last season's balance, a fee with no house) is the paying house's.
- **What has been paid for each house:** `housePayments.<houseId>` on the invoice, added by a PayPal payment made for one house. Money that names no house — a whole-account payment, Venmo, cash, a deposit typed in — pays the owner's house first, then the next house — never spread across them ([[MON-93]], Addie's answer to the card that first shipped as a proportional spread).
- **The 7 PM run** (`runInvoiceBatch`): with the tick, it no longer waits for every house — each house is invoiced once its own install is done, for its own share, to its own Email box (the payer's if it has none), with its own invoice number (`…-<customer #>`). The bill itself is still written once for the account. Without the tick, nothing changed.
- **PayPal:** the member portal offers **Everything owing** and **Just <house>** for each house still owing (`#payChoiceHouses`). A one-house order sends `houseId` — never an amount — and `paypalCreateOrder` charges that house's share as worked out on the server, carrying the house in PayPal's custom_id (`PAY_HOUSE_TAG`) so the capture and the webhook record it under that house. A one-house payment is refused while last season is still owed.
- **All Customers row** ([[MON-90]]): on a bill covering several houses the invoice cell reads "This house $X" over "N houses: $Y total" (`allCustMultiHouseAmount`); the status pill is still the account's.
- **A house on somebody else's account** ([[MON-91]]): signing in to the portal, it is answered from the owner's bill cut down to that house (`attachedHouseViewServer`): its own price, paid and left, no other house. Its card payment is a one-house order on the owner's bill (`portalAttachedTo`).
- **The owner's emails on a ticked account** ([[MON-92]]): a copy of every other house's invoice, and one summary of which houses are paid (`ownerHouseSummaryServer`). The house on the account never gets those.
- **Paying on a ticked account** ([[MON-93]]): a payment that names no house is the owner's and is not split — it pays the owner's house first, then the next. A house's own invoice disappears once it is paid, by the house or by the owner: the 7 PM run sends a house with nothing left no invoice, and the portal offers it no pay button.
- **Download all invoices** ([[MON-86]]): a ticked account is downloaded one page per house whichever option is picked, and its pages are split by `houseBalances` inside `invoiceSharesForBill`, so the printout matches what each house was emailed. Unticked accounts keep the download's own payer-first split.
- **Split off onto their own account** ([[MON-88]]): on a house joined to a payer by Bill To, this button empties Bill To and presses Save, so the ordinary save carries anything already paid for that house across as a credit (`paidBeforeBillTo`) and rebuilds both bills. ⚠ A house that shares the payer's PHONE is not offered it — its bill IS the payer's document, and changing its phone would move the payer's money with it.

**If a house's invoice shows the wrong amount, check:** whether a fee on the bill carries the right `houseId` (an untagged fee lands on the paying house); whether a payment was made for the whole account (it is spread by what each owes, not given to one house); and whether the tick is on — without it there is one invoice for the account.

`houseBalances` / `houseBalancesServer`, `houseBalancesForBillServer`, `billWantsSeparateServer`, `setSeparateInvoices`, `editCustHouseShares`, `editCustSplitOff`; gates: money-parity.test.js, nightly-invoice.test.js, test/pay-one-house.spec.js.

## 4. Every Firestore collection, one line each

**Read/written directly by the browser** (staff-authenticated, `request.auth != null`):

| Collection | Purpose |
|---|---|
| `jobAddresses` | The customer record — almost everything hangs off this |
| `invoices` | Per-customer billing, doc ID = phone digits (or lowercase email if no phone) |
| `quotes` | Incoming quote requests |
| `messages` / `messageFolders` | Inbox (customer contact messages + internal "System" notices) and its folder tree |
| `scheduledRoutes` | Saved/frozen route documents |
| `crews` / `crewOverrides` | Crew roster config and one-day reassignments |
| `employeeNames` / `employeeCategories` / `roleTemplates` | Staff directory, custom labels, reusable portal-tab permission bundles |
| `employeeNotes` / `employeeRequests` | Notes on an employee; employee-submitted requests to the office |
| `timeLogs` / `timecardChangeRequests` | Clock-in/out records; correction requests |
| `dailyChecklists` | Daily warehouse/crew checklist state |
| `warehouseExtras` | Buffer/one-off warehouse build items outside the normal queue |
| `warehouseGoals` | Build-ahead production goals |
| `availableCustomerNumbers` | Pool of recycled bin numbers |
| `pricing` / `settings` | Per-foot rate config; misc singleton settings (EmailJS, nightly-automation toggle) |
| `emailTemplateFolders` / `emailTemplates` / `savedEmailTemplates` | Email template library |
| `customCodes` | Misc site-settings feature |
| `expenses` / `bills` / `budgetCategories` / `savingsGoals` / `debtAccounts` | Finance / Financial Overview tab |
| `creditCards` / `ccTransactions` / `ccPayments` / `ccRecurringOverrides` | Business Credit Cards tab |
| `paymentImports` / `paymentImportFolders` | Bank/payment CSV import history |
| `reviews` / `gallery` / `heroImages` / `faq` / `siteContent` | Public website content — publicly **readable**, staff-only to write |
| `projectPeople` / `projectTests` | Internal QA — the Test Checklist tab |
| `routeSchedule` | **The Schedule tab's whole saved season**, one document (`routeSchedule/plan`). Distinct from `scheduledRoutes`, which is the crew's frozen day sheets — see §5 |
| `archivedCustomers` | Customers removed to the recycle queue. The customer is **nested** (`{customer, archivedAt, archivedBy, reason}`), which has caught a sweep out before |
| `activity` | The activity log — one row per office action, keyed by `refId` so a customer's history can be read back. This is what still records a route sweep on the spot now the inbox note is a daily digest |
| `payments` | The payment ledger — one row per payment received, keyed on `invoiceKey`. Append-only in practice; `logPayment` refuses a zero |
| `unmatchedPayments` | A card capture that succeeded with no invoice to apply it to. Staff-readable, `allow write: if false` — see *"A payment that finds no bill"* below |
| `healthCheckDecisions` | Health Check's *Fix this one* / *Not a problem* answers, fingerprinted on check + member + values so a decision lapses when the numbers move |
| `ruleDecisions` | Approve/deny on a rules finding. Deliberately **not** a second copy of the rulings — only the decision, its fingerprint, who and when. `claude/questions-map.md` stays the one place a ruling lives |
| `yearlySnapshots` | One document per season, written by Start New Season before it resets anything: every invoice as it stood. Read back immediately, because "the write resolved" is not "the data is there" |
| `adminUserPrefs` | Per-signed-in-user dashboard preferences (`adminUserPrefs/{uid}`) — the only per-user collection here |
| `houseMaps`, `inventoryItems`, `smsTemplateFolders`, `smsTemplates`, `employeeMessages`, `teamMessages` | Present in the rules; no direct usage found in this pass in the three HTML files — likely legacy/reserved |

**Read/written only by Cloud Functions** (Admin SDK, bypass rules entirely — this is *how* the public site touches protected data without being logged in):

| Collection | Purpose |
|---|---|
| `portalRateLimits` | Sign-in / lookup attempt counters, to slow down guessing |
| `nightlyInvoiceLog` | Log of nightly billing runs — staff can read it, only the function writes (`allow write: if false`) |

⚠ **THE NINE ROWS ABOVE `routeSchedule` DOWN WERE MISSING UNTIL 2026-08-30**, under a
heading reading *"Every Firestore collection"*. `routeSchedule` holds the entire Schedule
tab; `payments` and `unmatchedPayments` hold money. Nothing checked the table, which is
why "every" drifted — the same code-back-to-the-list gap found the same day in the portal
whitelist. `collections.test.js` (`npm run test:collections`) now sweeps every collection
touched in the four source files against this table, and every name in
`firestore.rules` against the code.

`jobAddresses`, `invoices`, `quotes`, `messages`, and `scheduledRoutes` are touched by **both** sides — staff directly (authenticated), and the public/portal side only through Cloud Functions.

---

## 5. Routes in detail

**Candidate pool**: unscheduled, not completed, geocoded (has lat/lng), not locked by install-preference or an earliest-install date, not `lightsLocked`, and RSVP `'yes'`. Selection uses a greedy nearest-neighbor walk from a seed house (by chosen direction — east/west/north/south/dense/auto), then a 2-opt pass to tighten the order.

**Saved as a frozen snapshot** (`scheduledRoutes/{date}_{type}_{crew}`): each stop only freezes `id, address, name, phone, difficulty, lat, lng, gateCode, specificOutlet, specificOutletNotes, customerNumber`. Everything else (notes, wire color, light pattern, house photo, one-time note) is looked up **live** from `jobAddresses` when the route is displayed — on purpose, so a correction after scheduling still reaches the crew for those fields.

**Resync when a customer is corrected later**: two parallel implementations — one in admin.html (staff edits), one inside the server-side `portalSave` (customer edits their own info) — both scoped to **upcoming routes only** (a route dated before today is left alone as history).

**Crew side**: Today's Route in the Crew Portal loads `install` and `fix` type routes for the day. Marking a stop Done clears the one-time note and stamps `completedAt`. "Didn't Get To" sends the house back to the schedule pool with no invoice sent. *(Removal-day routes are generated and saved in Admin, but the Crew Portal's Today's Route loader only queries `install`/`fix` — worth confirming with whoever runs removal day whether they use a different screen, or whether this is a gap.)*

**The reconcile sweep, and the one answer to "what town is this day"**: the sweep evicts stops that no longer belong (`stopProblem`), caps days that run over the crew limit (`evenOutDays`), then tops up short ones (`fillDays`). All three judge a house against **`routeDayTowns(day)`** — the day's full allowed town list (`day.towns`, falling back to `day.city`, so a route saved before `towns` was stamped behaves exactly as it always did) — and judge the house itself through `extractCleanCity`, the same cleaning step 1 uses. They used to disagree: eviction read the allowed list while the cap and top-up read `routeCityOf()`, the *commonest* town actually on the day. On a day stamped one town but carrying a legitimately borrowed house those two return different towns, so step 1 evicted a house and step 3 put it straight back — every sweep, indefinitely. `evenOutDays` and `fillDays` take the town lookup as an optional last argument; omit it and both behave precisely as they did before.


**A town that is really a street**: `townIsPhantom(town)` is the one rule — the town looks like a street (`cityLooksLikeStreet`) **and** it is not on the office's own nearby-towns list (`NEARBY_TOWN_LIST`), because a town the office has typed and paired up is a town however oddly it is spelled. Three places ask it and none keeps a second opinion: `planNewCrewDays` skips such a town when it groups houses into candidate crew-days, so no day is ever seeded from one; the reconcile sweep collects those houses into `stranded.badTown` and the notice names them with the value quoted; and Health Check's *a town that looks like a street* row reports the same houses. It **reports, it never corrects** — about sixty places read what `extractCleanCity` returns (the route grouping, the schedule, every town dropdown and filter, the crew sheets), so quietly returning something different would re-file houses between towns everywhere at once. The suffix list deliberately omits Grove, Springs, Hills, Heights/Hts, Mountain, Fork, View, Cross and City: each is a real street type *and* the tail of a real Utah town, and with them in it flags Pleasant Grove, Saratoga Springs, Cedar Hills, Cottonwood Hts, Eagle Mountain, American Fork, Spanish Fork, Woods Cross and Pleasant View — nine real towns, six of them in `DEFAULT_NEARBY_TOWNS`.
*Naming*: `routeDayTowns` is deliberately **not** `dayTownList`. A separate `dayTownList` exists further down for the timing sweep, answering a different question about a different shape of object (a day of `.houses`, not a saved route). Two top-level declarations of one name do not coexist in a browser — the later one wins for the whole page.

**Duplicate System notices**: `reconcileNoteIsRepeat` suppresses a word-for-word identical "Routes Kept Up To Date" note inside an hour (`RECONCILE_NOTE_REPEAT_MS`). It is guarded twice — an in-memory record, and a scan of `allMessages` so a reload, a second tab or the other office machine doesn't reopen the hole. It suppresses the *notice*, not the sweep: a backstop, not the fix, and it logs a console warning naming the loop rather than going quiet.

### Download everyone's invoices (added 2026-12-11, [[MON-86]])

**Invoices › Import / Export › Download invoices** builds a .zip with one printable invoice file per bill, named after the customer, plus `_All invoices <year> (to print).html` holding every one on its own page. Each file opens in a browser; Print → Save as PDF makes a PDF. **It only reads** — nothing is emailed, nothing is marked sent, no fee is added (`invDownloadAll`; invoice-download.test.js asserts no Firestore write and no email call in it).

- **Who is in it** is the Invoice List's people ([[MON-85]]): a bill that is not archived, has something on it, and has somebody on it who RSVP'd yes or paid this season. The card's own *Everyone* box widens it. A bill whose phone or email matches no customer record cannot be addressed to anybody and is named in the status line rather than dropped silently (`invDownloadPlan`).
- **Houses that share an account** — chosen per download. *Together* is the payer's invoice exactly as the Automation Emails preview prints it, every house listed. *Separate* is one page per house, payer first, through `invoiceSharesForBill`: each house carries its own `housePrice`; whatever else is in the bill's `install` (the $30 set-up fee, or anything typed onto the bill), removal and light-change fees ride on the payer's page; credits and payments are used up page by page in that order, and an overpayment stays on the payer's page. **The pages always add back up to the one stored bill.** Page 2, 3… of an account carry `-2`, `-3` on the invoice number.
- ⚠ **Separate does not change billing.** The nightly run, the portal, PayPal and Bill To are untouched; only the printed pages differ. A per-account billing setting is a separate piece of work.
- **The page is `buildInvoiceDocHtml`, the same document as everywhere else**, given an optional second argument (the share). Without it nothing about that document changed.
- ⚠ **Edit Customer's Open invoice always lands on the Invoice List** (`editCustTabsClick` calls `switchInvTab('list')`). The Invoices panel reopens whichever sub-tab was used last, so after a download it opened on Import / Export instead of that customer's invoice. Addie: *"When I click on view invoice it takes me here now. I just want to go to individuals person invoice."* invoice-download.test.js §5 runs it.

### One person's invoice: download it, or email it again at 7 PM (added 2026-12-15, [[MON-94]], [[MON-95]])

Two controls on every **Invoice List** row.

- **⇩ Download** saves that one bill's invoice as a printable file (Print → Save as PDF). It is `invDownloadPlan(false, true, key)` — the bulk download narrowed to one bill, with *Everyone* on — built through `buildInvoiceDocHtml`, so it cannot say a different amount from the zip or the email. A shared account downloads as it is billed: the payer's one page, or one page per house in the one file when it is ticked *Send each house its own invoice*. Read from the live invoice, so a price changed a moment ago is what prints. Reads only (`invDownloadOne`).
- **Email them their updated invoice at 7 PM** sets `resendInvoiceTonight` on the INVOICE (`setInvoiceResend`). That night `runInvoiceBatch` reads the ticks with one query and treats every house on that bill as waiting, so the bill walks the ordinary path — the same hold, the same guarded billing writes (nothing is charged twice), the same email built from the bill as it stands — **even if it was already sent**. The tick overrules *Invoice given by hand* for that night. After a successful send it is cleared and `resendInvoiceSentAt` stamped (the row then says when); a send that fails keeps the tick for tomorrow; a bill with no email anywhere clears it and is named in the no-email list. ⚠ It only goes if the nightly invoice automation is switched on. nightly-invoice.test.js RUNS it.

### Schedule V2 — one authority, and the rules it now proves (2026-09-30)

Rulings [[SCH-102]] to [[SCH-105]]. Everything below is built ON the scheduler described in the
rest of this section; the day builder, the priority ladder and the crew split are unchanged.

**The Schedule tab is the only place a hang day comes from.** The fifteen-minute crew-routes
sweep no longer runs, an install route can no longer be saved from the Routes tab (fix and
removal routes still can), and adding a customer no longer drops them onto a crew-routes day.
Instead, after every save of the plan and on every Recalculate, a mirror
(`syncInstallStampsFromSchedule`) copies each customer's Schedule day onto their record —
`scheduled`, `scheduledDate`, `assignedCrew` — and clears it for anybody the Schedule does not
hold. So **the day a customer sees in their portal is the day the office prints.** It writes
only the records that differ, and writes nothing at all while the plan has not loaded.
⚠ `reconcileUpcomingRoutes` and `clearStaleInstallBookingsRun` are still in admin.html and
still run by their suites, but nothing on the page calls them. Do not re-enable the sweep
without taking its customer writes out — it reads the very field the mirror writes.

**One lock, for every mover — the next two SCHEDULED days ([[SCH-106]], changed the same
evening).** Dax: *"you dont need to have a 48 hour timer just make it so the next two scheduled
days dont get reset."* Locked: today and before, the next two days that have work on the
Schedule (fix routes do not count), and any later day already frozen as printed.
`refreshLockedDates` works this out once at the start of every press and every five-minute
sync — never live, because a rebuild adds and removes days and "the next two" must not move
under it — and `routeDayIsLocked` then answers from it. Before the plan has loaded it still
falls back to the old 48 hours / two working days, so nothing is ever unlocked by default.
⚠ **TWO LEAKS WERE FOUND AND CLOSED WITH IT.** The timing sweep (`enforceInstallTiming`) was the
one mover that took a house OFF a printed day — its destination was guarded, its source was not.
And the crew split is worked out every time it is drawn (towns, neighbours, pins, levelling), so a
new customer, a corrected town or a re-learnt town map re-split a printed sheet with no mover
involved at all. A printed day's split and order are now frozen on the day (`frozenIds`,
`frozenCrews`, saved with the plan) and `dayCrewHouses` / `dayCrewTowns` read that first; a house
added or removed by hand breaks the match and it is worked out again.
⛔ **AND THAT FREEZE STOPPED THE PLAN SAVING AT ALL, FOR TWELVE DAYS (fixed 2026-10-12).** `frozenCrews` was written as a list of lists, and Firestore refuses a list directly inside a list — refusing the WHOLE plan, not just that field. So from 2026-09-30 every save made while any day was locked failed, which is every save once the customers have loaded: a Recalculate, a move, a crew rename or a "Crew is hanging" day lived on the computer that made it and nowhere else, and the next reload put the old plan back. Addie: *"It doesnt look like the schedule is matching up for both computers"* — her brother's screen had Oct 20 and 21 and hers did not. The saved plan was last written 2026-10-09 and had never once held a frozen split. Each crew is written as its own `{ids}` map now (in memory it is still a list of lists; `hydrate` reads either shape). ⚠ **The note in the top corner of the Schedule is the tell**: it used to read "save failed — check connection" whatever the cause and log nothing; it now reads **⚠ NOT SAVED — other computers cannot see these changes** with the real reason, toasts once, and `planSaveProblem` names the field when the fault is the plan's own shape. `schedule-v2.test.js` suite 26 runs the real press and checks the plan as it is WRITTEN — nothing looked at that before. ⚠ **A second cause was closed in the same change**: the live listener kept this device's plan whenever it merely DIFFERED from the saved one, and the five-minute sync freezes days in memory without saving — so an idle computer refused every plan the other one sent. It now holds an incoming plan off only while a save is really queued (`savePending`), and a freeze is saved when it happens. ⚠ **Both computers have to reload once after this ships**; a page opened before it still cannot save.
⭐ **THE ONE EXCEPTION TO THE LOCK** ([[SCH-113]], widened by [[SCH-115]]): a house whose lights are not built yet comes off even a printed day — new hang or returning — on Recalculate and on the five-minute sync, today or later, never a worked day. Removal only: nothing is added or reordered, and it comes off the frozen crew split too, so the rest of the sheet is exactly as printed. The button names who came off which day, and an Inbox note (A Route Sheet Is Out Of Date) says to tell the crew. Found because Rachel Oslund had been placed before the build hold existed.
⚠ **EVERY DAY HAS ITS OWN ID** ([[SCH-112]]): the day list selects by id, and Recalculate used to name new days rb0, rb1… from zero while the kept printed days still carried those names from the press before — so two days answered to one click. New days skip every id a kept day holds, and `hydrate` repairs a saved plan with duplicates on load.
⭐ **NO CREW GOES OUT FOR FEWER THAN TEN HOUSES** ([[SCH-128]], 2026-10-12). Addie: *"there should be at least 10 houses for each day for each crew."* Three places make it true. **The builder** (`enforceCrewMinimum`, the last pass of `planNewCrewDays`) takes a crew-day under ten apart: its houses join the nearest run that is going out (a crew may reach 24, a day never passes 40), short dates are combined, and a date still short borrows just enough from a fuller one. Nobody is moved before their first allowed day, past their last, onto a day they are away, or later if the plan is hurrying them. **The crew count** (`dayCrewCount`): a day under twenty houses is one crew holding all of it, whatever the towns. **The split** (`dayCrewHouses`): on a day of twenty or more, a crew left under ten is given houses from the fullest crew until it has ten. What still cannot be fixed — a customer stuck on a date, a printed or marked day, a house with nobody near enough — is named on the button after a Recalculate (`crewDaysUnderMinimum`). ⚠ It only takes effect on a press of ⚙ Recalculate everything; the split inside a day changes as soon as the page loads, except on printed days, which keep the split they were printed with.

⭐⭐ **A WHOLE SEASON KEEPS EVERY RULE, AND A SEASON-LONG TEST GATES EVERY CHANGE** ([[SCH-129]], 2026-10-12). Dax: *"make sure its impossible for it to break again."* What a press of ⚙ Recalculate everything now does after the builder, in order: **(1) today is history after 5 PM** (`scheduleDayIsOver`, `SCHEDULE_DAY_OVER_HOUR`) — pressed once the crews are in, the houses nobody reached today go back in the pool marked missed, instead of sitting on a finished day until the next evening; the next two scheduled days after today stay locked, and a date holding only finished houses no longer counts as one of them. **(2) Every open day is laid out again by priority and the map** (`geoRelayoutOpenDays`): date by date, a day starts from the most urgent house that may go on it and grows by the most urgent house within five miles of one already on it (nearest first inside the same priority), one area per crew, the bigger area trimmed to within three of the smaller; an area that cannot reach ten waits unless its last day is now. Locked and printed days, pinned houses and done houses never move. **(3) Short days are filled from later ones** (`closeUpShortDays`) — only ever earlier, never outside a window, never leaving a day under ten. **(4) Stragglers** — a few houses cut off from the rest of their crew by more than five miles — are swapped with a house on another open day that belongs there, or moved to a day with room within five miles (`tightenCrewDays`); the house that moves later is never the more urgent. **(5) Any open day still under ten is folded into the nearest run within 30 miles** (`mergeShortOpenDays`, [[SCH-128]] wins over the five-mile rule here, by Addie's ruling). **The crews are split by the map** (`geoCrewSplit`, asked first by `dayCrewHouses`; `crewTownsFor` now reports the towns of the houses each crew was given): every straight cut across the day is tried, then single swaps; every house on exactly one crew, never more than three apart, never under ten. A day with an unpinned house falls back to the old town split. Routes of up to fifteen stops are now the exact shortest order (`gasShortestOrder`). ⚠ **`schedule-season.test.js`** (its own CI step, `npm run test:season-sim`) plays three whole seasons through the real code — crews missing houses, warehouse lists changing, customers joining and cancelling, a press each evening — and fails on any broken rule on any day; `headline-rules.test.js` §6 fails if that test is deleted, thinned, or its long-hop bounds raised. If it goes red, fix the change, never the season.

⭐ **A FINISHED HOUSE GOES TO THE FRONT, LOCKED DAYS INCLUDED** ([[SCH-130]], 2026-10-13). Dax: *"all the people that are done didnt get pushed to the front"*. A locked day (the next two scheduled days, or a printed one) now hands its finished houses to the record at the front of the season, the same place [[SCH-121]] packs every other finished house, and keeps every house still to hang exactly where it was; a locked day with nothing left to hang is dropped. Late in the season, when nothing is left to place, Recalculate still saves that reshuffle (it used to return without saving). And a house past its last day with no day the usual way takes the nearest legal day with room before its deadline whatever towns that day holds (`deadlineNearestDayFor`, called by `pullBackPastDeadline`) — the old four-towns-a-day count no longer strands an October or Before Thanksgiving customer. `schedule-season.test.js` now has crews finishing houses ahead of their date and checks that every finished house is at the front after every press.

⭐⭐ **EVERY CREW IN ONE SMALL AREA — FIVE MILES AT MOST** ([[SCH-131]], 2026-10-13). Dax: *"vineyard to salem or riverton to orem should never happen … every consecutive house being within around a mile of each other and 5 at most"*, and *"all Oct houses need to be hung in October still"*. The last pass of ⚙ Recalculate everything (`enforceFiveMileCrews`, up to four rounds of `enforceFiveMileOnce`): for every open day and every crew, `crewFiveMileKeep` keeps the biggest group joined by hops of at most `MAX_CREW_HOP_MILES` (5) and trims it to `MAX_CREW_RADIUS_MILES` (5) around its middle house. Anybody left over moves to the earliest legal open day where a crew already works within five miles — and only if that day still holds together once its crews are split again (`dayHoldsWithHouse`), or the two would trade places for ever. Failing that, a house with no last day goes to the overflow: the working days after Thanksgiving, on into December up to the 23rd (`crewTailDates`), which this rule leaves alone; anything the builder laid out after that is pulled onto the first overflow day with room. A house WITH a last day (October, Before Thanksgiving, an office date) is never sent past it — it stays and Recalculate names it. The rush-customer step (`bestEarlierDayFor`) asks `dayHoldsWithHouse` too. `MIN_CREW_REACH_MILES` is 5 now (was 30 under [[SCH-128]]), so a short day only folds into a run within five miles. `schedule-season.test.js` checks that no house on a regular day is more than five miles from the rest of its crew, and its long-hop bounds are tightened to 12 / 3 (locked in `headline-rules.test.js` §6).
⛔ **A KEPT DAY IN THE FUTURE HOLDS ITS OWN DATE, NOT THE WHOLE CALENDAR (fixed 2026-10-12).** New days used to start the day after the LAST day Recalculate keeps. [[SCH-121]] took done houses out of that; a locked or stuck day in the future was still in it. On the real book one house was stuck on 1 November, so the next two scheduled days after 13 October were 1 and 2 November, every new day began on 3 November, and 14–30 October stood empty with 67 October customers laid out in November — on every press, because the lock is "the next two days with work" and so kept re-freezing the same two. New days now start tomorrow; a kept day from then on is handed to the builder as a date with every crew already out (`taken`), so nothing is built on top of it and nothing is held up behind it. `schedule-v2.test.js` suite 27 reproduces it (33 October customers in November on the old code).
⭐ **NEVER TODAY, NEVER A DAY THAT HAS GONE** ([[SCH-114]], 2026-10-06). Addie: *"No one should be rescheduled or scheduled for dates that have already passed,"* and, on priority specifically, *"never for the day of. So if asked to be priority on the 6th should not be scheduled for the 6th too."* Every mover already refused today and before on an EXISTING day (`routeDayIsLocked` treats it as locked), but two gaps let it through anyway: a brand-new crew-day from Recalculate could still be built ON today, because the floor fell back to `nextWorkingDay(today)` rather than tomorrow; and a house left undone on a day that had since passed just sat there — the sweep that clears a gone day (`rebuildSeasonDays`'s own "worked" branch, [[SCH-61]]) only ran at a press of the button. The floor now starts at tomorrow, and `sweepGoneDaysForward` runs the same clean-up on the five-minute sync, not only at Recalculate.
⭐ **THE CREW'S HANG DAY IS "TODAY" WHEN THEY ARE BEHIND** ([[SCH-116]] / [[SCH-118]], 2026-10-07). Dax: *"today we are hanging oct 5 but todays oct 7 adjust that so then the system knows not to recalculate the right days"*. The Schedule tab's **Crew is hanging** date (beside Season start; saved with the plan as `hangDay` = `{date, setOn}`) says which sheet the vans are working. `scheduleTodayStr()` answers that day in place of the calendar for every rule above that says "today" — what is history, which days are locked, which days the past-day sweep may empty — so the locked days are the hang day and the next two days with work (Oct 5, 6, 7, not Oct 7, 8, 9), and the sheets the crew has not reached are not "missed". It walks forward one working day per working day (`hangDayOn`), so two days behind stays two days behind until somebody changes it; **On today's date** clears it. ⚠ A BRAND NEW day is still never dated today or earlier by the real calendar, and a hang day on or after today is ignored. The line under the box lists the three locked days.
⭐ **ANYBODY ON ANY WAREHOUSE LIST IS OFF THE SCHEDULE** ([[SCH-117]], 2026-10-07): `isInWarehouse` = a pending build (`needsLightBuild`), a timer-only job (`needsTimerOnly`), a timer removal (`needsTimerRemoved`) or the Color Change list (`needsColorChange`) — the whole Warehouse page. They read **Being built** / **Colour change** instead of Confirmed, the five-minute sync takes them off every day (printed ones too — the exception above now covers all four, still removal only, still never history, still a note in the Inbox), and the moment the warehouse marks the job done the same sync puts them back on a day with no Recalculate. Found live: Kate Johnson and Ogden Mills (timer-only rows) and Brooks Bostick (colour change) on the Oct 5/6 sheets.
⭐ **A HOUSE TICKED DONE LEAVES THE DAY LISTS ON THE NEXT RECALCULATE** ([[SCH-119]], 2026-10-07): ⚙ Recalculate everything stamps `hiddenDone` on every house that is done at that moment (`markDoneHousesHidden`), and `crewHousesFor` — which the panel, both crew sheets, Print Today and the route order all read — leaves them out (`houseIsHiddenDone`). They stay in the day's own list and in the full split `dayCrewHouses`, so the Completed count, revenue, All Customers' hang day and the frozen printed split are unchanged; unticked again, they come straight back; ticked after the press, they stay visible until the next one.
⭐ **A PRINTED DAY IS LOCKED FOR GOOD** ([[SCH-120]], 2026-10-07). Dax: *"after a day is printed that day is no longer rescheduleable"*. Printing a day sheet, a crew sheet, Print Today or the warehouse page stamps the day `printedAt` (saved with the plan; the day list shows **🖨 PRINTED**). `refreshLockedDates` puts every printed day still ahead into the lock whatever else is going on — **Recalculate including the next two days** included — and the hand moves (`moveHouse`, `cascade` for Pull/Push/Day off, Force exact date) refuse a printed day still ahead of the crew (`dayIsPrintedAhead`). Still allowed on purpose: a Warehouse-list customer coming off it ([[SCH-117]]), and, once the crew is on it, moving the houses they missed. Print Whole Plan and the CSV lock nothing.

⭐ **A CREW CHECKED FOR TOMORROW** ([[SCH-135]], 2026-10-16). Dax: *"if theyre checked they cant be rescheduled until 5 PM the next day where they auto get unchecked"*. On tomorrow's day (the crew's next day of work) each crew with houses has **✅ Schedule <crew> for tomorrow**; pressed, it reads **☑ Uncheck <crew> for tomorrow** and the day list shows **✅ SET FOR TOMORROW**. It is stored on the day as `crewHeld` (saved with the plan) and ends by itself at 5 PM Mountain on that day. While it holds, the day is locked exactly like a printed one — Recalculate including the next two days included — and `moveHouse` / `moveLeftover` / Pull-Push / the date box refuse to take a house off that crew's list or put one on that day. The other crew's houses can still be moved off, unless that would change the checked list (a day dropping under a full day re-deals every sheet), in which case the move is refused. It moves nothing itself: it locks a list already on tomorrow.

⭐ **CUSTOMERS MARKED FOR TOMORROW** ([[SCH-136]], 2026-10-16). Dax: *"it just puts everyone marked for tommorrow on the same day when i recalculate and no one more"*. Every install house row has **🗓 For tomorrow**, which stores `tomorrowFor` (tomorrow's date) on the house. It ends at 5 PM that day. `applyTomorrowMarks` runs inside ⚙ Recalculate everything, before the locked days are snapshotted and after Undo's copy is taken. It makes tomorrow's day hold exactly the marked houses, moving everybody else still to do onto the first open day after it, where the rebuild re-places them. It never takes a house off a printed day or a checked crew, and it leaves a tomorrow that is printed or checked alone. Both cases are named in the press summary. ⭐ **And the day is then SET FOR TOMORROW** ([[SCH-141]], 2026-10-19): `applyTomorrowMarks` checks every crew on it (`crewHeld`, [[SCH-135]]), so the rebuild that follows cannot refill it — not even under Recalculate including the next two days. Dax: *"those people are already in the trailer we cant just throw more in"*. Uncheck a crew to let its list change. ⭐ **Schedule on a date** ([[SCH-142]], 2026-10-19): every install stop has a date box; picking a date writes `stuckOnDate` (the same pin as 📌 Stuck here), moves them onto that date's day — made if there is none — and re-orders that day with `generateDayRoutes`, so they land where they make sense in the drive. Refused for a date gone, a weekend, an away day, a Warehouse list, or a printed, checked or next-two locked day. ⭐ **A done house never prints** ([[SCH-143]]): `printNotDone` filters every printed list — crew sheets, day sheet, photos, warehouse list — against the plan row AND the customer (`derivedDoneFor`), so a house ticked off since the last Recalculate stays off the paper; the day sheet header says how many were left off. ⭐ **One stop on its own page** ([[SCH-144]]): 🖨 Print on a stop calls `printOneStop` — the crew-sheet line and a new hang's photos, without locking the day.

⭐ **THE MARKS WIN** ([[SCH-145]], 2026-10-20). Dax: *"all the marked for tommorrows arent in tomorrow, they should all be in that day and there should be no other days in that day"*. A printed or checked tomorrow, a second round of marks after the first press, and a mark on a printed or checked later day used to refuse the mark silently. Now the marked house leaves its old day, tomorrow is made if the date has none, its crews are checked again over the new list, and the press says to print again any sheet that changed. A house on a Warehouse list is still refused ([[SCH-137]]). ⚠ The office simulation found a planner gap the marks exposed: October-eligible houses mixed onto a November day with November-only neighbours could never come back into October, because taking them off re-split that November day and the October fill refused to strand anybody there (13–29 October stood empty). The fill may now take them, and the five-mile pass always runs again afterwards to re-lay the November day it left short.

⭐⭐ **A ROUTE THAT MAKES SENSE BEATS THE OFFICE DATE'S WEEK** ([[SCH-152]], 2026-11-03). An office date ("Install Closest To This Date") holds a house to the five working days after it. When none of those days had a house anywhere near it, the planner still had to pick one of them, so a Mapleton house rode alone on a Lehi day eighteen miles from the next stop - a stop the crew would skip. `giveOfficeWindowsWay` runs first inside `keepEveryHouseLegal`, so on every sync and every Recalculate: a house held by an office date, on an open day with no other house within five miles, goes to a day inside its week that has one if there is such a day, and otherwise its window is stretched (`windowStretch` on the house, `{for: the office date, to: the day}`) to the earliest later open day where a crew works within five miles, and it is moved there. `houseDeadline` reads the stretch, so every other mover sees the same window and nothing pulls the house back. ⚠ Only the office date's ceiling stretches: the floor, away dates, pins, October and Before Thanksgiving are untouched, and a locked, printed or checked day is never touched. A new office date drops the old stretch. Why this day prints "Office date stretched to ...". schedule-v2.test.js suite SCH-152 runs it through the real press and sync.

⭐⭐ **A SCHEDULE CARD IS THE CUSTOMER ITS OWN ID NAMES** ([[SCH-151]], 2026-11-03). A Confirmed customer had a December day on All Customers, and searching the Schedule for them found nothing: their card on that day read another customer's name, number and address. The card still carried a customer number from before hers changed, that number had been handed to somebody else, and the five-minute sync (`syncHousesFromCustomers`, `syncTownsFromCustomers`) matched cards by NUMBER first, so every pass copied the new holder's details onto their card. The crew sheet would have sent the van to the other house twice, and ticking that card would have marked them complete and billed them. `customerForHouse` now answers by the card's own `cust-<id>` first, exactly like `hlxResolvePlanHouse` already did, and the customer number is synced onto the card like the name (`SCHEDULE_SYNC_FIELDS`). A card whose record is gone matches nobody rather than whoever holds its old number now. If a Confirmed customer ever seems missing from the Schedule, search their NUMBER as well as their name.
⭐ **A CUSTOMER WHO MOVED PRINTS THEIR NEW ADDRESS** ([[SCH-155]], 2026-11-06). The office: *"if somebody moves when we print the page somehow its still taking their old address rather than the live one."* A customer record holds the street twice: `street` (written by the importers) and `address` (the line Edit Customer shows). Edit Customer only ever saved `address`, while the crew sheet, the fix list, the fix map and the schedule's sync from customers read `street` first — so after a move the paper and the plan kept the house they had left. `custStreetOf` is now the one answer for all of them: the first comma part of `address`, and `street` only when there is no address line. That also corrects everybody moved before the fix, without touching their records. Edit Customer also rewrites `street` and `zip` from the new line whenever the address changes (a zip the new line does not carry is cleared). The town, the map pin and the re-quote are unchanged.

⭐ **AND EVERYWHERE ELSE, AND THE RECORD HEALS** ([[SCH-156]], 2026-11-13). The owner: *"when people move or something it uses their old address rather than their new one ... make sure it doesnt happen again."* SCH-155 covered paper only; ~20 other readers still took `street` first, and `rbCustomerToSheetRow` wrote the stale street into the master sheet. Now every customer street read goes through `custStreetOf` and every zip through `custZipOf`; `custAddressHeal` gives the street/zip writes a stale record needs, and Edit Customer applies it on every save; the master-sheet sync apply rebuilds `address` (and re-pins, or sets `needsGeocode`) when it writes a street, town or zip. `address-truth.test.js` (`npm run test:address`, its own CI step) RUNS the helpers, the sheet row, Edit Customer's branch and the sync block on a moved record, and fails on any new `x.street ||` read outside a named allow-list. 11 of 11 sabotages red-checked.

⭐⭐ **AND IT HOLDS ON EVERY COMPUTER, AGAINST WHAT ALL CUSTOMERS SHOWS** ([[SCH-150]], 2026-11-02). The owner, after SCH-146: some Confirmed customers were still on neither. Three holes. (1) **The sync only ran where somebody had opened Routes.** `scheduleSyncFromCustomers` returns at once until the plan is loaded, and the plan, the five-minute timer and the per-change trigger all belonged to the Schedule widget, which started on a Routes click — so a customer turned Confirmed while the office worked in Customers or Warehouse waited on no day. The widget now starts itself (same `__start`, same first sync) once somebody is signed in and the customers have landed. (2) **A day that has gone counted as a day.** `seasonCustomerIds` counts a house on any day; a house missed on Monday whose customer then had no legal later day (away until the new year) stayed on Monday through every sync and every press, while the safety net believed them placed. `confirmedNotOnAnyDay` now asks `seasonCustomerIdsStillToCome` (a house that is done, or not done on an install day dated today or later), `placeConfirmedLeftOff` MOVES that customer's own house off the gone day (keeping its missed days) rather than building a second one, and `placeJoinedHouses` asks the net whenever anybody Confirmed is off a day still to come, not only for joiners. (3) **A hold no list showed.** `isWaitingOnTimer` held any `needsTimerOnly`, but the Timers list only shows one whose timer is Yes; the hold is now exactly that. ⚠ ON HOLD IS NOT CONFIRMED and is untouched: no RSVP reply and owes-from-last-season are on neither by design (Schedule › Waiting on RSVP / Owes from last year); a set coming back is on Recycle. schedule-v2.test.js **SCH-150** plays a whole season and checks the rule after every sync and every press.

⭐ **CONFIRMED IS ALWAYS ON A DAY OR ON A WAREHOUSE LIST, NEVER NEITHER** ([[SCH-146]], 2026-10-20). Dax: *"if they are confirmed they are always either on the build list or schedule but always one or the other"*. The badge already guarantees one half: Confirmed means not on any warehouse list (`seasonBadgeKey`). The hole was the five-minute sync: `placeJoinedHouses` only used a day that already existed with room, so somebody the warehouse had just let go of, with no such day, sat on no day until a Recalculate. It now falls back to `placeConfirmedLeftOff`, the same safety net Recalculate uses, which makes the day. Recalculate also asks once more after its last step (takedowns, window checks, short-day fold), so the press can never finish with a Confirmed customer off every day.

⭐ **ON A WAREHOUSE LIST MEANS ON NO DAY, BY ANY DOOR** ([[SCH-137]], 2026-10-16). Dax, finding Lori Pugh on a day and on the build list at once: *"build list means no on schedule"*. The sync and every press already take such a house off every day, printed and checked ones included ([[SCH-117]]). Now the two doors that could still put one ON refuse too: hand moves (`moveHouse` / `moveLeftover`) and the "for tomorrow" mark (`applyTomorrowMarks`). All three ask `houseOnWarehouseList`, which is the same `isOffTheSchedule` the sync asks.

⛔ **A PAGE OLDER THAN THE PLAN NEVER SAVES IT** ([[SCH-138]], 2026-10-16). The crew check for tomorrow vanished because an admin page opened before that update saved the whole plan back without `crewHeld`. `serialize()` now writes `schema: PLAN_SCHEMA`; `loadPlan` and the live listener (`followPlanLive`) call `planIsNewerThanPage` before `hydrate`, and a newer plan trips `planPageOutdated` — `scheduleSave`/`saveNow` refuse from then on and the page reloads when nobody is typing. `planKey` ignores `schema`, so two versions never bounce the plan. ⚠ Change the plan's or a day's field list → raise `PLAN_SCHEMA` (schedule-v2.test.js 38.4 fingerprints it). Houses are saved whole and need no bump.

⭐ **THE LAST RECALCULATE IS ON EVERY COMPUTER** ([[SCH-139]], asked 2026-10-07 in PR #544, built 2026-10-16). Under the season bar: *Last ⚙ Recalculate Oct 16, 3:30 PM by …: Rebuilt 12 days …*. `recordRecalc` stores who/when/summary in `LAST_RECALC` at the end of every press; it is saved with the plan as `lastRecalc`, so every open Schedule receives it through `followPlanLive` and `paintLastRecalc` draws it on every redraw. A new plan field, so `PLAN_SCHEMA` is 3 — a page still on 2 reloads itself rather than wiping it ([[SCH-138]]). Undo stays on the computer that pressed it.

⛔ **NO OFFICE BUTTON CAN LEAVE THE SCHEDULE BROKEN** ([[SCH-140]], 2026-10-18). Day dates are laid out from a base, the season start and every push or pull, so they used to slide whenever any of those moved. Now a day that has been worked, is one of the next two, is printed or has a crew checked for tomorrow is anchored to its date (`fixedOn`, saved with the plan, `PLAN_SCHEMA` 4), a day stepped aside keeps the date it was given, and Recalculate re-measures the days it keeps before it resets the start. The lock is the hang day, the next two days with work and the printed/checked days — a frozen split no longer locks a day for good. Push, Pull, Day off, Force exact date, the Season start box and Crew is hanging all end in `settleAfterHandChange`; every sync and every press ends in `keepEveryHouseLegal` (the timing sweep, the deadline pull and the gone-day sweep, until nothing moves). A hand move onto a day outside the window is refused with the reason. `nextInstallDayFor` places by the map (the earliest day whose crews hold with the house, else its town, else the earliest legal day, else a day of its own) — the four-towns count is gone from it and the four-towns warning is retired. `schedule-chaos.test.js` (`npm run test:chaos`, its own CI step) plays three seasons pressing every control at random and checks every rule after every action. A house on a day its family is away (or before its floor) always moves: when no existing day can take it, not even past an office deadline that the away dates overrun, `enforceInstallTiming` makes a day on its first legal working date (`freeInstallDayFor`). An empty open day already on the plan is reused before a new one is made, never a later one over an earlier free date.
⭐ **ADD A FIX FROM ALL CUSTOMERS** ([[FIX-11]], asked 2026-10-07, built 2026-10-16). Every All Customers row carries a 🔧 **Add fix** button under the edit pencil (`allCustFixCell`), opening the same `showAddFixPopup` as every other door, so the dated write and the Inbox notice are exactly [[FIX-07]]'s. A house with a fix open reads **Needs fix**, the note the crew will read and every photo (`fixPhotosOf`), and the button reads **Edit fix**. No day — fixes live on the Fixes list ([[FIX-09]]). The fix sits inside the last column, so the table is still eight columns and the empty row's `colspan="8"` is unchanged. Nothing on the row writes `needsFix`. Suite 385 of run-all.js.

⭐ **DONE HOUSES GO TO THE FRONT, THE SEASON CLOSES UP BEHIND THEM** ([[SCH-121]], 2026-10-09): ⚙ Recalculate everything no longer keeps a worked day on its own date. Every done house off a day that is not locked is collected (`doneRecord` in `rebuildSeasonDays`) and packed onto the first working days from the season start, crews x `crewCap()` apiece, earliest hung first, only on dates before today (the hang day when set); overflow goes on the last of them; with no such date the old keep-in-place stands. So no done house sits after today and the new-day floor is never held up by one ticked early.

⭐ **OCTOBER CUSTOMERS GET OCTOBER** ([[SCH-122]], 2026-10-09): `planNewCrewDays` works out, before each date, the crew-slots and crew-days left before every last day still ahead (`riderRoomOn`). Any-time houses ("riders") may only take slots the due houses will not need; when more areas hold a due house than there are crew-days left, the date is TIGHT: the area with the most due houses wins (`betterTown` reads `due`), the crew-day gathers due houses from up to two more areas inside the towns it already covers, then fills from those areas. An area that can make a real day beats one that cannot; an area that places nobody is passed over, never the date. A missed bump alone does not make an any-time house outrank October while tight. `pullBackPastDeadline` then swaps any house still past its last day with the nearest any-time house in its town on an open day (`deadlineSwapFor`). Proved by schedule-v2 suite SCH-122 on three weeks of presses at a 70% finish rate.

⭐ **EVERY WAREHOUSE LIST, RECYCLE TOO** ([[SCH-123]], 2026-10-09): `isInWarehouse` is Build (`needsLightBuild`), Timer (`needsTimerOnly`/`needsTimerRemoved`), Color Change (`needsColorChange`) AND Recycle (`isWaitingOnRecycle` → `needsLightRecycle`, a mover kept as a customer included), so `isOffTheSchedule` takes them off every day including the locked and printed ones, and the badge reads Being built. `sweepGoneDaysForward` no longer carries a house off a gone day onto a future one when its customer is now off the schedule — it comes off the gone day and `customersMissingFromSeason` puts it back once the list lets go. Proved by schedule-v2 suite SCH-123 (two weeks of syncs and presses with the four lists changing overnight).

⛔ **IT DOES NOT RUN ITSELF ANY MORE** ([[SCH-127]], 2026-10-12). Addie: *"never recalculate unless we push button recalculate."* `AUTO_MORNING_RECALC` is `false` and `maybeMorningRecalc` returns before it reads anything, so the schedule only re-lays when somebody presses ⚙ Recalculate everything — press it after a day that ended with houses left undone. The five-minute customer sync still runs; it moves single houses, never the season. What follows describes the superseded automatic run and is kept for its reasoning. ⭐ **RECALCULATE EVERYTHING RAN ITSELF ONCE A MORNING** ([[SCH-124]], 2026-10-09): `maybeMorningRecalc` runs on the five-minute timer and 15 seconds after the plan loads; from `MORNING_RECALC_HOUR` (5am Mountain) it presses the real ⚙ Recalculate everything button once per date (`morningRecalcDue`). `runRecalculateEverything` stamps `LAST_RECALC_ON`, saved in the plan as `lastRecalcOn` (hydrate only ever moves it forward), so a press on any computer counts as that morning's. This is what puts a house the crew missed onto a new day without anybody pressing anything. It needs Routes open on some computer — the scheduler runs in the page.

⭐ **EVERY SETTING IS LIVE ON EVERY COMPUTER** ([[PROC-38]], 2026-10-09): `followSettingsLive` (started in `initData`, rebuilt on every sign-in) puts one `onSnapshot` on each document in `LIVE_SETTINGS` and re-runs that setting's own loader when another computer changes it — skipping the first snapshot, our own pending write and an unchanged one, and waiting while a box has the focus. Together with the collections' own listeners and the Schedule plan's `followPlanLive`, a change on one computer reaches the other without a refresh.

⭐ **THE ORDER ON THE DAY IS GAS** ([[SCH-126]], 2026-10-09): `orderHousesForDriving` still works out its own order, then `gasShortestOrder` searches for the shortest yard-to-yard order (every start, 2-opt, or-opt of 1-3 stops, all scored from a distance table) and the shorter of the two is driven. `dayCrewHouses` decides which crew holds which house on a fixed order (house id, then name and address) and hands each crew its houses back in the day's order, so putting a crew in driving order never changes its houses; `generateDayRoutes` re-splits until settled. Which houses are on a day is the builder's, by priority, and is untouched. The aim at tomorrow, missed-house-first and the far-house placement (SCH-62, SCH-71) now only happen where they are also the shortest drive.

⭐ **A CREW FINISHES AN AREA BEFORE IT LEAVES IT** ([[SCH-132]], 2026-10-13). Dax: *"they are in one area and then in that same area later in the day after they already left that area fix that"*. An area is houses chained within `AREA_LINK_MILES` (1 mile) of each other (`routeAreaIds`). Inside `gasShortestOrder` every drive between two areas carries `AREA_LEAVE_PENALTY_MILES` as a search price only, so the search first visits each area once and only then minimises real miles — exact up to fifteen stops; past that `routeFinishEachArea` gathers any area the search still split. `orderHousesForDriving` now prefers the order with fewer returns (`routeAreaReturns`) before the shorter one. Every mile reported anywhere is a real mile. `schedule-v2.test.js` 25.2 (shortest order that finishes each area) and 25.3 (no route anywhere goes back into an area it left). Cost measured at about 0.1% of a season's miles.

⭐ **A DATED HOUSE WITH NO CREW NEAR GETS ITS NEIGHBOURS — AND NO DRIVE BETWEEN TWO HOUSES IS OVER FIVE MILES** ([[SCH-133]], 2026-10-14). Dax: *"almost every schedule has a hop thats like american fork to orem which is way to big of a hop"*. In `enforceFiveMileOnce`, a house with a last day that fits no close crew used to stay on its far one; now the dateless houses chained within five miles of it (and other dated houses near it) are brought forward with it, up to a crew, to the earliest open day before its last day where every crew keeps its five miles (`dayHoldsWithHouses`). Only if no such day exists is it left where it was and named. The route search prices a drive of over `MAX_CREW_HOP_MILES` between two houses (`LONG_HOP_PENALTY_MILES`, 100 — below leaving an area, far above miles), and `orderHousesForDriving` prefers fewer such drives (`routeLongHops`) before fewer miles. The press ends by taking anybody who left the season off a day the press itself unlocked. Season simulator bounds: 6 long drives on the worst plan, 1 a plan on average. ⭐ Same day, after the first press on the live plan: 21-30 October had no days at all, so a late October group had nowhere to go — the pass now opens the earliest empty working date before the last day (outside the lock, and only if no other day moves for it); a dated house with nobody within five miles gets that day to itself, a one-man day as [[SCH-69]] has it. The priority step runs again after the five-mile pass so a rush customer sees those days in the same press. schedule-v2 28.1b asks the planner's own five-mile test, as the season sim does.

⭐ **OCTOBER ROOM GOES TO THE PEOPLE WHO DON'T CARE WHEN** ([[SCH-134]], 2026-10-15). Dax: *"we are like out of houses for October so we need to fill those up with people who dont care when first"*. `fillOctoberWithAnyTime` runs after the five-mile pass and the priority step: every dateless house waiting on an open day after 31 October that is allowed in October (`houseMayGoOn`) moves to the earliest October day that still holds with it (`dayHoldsWithHouse`), else with its five-mile neighbours onto one (`dayHoldsWithHouses`), else onto an empty October working date opened for them — only where no other day moves. The press reports how many came forward; the end-of-November count no longer names the ones that came back. schedule-v2 suite SCH-134 replays mid-October seasons. ⭐ **AND THEN UP TO A FULL DAY, FIVE MILES OR NOT** ([[SCH-148]], 2026-10-29). Dax: *"novenmber shouldnt have any normal schedules until these are full"*, choosing October first over the five-mile rule. `fillOctoberToCapacity` runs last of the movers: every open October day still under a full day (40 normally) takes the houses waiting after October that may go in October — October ones left on November days first (Dax: *"make sure we prioritze geting october houses done"*), then Normal Schedule, nearest to that day's houses first; never a house that asked for November, until it is full or none are left. Never today, never a locked, printed or checked-for-tomorrow day, so to fill tomorrow the office unchecks it and presses Recalculate including the next two days. schedule-season.test.js no longer measures five miles on October days. ⭐ **TWO LIMITS ON IT** ([[SCH-149]], 2026-10-29, the owner taking my recommendation): a house more than `OCT_FILL_MAX_MILES` (25) from every house already on that October day is never added — a lone far house like Levan keeps its own day; and once October is full, a customer marked to go sooner **trades places** with the least urgent house on the earliest sensible earlier day (`priorityBumpOn`), that house taking their old day — never a new hang, another rush or an office-dated house, only where it is legal there, and never breaking a day's five miles.
**⚙ Recalculate including the next two days** (`recalcAllBtn`) is the only reset: it asks
first, runs the ordinary press with the lock lifted for that one press, and freezes the new next
two days afterwards. It is also how a colour-change customer ([[SCH-105]]) already on one of those
days comes off it. A day that did not exist before a press cannot have been printed, so
Recalculate still puts brand-new days inside the window into driving order.

**One answer to "may this house go on this day"** — `houseMayGoOn`: a working day, not before
their earliest day (`houseEarliestDay` — month, named day, office date, wanted-from and the
72-hour warehouse hold, whichever is latest), not after their last day (`houseDeadline`), not on
a day they are away, and on their pinned day if they have one. The five-minute sync's placer
now uses the same earliest day, so it can no longer put a house on a day inside its hold.

**Customer calendar ([[SCH-104]]).** On Add and Edit Customer: **Don't hang before**,
**Don't hang after**, and **Don't hang between** (one or more ranges). They are the old
wanted-from / wanted-until / away fields renamed — no data moved. **"Don't hang after" is now
firm**: after the season is laid out, `pullBackPastDeadline` moves anybody past their last
allowed day onto an earlier legal day with room, and the button names anybody it could not.

**Priority customers ([[SCH-103]]).** ⭐ Priority on Edit Customer, or **⭐ Add priority /
Remove priority** on their Schedule stop — the same `rushInstall` field either way. A priority
customer goes on the **earliest day a crew is already working within 3 miles of them**
(`PRIORITY_REACH_MILES`) that has room and is legal for them — on its own within minutes, and
again on Recalculate. Only that house moves; the two days it touched are re-ordered. It never
beats a hard rule and never creates a trip just for them: an isolated priority customer keeps
their day until a crew is nearby. Removing priority moves nobody. The stop shows **⭐ PRIORITY**.

**The colour-change list ([[SCH-105]]).** Anybody on the warehouse's Color Change queue
(`needsColorChange`) is not scheduled: their badge reads **Colour change** instead of Confirmed,
they come off any unprinted day, and their record's hang date is cleared. When they come off the
list (Mark Done, or anything else), they are Confirmed again and placed on the next sync or
Recalculate. They stay in the season for everything else — the warehouse still builds their set.

**New customers are placed without a rebuild.** A customer who becomes Confirmed is put on the
nearest legal day with room by the five-minute sync (`placeJoinedHouses`); nobody else moves.
Recalculate still lays the whole season out from scratch, and its safety net still guarantees
every Confirmed customer a day ([[SCH-85]]).

**Weather, per house.** The freeze veto (31°F) used to judge a whole map block by its main
town, so a warm block could carry houses from a frozen town and the neighbour top-up borrowed
from frozen towns. Now a house whose own town is frozen that day is not put on it — by the
builder, the neighbour loan, the tail packer, the stray gatherer or the crew evener — unless
the veto was lifted because nowhere warmer had any work.

**Why this day.** Every stop has a folded **Why this day** line: their class (New hang,
October, Priority customer…), their allowed window, the warehouse hold, how near the other
houses are, and the forecast. It is read off the same rules that placed them.

**The plan checks itself.** Every Recalculate runs `validateSeasonPlan` over twelve
invariants — nobody on two days or two sheets, nobody unconfirmed on a day, nobody outside
their window or on an away day, every Confirmed customer on a day, every house with a customer
record and a working date, and **no printed day changed** (measured against a snapshot taken
before the press). Anything it finds is named on the button; it never repairs silently. A
printed day is still judged, with "ring them" on the line, because it cannot be moved.

*Where it's proved*: `schedule-v2.test.js` runs the real Recalculate offline
(`schedule-v2.harness.js` lifts ~300 real functions out of admin.html) over seeded seasons of
20, 100 and 952 houses on real Utah towns, an adversarial season, every invariant broken on
purpose, and the priority and colour-change cases.

### Install windows, the weather delay and the texts (2026-11-23)

⛔ **AND THE PORTAL SAYS NOTHING ABOUT SCHEDULING THIS SEASON ([[SCH-171]], 2026-11-25).** `portalScheduleHidden` (today before 2027, or an install day before 2027) makes `renderScheduleStrip` show one no-date line — *Install timing depends on the weather, so we don't list an exact date here. We'll reach out before our crew comes.* — to a house still waiting, and nothing to one installed, taken down, declined or sitting out; the houses on a bill lose their scheduled/installed line too. The admin Schedule, All Customers' day and the Install day column are unchanged. The Installation Timing dropdown on the portal stays (it is the customer's request, not our schedule).

⛔ **FROM THE 2027 SEASON ONLY ([[SCH-170]], 2026-11-25).** It shipped live on 23 November and ran on 2026 for two days, which the owner had not asked for. `INSTALL_WINDOWS_FROM` (2027-01-01) and `installWindowsLiveFor` decide it: no window for an install day before that date, any already written cleared by the next sync (`installWindowDiffs`, `gated: true`), the planner ignoring a pre-2027 window copy, and the portal showing a pre-2027 day as *Scheduled for <day>*. The Install day column, the Weather delay button and the confirmed-day card stay on now. Everything below describes the 2027 behaviour.

Rulings [[SCH-158]] to [[SCH-162]], from the owner's *Install Scheduling System Blueprint* for the
2027 season. Built ON Schedule V2: the day builder, the priority ladder, the lock and the crew split
are unchanged; what changed is what a customer is TOLD, and that the planner then keeps it.

**The customer is told a week, not a day.** Every customer on a coming install day carries a
window on their record — `installWindowStart` / `installWindowEnd` (plain YYYY-MM-DD),
`installWindowSetAt` (the day it was published), `installWindowReason` (`booked` the first time,
then `weather`, `missed` or `rescheduled`) and `installWindowChanges` (how many times it moved
after the first text). It is two working days either side of the day the Schedule has them on
(`installWindowFor`), clipped to the days they may be hung at all (their month, the office date,
their own calendar — asked WITHOUT the window itself, or it could never be re-centred), never
before tomorrow, and its edges step inwards off a weekend. Written by `syncInstallWindowsFromSchedule`
through the same door and right after the mirror that writes `scheduledDate`
(`syncInstallStampsFromSchedule`, on every plan save and every Recalculate), as a diff
(`installWindowDiffs`, pure): inside the window — nothing; outside it or no window yet — a new one;
on no coming day — cleared, unless the lights are up. The portal reads the window
(`PORTAL_READ_FIELDS`) and says **Confirmed for <day>** only once `installConfirmedFor` matches the
day the plan has them on ([[SCH-160]]); never a queue number, a crew or a stop order.
**Decided for 2027, not built** ([[SCH-164]]–[[SCH-167]], 2026-11-23): the Schedule reads the
forecast itself and marks a weather day the way the button does — a downpour (drizzle is worked, [[SCH-167]]), 2 in of snow, ice
(yesterday's wet and a low of 28) or a high under 35; light snow and frost are worked; a tire warning
pulls the bench houses rather than the day; only within three days out; a cleared day is offered back.
High-altitude houses get a 15 November deadline once the record holds an elevation (cutoff open, Q-038).
**The install day has its own column** ([[SCH-168]], 2026-11-23). All Customers › Install day sits
between Route and Timing: the Schedule's day large (`installDayCellHtml`, through `nextVisitFor` →
`planHangDateFor`, the same answer as the pill, which stays), TODAY / TOMORROW tinted, a passed day
amber, the WINDOW chip under it, Installed once done, No day yet otherwise; the header sorts by it
(`installDaySortKey`, unbooked last). In the portal the confirmed strip is a date card — the weekday
and date set large over the same sentence — and nothing is shown earlier than confirmation.

⚠ **The strip is redrawn once the customer record lands** (fixed 2026-11-23, the same day). The
account page fires the customer lookup without waiting for it and drew the strip a few lines
later from the INVOICE record, which carries no `scheduledDate`, no `completed` and no window — so
every customer read "You're on the list", whatever the Schedule said, since the strip was built.
`hmLoadHouseMapForInvoice` redraws it (and the no-email notice) when the lookup returns; two
browser specs in test/portal.spec.js hold it, because the jsdom gate hands the renderer a record
directly and could not see it.

**And the planner keeps it.** The window rides back onto the house as `winFrom` / `winTo`
(`SCHEDULE_SYNC_FIELDS`, blank clears) and `houseAllowedFrom` / `houseDeadline` read them as a floor
and a ceiling — below the office date and the customer's own wanted-until, above the month, the
tighter always winning, a pin still beating both ([[SCH-100]]), and a window end before the floor
ignored as a contradiction. So `houseMayGoOn` refuses a day outside the week the customer was texted,
and every mover already asks it. A window moves only when the planner had no day inside it: a lost
weather day, a crew that fell behind (the house carries `missedDays`), a pin. `install-windows.test.js`
presses twice over a seeded book and requires that nobody's window moved, adds fifteen customers and
requires the same, then loses a day.

**And the office sees it on the customer** ([[SCH-163]]). The owner: *"i want it to show in there back office."* The
window is a chip beside AWAY / NOT BEFORE / NOT AFTER / STUCK — the same `calendarFlags` rule, kind `window` — on the All
Customers row (under the hang-day pill, which stays the Schedule's own day per [[SCH-86]]), on the Schedule stop
(`stopFlagBadges`), and as a read-only line under Their Own Calendar on Edit Customer (`installWindowReadHtml`). It reads
`WINDOW Nov 10–14 · not texted yet`, `· texted`, or `· CONFIRMED Nov 12`, and adds `· weather` / `· missed` / `· moved`
when the window has moved; the title carries when it was set and how many times it has moved. Record first, the plan's
`winFrom`/`winTo` second, pending when they differ. Nothing on these screens writes it.

**🌨 Weather delay** (season bar, [[SCH-159]]): pick the day(s), lost or half, a reason; **Preview**
runs the real press on a snapshot (`recalculateCore` — the press lifted into its own function beside
`runRecalculateEverything`, inside the same listener — then `hydrate` puts the plan back) and shows
who moves, whose window changes and who is at risk; **Apply** marks the days, presses ⚙ Recalculate
everything and the mirror publishes the moved windows as `weather`. The days live on the plan as
`daysOff` (`DAYS_OFF`, PLAN_SCHEMA 5): a **lost** day is not a working day anywhere — `isWorkingDay`
reads it through `window.scheduleDaysOff`, so the 72-hour hold and every working-day count skip it
too — is never one of the locked next two days, and a lost TODAY is over before it began
(`scheduleDayIsOver`), so the 6 am press puts its houses back in the pool. A **half** day stays a
working day held to one crew (`dayLimits`, lifted again only if the half day set it).

**💬 Texts & windows** (its own Schedule tab, [[SCH-161]]). There is no texting service ([[QT-48]]);
each group is the numbers (the 📱 rules: one per phone, STOP honoured and named, no number named) and
ONE message for the bulk tool, and **Mark as texted** stamps the customer so nobody is listed twice:
tomorrow's confirmations (`installConfirmedFor`, the day's own `dayTextMessage`), today's missed
houses (`missedTextedFor`), and every window new or moved since last texted
(`installWindowTextedFor` = `start|end`; wording by reason). Under them: **At risk** (after the last
allowed day, past the 12/23 cutoff, past the window told, Confirmed on no day), **Season fill** (houses
asking for each timing option against the crew-days inside it, the full line drawn at `SEASON_FILL_CAP_PCT`, 95% since [[SCH-169]]) and **This
season's reschedules** (window changes, missed house-days by town, weather days, texts marked).
**Start New Season** clears all eight new fields. Tier 2 of the blueprint is decided and not built
([[SCH-162]], Q-037).

*If X isn't working, check Y:* a customer's window never appears → the mirror has not run (the plan
saves and Recalculate both call it) or they are on no coming day; a window moved with nothing having
happened → `winFrom`/`winTo` did not reach the house (`SCHEDULE_SYNC_FIELDS`) or a hand move/pin; the
weather preview says "the press is not available" → `weatherAction` was not handed `recalculateCore`
from the listener; a lost day still shows houses → `isWorkingDay` cannot see `window.scheduleDaysOff`.

### New hangs on the printed sheets — found by their own record, printed with every photo (2026-10-01)

[[SCH-107]]. Dax: *"we also need to ensure that we can detect new hangs, and that when new hangs are printed it prints them with their house picture/s"*.

**Who is a new hang on paper** (`printIsNewHang`): a house whose quote was converted into this customer, asked FIRST — so a new member who then picked or changed colours in the portal is still one; otherwise not if their colours were changed (a returning customer's colour change is never a new hang); otherwise the $30 new-member box or an applied re-quote.

**Who is a new hang** ([[SCH-111]], superseding [[SCH-84]]): anybody with the set-up fee box ticked, OR anybody a quote was converted into (`isNewMemberHouse`). One rule for the NEW HANG badge, the All Customers tag, the crew sheet, the photos and the build hold. Safe only because Start New Season clears the box.

**How the quote is found** (`closedQuoteFor`, [[SCH-110]]): the closed quote that NAMES this customer (`convertedToCustomerId` / `existingCustomerId`) wins; then the closed quote at the same STREET AND TOWN (whole addresses are never compared — the quote has no ", UT" and the customer does); then the same email; then the same phone. A shared email or phone never matches a different house. Found live: email-only new hangs (no phone anywhere) and a phone new hang rejected over ", UT" were all being missed.

**Not scheduled until built** ([[SCH-110]], widened by [[SCH-115]] 2026-10-07): anybody whose `needsLightBuild` is still true reads **Being built** on All Customers instead of Confirmed, and `isOffTheSchedule` keeps them off every day — new hang or returning. When the warehouse marks the bundle done the flag clears, they are Confirmed again, and the next sync or Recalculate places them. ⚠ SCH-110 originally held only a new hang, on the reasoning that a returning customer being rebuilt had already been hung before; Addie asked whether that should reach a returning customer's rebuild too (a mover's old lights are recycled and come down) and said yes — `isWaitingOnBuild` no longer asks whether the house is new at all. A house already on one of the next two scheduled days stays until the override, unless their lights are not built — see the next paragraph.

**Which warehouse list, in words** ([[WH-52]], 2026-12-09): the All Customers pill for a warehouse hold now names the list actually holding them (`whListsHolding`): **Being built** (a build), **Timer job** / **Timer coming out**, or **On Recycle**, with the place in the tooltip. Warehouse › Not needed still clears the build only, and its message now says when another list still holds them.

**Which record the sheet reads** (`printCustData`): the house's own customer id (`planCustomerFor`), like the rest of the Schedule — never the customer number first. A new hang is the customer most likely to have no number yet, a number given after they were placed, or a phone shared with a parent's house, and the number-first lookup printed the wrong house's photos or none.

**Which photo is which house** ([[SCH-109]]): every new hang with a photo gets a letter (A, B, C…) and a colour for the day. The # cell of their row is filled in that colour with the letter, and each of their photos is framed in the same colour with the same letter in the caption. The letter works on a black-and-white printer; `print-color-adjust:exact` keeps the colour on a colour one. Keyed per day across both crews (`printNewHangKeys`), so letters never repeat on the whole-day sheet or Print Whole Plan.

**Where you can see it** ([[SCH-108]]): a blue **New hang** pill beside the name on All Customers, and **NEW HANG** on their Schedule stop. Both ask the Schedule's one rule (`isNewMemberHouse`, handed to the main app as `window.customerIsNewHang`), so they always agree; the pill appears once the Schedule has loaded.

**Texting a day's customers** (2026-10-05): each Schedule day has **📱 Numbers: whole day** and one **📱 Numbers: <crew>** per crew with houses, beside Print This Day / Print Crew. Dax: *"i need a way to bulk text everyone on a given day, have it formatted for full day, crew 1 or crew 2, and then i can go to google voice and bulk text it to them."* `dayPhoneList` takes the numbers off the customer record (`printCustData`), formats them (801) 555-1234, lists a shared phone once, leaves out anybody who texted STOP (`smsOptedOut`) and names them, and names anybody with no usable number. `showDayPhones` copies the list and shows it under the day's buttons with a warning: Google Voice has no send-separately, so numbers pasted into one To box become ONE group text (everyone sees everyone, about eight at most). The same box writes the MESSAGE too (`dayTextMessage`): pick **Sending tonight** and it says *tomorrow*, **Sending this morning** and it says *today*, always with the date beside the word; it pre-picks morning when the day is today (`dayTextDefaultWhen`). Dax: *"have it so you select if your sending it at night or morning so it says like tomorrow or today."* No name (one message for everybody) and no arrival time (the plan has none). Takedown and fixer days get their own verb. `day-phones.test.js` runs both rules.

**What is printed**: every photo on the record (`housePhotos`), numbered "2 of 3", under the crew sheet, the whole-day sheet and Print Whole Plan. A new hang with NO photo gets no empty frame but is named in one line under the photos — "New hang with no photo on file: #977 Kim New — take one at the house" (`printCrewPhotoGaps` / `printPhotoGapsHtml`), so the crew is warned and the office learns a photo is missing.

⭐ **THE PHOTO COMES OFF THE LIVE RECORD, AND PRINTS ON THE BACK** (2026-10-14). Dax: *"when i printed rachel oslund it said she didnt have a picture even though I added her today"* and *"it should just appear on the back side of the new hang paper"*. Her picture was in the record's **layout map** slot (`layoutMapUrl`) and the sheet read only the house-photo slots. `printNewHangPhotoList` is now the one rule for the photo block, the photo letters and the "no photo on file" line: the house photos, then the layout map picture, and — only when the record holds neither — the photos on the quote they were converted from (`closedQuoteFor`). Each caption says which it is. And everything that is a picture sits in `printBackSideHtml`, which starts a page of its own (the back of the sheet when printed double-sided); on the whole-day sheet both crews' photos go on the back after every table. When any sheet in one print has a back, `schedOpenPrintPages` gives every other sheet a blank one, so each crew sheet starts on its own paper. And every printed photo is asked for as a JPG (`printPhotoSrc`: Cloudinary's f_jpg,q_auto,w_1200,c_limit on delivery), so a picture a phone saved as HEIC still prints — Dax: *"certain picture file types dont print corretly too if thats the case have it auto fix that"*. run-all Suite 381.
⭐ **THE PRINTING TAB'S BUTTONS WORK — THEY NEVER DID** (2026-10-14). Dax: *"printing Oct 14 isnt working figure out why i think it may be a printer error"*. It was not the printer. From the day the Printing tab was built (2026-08-20) its seven Print buttons (Print today, warehouse, each crew, builds, recycles, colour changes) were answered inside the schedule's **change** listener, and a button never fires change — so a press did nothing: no window, no message, no error. The branch now sits in the **click** listener beside the Scheduling tab's per-day buttons, which always worked. And the print dialog no longer opens a fixed 300ms after the sheet is written: `printWhenImagesReady` waits until every photo has loaded or failed (never longer than 8 seconds), so the new hangs' pictures are on the paper rather than blank frames. run-all Suite 104.

### Three things that move somebody up a season

Added 2026-09-03. Dax asked for three new priorities and put two limits on all of them:
*"dont do someone in a month they dont want to be hung though and dont make a route that
is 100 miles longer because you were to worried about priority... a higher goal is to
shrink total miles."* All three land on **Recalculate everything** and nowhere else.

**1. The weather.** Before it lays anything out, that button fetches one Open-Meteo
request covering every town in the book (`loadSeasonForecast` — the same free, keyless
service the Routes tab's weather card already uses, about sixteen days ahead) and fills a
town→date→high table. `rebuildSeasonDays` hands the builder a plain lookup, so
`planNewCrewDays` stays pure and every test suite still builds a whole season offline.
Inside the builder there are **two rules and only one of them is hard**:

* **The cutoff is a veto — and it is 31°, not 35° (changed 2026-09-09).** Dax: *"31 degrees
  or lower in that area is vital and above 35 degrees can be prioritzed however you would
  like because its not essential but it is preferable."* A town whose forecast high for
  that date is at or below `COLD_DAY_MAX_F` (**31°**) is not offered the day at all. That
  is done as two passes rather than one more clause in the comparison, because of the
  *"unless"*: if nothing warmer has anybody waiting, the second pass runs with the veto
  lifted and the crew goes out anyway. The rule holds a crew back from the cold; it never
  holds them back from working.
* **32–35° is a strong dislike, not a refusal.** `COLD_DAY_CHILLY_F` (35°). A chilly town
  sorts *down* — ahead of the ordinary warmth bands, but still below urgency and below how
  full a day it can make — and can never be refused the day. The difference from a veto is
  exactly this: a vetoed town loses **even when it is the more urgent one**; a chilly town
  does not. Ruling **SCH-55**; SCH-44's cutoff half is superseded and the rest of it stands.
* **Warmth above the cutoff is only a tiebreak, and it is banded.** It sits *below*
  urgency and *below* how full a day the town can make, and it only fires when one town is
  a whole `WARMTH_BAND_F` (10°) warmer. Two Wasatch Front towns on one day are a degree or
  two apart; letting that decide would overrule *"the town with the most houses waiting"*
  — the rule the season is built on — on the strength of forecast noise.

⚠ **No forecast is not a cold forecast.** Most dates are past the sixteen days, and a town
with no located house has no place to ask about. Every one of those is "no opinion" and
the plan comes out exactly as it did before any of this existed. The season bar carries a
line saying which forecast the plan was laid out with, including *"laid out without it"*
when the service could not be reached — a plan laid out blind otherwise looks identical to
one laid out warm. The crew-days the *"unless"* could not avoid are counted and said out
loud, because a crew sent out at 30° reads as the rule not working.

**2. A day that was promised and did not happen.** A house going back in the pool off a
date that has already passed is a house the crew did not reach, and `rebuildSeasonDays`
writes that date onto it (`markHouseMissed`); the *"not all of them got done"* screen does
the same, which is a better signal because somebody typed it. `houseInstallPriority` then
gives them a **rank of their own at 15** — third overall, just behind new hangs and
asked-sooner (10) and ahead of every month (October is 30) — and the town with them in it
rises too, since a town's urgency is the best number in it, which is the *"higher priority
for where needs to be routed"* half of the ask.

⚠ **That rank changed on 2026-09-09 and the old answer is worth knowing.** Until then it
was a bump of five INSIDE the tier and never out of it, so a missed October house still sat
behind a new hang and a missed Any house still sat behind everybody who asked for October —
on the argument that being missed is a reason to go first among your equals and not a reason
to be given a month somebody else asked for. What that missed is WHY they are late: we named
a date and did not turn up. Dax, 2026-09-09: *"we want houses that were scheduled for a day
but werent to take priority just below new hangs and set priority customers because we want
to get to them as soon as possible because we told them theyd have lights on that day and
that didnt end up happening."* See ruling **SCH-61**; the month guard below is the half of
the old argument that is untouched and still holds.

⚠ **`Math.min(tier, 15)`, never a flat 15.** Being missed may only pull a house UP. A flat
assignment DEMOTES a missed new hang from 10 to 15 — the one way this change could have made
somebody later than they were before it, and the sabotage a red-check exists to catch.

⚠ **The tiers were respaced from 0,1,2,3,4 to 0,10,20,30,40,50 for exactly this.** With
nothing between them the only way up was into the next tier, which would have let a missed
October house outrank a new hang and a missed Any house jump the whole October queue. Ten
apart is what leaves room to rank something BETWEEN two tiers, which is exactly where the
missed rank of **15** now sits — between asked-sooner at 10 and the office's own typed date
at 20 — so it needed no respacing of its own. Nothing reads these numbers for their value;
every comparison is `<` or `>`, so the spacing can move and the ORDER cannot.
*(Respaced once more on 2026-09-09 — `-10,0,5,10,15,20,30,40,50,60` — to open a slot for a
date the office typed, two for a new member's own clock, and one for a house the crew never
reached. Nothing changed places; see **Closest to a date the office typed** below.)*

⚠ **It is recorded as a list of dates, not a counter.** Recalculate gets pressed twice in a
row and Undo puts the plan back so it can be pressed again; a counter would climb each time
and turn one missed morning into a customer who outranks the book. A list is idempotent,
and it lets somebody missed three times go before somebody missed once (`missed` is carried
into the builder's queue sort for that).

**3. A customer the office moves up by hand.** `rushInstall`, a checkbox in Edit Customer
beside the timing preference. It ranks **level with a new hang — not above one** (Dax,
2026-09-09: *"ask sooner is the same as new hangs"*), so it puts them at the front of the
queue the moment their town is being worked and cannot invent a day for them.

⚠ **This changed on 2026-09-09 and the old answer is worth knowing.** It used to be the
top tier, ahead of new hangs, on the argument that an override which cannot override is not
an override. What that missed is the cost: a rushed house outranked its own town, so one
phone call could pull a single customer onto a day whose crews were working somewhere else
— and a stop no crew can reach is a one-man trip. See ruling **SCH-49**, which supersedes
SCH-46.

⚠ **And it does not earn their town a crew-day** (added 2026-09-09). Dax: *"if someone
has priority that doesnt mean they will be done the very next day it means they will be
done the very next time it makes any sense in a route."* A town's urgency is the **best
number in it**, so one rushed house in a town of one made that town look as urgent as a
town holding thirty October houses — and it won a crew-day of its own on day one, which
is exactly how Darlene Price ended up alone on 1 October with a crew rostered for her.
`houseInstallPriority(h, cust, {forTown:true})` drops the rush flag, and that is the
number `allowedStats` scores a town on; the house's own queue position is unchanged.


⭐ **And a rushed house CAN move its area up, once the area can carry a day** (added
2026-09-09, [[SCH-64]]). Dax, asked directly: *"it can move their area up unless
something else is prioritizing above it."* The rule above shipped that morning as a
blanket refusal, and it was too wide: what he was looking at was a town of ONE scoring
as urgent as a town of thirty, so the fault was never that priority moved an area — it
was that the area could not fill a morning. Now that an area is a block of about twenty
adjacent houses, moving one up moves a real day, and the gate is `fillableCount`: nine
houses or more, derived from `ONE_MAN_MAX_HOUSES`, because below that a crew is a
one-man trip and that is the shape of the day he complained about.

⚠ The Darlene Price case is **still refused** — one rushed house on its own earns its
area nothing, and Suite 315 still asserts it. And *"unless something else is prioritizing
above it"* needed no code: a rushed house scores 10, a new member out of time scores 5
or -10, and the town pick already compares urgency first.

⚠ **The missed bump is deliberately NOT dropped with it.** A house the crew drove past
yesterday moves its town too — that is what was asked for, and the town really is more
urgent. Being asked to go sooner is not the same claim about the town. New hangs are
untouched in both. Ruling **SCH-54**.

⚠ **The two orderings read the flag in different places, on purpose.** The Schedule has a
new-hang tier, so `houseInstallPriority` puts a rushed house in it (10). The nightly sweep
has no such tier — new hangs are the sort key on the pool that feeds `fillDays` — so
`installPriority` no longer reads the flag at all and that sort does instead. They still
agree; each says it where it actually ranks.

⚠ **None of the three touches the month.** `houseAllowedFrom` and the office's own date box
(*Install Closest To This Date* since 2026-09-09; it was *Don't Install Before This Date*)
are untouched by any of them, so a November customer who is rushed, or who was missed, is
taken first on the first **November** day and not one day earlier. The box says so on screen.

### Their own calendar, and being stuck on a day (added 2026-09-28)

Three new things on **Add a Customer** and **Edit Customer**, all under **Their Own
Calendar**. None of them changes the **Installation Timing Preference** dropdown — October,
November, November before Thanksgiving, After Thanksgiving and a named day all still decide
exactly what they always decided. Addie asked for that explicitly, and `away-calendar.test.js`
holds it by running all five with no calendar set and requiring the old answers.

⛔ **YOU DO NOT HAVE TO PRESS ANYTHING.** Addie, after the first version shipped: *"Okay
nothing should change on how it is now. It should be an add on and I should not have to
recalculate anything."* All three take effect **by themselves**: `SCHEDULE_SYNC_FIELDS` carries
them onto the plan and the timing sweep then moves the affected house — and that sweep runs on
every customer change, whenever the Schedule tab is opened, and on a five-minute timer. Ruling
**SCH-101**.

⛔ **AND IT IS AN ADD-ON: A CUSTOMER WITH NONE OF THE THREE SET IS NEVER MOVED BY ANY OF IT.**
The sweep only ever touches a house that is actually in the wrong place, and it is a LOCAL
move — the house goes to the nearest day it is allowed on, preferring one already working its
town. Nothing else on the plan is reshuffled. A full re-flow is what ⚙ Recalculate everything
is for, and that is a separate decision.

⚠ **THE ONE CASE THAT STILL NEEDS THE BUTTON**, and it says so on screen: a pin to a date the
plan has **no crew-day for at all**. The sweep only moves houses between days that already
exist, so it leaves that house where it is and reports *"N stuck to a day the schedule does not
have"* — pressing ⚙ Recalculate everything creates the day, or pin them to a day that is
already there. It is reported under its own reason rather than lumped in with "no earlier day
has room", which would send you looking for a full day. **Clearing a box clears it on the plan** (`blankClears`) — without that, a
date typed once would hold that house for the rest of the season with nothing on screen able to
take it back.

**1. When they are away — never schedule these days.** A list of date ranges (`awayDates` on
the customer, up to 12). No crew is sent on those days; the schedule works around them and
puts the house on the next day that suits. Ruling **SCH-98**.

- This is the **first date rule in the app that is a hole rather than an edge**. Every other
  one is a floor (`houseAllowedFrom`) or a ceiling (`houseDeadline`) — one day, compared once
  — and neither can say *any day but these*. So an away window is asked **per candidate day**,
  through `houseAwayOn`, at eight places: the builder's town head-count, its pick, its
  neighbour scoring and its borrow; both stray gatherers; the tail packer's whole-day ride and
  its per-house move; and `nextInstallDayFor`, which is what the five-minute sync uses.
- **Both dates are needed.** A row with one end filled in is dropped and the save says so. Read
  as "gone from then on" it would silently block the rest of that customer's season, and the
  first anybody would know is a crew at an empty house.
- Both named days count as away — somebody gone "the 10th to the 20th" means both of them.
- **All four dates are SAID on the rows they decide** (ruling **SCH-157**, 2026-11-18). The Schedule row wears
  `AWAY Nov 20–24`, `NOT BEFORE Nov 21`, `NOT AFTER Dec 5` beside its STUCK badge, and the All Customers
  row carries the same chips (plus `STUCK Nov 27`) under the hang-day pill. One rule, `calendarFlags`, for both.
  It reads the customer record first and the plan's copy second, and where the two differ the chip's title says
  the schedule has not picked it up yet. A pin to a day that has gone reads `(passed)`. Nothing is drawn for a
  customer with none. Until then a saved window looked exactly like an unsaved one — Addie: *"I update this and
  nothing is showing"* — because the only visible effect was the house moving, and that waits for the sync,
  never touches the next two scheduled days, and never moves a house already hung. Suite 435.

**2. When they want it done.** A from/until pair (`wantedFrom` / `wantedTo`). We never hang them
before the first date and the schedule aims to have them done by the second. Ruling **SCH-99**.

- It is a **window**, which is a shape the app already had, so it rides the two functions that
  already do floors and ceilings rather than becoming a third mechanism.
- **The latest of the floors always wins** — their month, the office's date box, their own
  window. A window opening 20 October does **not** pull a November customer into October. A
  window can delay somebody; it can never drag them into a month they ruled out.
- A window whose **end sits before their own month opens** is a contradiction, not a window, so
  the last day is dropped and the floor still holds. The tail packer reads an impossible window
  as *this house may never move*, which would pin the customer wherever the builder first put
  them, silently.

**3. Stuck on one exact day.** One date (`stuckOnDate`). Pins them there and **nothing moves
them off it** — not Recalculate everything, not the tidy-up sweeps, not the five-minute sync.
Ruling **SCH-100**.

- **The quickest way to set it is on the Schedule tab**, not here: every install stop's control
  row has a 📌 **Stuck here** button, which pins them to the day you are looking at. Press it
  again to unpin. A stop that is pinned carries a 📌 STUCK badge on its name so it reads while
  you scan the day. The button and this date box are **the same field** — either one sets it.
- The button has **three states**: not pinned, *Stuck here — unpin*, and *Stuck on <date> — pin
  here* when the pin points at a different day, where pressing it moves the pin to the day you
  are on.
- It is on install stops only. A takedown has its own Soonest/Latest choice and a fixer route is
  its own day. And a stop that came in from an imported CSV cannot be pinned, because there is no
  customer record to write to — it says so rather than doing nothing.

- It is expressed as **a window one day wide**: `houseAllowedFrom` and `houseDeadline` both
  return the pinned day. Every mover in the app already refuses a day outside that window, so
  one rule in two functions holds the house in all eight places at once.
- **It overrules everything else** — their month, the office's date box, their wanted window and
  their away dates. A pin is not a preference to be weighed; it is somebody in the office saying
  this house is on this day.
- `placeStuckHouses` is what actually puts them on the day, at the end of Recalculate everything
  and **after** the Confirmed safety net: the net guarantees everybody has *a* day, this moves
  the pinned few onto the *exact* day.
- **A pin onto a locked day (the next two scheduled days, [[SCH-106]]) is refused**, because that sheet is already
  printed, and the press names whose pin it was so you can re-print or pick another day.
- **Start New Season clears it**, like the Soonest/Latest takedown choice. A day agreed for last
  Christmas is not a day agreed for next.
- Pinning somebody onto a day they said they are away is allowed — the pin wins — and the save
  says so, so you can decide which is right.

⛔ **None of the three can leave a Confirmed customer off the schedule.** That is the headline
rule, and all three only ever move somebody **later**. `placeConfirmedLeftOff` walks past an away
window rather than giving up inside it, and the builder treats a town that is entirely away today
as *ask again when they are home* rather than as nobody left to place — which is where this could
have broken in silence, with the rest of the season falling off the plan and no error anywhere.

### Who counts as a new hang, on the tab and in the builder (changed 2026-09-05, SCH-81)

⛔ **PUT BACK 2026-09-18 ([[SCH-84]]).** Dax: *"just figure out how we had it and put it back like that"*. `isNewMemberHouse` is the closed quote alone again, so everything below describing the fee-box half of the union is history. The builder's own reading of the fee box (`houseInstallPriority`) was never changed by SCH-81 and still stands.

Two things on the Schedule tab used to answer this differently, and Dax was looking at the
disagreement: *"one of the top priorites is new hang but I have people with the $30 set up
fee aka a new member who arent being treated as a new member in schedule."*

- **The builder** (`houseInstallPriority`) has always read the **Charge new member
  installation fee** box on the customer record — `chargeNewMemberFee` — and put a ticked
  one in tier 10, ahead of everybody. That half was working.
- **The tab** (`isNewMemberHouse`) read something else entirely: whether a **closed quote**
  existed against that house, which is what Convert-to-Customer leaves behind. It is what
  draws the **NEW** badge on a stop, fills the **New members** figure on the stats bar, and
  decides whether the crew sheet prints the row as NEW or INSTALL.

So a customer added through **Add Customer** with the fee box ticked, who never came
through a quote, was routed first by the builder and shown as an ordinary install
everywhere the office could see. `isNewMemberHouse` is now the **union**: the fee box, *or*
a closed quote. Either one means the same thing on the ground — nobody has hung this house
before.

⚠ **Both halves are needed.** Ashley Wray's fee box is not ticked and her closed quote is
the only record that she is a new hang, so the quote branch stays. And the fee branch is
what fixes the case above. The same union is already what `printIsNewHang` uses to decide a
crew photo and what `audienceNeverAsked` uses to decide who the RSVP skips.

⚠ **This is safe only because the fee box is season-scoped.** Until 2026-08-21 nothing ever
cleared `chargeNewMemberFee`, so reading it here would have called every past customer new;
**Start New Season** now clears it on every customer as part of the season reset. A check in
`run-all.js` asserts that write still exists, and says to revert this to the quote alone if
it ever goes.

**If somebody is not showing as a new hang in Schedule:** open their record and look at the
**Charge new member installation fee** box. Ticked means NEW, from the moment the Schedule
tab next draws — there is nothing else to press.

The Schedule's day panel badges a rushed house **ASKED SOONER** and a missed one
**MISSED ×n**, and the button's summary names how many of each it moved — a customer who
quietly changes place in a season is what this office rings up about.

*Where it's proved*: run-all.js **Suite 300** runs the real builder against a cold snap and
the real ordering against fixtures; 24 sabotages were red-checked against it.
*Rulings*: [[SCH-44]], [[SCH-45]], [[SCH-46]], [[SCH-61]] in `claude/questions-map.md`.

### Closest to a date the office typed

Added 2026-09-09. The staff-only box in Edit Customer is now **Install Closest To This
Date** — it was *Don't Install Before This Date*, and it means both halves. Addie, asked
whether it should stay a floor, become a pure target, or sit beside a second field:
*"Still never before, but aim just after it."* Asked how close: within a week. Asked
calendar or working days: *"Working days."*

⚠ **The season planner had never heard of the field at all**, which is the part worth
knowing before anybody hunts a bug here. `houseAllowedFrom` read the customer's own
Install Timing and nothing else; the date was honoured on the **Routes** side only (route
generation, the nearby-house suggester, auto-scheduling a new customer), so a date typed
in Customers held the house off a crew route and did nothing whatever to the plan.

Three functions read one field, and it reaches them as `h.notBefore` on the house rather
than off the customer record — so each stays self-contained for the suites that lift it
alone:

* **The floor** — `houseAllowedFrom`. Unchanged in meaning: never before that day. **The
  later of the two dates wins, always.** A November customer with 12 October typed on them
  is still a November customer; the office date may move somebody later, never into a
  month they did not ask for.
* **The ceiling** — `houseDeadline`, via `staffDateWindowEnd`, five working days on
  (`STAFF_DATE_WINDOW_DAYS`). It sits **above** the preference branches and wins, because a
  house with 12 November typed on it and October on its own form would otherwise be handed
  a 31 October ceiling sitting *before* its own floor — and `packTailCrewDays` reads an
  impossible window as *"never move me"* rather than as a contradiction.
* **The place in the queue** — `houseInstallPriority`, tier **20**: behind new members
  (and, since [[SCH-49]], behind a rush install, which is level with them),
  ahead of October. Addie: *"New members come first... The staff dates should be second to
  these."* ⚠ This is **not** [[SCH-15]]'s named day. A customer who writes 11/9 on their own
  form is a wait, not a hurry, and stays at 40; the office typing a date is the same kind of
  act as ticking the rush box.

**A week is five working days everywhere in this feature.** The 72-hour warehouse hold
already skips weekends and Thanksgiving, so a ceiling counted in calendar days sitting
beside a floor counted in working ones would quietly shrink every window that crossed a
Sunday, and the two would disagree about the same customer.

**Time running out moves a house up, and the towns re-order themselves.** Nothing in the
planner had a clock in it — October was tier 20 on 1 October and on the 28th alike. A house
within `DEADLINE_PRESSURE_DAYS` (5) of its last allowed day, or already past it, now goes to
the front of **its own tier** (`deadlineIsClose`). Because a town's urgency is the best
number in it (`allowedStats`), its town rises for its next crew-day and the days rearrange
with nothing new deciding them — which is the half Addie actually asked for: *"if its almost
november and october has still not been done yet. We will rearange the days we are doing
those houses based on the costumers that urgently need to be done."*
⚠ **One bump, never two.** The missed-day bump and this one are an **or**, not a sum: five
is half the gap between tiers, and ten would land the house exactly on the tier above.

**A new member has a week, two at the outside.** Past `NEW_HANG_TARGET_DAYS` (5 working
days from conversion) they go to the front of the new hangs; past `NEW_HANG_LIMIT_DAYS`
(10) they go **ahead of everybody, rush installs included** — the only thing above tier 10.

⚠ **Read this beside [[SCH-49]], which landed the same day and pulls the other way.** A
rush install used to be the top tier and was demoted to 10 precisely because a top tier
could pull one customer onto a day whose crews were elsewhere. This puts something back
above it — and it is safe only because [[SCH-50]] closed that harm at the *day* level:
a house whose town is on neither crew's route is now rehomed rather than left there. So
this orders a house first without inventing a day for it. If that rehoming is ever
removed, this is the second thing that breaks.

⚠ **And a rush install no longer sits above a week-old new member** — it is level with an
ordinary new hang (10), so an overdue one at 5 leads it. Neither ruling addressed that
pair directly; it falls out of the two together, which is why Suite 315 asserts it rather
than leaving it to be inferred.

⛔ **Neither the office date nor the overdue-new-member bump moves a TOWN** ([[SCH-54]]).
A town's urgency is the best number in it, so one house at −10 would score its whole town
better than anything in the book and a town of one would win a crew-day of its own — the
Darlene Price shape arriving through a new flag. `houseInstallPriority(h, cust, {forTown:
true})` drops both, exactly as it drops the rush box. They still order the house the moment
a crew is going there, which is what *"ahead of everybody"* has to mean once a house cannot
earn its town a day. ⚠ **The deadline-pressure bump is deliberately NOT dropped** — a
deadline running out is a claim about the work, not about one phone call ([[SCH-45]]), and
[[SCH-58]] asked for the towns to re-order themselves in as many words. It is also how the
office date's own week still reaches the town: as that window closes, the house's deadline
does, and the town climbs.

⚠ **This one is an inference, not a ruling.** Dax's [[SCH-54]] named the rush box; Addie's
[[SCH-57]] and [[SCH-59]] were written before it existed and never mentioned towns. Reading
his rule as covering all three "a person decided about one customer" flags is the merge's
own judgement — it is the reading that cannot re-create the bug he had just reported, and
it is one line to flip if he meant it narrowly.

⛔ **The clock is gated on the new-member box, never on `tier === 10`.** Since [[SCH-49]] a
rush install shares that tier, and `newHangWaitDays` counts from `createdAt` — so a tier
test would hand −10 to every rushed customer on the book the moment the box was ticked,
because a returning customer was created seasons ago. That is a silent reversal of
[[SCH-49]] and a return of the stranding it was written to stop.

⚠ The **72-hour hold runs inside that week, not before it**: asked where the clock
starts, Addie said *"When they are converted to costumer"*, with the hold in front of her.
So roughly three of the five working days are spent held and the usable window is the back
half. That is the rule as given. ⚠ Measured from `createdAt`, which is safe only while no
importer sets `chargeNewMemberFee` — the bulk import stamped all ~945 houses with one
`createdAt`, and the last thing that measured from it flagged the whole book. A new member
with no `createdAt` is left exactly where they were.

**A cleared date clears the plan.** `notBefore` is the one entry in `SCHEDULE_SYNC_FIELDS`
carrying `blankClears`. The sync's standing rule is that a blank on the customer never wipes
what the plan holds — written for half-loaded records, and still right for the town, the
timing, the name, the phone and the notes. Here an empty box is a person deliberately
lifting a restriction, and Addie was asked directly. **Opt a field in; do not relax the
guard.** Without it a date typed once would hold the house for the rest of the season with
nothing left on screen to remove.

*Takes effect on* **Recalculate everything**, like the three above.
*Where it's proved*: run-all.js **Suite 315** runs the shipped functions in a sandbox — the
floor, the working-day ceiling across a weekend and across Thanksgiving, the tier order, the
single bump, the new member's clock, and the date travelling both ways through the sync.
*Rulings*: [[SCH-56]], [[SCH-57]], [[SCH-58]], [[SCH-59]], [[SCH-60]] in
`claude/questions-map.md`.

### How many crews there are, and what they are called

Addie, 2026-09-04: *"on schedule can you make it so we can add on crews and name them?"*

Schedule → the **Crews** bar at the top: one row per crew with its name and its town,
and beneath them **+ Add a crew** / **Remove &lt;name&gt;**. Naming has always worked;
adding is what did not. The same number is settable from Routes → **Crews out on a
normal day**, which is now a dropdown rather than a pair of radios — two radios could
only ever say one or two, so picking *Two* would have quietly dropped a third crew
somebody had already named.

**One number, in one place.** `settings/scheduling.crewsPerDay` is the whole answer to
"how many crews". It was already what the season builder, the tail sweep and
`surplusCrewDays` read, so both controls write it and the crew *list* pads itself from
it — the names ride with the plan as they always have, the length does not. Making the
list a second answer would put two numbers in two collections in charge of one fact, and
the day they disagree somebody is handed a sheet the season was never built for.

⚠ **A crew you add gets nothing until Recalculate everything is pressed.** The days
already built do not know about it. Both controls say so rather than leaving it to be
discovered from an empty sheet.

⚠ **Removing a crew that is holding houses on the day you are looking at is refused.**
Nothing would be lost — the towns are re-shared on the next render — but those houses
would move onto another crew's sheet with nothing said, and a sheet that changes under
somebody already holding paper is what the 48-hour lock exists to prevent.

⚠ **The ceiling was in two places and the second one was the quiet one.**
`normalizeCrews` mapped over a two-entry list, so a third crew could not exist; and
`loadSchedulingSettings` clamped the saved count to `(n === 1) ? 1 : 2`, so a third crew
that *was* written was read back as two **on the next login** — the season silently
rebuilt for two, one named crew got no day, and nothing anywhere went red.

**What follows the count now, rather than being written out as a pair:** which towns each
crew holds (`dayCrewTowns`), which houses land on which sheet and the 20/20 hand-back
(`dayCrewHouses`), how many crews a day actually wants (`dayCrewCount`, still capped at
the crews that exist), and which crew works a one-crew day (`daySoloCrew`, which now
falls back to the first crew when the stored one has since been removed — wrong about
*who* beats a printed sheet with nothing on it). The rules themselves are unchanged: a
crew is still its own town plus at most one neighbouring one, still twenty houses, and
the hand-back is still a hand-back rather than a leveller.
⛔ **That last clause is no longer true — see "The crews on a day are even" below
([[SCH-97]], 2026-09-26).** The hand-back still runs first; a leveller now runs after it.

*Proved by run-all.js suite 304, which runs all of it — the two-crew answers are
re-asserted beside the three-crew ones, because the expensive failure is not "three does
not work", it is "three works and two quietly changed".*

### Why a route map can show Google's "Oops! Something went wrong" box

Added 2026-10-13. Dax pasted the two route maps for a day, both reading *"Oops! Something went wrong. This page didn't load Google Maps correctly."*

**It is the map key, not the route.** Measured on the live site: Google refuses the old script-tag key on both admin addresses (highlighting-utah.netlify.app and highlightingutah.com) with `RefererNotAllowedMapError` — the same words are filed under Admin Errors in the Inbox — and draws maps with the Firebase key on both. The page loads the Firebase key now; the old key is `MAPS_KEY_SPARE` in `rmMapsKeys`, tried once if Google ever refuses the first. ⚠ Before this, that swap only rebuilt the roof-measure maps, so every Schedule route map stayed on the Oops box until the page was reloaded; `window.scheduleMapsRebuild` redraws them too. If the box comes back: read Admin Errors for the Google error name first — it says which rule refused the key.

⚠ **And every other map on the page has to be let go too (2026-10-14).** The swap loads Google's library a second time, and a map made by the first copy is not a `Map` to the second — so the Routes map, the customer overview map and the address previews, which the swap did not rebuild, threw `InvalidValueError: setMap: not an instance of Map` the next time a marker or line was put on them (twice in Admin Errors on 13 October). `rmTryOtherMapsKey` now sets every one of them back to null in the same onload, so each is built fresh on the new library when it is next drawn. *Proved in* `error-fixes.test.js` §3, which finds every `new google.maps.Map` in the file and fails if the swap forgets one.

### Why the forecast beside the map can be blank

Added 2026-09-10. Dax, looking at a day's two route maps: *"the only issue is I cant see
the forecast."*

**Nothing was broken.** Open-Meteo answers about sixteen days ahead. On 10 September the
season opens on 1 October — twenty-one days out — so no day in the plan had a forecast,
and every chip was correctly absent. ⛔ **But absent is not an answer**: "no forecast
yet" and "the forecast is broken" looked identical, and it took a bug report to find out
which.

An empty strip now says why, and the three reasons get three different sentences:

| why it is empty | what it says |
|---|---|
| the day is further out than the service answers | *"No forecast this far ahead — it reaches to Sep 25."* |
| the fetch failed | *"No forecast — "* and the error |
| in range, but no house in those towns is on the map | *"No forecast for Levan — no house there is on the map yet."* |

The first is a **wait** and says when to look again; the second is a **fault**, because
telling somebody to wait for a forecast that is never coming is worse than silence; the
third is a **data gap** the office can fix.

⚠ **The old rule survives where it was right.** A town with no number still gets **no
chip of its own** — a dash beside every unknown town is a row nobody reads. Silence per
town, an explanation per day, and the sentence appears only when the whole strip would
otherwise be blank.

⚠ **And the horizon is read off the table that was actually fetched**, never from
`FORECAST_DAYS` and a clock — those differ the moment the service trims its range or the
fetch is an hour old, and a promise about when the forecast arrives is worth nothing if
it is computed from a constant.

*Where it is proved*: run-all.js **Suite 314**. 6 sabotages red-checked.
*Rulings*: [[SCH-70]] in `claude/questions-map.md`.

### What the strip shows when there is no forecast

Added 2026-09-10. Dax, looking at a day in October on the tenth of September: *"I dont
see the forecast down here"* — with the strip correctly reading *"No forecast this far
ahead — it reaches to Sep 25."*

⛔ **[[SCH-70]] was right and still left him with nothing.** Teaching the blank strip to
explain itself was the correct answer to "is it broken or just early", and by the time
he read it he had stopped asking that. The season opens three weeks out and the free
service reaches sixteen days — so for **most of the season there is no forecast at
all**, and a strip that only ever shows forecasts is blank for most of the season no
matter how well it explains itself.

So past the horizon it shows what the weather usually does, from ten years of recorded
highs out of the same service’s archive:

| date | Lehi | Herriman |
|---|---|---|
| 1 Oct | ~71° | ~69° |
| 10 Nov | ~53° | ~52° |
| 15 Dec | ~39° | ~39° |

⛔ **A typical high is not a forecast, and the whole design turns on that.** It never
reaches `forecastHighFor`, `forecastIsCold` or the warmth band, so it cannot veto a
town, move a house, or count towards the cold-day tally. This repo has said since
`COLD_DAY_MAX_F` that *"no forecast is not a cold forecast"*; letting a ten-year average
refuse somebody a date would be that same mistake in a new costume — and it would do it
**quietly**, because every screen would still look right.

It is drawn so the two cannot be mistaken for each other: a tilde on the number, a
dotted outline, **no snowflake even at freezing**, and one footnote per strip saying
*"typical for the time of year, not a forecast"*.

⚠ **The curve is smoothed, and that is not a detail.** Measured at Lehi over ten years:
a single date averaged across all ten still swings **28°** between its warmest and
coldest year, and 15 November reads 56° raw against a seasonal trend of 50° — six
degrees of one warm autumn. A fortnight either side gives 150 samples a date, and
dropping half the years then moves the curve by at most **3.3°**. The smoothed number is
a season; the raw one is noise wearing a decimal point.

⚠ **Fetched once a day, and only for the panel.** Ten years of past weather does not
change between elevenses and lunch, and making Recalculate everything wait on ten
requests for numbers that change nothing about the plan would be pure delay in front of
the office. The forecast belongs in that gate; this does not.

*Where it is proved*: run-all.js **Suites 326 and 314**. 13 sabotages red-checked — and
the first pass caught only 11. Taking the tilde off the chip went green because the
footnote carries one of its own, and widening the window to 400 days went green because
the suite was reading the constant with a regex that never matched and silently grading
against a hard-coded 7.
*Rulings*: [[SCH-72]] in `claude/questions-map.md`.

### Why the crew goes back to an area it has already worked

Measured 2026-09-11, and **nothing was changed as a result**. Dax, looking at a route:
*"i can visualize how we couldve done them first while we were in that area so we didnt
have to go back."*

He is right that it happens. Over 8 simulated seasons the plan visits each grid area
**2.80 times**. ⛔ **But the floor is 2.21, and it is made of promises**: an area holding
an October customer, a November customer and an after-Thanksgiving customer needs three
trips however the day is built.

The mix was read off the **real 2026 client list**, not guessed — 1056 rows:

| asked for | rows |
|---|---|
| October | 218 |
| November | 255 |
| Thanksgiving or a specific date | 18 |
| "ANY", or nothing at all | 549 |

So 48% are genuinely constrained, and only about **0.6 visits an area** is avoidable —
a fifth of what it looks like on the map. ⚠ That avoidable part is real and located:
**196 groups** of houses sharing both an area and an earliest date are still split
across dates, and none of them is too big for a crew to have swallowed whole.

⛔ **Six rules and one redesign were built and measured. Every one was rejected.**

| what was tried | miles/season | visits/area | crew-days |
|---|---|---|---|
| as it ships | 15,369 | 2.80 | 420 |
| finishable first | 15,301 | 2.75 | 412 |
| leave no tail under 8 | 15,842 | 2.71 | 427 |
| never skim a neighbour | 15,865 | **2.34** | **475** |

*Never skim* nearly reaches the floor and **loses 16 books out of 16** — 77 miles and
**7.7 crew-days a season** — because it buys tightness by leaving seats empty. That is
against Addie’s *"a day of 12 should fill up to 40"* and Dax’s own *"more days
generally is more gas"*.

⚠ *Finishable first* looked free on the averages and is a **coin flip: 8 books better,
8 worse, worst book +56 miles**. An average across books hides that completely, and
shipping it would have been shipping noise with a plausible story attached.

⛔ **And the redesign that would actually dissolve the problem is worse still.** Cutting
the day’s block from the houses *available today*, rather than filtering a grid built
once, drives **14% further** (17,697 against 15,527): the houses free on any one date
are sprinkled across the whole valley, so clustering them gives a loose day. The
pre-cut grid keeps days tight at the price of revisits, and that price is the cheaper
one.

⚠ **The first run of that measurement said the redesign won handsomely — because it had
silently left 1,559 people unscheduled.** `planBlocks` returns outliers wrapped as
`{house: {...}}`; the harness read `.id` straight off the wrapper, got `undefined`,
never removed them from the pool, and scored a season that skipped a third of the book.
**A cheaper season is only cheaper if the same people got their lights**, and a
measurement harness needs that assertion as much as the app does.

*Where it is proved*: nowhere in run-all.js — there is no behaviour change to pin.
The scripts were scratchpad/revisit.js, borrow-measure.js, borrow-sig.js and
reblock.js. ⚠ **None of the four is in the repo** — they were session scratch files and
were never committed, so do not go looking for them. The measurement is not reproducible
from main; what survives is the finding above and the harness bug it turned on. Named
without backticks for that reason (2026-09-19).
*Rulings*: [[SCH-75]] in `claude/questions-map.md`.

**A house left out on its own joins the day the crew is in its area** (2026-09-24,
[[SCH-96]]). Dax: *"we do a house in Lehi way out of the way and then two days later we
are going to be in that same area of Lehi so I would rather they got put in a day where
we are in that area."* The builder above cannot see it: a crew-day that is short tops up
from the nearest neighbouring area, and an outlier gets a day of its own, so one house can
sit miles from the rest of its sheet while a crew works its street a couple of days away.

`gatherStrayHouses` runs once, after the tail sweep and before the crews are numbered. It
looks for a house **3 miles or more** from everything else on its crew-day
(`STRAY_FAR_MILES`) and a crew-day on another date with a house **within 1.5 miles**
(`STRAY_NEAR_MILES`), and moves it there. What it never does:

- move anybody before their first allowed day or after their last;
- move anybody **later** by more than a week (`STRAY_LATER_MAX_DAYS`), or at all if the
  plan is hurrying them (asked sooner, a new hang, missed before, running out of time,
  or a named day). **Earlier** is always fine;
- put a house on a crew-day that does not already work its town, so the crews' towns and
  the sheet label stay as they were;
- tip a date from one person to a crew or from one crew to two, or a one-person run into
  a crew run;
- add a crew-day, or drop anybody. A crew-day it empties (an outlier's own day) goes away.

When the crew-day in the stray's area is **already full**, it trades: one of that day's
houses that sits beside the other crew goes the other way, only when both land within
1.5 miles of a house on their new sheet and both are allowed on their new date. Neither
day's head-count changes.

⛔ **This is not SCH-75 coming back.** That row measured rebuilding whole days so the crew
never returns to an area, and every version cost crew-days. This only swaps single houses
between days that already exist. Measured on 12 simulated books: lone houses 17 → 11, and
the 11 left are real outliers or November houses whose area was worked in October. Same
408 crew-days, nobody lost, 18 fewer miles in total.

⚠ **Nothing inside the 48-hour lock can move**: those days are kept out of the rebuild pool
before the builder runs. It is guarded like the forecast, so a suite that lifts the builder
without it gets the old plan back unchanged.

*Where it is proved*: run-all.js **Suite 361** runs it against crew-days, one check per rule
above, plus the wiring into `planNewCrewDays`.
*Rulings*: [[SCH-96]] in `claude/questions-map.md`.

**…or the day it lies on the way to** (2026-09-26, [[SCH-97]]). Dax: *"try to do houses
like that on the way there, meaning it should be in between Lehi and the desired area but
dont add a massive detour, find a way to do it that saves the most miles."* A stray may
also join a crew-day whose houses it sits on the road to from the yard (209 S 850 W): the
extra driving to call on it on the way out — yard → it → that house, against yard → that
house — must be **2 miles or less** (`ON_THE_WAY_MAX_DETOUR_MILES`), and it must be at
least 1.5 miles cheaper than where it is now. ⚠ **This one may cross a town line** — a
house in American Fork on the way from Lehi to Orem is the whole case — so the day's town
list gains its town. Every other rule in the list above still applies. ⚠ Only
Recalculate everything knows where the yard is (`routeHomePoint` lives inside the Schedule
widget); the fifteen-minute crew-routes sweep is not handed it, so its strays join a day in
their own area only, as before.

### The crews on a day are even

Added 2026-09-26 ([[SCH-97]]). Dax: *"we never want one of the crews to have more than
three more houses than the other crew, that doesnt mean subtract houses from a crew though,
that means pick an area for both crews where you can make that possible, we want them to
have the same amount if possible though."*

**In the builder, the short crew is given more.** `evenCrewDates` runs after the stray
gatherer and before the crews are numbered. On any date with two crews, it tops the short
crew up with houses from **other days** that sit within **2 miles** of a house already on
its run (`CREW_EVEN_NEAR_MILES`) until it matches the long crew. The long crew is never
touched. A house only moves by the same rules as a stray: never before its first allowed
day or after its last, never more than a week later, never later at all if the plan is
hurrying them. The day it leaves may not be tipped over a staffing line (unless it empties,
which saves a crew-day). It also may not be made more uneven than one apart — or three,
when the day being fixed is itself more than three apart. A one-man outlier run and a date
the office set to one crew are left alone. What it could not even is returned as `uneven`.

**On the screen and the sheets, the day's own houses are levelled.** `dayCrewHouses`
works each day's split out from its towns, and that alone can turn a builder's 20/20 into
26/14. After the old cap hand-back, it now moves houses from the bigger crew to the smaller
one, picking the house cheapest for the smaller crew. Cost is the cheaper of a round trip
to its nearest house and the detour of calling on it on the way out from the yard. **Past
three apart** a move may cost up to `NEARBY_TOWN_MILES` (8); **within three**, only up to
2 miles. With no pins to measure it moves nothing: a house moved blind can land on a crew
forty miles away.

⚠ **Measured on 8 simulated seasons (~570 houses each, 15 Utah County towns):** two-crew
days more than three apart went **28 → 11 of 138** in the builder and to about **3** once
the sheet split has levelled what it can. Every one of the 3 left is a pair of crews more
than 8 miles apart on a day whose spare houses are held off by their own dates (the October
/ November line). Level days 93 → 97 in the builder. Crew-days **293 → 293**, miles
**6,823 → 6,818**, nobody lost. The script was session scratch and is not in the repo.

*Where it is proved*: run-all.js **Suite 365** runs `evenCrewDates`, the `dayCrewHouses`
leveller, the on-the-way stray and the mid-day lift, plus their wiring.
*Rulings*: [[SCH-97]] in `claude/questions-map.md`.

### Why a route went far out at stop 11 and came back beside stop 2

Added 2026-09-10. Dax, reading a crew route off the map: *"1 2 3 4 5 6 7 can make
sense but the you get to 11 and youre way far out and then 12 is back where 2 was, so
it shouldve just been knocked out when you were there."*

Two faults, found in one sentence.

**The orderer could not move a stop.** 2-opt only ever *reverses* a run, so it can
straighten a crossing but can never lift one house out of the day and put it back
somewhere better — which is the move he is describing. `orOptImprove` makes it: one to
three consecutive stops, tried at every other position, both ways round, alternating
with 2-opt until neither finds anything more.

⚠ **The first measurement of this said it was worthless.** 19 miles a season, on a
simulated book that dropped every house into a tidy pocket 0.8 miles across — where
almost any order is a good order. Scattering the customers across their towns, which is
the book the office actually has, made the same change worth **113 miles a season off
10,167, about 1.1%, with no day made longer**. A fixture that is too easy does not
report a small benefit; it reports a false one.

**And "far" was being measured from the wrong place.** `outlyingStops` asks how far
each house is from the *day’s centre*, and the branch below it then holds the far ones
back to the end, on Addie’s rule — *"we dont want a long drive in the middle of the day
we would rather that be at the end of the day on their way back home."* On a day whose
weight is out north, two houses south-west of the yard are "far from the centre". So
the crew drove past them at eight in the morning, worked the north all day, and came
five miles back for them. ⛔ **The half nobody was asking was whether last was on the
way home.**

Both shapes are built now and the shorter one is driven:

| the day | what happens |
|---|---|
| going last is shorter by more than `ON_THE_WAY_MARGIN_MILES` | it goes last, on the way home |
| going first is shorter | it goes first, on the way out |
| the two are within the margin | ⛔ **it goes FIRST, on the way there** (since 2026-09-26, [[SCH-97]]) |

⛔ **The tie changed sides on 2026-09-26.** Dax: *"try to do houses like that on the way
there."* The constant was `FAR_FIRST_MARGIN_MILES` and protected Addie's "on their way back
home"; it is `ON_THE_WAY_MARGIN_MILES` now and protects the start. The paragraph below is
kept because the margin's argument is the same either way round.

⭐ **And nothing way out of the way is left in the middle of an ordinary day.** On a day
with no far group, `liftMidDayDetours` looks at every stop except the first two and last
two. Any stop costing more than `MID_DAY_DETOUR_MAX_MILES` (2.5, the same "long drive" as
`OUTLIER_MIN_MILES`) is moved to whichever end of the day is cheaper, the start on a tie.
A house the crew missed last time keeps stop 1. Measured on the same 8 simulated seasons:
it changed **5 of 223** ordinary routes and added **9.6 miles in total**.

⚠ **The margin is 0.5 miles and it is not decoration.** A round trip driven backwards
is nearly the same round trip, so a bare `<` would flip a standing instruction on
rounding and the far house would land first for no reason anybody could see. Measured
over 8 simulated seasons, 0.5 keeps 13.8 of the 15.8 available miles while overturning
her on **9 days of 337 instead of 25**.

⛔ **Not splitting at all was tried and refused.** A third shape — one plain tour, no
outlier held back — is worth another 85 miles a season, and it **tripled** the number
of days with a long leg buried mid-day, 8 to 24. That is the thing her rule exists to
prevent, so it is not ours to take on mileage alone; it is written down as a question
for her.

⚠ **And mileage is not the argument for the second fix.** Once or-opt is in, choosing
the shape is worth about 1.7 miles a season. It is in because driving past a house in
the morning and coming back for it in the afternoon is *visibly* wrong, and the office
is looking at it.

*Where it is proved*: run-all.js **Suite 322**. 10 sabotages red-checked — and the
first pass caught only 7: crippling or-opt to move a single stop, to refuse to turn a
moved run round, or to run once instead of alternating all left the suite green, so
three more days were searched for and added.
*Rulings*: [[SCH-71]] in `claude/questions-map.md`.

### Who goes to the house that is miles from anywhere

Added 2026-09-10. Dax: *"if someone is way out of the way as an outlier they should fall
into a one man day so a full crew isnt being paid to go that far out."*

An outlier — a house with fewer than eight others within ten miles — now gets an **area
of its own**, which makes it a crew-day of one house. ⛔ **This reverses the call made
the day before**, which left outliers in their town precisely *because* an area of one
becomes a one-man day (measured: one-man days 1 → 3). That argument was sound about the
wrong cost. Minimising one-man days was never a reason to send **four people** forty
miles to hang one house — and his own earlier ruling says so: *"high milage is better for
a one man than a one crew or two crew."* A crew-day is four wages; every mileage figure
in this document prices fuel and none of them price people.

⭐ **The first half alone would have made it worse**, and this is the part worth knowing.
A crew-day of one house still *shares its date* with a full run — so the date holds 21
houses, `isOneManDay` (a property of the **date**) is false, and the office rosters two
full crews. One of them drives sixty miles for one house, which is exactly what he asked
to stop. So being one person became a property of a **crew's run**: `crewIsOneMan`.

It shows up in the two places the rostering is actually read — the route heading on the
day panel badges the run **1 MAN**, and the One Man Installs tab now lists thin runs
beside the whole days, under *"On a day somebody else is also working"*.

⚠ **It completes the day rule rather than replacing it.** A date that is wholly one
person is still one-man for everything it always was, and is deliberately not listed
twice. ⚠ **And it predates the grid** — a thin crew-day beside a full one is what the
town container did with Levan too.

*Where it is proved*: run-all.js **Suites 318 and 321**. 7 sabotages red-checked; two
were misses on the first pass — a fixture with only ONE outlier cannot tell "its own
area" from "one shared outlier area", and nothing asserted that the tab actually renders
the runs it asks for.
*Rulings*: [[SCH-69]] in `claude/questions-map.md`.

### Nobody is on a day with nobody holding their sheet

Added 2026-09-10. Dax, reading ten stops under *"Not on either crew's route"* after a
rebuild: *"it is off limits to have anyone scheduled in a day not on either crews
routes, save that as a rule and dont design the system so its even possible."*

**What put them there.** The crew split counts TOWN NAMES and gives each crew at most
two of them, so two crews can cover four towns and no more. That was a sound cap while a
crew-day *was* a town — and the grid made a crew-day a block of adjacent houses, which
on the Wasatch Front routinely spans eight or ten town lines within a few streets. His
1 October held thirty-three houses across ten towns: four towns got sheets and the other
ten stops fell out of the bottom.

⭐ **`dayCrewHouses` is total now.** Whatever the towns managed, every house on a day
belongs to exactly one crew when it returns — a house no town covers goes to the crew
already driving nearest to it. There is no path out of that function that drops
anybody, which is the difference between *rescuing* a stranded house and making
stranding unrepresentable.

⚠ **And exactly one crew, which is the same fault pointing the other way** — a house on
two sheets is two trucks in one driveway. That could not arise through `dayCrewTowns`,
which marks a town taken as it hands it out; closing it here means the guarantee belongs
to the function whatever it is handed. It was found by a property check over 400
unplanned days, not by anybody thinking of it.

⛔ **The town question survived under its own name.** `housesOutsideCrewTowns` answers
*"is this house outside the towns its day's crews work"*, which is a different question
and still has a real answer: it is how `rehomeMovedHouses` knows a customer who moved
from Lehi to Provo is sitting on a Lehi day. Collapsing the two into one always-empty
list would have stopped it moving anybody again, silently, with every screen looking
right. `unassignedHousesFor` is kept as the tripwire that should now always be empty.

*Where it is proved*: run-all.js **Suite 320** asserts the PROPERTY over 400 days nobody
designed — random towns, sizes, crew counts, pinned and unpinned crews, coordinates and
none — because fixing examples is exactly what let this fault come back. 7 sabotages
red-checked; two were misses on the first pass, one of them the wiring that keeps
re-homing alive.
*Rulings*: [[SCH-67]] in `claude/questions-map.md`.

### What a crew-day is made of: a patch of map, not a town

Added 2026-09-09, closing Q-023, which had been open since 27 August. Addie, asked
whether it matters that a crew's houses are all in one town: *"what matters is that all
the houses are next to each other. So if there not all in Lehi that is okay just as long
as the houses are next to each other."* Dax: *"the way its set up is like a grid across
everywhere we do so each box on average has 20 houses and so then the crews can go
across."*

A town boundary is a line on a county plat, not a fact about driving. Lehi is 23 miles
wide, so "one town" never meant "near each other" — while eleven houses in Lehi and nine
in American Fork within a few streets were **refused**, because American Fork had to be
on a list somebody typed.

`js/grid.js` — 718 lines that sat on main, tested and imported by nothing, since 27
August — is now wired. `seasonAreasFor` runs it once per rebuild and stamps a **block**
on every house that has a map pin; `planNewCrewDays` buckets on that instead of on the
town name.

⚠ **The container is all that moved.** The builder still sorts each bucket by priority,
still fills a day from one bucket and tops up from at most one neighbouring bucket,
still keeps two crews out of one bucket. Every rule from 24–26 August stands; they were
written in town words because a town was the only container there was.

⭐ **The sheet says the towns it covers** — Dax chose that over a block number and over
the nearest cross-streets. A day spanning two towns prints both; the many blocks inside
one town read exactly as before. The town is also still what the **forecast** is asked
about: Open-Meteo has never heard of block 41, and handing it one turns the cold rule
silently off.

**Measured on an 810-house book before it shipped:**

| | town container | grid container |
|---|---|---|
| working days | 21 | 22 |
| crew-days | 42 | 44 |
| one-man days | 1 | 3 |
| median crew-day width | 2.79 mi | 2.63 mi |
| **worst crew-day width** | **28.7 mi** | **10.0 mi** |

Blocks come out a median of 20 houses (mean 17.2, none over 20, smallest 10), and **23
of 47 span more than one town** — every one of those was impossible before. The cost is
one more working day and two more one-man days, both top-up remnants; the tail packer
runs after the builder in a real rebuild and is not in those figures.

⚠ **And that table left the commute out entirely**, which Dax spotted: *"more days
generally is more gas because you need to include drive time from the house."* Counted
properly ([[SCH-66]]):

| | out and back | between stops | total | fuel |
|---|---|---|---|---|
| town container | 735 mi | 300 mi | **1035 mi** | $242 |
| grid container | 883 mi | 196 mi | **1079 mi** | $252 |

So the grid costs **44 miles a season, about $10** — and buys about **two hours of
driving back**, because those miles move off residential streets and onto the freeway.
The break-even is a between-stops average of 31.6 mph; a crew stopping at every driveway
is well under it. ⛔ **And doing FEWER houses in a day does not save miles either** ([[SCH-68]]). Asked
whether the builder should leave a day short when that comes out cheaper overall, it was
measured: never topping a short day up costs **1108 miles and 24 working days** against
**1067 and 22.3** as it ships. Every crew-day costs a drive out and back whatever it
holds, so fewer, fuller days is the cheaper shape. The borrow radius was swept from 0 to
20 miles across eight books: everything between 2 and 12 lands within **0.5%**, and one
book alone made 5 miles look like a 1.4% winner. Nothing changed.

⛔ **A "send them to the nearest area" tiebreak was tried and measured
at two miles** — every area is worked once a season, so the total drive-out-and-back is
fixed by how many crew-days there are, not by their order. `betterTown` carries that
note so it is not re-attempted.


⭐ **And this is what acts on the two-mile rule.** Dax, 2026-09-09: *"everyone in a route
should never be more than a like two miles between houses."* Which two houses that meant
was a real decision, so it has a row of its own ([[SCH-65]]) — **between consecutive
stops, not across the whole route**. Measured on the 956 pinned houses of the live
season, the two readings are nothing alike:

| reading | median | over two miles |
|---|---|---|
| drive from one stop to the next | 0.27 mi | 30 of 901 hops |
| width of a whole route | 2.92 mi | 43 of 52 routes |

The width reading was rejected on the numbers, not for convenience: holding a whole route
inside two miles forces days well under twenty houses, which fights *"prioritize doing the
most houses in a day as possible"* head-on. Lehi alone is **23.4 miles wide**, which is
also the plainest argument that "one town" never meant "near each other".

⚠ **Nothing enforces it as a hard limit**, and that is worth saying rather than implying.
What acts on it is the grid: a block is cut wherever consecutive houses are further apart
than `MAX_CURVE_JUMP_MILES` (3, stretching where the book thins out), and a house genuinely
on its own is lifted out as an outlier rather than packed into somebody's morning.

⛔ **An outlier keeps its town** rather than being dropped or given a block of its own.
grid.js argues for dropping it, and so did Addie in August — *"if they are a real
outlier they arent in the grid at all... its for my dad to do"* — but that predates One
Man Installs, which is this app's own answer and the one she has used since. A block of
one IS a one-man day: measured, it took them from 1 to 3.

⚠ **Two towns sharing a block are neighbours, whatever the typed list says.** Without
that the second town is legal for no crew and its houses are stranded on a day nobody
drives to — the fault SCH-50 was written to close, arriving through a new door. Sharing
a *day* is not enough; sharing a *block* is a statement about distance.

⚠ **And a house with no map pin keeps its town**, so it behaves exactly as it did. That
fallback is also what keeps every fixture written before this honest.

*Takes effect on* **Recalculate everything**.
*Where it is proved*: run-all.js **Suite 318** loads the real `js/grid.js` and runs the
real builder. 10 sabotages red-checked — four were misses on the first pass, including
the most important one of all: the fixture used two towns a few streets apart, which the
town container reaches anyway through its top-up, so it could not tell the two
containers apart. Three towns in one neighbourhood can, because a crew is its own town
plus at most one other.
*Rulings*: [[SCH-63]] in `claude/questions-map.md`.

### The order a crew drives a day, and where the leftover lands

Added 2026-09-09. Dax: *"we want it so they start in the back corner and they work there
way in on this grid so that if the last house doesnt get done its not way out of the way
then you can just adjust the next days box (or the next time you are in that area) so then
it can just start on the house that didnt get done then it moves into its box."*

A day is planned more often than it is finished, so the question this answers is not how
long the route is — it is **which end the unfinished tail falls off**. Each crew-day is now
ordered to FINISH pointing at the area the crews work next (`seasonAimPoints` walks the
season backwards and hands every day the centre of everything after it). The house nobody
reached is then the one nearest tomorrow, which is what makes *"just start on the house
that didnt get done"* a sensible thing to do rather than a detour.

⭐ **The back corner is the effect, not the instruction.** To finish near tomorrow the
route has to begin at the far side, so the day sweeps inward on its own — 28 of 29 days in
the measurement below. Forcing the first stop instead was built and thrown away:

| ordering | season miles | leftover → next area |
|---|---|---|
| yard to yard, as it shipped | 1263 | 2.58 mi |
| back corner forced, ending at the yard | 1332 | 2.80 mi |
| back corner forced, ending at the next area | 1324 | 1.29 mi |
| **yard, ending at the next area** | **1285** | **1.29 mi** |

Forcing the start costs three times as much, and ending at the yard left the leftover
FURTHER from tomorrow than changing nothing at all. **The price of what shipped is 21 miles
a season**, about two thirds of a mile a day, and that figure already includes the drive
home from wherever the day ends.

⭐ **A house the crew never reached is the first stop of the day that picks it up.** That is
the route half of being missed; the rank at 15 ([[SCH-61]]) is the order half, and it only
decides that they are on the day at all.

⚠ **The far-house rule is untouched and still wins where it applies.** Addie, 2026-08-21: a
house *"a little furthur out than everyone else"* falls at the END of the route, *"on their
way back home"*, because a long leg in the middle of the day costs an hour with twelve
houses still to do. That fires only when a day holds a real outlier; this owns the ordinary
day, which has none. A red-check sabotage that stubs the outlier test out is caught.

⚠ **And aiming is optional everywhere.** A caller that names no aim — the last day of the
season, a fixer route, a lifted sandbox — gets exactly the yard-to-yard round trip it
always had.

*Takes effect on* **Recalculate everything**, like the rest of the season.
*Where it is proved*: run-all.js **Suite 317** runs the orderer and reads the stops back —
every claim here is about the order of a list, which no source check can see. 9 sabotages
red-checked, and three of them were misses on the first pass: two because the wiring was
never asserted apart from the mechanism, and one because the fixture put the outlier on the
same side as the aim, so it passed whether the rule fired or not.
*Rulings*: [[SCH-62]] in `claude/questions-map.md`.

### Nobody is scheduled for a day no crew is driving to

Added 2026-09-09. Dax: *"we never want to see people not on either crews route but
scheduled for a day, thats just the same as a one man at the end of the day we calculate
for milage so put them on a day that they can be in the route."*

The day panel has a bucket headed **"Not on either crew's route"**, and it was there by
design: a town neither crew may legally work was left unassigned and shown, rather than
quietly loaded onto a crew that cannot drive it. Visible was right. Leaving them there was
not — a stop nobody is holding a sheet for is a special trip, which is the one thing the
whole season is arranged to avoid.

**Most of them never had to be stranded.** `dayCrewTowns` shared towns out biggest-first
to whichever crew was carrying least, which hands the second town to the **empty** crew —
so on 1 October, Lehi (14) and American Fork (4), which are neighbours and would happily
have ridden together on one sheet, went one each and spent both crews' dominant-city
slots. Orem and Vineyard were then legal for nobody, and two customers sat in the bucket.
`bestCrewTowns` looks for a better arrangement — but **only when the greedy has actually
dropped somebody**, so every day that was already whole comes out exactly as before. It
maximises **houses on a sheet**, never towns covered, and it may not buy a placement by
breaking the two-town cap or the neighbour rule.

⚠ **The stranding was self-reinforcing, which is why it stuck.** `dayCrewCount` measures
`dayAssignedHouses` — the houses a crew actually holds — so the two stranded houses were
not counted, the day read as 18 over two neighbouring towns, and a day that size is a
**one-crew day**, which collapses both crews' towns onto one sheet. Being stranded is what
removed the second crew that could have taken them.

⚠ **The honest empty bucket survives** for a day that genuinely cannot be covered. That is
what tells the office — and `rebuildSeasonDays` — to move those houses to a day that can
hold them, rather than the split pretending they fit.

**And a one-man day carries everybody on it.** Some thin days hold four scattered towns
that cannot pair into two legal crew-towns however they are arranged — 9 October is five
houses across Provo, Cedar Hills, Cottonwood Hts and Salem. Those are one person's work,
and the town rule is about where you may send a **crew**, so on a one-man day the cap
stops applying and every house on the day goes on the single sheet (Dax, 2026-09-09).

⚠ **This supersedes one clause of the 2026-08-20 ruling** — *"a light day spread over
three towns still needs two crews however few houses are on it"* — and only that clause.
It is still exactly right about a crew, so a one-**crew** day (nine to nineteen houses) is
untouched and a town it may not drive still shows in the bucket above.

⚠ **It also closed a disagreement between two screens that was already live.** `isOneManDay`
counts the whole day, so One Man Installs listed these as one person's work, while
`dayCrewCount` counted **towns** and badged the same day two crews — 11 December, two
houses in Highland and West Jordan, was asking for two crews. Both answers were on screen
at once and neither was reading the other. Ruling **SCH-53**.

**Measured across the ten install days in the live plan: 7 houses on no sheet before, 0
after**, and 11 December drops from two crews to one.

Rulings **SCH-50**, **SCH-51** and **SCH-53**. *Proved by run-all.js **Suite 314**, which runs the real
crew split against the 1 October day rather than reading it — every claim here is about
which crew a house ends up on. Red-checked with eight sabotages, seven caught; the eighth
flattens a tiebreak that only ever chooses between arrangements placing the same houses,
and is reported rather than papered over.*

### The forecast, beside the map

Added 2026-09-09. Dax: *"also everday it should show the forecasted temperature for the
area by the map."* The builder has read the forecast since 2026-09-03 and nothing ever
showed it, so a day pushed for being freezing looked exactly like a day pushed for any
other reason. `dayForecastChips` puts one chip per town in the caption above the day's
maps, marking a town at or below the cutoff — which is **read** from `COLD_DAY_MAX_F`, not
typed again.

⚠ **No forecast means no chip** — never a dash, a zero or an "unknown". Open-Meteo answers
about sixteen days and the season runs into December, so most dates have no number, and a
placeholder on every one of them is a strip of noise that teaches the office to stop
reading it on the days it does say something. `ensureForecastForPanel` fetches once, from a
flag rather than on each draw, because this panel redraws on every tick of every box on the
page. Ruling **SCH-52**.

### A day the office has short-handed on purpose

Addie, 2026-09-03: *"there are some days we will need to have 1 crew or 1 man if a
crew doesnt show or if a crew takes time off ect, make an option in the day where you
can force there to be one crew in a day but by default it doesnt care and it keeps the
math the same with get as many houses in a day as possible."*

Schedule → pick a day → **Crews on this date**: *Normal — as many houses as fit* /
*One crew only — up to 20 houses* / *One man only — up to 8 houses*. This is an
**exception list, not a new rule**: every date is Normal until somebody changes it, and
a season with nothing marked is laid out by exactly the maths described above — two
crews, twenty each, the day filled up.

**It is keyed by DATE, and saved with the plan** (`dayLimits` on the `routeSchedule`
document, `'2026-11-10' -> 'crew' | 'man'`). That is what makes **Recalculate
everything** honour it. Anything stored on a *day* would not: the rebuild replaces every
day object it makes, which is why `soloCrew` — the office's choice of *which* crew works
a one-crew day — does not survive one. It also matches what the office is actually
saying: the crew is away on the 10th, whichever houses end up on the 10th.

**How it reaches the builder.** `rebuildSeasonDays` passes `dayShapeOn` in as
`planNewCrewDays`'s `dayShape`. That function answers `null` for every unmarked date —
and `null` means "the ordinary maths", so every untouched code path is the one that was
there before — and `{crews: 1, cap}` for the handful that are marked. The builder is
never told what "one man" *means*: the cap comes in as a number, so `ONE_MAN_MAX_HOUSES`
stays the single definition the One Man Installs tab already reads. Houses that no
longer fit roll on to the days after it, exactly as an overflowing day always did; the
season simply runs a little longer.

**The tail sweep had to learn about it twice over.** `packTailCrewDays` relocates whole
crew-days onto earlier dates "that have a crew spare" and tops crew-days up to the cap,
and both questions have a different answer on a marked date. It is handed the same
`dayShape`, and it also **refuses to dissolve a marked date's own crew-day**: a day of
eight on a one-man date is not dribble the builder left behind, it is the size somebody
asked for, and sweeping it away leaves that man with nothing to do and the office looking
at a blank day where they had just put the mark. Every *other* short crew-day is still
swept up as before.

**What reads the mark, rather than guessing.** `dayCrewCount` returns 1 for a marked
date whatever the houses say; `isOneManDay` lists a one-man date whatever it is holding;
`maxTownsPerDay(day)` now takes the day, so a date short-handed to one crew is held to
one crew's two towns rather than being allowed four. The day list badges it
`1 CREW · SET` / `1 MAN · SET`, so a day somebody shaped by hand reads differently from
a day that is merely small — the first will not grow back on the next rebuild, the second
will.

⚠ **It shapes the next rebuild; it does not move houses on the spot**, and it can never
touch a day inside the 48-hour lock. The control says both out loud, because a mark that
appeared to do nothing would read as a broken button. For a crew that has already failed
to turn up this morning the tool is *not done — reschedule*, which is about houses rather
than about the calendar.

*Proved in* run-all.js **Suite 294**, whose first check is the one that matters: an
unmarked season is byte-for-byte the season the builder made before.

### Why the schedule looks empty in September, and the write storm behind it

Addie, 2026-09-03: a whole season showing **one day and three houses**, and then
`@firebase/firestore: FirebaseError: [code=resource-exhausted]: Write stream exhausted
maximum allowed queued writes` the moment she pressed **Recalculate everything**.

One cause, both symptoms. **Counted on the live book rather than reasoned about:**

| | |
|---|---|
| customers | 956 |
| blank `rsvpStatus` | 950 |
| said yes | 5 |
| **yes AND `rsvpRespondedAt` stamped** | **3** |
| out of the season | 952 |
| still carrying a booking stamp from last season | 955 |

`isOutForSeason` ends in the `SEASON_ELIGIBILITY = 'confirmed-only'` branch: somebody
is in the season only if they said **yes and the reply is stamped**, or they are a new
hang nobody was ever asked (`audienceNeverAsked`). Three people qualify, so the builder
places three. **The schedule was right.** This is her own ruling working — *"play with it
until the only customers in the schedule are the confirmed ones"* — and it is the normal
state every September, before the RSVPs come back. Worth writing down precisely because
the screen looks catastrophic when it is behaving.

**The same 952 caused the write storm.** `clearStaleInstallBookings` takes the booking
stamp off everybody who is out, and 951 of them still carried one. It wrote them one at a
time. The SDK queues 500 and refuses, so the run died partway — and the next press tried
the same nine hundred again.

Three faults, all three fixed:

- **The customer records are batched.** `writeBatch` in chunks of 400 — 951 records
  become 3 commits. This file had no batched write anywhere before; `writeBatch` was not
  even on the import list.
- **The routes are swept once for everybody.** `removeCustomersFromUpcomingRoutes`
  (plural) walks the upcoming routes a single time and writes each affected route once,
  whatever it is carrying. The old per-customer call walked every route 952 times and
  rewrote a shared route once per stop removed. The singular version stays — the office
  edit path and `portalSave` each remove exactly one person.
- **One run at a time.** The button fires this without awaiting on purpose, so nothing
  stopped an impatient second press doubling the writes. `clearStaleBookingsInFlight`
  makes the second press join the run already going.

⚠ **The cache is only updated after a chunk commits.** Assigning first makes a failed
chunk look cleared: the row stops contradicting itself on screen while the record in
Firestore still says booked — the exact contradiction this sweep exists to remove.

⚠ **Two wrong theories were measured and discarded before this one.** That the arrears
hold was emptying the season (only 19 customers owe from last season), and that the
season-start date bug was to blame (real, but unrelated — see the section above). Both
were plausible; neither survived counting.

*Proved in* run-all.js **Suite 296**. **Suite 286** still owns the other half — *which*
records get cleared, and the three kinds that must not be touched.

### The 1 AM write refusal, and the plan that saves itself (2026-10-14)

At 07:04 UTC on 14 October (1 AM in Utah) Firestore refused the project's writes: `[code=resource-exhausted]: This database has exceeded their maximum bandwidth for writes`, then `Using maximum backoff delay`. The Routes tab was open on a Windows computer and nobody was working, so something was writing by itself.

**The cause is not proven.** The likeliest writer is the Schedule plan — one large document (`routeSchedule/plan`) that saves on most redraws — handed back and forth between two open computers, each taking the other's copy and saving its own; every plan save is also followed by the customer-date mirror (`syncInstallStampsFromSchedule`). One report cannot say which. So it is **instrumented, not fixed**: `planSaveRunaway` counts the plan's own successful saves and, past `PLAN_RUNAWAY_SAVES` (30) in a minute, files ONE Admin Error naming how many and how big. ⚠ It never holds a save back — two computers on two different schedules is worse than a burst of writes. ⚠ And the refusal has no `FIXED_ERRORS` entry, on purpose: §9.9 item 7 keeps instrumented faults out, and `fixed-errors.test.js` asserts nothing clears it.

If it happens again: read the Admin Errors row from `planSaveRunaway` first. If there is none, the plan was not the writer and the next suspect is the customer-date mirror.

### The 20 October read of the Errors folder, and every address opening a map (2026-10-20)

Addie pasted the Admin Errors folder and added: *"Also the maps will not open when I click on address."*

**Every address opens a map now.** Three doors, each able to fail in silence: the address on a Routes customer row and on a quote card draws a preview map in the box beside the list, but `showMapPreview` simply returned when Google's map library was not on the page (an ad blocker, a slow network, a refused key), and on a narrow screen that box sits under ~960 rows, so a map drawn there was a map nobody saw; and the address on an All Customers row was plain grey text that did nothing at all. Now: the All Customers address is a link that opens Google Maps in a new tab; the Routes row and the quote card keep their inline preview, scroll the box into view, and carry a small **Google Maps ↗** link beside the address; and when the library is missing the click opens Google Maps in a new tab and the box says why. A house with no pin says so and still offers the link. The Schedule's stop addresses already opened Google Maps and are unchanged. Measured first: the Firebase key draws maps and geocodes from all three admin addresses (highlightingutah.com, www., and the Netlify address), and the old map key is refused on all three — so the library itself is not the fault on the live site, which is why the fallback and the side link are the fix rather than another key swap. run-all.js Suite 388 runs the fallback against a fake page. **And the preview box no longer goes blank on the second address (2026-12-09).** Clicking an address puts a "Locating…" line in the box, which throws away the map Google drew there, and the next address then moved that thrown-away map, so Addie saw an empty box on the Quotes page. Now a placeholder in the box means the map is made again; Suite 388 checks both halves (a wiped map is rebuilt, a map still on the page is only moved).

**The write-bandwidth refusal is instrumented, not fixed.** Firestore refused the project's writes twice with *"This database has exceeded their maximum bandwidth for writes"* (resource-exhausted) — 1:04 AM on 14 October and 6:36 AM on 19 October, the Routes tab open both times — and the SDK fell back to its maximum backoff. The 14 October read added `planSaveRunaway`, which files a row when the plan saves itself 30 or more times in a minute; it filed nothing on 19 October, so the plan is not saving at that rate. What is still unknown is which writes were in flight, because the SDK's line names none. So the three bulk writers on that tab — the plan save, the Schedule → customer day mirror (up to ~950 records a pass), and the stale-booking clear on Recalculate — each note what they wrote (`huNoteWrite`), and an error report that mentions the refusal or the backoff now carries a five-minute census of them (*Writes from this tab in the last 5 min: the schedule plan saved 2×, ~1280 KB; customer day stamps mirrored 2×, 950 records; Recalculate pressed 1×*). ⚠ It is a census, not a cause: the quota is for the whole database, so another open computer's writes count too, and an empty census on a refusal is itself the finding — the writes came from somewhere else. No `FIXED_ERRORS` entry, because nothing is fixed. run-all.js Suite 389.

**The rest of that folder, read against the code:** the 10/13 *RefererNotAllowedMapError* row was fixed the same day it was filed (the key swap), and because a report on the fix's own day is never cleared automatically it has to be deleted by hand; the 10/12 *Answering Yes to the RSVP email / internal* row is from the billing outage and is left on purpose as the list of who to check; the 10/15 card-payment row is PayPal declining a card inside its own form three times, nothing in our code; and the 9/24 *Account not found* row is an RSVP link whose token matches no customer any more — a record deleted or merged since the link went out — so that person has to be found by name and asked again.

### The 9 December read of the Errors folder (2026-12-09)

Addie pasted the Admin Errors folder and asked whether any of it needed attention. Three code changes came out of it.

**A bill that charges nothing offers no way to pay it.** On 9 November a customer pressed the card button twice on a balance of $0.00 and was told *"Something went wrong starting the payment"*; the server, correctly, had answered *Nothing due to charge*. An invoice can exist and bill nothing — a house not priced yet, or one whose bill is on somebody else's account — and the portal treated that as **Balance Due** with every pay button and the tip box showing. It is its own state now (`nothingDue` in index.html): the status reads **Nothing Due**, and the pay buttons and the tip box are hidden. The page does not claim a bill is coming or that one was paid, because it cannot tell which. Nobody was ever charged by this.

**The weather service being unreachable is no longer filed as an error.** About twenty rows between 12 November and 3 December were *could not load the forecast — Failed to fetch*: the browser not reaching the free weather service at that moment. `forecastFailIsNetwork` recognises that (Chrome, Safari and Firefox each word it differently) and it is a console warning now. The Schedule still says on screen that the plan was laid out without the weather. The service *answering* with a refusal, or with something unreadable, is still reported, because that does not mend itself.

**The write-bandwidth refusal is still not explained, and the instrument was the reason.** It happened twice more — 27 October and 16 November — and both rows read *"Writes from this tab: none from this tab"*. Two things were wrong with that evidence. The census only counted six writers somebody had named by hand, so a write through any other door was invisible; and a refusal is reported by whichever computer sees it first, after which the repeat check silenced every other computer for hours — so the one row filed came from a tab that was writing nothing, while the tab that was writing said nothing at all. Now every write the admin page makes is counted by collection (`huTallyWrite`, at the Firestore import, in memory only), the report lists them (*Every write, by collection: jobAddresses 412, routeSchedule 3*), and a tab that made twenty or more writes in the last five minutes files its own row even when another computer already reported the refusal. **Nothing is fixed and nothing is claimed fixed** — the first three refusals fit the plan bouncing between two computers, which was repaired on 3 November ([[SCH-153]]), but the 16 November one came after that. The next occurrence will name its writer.

**The rest of that folder, read against the code:** the three *older than the schedule* rows (23 November) are old tabs refusing to save and reloading themselves, as designed; the two *activity log write failed … Document already exists* rows are Firestore retrying a write that had already landed, and the log line exists; the 20 November *runtime.sendMessage* row is a browser extension on the customer's phone; the 7 December card-payment row is PayPal declining a card three times, which is the page telling the office to ring them; and the 30 October *Approving their quote / internal* row is a real lost answer that has to be checked by hand.

*Proved in* `error-fixes.test.js` suites 6–8 and `test/not-billed-yet.spec.js`.

### What else that read of the Errors folder fixed (2026-10-14)

- **A day always has a date.** `dayDate` answered `undefined` for a day pushed into the season before `computeDates` had seen it — the shape of both *Fix placement failed … 'getDay'* (9 October) and *recalculate failed … 'getFullYear'* (13 October). It works the date out from the pin, else from the base and shift, without writing it back. The season simulator found ~470 such reads in its seasons, all guarded today.
- **A reported Error says where it came from.** The admin page's `console.error` catcher now adds the first frame of ours (`rejectionWhere`, the same rule unhandled promises use), so the next crash names its function and line.
- **One year of past weather failing is a warning.** `loadSeasonNormals` steps over a failed year by design; it no longer files *no normals for 2016* as an Admin Error. Every year failing still does.
- **The RSVP rows from 8–12 October were left in the folder on purpose.** That was the billing outage: Google refused `portalRsvp` before it ran, so — unlike what those rows tell the office — those Yes answers were most likely **not** saved. The rows are the only list of who to check.

*Proved in* `error-fixes.test.js` (its own file, `npm run test:errorfixes`) and the October block of `fixed-errors.test.js`.

### Confirming an answer that is already on file

Addie, 2026-09-03: *"the badges on the page that says confirmed, maybe next year or
pending, that doesnt update it used to its because we got rid of the thing that was
confirmed and maybe next year badges in add customer and put all that under RSVP Status
but its not working"*.

**The badge was never the broken part.** `seasonBadgeKey` delegates to
`isOutForSeason`, which under `SEASON_ELIGIBILITY = 'confirmed-only'` wants a yes
**and a date on it**. What was broken is the only screen that can supply that date: the
RSVP Status dropdown stamped `rsvpRespondedAt` **only when the dropdown value moved**.

So the one state the office actually has to repair by hand was the one state it could
not repair. A record carrying `rsvpStatus` 'yes' with nothing dating it — the assumed
yes written when a quote is converted, or carried in by an import — already shows **Yes**
in the dropdown. Picking Yes changes nothing, so nothing is stamped, so the badge stays
**Pending** for ever. `seasonHold` even prints the instruction: *"a yes is on file but
nothing dated it — confirm it on their record"*. Following it did nothing.

Measured on the live book the day it was reported: **5 customers said yes, 3 were dated.**
Two people were stuck with no way out from any screen.

The save now stamps in two cases rather than one:

- the answer **changed** — unchanged behaviour, and still nulls the date when the answer
  is cleared back to Unanswered;
- the answer is **the same but nothing dated it** — the office confirming what is already
  there, which is exactly what the hold message asks them to do.

⚠ **It never re-stamps an answer that already has a date.** That date is what the Yes
sheet and the customer history both read; moving it every time somebody edits a phone
number would rewrite history.

⚠ **The fix is in the SAVE, not in the badge.** Softening `isOutForSeason` to accept an
undated yes would hand a Confirmed badge to people every scheduler in the app still
refuses — the precise disagreement the badge's own note says it exists to prevent.

*Proved in* run-all.js **Suite 297**, red-checked by deleting the new branch. **Suite 78**
still owns the value-changed path.

### Nothing is hung before the season starts

Addie, 2026-09-03, reading two lines of her own season bar:

    Season start   10/01/2026
    Plan runs Tue Sep 22 → Sep 22.

*"this is very wrong because the season start date is oct 1"*.

Both lines come off the same plan and they were computed differently. The box is
`BASE_START + globalDelta`. A day is laid out at `BASE_START + base + globalDelta +
cascade` — and nothing clamped it, so **any day carrying a negative `base` or
`cascade` rendered before the season had started**, with no way from the outside to
tell which half of the bar to believe.

`layoutSequence` now takes a **floor** and `computeDates` passes it
`seasonStartDate()` for install days. Three things about where that floor sits:

- **It is in the layout, not in the button that caused it.** A plan already saved in
  that state heals on the next draw; nobody has to go and repair the data.
- **It only ever pushes forward.** A day legitimately later than the start is left
  exactly where it was — a clamp working in both directions would flatten October onto
  the 1st.
- **A pinned day never sees it.** *Force exact date* is the office overriding the
  layout deliberately, the same reason it is allowed to place a day on a weekend, and
  the pin branch returns before the floor is consulted.

⚠ **Takedowns are not floored.** They run off `TAKE_BASE_START` — a different season
with a different first day — and lending them the install floor would haul every one of
them into October.

**Two ways a day acquires a negative offset, and the floor catches both.**
*◀ Pull this + rest earlier* (`cascade(id, -1)`) decrements until the date moves and
had no floor of its own, so each press walked the plan further into September; with the
floor in place the date stops moving, the existing revert puts the cascade back, and the
toast now names the wall it hit rather than saying "no gap before this day". Separately,
`rebuildSeasonDays` keeps the days it does not re-lay, and those go on carrying a
`base` measured against whatever `BASE_START` was before the rebuild moved it.

This is the rule `seasonFirstDate` already states for the **builder** — *"with no
floor, building the season in August books Christmas installs for August"* — finally
applied to a plan that already exists.

*Proved in* run-all.js **Suite 295**, red-checked by deleting the floor line: the two
checks that reproduce her exact season bar go red and nothing else does.

### The free quote form is closed until 1 October 2027

Addie, 2026-12-07: *"Can you cancel quoting on highlightingutah main website as well. And we'll
open it again on October 1"* ([[QT-66]]). The public quote page shows a **Quotes are closed for
this season** notice in place of the form, with a sign-in link for customers and a contact link;
every **Get a Free Quote** button reads **Quotes open Oct 1**; and the fee-waiver line a referral
link would draw is not shown. A submit that somehow gets through (a page left open since before,
or a form somebody un-hid) saves nothing.

- **It reopens by itself.** `quotesClosedNow` in index.html is a date — closed before
  2027-10-01 on the visitor's own calendar — not a switch anybody has to remember. To move the
  day, change the number in that function and run-all Suite 452 with it.
- **Only this form.** A member's re-quote from their own portal, and quotes the office raises,
  are untouched. A referral link still opens the page; it is not held until October (a remembered one lapses after 90 days).
- **And the office has a switch** ([[QT-67]], 2026-12-08). Quotes tab, top right: **Website quotes: OPEN / CLOSED**. It writes `quotesOpen` on `siteContent/main` (the public document the page already listens to), so an open visitor's page follows it live. Once it has been set it wins over the date both ways; while nobody has touched it the October 1 date above still decides. Closed by the switch, the page promises no date ("not taking new quote requests right now") and the buttons read **Quotes closed**. `quotesSwitchState` in admin.html is the same rule, and run-all Suite 458 runs the two side by side.
- Gates: run-all Suite 452 runs the date rule; `test/quotes-closed.spec.js` drives the real page
  on the closing day, 30 September 2027 and 1 October 2027. `test/referral-token.spec.js` runs
  with its clock set to 2 October 2027, since it submits the form.

### The free quote asks less, and a property list that outlives it

Addie, 2026-09-03, across three messages: *"a lot of info in the free quote shouldnt be
there including upload picture and side of house… side of house should be in detail form,
1 side should be default"*; *"there should keep the option to add another property but
make sure there is a way to delete the extra property in case they accidentally push on
it"*; *"in edit customer we need to have add a building set up there as well in case they
come around later and want another building."*

**Off the free quote form**

- **The photo uploader, entirely.** A downscaler, a signed Cloudinary upload, and a
  four-named-walls grid per building. The form promises a quote *"in about two minutes"*,
  and photographing four walls of a house — and of every outbuilding — was the most
  expensive thing on it, asked of somebody who had not yet been given a price. Removed
  rather than hidden: a hidden row is how a feature comes back by accident.
- **The side count** — moved, not dropped. It drives the footage and so the price, so it
  is now asked on the **Install Details** form, after they have approved.
- **One of the two contact boxes** (2026-09-12, [[QT-40]]). Addie: *"on contact form we
  should be able to put email as an option."* This was the only one of the three public
  forms that demanded a phone **and** an email, both `required` — so somebody with no
  email address could not ask for a quote at all: a lost lead, silently, with nothing
  anywhere recording it. Get In Touch and Send a Message have taken either through one
  `contact` box since they were written, so the form she *named* already did it. It is one
  box now, through the same `splitPhoneOrEmail`, and both fields are still written with one
  of them blank — every reader downstream already copes with that. ⚠ The **Preferred
  Contact Method** select hides and stops being `required` the moment an @ is typed: Call
  and Text are nonsense once the only detail we hold is an address, and a hidden `required`
  select blocks submission with a browser message pointing at an invisible field. ⚠ The
  cost, accepted: a quote can now arrive with no email, so the quote email waits until the
  office types one on the card. Better than the lead never arriving. Suite 330.
  ⭐ **REVERSED FOR THIS FORM ON 2026-09-18 ([[QT-45]]).** Dax: *"make it so phone number
  and email are both required in free quote."* The free quote form is back to **two boxes,
  both `required`** — `quotePhoneInput` (`name="phone"`, `type="tel"`) and `quoteEmailInput`
  (`name="email"`, `type="email"`) — and its Preferred Contact Method select is always
  shown and always required, because with both details on the form every option is a real
  answer. The listener that hid it on an @ is gone. Both fields are stored exactly as typed,
  the same shape as before, so no reader downstream changed. ⚠ **Get In Touch and Send a
  Message are untouched** and still take a phone OR an email through one box, as [[QT-40]]
  says. ⚠ The cost, accepted knowingly: somebody with no email address cannot ask for a
  quote on this form — they ring or use Get In Touch. Suite 330.
  ⭐ **THE SELECT ITSELF WENT, LATER THE SAME DAY ([[QT-47]]).** Dax: *"in free quote get
  rid of preferred contact method."* The free quote form asks no preference now. The write
  still carries `contactMethod: ''` so every reader keeps its shape, and admin's quote
  card prints "Prefers:" only when a value exists (older quotes still have one). The
  thank-you text no longer promises "your preferred contact method". ⚠ Get In Touch and
  Send a Message keep their selects. Suite 330.
  ⭐ **ADMIN'S "ADD A QUOTE BY HAND" IS LOOSER ON PURPOSE ([[QT-50]], 2026-09-21).** Dax:
  *"in add a quote in admin portal you should be able to add a customer with only a email,
  phone number or both, but in free quote form, both are always required."* The free quote
  form above is unchanged. The `qAddByHandBtn` prompts used to need a name and nothing else,
  so a card could be made that nobody could ring, text or send the price to; they now ask
  again while the phone AND the email are both blank. Either one alone is fine. Cancel on
  either prompt stops; a blank answer skips. Suite 330.

**Then the property list went too, one day later.** Dax, 2026-09-04: *"get rid of the add
a building on the property button on free quote but keep it in all customers."* So the
free quote no longer asks about outbuildings at all — not the photos of them, and now not
even their names.

- **The row goes with the button, not just the button.** Without a way to add one,
  *"Other buildings on the property (optional)"* is a heading over a single un-removable
  **Main house** box — a section that can no longer do the one thing it exists for.
- **The code went with the row.** `renderQuoteBuilding`, `addQuoteBuilding`,
  `removeQuoteBuilding` and the `quoteBuildings` array are all gone from index.html. A
  repeater whose only entry point was deleted sits in the file unreachable, and the next
  person to read it wires it back — the same rule that removed the uploader rather than
  hiding it.
- ⚠ **The field is still written.** A quote still saves `buildings` as a one-entry array
  holding the main house. admin's quote card, `buildQuoteEmailHtml` and
  Convert-to-Customer all **walk** that array, so a quote saved without the key would make
  three readers reach into `undefined` on a quote that is otherwise fine.
  `addCustBuildingsFromQuote` already drops the main house by name on the way across, so a
  converted customer simply carries nothing extra now instead of arriving malformed.
- **"But keep it in all customers"** is the half below — Edit Customer is untouched, and
  is now the only place anybody is asked about a shop or a guest house.

*The 2026-09-03 reasoning is kept because it was right for the day it was written:* the
repeater stayed then, with **Remove** on every extra row and none on the main house,
because a quote with no house is not a quote; removing took the row out of
`quoteBuildings` as well as out of the page, since the element alone would leave the
object in the array and submit a building the customer could no longer see, read as a
blank one. All of that is moot now that nothing can add a second row — but it is why the
array, not just the markup, had to be deleted rather than left behind.

**One side is pre-picked on the details form, and deliberately nowhere else.**
run-all.js asserts the *opposite* for Edit and Add Customer, and it is right to: those sit
over ~956 records nobody has ever asked, so a default there stamps a made-up answer on all
of them — *"a count nobody gave is not a count"*. One customer looking at the question for
their own house is a different case. A **fresh quote stores no count at all** — absent,
not 1 — because every reader turns absent into 1 through `portalSideCount`, so the
default holds without claiming anybody answered.

⚠ **The server had to be told.** `quoteSaveDetails` keeps a whitelist and the
emailed-link path — the common one — goes through it, so a field the browser sends and the
function drops is lost with nothing going wrong on screen. It is clamped there too, never
trusted from the browser: a side count of zero would price a house with no roofline.

### Other buildings on a customer, and the loss that uncovered

`buildings` has been collected by the public quote form for months and **the word did not
appear anywhere in admin.html**. So a customer who told us about their shop at quote time
had it recorded on the quote and then dropped the moment they became a customer — silently,
with nothing to look at.

Edit Customer now has **Other buildings on the property**: name, Add, Remove.
`addCustBuildingsFromQuote` carries across whatever the quote collected instead of
throwing it away, filtering out the main house — on a quote that is one of the buildings,
because the quote has no record of its own; on a customer the record IS the main house.

⚠ **The Add button is wired inside `openEditCustomerModal`, which runs on every open**,
so `dataset.wired` on the element is the whole mechanism. Unguarded, one press would
append a row for every customer looked at this session — the Inbox folder sidebar shipped
exactly that and it cost 2815 Firestore writes from one drop.

⚠ **The field is labelled in `CUSTOMER_FIELD_LABELS`, and that is what gives it a
reader.** CLAUDE.md §1 wants every field written, read *and* declared, and the change-log
gate refused it until it had words. It uses its own `buildings` kind rather than
`list`: these are objects, and `join()` would print `[object Object]` into somebody's
history — worse than no entry, because it still looks like one. An emptied list reads
*(none)* and a never-set one *(blank)*, which are different facts and the first is the one
worth reading.

⚠ **Nothing else reads them yet** — they do not print on a crew sheet. Said here rather
than left to be discovered.

*Proved in* run-all.js **Suite 302**; **S62** and **S80** were repointed rather than
weakened, and **S86**'s sandbox lifted the real reader.

### "No" is gone from the office dropdown, but not from the system

Addie, 2026-09-03: *"we can just get rid of the no under rsvp because it means the same
thing as back next year."*

**They did not mean the same thing, and the difference was destructive.** Picking **No**
in Edit Customer set `needsLightRecycle` — the warehouse queued to pull that customer's
bundle apart and hand their number back to the pool — while Back Next Year deliberately
never does (RS-05, and the "hole G" note: Back Next Year neither creates a recycle nor
destroys one). So one entry in a list of answers also started physical, irreversible work.

Removing it is therefore the right change rather than merely the requested one: **a
recycle should be a button that says so, and it already is.** *Recycle Their Old Set* in
Edit Customer writes the same flag under a label describing what it does. Nothing can no
longer be done.

**What actually changed**

- The `#editCustRsvp` dropdown offers **Pending / Unanswered / Yes / Back Next Year**.
- The branch that set `needsLightRecycle` when the answer became `no` is gone — with No
  unpickable it could never fire again, and dead code that still looks like the rule is
  worse than no code.
- The **undo** half stays: a record that already says `no` and is being brought back into
  the season still has its queued recycle cancelled.

⚠ **The VALUE `no` is not gone and must not be.** `portalRsvp` still writes it when a
customer taps No in an RSVP email, so `seasonBadgeKey`, `isOutForSeason`, the Members
filter, the exports and the Yes sheet all still have to understand it — and they do. The
Members-tab **filter** keeps its No option on purpose: those records exist and have to be
findable.

⭐ **A stored `no` is SHOWN, not translated** (changed 2026-09-04, RS-50). Until then the
form mapped it to Back Next Year and whoever opened and saved that record converted it —
*one state, one spelling*, which was free while the two meant the same thing. They no
longer do: they are two badges and two Email Tool audiences, so that normalisation had
become a silent move onto the wrong mail-out, triggered by nothing more than correcting a
phone number.

⚠ **The fault it was fixing is still real.** Setting a `<select>` to a value it has no
option for leaves it blank — which reads as *Pending (never asked)*, the one state this
dropdown exists to tell an answer apart from — and the next save writes that blank over
the customer's actual answer. So `openEditCustomerModal` adds a **disabled** `No — they
answered this themselves` option, and only for a record that already holds it.

⚠ **Shown is not offered, which is what keeps RS-49 intact.** The office still cannot
CHOOSE No — choosing it is what queued the warehouse to take a bundle apart. Moving the
customer OFF it still works, which is the half that has to. The option is removed again
when the form is repointed at a record that does not hold No, because the house-tab strip
reuses this same form without closing it.

⚠ **The Excel destination is unaffected**, which was the thing worth checking before
agreeing to this. `HLX_STATE_TABS` keys the **Recycle** sheet on `needsLightRecycle` and
never on the RSVP answer, and **Contact 2027** on `maybeNextYear || 'backnextyear'`. The
recycle button still sends somebody to the Recycle sheet; Back Next Year still goes to
Contact 2027.

*Proved in* run-all.js **Suite 301**.

### One route note a day, not one a sweep

Addie, 2026-08-30: *"system inbox always has a bunch of schedule messages and it's to many to
keep up with. How can we fix this"* — offered four options, she chose **one digest a day**.

⚠ **Nothing was broken, which is why nothing was red.** The sweep runs every fifteen minutes,
every notice it wrote was true, and the duplicate guard above already caught the identical
ones. A day on which the routes genuinely keep changing is up to ninety-six *different* true
notices — and true-and-unreadable is still unreadable. An inbox nobody can keep up with is
one where the note that matters is missed.

**How it works now.** `noticeRoutesReconciled` builds its lines exactly as before, then hands
them to **`routeDigestBank`** instead of posting. The bank is `settings/routeDigest`, a single
document holding `{day, lines, dropped, updatedAt}`; each sweep merges its lines in, skipping
any it already holds. On the first sweep of a **new** day, `routeDigestBank` calls
**`routeDigestFlush`** on the previous day's bank, which writes **one** System note covering
the whole of it, and then starts today's bank fresh.

⚠ **The cost, said plainly**: a date that moves this afternoon is in *tomorrow's* digest, not
this afternoon's inbox. What still happens on the spot is the **activity log** entry and the
**toast** — and both toasts were repointed to say *"open Routes"* rather than *"see System
notices"*, because sending somebody to a note that will not exist for hours reads as the
sweep having failed.

⚠ **It is a document, not a variable.** The dashboard is closed and reopened all day and runs
on more than one machine; a day's changes held in memory are a day's changes lost at the first
refresh.

⚠ **A refused note carries the day forward.** The bank is rewritten wholesale on every sweep,
so a flush that failed would otherwise *delete the very day it was reporting*. `routeDigestFlush`
returns whether it wrote; on false the lines are carried into today's bank, prefixed with the
day they came from, and the overflow count travels with them. A refused flush also still writes
a short note to the System folder — a toast is gone the moment the office looks away and the
routes have already been rewritten.

⚠ **A line saying part of the sweep did not take goes first.** `report.writeFailed` means a
route and a customer record now disagree about which day a house is on. Per sweep that was
free; over a whole day it is one line among a hundred, trimmed from the end. `routeDigestFlush`
lifts any line beginning `⚠` to the top — a *stable partition*, so everything else keeps the
order it happened in.

⚠ **And the closing line survives whatever else is trimmed.** *"Nobody has been told about any
date that moved"* is the reason the note exists at all, and it is appended **after** trimming
rather than being inside the trimmed body.

⚠ **AND A LINE THAT TURNED UP IN EVERY SWEEP IS A LOOP, NOT NEWS** (2026-08-31). Addie:
*"I don't even know why there are so many changes being made in schedule and it is
concerning."* The digest answered the volume and not the question — deduplicating into one
note makes a line that happened **once** look identical to one the sweep found **forty
times**, which is exactly the thing she is worried about. The bank counts how many sweeps
each line appeared in; three or more is labelled `[happened N times today]`, and the note
opens with what a repeat usually means: a customer whose town field holds a **street**
invents a town that does not exist and every house on it is evicted each pass, and a record
that disagrees with the route it sits on does the same. Both are named by Health Check and
fixable from a customer record in a minute.

### The digest still shares a folder with the notices that matter

Dax, 2026-09-01: *"these almost spam messages flood the system messages making it so we
cant see messages we actually need to do something with, make it so we dont see these
spam ones but we still see important messages that we need to see."*

⚠ **This is not the 2026-08-30 complaint again, and the digest above is not the fix for
it.** That one was about VOLUME and it worked — ninety-six notices a day became one. This
is about the folder that one note lands in. `renderSystemMessagesTab` drew every System
notice in one flat list, so the daily route digest sat in the same column as *A Background
Check Has Stopped*, *Customer Number Needs Fixing* and *A Route Sheet Is Out Of Date* — and
being the longest thing there, it is what the eye lands on.

**What decides.** `noticeIsRoutine(d)` — a System notice, topic *Routes Kept Up To Date*,
and **no `⚠` anywhere in its body**. The mark is not a new convention: `routeDigestFlush`
already partitions on exactly it (`urgent`), so a digest that could not write a record, or
that caught a line looping all day, carries one and is **not** routine. One signal, read the
same way by the thing that writes the note and the thing that files it.

**What it changes.** Routine digests fold behind a single *Routine route updates (N)* row in
the System tab, one click from being read, and are left out of **both** unread badges.
Everything else in the folder is untouched and draws exactly as before.

⭐ **AND THE REST OF THE TAB IS NOW IN SECTIONS** (2026-09-02, MSG-07). Addie: *"Can we
make folders in system messages. instead of just having it all in one spot"*, and
*"schedule also has it's own folder"*. Twenty notices were arriving in one undivided list,
so the one that needed her was read at the same speed as the one that did not. They are
grouped **Money → Schedule & Routes → Quotes → Warehouse & Lights → Everything else**,
most-urgent first, each with an unread count; a section holding nothing is not drawn.

⚠ **The grouping is derived from the topic at render time, never stored** — every notice
already in the book predates the sections, so storing one would leave the whole history in
none of them. ⚠ **An unmapped topic falls in *Everything else***, which is the fail-safe
direction: a notice that exists, counts towards the badge and is drawn in no section is
worse than one in the wrong section. ⚠ **The routine digest above stays folded below the
sections rather than filling the Schedule one** — merging them would undo the fix that
stopped it burying the notices that need her.

⛔ **EVERYTHING ARRIVES IN THE INBOX NOW** (2026-09-18, [[MSG-28]]). Addie: *"for anything
that does come her instead of gmail I need everything to go into inbox than be able to add
my own filters and sub folders and delete the folders I want."* `messageFolderOf` no longer
diverts a *Cancellation Request*, a *Note Added* or an *Existing Customer - Address Changed*
— all three land in the Inbox and she files them, the way Gmail works. The server's own move
note was writing `folder: 'Member Portal'` directly and now writes `Inbox` too, or the same
topic would land in two places depending on which door it came through.

⭐ **The ruling it replaces is kept here because it was right at the time** (2026-09-02,
MSG-07): *"we need a place for cancelation messages to go … Also can we have inbox for
member portal."* The pile was undivided and folders were the only tool there was. MSG-12
removed folders as a filing system, MSG-15 and MSG-19 made the nav hers, and this finishes
that direction. **MSG-07's other half — the System tab's sections — is untouched.**

⛔ **Nothing is deleted and nothing moves.** The folders stay, every message she filed by
hand stays where she put it, and only where *new* mail lands changes. A System notice is
still System, and the error topics are untouched (MSG-26).

⭐ **AND A FOLDER SHE DELETES STAYS DELETED** (same ruling). Every folder always had a
delete button and it worked — the **seeder** re-created it on the next login, because
`foldersSeeded` is per page load and `DEFAULT_TOPIC_FOLDERS` was re-checked every time.
Seeding is marked once in `settings/inboxFolderSeed` now. ⚠ **A book that already has
folders is marked and never seeded**, or the first load after this would resurrect every
folder she deleted before today; ⚠ **a failed read seeds nothing**, which costs a fresh book
one click rather than bringing deleted folders back with nobody watching.

⚠ **Derived, so it sorts the messages already written** — every cancellation in the book
was written `folder:'Inbox'`, and routing only new ones would have left her existing ones in
the pile. Nothing is migrated. ⚠ **The office's own filing always wins**: `filedByHand` is
stamped by the drag, the right-click, Move to… and a folder being deleted, so a message
moved by hand stays put — without it, a dragged message springs back and reads as the drag
not working. ⚠ **A rename is deliberately not a filing** for a message stored in the folder, so
renaming does not pin everything inside it for ever — but a message sitting there only
by *derivation* **is** pinned, because otherwise the topic map would go on naming a
folder that no longer exists and that message would be in no list at all. Deleting a
folder files its derived residents into Inbox for the same reason. ⚠ **And `folder:'System'` is untouched by all of it** — that
field decides which *tab* a message is on, not which folder, and a topic must never be able
to move a notice between them.

⭐ **THE RED BADGE NOW HOLDS EVERY ERROR, NOT JUST THIS PAGE LOAD'S** (2026-09-11,
[[MSG-24]]). Addie: *"Inbox gets deleted and badge stays with all error messages underneath
it."* The badge's list is an in-memory array in a script that runs before Firebase, so a
reload emptied it — which is why the stored copy was added in the first place. Once messages
land, `flushAdminErrors` pushes the stored errors back onto the badge (newest first, stamped
with the date, naming who hit it). ⚠ A fault already on screen from this session is not added
twice. ⚠ **This was the half that had to work before the Errors folders could leave the
Inbox**, and they have now — see below.

⭐ **AND THE ERRORS SECTION HAS LEFT THE INBOX** (2026-09-12, [[MSG-26]]). Addie: *"get rid of
error inbox's altogether ... and just have all emails go to the red errors badge instead"*,
then *"Inbox gets deleted and badge stays with all error messages underneath it."*
⛔ **Nothing is deleted from the database.** Every error report is still written to `messages`
and still classified by `commRowMatches(d, 'errors', …)` — the red badge reads it, and so does
the Dashboard's **System Health** button, which now OPENS that badge instead of a section that
no longer exists. What went is one place to read them, not the records.
⛔ **Removing the section was only half of it.** An error is not `filedByHand` and is not a
SYSTEM notice, so every one of them was ALSO sitting in the main Inbox list *and* on its unread
badge. A badge counting rows no section can draw is a number that can never come down — which
is [[MSG-22]]'s bug rebuilt in a new place a day later. `msgOnInboxBadge` is the one rule the
badge counts through, and it leaves out the routine route sweep and errors alike.
⭐ **"All" meant raising the cap.** 25 stored errors was right while the folders held the
history behind them; with those gone it would have made the 26th-oldest error unreachable.
⚠ Two ceilings have to agree — the module's hand-over and the plain script's seeder — or the
lower one silently wins and the panel drops the oldest rows without a word.
⛔ **Existing folder documents are left alone**, deliberately: deleting them is a destructive
write against her own filing, and anything she dragged into Errors by hand is still reachable
under "Your folders". `seedErrorFolders` is kept in the file and simply not called.

⭐ **AND A FAULT THAT HAS BEEN FIXED NOW CLEARS ITS OWN REPORTS** (2026-09-19, [[MSG-29]]).
Addie, offered a nightly sweep by age, a Clear button in the Inbox, or me clearing them on
demand: *"I want you to clear those once you fix them. thats how it should work."* So the
clearing belongs to the FIX and to nothing else. `FIXED_ERRORS` in admin.html names each fault
that has been repaired, with the date its fix shipped and the commit that did it; an entry is
added in the same change that repairs the fault, so the reports of it are gone by her next
login with nothing pressed and no clock involved. `clearFixedErrors` runs off the messages
snapshot, beside `flushAdminErrors`.
⛔ **This is the one thing that does now delete from `messages`**, which narrows the "nothing is
deleted from the database" line above — that was about where errors are READ, and it still
holds for every error nobody has fixed. What is deleted is only a report of a fault somebody
has declared repaired in code, in git, with a note saying which commit.
⛔ **A report written AFTER the fix shipped is never cleared, and that is the whole honesty of
it.** A fix that did not take re-reports itself; sweeping on the fault alone would delete
exactly that evidence, for ever and in silence, leaving a live bug that can no longer be seen.
`fixedOn` is a floor and the fix day itself survives too, because the fix landed at some hour
of it and nothing here knows which — so the one direction this can be wrong in is keeping a row
too long.
⚠ **A match under twelve characters is refused, out loud.** An over-broad needle deletes the
evidence of a DIFFERENT bug, which is the one failure here with no way back: "internal" is a
real error code and also eight letters that sit inside ordinary words.
⚠ **It reads `errorKey`, never the body**, and both sides go through `fixedErrorNeedle` first —
admin.html's `errorKeyFor` lowercases and collapses digits, index.html's builds `doing|reason`
and does neither, so neither spelling can be trusted as it stands. A row with no `errorKey`
predates the field and is left alone, as is one with no date.
⭐ **AND THE LOOP IS CLOSED: RAISE → READ → FIX → CLEAR** (2026-09-19, [[PROC-36]]). Addie:
*"how can we make it so errors are generated first, you read the errors you fix the errors than
fix the errors in admin portal since those errors are no longer needed"*. Three of those four
already worked; reading them meant her pasting a log in by hand. **Actions → Read the error
folder → Run workflow** now prints the Errors folder grouped by fault, and flags any fault that
IS covered by a FIXED_ERRORS entry and still present — which is how to tell a sweep that has not
run from a fix that did not take.
⛔ **DISPATCH-ONLY, AND READ-ONLY ENFORCED RATHER THAN PROMISED.** No push trigger and no
schedule: it reads customer-facing data, so it runs when somebody asks and never on its own. It
uses the service account that already deploys the functions, which CAN write anything in the
project — so `error-digest.test.js` pins the database handle to exactly ONE use, the messages
read, which makes a write unreachable whatever it is called.
⚠ A BLANKET BAN ON `.set(` / `.add(` / `.delete(` WAS TRIED FIRST AND FAILED ON CORRECT CODE,
because `groups.set(key, g)` is a Map. Map and Set carry all three names, so that ban could never
be both sound and complete. Constraining the REFERENCE is the tighter statement, and it is the
one that holds.
⛔ **AND IT NAMES NOBODY.** An Actions log is readable by anybody with repo access, and every
error row carries who hit it ([[MSG-10]], built so the OFFICE can ring them). The identity fields
are never read and the body is scrubbed of anything email-shaped — the admin reporter writes the
signed-in address into the message TEXT as well as its own field, so dropping the field alone
would still print it. Who hit a fault stays in the admin Errors badge, where it is useful and
access-controlled.

⚠ **AND ONE ENTRY WAS ADDED LATE BECAUSE IT WAS WRITTEN OFF TOO EARLY** (2026-09-19). The Edit
Customer save crash was first reported as untraceable — "I could not pin its wording to a commit"
— and it was traceable all along: this file's own entry a few hundred lines up quotes BOTH engine
wordings and dates the fix. They share the prefix `Edit Customer save failed`, so one entry covers
the pair, scoped to the office reporter because the portal's two null-dereference entries must not
reach an admin row. Look in system-map.md before concluding a fault cannot be identified.
⚠ That addition FAILED an existing check on correct code, and it was repointed rather than
weakened: the "a portal entry does not clear an office error" check used Edit Customer's own crash
as its example office error, which is now legitimately cleared. Its fixture is a null dereference
nobody has fixed now; the claim it makes is unchanged.
⭐ **"Unhandled promise: Missing or insufficient permissions" IS in the list as of 2026-10-12**
([[MSG-32]]), with a floor of 2026-09-24. It was kept out on purpose until then, because it had
only been instrumented, not fixed. Five rows arrived between 9/8 and 9/18; the sidebar-and-
favourites save was guarded on 9/24 and none has arrived since. Addie, shown that: *"yes clear
the permissions rows."* ⚠ **The cause was never proven.** If one of these appears again it is
dated after the floor, so it stays in the badge — and it means the 9/24 guard was not the answer.
`fixed-errors.test.js` holds all of it: 42 checks, weighted towards what must SURVIVE rather
than what goes, and 20 sabotages red-checked. The two that were not caught are no-ops and are
labelled as such in the code.

⭐ **AND THE FIRST READING PAID FOR ITSELF WITHIN THE HOUR** (2026-09-19). The very first run of
**Read the error folder** found 302 messages, 20 error reports and 12 distinct faults — and among
them **five reports of a fault that had already been fixed and had no entry**. Commit 2176ff2's
own message says all twelve lost RSVP answers reported `deadline-exceeded` **or** `internal`, and
it retries both; only `deadline-exceeded` got a FIXED_ERRORS entry. So five rows sat in the badge
for a week looking exactly like a fault nobody had dealt with — the precise failure §9.9 item 7
exists to prevent, caught by the step that was added the same day.
⚠ **THE NEEDLE HAS TO CARRY THE `doing` HALF, because `internal` alone cannot.** Eight letters
that sit inside ordinary words, and even `|internal` is under `FIXED_ERROR_MIN_MATCH` — the floor
refusing it is the floor working. `the RSVP email|internal`, scoped to the member reporter, clears
the answers it was raised for and leaves every other portal action's `internal` alone. A row kept
too long is the only direction this list is allowed to be wrong in.
⚠ **AND THE FIXTURES ARE THE THREE WORDINGS THE READER ACTUALLY FOUND**, typed as they were
stored — *Answering Yes*, *Answering No*, *Answering Back Next Year from the RSVP email* — not
invented spellings, which could have passed throughout the week the entry was missing. 5 further
sabotages red-checked, admin.html byte-for-byte after each.

⛔ **AND THEN IT HAPPENED FOUR MORE TIMES AT ONCE** (2026-09-24, reading the folder Addie
pasted in). Four faults had each been REPAIRED and none of them had an entry, so their reports
were still sitting in the red badge looking exactly like faults nobody had dealt with:

| The row in the badge | Repaired by | On |
|---|---|---|
| `[HU] activity log read failed` | `whileSignedIn` — the ten-minute health-check beat running against a session that had already ended | 2026-09-11 |
| `Twilio send failed: Authentication Error` | [[QT-48]] — `sendSms` and `twilioSendRaw` taken out of the server entirely | 2026-09-18 |
| `Cloudinary 401: cloud_name is disabled` | [[PROC-34]] — the account upgraded, and `cloudinaryUsageWatch` added so the next one is announced first | 2026-09-18 |
| `The recipients address is corrupted` | `emailSendSkipReason` — the address is read BEFORE the send now, so one bad row no longer stops the other 257 | 2026-09-12 |

⚠ **THE ACTIVITY-LOG ONE IS THE ARGUMENT, because its TWIN got an entry.** "could not read
nightly billing health" and "[HU] activity log read failed" arrived within a minute of each
other on 2026-09-10, are the same fault — a `setInterval` outliving the session — and were
fixed by the same guard on the same day. One was written down here and one was not. Nothing
anywhere could notice.
⭐ **AND THREE OF THE FOUR WERE WRITTEN UP AS RULINGS IN THE SAME CHANGE THAT FIXED THEM.** So
those sessions did remember R-023 and did not remember item 7 — the questions map knew and the
badge did not. A rule that is obeyed only when it happens to sit beside another one is a rule
that needs a gate, which is what **P-006** proposes: the digest should NAME any fault group
that has gone quiet and is covered by no entry. It names rather than fails, because no machine
can know a fix happened — but "this stopped happening and nobody wrote it down" is a question
worth putting to a person, and the digest is already the report a person reads.
⚠ **WHAT IS STILL OPEN, and deliberately carries no entry**: "Unhandled promise: Missing or
insufficient permissions", five rows between 8 and 18 September. See *An unhandled promise says
where it started* below — the 2026-09-18 instrumentation cannot answer it, and that was
measured rather than argued.
⚠ **What the first reading also corrected, said plainly because it was told to Addie the other
way:** the wire sweep DOES carry an error wording — *"Wire sweep could not look: No master sheet
is connected on this computer"* — it is a refusal by design rather than a fault, so it takes no
entry and is not swept.

⛔ **AND "COVERED AND STILL HERE" WAS TWO OPPOSITE ANSWERS UNDER ONE HEADING** (2026-09-19, hours
after the rest). `coveredBy` matched the needle and the topic and stopped there, while
`clearFixedErrors` ALSO holds a report to a date floor. So the report counted, as one number, a
fault waiting to be swept (housekeeping — open admin and it goes) together with a fault that came
back AFTER its fix shipped (news: the fix did not take). The second hides inside the first, and
it is the only one worth acting on.
⭐ **THE REAL FOLDER HELD ONE OF EACH ON DAY ONE, AND THEY WERE READ AS THE SAME THING.** Six
faults were reported as covered-and-present, of which FIVE are waiting on a reload and ONE —
*Answering Yes to the RSVP email · deadline-exceeded*, reported **15 September**, four days after
2176ff2 shipped on the 11th — is a customer's answer lost even WITH the three retries in place.
That row is not swept, deliberately; it is the evidence the floor exists to keep, and it was
described to Addie as "dated before its fix, so the sweep just has not run". It was not.
⚠ `afterTheFix` SPLITS THEM NOW: **FIXED, WAITING TO BE SWEPT** against **THE FIX DID NOT TAKE**,
counted separately, with the second called out under its own heading at the end. The waiting count
is given in REPORTS as well as faults, because that is the number she watches the badge drop by.
⚠ **AND ITS FLOOR IS LOCAL MIDNIGHT, ASSERTED IN A CHILD PROCESS UNDER `America/Denver`** — this
container runs UTC, where local midnight and `Date.parse('YYYY-MM-DD')` are the same instant, so
the UTC sabotage sailed through in-process. `fixed-errors.test.js` learned this first. A UTC floor
sits six hours early: an evening of reports would be reported as predating a fix they postdate.
6 of 6 sabotages red-checked, error-digest.js byte-for-byte after each.

⛔ **AND ONE SAMPLE WAS BEING READ AS THE WHOLE GROUP** (2026-09-19, the same evening, found by
Addie pasting the real badge list). The report printed the FIRST report's `Browser:` line and
nothing else, so the five `Missing or insufficient permissions` rows — Chrome on Windows twice,
Safari on iPhone twice, Chrome on Mac once — were described to her as *"all from an iPhone, iOS
18.7 Safari"*, because the first of the five happened to be. A Safari-only fault and an
everywhere fault have different causes, so that one line sends whoever picks it up to the wrong
place.
⭐ **THE ENVIRONMENTS ARE COUNTED NOW, NOT SAMPLED** — `seen on: Chrome on Windows x2, Safari on
iPhone x2, Chrome on Mac x1`. That also answers what one line never could: whether a fault is one
machine repeating itself or the whole office hitting it.
⚠ **A FAMILY, NEVER THE RAW AGENT, AND IT REPLACES THE SAMPLE'S LINE RATHER THAN JOINING IT.** A
full user agent is the most fingerprint-like thing in a report built to name nobody, so the census
carries no version numbers and the raw line is dropped from the printed sample — the report ends
up holding LESS about any one person than before. Asserted: no label reaches 30 characters or
contains a digit.
⚠ **THE ORDER OF THE BROWSER TESTS IS THE WHOLE PARSER.** Chrome's agent contains `Safari/` and
Edge's contains `Chrome/`, so tested the obvious way round every Chrome report files itself as
Safari — precisely the wrong answer this exists to stop giving. The iPhone test leads for the same
reason: its agent says `Mac OS X`. The fixtures are the five REAL agents off Addie's paste, because
an invented set agrees with whatever the parser happens to do.
⚠ **AND `tallyEnv` IS ITS OWN FUNCTION SO A TEST CAN RUN IT.** Inline in `main()` the only possible
check was that the words `g.envs` appear somewhere, and the red-check duly proved a census counting
the FIRST report and ignoring the rest sailed through — this file's own defect one level down. The
call site is asserted separately, as a statement on its own line, because `if (!g.envs.size)
tallyEnv(…)` leaves a correct tally behind a guard that admits one report. 10 of 10 sabotages
red-checked; 36 checks.

⭐ **THE SECTION CONTROLS ARE ALWAYS VISIBLE NOW** (2026-09-11, [[MSG-23]]). Addie: *"not
able to add to each section and delete from each section."* Both buttons — `✎` to rename a
section or add a folder to it, `✕` to hide one — were rendered and wired the whole time, at
`opacity:0` and lifted only by `:hover`. **She works on a tablet, which has no hover**, so
there was no way to reveal either. They sit at `opacity:.55` permanently now. ⚠ Third time
this shape has shipped here (the Inbox drag was mouse-only; the Schedule's reschedule button
was behind a tick box) — `comm-centre.test.js` now fails on any `.comm-*` rule that starts a
control at `opacity:0`.

⚠ **The search bar is NOT a missing feature.** `#msgSearchInput` is in the filter row above
the list and nothing toggles the pane holding it, so it is on screen. Left alone deliberately
rather than guess-fixed — a blind layout change is how a working control moves somewhere
worse.

⭐ **THE NAV BADGE USED TO COUNT MESSAGES ITS OWN LIST REFUSED TO DRAW — FIXED 2026-09-11**
([[MSG-22]]). Addie: *"inbox it shows the number notification. But that should go away when
we mark responded."*

`renderMessagesList` dropped every `folder === 'System'` row **after** `commRows` had already
picked the section, while the badge counted every unread non-routine message. Two bugs from
one line: the **System Messages** section (five tabs of its own) could never show a single
row, and the badge counted System notices she had no way to open — so the number could never
come down however many messages she marked responded.

⭐ **Mark Responded was never the problem.** It has set `read` as well as `responded` since
2026-08-25, for exactly this reason, and still does.

⛔ **The line was a survival from the folder-shaped Inbox**, where System was a folder to hide
from "Inbox". The Communication Centre gave System its own section *and* its own type and
nobody removed the old hide. Removing it restores one rule rather than relaxing any:
`commRowMatches` already keeps System out of the Inbox unless you ask for **All**, which is
Addie's own instruction quoted at that branch.

⚠ **Historic, and still the reason the exclusion exists at all:** the badge once read 91 over
a list holding a fraction of that, because it counted the routine route-sweep notice too.
That exclusion stands — it is the only thing `noticeIsRoutine` does.

⚠ **Nothing is deleted and nothing is marked read.** These notes record days that moved
under customers who may already have been told a date — the closing line of every digest
says so. Folding is a view, not a write.

⚠ **Both piles are drawn by one `systemNoticeRow`, and the handlers are bound over the
whole list.** Two renderers for one card is how the folded half quietly stops matching the
half above it; handlers bound over the visible half only would give a routine notice a dead
*Send to Warehouse* button. Suite 287 asserts both, and RUNS the classifier rather than
matching its source — four sabotages red-checked.

⚠ **Twice is not a loop.** Two sweeps can honestly find the same thing. Three is where it
stops being a coincidence, and a threshold that fired at two would put a warning on
ordinary days — which is how a warning gets ignored.

⚠ **And only surviving lines keep a count.** Carrying one for a line no longer in the bank
grows the document across a long day, and Firestore has a size limit — that ceiling is what
the reconcile note hit in 2026-08-19, reported as "Missing or insufficient permissions".

*Gated by* `route-digest.test.js` (`npm run test:digest`), which runs both functions against a
fake Firestore that reads back what it wrote.

### When something goes wrong, somebody is told (2026-09-08)

Addie: *"give an error message to them if it fails. Is there a way to send inbox message
that there was an error with sending an email/ or an error in approving/back next year/no
there RSVP? And can we make another spot in inbox that is error so anytime a member runs
into an error or our website runs into errors it will let us know. With two seperate
sections in error for member error and admin error?"*

**What was already true, and was the whole of it.** When a customer taps Yes on an RSVP
email and the call fails, they see an apology and a phone number. That has always worked.
Nothing anywhere told the office. So that customer goes on reading, for the rest of the
season, exactly like somebody who ignored the email — and on a send of around 960 people
that is a silence nobody can audit.

**Where it goes now.** The Inbox sidebar has a folder called **Errors**, with two sections
under it:

| Section | What lands there | Written by |
|---|---|---|
| **Member Errors** | A customer hit a failure on the website — an RSVP Yes/No, Back Next Year, approving or declining a quote, or the page breaking under them while they were in their account | `index.html` |
| **Admin Errors** | Something went wrong in the dashboard — anything the red "problems found" badge catches, plus every bulk email send that failed, with the reason | `admin.html` |

**Each report says what was being done, not just that something broke.** A member row names
the action ("Answering Yes to the RSVP email"), says the answer did **not** save, and warns
that the customer may ring. An admin row names who was signed in and, for emails, how many
did not go out and what the mail service said — a count the status line showed and then
threw away the moment she clicked anything else.

⚠ **"Names who was signed in" was true of the BODY and not of the ROW, until 2026-09-11.**
Addie, shown two Admin Error rows: *"can you update this?"* Both carried the line **"No phone
or email on this message, and no record matches it"** — the contact line ([[MSG-14]]) doing a
customer lookup on a message the office's own browser had written. `reportAdminError` hardcodes
`name`, `phone` and `email` empty, so that branch was the only one an admin error could ever
reach; it was not a lookup that failed, it was a lookup with nothing to look for. And the
heading above it renders blank on these rows, because `msgErrorWhoLabel` returns nothing
without a portal link to match — so the one line that could have named somebody named nobody,
while the address sat in the row's own body two lines down. The row now reads **Signed in as
&lt;address&gt;**, or **"Nobody was signed in when this happened"**, which is the signature of a
timer still running after a sign-out. Member errors keep their contact line — a customer really
did hit one of those, and ringing them is the point. [[MSG-21]], `msgStaffSignedInAs`.

#### What the folder has already caught (2026-09-10)

The first real read of these rows found three faults and one data problem. Recorded here
because the folder earning its keep within two days is the argument for it.

- ⭐ **The preferences form crashed for anybody who never ticked the outlet radios.**
  Neither `changes_outlet_timer` nor `changes_specific_outlet` carries `checked` in the
  markup, and both were read as `document.querySelector('…:checked').value` — which is
  `null.value` when nothing is ticked, so the whole save died before a single field was
  read. Now falls back to what the record already holds, else `'No'`.
  - ⚠ **The fallback is `'No'` to match the change test below it**, which reads a missing
    timer as `'No'`. Anything else makes an untouched radio look CHANGED, and
    `outletTimer` is one of the three `WAREHOUSE_BUILD_FIELDS` — that would queue a
    bundle rebuild for a house nobody touched.
  - ⚠ **The crash was the small half.** It arrived on a page opened from an RSVP link
    (`&rsvp=yes`), so the customer's answer went down with it. Only people who have
    answered are scheduled, so that is a house no crew is sent to — while the apology
    tells them to ring us and to them it looks like they already replied.
  - Covered by SCENARIO 7 of `portal-repro.test.js`, which runs the real lines out of
    `index.html` against the real page's DOM. 4 sabotages red-checked.
- ⭐ **Edit Customer save was failing outright, twice, and the report named nothing
  fixable.** "null is not an object (evaluating `s.indexOf`)" on Safari and "Cannot read
  properties of null (reading 'indexOf')" on Chrome — one fault, two wordings.
  - ⚠ **NOT DIAGNOSED, AND DELIBERATELY NOT GUESSED AT.** All four `.indexOf` call sites
    reachable from that handler were checked and every one is correctly guarded
    (`Array.isArray` on both colour comparisons, `String(x||'')` in
    `rsvpTemplateHasReferral`, `custInvoiceKey` can only return a string). `s` is not a
    variable in `admin.html` at all — a single letter means minified third-party code, so
    the throw is inside the Firebase SDK and the likeliest cause is a document id
    reaching `doc()` as null. **Which** id is the part nothing recorded.
  - So the catch now reports the first two stack frames. The next occurrence names its
    own function instead of costing another read of a 1,400-line handler. Two frames, not
    the whole stack: `messages` is capped at 5,000 characters on create by
    `firestore.rules`, and a refused write is how this reporter goes silent.
  - ⚠ **AND THAT INSTRUMENT WAS READING THE WRONG TWO FRAMES ON HALF THE REPORTS**
    (fixed 2026-09-11). It took `.slice(1, 3)`, which is right on V8 — `stack` opens with
    a `TypeError: ...` header that has to be skipped — and wrong on WebKit and Firefox,
    which write **no header at all**. There line 0 IS the throwing frame, so skipping it
    named the two functions ABOVE the fault. One of the two reports was Safari, so half
    of the occurrences this was built for would have been misreported, and misreported
    *confidently* — worse than the blank it replaced, because it sends whoever reads it
    into a function that never threw. `errorTopFrames` now RECOGNISES a frame (`at fn
    (file:line)` on V8, `fn@file:line` on the others) rather than counting lines, so a
    header drops out by not looking like one.
  - ⚠ **AND IT IS DECLARED INSIDE THE CATCH, NOT AT THE TOP OF THE FILE.** Five harnesses
    in `run-all.js` run this handler by slicing `admin.html` from
    `editCustSaveBtn').addEventListener` onwards. A helper lifted out above that point is
    not in the slice, so the first fixture reaching the catch dies on `errorTopFrames is
    not defined` — the suite **crashing** rather than failing, which takes every suite
    after it down unscored. Proved that way round first, then moved.
  - ⭐ **STILL NOT DIAGNOSED, AND STILL NOT GUESSED AT.** The crash has not recurred since
    the instrument landed — both reports predate it — so there is nothing new to read.
    The fix above is to the instrument, not to the fault.
- ⭐ **AN UPLOAD THAT CANNOT WORK NOW SAYS SO AT EVERY DOOR** (2026-09-11).
  `uploadFailAdvice` was written on 2026-09-09 for the Attach button, after the picture
  account was switched off and the office was told *"Nothing uploaded — try again"* — an
  instruction that could not work at any hour of any day, and that reads as a glitch
  worth waiting out rather than a bill somebody has to settle. It was wired into that one
  button. **Seventeen places in `admin.html` upload a picture and two of them said why.**
  The Gallery, the Hero images, How It Works, Areas We Serve, an expense receipt and a
  fix-note photo all answered a disabled account with "Upload failed", "Upload failed —
  try again." or "check your Cloudinary settings". `uploadFailText` pairs the advice with
  the service's own words — advice first, because the advice is a GUESS made from the
  message and the message is the FACT — and every one of those doors now calls it.
  A structural check counts the callers, so an upload added later cannot quietly skip it.
  - ⚠ **THE ACCOUNT ITSELF WAS BACK BEFORE THIS SHIPPED.** Probed 2026-09-11: the cloud
    answers `400 Upload preset not found` rather than `401 cloud_name is disabled`, and
    delivery returns 200. This is the wording for the next time, not a fix for that
    outage — which was settled on the billing account, exactly as the advice says.
- ⭐ **AND A PHOTOGRAPH IS SHRUNK BEFORE IT EVER GETS THERE** (2026-09-18, [[PROC-35]]).
  `shrinkImageFileIfTooLarge` has guarded the office uploads for months and almost never
  fired: it only ran on a file over **nine megabytes**, and an ordinary phone photograph is
  three to six. So virtually every picture in the book was stored at full camera resolution
  while being shown at 400px and printed at an inch and a half — and storage and bandwidth
  are the two things Cloudinary bills for. The threshold is `PHOTO_SHRINK_OVER_BYTES`
  (1.5 MB) now, with `PHOTO_MAX_DIMENSION` (2000px) and `PHOTO_JPEG_QUALITY`.
  - ⚠ **THE NUMBERS ARE NAMED ONCE.** Six call sites used to spell out `9*1024*1024, 2000,
    0.85`, and two of the six wrote the quality as `.85` — one rule in six places, the shape
    that has already split the bins count and the two quote renderers in this file.
  - ⛔ **THE DIMENSION IS NOT THE THING TO LOWER** if this ever has to go further. 2000px is
    far above every use of these pictures; an inch and a half of crew sheet is about 450px
    of ink. Dropping the BYTES saves the storage — dropping the DIMENSION is the one that
    shows, on the printed sheet first, where nobody is looking at a screen.
  - ⚠ **A BLUEPRINT MAP KEEPS ITS OWN, LARGER ALLOWANCE** (`BPM_*`, 2 MB / 2400px), because
    it is a photograph of a hand-DRAWN roofline — a pencil line has to survive — and it
    prints eight to a page.
  - ⚠ **TEN OTHER UPLOAD PATHS STILL DO NOT SHRINK AT ALL** — the Gallery, the Hero images,
    house details, the layout map and an expense receipt among them. Deliberately not
    widened: several of those can legitimately be a PNG with transparency and this shrinker
    always writes JPEG, so a background would appear where there never was one.
    `photo-size.test.js` counts them and REPORTS the number rather than failing, so the next
    session finds it as a decision rather than as an oversight.
- ⛔ **AND THE QUOTE CARD DOES NOT SEND A TEXT AT ALL ANY MORE** ([[QT-41]], 2026-09-12,
  superseding [[QT-39]] and restoring [[QT-38]]'s position). Dax ruled it out hours after
  setting the account up: *"we cant use twillo so we need to just set it up so its easy to copy
  to bulk text in google voice"*, then *"I want it so when you click the button it copys it and
  opens a link so all you need to do is paste where it sends you"*. **Copy & open Google Voice**
  replaces **Send the text**: one press puts the message on the clipboard and opens that
  customer's Voice thread.
  - ⭐ **IT IS AN ANCHOR, AND THAT IS THE WHOLE TRICK.** A popup opened from script after an
    `await` has lost its user gesture and Chrome blocks it **silently** — the message copies,
    no tab appears, and the button reads as half working. A real `<a>` navigates natively and
    cannot be blocked, so the copy and the opening ride one click.
  - ⚠ **NO `/u/0/` IN THE LINK** — that pins the first signed-in Google account, and the office
    keeps Voice on its own profile. Voice matches a thread on the full E.164 number, so a phone
    that is not ten or eleven digits yields no link and the button falls back to a plain copy:
    an empty Voice search reads as the customer having no history with us.
  - ⛔ **NOTHING IS WRITTEN ON A COPY.** The send stamped `quoteTextSentAt`; a stamp on a copy
    would claim we texted somebody whose message is still on a clipboard. The card is not filed
    either, which is why S263 counts two send paths now instead of three.
  - ⚠ **SO NOTHING DETECTS A STOP.** Twilio's 21610 was the only thing that ever set
    `smsOptedOut`; it is still read by the RSVP text list and is now set only by hand. Already
    true while the send was broken — true by design now.
- ⛔ **TWILIO IS GONE FROM THE SERVER TOO, AND NOTHING IN THIS APP SENDS A TEXT** ([[QT-48]],
  2026-09-18). Dax, reading the same error in Admin Errors a week later: *"we dont use twillo at
  all thats a bug"*. `sendSms`, `twilioSendRaw` and the three `TWILIO_*` secrets are deleted, and
  the deploy's `--force` removes the callable from Firebase. The two owner alerts that used
  them now leave a **System note in the Inbox** instead: "Payment With No Bill" (which it already
  did), and a new **Nightly Billing Needs You** note that appears only when a run hit an error
  or billed somebody with no email to send to. The alert-number box on Automation is gone,
  along with its Health Check row. ⚠ **THE BULLET BELOW IS KEPT AS HISTORY**, like QT-39
  itself: everything it says about credentials and redeploys no longer applies.
- ⭐ **"Twilio send failed: Authentication Error — invalid username" — AND THERE IS AN
  ACCOUNT NOW** ([[QT-39]], 2026-09-11, superseding [[QT-38]]). The earlier ruling was Dax's
  *"we doont use twillo we use google voice"*, and for about a day the quote card said so:
  texting is not wired up, there is no account, use email or Google Voice by hand. **He set
  an account up the same evening**, so that wording became false and was repointed rather
  than deleted.
  - ⭐ **NOTHING IN THE CODE WAS EVER MISSING.** `exports.sendSms` has always posted to the
    Twilio Messages API with the account SID and auth token as basic auth. What was missing
    was the three Firebase secrets holding real values — all three existed at version 1 with
    placeholders, and `invalid username` is precisely what that produces, because Twilio uses
    the **account SID** as the basic-auth username. So the word "username" was sending
    whoever read it hunting a login this system does not have.
  - ⚠ **THE FIX IS A CREDENTIAL PLUS A REDEPLOY, AND THE REDEPLOY IS THE HALF THAT GETS
    MISSED.** Setting a secret alone looks like it worked and changes nothing until the
    functions are deployed again. The message on the card names both, and says the secrets
    live outside this app.
  - ⚠ **TWO THINGS RESUME THAT HAVE NOT RUN FOR MONTHS**, neither of them asked for:
    `sendNightlyInvoices` texts `alertPhone` from `settings/nightlyInvoiceAutomation` after
    every 7 PM run, and the STOP handler (Twilio error 21610) can fire again — archiving a
    quote and setting `smsOptedOut` the first time somebody who once replied STOP is texted.
    Check that alert number before the next nightly run.
  - ⚠ **THE BUTTON IS STILL WHERE IT WAS.** #412 left it on the card while texting could not
    work; now it can, so there is nothing to reconsider.
- ⚠ **An "Unhandled promise: Missing or insufficient permissions" row is not necessarily
  an auth fault** — §5 records that the same wording is what Firestore returns when a
  `messages` write breaks the 5,000-character cap. Check the rule's CONTENT conditions
  before its auth ones.
- ⛔ **And six customers' RSVP answers were lost** — `internal` and `deadline-exceeded`
  out of `portalRsvp`, meaning the Cloud Function threw or timed out. Those are people who
  opened the email, pressed the button, and were not recorded. They read as non-repliers,
  so `isOutForSeason` drops them. **The rows are the only record that they answered at
  all**, which is the whole reason this folder exists.

#### The seven "lost" RSVPs were not lost (2026-09-11, [[RS-58]])

Addie, checking three of the members the Errors folder had reported: *"It looks like those
ones went through and are confirmed."*

⭐ **She is right, and the row was stating the opposite as fact.** `portalRsvp` writes the
answer to `jobAddresses` as its **first** action, and only then does the slow work — reading
the bill for a yes, walking the upcoming routes for a no. Both of those carry their own
try/catch and cannot throw. So an `internal` or a `deadline-exceeded` arriving in the browser
means **the response went missing, not the write.**

⛔ **It cost something in both directions.** The customer was apologised to and told to ring
us about an answer we already had. And the Member Errors row said *"did NOT save … we still
do not have it"* — which sends the office to chase, and possibly overwrite, a good record.

⭐ **So the call is retried**, up to three times on a 25-second timeout. That is safe because
`portalRsvp` is idempotent, and that was checked branch by branch rather than assumed:

- the updates are the same values written twice;
- `seasonYesUpdates` computes `wasOut` from the record **as it now is**, so `cameBackThisSeasonAt`
  and `needsDayAssignedAt` are not re-stamped on the second pass;
- `rejoinNeedsBuildServer` reads the already-updated status, so the Rejoined After Recycling
  note cannot be raised twice;
- `clawBackReferralServer` is guarded on the **transition**, so a referral cannot be taken
  back twice;
- `removeCustomerFromUpcomingRoutes` filters, so running it again removes nothing.

⚠ **Scoped to `portalRsvp` and nothing else.** `portalSave` can add a $30 colour-change fee,
and blanket-retrying `callPortalFn` is how somebody gets charged twice. Do not widen it.

⚠ **The short timeout is the point.** The default is 70 seconds, so one bad attempt spent the
customer's whole patience and left no room to try again. Three attempts now fit inside the
time one used to take.

⚠ **A stale link is still refused on the first try.** `not-found` is the one failure we *can*
be certain about, and retrying it only makes the customer wait three times as long for the
same sentence.

⚠ **And when all three fail we still do not know it was lost.** Both the customer and the
Inbox row now say the reply may already be saved. The old wording is **kept** for the cases it
is still true of — a refused write, a stale link, anything that failed before the write —
because a real loss reading as a maybe is how an answer nobody has is never chased. The caller
says which it is.

⚠ **But the Inbox row no longer says "probably gone through" (2026-10-12).** Billing on the
Firebase project was off from the evening of 8 October, and Google refused every call before
`portalRsvp` ran. The browser reports that as `internal` — the same code a lost confirmation
gives — so twelve rows told the office an answer had probably saved when the server had never
been reached. The row now says both outcomes look the same from the website and that the
customer's record is the only thing that tells them apart.

**If several "Answering Yes … internal" rows arrive close together, check the server before
ringing anybody:** Firebase console → Functions → Logs. A line reading *"The request failed
because billing is disabled for this project"* means every function is down — portal sign-in,
RSVP answers, the 9 AM RSVP batch and nightly invoicing — and the fix is in Google's billing
page, not in the code.

⭐ **And the admin page now says so itself (2026-10-12).** Every ten minutes, and a few seconds
after login, admin calls one read-only function on the server (`publicConfig`). If two calls in
a row get no answer, a red bar appears across the top of the page saying the server is down,
what has stopped working, and to check Google billing first. One reply takes the bar away.
A System notice titled **The Server Is Not Answering** is left once per outage, so there is a
record for whoever was not looking. ⚠ **It only watches while an admin tab is open** — it is
not a text or an email, so an outage that starts at night is seen when somebody next opens
admin. ⚠ **A refusal counts as the server being up**; only "no answer at all" counts against it,
and a browser that is offline is not asked. `pingServer` / `serverHealthStep` in admin.html;
`server-down.test.js` (`npm run test:serverdown`).

⭐ **And the route sweep stopped reading the whole season.** `removeCustomerFromUpcomingRoutes`
read **every** `scheduledRoutes` document ever written and threw most of them away on the next
line. It now asks for `date >= today`. That runs inside `portalRsvp` after the answer is written
but before the reply reaches the customer, so its cost is time they spend looking at "One
moment…" — and when it overran, they were told their answer had failed.

#### And the cold-start theory was wrong — measured, 2026-09-11

The line that stood here said the cause was probably cold starts: `functions/index.js` is a
329KB module with no `minInstances`, so a burst of RSVP opens right after a send would be a
burst of cold starts. **That was a hypothesis and it is now refuted.** Measured by timing the
require on a clean install, three runs:

| | |
|---|---|
| `firebase-functions/v2/https` | ~190 ms |
| `firebase-admin` | ~1 ms |
| **our own `functions/index.js`** | **~55 ms** |
| **total module load** | **~250 ms** |

A quarter of a second. Add container start and a cold `portalRsvp` is a second or two, not
seventy. ⚠ **So do not spend money on `minInstances` for this** — it would buy nothing here, and
that was the obvious next move.

⭐ **What the evidence actually supports.** For a **yes**, `portalRsvp` does exactly three small
Firestore operations: find the token, write the answer, read one invoice. Every `await` after the
write is inside its own try/catch — `clawBackReferralServer`, `removeCustomerFromUpcomingRoutes`
and `arrearsForCustomer` are each wrapped whole, and the rejoin note is wrapped at its call
site — so the function **cannot throw after the answer is recorded.** Addie confirmed the answers
were on the records. Put together: the server did its work and returned; the reply did not reach
the browser.

That is a **transport failure between the function and the customer's browser**, not a server
fault — which is what the client SDK reports as `deadline-exceeded` (its own 70-second timer) or
`internal` (a response that arrived broken or not at all). It also fits who it happened to: three
of the seven were on phones, where a locked screen or a switched app drops a connection mid-request.

⭐ **So the retry is not a workaround for an undiagnosed bug — it is the fix for this failure
mode.** A second attempt on a fresh connection is precisely what recovers a dropped response, and
because the call is idempotent the re-send confirms the answer that was already saved.

⚠ **The logs would still confirm it** and are worth a look if it recurs — invocations completing
in about a second with no errors logged is the signature of exactly this. But nothing is waiting
on them any more, and no code change is pending behind them.

⚠ **AND THE ORDER IS NOW HELD BY A CHECK**, because it is the whole reason a lost reply is
harmless. `run-all.js` keeps a census of every `await` that runs after the answer-write: a new one
fails the build until somebody has decided whether it may take the customer's confirmation down
with it, each named helper must still carry its own try/catch, and the write must still come
first. Same shape as build-stamp's clear census. Three sabotages red-checked; a fourth was a
no-op and is recorded as such rather than counted.

#### Opening an RSVP link is no longer answering it (2026-09-11, [[RS-57]])

Addie: *"lets do a confimring step."*

**What it used to do.** `handleRsvpLink` called `portalRsvp` before it drew anything, and the
comment said why in as many words — *"the RSVP is recorded on the server FIRST, before any UI
is shown, so a No is saved even if the customer closes the page immediately after."* That is a
real guarantee and it was deliberate. Its cost is that **whatever FETCHED the link is what
answered**, and plenty of things fetch a URL that are not the customer.

⛔ **It had already happened.** Eric Kling (#474, a work address) had `rsvp=no` fetched at
3:42am and `rsvp=back` at 4:07am from `X11; Linux x86_64 … Chrome/124` — a server browser, at
an hour nobody is answering email. Dayna Giles (#340, also a work address) the same. Corporate
mail gateways open every link in an incoming message to check it is safe, and an RSVP email
carries all three answers.

⭐ **Both attempts failed for an unrelated reason, and that is the only thing that saved
them.** A landed `no` moves a confirmed, paying customer to Maybe Next Year, and **nothing
anywhere records who submitted an RSVP** — so no audit could ever have said it was not him.
⚠ **So the failures are not the safety net.** Fixing `portalRsvp` without this would turn a
silent near-miss into a silent loss.

⭐ **A scanner can open a page. It cannot tap a button.** The link now draws the answer in
words — *"Yes — I'm in for this year"*, *"No — not this season"*, *"I'll be back next year"* —
with one gold button under it, and nothing reaches the server until it is tapped.

- ⚠ **The button names the answer, never a bare "Confirm."** They arrived by tapping a coloured
  button in an email and may not remember which one.
- ⚠ **One gate, both doors.** `handleRsvpLink` and `handleBackNextYear` each call
  `rsvpAwaitConfirmTap`; a second copy is how one of the three answers quietly goes back to
  recording on open.
- ⚠ **It fails towards NOT recording.** With the button missing it says so and stops. Proceeding
  would silently restore the exact behaviour this removes; a customer who cannot answer rings us,
  which is visible. `selector-contract.test.js` keeps the ids honest.
- ⚠ **`savePortalLogin` moved inside the tap too** — a bare open must leave no trace at all.
- ⚠ **And the answer table lives INSIDE the function, which is not tidiness.** Written as a
  module-level `var` beside it, it was hoisted as `undefined` and read before its own assignment
  line had run: `navigate()` is called some 2,500 lines above and reaches `handleRsvpLink`
  through `typeof handleRsvpLink === 'function'`, which a hoisted **function** declaration
  satisfies while a `var` is still undefined. The throw happened before anything was drawn, so
  the confirm row stayed hidden and no answer could be given at all — and **every source check
  passed.** Only driving the real page found it. Same shape as the `rmSaveGrade` scope error.

**What it costs, taken knowingly.** The old guarantee is gone: somebody who taps the email link
and closes the tab before confirming is now **not** recorded. That was put to Addie before it
was built. Do not restore the old ordering as a simplification — it is the bug.

⚠ **Every RSVP spec now taps.** Eleven spec files open RSVP links; they all go through
`tapRsvpConfirm` in `test/firebase-stub.js`, which reads the URL and no-ops on anything that is
not an RSVP link, so it can be called after every `goto` without the caller knowing which is
which. Eleven copies of a selector is how one of them keeps passing against a renamed button.

⚠ **And two existing checks were repointed, not weakened.** One asserted `portalRsvp` was call
`[0]` of any kind — true only because the answer used to go out during `navigate()`, before the
page-load `publicConfig` read came back; it names the PORTAL's own calls now, which is the
guarantee it was always about. The other looped two answers in one page and had to gain a real
reload between them: both URLs differ only by their hash, so the second `goto` is a hashchange
in the same document and the gate-code modal the first answer opened is still up, with its
backdrop over the page. Nothing about that is new — it only became visible once the test had to
click something.

#### And what the second read found (2026-09-11)

- ⭐ **Three of the four admin rows were one bug: a timer ticking after sign-out.**
  `detachAllListeners` stops every snapshot listener, and the guard inside `onSnapshot`
  forgives the permission denial that races it — but **neither of them reaches a
  `setInterval`**. All four of admin's long-lived timers went on running after a sign-out
  and after a token expiry alike, and each tick is a one-shot `getDoc`/`getDocs` that
  Firestore then refuses.
  - That is what a row reading **"Signed in as: nobody"** is. Two arrived within a minute
    of each other — *"[HU] activity log read failed"* and *"[HU] could not read nightly
    billing health"* — and neither names a fault in the thing it was reading.
  - ⭐ Every timer callback now goes through **`whileSignedIn`**, which returns on its
    first line while `HU_SIGNED_OUT` is set. ⚠ **A guard, not a `clearInterval`, and the
    reason is `initialized`** — that flag is set once inside `initData` and never put back,
    so signing in again without a reload does not re-run it. A cleared timer would stay
    cleared for the rest of the session and the restart guards (`if(hcAutoTimer) return;`)
    would hold it there. A tick that returns immediately costs nothing and starts working
    again the moment `HU_SIGNED_OUT` goes back to false.
  - ⚠ **It wraps the callback, never `setInterval` itself.** `connections.test.js` finds a
    long-lived timer by the variable it is assigned to and refuses an anonymous one, so a
    helper that took the interval over would make all four invisible to the page whose job
    is saying what runs by itself. That suite now sweeps the guard off the same inventory,
    so a timer added later cannot have the name without the guard.
  - ⚠ **And the two timer sweeps now strip comments first.** The explanatory comment on
    the new guard quotes `x = setInterval(` as the shape the sweep looks for, and the sweep
    read its own explanation as a sixth timer called `x`. Suites 58, 274, 275 and 300 each
    learned this from the other direction.
- ⭐ **"1 of 258 failed" now says which one.** The row carried the mail service's reason
  (*"The recipients address is corrupted"*) and no name, so there was no way to tell which
  of the 258 never heard from us — and under `confirmed-only` a customer who was never
  asked is a house no crew is sent to.
  - ⚠ **The answer was already being collected.** All five bulk senders build
    `failedRecipients` and hand it to `saveEmailSendFailures` ([[EM-01]]); only this report
    never got the list. It names up to five and counts the rest — `messages` is capped at
    5,000 characters on create, and a refused write is how this reporter goes silent.
  - ⚠ **And it pointed at the wrong screen.** *Email Setup* is where the keys live, which is
    right for a broken account and useless for one bad address on one record. It now points
    at **⚠ Some emails did not go out**, the card that names them and can resend to only
    those people.
- ⭐ **The paid-but-not-approved note was raising itself twice.** *"could not raise the
  paid-but-not-approved note for Suzette Robins — Document already exists:
  …/messages/0HcE7pW1ZaAuPdaNi5iQ"*. `addDoc` mints its own random id, so that is not a
  collision: it is the SDK retrying a write whose acknowledgement was lost — the long-poll
  reconnection noise §7 already names — after the first attempt had landed.
  - The throw then skipped the `arrearsPaidNoticeAt` stamp below it, so **the note existed
    and nothing recorded that** — and the next sweep raised the whole thing again, with a
    fresh id, for as long as the customer stayed unanswered. A duplicate note about one
    customer on every sweep is how the row stops being read.
  - ⚠ **The order of the two writes is unchanged and deliberate.** A raised note with no
    stamp costs a duplicate, which is visible; a stamp with no note costs the phone call,
    which is not. If the stamp cannot be written it goes back to retrying, exactly as
    before. `arrears-hold.test.js` **runs** the sweep twice over a stub for this, because
    the claim is about what a second pass does and a regex cannot see that.

### The Communication Centre — type, status, category, priority

Added 2026-09-09 ([[MSG-11]]). Addie's blueprint: *"Do NOT simply create more folders.
Instead, create a system based on MESSAGE TYPE → STATUS → CATEGORY → PRIORITY"*, and the
test she set for it — the office should answer, in seconds: who contacted us, what do they
need, do I need to respond, is somebody waiting on us, is the system having problems, is
any of it urgent, what is already handled.

⭐ **This supersedes the folder-shaped Inbox of [[MSG-05]]**, which was also hers. The old
answer is still right about what it was protecting — a tree is how you file something you
will look for later — but filing turned out to be the wrong FIRST question.

### Which of these also email the office (2026-09-11, [[MSG-17]] / [[MSG-18]])

A message landing in the Inbox and the office being TOLD about it are two different things,
and only the first is decided here. The nudge is one function, `notifyBusinessOfMessage` in
index.html, and the rule is **who acted**, not which folder the message lands in.

- **A member typed or did something → the Gmail hears about it.** All thirteen call sites:
  the site contact form and quick-message form, the portal's Contact Us form, a cancellation,
  a note added, a light-colour change, a wire-colour change, an outlet-timer change, a sides
  change, the three quote buttons (approve / maybe / decline), and — since 2026-09-11 — a
  **move**.
- **The app talking about itself → the Inbox only.** Nothing in `functions/index.js` or
  `admin.html` calls that function at all, so route-sweep notices, reconcile notes, member
  error reports and admin error reports reach the office screen and email nobody. That was
  already true and is now the stated rule rather than an accident.

⚠ **Three portal actions write `folder: 'System'` and still email** — light colour, wire
colour and outlet timer. They are filed as notices because the app wrote the sentence; they
are member ACTIONS, which is what decides this. Do not "tidy" them out of the alert by
reading the folder.

⭐ **THE COLOURS A CUSTOMER TICKED TRAVEL INSIDE `message`** (2026-09-13, [[MSG-27]]). Both
home-page forms offer the nine colour tick boxes, both store the list on the message record,
and the Inbox row has always drawn it (`Colors requested: ...`) — but the ALERT dropped it, so
the office read "Change lights" and had to open the admin to learn which. `notifyBusinessOfMessage`
now folds the list onto the end of `message`, labelled, and deletes `colors` from the payload.
⛔ **NOT A `{{colors}}` TEMPLATE VARIABLE**, deliberately: the notify template is hand-written on
emailjs.com, so a variable only works in a template that remembers it, and one edited later drops
the colours again silently. Every other caller already puts its own detail inside `message`, so this
follows them. ⚠ **It is done in the funnel, not in the two forms**, so a form added later gets it by
passing `colors` and nothing else — and the fold is skipped entirely when nothing was ticked, or
every ordinary alert would carry a dangling label.

⚠ **The recipient address is not in this repo.** The params carry name, phone, email, topic
and message (colours folded into that message, above) and no destination, so the *To Email* lives on the EmailJS template named by
`settings/emailjs.notifyTemplateId` (Admin → Automation Emails → Notify Template ID).
Nothing here can see it, and no test can prove where the mail went.

⛔ **AND IT WAS MISCONFIGURED FROM THE START — ALL THIRTEEN ALERTS WERE BEING REJECTED**
(found 2026-09-11, with Addie reading the EmailJS screens out loud). `notifyTemplateId`
pointed at **the customer template** — the one every invoice, RSVP and quote email goes
through — whose **To Email** is `{{to_email}}`. The alert sends no `to_email`, so EmailJS
refused every one for an empty recipient. Nothing had ever arrived: not a contact-form
message, not a cancellation, not a quote answer. It read exactly like a quiet season.

⚠ **THE TWO SENDERS PASS DIFFERENT THINGS, AND THAT IS WHY ONE TEMPLATE CANNOT SERVE BOTH.**
Admin sends supply `to_email` / `to_name` / `message` (+ `button_url`, `payment_link`…);
the public-site alert supplies `customer_name` / `customer_phone` / `customer_email` /
`topic` / `message` and **no recipient at all**. A template written for one renders blank
or is refused outright for the other.

⛔ **SO NEVER "FIX" THIS BY TYPING THE OFFICE ADDRESS INTO THE CUSTOMER TEMPLATE'S To Email.**
It is the tempting one-field repair and it would send all ~950 invoices and RSVPs to the
office instead of to the customers. Two templates, permanently.

⭐ **WHAT CORRECT LOOKS LIKE** (recorded because no test in this repo can see any of it, and
the only other copy is a screen on emailjs.com):

| | Customer template | Office-alert template |
|---|---|---|
| `settings/emailjs` key | `templateId` | `notifyTemplateId` |
| To Email | `{{to_email}}` | the office Gmail, **typed literally** |
| Subject | `{{subject}}` | `{{topic}}` — Addie's choice, 2026-09-11: offered with `— {{customer_name}}` appended so the inbox list says who each one is about, and she asked for the topic alone. The name is still the first line of the body. |
| Body | `Hi {{to_name}},` + `{{{message}}}` (triple — those bodies are HTML) | `Hi {{customer_name}},` + `{{message}}` (double — it carries text a customer typed) |

⛔ **THE TRIPLE BRACES ARE NOT DECORATION, AND LOSING THEM IS INVISIBLE FROM HERE.**
Reported 2026-09-17: a quote email arrived with its `<br>`, its `<table>` and its
button markup rendered as **visible text**, the whole email reading as source code.
That is `{{message}}` (double) in the CUSTOMER template — Handlebars escapes a double,
and every body this repo builds is HTML. ⚠ **Nothing in this repo can see it, prove it
or fix it**: the braces live on a screen on emailjs.com, so no test will ever go red
for this and no commit can repair it. The quote email test-send button already says so
in its own success line ("If the buttons show as web addresses instead of buttons…").
⚠ **And check the Template ID at the same time.** "Hi ," arriving together with escaped
HTML is the signature of `settings/emailjs.templateId` pointing at the OFFICE-ALERT
template rather than the customer one — that template greets `{{customer_name}}` (which
the customer sends do not supply) and uses a double `{{message}}`, and its To Email is
the office, so the customer never gets the mail at all. The two being mixed up is the
same fault as 2026-09-11, pointing the other way.
| Reply To | the office address, so customer replies reach a person | `{{customer_email}}`, so hitting Reply answers the customer |

⛔ **AND `to_name` WAS NOT — THE CUSTOMER TEMPLATE SENT "Hi ," (found 2026-09-17, on the
same quote email as the not-found words above).** Every one of the thirteen sends in
admin.html passed the raw name with an empty-string fallback, so a record with no name
on it greeted the customer with a comma on its own. Now `emailGreetingName`, which
falls back to `there` — the same fallback `firstName` and the `{{name}}` token have
always used. ⚠ **It is still the FULL name when there is one**: `to_name` has always
carried that, and shortening it would reword ~950 invoices and RSVPs at the same time.
⚠ **No test in this repo can read an EmailJS template parameter**, so S311 runs the
helper and then greps admin.html for any send still passing `.name || ''` — the regex
is the only thing standing between a nameless customer and that comma.

⚠ **`customer_name` IS FILLED ON ALL THIRTEEN PATHS**, so the greeting never renders "Hi ,":
the three contact forms mark the name `required`, the portal actions read the signed-in
customer's record, and the quote answers read the quote. It is who TRIGGERED the alert, not
who sent it — and on a portal action it is the name on the ACCOUNT, so a spouse signing in
shows the account holder.

⚠ **AND THE TWO TEMPLATES MUST NOT BE NAMED ALIKE.** This bug existed because one template
was doing two jobs; the names are now the only thing keeping them apart, and opening the
wrong one to edit customer copy re-breaks the alerts silently.

⭐ **HALF OF THIS IS CLOSED (2026-09-12, [[MSG-25]]), and it is the half that keeps
happening.** Addie sent herself a test, read it in the Inbox, and no Gmail came:
`notifyBusinessOfMessage` returns early with a `console.warn` whenever any of Service ID,
Message Notification Template ID or Public Key is blank — a warning on a PUBLIC page nobody
has a console open on. Health Check’s `notifyOff` row already named the exact blank box,
and [[HC-03]] is her saying she does not open Health Check. So `msgAlertOffNoteHtml` now says
it **in the Inbox**, above the messages that were not emailed, naming the box and where to
fill it in. `null` (read not landed, or failed) draws nothing — announcing the alerts are
off because a read has not finished is a false alarm on the one line that must not cry wolf.

⚠ **THE OTHER HALF IS STILL CONSOLE-ONLY.** A send that is ATTEMPTED and then refused by
EmailJS — bad template variables, over quota, a *To Email* pointing somewhere else —
still logs and nothing more, and does NOT file into Errors → Admin Errors the way other
faults do. That is the gap worth closing next. ⛔ **And the destination itself is invisible
from this repo by construction**: the params carry no recipient, so where the alert lands is
the *To Email* on the EmailJS template, set on emailjs.com. Three filled boxes mean the alert
was SENT, never that it arrived — the "handed to the mail service" distinction the test
invoice already draws.

⭐ **AND THE GMAIL IS THE DESTINATION NOW, NOT THE SECOND DESTINATION (2026-09-19, [[MSG-30]]).**
Addie: *"Currently we have the admin inbox and the gmail inbox but messages are getting sent
to gmail and admin. I only want them sent to gmail and if they fail to send to gmail they
will send to admin inbox but that is the only reason. Also with Have a question on home page
those should be sent to gmail and not admin inbox."* Every member message used to write its
Inbox row FIRST and email afterwards, so one message reliably produced two records in two
places. `tellOffice` in index.html is the one funnel all twelve paths call: it sends, and it
writes the Inbox row **only if that send did not go**.

⛔ **THIS CLOSES THE "OTHER HALF" THE PARAGRAPH ABOVE CALLS THE GAP WORTH CLOSING NEXT.** A
send refused by EmailJS used to log to a console nobody has open; it now lands in the Inbox
as an ordinary message carrying `alertFailed` and `alertFailReason`, and
`msgAlertFailedNoteHtml` prints a red line on the row saying the Gmail did not get this one
and why. It is not filed into Errors → Admin Errors — it is the message itself, arriving
where somebody will act on it, which is better than a fault report about it.

⛔ **THE THREE SILENT EXITS BECAME LOAD-BEARING IN THE SAME CHANGE.**
`notifyBusinessOfMessage` returns `{ok, why}` instead of swallowing every outcome, and each
of its early exits — unconfigured, script missing, synchronous throw — must answer
`ok:false`. Under the old design those cost only the nudge; under this one an exit that
reported success would send every customer message to a Gmail that was never configured and
write nothing anywhere. That is not hypothetical: it is precisely the day `settings/emailjs`
went staff-only. The fallback turns that outage into a visible pile in the Inbox, and
`msgAlertOffNoteHtml` was reworded to match — it used to reassure that "messages still
arrive in this Inbox", which would now describe a total outage as business as usual.

⛔ **AND THE SERVER STOPPED WRITING ITS MOVE NOTE.** `portalSave` added an Inbox row for
every address change while the browser emailed every address change — the clearest instance
of the double-post. The browser owns it now, because the outcome of a send is knowable only
on the side that made it. ⚠ **The cost is named rather than hidden**: a browser that dies in
the moment between the save and the telling informs nobody. The move itself survives that —
the pending fields and the Moved badge are what the office works from, and the note always
described itself as the nudge toward them.

⚠ **TWO COSTS THAT ARE REAL AND WERE ACCEPTED.** EmailJS answering OK is not delivery (the
`gmai.com` lesson), so a message it accepts and Gmail never shows now exists nowhere, where
the Inbox used to be the backstop. And the **Communication Centre goes quiet** — its Needs
Reply queue, tabs and counts are all written in terms of these rows, so it will hold errors,
system notices and already-filed mail only. Nothing already filed is touched, so the
decision is reversible.

⚠ **ERRORS AND SYSTEM NOTICES ARE DELIBERATELY UNTOUCHED**, which is [[MSG-17]]'s own line:
they stay in the admin Inbox and email nobody, so they were never part of the double-post.
Routing the Member Errors reporter through `tellOffice` would make an error report
conditional on the mail service that may be the very thing that failed.

⭐ **And both directions are now driven in a real browser.** `test/address-move.spec.js`
presses the button and reads the alert back, and presses **Save Information** on My Info and
asserts NO alert — the regression guard that matters, because moving the call up into that
save would read as a tidy-up and silently undo [[QT-35]]. The nudge is observable at all
because `test/firebase-stub.js` serves a fake EmailJS SDK that RECORDS and resolves locally;
`api.emailjs.com` stays forbidden and `assertNoRealCalls` still runs, so a spec proving an
alert went is never the spec that emails the office. ⚠ It is **opt-in**
(`{ emailAlerts: true }`): `publicConfig` still answers not-configured by default, which is
what keeps every other spec's behaviour exactly as it was.

⚠ **The move alert hangs off the move button only.** `portalChangeAddress` writes its Inbox
note server-side and cannot send mail, so the nudge is raised in the browser once that call
returns `{ok:true}`. The ordinary My Info save is deliberately silent ([[QT-35]]) — a
corrected street spelling is not a move — so do not move this call up into it.

⭐ **AND ONE ARCHIVED RECORD CAN BE DELETED, ONE AT A TIME (2026-09-23, [[ARCH-02]]).**
Addie: *"Okay can we make a place to delete people in archive on each individual one."* A
**Delete** on every Archive row.

⚠ **ONE AT A TIME, NEVER A CLEAR-THE-LOT.** She asked for "each individual one", and a
button that emptied this screen would undo [[ARCH-01]] in one press — that work exists
because Delete All Customers had no copy anywhere.

⛔ **AND THE ONE ROW IT REFUSES IS THE WHOLE CARE IN IT.** `recycled === false` means their
lights are still on a shelf somewhere, and that row **is** their place on the warehouse
recycle queue — `whWatchArchivedPending` builds that list from exactly this query, and the
customer record itself is already gone. So deleting there takes a real job off a real list
with nothing left to rebuild it from, silently, and nobody can undo it. That is the one
outcome on this screen that cannot be put right.

⭐ **IT REFUSES RATHER THAN WARNING BECAUSE THERE IS A DOOR TO POINT AT** — [[QT-42]]'s
rule. Warehouse → the recycle queue → **Mark Recycled** writes `recycled: true` on this very
row, which is the office saying the bin came back, and Delete opens the moment it does. A
refusal with no way through is just the button not working.

⚠ **AN ABSENT `recycled` IS NOT A BLOCK, AND THAT HALF WOULD HAVE LOCKED THE WHOLE SCREEN.**
[[ARCH-01]]'s snapshots deliberately carry no such field (they are not in that queue at
all), and every row written before this existed carries none either — reading "unknown" as
"still out" would refuse the entire archive while looking like a safety feature. The block
is the explicit `false`, which is the only value the queue can match. ⚠ And `stillACustomer`
is never blocked whatever else the row says: the warehouse is working from that customer's
live record, so losing the snapshot costs nobody a bin.

⚠ **THE GUARD IS ASKED AGAIN IN THE HANDLER, not merely on the button.** A disabled button
is still reachable by keyboard, and the row may have been drawn before somebody else marked
them recycled — [[WH-43]]'s two handlers re-ask for the same reason. The row also **says**
why it cannot be deleted yet rather than only greying out: a control that refuses on press
with no reason on screen is one somebody presses again.

⚠ **THE CONFIRMATION SAYS WHICH LOSS IT IS.** For a removed customer this row is the last
copy of their address, phone, price and colours; for a "Copy kept" snapshot it is only the
snapshot. Those are different losses and one sentence cannot cover both — telling somebody
"this is the last copy of them" about a customer who is still on the books is the screen
frightening her out of a delete that costs nothing.

⚠ **AND IT TOUCHES NOTHING BUT THIS ROW.** Their customer number went back to the pool when
they were removed and may since have been handed to somebody new, so pooling it again here
would put a live label on a second bin.

⚠ **DELEGATED ON THE CONTAINER, BOUND ONCE.** `archRender` rebuilds `#archList` wholesale on
every search keystroke, so a bind per row inside it would stack a listener per render — the
Inbox drop that fired 2815 Firestore writes, in a new place. `archive-delete.test.js`
(`npm run test:archdel`, its own required CI step) RUNS the rule and the real handler against
a fake list and a fake Firestore rather than reading them, because every claim here is about
which rows refuse and what a press actually writes. 22 checks, 16 of 16 sabotages
red-checked, admin.html byte-for-byte after every one.

⭐ **NOTHING ABOUT A CUSTOMER IS LOST WITHOUT A COPY BEING KEPT (2026-09-23, [[ARCH-01]]).**
Addie: *"any person who gets deleted by the trash bin or delete costumer or say no through
quotes or RSVP should be archived."* Asked which way for the RSVP case, she chose to **keep
them and add a copy** — they stay a customer, their money is untouched, and a snapshot goes
to the Archive.

⭐ **TWO OF THE FOUR DOORS SHE NAMED WERE ALREADY SHUT**, and saying so is what keeps the
other two in proportion. The quote trash can archives to Closed → Archived rather than
destroying the card; a quote the customer declines archives its own card; and Delete Customer
has written `archivedCustomers` since 2026-08-20.

⛔ **WHAT HAD NO COPY ANYWHERE WAS Delete All Customers.** That button wiped the whole book
— every address, phone, price and colour — and it is the one delete that cannot be undone a
record at a time, which is why the absence cost the most there. It now archives each record
**before** it destroys anything, and a refused archive stops that record's delete: a customer
still on file is a nuisance, a customer gone with no copy is unrecoverable.

⛔ **AND AN RSVP NO LEFT NOTHING, THROUGH EITHER DOOR.** `archiveCustomerSnapshot` in
admin.html and `archiveCustomerSnapshotServer` in functions/index.js take the copy. Two doors
because nearly every no arrives through the **link** — a browser-only rule would copy the
handful the office types in and none of the several hundred who answer their email, which is
the shape [[WH-34]] already records going wrong.

⛔ **ONE WRITER, BECAUSE ONE COLLECTION IS ONE SHAPE.** Four doors build that row through a
single function, the removal path included. `archRender` reads `customer` and
`whWatchArchivedPending` reads `recycled`; a second place building it is how the Archive
screen starts showing two shapes and the warehouse queue starts missing people.

⛔ **`recycled` IS WRITTEN ONLY WHEN THE CALLER SAYS SO, AND THE ABSENCE IS THE POINT.**
That queue asks `where('recycled','==',false)`, and Firestore cannot match an absent field —
so a snapshot simply is not in it. That is what lets an RSVP no take a copy without sending
somebody to the same house twice (the live record already carries `needsLightRecycle`), and
what keeps Delete All Customers behaving exactly as it always has rather than posting ~962
rows to a queue nobody asked to fill. Writing `recycled: true` instead would be a claim that
somebody collected their lights, which nobody did.

⚠ **AND THE ARCHIVE ROW STOPPED SAYING "Removed" ABOUT SOMEBODY WHO IS STILL A CUSTOMER.**
`stillACustomer` decides the word — "Copy kept" or "Removed". A screen somebody searches for
a lost record is the last place that may be wrong about what it is holding.

⚠ **ON THE TRANSITION ONLY, ON BOTH DOORS**, sharing the referral clawback's own condition.
Re-opening the link, or re-saving the record, would otherwise replace the snapshot with a
later one every time — and the whole value of a snapshot is that it is what they looked like
when they answered. **Back Next Year takes no copy**: that customer has not cancelled, they
are on the books for the season after, and filing one under "said no" would put a decision in
the Archive that nobody made.

⚠ **THREE EXISTING CHECKS IN SUITE 88 FAILED ON CORRECT CODE and were repointed, not
weakened.** They tested the literal `setDoc(doc(db, 'archivedCustomers', item.id), {` — that
is, where the write happened to SIT — so they went red the moment four doors started sharing
one writer. §7's slow fuse, and the answer is the same as every other time: the suite RUNS
the writer now and asserts what must be true of the row, with each door's wiring asserted
separately (delete the call and the behavioural checks all stay green while nothing is
archived at all).

⛔ **AND THE RED-CHECK HARNESS ITSELF WAS THE FIRST THING THAT HAD TO BE FIXED.** It drove
the suite through `execSync` with `stdio:'pipe'` and the default 1 MB buffer; run-all.js
prints about 2.4 MB, so **every run threw `ENOBUFS` and was scored as a catch** — a harness
that reported a catch it never got, which is worse than none because it reads as coverage.
Pass `maxBuffer` or write the output to a file. With it fixed, three real misses appeared at
once: the office's own RSVP-no door had no check at all, nothing looked at the word on the
Archive row, and the server-copy check passed on a copy carrying the name alone. 15 of 15
after those were written.

⭐ **AND THE SERVER OBEYS THE SAME RULE NOW (2026-09-21, [[MSG-31]]).**
Addie: *"No messages coming from members or member portal changes should be going to admin
inbox. There shouldn't even be duplicated emails in the admin inbox."*

⛔ **EVERYTHING ABOVE THIS LINE WAS ABOUT THE BROWSER, WHICH IS WHY SHE WAS STILL READING
THEM.** [[MSG-30]] made the Gmail the destination for the twelve member-MESSAGE paths in
index.html. `functions/index.js` went on writing its own rows unconditionally from five
member PORTAL ACTIONS — a colour change made after the route was built, a rejoin after
recycling, an RSVP no or back next year, a declined re-quote and a declined add-on — none
of which that change could reach. The rule was half-applied and the half nobody could see
from index.html was the half still filling her Inbox.

⛔ **AND THE COLOUR CHANGE WAS THE LITERAL DUPLICATE.** The browser emails and writes a row
only when that send fails; the server wrote one every time. One member action, two rows, in
different words — which is why deleting either side on its own would have been the wrong
fix. `tellOfficeServer` is the server's `tellOffice`: it sends, and writes the Inbox row
**only if that send did not go**, carrying the same `alertFailed` / `alertFailReason` marker
so a row that does appear says why it is there.

⚠ **EACH NOTICE REPORTS ITSELF AND NEVER GUESSES ABOUT THE OTHER SIDE.** The server cannot
know whether the browser's email went. Two notices about one event are two emails in the
Gmail, which is where she asked for them; what she asked to stop is rows appearing in the
Inbox that nobody chose.

⚠ **IT NEEDS THE PRIVATE KEY, unlike the browser.** EmailJS refuses a non-browser origin
without `accessToken`, so a send that 200s in a page and 403s here would fall back to the
Inbox for ever while looking exactly like the feature working. It is held to the same three
keys every other server send in that file already checks.

⛔ **THE BROWSER'S OWN `Quote Declined` REPORT IS KEPT, AND IT IS NOT A DUPLICATE.**
`declineAsksAboutLastYear` returns *before* its notice when the decliner is not a customer
of ours, so for a plain quote — somebody who was never converted — that browser note is
the only report there is. Removing it to stop a double-up for members would silence every
non-member decline. ⚠ **The cost is named rather than fixed by deleting a notice**: an
existing member who declines produces two Gmail emails carrying different facts, and no
Inbox row either way.

⛔ **AND THE DECLINE REASON WOULD HAVE GONE MISSING IN SILENCE.** [[RS-60]] carries the
reason by PATCHING the decline row, and that row now only exists on the day the Gmail
refused the send — so on an ordinary day the patch loop finds nothing, does nothing, and
nothing could notice, because an empty result set is a successful query. The reason is
emailed on its own when there was nothing to file it under, and only then; with a row
present the patch already carries it and mailing as well would be the double-up pointed the
other way. ⚠ **And only for an answer that is actually a decline** — the patch loop's
query is scoped to the two decline topics, so that guard had to be restated at the new send
or a call carrying `response: 'yes'` plus a reason would mail the office about somebody who
said yes.

⚠ **FIVE SERVER NOTICES STAY DIRECT, AND THEY ARE NAMED RATHER THAN COUNTED**: Payment
With No Bill, Referral Taken Back, Maybe Next Year — New Record, Nightly Billing Needs You,
Cannot Be Billed. None is a member telling us something; they are about us. [[MSG-17]]'s
line still holds — system notices email nobody — and making the nightly billing notice
conditional on the mail service would silence the one notice that exists *because* money did
not move.

⚠ **`tryFirestore` COULD NOT BE LEFT WRAPPED AROUND THE TWO DECLINES.** It reports a
failure by catching a THROW, and `tellOfficeServer` is written never to throw — so wrapped
in it `noted.ok` would have come back true on every call and the add-on decline's "nobody
has been told the extra is off" warning, the one that file calls the more important of the
two, would have been permanently dead with the code still looking right. Both read the
verdict the helper RETURNS now, and the question they ask is whether BOTH channels failed.

⚠ **THREE CENSUS GATES FIRED, EACH CORRECTLY, AND EACH WAS REPOINTED RATHER THAN
LOOSENED.** run-all's `AFTER_THE_WRITE` census wanted the new await named (and its
`db.collection` entry has been REPLACED rather than deleted — there is no direct Firestore
write left after the answer now, and a site leaving is as interesting as one arriving); the
portalRsvp, Suite 137 and Suite 138 sandboxes each died on a bare `tellOfficeServer is not
defined` and lift the real helper, never a stub, because a stub decides the very thing under
test; and `message-fallback.test.js`'s server-side count read `>= 8`, a FLOOR, so it would
have passed at twelve, ten or nine alike — it was the number going DOWN that finally failed
it, and it is an exact census naming all five survivors now.

⚠ **THE GATES RUN IT, THEY DO NOT READ IT.** Every word of every notice is unchanged; what
moved is WHICH of the two channels carries it, which no source scan can see. Suites 117, 137
and 138 and the portalRsvp harness each drive the real helper against a fake mail service
that can be switched on, off, or made to refuse — opt-in, so every fixture written before
this still takes the fallback and reads exactly as it did. 14 of 14 sabotages red-checked.

⭐ **WHERE A MESSAGE CAN BE FILED — ONE ANSWER** (2026-09-11, [[MSG-20]]). Addie: *"I still
can't drag and drop emails."*

- ⭐ **The drag was never broken.** Measured by RUNNING the real sidebar renderer against an
  ordinary season: **thirty rows drawn, none of them droppable.** Only a section or subtab she
  filled by hand takes a message; the five built-ins are saved filters, so a message dropped
  on one could not stay there. That exclusion is right and is kept.
- ⛔ **The other two ways of filing were reading a different list.** `populateMoveToSelect`
  and the right-click menu both walked `messageFolders` — the collection [[MSG-12]] emptied —
  so a folder she had just made was a drop target and in **neither menu**. Three routes to one
  place, two answering from a list nobody writes to any more.
- ⭐ **`msgFileableFolders` is the one answer**: Inbox first (it is not a folder document, and
  leaving it out makes filing a one-way trip), then her own folders, then any legacy name not
  already listed, never twice. The legacy names are kept — anything already filed would
  otherwise be reachable by search alone.
- ⭐ **And a drag now shows where it can land.** The nav takes a class for the duration and the
  CSS outlines whatever carries `data-commdrop`, so which rows accept a drop is stated once.
  When nothing can take one, the sidebar **says so** and names the way out — "nothing should
  fail quietly", applied to a gesture.
- ⚠ **One existing check was repointed, not weakened.** S273 matched the literal
  `<option value="Inbox">` — where that option happened to sit — so it failed on correct code
  the moment the list moved behind a name. It RUNS the rule now. 6 sabotages red-checked.
- ⚠ **`flatFolderList` no longer has a caller** and is left in place with a note saying so:
  `buildFolderTree` under it feeds `renderFolderNode` / `folderRowHtml`, which run-all still
  RUNS. Do not wire it back into a menu — that would be the second list all over again.

⛔ **The folders are gone** ([[MSG-12]], the same day). Once the system was in, Addie asked
*"can we just get rid of your folders altogether if the system is made?"* — and they had
become a second way of saying the same thing: every one of the eight the app created maps
onto a category she now has, and the error folders onto the System Errors section.

⚠ **Nothing was written to the database to take it away.** The `folder` field survives on
every record and is still read — `msgTypeOf` uses `folder === 'System'` to recognise
notices written before the topic list existed, so a season of old notices is still
classified correctly. The UI stopped offering folders; the data is untouched. That is what
makes it reversible.

⚠ **What is genuinely lost is hand-filing** — a folder she invented for her own purpose,
and `filedByHand` pinning a message to it. Categories are a fixed list and cannot reproduce
that. Fifteen checks were removed alongside the code they drove, with the reasoning kept in
run-all.js, so nobody restores them thinking a regression happened.

⛔ **And the three tabs across the top are gone** ([[MSG-13]]): *"we don't need a seperate
tab for this and completley get rid of employee messages."* Customer and System were tabs
across the top while the nav has them as sections down the side — the same choice offered
twice. ⚠ **Employee messages leaves an orphan, and it is said out loud rather than left to
be found**: `employee.html` still writes `employeeNotes` in two places and admin was the
only reader. It is acceptable only because the crew portal is not in use this season; if it
comes back, either stop that write or fold the notes in as an ordinary message type.

⛔ **Derived, never migrated.** Every classification is computed from what the record
already carries — `topic`, `folder`, `read`, `responded` — so it is right for a season of
messages already written, and there is nothing to undo if a rule turns out wrong. Only what
a *person* decides is stored: a status she sets, a priority she raises, a tag she adds.

| | |
|---|---|
| **Type** | `member` (somebody asking for something), `system` (the app reporting activity), `error` (something broke). Icon **and** word on every chip — *"Do not rely only on color"* |
| **Category** | tags, not folders, and a message may carry several. Her own example — *"red and green … and move my installation to November 20"* — comes out **Lights / Colors + Scheduling**, which no folder could hold twice |
| **Status** | Unread → Needs Reply → Waiting on Member → In Progress → Resolved → Archived |
| **Priority** | Urgent / High / Normal / Low. Nothing is urgent unless it broke something or she said so — *"Do not make every message feel urgent"* |
| **Severity** | errors only: Critical / Warning / Needs Review / Resolved |

⚠ **`responded` means Resolved, not Waiting.** That button has always meant *dealt with*;
reading it the other way would relabel every message she has ever ticked. **Waiting on
Member** is a new answer she sets herself, so it is stored and never inferred.

⚠ **A system notice never reads as Needs Reply.** Route notices outnumber real questions
hundreds to one, and burying the queue is the complaint this whole thing exists to fix —
the same argument the unread badge was fixed under in August.

⚠ **One rule, `commRowMatches`, decides both the list and every count beside every tab.**
Two implementations is how a tab says 5 and shows 4, which this Inbox has already done once.

The summary strip along the top is all buttons: *"Clicking '5 Need Reply' immediately
filters the inbox to those five."* Beside it sits **System Health**, which reads unresolved
errors rather than unread ones — "All systems operational" while two critical errors sat
there having been clicked once would be the panel lying.

*Where it's proved*: `comm-centre.test.js` (`npm run test:comm`) RUNS the classifier over
real message shapes, including her worked example, rather than matching its source.

**The sidebar is yours to shape** ([[MSG-15]], 2026-09-09). Addie: *"for inbox I have no way
of adding anything deleting anything or adding a whole new section with subtabs? Can we get
that added so I can make it like this?"* **＋ New section** at the bottom of the sidebar
builds one: a name, an icon, what belongs in it, and as many subtabs as you like — the same
shape as Member Messages and its five.

⭐ **THE RSVP NOs HAVE THEIR OWN SECTION** ([[RS-59]], 2026-09-11). Addie: *"can we have no
emails be there own section and it will go in the folder with the response they choose"*, then
*"I mean No RSVPs."*

⛔ **Nothing was written to the Inbox at all when somebody declined.** `portalRsvp` recorded the
answer, pulled them off every upcoming route, queued their lights for recycling and took their
referral back — and the one list the office reads every morning said nothing. A customer saying
no is the most consequential answer in the season and it was the quietest thing that could
happen, so the note had to be invented before a section could hold one.

**The topic IS the folder**, which is her rule said literally: **RSVP — Not This Year** and
**RSVP — Back Next Year**, two topics rather than one with a field, because the two are
different decisions — one queues a recycle and puts their customer number back in the pool, the
other keeps them on the books for the season after — and the two notes say different things
about what happens next. ⚠ **They are system notices, never member messages**: on a send of
~960 they outnumber real questions, and read as member mail they bury the reply queue.
⚠ **Raised on the transition only**, so re-opening the link does not fill the folder with
duplicates, and **best effort**, so a failed note never undoes an answer already recorded.
⛔ **The office's own "no" raises nothing**, deliberately — somebody in admin setting a customer
to No already knows, and a note telling them what they just typed is noise.

⭐ **AND A FOLDER PER REASON** ([[RS-60]], the same day). This line used to read *"an RSVP
decline has no optional reason picker — it is a single button"*, which is what she was told, and
her answer was *"okay i need it to be optional choice"*, then *"Should be Moved, Finances, etc."*
The section now carries a tab per reason under the two answer tabs, built from the shared
`RSVP_DECLINE_REASONS` list rather than typed out, so the folders cannot drift from what the
customer is offered or from what the server files them under.

⚠ **The `why:` tab reads the reason off the MESSAGE**, never off the customer record — the same
rule as the two answer tabs. A message is what somebody said on a day; re-deriving it from the
record would shuffle old notes between folders every time a customer changed their mind.
⚠ **A decline with no reason is in no reason folder and still in its answer folder** — the
reason is optional, so that is the ordinary case, and treating a blank as a match would put
every silent decline into whichever folder sorts first.
⚠ **And a reason never drags a note out of its answer.** What they said and why are different
questions, so a Moved back-next-year is in **Back Next Year** and in **Moved**, never in Not
This Year.

⭐ **AND THEN SHE NAMED THE WHOLE THING** ([[MSG-19]], 2026-09-11). Addie, across five
messages: *"on inbox we need to be able to add a folder to each section not just a new
section"*; *"in what type does this belong to we should have a spot for nothing so we can just
move emails into it for my completed folder"*; *"I also don't like the filters you set for me
we can just put everything in inbox and we can choose what section they go in from there. Then
put them in completed afterward. In other words I can choose what all sections are called and
all folders are called"*; *"And I need to be able to put emails in the folders as well like
drag and drop."*

⛔ **This paragraph used to read "a section is a saved filter, not a folder — nothing is moved
into a section",** and that was [[MSG-15]], which was also hers. She reversed it, so the newer
answer is the one the app follows (R-024) and the old row is marked Superseded rather than
deleted. **What it was protecting is still protected**, and this is the part to keep: a view
she fills by hand asks the MESSAGE which folder it is in — the same `folder` / `filedByHand`
pair the drag, the right-click and Move to… have always written — so no section holds a list
of its own, two views can never disagree about one message, and deleting one strands nothing.

**Every view now answers one question first: what goes in here?** Either *Nothing — I move
messages in myself*, which makes it a folder, or *anything matching the ticks below*, which is
the filter as it was. **A new section and a new folder both start on the hand-filled answer.**

**The Inbox is the pile nobody has filed yet.** Move something and it leaves — otherwise the
Inbox never shrinks and the filing buys nothing. ⚠ **Hand filing only**: a cancellation
request files itself into Cancellations off its topic with nobody having touched it, and those
stay in the Inbox, because they are unfiled work that happens to have a home.

⚠ **Nothing can become unreachable.** Any folder holding filed mail that no section points at —
including everything filed before any of this existed — is listed under **Your folders** at the
bottom of the sidebar, and can be opened and dropped into. **Deleting a hand-filled section
puts its messages back in the Inbox first**, and says how many.

**Every section is editable, the four built-ins included** — rename it, change its icon, add as
many folders as you like. ⛔ **But not redefined**: what lands in one of the four to begin with
is code and every dashboard tile counts it, so the editor says so rather than offering a
control that would break those tiles. They can still be hidden, never deleted.

**The folder she names IS the message folder** — a real `messageFolders` document is created
with it, so Move to…, the right-click menu and a drag all know the same names.

**What a by-rule filter is made of:** message type, category, status, priority, and optionally
words that must appear. Nothing ticked in a row means *any*; ticks in different rows must **all**
match. A subtab **narrows** its section and can never reach outside it, so a Payments subtab
under a Member section shows member payment questions, never system payment notices.

**Every filter shows a live count while you build it**, so you can see what a tab will hold
before saving. Nothing is written until **Save** — Cancel leaves everything as it was.

**The four built-in sections can be hidden, not deleted.** They are the spine the dashboard
tiles are built on, so deleting one would leave those tiles pointing at nothing. Hidden ones
are listed at the bottom of the sidebar with a one-click way back. ⚠ Since [[MSG-19]] they
also carry the pencil, for renaming and for adding folders — hiding is what "deleting" means
for a list she did not make.

⚠ Sections live in `settings/commSections`, one small document. If two people edit sections
at the same moment, the last save wins — they change rarely enough that this is the right
trade, and it is the same one the scheduling settings already make.

**Every light change is charged $30, whichever screen it was typed into** ([[MON-78]],
2026-09-11). Addie: *"anyone that does a light change or ends up in warehouse because of a
light change besides requotes and quotes will need to be charged 30 dollars unless waived"*,
then *"Yes either light change made in member portal or in costumer admin portal."*

⛔ **The office had two doors onto one change and only one of them charged.** Edit Customer
asks and charges; the **All Customers row panel**, which has its own lights picker, queued the
warehouse colour change and wrote the new colours to the record and to the invoice — and
charged nothing. So what a customer paid depended on which box somebody happened to type into,
and neither they nor their bill can tell the difference. It also never stamped
`lightsChangedAt` or `lightsChangedVia`, so a change made there was invisible to the fee path,
to the workbook's Color Changes tab and to the warehouse's build badge as well.

It now asks first — **charge, waive, or cancel the whole save** — reads the free window and
the sent bill off the record rather than assuming neither, and asks `houseLightsText` what
they had (both colour fields, per [[WH-28]] below). ⚠ **The 48-hour free window is untouched**:
a change inside it is still free. ⚠ **Re-quotes and new quotes are still exempt** — that is her
*"besides requotes and quotes"*, and a first-time colour was never a change anyway.

⚠ **One fee writer, not a third copy.** `addLightChangeFeeToInvoice` and
`lightChangeCarryoverUpdates` are shared by both doors: two copies of a money write is how one
screen starts charging what another does not.

**Why some light changes never showed a $30 fee** ([[WH-28]], 2026-09-10). Addie: *"there are
member that did light changes but are not showing 30 dollar fee on there account."*

A house's colours live in **two** fields. The master-sheet sync only fills `lightsDescription`
when a colour *repeats* (an alternating pattern, where the order matters); an ordinary house
keeps its colours in `lightColors` and its description is empty. The fee was reading the
description alone — so those houses looked as though they had **no colours at all**, and the
rule that filling colours in for the first time is free (correctly) charged nothing. In
practice that was most of the imported book.

⭐ **The portal picker had the same hole, and that is the half that made it unfair.** It filled
from the description alone too, so a customer who already had colours opened the page with
**nothing selected**, picked some, was warned about $30 — and then was not charged. The
warning and the charge disagreed. Fixing the money without fixing the picker would have
charged people for filling in what looked like a blank.

⚠ The rule that decides the fee was never wrong, and the parity test between the office and
the server copies has been passing correctly the whole time. What was wrong is what the caller
handed it. `houseLightsText` is the one answer to *"what colours does this house have"*, and
the fee is the sixth reader brought to it.

⭐ **AND EDIT CUSTOMER WAS THE SEVENTH** (2026-09-17, [[WH-39]]). Addie: *"When someone makes a
change in member portal for lights it should automatically change/add lights in costumers."*
`portalSave` writes `lightsDescription` and nothing else — `lightColors` is not in that
section's write list, and there is no colour parser on the server to fill it — so after a
member picks new colours the record holds the **new** ones in the description and the **old**
ones in the list. Edit Customer read the list first and ticked last year's colours.

⛔ **The description was never lost, which is why nothing went red.** The warehouse, the fee
and both printed sheets ask `houseLightsText` and have had the new colours the whole time.
Only this screen disagreed — and it is the one screen that could have put it right, so the
person being shown the wrong answer was the only person able to correct it.

⚠ **No second writer was added.** `lightColors` comes back into step on the next office save,
which writes both fields from the ticks — and the ticks are now right. Filling it on the
server would mean a colour parser living in two places, which is a parity pair this repo
already pays for twice.

**And how they asked to be reached** ([[MSG-16]], 2026-09-10). Addie: *"we can no longer see how
someone prefers to be contacted."* It had not been removed — it was sitting in the small grey
line with the date, which is the line that stopped carrying anything you needed once the phone
and email moved up. It is now **on the contact line**, against the detail it is about:
*Text them* beside the number, *Email them* beside the address.

⚠ Call and text are shown as **different instructions**, never as a highlight on the same
number — ringing somebody who asked to be texted is the whole thing this prevents. Anything
that isn't one of the three is shown **exactly as written** rather than guessed at.

⚠ **If they asked for something we do not have** — an email preference with no email on file —
the row says so in red. That used to be invisible: it looked like an ordinary row with a phone
number on it and nothing saying they had not wanted it used.

⭐ **The phone and email are plain text with a Copy button, not links** — Addie: *"I want to be
able to copy and paste phone number and email but not a link."* This reverses half of
[[MSG-14]], which made them `tel:`/`mailto:`; the older reasoning was sound (on a phone a link
is one press) but it cost the thing she actually does, because dragging to select inside a link
follows the link instead. **Copy takes exactly what is on screen** — the number with its
punctuation and extension, the address as typed. If the browser refuses to copy, it says so
and tells you to select and press Ctrl+C; it never just does nothing.

**How to reach them** ([[MSG-14]], 2026-09-09). Addie: *"on inbox can you show email and
phone number under name so I can communicate with them?"* The phone and the email now sit on
their **own line directly under the name**, as a `tel:` link and a `mailto:` link she can
press.

They were on the row before this, which is not the same thing: both were buried in the small
grey meta line, run together with *"Prefers text"* and the date — so the one thing on the row
she has to act on was set in the same type as the one thing she never needs. That line now
holds only the preference and the date.

⭐ **And the message is not the only place it looks.** A message carries whatever the sender
typed, so a portal-raised one often has a phone and no email, and a Member Error has neither
— the row above had just learned to *name* those customers and still gave her no way to ring
them. If a detail is missing, it is filled in from the customer record, found by phone, by
email, or by the same portal-token match as [[MSG-10]].

⚠ **A detail that matches two people resolves to nobody.** Seventeen phone numbers in the
real book are shared and fourteen of those are two genuinely different households; a shared
email is as ordinary. Giving her the wrong person's address on a screen whose whole purpose
is writing to them is worse than giving her none — so an ambiguous match is refused, and
whatever the message itself carried is still shown.

⚠ **What they typed always wins.** The record only ever fills a gap, because somebody
writing in from a new address wants the reply there. Anything taken from the record is
labelled *from their record*, so she can tell their own answer from one worked out on their
behalf.

⚠ **A System notice gets no contact line at all** — there is no customer behind a route
sweep. On a member row that genuinely has nothing, the line *says* so; blank would read as
nothing-to-do-here on a message somebody is waiting on.

⚠ **If a number looks wrong, check for an extension.** A number typed as *"(801) 555-0999
ext 4"* used to become `tel:+180155509994` — eleven digits, dials perfectly, reaches a
stranger. The link now stops at the first letter, and a number too short to ring is shown
without being made a link at all.

**Who hit it** ([[MSG-10]], 2026-09-09). Addie, reading a folder in which one row was named
and the rest were blank: *"we need to know who hit an error so you need to show me who hit
that error."* Three different things were happening in those rows, and only the first was
what it looked like:

* **Signed in through the portal** — already named, and always was. A failure inside the
  account knows exactly whose account it is.
* **Signed in the ordinary way** (phone and surname) — was blank, and should never have
  been. The reporter read `currentJobAddressData`, which only the token route fills; every
  other reader in that file asks for `currentJobAddressData || currentLookupRecord`. It
  does now too.
* **An RSVP link that failed before sign-in** — genuinely had nobody to name, and these are
  the rows that matter most, because to that customer it looks like they already answered.
  The link carries their own token and the report already wrote its **last six characters**
  down; the office holds `portalToken` on every customer, so the Inbox now matches the two
  and prints the name, marked *"matched by their link"* so it is never mistaken for one the
  page reported.
  ⭐ **And a link that matches nobody is looked up among the deleted** (2026-09-25). A portal
  link stops working when its customer is deleted or merged away, so the Inbox reads
  `archivedCustomers` once, when a row needs it, and names them: *"this link belonged to Jane
  Doe #512, who has since been deleted"*. Two deleted matches name neither.

⚠ **It reads the rows already filed**, not just new ones — those carry the tail only inside
the page address as prose, and they are the rows she was looking at. New reports also write
`tokenTail`/`tokenKind` as fields. ⚠ **Two candidates names neither**, because naming the
wrong customer on a report about a failure is worse than naming none. ⚠ **A `quoteToken` is
never resolved against the customer list** — same shape, different collection. ⚠ **And the
whole token is still never written down**; this widens what the office can see, not what is
stored.

⛔ **An empty customer list is "not loaded yet", never "nobody matches"** (2026-09-18). The
red error badge is filled from the stored errors the moment `messages` lands, and the
customers arrive on their own listener a moment later — so the copied error log said *"no
customer matches this link"* on every RSVP row. Checked against the live book and EmailJS
history the same day: **all nine tokens matched a real customer, and every one of those
customers already has their answer on file** (the retries in `callPortalRsvp` got them
through). `msgErrorWhoIs` now returns nothing while the list is empty, and
`errBadgeSeedFromStored` holds the stored rows back until `loadJobAddresses` has its first
snapshot (`errBadgeWaitingForCustomers`), because the seed is frozen text and is only ever
taken once. A book that really is empty still gets its rows — the listener forces the seed.
`error-inbox.test.js` runs both halves; 5 sabotages red-checked.

⚠ **Both sides stop themselves.** Each dedupes on a fingerprint with the numbers stripped
out, so 900 failed rows are one fault rather than 900. The member side stops after three
per visit; the admin side after five per session, and stays quiet about a fault already
written down in the last twelve hours. Without that last one a fault that fires on every
page load posts a fresh row every time the tab is opened — which is how a folder becomes
one nobody opens.

⚠ **A portal token is never written down in full.** The address the customer was on is the
most useful line in the report and it carries theirs. `messages` is staff-read-only but
publicly *creatable* — that is how the contact form works with no login — so the token is
cut to its last six characters: enough to match a record, useless to anybody who finds it.

⚠ **It is a best effort, by construction.** The report is itself a Firestore write, so the
one failure it can never carry is the network being down altogether. That is not a hole to
plug; it is why the customer is still shown a phone number.

⚠ **The Firestore reconnection line is deliberately not reported.** `Fetch failed` on the
long-poll channel is normal noise (§7 of CLAUDE.md), it arrives in bursts, and left in it
would fill the folder on a flaky connection.

⚠ **Neither is "…because the client is offline"** (added 2026-09-18). Firestore says that
when a READ runs while the computer has no connection. It landed twice as "could not read
nightly billing health", once on 9/16 and once on 9/17, and the ten-minute tick re-reads it
anyway. Writes queue while offline, so this cannot hide a lost save.

⭐ **An "Unhandled promise" row now names where it started** (2026-09-18). It adds
`at <function> admin.html:<line>` from the first stack frame in our own files
(`rejectionWhere`). "Missing or insufficient permissions" kept arriving with Addie
signed in and nothing to say which read, and every read in the file checks out against
the rules. The next copy points at the caller instead of being guessed at.

⭐ **And the cause of those rows was found the same day: it ran before anyone signed in.**
The payment-import folder read and its `paymentImports` listener were bare top-level lines,
so they ran on the LOGIN SCREEN. There the read was refused and nothing caught it, and the
listener was refused and stayed dead for the session. Both start from `initData` now
(`startPaymentImports`), after sign-in. ⚠ **The rows said Addie was signed in because the
reporter used to read the name when it WROTE the row**, and rows caught before messages load
are held until after sign-in. It records who was signed in when the error was CAUGHT now, so
a login-screen fault reads "Signed in as: nobody", which is the truth.

*Gated by* `error-inbox.test.js` (`npm run test:errors`), which runs both reporters against
a fake Firestore rather than reading their source; 16 sabotages red-checked.

⛔ **BUT `rejectionWhere` CANNOT ANSWER A FIRESTORE DENIAL, AND THAT WAS MEASURED**
(2026-09-24). Run in node both ways: an error THROWN in our own async chain does carry
`at async ourFunction` frames — which is the shape the two fixtures in
`error-inbox.test.js` are written in — but a Firestore permission denial is not thrown by
us. The SDK CONSTRUCTS it in the network callback that reads the server’s answer, and a
stack is captured where the Error is built, so the whole thing is `gstatic` and there is no
frame of ours to find. **Awaiting the call does not change it**: the rejection is detached
from the caller either way. So that helper returns `''` for this error class by
construction — which is exactly what the 9/18 row shows, and why the check sitting next to
those fixtures (*a stack with none of our frames adds nothing*) is the one describing real
life.
⚠ **SO THE FIXTURES PROVE THE PARSER, NOT THE FEATURE.** They are hand-written stacks that
contain our frames — the vacuous-fixture trap this repo names in a dozen places. They are
left in place, because the parser is still right for errors that DO carry frames; what must
not happen is reading that suite as evidence that the next permissions row will be
traceable. It will not be.
⭐ **WHAT WOULD ACTUALLY NAME IT** is a breadcrumb taken at CALL time, where the caller is
still on the stack: the collection and operation recorded as each read or write starts, and
the last few appended when a denial arrives with no frame. That is the `onSnapshot as
onSnapshotRaw` trick applied to the doc-level calls. Written down rather than built, because
it is a change to the import block of a 2.6MB file and deserves its own change.

⚠ **AND THE SHORTLIST IS ALREADY NARROW.** For a signed-in user every rule in
`firestore.rules` answers `request.auth != null` and allows it. The only ones that can still
refuse are `adminUserPrefs/{uid}` (the uid must match), a `messages` create over 5,000
characters or claiming `read`/`responded`, a `quotes` create carrying a price or an approval,
and a write to the three Cloud-Function-owned collections. Every `messages` and `quotes`
create in `admin.html` is inside a try/catch, so none can surface as an UNHANDLED rejection —
which leaves a floating write, and **`savePrefs` was the only floating write in the file a
signed-in person could be refused**. It has a catch now, a signed-out guard, and
`projUserPrefsUid` is cleared on sign-out instead of outliving the session and pointing at
whoever just left. ⛔ **That is one candidate ruled out, not a claim to have found the bug** —
which is why the fault still carries no `FIXED_ERRORS` entry and its five rows are still in
the badge.
⚠ **THE OTHER HALF OF THE ANSWER IS ABOVE AND IS EASY TO MISS**: the payment-import read
really was running on the login screen and really was fixed the same day. If no new row
appears after 2026-09-18, that WAS the whole of it and the entry can be written then. Until
a date passes with none, keeping the rows is the cautious direction and the one this list
is allowed to be wrong in.

⭐ **AND THE `Where:` LINE FINALLY SAYS SOMETHING** (2026-09-24). Every admin error ever
filed reads *Where: (the dashboard)* — and it was not that they all happened there. It was
`location.hash`, and **this page does not route on the hash**: `switchToAdminPanel` moves a
class and never touches the address bar, so the fallback was the only branch that could ever
run. `adminErrorWhereNow` reads the open panel instead. ⚠ It is the panel KEY, not the nav
label, which carries the badge count beside it — two reports of one fault would otherwise
read as different places depending on how much post had arrived. ⚠ And it changes no dedupe:
`errorKeyFor` is built from the error TEXT, never this line, so it cannot split one fault
into six rows or move a key out from under `FIXED_ERRORS`. Asserted, not assumed.

---

## 6. Customer Numbers

- **The bin cutoff** (320 ft — see §2) decides regular-series (1 bin) vs 5000-series (2 or more bins). Only two series exist, so the test is "more than one bin", not "exactly two".
- **Pool**: `availableCustomerNumbers`, one doc per free number, `{type, releasedAt, releasedFrom}`.
- **Assign**: lowest free pooled number of the right type wins; if the pool is empty, the next number above the current highest is used.
- **Retired numbers** ([[CN-05]], 2026-11-06): `CN_RETIRED_NUMBERS` in admin.html — 137, 376, 433, 514, 515, 646, 676, 980, 981, 982 — are never handed out by anything. The pool never offers one (`cnFreePool`), the next-new counter steps over them (`cnSkipRetired`, in `cnNextAvailable` and `cnAllocator`), Find Unused Numbers leaves them out, Add to Available Pool refuses them, and Add / Edit Customer refuse one typed in. A customer who already holds one keeps it. The panel lists them under "Never handed out". To retire another number, add it to that list (and Suite 134's copy of it).
- **Assigned is taken**: a number a customer holds is never offered from the pool, even if its pool entry is still there (`cnNumberIsHeld`, shadowed rather than deleted — see [[CN-01]]).
- **Release**: freeing a number (edit, removal, recycle) drops it back into the pool.
- **Bulk assign**: a paste-in tool that matches pasted names/streets/numbers against existing customers by normalized name/street and stamps the number on — it does not touch geocoding or addresses.

---

## 6a. Blueprint Maps — the drawing, photographed and printed small

**What it is for.** Crews draw a blueprint of each house by hand — the roofline, where the
runs go, the bulb counts. Those drawings lived on paper only, so a crew either carried the
original or worked from memory. This panel keeps the photograph on the house's own record
and prints any set of them **eight to a page**, small enough that a whole route fits in a
pocket.

**Where to find it.** Employee Tools → **Blueprint Maps**.

**The one idea, and everything follows from it.** There is no *add to print run* step. The
batch **is** whatever is currently filtered, minus what has been unchecked, at each map's
saved copy count. Filter, then print. If you ever find yourself building a list before you
can print it, something has been changed that should not have been.

**What is stored.** `blueprintMaps` — an array on the existing `jobAddresses` document, so
a customer with two properties has two sets and nothing new has to be joined to anything.
One to three entries per house, never dozens. Each entry carries:

| Field | What it is |
|---|---|
| `id` | Stable within the house. The print key, and what an update targets. |
| `label` | What this drawing is — "Front elevation", "Detached garage", "Back patio". |
| `url` | The Cloudinary address of the photograph. |
| `publicId` | Read back out of that URL, so a replacement can find the old image. |
| `copies` | How many copies this house normally needs. **This is the number the screen loads with, every time.** A three-crew house saved at 3 prints 3 without anybody setting it again. |
| `orientation` | `landscape` or `portrait`, detected from the photo on upload. Decides which grid a printed page uses. |
| `note` | Free text for the crew — ladder access, a tricky gable, what changed this year. |
| `updatedAt` / `updatedBy` | Set on every upload. |

⚠ **A house with no drawing still appears**, under the **No map yet** filter, with a prompt
instead of a picture — so what is outstanding can be seen rather than inferred from an
absence.

### Adding a drawing

**+ Add a map**, at the top of the panel, is the way in: press it, start typing a customer
name, pick them, and their drawing opens ready for a photograph. A house that already has
one goes straight into *Add another map*, so a second drawing is always named before it is
taken.

You can also just tap any card — a house with no drawing reads *No map on file yet — tap to
add a photo*. Both routes end at the same dialog.

⚠ **The panel opens filtered to "Has a map" ONLY once the book holds at least one drawing.**
That is worked out fresh each time rather than stored. It shipped on 2026-09-16 hard-wired
to *Has a map*, which on a book with no drawings hid every house — and since every route to
the upload dialog runs through a card, there was no way to add the first one at all. If the
grid is ever empty it now says why and carries two buttons: **Show everyone** and **Add a
map**.

### Pending maps

**Pending maps · N**, beside Add a map, is the worklist: houses that still owe a drawing.

A house is pending when it is a **new quote this year with no drawing**, or a **re-quote
they have said yes to** — whether or not it already has one. Returning customers with no
drawing are deliberately left out: nearly the whole book has never been photographed, and
listing all of them would bury the dozen houses somebody actually has to go and draw.

⭐ **A RE-QUOTE STAYS ON THE LIST EVEN WITH A DRAWING ON FILE** (2026-09-19, [[BPM-07]]).
Addie, asked directly: **include them.** A re-quote is most often a house that moved or
extended, so the drawing on file can describe a roofline that no longer exists — and until
this it was *silently absent*, with a confident-looking drawing on its card and nobody ever
sent to check it. ⚠ **The cost she accepted:** every price-only re-quote lands there too.
Nothing on the record can say whether an older drawing is still right, so the list asks for
a look rather than claiming the drawing is wrong — the card reads *Re-quoted — check this
map is still right* where the copies count would be.
⛔ **One row per house, not one per drawing.** Every other view is one card per map; here a
house holding three would be three rows AND would count three on the button, which is the
number you read to decide whether to open the panel at all.
⛔ **And nothing prints from the pending list**, so a pending card has no tick box and no
copies stepper even now that it can carry a drawing. Switch back to the print list and the
same card has both.

⚠ **A re-quote nobody has answered yet does NOT count.** It shipped on 2026-09-16 counting
any **open** re-quote, and Addie read the result straight away: *"I see Rachel Oslund is on
there and Ashley Wray but they are quotes and requotes"*, then set the rule — *"Once they
approve requote then we should have that come up to put in there map."* A house being
re-quoted right now may take the new price or may decline, and if they decline there is
nothing to draw. See [[BPM-04]].

⚠ **And it keeps counting after the office applies it.** Applying a re-quote **closes** the
quote, so the open-quote test stops finding it within the day. `requoteAppliedAt` on the
customer record is what the list reads from then on — without it the house would read
*Returning* and drop off at exactly the moment the drawing is owed. That stamp is never
cleared, so it is only honoured **for the current year**; otherwise the list would grow
until it covered everybody ever re-quoted.

⚠ **The number beside each filter option says what pressing it will show** — it answers to
the search box and to the other group, not to the whole book. It shipped on 2026-09-16 as a
plain census, so with *Has a map* ticked and a new quote not yet photographed the menu
offered *New quotes · 1* and the grid drew nothing. A nought there now means nought.

Inside the list the dropdown narrows it to **New quotes** or **Requotes**. Nothing else is
offered there: *Has a map* and *Returning customers* could each only ever empty it, and an
empty pending list reads as no work outstanding. The printing controls step out of the way
while it is up, because no row on it has anything to print.

⚠ **A re-quoted house that already has an older drawing is NOT pending.** Whether that
drawing is now stale is a judgement nothing on the record can make. See `docs/open-questions.md`
Q-035 item 8 — it is a named default, not an oversight.

**What is NOT stored.** The filter, the search box, the copy overrides and which maps have
been unchecked are all session-only. They are the batch, and a finished batch throws itself
away: when the print dialog closes, every override goes back to its saved count and every
unchecked map is selected again. The filter and the search box are deliberately left
alone, so the same route can be printed twice without re-filtering.

**The three tags on a card, and where each comes from.** Nothing new is stored for these —
they are read off the status each record already carries:

- **Requote** — there is an **open** re-quote against this house, **or** one was applied to
  it this year (`requoteAppliedAt`). A closed re-quote carrying no such stamp is history and
  leaves the house Returning, and so does one applied in an earlier year. ⚠ A quote is joined
  to a house by its `existingCustomerId` first; failing that, by phone **and** address
  together, never phone alone — 17 numbers in the real book are shared and 14 of those are a
  parent and a child at two houses. ⚠ The badge says the house **was** re-quoted; whether
  that re-quote has been agreed is a separate question, and only the Pending list asks it.
- **New quote** — `audienceNeverAsked`, the same union rule the RSVP audience and the New
  Hang badge already use (the $30 fee box **or** a closed, converted, non-re-quote quote
  from this calendar year). ⚠ Not the fee box alone: somebody who joined this year with the
  fee waived still joined this year. This page must never grow a third definition of "new".
- **Returning** — everything else, and what everything reads as while the quote list is
  still loading.

**The printed sheet.** Walk the filtered list in order; push each selected map once per
copy; chunk by the per-page setting. Nine maps at 8 per page is two pages, the second
holding one tile. Each tile is the drawing with a caption beneath it: the customer's name
on the left, and on the right the map's label when the house has several drawings,
otherwise the street. ⚠ **A page that is mostly portrait photographs is laid out four
across by two down** instead of two across by four, so portrait drawings are not cropped —
decided per page, because one route can hold both.

**If something is not working.**

| Symptom | Where to look |
|---|---|
| The grid is empty | Check the filter button — it opens on **Has a map**. "No maps match" means the filter, not the data; a failed read says so in its own words instead. |
| A customer is not in the name list | The list is every house in `jobAddresses`. If they are not there they are not a customer yet. |
| A re-quoted house is not on **Pending maps** | They have not approved it yet — that is the rule, not a fault ([[BPM-04]]). It appears once they approve, and stays until somebody draws it. Having an older drawing no longer takes it off ([[BPM-07]]). |
| A map prints the wrong number of times | The stepper is this session only. The number that survives is **Usual copies** in the detail dialog. |
| The count on the bar does not match the sheet | It should not be possible — both are built from the same queue. If it happens, `npm run test:blueprint` is the gate that should have caught it. |
| An upload fails | The dialog stays open and names the reason. A switched-off picture account reads the same here as it does on a quote. |
| Nav, buttons or page labels print | The print rules are scoped to `body.bpm-printing`, added just before the dialog opens and removed on `afterprint`. |

⚠ **Printer setup, checked once on the office printer**: headers and footers **off** (or
Chrome stamps the URL and the date on every sheet), scale at **100%** rather than "fit to
page", and background graphics **on**.

---

## 7. The three portals

### Public site + Member Portal (`index.html`)
- **Anonymous**: quote form, public content (reviews/gallery/hero images/FAQ/site content), general contact message.
  - ⭐ **On a computer screen the site is drawn about 15% smaller than it was** (2026-12-08). Addie: *"Main page feels a little close up."* Her laptop runs Windows at 150% scaling, so the home headline filled the screen. One `@media (min-width:901px)` block at the end of the main `<style>` tightens the header, buttons, hero, page headers and section spacing; phones are untouched and no wording or behaviour changed. If the site ever feels too big or too small again, that block is the one dial.
- **Signed in** (phone-or-email + last name, or a personalized token link): Payment (balance + tip + PayPal/Venmo), Information (name/phone/email/address/gate code), Light Colors (subject to the 48-hour fee window), Changes (RSVP + preferences), **Refer a Friend**, Contact, Cancel (requests cancellation).
  - ⭐ **The payment panel puts Venmo last** (2026-09-01). Card and PayPal are the visible options; Venmo sits inside a closed **Other payment options** dropdown, and the Venmo **QR code has been deleted** — it was a ~30KB image on every load that asked the customer to type the amount in themselves. The dropdown is a plain `<details>`, shut by default with no JavaScript, and re-shut on every render so a tip or an instalment cannot leave it hanging open.
  - ⭐ **A customer carrying last season's debt pays that first, and the bill shows the two apart.** Last year's balance gets **its own card above this season's**, each with its own subtotal — Addie: *"I need the unpaid last year to look more obvious but still nice and organized."* `paypalCreateOrder` charges the carried balance and nothing else while it is outstanding; once it is paid, the same button comes back offering this year's. `renderArrearsNotice` says so in words, because a button charging less than the balance above it reads as a mistake or a double charge. Proved on the real page by `test/arrears-portal.spec.js`.
    - ⚠ **The total above the button reads `portalPayableNow()`, not the whole balance.** It was `currentServiceDue = totalDue` and had never been repointed when the button started charging only the arrears — so the panel printed **Total Payment $1,146.00** directly above a button that would take **$200**. Addie saw it and reported it; the specs at the time proved the notice and the button and never looked at the total between them.
    - ⭐ **There is also a way to clear the whole account**, for somebody who does not want to pay in two goes.
    - ⚠ **A tip goes to the crew, not onto the bill.** `paypalCaptureOrder` used to call everything above the balance due a tip (`serviceAmount = min(captured, balanceDue)`), which was right while the button charged the whole bill and **wrong from the moment it stopped** — so while only last season was being charged, a tip landed on the bill instead of reaching the crew. Live from the day the split shipped, and invisible from the screen.
  - ⭐ **Moving house has its own button, and it applies nothing** (2026-09-10, QT-35). Addie: *"changing gate code or phone number should not notify us"*, and *"you should have to apply changes in order for it to go to requote."* The address box on **My Info** is still editable — that is how a typo or a missing apartment number gets fixed, and neither is a move — but **Moved house?** opens its own small form and calls `portalChangeAddress`.
    - ⚠ **What was wrong**: `portalSave`'s `info` section decided somebody had MOVED from nothing but the address STRING having changed, and wrote a re-quote state on **every** save of that tab (`address_changed` if the string differed, `needs_changes` otherwise). index.html raised the quote card itself in the same breath and emailed the office. So correcting a spelling produced a card somebody had to answer; correcting a phone number parked them in Needs Changes with no card at all, for ever. No comparison of two typed strings can tell a correction from a move — which is why this is a button.
    - ⭐ **The move is RECORDED, never applied.** It writes `pendingAddress`/`pendingCity`/`pendingZip`/`pendingMoveDate`/`pendingAddressAt` and leaves the live `address`, the town and the map pin exactly as they were. ⚠ **There is no geocoder on the server** and the **town is what a crew-day is grouped by**, so applying it there leaves the customer at the new house with the OLD house's pin, on the OLD town's day, with the new address already pushed onto a frozen route stop the crew is holding.
    - ⭐ **The office's own Save is the one writer.** Edit Customer shows a banner with both addresses and the move date; **Apply fills the boxes and writes nothing**, and pressing Save re-geocodes, raises the re-quote with `existingCustomerId` and re-syncs upcoming stops — the path that already does all three, rather than a second writer that would do one.
    - ⚠ **The badge is the half that was kept**: `seasonStatus: 'address_changed'` is the pill on the customer row and the filter the office works from, and it clears when the re-quote is answered (`QUOTE_RAISED_STATUSES`). ⭐ **And ONLY by the re-quote, as of 2026-09-11 (QT-37)** — see the bullet below. Written through `stampSeasonStatusServer`, not by hand — that helper exists because a stamp beside any ONE branch misses the others, and this is its fourth writer; it is also what puts the move on the customer's **history**, where `historySeasonWords` already reads `address_changed`.
    - ⚠ **The portal is told its request landed.** The live address stays the old one on purpose, so without a banner the tab looks like it lost the form and they send it again. Only `pendingAddress` and `pendingMoveDate` are on the read whitelist; the other three are deliberately not, because no line of the page looks at them (`portal-fields.test.js` is what said so).
    - ⚠ **And the request is retired by the save that grants it** — on the address having **changed**, not on it matching what the customer typed. The office routinely tidies a street name, and an exact test would leave the banner advertising a move already applied for the next person to apply twice: the sticky-field bug this repo shipped once as `maybeNextYear`.
    - Gated by `address-move.test.js`, which RUNS the callable against a fake Firestore and reads the update object back — the central claim is a NEGATIVE (no address, no town, no pin) and a source search cannot see one. 12 sabotages red-checked.
    - ⭐ **AND ANYONE MAY REPORT ONE, PAID UP OR NOT** (2026-09-10, QT-36). Addie: *"Yes anyone can report a move but when we requote the person that didn't pay for last year still can't be scheduled until they pay there balance."* So `portalChangeAddress` is **the one portal write deliberately NOT behind the arrears hold** — `portalSave` refuses every section but `cancel` while last season is unpaid, which makes this look like the door that forgot its guard. It is not; it is her exception, and it is asserted as code so a "tidy-up" goes red.
      - ⚠ **THE HOLD IS ON BEING SCHEDULED, NOT ON TELLING US**, and that is the whole reconciliation with Dax's *"before anything goes into the system"*: a pending address grants nothing. `houseOwesFromLastSeason` inside `isOutForSeason` — tested AHEAD of the rsvpStatus and Confirmed branches — keeps a debtor off the routes, out of the build queue and off the schedule even after the office applies the move, re-quotes them, and they APPROVE it. `placeUnscheduledOnNextDay` refuses anybody it holds, so the `needsDayAssignedAt` a yes stamps does not place them either.
      - ⚠ **NOTHING WAS BUILT FOR THAT SECOND HALF** — it was already true and already pinned. `arrears-hold.test.js` §4d runs the real `seasonYesUpdates` into the real `isOutForSeason` for the email-approval path, which is the same `quoteRespond` route a move re-quote takes. Verified before writing anything rather than assumed.
    - ⭐ **AND NOTHING BUT THE RE-QUOTE MAY CLEAR THE BADGE** (2026-09-11, QT-37). Addie, shown the drift and asked whether to tighten it: *"go ahead."* Three places used to clear a quote-raised `seasonStatus` back to `confirmed` — an **add-on refusal**, a **same-as-last-year refusal**, and the office **deleting a re-quote** — on the argument, written into `QUOTE_RAISED_STATUSES`' own note, that anything sitting there was put there by THIS quote. That was true when it was written and is still true of `needs_changes`; the move door made it a **second writer of `address_changed`**, answered only when the office applies the move, and all three were clearing that too.
      - ⚠ **What it cost, said accurately**: nothing routed and nothing billed. `seasonStatus` is read for **display only** — the pill and the history line — and the pending move itself survived either way, because the Edit Customer banner reads `pendingAddress` rather than the status. What went was the one signal on that row saying a house we have not re-quoted is not settled.
      - ⭐ **One rule per side**: `quoteAnswerMayClearStatusServer` (both server sites) and `quoteAnswerMayClearStatus` (the office delete). It asks about **`pendingAddress`** — the same field the banner reads and the same field the Save clears once the address has moved — and deliberately **not about the status word**: there is only one `seasonStatus` field, so a move can be outstanding while the pill shows `needs_changes` because something else wrote last.
      - ⭐ **The hold is bounded, which is the whole argument for it.** The hole the clearing closed is a customer sitting in Needs Changes for ever with nothing anywhere to clear it; here there IS something left — the move, which the office applies, and that save clears `pendingAddress` and raises the re-quote that answers the badge properly. **It reports nothing and flags nothing**: the badge still reading Needs Changes is the honest answer while a move is outstanding, and a follow-up raised for correct behaviour is how the office learns to click past the ones that matter.
      - ⚠ **All three sites, not the one that prompted it** — "a fix in one direction is half a fix". Proved where each half can be: the **behaviour** in run-all.js Suites 137 and 138, which already drive both decline paths against a fake Firestore (the status survives, and an `address_changed` with **no** pending move still clears); the **agreement** in §5 of `address-move.test.js`, which RUNS the two copies side by side over every shape a record can be in, money-parity's argument applied to a badge. 6 sabotages red-checked.
- ⭐ **THE PRINTED TILE IS THE MAP AND NOTHING ELSE** (2026-09-17, [[BPM-06]]). Addie, asked
  whether it should carry a bulb count, a crew name or a date: *"Map blueprint should only be
  maps being printed and that's it."* The tile prints the customer's name and either the map
  label or the street — two things, and no more.
  - **No code changed** — this confirms the default Q-035 item 7 took. It is written down and
    held as code anyway, because a confirmed default with nothing holding it is one somebody
    helpfully overturns later, and the screen fills up a field at a time.
  - **Why:** a bulb count is already drawn *on* the blueprint, so a second one on the tile is
    a number that can disagree with the picture beside it. A crew name or a date belongs to
    the run rather than to the house, and printing one makes the sheet stale the day after —
    the same argument the route sheets are built on.

- ⭐ **PICKING A NAME LEAVES THE FILTER ALONE** (2026-09-17, [[BPM-05]]). Addie: *"picking a
  costumer name should not clear the filter but we should be able to clear the filter a
  different way."* This overturns the default Q-035 item 5 took.
  - **The old default was guarding something real, and that guard is kept.** It cleared the
    filter so picking somebody the filter then hides could never draw an empty grid. That is
    now handled by SAYING so: the empty grid names them — *"Trent Halliday does not match the
    filters you have on"* — and still carries **Show everyone** and **Add a map**.
  - ⚠ **Only for a real customer.** A name nobody has is a typo, not a filter problem.
  - **The other way out already existed**: *Clear filters — show everyone* in the filter menu,
    and *Show everyone* in the empty grid. Nothing was added.
  - ⚠ **Nothing asserted either of them worked** until a red-check gutted the Clear filters
    branch and the gate stayed green. It is the only way out of a filter now, so it is checked.

- ⭐ **WHY A SAVE WAS REFUSED, IN WORDS THE MEMBER CAN ACT ON** (2026-09-17, [[MEM-02]]).
  Addie, testing the change auto-reply, hit *"Could not save that — please call (801) 901-0011."*
  and there was no way to find out why.
  - **Seven of the nine portal handlers threw the reason away.** Each caught its own failure
    and printed one fixed sentence — so the server's explanation never reached the customer,
    and because `portalCallFailedText` was never called, the **Member Error row was never
    filed either**. The office was told nothing. Lights, Sides, My Info, Changes, Cancel, the
    in-account contact form and all three quote buttons were all like this; only the *moved*
    tab was already right, and it is the model the rest now follow.
  - **A refusal the server wrote for the member is shown word for word.** `failed-precondition`
    is the one code this app throws with wording aimed at the customer, and all three name the
    next step — the arrears hold (*"There is still a balance owing from the 2025 season. Once
    that is paid you can make changes here again."*), *"Nothing due to charge."* and *"That
    quote has not been approved."* Every other code keeps the apology and never quotes the
    error, so a developer's message can never go out over her name.
  - ⛔ **A refusal is not an error and is never filed as one.** The arrears hold is the system
    working; a Member Error every time somebody who owes money opens a tab would bury the real
    faults the folder exists to surface.
  - ⚠ **One path keeps its own wording**: on the Sides tab the sides *do* save and only the
    re-quote card fails, so the shared apology would read as "nothing saved" and be untrue. It
    reports by hand and keeps the accurate sentence.
  - `portalServerRefusal` / `portalCallFailedText` in index.html; `error-inbox.test.js`, eight
    sabotages red-checked.

- ⭐ **STAYING SIGNED IN, AND STILL BEING ABLE TO LEAVE** (2026-09-11, [[MEM-01]]). Addie:
  *"make sure when someone logs into member portal they stay logged in but they can still go
  back to home page with a go back button or something in top right corner."*
  - **The way back is top right, beside Log Out** (`portalBackToSiteLink`), and it reads
    BEFORE Log Out — the one neighbour that cannot be undone. It MOVED from the left rather
    than being added: two controls making the same promise is a coin toss.
  - ⚠ **The sign-in half was already true**, and was driven in a browser before anything was
    written: the way back keeps the token, and the header's Member Portal button walks
    straight back in with no second sign-in.
  - ⛔ **What was actually wrong is the other half.** A remembered login redirects the bare
    site to `#/payment` at start-up, so a customer who had just asked for the home page was
    put back into their account by the next reload — and a refresh, a bookmark and tapping
    the logo are all reloads. Pressing the way back now leaves a per-tab note
    (`sessionStorage`, `huPortalStayOnSite`) that stands the redirect down; asking for the
    portal again takes it back, in the router rather than on the five links that point there.
  - ⛔ **The redirect is not removed and must not be.** Its own comment names who it is for:
    somebody arriving from an email who wants to land on their pending item. This defers only
    to a person who has SAID otherwise, in the tab they said it in.
  - ⚠ **It suppresses the redirect away from the site and nothing else.** A refresh INSIDE
    the account still comes back signed in; a flag written over both branches of that test
    would log them out there, and a red-check caught exactly that sabotage passing, because
    walking back into the portal clears the note and no click path can reach the state. That
    invariant is staged by hand in its own test for precisely that reason.
  - ⚠ **The storage key is written out in all three helpers, never held in a constant.** They
    sit below the start-up block that calls them, and in one ES module a `function` hoists
    while a `var` beside it hoists as **undefined** — a named key would read
    `getItem(undefined)` at the only moment that matters and the feature would never work,
    silently, with every source check green.
  - Gated by `test/portal-stay-signed-in.spec.js` — seven tests, all RUN, because every claim
    is about a control on the screen or about what survives a **reload**, and a `goto` that
    only changes the hash never re-runs the start-up block. 5 sabotages red-checked.
- **Cloud Functions it calls**: `portalLookup` (the one entry point for all lookups — token or phone/email+lastname, rate-limited), `portalSave` (whitelisted writes per section, mirrors changes onto the invoice, resyncs upcoming routes), `portalRsvp`, `portalSetGateCode`, `portalChangeAddress` (records a move as PENDING; applies nothing), `portalInvoice` (sanitized invoice read), `quoteRespond`, `publicQuoteLookup`, `paypalCreateOrder`/`paypalCaptureOrder`, `publicConfig` (public-safe EmailJS keys for the contact form).

### Admin dashboard (`admin.html`)
Customers · Quote Requests · Customer Messages · Routes · Responsibilities (staff/crew/timecards) · Warehouse · Customer Numbers · **Blueprint Maps** · Dashboard (Finance: Invoices, Business Credit Cards, Financial Overview) · Per Foot Pricing · Time Logs · Import Center / Member Export · Health Check · Automation (Email/SMS/nightly invoicing) · Reviews/Gallery/Hero Images/FAQ/Site Settings · Project To-Do / Test Checklist.

### Crew/Warehouse Portal (`employee.html`)
Home (role-specific dashboard) · Route (Today's Route) · Checklist · Time Card · Warehouse (Checklist/Lights/Recycle/Timers/Pull/Tomorrow subtabs) · More menu (role-gated: Warehouse, Add a Customer, Quotes, Messages, All Routes, Layout Maps, Crew Assignments, view-only Dashboard/Pricing/Time Logs) · Notes and requests to the office.

---

## 8. Everything automatic

- **`sendNightlyInvoices`** — cron, 7 PM Mountain daily (`0 19 * * *`). No-ops unless the automation toggle in `settings/nightlyInvoiceAutomation` is on. Bills any completed-but-uninvoiced house, texts the owner a summary via Twilio, logs to `nightlyInvoiceLog`.
  - ⭐ **Which template the bill is built from is picked beside the switch** (2026-10-07, [[EM-25]]). Invoices → Nightly Automation has two dropdowns, *Template for bills still owing* and *Template for bills already paid in full*. They save `unpaidTemplateName` and `paidTemplateName` (template **names**, like every other picker here) on `settings/nightlyInvoiceAutomation`; `nightlyInvoiceTemplateNameServer` in functions/index.js reads them once per run, and `nightlyInvoiceTemplateName` in admin.html gives the Invoices test send the same answer. Blank is **Standard** — *Nightly Auto-Invoice — Unpaid* / *— Paid Receipt*, the names the run has always used — so nothing changed for anybody until a pick was made.
    - ⚠ **A pick that can no longer be found falls back in two steps**: to the standard template, then to the built-in wording, and each step is written to the run log (*Picked template not found…*). A deleted template must never stop a bill going out. The dropdown keeps showing the missing pick with *(not found — the standard one will send)* rather than quietly reading Standard.
    - ⚠ **Payment receipts are not affected.** `sendPaymentReceipt` (both copies) still sends *Nightly Auto-Invoice — Paid Receipt* / *Payment Received — Balance Remaining* by their standard names; the pick covers the night-of-install invoice only.
  - ⭐ **THE INVOICE ITSELF IS INSIDE THE INVOICE EMAIL** (2026-10-12, [[EM-27]]). Until now the email was only the template's wording and its buttons; the boxed invoice on the Invoices tab was a preview and was never sent or attached. The nightly invoice email — and the *Send me this invoice* test copy — now carry the invoice itself, laid out like the one on the Invoices tab — the Highlighting Utah header with the office phone and email, the season, invoice number, issued and due dates, Bill to, a Description / Amount table (each house, the installation fee, light-change fees, credits), the totals, Payment status and How to pay (Online and Venmo; the cheque line was taken off both invoices the same day, [[EM-30]]) — directly above the first pay button, or at the end when the wording has no button. **Nothing has to be added to the template.** **Every invoice email carries it, paid receipts included** ([[EM-31]]): where a template lists the lines itself with `{{feet_line}}`, the invoice goes in that spot and the template's own line codes are left out, so nothing is printed twice. It is still not a PDF attachment. Payment receipts, late-fee notices and emails sent by hand from Preview & Send are unchanged. If the invoice is ever missing from a bill, that is a fault to report — no template setting turns it off.
  - ⚠ **"Send failed — deadline-exceeded" on Send Invoices Now was a false alarm, and is fixed** (2026-10-12). The page used to stop waiting after 70 seconds while the run itself may take up to five minutes; a catch-up run of 81 invoices took 107 seconds, so the page said it had failed in red while all 81 went out. The page now waits the full five minutes, and if it ever does give up first it says the run has NOT failed and to look under **Last 10 nightly runs** for the result. That list, not the line under the button, is the record of what a run did. Pressing the button again after a timeout does not double-send — everybody already billed is skipped.
  - ⭐ **AN INVOICE THE OFFICE GAVE BY HAND** (2026-10-12, [[EM-28]]). Two ways to say "they already have it", and both end in the same mark on the customer's bill. **Invoices → Invoice List**: every row has an **Invoice given by hand** tick, with a line beside it saying *Not sent yet*, *Emailed by the 7 PM run (date)* or *Marked as given by hand (date)*. **Invoices → Send yourself one customer's invoice**: the new **Send it to the customer** button mails the same invoice to the address in the box as their real invoice — no "Test copy" note, addressed to them by name — asks first, and ticks the bill for you. *Send me this invoice* sends the identical email and changes nothing on their record; **neither button shows a "Test copy" note any more** ([[EM-29]] — it was kept on that one button for an afternoon), so the line under the buttons is what says which of the two was pressed. **What the 7 PM run does with a ticked bill:** it still bills them (the invoice, the installation fee, anything carried over) but sends no email, and the nightly line reads "N not emailed (already given by hand)". A customer with no email address who is ticked stops being listed as "could NOT be billed". Untick before 7 PM to put them back in line for the email; Start New Season clears every tick. If somebody got their bill twice, check whether the tick was on before 7 PM that night.
  - ⭐ **AND THE RECEIPTS THAT NEVER WENT OUT CAN BE SENT AGAIN** (2026-10-08, [[EM-26]]). The red banner on the Invoices tab — *"N payment receipts failed to send"* — now carries **Send the N missing receipts**. Addie: *"I thought there was already a resend button for any invoice that didnt get sent."*
    - ⛔ **THERE IS ONE, AND IT COULD NEVER REACH A RECEIPT.** RSVP tab → Did-not-send → *Send again to the N who did not get it* is live and works, and this is worth writing down because it looks as though it should cover these. Three separate reasons: a payment receipt is **never recorded** into `settings/emailSendFailures` — `sendPaymentReceipt` writes `receiptError` onto the invoice and calls nothing else; the four senders that *do* write there all mark themselves `resend: false` (*"the button below cannot rebuild this one"*), and three of those four are **dead UI** with no markup at all (`pibSendPaidBtn`, `pibSendUnpaidBtn`, `sendRsvpEmailBtn` — `/^pib[A-Z]/` is in `KNOWN_MISSING_IDS` and run-all.js **Suite 128** exists to assert they stay that way); and that button re-renders through `etResolveVars`, which fills `name`, `price`, `phone`, `link` and **none** of `{{amount_paid}}`, `{{payment_amount}}`, `{{amount_due}}`. Pointing it at a receipt mails a customer a thank-you with the amount missing.
    - ⛔ **THE PRESS RE-RUNS THE REAL `sendPaymentReceipt`.** The money on a receipt is exactly the part that must not be re-derived: a second renderer is how two screens start making different claims about one payment, which this file records being bitten by twice already (the bins count, the put-into wording). The gate asserts the handler resolves no token of its own.
    - ⛔ **AND IT IS PACED**, through `emailSendPaced` — the one helper that knows how fast we may mail customers, written after Gmail refused 392 of ~410 sends in September. ⚠ `sendPaymentReceipt` **never throws** (it answers `{sent, quiet, why}`), so a non-quiet failure is re-thrown carrying its own wording; without that, `emailSendRetryAfter` never runs and the whole list is spent discovering one refusal. A *quiet* outcome — under the minimum, a correction, already receipted — is not a failure and is counted apart, or a clean run reads as broken.
    - ⚠ **`receiptResendAmount` ASKS THE LEDGER**, newest row first, sorted in memory exactly as `renderPaymentHistory` does and for its reason (a composite index needs a hand-run deploy CI does not do). `{{amount_paid}}` is the deposit and `{{amount_due}}` falls out of the maths, but `{{payment_amount}}` — *"we have received your payment of X"* — is **this** payment and is on no invoice. It falls back to the deposit, which is right for a settled bill and is the commonest case here; a receipt reporting $0 is worse than the one that never arrived.
    - ⚠ **SOMEBODY WITH NO EMAIL IS COUNTED, NEVER ATTEMPTED**, and said on the banner. Trying them reports failures the press was always going to have, and the real ones hide among them. ⚠ **A blank-but-present `receiptError` is not a failure** — the real sender writes `receiptError: ''` on success, so that is the commonest shape in the book and reading it as a failure would re-email everybody who *was* receipted. Both are red-checked.
    - ⚠ **AND THE WIRING IS ASSERTED APART FROM THE MECHANISM**, because the gate calls the rules from its own harness: delete the button and every behavioural check still passes while nothing reaches the screen. ⚠ The first draft of that check matched the id *anywhere* in the banner and a red-check caught it — removing the button leaves the id behind in the line that wires it up, so it passed over a banner with nothing to press. It asserts the `<button` markup now. 14 of 14 sabotages caught, `admin.html` byte-for-byte after each; 26 checks.
    - The standard names are spelled in both files; run-all.js **Suite 372** compares them and runs both copies of the rule, and `new-member-billed.test.js` runs the real batch with a pick, without one, and with a deleted one.
- ⭐ **READING WHY IT DID OR DID NOT SEND, WITHOUT OPENING ADMIN** (2026-10-08). `nightly-digest.js`, run from **Actions → "Why the nightly invoice did or did not send" → Run workflow**, then read the job log. Addie: *"So tonight an invoice should have gone out but looks like it didn't can you check to see why?"* — the answer was entirely in Firestore and nothing outside the admin portal could read it, so answering meant asking her to go and look at a screen at night. [[PROC-36]]'s step for the error folder, applied to the billing run.
  - ⛔ **THE CAUSE IT EXISTS FOR IS THE SILENT ONE.** `sendNightlyInvoices` reads `settings/nightlyInvoiceAutomation` and, if `enabled` is not true, returns **before logging** — its own comment says *"do nothing, don't even log"*. So a switched-off run and a run that found nobody to bill are **indistinguishable from every screen**, because *Last 10 nightly runs* is fed by the log the off switch never writes to. The only alarm is Health Check's 36-hour stale-run row, and [[HC-03]] is the record that she does not read that panel.
  - **Five reads, and that is the whole of it**: the switch, `nightlyInvoiceLog`, `jobAddresses` (how many are completed-and-unbilled), `emailTemplates` (do the names it asks for exist), and `invoices` (receipts that failed to send).
  - ⛔ **READ-ONLY, ENFORCED RATHER THAN PROMISED.** It runs as the service account that deploys the Cloud Functions, so it CAN write anything in the project — *including billing people*. A tool you run to find out whether customers were billed must not be able to bill them. `nightly-digest.test.js` pins every use of the database handle to one of five exact `.get()` read shapes and **counts them**, which makes a write unreachable whatever it is called. ⚠ A blanket ban on `.set(`/`.add(`/`.delete(` was tried in `error-digest.js` first and **failed on correct code** — `groups.set(key, g)` is a Map — so the reference is constrained, never the verb. A sixth read is fine and is a deliberate edit to that list; that is what stops a write arriving as "one more use".
  - ⛔ **AND IT NAMES NOBODY.** The output is an Actions log anybody with repo access can read, while a run log carries `heldNames` / `noEmailNames` and an invoice carries a name and an email address. Those may be **counted** and never printed, and error text is scrubbed of anything email-shaped. Who hit a fault belongs in the admin portal, which already names them on the banner itself.
  - ⭐ **§5, THE FAILED PAYMENT RECEIPTS, GROUPS BY REASON AND COUNTS** (added 2026-10-08, after Addie's Invoices tab showed *"41 payment receipts failed to send"*). **Forty-one of ONE reason is a setting or a sending limit; forty-one DIFFERENT reasons are the book.** Those need opposite answers and a list of names cannot tell them apart — so the digits are collapsed before grouping (amounts vary per customer and would split one cause into forty-one rows of one), and the count of customers with no address on file is kept separately, because *"nothing is broken, they have no email"* and *"the mail service refused us"* are different mornings.
    - ⚠ **THE MONEY IS NEVER AT RISK AND THE SECTION SAYS SO FIRST.** Both copies of `sendPaymentReceipt` record the payment and treat the email as a courtesy — *"a failed receipt must not roll back a recorded payment"* is written over each of them. A `receiptError` is an email that did not go, never money that did not land; a red banner counting 41 failures reads otherwise.
    - ⚠ **`groupReceiptFailures` IS ITS OWN FUNCTION SO THE GATE CAN RUN IT**, and a red-check is why. Inline, the strongest possible check was that the word `byReason` appears somewhere — and deleting the Map **lookup**, which gives every failure a group of its own and prints one fault as forty-one rows of one, **went straight through it**. That is the exact misreading the section exists to prevent, so it is the one that has to bite. Same move as `tallyEnv` in `error-digest.js`, for the same reason. 7 of 7 sabotages red-checked after the extraction; 30 checks.
    - ⚠ **ONLY A THROW LEAVES A LASTING `receiptError` ON THE BROWSER SIDE.** admin.html's sender returns `{sent:false, quiet:false, why:…}` for *no email on file*, *EmailJS did not load*, *keys missing* and *template not found* — all shown on screen at the time, none written to the invoice. Only its `catch` writes the field. The server copy writes it for every reason. So an invoice still carrying one came from a **thrown** send or from the PayPal path, which is worth knowing before anybody goes hunting.
    - ⚠ **AND NOTHING RETRIES A FAILED RECEIPT.** `sendPaymentReceipt` is called only while a payment is being recorded — by hand, by the payment importer, or by PayPal — and `receiptSentForDeposit` is written only on success. There is no re-send anywhere, so a receipt that failed stays unsent until something is built to send it again.
  - ⭐ **AND IT CAN BE DRY-RUN BEFORE IT SENDS** (2026-10-09, [[EM-27]]). **Actions → "Dry run the nightly invoice" → Run workflow**, then read the job log. Addie, with billing suspended at Google and 49 finished houses waiting to be billed in one burst: *"next time I need to make sure invoice will send with email in the right way to the right people."*
    - ⛔ **IT RUNS THE SHIPPED `runInvoiceBatch`**, lifted out of functions/index.js over a snapshot of the live book and against her REAL templates. A description of the run answers questions about the description — and every token hole found so far has lived in the half no harness exercised, which is the half the office edits.
    - ⛔ **IT SENDS NOTHING AND SAVES NOTHING, BY CONSTRUCTION RATHER THAN BY CARE.** The run writes — that is what it is for — so the question is never *does it write* but *what does it write to*. The real Firestore handle does four `.get()` reads and is **never passed to the batch**; the batch is handed an in-memory fake, and every write lands in a JavaScript object and is dropped. `fetch` is faked so EmailJS is never called, and `ensureToken` is stubbed because minting a portal token is a write — a dry run that edits the book by being looked at is not a dry run ([[RS-65]]'s rule). `invoice-dry-run.test.js` holds all four; its red-check hands the run the real database and the gate refuses it.
    - ⛔ **AND IT NAMES NOBODY** ([[PROC-36]]). Counts and amounts only; the one sample email is scrubbed of that customer's name, address, email and token first. `heldNames` may be counted and never listed — the run hands those back so the OFFICE can chase them, and this output is an Actions log anybody with repo access can read.
    - ⭐ **THE CHECK THAT EARNS THE FILE IS THE LEFTOVER-`{{code}}` SWEEP**, over EVERY rendered body rather than a sample. That is what would have caught `{{credit_lines}}` before 41 customers saw it ([[EM-26]]): the token fix of 2026-10-07 added resolution on the *server*, and nothing anywhere READ the finished bytes to see what was still unfilled. ⚠ Counting one sample as the whole group is the mistake `error-digest.js` already made once; it sweeps all of them.
    - ⚠ **WHO IS MISSING, AND WHY, IS THE OTHER HALF.** Not finished, needs-fix, no email on file, and **held for an unfinished sibling** are reported separately — that last is the rule working rather than a fault, and the commonest reason a bill she expected is simply absent.
    - ⛔ **THE LIFT LIST IS WORKED OUT, AND THE TEMPLATE MATCHING IS THE SERVER'S OWN** (2026-10-15). Both were mine to begin with and both were wrong. The hand-typed list of functions to lift missed four names and the run died on a bare `ReferenceError` — the extraction trap this file records being caught by thirteen times; `liftClosure` walks the source out from `runInvoiceBatch` until no new name appears (26 functions), with `ensureToken` held back on purpose because the real one WRITES. And the dash-flattener written in the script disagreed with the server's own `tplNameKey`, so EVERY bill fell back to the built-in wording while her templates sat right there on file — a second opinion answering about itself, the mistake this repo has already made over the bins count and the put-into wording. `findTemplateSnapByName` comes in with the closure now and reads `emailTemplates` out of the FAKE database, seeded from the real one, so the matching under test is the matching that ships.
    - ⛔ **AND THE FIRST REAL READ SAID THE SAME FAULT AGAIN — ABOUT ITSELF** (2026-10-15, over 957 customers, 936 invoices, 20 templates). 24 bills would send, not one unfilled `{{code}}` in any of the 24 bodies, the invoice document inside every one and the due date right. It also reported `Nightly Auto-Invoice — Unpaid` and `— Paid Receipt` **NOT ON FILE** and all 24 bills falling back to the built-in wording — and that was **the harness, not the book**: both templates were on file under exactly those names, and it was reported to Addie as her problem before it was checked. ⛔ **A CONSTANT IS LIFTED AS ITS DECLARATION, NEVER AS ITS VALUE RE-DERIVED HERE.** The names are written `'Nightly Auto-Invoice \u2014 Unpaid'` in functions/index.js, so capturing the text BETWEEN THE QUOTES hands back the six characters of the escape; through `JSON.stringify` they reached the sandbox as themselves, and the run asked for a name no template can carry. The whole `const X = …;` line is lifted now, so the sandbox's own parser reads the escape exactly as node does in production — measured: the old value misses `tplNameKey`, the lifted one matches, and matches a hyphen-typed copy too. The constants are censused like the lifts, because `undefined` in the sandbox is a lookup for nothing and reads on the report as the office having renamed something. ⚠ **THE GATE'S OWN CHECK WAS THE THING THAT HELD THE BUG IN PLACE**: it asserted the constants came in through `num(…)` / `str(…)`, i.e. that they were re-typed. Harmless for a number, wrong for a string with an escape in it — the claim worth holding was never *is the value read from source* but *does the sandbox parse the declaration the way node does*. Repointed, four sabotages red-checked.
    - ⭐ **AND IT FOUND TWO TEMPLATES UNDER ONE NAME, WHICH IS NOW HARMLESS** — `Nightly Auto-Invoice — Paid Receipt` and `Auto Reply` are each stored **twice**. The report still names them, because every sender looks a template up BY NAME, but its wording was corrected in the same change as [[EM-35]] below: it used to say the winner was whichever came back first and that editing one could leave the other sending the old words. That was true when it was written and is not now, and a report describing behaviour the app has moved off sends somebody to delete things for no reason. Counted on the exact stored name, which needs no flattener and so is no second opinion about matching. ⚠ **ASKED FOR IS STILL NOT FOUND**, and the report prints both: `✓ on file` or `⛔ NOT ON FILE` per name, and when one is missing it lists the names that ARE on file. A template name is our own setting and not anybody's details, so it may be printed where a customer's name may not — and it has to be, or "missing" is a report nobody can act on, and nobody can see it was the harness. [[PROC-36]] is about people.
- ⭐ **THE TEMPLATE SHE EDITED LAST IS THE ONE THAT SENDS** (2026-10-15, [[EM-35]]). Addie, told she had two templates under one name and should delete the spare: *"Why do I need to delete the old copy and make a new one. Can you make it so that it will register changes?"*
  - ⛔ **DELETING IT WAS HOUSEKEEPING OFFERED AS A FIX, AND SHE WAS RIGHT TO REFUSE IT.** Every sender in this app finds a template BY NAME, and the winner used to be whichever Firestore handed back first — `where(…).limit(1)` on the server and `.find()` in the browser, both arbitrary and **neither stable**. So editing "the" template could leave the other copy, with the old wording, as the one reaching customers; an edit that does not register reads as the editor being broken, which is how it was reported.
  - ⭐ **ONE RULE, TWO COPIES**: `pickNewestTemplate` (admin.html) and `pickNewestTemplateServer` (functions/index.js) — blank copies ranked last, then the newest `updatedAt` (else `createdAt`), then the document id. `template-pick.test.js` LIFTS both and runs them over the same templates in both shapes they are handed in life, because two senders disagreeing about which of two same-named templates to use is the office previewing one wording and the customer receiving another, with nothing else anywhere to notice. money-parity's shape applied to a choice.
  - ⛔ **THE EXACT-NAME QUERY HAD TO GO, not just be reordered.** It answered with an arbitrary one of the duplicates and short-circuited before the picker could see any of them — leave it in and every behavioural check still passes while production is unchanged. `emailTemplates` is a couple of dozen documents; one code path.
  - ⚠ **A BLANK COPY CAN NEVER WIN, WHATEVER ITS DATE.** The shipped-template filler patches an empty shell by itself, so a shell can be the most recently *touched* copy of a name — and a template with no body sends an empty email. That filler deliberately does **not** stamp `updatedAt`: an automatic patch is not somebody editing a template, and the gate asserts it stays that way.
  - ⚠ **THE ID IS THE LAST TIEBREAK, NEVER ARRIVAL ORDER**, which is not stable across reloads: two undated copies must pick the same winner on every send, or the wording changes between sends with nothing on the record to explain it.
  - ⚠ **AND THE EDITOR'S SAVE STAMPS `updatedAt`** — without it the whole rule is inert and silently so, because every copy would score zero and the tiebreak alone would decide. Stamped on a NEW template too, so a fresh copy beats an older undated one.
  - ⚠ **WHAT IS DELIBERATELY NOT CHANGED**: the browser still matches a name exactly while the server flattens dashes, spacing and case (`tplNameKey`). Aligning them would alter which template **sixteen** senders in admin.html pick for a hyphen-typed name, untested against the real book — a declared gap, not an oversight. It means a name typed with a hyphen can still be found by the nightly run and not by the office preview. 20 checks; 10 of 10 sabotages red-checked, and one of the gate's own fixtures was caught being vacuous by that pass — ids that let the id tiebreak give the right answer by accident, so a copy that had stopped reading the date still passed.
    - ⚠ **TWO OF THE GATE'S OWN CHECKS WERE WRONG FIRST TIME** and both are recorded traps. One pinned the `‐` escape *spelling* of the dash class and failed on correct code once the file carried the characters themselves — §7's slow fuse. The other wrapped the lift census in `if (false)` and stayed GREEN, because it found `const missing = …` and `process.exit(1)` separately, both present and neither reachable: a text check cannot tell a live guard from a dead one, so it reads the branch's condition now. ⚠ And the dispatch-only check failed on a correct workflow because the header comment says *"no schedule:"* — Suite 58's trap, in a gate written by somebody who had just written that trap up twice. 12 of 12 sabotages caught; 26 checks.
- **`sendInvoicesNow`** — the same billing logic, on-demand, from an Automation-tab button — works even with the nightly toggle off.
- ⭐ **`runQuoteNudgeBatch`** — cron, 10 AM Mountain, only while `settings/quoteNudgeAutomation.enabled` is on, and it stops entirely from November to January. **A quote nobody answers is chased on a three-rung ladder, ten days apart** (2026-09-18, [[QT-49]]). Addie: *"we should get a notification to nudge them through text after 10 days than after 10 more days if they still haven't responded then they should be sent an automatic email. After 10 more days after the email if they did not respond then they should be put in archived."*
  - **Rung 1 — we are told to text them.** ⛔ **This sends the customer nothing.** Her sentence is *"**we** should get a notification to nudge them through text"*, so a person sends it. Nothing in this feature sends an SMS: an automatic text costs money per message, goes to somebody who has not replied, and cannot be recalled. A check **refuses** one, so adding it later has to be a deliberate change rather than a drift. They appear on **Text these people about their quote** on the automation card, with the number as a `tel:` link.
  - **Rung 2 — one automatic email**, the existing Nudge template. This is the rung she asked to be automatic, in as many words.
  - **Rung 3 — archived.** ⚠ Asked where a late reply is then found, Addie: *"They should be in archived in completed."* `quoteArchived` is exactly what puts a card under **Closed → Archived**, so somebody who answers on day 31 is still there — with `quoteArchivedReason` saying it was the ladder rather than somebody closing it by hand.
  - ⛔ **Each rung is ten days after the one before it, not after the quote.** Every rung has its own stamp, and `quoteLadderRungDue` reads **down** the ladder — the last rung reached decides what comes next. Read upwards, a quote already emailed matches the text rung again on every run and nobody is ever archived. Measuring all three from `quoteSentAt` would fire the email and the archive on the same run for any quote already three weeks old.
  - ⛔ **`quoteSentAt` is no longer reset** by a nudge. It used to be, so the second email was another ten days out; with a stamp per rung that reset re-opens rung one for ever. ⚠ **A manual nudge does not restart the ladder** either — pressing Nudge is the office doing what rung one asked for, and restarting on it means a quote chased by hand can never reach the archive.
  - ⚠ **Somebody we cannot email is flagged for a person and NOT stamped.** The email rung can never complete for them, and stamping it would archive them ten days later having been sent nothing at all.
  - ⛔ **The "Nudge at most" box is gone.** The ladder sends exactly one automatic email, so a maximum has nothing to cap — and a box that silently does nothing is worse than none: somebody sets it to 5, expects five emails and gets one. The wait-days box stays, because it sets the gap between **every** rung.
- **`paypalWebhook`** — catches a payment capture the browser-side call might have missed (e.g. the customer closed the tab right after paying); signature-verified before it's trusted.
- ⭐ **A member who changes something about their house gets an auto-reply saying we have got it** (2026-09-16, [[EM-18]]). Addie: *"can we get an automation email set up for someone who makes a change in the member portal. Like saying something like we'll make sure to make this change on your house."* It fires on three of `portalSave`'s five sections — **lights**, **preferences** and **sides** — and names what actually changed: the colours, the wire colour, the timer, which outlet, when they want it hung, their note, or which sides. She turns it on and picks the wording under **Automation Emails → Templates → Auto-reply when a member changes something**; it is **shipped switched off**, because it mails real customers the moment it works.
  - ⭐ **The wording is hers, pasted in, not a draft she approved** (2026-09-16, [[EM-22]]). *"Thank you for reaching out! We’ve received your request and will make sure the changes you requested are taken care of. We’ll get everything updated on our end and get your home scheduled for this season. We’ll be in touch once your home is scheduled!"* That is `DEFAULT_PORTAL_CHANGE_BODY`, what *Write me one to start from* writes into the template — a **starting point, not a fallback**, so rewording it afterwards is an ordinary template edit. ⚠ **Two things were added and neither is a rewrite**: a `Hi {{name}},` greeting, because her text opens straight into the thank-you, and `{{change}}` on the line under it, because naming what they changed is the whole of [[EM-18]] and *"the changes you requested"* is the sentence it belongs to. ⚠ **Her closing note is rendered, not sent as typed** — *"This is auto- Reply"* reads as her labelling the message rather than copy for a customer, so it is a small grey *This is an automatic reply.* line under the sign-off; one edit in the box if she meant it literally. ⚠ **The portal button and the if-anything-looks-wrong line were dropped**, because they were mine and are not in what she wrote. ⚠ **Her body promises scheduling to everybody**, which is right for every section except sides — a sides change still appends the line saying an updated price is coming first, because it raises a re-quote.
  - ⛔ **My Info and cancellations send nothing, on purpose.** `info` is phone, email and gate code — not a change to the house, and [[MSG-18]] already settled that tab is deliberately quiet (*"changing gate code or phone number should not notify us"*). `cancel` is somebody leaving, and thanking them for a change we are going to make is the wrong thing to send to the one person who just said no.
  - ⛔ **It asks the SAME question the office history asks.** `describePortalChanges` was split so both it and the email call `portalChangedFieldNames` — two copies is how the activity log records a change the confirmation never mentions. And a hand-rolled comparison is not merely duplication here, it is **wrong**: the preferences form posts all six of its fields on every save whether they were touched or not, and an unticked box arrives as `''` while the record stores `false`, so a naive diff emails the whole book about changes nobody made.
  - ⭐ **A note written for the warehouse, on both of the sheets they work from** (2026-09-17, [[WH-37]]). Addie: *"on costumers we need to be able to add notes to warehouse that updates when we print off warehouse pages."* Add Customer and Edit Customer have a **Notes for the warehouse** box; it is stored as `warehouseNote` on the customer and printed in the Notes column of **both** build sheets. ⛔ **The thing that was actually broken was the paper, not the typing.** Permanent Notes has always printed on the **Warehouse tab's** sheet — and the **Printing tab's** build sheet, which is what *print off warehouse pages* means, **had no Notes column at all**, so anything typed for the warehouse was visible on one screen and invisible on the pages. ⚠ **Its own box rather than a second use of Permanent Notes**, because the crew read that one on their route sheet: a message about which shelf a bin is on would ride out in a van with it. ⚠ **The warehouse note prints first and Permanent Notes still follows it** — that cell has always carried the general note and somebody is relying on it. ⚠ **One function (`whNotesCell`) fills the cell on both sheets**, the same rule as the bins count: two sheets deciding this separately is how they start disagreeing. ⚠ **A top-up still leads with GOES INTO THE BIN THEY ALREADY HAVE**, whatever anybody typed — that line is what stops a second bin being made for a house that already has one. ⛔ **Changing the note never queues a bundle rebuild.** `warehouseNote` is deliberately not one of the `WAREHOUSE_BUILD_FIELDS`; a note is not glass, and correcting a typo must not send somebody to make a second set of lights. ⚠ **This reverses part of Addie's own 2026-08-24 trim of the printed sheet**, which cut it down so it would read on landscape paper — the newer instruction wins (R-024) and Notes goes **last**, where a wide free-text column cannot push a scannable one off the edge.
  - ⭐ **A build added in the warehouse now changes the customer, and stops being its own heading** (2026-09-21, [[WH-44]]). Addie, showing a `Doug Smith — extra request` card beside an ordinary `Red, Warm White — Green wire` group: *"I dont want it to look like the first picture but I want all of them to look like the second picture even if I add them in warehouse. If I add them in warehouse it should also update there lights in member portal, and costumers."* ⛔ **It used to write a second record and tell nobody.** A request was a `warehouseExtras` document and nothing else, so the customer's own record still held the old colours — the Member Portal showed them, Customers showed them, and the new ones lived only on a warehouse row no other screen reads. The form said so out loud, *"Their customer record is not changed either way"*, and that is the sentence she overruled. ⭐ **`whAddRequestToCustomer` writes the colours and the wire onto the house** and queues the build, so the heading fixes itself: the house **is** a house in that colour and wire group, and it gets the bundle line, the REQUEST badge and the **Mark Completed** box that a titled group suppressed. That suppression is what made the old heading costly — a real job sat on the tab with no way to tick it off. ⚠ **Buffer stock is untouched**: with no house picked there is nobody to update, so that path still writes a `warehouseExtras` row exactly as before. ⚠ **A person with two requests now reads under two headings**, which the old grouping deliberately avoided; that reasoning is kept in the code, struck rather than deleted, because it is the cost she accepted rather than a mistake. ⭐ **It charges the $30.** Asked directly, Addie: *"Yes should charge the fee."* It goes through `applyLightChange` and the same three-answer popup as Edit Customer and the All Customers row panel, and **Cancel writes nothing at all** — what a customer pays must not depend on which box somebody typed into. ⚠ **It also puts them on the colour-change list.** The first draft left that off, reasoning that a request typed in the warehouse is already on the warehouse's build list; the colour-change gate caught it and the older rule won, because a colour change that reaches no list is silence and their existing bin still has to be dealt with. ⭐ **The bundle count you type wins** (`buildBundleOverride`) — *"The number I type wins but the automatic number should still come up."* The footage answer still fills the form in, and the typed one is **cleared when the bundle is marked done**, so it cannot quietly govern next season's build. It is stored only when it disagrees with the derived count. ⭐ **And the 72-hour hold comes for free**: *"Yes then it will give them 72 hours until they get scheduled."* The build stamp goes through `stampBuildQueued`, `scheduleHoldEndsMillis` reads `lightsQueuedAt`, and that hold is longer than the 48-hour route lock the fee rule sets — so nothing new decides when they can be scheduled.
  - ⭐ **The warehouse notes are shown on the warehouse tab, and can be typed there** (2026-09-21, [[WH-45]]). Addie: *"Can we make it so that Darlene price notes come up under her name if I add notes to warehouse and be able to add those notes inside warehouse under there name."* ⛔ **Both halves were missing, and the second is the one that bit.** `warehouseNote` and `warehouseOneTimeNote` have printed on both build sheets since [[WH-38]], but the warehouse **tab** drew only the general Permanent Note — so a note written *for* the warehouse was invisible on the warehouse's own screen until somebody printed, which is indistinguishable from the field not working. And it could only be typed on Add Customer or Edit Customer. ⭐ **Each house row now carries a Note button** that opens two boxes under their name — **Notes for the warehouse** (stays on their record) and **This build only** (clears itself when the bundle is marked done) — and saves straight to the customer. ⚠ **The screen reads `whNoteText`, which is what the printed sheet reads**, so a note typed on the tab is on the next sheet by construction; a second composer here is how the tab and the paper start disagreeing about one house. ⚠ **The one-time box is labelled as such**, because an unlabelled one-time note is indistinguishable from a standing instruction and goes on being obeyed after the build it belonged to was made. ⚠ **The panel is folded away by default** — this list is scanned while building, and two textareas a house would bury the colours and the bin number somebody is looking for. ⚠ **Saving does not redraw the list**: the tab repaints from the `jobAddresses` cache and a repaint would destroy the box being typed in, so the write is mirrored into the cache instead. ⛔ **And a note never queues a rebuild** — `warehouseNote` stays outside `WAREHOUSE_BUILD_FIELDS`, because correcting a typo must not send somebody to make a second set of lights.
  - ⭐ **Searching a name in the warehouse pulls the person up** (2026-09-21, [[WH-46]]). Addie: *"Also when I type in a name in warehouse it should pull them up just not that they are in the queue."* ⛔ **The search was never the broken half**, and that was measured rather than assumed: the box has always read the whole book rather than the build list, and says so when nothing matches. What came back was a single sentence about whether they were queued — the question somebody standing at the shelf has already asked. ⭐ **The row now carries what a build needs**: their customer number, the address, the colour and wire chips, how many bins, whatever is in their warehouse notes, and an **Open** button onto the record. ⚠ **The build status keeps its own line and colour** underneath, because *why is this house not in my queue* is still a real question — it is just no longer the only answer. ⚠ **The chips and notes come from `whHouseFactsHtml` and `whNoteText`**, the same two the queue rows and both printed sheets read, so this screen cannot start disagreeing with the sheet somebody is holding.
  - ⭐ **And the warehouse notes are on the day's pull list** (2026-10-15, [[WH-49]]). Addie: *"for warehouse notes I need the crews to see the notes before they load the bins. Can we put any warehouse notes on the warehouse list somehow?"* The **Warehouse** sheet — page one of **Print today**, and the Printing tab's own Print warehouse button — is the list somebody holds while loading the van, and it carried Cust # and Name alone, so a note reached both build sheets and never the morning the bins went out. It now ends in a **Warehouse notes** column filled by the same rule the tab and both build sheets read (`whNoteText`: Notes for the warehouse, then This build only), never the crew's Permanent Notes. ⚠ Not the build sheets' GOES INTO THE BIN THEY ALREADY HAVE line — that is a building instruction and nobody builds off this sheet. The sheet's heading says how many rows carry a note. Nothing stored changed; the three sheets are asserted to say the same words in warehouse-note.test.js.
  - ⭐ **A warehouse note on a house nobody is building for is seen, and printed** (2026-10-23, [[WH-50]]). Addie: *"On Warehouse how do we see the notes that were made for the warehouse I don't see that it is printed with everything else"* — holding TK Plant's note on a house with no build queued. ⛔ **The note was only ever drawn on a build row.** [[WH-45]] put it on the build list and [[WH-37]]/[[WH-38]] on both build sheets, and every one of those is a row that exists only while `needsLightBuild` is set — so a note on a house with nothing queued was saved, found by the search box, and shown nowhere else, which looks exactly like the field not working. ⭐ The Warehouse tab now ends in a folded block, **Warehouse notes — houses not on the build list**: every in-season house carrying a warehouse note and no build row, with the same note box, the same Note editor and an Edit button as a build row. **Print Build Sheet** ends with a page of the same people (#CU, Customer, Address, Warehouse notes), left off when there is nobody on it. ⚠ **Never a build row**: a House row claims a bundle is owed, and nothing here is being built, so the Printing tab's Needs Building sheet and `whSheetRowsForBuild` are untouched. ⚠ The same season gate as the build list (`isOutForSeason`); a house with a build row is left to its row; a timer-only or Remove Timer house is listed because its row carries no note. ⚠ Read through `whNoteText`, never `whNotesCell`'s GOES INTO THE BIN line ([[WH-49]]'s rule). ⚠ On a day with nothing to build the block is still drawn under the empty note. run-all.js Suite 390 runs the list builder, the sheet rows and the block.
  - ⭐ **Crew notes stay with the crew, warehouse notes with the warehouse** (2026-09-23, [[WH-48]]). Addie: *"want only crew to show for crews and warehouse to show for warehouse"*. The warehouse side used to add the customer's **Permanent Notes** (the crew's box) after the warehouse note, on the tab and on both printed build sheets. `whNoteText` now reads only **Notes for the warehouse** and **This build only**. The crew sheet (`printCrewNotes`) reads only Permanent Notes, One-Time Notes and the outlet note, and never the warehouse boxes. ⚠ This narrows [[WH-37]], which had kept Permanent Notes on the warehouse sheet deliberately.
  - ⭐ **The warehouse note is drawn big enough to be seen** (2026-09-23, [[WH-47]]). Addie: *"I need the warehouse note to be more well seen. It's to small right now"*. It was 12px grey at the bottom of the row, the same as the bundle count. `whNoteBoxHtml` now draws it in a tinted, labelled box at 14px — the one-time note first and in red, the permanent note bold — on the build rows and in the find box alike. ⚠ The words are the same fields in the same order as `whNoteText`, so the screen still says exactly what the printed sheet says; the sheets themselves are unchanged.
  - ⭐ **And there are two of them — permanent, and this build only** (2026-09-17, [[WH-38]]). Addie: *"it needs to have permanent notes or one time notes."* The same pair the customer notes already are. The one-time note prints **first** and is labelled **THIS BUILD ONLY:**, because it is the only line in the cell that is true this morning and false next week — unlabelled it is indistinguishable from a standing instruction and would go on being obeyed after the bundle was made. ⛔ **It is cleared the moment either Mark Done is pressed**, and the permanent one is not. ⚠ **Both Mark Done buttons now write through one function, `whBuiltUpdates`** — one house and a whole colour group used to write that object out separately, which was survivable while it was three fields nobody was adding to, and stopped being survivable the moment a note had to be *cleared* there: cleared on one path and left behind on the other is an instruction that outlives its build.
  - ⭐ **And the warehouse now says “Check lights” where nobody ever chose a wire** (2026-09-16, [[WH-35]]). Addie: *“anyone that says white wire in warehouse right now lets get rid of that completley and just show them as Check lights which means check lights to see what there wire color currently is.”* `whWireLabel` read *whatever is stored, or else White* — so every house with nothing on file was shown as **White wire** and, because the build grouping is built on that label, was **built into the White pile**. That is older than the portal bug above and affected more houses. Unconfirmed houses now read **Check lights** on the chips, both build sheets, the recycle queue and the crew sheet, and form **their own build group** rather than being folded in with the real White ones. ⚠ A house whose wire IS recorded as White still says White — so confirming one is an ordinary edit and that row stops asking. ⛔ It stores nothing: no record is rewritten, which is why it was preferred over un-picking White across the book — it cannot lose a real answer. ⚠ Buffer stock is untouched; a warehouse extra with no wire already takes its own heading.
  - ⭐ **And a house whose COLOURS nobody saved is “Check lights” too — the Waiting on light colours block is gone** (2026-09-18, [[WH-41]]). Addie: *“On warehouse Waiting on light colours should not be a thing. We just add if they want a new wire with the light colors they have saved or just save wire color with check lights if thats not saved or add timer. There should not be a Waiting on light colours section though.”* The block listed every house flagged for a build with nothing in either colour field, under a heading reading *“Nothing can be made up until somebody fills them in”* — and that sentence is what she is objecting to, because it is false about the job she actually does. Such a house now heads an ordinary build pile named by `whCheckLightsKey`: **Check lights — Green wire** where the record knows the wire, and just **Check lights** where it does not.
    - ⛔ **It narrows [[WH-18]] and reverses nothing in [[WH-20]].** Nobody is dropped and nothing is hidden. Those houses keep their badge, their bins, their Notes cell, their **Mark Done**, their **Not needed** and their row on *both* printed build sheets — typed **House** now rather than **Blocked**, on a page of their own.
    - ⚠ **One vocabulary, not two.** The wire half has read *Check lights* since [[WH-35]] two days earlier and means the same thing: go and look at the bundle. Where **both** halves are unknown it is said **once** — `whGroupKey` composes “&lt;colours&gt; — &lt;wire&gt; wire”, so the obvious version heads that pile *“Check lights — Check lights wire”*, which reads as a rendering fault. Two thirds of the book has no wire on file ([[WH-36]]), so that is the commonest of these headings rather than an edge case.
    - ⛔ **No bulbs are ordered from it.** `computeColorDemand` is deliberately still gated on the colours: the build list is *who to make something for*, the demand total is *what glass to buy*, and counting a Check lights house there would have to invent a colour. The two lists disagreeing here is the right answer, not drift.
    - ⚠ **[[WH-27]]'s way out moved rather than being dropped.** *Only needed a timer* lived on the blocked row; it rides the build row now, offered only where there are **no colours AND** a timer is on file — anywhere else it is a control that means nothing.
    - ⚠ **And the tab's “Nothing needs to be built right now” note was widened in the same line.** It asked only about the colour groups and the blocked list, so a book whose only outstanding warehouse job was a timer showed that note with the **Timers** block below it never drawn. It asks about all three lists now.
    - ⚠ **Nothing on any record changed**, exactly as [[WH-35]] did not: this is what the warehouse is *told*, not what is *kept*, so filling a house's colours in is an ordinary edit and its heading heals itself.
  - ⭐ **And the White that was never chosen can be cleared, one sweep, on her evidence** (2026-09-16, [[WH-36]]). Addie, asked whether a blank Wire column just means White: *"Blank means we just didn't put it in becuase there bin is already made and couldn't go through each bin and sort out colors. But we will update it little at a time thats why we don't want to automatically assume someone should be white."* [[WH-35]] stops the warehouse *showing* an invented White; this clears the records that literally *store* one, because the portal bug above wrote `White` onto people who never picked it. **Customers → Bulk Updates → Wire colours nobody wrote down** reads her connected master sheet, lists every customer whose record says White while the sheet's Wire cell for them is empty, and clears only those — dry run first, then type `CLEAR`.
    - ⭐ **The sheet is the corroboration, and it is why no history archaeology is needed.** Field-level change logging only reaches back to 28 August while the portal bug shipped on 29 July, so there is a month with no log at all — but the Wire column covers every period, and it is the office's own record of what was actually chosen.
    - ⛔ **It only ever CLEARS, and only ever `White`.** The bug could not write Green, so a Green was typed by a person and is never touched; nothing in the sweep can set a colour on anybody. The worst it can do is ask a warehouse row to check the lights.
    - ⛔ **A customer with no sheet row is left alone.** An incomplete sheet is not evidence a record is wrong — only a row that *exists* with an empty Wire cell says the office recorded nothing. Those, and any the sheet and the record disagree about (record White, sheet Green), are counted and named but never cleared: that second kind is a real difference and **Compare** already offers it.
    - ⚠ **An ambiguous name is no match, not a weak one.** Names are matched through `dupNormName` (words sorted, so Last-First and First-Last are one key); two rows under one name resolve to nobody, or a shared name clears a stranger's wire.
    - ⚠ **It only ever writes what the dry run showed** — the delete step acts on the list already on screen rather than re-finding, so nothing she never saw can be touched. Same rule as the duplicate tools and the test-customer sweep.
    - ⚠ **The erasure half needs no new tool.** Where the portal bug *wiped* a wire colour instead of inventing one, the sheet still holds the real value and Compare already offers it as a difference — building a second importer for that would be a second opinion about the same column.
    - ⭐ **Measured before it was asked, off her own workbook**: 955 named people, **318 with a wire colour and 637 with none**. Of the 316 with a wire, 122 also have footage; of the 644 without, only **12** do, and **476** have no address or lights either — which is why WH-35 does not flood the build queue. It lands on roughly the 168 otherwise-complete rows missing only the wire, and "update it little at a time" is exactly what a *Check lights* row asks for, once, from somebody already holding the bin. `wire-sweep.test.js`, 23 checks that RUN the classifier, 9 sabotages red-checked.
    - ⭐ **And connecting the sheet now says how many PEOPLE it holds, not how many rows** (2026-09-16). Addie connected her workbook while this was being built and the line read *"Read 1058 rows straight from 2026 Client List (CURRENT - USE THIS ONE).xlsx."* She has **961 customers**. The other ninety-odd are the headings and the formatted-but-empty rows Excel keeps at the bottom of a sheet for ever — and a headline counting those invites the one reading that costs something: that the app cannot see a hundred people. `hlxWorkbookRowsAllSheets` returns a `people` count — rows carrying a **Name**, counted **after** the side sheets are folded in so somebody who exists only on Recycle is one of them — and `hlxSheetCountText` / `hlxSheetRowsNote` are the one wording both the Compare line and the first-connection line use. ⚠ **The raw count is kept, never replaced**: it is the half that says the whole file was read, so it moves into its own sentence and says what the difference is made of. ⚠ **And it falls back to rows when nothing counted people** — a workbook with no Name column returns `people: 0`, which is the wrong-workbook case that already has its own message naming the columns it could not find; *"0 people"* about a file that plainly read would be worse than the old wording. This is the same failure `hlxLoadConnectedSheet`’s own comment already records from the other end — *"924 rows"* reported confidently for the wrong workbook entirely. Suite 333, 10 sabotages red-checked; ⚠ one of them was **my own check being vacuous**: it asked whether `col["Name"]` appeared anywhere in the reader, and it appears half a dozen times, so a sabotage counting every row went straight through until the check was scoped to the counting loop.
    - ⛔ **And it reads whichever master sheet she has to hand, because the file route does not exist on her machine** (2026-09-17). Addie: *"The master sheet won’t add"* — and the screen was already telling her why: *"This browser cannot hold onto a file."* Connecting a FILE needs `window.showOpenFilePicker`, which exists in **Chrome and Edge on a computer and nowhere else** — not Safari, not Firefox, and **not on a tablet**, which is the machine this office has been caught out by before ([[MSG-05]]: the Inbox drag worked and there is no drag on a tablet). ⚠ **So the first version of the sweep was unreachable for her entirely**, and its refusal read like a missing step — *"press Use my master sheet above first"* — rather than a browser she cannot change. Compare has always accepted a **paste** for exactly this reason; the sweep asking for a file handle alone was an omission, not a rule. `wireSweepSheetRows` takes the connected file when there is one and the **Paste the whole sheet** box when there is not, finding the headings wherever they sit (a sheet can open with a title line), and the report names which of the two it read — a stale paste and a live file must never look identical on screen. ⚠ **A paste is the weaker source and it fails safe**: it carries one tab, so somebody who exists only on Recycle has no row, and no row means LEFT ALONE, never cleared. A partial paste is the same shape — fewer people reachable, none wrongly cleared. ⛔ **But a Wire column that arrived EMPTY is refused outright**, and that is the one case that could have done real damage: hidden, filtered out, or a copy that stopped short all give a Wire heading with nothing under it, and on that reading every customer with a row looks like somebody the office never recorded — so the sweep would clear **every real White in the book**. Her sheet carries 318 wire colours, so a sheet with none is not one to act on. ⚠ And the checks for all of this **ran after the summary had printed** in their first draft — eight of them, unable to fail the build, the trap this file names about Suite 10. They are awaited now. 7 sabotages red-checked.
  - ⭐ **AND THEN NOBODY IS ASKED FOR A WIRE COLOUR AT ALL** (2026-09-17, [[OPT-12]], superseding [[OPT-11]] — ⛔ **and itself superseded the next day by [[OPT-21]] for the QUOTE FORM half; the portal half below still stands**). Addie, once it was clear she cannot connect the master sheet on her machine: *"keep what lights they want but don’t add what wire color they want but push check lights then warehouse chooses what wire they have on file and will make it based on what wire they have."* ⛔ **FIVE DOORS WERE INVENTING A COLOUR, NOT ONE**, and the portal dropdown everything above is about was the smallest of them. The public quote form defaulted to `Any`; `quoteSaveDetails` stamped the same `Any` on the SERVER, which is the emailed-link path and the common one; **Add Customer and Edit Customer both opened on White with no blank option at all**, so every customer the office added was recorded White whether or not anybody had been near their bin; and the conversion prefill fell back to White whenever a quote carried nothing. That is why [[WH-35]]’s *Check lights* could almost never appear for a new customer, and it is the real reason the book is full of Whites. ⭐ **The light colours are untouched** — her sentence begins *"keep what lights they want"*, and only the cord is ours. ⭐ **Blank is a real answer now**: both office selects open on *— not chosen, warehouse will check —*, there is no default and nothing is required, so a wire colour exists only where somebody deliberately set one. ⛔ **And the removal is enforced rather than merely unwired**: `wireColor` is out of `PORTAL_WRITE_FIELDS`, so the public site cannot write it even if something tried, and out of `PORTAL_READ_FIELDS`, so the browser is never handed one. It is `internal` in the option registry — R-003’s own stated exception — which is what takes `quote` and `confirmation` off its consumer list and changed the frozen AGREED map for the first time since it was agreed. ⚠ **Nothing stored is rewritten.** A wire colour already on file still prints and still groups; what changed is that no new one is invented. ⚠ **And a Green house needs no checking** ([[OPT-13]]) — recorded, not built, because it was already true: nothing in the app has ever written Green by itself, so a Green was typed by a person and is evidence where a White is not. ⚠ `test/wire-colour.spec.js` is REWRITTEN rather than repaired — the control it drove is gone, which is the quote-card.test.js precedent — and the claim it could not make (that the browser is never even told) is handed to `portal-fields.test.js`, which can see the whitelist. Two drafts of that check were vacuous first: one read a call log that records no result, the other read a `var` that never reaches `window` because index.html’s portal script is one ES module.
  - ⭐ **AND THE SAME QUESTION IS ON THE INSTALL-DETAILS FORM** (2026-09-18, [[OPT-22]], the other door to [[OPT-21]] above). Addie: *“They should see Any, Green, White. With instructions on what to pick. If they click any or keep it at any then it should allow us to pick and require us to pick the wire.”* [[OPT-21]] put it on the member portal; this is the same three answers on the form somebody who is **not a member yet** fills in after approving — three pills in her order, **Any** already picked, **and the instruction copied from OPT-21 word for word** (*matches your gutter… green gutters take green wire*). Two doors telling somebody different things about one choice is how they start answering differently at each. ⛔ **“Any” stores nothing at all, and that one line is the whole design.** It is not a colour — it is her saying she has no preference, and the way to record that is to record nothing. A blank is already what the rest of the app understands: the warehouse heading reads **Check lights** ([[WH-35]]), the **Pick a Wire Colour** System Message with a picture of the house is raised ([[WH-40]]), and the **Convert to Customer** popup will not convert until the office picks one ([[WH-43]]) — which is the second half of her own sentence, already built the same day. ⚠ **Both narrow [[OPT-12]], and its argument is what makes them safe.** That ruling was refusing an **invented** answer: the old control defaulted to `Any` and **stored the word**, so most quotes carried a cord nobody had chosen. The question was never the fault. ⛔ **Absent, not blank.** Neither the browser nor the server writes `wireColor: ''` — a posted blank would **erase** a colour a re-quote had prefilled off the member's own record. ⚠ **Two copies of one rule, compared**: `qdWireChoice` in index.html decides what the radio posts, `quoteWireChoiceServer` decides what is stored (that callable is reached with nothing but a quote token, so the browser's answer is a suggestion), and `wire-pick.test.js` runs both side by side. ⛔ **The portal half is [[OPT-21]]'s** — its own control on the lights tab, its own spec, and nothing here reads or changes it. The **Changes** tab still has no wire control at all. ⚠ **And it puts back a property the White sweep already leans on**: `wireSweepClassify` keeps a White that came from a quote *because* that form defaults to Any, so a White on one is a customer ticking White. That sentence stopped being true when the control was removed; it is true again. `test/quote-wire-choice.spec.js` drives it in a real browser, because every claim here is a control on screen or a field in a save.
  - ⭐ **AND THE LIST ADDIE READS WAS STILL SAYING THE OFFICE PICKS IT** (2026-09-19, [[OPT-26]]). Addie, told the options list had not caught up: *"Fix the options list to say customers can pick it."* ⛔ **NOTHING WAS WRONG WITH THE APP, AND THAT IS THE WHOLE POINT OF THE ENTRY.** `internal` came off the `wireColor` entry with [[OPT-22]], so the REGISTRY had said for a day that the customer picks it, and every machine-derived half of `docs/what-we-can-record.md` — the destinations, the price line, the count — was already right. What was wrong was the ONE HAND-WRITTEN half: the *Asked at* sentence named a single door and said the office picks when they said Any, and the page's two groups (**What the customer tells us** against **What we work out ourselves**) were derived from **that sentence** rather than from the flag. One claim, two sources, and the typed one was winning. ⭐ **The grouping reads `internal` now** — the half with a gate behind it, since `audit()` refuses a non-internal option that no customer-facing artifact renders — and the generator **refuses to build** when the flag and the sentence disagree, in either direction, because an option marked internal whose prose says the quote form asks it is either a leak or a stale line and only a person knows which. ⛔ **And the committed page is compared against the registry on every run** (`node docs/build-what-we-can-record.js --check`, run by `options-audit.test.js`): *"Generated from js/options.js"* was only ever true of the RUN, never of the copy on disk, so that promise rested on somebody remembering one command. ⚠ **That promise is checklist row 216's, which is why it earned code.** That row sends her to this page to answer the one question no test can — *is anything sold today that has no row at all* — and tells her it *"cannot be out of date with what the software does"*. A stale copy there is not an untidy document; it is the wrong answer at the one moment she is checking by hand. ⚠ **The check writes nothing**: a gate that repaired the file would hide the drift it exists to report, and would edit the working tree during a test run. ⚠ **Nothing is reversed** — [[OPT-21]] and [[OPT-22]] both stand, and `confirmation` stays off `wireColor`'s consumers as the declared gap it already was. ⚠ **A stale claim went with it**: the `wireColor` comment in `js/options.js` still read *"`wireColor` is still out of PORTAL_WRITE_FIELDS and PORTAL_READ_FIELDS"*, written to scope OPT-22 to the quote door while OPT-21 was merging from a parallel session — and that ruling put it back on **both** lists within the hour. ⚠ **The portal is still not one of the eight destinations**, so it cannot be named in `consumers`; where a customer is ASKED is carried by the prose, which is exactly why the prose now has a gate on it.
    - ⭐ **And every stored White is swept, not only the uncorroborated ones** (2026-09-17, [[OPT-14]]). Addie: *"can we sweep all whites but in the future if they do save that they want white wire we will save it for [them]."* [[WH-36]] cleared a White only where the master sheet held a row with an empty Wire cell — a corroboration rule written while the belief was that ONE door had invented the colour. **Five had**, so a stored White is not evidence of anything and there is nothing left worth corroborating. ⛔ **Green is still never touched** ([[OPT-13]]); that asymmetry is the whole argument for why sweeping every White is safe and sweeping every wire colour would not be. ⭐ **The sheet is optional now** — it decides nothing, and only says how many of the cleared ones it happens to agree with, so the tool needs no file handle and no paste. That is what finally makes it work on the machine the office has. ⚠ The breakdown is still worth printing: the count the sheet AGREES with is the honest measure of what the sweep costs, and those are recoverable — **Compare** puts the sheet’s own answer back. ⚠ An empty Wire column no longer refuses the sweep, but is reported as *no comparison* rather than counted as agreement. ⚠ And only the exact word, trimmed: *Off White* is somebody’s own note.
    - ⭐ **And then only the ones NOBODY CHOSE** (2026-09-17, [[OPT-17]]). Addie, shown what a full sweep would take: *"Everyone should not have there whites sweeped. Quotes should definetly keep what they put on the form."* A White from their **quote**, a **re-quote** or the **Member Portal** is kept and named on screen; everything else goes. ⭐ This narrows the bullet above **on the same evidence that widened it**, and she is right: *a stored White is worthless as evidence* was true of the doors the OFFICE invented it at, and never true of a quote — that form’s default was `Any`, on the browser and the server alike, so a White on one is a customer ticking White. ⛔ **Nothing ever recorded where a wire colour came from** — the wall `lightsChangedVia` had to be built to get over. But the trail already exists in two collections: every quote and re-quote names its customer (`existingCustomerId`) and still holds the colour picked, and the portal wrote an Inbox message (`Wire Color Change`) on every change. So `wireSweepSources` reads records **already filed** rather than needing a new field — which is the only reason it can reach the houses that are already wrong. ⛔ `Any` is not a choice; it was the default, which is the customer not answering. ⚠ An ambiguous phone or email **keeps every household it could mean**: a kept White is visible and clearable later, a wrongly cleared one costs a trip through Compare. ⚠ And one caveat said out loud: the portal invented White too ([[OPT-11]]) and that invention wrote the same message, so a few kept ones are the bug rather than a choice. Kept anyway — the safe direction, and what she asked for.
    - ⛔ **And the Member Portal is NOT a second reason** (2026-09-17, [[OPT-18]], superseding [[OPT-17]] after one commit). Addie, once the portal half had been built and its one weakness was put to her: *"just get rid of all whites then unless its a quote or requote."* She took the caveat rather than the feature. **The portal invented White too** ([[OPT-11]]) — its dropdown prefilled the colour for anyone with nothing on file — and saving that wrote the very same `Wire Color Change` message a real choice writes. So the portal trail cannot tell an answer from the bug, and keeping on it would spare records nobody chose **while calling them chosen**, which is worse than sweeping them. A **quote** can tell, because its default was `Any`. ⚠ The message scan is **gone rather than unused**, and that is asserted on `wireSweepSources` rather than on the classifier: the red-check proved that putting the branch back into the classifier alone is a NO-OP, since nothing supplies the key — so the check has to refuse the Inbox read itself. ⚠ And **both spellings of the quote link** are read, `existingCustomerId` and the older `convertedToCustomerId`, or every customer converted before that rename is swept in spite of their quote.
    - ⭐ **And only the houses IN THE WAREHOUSE right now** (2026-09-17, [[OPT-19]]). Addie, reading a dry run that listed most of the book: *"it looks like its everyone that has whites that we would loose there whites. I only want people that are currently in warehouse with white lights to be refreshed."* ⭐ **The reason is the cost, which is what makes it the right scope rather than merely a smaller one**: a wrong wire colour only matters to somebody about to MAKE a bundle — those are the houses where *Check lights* gets answered, because a person is already at the shelf. Clearing the other ~900 asks a question nobody is in a position to answer, and empties records that were at least a guess. ⚠ So this is **a habit, not one sweep**: a house leaves the scope by being built, so the same button run next week catches whoever is queued then. ⛔ `wireSweepOnWarehouse` asks **`whBuildQueueGroups` — the tab’s own answer** — rather than testing `needsLightBuild` for itself: a second opinion about who is in the warehouse is how this sweep and the screen it is named after start disagreeing, which is the fault this whole thread has been about. ⚠ Called **once**, not per house — `whHouseBuildStatus` answers it for ONE house by building the whole queue, and asking that per customer is the ~950,000-comparison shape that has already locked a screen in this app. ⚠ The **blocked block and both timer lists** count as in the warehouse; buffer stock does not, because an extra has no customer record to clear. ⛔ And a **missing map sweeps nobody**, not everybody — failing the other way would look exactly like the sweep working.
    - ⛔ **And a fifth door was found by checking the answer rather than quoting it** (2026-09-17, [[OPT-20]]). Addie: *"So for the future the only people that are marked for white wire will have marked it themselves or we marked it correct?"* Running the census to answer her, rather than repeating what it claims, showed that **`employee.html` is not in it** — its `FILES` list is admin.html, index.html and functions/index.js. The crew portal carries its **own copy of `whWireLabel`**, and that copy still returned **White** for a blank while the office copy has said *Check lights* since [[WH-35]]; one render there skipped the label entirely and printed the raw field. ⛔ **The cost is not just a wrong word on a screen**: that label is **half the build group key** — a build is only "the same" if the colours AND the wire match — so the office filed blank-wire houses under *Check lights* while the crew portal filed them under *White*. Two screens, two piles, one house. ⚠ **And the gate lifted the crew copy as a dependency and never compared it**: the colour comparison hands `whWireLabel` to its sandbox and then only exercises the colour half, so every check stayed green through the drift. Both copies are now RUN over the wire half, the blank included — and the blank is asserted outright, not merely that the two agree, because two copies can agree on White and both be wrong. ⚠ **Dormant is not harmless**: the crew portal is unused this season, which is the same argument `silent-failures.test.js` already makes for sweeping it. Rules 1 and 2 of the census both cover it now.
    - ⛔ **And four MORE doors were still writing or printing it** (2026-09-17, [[OPT-16]]). Addie: *"I still see that white wire is still showing in warehouse."* Two things were true at once and only saying one would have been wrong. ⛔ **`openEditCustomerModal` filled the box with a White fallback**, and that form is opened dozens of times a day — so every save of a blank-wire customer wrote White back, and **a sweep would have been undone one save at a time, silently.** The others: the Add Customer form RESET opened on White; `renderRouteOrderedList` printed *Wire: White* for a blank; and the printed Needs Building sheet printed an EMPTY cell where the screen has read Check lights since [[WH-35]] — and a blank on paper says nothing when the one thing that row needs to say is go and look. ⚠ **The warehouse itself was right all along**: its chips, build groups and both sheets already went through `whWireLabel`. What she was looking at was records that really did say White, because the sweep is a button and nothing had pressed it. ⭐ **So the rule is CODE now rather than a habit** — §6’s own promotion rule, after finding these one at a time by eye over two days. The census in `warehouse-colours.test.js` refuses any `|| 'White'` in any source file, and requires every place a stored wire colour reaches a person to go through `whWireLabel`. ⚠ It is **named, never counted**: a ceiling on raw reads is the gate this repo has rejected twice. ⚠ And its first draft sat after `process.exit` and never ran — all five red-checks reported MISSED and the gate was worth nothing; the tell is a new section that passes the instant it is written.
    - ⭐ **And switching the member auto-reply on is one press** (2026-09-17, [[OPT-15]]). Addie: *"I already gave you a template to work with."* She had, twice — and being walked through *press this, then tick that, then Save* is the complaint. **Use the wording you gave us, and switch it on** creates the template, picks it, ticks the box and saves in one press. ⛔ **The press stays hers**: seeding it on page load would mean real customers start getting email because a page rendered. The tick box turns it straight back off. ⚠ It never overwrites wording she has edited — an existing template of that name is switched on as it stands. ⭐ And her closing *"This is auto- Reply"* was a **label, not copy**: the second paste of the same wording did not carry it, so the grey footer is gone and a check stops it coming back.
  - ⭐ **AND THE UNANSWERED QUESTION IS ANSWERED IN SYSTEM MESSAGES, OFF A PICTURE OF THE HOUSE** (2026-09-17, [[WH-40]]). Dax: *"if they dont answer it then there is a spot in our system messages that shows us a picture of their house and we can mark there wire type there and there is no default color so they dont get assigned a color until we go into system messages and assign them one."* ⛔ **“Check lights” is the right answer for a bin and the wrong one for a new house.** After [[OPT-12]] nobody is asked for a wire at all and the office form opens on *not chosen*, so every new house arrives carrying nothing — and [[WH-35]] then tells the warehouse to look in a bin that does not exist yet for a house that has never been hung. A **Pick a Wire Colour** notice is raised the moment a customer is saved with the wire genuinely blank (only that door, only when blank), carrying their `customerId`. The card shows the photo on their record, or Street View worked out from their map pin, and **White** / **Green** write straight onto the record.
    - ⚠ **The answer is read off the CUSTOMER, never off the notice.** The wire can also be set from Edit Customer, the member portal or the sheet sync, so a card that believed its own buttons would go on asking for something already answered — and pressing it would write over a colour a person had since chosen. A card whose customer has been removed says so and draws no buttons at all.
    - ⚠ **At creation only — never a sweep over the book.** ~637 customers have no wire on file and are deliberately left to be answered at the shelf, which is [[WH-36]]'s own *“we will update it little at a time”*. A notice each would bury the folder this one has to be noticed in.
    - ⚠ **It queues a rebuild, through `warehouseRebuildFields` rather than by setting the flag itself**, and dates it with `stampBuildQueued` like every other door that queues one — a house already built in the Check lights pile has to be built again now the wire is known. A refused customer write leaves the notice OPEN: a closed notice over a failed write is the one outcome where the question disappears and the answer never lands.
    - ⚠ **Two Google keys, and only one of them has Street View turned on.** The picture walks the same key list `rmFetchStatic` walks; a refusal tries the next key, while *no imagery here* is answered once and said plainly, because it would say the same on every key we own.
  - ⭐ **AND IT IS ASKED AT THE CONVERT TOO, BEFORE THE CUSTOMER EXISTS** (2026-09-18, [[WH-42]]). Addie: *“when they choose any or they don't choose any they just leave it at any that it notifies us when we push convert to costumer before it converts it will come up with a pop that says pick a wire color for costumer or something similar to that.”* Pressing **Convert to Customer** already opens a popup (the one offering *Convert automatically* / *Fill in manually*, listing what the quote is missing). It now carries a **Wire colour for this customer** picker, above the two buttons, and whichever button is pressed the answer lands on the new customer's record.
    - ⛔ **It adds a door and closes none of [[WH-40]]'s.** No default colour, the System Message still raised for a house left unanswered, the warehouse still reading *Check lights* ([[WH-35]]). What was missing is that the question was only ever asked AFTER the customer existed — the one moment somebody is already looking at that house was the one moment nobody was asked.
    - ⭐ **AND IT IS REQUIRED** (2026-09-18, [[WH-43]]). Addie, told it only asked: *“make it required for us to choose wire before we convert to costumer.”* Both buttons — *Convert automatically* and *Fill in manually* — are greyed out until a wire is picked, each saying why, and the handlers refuse again on the press because a greyed button is still reachable by keyboard. A refused press leaves the popup up rather than closing on nothing.
    - ~~⚠ **It asks, it never refuses.** *Not now — the warehouse will check* is a real answer and leaves today's behaviour exactly as it was. There is often genuinely nothing to answer from yet, which is [[WH-40]]'s own reasoning; a guard that blocked the conversion would have no way round it.~~ ⛔ **Superseded the same day by [[WH-43]].** The struck reasoning is kept because it is the cost she accepted, not a mistake: a house with no picture and nothing to check has to be left and come back to. **Cancel** is the way out.
    - ⛔ **The popup refuses; the Add Customer form does not.** That box stays optional, and its blank-wire branch is the only thing that raises [[WH-40]]'s System Message — requiring a wire there too would make that notice unraisable, which is WH-40 deleted by accident through a different ruling. A customer typed in from scratch is not a conversion. Edit Customer and the re-quote path are untouched for the same reason, and because two thirds of the book ([[WH-36]]) has no wire on file: requiring one to fix a phone number would lock ~640 records.
    - ⛔ **The blank option stays in the list, relabelled “— pick one —”.** Dropped, the select would open preselected on the first real colour and one press would save White onto a house nobody looked at — the invented colour [[WH-35]] and [[WH-40]] both exist to stop, arriving by accident through the very change meant to make somebody choose.
    - ⚠ **The options are read off the Add Customer select**, never typed into the popup — add a wire colour there and the picker offers it on the next render.
    - ⚠ **Both convert paths apply it AFTER `fillAddCustFromQuote`**, which sets that box from the QUOTE. Applied first, the quote's own blank overwrites the answer and the picker silently does nothing — and blank is a legal value here, so it would never throw.
    - ⚠ **The automatic path names the wire in its toast**, because that path never shows her the form: without it the one thing she was just asked for is the one thing she cannot see took.
  - ⛔ **And a second one, older and worse, in the portal's wire-colour dropdown.** It was prefilled with `addrDoc.wireColor || 'White'` and read back on save with no fallback — and `wireColor` is one of the three `WAREHOUSE_BUILD_FIELDS`, so whatever that control reads can queue a bundle rebuild. Two silent faults, both measured by running `warehouseRebuildFields`: a customer with **no** wire colour on file (`rbNormalizeWire` returns '' for anything the sheet spelt oddly) who opened the Changes tab to edit their **note** had `White` written to their record — a colour nobody chose and a rebuild nobody asked for; and a record holding a wire the dropdown cannot show fell to `selectedIndex -1`, so the save wrote `''` and **erased it**, rebuild and all. The radios directly below that select already avoid exactly this — an untouched control must never read as a change — so the select now follows the same rule: a disabled *— not recorded —* option when there is nothing on file, and a save that falls back to the record rather than writing a blank over it. ⚠ Covered by `test/wire-colour.spec.js` in a real browser, because the whole fault is what a `<select>` does with a value that is not one of its options — something no source check can see.
  - ⛔ **And building it found a real bug in the office history, fixed in the same push.** `specificOutlet` is a Yes/No field, and the rule that reads those answered `v ? 'yes' : 'no'` — but the portal's radios post the **string** `'No'`, which is truthy. So it was wrong in both directions at once: a customer switching *Specific outlet* from No to Yes produced **no history row at all**, while a record holding boolean `false` saved against a posted `'No'` — nobody touching anything — reported *“no → yes”* every single time. On the old code that was a wrong line in a log; on the new code it would also have been an email to a customer about a change they never made. Blank, `no`, `false` and `0` all read as no now, and anything else as yes — which keeps the older trap closed, because `''` and `false` still have to mean the same thing or every save reports its tick boxes changing. ⚠ Paired rule: `portalChangeValueText` in functions/index.js and `changeValueText` in admin.html, changed together.
  - ⚠ **Sides promise nothing about the price.** Changing them raises a re-quote, so that line says an updated price is coming rather than letting the template's closing sentence promise the work at the old figure.
  - ⚠ **The same change twice inside half an hour is one email**, fingerprinted on the wording rather than on which fields moved — so a red-then-blue correction still gets its own email, because a stale confirmation naming the colour they backed out of is worse than a second one.
  - ⚠ **The template is loaded by id, and a deleted one sends nothing** rather than wording she never wrote. If the body loses `{{change}}`, the list of what changed is appended anyway — the email can never fail to say what it is about.
- Changing light colors in the portal auto-queues the warehouse build (`needsLightBuild`) when the pattern actually changed.
- A light-color change made **after** the customer is already on a saved route auto-drops a "Lights Changed After Assignment" message into the Admin inbox — a human still has to manually deal with the route.
- Deleting a scheduled route automatically frees the affected houses back to the schedule pool.
- RSVP "no" auto-flags `needsLightRecycle`; RSVP "back next year" does **not**.
- **Only people who answered yes are scheduled or invoiced** (see §1 step 7, questions map RS-15, RS-17 and RS-22). Waiting does not turn an unanswered customer into a yes. ⛔ **AND THERE IS NO LEVER AT ALL — corrected 2026-09-19.** This line used to end *"the only lever is whether the RSVP has been marked sent"*, which stopped being true on 2026-08-27: the rule applies ALWAYS ([[RS-22]]), and `rsvpSentAt` decides nothing about who gets a crew. It is still worth setting, because it is the only thing separating *they have not replied* from *we have not asked them* — which is what makes **Schedule › Waiting on RSVP** actionable. ⚠ **That stale sentence had a cost**: checklist row 215 told her to press the season switch and confirm it refuses until the RSVP is marked sent, and it has not refused for three weeks. Fixed at v2 the same day this line was.
- **A yes comes from exactly three places**, and all three stamp a real reply: the member portal, the RSVP email link, and the office marking it on the customer's record. A bare stored `rsvpStatus: 'yes'` with no reply date behind it is *not* an answer — that shape comes from an import, a hand-edit, or the assumed yes written when a quote is converted, and `effectiveRsvpStatus` deliberately distrusts it (RS-19).
- **No email address is not an exception.** They are skipped by the send (counted, never silently), so they never answer, so they are never scheduled. Addie, 2026-08-27: *"anyone that doesn't have an email I don't want you to worry about those people... there are no exceptions."* Find them under **Customers → Filters → Email** (RS-18).
- **A customer converted from a quote this year is the one exception**, for two independent reasons she gave: converting *is* the approval, and they are deliberately never sent an RSVP (asking a first-year customer "will you be getting lights hung *again* this year?" reads wrong). It expires by itself — Start New Season clears the flag and the quote-join year is compared against the current year, so in 2027 they answer like anybody else. They carry an **"Approved — new this year"** badge beside their RSVP pill so the office can see why they are in without a reply (RS-20, RS-21).
- **When somebody pays off last season but has still never answered the RSVP, a note lands in the System inbox** — because that is the one moment nothing else reports: they quietly leave *Owes from last year* and are still not scheduled. It hangs off the invoices listener, so it catches a payment however it arrived (the Paid/Partial dropdown, a PayPal capture, or the importer), and is raised once per customer per season. Only for people who have said nothing — somebody who said no or Back Next Year has answered (RS-30).
- **Nobody held for last season's debt is chased automatically.** Addie sends those herself. The nightly run only emails a bill once every house on it is complete, and a held customer never gets there — so their bill sits on their portal, they are named under Schedule → Owes from last year, and they appear in the Unpaid/Partial email audiences (MON-34).
- **Owing money from last season keeps you out of the season too**, on top of the RSVP rule and independently of it — a yes is not a payment. Start New Season carries the unpaid balance onto the new bill as its own `kind: 'arrears'` line, and `isOutForSeason` holds them until the whole of that amount is covered by payment or credit. They are listed under **Schedule → Owes from last year** (§3, MON-31, RS-24).
- **And the RSVP says so to their face rather than promising a crew** (2026-09-01). A yes from a debtor used to end on *"We'll get you scheduled!"*, which is the one thing that was never going to happen for them. It now names the amount and the season and says the install cannot be booked until it is settled — on both screens, because the follow-on message is where that promise actually lived. Their yes is still recorded, nothing is sent (so it is not MON-34's chase), and an invoice that cannot be read reports nought and leaves the old wording alone. Full reasoning in §3.
- A legacy customer record without a `portalToken` gets one minted automatically the first time they're looked up.
  - ⛔ **And a token that could not be SAVED is never put in an email** (2026-09-13). Minting is a write, and a write can be refused. `getOrCreatePortalToken` in `admin.html` used to swallow that and hand the freshly minted token back anyway — so the office sent a real customer an RSVP link that belongs to **no record at all**. They tap Yes, `findByToken` matches nothing, and to them it looks exactly like they already answered. It is silent at both ends: the office reads a green *Sent*, and the Errors row can only say *"no customer matches this link"* — which is what every RSVP failure row in the 8–11 September log says. ⚠ **CORRECTED 2026-09-18: those rows were NOT this.** All nine of their tokens are stored on the right customers and every one of them has an answer on file — the label was the badge naming people before the customer list had loaded (see *An empty customer list is "not loaded yet"* in §the Errors folder). The guard below is still right for the failure it describes; it just was not what those rows were.
  - ⭐ **The server already had the right rule and wrote it down.** `ensureToken` in `functions/index.js` re-reads after a failed write — somebody else may have minted one in the gap, and *theirs* is the one that is stored — and failing that sends a link with **no token** *"rather than one that cannot work"*. The browser copy now does the same. Change one and change the other; **Suite 332** runs both against the same refused write.
  - ⚠ **No token is a safe answer, and that is why this works.** All four callers already write `(token ? ('?token='+token) : '')`, so the customer gets the plain portal address and signs in with their phone and surname exactly as they would from the website. A working sign-in beats a one-tap link that records nothing. The failure is reported through `console.error` → `__huAdminErrorSink` → the Errors folder, rather than being discovered from a customer weeks later.
- A nightly run that needs a person (an error, or a bill with no email to send to) leaves a **Nightly Billing Needs You** note in the Inbox. A clean run leaves nothing, and shows only on Automation → Last 10 nightly runs. A run that stops firing altogether is caught by Health Check's 36-hour check. ⚠ Until 2026-09-18 this line said the owner was texted through Twilio. That never worked, and nothing in the app sends a text now ([[QT-48]]).
- Every morning at 8, `cloudinaryUsageWatch` reads how much of this month's Cloudinary credits are used. At 80%, and again at 95%, it leaves one **Photo Storage Needs You** note in the Inbox. If Cloudinary has switched the account off, it leaves one that day. That is what happened on 9/9, when uploads failed with "cloud_name is disabled" and nobody had been warned ([[PROC-34]]). Every photo on a quote or crew sheet lives in Cloudinary.

---

## 9. Things that look automatic but aren't (or no longer are)

- **Quote photos**: Street View auto-lookup was retired. `frontPhotoUrl` is `null` on every new public quote — but it's *not* dead. Staff add/replace/markup the photo by hand directly on the quote card in Admin, and it carries across to the customer record on conversion. (An earlier internal note flagged the admin reads of `frontPhotoUrl` as dead code to remove — that note was wrong; removing those reads would have broken the working manual-photo feature. Confirmed by the code comment in `index.html`: "Automatic Street View photo lookup was retired — photos are added by hand on the quote card in the admin.")
- **The two opt-out flags, and what each one does NOT stop.** Both live on `jobAddresses` and both are deliberately narrow.
  - `smsOptedOut` (+ `smsOptedOutReason`) — set automatically when somebody replies STOP to a text, or by hand via the **Don't text this customer** tick in Edit Customer. It hides the "Send as text instead" button on the quote card. It does not affect email.
  - `noAutomationEmails` — the **do-not-send list** (added 2026-08-21). Set two ways, both writing the same field: the *Don't send* button beside a name in Automation Emails → Preview & Send, or the **Don't send this customer marketing emails** tick in Edit Customer. Cleared by *Allow again* in that panel's "Show who I've excluded" view, or by unticking. Read by the Preview & Send recipient list, which is now the **only** automation-email sender — the older Send Template modal was deleted on 2026-09-04 (see *Filter, then select everyone under the filter*). Somebody on it is dropped from the list before rendering, so **Select All cannot reach them**; their tick is also dropped the moment the list redraws if they were ticked before being added; and the send loop checks a third time at send time.
  - **Where a preference is visible.** `CONTACT_PREFS` in `admin.html` is the one list of ways somebody has asked not to be contacted, and three screens render from it: the two tickboxes in Edit Customer, a red chip per preference on the All Customers row, and a muted line on the printed invoice (*"Contact preferences: no text messages."*). Somebody who has asked for nothing gets no line at all — printing "preferences: none" on every invoice trains the eye to skip the place the real ones appear.
  - ⚠ **The invoice prints preferences and can never act on them.** `contactPrefsNote(d)` returns a finished string, and `buildInvoiceDocHtml` is handed that string rather than the flags — so nothing in the invoice builder can branch on a contact preference, because it never receives one. Suite 128 asserts the builder names neither field directly. The Edit Customer tickbox says outright that they still get their invoice and account notices, since the one dangerous misreading of that box is that it stops their bill.
  - ⚠ **`noAutomationEmails` never stops a bill.** It is named for its scope on purpose — the obvious name (`emailOptedOut`) invites someone to wire it into the nightly invoice run, and a customer who asked to stop getting marketing would then silently stop being **billed**. Nobody chases an invoice that was never sent. Neither `functions/index.js` nor `buildInvoiceDocHtml` has ever heard of the field, and Suite 128 of `run-all.js` fails if either learns it.
  - ⚠ The four other email-send handlers in `admin.html` (`sendRsvpEmailBtn`, `sendBulkUpdateEmailBtn`, `pibSendUnpaidBtn`, `pibSendPaidBtn`) have **no markup** — every id is in `KNOWN_MISSING_IDS`, so they return at their first line. That is the only reason they carry no guard. Suite 128 fails if any of them ever gets markup, so whoever builds one has to decide about the list first.
- ⭐ **THE WHOLE RSVP, IN ONE PRESS** (2026-09-07, RS-53). Dax: *"We want one button for the
  entire rsvp"*, and *"we need everyone to get the right email and hve it sent to the right
  spot."* **Automation Emails → Templates → Send the whole RSVP.** The season RSVP used to be
  three screens — the ordinary email here, the Not Paid one under Invoices, and the text list
  below — and the one send that must reach everybody exactly once is the worst possible place
  to rely on somebody remembering the order.
  - **What one press does.** Plans the whole book, shows the breakdown, then sends the
    **ordinary RSVP** to everybody who is straight and the **Not Paid RSVP** to everybody who
    owes from last season. Marks `rsvpSentAt` once, at the end, and redraws the text list.
  - ⚠ **It is not a second sender.** It calls `etSendTemplateRun`, the same loop the ordinary
    Send button uses. It decides *who* and *which template* and nothing else.
  - ⛔ **It refuses entirely until the invoices have loaded, and that is the most important
    line in it.** Before that read lands `houseOwesFromLastSeason` answers false for
    everybody — so an ungated press posts the ordinary *"will you be getting lights hung again
    this year"* email to every customer carrying a balance, saying nothing about the balance
    and handing them a Yes button that cannot put them on the schedule. ~950 wrong sends from
    one press, silently. It says which tab to open rather than looking like nothing happened.
  - ⚠ **Both templates or neither.** Sending only the half that has a template leaves the
    other half unasked with nothing on screen saying so — "send the whole RSVP" having sent
    some of it is the failure this button exists to remove.
  - ⚠ **Nobody is in two lists.** Straight, owing, to-be-texted, do-not-send, already
    answered and first-year are six disjoint outcomes, and the suite asserts that as a
    property rather than case by case.
  - ⚠ **Check first runs the same planner and sends nothing**, so what is on screen is what
    sends — the same reasoning the Preview & Send preview and its send loop already share.
- ⭐ **ONE SENDER, HOWEVER MANY TEMPLATES A RUN NEEDS** (2026-09-07). The send loop used to
  live inside the *Send to N selected* click handler, so any second button could only have
  reached it by growing a second copy — which is the failure this repo already fixed once by
  DELETING a second sender (RS-52). It is now `etSendTemplateRun`, **moved rather than
  retyped**, and every rule in it is the shipped one: the do-not-send gate at send time, the
  quote token, the add-on block, the referral block, the per-kind subject. The button
  delegates and keeps only its own validation, confirm and marking.
  - ⚠ **It deliberately does not mark the RSVP sent.** A run may be several passes over
    several templates, and `rsvpSentAt` is one fact about the *season*, not one per pass.
    Marking inside would stamp it twice and report the season live before the second half of
    the book had been written to. The caller marks, once, at the end.
  - ⭐ **AND IT NAMES WHO IT FAILED FOR, SO THEY CAN BE SENT TO AGAIN** (2026-09-09,
    [[EM-01]]). Addie, after a send where 392 did not go out: *"We need to be able to send it
    again to failed recepients."* The report said 392 had not been emailed and named **nobody**,
    so the only way to reach them was to send the whole book a second time — mailing everybody
    who already had it twice. `etSendTemplateRun` now collects a `{id, name, email, why}` row
    for every failure and hands them back; **⚠ Some emails did not go out**, a red card under
    *Send the whole RSVP*, lists them and sends to only those people.
    - ⚠ **Why it is worth more than an unsent email usually is.** `SEASON_ELIGIBILITY` is
      `confirmed-only` and `seasonRuleIsLive()` is true, so a customer who was never asked
      cannot answer, and `isOutForSeason` therefore has them **off the routes, out of the build
      queue and off the schedule**. An email that quietly did not arrive is a house no crew is
      sent to. That is why the card says so in as many words, and why `loadEmailSendFailures`
      is eager at login rather than waiting for something to draw it.
    - ⚠ **The list is kept per template, never as one list of ids.** *Send the whole RSVP* runs
      the sender **twice** — the ordinary RSVP, then the Not Paid one — so a merged list would
      send the ordinary email to somebody who owes from last season, the exact mix-up that
      button exists to prevent. Each pass stores its own `templateId` and the re-send looks the
      template up fresh; one deleted since is **reported and its people kept**, never dropped
      and never quietly sent something else.
    - ⚠ **The runner does not save the list itself, the button does.** A save inside would let
      the second pass overwrite the first, leaving only half the book sendable — asserted, and
      red-checked.
    - ⚠ **A retry replaces the list, it never merges.** Somebody who got through has to leave
      it, or the card asks her to keep emailing people who already have it — and a card that
      cries wolf is one she stops opening. An empty result clears it.
    - ⚠ **Both ways of counting a failure record a person.** A recipient with no email (nothing
      was ever sent) and a refused send both increment `failed`, so recording only one would let
      the card read "392 did not get it" over four names. The gate counts the two against each
      other; a red-check that renamed one of them went straight through the first version.
    - ⭐ **AND THE CAUSE WAS FOUND: GMAIL WAS REFUSING THEM FOR GOING TOO FAST** (2026-09-09,
      [[EM-02]]). The refusal, read off EmailJS: *"Gmail_API: User-rate limit exceeded. Retry
      after 2026-09-09T21:44:42.819Z (Mail sending)"*, against sends taking **0.603s each**. It
      was never the EmailJS quota — 1,025 requests were left. Gmail counts the **rate**, and
      this loop fired the next send the instant the last one returned: about 1.7 a second,
      sustained across the whole book.
      - ⚠ **Carrying on is what turned one refusal into 392.** Every send behind the limit was
        refused too, each spending an EmailJS request to be told the same thing — and the Not
        Paid pass ran afterwards and lost all 19, because the limit is on the **account**, not
        the template. That is the "0 of 19" the office saw.
      - ⭐ **AND IT IS EVERY SENDER NOW, NOT JUST THIS ONE** ([[EM-08]]). Addie: *"I just
        want it to make it so we never have this happen again."* It was true of **one
        sender out of five** — `sendBulkUpdateEmailBtn`, `sendRsvpEmailBtn`,
        `pibSendUnpaidBtn` and `pibSendPaidBtn` were still firing back to back, so the
        **invoice and receipt runs** would have hit the identical refusal on an identical
        loop. `emailSendPaced` carries the rule and a gate counts that all four call it; the
        wait budget is shared across the run rather than renewed per message.
        ⚠ **The RSVP runner keeps its own inline copy on purpose** — it was already
        shipped and working, and Addie's rule for this merge was *"make sure no code is
        changed unless we need the code changed."* The cost is two copies, guarded by a
        check that both read the SAME three constants (comments stripped, because each
        name also appears in the prose explaining it). Fold them together only if that
        runner is touched for its own reasons.
      - ⭐ **AND EVERY SENDER NAMES WHO IT FAILED FOR** ([[EM-09]]). Addie: *"it should
        also note whos email failed to send this is the biggest peice."* Four of the five
        reported a bare COUNT — including the **invoice and receipt** runs, so a customer
        whose bill never arrived was invisible and never chased. All five now record a
        row per failure, plus everybody left untried when Gmail stops the run.
        ⚠ Four of them are **listed but not re-sendable from the card** (`resend: false`):
        their body comes from a box on their own tab, so there is no saved template to
        re-render. The card names the tab instead — a button that silently does nothing
        is worse than one that says it cannot.
      - `EMAIL_SEND_GAP_MS` (1000) paces it; `emailSendRetryAfter` reads Gmail's refusal and
        **stops the run**, recording everybody untried so *Send again* resumes exactly where it
        stopped. One pass being stopped stops the other, and the passes behind it are recorded
        rather than dropped.
      - ⚠ **The gap is a floor, not a target.** A send already takes ~0.6s, so a 950-customer
        RSVP now takes ~25 minutes. That is the right trade: the season's RSVP is sent once, and
        a slow send that reaches everybody beats a fast one that reaches half. **Do not lower it
        to speed a send up** — the cost of being wrong is not a slow send, it is a customer who
        is never asked and whom `isOutForSeason` then drops from the season for not answering.
      - ⚠ **The retry time is what tells the two causes apart**, so it is shown in local time
        and in words (`sendStoppedNote`): minutes away is the rate limit and waiting works;
        hours away is the day's sending cap and the rest go tomorrow.
      - ⭐ **AND A SHORT REFUSAL IS WAITED OUT RATHER THAN HANDED BACK** (2026-09-09,
        [[EM-03]]). The second refusal named a time **minutes** away — the rate limit
        clearing — so the send now sits through it and carries on by itself rather than
        stopping and asking the office to press the button again. Bounded three ways, or
        the tab looks busy for ever: a wait under `EMAIL_MAX_AUTO_WAIT_MS` (15 min), at
        most `EMAIL_MAX_AUTO_WAITS` (6) in a run, and only when Gmail named a time.
        - ⚠ **The length ceiling is what keeps the two causes apart.** A rate limit clears
          in minutes; the day's cap clears at midnight Pacific and no wait inside one run
          fixes it, so a long one stops and the rest go tomorrow. The count ceiling is
          about being readable: a send throttled every few customers would run for hours
          looking healthy, and nobody watching can tell slow from stuck.
        - ⚠ **The retry wraps the send only, never the message build** — rebuilding asks
          `referralOfferFor` about one customer twice and double-counts them in
          `noReferral`. Asserted by COUNT: a check that only asked whether the first call
          sat outside the loop passed with a second one added inside.
      - ⚠ **Only a refusal about RATE halts the run.** An ordinary bounce or a bad address skips
        that one person and the send carries on — a parser that stopped on any failure would
        halt the season's RSVP over one bad address. `emailSendRetryAfter` is **run** against
        the real string above rather than matched, and the silent side is checked as carefully
        as the catch.
    - ⭐ **AND WHO HAS BEEN ASKED IS NOW WRITTEN DOWN PER CUSTOMER** (2026-09-09,
      [[EM-04]]). Addie: *"the people that have already got the email should not get it
      again"*, and *"We need to determine the fails I though that's what health check was
      for."* Neither was possible, because **nothing recorded who a send reached** — the
      office's own RSVP left no trace on the customer, so Firebase simply did not hold
      the fact and the refused customers could not be told apart from the reached ones.
      - `rsvpEmailedAt` is stamped on a successful RSVP send. **The mechanism already
        existed for the other send**: `arrearsRsvpEmailAt` has been stamped by the
        server's arrears chase since it was built, with her rule already in its comment
        ("ONCE PER CUSTOMER PER SEASON, EVER") and Start New Season clearing it. This is
        that, applied to the send the office actually presses.
      - `rsvpWholePlan` skips **either** stamp and counts them as *Already emailed this
        season*. Reading only one re-asks everybody the automation already reached.
      - ⚠ **Only an RSVP is stamped.** An invoice or a receipt is not the season's
        question, and stamping one makes somebody look asked when nobody asked them.
      - ⚠ **A failed stamp never fails the send.** The email has gone; the worst a lost
        stamp does is offer a duplicate later, which is the safe direction — the opposite
        mistake is a customer never asked at all.
      - Health Check row **The RSVP never reached these customers**. ⚠ **It is SILENT
        until at least one send has been recorded** ([[EM-07]]) — with no stamp on
        anybody, "never reached" is not a finding about customers, it is the app having
        no data, and the row would list the whole book on an evening the RSVP had gone
        out fine. It shipped without that guard and Addie's question is what found it.
        Either stamp counts as a record. ⚠ It reverses HC-03,
        which said not to add a row because she did not open the panel — that complaint
        was fixed the day after, when approve/deny shipped, and she has now asked for
        this by name (R-024). ⚠ It is a **different question** from `seasonRuleDrops`:
        that lists people who were ASKED and said nothing, their decision; this lists
        people who were NEVER ASKED, our failure.
    - ⭐ **HOW THE MISSED ONES ACTUALLY GOT THEIR EMAIL** ([[EM-05]]): from **EmailJS's
      own error emails**, which carry a resend button. Addie: *"they have resend buttons
      in every error email it says there was 401 error email's I can resend those
      tomorrow."* EmailJS holds the authoritative per-message record of what was refused;
      this app holds none for that run. Re-sending there reaches exactly the 401 and
      nobody else — a second whole-RSVP press would have mailed everybody who DID get it
      a second time.
      - ⚠ **A guess at the boundary was considered and dropped.** "Nobody after Laura
        Checketts got one" was offered and then withdrawn, and nothing was built on it:
        marking the wrong people as already-asked means a customer who is never asked,
        whom `isOutForSeason` then drops from the season.
      - ⚠ **A resend from EmailJS is invisible to this app.** It never passes through
        admin.html, so no stamp is written and those customers keep appearing in
        `rsvpNeverReached`. The row's own note says so.
      - ⭐ **AND SHE CAN TELL THE APP IT IS DONE** ([[EM-06]]). *"So if we resend tomorrow
        will it move passed people who have already been sent email?"* — the two routes
        answer that differently, and that is the thing to be clear about. **EmailJS's
        resend touches only the messages that failed**, because a successful send raised
        no error email, so it cannot reach anybody who already got it. **The app's own
        Send the whole RSVP would mail the whole book again**, because nobody from that
        run carries `rsvpEmailedAt` — the stamp did not exist when it ran.
        `rsvpMarkAllAsked` closes the gap: it stamps everybody the planner would have
        written to, so the app stops offering to ask them again and the row goes quiet.
        ⚠ It marks the **planner's** list, never the whole book, and takes a dry run then
        a typed word — a customer wrongly marked as asked is never asked again this
        season, while a missing stamp only ever costs a duplicate.
      - ⭐ **AND ONE PERSON AT A TIME, WHICH IS HOW THE JOB ACTUALLY ARRIVES** ([[EM-10]],
        2026-09-10). Asked what she can get out of EmailJS for those resends, Addie's
        answer was **individual error emails only** — no list anywhere. That rules out
        both of the things that existed: a paste box has nothing to paste, and
        `rsvpMarkAllAsked` is *wrong* when only SOME have been emailed, because it stamps
        the whole planner list. **Mark one person as asked**, on the same card, is the
        per-person half: a search box, and a tick beside each customer still waiting.
        - **Search by the address, not just the name.** An error email names ONE address;
          the name in it is ours and may be spelled any number of ways, the address is
          the customer's own. Matching either, ignoring case.
        - ⚠ **The Undo is the safety here, not a typed word.** The bulk button writes ~950
          records and earns its `ASKED` prompt; this writes one record she is looking at,
          so a visible Undo beats a confirm she would clear hundreds of times and stop
          reading. Undo writes `null`, the same spelling Start New Season uses.
        - ⚠ **A row marked in this session stays on screen, greyed.** The stamp moves that
          customer out of `plan.standard` the instant it lands, so a plain redraw would
          drop the row and take the Undo with it one frame after the press — the MSG-15
          trap. They stay until the page is reloaded.
        - ⚠ **It reads `rsvpWholePlan`, never `jobAddresses`.** A second definition of
          "waiting to be asked" is how this list and the Ordinary RSVP count above it
          start disagreeing about the same customers.
        - `rsvp-mark-one.test.js` runs all of it against a fake DOM and Firestore rather
          than matching source; 12 sabotages red-checked, including one the first draft
          MISSED — a text check for the refresh call survived the guard around it being
          changed to `if(false)`, so it is a spy on the real renderer now.
      - ⭐ **AND A WHOLE PASTED LIST, BECAUSE SHE IS KEEPING ONE** ([[EM-11]], 2026-09-10).
        Addie: *"Can you check whos not ticked off in the admin portal for RSVP?"* — and under
        it her own send log, ~900 lines of `Name,Sent,Times sent,Ticked off in app?` with that
        last column empty. **Check a whole list you sent outside this app**, on the same card,
        is what fills it. Paste it, press **Check this list**, and every pasted name is sorted
        into a bucket: already recorded as asked, already answered, **not recorded**, no email
        on file, do-not-send, new this year, or could-not-be-matched.
        ⚠ **This revises EM-10's "a paste box has nothing to paste" on its PREMISE, not its
        logic.** EmailJS still hands her no list; she turned out to be keeping one herself,
        outside it. A paste box is useless only while there is nothing to put in it.
        - **It reports. It never bulk-writes.** Each not-ticked row carries the SAME
          `rsvpMarkOneAsked` button as the list above, with the same Undo. One press that
          stamped every pasted name would be the bulk button's all-or-nothing mistake wearing
          a list, with no typed word in front of it.
        - **Names are keyed the way `dupNormName` keys them — words sorted** — so the sheet's
          "Meier Larna" and the app's "Larna Meier" are one person, which is her own rule that
          two names match only when one of them is surname-first. An apostrophe does not split
          a name; a typo is not a match.
        - ⚠ **A name held by two customers resolves to NEITHER, and is named.** Six names in
          the real book belong to two rows; ticking the wrong one is worse than ticking neither,
          because the one named is then believed and the other is never chased.
        - ⚠ **Every bucket that needs a human is listed by name; the two that do not are
          counted.** On her real log ~900 rows carry no action, and burying the handful that
          matter underneath them is the cries-wolf failure in a new place. The not-ticked names
          are also offered back as pasteable text, because the question was a spreadsheet column.
        - ⚠ **`rsvpWholePlan` gained `answeredList` and `newThisYearList` beside its two
          counts.** They were counts ONLY, so a pasted name in either was indistinguishable from
          a name the plan had never seen — and somebody who had already REPLIED would have been
          reported as still needing a tick. The counts and the lists are asserted equal, because
          they are written a line apart.
        - The comparison re-runs no predicate of its own: it asks which of the plan's own lists
          holds that customer, filed in the plan's order, first bucket wins. 13 further sabotages
          red-checked; the only one not caught by the check written for it was caught by three
          siblings.
        - ⭐ **And one button ticks the whole not-ticked list** ([[EM-12]], 2026-09-10). Addie:
          *"will this tick all the people that are not ticked?"* — and what it is for:
          *"so I can send out emails to people that need there email sent out through the send
          button you created to all the people who aren't ticked."*
          ⭐ **So the tick is the NARROWING and Send the whole RSVP is the send.** That button
          already skips anybody carrying `rsvpEmailedAt`, so ticking the people her log says
          were emailed is precisely what leaves it aimed at the ones who still need it.
          ⛔ **No second sender was built on this report, and none should be** — one job, one
          sender. The narrowing was the only part missing.
          - ⚠ **Her own pasted names, and only the NOT-recorded bucket of them.** *"Should only
            tick people I added above."* Each excluded bucket is a different way to write down
            something untrue about a real person: no email on file (we hold no address),
            do-not-send (we are forbidden to write to them), new this year (an RSVP we never
            send), an ambiguous name (whichever twin came back first).
          - ⚠ **The same lock as the all-or-nothing button** — a confirm naming the count and
            what it leaves alone, then `ASKED` typed out. It is SAFER than that button rather
            than merely equal, because that one stamps the planner's whole list sight unseen
            while this one can only stamp names she supplied and can see above the button.
          - ⚠ **The waiting list is drawn in FULL, uncapped**, so the number on the button is
            the number of rows she is looking at. Capping it would tick names she never saw —
            the sheet ledger's own shipped bug. The informational buckets stay capped.
          - ⭐ **Its own gate caught a real bug**: the result line was written before the redraw,
            and the redraw writes its own count into that same line — so the press read
            identically whether it saved three hundred records or none, a refused batch
            included. Redraw first, result last. 11 sabotages red-checked.
          - ⭐ **A Tick-all can be taken back** ([[EM-14]], 2026-09-10). `rsvpMarkOneRecent` — the Undo
            behind the one-at-a-time button — is only ever added to by that button, so a bulk tick had
            **no undo anywhere**: those customers left every waiting list at once and the way back was
            editing records one by one. **Undo that — put those N back** appears after a tick.
            - ⚠ **No typed word on the way back**, deliberately: ticking wrongly loses a house a crew
              never visits, un-ticking wrongly costs one duplicate email. The lock belongs on the
              dangerous direction only.
            - ⚠ **It holds the ids the server took**, not the ones it set out with — a refused batch
              left them unticked, and un-ticking those would write null over another send's stamp.
            - ⚠ **A refused undo keeps what it was undoing**, so it can be pressed again. Session-only,
              and the button says so.
          - ⭐ **An ambiguous name names both customers** ([[EM-14]]). Five on the real book match two
            customers each; the row said *matches 2 customers — not resolved* and gave her nothing to
            act on, the search box being no help when both share the name. It now shows both with the
            address and email that separate them. **Naming both is not picking one** — the refusal to
            resolve is unchanged and still asserted.
          - ⭐ **And the report redraws itself when customer data changes** ([[EM-13]], 2026-09-10).
            Addie ticked 495 off, the result line said *Ticked off 495 of 495*, and the list beneath
            still read 495 NOT ticked — so it looked like a failed write. It was not: a second press
            of **Check this list** showed 495 recorded, 170 already answered, **0 not ticked**.
            ⚠ **`jobAddresses` is rebuilt wholesale by its listener**, so the tick's optimistic
            mirror is thrown away, and `rsvpWholeRenderBreakdown` — the only thing that redraws this
            report — is wired to buttons, not to customer data. The screen could sit stale with
            nothing to tell it from a refused write.
            - **Quiet**, so it corrects the list under her but never the line saying what the last
              press did. A person pressing a button still gets the count.
            - **Never blanks a report she is reading**: an unready plan changes nothing rather than
              clearing the box on a transient, since an empty report reads as "found nothing".
            - Mapped to the automation panel, so it draws only while that tab is open.
            7 sabotages red-checked — one of which caught the fixture for the blanking rule being
            vacuous, because a report built unready is already empty and cannot show being cleared.
        - ⭐ **THE WHOLE RSVP, 200 A MORNING, SENT BY THE SERVER** ([[EM-16]], 2026-09-10).
          Addie: *"we need to make sure we don't run into this situation in the future. Can we
          make a calendar for RSVP emails that will only send 200 emails a day until we send them
          all out?"* The situation was a send of ~950 that Gmail cut off partway, which then took
          a pasted spreadsheet of 673 names to reconcile. **Automation Emails → Send the RSVP a
          few hundred a day**: Build the plan, then a 9 AM Cloud Function works down it.
          - ⭐ **THE BROWSER DECIDES, THE SERVER SENDS.** `rsvpSendSkipReason` ([[EM-15]]) and the
            paid/unpaid split rest on six rules that live only in admin.html —
            `audienceNeverAsked`, `audienceQuoteJoinYear`, `isRequote`, `enrollmentYearOf`,
            `effectiveRsvpStatus`, `houseOwesFromLastSeason` — three needing `quotesCache` and one
            needing every invoice. So the queue is decided once, written to
            `settings/rsvpSendPlan` carrying a template per person, and `runRsvpDailyBatch` is a
            pipe that sends the names it was handed. ⚠ **Copying those rules onto the server**
            would put six new drift surfaces on the one send that has to reach everybody exactly
            once, and the server's copy is always the one nobody looks at.
          - ⭐ **IT IS ATTACHED TO HER OWN TWO TEMPLATES, BY ID.** Her follow-up: *"Can you make
            sure it is attached to the RSVP automation emails I created and will send out both
            depending on who paid and who did not pay?"* The first version looked them up by the
            exact names "RSVP Email" and "Not Paid RSVP" — a second opinion, because
            `rsvpWholeTemplates` finds an RSVP template by its CONTENT (any `{{rsvp_*}}` token) or
            its folder and tolerates the ordinary one being renamed. A renamed template was found
            on the screen and not on the server: the card would show a plan of several hundred and
            the 9 AM run would refuse every morning, in silence. The ids are resolved on the screen
            that can NAME the two it picked, and the card names them with a count each.
          - ⭐ **AND SHE CAN PICK THEM ([[EM-36]], 2026-10-26).** Two dropdowns on the Daily send card —
            *Already paid up — send* and *Owes from last season — send* — each offering every template a
            customer can answer from (the three-button tokens, the one-link `{{rsvp_button}}`, or the
            RSVP folder), with *Automatic: <name>* as the first option. The picks are saved on
            `settings/rsvpSendPlan` and honoured inside `rsvpWholeTemplates`, so **Send the whole RSVP**
            and **Check first** follow the same choice. ⛔ A pick also rewrites the plan's own
            `standardTemplateId` / `arrearsTemplateId` in the same write, so an armed plan sends the new
            template the next morning with no rebuild — the card and the 9 AM run can never name
            different emails. A pick that names a deleted template falls back to Automatic and says so.
          - ⭐ **AND A PAY-YOUR-BILL WORDING CAN BE THE RSVP ([[EM-37]], 2026-11-06).** Addie: *"On RSVP I
            cannot choose the template."* A template that opens the customer's portal — `{{pay_button}}`,
            `{{portal_link}}`, `{{portal_button}}` or `{{view_portal_button}}` — now counts as one they can
            answer from (the portal asks the season question itself, and somebody who owes is asked the
            moment they pay, [[RS-40]]), so it can be picked for either half. A Venmo button alone cannot.
            ⛔ The 9 AM run renders on the server, so `rsvpEmailBodyServer` fills those four codes, the two
            Venmo codes (no pre-filled amount — this run has no bill in hand) and `{{message_link}}`; before
            this it would have mailed "{{pay_button}}" as typed. The card lists in red any code a picked
            wording carries that the morning send still cannot fill (`{{amount_due}}`, `{{houses_block}}`…),
            and a wording that cannot be answered from is shown greyed in the dropdown with what to add,
            never simply left off the list.
          - ⭐ **AND THE CARD SAYS HOW FAR THE SEND HAS GOT ([[EM-38]], 2026-11-09).** Addie: *"Can you show
            on RSVP how many are on hold and how many RSVP's have gone out until they are all out?"* The top
            of the card reads *Gone out so far — N of M* with a bar, then *Still to go — N (a paid up, b owe
            from last season (on hold))*. "Gone out" is the stamp the 9 AM run writes, never the plan minus
            the waiting, so somebody who answered before their morning came is counted as dropped rather
            than sent. Once nobody is left waiting the bar and counts are replaced by one green *All out*
            line and Finishes reads *done*; an empty plan never reads as finished. A template save also
            redraws this card now, so a rename or an added pay button shows in the pickers at once.
          - ⭐ **ONE BAD ADDRESS DOES NOT HOLD THE DAY BACK ([[EM-39]], 2026-11-09).** The 9 AM run of
            9 November stopped at sent 0 because the first customer's email address was malformed and
            EmailJS refused it. A refusal still stops the run when it is the ACCOUNT saying no (Gmail's
            limit, [[EM-02]]) — but an address that fails the shape test is *no email* on both the card
            and the server, a present-but-unsendable one is a NAMED skip in the run's error list with
            *fix it in All Customers*, and a refusal that names the recipient skips that person and
            carries on. Three recipient refusals in a row still stop the run. The card prints how many
            addresses could not be sent to, in red. Nothing is stamped for a skipped address, so a
            corrected one goes out the next morning.
          - ⭐ **ASK AGAIN ([[EM-40]], 2026-11-09).** The plan asks each person once, which left ~259
            people still on hold (unanswered, some also unpaid from 2025) with nothing left to send them.
            Tick *Ask again* on the Daily send card, set how many days old the last email must be
            (default 7), and rebuild: everyone still unanswered goes back on the plan, Not Paid wording
            for those who owe and the ordinary one for the rest, 200 a morning, until they answer. The
            setting is saved on the plan (`remind`, `remindAfterDays`) and the 9 AM run reads it there.
            A reminder stamps `rsvpRemindedAt` and `rsvpRemindCount`, never `rsvpEmailedAt`, and the
            latest of the three stamps is what the days rule measures from. The card says how many on
            the plan are reminders. ⚠ Off, the old rule holds: once asked, never asked again.
            [[EM-41]] records the next step she asked for and which is not built yet: three automatic
            waves (early September, early October, 1 November), each its own template, unanswered only.
          - ⚠ **SEND TODAY'S NOW WAITS FOR THE SERVER (2026-11-10).** The button called `runRsvpDailyNow` with the browser's 70-second default, so a 200-email press said *deadline-exceeded* while the server (allowed 540s) went on sending. It waits 560s now, and a timeout says the emails are still going and NOT to press again — a second press could start a second run on people not yet stamped. run-all Suite 433.
          - ⭐ **ONE ROUND, THEN IT SWITCHES ITSELF OFF ([[EM-42]], 2026-11-10).** A plan is one round: anybody stamped since its `builtAt` is skipped for the rest of it, whatever the Ask-again days say. When a run walks to the end of the list (nobody left, not stopped, no failure except a named bad address) it writes `enabled: false` and `lastFinished: true`, the card says everyone has been sent, and nothing goes at 9 AM until somebody rebuilds and ticks it again.
          - ⭐ **THE SEPTEMBER AND OCTOBER SENDS ([[EM-43]], 2026-11-10).** The Daily send card's *Season calendar* holds two pickers per send (paid / owes), saved as `waves.sep` / `waves.oct` on `settings/rsvpSendPlan`. On the first weekday of the month, the first time admin is open that day or later in the month (`rsvpWaveTick`, from `runHealthCheckAuto`'s login-and-ten-minute tick), it builds a fresh plan exactly as Build the plan does — Ask again on at one day — with that send's two emails, turns the 9 AM send on, and marks itself (and any earlier send) `startedFor` the year. Only inside its own month; both emails or it does not start; a start replaces the saved plan. The final call stays this card, by hand.
          - ⚠ **9 AM, NOT 10.** The unpaid chase and the quote nudges are both on 10:00, and three
            batches on one Gmail account is the limit this exists to stay under.
          - ⚠ **NOT A BROWSER TIMER.** A drip that stalls because nobody opened a tab is a season
            where half the book is never asked — the same failure wearing a calendar.
          - ⚠ **NOTHING RECORDS WHO IS DONE.** `rsvpEmailedAt` on the customer is the one record,
            so a queue walked past stamped names costs nothing and one plan serves all season.
          - ⚠ **THE CAP IS COUNTED IN SENDS, NEVER IN ROWS WALKED.** Counting rows makes a plan
            whose first 200 names are stamped send nothing on day two and report 0 — which reads
            as everybody having been asked.
          - ⚠ **A REFUSAL STOPS THE RUN** rather than burning 199 more attempts on an
            account-wide limit, and stamps nobody, so tomorrow carries on from there.
          - ⚠ **A PLAN FROM ANOTHER SEASON IS REFUSED.** Start New Season clears every stamp, so a
            leftover plan would re-send last year's RSVP on last year's paid/unpaid split.
          - ⚠ **THE STALE-PLAN COST IS SHOWN, NOT HIDDEN.** A customer added after the plan was
            built is not on it, so the card counts and NAMES them and offers the rebuild. Nothing
            rebuilds itself: a plan that silently reorders between two mornings cannot be checked
            against what she saw yesterday.
          - ⚠ **THE PRIVATE KEY IS THE ONE THING THAT CAN MAKE ALL OF IT SILENTLY DO NOTHING.** The
            browser sends with the public key, so **Send the whole RSVP** can work perfectly while
            the 9 AM run cannot send a single email. The card checks for it and says so in red.
          - ⭐ **IT CLOSED A DOUBLE-SEND HOLE ON THE WAY PAST.** `runArrearsRsvpBatch` skipped
            `arrearsRsvpEmailAt` alone, so anybody the office's own send had already asked would get
            the Not Paid email on top — the harassment that block's own header warns about, from the
            one direction it was not guarding. It reads both stamps now, as `rsvpWholePlan` always has.
          - ⚠ **AND THE RENDERER IS SHARED, NOT COPIED.** The RSVP body builder moved out of the
            unpaid chase into `rsvpEmailBodyServer` so the drip would not be a third copy — the
            `{{photo}}` and `{{link}}` pairings in this repo are both about two renderers drifting.
          - ⭐ **A CODE TYPED WITHOUT ITS UNDERSCORES STILL RENDERS** (2026-10-14). Dax: *"the rsvp is showing this: {{rsvpyesbutton}} {{rsvpbackbutton}} {{rsvpnobutton}} instead of the actual buttons"*. The live RSVP template had the three button codes saved without underscores and every renderer matches the exact spelling, so the email carried the codes as text. The template was corrected in Firestore, and `canonicalEmailCodes` (admin.html) / `canonicalEmailCodesServer` (functions/index.js) now put the spelling of the RSVP and referral codes back — case, spaces, underscores and hyphens ignored — at the start of `resolveLinkTokens` and `rsvpEmailBodyServer`, when a template is saved, and in `etTemplateIsRsvp`. Anything else, `{{link:her words}}` included, is left as typed. run-all Suite 380 runs both copies and requires the same answer.
          - ⚠ **THE OFFICE'S OWN BUTTON WARNS BUT NEVER REFUSES** (`rsvpWholeSendWarning`). A guard
            that blocks a legitimate send has no way round it at all. It is its own function because
            the check for it was weak: a red-check proved `/total > RSVP_DRIP_DEFAULT_PER_DAY/` stays
            green with `false &&` in front of it.
          - ⭐ **IT HAS A TAB OF ITS OWN, NAMED RSVP.** Addie: *"Make a new tab in automation
            email for RSVP for this send 200 for each day"*, then *"put it in it's own tab on
            Automation Email named RSVP"*. It started as a card under **Templates**, which is
            where the RSVP send already lived — but a card at the bottom of the tab somebody
            opens to EDIT an email is not where anybody looks to find out whether today's batch
            went out, and "how many are left" is asked on days when no template is touched.
            ⚠ **Send the whole RSVP stays on Templates**: it is one press beside the templates
            it sends, and moving it would break the one route the office already knows.
            ⚠ **The tab draws on open**, the way the Invoices tab does — `rsvpDrip` is a
            deferred render and `flushPendingRenders` fires on the PANEL opening, so switching
            tabs inside an already-open Automation Emails would otherwise show nothing.
          - ⚠ **AND WITH NO PLAN IT NAMES ONLY ONE NEXT STEP.** The card used to read *"Nothing
            is sent until you switch it on or press Send today's batch now"* — and both of those
            are REFUSED until a plan exists (the button answers "There is no plan to send", the
            switch refuses to arm). So the one sentence saying what to do next named two presses
            that cannot work. It names **Build the plan** alone. That is this repo's "a message
            that is on screen and cannot be true" failure, which it has paid for at least three
            times, so the no-plan branch is asserted rather than only corrected.
          - ⭐ **WHICH BUTTON IS GOLD MOVES WITH THE NEXT STEP** (`rsvpDripSetButtons`). Addie
            asked twice for *"a button that lets us send 200 emails a day"* when both the button
            and the schedule were already there — which says the card was not making either
            obvious, not that they were missing. Before a plan exists **Build the plan** is
            gold; once one does, **Send today's 200 now** is, and it NAMES the cap rather than
            the queue. ⚠ This is the measure tool's own lesson (MR: two commit buttons, one
            gold, and the gold one is the one that got pressed, so houses ended up priced with
            no footage). ⚠ **Exactly one is gold after every transition, in both directions** —
            a class added and never removed leaves both gold, and the red-check proved a
            spot-check in one order cannot see it.
          `rsvp-daily-send.test.js`, 137 checks, 57 sabotages red-checked across two passes.
          Four of its own checks were caught being weak by those passes, and one sabotage was a
          no-op that retired a dead guard.
    - Each row carries its own reason rather than the run's last one, so the next occurrence
      names itself. 10 sabotages red-checked across the two passes.
  - ⚠ **The `{{quote_` prefix inside it is built with `String.fromCharCode(123,123)`.** Suites
    lift a function by counting braces from its signature, so two unbalanced opening braces in
    a string run the count off the end and the whole function reads as **missing** — the suite
    then skips or passes vacuously rather than failing. Inside the old click handler nothing
    lifted it by name, so it never mattered; as a named function it does. Same reasoning as the
    `$$` column being built with `String.fromCharCode`.
  - ⚠ **Suite 128's do-not-send checks were repointed, not weakened.** They asserted the gate
    sat inside the *listener*, which is where it happened to live rather than what must be
    true. They now assert it is in the thing that actually mails, that the slice was found at
    all (so they cannot pass vacuously against an empty string), and that the handler reaches
    the sender instead of calling `emailjs.send` itself — a second loop growing back inside
    the handler is the two-senders failure rebuilt one level down.
- **Sending the texts through a bulk tool** (Automation Emails → RSVP → *Text the RSVP*, 2026-09-21, [[RS-67]]). Addie: *"I'll send out all texts through google workspace bulk text."* Three buttons on that card, and they answer three different questions.
  - **Copy pending phone numbers** (was *Copy every phone number* until 2026-09-24, [[RS-72]]; it never copied everybody) — the recipient list of people still to answer, one per line, digits only with any leading 1 dropped so the tool sees one shape. Anybody who replied **STOP is left out**, and the line underneath says how many. A number that is not 10 digits goes in exactly as it is and is named, so an odd one can be looked at rather than silently lost.
  - **Who has no number** — the people a text can never reach, listed on screen with their email and address, and copied as a sheet. `"n/a"` and `"none"` in the phone column count as no number. Anybody with an email is still in the RSVP email; anybody with neither has to be rung.
  - **Copy everyone's links — for a spreadsheet** — one row per person: Name, Phone, Email, Do not text, Their RSVP link, Their referral link, **Text message**. The message column is the same wording the Copy button produces, ready for a mail merge or a bulk send.
  - ⚠ **STOP means two different things in those two places, deliberately.** On the numbers list it is an exclusion, because that list is pasted straight into a sender and a marker nobody reads protects nobody. On the sheet they are kept, marked **DO NOT TEXT**, and sorted to the very bottom — the sheet is read, and dropping them would lose them from the one list meant to reach everybody.
  - ⚠ **The referral link is a column, never part of the text.** A second address takes the message past one 160-character segment, and two links in front of somebody with one question to answer is what the /a/ page exists to avoid. They get the referral offer on the page they land on.
- **Copy their phone numbers, straight off the email filters** (Automation Emails → Preview & Send recipient list, 2026-09-24, [[RS-68]]). Addie: *"filter out pending numbers on automation email then RSVP then text the RSVP."* Set **RSVP Status → Not answered yet**, send the RSVP, then press **Copy their phone numbers** beside Select everyone matching and paste the column into the bulk texter. It copies **whoever the filters match** (not the ticks, not the search box), digits only, one per line — including people with **no email**, whom the email just skipped, and it says how many of those there were. STOP replies, the do-not-send list and anybody with no number are left out and each is counted on the line underneath. Numbers only: the per-person RSVP links are on the Text the RSVP card's link sheet.
  - **A batch at a time** ([[RS-69]], same day). Both copy buttons — this one and Text the RSVP's *Copy pending phone numbers* — now open a panel: **How many at a time** (default 50), **Separate with** one per line (the default since [[RS-73]] — a column, not a paragraph) or commas, the current batch shown in a box, and **Previous batch / Copy batch N / Next batch**. Opening the panel copies nothing — only **Copy batch** does ([[RS-72]]). If the browser refuses the copy the numbers are left selected in the box and the line says press Ctrl+C. The size and separator are remembered on that browser — the size is saved as she types it and applies straight away, and a blank box goes back to the saved number ([[RS-71]]). There is no cap: the batch is whatever she types. ⚠ **Text the RSVP no longer batches at all** ([[RS-84]], 2026-10-15) — this panel is the Automation Emails list's. ⚠ **Copy their phone numbers** on Automation Emails copies whatever the filters match, so it warns when **RSVP Status** is not *Not answered yet* — on All it is the whole book ([[RS-72]]).
  - **The batches are kept, and each one has a Sent tick** ([[RS-75]], same day). Addie did not want the list re-cut from whoever is pending each time. This replaced [[RS-74]] from earlier the same day, which left anybody already copied out of the next opening — that re-cut the list too. The first press saves the list (`settings/phoneBatchRun_rsvp` for Text the RSVP, `settings/phoneBatchRun_et` for Automation Emails) and every later press reopens that same list, on any computer, at the first batch not yet ticked. Each batch has an **I sent batch N** tick, saved with when and who, and a row of batch numbers shows which are done (✓, green). Somebody who answers after being batched stays in their batch. People who become pending later are counted and offered as **new batches at the end**, never slotted into a batch already made. Once any batch is ticked the size is locked; **Start a new list** rebuilds from who is pending (or what the filters match) now, and asks first when ticks would be lost. ⚠ **NARROWED 2026-10-15 ([[RS-82]])**: on **Text the RSVP** the people pending and on no batch are added as new batches at the end the moment the panel opens — nothing to press, every earlier batch and every Sent tick untouched, and the line says how many. Only the Automation Emails list still offers them.
  - **Texted people stay off new lists** ([[RS-78]], same day). Ticking a batch **Sent** also stamps `rsvpTextedAt` on every customer on those numbers, so **Start a new list** (and either copy button) leaves anybody texted this calendar year out and says how many. Under the batches, *Already texted some of these?* takes a paste of numbers, or **I texted everyone on this list up to and including <name>** — the list is alphabetical, so that marks everybody through that person (anybody on Unanswered excepted, since an earlier list did not hold them). With nothing ticked yet, the list is made again straight away without them. ⚠ **NARROWED 2026-10-13 ([[RS-80]])**: on **Text the RSVP** a new list holds everybody still pending, texted or not, and says how many were already texted; the take-them-off box is hidden there. Only the Automation Emails list still leaves texted people out.
  - ⛔ **NO BATCHES ON TEXT THE RSVP** ([[RS-84]], 2026-10-15; supersedes [[RS-82]] and [[RS-83]] below, and [[RS-69]]/[[RS-75]] above for this list only). Addie, an hour after the tick list went live: *"It looks like we still have batches. We no longer need batches we can do it all at once now."* **Copy pending phone numbers** on Text the RSVP now opens one list: everybody still to answer who has a phone, texted before or not, one **Copy all N**, the tick list (tick the last person you texted, everyone above is ticked with them, **Submit** saves, **Put the last N back** undoes it) and **Start over — show everyone again**. No size box, no batch numbers, no per-batch Sent tick. The list is whoever is pending *now* on every open; the only thing kept on the saved document is the marks, and a mark for somebody who has since answered is dropped. Submit still stamps `rsvpTextedAt`; Start over clears the marks and nothing else. **The Automation Emails phone list keeps its batch panel.** The two bullets below describe the batch-era version and are kept for their reasoning.
  - ~~**Everyone on hold is on the batches, texted or not** ([[RS-82]], 2026-10-15).~~ Superseded the same day by RS-84 above: with no batches there is no end to add new people to. Its reason survives — the list is everybody still to text, on every open.
  - ~~**Where she stopped** ([[RS-83]], 2026-10-15).~~ The tick list it describes lives on in the all-at-once panel (RS-84 above): tick the last person you texted, everyone above is ticked too, nothing saves until Submit, and only the rest are shown. What went is the batch panel it sat inside and the **Everyone at once** button, which is now simply how the list opens.
  - **Names next to the numbers** ([[RS-70]], same day). An **Include names** tick box, on by default: number first, then the name (`8015550111 Ann Smith`), because her paste box is labelled "Numbers, names". Number, a space, then the name, in both layouts ([[RS-73]]). A comma in a name becomes a space so one person cannot split in two. Untick it for bare numbers; remembered on that browser.
- **Everyone's own two links, as a spreadsheet** (Automation Emails → RSVP → *Text the RSVP* → **Copy everyone's links — for a spreadsheet**, 2026-09-21, [[REF-44]]). Addie: *"is there any possible way I can send everyone there own link and there own referal link?"*
  - ⚠ **Not from one copied message, and this is the part worth understanding.** Each RSVP link carries that customer's own token — it is what signs them in and records their answer — and each referral link carries the token that credits their $25. One message pasted to everybody would sign every customer into the same account and credit every referral to the same person.
  - **So there are three ways to get everyone their own, and all three already work:**
    - **Preview & Send** sends one email per customer in a single press, each with their own links filled in. Nothing to copy at all.
    - **A mail merge** — press this button, paste the sheet into Google Sheets or Excel, and use a Gmail mail-merge add-on. Still one copy and one paste, but the merge sends a personalised email per row.
    - **One at a time** — *Copy the finished email* on Preview & Send, which is right for a handful.
  - **What the sheet holds:** Name, Phone, Email, Do not text, Their RSVP link, Their referral link — tab-separated with a heading row, one row per customer still waiting to answer, sorted by name.
  - ⚠ **No phone is needed to be on it**, unlike the texting list on the same card: an email does not need one, and requiring one would drop exactly the people this is for. Anyone who has already answered, and anyone in their first year, is still left out.
  - ⚠ **It makes a link for each person, so it writes to each of their records** — that is why it names the count and asks before it starts, and why it can take a moment on a big list. If any row comes back without one of its two links the line underneath says how many.
  - ⚠ Somebody who replied **STOP** stays on the sheet with **DO NOT TEXT** in its own column. STOP means do not text them; it says nothing about email, and dropping them would lose them from the one list meant to reach everybody.
- **Sending one by hand: copy the finished email, not the template** (Automation Emails → Preview & Send, 2026-09-21, [[EM-24]]). Addie: *"I don't have a automation to go through so I just have to copy and paste it."*
  - **Pick the template, pick somebody in *Preview Against*, then press *Copy the finished email*.** That is the copy with the codes already filled in. Copying out of the **Body** box in the editor above gives you the template — the version that still says `{{rsvp_link}}` — and that is what arrived in a real customer's inbox on 2026-09-21, reading `{{referral_link}}` and `{{rsvp_link}}` exactly as typed.
  - ⚠ **Neither code was broken**, and it is worth knowing before anybody goes looking: every sender fills them in, and a code with nothing behind it comes out **empty**, never as its own characters. Characters mean the text never went through a sender at all.
  - ⚠ **The links belong to the member in *Preview Against*.** Each one carries that person's token, which is what signs them in and records the answer against them, so one copied email cannot be sent to the book. The status line names whose copy it is.
  - **It pastes into Gmail with the buttons intact**, because the clipboard carries the HTML as well as the text. Anywhere that cannot take HTML gets the text version, where each address is written out after its own label — `Answer here: https://…` — rather than the label alone. It used to copy the words and drop every address, so a pasted RSVP said Yes / No / Back Next Year with nothing behind any of them.
  - ⚠ **If anything could not be filled in, the line under the button names it.** A code nothing knows about is copied through as itself, which is the very thing this was reported for.
- **Filter, then select everyone under the filter** (Automation Emails → Preview & Send, rebuilt 2026-09-04). Dax: *"in automated emails make it so you can filter who you see then you can select all so it selects everyone under the filter you chose."* Both halves of that sentence already existed and the send still reached the wrong people, for two separate reasons.
  - **There were two send screens, and the obvious button opened the worse one.** Every template card carries a green **Send**; it used to open a *Send Template* modal with a search box and nothing else — no audience filters, no Select All, no preview, no quote tokens or photos, and no record that an RSVP had gone out. The good screen was behind a small outline **Preview & Send** button at the top of the tab, which nobody presses when there is a Send on the card itself. The card now opens Preview & Send with that template already chosen, and the second modal is **deleted** rather than left as a door somebody could still walk through: two senders over one book is a set of rules that holds or does not depending on which button was pressed, and nobody would ever find out which.
  - **Select All was losing ticks in silence.** The recipient list is rebuilt by `innerHTML` on every keystroke, and the ticks lived only in the checkboxes — so filtering to 312 unpaid customers, pressing Select All, then typing one name into the search box to check it left exactly **one** tick standing. The send went to one person while the count line still said 312, which looks exactly like a send that worked. The selection is held in `etSelectedRecipientIds` now and survives every repaint.
  - ⭐ **A filter drops whoever it excludes; the search box drops nobody.** That asymmetry is the design and it is not a nicety. Choosing an RSVP template quietly sets *New vs returning* to Returning precisely so Select All cannot reach a first-year customer, and a selection that outlived a filter change would carry them straight past that guard. So on every render the selection is pruned to the audience — **after** the do-not-send list and **after** the no-email split, so somebody added to that list loses their tick the moment the list redraws rather than depending on the send loop's last gate. The search box only decides what is *drawn*.
  - **The number on the button is the number that sends.** The *N selected* pill, the **Send to N selected** button, the confirm dialog and the send loop all read the same set, so they cannot drift. Select All names its own scope (*Select all 312 shown*), Clear selection empties the whole selection rather than only the visible rows, and **Clear filters** puts every filter — and the search box — back through the same reset the panel opens with, so the do-not-send line can never be forgotten in a second copy.
  - **The count line says when a search is hiding people**: *"312 members match these filters. — Showing 1 of them while you search. Everyone you have ticked stays ticked."* A shorter list with an unchanged tick count is exactly where somebody assumes the ticks went with it. A search matching nobody says how many still match the filters and how many are still ticked, instead of the old *"no members match this search and these filters"*, which read as the filters having come up empty.
  - Ruling [[RS-52]]. Suite 307 of `run-all.js` **runs** the renderer — whether a tick survives a repaint is state, not source — and Suite 128 §4 asserts the deleted sender cannot come back and that the template card really does route to the surviving one. 10 sabotages red-checked.
  - ⚠ **AND THE TWO "LAST YEAR" FILTERS WERE ASKING THE WRONG SOURCE ENTIRELY** (fixed 2026-09-05). Dax: *"when i push paid last year or didnt pay last year is shows no members match these filters which is not true… everyone paid last year other than the like 20 people we marked as not paid last year."* He was right.
    - ⛔ **THE SOURCE COULD ONLY EVER SPEAK AFTER A SEASON RESET.** `audiencePaidLastYear` and `audienceOrderedLastYear` read a `yearlySnapshots` document's `invoices` array — and the **only** thing that writes that array is **Start New Season**. Every other document in that collection is the finance snapshot (`computeYearTotals`: revenue, expenses, ccSpending, debt, netWorth, and no invoices at all), which `lastSeasonSnapshotFrom` correctly refuses. So before a reset there is no snapshot with rows, both filters answer `null` for **everybody**, and the audience is empty — with a book full of customers who plainly did pay.
    - ⭐ **THE ANSWER ALREADY EXISTED AND THE REST OF THE APP WAS ALREADY USING IT.** `houseOwesFromLastSeason` reads the carried arrears off the **live** invoice — the same rule behind Schedule → *Owes from last year*, the portal's season hold and `arrearsOutstanding`, and the thing the office actually marks. Reading a snapshot here was a SECOND answer to a question this app had already settled, and it was the quieter one. Same shape as `payerHouseOf` and `houseIsOnTheBill`: one rule, every caller asks it. **Unpaid = owes from last season. Paid = a returning customer who does not.**
    - ⚠ **THE LIVE ONE ON PURPOSE.** A snapshot is frozen at reset; the arrears moves when somebody pays. A chase-the-unpaid send built off a snapshot goes on naming people who have since settled, which is worse than not sending it.
    - ⚠ **A FIRST-YEAR CUSTOMER IS `null`, NEVER "paid".** They were not billed last season, so "they paid" is a claim nobody can make — and `null` keeps them out of **both** filters rather than quietly padding the paid audience with people who were not there. `audienceNeverAsked` is the same union the RSVP send uses; the $30 fee box alone is narrower than it looks.
    - ⚠ **AND "NOT LOADED YET" IS NOT "PAID".** `houseOwesFromLastSeason` answers false on an empty `invoiceById`, which alone reads as everybody having paid — for the second after login, on the filter that decides who gets chased for money. The load is checked first, and both filters say they cannot answer instead.
    - ⭐ **The message named the wrong cause, which was worse than saying nothing.** It read *"no saved snapshot from last season yet … until Start New Season saves one"* — telling the office to run an **irreversible whole-book reset** to fix a filter. It now says the invoices are still loading, which is the only reason left and fixes itself. A check exists whose only job is to fail if `Start New Season` is ever named there again.
    - Suite 307 §8–9 of `run-all.js` RUNS the filter against fixtures — every claim here is about what a lookup resolves to for one customer, and the old version was green under source checks the whole time it was answering `null` for the entire book. 6 sabotages red-checked.
- **Every email carries a subject line** (added 2026-08-31). Addie: *"I need a subject on all them... we just need them to know it a christmas light RSVP."* Sixteen of the twenty `emailjs.send` calls in `admin.html` passed **no subject at all** — twelve of those are dead UI (`quickEmail*`, `bulkAuto*`, `rsvpInclude*`, `pib*`, every id in `KNOWN_MISSING_IDS`), and the four live ones now carry one, as do both server sends in `functions/index.js`. Only the quote emails ever had one, which is why quotes look right in an inbox and the RSVP did not.
  - **Each template has its own Subject box** (Automation Emails → Templates). Blank falls back to a standard subject chosen by what the template *is*: an RSVP gets *"Your Christmas lights this year — a quick yes or no"*, a billing template gets *"Your Highlighting Utah invoice"*, a quote gets *"Your Highlighting Utah quote"*. The fallback is what makes this work today — no template saved before 2026-08-31 has the field.
  - ⚠ **The EmailJS template's own Subject field must say `{{subject}}`.** One EmailJS template serves every send in this app (they all read `#emailjsTemplateId`), so the subject cannot be set per-email over there — it has to travel with each send. If that box holds fixed text instead, none of this reaches anybody.
  - ⚠ **A receipt must never inherit the RSVP subject.** "A quick yes or no" on top of a bill is worse than a blank subject, which is why the fallback is chosen by kind rather than shared. `email-subject.test.js` runs the builders and asserts the *requirement* — that an RSVP subject names Christmas lights and reads as a question — rather than the exact sentence, so rewording it is not a failing build.

- **Who can actually be emailed** (`custCanBeEmailed`, added 2026-08-21). An invoice only ever goes out by email, and Automation Emails drops anyone without an address before any other filter runs — so a customer with no email silently misses their bill *and* every RSVP. **All Customers → Filters → Email** finds them ("No email — cannot be contacted"), and a red **No email** chip marks them on the row.
  - ⚠ **Only the primary `email` field counts.** Every sender reads `d.email` — the nightly invoice run, both automation-email senders, the quote nudge. `email2` exists so a customer can *sign in* to the portal with it and is never written to, so a record holding only a secondary address cannot be emailed by anything at all. Those rows get an amber **Secondary email only — move it up** chip instead, because "No email" beside a visibly present address reads as a bug rather than as a field to fix.
  - **Automation Emails → Preview & Send says it too, at the moment of sending.** The recipient list used to drop these people on its first line, before any filter ran, so the count read *"312 members match these filters"* whether it had dropped nobody or forty — an RSVP that missed forty people looked exactly like one that reached everybody. They now flow through every filter and are removed at the end, and the count line reports it: *"— 40 left out: no email address on file. Find them under Customers → Filters → Email."* Nobody's mail changed; they were already excluded and should be.
  - ⚠ The exclusion is **not** applied in the do-not-send **manage view**, or somebody with no email who is also on that list would be hidden from the one screen that could take them off it. And an empty recipient list says they matched but cannot be written to, rather than "no members match these filters", which would send the office back to check filters that were fine.
  - ⭐ **A filled box is not an address** (2026-09-12, from the Errors folder). `custCanBeEmailed` used to ask only whether the field was non-blank, so a record holding something EmailJS refuses — two addresses in one box, a space, a missing `@` — counted as reachable. The Errors folder caught what that costs, twice in two days: *"1 of 258 failed. The email service said: The recipients address is corrupted"*, then the next day *"1 of 1 failed"* with the same words. That second row is the failure card's own **Send again to the ones it missed** button arriving back at the same unsendable address, and it can be pressed for ever, because EmailJS's wording names no part of the problem and nothing to do about it. The rule now asks `emailAddressProblem` — the same structural check the quote card and `quotesToNudge` have always used, so both halves of the app finally agree about who is reachable.
    - It refuses what **cannot** be an address, never what merely looks odd. It is *not* `emailTypoSuggestion`, which guesses that `gmai.com` meant `gmail.com` and deliberately only ever warns — a guess about somebody else's address must not block a real send, so `sam@gmai.com` is still sent to.
    - **Nobody is dropped in silence**, which is the only thing that makes refusing safe. The count line reports the two causes separately — *"— 1 left out: the address on file is not one we can send to … correct it"* beside the existing *"no email address on file"* — because one means go and find an address and the other means go and correct the one we have. The row carries a red **Can't be emailed —** chip naming the actual problem rather than "No email", which beside a visible address reads as a bug in the badge.
    - **All five bulk senders ask before spending a request** (`emailSendSkipReason`), and the person is recorded in `failedRecipients` with the reason, so the *"Some emails did not go out"* card names the record to fix. The check in `etSendTemplateRun` is the one that ends the loop: the re-send takes its ids straight from the saved failure list and never goes near the recipient list, so guarding the list alone would have fixed every send except the one actually going round in circles.
  - Health Check's *"Customer with a phone but no email address"* answers a related but different question: it groups by **payer** and skips anyone who RSVP'd no, because it is about whether a **bill** can go out. The Customers filter is per-customer and includes everybody.
- ⚠ **Every select in the All Customers filter panel must be named in the change-listener array** (`['allCustFilterCity', …].forEach`). `allCustFilterLights` was missing from it from the day it shipped until 2026-08-21: the filter logic was correct and unreachable, so picking "On soft (needs switching)" redrew nothing unless you happened to touch another filter afterwards. Suite 73 passed throughout, because it lifts the filter block and runs it directly and never asked whether the control was connected. Suite 128 now asserts every select is wired, and that Clear Filters resets every one of them.
- **One-time notes**: there used to be two disconnected fields — `oneTimeNotes` (plural, written by Add/Edit Customer, read by nothing) and `oneTimeNote` (singular, the one actually shown on route stops, read by the Crew Portal, and cleared when a stop is marked Done). Fixed in this pass — Add/Edit Customer now writes the singular field too, so a note entered there actually reaches the crew.

---

## 10. Firestore composite indexes

`firestore.indexes.json` defines 7 composite indexes, all supporting "filter one field, sort by another" queries: per-employee history feeds (`employeeNotes`, `timeLogs`, `timecardChangeRequests` — each `employeeName` + `createdAt`), pending-approval queues (`employeeRequests`, `timecardChangeRequests` — each `status` + `createdAt`), and route-type-by-date lookups (`scheduledRoutes` — `type` + `date`).

---

## 10. Health Check — and ruling on what it finds

Since 2026-08-27 every finding carries **Not a problem** and, where the check has a fix, **Fix this one**. That was Addie's own ruling from 21 August and the reason she had stopped opening the panel: *"I can't mark anything as completed or outside of policy."*

A denial is **scoped to that customer and those exact values** — it is keyed on a fingerprint of the check, the name and the detail — so it lapses by itself the moment their data changes and the finding comes back. Nothing expires it and nobody has to remember it. Denied findings leave the badge and the list, and the panel says how many it is holding back, so a clean book never looks the same as a hidden one.

⚠ **`firestore.rules` gained `healthCheckDecisions`**, and that file is *not* deployed by CI. Until `firebase deploy --only firestore:rules` is run, every decision will look saved and none will be — a collection missing from the rules is denied by default and fails silently in a listener.

---

## 10a. `js/grid.js` — parked, not wired

718 lines that would build a crew-day out of a **patch of map** instead of a town. It is on `main` and **nothing imports it**: the season is still built from towns. It was brought across on 2026-08-27 only to stop it decaying on a branch that no longer shares any history with main — the file itself conflicts with nothing.

Whether it ever gets used is **Q-023**, which is open: Addie ruled *"city lines arent a concern"* on 22 August and then spent 24–26 August ruling in detail the other way (one crew, one dominant city plus at most one neighbour). `grid-parked.test.js` runs it on every build so it stays provably correct while it waits.

---

## 10b. The connections map — what reaches what

**Sidebar › Project › Connections**, its own item directly under Checklist — and at `connections.html` on its own if you want it full screen. **One tab, two views**, built to Addie's own mockup (`connections/mockup.html`, 2026-08-27 — build to it, do not redesign it). It was a tab INSIDE Checklist until 2026-08-27 and Addie could not find it, which for a reference is the same as not having it. **Where things go** is a grid: every watched field down the side in the words on the form, the record it is stored on (Customer or Invoice), and the eight places it lands across the top. A filled square writes it, an outlined one reads it, red is declared-and-missing, amber is found-and-never-declared. **Rules** is her own rulings — `claude/questions-map.md`, parsed and grouped by area, never a second copy — so a block on that page is always a judgement she made. It is generated by `connections/build.js` from a hand-written list in `connections/manifest.js`. Opening a rule shows the ruling itself and a **Looks right** / **Something's wrong** pair, and **what you decide is kept** (`ruleDecisions`, one document per ruling, written by the admin page the frame is sitting in). Three things about it are deliberate. A confirmation is about a **wording**, so if that ruling is later rewritten the row reads *changed since confirmed* rather than staying green — your tick must never vouch for words you have not read. The pill only moves **if the write landed**; refused, the row stays as it was and says why. And opened full screen in its own tab there is no admin page behind it, so it says decisions will not stick there rather than taking one it cannot keep. ⚠ The **N of M confirmed** figures count YOUR review — until 2026-08-27 one field carried both that and the ruling's standing in the questions map, so the page reported 8 of 181 confirmed when nobody had confirmed anything.

⭐ **A CONNECTION THAT MUST NOT EXIST CAN NOW GO RED (2026-10-13, [[PROC-39]]).** Everything
else on the grid asks "is the declared connection still there". The **Hang day** row
(`scheduledDate`) also carries `only` rules: the Schedule mirror (`installStampDiffs`) is the
one thing allowed to put a house on a day ([[SCH-102]]), and every other writer of
`scheduled` / `scheduledDate` / `assignedCrew` may only CLEAR one. A new writer that books a
day turns the Schedule square red and fails the build. The three retired doors that could
still book an install — adding a customer (`AUTO_ROUTE_NEW_CUSTOMERS`), the fifteen-minute
sweep (`RECONCILE_SWEEP_ENABLED`) and Save to Calendar on the Routes tab — are allowed only
while each is shut, and re-opening any of them is red. `connections.test.js` plants a second
planner in a copy of the real files on every run to prove the rule still bites.
⚠ It still proves only what it names: a booking written through a helper the rule does not
know about would not be seen, which is why each new writer has to be added deliberately.

⭐ **BATCH 2, THE SAME DAY: who is in the season, the 48-hour lock and the gate code.**
**Sitting the season out** (`maybeNextYear`) carries a READER census: every place that reads
the Back Next Year flag is declared or allowed by name, and a new one is red — the fix is
almost always to ask `isOutForSeason` (routes, schedule, build queue) or `houseIsOnTheBill`
(money). Writing it surfaced three places on the Routes tab that read the flag alone
(Generate Fix Route, its count, and Generate Removal Route); they are allowed by name and
the question is open as **Q-036**. **Light-change lock (48 hours)** (`lightsLockedUntil`)
allows six writers and nothing else, so an importer that started locking customers would go
red. **Gate code** is watched without an `only` rule — its first reader is the printed crew
sheet (`printGateCode`).

⭐ **BATCH 3: light colours, the timer and the difficulty grade.** **Light colours**
(`lightsDescription`) carries a census of ONE-FIELD readers: reading the description is red
unless the same function also reads `lightColors` or asks `houseLightsText`, because an
ordinary house keeps its colours in the list with the description EMPTY ([[WH-28]]). Writing
it found four more one-field readers, all fixed in the same change: the re-quote card's
"on file" line, the buffer-stock picker, the Routes tab stop list, and the portal's
houses-on-this-bill list (`houseBillingRow`, server). **Timer** and **Difficulty grade** are
watched without `only` rules; the grade on the QUOTE (`measurement.difficulty`) is a
different record and is excluded.

⭐ **BATCH 4: the house photos** — the last field on the original not-watched list. The
photo list (`housePhotos`) and its photo-#1 mirror (`housePhotoUrl` / `housePhotoOriginal` /
`housePhotoMarkup`, which the portal map, the invoice map and older routes read) may only be
written together — by `customerPhotoUpdates`, its server twin on a convert, or Add Customer.
A hand-written photo field anywhere else is red. ⚠ Add Customer is the one place the two
can differ (main photo removed, extras kept → list holds the extras, mirror blank); that is
left alone on purpose because the outlined sections belong to the MAIN photo. Only
`scheduledRoutes` is left on the not-watched list.

⭐ **WORKING THROUGH THE AMBER, MONEY FIRST (2026-10-13).** Every reader of `deposit` was
checked for computing a balance as install + removal + changeFees − credits − deposit; none gets
it wrong (the ones that look short only add up payments, or call the shared helper). Every reader
of `billToPhone` was checked for finding a bill BOTH ways — bill-to first, then the house's own
key — and all do. The `changeFees` row was retitled **Fees on a bill**: it was declared as the $30
colour-change fee alone, but the carried-over unpaid balance and the 1 April late fee sum into the
same field, which is why its three undeclared writers read as strangers. Amber on the three money
fields went 59 → 39, all of it display or payment-summing.
⭐ **AND [[RS-81]] (Q-036):** the Routes tab's Generate Fix Route, its count and Generate Removal
Route ask `saidNoOrBackNextYear` now — a main-app copy of the Schedule's own `takedownSaidNo`
([[SCH-90]]), compared by `twin-parity.test.js` — so somebody who said Back Next Year through the
RSVP link is no longer offered either route.
⭐ **AND THE WAREHOUSE AND SEASON FIELDS (2026-10-13).** Every undeclared WRITER of a watched
field was read, and none was wrong: the Mark Done object, a request taken by phone, the wire
picked off a System Message, a Maybe-Next-Year quote becoming a sitting-out customer, a payment
approving somebody who had said nothing ([[RS-77]]), Not needed on the build list, waiving a
carried charge, and the Schedule mirror stamping `assignedCrewAt` (the map still only named the
retired doors — [[SCH-102]]). All are declared, so amber on those fields is readers only. Three
things the map used to count as writers and were not: tables of field NAMES (`TABLES` in the
manifest, named one by one), test-record tools (`quiet`, each with its reason, red if its anchor
ever stops matching), and a name between the halves of a ternary. `connections.test.js` plants
each from the other side so none can widen into a blanket excuse.

⭐ **NO LATE FEE ON A BILL NOBODY SENT, AND WHO THEY ARE ([[EM-33]], 2026-10-13).** The 1 April
run skips any bill no house on it was emailed or handed (`invoiceWasSentServer`) and names them in
its report. **Invoices › Invoice List** gains an **Invoice Not Sent** card and filter, and each
such row reads "Invoice NOT sent" with the reason (no email, or the email did not go out).
`invoicedAt` does not mean sent — the run stamps it before the send.

⭐ **THE NOT PAID RSVP ASKS THE SHARED RULE (2026-10-13).** Found reading the amber on
`rsvpStatus`: `runArrearsRsvpBatch` (the Not Paid RSVP, its switch off but its Run now button
live) decided "have they answered?" with `if (rsvpStatus)`, so everybody on Unanswered was
skipped, a Maybe Next Year badge with no status was written to, and the "no automation emails"
opt-out was never read. It asks `rsvpStillOwedServer` now — the daily drip's rule ([[RS-77]]).
Run S288 covers all three.

⭐ **A NUDGE IS NOT THE FIRST SEND ([[QT-55]], 2026-10-13).** Both office Nudge buttons used to
stamp an old quote's first send as the moment of the nudge (and overwrite `quoteSentAt` in the
same write), pushing its 30-day archive a month out. `quoteFirstSentFromHistory` keeps the
earliest send already on the record. Quotes nudged before this have lost that date; archive
them by hand from the quote card.

⭐ **FIXES ARE A LIST, NOT A DAY ([[FIX-09]], 2026-10-14).** Schedule › Fixes is every open fix,

⭐ **AND THE LIST IS A ROUTE ([[FIX-10]], 2026-10-15).** Dax: *"when you add someone to the fix it list it automatically updates the route and puts them in wherever they fit best"*. `renderFixTray` draws `fixRouteItems()`: the open fixes in driving order from the yard (`routeHomePoint`) and back, numbered, with the total miles (`fixRouteMiles`). The order is `FIX_ORDER` (customer ids), saved with the plan as `fixOrder`; each draw drops fixes that are done and slots each new one into the gap that adds the fewest miles, so the stops already there keep their order. No map pin → on the end. **🔀 Re-plan the whole route** re-orders it from scratch with `reorderFlatStops`. Print follows the route order. `fix-route.test.js` runs it. ⚠ **The map under the tab is the fix route too (2026-10-26).** Dax: *"it says there are 40 houses when theres only 6"* — the Fixes tab never drew a map, so the one under it was the last Scheduling day's. `renderFixTray` now hands `renderDayMaps` the fix route (`fixMapRoutes`: one red route, pins numbered as the list numbers them, a fix with no pin counted as "not on the map"); with no open fixes the map is taken down.
oldest first, live from the customers, with Edit fix, ✓ Done and Print. The fix popup no longer asks
for a day; `placeFixesFromCustomers` now takes any fixer-route day and any fix riding on an install
day off the plan. Routes › Generate Fix Route still builds a driving order if wanted.

⭐ **CARD PAYMENTS STOPPED ON 13 OCTOBER — PAYPAL'S SIDE (2026-10-14).** Read the payment logs
showed every order before 8:19 AM was captured within minutes, and the nine created after it
(SuAnne four times) were never approved — no change on our side. The cause is on the PayPal
account. Every portal payment failure (starting, PayPal refusing, finishing) now raises a Member
Error, so the office hears first. And the server prints every date in Utah time: the 7 PM run is
after 6 PM Mountain, so un-zoned dates read as tomorrow ("Issued Oct 13" on an Oct 12 invoice).

⭐ **TWO SAVES THAT FAILED WHOLE (fixed 2026-10-14).** Send Email on a quote first sent before 13
October copied a look-alike date into `quoteFirstSentAt` and Firestore refused the write, so the
send failed; it writes a plain Date now. And the Schedule refused to save at all when a fix had
no description (`issue` undefined), so other computers kept the old plan; `planDropUndefined`
strips undefined fields from what is written. **To read why card payments fail:** Actions ›
**Read the payment logs** (`payment-digest.js`, read-only, names nobody).

⭐ **RULES WRITTEN TWICE (2026-10-13).** `functions/index.js` cannot import from
`admin.html`, so 42 rules exist in both. `connections/twins.js` lists each pair with the test
that runs both copies side by side, and **Connections › Where things go › Rules written
twice** shows them, the uncompared ones first. `connections.test.js` fails on any pair in the
code that is on neither list. `twin-parity.test.js` runs the pure same-name pairs side by side,
and **its first run found a real bug**: the office copy of `contactIndexFields` read `/D/g`
instead of `/\D/g` (from 23 Sep 2026), so a customer saved in the office with a formatted
phone got a `phoneDigits` key with its brackets and dashes still in — and the server's
"is this quote from a member?" lookup, which reads that key with no fallback, could not find
them. ⚠ REPAIR: Import Center › Make customer sign-in fast › Check First, then Fill in the
sign-in shortcuts. ⚠ The payment importer's `rowTag` carries the same `/D/g` and is
deliberately LEFT — it is only an "already imported" tag, and changing it would make a
re-imported file add its payments a second time.

⭐ **CHASING A QUOTE, AS OF 2026-10-13 ([[QT-52]], [[QT-53]], [[QT-54]]).** Ten days after
the quote email FIRST went out (`quoteFirstSentAt`), an unanswered quote moves to
**Quotes › Awaiting Response › Send text**: a person texts them from their own phone and
presses **Mark as texted**, which puts them back under Awaiting Response. Ten days after the
text, the 10 AM run sends the one automatic nudge email. Thirty days after the first email,
an unanswered quote goes to the archive — every morning, whether or not the nudge automation
is switched on. Approved quotes waiting on their form are never texted or archived. The
read-only digest (`nightly-digest.js`, §6) reports the switch, the last run and the
unanswered quotes by age; on 2026-10-13 it showed the automation had never run.

⭐ **EVERY RULING SAYS WHAT HOLDS IT ([[PROC-40]]).** On the Rules view each ruling now reads
**held by a test** (and names it), **no test holds it** (the code is named, but nothing
would go red if it stopped being true), or **not checkable**; the headline counts how many
are held by a test, and each area card counts the ones with no test. `questions-map.test.js`
fails when a standing ruling cites a test that no longer exists, is marked RETIRED, or is
not in the `npm test` chain — the first run found `rejoin-build.test.js` (WH-24) passing but
never run, now in the chain, and RS-75 citing a retired suite, now repointed.

⚠ **THE TWO HALVES KEEP THEMSELVES CURRENT DIFFERENTLY, AND ONLY ONE OF THEM DOES IT BY
ITSELF.** Rules is parsed from the questions map every build, so a ruling answered today is
on the page today with nobody remembering to add it. The grid is hand-written: a field
nobody has declared cannot fail anything, so **a green grid is never evidence that new work
is wired** — it is evidence that nothing declared is broken. Asked on 2026-08-29 whether
the page had picked up the five new dates, the answer was no on that half, and the fix was
to declare them, not to read the green as a yes.

⚠ **AND THE FIVE DATES ARE ON THE NOT-WATCHED LIST RATHER THAN THE GRID, WHICH IS THE
FINDING.** Writing the spines is what surfaced it: R-010 refuses a spine that declares a
writer and no reader, and every one of `lightsQueuedAt`, `lightsRecycleRequestedAt`,
`assignedCrewAt`, `fixRaisedAt` and `newMemberFeeAppliedAt` is written by real code and read
by nothing. That is not loose wiring — it is the customer history that will read them not
being built. The gate was right and the spines were wrong, so they were kept out rather than
forced through with an invented reader, which would be the false green the whole page exists
to prevent. `connections.test.js` now names all five and fails if one is on neither list.

⚠ **A LOOKUP TABLE IS NOT A WRITER.** The change log names every editable field in a label
map (`housePrice: {label: 'House price', …}`), and the scanner reads `name:` as a write — so
ten of those rows counted as ten new writers of ten watched fields. Nothing went red, because
an undeclared touch lands in amber and nothing gates amber: the page just grew ten rows that
were never writes, and amber carrying rows that are fine is amber nobody reads. `scan.js`
blanks those tables by name, the same way it blanks comments and for the same reason, with
offsets preserved.

Two lists, and the picture is the difference between them: **declared** (what ought to connect — only a person knows this) against **found** (what the code really does, re-derived on every run). Green is both. **Red is declared and gone, and it fails the build**, so a break cannot be merged and cannot reach the website. Amber is code touching something nobody declared — worth seeing, never a failure.

It watches the fields most likely to disagree with themselves, ranked by how many separate places WRITE each one — Addie, 2026-08-26: *"what are most important most likely to fail. For example quotes, invoices, costumers, schedule, and routes"*, and then *"oh and warehouse"*. Eighty-two fields in those six areas have more than one writer, which is the shape every bug found this week had: one rule, several writers, one of them out of step. **Fifteen things as of 2026-08-27** — the money and warehouse spines, plus what a customer said about the season, when they said it, how many feet of roofline they have, and the number on their bin.

⚠ It can tell whether a connection EXISTS, never whether it is RIGHT — except where a rule declares an exact broken shape that must not appear. And it only watches what has been declared: the page says how many things that is, and lists what it does NOT watch, so a green page is never read as "the app is fine".

---

## 10d. The path — Connections' front page

**Connections › The path.** Addie chose this over the grid as the front door: *"The path
becomes the page"*. It is a **graph you walk**, not a list you read — her own shape for it:
*"we push on quotes than approve and it will show the different routes in can go from there.
So we can figure out the different navigations by clicking on how things can go."*

It opens by asking **how the customer arrived** — a quote, typed in by hand, or the master
sheet — because opening on one door quietly claims everybody came through it. From there
every step offers what can happen next, and **the route you have walked stays on screen
behind you**, which is what makes two routes out of one step comparable: you can see how you
got here, back up one, and take the other. Clicking a step you have already passed truncates
the trail rather than adding to it.

⚠ **The grid is not replaced, it is put underneath.** Every step names the fields that record
it, and clicking one lands on that field's row on *Where things go* — the same one level in
it always was. What changed is that you arrive there through the journey.

⚠ **A step that is not built says so, and looks different.** ⭐ **Both payment chases are now
built (2026-09-11) and the dates moved with the terms** — a text the office sends on **1
February**, and an automatic email on **1 April** carrying the fee and the updated bill. The
fee rule is the one that was already written down in the page, unchanged: **$25 if they have
paid something, $40 if they have paid nothing**. ⚠ **The April send is the only thing in the
app that charges a customer with nobody pressing anything, and it ships switched OFF** —
`settings/lateFeeAutomation`, with a *Check first* dry run beside the switch in Invoices >
Nightly Automation. Drawn as working while it is off, this page would be a wish rather than a
map, and its whole value is that it is true.

⚠ **`connections/journey.js` is hand-written, like the manifest, and for the same reason** —
the code can say what it does, never what order it was meant to happen in. What is checked
mechanically: every route points at a step that exists, every step is reachable by clicking
from some start, every step either leads somewhere or is marked an ending, and **every dated
step of the path appears** (read out of `queue-date.test.js`, so the two lists cannot drift).
`journey.test.js` also walks her two named routes and then clicks them through a real DOM,
because a correct graph behind a page that does not render is the failure this repo has
shipped before.

⚠ **A NO TO A PRICE IS NOT A NO TO THE SEASON**, and the graph said otherwise until
2026-08-29 — `declined` was drawn as an ending. It is not one: `declineAsksAboutLastYear`
marks the customer's changes settled and asks whether they want the same as last year, and
they keep their route, their build and their place. Turning down an **add-on** is a third
thing again, and the code's own comment records that it leaves no other trace anywhere.

⚠ **Three more states the app can really be in, drawn the same day**: colours changed AFTER
the crew already has the card (`lightsChangedAfterAssign` — their sheet is printed and the
pattern is wrong); a house finished with **no email anywhere on the bill**, flagged and
skipped by the nightly run until somebody adds an address; and a captured payment that finds
no bill at all. All three were already dated in the code and simply not on the page.

⚠ **AND THE LIST OF ROUTES CANNOT BE FINISHED BY A MACHINE.** A route nobody has drawn cannot
fail a check — invisible by construction, the same as an option we sell and never wrote down.
Addie caught the first gap by asking (*"you are currently adding all routes... Right?"*), and
the honest answer was no. Worse, **the gate was enforcing it**: it demanded exactly one start,
so a check written to protect the page was keeping it wrong. Reading the page and saying what
is missing is a permanent human job.

---

## 10e. Three places the code differed from her description of the path

Addie described the whole journey in one paragraph on 2026-08-29, checking her
understanding: *"it goes to quotes than we send an email they can choose to approve, deny,
back next year. If they push approve than they fill out the form after they fill out form
that goes back to us to convert to costumer than we convert to costumer, this then sends it
to costumer and there info to warehouse. Than onces there stuff is built we mark it complete
it goes to schedule, then it gets assigned out. After it gets assigned out and we hung the
lights there nighly invoice gets sent out. Than they either pay it or we sent out 2 other
messages asking them to pay. After they pay its over."*

**That is the shape of the business, and nothing in the app draws it.** Every step is in the
code and every step is now dated (§10c), but the ORDER lives only in that paragraph. The
Connections grid is one level deep by design — a field, and where it goes — and the customer
history (§10 above) is one customer's actual chain, not the chain. Her own words for the
limit: *"this can only show connection one level in."*

Checked against the code, her description is right except in three places. **None of these
is a bug; all three are worth knowing before anybody builds on the paragraph.**

1. **The form is for new customers only.** An existing member who approves a re-quote is
   asked *"do you want anything changed with your lights this year?"* and never sees the
   install-details form — they already have colours, wire and timer on file. `alreadyMember`
   in `quoteRespond` decides it, and it is deliberately wider than a phone match.
2. **The build now gates the schedule — it did not, and she asked for it.** *"I do want it
   to wait for the build before sending it to schedule."* `customersMissingFromSeason` asked
   `isOutForSeason` and the 48-hour lock and nothing about the build, so a crew could be sent
   to a house whose lights had not been made. ⚠ **The test is "still waiting"
   (`needsLightBuild === true`), never "has a built date"** — `lightsMarkedBuiltAt` only
   exists from 2026-08-27, so gating on it would hold back every customer on file before
   that, silently, which is the `SEASON_ELIGIBILITY` shape this file already records. ⚠ **Held
   back, not dropped**, like the 48-hour window beside it: they join on the next rebuild after
   the bundle is marked made, and nothing is written to the customer. ⚠ **And counted on
   screen** (`customersWaitingOnBuild`), because a house absent for a good reason looks exactly
   like one absent for a bad one.
3. **There is no automatic payment chasing.** Two things run on a schedule:
   `sendNightlyInvoices` (7 PM) and `sendQuoteNudges`, which chases an unanswered QUOTE, not
   an unpaid invoice. Chasing a bill is a manual send from Automation Emails with the Unpaid
   filter. So her *"we sent out 2 other messages"* happens because somebody sends them.

---

## 10c. When each thing happened to a customer

Seven of the ten steps a customer goes through leave a **date** on their record, which is
what makes a per-customer history possible: `createdAt` (quote raised),
`convertedToCustomerAt`, **`lightsQueuedAt` (sent to the warehouse)**,
`lightsMarkedBuiltAt`, `completedAt` (lights hung), `invoicedAt`, `paidAt`, and
`rsvpRespondedAt`. **`lightsRecycleRequestedAt`** (their old set asked for back), `removalDoneAt`, and — on the
invoice — **`newMemberFeeAppliedAt`**, the day the $30 join fee was charged.

Every step of the path a customer takes now carries a date, and `queue-date.test.js`
lists all nineteen so one cannot quietly lose its stamp: quote raised and sent, marked
approved, converted, sent to the warehouse, bundle built, needs a day, **put on a crew
sheet / fix route / takedown route**, **fix raised** and mended, lights up, takedown done,
old set asked back, RSVP answered, invoiced, paid, join fee charged.

⚠ **`scheduledDate` is the day they are booked FOR; `assignedCrewAt` is when the booking
was made.** That gap — between waiting for a day and being hung — is where a house sits
and gets forgotten, and until 2026-08-28 nothing measured it. ⚠ **`fixRaisedAt` survives
the mend**, beside `fixDoneAt`: the pair says how long the customer waited, and clearing
it would let the repair erase the wait.

⭐ **AND THE ROW NOW CHECKS THAT THE DAY IS REAL** (2026-09-11, [[SCH-73]]). Addie, on
Darlene Price #680: *"It says shes scheduled for Oct 16 but I dont see oct 16 on the
schedule."* The green pill in **All Customers › Route** read those stamps and nothing
else, so a booking that had since been taken apart went on promising a van. It asks
`scheduledDayIsReal` now — is there a crew route on that date, and does it hold this
house? — and when the answer is a flat no the pill turns red and says **"not on the
schedule"**.

⚠ **NOTHING WAS EVER GOING TO FIND THAT ON ITS OWN, which is the part worth knowing.**
The two sweeps between them cover the other cases and not this one: `clearStaleInstallBookings`
only clears a stamp for somebody who is OUT for the season (Darlene is Confirmed), and the
reconcile sweep's stranded pass only re-homes a date already in the PAST. Step 1 of that
sweep walks **routes** and corrects the records on them, so a customer on no route is never
looked at.

⛔ **THE PILL REPORTS; THE REPAIR HAPPENS ON RECALCULATE EVERYTHING** (2026-09-11, [[SCH-74]]).
Addie: *"I can't check every day to look at which date everyone was assigned and if it's
legitamite or not I need it to correctly place them."* She is right — a warning on one row
out of ~950 is a report. `clearStaleInstallBookingsRun` now clears an orphaned stamp as well
as an out-for-the-season one, so the next sweep re-homes them and the date comes right on its
own. The pill stays as the thing that says so on screen; it still never writes.

⭐ **THE ROW'S HANG DATE COMES FROM THE SCHEDULE, NOT THE ROUTES SYSTEM** (2026-09-12,
[[SCH-77]]). Addie, after two earlier fixes had not touched it: *"person still says they are
scheduled for Oct 16 but Oct 16 is not in schedules."*

`scheduled` / `scheduledDate` are written in seven places and **every one is on the
crew-routes side** — the Schedule plan has never written that field. The reconcile sweep
builds its own days, so Oct 16 was a day it invented and a route for it really existed;
both earlier fixes asked "is there a crew route?", got yes, and correctly did nothing.

⛔ **That field cannot be repointed.** The sweep reads `d.scheduled` in four places to decide
who still needs a day — it is that system's own bookkeeping. Writing plan dates into it would
make the sweep re-home everybody every fifteen minutes.

⭐ So nothing about the field changed. The Schedule publishes what it holds
(`window.schedulePlanBookings`) and the row reads that instead. ⚠ The stamp is still the
fallback for when the plan cannot answer — it returns null until the Schedule tab has been
opened, and blanking ~950 rows until somebody clicks Schedule would read as a broken column.

⭐ **AND ALL CUSTOMERS FOLLOWS THE PLAN BY ITSELF** (2026-09-16, [[SCH-80]]). Dax: *"in all
customers where it shows when they are scheduled if at all its not in proper sync, it should
pull those dates automatically and so that page is updated anytime somebody clicks recalculate
everything"*.

[[SCH-77]] pointed the **date** at the plan and left three holes behind it. The **word** above
that date — *Scheduled* / *Unscheduled*, and the Route Status filter built on it — still read
the crew-routes stamp, so one row could say *Scheduled* over *"No day booked yet"*. The plan
itself only existed on a device that had opened **Routes**, so anybody who went straight to
Customers read the stamps for the whole session. And nothing redrew the table when the plan
changed: Recalculate everything ends in `renderAll`, which redraws the Schedule alone.

⭐ So `allCustRouteStatus` asks the plan too, on the same three answers as the date
(a day → *Scheduled*, no day → *Unscheduled*, cannot say → the stamp it always drew); the
first draw of the table opens a **read-only listener** on the saved plan
(`scheduleFollowPlanForReaders`); and every `renderAll` tells the table to repaint
(`schedulePlanChanged`, debounced, and a hidden table is marked stale and redrawn when
Customers is next opened).

⚠ **THE READER NEVER WRITES, AND STANDS BACK ONCE ROUTES IS OPEN.** It hydrates the plan and
asks for a repaint — no `renderAll` (that saves), no customer sync, no timer — and
unsubscribes the moment this device loads the plan for real, because from then on the
in-memory plan is the one being edited and hydrating over it would discard a move made a
second ago.

⭐ **AND AN OPEN SCHEDULE FOLLOWS THE PLAN LIVE TOO** (2026-10-09). Owner: *"for schedule when we
recalculate it only shows for one computer but needs to show for everyone"*. `loadPlan` read
`routeSchedule/plan` once, so a second computer with Routes open kept the season it opened with
— and its own redraws and five-minute sync then saved that stale copy back **over** the
Recalculate. Now `followPlanLive` listens on the plan once it is loaded (or imported) and takes
another computer's save: hydrates, redraws, keeps the selected day, drops Undo (it would put the
old season back over theirs) and says *"Schedule updated from another computer"*.
`planSyncedKey` — the plan as this device last loaded, saved or received it, keys sorted — is what
makes that safe: `saveNow` skips a save that holds nothing new, so a redraw no longer writes a
stale plan, and two machines do not bounce the same plan back and forth.

⚠ **A REAL UNSAVED EDIT STILL WINS.** If this device has changed the plan and not yet saved (the
1.5-second debounce), or a Recalculate is mid-press, the incoming plan is skipped with a console
warning and the local save goes out — last write wins, exactly as before.

⭐⭐ **A RECEIVED PLAN IS NEVER WRITTEN BACK UNTIL SOMEBODY HERE CHANGES IT** ([[SCH-153]], 2026-11-03).
The office: *"My computer won't sync with other computers when someone makes a change to the
schedule."* The listener above was already in place, and running the real hydrate/serialize on two
simulated computers showed it settles when both have the same clock and the same customers. It
**never settled** when their "today" differed: `hydrate` re-derives which days are anchored and locked
from today's date ([[SCH-140]]), so each computer took the other's plan, derived a different one, and
`renderAll`'s `scheduleSave` wrote it straight back — 12 saves in 6 rounds, for ever, each screen
flipping to the other's version and the plan writing itself 30+ times a minute (the shape of the
*resource-exhausted* rows of 14, 19 and 27 October). A stale customer cache does the same through
`refreshDerivedDone`. Now `planHeldKey` is this computer's own derived view of the plan it last
received (taken right after `renderAll`), `saveNow` treats it as already saved, and only a change made
here — a tick, a move, a press, a sync that found work — produces a key that is neither and goes out.
The derived view still shows on this screen. A second computer's save arriving inside the 1.5 s after
a receive is now taken rather than refused as "unsaved changes".

- **Every save is stamped** `savedBy` / `savedAt` (the server's time) by `planStamped`, outside what
  `hydrate` reads, so `PLAN_SCHEMA` does not move; `planKey` ignores the stamp like it ignores `schema`.
  The toast says who, and a line under the season bar (`#syncNote`, `paintSyncNote` / `planFollowText`)
  reads *Following the schedule live ✓ · last change by … at …*.
- **A save from an older copy of the page is named** — plan version below `PLAN_SCHEMA` — on the tab and
  as an admin error: the fix is to reload the admin page on *that* computer. [[SCH-138]] only stops an
  old page once a newer plan reaches it; a page from before 2026-10-09 has no listener at all.
- **The listener dying is said on the tab** (*This computer has stopped following the schedule … reload*),
  not only in the console.
- **The clock is checked once per login** (`checkClockAgainstServer`): a tiny `routeSchedule/clock`
  document is written with the server's time and read back from the server; `clockSkewVerdict` (pure)
  calls 30 minutes or more off, on the tab with the Windows setting to fix it, and as an admin error.
- **Gate:** schedule-v2.test.js suite 40 RUNS the real `followPlanLive` and `saveNow` against a fake
  Firestore and fake timers and asserts which writes go out.

If a computer still does not follow: read the line under the season bar first — it names the clock,
an older page on another computer, or a dead listener — then the plan document's `savedBy`.

⚠ **NOTHING ABOUT WHO GETS PLACED CHANGED.** This is what the page READS. The rule that puts
every confirmed customer on a day, and names any who are left off, is
`confirmedNotOnAnyDay` on the Recalculate press ([[SCH-74]]).

⭐ **AND SCHEDULE IS NOW A TAB OF ROUTES** (2026-09-11, [[SCH-76]]). Addie: *"Can we
organize this better so schedule can be a part of routes?"* It leads the Routes tab bar,
ahead of List View / Generate Route / Calendar / Map View / Take Downs. **Nothing was
removed** — her *"I need everything to stay as it is"* is the later and narrower instruction,
so Generate Route and the Calendar are still there, now sitting beside the thing that
duplicates them. ⚠ The widget starts from **two** doors — the Routes nav item and the
Schedule tab itself — because she can read the address list and come back to the Schedule tab
without touching the nav again, and wiring only the nav gives a blank pane on that path.

⭐ **AND THE CAUSE IS THAT THERE ARE TWO PLANNERS.** The **Schedule** tab builds
`routeSchedule` — the day list, Recalculate everything, both crew print sheets, the Printing
tab. The **reconcile sweep** builds its own crew-days in `scheduledRoutes` every fifteen
minutes, and that is what stamps `scheduled` / `scheduledDate` / `assignedCrew` on the
customer. The row was reporting the planner the office does not look at.

⭐ **THE SWEEP NOW PLANS BY THE WEATHER TOO.** `rebuildSeasonDays` has always passed the cold
veto, the chilly preference and the warmth band; the sweep passed `maxDays` alone, so its
forecast lookup defaulted to "no opinion" and the cold rule **could never fire there** — it
would send a crew to a town at 20° and write that date onto a row. Both now pass the same
four options. ⚠ It is still a TEMPERATURE rule only: 38° and snowing passes it, and frost on
one roof is a morning call no forecast can make.
⚠ And it answers **three** ways, not two: until `scheduledRoutesLoaded` is set every stamped
customer looks orphaned, so before that it says "cannot tell" and the pill is exactly what
it was before.

Most of the money was already dated and that was checked before anything was built: the
$25 referral, manual discounts, carried credits, manual fees, the automatic $30 change fee
and the carryover charge each carry a `date` on their own note. The join fee was the one
fee with none, because it is folded straight into `install` rather than listed. What is
is an EDIT rather than a state — an address, a timer or a set of sides changing — and
those are now in the activity log rather than dated, because a date would say the address
moved on 3 October and never what it moved FROM, which is always the question. And
`scheduledDate` remains a different thing: the day they are booked FOR, not the day the
booking was made.

### Their history

**Edit Customer › Their history**, collapsed until you open it. One line per thing that has
happened to that house, newest first, from **five sources interleaved by date rather than
grouped by source** — grouped, the day something happened stops being the thing you read
down the page. The dated steps on the customer, the invoice's own dates, the quote that
started them, the payments ledger, and the activity log, which is the half that answers
*"changed the timer this date, changed the address this date"*.

⚠ **This is the reader the dates were waiting for.** Five of them — `lightsQueuedAt`,
`lightsRecycleRequestedAt`, `assignedCrewAt`, `fixRaisedAt`, `newMemberFeeAppliedAt` — were
written by real code and read by nothing, which the Connections map refused to declare
(R-010: written everywhere and read nowhere is a dead end). Their entries went on the grid
in the same change that gave them a reader.

⚠ **Something that happened with no date recorded is SHOWN as undated, under its own
heading** — never dropped, never sorted to one end. Dropped, the history quietly claims it
never happened; sorted, it invents an order somebody will act on. That is every customer on
file before the stamps shipped, so it is the common case rather than an edge one.

⚠ **Two fields are read off a record their name does not suggest**, both checked at the
write site: `convertedToCustomerAt` is on the **quote**, so reading it off the customer
loses the day they joined for everybody; and `carryoverChargeNotes` is on the **customer**,
because Start New Season zeroes the invoice and a charge parked there would be deleted
rather than carried.

⚠ **Collapsed, loaded on open, and reset on every open.** The panel runs two queries
(payments and activity), so it loads only when somebody actually wants the answer — and
`openEditCustomerModal` repoints this same form at a sibling house when a bill covers
several, so a panel left open would show the previous customer's history under the new
customer's name. The listener is bound **once**: that function runs on every house-tab
click, and re-binding is the accumulating-listener bug that put 2815 writes behind one drag
in the Inbox.

⚠ **The quote it reads is the one that CONVERTED them**, not any quote pointing at them —
every re-quote points at the same record, so a plain lookup would show a re-quote raised
last week as the day they joined.

⚠ **`history.test.js` censuses its step list against `queue-date.test.js`'s own**, each read
out of the other rather than both typed. A new dated step cannot be added without reaching
this page, or being named as deliberately absent with the reason. `paidAt` is the one named
absence: payments are their own ledger with several rows per invoice, so they come from the
payments collection rather than a single date.

⚠ **AND IT IS PER CUSTOMER, NOT THE PATH ITSELF.** Addie, 2026-08-29, on the Connections
grid: *"this can only show connection one level in"* — and she is right about this page too.
It shows what happened to Jane Smith. The SHAPE of the journey — quote, email, they approve,
they fill the form, we convert, warehouse, schedule, crew, invoice, paid — exists in the
code and in her own description of it, and is drawn nowhere. See §10d.

### Maybe Next Year from a quote email builds the record that answer lives on

Added 2026-09-04 ([[QT-23]]). Addie: *"when they click maybe next year nothing happens
because we dont have their customer data but we want them to be in the exact same
situation as a maybe next year off of the rsvp."*

**Where Maybe Next Year is actually recorded is the customer.** Two fields on
`jobAddresses` — `maybeNextYear` and `rsvpStatus: 'backnextyear'` — and every screen that
shows the group reads them: the All Customers season badge and its filter, the Contact
2027 sheet, the RSVP audience picker, `isOutForSeason`. So the answer only exists if a
customer record does.

**A lead answering from a quote email has none.** `quoteRespond` set `approvalStatus` on
the QUOTE and stopped. The card slid into Closed, and the person who took the trouble to
answer appeared on none of those lists — so next August nobody knows they asked to be
asked again, which is the one thing they told us. Nothing anywhere was red about it.

Now the answer creates the record, through `quoteLeadCustomerFields` and
`createNextYearCustomerFromQuote`. From then on they ARE any other Maybe Next Year: same
badge, same filter, same sheet, same audience, and the office's Confirmed toggle brings
them back in one click when the season comes round.

⚠ **IT IS A LEAD SITTING OUT, NOT A CONVERSION, and every field turns on that.** Convert
to Customer takes a number out of the pool, opens an invoice, queues the warehouse, starts
the 48-hour lights window and puts them on a day. None of that may happen to somebody
whose answer was "not this year" — it would bill a person who bought nothing and build a
set nobody is hanging. What is written is their details plus the season pair: no
`customerNumber`, no invoice, no `needsLightBuild`, no `lightsLockedUntil`, no
`needsDayAssignedAt`, no `chargeNewMemberFee`. The price and the footage they were quoted
DO travel, so next August starts from a number rather than a re-measure.

⚠ **AND ONLY ON A QUOTE THE OFFICE HAS PRICED.** `firestore.rules` stops a public create
from setting `quotedPrice`, so a price is proof staff touched this quote and sent it.
Without that gate anyone who can submit the public quote form could type a stranger's
address, press Maybe Next Year and put a row into the customer book — and
`quoteCustomerRef` carries the same gate, so it would not even have looked for an existing
customer first, which means a real member could be duplicated too. A quote EMAIL only goes
out after pricing, so the gate costs the real case nothing. `quoteLeadNeedsRecord` also
refuses a quote that already points at a customer (there, `quoteCustomerRef` returning
null means that customer was DELETED — an answer, not a gap), and one with no address or
no contact of any kind, because neither can ever be matched again.

⚠ **THE QUOTE LINK IS `nextYearCustomerId`, DELIBERATELY NOT `existingCustomerId`.**
Either of the membership fields would make the approve path call this lead a MEMBER, so if
they changed their mind and approved they would be shown "anything changing this year?"
prefilled from a record holding no colours, and would never be asked for their install
details at all. It doubles as the idempotency key: the emailed link stays live in an inbox
for months and the button gets tapped twice.

⚠ **THIS IS THE OPPOSITE ANSWER TO A DECLINE, and that is not an inconsistency.**
`declineAsksAboutLastYear` deliberately touches no new lead (*"we won't have an info for
them yet"*) — somebody who said no is not asking to be contacted. Maybe Next Year is a
request to be asked again, and the record is what carries it.

⚠ **The record has no map pin and says so** (`needsGeocode`, `lat: null`). There is no
geocoder on the server; an invented lat/lng is worse than none, and it costs nothing this
season because somebody sitting out is never routed. Opening them and pressing Save runs
the lookup. A System note goes to the Inbox as well — this is the only path that creates a
customer with nobody pressing a button, and a numberless row simply materialising in All
Customers reads as a bug.

### Archiving a quote is one fact in three fields

Declining from the quote email sets `quoteArchived`, `quoteArchivedReason` and
`quoteArchivedAt`. Approving or choosing *maybe next year* un-archives — and until
2026-08-29 it cleared the flag and the reason and **left the date standing**. A restored
quote read as archived on a date AND not archived at the same time: two fields describing one
state and disagreeing, so anything reading the date to decide how long a quote had been
closed got an answer about an archiving that was undone.

⚠ **Two of the three were cleared, which is why it went unnoticed** — two out of three looks
complete. Nothing anywhere looked at them together, and each on its own is written correctly.
The bug is only visible in the relationship.

⭐ **The trash can on a quote card archives too** (2026-09-21). Owner: *"when we delete a
quote they should move to closed."* It used to destroy the document. Now it sets all three
fields (reason `Deleted in admin`) and moves the screen to **Closed → Archived**, where
Restore brings the quote back. Only a quote that is **already** archived is really deleted by
the trash can, so junk can still be cleared out, but only after it has sat in Closed first.

⚠ **AND THE FIRST CHECK WRITTEN FOR IT PROVED NOTHING.** It grouped by enclosing function,
and both branches live in one function — so deleting the date from the restore branch left it
written in the archive branch, the function still "touched all three", and two red-check
sabotages went straight through. It is scoped to the branch now. A check that looks right and
cannot fail is worse than no check, and this is that trap caught in the act.

### The colour change she asked for first, and the history that did not show it

Addie's list of what she wanted dated opened with *"asked for different lights on this
date"*. `lightsChangedAt` had existed for a while — written by the portal, by Edit
Customer and by the sheet sync, read by the Color Changes tab and the warehouse badge —
and it was **on no path and in no history**. So the event she named first was the one
missing from the page built to answer her, and nothing anywhere was red about it.

⚠ **A field written everywhere and named on no route is the shape of hole the two censuses
exist to catch**, and neither could see it: `queue-date.test.js` checks that every field on
`PATH_STEPS` is written and dated, `history.test.js` checks that every field on `PATH_STEPS`
reaches the history, and a field that was never on the list satisfies both by being absent.
It is on the list now, so both hold it.

⚠ **The history says WHO changed it.** `lightsChangedVia` exists precisely because the
customer changing their own colours and the office typing it in after a call are the same
event from opposite ends — the warehouse badge already tells them apart, and the history
must not be the one screen that flattens them. `historyLightsWords` gives the same three
answers from the same field, and deliberately does **not** call `whBuildReasonKey`: that
answers a different question (why a bundle is being built, where a re-quote outranks a
colour change), so a house that moved *and* changed colours would come back "rebuild" and
the line would say nothing about the colours at all.

⚠ **An unrecorded origin claims neither.** Every colour change made before 2026-08-24
carries no `lightsChangedVia`, and assigning one of the two on a coin toss prints a
confidently wrong claim beside a real date — worse than an honest silence, and the rule the
badge already keeps.

⚠ **It is its own line, not the build-queue line.** A colour change queues a build, so the
two sit together on a real record and it is tempting to read one as the other — but a build
is also queued by joining, by a re-quote, by a wire change and by coming back after a
recycle, and only one of those is somebody picking different colours.

⚠ **And two boxes on the path, not one.** The page had only `changedafter` — a change made
*after* a crew is holding a printed card, which is a genuine emergency. Drawing only that
one makes every ordinary change look like an emergency and hides the fee question entirely:
inside their 48-hour window a change is free, outside it is $30. `colourchange` now reaches
both the warehouse **and** the bill, from two places — being asked what is changing, and
changing your mind while waiting for a day. Both routes are walked by name in
`journey.test.js`, because a reachability check alone stays green with either one deleted.

### A card payment that found no bill now shows up

Addie, asked where these should go: *"Put that in health check."*

⚠ **The money was invisible.** `recordUnmatchedPayment` files a capture that succeeded with
no invoice to apply it to — usually because the phone or email the bill is keyed on changed
after it was written. **No screen in the app read that collection**, nothing ever wrote
`resolved: true`, and `firestore.rules` forbids writing to it. Real money, correctly
captured, in a place with no way in and no way out — while the customer's own portal reads
**Paid in Full**.

⚠ **The Invoices tab was argued for and she chose Health Check.** The objection was HC-03 —
she had said she does not read that panel because nothing could be marked done — and it is
largely spent: approve/deny shipped on 2026-08-27, so a row can be cleared now. Her answer
stands, and it was put to her first.

⚠ **No fix button.** Applying it to the right invoice, refunding it, or marking it seen are
three different answers about somebody's money, and Q-025 settled only **where** it shows.

**And she hears about it before the bill goes out.** Addie, 2026-08-30: *"we need unmatched
invoice to come up in system inbox before we send it out."* Offered the choice between holding
the invoice back and flagging it, she chose **note it and warn on the invoice screen**.

- `recordUnmatchedPayment` now posts a **System inbox note** at the moment the capture is
  filed, deduped on the capture id so one payment cannot raise a note every time anything
  re-reads it. ⚠ It **cannot throw**: it runs after the money has already been taken, so a
  failed note must never unwind a successful capture.
- `renderUnmatchedPaymentBanner` puts a warning at the top of the **Invoices tab**, naming the
  customers the payment might belong to (matched on phone digits).

⚠ **The bill is NOT held back.** That was the other option and it was turned down for a good
reason: a payment we cannot match is *our* bookkeeping problem, and stopping somebody's
invoice over it means they are not billed at all — a worse outcome for a customer who has
done nothing wrong.

⚠ **The banner says the money is safe.** "Unmatched payment" reads as money lost; it is a
payment that arrived and could not be filed, so the wording says so in those words.

⚠ **And "Not a problem" is how one is cleared, which needs no rules deploy.** The decision
is written to `healthCheckDecisions`, never to `unmatchedPayments`, so that collection stays
write-forbidden exactly as it is — asserted, because a write from the browser would fail
silently. The decision fingerprint lapses if the amount changes, so a second payment on the
same key comes back rather than hiding behind an old decision.

⚠ **A failed read reports nothing, not an all-clear.** `hcUnmatched` is null until it loads
and stays null if the read fails; `(hcUnmatched || [])` is what makes that a silence rather
than a confident *"no stranded money"* on the one screen that must never give a false one.

### A customer with no email is billed anyway — the bill just gets sent by hand

Addie, 2026-08-30: *"How invoice bills. So if no email on file than invoice by phone for
member portal. I'll send invoices that only have phone number on file myself."*

⚠ **They were not getting an invoice at all — not merely not getting an email.** The
nightly run gave up on a payer with no email address *before* the invoice document was
written, so there was nothing in their member portal to look at, no record anywhere of what
was owed, and the work stayed unbilled. Their portal is reached with a **phone** and a last
name, so the bill being there is the whole point.

⚠ **The fix is an ordering, and that is all it is.** The no-email block moved **down**, past
the invoice write and past the carryover handling, to sit immediately before the email send.
Everything that raises the bill now runs first; only the sending is skipped.

⚠ **It had to go below the carryover drawdown**, which is why it landed exactly there.
Both the carried-charge clearing and the credit drawdown are written straight after the
invoice so the two documents agree even if what follows fails — bailing out above them
would leave the invoice holding a credit the customer still has in full, and the next run
would apply it a second time.

⚠ **`invoiceEmailSent` is deliberately NOT set.** It means the bill has gone out, and it has
not — so they stay on tomorrow night's list and in the nightly summary until somebody deals
with them, which is what *"I'll send those myself"* needs. Re-running is safe: the join fee
is guarded by `newMemberFeeApplied`, the carried charge was cleared off each house, the
credit was drawn off the payer, and the Inbox note only posts once.

⚠ **Three pieces of wording went untrue with the behaviour and all three moved.** The
nightly text said *"NO EMAIL (cannot be billed)"*; the Inbox note said they *"have not been
charged for work already done"*; a check in `run-all.js` pinned the first of those
literally. They are billed now — describing that as impossible is the one thing that would
stop her doing the part that is hers. The **"Cannot Be Billed" filter name** in All
Customers is deliberately left alone: it is an identifier the office reads, not stale copy.

⚠ **And the check that pinned the copy was repointed, not weakened** — same slow-fuse shape
as S82 and S129: pinned to where a string sat rather than to what must be true, so it failed
on correct code the moment the copy had to change. What must be true is that the alert
**names** them.

### Every new member went unbilled for ten days, and no screen said so

⛔ **A ONE-WORD CRASH IN THE NIGHTLY RUN, live from 18 to 28 September 2026.** The
new-member branch of `runInvoiceBatch` stamped the date the installation fee was charged
with `Timestamp.fromMillis(nowMs)` — and there is no `nowMs` in that function. The only two
declarations of that name in the whole file are a `const` inside `portalSave`'s lights
branch and a parameter of `runLateFeeBatch`, neither of them in scope. Reading an undeclared
identifier throws.

**What that cost, exactly:**

- the throw landed in the per-payer `catch`, so the payer was counted as an error and skipped;
- it happened **before** `invRef.set`, so **no invoice document was written at all** — nothing
  in their member portal, no record anywhere of what was owed;
- `invoiceEmailSent` was never set, so it retried every night and failed identically, for ever.

⚠ **It was exactly the new members, and only them.** `chargeNewMemberFee === true` is the
one thing that reaches that branch — the Add Customer box, and the set-up fee carried across
from a quote. A returning customer billed perfectly throughout, which is why nothing looked
wrong from any screen.

⛔ **AND NINE CHECKS OVER THAT SAME FUNCTION PASSED THE WHOLE TIME.** `run-all.js` reads
`runInvoiceBatch` with `sectionFrom` and regexes in nine places, and the source *looks*
right, because it is right apart from one identifier that does not exist. **A text check
cannot see scope.** This is the lesson Suite 10 wrote down for `syncPayerInvoice` — *"a regex
cannot catch an undefined variable and a text-only check is exactly what let the `forTotal`
crash ship for a day"* — arriving a second time in the same family of code, and nothing had
ever RUN the nightly run.

⭐ **So `nightly-invoice.test.js` runs it**, against a fake Firestore, and the check that
earns the file is a **pair**: the same fixture with `chargeNewMemberFee` flipped. Either row
alone proves nothing, because the whole failure was that one branch threw while the other
worked. 11 of 11 sabotages red-checked on the server, 7 of 7 on the screen.

⚠ **Checklist row 114 could not reach it either, and was version-bumped to say so.** Its
step 2 asked for an ordinary test customer, which takes the working branch — so a clean pass
of the one manual row about the 7 PM run said nothing about the people who were not being
billed. It now says to tick the Installation Fee box.

⚠ **The fix is `Timestamp.now()`**, the same call `invoicedAt` makes eleven lines below: a
real Timestamp rather than a server sentinel, because the `{{due_date}}` maths further down
reads this invoice back inside the same run.

### A Venmo payment used to be invisible, and now somebody is told to look

⛔ **Venmo tells us nothing.** It is a deep link — `venmo.com/HighLightingUtah?txn=pay&amount=…`
— with no webhook, no callback and no receipt coming back to us. PayPal records itself
through `paypalWebhook`; Venmo records *nothing*. So a customer who paid that way stayed
**Unpaid on every screen**: they went onto the 1 February text list, and would have
collected an April late fee for money they had already sent.

⭐ **The amount on that link is a PRE-FILL, and that is the whole design constraint.**
Addie, asked to fix this: *"you can change the amount so if someone changes the amount it
can be problamatic."* She is right — the payer confirms in the Venmo app and can edit the
figure there. So nothing in this reads that number as a payment, and nothing stores it.

**How it works now:**

| | |
|---|---|
| **Pressing Pay with Venmo** in the portal | stamps `venmoOpenedAt` on the customer, and **nothing else** |
| **The office sees** | a **Check Venmo** chip, and a **Waiting on Venmo** filter in All Customers |
| **The money is recorded** | by hand, from the Venmo notification email, so the figure entered is the one that actually arrived |
| **The mark goes away** | by itself, the moment that payment settles them |

⛔ **The entry is manual because the data cannot be reached any other way.** Addie: *"We
can't even login to venmo we just see it if it comes to email so I think it will be easiest
if this was manual."* A statement importer was offered and turned down on those facts, not
on effort — the existing payment importer would take the amount from a file, which is safe
by construction, but there is no login to get a file from. **Do not re-propose it** unless
the Venmo access changes.

⛔ **No amount is stored, deliberately.** The only number that could be recorded at the
press is what we *asked* for, which is already on the bill and derived by one rule — a
snapshot would be a second opinion about a balance, sitting next to real money. And the
shortfall she is worried about is visible without it: she enters what the email says, the
bill comes out **Partial Payment**, and they stay on the chase list with the gap showing.

⚠ **The mark is derived, so nothing has to clear it.** Opening Venmo is a historical fact;
what changes is whether they still owe. `custWaitingOnVenmo` asks the bill, so the chip
disappears the instant the payment is entered — stored fact, derived display, the same shape
as `derivedDoneFor`. **A part payment leaves the mark standing**, which is exactly the
short-payment case.

⚠ **It is not in `PORTAL_READ_FIELDS`.** *"We have not seen your payment"* is a thing we
cannot honestly say when nobody has checked yet, and saying it to somebody who really did
pay is worse than saying nothing.

⚠ **And it does not promote Venmo.** Her 2026-09-01 ruling — *"I want venmo under other
payments not showing at all cause I want venmo to be a last resort"* — is untouched: the
button stays inside a `<details>` that is shut on every render. Recording a press must not
make it a more visible option.

⚠ **The ledger's `venmo` method finally has a writer.** `PAYMENT_METHOD_LABEL` has carried
that label since the ledger was built and nothing ever wrote it. The method is derived from
the mark and the note says so, rather than costing a second prompt on every payment — a
customer who opened Venmo and then paid by cheque is filed as Venmo, which is a wrong line
in an audit trail and not a wrong balance.

⚠ **What this does NOT catch, said plainly: a click in an EMAIL.** The Venmo button is also
in the nightly invoice, the payment receipt and the late-fee email, and a click there is a
plain link in a mail client — there is nothing to record it with. So the list is *"who
pressed it in their portal"*, not *"everybody paying by Venmo"*. The ordinary Unpaid and
Partial filters are still what covers the rest.

### A bill held by an unfinished house is named now, not just counted

A payer's bill covers every house they pay for, and the nightly run holds it until all of
them are finished. That is Addie's own rule (**MON-12**: *"After the last persons house is
done if there are multiple people on one bill is when they will be charged"*) and **it has
not changed**. What changed is the silence around it.

⚠ **A held bill used to be a bare number.** `skippedNotDone++` and `skippedNeedsFix++`, two
counts in the nightly text, naming nobody, flagging nothing, raising no note. So one house
nobody ever marks done — or one fix flag nobody clears — quietly stopped that payer being
billed for the whole season, and the only trace was a figure that looks the same every
night. Compare `skippedNoEmail`, which names the people, flags the record *and* raises a
note; its own entry above is the argument, because it learned this a month earlier.

⭐ **It is two speeds, because most held bills are correct.** Between the crew doing the
Andersons' first house and their fourth, that bill is held every night and nothing is wrong.

| | When | Where it shows |
|---|---|---|
| **named** | as soon as any house on the bill is finished | the nightly run log, and the *Nightly Billing Needs You* note |
| **flagged** | once that finish is **10 days** old (`BILL_HELD_DAYS`) | `billHeld` on the payer, a *Bill Held* note, the **Bill Held** filter in All Customers, a chip on the row, and a Health Check row |

⚠ **Flagging the ordinary case is the cries-wolf failure** this file names in four other
places — it would tag most of the book in October and teach the office to click past both
the tag and the note.

⚠ **A payer with nothing finished is not named at all.** Nothing has been earned; the crew
simply has not been yet. They are still *counted*, so the run log adds up.

⚠ **The clock is `completedAt` on the earliest finished house on the bill** — never a stored
counter, which would age the hold by a day every time the batch re-ran, and **never
`scheduled`/`scheduledDate`**, which are the two stamps *"Why a row said scheduled for a day
that is not on the schedule"* records as outliving the booking they describe. A billing
warning inherits that unreliability the moment it reads them.

⚠ **The flag lands on the payer**, picked by `payerHouseOfServer` — the same rule that
decides the name on the invoice email. That rule was inline in `runInvoiceBatch` and had to
come out, because a tag landing on a different house than the bill's own name is the
disagreement this app already shipped once, on these very four Anderson houses.

⚠ **The note goes up once, not nightly**, guarded on the flag not already being set — but
the *reason* is rewritten every run, because the blocking house can change while the hold
stands.

⚠ **And the same run clears it.** A flag with only one way in is the sticky bug
`functions/index.js` has already been bitten by (`maybeNextYear`), so the writer that sets it
is the only thing that decides it is over. The office screen additionally drops the tag the
moment `invoiceEmailSent` goes true, which covers the hours between the bill going out and
the next 7 PM.

### How the takedown days are made

Addie, 2026-09-23 ([[SCH-88]] to [[SCH-91]]): *"Jan 4 is fine, first hung first down, but
make it so we can move it sooner if necessary"*, *"Lets do the bussiest town first"*,
*"No people that say no or beack next year don't get takedown"*, *"40 per day for
takedown."*

**Until then the takedown days were copied once, from the imported CSV** (`seedTakedowns`),
and nothing ever made another. Anybody added after the import had an install day and no
takedown day, and a takedown day went on grouping houses by an install day that Recalculate
had long since rearranged.

**Now ⚙ Recalculate everything rebuilds them from the customer records** (`rebuildTakedownDays`):

- **Planned ahead** ([[SCH-94]]): anybody on an **install day** of the plan is given a
  planned takedown before they are hung, so the whole takedown season can be seen and
  printed in September. Until they are hung, their install day stands in for the hang
  date. If they then say **No** or **Back Next Year**, or are **deleted**, the customer
  sync notices within minutes and rebuilds the takedown days on its own — no button.
  A takedown day inside the 48-hour lock is never touched.
- **Who:** lights up (`completed`) and not down yet (`removalDone`). Nobody who said **No**
  or **Back Next Year** (either the RSVP answer or the office badge), and nobody never hung.
  Anyone hung who then said No is **named on the press**, because that is lights left on a
  roof and the office should see who.
- **Order:** the town with the most takedowns waiting leads each day, recounted before the
  next day. Inside a town, **first hung comes down first** (`completedAt`).
- **Size:** 40 a day. A town that cannot fill a day borrows from its **neighbours** only —
  the same nearby-towns list and distance test the installs use.
- **When:** from the **Takedown start** box, 4 January by default. The box moves every new
  day earlier or later. If that date has already gone by, they start after the 48-hour lock.
- **What stays put:** a takedown day inside the 48-hour lock is kept whole, and a takedown
  already ticked stays as the record. The install days are not touched by any of this.

**Soonest possible / Latest possible, one customer at a time** ([[SCH-92]]). Every takedown
row on the Schedule's Takedowns tab carries two buttons (and **Normal** once one is set).
The choice is saved on the customer as `takedownTiming`, so a Recalculate keeps it, and
the house moves straight away to the first or last takedown day that is not locked.
Addie: *"everyone will be scheduled as normal unless we push earliest or latest"*.

- **Soonest** customers go on the first takedown days. Those days are filled up to 40 with
  ordinary houses from the same towns and their neighbours, so a first day is never short.
- **Latest** customers go on the last days, and those days are NOT filled up — that would
  push other people to the back for no reason.
- **Start New Season clears it** ([[SCH-93]]), in the same write that clears `removalDone`,
  so a choice made this season does not carry into the next.

**The Fixes and Takedowns tabs have their own name search** (2026-09-23), the same box the
Scheduling tab has — name, address, town or phone, over that tab's own days only. One
renderer (`renderSearchIn`) serves all three, so a match found on any tab keeps its own
controls. Proved in run-all.js Suite 352.

Proved in run-all.js **Suite 351**.

### A finished takedown resets with the season

Addie, 2026-08-29, asked directly: *"Oh so if we removed lights from someone's house that
should reset for new season."*

⚠ **It was the one job-done flag left standing.** Start New Season clears `completed`,
`invoiceEmailSent`, `scheduled`, `scheduledDate`, `assignedCrew`, `chargeNewMemberFee`,
`needsDayAssignedAt`, `rejoinedForSeasonAt` and `cameBackThisSeasonAt` — and did not clear
`removalDone`. Nothing else in the app ever did either: the only other writer of
`removalDone: false` is the Mark Done toggle being unticked by hand. So a customer whose
lights came down last December read **Removed** all the way through the new season, until
somebody visited the record.

⚠ **Same shape as `completed`, which is why it belongs beside it.** Both say a job was
finished *this* season, and neither is true of the season about to start.

⚠ **The date stays.** `removalDoneAt` is untouched, like every other date in that write —
the history needs it to say when last season's takedown happened, and `seasonResetAt` is
the line that stops it reading as this season's. **Clearing the flag and keeping the date
is the whole design**, and the tempting "tidy" fix that nulled both would throw away the
only record the work ever happened. Asserted in both directions.

⚠ **In the same write as the rest of the reset**, and checked. Start New Season rewrites
every customer in one press and cannot be undone; a separate write can fail on its own and
leave half the book reset.

### Three steps that looked dateless and were not

Three boxes on the journey page carried no dates at all, and each was hiding a real one.
**The census could not see it**: it only asks that every field on the dated path is drawn
*somewhere*, so a field already drawn on one step is not missed when a second step that
also carries it names nothing.

⚠ **The two starts are the point.** Somebody typed in by the office, or brought in by the
master sheet, has no quote-raised day and no approval day — `createdAt` is the only date
they have. Until the joining row was added, the history read that field off the **quote**
alone, so the moment those customers came into existence was invisible for most of the
book.

⚠ **And a decline is dated exactly like an approval.** `quoteRespond` stamps
`approvalRespondedAt` alongside the status **before** it branches on the action, so a no
carries it as surely as a yes does. Drawn bare, the page read as though only a yes is ever
recorded — and *"did they actually reply, or did we take somebody's word for it"* is the
question behind every argument about a quote, on a no more than on a yes.

### Two rows for one colour change, on purpose

Editing colours produces **two** lines on a customer's history, and it is worth saying why
rather than leaving somebody to find it and tidy one away:

- the **step** — *"Asked for different lights — they changed them in their own portal"* —
  answers **when**, as a stage of the journey, and **who**;
- the **log row** — *"Light colours: Warm White → Red, Green"* — answers **what it changed
  from**, which a date cannot carry.

That split is the whole design of the change log, in its own words: *"a date can say the
address moved on 3 October and never what it moved FROM"*. They are two mechanisms
answering two questions about one event, and dropping either loses the half the other
cannot say. `CUSTOMER_FIELD_QUIET` already suppresses `lightsChangedAt` **as a field edit**
so the date itself is not logged twice.

⚠ **If it reads as noise on a real record, take the log row, not the step** — the step is
what the journey page and the path both draw, and the office's from→to survives in the
activity log either way.

### Checked and closed: the portal read whitelist

CLAUDE.md names a silent-blank class — *"a field the client reads must be in that
function's read whitelist or the customer never sees it"* — so every field `index.html`
reads off a portal record was swept against `PORTAL_READ_FIELDS`. **Nothing is missing.**

⚠ **Eleven looked missing and all eleven are fine**, which is why this is recorded rather
than left for somebody to run again. Nine are read off a variable called `record` that is
reused for the **invoice** document, which has its own whitelist (`INVOICE_READ_FIELDS`).
`lightChangeFreeUntil` is set by `portalInvoice`, not `portalLookup`, and
`currentLookupRecord` — despite the name — is filled from the invoice call.
`addrDoc.portalToken` is assigned by the browser from the response's `token`, not read off
the record at all.

⚠ **And it is deliberately not a gate.** Disambiguating which document a variable named
`record` holds is exactly the leaky attribution that was abandoned for the by-document
check above, and for the same reason: a gate that cries wolf on correct code is one
somebody switches off.

### A step that reads the wrong document is silently dead

Each history step names the document its field comes from — `cust`, `quote` or `inv`. If
that is wrong the step is **silently dead**: `customerHistory` looks the field up on a
record that never carries it, finds nothing, and skips. No throw, no warning, no row, for
everybody.

⚠ **The other two censuses are blind to it by construction.** `queue-date.test.js` proves
the field is *written* with a real time somewhere; `history.test.js` proves the field is *on*
the step list. Both are perfectly satisfied by a step pointed at the wrong document — the
field really is written, and it really is listed. Only the `from` is wrong, and nothing
looked at it.

⚠ **It happened twice in one day, and the second one was mine.** `createdAt` was read off
the quote alone, so most of the book had no joining row. Then `formCompletedAt` was added
reading off the **customer** when both of its writers put it on the **quote** — the portal's
own form writes it there, and `quoteSaveDetails` writes it there for somebody following an
emailed link. It could never have fired for anybody, and every check in the repo passed.

⚠ **Working out the home from the source was tried and abandoned.** The writes take five
different shapes across two files, and the best attribution still produced six false
mismatches and four unknowns. A gate that cries wolf on correct code is one somebody
switches off.

⚠ **And a behavioural check alone could not do it either** — proved by red-check, not
assumed. Populating one document at a time and counting rows misses a field *moved between*
two documents, because the fixture is built **from the declaration under test**, so any
assignment is self-consistent. That is the trap this repo keeps meeting.

⚠ **So the test states it independently** — a frozen `FIELD_HOME`, exactly the argument
`options-audit.test.js` already makes for its `AGREED` map. It is a second copy and is meant
to be: its whole value is being written from the **write sites** rather than from the step
list, so the two can disagree. Each entry was checked at its writer, not inferred from its
name — `formCompletedAt` reads like a customer field, which is precisely how it shipped
wrong. **If you add a step, open the writer.**

### The day they joined, for everybody who never had a quote

`HISTORY_STEPS` read `createdAt` off the **quote**, so it answered nothing for a customer
who arrived any other way — typed in by the office, or imported from the master sheet, which
is most of the book. Their history simply began at whatever happened to them first, with no
row anywhere saying when they became a customer.

⚠ **The path census could not have caught this one either**, and the reason is worth
noticing because it is a *third* shape: `createdAt` was already on `PATH_STEPS`, so every
list was satisfied — the field is written, the field reaches the history — while the row was
missing for almost everybody, because it is read from the wrong **document**. It takes
running the history against a customer who has no quote at all.

⚠ **A quote customer gets both rows**, which is right rather than duplication: the day
somebody asked for a price and the day they became a customer are different days, often
weeks apart, and the gap between them is a real thing to look at.

⚠ **All six creators do set the field** — checked one at a time. The field was never the
problem; nothing read it. A census now freezes that, and it is written against **the object
that is actually written**, not the function around it: a first version searched the whole
enclosing handler and the red-check proved it could not fail, because those handlers write
several collections and a `createdAt:` belonging to something else satisfied the search.

⚠ **And a scan that looked inside the `addDoc` call answered the original question
wrongly.** Four of the six build their object in a variable above the call and pass it by
name, so a scan of the call's own parentheses reported them as missing the field when every
one of them sets it — *"three of six never set it"* was a confidently wrong answer that sent
a whole line of work in the wrong direction until it was checked one at a time by hand. The
census reads both shapes now, and says *"could not read the object"* as itself rather than
reporting it as a missing field: the two need different fixes and only one is about the app.

### A waived $30 fee left no trace at all

`lightFeeWaived` is a **local variable** in the Edit Customer save. It decides whether the
$30 light-change fee is charged and then goes out of scope: nothing is written, no field
moves, and the only thing that ever said it happened was a toast — which is gone the moment
somebody looks away.

⚠ **The asymmetry is the fault**, and it is the same shape as everything else found today.
A fee that **is** charged lands on the invoice as a `changeFeeNotes` entry with its own
amount, reason and date, and `historyNoteRows` reads it straight onto the customer's
history. A fee that is **waived** produced nothing anywhere — so *"why was this customer not
charged for changing their colours"* had no answer, and the record was indistinguishable
from one where nobody was ever asked.

⚠ **The log, not a field.** This is an act somebody performed, not a state the customer is
in. A `feeWaived: true` on the record would be read back by something eventually and would
then have to be cleared, and there is no correct moment to clear it.

⚠ **Its own row, not folded into the edit sentence.** That sentence lists what *changed* and
is capped at twelve fields; a waiver is precisely a thing that did **not** change, so folded
in it would be the first line dropped by the cap and the last one anybody would look for.

⚠ **Guarded on both the flag and the amount.** `lightFeeWaived` starts false and stays false
when there was no fee to waive at all, so the flag alone would eventually log a waiver on an
ordinary save — and a log with invented rows in it is one nobody trusts.

### What a customer changed in their own portal

Addie's list ended *"or changed timer settings this date. Changed address this date."* Both
are **edits** rather than stages, and the answer to an edit is a log line rather than a
stamp — *"Address changed on 3 Oct"* is a worse answer than none, because the question is
always what it changed **from**. `describeCustomerChanges` does exactly that for the office.

⚠ **And it did nothing at all for the customer.** The activity log is written only from
`admin.html`, so a timer switched on in Edit Customer produced *"Timer: no → yes"* and the
same switch flicked by the customer in their own portal produced **nothing** — not a stamp,
not a line. The office half looked complete, which is why nobody noticed the other half was
missing. Exactly the asymmetry `lightsChangedVia` exists to close one level up, in a new
place.

⚠ **Two copies, so a parity test** — the same answer this repo gives the invoice maths, and
for the same reason: a browser ES module and a Node function cannot share code. What keeps
it small is the **scope**: the portal can only ever write `PORTAL_WRITE_FIELDS`, so
`PORTAL_CHANGE_LABELS` is deliberately that set and no more, and `change-log.test.js` runs
both copies over every one of them in six shapes and fails the moment they disagree about a
sentence. It asserts they are **right** as well as equal — two copies wrong in the same way
agree perfectly.

⚠ **The diff is taken before the write and posted after it.** Taken afterwards it compares
the new record with itself and reports nothing ever changing; posted before, a line about a
save that then failed is the log claiming something happened that did not.

⚠ **It says it was them.** Every other row in that log is one of the four people who share
the dashboard, so a portal edit worded like an office one would be the log actively
answering *"who changed this"* wrongly.

⚠ **It cannot break the save.** `logPortalChange` swallows its own failure — this runs on a
path that also queues builds and charges a $30 fee, and a note about a change is worth less
than the change. `firestore.rules` needs no edit: the function writes with the Admin SDK,
and the history reads the log from a signed-in dashboard.

⚠ **One of this section's own checks was vacuous and the red-check caught it**, for a
reason worth writing down: `hasOwnProperty` is **true** for a key explicitly set to
`undefined`, so every fixture written as `{f: undefined}` sails past the never-held guard
without reaching it — and for a yes/no field both sides render `no` either way, so the
earlier equality return fires first and the guard is never consulted at all. Deleting it
entirely left the whole section green. It takes a field genuinely absent and a value that
renders as an empty text but not as `(blank)` — a zero — to reach it.

### Every date the code writes is on a path, or is said not to be

The colour change above was found **by hand**, one field at a time, and only because
somebody happened to re-read Addie's list. So the obvious next question was how many more
there were. Sweeping every field in the four source files that is written with a **real
timestamp** — a server sentinel, a `Timestamp`, a `new Date`, or the `ts` a shared rule is
handed — turned up **thirty-five more on no path at all**, and **twelve of them were plain
stages of a customer's journey whose field was already being written**. Two were Addie's own
words a second and third time: *"or maybe next year date"*, *"or requoted on"*.

⚠ **Neither existing census could have found them, and that is the finding.**
`queue-date.test.js` proves every field **on** `PATH_STEPS` is written and dated;
`history.test.js` proves every field **on** `PATH_STEPS` reaches the history. Both are
perfectly satisfied by a field that was never put on the list — it is *absent from the
question*, not answered wrongly. So the sweep has to start from the **code** and work back
to the list, which is the opposite direction from everything else in that file.

⚠ **The pairs are what was really missing**, and each one is a question somebody actually
asks:

| the easy half | the half that was missing | the question it answers |
|---|---|---|
| `approvalRespondedAt` | `quoteRespondedAt` | did they reply, or did we take somebody's word for it |
| `invoicedAt` | `invoiceEmailSentAt` | was a bill raised, or did it actually go out |
| `lightsRecycleRequestedAt` | `lightsRecycledAt` | asked back, or actually back on the shelf |
| `requotedAt` | `requoteAppliedAt` | when the price changed, or when they agreed to it |

Flattened into one row each, the history answers the easy half **and looks complete doing
it** — which is worse than showing nothing, because somebody acts on it.

⚠ **`requotedAt` could not be a step at all**, and that is why it needed its own mechanism.
It lives on the **quote**, and a re-quote is a separate quote document — the history reads
only the quote that *converted* them, deliberately, so a re-quote raised last week does not
read as the day they joined. A step keyed on it would have looked right in the list and
found nothing for almost everybody. `historyRequoteRows` gives **a row per re-quote**,
because three re-quotes in a season is a house nobody has measured properly and a single
"last re-quoted on" hides exactly that — each naming its kind, since an addition, a move and
a corrected price are three very different amounts of work.

⚠ **"Not a journey date" is a legitimate answer and most of them are** — a clock-in, an
export, the nightly run's own last-run marker. What is not legitimate is *silence*. All
twenty-seven now carry their reason in `NOT_A_JOURNEY_DATE`, and a new dated field fails the
build until somebody decides which it is. **That is the whole difference between this and
the sweep that found them**: the sweep was a thing somebody thought to run once.

⚠ **And the excuse list cannot go stale either.** A field that stops being written must
leave it, or it silently excuses a name that no longer exists — and the next real field with
a similar name inherits the excuse.

⚠ **All three lists agree now, with no standing notes.** Both censuses used to end in a
"the page names N fields the path does not" note, and those notes had been true and ignored
for weeks. **A note is not a gate.** The seven strangers are on the path; the two that
genuinely are not stages carry reasons; and the strangers check now only considers fields
that are dates, so a step naming `requoteKind` no longer fires a note for ever — which costs
the real notes their audience.

### A merge says what it took, and from where

Merging duplicates writes another record's values onto the keeper and then **deletes that
record**. Until 2026-08-29 nothing said which record, or when, or what was taken — so *"why
does this customer have an address they never gave us"* had no answer anywhere. The activity
log records a count with an empty id, so even that cannot name them.

⚠ **This is the one event on a record that was previously unrecoverable.** Everything else on
the keeper can still be read; the spare is gone the moment the delete runs, so if its id is
not written down at the merge it cannot be recovered by anybody. `mergedAt`, `mergedFromIds`
and `mergedFields` now ride **in the same write as the gains** — a second write can fail on
its own and leave a record carrying another's values with nothing saying so, which is worse
than the state being fixed because it looks clean.

⚠ **THREE PLACES ABSORB A RECORD, AND THE COMMON ONE WAS MISSED FIRST.** `mergeFieldsFrom`
is the shared rule for taking another record's values, and the Danger Zone merge is the one
that got the trace on the first pass — while the **sheet sync's fold-in does the same thing
on the path that actually runs often**. The Danger Zone tools are used rarely and
deliberately; folding in a spare copy happens on an ordinary sync. `queue-date.test.js` now
censuses every caller, so the rare path cannot be fixed while the common one is missed —
which is exactly what happened. Two callers only *scan* (building the preview of what a merge
would gain) and are named as such, verified rather than assumed: neither body contains a
write of any kind.

⚠ **Only when something was actually taken.** A merge that gained nothing is a spare empty
copy being tidied away; stamping it would claim this record was built out of another when it
was not.

⚠ **AND A FOURTH TOOL DELETES WITHOUT TAKING ANYTHING AT ALL, which the census above could
not see.** Danger Zone → **Duplicate customers** refuses any group where a copy holds
something the keeper does not — that superset rule is the whole reason it is safe to delete
rather than merge — so it never calls `mergeFieldsFrom`, and a census over that function was
blind to it by construction. It left no trace anywhere. It now writes `mergedFromIds` with
the ids that **actually went** and `mergedFields: []`, which is the honest answer rather than
a missing key: `historyMergeWords` prints the bare *"Merged with a duplicate record"* for an
empty list and appends *"— took …"* for a full one, so the two tools read differently on the
history without either of them lying.

⚠ **So the census is over the DELETE now, not over the merge.** Deleting a `jobAddresses`
document is the irreversible act; whether values moved first is a detail of how. All five
sites are named in `queue-date.test.js` with what happens to the memory of that record, and a
sixth fails the build until somebody decides. **"Nothing to trace" is a legitimate answer said
out loud** — Delete All Customers empties the book, so there is no keeper left to write onto,
and `hlxRemoveCustomerToRecycle` copies the whole record into `archivedCustomers` first, so
nothing is lost to trace.

⚠ **AND THE FIRST RED-CHECK PASS MISSED THE ONE THAT MATTERED.** Wrapping the whole trace
write in `if(false)` left every string exactly where it was and all three checks stayed green
over a write that could never run — this repo's oldest recurring fault, *"a message that is in
the source is not a message on the screen"*. The guard is now asserted as **the collected list
of ids**, which is both the reachability proof and the only-write-when-something-went rule in
one line.

⚠ **The history names the fields**, not just the event — *"took address, housePrice,
gateCode"*. "Merged with a duplicate" beside a date leaves the actual question, which of these
fields is not theirs, exactly where it was.

### Changes saved for next season (2026-12-08, [[WH-51]])

Addie: *"I need a 2027 place were we will make changes for 2027"* and *"we should be able to add 2027 when changing light colors, wire, timer etc."* **Edit Customer** has a tick under Outlet Timer: *These colour, wire and timer changes are for next season*. With it ticked, whatever the colour boxes, Wire Color and Outlet Timer now say differently from the record is saved as `nextSeasonChanges` on the customer, and the boxes are put back before the rest of the save reads them — so **this season is untouched**: no $30 fee, no 48-hour lock, no build, no colour-change row. A second save adds to the first. **Warehouse › 2027** (the tab names the year itself: from October it is next year, January to September it is this year) lists every customer with one — what they have now and what they will have — with Edit, Remove and a printed list. **Start New Season** names how many there are in its dry run and confirmation, then after the customer reset writes each one onto the record through the same rules the Edit Customer save uses: new colours queue a Build and a Color Change row (`lightsChangedVia: office`), a wire change queues a Build, a timer on its own goes to Timers or Remove Timer. No fee. The saved change is cleared in the same write (`nextSeasonAppliedAt` stamped), so pressing again cannot apply it twice. ⚠ Every customer with a change, not only the ones in the reset scope — like the referral links. Gate: `next-season-changes.test.js` (`npm run test:nextseason`).

### Where one season ends and the next begins

Start New Season clears the **flags** and keeps every **date** — `completedAt`,
`lightsQueuedAt`, `lightsMarkedBuiltAt`, `assignedCrewAt`, `removalDoneAt`, the fix pair.
That is right: wiping them would throw away the only record any of it happened, and *"queued
on the 2nd, built on the 9th"* is the whole point of having them. What was missing was a
**line between the seasons**, so a record carried last year's dates beside this year's flags
and the customer history ran the two together — last October's install reading exactly like
this October's.

The reset now also stamps **`seasonResetAt`**, and the history draws it as a divider:
*"— New season started. Everything below here is last season —"*. Newest-first, everything
under that row belongs to the year before.

⚠ **It is a marker, not a clear**, and it is the only thing added to that write. Nothing
existing reads it, so it changes no behaviour.

⚠ **`removalDone` is NOT cleared by the reset, and nothing else clears it either** — the only
writer of `removalDone: false` is the Mark Done toggle being un-ticked by hand. So a customer
whose lights came down last December reads *Removed* all through the new season. `completed`
and `removalDone` are the same shape of fact and the comment on that write explains why each
of the other eight fields is cleared; this one is not mentioned, which makes it look like an
oversight. It is **Q-026** rather than a fix: Start New Season rewrites every customer in one
press and cannot be undone, and if `removalDone` is meant to persist then clearing it would
tell the warehouse a set is out that is not.

### A regex with a quote in it was hiding two false greens

`escHtmlPrint` in `employee.html` is `/[&<>"']/g` — an apostrophe and a double quote inside
a character class. `matchBrace` has its own quote handling, separate from the comment mask,
and read that apostrophe as opening a string. The string never closed, the brace depth never
returned to zero at the real closing brace, and **that function claimed a range of 35,656
characters** — so every `enclosing()` lookup in that span answered `escHtmlPrint`, including
a write inside a handler twenty thousand characters later. After the fix its range is **177**.

⚠ **It surfaced the day `employee.html` joined the census**, not before: a wrong answer about
a file nothing asked about costs nothing.

⚠ **AND FIXING IT EXPOSED TWO CONNECTIONS THAT HAD BEEN GREEN FOR THE WRONG REASON** — which
is the false green this whole page exists to prevent, occurring in the page itself:

- the `status` row anchored on `status:'closed'` **with no space**, which appears only inside
  comments; the real writes have a space. The anchor landed on prose, and an over-long range
  around it happened to contain a real write.
- the `rsvpRespondedAt` row named `hlxReadSheet`, but the Yes sheet's rule lives in that tab's
  own anonymous `holds` predicate. Same cause: a range longer than the function.

Both are repointed at the code that really does the work. **Neither was ever a broken
connection — they were correct arrows pointing at the wrong place**, and only a scanner
telling the truth could tell the difference.

⚠ **A `/` is divide or regex depending on what precedes it**, so it is decided by the
standard heuristic — after a value it is division, after an operator, comma, bracket or
keyword it opens a literal. Unrecognised, it behaves exactly as it did before, so the safe
direction costs nothing.

### The crew portal is watched now, even though nobody opens it

Until 2026-08-29 `queue-date.test.js` read **only** `admin.html` and `functions/index.js`, and
that absence was the structural reason several holes could sit unseen. The crew portal writes
**six customer states** — the build flag, the recycle flag, the fix flag, `completed`,
`removalDone` and the customer number — and two of the three census gates could not see any
of them.

⚠ **Two of the three were repaired the same day**, once they were visible. The warehouse
toggles now stamp `lightsMarkedBuiltAt` and `lightsRecycledAt` on the tick, the same fields
the office writes — each was one line, and a screen that comes back carrying a known hole is
worse than one that comes back clean. **Neither dates the untick**: un-ticking is somebody
undoing a mis-tick, not a bundle being unmade, and dating it would record work that never
happened over the record of work that did.

⚠ **And its Add a Customer never told the warehouse at all.** A customer entered through the
crew portal got a record with no build flag — so nothing was ever made for them, and a crew
would arrive at a house with no lights for it. Fixed and declared as a real queueing place,
**ungated** on Addie's own ruling (WH-20, *"we want to build everyone"*): that door collects
no colours, so every customer it makes lands in the build queue's **Check lights** group
([[WH-41]] — a *Waiting on light colours* block until 2026-09-18), which is visible and has
an Edit button. Gating the flag would make those houses invisible instead, which is the bug
that ruling closed.

⚠ **The third is left, and it is the one that is not a one-liner.** The crew ticking a stop
done writes `completed`, `removalDone` and `needsFix` straight rather than through
`HLX_DONE_KINDS` — which lives in `admin.html`. Dating those three means porting the shared
rule into another file, which is a real job with no reader today and would put a **second
copy of "what done means"** in the codebase unless done properly.

⚠ **They are named, not skipped.** The portal is out of use this season (owner, 2026-08-21:
*"were not using the employee portal this year"*), so `DORMANT_CREW_PORTAL` lists each write
with the reason it is left alone rather than repaired — repairing a screen nobody opens is
work with no reader. Excluding the file instead would mean a **new** undated write could
appear there and nothing would say so, which is exactly the state being closed. Listed, they
are a to-do: if the portal comes back, that list is what to work through first.

⚠ **An exception must still describe something.** A name that no longer matches anything in
the file excuses nothing and hides the rename, so that is checked too.

⚠ **Dormant is not harmless**, which this repo learned once already: `silent-failures.test.js`
sweeps the same file because `whToggleRecycle` cleared a customer number and then swallowed
the pool write, leaving the number on nobody's record and in no pool.

### A payment that finds no bill — half closed

⚠ **THIS SECTION USED TO BE HEADED "an open hole" AND SAID NO SCREEN READ THE COLLECTION.
That stopped being true on 2026-08-30.** The original text is kept below the line because it
is the argument for why the remaining half is still open.

When a card is captured and the invoice document cannot be found — usually because the phone
or email the bill is keyed on has changed — `recordUnmatchedPayment` files it in
`unmatchedPayments` and texts the office, if an alert number is set. **What happens now:**

- **A System inbox note**, written by the server at the moment the capture is filed and
  deduped on the capture id, so she hears about it *before* the next night's invoices go out
  (Addie: *"we need unmatched invoice to come up in system inbox before we send it out"*).
- **A Health Check row**, `unmatchedPayment` (MON-29 — *"Put that in health check."*), fed by
  `hcLoadUnmatched`, which leaves `hcUnmatched` **null** on a failed read so a silence is
  never mistaken for an all-clear.
- **A banner on the Invoices tab**, `renderUnmatchedPaymentBanner`, naming the customers the
  payment might belong to.
- **A way to clear one**: Health Check's *Not a problem*, which writes to
  `healthCheckDecisions` and **never** to `unmatchedPayments` — so that collection stays
  `allow write: if false` and **no `firestore.rules` deploy is needed**.

**What is still open.** Whether an unmatched payment may ever be *applied* to an invoice from
Health Check — the remaining half of **Q-025**. Applying it, refunding it and marking it seen
are three different answers about somebody's money, and only *where it shows* has been
settled. That is why none of the three surfaces above carries a fix button.

---

*The original entry, kept because it is why the remaining half is still open:*

> Three things were true at once, and each was checked rather than assumed: nothing anywhere
> writes `resolved: true`; no screen in `admin.html` read that collection at all;
> `firestore.rules` says `allow write: if false`, so even a screen that existed could not mark
> one dealt with. Meanwhile the customer's own portal reads **Paid in Full**. Real money,
> correctly captured, in a place with no way in and no way out.
>
> ⚠ **It was drawn on the path as an ending**, because that is what it was — money in, nothing
> out. Drawing a route onward would have described a repair nobody had built, and the value of
> that page is that it is true.
>
> ⚠ **Letting the office write to that collection needs a `firestore.rules` change, which CI
> does not deploy** — it needs `firebase deploy --only firestore:rules` by hand. That
> constraint is exactly why *Not a problem* was built to write somewhere else instead.

⚠ **And it is a hole, not a ruling**, so the finding itself is deliberately not in the
questions map — that file holds judgement calls she made. Her answers *about* it are: MON-29
(where it shows) and MON-30 (the inbox note and the invoice banner).

### The Connections page — the path, the tabs, and what runs by itself

**The path is a graph you walk, not a list you read.** 43 steps, four ways in, and every
step offers the things that can happen next.

**Four doors, and one of them is new (2026-08-30).** Addie: *"for old costumers are
starting point is just at RSVP can we work on those paths to"*. `rsvpasked` was a
*through*-step, reachable only by walking the whole first-season path from a quote — so
the ~960 people already on the books had no starting point of their own. It is a start
now, and it gained the date it always should have had (`rsvpSentAt`, the stamp
`seasonRuleIsLive` reads to decide whether anybody may be dropped for not answering).

The returning path was also **thin**: a yes went straight to the warehouse. It now draws
what a yes really does (`seasonYesUpdates` cancels a queued recycle, re-queues a build
only where that recycle happened, clears the badge in both its fields, and stamps both
the planner's instruction and the office's badge), plus the price-only re-quote where the
warehouse does nothing, and the second door out of the season — **the office badging
somebody Back Next Year**, which is a different field from the customer answering the link
and is the exact split `isOutForSeason` was fixed for.

**A pedigree per tab** (2026-08-30). Addie: *"make a pedigree branch for each of the
following tabs"* — Quote, Customers, Routes, Schedule, Warehouse, Invoices. Each drops you
into the **same graph** at that tab's own root, so a step can never say one thing on the
full path and another on its tab. Each names where its work hands off, and the hand-offs
**form a chain**: Quote → Customers → Warehouse → Schedule → Routes → Invoices, each one's
hand-off being the next one's root. ⚠ That order is the order work really happens in, not
the order the tabs were listed — a bundle is built before a day is planned.

**Two path errors were found and fixed** while checking it:
- `newMemberFeeAppliedAt` was drawn on **Paid**. `runInvoiceBatch` stamps it when the
  invoice is *built*, so the page said a customer is charged their $30 at the moment they
  settle — the one place somebody querying that charge would look. It is on **Invoiced**.
- **Back next year** went only to a fresh quote. Somebody already a customer gets the
  *RSVP* next season; only a lead who was never converted gets quoted again. It forks now.

**The branches are drawn, not listed.** Two generations: every way out of here, and under
each of those, what *that* leads to — so a branch that fans into four looks different from
one that runs straight on, before anything is clicked. Two generations and no more is not
a style choice: the graph has real cycles and an unbounded draw never terminates. A
grandchild is a **label, not a button** — making it clickable would let somebody skip the
middle step and leave a trail claiming a route they did not take.

### "760 undeclared connections" was mostly a scanner that could not tell records apart

Addie picked five areas to work through — **quotes, warehouse, invoices, schedule,
customers-RSVP**. Measuring them before starting showed the headline number was badly
inflated, and saying so is the point: `status` alone reported **184**, and its list was
`ccRenderCardList`, `ccStatusColor`, `approveTimeOffRequest`, `renderExpensesList` — the
status of a **credit-card transaction**, a **time-off request**, an **expense**. Half a
dozen collections in this app have a field called `status`, and the matcher is
word-bounded but knows nothing about which record a field belongs to.

⚠ **Amber that carries known-false rows is amber nobody reads** — `engine.js` says so in
its own header, about a two-row collision. At 184 it stops being noise and becomes the
reason the column had never been worked through.

**`otherRecord()` drops a touch only when it can positively identify it as somebody
else's**: the function around it names other Firestore collections and never names this
field's own. `renderExpensesList` says `expenses` and never `quotes`, so its `status` is
not a quote's.

⚠ **"Cannot tell" always means keep** — a function naming no collection, one naming this
record too, a touch outside any named function, or a spine on a record the filter has
never heard of. A false drop makes a real connection invisible, which is the failure this
page exists to prevent; a false keep is one more amber row.

⚠ **The collection list is read out of the source, never written down.** A hard-coded list
goes stale the day somebody adds a collection — and stale in the *silent* direction: the
new collection stops counting as "another record", so its fields start appearing as false
amber on somebody else's spine.

**760 → 665**, and `status` **184 → 117**. What is left is largely real: `customerNumber`
still has 135, and those are genuinely the warehouse's — `cnBuildPrintTable`,
`cnBulkAnalyze`, `cnHighestAssigned`, the exports. That is the work Addie asked for, and
it is now readable enough to do.

⚠ **The hand-written `ignore` lists stay.** They name functions that genuinely touch the
right record for a reason that is not a connection, which no amount of collection-sniffing
can work out. This runs after them.

### Declaring the five areas Addie picked

Working order: **Schedule and Customers-RSVP first** — the two small enough to *finish*
rather than dent — then Warehouse, Quotes, Invoices.

| Area | Declared | Undeclared |
|---|---|---|
| **Schedule** | 32 | **2** (was 56) |
| **Customers-RSVP** | 36 | **4** (was 40) |
| **Warehouse** | 92 | **10** (was 170) |
| **Quotes** | 45 | **27** (was 159) |
| **Invoices** | 79 | **14** (was 215) |

**All five are done. 760 → 57 across the whole map.** What is left is almost entirely
anonymous handlers, which cannot be attributed to a named function and are the honest
floor of this technique.

**What declaring found.** `stops` went from 42 undeclared to **nought**, and the entries
are the ones that matter: the 15-minute route sweep rewrites the frozen list a crew is
handed, `resyncSavedRouteStops` pushes a corrected address onto a saved stop,
`removeCustomerFromUpcomingRoutes` exists **twice** (browser and server, because a customer
taking themselves out is not signed into the office), and `portalSave` can touch a stop
from the customer's own page. On `rsvpStatus`, the one worth reading twice is
**`seasonYesUpdates` in admin.html** — a second implementation of what a yes does, beside
the server's, which is the shape money-parity exists for.

**And two more matcher faults surfaced, both in the silent direction:**

- **A local declaration was counted as a write.** `const completed = !!d.completed` reads
  the field and names a local after it; `let deposit = 0` names one after a field it never
  touches. Both matched `= ` and were counted as *writers* — **45 across the map**, and
  the worst kind of amber, because they sit inside functions that genuinely do handle the
  right record, so no record filter can see them. **665 → 560.**
- **Destructuring is invisible.** `const {completed} = d` produces no hit at all — not a
  write, and not a read either, because `hits()` decides a read from the character before
  the name and `{` is not one of them. Found by writing a check that assumed the opposite.
  It happens **zero** times in the real files today, so building for it would be building
  for nothing — but the *assumption* is now gated: if somebody starts reading a watched
  field that way, it goes red and a person decides.

**Warehouse, and a third matcher fault.** `customerNumber` went 134 → 2 and the build
flags to nought. The writers are what matters — this is the number a bin gets labelled
with, and two houses wearing one label is the mistake the field exists to prevent. On
`needsLightBuild` the two the office cannot see happening are both the portal: a customer
changing their own colours queues their own rebuild, and a customer saying yes again after
a no puts the build back.

⚠ **A ternary's colon was read as an object key**, so `d.field ? 'a' : 'b'` counted as a
*write* — ten across the map, in the more misleading direction, because a phantom writer on
a money field is exactly what somebody would go and investigate. **And the obvious fix was
wrong**: deciding "property access ⇒ read" first broke twenty real declarations in one go,
because every `updates.field = value` in the app became a read. Assignment is tested first;
only then does a colon after a property mean a ternary. Both directions are gated, because
the ordering looks right either way round and is only correct one of them.

⚠ **Three families are excluded from `customerNumber` with reasons rather than declared
one by one**: a route stop carries a *copy* of the number (that is the `stops` spine's
business, declared there); dozens of `print*`/`render*` functions *show* it, and a screen
that shows a number is not a connection anybody needs to police, while one that *decides*
something with it is and those are declared; and a rank table named after fields
(`{street: 1, housePrice: 2, customerNumber: 4, …}`) reads as a write to any matcher.

**Quotes, and `status` is six fields wearing one name.** A QUOTE's status, an INVOICE's
(`computeInvoiceStatus` — its own field, and it still has no spine), a credit-card
transaction's, a time-off request's, an SMS delivery receipt's, and an HTTP response's
(`res.status` in the measure tool). The record filter catches the ones whose function names
another collection; a fetch and a Twilio call name none, so those stay hand-written. 98 → 23.

**Invoices — the money.** Every writer of `deposit` can lose a recorded payment, which is
the one mistake here with no cheap undo. The rules are recorded beside each: Invoice Bulk
Update preserves an existing payment rather than zeroing it; the Edit Customer save writes
the change fee LAST, after `syncPayerInvoice`, because that rebuild would overwrite one
written before it; Start New Season clearing `chargeNewMemberFee` is what stopped the join
fee being charged every season. 215 → 14.

⚠ **A duplicate key in a spine silently discards the earlier one**, and I introduced one:
a second `ignore:` on `deposit`, where the later key wins in a JavaScript object literal —
an exclusion list that reads as active and does nothing, which is this page's own fault
shape occurring in its own data. Nothing would have said so; every other check passed and
the counts moved as expected. Now gated for every spine key.

⚠ **And a two-part script half-applied again.** The invoice READER declarations were in a
script that aborted on an assertion before writing, so the `ignore` fix landed and the
declarations did not. Caught by the red-check reporting three MISSes — the sabotage could
not break a declaration that was never there.

⚠ **A label map is not a write either.** `renderAllCustomersTable` holds
`{completed:'Install Complete'}` so a filter can be shown in words. That one cannot be
worked out mechanically and is a hand-written `ignore`, like the test-record builders.

### What runs without anybody pressing anything

Addie, 2026-08-30: *"where things go does not have a complete representation of the
automation. There is still things missing there."* She was right, and the grid could not
have shown it — that grid is field × **screen**, and automation is not a screen. The only
automatic run with a column was the 7pm billing; **Automation Emails was folded into the
Portal column**, which is simply wrong (an automation email lands in a customer's inbox).

`connections/automation.js` lists all seven with cadence, what each writes, and — the row
that earns the list — **what it would cost if it stopped**. Five of the seven are *not*
watched by the grid, and the page says so rather than implying coverage it does not have.

⚠ **The list is gated from the code back to the list.** `connections.test.js` sweeps every
`onSchedule` and every named `setInterval` out of the four source files and fails if one is
not on it — the same direction as the portal whitelist and the collections table, and for
the same reason: every check that existed asked *"is the declared thing still connected"*,
so a run nobody declared was absent from the question.

⚠ **And an anonymous long-lived timer is now refused outright.** The sweep finds a timer by
the variable it is assigned to, so `setInterval(function(){…}, 600000)` with no name is
invisible to it — which is exactly what the ten-minute re-read of the nightly billing log
was: *the one alarm on the most expensive automatic run in the app*, unfindable by the list
that exists to say what runs by itself. It is `nightlyHealthTimer` now.

### What the customer's own page can actually see

The member portal never touches Firestore. Everything it knows comes back through
`portalLookup` / `portalSave`, both of which return `sanitizeRecord(data)` — a copy
containing **only** the names in `PORTAL_READ_FIELDS`. A field that is not on that list
arrives as `undefined`. **Nothing throws**; `|| ''`, `|| 0` and `|| []` turn it into a
plausible empty and the page renders as though the record held nothing.

**Found 2026-08-30: the member portal's sides-changed re-quote was sending five blanks.**
A customer changes which sides of their house are lit; the portal raises a quote and — per
Addie, 2026-08-18, *"we should be able to find what their old # was no matter what"* —
carries everything the old record knew. It reads five of those values off
`currentJobAddressData`, and `customerNumber`, `measuredFeet`, `numberOfBins`,
`lightColors` and `housePrice` are **not** whitelisted. Measured by running the real
`sanitizeRecord` over a real record: only `lightsDescription` survived. So the office's
*"On file"* strip read **"On file: no number"** above an instruction reading *"same
number, same bin, same lights"* — and finding the number meant opening All Customers,
which is the one lookup that strip exists to save.

⚠ **The exclusion is right and was not reversed.** That list's own comment names
*"pricing, customer number, bin assignments"* as things that never leave the server, and a
value handed to the browser only to be echoed back proves nothing anyway.

⭐ **`requoteOnFile` derives them at render time** from the live customer (`custById`, via
the quote's `existingCustomerId`), falling back to the stored `existing*` snapshot for a
quote whose customer has since gone. Same answer `invoiceDisplayName` gives to the same
shape of problem — and it fixes the **staleness** a snapshot always had, where a footage
corrected after the re-quote was raised left the strip quoting the old figure for ever.

⚠ **And when it genuinely knows nothing it says so**, naming All Customers. "On file: no
number" under "same number, same bin" is unusable silently.

**Two office-side writers fill different halves of the snapshot**, which is worth knowing:
Edit Customer's re-quote writes `existingCustomerNumber` and nothing else; the portal's
writes the other four (as blanks). Neither ever filled all five. Deriving live makes that
moot.

**The other direction — whitelisted and never read.** Six fields are sent to the browser
and never looked at, each declared with what is and is not true of it. **Two of them were
protections that had been asserted and never built**, and are now real (Q-028; Addie:
*"Okay make a protection"*):

- `cannotBillNoEmail` → **`renderNoEmailNotice`**, a notice at the top of the invoice card.
  It *asks for the address* rather than announcing a problem — "we cannot bill you" is
  alarming to somebody who has done nothing wrong and gives them nothing to act on — and
  says in as many words that nothing is wrong with their account. It is **derived, not
  just stored**: the flag is only cleared by the next nightly pass, so an email typed at
  nine in the morning would otherwise be nagged about until seven at night. The nightly
  run only ever sets it on the **payer**, so this can never tell a tenant to go and fix
  their landlord's record.
- `askSameAsLastYear` → a branch in **`renderScheduleStrip`**. It replaces *"You're on the
  list for this season. We'll be in touch with your install date"* — an install date, for
  a season they are not booked for — with a line saying we are working out whether last
  year's setup will do, and that nothing is needed from them. It sits **below** the
  scheduled-date branch: a house with a date was decided in practice, and saying otherwise
  is the same contradiction pointing the other way.

Both are **run against jsdom**, not matched in the source: every claim about them is about
a line on a page, and a regex over the file is a different and weaker claim.

*Gated by* `portal-fields.test.js` (`npm run test:portal-fields`), which sweeps from the
**code back to the list** — every property `index.html` reads off a sanitised record must
be whitelisted or declared, and every whitelisted field must be read or declared. That
direction is the point: every check that existed asked *"is this listed field correct?"*,
so a field never put on the list satisfied all of them by being absent from the question.

### Asking to cancel is dated, and on the path

`seasonStatus` carries four answers — a cancellation asked for, an address changed, changes
needed, changes settled — and until 2026-08-29 **not one of them was dated**. A search for a
date on it across every source returned nothing at all.

⚠ **The cancellation is the one that costs.** A customer asks through the Cancel tab of their
own portal; their old set is queued to come back and they come off every upcoming route
immediately, but they stay a customer until somebody in the office acts. With no date the
queue could not be sorted by how long anybody had waited — a request made in October read
exactly like one made this morning, with a crew still notionally coming either way.

⚠ **The previous value travels with the date.** "Changed on the 4th" cannot say whether they
were cancelling or correcting an address, and those need opposite actions, so
`seasonStatusWas` rides alongside `seasonStatusAt` and the history line says which it was.

⚠ **On the transition only**, like every other stamp: `portalSave` writes the status on saves
that did not change it, so re-stamping would reset the clock every time a customer opened
their portal and pressed save.

⚠ **Three writers, and the third was missed until a census went looking** — `declineAsksAboutLastYear`
settles a customer's changes, which is as much a status change as asking for them.

⚠ **And it was the biggest hole in the path.** Asking to cancel is a door out of the season
distinct from declining a quote and from answering the RSVP no, and the graph had no step for
it at all.

### Every door to a fix carries a date

There are four ways to raise or clear a fault, and until 2026-08-29 **two of them wrote the
flag bare**. The customer-row dropdown did it five lines under a comment stating that all
three of its fields come from the shared rule — `completed` and `removalDone` did, `needsFix`
did not — and the Routes tab toggle did the same. So a fault raised from either recorded no
`fixRaisedAt`, and mending one recorded no `fixDoneAt`.

⚠ **It is money, not tidiness.** A fault on a completed house stops that payer's **whole
group** being invoiced (`skippedNeedsFix` in the nightly run), and the hold is recomputed from
the flag every night. Undated, a bill held six weeks looked exactly like one held since this
morning, and nothing anywhere could sort the queue by how long.

⚠ **The existing check could not see it.** It asserted the shared rule is *called* somewhere —
true, while two of the four callers went round it. Presence is not coverage. `queue-date.test.js`
now censuses every place that writes the flag: each is either a door that must go through
`HLX_DONE_KINDS.fix`, or is named with the reason it is not one. Two are deliberately not doors
— `buildAddressRowHtml` reads the flag into markup, and `planTickCustomer` mirrors it into the
local cache before the write is awaited so the derived tick does not spring back.

### A new fault tells the office, and the notice goes away when it is mended

Added 2026-09-11 ([[FIX-02]]). Until then **raising a fix was completely silent.** All four
doors did was tick `needsFix`. The house then appeared on the fix list and on a Fixer Route
sheet — both of which somebody has to go and *look* at — so a fault reported on the phone on
a Tuesday sat unseen until whoever raised it happened to open the right tab. Given the point
above, that is a bill held open with nobody told.

Marking Needs Fix now writes a **System notice** — filed under *Schedule & Routes*, tagged
*Repair / Issue*, carrying an **Open their card** button that opens Edit Customer straight
from the Inbox. Marking the fix done **deletes that notice**, which is Addie's own wording
("the note disappears when it's done"). Nothing is lost by the deletion: `fixRaisedAt` and
`fixDoneAt` stay on the customer record and are the permanent trace of how long the customer
waited.

⚠ **Raised in the one door, not at the four callers.** That is the lesson of the section
above stated forwards: anything bolted onto a caller reaches some of them and reads as
working. Both halves sit in `hlxMarkJobDone`, so a fifth door added later announces itself
without anybody remembering to wire it. ⭐ **And a sixth door arrived that way on 2026-10-26
([[SCH-147]])**: Edit Customer has a **Jobs** line (install, takedown, fix, and *Invoice already
sent* when it is) with one button, *Mark install not complete* / *Mark install complete*. It
writes at once through `hlxMarkJobDone`, carries the Schedule's own warning when undoing a billed
install (the invoice cannot be un-sent, and no second one follows), and touches the install only.
The All Customers row always had this under Show Details → Status ▾, in a box that said only
"Done"; that box reads **Install Complete** now.

⚠ **The notice's document id is derived from the customer** (`fix-<id>`) rather than
auto-generated. That buys both halves of the ruling at once: raising twice writes the same
document, so toggling the box off and on cannot stack four notices about one house; and the
clear is a plain delete needing neither the messages cache nor a composite index. Finding it
by topic-plus-customer would need a composite index, and `firestore.indexes.json` is **not**
deployed by CI — so that query would fail silently in production while passing every check.

⚠ **It never re-marks a notice she has already read.** A bare write would reset `read` on
every toggle, which is the cries-wolf failure this repo names in four other places.

⚠ **The fix photo is destroyed on the spot, not parked** ([[FIX-06]]). FIX-02 originally
asked for park-then-destroy with an undo; Addie reversed it on 2026-08-21 — "we want the
picture destroyed on the spot" — and R-024 applies. What makes a no-undo destroy safe is the
order and the condition: the record is written first, only `done === true` destroys anything,
the field is cleared only if the picture really went, and a failed destroy keeps the URL so
the next Mark Done retries rather than orphaning a public Cloudinary asset. The house photo,
which prints on the new-hang crew sheets, is never touched.

⚠ **A comment in `admin.html` claimed this was unbuilt for three weeks** — it said the fix
kind "does not retire the fix photo yet" while the call sat twenty lines below it. Corrected
in the same change.

### Raising a fix opens notes, a photo and a day to put it on — [[FIX-07]], 2026-10-06

Addie asked for an Add Fix action in Customers that "will be added to fixes in schedule for
every Saturday or whenever I choose to schedule it for," then, mid-build: "everywere I can
put Needs fix it needs to automatically have a spot to put pictures and notes."

**The gap.** Both places that could turn `needsFix` on — the customer-row status dropdown
and the Routes-tab stop card's Mark Needs Fix button — wrote the bare flag with nowhere to
say what was wrong. The note and photo lived in a separate Edit Note panel nobody was sent
to, or, on the stop card, nowhere at all; `printFixReason`'s own comment already named the
cost, a fix with no note prints "?" and no photo.

**The fix.** `showAddFixPopup(id, opts)` is one popup — a note, a photo upload and a date
field, "Schedule this fix for," defaulting to the next Saturday — called from both doors the
moment `needsFix` is turned ON. Save Fix still goes through `hlxMarkJobDone` (the one dated
door from the section above) before writing `fixNote`/`fixPhotoUrl`/`fixScheduleDate`, so
raising a fix this way carries exactly the same date stamp and Inbox notice as before.
Cancelling the popup unticks the box it came from rather than leaving it checked over
nothing written.

⚠ **The date is hers, never guessed at.** `fixScheduleDate` is read by a new Schedule-module
function, `placeFixesFromCustomers`, hooked into the same three triggers as
`syncHousesFromCustomers` — a customer change, opening the Schedule tab, and the 5-minute
timer. It builds a fixer-route house through `houseFromCustomer` (the same builder a new
install uses) and pins it to that date, or to the next Saturday if none was ever saved;
two fixes asked for the same date land on one fixer-route day together.

⭐ **A fix takes several photos and can be edited after it is saved** ([[FIX-08]], 2026-10-09). The popup takes several files at once and shows each photo with a × to take it off; the list is `fixPhotoUrls`, with the first copied into `fixPhotoUrl` so the older readers still find one (`fixPhotosOf` reads both). **Edit fix** opens the same popup from the Routes stop card, the Schedule fix list and the Schedule day view; the Customers Edit Note panel no longer has its own fix box and opens the popup too, because a second editor would write one photo over a list. The Schedule fix list reads the note and photos off the customer as they are now (it used to show only the note copied when the fix was placed, and no photo at all). The crew sheet prints every photo, numbered "2 of 3". Mark Done destroys every photo; any that cannot be destroyed stay on the record for the next try.

⛔ **It did not work from 2026-10-06 to 2026-10-09.** Every fix whose date had no fixer
route yet threw "Fix placement failed: Cannot read properties of undefined (reading
'getDay')": the new day was labelled before `computeDates` had given it a date. The live
plan was checked afterwards and held `fixRouteSeq: 0`, so no fix raised in those three days
reached the schedule, and none left a broken day behind either. Fixed by giving the new day
its pin as its date when it is made; run-all.js Suite 374 runs it. Any fix raised in those
days is placed on the first sync after the fix ships, because the sweep looks for flagged
customers with no fixer-route house, not for new flags.

⚠ **This is additive, not the Job 4 migration.** `derivedDoneFor`'s own comment has said
since Job 3 that "today a fix reaches the plan through FIXLIST, which is plan-only; nothing
in the Schedule module writes `needsFix` to a customer at all" — true until this change.
`placeFixesFromCustomers` only *adds* a fixer-route house for a flagged customer nothing
already represents; it never removes, reorders or re-derives one, so a mended fix still
reads as done through `derivedDoneFor` exactly as before, and the old manual FIXLIST /
`buildFixRoutes` zip-clustering flow is untouched for anybody who still drags a house onto
it by hand. It also never touches `seasonCustomerIds`, which already excludes `h.isFix`
from "already on the plan" — the headline rule's own guard — so a customer who also needs a
fix is still placed on an install day by `customersMissingFromSeason` exactly as if this
function did not exist.

**And printing gained a column.** Addie, on what should print for a fix: "Picture and notes
need to print out along with persons name and address. Along with light colors they have."
Name, address, the note and the photo already printed (the sections above); light colour
never had, because `lightsDescription`'s registry entry stopped at the quote, the
confirmation, the customer record and the two warehouse build sheets — the ordinary crew
sheet was never a declared destination for it. `js/options.js` now adds `crewSheet` to its
`consumers`, and `printCrewColumns` raises a `Light color` column on the SAME gate the
`What's wrong` column already uses — only when a fix is actually on the sheet, never on the
~950 ordinary install rows a season holds.

Moved 2026-09-11. Addie: "at the top we got a lot going on. We can probably move emails that
didn't get sent out over to RSVP in it's own sub tab. And Text the RSVP can go in it's own
sub tab as well in RSVP."

Two cards used to sit on **Templates**, above the templates themselves — a tab somebody
opens to *edit an email*, carrying two cards about the state of a send. The RSVP tab now has
three sub-tabs: **Daily send** (the paced 200-a-morning plan), **Did not send** (the people a
send lost), and **Text the RSVP** (the people with no email on file). `Send the whole RSVP`
deliberately stays on Templates — it is one press beside the templates it sends, and moving
it would break the one route the office already knows.

⚠ **The sub-tabs do not use `route-tab-btn` / `route-tab-panel`, and that is load-bearing.**
The Automation tab handler clears `active` from *every* element with those classes under
`#panel-automation` — a panel-wide sweep. Reusing the names would leave the RSVP tab opening
with no sub-panel active at all: a blank tab, which reads as the feature being broken rather
than as a naming collision. The obvious future tidy-up is to rename them to match, so
`rsvp-subtabs.test.js` fails if anybody does. `rsvpSubtabShow` is the one place the state is
set, called both by the sub-tab clicks and by the Automation handler when the tab opens.

⚠ **The failure count moved onto the tab.** That card used to hide itself until a send lost
somebody, and its own note says why: it has to be *noticed on the day it appears*, because
until those people are emailed they cannot RSVP and an unanswered customer is out of the
season. Behind a sub-tab, hiding it would be worse than before — it would be behind a tab
nobody had a reason to open. The tab wears the number instead, and the empty sub-tab says
plainly that nothing has failed.

### Are the rules still accurate?

Every ruling in the questions map names the code that proves it, and until 2026-08-29
**nothing had ever checked those names were real**. `questions-map.test.js` now does, and it
found two on its first run: **MR-20** pointed at `RM_LOOK_SENSITIVITY`, a constant that has
never existed in this repo; **QT-13** still read *Standing* while naming a Firestore document
removed on 2026-08-27 along with the whole feature it belonged to.

⚠ **A rename is the common case and it is silent.** Functions are renamed constantly, the map
is prose and never moves with them, so it drifts one rename at a time — and the day somebody
needs a ruling is the day they discover its pointer leads nowhere.

⚠ **Standing rows fail; superseded and closed rows only note.** Naming code that has since
gone is what *superseded* means. A standing ruling claims to describe how the app works today,
so its own pointer has to lead somewhere.

⚠ **Backticks mean "look here".** A dead name being *quoted* rather than pointed at must not
wear them — caught within a minute, because the fix to MR-20 named the dead constant in
backticks while explaining that it was dead, and the check flagged its own correction.

⚠ **It reads source, not tests.** Red-checking removed a function from `admin.html` entirely
and the gate stayed green, because the suite that lifts that function still named it — the
anchor "existed" in a file whose only job is to talk about the code.

⚠ **And the first version cried wolf on all three of its findings** — an element id
(`#rmDifficulty`), a Firestore path (settings/measureAlign) and a value on a record
(`kind:'carried'`), each of which led exactly where it said *at the time*. On a gate whose whole
job is to be believed, three false alarms out of three is worse than finding nothing, so an
anchor is broken into the names inside it and every one must exist. ⚠ **The middle example has
since stopped being a false alarm, which is why it now wears no backticks:** the whole
picture-alignment feature went on 2026-08-27, that document exists nowhere, and the gate
correctly caught QT-13 still naming it — see that row, marked `Superseded → MR-06`. Kept as
written because the *argument* is about the first version's behaviour, not about that path. ⚠ **Its own limit, stated rather than
overclaimed:** it proves a name appears *somewhere in source*, so a definition renamed while
its callers still use the old name reads as present. The suites that *lift* those functions
are what catch that.

### The change log

Saving Edit Customer diffs what it is about to write against what the record held and
writes ONE activity entry naming every field that moved — *"Edited Ashley Wray — Timer:
off → on; House price: $400.00 → $450.00"*. One entry per save, because a save is one
event; a row per field turns an afternoon of tidying into a wall nobody scrolls. Past
twelve fields it says how many are not shown rather than quietly ending.

⚠ **Every editable field is either labelled or deliberately quiet, and
`change-log.test.js` holds the census.** A field with no label does not throw and does not
warn — it simply never appears in anybody's history, which reads exactly like the field
never being edited. So a new field that is neither fails the build, and a quiet one must
carry the reason it is quiet: *quiet* and *forgotten* look identical in a list of names,
and the census cannot tell them apart either. Quiet covers the stamps (the build line is
the event; `lightsQueuedAt` is its date) and `lat`/`lng`, which move only because the
address did.

⚠ **The vague entry that used to sit there is gone, not left beside the new one.** It read
"Edited customer Ashley Wray" and nothing else, on every save including ones that changed
nothing — filling the log with rows that could not answer the only question anybody asks
it.

⚠ **Two faults in it were found by RUNNING the diff, not reading it**, and both would have
made the log unreadable rather than wrong. An unticked box reaches the save as `''` while
the record stores `false` — the same answer spelt two ways — so every save of every
customer reported a row of tick boxes changing. And a record predating a field does not
carry it, so the first save after one was added reported the form's own defaults
(*"Referrals: (blank) → 0"*) as though somebody had typed them: six such lines out of nine
on a save that changed one thing. A field the record never held, arriving empty, is not an
edit; a stored value being cleared still is.

`lightsQueuedAt` was added 2026-08-28, after Addie asked "what about when bundle got sent
to warehouse". Until then the record knew when a bundle was MADE and not when it was ASKED
FOR — so "built on 14 Oct" could not tell you whether it waited two days or five weeks, and
a house queued and forgotten looked exactly like one queued that morning.

⚠ **It is stamped on the transition, never on every write.** Two places write the build
flag on EVERY save, keeping whatever it already held — the house-details panel and the Edit
Customer save. Stamping there each time would reset the clock whenever anybody opened a
record to fix a phone number, which destroys the only thing the date is for. ⚠ **A
re-queue is deliberately a new date**: the warehouse is waiting on the newest request. ⚠ And
it is **not cleared when the build is marked done** — "queued on the 2nd, built on the 9th"
is the point.

⚠ **In the Edit Customer save the stamp goes LAST, after every branch that can move the
flag.** Five of them do: the colours ternary, a changed wire or timer, a rejoin after a
recycle, the re-quote answer, and the Maybe Next Year block, which CLEARS the build. The
first version sat inside the re-quote branch, so a save that queued a build any other way
— a changed wire most of all — recorded no date at all. Nothing in the census saw it: a
census asks whether the function CONTAINS a stamp, never whether every path reaches one.
It surfaced only because a test sandbox lifts that branch and died on a name it had never
been given.

⚠ **Fifteen places queue a build**, across the office and the portal, and
`queue-date.test.js` keeps a census of all of them: a new one that does not stamp fails the
build. `stampBuildQueued` in admin.html and `stampBuildQueuedServer` in functions/index.js
are the two copies of the rule — change one, change the other, in the same push.

---

## 11. If X isn't working, check Y

- **The Dashboard says people are waiting, but there is nothing to press** → that is correct, and it is not a missing button. `SEASON_ELIGIBILITY` is a **constant** — the rule that only people who answered Yes are scheduled is always on, nothing in the app can turn it off, and the row beginning *Who the crews are sent to:* is read-only and says so. The work is **Schedule › Waiting on RSVP**: everybody who has not answered, by town, with a phone number. Marking an answer on their record moves them off that list and onto the routes by itself. ⚠ **If a button ever DOES appear on that row, treat it as a fault** — something has re-added a lever Addie removed on 2026-08-27 ([[RS-22]]), and it can empty a season in one click. ⛔ **Checklist row 215 told her to press three such buttons for three weeks**, and a same-day "fix" corrected only one of the ten steps; the labels are in `RETIRED_CHECKLIST_TERMS` now so no future row can name them, and the row is v3.

- **The admin page keeps going unresponsive, and a refresh does not come back** → look for a listener that DRAWS on every snapshot. Fixed 2026-09-18 (Dax: *"the page keeps becoming unresponsive"*, *"when i refresh it never refreshed"*). The invoices listener redrew the invoice list, All Customers, the route list, takedowns, the Dashboard and Expenses, and ran two payment sweeps, on EVERY invoice write, with no batching. A burst of a few hundred writes (the sync at load makes one) queued a few hundred full redraws. And each redraw of the invoice list re-grouped all ~957 customers once PER ROW (`billingGroupsByPayer`, through `invoiceDisplayName`), about a million steps per draw. Measured on a full-size fake book, the load froze the page for **271 seconds** before the fix and about **8 seconds** after, with no single block over half a second. What changed:
  - ⭐ **The data is updated on every snapshot and the screens draw once per burst.** `loadInvoices` rebuilds `allInvoicesCache` and `invoiceById` straight away, then `scheduleInvoiceDraw` waits for 250 ms of quiet, or at most 2.5 s. These are the same numbers `scheduleJobAddressRender` has always used for customers. The Inbox (`loadMessages`) got the same treatment. `flushAdminErrors` still runs on every messages snapshot, because the error reporter must see each one. ⚠ The last write always draws. Nothing is left stale.
  - ⭐ **All Customers, the route list and takedowns go through `safeRender` now**, so a panel that is not open is drawn when it is opened instead of on every payment.
  - ⭐ **`billingGroupsByPayer` is built once per draw of the invoice list, not once per row.** `billingGroupsMemo` only exists while `renderInvoicesList` is running (its `depth++ … finally depth--`) and is dropped the moment the draw ends. ⚠ Everywhere else, including every save path and every test sandbox, the grouping is computed fresh exactly as before, so a record changed in place is never read stale.
  - Suite 343 in run-all.js RUNS both listeners against a fake snapshot source and counts draws. Three sabotages were red-checked and all three were caught.
  - ⚠ **If it comes back**, the next suspect is another listener that draws on every snapshot. Any listener that writes a screen should coalesce like these do.
  - ⭐ **AND IT DID COME BACK, FROM A DIFFERENT PLACE (2026-09-19).** Dax: *"switch to customers then all customers ... and then refresh"*. The page stopped answering, and the customer count read **0** while all 957 customers were safe in the database (counted directly). The count was 0 only because the page froze before drawing it. **All Customers asked `planHangDateFor` once or twice per row** (the Route status column and the next-visit chip). Every call walked the whole season plan through `schedulePlanBookings`, working out each day's crew towns again with `dayCrewTowns` / `bestCrewTowns`. Measured on the real book, the click was still blocked after **90 seconds**; after the fix it answers in about **0.25 s**. A refresh never helped because the page reopened on the same tab. The listener fix above could not reach this: it was one synchronous draw, not a burst of writes.
    - ⭐ `planHangDateFor` keeps the plan's answer until the current synchronous task ends (cleared on the next microtask). The table, its filter and the Member Export each read the plan once per pass, and the next draw reads it fresh. It also remembers which `schedulePlanBookings` answered, so a swapped publisher is never handed the old answer.
    - ⚠ **Display only.** Nothing that writes reads `planHangDateFor`, which is what makes a task-long memo safe. Do not route a write path through it.
    - ⚠ **This was found only by running the page against a read-only copy of the REAL data and clicking the sub-tab.** The earlier harness opened the Customers tab but never clicked All Customers. On a fake book, the season plan has no days worth walking.
    - ⭐ **The Inbox had a smaller version of the same shape, seen in a profile of the live page.** The sidebar counts every tab by running every message through `msgFacets`, and `msgCategories` runs about a dozen text patterns over the message body. With 314 real messages that was ~2 s of frozen screen per sidebar draw. `msgFacets` now remembers its answer against the message object, keyed on EVERY field it reads (topic, folder, archived, status, responded, read, priority, important, severity, tags, message), so a message marked read in place is seen at once. Measured on the real messages: 2.4 s blocked → 0.6 s across the same six Inbox clicks. ⚠ If a facet function starts reading a new field, add it to that key. Suite 345; three sabotages red-checked, all caught.
    - Suite 344 RUNS the function against a counting publisher: 957 rows ask the plan once, the next draw asks again, "cannot say" still reads null, and a swapped publisher is asked afresh. Three sabotages were red-checked, all caught.

- **The whole admin page is dead, and the console names an error nowhere near anything you changed** → read the FIRST error, not the loudest one, and look at the line it names. On 2026-09-09 the log read `ReferenceError: Can't find variable: async  at admin.html:20204`, then twice `Cannot access uninitialized variable.  at admin.html:42670`. One cause: a stray `async` left alone on line 20204 by an edit that removed the function it belonged to. On its own that word is just a name JavaScript cannot find, so the script stops there — and the two errors twenty thousand lines lower are simply the things it never got as far as creating. A whole script dying part-way always looks like several unrelated faults at once; the one to fix is the first. `npm run verify` now refuses this before it can be pushed.
- **Re-quote emails are not going out, while ordinary quotes are** → the template is looked up by **exact name**. `getEmailTemplateByName` is a plain `name === name` match, and it is asked for whatever **Quote email settings → Re-quote template** holds — which ships as the literal string **"ReQuotes"**. A template called *Requotes*, *Re-Quotes* or anything else is not found. Until 2026-09-17 a re-quote raised off an **existing customer** then refused outright, while a first quote with no template fell back to a built-in body and went out — which is exactly why it read as *re-quotes being broken* rather than a setting being wrong. ⚠ **The send no longer stops.** It uses the built-in re-quote wording (`DEFAULT_REQUOTE_BODY`, which had been in the file all along and was read only by the seed-the-templates button) and **says so** on the card, naming the template it could not find. So if a customer reports wording that is not hers, read that line — it is telling you to pick a template. The **Check my setup** button in Quote email settings lists which of the three names it can actually find, and is the fastest way to see this. [[QT-42]]
- **A quote email shows "(quote token not found)" where the Approve / Maybe / Decline buttons should be** → the quote those buttons belong to has no `quoteToken`, so there is no link to put behind them. A token is normally minted in the customer's own browser when the public quote form is submitted, and until 2026-09-11 the PORTAL's re-quote — raised when a member changes how many sides of their house are lit — never minted one at all. Miko Johnson's is the one that reached the office that way. Two halves are fixed: the portal create writes a token like every other quote, and the email renderer mints one on demand, which is what rescues every quote already sitting in the book without one. ⚠ **AND IT WAS PICKING THE WRONG QUOTE AS WELL.** The renderer took the FIRST quote sharing the customer's phone number, in cache order — Addie's own number carries five quotes and every one is CLOSED — so a live email could carry the token of a quote answered weeks ago, inviting the customer to re-answer history while the quote actually in front of them stayed untouched. `quoteForButtons` now skips closed and archived quotes and takes the newest of what is left, and returns nothing at all when there is no open quote, because buttons pointing at an answered quote are worse than no buttons.

  ⛔ **AND IT CAME BACK ON 2026-09-17, FOR A THIRD REASON: THE RENDERER WAS NEVER TOLD
  WHICH QUOTE.** Reported on a priced email the office was looking at — $384, the
  customer's own house in it, and "(quote token not found)" three times where the
  buttons belong. `quoteForButtons` searches by PHONE NUMBER; the office presses Send
  on ONE quote card. Those stopped being the same thing when the public form took one
  contact box that is a phone **or** an email ([[QT-40]], 2026-09-12): an email-only
  lead has no number, the lookup returns `null` the instant the number is empty, and
  the developer text goes out. A quote typed up by hand from a phone call before the
  number is filled in does the same. And the shared-number half of it was still live
  in the other direction — seventeen numbers in the book are shared and fourteen are a
  parent and a child, so the newest open quote on a number can be the OTHER
  household's, and the email would ask a parent to approve their child's price.

  ⛔ **AND THE "Send me a test" BUTTON PRINTED THE SAME WORDS, FOR A DIFFERENT REASON
  ([[QT-44]], 2026-09-17).** It is sample data with no quote behind it, so it handed the
  renderer nothing and all three buttons came out as the developer text — on the one
  email whose whole job is to say whether the buttons arrive as BUTTONS (that is the
  EmailJS triple-brace setting, and its own success line tells the office to judge
  exactly that). It was answering its own question wrongly.

  ⚠ **THREE TOKENS, NOT ONE.** It also passed no `setupFeeLine`, so a template using that
  token mailed the raw `{{setup_fee_line}}`, and it bolted a photo onto the end instead of
  running `applyQuotePhotoBlock`, so `{{photo}}` survived as text. A test that does not
  build what the real send builds cannot answer the question it is asked.

  ⭐ **IT IS A SAMPLE QUOTE AND THE EMAIL SAYS SO** — real buttons on a quote that does not
  exist lead to "quote not found", which reads as a broken website rather than sample data.
  ⛔ **The sample token is unspellable by `newQuoteToken`** (`QUOTE_TOKEN_ALPHABET` holds no
  hyphen), which is the check that matters most: these links carry `action=approve`, so a
  collision would let a test email answer a real customer's quote. ⛔ **And a sample is
  never written to the book** — the on-demand mint writes by `quote.id`, so without the
  `sample` guard a test send would create a `quotes/__sample_quote__` nobody cleans up.

  ⭐ **THE FIX IS THAT THE SEND HANDS ITS OWN QUOTE IN.** `resolveLinkTokens` takes
  `opts.quote`, and `buildQuoteEmailHtml` (both callers: the one-press send and the
  preview) and the bulk nudge pass the cache item they are already holding.
  ⚠ **The phone lookup stays as the fallback** and must: the RSVP and Automation
  Emails paths genuinely have only a number to go on. ⚠ **And a handed-in quote with
  no token is still minted one, onto itself** — `addOnEmailBlock` already carried this
  warning about the same function, and this is the other half of it. Covered by S311,
  including a check that the phone lookup alone still fails on the same fixture, so
  the suite cannot pass on a renderer that quietly went back to guessing.
- **A route/customer list is empty with no error** → check `firestore.rules` first for that collection. A collection missing a rules entry is denied by default and fails *silently* in a listener (no console error a non-coder would notice).
- **A field the portal should show is blank or stuck at 0** → check whether that field is in the relevant Cloud Function's *read whitelist* (`PORTAL_READ_FIELDS`, `INVOICE_READ_FIELDS`, `QUOTE_READ_FIELDS` in `functions/index.js`). The portal only ever sees a function's sanitized output, never the raw document — a field can be correctly written and still invisible to the customer if it's not on that list.
- **You cannot tell why somebody is not going out** → the Route column on All Customers now carries a line under the status saying so — *"Not scheduled — owes $400.00 from last season"*, *"— no RSVP yet"*, *"— they said no"* — and Edit Customer shows the same sentence with what clears it. It is `seasonHold`, gated on `isOutForSeason`, so it can never disagree with whether a crew is actually being sent, and only the money reason is drawn in the warning colour because the RSVP pill above already states the others (RS-26).
- **A customer who answered yes is on no route, and Waiting on RSVP does not list them** → check **Schedule → Owes from last year**. Owing from last season holds them out of the season on its own, and it is deliberately outside the RSVP rule, so they do not appear on the waiting list. The amount and what clears it are on that pane.
- **Somebody is held who you know has paid** → the payment is not on the invoice. There is no override by design (RS-25): record the payment, or credit the amount off, and they rejoin the season on the next draw.
- **An invoice's balance/status looks wrong** → check whether `changeFees` is actually being included in that particular screen's math. This was the P0 bug for this pass; the formula is documented in §3 so any *new* code touching balances can be checked against it.
- **A route change (address, gate code, name) isn't reaching the crew** → check whether the route is *upcoming* — both resync paths deliberately skip past/history routes. Also remember only `id, address, name, phone, difficulty, lat, lng, gateCode, specificOutlet, specificOutletNotes, customerNumber` are ever frozen into a stop; other fields are supposed to be looked up live, so if one of *those* isn't updating, the live-lookup code itself is the place to check, not the resync.
- **Firestore is throwing `failed-precondition`** → almost always a missing composite index. The index (or rules) file being correct in the repo means nothing until `firebase deploy --only firestore:indexes` (or `:rules`) actually runs — Netlify never touches Firebase, and a correct file sitting undeployed looks identical to a wrong one from the app's point of view.
- **A customer's bin/number logic looks off at exactly 200 or 260 ft** → the cutoff in code is **320 ft** since 2026-09-10, and was 260 before that (see §2). Check `cnBinsForFeet` / `CN_DOUBLE_BIN_FEET` in js/money.js (they moved out of admin.html) before assuming a bug.
- **A big house shows fewer bins than it needs** → check whether the code doing the deciding tests `numberOfBins === 2`. Bins go up in 320s, so a 900 ft house is 3 bins; `=== 2` reads that as "not a double" and hands it a regular customer number.
- **The same System notice arrives twice, word for word, minutes apart** → treat it as a sweep loop, not as noise. A sweep doing real work finds *less* to do next pass; a byte-for-byte identical notice (same counts, same names in every list) is the signature of one pass undoing another. Check that eviction and the cap/top-up are asking the same question about the same day — `routeDayTowns` is the single answer, and `stopProblem` and `evenOutDays`/`fillDays` must all read it (§5).
- **A button on a generated page does nothing at all, with no error** → look at what is being written into the button, not at the handler. On 2026-08-27 not one of the 181 blocks in the Rules view would open, because a rule name Addie wrote carries a double quote (`Is a pooled number somebody still holds "available"?`) and it was being pasted straight into the button's hidden label — the quote ends the label early, the button hands back a chopped-off name, the lookup finds nothing and the click quietly does nothing. Anything taken from `claude/questions-map.md`, from `connections/manifest.js`, or from a customer record is prose somebody typed, so it must be escaped at every point it is written into the page — and never at the source, because the real text is what every lookup is keyed on.
- **A crew-day appears for a town nobody recognises** → look at that customer's `city` field on the record, not at the scheduler. `extractCleanCity` only strips zips and `UT`/`Utah` and drops any part containing a digit, so a *street* typed into the town field (`S Summit Crest Ln`) survives cleaning and reads as a town. Since 2026-08-31 the builder **refuses to seed a crew-day from one** (`townIsPhantom`), so those houses are left unplaced and named in the "Routes Kept Up To Date" notice under *these houses have a street in the town box*, with the bad value quoted. That line **is** the fix: correct the town on the record, and the customer sync carries it across. Before this, the invented town got a crew-day of its own, borrowed real houses from a neighbour to fill it, and `stopProblem` evicted those borrowed houses again on the next pass — the eviction/replacement loop behind twenty identical System notices a day.
- **The console names a function that is not defined anywhere** (`renderFolderSidebar is not defined`) → a feature was removed and a CALLER was left behind. Search the file for the name: if it appears only at call sites and never as a declaration, that is the whole fault. Do not re-create the function — find what REPLACED it (the Communication Centre's `renderCommNav` replaced the folder sidebar on 2026-09-09) and point the callers there. ⚠ **And a `<name> is not defined` for an ORDINARY word like `item` is the opposite case** — a scope slip, not a deletion. That name is defined plenty of places, just not the one it is used in; look at the enclosing `forEach`/`map` and check its parameter is the name being read. Both shapes PARSE, so no gate here catches either.
- **Most of the admin page does not work, and the console says `X is not defined` followed by `Cannot access 'Y' before initialization`** → that is ONE fault, not two, and the first line names it. Something threw at the module's TOP LEVEL, so evaluation stopped there and everything declared below it never initialised — the second error is the wreckage. Read the line number in the FIRST error and look at that line. On 2026-09-09 it was `admin:20204`, a bare `async` left standing when a commit deleted `async function addMessageFolder(){` and cut the line in half. ⚠ **It PARSED**, so `npm run verify` was green and both required CI checks passed — a lone keyword is a legal identifier expression, and nothing in the suite evaluates admin.html's module top level. `silent-failures.test.js` now catches that shape (a modifier keyword alone on a line) and names the file and line. ⚠ **If the first error is something the gate does not cover**, the same reasoning still applies: find the top-level throw, not the TDZ complaint underneath it.
- **A house was re-measured but the route card, the crew sheet or the customer record still shows the old picture** → check WHEN it was measured. Until 2026-09-09 **Attach to Quote wrote the photograph to the quote and stopped there**. A quote's photographs live in `quotePhotos`; a customer's live in `housePhotos`, and the only thing that had ever carried one across was CONVERSION (`fillAddCustFromQuote`) — so on an already-converted customer, which is every re-measure, the picture never reached the record the crew reads. `rmPushPhotosToCustomer` now runs in the same press as the feet and the price ([[MR-40]], finishing [[MR-25]]). **It APPENDS**: a customer who already had a photograph keeps it as their main one and gains the measured picture beside it, so an old main photo staying put is correct, not a failure — the new one is on the record, further along the strip. Anything attached BEFORE that date is on the quote only and has to be added to the record by hand.
- **Attach to Quote thinks for a moment and then says nothing at all** → that is a THROW, not a refusal. Every deliberate way out of `rmAttachShots` prints a line; a rejected promise printed nothing, left the gold button disabled and looked exactly like a click that never registered. Since 2026-09-09 both buttons go through `rmAttachSafely`, which catches anything the attach throws, puts the error's own words on the line beside the button, re-enables it, and files the reason to **Inbox → Admin Errors**. ⚠ **So a silent Attach now means something else** — the page failed to load at all, or the click is not reaching the button. Check the red error badge first.
- **Measure Roof's Attach to Quote says "Nothing uploaded"** → read the rest of that line, and believe it over the button. Since 2026-09-09 the message carries the picture service's own words, because for one afternoon it said only *"Nothing uploaded — try again."* while Cloudinary was answering every request `401 cloud_name highlighting-utah is disabled` — the whole account switched off, so retrying could not work at any hour of any day and the office was sent to the one action guaranteed to fail. **A disabled account is a billing problem at Cloudinary, not a bug in Attach**, and it takes down every photograph already on a quote as well as new uploads (delivery from `res.cloudinary.com` 401s too), so the symptom to expect alongside it is blank pictures across the whole app. Check it in one line from any machine: `curl -s -D - -o /dev/null https://res.cloudinary.com/highlighting-utah/image/upload/sample.jpg` — the `X-Cld-Error` header names the fault. `uploadFailAdvice` is what turns the message into an instruction; it never replaces the service's words, only leads them.
- **A house photo saved from Measure Roof is squashed into a thin strip** → the pane was scrolled mostly off the screen when the picture was taken. Since 2026-08-30 the Street View and satellite captures are a PHOTOGRAPH OF THE TAB cropped to the pane, so the picture can only ever contain what was on the glass; with a centimetre of pane showing, that is a centimetre of photograph. Jeffrey Marz's came out **893 × 36** — a house at nearly 25:1. The guard that should have caught it was reading `rect.height`, the pane's LAYOUT height, which is full at any scroll position; the collapse happened afterwards, where the crop height is clamped to whatever screen is left below the pane's top. Fixed 2026-09-11: `rmPaneClipped` measures the VISIBLE part, a clipped pane is scrolled into view and measured again, and one that still will not fit hands back `null` so the caller fetches a fresh, correctly proportioned photograph from Google instead. ⚠ **That fallback loses the drawn-on dots**, which is the deliberate trade — the office can see dots are missing, and nobody notices an aspect ratio until the crew is at the kerb. To check a stored photo without opening it, read its dimensions: a house should be about 4:3, and anything past about 3:1 is this fault.
- **Firestore's "Fetch failed" / long-poll `Listen`/`channel` message in the console** → normal reconnection noise, not a bug.

---

## Being found in the first place

⭐ **Added 2026-09-12.** Three separate things get called "Google" and only one of them costs money. They are listed here because the confusion is the expensive part.

1. **The Google Business Profile** — `HighLighting Utah`, **verified**, a service-area business covering Lehi, Orem and 18 more. **4.9 stars from 198 reviews**, 383 profile views last month. This is what puts the company in the map results for *christmas light installation near me*, and it is by a distance the most valuable of the three. It is also free. ⚠ Its open gaps are all free to close: **not one review has ever been replied to**, and the last photo went up **442 days ago**.
2. **Google Ads** — account **288-126-7540**, "Brian Petersen - HighLighting Utah 10$ ADWX", under highlightingutah@gmail.com. It **exists and is CANCELED**: three campaigns, zero impressions, zero spend. ⛔ One of them, the Smart campaign, is preloaded at **$41.54/day — $1,262.82/month**. Anybody who reactivates that account to "see what happens" starts spending at that rate. Reactivating is a money decision and belongs to Addie, not to a session.
   ⭐ **2026-09-19: being made ready to run again, at a budget Dax will set.** The site side is `/js/tracking.js` (below). The account side — a website "Request quote" conversion action, one clean Search campaign built paused, the three old campaigns paused — needs a person's go-ahead in the account itself, and the IDs it produces go into `CONFIG.ads` / `CONFIG.labels` in that file. Until they are filled in, the Ads half of the tag is dormant and sends nothing. ⭐ **Filled in later the same day:** `AW-961456324`, label `EJXXCM638v0cEMTRusoD` = the "Website quote request" action (goal Request quotes, Primary, count One, 90-day window). Contact and call taps have no Ads action and stay Analytics-only. The campaign is "Christmas Lights - Search" (formerly Campaign #1): Search network only, Maximize clicks, $10/day, Utah County + the 11 served Salt Lake County towns. Dax set the budget and a Dec 2, 2026 end date.
3. **Google Analytics** — ⭐ **LIVE SINCE 2026-09-19** through `/js/tracking.js`, loaded in the head of index.html only. It counts page views, a saved quote (`generate_lead`, form=quote), a sent message (form=contact) and a tap on any `tel:` link (`click_to_call`); with the Ads IDs filled in the same three become Google Ads conversions, a quote de-duplicated on its own Firestore id. ⛔ **It is never started on a link that carries a customer's token** (/q/, /r/, /s/, ?ref=, ?p=, or token=/t=/p= in the hash) — the tag posts the page address to Google, and that address is somebody's key. It is also off everywhere but highlightingutah.com, so previews and test runs are not counted. An ad click's gclid/utm_* is remembered for 90 days and written on the quote as `adClick`, omitted when there is none. `ads-tracking.test.js` (`npm run test:ads`) runs the tag against each token link and fails if anything would be sent. The paragraph below is the history.
   *Before 2026-09-19:* `G-44SCT38S6E` sat in the Firebase config in index.html and **nothing ever initialised it**. There is no `getAnalytics`, no gtag.js, no tag manager, in any of the four HTML files. The property exists and has **never received a single hit**, so any question of the form "how many people visited" currently has no answer at all.

⭐ **highlightingutah.netlify.app sends everybody to highlightingutah.com** (added 2026-11-02, [[PROC-41]]). The real domain was down for most of that day and the office worked on the backup address. Both addresses are one Netlify project and one Firebase database, so nothing saved on the backup was ever separate. What a browser keeps per address (the sign-in, sidebar and layout choices) is not shared, and that is why the first rule in `_redirects` is a host-wide 301, path kept. Deploy previews are on their own host and are not redirected. ⚠ If the domain is ever down again and the backup is needed, that rule is the one line to take out.

⭐ **The site is SEVEN URLs now, not one** (changed 2026-09-12, later the same day). The line here used to read *"the site is one URL and every section is a hash route… that is the ceiling on organic search as the site is built, and lifting it means real routes, not more markup"* — and it was right, which is why it was acted on rather than left. `/how-it-works`, `/gallery`, `/reviews`, `/areas`, `/faq` and `/contact` are real addresses: Netlify rewrites each to index.html (`_redirects`), and the router reads the route from `location.pathname` when there is no hash. Each one sets its own `<title>`, description and canonical as it opens, so the seven are seven pages rather than seven copies of the homepage.

  - ⚠ **THE HASH STILL WINS, AND THAT IS THE SAFETY ARGUMENT.** Every link already in a customer's hands carries one — the quote link in an email, the three RSVP buttons, the referral link, and the `/q/` `/r/` `/s/` rewrites, which replaceState themselves into a hash on arrival. `navigate()` reads the hash FIRST and only falls back to the path, so not one of those changed behaviour. A path is an extra way in, never a replacement.
  - ⛔ **`/quote`, `/quote-details`, `/payment` and `/share` are deliberately NOT real paths** and must stay that way. They are a form, an account and somebody's private link — not search results. They are absent from `PATH_ROUTES`, from `_redirects` and from `sitemap.xml`, which is what kept the money paths untouched by this, and `search-visibility.test.js` fails if one is added to any of them.
  - ⚠ **The same list of six is written down in FOUR files** — `PATH_ROUTES` in index.html, the rewrites in `_redirects`, the `<loc>`s in `sitemap.xml`, the no-cache entries in `_headers` — and every pair can drift silently in a different direction. A path in the sitemap with no rewrite is a 404 we *asked* Google to crawl; one missing from `_headers` is a stale app served to somebody arriving from a search result. Section 7 of `search-visibility.test.js` compares all four. Add a route and add it in every one.
  - ⚠ **A real path is not "root", and missing that would have been a bug in front of every returning customer.** `/faq` and `/areas` carry no hash, so the saved-login redirect read them as the bare site and would have sent anybody with a remembered sign-in straight into their account instead of the page they clicked in Google. Same shape as the `rsvp=back` redirect fault, arriving by a different door.
  - ⚠ **What this does NOT do:** there is still no page per town. The 29 towns are 29 names on one `/areas` page, which is far better than 29 names on the homepage and is not the same as 29 pages. Twenty-nine thin town pages would be doorway pages, which Google penalises by name — real pages with something different on each is the only honest version of that, and it is a content job, not a routing one.
  - ⭐ **Each page is DOWNLOADED with its own head (2026-09-19).** Until then the six paths were served as the homepage (homepage `<title>`, description and `canonical` = `/`), and only became themselves once JavaScript ran. Google reads the downloaded canonical before rendering and says not to change it with JavaScript, so six pages were telling it "I am the homepage" and then "I am /faq". Link previews (iMessage, Facebook, Bing) run no JavaScript at all and showed the homepage for every one. `netlify/edge-functions/route-meta.js` now rewrites the title, description, canonical and share-card tags in the HTML Netlify sends, and adds a `BreadcrumbList`. It has `onError: 'bypass'`: if it throws, index.html goes out unchanged, which is how the site behaved before it existed. ⚠ **Its table is `ROUTE_META` written a second time.** Section 8 of `search-visibility.test.js` compares the two, and runs the function over the real index.html to prove every tag is still found. Change a title in both files. ⚠ **`HOME_TITLE` and `HOME_DESC` are literals now**, not read from the head. On `/faq` the downloaded head IS the FAQ's, so reading it would have put the FAQ title on the homepage after one click. The test holds them equal to the head.
  - ⭐ **The old site's addresses 301 (2026-09-19).** Before this app the domain was a WordPress site with a page per city (`/christmas-lights-installation-lehi-utah` and 21 more), service pages and a blog. Google still listed several of them, and every one answered 404, which throws away the ranking and the links they had built up. 47 of them now 301 in `_redirects`: city pages go to `/areas`, service and how-to pages to `/how-it-works`, blog questions to `/faq`, contact pages to `/contact`. The list came from the Wayback Machine's index of the domain plus a `site:` search. `/privacy`, `/terms` and `/accessibility` are left as 404 on purpose, because no such page exists yet. Section 9 checks that every 301 lands on a live page and none shadows one.
  - ⭐ **The gallery stopped costing every visitor 29.6 MB (2026-09-19).** Every page is this one document, and the ~190 gallery `<img>`s had no `loading="lazy"`, so the FAQ, the contact form and every quote link downloaded all of them in their original size. `cdnImg(url, width)` asks Cloudinary for a WebP or AVIF copy no wider than the slot (`f_auto,q_auto,c_limit,w_N`, and non-Cloudinary URLs are left alone), and lazy images inside a hidden page are never fetched. /faq went from 29.6 MB of images to 18 KB. The hero, How It Works and Areas pictures go through `cdnImg` too. Gallery alts read "Roofline Christmas lights installed by Highlighting Utah for <caption>": the caption is the customer's name, already printed under the photo. Section 10 gates it.
  - ⭐ **What people actually type, measured (2026-09-19).** Google Trends for November 2025, plus Google autocomplete:
    - **Wording:** "christmas light installation" beats every other wording. In the US, "christmas lights installation" drew about 60% as many searches. "installers", "hanging service", "professional …" and "company" were near zero. Utah alone is too small for Trends to show a single month, so Utah was read over five years.
    - **Utah, rising:** "residential christmas light installation" is the fastest-rising installation query in Utah (+600%), and this business is residential-only. The homepage `<title>` now leads with it.
    - **Cost:** "…cost", "how much…", "…cost per foot" and "…prices" are among the most searched installation queries. The site never said how a price is reached. How It Works now does ("priced per foot of roofline", all included). ⚠ It carries no dollar figure, because publishing the Per Foot Pricing rate is the owner's call.
    - **Permanent lights:** in Utah, "permanent christmas lights" is searched about 10× as often as "christmas light installation". The business sells seasonal only, so How It Works says plainly what seasonal means rather than pretending otherwise.
    - **Near me:** "who hangs christmas lights near me" and "people who hang christmas lights for you" are common autocompletes, but "near me" is won by the Google Business Profile, not the page.
    - **No history:** there is no Search Console property under highlightingutah@gmail.com, so there is no record of what people actually searched to reach this site.
  - **The head now says "residential", like the page.** The description and JSON-LD used to say "homes and businesses" and list commercial installs, while the hero says *Residential Only*. The JSON-LD also carries the four services (`hasOfferCatalog`) and a `WebSite` entity, which is where Google reads a site name from.

⚠ **The reviews on the site are placeholder content.** (The gallery was too until the Website tab filled it: on 2026-09-19 it showed 187 real photographs, most captioned with the customer's name.) `GALLERY` in index.html is nine hand-drawn SVG gradients of a generic house, and `REVIEWS` is six invented testimonials. On 2026-09-19 the live /reviews page was still showing those six, because the `reviews` collection is empty ("Kaitlyn R.", "Trevor M." and four more). Firestore overrides both when the Website tab has real rows. For a business whose work is entirely visual this is the biggest remaining gap in what search and a visitor actually see — real photographs of real rooflines, with captions, would do more for both than any markup. ⛔ **And the invented testimonials must never be marked up as reviews** — that is the same refusal as the 4.9 above, with the added problem that they are not real.

⭐ **The Privacy Policy is a real page at `/privacy` (2026-09-19)** — the eighth real path, in all four files section 7 of `search-visibility.test.js` compares. It says what the site actually does, including the Google tags and the hashed email/phone sent with a quote conversion; `ads-tracking.test.js` fails if the tag sends those and the page stops saying so. ⚠ **Terms & Conditions was REMOVED from the footer, not written.** Both links were `href="#"`; terms are the business's own promises about cancellations, payment and damage, and are the owner's to write. Put the link back with a page when they exist.

⚠ **The staff screens were indexable until now.** admin.html, employee.html and connections.html each carry `<meta name="robots" content="noindex, nofollow">`, and robots.txt deliberately does **not** Disallow them — a page a crawler may not fetch is a page whose noindex it can never read. `/q/`, `/r/` and `/s/` **are** Disallowed, because those rewrites carry a customer portal token in the path.

⚠ **No rating is marked up on the site, on purpose.** The 4.9 belongs to the Google profile. Review markup must describe reviews this site collected; copying the number in is what earns a manual action. `search-visibility.test.js` fails if anybody adds it.
