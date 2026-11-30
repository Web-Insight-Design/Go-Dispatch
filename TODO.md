# GO DISPATCH — Work Queue

Ordered by priority. Effort: **S** ≈ under an hour · **M** ≈ half a day · **L** ≈ a day or more.

---

## P0 — Security

Both rotations are done and verified; the old Arkesel key is confirmed dead.
The one item left here is not urgent, it just has no owner yet.

Method, if either credential is ever exposed again: **docs/rotating-credentials.md**.

- [ ] **Add a second owner when there is somebody to add** — **S**
  `annanrichard26@gmail.com` is now the only owner, and the app refuses to
  delete or demote a last owner, so the account cannot be locked out by a
  mistake in the console. The way back in if that password is ever lost is
  `npm run admin password annanrichard26@gmail.com`, which works without being
  signed in. Worth a second owner anyway once a colleague needs access.

---

## P1 — Interface

The visual direction is settled: the GO DISPATCH red and white from the printed
flyer. The console and the customer site have both had the mobile and type pass.

- [x] **Rider view** — **M** — *done, parked on `feature-reports-pack`*
  The only screen that never got a proper pass. It inherited the red but still
  reads as the old product, and it is the one screen used one-handed, outdoors,
  in sunlight. Wants large type, high contrast and few, obvious controls.

- [x] **Console redesign** — **L** — *board, orders, payments, sign-in, motion*
  Urgency-sorted board, detail behind one reveal, bottom sheets, a date modal,
  ten to a page, one type ramp, and a motion vocabulary that says what changed.

- [ ] **Overview screen** — **M**
  The last console page still on the old panels — everything around it moved and
  it did not. It is also the screen a live map of who is carrying what would
  suit, if that is worth building.

- [x] **Decide between `support` and `dispatcher`** — *done — `dispatcher` retired,
  `support` is the survivor. See the note at the top of `src/capabilities.ts`.*

---

## P2 — Before this goes live

- [x] **Turn SMS sending on** — *done — live on Render, `SMS_PROVIDER=arkesel` set*

- [x] **Deployment** — *done — live on Render (go-dispatch.onrender.com), free instance*

- [x] **Turn on TypeScript `strict`** — *done — six errors, not a pile*
  Four were a missing `@types/react-dom`, so `createPortal` and `createRoot`
  were `any` and the two portal components went unchecked. `@types/react` was
  undeclared too, reaching us transitively through `prisma` →
  `@prisma/studio-core` → radix; both are declared now. The one real finding
  was `riderLegOf` called four times in a loop body, where the guard could not
  narrow the calls after it. Proven non-vacuous against the
  `stats?.revenue.today` shape this item was written about.

- [ ] **Two-factor authentication (TOTP)** — **M**
  Authenticator-app codes, at least on `owner` accounts — that role can change
  pricing and create staff. Purely additive: identity already lives in our own
  tables, so this needs no migration and no vendor.

- [ ] **Password reset by email** — **M** — *needs an email provider first*
  Today a forgotten password means asking an owner to issue a new one from the
  Staff tab, which is fine for a small team who can reach each other. Becomes
  necessary as the team grows. Pairs naturally with booking-receipt emails.

- [ ] **Session cleanup on role/name edits from Staff Accounts** — **S**
  A role change already takes effect immediately (checked live on every
  request), so no session action is needed there. Worth a second look if
  self-service profile edits are added later.

- [ ] **Auth audit log** — **M**
  Record sign-ins, failed attempts, password changes and role changes. Orders
  already have `status_history`; account activity has no equivalent, so there is
  currently no way to answer "who changed this, and when".

- [ ] **Write a real README** — **S**
  The AI Studio one was deleted. Needs: what GO DISPATCH is, setup, the route map,
  and the branch model.

- [ ] **Branch protection on `main`** — **S**
  Nothing stops a direct push, which makes `dev → staging → main` decorative.
  GitHub → Settings → Rules → Rulesets. Note: private repos need Pro for this.

---

## Parked, and sellable

- **Reports pack** — *lifted out of `dev`, lives on `feature-reports-pack`*
  The Reports tab and `/api/reports`: a date range, a summary of orders,
  delivered, cancelled and revenue for it, and three server-generated CSVs
  (payments, orders, a daily summary) built from the whole range rather than
  from whatever the console had loaded.

  Removed from `dev` deliberately, not because it was wrong. It is the most
  self-contained thing in the codebase — six touchpoints, nothing else depends
  on it — and it is the sort of thing a business asks for once they have a few
  months of data and an accountant. Since then the payments ledger's own
  **Export CSV** has gone too, button and route both, so this branch is now the
  only way anything leaves the system as a file.

  The **redesigned courier screen** is parked on the same branch: one leg at a
  time, an address at 30px, and a Navigate button that opens Maps. The base
  product keeps the working original.

  To put both back: `git merge feature-reports-pack`. The branch carries a revert
  of the removal, so the merge restores the files, the router mount and the nav
  entry in one step. Rebase it onto `dev` first if the console has moved on.

