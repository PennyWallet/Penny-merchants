import { describe, expect, it } from 'vitest';
import { MAX_VISITORS, vercelVisitor, visitorLimit } from './visitor-limit.js';

describe('visitorLimit', () => {
  it('allows max per window for each visitor on their own, then recovers', () => {
    let t = 0;
    const ok = visitorLimit({ max: 2, windowMs: 1_000, now: () => t });
    expect([ok('a'), ok('a'), ok('a')]).toEqual([true, true, false]);
    expect(ok('b')).toBe(true);
    t = 999;
    expect(ok('a')).toBe(false);
    t = 1_000;
    expect([ok('a'), ok('a'), ok('a')]).toEqual([true, true, false]);
  });

  it('never refuses a visitor it cannot tell apart', () => {
    const ok = visitorLimit({ max: 1, windowMs: 1_000, now: () => 0 });
    expect([ok(undefined), ok(undefined), ok(undefined)]).toEqual([true, true, true]);
  });

  it('forgets the visitor seen longest ago once it is full', () => {
    const ok = visitorLimit({ max: 1, windowMs: 1_000, now: () => 0 });
    ok('first');
    ok('second');
    expect(ok('first')).toBe(false); // seen again, so `second` is now the oldest
    for (let i = 0; i < MAX_VISITORS - 1; i++) ok(`v${i}`);
    expect(ok('first')).toBe(false);
    expect(ok('second')).toBe(true);
  });

  it("reads Vercel's address header", () => {
    expect(
      vercelVisitor(new Request('http://x.test', { headers: { 'x-real-ip': '203.0.113.7' } })),
    ).toBe('203.0.113.7');
    expect(vercelVisitor(new Request('http://x.test'))).toBeUndefined();
  });
});
