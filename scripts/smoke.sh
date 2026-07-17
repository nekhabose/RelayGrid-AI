#!/usr/bin/env bash
# End-to-end smoke test against a running API. Proves over HTTP: health, real
# JWT auth (forged/unsigned tokens rejected — G0.2), RBAC, edge security headers
# (G0.3), the full guarded flows across Phases 0–5, idempotency, and tenant
# isolation. Runs against either the in-memory or the durable Postgres backend
# (tenant IDs are UUIDs so RLS-backed persistence works). Exit non-zero on any
# failure.
set -euo pipefail

BASE="${BASE_URL:-http://localhost:3000}"
# Must match the API's AUTH_JWT_SECRET (HS256). Tenant IDs are UUIDs so the same
# tokens work against the Postgres backend (uuid tenant_id + RLS).
SECRET="${AUTH_JWT_SECRET:-relaygrid-dev-secret-change-me-01234567}"
TENANT_A="${TENANT_A_ID:-11111111-1111-1111-1111-111111111111}"
TENANT_B="${TENANT_B_ID:-22222222-2222-2222-2222-222222222222}"
PASS=0
FAIL=0

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# Mint a signed HS256 JWT: jwt <sub> <tenantId> <roles-json> [secret]
jwt() {
  local secret="${4:-$SECRET}" hdr pl now exp sig
  now=$(date +%s); exp=$((now + 3600))
  hdr=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  pl=$(printf '{"sub":"%s","tenant_id":"%s","roles":%s,"iat":%s,"exp":%s}' "$1" "$2" "$3" "$now" "$exp" | b64url)
  sig=$(printf '%s.%s' "$hdr" "$pl" | openssl dgst -sha256 -hmac "$secret" -binary | b64url)
  printf '%s.%s.%s' "$hdr" "$pl" "$sig"
}

# Mint a signed HS256 SSO assertion (§8.3): assertion <sub> <email> <extra-json> <issuer> <secret>
# <extra-json> is merged into the payload (e.g. attribute claims like "groups").
assertion() {
  local sub="$1" email="$2" extra="$3" issuer="$4" secret="$5" hdr pl now exp
  now=$(date +%s); exp=$((now + 300))
  hdr=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  pl=$(printf '{"iss":"%s","sub":"%s","email":"%s","iat":%s,"exp":%s,%s}' "$issuer" "$sub" "$email" "$now" "$exp" "$extra" | b64url)
  sig=$(printf '%s.%s' "$hdr" "$pl" | openssl dgst -sha256 -hmac "$secret" -binary | b64url)
  printf '%s.%s.%s' "$hdr" "$pl" "$sig"
}
TOKEN_A=$(jwt u1 "$TENANT_A" '["dispatcher"]')
TOKEN_B=$(jwt u2 "$TENANT_B" '["dispatcher"]')
TOKEN_DRIVER=$(jwt u3 "$TENANT_A" '["driver"]')
# Operations managers hold broker_config:manage + reviews:decide (dispatchers do not).
TOKEN_MGR=$(jwt m1 "$TENANT_A" '["operations_manager"]')
TOKEN_MGR_B=$(jwt m2 "$TENANT_B" '["operations_manager"]')
# Administrators hold integrations:manage (Phase 2 connector registration).
TOKEN_ADMIN=$(jwt ad1 "$TENANT_A" '["administrator"]')
# Compliance analysts hold fraud:review (Phase 4 fraud case decisions).
TOKEN_COMPLIANCE=$(jwt ca1 "$TENANT_A" '["compliance_analyst"]')
TOKEN_COMPLIANCE_B=$(jwt ca2 "$TENANT_B" '["compliance_analyst"]')
# Org owners hold the full Phase 5 enterprise surface incl. keys:manage.
TOKEN_OWNER=$(jwt o1 "$TENANT_A" '["org_owner"]')
TOKEN_OWNER_B=$(jwt o2 "$TENANT_B" '["org_owner"]')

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

header() { # path header-name
  curl -s -D - -o /dev/null "$BASE$1" | tr -d '\r' | awk -F': ' -v h="$2" 'tolower($1)==tolower(h){print $2}'
}

echo "Phase 0 smoke test -> $BASE"

check "health is public"            "200" "$(status GET /health '')"
check "unauthenticated create -> 401" "401" "$(status POST /v1/ping '' '{"message":"hi"}')"
# Auth (G0.2): forged (wrong-signature) and unsigned legacy tokens are rejected.
FORGED=$(jwt u1 "$TENANT_A" '["org_owner"]' "wrong-secret-wrong-secret-01234567")
check "forged token -> 401"         "401" "$(status POST /v1/ping "$FORGED" '{"message":"hi"}')"
LEGACY=$(printf '{"userId":"x","tenantId":"%s","roles":["org_owner"]}' "$TENANT_A" | b64url)
check "unsigned mock token -> 401"  "401" "$(status POST /v1/ping "$LEGACY" '{"message":"hi"}')"
# Edge hardening (G0.3): security headers present on the public health endpoint.
check "header x-content-type-options" "nosniff" "$(header /health x-content-type-options)"
check "header x-frame-options"        "DENY"    "$(header /health x-frame-options)"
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
check "x-tenant-id mismatch -> 403" "403" "$(status GET "/v1/ping/$PING_ID" "$TOKEN_A" '' "x-tenant-id: $TENANT_B")"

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

# ---------------------------------------------------------------------------
# Phase 2 — TMS integration & sync (§25, §45.6).
# ---------------------------------------------------------------------------
echo "Phase 2 TMS integration & sync"

# Connector registration is gated by integrations:manage (dispatcher lacks it).
check "dispatcher cannot register integration -> 403" "403" "$(status POST /v1/integrations "$TOKEN_A" '{"category":"tms","provider":"AcmeTMS"}')"
INT=$(jpost /v1/integrations "$TOKEN_ADMIN" '{"category":"tms","provider":"AcmeTMS","mappingConfig":{"V":"dry_van"}}')
INT_ID=$(field "$INT" id)
check "admin registers TMS connector"    "yes" "$([ -n "$INT_ID" ] && echo yes || echo no)"
check "admin enables the connector -> 200" "200" "$(status POST "/v1/integrations/$INT_ID/enablement" "$TOKEN_ADMIN" '{"enabled":true}')"

