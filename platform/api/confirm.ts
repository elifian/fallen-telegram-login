import { NextResponse } from "next/server"

import {
  confirmLoginCode,
  isConfirmSecretValid,
  loginCodeRefusal,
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
    username?: string | null
    avatarUrl?: string | null
  } | null

  if (!body?.code || body.telegramId === undefined) {
    return NextResponse.json({ error: "invalid" }, { status: 400 })
  }

  const confirmed = await confirmLoginCode({
    code: body.code,
    telegramId: String(body.telegramId),
    username: body.username ?? null,
    avatarUrl: body.avatarUrl ?? null,
  })

  if (!confirmed) {
    return NextResponse.json({ error: "expired" }, { status: 404 })
  }

  // The browser still finishes the code and shows the same refusal; the bot says it in the chat.
  return NextResponse.json({
    ok: true,
    refusal: await loginCodeRefusal(body.code),
  })
}
