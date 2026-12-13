import type { AppId, Permission, Role, ScopeType } from '@trust-drive/domain';

export interface ActorRole {
  assignmentId: string;
  role: Role;
  scopeType: ScopeType;
  scopeId: string | null;
}

/** The authenticated principal for one request. Built by the auth guard from the session. */
export interface Actor {
  userId: string;
  partyId: string | null;
  sessionId: string;
  client: 'web' | 'mobile';
  app: AppId;
  phoneE164: string;
  name: string | null;
  /** The language this person chose, if any. */
  locale: 'en' | 'ta' | null;
  roles: ActorRole[];
  isStaff: boolean;
  mfa: { required: boolean; enrolled: boolean; verified: boolean };
  /** An authenticator code was entered in the last few minutes (or the development switch turns codes off). */
  stepUpFresh: boolean;
}

export interface ScopeRef {
  cityId?: string | null;
  hubId?: string | null;
  organisationId?: string | null;
}

/** System actor for jobs and migrations-time actions (audit actor_type = 'system'). */
export const SYSTEM_ACTOR_ID = null;

export type { Permission };
