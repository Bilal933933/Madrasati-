<?php

/*
 * تجهيز امتحان كتابة تجريبي لحمل القراءة/الكتابة (idempotent).
 *
 * يُنشئ — إن لم يوجد — أسئلة بنك الدرس وامتحانًا واحدًا عليه بعدد محاولات
 * كبير، لأن الهدف قياس الكتابة لا استنفاد المحاولات. المحاولات نفسها تُحذف
 * بعد كل تشغيل في load-tests/run.sh، فلا تتراكم.
 *
 * التشغيل: php load-tests/fixtures/exam-fixture.php
 */

use App\Domains\Exam\Models\BankQuestion;
use App\Domains\Exam\Models\ExamBlueprint;
use App\Domains\Exam\Services\ExamBankService;
use App\Domains\Exam\Services\ExamBlueprintService;
use App\Domains\Lesson\Models\Lesson;
use Database\Seeders\Data\ExamBank;

const LOAD_EXAM_TITLE = 'امتحان حمل — المبتدأ والخبر';
const LOAD_LESSON_TITLE = 'المبتدأ والخبر';

$backend = dirname(__DIR__, 2).'/albayan-backend';

require $backend.'/vendor/autoload.php';
$app = require $backend.'/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

function fail(string $message): never
{
    fwrite(STDERR, $message."\n");
    exit(1);
}

$lesson = Lesson::query()
    ->where('title', LOAD_LESSON_TITLE)
    ->whereHas('course.subject.grade', fn ($q) => $q->where('key', 'grade-4'))
    ->where('is_published', true)
    ->first();

if ($lesson === null) {
    fail('لم يُعثر على درس «'.LOAD_LESSON_TITLE.'» المنشور في الصف الرابع.');
}

$bankService = app(ExamBankService::class);
$blueprintService = app(ExamBlueprintService::class);

$existingQuestions = BankQuestion::query()->where('lesson_id', $lesson->id)->count();

if ($existingQuestions === 0) {
    $catalog = ExamBank::questions()[LOAD_LESSON_TITLE] ?? [];

    if ($catalog === []) {
        fail('لا توجد أسئلة بنك معرّفة للدرس «'.LOAD_LESSON_TITLE.'».');
    }

    foreach ($catalog as $question) {
        $bankService->createQuestion(array_merge($question, ['lesson_id' => $lesson->id]));
    }
}

$blueprint = ExamBlueprint::query()->where('title', LOAD_EXAM_TITLE)->first();

if ($blueprint === null) {
    $blueprint = $blueprintService->create([
        'exam_type' => 'lesson',
        'lesson_id' => $lesson->id,
        'title' => LOAD_EXAM_TITLE,
        'description' => 'امتحان تجريبي لقياس مسار بدء/إجابة/تسليم المحاولات.',
        'duration_minutes' => 30,
        'attempts_allowed' => 500,
        'easy_count' => 2,
        'medium_count' => 1,
        'hard_count' => 1,
        'pass_threshold_percent' => 50,
        'show_review_after_submit' => true,
        'is_active' => true,
        'requires_completion' => false,
    ]);
} else {
    $blueprint->update([
        'is_active' => true,
        'attempts_allowed' => max(500, $blueprint->attempts_allowed),
        'requires_completion' => false,
    ]);
}

echo json_encode([
    'lesson_id' => $lesson->id,
    'lesson_slug' => $lesson->slug,
    'blueprint_id' => $blueprint->id,
    'blueprint_title' => $blueprint->title,
    'bank_questions' => BankQuestion::query()->where('lesson_id', $lesson->id)->count(),
], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), "\n";
