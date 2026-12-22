import { findConflicts, fmt } from '../../../src/solver.js';
import { h, icon, listNames, plural } from './dom.js';
import { eventDialog, removeDialog, sessionDialog, textDialog, timeSelect } from './dialogs.js';
import { highlight, renderStage } from './stage.js';

// The bridge throws on import outside Jira, so development swaps in the mock before loading it.
const { invoke, router, rovo, view: jiraView } = import.meta.env.DEV ? await import('./mock.js') : await import('@forge/bridge');
jiraView.theme.enable().catch(() => {});
let hasRovo = false;
rovo.isEnabled().then((on) => { hasRovo = on; if (on && state) render(); }, () => {});

const KINDS = [['overrun', 'Runs over'], ['late', 'Starts late'], ['person', 'Person delayed'], ['room', 'Room out']];
const QUICK = [5, 10, 15, 30];
const LOADING_SAMPLE = 'Creating a Jira issue for each sample session. This takes about 10 seconds.';

let state = null; // the State from the resolver contract
const ui = {
  view: 'published', // published | breaks | fix
  busy: null, // name of the running call
  error: null, // { text, action } of the last failed call
  notice: null, // information the backend sent with the last State
  applied: null, // last plan applied here, for the crew message
  touched: false, // inputs differ from the plan on screen
  copied: false,
};
const pick = { kind: 'overrun', sessionId: null, minutes: 15, person: null, personUntil: 0, room: null, from: 0, roomUntil: 0 };

const app = document.getElementById('app');
const say = (text) => { document.getElementById('status').textContent = text; };
const span = (s) => `${fmt(s.start)} to ${fmt(s.start + s.duration)}`;
const byStart = (a, b) => a.start - b.start;

// ---- talking to Jira

let calls = 0; // lets a background refresh notice that an action overtook it

async function call(name, payload) {
  calls += 1;
  let result;
  try {
    result = await invoke(name, payload);
  } catch {
    result = null;
  }
  if (result && !result.error) {
    state = result;
    syncPick();
    if (name !== 'getState' || result.notice) ui.notice = result.notice ?? null;
    // Later than any other message, and after a closing dialog stops hiding the live region.
    if (result.notice) setTimeout(() => say(result.notice), 400);
    return null;
  }
  if (state && name !== 'getState') await resync();
  return result?.error ?? 'Could not reach Jira. Check your connection and try again.';
}

// After a failure the page may be out of date, for example when the plan was replaced from Rovo.
async function resync() {
  const latest = await fetchState();
  if (latest) accept(latest);
}

async function fetchState() {
  const latest = await invoke('getState').catch(() => null);
  return latest && !latest.error ? latest : null;
}

// Compared field by field, because Jira does not promise a key order.
const sessionPrint = (s) => s && JSON.stringify([s.id, s.title, s.start, s.duration, s.minDuration, s.room, s.people, s.attendees, s.fixed]);
const sessionsPrint = (s) => s.sessions.map(sessionPrint).sort().join();
const eventPrint = ({ event: e }) => e && JSON.stringify([e.name, e.dayStart, e.dayEnd, e.rooms.map((r) => [r.name, r.capacity])]);

// Takes over a State that may hold somebody else's work, and redraws only if it does.
function accept(latest) {
  const old = state;
  const moved = sessionsPrint(old) !== sessionsPrint(latest);
  const newPlan = latest.proposal && latest.proposal.id !== old.proposal?.id;
  if (!moved && !newPlan && !latest.proposal === !old.proposal && eventPrint(old) === eventPrint(latest)
    && old.undo?.headline === latest.undo?.headline) return;
  const focused = document.activeElement?.id;
  state = latest;
  syncPick();
  if (newPlan) {
    showPlan();
    say(`A new plan is ready. ${latest.proposal.headline}.`);
  } else if (moved && old.proposal && !latest.proposal && latest.undo?.headline === old.proposal.headline) {
    ui.applied = old.proposal;
    say(`Jira is updated. ${latest.undo.headline}.`);
  } else say('The schedule was updated.');
  render();
  if (focused && !document.getElementById(focused)) focusResult();
}

