import { describe, expect, it } from 'vitest';
import { findConflicts, fmt, solve, validateDisruption } from '../src/solver.js';
import { sampleMeta, sampleSessions } from '../src/sample.js';

const sample = sampleSessions.map((s, i) => ({ id: `EVT-${i + 1}`, ...s }));
const byTitle = (plan, title) => plan.changes.find((c) => c.title === title);
const end = (s) => s.start + s.duration;

// A separate statement of the rules, so the tests do not trust the solver's own helpers.
const clash = (a, b) => a.start < end(b) && b.start < end(a) && (a.room === b.room || a.people.some((p) => b.people.includes(p)));
const brokenAlone = (event, s, d) =>
  end(s) > event.dayEnd ||
  (d.kind === 'person' && s.people.includes(d.person) && s.start < d.until) ||
  (d.kind === 'room' && s.room === d.room && s.start < d.until && end(s) > d.from);
const slipped = (s, d) =>
  s.id !== d.sessionId ? s : d.kind === 'overrun' ? { ...s, duration: s.duration + d.minutes } : { ...s, start: s.start + d.minutes };
const isLocked = (sessions, s, d) => {
  const now = d.sessionId ? sessions.find((o) => o.id === d.sessionId).start : d.kind === 'room' ? d.from : 0;
  return s.fixed || s.id === d.sessionId || s.start < now;
};

