/** Telegram Dish Bot v3 — user-scoped requests and resilient callbacks. */
const BOT = Object.freeze({
  SPREADSHEET_ID: '1K8T1A6S8RFyPwLjaU614XlORxhD_GyLGcAGwVH55MDM',
  DISHES: 'Dishes',
  SETTINGS: 'Settings',
  SELECTIONS: 'WeeklySelections',
  LOG: 'DeliveryLog',
  GROUP_USER_ID: 'GROUP'
});

function setupScheduler() {
  requireProperty_('TELEGRAM_BOT_TOKEN');
  ScriptApp.getProjectTriggers()
    .filter(function(t) { return t.getHandlerFunction() === 'scheduledDispatch'; })
    .forEach(function(t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('scheduledDispatch').timeBased().everyMinutes(5).create();
}

function setTelegramWebhook() {
  const url = requireProperty_('WEB_APP_URL').trim().replace(/\/$/, '');
  const secret = requireProperty_('WEBHOOK_SECRET').trim();
  if (!url.endsWith('/exec')) throw new Error('WEB_APP_URL must end with /exec');
  telegramCall_('setWebhook', {
    url: url + '?secret=' + encodeURIComponent(secret),
    allowed_updates: JSON.stringify(['message', 'callback_query']),
    drop_pending_updates: true
  });
}

function inspectTelegramWebhook() {
  console.log(JSON.stringify(telegramCall_('getWebhookInfo', {}), null, 2));
}

function sendTestMessage() {
  sendMessage_('✅ Kết nối Telegram thành công.');
}

function scheduledDispatch() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return;
  try {
    const settings = getSettings_();
    const now = new Date();
    const day = Utilities.formatDate(now, settings.timezone, 'EEE').toUpperCase();
    const time = Utilities.formatDate(now, settings.timezone, 'HH:mm');
    const date = Utilities.formatDate(now, settings.timezone, 'yyyy-MM-dd');
    if (settings.delivery_weekdays.split(',').map(function(x) { return x.trim(); }).indexOf(day) < 0) return;
    if (time < settings.delivery_time || hasAutoForDate_(date)) return;
    createDishRequest_({
      userId: BOT.GROUP_USER_ID,
      userName: 'Cả nhóm',
      selectionType: 'AUTO',
      parentRequestId: ''
    });
  } catch (error) {
    log_('AUTO_ERROR', '', '', '', '', 'ERROR', error.stack || error.message);
    throw error;
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  try {
    if (!e || !e.parameter || e.parameter.secret !== requireProperty_('WEBHOOK_SECRET')) {
      return response_('unauthorized');
    }
    const update = JSON.parse(e.postData.contents);
    if (update.callback_query) return handleCallback_(update);
    if (update.message) return handleMessage_(update);
    return response_('ignored');
  } catch (error) {
    log_('WEBHOOK_ERROR', '', '', '', '', 'ERROR', error.stack || error.message);
    return response_('error');
  }
}

function handleMessage_(update) {
  const settings = getSettings_();
  const message = update.message;
  if (!isConfiguredTopic_(message, settings) || !message.text) return response_('ignored');
  if (isProcessed_(update.update_id)) return response_('duplicate');

  const firstToken = message.text.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
  const normalizedText = message.text.trim().toLowerCase();
  const isDish = firstToken === '/dish' || normalizedText === 'gửi món ngay';
  if (!isDish) return response_('ignored');

  const user = telegramUser_(message.from);
  log_('DISH_REQUEST_RECEIVED', '', update.update_id, message.message_id, 200, 'RECEIVED', String(user.id));
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    sendMessage_('⏳ ' + userMention_(user) + ', bot đang xử lý yêu cầu khác. Vui lòng thử lại /dish.');
    return response_('busy');
  }
  try {
    const previous = latestOpenRequest_(user.id);
    const result = createDishRequest_({
      userId: user.id,
      userName: user.name,
      selectionType: previous ? 'RESELECT' : 'DISH',
      parentRequestId: previous ? previous.request_id : '',
      updateId: update.update_id
    });
    if (result.sent && previous) {
      setSelectionStatus_(previous.rowNumber, 'REPLACED');
      removeButtons_(message.chat.id, previous.telegram_message_id);
    }
  } catch (error) {
    log_('DISH_REQUEST_ERROR', '', update.update_id, message.message_id, error.httpStatus || '', 'ERROR', error.message);
    sendMessage_('⚠️ ' + userMention_(user) + ', chưa thể gửi món lúc này. Vui lòng thử lại /dish.');
  } finally {
    lock.releaseLock();
  }
  return response_('ok');
}

function handleCallback_(update) {
  const callback = update.callback_query;
  const message = callback.message;
  const settings = getSettings_();
  if (!message || !isConfiguredTopic_(message, settings)) return response_('ignored');

  const parts = String(callback.data || '').split('|');
  const action = parts[0];
  const requestId = parts[1] || '';
  const ownerToken = parts[2] || '';
  const user = telegramUser_(callback.from);

  if ((action !== 'a' && action !== 'n') || !requestId) {
    safeAnswerCallback_(callback.id, 'Nút không hợp lệ.');
    return response_('invalid callback');
  }
  if (ownerToken !== 'G' && ownerToken !== String(user.id)) {
    safeAnswerCallback_(callback.id, 'Món này được gửi cho người khác. Dùng /dish để lấy món của bạn.');
    return response_('wrong owner');
  }

  // ACK before Sheet operations. Expired callback IDs are ignored, not retried.
  safeAnswerCallback_(callback.id, action === 'a' ? '✅ Đang xác nhận…' : '🔄 Đang chọn món khác…');
  if (isProcessed_(update.update_id)) return response_('duplicate');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return response_('busy');
  try {
    const selection = getSelectionByRequestId_(requestId);
    if (!selection || String(selection.status) !== 'SENT') return response_('already handled');

    if (String(selection.requested_by_user_id) === BOT.GROUP_USER_ID) {
      if (action === 'a') {
        appendPersonalAcceptance_(selection, user, update.update_id);
        sendMessage_('✅ ' + userMention_(user) + ' đã chọn <b>' + html_(selection.dish_name) + '</b>.');
      } else {
        createDishRequest_({
          userId: user.id, userName: user.name, selectionType: 'RESELECT',
          parentRequestId: requestId, updateId: update.update_id
        });
      }
      // Group suggestion remains available to other members.
      return response_('group handled');
    }

    if (String(selection.requested_by_user_id) !== String(user.id)) return response_('wrong owner');
    if (action === 'a') {
      setSelectionStatus_(selection.rowNumber, 'ACCEPTED');
      removeButtons_(message.chat.id, message.message_id);
      log_('ACCEPT', selection.dish_id, update.update_id, message.message_id, 200, 'OK', String(user.id));
      sendMessage_('✅ ' + userMention_(user) + ' đã chọn <b>' + html_(selection.dish_name) + '</b>.');
    } else {
      const result = createDishRequest_({
        userId: user.id, userName: user.name, selectionType: 'RESELECT',
        parentRequestId: requestId, updateId: update.update_id
      });
      if (result.sent) {
        setSelectionStatus_(selection.rowNumber, 'REPLACED');
        removeButtons_(message.chat.id, message.message_id);
      }
    }
  } finally {
    lock.releaseLock();
  }
  return response_('ok');
}

function createDishRequest_(context) {
  const settings = getSettings_();
  const now = new Date();
  const date = Utilities.formatDate(now, settings.timezone, 'yyyy-MM-dd');
  const weekStart = monday_(now, settings.timezone);
  const dishes = eligibleDishes_(weekStart, context.userId);
  if (!dishes.length) {
    sendMessage_('ℹ️ ' + recipientLabel_(context.userId, context.userName) + ': không còn món chưa dùng trong tuần này.');
    log_('NO_DISH', '', context.updateId || '', '', 200, 'OK', String(context.userId));
    return {sent: false};
  }

  const dish = dishes[Math.floor(Math.random() * dishes.length)];
  const requestId = shortId_();
  const ownerToken = String(context.userId) === BOT.GROUP_USER_ID ? 'G' : String(context.userId);
  const sent = sendMessage_(formatDish_(dish, context.userId, context.userName), keyboard_(requestId, ownerToken));
  appendSelection_([
    weekStart, date, dish.dish_id, dish.dish_name, context.selectionType,
    context.userId, context.userName,
    Utilities.formatDate(now, settings.timezone, "yyyy-MM-dd'T'HH:mm:ss"),
    sent.result.message_id, 'SENT', requestId, context.parentRequestId || ''
  ]);
  log_(context.selectionType, dish.dish_id, context.updateId || '', sent.result.message_id, sent.httpStatus, 'OK', String(context.userId));
  return {sent: true, requestId: requestId, dish: dish};
}

function eligibleDishes_(weekStart, userId) {
  const dishes = rows_(sheet_(BOT.DISHES));
  const used = new Set(rows_(sheet_(BOT.SELECTIONS))
    .filter(function(r) {
      return dateText_(r.week_start) === weekStart &&
        String(r.requested_by_user_id) === String(userId) && r.dish_id;
    })
    .map(function(r) { return String(r.dish_id); }));
  return dishes.filter(function(d) {
    return d.dish_id && d.dish_name && truthy_(d.active) && !used.has(String(d.dish_id));
  });
}

function appendPersonalAcceptance_(groupSelection, user, updateId) {
  const settings = getSettings_();
  const now = new Date();
  appendSelection_([
    monday_(now, settings.timezone), Utilities.formatDate(now, settings.timezone, 'yyyy-MM-dd'),
    groupSelection.dish_id, groupSelection.dish_name, 'GROUP_ACCEPT', user.id, user.name,
    Utilities.formatDate(now, settings.timezone, "yyyy-MM-dd'T'HH:mm:ss"),
    groupSelection.telegram_message_id, 'ACCEPTED', shortId_(), groupSelection.request_id
  ]);
  log_('GROUP_ACCEPT', groupSelection.dish_id, updateId, groupSelection.telegram_message_id, 200, 'OK', String(user.id));
}

function latestOpenRequest_(userId) {
  const all = rowsWithNumbers_(sheet_(BOT.SELECTIONS));
  for (let i = all.length - 1; i >= 0; i--) {
    if (String(all[i].requested_by_user_id) === String(userId) && String(all[i].status) === 'SENT') {
      return all[i];
    }
  }
  return null;
}

function getSelectionByRequestId_(requestId) {
  const all = rowsWithNumbers_(sheet_(BOT.SELECTIONS));
  for (let i = all.length - 1; i >= 0; i--) {
    if (String(all[i].request_id) === String(requestId)) return all[i];
  }
  return null;
}

function hasAutoForDate_(date) {
  return rows_(sheet_(BOT.SELECTIONS)).some(function(r) {
    return dateText_(r.selection_date) === date && String(r.selection_type) === 'AUTO';
  });
}

function setSelectionStatus_(rowNumber, status) {
  sheet_(BOT.SELECTIONS).getRange(rowNumber, 10).setValue(status);
}

function appendSelection_(values) {
  sheet_(BOT.SELECTIONS).appendRow(values);
}

function isProcessed_(updateId) {
  if (updateId === '' || updateId === null || updateId === undefined) return false;
  const key = 'update_' + updateId;
  const cache = CacheService.getScriptCache();
  if (cache.get(key)) return true;
  const found = rows_(sheet_(BOT.LOG)).some(function(r) {
    return String(r.telegram_update_id) === String(updateId) && String(r.status) === 'OK';
  });
  if (found) cache.put(key, '1', 21600);
  return found;
}

function log_(eventType, dishId, updateId, messageId, httpStatus, status, details) {
  try {
    const timezone = getSettings_().timezone;
    sheet_(BOT.LOG).appendRow([
      Utilities.getUuid(), eventType,
      Utilities.formatDate(new Date(), timezone, "yyyy-MM-dd'T'HH:mm:ss"),
      dishId, updateId, messageId, httpStatus, status, details
    ]);
    if (updateId && status === 'OK') CacheService.getScriptCache().put('update_' + updateId, '1', 21600);
  } catch (error) {
    console.error('Logging failed: ' + error.message);
  }
}

function keyboard_(requestId, ownerToken) {
  return {inline_keyboard: [[
    {text: '✅ Ăn món này', callback_data: 'a|' + requestId + '|' + ownerToken},
    {text: '🔄 Món khác', callback_data: 'n|' + requestId + '|' + ownerToken}
  ]]};
}

function formatDish_(dish, userId, userName) {
  return [
    '👤 Dành cho: ' + recipientLabel_(userId, userName),
    '',
    '🍽 <b>' + html_(dish.dish_name) + '</b>',
    '📍 ' + html_(dish.location),
    '💰 ' + html_(dish.price)
  ].join('\n');
}

function recipientLabel_(userId, userName) {
  if (String(userId) === BOT.GROUP_USER_ID) return '<b>Cả nhóm</b>';
  return '<a href="tg://user?id=' + encodeURIComponent(String(userId)) + '">' + html_(userName || userId) + '</a>';
}

function userMention_(user) {
  return recipientLabel_(user.id, user.name);
}

function sendMessage_(text, markup) {
  const settings = getSettings_();
  const payload = {
    chat_id: settings.chat_id,
    message_thread_id: Number(settings.message_thread_id),
    text: text,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (markup) payload.reply_markup = markup;
  return telegramCall_('sendMessage', payload);
}

function removeButtons_(chatId, messageId) {
  try {
    telegramCall_('editMessageReplyMarkup', {
      chat_id: chatId, message_id: messageId, reply_markup: {inline_keyboard: []}
    });
  } catch (error) {
    console.warn('Could not remove buttons: ' + error.message);
  }
}

function safeAnswerCallback_(callbackId, text) {
  try {
    telegramCall_('answerCallbackQuery', {
      callback_query_id: callbackId, text: text, show_alert: false
    }, {attempts: 1});
  } catch (error) {
    console.warn('Ignoring expired callback: ' + error.message);
  }
}

function telegramCall_(method, payload, options) {
  const attempts = options && options.attempts ? options.attempts : 3;
  const url = 'https://api.telegram.org/bot' + requireProperty_('TELEGRAM_BOT_TOKEN') + '/' + method;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const response = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json',
      payload: JSON.stringify(payload), muteHttpExceptions: true
    });
    const status = response.getResponseCode();
    let body;
    try { body = JSON.parse(response.getContentText()); }
    catch (_) { body = {ok: false, description: response.getContentText()}; }
    if (status >= 200 && status < 300 && body.ok) {
      body.httpStatus = status;
      return body;
    }
    lastError = new Error('Telegram ' + method + ' failed (' + status + '): ' + (body.description || 'unknown error'));
    lastError.httpStatus = status;
    if (status !== 429 && status < 500) break;
    Utilities.sleep(attempt * 700);
  }
  throw lastError;
}

