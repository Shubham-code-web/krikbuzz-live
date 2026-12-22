import * as webpush from 'web-push';
import {
  deletePushSubscription,
  listPushSubscriptions,
  savePushSubscription,
} from './db.ts';
import type { Ball, Match, Scorecard } from '../src/shared/types.ts';

let publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || '';
let privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || '';
const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:admin@krikbuzz.local';
let ephemeralKeys = false;

if (!publicKey || !privateKey) {
  const generated = webpush.generateVAPIDKeys();
  publicKey = generated.publicKey;
  privateKey = generated.privateKey;
  ephemeralKeys = true;
}

let configured = false;
try {
  webpush.setVapidDetails(subject, publicKey, privateKey);
  configured = true;
} catch (err) {
  console.error('Web Push VAPID configuration failed:', err instanceof Error ? err.message : err);
}

export function getVapidPublicKey(): { publicKey: string; enabled: boolean; persistent: boolean } {
  return {
    publicKey,
    enabled: configured,
    persistent: !ephemeralKeys,
  };
}

export interface RawPushSubscription {
  endpoint?: unknown;
  keys?: {
    p256dh?: unknown;
    auth?: unknown;
  };
}

export function validateAndSaveSubscription(
  raw: RawPushSubscription,
  matchId: string | null,
  userId: string | null
): { ok: true; endpoint: string } | { ok: false; error: string } {
  const endpoint = typeof raw?.endpoint === 'string' ? raw.endpoint.trim() : '';
  const p256dh = typeof raw?.keys?.p256dh === 'string' ? raw.keys.p256dh.trim() : '';
  const auth = typeof raw?.keys?.auth === 'string' ? raw.keys.auth.trim() : '';

  if (!endpoint || !p256dh || !auth) {
    return { ok: false, error: 'Push subscription must include endpoint, keys.p256dh, and keys.auth.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { ok: false, error: 'Invalid push subscription endpoint URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Push subscription endpoint must use HTTPS.' };
  }

  // Block loopback / private metadata hosts
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '169.254.169.254' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return { ok: false, error: 'Disallowed push subscription host.' };
  }

  savePushSubscription({
    endpoint,
    p256dh,
    auth,
    matchId: matchId && matchId.length > 0 ? matchId : null,
    userId,
  });

  return { ok: true, endpoint };
}

export function removeSubscription(endpoint: string): void {
  if (!endpoint || typeof endpoint !== 'string') return;
  deletePushSubscription(endpoint.trim());
}

export async function sendWicketPush(
  match: Match,
  ball: Ball,
  scorecard: Scorecard
): Promise<{ sent: number; removed: number }> {
  if (!configured) return { sent: 0, removed: 0 };

  const subs = listPushSubscriptions(match.id);
  if (subs.length === 0) return { sent: 0, removed: 0 };

  const inn = scorecard.innings.find((i) => i.innings === ball.innings);
  const scoreStr = inn ? `${inn.battingCode} ${inn.runs}/${inn.wickets} (${inn.overs})` : match.shortTitle;

  const payload = JSON.stringify({
    title: `WICKET! ${scoreStr}`,
    body: `${ball.dismissedBatter || ball.batter} out (${ball.wicketType || 'out'}) off ${ball.bowler}`,
    icon: '/pwa-192x192.png',
    url: '/',
    matchId: match.id,
    seq: ball.seq,
  });

  let sent = 0;
  let removed = 0;

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
          { TTL: 120 }
        );
        sent += 1;
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          deletePushSubscription(sub.endpoint);
          removed += 1;
        }
      }
    })
  );

  return { sent, removed };
}
