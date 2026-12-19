import { Injectable } from '@nestjs/common';
import type { HealthStatus } from '@schoolflow/contracts';

@Injectable()
export class AppService {
  getHello(): string {
    return 'Hello World!';
  }

  getHealth(): HealthStatus {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }
}
