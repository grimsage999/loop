# loop

## Demo Checklist
_drafted by Terese — Gabe to confirm_ (verified 2026-12-25; item set re-cut to the Loop Definition of Done)

- [x] `bun run test` passes (54 tests) and `bun run build` ok
- [x] `loop` service up (HTTP 200 at https://loop-grimmm.zocomputer.io)
- [x] Emulator rules + multiuser tests pass (91/91 on main)
- [x] Security L1–L6 merged, rules deployed, Anonymous provider disabled
- [ ] Reliability: L7–L10 (L37 #11 and L7 #12 merged 12-25; L9 PR #13 Que PASS, unmerged; L8, L10 open)
- [ ] CI live on every PR (L11; no .github/workflows)
- [ ] Core loop: L16 handoff, L17 missed-run, L19 personal layer flag, L29 onboarding
- [ ] L34 Que pilot dry run on the deployed URL passes

## Decision Notes
- **2026-12-12 (D11):** Hide personal layer (lists, Today, reminders, shared lists) behind a feature flag; lead with store handoff ops.
- **2026-12-12:** No real users on loop-0pilot yet — Gabe is the only user (dev/testing). Security tickets L1–L6 are pre-pilot hardening, not incident response.
- **2026-12-12 (D5):** Deploy fixed rules to loop-0pilot after L1–L5 pass Que; no freeze (no real users). L1a confirmed: reopened-run answers overwrite, never delete. Pilot store chosen after L25/L27.
- **2026-12-13 (D12):** First vertical = independent specialty retail, 1–5 stores. Positioning: DiamondMindStudio/backlogs/loop-briefs/positioning.md.
- 2026-12-14 — D13 closed (pricing): free trial until consistent daily usage is measured; price set from that data. L26 parked; L30 metrics now gate pricing.
- 2026-12-25 — D15 A: start pilot discovery calls now (top 3 prospects, discovery script only, pilot-kit.md §3); no setup/demo until entry gate L16/L17/L29/L34 passes.
