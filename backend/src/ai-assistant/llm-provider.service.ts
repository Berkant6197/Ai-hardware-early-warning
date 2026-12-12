import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmProviderChoice } from './dto/assistant.dto';
import {
  DiagnosticContext,
  StructuredRecommendation,
  StructuredReportOutput,
} from './slcp-prompt.builder';

export interface LlmReportResult {
  provider: string;
  model: string;
  report: StructuredReportOutput;
}

export interface LlmChatResult {
  provider: string;
  model: string;
  answer: string;
}

@Injectable()
export class LlmProviderService {
  private readonly logger = new Logger(LlmProviderService.name);

  constructor(private readonly configService: ConfigService) {}

  private resolveTarget(preferred?: LlmProviderChoice): {
    provider: 'gemini' | 'openai' | 'rag-local';
    model: string;
  } {
    const envProvider = (
      preferred ||
      this.configService.get<string>('LLM_PROVIDER', 'auto')
    ).toLowerCase();
    const geminiKey = (this.configService.get<string>('GEMINI_API_KEY', '') || '').trim();
    const openaiKey = (this.configService.get<string>('OPENAI_API_KEY', '') || '').trim();
    const geminiModel = this.configService.get<string>('GEMINI_MODEL', 'gemini-2.5-flash');
    const openaiModel = this.configService.get<string>('OPENAI_MODEL', 'gpt-4o-mini');

    if (envProvider === 'rag-local' || envProvider === 'mock') {
      return { provider: 'rag-local', model: 'rag-slcp-synthesizer-v1' };
    }
    if (envProvider === 'gemini' && geminiKey) {
      return { provider: 'gemini', model: geminiModel };
    }
    if (envProvider === 'openai' && openaiKey) {
      return { provider: 'openai', model: openaiModel };
    }
    if (envProvider === 'auto') {
      if (geminiKey) return { provider: 'gemini', model: geminiModel };
      if (openaiKey) return { provider: 'openai', model: openaiModel };
    }

    return { provider: 'rag-local', model: 'rag-slcp-synthesizer-v1' };
  }

  async generateStructuredReport(
    systemPrompt: string,
    userPrompt: string,
    ctx: DiagnosticContext,
    preferred?: LlmProviderChoice,
  ): Promise<LlmReportResult> {
    const target = this.resolveTarget(ctx.healthScore.score === null ? 'rag-local' : preferred);

    if (target.provider === 'gemini') {
      try {
        const raw = await this.callGemini(target.model, systemPrompt, userPrompt, true);
        const parsed = this.parseJsonReport(raw);
        if (parsed) {
          return { provider: 'gemini', model: target.model, report: parsed };
        }
      } catch (err) {
        this.logger.warn(`Gemini report fallback triggered: ${String(err)}`);
      }
    } else if (target.provider === 'openai') {
      try {
        const raw = await this.callOpenAi(target.model, systemPrompt, userPrompt, true);
        const parsed = this.parseJsonReport(raw);
        if (parsed) {
          return { provider: 'openai', model: target.model, report: parsed };
        }
      } catch (err) {
        this.logger.warn(`OpenAI report fallback triggered: ${String(err)}`);
      }
    }

    return {
      provider: 'rag-local',
      model: 'rag-slcp-synthesizer-v1',
      report: this.synthesizeLocalReport(ctx),
    };
  }

  async generateChatAnswer(
    systemPrompt: string,
    userPrompt: string,
    question: string,
    ctx: DiagnosticContext,
    preferred?: LlmProviderChoice,
  ): Promise<LlmChatResult> {
    const target = this.resolveTarget(ctx.healthScore.score === null ? 'rag-local' : preferred);

    if (target.provider === 'gemini') {
      try {
        const answer = await this.callGemini(target.model, systemPrompt, userPrompt, false);
        if (answer.trim()) {
          return { provider: 'gemini', model: target.model, answer: answer.trim() };
        }
      } catch (err) {
        this.logger.warn(`Gemini chat fallback triggered: ${String(err)}`);
      }
    } else if (target.provider === 'openai') {
      try {
        const answer = await this.callOpenAi(target.model, systemPrompt, userPrompt, false);
        if (answer.trim()) {
          return { provider: 'openai', model: target.model, answer: answer.trim() };
        }
      } catch (err) {
        this.logger.warn(`OpenAI chat fallback triggered: ${String(err)}`);
      }
    }

    return {
      provider: 'rag-local',
      model: 'rag-slcp-synthesizer-v1',
      answer: this.synthesizeLocalChatAnswer(question, ctx),
    };
  }

