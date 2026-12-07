import { Transform, Type } from 'class-transformer';
import {
  IsNotEmpty,
  IsNumber,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/** حمولة حدث `question` على قناة البث — نفس شكل قناة v2 حتى تعمل الواجهة بلا تعديل. */
export class AgentQuestionDto {
  @Type(() => Number)
  @IsNumber({}, { message: 'معرف الجلسة يجب أن يكون رقماً.' })
  @Min(1, { message: 'معرف الجلسة يجب أن يكون رقماً موجباً.' })
  threadId: number;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : undefined,
  )
  @IsNotEmpty({ message: 'السؤال لا يمكن أن يكون فارغاً.' })
  @IsString({ message: 'السؤال يجب أن يكون نصاً.' })
  @MinLength(1, { message: 'السؤال مطلوب.' })
  @MaxLength(8000, { message: 'السؤال يتجاوز الحد المسموح (8000 حرف).' })
  question: string;
}
