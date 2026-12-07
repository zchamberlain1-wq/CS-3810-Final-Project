import {
  Component,
  DestroyRef,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subject, debounceTime, distinctUntilChanged, switchMap } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SearchApi } from '../search-api';

@Component({
  selector: 'app-landing',
  imports: [RouterLink, FormsModule],
  template: `
    <main class="landing">
      <h1 class="logo">Skim</h1>

      <form class="search-box" (submit)="submit($event)" role="search">
        <input
          #input
          type="text"
          name="q"
          placeholder="Search Skim"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          aria-label="Search Skim"
          [attr.aria-expanded]="showPanel()"
          aria-autocomplete="list"
          role="combobox"
          [ngModel]="query()"
          (ngModelChange)="onInput($event)"
          (keydown)="onKeydown($event)"
          (blur)="onBlur()"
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

      @if (showPanel()) {
        <ul class="suggestions" role="listbox">
          @for (item of suggestions(); track item; let i = $index) {
            <li
              role="option"
              [attr.aria-selected]="i === activeIndex()"
              [class.active]="i === activeIndex()"
              (mousedown)="pick(item, $event)"
              (mouseenter)="activeIndex.set(i)"
            >
              <svg class="sug-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"
                />
              </svg>
              <span class="sug-text">{{ item }}</span>
            </li>
          }
        </ul>
      }

      <nav class="landing-links">
        <a routerLink="/stats">Statistics</a>
      </nav>

      <footer class="landing-foot">
        @if (documentCount() > 0) {
          {{ documentCount() }} sites indexed
        }
      </footer>
    </main>
  `,
  styles: [
    `
      .landing {
        min-height: 70vh;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 26px;
        padding: 0 16px;
        position: relative;
      }

      .logo {
        font-size: 92px;
        font-weight: 500;
        letter-spacing: -4px;
        margin: 0;
        color: #1a73e8;
        line-height: 1;
      }

      .search-box {
        display: flex;
        align-items: center;
        width: min(584px, 100%);
        height: 48px;
        padding: 0 6px 0 18px;
        border: 1px solid #dfe1e5;
        border-radius: 24px;
        background: #fff;
        transition: box-shadow 0.2s, border-color 0.2s;
        position: relative;
        z-index: 2;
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
        height: 100%;
      }

      .search-box button {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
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

      .suggestions {
        position: absolute;
        top: calc(50% + 4px);
        left: 50%;
        transform: translateX(-50%);
        width: min(584px, calc(100% - 32px));
        margin: 0;
        padding: 6px 0;
        list-style: none;
        background: #fff;
        border: 1px solid #dfe1e5;
        border-top: none;
        border-radius: 0 0 20px 20px;
        box-shadow: 0 4px 6px rgba(32, 33, 36, 0.14);
        z-index: 1;
        overflow: hidden;
      }

      .suggestions li {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px 18px;
        font-size: 16px;
        color: #202124;
        cursor: default;
      }

      .suggestions li.active {
        background: #f1f3f4;
      }

      .sug-icon {
        color: #9aa0a6;
        flex: none;
      }

      .sug-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .landing-links {
        display: flex;
        gap: 24px;
      }

      .landing-links a {
        font-size: 14px;
        color: #5f6368;
        text-decoration: none;
      }

      .landing-links a:hover {
        text-decoration: underline;
      }

      .landing-foot {
        position: absolute;
        bottom: 0;
        font-size: 12px;
        color: #9aa0a6;
      }

      @media (max-width: 480px) {
        .logo {
          font-size: 64px;
        }
      }
    `,
  ],
})
export class LandingPage {
  private readonly api = inject(SearchApi);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly input = viewChild<ElementRef<HTMLInputElement>>('input');

  protected readonly query = signal('');
  protected readonly suggestions = signal<string[]>([]);
  protected readonly activeIndex = signal(-1);
  protected readonly documentCount = signal(0);

  private readonly typed = new Subject<string>();
  private suppressFetch = false;

  constructor() {
    // Debounced type-ahead. switchMap drops the previous request when a newer
    // keystroke arrives, so out-of-order responses cannot overwrite the list.
    this.typed
      .pipe(
        debounceTime(120),
        distinctUntilChanged(),
        switchMap((text) =>
          this.api.suggest(text.trim().toLowerCase()),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.suggestions.set(response.suggestions ?? []);
          this.activeIndex.set(-1);
        },
        error: () => this.suggestions.set([]),
      });

    this.api.health().subscribe({
      next: (health) => this.documentCount.set(health.documents),
      error: () => {},
    });
  }

  protected onInput(value: string): void {
    this.query.set(value);
    if (this.suppressFetch) {
      this.suppressFetch = false;
      return;
    }
    if (value.trim().length < 2) {
      this.suggestions.set([]);
      this.activeIndex.set(-1);
      return;
    }
    this.typed.next(value);
  }

  protected showPanel(): boolean {
    return this.suggestions().length > 0;
  }

  protected onKeydown(event: KeyboardEvent): void {
    const items = this.suggestions();

    if (event.key === 'ArrowDown' && items.length) {
      event.preventDefault();
      this.activeIndex.update((i) => (i + 1) % items.length);
      return;
    }

    if (event.key === 'ArrowUp' && items.length) {
      event.preventDefault();
      this.activeIndex.update((i) =>
        i <= 0 ? items.length - 1 : i - 1,
      );
      return;
    }

    if (event.key === 'Escape') {
      this.suggestions.set([]);
      this.activeIndex.set(-1);
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      const index = this.activeIndex();
      if (index >= 0 && items[index]) this.go(items[index]);
      else this.submit();
    }
  }

  /** mousedown, not click: the input's blur fires before a click would land. */
  protected pick(item: string, event: Event): void {
    event.preventDefault();
    this.go(item);
  }

  protected onBlur(): void {
    this.suggestions.set([]);
    this.activeIndex.set(-1);
  }

  protected submit(event?: Event): void {
    event?.preventDefault();
    const text = this.query().trim();
    if (text) this.go(text);
  }

  private go(text: string): void {
    this.suppressFetch = true;
    this.query.set(text);
    this.suggestions.set([]);
    this.activeIndex.set(-1);
    this.input()?.nativeElement.blur();
    this.router.navigate(['/search'], { queryParams: { q: text } });
  }
}