  private async callGemini(
    model: string,
    systemPrompt: string,
    userPrompt: string,
    jsonMode: boolean,
  ): Promise<string> {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY', '').trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.2,
        ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      throw new Error(`Gemini HTTP ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  private async callOpenAi(
    model: string,
    systemPrompt: string,
    userPrompt: string,
    jsonMode: boolean,
  ): Promise<string> {
    const apiKey = this.configService.get<string>('OPENAI_API_KEY', '').trim();
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      throw new Error(`OpenAI HTTP ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content || '';
  }

  private parseJsonReport(raw: string): StructuredReportOutput | null {
    if (!raw) return null;
    const cleaned = raw
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      const obj = JSON.parse(cleaned) as Partial<StructuredReportOutput>;
      if (!obj.summaryTitle || !obj.executiveSummary || !Array.isArray(obj.recommendations)) {
        return null;
      }
      const validRisk = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
      return {
        riskLevel: validRisk.has(String(obj.riskLevel))
          ? (obj.riskLevel as StructuredReportOutput['riskLevel'])
          : 'MEDIUM',
        summaryTitle: String(obj.summaryTitle),
        executiveSummary: String(obj.executiveSummary),
        rootCauseAnalysis: String(obj.rootCauseAnalysis || ''),
        recommendations: obj.recommendations.slice(0, 6).map((r) => ({
          priority:
            r.priority === 'HIGH' || r.priority === 'LOW' ? r.priority : 'MEDIUM',
          component: String(r.component || 'SYSTEM'),
          title: String(r.title || 'Öneri'),
          action: String(r.action || ''),
        })),
      };
    } catch {
      return null;
    }
  }

