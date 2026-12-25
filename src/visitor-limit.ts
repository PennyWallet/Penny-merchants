/**
 * A request limit per visitor, so one visitor can't use up what everyone shares. The address comes from
 * `x-real-ip`, which Vercel sets itself, so only the Vercel entry turns this on: a local server has no proxy in
 * front, and anyone could write that header. Counted in memory, so each serverless instance has its own count,
 * and addresses are never stored or logged.
 *
 * Roadmap: R9.57, R9.58 · Design: Decision.md D43
 */
export interface VisitorLimitOptions {
  max: number;
  windowMs: number;
  now?: (() => number) | undefined;
}

/** Most visitors remembered at once; beyond it the ones seen longest ago are forgotten. */
export const MAX_VISITORS = 10_000;

/** Whose request this is, or undefined when it can't be known (then only the shared limits apply). */
export type VisitorOf = (req: Request) => string | undefined;

export const vercelVisitor: VisitorOf = (req) => req.headers.get('x-real-ip') ?? undefined;

/** Returns a function that counts one request and says whether it is allowed. Refused ones don't count. */
export function visitorLimit({ max, windowMs, now = Date.now }: VisitorLimitOptions) {
  const seen = new Map<string, number[]>();
  return (visitor: string | undefined): boolean => {
    if (visitor === undefined) return true;
    const t = now();
    const recent = (seen.get(visitor) ?? []).filter((at) => t - at < windowMs);
    const allowed = recent.length < max;
    if (allowed) recent.push(t);
    seen.delete(visitor); // re-added last, so the map stays ordered by when each was last seen
    seen.set(visitor, recent);
    if (seen.size > MAX_VISITORS) {
      const oldest = seen.keys().next();
      if (oldest.done !== true) seen.delete(oldest.value);
    }
    return allowed;
  };
}