function expectRulesHold(event, sessions, d, plan) {
  const unresolved = new Set(plan.unresolved.map((u) => u.id));
  expect(plan.sessions.map((s) => s.id)).toEqual(sessions.map((s) => s.id));
  sessions.forEach((from, i) => {
    const to = plan.sessions[i];
    if (isLocked(sessions, from, d) || unresolved.has(from.id)) {
      expect(to).toEqual(slipped(from, d));
      return;
    }
    expect({ ...to, start: 0, duration: 0, room: '' }).toEqual({ ...from, start: 0, duration: 0, room: '' });
    expect(to.start).toBeGreaterThanOrEqual(from.start);
    expect(to.duration).toBeLessThanOrEqual(from.duration);
    expect(to.duration).toBeGreaterThanOrEqual(Math.min(from.minDuration, from.duration));
    if (to.room !== from.room) expect(event.rooms.find((r) => r.name === to.room).capacity).toBeGreaterThanOrEqual(from.attendees);
    expect(brokenAlone(event, to, d)).toBe(false);
  });
  plan.sessions.forEach((a, i) => plan.sessions.slice(i + 1).forEach((b) => {
    if (clash(a, b)) expect(unresolved.has(a.id) || unresolved.has(b.id)).toBe(true);
  }));
  for (const s of plan.sessions) if (brokenAlone(event, s, d)) expect(unresolved.has(s.id)).toBe(true);
  for (const u of plan.unresolved) expect(u.reason).not.toBe('');

  const moved = sessions.filter((s, i) => ['start', 'duration', 'room'].some((k) => s[k] !== plan.sessions[i][k]));
  expect(plan.changes.map((c) => c.id).sort()).toEqual(moved.map((s) => s.id).sort());
  expect(plan.summary.changed + plan.summary.untouched).toBe(sessions.length);
  const starts = plan.changes.map((c) => c.to.start);
  expect(starts).toEqual([...starts].sort((a, b) => a - b));
  for (const c of plan.changes) {
    const from = sessions.find((s) => s.id === c.id);
    const text = c.reasons.join(' ');
    expect(c.reasons.length).toBeGreaterThan(0);
    if (c.id === d.sessionId) continue;
    if (c.to.start > from.start) expect(text).toMatch(/ until | to \d\d:\d\d \(|arrives at/);
    if (c.to.room !== from.room) expect(text).toMatch(new RegExp(`Moved to ${c.to.room}`));
    if (c.to.duration < from.duration) expect(text).toContain(`Cut ${from.duration - c.to.duration} min`);
  }
}

const moveCost = (from, to) => {
  const [delay, trim, room] = [to.start - from.start, from.duration - to.duration, to.room !== from.room];
  return (delay || trim || room ? 10 : 0) + delay + 1.5 * trim + (room ? 15 : 0);
};

function planCost(sessions, d, plan) {
  const unresolved = new Set(plan.unresolved.map((u) => u.id));
  return sessions.reduce((sum, s, i) => {
    if (isLocked(sessions, s, d)) return sum;
    return sum + (unresolved.has(s.id) ? 1000 : moveCost(s, plan.sessions[i]));
  }, 0);
}

// Tries every combination; branches that already cost as much as the best one are skipped.
function bruteForceCost(event, sessions, d) {
  const locked = sessions.filter((s) => isLocked(sessions, s, d)).map((s) => slipped(s, d));
  const options = sessions.filter((s) => !isLocked(sessions, s, d)).map((s) => {
    const list = [];
    for (const room of event.rooms) {
      if (room.name !== s.room && room.capacity < s.attendees) continue;
      for (let duration = s.duration; duration >= s.minDuration; duration -= 5) {
        for (let start = s.start; start + duration <= event.dayEnd; start += 5) {
          const o = { ...s, start, duration, room: room.name };
          if (!brokenAlone(event, o, d) && !locked.some((l) => clash(l, o))) list.push({ o, cost: moveCost(s, o) });
        }
      }
    }
    return [...list.sort((a, b) => a.cost - b.cost), { o: null, cost: 1000 }];
  });
  let best = Infinity;
  const visit = (i, placed, cost) => {
    if (i === options.length) {
      best = Math.min(best, cost);
      return;
    }
    for (const { o, cost: extra } of options[i]) {
      if (cost + extra >= best) return;
      if (!o) visit(i + 1, placed, cost + extra);
      else if (!placed.some((p) => clash(p, o))) visit(i + 1, [...placed, o], cost + extra);
    }
  };
  visit(0, [], 0);
  return best;
}

function rng(seed) {
  let x = seed * 2654435761 >>> 0 || 1;
  const next = () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x / 2 ** 32;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  return { int, pick: (list) => list[int(0, list.length - 1)], chance: (p) => next() < p };
}

function randomDay(r, { count, dayEnd, durations, rooms, crew, fixed = 0.15 }) {
  const event = { name: 'Random', dayStart: 540, dayEnd, rooms, sample: false };
  const sessions = [];
  for (let tries = 0; sessions.length < count && tries < 5000; tries++) {
    const duration = r.pick(durations);
    const room = r.pick(rooms);
    const s = {
      id: `R-${sessions.length + 1}`,
      title: `Session ${sessions.length + 1}`,
      start: 540 + 5 * r.int(0, (dayEnd - 540 - duration) / 5),
      duration,
      minDuration: duration - 5 * r.int(0, 2),
      room: room.name,
      people: [...new Set([r.pick(crew), r.pick(crew)])].slice(0, r.int(0, 2)),
      attendees: r.int(1, room.capacity),
      fixed: r.chance(fixed),
    };
    if (!sessions.some((o) => clash(o, s))) sessions.push(s);
  }
  const speakers = sessions.flatMap((s) => s.people);
  const kind = r.pick(speakers.length ? ['overrun', 'late', 'person', 'room'] : ['overrun', 'late', 'room']);
  const from = 540 + 5 * r.int(0, 12);
  const d = {
    overrun: () => ({ kind, sessionId: r.pick(sessions).id, minutes: 5 * r.int(1, 9) }),
    late: () => ({ kind, sessionId: r.pick(sessions).id, minutes: 5 * r.int(1, 9) }),
    person: () => ({ kind, person: r.pick(speakers), until: from + 5 * r.int(1, 20) }),
    room: () => ({ kind, room: r.pick(rooms).name, from, until: from + 5 * r.int(1, 20) }),
  }[kind]();
  return { event, sessions, d };
}

// Rooms filled back to back from 09:00, then a 240 min disruption of each kind in turn.
function packedDay(seed, count, roomCount, crewSize) {
  const r = rng(seed);
  const rooms = Array.from({ length: roomCount }, (_, i) => ({ name: `Room ${i}`, capacity: [400, 120, 60, 200][i % 4] }));
  const crew = Array.from({ length: crewSize }, (_, i) => `Person ${i}`);
  const free = rooms.map(() => 540);
  const sessions = [];
  while (sessions.length < count && Math.min(...free) < 1050) {
    const i = free.indexOf(Math.min(...free));
    const duration = r.pick([30, 40, 45, 60]);
    const s = {
      id: `P-${sessions.length + 1}`, title: `Session ${sessions.length + 1}`, start: free[i], duration, minDuration: duration - 5 * r.int(0, 3),
      room: rooms[i].name, people: [...new Set([r.pick(crew), r.pick(crew)])], attendees: r.int(10, rooms[i].capacity), fixed: r.chance(0.05),
    };
    if (end(s) > 1050 || sessions.some((o) => clash(o, s))) free[i] += 5;
    else {
      sessions.push(s);
      free[i] = end(s);
    }
  }
  const { id: sessionId, people: [person], room } = sessions[r.int(0, 3)];
  const d = [
    { kind: 'overrun', sessionId, minutes: 240 }, { kind: 'late', sessionId, minutes: 240 },
    { kind: 'person', person, until: 780 }, { kind: 'room', room, from: 540, until: 780 },
  ][seed % 4];
  return { event: { name: 'Packed', dayStart: 540, dayEnd: 1050, rooms, sample: false }, sessions, d };
}
const threeRooms = [{ name: 'Hall', capacity: 300 }, { name: 'Loft', capacity: 100 }, { name: 'Den', capacity: 40 }];

const day = { name: 'Day', dayStart: 540, dayEnd: 720, rooms: [{ name: 'Hall', capacity: 100 }, { name: 'Den', capacity: 20 }], sample: false };
const make = (id, start, duration, extra = {}) =>
  ({ id, title: `Talk ${id}`, start, duration, minDuration: duration, room: 'Hall', people: [], attendees: 50, fixed: false, ...extra });
const overrun = (sessionId, minutes) => ({ kind: 'overrun', sessionId, minutes });
const placed = (plan, id) => {
  const { start, duration, room } = plan.sessions.find((s) => s.id === id);
  return [start, duration, room];
};

describe('sample event', () => {
  it('is a valid, conflict-free day', () => {
    expect(sampleSessions).toHaveLength(14);
    expect(findConflicts(sampleMeta, sample, null)).toEqual([]);
    for (const s of sample) {
      expect(s.start).toBeGreaterThanOrEqual(sampleMeta.dayStart);
      expect(s.minDuration).toBeLessThanOrEqual(s.duration);
      expect(sampleMeta.rooms.find((r) => r.name === s.room).capacity).toBeGreaterThanOrEqual(s.attendees);
    }
    expect(sample.filter((s) => s.fixed).map((s) => s.title)).toEqual(['Lunch', 'Livestream: product panel']);
  });

  it('repairs a keynote that runs 15 min over with a delay, a trim and a room change', () => {
    const d = overrun('EVT-1', 15);
    const plan = solve(sampleMeta, sample, d);
    expectRulesHold(sampleMeta, sample, d, plan);
    expect(plan.headline).toBe('Opening keynote runs 15 min over');
    expect(plan.conflicts.map((c) => c.type)).toEqual(['room', 'person']);
    expect(plan.unresolved).toEqual([]);
    expect(byTitle(plan, 'Lunch')).toBeUndefined();
    expect(plan.changes).toEqual([
      {
        id: 'EVT-1', title: 'Opening keynote',
        from: { start: 540, duration: 45, room: 'Main Hall' }, to: { start: 540, duration: 60, room: 'Main Hall' },
        reasons: ['Runs 15 min over.'],
      },
      {
        id: 'EVT-2', title: 'Designing for the slowest connection',
        from: { start: 590, duration: 50, room: 'Main Hall' }, to: { start: 600, duration: 45, room: 'Main Hall' },
        reasons: ['Main Hall is in use until 10:00 (Opening keynote).', 'Cut 5 min so Panel: who owns reliability? still starts at 10:45.'],
      },
      {
        id: 'EVT-3', title: 'Ask the keynote speaker',
        from: { start: 590, duration: 30, room: 'Harbour Room' }, to: { start: 600, duration: 30, room: 'Harbour Room' },
        reasons: ['Mateo Villanueva is on stage in Main Hall until 10:00.'],
      },
      {
        id: 'EVT-5', title: 'Workshop: accessible forms',
        from: { start: 620, duration: 45, room: 'Harbour Room' }, to: { start: 620, duration: 45, room: 'Studio' },
        reasons: ['Harbour Room is in use until 10:30 (Ask the keynote speaker).', 'Moved to Studio, which is free and seats 60 (45 expected).'],
      },
    ]);
    expect(plan.summary).toEqual({
      changed: 4, untouched: 10, minutesTrimmed: 5,
      peopleToTell: ['Asha Rao', 'Mateo Villanueva', 'Nadia Petrova'], finishBefore: 1045, finishAfter: 1045,
    });
  });

  it('repairs the day when Asha Rao arrives at 11:40', () => {
    const d = { kind: 'person', person: 'Asha Rao', until: 700 };
    const plan = solve(sampleMeta, sample, d);
    expectRulesHold(sampleMeta, sample, d, plan);
    expect(plan.headline).toBe('Asha Rao arrives at 11:40');
    expect(plan.conflicts.map((c) => c.type)).toEqual(['unavailable']);
    expect(plan.unresolved).toEqual([]);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0].to).toEqual({ start: 705, duration: 45, room: 'Main Hall' });
    expect(plan.changes[0].reasons).toEqual([
      'Asha Rao arrives at 11:40.',
      'Main Hall is in use until 11:45 (Panel: who owns reliability?).',
      'Cut 5 min so Lunch still starts at 12:30.',
    ]);
  });
});

