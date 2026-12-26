import { Component, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import type { HealthStatus } from '@schoolflow/contracts';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly title = signal('web');
  protected readonly apiHealth = signal<HealthStatus | null>(null);
}
