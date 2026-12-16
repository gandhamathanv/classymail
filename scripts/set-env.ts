/**
 * Update keys in .env (and optionally .env.example) without printing secret values.
 *
 *   npx tsx scripts/set-env.ts KEY=value [KEY2=value2 ...] [--example]
 *   npm run env:gemma        # preset: Gemma 4 31B + flash-lite fallback
 *
 * Existing keys are replaced in place; new keys are appended. Only non-secret keys are echoed.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const SECRET = /KEY|SECRET|TOKEN|PASSWORD/i;

const PRESETS: Record<string, Record<string, string>> = {
  gemma: {
    GEMINI_MODEL: "gemma-4-31b-it", // free tier: 30 RPM / 14,400 RPD
    GEMINI_FALLBACK_MODEL: "gemini-3.1-flash-lite", // 15 RPM / 500 RPD, used on 503/404/daily quota
    GEMINI_RPM: "25",
    GEMINI_DAILY_LIMIT: "10000",
    CLASSIFY_BATCH_SIZE: "10",
  },
};

function quote(v: string): string {
  return /^[A-Za-z0-9_.:/@-]*$/.test(v) && !/^\d/.test(v) ? `"${v}"` : /^\d+$/.test(v) ? v : JSON.stringify(v);
}

export function upsertEnv(text: string, updates: Record<string, string>): string {
  let out = text.endsWith("\n") || text === "" ? text : text + "\n";
  for (const [k, v] of Object.entries(updates)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(k)) throw new Error(`Invalid key: ${k}`);
    if (/[\r\n]/.test(v)) throw new Error(`Value for ${k} contains a newline`);
    const line = `${k}=${quote(v)}`;
    const re = new RegExp(`^${k}=.*$`, "m");
    out = re.test(out) ? out.replace(re, line) : out + line + "\n";
  }
  return out;
}

function parseArgs(argv: string[]) {
  const updates: Record<string, string> = {};
  let example = false;
  for (const a of argv) {
    if (a === "--example") example = true;
    else if (a.startsWith("--preset=")) {
      const p = PRESETS[a.slice(9)];
      if (!p) throw new Error(`Unknown preset ${a.slice(9)} (have: ${Object.keys(PRESETS).join(", ")})`);
      Object.assign(updates, p);
    } else {
      const i = a.indexOf("=");
      if (i < 1) throw new Error(`Expected KEY=value, got "${a}"`);
      updates[a.slice(0, i)] = a.slice(i + 1);
    }
  }
  return { updates, example };
}

if (require.main === module) {
  const { updates, example } = parseArgs(process.argv.slice(2));
  if (!Object.keys(updates).length) {
    console.error("usage: tsx scripts/set-env.ts KEY=value ... [--preset=gemma] [--example]");
    process.exit(1);
  }
  const files = [".env", ...(example ? [".env.example"] : [])];
  for (const f of files) {
    const p = path.join(ROOT, f);
    if (f === ".env" && !existsSync(p)) throw new Error(".env not found — copy .env.example first");
    writeFileSync(p, upsertEnv(existsSync(p) ? readFileSync(p, "utf8") : "", updates));
    console.log(`updated ${f}:`);
    for (const [k, v] of Object.entries(updates)) console.log(`  ${k}=${SECRET.test(k) ? "(hidden)" : v}`);
  }
  console.log("Restart the app (npm run dev:all) to apply.");
}
