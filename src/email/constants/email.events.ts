export const EmailEvents = {
  USER_REGISTERED: 'user.registered',
  FORGOT_PASSWORD: 'auth.forgot-password',
  PASSWORD_CHANGED: 'auth.password-changed',
  EMAIL_CHANGE_REQUESTED: 'user.email-change-requested',
  EMAIL_CHANGE_CONFIRMED: 'user.email-change-confirmed',
  /** Identity-proof code delivered to the address the account currently has (S10). */
  EMAIL_CHANGE_CODE_REQUESTED: 'user.email-change-code-requested',
  /** Notice sent to the *previous* address once the change is applied (S12, S13). */
  EMAIL_CHANGE_REQUESTED_OLD: 'user.email-change-requested-old',
  /** The change was undone from the revert link; both addresses are told (S5). */
  EMAIL_CHANGE_REVERTED: 'user.email-change-reverted',
  /** Informational notice to the current address when an admin starts the change (issue #556 S8). */
  EMAIL_CHANGE_ADMIN_REQUESTED: 'user.email-change-admin-requested',
  /** The pending change was canceled by an admin before confirmation (issue #556 S9). */
  EMAIL_CHANGE_CANCELED: 'user.email-change-canceled',
  /** Emailed fallback code for a pending second-factor challenge (issue #569 S1). */
  TWO_FACTOR_EMAIL_CODE_REQUESTED: 'auth.two-factor-email-code-requested',
  /** A second factor was removed from the account (issue #570 S3). */
  TWO_FACTOR_DISABLED: 'auth.two-factor-disabled',
  RESEND_VERIFICATION: 'auth.resend-verification',
} as const;

export type EmailEventType = (typeof EmailEvents)[keyof typeof EmailEvents];