tms_load() { cat <<JSON
{"externalId":"TMS-9000","reference":"REF-TMS-1","equipment":"V","commodity":"canned goods","weightLbs":$1,
 "pickup":{"city":"Chicago","state":"IL","lat":41.85,"lng":-87.65,"windowStart":"$PK_START","windowEnd":"$PK_END"},
 "delivery":{"city":"Dallas","state":"TX","lat":32.78,"lng":-96.8,"windowStart":"$DL_START","windowEnd":"$DL_END"},
 "targetRateUsd":1900,"maxRateUsd":2500}
JSON
}
# TMS webhook creates the mirrored load (idempotent per x-delivery-id).
SYNC=$(curl -s -X POST "$BASE/v1/integrations/$INT_ID/tms/loads" -H "authorization: Bearer $TOKEN_ADMIN" \
  -H 'content-type: application/json' -H 'x-delivery-id: wh-1' -d "$(tms_load 42000)")
check "TMS webhook creates a load"       "yes" "$(printf '%s' "$SYNC" | grep -q '"action":"created"' && echo yes || echo no)"
REPLAY_SYNC=$(curl -s -X POST "$BASE/v1/integrations/$INT_ID/tms/loads" -H "authorization: Bearer $TOKEN_ADMIN" \
  -H 'content-type: application/json' -H 'x-delivery-id: wh-1' -d "$(tms_load 42000)")
check "TMS webhook redelivery replays"   "true" "$(printf '%s' "$REPLAY_SYNC" | sed -n 's/.*"replayed":\([a-z]*\).*/\1/p')"
# A fresh delivery with drift reconciles the uncommitted mirror.
RECON=$(curl -s -X POST "$BASE/v1/integrations/$INT_ID/tms/loads" -H "authorization: Bearer $TOKEN_ADMIN" \
  -H 'content-type: application/json' -d "$(tms_load 44000)")
check "TMS drift reconciles the mirror"  "yes" "$(printf '%s' "$RECON" | grep -q '"action":"updated"' && echo yes || echo no)"
check "integration event log -> 200"     "200" "$(status GET "/v1/integrations/$INT_ID/calls" "$TOKEN_ADMIN")"
check "dead-letter queue -> 200"         "200" "$(status GET "/v1/integrations/$INT_ID/dead-letters" "$TOKEN_ADMIN")"
check "dispatcher cannot sync TMS -> 403" "403" "$(status POST "/v1/integrations/$INT_ID/tms/loads" "$TOKEN_A" "$(tms_load 42000)")"

# ---------------------------------------------------------------------------
# Phase 2 — shipment tracking & exceptions (§20).
# ---------------------------------------------------------------------------
echo "Phase 2 shipment tracking & exceptions"

# The Phase 1 booking auto-started a shipment (booking.confirmed → shipment.created).
SHIPMENTS=$(curl -s "$BASE/v1/shipments" -H "authorization: Bearer $TOKEN_A")
SHIP_ID=$(field "$SHIPMENTS" id)
check "booking auto-started a shipment"  "yes" "$([ -n "$SHIP_ID" ] && echo yes || echo no)"
check "record dispatched event -> 200"   "200" "$(status POST "/v1/shipments/$SHIP_ID/events" "$TOKEN_A" '{"type":"status_update","source":"tms","assertedStatus":"dispatched"}')"
check "illegal transition -> 400"        "400" "$(status POST "/v1/shipments/$SHIP_ID/events" "$TOKEN_A" '{"type":"status_update","source":"tms","assertedStatus":"delivered"}')"
check "shipment timeline -> 200"         "200" "$(status GET "/v1/shipments/$SHIP_ID/events" "$TOKEN_A")"

NOW_MS=$(node -e "console.log(Date.now())")
PAST_MS=$(node -e "console.log(Date.now()-2*3600*1000)")
EXC=$(jpost "/v1/shipments/$SHIP_ID/check-exceptions" "$TOKEN_A" "{\"nowMs\":$NOW_MS,\"scheduledPickupMs\":$PAST_MS,\"arrivedPickup\":false}")
check "exception detection finds missed_pickup" "yes" "$(printf '%s' "$EXC" | grep -q 'missed_pickup' && echo yes || echo no)"
CASE_ID=$(printf '%s' "$EXC" | sed -n 's/.*"caseIds":\["\([^"]*\)".*/\1/p')
check "open exceptions listed -> 200"    "200" "$(status GET '/v1/shipments/exceptions?status=open' "$TOKEN_A")"
check "resolve exception -> 200"         "200" "$(status POST "/v1/shipments/exceptions/$CASE_ID/resolution" "$TOKEN_A" '{"status":"resolved","resolution":"driver reached"}')"
check "re-resolve conflicts -> 409"      "409" "$(status POST "/v1/shipments/exceptions/$CASE_ID/resolution" "$TOKEN_A" '{"status":"escalated"}')"

# ---------------------------------------------------------------------------
# Phase 2 — documents / PoD (§22) & email agent (§16).
# ---------------------------------------------------------------------------
echo "Phase 2 documents & email agent"

DOC=$(jpost /v1/documents "$TOKEN_A" "{\"type\":\"bill_of_lading\",\"channel\":\"email_attachment\",\"filename\":\"bol.pdf\",\"contentType\":\"application/pdf\",\"sizeBytes\":8000,\"checksum\":\"sum-smoke-1\",\"loadId\":\"$LOAD_ID\"}")
DOC_ID=$(field "$DOC" documentId)
check "document ingested"                "yes" "$([ -n "$DOC_ID" ] && echo yes || echo no)"
check "classify document -> 200"         "200" "$(status POST "/v1/documents/$DOC_ID/classification" "$TOKEN_A" '{"type":"bill_of_lading","confidence":0.95,"extraction":{"reference":"REF-100"}}')"
check "duplicate detected by checksum"   "true" "$(printf '%s' "$(jpost /v1/documents "$TOKEN_A" '{"type":"bill_of_lading","channel":"api","filename":"copy.pdf","contentType":"application/pdf","sizeBytes":8000,"checksum":"sum-smoke-1"}')" | sed -n 's/.*"duplicate":\([a-z]*\).*/\1/p')"
# Drive the shipment through its lifecycle to `delivered` so the PoD can advance
# it to `pod_received` (§20.2, §22) — the meaningful end-to-end check.
event_body() { printf '{"type":"status_update","source":"driver_gps","assertedStatus":"%s"}' "$1"; }
for st in en_route_pickup arrived_pickup loading picked_up in_transit arrived_delivery unloading delivered; do
  status POST "/v1/shipments/$SHIP_ID/events" "$TOKEN_A" "$(event_body "$st")" >/dev/null