  private synthesizeLocalReport(ctx: DiagnosticContext): StructuredReportOutput {
    const score = ctx.healthScore.score;
    if (score === null) {
      return {
        riskLevel: 'UNKNOWN',
        summaryTitle: ctx.latestSnapshot ? 'Son Ölçüm Güncel Değil' : 'Telemetri Bekleniyor',
        executiveSummary: [this.describeMissingCurrentData(ctx), this.describeWeeklySummary(ctx)].filter(Boolean).join(' '),
        rootCauseAnalysis: 'Güncel sağlık durumu belirlenemedi.',
        recommendations: [],
      };
    }
    const hasCritical =
      ctx.activeAlerts.some((a) => a.severity === 'CRITICAL') || score < 55;
    const hasWarning =
      ctx.activeAlerts.length > 0 || ctx.recentErrors.length > 0 || score < 80;

    const riskLevel: StructuredReportOutput['riskLevel'] = hasCritical
      ? score < 50
        ? 'CRITICAL'
        : 'HIGH'
      : hasWarning
        ? 'MEDIUM'
        : 'LOW';

    const hwLabel = [
      ctx.hostProfile.cpuModel,
      ctx.hostProfile.gpuName,
    ]
      .filter(Boolean)
      .join(' / ');

    const summaryTitle =
      riskLevel === 'LOW'
        ? `${ctx.host}: Donanım Sağlığı İyi (${score}/100)`
        : riskLevel === 'MEDIUM'
          ? `${ctx.host}: Dikkat Gerektiren Ön Belirtiler Tespit Edildi (${score}/100)`
          : `${ctx.host}: Yüksek Donanım Riski — Acil Müdahale Önerilir (${score}/100)`;

    const latest = ctx.latestSnapshot;
    const metricParts: string[] = [];
    if (latest) {
      metricParts.push(`CPU %${latest.cpuUsagePct}`);
      metricParts.push(latest.cpuTempC === null
        ? 'CPU sıcaklığı okunamıyor' : `CPU sıcaklığı ${latest.cpuTempC}°C`);
      metricParts.push(`RAM %${latest.ramUsagePct} (${latest.ramUsedGb}/${latest.ramTotalGb} GB)`);
      if (latest.gpuTempC !== null) {
        metricParts.push(
          `GPU ${latest.gpuTempC}°C (yük %${latest.gpuLoadPct ?? 0}, VRAM %${latest.gpuVramPct ?? 0})`,
        );
      }
      metricParts.push(`Disk doluluk %${latest.diskMaxUsagePct}`);
    }

    const executiveSummary = [
      `${hwLabel || ctx.host} sistemi için son ${ctx.healthScore.sampleCount} telemetri örneği incelendi ve genel Sağlık Skoru ${score}/100 (${ctx.healthScore.status}) olarak hesaplandı.`,
      metricParts.length ? `Anlık durum: ${metricParts.join(', ')}.` : '',
      ctx.activeAlerts.length
        ? `Aktif ${ctx.activeAlerts.length} erken uyarı/anomali kaydı ve ${ctx.recentErrors.length} donanım olay logu bulundu.`
        : 'Aktif kritik anomali veya donanım hata logu gözlenmedi.',
      this.describeWeeklySummary(ctx),
    ]
      .filter(Boolean)
      .join(' ');

    const rootCauses: string[] = [];
    for (const m of ctx.ragMatches) {
      rootCauses.push(
        `[${m.entry.id}] ${m.entry.title}: ${m.entry.plainExplanation}`,
      );
    }
    if (ctx.healthScore.correlations.gpuLoad_vs_gpuTemp !== null) {
      rootCauses.push(
        `Çok değişkenli korelasyon: GPU Yük–Sıcaklık r=${ctx.healthScore.correlations.gpuLoad_vs_gpuTemp}, Sıcaklık–Güç r=${ctx.healthScore.correlations.gpuTemp_vs_gpuPower ?? 'N/A'}.`,
      );
    }

    const recommendations: StructuredRecommendation[] = [];
    for (const m of ctx.ragMatches.slice(0, 4)) {
      recommendations.push({
        priority: m.entry.severity === 'CRITICAL' ? 'HIGH' : 'MEDIUM',
        component: m.entry.component,
        title: `${m.entry.title} [${m.entry.id}]`,
        action: m.entry.recommendedActions[0] || m.entry.plainExplanation,
      });
    }

    if (latest && latest.diskMaxUsagePct >= 85) {
      const alreadyHasDisk = recommendations.some((r) => r.component === 'DISK');
      if (!alreadyHasDisk) {
        recommendations.push({
          priority: 'MEDIUM',
          component: 'DISK',
          title: 'SSD Doluluk Oranı %85 Üzerinde [KB-DISK-CAPACITY-IO]',
          action:
            'SSD okuma/yazma ömrünü ve hızını korumak için gereksiz dosyaları temizleyip doluluğu %80 altına indirin.',
        });
      }
    }

    return {
      riskLevel,
      summaryTitle,
      executiveSummary,
      rootCauseAnalysis:
        rootCauses.join('\n') || 'Belirgin bir kök neden tespit edilmedi; sistem kararlı.',
      recommendations: recommendations.slice(0, 5),
    };
  }

