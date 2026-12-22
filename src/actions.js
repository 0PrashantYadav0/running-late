import { fmt } from './solver.js';
import { UserError, getProject, requireEdit, slot } from './jira.js';
import * as store from './store.js';

// Always asks Jira as the user, so nobody reads a schedule from a project they cannot open.
async function resolveProject(payload) {
  const wanted = payload.projectKey || payload.context?.jira?.projectKey || (await store.getLastProject())?.id;
  if (!wanted) throw new UserError('Which Jira project is the event in? Open the project, or give its key.');
  try {
    return await getProject(String(wanted));
  } catch (error) {
    if (error.status !== 404) throw error;
    throw new UserError('That Jira project was not found, or you cannot see it. Give the key of the project the event is in.');
  }
}

async function readEvent(project) {
  const state = await store.readState(project);
  if (!state.event) throw new UserError(`Project ${project.key} has no event yet. Open Running Late in that project and load the sample event, or name another project.`);
  return state;
}

const place = (s) => `${slot(s)} in ${s.room}`;

const planView = (plan) => ({
  planId: plan.id,
  headline: plan.headline,
  clashes: plan.conflicts.map((c) => c.text),
  changes: plan.changes.map((c) => ({
    session: `${c.title} (${c.id})`,
    from: place(c.from),
    to: place(c.to),
    reasons: c.reasons,
  })),
  unresolved: plan.unresolved.map((u) => ({ session: `${u.title} (${u.id})`, reason: u.reason })),
  sessionsUntouched: plan.summary.untouched,
  minutesTrimmed: plan.summary.minutesTrimmed,
  peopleToTell: plan.summary.peopleToTell,
  finish: `${fmt(plan.summary.finishAfter)} (was ${fmt(plan.summary.finishBefore)})`,
});

export const getSchedule = store.guard(async (payload) => {
  const project = await resolveProject(payload);
  const { event, sessions, proposal, undo } = await readEvent(project);
  return {
    projectKey: project.key,
    event: event.name,
    day: `${fmt(event.dayStart)}-${fmt(event.dayEnd)}`,
    rooms: event.rooms.map((r) => `${r.name} (seats ${r.capacity})`),
    sessions: sessions.map((s) => ({
      key: s.id,
      title: s.title,
      time: slot(s),
      room: s.room,
      people: s.people,
      ...(s.fixed && { fixed: true }),
    })),
    waitingProposal: proposal && planView(proposal),
    lastApplied: undo?.headline ?? null,
  };
});

const words = (text) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

// The first rule that finds anything wins: exact name, then part of a name, then a full name inside the text.
// Each is tried on the text as given, then without "the", then without a closing "session" or "room".
function match(target, options) {
  const given = String(target ?? '').trim().toLowerCase();
  if (!given) throw new UserError('Say which session, person or room this is about.');
  const plain = given.replace(/^the\s+/, '');
  const forms = [given, plain, plain.replace(/\s+(session|room)$/, '')];
  const rules = [
    ...forms.map((form) => (o) => o.names.some((n) => n.toLowerCase() === form)),
    ...forms.map((form) => (o) => o.names[0].toLowerCase().includes(form)),
    (o) => words(given).includes(words(o.names[0])),
  ];
  for (const rule of rules) {
    const found = options.filter(rule);
    if (found.length) return found;
  }
  return [];
}

const sessionOption = (s) => ({ value: s.id, names: [s.title, s.id], label: `${s.id}: ${s.title}, ${place(s)}` });
const nameOption = (name) => ({ value: name, names: [name], label: name });

function parseTime(value, what) {
  const [, hours, minutes] = /^(\d{1,2}):([0-5]\d)$/.exec(String(value ?? '').trim()) ?? [];
  if (!hours || Number(hours) > 24) throw new UserError(`Give "${what}" as a 24-hour time, for example 11:40.`);
  return Number(hours) * 60 + Number(minutes);
}

export const planFix = store.guard(async (payload) => {
  const project = await resolveProject(payload);
  await requireEdit(project.id);
  const kind = String(payload.kind ?? '').trim().toLowerCase();
  const { event, sessions } = await readEvent(project);

  const options = {
    overrun: () => sessions.map(sessionOption),
    late: () => sessions.map(sessionOption),
    person: () => [...new Set(sessions.flatMap((s) => s.people))].sort().map(nameOption),
    room: () => event.rooms.map((r) => nameOption(r.name)),
  };
  if (!Object.hasOwn(options, kind)) throw new UserError('"kind" must be overrun, late, person or room.');
  const all = options[kind]();
  const found = match(payload.target, all);
  if (found.length !== 1) {
    return {
      message: found.length ? 'Several match. Ask the user which one they mean.' : 'Nothing matches. Ask the user to pick one of these.',
      choices: (found.length ? found : all).map((o) => o.label),
    };
  }

  const [{ value }] = found;
  const disruption = {
    overrun: () => ({ kind, sessionId: value, minutes: Number(payload.minutes) }),
    late: () => ({ kind, sessionId: value, minutes: Number(payload.minutes) }),
    person: () => ({ kind, person: value, until: parseTime(payload.until, 'until') }),
    room: () => ({ kind, room: value, from: parseTime(payload.from, 'from'), until: parseTime(payload.until, 'until') }),
  }[kind]();
  const plan = await store.propose(project, disruption);
  return {
    projectKey: project.key,
    ...planView(plan),
    status: 'Proposed only. Nothing in Jira has changed. Show the changes with their reasons and ask before calling apply-fix.',
  };
});

export const applyFix = store.guard(async (payload) => {
  if (!payload.projectKey || !payload.planId) throw new UserError('apply-fix needs the projectKey and planId that plan-fix returned.');
  const project = await resolveProject(payload);
  await requireEdit(project.id);
  const plan = await store.apply(project, payload.planId);
  return { applied: true, projectKey: project.key, ...planView(plan) };
});
