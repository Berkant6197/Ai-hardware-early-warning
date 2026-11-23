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
  eventIds: number[];
  sources: string[];
  userQuestion?: string;
  topK?: number;
}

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
    const topK = input.topK ?? 4;
    const questionLower = (input.userQuestion || '').toLowerCase();
    const questionTokens = questionLower
      .split(/[^a-z0-9çğıöşü]+/i)
      .filter((t) => t.length >= 2);
    const sourcesLower = input.sources.map((s) => s.toLowerCase());

    const matches: RagMatch[] = [];

    for (const entry of HARDWARE_KNOWLEDGE_BASE) {
      let score = 0;
      const reasons: string[] = [];

      const matchedIds = entry.eventIds.filter((id) => input.eventIds.includes(id));
      if (matchedIds.length > 0) {
        score += 6 * matchedIds.length;
        reasons.push(`EventID:${matchedIds.join(',')}`);
      }

      const matchedCats = entry.categories.filter((c) =>
        input.alertCategories.includes(c),
      );
      if (matchedCats.length > 0) {
        score += 5 * matchedCats.length;
        reasons.push(`Category:${matchedCats.join(',')}`);
      }

      const matchedSources = sourcesLower.filter((src) =>
        entry.keywords.some((kw) => src.includes(kw)),
      );
      if (matchedSources.length > 0) {
        score += 4;
        reasons.push(`LogSource:${matchedSources[0]}`);
      }

      if (questionTokens.length > 0) {
        const entryText = [
          entry.title,
          entry.component,
          entry.plainExplanation,
          ...entry.keywords,
        ]
          .join(' ')
          .toLowerCase();

        const hits = questionTokens.filter((tok) => entryText.includes(tok));
        if (hits.length > 0) {
          score += Math.min(8, hits.length * 2);
          reasons.push(`Query:${hits.slice(0, 3).join(',')}`);
        }
      }

      if (score > 0) {
        matches.push({ entry, score, matchedReasons: reasons });
      }
    }

    matches.sort((a, b) => b.score - a.score);
    if (matches.length > 0) {
      return matches.slice(0, topK);
    }

    // Preventive fallback when system is healthy and user asks a general checkup question
    const fallbackIds = ['KB-DISK-CAPACITY-IO', 'KB-GPU-THERMAL-AGING'];
    return HARDWARE_KNOWLEDGE_BASE.filter((e) => fallbackIds.includes(e.id)).map(
      (entry) => ({
        entry,
        score: 1,
        matchedReasons: ['PreventiveBaseline'],
      }),
    );
  }
}
