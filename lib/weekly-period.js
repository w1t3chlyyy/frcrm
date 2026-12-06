// Vercel runs the summary on Sundays at 20:00 Moscow time (17:00 UTC).
// Half-open intervals ensure that sales during Sunday evening are included next week.
function weeklyPeriod(now = new Date()) {
  const msk = new Date(now.getTime() + 3 * 3600000);
  if (msk.getUTCDay() !== 0 || msk.getUTCHours() < 20) throw new Error('Недельную сводку можно запускать в воскресенье после 20:00 МСК');
  const sunday = Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate());
  const cutoff = sunday + 17 * 3600000;
  return {
    fromIso: new Date(cutoff - 7 * 86400000).toISOString(),
    toIso: new Date(cutoff).toISOString(),
    periodStart: new Date(sunday - 6 * 86400000).toISOString().slice(0, 10),
    periodEnd: new Date(sunday).toISOString().slice(0, 10),
  };
}
module.exports = { weeklyPeriod };