// The Rovo agent and colleagues change the same event, so the page keeps looking.
let refreshing = false;
async function refresh() {
  const blocked = () => !state || ui.busy || document.hidden || document.querySelector('dialog[open]');
  if (refreshing || blocked()) return;
  refreshing = true;
  const before = calls;
  const latest = await fetchState();
  refreshing = false;
  if (latest && before === calls && !blocked()) accept(latest);
}

function showPlan() {
  adopt(state.proposal.disruption);
  Object.assign(ui, { view: 'fix', touched: false });
}

async function run(name, payload, onDone) {
  if (ui.busy) return;
  const focused = document.activeElement?.id;
  Object.assign(ui, { busy: name, error: null, copied: false });
  render();
  const error = await call(name, payload);
  ui.error = error && { text: error, action: name };
  ui.busy = null;
  if (!ui.error) onDone?.();
  render();
  // The pressed button was disabled or replaced meanwhile, so put keyboard focus back or on the result.
  if (focused) ((ui.error && document.getElementById(focused)) || document.getElementById('result-title'))?.focus({ preventScroll: true });
  document.querySelector('.error-bar')?.scrollIntoView({ block: 'nearest' });
}

async function load() {
  await run('getState', undefined, () => {
    if (state.proposal) showPlan();
  });
}

// ---- what happened

const people = () => [...new Set(state.sessions.flatMap((s) => s.people))].sort();

function setPerson(name) {
  const first = state.sessions.filter((s) => s.people.includes(name)).sort(byStart)[0];
  Object.assign(pick, { person: name, personUntil: Math.min((first?.start ?? state.event.dayStart) + 30, state.event.dayEnd) });
}

function setRoom(name, start) {
  const first = state.sessions.filter((s) => s.room === name).sort(byStart)[0];
  const from = Math.min(start ?? first?.start ?? state.event.dayStart, state.event.dayEnd - 5);
  Object.assign(pick, { room: name, from, roomUntil: Math.min(from + 60, state.event.dayEnd) });
}

// Keeps the choices valid after the schedule changes.
function syncPick() {
  if (!state.event) return;
  if (!state.sessions.some((s) => s.id === pick.sessionId)) pick.sessionId = [...state.sessions].sort(byStart)[0]?.id ?? null;
  if (!people().includes(pick.person)) setPerson(people()[0]);
  if (!state.event.rooms.some((r) => r.name === pick.room)) setRoom(state.event.rooms[0].name);
}

function adopt(d) {
  pick.kind = d.kind;
  if (d.kind === 'person') Object.assign(pick, { person: d.person, personUntil: d.until });
  else if (d.kind === 'room') Object.assign(pick, { room: d.room, from: d.from, roomUntil: d.until });
  else Object.assign(pick, { sessionId: d.sessionId, minutes: d.minutes });
}

function disruption() {
  if (pick.kind === 'person') return { kind: 'person', person: pick.person, until: pick.personUntil };
  if (pick.kind === 'room') return { kind: 'room', room: pick.room, from: pick.from, until: pick.roomUntil };
  return { kind: pick.kind, sessionId: pick.sessionId, minutes: pick.minutes };
}

function change(update) {
  if (ui.busy) return;
  if (typeof update === 'function') update();
  else Object.assign(pick, update);
  ui.touched = true;
  render();
}

// For a control being typed in or opened: redraws what is around it and leaves the control itself alone.
// Replacing it would swallow the click or key press that comes next.
function tweak(control, update) {
  if (ui.busy) return;
  update();
  ui.touched = true;
  for (const fresh of whatHappened().querySelectorAll('.sentence [id], .quick [id], #see-breaks')) {
    const old = document.getElementById(fresh.id);
    if (old !== control) old?.replaceWith(fresh);
  }
  for (const id of ['show-fix', 'apply']) document.getElementById(id)?.classList.remove('primary');
  drawStage();
}

