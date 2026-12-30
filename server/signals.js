// Signs that a business is active and already spends on marketing, read from data Meridian has on record:
// tags in the website source, the newest Google reviews, and whether the owner answers them.
// Everything here is "unknown" (null) until the website has been analyzed or the reviews fetched.

const DAY = 864e5;
export const RECENT_DAYS = 90;

/**
 * @param b  business row with JSON columns parsed (analysis, reviews)
 * @returns {{ marketing: null|{ads:string[],analytics:string[],tools:string[]}, reviews: null|object, replies: null|object }}
 */
export function activitySignals(b, at = Date.now()) {
  // Analyses stored before tags were read have no `marketing` entry: that is unknown, not "none".
  const m = b.analysis?.ok ? b.analysis.extracted?.marketing : null;
  const marketing = m ? { ads: m.ads || [], analytics: m.analytics || [], tools: m.tools || [] } : null;

  const list = Array.isArray(b.reviews) ? b.reviews : null;
  let reviews = null, replies = null;
  if (list) {
    const dated = list.filter((r) => Number.isFinite(Date.parse(r.publishedAt)));
    const recent = dated.filter((r) => at - Date.parse(r.publishedAt) <= RECENT_DAYS * DAY).length;
    reviews = {
      sample: list.length, recent,
      // Only the newest reviews are fetched, so when every one of them is recent the true figure is "at least".
      atLeast: dated.length >= 5 && recent === dated.length,
      latestAt: b.latest_review_at || dated.map((r) => r.publishedAt).sort().pop() || null,
    };
    const tracked = list.filter((r) => typeof r.replied === 'boolean'); // reviews fetched before replies were read are skipped
    if (tracked.length) {
      const answered = tracked.filter((r) => r.replied);
      replies = { of: tracked.length, replied: answered.length, lastAt: answered.map((r) => r.repliedAt).filter(Boolean).sort().pop() || null };
    }
  }
  return { marketing, reviews, replies };
}
