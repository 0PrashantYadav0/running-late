import { beforeEach, expect, test, vi } from 'vitest';

const kv = new Map();
const issues = new Map();
const requests = [];
let refuse; // (request) => status, or undefined to let it through
let failInBulk; // how many issues a bulk create refuses
let nextKey;
let running;
let mostRunning;

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (key) => structuredClone(kv.get(key)),
    set: async (key, value) => void kv.set(key, JSON.parse(JSON.stringify(value))),
    delete: async (key) => void kv.delete(key),
  },
}));

// A small Jira: just the endpoints the app uses.
function jira(path, { method, body }) {
  const data = body && JSON.parse(body);
  const key = path.split('/')[5];
  if (path.endsWith('/issuetypes')) {
    return [200, { issueTypes: [
      { id: '1', name: 'Epic', hierarchyLevel: 1 },
      { id: '2', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
      { id: '3', name: 'Story' },
      { id: '4', name: 'Task' },
    ] }];
  }
  if (path.includes('/project/')) {
    return ['EVT', '10'].includes(key) ? [200, { id: '10', key: 'EVT' }] : [404, { errorMessages: ['No project'] }];
  }
  if (path.endsWith('/issue/bulk')) {
    const created = data.issueUpdates.map(({ fields, properties }) => {
      const id = `EVT-${nextKey++}`;
      issues.set(id, { fields, property: properties[0].value, comments: [] });
      return { key: id };
    });
    const errors = created.splice(0, failInBulk).map(({ key: id }, i) => {
      issues.delete(id);
      return { status: 400, failedElementNumber: i, elementErrors: { errorMessages: [], errors: { priority: 'Priority is required.' } } };
    });
    return [201, { issues: created, errors }];
  }
  if (path.endsWith('/issue/bulkfetch')) {
    expect(data.properties).toEqual(['running-late']);
    expect(data.issueIdsOrKeys.length).toBeLessThanOrEqual(100);
    const found = data.issueIdsOrKeys.filter((k) => issues.has(k));
    return [200, { issues: found.map((k) => ({
      key: k,
      fields: { summary: issues.get(k).fields.summary },
      properties: { 'running-late': issues.get(k).property },
    })) }];
  }
  const issue = issues.get(key);
  if (!issue) return [404, {}];
  if (method === 'DELETE') issues.delete(key);
  if (method === 'PUT') {
    Object.assign(issue.fields, data.fields);
    issue.property = data.properties[0].value;
    for (const { add } of data.update?.comment ?? []) issue.comments.push(JSON.stringify(add.body));
  }
  return [204, null];
}

vi.mock('@forge/api', () => ({
  route: (parts, ...values) => parts.reduce((all, part, i) => all + encodeURIComponent(values[i - 1]) + part),
  default: {
    asUser: () => ({
      requestJira: async (path, options) => {
        const request = { path, method: options.method, body: options.body };
        requests.push(request);
        mostRunning = Math.max(mostRunning, ++running);
        await new Promise((done) => setTimeout(done));
        running--;
        const refused = refuse?.(request);
        const [status, data] = refused ? [refused, { errorMessages: ['Refused.'] }] : jira(path, options);
        return { ok: status < 400, status, headers: new Map(), text: async () => (data ? JSON.stringify(data) : '') };
      },
    }),
  },
}));

const { handler, getSchedule, planFix, applyFix } = await import('../src/index.js');

const project = { id: '10', key: 'EVT' };
const call = (functionKey, payload) => handler({ call: { functionKey, payload }, context: { extension: { project } } }, {});
const fromChat = { context: { jira: { projectKey: 'EVT' } } };
const puts = () => requests.filter((r) => r.method === 'PUT');
const times = (sessions) => sessions.map(({ id, start, duration, room }) => ({ id, start, duration, room }));
const keynote = (state) => state.sessions.find((s) => s.title === 'Opening keynote');

async function sampleWithPlan() {
  const loaded = await call('loadSample');
  const planned = await call('solve', { disruption: { kind: 'overrun', sessionId: keynote(loaded).id, minutes: 15 } });
  expect(planned.error).toBeUndefined();
  return { loaded, planned };
}

beforeEach(() => {
  kv.clear();
  issues.clear();
  requests.length = 0;
  refuse = undefined;
  failInBulk = 0;
  nextKey = 1;
  running = 0;
  mostRunning = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

test('starts empty, then loads the sample as Task issues', async () => {
  expect(await call('getState')).toEqual({ event: null, sessions: [], proposal: null, undo: null });
  expect(kv.has('lastProject')).toBe(false);

  const state = await call('loadSample');
  expect(state.event).toMatchObject({ name: 'Harbour Conf', sample: true });
  expect(state.sessions).toHaveLength(14);
  expect(keynote(state)).toMatchObject({ id: 'EVT-1', start: 540, room: 'Main Hall', people: ['Mateo Villanueva'] });
  const { fields } = issues.get('EVT-1');
  expect(fields).toMatchObject({ issuetype: { id: '4' }, labels: ['running-late'], project: { id: '10' } });
  expect(JSON.stringify(fields.description)).toContain('09:00-09:45 · Main Hall · Mateo Villanueva');
  expect(kv.get('lastProject')).toEqual(project);
  expect(kv.get('event:10').keys).toHaveLength(14);

  expect((await call('loadSample')).error).toMatch(/already has an event/);
  expect(issues.size).toBe(14);
});

test('a half-made sample is removed again and the reason is shown', async () => {
  failInBulk = 2;
  expect((await call('loadSample')).error).toBe('Jira said: priority: Priority is required.');
  expect(issues.size).toBe(0);
  expect(kv.has('event:10')).toBe(false);
});

test('solve, apply and undo round trip', async () => {
  const { loaded, planned } = await sampleWithPlan();
  const { changes, headline } = planned.proposal;
  expect(changes.length).toBeGreaterThan(1);
  expect(puts()).toHaveLength(0);

  const applied = await call('apply');
  expect(applied.error).toBeUndefined();
  expect(applied).toMatchObject({ proposal: null, undo: { headline } });
  expect(times(applied.sessions)).toEqual(expect.arrayContaining(times(planned.proposal.sessions)));
  expect(puts()).toHaveLength(changes.length);
  for (const change of changes) {
    expect(issues.get(change.id).comments).toHaveLength(1);
    expect(issues.get(change.id).comments[0]).toContain(change.reasons[0]);
  }

  const undone = await call('undo');
  expect(undone.sessions).toEqual(loaded.sessions);
  expect(undone.undo).toBeNull();
  expect(issues.get(changes[0].id).comments).toHaveLength(2);
  expect((await call('undo')).error).toMatch(/nothing to undo/);
});

test('apply refuses a stale plan and writes nothing', async () => {
  const { planned } = await sampleWithPlan();
  issues.get(planned.proposal.changes[1].id).property.start += 5;
  expect((await call('apply')).error).toBe('The schedule changed since this plan was made. Run it again.');
  expect(puts()).toHaveLength(0);
  expect((await call('getState')).undo).toBeNull();
});

test('a failure part way puts every session back and reports an error', async () => {
  const { loaded, planned } = await sampleWithPlan();
  const last = planned.proposal.changes.at(-1).id;
  refuse = (r) => (r.method === 'PUT' && r.path.endsWith(last) ? 403 : undefined);
  const result = await call('apply');
  expect(result.error).toMatch(/schedule was left as it was.*Refused/);
  refuse = undefined;
  const state = await call('getState');
  expect(state.sessions).toEqual(loaded.sessions);
  expect(state.undo).toBeNull();
  expect(state.proposal).not.toBeNull();
});

test('if putting back fails too, it says so and Undo still repairs the day', async () => {
  const { loaded, planned } = await sampleWithPlan();
  const ids = planned.proposal.changes.map((c) => c.id);
  let writes = 0;
  // The first round of writes loses its last one; everything after that fails.
  refuse = (r) => (r.method === 'PUT' && ++writes >= Math.min(ids.length, 5) ? 500 : undefined);
  const result = await call('apply');
  expect(result.error).toContain(ids[0]);
  expect(result.error).toMatch(/Use Undo/);
  refuse = undefined;
  expect((await call('undo')).sessions).toEqual(loaded.sessions);
});

test('removing the sample deletes its issues, five at a time, and keeps what it could not delete', async () => {
  await call('loadSample');
  refuse = (r) => (r.method === 'DELETE' && r.path.endsWith('EVT-3') ? 403 : undefined);
  expect((await call('removeEvent')).error).toMatch(/Could not delete EVT-3/);
  expect(kv.get('event:10').keys).toEqual(['EVT-3']);
  expect(mostRunning).toBe(5);
  refuse = undefined;
  expect((await call('removeEvent')).event).toBeNull();
  expect(issues.size).toBe(0);
});

const meta = { name: 'My day', dayStart: 540, dayEnd: 1020, rooms: [{ name: 'Hall', capacity: 100 }] };
const talk = { title: 'Talk', start: 600, duration: 30, minDuration: 20, room: 'Hall', people: ['Asha Rao'], attendees: 10, fixed: false };

test('own event: add, edit, and removing it keeps the issues', async () => {
  expect((await call('createEvent', { meta: { ...meta, sample: true } })).event).toEqual({ ...meta, sample: false });
  const added = await call('saveSession', { session: talk });
  expect(added.sessions).toEqual([{ ...talk, id: 'EVT-1' }]);
  await call('solve', { disruption: { kind: 'late', sessionId: 'EVT-1', minutes: 5 } });
  const edited = await call('saveSession', { session: { ...added.sessions[0], title: 'New title' } });
  expect(edited.sessions[0].title).toBe('New title');
  expect(edited.proposal).toBeNull();
  expect((await call('saveSession', { session: { ...talk, id: 'EVT-99' } })).error).toMatch(/not part of this event/);
  expect((await call('removeEvent')).event).toBeNull();
  expect(issues.size).toBe(1);
});

test.each([
  ['no meta', undefined, /name is missing/],
  ['day ends first', { ...meta, dayEnd: 500 }, /end after it starts/],
  ['no rooms', { ...meta, rooms: [] }, /rooms/],
  ['same room twice', { ...meta, rooms: [meta.rooms[0], { name: 'hall', capacity: 5 }] }, /same name/],
  ['bad capacity', { ...meta, rooms: [{ name: 'Hall', capacity: '9' }] }, /capacity/],
])('createEvent rejects: %s', async (_, bad, message) => {
  expect((await call('createEvent', { meta: bad })).error).toMatch(message);
  expect(kv.size).toBe(0);
});

test.each([
  ['nothing', undefined, /title is missing/],
  ['long title', { ...talk, title: 'x'.repeat(201) }, /200 characters/],
  ['unknown room', { ...talk, room: 'Attic' }, /rooms of this event/],
  ['shortest length over length', { ...talk, minDuration: 40 }, /shortest length/],
  ['before the day', { ...talk, start: 500 }, /inside the event day/],
  ['after the day', { ...talk, start: 1000 }, /inside the event day/],
  ['fractional time', { ...talk, start: 600.5 }, /whole number/],
  ['people not a list', { ...talk, people: 'Asha' }, /people/],
  ['fixed not a boolean', { ...talk, fixed: 'yes' }, /fixed/],
])('saveSession rejects: %s', async (_, session, message) => {
  await call('createEvent', { meta });
  expect((await call('saveSession', { session })).error).toMatch(message);
  expect(issues.size).toBe(0);
});

test('solve rejects bad input, and unexpected faults do not leak details', async () => {
  expect((await call('solve', { disruption: { kind: 'late' } })).error).toMatch(/no event yet/);
  await call('loadSample');
  for (const disruption of [undefined, { kind: 'constructor' }, { kind: 'late', sessionId: 'EVT-1', minutes: '5' }, { kind: 'late', sessionId: 'EVT-1', minutes: 7 }]) {
    expect((await call('solve', { disruption })).error).toEqual(expect.any(String));
  }
  kv.set('proposal:10', {});
  expect((await call('apply')).error).toBe('Something went wrong. Try again.');
});

test('the agent plans in chat, the page sees the proposal, and apply-fix applies it', async () => {
  await call('loadSample');
  const schedule = await getSchedule({ ...fromChat });
  expect(schedule.sessions[0]).toMatchObject({ key: 'EVT-1', time: '09:00-09:45' });

  const plan = await planFix({ ...fromChat, kind: 'overrun', target: 'opening KEY', minutes: 15 });
  expect(plan.headline).toBe('Opening keynote runs 15 min over');
  expect(plan.changes[0]).toMatchObject({ from: '09:00-09:45 in Main Hall', to: '09:00-10:00 in Main Hall' });
  expect(puts()).toHaveLength(0);
  expect((await call('getState')).proposal.headline).toBe(plan.headline);

  expect(await applyFix({})).toMatchObject({ applied: true, project: 'EVT', headline: plan.headline });
  expect((await applyFix({})).error).toMatch(/no plan to apply/);
});

test('the agent matches targets and offers choices', async () => {
  await call('loadSample');
  const plan = (input) => planFix({ ...fromChat, ...input });
  expect((await plan({ kind: 'late', target: 'keynote', minutes: 5 })).choices).toHaveLength(2);
  // A key is exact, so EVT-1 is not confused with EVT-10.
  expect((await plan({ kind: 'late', target: 'evt-1', minutes: 5 })).headline).toBe('Opening keynote starts 5 min late');
  expect((await plan({ kind: 'person', target: 'asha', until: '11:40' })).headline).toBe('Asha Rao arrives at 11:40');
  expect((await plan({ kind: 'room', target: 'STUDIO', from: '9:30', until: '10:30' })).headline).toBe('Studio is out of action from 09:30 to 10:30');
  expect((await plan({ kind: 'room', target: 'attic', from: '9:30', until: '10:30' })).choices).toEqual(['Main Hall', 'Harbour Room', 'Studio']);
  expect((await plan({ kind: 'person', target: 'asha', until: 'noon' })).error).toMatch(/24-hour/);
  expect((await plan({ kind: 'late', target: 'evt-1' })).error).toMatch(/minutes/);
  expect((await plan({ kind: 'fire', target: 'x' })).error).toMatch(/kind/);
});

test('the agent finds the project from the input or the last one used, and checks access', async () => {
  expect((await getSchedule({})).error).toMatch(/Which Jira project/);
  await call('loadSample');
  expect((await getSchedule({})).project).toBe('EVT');
  expect((await getSchedule({ projectKey: 'EVT' })).project).toBe('EVT');
  expect((await getSchedule({ projectKey: 'SECRET' })).error).toMatch(/cannot see it/);
});