describe('rules', () => {
  it('1: a room holds one session and a person is in one place', () => {
    const room = solve(day, [make('A', 540, 30), make('B', 570, 30)], overrun('A', 10));
    expect(placed(room, 'B')).toEqual([580, 30, 'Hall']);
    const person = solve(day, [make('A', 540, 30, { people: ['Ada'] }), make('B', 570, 30, { people: ['Ada'], room: 'Den', attendees: 5 })], overrun('A', 10));
    expect(placed(person, 'B')).toEqual([580, 30, 'Den']);
    expect(person.changes[1].reasons).toEqual(['Ada is on stage in Hall until 09:40.']);
  });

  it('2: a fixed session never changes', () => {
    const sessions = [make('A', 540, 30), make('B', 570, 30), make('L', 600, 30, { fixed: true, minDuration: 10, attendees: 5 })];
    const plan = solve(day, sessions, overrun('A', 10));
    expect(placed(plan, 'L')).toEqual([600, 30, 'Hall']);
    expect(placed(plan, 'B')).toEqual([630, 30, 'Hall']);
  });

  it('3: nothing starts before its published start', () => {
    const sessions = [make('A', 540, 30), make('B', 600, 30, { people: ['Ada'] }), make('C', 640, 30)];
    const plan = solve(day, sessions, { kind: 'person', person: 'Ada', until: 640 });
    expect(placed(plan, 'B')[0]).toBeGreaterThanOrEqual(640);
    expect(placed(plan, 'C')[0]).toBeGreaterThanOrEqual(640);
  });

  it('4: nothing is cut below its shortest length', () => {
    const lunch = make('L', 600, 30, { fixed: true });
    const fits = solve(day, [make('A', 540, 30), make('B', 570, 30, { minDuration: 20 }), lunch], overrun('A', 10));
    expect(placed(fits, 'B')).toEqual([580, 20, 'Hall']);
    const tooShort = solve(day, [make('A', 540, 30), make('B', 570, 30, { minDuration: 25 }), lunch], overrun('A', 10));
    expect(placed(tooShort, 'B')).toEqual([630, 30, 'Hall']);
  });

  it('5: a session only moves to a room that seats everyone', () => {
    const at = (attendees) => solve(day, [make('A', 540, 30), make('B', 570, 30, { attendees })], overrun('A', 45));
    expect(placed(at(20), 'B')).toEqual([570, 30, 'Den']);
    expect(placed(at(21), 'B')).toEqual([615, 30, 'Hall']);
  });

  it('6: sessions that already started are locked', () => {
    const sessions = [make('A', 540, 60, { minDuration: 10 }), make('B', 610, 30)];
    const plan = solve(day, sessions, { kind: 'room', room: 'Hall', from: 560, until: 620 });
    expect(placed(plan, 'A')).toEqual([540, 60, 'Hall']);
    expect(plan.unresolved.map((u) => u.id)).toEqual(['A']);
    expect(placed(plan, 'B')).toEqual([620, 30, 'Hall']);
  });

  it('7: nothing is moved past the end of the day', () => {
    const plan = solve(day, [make('A', 540, 30), make('B', 680, 40, { minDuration: 30, people: ['Ada'] })], { kind: 'person', person: 'Ada', until: 690 });
    expect(placed(plan, 'B')).toEqual([690, 30, 'Hall']);
    expect(plan.changes[0].reasons).toEqual(['Ada arrives at 11:30.', 'Cut 10 min so the day still ends by 12:00.']);
  });
});

