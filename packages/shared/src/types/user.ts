export enum Role {
  OWNER = 'OWNER',
  ADMIN = 'ADMIN',
  ENGINEER = 'ENGINEER',
  USER = 'USER',
  GUEST = 'GUEST',
}

export const BMS_MANAGER_ROLES = [Role.OWNER, Role.ADMIN] as const
export const BMS_STAFF_ROLES = [...BMS_MANAGER_ROLES, Role.USER, Role.ENGINEER] as const

export function canManageBms(role?: string) {
  return BMS_MANAGER_ROLES.some(allowed => allowed === role)
}

export function canUseBms(role?: string) {
  return BMS_STAFF_ROLES.some(allowed => allowed === role)
}

export interface User {
  id: string
  login: string
  lastName: string
  firstName: string
  middleName?: string
  role: Role
  createdAt: string
}

export type UserPublic = Omit<User, 'createdAt'>
