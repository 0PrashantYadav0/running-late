import { beforeEach, expect, test, vi } from 'vitest';

const kv = new Map();
const issues = new Map();
const requests = [];
let refuse; // (request) => status, or undefined to let it through
let failInBulk; // how many issues a bulk create refuses
let nextKey;
let screenFields; // fields on the create and edit screens
let mayEdit;
let running;
let mostRunning;

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (key) => structuredClone(kv.get(key)),
    set: async (key, value, options) => {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && kv.has(key)) throw new Error('Key exists');
      kv.set(key, JSON.parse(JSON.stringify(value)));
    },
    delete: async (key) => void kv.delete(key),
  },
}));

// A small Jira: just the endpoints the app uses.
function jira(path, { method, body }) {
  const data = body && JSON.parse(body);
  const key = path.split('?')[0].split('/')[5];
  const refused = (fields) => {
    const missing = Object.keys(fields).filter((f) => ['description', 'labels'].includes(f) && !screenFields.includes(f));
    return missing.length && { errorMessages: [], errors: Object.fromEntries(missing.map((f) => [f, `Field '${f}' cannot be set.`])) };
  };
  if (path.includes('/mypermissions')) {
    expect(path).toContain('projectId=10&permissions=EDIT_ISSUES');
    return [200, { permissions: { EDIT_ISSUES: { havePermission: mayEdit } } }];
  }
  if (path.includes('/issuetypes/4')) return [200, { fields: screenFields.map((fieldId) => ({ fieldId })) }];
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
    const bad = refused(data.issueUpdates[0].fields);
    if (bad) return [400, { issues: [], errors: [{ status: 400, elementErrors: bad }] }];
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
  if (method === 'GET') return [200, { fields: { description: issue.fields.description ?? null } }];
  if (method === 'PUT' && refused(data.fields)) return [400, refused(data.fields)];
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
const applyPlan = async () => call('apply', { planId: (await call('getState')).proposal?.id });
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
  screenFields = ['summary', 'description', 'labels'];
  mayEdit = true;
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

  const applied = await applyPlan();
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
  expect((await applyPlan()).error).toBe('The schedule changed since this plan was made. Run it again.');
  expect(puts()).toHaveLength(0);
  expect((await call('getState')).undo).toBeNull();
});

test('a failure part way puts every session back and reports an error', async () => {
  const { loaded, planned } = await sampleWithPlan();
  const last = planned.proposal.changes.at(-1).id;
  refuse = (r) => (r.method === 'PUT' && r.path.endsWith(last) ? 403 : undefined);
  const result = await applyPlan();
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
  const result = await applyPlan();
  expect(result.error).toContain(ids[0]);
  expect(result.error).toMatch(/Use Undo/);
  refuse = undefined;
  expect((await call('undo')).sessions).toEqual(loaded.sessions);
});

test('removing the sample deletes its issues, five at a time, and keeps what it could not delete', async () => {
  await call('loadSample');
  refuse = (r) => (r.method === 'DELETE' && r.path.endsWith('EVT-3') ? 500 : undefined);
  expect((await call('removeEvent')).error).toMatch(/Could not delete EVT-3\./);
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
  kv.set('proposal:10', { id: 'broken' });
  expect((await applyPlan()).error).toBe('Something went wrong. Try again.');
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

  const { planId, projectKey } = plan;
  expect((await applyFix({ ...fromChat, planId })).error).toMatch(/needs the projectKey and planId/);
  expect((await applyFix({ projectKey })).error).toMatch(/needs the projectKey and planId/);
  expect(puts()).toHaveLength(0);
  expect(await applyFix({ projectKey, planId })).toMatchObject({ applied: true, projectKey: 'EVT', headline: plan.headline });
  expect((await applyFix({ projectKey, planId })).error).toMatch(/no plan to apply/);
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
  expect((await getSchedule({})).projectKey).toBe('EVT');
  // A project the user names wins over the page they are on.
  expect((await getSchedule({ projectKey: 'EVT', context: { jira: { projectKey: 'OTHER' } } })).projectKey).toBe('EVT');
  expect((await getSchedule({ context: { jira: { projectKey: 'OTHER' } } })).error).toMatch(/cannot see it/);
  expect((await getSchedule({ projectKey: 'SECRET' })).error).toMatch(/cannot see it/);
});

test('removing the sample keeps sessions people added', async () => {
  await call('loadSample');
  await call('saveSession', { session: { ...talk, room: 'Studio', start: 700 } });
  expect((await call('removeEvent')).event).toBeNull();
  expect([...issues.keys()]).toEqual(['EVT-15']);
});

