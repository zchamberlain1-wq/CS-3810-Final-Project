import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SearchApi, StatsOverview } from '../search-api';

@Component({
  selector: 'app-stats',
  imports: [RouterLink],
  template: `
    <main class="stats-page">
      <header class="page-header">
        <a routerLink="/" class="logo">Skim</a>
        <h1>Statistics</h1>

        <div class="range">
          @for (option of ranges; track option.days) {
            <button
              type="button"
              [class.active]="days() === option.days"
              (click)="setRange(option.days)"
            >
              {{ option.label }}
            </button>
          }
        </div>
      </header>

      @if (loading()) {
        <p class="loading">Loading statistics…</p>
      } @else if (error()) {
        <div class="notice error">
          <strong>Could not load statistics.</strong>
          <span>Is the backend running?</span>
        </div>
      } @else if (data(); as d) {
        <!-- Traffic: how much the engine is used -->
        <section class="section">
          <h2>Traffic</h2>
          <div class="cards">
            <article class="card">
              <span class="card-label">Searches today</span>
              <span class="card-value">{{ d.searchesToday }}</span>
              <span class="card-note">since midnight UTC</span>
            </article>
            <article class="card">
              <span class="card-label">Searches, {{ windowLabel(d) }}</span>
              <span class="card-value">{{ d.totalSearches }}</span>
              <span class="card-note">{{ perDay(d) }} per day on average</span>
            </article>
            <article class="card">
              <span class="card-label">Success rate</span>
              <span class="card-value" [class.warn]="d.lifetime.successRate < 70">
                {{ d.lifetime.successRate }}%
              </span>
              <span class="card-note">
                {{ d.lifetime.withoutResults }} of {{ d.lifetime.searches }}
                searches found nothing
              </span>
            </article>
            <article class="card">
              <span class="card-label">Average response</span>
              <span class="card-value">{{ d.averageMs }}<small> ms</small></span>
              <span class="card-note">per search</span>
            </article>
          </div>

          <figure class="chart-block">
            <figcaption>Search volume</figcaption>
            @if (d.totalSearches === 0) {
              <p class="empty-chart">No searches in this period.</p>
            } @else {
              <svg
                class="chart"
                [attr.viewBox]="'0 0 ' + chart().width + ' ' + chart().height"
                preserveAspectRatio="none"
                role="img"
                aria-label="Search volume over time"
              >
                @for (bar of chart().bars; track bar.day) {
                  <rect
                    [attr.x]="bar.x"
                    [attr.y]="bar.y"
                    [attr.width]="bar.width"
                    [attr.height]="bar.height"
                    rx="2"
                  >
                    <title>{{ bar.day }}: {{ bar.searches }} searches</title>
                  </rect>
                }
              </svg>
              <div class="axis">
                <span>{{ d.daily[0].day }}</span>
                <span class="axis-mid">
                  @if (d.daily.length === 1) {
                    {{ d.daily[0].searches }} searches today
                  } @else {
                    peak {{ chart().peak }}/day
                  }
                </span>
                <span>{{ d.daily[d.daily.length - 1].day }}</span>
              </div>
            }
          </figure>
        </section>

        <!-- Problems: what is going wrong -->
        <section class="section">
          <h2>
            Issues
            @if (issueCount() > 0) {
              <span class="badge">{{ issueCount() }}</span>
            }
          </h2>

          <div class="two-col">
            <div class="panel">
              <h3>Unanswered searches</h3>
              <p class="panel-note">
                Queries that returned nothing — the clearest signal of content
                the index is missing.
              </p>
              @if (d.zeroResultQueries.length === 0) {
                <p class="empty">No unanswered searches in this period.</p>
              } @else {
                <table>
                  <thead>
                    <tr>
                      <th>Query</th>
                      <th class="num">Times</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of d.zeroResultQueries; track row.query) {
                      <tr>
                        <td>
                          <a [routerLink]="['/search']" [queryParams]="{ q: row.query }">
                            {{ row.query }}
                          </a>
                        </td>
                        <td class="num">{{ row.count }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              }
            </div>

            <div class="panel">
              <h3>Failed crawls</h3>
              <p class="panel-note">
                Sites that could not be indexed. Search will never return them
                until this is resolved.
              </p>
              @if (d.failures.length === 0) {
                <p class="empty">
                  @if (d.index.documents === 0) {
                    Nothing indexed yet — no failures to report.
                  } @else {
                    Every seed site indexed successfully.
                  }
                </p>
              } @else {
                <table>
                  <thead>
                    <tr>
                      <th>Site</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of d.failures; track row.url) {
                      <tr>
                        <td class="host">{{ row.host }}</td>
                        <td>
                          <span class="reason" [class]="reasonClass(row.fetch_status)">
                            {{ reasonLabel(row.fetch_status) }}
                          </span>
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              }
            </div>
          </div>
        </section>

        <!-- What users search for -->
        <section class="section">
          <h2>What people search for</h2>
          <div class="two-col">
            <div class="panel">
              <h3>Top queries</h3>
              @if (d.topQueries.length === 0) {
                <p class="empty">No searches in this period.</p>
              } @else {
                <table>
                  <thead>
                    <tr>
                      <th>Query</th>
                      <th class="num">Searches</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of d.topQueries; track row.query) {
                      <tr>
                        <td>
                          <a [routerLink]="['/search']" [queryParams]="{ q: row.query }">
                            {{ row.query }}
                          </a>
                        </td>
                        <td class="num">{{ row.count }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              }
            </div>

            <div class="panel">
              <h3>Most returned results</h3>
              <p class="panel-note">
                Which page wins the top spot most often.
              </p>
              @if (d.topResults.length === 0) {
                <p class="empty">No searches in this period.</p>
              } @else {
                <table>
                  <thead>
                    <tr>
                      <th>Site</th>
                      <th class="num">Times #1</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of d.topResults; track row.url) {
                      <tr>
                        <td class="host">{{ hostOf(row.url) }}</td>
                        <td class="num">{{ row.count }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              }
            </div>
          </div>
        </section>

        <!-- The index itself -->
        <section class="section">
          <h2>Index</h2>
          <div class="cards">
            <article class="card">
              <span class="card-label">Pages indexed</span>
              <span class="card-value">{{ d.index.documents }}</span>
            </article>
            <article class="card">
              <span class="card-label">Unique words</span>
              <span class="card-value">{{ d.index.uniqueWords.toLocaleString() }}</span>
            </article>
            <article class="card">
              <span class="card-label">Index entries</span>
              <span class="card-value">{{ d.index.postings.toLocaleString() }}</span>
            </article>
            <article class="card">
              <span class="card-label">Failed sources</span>
              <span class="card-value" [class.warn]="d.index.failedDocuments > 0">
                {{ d.index.failedDocuments }}
              </span>
            </article>
          </div>

          @if (d.slowestQueries.length > 0) {
            <div class="panel">
              <h3>Slowest searches</h3>
              <p class="panel-note">
                Anything above roughly 50 ms would mean the query planner is
                doing more work than it should.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Query</th>
                    <th class="num">Time</th>
                    <th class="num">Results</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of d.slowestQueries; track row.query + row.created_at) {
                    <tr>
                      <td>{{ row.query }}</td>
                      <td class="num">{{ row.took_ms.toFixed(2) }} ms</td>
                      <td class="num">{{ row.result_count }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>

        @if (d.lifetime.firstSearchAt) {
          <footer class="page-foot">
            Recording since {{ formatDate(d.lifetime.firstSearchAt) }}
          </footer>
        }
      }
    </main>
  `,
  styles: [
    `
      .stats-page {
        max-width: 960px;
        margin: 0 auto;
        padding: 24px 16px 64px;
      }

      .page-header {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 16px;
        margin-bottom: 8px;
      }

      .logo {
        font-size: 30px;
        font-weight: 500;
        letter-spacing: -1.5px;
        color: #1a73e8;
        text-decoration: none;
      }

      h1 {
        font-size: 22px;
        font-weight: 400;
        color: #202124;
        margin: 0;
        flex: 1;
      }

      .range {
        display: flex;
        gap: 2px;
        border: 1px solid #dfe1e5;
        border-radius: 6px;
        overflow: hidden;
      }

      .range button {
        padding: 6px 12px;
        font-size: 13px;
        background: #fff;
        color: #3c4043;
        border: none;
        border-right: 1px solid #dfe1e5;
        cursor: pointer;
      }

      .range button:last-child {
        border-right: none;
      }

      .range button:hover {
        background: #f8f9fa;
      }

      .range button.active {
        background: #e8f0fe;
        color: #1967d2;
        font-weight: 500;
      }

      .section {
        margin-top: 40px;
      }

      h2 {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 16px;
        font-weight: 500;
        color: #202124;
        margin: 0 0 16px;
        padding-bottom: 8px;
        border-bottom: 1px solid #ebebeb;
      }

      .badge {
        display: inline-grid;
        place-items: center;
        min-width: 20px;
        height: 20px;
        padding: 0 6px;
        border-radius: 10px;
        background: #fce8e6;
        color: #c5221f;
        font-size: 12px;
        font-weight: 500;
      }

      h3 {
        font-size: 14px;
        font-weight: 500;
        color: #202124;
        margin: 0 0 4px;
      }

      .cards {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
        gap: 12px;
      }

      .card {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 16px 18px;
        border: 1px solid #dfe1e5;
        border-radius: 8px;
        background: #fff;
      }

      .card-label {
        font-size: 13px;
        color: #5f6368;
      }

      .card-value {
        font-size: 30px;
        font-weight: 500;
        color: #202124;
        line-height: 1.1;
      }

      .card-value.warn {
        color: #c5221f;
      }

      .card-value small {
        font-size: 15px;
        font-weight: 400;
        color: #5f6368;
      }

      .card-note {
        font-size: 12px;
        color: #70757a;
      }

      .chart-block {
        margin: 20px 0 0;
        padding: 16px 18px 10px;
        border: 1px solid #dfe1e5;
        border-radius: 8px;
        background: #fff;
      }

      figcaption {
        font-size: 13px;
        color: #5f6368;
        margin-bottom: 12px;
      }

      .chart {
        display: block;
        width: 100%;
        height: 120px;
      }

      .chart rect {
        fill: #1a73e8;
      }

      .chart rect:hover {
        fill: #174ea6;
      }

      .axis {
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        color: #9aa0a6;
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid #f1f3f4;
      }

      .axis-mid {
        color: #5f6368;
      }

      .empty-chart {
        font-size: 13px;
        color: #70757a;
        padding: 30px 0;
        text-align: center;
        margin: 0;
      }

      .two-col {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
        gap: 16px;
      }

      .panel {
        padding: 16px 18px;
        border: 1px solid #dfe1e5;
        border-radius: 8px;
        background: #fff;
        overflow: hidden;
      }

      .panel-note {
        font-size: 12px;
        color: #70757a;
        margin: 0 0 12px;
        line-height: 1.5;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 13px;
      }

      th,
      td {
        text-align: left;
        padding: 7px 8px;
        border-bottom: 1px solid #f1f3f4;
        color: #202124;
      }

      th {
        font-weight: 500;
        color: #5f6368;
        font-size: 12px;
      }

      tbody tr:last-child td {
        border-bottom: none;
      }

      td a {
        color: #1a0dab;
        text-decoration: none;
      }

      td a:hover {
        text-decoration: underline;
      }

      .num {
        text-align: right;
        width: 76px;
        font-variant-numeric: tabular-nums;
      }

      .host {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        color: #3c4043;
      }

      .reason {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 10px;
        font-size: 11px;
        background: #f1f3f4;
        color: #5f6368;
      }

      .reason.robots {
        background: #e6f4ea;
        color: #137333;
      }

      .reason.blocked {
        background: #fef7e0;
        color: #b06000;
      }

      .reason.timeout {
        background: #fce8e6;
        color: #c5221f;
      }

      .empty {
        font-size: 13px;
        color: #70757a;
        padding: 12px 0;
        margin: 0;
      }

      .notice {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 18px 20px;
        border-radius: 8px;
        font-size: 14px;
      }

      .notice.error {
        border: 1px solid #f6c6c2;
        background: #fdf3f2;
        color: #a50e0e;
      }

      .loading {
        font-size: 14px;
        color: #5f6368;
      }

      .page-foot {
        margin-top: 40px;
        padding-top: 16px;
        border-top: 1px solid #ebebeb;
        font-size: 12px;
        color: #9aa0a6;
      }
    `,
  ],
})
export class StatsPage {
  private readonly api = inject(SearchApi);