function selectSession(s) {
  change(() => {
    pick.sessionId = s.id;
    if (pick.kind === 'person' && s.people.length) setPerson(s.people[0]);
    if (pick.kind === 'room') setRoom(s.room, s.start);
  });
}

function seeWhatBreaks(e) {
  e.preventDefault();
  run('solve', { disruption: disruption() }, () => {
    Object.assign(ui, { view: 'breaks', touched: false });
    say(clashCount(state.proposal));
  });
}

// ---- the plan

const clashCount = ({ conflicts: { length: n } }) => (n ? `${n === 1 ? 'One clash' : `${n} clashes`} if nobody reacts` : 'Nothing breaks');
const needDecision = (n) => `${n === 1 ? '1 session still clashes and needs' : `${n} sessions still clash and need`} your decision.`;
// The solver counts undecided sessions as untouched; people reading the page should not.
const untouched = (plan) => {
  const involved = new Set([...plan.changes, ...plan.unresolved].map((s) => s.id));
  return plan.sessions.filter((s) => !involved.has(s.id)).length;
};
const show = (view) => { ui.view = view; ui.copied = false; render(); };

function crewMessage(plan) {
  const lines = [
    `${state.event.name}: schedule update`,
    `${plan.headline}.`,
    '',
    ...plan.changes.map((c) => {
      const moved = c.from.room === c.to.room ? '' : `, ${c.from.room}`;
      return `${span(c.to)}, ${c.to.room}: ${c.title} (was ${span(c.from)}${moved})`;
    }),
  ];
  if (plan.unresolved.length) lines.push('', 'Still to decide:', ...plan.unresolved.map((u) => `${u.title}. ${u.reason}`));
  const rest = plan.unresolved.length ? 'Sessions not listed here stay as published.' : 'Everything else stays as published.';
  lines.push('', untouched(plan) ? rest : 'Every session is affected.', `The day finishes at ${fmt(plan.summary.finishAfter)}.`);
  return lines.join('\n');
}

async function copyMessage(plan) {
  const text = crewMessage(plan);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Jira's iframe can block the clipboard API; the older command still works there.
    const area = h('textarea', { class: 'sr', value: text });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) return textDialog(text);
  }
  ui.copied = true;
  say('Copied the update for the crew.');
  render();
}

const apply = () => {
  const plan = state.proposal;
  run('apply', { planId: plan.id }, () => {
    Object.assign(ui, { applied: plan, view: 'published', touched: false });
    say(`Jira is updated. ${plan.unresolved.length ? needDecision(plan.unresolved.length) : ''}`);
  });
};
const discard = () => run('discard', undefined, () => { ui.view = 'published'; say('Plan discarded.'); });
const undo = () => run('undo', undefined, () => { ui.applied = null; say('Undone. The schedule is back as it was.'); });

// ---- editing

const openSession = (session) => !ui.busy && sessionDialog({
  event: state.event, sessions: state.sessions, session,
  onOpenIssue: (key) => router.open(`/browse/${key}`),
  onSave: async (next) => {
    if (session) {
      // Saving writes every field, so make sure nobody changed them since the dialog opened.
      const latest = await fetchState();
      if (!latest) return 'Could not reach Jira. Check your connection and try again.';
      accept(latest);
      if (sessionPrint(latest.sessions.find((s) => s.id === session.id)) !== sessionPrint(session)) {
        return 'This session changed in Jira while you were editing. Close this and open it again to see the new version.';
      }
    }
    const error = await call('saveSession', { session: next });
    if (!error) {
      Object.assign(ui, { view: state.proposal ? ui.view : 'published', error: null, applied: null });
      if (session) pick.sessionId = session.id;
      say(`Saved ${next.title}.`);
      render();
    }
    return error;
  },
});

const openEvent = () => eventDialog({
  onCreate: async (meta) => {
    const error = await call('createEvent', { meta });
    if (!error) { ui.error = null; render(); }
    return error;
  },
});

