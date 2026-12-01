/**
 * Minimal, explicit state machines. Each aggregate (case, auction, listing, ...) declares its
 * states and allowed transitions as data; the API's transition service validates every change
 * against it and records it in platform.status_transitions.
 */
export interface Transition<S extends string, E extends string> {
  from: S | readonly S[];
  event: E;
  to: S;
  /** Permission code the actor must hold (checked by the API, not here). */
  permission?: string;
}

export interface StateMachine<S extends string, E extends string> {
  /** Matches platform.status_transitions.entity_type. */
  name: string;
  initial: S;
  states: readonly S[];
  terminal: readonly S[];
  transitions: readonly Transition<S, E>[];
}

export function defineMachine<S extends string, E extends string>(
  machine: StateMachine<S, E>,
): StateMachine<S, E> {
  for (const t of machine.transitions) {
    const froms = Array.isArray(t.from) ? t.from : [t.from];
    for (const f of [...froms, t.to]) {
      if (!machine.states.includes(f as S)) {
        throw new Error(`Machine ${machine.name}: unknown state "${f}" in transition ${t.event}`);
      }
    }
    for (const f of froms) {
      if (machine.terminal.includes(f as S)) {
        throw new Error(`Machine ${machine.name}: transition ${t.event} leaves terminal state "${f}"`);
      }
    }
  }
  return machine;
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly machine: string,
    readonly from: string,
    readonly event: string,
  ) {
    super(`${machine}: event "${event}" is not allowed from state "${from}"`);
    this.name = 'InvalidTransitionError';
  }
}

export function findTransition<S extends string, E extends string>(
  machine: StateMachine<S, E>,
  from: S,
  event: E,
): Transition<S, E> | undefined {
  return machine.transitions.find((t) => {
    const froms = Array.isArray(t.from) ? t.from : [t.from];
    return t.event === event && froms.includes(from);
  });
}

/** Returns the target state or throws InvalidTransitionError. */
export function nextState<S extends string, E extends string>(
  machine: StateMachine<S, E>,
  from: S,
  event: E,
): S {
  const t = findTransition(machine, from, event);
  if (!t) throw new InvalidTransitionError(machine.name, from, event);
  return t.to;
}

export function allowedEvents<S extends string, E extends string>(
  machine: StateMachine<S, E>,
  from: S,
): E[] {
  return machine.transitions
    .filter((t) => (Array.isArray(t.from) ? t.from : [t.from]).includes(from))
    .map((t) => t.event);
}

export function isTerminal<S extends string, E extends string>(machine: StateMachine<S, E>, state: S): boolean {
  return machine.terminal.includes(state);
}