function getSettings_() {
  const result = {};
  rows_(sheet_(BOT.SETTINGS)).forEach(function(r) {
    if (r.key) result[String(r.key)] = String(r.value);
  });
  ['chat_id', 'message_thread_id', 'timezone', 'delivery_time', 'delivery_weekdays']
    .forEach(function(key) { if (!result[key]) throw new Error('Missing setting: ' + key); });
  return result;
}

function rows_(sheet) {
  return rowsWithNumbers_(sheet).map(function(r) {
    const copy = {};
    Object.keys(r).forEach(function(k) { if (k !== 'rowNumber') copy[k] = r[k]; });
    return copy;
  });
}

function rowsWithNumbers_(sheet) {
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(function(v) { return String(v).trim(); });
  return values.slice(1).map(function(row, index) {
    const item = {rowNumber: index + 2};
    headers.forEach(function(h, col) { item[h] = row[col]; });
    return item;
  }).filter(function(item) {
    return headers.some(function(h) { return item[h] !== ''; });
  });
}

function isConfiguredTopic_(message, settings) {
  return String(message.chat.id) === String(settings.chat_id) &&
    Number(message.message_thread_id || 0) === Number(settings.message_thread_id);
}

function telegramUser_(from) {
  const name = from.username ? '@' + from.username :
    [from.first_name || '', from.last_name || ''].join(' ').trim();
  return {id: String(from.id), name: name || String(from.id)};
}

function monday_(date, timezone) {
  const local = Utilities.formatDate(date, timezone, 'yyyy-MM-dd');
  const day = Utilities.formatDate(date, timezone, 'EEE').toUpperCase();
  const index = ['SUN','MON','TUE','WED','THU','FRI','SAT'].indexOf(day);
  const utc = new Date(local + 'T12:00:00Z');
  utc.setUTCDate(utc.getUTCDate() - ((index + 6) % 7));
  return Utilities.formatDate(utc, 'UTC', 'yyyy-MM-dd');
}

function dateText_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, getSettings_().timezone, 'yyyy-MM-dd');
  return String(value || '');
}

function shortId_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 12);
}

function truthy_(value) {
  return value === true || String(value).toLowerCase() === 'true' || String(value) === '1';
}

function html_(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sheet_(name) {
  const sheet = SpreadsheetApp.openById(BOT.SPREADSHEET_ID).getSheetByName(name);
  if (!sheet) throw new Error('Missing sheet: ' + name);
  return sheet;
}

function requireProperty_(name) {
  const value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) throw new Error('Missing Script Property: ' + name);
  return value;
}

function response_(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.TEXT);
}
