import { kvs } from '@forge/kvs';
import { sampleMeta, sampleSessions } from './sample.js';
import { solve, validateDisruption } from './solver.js';
import { UserError, createSessions, deleteSessions, fetchSessions, slot, updateSession, writeAll } from './jira.js';

const MAX_VALUE_BYTES = 240 * 1024; // Forge KVS limit for one value
const MAX_SESSIONS = 100;

const eventKey = (project) => `event:${project.id}`;
const proposalKey = (project) => `proposal:${project.id}`;
const undoKey = (project) => `undo:${project.id}`;

async function put(key, value) {
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_VALUE_BYTES) {
    throw new UserError('This event is too large to save. Remove some sessions or shorten their details.');
  }
  await kvs.set(key, value);
}

// Turns errors into { error }. Forge must see its own sign-in error to show the consent prompt.
export const guard = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (error) {
    if (error?.name === 'NEEDS_AUTHENTICATION_ERR') throw error;
    if (error instanceof UserError) return { error: error.message };
    console.error(error);
    return { error: 'Something went wrong. Try again.' };
  }
};

async function requireEvent(project) {
  const event = await kvs.get(eventKey(project));
  if (!event) throw new UserError('This project has no event yet. Open the Running Late page and load the sample event or start your own.');
  return event;
}

async function requireNoEvent(project) {
  if (await kvs.get(eventKey(project))) throw new UserError('This project already has an event. Remove it first.');
}

export const getLastProject = () => kvs.get('lastProject');
const setLastProject = ({ id, key }) => kvs.set('lastProject', { id, key });

export async function rememberProject(project) {
  if (await kvs.get(eventKey(project))) await setLastProject(project);
}

export async function readState(project) {
  const [event, proposal, undo] = await Promise.all([
    kvs.get(eventKey(project)),
    kvs.get(proposalKey(project)),
    kvs.get(undoKey(project)),
  ]);
  return {
    event: event?.meta ?? null,
    sessions: event ? await fetchSessions(event.keys) : [],
    proposal: proposal ?? null,
    undo: undo ? { headline: undo.headline } : null,
  };
}

async function startEvent(project, meta, keys) {
  await Promise.all([kvs.delete(proposalKey(project)), kvs.delete(undoKey(project))]);
  await setLastProject(project);
  await put(eventKey(project), { meta, keys });
}

// Creates issues and records their keys. If they cannot be recorded, the issues are removed again.
async function createAndRecord(project, sessions, record) {
  const keys = await createSessions(project.id, sessions);
  try {
    await record(keys);
  } catch (error) {
    await deleteSessions(keys);
    throw error;
  }
}

export async function loadSample(project) {
  await requireNoEvent(project);
  await createAndRecord(project, sampleSessions, (keys) => startEvent(project, sampleMeta, keys));
}

export async function createEvent(project, meta) {
  await requireNoEvent(project);
  await startEvent(project, { ...meta, sample: false }, []);
}

export async function removeEvent(project) {
  const event = await requireEvent(project);
  if (event.meta.sample) {
    const { failed } = await deleteSessions(event.keys);
    if (failed.length) {
      const keys = failed.map((f) => f.item);
      await put(eventKey(project), { ...event, keys });
      throw new UserError(`Could not delete ${keys.join(', ')}. ${reason(failed[0].error)}`);
    }
  }
  await Promise.all([eventKey, proposalKey, undoKey].map((key) => kvs.delete(key(project))));
}

// `check` validates the session against the event and returns the clean copy to save.
export async function saveSession(project, check) {
  const event = await requireEvent(project);
  const session = check(event.meta);
  // Any edit makes a waiting plan out of date.
  await kvs.delete(proposalKey(project));

  if (session.id) {
    const sessions = await fetchSessions(event.keys);
    if (!sessions.some((s) => s.id === session.id)) throw new UserError('That session is not part of this event any more.');
    const undo = await kvs.get(undoKey(project));
    // Undo would overwrite this edit.
    if (undo?.sessions.some((s) => s.id === session.id)) await kvs.delete(undoKey(project));
    await updateSession(session);
    return;
  }
  if (event.keys.length >= MAX_SESSIONS) throw new UserError(`An event can have up to ${MAX_SESSIONS} sessions.`);
  await createAndRecord(project, [session], async (keys) => {
    // ponytail: two people adding a session in the same instant can lose one key; use a key per session if that matters.
    const latest = await requireEvent(project);
    await put(eventKey(project), { ...latest, keys: [...latest.keys, ...keys] });
  });
}

