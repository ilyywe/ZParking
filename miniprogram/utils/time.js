function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  );
}

function formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

/** 已停时长文案，如「2小时13分钟」「45分钟」「3天2小时」 */
function formatDuration(ms) {
  if (!ms || ms < 0) ms = 0;
  const totalMinutes = Math.floor(ms / 60000);
  if (totalMinutes < 1) return '刚刚停好';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return days + '天' + (hours > 0 ? hours + '小时' : '');
  if (hours > 0) return hours + '小时' + (minutes > 0 ? minutes + '分钟' : '');
  return minutes + '分钟';
}

/**
 * 停车费估算：免费时长内 0 元，超出后按小时向上取整计费，可封顶。
 * 返回 { minutes, billableHours, fee }
 */
function calcFee(startTs, endTs, settings) {
  const s = settings || {};
  const freeMinutes = Math.max(0, Number(s.freeMinutes) || 0);
  const hourlyFee = Math.max(0, Number(s.hourlyFee) || 0);
  const capFee = Math.max(0, Number(s.capFee) || 0);
  const minutes = Math.max(0, Math.floor(((endTs || Date.now()) - startTs) / 60000));
  const billableMinutes = Math.max(0, minutes - freeMinutes);
  const billableHours = billableMinutes > 0 ? Math.ceil(billableMinutes / 60) : 0;
  let fee = billableHours * hourlyFee;
  if (capFee > 0 && fee > capFee) fee = capFee;
  return { minutes, billableHours, fee: Math.round(fee * 100) / 100 };
}

function formatMoney(n) {
  return '¥' + (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
}

module.exports = {
  formatDateTime,
  formatDate,
  formatDuration,
  calcFee,
  formatMoney
};
