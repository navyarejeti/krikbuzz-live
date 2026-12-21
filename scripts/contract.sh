#!/usr/bin/env bash
# Contract checks for the day-1 endpoints.
# Usage: API=https://your-app.up.railway.app ADMIN_EMAIL=... ADMIN_PASSWORD=... ./scripts/contract.sh
set -u
API="${API:-http://localhost:4000}"
PASS=0; FAIL=0
EMAIL="fan_$(date +%s)_$RANDOM@test.com"

# check <name> <expected status> <actual status>
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1 ($3)"; PASS=$((PASS+1));
  else echo "FAIL  $1 (expected $2, got $3)"; FAIL=$((FAIL+1)); fi
}
# req <method> <path> [json body] [token] -> prints "<status> <body>"
req() {
  local args=(-s -o /tmp/contract_body -w '%{http_code}' -X "$1" "$API$2")
  [ -n "${3:-}" ] && args+=(-H 'Content-Type: application/json' -d "$3")
  [ -n "${4:-}" ] && args+=(-H "Authorization: Bearer $4")
  local code; code=$(curl "${args[@]}")
  echo "$code $(cat /tmp/contract_body)"
}
token_of() { sed -n 's/.*"token":"\([^"]*\)".*/\1/p'; }

r=$(req GET /api/health);                     check "health"                200 "${r%% *}"
[ "${r#* }" = '{"status":"ok"}' ] && check "health body" ok ok || check "health body" '{"status":"ok"}' "${r#* }"

r=$(req POST /api/auth/signup "{\"email\":\"$EMAIL\",\"password\":\"secret123\",\"name\":\"Fan\"}")
check "signup"                201 "${r%% *}"
FAN=$(echo "${r#* }" | token_of)
echo "${r#* }" | grep -q '"role":"fan"' && check "signup gives role fan" yes yes || check "signup gives role fan" yes no
echo "${r#* }" | grep -q 'password_hash' && check "no password hash in response" no yes || check "no password hash in response" no no

r=$(req POST /api/auth/signup "{\"email\":\"$EMAIL\",\"password\":\"secret123\",\"name\":\"Fan\"}")
check "duplicate signup"      409 "${r%% *}"

r=$(req POST /api/auth/signup "{\"email\":\"x_$EMAIL\",\"password\":\"secret123\",\"name\":\"Sneaky\",\"role\":\"admin\"}")
echo "${r#* }" | grep -q '"role":"fan"' && check "signup ignores role in body" yes yes || check "signup ignores role in body" yes no

r=$(req POST /api/auth/signup '{"email":"bad"}');  check "signup validation"  400 "${r%% *}"

r=$(req POST /api/auth/login "{\"email\":\"$EMAIL\",\"password\":\"secret123\"}")
check "login"                 200 "${r%% *}"
r=$(req POST /api/auth/login "{\"email\":\"$EMAIL\",\"password\":\"wrong\"}")
check "login wrong password"  401 "${r%% *}"

r=$(req POST /api/matches/demo/simulate);             check "simulate, no token"  401 "${r%% *}"
r=$(req POST /api/matches/demo/simulate "" "garbage"); check "simulate, bad token" 401 "${r%% *}"
r=$(req POST /api/matches/demo/simulate "" "$FAN");    check "simulate as fan"     403 "${r%% *}"

if [ -n "${ADMIN_EMAIL:-}" ] && [ -n "${ADMIN_PASSWORD:-}" ]; then
  r=$(req POST /api/auth/login "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}")
  ADMIN=$(echo "${r#* }" | token_of)
  r=$(req POST /api/matches/demo/simulate "" "$ADMIN"); check "simulate as admin" 200 "${r%% *}"
else
  echo "SKIP  simulate as admin (set ADMIN_EMAIL and ADMIN_PASSWORD)"
fi

echo; echo "$PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
