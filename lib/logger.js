const pino = require("pino");
// Fail closed (security24): debug level + dev transport only in explicit
// development/test; unset/typo'd NODE_ENV gets production logging.
// See lib/env.js.
const { requiresProductionHardening } = require("./env");
const IS_PRODUCTION = requiresProductionHardening();

const logger = pino({
  name: "BurFlow",
  level: process.env.LOG_LEVEL || (IS_PRODUCTION ? "info" : "debug"),
  transport: IS_PRODUCTION
    ? undefined
    : {
        target: "pino/file",
        options: { destination: 1, colorize: false }
      },
  formatters: {
    level(label) {
      return { level: label };
    }
  },
  timestamp: pino.stdTimeFunctions.isoTime
});

module.exports = logger;
