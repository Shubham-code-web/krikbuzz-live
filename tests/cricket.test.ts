import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeRunRate,
  computeScorecard,
  formatOvers,
  getBucketForRuns,
  isOverLocked,
  scorePrediction,
} from '../src/shared/cricket.ts';
import type { Ball, Match } from '../src/shared/types.ts';

const sampleMatch: Match = {
  id: 'test-match',
  title: 'Test XI vs Demo XI',
  shortTitle: 'TST vs DEM',
  format: 'T20',
  venue: 'Test Oval',
  city: 'Mumbai',
  toss: 'Test XI elected to bat',
  status: 'live',
  totalOvers: 2,
  currentCycle: 1,
  isDemo: false,
  updatedAt: new Date().toISOString(),
  teamA: {
    code: 'TST',
    name: 'Test XI',
    color: '#1d4ed8',
    players: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11'],
    bowlers: ['AB1', 'AB2'],
  },
  teamB: {
    code: 'DEM',
    name: 'Demo XI',
    color: '#b45309',
    players: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11'],
    bowlers: ['BB1', 'BB2'],
  },
};

function makeBall(overrides: Partial<Ball> & Pick<Ball, 'seq' | 'over' | 'ballInOver'>): Ball {
  const legal = overrides.legal ?? (overrides.extra !== 'wide' && overrides.extra !== 'noball');
  const batRuns = overrides.batRuns ?? overrides.runs ?? 0;
  const extraRuns = overrides.extraRuns ?? 0;
  return {
    id: `b_${overrides.seq}`,
    matchId: sampleMatch.id,
    cycle: 1,
    innings: overrides.innings ?? 1,
    legal,
    runs: overrides.runs ?? batRuns + extraRuns,
    batRuns,
    extraRuns,
    extra: overrides.extra ?? 'none',
    wicket: overrides.wicket ?? false,
    wicketType: overrides.wicketType ?? null,
    dismissedBatter: overrides.dismissedBatter ?? null,
    batter: overrides.batter ?? 'A1',
    nonStriker: overrides.nonStriker ?? 'A2',
    bowler: overrides.bowler ?? 'BB1',
    commentary: null,
    commentarySource: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('Cricket formatting and bucket rules', () => {
  it('formats overs using legal balls only', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(11), '1.5');
    assert.equal(formatOvers(12), '2.0');
  });

  it('computes run rate accurately', () => {
    assert.equal(computeRunRate(0, 0), 0);
    assert.equal(computeRunRate(9, 6), 9);
    assert.equal(computeRunRate(15, 10), 9);
    assert.equal(computeRunRate(31, 12), 15.5);
  });

  it('maps runs into prediction buckets correctly', () => {
    assert.equal(getBucketForRuns(0), '0-5');
    assert.equal(getBucketForRuns(5), '0-5');
    assert.equal(getBucketForRuns(6), '6-10');
    assert.equal(getBucketForRuns(10), '6-10');
    assert.equal(getBucketForRuns(11), '11+');
    assert.equal(getBucketForRuns(24), '11+');
  });

  it('scores predictions as 10 exact, 3 adjacent, 0 miss', () => {
    assert.equal(scorePrediction('0-5', 4).points, 10);
    assert.equal(scorePrediction('0-5', 8).points, 3);
    assert.equal(scorePrediction('0-5', 14).points, 0);
    assert.equal(scorePrediction('6-10', 3).points, 3);
    assert.equal(scorePrediction('6-10', 7).points, 10);
    assert.equal(scorePrediction('6-10', 12).points, 3);
    assert.equal(scorePrediction('11+', 15).points, 10);
    assert.equal(scorePrediction('11+', 9).points, 3);
    assert.equal(scorePrediction('11+', 2).points, 0);
  });
});

describe('Scorecard computation & extras handling', () => {
  it('excludes wides and no-balls from legal balls and batter balls faced', () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, over: 1, ballInOver: 1, batRuns: 4, runs: 4 }),
      makeBall({ seq: 2, over: 1, ballInOver: 1, extra: 'wide', extraRuns: 1, batRuns: 0, runs: 1 }),
      makeBall({ seq: 3, over: 1, ballInOver: 2, extra: 'none', batRuns: 0, runs: 0, wicket: true, wicketType: 'bowled', dismissedBatter: 'A1' }),
      makeBall({ seq: 4, over: 1, ballInOver: 3, extra: 'noball', extraRuns: 1, batRuns: 2, runs: 3, batter: 'A3' }),
    ];

    const sc = computeScorecard(sampleMatch, balls);
    const inn1 = sc.innings[0];

    assert.equal(inn1.runs, 8);
    assert.equal(inn1.wickets, 1);
    assert.equal(inn1.legalBalls, 2);
    assert.equal(inn1.overs, '0.2');
    assert.equal(inn1.runRate, 24);
    assert.equal(inn1.extras.total, 2);
    assert.equal(inn1.extras.wides, 1);
    assert.equal(inn1.extras.noBalls, 1);

    const a1 = inn1.batters.find((b) => b.name === 'A1')!;
    assert.equal(a1.runs, 4);
    assert.equal(a1.balls, 2); // wide does not count
    assert.equal(a1.out, true);
  });
});

