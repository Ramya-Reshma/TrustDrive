/**
 * Cars an inspector adds in the field: the office approves, sends back or rejects each one. Approval makes it stock.
 * The questions and photos come from the 'intake' checklist template (migration 0040).
 */
import { defineMachine } from './state-machine';

export const INTAKE_TEMPLATE_CODE = 'intake';

export const INTAKE_CAR_STATES = ['submitted', 'sent_back', 'approved', 'rejected'] as const;
export type IntakeCarStatus = (typeof INTAKE_CAR_STATES)[number];
export type IntakeCarEvent = 'send_back' | 'resubmit' | 'approve' | 'reject';

export const intakeCarMachine = defineMachine<IntakeCarStatus, IntakeCarEvent>({
  name: 'intake_car',
  initial: 'submitted',
  states: INTAKE_CAR_STATES,
  terminal: ['approved', 'rejected'],
  transitions: [
    { from: 'submitted', event: 'send_back', to: 'sent_back', permission: 'inventory.manage' },
    { from: 'sent_back', event: 'resubmit', to: 'submitted' },
    { from: 'submitted', event: 'approve', to: 'approved', permission: 'inventory.manage' },
    { from: ['submitted', 'sent_back'], event: 'reject', to: 'rejected', permission: 'inventory.manage' },
  ],
});
