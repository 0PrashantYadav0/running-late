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

// An exact match wins, otherwise every option that contains the text.
function match(target, options) {
  const wanted = String(target ?? '').trim().toLowerCase();
  if (!wanted) throw new UserError('Say which session, person or room this is about.');
  const exact = options.filter((o) => o.names.some((n) => n.toLowerCase() === wanted));
  return exact.length ? exact : options.filter((o) => o.names[0].toLowerCase().includes(wanted));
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
