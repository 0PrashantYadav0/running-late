import Resolver from '@forge/resolver';
import { UserError, requireEdit } from './jira.js';
import * as store from './store.js';

export { getSchedule, planFix, applyFix } from './actions.js';

const fail = (message) => {
  throw new UserError(message);
};

function text(value, what, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) fail(`${what} is missing.`);
  if (clean.length > max) fail(`${what} can be up to ${max} characters.`);
  return clean;
}

function whole(value, what, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) fail(`${what} must be a whole number from ${min} to ${max}.`);
  return value;
}

function list(value, what, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`Add ${min} to ${max} ${what}.`);
  return value;
}

function checkMeta(meta) {
  const name = text(meta?.name, 'The event name', 200);
  const dayStart = whole(meta.dayStart, 'The start of the day', 0, 1439);
  const dayEnd = whole(meta.dayEnd, 'The end of the day', 1, 1440);
  if (dayEnd <= dayStart) fail('The day must end after it starts.');
  const rooms = list(meta.rooms, 'rooms', 1, 20).map((room) => ({
    name: text(room?.name, 'A room name', 100),
    capacity: whole(room.capacity, 'Room capacity', 1, 1000000),
  }));
  if (new Set(rooms.map((r) => r.name.toLowerCase())).size < rooms.length) fail('Two rooms have the same name.');
  return { name, dayStart, dayEnd, rooms };
}

function checkSession(session, meta) {
  const title = text(session?.title, 'The session title', 200);
  if (/[\r\n]/.test(title)) fail('The session title must be on one line.');
  const start = whole(session.start, 'The start time', 0, 1439);
  const duration = whole(session.duration, 'The length', 1, 1440);
  const minDuration = whole(session.minDuration, 'The shortest length', 1, 1440);
  if (minDuration > duration) fail('The shortest length cannot be more than the length.');
  if (start < meta.dayStart || start + duration > meta.dayEnd) fail('The session must fit inside the event day.');
  if (!meta.rooms.some((r) => r.name === session.room)) fail('Choose one of the rooms of this event.');
  if (typeof session.fixed !== 'boolean') fail('Say whether the session is fixed.');
  const people = list(session.people, 'people', 0, 20).map((p) => text(p, 'A name', 100));
  return {
    ...(session.id != null && { id: text(session.id, 'The session id', 100) }),
    title,
    start,
    duration,
    minDuration,
    room: session.room,
    people: [...new Set(people)],
    attendees: whole(session.attendees, 'Expected attendance', 0, 1000000),
    fixed: session.fixed,
  };
}

const operations = {
  loadSample: (project) => store.loadSample(project),
  createEvent: (project, { meta }) => store.createEvent(project, checkMeta(meta)),
  removeEvent: (project) => store.removeEvent(project),
  saveSession: (project, { session }) => store.saveSession(project, (meta) => checkSession(session, meta)),
  solve: (project, { disruption }) => store.propose(project, disruption),
  apply: (project, { planId }) => store.apply(project, planId),
  undo: (project) => store.undo(project),
  discard: (project) => store.discard(project),
};

const resolver = new Resolver();

const define = (name, run) => resolver.define(name, store.guard(async ({ payload, context }) => {
  const project = context.extension?.project;
  if (!project?.id) fail('Open Running Late from a Jira project.');
  const result = await run(project, payload);
  const state = await store.readState(project);
  return result?.notice ? { ...state, notice: result.notice } : state;
}));

define('getState', (project) => store.rememberProject(project));
for (const [name, run] of Object.entries(operations)) {
  define(name, async (project, payload) => {
    await requireEdit(project.id);
    return run(project, payload);
  });
}

export const handler = resolver.getDefinitions();
