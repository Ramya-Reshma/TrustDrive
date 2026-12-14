import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { dealerSignupBody, esignStartBody, esignVerifyBody, onboardingBusinessBody, onboardingDocumentsBody, onboardingKycBody, onboardingPhotosBody } from '@trust-drive/contracts';
import type { z } from 'zod';
import { CurrentActor, Meta, Public, type RequestMeta } from '../../common/request-context';
import { zp } from '../../common/zod.pipe';
import type { Actor } from '../../identity/actor';
import { DealerOnboardingService } from './onboarding.service';

/**
 * Dealer onboarding. POST dealers/signup is the web form (after phone OTP); everything under
 * dealer/onboarding is what the Trust Drive Partners app calls.
 */
@Controller()
export class DealerOnboardingController {
  constructor(private readonly onboarding: DealerOnboardingService) {}

  @Public()
  @Get('public/dealer-app')
  app() {
    return { data: { url: this.onboarding.appUrl() } };
  }

  @Post('dealers/signup')
  async signup(@CurrentActor() a: Actor, @Body(zp(dealerSignupBody)) b: z.infer<typeof dealerSignupBody>, @Meta() m: RequestMeta) {
    return { data: { onboarding: await this.onboarding.signup(a, b, m), app_url: this.onboarding.appUrl() } };
  }

  @Get('dealer/onboarding')
  async view(@CurrentActor() a: Actor) {
    return { data: await this.onboarding.view(a) };
  }

  @Post('dealer/onboarding/trial')
  @HttpCode(200)
  async trial(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.startTrial(a, m) };
  }

  @Post('dealer/onboarding/business')
  @HttpCode(200)
  async business(@CurrentActor() a: Actor, @Body(zp(onboardingBusinessBody)) b: z.infer<typeof onboardingBusinessBody>, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.business(a, b, m) };
  }

  @Post('dealer/onboarding/photos')
  @HttpCode(200)
  async photos(@CurrentActor() a: Actor, @Body(zp(onboardingPhotosBody)) b: z.infer<typeof onboardingPhotosBody>, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.photos(a, b, m) };
  }

  @Post('dealer/onboarding/kyc')
  @HttpCode(200)
  async kyc(@CurrentActor() a: Actor, @Body(zp(onboardingKycBody)) b: z.infer<typeof onboardingKycBody>, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.kyc(a, b, m) };
  }

  @Post('dealer/onboarding/deposit/later')
  @HttpCode(200)
  async depositLater(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.deferDeposit(a, m) };
  }

  @Post('dealer/onboarding/documents')
  @HttpCode(200)
  async documents(@CurrentActor() a: Actor, @Body(zp(onboardingDocumentsBody)) b: z.infer<typeof onboardingDocumentsBody>, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.documents(a, b, m) };
  }

  @Get('dealer/onboarding/agreement')
  async agreement(@CurrentActor() a: Actor) {
    return { data: await this.onboarding.agreement(a) };
  }

  @Post('dealer/onboarding/esign')
  @HttpCode(200)
  async esignStart(@CurrentActor() a: Actor, @Body(zp(esignStartBody)) b: z.infer<typeof esignStartBody>, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.esignStart(a, b, m) };
  }

  @Post('dealer/onboarding/esign/verify')
  @HttpCode(200)
  async esignVerify(@CurrentActor() a: Actor, @Body(zp(esignVerifyBody)) b: z.infer<typeof esignVerifyBody>, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.esignVerify(a, b, m) };
  }

  @Post('dealer/onboarding/submit')
  @HttpCode(200)
  async submit(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return { data: await this.onboarding.submit(a, m) };
  }
}