describe('Over prediction locking', () => {
  it('locks over as soon as its first delivery is bowled, keeps future overs open', () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, over: 1, ballInOver: 1, batRuns: 1, runs: 1 }),
    ];
    assert.equal(isOverLocked(balls, 1, 1, 2).locked, true);
    assert.equal(isOverLocked(balls, 1, 2, 2).locked, false);
  });

  it('keeps next over open even after 6 legal balls finish the previous over', () => {
    const balls: Ball[] = Array.from({ length: 6 }, (_, i) =>
      makeBall({ seq: i + 1, over: 1, ballInOver: i + 1, batRuns: 1, runs: 1 })
    );
    assert.equal(isOverLocked(balls, 1, 1, 2).locked, true);
    assert.equal(isOverLocked(balls, 1, 2, 2).locked, false);
  });
});

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { after } from 'node:test';
import { analyzeDelivery, computeWinProbability } from '../server/aiAnalyst.ts';

const SHARED_TEST_DB = path.join(os.tmpdir(), `krikbuzz-test-${process.pid}-${Date.now()}.sqlite`);
const PREV_SQLITE_PATH = process.env.SQLITE_PATH;
process.env.SQLITE_PATH = SHARED_TEST_DB;

after(() => {
  if (PREV_SQLITE_PATH !== undefined) process.env.SQLITE_PATH = PREV_SQLITE_PATH;
  else delete process.env.SQLITE_PATH;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(`${SHARED_TEST_DB}${suffix}`)) fs.unlinkSync(`${SHARED_TEST_DB}${suffix}`);
    } catch {
      // ignore cleanup failure
    }
  }
});

describe('AI Analyst & live provider fallback logic', () => {
  it('computes bounded win probability summing to 100 while live', () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, over: 1, ballInOver: 1, batRuns: 6, runs: 6 }),
      makeBall({ seq: 2, over: 1, ballInOver: 2, batRuns: 4, runs: 4 }),
      makeBall({ seq: 3, over: 1, ballInOver: 3, batRuns: 6, runs: 6 }),
    ];
    const sc = computeScorecard(sampleMatch, balls);
    const wp = computeWinProbability(sampleMatch, sc);

    assert.equal(wp.teamA + wp.teamB, 100);
    assert.ok(wp.teamA >= 2 && wp.teamA <= 98);
    assert.ok(wp.teamA > 50, 'Fast start with no wickets should favor batting Team A');
    assert.equal(wp.source, 'formula');
  });

  it('returns 100/0 or 0/100 when a match is completed', () => {
    const balls: Ball[] = [
      // Inn 1: 12 balls, 12 runs
      ...Array.from({ length: 12 }, (_, i) =>
        makeBall({
          seq: i + 1,
          innings: 1,
          over: Math.floor(i / 6) + 1,
          ballInOver: (i % 6) + 1,
          batRuns: 1,
          runs: 1,
        })
      ),
      // Inn 2: chases 13 in 3 balls
      makeBall({ seq: 13, innings: 2, over: 1, ballInOver: 1, batRuns: 6, runs: 6, batter: 'B1', nonStriker: 'B2', bowler: 'AB1' }),
      makeBall({ seq: 14, innings: 2, over: 1, ballInOver: 2, batRuns: 6, runs: 6, batter: 'B1', nonStriker: 'B2', bowler: 'AB1' }),
      makeBall({ seq: 15, innings: 2, over: 1, ballInOver: 3, batRuns: 1, runs: 1, batter: 'B1', nonStriker: 'B2', bowler: 'AB1' }),
    ];
    const sc = computeScorecard(sampleMatch, balls);
    const wp = computeWinProbability(sampleMatch, sc);
    assert.equal(wp.teamA, 0);
    assert.equal(wp.teamB, 100);
  });

  it('falls back to rule-based commentary and formula probability when GEMINI_API_KEY is unset', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const ball = makeBall({ seq: 1, over: 1, ballInOver: 1, batRuns: 4, runs: 4 });
      const sc = computeScorecard(sampleMatch, [ball]);
      const analysis = await analyzeDelivery(sampleMatch, ball, sc);
      assert.equal(analysis.commentarySource, 'fallback');
      assert.equal(analysis.winProbability.source, 'formula');
      assert.equal(analysis.winProbability.teamA + analysis.winProbability.teamB, 100);
      assert.ok(analysis.commentary.length > 0);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it('defaults live provider to demo_simulator when CRICKET_API_KEY is blank', async () => {
    const prevKey = process.env.CRICKET_API_KEY;
    delete process.env.CRICKET_API_KEY;
    try {
      const { getLiveProviderStatus } = await import('../server/liveProvider.ts');
      const status = getLiveProviderStatus();
      assert.equal(status.mode, 'demo_simulator');
      assert.equal(status.configured, false);
    } finally {
      if (prevKey !== undefined) process.env.CRICKET_API_KEY = prevKey;
    }
  });
});

