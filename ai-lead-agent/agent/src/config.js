import fs from "fs";
import path from "path";

const CONFIG_DIR = "/app/config";
const PROFILE_PATH = path.join(CONFIG_DIR, "business-profile.json");
const EXAMPLE_PATH = path.join(CONFIG_DIR, "business-profile.example.json");

export function loadBusinessProfile() {
  const p = fs.existsSync(PROFILE_PATH) ? PROFILE_PATH : EXAMPLE_PATH;
  if (p === EXAMPLE_PATH) {
    // eslint-disable-next-line no-console
    console.warn(
      "[config] business-profile.json not found, using business-profile.example.json placeholder values. " +
        "Copy config/business-profile.example.json to config/business-profile.json and fill in real data before going live."
    );
  }
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

export const settings = {
  autoSend: process.env.AUTO_SEND === "true",
  autoSendMinScore: Number(process.env.AUTO_SEND_MIN_SCORE || 70),
  maxEmailsPerDay: Number(process.env.MAX_EMAILS_PER_DAY || 50),
  followUpDelayDays: Number(process.env.FOLLOW_UP_DELAY_DAYS || 4),
  maxFollowUps: Number(process.env.MAX_FOLLOW_UPS || 2),
  agentApiKey: process.env.AGENT_API_KEY,
};
