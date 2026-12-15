/**
 * PM2 production config: one worker per CPU core with zero-downtime reloads.
 *
 *   npm ci --omit=dev
 *   pm2 start ecosystem.config.js
 *   pm2 reload hms-server        # zero-downtime deploy
 *
 * Background jobs (WhatsApp digest, search indexing) run only on instance 0.
 * Rate limits are per worker; enforce hard limits at the edge (Nginx/Cloudflare).
 */
module.exports = {
  apps: [
    {
      name: "hms-server",
      script: "server.js",
      exec_mode: "cluster",
      instances: process.env.WEB_CONCURRENCY || "max",
      instance_var: "NODE_APP_INSTANCE",
      env: {
        NODE_ENV: "production",
      },
      max_memory_restart: process.env.MAX_MEMORY_RESTART || "1G",
      kill_timeout: 30000,
      listen_timeout: 15000,
      merge_logs: true,
      time: true,
    },
  ],
};
