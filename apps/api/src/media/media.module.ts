import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { DevStorageController, MediaController } from './media.controller';
import { MediaService } from './media.service';
import { createStorage, STORAGE } from './storage';

@Global()
@Module({
  controllers: [MediaController, DevStorageController],
  providers: [{ provide: STORAGE, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createStorage(cfg) }, MediaService],
  exports: [MediaService, STORAGE],
})
export class MediaModule {}
