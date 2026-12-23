import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsObject, IsOptional, IsString } from 'class-validator';
import type { Diagnostics } from '../entities/diagnostic.entity';

export interface HardwareErrorPayload {
  record_number: number;
  event_id: number;
  source: string;
  event_type: string;
  time: string;
  message: string;
}

export class CreateTelemetryDto {
  @IsOptional()
  @IsObject()
  diagnostics?: Diagnostics;

  @ApiProperty({ example: '2026-11-23T20:00:00+03:00' })
  @IsString()
  timestamp: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  host_profile?: {
    hostname?: string;
    os?: string;
    cpu_model?: string;
    logical_cores?: number;
    physical_cores?: number;
    ram_total_gb?: number;
  };

  @ApiProperty()
  @IsObject()
  cpu: {
    usage_percent: number;
    core_usage?: number[];
    frequency_mhz?: number | null;
  };

  @ApiProperty()
  @IsObject()
  ram: {
    total_gb: number;
    used_gb: number;
    free_gb: number;
    usage_percent: number;
    swap_percent?: number;
  };

  @ApiProperty()
  @IsObject()
  disk: {
    partitions?: Array<{ usage_percent?: number }>;
    io_stats?: {
      read_mb_s?: number;
      write_mb_s?: number;
      read_iops?: number;
      write_iops?: number;
    };
  };

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @IsArray()
  gpu?: Array<{
    id?: number;
    name?: string;
    load_percent?: number | null;
    memory_total_mb?: number | null;
    memory_used_mb?: number | null;
    vram_usage_percent?: number | null;
    temperature_c?: number | null;
    fan_speed_percent?: number | null;
    fan_speed_rpm?: number | null;
    power_draw_w?: number | null;
    clock_graphics_mhz?: number | null;
  }>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  sensors?: {
    source?: string;
    cpu_temp_c?: number | null;
    ram_temp_c?: number | null;
      cpu_package_power_w?: number | null;
      cpu_power_sensor_id?: string;
      cpu_temp_sensor_id?: string;
    cpu_voltage_v?: number | null;
    fan_rpms?: Array<{ name?: string; rpm?: number; sensor_id?: string }>;
    fan_controls?: Array<{ name?: string; percent?: number; sensor_id?: string }>;
  };

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @IsArray()
  top_processes?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @IsArray()
  hardware_errors?: HardwareErrorPayload[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  edge_analysis?: {
    severity?: string;
    flags?: string[];
    z_scores?: Record<string, number | null>;
    trends?: Record<string, number | null>;
  };

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  simulated_scenario?: string;
}
