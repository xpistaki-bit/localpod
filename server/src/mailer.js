import nodemailer from 'nodemailer';
import { config } from './config.js';

let transport;

export const mailEnabled = () => !!config.smtp.host;

/** Forget the cached SMTP connection (after the settings changed). */
export function resetMailer() {
  transport?.close?.();
  transport = undefined;
}

export async function sendMail({ to, subject, text, html }) {
  if (!mailEnabled()) throw new Error('SMTP is not configured');
  transport ??= nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
  await transport.sendMail({ from: config.smtp.from, to, subject, text, html });
}

export async function sendResetMail(to, link) {
  const name = config.skillName;
  await sendMail({
    to,
    subject: `${name}: reset your password`,
    text: `Someone (hopefully you) asked to reset the password for your ${name} account.\n\n`
      + `Open this link within one hour to choose a new password:\n${link}\n\n`
      + 'If you did not request this, you can ignore this e-mail.',
    html: `<p>Someone (hopefully you) asked to reset the password for your <b>${name}</b> account.</p>`
      + `<p><a href="${link}">Choose a new password</a> (valid for one hour)</p>`
      + '<p>If you did not request this, you can ignore this e-mail.</p>',
  });
}