describe('CricketData.org sync & quota protection (mocked offline)', () => {
  it('formats GMT timestamps in IST, sanitizes team logos, and detects quota failures', async () => {
    const {
      formatIstDateTime,
      normalizeCricApiMatches,
      resolveCricApiEndpoints,
      sanitizeLogoUrl,
    } = await import('../server/cricketSync.ts');

    assert.equal(resolveCricApiEndpoints(undefined).currentUrl, 'https://api.cricapi.com/v1/currentMatches');
    assert.equal(resolveCricApiEndpoints('https://cricapi.com').currentUrl, 'https://api.cricapi.com/v1/currentMatches');
    assert.equal(
      resolveCricApiEndpoints('https://api.cricapi.com/v1/currentMatches').upcomingUrl,
      'https://api.cricapi.com/v1/matches'
    );
    assert.equal(
      resolveCricApiEndpoints('javascript:alert(1)').seriesUrl,
      'https://api.cricapi.com/v1/series'
    );

    const ist = formatIstDateTime('2026-12-21T14:00:00');
    assert.ok(ist && ist.includes('IST') && ist.includes('7:30'), `Expected 7:30 pm IST, got: ${ist}`);

    assert.equal(sanitizeLogoUrl('https://g.cricapi.com/iapi/1.png'), 'https://g.cricapi.com/iapi/1.png');
    assert.equal(sanitizeLogoUrl('javascript:alert(1)'), undefined);
    assert.equal(sanitizeLogoUrl('http://127.0.0.1/secret.png'), undefined);

    const liveNormalized = normalizeCricApiMatches(
      {
        status: 'success',
        data: [
          {
            id: 'm-live-1',
            name: 'India vs England, 1st T20I',
            matchType: 't20',
            status: 'India need 24 runs in 12 balls',
            venue: 'Eden Gardens, Kolkata',
            dateTimeGMT: '2026-12-21T13:30:00',
            teams: ['India', 'England'],
            teamInfo: [
              { name: 'India', shortname: 'IND', img: 'https://g.cricapi.com/iapi/ind.png' },
              { name: 'England', shortname: 'ENG', img: 'javascript:alert(1)' },
            ],
            score: [{ r: 168, w: 4, o: 18, inning: 'India Inning 1' }],
            matchStarted: true,
            matchEnded: false,
          },
        ],
      },
      'current',
      '2026-12-21T15:00:00.000Z'
    );
    assert.equal(liveNormalized.quotaHit, false);
    assert.equal(liveNormalized.items.length, 1);
    assert.equal(liveNormalized.items[0].category, 'live');
    assert.equal(liveNormalized.items[0].matchType, 'T20');
    assert.equal(liveNormalized.items[0].teamInfo[0].img, 'https://g.cricapi.com/iapi/ind.png');
    assert.equal(liveNormalized.items[0].teamInfo[1].img, undefined);
    assert.equal(liveNormalized.items[0].score[0].r, 168);

    const quotaRes = normalizeCricApiMatches(
      { status: 'failure', reason: 'Hits limit exceeded for today' },
      'current'
    );
    assert.equal(quotaRes.quotaHit, true);
    assert.equal(quotaRes.items.length, 0);
  });

  it('discovers Sri Lanka & India series + paginated matches, stores status=upcoming, enforces 20m polling & 15m cooldown', async () => {
    const {
      CURRENT_POLL_INTERVAL_MS,
      RESTART_COOLDOWN_MS,
      UPCOMING_CACHE_TTL_MS,
      getCricketFeedSnapshot,
      syncCricketData,
    } = await import('../server/cricketSync.ts');

    assert.equal(CURRENT_POLL_INTERVAL_MS, 1_200_000);
    assert.equal(RESTART_COOLDOWN_MS, 15 * 60 * 1000);

    const t0 = Date.now();
    const soonIso = new Date(t0 + 2 * 60 * 60 * 1000).toISOString(); // +2h
    const laterIso = new Date(t0 + 48 * 60 * 60 * 1000).toISOString(); // +2d
    const latestIso = new Date(t0 + 96 * 60 * 60 * 1000).toISOString(); // +4d
    const expiredIso = new Date(t0 - 48 * 60 * 60 * 1000).toISOString(); // -2d (expired)

    const calledUrls: string[] = [];
    const mockFetch = async (url: string) => {
      calledUrls.push(url);
      if (url.includes('/v1/currentMatches')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              {
                id: 'sync-live-1',
                name: 'Australia vs South Africa, 2nd ODI',
                matchType: 'odi',
                status: 'Australia opt to bat',
                venue: 'MCG, Melbourne',
                dateTimeGMT: soonIso,
                teams: ['Australia', 'South Africa'],
                teamInfo: [
                  { name: 'Australia', shortname: 'AUS' },
                  { name: 'South Africa', shortname: 'RSA' },
                ],
                score: [{ r: 112, w: 2, o: 21.3, inning: 'Australia Inning 1' }],
                matchStarted: true,
                matchEnded: false,
              },
            ],
          }),
        };
      }
      if (url.includes('/v1/series_info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: {
              matchList: [
                {
                  id: 'ind-sl-t20-1',
                  name: 'India vs Sri Lanka, 1st T20I',
                  matchType: 't20',
                  status: 'Match not started',
                  venue: 'Wankhede Stadium, Mumbai',
                  dateTimeGMT: soonIso,
                  teams: ['India', 'Sri Lanka'],
                  teamInfo: [
                    { name: 'India', shortname: 'IND' },
                    { name: 'Sri Lanka', shortname: 'SL' },
                  ],
                  score: [],
                  matchStarted: false,
                  matchEnded: false,
                },
              ],
            },
          }),
        };
      }
      if (url.includes('/v1/series?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              {
                id: 'series-ind-sl',
                name: 'Sri Lanka tour of India T20I Series',
                startDate: soonIso.slice(0, 10),
                endDate: latestIso.slice(0, 10),
                matches: 3,
              },
            ],
          }),
        };
      }
      if (url.includes('offset=25')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              {
                id: 'ind-sl-t20-2',
                name: 'India vs Sri Lanka, 2nd T20I',
                matchType: 't20',
                status: 'Match not started',
                venue: 'Eden Gardens, Kolkata',
                dateTimeGMT: laterIso,
                teams: ['India', 'Sri Lanka'],
                score: [],
                matchStarted: false,
                matchEnded: false,
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          data: [
            {
              id: 'sync-expired-1',
              name: 'Old Expired Fixture',
              matchType: 'odi',
              status: 'Match not started',
              venue: 'Old Venue',
              dateTimeGMT: expiredIso,
              teams: ['Team X', 'Team Y'],
              score: [],
              matchStarted: false,
              matchEnded: false,
            },
            {
              id: 'sync-up-late',
              name: 'India vs New Zealand, 1st Test',
              matchType: 'test',
              status: 'Match not started',
              venue: 'Narendra Modi Stadium, Ahmedabad',
              dateTimeGMT: latestIso,
              teams: ['India', 'New Zealand'],
              score: [],
              matchStarted: false,
              matchEnded: false,
            },
          ],
        }),
      };
    };

    // 1) Initial sync hits currentMatches + series(Sri Lanka) + series(India) + series_info + matches offset=0 & offset=25
    const r1 = await syncCricketData({ apiKey: 'test-key', fetchFn: mockFetch, nowMs: t0 });
    assert.equal(r1.didSyncCurrent, true);
    assert.equal(r1.didSyncUpcoming, true);
    assert.ok(calledUrls.some((u) => u.includes('/v1/series?') && u.includes('Sri+Lanka')));
    assert.ok(calledUrls.some((u) => u.includes('/v1/series?') && u.includes('search=India')));
    assert.ok(calledUrls.some((u) => u.includes('/v1/series_info') && u.includes('series-ind-sl')));
    assert.ok(calledUrls.some((u) => u.includes('/v1/matches?') && u.includes('offset=0')));
    assert.ok(calledUrls.some((u) => u.includes('/v1/matches?') && u.includes('offset=25')));
    const initialHitCount = calledUrls.length;
    assert.equal(initialHitCount, 6);

    const snap = getCricketFeedSnapshot();
    assert.ok(snap.live.some((m) => m.id === 'sync-live-1'));
    assert.ok(!snap.upcoming.some((m) => m.id === 'sync-expired-1'), 'Expired fixtures must be pruned');
    assert.equal(snap.upcoming[0]?.id, 'ind-sl-t20-1', 'Nearest India vs Sri Lanka fixture should be first');
    assert.equal(snap.upcoming[0]?.status, 'upcoming', 'matchStarted=false must store status=upcoming');
    assert.equal(snap.upcoming[0]?.score.length, 0, 'Empty score array must still be shown');
    assert.equal(snap.upcoming[1]?.id, 'ind-sl-t20-2', 'offset=25 fixture should be second');
    assert.equal(snap.upcoming[2]?.id, 'sync-up-late', 'Latest fixture should be sorted last');

    // 2) 10 minutes later -> blocked by 15m in-memory cooldown guard
    const r2 = await syncCricketData({
      apiKey: 'test-key',
      fetchFn: mockFetch,
      nowMs: t0 + 10 * 60 * 1000,
    });
    assert.equal(r2.skippedReason, 'memory_cooldown');
    assert.equal(calledUrls.length, initialHitCount);

    // 3) 16 minutes later -> still skipped because currentMatches cache is 20 minutes
    const r3 = await syncCricketData({
      apiKey: 'test-key',
      fetchFn: mockFetch,
      nowMs: t0 + 16 * 60 * 1000,
    });
    assert.equal(r3.skippedReason, 'cache_fresh');
    assert.equal(calledUrls.length, initialHitCount);

    // 4) 21 minutes later -> refreshes currentMatches only, keeps 6h upcoming cache
    const r4 = await syncCricketData({
      apiKey: 'test-key',
      fetchFn: mockFetch,
      nowMs: t0 + CURRENT_POLL_INTERVAL_MS + 60_000,
    });
    assert.equal(r4.didSyncCurrent, true);
    assert.equal(r4.didSyncUpcoming, false);
    assert.equal(calledUrls.length, initialHitCount + 1);

    // 5) After 6h -> refreshes upcoming cache again
    const r5 = await syncCricketData({
      apiKey: 'test-key',
      fetchFn: mockFetch,
      nowMs: t0 + UPCOMING_CACHE_TTL_MS + 5000,
    });
    assert.equal(r5.didSyncUpcoming, true);

    // 6) Quota HTTP 429 activates cooldown gracefully without throwing
    const quotaFetch = async () => ({ ok: false, status: 429, json: async () => ({}) });
    const r6 = await syncCricketData({
      apiKey: 'test-key',
      fetchFn: quotaFetch,
      forceCurrent: true,
      nowMs: t0 + UPCOMING_CACHE_TTL_MS + 10_000,
    });
    assert.equal(r6.quotaExceeded, true);
    assert.equal(r6.didSyncCurrent, false);
  });

  it('persists normalized match_innings via saveMatchesToDb and matches both India/Sri Lanka orders', async () => {
    const { db, listExternalMatches, isIndiaSriLankaMatch } = await import('../server/db.ts');
    const { saveMatchesToDb } = await import('../server/cricketSync.ts');

    assert.equal(isIndiaSriLankaMatch({ name: 'India vs Sri Lanka, 2nd T20I' }), true);
    assert.equal(isIndiaSriLankaMatch({ name: 'Sri Lanka vs India, 3rd T20I' }), true);
    assert.equal(isIndiaSriLankaMatch({ name: 'Australia vs England, 1st Test' }), false);

    const broadcasted: unknown[] = [];
    saveMatchesToDb(
      db,
      [
        {
          id: 'sl-ind-live-test',
          name: 'Sri Lanka vs India, 2nd T20I',
          series_id: 'series-ind-sl-2026',
          matchType: 't20',
          status: 'India need 14 runs in 9 balls',
          venue: 'Barabati Stadium, Cuttack',
          dateTimeGMT: '2026-12-24T13:30:00',
          teams: ['Sri Lanka', 'India'],
          matchStarted: true,
          matchEnded: false,
          score: [
            { r: 178, w: 6, o: 20, inning: 'Sri Lanka Inning 1' },
            { r: 165, w: 4, o: 18.3, inning: 'India Inning 1' },
          ],
        },
        {
          id: 'sl-ind-upcoming-test',
          name: 'India vs Sri Lanka, 3rd T20I',
          series_id: 'series-ind-sl-2026',
          matchType: 't20',
          status: 'Match not started',
          venue: 'Maharashtra Cricket Association Stadium, Pune',
          dateTimeGMT: '2026-12-27T13:30:00',
          teams: ['India', 'Sri Lanka'],
          matchStarted: false,
          matchEnded: false,
          score: [],
        },
      ],
      (msg) => broadcasted.push(msg)
    );

    const inningsRows = db
      .prepare(
        'SELECT inning_order, inning_label, runs, wickets, overs FROM match_innings WHERE match_id = ? ORDER BY inning_order ASC'
      )
      .all('sl-ind-live-test') as Array<{
      inning_order: number;
      inning_label: string;
      runs: number;
      wickets: number;
      overs: number;
    }>;
    assert.equal(inningsRows.length, 2);
    assert.equal(inningsRows[0].runs, 178);
    assert.equal(inningsRows[1].runs, 165);
    assert.equal(inningsRows[1].overs, 18.3);

    const joined = listExternalMatches();
    const liveIdx = joined.findIndex((m) => m.id === 'sl-ind-live-test');
    const upIdx = joined.findIndex((m) => m.id === 'sl-ind-upcoming-test');
    assert.ok(liveIdx >= 0 && upIdx >= 0 && liveIdx < upIdx, 'live match must be ordered before upcoming');
    assert.equal(joined[liveIdx].score.length, 2, 'joined score must come from normalized match_innings');
    assert.equal(joined[upIdx].status, 'upcoming', 'unstarted fixture must have status=upcoming');

    assert.equal(broadcasted.length, 1);
    const evt = broadcasted[0] as { type: string; matchId: string; status: string; score: unknown[] };
    assert.equal(evt.type, 'match:update');
    assert.equal(evt.matchId, 'sl-ind-live-test');
    assert.equal(evt.score.length, 2);
  });
});

