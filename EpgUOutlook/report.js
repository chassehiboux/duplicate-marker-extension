function createEpguOutlookReport(rows, now) {
  const dayMs = 86400000;
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const end = today + 14 * dayMs;
  const dateFormat = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC' });
  const date = dateFormat.format(today);
  const subject = `Информация из ЕПГУ Агент на ${date}`;
  const fields = [
    ['Сроки действия УКЭП', 'УКЭП', 'CertDate'],
    ['Срок действия полномочий', 'полномочий', 'expirationDt'],
    ['Срок действия доверенности', 'доверенности', 'DocDate']
  ];
  const escape = value => String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const blank = '<p style="margin:0">&nbsp;</p>';
  const cellStyle = 'border:1px solid #939ba4;padding:4px 7px;text-align:left;';
  const widths = [190, 265, 145];
  const tableWidth = widths.reduce((total, width) => total + width, 0);
  const paragraph = content => `<p style="margin:0;font-size:11pt"><strong>${content}</strong></p>`;

  function subsection(number, kind, name, groups, fill) {
    const title = `${number}. ${kind} срок действия ${name}`;
    const heading = `<span style="background-color:${fill}">${title}</span>`;
    if (!groups.size) {
      return paragraph(`${heading} — <span style="background-color:#c6efce">НЕТ</span>`);
    }
    const header = ['Доверенное лицо', 'Организация', `Срок действия ${name}`]
      .map((label, index) => `<th width="${widths[index]}" style="${cellStyle}width:${widths[index]}px;background-color:#edf0f3">${label}</th>`).join('');
    const tables = Array.from(groups.values(), group => {
      const body = group.map(([person, organization, deadline]) => (
        '<tr>' +
        `<td width="${widths[0]}" style="${cellStyle}width:${widths[0]}px">${escape(person)}</td>` +
        `<td width="${widths[1]}" style="${cellStyle}width:${widths[1]}px">${escape(organization)}</td>` +
        `<td width="${widths[2]}" bgcolor="${fill}" style="${cellStyle}width:${widths[2]}px;background-color:${fill}"><strong>${deadline}</strong></td></tr>`
      )).join('');
      return `<table width="${tableWidth}" style="width:${tableWidth}px;table-layout:fixed;border-collapse:collapse"><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`;
    });
    return paragraph(heading) + tables.join(blank);
  }

  const sections = fields.map(([title, name, field], index) => {
    const upcoming = new Map();
    const expired = new Map();
    for (const row of rows) {
      const value = row[field];
      if (!value) continue;
      const match = /^(?:до\s+)?(\d{2})\.(\d{2})\.(\d{4})$/u.exec(value);
      if (!match) throw new Error(`Не удалось распознать дату в поле «Срок действия ${name}».`);
      const [, day, month, year] = match;
      const timestamp = Date.UTC(Number(year), Number(month) - 1, Number(day));
      const deadline = `${day}.${month}.${year}`;
      if (dateFormat.format(timestamp) !== deadline) {
        throw new Error(`Некорректная дата в поле «Срок действия ${name}».`);
      }
      const entry = [row.trusteeName, row.Organization, deadline];
      for (const [matches, groups] of [[timestamp >= today && timestamp <= end, upcoming], [timestamp <= today, expired]]) {
        if (!matches) continue;
        if (!groups.has(row.Organization)) groups.set(row.Organization, []);
        groups.get(row.Organization).push(entry);
      }
    }
    const number = index + 1;
    return `<p style="margin:0;font-size:12pt"><strong><u>${number}. ${title}</u></strong></p>` + blank +
      subsection(`${number}.1`, 'Истекает', name, upcoming, '#ffcc66') + blank +
      subsection(`${number}.2`, 'Истёк', name, expired, '#ffc7ce');
  });
  const intro = `<p style="margin:0">Добрый день! Отправляю текущую информацию из ЕПГУ Агент на ${date}</p>`;
  return { subject, html: `<html><body style="font:11pt Calibri,Arial,sans-serif">${intro}${blank}${sections.join(blank)}</body></html>` };
}

function createEpguDraftFile(subject, html) {
  const encoder = new TextEncoder();
  const encode = bytes => {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  };
  const words = [];
  let chunk = '';
  for (const char of subject) {
    if (encoder.encode(chunk + char).length > 39) {
      words.push(`=?UTF-8?B?${encode(encoder.encode(chunk))}?=`);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk) words.push(`=?UTF-8?B?${encode(encoder.encode(chunk))}?=`);
  const body = encode(encoder.encode(html)).match(/.{1,76}/g).join('\r\n');
  return [
    'X-Unsent: 1',
    'To: dkalganov@vostok-electra.ru',
    'Subject: ' + words.join('\r\n '),
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    ''
  ].join('\r\n');
}
