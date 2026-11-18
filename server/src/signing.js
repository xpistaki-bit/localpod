import crypto from 'node:crypto';
import { config } from './config.js';

// Stream- und Cover-URLs müssen für Alexa öffentlich erreichbar sein.
// Damit nicht jeder deine Musik abrufen kann, sind sie mit HMAC signiert und laufen ab.

function sign(kind, id, exp) {
  return crypto.createHmac('sha256', config.streamSecret)
    .update(`${kind}:${id}:${exp}`)
    .digest('base64url')
    .slice(0, 32);
}

export function signedUrl(kind, id) {
  const exp = Math.floor(Date.now() / 1000) + config.streamTtlHours * 3600;
  return `${config.publicBaseUrl}/${kind}/${id}?e=${exp}&s=${sign(kind, id, exp)}`;
}

export function verifySigned(kind) {
  return (req, res, next) => {
    const exp = Number(req.query.e);
    const s = String(req.query.s || '');
    if (!exp || exp < Date.now() / 1000) return res.status(403).end();
    const expected = sign(kind, req.params.id, exp);
    if (s.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected))) {
      return res.status(403).end();
    }
    next();
  };
}
