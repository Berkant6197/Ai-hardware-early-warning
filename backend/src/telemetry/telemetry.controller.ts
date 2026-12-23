import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CreateTelemetryDto } from './dto/create-telemetry.dto';
import { SUMMARY_WINDOWS, TelemetryService, WindowType } from './telemetry.service';

@ApiTags('Telemetry & Time-Series Summarization')
@Controller('api/telemetry')
export class TelemetryController {
  constructor(private readonly telemetryService: TelemetryService) {}

  @Get('personal-profile')
  profile(@Query('host') host?: string) {
    return this.telemetryService.getPersonalProfile(host);
  }

  @Get('diagnostics')
  async diagnostics(@Query('host') host?: string) {
    const device = host || (await this.telemetryService.getLatest())?.host;
    return device ? this.telemetryService.reliability.get(device) : null;
  }

  @Get('outcomes')
  async outcomes(@Query('host') host?: string) {
    const device = host || (await this.telemetryService.getLatest())?.host;
    return this.telemetryService.reliability.results(device || 'localhost');
  }

  @Post()
  @ApiOperation({ summary: 'Ingest a hardware telemetry snapshot from the Edge Collector' })
  ingest(@Body() dto: CreateTelemetryDto) {
    return this.telemetryService.ingest(dto);
  }

  @Get('latest')
  @ApiOperation({ summary: 'Get the latest telemetry snapshot' })
  @ApiQuery({ name: 'host', required: false })
  getLatest(@Query('host') host?: string) {
    return this.telemetryService.getLatest(host);
  }

  @Get('cooling-profile')
  @ApiOperation({ summary: 'Compare cooling at similar power and load for this device' })
  @ApiQuery({ name: 'host', required: false })
  getCoolingProfile(@Query('host') host?: string) {
    return this.telemetryService.getCoolingProfile(host);
  }

  @Get('history')
  @ApiOperation({ summary: 'Get historical telemetry snapshots within a minute window' })
  @ApiQuery({ name: 'minutes', required: false, example: 60 })
  @ApiQuery({ name: 'limit', required: false, example: 300 })
  @ApiQuery({ name: 'host', required: false })
  getHistory(
    @Query('minutes') minutes?: string,
    @Query('limit') limit?: string,
    @Query('host') host?: string,
  ) {
    const mins = Math.max(1, Number(minutes) || 60);
    const maxRows = Math.min(2000, Math.max(1, Number(limit) || 300));
    return this.telemetryService.getHistory(mins, maxRows, host);
  }

  @Get('errors')
  @ApiOperation({ summary: 'List deduplicated Windows WHEA / hardware error events' })
  @ApiQuery({ name: 'limit', required: false, example: 50 })
  @ApiQuery({ name: 'host', required: false })
  getErrors(@Query('limit') limit?: string, @Query('host') host?: string) {
    const maxRows = Math.min(500, Math.max(1, Number(limit) || 50));
    return this.telemetryService.getErrors(maxRows, host);
  }

  @Get('alert-context/:id')
  getAlertContext(@Param('id', ParseIntPipe) id: number) {
    return this.telemetryService.getAlertContext(id);
  }

  @Post('summarize')
  @ApiOperation({ summary: 'Compute and persist a device-specific time-series summary' })
  @ApiQuery({ name: 'window', required: false, enum: [...SUMMARY_WINDOWS] })
  @ApiQuery({ name: 'host', required: false })
  summarize(@Query('window') window?: WindowType, @Query('host') host?: string) {
    const validWindow: WindowType =
      SUMMARY_WINDOWS.includes(window as WindowType) ? window as WindowType : '1m';
    return this.telemetryService.computeSummary(validWindow, host);
  }

  @Get('summaries')
  @ApiOperation({ summary: 'Fetch persisted SQL time-series summaries for LLM & dashboard' })
  @ApiQuery({ name: 'window', required: false, enum: [...SUMMARY_WINDOWS] })
  @ApiQuery({ name: 'limit', required: false, example: 60 })
  @ApiQuery({ name: 'host', required: false })
  getSummaries(
    @Query('window') window?: WindowType,
    @Query('limit') limit?: string,
    @Query('host') host?: string,
  ) {
    const validWindow: WindowType =
      SUMMARY_WINDOWS.includes(window as WindowType) ? window as WindowType : '1m';
    const maxRows = Math.min(500, Math.max(1, Number(limit) || 60));
    return this.telemetryService.getSummaries(validWindow, maxRows, host);
  }
}
