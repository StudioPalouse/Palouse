import type { AiRequestEmail, SubmissionEmail } from "@palouse/core";
import tokens from "../../../design/tokens.json" with { type: "json" };

export type Mail = { to: string; subject: string; text: string; html: string };
export type MailConfig = {
  resendApiKey?: string | undefined;
  mailFrom: string;
  /** Writes emails to the log when there's no key. Anyone who reads the log can use their links. */
  printEmails: boolean;
};

/** Mail settings from the environment. In production, printing has to be asked for. */
export function mailConfig(env: NodeJS.ProcessEnv): MailConfig {
  const printEmails = env.PALOUSE_PRINT_EMAILS ? env.PALOUSE_PRINT_EMAILS === "true" : env.NODE_ENV !== "production";
  if (!env.RESEND_API_KEY && !printEmails) {
    throw new Error(
      "Set RESEND_API_KEY so Palouse can send email. To write emails and their links to the log instead, set PALOUSE_PRINT_EMAILS=true.",
    );
  }
  return {
    resendApiKey: env.RESEND_API_KEY || undefined,
    mailFrom: env.MAIL_FROM || "Palouse <palouse@example.com>",
    printEmails,
  };
}

const color = tokens.color.light;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A short message with one button. */
export function actionEmail(opts: {
  to: string;
  subject: string;
  intro: string;
  action: string;
  url: string;
  outro?: string;
}): Mail {
  const outro = opts.outro ?? "If you weren't expecting this, you can ignore it.";
  const p = `font-size:15px;line-height:22px;color:${color.ink.$value.hex}`;
  return {
    to: opts.to,
    // Names come from people, so keep them from adding header lines.
    subject: opts.subject.replace(/[\r\n]+/g, " "),
    text: `${opts.intro}\n\n${opts.action}: ${opts.url}\n\n${outro}\n`,
    html: `<!doctype html><html lang="en"><body style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px">
<p style="${p}">${escapeHtml(opts.intro)}</p>
<p style="margin:24px 0"><a href="${escapeHtml(opts.url)}" style="display:inline-block;background:${color.primary.$value.hex};color:${color.onPrimary.$value.hex};padding:12px 18px;border-radius:9px;text-decoration:none;font-weight:600">${escapeHtml(opts.action)}</a></p>
<p style="${p};font-size:13px">Or paste this into your browser:<br>${escapeHtml(opts.url)}</p>
<p style="${p};font-size:13px">${outro}</p></body></html>`,
  };
}

export const invitationEmail = (opts: { to: string; organization: string; invitedBy?: string; url: string }) =>
  actionEmail({
    to: opts.to,
    subject: `Join ${opts.organization} on Palouse`,
    intro: `${opts.invitedBy ? `${opts.invitedBy} invited you` : "You're invited"} to join ${opts.organization} on Palouse. The link works for 7 days.`,
    action: "Accept invitation",
    url: opts.url,
  });

export const signUpEmail = (opts: { to: string; url: string; hours: number }) =>
  actionEmail({
    to: opts.to,
    subject: "Finish signing up for Palouse",
    intro: `Open this to confirm your email address and go on. The link works for ${opts.hours} hours.`,
    action: "Confirm my email",
    url: opts.url,
  });

export const joinRequestEmail = (opts: {
  to: string;
  email: string;
  organization: string;
  slug: string;
  baseUrl: string;
}) =>
  actionEmail({
    to: opts.to,
    subject: `${opts.email} wants to join ${opts.organization} on Palouse`,
    intro: `${opts.email} asked to join ${opts.organization}. They can't see anything until an admin lets them in.`,
    action: "Review the request",
    url: `${opts.baseUrl}/${opts.slug}/members`,
    outro: "If you don't know this person, open the members page and turn them down.",
  });

/** Says what to open and nothing about it. What people wrote stays in Palouse. */
export function submissionMail({ to, type, what, organization, url }: Omit<SubmissionEmail, "path"> & { url: string }) {
  const a = what === "artifact" ? "An artifact" : "A use case";
  const { subject, intro, action } = {
    submission_received: {
      subject: `${a} is waiting for your review`,
      intro: `${a} was sent in for review at ${organization}. You can approve it or decline it.`,
      action: `Review the ${what}`,
    },
    submission_approved: {
      subject: `Your ${what} was approved`,
      intro: `The ${what} you sent in at ${organization} was approved, so it's on the list now.`,
      action: `Open the ${what}`,
    },
    submission_declined: {
      subject: `Your ${what} was declined`,
      intro: `The ${what} you sent in at ${organization} was declined. Open it to see why. You can change it and send it again.`,
      action: `Open the ${what}`,
    },
  }[type];
  return actionEmail({ to, subject, intro, action, url });
}

