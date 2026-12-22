import { fmt } from '../../../src/solver.js';
import { h, icon } from './dom.js';

export function timeSelect(props, value, from, to, step = 5) {
  const times = new Set([value]);
  for (let t = from; t <= to; t += step) times.add(t);
  return h('select', { ...props, value: undefined },
    [...times].sort((a, b) => a - b).map((t) => h('option', { value: t, selected: t === value }, fmt(t))));
}

const field = (label, control, hint) =>
  h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));

// onSubmit returns an error string to keep the dialog open, or nothing to close it.
function openDialog({ title, body, submit, busy, danger, onSubmit }) {
  const alert = h('p', { class: 'alert', role: 'alert', hidden: true });
  const save = h('button', { class: danger ? 'button danger' : 'button primary', type: 'submit' }, submit);
  const cancel = h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Cancel');
  const form = h('form', {}, h('h2', { id: 'dialog-title' }, title), body, alert, h('div', { class: 'actions' }, save, cancel));
  const dialog = h('dialog', { 'aria-labelledby': 'dialog-title', onclose: () => dialog.remove() }, form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    alert.hidden = true;
    save.disabled = cancel.disabled = true;
    save.textContent = busy;
    const error = await onSubmit(form);
    if (!error) return dialog.close();
    save.disabled = cancel.disabled = false;
    save.textContent = submit;
    alert.textContent = error;
    alert.hidden = false;
  });
  dialog.addEventListener('cancel', (e) => { if (save.disabled) e.preventDefault(); });
  document.body.append(dialog);
  dialog.showModal();
}

export function sessionDialog({ event, session, sessions, onSave, onOpenIssue }) {
  const latest = Math.max(event.dayStart, ...sessions.map((s) => s.start + s.duration));
  const s = session ?? {
    title: '', start: Math.min(latest, event.dayEnd - 30), duration: 30, minDuration: 20, room: event.rooms[0].name, people: [], attendees: 0, fixed: false,
  };
  openDialog({
    title: session ? 'Edit session' : 'Add session',
    submit: session ? 'Save session' : 'Add session',
    busy: 'Saving',
    body: h('div', { class: 'fields' },
      field('Title', h('input', { name: 'title', required: true, maxlength: 200, value: s.title, class: 'wide' })),
      field('Starts at', timeSelect({ name: 'start' }, s.start, event.dayStart, event.dayEnd - 5)),
      field('Room', h('select', { name: 'room' }, event.rooms.map((r) => h('option', { value: r.name, selected: r.name === s.room }, r.name)))),
      field('Length in minutes', h('input', { name: 'duration', type: 'number', required: true, min: 5, max: 720, step: 5, value: s.duration })),
      field('Shortest it can be', h('input', { name: 'minDuration', type: 'number', required: true, min: 5, max: 720, step: 5, value: s.minDuration })),
      field('People on stage', h('input', { name: 'people', value: s.people.join(', '), class: 'wide' }), 'Separate names with commas.'),
      field('Expected audience', h('input', { name: 'attendees', type: 'number', required: true, min: 0, step: 1, value: s.attendees })),
      h('label', { class: 'check' }, h('input', { name: 'fixed', type: 'checkbox', checked: s.fixed }), h('span', {}, 'Fixed: never move or shorten')),
      session && h('p', { class: 'wide' }, h('button', { type: 'button', class: 'link', onclick: () => onOpenIssue(s.id) }, `Open ${s.id} in Jira`))),
    onSubmit: (form) => {
      const data = new FormData(form);
      const next = {
        ...(session && { id: session.id }),
        title: data.get('title').trim(),
        start: Number(data.get('start')),
        duration: Number(data.get('duration')),
        minDuration: Number(data.get('minDuration')),
        room: data.get('room'),
        people: [...new Set(data.get('people').split(',').map((p) => p.trim()).filter(Boolean))],
        attendees: Number(data.get('attendees')),
        fixed: data.has('fixed'),
      };
      if (!next.title) return 'Give the session a title.';
      if (next.minDuration > next.duration) return 'The shortest length cannot be more than the full length.';
      if (next.start + next.duration > event.dayEnd) return `This would end at ${fmt(next.start + next.duration)}, after the day ends at ${fmt(event.dayEnd)}.`;
      return onSave(next);
    },
  });
}

export function eventDialog({ onCreate }) {
  const rooms = h('div', { class: 'room-list' });
  const addRoom = (name = '', capacity = 100) => {
    const row = h('div', { class: 'room-row' },
      field('Room name', h('input', { name: 'room', required: true, maxlength: 60, value: name })),
      field('Seats', h('input', { name: 'capacity', type: 'number', required: true, min: 1, step: 1, value: capacity })),
      h('button', {
        type: 'button', class: 'button icon-only', 'aria-label': 'Remove room',
        onclick: () => { if (rooms.children.length > 1) { row.remove(); rooms.querySelector('input').focus(); } },
      }, icon('close')));
    rooms.append(row);
    return row;
  };
  addRoom('Main Hall', 200);
  openDialog({
    title: 'Start your own event',
    submit: 'Create event',
    busy: 'Creating',
    body: h('div', { class: 'fields' },
      field('Event name', h('input', { name: 'name', required: true, maxlength: 100, class: 'wide' })),
      field('Day starts', timeSelect({ name: 'dayStart' }, 540, 0, 1425, 15)),
      field('Day ends', timeSelect({ name: 'dayEnd' }, 1050, 15, 1425, 15)),
      h('fieldset', { class: 'wide' }, h('legend', {}, 'Rooms'), rooms,
        h('button', { type: 'button', class: 'link', onclick: () => addRoom().querySelector('input').focus() }, 'Add another room'))),
    onSubmit: (form) => {
      const data = new FormData(form);
      const names = data.getAll('room').map((n) => n.trim());
      const meta = {
        name: data.get('name').trim(),
        dayStart: Number(data.get('dayStart')),
        dayEnd: Number(data.get('dayEnd')),
        rooms: names.map((name, i) => ({ name, capacity: Number(data.getAll('capacity')[i]) })),
      };
      if (!meta.name) return 'Give the event a name.';
      if (meta.dayEnd <= meta.dayStart) return 'The day has to end after it starts.';
      if (names.some((n) => !n)) return 'Give every room a name.';
      if (new Set(names).size < names.length) return 'Two rooms have the same name.';
      return onCreate(meta);
    },
  });
}

export function removeDialog({ event, onRemove }) {
  openDialog({
    title: `Remove ${event.name}?`,
    body: h('p', {}, event.sample
      ? 'This also deletes the sample issues, if this project allows it. Sessions you added yourself stay in Jira.'
      : 'Running Late forgets this event. Its issues stay in Jira.'),
    submit: 'Remove event',
    busy: 'Removing',
    danger: true,
    onSubmit: onRemove,
  });
}

export function textDialog(text) {
  const area = h('textarea', { readonly: true, rows: 12, class: 'wide', 'aria-label': 'Update for the crew', value: text });
  const dialog = h('dialog', { 'aria-labelledby': 'dialog-title', onclose: () => dialog.remove() },
    h('h2', { id: 'dialog-title' }, 'Update for the crew'),
    h('p', {}, 'Your browser blocked copying. Select the text and copy it yourself.'),
    area,
    h('div', { class: 'actions' }, h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Close')));
  document.body.append(dialog);
  dialog.showModal();
  area.select();
}
