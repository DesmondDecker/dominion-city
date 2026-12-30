// Bad input must be a 4xx: the offline queue retries 5xx forever.
// One alert per kind of failure every 10 minutes, per running instance.
const lastSent = new Map();

async function alert(err) {
  // Name and code only: messages can contain members' details.
  const what = `${process.env.AWS_LAMBDA_FUNCTION_NAME || 'api'}: ${err.name || 'Error'}${err.code ? ` (${err.code})` : ''}`;
  if (Date.now() - (lastSent.get(what) || 0) < 600000) return;
  lastSent.set(what, Date.now());
  try {
    if (require('mongoose').connection.readyState === 1) {
      await require('../models/OpsEvent').create({ kind: 'error', source: process.env.AWS_LAMBDA_FUNCTION_NAME || 'api', name: `${err.name || 'Error'}${err.code ? ` (${err.code})` : ''}` });
    }
  } catch {
    console.error('Error could not be recorded');
  }
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  const text = `Dominion City server error in ${what}`;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, content: text }), // Slack reads text, Discord content
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    console.error('Alert could not be delivered');
  }
}

async function classify(err) {
  if (err.statusCode) return;
  if (err instanceof SyntaxError) Object.assign(err, { statusCode: 400, message: 'The request was not valid JSON' });
  else if (err.name === 'CastError') Object.assign(err, { statusCode: 400, message: `Invalid value for ${err.path}` });
  else if (err.name === 'ValidationError') err.statusCode = 400;
  else await alert(err);
}

module.exports = { classify };