/** The same for AI tool requests. */
export function aiRequestMail({ to, type, organization, url }: Omit<AiRequestEmail, "path"> & { url: string }) {
  const { subject, intro, action } = {
    ai_request_received: {
      subject: "An AI tool request is waiting for your decision",
      intro: `Someone at ${organization} asked to use an AI tool, and it's your turn to decide.`,
      action: "Open the request",
    },
    ai_request_comment: {
      subject: "Someone commented on your AI tool request",
      intro: `There's a new comment on a request you sent in at ${organization}.`,
      action: "Read the comment",
    },
    ai_request_changes: {
      subject: "Your AI tool request needs changes",
      intro: `Someone deciding on your request at ${organization} asked for changes. Open it to see what they need, then send it again.`,
      action: "Open your request",
    },
    ai_request_approved: {
      subject: "Your AI tool request was approved",
      intro: `Your request at ${organization} was approved. Open it to see if there are conditions.`,
      action: "Open your request",
    },
    ai_request_rejected: {
      subject: "Your AI tool request was rejected",
      intro: `Your request at ${organization} was rejected. Open it to see why.`,
      action: "Open your request",
    },
  }[type];
  return actionEmail({ to, subject, intro, action, url });
}

export const twoStepOffEmail = (opts: { to: string; by?: string; baseUrl: string }) =>
  actionEmail({
    to: opts.to,
    subject: "Two-step sign-in was turned off for your Palouse account",
    intro: `${opts.by ? `${opts.by} turned` : "You turned"} off two-step sign-in for your account. You can set it up again with a new phone when you next sign in.`,
    action: "Open Palouse",
    url: opts.baseUrl,
    outro: "If you didn't expect this, reset your password now and tell your admin.",
  });

/** Turning it on doesn't ask for the password, so the owner of the account should hear about it. */
export const twoStepOnEmail = (opts: { to: string; baseUrl: string }) =>
  actionEmail({
    to: opts.to,
    subject: "Two-step sign-in is on for your Palouse account",
    intro: "You'll need a code from your authenticator app to sign in from now on.",
    action: "Open Palouse",
    url: opts.baseUrl,
    outro: "If this wasn't you, tell your admin now. They can remove the other phone.",
  });

/** No password link here: asking for one shows that they can read this mailbox when they use it. */
export const staffAddedEmail = (opts: { to: string; by: string; baseUrl: string }) =>
  actionEmail({
    to: opts.to,
    subject: "You have access to Palouse Admin",
    intro: `${opts.by} gave you access to Palouse Admin, where Studio Palouse looks after customers. Ask for a password link with this address, then set up two-step sign-in.`,
    action: "Get a password link",
    url: `${opts.baseUrl}/forgot-password`,
  });

/** To every admin, with no button: there's nothing left to open. */
export function organizationDeletedEmail(opts: { to: string; by: string; name: string; erasedOn: Date }): Mail {
  const day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(opts.erasedOn);
  const lines = [
    `${opts.by} deleted ${opts.name} on Palouse. Nobody can open it anymore.`,
    `We'll erase its data after ${day}. If this was a mistake, tell Palouse support before then and we can bring it back.`,
  ];
  return {
    to: opts.to,
    subject: `${opts.name} was deleted from Palouse`.replace(/[\r\n]+/g, " "),
    text: `${lines.join("\n\n")}\n`,
    html: `<!doctype html><html lang="en"><body style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px">
${lines.map((l) => `<p style="font-size:15px;line-height:22px;color:${color.ink.$value.hex}">${escapeHtml(l)}</p>`).join("\n")}</body></html>`,
  };
}

/** The token goes after #, so browsers never send it to a server or put it in a log. */
export const invitationUrl = (baseUrl: string, token: string) => `${baseUrl}/invite#${token}`;

export const signUpUrl = (baseUrl: string, token: string) => `${baseUrl}/sign-up#${token}`;

/**
 * Sends through Resend. Errors never include the message, its links or what Resend answered. With a key, sending the
 * same message again within a day does nothing.
 */
export async function sendMail(mail: Mail, config: MailConfig, key?: string): Promise<{ sent: boolean }> {
  if (!config.resendApiKey) {
    const reason = "[mail] Not sent, because RESEND_API_KEY isn't set.";
    console.log(config.printEmails ? `${reason} To: ${mail.to}\n${mail.subject}\n${mail.text}` : reason);
    return { sent: false };
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.resendApiKey}`,
      "content-type": "application/json",
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: JSON.stringify({
      from: config.mailFrom,
      to: [mail.to],
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend refused an email with status ${res.status}`);
  return { sent: true };
}
