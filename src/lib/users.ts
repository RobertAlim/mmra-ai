import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { roles, userRoles, users } from "@/db/schema";

/** Active users holding a given role (for assignment pickers). */
export async function usersWithRole(roleKey: string) {
  return db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(userRoles.roleId, roles.id))
    .where(and(eq(roles.key, roleKey), eq(users.active, true), isNull(users.deletedAt)))
    .orderBy(asc(users.name));
}
