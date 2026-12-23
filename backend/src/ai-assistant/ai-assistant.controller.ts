import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AiAssistantService } from './ai-assistant.service';
import { ChatQuestionDto, GenerateReportDto } from './dto/assistant.dto';
import { RagService } from './rag.service';

@ApiTags('AI Assistant & RAG Diagnostics')
@Controller('api/assistant')
export class AiAssistantController {
  constructor(
    private readonly assistantService: AiAssistantService,
    private readonly ragService: RagService,
  ) {}

  @Post('report')
  @ApiOperation({
    summary:
      'Generate and persist a plain-Turkish Health & Optimization Report using SLCP + RAG + LLM',
  })
  generateReport(@Body() dto: GenerateReportDto) {
    return this.assistantService.generateReport(dto);
  }

  @Get('reports')
  @ApiOperation({ summary: 'List previously generated AI Health & Optimization Reports' })
  @ApiQuery({ name: 'host', required: false })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  getReports(@Query('host') host?: string, @Query('limit') limit?: string) {
    const maxRows = Math.min(100, Math.max(1, Number(limit) || 20));
    return this.assistantService.getReports(host, maxRows);
  }

  @Post('chat')
  @ApiOperation({
    summary: 'Ask a natural-language question about live hardware health & anomalies',
  })
  askAssistant(@Body() dto: ChatQuestionDto) {
    return this.assistantService.askAssistant(dto);
  }

  @Get('knowledge-base')
  @ApiOperation({
    summary: 'Inspect or search the curated RAG hardware fault knowledge base',
  })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'limit', required: false, example: 16 })
  searchKnowledgeBase(@Query('q') q?: string, @Query('limit') limit?: string) {
    const maxRows = Math.min(100, Math.max(1, Number(limit) || 16));
    return this.ragService.searchKnowledgeBase(q, maxRows);
  }
}
