import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface SearchResult {
  url: string;
  host: string;
  title: string;
  favicon: string;
  snippet: string;
  score: number;
}

export interface BlockedBrand {
  brand: string;
  host: string;
  reason: string;
}

export interface SearchResponse {
  query: string;
  terms: string[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  tookMs: number;
  results: SearchResult[];
  suggestions: string[];
  blockedBrand: BlockedBrand | null;
}

export interface IndexStats {
  documents: number;
  uniqueTerms: number;
  postings: number;
  failedDocuments: number;
  uniqueWords: number;
}

export interface Health {
  status: string;
  service: string;
  database: string;
  documents: number;
  indexing: boolean;
  version: string;
  time: string;
}

export interface LifetimeStats {
  searches: number;
  withResults: number;
  withoutResults: number;
  successRate: number;
  firstSearchAt: string | null;
}

export interface StatsOverview {
  windowDays: number;
  totalSearches: number;
  totalClicks: number;
  zeroResultSearches: number;
  searchesToday: number;
  averageMs: number;
  topQueries: { query: string; count: number }[];
  zeroResultQueries: { query: string; count: number }[];
  topResults: { url: string; count: number }[];
  daily: { day: string; searches: number }[];
  lifetime: LifetimeStats;
  index: IndexStats;
  failures: { url: string; host: string; fetch_status: string; indexed_at: string }[];
  slowestQueries: { query: string; took_ms: number; result_count: number; created_at: string }[];
}

@Injectable({ providedIn: 'root' })
export class SearchApi {
  private readonly http = inject(HttpClient);

  search(query: string, page = 1, limit = 10): Observable<SearchResponse> {
    const params = new HttpParams()
      .set('q', query)
      .set('page', String(page))
      .set('limit', String(limit));
    return this.http.get<SearchResponse>('/api/search', { params });
  }

  /** Fire-and-forget: a click must never block navigation. */
  trackClick(query: string, url: string): void {
    this.http.post('/api/click', { q: query, url }).subscribe({
      error: () => {},
    });
  }

  stats(days = 30): Observable<StatsOverview> {
    const params = new HttpParams().set('days', String(days));
    return this.http.get<StatsOverview>('/api/stats/overview', { params });
  }

  health(): Observable<Health> {
    return this.http.get<Health>('/api/health');
  }

  suggest(prefix: string): Observable<{ suggestions: string[] }> {
    const params = new HttpParams().set('q', prefix);
    return this.http.get<{ suggestions: string[] }>('/api/suggest', { params });
  }
}
