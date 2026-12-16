/**
 * @fileoverview What the OTP service answers to a generate, a resend and a status read.
 * @layer application
 */

/** Result of a successful {@link OtpService.generate}. */
export interface OtpGenerateResult {
  /** When the code stops being valid, in epoch milliseconds. */
  expiresAt: number
  cooldownSeconds: number
  /**
   * When the next code may be requested for this recipient and purpose, in epoch milliseconds: the
   * moment the cooldown was taken plus `cooldownSeconds`. A client can show a countdown from it
   * without keeping its own clock of the request.
   */
  resendAvailableAt: number
}

/** Result of {@link OtpService.getStatus} — never carries the plaintext code. */
export interface OtpStatusResult {
  exists: boolean
  expiresAt?: number
  attempts?: number
  maxAttempts?: number
  cooldownSeconds: number
  validated?: boolean
}
