import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Max, Min, MinLength } from 'class-validator';

export type LlmProviderChoice = 'auto' | 'gemini' | 'openai' | 'rag-local';

export class GenerateReportDto {
  @ApiPropertyOptional({ example: 'Berkant' })
  @IsOptional()
  @IsString()
  host?: string;

  @ApiPropertyOptional({ example: 15, default: 15 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  minutes?: number;

  @ApiPropertyOptional({
    enum: ['auto', 'gemini', 'openai', 'rag-local'],
    default: 'auto',
  })
  @IsOptional()
  @IsIn(['auto', 'gemini', 'openai', 'rag-local'])
  provider?: LlmProviderChoice;
}

export class ChatQuestionDto {
  @ApiProperty({
    example: 'Bilgisayarımın genel durumu nasıl, ekran kartımda veya diskimde risk var mı?',
  })
  @IsString()
  @MinLength(2)
  question: string;

  @ApiPropertyOptional({ example: 'Berkant' })
  @IsOptional()
  @IsString()
  host?: string;

  @ApiPropertyOptional({
    enum: ['auto', 'gemini', 'openai', 'rag-local'],
    default: 'auto',
  })
  @IsOptional()
  @IsIn(['auto', 'gemini', 'openai', 'rag-local'])
  provider?: LlmProviderChoice;
}
