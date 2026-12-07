import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** جواب الطالب على سؤال واحد من `user-question`. */
export class UserAnswerItemDto {
  @IsString({ message: 'معرّف السؤال يجب أن يكون نصاً.' })
  @MaxLength(120, { message: 'معرّف السؤال أطول من الحد.' })
  id!: string;

  @IsArray({ message: 'الاختيارات يجب أن تكون قائمة.' })
  @ArrayMaxSize(20, { message: 'عدد الاختيارات يتجاوز الحد.' })
  @IsString({ each: true, message: 'كل اختيار يجب أن يكون نصاً.' })
  @MaxLength(200, { each: true, message: 'نص الاختيار أطول من الحد.' })
  selected!: string[];

  @IsOptional()
  @IsString({ message: 'النص الحر يجب أن يكون نصاً.' })
  @MaxLength(1000, { message: 'النص الحر يتجاوز الحد.' })
  custom?: string;
}

/** حمولة حدث `user-answer` — جواب الطالب على أسئلة النموذج. */
export class UserAnswerDto {
  @IsString({ message: 'معرّف الطلب مطلوب.' })
  @MaxLength(120, { message: 'معرّف الطلب أطول من الحد.' })
  requestId!: string;

  @Type(() => Number)
  @IsNumber({}, { message: 'معرف الجلسة يجب أن يكون رقماً.' })
  @Min(1, { message: 'معرف الجلسة يجب أن يكون رقماً موجباً.' })
  threadId!: number;

  @IsArray({ message: 'الأجوبة يجب أن تكون قائمة.' })
  @ArrayMinSize(1, { message: 'لا يوجد جواب.' })
  @ArrayMaxSize(10, { message: 'عدد الأجوبة يتجاوز الحد.' })
  @ValidateNested({ each: true })
  @Type(() => UserAnswerItemDto)
  answers!: UserAnswerItemDto[];
}
