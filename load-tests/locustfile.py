"""Concurrent multi-persona load & flow tests for Madrasati (albayan-backend & optional albayan-ai-tutor)."""

from __future__ import annotations

import os
import random
from typing import Any
from urllib.parse import unquote

from locust import HttpUser, SequentialTaskSet, between, task

ORIGIN = os.getenv("MADRASATI_ORIGIN", "http://localhost:3000").rstrip("/")
STUDENT_EMAIL = os.getenv("MADRASATI_STUDENT_EMAIL", "student@example.com")
STUDENT_PASSWORD = os.getenv("MADRASATI_STUDENT_PASSWORD", "password")
ADMIN_EMAIL = os.getenv("MADRASATI_ADMIN_EMAIL", "admin@example.com")
ADMIN_PASSWORD = os.getenv("MADRASATI_ADMIN_PASSWORD", "password")
AI_TUTOR_HOST = os.getenv("AI_TUTOR_HOST", "").rstrip("/")


def _parse_account_pool(raw: str, fallback_email: str, fallback_password: str) -> list[tuple[str, str]]:
    """Parse comma-separated email:password pairs to distribute logins across accounts."""
    accounts: list[tuple[str, str]] = []
    for entry in raw.split(","):
        entry = entry.strip()
        if ":" in entry:
            email, password = entry.split(":", 1)
            accounts.append((email.strip(), password))
    return accounts or [(fallback_email, fallback_password)]


STUDENT_ACCOUNTS = _parse_account_pool(
    os.getenv("MADRASATI_STUDENT_ACCOUNTS", ""),
    STUDENT_EMAIL,
    STUDENT_PASSWORD,
)


def _extract_list(payload: Any) -> list[dict[str, Any]]:
    """Normalize Laravel Resource (`{'data': [...]}`) or bare list responses."""
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict) and isinstance(payload.get("data"), list):
        return [item for item in payload["data"] if isinstance(item, dict)]
    return []


class MadrasatiBaseUser(HttpUser):
    """Shared Sanctum SPA cookie, XSRF header, and JSON request helpers."""

    abstract = True
    wait_time = between(1, 3)

    def on_start(self) -> None:
        self.is_authenticated = False

    def _base_headers(self) -> dict[str, str]:
        return {
            "Accept": "application/json",
            "Origin": ORIGIN,
            "Referer": f"{ORIGIN}/",
        }

    def _xsrf_headers(self) -> dict[str, str]:
        headers = self._base_headers()
        xsrf_cookie = self.client.cookies.get("XSRF-TOKEN")
        if xsrf_cookie:
            headers["X-XSRF-TOKEN"] = unquote(xsrf_cookie)
        return headers

    def _get_json(
        self,
        path: str,
        *,
        name: str | None = None,
        allowed_statuses: tuple[int, ...] = (200,),
        headers: dict[str, str] | None = None,
    ) -> tuple[int, Any]:
        req_headers = headers if headers is not None else self._base_headers()
        with self.client.get(
            path,
            name=name or path,
            headers=req_headers,
            catch_response=True,
        ) as resp:
            if resp.status_code not in allowed_statuses:
                resp.failure(f"Unexpected status {resp.status_code} on GET {path}")
                return resp.status_code, None
            resp.success()
            try:
                return resp.status_code, resp.json()
            except ValueError:
                return resp.status_code, None

    def _mutate_json(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
        name: str | None = None,
        allowed_statuses: tuple[int, ...] = (200, 201),
        headers: dict[str, str] | None = None,
    ) -> tuple[int, Any]:
        req_headers = headers if headers is not None else self._xsrf_headers()
        request_fn = getattr(self.client, method.lower())
        with request_fn(
            path,
            json=json_body,
            name=name or path,
            headers=req_headers,
            catch_response=True,
        ) as resp:
            if resp.status_code not in allowed_statuses:
                resp.failure(f"Unexpected status {resp.status_code} on {method.upper()} {path}")
                return resp.status_code, None
            resp.success()
            try:
                return resp.status_code, resp.json()
            except ValueError:
                return resp.status_code, None

    def _login_sanctum(self, email: str, password: str) -> bool:
        """Fetch CSRF cookie and log in once per virtual user (respecting /api/login throttle:5,1)."""
        status, _ = self._get_json(
            "/sanctum/csrf-cookie",
            name="/sanctum/csrf-cookie",
            allowed_statuses=(200, 204),
        )
        if status not in (200, 204):
            self.is_authenticated = False
            return False

        login_status, _ = self._mutate_json(
            "post",
            "/api/login",
            json_body={"email": email, "password": password},
            name="/api/login",
            # Allow 429 to be reported explicitly without crashing subsequent checks.
            allowed_statuses=(200,),
        )
        self.is_authenticated = login_status == 200
        return self.is_authenticated


