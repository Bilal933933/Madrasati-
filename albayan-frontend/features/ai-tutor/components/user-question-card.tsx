"use client";

import { useState } from "react";
import { HelpCircle, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import type {
  AiUserQuestionAnswer,
  AiUserQuestionPayload,
} from "../types/ai-chat.types";

/**
 * بطاقة سؤال المعلم على الطالب (`ask_user_question`):
 * خيارات جاهزة تُرسل بنقرة واحدة عند وجود سؤال واحد، أو زر تأكيد عند تعدد الأسئلة.
 * DSH يطلب جوابًا واحدًا يغطي كل الأسئلة، لذلك لا يُرسل أي جواب قبل اكتمالها.
 */
export function UserQuestionCard({
  payload,
  onAnswer,
}: {
  payload: AiUserQuestionPayload;
  onAnswer: (requestId: string, answers: AiUserQuestionAnswer[]) => void;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});

  const single = payload.questions.length === 1;

  function buildAnswers(): AiUserQuestionAnswer[] {
    return payload.questions.map((question) => {
      const text = (custom[question.id] ?? "").trim();
      const picked = selected[question.id] ?? [];
      return {
        id: question.id,
        selected: picked,
        ...(text ? { custom: text } : {}),
      };
    });
  }

  function complete(answers: AiUserQuestionAnswer[]): boolean {
    return answers.every(
      (answer) => answer.selected.length > 0 || Boolean(answer.custom)
    );
  }

  function submit(): void {
    const answers = buildAnswers();
    if (!complete(answers)) return;
    onAnswer(payload.requestId, answers);
  }

  function pick(questionId: string, label: string, multiSelect?: boolean): void {
    const next = multiSelect
      ? {
          ...selected,
          [questionId]: (selected[questionId] ?? []).includes(label)
            ? (selected[questionId] ?? []).filter((item) => item !== label)
            : [...(selected[questionId] ?? []), label],
        }
      : { ...selected, [questionId]: [label] };
    setSelected(next);

    // سؤال واحد باختيار مفرد: نقرة واحدة تكفي، بلا زر تأكيد إضافي.
    if (single && !multiSelect) {
      onAnswer(payload.requestId, [
        { id: questionId, selected: [label] },
      ]);
    }
  }

  const answers = buildAnswers();
  const ready = complete(answers);

  return (
    <div className="flex w-full flex-col items-start gap-2" dir="rtl">
      <span className="flex items-center gap-1.5 px-1 text-xs font-semibold text-foreground/70">
        <Sparkles className="size-3.5" aria-hidden />
        المعلم الذكي
      </span>

      <div className="w-full max-w-[85%] rounded-2xl rounded-tr-sm border border-primary/25 bg-card px-4 py-4 shadow-sm">
        <p className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
          <HelpCircle className="size-4 text-primary" aria-hidden />
          يحتاج المعلم معلومة قبل أن يكمل
        </p>

        <div className="flex flex-col gap-4">
          {payload.questions.map((question) => {
            const chosen = selected[question.id] ?? [];
            const hasOptions = (question.options?.length ?? 0) > 0;

            return (
              <div key={question.id} className="flex flex-col gap-2">
                {question.header ? (
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-foreground/50">
                    {question.header}
                  </span>
                ) : null}

                <p className="text-sm text-foreground/90">{question.question}</p>
                {question.detail ? (
                  <p className="text-xs text-foreground/60">{question.detail}</p>
                ) : null}

                {hasOptions ? (
                  <div
                    className="flex flex-wrap gap-2"
                    role="group"
                    aria-label={question.question}
                  >
                    {question.options?.map((option) => {
                      const active = chosen.includes(option.label);
                      return (
                        <button
                          key={option.label}
                          type="button"
                          onClick={() =>
                            pick(question.id, option.label, question.multiSelect)
                          }
                          aria-pressed={question.multiSelect ? active : undefined}
                          title={option.description}
                          className={`rounded-xl border px-3 py-2 text-start text-sm transition-colors ${
                            active
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-border bg-background hover:border-primary/40"
                          }`}
                        >
                          <span className="block font-medium">{option.label}</span>
                          {option.description ? (
                            <span className="block text-xs text-foreground/60">
                              {option.description}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={custom[question.id] ?? ""}
                    onChange={(event) =>
                      setCustom((prev) => ({
                        ...prev,
                        [question.id]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        submit();
                      }
                    }}
                    placeholder={
                      hasOptions ? "أو اكتب إجابتك…" : "اكتب إجابتك…"
                    }
                    aria-label={`إجابة سؤالك: ${question.question}`}
                    maxLength={1000}
                    className="h-9 flex-1 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-primary/50"
                  />
                  {single ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={submit}
                      disabled={!ready}
                    >
                      إرسال
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {!single ? (
          <Button size="sm" className="mt-4 w-fit" onClick={submit} disabled={!ready}>
            تأكيد الإجابات
          </Button>
        ) : null}
      </div>
    </div>
  );
}
