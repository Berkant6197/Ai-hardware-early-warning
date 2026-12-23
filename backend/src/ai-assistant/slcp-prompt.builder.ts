import { RagMatch } from './rag.service';
import { ReportRiskLevel } from './entities/health-report.entity';

export interface StructuredRecommendation {
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  component: string;
  title: string;
  action: string;
}

export interface StructuredReportOutput {
  riskLevel: ReportRiskLevel;
  summaryTitle: string;
  executiveSummary: string;
  rootCauseAnalysis: string;
  recommendations: StructuredRecommendation[];
}

export interface DiagnosticContext {
  record?: { text: string; component?: string };
  host: string;
  generatedAtIso: string;
  hostProfile: {
    cpuModel?: string;
    gpuName?: string;
    ramTotalGb?: number;
    os?: string;
  };
  latestSnapshot: {
    timestampIso: string;
    cpuUsagePct: number;
    cpuTempC: number | null;
    ramUsagePct: number;
    ramUsedGb: number;
    ramTotalGb: number;
    gpuLoadPct: number | null;
    gpuTempC: number | null;
    gpuVramPct: number | null;
    gpuPowerW: number | null;
    gpuFanPct: number | null;
    diskMaxUsagePct: number;
    diskReadMbS: number;
    diskWriteMbS: number;
  } | null;
  healthScore: {
    score: number | null;
    status: string;
    sampleCount: number;
    components: Record<string, number | null>;
    correlations: Record<string, number | null>;
    trends: Record<string, number | null>;
    activeAlertCount: number;
    recentErrorCount: number;
  };
  weeklyRequested: boolean;
  weeklySummary: {
    windowStartIso: string;
    windowEndIso: string;
    sampleCount: number;
    observedMinutes: number | null;
    underLoadSampleCount: number | null;
    cpuAvg: number;
    cpuMax: number;
    ramAvg: number;
    ramMax: number;
    cpuTempMax: number | null;
    gpuTempMax: number | null;
    errorCount: number;
    warningCount: number;
    criticalCount: number;
  } | null;
  summaries: Array<{
    windowType: string;
    windowStartIso: string;
    sampleCount: number;
    cpuAvg: number;
    cpuMax: number;
    cpuTempAvg: number | null;
    cpuTempMax: number | null;
    ramAvg: number;
    gpuTempAvg: number | null;
    gpuTempMax: number | null;
    gpuTempSlopePerMin: number | null;
    errorCount: number;
    healthScore: number;
  }>;
  activeAlerts: Array<{
    category: string;
    severity: string;
    component: string;
    title: string;
    description: string;
    confidence: number;
  }>;
  recentErrors: Array<{
    eventId: number;
    source: string;
    eventType: string;
    occurredAtIso: string;
    message: string;
  }>;
  ragMatches: RagMatch[];
}

export function estimateTokens(text: string): number {
  return Math.ceil((text || '').length / 4);
}

function buildCompactContextBlock(ctx: DiagnosticContext): string {
  const payload = {
    host: ctx.host,
    hardwareProfile: ctx.hostProfile,
    latestTelemetry: ctx.latestSnapshot,
    healthScore: ctx.healthScore,
    recentSqlSummaries: ctx.summaries.slice(0, 5),
    weeklyRequested: ctx.weeklyRequested,
    weeklySummary: ctx.weeklySummary,
    activeAlerts: ctx.activeAlerts.slice(0, 6),
    recentHardwareErrors: ctx.recentErrors.slice(0, 6),
    ragKnowledgeBase: ctx.ragMatches.map((m) => ({
      id: m.entry.id,
      title: m.entry.title,
      component: m.entry.component,
      plainExplanation: m.entry.plainExplanation,
      technicalRootCause: m.entry.technicalRootCause,
      recommendedActions: m.entry.recommendedActions,
      matchedBy: m.matchedReasons,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function buildReportPrompt(ctx: DiagnosticContext): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt = [
    'Sen bilgisayar donanımı kestirimci bakım ve performans uzmanı bir yapay zeka asistanısın.',
    'Görevin: Structured Log Context Prompting (SLCP) formatında verilen SQL zaman serisi özetlerini, donanım metriklerini, Windows olay loglarını ve RAG bilgi tabanı maddelerini yorumlayarak teknik bilgisi olmayan son kullanıcıların bile kolayca anlayabileceği Türkçe bir "Sağlık ve Optimizasyon Raporu" üretmek.',
    'Kurallar:',
    '1. Kesinlikle uydurma metrik veya olay ekleme; yalnızca verilen bağlama ve RAG bilgi tabanına dayan.',
    '2. İlgili RAG kayıtlarını [KB-...] koduyla referans göster.',
    'Uyarıyla ölçülen belirtiyi ve olası nedeni ayrı ifade et. Bir olayın gerçekleştiğini yalnızca karşılık gelen olay kaydı varsa söyle.',
    'Haftalık özet istenmişse tarih aralığını ve ölçüm alınan dakika sayısını belirt. Geçmiş olayları güncel sağlıktan ayır.',
    '3. Yanıtını SADECE geçerli JSON olarak ver (Markdown kod bloğu dışına metin yazma).',
    'Beklenen JSON şeması:',
    '{"riskLevel":"LOW|MEDIUM|HIGH|CRITICAL","summaryTitle":"...","executiveSummary":"...","rootCauseAnalysis":"...","recommendations":[{"priority":"HIGH|MEDIUM|LOW","component":"CPU|GPU|RAM|DISK|PSU|SYSTEM","title":"...","action":"..."}]}',
  ].join('\n');

  const userPrompt = `Aşağıdaki yapılandırılmış telemetri ve RAG bağlamını analiz edip JSON sağlık raporu üret:\n\n${buildCompactContextBlock(ctx)}`;
  return { systemPrompt, userPrompt };
}

export function buildChatPrompt(
  question: string,
  ctx: DiagnosticContext,
): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt = [
    'Sen son kullanıcının anlayabileceği sade Türkçe ile konuşan bir "Bilgisayar Donanım Sağlığı Asistanı"sın.',
    'Sadece verilen canlı telemetri, SQL özetleri, hata logları ve RAG bilgi tabanı maddelerine dayanarak soruyu yanıtla.',
    'Teknik terim kullanırsan yanında mutlaka sade açıklamasını da ver (ör. "VRAM — ekran kartının kendi belleği").',
    'Referans aldığın RAG bilgi tabanı maddelerini [KB-...] şeklinde belirt.',
    'Önce sorulan bileşene veya ölçüme cevap ver. Bir olayın gerçekleştiğini yalnızca karşılık gelen olay kaydı varsa söyle.',
    'Haftalık özet istenmişse yalnızca haftalık özetin desteklediği sonuçları ve veri kapsamını belirt.',
  ].join('\n');

  const userPrompt = `Kullanıcı Sorusu: "${question}"\n\nCanlı Sistem Bağlamı (SLCP + RAG):\n${buildCompactContextBlock(ctx)}`;
  return { systemPrompt, userPrompt };
}
