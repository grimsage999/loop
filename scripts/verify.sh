#!/usr/bin/env bash
# Loop verification runner. Runs EVERY stage, reports each result, and exits
# non-zero if any required stage failed. A type-check failure (known baseline
# debt) does not suppress the test suites.
set -u
FAILED=0

run_stage() {
  local name="$1"; shift
  echo ""
  echo "=== STAGE: $name ==="
  if "$@"; then
    echo "STAGE RESULT: $name = PASS"
  else
    echo "STAGE RESULT: $name = FAIL (exit $?)"
    FAILED=1
  fi
}

cd "$(dirname "$0")/.."

run_stage "build (production)"            bun run build
run_stage "unit tests"                    bun run test
run_stage "emulator tests (rules+multiuser)" bun run test:emulator
run_stage "type-check (baseline debt known)" bunx tsc --noEmit

echo ""
echo "================ VERIFY SUMMARY ================"
if [ "$FAILED" -eq 0 ]; then
  echo "ALL STAGES PASSED"
  exit 0
else
  echo "ONE OR MORE STAGES FAILED (see per-stage results above)"
  exit 1
fi
