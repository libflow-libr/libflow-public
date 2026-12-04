import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, unlinkSync, rmdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from '../database.mjs';
import { validateState } from '../public/api.js';
import { Library, pickupDeadline } from '../library.mjs';
import { FrontendLibrary } from '../frontend-library.mjs';
import { page, shell, titles } from '../public/views.js';
const clock = () => new Date('2026-10-22T09:00:00Z');
async function fixture(t, Class = Library) {
  const db = await Database.open({
    dataDir: ':memory:'
  });
  const lib = new Class(db, clock);
  await lib.initialize({
    seed: true
  });
  t.after(async () => await lib.close());
  return lib;
}
const issue = async (lib, readerId, bookId, days = 14, extra = {}) => await lib.act(99, 'issue', {
  readerId,
  bookId,
  days,
  ...extra
});
test('overdue loan blocks any renewal, new reservation and issue until returned', async t => {
  const l = await fixture(t, FrontendLibrary);
  await issue(l, 1, 2, 1);
  await issue(l, 1, 3, 14);
  const overdue = (await l.state(1)).loans.find(x => x.book_id === 2),
    other = (await l.state(1)).loans.find(x => x.book_id === 3);
  await l.run('UPDATE settings SET value=?', JSON.stringify({
    ...(await l.settings()),
    demoNow: '2026-10-24T09:00:00Z'
  }));
  await assert.rejects(async () => await l.act(1, 'renew', {
    loanId: other.id
  }), /прострочена/);
  await assert.rejects(async () => await l.act(1, 'reserve', {
    bookId: 4
  }), /прострочена/);
  await assert.rejects(async () => await issue(l, 1, 4), /прострочена/);
  await l.act(99, 'return', {
    loanId: overdue.id
  });
  await l.act(1, 'renew', {
    loanId: other.id
  });
  await l.act(1, 'reserve', {
    bookId: 4
  });
});
test('new closure within pickup period extends deadline and sends notification once', async t => {
  const l = await fixture(t, FrontendLibrary);
  await l.act(1, 'reserve', {
    bookId: 3
  });
  const old = (await l.state(1)).reservations[0];
  assert.equal(old.deadline, '2026-10-27T16:00:00.000Z');
  const update = {
    weekdays: [1, 2, 3, 4, 5],
    closeTime: '18:00',
    closedDates: '2026-10-26',
    timeZone: 'Europe/Kyiv'
  };
  await l.act(99, 'settings', update);
  assert.equal((await l.state(1)).reservations[0].deadline, '2026-10-28T16:00:00.000Z');
  await l.act(99, 'settings', update);
  assert.equal((await l.state(1)).notifications.filter(n => n.message.includes('подовжено до')).length, 1);
});
test('withdrawing a reserved copy reassigns another or returns original reservation to FIFO queue', async t => {
  const l = await fixture(t, FrontendLibrary);
  await l.act(1, 'reserve', {
    bookId: 2
  });
  const original = (await l.state(1)).reservations[0];
  const first = original.copy_id;
  await l.act(99, 'withdraw', {
    copyId: first,
    reason: 'Пошкоджено'
  });
  let hold = (await l.state(1)).reservations[0];
  assert.equal(hold.id, original.id);
  assert.equal(hold.status, 'ready_for_pickup');
  assert.notEqual(hold.copy_id, first);
  await l.act(99, 'withdraw', {
    copyId: hold.copy_id,
    reason: 'Пошкоджено'
  });
  hold = (await l.state(1)).reservations[0];
  assert.equal(hold.id, original.id);
  assert.equal(hold.status, 'waiting');
  assert.equal(hold.position, 1);
  assert.equal(hold.deadline, null);
  await l.act(99, 'book', {
    ...(await l.state(99)).books.find(b => b.id === 2),
    count: 1
  });
  assert.equal((await l.state(1)).reservations[0].status, 'ready_for_pickup');
});
test('audit failure rolls back issue and profile changes together with their audit record', async t => {
  const l = await fixture(t, FrontendLibrary),
    original = l.auditAction;
  l.auditAction = () => {
    throw new Error('audit unavailable');
  };
  await assert.rejects(async () => await issue(l, 1, 2), /audit unavailable/);
  assert.equal((await l.state(1)).loans.length, 0);
  assert.equal((await l.state(1)).notifications.length, 1);
  const before = (await l.state(1)).profile;
  await assert.rejects(async () => await l.act(1, 'profile', {
    name: 'Нове ім’я',
    email: 'testnew@example.test',
    phone: '+380000012345'
  }), /audit unavailable/);
  assert.deepEqual({
    ...(await l.state(1)).profile
  }, {
    ...before
  });
  l.auditAction = original;
  await issue(l, 1, 2);
  assert.equal((await l.state(99)).audit[0].message, 'Видача книги');
});
test('demo reset failure rolls back all tables and retains user data', async t => {
  const l = await fixture(t, FrontendLibrary);
  await l.act(1, 'wishlist', {
    bookId: 2
  });
  await issue(l, 1, 3);
  const original = l.onResetAfter;
  l.onResetAfter = () => {
    throw new Error('reset failed');
  };
  await assert.rejects(async () => await l.act(99, 'reset'), /reset failed/);
  assert.deepEqual((await l.state(1)).wishlist, [2]);
  assert.equal((await l.state(1)).loans.length, 1);
  l.onResetAfter = original;
  await l.act(99, 'reset');
  assert.deepEqual((await l.state(1)).wishlist, []);
});
test('overdue reminder catches up after a missed day exactly once and ignores returned loans', async t => {
  const l = await fixture(t, FrontendLibrary);
  await issue(l, 1, 2, 1);
  await issue(l, 3, 3, 1);
  const returned = (await l.state(3)).loans[0];
  await l.act(99, 'return', {
    loanId: returned.id
  });
  await l.run('UPDATE settings SET value=?', JSON.stringify({
    ...(await l.settings()),
    demoNow: '2026-10-30T09:00:00Z'
  }));
  await l.refresh();
  await l.refresh();
  assert.equal((await l.state(1)).notifications.filter(n => n.message.includes('минув')).length, 1);
  assert.equal((await l.state(3)).notifications.filter(n => n.message.includes('минув')).length, 0);
});
test('frontend rejects stale server snapshots instead of showing undefined identifiers', async t => {
  const l = await fixture(t, FrontendLibrary),
    s = await l.state(99);
  assert.equal(validateState(s), s);
  const oldBook = structuredClone(s);
  delete oldBook.books[0].code;
  assert.throws(() => validateState(oldBook), /попередню версію сервера/);
  const oldCopy = structuredClone(s);
  delete oldCopy.copies[0].number;
  assert.throws(() => validateState(oldCopy), /попередню версію сервера/);
});
test('book letters and per-book copy numbers remain stable after editing and withdrawal', async t => {
  const l = await fixture(t, FrontendLibrary),
    b = (await l.state(99)).books.find(b => b.id === 2);
  assert.equal(b.code, 'AAAB');
  assert.deepEqual((await l.state(99)).copies.filter(c => c.book_id === 2).map(c => c.inventory), ['AAAB-001', 'AAAB-002']);
  await l.act(99, 'withdraw', {
    copyId: 7,
    reason: 'Зношений тестовий примірник'
  });
  await l.act(99, 'book', {
    ...b,
    title: 'Кобзар — тестова назва',
    count: 1
  });
  assert.equal((await l.state(99)).books.find(b => b.id === 2).code, b.code);
  assert.deepEqual((await l.state(99)).copies.filter(c => c.book_id === 2).map(c => c.number), [1, 2, 3]);
  assert.equal((await l.state(99)).copies.find(c => c.book_id === 2 && c.number === 3).inventory, 'AAAB-003');
  await l.act(99, 'category-add', {name:'Тест'});
  await l.act(99, 'book', {
    title: 'Нова книга',
    author: 'Автор',
    isbn: '9780000000001',
    category: 'Тест',
    count: 2
  });
  const created = (await l.state(99)).books.find(b => b.isbn === '9780000000001');
  assert.match(created.code, /^[A-Z]{4,}$/);
  assert.deepEqual((await l.state(99)).copies.filter(c => c.book_id === created.id).map(c => c.number), [1, 2]);
});
test('Book and physical copies remain distinct', async t => {
  const l = await fixture(t);
  assert.equal((await l.state(1)).books.length, 6);
  assert.equal((await l.state(1)).books.find(b => b.id === 2).total, 2);
});
test('two-loan limit rejects third issue atomically', async t => {
  const l = await fixture(t);
  await issue(l, 1, 2);
  await issue(l, 1, 3);
  await assert.rejects(async () => await issue(l, 1, 4), /2 книги/);
  assert.equal((await l.state(1)).loans.length, 2);
  assert.ok(await l.availableCopy(4));
});
test('waiting consumes the single reservation allowance across books', async t => {
  const l = await fixture(t);
  await l.act(1, 'reserve', {
    bookId: 1
  });
  await assert.rejects(async () => await l.act(1, 'reserve', {
    bookId: 2
  }), /одне активне/);
  assert.equal((await l.state(1)).reservations[0].status, 'waiting');
});
test('FIFO return and cancellation hand copy to next reader', async t => {
  const l = await fixture(t);
  await l.act(1, 'reserve', {
    bookId: 1
  });
  await l.act(3, 'reserve', {
    bookId: 1
  });
  await l.act(99, 'return', {
    loanId: 1
  });
  const first = (await l.state(1)).reservations[0];
  assert.equal(first.status, 'ready_for_pickup');
  await assert.rejects(async () => await issue(l, 4, 1), /Немає доступного/);
  await l.act(1, 'cancel', {
    reservationId: first.id
  });
  assert.equal((await l.state(3)).reservations[0].status, 'ready_for_pickup');
  assert.ok((await l.state(3)).notifications.some(n => n.message.includes('готова')));
});
test('renewal adds seven days once, also across a new month', async t => {
  const l = await fixture(t);
  await issue(l, 1, 2);
  const loan = (await l.state(1)).loans[0];
  await l.act(1, 'renew', {
    loanId: loan.id
  });
  assert.equal((await l.state(1)).loans[0].due_date, '2026-11-12');
  await assert.rejects(async () => await l.act(1, 'renew', {
    loanId: loan.id
  }), /вже продовжувалася/);
  await l.act(99, 'advance', {
    days: 31
  });
  await assert.rejects(async () => await l.act(1, 'renew', {
    loanId: loan.id
  }), /вже продовжувалася/);
});
test('monthly renewal quota is per reader across loans', async t => {
  const l = await fixture(t);
  await issue(l, 1, 2, 45, {
    approved: true
  });
  await issue(l, 1, 3, 45, {
    approved: true
  });
  const loans = (await l.state(1)).loans;
  await l.act(1, 'renew', {
    loanId: loans[0].id
  });
  await assert.rejects(async () => await l.act(1, 'renew', {
    loanId: loans[1].id
  }), /календарного місяця/);
  await l.act(99, 'advance', {
    days: 31
  });
  await l.act(1, 'renew', {
    loanId: loans[1].id
  });
  assert.equal((await l.all('SELECT * FROM renewals')).length, 2);
});
test('queue blocks renewal without consuming allowance', async t => {
  const l = await fixture(t);
  await l.act(1, 'reserve', {
    bookId: 1
  });
  await assert.rejects(async () => await l.act(2, 'renew', {
    loanId: 1
  }), /є черга/);
  assert.equal((await l.all('SELECT * FROM renewals')).length, 0);
  assert.equal((await l.state(2)).loans[0].due_date, '2026-11-05');
});
test('initial term over fourteen requires approval; shorter allowed', async t => {
  const l = await fixture(t);
  await assert.rejects(async () => await issue(l, 1, 2, 21), /погодити/);
  await issue(l, 1, 2, 21, {
    approved: true
  });
  await issue(l, 3, 3, 7);
  assert.equal((await l.state(1)).loans[0].due_date, '2026-11-12');
  assert.equal((await l.state(3)).loans[0].due_date, '2026-10-29');
});
test('pickup follows three working days, exceptions and Kyiv DST', () => {
  const s = {
    weekdays: [1, 2, 3, 4, 5],
    closedDates: [],
    closeTime: '18:00',
    timeZone: 'Europe/Kyiv'
  };
  assert.equal(pickupDeadline(new Date('2026-10-23T09:00Z'), s), '2026-10-28T16:00:00.000Z');
  assert.equal(pickupDeadline(new Date('2026-10-23T09:00Z'), {
    ...s,
    closedDates: ['2026-10-26']
  }), '2026-10-29T16:00:00.000Z');
  assert.equal(pickupDeadline(new Date('2026-10-23T09:00Z'), {
    ...s,
    weekdays: [6]
  }), '2026-11-07T16:00:00.000Z');
});
test('expiry allocates next reader once, without reading notification', async t => {
  const l = await fixture(t);
  await l.act(1, 'reserve', {
    bookId: 3
  });
  await l.act(3, 'reserve', {
    bookId: 3
  });
  const old = (await l.state(1)).reservations[0];
  await l.run('UPDATE settings SET value=?', JSON.stringify({
    ...(await l.settings()),
    demoNow: old.deadline
  }));
  await l.refresh();
  assert.equal((await l.state(1)).reservations.length, 0);
  assert.equal((await l.state(3)).reservations[0].status, 'ready_for_pickup');
  const count = (await l.state(3)).notifications.length;
  await l.refresh();
  assert.equal((await l.state(3)).notifications.length, count);
});
test('role and ownership are enforced by API service', async t => {
  const l = await fixture(t);
  await assert.rejects(async () => await l.act(1, 'return', {
    loanId: 1
  }), /бібліотекарю/);
  await assert.rejects(async () => await l.act(1, 'renew', {
    loanId: 1
  }), /власну/);
  await assert.rejects(async () => await l.act(1, 'settings', {}), /бібліотекарю/);
});
test('schedule changes retain already communicated deadlines', async t => {
  const l = await fixture(t);
  await l.act(1, 'reserve', {
    bookId: 3
  });
  const deadline = (await l.state(1)).reservations[0].deadline;
  await l.act(99, 'settings', {
    weekdays: [6],
    closeTime: '12:00',
    closedDates: ''
  });
  assert.equal((await l.state(1)).reservations[0].deadline, deadline);
  await assert.rejects(async () => await l.act(99, 'settings', {
    weekdays: [],
    closeTime: '12:00'
  }), /робочий день/);
});
test('calendar supports multiple intervals, per-day closing and valid timezones', async t => {
  const l = await fixture(t);
  const settings = {
    weekdays: [1, 2, 3],
    weeklyHours: {
      1: [{
        start: '09:00',
        end: '12:00'
      }, {
        start: '14:00',
        end: '17:00'
      }],
      2: [{
        start: '10:00',
        end: '18:00'
      }],
      3: [{
        start: '09:00',
        end: '15:00'
      }]
    },
    closeTime: '18:00',
    closedDates: '',
    timeZone: 'Europe/Kyiv'
  };
  await l.act(99, 'settings', settings);
  assert.equal(pickupDeadline(new Date('2026-10-23T09:00Z'), await l.settings()), '2026-10-28T13:00:00.000Z');
  await assert.rejects(async () => await l.act(99, 'settings', {
    ...settings,
    timeZone: 'Invalid/Zone'
  }), /часовий пояс/);
  await assert.rejects(async () => await l.act(99, 'settings', {
    ...settings,
    weeklyHours: {
      ...settings.weeklyHours,
      1: [{
        start: '09:00',
        end: '14:00'
      }, {
        start: '13:00',
        end: '15:00'
      }]
    }
  }), /перетинатися/);
  assert.equal((await l.settings()).timeZone, 'Europe/Kyiv');
});
test('reminders are emitted once for current active loan and correct due date', async t => {
  const l = await fixture(t, FrontendLibrary);
  await issue(l, 1, 2, 2);
  await l.refresh();
  await l.refresh();
  assert.equal((await l.state(1)).notifications.filter(n => n.message.includes('Нагадування:')).length, 1);
  const loan = (await l.state(1)).loans[0];
  await l.act(1, 'renew', {
    loanId: loan.id
  });
  await l.run('UPDATE settings SET value=?', JSON.stringify({
    ...(await l.settings()),
    demoNow: '2026-10-25T09:00:00Z'
  }));
  await l.refresh();
  assert.equal((await l.state(1)).notifications.filter(n => n.message.includes('Строк повернення') && n.message.includes('минув')).length, 0);
  await l.run('UPDATE settings SET value=?', JSON.stringify({
    ...(await l.settings()),
    demoNow: '2026-11-01T09:00:00Z'
  }));
  await l.refresh();
  await l.refresh();
  assert.equal((await l.state(1)).notifications.filter(n => n.message.includes('минув')).length, 1);
  await l.act(99, 'reset');
});
test('private wishlist/read status and contacts persist and isolate owners', async t => {
  const l = await fixture(t, FrontendLibrary);
  await l.act(1, 'wishlist', {
    bookId: 2
  });
  assert.deepEqual((await l.state(1)).wishlist, [2]);
  assert.deepEqual((await l.state(3)).wishlist, []);
  assert.equal((await l.state(1)).reservations.length, 0);
  await l.act(1, 'read', {
    all: true
  });
  assert.ok((await l.state(1)).notifications.every(n => n.is_read));
  await assert.rejects(async () => await l.act(3, 'read', {
    id: (await l.state(1)).notifications[0].id
  }), /не знайдено/);
  await l.act(1, 'profile', {
    name: 'Анна Тест',
    email: 'anna@example.test',
    phone: '+380000001111'
  });
  assert.equal((await l.state(1)).actor.name, 'Анна Тест');
  await assert.rejects(async () => await l.act(3, 'profile', {
    name: 'Софія',
    email: 'anna@example.test',
    phone: '+380000001112'
  }), /уже використовується/);
});
test('same ISBN adds copies; withdrawals retain history and availability', async t => {
  const l = await fixture(t, FrontendLibrary),
    b = (await l.state(99)).books.find(b => b.id === 2);
  await l.act(99, 'book', {
    ...b,
    count: 1
  });
  assert.equal((await l.state(99)).books.length, 6);
  assert.equal((await l.state(99)).books.find(b => b.id === 2).total, 3);
  await l.act(99, 'withdraw', {
    copyId: 2,
    reason: 'Тест зношення'
  });
  assert.equal((await l.state(99)).books.find(b => b.id === 2).total, 2);
  await assert.rejects(async () => await issue(l, 1, 2, 14, {
    copyId: 2
  }), /Немає доступного/);
  await assert.rejects(async () => await l.act(99, 'withdraw', {
    copyId: 1,
    reason: 'Тест'
  }), /повернення/);
});
test('guest snapshot exposes no reader records; forged mutations fail', async t => {
  const l = await fixture(t, FrontendLibrary),
    s = await l.state(0);
  assert.equal(s.actor.role, 'guest');
  for (const key of ['loans', 'reservations', 'notifications', 'wishlist', 'readers', 'audit', 'copies']) assert.equal(s[key].length, 0);
  assert.equal(s.profile, null);
  await assert.rejects(async () => await l.act(0, 'reserve', {
    bookId: 1
  }), /Увійдіть/);
});
test('all frontend routes render for their roles without missing module exports', async t => {
  const l = await fixture(t, FrontendLibrary);
  for (const role of [0, 1, 99]) for (const route of Object.keys(titles)) {
    const s = await l.state(role),
      html = page(s, route, new URLSearchParams());
    assert.ok(html.length > 50, `${role} ${route}`);
    assert.ok(!html.includes('[object Object]'));
    assert.ok(shell(s, route).includes('id="main"'));
  }
});
test('profile identifies staff as librarian and readers by their library card', async t => {
  const l = await fixture(t, FrontendLibrary);
  const staff = page(await l.state(99), 'profile', new URLSearchParams());
  const reader = page(await l.state(1), 'profile', new URLSearchParams());
  assert.match(staff, /СПІВРОБІТНИК БІБЛІОТЕКИ/);
  assert.match(staff, /Профіль бібліотекаря/);
  assert.doesNotMatch(staff, /ЧИТАЦЬКИЙ КВИТОК/);
  assert.match(reader, /ЧИТАЦЬКИЙ КВИТОК/);
  assert.match(reader, /LF-0001/);
});
test('demo reset clears related records while retaining valid seed', async t => {
  const l = await fixture(t, FrontendLibrary);
  await l.act(1, 'wishlist', {
    bookId: 2
  });
  await l.act(99, 'reset');
  assert.deepEqual((await l.state(1)).wishlist, []);
  assert.equal((await l.state(99)).books.length, 6);
  assert.equal((await l.state(99)).readers.length, 4);
});