describe('Prediction duplicate rejection, locking edge cases & bucket scoring persistence', () => {
  it('rejects duplicate predictions for the same fan, innings, and over while allowing distinct keys', async () => {
    const { createPrediction, createUser, getUserPredictions, seedDatabase } = await import('../server/db.ts');
    seedDatabase();

    const fanA = createUser({
      email: 'dup-fan-a@example.com',
      name: 'Fan Alpha',
      passwordHash: 'scrypt:test:hashA',
      role: 'fan',
    });
    const fanB = createUser({
      email: 'dup-fan-b@example.com',
      name: 'Fan Beta',
      passwordHash: 'scrypt:test:hashB',
      role: 'fan',
    });

    const first = createPrediction({
      matchId: 'demo',
      cycle: 42,
      userId: fanA.id,
      innings: 1,
      over: 1,
      bucket: '6-10',
    });
    assert.equal(first.bucket, '6-10');
    assert.equal(first.scored, false);

    // Same fan, same match/cycle, same innings, same over -> UNIQUE constraint error
    assert.throws(
      () =>
        createPrediction({
          matchId: 'demo',
          cycle: 42,
          userId: fanA.id,
          innings: 1,
          over: 1,
          bucket: '11+',
        }),
      /UNIQUE constraint/
    );

    // Same fan on next over and next innings is allowed
    createPrediction({
      matchId: 'demo',
      cycle: 42,
      userId: fanA.id,
      innings: 1,
      over: 2,
      bucket: '0-5',
    });
    createPrediction({
      matchId: 'demo',
      cycle: 42,
      userId: fanA.id,
      innings: 2,
      over: 1,
      bucket: '11+',
    });

    // Different fan on the same (innings: 1, over: 1) is allowed
    createPrediction({
      matchId: 'demo',
      cycle: 42,
      userId: fanB.id,
      innings: 1,
      over: 1,
      bucket: '0-5',
    });

    assert.equal(getUserPredictions('demo', 42, fanA.id).length, 3);
    assert.equal(getUserPredictions('demo', 42, fanB.id).length, 1);
  });

  it('locks predictions immediately after an illegal or legal first ball, innings end, or invalid over', () => {
    // Wide as the very first delivery still locks the over
    const wideFirstBall: Ball[] = [
      makeBall({ seq: 1, over: 1, ballInOver: 1, extra: 'wide', extraRuns: 1, batRuns: 0, runs: 1 }),
    ];
    const wideLock = isOverLocked(wideFirstBall, 1, 1, 2);
    assert.equal(wideLock.locked, true);
    assert.match(wideLock.reason ?? '', /already started/i);
    assert.equal(isOverLocked(wideFirstBall, 1, 2, 2).locked, false);

    // Once innings 2 starts, innings 1 overs are locked
    const inn2Started: Ball[] = [
      makeBall({ seq: 1, innings: 1, over: 1, ballInOver: 1, runs: 1 }),
      makeBall({ seq: 2, innings: 2, over: 1, ballInOver: 1, runs: 4, batter: 'B1', nonStriker: 'B2', bowler: 'AB1' }),
    ];
    const inn1Lock = isOverLocked(inn2Started, 1, 2, 2);
    assert.equal(inn1Lock.locked, true);
    assert.match(inn1Lock.reason ?? '', /concluded/i);

    // All-out (10 wickets) locks future overs in the innings
    const tenWickets: Ball[] = Array.from({ length: 10 }, (_, i) =>
      makeBall({
        seq: i + 1,
        innings: 1,
        over: Math.floor(i / 6) + 1,
        ballInOver: (i % 6) + 1,
        runs: 0,
        batRuns: 0,
        wicket: true,
        wicketType: 'bowled',
        dismissedBatter: `A${i + 1}`,
      })
    );
    assert.equal(isOverLocked(tenWickets, 1, 3, 5).locked, true);

    // Out-of-bounds over numbers are rejected
    assert.equal(isOverLocked([], 1, 0, 2).locked, true);
    assert.equal(isOverLocked([], 1, 3, 2).locked, true);
  });

  it('scores boundary values as exact (10), adjacent (3), and miss (0) across all buckets and persists idempotently', async () => {
    const cases: Array<{
      predicted: '0-5' | '6-10' | '11+';
      actualRuns: number;
      expectedBucket: '0-5' | '6-10' | '11+';
      expectedPoints: number;
      expectedOutcome: 'exact' | 'adjacent' | 'miss';
    }> = [
      { predicted: '0-5', actualRuns: 0, expectedBucket: '0-5', expectedPoints: 10, expectedOutcome: 'exact' },
      { predicted: '0-5', actualRuns: 5, expectedBucket: '0-5', expectedPoints: 10, expectedOutcome: 'exact' },
      { predicted: '0-5', actualRuns: 6, expectedBucket: '6-10', expectedPoints: 3, expectedOutcome: 'adjacent' },
      { predicted: '0-5', actualRuns: 10, expectedBucket: '6-10', expectedPoints: 3, expectedOutcome: 'adjacent' },
      { predicted: '0-5', actualRuns: 11, expectedBucket: '11+', expectedPoints: 0, expectedOutcome: 'miss' },
      { predicted: '6-10', actualRuns: 5, expectedBucket: '0-5', expectedPoints: 3, expectedOutcome: 'adjacent' },
      { predicted: '6-10', actualRuns: 6, expectedBucket: '6-10', expectedPoints: 10, expectedOutcome: 'exact' },
      { predicted: '6-10', actualRuns: 10, expectedBucket: '6-10', expectedPoints: 10, expectedOutcome: 'exact' },
      { predicted: '6-10', actualRuns: 11, expectedBucket: '11+', expectedPoints: 3, expectedOutcome: 'adjacent' },
      { predicted: '11+', actualRuns: 0, expectedBucket: '0-5', expectedPoints: 0, expectedOutcome: 'miss' },
      { predicted: '11+', actualRuns: 5, expectedBucket: '0-5', expectedPoints: 0, expectedOutcome: 'miss' },
      { predicted: '11+', actualRuns: 6, expectedBucket: '6-10', expectedPoints: 3, expectedOutcome: 'adjacent' },
      { predicted: '11+', actualRuns: 10, expectedBucket: '6-10', expectedPoints: 3, expectedOutcome: 'adjacent' },
      { predicted: '11+', actualRuns: 11, expectedBucket: '11+', expectedPoints: 10, expectedOutcome: 'exact' },
      { predicted: '11+', actualRuns: 24, expectedBucket: '11+', expectedPoints: 10, expectedOutcome: 'exact' },
    ];

    for (const c of cases) {
      const res = scorePrediction(c.predicted, c.actualRuns);
      assert.equal(res.actualBucket, c.expectedBucket, `bucket for actual=${c.actualRuns}`);
      assert.equal(res.points, c.expectedPoints, `points for ${c.predicted} vs ${c.actualRuns}`);
      assert.equal(res.outcome, c.expectedOutcome, `outcome for ${c.predicted} vs ${c.actualRuns}`);
    }

    // Verify SQLite scoring persistence and idempotency across all three buckets
    const {
      createPrediction,
      createUser,
      getUserPredictions,
      scorePredictionsForOver,
      seedDatabase,
    } = await import('../server/db.ts');
    seedDatabase();

    const fanLow = createUser({
      email: 'score-low@example.com',
      name: 'Low Picker',
      passwordHash: 'scrypt:test:low',
      role: 'fan',
    });
    const fanMid = createUser({
      email: 'score-mid@example.com',
      name: 'Mid Picker',
      passwordHash: 'scrypt:test:mid',
      role: 'fan',
    });
    const fanHigh = createUser({
      email: 'score-high@example.com',
      name: 'High Picker',
      passwordHash: 'scrypt:test:high',
      role: 'fan',
    });

    createPrediction({ matchId: 'demo', cycle: 77, userId: fanLow.id, innings: 1, over: 1, bucket: '0-5' });
    createPrediction({ matchId: 'demo', cycle: 77, userId: fanMid.id, innings: 1, over: 1, bucket: '6-10' });
    createPrediction({ matchId: 'demo', cycle: 77, userId: fanHigh.id, innings: 1, over: 1, bucket: '11+' });

    const scored = scorePredictionsForOver('demo', 77, 1, 1, 12);
    assert.equal(scored.scoredCount, 3);
    assert.equal(scored.actualBucket, '11+');

    const lowPred = getUserPredictions('demo', 77, fanLow.id)[0];
    const midPred = getUserPredictions('demo', 77, fanMid.id)[0];
    const highPred = getUserPredictions('demo', 77, fanHigh.id)[0];

    assert.equal(lowPred.scored, true);
    assert.equal(lowPred.points, 0);
    assert.equal(midPred.points, 3);
    assert.equal(highPred.points, 10);
    assert.equal(highPred.actualRuns, 12);
    assert.equal(highPred.actualBucket, '11+');

    // Re-scoring the same over must be a no-op
    const rescore = scorePredictionsForOver('demo', 77, 1, 1, 12);
    assert.equal(rescore.scoredCount, 0);
  });
});

