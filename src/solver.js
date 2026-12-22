const STEP = 5;
const MAX_LANES = 6;
// Comparisons allowed per search pass. Together they keep a 60-session, 12-room day around a second.
const BUDGET = { narrow: 2e7, clashes: 2e6, wide: 2e7 };
// Stands for "left where it is, unresolved": it overlaps nothing, so it always fits.
const NOWHERE = { start: Infinity, duration: 0, cost: 1000 };
const COST = { changed: 10, delay: 1, trim: 1.5, room: 15 };

export function fmt(minutes) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

const endOf = (s) => s.start + s.duration;
const overlaps = (a, b) => a.start < endOf(b) && b.start < endOf(a);
const sharedPeople = (a, b) => [...new Set(a.people)].filter((p) => b.people.includes(p));
const byStart = (a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const names = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

const isUnavailable = (s, d) => d?.kind === 'person' && s.start < d.until && s.people.includes(d.person);
const isClosed = (s, d) => d?.kind === 'room' && s.room === d.room && s.start < d.until && endOf(s) > d.from;
const breaksAlone = (event, s, d) => endOf(s) > event.dayEnd || isUnavailable(s, d) || isClosed(s, d);
const clashes = (a, b) => overlaps(a, b) && (a.room === b.room || sharedPeople(a, b).length > 0);

export function validateDisruption(event, sessions, disruption) {
  const d = disruption;
  const isTime = (t) => Number.isInteger(t) && t >= 0 && t <= 1440;
  switch (d?.kind) {
    case 'overrun':
    case 'late':
      if (!sessions.some((s) => s.id === d.sessionId)) return 'That session is not in the schedule.';
      if (!Number.isInteger(d.minutes) || d.minutes < 5 || d.minutes > 240 || d.minutes % 5) {
        return 'Minutes must be between 5 and 240, in steps of 5.';
      }
      return null;
    case 'person':
      if (!sessions.some((s) => s.people.includes(d.person))) return 'That person is not in the schedule.';
      if (!isTime(d.until)) return 'Give a valid arrival time.';
      return null;
    case 'room':
      if (!event.rooms.some((r) => r.name === d.room)) return 'That room is not part of this event.';
      if (!isTime(d.from) || !isTime(d.until)) return 'Give valid start and end times.';
      if (d.until <= d.from) return 'The end time must be after the start time.';
      return null;
    default:
      return 'Choose what happened: runs over, starts late, person delayed or room out of action.';
  }
}

export function findConflicts(event, sessions, disruption) {
  const d = disruption;
  const sorted = [...sessions].sort(byStart);
  const conflicts = [];
  const add = (type, involved, text) => conflicts.push({ type, sessionIds: involved.map((s) => s.id), text });
  sorted.forEach((a, i) => {
    if (isUnavailable(a, d)) add('unavailable', [a], `${d.person} arrives at ${fmt(d.until)}, but ${a.title} starts at ${fmt(a.start)}.`);
    if (isClosed(a, d)) add('closed', [a], `${a.title} is in ${a.room}, which is out of action from ${fmt(d.from)} to ${fmt(d.until)}.`);
    if (endOf(a) > event.dayEnd) add('dayEnd', [a], `${a.title} ends at ${fmt(endOf(a))}, after the day ends at ${fmt(event.dayEnd)}.`);
    for (const b of sorted.slice(i + 1)) {
      if (!overlaps(a, b)) continue;
      if (a.room === b.room) add('room', [a, b], `${a.title} and ${b.title} are both in ${a.room} at ${fmt(b.start)}.`);
      const people = sharedPeople(a, b);
      if (people.length) add('person', [a, b], `${names(people)} ${people.length > 1 ? 'are' : 'is'} needed in both ${a.title} and ${b.title} at ${fmt(b.start)}.`);
    }
  });
  return conflicts;
}

const isTimingSlip = (d) => d.kind === 'overrun' || d.kind === 'late';

function disrupt(sessions, d) {
  return sessions.map((s) => {
    if (!isTimingSlip(d) || s.id !== d.sessionId) return { ...s };
    return d.kind === 'overrun' ? { ...s, duration: s.duration + d.minutes } : { ...s, start: s.start + d.minutes };
  });
}

function headlineFor(sessions, d) {
  const title = sessions.find((s) => s.id === d.sessionId)?.title;
  if (d.kind === 'overrun') return `${title} runs ${d.minutes} min over`;
  if (d.kind === 'late') return `${title} starts ${d.minutes} min late`;
  if (d.kind === 'person') return `${d.person} arrives at ${fmt(d.until)}`;
  return `${d.room} is out of action from ${fmt(d.from)} to ${fmt(d.until)}`;
}

// Every placement of `s` that is legal next to the sessions that cannot move, plus NOWHERE, cheapest first.
function placements(event, s, immovable, d, offsets) {
  const rooms = [s.room, ...event.rooms.filter((r) => r.name !== s.room && r.capacity >= s.attendees).map((r) => r.name)];
  const options = [NOWHERE];
  for (const room of rooms) {
    const moved = room !== s.room;
    const blockers = immovable.filter((o) => o.room === room || sharedPeople(o, s).length);
    for (let duration = s.duration; duration === s.duration || duration >= s.minDuration; duration -= STEP) {
      for (let start = s.start; start + duration <= event.dayEnd; start++) {
        if (start !== s.start && !offsets.has(start % STEP)) continue;
        const delay = start - s.start;
        const trim = s.duration - duration;
        const cost = delay || trim || moved ? COST.changed + delay * COST.delay + trim * COST.trim + (moved ? COST.room : 0) : 0;
        if (cost >= NOWHERE.cost) break;
        const option = { start, duration, room, people: s.people, cost };
        if (!blockers.some((o) => overlaps(o, option)) && !breaksAlone(event, option, d)) options.push(option);
      }
    }
  }
  return options.sort((a, b) => a.cost - b.cost);
}

// Returns one entry of `optionsFor[j]` per movable session.
function search(movable, optionsFor) {
  const shares = movable.map((a) => movable.map((b) => sharedPeople(a, b).length > 0));
  // Counting comparisons, not time, keeps a long search bounded and its answer repeatable.
  let work = 0;
  const collide = (a, i, b, j) => {
    work++;
    return overlaps(a, b) && (a.room === b.room || shares[i][j]);
  };
  const fits = (option, j, picks) => picks.every((p, i) => i === j || !collide(p, i, option, j));
  const costOf = (at) => at.reduce((total, i, k) => total + optionsFor[k][i].cost, 0);
  const cheapestOfAll = movable.map(() => 0);
  let best = { picks: movable.map(() => NOWHERE), bound: Infinity };

  // Beam search in start order. `first[k]` is the cheapest option of session k that still fits, so
  // `bound` (cost so far plus the cheapest option of every session still to place) never
  // overstates the final cost, and a state that cannot beat the best plan so far is dropped.
  const beamSearch = (width, budget) => {
    const begun = work;
    let beam = [{ picks: [], first: cheapestOfAll, bound: costOf(cheapestOfAll), lost: 0 }];
    for (let j = 0; j < movable.length; j++) {
      // One lane per number of unresolved sessions. Giving up a session looks expensive early on,
      // and in a single lane it would be crowded out even when it later turns out cheapest.
      const lanes = [];
      const share = begun + (budget * (j + 1)) / movable.length;
      for (const state of beam) {
        if (lanes.length && work > share) break;
        let tried = 0;
        const others = state.bound - optionsFor[j][state.first[j]].cost;
        for (let at = state.first[j]; at < optionsFor[j].length; at++) {
          const option = optionsFor[j][at];
          if (others + option.cost >= best.bound) break;
          const lost = state.lost + (option === NOWHERE);
          const lane = (lanes[lost] ??= []);
          if (others + option.cost >= (lane[width - 1]?.bound ?? Infinity)) continue;
          if (option !== NOWHERE && tried === width) continue;
          if (!fits(option, j, state.picks)) continue;
          if (option !== NOWHERE) tried++;
          const picks = [...state.picks, option];
          const first = state.first.map((from, k) => {
            if (k < j) return from;
            if (k === j) return at;
            if (!collide(option, j, optionsFor[k][from], k)) return from;
            do from++; while (!fits(optionsFor[k][from], k, picks));
            return from;
          });
          const bound = costOf(first);
          if (bound < best.bound) lane.push({ picks, first, bound, lost });
        }
        for (const lane of lanes) lane?.sort((a, b) => a.bound - b.bound).splice(width);
      }
      beam = lanes.flat().sort((a, b) => a.bound - b.bound).slice(0, width * MAX_LANES);
    }
    if (beam.length) best = beam[0];
  };

  // Starts from everyone's cheapest option and settles one clash at a time. Two sessions cannot
  // both hold a room (or a person) in the same minute, so one branch bans the first from that
  // minute and the other bans the second. Taking the cheapest branch first means the first plan
  // without a clash is the best there is. Returns false if the budget ran out first.
  const settleClashes = (budget) => {
    const limit = work + budget;
    const nextOption = ({ at, bans }, k, ban) => {
      const all = [...bans[k], ban];
      const banned = (o) => {
        work++;
        return all.some((b) => o.start <= b.minute && b.minute < endOf(o) && (!b.room || b.room === o.room));
      };
      let i = at[k];
      while (banned(optionsFor[k][i])) i++;
      return i;
    };
    const open = [{ at: cheapestOfAll, bans: movable.map(() => []), bound: costOf(cheapestOfAll) }];
    while (open.length) {
      const node = open.pop();
      if (node.bound >= best.bound) return true;
      if (work > limit) return false;
      const picks = node.at.map((i, k) => optionsFor[k][i]);
      // Split on the clash that raises the cost most, whichever way it is settled.
      let split = null;
      picks.forEach((a, i) => picks.slice(0, i).forEach((b, j) => {
        if (!collide(a, i, b, j)) return;
        const minute = Math.min(endOf(a), endOf(b)) - 1;
        const ban = { minute, room: shares[i][j] ? null : a.room };
        const branches = [i, j].map((k) => {
          const at = nextOption(node, k, ban);
          return { k, at, ban, rise: optionsFor[k][at].cost - picks[k].cost };
        });
        const rises = branches.map((x) => x.rise);
        const score = Math.min(...rises) * 10000 + Math.max(...rises);
        if (!split || score > split.score) split = { score, branches };
      }));
      if (!split) {
        best = { picks, bound: node.bound };
        return true;
      }
      for (const { k, at, ban, rise } of split.branches) {
        const bound = node.bound + rise;
        if (bound >= best.bound) continue;
        const child = { at: node.at.with(k, at), bans: node.bans.with(k, [...node.bans[k], ban]), bound };
        let [low, high] = [0, open.length];
        while (low < high) {
          const middle = (low + high) >> 1;
          if (open[middle].bound >= bound) low = middle + 1;
          else high = middle;
        }
        open.splice(low, 0, child);
      }
    }
    return true;
  };

  // Each pass can only beat the last, and each finished plan prunes the next. The wide beam only
  // helps when the clash search ran out of budget, so the best plan is not known yet.
  beamSearch(1, Infinity);
  beamSearch(30, BUDGET.narrow);
  if (!settleClashes(BUDGET.clashes)) beamSearch(movable.length > 20 ? 100 : 300, BUDGET.wide);

  // Settle each session into its cheapest free spot, so no change is larger than it needs to be.
  const { picks } = best;
  for (let improved = true; improved;) {
    improved = false;
    picks.forEach((pick, j) => {
      const cheapest = optionsFor[j].find((option) => fits(option, j, picks));
      if (cheapest.cost < pick.cost) {
        picks[j] = cheapest;
        improved = true;
      }
    });
  }
  return picks;
}

const describe = (s, blocker) => {
  const when = `${blocker.start > s.start ? `from ${fmt(blocker.start)} to` : 'until'} ${fmt(endOf(blocker))}`;
  if (blocker.room === s.room) return `${s.room} is in use ${when} (${blocker.title}).`;
  const people = sharedPeople(s, blocker);
  return `${names(people)} ${people.length > 1 ? 'are' : 'is'} on stage in ${blocker.room} ${when}.`;
};

// Why `s` cannot sit where it is, given the other sessions and the disruption.
function blockersOf(event, s, others, d) {
  const reasons = [];
  if (isUnavailable(s, d)) reasons.push(`${d.person} arrives at ${fmt(d.until)}.`);
  if (isClosed(s, d)) reasons.push(`${s.room} is out of action until ${fmt(d.until)}.`);
  for (const o of others) if (clashes(o, s)) reasons.push(describe(s, o));
  if (endOf(s) > event.dayEnd) reasons.push(`It would end at ${fmt(endOf(s))}, after the day ends at ${fmt(event.dayEnd)}.`);
  return reasons;
}

function trimReason(event, s, trimmed, others, original, d) {
  const cut = `Cut ${trimmed} min so`;
  const longer = { ...s, duration: s.duration + STEP };
  const next = others.filter((o) => clashes(o, longer)).sort(byStart)[0];
  if (next) {
    const onTime = next.start === original.get(next.id).start;
    return `${cut} ${next.title} ${onTime ? 'still starts' : 'can start'} at ${fmt(next.start)}.`;
  }
  if (isClosed(longer, d)) return `${cut} it ends before ${s.room} goes out of action at ${fmt(d.from)}.`;
  return `${cut} the day still ends by ${fmt(event.dayEnd)}.`;
}

function reasonsFor(event, from, to, others, original, d) {
  const reasons = blockersOf(event, from, [], d);
  // Undoing one part of the change shows what forced that part.
  if (to.start > from.start) {
    const earlier = { ...to, start: Math.max(from.start, to.start - STEP) };
    reasons.push(...blockersOf(event, earlier, others, d));
  }
  if (to.room !== from.room) {
    reasons.push(...blockersOf(event, { ...to, room: from.room }, others, d));
    const { capacity } = event.rooms.find((r) => r.name === to.room);
    reasons.push(`Moved to ${to.room}, which is free and seats ${capacity} (${to.attendees} expected).`);
  }
  if (to.duration < from.duration) reasons.push(trimReason(event, to, from.duration - to.duration, others, original, d));
  return [...new Set(reasons)];
}

export function solve(event, sessions, disruption) {
  const d = disruption;
  const invalid = validateDisruption(event, sessions, d);
  if (invalid) throw new Error(invalid);

  const original = new Map(sessions.map((s) => [s.id, s]));
  const disrupted = disrupt(sessions, d);
  const slippedId = isTimingSlip(d) ? d.sessionId : null;
  const now = slippedId ? original.get(slippedId).start : d.kind === 'room' ? d.from : 0;
  const isImmovable = (s) => s.fixed || s.id === slippedId || original.get(s.id).start < now;
  const immovable = disrupted.filter(isImmovable).sort(byStart);
  const movable = disrupted.filter((s) => !isImmovable(s)).sort(byStart);

  // Published times may sit off the 5-minute grid, so allow starts that line up with any of them.
  const offsets = new Set([...disrupted.flatMap((s) => [s.start, endOf(s)]), d.until ?? 0].map((t) => t % STEP));
  const picks = search(movable, movable.map((s) => placements(event, s, immovable, d, offsets)));
  const placed = new Map(movable.map((s, j) => [s.id, picks[j]]).filter(([, pick]) => pick !== NOWHERE));

  const repaired = disrupted.map((s) => {
    const p = placed.get(s.id);
    return p ? { ...s, start: p.start, duration: p.duration, room: p.room } : s;
  });

  // Of two sessions that cannot move, the one that did not cause the clash needs the decision.
  const stuck = (s) => {
    if (!isImmovable(s)) return !placed.has(s.id);
    if (breaksAlone(event, s, d)) return true;
    return immovable.some((o) => o !== s && clashes(o, s) && (o.id === slippedId || (s.id !== slippedId && byStart(o, s) < 0)));
  };
  const unresolvedIds = new Set(disrupted.filter(stuck).map((s) => s.id));
  const whyStuck = (s) => {
    if (s.id === slippedId) return [];
    if (s.fixed) return ['It is fixed, so it stays where it is.'];
    return [isImmovable(s) ? 'It has already started.' : 'No workable slot was found.'];
  };
  const unresolved = disrupted.filter((s) => unresolvedIds.has(s.id)).sort(byStart).map((s) => ({
    id: s.id,
    title: s.title,
    reason: [...blockersOf(event, s, repaired.filter((o) => o.id !== s.id), d), ...whyStuck(s)].join(' '),
  }));

  const settled = repaired.filter((s) => isImmovable(s) || !unresolvedIds.has(s.id));
  const spot = ({ start, duration, room }) => ({ start, duration, room });
  const changes = [...repaired].sort(byStart).flatMap((to) => {
    const from = original.get(to.id);
    if (from.start === to.start && from.duration === to.duration && from.room === to.room) return [];
    const reasons = to.id === slippedId
      ? [d.kind === 'overrun' ? `Runs ${d.minutes} min over.` : `Starts ${d.minutes} min late.`]
      : reasonsFor(event, from, to, settled.filter((o) => o.id !== to.id), original, d);
    return [{ id: to.id, title: to.title, from: spot(from), to: spot(to), reasons }];
  });

  const finish = (list) => Math.max(...list.map(endOf));
  return {
    disruption: { ...d },
    headline: headlineFor(sessions, d),
    disrupted,
    conflicts: findConflicts(event, disrupted, d),
    sessions: repaired,
    changes,
    unresolved,
    summary: {
      changed: changes.length,
      untouched: sessions.length - changes.length,
      minutesTrimmed: changes.reduce((sum, c) => sum + Math.max(0, c.from.duration - c.to.duration), 0),
      peopleToTell: [...new Set(changes.flatMap((c) => original.get(c.id).people))].sort(),
      finishBefore: finish(sessions),
      finishAfter: finish(repaired),
    },
  };
}
