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
  const fontFamily = 'Calibri,Arial,sans-serif';
  const cellStyle = `border:1px solid #939ba4;padding:4px 7px;text-align:left;font:11pt ${fontFamily};`;
  const context = new OffscreenCanvas(1, 1).getContext('2d');
  if (context) context.font = '11pt Arial,sans-serif';
  const measure = value => {
    const text = String(value ?? '');
    const width = context ? context.measureText(text).width : text.length * 15;
    return Math.ceil(width) + 20;
  };
  const personWidth = rows.reduce((width, row) => Math.max(width, measure(row.trusteeName)), 190);
  const organizationWidth = rows.reduce((width, row) => Math.max(width, measure(row.Organization)), 265);
  const dateWidth = 145;
  const tableWidth = personWidth + organizationWidth + dateWidth;
  const names = new Intl.Collator('ru');
  const paragraph = content => `<p style="margin:0;font-size:11pt"><strong>${content}</strong></p>`;

  function subsection(number, kind, name, groups, fill, organizationOnly) {
    const title = `${number}. ${kind} срок действия ${name}`;
    const heading = `<span style="background-color:${fill}">${title}</span>`;
    if (!groups.size) {
      return paragraph(`${heading} — <span style="background-color:#c6efce">НЕТ</span>`);
    }
    const widths = organizationOnly
      ? [organizationWidth + personWidth, dateWidth]
      : [personWidth, organizationWidth, dateWidth];
    const labels = organizationOnly
      ? ['Организация', `Срок действия ${name}`]
      : ['Доверенное лицо', 'Организация', `Срок действия ${name}`];
    const header = labels
      .map((label, index) => `<th width="${widths[index]}" style="${cellStyle}width:${widths[index]}px;font-weight:bold;background-color:#edf0f3">${label}</th>`).join('');
    const compare = (a, b) => names.compare(a[organizationOnly ? 1 : 0], b[organizationOnly ? 1 : 0]) || b[3] - a[3];
    const organizationDates = group => [...new Map(group.map(entry => [entry[3], entry])).values()];
    const tableRows = organizationOnly
      ? [Array.from(groups.values()).flatMap(organizationDates).sort(compare)]
      : Array.from(groups.values(), group => group.sort(compare));
    const tables = tableRows.map(group => {
      const body = group.map(([person, organization, deadline]) => {
        const values = organizationOnly ? [organization] : [person, organization];
        const cells = values.map((value, index) => (
          `<td width="${widths[index]}" nowrap style="${cellStyle}width:${widths[index]}px;white-space:nowrap">${escape(value)}</td>`
        )).join('');
        return `<tr>${cells}<td width="${dateWidth}" bgcolor="${fill}" style="${cellStyle}width:${dateWidth}px;background-color:${fill}"><strong>до ${deadline}</strong></td></tr>`;
      }).join('');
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
      const entry = [row.trusteeName, row.Organization, deadline, timestamp];
      for (const [matches, groups] of [[timestamp >= today && timestamp <= end, upcoming], [timestamp <= today, expired]]) {
        if (!matches) continue;
        if (!groups.has(row.Organization)) groups.set(row.Organization, []);
        groups.get(row.Organization).push(entry);
      }
    }
    const number = index + 1;
    const organizationOnly = field === 'CertDate';
    return `<p style="margin:0;font-size:12pt"><strong><u>${number}. ${title}</u></strong></p>` + blank +
      subsection(`${number}.1`, 'Истекает', name, upcoming, '#ffcc66', organizationOnly) + blank +
      subsection(`${number}.2`, 'Истёк', name, expired, '#ffc7ce', organizationOnly);
  });
  const intro = `<p style="margin:0">Добрый день! Отправляю текущую информацию из ЕПГУ Агент на ${date}</p>`;
  return { subject, html: `<html><body style="font:11pt ${fontFamily}">${intro}${blank}${sections.join(blank)}</body></html>` };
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
