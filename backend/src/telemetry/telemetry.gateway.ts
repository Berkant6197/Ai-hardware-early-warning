import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
export class TelemetryGateway {
  @WebSocketServer()
  server: Server;

  emitTelemetryUpdate(payload: Record<string, unknown>): void {
    if (this.server) {
      this.server.emit('telemetry:update', payload);
    }
  }

  emitAlert(alert: Record<string, unknown>): void {
    if (this.server) {
      this.server.emit('telemetry:alert', alert);
    }
  }
}
