// Development only: the resolver contract in memory, on the real solver. Add ?fail=<name> to see an error state,
// call mock('solve', { disruption }) in the console to act as the Rovo agent, ?slow=<ms> for slow calls, ?notice=<text> for a notice after removing the event.
import { solve, validateDisruption } from '../../../src/solver.js';
import { sampleMeta, sampleSessions } from '../../../src/sample.js';

const KEY = 'running-late-mock';
const EMPTY = { event: null, sessions: [], proposal: null, undo: null };
const params = new URLSearchParams(location.search);
const fail = params.get('fail');

let state = JSON.parse(sessionStorage.getItem(KEY)) ?? EMPTY;
let nextId = state.sessions.length + 1;
const withId = (s) => ({ ...s, id: s.id ?? `EVT-${nextId++}` });

const resolvers = {
  getState: () => {},
  loadSample: () => { state = { ...EMPTY, event: sampleMeta, sessions: sampleSessions.map(withId) }; },
  createEvent: ({ meta }) => { state = { ...EMPTY, event: { ...meta, sample: false } }; },
  removeEvent: () => {
    state = EMPTY;
    if (params.has('notice')) return { ...EMPTY, notice: params.get('notice') };
  },
  saveSession: ({ session }) => {
    const saved = withId(session);
    const isNew = !session.id;
    state = {
      ...state,
      proposal: null,
      sessions: isNew ? [...state.sessions, saved] : state.sessions.map((s) => (s.id === saved.id ? saved : s)),
    };
  },
  solve: ({ disruption }) => {
    const error = validateDisruption(state.event, state.sessions, disruption);
    if (error) return { error };
    state = { ...state, proposal: { ...solve(state.event, state.sessions, disruption), id: crypto.randomUUID() } };
  },
  apply: ({ planId }) => {
    const { proposal, sessions } = state;
    if (proposal?.id !== planId) return { error: 'The plan changed since you opened it. Check it again.' };
    state = { ...state, sessions: proposal.sessions, proposal: null, undo: { headline: proposal.headline, sessions } };
  },
  undo: () => { state = { ...state, sessions: state.undo.sessions, undo: null }; },
  discard: () => { state = { ...state, proposal: null }; },
};

export async function invoke(name, payload) {
  await new Promise((resolve) => setTimeout(resolve, params.get('slow') ?? 350));
  if (fail === name) return { error: 'Jira did not accept the change. Nothing was updated.' };
  const result = resolvers[name](payload);
  sessionStorage.setItem(KEY, JSON.stringify(state));
  return result ?? structuredClone(state);
}

window.mock = invoke;

export const router = { open: async (url) => console.info('Would open', url) };
export const rovo = { isEnabled: async () => true, open: async (payload) => console.info('Would open Rovo', payload) };
export const view = { theme: { enable: async () => {} } };
