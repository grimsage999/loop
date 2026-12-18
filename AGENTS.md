# loop

## Demo Checklist
_drafted by Terese — Gabe to confirm_ (verified 2026-12-11)

- [x] `bun run test` passes (36 tests)
- [x] `loop` service up (HTTP 200)
- [x] Batch A review fixes merged to main (#2)
- [ ] Batch B merged to main (PR #3 open, no Que verdict)
- [ ] Emulator rules + multiuser tests pass (not run this week)
- [ ] Firestore rules deployed or emulator-only decision made (D5)
- [ ] Que verdict on PR #3

## Decision Notes
- **2026-12-12 (D11):** Hide personal layer (lists, Today, reminders, shared lists) behind a feature flag; lead with store handoff ops.
- **2026-12-12:** No real users on loop-0pilot yet — Gabe is the only user (dev/testing). Security tickets L1–L6 are pre-pilot hardening, not incident response.
- **2026-12-12 (D5):** Deploy fixed rules to loop-0pilot after L1–L5 pass Que; no freeze (no real users). L1a confirmed: reopened-run answers overwrite, never delete. Pilot store chosen after L25/L27.
- **2026-12-13 (D12):** First vertical = independent specialty retail, 1–5 stores. Positioning: DiamondMindStudio/backlogs/loop-briefs/positioning.md.
- 2026-12-14 — D13 closed (pricing): free trial until consistent daily usage is measured; price set from that data. L26 parked; L30 metrics now gate pricing.
