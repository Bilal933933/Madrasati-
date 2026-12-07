#!/usr/bin/env bash
#
# تشغيل حمل كامل على Laravel + المساعد الذكي مع تنظيف الكتابات بعده.
#
#   LOAD_MODE=full LOAD_WRITE=1 AI_USERS=5 AI_THREADS_PER_USER=2 \
#   AI_DURATION_S=90 ./load-tests/run.sh
#
# يقلع الخادمين، يشغّل run-load.mjs، ثم يحذف كل ما كُتب في التشغيل:
# محادثات AI، إكمالات الدروس، محاولات الامتحان، والأوسمة المفتوحة.
# امتحان الكتابة نفسه (blueprint وأسئلة البنك) يبقى بعد التشغيل عمدًا.
set -euo pipefail

LOAD_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$LOAD_DIR/.." && pwd)
BACKEND="$ROOT/albayan-backend"
AI="$ROOT/albayan-ai-tutor"
ART="${LOAD_ARTIFACTS:-/tmp/opencode/load-run}"
BACKEND_PORT="${BACKEND_PORT:-8001}"
AI_PORT="${AI_PORT:-3101}"
mkdir -p "$ART"

envval() {
  sed -n "s/^$2=//p" "$1" | head -n 1 | tr -d '\r' | sed 's/^"//; s/"$//'
}

DB_HOST=$(envval "$BACKEND/.env" DB_HOST)
DB_PORT=$(envval "$BACKEND/.env" DB_PORT)
DB_USERNAME=$(envval "$BACKEND/.env" DB_USERNAME)
DB_PASSWORD=$(envval "$BACKEND/.env" DB_PASSWORD)
DB_DATABASE=$(envval "$BACKEND/.env" DB_DATABASE)
WORK_ROOT=$(envval "$AI/.env" AGENT_WORK_ROOT)
DSH_HOME=$(envval "$AI/.env" AGENT_DSH_HOME)

sql() {
  PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" \
    -U "$DB_USERNAME" -d "$DB_DATABASE" -Atc "$1"
}

BEFORE_THREAD=$(sql "select coalesce(max(id),0) from chat_threads;")
BEFORE_COMPLETION=$(sql "select coalesce(max(id),0) from lesson_completions;")
BEFORE_ATTEMPT=$(sql "select coalesce(max(id),0) from exam_attempts;")
BEFORE_ACHIEVEMENT=$(sql "select coalesce(max(id),0) from user_achievements;")
echo "markers: thread=$BEFORE_THREAD completion=$BEFORE_COMPLETION attempt=$BEFORE_ATTEMPT achievement=$BEFORE_ACHIEVEMENT"

SECRET=$(openssl rand -hex 24)
BACKEND_PID=""
AI_PID=""

cleanup() {
  local status=$?
  for pid in "$AI_PID" "$BACKEND_PID"; do
    [ -n "$pid" ] && kill -- "-$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true

  local ids
  ids=$(sql "select id from chat_threads where id > $BEFORE_THREAD;" 2>/dev/null || true)
  for id in $ids; do
    rm -rf "$WORK_ROOT/thread-$id" 2>/dev/null || true
    find "$DSH_HOME/sessions" -maxdepth 1 -name "*thread-$id--*" -exec rm -rf {} + 2>/dev/null || true
  done

  sql "delete from chat_threads where id > $BEFORE_THREAD;" >/dev/null 2>&1 || true
  sql "delete from exam_attempts where id > $BEFORE_ATTEMPT;" >/dev/null 2>&1 || true
  sql "delete from lesson_completions where id > $BEFORE_COMPLETION;" >/dev/null 2>&1 || true
  sql "delete from user_achievements where id > $BEFORE_ACHIEVEMENT;" >/dev/null 2>&1 || true
  echo "cleanup-done"
  return "$status"
}
trap cleanup EXIT INT TERM

if [ "${LOAD_WRITE:-0}" = "1" ]; then
  php "$LOAD_DIR/fixtures/exam-fixture.php"
fi

if [ ! -f "$AI/dist/main.js" ]; then
  (cd "$AI" && npm run build)
fi

wait_http() {
  local url=$1 label=$2 log=$3
  for _ in $(seq 1 90); do
    local code
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$url" || true)
    if [ -n "$code" ] && [ "$code" != "000" ]; then
      return 0
    fi
    sleep 1
  done
  echo "تعذّر إقلاع $label"
  tail -30 "$log"
  return 1
}

setsid bash -c "cd \"$BACKEND\" && exec env AI_SERVICE_SECRET=\"$SECRET\" APP_URL=\"http://127.0.0.1:$BACKEND_PORT\" PHP_CLI_SERVER_WORKERS=\"${PHP_WORKERS:-12}\" php artisan serve --host=127.0.0.1 --port=$BACKEND_PORT --no-reload" >"$ART/backend.log" 2>&1 &
BACKEND_PID=$!

setsid bash -c "cd \"$AI\" && exec env AI_SERVICE_SECRET=\"$SECRET\" PORT=$AI_PORT AGENT_RUNTIME_ENABLED=true AGENT_RUNTIME_MAX_SESSIONS=\"${AI_MAX_SESSIONS:-4}\" AGENT_RUNTIME_MAX_SESSIONS_PER_USER=\"${AI_MAX_PER_USER:-3}\" AGENT_RUNTIME_MAX_PENDING_PER_USER=\"${AI_MAX_PENDING:-3}\" AGENT_RUNTIME_PROMPT_TIMEOUT_MS=\"${AI_PROMPT_TIMEOUT_MS:-120000}\" node dist/main.js" >"$ART/ai.log" 2>&1 &
AI_PID=$!

wait_http "http://127.0.0.1:$BACKEND_PORT/up" "Laravel" "$ART/backend.log"
wait_http "http://127.0.0.1:$AI_PORT/api/agent/metrics" "AI" "$ART/ai.log"

cd "$LOAD_DIR"
AI_TUTOR_HOST="http://127.0.0.1:$AI_PORT" \
MADRASATI_HOST="http://127.0.0.1:$BACKEND_PORT" \
MADRASATI_ORIGIN="http://127.0.0.1:$BACKEND_PORT" \
LOAD_MODE="${LOAD_MODE:-full}" \
LOAD_WRITE="${LOAD_WRITE:-0}" \
LOAD_EXAM_TITLE="${LOAD_EXAM_TITLE:-امتحان حمل — المبتدأ والخبر}" \
LOAD_AI_MAX_PER_MIN="${LOAD_AI_MAX_PER_MIN:-}" \
AI_USERS="${AI_USERS:-3}" \
AI_THREADS_PER_USER="${AI_THREADS_PER_USER:-1}" \
AI_DURATION_S="${AI_DURATION_S:-60}" \
AI_MIN_DELAY_MS="${AI_MIN_DELAY_MS:-1000}" \
AI_MAX_DELAY_MS="${AI_MAX_DELAY_MS:-3000}" \
AI_LOAD_REPORT="$ART/ai-load-report.json" \
node run-load.mjs