class VisitorExploreFlow(SequentialTaskSet):
    """Unauthenticated visitor walking the curriculum tree and previewing a lesson."""

    @task
    def browse_curriculum(self) -> None:
        _, stages_payload = self.user._get_json("/api/explore/stages")
        stages = _extract_list(stages_payload)
        if not stages:
            return

        stage_key = random.choice(stages).get("key")
        if not stage_key:
            return

        _, grades_payload = self.user._get_json(
            f"/api/explore/stages/{stage_key}/grades",
            name="/api/explore/stages/{stageKey}/grades",
        )
        grades = _extract_list(grades_payload)
        if not grades:
            return

        grade_key = random.choice(grades).get("key")
        if not grade_key:
            return

        _, semesters_payload = self.user._get_json(
            f"/api/explore/stages/{stage_key}/grades/{grade_key}/semesters",
            name="/api/explore/stages/{stageKey}/grades/{gradeKey}/semesters",
        )
        semesters = _extract_list(semesters_payload)
        if not semesters:
            return

        semester_key = random.choice(semesters).get("key")
        if not semester_key:
            return

        _, subjects_payload = self.user._get_json(
            f"/api/explore/stages/{stage_key}/grades/{grade_key}/semesters/{semester_key}/subjects",
            name="/api/explore/stages/.../subjects",
        )
        subjects = _extract_list(subjects_payload)
        if not subjects:
            return

        subject_slug = random.choice(subjects).get("slug")
        if not subject_slug:
            return

        _, subject_detail = self.user._get_json(
            f"/api/explore/subjects/{subject_slug}",
            name="/api/explore/subjects/{slug}",
        )
        subject_data = subject_detail.get("data") if isinstance(subject_detail, dict) else None
        units = subject_data.get("units", []) if isinstance(subject_data, dict) else []
        lessons = [
            lesson
            for unit in units
            if isinstance(unit, dict)
            for lesson in unit.get("lessons", [])
            if isinstance(lesson, dict) and lesson.get("slug")
        ]
        if lessons:
            lesson_slug = random.choice(lessons)["slug"]
            self.user._get_json(
                f"/api/lessons/{lesson_slug}/preview",
                name="/api/lessons/{slug}/preview",
            )


class VisitorPersona(MadrasatiBaseUser):
    """Unauthenticated visitor browsing public landing/explore endpoints."""

    weight = 4
    tasks = [VisitorExploreFlow]

    @task(2)
    def view_trial(self) -> None:
        self._get_json("/api/trial", allowed_statuses=(200, 404))


class StudentPersona(MadrasatiBaseUser):
    """Authenticated student reading home, studying lessons, and taking exams."""

    weight = 3

    def on_start(self) -> None:
        super().on_start()
        email, password = random.choice(STUDENT_ACCOUNTS)
        self._login_sanctum(email, password)

    @task(3)
    def view_home_and_profile(self) -> None:
        if not self.is_authenticated:
            return
        self._get_json("/api/user")
        self._get_json("/api/student/home", allowed_statuses=(200, 404))

    @task(3)
    def study_lesson_flow(self) -> None:
        if not self.is_authenticated:
            return
        _, lessons_payload = self._get_json("/api/lessons")
        lessons = _extract_list(lessons_payload)
        slugs = [lesson["slug"] for lesson in lessons if lesson.get("slug")]
        if not slugs:
            return

        slug = random.choice(slugs)
        self._get_json(f"/api/lessons/{slug}", name="/api/lessons/{slug}")
        self._mutate_json(
            "post",
            f"/api/student/lessons/{slug}/start",
            name="/api/student/lessons/{slug}/start",
            allowed_statuses=(200, 201),
        )
        self._mutate_json(
            "post",
            f"/api/student/lessons/{slug}/complete",
            name="/api/student/lessons/{slug}/complete",
            allowed_statuses=(200, 201),
        )

    @task(2)
    def check_achievements_and_exams(self) -> None:
        if not self.is_authenticated:
            return
        self._get_json("/api/achievements")
        self._get_json("/api/exams")
        self._get_json("/api/exams/attempts")

    @task(1)
    def attempt_exam_flow(self) -> None:
        if not self.is_authenticated:
            return
        _, exams_payload = self._get_json("/api/exams")
        exams = _extract_list(exams_payload)
        unlocked = [
            exam for exam in exams if exam.get("id") and (exam.get("unlock_progress") or 0) >= 100
        ]
        if not unlocked:
            return

        exam_id = random.choice(unlocked)["id"]
        status, attempt_payload = self._mutate_json(
            "post",
            f"/api/exams/{exam_id}/start",
            name="/api/exams/{id}/start",
            # 403/422 can occur naturally when max_attempts is exhausted during sustained runs.
            allowed_statuses=(201, 403, 422),
        )
        if status != 201 or not isinstance(attempt_payload, dict):
            return

        attempt = attempt_payload.get("data", {})
        attempt_id = attempt.get("id")
        if not attempt_id:
            return

        questions = attempt.get("questions", [])
        if questions:
            first_q = questions[0]
            q_id = first_q.get("id")
            q_type = first_q.get("type")
            answer_body: dict[str, Any] | None = None
            if q_type == "mcq" and first_q.get("options"):
                answer_body = {"selected_option_id": first_q["options"][0]["id"]}
            elif q_type == "true_false":
                answer_body = {"selected_boolean": True}

            if q_id and answer_body:
                self._mutate_json(
                    "put",
                    f"/api/exams/attempts/{attempt_id}/questions/{q_id}",
                    json_body=answer_body,
                    name="/api/exams/attempts/{attemptId}/questions/{questionId}",
                    allowed_statuses=(200,),
                )

        self._mutate_json(
            "post",
            f"/api/exams/attempts/{attempt_id}/submit",
            name="/api/exams/attempts/{attemptId}/submit",
            allowed_statuses=(200,),
        )
        self._get_json(
            f"/api/exams/attempts/{attempt_id}/results",
            name="/api/exams/attempts/{attemptId}/results",
            allowed_statuses=(200, 403),
        )


