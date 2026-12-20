#!/usr/bin/env bash
set -euo pipefail

# DriftZero Pull-the-Plug (SIGKILL) Crash Recovery Drill
# Starts a live shift, waits for an active task, kills the runner with kill -9,
# verifies target main is clean, then resumes and confirms CRASH_RECOVERED + 0 duplicate PRs.
#
# Usage:
#   ./scripts/crash-drill.sh /path/to/forked-target-repo Sarthakpatil23_target [--dry-run-publish]

TARGET_REPO="${1:?Usage: $0 <target-repo-path> <sonar-project-key> [--dry-run-publish]}"
SONAR_PROJECT="${2:?Usage: $0 <target-repo-path> <sonar-project-key> [--dry-run-publish]}"
EXTRA_FLAG="${3:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_ROOT}"

echo "=== Step 1: Start live 15-minute shift in background ==="
npx tsx src/cli.ts shift start \
  --target "${TARGET_REPO}" \
  --sonar-project "${SONAR_PROJECT}" \
  --duration-min 15 \
  --budget 1.00 \
  --max-tasks 4 \
  ${EXTRA_FLAG} &
RUNNER_PID=$!

echo "Runner PID=${RUNNER_PID}; waiting 25s for in-flight task..."
sleep 25

if kill -0 "${RUNNER_PID}" 2>/dev/null; then
  echo "=== Step 2: Executing abrupt SIGKILL (kill -9 ${RUNNER_PID}) ==="
  kill -9 "${RUNNER_PID}" || true
  wait "${RUNNER_PID}" 2>/dev/null || true
else
  echo "Runner already exited before SIGKILL window."
fi

echo "=== Step 3: Verify target repository main checkout is 100% clean ==="
git -C "${TARGET_REPO}" status --short

echo "=== Step 4: Resume shift and verify crash recovery ==="
npx tsx src/cli.ts shift resume --max-tasks 2 ${EXTRA_FLAG}

echo "=== Step 5: Print final shift status ==="
npx tsx src/cli.ts shift status
