/*
 * مجسّ الاسترجاع: يعمل خارج Jest (لأن Prisma يستخدم import() ديناميكيًا لا يعمل
 * داخل آلة Jest الافتراضية). يبني سياق Nest من dist، يسترجع ثلاثة أسئلة،
 * ويكتب retrieval.json ليقرأه اختبار القبول.
 */
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../../dist/app.module.js');
const { PrismaService } = require('../../dist/shared/prisma/prisma.service.js');
const { RagService } = require('../../dist/shared/knowledge/rag.service.js');

const CASES = [
  {
    label: 'نحو: الفاعل',
    question: 'ما هو الفاعل في الجملة الفعلية؟',
    subjectId: 43,
    terms: ['الفاعل', 'الفعل', 'الجملة'],
  },
  {
    label: 'علوم: أجزاء النبات',
    question: 'ما وظائف أجزاء النبات؟',
    subjectId: 46,
    terms: ['النبات', 'الجذور', 'الساق', 'الأوراق'],
  },
  {
    label: 'رياضيات: الكسور',
    question: 'كيف نجمع الكسور البسيطة؟',
    subjectId: 45,
    terms: ['الكسور', 'البسط', 'المقام'],
  },
];

async function main() {
  const artifactDir = process.env.LIVE_ARTIFACT_DIR || '/tmp/opencode';
  const email = process.env.LIVE_STUDENT_EMAIL || 'student@example.com';
  mkdirSync(artifactDir, { recursive: true });

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });

  try {
    const prisma = app.get(PrismaService, { strict: false });
    const rag = app.get(RagService, { strict: false });

    const user = await prisma.users.findFirst({
      where: { email },
      select: { id: true, role: true },
    });
    if (user === null) throw new Error(`لا مستخدم بالبريد ${email}`);

    const profile = await prisma.student_profiles.findUnique({
      where: { user_id: user.id },
      select: { grade_id: true },
    });
    const gradeId =
      profile?.grade_id != null ? Number(profile.grade_id) : null;

    const results = [];
    for (const testCase of CASES) {
      const startedAt = Date.now();
      const result = await rag.retrieve(testCase.question, {
        subjectId: testCase.subjectId,
        gradeId,
      });
      results.push({
        ...testCase,
        latencyMs: Date.now() - startedAt,
        result,
      });
    }

    writeFileSync(
      join(artifactDir, 'retrieval.json'),
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          userId: Number(user.id),
          gradeId,
          results,
        },
        null,
        2,
      ),
      'utf8',
    );
    process.stdout.write(
      `تم تسجيل ${results.length} عمليات استرجاع في ${artifactDir}/retrieval.json\n`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  process.stderr.write(`فشل مجسّ الاسترجاع: ${error.stack || error}\n`);
  process.exitCode = 1;
});