---

## P3 — Deferred, deliberately

- [ ] **Document vault** — **L**
  Every receipt generated or sent is saved automatically and can be found again
  from the console. Today nothing is stored: the sheet is drawn from the live
  order each time. Needs a saved copy per receipt of what it said at the time
  (a reprint after a payment reads differently), and a record of who generated
  or sent it. The browser does not tell us whether a print was completed or a
  WhatsApp message sent, so "sent" can only mean the button was pressed unless
  sending moves to the server. Holds customers' names and numbers: decide who
  may open it and how long it is kept.

- [ ] **Automated MoMo payments** — **L** — *parked by you*
  Manual recording works for launch. When automated: Paystack or Hubtel, and the
  critical part is a **signature-verified webhook** — confirmation must come from
  the provider, never the browser. The `providerReference` unique constraint is
  already in place so a replayed webhook cannot double-count.

- [ ] **Tests** — **L**
  There are none. Everything so far was verified by hand against a live database.
  Highest value first: the booking transaction, the permission matrix, and the
  automation rules.

- [ ] **Expired session cleanup** — **S**
  Expired sessions are deleted only when someone happens to present one. Fine at
  this scale; revisit if the table grows.

- [ ] **Error monitoring** — **M**
  Errors currently go to stdout. Once deployed, nobody is reading stdout.

---

## Done

- Git repo, four branches (`main`/`staging`/`dev`/`feature`), pushed to GitHub
- Stripped Google AI Studio scaffolding and unused dependencies
- Neon PostgreSQL 18.4 (London) provisioned; 9 tables, migrations, seed script
- Real auth: Argon2id, sessions in Postgres, CSPRNG tokens, login rate limiting
- Every endpoint ported off `db.json`; `server.ts` 1,170 → 80 lines
- Transactions on all multi-row writes; tracking-code collisions retried
- Fixed a data leak: tracking search matched phone numbers by substring, so
  searching "0" returned nearly every order in the system
- RBAC: three roles, one capability table, staff API with lockout guards
  (`dispatcher` was retired into `support` -- it held exactly the same powers)
- Staff Accounts screen: add staff, change roles, issue passwords, remove
- My Account screen: change your own password, see where you are signed in,
  revoke individual sessions or every other device
- Mobile pass over the console and the customer site: nothing below 12px or 44px,
  wide tables become cards on a phone, section nav is a dropdown below lg
- Overview rebuilt around a "needs attention" queue, money owed, the day so far,
  and which riders are carrying parcels
- Legal status transitions enforced server-side, with an owner-only override that
  requires a written reason and is recorded as an override in status_history
- Riders are released before assignment in the same automation pass, so a courier
  who finishes a drop can be given the next job immediately
- Notification outbox: five trigger points queued and deduplicated, not yet sent
- Rebranded to GO DISPATCH: red palette from the flyer, contact details in one
  file, GD- tracking codes, thirteen destination towns
- Repriced by weight — GHS 50 to 3kg, GHS 10 per extra kilo rounded up — with
  one shared implementation the form quotes from and the server charges by
- Demo staff accounts deleted and the order ledger wiped clean
- Console split into its own bundle at `ADMIN_PATH` (default `/ops`): customers no
  longer download it, and /admin and /admin.html are refused
- The exposed `admin@waypoint.com` owner deleted: old brand, transcript password
  and 61 live sessions retired in one step, audit trail kept its attribution
- Undo on the delivery workflow: one step, ten minutes, side effects reversed with it
- Terms and tracking pages rebuilt; tooltips and a payments search in the console
- Fleet screen: riders added, taken off and put back by an owner, kept separate
  from staff accounts because a courier has a handset and a per-order link, not
  a login. The seeded Kwesi/Yaw/Abena are gone -- a fresh database starts with
  an empty fleet, and an empty fleet queues rather than inventing capacity
- Reports lifted onto `feature-reports-pack` to be sold later as an upgrade
- SMS decided and built: six events, one billed segment each, Arkesel wired but
  switched off — see docs/sms-messages.md
- `.env.example` written, and `npm run admin` for staff accounts from a terminal
- Neon password rotated and the Arkesel key rolled; the old key confirmed revoked
- Console redesigned end to end: a board that reads by urgency and carries the
  courier on every row, detail hidden until asked for, sheets instead of dialogs,
  a date modal, ten to a page, one type ramp, 16px on every field, a patterned
  sign-in and a motion vocabulary that only ever says what just changed
