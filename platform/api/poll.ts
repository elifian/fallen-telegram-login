import { NextResponse } from "next/server"

import { findEmployeeByAccount, linkAccount } from "@/lib/auth/identities"
import { stashInviteAccount } from "@/lib/auth/invite-account"
import { createSession } from "@/lib/auth/session"
import {
  accountFromLogin,
  dropLoginCode,
  isPollSecretValid,
  readLoginCode,
} from "@/lib/auth/telegram-bot"
import { clientAddress, consumeAttempt } from "@/lib/server/rate-limit"

export async function GET(request: Request) {
  const code = new URL(request.url).searchParams.get("code")
  if (!code) {
    return NextResponse.json({ status: "invalid" }, { status: 400 })
  }

  const address = await clientAddress()
  if (!consumeAttempt(`tg-poll:ip:${address}`, 600, 600_000).allowed) {
    return NextResponse.json({ status: "invalid" }, { status: 429 })
  }

  if (!isPollSecretValid(code, request.headers.get("x-telegram-secret"))) {
    return NextResponse.json({ status: "invalid" }, { status: 403 })
  }

  const row = await readLoginCode(code)
  if (!row) {
    return NextResponse.json({ status: "expired" })
  }

  if (!row.confirmedAt) {
    return NextResponse.json({ status: "pending" })
  }

  const account = accountFromLogin(row)
  if (!account) {
    return NextResponse.json({ status: "pending" })
  }
  // Echoes what the bot passed, so the person sees exactly what the platform received.
  const done = (redirect: string) =>
    NextResponse.json({
      status: "done",
      redirect,
      shared: { id: account.providerAccountId, username: account.username },
    })

  if (row.intent === "link") {
    if (!row.employeeId) {
      await dropLoginCode(code)
      return NextResponse.json({ status: "expired" })
    }

    const result = await linkAccount(row.employeeId, account)
    await dropLoginCode(code)

    return result === "taken"
      ? NextResponse.json({ status: "taken" })
      : done("/dashboard/profile")
  }

  if (row.intent === "invite") {
    const existing = await findEmployeeByAccount(account)

    if (existing) {
      const refusal = await createSession(existing)
      await dropLoginCode(code)
      return refusal
        ? NextResponse.json({ status: refusal })
        : done("/dashboard")
    }

    await stashInviteAccount(account)
    await dropLoginCode(code)

    return done(`/invite/${row.inviteToken}`)
  }

  const employeeId = await findEmployeeByAccount(account)
  if (!employeeId) {
    await dropLoginCode(code)
    return NextResponse.json({ status: "unknown" })
  }

  const refusal = await createSession(employeeId)
  await dropLoginCode(code)

  return refusal ? NextResponse.json({ status: refusal }) : done("/dashboard")
}
