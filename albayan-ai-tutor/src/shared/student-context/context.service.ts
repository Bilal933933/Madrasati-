import { Injectable } from '@nestjs/common';
import { AppError } from '../common/errors/app-error.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  StudentContext,
  StudentDataCategory,
  StudentProfileContext,
  StudentQuestionData,
} from './context.types.js';
import { PerformanceService } from './performance.service.js';
import { ProgressService } from './progress.service.js';

@Injectable()
export class ContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly progress: ProgressService,
    private readonly performance: PerformanceService,
  ) {}

  async getStudentProfileContext(
    userId: number,
  ): Promise<StudentProfileContext> {
    const [user, profile] = await Promise.all([
      this.prisma.users.findUnique({
        where: { id: userId },
        select: { name: true, role: true },
      }),
      this.prisma.student_profiles.findUnique({
        where: { user_id: userId },
        select: {
          grade_id: true,
          semester_id: true,
          last_subject_id: true,
          grades: {
            select: { name: true, stages: { select: { name: true } } },
          },
          semesters: { select: { name: true } },
          subjects: { select: { name: true } },
        },
      }),
    ]);

    if (!user || user.role !== 'student') {
      throw this.studentNotFoundError(userId);
    }

    return {
      student: { name: user.name },
      placement: {
        gradeId: profile?.grade_id != null ? Number(profile.grade_id) : null,
        gradeName: profile?.grades?.name ?? null,
        stageName: profile?.grades?.stages?.name ?? null,
        semesterName: profile?.semesters?.name ?? null,
        currentSubjectId:
          profile?.last_subject_id != null
            ? Number(profile.last_subject_id)
            : null,
        currentSubjectName: profile?.subjects?.name ?? null,
      },
    };
  }

  async getStudentQuestionData(
    userId: number,
    category: StudentDataCategory,
  ): Promise<StudentQuestionData> {
    switch (category) {
      case 'performance':
        return {
          category,
          data: await this.performance.summary(userId),
        };
      case 'progress': {
        const [completedCount, perSubject, lastLesson, dailyStreak] =
          await Promise.all([
            this.progress.completedCount(userId),
            this.progress.perSubject(userId),
            this.progress.lastLesson(userId),
            this.progress.dailyStreak(userId),
          ]);
        return {
          category,
          data: { completedCount, perSubject, lastLesson, dailyStreak },
        };
      }
      case 'weakAreas':
        return {
          category,
          data: await this.performance.weakAreas(userId),
        };
      case 'achievements': {
        const achievements = await this.prisma.user_achievements.findMany({
          where: { user_id: userId },
          select: {
            unlocked_at: true,
            achievements: { select: { id: true, title: true } },
          },
          orderBy: { unlocked_at: 'desc' },
        });
        return {
          category,
          data: achievements.map((item) => ({
            id: Number(item.achievements.id),
            title: item.achievements.title,
            unlockedAt: item.unlocked_at?.toISOString() ?? null,
          })),
        };
      }
    }
  }

  /**
   * يجمّع صورة الطالب الكاملة من PostgreSQL بقراءات مستقلة متوازية (Promise.all).
   * لا يُستخدم $transaction لأن كل القراءات SELECT مستقلة والسرعة أولوية.
   */
  async getStudentContext(userId: number): Promise<StudentContext> {
    const [user, profile, achievements, progress, perf] = await Promise.all([
      this.prisma.users.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
        },
      }),
      this.prisma.student_profiles.findUnique({
        where: { user_id: userId },
        select: {
          grade_id: true,
          semester_id: true,
          last_subject_id: true,
          grades: {
            select: { name: true, stages: { select: { name: true } } },
          },
          semesters: { select: { name: true } },
          subjects: { select: { name: true } },
        },
      }),
      this.prisma.user_achievements.findMany({
        where: { user_id: userId },
        select: {
          unlocked_at: true,
          achievements: { select: { id: true, title: true } },
        },
        orderBy: { unlocked_at: 'desc' },
      }),
      Promise.all([
        this.progress.completedCount(userId),
        this.progress.perSubject(userId),
        this.progress.lastLesson(userId),
        this.progress.dailyStreak(userId),
      ]),
      Promise.all([
        this.performance.summary(userId),
        this.performance.weakAreas(userId),
      ]),
    ]);

    if (!user || user.role !== 'student') {
      throw this.studentNotFoundError(userId);
    }

    const [completedCount, perSubject, lastLesson, dailyStreak] = progress;
    const [summary, weakAreas] = perf;

    return {
      student: {
        id: Number(user.id),
        name: user.name,
        email: user.email,
        role: user.role,
      },
      placement: {
        gradeId: profile?.grade_id != null ? Number(profile.grade_id) : null,
        gradeName: profile?.grades?.name ?? null,
        stageName: profile?.grades?.stages?.name ?? null,
        semesterName: profile?.semesters?.name ?? null,
        currentSubjectId:
          profile?.last_subject_id != null
            ? Number(profile.last_subject_id)
            : null,
        currentSubjectName: profile?.subjects?.name ?? null,
      },
      progress: {
        completedCount,
        perSubject,
        lastLesson,
        dailyStreak,
      },
      performance: {
        attemptsCount: summary.attemptsCount,
        passedCount: summary.passedCount,
        averageScore: summary.averageScore,
        bestScore: summary.bestScore,
        weakestExamType: summary.weakestExamType,
      },
      weakAreas,
      achievements: achievements.map((a) => ({
        id: Number(a.achievements.id),
        title: a.achievements.title,
        unlockedAt: a.unlocked_at ? a.unlocked_at.toISOString() : null,
      })),
    };
  }

  private studentNotFoundError(userId: number): AppError {
    return new AppError({
      code: ErrorCode.NOT_FOUND,
      status: 404,
      userMessage: 'لم يتم العثور على حساب الطالب.',
      details: `Student not found or wrong role (id=${userId})`,
    });
  }
}