test('apply takes only the plan the user looked at', async () => {
  const { loaded, planned } = await sampleWithPlan();
  const seen = planned.proposal.id;
  expect(seen).toEqual(expect.any(String));
  await call('solve', { disruption: { kind: 'late', sessionId: keynote(loaded).id, minutes: 10 } });
  for (const planId of [seen, undefined]) {
    expect((await call('apply', { planId })).error).toBe('The plan changed since you looked at it. Check the new one first.');
  }
  expect((await applyFix({ projectKey: 'EVT', planId: seen })).error).toMatch(/plan changed/);
  expect(puts()).toHaveLength(0);
});

const para = (...content) => ({ type: 'paragraph', content });
const words = (text) => ({ type: 'text', text });
const descriptionOf = (id) => issues.get(id).fields.description.content;

test('text people wrote in a description and a renamed summary survive apply and undo', async () => {
  const { planned } = await sampleWithPlan();
  const [below, own, mixed] = planned.proposal.changes.map((c) => c.id);
  const slotOf = (id) => descriptionOf(id)[0];
  const before = slotOf(below);
  issues.get(below).fields.description.content.push(para(words('Bring the spare mic.')));
  issues.get(own).fields.description = { type: 'doc', version: 1, content: [para(words('My own notes.'))] };
  // Our line plus a mention is no longer only ours.
  const edited = para(...slotOf(mixed).content, { type: 'mention', attrs: { id: 'abc' } });
  issues.get(mixed).fields.description.content = [edited];
  issues.get(below).fields.summary = 'Renamed in Jira';

  expect((await applyPlan()).error).toBeUndefined();
  expect(puts().every((r) => !('summary' in JSON.parse(r.body).fields))).toBe(true);
  expect(descriptionOf(below)).toHaveLength(2);
  expect(descriptionOf(below)[0]).not.toEqual(before);
  expect(descriptionOf(below)[1]).toEqual(para(words('Bring the spare mic.')));
  expect(descriptionOf(own)).toHaveLength(2);
  expect(descriptionOf(own)[1]).toEqual(para(words('My own notes.')));
  expect(descriptionOf(mixed)[1]).toEqual(edited);

  await call('undo');
  expect(descriptionOf(below)).toEqual([before, para(words('Bring the spare mic.'))]);
  expect(descriptionOf(own)).toHaveLength(2);
  expect(issues.get(below).fields.summary).toBe('Renamed in Jira');
});

test('undo refuses when it would cause a new clash', async () => {
  await call('createEvent', { meta });
  await call('saveSession', { session: talk });
  await call('solve', { disruption: { kind: 'late', sessionId: 'EVT-1', minutes: 60 } });
  await applyPlan();
  await call('saveSession', { session: { ...talk, title: 'Extra talk', people: [] } });
  requests.length = 0;
  const result = await call('undo');
  expect(result.error).toMatch(/new clash.*Extra talk/);
  expect(puts()).toHaveLength(0);
  expect((await call('getState')).undo).not.toBeNull();
});

test('changing anything needs edit permission, looking does not', async () => {
  const { planned } = await sampleWithPlan();
  const stored = structuredClone([...kv]);
  mayEdit = false;
  const denied = 'You need permission to edit issues in this project.';
  const payloads = { solve: { disruption: planned.proposal.disruption }, apply: { planId: planned.proposal.id }, saveSession: { session: talk }, createEvent: { meta } };
  for (const name of ['loadSample', 'createEvent', 'removeEvent', 'saveSession', 'solve', 'apply', 'undo', 'discard']) {
    expect(await call(name, payloads[name])).toEqual({ error: denied });
  }
  expect((await planFix({ ...fromChat, kind: 'late', target: 'evt-1', minutes: 5 })).error).toBe(denied);
  expect((await applyFix({ projectKey: 'EVT', planId: planned.proposal.id })).error).toBe(denied);
  expect([...kv]).toEqual(stored);
  expect((await call('getState')).sessions).toHaveLength(14);
  expect((await getSchedule({ ...fromChat })).sessions).toHaveLength(14);
});

test('a refused edit keeps the plan and the undo, a saved one clears them', async () => {
  const { planned } = await sampleWithPlan();
  await applyPlan();
  await call('solve', { disruption: { kind: 'person', person: 'Asha Rao', until: 700 } });
  const session = (await call('getState')).sessions.find((s) => s.id === planned.proposal.changes[0].id);
  refuse = (r) => (r.method === 'PUT' ? 403 : undefined);
  expect((await call('saveSession', { session })).error).toMatch(/Refused/);
  refuse = undefined;
  expect(await call('getState')).toMatchObject({ proposal: expect.any(Object), undo: expect.any(Object) });
  expect(await call('saveSession', { session })).toMatchObject({ proposal: null, undo: null });
});

