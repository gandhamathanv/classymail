import { env } from "../env";
import { randomToken } from "../crypto";
import { getGmail } from "./client";
import { GMAIL_COST, gmailCall } from "./quota";

function assertNoCrlf(label: string, v: string): void {
  if (/[\r\n]/.test(v)) throw new Error(`Invalid ${label}: line breaks are not allowed`);
}

/** RFC 2047 encoded-word (base64, UTF-8); plain ASCII passes through. */
function encodeHeader(v: string): string {
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
}

function b64Lines(s: string): string {
  return (Buffer.from(s, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
}

export function buildMimeMessage(m: { from: string; to: string; subject: string; html: string; text: string }): string {
  const boundary = `cm_${randomToken(12)}`;
  const part = (type: string, body: string) =>
    [`--${boundary}`, `Content-Type: ${type}; charset="UTF-8"`, "Content-Transfer-Encoding: base64", "", b64Lines(body)].join("\r\n");
  return [
    `From: ${m.from}`,
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    part("text/plain", m.text),
    part("text/html", m.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export async function sendEmailToSelf(msg: { subject: string; html: string; text: string; to?: string }): Promise<void> {
  const { gmail, email } = await getGmail();
  const to = msg.to ?? env.DIGEST_EMAIL_TO ?? email;
  assertNoCrlf("subject", msg.subject);
  assertNoCrlf("recipient", to);
  const raw = Buffer.from(buildMimeMessage({ from: email, to, subject: msg.subject, html: msg.html, text: msg.text }), "utf8").toString("base64url");
  await gmailCall(GMAIL_COST.send, () => gmail.users.messages.send({ userId: "me", requestBody: { raw } }), "messages.send");
}
