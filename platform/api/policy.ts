import { NextResponse } from "next/server"

import {
  isConfirmSecretValid,
  loginCodeRequiresChatMembership,
} from "@/lib/auth/telegram-bot"

export async function POST(request: Request) {
  const header = request.headers.get("authorization") ?? ""
  const token = header.startsWith("Bearer ") ? header.slice(7) : null
  if (!isConfirmSecretValid(token)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 })
  }

  const body = (await request.json().catch(() => null)) as {
    code?: string
    telegramId?: string | number
  } | null
  if (!body?.code) {
    return NextResponse.json({ error: "invalid" }, { status: 400 })
  }

  const required = await loginCodeRequiresChatMembership(
    body.code,
    body.telegramId === undefined ? null : String(body.telegramId)
  )
  return NextResponse.json({ requiresChatMembership: required })
}