  protected readonly ranges = [
    { label: '24 h', days: 1 },
    { label: '7 days', days: 7 },
    { label: '30 days', days: 30 },
    { label: '90 days', days: 90 },
  ];

  protected readonly days = signal(30);
  protected readonly data = signal<StatsOverview | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);

  constructor() {
    this.load();
  }

  protected setRange(days: number): void {
    if (this.days() === days) return;
    this.days.set(days);
    this.load();
  }

  private load(): void {
    this.loading.set(true);
    this.error.set(false);

    this.api.stats(this.days()).subscribe({
      next: (response) => {
        this.data.set(response);
        this.loading.set(false);
      },
      error: () => {
        this.error.set(true);
        this.loading.set(false);
        this.data.set(null);
      },
    });
  }

  /** Build bar geometry once, so the template stays declarative. */
  protected readonly chart = computed(() => {
    const empty = { width: 600, height: 120, peak: 0, bars: [] as {
      day: string; searches: number; x: number; y: number; width: number; height: number;
    }[] };

    const rows = this.data()?.daily ?? [];
    if (rows.length === 0) return empty;

    const width = 600;
    const height = 120;
    const peak = Math.max(...rows.map((r) => r.searches), 1);
    const gap = rows.length > 60 ? 0 : 2;
    const slot = width / rows.length;
    const barWidth = Math.max(1, slot - gap);

    const bars = rows.map((row, index) => {
      const barHeight = (row.searches / peak) * height;
      return {
        day: row.day,
        searches: row.searches,
        x: index * slot,
        y: height - barHeight,
        width: barWidth,
        height: barHeight,
      };
    });

    return { width, height, peak, bars };
  });

  protected readonly issueCount = computed(() => {
    const d = this.data();
    if (!d) return 0;
    return d.zeroResultQueries.length + d.failures.length;
  });

  /** "last 24 hours" reads better than "last 1 days". */
  protected windowLabel(d: StatsOverview): string {
    return d.windowDays === 1 ? 'last 24 hours' : `last ${d.windowDays} days`;
  }

  protected perDay(d: StatsOverview): string {
    if (d.windowDays === 0) return '0';
    return (d.totalSearches / d.windowDays).toFixed(1);
  }

  protected hostOf(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  }

  protected reasonLabel(reason: string): string {
    if (reason === 'robots_disallow') return 'blocked by robots.txt';
    if (reason === 'timeout') return 'timed out';
    if (reason === 'not_html') return 'not a web page';
    if (reason === 'index_error') return 'indexing failed';
    if (reason.startsWith('http_')) return `HTTP ${reason.slice(5)}`;
    return reason;
  }

  protected reasonClass(reason: string): string {
    if (reason === 'robots_disallow') return 'robots';
    if (reason === 'timeout') return 'timeout';
    if (reason.startsWith('http_')) return 'blocked';
    return '';
  }

  protected formatDate(iso: string): string {
    try {
      return new Date(iso).toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }
}