describe('Deterministic innings summary fallback (no GEMINI_API_KEY)', () => {
  it('returns identical rule-based headline and 3 factual highlights for populated, unbeaten, and empty innings', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const { generateInningsSummary } = await import('../server/ai.ts');

      // 1) Populated innings with a wicket
      const wicketBalls: Ball[] = [
        makeBall({ seq: 1, over: 1, ballInOver: 1, batRuns: 4, runs: 4 }),
        makeBall({ seq: 2, over: 1, ballInOver: 2, batRuns: 6, runs: 6 }),
        makeBall({ seq: 3, over: 1, ballInOver: 3, batRuns: 0, runs: 0, wicket: true, wicketType: 'caught', dismissedBatter: 'A1' }),
        makeBall({ seq: 4, over: 1, ballInOver: 4, batRuns: 2, runs: 2, batter: 'A3' }),
        makeBall({ seq: 5, over: 1, ballInOver: 5, batRuns: 4, runs: 4, batter: 'A3' }),
        makeBall({ seq: 6, over: 1, ballInOver: 6, batRuns: 4, runs: 4, batter: 'A3' }),
      ];
      const scWicket = computeScorecard(sampleMatch, wicketBalls);
      const sum1 = await generateInningsSummary(sampleMatch, scWicket.innings[0]);
      const sum2 = await generateInningsSummary(sampleMatch, scWicket.innings[0]);

      assert.deepEqual(sum1, sum2);
      assert.equal(sum1.headline, 'Test XI posted 20/1 in 1.0 overs');
      assert.equal(sum1.highlights.length, 3);
      assert.equal(
        sum1.highlights[0],
        'A1 led the batting with 10 off 3 balls (1 fours, 1 sixes).'
      );
      assert.equal(
        sum1.highlights[1],
        'BB1 was the pick of the bowlers with 1/20 in 1.0 overs.'
      );
      assert.equal(
        sum1.highlights[2],
        '1 wicket fell across the innings, with the latest at 10/1.'
      );

      // 2) Unbeaten innings (no wickets)
      const unbeatenBalls: Ball[] = [
        makeBall({ seq: 1, over: 1, ballInOver: 1, batRuns: 6, runs: 6 }),
        makeBall({ seq: 2, over: 1, ballInOver: 2, batRuns: 1, runs: 1 }),
      ];
      const scUnbeaten = computeScorecard(sampleMatch, unbeatenBalls);
      const unbeatenSumA = await generateInningsSummary(sampleMatch, scUnbeaten.innings[0]);
      const unbeatenSumB = await generateInningsSummary(sampleMatch, scUnbeaten.innings[0]);

      assert.deepEqual(unbeatenSumA, unbeatenSumB);
      assert.equal(unbeatenSumA.headline, 'Test XI posted 7/0 in 0.2 overs');
      assert.equal(unbeatenSumA.highlights.length, 3);
      assert.equal(
        unbeatenSumA.highlights[2],
        'Test XI finished unbeaten with all 10 wickets intact.'
      );

      // 3) Empty innings (no batters or bowlers recorded)
      const scEmpty = computeScorecard(sampleMatch, []);
      const emptySumA = await generateInningsSummary(sampleMatch, scEmpty.innings[0]);
      const emptySumB = await generateInningsSummary(sampleMatch, scEmpty.innings[0]);

      assert.deepEqual(emptySumA, emptySumB);
      assert.equal(emptySumA.headline, 'Test XI posted 0/0 in 0.0 overs');
      assert.deepEqual(emptySumA.highlights, [
        'Test XI batted at a run rate of 0.00.',
        'Demo XI conceded 0 extras in the innings.',
        'Test XI finished unbeaten with all 10 wickets intact.',
      ]);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
