export function getPacificDayInfo(nowMs = Date.now()) {
  const nowDate = new Date(nowMs);
  const pacificDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowDate);

  const pacificTimeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Los_Angeles',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(nowDate);

  const getPart = (type: string) =>
    Number(pacificTimeParts.find((p) => p.type === type)?.value || '0');
  const hh = getPart('hour') % 24;
  const mm = getPart('minute');
  const ss = getPart('second');
  const secsSincePacificMidnight = hh * 3600 + mm * 60 + ss;
  const approxRemainingMs = Math.max(1000, (86400 - secsSincePacificMidnight) * 1000);
  const nextDailyResetMs = Math.ceil((nowMs + approxRemainingMs) / 60000) * 60000;
  const remainingMs = Math.max(0, nextDailyResetMs - nowMs);
  const remHours = Math.floor(remainingMs / 3_600_000);
  const remMins = Math.floor((remainingMs % 3_600_000) / 60_000);
  const nextDailyResetWib =
    new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(nextDailyResetMs)) + ' WIB';

  return {
    pacificDate,
    nextDailyResetMs,
    nextDailyResetIso: new Date(nextDailyResetMs).toISOString(),
    nextDailyResetWib,
    resetsIn: `${remHours}j ${remMins}m`,
  };
}
