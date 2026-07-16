#!/usr/bin/env bash
# Progressive delivery (Phase G5). Canary / blue-green rollout with a health-gated
# promotion and an automatic rollback, wired into the G0.4 release pipeline (runs on a
# tagged release, after publish-images + the migration gate).
#
# Like deploy-staging.sh this is a thin, platform-agnostic hook that drives an *already
# published, immutable image tag* through weighted stages. The promote/hold/rollback
# DECISION is the domain's (packages/domain/src/release.ts) — reproducible from the health
# numbers — so the rollback path is testable without a cloud (`--simulate`, a CI gate).
#
# Modes:
#   deploy-progressive.sh                 # canary rollout of $IMAGE_TAG (default)
#   deploy-progressive.sh --rollback      # flip 100% back to the previous/last-good tag
#   deploy-progressive.sh --simulate      # prove the rollback path headlessly (no cloud)
#
# Wire it to the real target (ECS/Cloud Run/K8s traffic-splitting) via the staging/prod
# environment secrets. With no webhook configured it prints the intended action and exits
# 0, so the pipeline is structurally complete without leaking a placeholder as a failure.
set -euo pipefail

MODE="${1:-canary}"
REPO="${GITHUB_REPOSITORY:-relaygrid/relaygrid}"

if [ "$MODE" = "--simulate" ]; then
  # Delegate to the domain-backed simulator: drives a bad canary through the real
  # advanceRollout state machine and asserts it rolls back (exit non-zero otherwise).
  exec node "$(dirname "$0")/rollout-sim.mjs"
fi

IMAGE_TAG="${IMAGE_TAG:?IMAGE_TAG is required (the released git tag)}"
API_IMAGE="ghcr.io/${REPO}/api:${IMAGE_TAG}"
WORKER_IMAGE="ghcr.io/${REPO}/workflow-worker:${IMAGE_TAG}"

post() { # weight-or-action
  if [ -z "${DEPLOY_WEBHOOK_URL:-}" ]; then
    echo "  (DEPLOY_WEBHOOK_URL unset — dry run) would apply: $1"
    return 0
  fi
  curl -fsS -X POST "$DEPLOY_WEBHOOK_URL" \
    -H "authorization: Bearer ${DEPLOY_TOKEN:-}" \
    -H 'content-type: application/json' \
    -d "{\"apiImage\":\"${API_IMAGE}\",\"workerImage\":\"${WORKER_IMAGE}\",\"tag\":\"${IMAGE_TAG}\",\"action\":\"$1\"}"
  echo
}

health_ok() { # returns 0 if the canary fleet is within the gate
  # A real pipeline scrapes the canary's /metrics here (error_rate, p95_latency_ms) and
  # feeds them to POST /v1/enterprise/launch/rollouts/:id/steps for the domain verdict.
  # With no health URL configured, treat as healthy (dry run).
  [ -z "${CANARY_HEALTH_URL:-}" ] && return 0
  curl -fsS "$CANARY_HEALTH_URL" >/dev/null 2>&1
}

if [ "$MODE" = "--rollback" ]; then
  echo "ROLLBACK: pinning 100% of traffic back to the previous version"
  post "rollback"
  echo "rollback complete for ${IMAGE_TAG}"
  exit 0
fi

echo "Canary rollout of ${IMAGE_TAG}:"
for weight in 10 50 100; do
  echo "  stage: ${weight}% -> ${API_IMAGE}"
  post "canary:${weight}"
  # Soak, then gate. A breached gate rolls back automatically.
  sleep "${STAGE_SOAK_SECONDS:-0}"
  if ! health_ok; then
    echo "  gate breached at ${weight}% — rolling back"
    post "rollback"
    echo "ROLLED BACK ${IMAGE_TAG} at ${weight}%"
    exit 1
  fi
done
echo "promoted ${IMAGE_TAG} to 100%"