const openRemove = () => removeDialog({
  event: state.event,
  onRemove: async () => {
    const error = await call('removeEvent');
    if (!error) { Object.assign(ui, { view: 'published', applied: null, error: null }); render(); }
    return error;
  },
});

// ---- views

function button(id, label, onclick, { primary, busyLabel, call: name, ...props } = {}) {
  const busy = name && ui.busy === name;
  return h('button', {
    id, type: 'button', class: `button${primary ? ' primary' : ''}`, onclick, disabled: Boolean(ui.busy), 'aria-busy': busy, ...props,
  }, busy ? busyLabel : label);
}

const errorBar = () => ui.error && h('div', { class: 'error-bar', role: 'alert' }, icon('clash'), h('p', {}, ui.error.text),
  h('button', { type: 'button', class: 'link', onclick: () => { ui.error = null; render(); } }, 'Dismiss'));

const noticeBar = () => ui.notice && h('div', { class: 'notice' }, icon('info'), h('p', {}, ui.notice),
  h('button', { type: 'button', class: 'link', onclick: () => { ui.notice = null; render(); } }, 'Dismiss'));

function loadSample() {
  if (ui.busy) return;
  say(LOADING_SAMPLE);
  run('loadSample', undefined, () => say('The sample day is ready.'));
}

function emptyView() {
  return h('main', { class: 'empty' },
    h('div', { class: 'empty-floor' },
      h('div', { class: 'ghost' },
        h('h1', {}, 'A session is running late. Fix the rest of the day in one click.'),
        h('p', {}, 'Running Late finds the smallest change to your event schedule, tells you why each session moves, and updates Jira when you say so.'),
        h('div', { class: 'actions' },
          button('load-sample', 'Load sample event', loadSample, { primary: true, call: 'loadSample', busyLabel: 'Loading sample event' }),
          button('new-event', 'Start your own event', openEvent)),
        ui.busy === 'loadSample' && h('div', { class: 'working' }, h('div', { class: 'working-lane' }), h('p', {}, LOADING_SAMPLE)),
        errorBar(), noticeBar())));
}

function header() {
  const { event, sessions, proposal } = state;
  const views = [['published', 'As published'], ['breaks', 'What breaks'], ['fix', 'The fix']];
  return h('header', { class: 'top' },
    h('div', { class: 'event' }, h('h1', {}, event.name), h('p', {}, `${fmt(event.dayStart)} to ${fmt(event.dayEnd)}, ${plural(sessions.length, 'session')}`)),
    proposal && h('div', { class: 'views', role: 'group', 'aria-label': 'Which version of the day to show' },
      views.map(([key, label]) => h('button', { type: 'button', id: `view-${key}`, 'aria-pressed': String(ui.view === key), disabled: Boolean(ui.busy), onclick: () => show(key) }, label))),
    h('div', { class: 'actions' },
      button('add-session', 'Add session', () => openSession(null)),
      button('remove-event', 'Remove event', openRemove, { class: 'button plain' })));
}

