import "server-only"

import { randomBytes, timingSafeEqual } from "node:crypto"
import { and, eq, gt, isNull, lt } from "drizzle-orm"

import { db } from "@/db"
import { employees, telegramLogins } from "@/db/schema"
import { findPendingInvite } from "@/lib/data/invites"
import { findEmployeeByAccount } from "@/lib/auth/identities"
import { loginRefusal, type LoginRefusal } from "@/lib/auth/session"
import type { OAuthIntent } from "@/lib/auth/oauth-state"
import type { ExternalAccount } from "@/lib/auth/providers"
import { isSignedValue, signValue } from "@/lib/server/crypto"

const CODE_TTL_MS = 10 * 60 * 1000

export const DEEP_LINK_PREFIX = "auth_"

export function botLink(code: string) {
  return `https://t.me/${process.env.TELEGRAM_BOT_USERNAME}?start=${DEEP_LINK_PREFIX}${code}`
}

export function isConfirmSecretValid(received: string | null) {
  const expected = process.env.TELEGRAM_CONFIRM_SECRET
  if (!expected || !received) return false

  const a = Buffer.from(received)
  const b = Buffer.from(expected)

  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Only the browser that asked for a code gets its poll secret, so a code read
 * from a shared t.me link cannot be polled into a session elsewhere.
 */
function pollSubject(code: string) {
  return `telegram-poll:${code}`
}

export function isPollSecretValid(code: string, secret: string | null) {
  return secret !== null && isSignedValue(pollSubject(code), secret)
}

export async function createLoginCode(options: {
  intent: OAuthIntent
  inviteToken?: string | null
  employeeId?: string | null
}) {
  await db
    .delete(telegramLogins)
    .where(lt(telegramLogins.expiresAt, new Date()))

  const code = randomBytes(9).toString("base64url")

  await db.insert(telegramLogins).values({
    code,
    intent: options.intent,
    inviteToken: options.inviteToken ?? null,
    employeeId: options.employeeId ?? null,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  })

  return {
    code,
    url: botLink(code),
    secret: signValue(pollSubject(code)),
  }
}

export async function confirmLoginCode(input: {
  code: string
  telegramId: string
  username: string | null
  avatarUrl: string | null
}) {
  const updated = await db
    .update(telegramLogins)
    .set({
      telegramId: input.telegramId,
      username: input.username,
      avatarUrl: input.avatarUrl,
      confirmedAt: new Date(),
    })
    .where(
      and(
        eq(telegramLogins.code, input.code),
        isNull(telegramLogins.confirmedAt),
        gt(telegramLogins.expiresAt, new Date())
      )
    )
    .returning({ id: telegramLogins.id })

  return updated.length > 0
}

export async function readLoginCode(code: string) {
  const [row] = await db
    .select()
    .from(telegramLogins)
    .where(
      and(
        eq(telegramLogins.code, code),
        gt(telegramLogins.expiresAt, new Date())
      )
    )
    .limit(1)

  return row ?? null
}

/**
 * `telegramId` is the account confirming the code; older bot builds do not send it, so they keep the check.
 * Codes that can no longer sign anyone in skip the check so the bot's confirm call reports the real outcome.
 */
export async function loginCodeRequiresChatMembership(
  code: string,
  telegramId: string | null
) {
  const row = await readLoginCode(code)
  if (!row) return false
  if (row.intent === "invite" && row.inviteToken) {
    const invite = await findPendingInvite(row.inviteToken)
    if (invite) return invite.requiresChatMembership
  }

  const employeeId =
    row.employeeId ??
    (telegramId
      ? await findEmployeeByAccount({
          provider: "telegram",
          providerAccountId: telegramId,
          username: null,
          avatarUrl: null,
        })
      : null)
  if (!employeeId) return row.intent !== "invite"

  const [employee] = await db
    .select({ requiresChatMembership: employees.requiresChatMembership })
    .from(employees)
    .where(eq(employees.id, employeeId))
    .limit(1)
  return employee?.requiresChatMembership ?? true
}

/**
 * Why the confirmed code will not sign its Telegram account in: none for linking, or for an invite to someone new,
 * who registers instead.
 */
export async function loginCodeRefusal(
  code: string
): Promise<LoginRefusal | null> {
  const row = await readLoginCode(code)
  const account = row && accountFromLogin(row)
  if (!row || !account || row.intent === "link") return null
  const employeeId = await findEmployeeByAccount(account)
  if (!employeeId) return row.intent === "invite" ? null : "unknown"
  return loginRefusal(employeeId)
}

export async function dropLoginCode(code: string) {
  await db.delete(telegramLogins).where(eq(telegramLogins.code, code))
}

export function accountFromLogin(row: {
  telegramId: string | null
  username: string | null
  avatarUrl: string | null
}): ExternalAccount | null {
  if (!row.telegramId) return null

  return {
    provider: "telegram",
    providerAccountId: row.telegramId,
    username: row.username,
    avatarUrl: row.avatarUrl,
  }
}
