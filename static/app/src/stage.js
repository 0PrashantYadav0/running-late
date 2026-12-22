import { fmt } from '../../../src/solver.js';
import { h, icon, plural } from './dom.js';

const endOf = (s) => s.start + s.duration;
const CLASH_LABEL = {
  room: 'Clash', person: 'Clash', unavailable: 'Not here', closed: 'Closed', dayEnd: 'Too late',
};

const blocks = new Map(); // id -> button, kept between renders so position changes animate
const layer = h('div', { class: 'blocks' });
const ghosts = h('div', { class: 'ghosts' });
let ghostPlan = null; // the plan whose old positions are taped out, so they fade in only once

function flagFor(session, view, plan) {
  if (!plan || view === 'published') return null;
  const d = plan.disruption;
  if (d.sessionId === session.id) {
    return { tone: 'cause', text: d.kind === 'overrun' ? `${d.minutes} min over` : `${d.minutes} min late` };
  }
  if (view === 'breaks') {
    const conflict = plan.conflicts.find((c) => c.sessionIds.includes(session.id));
    return conflict && { tone: 'clash', text: CLASH_LABEL[conflict.type] };
  }
  if (plan.unresolved.some((u) => u.id === session.id)) return { tone: 'clash', text: 'You decide' };
  const change = plan.changes.find((c) => c.id === session.id);
  if (!change) return null;
  const { from, to } = change;
  const later = to.start - from.start;
  const cut = from.duration - to.duration;
  const parts = [
    to.room !== from.room && `To ${to.room}`,
    later > 0 && `${later}${cut > 0 ? '' : ' min'} later`,
    cut > 0 && (later > 0 ? `${cut} cut` : `${cut} min cut`),
  ].filter(Boolean);
  return { tone: 'changed', text: parts.join(', ') };
}