function sentence() {
  const { event, sessions } = state;
  const session = () => h('select', { id: 'pick-session', 'aria-label': 'Session', onchange: (e) => tweak(e.target, () => { pick.sessionId = e.target.value; }) },
    [...sessions].sort(byStart).map((s) => h('option', { value: s.id, selected: s.id === pick.sessionId }, s.title)));
  const minutes = () => h('input', {
    id: 'pick-minutes', type: 'number', 'aria-label': 'Minutes', min: 5, max: 240, step: 5, required: true, value: pick.minutes,
    oninput: (e) => tweak(e.target, () => { pick.minutes = e.target.value && Number(e.target.value); }),
  });
  const time = (id, label, key, from, to) => timeSelect({ id, 'aria-label': label, onchange: (e) => tweak(e.target, () => { pick[key] = Number(e.target.value); }) }, pick[key], from, to);

  if (pick.kind === 'overrun') return [session(), ' runs over by ', minutes(), ' min.'];
  if (pick.kind === 'late') return [session(), ' starts ', minutes(), ' min late.'];
  if (pick.kind === 'person') {
    return [
      h('select', { id: 'pick-person', 'aria-label': 'Person', onchange: (e) => tweak(e.target, () => setPerson(e.target.value)) },
        people().map((p) => h('option', { value: p, selected: p === pick.person }, p))),
      ' will not be here until ', time('pick-person-until', 'Arrival time', 'personUntil', event.dayStart + 5, event.dayEnd), '.',
    ];
  }
  return [
    h('select', { id: 'pick-room', 'aria-label': 'Room', onchange: (e) => tweak(e.target, () => setRoom(e.target.value)) },
      event.rooms.map((r) => h('option', { value: r.name, selected: r.name === pick.room }, r.name))),
    ' is out of action from ',
    timeSelect({
      id: 'pick-from', 'aria-label': 'Out of action from',
      onchange: (e) => tweak(e.target, () => {
        pick.from = Number(e.target.value);
        if (pick.roomUntil <= pick.from) pick.roomUntil = Math.min(pick.from + 60, event.dayEnd);
      }),
    }, pick.from, event.dayStart, event.dayEnd - 5),
    ' until ', time('pick-room-until', 'Out of action until', 'roomUntil', pick.from + 5, event.dayEnd), '.',
  ];
}

function whatHappened() {
  const timing = pick.kind === 'overrun' || pick.kind === 'late';
  const current = state.sessions.find((s) => s.id === pick.sessionId);
  const ready = state.sessions.length > 0 && (pick.kind !== 'person' || pick.person);
  const form = h('form', { class: 'what', onsubmit: seeWhatBreaks },
    h('h2', {}, 'What happened?'),
    h('fieldset', { class: 'kinds' }, h('legend', { class: 'sr' }, 'Kind of problem'),
      KINDS.map(([kind, label]) => h('label', {},
        h('input', { type: 'radio', name: 'kind', id: `kind-${kind}`, value: kind, checked: kind === pick.kind, onchange: () => change({ kind }) }),
        h('span', {}, label)))),
    !ready
      ? h('p', { class: 'sentence' }, state.sessions.length ? 'No session has a person on stage yet.' : 'Add a session first.')
      : h('p', { class: 'sentence' }, sentence()),
    timing && ready && h('div', { class: 'quick', role: 'group', 'aria-label': 'Quick picks, minutes' },
      QUICK.map((n) => h('button', { type: 'button', id: `quick-${n}`, 'aria-pressed': String(pick.minutes === n), onclick: () => change({ minutes: n }) }, `${n} min`))),
    h('div', { class: 'actions' },
      button('see-breaks', 'See what breaks', null, {
        type: 'submit', primary: !state.proposal || ui.touched, call: 'solve', busyLabel: 'Checking the day', disabled: Boolean(ui.busy) || !ready,
      }),
      current && button('edit-session', timing ? 'Edit session' : `Edit ${current.title}`, () => openSession(current), { class: 'button plain' })),
    ui.error?.action === 'solve' && errorBar());
  if (ui.busy) for (const el of form.elements) el.disabled = true;
  return form;
}

const hover = (ids) => ({ onmouseenter: () => highlight(ids), onmouseleave: () => highlight([]) });
const copyButton = (plan) => button('copy', ui.copied ? 'Copied' : 'Copy update for the crew', () => copyMessage(plan));

const decideBlock = (items) => items.length > 0 && h('div', { class: 'decide' }, h('h3', {}, icon('clash'), 'Needs your decision'),
  h('ul', {}, items.map(({ ids, title, text }) => h('li', hover(ids), title && h('strong', {}, title), text))));
const undecided = (plan) => plan.unresolved.map((u) => ({ ids: [u.id], title: u.title, text: u.reason }));
const showFixButton = (plan) => button('show-fix', 'Show the fix', () => { show('fix'); focusResult(); say(`${plural(plan.changes.length, 'session')} changed in the fix.`); }, { primary: !ui.touched });

