import type { CollectionBeforeChangeHook } from 'payload'
import { checkRole } from '../access/checkRole'
import type { User } from '@/payload-types'

/**
 * Власник запису (поле `user`) — завжди поточний користувач, що б не прийшло в запиті.
 * Лише адмін може вказати іншого; при редагуванні чужого запису власник зберігається,
 * бо Payload підставляє в `data` наявне значення поля.
 */
export const enforceOwnUser: CollectionBeforeChangeHook = ({ req: { user }, data }) => {
  if (!user) {
    return false
  }
  if (data.user && checkRole(['admin'], user as unknown as User)) {
    return data
  }
  return { ...data, user: user.id }
}
