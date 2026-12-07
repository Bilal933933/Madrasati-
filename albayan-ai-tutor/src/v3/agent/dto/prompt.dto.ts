import { IsString, MaxLength, MinLength } from 'class-validator';

/** جسم POST /api/agent/threads/:threadId/prompt — نص واحد بحد أعلى صريح. */
export class AgentPromptDto {
  @IsString({ message: 'النص يجب أن يكون نصاً.' })
  @MinLength(1, { message: 'النص مطلوب.' })
  @MaxLength(8000, { message: 'النص يتجاوز الحد المسموح (8000 حرف).' })
  text!: string;
}
