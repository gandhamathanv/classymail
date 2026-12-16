import { google, type gmail_v1 } from "googleapis";
import { db } from "../db";
import { env } from "../env";
import { decrypt, encrypt } from "../crypto";

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "openid",
  "email",
];

function newOAuthClient() {
  return new google.auth.OAuth2(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    `${env.APP_URL}/api/auth/google/callback`,
  );
}

export function getAuthUrl(state: string): string {
  return newOAuthClient().generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: SCOPES,
    state,
  });
}

export async function handleOAuthCallback(code: string): Promise<{ email: string }> {
  const oauth = newOAuthClient();
  const { tokens } = await oauth.getToken(code);
  if (!tokens.access_token) throw new Error("Google did not return an access token");
  oauth.setCredentials(tokens);

  const { data } = await google.oauth2({ version: "v2", auth: oauth }).userinfo.get();
  const email = data.email?.toLowerCase();
  if (!email) throw new Error("Could not determine the Google account email");

  // Single-user app: keep exactly one Account row.
  const existing = await db.account.findFirst({ orderBy: { createdAt: "asc" } });
  const refreshTokenEnc = tokens.refresh_token ? encrypt(tokens.refresh_token) : existing?.email === email ? existing.refreshTokenEnc : null;
  if (!refreshTokenEnc) throw new Error("Google did not return a refresh token; revoke app access and reconnect");

  const fields = {
    email,
    accessTokenEnc: encrypt(tokens.access_token),
    refreshTokenEnc,
    tokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
    scope: tokens.scope ?? null,
  };
  if (existing && existing.email !== email) {
    // Different account connected: replace, resetting sync state.
    await db.account.deleteMany();
    await db.account.create({ data: fields });
  } else {
    await db.account.upsert({ where: { email }, create: fields, update: fields });
  }
  return { email };
}

export async function isConnected(): Promise<boolean> {
  return (await db.account.count()) > 0;
}

export async function getGmail(): Promise<{ gmail: gmail_v1.Gmail; email: string }> {
  const account = await db.account.findFirst({ orderBy: { createdAt: "asc" } });
  if (!account) throw new Error("Gmail account is not connected. Connect it from /settings.");

  const oauth = newOAuthClient();
  oauth.setCredentials({
    access_token: account.accessTokenEnc ? decrypt(account.accessTokenEnc) : undefined,
    refresh_token: decrypt(account.refreshTokenEnc),
    expiry_date: account.tokenExpiry?.getTime(),
  });
  oauth.on("tokens", (t) => {
    const data: { accessTokenEnc?: string; refreshTokenEnc?: string; tokenExpiry?: Date } = {};
    if (t.access_token) data.accessTokenEnc = encrypt(t.access_token);
    if (t.refresh_token) data.refreshTokenEnc = encrypt(t.refresh_token);
    if (t.expiry_date) data.tokenExpiry = new Date(t.expiry_date);
    if (Object.keys(data).length === 0) return;
    db.account.update({ where: { id: account.id }, data }).catch((err) => {
      console.error("[gmail] failed to persist refreshed tokens:", err);
    });
  });
  return { gmail: google.gmail({ version: "v1", auth: oauth }), email: account.email };
}
