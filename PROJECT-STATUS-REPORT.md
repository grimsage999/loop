# Loop — Project Status Report

**Date:** 2026-11-15 · **Prepared for:** next-steps research handoff
**Repo:** https://github.com/grimsage999/loop (private)
**Live preview:** https://zite-55994-grimmm.zo.computer (dev server, authenticated)

---

## 1. What Loop Is

Loop is a dual-surface productivity app:

1. **Personal checklists** — Today view (due/overdue), My Lists with colors/icons, tasks with due dates, notes, quick-capture, undo toasts, list-completion celebrations.
2. **Store Operations** — the differentiator. Opening/Closing checklist runs that snapshot their template, an outcome engine (`ready_to_open` / `ready_with_issues` / `not_ready`), and **persistent store-level issues** that survive across shifts (acknowledge ≠ resolve, assign, resolve-with-note, reopen-with-history). Closing outcomes deliberately never claim "safe/secure/compliant" — liability-conscious copy throughout.

**One-liner:** shift-handoff accountability for small storefronts, with a personal checklist layer.

## 2. Where We Are

| Milestone | Status |
| --- | --- |
| Phase 1 — Store ops core (stores, templates, runs, issues, waivers, role switcher) | ✅ Complete (inherited, verified) |
| Phase 2 — Sharing (multi-user lists) | ✅ Implemented this cycle |
| Phase 3 — Personal templates + reminders | ✅ Implemented this cycle |
| Hosting | ✅ Zo Site running at the preview URL above |
| Source control | ✅ GitHub, `main` pushed, all phases committed |
| Firebase backend | ⚠️ Not yet connected (app runs in Local Demo Mode) |
| Production publish / custom domain | ⬜ Not started |

## 3. Feature Inventory — What Works Today

All items below were **verified in the running app** this cycle, not just written.

### Personal layer
- Today view: due-today grouping, calm overdue section, quick capture into any list
- Lists: colors/icons, inline rename, progress %, delete with undo
- Tasks: due date + optional time, notes, quick delete, detail drawer
- **Reminders (new, Phase 3):** per-task "Remind me" datetime field, Reminders section in Today (next 5, sorted, shows list context, overdue highlighted), bell icon on tasks. In-app surfacing only — no push notifications yet.

### Templates (new, Phase 3)
- Six one-click starter templates: Daily personal checklist, Grocery shopping, Weekly home reset, Weekend trip, Moving preparation, Side-project launch
- "Use template" creates a real list + tasks instantly; works offline and in cloud mode

### Sharing (new, Phase 2)
- Every list has a Share modal: copy your Collaborator ID, add members by ID, owner can remove members
- Shared lists live in Firestore `sharedLists`/`sharedTasks` collections with a `members[]` array; sharing a personal list migrates it preserving document IDs; removing the last collaborator migrates it back to private
- Task-level assignment on shared lists (assignee picker; "You" / short-ID labels)
- All write operations route correctly between private and shared collections; undo/delete flows included

### Store Operations
- Stores with codes/timezones; Opening & Closing run templates (v1)
- Runs are isolated snapshots — future template edits never mutate history
- Outcome engine factors required-missing, blocking items, waivers, carried-over blockers
- Store issues persist across days with full audit trail (seen → assigned → resolved → reopened)
- Manager / Team-member role switcher for demoing waiver and reopen permissions
- Shift handoff notes with resolved-issue summary

### Infrastructure
- Firebase/Firestore realtime sync (user-scoped paths) with automatic graceful fallback
- **Local Demo Mode:** without credentials, everything above works against in-memory demo data — including a scripted 10-step Closing → Handoff → Opening → Resolution story
- Honest state indicators: amber "Local Demo Mode" banner vs. green "Cloud Synced"

## 4. Known Limitations & Gaps (for the researcher)

| # | Gap | Why it matters | Effort signal |
| --- | --- | --- | --- |
| 1 | **Firebase not connected** | Sharing (Phase 2) is fully built but inert until credentials exist. Setup = add env vars (`VITE_FIREBASE_CONFIG`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_AUTH_TOKEN`) + paste `firestore.rules` from the repo. ~30 min. | Low — blocked only on Gabe's Firebase project |
| 2 | **Reminders are in-app only** | No push/notifications. A storefront handoff tool arguably needs them (e.g., "close-out due 9pm"). | Medium — web push or scheduled notifications decision needed |
| 3 | **Single-store demo, real multi-store untested** | Store ops UI assumes one active store per user; multi-store daily-driver behavior untested. | Medium |
| 4 | **No auth beyond anonymous** | Anyone with the site can create an anonymous user. Real deployment needs identity (email link at minimum) to make Collaborator IDs meaningful. | Medium-high — auth choice is a product decision |
| 5 | **Store ops is single-user** | Phase 2 sharing covers personal lists only. Store runs/issues are not yet shareable across staff — the most likely real-world ask. | Medium — extends the same members[] pattern |
| 6 | **No data retention/backup story** | Demo data is ephemeral; cloud data has no export. | Low |
| 7 | **Dev preview only** | Not published to a durable public/private URL yet. | Low — one click (`publish_site`) |

## 5. Suggested Next-Step Questions for Research

1. **Who is the first real user?** Solo shop owner (self-serve) vs. small team (2–5 staff)? This decides whether Phase 2.5 (sharing store runs) or auth comes first.
2. **Does the handoff story land?** The demo seed dramatizes Closing → Handoff → Opening with a printer issue surviving across shifts. Watch a real user read it — is "persistent issues + acknowledge vs. resolve" the hook, or is it the outcome engine?
3. **Platform:** web-first vs. PWA? Storefront staff work on phones; the UI is responsive but untested on small screens.
4. **Firebase project setup:** Gabe supplies config + pastes `firestore.rules` (in repo root) → sharing activates with zero code changes.
5. **Pricing/positioning fit:** free personal tool with paid store-ops tier is the natural seam (store ops is the defensible part; personal checklists are commodity).

## 6. Repo Orientation (for whoever picks this up)

- `src/App.tsx` — entire frontend, single file (~6,500 lines). Views are top-level components; write handlers are grouped in sections 3/3A/3A2/3B of the `App()` body.
- `firestore.rules` — security rules for `sharedLists`/`sharedTasks` (members array-contains uid). Required for Phase 2.
- `server.ts` — Bun + Hono; only serves the SPA, no backend endpoints yet.
- `README.md` — setup, env vars, architecture, phase notes.
- Run locally: `bun run dev` (dev), `bun run build` (production bundle, passes clean).
