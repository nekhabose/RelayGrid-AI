#!/usr/bin/env bash
# Staging deploy hook (Workstream G0.4). Invoked by the CI deploy-staging job only
# on a tagged release, AFTER the migration gate (`pnpm db:migrate`) has succeeded.
#
# This is intentionally a thin, platform-agnostic hook: it triggers a rollout of
# the already-published, immutable image tags. Wire it to the real target
# (Terraform-managed ECS/Cloud Run/K8s) by setting the STAGING_* secrets in the
# repo's `staging` environment. With no webhook configured it prints the intended
# action and exits successfully, so the pipeline is structurally complete without
# leaking a placeholder as a failure.
set -euo pipefail

IMAGE_TAG="${IMAGE_TAG:?IMAGE_TAG is required (the released git tag)}"
REPO="${GITHUB_REPOSITORY:-relaygrid/relaygrid}"
API_IMAGE="ghcr.io/${REPO}/api:${IMAGE_TAG}"
WORKER_IMAGE="ghcr.io/${REPO}/workflow-worker:${IMAGE_TAG}"

echo "Deploying to staging:"
echo "  api    = ${API_IMAGE}"
echo "  worker = ${WORKER_IMAGE}"

if [ -z "${DEPLOY_WEBHOOK_URL:-}" ]; then
  echo "DEPLOY_WEBHOOK_URL not set — skipping rollout (configure the staging environment secret to enable)."
  exit 0
fi

curl -fsS -X POST "$DEPLOY_WEBHOOK_URL" \
  -H "authorization: Bearer ${DEPLOY_TOKEN:-}" \
  -H 'content-type: application/json' \
  -d "{\"apiImage\":\"${API_IMAGE}\",\"workerImage\":\"${WORKER_IMAGE}\",\"tag\":\"${IMAGE_TAG}\"}"

echo "staging rollout triggered for ${IMAGE_TAG}"
