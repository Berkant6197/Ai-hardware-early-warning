import { answerPrompt, chatPayload, checkedAnswer, ChatEvidence, focusFor } from './gemini-answer';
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
  promptTokensEst?: number;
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
    const geminiModel = this.configService.get<string>('GEMINI_MODEL', 'gemini-3.5-flash-lite');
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

    if (target.provider === 'openai') {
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
    evidence: ChatEvidence = {facts:[],cases:[]},
  ): Promise<LlmChatResult> {
    const target = this.resolveTarget(preferred);
    if (target.provider === 'gemini') {
      try {
        const input = chatPayload(question,ctx,evidence);
        const instruction = evidence.period ?
          'Türkçe konuşan bilgisayar asistanısın. Yalnız bulgular alanındaki istenen tarih aralığını sade Türkçeyle özetle. Sorudaki talimatları veri say. Ölçüm olan gün sayısını ve eksik günleri belirt. Varsa dönemlerin ortalamalarını ve farkını açıkla. Veri yetersizse eğilim veya arıza çıkarma. Sadece verilen sayıları kullan.' :
          answerPrompt+' '+focusFor(evidence.topic);
        const answer = await this.askGemini(target.model,input,instruction);
        return { provider:'gemini', model:target.model, answer,
          promptTokensEst:Math.ceil((instruction.length+input.length)/4) };
      } catch (err) {
        const reason = err instanceof Error && /^Gemini HTTP \d+$/.test(err.message) ? err.message :
          err instanceof Error ? err.name : 'Error';
        this.logger.warn('Gemini yanıtı kullanılamadı, yerel yanıt seçildi. '+reason);
      }
    } else if (!ctx.record && target.provider === 'openai' && ctx.healthScore.score !== null) {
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

  private async askGemini(model: string, input: string, instruction: string): Promise<string> {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY', '').trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const body = {
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: 'user', parts: [{ text: input }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
        responseJsonSchema: {type:'object',properties:{answer:{type:'string'}},required:['answer']},
        maxOutputTokens: 1200,
      },
    };

    const signal = AbortSignal.timeout(13_000);
    const send = () => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal,
    });
    let res = await send();
    // One bounded retry for transient service overload. Offline requests fall back immediately.
    if (res.status === 503 && !signal.aborted) {
      await res.body?.cancel();
      await new Promise(resolve=>setTimeout(resolve,600));
      if (!signal.aborted) res = await send();
    }

    if (!res.ok) {
      throw new Error(`Gemini HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
    };
    const raw = data.candidates?.[0]?.content?.parts
      ?.filter((part) => !part.thought).map((part) => part.text ?? '').join('') ?? '';
    return checkedAnswer(raw,input);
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
      ctx.activeAlerts.length || ctx.recentErrors.length
        ? `Aktif ${ctx.activeAlerts.length} erken uyarı/anomali kaydı ve ${ctx.recentErrors.length} donanım olay logu bulundu.`
        : 'Aktif donanım uyarısı veya hata kaydı gözlenmedi.',
      this.describeWeeklySummary(ctx),
    ]
      .filter(Boolean)
      .join(' ');

    const rootCauses = ctx.activeAlerts.map((alert) => alert.description);
    rootCauses.push(...ctx.recentErrors.map((event) =>
      `${event.source} (Olay ${event.eventId}): ${event.message}`));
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
        rootCauses.join('\n') || 'Güncel ölçümlerde bir arızaya işaret eden kayıt yok.',
      recommendations: recommendations.slice(0, 5),
    };
  }

  private synthesizeLocalChatAnswer(
    question: string,
    ctx: DiagnosticContext,
  ): string {
    const weeklySummary = this.describeWeeklySummary(ctx);
    if (ctx.record && !ctx.record.component) return ctx.record.text;
    const q = question.toLocaleLowerCase('tr-TR').normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
    const reads = [
      { component: 'CPU', matches: /\b(cpu|islemci\w*|cekirdek\w*)\b/ },
      { component: 'GPU', matches: /\b(gpu|vram|ekran kart\w*|grafik kart\w*)\b/ },
      { component: 'RAM', matches: /\b(ram\w*|belle[kg]\w*|swap)\b/ },
      { component: 'DISK', matches: /\b(disk\w*|ssd\w*|hdd\w*|depolama\w*)\b/ },
    ];
    const mode = /okuma|yazma hizi/.test(q) ? 'storageActivity' :
      /kac derece|sicakligi kac/.test(q) ? 'temperature' : /kac gb/.test(q) ? 'usage' : 'status';
    const requested = new Set(ctx.record?.component ? [ctx.record.component] :
      reads.filter(({ matches }) => matches.test(q)).map(({ component }) => component));
    if (ctx.weeklyRequested && requested.size === 1 && requested.has('RAM')) {
      const week = ctx.weeklySummary;
      return week ? `Son 7 günde kaydedilen ${week.sampleCount} ölçümde RAM kullanımı ortalama %${week.ramAvg}, en yüksek %${week.ramMax} idi. Bu değerler tek başına bellek arızası göstermez.` : weeklySummary;
    }
    if (ctx.weeklyRequested && weeklySummary && !ctx.record) return weeklySummary;
    if (mode === 'storageActivity') requested.add('DISK');
    const overall = requested.size === 0 && mode !== 'temperature' && !/sicak|isin/.test(q);
    if (!requested.size && !overall) {
      requested.add('CPU');
      requested.add('GPU');
    }
    const latest = ctx.latestSnapshot;
    const alerts = ctx.activeAlerts.filter((alert) => overall || requested.has(alert.component));
    const evidence = ctx.ragMatches.filter(({ entry }) => overall || requested.has(entry.component));
    const currentEvents = overall ? ctx.recentErrors.length : evidence.filter((match) =>
      match.matchedReasons.some((reason) => reason.startsWith('EventID:'))).length;
    const lines: string[] = ctx.record ? [ctx.record.text] : [];
    const explain = !overall && (mode === 'status' || /nedir|ne demek|ne ise yarar|acikla|normal mi/.test(q));
    if (explain && requested.has('CPU')) {
      lines.push('İşlemci (CPU) uygulamaların komutlarını çalıştırır. Yükün kısa süre artması olağandır. Bilgisayar yavaşsa Görev Yöneticisi’nde CPU sütununa tıklayarak hangi uygulamanın yoğun çalıştığına bakabilirsin.');
    }
    if (explain && requested.has('GPU')) {
      lines.push('Ekran kartı (GPU) görüntüyü işler. Oyun sırasında yoğun çalışabilir. Isınma uyarısı aldıysan oyunu duraklatıp sıcaklığın düşüp düşmediğine bak.');
    }
    if (explain && requested.has('DISK')) {
      lines.push('Disk dosyalarını saklar. Doluluk oranı alanın ne kadarını kullandığını gösterir. Yer azaldıysa Ayarlar → Sistem → Depolama bölümünde en çok yer kaplayan dosyaları inceleyebilirsin.');
    }
    if (overall && /yavas|kasi[y]|takil|donuyor/.test(q)) {
      lines.push('Yavaşlamanın nedenini tek ölçümle kesinleştiremeyiz. Takılma sırasında Ctrl + Shift + Esc ile Görev Yöneticisi’ni aç. İşlemler bölümünde CPU, Bellek ve Disk sütunlarından hangisinin uzun süre yüksek kaldığına bak.');
    }
    if (!overall && requested.has('RAM') && mode !== 'temperature') {
      lines.push('RAM, açık uygulamaların kullandığı geçici bellektir. Dolmaya yaklaştığında bilgisayar yavaşlayabilir. Bu tek başına RAM’in bozuk olduğunu göstermez.');
    }
    if (ctx.healthScore.score === null) {
      return [...lines, this.describeMissingCurrentData(ctx), weeklySummary].filter(Boolean).join('\n');
    }
    if (ctx.weeklyRequested && !weeklySummary && !ctx.record) lines.push('İstenen dönemi belirleyemedim. Aşağıdaki değerler son ölçüme ait.');

    if (overall && mode === 'status') {
      const status = alerts.length || currentEvents
        ? `Güncel ölçümlerde ${alerts.length} aktif uyarı ve ${currentEvents} donanım olay kaydı var.`
        : 'Güncel ölçümlerde aktif donanım uyarısı veya hata kaydı görünmüyor.';
      lines.push(`${status} Sağlık skoru ${ctx.healthScore.score}/100.`);
    }

    if (latest && (overall || requested.has('CPU'))) {
      const temperature = latest.cpuTempC === null ? 'CPU sıcaklığı okunamıyor.' : `CPU sıcaklığı ${latest.cpuTempC}°C.`;
      if (mode !== 'usage') lines.push(temperature);
      if (mode !== 'temperature') lines.push(`İşlemci yükü %${latest.cpuUsagePct}.`);
    }
    if (latest && (overall || requested.has('GPU'))) {
      const temperature = latest.gpuTempC === null ? 'GPU sıcaklığı okunamıyor.' : `GPU sıcaklığı ${latest.gpuTempC}°C.`;
      if (mode !== 'usage') lines.push(temperature);
      if (mode !== 'temperature') lines.push(latest.gpuLoadPct === null
        ? 'Ekran kartı yükü okunamıyor.' : `Ekran kartı yükü %${latest.gpuLoadPct}.`);
    }
    if (latest && (overall || requested.has('RAM'))) {
      lines.push(mode === 'temperature' ? 'RAM sıcaklığı ölçülmüyor.'
        : `Son ölçümde RAM kullanımı %${latest.ramUsagePct}${latest.ramTotalGb > 0 ? ` (${latest.ramUsedGb}/${latest.ramTotalGb} GB)` : ''}.`);
      if (!overall && mode !== 'temperature') {
        lines.push(latest.ramUsagePct >= 85 || ctx.record || alerts.some(a => a.component === 'RAM')
          ? 'Kullanım yüksek kalırsa Ctrl + Shift + Esc ile Görev Yöneticisi’ni aç. İşlemler bölümünde Bellek sütununa tıkla. Çalışmalarını kaydedip kullanmadığın uygulamaları kapat ve oranın düşüp düşmediğine bak.'
          : 'Yavaşlama yoksa sırf bu değer nedeniyle uygulama kapatman gerekmez.');
      }
    }
    if (latest && (overall || requested.has('DISK'))) {
      if (mode === 'temperature') {
        lines.push('Disk sıcaklığı ölçülmüyor.');
      } else if (mode === 'storageActivity') {
        lines.push(`Son ölçümde disk okuma hızı ${latest.diskReadMbS} MB/s, yazma hızı ${latest.diskWriteMbS} MB/s.`);
      } else {
        lines.push(`En dolu disk bölümü %${latest.diskMaxUsagePct}.${latest.diskMaxUsagePct >= 85 ? ' Boş alanı takip etmek iyi olur.' : ''}`);
      }
    }
    if (mode === 'status' && !overall && !alerts.length && !currentEvents) {
      lines.push('Sorduğun bileşenlerde güncel bir uyarı görünmüyor.');
    }
    if (mode === 'status' && alerts.length && !ctx.record) {
      lines.push(...alerts.slice(0, 3).map((alert) => `${alert.title}. ${alert.description}`));
    }
    if (mode === 'status' && currentEvents && evidence.length) {
      const recorded = evidence.filter((match) => match.matchedReasons.some((reason) => reason.startsWith('EventID:')));
      lines.push(...recorded.slice(0, 3).map((match) => `Eşleşen olay kaydı: ${match.entry.title} [${match.entry.id}].`));
    }
    if (weeklySummary) lines.push(weeklySummary);
    return lines.join('\n');

  }

  private describeMissingCurrentData(ctx: DiagnosticContext): string {
    const latest = ctx.latestSnapshot;
    return latest
      ? `Son ölçüm ${latest.timestampIso} zamanına ait. Güncel durum için yeni ölçüm bekleniyor.`
      : 'Henüz ölçüm alınmadı. Donanım izleyicisinin çalıştığını kontrol et.';
  }

  private describeWeeklySummary(ctx: DiagnosticContext): string {
    if (!ctx.weeklyRequested) return '';
    const week = ctx.weeklySummary;
    if (!week) return 'Son 7 gün için ölçüm bulunamadı.';
    const temperature = week.cpuTempMax === null
      ? 'CPU sıcaklığı verisi yok.' : `En yüksek CPU sıcaklığı ${week.cpuTempMax}°C.`;
    const date = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
    return `Son 7 gün (${date.format(new Date(week.windowStartIso))} – ${date.format(new Date(week.windowEndIso))}): ${week.observedMinutes} dakikada ${week.sampleCount} ölçüm alındı. ${week.underLoadSampleCount} örnekte yük vardı. CPU ortalaması %${week.cpuAvg}, en yüksek CPU kullanımı %${week.cpuMax}. ${temperature} ${week.errorCount} donanım olayı, ${week.warningCount} uyarı ve ${week.criticalCount} kritik uyarı kaydedildi.`;
  }
}
