import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthzService } from './authz.service';
import { MfaService } from './mfa.service';
import { OtpService } from './otp.service';
import { SessionService } from './session.service';
import { createSmsSender, SMS_SENDER } from './sms';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

@Global()
@Module({
  controllers: [AuthController, StaffController],
  providers: [
    { provide: SMS_SENDER, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createSmsSender(cfg) },
    SessionService,
    OtpService,
    MfaService,
    AuthzService,
    AuthGuard,
    StaffService,
  ],
  exports: [AuthzService, SessionService, AuthGuard, SMS_SENDER, OtpService],
})
export class IdentityModule {}
