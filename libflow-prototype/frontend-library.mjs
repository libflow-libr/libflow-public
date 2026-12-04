import { Library, LibraryError, addDays } from './library.mjs';
import {validateCover} from './covers.mjs';
import {coverProjection} from './queries.mjs';
const descriptions = ['Практичні принципи написання зрозумілого коду: імена, функції, структура та відповідальність розробника. Для тих, хто хоче перетворити робочий код на код, який зручно підтримувати.', 'Поетична збірка Тараса Шевченка. Історія, свобода, пам’ять і людська гідність у творах, що стали частиною української культури.', 'Драма-феєрія про Мавку й Лукаша, зустріч природи та людського світу. Історія любові, творчості й вірності собі.', 'Системний вступ у проєктування та аналіз алгоритмів. Структури даних, сортування, графи й алгоритмічні підходи з поясненнями та прикладами.', 'Історична повість про тухольську громаду, згуртованість і відповідальність за спільне майбутнє.', 'Урбаністичний роман про Степана Радченка, його дорогу до Києва та пошуки власного місця у великому місті.'];
const actionNames = {
  issue: 'Видача книги',
  return: 'Повернення книги',
  renew: 'Продовження строку',
  reserve: 'Нове бронювання',
  cancel: 'Скасування бронювання',
  settings: 'Зміна календаря',
  advance: 'Зміна тестового часу',
  profile: 'Оновлення контактів',
  book: 'Оновлення фонду',
  withdraw: 'Списання примірника',
  'category-add': 'Додано категорію',
  'category-delete': 'Видалено категорію'
};
const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max);
export class FrontendLibrary extends Library {
  async initialize(options={}) {await super.initialize(options);if(options.seed)await this.fillDetails();}
  async fillDetails() {
    for (const u of await this.all('SELECT * FROM users')) await this.run('INSERT OR IGNORE INTO profiles VALUES(?,?,?)', u.id, `reader${u.id}@example.test`, `+380000000${String(u.id).padStart(3, '0')}`);
    for (const b of await this.all('SELECT * FROM books')) await this.run('INSERT OR IGNORE INTO book_details(book_id,description) VALUES(?,?)', b.id, descriptions[b.id - 1] ?? '');
  }
  async onResetBefore() {
    for (const table of ['book_authors', 'loan_reminders', 'profiles', 'book_details', 'wishlist', 'notification_reads', 'audit']) await this.db.exec(`DELETE FROM ${table}`);
  }
  async onResetAfter() {
    await this.fillDetails();
  }
  async auditAction(actor, action, p = {}) {
    if (actionNames[action]) await this.run('INSERT INTO audit(actor_id,message,created_at) VALUES(?,?,?)', actor.id, `${actionNames[action]}${p.reason ? `: ${clean(p.reason, 500)}` : ''}`, (await this.now()).toISOString());
    await this.db.changed();
  }
  async act(actorId, action, p = {}) {
    const actor = await this.requireUser(actorId);
    if (action === 'reset') {
      this.requireLibrarian(actor);
      return await super.act(actorId, action, p);
    }
    const local = ['wishlist', 'read', 'profile', 'book', 'withdraw', 'category-add', 'category-delete'];
    let message;
    if (!local.includes(action)) message = await super.act(actorId, action, p);else message = await this.transaction(async () => {
      const result = await (async () => {
        if (action === 'wishlist') {
          if (actor.role !== 'reader') throw new LibraryError('Бажане доступне читачеві.', 403);
          if (!(await this.one('SELECT id FROM books WHERE id=?', Number(p.bookId)))) throw new LibraryError('Книгу не знайдено.', 404);
          const exists = await this.one('SELECT * FROM wishlist WHERE user_id=? AND book_id=?', actor.id, Number(p.bookId));
          if (exists) await this.run('DELETE FROM wishlist WHERE user_id=? AND book_id=?', actor.id, Number(p.bookId));else await this.run('INSERT INTO wishlist VALUES(?,?)', actor.id, Number(p.bookId));
          return exists ? 'Книгу прибрано з бажаного.' : 'Книгу збережено в бажане.';
        }
        if (action === 'read') {
          if (p.all) await this.run('INSERT OR IGNORE INTO notification_reads SELECT id FROM notifications WHERE user_id=?', actor.id);else {
            if (!(await this.one('SELECT id FROM notifications WHERE id=? AND user_id=?', Number(p.id), actor.id))) throw new LibraryError('Повідомлення не знайдено.', 404);
            await this.run('INSERT OR IGNORE INTO notification_reads VALUES(?)', Number(p.id));
          }
          return 'Повідомлення позначено прочитаними.';
        }
        if (action === 'profile') {
          const id = Number(p.userId ?? actor.id);
          if (id !== actor.id) this.requireLibrarian(actor);
          await this.requireUser(id);
          const name = clean(p.name, 100),
            email = clean(p.email, 254).toLowerCase(),
            phone = clean(p.phone, 30).replace(/[\s()-]/g, '');
          if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\+?\d{10,15}$/.test(phone)) throw new LibraryError('Перевірте ім’я, email і номер телефону (10–15 цифр).', 400);
          if (await this.one('SELECT user_id FROM profiles WHERE (email=? OR phone=?) AND user_id<>?', email, phone, id)) throw new LibraryError('Email або телефон уже використовується.');
          await this.run('UPDATE users SET name=? WHERE id=?', name, id);
          await this.run('INSERT INTO profiles VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,phone=excluded.phone', id, email, phone);
          return 'Контактні дані збережено.';
        }
        this.requireLibrarian(actor);
        if (action === 'category-add' || action === 'category-delete') {
          const name = typeof p.name === 'string' ? p.name.trim() : '';
          if (!name || name.length > 80) throw new LibraryError('Назва категорії має містити від 1 до 80 символів.', 400);
          if (action === 'category-add') {
            if (await this.one('SELECT id FROM categories WHERE lower(name)=lower(?)', name)) throw new LibraryError('Така категорія вже існує.', 409);
            await this.run('INSERT INTO categories(name) VALUES(?)', name);
            return 'Категорію додано.';
          }
          const category = await this.one('SELECT id FROM categories WHERE name=?', name);
          if (!category) throw new LibraryError('Категорію не знайдено.', 404);
          if (await this.one('SELECT id FROM books WHERE category_id=? OR category=? LIMIT 1', category.id, name)) throw new LibraryError('Категорію використовують книги. Спочатку змініть їхню категорію.', 409);
          await this.run('DELETE FROM categories WHERE id=?', category.id);
          return 'Категорію видалено.';
        }
        if (action === 'book') {
          const title = clean(p.title),
            author = clean(p.author),
            isbn = clean(p.isbn).replace(/[-\s]/g, ''),
            category = clean(p.category, 80),
            description = clean(p.description, 6000);
          if (!title || !author || !category || !/^(\d{13}|\d{9}[\dXx])$/.test(isbn)) throw new LibraryError('Заповніть назву, автора, категорію та ISBN (10 або 13 символів).', 400);
          if (!await this.one('SELECT id FROM categories WHERE name=?', category)) throw new LibraryError('Оберіть категорію зі списку або додайте нову.', 400);
          const count = Number(p.count ?? 0);
          if (!Number.isInteger(count) || count < 0 || count > 100) throw new LibraryError('Кількість нових примірників: від 0 до 100.', 400);
          let book = p.id ? await this.one('SELECT * FROM books WHERE id=?', Number(p.id)) : await this.one('SELECT * FROM books WHERE isbn=?', isbn);
          if (p.id && !book) throw new LibraryError('Книгу не знайдено.', 404);
          if (book && (await this.one('SELECT id FROM books WHERE isbn=? AND id<>?', isbn, book.id))) throw new LibraryError('Інша книга вже має цей ISBN.');
          if (!book) {
            if (count < 1) throw new LibraryError('Додайте хоча б один примірник нової книги.', 400);
            const result = await this.run('INSERT INTO books(title,author,isbn,category,color) VALUES(?,?,?,?,?)', title, author, isbn, category, '#d5dbcd');
            book = {
              id: Number(result.lastInsertRowid)
            };
          } else await this.run('UPDATE books SET title=?,author=?,isbn=?,category=? WHERE id=?', title, author, isbn, category, book.id);
          const old = await this.one('SELECT * FROM book_details WHERE book_id=?', book.id);
          const cover = p.cover === undefined ? old?.cover ?? '' : await validateCover(p.cover);
          if (cover && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(cover) || cover.length > 7000000)) throw new LibraryError('Обкладинка: JPG, PNG або WebP, до 5 МБ.', 400);
          const year = p.year ? Number(p.year) : null;
          if (year!==null && (!Number.isInteger(year) || year < 1 || year > 3000)) throw new LibraryError('Перевірте рік видання.', 400);
          await this.run('INSERT INTO book_details VALUES(?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET description=excluded.description,cover=excluded.cover,year=excluded.year', book.id, description, cover, year);
          const code = await this.ensureBookCode(book.id);
          let number = (await this.one('SELECT COALESCE(MAX(number),0)+1 AS n FROM copies WHERE book_id=?', book.id)).n;
          for (let i = 0; i < count; i++, number++) await this.run('INSERT INTO copies(book_id,number,inventory) VALUES(?,?,?)', book.id, number, `${code}-${String(number).padStart(3, '0')}`);
          await this.reconcile();
          return 'Книгу збережено. Нові примірники розподілено за чергою.';
        }
        if (action === 'withdraw') {
          const id = Number(p.copyId),
            reason = clean(p.reason, 500);
          if (!reason) throw new LibraryError('Вкажіть причину списання.', 400);
          if (!(await this.one('SELECT id FROM copies WHERE id=?', id))) throw new LibraryError('Примірник не знайдено.', 404);
          if (await this.one('SELECT copy_id FROM withdrawals WHERE copy_id=?', id)) throw new LibraryError('Примірник уже списано.');
          if (await this.one('SELECT id FROM loans WHERE copy_id=? AND returned_at IS NULL', id)) throw new LibraryError('Спочатку оформіть повернення примірника.');
          const hold = await this.one("SELECT * FROM reservations WHERE copy_id=? AND status='ready_for_pickup'", id);
          if (hold) {
            await this.run("UPDATE reservations SET status='waiting',copy_id=NULL,ready_at=NULL,deadline=NULL WHERE id=?", hold.id);
            await this.notify(hold.user_id, 'Зарезервований примірник списано. Шукаємо інший примірник; бронювання залишається в черзі.');
          }
          await this.run('INSERT INTO withdrawals VALUES(?,?,?)', id, reason, (await this.now()).toISOString());
          await this.reconcile();
          return 'Примірник списано. Чергу перераховано, історію збережено.';
        }
      })();
      await this.auditAction(actor, action, p);
      return result;
    });
    return message;
  }
  async refresh() {
    const changed = await super.refresh();
    const today = await this.today();
    const added = await this.transaction(async () => {
      let count = 0;
      for (const loan of await this.all(`SELECT l.id,l.user_id,l.due_date,b.title FROM loans l JOIN copies c ON c.id=l.copy_id JOIN books b ON b.id=c.book_id WHERE l.returned_at IS NULL AND l.due_date<=?`, addDays(today, 2))) {
        const kind = loan.due_date >= today ? 'due_soon' : 'overdue';
        const result = await this.run('INSERT OR IGNORE INTO loan_reminders(loan_id,kind,due_date) VALUES(?,?,?)', loan.id, kind, loan.due_date);
        if (result.changes) {
          await this.notify(loan.user_id, kind === 'due_soon' ? `Нагадування: «${loan.title}» потрібно повернути до ${loan.due_date}.` : `Строк повернення «${loan.title}» минув. Дата повернення: ${loan.due_date}.`,{type:kind,id:loan.id,dueDate:loan.due_date});
          count++;
        }
      }
      return count;
    });
    return changed || added > 0;
  }
  async state(actorId,bookIds=null,{compact=false,items=[]}={}) {
    const guest = Number(actorId) === 0;
    const known = bookIds===null ? [] : items;
    const knownIds = new Set(known.map(book => book.id));
    const remaining = bookIds?.filter(id => !knownIds.has(id));
    const books = remaining?.length===0 ? [...known] : [...known,...await this.all(`
      SELECT b.*,d.description,${coverProjection(compact)} AS cover,d.year,
        (SELECT count(*) FROM reservations r WHERE r.book_id=b.id AND r.status='waiting') AS waiting
      FROM books b LEFT JOIN book_details d ON d.book_id=b.id ${bookIds===null?'':'WHERE b.id=ANY(?::int[])'}`,
      ...(bookIds===null?[]:[remaining]))];
    books.sort((a,b)=>a.id-b.id);
    const state = await super.state(actorId,bookIds,books);
    const staff = !guest && state.actor.role === 'librarian';
    const copies = await this.all(`SELECT c.*,CASE WHEN w.copy_id IS NOT NULL THEN 'written_off' WHEN l.id IS NOT NULL THEN 'loaned' WHEN r.id IS NOT NULL THEN 'reserved' ELSE 'available' END AS status, r.user_id AS reserved_for, w.reason FROM copies c LEFT JOIN withdrawals w ON w.copy_id=c.id LEFT JOIN loans l ON l.copy_id=c.id AND l.returned_at IS NULL LEFT JOIN reservations r ON r.copy_id=c.id AND r.status='ready_for_pickup' ${bookIds===null?'':'WHERE c.book_id=ANY(?::int[])'} ORDER BY c.id`,...(bookIds===null?[]:[bookIds]));
    const byId = new Map(books.map(book=>{
      book.total = 0;
      book.available = 0;
      return [book.id,book];
    }));
    for (const copy of copies) {
      const book = byId.get(copy.book_id);
      if (copy.status !== 'written_off') book.total++;
      if (copy.status === 'available') book.available++;
    }
    state.totals.available = state.books.reduce((n, b) => n + b.available, 0);
    state.totals.copies = state.books.reduce((n, b) => n + b.total, 0);
    if (state.settings.weeklyHours) state.scheduleLabel = state.settings.weekdays.map(day => `${['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'][day]} ${state.settings.weeklyHours[day]?.map(v => v.start + '–' + v.end).join(', ') ?? ''}`).join(' · ');
    state.wishlist = guest ? [] : (await this.all('SELECT book_id FROM wishlist WHERE user_id=?', Number(actorId))).map(x => x.book_id);
    state.profile = guest ? null : await this.one('SELECT u.id,u.name,u.role,p.email,p.phone FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.id=?', Number(actorId));
    state.notifications = guest ? [] : await this.all('SELECT n.*,EXISTS(SELECT 1 FROM notification_reads r WHERE r.notification_id=n.id) AS is_read FROM notifications n WHERE user_id=? ORDER BY n.id DESC', Number(actorId));
    state.copies = staff ? copies : [];
    state.readers = staff ? await this.all("SELECT u.*,p.email,p.phone,EXISTS(SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.email_verified=true AND p.phone IS NOT NULL) AS registration_complete,(SELECT COUNT(*) FROM loans l WHERE l.user_id=u.id AND l.returned_at IS NULL) AS active_loans FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.role='reader' ORDER BY u.name") : [];
    state.audit = staff ? await this.all('SELECT a.*,u.name AS actor_name FROM audit a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 500') : [];
    if (guest) {
      state.actor = {
        id: 0,
        name: 'Гість',
        role: 'guest'
      };
      state.loans = [];
      state.reservations = [];
    }
    return state;
  }
}
