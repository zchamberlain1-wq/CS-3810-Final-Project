import { Component, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { SearchApi, Health } from './search-api';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  template: `
    <div class="connection" [class.ok]="state() === 'ok'" [class.bad]="state() === 'bad'">
      <span class="dot"></span>
      <span class="label">{{ label() }}</span>
    </div>

    <router-outlet />
  `,
  styles: [
    `
      :host {
        display: block;
      }

      .connection {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 100;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        border-radius: 999px;
        border: 1px solid #dfe1e5;
        background: #fff;
        font-size: 12px;
        color: #5f6368;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      }

      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #bdc1c6;
      }

      .ok .dot {
        background: #34a853;
      }

      .bad .dot {
        background: #d93025;
      }

      .ok .label {
        color: #188038;
      }

      .bad .label {
        color: #d93025;
      }
    `,
  ],
})
export class App {
  private readonly api = inject(SearchApi);

  protected readonly state = signal<'checking' | 'ok' | 'bad'>('checking');
  protected readonly label = signal('Checking backend…');

  constructor() {
    this.api.health().subscribe({
      next: (health: Health) => {
        this.state.set('ok');
        const docs = health.documents === 1 ? '1 page' : `${health.documents} pages`;
        this.label.set(
          health.indexing
            ? `Indexing… ${docs} so far`
            : `Indexed ${docs} · v${health.version}`,
        );
      },
      error: () => {
        this.state.set('bad');
        this.label.set('Backend unreachable');
      },
    });
  }
}
