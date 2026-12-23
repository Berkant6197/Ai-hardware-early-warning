import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { findLatestSnapshot } from '../telemetry/current-telemetry';
import { AnomalyDetectorService } from '../analysis/anomaly-detector.service';
import { HealthScoreService } from '../analysis/health-score.service';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { findHardwareEventsInWindow } from '../telemetry/hardware-events';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import { TelemetryService } from '../telemetry/telemetry.service';
import { ChatQuestionDto, GenerateReportDto } from './dto/assistant.dto';
import { HealthReport } from './entities/health-report.entity';
import { LlmProviderService } from './llm-provider.service';
import { RagService } from './rag.service';
import { parseHistoryPeriod } from '../analysis/history-period';
import { symptomEvidence, symptomParts } from './symptom-evidence';
import { crashRecords, describeCrashes, describeHeat, stopCode } from '../analysis/history-insights';
import { lookupStop } from '../analysis/stop-codes';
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
    private readonly telemetryService: TelemetryService,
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
    includeWeekly = false,
  ): Promise<DiagnosticContext> {
    const latest = await findLatestSnapshot(this.snapshotRepo, host);

    const resolvedHost = host || latest?.host || 'localhost';
    const nowMs = Date.now();
    const cutoffMs = nowMs - minutes * 60_000;
    const health = await this.healthScoreService.getHealthScore(resolvedHost, minutes);
    const alerts = await this.anomalyDetector.getAlerts({
      host: resolvedHost,
      unacknowledgedOnly: true,
      warningsOnly: true,
      sinceMs: cutoffMs,
      limit: 8,
    });
    const recentErrors = (await findHardwareEventsInWindow(
      this.errorRepo, resolvedHost, cutoffMs, nowMs + 1,
    )).slice(0, 8);
    const summaries = await this.telemetryService.getSummaries('1m', 5, resolvedHost);
    const weekly = includeWeekly ? await this.telemetryService.getWeeklySummary(resolvedHost) : null;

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
      events: recentErrors,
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
            cpuTempC: latest.cpuTempC,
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
      weeklyRequested: includeWeekly,
      weeklySummary: weekly ? {
        windowStartIso: weekly.windowStartIso,
        windowEndIso: weekly.windowEndIso,
        sampleCount: weekly.sampleCount,
        observedMinutes: weekly.observedMinutes,
        underLoadSampleCount: weekly.underLoadSampleCount,
        cpuAvg: weekly.cpuAvg,
        cpuMax: weekly.cpuMax,
        ramAvg: weekly.ramAvg,
        ramMax: weekly.ramMax,
        cpuTempMax: weekly.cpuTempMax,
        gpuTempMax: weekly.gpuTempMax,
        errorCount: weekly.errorCount,
        warningCount: weekly.warningCount,
        criticalCount: weekly.criticalCount,
      } : null,
      summaries: summaries.map((s) => ({
        windowType: s.windowType,
        windowStartIso: s.windowStartIso,
        sampleCount: s.sampleCount,
        cpuAvg: s.cpuAvg,
        cpuMax: s.cpuMax,
        cpuTempAvg: s.cpuTempAvg,
        cpuTempMax: s.cpuTempMax,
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
      dto.period === '7d',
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
      weeklySummary: ctx.weeklySummary,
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

  private async describeRecord(host: string, id?: number) {
    const [alert] = await this.anomalyDetector.getAlerts({
      host, id, component: id ? undefined : 'RAM', warningsOnly: true, limit: 1,
    });
    if (!alert) return id ? { text: 'Bu cihazda seçilen uyarı bulunamadı.' }
      : { text: 'Bu cihazın kayıtlarında RAM uyarısı bulamadım.', component: 'RAM' };
    const when = new Date(alert.detectedAtMs).toLocaleString('tr-TR');
    const lines = [`${id ? 'Seçilen uyarı' : 'Son RAM uyarısı'} (${when}) — ${alert.title}.`];
    if (alert.component === 'RAM') {
      const { memory } = await this.telemetryService.getAlertContext(alert.id);
      const usage = memory?.usagePct ?? alert.metrics.ramUsagePct;
      if (usage != null) lines.push(`Uyarı anında RAM kullanımı %${usage} idi.`);
      const top = memory?.processes[0];
      if (top) lines.push(`Listelenen uygulamalardan en çok belleği ${top.name} kullanıyordu (%${top.memoryPct}). Bu tek başına sorunun kaynağını göstermez.`);
    }
    if (alert.category === 'RAM_LEAK' && alert.severity === 'CRITICAL') {
      lines.push('Art arda yapılan ölçümlerde bilgisayarın kullanabileceği boş bellek çok azalmış.');
    } else if (alert.category === 'RAM_LEAK' && alert.metrics.processName && alert.metrics.observationMinutes) {
      lines.push(`${alert.metrics.processName} uygulamasının ve bilgisayarın toplam bellek kullanımı ${alert.metrics.observationMinutes} dakika boyunca birlikte artmış. Uygulama işini bitirdiğinde kullanımın düşüp düşmediğine bak.`);
    } else {
      lines.push(alert.description);
    }
    return { text: lines.join('\n'), component: alert.component };
  }

  async askAssistant(dto: ChatQuestionDto) {
    const startMs = Date.now();
    const q = dto.question.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
    const monthQuestion = /\baylik\b|\baydir\b|\bayda\b|\bay\b|(?:4|dort)\s*hafta|(?:28|30)\s*gun/.test(q);
    const weeklyQuestion = !monthQuestion && /\b(?:hafta\w*|(?:7|yedi)\s+gun\w*)/.test(q);
    const period = dto.alertId ? undefined : parseHistoryPeriod(q,startMs);
    const ctx = await this.buildDiagnosticContext(dto.host, 15, !period && (dto.period === '7d' || weeklyQuestion));
    let recordedCode: string | undefined;
    const coolingCases: ReturnType<RagService['coolingCases']> = [];
    const requestedStop = lookupStop(dto.question);
    const reliability = this.telemetryService.reliability;
    const evidenceIds:string[]=[];
    const facts:string[]=[];
    const rememberDisk = (report: Awaited<ReturnType<typeof reliability.get>>) => {
      if (!report?.disks.length) facts.push('SMART verisi yok.');
      for(const d of report?.disks.slice(0,4)??[]) {
        const health=['Healthy','Warning','Unhealthy'].includes(d.health)?d.health:'bilinmiyor';
        facts.push('Son SMART kaydı. Windows '+health+', aşınma %'+(d.wear??'bilinmiyor')+
          ', ortam hatası '+(d.mediaErrors??'bilinmiyor')+', uyarı '+(d.warning?'var':'yok')+
          '. Kaybolan sürücüyle aynı disk olduğu kesin değil.');
      }
    };
    let cachedMinutes: ReturnType<TelemetryService['getSummaries']> | undefined;
    const weekMinutes = () => cachedMinutes ??= this.telemetryService.getSummaries('1m',7*24*60,ctx.host);
    const software = /sicak|isi olc/.test(q) && /program|yazilim|uygulama/.test(q) && /oner|hangi|olc|takip/.test(q);
    const xmp = /\b(xmp|expo)\b/.test(q) && /mavi ekran|bsod|cokuyor|kilitlen/.test(q) && !requestedStop;
    const crash = /mavi\s*ekran|bsod|bugcheck|minidump|dokum|beklenmedik kapan|aniden kapan|kendi kendine (kapan|yeniden basla)|kernel.power|bilgisayar\w* neden kapan/.test(q);
    const risk = /ariza.*(belirti|risk|cik|olabilir)|bozulacak|(?:sorun|hata) var mi/.test(q);
    const symptom = /isiniyor|isinma|asiri sicak|cok sicak|fazla sicak|hararet|goruntu.*gid|ekran.*karar|kayboldu|gormuyor|donuyor|yavasladi|cokuyor/.test(q);
    let thermalHistory = false;
    let compared = false;
    if (dto.alertId) {
      ctx.record = await this.describeRecord(ctx.host, dto.alertId);
    } else if (period) {
      const parts=symptomParts(q);
      const text=await this.telemetryService.describePeriod(ctx.host,period,parts,q);
      facts.push(text);
      if (!period.error && monthQuestion && /ayni (guc|watt|yuk)|benzer (guc|yuk)|sogut|daha (cok )?(sicak|isin)|fan devr/.test(q)
          && period.periods.length===1 && Math.abs(period.periods[0].end-startMs)<60000 &&
          [28,30].includes((period.periods[0].end-period.periods[0].start)/86400000)) {
        const profiles=await this.telemetryService.getCoolingProfile(ctx.host);
        for(const p of profiles.filter(p=>parts.includes(p.part)))facts.push('Ayrı soğutma karşılaştırması — '+p.text);
      }
      ctx.record={text:facts.join('\n\n')};
    } else if (software) {
      ctx.record = {text:'Bu uygulamada Genel Bakış ekranından işlemci ve ekran kartı sıcaklıklarını izleyebilirsin. Ayrı bir program istersen Libre Hardware Monitor ile sıcaklık ve fan sensörlerini kontrol edebilirsin. Görünen sensörler donanıma göre değişir.'};
    } else if (xmp) {
      ctx.record = {text:'XMP veya EXPO, belleğin hızını ve zamanlamalarını değiştiren bir profildir. Mavi ekran yalnız bu profil açıkken oluyorsa bellek ayarları kararsız olabilir. Aynı kullanımda varsayılan bellek ayarlarıyla sorun tekrarlanıyor mu kontrol et. Eski bir mavi ekran kaydı bu olayın nedenini tek başına açıklamaz.'};
    } else if (/tahmin.*(sonuc|gercekles|dogru|tuttu)|uyari.*(gercekles|dogru|tuttu)/.test(q)) {
      const { counts, entries } = await reliability.results(ctx.host);
      facts.push('Takip sonuçları '+JSON.stringify(counts));
      const statuses = { hit: 'hedef görüldü', miss: 'hedef görülmedi', unknown: 'eksik ölçüm', pending: 'izleniyor' };
      ctx.record = { text: entries.length ? [
        'Son ' + entries.length + ' takipte ' + counts.hit + ' hedef görüldü, ' + counts.miss + ' görülmedi. ' +
        counts.pending + ' takip sürüyor, ' + counts.unknown + ' sonuçta veri yetersiz.',
        'RAM, ekran kartı sıcaklığı ve belleği için süre 10 dakika, disk sağlık durumu için 7 gündür. Eşik geçişi fiziksel arıza kanıtı değildir.',
        ...entries.slice(0,5).map(e => new Date(Number(e.startMs)).toLocaleString('tr-TR') + ' · ' + e.target + ' — ' +
          statuses[e.status] + (e.leadSeconds == null ? '' : ' (' + e.leadSeconds + ' saniye sonra)')),
      ].join('\n') : 'Henüz takip edilebilir bir erken uyarı oluşmadı.' };
    } else if (/kendi normal|kisisel profil|normal davranis|alisilmis|normalime gore|hibrit|birlikte degerlendir|bilgisayarima ozel|kisisel model|ariza riski|model.*tahmin/.test(q)) {
      const profile = await this.telemetryService.getPersonalProfile(ctx.host);
      ctx.record = { text: profile.text };
      facts.push(profile.metrics.length ? 'Benzer yükte geçmiş ortanca ve son uygun saatin ortalaması' :
        'Kişisel profil için yeterli benzer yük verisi yok.', ...profile.metrics.map(m=>m.text));
    } else if (crash) {
      const days = ctx.weeklyRequested ? 7 : 30;
      const end = Date.now();
      const events = await findHardwareEventsInWindow(this.errorRepo, ctx.host, end - days * 86400000, end + 1);
      const last = crashRecords(events)[0];
      recordedCode = stopCode(last);
      const report = await reliability.get(ctx.host);
      const explicit = /minidump|dokum/.test(q);
      const dumps = (report?.dumps ?? []).filter(d => d.writtenMs <= end &&
        (explicit && !ctx.weeklyRequested || d.writtenMs >= end - days * 86400000))
        .sort((a,b) => b.writtenMs - a.writtenMs);
      const lines = explicit ? [] : [describeCrashes(events, days)];
      facts.push('Son '+days+' günde '+crashRecords(events).length+' mavi ekran raporu. Okunabilen döküm sayısı '+dumps.filter(d=>d.status==='ok').length+'.');
      if (!dumps.length) lines.push(report?.dumpState === 'no_debugger' ? 'Döküm için Microsoft KD bulunamadı.' :
        'Bu dönem için okunmuş hata dökümü yok. Windows kayıtları ve döküm dosyaları ayrı kanıtlardır.');
      for (const d of dumps.slice(0, explicit ? 4 : 1)) {
        const date = new Date(d.writtenMs).toLocaleString('tr-TR');
        if (!d.code || d.status !== 'ok') { lines.push(date + ' dökümü okunamadı.'); continue; }
        const ref = lookupStop(String(d.code));
        if (d === dumps[0] && (explicit || !last)) recordedCode = d.code;
        lines.push([date + ' dökümü · ' + d.code, ref?.title, ref?.plainExplanation,
          d.processor && 'Mantıksal işlemci numarası: ' + d.processor + '.',
          d.process && 'İşlem: ' + d.process + '.', d.image && 'Modül: ' + d.image + '.',
          d.limited && 'Küçük döküm sınırlı bilgi içerir.'].filter(Boolean).join(' '));
      }
      if (dumps.length) lines.push('İşlem veya modül adının geçmesi hatanın ondan kaynaklandığını kanıtlamaz.');
      ctx.record = { text: lines.join('\n') };
    } else if (requestedStop) {
      ctx.record = { text: requestedStop.code + ' ' + requestedStop.title + '\n' + requestedStop.plainExplanation };
    } else if (/batarya|\bpil\w*|smart|s\.m\.a\.r\.t|(?:disk|ssd|hdd|nvme).*(omr|omur|asinma|saglik|sektor|dayan)/.test(q)) {
      const report = await reliability.get(ctx.host);
      const battery = /batarya|\bpil\w*/.test(q);
      const sections = report && (battery ? report.batteries : report.disks);
      if (!battery) rememberDisk(report);
      else facts.push('Batarya kapasite kaybı yüzdeleri '+JSON.stringify(report?.batteries.map(b=>b.wear)??[]));
      ctx.record = { text: report && sections?.length ? 'Son ölçüm ' +
        new Date(report.measuredAt).toLocaleString('tr-TR') + '\n' + sections.map(v => v.text).join('\n') :
        battery ? 'Batarya kapasitesi okunamadı. Bu cihazda batarya olmayabilir veya Windows veri sunmuyor.' :
        'Bu cihaz için disk sağlık sayaçları henüz alınamadı. Disk doluluğundan kalan ömür hesaplanamaz.' };
    } else if (/omr[uü]|omur|ne kadar dayan|kac yil gider/.test(q)) {
      ctx.record = { text: 'Bu ölçümlerle bir parçanın kaç gün veya yıl çalışacağını hesaplayamam. Sağlık puanı kalan ömür yüzdesi değildir. Isınma tekrarlanıyor mu diye “Son hafta sıcaklıklar nasıldı?” diye sorabilirsin. Disk için üreticinin sağlık ve aşınma verileri ayrıca incelenmeli.' };
    } else if (/ayni (guc|watt|yuk)|benzer (guc|watt|yuk)|sogutma (performans|degisim|kotu|bozul)|fan (devr|hiz).*?(degis|dus)|termal bozul|eskisinden.*(sicak|isin)|daha (fazla |cok )?isin.*esk/i.test(q) ||
      monthQuestion && /sogut|sicak|isin|fan|derece/.test(q)) {
      const cpu = /cpu|islemci/.test(q);
      const gpu = /gpu|ekran kart/.test(q);
      const profiles = (await this.telemetryService.getCoolingProfile(ctx.host))
        .filter(p => cpu === gpu || p.part === (cpu ? 'CPU' : 'GPU'));
      for (const p of profiles) {
        if (p.status==='warning' && 'heat' in p && p.heat) coolingCases.push(...this.ragService.coolingCases(p.part));
      }
      ctx.record = { text: profiles.map(p => p.text).join('\n\n') || 'Karşılaştırma için henüz ölçüm yok.' };
      facts.push(...profiles.map(p=>p.text));
      compared = true;
      thermalHistory = true;
      if (!profiles.length || profiles.some(p=>p.status==='learning'||p.status==='insufficient')) {
        const minutes = await weekMinutes();
        if (minutes.length) ctx.record.text+='\n\nYük ayrımı yapılmadan son haftanın sıcaklık kayıtları\n'+
          describeHeat(minutes,Math.floor(Date.now()/60000)*60000,cpu===gpu?undefined:cpu?'CPU':'GPU');
      }
    } else if (ctx.weeklyRequested && /sicak|isin|derece|hararet/.test(q)) {
      const cpu = /cpu|islemci/.test(q);
      const gpu = /gpu|ekran kart/.test(q);
      thermalHistory = true;
      const minutes = await weekMinutes();
      ctx.record = { text: describeHeat(minutes, Math.floor(Date.now() / 60000) * 60000, cpu === gpu ? undefined : cpu ? 'CPU' : 'GPU') };
    } else if (/\b(ram|belle[kğ])/iu.test(dto.question) && /kaydedilen|geçmiş|gecmis|son uyar/i.test(dto.question) && !ctx.weeklyRequested) {
      ctx.record = await this.describeRecord(ctx.host);
    }
    const reference = dto.alertId ? undefined : requestedStop ?? lookupStop(recordedCode ?? '');
    const direct = dto.alertId || period?.error || software || coolingCases.length ? undefined : this.ragService.matchCases(q);
    const match = direct && !direct.cases.length && recordedCode ? this.ragService.matchCases(q,recordedCode) : direct;
    const cases = match?.cases.length ? [...match.cases] : dto.alertId || software ? [] :
      xmp ? this.ragService.similarCases('RAM mavi ekran') : coolingCases;
    if (match?.learned && !ctx.record && cases.length) {
      const names = { disk:'diskin görünmemesi', heat:'işlemci ısınması', gpu_heat:'ekran kartı ısınması',
        black:'görüntü kaybı', memtest:'bellek ayarlarıyla ilişkili çökme' };
      ctx.record = {text: 'Anlattığın belirti “' + names[match.learned] + '” başlığına benziyor. Kesin nedeni belirlemek için cihazındaki ölçümleri ve hata kayıtlarını da kontrol etmek gerekir.'};
    }
    if (cases[0]?.topic === 'clock' && !ctx.record) {
      ctx.record = { text: '0x101, işlemcinin bir bölümünün beklenen sinyale zamanında yanıt vermediğini gösterir. Tek başına işlemci arızası kanıtı değildir.' };
    }
    const topic = cases[0]?.topic;
    if (reference) facts.push(reference.code+' '+reference.title+' '+reference.plainExplanation);
    if (!period && !dto.alertId && (software || xmp)) facts.push(ctx.record?.text??'');
    if (ctx.record?.component || dto.alertId) {
      const usage=ctx.record?.text.match(/Uyarı anında RAM kullanımı %[\d.]+ idi/);
      if(usage) facts.push(usage[0]);
      if(!ctx.record?.component) facts.push('Seçilen uyarı bulunamadı.');
    }
    if (!period && !dto.alertId && !software && (crash || xmp || risk || symptom || thermalHistory ||
        (topic && topic !== 'battery') || ctx.record?.component === 'RAM')) {
      const parts = symptomParts(q,topic);
      const [minutes, events] = await Promise.all([
        weekMinutes(),findHardwareEventsInWindow(this.errorRepo,ctx.host,startMs-7*86400000,startMs+1),
      ]);
      const lines = [ctx.record?.text];
      let coolingWarning = false;
      if (!compared && (risk || /isin|sicak|derece|hararet/.test(q) || topic==='heat' || topic==='gpu_heat')) {
        const profiles = (await this.telemetryService.getCoolingProfile(ctx.host)).filter(p=>parts.includes(p.part));
        facts.push(...profiles.map(p=>p.text));
        for (const p of profiles) {
          if (p.status==='warning') {
            coolingWarning=true;
            lines.push(p.text);
            if (!('heat' in p && p.heat)) continue;
            for(const c of this.ragService.coolingCases(p.part)) if(!cases.some(v=>v.id===c.id)) cases.push(c);
          } else if (!risk && !thermalHistory) lines.push(p.text);
        }
      }
      if (risk && parts.length===4) lines.push('Son 15 dakikanın sağlık puanı '+ctx.healthScore.score+'/100. Bu puan gelecekteki arıza olasılığını göstermez.');
      const evidence=symptomEvidence(ctx,parts,minutes,events,startMs,thermalHistory,!crash || xmp,false);
      facts.push(...evidence.facts);
      if(risk) facts.push('Son 15 dakika sağlık puanı '+ctx.healthScore.score+'/100.');
      if (!thermalHistory && parts.length===1 && (topic==='gpu_heat'||topic==='heat') &&
          !coolingWarning && !evidence.repeated && !evidence.hasEvents && minutes.some(m=>
            Date.parse(m.windowEndIso)>startMs-7*86400000 && Date.parse(m.windowEndIso)<=startMs &&
            (topic==='gpu_heat'?m.gpuTempAvg:m.cpuTempAvg)!=null)) {
        lines.unshift('Son haftanın kayıtlarında üç gün tekrarlayan yüksek sıcaklık veya ilgili Windows hatası bulamadım. Sorun sadece oyunda oluyorsa oyun sırasında sıcaklığı ve yükü birlikte izle.');
      }
      lines.push(evidence.text);
      for(const {entry} of this.ragService.retrieveContext({alertCategories:[],events:evidence.relevant,topK:2})){
        evidenceIds.push(entry.id);
        facts.push(entry.plainExplanation);
        lines.push(entry.title+' — '+entry.plainExplanation);
      }
      if (parts.includes('DISK') && /disk|sata|usb/.test(topic??'')) {
        const report = await reliability.get(ctx.host);
        rememberDisk(report);
        lines.push(report?.disks.length ? 'Disk sağlık kaydı (' + new Date(report.measuredAt).toLocaleString('tr-TR')+
          ') — '+report.disks.slice(0,2).map(d=>d.text).join(' ') : 'Disk sağlık sayaçları henüz okunamadı.');
      }
      if (ctx.record?.component==='RAM') lines.push('Bellek dolarsa Görev Yöneticisi’nde İşlemler sekmesini Bellek sütununa göre sırala. Yüksek kullanım tek başına RAM arızası göstermez.');
      const text=lines.filter(Boolean).join('\n\n');
      ctx.record={text};
    }
    const { systemPrompt, userPrompt } = buildChatPrompt(dto.question, ctx);
    const promptTokensEst = estimateTokens(systemPrompt + '\n' + userPrompt);

    const llmResult = await this.llmProvider.generateChatAnswer(
      systemPrompt,
      userPrompt,
      dto.question,
      ctx,
      period?.error ? 'rag-local' : dto.provider,
      {facts,cases,topic,period:!!period},
    );

    return {
      host: ctx.host,
      question: dto.question,
      answer: [llmResult.answer, ...(cases.length && llmResult.provider!=='gemini' ? [
        'Benzer forum vakaları (kullanıcı beyanı, cihazına ait teşhis değildir)',
        ...cases.map((c, i) => `[${i + 1}] ${c.plainExplanation}`),
        ...new Set(cases.map(c => c.recommendedActions[0])),
      ] : [])].join('\n\n'),
      caseSources: [...cases.map(c => ({ id: c.id, title: c.title, url: c.sourceUrl })),
        ...(reference ? [{ id: reference.id, title: 'Microsoft · ' + reference.title, url: reference.url }] : [])],
      provider: llmResult.provider,
      forumModelTopic: match?.learned,
      model: llmResult.model,
      healthScore: ctx.healthScore.score,
      status: ctx.healthScore.status,
      weeklySummary: ctx.weeklySummary,
      citedKnowledgeIds: [...(ctx.record ? evidenceIds : ctx.ragMatches.map(m => m.entry.id)), ...cases.map(c => c.id),
        ...(reference ? [reference.id] : [])],
      promptTokensEst: llmResult.promptTokensEst ?? promptTokensEst,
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