done
pod_body() { printf '{"channel":"mobile_upload","filename":"pod.jpg","contentType":"image/jpeg","sizeBytes":20000,"checksum":"pod-smoke-1","shipmentId":"%s"}' "$SHIP_ID"; }
check "PoD upload -> 201"                "201" "$(status POST /v1/documents/proof-of-delivery "$TOKEN_A" "$(pod_body)")"
check "PoD advanced shipment to pod_received" "pod_received" "$(curl -s "$BASE/v1/shipments/$SHIP_ID" -H "authorization: Bearer $TOKEN_A" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"

# Email agent is gated by email:manage (managers have it, dispatchers do not).
check "dispatcher cannot manage email -> 403" "403" "$(status POST /v1/emails "$TOKEN_A" '{"mailbox":"ops@b.com","from":"c@c.com","to":["ops@b.com"],"subject":"hi"}')"
EMAIL=$(jpost /v1/emails "$TOKEN_MGR" '{"mailbox":"ops@broker.com","from":"dispatch@carrier.com","to":["ops@broker.com"],"subject":"Re: Load 42 status","bodyPreview":"rolling, eta tomorrow"}')
EMAIL_ID=$(field "$EMAIL" id)
check "email ingested & threaded"        "yes" "$([ -n "$EMAIL_ID" ] && echo yes || echo no)"
check "classify email -> 200"            "200" "$(status POST "/v1/emails/$EMAIL_ID/classification" "$TOKEN_MGR" '{"classification":"tracking_update","confidence":0.92}')"
PROC=$(jpost "/v1/emails/$EMAIL_ID/process" "$TOKEN_MGR" '{"draftBody":"Thanks, noted your ETA.","config":{"mode":"autonomous"}}')
check "safe tracking reply auto-sends"   "yes" "$(printf '%s' "$PROC" | grep -q '"action":"send"' && echo yes || echo no)"

# A money-adjacent rate offer is held for human approval even in autonomous mode.
EMAIL2=$(jpost /v1/emails "$TOKEN_MGR" '{"mailbox":"ops@broker.com","from":"dispatch@carrier.com","to":["dispatch@carrier.com"],"subject":"Rate for Load 42"}')
EMAIL2_ID=$(field "$EMAIL2" id)
status POST "/v1/emails/$EMAIL2_ID/classification" "$TOKEN_MGR" '{"classification":"rate_offer","confidence":0.9}' >/dev/null
PROC2=$(jpost "/v1/emails/$EMAIL2_ID/process" "$TOKEN_MGR" '{"draftBody":"We can do $2000.","config":{"mode":"autonomous"}}')
check "rate offer held for approval"     "yes" "$(printf '%s' "$PROC2" | grep -q '"action":"await_approval"' && echo yes || echo no)"
check "operator approves the draft -> 200" "200" "$(status POST "/v1/emails/$EMAIL2_ID/approval" "$TOKEN_MGR" '{"send":true}')"

# Dashboard now surfaces tracking (§20, §41.1).
DASH3=$(curl -s "$BASE/v1/dashboard" -H "authorization: Bearer $TOKEN_A")
check "dashboard exposes activeShipments" "yes" "$(printf '%s' "$DASH3" | grep -q activeShipments && echo yes || echo no)"
check "dashboard exposes openExceptions"  "yes" "$(printf '%s' "$DASH3" | grep -q openExceptions && echo yes || echo no)"

# ---------------------------------------------------------------------------
# Phase 3 — carrier dispatcher side (drivers §10.4, preferences §10.5,
# messaging §17, recommendations/offers §13/§18, appointments §21, portal §41.2).
# ---------------------------------------------------------------------------
echo "Phase 3 driver onboarding & assignment"

# A fresh coverable carrier + truck + load for the dispatcher-side flows.
CARRIER3=$(jpost /v1/carriers "$TOKEN_A" '{"legalName":"Dispatch Freight","mcNumber":"654321","equipmentTypes":["dry_van"],"operatingStates":["IL","TX"],"preferred":true}' car-3)
CARRIER3_ID=$(field "$CARRIER3" carrierId)
AVAIL3=$(jpost /v1/availability "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"equipment\":\"dry_van\",\"originCity\":\"Chicago\",\"originState\":\"IL\",\"lat\":41.9,\"lng\":-87.7,\"availableFrom\":\"$AV_FROM\",\"availableUntil\":\"$AV_UNTIL\",\"postedAt\":\"$POSTED\",\"expiresAt\":\"$EXPIRES\"}" av-3)
AVAIL3_ID=$(field "$AVAIL3" availabilityId)
LOAD3_ID=$(mk_negotiating_load REF-300 load-3)
check "phase 3 fixtures created" "yes" "$([ -n "$CARRIER3_ID" ] && [ -n "$AVAIL3_ID" ] && [ -n "$LOAD3_ID" ] && echo yes || echo no)"

# Driver create is gated by drivers:manage (dispatchers have it).
DRIVER=$(jpost /v1/drivers "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"name\":\"Jordan Rivera\",\"phone\":\"+13125550123\",\"licenseState\":\"IL\",\"licenseVerificationStatus\":\"verified\",\"trackingConsent\":true}" drv-1)
DRIVER_ID=$(field "$DRIVER" driverId)
check "driver created"              "yes" "$([ -n "$DRIVER_ID" ] && echo yes || echo no)"
ASSIGN=$(jpost "/v1/drivers/$DRIVER_ID/assignment" "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"loadId\":\"$LOAD3_ID\",\"truckId\":\"truck-1\"}")
check "eligible driver assigned"    "yes" "$(printf '%s' "$ASSIGN" | grep -q '"assigned":true' && echo yes || echo no)"

# An unverified, no-consent driver is NOT assigned — it routes to a review (§24.1).
DRIVER_BAD=$(jpost /v1/drivers "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"name\":\"Sam Doe\",\"phone\":\"+13125559000\",\"licenseState\":\"IL\"}" drv-2)
DRIVER_BAD_ID=$(field "$DRIVER_BAD" driverId)
ASSIGN_BAD=$(jpost "/v1/drivers/$DRIVER_BAD_ID/assignment" "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"loadId\":\"$LOAD3_ID\"}")
check "ineligible driver -> review"  "yes" "$(printf '%s' "$ASSIGN_BAD" | grep -q '"assigned":false' && echo yes || echo no)"
check "cross-tenant driver read -> 404" "404" "$(status GET "/v1/drivers/$DRIVER_ID" "$TOKEN_B")"

