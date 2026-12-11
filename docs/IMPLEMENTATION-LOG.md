# Loop — Implementation Record

Living log for the prototype → pilot-ready effort. Each milestone ends with:
what changed / how verified / what remains blocked / next smallest step.

Last updated: 2026-11-16 (Milestone 1)

---

## 1. Baseline Assessment (evidence-based, 2026-11-16)

Verified by: reading the code, running `bun run build`, `bunx tsc --noEmit`, `bun test`,
and inspecting the runtime environment. No claims below come from prior reports alone.

### Stack reality check

| Claim | Verified finding |
| --- | --- |
| React/TS frontend in one ~6.5k-line App.tsx | **True — 7,041 lines**, single file, effectively untyped (777 `tsc` errors, mostly implicit-any). Build passes only because Vite does not type-check. |
| Bun + Hono server.ts serving SPA | **True** — 132 lines; serves static SPA + health route. No trusted backend surface yet. |
| Firebase/Firestore integration | **True** — `firebase@13.2.0`; Firestore realtime subscriptions + anonymous auth; client-side only. |
| firestore.rules present | **True** — 32 lines covering personal + shared-list collections. **No store-operations rules at all** (store data rides on the per-user path). |
| bun run dev / build | **Both pass.** |

### Environment variables (inspected, values NOT printed)

| Variable | Present in env? | What it actually is | Handling |
| --- | --- | --- | --- |
| `VITE_FIREBASE_CONFIG` | **Not set** (no `.env*` files exist) | Firebase **web client config** (apiKey, projectId, authDomain…). Despite the scary name, this is public-by-design client configuration — same data ships in every Firebase web app. | Safe to bundle. Should be JSON. |
| `VITE_FIREBASE_APP_ID` | **Not set** | App-ID namespace string used in Firestore paths. Not a secret. | Safe to bundle. |
| `VITE_FIREBASE_AUTH_TOKEN` | **Not set** | A **Firebase custom token** — minted from a service-account private key. This one **is privileged**: anyone holding it can sign in as the identity it encodes until it expires (~1 h). | **Must never be committed or bundled into production client code.** Current code reads it from env at build time — acceptable for local/emulator testing only. Flagged for removal from any production build path. |

Conclusion: nothing here is a current leak (vars are unset), but `VITE_FIREBASE_AUTH_TOKEN`
is the one variable that requires privileged handling and must not reach a public build.

### Capability baseline table

Legend: ✅ implemented · ❌ not implemented · L = locally exercised by a human/agent in browser ·
E = Firebase emulator · C = real multi-user cloud · — = n/a

| Capability | Impl. | Locally tested | Emulator tested | Real multi-user cloud tested | Known limitation |
| --- | --- | --- | --- | --- | --- |
| Personal lists/tasks CRUD + undo | ✅ | L | — | ❌ | — |
| Today view / overdue / quick capture | ✅ | L | — | ❌ | — |
| Personal starter templates (6) | ✅ | L | — | ❌ | — |
| Task reminders (in-app surfacing) | ✅ | L | — | ❌ | In-app only; no background delivery |
| Shared personal lists (collaborator IDs) | ✅ | Partial (local-mode notice verified) | planned M1 | ❌ | Migration is multi-step batch, not atomic; see Phase E |
| Shared-list task assignment | ✅ | ❌ | planned M1 | ❌ | Display names are truncated UIDs |
| Stores / templates / runs (Phase 1) | ✅ | L | — | ❌ | Single-user only |
| Outcome engine (ready / with issues / not ready) | ✅ | L | **✅ M1 unit tests** | ❌ | Closing never claims safe/secure/compliant (correct) |
| Waivers (reason + author) | ✅ | L | **✅ M1 unit tests** | ❌ | "Authorization" is a demo role switch, not real permission |
| Persistent issues: ack/assign/resolve/reopen | ✅ | L | partial (M1 unit tests for state logic) | ❌ | No cross-user continuity yet |
| Handoff notes | ✅ | L | — | ❌ | Single-user only |
| Demo role switcher | ✅ | L | — | — | **Demo-only by design; grants no production permissions** |
| Store-scoped multi-user membership | ✅ rules only | — | ✅ M1 emulator suite | ❌ | Membership UI + store-scoped data paths = Milestone 2; owner-only seat grants |
| Invitations | ✅ rules only | — | ✅ M1 emulator suite (redeem atomicity, non-elevation, revocation) | ❌ | Invite UI = Milestone 2; token = Firestore doc ID (unguessable) |
| Real authentication (permanent sign-in) | ❌ | — | — | — | Anonymous only today; M1 adds email/password paths |
| Silent-failure behavior | ⚠️ partial | — | — | — | Snapshot errors surface a banner (good), but **auth failure silently downgrades to local demo mode** — violates the honesty requirement; fixed in M1 |
| Export / recovery | ❌ | — | — | — | Phase F |
| Background notifications | ❌ | — | — | — | Phase F; in-app reminders must not be described as push |
| Production deployment | ❌ | — | — | — | Dev preview only |

