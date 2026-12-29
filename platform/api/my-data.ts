import { cookies } from "next/headers"
import { NextResponse } from "next/server"

import { readInviteAccount } from "@/lib/auth/invite-account"
import { pendingRegistrationData, personalData } from "@/lib/auth/my-data"
import { getSessionEmployeeId, SESSION_COOKIE } from "@/lib/auth/session"
import { hashToken } from "@/lib/auth/token"
import { clientAddress, consumeAttempt } from "@/lib/server/rate-limit"

const NO_STORE = { "Cache-Control": "no-store" }

/** Read-only: shows the caller what the platform holds about them, judged by this browser's own cookies. */
export async function GET() {
  const address = await clientAddress()
  if (!consumeAttempt(`me-data:ip:${address}`, 60, 600_000).allowed) {
    return NextResponse.json(
      { error: "too_many_attempts" },
      { status: 429, headers: NO_STORE }
    )
  }

  const employeeId = await getSessionEmployeeId()
  if (employeeId) {
    const token = (await cookies()).get(SESSION_COOKIE)?.value
    const data = await personalData(employeeId, token ? hashToken(token) : null)
    return NextResponse.json(data, { headers: NO_STORE })
  }

  const pending = await readInviteAccount()
  if (pending) {
    return NextResponse.json(pendingRegistrationData(pending), {
      headers: NO_STORE,
    })
  }

  return NextResponse.json(
    {
      stage: "anonymous",
      note: "This browser is not signed in and holds nothing from a sign-in step.",
    },
    { headers: NO_STORE }
  )
}