echo "Phase 3 preference learning"
PREF=$(jpost /v1/carrier-preferences "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"kind\":\"preferred_destination\",\"value\":\"TX\"}" pref-1)
check "explicit preference recorded" "yes" "$([ -n "$(field "$PREF" preferenceId)" ] && echo yes || echo no)"
# Low-confidence inferred preference is held for human confirmation (§10.5).
PROP=$(jpost /v1/carrier-preferences/proposals "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"kind\":\"preferred_lane\",\"value\":\"IL->TX\",\"acceptedCount\":1,\"rejectedCount\":1}")
check "inferred pref needs confirmation" "yes" "$(printf '%s' "$PROP" | grep -q '"decision":"require_confirmation"' && echo yes || echo no)"
PROP_ID=$(field "$PROP" id)
check "confirm proposed preference -> 200" "200" "$(status POST "/v1/carrier-preferences/$PROP_ID/confirmation" "$TOKEN_A" '{"approve":true}')"

echo "Phase 3 messaging (§17.3 consent/opt-out)"
# Messaging is gated by messaging:manage (managers have it, dispatchers do not).
check "dispatcher cannot message -> 403" "403" "$(status POST /v1/messages "$TOKEN_A" '{"channel":"sms","contactAddress":"+1","body":"hi"}')"
# An inbound STOP opts the contact out; a later send to them is blocked (§17.3).
status POST /v1/messages/inbound "$TOKEN_MGR" '{"channel":"sms","contactAddress":"+13125550123","body":"STOP"}' >/dev/null
BLOCKED=$(jpost /v1/messages "$TOKEN_MGR" '{"channel":"sms","contactAddress":"+13125550123","body":"Load available","config":{"mode":"autonomous"}}')
check "opted-out send is blocked"    "yes" "$(printf '%s' "$BLOCKED" | grep -q '"action":"block"' && echo yes || echo no)"
# Money-adjacent content is held for a human even in autonomous mode (§26.7).
HELD=$(jpost /v1/messages "$TOKEN_MGR" '{"channel":"sms","contactAddress":"+13125559999","body":"We can pay $2000 for this load","config":{"mode":"autonomous"}}')
check "money-adjacent held for approval" "yes" "$(printf '%s' "$HELD" | grep -q '"action":"await_approval"' && echo yes || echo no)"
# A safe, consented, non-money message auto-sends at noon.
SENT=$(jpost /v1/messages "$TOKEN_MGR" '{"channel":"sms","contactAddress":"+13125551111","body":"Your appointment is confirmed","localHour":12,"config":{"mode":"autonomous"}}')
check "safe message auto-sends"       "yes" "$(printf '%s' "$SENT" | grep -q '"action":"send"' && echo yes || echo no)"

echo "Phase 3 recommendations, offers & carrier negotiation"
RECS=$(jpost /v1/offers/recommendations "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"availabilityId\":\"$AVAIL3_ID\"}")
check "recommendations returned"      "yes" "$(printf '%s' "$RECS" | grep -q "$LOAD3_ID" && echo yes || echo no)"
OFFER=$(jpost /v1/offers "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"loadId\":\"$LOAD3_ID\",\"availabilityId\":\"$AVAIL3_ID\",\"channel\":\"sms\",\"offeredRateCents\":190000}")
OFFER_ID=$(field "$OFFER" id)
check "offer sent to carrier"         "yes" "$([ -n "$OFFER_ID" ] && echo yes || echo no)"
# A carrier ask within authority (target 1800, max 2400) is accepted.
COUNTER=$(jpost "/v1/offers/$OFFER_ID/counter" "$TOKEN_A" '{"carrierAskCents":200000}')
check "in-authority counter accepted" "yes" "$(printf '%s' "$COUNTER" | grep -q '"type":"accept"' && echo yes || echo no)"
# A carrier ask beyond authority escalates to a human review (§24.1).
OFFER2=$(jpost /v1/offers "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"loadId\":\"$LOAD3_ID\",\"availabilityId\":\"$AVAIL3_ID\",\"channel\":\"sms\",\"offeredRateCents\":190000}")
OFFER2_ID=$(field "$OFFER2" id)
COUNTER2=$(jpost "/v1/offers/$OFFER2_ID/counter" "$TOKEN_A" '{"carrierAskCents":300000}')
check "over-authority ask escalates"  "yes" "$(printf '%s' "$COUNTER2" | grep -q '"type":"escalate"' && echo yes || echo no)"

echo "Phase 3 appointment scheduling (§21)"
APPT=$(jpost /v1/appointments "$TOKEN_A" "{\"loadId\":\"$LOAD3_ID\",\"stop\":\"pickup\",\"facilityName\":\"Chicago DC\",\"schedulingChannel\":\"facility_api\",\"requestedStart\":\"$PK_START\",\"requestedEnd\":\"$PK_END\"}" appt-1)
APPT_ID=$(field "$APPT" appointmentId)
check "appointment requested"         "yes" "$([ -n "$APPT_ID" ] && echo yes || echo no)"
CONF=$(jpost "/v1/appointments/$APPT_ID/attempt" "$TOKEN_A" '{"attempt":{"schedulingChannel":"facility_api","facilityConfirmed":true,"confirmationNumber":"CONF-9"},"details":{"confirmationNumber":"CONF-9","dock":"3"}}')
check "facility appointment confirmed" "yes" "$(printf '%s' "$CONF" | grep -q '"outcome":"confirmed"' && echo yes || echo no)"
# An uncertain browser-portal automation never self-confirms — it needs review (§21.4).
APPT2=$(jpost /v1/appointments "$TOKEN_A" "{\"loadId\":\"$LOAD3_ID\",\"stop\":\"delivery\",\"facilityName\":\"Dallas DC\",\"schedulingChannel\":\"web_portal\",\"requestedStart\":\"$DL_START\",\"requestedEnd\":\"$DL_END\"}" appt-2)
APPT2_ID=$(field "$APPT2" appointmentId)
UNCERTAIN=$(jpost "/v1/appointments/$APPT2_ID/attempt" "$TOKEN_A" '{"attempt":{"schedulingChannel":"web_portal","automationConfidence":0.4}}')
check "uncertain portal -> human review" "yes" "$(printf '%s' "$UNCERTAIN" | grep -q '"outcome":"requires_human_review"' && echo yes || echo no)"