const undoLine = () => state.undo && h('div', { class: 'undo-line' }, h('p', {}, `Last update to Jira: ${state.undo.headline}.`),
  button('undo', 'Undo it', undo, { call: 'undo', busyLabel: 'Undoing', class: 'link' }));

function publishedView(plan) {
  return h('section', { class: 'result' },
    h('div', { class: 'result-head' },
      h('div', {}, h('h2', { id: 'result-title', tabindex: -1 }, 'The day as published'), h('p', {}, `${plan.headline}. A plan is waiting.`)),
      h('div', { class: 'actions' }, showFixButton(plan))),
    undoLine());
}

function restingView() {
  const { event, undo: undoable, sessions } = state;
  // The last undo step may belong to a plan applied from Rovo rather than the one applied here.
  const applied = ui.applied?.headline === undoable?.headline ? ui.applied : null;
  const open = applied ? undecided(applied) : findConflicts(event, sessions, null).map((c) => ({ ids: c.sessionIds, text: c.text }));
  return h('section', { class: 'result' },
    undoable && h('div', { class: `applied${open.length ? ' partly' : ''}` }, icon(open.length ? 'clash' : 'check'),
      h('div', {},
        h('h2', { id: 'result-title', tabindex: -1 }, open.length ? 'Jira is updated, but the day still has clashes' : 'Jira is updated'),
        h('p', {}, `${undoable.headline}. ${applied ? `${plural(applied.changes.length, 'issue')} updated, with a comment saying why.` : 'The changed issues have a comment saying why.'}`),
        h('div', { class: 'actions' },
          applied && copyButton(applied),
          button('undo', 'Undo', undo, { call: 'undo', busyLabel: 'Undoing' })))),
    decideBlock(open),
    !undoable && sessions.length > 0 && h('div', { class: 'hint' },
      h('h2', { id: 'result-title', tabindex: -1 }, 'Nothing has slipped yet'),
      h('p', {}, 'Click a session on the timeline, say what happened, and see what it breaks. Double-click a session to edit it.'),
      hasRovo && h('p', {}, 'Or ask the agent in Rovo. Its plan shows up here.'),
      hasRovo && button('ask-rovo', 'Ask the Running Late agent', askAgent)));
}

// Opens the chat on our own agent, so nobody asks general Rovo by mistake.
function askAgent() {
  const who = people()[0];
  const start = Math.min(...state.sessions.filter((s) => s.people.includes(who)).map((s) => s.start));
  const what = who ? `${who} is delayed until ${fmt(Math.min(start + 110, state.event.dayEnd))}.` : `${state.sessions[0].title} runs 15 minutes over.`;
  rovo.open({ type: 'forge', agentKey: 'running-late-agent', agentName: 'Running Late', prompt: `${what} How do we fix the day?` })
    .catch(() => { ui.error = { text: 'Rovo Chat did not open. Choose Ask Rovo at the top of Jira, then the Running Late agent.' }; render(); });
}

function breaksView(plan) {
  return h('section', { class: 'result' },
    h('div', { class: 'result-head' },
      h('div', {}, h('h2', { id: 'result-title', tabindex: -1 }, clashCount(plan)),
        h('p', {}, `${plan.headline}.`)),
      h('div', { class: 'actions' },
        showFixButton(plan),
        button('discard', 'Discard', discard, { call: 'discard', busyLabel: 'Discarding' }))),
    undoLine(),
    plan.conflicts.length
      ? h('ul', { class: 'conflicts' }, plan.conflicts.map((c) => h('li', hover(c.sessionIds), icon('clash'), h('span', {}, c.text))))
      : h('p', {}, 'The rest of the day can stay as published.'));
}

function changeRow(plan, c) {
  const moved = c.from.room !== c.to.room;
  const cause = plan.disruption.sessionId === c.id;
  const pair = (from, to) => h('div', { class: 'pair' }, h('span', { class: 'sr' }, 'From '), h('span', { class: 'was' }, from), icon('arrow', 'to'), h('span', { class: 'now' }, to));
  return h('li', { class: cause ? 'cause' : '', ...hover([c.id]) },
    h('strong', {}, c.title),
    h('div', { class: 'move' },
      (c.from.start !== c.to.start || c.from.duration !== c.to.duration) && pair(span(c.from), span(c.to)),
      moved && pair(c.from.room, c.to.room)),
    h('p', {}, c.reasons.join(' ')));
}

