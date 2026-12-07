import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { EmailEvents } from '../constants/email.events';
import {
  EmailChangeAdminRequestedEvent,
  EmailChangeCanceledEvent,
  EmailChangeCodeRequestedEvent,
  EmailChangeConfirmedEvent,
  EmailChangeRequestedEvent,
  EmailChangeRequestedOldEvent,
  EmailChangeRevertedEvent,
  ForgotPasswordEvent,
  PasswordChangedEvent,
  ResendVerificationEvent,
  TwoFactorDisabledEvent,
  TwoFactorEmailCodeRequestedEvent,
  UserRegisteredEvent,
} from '../interfaces/email-events.interface';
import { EmailService } from '../service/email.service';
import { AppConfigService } from '../../config/app-config.service';

@Injectable()
export class EmailListener {
  private readonly logger = new Logger(EmailListener.name);

  constructor(
    private readonly emailService: EmailService,
    private readonly config: AppConfigService,
  ) {}

  @OnEvent(EmailEvents.USER_REGISTERED)
  async handleUserRegistered(payload: UserRegisteredEvent): Promise<void> {
    try {
      const verificationLink = `${this.config.frontendUrl}/verify?token=${payload.verificationToken}`;
      await this.emailService.sendBySlug(
        'welcome',
        payload.email,
        {
          userName: payload.name,
          verificationLink,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send welcome email to ${payload.email}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.FORGOT_PASSWORD)
  async handleForgotPassword(payload: ForgotPasswordEvent): Promise<void> {
    try {
      const resetLink = `${this.config.frontendUrl}/reset-password?token=${payload.resetToken}`;
      await this.emailService.sendBySlug(
        'password-reset',
        payload.email,
        {
          userName: payload.name,
          resetLink,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send password reset email to ${payload.email}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.PASSWORD_CHANGED)
  async handlePasswordChanged(payload: PasswordChangedEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'password-changed',
        payload.email,
        {
          userName: payload.name,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send password changed email to ${payload.email}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.EMAIL_CHANGE_REQUESTED)
  async handleEmailChangeRequested(payload: EmailChangeRequestedEvent): Promise<void> {
    try {
      const confirmationLink = `${this.config.frontendUrl}/confirm-email?token=${payload.pendingEmailToken}`;
      await this.emailService.sendBySlug(
        'email-change',
        payload.newEmail,
        {
          userName: payload.name,
          confirmationLink,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send email change confirmation to ${payload.newEmail}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.EMAIL_CHANGE_ADMIN_REQUESTED)
  async handleEmailChangeAdminRequested(payload: EmailChangeAdminRequestedEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'email-change-admin-notice',
        payload.email,
        {
          userName: payload.name,
          newEmail: payload.newEmail,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send admin email change notice to ${payload.email}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.EMAIL_CHANGE_CANCELED)
  async handleEmailChangeCanceled(payload: EmailChangeCanceledEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'email-change-canceled',
        payload.email,
        {
          userName: payload.name,
          canceledEmail: payload.canceledEmail,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send email change canceled notice to ${payload.email}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.EMAIL_CHANGE_CONFIRMED)
  async handleEmailChangeConfirmed(payload: EmailChangeConfirmedEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'email-change-confirmed',
        payload.email,
        {
          userName: payload.name,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send email change notification to ${payload.email}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.EMAIL_CHANGE_CODE_REQUESTED)
  async handleEmailChangeCodeRequested(payload: EmailChangeCodeRequestedEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'email-change-code',
        payload.email,
        {
          userName: payload.name,
          code: payload.code,
        },
        payload.lang,
      );
    } catch (error) {
      // S8: the code never reaches the logs — only the recipient is named.
      this.logger.error(`Failed to send email change code to ${payload.email}: ${(error as Error).message}`);
    }
  }

  @OnEvent(EmailEvents.EMAIL_CHANGE_REQUESTED_OLD)
  async handleEmailChangeRequestedOld(payload: EmailChangeRequestedOldEvent): Promise<void> {
    try {
      const revertLink = `${this.config.frontendUrl}/revert-email-change?token=${payload.revertToken}`;
      await this.emailService.sendBySlug(
        'email-change-old-notice',
        payload.previousEmail,
        {
          userName: payload.name,
          newEmail: payload.newEmail,
          revertLink,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send email change notice to ${payload.previousEmail}: ${(error as Error).message}`,
      );
    }
  }

  @OnEvent(EmailEvents.EMAIL_CHANGE_REVERTED)
  async handleEmailChangeReverted(payload: EmailChangeRevertedEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'email-change-reverted',
        payload.email,
        {
          userName: payload.name,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to send email revert notification to ${payload.email}: ${(error as Error).message}`);
    }
  }


  @OnEvent(EmailEvents.TWO_FACTOR_EMAIL_CODE_REQUESTED)
  async handleTwoFactorEmailCodeRequested(payload: TwoFactorEmailCodeRequestedEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'two-factor-email-code',
        payload.email,
        {
          userName: payload.name,
          code: payload.code,
        },
        payload.lang,
      );
    } catch (error) {
      // S1 of #569: the code never reaches the logs — only the recipient is named.
      this.logger.error(
        `Failed to send two-factor email code to ${payload.email} for user ${payload.userId}: ${(error as Error).message}`,
      );
    }
  }
  @OnEvent(EmailEvents.TWO_FACTOR_DISABLED)
  async handleTwoFactorDisabled(payload: TwoFactorDisabledEvent): Promise<void> {
    try {
      await this.emailService.sendBySlug(
        'two-factor-disabled',
        payload.email,
        {
          userName: payload.name,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send two-factor disabled email to ${payload.email} for user ${payload.userId}: ${(error as Error).message}`,
      );
    }
  }

  @OnEvent(EmailEvents.RESEND_VERIFICATION)
  async handleResendVerification(payload: ResendVerificationEvent): Promise<void> {
    try {
      const verificationLink = `${this.config.frontendUrl}/verify?token=${payload.verificationToken}`;
      await this.emailService.sendBySlug(
        'welcome',
        payload.email,
        {
          userName: payload.name,
          verificationLink,
        },
        payload.lang,
      );
    } catch (error) {
      this.logger.error(`Failed to resend verification email to ${payload.email}: ${(error as Error).message}`);
    }
  }
}
