#!/usr/bin/env bash
# End-to-end smoke test for the Phase 0 reference flow against a running API.
# Proves over HTTP: health, auth, RBAC, the full guarded ping flow, idempotency,
# and tenant isolation. Exit non-zero on any failure.
set -euo pipefail

BASE="${BASE_URL:-http://localhost:3000}"
PASS=0
FAIL=0

# base64url-encode a mock bearer token {userId,tenantId,roles}
mint() {
  printf '%s' "$1" | base64 | tr '+/' '-_' | tr -d '='
}
TOKEN_A=$(mint '{"userId":"u1","tenantId":"tenant-a","roles":["dispatcher"]}')
TOKEN_B=$(mint '{"userId":"u2","tenantId":"tenant-b","roles":["dispatcher"]}')
TOKEN_DRIVER=$(mint '{"userId":"u3","tenantId":"tenant-a","roles":["driver"]}')

check() { # name expected actual
  if [ "$2" = "$3" ]; then
    echo "  ok    $1 ($3)"; PASS=$((PASS + 1))
  else
    echo "  FAIL  $1 (expected $2, got $3)"; FAIL=$((FAIL + 1))
  fi
}

status() { # method path token [body] [extra-header]
  local method="$1" path="$2" token="$3" body="${4:-}" extra="${5:-}"
  local args=(-s -o /dev/null -w '%{http_code}' -X "$method" "$BASE$path")
  [ -n "$token" ] && args+=(-H "authorization: Bearer $token")
  [ -n "$extra" ] && args+=(-H "$extra")
  if [ -n "$body" ]; then args+=(-H 'content-type: application/json' -d "$body"); fi
  curl "${args[@]}"
}

echo "Phase 0 smoke test -> $BASE"

check "health is public"            "200" "$(status GET /health '')"
check "unauthenticated create -> 401" "401" "$(status POST /v1/ping '' '{"message":"hi"}')"
check "driver lacks ping:create -> 403" "403" "$(status POST /v1/ping "$TOKEN_DRIVER" '{"message":"hi"}')"
check "invalid body -> 400"         "400" "$(status POST /v1/ping "$TOKEN_A" '{"message":""}')"

# Full flow: create a ping as tenant-a.
CREATE=$(curl -s -X POST "$BASE/v1/ping" \
  -H "authorization: Bearer $TOKEN_A" -H 'content-type: application/json' \
  -H 'idempotency-key: smoke-key-1' -d '{"message":"cover load 42"}')
echo "  create response: $CREATE"
PING_ID=$(printf '%s' "$CREATE" | sed -n 's/.*"pingId":"\([^"]*\)".*/\1/p')
check "create returned a pingId"    "yes" "$([ -n "$PING_ID" ] && echo yes || echo no)"

# Read it back within the tenant.
check "owner can read the ping"     "200" "$(status GET "/v1/ping/$PING_ID" "$TOKEN_A")"

# Idempotency: same key replays, no new resource.
REPLAY=$(curl -s -X POST "$BASE/v1/ping" \
  -H "authorization: Bearer $TOKEN_A" -H 'content-type: application/json' \
  -H 'idempotency-key: smoke-key-1' -d '{"message":"cover load 42"}')
REPLAYED=$(printf '%s' "$REPLAY" | sed -n 's/.*"replayed":\([a-z]*\).*/\1/p')
check "replayed flag is true"       "true" "$REPLAYED"

# Tenant isolation: tenant-b cannot read tenant-a's ping.
check "cross-tenant read -> 404"    "404" "$(status GET "/v1/ping/$PING_ID" "$TOKEN_B")"
# Tenant isolation: header/token mismatch rejected.
check "x-tenant-id mismatch -> 403" "403" "$(status GET "/v1/ping/$PING_ID" "$TOKEN_A" '' 'x-tenant-id: tenant-b')"

echo "-------------------------------------------"
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
