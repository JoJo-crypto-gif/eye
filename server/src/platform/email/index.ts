import type { AppConfig } from '../config/index.js';

export type EmailCategory =
  | 'set_password'
  | 'password_reset'
  | 'email_change_verify'
  | 'email_change_requested_notice'
  | 'email_change_notice';

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  category: EmailCategory;
};

export interface EmailService {
  send(message: EmailMessage): Promise<void>;
}

export type CapturedEmail = EmailMessage & {
  from: string;
  sentAt: Date;
};

export interface DevCaptureEmailService extends EmailService {
  getCaptured(): readonly CapturedEmail[];
  clear(): void;
}

/**
 * Local development & test email capture transport.
 * Strictly prohibited when `NODE_ENV === 'production'`.
 * Prints captured emails to the console ONLY in `development` so developers can open
 * set-password, password-reset, and email-change verification links locally.
 */
export function createDevCaptureEmailService(options: {
  nodeEnv: AppConfig['NODE_ENV'];
  from: string;
  logToConsole?: (output: string) => void;
}): DevCaptureEmailService {
  if (options.nodeEnv === 'production') {
    throw new Error('DevCaptureEmailService cannot be used in production');
  }

  const inbox: CapturedEmail[] = [];

  return {
    async send(message: EmailMessage): Promise<void> {
      const captured: CapturedEmail = {
        ...message,
        from: options.from,
        sentAt: new Date(),
      };
      inbox.push(captured);

      if (options.nodeEnv === 'development') {
        const writeLog = options.logToConsole ?? ((line: string) => console.info(line));
        writeLog(
          [
            '',
            '── [DEV EMAIL CAPTURED] ────────────────────────────────────',
            `From:     ${captured.from}`,
            `To:       ${captured.to}`,
            `Category: ${captured.category}`,
            `Subject:  ${captured.subject}`,
            '',
            captured.text,
            '────────────────────────────────────────────────────────────',
            '',
          ].join('\n'),
        );
      }
    },
    getCaptured(): readonly CapturedEmail[] {
      return [...inbox];
    },
    clear(): void {
      inbox.length = 0;
    },
  };
}

export function createEmailService(
  config: Pick<AppConfig, 'NODE_ENV' | 'EMAIL_TRANSPORT' | 'EMAIL_FROM'>,
): EmailService {
  if (config.EMAIL_TRANSPORT === 'dev_capture') {
    if (config.NODE_ENV === 'production') {
      throw new Error('EMAIL_TRANSPORT=dev_capture is prohibited in production');
    }
    return createDevCaptureEmailService({
      nodeEnv: config.NODE_ENV,
      from: config.EMAIL_FROM,
    });
  }

  throw new Error(
    'SMTP email transport is not yet configured. Wire SMTP credentials before serving real users.',
  );
}
