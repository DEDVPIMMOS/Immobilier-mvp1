const Sentry = require("@sentry/node");

Sentry.init({
  dsn: "https://cea4bfc3993a7c01b94ac111ef2a11e2@o4511176509095936.ingest.de.sentry.io/4511176516239440",
  environment: process.env.NODE_ENV || 'production',
  tracesSampleRate: 0.1,
  sendDefaultPii: false,
});
