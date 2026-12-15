import { Injectable } from '@nestjs/common';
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
  'KB-KERNEL-POWER-41': /(?:^|-)kernel-power$/i,
  'KB-BUGCHECK-1001': /^(bugcheck|microsoft-windows-wer-systemerrorreporting)$/i,
};

@Injectable()
export class RagService {
  searchKnowledgeBase(query?: string, limit = 16): KnowledgeEntry[] {
    if (!query || !query.trim()) {
      return HARDWARE_KNOWLEDGE_BASE.slice(0, limit);
    }

    const q = query.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter((t) => t.length >= 2);

    const scored = HARDWARE_KNOWLEDGE_BASE.map((entry) => {
      let score = 0;
      const haystack = [
        entry.id,
        entry.title,
        entry.component,
        entry.plainExplanation,
        entry.technicalRootCause,
        ...entry.categories,
        ...entry.keywords,
        ...entry.eventIds.map(String),
      ]
        .join(' ')
        .toLowerCase();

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
