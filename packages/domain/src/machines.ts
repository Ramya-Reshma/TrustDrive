import { defineMachine } from './state-machine';

/** Acquisition case lifecycle, see docs/architecture/03-lifecycle-and-routing.md §3.1 */
export const ACQUISITION_CASE_STATES = [
  'new',
  'qualifying',
  'evaluation_scheduled',
  'evaluated',
  'awaiting_decision',
  'route_active',
  'completed',
  'closed_lost',
  'rejected',
  'duplicate',
] as const;
export type AcquisitionCaseStatus = (typeof ACQUISITION_CASE_STATES)[number];

export const ACQUISITION_CASE_OPEN_STATES: readonly AcquisitionCaseStatus[] = [
  'new',
  'qualifying',
  'evaluation_scheduled',
  'evaluated',
  'awaiting_decision',
  'route_active',
];

export type AcquisitionCaseEvent =
  | 'qualify'
  | 'reject'
  | 'close_lost'
  | 'mark_duplicate'
  | 'schedule_evaluation'
  | 'evaluation_approved'
  | 'routing_ready'
  | 'route_selected'
  | 'route_ended'
  | 'route_succeeded';

export const acquisitionCaseMachine = defineMachine<AcquisitionCaseStatus, AcquisitionCaseEvent>({
  name: 'acquisition_case',
  initial: 'new',
  states: ACQUISITION_CASE_STATES,
  terminal: ['completed', 'closed_lost', 'rejected', 'duplicate'],
  transitions: [
    { from: 'new', event: 'qualify', to: 'qualifying', permission: 'acquisition.case.manage' },
    { from: 'new', event: 'mark_duplicate', to: 'duplicate', permission: 'acquisition.case.manage' },
    { from: ['new', 'qualifying'], event: 'reject', to: 'rejected', permission: 'acquisition.case.manage' },
    {
      from: ['new', 'qualifying', 'evaluation_scheduled', 'evaluated', 'awaiting_decision'],
      event: 'close_lost',
      to: 'closed_lost',
      permission: 'acquisition.case.manage',
    },
    { from: 'qualifying', event: 'schedule_evaluation', to: 'evaluation_scheduled', permission: 'acquisition.case.manage' },
    { from: 'evaluation_scheduled', event: 'evaluation_approved', to: 'evaluated' },
    { from: 'evaluated', event: 'routing_ready', to: 'awaiting_decision' },
    { from: 'awaiting_decision', event: 'route_selected', to: 'route_active', permission: 'acquisition.route.decide' },
    { from: 'route_active', event: 'route_ended', to: 'awaiting_decision' },
    { from: 'route_active', event: 'route_succeeded', to: 'completed' },
  ],
});

/** Ops task lifecycle (generic work queue). */
export const OPS_TASK_STATES = ['open', 'done', 'cancelled'] as const;
export type OpsTaskStatus = (typeof OPS_TASK_STATES)[number];
export const opsTaskMachine = defineMachine<OpsTaskStatus, 'complete' | 'cancel'>({
  name: 'ops_task',
  initial: 'open',
  states: OPS_TASK_STATES,
  terminal: ['done', 'cancelled'],
  transitions: [
    { from: 'open', event: 'complete', to: 'done' },
    { from: 'open', event: 'cancel', to: 'cancelled' },
  ],
});

/** Staff device approval lifecycle. */
export const STAFF_DEVICE_STATES = ['pending', 'approved', 'revoked'] as const;
export type StaffDeviceStatus = (typeof STAFF_DEVICE_STATES)[number];
export const staffDeviceMachine = defineMachine<StaffDeviceStatus, 'approve' | 'revoke'>({
  name: 'staff_device',
  initial: 'pending',
  states: STAFF_DEVICE_STATES,
  terminal: ['revoked'],
  transitions: [
    { from: 'pending', event: 'approve', to: 'approved', permission: 'identity.device.manage' },
    { from: ['pending', 'approved'], event: 'revoke', to: 'revoked', permission: 'identity.device.manage' },
  ],
});
