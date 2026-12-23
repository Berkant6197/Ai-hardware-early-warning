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

  @ApiPropertyOptional({ enum: ['7d'], description: 'Include the selected device’s seven-day summary' })
  @IsOptional()
  @IsIn(['7d'])
  period?: '7d';

  @ApiPropertyOptional({
    enum: ['auto', 'gemini', 'openai', 'rag-local'],
    default: 'auto',
  })
  @IsOptional()
  @IsIn(['auto', 'gemini', 'openai', 'rag-local'])
  provider?: LlmProviderChoice;
}

export class ChatQuestionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  alertId?: number;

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

  @ApiPropertyOptional({ enum: ['7d'], description: 'Include the selected device’s seven-day summary' })
  @IsOptional()
  @IsIn(['7d'])
  period?: '7d';

  @ApiPropertyOptional({
    enum: ['auto', 'gemini', 'openai', 'rag-local'],
    default: 'auto',
  })
  @IsOptional()
  @IsIn(['auto', 'gemini', 'openai', 'rag-local'])
  provider?: LlmProviderChoice;
}