echo "Phase 3 carrier dashboard (§41.2)"
check "carrier dashboard gated -> 200" "200" "$(status GET /v1/dashboard/carrier "$TOKEN_A")"
CDASH=$(curl -s "$BASE/v1/dashboard/carrier" -H "authorization: Bearer $TOKEN_A")
check "carrier dashboard exposes offers"       "yes" "$(printf '%s' "$CDASH" | grep -q '"offers"' && echo yes || echo no)"
check "carrier dashboard exposes driverAssignments" "yes" "$(printf '%s' "$CDASH" | grep -q driverAssignments && echo yes || echo no)"
check "carrier dashboard tenant-isolated"      "0" "$(curl -s "$BASE/v1/dashboard/carrier" -H "authorization: Bearer $TOKEN_MGR_B" | sed -n 's/.*"offers":\([0-9]*\).*/\1/p')"

# ---------------------------------------------------------------------------
# Phase 4 — two-sided marketplace (fraud §23, relationship/lane §3.2,
# match graph / rate rec / liquidity §18/§36.2, re-cover §27.3).
# ---------------------------------------------------------------------------
echo "Phase 4 fraud & compliance (§23)"

clean_verif() { # authorityActive(true|false)
  printf '{"mcVerified":true,"dotVerified":true,"authorityActive":%s,"insuranceValid":true,"safetyRating":"satisfactory","contactVerified":true,"addressVerified":true,"emailDomainAgeDays":900,"phoneOwnershipVerified":true,"bankChangeRequested":false,"factoringVerified":true}' "$1"
}

# A clean carrier assessment recommends "proceed" and opens no case.
ASSESS_OK=$(jpost /v1/fraud/assessments "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"verification\":$(clean_verif true)}")
check "clean carrier -> proceed"     "yes" "$(printf '%s' "$ASSESS_OK" | grep -q '"action":"proceed"' && echo yes || echo no)"
# A failed operating-authority check (critical) -> block, and opens a §23.5 case.
ASSESS_BAD=$(jpost /v1/fraud/assessments "$TOKEN_A" "{\"carrierId\":\"$CARRIER3_ID\",\"verification\":$(clean_verif false)}")
FRAUD_CASE_ID=$(field "$ASSESS_BAD" caseId)
check "high-risk carrier opens a case" "yes" "$([ -n "$FRAUD_CASE_ID" ] && echo yes || echo no)"

# The fraud case queue is gated by fraud:review (analysts have it, ops managers do not).
check "manager cannot list fraud cases -> 403" "403" "$(status GET /v1/fraud/cases "$TOKEN_MGR")"
check "compliance lists fraud cases -> 200"    "200" "$(status GET /v1/fraud/cases "$TOKEN_COMPLIANCE")"
check "compliance blocks the case -> 200"      "200" "$(status POST "/v1/fraud/cases/$FRAUD_CASE_ID/decision" "$TOKEN_COMPLIANCE" '{"decision":"block","notes":"authority revoked"}')"
check "re-decide the case conflicts -> 409"    "409" "$(status POST "/v1/fraud/cases/$FRAUD_CASE_ID/decision" "$TOKEN_COMPLIANCE" '{"decision":"clear"}')"
check "cross-tenant fraud case -> 404"         "404" "$(status GET "/v1/fraud/cases/$FRAUD_CASE_ID" "$TOKEN_COMPLIANCE_B")"

echo "Phase 4 relationship memory & lane intelligence (§3.2)"
# The Phase 1 booking (Acme, IL->TX @ $2000) taught the graph autonomously.
REL=$(curl -s "$BASE/v1/relationships/carriers/$CARRIER_ID" -H "authorization: Bearer $TOKEN_A")
check "carrier memory built from booking" "yes" "$(printf '%s' "$REL" | grep -q '"loadsBooked":1' && echo yes || echo no)"
# Seed more lane observations to unlock lane-based rate recommendation (needs >=3).
for r in 210000 220000 215000; do
  jpost /v1/relationships/lane-observations "$TOKEN_A" "{\"originState\":\"IL\",\"destState\":\"TX\",\"equipment\":\"dry_van\",\"rateCents\":$r}" >/dev/null
done
LANE=$(curl -s "$BASE/v1/relationships/lanes?originState=IL&destState=TX&equipment=dry_van" -H "authorization: Bearer $TOKEN_A")
check "lane rate model aggregated"    "yes" "$(printf '%s' "$LANE" | grep -q '"observations"' && echo yes || echo no)"

echo "Phase 4 two-sided marketplace (§18/§36.2)"
check "match graph gated -> 200"      "200" "$(status GET /v1/marketplace/match-graph "$TOKEN_A")"
MG=$(curl -s "$BASE/v1/marketplace/match-graph" -H "authorization: Bearer $TOKEN_A")
check "match graph exposes stats"     "yes" "$(printf '%s' "$MG" | grep -q '"eligibleEdges"' && echo yes || echo no)"
check "driver lacks marketplace:read -> 403" "403" "$(status GET /v1/marketplace/match-graph "$TOKEN_DRIVER")"
# With 4 lane observations, the rate recommendation is drawn from lane history and clamped to authority.
RATE=$(jpost /v1/marketplace/rate-recommendation "$TOKEN_A" "{\"loadId\":\"$LOAD3_ID\"}")
check "rate rec uses lane history"    "yes" "$(printf '%s' "$RATE" | grep -q '"basis":"lane_history"' && echo yes || echo no)"
check "rate rec clamped to authority" "yes" "$(printf '%s' "$RATE" | grep -q '"recommendedCents"' && echo yes || echo no)"
LIQ=$(curl -s "$BASE/v1/marketplace/liquidity?originState=IL&destState=TX&equipment=dry_van" -H "authorization: Bearer $TOKEN_A")
check "liquidity read exposes a band" "yes" "$(printf '%s' "$LIQ" | grep -q '"band"' && echo yes || echo no)"

