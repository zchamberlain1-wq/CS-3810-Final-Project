import {
  Component,
  DestroyRef,
  inject,
  input,
  signal,
  effect,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { SearchApi, SearchResponse, SearchResult } from '../search-api';

@Component({
  selector: 'app-search',
  imports: [RouterLink, FormsModule],
  template: `
    <main class="results-page">
      <header class="results-header">
        <a routerLink="/" class="logo">Skim</a>

        <form class="search-box" (submit)="submit($event)">
          <input
            type="text"
            name="q"
            [ngModel]="draft()"
            (ngModelChange)="draft.set($event)"
            autocomplete="off"
            autofocus
          />
          <button type="submit" aria-label="Search">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path
                fill="currentColor"
                d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"
              />
            </svg>
          </button>
        </form>

        <a routerLink="/stats" class="stats-link">Statistics</a>
      </header>

      @if (loading()) {
        <p class="status-line">Searching…</p>
      } @else if (error()) {
        <div class="notice error">
          <strong>Could not reach the search service.</strong>
          <span>Is the backend running?</span>
        </div>
      } @else if (data(); as d) {
        <p class="status-line">
          {{ d.total }} {{ d.total === 1 ? 'result' : 'results' }}
          @if (d.query) {
            <span class="muted">for “{{ d.query }}” ({{ d.tookMs }} ms)</span>
          }
        </p>

        @if (d.blockedBrand; as blocked) {
          <div class="notice info">
            <strong>{{ blocked.brand }} is not in this index.</strong>
            <span>
              {{ blocked.host }} could not be crawled
              ({{ reasonText(blocked.reason) }}), so results below are from
              other sites. This is a gap in the index, not a ranking problem.
            </span>
          </div>
        }

        @if (d.results.length === 0) {
          @if (indexing()) {
            <div class="notice">
              <strong>The index is still being built.</strong>
              <span>
                Skim is crawling its seed sites now. Results will appear here
                automatically — this page checks again every few seconds.
              </span>
            </div>
          } @else {
            <div class="notice">
              <strong>No results for “{{ d.query }}”.</strong>
              @if (d.suggestions.length) {
                <span class="did-mean">
                  Did you mean
                  @for (s of d.suggestions.slice(0, 3); track s; let last = $last) {
                    <a [routerLink]="[]" [queryParams]="{ q: s }">{{ s }}</a>{{ last ? '' : ', ' }}
                  }?
                </span>
              } @else {
                <span>Try a different word, or ask the admin to index more sites.</span>
              }
            </div>
          }
        }

        <section class="results-list">
          @for (result of d.results; track result.url) {
            <article class="result">
              <div class="result-head">
                <img
                  class="favicon"
                  [src]="result.favicon"
                  [alt]="''"
                  width="18"
                  height="18"
                  (error)="onFaviconError($event)"
                />
                <div class="result-source">
                  <span class="site-name">{{ result.host }}</span>
                  <span class="site-url">{{ result.url }}</span>
                </div>
              </div>

              <a
                class="result-title"
                [href]="result.url"
                target="_blank"
                rel="noopener"
                (click)="onResultClick(result)"
              >
                {{ result.title }}
              </a>

              <p class="result-snippet">{{ result.snippet }}</p>
            </article>
          }
        </section>

        @if (d.totalPages > 1) {
          <nav class="pager">
            @if (d.page > 1) {
              <a class="pager-btn" [routerLink]="[]" [queryParams]="{ q: d.query, page: d.page - 1 }">Previous</a>
            } @else {
              <span class="pager-btn disabled">Previous</span>
            }

            <span class="pager-numbers">
              @for (p of pageWindow(d.page, d.totalPages); track p) {
                @if (p === 0) {
                  <span class="pager-gap">…</span>
                } @else if (p === d.page) {
                  <span class="pager-num current">{{ p }}</span>
                } @else {
                  <a class="pager-num" [routerLink]="[]" [queryParams]="{ q: d.query, page: p }">{{ p }}</a>
                }
              }
            </span>

            @if (d.page < d.totalPages) {
              <a class="pager-btn" [routerLink]="[]" [queryParams]="{ q: d.query, page: d.page + 1 }">Next</a>
            } @else {
              <span class="pager-btn disabled">Next</span>
            }
          </nav>
        }
      }
    </main>
  `,
  styles: [
    `
      .results-page {
        max-width: 660px;
        padding: 0 16px 64px;
      }

      .results-header {
        display: flex;
        align-items: center;
        gap: 20px;
        padding: 18px 0;
        position: sticky;
        top: 0;
        background: #fff;
        z-index: 10;
        border-bottom: 1px solid #ebebeb;
      }

      .logo {
        font-size: 30px;
        font-weight: 500;
        letter-spacing: -1.5px;
        color: #1a73e8;
        text-decoration: none;
        flex: none;
      }

      .search-box {
        display: flex;
        align-items: center;
        flex: 1;
        height: 44px;
        padding: 0 6px 0 18px;
        border: 1px solid #dfe1e5;
        border-radius: 24px;
        background: #fff;
        transition: box-shadow 0.2s, border-color 0.2s;
      }

      .search-box:focus-within {
        border-color: transparent;
        box-shadow: 0 1px 6px rgba(32, 33, 36, 0.28);
      }

      .search-box input {
        flex: 1;
        border: none;
        outline: none;
        font-size: 16px;
        background: transparent;
        color: #202124;
        min-width: 0;
      }

      .search-box button {
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: #1a73e8;
        cursor: pointer;
        flex: none;
      }

      .search-box button:hover {
        background: #f1f3f4;
      }

      .stats-link {
        font-size: 13px;
        color: #5f6368;
        text-decoration: none;
        flex: none;
      }

      .stats-link:hover {
        text-decoration: underline;
      }

      .status-line {
        font-size: 13px;
        color: #202124;
        margin: 16px 0 20px;
      }

      .muted {
        color: #70757a;
      }

      .notice {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 18px 20px;
        border: 1px solid #dfe1e5;
        border-radius: 8px;
        background: #fafafa;
        font-size: 14px;
        color: #4d5156;
      }

      .notice.error {
        border-color: #f6c6c2;
        background: #fdf3f2;
        color: #a50e0e;
      }

      .notice.info {
        border-color: #d2e3fc;
        background: #f1f6fe;
        color: #174ea6;
        margin-bottom: 24px;
      }

      .did-mean a {
        color: #1a0dab;
        text-decoration: none;
      }

      .did-mean a:hover {
        text-decoration: underline;
      }

      .result + .result {
        margin-top: 28px;
      }

      .result-head {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-bottom: 6px;
      }

      .favicon {
        border-radius: 50%;
        background: #f1f3f4;
        flex: none;
        object-fit: contain;
      }

      .result-source {
        display: flex;
        flex-direction: column;
        line-height: 1.35;
        overflow: hidden;
      }

      .site-name {
        font-size: 14px;
        color: #202124;
      }

      .site-url {
        font-size: 12px;
        color: #4d5156;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .result-title {
        display: block;
        font-size: 20px;
        line-height: 1.3;
        color: #1a0dab;
        text-decoration: none;
        margin-bottom: 4px;
      }

      .result-title:hover {
        text-decoration: underline;
      }

      .result-snippet {
        font-size: 14px;
        line-height: 1.58;
        color: #4d5156;
        margin: 0;
        overflow-wrap: anywhere;
      }

      .pager {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 14px;
        margin-top: 40px;
        font-size: 14px;
      }

      .pager-btn {
        padding: 8px 16px;
        color: #1a73e8;
        background: #fff;
        border: 1px solid #dfe1e5;
        border-radius: 4px;
        text-decoration: none;
      }

      .pager-btn:hover {
        background: #f8f9fa;
      }

      .pager-btn.disabled {
        color: #bdc1c6;
        cursor: default;
      }

      .pager-numbers {
        display: flex;
        align-items: center;
        gap: 2px;
      }

      .pager-num {
        display: grid;
        place-items: center;
        min-width: 30px;
        height: 30px;
        padding: 0 6px;
        border-radius: 4px;
        font-size: 13px;
        color: #1a73e8;
        text-decoration: none;
      }

      .pager-num:hover {
        background: #f1f3f4;
      }

      .pager-num.current {
        color: #202124;
        font-weight: 500;
      }

      .pager-gap {
        padding: 0 4px;
        color: #9aa0a6;
        font-size: 13px;
      }
    `,
  ],
})
export class SearchPage {
  private readonly api = inject(SearchApi);
  private readonly router = inject(Router);

  /** Bound from the URL, so results survive a refresh and the back button. */
  readonly q = input<string>('');
  readonly page = input<string>('1');

  protected readonly draft = signal('');
  protected readonly data = signal<SearchResponse | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal(false);
  protected readonly indexing = signal(false);

  private requestId = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    // Re-run whenever the URL's q/page change.
    effect(() => {
      const query = (this.q() ?? '').trim();
      const page = Number.parseInt(this.page() ?? '1', 10) || 1;

      this.draft.set(query);

      if (!query) {
        this.data.set(null);
        this.loading.set(false);
        this.error.set(false);
        return;
      }

      this.run(query, page);
    });

    this.destroyRef.onDestroy(() => this.cancelPoll());
  }

  private run(query: string, page: number, { quiet = false } = {}): void {
    const id = ++this.requestId;
    if (!quiet) this.loading.set(true);
    this.error.set(false);

    this.api.search(query, page).subscribe({
      next: (response) => {
        // A slower earlier request must not overwrite a newer one.
        if (id !== this.requestId) return;
        this.data.set(response);
        this.loading.set(false);
        // If the corpus was empty and a first-boot crawl is running, ask again
        // shortly so results appear without the user reloading.
        this.checkIndexing(query, page, response.total);
      },
      error: () => {
        if (id !== this.requestId) return;
        this.error.set(true);
        this.loading.set(false);
        this.data.set(null);
      },
    });
  }

  private checkIndexing(query: string, page: number, total: number): void {
    if (total > 0) {
      this.indexing.set(false);
      this.cancelPoll();
      return;
    }

    this.api.health().subscribe({
      next: (health) => {
        this.indexing.set(health.indexing);

        if (health.indexing) {
          this.cancelPoll();
          this.pollTimer = setTimeout(() => {
            this.pollTimer = null;
            this.run(query, page, { quiet: true });
          }, 3000);
        } else {
          this.cancelPoll();
        }
      },
      error: () => {
        this.indexing.set(false);
        this.cancelPoll();
      },
    });
  }

  private cancelPoll(): void {
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const query = this.draft().trim();
    if (!query) return;
    this.router.navigate(['/search'], { queryParams: { q: query } });
  }

  protected onResultClick(result: SearchResult): void {
    this.api.trackClick(this.data()?.query ?? '', result.url);
  }

  protected onFaviconError(event: Event): void {
    // A broken favicon should not leave a broken-image glyph in the results.
    const img = event.target as HTMLImageElement;
    img.style.visibility = 'hidden';
  }

  protected suggestionText(suggestions: string[]): string {
    return suggestions.slice(0, 3).map((s) => `“${s}”`).join(', ');
  }

  protected reasonText(reason: string): string {
    if (reason === 'robots_disallow') return "the site's robots.txt disallows it";
    if (reason === 'timeout') return 'it did not respond in time';
    if (reason.startsWith('http_')) return `it blocked the crawler (${reason.slice(5)})`;
    return reason;
  }

  /**
   * A short run of page numbers around the current page, at most 7 entries:
   * first, neighbours, last, with 0 marking a gap. A 100-page result set must
   * not render 100 links.
   */
  protected pageWindow(current: number, total: number): number[] {
    if (total <= 7) {
      return Array.from({ length: total }, (_, i) => i + 1);
    }

    const pages = new Set<number>([1, total, current]);
    for (let offset = 1; offset <= 2; offset++) {
      if (current - offset > 1) pages.add(current - offset);
      if (current + offset < total) pages.add(current + offset);
    }

    const sorted = [...pages].sort((a, b) => a - b);
    const out: number[] = [];

    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push(0); // ellipsis
      out.push(sorted[i]);
    }

    return out;
  }
}
