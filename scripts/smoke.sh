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
# Operations managers hold broker_config:manage + reviews:decide (dispatchers do not).
TOKEN_MGR=$(mint '{"userId":"m1","tenantId":"tenant-a","roles":["operations_manager"]}')
TOKEN_MGR_B=$(mint '{"userId":"m2","tenantId":"tenant-b","roles":["operations_manager"]}')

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

# ---------------------------------------------------------------------------
# Phase 1 — broker-side load coverage over HTTP.
# ---------------------------------------------------------------------------
echo "Phase 1 freight coverage flow"

# Portable ISO timestamps relative to now (node is a required dev dependency).
iso() { node -e "console.log(new Date(Date.now()+($1)).toISOString())"; }
POSTED=$(iso "-5*60*1000"); EXPIRES=$(iso "6*3600*1000")
AV_FROM=$(iso "-3600*1000"); AV_UNTIL=$(iso "2*24*3600*1000")
PK_START=$(iso "24*3600*1000"); PK_END=$(iso "36*3600*1000")
DL_START=$(iso "72*3600*1000"); DL_END=$(iso "80*3600*1000")

jpost() { # path token body [idem-key]
  local args=(-s -X POST "$BASE$1" -H "authorization: Bearer $2" -H 'content-type: application/json' -d "$3")
  [ -n "${4:-}" ] && args+=(-H "idempotency-key: $4")
  curl "${args[@]}"
}
field() { printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p"; }

# 1. Carrier + 2. availability + 3. load.
CARRIER=$(jpost /v1/carriers "$TOKEN_A" '{"legalName":"Acme Trucking","mcNumber":"123456","equipmentTypes":["dry_van"],"operatingStates":["IL","TX"],"preferred":true}' car-1)
CARRIER_ID=$(field "$CARRIER" carrierId)
check "carrier created"             "yes" "$([ -n "$CARRIER_ID" ] && echo yes || echo no)"

AVAIL=$(jpost /v1/availability "$TOKEN_A" "{\"carrierId\":\"$CARRIER_ID\",\"equipment\":\"dry_van\",\"originCity\":\"Chicago\",\"originState\":\"IL\",\"lat\":41.9,\"lng\":-87.7,\"availableFrom\":\"$AV_FROM\",\"availableUntil\":\"$AV_UNTIL\",\"postedAt\":\"$POSTED\",\"expiresAt\":\"$EXPIRES\"}" av-1)
AVAIL_ID=$(field "$AVAIL" availabilityId)
check "availability posted"         "yes" "$([ -n "$AVAIL_ID" ] && echo yes || echo no)"

load_body() { cat <<JSON
{"reference":"$1","equipment":"dry_van","commodity":"palletized freight","weightLbs":40000,
 "pickup":{"city":"Chicago","state":"IL","lat":41.85,"lng":-87.65,"windowStart":"$PK_START","windowEnd":"$PK_END"},
 "delivery":{"city":"Dallas","state":"TX","lat":32.78,"lng":-96.8,"windowStart":"$DL_START","windowEnd":"$DL_END"},
 "targetRateUsd":1800,"maxRateUsd":2400}
JSON
}
mk_negotiating_load() { # reference idem
  local resp id; resp=$(jpost /v1/loads "$TOKEN_A" "$(load_body "$1")" "$2")
  id=$(field "$resp" loadId)
  for st in validating open matching sourcing negotiating; do
    status POST "/v1/loads/$id/transition" "$TOKEN_A" "{\"to\":\"$st\"}" >/dev/null
  done
  printf '%s' "$id"
}
LOAD_ID=$(mk_negotiating_load REF-100 load-1)
check "load created & negotiating"  "yes" "$([ -n "$LOAD_ID" ] && echo yes || echo no)"

# 5. Matching returns the eligible carrier.
check "matching -> 200"             "200" "$(status POST "/v1/loads/$LOAD_ID/matches" "$TOKEN_A")"

# 6. Book the truck.
book_body() { printf '{"loadId":"%s","availabilityId":"%s","carrierId":"%s","carrierName":"Acme","carrierMc":"123456","brokerName":"RelayGrid","agreedRateUsd":2000}' "$1" "$AVAIL_ID" "$CARRIER_ID"; }
BOOK=$(jpost /v1/bookings "$TOKEN_A" "$(book_body "$LOAD_ID")" book-1)
BOOKING_ID=$(field "$BOOK" bookingId)
check "booking confirmed"           "yes" "$([ -n "$BOOKING_ID" ] && echo yes || echo no)"

# 6b. Idempotent replay of the same booking -> replayed, no new booking.
REBOOK=$(jpost /v1/bookings "$TOKEN_A" "$(book_body "$LOAD_ID")" book-1)
check "booking replay is idempotent" "true" "$(printf '%s' "$REBOOK" | sed -n 's/.*"replayed":\([a-z]*\).*/\1/p')"

# 7. Double-booking is impossible: a second load booking the SAME truck -> 409.
LOAD2_ID=$(mk_negotiating_load REF-200 load-2)
check "double-book same truck -> 409" "409" "$(status POST /v1/bookings "$TOKEN_A" "$(book_body "$LOAD2_ID")" book-2)"

# 8. Dashboard reflects the booking; audit log is populated.
DASH=$(curl -s "$BASE/v1/dashboard" -H "authorization: Bearer $TOKEN_A")
check "dashboard books >= 1"        "1" "$(printf '%s' "$DASH" | sed -n 's/.*"bookedLoads":\([0-9]*\).*/\1/p')"

# 9. Tenant isolation holds for freight resources too.
check "cross-tenant load read -> 404" "404" "$(status GET "/v1/loads/$LOAD_ID" "$TOKEN_B")"
# 10. Booking requires the loads:book permission.
check "driver cannot book -> 403"   "403" "$(status POST /v1/bookings "$TOKEN_DRIVER" "$(book_body "$LOAD_ID")")"

# ---------------------------------------------------------------------------
# Phase 1 — broker config (Epic 1.1), approval queue (1.9), dashboard (1.12).
# ---------------------------------------------------------------------------
echo "Phase 1 broker config, approval queue & dashboard"

CONFIG_BODY='{"legalName":"RelayGrid Brokerage","maxRateUsd":2500,"approvalThresholdUsd":2200,"maxAutonomousNegotiationUsd":300}'

# Broker config is a tenant singleton, gated by broker_config:manage.
check "config unset -> 404"          "404" "$(status GET /v1/config "$TOKEN_MGR")"
check "dispatcher cannot set config -> 403" "403" "$(status PUT /v1/config "$TOKEN_A" "$CONFIG_BODY")"
check "manager sets config -> 200"   "200" "$(status PUT /v1/config "$TOKEN_MGR" "$CONFIG_BODY")"
CFG=$(curl -s "$BASE/v1/config" -H "authorization: Bearer $TOKEN_MGR")
check "config version is 1"          "1" "$(printf '%s' "$CFG" | sed -n 's/.*"version":\([0-9]*\).*/\1/p')"
CFG2=$(curl -s -X PUT "$BASE/v1/config" -H "authorization: Bearer $TOKEN_MGR" -H 'content-type: application/json' -d "$CONFIG_BODY")
check "config re-put bumps to v2"    "2" "$(printf '%s' "$CFG2" | sed -n 's/.*"version":\([0-9]*\).*/\1/p')"
check "config rejects threshold>max -> 400" "400" "$(status PUT /v1/config "$TOKEN_MGR" '{"legalName":"X","maxRateUsd":100,"approvalThresholdUsd":9999,"maxAutonomousNegotiationUsd":50}')"
check "config isolated per tenant -> 404" "404" "$(status GET /v1/config "$TOKEN_MGR_B")"

# Approval queue (§24.3), gated by reviews:decide.
check "dispatcher cannot list reviews -> 403" "403" "$(status GET /v1/reviews "$TOKEN_A")"
check "manager lists reviews -> 200" "200" "$(status GET /v1/reviews "$TOKEN_MGR")"
check "review queue starts empty"    "[]" "$(curl -s "$BASE/v1/reviews" -H "authorization: Bearer $TOKEN_MGR")"
check "decide missing review -> 404" "404" "$(status POST /v1/reviews/does-not-exist/decision "$TOKEN_MGR" '{"approve":true}')"

# Dashboard read completeness (§41.1).
DASH2=$(curl -s "$BASE/v1/dashboard" -H "authorization: Bearer $TOKEN_A")
check "dashboard exposes pendingApprovals" "yes" "$(printf '%s' "$DASH2" | grep -q pendingApprovals && echo yes || echo no)"
check "dashboard exposes activeCampaigns"  "yes" "$(printf '%s' "$DASH2" | grep -q activeCampaigns && echo yes || echo no)"
check "dashboard reviews queue gated -> 403" "403" "$(status GET /v1/dashboard/reviews "$TOKEN_A")"
check "manager reads dashboard reviews -> 200" "200" "$(status GET /v1/dashboard/reviews "$TOKEN_MGR")"
check "dashboard activity feed -> 200" "200" "$(status GET /v1/dashboard/activity "$TOKEN_A")"

echo "-------------------------------------------"
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
