import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AnomalyDetectorService } from '../analysis/anomaly-detector.service';
import { HealthScoreService } from '../analysis/health-score.service';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';
import { ChatQuestionDto, GenerateReportDto } from './dto/assistant.dto';
import { HealthReport } from './entities/health-report.entity';
import { LlmProviderService } from './llm-provider.service';
import { RagService } from './rag.service';
import {
  buildChatPrompt,
  buildReportPrompt,
  DiagnosticContext,
  estimateTokens,
} from './slcp-prompt.builder';

@Injectable()
export class AiAssistantService {
  constructor(
    @InjectRepository(HealthReport)
    private readonly reportRepo: Repository<HealthReport>,
    @InjectRepository(TelemetrySnapshot)
    private readonly snapshotRepo: Repository<TelemetrySnapshot>,
    @InjectRepository(TelemetrySummary)
    private readonly summaryRepo: Repository<TelemetrySummary>,
    @InjectRepository(HardwareErrorEvent)
    private readonly errorRepo: Repository<HardwareErrorEvent>,
    private readonly healthScoreService: HealthScoreService,
    private readonly anomalyDetector: AnomalyDetectorService,
    private readonly ragService: RagService,
    private readonly llmProvider: LlmProviderService,
  ) {}

  async buildDiagnosticContext(
    host?: string,
    minutes = 15,
    userQuestion?: string,
  ): Promise<DiagnosticContext> {
    const latest = await this.snapshotRepo.findOne({
      where: host ? { host } : {},
      order: { id: 'DESC' },
    });

    const resolvedHost = host || latest?.host || 'localhost';
    const health = await this.healthScoreService.getHealthScore(resolvedHost, minutes);
    const alerts = await this.anomalyDetector.getAlerts({
      host: resolvedHost,
      unacknowledgedOnly: false,
      limit: 8,
    });
    const recentErrors = await this.errorRepo.find({
      where: { host: resolvedHost },
      order: { id: 'DESC' },
      take: 8,
    });
    const summaries = await this.summaryRepo.find({
      where: { host: resolvedHost },
      order: { id: 'DESC' },
      take: 5,
    });

    let hostProfile: DiagnosticContext['hostProfile'] = {
      gpuName: latest?.gpuName || undefined,
      ramTotalGb: latest?.ramTotalGb || undefined,
    };
    if (latest?.rawPayloadJson) {
      try {
        const raw = JSON.parse(latest.rawPayloadJson);
        hostProfile = {
          cpuModel: raw?.host_profile?.cpu_model,
          gpuName: latest.gpuName || raw?.gpu?.[0]?.name,
          ramTotalGb: latest.ramTotalGb,
          os: raw?.host_profile?.os,
        };
      } catch {
        // Ignore malformed JSON
      }
    }

    const ragMatches = this.ragService.retrieveContext({
      alertCategories: alerts.map((a) => a.category),
      eventIds: recentErrors.map((e) => e.eventId),
      sources: recentErrors.map((e) => e.source),
      userQuestion,
      topK: 4,
    });

    return {
      host: resolvedHost,
      generatedAtIso: new Date().toISOString(),
      hostProfile,
      latestSnapshot: latest
        ? {
            timestampIso: latest.timestampIso,
            cpuUsagePct: latest.cpuUsagePct,
            ramUsagePct: latest.ramUsagePct,
            ramUsedGb: latest.ramUsedGb,
            ramTotalGb: latest.ramTotalGb,
            gpuLoadPct: latest.gpuLoadPct,
            gpuTempC: latest.gpuTempC,
            gpuVramPct: latest.gpuVramPct,
            gpuPowerW: latest.gpuPowerW,
            gpuFanPct: latest.gpuFanPct,
            diskMaxUsagePct: latest.diskMaxUsagePct,
            diskReadMbS: latest.diskReadMbS,
            diskWriteMbS: latest.diskWriteMbS,
          }
        : null,
      healthScore: {
        score: health.score,
        status: health.status,
        sampleCount: health.sampleCount,
        components: health.components,
        correlations: health.correlations,
        trends: health.trends,
        activeAlertCount: health.activeAlertCount,
        recentErrorCount: health.recentErrorCount,
      },
      summaries: summaries.map((s) => ({
        windowType: s.windowType,
        windowStartIso: s.windowStartIso,
        sampleCount: s.sampleCount,
        cpuAvg: s.cpuAvg,
        cpuMax: s.cpuMax,
        ramAvg: s.ramAvg,
        gpuTempAvg: s.gpuTempAvg,
        gpuTempMax: s.gpuTempMax,
        gpuTempSlopePerMin: s.gpuTempSlopePerMin,
        errorCount: s.errorCount,
        healthScore: s.healthScore,
      })),
      activeAlerts: alerts.map((a) => ({
        category: a.category,
        severity: a.severity,
        component: a.component,
        title: a.title,
        description: a.description,
        confidence: a.confidence,
      })),
      recentErrors: recentErrors.map((e) => ({
        eventId: e.eventId,
        source: e.source,
        eventType: e.eventType,
        occurredAtIso: e.occurredAtIso,
        message: e.message,
      })),
      ragMatches,
    };
  }

