import winston from "winston";
import { query } from "./db.js";

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || "info",
  format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: "/app/logs/agent.log" }),
  ],
});

// Durable audit trail — separate from application logs, queryable from the dashboard.
export async function audit(action, { actor = "system", entityType = null, entityId = null, details = {} } = {}) {
  try {
    await query(
      `INSERT INTO audit_log (actor, action, entity_type, entity_id, details) VALUES ($1,$2,$3,$4,$5)`,
      [actor, action, entityType, entityId, JSON.stringify(details)]
    );
  } catch (err) {
    logger.error("audit_write_failed", { action, error: err.message });
  }
  logger.info(action, { actor, entityType, entityId, details });
}
