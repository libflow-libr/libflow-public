export class LibraryError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}
const activeReservation = "status IN ('waiting', 'ready_for_pickup')";
const dayNames = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
export function localDate(instant, timeZone = 'Europe/Kyiv') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(instant);
  const get = type => parts.find(p => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export function addDays(date, days) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function dateTimeInZone(date, time, timeZone) {
  const intended = Date.parse(`${date}T${time}:00Z`);
  let candidate = intended;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  for (let i = 0; i < 4; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(candidate)).map(p => [p.type, p.value]));
    const observed = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
    const difference = intended - observed;
    candidate += difference;
    if (difference === 0) return new Date(candidate).toISOString();
  }
  throw new LibraryError('Не вдалося визначити час закриття для цього часового поясу.');
}
export function pickupDeadline(instant, settings) {
  let date = localDate(instant, settings.timeZone);
  let counted = 0;
  for (let i = 0; i < 370; i++) {
    date = addDays(date, 1);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (settings.weekdays.includes(weekday) && !settings.closedDates.includes(date)) counted++;
    if (counted === 3) return dateTimeInZone(date, settings.weeklyHours?.[weekday]?.at(-1)?.end ?? settings.closeTime, settings.timeZone);
  }
  throw new LibraryError('Перевірте робочий графік: неможливо визначити три робочі дні.');
}
export class Library {
  constructor(db, clock = () => new Date()) {
    this.db = db;
    this.clock = clock;
  }
  async initialize({
    seed = false
  } = {}) {
    if (!(await this.one('SELECT id FROM settings'))) {
      await this.transaction(async () => {
        if (seed) await this.seed();else await this.run('INSERT INTO settings VALUES(1,?)', JSON.stringify({
          weekdays: [],
          closeTime: '18:00',
          closedDates: [],
          timeZone: 'Europe/Kyiv',
          demoNow: null
        }));
      });
    }
    await this.transaction(async () => await this.assignCodes());
    if(seed) await this.db.resetSequences();
  }
  async ensureBookCode(bookId) {
    const book = await this.one('SELECT code FROM books WHERE id=?', bookId);
    if (book.code) return book.code;
    let n = bookId - 1,
      code = '';
    do {
      code = String.fromCharCode(65 + n % 26) + code;
      n = Math.floor(n / 26);
    } while (n > 0);
    code = code.padStart(4, 'A');
    await this.run('UPDATE books SET code=? WHERE id=?', code, bookId);
    return code;
  }
  async assignCodes() {
    for (const book of await this.all(`SELECT id FROM books b WHERE code IS NULL
      OR EXISTS(SELECT 1 FROM copies c WHERE c.book_id=b.id AND c.number IS NULL) ORDER BY id`)) {
      const code = await this.ensureBookCode(book.id);
      let number = (await this.one('SELECT COALESCE(MAX(number),0) AS n FROM copies WHERE book_id=?', book.id)).n;
      for (const copy of await this.all('SELECT * FROM copies WHERE book_id=? AND number IS NULL ORDER BY id', book.id)) {
        number++;
        await this.run('UPDATE copies SET number=?,legacy_inventory=inventory,inventory=? WHERE id=?', number, `${code}-${String(number).padStart(3, '0')}`, copy.id);
      }
    }
  }
  async one(sql, ...params) {
    return await this.db.one(sql, ...params);
  }
  async all(sql, ...params) {
    return await this.db.all(sql, ...params);
  }
  async run(sql, ...params) {
    return await this.db.run(sql, ...params);
  }
  async settings() {
    return JSON.parse((await this.one('SELECT value FROM settings WHERE id=1')).value);
  }
  async now() {
    return new Date((await this.settings()).demoNow ?? this.clock().toISOString());
  }
  async today() {
    return localDate(await this.now(), (await this.settings()).timeZone);
  }
  async transaction(fn) {
    return await this.db.transaction(fn);
  }
  async seed() {
    // Видимий редагований тестовий графік, а не прихована політика бібліотеки.
    await this.run('INSERT INTO settings VALUES (1, ?)', JSON.stringify({
      weekdays: [1, 2, 3, 4, 5],
      closeTime: '18:00',
      closedDates: [],
      timeZone: 'Europe/Kyiv',
      demoNow: null
    }));
    for (const row of [[1, 'Анна', 'reader'], [2, 'Данило', 'reader'], [3, 'Софія', 'reader'], [4, 'Тарас', 'reader'], [99, 'Олена · бібліотекар', 'librarian']]) await this.run('INSERT INTO users VALUES (?, ?, ?)', ...row);
    const books = [[1, 'Чистий код', 'Роберт Мартін', '9780132350884', 'Програмування', '#cdd8c5'], [2, 'Кобзар', 'Тарас Шевченко', '9789660101360', 'Українська література', '#ecd9bc'], [3, 'Лісова пісня', 'Леся Українка', '9789661037101', 'Українська література', '#c7d9d3'], [4, 'Вступ до алгоритмів', 'Томас Кормен', '9780262046305', 'Програмування', '#d5d0e5'], [5, 'Захар Беркут', 'Іван Франко', '9789660393918', 'Українська література', '#e4c6ba'], [6, 'Місто', 'Валер’ян Підмогильний', '9786178024417', 'Українська література', '#c9d5e2']];
    for (const book of books) await this.run('INSERT INTO books(id,title,author,isbn,category,color) VALUES (?, ?, ?, ?, ?, ?)', ...book);
    for (let id = 1; id <= 6; id++) await this.run('INSERT INTO copies(id,book_id,inventory) VALUES (?, ?, ?)', id, id, `LF-${String(id).padStart(3, '0')}`);
    await this.run('INSERT INTO copies(id,book_id,inventory) VALUES (7, 2, ?)', 'LF-007');
    await this.assignCodes();
    await this.run('INSERT INTO loans (user_id,copy_id,issued_at,due_date) VALUES (2,1,?,?)', (await this.now()).toISOString(), addDays(await this.today(), 14));
    await this.notify(1, 'Вітаємо в LibFlow! Оберіть книгу в каталозі. Для перевірки черги забронюйте «Чистий код»: він зараз у Данила.');
  }
  async notify(userId, message, emailEvent=null) {
    await this.run('INSERT INTO notifications (user_id,message,created_at) VALUES (?,?,?)', userId, message, (await this.now()).toISOString());
    if(emailEvent&&this.mail)await this.mail.enqueueNotice(userId,emailEvent);
    await this.db.changed();
  }
  async requireUser(id) {
    const user = await this.one('SELECT * FROM users WHERE id=?', Number(id));
    if (!user) throw new LibraryError('Увійдіть до облікового запису.', 401);
    return user;
  }
  requireLibrarian(user) {
    if (user.role !== 'librarian') throw new LibraryError('Ця дія доступна бібліотекарю.', 403);
  }
  async availableCopy(bookId) {
    return await this.one(`SELECT c.* FROM copies c WHERE c.book_id=? AND NOT EXISTS (SELECT 1 FROM withdrawals w WHERE w.copy_id=c.id) AND NOT EXISTS (SELECT 1 FROM loans l WHERE l.copy_id=c.id AND l.returned_at IS NULL) AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.copy_id=c.id AND r.status='ready_for_pickup') ORDER BY c.id LIMIT 1`, bookId);
  }
  async reconcile() {
    const now = (await this.now()).toISOString();
    for (const reservation of await this.all("SELECT * FROM reservations WHERE status='ready_for_pickup' AND deadline<=? ORDER BY id", now)) {
      await this.run("UPDATE reservations SET status='expired' WHERE id=?", reservation.id);
      await this.notify(reservation.user_id, 'Строк отримання бронювання завершився. Примірник передано далі за чергою.');
    }
    for (const book of await this.all("SELECT * FROM books WHERE id IN (SELECT book_id FROM reservations WHERE status='waiting') ORDER BY id")) {
      let copy;
      while (copy = await this.availableCopy(book.id)) {
        const next = await this.one("SELECT * FROM reservations WHERE book_id=? AND status='waiting' ORDER BY created_at,id LIMIT 1", book.id);
        if (!next) break;
        const deadline = pickupDeadline(await this.now(), await this.settings());
        await this.run("UPDATE reservations SET status='ready_for_pickup',copy_id=?,ready_at=?,deadline=? WHERE id=?", copy.id, now, deadline, next.id);
        await this.notify(next.user_id, `«${book.title}» готова до отримання. Строк: ${new Intl.DateTimeFormat('uk-UA', {
          timeZone: (await this.settings()).timeZone,
          dateStyle: 'short',
          timeStyle: 'short'
        }).format(new Date(deadline))}.`,{type:'ready',id:next.id,readyAt:now,copyId:copy.id});
      }
    }
  }
  async refresh() {
    return await this.transaction(async () => {
      const before = await this.db.revision();
      await this.reconcile();
      return before !== (await this.db.revision());
    });
  }
  async renewalReason(loan) {
    if (loan.returned_at) return 'Книгу вже повернуто.';
    if (await this.one('SELECT id FROM renewals WHERE loan_id=?', loan.id)) return 'Ця видача вже продовжувалася. Повторне продовження заборонене навіть нового місяця.';
    if (await this.hasOverdue(loan.user_id)) return 'Є прострочена книга. Спочатку поверніть її до бібліотеки.';
    if (await this.one("SELECT id FROM reservations WHERE book_id=? AND status='waiting'", loan.book_id)) return 'На цю книгу є черга.';
    if (await this.one('SELECT id FROM renewals WHERE user_id=? AND month=?', loan.user_id, (await this.today()).slice(0, 7))) return 'Цього календарного місяця ви вже використали продовження.';
    return null;
  }
  async hasOverdue(userId) {
    return !!(await this.one('SELECT id FROM loans WHERE user_id=? AND returned_at IS NULL AND due_date<?', userId, await this.today()));
  }
  async act(actorId, action, payload = {}) {
    return await this.transaction(async () => {
      await this.refresh();
      const actor = await this.requireUser(actorId);
      let message = 'Зміни збережено.';
      const bookId = Number(payload.bookId);
      if (action === 'reserve') {
        if (actor.role !== 'reader') throw new LibraryError('Для бронювання оберіть читача.', 403);
        if(!(await this.settings()).weekdays.length)throw new LibraryError('Бібліотека ще не налаштувала робочий календар.',409);
        if (await this.hasOverdue(actor.id)) throw new LibraryError('Є прострочена книга. Спочатку поверніть її до бібліотеки.');
        if (!(await this.one('SELECT id FROM books WHERE id=?', bookId))) throw new LibraryError('Книгу не знайдено.', 404);
        if (await this.one(`SELECT id FROM reservations WHERE user_id=? AND ${activeReservation}`, actor.id)) throw new LibraryError('Можна мати лише одне активне бронювання, включно з чергою.');
        if (await this.one('SELECT l.id FROM loans l JOIN copies c ON c.id=l.copy_id WHERE l.user_id=? AND c.book_id=? AND l.returned_at IS NULL', actor.id, bookId)) throw new LibraryError('Ця книга вже у вас на руках.');
        await this.run("INSERT INTO reservations (user_id,book_id,status,created_at) VALUES (?,?,'waiting',?)", actor.id, bookId, (await this.now()).toISOString());
        message = 'Бронювання створено. Статус оновлено автоматично.';
      } else if (action === 'cancel') {
        const reservation = await this.one(`SELECT * FROM reservations WHERE id=? AND ${activeReservation}`, Number(payload.reservationId));
        if (!reservation) throw new LibraryError('Активне бронювання не знайдено.', 404);
        if (actor.role !== 'librarian' && reservation.user_id !== actor.id) throw new LibraryError('Це бронювання іншого читача.', 403);
        const reason = actor.role === 'librarian' ? String(payload.reason ?? '').trim() : 'Скасовано читачем';
        if (!reason) throw new LibraryError('Зазначте причину скасування.', 400);
        await this.run("UPDATE reservations SET status='cancelled',reason=? WHERE id=?", reason, reservation.id);
        await this.notify(reservation.user_id, `Бронювання скасовано: ${reason}.`);
        message = 'Бронювання скасовано. Чергу перераховано.';
      } else if (action === 'issue') {
        this.requireLibrarian(actor);
        const reader = await this.requireUser(payload.readerId);
        if (reader.role !== 'reader') throw new LibraryError('Оберіть читача.', 400);
        if (await this.hasOverdue(reader.id)) throw new LibraryError('У читача є прострочена книга. Спочатку оформіть її повернення.');
        const days = Number(payload.days ?? 14);
        if (!Number.isSafeInteger(days) || days < 1 || days > 3650) throw new LibraryError('Вкажіть коректну кількість днів.', 400);
        if (days > 14 && payload.approved !== true) throw new LibraryError('Строк понад 14 днів має погодити бібліотекар.');
        if ((await this.one('SELECT COUNT(*) AS n FROM loans WHERE user_id=? AND returned_at IS NULL', reader.id)).n >= 2) throw new LibraryError('У читача вже є 2 книги. Спочатку оформіть повернення.');
        const hold = await this.one("SELECT * FROM reservations WHERE user_id=? AND book_id=? AND status='ready_for_pickup'", reader.id, bookId);
        const copy = payload.copyId ? await this.one(`SELECT c.* FROM copies c WHERE c.id=? AND c.book_id=? AND NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.copy_id=c.id) AND NOT EXISTS(SELECT 1 FROM loans l WHERE l.copy_id=c.id AND l.returned_at IS NULL) AND NOT EXISTS(SELECT 1 FROM reservations r WHERE r.copy_id=c.id AND r.status='ready_for_pickup' AND r.user_id<>?)`, Number(payload.copyId), bookId, reader.id) : hold ? await this.one('SELECT * FROM copies WHERE id=?', hold.copy_id) : await this.availableCopy(bookId);
        if (hold && copy && copy.id !== hold.copy_id) throw new LibraryError('Оберіть примірник, призначений цьому читачеві.');
        if (!copy) throw new LibraryError('Немає доступного примірника. Зарезервовану книгу може отримати лише власник резерву.');
        if (hold) await this.run("UPDATE reservations SET status='fulfilled' WHERE id=?", hold.id);
        const dueDate=addDays(await this.today(),days);
        const issued=await this.run('INSERT INTO loans (user_id,copy_id,issued_at,due_date,approved_long,requested_days,approved_days,approved_by) VALUES (?,?,?,?,?,?,?,?)', reader.id, copy.id, (await this.now()).toISOString(), dueDate, days > 14 ? 1 : 0, days, days, actor.id);
        await this.notify(reader.id, `Вам видано «${(await this.one('SELECT title FROM books WHERE id=?', bookId)).title}» на ${days} днів. Повернути до ${dueDate}.`,{type:'issued',id:issued.lastInsertRowid,dueDate});
        message = 'Видачу оформлено.';
      } else if (action === 'return' || action === 'renew') {
        const loan = await this.one('SELECT l.*,c.book_id,b.title FROM loans l JOIN copies c ON c.id=l.copy_id JOIN books b ON b.id=c.book_id WHERE l.id=?', Number(payload.loanId));
        if (!loan || loan.returned_at) throw new LibraryError('Активну видачу не знайдено.', 404);
        if (action === 'return') {
          this.requireLibrarian(actor);
          await this.run('UPDATE loans SET returned_at=? WHERE id=?', (await this.now()).toISOString(), loan.id);
          await this.notify(loan.user_id, `Повернення «${loan.title}» оформлено.`,{type:'returned',id:loan.id});
          message = 'Книгу повернуто. Примірник автоматично розподілено за чергою.';
        } else {
          if (loan.user_id !== actor.id || actor.role !== 'reader') throw new LibraryError('Можна продовжити лише власну видачу.', 403);
          const reason = await this.renewalReason(loan);
          if (reason) throw new LibraryError(reason);
          await this.run('INSERT INTO renewals (loan_id,user_id,month,created_at) VALUES (?,?,?,?)', loan.id, actor.id, (await this.today()).slice(0, 7), (await this.now()).toISOString());
          const dueDate=addDays(loan.due_date,7);
          await this.run('UPDATE loans SET due_date=? WHERE id=?', dueDate, loan.id);
          await this.notify(actor.id, `Строк повернення «${loan.title}» продовжено на 7 днів. Повернути до ${dueDate}.`,{type:'renewed',id:loan.id,dueDate});
          message = 'Строк автоматично продовжено на 7 днів.';
        }
      } else if (action === 'settings') {
        this.requireLibrarian(actor);
        const weekdays = payload.weekdays;
        if (!Array.isArray(weekdays) || !weekdays.length || weekdays.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new LibraryError('Оберіть хоча б один робочий день.', 400);
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(payload.closeTime ?? '')) throw new LibraryError('Некоректний час закриття.', 400);
        const closedDates = String(payload.closedDates ?? '').split(/[\s,]+/).filter(Boolean);
        if (closedDates.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)) throw new LibraryError('Винятки задаються датами РРРР-ММ-ДД.', 400);
        const timeZone = payload.timeZone ?? (await this.settings()).timeZone;
        try {
          new Intl.DateTimeFormat('uk-UA', {
            timeZone
          }).format(await this.now());
        } catch {
          throw new LibraryError('Некоректний часовий пояс.', 400);
        }
        let weeklyHours = (await this.settings()).weeklyHours;
        if (payload.weeklyHours !== undefined) {
          if(!payload.weeklyHours||typeof payload.weeklyHours!=='object'||Array.isArray(payload.weeklyHours))throw new LibraryError('Некоректний тижневий графік.',400);
          weeklyHours = {};
          const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
          for (const day of weekdays) {
            const intervals = payload.weeklyHours[day];
            if (!Array.isArray(intervals) || !intervals.length || intervals.length > 4) throw new LibraryError('Для робочого дня задайте від 1 до 4 інтервалів.', 400);
            if(intervals.some(v=>!v||typeof v.start!=='string'||typeof v.end!=='string'))throw new LibraryError('Некоректні робочі інтервали.',400);
            const ordered = intervals.map(v => ({
              start: String(v.start),
              end: String(v.end)
            })).sort((a, b) => a.start.localeCompare(b.start));
            if (ordered.some((v, i) => !timePattern.test(v.start) || !timePattern.test(v.end) || v.start >= v.end || i > 0 && v.start < ordered[i - 1].end)) throw new LibraryError('Години роботи не повинні перетинатися; закриття має бути після відкриття.', 400);
            weeklyHours[day] = ordered;
          }
        }
        const previous = await this.settings();
        const settings = {
          ...previous,
          weekdays: [...new Set(weekdays)],
          closeTime: payload.closeTime,
          closedDates,
          timeZone,
          weeklyHours
        };
        const addedClosures = closedDates.filter(d => !previous.closedDates.includes(d));
        for (const reservation of await this.all("SELECT * FROM reservations WHERE status='ready_for_pickup'")) {
          const readyDate = localDate(new Date(reservation.ready_at), previous.timeZone);
          const oldDeadline = localDate(new Date(reservation.deadline), previous.timeZone);
          const count = addedClosures.filter(d => d > readyDate && d <= oldDeadline && previous.weekdays.includes(new Date(`${d}T12:00:00Z`).getUTCDay())).length;
          if (!count) continue;
          let next = oldDeadline;
          for (let n = 0; n < count; n++) {
            let found = false;
            for (let i = 0; i < 370; i++) {
              next = addDays(next, 1);
              const weekday = new Date(`${next}T12:00:00Z`).getUTCDay();
              if (settings.weekdays.includes(weekday) && !settings.closedDates.includes(next)) {
                found = true;
                break;
              }
            }
            if (!found) throw new LibraryError('Неможливо визначити новий строк отримання.');
          }
          const weekday = new Date(`${next}T12:00:00Z`).getUTCDay();
          const deadline = dateTimeInZone(next, settings.weeklyHours?.[weekday]?.at(-1)?.end ?? settings.closeTime, settings.timeZone);
          if (deadline > reservation.deadline) {
            await this.run('UPDATE reservations SET deadline=? WHERE id=?', deadline, reservation.id);
            await this.notify(reservation.user_id, `Через закриття бібліотеки строк отримання бронювання подовжено до ${new Intl.DateTimeFormat('uk-UA', {
              timeZone: settings.timeZone,
              dateStyle: 'short',
              timeStyle: 'short'
            }).format(new Date(deadline))}.`);
          }
        }
        await this.run('UPDATE settings SET value=? WHERE id=1', JSON.stringify(settings));
        message = 'Графік збережено. Строки отримання оновлено за потреби.';
      } else if (action === 'advance') {
        this.requireLibrarian(actor);
        const days = Number(payload.days);
        if (![1, 31].includes(days)) throw new LibraryError('Дозволено +1 або +31 тестовий день.', 400);
        await this.run('UPDATE settings SET value=? WHERE id=1', JSON.stringify({
          ...(await this.settings()),
          demoNow: new Date((await this.now()).getTime() + days * 86400000).toISOString()
        }));
        message = `Демонстраційний час переміщено на ${days} дн. Чергу перевірено.`;
      } else if (action === 'reset') {
        this.requireLibrarian(actor);
        await this.onResetBefore?.();
        for (const table of ['withdrawals', 'notifications', 'renewals', 'reservations', 'loans', 'copies', 'books', 'users', 'settings']) await this.db.exec(`DELETE FROM ${table}`);
        await this.seed();
        await this.onResetAfter?.();
        message = 'Тестові дані відновлено.';
      } else throw new LibraryError('Невідома дія.', 400);
      await this.reconcile();
      await this.auditAction?.(actor, action, payload);
      return message;
    });
  }
  async state(actorId,bookIds=null,catalogBooks) {
    const actor = Number(actorId) === 0 ? {
      id: 0,
      name: 'Гість',
      role: 'guest'
    } : await this.requireUser(actorId);
    const librarian = actor.role === 'librarian';
    const loans = await this.all(`SELECT l.*,b.id AS book_id,b.title,u.name AS reader_name,c.inventory FROM loans l JOIN copies c ON c.id=l.copy_id JOIN books b ON b.id=c.book_id JOIN users u ON u.id=l.user_id ${librarian ? '' : 'WHERE l.user_id=?'} ORDER BY l.id DESC`, ...(librarian ? [] : [actor.id]));
    for (const loan of loans) {
      loan.renewalReason = await this.renewalReason(loan);
      loan.overdue = !loan.returned_at && loan.due_date < (await this.today());
    }
    const reservations = await this.all(`SELECT r.*,b.title,u.name AS reader_name FROM reservations r JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.user_id WHERE ${librarian ? '1=1' : 'r.user_id=?'} AND r.${activeReservation} ORDER BY r.created_at,r.id`, ...(librarian ? [] : [actor.id]));
    for (const reservation of reservations) reservation.position = reservation.status === 'waiting' ? (await this.one("SELECT COUNT(*) AS n FROM reservations WHERE book_id=? AND status='waiting' AND (created_at<? OR (created_at=? AND id<=?))", reservation.book_id, reservation.created_at, reservation.created_at, reservation.id)).n : null;
    const books = catalogBooks ?? await this.all(`SELECT b.*,
      (SELECT COUNT(*) FROM copies c WHERE c.book_id=b.id) AS total,
      (SELECT COUNT(*) FROM copies c WHERE c.book_id=b.id AND NOT EXISTS(SELECT 1 FROM loans l WHERE l.copy_id=c.id AND l.returned_at IS NULL) AND NOT EXISTS(SELECT 1 FROM reservations r WHERE r.copy_id=c.id AND r.status='ready_for_pickup')) AS available,
      (SELECT COUNT(*) FROM reservations r WHERE r.book_id=b.id AND r.status='waiting') AS waiting
      FROM books b ${bookIds===null?'':'WHERE b.id=ANY(?::int[])'} ORDER BY b.id`,...(bookIds===null?[]:[bookIds]));
    const settings = await this.settings();
    return {
      actor,
      demoUsers: [],
      books,
      loans,
      reservations,
      notifications: await this.all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 20', actor.id),
      now: (await this.now()).toISOString(),
      today: await this.today(),
      settings,
      scheduleLabel: settings.weekdays.length ? `${settings.weekdays.map(d => dayNames[d]).join(', ')} · до ${settings.closeTime}` : 'Графік ще не налаштовано',
      totals: {
        books: books.length,
        available: books.reduce((n, b) => n + b.available, 0),
        loans: (await this.one('SELECT COUNT(*) AS n FROM loans WHERE returned_at IS NULL')).n
      }
    };
  }
  async close() {
    await this.db.close();
  }
}