export function renderStage({ event, sessions, original, view, plan, selected, onSelect, onEdit }) {
  const lane = new Map(event.rooms.map((r, i) => [r.name, i]));
  // The span covers every version of the day, so the axis holds still while blocks move.
  const everything = plan ? [...original, ...plan.disrupted, ...plan.sessions] : original;
  const first = Math.min(event.dayStart, ...everything.map((s) => s.start));
  const last = Math.max(event.dayEnd, ...everything.map(endOf));
  const place = (el, { start, duration, room }) => {
    el.style.setProperty('--x', (start - first) / (last - first));
    el.style.setProperty('--w', duration / (last - first));
    el.style.setProperty('--lane', lane.get(room) ?? 0);
    return el;
  };

  const d = view === 'published' ? null : plan?.disruption;
  const noteAt = d?.kind === 'room' ? d.from : d?.kind === 'person' ? d.until : null;
  const noteFlips = noteAt !== null && (noteAt - first) / (last - first) > .78;
  const underNote = (t) => noteAt !== null && (noteFlips ? t > noteAt - 150 && t < noteAt : t > noteAt - 25 && t < noteAt + 120);

  const hours = [];
  for (let t = Math.ceil(first / 60) * 60; t <= last; t += 60) hours.push(t);
  const hourMarks = hours.map((t) => {
    const el = place(h('div', { class: 'hour' }, !underNote(t) && h('span', {}, fmt(t))), { start: t, duration: 0 });
    el.classList.toggle('last', last - t < 25);
    return el;
  });

  const note = (text, at) => place(h('div', { class: noteFlips ? 'note flips' : 'note' }, text), at);
  const marks = [];
  if (d?.kind === 'room') {
    const closed = { start: d.from, duration: d.until - d.from, room: d.room };
    marks.push(place(h('div', { class: 'closed-band' }), closed), note(`${d.room} out until ${fmt(d.until)}`, closed));
  }
  if (d?.kind === 'person') {
    const arrival = { start: d.until, duration: 0 };
    marks.push(place(h('div', { class: 'arrival' }), arrival), note(`${d.person} arrives ${fmt(d.until)}`, arrival));
  }

  const changeOrder = new Map((plan?.changes ?? []).map((c, i) => [c.id, i]));
  const inOrder = [...sessions].sort((a, b) => a.start - b.start);
  for (const s of sessions) {
    let el = blocks.get(s.id);
    if (!el) {
      el = h('button', { type: 'button', class: 'block', id: `block-${s.id}` });
      blocks.set(s.id, el);
      layer.append(el);
    }
    el.onclick = () => onSelect(s);
    el.ondblclick = () => onEdit(s);

    const flag = flagFor(s, view, plan);
    const under = inOrder.slice(0, inOrder.indexOf(s)).filter((o) => o.room === s.room && endOf(o) > s.start).length;
    const range = `${fmt(s.start)} to ${fmt(endOf(s))}`;
    const label = [
      `${s.title}, ${range}, ${s.room}`, s.people.join(', '), s.fixed && 'Fixed', flag?.text,
    ].filter(Boolean).join('. ');

    place(el, s);
    el.style.setProperty('--under', under);
    el.style.setProperty('--order', view === 'fix' ? changeOrder.get(s.id) ?? 0 : 0);
    const inConflict = view === 'breaks' && plan.conflicts.some((c) => c.sessionIds.includes(s.id));
    el.className = ['block', s.fixed && 'fixed', flag?.tone, inConflict && 'in-conflict', plan && view !== 'published' && !flag && 'quiet', selected === s.id && 'selected'].filter(Boolean).join(' ');
    el.title = label;
    el.setAttribute('aria-label', label);
    el.setAttribute('aria-pressed', selected === s.id);

    const over = d?.kind === 'overrun' && d.sessionId === s.id ? h('span', { class: 'over' }) : null;
    over?.style.setProperty('--share', d.minutes / s.duration);
    el.replaceChildren(...[
      over,
      h('span', { class: 'time' }, s.fixed && icon('lock'), fmt(s.start), h('span', { class: 'until' }, `to ${fmt(endOf(s))}`)),
      h('strong', {}, s.title),
      flag
        ? h('span', { class: 'flag' }, flag.tone === 'clash' && icon('clash'),
          h('span', {}, flag.text.split(/( min)/).map((part) => (part === ' min' ? h('span', { class: 'min' }, part) : part))))
        : h('span', { class: 'people' }, s.people.join(', ')),
    ].filter(Boolean));
  }
  const ids = new Set(sessions.map((s) => s.id));
  for (const [id, el] of blocks) if (!ids.has(id)) { el.remove(); blocks.delete(id); }

  const taped = view === 'fix' ? plan : null;
  if (taped !== ghostPlan) {
    ghostPlan = taped;
    ghosts.replaceChildren(...(taped?.changes ?? []).map((c) => place(h('div', { class: 'ghost' }), c.from)));
  }

  const grid = h('div', { class: 'grid' }, hourMarks,
    event.rooms.map((r) => place(h('div', { class: 'lane' }), { start: first, duration: 0, room: r.name })),
    marks);
  const stage = document.querySelector('.stage');
  stage.style.setProperty('--lanes', event.rooms.length);
  stage.querySelector('.rooms').replaceChildren(...event.rooms.map((r) => h('div', {}, h('strong', {}, r.name), h('span', {}, `seats ${r.capacity}`))));
  const floor = stage.querySelector('.floor');
  floor.querySelector('.grid')?.remove();
  floor.prepend(grid);
  if (!layer.isConnected) floor.append(ghosts, layer);
  floor.querySelector('.no-sessions')?.remove();
  if (!sessions.length) floor.append(h('p', { class: 'no-sessions' }, 'No sessions yet. Add the first one to start the day.'));
  stage.setAttribute('aria-label', `Timeline, ${plural(sessions.length, 'session')} in ${plural(event.rooms.length, 'room')}`);
}

export const highlight = (ids) => {
  for (const [id, el] of blocks) el.classList.toggle('lit', ids.includes(id));
};
