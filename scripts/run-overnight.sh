#!/usr/bin/env bash
set -euo pipefail

# DriftZero 6+ Hour Unattended Overnight Runner
# Wraps the Omega + Tirion shift inside systemd-inhibit so Linux never auto-suspends mid-shift.
#
# Usage:
#   ./scripts/run-overnight.sh /path/to/forked-target-repo Sarthakpatil23_target [duration_min=375] [budget_usd=5.00]

TARGET_REPO="${1:?Usage: $0 <target-repo-path> <sonar-project-key> [duration-min] [budget-usd]}"
SONAR_PROJECT="${2:?Usage: $0 <target-repo-path> <sonar-project-key> [duration-min] [budget-usd]}"
DURATION_MIN="${3:-375}"
BUDGET_USD="${4:-5.00}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${PROJECT_ROOT}"

echo "=== DriftZero Pre-Flight Doctor ==="
npx tsx src/cli.ts doctor

echo "=== Launching 6+ Hour Overnight Shift (duration=${DURATION_MIN}m, budget=\$${BUDGET_USD}) ==="
if command -v systemd-inhibit >/dev/null 2>&1; then
  exec systemd-inhibit \
    --what=sleep:idle \
    --who="DriftZero" \
    --why="WeMakeDevs Night Shift 2026 — 6+ hour autonomous repo maintenance shift" \
    npx tsx src/cli.ts shift start \
      --target "${TARGET_REPO}" \
      --sonar-project "${SONAR_PROJECT}" \
      --duration-min "${DURATION_MIN}" \
      --budget "${BUDGET_USD}"
else
  exec npx tsx src/cli.ts shift start \
    --target "${TARGET_REPO}" \
    --sonar-project "${SONAR_PROJECT}" \
    --duration-min "${DURATION_MIN}" \
    --budget "${BUDGET_USD}"
fi
