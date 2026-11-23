import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { TelemetryService } from './telemetry/telemetry.service';

@ApiTags('Health')
@Controller('api')
export class AppController {
  constructor(
    private readonly configService: ConfigService,
    private readonly telemetryService: TelemetryService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Backend service health and telemetry storage status' })
  async getHealth() {
    const snapshotCount = await this.telemetryService.getTotalCount();
    return {
      status: 'ok',
      dbType: this.configService.get<string>('DB_TYPE', 'sqlite'),
      uptimeSec: Math.round(process.uptime()),
      snapshotCount,
      timestamp: new Date().toISOString(),
    };
  }
}