const DISRUPTION_FIELDS = {
  overrun: { sessionId: 'string', minutes: 'number' },
  late: { sessionId: 'string', minutes: 'number' },
  person: { person: 'string', until: 'number' },
  room: { room: 'string', from: 'number', until: 'number' },
};

function cleanDisruption(input) {
  if (!Object.hasOwn(DISRUPTION_FIELDS, input?.kind)) throw new UserError('Choose what happened: overrun, late, person or room.');
  const clean = { kind: input.kind };
  for (const [field, type] of Object.entries(DISRUPTION_FIELDS[input.kind])) {
    const value = input[field];
    if (type === 'number' ? !Number.isInteger(value) : typeof value !== 'string' || !value) {
      throw new UserError(`"${field === 'sessionId' ? 'session' : field}" is missing or not valid.`);
    }
    clean[field] = value;
  }
  return clean;
}

export async function propose(project, input) {
  const { meta, keys } = await requireEvent(project);
  const disruption = cleanDisruption(input);
  const sessions = await fetchSessions(keys);
  const problem = validateDisruption(meta, sessions, disruption);
  if (problem) throw new UserError(problem);
  const plan = solve(meta, sessions, disruption);
  await put(proposalKey(project), plan);
  return plan;
}

export const discard = (project) => kvs.delete(proposalKey(project));

const reason = (error) => (error instanceof UserError ? error.message : 'Jira did not respond.');

// Writes every move or none. Each move is { before, after, comment }.
async function writeMoves(moves) {
  const { done, failed } = await writeAll(moves, (m) => updateSession(m.after, m.comment));
  if (!failed.length) return;
  // A 4xx means Jira refused the write. After anything else it may have gone through, so put those back too.
  const unsure = failed.filter((f) => !(f.error.status >= 400 && f.error.status < 500)).map((f) => f.item);
  const back = await writeAll(
    [...done, ...unsure],
    (m) => updateSession(m.before, ['Running Late: put back, because another session could not be updated.']),
    true,
  );
  const stuck = back.failed.map((f) => f.item.before.id);
  const error = new UserError(
    stuck.length
      ? `The update failed and these sessions may not be back to their old times: ${stuck.join(', ')}. Use Undo to try again. ${reason(failed[0].error)}`
      : `The update failed, so the schedule was left as it was. ${reason(failed[0].error)}`,
  );
  error.stuck = stuck.length > 0;
  throw error;
}

const same = (a, b) => a.start === b.start && a.duration === b.duration && a.room === b.room;

export async function apply(project) {
  const { keys } = await requireEvent(project);
  const plan = await kvs.get(proposalKey(project));
  if (!plan) throw new UserError('There is no plan to apply. Say what happened first.');
  if (!plan.changes.length) throw new UserError('This plan changes nothing, so there is nothing to apply.');

  const current = new Map((await fetchSessions(keys)).map((s) => [s.id, s]));
  const moves = plan.changes.map((change) => {
    const before = current.get(change.id);
    if (!before || !same(before, change.from)) throw new UserError('The schedule changed since this plan was made. Run it again.');
    return {
      before,
      after: { ...before, ...change.to },
      comment: [
        `Running Late: ${plan.headline}`,
        `${slot(change.from)} in ${change.from.room} is now ${slot(change.to)} in ${change.to.room}.`,
        ...change.reasons,
      ],
    };
  });

  // Saved before the writes, so Undo still works if this function is cut off half way.
  const previousUndo = await kvs.get(undoKey(project));
  await put(undoKey(project), { sessions: moves.map((m) => m.before), headline: plan.headline });
  try {
    await writeMoves(moves);
  } catch (error) {
    if (!error.stuck) {
      await (previousUndo ? kvs.set(undoKey(project), previousUndo) : kvs.delete(undoKey(project)))
        .catch((e) => console.error(e));
    }
    throw error;
  }
  await kvs.delete(proposalKey(project));
  return plan;
}

export async function undo(project) {
  const { keys } = await requireEvent(project);
  const saved = await kvs.get(undoKey(project));
  if (!saved) throw new UserError('There is nothing to undo.');
  const current = new Map((await fetchSessions(keys)).map((s) => [s.id, s]));
  const moves = saved.sessions
    .filter((s) => current.has(s.id) && !same(s, current.get(s.id)))
    .map(({ id, start, duration, room }) => ({
      before: current.get(id),
      after: { ...current.get(id), start, duration, room },
      comment: [`Running Late: undone (${saved.headline}).`, `Back to ${slot({ start, duration })} in ${room}.`],
    }));
  await writeMoves(moves);
  await Promise.all([kvs.delete(undoKey(project)), kvs.delete(proposalKey(project))]);
}