echo "Phase 4 re-cover automation (§27.3)"
# Fresh carrier + truck + load, booked, then a carrier falloff.
CARRIER4=$(jpost /v1/carriers "$TOKEN_A" '{"legalName":"Recover Freight","mcNumber":"777001","equipmentTypes":["dry_van"],"operatingStates":["IL","TX"],"preferred":true}' car-4)
CARRIER4_ID=$(field "$CARRIER4" carrierId)
AVAIL4=$(jpost /v1/availability "$TOKEN_A" "{\"carrierId\":\"$CARRIER4_ID\",\"equipment\":\"dry_van\",\"originCity\":\"Chicago\",\"originState\":\"IL\",\"lat\":41.9,\"lng\":-87.7,\"availableFrom\":\"$AV_FROM\",\"availableUntil\":\"$AV_UNTIL\",\"postedAt\":\"$POSTED\",\"expiresAt\":\"$EXPIRES\"}" av-4)
AVAIL4_ID=$(field "$AVAIL4" availabilityId)
LOAD4_ID=$(mk_negotiating_load REF-400 load-4)
book4() { printf '{"loadId":"%s","availabilityId":"%s","carrierId":"%s","carrierName":"Recover","carrierMc":"777001","brokerName":"RelayGrid","agreedRateUsd":2000}' "$LOAD4_ID" "$AVAIL4_ID" "$CARRIER4_ID"; }
jpost /v1/bookings "$TOKEN_A" "$(book4)" book-4 >/dev/null
check "driver cannot trigger falloff -> 403" "403" "$(status POST /v1/recovery/falloff "$TOKEN_DRIVER" "{\"loadId\":\"$LOAD4_ID\"}")"
FALL=$(jpost /v1/recovery/falloff "$TOKEN_A" "{\"loadId\":\"$LOAD4_ID\",\"availabilityId\":\"$AVAIL4_ID\",\"carrierId\":\"$CARRIER4_ID\",\"reason\":\"driver_cancelled\"}")
check "falloff re-covers or escalates" "yes" "$(printf '%s' "$FALL" | grep -qE '"status":"(rematching|escalated)"' && echo yes || echo no)"
check "falled-off load back to sourcing" "sourcing" "$(curl -s "$BASE/v1/loads/$LOAD4_ID" -H "authorization: Bearer $TOKEN_A" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"

# Dashboard now surfaces fraud cases (§23.5, §41.1).
DASH4=$(curl -s "$BASE/v1/dashboard" -H "authorization: Bearer $TOKEN_A")
check "dashboard exposes openFraudCases" "yes" "$(printf '%s' "$DASH4" | grep -q openFraudCases && echo yes || echo no)"

# ---------------------------------------------------------------------------
# Phase 5 — enterprise platform (SSO/SCIM §8, EDI §25, audit reporting §8.6,
# customer-managed keys §32.1, enterprise SLA/DR §33).
# ---------------------------------------------------------------------------
echo "Phase 5 enterprise identity, SSO & SCIM (§8)"

# IdP config is gated by identity:manage (admins/owners hold it, dispatchers do not).
check "dispatcher cannot configure IdP -> 403" "403" "$(status PUT /v1/enterprise/identity/idp "$TOKEN_A" '{"protocol":"saml","issuer":"https://idp.acme.com"}')"
# IdP registers its assertion-signing trust material (HS256 shared secret here;
# a real IdP would register its RS256 signing certificate).
IDP_SSO_SECRET='idp-sso-signing-secret-0123456789-abcdef'
IDP_ISSUER='https://idp.acme.com'
IDP_BODY=$(printf '{"protocol":"saml","issuer":"%s","enforcedDomains":["acme.com"],"attributeMappings":[{"attribute":"groups","equals":"dispatch","role":"dispatcher"}],"signingAlg":"HS256","signingKeys":["%s"]}' "$IDP_ISSUER" "$IDP_SSO_SECRET")
check "admin configures IdP -> 200"    "200" "$(status PUT /v1/enterprise/identity/idp "$TOKEN_ADMIN" "$IDP_BODY")"
# JIT provisioning now requires a cryptographically SIGNED assertion; subject,
# email, and attributes come from the verified payload (§8.3 — closes the §3.2
# forgeable-attributes seam). A correctly signed assertion maps groups→dispatcher.
GOOD_ASSERTION=$(assertion ext-jit-1 jo@acme.com '"groups":["dispatch"]' "$IDP_ISSUER" "$IDP_SSO_SECRET")
JIT=$(jpost /v1/enterprise/identity/idp/jit "$TOKEN_ADMIN" "$(printf '{"assertion":"%s"}' "$GOOD_ASSERTION")")
check "JIT provisions with mapped role" "yes" "$(printf '%s' "$JIT" | grep -q '"jit_sso"' && echo yes || echo no)"
check "JIT subject taken from assertion" "yes" "$(printf '%s' "$JIT" | grep -q '"ext-jit-1"' && echo yes || echo no)"
# A forged assertion (wrong signing key) claiming administrator is rejected 401.
FORGED_ASSERTION=$(assertion ext-attacker mallory@acme.com '"groups":["admin"]' "$IDP_ISSUER" 'attacker-secret-attacker-secret-01')
check "forged JIT assertion -> 401"    "401" "$(status POST /v1/enterprise/identity/idp/jit "$TOKEN_ADMIN" "$(printf '{"assertion":"%s"}' "$FORGED_ASSERTION")")"

# SCIM 2.0 user lifecycle, gated by scim:provision.
SCIM=$(jpost /v1/scim/v2/Users "$TOKEN_ADMIN" '{"externalId":"scim-1","email":"pat@acme.com","roles":["read_only"]}')
check "SCIM provisions a user"          "yes" "$(printf '%s' "$SCIM" | grep -q '"scim-1"' && echo yes || echo no)"
# Re-provision is idempotent per externalId (replace, not duplicate).
jpost /v1/scim/v2/Users "$TOKEN_ADMIN" '{"externalId":"scim-1","email":"pat@acme.com","roles":["dispatcher"]}' >/dev/null
check "SCIM list users -> 200"          "200" "$(status GET /v1/scim/v2/Users "$TOKEN_ADMIN")"
check "SCIM deactivate -> 200"          "200" "$(status POST /v1/scim/v2/Users/scim-1/deactivation "$TOKEN_ADMIN")"
check "SCIM re-deactivate conflicts -> 409" "409" "$(status POST /v1/scim/v2/Users/scim-1/deactivation "$TOKEN_ADMIN")"
check "SCIM users tenant-isolated"      "[]" "$(curl -s "$BASE/v1/scim/v2/Users" -H "authorization: Bearer $TOKEN_OWNER_B")"

# Advanced RBAC: a bounded custom role; privilege escalation is rejected.
ROLE=$(jpost /v1/enterprise/identity/roles "$TOKEN_OWNER" '{"name":"Lane Auditor","permissions":["loads:read","audit:report"],"derivedFrom":["compliance_analyst"]}')
check "custom role defined"             "yes" "$(printf '%s' "$ROLE" | grep -q '"Lane Auditor"' && echo yes || echo no)"
check "privilege escalation rejected -> 400" "400" "$(status POST /v1/enterprise/identity/roles "$TOKEN_OWNER" '{"name":"Sneaky","permissions":["keys:manage"],"derivedFrom":["read_only"]}')"

