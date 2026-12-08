/*
 * 套磁助手 · 导出（不碰界面）
 *
 *   ics()  把截止日期、面试等日程做成日历文件（.ics），能导入手机日历、Google 日历、Outlook 等
 *   csv()  把列表做成表格文件（.csv），Excel / WPS / Numbers 都能直接打开
 *
 * 这里只负责生成文件内容，下载由界面层完成。
 */
(function () {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');

  /* ---------- 日历（iCalendar，RFC 5545） ---------- */

  /** 文本里的反斜杠、分号、逗号、换行要转义。 */
  const icsText = (s) =>
    String(s == null ? '' : s)
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');

  /** 一行最多 75 个字节，超出的折到下一行（以一个空格开头）。按 UTF-8 字节数算，不会把一个汉字拆开。 */
  function fold(line) {
    const enc = new TextEncoder();
    const out = [];
    let cur = '';
    let bytes = 0;
    for (const ch of line) {
      const n = enc.encode(ch).length;
      if (bytes + n > 75) {
        out.push(cur);
        cur = ' ';
        bytes = 1;
      }
      cur += ch;
      bytes += n;
    }
    out.push(cur);
    return out.join('\r\n');
  }

  function utcStamp(ts) {
    const d = new Date(ts);
    return d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + 'T' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
  }

  /** “2026-12-15” → ["20261215", "20261216"]（全天日程的结束日是第二天）；格式不对返回 null。 */
  function dayRange(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m) return null;
    const next = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
    return [m[1] + m[2] + m[3], next.getFullYear() + pad(next.getMonth() + 1) + pad(next.getDate())];
  }

  /**
   * events 里有两种日程：
   *   全天的（截止日期）：{ uid, date: 'YYYY-MM-DD', title, description, url, modifiedAt }
   *     提前 7 天和提前 1 天的上午 9 点各提醒一次。
   *   有具体时间的（面试等）：{ uid, start: 时间戳, minutes: 时长, title, description, url, modifiedAt }
   *     提前 1 天和提前 1 小时各提醒一次。时间按 UTC 写入，日历会自动换算成当地时间。
   * uid 固定不变，所以改了时间后重新导入，多数日历会更新原来那一条而不是再加一条。
   */
  function ics(events, calendarName, now) {
    const stamp = utcStamp(now || Date.now());
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//taoci-helper//deadlines//ZH', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    if (calendarName) lines.push('X-WR-CALNAME:' + icsText(calendarName));

    (events || []).forEach((ev) => {
      const timed = Number(ev.start) > 0;
      const range = timed ? null : dayRange(ev.date);
      if (!timed && !range) return;
      const title = icsText(ev.title);
      lines.push('BEGIN:VEVENT', 'UID:' + icsText(ev.uid), 'DTSTAMP:' + stamp);
      if (ev.modifiedAt) lines.push('LAST-MODIFIED:' + utcStamp(ev.modifiedAt));
      if (timed) lines.push('DTSTART:' + utcStamp(ev.start), 'DTEND:' + utcStamp(ev.start + (Number(ev.minutes) > 0 ? Number(ev.minutes) : 60) * 60000));
      else lines.push('DTSTART;VALUE=DATE:' + range[0], 'DTEND;VALUE=DATE:' + range[1]);
      lines.push('SUMMARY:' + title);
      if (ev.description) lines.push('DESCRIPTION:' + icsText(ev.description));
      const url = String(ev.url || '').replace(/\s/g, '');
      if (/^https?:\/\//i.test(url)) lines.push('URL:' + url);
      // 截止日期不占用时间；面试这类日程要占用时间
      lines.push(timed ? 'TRANSP:OPAQUE' : 'TRANSP:TRANSPARENT');
      // 全天日程从当天 0 点算起：提前 6 天 15 小时 = 7 天前的上午 9 点；提前 15 小时 = 前一天上午 9 点
      (timed ? ['-P1D', '-PT1H'] : ['-P6DT15H', '-PT15H']).forEach((trigger) => {
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + title, 'TRIGGER:' + trigger, 'END:VALARM');
      });
      lines.push('END:VEVENT');
    });

    lines.push('END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  /* ---------- 表格（CSV） ---------- */

  function cell(value) {
    let s = String(value == null ? '' : value);
    // 以 = + - @ 开头的内容会被表格软件当成公式执行，前面加一个单引号让它保持为文字
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** rows：二维数组，第一行是表头。开头的 BOM 让 Excel 把中文识别成 UTF-8。 */
  function csv(rows) {
    return '﻿' + (rows || []).map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
  }

  window.TaociExport = { ics, csv };
})();
