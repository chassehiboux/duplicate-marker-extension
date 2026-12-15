'use strict';

(() => {
  const DEPARTMENT_CONTAINER_HOST_COLORS = Object.freeze({
    'kgn.pyramid.vostok-electra.ru': 'green',
    'pyramid.vostok-electra.ru': 'blue',
    'yuric.pyramid.vostok-electra.ru': 'yellow',
    '81.pyramid.vostok-electra.ru': 'red',
    'pyramid.nesko-nv.ru': 'purple'
  });
  const DEPARTMENT_CONTAINER_CONFIG = Object.freeze({
    '6': { title: 'Ноябрьск', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в г. Ноябрьск' },
    '11': { title: 'Тюмень', host: 'pyramid.vostok-electra.ru', menuLabel: 'Тюмень' },
    '12': { title: 'Ялуторовск', host: 'pyramid.vostok-electra.ru', menuLabel: 'Ялуторовский участок' },
    '14': { title: 'Заводоуковск', host: 'pyramid.vostok-electra.ru', menuLabel: 'Заводоуковский участок' },
    '16': { title: 'Ишим', host: 'pyramid.vostok-electra.ru', menuLabel: 'г.Ишим и Ишимский район' },
    '19': { title: 'Тобольск', host: 'pyramid.vostok-electra.ru', menuLabel: 'Тобольское управление' },
    '24': { title: 'Демьянка', host: 'pyramid.vostok-electra.ru', menuLabel: 'Демьянка' },
    '26': { title: 'Тюменьремстрой', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "Тюменьремстрой"' },
    '27': { title: 'Надым', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Надымском районе' },
    '28': { title: 'Муравленко', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в городе Муравленко' },
    '29': { title: 'Салехард', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в городе Салехарде' },
    '30': { title: 'Приуральский', host: 'pyramid.vostok-electra.ru', menuLabel: 'филиал АО "ЕРИЦ ЯНАО" в Приуральском районе' },
    '31': { title: 'Пуровский', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Пуровском районе' },
    '32': { title: 'Лабытнанги', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в городе Лабытнанги' },
    '33': { title: 'Шурышкарский', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Шурышкарском районе' },
    '34': { title: 'Губкинский', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в городе Губкинский' },
    '35': { title: 'Тазовский', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Тазовском районе' },
    '36': { title: 'Газ-Сале', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Газ-Сале' },
    '37': { title: 'Харп', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Харпе' },
    '38': { title: 'Яр-Сале', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Яр-Сале' },
    '39': { title: 'Курган', host: 'kgn.pyramid.vostok-electra.ru', menuLabel: 'Курган' },
    '40': { title: 'Шадринск', host: 'kgn.pyramid.vostok-electra.ru', menuLabel: 'Шадринск' },
    '41': { title: 'РИЦ', host: 'pyramid.vostok-electra.ru', menuLabel: 'РИЦ' },
    '43': { title: 'Курган-Восточный', host: 'kgn.pyramid.vostok-electra.ru', menuLabel: 'Курган-Восточный' },
    '44': { title: 'УК Юг', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "УК "Юг"" (жил. фонд)' },
    '45': { title: 'УК Север', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "УК "Север" (жил.фонд)' },
    '46': { title: 'Уют', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "Уют" (жил.фонд)' },
    '47': { title: 'ЗапСибУК', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "ЗапСибУК"' },
    '50': { title: 'УК Запад', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО УК «Запад» (жил.фонд)' },
    '51': { title: 'ЖилсервисУют', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "ЖилсервисУют" (жилфонд)' },
    '52': { title: 'Комфортный дом', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "Комфортный дом"' },
    '53': { title: 'Шанс', host: 'pyramid.vostok-electra.ru', menuLabel: 'ТСЖ "Шанс"' },
    '54': { title: 'Утешево', host: 'pyramid.vostok-electra.ru', menuLabel: 'ТСЖ «Утешево»' },
    '55': { title: 'Тюменьремстрой 2', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "Тюменьремстрой"_2' },
    '56': { title: 'Красноселькуп', host: 'pyramid.vostok-electra.ru', menuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в Красноселькупе' },
    '57': { title: 'Гармония', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО УК "Гармония"' },
    '58': { title: 'ЖЭУ 9', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "ЖЭУ №9"' },
    '59': { title: 'Ялуторовск (СУЭНКО)', host: 'pyramid.vostok-electra.ru', menuLabel: 'Ялуторовский (СУЭНКО)' },
    '60': { title: 'Заводоуковск (СУЭНКО)', host: 'pyramid.vostok-electra.ru', menuLabel: 'Заводоуковский участок(СУЭНКО)' },
    '61': { title: 'Ишим (СУЭНКО)', host: 'pyramid.vostok-electra.ru', menuLabel: 'г.Ишим (СУЭНКО)' },
    '62': { title: 'Дударева', host: 'pyramid.vostok-electra.ru', menuLabel: 'Д. Дударева' },
    '63': { title: 'ЖСК 32', host: 'pyramid.vostok-electra.ru', menuLabel: 'ЖСК №32' },
    '64': { title: 'УК ЖКХ', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО УК "ЖКХ"' },
    '66': { title: 'Тюм. и Тюм. уч. АСРН', host: 'pyramid.vostok-electra.ru', menuLabel: 'Тюмень и Тюменский участок (АСРН)' },
    '67': { title: 'Оренбург', host: 'pyramid.vostok-electra.ru', menuLabel: 'ЭК Восток Оренбург' },
    '68': { title: 'ТЭО (ТРИЦ)', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО «Тюменское экологическое объединение» (ТРИЦ)' },
    '69': { title: 'РИФЕЙ', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "Компания «РИФЕЙ»' },
    '70': { title: 'ЮРИЦ', host: 'yuric.pyramid.vostok-electra.ru', menuLabel: 'ООО "ЮРИЦ"' },
    '71': { title: 'МКП Водоканал', host: 'kgn.pyramid.vostok-electra.ru' },
    '72': { title: 'ТЭО', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО «Тюменское экологическое объединение»' },
    '77': { title: 'Югра-Экология', host: 'yuric.pyramid.vostok-electra.ru' },
    '81': { title: 'ЧЭС', host: '81.pyramid.vostok-electra.ru', menuLabel: 'ЧЭС' },
    '82': { title: 'ТКС', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО «ТКС»' },
    '83': { title: 'Новый Уренгой', host: 'pyramid.vostok-electra.ru', menuLabel: 'ООО "Инновационные технологии" (Новый Уренгой)', testMenuLabel: 'Филиал АО "ЕРИЦ ЯНАО" в г. Новый Уренгой' },
    '84': { title: 'Фонд капит. ремонта', host: 'pyramid.vostok-electra.ru', menuLabel: 'НО "Фонд капитального ремонта МКД ТО"' },
    '86': { title: 'Объед. ЕРИЦ', host: 'pyramid.vostok-electra.ru', menuLabel: 'Объединенный ЕРИЦ' },
    '87': { title: 'Объед. РИЦ', host: 'pyramid.vostok-electra.ru', menuLabel: 'Объединенный РИЦ' },
    '88': { title: 'Объед. Восток', host: 'pyramid.vostok-electra.ru', menuLabel: 'Объединенный Восток Тюменский' },
    '89': { title: 'Объед. Курган', host: 'kgn.pyramid.vostok-electra.ru', menuLabel: 'Объединенный Курган' },
    '92': { title: 'ЗАСК', host: 'yuric.pyramid.vostok-electra.ru', menuLabel: 'ООО УК «ЗАСК»' },
    '93': { title: 'НЭСКО', host: 'pyramid.nesko-nv.ru', menuLabel: 'НЭСКО' },
    '94': { title: 'Искра', host: 'pyramid.vostok-electra.ru', menuLabel: 'МУП "Искра"' },
    '97': { title: 'Стандарт плюс', host: 'pyramid.vostok-electra.ru' }
  });
  const bases = Object.freeze({
      'kgn.pyramid.vostok-electra.ru': 'Курган',
      'pyramid.vostok-electra.ru': 'Основная',
      'yuric.pyramid.vostok-electra.ru': 'ЮРИЦ',
      '81.pyramid.vostok-electra.ru': 'ЧЭС',
      'pyramid.nesko-nv.ru': 'НЭСКО',
      'pyrtest.vostok-electra.ru': 'Тестовая'
  });

  function parseBaseUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.origin === 'https://' + url.hostname &&
        !url.username && !url.password && Object.hasOwn(bases, url.hostname) ? url : null;
    } catch {
      return null;
    }
  }

  function parseDepartmentUrl(value, depid) {
    const url = parseBaseUrl(value);
    const id = url?.pathname.match(/^\/login\/department\/(\d+)(?:\/|$)/i)?.[1];
    return id && (depid === undefined || id === depid) ? { url, depid: id } : null;
  }

  globalThis.DupDepartmentCatalog = Object.freeze({
    departments: DEPARTMENT_CONTAINER_CONFIG,
    colors: DEPARTMENT_CONTAINER_HOST_COLORS,
    bases,
    parseBaseUrl,
    parseDepartmentUrl,
    // Департаменты Основной базы, видимые в меню тестовой базы.
    testDepartmentIds: Object.freeze([
      '61', '16', '62', '24', '14', '60', '82', '72', '68', '19', '11',
      '66', '59', '12', '67', '69', '41', '83', '6', '36', '34', '32',
      '28', '29', '56', '27', '30', '31', '35', '37', '33', '38'
    ]),
    visibleOrder: Object.freeze([
      '39', '43', '40', '61', '16', '62', '24', '14', '60', '82',
      '72', '68', '19', '11', '66', '59', '12', '67', '69', '94',
      '41', '83', '6', '36', '34', '32', '28', '29', '56', '27',
      '30', '31', '35', '37', '33', '38', '70', '92', '81', '89',
      '88', '87', '86', '93'
    ])
  });
})();