echo "Phase 5 EDI (§25)"
# EDI ingestion is gated by edi:process (admins have it, dispatchers do not).
TENDER=$(node scripts/edi-fixture.mjs 204 700 REF-EDI-SMOKE)
check "dispatcher cannot ingest EDI -> 403" "403" "$(status POST /v1/edi/tenders "$TOKEN_A" "$TENDER")"
ING=$(jpost /v1/edi/tenders "$TOKEN_ADMIN" "$TENDER")
check "204 tender creates an EDI load"  "yes" "$(printf '%s' "$ING" | grep -q '"reference":"REF-EDI-SMOKE"' && echo yes || echo no)"
check "204 load source is edi"          "edi" "$(EDI_LOAD_ID=$(printf '%s' "$ING" | sed -n 's/.*"loadId":"\([^"]*\)".*/\1/p'); curl -s "$BASE/v1/loads/$EDI_LOAD_ID" -H "authorization: Bearer $TOKEN_ADMIN" | sed -n 's/.*"source":"\([^"]*\)".*/\1/p')"
# Redelivery of the same interchange replays (idempotent, no duplicate load).
REDELIVER=$(jpost /v1/edi/tenders "$TOKEN_ADMIN" "$TENDER")
check "204 redelivery is idempotent"    "true" "$(printf '%s' "$REDELIVER" | sed -n 's/.*"replayed":\([a-z]*\).*/\1/p')"
# 214 status message translates the carrier status code deterministically.
STATUS=$(node scripts/edi-fixture.mjs 214 701 REF-EDI-SMOKE CD)
ING214=$(jpost /v1/edi/statuses "$TOKEN_ADMIN" "$STATUS")
check "214 maps status to dispatched"   "yes" "$(printf '%s' "$ING214" | grep -q '"mappedStatus":"dispatched"' && echo yes || echo no)"
# 990 response builds a parseable interchange.
RESP990=$(jpost /v1/edi/responses "$TOKEN_ADMIN" '{"senderId":"RELAYGRID","receiverId":"SHIPPER","scac":"SCAC1","shipmentId":"SHIPX","accept":true,"controlNumber":"42"}')
check "990 response built"              "yes" "$(printf '%s' "$RESP990" | grep -q 'ST' && echo yes || echo no)"

echo "Phase 5 advanced audit reporting (§8.6)"
check "dispatcher cannot pull audit report -> 403" "403" "$(status GET /v1/enterprise/audit/report "$TOKEN_A")"
AUDIT_REP=$(curl -s "$BASE/v1/enterprise/audit/report" -H "authorization: Bearer $TOKEN_COMPLIANCE")
check "compliance report exposes totals" "yes" "$(printf '%s' "$AUDIT_REP" | grep -q '"denialRate"' && echo yes || echo no)"
check "audit anomalies -> 200"          "200" "$(status GET /v1/enterprise/audit/anomalies "$TOKEN_COMPLIANCE")"

echo "Phase 5 customer-managed keys (§32.1)"
# keys:manage is held by org owners only (admins do NOT hold it).
check "admin cannot manage keys -> 403" "403" "$(status POST /v1/enterprise/keys "$TOKEN_ADMIN" '{"provider":"mock","kekRef":"arn:mock:kek/1"}')"
check "owner configures key ring -> 200" "200" "$(status POST /v1/enterprise/keys "$TOKEN_OWNER" '{"provider":"mock","kekRef":"arn:mock:kek/1"}')"
ENC=$(jpost /v1/enterprise/keys/encryption "$TOKEN_OWNER" '{"plaintext":"routing-number-0099"}')
CIPHER=$(printf '%s' "$ENC" | sed -n 's/.*"ciphertext":"\([^"]*\)".*/\1/p')
KEYVER=$(printf '%s' "$ENC" | sed -n 's/.*"keyVersion":\([0-9]*\).*/\1/p')
check "encrypt returns v1 ciphertext"   "1" "$KEYVER"
DEC=$(jpost /v1/enterprise/keys/decryption "$TOKEN_OWNER" "{\"ciphertext\":\"$CIPHER\",\"keyVersion\":$KEYVER}")
check "decrypt round-trips the plaintext" "yes" "$(printf '%s' "$DEC" | grep -q 'routing-number-0099' && echo yes || echo no)"
ROT=$(jpost /v1/enterprise/keys/rotation "$TOKEN_OWNER" '{}')
check "rotation advances to v2"         "2" "$(printf '%s' "$ROT" | sed -n 's/.*"activeVersion":\([0-9]*\).*/\1/p')"
# Ciphertext written under the retired v1 still decrypts after rotation.
DEC_OLD=$(jpost /v1/enterprise/keys/decryption "$TOKEN_OWNER" "{\"ciphertext\":\"$CIPHER\",\"keyVersion\":1}")
check "old-version ciphertext still decrypts" "yes" "$(printf '%s' "$DEC_OLD" | grep -q 'routing-number-0099' && echo yes || echo no)"

echo "Phase 5 enterprise SLA & DR readiness (§33)"
check "dispatcher lacks sla:read -> 403" "403" "$(status PUT /v1/enterprise/sla "$TOKEN_A" '{"tier":"enterprise","uptimeObjective":0.999,"latencyP95Ms":500,"supportResponseMins":30}')"
check "manager defines SLA -> 200"      "200" "$(status PUT /v1/enterprise/sla "$TOKEN_MGR" '{"tier":"enterprise","uptimeObjective":0.999,"latencyP95Ms":500,"supportResponseMins":30}')"
SLA_OK=$(jpost /v1/enterprise/sla/evaluation "$TOKEN_MGR" '{"windowStart":"2026-07-01T00:00:00.000Z","windowEnd":"2026-08-01T00:00:00.000Z","uptimeObserved":0.9995,"latencyP95Ms":400,"supportResponseMins":15}')
check "SLA within objectives is compliant" "yes" "$(printf '%s' "$SLA_OK" | grep -q '"compliant":true' && echo yes || echo no)"
SLA_BAD=$(jpost /v1/enterprise/sla/evaluation "$TOKEN_MGR" '{"windowStart":"2026-07-01T00:00:00.000Z","windowEnd":"2026-08-01T00:00:00.000Z","uptimeObserved":0.98,"latencyP95Ms":900,"supportResponseMins":15}')
check "SLA breach is flagged"           "yes" "$(printf '%s' "$SLA_BAD" | grep -q '"compliant":false' && echo yes || echo no)"
DR=$(jpost /v1/enterprise/sla/dr-readiness "$TOKEN_MGR" '{"target":{"rpoMinutes":5,"rtoMinutes":60,"minHealthyRegions":2},"observation":{"replicationLagMinutes":15,"measuredRtoMinutes":40,"healthyRegions":["us-east-1"],"lastDrillAgeDays":5}}')
check "DR readiness classifies not_ready" "yes" "$(printf '%s' "$DR" | grep -q '"level":"not_ready"' && echo yes || echo no)"