test('two loads at once create one event, and a claim is released or expires', async () => {
  const results = await Promise.all([call('loadSample'), call('loadSample')]);
  expect(results.filter((r) => r.error)).toHaveLength(1);
  expect(issues.size).toBe(14);
  await call('removeEvent');

  kv.set('event:10', { claimedUntil: Date.now() + 30000 });
  expect((await call('getState')).event).toBeNull();
  expect((await call('loadSample')).error).toMatch(/setting up an event/);
  expect((await call('solve', { disruption: {} })).error).toMatch(/no event yet/);
  kv.set('event:10', { claimedUntil: Date.now() - 1 });
  expect((await call('loadSample')).sessions).toHaveLength(14);
});

test('a stored id cannot win, and a malformed session does not break the event', async () => {
  await call('loadSample');
  Object.assign(issues.get('EVT-1').property, { id: 'EVT-9', title: 'Fake' });
  issues.get('EVT-2').property.people = 'Asha Rao';
  issues.get('EVT-3').property.duration = 1e15;
  issues.get('EVT-4').property = null;
  const { sessions } = await call('getState');
  expect(sessions).toHaveLength(11);
  expect(keynote({ sessions }).id).toBe('EVT-1');
  expect(console.error).toHaveBeenCalledTimes(3);
});

test('an event holds up to 60 sessions', async () => {
  await call('createEvent', { meta });
  kv.get('event:10').keys = Array.from({ length: 60 }, (_, i) => `EVT-${100 + i}`);
  expect((await call('saveSession', { session: talk })).error).toBe('An event can have up to 60 sessions.');
  expect(issues.size).toBe(0);
});

test.each([[['summary', 'description']], [['summary']]])('works when the screens only have %j', async (fields) => {
  screenFields = fields;
  const { loaded, planned } = await sampleWithPlan();
  expect(loaded.sessions).toHaveLength(14);
  expect(Object.keys(issues.get('EVT-1').fields).sort()).toEqual(['issuetype', 'project', ...fields].sort());
  const applied = await applyPlan();
  expect(applied.error).toBeUndefined();
  expect(times(applied.sessions)).toEqual(expect.arrayContaining(times(planned.proposal.sessions)));
  // The refused first try left no comment behind.
  expect(issues.get(planned.proposal.changes[0].id).comments).toHaveLength(1);
});

test('a project that forbids deleting issues still lets go of the sample', async () => {
  await call('loadSample');
  refuse = (r) => (r.method === 'DELETE' ? 403 : undefined);
  expect(await call('removeEvent')).toEqual({
    event: null, sessions: [], proposal: null, undo: null,
    notice: '14 sample issues stay in Jira, because this project does not allow deleting issues.',
  });
  expect(issues.size).toBe(14);

  expect((await call('loadSample')).notice).toBeUndefined();
  refuse = (r) => (r.method === 'DELETE' && r.path.endsWith('EVT-20') ? 403 : undefined);
  expect((await call('removeEvent')).notice).toBe('1 sample issue stays in Jira, because this project does not allow deleting issues.');
});

test('a passing failure while deleting keeps the event, even next to a refusal', async () => {
  await call('loadSample');
  refuse = (r) => (r.method !== 'DELETE' ? undefined : { 'EVT-2': 403, 'EVT-3': 503 }[r.path.split('/').at(-1)]);
  const { error } = await call('removeEvent');
  expect(error).toMatch(/Could not delete EVT-3\./);
  expect(kv.get('event:10')).toMatchObject({ keys: ['EVT-2', 'EVT-3'], sampleKeys: ['EVT-2', 'EVT-3'] });
});

test.each([
  ['late', 'The opening keynote', 'Opening keynote starts'],
  ['late', 'the opening keynote session', 'Opening keynote starts'],
  ['late', 'our opening keynote with Mateo', 'Opening keynote starts'],
  ['late', 'Lunch session', 'Lunch starts'],
  ['person', 'the Asha Rao session', 'Asha Rao arrives'],
  ['person', 'speaker Asha Rao', 'Asha Rao arrives'],
  ['room', 'the studio room', 'Studio is out'],
  ['room', 'The Harbour Room', 'Harbour Room is out'],
  ['room', 'the main hall', 'Main Hall is out'],
])('the agent understands %s "%s"', async (kind, target, headline) => {
  await call('loadSample');
  const plan = await planFix({ ...fromChat, kind, target, minutes: 5, from: '10:00', until: '11:00' });
  expect(plan.headline).toContain(headline);
});