  async generateReport(dto: GenerateReportDto) {
    const startMs = Date.now();
    const ctx = await this.buildDiagnosticContext(
      dto.host,
      dto.minutes ?? 15,
    );
    const { systemPrompt, userPrompt } = buildReportPrompt(ctx);
    const promptTokensEst = estimateTokens(systemPrompt + '\n' + userPrompt);

    const llmResult = await this.llmProvider.generateStructuredReport(
      systemPrompt,
      userPrompt,
      ctx,
      dto.provider,
    );

    const latencyMs = Date.now() - startMs;
    const citations = ctx.ragMatches.map((m) => ({
      id: m.entry.id,
      title: m.entry.title,
      component: m.entry.component,
      matchedBy: m.matchedReasons,
    }));

    const saved = await this.reportRepo.save(
      this.reportRepo.create({
        host: ctx.host,
        createdAtIso: ctx.generatedAtIso,
        provider: llmResult.provider,
        model: llmResult.model,
        healthScore: ctx.healthScore.score,
        riskLevel: llmResult.report.riskLevel,
        summaryTitle: llmResult.report.summaryTitle,
        executiveSummary: llmResult.report.executiveSummary,
        rootCauseAnalysis: llmResult.report.rootCauseAnalysis,
        recommendationsJson: JSON.stringify(llmResult.report.recommendations),
        ragCitationsJson: JSON.stringify(citations),
        promptTokensEst,
        latencyMs,
      }),
    );

    return {
      ...this.formatReport(saved),
      healthSnapshot: ctx.healthScore,
    };
  }

  async getReports(host?: string, limit = 20) {
    const rows = await this.reportRepo.find({
      where: host ? { host } : {},
      order: { id: 'DESC' },
      take: limit,
    });
    return rows.map((row) => this.formatReport(row));
  }

  async askAssistant(dto: ChatQuestionDto) {
    const startMs = Date.now();
    const ctx = await this.buildDiagnosticContext(dto.host, 15, dto.question);
    const { systemPrompt, userPrompt } = buildChatPrompt(dto.question, ctx);
    const promptTokensEst = estimateTokens(systemPrompt + '\n' + userPrompt);

    const llmResult = await this.llmProvider.generateChatAnswer(
      systemPrompt,
      userPrompt,
      dto.question,
      ctx,
      dto.provider,
    );

    return {
      host: ctx.host,
      question: dto.question,
      answer: llmResult.answer,
      provider: llmResult.provider,
      model: llmResult.model,
      healthScore: ctx.healthScore.score,
      status: ctx.healthScore.status,
      citedKnowledgeIds: ctx.ragMatches.map((m) => m.entry.id),
      promptTokensEst,
      latencyMs: Date.now() - startMs,
      timestampIso: new Date().toISOString(),
    };
  }

  private formatReport(row: HealthReport) {
    return {
      id: row.id,
      host: row.host,
      createdAtIso: row.createdAtIso,
      provider: row.provider,
      model: row.model,
      healthScore: row.healthScore,
      riskLevel: row.riskLevel,
      summaryTitle: row.summaryTitle,
      executiveSummary: row.executiveSummary,
      rootCauseAnalysis: row.rootCauseAnalysis,
      recommendations: row.recommendationsJson
        ? JSON.parse(row.recommendationsJson)
        : [],
      ragCitations: row.ragCitationsJson ? JSON.parse(row.ragCitationsJson) : [],
      promptTokensEst: row.promptTokensEst,
      latencyMs: row.latencyMs,
    };
  }
}
