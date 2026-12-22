import api, { route } from '@forge/api';
import { fmt } from './solver.js';

const TAG = 'running-late'; // issue label and issue property key
const PARALLEL_WRITES = 5;

// An error whose message is safe and useful to show to the user.
export class UserError extends Error {}

async function call(path, method = 'GET', body) {
  const send = () => api.asUser().requestJira(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  let res = await send();
  if (res.status === 429) {
    const wait = Number(res.headers?.get('Retry-After')) || 1;
    await new Promise((done) => setTimeout(done, Math.min(wait, 5) * 1000));
    res = await send();
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // An error page instead of JSON: the status says enough.
  }
  if (!res.ok) throw jiraError(res.status, data);
  return data;
}

function jiraError(status, data) {
  // Bulk create returns a list of errors, one per issue, often all the same.
  const sources = Array.isArray(data?.errors) ? data.errors.map((e) => e.elementErrors) : [data];
  const details = new Set(sources.flatMap((s) => [
    ...(s?.errorMessages ?? []),
    ...Object.entries(s?.errors ?? {}).map(([field, text]) => `${field}: ${text}`),
  ]));
  const fallback = {
    401: 'You are not signed in to Jira, or the app is not authorised.',
    403: 'You do not have permission to do this in Jira.',
    404: 'The issue or project was not found, or you cannot see it.',
    429: 'Jira is limiting requests. Wait a moment and try again.',
  }[status] ?? `Jira returned an error (${status}).`;
  const error = new UserError(details.size ? `Jira said: ${[...details].join(' ')}` : fallback);
  error.status = status;
  return error;
}

// Runs `write` on every item, five at a time. Stops after a batch with a failure unless `keepGoing`.
export async function writeAll(items, write, keepGoing = false) {
  const done = [];
  const failed = [];
  for (let i = 0; i < items.length && (keepGoing || !failed.length); i += PARALLEL_WRITES) {
    const batch = items.slice(i, i + PARALLEL_WRITES);
    const results = await Promise.allSettled(batch.map(write));
    results.forEach((r, n) => {
      if (r.status === 'fulfilled') done.push(batch[n]);
      else failed.push({ item: batch[n], error: r.reason });
    });
  }
  return { done, failed };
}

const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (lines) => ({ type: 'doc', version: 1, content: lines.map(paragraph) });

export const slot = (s) => `${fmt(s.start)}-${fmt(s.start + s.duration)}`;

const describe = (s) => doc([[slot(s), s.room, s.people.join(', ')].filter(Boolean).join(' · ')]);

const property = ({ start, duration, minDuration, room, people, attendees, fixed }) => [
  { key: TAG, value: { start, duration, minDuration, room, people, attendees, fixed } },
];

export async function getProject(idOrKey) {
  const { id, key } = await call(route`/rest/api/3/project/${idOrKey}`);
  return { id, key };
}

async function pickIssueType(projectId) {
  const data = await call(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes`);
  const name = (t) => (t.untranslatedName ?? t.name).toLowerCase();
  const types = (data.issueTypes ?? []).filter((t) => !t.subtask && !(t.hierarchyLevel > 0) && name(t) !== 'epic');
  const type = types.find((t) => name(t) === 'task') ?? types[0];
  if (!type) throw new UserError('You cannot create issues in this project, or it has no issue type to use for sessions.');
  return type.id;
}

// Creates one issue per session (Jira allows 50 per call) and returns the keys. All or nothing.
export async function createSessions(projectId, sessions) {
  const issuetype = { id: await pickIssueType(projectId) };
  const data = await call(route`/rest/api/3/issue/bulk`, 'POST', {
    issueUpdates: sessions.map((s) => ({
      fields: { project: { id: String(projectId) }, issuetype, summary: s.title, description: describe(s), labels: [TAG] },
      properties: property(s),
    })),
  });
  const keys = (data.issues ?? []).map((i) => i.key);
  if (data.errors?.length || keys.length !== sessions.length) {
    const left = await deleteSessions(keys);
    const error = jiraError(400, data);
    if (left.failed.length) error.message += ` Some issues were created and could not be removed: ${left.failed.map((f) => f.item).join(', ')}.`;
    throw error;
  }
  return keys;
}

// Deleted issues, and issues the user cannot see, are left out.
export async function fetchSessions(keys) {
  const sessions = [];
  for (let i = 0; i < keys.length; i += 100) {
    const data = await call(route`/rest/api/3/issue/bulkfetch`, 'POST', {
      issueIdsOrKeys: keys.slice(i, i + 100),
      fields: ['summary'],
      properties: [TAG],
    });
    if (data.issueErrors?.length) throw new UserError('Jira could not return every session. Try again.');
    for (const issue of data.issues ?? []) {
      const saved = issue.properties?.[TAG];
      if (saved) sessions.push({ id: issue.key, title: issue.fields.summary, ...saved });
    }
  }
  return sessions.sort((a, b) => a.start - b.start || a.room.localeCompare(b.room));
}

// One request, so an issue gets its new times, description and comment together or not at all.
export function updateSession(session, commentLines) {
  return call(route`/rest/api/3/issue/${session.id}`, 'PUT', {
    fields: { summary: session.title, description: describe(session) },
    properties: property(session),
    ...(commentLines && { update: { comment: [{ add: { body: doc(commentLines) } }] } }),
  });
}

export function deleteSessions(keys) {
  return writeAll(keys, async (key) => {
    try {
      await call(route`/rest/api/3/issue/${key}`, 'DELETE');
    } catch (error) {
      if (error.status !== 404) throw error; // already gone
    }
  }, true);
}