  private synthesizeLocalChatAnswer(
    question: string,
    ctx: DiagnosticContext,
  ): string {
    if (ctx.healthScore.score === null) {
      return [this.describeMissingCurrentData(ctx), this.describeWeeklySummary(ctx)].filter(Boolean).join('\n');
    }
    const q = question.toLowerCase();
    const latest = ctx.latestSnapshot;
    const c = ctx.healthScore.components;
    const lines: string[] = [];
    const weeklySummary = this.describeWeeklySummary(ctx);
    if (weeklySummary) lines.push(weeklySummary);
    if (latest) {
      lines.push(latest.cpuTempC === null
        ? 'CPU sıcaklığı okunamıyor.' : `CPU sıcaklığı: ${latest.cpuTempC}°C.`);
    }

    lines.push(
      `Sisteminizin (${ctx.hostProfile.gpuName || ctx.host}) güncel Sağlık Skoru **${ctx.healthScore.score}/100 (${ctx.healthScore.status})** — Alt puanlar: CPU ${c.cpu}, GPU ${c.gpu}, RAM ${c.ram}, Disk ${c.disk}, Kararlılık ${c.stability}.`,
    );

    if (
      latest &&
      (q.includes('ekran') || q.includes('gpu') || q.includes('ısın') || q.includes('sıcak') || q.includes('oyun') || q.includes('genel'))
    ) {
      lines.push(
        `• **Ekran Kartı (GPU):** Anlık sıcaklık **${latest.gpuTempC ?? 'N/A'}°C**, yük **%${latest.gpuLoadPct ?? 0}**, VRAM (ekran kartı belleği) **%${latest.gpuVramPct ?? 0}**, fan **%${latest.gpuFanPct ?? 0}**.${
          ctx.healthScore.trends.gpuTempSlopePerMin !== null
            ? ` Son pencere sıcaklık eğimi: ${ctx.healthScore.trends.gpuTempSlopePerMin}°C/dk.`
            : ''
        }`,
      );
    }

    if (latest && (q.includes('ram') || q.includes('bellek') || q.includes('yavaş') || q.includes('genel'))) {
      lines.push(
        `• **Bellek (RAM):** **${latest.ramUsedGb} / ${latest.ramTotalGb} GB (%${latest.ramUsagePct})** kullanımda.`,
      );
    }

    if (latest && (q.includes('disk') || q.includes('ssd') || q.includes('depola') || q.includes('genel'))) {
      lines.push(
        `• **Depolama (Disk):** Maksimum bölüm doluluğu **%${latest.diskMaxUsagePct}**${
          latest.diskMaxUsagePct >= 85
            ? ' — %85 üzeri doluluk SSD performansını ve ömrünü azaltabileceği için temizlik önerilir [KB-DISK-CAPACITY-IO].'
            : '.'
        }`,
      );
    }

    if (ctx.activeAlerts.length > 0 || ctx.recentErrors.length > 0) {
      const topAlerts = ctx.activeAlerts
        .slice(0, 3)
        .map((a) => `[${a.severity}] ${a.title}`)
        .join('; ');
      lines.push(
        `• **Aktif Uyarılar & Hata Kayıtları:** ${topAlerts || `${ctx.recentErrors.length} donanım olay kaydı`}.`,
      );
    }

    if (ctx.ragMatches.length > 0) {
      const topRag = ctx.ragMatches[0];
      lines.push(
        `• **Uzman Önerisi [${topRag.entry.id}]:** ${topRag.entry.plainExplanation} Önerilen adım: ${topRag.entry.recommendedActions[0]}`,
      );
    }

    return lines.join('\n');
  }

  private describeMissingCurrentData(ctx: DiagnosticContext): string {
    const latest = ctx.latestSnapshot;
    return latest
      ? `Son ölçüm ${latest.timestampIso} zamanına ait. Güncel sağlık skoru için yeni telemetri bekleniyor.`
      : 'Henüz ölçüm alınmadı. Güncel sağlık skoru için telemetri bekleniyor.';
  }

  private describeWeeklySummary(ctx: DiagnosticContext): string {
    if (!ctx.weeklyRequested) return '';
    const week = ctx.weeklySummary;
    if (!week) return 'Son 7 gün için ölçüm bulunamadı.';
    const temperature = week.cpuTempMax === null
      ? 'CPU sıcaklığı verisi yok.' : `En yüksek CPU sıcaklığı ${week.cpuTempMax}°C.`;
    return `Son 7 gün (${week.windowStartIso} – ${week.windowEndIso}): ${week.observedMinutes} dakikada ${week.sampleCount} ölçüm alındı. ${week.underLoadSampleCount} örnekte yük vardı. CPU ortalaması %${week.cpuAvg}, en yüksek CPU kullanımı %${week.cpuMax}. ${temperature} ${week.errorCount} donanım olayı, ${week.warningCount} uyarı ve ${week.criticalCount} kritik uyarı kaydedildi.`;
  }
}
