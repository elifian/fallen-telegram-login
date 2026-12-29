import "server-only"

import { and, count, desc, eq, gt, isNull, max, min, sum } from "drizzle-orm"

import { db } from "@/db"
import {
  apiKeys,
  employeeAccounts,
  employees,
  employeesToPositions,
  employeesToProjects,
  gitAccounts,
  gitSyncDevices,
  identities,
  positions,
  projects,
  pushTokens,
  sessions,
  studioMembers,
  studios,
  totpRecoveryCodes,
  webPushSubscriptions,
  workActivitySlots,
} from "@/db/schema"
import type { ExternalAccount } from "@/lib/auth/providers"
import { readActivityProfile } from "@/lib/server/work-activity"

/** Secrets are reported by presence only, so a leaked session cookie cannot read them out through this export. */
const WITHHELD = [
  "employees.password_hash",
  "employees.totp_secret",
  "sessions.token_hash",
  "totp_recovery_codes.code_hash",
  "api_keys.secret_hash",
  "push_tokens.token",
  "web_push_subscriptions.endpoint, p256dh, auth",
  "git_accounts.password_enc",
]

/** What a visitor who passed the Telegram or Discord step of an invite left behind before the account exists. */
export function pendingRegistrationData(account: ExternalAccount) {
  return {
    stage: "registering",
    note: "No account exists yet. This is the whole record, kept in a signed cookie in this browser for 30 minutes; the database has nothing.",
    received: account,
  }
}

/** Every row the platform stores about one person, as it lies in the database; authored content (tasks, docs) is not personal data and stays out. */
export async function personalData(
  employeeId: string,
  sessionTokenHash: string | null
) {
  const [profile] = await db
    .select({
      id: employees.id,
      displayName: employees.displayName,
      nickname: employees.nickname,
      nicknameColor: employees.nicknameColor,
      avatarUrl: employees.avatarUrl,
      bio: employees.bio,
      birthDay: employees.birthDay,
      birthMonth: employees.birthMonth,
      email: employees.email,
      telegramId: employees.telegramId,
      telegramUsername: employees.telegramUsername,
      discordId: employees.discordId,
      discordUsername: employees.discordUsername,
      role: employees.role,
      status: employees.status,
      isFrozen: employees.isFrozen,
      requiresChatMembership: employees.requiresChatMembership,
      createdAt: employees.createdAt,
      updatedAt: employees.updatedAt,
      hasPassword: employees.passwordHash,
      twoFactorEnabled: employees.totpEnabled,
    })
    .from(employees)
    .where(eq(employees.id, employeeId))
    .limit(1)

  const now = new Date()
  const [
    signIns,
    linkedAccounts,
    studio,
    positionRows,
    projectRows,
    sessionRows,
    [recoveryCodes],
    [androidDevices],
    [browserDevices],
    keys,
    [gitAccount],
    syncDevices,
    activityProfile,
    [activity],
  ] = await Promise.all([
    db
      .select({
        provider: identities.provider,
        providerAccountId: identities.providerAccountId,
        username: identities.username,
        avatarUrl: identities.avatarUrl,
        createdAt: identities.createdAt,
      })
      .from(identities)
      .where(eq(identities.employeeId, employeeId)),
    db
      .select({
        provider: employeeAccounts.provider,
        externalId: employeeAccounts.externalId,
        displayName: employeeAccounts.displayName,
        meta: employeeAccounts.meta,
      })
      .from(employeeAccounts)
      .where(eq(employeeAccounts.employeeId, employeeId)),
    db
      .select({
        studio: studios.name,
        role: studioMembers.role,
        since: studioMembers.createdAt,
      })
      .from(studioMembers)
      .innerJoin(studios, eq(studios.id, studioMembers.studioId))
      .where(eq(studioMembers.employeeId, employeeId)),
    db
      .select({ name: positions.name })
      .from(employeesToPositions)
      .innerJoin(positions, eq(positions.id, employeesToPositions.positionId))
      .where(eq(employeesToPositions.employeeId, employeeId)),
    db
      .select({ name: projects.name, role: employeesToProjects.role })
      .from(employeesToProjects)
      .innerJoin(projects, eq(projects.id, employeesToProjects.projectId))
      .where(eq(employeesToProjects.employeeId, employeeId)),
    db
      .select({
        tokenHash: sessions.tokenHash,
        userAgent: sessions.userAgent,
        createdAt: sessions.createdAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(
        and(eq(sessions.employeeId, employeeId), gt(sessions.expiresAt, now))
      )
      .orderBy(desc(sessions.createdAt)),
    db
      .select({ left: count() })
      .from(totpRecoveryCodes)
      .where(
        and(
          eq(totpRecoveryCodes.employeeId, employeeId),
          isNull(totpRecoveryCodes.usedAt)
        )
      ),
    db
      .select({ count: count() })
      .from(pushTokens)
      .where(eq(pushTokens.employeeId, employeeId)),
    db
      .select({ count: count() })
      .from(webPushSubscriptions)
      .where(eq(webPushSubscriptions.employeeId, employeeId)),
    db
      .select({
        name: apiKeys.name,
        publicId: apiKeys.publicId,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.ownerEmployeeId, employeeId)),
    db
      .select({
        username: gitAccounts.username,
        forgejoUserId: gitAccounts.forgejoUserId,
        createdAt: gitAccounts.createdAt,
      })
      .from(gitAccounts)
      .where(eq(gitAccounts.employeeId, employeeId)),
    db
      .select({
        name: gitSyncDevices.name,
        createdAt: gitSyncDevices.createdAt,
        lastSeenAt: gitSyncDevices.lastSeenAt,
        revokedAt: gitSyncDevices.revokedAt,
      })
      .from(gitSyncDevices)
      .where(eq(gitSyncDevices.employeeId, employeeId)),
    readActivityProfile(employeeId),
    db
      .select({
        slots: count(),
        seconds: sum(workActivitySlots.seconds).mapWith(Number),
        first: min(workActivitySlots.startedAt),
        last: max(workActivitySlots.startedAt),
      })
      .from(workActivitySlots)
      .where(eq(workActivitySlots.employeeId, employeeId)),
  ])

  const { hasPassword, twoFactorEnabled, ...fields } = profile
  return {
    stage: "signed_in",
    profile: fields,
    signIns,
    linkedAccounts,
    studio: studio[0] ?? null,
    positions: positionRows.map((row) => row.name),
    projects: projectRows,
    security: {
      password: hasPassword !== null,
      twoFactor: twoFactorEnabled,
      unusedRecoveryCodes: recoveryCodes.left,
    },
    sessions: sessionRows.map(({ tokenHash, ...session }) => ({
      ...session,
      current: tokenHash === sessionTokenHash,
    })),
    pushDevices: {
      android: androidDevices.count,
      browser: browserDevices.count,
    },
    apiKeys: keys,
    git: gitAccount ?? null,
    syncDevices,
    activityProfile,
    // Five-minute slots of editor time (repository or project, language) sent by FallenSync; summed, since a year of them runs to thousands of rows.
    workActivity: activity,
    withheld: WITHHELD,
  }
}
