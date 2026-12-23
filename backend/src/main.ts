import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useStaticAssets(join(__dirname, '..', 'public'));

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: false,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('AI Hardware Predictive Maintenance API')
    .setDescription(
      'Layer 2 & 3 NestJS API for multivariate hardware telemetry ingestion, SQL time-series summarization, and AI diagnostics.',
    )
    .setVersion('1.0.0')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  const configService = app.get(ConfigService);
  const port = Number(configService.get<string>('PORT', '3000'));
  await app.listen(port, configService.get<string>('BIND_HOST', '127.0.0.1'));
  const address = app.getHttpServer().address();
  const listeningPort = address && typeof address === 'object' ? address.port : port;
  const readyFile = configService.get<string>('DONANIM_READY_FILE');
  if (readyFile) {
    // The Windows launcher owns this stdin pipe. EOF also handles launcher exit.
    process.stdin.once('end', () => {
      void app.close().then(
        () => process.exit(0),
        (error: unknown) => {
          console.error(error);
          process.exit(1);
        },
      );
    });
    process.stdin.resume();
    writeFileSync(readyFile, String(listeningPort), 'utf8');
  }
  console.log(`NestJS Telemetry Backend listening on http://localhost:${listeningPort}`);
}

bootstrap();
