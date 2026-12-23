import { Injectable } from '@nestjs/common';
import { forumTopic } from './forum-model';
import { lookupStop, stopReferences } from '../analysis/stop-codes';
import { FORUM_CASES } from './knowledge-base/forum-cases';
import {
  HARDWARE_KNOWLEDGE_BASE,
  KnowledgeEntry,
} from './knowledge-base/hardware-kb.data';

export interface RagMatch {
  entry: KnowledgeEntry;
  score: number;
  matchedReasons: string[];
}

export interface RetrieveContextInput {
  alertCategories: string[];
  events: Array<{ eventId: number; source: string }>;
  topK?: number;
}

const eventSources: Readonly<Record<string, RegExp>> = {
  'KB-WHEA-19': /(?:^|-)whea-logger$/i,
  'KB-WHEA-18': /(?:^|-)whea-logger$/i,
  'KB-WHEA-47': /(?:^|-)whea-logger$/i,
  'KB-NVLDDMKM-14': /^(nvlddmkm|display)$/i,
  'KB-DISK-7-52': /^disk$/i,
  'KB-DISK-51-153': /^(disk|stornvme|storahci|iastor\w*)$/i,
  'KB-STORAGE-129': /^(stornvme|storahci|iastor\w*)$/i,
  'KB-KERNEL-POWER-41': /(?:^|-)kernel-power$/i,
  'KB-BUGCHECK-1001': /^(bugcheck|(?:microsoft-windows-)?wer-systemerrorreporting)$/i,
};

function normalize(text: string) {
  return text.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i').replace(/[_-]+/g, ' ').trim();
}

// Require a stop code, provider-specific event or combination of symptoms.
// A single generic word such as "RAM" must not suggest a failed part.
function caseTopic(q: string) {
  const code = lookupStop(q)?.code;
  if (code === '0x00000133') return 'dpc';
  if (code === '0x0000009F') return 'sleep';
  if (code === '0x00000116') return 'video';
  if (code === '0x000000EF') return 'critical';
  if (code === '0x0000001A') return 'memory';
  if (/batarya|\bpil\b/.test(q) && /kapasite|asinma|yipran|kapan/.test(q)) return 'battery';
  if (/sektor|sector/.test(q) && /bekle|pending|smart|bozuk/.test(q)) return 'sector';
  if (/nvme|ssd/.test(q) && /salt okunur|read only/.test(q)) return 'readonly';
  if (/\b0x0*101\b|clock watchdog timeout/.test(q)) return 'clock';
  if (/memory management/.test(q)) return 'memory';
  if (/whea/.test(q) && /\b18\b|cache hierarchy/.test(q)) return 'whea';
  if (/uaspstor/.test(q) && /\b129\b/.test(q) ||
      /harici|usb/.test(q) && /ssd/.test(q) && /donma|donuyor|takil/.test(q)) return 'usb';
  if (/discord/.test(q) && /paylas|yayin/.test(q) && /cok|don|kilit|siyah/.test(q)) return 'discord';
  if (/nvlddmkm/.test(q) && /\b153\b|siyah ekran/.test(q)) return 'nvidia';
  if (/5600x/.test(q) && /mavi ekran|bsod/.test(q)) return 'ryzen';
  if (/memtest|\bram\b|belle[kğg]/.test(q) && /mavi ekran|bsod|memtest.*hata/.test(q)) return 'memtest';
  if (/oyun/.test(q) && /siyah ekran|ekran.*karar|goruntu.*gid/.test(q)) return 'black';
  if (/gpu|ekran kart/.test(q) && /isin|sicak|sogut/.test(q) &&
      /forum|benzer vaka|toz|hava akis|baskalar/.test(q)) return 'gpu_heat';
  if (/sata/.test(q) && /ssd|disk/.test(q) && /kaybol|gorunmu|algilanmi|kopuyor/.test(q)) return 'sata';
  if (/islemci|cpu|aio/.test(q) && /bosta|sivi sogut|montaj|termal macun/.test(q) &&
      /isin|sicak|derece/.test(q)) return 'heat';
  return undefined;
}

@Injectable()
export class RagService {
  coolingCases(part: 'CPU'|'GPU') {
    return FORUM_CASES.filter(c=>c.topic===(part==='GPU'?'gpu_heat':'heat'));
  }
  matchCases(question: string, recordedCode?: string) {
    const q = normalize(question);
    const code = lookupStop(q) || /\b0x[\da-f]+\b/.test(q) ? q : recordedCode;
    const rule = code ? caseTopic(normalize(code)) : caseTopic(q);
    const learned = !rule && !code ? forumTopic(q) : undefined;
    const topic = rule ?? learned;
    return {rule, learned, cases: FORUM_CASES.filter(c => c.topic === topic).slice(0, 3)};
  }
  similarCases(question: string, recordedCode?: string) {
    return this.matchCases(question,recordedCode).cases;
  }

  searchKnowledgeBase(query?: string, limit = 16) {
    const catalog = [...HARDWARE_KNOWLEDGE_BASE, ...FORUM_CASES, ...stopReferences.map(r => ({
      ...r, component: 'SYSTEM', keywords: [r.code, '0x' + parseInt(r.code, 16).toString(16)],
    }))];
    if (!query || !query.trim()) {
      return catalog.slice(0, limit);
    }

    const q = normalize(query);
    const topic = caseTopic(q);
    const tokens = q.split(/\s+/).filter((t) => t.length >= 2);

    const scored = catalog.map((entry) => {
      let score = topic && 'topic' in entry && entry.topic === topic ? 20 : 0;
      const haystack = normalize([
        entry.id,
        entry.title,
        entry.component,
        entry.plainExplanation,
        ...('technicalRootCause' in entry ? [entry.technicalRootCause, ...entry.categories, ...entry.eventIds.map(String)] : []),
        ...entry.keywords,
      ]
        .join(' '));

      if (haystack.includes(q)) score += 6;
      for (const tok of tokens) {
        if (haystack.includes(tok)) score += 2;
      }
      return { entry, score };
    })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((item) => item.entry);

    return scored;
  }

  retrieveContext(input: RetrieveContextInput): RagMatch[] {
    const matches: RagMatch[] = [];
    for (const entry of HARDWARE_KNOWLEDGE_BASE) {
      if (entry.eventIds.length) {
        const event = input.events.find(({ eventId, source }) =>
          entry.eventIds.includes(eventId) && eventSources[entry.id]?.test(source.trim()));
        if (event) {
          matches.push({ entry, score: 10, matchedReasons: [`EventID:${event.eventId}`, `LogSource:${event.source}`] });
        }
        continue;
      }
      // A single temperature alert supplies no evidence of long-term thermal aging.
      if (entry.id === 'KB-GPU-THERMAL-AGING') continue;
      const categories = entry.id === 'KB-GPU-FAN-ZERO' ? ['GPU_FAN_FAILURE'] : entry.categories;
      const category = categories.find((value) => input.alertCategories.includes(value));
      if (category) matches.push({ entry, score: 5, matchedReasons: [`Category:${category}`] });
    }
    return matches.sort((a, b) => b.score - a.score).slice(0, input.topK ?? 4);
  }
}
