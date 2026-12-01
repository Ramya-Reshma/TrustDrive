import { Injectable } from '@nestjs/common';
import { ROLE_PERMISSIONS, type Permission } from '@trust-drive/domain';
import { Errors } from '../common/errors';
import type { Actor, ScopeRef } from './actor';

/**
 * Role + scope authorization (docs/architecture/06-security.md §1).
 * A permission is granted when one of the actor's role assignments includes it AND the assignment's
 * scope is global or matches the resource's scope. Resource-ownership rules live in the services.
 */
@Injectable()
export class AuthzService {
  permissions(actor: Actor): Permission[] {
    const set = new Set<Permission>();
    for (const r of actor.roles) for (const p of ROLE_PERMISSIONS[r.role] ?? []) set.add(p);
    return [...set].sort();
  }

  /** Does any assignment grant this permission (any scope)? Used for coarse route checks. */
  hasAnywhere(actor: Actor, permission: Permission): boolean {
    return actor.roles.some((r) => ROLE_PERMISSIONS[r.role]?.includes(permission));
  }

  can(actor: Actor, permission: Permission, scope: ScopeRef = {}): boolean {
    return actor.roles.some((r) => {
      if (!ROLE_PERMISSIONS[r.role]?.includes(permission)) return false;
      switch (r.scopeType) {
        case 'global':
          return true;
        case 'city':
          return !!scope.cityId && scope.cityId === r.scopeId;
        case 'hub':
          return !!scope.hubId && scope.hubId === r.scopeId;
        case 'organisation':
          return !!scope.organisationId && scope.organisationId === r.scopeId;
        default:
          return false;
      }
    });
  }

  require(actor: Actor, permission: Permission, scope: ScopeRef = {}): void {
    if (!this.can(actor, permission, scope)) throw Errors.forbidden();
  }

  /** For list endpoints: 'all' when globally granted, otherwise the city ids the actor may see. */
  cityScope(actor: Actor, permission: Permission): 'all' | string[] {
    const cities: string[] = [];
    for (const r of actor.roles) {
      if (!ROLE_PERMISSIONS[r.role]?.includes(permission)) continue;
      if (r.scopeType === 'global') return 'all';
      if (r.scopeType === 'city' && r.scopeId) cities.push(r.scopeId);
    }
    return cities;
  }
}