class AdminPersona(MadrasatiBaseUser):
    """Authenticated admin inspecting analytics, users, settings, and curriculum."""

    weight = 1

    def on_start(self) -> None:
        super().on_start()
        self._login_sanctum(ADMIN_EMAIL, ADMIN_PASSWORD)

    @task(3)
    def inspect_dashboard(self) -> None:
        if not self.is_authenticated:
            return
        self._get_json("/api/admin/analytics/summary")
        self._get_json("/api/admin/users")
        self._get_json("/api/admin/settings")

    @task(2)
    def browse_admin_resources(self) -> None:
        if not self.is_authenticated:
            return
        self._get_json("/api/admin/stages")
        self._get_json("/api/admin/lessons")
        self._get_json("/api/admin/exam-blueprints")


if AI_TUTOR_HOST:

    AI_TUTOR_QUESTIONS = [
        "ما هو الفاعل في الجملة الفعلية؟",
        "ما وظائف أجزاء النبات؟",
        "كيف نجمع الكسور البسيطة؟",
        "اشرح الفرق بين المبتدأ والخبر بمثال.",
    ]

    class AiTutorPersona(MadrasatiBaseUser):
        """Student requesting an AI ticket from Laravel and conversing with albayan-ai-tutor v3."""

        weight = 1

        def on_start(self) -> None:
            super().on_start()
            self.ai_token: str | None = None
            self.thread_id: Any = None
            email, password = random.choice(STUDENT_ACCOUNTS)
            if not self._login_sanctum(email, password):
                return

            status, payload = self._mutate_json(
                "post",
                "/api/ai/session",
                name="/api/ai/session",
                allowed_statuses=(200,),
            )
            if status == 200 and isinstance(payload, dict):
                self.ai_token = payload.get("token")

        def on_stop(self) -> None:
            if not self.ai_token or not self.thread_id:
                return
            # v3: DELETE يوقف جلسة DSH ثم يحذف الصف. قد يعيد 503 إن لم يُضبط
            # جسر الحذف في بيئة الاختبار، فلا نُفشل قياس الحمل بسببه.
            self._mutate_json(
                "delete",
                f"{AI_TUTOR_HOST}/api/threads/{self.thread_id}",
                name="ai:/api/threads/{threadId}",
                allowed_statuses=(200, 404, 503),
                headers=self._ai_headers(),
            )

        def _ai_headers(self) -> dict[str, str]:
            headers = {"Accept": "application/json", "Content-Type": "application/json"}
            if self.ai_token:
                headers["Authorization"] = f"Bearer {self.ai_token}"
            return headers

        @task(1)
        def check_ai_metrics(self) -> None:
            if not self.ai_token:
                return
            self._get_json(
                f"{AI_TUTOR_HOST}/api/agent/metrics",
                name="ai:/api/agent/metrics",
                headers=self._ai_headers(),
            )

        @task(2)
        def prompt_agent_thread(self) -> None:
            if not self.ai_token:
                return
            if not self.thread_id:
                status, thread_payload = self._mutate_json(
                    "post",
                    f"{AI_TUTOR_HOST}/api/threads",
                    json_body={},
                    name="ai:/api/threads",
                    allowed_statuses=(200, 201),
                    headers=self._ai_headers(),
                )
                if status in (200, 201) and isinstance(thread_payload, dict):
                    self.thread_id = thread_payload.get("id")

            if not self.thread_id:
                return

            self._mutate_json(
                "post",
                f"{AI_TUTOR_HOST}/api/agent/threads/{self.thread_id}/prompt",
                json_body={"text": random.choice(AI_TUTOR_QUESTIONS)},
                name="ai:/api/agent/threads/{threadId}/prompt",
                allowed_statuses=(200,),
                headers=self._ai_headers(),
            )
