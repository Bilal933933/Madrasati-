#!/usr/bin/env bash
# اختبار حي للمساعد الذكي: يقلع Laravel وخدمة المساعد (مفعّلة ومعطّلة) مؤقتًا،
# يشغّل سيناريوهات القبول، ثم يوقف كل شيء. لا يعدّل أي ملف إعداد.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND="$(cd "$ROOT/../albayan-backend" && pwd)"
ART="${LIVE_ARTIFACT_DIR:-/tmp/opencode/ai-tutor-live}"
mkdir -p "$ART"

BACKEND_PORT="${LIVE_BACKEND_PORT:-8001}"
AI_PORT="${LIVE_AI_PORT:-3101}"
DISABLED_PORT="${LIVE_DISABLED_PORT:-3102}"
SECRET="${LIVE_AI_SERVICE_SECRET:-$(openssl rand -hex 24)}"

BACKEND_PID=""
AI_PID=""
DISABLED_PID=""

cleanup() {
  for pid in "$DISABLED_PID" "$AI_PID" "$BACKEND_PID"; do
    if [ -n "$pid" ]; then
      kill -- "-$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

port_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

for port in "$BACKEND_PORT" "$AI_PORT" "$DISABLED_PORT"; do
  if port_busy "$port"; then
    echo "المنفذ $port مشغول. حدّد منافذ أخرى عبر LIVE_*_PORT." >&2
    exit 1
  fi
done

wait_http() {
  local url="$1" name="$2" log="$3"
  for _ in $(seq 1 60); do
    local code
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$url" || true)"
    if [ -n "$code" ] && [ "$code" != "000" ]; then
      return 0
    fi
    sleep 1
  done
  echo "فشل إقلاع $name. آخر السجل:" >&2
  tail -n 40 "$log" >&2 || true
  return 1
}

echo "بناء خدمة المساعد…"
( cd "$ROOT" && npx nest build >/dev/null )

echo "إقلاع Laravel على $BACKEND_PORT…"
setsid bash -c "cd \"$BACKEND\" && exec env AI_SERVICE_SECRET=\"$SECRET\" APP_URL=\"http://127.0.0.1:$BACKEND_PORT\" php artisan serve --host=127.0.0.1 --port=\"$BACKEND_PORT\"" \
  >"$ART/backend.log" 2>&1 &
BACKEND_PID=$!

echo "إقلاع المساعد المفعّل على $AI_PORT…"
setsid bash -c "cd \"$ROOT\" && exec env AI_SERVICE_SECRET=\"$SECRET\" PORT=\"$AI_PORT\" AGENT_RUNTIME_ENABLED=true node dist/main.js" \
  >"$ART/ai.log" 2>&1 &
AI_PID=$!

echo "إقلاع المساعد المعطّل على $DISABLED_PORT…"
setsid bash -c "cd \"$ROOT\" && exec env AI_SERVICE_SECRET=\"$SECRET\" PORT=\"$DISABLED_PORT\" AGENT_RUNTIME_ENABLED=false node dist/main.js" \
  >"$ART/ai-disabled.log" 2>&1 &
DISABLED_PID=$!

wait_http "http://127.0.0.1:$BACKEND_PORT/up" "Laravel" "$ART/backend.log"
wait_http "http://127.0.0.1:$AI_PORT/api/agent/metrics" "المساعد المفعّل" "$ART/ai.log"
wait_http "http://127.0.0.1:$DISABLED_PORT/api/agent/metrics" "المساعد المعطّل" "$ART/ai-disabled.log"

echo "قياس الاسترجاع…"
( cd "$ROOT" && LIVE_ARTIFACT_DIR="$ART" LIVE_STUDENT_EMAIL="${LIVE_STUDENT_EMAIL:-student@example.com}" node test/live/retrieval-probe.cjs )

echo "تشغيل سيناريوهات القبول…"
DSH_HOME="${LIVE_AGENT_DSH_HOME:-$(sed -n 's/^AGENT_DSH_HOME=//p' "$ROOT/.env" | head -n 1)}"
WORK_ROOT="${LIVE_AGENT_WORK_ROOT:-$(sed -n 's/^AGENT_WORK_ROOT=//p' "$ROOT/.env" | head -n 1)}"

AI_LIVE=1 \
LIVE_BACKEND_URL="http://127.0.0.1:$BACKEND_PORT" \
LIVE_AI_URL="http://127.0.0.1:$AI_PORT" \
LIVE_AI_DISABLED_URL="http://127.0.0.1:$DISABLED_PORT" \
LIVE_AI_SERVICE_SECRET="$SECRET" \
LIVE_AGENT_DSH_HOME="$DSH_HOME" \
LIVE_AGENT_WORK_ROOT="$WORK_ROOT" \
LIVE_ARTIFACT_DIR="$ART" \
LIVE_STUDENT_EMAIL="${LIVE_STUDENT_EMAIL:-student@example.com}" \
LIVE_STUDENT_PASSWORD="${LIVE_STUDENT_PASSWORD:-password}" \
npx jest --config test/live/jest-live.json --runInBand
