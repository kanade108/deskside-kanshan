// Dates are evaluated in the same local time zone as the desktop reminder clock.
function localDay(date = new Date()) {
  const first = new Date(date);
  first.setHours(0, 0, 0, 0);
  const next = new Date(first);
  next.setDate(first.getDate() + 1);
  return [first.getTime(), next.getTime()];
}

function dayRange(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('无效日期。');
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(value + 'T12:00:00');
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day)
    throw new Error('无效日期。');
  return localDay(date);
}

function monthlyWeekday(now, { monthOffset, ordinal, weekday, time }) {
  if (
    !Number.isInteger(monthOffset) ||
    Math.abs(monthOffset) > 120 ||
    !Number.isInteger(ordinal) ||
    ordinal < 1 ||
    ordinal > 5 ||
    !Number.isInteger(weekday) ||
    weekday < 1 ||
    weekday > 7 ||
    typeof time !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)
  ) {
    throw new Error('请确认月份、星期和提醒时间。');
  }
  const today = new Date(now);
  const date = new Date(today.getFullYear(), today.getMonth() + monthOffset, 1);
  const month = date.getMonth();
  const day = 1 + (((weekday % 7) - date.getDay() + 7) % 7) + 7 * (ordinal - 1);
  const [hour, minute] = time.split(':').map(Number);
  date.setDate(day);
  date.setHours(hour, minute, 0, 0);
  if (date.getMonth() !== month || date.getHours() !== hour)
    throw new Error('这个月没有指定的日期或当地时间。');
  return date.getTime();
}

module.exports = { monthlyWeekday, localDay, dayRange };