describe('solve', () => {
  it('lists an impossible session as unresolved and leaves it in place', () => {
    const sessions = [make('A', 540, 30), make('B', 660, 60, { people: ['Ada'] })];
    const plan = solve(day, sessions, { kind: 'person', person: 'Ada', until: 700 });
    expect(placed(plan, 'B')).toEqual([660, 60, 'Hall']);
    expect(plan.changes).toEqual([]);
    expect(plan.unresolved).toEqual([{ id: 'B', title: 'Talk B', reason: 'Ada arrives at 11:40. No workable slot was found.' }]);
  });

  it('flags a fixed session that the disruption runs into', () => {
    const plan = solve(day, [make('A', 540, 30), make('L', 570, 30, { fixed: true })], overrun('A', 10));
    expect(plan.unresolved).toEqual([{ id: 'L', title: 'Talk L', reason: 'Hall is in use until 09:40 (Talk A). It is fixed, so it stays where it is.' }]);
  });

  it('allows a slip on a fixed session and flags one that passes the end of the day', () => {
    const late = solve(day, [make('L', 600, 30, { fixed: true }), make('B', 630, 30)], { kind: 'late', sessionId: 'L', minutes: 10 });
    expect(late.headline).toBe('Talk L starts 10 min late');
    expect([placed(late, 'L')[0], placed(late, 'B')[0]]).toEqual([610, 640]);
    expect(late.unresolved).toEqual([]);
    expect(solve(day, [make('A', 660, 60)], overrun('A', 5)).unresolved.map((u) => u.id)).toEqual(['A']);
  });

  it('handles published times off the 5-minute grid without waiting longer than needed', () => {
    const plan = solve(day, [make('A', 540, 32), make('B', 573, 30)], overrun('A', 10));
    expect(placed(plan, 'B')).toEqual([582, 30, 'Hall']);
  });

  it('ignores fields that belong to another kind of disruption', () => {
    const sessions = [make('A', 540, 30, { people: ['Ada'] }), make('B', 580, 30)];
    const plan = solve(day, sessions, { kind: 'person', person: 'Ada', until: 550, sessionId: 'A', from: 600 });
    expect(placed(plan, 'A')).toEqual([550, 30, 'Hall']);
  });

  it('does not mutate its input and gives the same output for the same input', () => {
    const before = structuredClone([sampleMeta, sample]);
    const first = solve(sampleMeta, sample, overrun('EVT-1', 15));
    expect([sampleMeta, sample]).toEqual(before);
    expect(solve(sampleMeta, sample, overrun('EVT-1', 15))).toEqual(first);
    expect(solve(sampleMeta, [...sample].reverse(), overrun('EVT-1', 15)).changes).toEqual(first.changes);
  });

  it('never breaks a rule on 200 random days', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const { event, sessions, d } = randomDay(r, {
        count: r.int(6, 14), dayEnd: 900, durations: [20, 30, 45, 60], rooms: threeRooms, crew: ['Ada', 'Bo', 'Cy', 'Di', 'Ed', 'Flo'],
      });
      expect(sessions.length).toBeGreaterThanOrEqual(6);
      expectRulesHold(event, sessions, d, solve(event, sessions, d));
    }
  });

  it('matches an exhaustive search on 60 random tiny days', () => {
    let repaired = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed + 1000);
      const { event, sessions, d } = randomDay(r, {
        count: r.int(3, 5), dayEnd: 660, durations: [20, 25, 30, 35], rooms: threeRooms.slice(0, 2), crew: ['Ada', 'Bo', 'Cy'], fixed: 0.1,
      });
      const movable = sessions.filter((s) => !isLocked(sessions, s, d));
      movable.slice(4).forEach((s) => { s.fixed = true; });
      const cost = planCost(sessions, d, solve(event, sessions, d));
      expect({ seed, cost }).toEqual({ seed, cost: bruteForceCost(event, sessions, d) });
      if (cost) repaired++;
    }
    expect(repaired).toBeGreaterThan(20);
  });

  it.each([
    ['Main Hall', 655, 960, 177.5], ['Harbour Room', 600, 1050, 212.5], ['Studio', 600, 1050, 95], ['Studio', 540, 1050, 180],
  ])('finds the cheapest repair when %s closes for a long stretch (%i to %i)', (room, from, until, cost) => {
    const d = { kind: 'room', room, from, until };
    const plan = solve(sampleMeta, sample, d);
    expectRulesHold(sampleMeta, sample, d, plan);
    expect(planCost(sample, d, plan)).toBe(cost);
  });

  it.each([[20, 3, 8, 1000], [60, 12, 50, 3000]])('solves packed days of %i sessions in %i rooms with a 240 min slip in time', (count, rooms, crew, limit) => {
    for (let seed = 1; seed <= 8; seed++) {
      const { event, sessions, d } = packedDay(seed, count, rooms, crew);
      expect(sessions).toHaveLength(count);
      // A busy machine can stall any one run, so a day only fails if three runs in a row are slow.
      let plan;
      let took = Infinity;
      for (let run = 0; run < 3 && took >= limit; run++) {
        const began = performance.now();
        plan = solve(event, sessions, d);
        took = performance.now() - began;
      }
      expect(took).toBeLessThan(limit);
      expectRulesHold(event, sessions, d, plan);
    }
  }, 60000);
});