### How demo / cloud / offline / errors currently behave (code-verified)

- **Demo mode**: entered when no Firebase config is resolvable, or when `signIn` fails.
  All writes go to React state; seed loaders populate scripted demo data. Clearly labeled in the sidebar and banner — **but the auth-failure path enters it silently** (console.error only).
- **Cloud mode**: per-user paths `artifacts/{appId}/users/{uid}/{lists,tasks,stores,runs,issues}` +
  `artifacts/{appId}/sharedLists|sharedTasks` with client-managed `members[]`.
- **Snapshot failures** (permission/network): set `syncError` banner, data stays whatever was last loaded — **edits continue to be attempted**; there is no offline queue. Firestore SDK caches locally, so reads may look fine while writes fail; only the banner hints at it.
- **Offline**: not handled explicitly. Firestore latency compensation makes writes *look* saved locally; there is no "Saved to cloud" vs "Pending sync" distinction. Known gap; addressed as an explicit state machine in a later milestone.

### Configuration dependency vs code defect

- Absence of a real Firebase project / credentials is a **configuration dependency**, not a code defect.
- Actual code defects found this session are listed in the milestone records below.

---

## 2. Permission Matrix (target model — store-scoped)

Roles: **Owner** (creator), **Manager**, **Team member**. Enforced by Firestore rules
(server-side), not by UI. Personal content is never reachable through store membership.