function fixView(plan) {
  const { summary, unresolved, changes } = plan;
  const slip = summary.finishAfter - summary.finishBefore;
  const fact = (term, text) => h('div', {}, h('dt', {}, term), h('dd', {}, text));
  return h('section', { class: 'result' },
    h('div', { class: 'result-head' },
      h('div', {}, h('h2', { id: 'result-title', tabindex: -1 }, plan.headline), h('p', {}, changes.length ? 'Nothing in Jira changes until you apply this.' : 'This plan changes no session, so there is nothing to apply.')),
      h('div', { class: 'decision' },
        h('div', { class: 'actions' },
          changes.length > 0 && button('apply', 'Apply to Jira', apply, { primary: !ui.touched, call: 'apply', busyLabel: 'Updating Jira' }),
          copyButton(plan),
          button('discard', 'Discard', discard, { call: 'discard', busyLabel: 'Discarding' })),
        unresolved.length > 0 && h('p', { class: 'warn' }, needDecision(unresolved.length)))),
    undoLine(),
    h('dl', { class: 'summary' },
      fact('Changed', `${changes.length} of ${plural(plan.sessions.length, 'session')}`),
      fact('Untouched', plural(untouched(plan), 'session')),
      fact('Finishes', `${fmt(summary.finishAfter)}, ${slip === 0 ? 'as published' : `${Math.abs(slip)} min ${slip > 0 ? 'later' : 'earlier'}`}`),
      fact('Tell', summary.peopleToTell.length ? listNames(summary.peopleToTell) : 'Nobody')),
    decideBlock(undecided(plan)),
    changes.length > 0 && h('ol', { class: 'changes' }, changes.map((c) => changeRow(plan, c))));
}

const focusResult = () => document.getElementById('result-title')?.focus({ preventScroll: true });

function drawStage() {
  const plan = state.proposal;
  const timing = pick.kind === 'overrun' || pick.kind === 'late';
  const day = ui.view === 'published' ? state.sessions : ui.view === 'breaks' ? plan.disrupted : plan.sessions;
  renderStage({
    event: state.event, sessions: day, original: state.sessions, view: ui.view, plan,
    selected: timing && (!plan || ui.touched) ? pick.sessionId : null,
    onSelect: selectSession, onEdit: (s) => openSession(state.sessions.find((o) => o.id === s.id)),
  });
}

function render() {
  const focused = document.activeElement?.id;
  if (!state) {
    app.replaceChildren(h('main', { class: 'empty' }, ui.busy
      ? h('p', { class: 'loading', role: 'status' }, 'Loading the day')
      : h('div', {}, errorBar(), button('retry', 'Try again', load, { primary: true }))));
  } else if (!state.event) {
    app.replaceChildren(emptyView());
  } else {
    if (!state.proposal) ui.view = 'published';
    if (!document.querySelector('.stage')) {
      app.replaceChildren(h('main', {},
        h('div', { class: 'head-slot' }),
        h('section', { class: 'stage' }, h('div', { class: 'rooms' }), h('div', { class: 'floor' })),
        h('div', { class: 'desk' })));
    }
    const plan = state.proposal;
    document.querySelector('.head-slot').replaceChildren(...[header(), noticeBar()].filter(Boolean));
    drawStage();
    const result = !plan ? restingView() : { published: publishedView, breaks: breaksView, fix: fixView }[ui.view](plan);
    if (ui.error && ui.error.action !== 'solve') result.prepend(errorBar());
    document.querySelector('.desk').replaceChildren(whatHappened(), result);
  }
  if (focused && document.activeElement?.id !== focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

load();
window.addEventListener('focus', refresh);
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 5000);
