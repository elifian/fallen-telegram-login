import { NextResponse } from "next/server"

import type { OAuthIntent } from "@/lib/auth/oauth-state"
import { isTelegramConfigured } from "@/lib/auth/providers"
import { getSessionEmployeeId } from "@/lib/auth/session"
import { createLoginCode } from "@/lib/auth/telegram-bot"
import { clientAddress, consumeAttempt } from "@/lib/server/rate-limit"

export async function POST(request: Request) {
  if (!isTelegramConfigured()) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 })
  }

  const body = (await request.json().catch(() => ({}))) as {
    intent?: OAuthIntent
    invite?: string
  }

  const address = await clientAddress()
  if (!consumeAttempt(`tg-code:ip:${address}`, 12, 600_000).allowed) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 })
  }

  const intent = body.intent ?? "login"
  const employeeId = intent === "link" ? await getSessionEmployeeId() : null

  if (intent === "link" && !employeeId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  const issued = await createLoginCode({
    intent,
    inviteToken: body.invite ?? null,
    employeeId,
  })

  return NextResponse.json(issued)
}