| Action | Owner | Manager | Team member | Unrelated user |
| --- | --- | --- | --- | --- |
| View store content (runs, issues, templates) | ✅ | ✅ | ✅ | ❌ |
| Start / complete a run | ✅ | ✅ | ✅ | ❌ |
| Write run responses (active / in_progress runs only) | ✅ | ✅ | ✅ | ❌ |
| Submit a run | ✅ | ✅ | ✅ | ❌ |
| Create issues | ✅ | ✅ | ✅ | ❌ |
| Acknowledge an issue | ✅ | ✅ | ✅ | ❌ |
| Be assigned an issue | ✅ | ✅ | ✅ | ❌ |
| Assign issues to others | ✅ | ✅ | ❌ | ❌ |
| Resolve / reopen issues | ✅ | ✅ | ❌ (owner/manager only — Uni ruling 2026-12-11) | ❌ |
| Authorize waivers | ✅ | ✅ | ❌ | ❌ |
| Reopen a submitted run | ✅ | ✅ | ❌ | ❌ |
| Edit or delete a submitted run, or any of its answers (submitted runs can't be edited by any role) | ❌ (reopen first) | ❌ (reopen first) | ❌ | ❌ |
| Reopen transition on a submitted run (status → in_progress, reopen fields only) | ✅ | ✅ | ❌ | ❌ |
| Delete an active (unsubmitted) run | ✅ | ✅ | ❌ | ❌ |
| Update own member `display_name` / `email` only | ✅ | ✅ | ✅ | ❌ |
| Edit store checklists (saves a new version v2, v3…; runs keep their snapshot) | ✅ | ✅ | ❌ (view + start only) | ❌ |
| Create custom checklist / duplicate a checklist | ✅ | ✅ | ❌ | ❌ |
| Delete a custom checklist (opening/closing can't be deleted) | ✅ | ✅ | ❌ | ❌ |
| Rewrite or delete a template version (`versions/{n}`) | ❌ | ❌ | ❌ | ❌ |
| Invite members (≤ own role) | ✅ | ✅ (team only) | ❌ | ❌ |
| Remove members / change roles | ✅ | ❌ | ❌ | ❌ |
| Delete store | ✅ | ❌ | ❌ | ❌ |

Non-negotiable invariants these rules must uphold (from the mission brief):

1. Membership docs are **not client-writable arbitrarily** — a user cannot self-add or self-promote.
2. Waiver authorization (`authorized_by`, `authorized_role`) is validated server-side; a team member
   writing `waived: true` on a response is rejected unless an authorized actor recorded it.
3. Store A membership grants nothing in Store B (store ancestry on every doc + rule checks).
4. Historical run outcomes are immutable once submitted; issue *current state* lives on the issue doc.
5. Demo role switcher never touches these paths.

---

## 3. Plan (smallest-secure-slice sequence)

| Milestone | Scope | Verification |
| --- | --- | --- |
| **M1 (this one)** | Baseline (this doc) · extract pure outcome/date logic into `src/lib/` with characterization tests · hardened `firestore.rules` v2 incl. store membership + invitations · **emulator rule tests** (isolation, self-promotion, waiver authorization, revocation) · honest auth states (email/password, no silent demo downgrade) | `bun test`, build, tsc on new code, **Firebase emulator suite** |
| M2 | Store membership UI + invitation redeem flow; store data moves to store-scoped paths (with read-compat for existing demo/user data); two-session handoff scenario E2E | Emulator E2E script + manual two-browser |
| M3 | Run uniqueness + transactions (creation/submission/resolution), conflict UX; submission review screen | Emulator concurrency tests |
| M4 | Save-state machine (connecting/saving/synced/offline/failed) + manager surface + member surface | Manual + emulator |
| M5 | Export (versioned JSON), deployment checklist, real-cloud gate | Real project once credentials provided |

### Migration / rollback

- All M1 changes are **additive** to rules (existing personal/shared rules preserved verbatim).
- `src/lib/storeOpsLogic.ts` extraction keeps `App.tsx` behavior identical (same functions,
  re-exported); characterization tests pin current behavior before any tuning.
- Rollback = `git revert` of the milestone commit; no data migration occurs until M2.

---

## Milestone 1 — record

**What changed**
1. `src/lib/storeOpsLogic.ts` — pure, typed extraction of `getOperationalDateInTimezone`,
   `isItemResponseUnfavorable`, `evaluateChecklistRun` (+ outcome constants). `App.tsx` now imports them; behavior unchanged.
2. `tests/storeOpsLogic.test.ts` — 30 characterization tests pinning current outcome behavior,
   incl. all domain invariants that are pure-logic-testable (required ≠ answered ≠ waived ≠ blocking;
   blocking-unresolved prevents positive opening; acknowledged ≠ resolved; submission ≠ resolution;
   resolution does not rewrite historical outcome; carry-forward scoping to store + unresolved + blocking).
3. `firestore.rules` v2 — adds `stores/{storeId}`, `storeMembers`, `storeInvites` with role-based
   server-enforced permissions per the matrix; existing personal/shared rules untouched.
4. `src/lib/auth.ts` — email/password sign-up/sign-in/sign-out with **anonymous account linking**
   (preserves anonymous UID on upgrade), explicit error taxonomy, and removal of the silent
   demo-downgrade on auth failure (now an explicit error state with retry).
5. Emulator rule tests: `tests/rules.test.mjs` (13 emulator tests: isolation, self-promotion, owner-only grants, waiver authorization, invite redeem atomicity, revocation).

**How verified**
- `bun test` — unit + rules suites (rules via Firestore emulator, Java 17 + firebase-tools installed this session).
- `bun run build` — passes.
- `bunx tsc --noEmit` on new modules — clean. App.tsx legacy 777 errors unchanged (tracked, not hidden).

**What remains blocked**
- Real multi-user cloud verification (release gates 1–4) — **no Firebase project credentials exist in this environment.** Exact setup steps in §5 below.
- Store membership UI / handoff E2E across accounts — Milestone 2 (authorization is database-enforced and emulator-tested; UI and store-scoped data paths remain).

**Next smallest useful step**
- M2: store-scoped data paths + invitation redeem UI, verified with two emulator browser sessions.

**Emulator environment note:** firebase-tools v13 + OpenJDK 17; the bundled Firestore emulator rejects `get()`/`getAfter()` calls made inside rules functions ("Null value error") while identical inline `get()` calls evaluate correctly — all role checks are therefore written inline in each rule. Re-verify against production rules engine if this behavior differs.

---

## 5. Real-cloud setup steps (for whoever holds the Firebase account)

1. Create a Firebase project (Spark plan is fine) → add a **Web app** → copy the config object.
2. Firebase console → Authentication → enable **Email/Password** and **Anonymous** providers;
   add the app's domain under **Authorized domains**.
3. Firestore → create database (production mode) → paste `firestore.rules` from this repo → publish.
4. In the Zo site environment ([Settings > Advanced](/?t=settings&s=advanced)) set:
   - `VITE_FIREBASE_CONFIG` = the config JSON (public client config — safe to expose)
   - `VITE_FIREBASE_APP_ID` = e.g. `loop-prod` (namespace for data paths)
   - **Do not set** `VITE_FIREBASE_AUTH_TOKEN` in production — custom tokens are privileged.
5. Recreate indexes listed in `firestore.indexes.json` if prompted by the console on first query.
6. Verify: sign up two accounts, invite the second, confirm rule denials in the console logs.

## Milestone 2 — record (2026-11-16)

**What changed**
- **Store-scoped data layer (App.tsx):** all store ops now read/write `artifacts/{appId}/stores/{storeId}` + `runs/`, `issues/` subcollections. Membership from the `storeMembers` mirror (`where uid == uid`) drives per-store subscriptions (store doc + runs + issues per membership). Personal lists/tasks remain strictly user-scoped.
- **Identity (Phase A):** email/password sign-in via `src/lib/auth.js` (UID-preserving upgrade via `linkWithCredential` for guest sessions); `AuthGate.jsx` blocks the app when the backend is configured and nobody is signed in; sign-out in the sidebar; demo mode is an explicit choice (guest button), never a silent fallback — auth failures surface as errors with retry.
- **Demo/cloud separation:** demo seed can no longer be uploaded to a real account (cloud branch of "Load demo store workspace" is blocked with an honest toast). Role switchers are demo-only (`isDemo` gate); production roles come from the server-side membership record (`myStoreRole`).
- **Invitations (Phase B):** `handleCreateInvite` (owner/manager only — `createInvite` in `src/lib/cloud.js` writes a 7-day token) and `handleRedeemInvite` (preview → atomic batch: membership + mirror + invite update, rules-verified). UI in Store Ops home: "Invite teammate" panel (owner/manager) and "Join store" code input.
- **Role enforcement in UI:** run reopen is gated on `myStoreRole ∈ {owner, manager}` in production (demo switcher in local mode only). Waiver controls follow the same effective-role rule via the run-detail `isDemo` flag.

**How verified**
- `bun run build` passes; `bun test` 20/20 unit tests (outcome engine, operational date, waiver validation, historical-vs-current issue state).
- Rules: 15/15 emulator tests — personal isolation, cross-store isolation, self-promotion denial, owner-only role grants, member-resolve denial + owner resolve, waiver authorization, invite redeem atomicity (incl. no-partial-state check), revoked-member access loss, submission without tampering, acknowledge≠resolve.
- Multiuser integration (real Auth + Firestore emulators): 2/2 — owner creates store → invite → second account redeems → both see one store; unredeemed invite grants nothing.
- Demo-mode smoke test in dev preview: role switcher visible, invite/join UI correctly hidden, no invite UI without a signed-in session.

**What remains blocked**
- Real-cloud release gates 1–4 (two real accounts, unauthorized third denial, cross-session handoff) — needs a real Firebase project (steps in §5). Emulator validation done; real-cloud gate pending.
- Background notifications, export, backup (Phase F) — not started, explicitly deferred.

**Next smallest useful step**
- Real-project smoke test (§5) to close release gates 1–4, or proceed to Phase D polish (manager surface prioritization) while credentials are arranged.

---

## Milestone 4 — Pre-launch remediation + pilot preparation (2026-11-18, uncommitted on top of `d40e856`)

### What changed
- `src/App.tsx`: sidebar header restructured into three stacked rows (account / sign out / phase badge) — fixes the desktop chip/sign-out/"Phase 1" overlap; ListDetailView now passes `listBadge={null}` + `onNavigateList` on both TaskRow paths (active + completed) fixing the two TS2739 errors; **production config gate**: `import.meta.env.PROD` builds without valid Firebase config render a blocking "Cloud configuration required" screen instead of silently becoming demo mode; config-failure string is now accurate (JSON parse vs missing keys); configFailure + guestMode + authFatal + syncError states kept distinct.
- `package.json`: `test` now runs unit suite only (`tests/storeOpsLogic.test.ts`); added `test:rules`, `test:multiuser`, `test:emulator` (rules + multiuser under `firebase emulators:exec`, project `loop-emulator`), `type-check`, `verify` (tsc → unit → emulator; stops at tsc due to baseline debt).
- `tests/rules.test.mjs`, `tests/multiuser.test.mjs`: emulator reachability guard added — without emulators the suites fail fast with an actionable message instead of hanging on `withTestEnvTimeout`.
- `tests/emulatorGuard.mjs`: shared guard helper.
- `firebase.json` + `firestore.indexes.json`: new. **firestore.indexes.json contains `{ "indexes": [], "fieldOverrides": [] }`. The currently inspected queries use single-field equality or array-contains filters and do not require composite indexes.** (Correction of an earlier chat report that described a composite index; the error existed only in chat, not in repo docs.)
- `.env.example`: placeholder client config; `VITE_FIREBASE_AUTH_TOKEN` documented as account-specific, must stay unset in shared builds.
- `firestore-debug.log`: removed from git index (kept locally); `*.local`, `firestore*.log` added to `.gitignore`.

### Verified states (evidence)
- Demo mode: persistent "Local Demo Mode … kept in memory for this session" banner (dev build, screenshot).
- Production build without config: blocking gate, zero console errors (`vite preview`, screenshot).
- Malformed config: explicit "Firebase configuration is present but invalid …" state.
- Emulator leakage: `connectFirestoreEmulator`/`connectAuthEmulator` exist only under `tests/` — a deployed build cannot activate emulator wiring.
- Valid-config-with-connection-failure: NOT yet dynamically verified (no cloud project yet). Code inspection: subscription failures surface via syncError banner; no path flips a configured session into demo mode.

### Test evidence (this run)
- `bun run build` — exit 0.
- `bun run test` — 20 pass / 0 fail (unit).
- `bun run test:emulator` — 17 pass / 0 fail (15 rules + 2 multiuser, both emulators).
- `bunx tsc --noEmit` — exit 2, 781 errors (baseline implicit-any debt; the two TaskRow TS2739 errors are gone; location-normalized diff vs baseline shows zero new diagnostics). `bun run verify` stops at this step — it is not an all-green signal.

### Blocked / awaiting approval
- Real Firebase project creation + provider enablement + rules/index deploy (approval plan presented in conversation).
- Hosted private-preview acceptance test with two concurrent sessions.
- Real-cloud gate remains PENDING until then.

## Milestone 5 — Real-cloud connection (2026-12-10)

### What changed
- Real Firebase project **`loop-0pilot`** (Spark plan) created by Gabe: Web app `loop-web`; Auth providers Email/Password + Anonymous (auto clean-up off); authorized domains `loop-grimmm.zo.computer`, `zite-55994-grimmm.zo.computer`; Firestore `(default)` in **us-east4**, production mode, no scheduled backups.
- `.env.production` (gitignored) holds the real client config + `VITE_FIREBASE_APP_ID=loop-prod`. `.env.local` stays on the emulator placeholder, so local tests never touch real data.
- `.firebaserc` → `loop-0pilot`. Rules + indexes deployed via `firebase deploy --only firestore:rules,firestore:indexes` (compile warnings: unused helper functions only).
- `scripts/cloud-smoke.mjs` + `bun run test:cloud`: release gates 1–4 against the live project with throwaway accounts under the `loop-smoke` appId namespace; deletes the accounts afterwards.
- `loop` service restarted; production bundle serves the `loop-0pilot` config and renders the sign-in gate (not demo mode, not the config-required screen).

### Test evidence (this run)
- `bun run test:cloud` — **17 pass / 0 fail**: account creation; store create (atomic); invite create/preview/redeem; mirror listing; member store read; outsider read + write denied; member run start; member waiver denied; member issue report; owner sees issue cross-account; member resolve denied; owner resolve; member removal; removed member denied.
- Root cause of the 2026-11-19 "invite redemption permission error": rules had never been deployed to a real project. Resolved by this milestone.

### Remaining
- Type debt (781 baseline `tsc` errors) — `bun run verify` still stops at tsc.
- Leftover smoke-test documents under `artifacts/loop-smoke/` (harmless; separate namespace) and 3 anonymous probe accounts from setup checks.
- Phase F (notifications, export, backup) not started.

## Milestone 6 — No-account demo mode (2026-12-10)

- **"Try the demo — no account needed"** button on the sign-in screen, plus a shareable link: `/?demo=1`.
- Demo loads the existing isolated seed (Downtown Flagship + Westside Market, closing → handoff → opening story, 2 open issues, sample personal lists) **in memory only**. No Firebase reads, writes, or anonymous accounts are created. Refresh or exit discards everything.
- Persistent dark banner: "Demo mode · … changes vanish when you leave" with **Use Loop for my store** (exits to sign-in). Sidebar "Sign out" becomes "Exit demo"; footer reads "Demo — nothing is saved".
- Manager / Team Member role switcher stays available in demo (it was already gated to local mode and grants nothing in cloud).
- Production release guard now exempts explicit demo mode; removed a duplicated, unreachable copy of that guard.
- The auth listener ignores Firebase state while demo is active, so a signed-in visitor can still open the demo without their real data mixing in.
- Verified: `bun run build` passes; tsc error count unchanged at 706; `storeOpsLogic` 20/20; browser check of enter → interact → exit → `?demo=1` direct link.

## Milestone 7 — Batch B: checklist editor + history lock (2026-12-11)

### What changed
- **Submitted runs are fully immutable (B0).** `firestore.rules`: on a submitted run, every role is denied run-doc update/delete and response create/update/delete. The only exception is the owner/manager reopen transition (`submitted → in_progress`, touching only `status`, `reopen_history`, `reopen_reason`, `reopened_at`, `reopened_by`, `reopened_by_name`).
- **Store templates (B1).** These live at `stores/{id}/templates/{templateId}` (`opening`, `closing`, `custom-…`), with append-only history at `templates/{id}/versions/{n}`. Each save must bump `version` by exactly 1 (rules-enforced), so a stale editor fails instead of overwriting. New stores seed the starters as v1 in the store-creation batch. Older stores fall back to the starters, and their first save writes `versions/1` (starter) plus v2. Runs keep deep-copying the template into `template_snapshot`.
- **Custom checklists and duplicate (B2).** Custom checklists use run `type: 'custom'`, closing-style outcome rules with neutral copy, and labels taken from the template title. They can be started from Templates or from Store Ops → "Other checklists".
- **Mobile demo exit (B3).** The demo banner shows "Exit demo" below 768px, where the sidebar is hidden.
- **Listener race fix.** Store listeners now open only for memberships the server has committed (`hasPendingWrites === false`). Before this, creating a store opened the issues/templates listeners against a pending seat, and Firestore cancelled them with permission-denied. A just-created or just-joined store stays selected while it is pending.
- Code: `src/lib/templates.ts` (types, starters, pure editor logic) and `src/components/TemplateEditor.tsx`. `cloud.js` gains `saveTemplateVersion`, `createTemplate` and `deleteCustomTemplate`.

### Deploy note
Production rules (loop-0pilot) predate this batch. They don't cover `templates/{id}/versions/{n}`, and `createStoreWithOwner` now writes templates in the same batch. **Deploy `firestore.rules` together with this app version.** Until then, older rules reject template saves. Store creation still works because the app retries without seeded templates when it gets permission-denied (the batch is atomic), and the store then runs on the starters.