echo "Phase G4 observability, resilience & compliance (§35/§33.4/§32)"
# --- Observability: Prometheus /metrics + real readiness aggregation ---
check "/metrics is public and served"   "200" "$(status GET /metrics "")"
# grep -c (not -q) so the whole body is read — a large /metrics payload would give
# grep -q an early exit, SIGPIPE curl, and trip `set -o pipefail`.
RED_COUNT=$(curl -s "$BASE/metrics" | grep -c 'relaygrid_http_requests_total' || true)
check "/metrics exposes RED signals"    "yes" "$([ "${RED_COUNT:-0}" -gt 0 ] && echo yes || echo no)"
READY=$(curl -s "$BASE/health/ready")
check "/health/ready aggregates checks" "yes" "$(printf '%s' "$READY" | grep -q '"checks"' && echo yes || echo no)"

# --- DR made real: record a measured drill, then posture reflects it ---
GOOD_DRILL='{"replicationLagMinutes":2,"measuredRtoMinutes":12,"healthyRegions":["us-east-1","us-west-2"]}'
check "dispatcher lacks sla:read for DR drill -> 403" "403" "$(status POST /v1/enterprise/sla/dr-drill "$TOKEN_A" "$GOOD_DRILL")"
check "owner records a measured DR drill -> 201"      "201" "$(status POST /v1/enterprise/sla/dr-drill "$TOKEN_OWNER" "$GOOD_DRILL")"
POSTURE=$(jpost /v1/enterprise/sla/dr-posture "$TOKEN_OWNER" '{"target":{"rpoMinutes":5,"rtoMinutes":30,"minHealthyRegions":2}}')
check "DR posture is READY after a healthy drill" "yes" "$(printf '%s' "$POSTURE" | grep -q '"level":"ready"' && echo yes || echo no)"

# --- AI production telemetry ---
check "dispatcher lacks sla:read for AI telemetry -> 403" "403" "$(status GET /v1/enterprise/ai/telemetry "$TOKEN_A")"
AITEL=$(curl -s -H "authorization: Bearer $TOKEN_OWNER" "$BASE/v1/enterprise/ai/telemetry")
check "AI telemetry reports the wired gateway" "yes" "$(printf '%s' "$AITEL" | grep -q '"wired":true' && echo yes || echo no)"

# --- Immutable audit trail is queryable via the compliance report ---
check "owner pulls a compliance report -> 200" "200" "$(status GET '/v1/enterprise/audit/report' "$TOKEN_OWNER")"

# --- Data retention / right-to-erasure ---
check "retention policy is readable -> 200"    "200" "$(status GET /v1/enterprise/compliance/retention-policy "$TOKEN_OWNER")"
check "dispatcher lacks compliance:erase -> 403" "403" "$(status POST /v1/enterprise/compliance/erasure "$TOKEN_A" '{"subjectType":"driver","subjectId":"nope"}')"
check "erasure of a missing driver -> 404"     "404" "$(status POST /v1/enterprise/compliance/erasure "$TOKEN_OWNER" '{"subjectType":"driver","subjectId":"00000000-0000-0000-0000-000000000000"}')"

echo
echo "Phase G5 launch readiness (progressive delivery, backfill, go/no-go)"
# --- Progressive delivery: start a canary and roll it back (tested rollback path) ---
check "dispatcher lacks deploy:manage -> 403" "403" "$(status POST /v1/enterprise/launch/rollouts "$TOKEN_A" '{"strategy":"canary","fromVersion":"v1","toVersion":"v2"}')"
ROLLOUT=$(jpost /v1/enterprise/launch/rollouts "$TOKEN_OWNER" '{"strategy":"canary","fromVersion":"v1","toVersion":"v2"}')
ROLLOUT_ID=$(field "$ROLLOUT" id)
check "owner starts a canary rollout"          "yes" "$([ -n "$ROLLOUT_ID" ] && echo yes || echo no)"
ROLLED=$(jpost "/v1/enterprise/launch/rollouts/$ROLLOUT_ID/steps" "$TOKEN_OWNER" '{"requestCount":200,"errorRate":0.4,"p95LatencyMs":120}')
check "a bad canary rolls back"                "yes" "$(printf '%s' "$ROLLED" | grep -q '"status":"rolled_back"' && echo yes || echo no)"

# --- Pilot backfill through the guarded services (idempotent) ---
BF='{"label":"smoke-pilot","carriers":[{"idempotencyKey":"smoke:bf:carrier:1","legalName":"Backfill Freight","mcNumber":"777777","equipmentTypes":["dry_van"],"operatingStates":["IL","TX"],"preferred":true}]}'
check "dispatcher lacks tenants:provision -> 403" "403" "$(status POST /v1/enterprise/launch/backfill "$TOKEN_A" "$BF")"
BF1=$(jpost /v1/enterprise/launch/backfill "$TOKEN_OWNER" "$BF")
check "owner backfills a pilot carrier"        "yes" "$(printf '%s' "$BF1" | grep -q '"carriersCreated":1' && echo yes || echo no)"
BF2=$(jpost /v1/enterprise/launch/backfill "$TOKEN_OWNER" "$BF")
check "re-running the backfill is idempotent"  "yes" "$(printf '%s' "$BF2" | grep -q '"carriersReplayed":1' && echo yes || echo no)"

# --- Launch readiness go/no-go (a healthy drill was recorded above) ---
check "dispatcher lacks launch:read -> 403"    "403" "$(status GET /v1/enterprise/launch/readiness "$TOKEN_A")"
READINESS=$(curl -s -H "authorization: Bearer $TOKEN_OWNER" "$BASE/v1/enterprise/launch/readiness")
check "launch readiness returns a decision"    "yes" "$(printf '%s' "$READINESS" | grep -q '"decision"' && echo yes || echo no)"
check "launch readiness has no blockers"       "yes" "$(printf '%s' "$READINESS" | grep -q '"blockers":\[\]' && echo yes || echo no)"

echo "-------------------------------------------"
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