describe('validateDisruption', () => {
  const check = (d) => validateDisruption(sampleMeta, sample, d);

  it('accepts valid input', () => {
    expect(check(overrun('EVT-1', 5))).toBeNull();
    expect(check({ kind: 'late', sessionId: 'EVT-1', minutes: 240 })).toBeNull();
    expect(check({ kind: 'person', person: 'Asha Rao', until: 700 })).toBeNull();
    expect(check({ kind: 'room', room: 'Studio', from: 600, until: 660 })).toBeNull();
  });

  it.each([
    [null], [{ kind: 'fire' }], [overrun('EVT-99', 15)], [overrun('EVT-1', 0)], [overrun('EVT-1', 245)], [overrun('EVT-1', 12)],
    [overrun('EVT-1', '15')], [{ kind: 'late', sessionId: 'EVT-1', minutes: -5 }],
    [{ kind: 'person', person: 'Nobody', until: 700 }], [{ kind: 'person', person: 'Asha Rao' }],
    [{ kind: 'room', room: 'Roof', from: 600, until: 660 }], [{ kind: 'room', room: 'Studio', from: 600, until: 600 }],
    [{ kind: 'room', room: 'Studio', from: 600, until: 590 }], [{ kind: 'room', room: 'Studio', until: 590 }],
  ])('rejects %j', (d) => {
    expect(check(d)).toEqual(expect.any(String));
    expect(() => solve(sampleMeta, sample, d)).toThrow();
  });
});

it('formats minutes as a clock time', () => {
  expect([fmt(545), fmt(0), fmt(1439)]).toEqual(['09:05', '00:00', '23:59']);
});
